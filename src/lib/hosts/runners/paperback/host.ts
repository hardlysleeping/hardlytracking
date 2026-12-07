/**
 * PaperBack runners (`index.js`), hosted in this app's worker.
 *
 * A Paperback 0.9 source is a JavaScript bundle converted from a Mihon extension — no wasm, no JVM.
 * Its UI code and HTML parser are **inside the bundle** (Cheerio ships with it: 320 261 B for
 * `APComics`), so the only thing it asks its host for is one native global:
 *
 * - `Application` — `scheduleRequest(requestOrUrl)` resolving to `[response, arrayBuffer]`;
 *   `arrayBufferToUTF8String`, `getDefaultUserAgent`, `sleep`, `getState`/`setState`,
 *   `Selector`/`SelectorRegistry`, and `registerInterceptor`/`unregisterInterceptor`.
 *
 * Measured on `AssortedScans` (22 093 B, `SAFE`, a JSON API) after one `initialise()`: 3
 * interceptors (`main`, `cookie_store`, `rateLimiter`), 2 discover sections, **25** rows from the
 * Popular section in 1.5 s, search, details, 1 chapter and **8 real page URLs**. The shapes are in
 * `docs/paperback-runner-spike.md`; they are what `provider.ts` translates.
 *
 * ## How the bundle is loaded without `eval`
 *
 * The bundle is a classic script ending in `var source = (function (e) { … })({});` — module-scoped
 * as an ES module. So the text becomes a module: the `Application` binding is prepended,
 * `export default source;` is appended, and it is imported through `worker/module-loader.ts`, the
 * one door text-to-code uses in this app. **No string is ever evaluated** — `runtime-boundary.test`
 * forbids `eval`/`new Function` across `src/lib`, and this path keeps that true.
 *
 * ## One thing this host cannot do faithfully
 *
 * The app's transport flattens headers, so several `Set-Cookie` lines arrive comma-joined. Cookie
 * values may contain commas (`Expires=Wed, 21 Oct 2015 …`), so the split is a boundary guess, not a
 * parse. It is right for every cookie this host has seen and it is stated here rather than hidden:
 * a source whose login depends on an exotic cookie name may still not stay signed in.
 */
import { importModule } from "../../../extensions/worker/module-loader";
import type { RunnerFetch, RunnerMetadata, RunnerResponse } from "../types";

/** The own properties a measured Paperback source declares on itself. */
export interface PaperbackSource {
  /** `name:` from the bundle — what the source calls itself. */
  sourceName?: string;
  /** `baseUrl:` — the site it reads. */
  defaultBaseUrl?: string;
  /** `SAFE` | `MATURE` | `ADULT`. */
  contentRating?: string;
  /**
   * A flag *emoji* (`🇬🇧`), not a language code — that is why this host never uses it as `lang`.
   * The repository index carries the real code (`en`), and the install path is where it is kept.
   */
  langCode?: string;
  initialise?(): Promise<void>;
  getDiscoverSections(): Promise<unknown>;
  getDiscoverSectionItems(section: unknown, metadata?: { page?: number }): Promise<unknown>;
  getSearchResults?(query: unknown, metadata?: unknown, sortingOption?: unknown): Promise<unknown>;
  getMangaDetails?(id: string): Promise<unknown>;
  getChapters?(item: { mangaId: string }): Promise<unknown>;
  getChapterDetails?(item: { chapterId: string; sourceManga: { mangaId: string } }): Promise<unknown>;
  [method: string]: unknown;
}

export interface LoadedPaperback {
  metadata: RunnerMetadata;
  source: PaperbackSource;
  /** Which of the source's methods the host may call, so a caller does not guess. */
  methods: string[];
}

const APPLICATION = "__hardlytrackingPaperback";

/**
 * Turn a classic bundle into an ES module that binds the host and exports its source.
 *
 * The shape check is cheap and only there to refuse an HTML error page before it becomes a module
 * syntax error nobody can read; the real validation is that the source boots.
 */
export function paperbackAsModule(source: string): string {
  if (!/\bsource\s*=/.test(source)) {
    throw new Error("that bundle does not define a source — not a Paperback runner");
  }
  return `const Application = globalThis.${APPLICATION};\n${source}\nexport default source;\n`;
}

/**
 * `Set-Cookie` as a list, from a header a transport may have flattened.
 *
 * Split on a comma only where a cookie plausibly starts (`name=` with no space after the comma), so
 * `Expires=Wed, 21 Oct 2015 …` stays one attribute instead of becoming a second cookie.
 */
export function cookiesFromHeader(raw: string | undefined): { name: string; value: string; expires?: Date; domain?: string; path?: string }[] {
  if (raw === undefined || raw.trim() === "") return [];
  return raw
    .split(/,(?=\s*[A-Za-z0-9_\-]+=)/)
    .map((line) => line.trim())
    .filter((line) => line.includes("="))
    .map((line) => {
      const [pair, ...attributes] = line.split(";");
      const at = pair.indexOf("=");
      const cookie: { name: string; value: string; expires?: Date; domain?: string; path?: string } = {
        name: pair.slice(0, at).trim(),
        value: pair.slice(at + 1).trim(),
      };
      for (const attribute of attributes) {
        const eq = attribute.indexOf("=");
        const key = (eq === -1 ? attribute : attribute.slice(0, eq)).trim().toLowerCase();
        const value = eq === -1 ? "" : attribute.slice(eq + 1).trim();
        if (key === "expires" && value !== "") {
          const at = Date.parse(value);
          if (Number.isFinite(at)) cookie.expires = new Date(at);
        }
        if (key === "max-age" && value !== "") cookie.expires = new Date(Date.now() + Number(value) * 1000);
        if (key === "domain" && value !== "") cookie.domain = value;
        if (key === "path" && value !== "") cookie.path = value;
      }
      return cookie;
    })
    .filter((cookie) => cookie.name !== "");
}

export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

/** The `Application` a Paperback source resolves against. Every request leaves through `fetchImpl`. */
export function paperbackBridge(fetchImpl: RunnerFetch, store?: Map<string, unknown>) {
  const memory = store ?? new Map<string, unknown>();
  const interceptors = new Map<string, { request?: unknown; response?: unknown }>();

  /**
   * A bound function from whatever a bundle handed us.
   *
   * The bundle never passes a function to `registerInterceptor` — it passes
   * `Application.Selector(this, "interceptRequest")`, a handle. Resolving it here (and not only in
   * `SelectorRegistry.selector`) is what makes an interceptor run at all: a host that expected a
   * function silently sent every request unmodified.
   */
  const resolve = (selected: unknown): ((...args: unknown[]) => unknown) | undefined => {
    if (typeof selected === "function") return selected as (...args: unknown[]) => unknown;
    if (selected === null || typeof selected !== "object") return undefined;
    const { target, key } = selected as { target?: Record<string, unknown>; key?: string };
    if (target === undefined || typeof key !== "string") return undefined;
    const fn = target[key];
    if (typeof fn !== "function") return undefined;
    return (...args: unknown[]) => (fn as (...a: unknown[]) => unknown).apply(target, args);
  };

  const call = async (selected: unknown, ...args: unknown[]): Promise<unknown> => {
    const fn = resolve(selected);
    if (fn === undefined) return undefined;
    return fn(...args);
  };

  async function scheduleRequest(input: unknown): Promise<[Record<string, unknown>, ArrayBuffer]> {
    let request: Record<string, unknown> =
      typeof input === "string" ? { url: input } : { ...(input as Record<string, unknown>) };

    for (const { request: requestInterceptor } of interceptors.values()) {
      const next = await call(requestInterceptor, request);
      if (next !== undefined && next !== null) request = next as Record<string, unknown>;
    }

    const headers: Record<string, string> = { ...((request.headers as Record<string, string> | undefined) ?? {}) };
    if (headers["user-agent"] === undefined) headers["user-agent"] = DEFAULT_USER_AGENT;
    const cookies = request.cookies as Record<string, string> | undefined;
    if (cookies !== undefined && Object.keys(cookies).length > 0) {
      headers.cookie = Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    }

    const response: RunnerResponse = await fetchImpl({
      url: String(request.url),
      method: typeof request.method === "string" ? request.method : "GET",
      headers,
      ...(typeof request.body === "string" ? { body: request.body } : {}),
    });
    const bytes = response.bytes ?? new TextEncoder().encode(response.body);
    const seen = {
      url: String(request.url),
      status: response.status,
      headers: response.headers,
      cookies: cookiesFromHeader(response.headers["set-cookie"]),
    };

    let data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    for (const { response: responseInterceptor } of interceptors.values()) {
      const next = await call(responseInterceptor, request, seen, data);
      if (next !== undefined && next !== null) data = next as ArrayBuffer;
    }
    return [seen, data];
  }

  const Application = {
    getDefaultUserAgent: () => DEFAULT_USER_AGENT,
    sleep: (ms: unknown) => new Promise<void>((resolve) => setTimeout(resolve, Number(ms) || 0)),
    scheduleRequest,
    arrayBufferToUTF8String: (buffer: ArrayBuffer) => new TextDecoder("utf-8").decode(new Uint8Array(buffer)),
    arrayBufferToString: (buffer: ArrayBuffer) => new TextDecoder("utf-8").decode(new Uint8Array(buffer)),
    getState: (key: string) => memory.get(key),
    setState: (value: unknown, key: string) => void memory.set(key, value),
    // A source's settings form is never drawn by this app, so the change notification is a no-op
    // rather than a missing method: the bundle calls it from its own form classes.
    formDidChange: () => undefined,
    Selector: (target: unknown, key: string) => ({ target, key }),
    SelectorRegistry: {
      selector: (handle: unknown) => resolve(handle) ?? (() => undefined),
    },
    registerInterceptor: (id: string, request?: unknown, response?: unknown) =>
      void interceptors.set(id, { request, response }),
    unregisterInterceptor: (id: string) => void interceptors.delete(id),
  };

  return { Application, interceptors };
}

export interface PaperbackDeps {
  /** The host's own fetch — never the runner's, so every request goes through the app's proxy. */
  fetch: RunnerFetch;
  /** Persisted key/value memory, so a source's preferences survive the call that made them. */
  store?: Map<string, unknown>;
}

/**
 * Load an `index.js` and initialise its source.
 *
 * `initialise()` is not optional: it is what registers the request interceptors, and without them a
 * source's own headers (referer, UA, accept) are never sent. A source that fails to initialise fails
 * the load, which the caller turns into a warning naming the package.
 */
export async function loadPaperback(source: string, deps: PaperbackDeps): Promise<LoadedPaperback> {
  (globalThis as Record<string, unknown>)[APPLICATION] = paperbackBridge(deps.fetch, deps.store).Application;
  const module = (await importModule(paperbackAsModule(source))) as { default?: unknown };
  const exported = module.default;
  if (exported === null || typeof exported !== "object") {
    throw new Error("that bundle exports no source — not a Paperback runner");
  }
  const entries = Object.entries(exported as Record<string, unknown>).filter(
    ([, value]) => value !== null && typeof value === "object",
  );
  const [key, instance] = entries[0] ?? [];
  if (key === undefined || instance === undefined) {
    throw new Error("that bundle exports no source — not a Paperback runner");
  }
  const loaded = instance as PaperbackSource;
  await loaded.initialise?.();

  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(loaded)).filter(
    (name) => name !== "constructor" && typeof (loaded as Record<string, unknown>)[name] === "function",
  );
  // A bundle keeps its own prototype methods; `initialise` and `getSettingsForm` are host concerns,
  // so they stay listed only because the source really defines them.
  const metadata: RunnerMetadata = {
    // The export name is the repository's id for this source (`APComics`), which is what a row and a
    // link are keyed by — the bundle's own `sourceName` is a display string with spaces in it.
    id: key,
    name: typeof loaded.sourceName === "string" && loaded.sourceName !== "" ? loaded.sourceName : key,
    version: 0,
    ...(typeof loaded.defaultBaseUrl === "string" && loaded.defaultBaseUrl !== ""
      ? { website: loaded.defaultBaseUrl }
      : {}),
    // `contentRating` is PaperBack's own tier; 2 is the mature tier this app already understands
    // (`Suwatte` uses the same number for its warning flag), so one mapping serves both formats.
    ...(typeof loaded.contentRating === "string" && /^(MATURE|ADULT)$/i.test(loaded.contentRating)
      ? { rating: 2 }
      : {}),
  };
  return { metadata, source: loaded, methods };
}