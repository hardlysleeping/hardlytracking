/**
 * Postcard decoding for the Aidoku WebAssembly wire.
 *
 * `aidoku-rs` answers every call with a postcard-encoded value in the module's memory. `abi.ts`
 * reads the result header and hands this module the payload; this file owns the bytes after it.
 * Postcard is a schema-less encoding: a varint is a little-endian base-128 integer, an `Option` is
 * a one-byte `0`/`1` tag, a `Vec` is a varint length followed by that many values, a `bool` is
 * `0`/`1`, a struct is its fields in declaration order, and a unit enum is a varint variant index.
 *
 * The wire model below is the subset a search page needs: `Vec<Manga>` followed by `has_next_page`.
 * Every read is bounds-checked and throws rather than returning a partial row.
 */

const decoder = new TextDecoder();

export class PostcardReader {
  private readonly bytes: Uint8Array;
  private at = 0;

  constructor(payload: Uint8Array) {
    this.bytes = payload;
  }

  /** Bytes consumed so far. */
  get offset(): number {
    return this.at;
  }

  /** Bytes left unread. */
  get remaining(): number {
    return this.bytes.length - this.at;
  }

  readVarint(): number {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (this.at >= this.bytes.length) throw new Error("truncated varint");
      const byte = this.bytes[this.at];
      this.at += 1;
      result += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7;
      if (shift > 28) throw new Error("invalid varint: over-long");
    }
  }

  readByte(): number {
    if (this.at >= this.bytes.length) throw new Error("truncated byte");
    const byte = this.bytes[this.at];
    this.at += 1;
    return byte;
  }

  readBool(): boolean {
    const byte = this.readByte();
    if (byte === 0) return false;
    if (byte === 1) return true;
    throw new Error(`invalid bool tag ${byte}`);
  }

  readString(): string {
    const length = this.readVarint();
    if (length > this.bytes.length - this.at) throw new Error("truncated string");
    const value = decoder.decode(this.bytes.subarray(this.at, this.at + length));
    this.at += length;
    return value;
  }

  readOption<T>(readValue: () => T): T | null {
    const tag = this.readByte();
    if (tag === 0) return null;
    if (tag === 1) return readValue();
    throw new Error(`invalid option tag ${tag} at offset ${this.at - 1}`);
  }

  readVec<T>(readValue: () => T): T[] {
    const length = this.readVarint();
    const values: T[] = [];
    for (let index = 0; index < length; index += 1) values.push(readValue());
    return values;
  }

  /** A full unsigned 64-bit postcard varint. BigInt keeps values past 2^53 exact. */
  readU64(): bigint {
    let result = 0n;
    let shift = 0n;
    for (let index = 0; index < 10; index += 1) {
      if (this.at >= this.bytes.length) throw new Error("truncated varint");
      const byte = this.bytes[this.at];
      this.at += 1;
      if (index === 9 && (byte & 0x7f) > 1) throw new Error("invalid varint: over-long u64");
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
    }
    throw new Error("invalid varint: over-long u64");
  }
}

const STATUS_NAMES = ["unknown", "ongoing", "completed", "cancelled", "hiatus"] as const;
const CONTENT_RATING_NAMES = ["unknown", "safe", "suggestive", "nsfw"] as const;
const VIEWER_NAMES = ["unknown", "left-to-right", "right-to-left", "vertical", "webtoon"] as const;
const UPDATE_STRATEGY_NAMES = ["always", "never"] as const;

export type AidokuMangaStatus = (typeof STATUS_NAMES)[number];
export type AidokuContentRating = (typeof CONTENT_RATING_NAMES)[number];
export type AidokuViewer = (typeof VIEWER_NAMES)[number];
export type AidokuUpdateStrategy = (typeof UPDATE_STRATEGY_NAMES)[number] | "unknown";

export interface AidokuManga {
  key: string;
  title: string;
  cover: string | null;
  artists: string[] | null;
  authors: string[] | null;
  description: string | null;
  url: string | null;
  tags: string[] | null;
  status: AidokuMangaStatus;
  contentRating: AidokuContentRating;
  viewer: AidokuViewer;
  updateStrategy: AidokuUpdateStrategy;
  /** Unix timestamp (seconds), zigzag-decoded from the postcard `i64`; null when absent. */
  nextUpdateTime: bigint | null;
  /** Page rows never carry chapters; a present chapters list is rejected below. */
  chapters: null;
}

export interface AidokuMangaPageResult {
  entries: AidokuManga[];
  hasNext: boolean;
}

function variant<T extends string>(names: readonly T[], value: number): T | "unknown" {
  return names[value] ?? "unknown";
}

function zigzagToSigned(value: bigint): bigint {
  return (value >> 1n) ^ -(value & 1n);
}

function optionalString(reader: PostcardReader): string | null {
  return reader.readOption(() => reader.readString());
}

function optionalStringList(reader: PostcardReader): string[] | null {
  return reader.readOption(() => reader.readVec(() => reader.readString()));
}

function readManga(reader: PostcardReader): AidokuManga {
  const key = reader.readString();
  const title = reader.readString();
  const cover = optionalString(reader);
  const artists = optionalStringList(reader);
  const authors = optionalStringList(reader);
  const description = optionalString(reader);
  const url = optionalString(reader);
  const tags = optionalStringList(reader);
  const status = variant(STATUS_NAMES, reader.readVarint());
  const contentRating = variant(CONTENT_RATING_NAMES, reader.readVarint());
  const viewer = variant(VIEWER_NAMES, reader.readVarint());
  const updateStrategy = variant(UPDATE_STRATEGY_NAMES, reader.readVarint());
  const nextUpdateTime = reader.readOption(() => zigzagToSigned(reader.readU64()));
  const chapters = reader.readOption(() => {
    throw new Error("chapters must be absent in a page result");
  });
  return {
    key,
    title,
    cover,
    artists,
    authors,
    description,
    url,
    tags,
    status,
    contentRating,
    viewer,
    updateStrategy,
    nextUpdateTime,
    chapters,
  };
}

/**
 * Decode a postcard `MangaPageResult`: a `Vec<Manga>` followed by the `has_next_page` bool.
 */
export function decodeMangaPageResult(payload: Uint8Array): AidokuMangaPageResult {
  const reader = new PostcardReader(payload);
  const count = reader.readVarint();
  const entries: AidokuManga[] = [];
  for (let index = 0; index < count; index += 1) entries.push(readManga(reader));
  const hasNext = reader.readBool();
  if (reader.remaining !== 0) {
    throw new Error(`trailing bytes after MangaPageResult: ${reader.remaining}`);
  }
  return { entries, hasNext };
}
