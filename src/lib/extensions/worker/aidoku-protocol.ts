/**
 * The wire between the app and an Aidoku source's dedicated Worker.
 *
 * An Aidoku `.aix` package is WebAssembly bytecode. It has no network stack and no DOM of its own:
 * every HTTP request and every selector call is an import the Worker answers. Keeping the wasm in a
 * Worker means a synchronous `net.send` cannot freeze the UI thread, and a source that traps or
 * never returns can be terminated without taking the app down with it.
 */
import type { AidokuSourceInfo } from "../../hosts/wasm/aidoku-package";

export const AIDOKU_PROTOCOL = 1;

/** How long one source call may take before the runtime tears the worker down. */
export const AIDOKU_CALL_DEADLINE_MS = 30_000;

/** The calls the host can make; search is the only operation proven end to end. */
export type AidokuMethod = "search";

export interface AidokuWorkerConfig {
  /** Usually `/api/aidoku`; the Worker appends the encoded target and optional token. */
  proxyBase: string;
  token?: string;
  userAgent?: string;
  /** Values a source reads through `defaults.get`; missing keys answer -2. */
  settings?: Record<string, string>;
}

export interface AidokuHttpRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: Uint8Array;
}

export interface AidokuHttpResponse {
  status: number;
  /** The landed URL after any proxy redirects (`x-aidoku-final-url`). */
  url: string;
  body: Uint8Array;
}

export interface AidokuError {
  code: "unsupported" | "threw" | "timeout";
  message: string;
}

export type AidokuHostToWorker =
  | {
      type: "load";
      protocol: number;
      packageId: string;
      wasmBase64: string;
      info: AidokuSourceInfo;
      config: AidokuWorkerConfig;
    }
  | { type: "call"; id: number; method: AidokuMethod; args: unknown[] }
  | { type: "dispose" };

export type AidokuWorkerToHost =
  | { type: "ready"; protocol: number }
  | { type: "failed"; error: AidokuError }
  | { type: "result"; id: number; ok: true; value: unknown }
  | { type: "result"; id: number; ok: false; error: AidokuError };
