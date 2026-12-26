/**
 * Synchronous XHR transport for an Aidoku source's Worker.
 *
 * Browsers refuse script-set `Cookie`, `Referer`, `Origin` and `User-Agent` headers, yet an Aidoku
 * source is allowed to send exactly those upstream. The source's allow-listed headers therefore
 * travel together in one base64-encoded header envelope, which `/api/aidoku` decodes and restores
 * on the upstream request.
 */
import type { AidokuHttpRequest, AidokuHttpResponse, AidokuWorkerConfig } from "./aidoku-protocol";

/** The browser-settable header carrying the source's allow-listed request headers. */
export const AIDOKU_HEADERS_HEADER = "x-aidoku-headers";

/**
 * Source headers the proxy accepts; keep in step with `HEADER_ALLOW` in `server/aidoku-proxy.mjs`.
 * These travel through the envelope rather than as direct XHR headers.
 */
const TUNNELED_HEADERS = new Set([
  "user-agent",
  "referer",
  "origin",
  "accept",
  "accept-language",
  "cookie",
  "content-type",
]);

const FORBIDDEN_HEADERS = new Set([
  "accept-charset",
  "accept-encoding",
  "access-control-request-headers",
  "access-control-request-method",
  "connection",
  "content-length",
  "cookie",
  "cookie2",
  "date",
  "dnt",
  "expect",
  "host",
  "keep-alive",
  "origin",
  "referer",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
  "via",
  "x-aidoku-headers",
]);

function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Build the header envelope, or `undefined` when the request has no tunneled headers. */
export function encodeAidokuHeaders(
  headers: Record<string, string>,
  userAgent?: string,
): string | undefined {
  const forwarded: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (!TUNNELED_HEADERS.has(lower) || typeof value !== "string" || value === "") continue;
    forwarded[lower] = value;
  }
  if (forwarded["user-agent"] === undefined && userAgent !== undefined && userAgent !== "") {
    forwarded["user-agent"] = userAgent;
  }
  if (Object.keys(forwarded).length === 0) return undefined;
  return base64Utf8(JSON.stringify(forwarded));
}

function proxyUrl(config: AidokuWorkerConfig, target: string): string {
  const separator = config.proxyBase.includes("?") ? "&" : "?";
  let url = `${config.proxyBase}${separator}url=${encodeURIComponent(target)}`;
  if (config.token !== undefined && config.token !== "") {
    url += `&token=${encodeURIComponent(config.token)}`;
  }
  return url;
}

export function aidokuRequest(req: AidokuHttpRequest, config: AidokuWorkerConfig): AidokuHttpResponse {
  const xhr = new XMLHttpRequest();
  xhr.open(req.method, proxyUrl(config, req.url), false);
  xhr.responseType = "arraybuffer";
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (
      TUNNELED_HEADERS.has(lower) ||
      FORBIDDEN_HEADERS.has(lower) ||
      lower.startsWith("proxy-")
    ) {
      continue;
    }
    try {
      xhr.setRequestHeader(key, value);
    } catch {
      // Some headers are not settable by a browser; the proxy adds defaults.
    }
  }
  const envelope = encodeAidokuHeaders(req.headers, config.userAgent);
  if (envelope !== undefined) xhr.setRequestHeader(AIDOKU_HEADERS_HEADER, envelope);
  if (req.body === undefined) {
    xhr.send(null);
  } else {
    const body = new Uint8Array(req.body.length);
    body.set(req.body);
    xhr.send(body);
  }
  if (xhr.status === 0) throw new Error("the Aidoku proxy request returned status 0");
  const body = new Uint8Array(xhr.response ?? new ArrayBuffer(0));
  let finalUrl = req.url;
  const finalHeader = xhr.getResponseHeader("x-aidoku-final-url");
  if (finalHeader) {
    try {
      finalUrl = decodeURIComponent(finalHeader);
    } catch {
      finalUrl = finalHeader;
    }
  }
  return { status: xhr.status, url: finalUrl, body };
}
