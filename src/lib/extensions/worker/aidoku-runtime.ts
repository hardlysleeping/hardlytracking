/**
 * Host half of an Aidoku source: spawns its Worker, loads the `.aix` wasm and serializes searches.
 *
 * Only one call is posted at a time. The wasm HTTP import is synchronous, so a second call posted
 * while the first runs would queue behind it in the worker anyway; keeping the host queue explicit
 * makes the deadline apply to one call instead of to an invisible backlog. A call that misses the
 * deadline tears the worker down and fails the runtime, so a wedged source cannot pin the app.
 */
import type { AidokuSourceInfo } from "../../hosts/wasm/aidoku-package";
import type { AidokuMangaPageResult } from "../../hosts/wasm/postcard";
import { apiUrl, hasLocalServer, hostToken } from "../../host";
import type { WorkerLike } from "./portable-worker";
import {
  AIDOKU_CALL_DEADLINE_MS,
  AIDOKU_PROTOCOL,
  type AidokuHostToWorker,
  type AidokuWorkerConfig,
  type AidokuWorkerToHost,
} from "./aidoku-protocol";

export interface OpenAidokuWorkerOptions {
  packageId: string;
  wasm: Uint8Array;
  info: AidokuSourceInfo;
  config: AidokuWorkerConfig;
  spawn?: () => WorkerLike;
  deadlineMs?: number;
}

export interface AidokuRuntime {
  packageId: string;
  search(query: string, page: number): Promise<AidokuMangaPageResult>;
  close(): void;
}

/** The refusal when this build has no server that can answer `/api/aidoku`. */
export const AIDOKU_TRANSPORT_UNAVAILABLE =
  "Aidoku sources need the app's own /api/aidoku proxy, but this build has no local server to provide it. Open HardlyTracking from the desktop app or an http(s) server to use Aidoku sources.";

/** Refuse aidoku work on a packaged build whose origin has no `/api/aidoku` handler. */
export function requireAidokuTransport(): void {
  if (!hasLocalServer()) throw new Error(AIDOKU_TRANSPORT_UNAVAILABLE);
}

/** The Worker config for an Aidoku source: this origin's proxy plus the paired-host token. */
export function aidokuWorkerConfig(overrides: Partial<AidokuWorkerConfig> = {}): AidokuWorkerConfig {
  const { token: overrideToken, ...rest } = overrides;
  const token = overrideToken ?? hostToken();
  const config: AidokuWorkerConfig = {
    ...rest,
    proxyBase: overrides.proxyBase ?? apiUrl("/api/aidoku"),
  };
  if (token !== "") config.token = token;
  return config;
}

function defaultSpawn(): WorkerLike {
  return new Worker(new URL("./aidoku-worker.ts", import.meta.url), {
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
      timer = setTimeout(
        () => reject(new Error(`${what} did not answer in ${Math.round(ms / 1000)} s`)),
        ms,
      );
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  }) as Promise<T>;
}

interface QueuedCall {
  id: number;
  query: string;
  page: number;
  resolve: (value: AidokuMangaPageResult) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export async function openAidokuWorker(options: OpenAidokuWorkerOptions): Promise<AidokuRuntime> {
  const spawn = options.spawn ?? defaultSpawn;
  const deadline = options.deadlineMs ?? AIDOKU_CALL_DEADLINE_MS;
  const packageId = options.packageId;
  const worker = spawn();

  let readySettled = false;
  let settleReady: (value: void) => void = () => undefined;
  let failReady: (error: Error) => void = () => undefined;
  const ready = new Promise<void>((resolve, reject) => {
    settleReady = resolve;
    failReady = reject;
  });
  // A load failure nobody is waiting on must not surface as an unhandled rejection.
  ready.catch(() => undefined);

  let terminated = false;
  function terminateWorker(): void {
    if (terminated) return;
    terminated = true;
    worker.terminate();
  }

  let stopped = false;
  let current: QueuedCall | null = null;
  const queue: QueuedCall[] = [];
  let nextId = 1;

  function clearTimer(call: QueuedCall): void {
    if (call.timer !== undefined) {
      clearTimeout(call.timer);
      call.timer = undefined;
    }
  }

  function closedError(): Error {
    return new Error(`${packageId} was closed`);
  }

  function failRuntime(error: Error): void {
    if (stopped) return;
    stopped = true;
    if (current !== null) {
      const call = current;
      current = null;
      clearTimer(call);
      call.reject(error);
    }
    for (const call of queue.splice(0)) {
      clearTimer(call);
      call.reject(closedError());
    }
    terminateWorker();
  }

  function post(message: AidokuHostToWorker): void {
    worker.postMessage(message);
  }

  function pump(): void {
    if (stopped || current !== null) return;
    const next = queue.shift();
    if (next === undefined) return;
    current = next;
    next.timer = setTimeout(() => {
      if (current !== next) return;
      failRuntime(
        new Error(`${packageId} search() did not answer in ${Math.round(deadline / 1000)} s`),
      );
    }, deadline);
    try {
      post({ type: "call", id: next.id, method: "search", args: [next.query, next.page] });
    } catch (error) {
      failRuntime(error instanceof Error ? error : new Error(String(error)));
    }
  }

  worker.addEventListener("message", (event) => {
    const message = event.data as AidokuWorkerToHost;
    switch (message.type) {
      case "ready": {
        if (!readySettled) {
          readySettled = true;
          if (message.protocol !== AIDOKU_PROTOCOL) {
            failReady(
              new Error(
                `the Aidoku worker spoke protocol ${message.protocol}; expected ${AIDOKU_PROTOCOL}`,
              ),
            );
          } else {
            settleReady();
          }
        }
        return;
      }
      case "failed": {
        const error = new Error(message.error.message);
        if (!readySettled) {
          readySettled = true;
          failReady(error);
        } else {
          failRuntime(error);
        }
        return;
      }
      case "result": {
        const call = current;
        if (call === null || call.id !== message.id) return;
        current = null;
        clearTimer(call);
        if (message.ok) call.resolve(message.value as AidokuMangaPageResult);
        else call.reject(new Error(message.error.message));
        pump();
        return;
      }
    }
  });

  try {
    post({
      type: "load",
      protocol: AIDOKU_PROTOCOL,
      packageId,
      wasmBase64: encodeBase64(options.wasm),
      info: options.info,
      config: options.config,
    });
    await withDeadline(ready, deadline, `${packageId} loading`);
  } catch (error) {
    stopped = true;
    terminateWorker();
    throw error;
  }

  return {
    packageId,
    search(query: string, page: number): Promise<AidokuMangaPageResult> {
      if (stopped) return Promise.reject(closedError());
      return new Promise<AidokuMangaPageResult>((resolve, reject) => {
        queue.push({ id: nextId++, query, page, resolve, reject });
        pump();
      });
    },
    close(): void {
      if (stopped) return;
      stopped = true;
      if (current !== null) {
        const call = current;
        current = null;
        clearTimer(call);
        call.reject(closedError());
      }
      for (const call of queue.splice(0)) {
        clearTimer(call);
        call.reject(closedError());
      }
      try {
        post({ type: "dispose" });
      } catch {
        // Terminating below is the guarantee; the dispose message is courtesy.
      }
      terminateWorker();
    },
  };
}
