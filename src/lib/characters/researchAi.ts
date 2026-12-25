/**
 * Character research through the user's own AI provider (BYOK).
 *
 * This is the glue between two halves that already exist: `src/lib/ai` (the saved key and the
 * one explicit call) and `research.ts`/`researchStore.ts` (the question, the reading of the
 * answer, the portrait download and the character database). One function builds the `ask`
 * the research core expects from `askAi`, so the provider, the model and the key stay in the
 * AI feature and never leak into the characters feature.
 *
 * Nothing runs on its own: the series page calls `researchCharactersForTitle` when the reader
 * presses Research characters. A provider failure is an `AiError` whose message is already
 * redacted; a missing key says where to add one.
 */
import { askAi } from "../ai/client";
import type { AiProviderId } from "../ai/providers";
import { CHARACTER_RESEARCH_SYSTEM, type CharacterAsk, type CharacterResearchRequest, type ResearchedCharacter } from "./research";
import { researchAndKeepCharacters, type ResearchSaveResult } from "./researchStore";
import type { IconFetchers } from "./iconFetch";
import type { CharacterStore } from "./store";

/** How many tokens one character list may take; a full list of twenty-four with portrait URLs. */
const RESEARCH_MAX_TOKENS = 2500;

/**
 * The character research `ask`, backed by the saved provider from Settings → AI.
 *
 * `provider` overrides the chosen provider when a caller passes one; otherwise Settings wins.
 * The system instructions travel as the system message on the wires that have one, and the
 * signal the research core passes (its one repair call reuses it) is forwarded to the provider.
 */
export function aiCharacterAsk(provider?: AiProviderId): CharacterAsk {
  return (prompt, options) =>
    askAi({
      system: options?.system ?? CHARACTER_RESEARCH_SYSTEM,
      prompt,
      maxTokens: RESEARCH_MAX_TOKENS,
      temperature: 0,
      ...(provider === undefined ? {} : { provider }),
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
}

export interface ResearchTitleOptions {
  /** The title whose tags are replaced with the researched cast. */
  seriesId?: string;
  provider?: AiProviderId;
  signal?: AbortSignal;
  /** Overridable portrait fetchers (tests inject their own; the product uses the defaults). */
  fetchers?: IconFetchers;
  now?: number;
}

/**
 * Research the characters of one title with the saved AI provider, keep them in the global
 * character database, download each missing portrait once and tag the title.
 *
 * The caller owns the `CharacterStore` (the profile's database) and the decision to run — the
 * series page does this on a button press.
 */
export async function researchCharactersForTitle(
  request: CharacterResearchRequest,
  store: CharacterStore,
  options: ResearchTitleOptions = {},
): Promise<ResearchSaveResult> {
  return researchAndKeepCharacters(aiCharacterAsk(options.provider), request, store, {
    ...(options.seriesId === undefined ? {} : { seriesId: options.seriesId }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.fetchers === undefined ? {} : { fetchers: options.fetchers }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

export type { ResearchedCharacter };
