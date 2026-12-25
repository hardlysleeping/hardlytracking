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

`characterKey = character:<publisher>|<earth>|<hero>`, e.g. `character:marvel|616|spider man`
(missing parts are empty: `character:marvel||spider man`).

## Dedupe / merge rules

Two drafts name the same character when:

1. their hero keys fold equal **or** both carry a secret identity and those fold equal (aliases
   such as `Spider-Man` / `The Amazing Spider-Man` for one Peter Parker), **and**
2. publisher and earth keys are compatible — equal, or one side unknown. A known different
   publisher or earth never merges.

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
