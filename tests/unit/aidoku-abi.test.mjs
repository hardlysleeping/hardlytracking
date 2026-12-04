import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  AIDOKU_IMPORT_TABLE,
  decodeResultBuffer,
  missingImports,
  readVarint,
} from "../../src/lib/hosts/wasm/abi.ts";

// Captured from a real package: `ar.aasq-v2.aix` → Payload/main.wasm (190 695 B, two imports of
// the same name per module, exports listed). Re-capture with `node scripts/aidoku-spike.mjs <aix>`.
const abi = JSON.parse(readFileSync(fileURLToPath(new URL("../fixtures/aidoku/abi.json", import.meta.url)), "utf8"));

test("the host covers every import a real Aidoku package asks for", () => {
  const imports = [];
  for (const [module, names] of Object.entries(abi.imports)) {
    for (const name of names) imports.push({ module, name });
  }
  assert.equal(imports.length, 25, "the recorded package imports 25 functions");
  assert.deepEqual(missingImports(imports), [], "nothing in the table is missing");
  // The table is the same set, module by module — a drift in either side is a drift.
  for (const [module, names] of Object.entries(abi.imports)) {
    assert.deepEqual([...AIDOKU_IMPORT_TABLE[module]].sort(), [...names].sort(), `${module} matches`);
  }
});

test("an import the host has never seen is refused by name, not defaulted", () => {
  assert.deepEqual(missingImports([{ module: "std", name: "destroy" }]), []);
  assert.deepEqual(missingImports([{ module: "std", name: "sleep" }]), ["std:sleep"]);
  assert.deepEqual(missingImports([{ module: "canvas", name: "draw" }]), ["canvas:draw"]);
});

test("a result buffer is length, capacity, then the postcard payload", () => {
  // [len=4][cap=8][00 01 02 03]
  const memory = new Uint8Array([4, 0, 0, 0, 8, 0, 0, 0, 0, 1, 2, 3]);
  const result = decodeResultBuffer(memory, 0);
  assert.equal(result.kind, "ok");
  assert.equal(result.length, 4);
  assert.equal(result.capacity, 8);
  assert.deepEqual([...result.payload], [0, 1, 2, 3]);
});

test("an empty result is an answer, not an error", () => {
  const memory = new Uint8Array([0, 0, 0, 0, 16, 0, 0, 0]);
  const result = decodeResultBuffer(memory, 0);
  assert.equal(result.kind, "ok");
  assert.equal(result.length, 0);
  assert.deepEqual([...result.payload], []);
});

test("-1 carries the source's own message, and any other negative is just the code", () => {
  // `-1` is `AidokuError::Message`: length at ptr + 8, text after it. ptr = -1, so those bytes
  // sit at offset 7 and 11 of a real buffer.
  const text = new TextEncoder().encode("no results");
  const memory = new Uint8Array(64);
  new DataView(memory.buffer).setInt32(-1 + 8, text.length, true);
  memory.set(text, -1 + 12);
  const message = decodeResultBuffer(memory, -1);
  assert.equal(message.kind, "error");
  assert.equal(message.code, -1);
  assert.equal(message.message, "no results");

  // Every other negative code has no body to read.
  assert.deepEqual(decodeResultBuffer(new Uint8Array(8), -2), { kind: "error", code: -2, message: "source error -2" });
  // A result pointer that runs off the end of memory never yields a payload.
  const truncated = decodeResultBuffer(new Uint8Array([9, 0, 0, 0, 9, 0, 0, 0]), 0);
  assert.equal(truncated.kind, "error");
});

test("a vec length is a postcard varint", () => {
  assert.deepEqual(readVarint(new Uint8Array([0])), { value: 0, next: 1 });
  assert.deepEqual(readVarint(new Uint8Array([0x7f])), { value: 127, next: 1 });
  assert.deepEqual(readVarint(new Uint8Array([0x80, 0x01])), { value: 128, next: 2 });
  assert.deepEqual(readVarint(new Uint8Array([0xff, 0x7f])), { value: 16383, next: 2 });
  assert.equal(readVarint(new Uint8Array([0x80])), null, "a truncated varint is not a guess");
  assert.equal(readVarint(new Uint8Array([])), null);
});
