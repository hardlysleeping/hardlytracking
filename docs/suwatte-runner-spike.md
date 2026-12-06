# Suwatte runner host — findings (2026-12-03)

Row 36 of `BACKLOG.md` / `B3` of the multi-ecosystem plan, Suwatte half. Aidoku's spike
(`docs/aidoku-wasm-spike.md`) ended in a synchronous-I/O blocker; this one did not.

**Verdict: a Suwatte `.stt` runs in the app's own worker, returns real rows, and needs two globals.
The host is landed and proven. PaperBack needs more (measured below), and wiring either into
`SourceProvider` is the next card.**

Reproduce:

```
node --experimental-strip-types --import ./tests/unit/register-ts.mjs \
     scripts/suwatte-runner-spike.mjs <source.stt> "naruto"
```

That imports `src/lib/hosts/runners/suwatte/host.ts` — the same code the worker runs, not a copy.

## What was run

| | |
|---|---|
| bundle | `en.ldez.atsumaru` v1.9 — **35 970 B**, from the live list (`ld3z.github.io/suwatte-sources`) |
| declared | `SourceMetadata = {id, name, version, website, languages, rating, thumbnail}` |
| host | `src/lib/hosts/runners/suwatte/host.ts`, fetch = Node's own in the spike, `/api/repo` in the app |

## Measurements

| step | result |
|---|---|
| bundle evaluated as a module | **7.1 ms** |
| `SourcePackage.bootstrap()` | 0.1 ms |
| methods exposed | **13** — home, item list, search, filters, content, chapters, pages, settings, scanlators |
| `getHomePage()` | 4 feeds: Popular Today / This Week / This Month, Recently Updated |
| `getSearchResults({query:"naruto"}, 1)` | **40 real rows in 413 ms** — Naruto, Naruto (Color), Naruto Pilot, Boruto…, ids and covers included |
| network | **one** request, 200, **178 602 B**, to the source's own search API |

## The host contract: two globals

```
HttpClient   new HttpClient({ baseUrl, rateLimit, headers })
             .get(path) / .post(path, body) → { status, headers, json(), text(), arrayBuffer() }
ObjectStore  ObjectStore.boolean(key) | .string | .stringArray | .number | .dictionary | .set(k,v)
```

Both are asynchronous. That is the whole reason this ecosystem comes before Aidoku: a Worker hosts
it as-is, with no threads, no `Atomics`, no cross-origin isolation.

`ObjectStore` is a `Proxy` in the host, so an accessor this build has not seen answers by the shape
of its name (`…Array` → `[]`, `…boolean` → `false`) instead of throwing. The four the measured
runner asked for: `boolean`, `stringArray`, `string`, `number`.

## How the bundle is loaded without `eval`

A `.stt` is a classic script that assigns `var SourcePackage = (…)(…)` — module-scoped and invisible
once imported. `asModule()` prepends the host bindings and appends `export default SourcePackage;`,
then `loadRunner()` imports it as a `data:` module — the same door `worker/core.ts` already uses for
portable packages. No string is ever evaluated; `runtime-boundary.test.mjs`'s no-`eval`,
no-`new Function` rule still holds, and `tests/unit/suwatte-runner.test.mjs` asserts it on this path.

One detail worth keeping: **each load gets a fresh module**. A `data:` URL is content-addressed, so a
second load of the same text returned the first module and its captured `ObjectStore` — a reloaded
runner would read its old preferences. A unique comment per load fixes it, and a test pins that the
store is read fresh.

## PaperBack: measured, not built

`APComics/index.js` from the live 0.9 repository is **320 261 B** and does **not** evaluate in a bare
JS host: it reads `Buffer` and `atob` at module scope and then throws on `undefined.from`, i.e. it
expects `Application` (its network + byte-conversion bridge) and `Cheerio` (its DOM) before any call
can run. That is a bigger shim than Suwatte's two globals and a separate card; it is *not* blocked on
anything architectural, just on work.

## Through the app's own seam

`createSuwatteProvider` (`src/lib/hosts/runners/suwatte/provider.ts`) wraps the same bundle in the
`SourceProvider` the UI already calls. Measured end to end on the real runner:

| our call | result |
|---|---|
| `sources()` | `suwatte:en.ldez.atsumaru` "Atsumaru", `lang=en`, `nsfw=true` |
| `popular(id, 1)` | **40 items**, `hasNext=true` (feed key `popular_daily`) |
| `search(id, "naruto", 1)` | `Naruto [suwatte:rSmmf]` + its cover |
| `details()` | "Naruto · Masashi Kishimoto · Completed · https://atsu.moe/manga/rSmmf" |
| `chapters()` | **701**; first `#700.5` → `suwatte:rSmmf::2tqg5PYX` |
| `pages()` | **51**; first `https://cdn.atsu.moe/static/pages/rSmmf/2tqg5PYX/0.webp` |

Three translations are worth knowing, because the runner's answers do not line up with ours:

- **`getContent` returns no id.** The series id is the one that was asked for.
- **A chapter id alone cannot fetch pages** — `getChapterPages(manga, chapter)` needs both. So a
  chapter is namespaced `suwatte:<manga>::<chapter>`; runner ids are short aliases, so `::` cannot
  collide.
- **A chapter's `date` is ISO**, and ours is milliseconds; a missing date stays missing.

Read state: the measured API has no read-state call, so `ownsProgress` is true and `setRead` refuses
with a sentence. A wrong read mark is worse than a visible refusal.

## What is landed, and what is not

Landed: `src/lib/hosts/runners/suwatte/host.ts` (host + loader + types seam), `tests/unit/suwatte-runner.test.mjs`
(4 tests, synthetic bundle so no third-party code is checked in), `scripts/suwatte-runner-spike.mjs`,
and this document.

Landed since the first run of this spike: the `SourceProvider` adapter (`provider.ts`), the
`suwatte` provider kind (`src/api/source.ts`, its label, source-mark namespacing and the history
panel's name for it), and 7 tests.

Not landed: **installing** a `.stt` from a Suwatte repository (fetch the bundle, store the row, boot
the provider from the registry), and the same host for PaperBack. Nothing about that is blocked — the
store/boot pattern portable packages already use fits, and the runner host it calls now exists.
