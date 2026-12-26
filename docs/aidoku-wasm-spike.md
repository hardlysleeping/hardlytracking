# Aidoku WASM host — spike findings (2026-12-03)

Row 34 of `BACKLOG.md` / `B1` of the multi-ecosystem plan. Deliverable was a measurement, and the
measurement decides whether the Aidoku host is built at all.

**Verdict: an Aidoku source runs on WebAssembly in a JS host, with no JVM. Performance is not the
problem. The blocker is that the ABI is synchronous — `net.send` and every `html` call must answer
inside the same turn of the wasm stack — and a webview's main thread cannot do that.**

> **B2 outcome (2026-12-25):** the blocker was resolved by moving the wasm into a dedicated Worker
> that answers `net.send` with synchronous XHR through a guarded same-origin `/api/aidoku` and
> answers the `html` imports with `linkedom`. Search now returns rows on the real v3 package; see
> [B2 outcome](#b2-outcome-2026-12-25) below for implemented scope, measured proof, and what remains
> explicitly unproven. The 2026-12-03 findings are kept as history.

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

## B2 outcome (2026-12-25)

The B2 go-ahead conditions from the spike were met and the host was built. This section records
what shipped, what was measured without live network, and what is still not proven.

### Implemented scope

- **Measured v3 ABI** (`src/lib/hosts/wasm/abi.ts`): exactly the 33 imports a real v3 package
  uses — `html` 15, `std` 5, `env` 3, `net` 9, `defaults` 1 — with `missingImports()` refusing any
  other import as `module:name`. Corrected result-buffer decoding is preserved (total length
  includes the 8-byte header; a source error message buffer starts with `-1` and message text at
  `ptr + 12`). Postcard decoding lives in `src/lib/hosts/wasm/postcard.ts`; trailing bytes after
  `hasNext` are rejected by name.
- **`.aix` package parsing and validation** (`src/lib/hosts/wasm/aidoku-package.ts`,
  `src/lib/extensions/aidoku-install.ts`): unzips `Payload/main.wasm`, `Payload/source.json`, and
  optional `Payload/filters.json`; missing/invalid parts reject as `not an Aidoku package: <reason>`
  before a row is written. Validation compiles the wasm and checks imports and required exports
  (`start`, `get_search_manga_list`, `memory`).
- **Dedicated Worker per package** (`src/lib/extensions/worker/aidoku-worker.ts`,
  `aidoku-core.ts`, `aidoku-imports.ts`, `aidoku-runtime.ts`, `aidoku-protocol.ts`): the source wasm
  never runs on the UI thread. `linkedom` supplies the DOM and selector operations. `net.send`
  issues synchronous XHR to the token-guarded same-origin `/api/aidoku` proxy, which allows only
  GET/POST to public http(s) targets, caps request/response sizes, follows validated redirect hops,
  and refuses private hosts including IPv4-mapped IPv6. Host calls are serialized one at a time with
  a 30-second deadline; timeout or `close()` terminates the Worker and rejects pending calls.
- **Search-only `aidoku` provider** (`src/lib/hosts/wasm/aidoku-provider.ts`, `src/api/source.ts`):
  `sources()` and `search()` are implemented; covers are mapped through the existing `/api/img`
  proxy helper. Every other operation rejects by name (see below).
- **Install, restore, and lifecycle** (`src/api/profile.ts`, `src/api/registry.ts`,
  `src/lib/extensions/aidoku-install.ts`, `src/state/library.svelte.ts`,
  `src/lib/extensions/neutral.ts`, `src/views/Extensions.svelte`): the `.aix` bytes and metadata are
  validated, persisted on the installed-extension row, and restored into the registry at boot;
  enable/disable/uninstall start or stop the Worker. Neutral routing maps `ecosystem: "aidoku"` to
  the `aidoku-wasm` host (`label: "Aidoku"`, no `missing`), `installEntry` routes Aidoku before
  `ensureExtensionHost()` or any APK download, and the Extensions row gets the normal Install button
  without the APK-only "On PC" action.

### Measured proof (no live network)

Fixtures: `tests/fixtures/aidoku/ar.aasq-v3.aix` (116,464 B, `Payload/main.wasm` 247,120 B),
`aasq-search.html` (148,598 B, the captured 200 response for `?s=naruto`), and
`worker-result.json` (the original worker capture).

- The real v3 wasm compiles against the 33-import table with zero missing imports and exports
  `start`, `get_search_manga_list`, `free_result`, `memory`, and the remaining captured names.
- `tests/unit/aidoku-install-flow.test.mjs` installs the real `.aix`, restores the stored row
  through `createProviders`, and calls `provider.search("aidoku:ar.aasq", "naruto", 1)` on the real
  wasm. A Worker stand-in drives `createAidokuCore`; its request stub returns the fixture HTML with
  no network. The captured worker call made one GET to
  `https://3asq.online/?s=naruto&post_type=wp-manga`, parsed 148,598 B in ~20.7 ms, and decoded a
  443-byte postcard payload (451-byte buffer, capacity 516, trailing bytes 0).
- The result is 3 entries with `hasNext: false`, matching `worker-result.json`'s keys and titles
  (`Naruto – Digital Colored`, `Naruto Gaiden: Nanadaime Hokage to Akairo no Hanatsuzuki`,
  `Naruto`), with every cover rewritten to a `/api/img?url=...` URL.
- The install flow also proves `downloadAidokuPackage` → `profile.installAidoku` stores the wasm,
  metadata, and source row, and that `installEntry` routes Aidoku before the Dalvik host/APK path.
- `npm run build` emits a dedicated `dist/assets/aidoku-worker-*.js` chunk (425.87 kB in this build,
  including `linkedom`), so the worker bootstrap is bundled separately from the main app chunk.

### Explicitly unproven

- Operations beyond search reject by name: `popular`, `latest`, `details`, `chapters`, `pages`,
  `deep-links`, `settings`, `filters`, `readState`, and `setRead`. No UI path has been wired for
  them and no source behaviour for them has been exercised.
- The browser Worker bootstrap (`aidoku-worker.ts`), including synchronous XHR and `linkedom`
  inside a real WebView, is not exercised in the Node suite; the core is tested with injected I/O
  and a Worker stand-in. Device and browser sweeps were out of scope.
- Live network fetching through `/api/aidoku` against a real website is not part of the test
  proof; proxy tests use local servers and stubbed fetch fixtures. DNS rebinding TOCTOU remains
  between the pre-fetch DNS lookup guard and the fetch's own resolution.
- Only one Aidoku source (`ar.aasq` v3, Arabic, HTML scraping) is proven end to end. Other
  sources' wasm patterns, languages, content ratings, and error paths are unmeasured.
- Cover URLs are proven as proxied `/api/img?url=...` strings; the actual image fetch through
  `/api/img` is covered by existing tests, not this fixture flow.
- Build/bundle output for the browser Worker chunk is checked by the repository build command, not
  by the Node fixtures.
