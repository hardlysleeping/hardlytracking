/**
 * The Aidoku WebAssembly ABI, as measured — not as documented.
 *
 * An Aidoku source is a `wasm32-unknown-unknown` module produced by `aidoku-rs`. It imports four
 * modules and calls into them for everything it cannot do itself: printing, the clock, HTTP, and
 * HTML. The table below is the import set read from a real package (`ar.aasq-v2.aix`, 190 695 B,
 * `tests/fixtures/aidoku/abi.json`), and `missingImports()` is how a host refuses an ABI it was not
 * written for instead of trapping halfway through a call.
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
 * [ len: i32 LE ][ capacity: i32 LE ][ postcard-encoded result … ]
 * ```
 *
 * A negative return is an error code, and `-1` means the body is a message string starting at
 * `ptr + 8`. `decodeResultBuffer` is the only place that layout is read, so a source that returns
 * something else fails here rather than three layers up.
 *
 * The payload is [postcard](https://docs.rs/postcard): the length of a `Vec` is a varint, and every
 * struct is its fields in declaration order. `readVarint` reads the length prefix only — decoding a
 * whole `Manga` is `B2`'s job, and doing it here would be a second, untested model of the wire.
 */

/** The import set a host must provide, per module. Read from a live package, not from the docs. */
export const AIDOKU_IMPORT_TABLE: Readonly<Record<string, readonly string[]>> = {
  std: ["destroy", "parse_date", "current_date", "buffer_len", "read_buffer"],
  env: ["print", "send_partial_result", "abort"],
  html: ["select_first", "parse_fragment", "select", "size", "set_text", "attr", "html", "text", "base_uri", "own_text", "get"],
  net: ["set_header", "set_body", "init", "send", "html", "set_url"],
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
  | { kind: "ok"; payload: Uint8Array; length: number; capacity: number }
  | { kind: "error"; code: number; message: string };

/**
 * Read the result buffer an export returned.
 *
 * `ptr < 0` is the module's own error code (`-1` carries a message). A length of 0 is a real answer
 * — an empty result list — and is not an error.
 */
export function decodeResultBuffer(memory: MemoryBytes, ptr: number, readString = defaultString): ResultBuffer {
  if (!Number.isInteger(ptr)) return { kind: "error", code: Number.NaN, message: "export returned a non-integer pointer" };
  if (ptr < 0) {
    // `-1` is `AidokuError::Message(string)`: the length/capacity pair is followed by the text.
    if (ptr !== -1 || ptr + 12 > memory.length) return { kind: "error", code: ptr, message: `source error ${ptr}` };
    const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
    const length = view.getInt32(ptr + 8, true);
    if (length <= 0 || ptr + 12 + length > memory.length) return { kind: "error", code: ptr, message: "source error -1" };
    return { kind: "error", code: ptr, message: readString(memory, ptr + 12, length) };
  }
  if (ptr + 8 > memory.length) return { kind: "error", code: ptr, message: "result pointer outside memory" };
  const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
  const length = view.getInt32(ptr, true);
  const capacity = view.getInt32(ptr + 4, true);
  if (length < 0 || capacity < 0) return { kind: "error", code: ptr, message: "result buffer reports a negative length" };
  if (ptr + 8 + length > memory.length) return { kind: "error", code: ptr, message: "result buffer runs past the end of memory" };
  return { kind: "ok", payload: memory.subarray(ptr + 8, ptr + 8 + length), length, capacity };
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
