import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  PostcardReader,
  decodeMangaPageResult,
} from "../../src/lib/hosts/wasm/postcard.ts";

const workerResult = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/aidoku/worker-result.json", import.meta.url)), "utf8"),
).worker;
const payload = Uint8Array.from(Buffer.from(workerResult.result.payloadHex, "hex"));

test("the real v3 search payload decodes to the three recorded rows", () => {
  const result = decodeMangaPageResult(payload);
  assert.equal(result.entries.length, 3);
  assert.deepEqual(result.entries, workerResult.decoded.entries);
  assert.equal(result.hasNext, workerResult.decoded.hasNextPage);
  assert.equal(result.hasNext, false);
  assert.equal(result.entries[0].key, "/manga/naruto-digital-colored/");
  assert.equal(result.entries[0].title, "Naruto – Digital Colored");
  assert.equal(result.entries[2].title, "Naruto");
  // Optional collections and fields are null, not undefined, when absent.
  for (const entry of result.entries) {
    assert.equal(entry.artists, null);
    assert.equal(entry.authors, null);
    assert.equal(entry.description, null);
    assert.equal(entry.url, null);
    assert.equal(entry.tags, null);
    assert.equal(entry.nextUpdateTime, null);
    assert.equal(entry.chapters, null);
  }
});

test("a truncated real payload throws a named truncation error", () => {
  assert.throws(
    () => decodeMangaPageResult(payload.subarray(0, payload.length - 1)),
    /truncated/,
    "dropping hasNext makes the decoder read past the end",
  );
  assert.throws(
    () => decodeMangaPageResult(payload.subarray(0, 140)),
    /truncated/,
    "stopping midway through an entry throws rather than returning a partial row",
  );
  assert.throws(() => decodeMangaPageResult(new Uint8Array()), /truncated/);
});

test("trailing bytes after hasNext are rejected by name", () => {
  const extended = new Uint8Array(payload.length + 1);
  extended.set(payload);
  extended[payload.length] = 0x00;
  assert.throws(
    () => decodeMangaPageResult(extended),
    /trailing bytes after MangaPageResult/,
  );
});

test("the reader exposes offset, remaining, varints, strings and bytes", () => {
  const reader = new PostcardReader(new Uint8Array([0x03, 0x7f, 0x80, 0x01, 0x02, 0x41, 0x42]));
  assert.equal(reader.offset, 0);
  assert.equal(reader.remaining, 7);
  assert.equal(reader.readVarint(), 3);
  assert.equal(reader.readVarint(), 127);
  assert.equal(reader.readVarint(), 128);
  const text = reader.readString();
  assert.equal(text, "AB");
  assert.equal(reader.offset, 7);
  assert.equal(reader.remaining, 0);
  assert.throws(() => reader.readByte(), /truncated/);
});

test("the reader rejects truncated values and invalid tags by name", () => {
  assert.throws(() => new PostcardReader(new Uint8Array([0x80])).readVarint(), /truncated varint/);
  assert.throws(() => new PostcardReader(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0x01])).readVarint(), /invalid/);
  assert.throws(() => new PostcardReader(new Uint8Array([])).readByte(), /truncated byte/);
  assert.throws(() => new PostcardReader(new Uint8Array([0x02])).readBool(), /invalid bool/);
  assert.equal(new PostcardReader(new Uint8Array([0x00])).readBool(), false);
  assert.equal(new PostcardReader(new Uint8Array([0x01])).readBool(), true);
  // Option tag 2 is neither absent (0) nor present (1).
  assert.throws(() => new PostcardReader(new Uint8Array([0x02])).readOption(() => 1), /invalid option tag/);
  assert.equal(new PostcardReader(new Uint8Array([0x00])).readOption(() => 1), null);
  assert.equal(new PostcardReader(new Uint8Array([0x01])).readOption(() => 1), 1);
  // String length claims five bytes but only two remain.
  assert.throws(
    () => new PostcardReader(new Uint8Array([0x05, 0x41, 0x42])).readString(),
    /truncated string/,
  );
  assert.throws(() => new PostcardReader(new Uint8Array([0x80])).readU64(), /truncated varint/);
});

test("readVec reads a varint length then that many values", () => {
  const reader = new PostcardReader(new Uint8Array([0x02, 0x01, 0x41, 0x01, 0x42]));
  assert.deepEqual(reader.readVec(() => reader.readString()), ["A", "B"]);
  assert.equal(reader.remaining, 0);
  const empty = new PostcardReader(new Uint8Array([0x00]));
  assert.deepEqual(empty.readVec(() => empty.readString()), []);
});

test("readU64 reads a full unsigned varint as a bigint", () => {
  assert.equal(new PostcardReader(new Uint8Array([0x00])).readU64(), 0n);
  assert.equal(new PostcardReader(new Uint8Array([0x80, 0x01])).readU64(), 128n);
  // 2^63 is a ten-byte postcard varint; Number would lose precision, bigint does not.
  const big = new PostcardReader(
    new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]),
  ).readU64();
  assert.equal(big, 1n << 63n);
  assert.throws(
    () => new PostcardReader(new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01])).readU64(),
    /invalid/,
  );
});

/** Minimal postcard writer for synthetic payloads. */
function buildPayload(fields) {
  const bytes = [];
  const varint = (value) => {
    let v = BigInt(value);
    do {
      let byte = Number(v & 0x7fn);
      v >>= 7n;
      if (v !== 0n) byte |= 0x80;
      bytes.push(byte);
    } while (v !== 0n);
  };
  const string = (value) => {
    const encoded = new TextEncoder().encode(value);
    varint(encoded.length);
    bytes.push(...encoded);
  };
  const option = (present, write) => {
    if (!present) {
      bytes.push(0);
      return;
    }
    bytes.push(1);
    write();
  };
  fields({ varint, string, option, bytes });
  return new Uint8Array(bytes);
}

test("every Manga field, enum and optional value decodes in wire order", () => {
  const synthetic = buildPayload(({ varint, string, option, bytes }) => {
    varint(1); // one entry
    string("manga-key");
    string("Title");
    option(true, () => string("https://example.test/cover.jpg")); // cover
    option(true, () => {
      varint(2);
      string("Artist A");
      string("Artist B");
    });
    option(true, () => {
      varint(1);
      string("Author A");
    });
    option(true, () => string("Description"));
    option(true, () => string("https://example.test/manga"));
    option(true, () => {
      varint(2);
      string("tag one");
      string("tag two");
    });
    varint(2); // status: completed
    varint(3); // contentRating: nsfw
    varint(4); // viewer: webtoon
    varint(1); // updateStrategy: never
    option(true, () => varint(3_400_000_000n)); // zigzag of 1700000000
    bytes.push(0); // chapters: absent on a page row
    bytes.push(1); // hasNext
  });
  assert.deepEqual(decodeMangaPageResult(synthetic), {
    entries: [
      {
        key: "manga-key",
        title: "Title",
        cover: "https://example.test/cover.jpg",
        artists: ["Artist A", "Artist B"],
        authors: ["Author A"],
        description: "Description",
        url: "https://example.test/manga",
        tags: ["tag one", "tag two"],
        status: "completed",
        contentRating: "nsfw",
        viewer: "webtoon",
        updateStrategy: "never",
        nextUpdateTime: 1700000000n,
        chapters: null,
      },
    ],
    hasNext: true,
  });
});

test("all enum names match the recorded ABI", () => {
  const decodeOne = (status, contentRating, viewer, updateStrategy) =>
    decodeMangaPageResult(
      buildPayload(({ varint, string, option, bytes }) => {
        varint(1);
        string("k");
        string("t");
        option(false);
        option(false);
        option(false);
        option(false);
        option(false);
        option(false);
        varint(status);
        varint(contentRating);
        varint(viewer);
        varint(updateStrategy);
        option(false);
        bytes.push(0);
        bytes.push(0);
      }),
    ).entries[0];

  const pairs = [
    [0, 0, 0, 0, "unknown", "unknown", "unknown", "always"],
    [1, 1, 1, 1, "ongoing", "safe", "left-to-right", "never"],
    [2, 2, 2, 0, "completed", "suggestive", "right-to-left", "always"],
    [3, 3, 3, 0, "cancelled", "nsfw", "vertical", "always"],
    [4, 0, 4, 0, "hiatus", "unknown", "webtoon", "always"],
  ];
  for (const [status, rating, viewer, strategy, expectedStatus, expectedRating, expectedViewer, expectedStrategy] of pairs) {
    const decoded = decodeOne(status, rating, viewer, strategy);
    assert.equal(decoded.status, expectedStatus);
    assert.equal(decoded.contentRating, expectedRating);
    assert.equal(decoded.viewer, expectedViewer);
    assert.equal(decoded.updateStrategy, expectedStrategy);
  }
});

test("chapters must be absent in a page row", () => {
  const withChapters = buildPayload(({ varint, string, option, bytes }) => {
    varint(1);
    string("k");
    string("t");
    option(false);
    option(false);
    option(false);
    option(false);
    option(false);
    option(false);
    varint(0);
    varint(0);
    varint(0);
    varint(0);
    option(false);
    bytes.push(1); // chapters present
    bytes.push(0);
  });
  assert.throws(() => decodeMangaPageResult(withChapters), /chapters/);
});
