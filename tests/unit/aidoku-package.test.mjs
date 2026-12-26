import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";

import {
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
