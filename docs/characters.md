# Characters: global database and portable pack

A character record is global: one entry per hero, independent of any title or source. Which
characters appear in a title is a **title tag** — kept in the local `characterTags` store keyed by
series id, so it varies by source, and deliberately kept out of the exchange format.

Code: `src/lib/characters/` — `model.ts` (records, identity, merge rules), `pack.ts` (file format),
`store.ts` (`CharacterStore` over the shared `Database`). Stores: `characters` (key `id`),
`characterTags` (key `seriesId`); DB v19 in `src/lib/db/open.ts`. `title.ts` is the series page's
reader over `CharacterStore`, mapping records into the strip's `CharacterEntry` shape.

## Record

| field | meaning |
|---|---|
| `id` | identity key, assigned once when the record is created and never changed |
| `heroName` | display hero name (required) |
| `secretIdentity` | civilian name, e.g. `Peter Parker` |
| `universe` | earth/multiverse, e.g. `Earth-616` |
| `publisher` | e.g. `Marvel` |
| `icon` | icon bytes (`Blob`, 512 KiB cap, `image/*` only) |
| `updatedAt` | last time a field or the icon changed (ms) |

A title's tags are `{seriesId, characters: string[], updatedAt}` — character ids in display order.
`titleCharacters(seriesId)` filters out ids whose character no longer exists; `setTitleCharacters`
dedupes in order, drops unknown ids, and removes the row when the list is empty; removing a
character takes its id out of every title row.

## Identity key and comparison

Text is folded for comparison only: NFKD + diacritics dropped, case folded, `&` → `and`,
apostrophes removed, everything else that is not a letter/digit becomes a space
(`Spider-Man` = `Spider Man`). Display strings are never rewritten by folding.

- Hero key: folded `heroName`.
- Secret key: folded `secretIdentity`.
- Publisher key: folded publisher with a small alias table (`Marvel Comics` → `marvel`,
  `DC Comics` / `D.C. Comics` → `dc`, `Image Comics` → `image`, …).
- Earth key: folded `universe` with parenthetical qualifiers removed and a leading `earth` dropped
  (`Earth-616`, `earth 616`, `616`, `Earth-616 (Main)` → `616`).

`characterKey = character:<publisher>|<earth>|<hero>|<secret>`, e.g.
`character:marvel|616|spider man|peter parker` (missing parts are empty:
`character:marvel|616|spider man|`, `character:||professor x|`). All four fields a character is
known by are in the key, so two people who share a codename on one Earth — Peter Parker and
Miles Morales are both `Spider-Man` on Earth-616 — are two characters, not one.

## Dedupe / merge rules

Two drafts name the same character when:

1. their hero keys fold equal, **or** both carry a secret identity and those fold equal (aliases
   such as `Spider-Man` / `The Amazing Spider-Man` for one Peter Parker), **and**
2. they do not carry two different known secret identities (those are two people who share a
   codename), **and** publisher and earth keys are compatible — equal, or one side unknown. A
   known different publisher or earth never merges.

Lookup order: an exact `characterKey` hit first; otherwise the most specific candidate by shared
non-empty fields (hero 2, secret identity 2, publisher 1, earth 1), ties going to the most recently
updated record, then the lexicographically smallest id.

Merging an incoming draft into a local record:

- the local record keeps every non-empty field, including its display spelling and its icon;
- the incoming draft fills only what the local record is missing (empty field or absent icon);
- the id never changes, so title tags still resolve;
- `updatedAt` moves to `max(local, at)` only when something was filled;
- nothing is ever overwritten, re-keyed or deleted by an import.

Within one batch/file, later drafts see records earlier drafts added, so duplicates inside a file
collapse too. Entries with no hero name are skipped and counted. `CharacterStore.save` runs the
same rules, so a researched character and a packed one cannot fork.

## Pack file (`.json`)

```json
{
  "format": "hardlytracking.characters",
  "version": 1,
  "exportedAt": 1798192256000,
  "characters": [
    {
      "heroName": "Spider-Man",
      "secretIdentity": "Peter Parker",
      "universe": "Earth-616",
      "publisher": "Marvel",
      "icon": { "mime": "image/png", "data": "<base64>" }
    }
  ]
}
```

- Records are sorted by id and fields emitted in fixed order; same records + `exportedAt` → same
  bytes.
- Icon bytes are embedded base64 so the file works offline and can later be shipped as a default
  pack unchanged.
- Refused by name (never half-read): empty/non-JSON file, a different `format` (a library backup
  `hardlytracking.sync` is called out as such), missing/zero `version`, a newer `version` than
  this build understands, or a missing `characters` list.
- A bad entry or icon inside a valid pack is not fatal: entries without a hero name are skipped,
  icons that are not a base64 `image/*` or exceed 512 KiB are dropped, with one note each.
- Title tags are not in the format. Tag-like keys (`tags`, `titles`, `titleTags`,
  `titleCharacters`, `characterTags`, `series`) in a file are ignored with a note and never reach
  `characterTags`; an export never emits any of them.
- Import summary: `{added, merged, unchanged, skipped, notes, total}`.

## AI research and portraits

`research.ts` is the question and the reading of the answer; `iconFetch.ts` is the portrait
download; `researchStore.ts` is the one call that does both and keeps the result;
`researchAi.ts` is the glue to the BYOK AI feature (`src/lib/ai/`).

- **The AI call is the user's own (BYOK).** `researchTitleCharacters(ask, request)` takes an
  `ask(prompt, options)` function — one text completion from the user's provider — and knows
  nothing about providers, keys or transports. `researchAi.ts` builds that `ask` from `askAi`
  (saved provider + model + key from Settings → AI; missing key or provider failure arrives as
  a redacted `AiError` sentence) and exposes `researchCharactersForTitle(request, store, {
  seriesId, provider, signal })`. The series page's **Research characters** button in the
  character strip calls it; nothing calls it on load or on a timer.
- **The answer is untrusted text.** It is parsed loosely (a code fence, a top-level array,
  `hero` for `heroName`, a single object) but validated through `cleanDraft`; entries without
  a name are dropped, non-http(s) icon links are dropped, duplicates are merged through
  `findCharacterMatch`/`mergeCharacter`, and the list is capped (`limit`, default 24, ceiling
  50). A bracketed civilian name in `hero` (`Spider-Man (Peter Parker)`) is split into hero +
  secret identity so one person does not fork. An unreadable answer gets one explicit repair
  prompt, then a `CharacterResearchError` — an explicit empty `characters` list is a valid
  answer, never an error. Each result is `{...draft, key, iconUrls}`.
- **Portraits** (`fetchCharacterIcon`) are tried in the order that costs least: direct through
  the app's transport, then the app's own `/api/img` route with the image host's own origin as
  Referer, then the next candidate URL (up to four; http(s) only, private/loopback hosts
  refused). A no-local-server runtime skips the proxy. Bytes are accepted only when their magic
  numbers say PNG/JPEG/GIF/WebP/AVIF/ICO and they are `<= MAX_ICON_BYTES` (512 KiB) — a declared
  `image/png` is not proof and an SVG is refused. The blob is retyped to its sniffed MIME.
  Nothing fetched is `null`, and the strip's initials tile is the no-image fallback.
- **Reuse** (`researchAndKeepCharacters`) saves each character into `CharacterStore` first,
  then downloads a portrait only when the matched record has no icon. A record with an icon is
  never downloaded again — whichever title or source the character appears in this time — and
  `mergeCharacter` keeps the local icon. When `seriesId` is given the title's character tags
  are replaced with the result's character ids. A failed portrait is not an error: the record is
  kept without one and the initials fallback stands in; a later run fills it once the record has
  no icon.
