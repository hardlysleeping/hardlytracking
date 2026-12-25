/**
 * The database door for characters: the global `characters` store and each title's local
 * `characterTags` row.
 *
 * Separate from `LibraryStore` and from the sync document on purpose. A character record is global
 * (the same hero across every source and title); a title's character tags are keyed by series id,
 * which is namespaced per source, so those tags are local and never leave in a pack. Adding the
 * two stores to `open.ts` does not put them in backup or sync — those build their documents from
 * `LibraryStore`'s own explicit lists.
 *
 * The rules themselves (normalise, match, merge) live in `model.ts`; the file format in `pack.ts`.
 * This class only persists what those decide.
 */

import type { Database } from "../db/open";
import {
  cleanDraft,
  cleanText,
  findCharacterMatch,
  mergeCharacter,
  mergeCharacters,
  newCharacterRecord,
  type CharacterRecord,
  type DraftInput,
  type TitleCharacters,
} from "./model";
import { parseCharacterPack, serializeCharacterPack } from "./pack";

export interface CharacterSaveResult {
  record: CharacterRecord;
  /** True when this save created the record rather than merging into one. */
  created: boolean;
  /** True when an existing record gained a field or an icon. */
  changed: boolean;
}

export interface CharacterImportSummary {
  /** Characters this import brought in. */
  added: number;
  /** Existing characters that gained a field or an icon. */
  merged: number;
  /** Characters already known completely — nothing to do. */
  unchanged: number;
  /** Entries that were not a character (no hero name). */
  skipped: number;
  /** Sentences from reading the file: ignored title tags, dropped icons, skipped entries. */
  notes: string[];
  /** Records the pack listed (valid entries only). */
  total: number;
}

export class CharacterStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  /** Every character, by display name. */
  async list(): Promise<CharacterRecord[]> {
    const rows = await this.db.all<CharacterRecord>("characters");
    return rows.sort(
      (a, b) => a.heroName.localeCompare(b.heroName, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id),
    );
  }

  get(id: string): Promise<CharacterRecord | undefined> {
    return this.db.get<CharacterRecord>("characters", id);
  }

  /**
   * Store one character, merging into the record it matches (`findCharacterMatch`) — the same
   * dedupe/merge rules an import uses, so a researched character and a packed one cannot fork.
   * A draft with no hero name is refused; an icon over the cap or of a non-image type is dropped.
   */
  async save(input: DraftInput, at: number = Date.now()): Promise<CharacterSaveResult> {
    const draft = cleanDraft(input);
    if (draft === null) throw new Error("a character needs a hero name");
    const existing = await this.db.all<CharacterRecord>("characters");
    const match = findCharacterMatch(existing, draft);
    if (match === undefined) {
      const record = newCharacterRecord(draft, at);
      await this.write(record);
      return { record, created: true, changed: true };
    }
    const merged = mergeCharacter(match, draft, at);
    if (!merged.changed) return { record: match, created: false, changed: false };
    await this.write(merged.record);
    return { record: merged.record, created: false, changed: true };
  }

  /** Remove one character. Title tags that named it lose the id; the titles stay. */
  async remove(id: string): Promise<void> {
    await this.db.remove("characters", id);
    const tags = await this.db.all<TitleCharacters>("characterTags");
    for (const row of tags) {
      if (!row.characters.includes(id)) continue;
      const remaining = row.characters.filter((characterId) => characterId !== id);
      if (remaining.length === 0) await this.db.remove("characterTags", row.seriesId);
      else await this.db.put("characterTags", { ...row, characters: remaining });
    }
  }

  /** Every character written out as a portable pack (UTF-8 JSON text), icons embedded. */
  async exportPack(at: number = Date.now()): Promise<string> {
    const records = await this.db.all<CharacterRecord>("characters");
    return serializeCharacterPack(records, at);
  }

  /**
   * Read a pack and merge it into the database: add what is new, fill what is missing on a known
   * character, never overwrite a local field or a local icon, never delete. Title tags are not
   * part of the format and are left untouched.
   */
  async importPack(input: string | Uint8Array, at: number = Date.now()): Promise<CharacterImportSummary> {
    const parsed = parseCharacterPack(input);
    const existing = await this.db.all<CharacterRecord>("characters");
    const report = mergeCharacters(existing, parsed.records, at);
    for (const record of [...report.addedRecords, ...report.updatedRecords]) await this.write(record);
    return {
      added: report.added,
      merged: report.merged,
      unchanged: report.unchanged,
      skipped: parsed.skipped,
      notes: parsed.notes,
      total: parsed.records.length,
    };
  }

  /**
   * The characters tagged on one title, in display order.
   *
   * Ids whose character no longer exists are filtered out rather than returned dangling.
   */
  async titleCharacters(seriesId: string): Promise<string[]> {
    const row = await this.db.get<TitleCharacters>("characterTags", seriesId);
    if (row === undefined) return [];
    const known = new Set((await this.db.all<CharacterRecord>("characters")).map((record) => record.id));
    return row.characters.filter((id) => known.has(id));
  }

  /**
   * Replace a title's character tags. Ids are deduped in order; unknown character ids are dropped
   * so a tag always names a character that exists. An empty list removes the row.
   */
  async setTitleCharacters(seriesId: string, ids: string[], at: number = Date.now()): Promise<string[]> {
    const known = new Set((await this.db.all<CharacterRecord>("characters")).map((record) => record.id));
    const characters = [...new Set(ids.filter((id) => typeof id === "string"))].filter((id) => known.has(id));
    if (characters.length === 0) {
      await this.db.remove("characterTags", seriesId);
      return [];
    }
    const row: TitleCharacters = { seriesId, characters, updatedAt: at };
    await this.db.put("characterTags", { ...row });
    return characters;
  }

  /** Drop a title's character tags (the title itself is untouched). */
  removeTitleCharacters(seriesId: string): Promise<void> {
    return this.db.remove("characterTags", seriesId);
  }

  private write(record: CharacterRecord): Promise<void> {
    if (cleanText(record.heroName) === "") {
      return Promise.reject(new Error("a character needs a hero name"));
    }
    return this.db.put("characters", { ...record });
  }
}
