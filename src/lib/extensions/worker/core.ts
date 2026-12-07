/**
 * The worker's own logic (package loading + call routing), kept separate from the Worker bootstrap
 * so it can be tested in Node with a plain message queue.
 *
 * A portable package is one ES module that default-exports an object of methods:
 *
 * ```js
 * export default {
 *   async sources() { return [{ id: "lib:1", name: "Comics", lang: "en" }]; },
 *   async popular(sourceId, page) { … },
 * }
 * ```
 *
 * It receives exactly one argument, `api`, holding `fetch` (always routed through the host),
 * `packageId` and `version` — through `api` passed to each method as its last argument, because a
 * module has no closure over the host. There is no `window`, no `document` and no `self`.
 *
 * **It is loaded as a module, never `eval`'d.** `src/lib/extensions` has one rule the whole app is
 * tested against: no `eval`, no `new Function`. A package arrives as text and becomes a module URL,
 * which is the same door every other script the platform loads comes through, and it keeps the code
 * inside the worker where the boundary is.
 */
import { importModule } from "./module-loader";
import { asModule, runnerBridge } from "../../hosts/runners/suwatte/host";
import { loadPaperback } from "../../hosts/runners/paperback/host";
import type { RunnerMetadataShape } from "./protocol";
import type { HostToWorker, PortableError, PortableFetchAnswer, PortableMethod, WorkerToHost } from "./protocol";

/** The methods a package may implement; `sources` is required, the rest are found by inspection. */
const METHODS: PortableMethod[] = [
  "sources",
  "trending",
  "popular",
  "latest",
  "search",
  "filters",
  "details",
  "chapters",
  "pages",
  "readState",
  "setRead",
];

/** What `api.fetch` hands a package: the bytes, decoded on demand. */
export interface PortableFetchResult {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  text: () => Promise<string>;
  json: () => Promise<unknown>;
  bytes: () => Promise<Uint8Array>;
}

export interface PortableApi {
  packageId: string;
  version: string;
  /**
   * Whatever the host handed this package at load, e.g. its Komga servers.
   *
   * Read-only and copy-on-read shaped like settings: a package cannot write back, because the
   * settings screen is the one place a credential is edited.
   */
  config: Readonly<Record<string, unknown>>;
  /** Every request leaves the worker: the host owns cookies, tokens and transport. */
  fetch: (request: { url: string; method?: string; headers?: Record<string, string>; body?: string; bodyBase64?: boolean }) => Promise<PortableFetchResult>;
}

export interface WorkerCoreOptions {
  post: (message: WorkerToHost) => void;
}

export interface WorkerCore {
  handle(message: HostToWorker): void;
}

function errorOf(error: unknown, code: PortableError["code"]): PortableError {
  return { code, message: error instanceof Error ? error.message : String(error) };
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

export function createWorkerCore(options: WorkerCoreOptions): WorkerCore {
  let provider: Record<string, unknown> | null = null;
  let packageId = "";
  let version = "0";
  let config: Readonly<Record<string, unknown>> = Object.freeze({});
  /** Fetch calls waiting for the host, keyed by the id we minted for them. */
  const pending = new Map<number, { resolve: (answer: PortableFetchResult) => void; reject: (error: Error) => void }>();
  let nextFetchId = 1;

  const api: PortableApi = {
    get packageId() {
      return packageId;
    },
    get version() {
      return version;
    },
    get config() {
      return config;
    },
    fetch: (request) =>
      new Promise((resolve, reject) => {
        const id = nextFetchId++;
        pending.set(id, { resolve, reject });
        options.post({ type: "fetch", id, request });
      }),
  };

  function methodsOf(value: Record<string, unknown>): PortableMethod[] {
    return METHODS.filter((method) => typeof value[method] === "function");
  }

  async function load(source: string, id: string, declaredVersion: string, handed: Record<string, unknown> = {}): Promise<void> {
    packageId = id;
    version = declaredVersion;
    config = Object.freeze({ ...handed });
    try {
      // Running the package *is* the feature; it runs here, inside a worker with no DOM, no plugins
      // and no network of its own, and only after the repository's manifest checks passed. The text
      // becomes a module through the one door for that (`module-loader.ts`): no string-to-code call,
      // and each load gets its own module.
      const module = (await importModule(source)) as { default?: unknown };
      const value = module.default ?? module;
      if (value === null || typeof value !== "object") {
        throw new Error("provider.js must default-export an object of methods");
      }
      const record = value as Record<string, unknown>;
      for (const method of methodsOf(record)) {
        // Methods get `api` last, so a package can see the host without a module-level global.
        const fn = record[method] as (...args: unknown[]) => unknown;
        record[method] = (...args: unknown[]) => fn.apply(record, [...args, api]);
      }
      if (typeof record.sources !== "function") throw new Error("provider.js must define sources()");
      provider = record;
      options.post({ type: "ready", protocol: 1, methods: methodsOf(record) });
    } catch (error) {
      provider = null;
      options.post({ type: "failed", error: errorOf(error, "threw") });
    }
  }

  let runner: Record<string, (...args: unknown[]) => unknown> | null = null;
  let runnerMethods = new Set<string>();

  /**
   * Load a JavaScript runner into this worker.
   *
   * A runner is text from a repository like a portable package, so it comes through the same door
   * (`importModule`) and is given the global it expects. It is bootstrapped here, and its own method
   * names are routed back by `callRunner` — the host never sees runner code, only answers.
   *
   * Two dialects share the channel and differ only in what the text needs:
   *
   * - **suwatte** — a `SourcePackage` with `bootstrap()`, and two globals (`HttpClient`, `ObjectStore`).
   * - **paperback** — a source object that needs `initialise()` to register its interceptors, and one
   *   global (`Application`). It reads page bytes, not text, so its requests keep the bytes.
   */
  async function loadRunnerBundle(
    source: string,
    id: string,
    format: "suwatte" | "paperback" = "suwatte",
  ): Promise<void> {
    packageId = id;
    try {
      if (format === "paperback") {
        // The bytes are what a Paperback source parses: its bundled Cheerio decodes an ArrayBuffer,
        // and re-encoding a decoded string loses anything that is not UTF-8.
        const loaded = await loadPaperback(source, {
          fetch: async (request) => {
            const answer = await api.fetch({
              url: request.url,
              ...(request.method === undefined ? {} : { method: request.method }),
              ...(request.headers === undefined ? {} : { headers: request.headers }),
              ...(request.body === undefined ? {} : { body: request.body }),
            });
            return { status: answer.status, headers: answer.headers, body: "", bytes: await answer.bytes() };
          },
        });
        packageId = loaded.metadata.id;
        runner = loaded.source as unknown as Record<string, (...args: unknown[]) => unknown>;
        runnerMethods = new Set(loaded.methods);
        options.post({ type: "runnerReady", protocol: 1, metadata: loaded.metadata, methods: [...runnerMethods] });
        return;
      }
      (globalThis as Record<string, unknown>).__hardlytrackingRunner = runnerBridge(async (request) => {
        const response = await api.fetch({
          url: request.url,
          ...(request.method === undefined ? {} : { method: request.method }),
          ...(request.headers === undefined ? {} : { headers: request.headers }),
          ...(request.body === undefined ? {} : { body: request.body }),
        });
        return { status: response.status, headers: response.headers, body: await response.text() };
      });
      const module = await importModule(asModule(source));
      const bundle = module.default as
        | { SourceMetadata?: RunnerMetadataShape; bootstrap?: () => unknown }
        | undefined;
      if (bundle === undefined || typeof bundle.bootstrap !== "function") {
        throw new Error("that bundle has no bootstrap() — the Suwatte runtime it was built for is not this one");
      }
      const metadata: RunnerMetadataShape = bundle.SourceMetadata ?? { id: packageId, name: packageId, version: 0 };
      const instance = bundle.bootstrap() as Record<string, unknown>;
      runner = instance as Record<string, (...args: unknown[]) => unknown>;
      runnerMethods = new Set(
        Object.getOwnPropertyNames(Object.getPrototypeOf(instance)).filter(
          (name) => name !== "constructor" && typeof instance[name] === "function",
        ),
      );
      options.post({ type: "runnerReady", protocol: 1, metadata, methods: [...runnerMethods] });
    } catch (error) {
      runner = null;
      runnerMethods = new Set();
      options.post({ type: "runnerFailed", error: errorOf(error, "threw") });
    }
  }

  async function callRunner(id: number, method: string, args: unknown[]): Promise<void> {
    if (runner === null) {
      options.post({ type: "result", id, ok: false, error: { code: "threw", message: "the runner is not loaded" } });
      return;
    }
    const fn = runner[method];
    if (typeof fn !== "function") {
      options.post({ type: "result", id, ok: false, error: { code: "unsupported", message: `${packageId} has no ${method}()` } });
      return;
    }
    try {
      options.post({ type: "result", id, ok: true, value: await fn.apply(runner, args) });
    } catch (error) {
      options.post({ type: "result", id, ok: false, error: errorOf(error, "threw") });
    }
  }

  async function call(id: number, method: PortableMethod, args: unknown[]): Promise<void> {
    if (provider === null) {
      options.post({ type: "result", id, ok: false, error: { code: "threw", message: "the package is not loaded" } });
      return;
    }
    const fn = provider[method];
    if (typeof fn !== "function") {
      options.post({ type: "result", id, ok: false, error: { code: "unsupported", message: `${packageId} has no ${method}()` } });
      return;
    }
    try {
      const value = await (fn as (...a: unknown[]) => unknown).apply(provider, args);
      options.post({ type: "result", id, ok: true, value });
    } catch (error) {
      options.post({ type: "result", id, ok: false, error: errorOf(error, "threw") });
    }
  }

  function settle(id: number, ok: boolean, value?: PortableFetchAnswer, error?: PortableError): void {
    const waiting = pending.get(id);
    if (waiting === undefined) return;
    pending.delete(id);
    if (!ok) {
      waiting.reject(new Error(error?.message ?? "the host refused that request"));
      return;
    }
    const answer = value as PortableFetchAnswer;
    const bytes = () => Promise.resolve(decodeBase64(answer.bodyBase64));
    const text = async () => new TextDecoder().decode(await bytes());
    waiting.resolve({
      status: answer.status,
      ok: answer.status >= 200 && answer.status < 300,
      headers: answer.headers,
      text,
      json: async () => JSON.parse(await text()) as unknown,
      bytes,
    });
  }

  return {
    handle(message) {
      switch (message.type) {
        case "load":
          void load(message.source, message.packageId, "0", message.config ?? {});
          return;
        case "runner":
          void loadRunnerBundle(message.source, message.packageId, message.format ?? "suwatte");
          return;
        case "runnerCall":
          void callRunner(message.id, message.method, message.args);
          return;
        case "call":
          void call(message.id, message.method, message.args);
          return;
        case "fetchResult":
          if (message.ok) settle(message.id, true, message.value);
          else settle(message.id, false, undefined, message.error);
          return;
        case "dispose":
          provider = null;
          runner = null;
          runnerMethods = new Set();
          for (const [, waiting] of pending) waiting.reject(new Error("the extension was closed"));
          pending.clear();
          return;
      }
    },
  };
}
