# PaperBack runner host — findings (2026-12-06)

Row 36 of `BACKLOG.md` / `B4` of the multi-ecosystem plan, PaperBack half. The Suwatte half is
`docs/suwatte-runner-spike.md`; the Aidoku spike (`docs/aidoku-wasm-spike.md`) ended in a
synchronous-I/O blocker.

**Verdict: a PaperBack 0.9 `index.js` runs in the app's own worker with no `Buffer` shim and no
external Cheerio — its parser is inside the bundle — and needs exactly one global, `Application`.
The host, the provider, the install path and the registry boot are landed and proven against a real
`SAFE` source.**

## What was run

| | |
|---|---|
| bundle | `AssortedScans/index.js` — **22 093 B**, from `nicartjay.github.io/PaperbackExt/0.9/stable/` |
| declared | `sourceName`, `defaultBaseUrl`, `contentRating = SAFE`, `langCode = 🇬🇧` |
| host | `src/lib/hosts/runners/paperback/host.ts`, fetch = Node's own in the spike, `/api/repo` in the app |
| provider | `src/lib/hosts/runners/paperback/provider.ts` — the same adapter the UI calls |

The bundle size spread matters for the cap: a JSON-API source is 22 kB, but `AsuraScans` is
303 621 B and `APComics` 320 261 B because a bundle carries its own UI helpers **and Cheerio**. The
install cap is 8 MB (`PAPERBACK_SOURCE_LIMIT_BYTES`), not 4 MB like a `.stt`.

## Measurements

| step | result |
|---|---|
| module evaluates | **7 ms** |
| `initialise()` | registers **3** interceptors: `main`, `cookie_store`, `rateLimiter` |
| methods exposed | **18** |
| `getDiscoverSections()` | `[{id:"popular_section",title:"Popular",type:0}, {id:"latest_section",title:"Latest Updates",type:1}]` |
| `getDiscoverSectionItems(section, {page:1})` | **25 rows**, `metadata:{page:2}` (the source's "there is more") |
| `getSearchResults({title:"moon"}, {page:1})` | 1 row — "On the Other Side of the Moon" |
| `getMangaDetails(id)` | author `Nishina Shotarou`, status `Completed`, `shareUrl` |
| `getChapters({mangaId})` | 1 chapter, `chapterId: 681`, title "Oneshot" |
| `getChapterDetails({chapterId, sourceManga})` | **8 real page URLs** |
| total, six calls | **1 532 ms** |

## The host contract: one global

```
Application  scheduleRequest(requestOrUrl) → [response, ArrayBuffer]
             response = { url, status, headers (object), cookies: [{name, value, expires, domain, path}] }
             arrayBufferToUTF8String / arrayBufferToString, getDefaultUserAgent, sleep,
             getState(key) / setState(value, key), Selector / SelectorRegistry,
             registerInterceptor(id, requestSel, responseSel) / unregisterInterceptor(id),
             formDidChange (no-op: this app never draws a source's settings form)
```

Interceptors receive `(request) => request` and `(request, response, data) => data`. **The selector
argument is a handle, not a function.** `Application.Selector(target, key)` returns
`{ target, key }`, and the host must resolve it itself — a host that expected a function sent every
request unmodified and a source's own referer/UA never left. The first version of the host made
exactly that mistake and `tests/unit/paperback-runner.test.mjs` caught it.

## How the bundle is loaded without `eval`

The bundle is a classic script ending in `var source = (function (e) { … })({});`. `paperbackAsModule()`
prepends `const Application = globalThis.__hardlytrackingPaperback;`, appends
`export default source;`, and the text is imported through `worker/module-loader.ts` — the same door
portable packages and Suwatte runners use. `runtime-boundary.test.mjs` still holds: no string is ever
evaluated.

## Three traps, measured

1. **The page number is the second argument.**
   `getSearchResults(query, { page }, sortingOption)`. A number in the third slot searches page 1 and
   silently ignores the sort; the spike did that before this file existed.
2. **`publishDate` is a `Date` the source invented.** `AssortedScans` reported year **53 085**. A
   date that far ahead is not a release, so a chapter date more than seven days in the future is
   dropped rather than printed.
3. **The transport flattens `Set-Cookie`.** Several lines arrive comma-joined, and a cookie value may
   contain a comma (`Expires=Wed, 21 Oct 2015 …`). `cookiesFromHeader()` splits only where a cookie
   plausibly starts (`name=` with no space after the comma). It is a boundary guess, not a parse: a
   source whose login hinges on an exotic cookie name may still not stay signed in. Stated here, not
   hidden.

Two non-traps worth recording, because the earlier spike blamed them: **`Buffer` is only reached
behind `typeof atob === "function" ? … :`**, so a worker never touches it — no shim is needed; and
**Cheerio is inside the bundle**, so there is no external dependency to add.

## Through the app's own seam

Measured end to end through `createPaperbackProvider` on the real source:

| our call | result |
|---|---|
| `sources()` | `paperback:AssortedScans` "Assorted Scans", `baseUrl=https://assortedscans.com`, `supportsLatest` |
| `popular(id, 1)` | **25 items**, `hasNext=true`, real covers |
| `search(id, "moon", 1)` | "On the Other Side of the Moon" |
| `details()` | title, author `Nishina Shotarou`, status `Completed`, `shareUrl`, cover |
| `chapters()` | `paperback:on-the-other-side-of-the-moon::681` — no `uploadedAt` (year 53 085 dropped) |
| `pages()` | **8** real page URLs |

Ids are namespaced as everywhere else: `paperback:<mangaId>` and
`paperback:<mangaId>::<chapterId>`, because `getChapterDetails` needs both and `pages()` is handed
only a chapter id.

Two translations that do not line up with ours:

- **`langCode` is a flag emoji** (`🇬🇧`), not a language code. The real code (`en`) comes from the
  repository index and is persisted into `runner.metadata.languages` at install; `runtimeWithLang()`
  re-applies it when the row boots, so Browse groups the source under a real language.
- **`contentRating` is `SAFE` / `MATURE` / `ADULT`**; the mature two map to `rating: 2`, the same
  number Suwatte uses for its warning flag, so one `nsfw` mapping serves both formats.

Read state: a PaperBack source has no read-state call at all, so `ownsProgress` is true and
`setRead` refuses by name.

## What is landed

- `src/lib/hosts/runners/paperback/host.ts` — the `Application` bridge, `paperbackAsModule`,
  `loadPaperback`, `cookiesFromHeader`.
- `src/lib/hosts/runners/paperback/provider.ts` — the mapping table above, `runtimeOf`.
- `src/lib/hosts/runners/paperback/install.ts` — fetch, 8 MB cap, shape check, `/api/repo` in a
  browser build.
- `src/lib/hosts/runners/runner-worker.ts` — the worker host, shared by both formats: a `format`
  field on the load message decides which bundle loader the worker core calls. Suwatte's copy of this
  plumbing was moved here rather than duplicated.
- `src/lib/hosts/runners/provider.ts` — `createRunnerProvider(format, …)` and `runtimeWithLang`, so
  the registry and the profile branch once instead of at three call sites each.
- `src/lib/extensions/neutral.ts` — `installRoute → paperback-js`, so PaperBack rows get an Install
  button.
- `src/api/{source,dalvik,registry,profile}.ts`, `src/state/library.svelte.ts` — the `paperback`
  provider kind and label, `runner.format` on the row, `installPaperbackEntry`.
- `tests/unit/paperback-runner.test.mjs` — 5 tests over a stub bundle written to the measured shapes
  (no third-party code checked in).

## A PaperBack page in the reader

Walked through the UI on a fresh browser profile at `:8460`, not through a script: add
`https://nicartjay.github.io/PaperbackExt/0.9/stable/` (356 packages, 164 offered, 120 shown, 192
adult-hidden), install `Assorted Scans` 1.4.18.3, open it from Browse, **Popular** returns 25 tiles,
search `moon` returns one, and the series page shows `Nishina Shotarou` / `COMPLETED` /
`SOURCE: PAPERBACK` with its one chapter. **Start reading** lands on
`#read/paperback%3Aon-the-other-side-of-the-moon/paperback%3Aon-the-other-side-of-the-moon%3A%3A681`,
the header reads `1 / 8`, and the first pages decode at 1450×2048 from
`https://i3.wp.com/assortedscans.com/media/series/on-the-other-side-of-the-moon/0`. So the whole
chain — repository index, bundle download, worker boot, source row, listing, details, chapters,
page URLs, reader — is the real one, with no fixture anywhere in it.

Only two things were worth knowing on the way: the repository panel's buttons carry no accessibility
refs, so the click has to be dispatched on the real node, and a source's **Popular** is a tab that
must be pressed before any request goes out (the page then fetches
`/api/v2/series?page=1&sort=-views` itself).

## Not landed

- Aidoku's WASM host (row 34), the novel shelf, and a read-state story for runners that have none.