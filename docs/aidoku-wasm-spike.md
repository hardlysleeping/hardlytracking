# Aidoku WASM host — spike findings (2026-12-03)

Row 34 of `BACKLOG.md` / `B1` of the multi-ecosystem plan. Deliverable was a measurement, and the
measurement decides whether the Aidoku host is built at all.

**Verdict: an Aidoku source runs on WebAssembly in a JS host, with no JVM. Performance is not the
problem. The blocker is that the ABI is synchronous — `net.send` and every `html` call must answer
inside the same turn of the wasm stack — and a webview's main thread cannot do that.**

Reproduce: `node scripts/aidoku-spike.mjs <source.aix> "<query>"` (needs `curl` on the host; the
harness shells out because there is no synchronous fetch in JS).

## What was run

| | |
|---|---|
| package | `ar.aasq-v2.aix` — 93 595 B, from the live Aidoku community list |
| inside | `Payload/{source.json, main.wasm, icon.png, filters.json}`; `main.wasm` **190 695 B** |
| declared | `ar.aasq` "3asq" v2, `minAppVersion` 0.7.1, contentRating 0 |
| host | Node 26 (V8 wasm), host written for this spike: `std`, `env`, `net` real, `html` stubbed |

## Measurements

| step | result |
|---|---|
| compile (`WebAssembly.Module`) | **2.7 ms**, 17 memory pages |
| `start()` | **0.49 ms** |
| `get_search_manga_list("naruto", 1, [])` | **1 097 ms** end to end, of which **~1 040 ms is one HTTP page** |
| the page it fetched | `https://3asq.online/?s=naruto&post_type=wp-manga` → 200, `text/html`, 147 670 B |
| the source built that URL itself | yes — the host only supplied `net.init/set_url/send` |
| result buffer | 10 B (empty list), because the `html` module returned no elements |

So the bytecode is cheap; the call is network-bound, exactly like a native client.

## The ABI, as measured

25 imports across four modules, and 8 exports. `src/lib/hosts/wasm/abi.ts` carries the table and
`tests/fixtures/aidoku/abi.json` is the capture from this package:

```
std   destroy parse_date current_date buffer_len read_buffer
env   print send_partial_result abort
net   set_header set_body init send html set_url
html  select_first parse_fragment select size set_text attr html text base_uri own_text get
exports  start get_search_manga_list get_manga_update get_page_list get_image_request
         handle_deep_link handle_key_migration free_result
```

Results come back as a **pointer into the module's own memory**, not a value:

```
[ len: i32 LE ][ capacity: i32 LE ][ postcard payload ]
```

`-1` means the body is the source's own error message. `decodeResultBuffer` in `abi.ts` is the one
place that layout is read, and it is tested.

## What the source asked for, and the real blocker

A search on this source is HTML scraping, not an API. To turn the page into rows it called:

```
html.select_first("nav.navigation-ajax")
html.select("div.c-tabs-item__content , .manga__item")
html.select("div.nav-previous, nav.navigation-ajax, a.nextpostslink")
```

Three selectors per search — the `html` surface is small in practice, but it must be **synchronous**,
and so must `net.send`. In a browser:

- the main thread cannot block on a fetch (no synchronous XHR; `Atomics.wait` needs cross-origin
  isolation, which would break this app's own CORS-proxied requests);
- a `Worker` **can** use synchronous XHR, which is why a worker-hosted wasm instance is the only
  webview route that keeps the ABI untouched;
- the Tauri path has the same problem — its `http` plugin is async in JS — so a native host would
  have to own the wasm instance (wasmtime in Rust with blocking HTTP) rather than call into JS.

That is a real architectural fork, not a detail, and it is why this row was timeboxed.

## What is proven, and what is not

Proven by running: the package compiles and instantiates against exactly the recorded import set,
`start()` succeeds, the source builds and issues its own network request, and the result buffer is
read correctly by the host.

Not proven: a search that returns rows. The `html` stub answers "empty", so the call completes with
an empty list (`10 B`). A host with a DOM (DOMParser in a webview, a worker-hosted one) is the next
increment, and it is the thing that decides between "Aidoku sources run here" and "Aidoku stays list
+ backup only".

## Recommendation

1. Do **not** build the provider (row 35) yet.
2. The next step is a second, equally timeboxed spike: the same harness inside a `Worker` with
   synchronous XHR and a DOM, answering the three selectors above, on this same package. Success
   there is the go-ahead for `createAidokuProvider`; failure means Aidoku support is list + backup
   only, which the board must then say out loud.
3. Keep `src/lib/hosts/wasm/abi.ts`: header decoding and ABI drift detection are correct and tested
   regardless of which host wins.
