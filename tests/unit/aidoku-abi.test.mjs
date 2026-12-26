import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

import {
  AIDOKU_IMPORT_TABLE,
  decodeResultBuffer,
  missingImports,
  readVarint,
} from "../../src/lib/hosts/wasm/abi.ts";

// Captured from a real package: `ar.aasq-v3.aix` → Payload/main.wasm (247 120 B, 33 imports across
// five modules, exports listed). Re-capture with `node scripts/aidoku-spike.mjs <aix>`.
const abi = JSON.parse(readFileSync(fileURLToPath(new URL("../fixtures/aidoku/abi.json", import.meta.url)), "utf8"));
const aix = new Uint8Array(
  readFileSync(fileURLToPath(new URL("../fixtures/aidoku/ar.aasq-v3.aix", import.meta.url))),
);

// Captured from a real worker run of `ar.aasq-v3.aix` (3asq, minAppVersion 0.8.3): the search
// result header is length 451, payload 443 bytes, capacity 516. `payloadHex` is the 443-byte payload.
const workerResult = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/aidoku/worker-result.json", import.meta.url)), "utf8"),
).worker.result;

test("the host covers every import a real Aidoku package asks for", () => {
  const imports = [];
  for (const [module, names] of Object.entries(abi.imports)) {
    for (const name of names) imports.push({ module, name });
  }
  assert.equal(imports.length, 33, "the recorded v3 package imports 33 functions");
  assert.deepEqual(missingImports(imports), [], "nothing in the table is missing");
  // The table is the same set, module by module — a drift in either side is a drift.
  for (const [module, names] of Object.entries(abi.imports)) {
    assert.deepEqual([...AIDOKU_IMPORT_TABLE[module]].sort(), [...names].sort(), `${module} matches`);
  }
});

test("the measured v3 imports on the real wasm are all covered", () => {
  const files = unzipSync(aix);
  const module = new WebAssembly.Module(files["Payload/main.wasm"]);
  const imports = WebAssembly.Module.imports(module).map(({ module, name }) => ({ module, name }));
  assert.equal(imports.length, 33, "the unpacked v3 wasm imports 33 functions");
  assert.deepEqual(missingImports(imports), [], "the host table covers the real module");
  assert.deepEqual(
    WebAssembly.Module.exports(module).map(({ name }) => name),
    abi.exports,
    "the recorded exports match the real module",
  );
});

test("an import the host has never seen is refused by name, not defaulted", () => {
  assert.deepEqual(missingImports([{ module: "std", name: "destroy" }]), []);
  assert.deepEqual(missingImports([{ module: "std", name: "sleep" }]), ["std:sleep"]);
  assert.deepEqual(missingImports([{ module: "canvas", name: "draw" }]), ["canvas:draw"]);
});

test("a real captured result buffer uses a prefix-inclusive length", () => {
  assert.equal(workerResult.kind, "ok");
  assert.equal(workerResult.length, 451);
  assert.equal(workerResult.payloadLength, 443);
  assert.equal(workerResult.capacity, 516);

  const payload = Uint8Array.from(Buffer.from(workerResult.payloadHex, "hex"));
  assert.equal(payload.length, 443);

  // Header at a non-zero pointer, memory sized like the real allocation (capacity > length), with
  // non-zero spare bytes after the result so an over-read into capacity is visible.
  const ptr = 16;
  const memory = new Uint8Array(ptr + workerResult.capacity).fill(0xee);
  const view = new DataView(memory.buffer);
  view.setInt32(ptr, workerResult.length, true);
  view.setInt32(ptr + 4, workerResult.capacity, true);
  memory.set(payload, ptr + 8);

  const result = decodeResultBuffer(memory, ptr);
  assert.equal(result.kind, "ok");
  assert.equal(result.length, 451);
  assert.equal(result.capacity, 516);
  assert.equal(result.payload.length, 443, "payload is length - 8, not length bytes");
  assert.deepEqual([...result.payload], [...payload]);
  assert.deepEqual(readVarint(result.payload), { value: 3, next: 1 }, "postcard result starts with 3 entries");
});

test("a result buffer is total length, capacity, then the postcard payload", () => {
  // [total length=12 (8-byte header + 4 payload)][capacity=16][00 01 02 03]
  const memory = new Uint8Array([12, 0, 0, 0, 16, 0, 0, 0, 0, 1, 2, 3]);
  const result = decodeResultBuffer(memory, 0);
  assert.equal(result.kind, "ok");
  assert.equal(result.length, 12);
  assert.equal(result.capacity, 16);
  assert.deepEqual([...result.payload], [0, 1, 2, 3]);
});

test("an empty payload is an answer, not an error", () => {
  // Metadata only: header length 8 means zero payload bytes after the prefix.
  const memory = new Uint8Array([8, 0, 0, 0, 16, 0, 0, 0]);
  const result = decodeResultBuffer(memory, 0);
  assert.equal(result.kind, "ok");
  assert.equal(result.length, 8);
  assert.deepEqual([...result.payload], []);
});

test("-1 carries the source's own message in a positive result buffer", () => {
  // `AidokuError::Message`: [-1][capacity][total length = 12 + message bytes][message bytes].
  const text = new TextEncoder().encode("no results");
  const ptr = 32;
  const memory = new Uint8Array(ptr + 12 + text.length);
  const view = new DataView(memory.buffer);
  view.setInt32(ptr, -1, true);
  view.setInt32(ptr + 4, 128, true);
  view.setInt32(ptr + 8, 12 + text.length, true);
  memory.set(text, ptr + 12);
  const message = decodeResultBuffer(memory, ptr);
  assert.equal(message.kind, "error");
  assert.equal(message.code, -1);
  assert.equal(message.message, "no results");

  // A literal negative return is just the code: AidokuRunner maps -1 to missingResult.
  assert.deepEqual(decodeResultBuffer(new Uint8Array(16), -1), { kind: "error", code: -1, message: "source error -1" });
  // Every other negative code has no body to read.
  assert.deepEqual(decodeResultBuffer(new Uint8Array(8), -2), { kind: "error", code: -2, message: "source error -2" });
});

test("a malformed result header never yields a payload", () => {
  // Header length below its own 8 bytes.
  assert.equal(decodeResultBuffer(new Uint8Array([4, 0, 0, 0, 16, 0, 0, 0]), 0).kind, "error");
  // Negative capacity.
  assert.equal(decodeResultBuffer(new Uint8Array([8, 0, 0, 0, 0xff, 0xff, 0xff, 0xff]), 0).kind, "error");
  // A result pointer that runs off the end of memory never yields a payload.
  const truncated = decodeResultBuffer(new Uint8Array([9, 0, 0, 0, 9, 0, 0, 0]), 0);
  assert.equal(truncated.kind, "error");
  // The header itself does not fit.
  assert.equal(decodeResultBuffer(new Uint8Array(4), 0).kind, "error");
  // An error message buffer whose length is below its 12-byte header or runs past memory.
  const shortMessage = new Uint8Array(32);
  new DataView(shortMessage.buffer).setInt32(0, -1, true);
  new DataView(shortMessage.buffer).setInt32(8, 11, true);
  assert.equal(decodeResultBuffer(shortMessage, 0).kind, "error");
  const pastMessage = new Uint8Array(12);
  new DataView(pastMessage.buffer).setInt32(0, -1, true);
  new DataView(pastMessage.buffer).setInt32(8, 13, true);
  assert.equal(decodeResultBuffer(pastMessage, 0).kind, "error");
});

test("a vec length is a postcard varint", () => {
  assert.deepEqual(readVarint(new Uint8Array([0])), { value: 0, next: 1 });
  assert.deepEqual(readVarint(new Uint8Array([0x7f])), { value: 127, next: 1 });
  assert.deepEqual(readVarint(new Uint8Array([0x80, 0x01])), { value: 128, next: 2 });
  assert.deepEqual(readVarint(new Uint8Array([0xff, 0x7f])), { value: 16383, next: 2 });
  assert.equal(readVarint(new Uint8Array([0x80])), null, "a truncated varint is not a guess");
  assert.equal(readVarint(new Uint8Array([])), null);
});
