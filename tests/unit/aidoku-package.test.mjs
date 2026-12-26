import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8, deflateSync } from "fflate";

import {
  AIDOKU_JSON_MAX_BYTES,
  AIDOKU_UNPACKED_MAX_BYTES,
  AIDOKU_WASM_MAX_BYTES,
  parseSourceInfo,
  unpackAidokuPackage,
} from "../../src/lib/hosts/wasm/aidoku-package.ts";

const aix = new Uint8Array(
  readFileSync(fileURLToPath(new URL("../fixtures/aidoku/ar.aasq-v3.aix", import.meta.url))),
);

test("the real ar.aasq v3 package unpacks its metadata, wasm, and filters", () => {
  const pkg = unpackAidokuPackage(aix);
  assert.equal(pkg.wasm.length, 247_120);
  assert.ok(pkg.wasm instanceof Uint8Array);
  assert.deepEqual(pkg.info, {
    id: "ar.aasq",
    name: "3asq",
    version: 3,
    url: "https://3asq.online",
    contentRating: 0,
    languages: ["ar"],
    minAppVersion: "0.8.3",
  });
  assert.ok(Array.isArray(pkg.filters));
  assert.equal(pkg.filters.length, 6);
  assert.equal(pkg.filters[0].type, "text");
  assert.equal(pkg.filters[0].id, "author");
});

test("a package without filters.json exposes filters as null", () => {
  const packed = zipSync({
    "Payload/source.json": strToU8(validSourceJson()),
    "Payload/main.wasm": new Uint8Array([0x00, 0x61, 0x73, 0x6d]),
  });
  const pkg = unpackAidokuPackage(packed);
  assert.equal(pkg.filters, null);
  assert.equal(pkg.info.id, "test.source");
  assert.deepEqual([...pkg.wasm], [0x00, 0x61, 0x73, 0x6d]);
});

test("parseSourceInfo accepts a valid source.json and defaults contentRating", () => {
  const info = parseSourceInfo(validSourceJson());
  assert.equal(info.id, "test.source");
  assert.equal(info.name, "Test");
  assert.equal(info.version, 3);
  assert.equal(info.url, "https://example.test");
  assert.equal(info.contentRating, 0);
  assert.deepEqual(info.languages, ["en"]);
  assert.equal(info.minAppVersion, "0.8.3");

  const withoutRating = JSON.parse(validSourceJson());
  delete withoutRating.info.contentRating;
  assert.equal(parseSourceInfo(JSON.stringify(withoutRating)).contentRating, 0);

  const withRating = JSON.parse(validSourceJson());
  withRating.info.contentRating = 2;
  assert.equal(parseSourceInfo(JSON.stringify(withRating)).contentRating, 2);
});

test("parseSourceInfo rejects malformed metadata by name", () => {
  const cases = [
    ["not json", "invalid JSON"],
    ["[]", "info"],
    ["{}", "info"],
    [JSON.stringify({ info: null }), "info"],
    [JSON.stringify({ info: [] }), "info"],
    [withInfo({ id: "" }), "id"],
    [withInfo({ id: 3 }), "id"],
    [withInfo({ name: "" }), "name"],
    [withInfo({ version: "3" }), "version"],
    [withInfo({ version: 2.5 }), "version"],
    [withInfo({ url: "" }), "url"],
    [withInfo({ url: 42 }), "url"],
    [withInfo({ contentRating: "safe" }), "contentRating"],
    [withInfo({ languages: "en" }), "languages"],
    [withInfo({ languages: [1] }), "languages"],
    [withInfo({ minAppVersion: 83 }), "minAppVersion"],
  ];
  for (const [text, hint] of cases) {
    assert.throws(
      () => parseSourceInfo(text),
      (error) => {
        assert.match(error.message, /^not an Aidoku package: /);
        assert.match(error.message, new RegExp(hint));
        return true;
      },
      `expected rejection mentioning ${hint} for ${text}`,
    );
  }
});

test("unpacking rejects archives that are not Aidoku packages, by name", () => {
  const reject = (bytes, hint) => {
    assert.throws(
      () => unpackAidokuPackage(bytes),
      (error) => {
        assert.match(error.message, /^not an Aidoku package: /);
        assert.match(error.message, new RegExp(hint));
        return true;
      },
    );
  };

  reject(new Uint8Array([1, 2, 3, 4]), "archive");
  reject(new Uint8Array(), "archive");

  // No main.wasm.
  reject(
    zipSync({ "Payload/source.json": strToU8(validSourceJson()) }),
    "main.wasm",
  );
  // No source.json.
  reject(
    zipSync({ "Payload/main.wasm": new Uint8Array([0, 97, 115, 109]) }),
    "source.json",
  );
  // Invalid source.json JSON.
  reject(
    zipSync({
      "Payload/source.json": strToU8("{not json"),
      "Payload/main.wasm": new Uint8Array([0, 97, 115, 109]),
    }),
    "source.json",
  );
  // Valid JSON but not a source info object.
  reject(
    zipSync({
      "Payload/source.json": strToU8("{}"),
      "Payload/main.wasm": new Uint8Array([0, 97, 115, 109]),
    }),
    "info",
  );
  // Invalid filters.json JSON.
  reject(
    zipSync({
      "Payload/source.json": strToU8(validSourceJson()),
      "Payload/main.wasm": new Uint8Array([0, 97, 115, 109]),
      "Payload/filters.json": strToU8("{"),
    }),
    "filters.json",
  );
  // filters.json must be an array.
  reject(
    zipSync({
      "Payload/source.json": strToU8(validSourceJson()),
      "Payload/main.wasm": new Uint8Array([0, 97, 115, 109]),
      "Payload/filters.json": strToU8("{}"),
    }),
    "filters.json",
  );
  // Empty wasm is not a wasm module.
  reject(
    zipSync({
      "Payload/source.json": strToU8(validSourceJson()),
      "Payload/main.wasm": new Uint8Array(),
    }),
    "main.wasm",
  );
});

test("unpacking extracts only the payload and bounds declared sizes before inflation", () => {
  const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d]);

  // A huge compressed entry the installer never uses is skipped without inflating it.
  const withHugeExtra = unpackAidokuPackage(
    zipEntries([
      {
        name: "Payload/icon.png",
        method: 8,
        data: new Uint8Array([1, 2, 3]),
        originalSize: 512 * 1024 * 1024,
      },
      { name: "Payload/source.json", method: 0, data: strToU8(validSourceJson()) },
      { name: "Payload/main.wasm", method: 0, data: wasm },
    ]),
  );
  assert.deepEqual([...withHugeExtra.wasm], [...wasm]);
  assert.equal(withHugeExtra.info.id, "test.source");

  // A payload entry whose central-directory size is over its limit is refused before any
  // inflation, even when its compressed bytes are tiny.
  assert.throws(
    () =>
      unpackAidokuPackage(
        zipEntries([
          {
            name: "Payload/main.wasm",
            method: 8,
            data: new Uint8Array([0]),
            originalSize: AIDOKU_WASM_MAX_BYTES + 1,
          },
          { name: "Payload/source.json", method: 0, data: strToU8(validSourceJson()) },
        ]),
      ),
    new RegExp(
      `not an Aidoku package: Payload/main\\.wasm is ${AIDOKU_WASM_MAX_BYTES + 1} bytes, over the ${AIDOKU_WASM_MAX_BYTES}-byte limit`,
    ),
  );
  assert.throws(
    () =>
      unpackAidokuPackage(
        zipEntries([
          {
            name: "Payload/source.json",
            method: 8,
            data: new Uint8Array([0]),
            originalSize: AIDOKU_JSON_MAX_BYTES + 1,
          },
          { name: "Payload/main.wasm", method: 0, data: wasm },
        ]),
      ),
    new RegExp(
      `not an Aidoku package: Payload/source\\.json is ${AIDOKU_JSON_MAX_BYTES + 1} bytes, over the ${AIDOKU_JSON_MAX_BYTES}-byte limit`,
    ),
  );
  assert.throws(
    () =>
      unpackAidokuPackage(
        zipEntries([
          { name: "Payload/main.wasm", method: 9, data: new Uint8Array([0]), originalSize: 4 },
          { name: "Payload/source.json", method: 0, data: strToU8(validSourceJson()) },
        ]),
      ),
    /not an Aidoku package: Payload\/main\.wasm uses unsupported compression method 9/,
  );

  // Per-entry limits can each pass while the total would exceed the package cap. The first two
  // entries really inflate; the third is refused from its header before inflation.
  const zeros = new Uint8Array(AIDOKU_JSON_MAX_BYTES);
  const deflated = deflateSync(zeros);
  assert.throws(
    () =>
      unpackAidokuPackage(
        zipEntries([
          {
            name: "Payload/source.json",
            method: 8,
            data: deflated,
            originalSize: AIDOKU_JSON_MAX_BYTES,
          },
          {
            name: "Payload/filters.json",
            method: 8,
            data: deflated,
            originalSize: AIDOKU_JSON_MAX_BYTES,
          },
          {
            name: "Payload/main.wasm",
            method: 8,
            data: new Uint8Array([0]),
            originalSize: AIDOKU_WASM_MAX_BYTES,
          },
        ]),
      ),
    new RegExp(
      `not an Aidoku package: the unpacked Aidoku package would exceed the ${AIDOKU_UNPACKED_MAX_BYTES}-byte limit`,
    ),
  );
});

/** Minimal stored/deflate zip writer for headers tests that need declared sizes on purpose. */
function zipEntries(entries) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data;
    const compressedSize = entry.compressedSize ?? data.length;
    const originalSize = entry.originalSize ?? data.length;
    const method = entry.method ?? 0;
    const local = new Uint8Array(30 + name.length + data.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, method, true);
    localView.setUint32(18, compressedSize, true);
    localView.setUint32(22, originalSize, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, method, true);
    centralView.setUint32(20, compressedSize, true);
    centralView.setUint32(24, originalSize, true);
    centralView.setUint16(28, name.length, true);
    centralView.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, entry) => sum + entry.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + eocd.length);
  let at = 0;
  for (const local of locals) {
    out.set(local, at);
    at += local.length;
  }
  for (const central of centrals) {
    out.set(central, at);
    at += central.length;
  }
  out.set(eocd, at);
  return out;
}

function validSourceJson() {
  return JSON.stringify({
    info: {
      id: "test.source",
      name: "Test",
      version: 3,
      url: "https://example.test",
      languages: ["en"],
      minAppVersion: "0.8.3",
    },
  });
}

function withInfo(patch) {
  const base = {
    info: {
      id: "test.source",
      name: "Test",
      version: 3,
      url: "https://example.test",
      contentRating: 0,
      languages: ["en"],
      minAppVersion: "0.8.3",
    },
  };
  return JSON.stringify({ info: { ...base.info, ...patch } });
}
