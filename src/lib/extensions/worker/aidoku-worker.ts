/**
 * The browser Worker entry point for Aidoku WebAssembly sources.
 *
 * Everything testable lives in `aidoku-core.ts` and `aidoku-transport.ts`; this file only connects
 * the core to the worker message port, linkedom, and same-origin synchronous XHR through
 * `/api/aidoku`. Keeping the bootstrap thin means the import semantics and the wire can be
 * exercised in Node without a browser.
 */
import { parseHTML } from "linkedom";
import { createAidokuCore } from "./aidoku-core";
import { aidokuRequest } from "./aidoku-transport";
import type { AidokuHostToWorker, AidokuHttpResponse } from "./aidoku-protocol";

const core = createAidokuCore({
  post: (message) => (self as unknown as Worker).postMessage(message),
  io: {
    parseHtml: (html) => parseHTML(html).document as unknown as Document,
    request: (req, config): AidokuHttpResponse => aidokuRequest(req, config),
  },
});

self.addEventListener("message", (event) => {
  core.handle((event as MessageEvent).data as AidokuHostToWorker);
});
