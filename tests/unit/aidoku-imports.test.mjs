import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

import { AIDOKU_IMPORT_TABLE } from "../../src/lib/hosts/wasm/abi.ts";
import { createAidokuImports } from "../../src/lib/extensions/worker/aidoku-imports.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const IN_PTR = 1024;
const OUT_PTR = 4096;
const READ_PTR = 8192;

const PAGE = `<html><body>
  <div class="card">
    <!--note-->
    <p id="own">direct <span class="tag">nested</span></p>
    <a class="link" href="/manga/x"> Go </a>
    <img data-src="/img/x.jpg">
  </div>
</body></html>`;

function writeStringAt(memory, offset, value) {
  const bytes = encoder.encode(value);
  new Uint8Array(memory.buffer).set(bytes, offset);
  return [offset, bytes.length];
}

const writeString = (memory, value) => writeStringAt(memory, IN_PTR, value);

const writeBytesAt = (memory, offset, bytes) => {
  new Uint8Array(memory.buffer).set(bytes, offset);
  return [offset, bytes.length];
};

const writeBytes = (memory, bytes) => writeBytesAt(memory, IN_PTR, bytes);

function readHandleString(imports, memory, rid) {
  const length = imports.std.buffer_len(rid);
  assert.ok(length >= 0, `expected a data handle, got ${length}`);
  assert.equal(imports.std.read_buffer(rid, READ_PTR, length), 0);
  return decoder.decode(new Uint8Array(memory.buffer, READ_PTR, length));
}

function setup({ settings = {}, request } = {}) {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const printed = [];
  const requests = [];
  const ctx = {
    memory: () => memory,
    parseHtml: (html) => parseHTML(html).document,
    request: (req, config) => {
      requests.push({ req, config });
      if (request !== undefined) return request(req, config);
      return {
        status: 200,
        url: "https://example.test/base/search",
        body: encoder.encode(PAGE),
      };
    },
    config: { proxyBase: "/api/aidoku", settings },
    print: (message) => printed.push(message),
  };
  const imports = createAidokuImports(ctx);
  return { memory, imports, printed, requests, ctx };
}

function respond(imports, memory, url, methodIndex = 0) {
  const rid = imports.net.init(methodIndex);
  const [ptr, len] = writeString(memory, url);
  assert.equal(imports.net.set_url(rid, ptr, len), 0);
  assert.equal(imports.net.send(rid), 0);
  return rid;
}

test("the imports expose exactly the measured 33 v3 names", () => {
  const { imports } = setup();
  assert.deepEqual(Object.keys(imports).sort(), Object.keys(AIDOKU_IMPORT_TABLE).sort());
  const names = [];
  for (const [module, expected] of Object.entries(AIDOKU_IMPORT_TABLE)) {
    const actual = Object.keys(imports[module]);
    assert.deepEqual(actual.sort(), [...expected].sort(), `${module} names`);
    for (const name of actual) {
      assert.equal(typeof imports[module][name], "function", `${module}.${name}`);
      names.push(`${module}:${name}`);
    }
  }
  assert.equal(names.length, 33);
});

test("net keeps request state, sends bytes through ctx.request and exposes response data", () => {
  const { memory, imports, requests } = setup();
  const body = new Uint8Array([1, 2, 3, 4]);

  const rid = imports.net.init(1); // POST
  assert.ok(rid > 0);
  assert.equal(imports.net.send(rid), -4, "missing url");

  const [urlPtr, urlLen] = writeString(memory, "https://example.test/search?q=naruto");
  assert.equal(imports.net.set_url(rid, urlPtr, urlLen), 0);

  const [k1, l1] = writeStringAt(memory, 1024, "Accept");
  const [v1, m1] = writeStringAt(memory, 2048, "text/plain");
  assert.equal(imports.net.set_header(rid, k1, l1, v1, m1), 0);
  const [k2, l2] = writeStringAt(memory, 1024, "accept");
  const [v2, m2] = writeStringAt(memory, 2048, "text/html");
  assert.equal(imports.net.set_header(rid, k2, l2, v2, m2), 0);

  const [bp, bl] = writeBytesAt(memory, 1024, body);
  assert.equal(imports.net.set_body(rid, bp, bl), 0);
  const [op, ol] = writeBytesAt(memory, 1024, new Uint8Array([9, 9]));
  const other = imports.net.init(1);
  assert.equal(imports.net.set_body(other, op, ol), 0);

  assert.equal(imports.net.send(rid), 0);
  assert.equal(requests.length, 1);
  const { req, config } = requests[0];
  assert.equal(req.method, "POST");
  assert.equal(req.url, "https://example.test/search?q=naruto");
  assert.deepEqual(req.headers, { accept: "text/html" });
  assert.deepEqual([...req.body], [1, 2, 3, 4]);
  assert.equal(config.proxyBase, "/api/aidoku");

  assert.equal(imports.net.get_status_code(rid), 200);
  assert.equal("get_url" in imports.net, false, "get_url is not one of the 33 imports");

  const pageBytes = encoder.encode(PAGE);
  assert.equal(imports.net.data_len(rid), pageBytes.length);
  assert.equal(imports.net.read_data(rid, OUT_PTR, pageBytes.length), 0);
  assert.deepEqual(new Uint8Array(memory.buffer).slice(OUT_PTR, OUT_PTR + pageBytes.length), pageBytes);
  assert.equal(imports.net.read_data(rid, OUT_PTR, pageBytes.length + 1), -11);

  assert.equal(imports.net.init(99), -3, "unknown method index");
  for (const fn of [imports.net.set_url, imports.net.set_header, imports.net.set_body, imports.net.send]) {
    assert.equal(fn(999999, 0, 0, 0, 0), -1);
  }
  assert.equal(imports.net.data_len(999999), -1);
  assert.equal(imports.net.read_data(999999, OUT_PTR, 1), -1);
  assert.equal(imports.net.get_status_code(999999), -1);
  assert.equal(imports.net.html(999999), -1);

  const pending = imports.net.init(0);
  const [purl, pulen] = writeString(memory, "https://example.test/pending");
  imports.net.set_url(pending, purl, pulen);
  assert.equal(imports.net.get_status_code(pending), -8);
  assert.equal(imports.net.data_len(pending), -8);
  assert.equal(imports.net.read_data(pending, OUT_PTR, 1), -8);
  assert.equal(imports.net.html(pending), -8);
});

test("net.send maps transport throws and status 0 to -10", () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const throwing = createAidokuImports({
    memory: () => memory,
    parseHtml: (html) => parseHTML(html).document,
    request: () => {
      throw new Error("network down");
    },
    config: { proxyBase: "/api/aidoku" },
    print: () => {},
  });
  const first = throwing.net.init(0);
  const [ptr, len] = writeString(memory, "https://example.test/");
  throwing.net.set_url(first, ptr, len);
  assert.equal(throwing.net.send(first), -10);

  const zero = createAidokuImports({
    memory: () => memory,
    parseHtml: (html) => parseHTML(html).document,
    request: () => ({ status: 0, url: "https://example.test/", body: new Uint8Array() }),
    config: { proxyBase: "/api/aidoku" },
    print: () => {},
  });
  const second = zero.net.init(0);
  zero.net.set_url(second, ptr, len);
  assert.equal(zero.net.send(second), -10);
});

test("html selectors, attributes, abs urls, text and node kinds work on linkedom", () => {
  const { memory, imports } = setup();
  const rid = respond(imports, memory, "https://example.test/search?q=naruto");
  const doc = imports.net.html(rid);
  assert.ok(doc > 0);
  assert.equal(imports.html.kind(doc), 7, "Document");

  const select = (root, selector) => imports.html.select(root, ...writeString(memory, selector));
  const first = (root, selector) => imports.html.select_first(root, ...writeString(memory, selector));

  const cards = select(doc, ".card");
  assert.equal(imports.html.size(cards), 1);
  const card = imports.html.get(cards, 0);
  assert.equal(imports.html.kind(card), 5, "Element");
  const tag = imports.html.tag_name(card);
  assert.equal(readHandleString(imports, memory, tag), "div");
  assert.equal(imports.html.has_class(card, ...writeString(memory, "card")), 1);
  assert.equal(imports.html.has_class(card, ...writeString(memory, "missing")), 0);

  assert.equal(first(doc, "div.post-title"), -5, "no match");
  assert.equal(first(doc, "[[["), -4, "bad selector");
  assert.equal(first(999999, "div"), -1);
  assert.equal(select(999999, "div"), -1);

  const link = first(doc, "a.link");
  assert.ok(link > 0);
  assert.equal(
    readHandleString(imports, memory, imports.html.attr(link, ...writeString(memory, "abs:href"))),
    "https://example.test/manga/x",
  );
  const text = imports.html.text(link);
  assert.equal(readHandleString(imports, memory, text), "Go");
  assert.equal(imports.html.attr(link, ...writeString(memory, "data-missing")), -5);

  const own = first(doc, "#own");
  const ownText = imports.html.own_text(own);
  assert.equal(readHandleString(imports, memory, ownText), "direct ");
  const nested = first(doc, ".tag");
  assert.equal(readHandleString(imports, memory, imports.html.own_text(nested)), "nested");
  assert.equal(readHandleString(imports, memory, imports.html.data(nested)), "nested");
  const cardOwn = readHandleString(imports, memory, imports.html.own_text(card));
  assert.equal(cardOwn.includes("nested"), false, "own_text never includes descendants");
  const cardHtml = imports.html.html(card);
  assert.match(readHandleString(imports, memory, cardHtml), /<p id="own">/);
  assert.equal(imports.html.kind(999999), -1);
  assert.equal(imports.html.size(999999), -1);
  assert.equal(imports.html.get(card, 0), -1);

  const nodes = imports.html.child_nodes(card);
  assert.ok(imports.html.size(nodes) >= 4);
  const kinds = [];
  let comment = -1;
  for (let index = 0; index < imports.html.size(nodes); index += 1) {
    const node = imports.html.get(nodes, index);
    kinds.push(imports.html.kind(node));
    if (imports.html.kind(node) === 4) comment = node;
  }
  assert.ok(kinds.includes(4), "a comment child is present");
  assert.ok(kinds.includes(2), "text children are present");
  assert.equal(readHandleString(imports, memory, imports.html.data(comment)), "note");
  const children = imports.html.children(card);
  assert.equal(imports.html.size(children), 3, "element children exclude whitespace and the comment");

  const ownChildren = imports.html.child_nodes(own);
  const textNode = imports.html.get(ownChildren, 0);
  assert.equal(imports.html.kind(textNode), 2, "Text");
  const base = imports.html.base_uri(link);
  assert.equal(readHandleString(imports, memory, base), "https://example.test/base/search");
  assert.equal(imports.html.base_uri(999999), -5);

  const empty = select(doc, ".nothing");
  assert.equal(imports.html.size(empty), 0);
  assert.equal(imports.html.own_text(empty), -5);
});

test("std, defaults and env stubs follow the measured semantics", () => {
  const { memory, imports, printed } = setup({ settings: { adultContent: "1" } });

  const handle = imports.html.select_first(999999, ...writeString(memory, "x")); // negative, not a handle
  assert.equal(handle, -1);
  assert.equal(imports.std.buffer_len(999999), -1);
  assert.equal(imports.std.read_buffer(999999, OUT_PTR, 1), -1);
  assert.equal(imports.std.parse_date(0, 0, 0, 0, 0, 0, 0, 0), -5);
  const now = imports.std.current_date();
  assert.ok(Math.abs(now - Date.now() / 1000) < 5, "current_date is unix seconds");

  assert.equal(imports.defaults.get(...writeString(memory, "adultContent")) > 0, true);
  assert.equal(readHandleString(imports, memory, imports.defaults.get(...writeString(memory, "adultContent"))), "1");
  assert.equal(imports.defaults.get(...writeString(memory, "missing")), -2);

  const [ptr, len] = writeString(memory, "hello");
  imports.env.print(ptr, len);
  assert.deepEqual(printed, ["hello"]);
  assert.doesNotThrow(() => imports.env.send_partial_result(1));
  assert.doesNotThrow(() => imports.env.abort());

  for (const name of [
    "set_text", "set_html", "prepend", "append", "remove",
    "set_attr", "remove_attr", "add_class", "remove_class",
  ]) {
    assert.equal(imports.html[name](), -1, `${name} is a refused mutation`);
  }
  assert.equal(imports.defaults.set(), -1);
});
