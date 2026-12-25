/**
 * The portable character pack: one JSON file that carries every character record, icon bytes
 * included, so it works offline and can be bundled later as a default pack.
 *
 * ```
 * {
 *   "format": "hardlytracking.characters",
 *   "version": 1,
 *   "exportedAt": 1798192256000,
 *   "characters": [
 *     {
 *       "heroName": "Spider-Man",
 *       "secretIdentity": "Peter Parker",
 *       "universe": "Earth-616",
 *       "publisher": "Marvel",
 *       "icon": { "mime": "image/png", "data": "<base64 bytes>" }
 *     }
 *   ]
 * }
 * ```
 *
 * Rules, in the same spirit as the sync document:
 *
 * 1. **Deterministic bytes.** Records are sorted by id and fields are emitted in a fixed order, so
 *    the same store with the same `exportedAt` serialises to the same text.
 * 2. **Refuse, never downgrade.** A missing/foreign `format` or a newer `version` is an error with a
 *    readable sentence; a file is never half-read.
 * 3. **Icons travel inside the file**, base64-encoded with their mime type, capped at
 *    `MAX_ICON_BYTES`; a bad or oversized icon is dropped with a note while its record survives.
 * 4. **Title tags are not part of this format.** Which characters appear in which title is local
 *    (keyed by series, and a series id varies by source), so the pack neither writes those rows nor
 *    reads them — a file carrying such keys imports its characters and ignores the tags.
 */

import {
  CHARACTERS_FORMAT,
  CHARACTERS_VERSION,
  MAX_ICON_BYTES,
  cleanDraft,
  cleanText,
  type CharacterDraft,
  type CharacterRecord,
} from "./model";

export class CharacterPackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CharacterPackError";
  }
}

export interface PackIcon {
  mime: string;
  data: string;
}

export interface PackCharacter {
  heroName: string;
  secretIdentity?: string;
  universe?: string;
  publisher?: string;
  icon?: PackIcon;
}

export interface CharacterPackFile {
  format: string;
  version: number;
  exportedAt: number;
  characters: PackCharacter[];
}

export interface ParsedCharacterPack {
  version: number;
  /** Cleaned records in file order; duplicates within the file are left for the merge rules. */
  records: CharacterDraft[];
  /** Entries that could not be a character (no hero name). */
  skipped: number;
  /** Short sentences for the import screen: what was ignored or dropped. */
  notes: string[];
  /** True when the file carried title-tag keys, which are never imported. */
  titleTagsIgnored: boolean;
}

const ICON_MIME = /^image\/[a-z0-9.+-]+$/i;
/** Top-level and per-character keys that mean title tags — deliberately ignored on read. */
const TAG_KEYS = ["tags", "titleTags", "titles", "titleCharacters", "characterTags", "series"] as const;

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  // `String.fromCharCode(...bytes)` blows the argument limit on a page-sized image.
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function decodeBase64(data: string): Uint8Array | null {
  if (data.length === 0 || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function iconIsExportable(icon: Blob | undefined): icon is Blob {
  return icon !== undefined && icon.size > 0 && icon.size <= MAX_ICON_BYTES && ICON_MIME.test(icon.type);
}

/** Write records as the pack's JSON text. Deterministic for the same records and `at`. */
export async function serializeCharacterPack(records: CharacterRecord[], at: number): Promise<string> {
  const sorted = [...records].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const characters: PackCharacter[] = [];
  for (const record of sorted) {
    const heroName = cleanText(record.heroName);
    if (heroName === "") continue;
    const out: PackCharacter = { heroName };
    const secretIdentity = cleanText(record.secretIdentity);
    if (secretIdentity !== "") out.secretIdentity = secretIdentity;
    const universe = cleanText(record.universe);
    if (universe !== "") out.universe = universe;
    const publisher = cleanText(record.publisher);
    if (publisher !== "") out.publisher = publisher;
    if (iconIsExportable(record.icon)) {
      const bytes = new Uint8Array(await record.icon.arrayBuffer());
      out.icon = { mime: record.icon.type, data: encodeBase64(bytes) };
    }
    characters.push(out);
  }
  const file: CharacterPackFile = {
    format: CHARACTERS_FORMAT,
    version: CHARACTERS_VERSION,
    exportedAt: at,
    characters,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

function readIcon(raw: unknown, dropped: { count: number }): Blob | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    dropped.count += 1;
    return undefined;
  }
  const icon = raw as Record<string, unknown>;
  const mime = typeof icon.mime === "string" ? icon.mime.trim().toLowerCase() : "";
  const data = typeof icon.data === "string" ? icon.data.replace(/\s+/g, "") : "";
  if (!ICON_MIME.test(mime) || data === "") {
    dropped.count += 1;
    return undefined;
  }
  // Check the cap before decoding so an absurd payload is refused without allocating it.
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const estimated = Math.floor((data.length * 3) / 4) - padding;
  if (estimated > MAX_ICON_BYTES) {
    dropped.count += 1;
    return undefined;
  }
  const bytes = decodeBase64(data);
  if (bytes === null || bytes.length === 0 || bytes.length > MAX_ICON_BYTES) {
    dropped.count += 1;
    return undefined;
  }
  return new Blob([bytes as BlobPart], { type: mime });
}

function carriesTagKeys(value: Record<string, unknown>): boolean {
  return TAG_KEYS.some((key) => key in value);
}

/**
 * Read a pack file into cleaned drafts.
 *
 * Throws `CharacterPackError` for a file this app cannot read: not JSON, a different `format`
 * (including a HardlyTracking library backup, named as such), a missing/invalid `version`, or a
 * newer version than this build understands. Bad entries and icons inside an otherwise valid file
 * are skipped/dropped and counted in the result, never fatal.
 */
export function parseCharacterPack(input: string | Uint8Array): ParsedCharacterPack {
  const text = (typeof input === "string" ? input : new TextDecoder().decode(input))
    .replace(/^\uFEFF/, "")
    .trim();
  if (text === "") throw new CharacterPackError("that file is empty");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new CharacterPackError("this is not a character pack: the file is not JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new CharacterPackError("this is not a character pack");
  }
  const file = raw as Record<string, unknown>;
  if (file.format !== CHARACTERS_FORMAT) {
    if (file.format === "hardlytracking.sync") {
      throw new CharacterPackError("this is a HardlyTracking library backup, not a character pack");
    }
    throw new CharacterPackError(
      `this is not a HardlyTracking character pack (format ${JSON.stringify(file.format ?? null)})`,
    );
  }
  const version = file.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new CharacterPackError("the character pack has no valid version");
  }
  if (version > CHARACTERS_VERSION) {
    throw new CharacterPackError(
      `character pack is version ${version}; this build understands ${CHARACTERS_VERSION} — refusing rather than dropping fields it cannot keep`,
    );
  }
  if (!Array.isArray(file.characters)) {
    throw new CharacterPackError("the character pack has no characters list");
  }

  const records: CharacterDraft[] = [];
  const notes: string[] = [];
  const droppedIcons = { count: 0 };
  let skipped = 0;
  let titleTagsIgnored = carriesTagKeys(file);

  for (const entry of file.characters) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      skipped += 1;
      continue;
    }
    const value = entry as Record<string, unknown>;
    if (carriesTagKeys(value)) titleTagsIgnored = true;
    const draft = cleanDraft({
      heroName: value.heroName,
      secretIdentity: value.secretIdentity,
      universe: value.universe,
      publisher: value.publisher,
      icon: readIcon(value.icon, droppedIcons),
    });
    if (draft === null) {
      skipped += 1;
      continue;
    }
    records.push(draft);
  }

  if (skipped > 0) notes.push(`${skipped} entries had no hero name and were skipped`);
  if (droppedIcons.count > 0) {
    notes.push(
      `${droppedIcons.count} icons were dropped — not a base64 image, or larger than ${MAX_ICON_BYTES / 1024} KiB`,
    );
  }
  if (titleTagsIgnored) {
    notes.push("title tags in this file were ignored — a character pack carries no title tags");
  }
  return { version, records, skipped, notes, titleTagsIgnored };
}
