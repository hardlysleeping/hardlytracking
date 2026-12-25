/**
 * Research a title's characters and keep what came back: records in the global character
 * database, one portrait per character downloaded once, and (when the caller has one) the
 * title's character tags.
 *
 * The order matters. Every character is saved first, then its portrait is downloaded and
 * saved onto that record — so a run that is interrupted still leaves the names, and the next
 * run reuses the names and only fills the missing portraits. A character that already has an
 * icon in the database is never downloaded again, whichever title or source it was found
 * through this time: the identity key in `model.ts` finds the same record, and
 * `mergeCharacter` keeps the local icon. Saving does not happen unless the user asked for
 * the research to run; nothing here fires on navigation or on a timer.
 */
import { cleanDraft, findCharacterMatch, type CharacterDraft, type CharacterRecord } from "./model";
import { fetchCharacterIcon, type FetchedIcon, type IconFetchers } from "./iconFetch";
import { researchTitleCharacters, type CharacterAsk, type CharacterResearchRequest, type ResearchedCharacter } from "./research";
import type { CharacterStore } from "./store";

/** What happened to one researched character in a run. */
export interface StoredCharacter {
  /** The research entry: draft fields, identity key and the candidate portrait URLs. */
  character: ResearchedCharacter;
  /** The record in the database after the run (the same record across titles for one identity). */
  record: CharacterRecord;
  /** True when the record already carried a portrait, so nothing was requested. */
  reusedIcon: boolean;
  /** True when this run downloaded the portrait and attached it to the record. */
  downloadedIcon: boolean;
  /** The portrait that came down this run, when there was one. */
  icon: FetchedIcon | null;
}

/** The result of one research-and-keep run. */
export interface ResearchSaveResult {
  characters: StoredCharacter[];
  /** The title's tags after the run, or `null` when no title was given. */
  tagged: string[] | null;
  /** Characters whose icon was already stored (no download this run). */
  reused: number;
  /** Portraits downloaded and stored this run. */
  downloaded: number;
  /** Characters still without a portrait (the no-image fallback stands in for them). */
  missingIcons: number;
}

export interface ResearchSaveOptions {
  /** When given, the title's character tags are replaced with the researched cast. */
  seriesId?: string;
  signal?: AbortSignal;
  /** Overridable portrait fetchers (tests inject their own; the product uses the defaults). */
  fetchers?: IconFetchers;
  now?: number;
}

function draftOf(character: ResearchedCharacter): CharacterDraft {
  const draft = cleanDraft({
    heroName: character.heroName,
    secretIdentity: character.secretIdentity,
    universe: character.universe,
    publisher: character.publisher,
  });
  return draft ?? { heroName: character.heroName };
}

/**
 * Ask the user's own AI about one title, keep its characters in the global database, download
 * each missing portrait once, and reuse a stored portrait for any character that already has
 * one.
 *
 * Exceptions from the AI call and an unreadable answer (after its one repair) propagate; a
 * failed portrait is not an error — the record is kept without one and the caller shows the
 * initials fallback.
 */
export async function researchAndKeepCharacters(
  ask: CharacterAsk,
  request: CharacterResearchRequest,
  store: CharacterStore,
  options: ResearchSaveOptions = {},
): Promise<ResearchSaveResult> {
  const at = options.now ?? Date.now();
  const researched = await researchTitleCharacters(ask, request, options.signal === undefined ? {} : { signal: options.signal });

  const existing = await store.list();
  const characters: StoredCharacter[] = [];
  let reused = 0;
  let downloaded = 0;

  for (const character of researched) {
    if (options.signal?.aborted === true) break;
    const draft = draftOf(character);
    const match = findCharacterMatch(existing, draft);
    const reusedIcon = match?.icon !== undefined;
    let icon: FetchedIcon | null = null;

    if (reusedIcon) {
      reused += 1;
    } else {
      icon = await fetchCharacterIcon(character.iconUrls, options.fetchers, options.signal);
      if (icon !== null) downloaded += 1;
    }

    const incoming: CharacterDraft = icon === null ? draft : { ...draft, icon: icon.blob };
    const saved = await store.save(incoming, at);
    const record = saved.record;

    // Keep the in-memory list current so a later entry in the same answer matches this record
    // instead of creating a second one.
    if (match === undefined) existing.push(record);
    else {
      const index = existing.findIndex((item) => item.id === match.id);
      if (index >= 0) existing[index] = record;
    }

    characters.push({ character, record, reusedIcon, downloadedIcon: icon !== null, icon });
  }

  let tagged: string[] | null = null;
  if (typeof options.seriesId === "string" && options.seriesId !== "") {
    tagged = await store.setTitleCharacters(options.seriesId, characters.map((item) => item.record.id), at);
  }

  return {
    characters,
    tagged,
    reused,
    downloaded,
    missingIcons: characters.filter((item) => item.record.icon === undefined).length,
  };
}
