/**
 * What the series page knows about one title's characters.
 *
 * The character database is the global `characters` store plus a title's local `characterTags`
 * row, read through `CharacterStore` (`src/lib/characters/store.ts`) — this file is the one reader
 * the series page calls, so the strip never has to know how records are keyed, merged or packed.
 * A title with no tag row has never been looked up; the strip says "yet" rather than "none".
 */
import { CharacterStore } from "./store";
import type { CharacterRecord } from "./model";
import type { LibraryStore } from "../db/store";
import type { CharacterEntry } from "./strip";

export interface SeriesCharacters {
  /** The title's characters, in tag order, as the strip draws them. */
  entries: CharacterEntry[];
  /** Why the database would not answer, when it did not. */
  error?: string;
}

/** One stored character in the strip's terms: displayed names plus its icon bytes. */
export function entryOf(record: CharacterRecord): CharacterEntry {
  return {
    key: record.id,
    hero: record.heroName,
    ...(record.secretIdentity === undefined || record.secretIdentity === "" ? {} : { identity: record.secretIdentity }),
    ...(record.universe === undefined || record.universe === "" ? {} : { earth: record.universe }),
    ...(record.publisher === undefined || record.publisher === "" ? {} : { publisher: record.publisher }),
    ...(record.icon === undefined ? {} : { icon: record.icon }),
  };
}

/**
 * Read one title's characters. A missing profile is simply nothing recorded yet; a database that
 * throws is an error worth saying out loud, so the strip shows it instead of an empty answer.
 *
 * `CharacterStore.titleCharacters` already drops ids whose character no longer exists, and the
 * order it answers in is the tag order the title was written with.
 */
export async function loadSeriesCharacters(
  store: Pick<LibraryStore, "database"> | undefined | null,
  seriesId: string,
): Promise<SeriesCharacters> {
  if (store === undefined || store === null) return { entries: [] };
  try {
    const characters = new CharacterStore(store.database);
    const ids = await characters.titleCharacters(seriesId);
    if (ids.length === 0) return { entries: [] };
    const records = await Promise.all(ids.map((id) => characters.get(id)));
    const entries: CharacterEntry[] = [];
    for (const record of records) {
      if (record !== undefined) entries.push(entryOf(record));
    }
    return { entries };
  } catch (problem) {
    return { entries: [], error: problem instanceof Error ? problem.message : String(problem) };
  }
}
