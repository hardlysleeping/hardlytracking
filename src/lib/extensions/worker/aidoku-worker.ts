/**
 * The browser Worker entry point for Aidoku WebAssembly sources.
 *
 * Everything testable lives in `aidoku-core.ts`; this file only connects the core to the worker
 * message port, linkedom, and same-origin synchronous XHR through `/api/aidoku`. Keeping the
 * bootstrap thin means the import semantics and the wire can be exercised in Node without a browser.
 */
import { parseHTML } from "linkedom";
import { createAidokuCore } from "./aidoku-core";
import type {
  AidokuHostToWorker,
  AidokuHttpRequest,
  AidokuHttpResponse,
  AidokuWorkerConfig,
} from "./aidoku-protocol";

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
]);

function proxyUrl(config: AidokuWorkerConfig, target: string): string {
  const separator = config.proxyBase.includes("?") ? "&" : "?";
  let url = `${config.proxyBase}${separator}url=${encodeURIComponent(target)}`;
  if (config.token !== undefined && config.token !== "") {
    url += `&token=${encodeURIComponent(config.token)}`;
  }
  return url;
}

function request(req: AidokuHttpRequest, config: AidokuWorkerConfig): AidokuHttpResponse {
  const xhr = new XMLHttpRequest();
  xhr.open(req.method, proxyUrl(config, req.url), false);
  xhr.responseType = "arraybuffer";
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower) || lower.startsWith("proxy-")) continue;
    try {
      xhr.setRequestHeader(key, value);
    } catch {
      // Some headers are not settable by a browser; the proxy adds defaults.
    }
  }
  if (config.userAgent !== undefined && config.userAgent !== "") {
    try {
      xhr.setRequestHeader("User-Agent", config.userAgent);
    } catch {
      // Browsers may refuse a script-set User-Agent; the proxy then uses its default.
    }
  }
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

const core = createAidokuCore({
  post: (message) => (self as unknown as Worker).postMessage(message),
  io: {
    parseHtml: (html) => parseHTML(html).document as unknown as Document,
    request,
  },
});

self.addEventListener("message", (event) => {
  core.handle((event as MessageEvent).data as AidokuHostToWorker);
});
