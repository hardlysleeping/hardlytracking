/**
 * The wire between the app and a portable extension's Worker.
 *
 * Two rules shape it:
 *
 * 1. **The provider is the only thing in the worker; the host is the only thing with I/O.** A
 *    portable package has no `fetch`, no DOM and no Capacitor plugin. Every network request is a
 *    message the host answers, so cookies, tokens, redirect policy and the "which origin may this
 *    package talk to" question live in one place instead of in downloaded code.
 * 2. **Errors cross as data.** A throw inside the worker becomes `{ok: false, error}`, because an
 *    exception object does not survive `postMessage` and a silent empty page is the failure mode a
 *    source must never have.
 */

export const PORTABLE_PROTOCOL = 1;

/** Every call a package can answer. `sources` first: it is the one the app needs to list it at all. */
export type PortableMethod =
  | "sources"
  | "trending"
  | "popular"
  | "latest"
  | "search"
  | "filters"
  | "details"
  | "chapters"
  | "pages"
  | "readState"
  | "setRead";

export interface PortableFetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  /** A string, or base64 for a body that is not text. */
  body?: string;
  bodyBase64?: boolean;
}

export interface PortableFetchAnswer {
  status: number;
  headers: Record<string, string>;
  /** Base64 of the bytes. Base64 rather than text because a cover or a page is not text. */
  bodyBase64: string;
}

/** What a Suwatte runner declares about itself, and what crosses the boundary on load. */
export interface RunnerMetadataShape {
  id: string;
  name: string;
  version: number | string;
  website?: string;
  languages?: string[];
  rating?: number;
}

export interface PortableError {
  code: "unsupported" | "threw" | "timeout";
  message: string;
}

export type HostToWorker =
  /**
   * `config` is the host's answer to "where is my server and who am I there".
   *
   * A package has no storage, no `window` and no settings screen, so anything a source needs to
   * reach its own server (an address, a login, whether this build has a proxy) arrives here from
   * the app's existing settings rather than being typed into a manifest that the repository owns.
   * It is empty for a source with no configuration.
   */
  | { type: "load"; protocol: number; packageId: string; source: string; config?: Record<string, unknown> }
  /**
   * Load a JavaScript runner instead of a portable package: same kind of text from a repository, but
   * its own API, so calls cross as `runnerCall` with the runner's method names. `format` names the
   * dialect — a Suwatte `.stt` bootstraps a `SourcePackage`, a Paperback `index.js` exports a source.
   */
  | { type: "runner"; protocol: number; packageId: string; source: string; format?: "suwatte" | "paperback" }
  | { type: "runnerCall"; id: number; method: string; args: unknown[] }
  | { type: "call"; id: number; method: PortableMethod; args: unknown[] }
  | { type: "fetchResult"; id: number; ok: true; value: PortableFetchAnswer }
  | { type: "fetchResult"; id: number; ok: false; error: PortableError }
  | { type: "dispose" };

export type WorkerToHost =
  | { type: "ready"; protocol: number; methods: PortableMethod[] }
  | { type: "runnerReady"; protocol: number; metadata: RunnerMetadataShape; methods: string[] }
  | { type: "runnerFailed"; error: PortableError }
  | { type: "failed"; error: PortableError }
  | { type: "result"; id: number; ok: true; value: unknown }
  | { type: "result"; id: number; ok: false; error: PortableError }
  | { type: "fetch"; id: number; request: PortableFetchRequest };

/**
 * How long one call may take.
 *
 * A package that hangs must read as "this source did not answer", never as a frozen Extensions
 * screen: the whole boot path awaits `sources()` to know a source exists.
 */
export const PORTABLE_CALL_DEADLINE_MS = 30_000;

/** A cover or a page is allowed longer than a JSON call, because the bytes are the slow part. */
export const PORTABLE_FETCH_DEADLINE_MS = 60_000;
