/**
 * One door: bytes in, a `RepoIndex` out.
 *
 * `detectRepoIndex` decides the ecosystem from the shape; this dispatches to that ecosystem's
 * parser. All four are read: Mihon, Aidoku, Suwatte (catalogVersion 2) and Paperback. A legacy
 * Suwatte runner list is refused by name — it carries no artifact path, so parsing it would mean
 * guessing where the bundle lives. `detectRepoIndex` still answers `"suwatte"` for that shape so
 * the UI can say why, instead of calling it "not a repository".
 */

import { detectRepoIndex } from "./index";
import type { RepoIndex, RepoKind } from "./index";
import { parseAidokuRepo } from "./aidoku";
import { parseMihonRepo } from "./mihon";
import { parsePaperbackRepo } from "./paperback";
import { parseSuwatteRepo } from "./suwatte";
import { parsePortableRepo } from "../extensions/portable";

export class RepoFormatError extends Error {
  readonly kind: RepoKind | null;
  constructor(message: string, kind: RepoKind | null) {
    super(message);
    this.name = "RepoFormatError";
    this.kind = kind;
  }
}

export function parseRepoIndex(kind: RepoKind, raw: unknown, base: string): RepoIndex {
  switch (kind) {
    case "mihon":
      return parseMihonRepo(raw, base);
    case "aidoku":
      return parseAidokuRepo(raw, base);
    case "paperback":
      return parsePaperbackRepo(raw, base);
    case "portable":
      return parsePortableRepo(raw, base);
    case "suwatte":
      // Wrapped so a legacy runner list reaches the UI as a named `suwatte` refusal rather than a
      // bare Error: the panel tells the person which ecosystem said no and why.
      try {
        return parseSuwatteRepo(raw, base);
      } catch (error) {
        throw new RepoFormatError(error instanceof Error ? error.message : String(error), "suwatte");
      }
  }
}

/** Detect and parse in one step. Throws `RepoFormatError` naming what it saw. */
export function readRepoIndex(raw: unknown, base: string): RepoIndex {
  const kind = detectRepoIndex(raw);
  if (kind === null) {
    throw new RepoFormatError("this is not a repository index any of the four ecosystems publish", null);
  }
  // A string that detected is a JSON document; the parsers work on the parsed shape.
  const value = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  return parseRepoIndex(kind, value, base);
}
