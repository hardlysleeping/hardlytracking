/**
 * Title tags from the AI — kept local and per source.
 *
 * Two pure helpers (the prompt and the parser) plus no I/O: `client.ts` owns the call. Tags stay
 * where the reader's library keeps them, beside a title in this app's own database — they are not
 * part of the character pack export and they do not travel between sources, because the same
 * title at two sources rarely agrees on a tag vocabulary.
 */

/** Most tags one answer may contribute. A model that lists forty gets its first twelve kept. */
export const MAX_TAGS = 12;

/** Longest tag kept, in characters. */
export const MAX_TAG_LENGTH = 40;

/**
 * The question asked for a title's tags.
 *
 * The existing vocabulary goes in the prompt so a second title reuses the same words as the first
 * instead of introducing "space-opera" beside "space opera".
 */
export function tagPrompt(title: string, existing: readonly string[] = []): string {
  const name = title.trim().slice(0, 300) || "an untitled series";
  const known = existing.map((tag) => tag.trim()).filter((tag) => tag !== "").slice(0, 60);
  const reuse =
    known.length === 0
      ? ""
      : `\nTags already used in this library — prefer these when they fit, and reuse their exact spelling: ${known.join(", ")}.`;
  return [
    `Suggest genre and theme tags for a comic series in a personal library, titled "${name}".`,
    "Rules:",
    "- Each tag is a short lowercase phrase of one or two words (for example: superhero, space opera, horror, found family).",
    "- Suggest at most 8 tags.",
    "- Reply with a JSON array of strings and nothing else.",
  ].join("\n") + reuse;
}

/**
 * The tag list out of whatever the model wrote.
 *
 * Accepts a bare array, an array inside a code fence or a sentence, or a comma/newline list when a
 * provider ignored the JSON instruction. Everything is trimmed, lowercased, deduped and cut to
 * `MAX_TAGS`; an unreadable answer is an empty list, never a guess.
 */
export function parseTags(text: string): string[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  const cleaned = text.replace(/```[^\n]*\n?/g, "").trim();

  let candidates: string[] = [];
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try {
      const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
      if (Array.isArray(parsed)) {
        candidates = parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      candidates = [];
    }
  }

  if (candidates.length === 0) {
    // A numbered or bulleted list is the other shape a model falls into.
    candidates = cleaned.split(/[,;\n]+/);
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    const tag = normaliseTag(raw);
    if (tag === "" || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function normaliseTag(raw: string): string {
  const tag = raw
    .replace(/^\s*(?:[-*•]|\d+[.)])\s*/u, "")
    .replace(/^[\s"'`#[]+/, "")
    .replace(/[\s"'`*\],]+$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .slice(0, MAX_TAG_LENGTH);
  // Punctuation alone is not a tag: a model that answered "???" contributed nothing.
  return /[\p{L}\p{N}]/u.test(tag) ? tag : "";
}
