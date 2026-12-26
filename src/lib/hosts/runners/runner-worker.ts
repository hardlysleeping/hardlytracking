/**
 * The host half of a JavaScript runner: spawn the Worker, load the bundle, answer its requests, and
 * route calls by the runner's own method names.
 *
 * This is the same dance `portable-worker.ts` does — spawn, wait for ready with a deadline, answer
 * `fetch` messages through the app's transport, reject a load the worker refuses — with two
 * differences that come from the format:
 *
 * 1. **The method names are the runner's**, not ours: `getItemList`, `getSearchResults`,
 *    `getChapterPages`… so they cross as strings instead of the `PortableMethod` union.
 * 2. **The load carries no config**: a runner declares its own `baseUrl` and reads its settings
 *    through the store the worker gives it.
 *
 * Two ecosystems share this file because the dance is the same and only the load message differs
 * (`format`): a Suwatte `.stt` bootstraps a `SourcePackage`, a Paperback `index.js` exports a source
 * that needs one `initialise()`. Duplicating 190 lines of worker plumbing per format would give two
 * places for a deadline bug to live.
 *
 * A runner that fails to load fails its own card (a `runnerFailed` message), never the app boot.
 */
import type { Transport } from "../../../api/transport";
import { transport } from "../../../api/transport";
import type { RunnerMetadata, RunnerRuntime } from "./types";
import {
  PORTABLE_CALL_DEADLINE_MS,
  PORTABLE_FETCH_DEADLINE_MS,
  PORTABLE_PROTOCOL,
  type HostToWorker,
  type PortableError,
  type PortableFetchRequest,
  type WorkerToHost,
} from "../../extensions/worker/protocol";
import type { WorkerLike } from "../../extensions/worker/portable-worker";

/** Which bundle dialect `source` is written in. */
export type RunnerFormat = "suwatte" | "paperback";

export interface OpenRunnerWorkerOptions {
  /** The runner's own identity — its `SourceMetadata.id`, or the bundle's export name. */
  packageId: string;
  /** The bundle text, already fetched and size-checked by the caller. */
  source: string;
  /** Defaults to `suwatte`, which is what rows written before Paperback existed are. */
  format?: RunnerFormat;
  /** Defaults to the app's own transport, so a runner inherits the app's cookie handling. */
  request?: Transport;
  spawn?: () => WorkerLike;
  deadlineMs?: number;
}

function defaultSpawn(): WorkerLike {
  // The same worker bundle portable packages use; `core.ts` decides what to load from the message.
  return new Worker(new URL("../../extensions/worker/provider-worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as WorkerLike;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 1) binary += String.fromCharCode(bytes[at]);
  return btoa(binary);
}

function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} did not answer in ${Math.round(ms / 1000)} s`)), ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  }) as Promise<T>;
}

export interface OpenRunner {
  runtime: RunnerRuntime;
  close(): void;
}

/**
 * Start a runner and hand back the runtime a provider asks for.
 *
 * Rejects when the bundle does not load; the caller turns that into a warning naming the package.
 */
export async function openRunnerWorker(options: OpenRunnerWorkerOptions): Promise<OpenRunner> {
  const spawn = options.spawn ?? defaultSpawn;
  const request = options.request ?? transport;
  const deadline = options.deadlineMs ?? PORTABLE_CALL_DEADLINE_MS;
  const format: RunnerFormat = options.format ?? "suwatte";
  const worker = spawn();

  let methods = new Set<string>();
  let metadata: RunnerMetadata = { id: options.packageId, name: options.packageId, version: 0 };
  let nextId = 1;
  const calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  let settleReady: (value: void) => void = () => undefined;
  let failReady: (error: Error) => void = () => undefined;
  const ready = new Promise<void>((resolve, reject) => {
    settleReady = resolve;
    failReady = reject;
  });
  ready.catch(() => undefined);

  const post = (message: HostToWorker): void => worker.postMessage(message);

  async function answerFetch(id: number, fetchRequest: PortableFetchRequest): Promise<void> {
    try {
      const response = await withDeadline(
        request(fetchRequest.url, {
          method: fetchRequest.method ?? "GET",
          headers: fetchRequest.headers,
          body: fetchRequest.body,
          redirect: "follow",
        }),
        PORTABLE_FETCH_DEADLINE_MS,
        `${options.packageId} fetching ${new URL(fetchRequest.url).host}`,
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      post({ type: "fetchResult", id, ok: true, value: { status: response.status, headers, bodyBase64: encodeBase64(bytes) } });
    } catch (error) {
      const portable: PortableError = { code: "threw", message: error instanceof Error ? error.message : String(error) };
      post({ type: "fetchResult", id, ok: false, error: portable });
    }
  }

  worker.addEventListener("message", (event) => {
    const message = event.data as WorkerToHost;
    switch (message.type) {
      case "runnerReady":
        methods = new Set(message.methods);
        metadata = message.metadata;
        settleReady();
        return;
      case "runnerFailed":
        failReady(new Error(message.error.message));
        return;
      case "result": {
        const waiting = calls.get(message.id);
        if (waiting === undefined) return;
        calls.delete(message.id);
        if (message.ok) waiting.resolve(message.value);
        else waiting.reject(new Error(message.error.message));
        return;
      }
      case "fetch":
        void answerFetch(message.id, message.request);
        return;
      case "ready":
      case "failed":
        // A portable package answering a runner load: the worker core routes by message type, so this
        // is a cross-wired caller, not a package's fault.
        return;
    }
  });

  try {
    post({ type: "runner", protocol: PORTABLE_PROTOCOL, packageId: options.packageId, source: options.source, format });
    await withDeadline(ready, deadline, `${options.packageId} loading`);
  } catch (error) {
    worker.terminate();
    throw error;
  }

  const runtime: RunnerRuntime = {
    id: metadata.id,
    name: metadata.name,
    ...(metadata.website === undefined ? {} : { website: metadata.website }),
    ...(metadata.languages?.[0] === undefined ? {} : { lang: metadata.languages[0] }),
    ...(typeof metadata.rating === "number" && metadata.rating >= 2 ? { nsfw: true } : {}),
    supports: (method) => methods.has(method),
    call: <T>(method: string, args: readonly unknown[]): Promise<T> => {
      if (!methods.has(method)) return Promise.reject(new Error(`${options.packageId} has no ${method}()`));
      const id = nextId++;
      const answer = new Promise<unknown>((resolve, reject) => {
        calls.set(id, { resolve, reject });
      });
      post({ type: "runnerCall", id, method, args: [...args] });
      return withDeadline(answer, deadline, `${options.packageId} ${method}()`) as Promise<T>;
    },
  };

  return {
    runtime,
    close: () => {
      for (const [, waiting] of calls) waiting.reject(new Error(`${options.packageId} was closed`));
      calls.clear();
      post({ type: "dispose" });
      worker.terminate();
    },
  };
}