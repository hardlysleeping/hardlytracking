/**
 * The global character database and its portable pack.
 *
 * - `model.ts` — records, normalisation, identity key, dedupe/merge rules (pure).
 * - `pack.ts` — the portable exchange file: read, validate, write (pure).
 * - `store.ts` — `CharacterStore` over the shared `Database` (`characters` + `characterTags` stores).
 */

export * from "./model";
export * from "./pack";
export * from "./store";
