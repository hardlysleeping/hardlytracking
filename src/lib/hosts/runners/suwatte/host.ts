/**
 * Suwatte runners (`.stt`), hosted in this app's worker.
 *
 * A Suwatte source is a compiled JavaScript bundle — no wasm, no JVM, no native code. It asks its
 * host for exactly **two globals**:
 *
 * - `HttpClient` — `new HttpClient({ baseUrl, rateLimit, headers })` with `.get(path)` / `.post()`,
 *   resolving to a response that has `.json()`, `.text()`, `.status`, `.headers`. Asynchronous, so a
 *   Worker hosts it with no threads and no synchronous tricks; this is why Suwatte comes before
 *   Aidoku, whose wasm ABI needs blocking calls.
 * - `ObjectStore` — the runner's key/value memory, asked for by type
 *   (`ObjectStore.boolean(key)`, `.string`, `.stringArray`, `.number`, `.dictionary`).
 *
 * Measured on `en.ldez.atsumaru` v1.9 (35 970 B): evaluates in 4 ms, bootstraps in 0.1 ms, exposes
 * 13 methods, and `getSearchResults({query:"naruto"}, 1)` returned **40 real rows in 462 ms** over one
 * 178 KB request. `docs/suwatte-runner-spike.md` carries the numbers and the reproduction.
 *
 * ## How the bundle is loaded without `eval`
 *
 * The bundle is a classic script: it ends by assigning `var SourcePackage = (…)(…)`, which as an ES
 * module is module-scoped and invisible. So the text is turned into a module — the host bridge is
 * prepended, `export default SourcePackage;` is appended — and imported as a `data:` module URL,
 * which is the same door `worker/core.ts` already uses for portable packages. **No string is ever
 * evaluated**: `runtime-boundary.test.mjs` forbids `eval` and `new Function` across
 * `src/lib`, and this path keeps that true.
 *
 * The globals are reached through one namespaced object on `globalThis`
 * (`__hardlytrackingRunner`), set immediately before the import, because a module has no closure over
 * its host.
 */
import { importModule } from "../../../extensions/worker/module-loader";
import type { RunnerFetch, RunnerResponse } from "../types";

/** What a Suwatte bundle declares about itself, from `SourcePackage.SourceMetadata`. */
export interface RunnerMetadata {
  id: string;
  name: string;
  version: number | string;
  website?: string;
  languages?: string[];
  rating?: number;
  thumbnail?: string;
}

/** The methods the measured bundles expose. Anything else a runner adds is reachable on the object. */
export interface SuwatteSource {
  getConfiguration?(): unknown;
  getHomePage(): Promise<{ feeds: { id: string; title: string; content: unknown }[] }>;
  getItemList?(query: unknown, page: number): Promise<{ items: RunnerItem[]; isLastPage: boolean }>;
  getSearchResults(query: { query?: string }, page: number): Promise<{ items: RunnerItem[]; isLastPage: boolean }>;
  getSearchFilters?(): Promise<unknown>;
  getContent?(id: string): Promise<RunnerContent>;
  getChapters?(id: string): Promise<RunnerChapter[]>;
  getChapterPages?(chapterId: string): Promise<RunnerPage[]>;
  [method: string]: unknown;
}

export interface RunnerItem {
  id: string;
  title: string;
  coverImage?: string;
  webUrl?: string;
  rating?: number;
  [field: string]: unknown;
}

export interface RunnerContent extends RunnerItem {
  chapters?: RunnerChapter[];
}

export interface RunnerChapter {
  id: string;
  title: string;
  [field: string]: unknown;
}

export interface RunnerPage {
  url?: string;
  [field: string]: unknown;
}

export interface RunnerBundle {
  SourceMetadata: RunnerMetadata;
  SourceConfiguration: unknown;
  bootstrap(options?: { args?: unknown }): SuwatteSource;
}

export interface LoadedRunner {
  metadata: RunnerMetadata;
  source: SuwatteSource;
  /** Which of the runner's methods the host may call, so a caller does not guess. */
  methods: string[];
}

const BRIDGE = "__hardlytrackingRunner";

/**
 * Turn a classic bundle into an ES module that binds the host and exports its package.
 *
 * The prepended bindings are `const` declarations for names the bundle only *reads*; a bundle that
 * declares its own would shadow them harmlessly. A bundle with no `SourcePackage` is refused here
 * rather than at the first call.
 */
export function asModule(source: string): string {
  if (!/\bSourcePackage\b/.test(source)) {
    throw new Error("that bundle does not define SourcePackage — not a Suwatte runner");
  }
  return (
    `const { HttpClient, ObjectStore } = globalThis.${BRIDGE};\n` +
    `${source}\n` +
    `export default SourcePackage;\n`
  );
}

/** A response good enough for the two things runners do with one: read JSON, read text. */
function responseOf(url: string, response: RunnerResponse, body: string): Record<string, unknown> {
  return {
    url,
    status: response.status,
    ok: response.status >= 200 && response.status < 300,
    headers: response.headers,
    async text() {
      return body;
    },
    async json() {
      return JSON.parse(body);
    },
    async arrayBuffer() {
      return new TextEncoder().encode(body).buffer;
    },
  };
}

/** The bridge a runner's free globals resolve to: `HttpClient` (its network) and `ObjectStore`. */
export function runnerBridge(fetchImpl: RunnerFetch, store?: Map<string, unknown>) {
  return { HttpClient: httpClientClass(fetchImpl), ObjectStore: objectStore(store) };
}

/** The `HttpClient` a runner constructs. Its paths resolve against the runner's own `baseUrl`. */
function httpClientClass(fetchImpl: RunnerFetch) {
  return class HttpClient {
    private readonly baseUrl: string;
    private readonly headers: Record<string, string>;
    constructor(config: { baseUrl?: string; headers?: Record<string, string> } = {}) {
      this.baseUrl = config.baseUrl ?? "";
      this.headers = config.headers ?? {};
    }
    resolve(path: string): string {
      if (/^https?:\/\//i.test(path)) return path;
      return `${this.baseUrl}${path.startsWith("/") ? "" : "/"}${path}`;
    }
    async request(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
      const url = this.resolve(path);
      const response = await fetchImpl({
        url,
        method: init.method ?? "GET",
        headers: { ...this.headers, ...(init.headers ?? {}) },
        ...(init.body === undefined ? {} : { body: init.body }),
      });
      return responseOf(url, response, response.body);
    }
    get(path: string, init?: { headers?: Record<string, string> }) {
      return this.request(path, { ...init, method: "GET" });
    }
    post(path: string, body: string, init?: { headers?: Record<string, string> }) {
      return this.request(path, { ...init, method: "POST", body });
    }
  };
}

/**
 * The runner's typed key/value memory.
 *
 * Unknown getters answer by the shape of their name — `…Array` is `[]`, `…boolean` is `false` — so a
 * runner that asks for a type this host has not seen gets the empty value instead of a crash. That is
 * also what makes the surface measurable: `store.asked` lists every accessor a bundle used.
 */
function objectStore(store: Map<string, unknown> | undefined) {
  const memory = store ?? new Map<string, unknown>();
  const asked = new Set<string>();
  const fallback = (name: string, key: string): unknown => {
    if (memory.has(key)) return memory.get(key);
    if (/Array$/i.test(name)) return [];
    if (/boolean/i.test(name)) return false;
    if (/string/i.test(name)) return "";
    if (/number|integer|double/i.test(name)) return 0;
    if (/dictionary|object/i.test(name)) return {};
    return null;
  };
  return new Proxy(
    {},
    {
      get(_target, property) {
        const name = String(property);
        asked.add(name);
        if (name === "set") {
          return (key: string, value: unknown) => {
            memory.set(key, value);
            return true;
          };
        }
        if (name === "remove") return (key: string) => memory.delete(key);
        if (name === "keys") return () => [...memory.keys()];
        if (name === "asked") return () => [...asked];
        return (key: string) => fallback(name, key);
      },
    },
  );
}

export interface RunnerDeps {
  /** The host's own fetch — never the runner's, so every request goes through the app's proxy. */
  fetch: RunnerFetch;
  /** Persisted key/value memory, so a runner's preferences survive the call that made them. */
  store?: Map<string, unknown>;
}

/**
 * Load a `.stt` and bootstrap its source.
 *
 * The module is imported inside the worker, exactly as a portable package is (`worker/core.ts`), and
 * the bridge global is set immediately before so the bundle's free `HttpClient`/`ObjectStore`
 * resolve.
 *
 * The import itself goes through `worker/module-loader.ts`, the one door text-to-code uses in this
 * app: no `eval`, no `new Function`, and a fresh module per load (a `data:` URL is content-addressed,
 * so re-importing identical text would otherwise hand back the first module and its stale bridge).
 */
export async function loadRunner(source: string, deps: RunnerDeps): Promise<LoadedRunner> {
  if (!/\bSourcePackage\b/.test(source)) {
    throw new Error("that bundle does not define SourcePackage — not a Suwatte runner");
  }
  (globalThis as Record<string, unknown>)[BRIDGE] = runnerBridge(deps.fetch, deps.store);
  const module = (await importModule(asModule(source))) as { default?: RunnerBundle };
  const bundle = module.default;
  if (bundle === undefined || typeof bundle.bootstrap !== "function") {
    throw new Error("that bundle has no bootstrap() — the Suwatte runtime it was built for is not this one");
  }
  const metadata = bundle.SourceMetadata;
  if (metadata === undefined || typeof metadata.id !== "string") {
    throw new Error("that bundle declares no SourceMetadata.id");
  }
  const instance = bundle.bootstrap();
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(instance)).filter(
    (name) => name !== "constructor" && typeof (instance as Record<string, unknown>)[name] === "function",
  );
  return { metadata, source: instance, methods };
}
