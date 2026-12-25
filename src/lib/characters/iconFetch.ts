/**
 * Character portraits: download the bytes, with the fallbacks a browser needs, and prove they
 * are really pictures before they are kept.
 *
 * The portrait links a researcher finds are ordinary web image URLs, and browsers make three
 * cheap assumptions that break on them: a cross-origin `fetch` is refused without a CORS
 * header, a hotlinking host answers 403 (or a 200 HTML placeholder) when the request has no
 * Referer, and a webview inside Tauri refuses the request before the host even sees it. So a
 * portrait is tried in the order that costs least: direct (through the app's transport), then
 * the app's own `/api/img` route with the image host's own origin as Referer, then the next
 * candidate URL. Bytes are validated by their magic numbers, not by the declared content
 * type, because a hotlink placeholder is often `200 image/png` full of HTML — and an SVG can
 * carry script, so it is refused too.
 *
 * A successful fetch returns a `Blob` typed with the sniffed image type and bounded by the
 * character database's own icon cap (`MAX_ICON_BYTES`), so `CharacterStore.save` accepts it
 * as a record's icon and every later appearance of that character reuses the bytes with no
 * download. No candidate yielding a picture is an explicit `null`; the strip's initials tile
 * is the no-image fallback.
 */
import { transport } from "../../api/transport";
import { apiUrl, hasLocalServer, withToken } from "../host";
import { base64url, isPrivate } from "../pages";
import { MAX_ICON_BYTES } from "./model";

/** One image request, typed like `fetch`. */
export type DirectFetch = (input: string, init?: RequestInit) => Promise<Response>;
/**
 * The same-origin proxy attempt. Returns `null` when this runtime has no local server to ask
 * (a standalone phone or a Tauri build with nothing paired), so no request is wasted on it.
 */
export type ProxyFetch = (input: string, init?: RequestInit) => Promise<Response> | null;

export interface IconFetchers {
  direct?: DirectFetch;
  proxy?: ProxyFetch;
}

export type IconImageType = "png" | "jpeg" | "gif" | "webp" | "avif" | "ico";

/** The MIME type each sniffed signature is saved under. */
export const ICON_MIME: Record<IconImageType, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
};

/** A portrait that came down and passed validation, ready to attach to a character record. */
export interface FetchedIcon {
  /** The bytes, typed with the sniffed image type, within `MAX_ICON_BYTES`. */
  blob: Blob;
  /** The sniffed type and its MIME string. */
  type: IconImageType;
  mime: string;
  /** The candidate URL whose bytes these are. */
  sourceUrl: string;
  /** How the bytes came back: directly, or via the app's `/api/img` route. */
  via: "direct" | "proxy";
}

const MAX_ICON_CANDIDATES = 4;

/**
 * The picture format, read from the bytes themselves.
 *
 * A declared `image/png` is not proof: hotlink protection answers `200 image/png` with an HTML
 * page, and an SVG can carry script. Anything that does not start with a known raster/icon
 * signature is refused.
 */
export function sniffImageType(bytes: Uint8Array): IconImageType | null {
  const ascii = (start: number, length: number): string => {
    let out = "";
    for (let i = start; i < start + length; i += 1) {
      const code = bytes[i];
      if (code === undefined) return "";
      out += String.fromCharCode(code);
    }
    return out;
  };

  if (bytes.length >= 8 && ascii(0, 8) === "\u0089PNG\r\n\u001a\n") return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 6) {
    const gif = ascii(0, 6);
    if (gif === "GIF87a" || gif === "GIF89a") return "gif";
  }
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "webp";
  if (bytes.length >= 12 && ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    if (brand === "avif" || brand === "avis") return "avif";
  }
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return "ico";
  return null;
}

/** Whether a fetched blob is a usable portrait: non-empty, within the icon cap, and really an image. */
export async function isIconBlob(blob: Blob): Promise<IconImageType | null> {
  if (blob.size <= 0 || blob.size > MAX_ICON_BYTES) return null;
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    return sniffImageType(head);
  } catch {
    return null;
  }
}

/** A blob retyped under the MIME of its sniffed format, so the stored icon carries a real type. */
function typedIcon(blob: Blob, type: IconImageType): Blob {
  const mime = ICON_MIME[type];
  if (blob.type === mime) return blob;
  return blob.slice(0, blob.size, mime);
}

/**
 * A candidate portrait URL this app is willing to fetch, or `null`.
 *
 * http(s) only, no private or loopback host (the proxy refuses those, and a researcher
 * should never hand back one), fragment dropped, trimmed.
 */
export function sanitizeIconUrl(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  if (text === "" || !/^https?:\/\//i.test(text)) return null;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.hash = "";
    const href = parsed.href;
    if (isPrivate(href)) return null;
    return href;
  } catch {
    return null;
  }
}

/** Candidate portrait URLs in order: sanitised, deduped, capped at four. */
export function iconCandidates(urls: readonly (string | null | undefined)[]): string[] {
  const clean: string[] = [];
  for (const value of urls) {
    const url = sanitizeIconUrl(value);
    if (url === null || clean.includes(url)) continue;
    clean.push(url);
    if (clean.length >= MAX_ICON_CANDIDATES) break;
  }
  return clean;
}

/** A response's bytes when they are a real image within the cap, retyped; else `null`. */
async function acceptResponse(response: Response): Promise<{ blob: Blob; type: IconImageType } | null> {
  try {
    if (!response.ok) return null;
    const blob = await response.blob();
    const type = await isIconBlob(blob);
    if (type === null) return null;
    return { blob: typedIcon(blob, type), type };
  } catch {
    return null;
  }
}

/** The direct attempt: the browser's `fetch` on an http(s) origin, Tauri's transport in the app. */
function defaultDirect(input: string, init?: RequestInit): Promise<Response> {
  return transport(input, init);
}

/**
 * The same-origin `/api/img` path for one portrait URL, with the image host's own origin as
 * Referer (a header a browser cannot set on an image request, and what a hotlinking host
 * expects). Exported so a test can pin the contract without a running server.
 */
export function iconProxyPath(input: string): string {
  const headers: Record<string, string> = { Accept: "image/*" };
  try {
    headers.Referer = `${new URL(input).origin}/`;
  } catch {
    // a URL that cannot be parsed still goes through the proxy without a Referer
  }
  const h = base64url(JSON.stringify(headers));
  return `/api/img?url=${encodeURIComponent(input)}&h=${h}`;
}

/**
 * The app's own `/api/img` route. `null` when this runtime has no local server to ask.
 */
function defaultProxy(input: string, init?: RequestInit): Promise<Response> | null {
  if (!hasLocalServer()) return null;
  return transport(withToken(apiUrl(iconProxyPath(input))), init);
}

/** Whether the caller has cancelled; read through a function so TS does not narrow across awaits. */
function cancelled(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

/**
 * Download one portrait from the candidate URLs, best first.
 *
 * Per URL: direct fetch first, then the app's image route. A refusal at each step moves to
 * the next candidate; `null` means no candidate produced a real picture (the caller keeps no
 * icon and the initials fallback stands in).
 */
export async function fetchCharacterIcon(
  urls: readonly (string | null | undefined)[],
  fetchers: IconFetchers = {},
  signal?: AbortSignal,
): Promise<FetchedIcon | null> {
  const direct = fetchers.direct ?? defaultDirect;
  const proxy = fetchers.proxy ?? defaultProxy;
  const candidates = iconCandidates(urls);

  for (const url of candidates) {
    if (cancelled(signal)) return null;
    try {
      const accepted = await acceptResponse(await direct(url, signal === undefined ? {} : { signal }));
      if (accepted !== null) {
        return { blob: accepted.blob, type: accepted.type, mime: ICON_MIME[accepted.type], sourceUrl: url, via: "direct" };
      }
    } catch {
      // CORS refusal, network error, Tauri origin refusal: try the proxy next
    }
    if (cancelled(signal)) return null;
    try {
      const pending = proxy(url, signal === undefined ? {} : { signal });
      if (pending !== null) {
        const accepted = await acceptResponse(await pending);
        if (accepted !== null) {
          return { blob: accepted.blob, type: accepted.type, mime: ICON_MIME[accepted.type], sourceUrl: url, via: "proxy" };
        }
      }
    } catch {
      // proxy refused, timed out, or the host is down: next candidate
    }
  }
  return null;
}
