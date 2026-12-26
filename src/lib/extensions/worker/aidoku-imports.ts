/**
 * The measured v3 Aidoku import set, answered against linkedom and a host-provided HTTP request.
 *
 * The store maps the integer handles (`Rid`) a source passes across the wasm boundary back to the
 * DOM nodes, lists, strings and request/response state they name. Only the 33 names in
 * `AIDOKU_IMPORT_TABLE` are provided; an unexpected import is refused at compile time by
 * `missingImports()` rather than defaulted. The older HTML mutation entry points stay callable as
 * non-enumerable stubs returning -1 so an unexpected call fails cleanly instead of trapping.
 */
import type {
  AidokuHttpRequest,
  AidokuHttpResponse,
  AidokuWorkerConfig,
} from "./aidoku-protocol";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const HTTP_METHODS = [
  "GET",
  "POST",
  "PUT",
  "HEAD",
  "DELETE",
  "PATCH",
  "OPTIONS",
  "CONNECT",
  "TRACE",
] as const;

// linkedom's nodes are DOM-shaped but are not TypeScript's lib.dom classes.
type DomNode = any;

type AidokuHandle =
  | { kind: "string"; data: Uint8Array }
  | { kind: "list"; items: DomNode[]; baseUri: string }
  | { kind: "node"; node: DomNode; baseUri: string }
  | { kind: "document"; document: DomNode; baseUri: string }
  | {
      kind: "request";
      method: string;
      url: string;
      headers: Array<[string, string]>;
      body: Uint8Array | null;
      response: { status: number; url: string; body: Uint8Array } | null;
    };

export interface AidokuImportsContext {
  memory(): WebAssembly.Memory;
  parseHtml(html: string): Document;
  request(req: AidokuHttpRequest, config: AidokuWorkerConfig): AidokuHttpResponse;
  config: AidokuWorkerConfig;
  print(message: string): void;
}

/** The handle allocator shared with the core for query strings and filter postcard bytes. */
export interface AidokuImportHandles {
  putString(value: string): number;
  putBuffer(bytes: Uint8Array): number;
}

const stores = new WeakMap<
  WebAssembly.Imports,
  {
    putString(value: string): number;
    putBuffer(bytes: Uint8Array): number;
  }
>();

/**
 * The handle allocator behind an imports object returned by `createAidokuImports`.
 *
 * The core allocates a query string and an empty filter postcard in the same store the imports
 * answer `std.buffer_len`/`std.read_buffer` from.
 */
export function aidokuImportHandles(imports: WebAssembly.Imports): AidokuImportHandles {
  const store = stores.get(imports);
  if (store === undefined) throw new Error("these imports were not created by createAidokuImports()");
  return store;
}

function nodeKind(node: DomNode): number {
  if (!node) return 0;
  switch (node.nodeType) {
    case 1:
      return 5; // Element
    case 3:
      return 2; // Text
    case 8:
      return 4; // Comment
    case 9:
      return 7; // Document
    default:
      return 1; // Node
  }
}

function ownText(node: DomNode): string | null {
  if (!node) return null;
  if (node.nodeType === 3) return node.textContent ?? "";
  let direct = "";
  let sawText = false;
  for (const child of node.childNodes ?? []) {
    if (child.nodeType === 3) {
      direct += child.textContent ?? "";
      sawText = true;
    }
  }
  if (sawText) return direct;
  for (const child of node.childNodes ?? []) {
    const nested = ownText(child);
    if (nested !== null) return nested;
  }
  return null;
}

function resolveAttr(node: DomNode, rawName: string, baseUri: string): string | null {
  const hasAbs = rawName.startsWith("abs:");
  const name = hasAbs ? rawName.slice(4) : rawName;
  if (typeof node?.getAttribute !== "function") return null;
  const value = node.getAttribute(name);
  if (value === null || value === undefined) return null;
  if (!hasAbs) return String(value);
  if (baseUri) {
    try {
      return new URL(String(value), baseUri).href;
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function createAidokuImports(ctx: AidokuImportsContext): WebAssembly.Imports {
  let nextRid = 1;
  const store = new Map<number, AidokuHandle>();

  const put = (handle: AidokuHandle): number => {
    const rid = nextRid++;
    store.set(rid, handle);
    return rid;
  };
  const get = (rid: number): AidokuHandle | undefined => store.get(rid);
  const putString = (value: string): number =>
    put({ kind: "string", data: encoder.encode(value) });
  const putBuffer = (bytes: Uint8Array): number =>
    put({ kind: "string", data: new Uint8Array(bytes) });
  const putList = (items: DomNode[], baseUri: string): number =>
    put({ kind: "list", items, baseUri });
  const putNode = (node: DomNode, baseUri: string): number =>
    put({ kind: "node", node, baseUri });
  const putDocument = (document: DomNode, baseUri: string): number =>
    put({ kind: "document", document, baseUri });

  const memoryBytes = (): Uint8Array => new Uint8Array(ctx.memory().buffer);
  const readString = (ptr: number, length: number): string =>
    decoder.decode(memoryBytes().subarray(ptr, ptr + length));

  function elementsOf(item: AidokuHandle | undefined): DomNode[] | null {
    if (!item) return null;
    if (item.kind === "document") return [item.document];
    if (item.kind === "node") return [item.node];
    if (item.kind === "list") return item.items;
    return null;
  }

  function baseUriOf(item: AidokuHandle | undefined): string | null {
    if (!item) return null;
    if (item.kind === "node" || item.kind === "list" || item.kind === "document") {
      return item.baseUri;
    }
    return null;
  }

  const html: Record<string, (...args: number[]) => unknown> = {
    select_first(rid, selectorPtr, selectorLen) {
      const item = get(rid);
      const roots = elementsOf(item);
      const baseUri = baseUriOf(item);
      if (roots === null || baseUri === null) return -1;
      const selector = readString(selectorPtr, selectorLen);
      try {
        for (const root of roots) {
          const candidate =
            root.nodeType === 9
              ? root.querySelector(selector)
              : root.matches?.(selector)
                ? root
                : root.querySelector(selector);
          if (candidate) return putNode(candidate, baseUri);
        }
      } catch {
        return -4;
      }
      return -5;
    },
    select(rid, selectorPtr, selectorLen) {
      const item = get(rid);
      const roots = elementsOf(item);
      const baseUri = baseUriOf(item);
      if (roots === null || baseUri === null) return -1;
      const selector = readString(selectorPtr, selectorLen);
      const found: DomNode[] = [];
      try {
        for (const root of roots) {
          if (root.nodeType === 9) {
            found.push(...Array.from(root.querySelectorAll(selector)));
          } else {
            if (root.matches?.(selector)) found.push(root);
            found.push(...Array.from(root.querySelectorAll(selector)));
          }
        }
      } catch {
        return -4;
      }
      return putList(found, baseUri);
    },
    size(rid) {
      const item = get(rid);
      return item?.kind === "list" ? item.items.length : -1;
    },
    get(rid, index) {
      const item = get(rid);
      if (item?.kind !== "list") return -1;
      const node = item.items[index];
      if (!node) return -1;
      return putNode(node, item.baseUri);
    },
    attr(rid, keyPtr, keyLen) {
      const item = get(rid);
      const nodes = item?.kind === "list" ? item.items : item?.kind === "node" ? [item.node] : null;
      const baseUri = baseUriOf(item);
      if (!nodes || baseUri === null) return -1;
      const key = readString(keyPtr, keyLen);
      for (const node of nodes) {
        const value = resolveAttr(node, key, baseUri);
        if (value !== null) return putString(value);
      }
      return -5;
    },
    html(rid) {
      const item = get(rid);
      if (!item) return -1;
      if (item.kind === "node") return putString(String(item.node.innerHTML ?? ""));
      if (item.kind === "list") {
        return putString(item.items.map((node) => String(node.innerHTML ?? "")).join(""));
      }
      return -1;
    },
    text(rid) {
      const item = get(rid);
      if (!item) return -1;
      if (item.kind === "node") return putString(String(item.node.textContent ?? "").trim());
      if (item.kind === "list") {
        const text = item.items.map((node) => String(node.textContent ?? "")).join("").trim();
        return putString(text);
      }
      return -1;
    },
    own_text(rid) {
      const item = get(rid);
      if (item?.kind !== "node" && item?.kind !== "list") return -1;
      if (item.kind === "list") {
        for (const node of item.items) {
          const text = ownText(node);
          if (text !== null) return putString(text);
        }
        return -5;
      }
      const text = ownText(item.node);
      return text === null ? -5 : putString(text);
    },
    data(rid) {
      const item = get(rid);
      if (item?.kind !== "node") return -1;
      const value = item.node.data ?? item.node.textContent;
      if (value === undefined || value === null) return -5;
      return putString(String(value));
    },
    has_class(rid, classPtr, classLen) {
      const item = get(rid);
      if (item?.kind !== "node") return -1;
      const want = readString(classPtr, classLen).toLowerCase();
      const classes = String(item.node.getAttribute?.("class") ?? "")
        .toLowerCase()
        .split(/\s+/);
      return classes.includes(want) ? 1 : 0;
    },
    tag_name(rid) {
      const item = get(rid);
      if (item?.kind !== "node") return -1;
      const name = item.node.localName ?? item.node.tagName;
      return name ? putString(String(name).toLowerCase()) : -5;
    },
    children(rid) {
      const item = get(rid);
      if (item?.kind !== "node") return -1;
      return putList(Array.from(item.node.children ?? []), item.baseUri);
    },
    child_nodes(rid) {
      const item = get(rid);
      if (item?.kind !== "node") return -1;
      return putList(Array.from(item.node.childNodes ?? []), item.baseUri);
    },
    base_uri(rid) {
      const baseUri = baseUriOf(get(rid));
      if (!baseUri) return -5;
      return putString(baseUri);
    },
    kind(rid) {
      const item = get(rid);
      if (!item) return -1;
      if (item.kind === "list") return 6;
      if (item.kind === "document") return 7;
      if (item.kind === "node") return nodeKind(item.node);
      return 0;
    },
  };

  // Mutation entry points older sources may look for; not among the 33 measured v3 imports, and
  // non-enumerable so the module surface stays exactly the measured table.
  for (const name of [
    "set_text",
    "set_html",
    "prepend",
    "append",
    "remove",
    "set_attr",
    "remove_attr",
    "add_class",
    "remove_class",
  ]) {
    Object.defineProperty(html, name, {
      enumerable: false,
      value: () => -1,
    });
  }

  const std = {
    destroy(rid: number): void {
      store.delete(rid);
    },
    parse_date(): number {
      return -5;
    },
    current_date(): number {
      return Date.now() / 1000;
    },
    buffer_len(rid: number): number {
      const item = get(rid);
      return item?.kind === "string" ? item.data.length : -1;
    },
    read_buffer(rid: number, ptr: number, size: number): number {
      const item = get(rid);
      if (item?.kind !== "string" || size > item.data.length) return -1;
      memoryBytes().set(item.data.subarray(0, size), ptr);
      return 0;
    },
  };

  const env = {
    print(ptr: number, len: number): void {
      ctx.print(readString(ptr, len));
    },
    send_partial_result(): void {
      // No partial-result transport: the proven search call returns one page result.
    },
    abort(): void {
      // Like the measured host: let the source's following `unreachable` trap the wasm call,
      // which the core reports as a failed call.
    },
  };

  const net = {
    init(method: number): number {
      const name = HTTP_METHODS[method];
      if (name === undefined) return -3;
      return put({
        kind: "request",
        method: name,
        url: "",
        headers: [],
        body: null,
        response: null,
      });
    },
    set_url(rid: number, ptr: number, len: number): number {
      const request = get(rid);
      if (request?.kind !== "request") return -1;
      request.url = readString(ptr, len);
      return 0;
    },
    set_header(rid: number, keyPtr: number, keyLen: number, valPtr: number, valLen: number): number {
      const request = get(rid);
      if (request?.kind !== "request") return -1;
      const key = readString(keyPtr, keyLen);
      const value = readString(valPtr, valLen);
      const existing = request.headers.findIndex(
        ([name]) => name.toLowerCase() === key.toLowerCase(),
      );
      if (existing >= 0) request.headers[existing] = [key, value];
      else request.headers.push([key, value]);
      return 0;
    },
    set_body(rid: number, ptr: number, len: number): number {
      const request = get(rid);
      if (request?.kind !== "request") return -1;
      request.body = memoryBytes().slice(ptr, ptr + len);
      return 0;
    },
    send(rid: number): number {
      const request = get(rid);
      if (request?.kind !== "request") return -1;
      if (!request.url) return -4;
      const outgoing: AidokuHttpRequest = {
        method: request.method as AidokuHttpRequest["method"],
        url: request.url,
        headers: Object.fromEntries(request.headers),
        ...(request.body === null ? {} : { body: request.body }),
      };
      let response: AidokuHttpResponse;
      try {
        response = ctx.request(outgoing, ctx.config);
      } catch {
        return -10;
      }
      if (!response || response.status === 0) return -10;
      request.response = {
        status: response.status,
        url: response.url,
        body: response.body,
      };
      return 0;
    },
    html(rid: number): number {
      const request = get(rid);
      if (request?.kind !== "request") return -1;
      if (!request.response) return -8;
      const text = decoder.decode(request.response.body);
      const document = ctx.parseHtml(text);
      return putDocument(document, request.response.url);
    },
    data_len(rid: number): number {
      const request = get(rid);
      if (request?.kind !== "request") return -1;
      if (!request.response) return -8;
      return request.response.body.length;
    },
    read_data(rid: number, ptr: number, size: number): number {
      const request = get(rid);
      if (request?.kind !== "request") return -1;
      if (!request.response) return -8;
      const data = request.response.body;
      if (size > data.length) return -11;
      memoryBytes().set(data.subarray(0, size), ptr);
      return 0;
    },
    get_status_code(rid: number): number {
      const request = get(rid);
      if (request?.kind !== "request") return -1;
      if (!request.response) return -8;
      return request.response.status;
    },
  };

  const defaults: Record<string, (...args: number[]) => unknown> = {
    get(keyPtr, keyLen) {
      const key = readString(keyPtr, keyLen);
      const value = ctx.config.settings?.[key];
      return value === undefined ? -2 : putString(value);
    },
  };
  Object.defineProperty(defaults, "set", { enumerable: false, value: () => -1 });

  const imports = { html, std, env, net, defaults } as unknown as WebAssembly.Imports;
  stores.set(imports, { putString, putBuffer });
  return imports;
}
