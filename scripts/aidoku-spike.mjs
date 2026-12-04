#!/usr/bin/env node
/**
 * Aidoku WASM host spike — a measurement, not a provider.
 *
 *   node scripts/aidoku-spike.mjs path/to/source.aix [query]
 *
 * It compiles the package's `Payload/main.wasm`, instantiates it with a host that answers the four
 * import modules, calls `start()`, then `get_search_manga_list(query, 1, [])`, and prints what each
 * step cost and what the source asked for.
 *
 * ## The `html` module is logged, not implemented
 *
 * This is deliberate. A real host needs a DOM (`select`, `text`, `attr`, `parse_fragment`, `get`…),
 * which the app has and Node does not. The stub answers "empty", so the call still completes: the
 * measurement is *does a real source run and what does it need*, and the selector calls it makes are
 * the finding. Installing a DOM library here would answer a different question.
 *
 * ## `net.send` is synchronous and therefore shells out to curl
 *
 * The ABI calls `net.send` and expects the response in the same turn of the wasm stack — there is no
 * await inside bytecode. In Node the only honest synchronous HTTP is a blocking child process, so
 * this uses `curl` (`spawnSync`). That constraint is the spike's most important result: see
 * `docs/aidoku-wasm-spike.md`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";

const [aixPath, query = "naruto"] = process.argv.slice(2);
if (aixPath === undefined) {
  console.error("usage: node scripts/aidoku-spike.mjs <source.aix> [query]");
  process.exit(2);
}

// A `.aix` is a zip; fflate is already a dependency, so no external unzip is needed.
const files = unzipSync(new Uint8Array(readFileSync(aixPath)));
const wasm = files["Payload/main.wasm"];
if (wasm === undefined) {
  console.error("that archive has no Payload/main.wasm — not an Aidoku package");
  process.exit(2);
}
const info = files["Payload/source.json"] === undefined
  ? null
  : JSON.parse(new TextDecoder().decode(files["Payload/source.json"]));

let memory;
const store = new Map();
let nextRid = 1;
const asked = [];
const out = (line) => console.log(line);

function bytes() {
  return new Uint8Array(memory.buffer);
}
function readString(ptr, len) {
  return new TextDecoder().decode(bytes().subarray(ptr, ptr + len));
}
function put(item) {
  const rid = nextRid++;
  store.set(rid, item);
  return rid;
}

const imports = {
  std: {
    destroy: (rid) => void store.delete(rid),
    parse_date: () => 0,
    current_date: () => Date.now() / 1000,
    buffer_len: (rid) => {
      const item = store.get(rid);
      return item?.data === undefined ? -1 : item.data.length;
    },
    read_buffer: (rid, ptr, size) => {
      const item = store.get(rid);
      if (item?.data === undefined) return -1;
      bytes().set(item.data.subarray(0, size), ptr);
      return 0;
    },
  },
  env: {
    print: (ptr, len) => out(`  [source] ${readString(ptr, len)}`),
    send_partial_result: (value) => out(`  [source] partial result id ${value}`),
    abort: () => out("  [source] abort"),
  },
  net: {
    init: () => put({ kind: "request", url: "", headers: [], body: null }),
    set_url: (rid, ptr, len) => {
      const request = store.get(rid);
      if (request) request.url += readString(ptr, len);
      return 0;
    },
    set_header: (rid, kp, kl, vp, vl) => {
      const request = store.get(rid);
      if (request) request.headers.push([readString(kp, kl), readString(vp, vl)]);
      return 0;
    },
    set_body: (rid, ptr, len) => {
      const request = store.get(rid);
      if (request) request.body = bytes().slice(ptr, ptr + len);
      return 0;
    },
    send: (rid) => {
      const request = store.get(rid);
      if (request === undefined) return -1;
      const started = process.hrtime.bigint();
      const args = ["-sL", "--max-time", "20", "-D", "-"];
      for (const [key, value] of request.headers) args.push("-H", `${key}: ${value}`);
      if (request.body !== null) args.push("--data-binary", "@-");
      args.push(request.url);
      const result = spawnSync("curl", args, {
        input: request.body ?? undefined,
        maxBuffer: 32 * 1024 * 1024,
        timeout: 25_000,
      });
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      if (result.status !== 0) {
        out(`  net.send ${request.url} failed (${result.status}) in ${ms.toFixed(0)} ms`);
        return -1;
      }
      const text = result.stdout.toString("utf8");
      const split = text.indexOf("\r\n\r\n");
      const head = split >= 0 ? text.slice(0, split) : "";
      const body = split >= 0 ? text.slice(split + 4) : text;
      const status = Number((head.match(/^HTTP\/[\d.]+ (\d+)/) ?? [])[1] ?? 0);
      out(`  net.send ${request.url} → ${status}, ${body.length} B in ${ms.toFixed(0)} ms`);
      return put({ kind: "response", status, body });
    },
    html: (rid) => {
      const response = store.get(rid);
      return put({ kind: "document", body: response?.body ?? "" });
    },
  },
  // Logged, never implemented — this is the surface a real host has to build.
  html: {
    parse_fragment: (ptr, len) => put({ kind: "document", body: readString(ptr, len) }),
    select_first: (rid, sp, sl) => {
      asked.push(`select_first("${readString(sp, sl)}")`);
      return -1;
    },
    select: (rid, sp, sl) => {
      asked.push(`select("${readString(sp, sl)}")`);
      return put({ kind: "list", items: [] });
    },
    size: (rid) => store.get(rid)?.items?.length ?? 0,
    set_text: () => 0,
    attr: (rid, ap, al) => {
      asked.push(`attr("${readString(ap, al)}")`);
      return -1;
    },
    html: () => -1,
    text: () => -1,
    base_uri: () => -1,
    own_text: () => -1,
    get: (rid, kp, kl) => {
      asked.push(`get("${readString(kp, kl)}")`);
      return -1;
    },
  },
};

const compiledAt = process.hrtime.bigint();
const module = new WebAssembly.Module(wasm);
const compileMs = Number(process.hrtime.bigint() - compiledAt) / 1e6;
const instance = new WebAssembly.Instance(module, imports);
memory = instance.exports.memory;

out(`package  ${info?.info?.id ?? "(no source.json)"} ${info?.info?.name ?? ""} v${info?.info?.version ?? "?"}`);
out(`wasm     ${wasm.length} B, compiled in ${compileMs.toFixed(2)} ms, ${memory.buffer.byteLength / 65536} memory pages`);
out(`imports  ${Object.entries(imports).map(([m, fns]) => `${m}:${Object.keys(fns).length}`).join(" ")}`);

const startedAt = process.hrtime.bigint();
instance.exports.start();
out(`start()  ${(Number(process.hrtime.bigint() - startedAt) / 1e6).toFixed(2)} ms`);

// The descriptors the source reads back through std.buffer_len / read_buffer.
const queryRid = put({ kind: "string", data: new TextEncoder().encode(query) });
const filtersRid = put({ kind: "bytes", data: new Uint8Array([0]) }); // postcard: empty Vec

out(`\nget_search_manga_list("${query}", page 1, no filters)`);
const callAt = process.hrtime.bigint();
let ptr;
try {
  ptr = instance.exports.get_search_manga_list(queryRid, 1, filtersRid);
} catch (error) {
  out(`  threw: ${error instanceof Error ? error.message : String(error)}`);
  out(`  asked for: ${asked.join(", ") || "nothing"}`);
  process.exit(1);
}
const callMs = Number(process.hrtime.bigint() - callAt) / 1e6;

if (ptr <= 0) {
  out(`  returned ${ptr} (an error code) in ${callMs.toFixed(0)} ms`);
  process.exit(1);
}
const view = new DataView(memory.buffer);
const length = view.getInt32(ptr, true);
out(`  returned a ${length} B buffer in ${callMs.toFixed(0)} ms`);
out(`  empty for this host: ${length <= 10 ? "yes — the html module above is a stub" : "no"}`);
out(`  html calls the source made: ${asked.length === 0 ? "none" : asked.join(", ")}`);
