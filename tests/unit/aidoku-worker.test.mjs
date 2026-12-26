import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

import { AIDOKU_PROTOCOL } from "../../src/lib/extensions/worker/aidoku-protocol.ts";
import { createAidokuCore } from "../../src/lib/extensions/worker/aidoku-core.ts";
import { unpackAidokuPackage } from "../../src/lib/hosts/wasm/aidoku-package.ts";

const fixture = (name) => fileURLToPath(new URL(`../fixtures/aidoku/${name}`, import.meta.url));
const workerFixture = JSON.parse(readFileSync(fixture("worker-result.json"), "utf8")).worker;
const searchHtml = readFileSync(fixture("aasq-search.html"), "utf8");
const pkg = unpackAidokuPackage(new Uint8Array(readFileSync(fixture("ar.aasq-v3.aix"))));
const encoder = new TextEncoder();

function base64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function coreWith(overrides = {}) {
  const posted = [];
  const requests = [];
  const core = createAidokuCore({
    post: (message) => posted.push(message),
    io: {
      parseHtml: (html) => parseHTML(html).document,
      request: (req, config) => {
        requests.push({ req, config });
        return {
          status: 200,
          url: "https://3asq.online/?s=naruto&post_type=wp-manga",
          body: encoder.encode(searchHtml),
        };
      },
      ...overrides,
    },
  });
  return { core, posted, requests };
}

function loadMessage(extra = {}) {
  return {
    type: "load",
    protocol: AIDOKU_PROTOCOL,
    packageId: "ar.aasq",
    wasmBase64: base64(pkg.wasm),
    info: pkg.info,
    config: { proxyBase: "/api/aidoku" },
    ...extra,
  };
}

function searchCall(id = 1, query = "naruto", page = 1) {
  return { type: "call", id, method: "search", args: [query, page] };
}

test("the real v3 wasm answers search through the core and the fixture HTML", () => {
  const { core, posted, requests } = coreWith();
  core.handle(loadMessage());
  const ready = posted.find((message) => message.type === "ready");
  assert.ok(ready, "ready was posted");
  assert.equal(ready.protocol, 1);
  assert.equal(posted.some((message) => message.type === "failed"), false);

  core.handle(searchCall(7, "naruto", 1));
  const answer = posted.find((message) => message.type === "result" && message.id === 7);
  assert.ok(answer, "a result was posted");
  assert.equal(answer.ok, true);
  if (!answer.ok) return;
  assert.equal(answer.value.entries.length, 3);
  assert.equal(answer.value.hasNext, false);
  assert.equal("items" in answer.value, false, "the ruled name is entries, not items");
  assert.deepEqual(
    answer.value.entries.map((entry) => ({ key: entry.key, title: entry.title, cover: entry.cover })),
    workerFixture.decoded.entries.map((entry) => ({ key: entry.key, title: entry.title, cover: entry.cover })),
  );
  assert.equal(answer.value.entries[0].title, "Naruto – Digital Colored");
  assert.equal(answer.value.entries[2].key, "/manga/naruto/");

  assert.equal(requests.length, 1, "the source made its one search request through io.request");
  assert.equal(requests[0].req.url, "https://3asq.online/?s=naruto&post_type=wp-manga");
  assert.equal(requests[0].req.method, "GET");
  assert.equal(requests[0].config.proxyBase, "/api/aidoku");
});

test("unsupported methods, unloaded calls and disposed sources fail by name", () => {
  const { core, posted } = coreWith();
  core.handle({ type: "call", id: 1, method: "search", args: ["naruto", 1] });
  assert.deepEqual(posted.at(-1), {
    type: "result",
    id: 1,
    ok: false,
    error: { code: "threw", message: "the source is not loaded" },
  });

  core.handle(loadMessage());
  posted.length = 0;
  core.handle({ type: "call", id: 2, method: "details", args: [] });
  const unsupported = posted.at(-1);
  assert.equal(unsupported.type, "result");
  assert.equal(unsupported.id, 2);
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.error.code, "unsupported");
  assert.match(unsupported.error.message, /details/);

  core.handle({ type: "dispose" });
  posted.length = 0;
  core.handle(searchCall(3));
  const afterDispose = posted.at(-1);
  assert.equal(afterDispose.ok, false);
  assert.equal(afterDispose.error.code, "threw");
  assert.match(afterDispose.error.message, /not loaded/);
});

test("a bad package or wrong protocol posts failed instead of throwing", () => {
  const badBytes = coreWith();
  badBytes.core.handle(loadMessage({ wasmBase64: base64(new Uint8Array([0, 1, 2, 3])) }));
  const failed = badBytes.posted.find((message) => message.type === "failed");
  assert.ok(failed, "failed posted for invalid wasm");
  assert.equal(failed.error.code, "threw");
  assert.ok(failed.error.message.length > 0);

  const wrong = coreWith();
  wrong.core.handle(loadMessage({ protocol: 99 }));
  const wrongProtocol = wrong.posted.find((message) => message.type === "failed");
  assert.ok(wrongProtocol, "failed posted for wrong protocol");
  assert.match(wrongProtocol.error.message, /protocol/i);

  const badBase64 = coreWith();
  badBase64.core.handle(loadMessage({ wasmBase64: "%%%" }));
  assert.ok(badBase64.posted.some((message) => message.type === "failed"));
});
