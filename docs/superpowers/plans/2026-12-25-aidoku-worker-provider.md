# Aidoku Worker Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Install Aidoku `.aix` packages and run their wasm search through a dedicated Worker with measured v3 imports, a guarded same-origin HTTP proxy, and a `SourceProvider` whose unproven operations reject by name.

**Architecture:** The host unzips `.aix` (`fflate`) and persists `Payload/main.wasm` plus parsed `source.json` metadata on the extension row. A dedicated worker compiles only that wasm against the 33 measured v3 imports; HTML work uses `linkedom`, while synchronous XHR calls `/api/aidoku` (token-guarded, bounded, private-address refusing). A Node-testable core accepts injected request/parse functions, and the host runtime serializes one call in flight with a deadline.

**Tech Stack:** TypeScript, Web Workers, WebAssembly, `fflate`, `linkedom`, Node test runner, Vite, existing `SourceProvider`, profile, registry, and extension store.

**Spec:** `docs/aidoku-wasm-spike.md` (B2 GO conditions); Backlog row 35 defines images through `/api/img`; do not edit the main checkout's backlog.

## Global Constraints

- B2 only: images use existing `/api/img`; one Aidoku call in flight per source runtime; each call has a deadline.
- One dedicated Worker per installed Aidoku package; never run package wasm on the UI thread.
- Wasm network access is synchronous XHR through token-guarded same-origin `/api/aidoku`; downloaded code gets no other network path.
- Provide exactly the measured v3 import table; reject any other import by `module:name`, and reject unproven operations by name.
- Preserve corrected result-buffer decoding in `src/lib/hosts/wasm/abi.ts`; do not regress its tests.
- Only modify the isolated worktree `/home/bazzite/apps/ht-aidoku-b2` on `feat/aidoku-worker-provider-20261225`. No pushes, PRs, releases, deploys, real data writes, or device/browser sweeps.

## Review Focus

- Malformed `.aix`, missing `Payload/main.wasm` or invalid `source.json`: reject before replacing/persisting a row (Task 2 tests).
- Unknown wasm imports/exports: name the missing import or unsupported operation (Tasks 2 and 4 tests).
- Proxy non-http(s), private hosts, bad methods, oversized request/response, timeout: bounded refusal, never an open proxy (Task 1 tests).
- Serialized calls and deadline: second call waits; timeout rejects and does not leave runtime wedged (Task 3 tests).
- Missing optional fields (`cover`, `authors`, `tags`) and malformed postcard data: valid rows survive, bad bytes throw a named error (Tasks 2 and 4 tests).

---

### Task 1: `linkedom` dependency and guarded `/api/aidoku` proxy

**Files:**
- Modify: `package.json`, `package-lock.json` (`linkedom` in `dependencies`)
- Create: `server/aidoku-proxy.mjs`
- Modify: `server/proxy.mjs` (dispatch `/api/aidoku`, expose `x-aidoku-final-url` in CORS)
- Modify: `vite.config.ts` (dev proxy `/api/aidoku` → `LOCAL_PROXY`)
- Create: `tests/unit/aidoku-proxy.test.mjs`

**Interfaces:**
- `server/aidoku-proxy.mjs` exports:
  - `AIDOKU_REQUEST_MAX_BYTES = 4 * 1024 * 1024`, `AIDOKU_RESPONSE_MAX_BYTES = 32 * 1024 * 1024`, `AIDOKU_DEADLINE_MS = 30_000`.
  - `aidokuTarget(url: string): { url: string; method: "GET" | "POST" } | { status: number; error: string }` — requires `?url=`, http(s) only, refuses `privateHost` targets, method GET/POST only.
  - `serveAidoku(request, response): Promise<void>` — forwards method/body with allow-listed headers (`user-agent, referer, origin, accept, accept-language, cookie, content-type`), default upstream UA when missing, follows redirects, returns upstream status and bytes with `content-type`, `content-length`, `cache-control: no-store`, and `x-aidoku-final-url: encodeURIComponent(upstream.url)`. 502 on fetch error, 504 on timeout, 413 over caps, 405 bad method, 400 missing/bad URL, 403 private host.
- Production server routes `path === "/api/aidoku"` to `serveAidoku` under the existing `/api/*` token guard; CORS adds `Access-Control-Expose-Headers: x-aidoku-final-url`.

- [ ] **Step 1: Write failing tests** in `tests/unit/aidoku-proxy.test.mjs` using `createServer(serveAidoku)` plus a local upstream (follow `tests/unit/suwayomi-proxy.test.mjs` style): GET search URL returns body/status/final URL; POST forwards body and safe headers while dropping non-allow-listed headers; missing/bad/non-http URL `400`, private hosts `403`, method `PUT` `405`; oversized response `413`; slow upstream `504` with short test deadline injection or a `timeoutMs` option on `serveAidoku`; production `server/proxy.mjs` token `401` without token and `200` with token.
- [ ] **Step 2: Run** `node --test tests/unit/aidoku-proxy.test.mjs`; confirm missing-module/route failures.
- [ ] **Step 3: Implement** proxy module, dispatch, CORS expose-header, Vite entry, and `npm install linkedom` (commit updated lockfile).
- [ ] **Step 4: Run** focused test and confirm pass.
- [ ] **Step 5: Commit** `feat: add guarded Aidoku HTTP proxy`.

### Task 2: Measured v3 ABI, postcard decoding, and `.aix` package parsing

**Files:**
- Modify: `src/lib/hosts/wasm/abi.ts` (v3 import table + doc comment)
- Create: `src/lib/hosts/wasm/postcard.ts`
- Create: `src/lib/hosts/wasm/aidoku-package.ts`
- Replace: `tests/fixtures/aidoku/abi.json` with measured v3 import capture
- Create: `tests/fixtures/aidoku/ar.aasq-v3.aix` (copy read-only `/tmp/opencode/ar.aasq-v3.aix`, 116,464 B)
- Create: `tests/fixtures/aidoku/aasq-search.html` (copy read-only `/tmp/opencode/aasq-search.html`, real 200 response for `?s=naruto`)
- Modify: `tests/unit/aidoku-abi.test.mjs` (`imports.length === 33` and sets)
- Create: `tests/unit/aidoku-postcard.test.mjs`, `tests/unit/aidoku-package.test.mjs`

**Interfaces:**
- `AIDOKU_IMPORT_TABLE`: `html`: `base_uri, select_first, select, size, has_class, data, attr, html, text, own_text, tag_name, get, children, child_nodes, kind`; `std`: `destroy, parse_date, current_date, buffer_len, read_buffer`; `env`: `print, send_partial_result, abort`; `net`: `send, html, set_header, get_status_code, set_body, init, data_len, read_data, set_url`; `defaults`: `get`. `missingImports()` unchanged.
- `src/lib/hosts/wasm/postcard.ts` exports `PostcardReader` (`readVarint`, `readByte`, `readBool`, `readString`, `readOption<T>`, `readVec<T>`, `readU64`, `offset`, `remaining`; throws named truncation/invalid-tag errors), `AidokuManga`, `AidokuMangaPageResult`, and `decodeMangaPageResult(payload: Uint8Array): AidokuMangaPageResult`. Field order: `key, title, cover?, artists?, authors?, description?, url?, tags?, status, contentRating, viewer, updateStrategy, nextUpdateTime?, chapters?`; enums match spike (`status` unknown/ongoing/completed/cancelled/hiatus; `contentRating` unknown/safe/suggestive/nsfw; `viewer` unknown/left-to-right/right-to-left/vertical/webtoon; `updateStrategy` always/never); `chapters` option must be null for page rows; followed by `hasNext` bool. Optional fields are null when absent.
- `src/lib/hosts/wasm/aidoku-package.ts` exports `AidokuSourceInfo`, `AidokuPackage { wasm: Uint8Array; info: AidokuSourceInfo; filters: unknown[] | null }`, `parseSourceInfo(text: string)`, `unpackAidokuPackage(aix: Uint8Array)`. `unzipSync` reads `Payload/main.wasm`, `Payload/source.json`, optional `Payload/filters.json`; missing/invalid parts throw `not an Aidoku package: <reason>`.

- [ ] **Step 1: Write failing tests** asserting v3 import table matches the real wasm (`WebAssembly.Module.imports` on unpacked fixture must have zero `missingImports`), real `worker-result.json` payload decodes exactly 3 rows with fixture keys/titles and `hasNext`, truncated invalid postcard throws, real `.aix` unpacks metadata (`ar.aasq`, `3asq`, version 3, url, languages `["ar"]`, wasm 247,120 B, filters length 6), bad zip/missing wasm/invalid json reject by name.
- [ ] **Step 2: Run** `node --test tests/unit/aidoku-abi.test.mjs tests/unit/aidoku-postcard.test.mjs tests/unit/aidoku-package.test.mjs`; confirm expected failures.
- [ ] **Step 3: Implement** the three modules and replace fixtures.
- [ ] **Step 4: Run** focused tests; confirm pass.
- [ ] **Step 5: Commit** `feat: decode Aidoku v3 packages and results`.

### Task 3: Isolated Aidoku Worker protocol, imports, and host runtime

**Files:**
- Create: `src/lib/extensions/worker/aidoku-protocol.ts`
- Create: `src/lib/extensions/worker/aidoku-imports.ts`
- Create: `src/lib/extensions/worker/aidoku-core.ts`
- Create: `src/lib/extensions/worker/aidoku-worker.ts` (browser worker bootstrap)
- Create: `src/lib/extensions/worker/aidoku-runtime.ts` (host-side runtime)
- Create: `tests/unit/aidoku-imports.test.mjs`, `tests/unit/aidoku-worker.test.mjs`, `tests/unit/aidoku-runtime.test.mjs`

**Interfaces:**
- Protocol: `AIDOKU_PROTOCOL = 1`, `AIDOKU_CALL_DEADLINE_MS = 30_000`, `AidokuMethod = "search"`. `AidokuWorkerConfig { proxyBase: string; token?: string; userAgent?: string; settings?: Record<string, string> }`. `AidokuHttpRequest { method: "GET" | "POST"; url: string; headers: Record<string, string>; body?: Uint8Array }`. `AidokuHttpResponse { status: number; url: string; body: Uint8Array }`. Host→worker: `load { protocol, packageId, wasmBase64, info, config }`, `call { id, method, args }`, `dispose`. Worker→host: `ready { protocol }`, `failed { error }`, `result { id, ok, value }` / `result { id, ok: false, error }`, with `AidokuError { code: "unsupported" | "threw" | "timeout"; message: string }`.
- `aidoku-imports.ts`: `createAidokuImports(ctx: { memory(): WebAssembly.Memory; parseHtml(html: string): Document; request(req: AidokuHttpRequest, config: AidokuWorkerConfig): AidokuHttpResponse; config: AidokuWorkerConfig; print(message: string): void }): WebAssembly.Imports`. Provide exactly all 33 v3 names, porting semantics from the spike `/home/bazzite/apps/ht-aidoku-spike/scripts/aidoku-worker-worker.mjs` (handle store, node kinds, `own_text`, `abs:` attribute resolution, linkedom select, `net` request/response state, mutating HTML stubs return `-1`, `defaults.get` returns `-2` for missing key, `parse_date` returns `-5`). `net.send` uses `ctx.request`, maps transport throw/status 0 to `-10`, missing URL `-4`, unknown request `-1`.
- `aidoku-core.ts`: `createAidokuCore({ post, io })` where `io: { parseHtml(html): Document; request(req, config): AidokuHttpResponse }`. Handles `load`: base64-decode wasm, compile with `createAidokuImports`, call `start()`, emit `ready`; reject compile/instantiation/import failures via `failed`. Handles `call("search", [query, page])`: encode `query` string handle and empty filter postcard bytes handle, call `get_search_manga_list(queryPtr, page, filterPtr)`, read result with corrected `decodeResultBuffer` from `abi.ts`, copy payload (`new Uint8Array(result.payload)`), call `free_result(ptr)` when available, decode with `decodeMangaPageResult`, post `{ items, hasNext }`. Error results become `ok: false` with code/message. `dispose` clears state.
- `aidoku-worker.ts`: `parseHtml = (html) => parseHTML(html).document as unknown as Document` (`parseHTML` from `linkedom`); `request` opens synchronous XHR (`xhr.open(method, url, false)`, `responseType = "arraybuffer"`), URL = `proxyBase` + `url` + method direct on `/api/aidoku` (append `token` query param when configured), copies only non-forbidden request headers, sends body; status 0 or throw bubbles so import maps to `-10`; returns status, decoded `x-aidoku-final-url` header when present else request URL, body bytes. Starts `createAidokuCore` wired to `self.postMessage` / `onmessage`.
- `aidoku-runtime.ts`: `openAidokuWorker(options: { packageId: string; wasm: Uint8Array; info: AidokuSourceInfo; config: AidokuWorkerConfig; spawn?: () => WorkerLike; deadlineMs?: number }): Promise<AidokuRuntime>` where `AidokuRuntime { packageId; search(query: string, page: number): Promise<AidokuMangaPageResult>; close(): void }`. Default spawn uses `new Worker(new URL("./aidoku-worker.ts", import.meta.url), { type: "module" })`. Serialize calls through a promise queue so only one call is posted at a time; apply per-call deadline; on timeout reject that call and close/fail runtime so it cannot stay wedged; `close()` terminates and rejects pending calls; load failure rejects `openAidokuWorker` after terminating. Provide `aidokuWorkerConfig(): AidokuWorkerConfig` using `apiUrl("/api/aidoku")` and `hostToken()` (host helpers from `src/lib/host.ts`), optional overrides.

- [ ] **Step 1: Write failing tests**: `aidoku-imports.test.mjs` exercises linkedom DOM/selector ops, `abs:` URL resolution, `own_text`, request state/send/read_data/status/url/body, stubs `-1`, `defaults.get -2`; `aidoku-worker.test.mjs` wraps `createAidokuCore` in a stand-in port with real unpacked wasm + linkedom, stub `request` returns `aasq-search.html` fixture, asserts `search("naruto", 1)` returns the 3 rows/titles/keys matching `worker-result.json` and `hasNext`; `aidoku-runtime.test.mjs` uses stand-in workers to assert one call in flight, queued call order, deadline rejection and close.
- [ ] **Step 2: Run** focused tests; confirm failures.
- [ ] **Step 3: Implement** protocol/imports/core/worker/runtime. Do not include spike telemetry or `eval`/`new Function`.
- [ ] **Step 4: Run** focused tests; confirm pass.
- [ ] **Step 5: Commit** `feat: run Aidoku wasm in a dedicated worker`.

### Task 4: `aidoku` provider kind and search-only provider

**Files:**
- Modify: `src/api/source.ts` (`ProviderKind`, `PROVIDER_KINDS`, `LABELS`)
- Create: `src/lib/hosts/wasm/aidoku-provider.ts`
- Create: `tests/unit/aidoku-provider.test.mjs`

**Interfaces:**
- Add provider kind `"aidoku"` and label `"Aidoku"` (every switch over `ProviderKind` that is exhaustive must handle it; run `tsc`).
- `createAidokuProvider({ packageId, info, runtime, image = proxiedImage }): SourceProvider`:
  - `sources()`: one `Source` `{ id: joinId("aidoku", packageId), provider: "aidoku", name: info.name, lang: info.languages[0], baseUrl: info.url, nsfw: info.contentRating >= 2 }` (omit empty `lang`; `lang` only when languages nonempty).
  - `search(sourceId, query, page, filters?)`: reject non-`aidoku` ids via `nativeId`; call `runtime.search(query, page)`; map `AidokuManga` rows to `Series { id: joinId("aidoku", manga.key), provider: "aidoku", title: manga.title, ... }`: `cover` only when non-empty through `proxiedImage` (existing `/api/img` helper in `src/lib/pages.ts`), `author: manga.authors?.[0] ?? manga.artists?.[0]` only when present, `description`/`url` only when present. Return `paged(items, result.hasNext)`.
  - Reject every unproven operation by name in a Promise rejection (`<packageId> <operation>() is not supported yet: only search has been proven`): `popular`, `latest`, `details`, `chapters`, `pages`, `readState`, `setRead`. Include `filters` with that same rejection if the interface exposes it. `ownsProgress: true` (no server progress mirror yet). Do not silently return empty results.

- [ ] **Step 1: Write failing tests** for source mapping, search result mapping through a stub `proxiedImage`, exact named rejection for each unproven method, and `providerLabel("aidoku") === "Aidoku"`.
- [ ] **Step 2: Run** `node --test tests/unit/aidoku-provider.test.mjs`; confirm failures.
- [ ] **Step 3: Implement** provider and source-kind additions; fix exhaustive switches surfaced by `npx tsc --noEmit` (do not review unrelated errors without cause).
- [ ] **Step 4: Run** focused test and `npx tsc --noEmit`; confirm pass.
- [ ] **Step 5: Commit** `feat: add Aidoku provider kind`.

### Task 5: Package install, persisted row, registry restore, enable/uninstall

**Files:**
- Create: `src/lib/extensions/aidoku-install.ts`
- Modify: `src/api/dalvik.ts` (`InstalledExtension.aidoku`)
- Modify: `src/api/registry.ts` (`RegistryConfig.aidokuSpawn`, `ProviderSet.aidoku`, boot loop)
- Modify: `src/api/profile.ts` (`installAidoku`, `listExtensions` own-row check, enable/disable branch, uninstall branch)
- Create: `tests/unit/aidoku-lifecycle.test.mjs`, `tests/unit/aidoku-registry-boot.test.mjs`

**Interfaces:**
- `InstalledExtension.aidoku?: { wasm: ArrayBuffer; info: AidokuSourceInfo }` (mirrors stored `apk` bytes; DB store base64-encodes ArrayBuffer).
- `src/lib/extensions/aidoku-install.ts`:
  - `AIDOKU_PACKAGE_LIMIT_BYTES = 8 * 1024 * 1024`, `aidokuExtensionId(packageId): string` (`aidoku:${packageId}`).
  - `downloadAidokuPackage(entry: Pick<ExtensionEntry,"name"|"apkUrl">, fetchImpl?): Promise<Uint8Array>` (same proxy/token URL rule as repository downloads; size/error checks).
  - `aidokuPackageUrl`/download via existing repo proxy when local server exists, direct `withToken` otherwise.
  - `validateAidokuPackage(aix: Uint8Array): AidokuPackage` → unpack, compile `WebAssembly.Module`, `missingImports(WebAssembly.Module.imports(...))` must be empty else throw naming imports, verify required exports (`start`, `get_search_manga_list`, `memory`).
  - `aidokuRuntimeFromRow(row: InstalledExtension, spawn?: () => WorkerLike): Promise<AidokuRuntime | null>` boots runtime with `aidokuWorkerConfig()` when `row.aidoku` present.
  - `aidokuRow(input, sources): InstalledExtension` builds row with `sources` mapped from `Source` rows (`{ id, name, lang? }`).
- `LibraryProfile.installAidoku(input: { aix: Uint8Array; name?: string; iconUrl?: string; repoUrl?: string; versionName?: string; versionCode?: number; enabled?: boolean }): Promise<InstalledExtension>`: validate/unpack first; open runtime and ask provider `sources()` before replacing/writing; persist row; swap previous provider/worker for same `packageId` in `providers` and `registry.aidoku`; if disabled close runtime and keep row.
- `RegistryConfig.aidokuSpawn?: () => WorkerLike`; `ProviderSet.aidoku: Map<string, { provider: SourceProvider; runtime: AidokuRuntime }>`; `createProviders` boots enabled `row.aidoku` rows with warnings on failure (same pattern as `row.runner`); `setExtensionEnabled` and `uninstallExtension` treat Aidoku rows like worker-owned rows (start/stop worker, remove provider, delete row); `profile.listExtensions` includes `row.aidoku !== undefined` in own rows when a host registry exists.

- [ ] **Step 1: Write failing tests** for validation rejecting bad zip/missing wasm/unknown import/required export; install persists `aidoku` row and registers provider; failed update leaves prior row/provider untouched; registry boot restores enabled row and skips disabled; disable closes worker and removes provider; uninstall deletes row; `listExtensions` keeps Aidoku row on host-backed profile.
- [ ] **Step 2: Run** focused tests; confirm failures.
- [ ] **Step 3: Implement** install glue, row shape, registry boot, and profile lifecycle using existing `row.runner`/`row.portable` patterns.
- [ ] **Step 4: Run** focused tests; confirm pass.
- [ ] **Step 5: Commit** `feat: install and restore Aidoku providers`.

### Task 6: Neutral install routing, UI flow, B2 documentation, and fixture end-to-end proof

**Files:**
- Modify: `src/lib/extensions/neutral.ts` (`InstallHost` adds `"aidoku-wasm"`; Aidoku route returns it without missing text; remove `MISSING.aidoku`)
- Modify: `src/state/library.svelte.ts` (`installAidokuEntry(entry, repoUrl)` + `installEntry` routing; downloads `.aix` via `downloadAidokuPackage`, delegates to `profile.installAidoku`, refreshes helpers)
- Modify: `src/views/Extensions.svelte` if it switches exhaustively on install hosts (check `installRoute` usage; keep button behavior working)
- Modify: `tests/unit/extensions-neutral.test.mjs` (Aidoku expects `{ host: "aidoku-wasm" }`)
- Create: `tests/unit/aidoku-install-flow.test.mjs`
- Modify: `docs/aidoku-wasm-spike.md` (B2 outcome: implemented scope, measured proof, explicitly unproven operations)

**Interfaces:**
- `installRoute({ ecosystem: "aidoku" })` returns `{ host: "aidoku-wasm", label: "Aidoku" }` (no `missing`).
- `installEntry` routes `entry.ecosystem === "aidoku"` to `installAidokuEntry`, after content-level refusal guard and before `ensureExtensionHost`/APK path; Aidoku does not need Dalvik host.
- `installAidokuEntry` uses the existing repository row `apkUrl` and passes `name`, `iconUrl`, `repoUrl`, `versionName`, `versionCode` into profile install.
- End-to-end test uses stand-in worker/core and real fixture search HTML + real wasm to prove: row → registry restore → provider search → `/api/img` cover URL; no live network.

- [ ] **Step 1: Write failing tests** updating neutral route expectation and adding full flow test (fake profile/worker is fine for install routing; fixture worker test for search/covers).
- [ ] **Step 2: Run** focused tests; confirm expected failure.
- [ ] **Step 3: Implement** routing, library entry, UI handling, doc update.
- [ ] **Step 4: Run** focused tests, then full `npm test` and `npm run check`; run `npm run build` only if worker chunk bundling needs verification (report result either way). Do not run browser/hardware sweeps.
- [ ] **Step 5: Commit** `feat: route Aidoku installs through the WASM host`.
