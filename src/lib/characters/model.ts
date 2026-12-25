/**
 * The global character database: one record per character, not per title.
 *
 * A character belongs to no source, no title and no library row: the same hero is the same hero
 * whether a title came from MangaDex, a Komga server or an AI research pass. That is why this
 * record set is **not** part of the library backup or the sync document — which characters appear
 * in a title is a tag on that title (also keyed per series, so it varies by source), and title
 * tags never travel in the character pack. See `model.ts` rules below, `pack.ts` for the exchange
 * format, `store.ts` for the database door.
 *
 * This file is pure: no database, no network. The store only persists what these rules decide, so
 * the dedupe/merge rules can be proven on their own.
 */

/** The `format` field of a portable character pack. Distinct from `hardlytracking.sync`. */
export const CHARACTERS_FORMAT = "hardlytracking.characters";

/**
 * Pack version. Bump only when the exchange shape grows; a newer file is refused by name, never
 * half-read, for the same reason as the sync document.
 */
export const CHARACTERS_VERSION = 1;

/** Largest icon a record may carry. Bigger bytes are dropped rather than bloating every pack. */
export const MAX_ICON_BYTES = 512 * 1024;

/** Every icon this app stores is an image; another type is not an icon. */
const ICON_MIME = /^image\/[a-z0-9.+-]+$/i;

/** A character as it is written in: display strings plus the downloaded icon, nothing else. */
export interface CharacterDraft {
  /** Display hero name. Required; a draft without one is not a character. */
  heroName: string;
  /** Civilian name, e.g. "Peter Parker". */
  secretIdentity?: string;
  /** The earth/multiverse, e.g. "Earth-616". */
  universe?: string;
  /** The publisher, e.g. "Marvel". */
  publisher?: string;
  /**
   * Icon bytes. A `Blob` so both engines round-trip it: IndexedDB stores it as-is, SQLite encodes
   * it to base64 and rebuilds it as a `Blob`.
   */
  icon?: Blob;
}

/** A stored character. `id` is assigned once from the identity key and never changes. */
export interface CharacterRecord extends CharacterDraft {
  id: string;
  /** Last time any field or the icon changed (ms). */
  updatedAt: number;
}

/**
 * A title's local character tags: which characters appear in one series.
 *
 * Local only. The series id carries the provider namespace, so the same title on two sources has
 * two rows — that is why these rows stay out of the character pack and out of library sync. The
 * series page reads them through `title.ts`.
 */
export interface TitleCharacters {
  seriesId: string;
  /** Character ids, in display order. */
  characters: string[];
  updatedAt: number;
}

/**
 * Fold text for comparison: accents dropped, case folded, an ampersand read as "and", apostrophes
 * removed, everything else that is not a letter or digit turned into a space.
 *
 * "Spider-Man", "Spider Man" and "spider  man!" fold to one form; "Renée" and "Renee" too.
 * Non-Latin letters are kept — a Japanese hero name is still a name, not an empty string.
 */
export function foldText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Publisher spellings that name the same publisher.
 *
 * Kept deliberately small: only forms a source or an AI pass plausibly writes. Anything not here
 * is compared on its folded text alone, so unknown publishers never collide by accident.
 */
const PUBLISHER_ALIASES: Record<string, string> = {
  "marvel comics": "marvel",
  "marvel entertainment": "marvel",
  "marvel publishing": "marvel",
  "dc": "dc",
  "d c": "dc",
  "dc comics": "dc",
  "d c comics": "dc",
  "dc entertainment": "dc",
  "d c entertainment": "dc",
  "image comics": "image",
  "dark horse comics": "dark horse",
  "boom studios": "boom",
  "boom studio": "boom",
  "idw publishing": "idw",
  "dynamite entertainment": "dynamite",
  "vertigo comics": "vertigo",
};

/** The comparison form of a publisher: folded, with the few alias spellings folded to one name. */
export function publisherKey(value: string | undefined): string {
  const folded = foldText(value ?? "");
  return PUBLISHER_ALIASES[folded] ?? folded;
}

/**
 * The comparison form of an earth/multiverse.
 *
 * A parenthetical qualifier is dropped ("Earth-616 (Prime)" is Earth-616), and the word "earth"
 * before a designation is not part of the designation: "Earth-616", "earth 616", "616" and
 * "Earth-616 (Main)" all key as "616". A named universe ("Ultimate Universe", "Earth Prime")
 * keeps its folded words.
 */
export function universeKey(value: string | undefined): string {
  const withoutQualifier = (value ?? "").replace(/\([^)]*\)/g, " ");
  return foldText(withoutQualifier).replace(/^earth\s+/, "");
}

/** The comparison form of a hero name or a secret identity. */
export function secretKey(value: string | undefined): string {
  return foldText(value ?? "");
}

/**
 * The identity key of a character — the store's primary key for a newly seen character.
 *
 * `character:<publisher>|<universe>|<hero>|<secret identity>`, every part folded, missing parts
 * left empty (`character:marvel|616|spider man|` when the civilian name is unknown). All four
 * fields the character is known by are in the key, so two people who share a codename on the
 * same Earth — Peter Parker and Miles Morales are both "Spider-Man" on Earth-616 — are two
 * characters rather than one, and the same character reached through another source or title
 * keys the same way.
 */
export function characterKey(input: Pick<CharacterDraft, "heroName" | "publisher" | "universe" | "secretIdentity">): string {
  const hero = foldText(input.heroName);
  if (hero === "") throw new Error("a character needs a hero name");
  return `character:${publisherKey(input.publisher)}|${universeKey(input.universe)}|${hero}|${secretKey(input.secretIdentity)}`;
}

/** Trim a display field and collapse runs of whitespace; a non-string is empty. */
export function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function iconIsValid(icon: unknown): icon is Blob {
  return (
    icon instanceof Blob &&
    icon.size > 0 &&
    icon.size <= MAX_ICON_BYTES &&
    ICON_MIME.test(icon.type)
  );
}

/**
 * A cleaned draft, or null when there is no hero name.
 *
 * Empty optional fields are omitted rather than stored as `""`, so "missing" is one representation
 * everywhere. An icon of the wrong type or over the size cap is dropped, never an error: the record
 * is still worth keeping.
 */
export function cleanDraft(input: UnknownDraft): CharacterDraft | null {
  const heroName = cleanText(input.heroName);
  if (heroName === "") return null;
  const draft: CharacterDraft = { heroName };
  const secretIdentity = cleanText(input.secretIdentity);
  if (secretIdentity !== "") draft.secretIdentity = secretIdentity;
  const universe = cleanText(input.universe);
  if (universe !== "") draft.universe = universe;
  const publisher = cleanText(input.publisher);
  if (publisher !== "") draft.publisher = publisher;
  if (iconIsValid(input.icon)) draft.icon = input.icon;
  return draft;
}

export interface UnknownDraft {
  heroName?: unknown;
  secretIdentity?: unknown;
  universe?: unknown;
  publisher?: unknown;
  icon?: unknown;
}

/** What `cleanDraft` will accept: the same fields with loose types. */
export type DraftInput = Record<string, unknown> | CharacterDraft;

/** A character with no identity yet, ready to be merged into an existing record or stored. */
export function newCharacterRecord(draft: CharacterDraft, at: number): CharacterRecord {
  return { id: characterKey(draft), ...draft, updatedAt: at };
}

/** Two strings agree for identity when they are equal, or either side is unknown. */
function compatibleField(a: string, b: string): boolean {
  return a === "" || b === "" || a === b;
}

/**
 * Does `incoming` name the same character as `existing`?
 *
 * The rule has two doors, both gated on publisher and universe being compatible (equal, or one
 * side unknown — an unknown publisher never merges into a different known publisher):
 *
 * 1. the hero names fold equal, or
 * 2. both carry a secret identity and those fold equal — two hero spellings or aliases of one
 *    person ("Spider-Man" / "The Amazing Spider-Man" both Peter Parker) are one character.
 *
 * Two known, different civilian names are never one person, even when the codename is shared:
 * Peter Parker and Miles Morales are both "Spider-Man" on Earth-616. The same goes for a hero
 * name that disagrees when no secret identity agrees: two different codenames are not one
 * character through an unknown field alone.
 */
export function namesSameCharacter(existing: CharacterDraft, incoming: CharacterDraft): boolean {
  const heroExisting = foldText(existing.heroName);
  const heroIncoming = foldText(incoming.heroName);
  const secretExisting = secretKey(existing.secretIdentity);
  const secretIncoming = secretKey(incoming.secretIdentity);
  if (secretExisting !== "" && secretIncoming !== "" && secretExisting !== secretIncoming) return false;
  const byHero = heroExisting !== "" && heroExisting === heroIncoming;
  const bySecret = secretExisting !== "" && secretExisting === secretIncoming;
  if (!byHero && !bySecret) return false;
  return (
    compatibleField(publisherKey(existing.publisher), publisherKey(incoming.publisher)) &&
    compatibleField(universeKey(existing.universe), universeKey(incoming.universe))
  );
}

/** How specific a match is — used to pick one record when an unknown-field draft could fit several. */
function matchScore(existing: CharacterDraft, incoming: CharacterDraft): number {
  let score = 0;
  if (foldText(existing.heroName) === foldText(incoming.heroName)) score += 2;
  const secretExisting = secretKey(existing.secretIdentity);
  if (secretExisting !== "" && secretExisting === secretKey(incoming.secretIdentity)) score += 2;
  const publisherExisting = publisherKey(existing.publisher);
  if (publisherExisting !== "" && publisherExisting === publisherKey(incoming.publisher)) score += 1;
  const universeExisting = universeKey(existing.universe);
  if (universeExisting !== "" && universeExisting === universeKey(incoming.universe)) score += 1;
  return score;
}

/**
 * The one record an incoming draft merges into, if any.
 *
 * 1. An exact identity-key hit wins outright (the same id is the same record).
 * 2. Otherwise every `namesSameCharacter` candidate is scored by how many fields agree as real
 *    values, and the most specific wins; a tie goes to the most recently updated, then to the
 *    lexicographically smallest id. A draft with unknown publisher/universe that could describe
 *    two records therefore lands on one of them deterministically instead of creating a third.
 */
export function findCharacterMatch(
  records: CharacterRecord[],
  incoming: CharacterDraft,
): CharacterRecord | undefined {
  const key = characterKey(incoming);
  const exact = records.find((record) => record.id === key);
  if (exact !== undefined) return exact;
  let best: CharacterRecord | undefined;
  let bestScore = -1;
  for (const record of records) {
    if (!namesSameCharacter(record, incoming)) continue;
    const score = matchScore(record, incoming);
    if (best === undefined || score > bestScore) {
      best = record;
      bestScore = score;
    } else if (score === bestScore) {
      if (record.updatedAt > best.updatedAt || (record.updatedAt === best.updatedAt && record.id < best.id)) {
        best = record;
      }
    }
  }
  return best;
}

export interface MergeResult {
  record: CharacterRecord;
  /** True when at least one field was filled. */
  changed: boolean;
  /** The field names that were filled from the incoming draft. */
  filled: string[];
}

/**
 * Merge an incoming draft into a local record.
 *
 * The local record is the authority on everything it already knows: a non-empty local field is
 * never overwritten by the incoming value, including the icon (a locally fetched image is not
 * replaced because an older pack carries another). The incoming draft only fills what the local
 * record is missing: an empty secret identity/universe/publisher, or an absent icon. The id never
 * changes, so a title tag pointing at the record keeps resolving. `updatedAt` moves forward only
 * when something actually changed.
 */
export function mergeCharacter(local: CharacterRecord, incoming: CharacterDraft, at: number): MergeResult {
  const record: CharacterRecord = { ...local };
  const filled: string[] = [];
  if (cleanText(local.secretIdentity) === "" && cleanText(incoming.secretIdentity) !== "") {
    record.secretIdentity = cleanText(incoming.secretIdentity);
    filled.push("secretIdentity");
  }
  if (cleanText(local.universe) === "" && cleanText(incoming.universe) !== "") {
    record.universe = cleanText(incoming.universe);
    filled.push("universe");
  }
  if (cleanText(local.publisher) === "" && cleanText(incoming.publisher) !== "") {
    record.publisher = cleanText(incoming.publisher);
    filled.push("publisher");
  }
  if (local.icon === undefined && incoming.icon !== undefined) {
    record.icon = incoming.icon;
    filled.push("icon");
  }
  const changed = filled.length > 0;
  if (changed) record.updatedAt = Math.max(local.updatedAt, at);
  return { record, changed, filled };
}

export interface MergeReport {
  added: number;
  merged: number;
  unchanged: number;
  skipped: number;
  /** Rows that did not exist before. */
  addedRecords: CharacterRecord[];
  /** Existing rows that were changed by the merge. */
  updatedRecords: CharacterRecord[];
}

/**
 * Apply incoming drafts to a set of existing records — the whole dedupe/merge rule, pure.
 *
 * Each draft is cleaned first; a draft with no hero name is counted as skipped and creates
 * nothing. A draft that finds a match (`findCharacterMatch`) merges into it via `mergeCharacter`
 * and counts as `merged` when a field was filled, otherwise `unchanged`. A draft with no match
 * becomes a new record keyed by `characterKey` and counts as `added`. Later drafts in the same
 * batch see the records earlier ones added, so duplicates inside one file collapse too.
 *
 * Nothing is ever deleted: an import adds and fills, it cannot remove a local character.
 */
export function mergeCharacters(
  existing: CharacterRecord[],
  incoming: (DraftInput | null | undefined)[],
  at: number,
): MergeReport {
  const working = existing.slice();
  const addedRecords: CharacterRecord[] = [];
  const updatedRecords: CharacterRecord[] = [];
  let skipped = 0;
  for (const raw of incoming) {
    const draft = raw === null || raw === undefined ? null : cleanDraft(raw);
    if (draft === null) {
      skipped += 1;
      continue;
    }
    const match = findCharacterMatch(working, draft);
    if (match === undefined) {
      const record = newCharacterRecord(draft, at);
      working.push(record);
      addedRecords.push(record);
      continue;
    }
    const merged = mergeCharacter(match, draft, at);
    if (!merged.changed) continue;
    const index = working.findIndex((record) => record.id === match.id);
    working[index] = merged.record;
    updatedRecords.push(merged.record);
  }
  return {
    added: addedRecords.length,
    merged: updatedRecords.length,
    unchanged: incoming.length - skipped - addedRecords.length - updatedRecords.length,
    skipped,
    addedRecords,
    updatedRecords,
  };
}
