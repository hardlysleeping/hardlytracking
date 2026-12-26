/**
 * The Aidoku WebAssembly ABI, as measured — not as documented.
 *
 * An Aidoku source is a `wasm32-unknown-unknown` module produced by `aidoku-rs`. It imports five
 * modules and calls into them for everything it cannot do itself: printing, the clock, HTTP,
 * defaults, and HTML. The table below is the v3 import set read from a real package
 * (`ar.aasq-v3.aix`, 116 464 B, `Payload/main.wasm` 247 120 B, `tests/fixtures/aidoku/abi.json`),
 * and `missingImports()` is how a host refuses an ABI it was not written for instead of trapping
 * halfway through a call.
 *
 * ## Why this file exists in a reader with a JVM
 *
 * A Mihon extension is an APK: it needs a Dalvik runtime, which is why `dalvik/` exists. An Aidoku
 * source is **bytecode**, so a WebAssembly engine can run it with no JVM at all. `docs/aidoku-wasm-spike.md`
 * records the measurement: compiling is 2.7 ms, `start()` is 0.5 ms, and one live search call took
 * 1.1 s including a 147 KB page from the source's own site.
 *
 * ## The result buffer
 *
 * Every exported call returns an `i32` **pointer into the module's own memory**, not a value:
 *
 * ```
 * [ total length: i32 LE ][ capacity: i32 LE ][ postcard-encoded result … ]
 * ```
 *
 * The header's `total length` includes the 8-byte header itself (`aidoku-rs` writes `bytes.len()`
 * after splicing the header on), so the payload is `total length - 8` bytes. A real worker capture
 * (`tests/fixtures/aidoku/worker-result.json`) has total length 451, payload 443 bytes, capacity
 * 516. AidokuRunner reads the same: `readData(offset: pointer + 8, length: length - 8)`.
 *
 * A negative return is an error code: `-2`..`-9` name specific errors with no body, and `-1` is
 * the generic missing-result code. A source's own `AidokuError::Message` is not returned as `-1`;
 * `aidoku-rs` returns a positive pointer to a buffer whose first `i32` is `-1`:
 *
 * ```
 * [ -1: i32 LE ][ capacity: i32 LE ][ total length: i32 LE ][ message bytes … ]
 * ```
 *
 * where `total length` is `12 + message bytes` and the text starts at `ptr + 12`. That is the
 * same prefix-inclusive encoding in the source macro, though only the success path was exercised
 * live in the worker spike. `decodeResultBuffer` is the only place that layout is read, so a
 * source that returns something else fails here rather than three layers up.
 *
 * The payload is [postcard](https://docs.rs/postcard): the length of a `Vec` is a varint, and every
 * struct is its fields in declaration order. `postcard.ts` decodes a `MangaPageResult` over this
 * reader; `readVarint` here stays the header-level helper it has always been.
 */

/** The import set a host must provide, per module. Read from a live v3 package, not from the docs. */
export const AIDOKU_IMPORT_TABLE: Readonly<Record<string, readonly string[]>> = {
  html: [
    "base_uri", "select_first", "select", "size", "has_class", "data", "attr", "html",
    "text", "own_text", "tag_name", "get", "children", "child_nodes", "kind",
  ],
  std: ["destroy", "parse_date", "current_date", "buffer_len", "read_buffer"],
  env: ["print", "send_partial_result", "abort"],
  net: [
    "send", "html", "set_header", "get_status_code", "set_body", "init", "data_len",
    "read_data", "set_url",
  ],
  defaults: ["get"],
};

export interface ModuleImport {
  module: string;
  name: string;
}

/**
 * Which imports a host is missing for these module imports.
 *
 * Only the four modules `AIDOKU_IMPORT_TABLE` describes are checked by name. An unknown module is
 * reported as `module:name` whole, because a source that imports something new needs a decision,
 * not a silent default.
 */
export function missingImports(imports: readonly ModuleImport[]): string[] {
  const missing: string[] = [];
  for (const { module, name } of imports) {
    const known = AIDOKU_IMPORT_TABLE[module];
    if (known === undefined || !known.includes(name)) missing.push(`${module}:${name}`);
  }
  return missing;
}

/** The memory an exported call returned through, as the bytes a decoder needs. */
export type MemoryBytes = Uint8Array;

export type ResultBuffer =
  | {
      kind: "ok";
      /** Bytes after the 8-byte header: `length - 8` long. */
      payload: Uint8Array;
      /** The header's total length, including the 8-byte prefix; `payload.length === length - 8`. */
      length: number;
      capacity: number;
    }
  | { kind: "error"; code: number; message: string };

/**
 * Read the result buffer an export returned.
 *
 * A negative pointer is the module's own error code and has no body. A non-negative pointer
 * starts with a buffer header whose `length` counts the 8-byte header itself, so the payload is
 * the `length - 8` bytes after it. A header whose length is `-1` is an `AidokuError::Message`
 * buffer instead. A payload of zero bytes (header length 8) is a real answer — an empty result —
 * and is not an error.
 */
export function decodeResultBuffer(memory: MemoryBytes, ptr: number, readString = defaultString): ResultBuffer {
  if (!Number.isInteger(ptr)) return { kind: "error", code: Number.NaN, message: "export returned a non-integer pointer" };
  if (ptr < 0) return { kind: "error", code: ptr, message: `source error ${ptr}` };
  if (ptr + 8 > memory.length) return { kind: "error", code: ptr, message: "result pointer outside memory" };
  const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
  const length = view.getInt32(ptr, true);
  const capacity = view.getInt32(ptr + 4, true);
  if (length === -1) {
    // `AidokuError::Message`: [-1][capacity][total length = 12 + message bytes][message bytes].
    if (capacity < 0) return { kind: "error", code: -1, message: "error buffer reports a negative capacity" };
    if (ptr + 12 > memory.length) return { kind: "error", code: -1, message: "error message buffer runs past the end of memory" };
    const totalLength = view.getInt32(ptr + 8, true);
    if (totalLength < 12) return { kind: "error", code: -1, message: "error message buffer reports a length below its header" };
    if (ptr + totalLength > memory.length) return { kind: "error", code: -1, message: "error message buffer runs past the end of memory" };
    return { kind: "error", code: -1, message: readString(memory, ptr + 12, totalLength - 12) };
  }
  if (length < 8) return { kind: "error", code: ptr, message: "result buffer reports a length below its header" };
  if (capacity < 0) return { kind: "error", code: ptr, message: "result buffer reports a negative capacity" };
  if (ptr + length > memory.length) return { kind: "error", code: ptr, message: "result buffer runs past the end of memory" };
  return { kind: "ok", payload: memory.subarray(ptr + 8, ptr + length), length, capacity };
}

function defaultString(memory: MemoryBytes, offset: number, length: number): string {
  return new TextDecoder().decode(memory.subarray(offset, offset + length));
}

/**
 * A postcard varint, which is what a `Vec` length is.
 *
 * Not a general decoder: it answers "how many entries" for a page result, which is the one number a
 * host needs before it can decide whether to read further. A truncated or over-long value is `null`
 * rather than a guess.
 */
export function readVarint(bytes: Uint8Array, offset = 0): { value: number; next: number } | null {
  let result = 0;
  let shift = 0;
  let at = offset;
  while (at < bytes.length) {
    const byte = bytes[at];
    at += 1;
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value: result, next: at };
    shift += 7;
    if (shift > 28) return null;
  }
  return null;
}
