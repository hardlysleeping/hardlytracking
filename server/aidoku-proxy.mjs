/**
 * Guarded HTTP transport for Aidoku WebAssembly extensions.
 *
 * Wasm network access is synchronous XHR through same-origin `/api/aidoku?url=…`. A
 * downloaded extension has no other network path, so this route is the one place its
 * requests leave the browser: http(s) only, never a private address, GET/POST only,
 * allow-listed request headers only, and bounded request/response sizes and time.
 * Redirects are followed manually, one validated hop at a time, and the landed URL is
 * returned in `x-aidoku-final-url` (percent-encoded) so the extension sees the final address.
 */
import { isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { privateHost } from "./komga-target.mjs";

export const AIDOKU_REQUEST_MAX_BYTES = 4 * 1024 * 1024;
export const AIDOKU_RESPONSE_MAX_BYTES = 32 * 1024 * 1024;
export const AIDOKU_DEADLINE_MS = 30_000;

/** Request headers an extension may pass through; everything else is dropped. */
const HEADER_ALLOW = new Set([
  "user-agent",
  "referer",
  "origin",
  "accept",
  "accept-language",
  "cookie",
  "content-type",
]);

/** Browser-settable envelope carrying the source's allow-listed headers. */
const HEADER_ENVELOPE = "x-aidoku-headers";

const DEFAULT_USER_AGENT = "Mozilla/5.0 (Linux; Android 13; HardlyTracking)";

/**
 * `?url=` -> the target to fetch, or a `{ status, error }` refusal.
 *
 * Takes the requested URL and the request method so both the scheme/host guard and
 * the GET/POST-only rule live in one testable function.
 */
export function aidokuTarget(url, method = "GET") {
  if (method !== "GET" && method !== "POST") {
    return { status: 405, error: "only GET and POST are proxied" };
  }
  if (typeof url !== "string" || url === "") {
    return { status: 400, error: "missing url" };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { status: 400, error: "bad url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { status: 400, error: "only http(s)" };
  }
  if (privateHost(parsed.hostname)) {
    return { status: 403, error: "private address refused" };
  }
  return { url: parsed.toString(), method };
}

function refuse(response, status, error) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ error }));
}

/** Decode the source-header envelope, keeping only the allow-listed string values. */
function decodeHeaderEnvelope(raw) {
  if (typeof raw !== "string" || raw === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const headers = {};
  for (const [name, value] of Object.entries(parsed)) {
    const lower = name.toLowerCase();
    if (HEADER_ALLOW.has(lower) && typeof value === "string" && value !== "") {
      headers[lower] = value;
    }
  }
  return headers;
}

function abortError() {
  const error = new Error("the Aidoku proxy deadline expired");
  error.name = "AbortError";
  return error;
}

/** Race an async lookup against the proxy's abort signal so a stalled resolver cannot pin it. */
function withinAbort(promise, signal) {
  if (signal === undefined) return promise;
  const settled = Promise.resolve(promise);
  // If abort wins, the lookup may still reject later; treat that rejection as handled.
  settled.catch(() => undefined);
  if (signal.aborted) return Promise.reject(abortError());
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([settled, aborted]).finally(() => {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  });
}

/**
 * Reject a hostname whose resolved addresses include any private/loopback target.
 * IP literals were already checked by aidokuTarget and skip lookup. This runs before
 * fetch; a hostname whose answer changes between lookup and fetch (DNS rebinding)
 * remains a time-of-check/time-of-use limitation because fetch resolves independently.
 */
async function privateResolution(hostname, lookupHost, signal) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0) return null;
  let rows;
  try {
    rows = await withinAbort(lookupHost(host), signal);
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (error?.name === "AbortError") throw error;
    return { status: 502, error: "could not resolve host" };
  }
  if (signal?.aborted) throw abortError();
  const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
  if (list.length === 0) return { status: 502, error: "could not resolve host" };
  for (const row of list) {
    const address = typeof row === "string" ? row : row?.address;
    if (typeof address !== "string") return { status: 502, error: "could not resolve host" };
    if (privateHost(address)) return { status: 403, error: "private address refused" };
  }
  return null;
}

export async function serveAidoku(request, response, options = {}) {
  const incoming = new URL(request.url ?? "/", "http://localhost");
  const method = request.method ?? "GET";
  const target = aidokuTarget(incoming.searchParams.get("url"), method);
  if (target.error !== undefined) {
    refuse(response, target.status, target.error);
    return;
  }

  const envelope = decodeHeaderEnvelope(request.headers[HEADER_ENVELOPE]);
  if (envelope === null) {
    refuse(response, 400, "bad header envelope");
    return;
  }
  const headers = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (HEADER_ALLOW.has(name) && typeof value === "string" && value !== "") headers[name] = value;
  }
  // Same-origin XHR attaches the app's cookies and page context automatically. Only
  // the source envelope can supply these values for a third-party destination.
  delete headers.cookie;
  delete headers.origin;
  delete headers.referer;
  Object.assign(headers, envelope);
  if (!headers["user-agent"]) headers["user-agent"] = DEFAULT_USER_AGENT;
  // Plain bytes in, plain bytes out: no compressed upstream body whose encoding we would
  // have to describe separately from the decoded length we hand the page.
  headers["accept-encoding"] = "identity";

  let payload;
  if (method === "POST") {
    const stated = Number.parseInt(request.headers["content-length"] ?? "", 10);
    if (Number.isFinite(stated) && stated > AIDOKU_REQUEST_MAX_BYTES) {
      refuse(response, 413, "request too large");
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > AIDOKU_REQUEST_MAX_BYTES) {
        refuse(response, 413, "request too large");
        return;
      }
      chunks.push(chunk);
    }
    payload = Buffer.concat(chunks);
  }

  const deadlineMs =
    typeof options.deadlineMs === "number" && options.deadlineMs > 0
      ? options.deadlineMs
      : AIDOKU_DEADLINE_MS;
  // Test-only seam: production passes nothing and uses the real fetch. It lets the HTTP
  // tests drive a real local upstream through a public-looking origin without weakening
  // the privateHost guard or exposing any guard-disabling switch to the running server.
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const lookupHost =
    options.lookup ?? ((host) => dnsLookup(host, { all: true, verbatim: true }));
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deadlineMs);

  try {
    const initialResolution = await privateResolution(
      new URL(target.url).hostname,
      lookupHost,
      controller.signal,
    );
    if (initialResolution !== null) {
      refuse(response, initialResolution.status, initialResolution.error);
      return;
    }
    const redirectStatuses = new Set([301, 302, 303, 307, 308]);
    const maxRedirects = 5;
    let currentUrl = target.url;
    let currentMethod = method;
    let currentBody = payload;
    let hops = 0;
    let upstream;

    while (true) {
      upstream = await doFetch(currentUrl, {
        method: currentMethod,
        headers,
        body: currentBody,
        redirect: "manual",
        signal: controller.signal,
      });

      if (!redirectStatuses.has(upstream.status)) break;
      const location = upstream.headers.get("location");
      if (location === null) break;
      // Never follow a redirect with fetch's own redirect handling: every hop goes
      // through aidokuTarget so a public URL cannot bounce the proxy to a private one.
      try {
        if (upstream.body !== null) await upstream.body.cancel();
      } catch {
        // A body that cannot be drained is not a reason to keep the redirect response.
      }
      if (hops >= maxRedirects) {
        refuse(response, 502, "too many redirects");
        return;
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        refuse(response, 502, "bad redirect location");
        return;
      }
      // 303 switches to GET, and 301/302 do the same for POST (fetch's own rule);
      // 307/308 repeat the method and body.
      let nextMethod = currentMethod;
      let nextBody = currentBody;
      if (
        (upstream.status === 303 && currentMethod !== "GET") ||
        ((upstream.status === 301 || upstream.status === 302) && currentMethod === "POST")
      ) {
        nextMethod = "GET";
        nextBody = undefined;
      }
      const hop = aidokuTarget(nextUrl, nextMethod);
      if (hop.error !== undefined) {
        refuse(response, hop.status, hop.error);
        return;
      }
      const hopResolution = await privateResolution(
        new URL(hop.url).hostname,
        lookupHost,
        controller.signal,
      );
      if (hopResolution !== null) {
        refuse(response, hopResolution.status, hopResolution.error);
        return;
      }
      // Do not carry the client's cookies across an origin boundary.
      if (new URL(hop.url).origin !== new URL(currentUrl).origin) delete headers.cookie;
      hops += 1;
      currentUrl = hop.url;
      currentMethod = nextMethod;
      currentBody = nextBody;
    }

    const stated = Number.parseInt(upstream.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(stated) && stated > AIDOKU_RESPONSE_MAX_BYTES) {
      controller.abort();
      refuse(response, 413, "response too large");
      return;
    }

    let bytes;
    if (upstream.body === null) {
      bytes = Buffer.alloc(0);
    } else {
      const chunks = [];
      let size = 0;
      for await (const chunk of upstream.body) {
        size += chunk.length;
        if (size > AIDOKU_RESPONSE_MAX_BYTES) {
          controller.abort();
          refuse(response, 413, "response too large");
          return;
        }
        chunks.push(chunk);
      }
      bytes = Buffer.concat(chunks);
    }

    const type = upstream.headers.get("content-type") ?? "application/octet-stream";
    response.writeHead(upstream.status, {
      "Content-Type": type,
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-store",
      "x-aidoku-final-url": encodeURIComponent(currentUrl),
    });
    response.end(bytes);
  } catch (error) {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    if (timedOut || error?.name === "AbortError" || error?.name === "TimeoutError") {
      refuse(response, 504, "upstream timed out");
    } else {
      refuse(response, 502, "upstream fetch failed");
    }
  } finally {
    clearTimeout(timer);
  }
}
