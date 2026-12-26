/**
 * The Aidoku worker core: compile a package's wasm, answer imports, and route one search call.
 *
 * Kept separate from the browser Worker bootstrap and from Node's linkedom/XHR wiring so the real
 * wasm can be loaded and searched in a unit test through a plain message list.
 */
import { decodeResultBuffer, missingImports } from "../../hosts/wasm/abi";
import { decodeMangaPageResult } from "../../hosts/wasm/postcard";
import { aidokuImportHandles, createAidokuImports, type AidokuImportHandles } from "./aidoku-imports";
import {
  AIDOKU_PROTOCOL,
  type AidokuError,
  type AidokuHostToWorker,
  type AidokuHttpRequest,
  type AidokuHttpResponse,
  type AidokuWorkerConfig,
  type AidokuWorkerToHost,
} from "./aidoku-protocol";

export interface AidokuCoreIo {
  parseHtml(html: string): Document;
  request(req: AidokuHttpRequest, config: AidokuWorkerConfig): AidokuHttpResponse;
}

export interface AidokuCoreOptions {
  post(message: AidokuWorkerToHost): void;
  io: AidokuCoreIo;
}

export interface AidokuCore {
  handle(message: AidokuHostToWorker): void;
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

function threw(error: unknown): AidokuError {
  return { code: "threw", message: error instanceof Error ? error.message : String(error) };
}

export function createAidokuCore(options: AidokuCoreOptions): AidokuCore {
  let instance: WebAssembly.Instance | null = null;
  let handles: AidokuImportHandles | null = null;
  let config: AidokuWorkerConfig = { proxyBase: "" };
  let packageId = "";
  let loaded = false;

  function clear(): void {
    instance = null;
    handles = null;
    loaded = false;
  }

  function load(message: Extract<AidokuHostToWorker, { type: "load" }>): void {
    clear();
    packageId = message.packageId;
    if (message.protocol !== AIDOKU_PROTOCOL) {
      options.post({
        type: "failed",
        error: {
          code: "threw",
          message: `unsupported Aidoku worker protocol ${message.protocol}; expected ${AIDOKU_PROTOCOL}`,
        },
      });
      return;
    }
    config = message.config ?? { proxyBase: "" };
    try {
      const wasm = decodeBase64(message.wasmBase64);
      const module = new WebAssembly.Module(wasm);
      const missing = missingImports(WebAssembly.Module.imports(module));
      if (missing.length > 0) {
        throw new Error(`the Aidoku source needs imports this host does not provide: ${missing.join(", ")}`);
      }
      const imports = createAidokuImports({
        memory: () => {
          const memory = instance?.exports.memory as WebAssembly.Memory | undefined;
          if (!memory) throw new Error("the Aidoku source has no memory export");
          return memory;
        },
        parseHtml: (html) => options.io.parseHtml(html),
        request: (req, cfg) => options.io.request(req, cfg),
        config,
        print: () => {},
      });
      handles = aidokuImportHandles(imports);
      const created = new WebAssembly.Instance(module, imports);
      instance = created;
      const exports = created.exports;
      const memory = exports.memory as WebAssembly.Memory | undefined;
      if (!memory) throw new Error("the Aidoku source has no memory export");
      if (typeof exports.start !== "function") throw new Error("the Aidoku source has no start() export");
      if (typeof exports.get_search_manga_list !== "function") {
        throw new Error("the Aidoku source has no get_search_manga_list() export");
      }
      (exports.start as () => void)();
      loaded = true;
      options.post({ type: "ready", protocol: AIDOKU_PROTOCOL });
    } catch (error) {
      clear();
      options.post({ type: "failed", error: threw(error) });
    }
  }

  function search(id: number, args: unknown[]): void {
    if (!loaded || instance === null || handles === null) {
      options.post({
        type: "result",
        id,
        ok: false,
        error: { code: "threw", message: "the source is not loaded" },
      });
      return;
    }
    const [query, page] = args;
    if (typeof query !== "string" || typeof page !== "number") {
      options.post({
        type: "result",
        id,
        ok: false,
        error: { code: "threw", message: "search() expects a query string and a page number" },
      });
      return;
    }
    try {
      const exports = instance.exports;
      const memory = exports.memory as WebAssembly.Memory;
      const queryRid = handles.putString(query);
      const filtersRid = handles.putBuffer(new Uint8Array([0]));
      const getList = exports.get_search_manga_list as (
        queryRid: number,
        page: number,
        filtersRid: number,
      ) => number;
      const resultPtr = getList(queryRid, page, filtersRid);
      const result = decodeResultBuffer(new Uint8Array(memory.buffer), resultPtr);
      if (result.kind === "ok") {
        const payload = new Uint8Array(result.payload);
        if (resultPtr >= 0 && typeof exports.free_result === "function") {
          try {
            (exports.free_result as (ptr: number) => void)(resultPtr);
          } catch {
            // A free_result that refuses this pointer does not invalidate the copied payload.
          }
        }
        options.post({ type: "result", id, ok: true, value: decodeMangaPageResult(payload) });
        return;
      }
      if (resultPtr >= 0 && typeof exports.free_result === "function") {
        try {
          (exports.free_result as (ptr: number) => void)(resultPtr);
        } catch {
          // Best effort only; the error message has already been decoded.
        }
      }
      options.post({
        type: "result",
        id,
        ok: false,
        error: { code: "threw", message: result.message },
      });
    } catch (error) {
      options.post({ type: "result", id, ok: false, error: threw(error) });
    }
  }

  return {
    handle(message) {
      switch (message.type) {
        case "load":
          load(message);
          return;
        case "call":
          if (message.method !== "search") {
            const source = packageId === "" ? "the source" : packageId;
            options.post({
              type: "result",
              id: message.id,
              ok: false,
              error: {
                code: "unsupported",
                message: `${source} has no ${String(message.method)}()`,
              },
            });
            return;
          }
          search(message.id, message.args);
          return;
        case "dispose":
          clear();
          config = { proxyBase: "" };
          packageId = "";
          return;
      }
    },
  };
}
