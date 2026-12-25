/**
 * The character strip's view model.
 *
 * A title's characters are shown as one compact, side-scrolling row: a small icon, who they are,
 * and where they come from. One pure function turns the stored records into those rows, so the
 * strip has no opinion about which card wrote a record or how the character database stores it.
 */

/** One character, as a record that names them. Every field is optional: a hero with no known secret
 * identity is a real character; a record with no hero and no identity is not a character at all. */
export interface CharacterEntry {
  /**
   * Stable identity across sources and titles: publisher / universe / hero / secret identity.
   * Derived from those fields when a record does not carry one.
   */
  key?: string;
  /** Hero name, shown small above the headline when a secret identity is known. "Spider-Man". */
  hero?: string;
  /** Secret identity: the headline. "Peter Parker". */
  identity?: string;
  /** Earth or multiverse the character belongs to. "Earth-616". */
  earth?: string;
  publisher?: string;
  /**
   * The icon: the character database's icon bytes, a remote URL (goes through the image cache, so a
   * character seen on another title draws from the cached copy), a `data:`/`blob:` URL, or a handle
   * the image cache can resolve.
   */
  icon?: string | Blob;
}

export interface CharacterCard {
  key: string;
  /** The hero name when it sits above a different headline; empty when the headline is already it. */
  eyebrow: string;
  /** The headline: the secret identity, or the hero's name when no identity is known. */
  name: string;
  /** "Earth-616 · Marvel" — either half may be absent. */
  where: string;
  /** What the tile draws when there is no picture (or it would not load). */
  initials: string;
  icon?: string | Blob;
}

export type StripState =
  | { kind: "ready"; cards: CharacterCard[] }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  /** A lookup has answered and this title has no characters. */
  | { kind: "none" }
  /** Nobody has looked this title up yet; there is nothing recorded. */
  | { kind: "empty" };

export interface StripInput {
  characters?: readonly CharacterEntry[] | null;
  loading?: boolean;
  error?: string | null;
  /** True once a lookup has answered for this title — that is what makes "none" an answer. */
  searched?: boolean;
}

const clean = (value: string | undefined | null): string => (value ?? "").replace(/\s+/g, " ").trim();

/** Case, spacing, punctuation and accents do not make a second character. */
export function identityToken(value: string | undefined): string {
  return clean(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * The identity a record is deduplicated by: publisher, universe, hero, secret identity.
 *
 * The same person can arrive from two sources with different spelling of one field, so an explicit
 * `key` on the record wins when there is one (the character database's own record id is one).
 */
export function entryKey(entry: CharacterEntry): string {
  const given = clean(entry.key);
  if (given !== "") return given;
  return [entry.publisher, entry.earth, entry.hero, entry.identity].map(identityToken).filter((part) => part !== "").join(":");
}

/** First letters of up to two words, for the no-image tile. */
export function initialsOf(name: string): string {
  const words = clean(name).split(" ").filter((word) => word !== "");
  if (words.length === 0) return "";
  const letters = words.slice(0, 2).map((word) => Array.from(word)[0] ?? "");
  return letters.join("").toLocaleUpperCase();
}

/** The icon only travels when it is something to draw: non-empty bytes, or a non-empty string. */
function iconOf(value: string | Blob | undefined | null): string | Blob | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return value.size > 0 ? value : undefined;
  const text = clean(value);
  return text === "" ? undefined : text;
}

/** Stored records → strip cards, without a number, an empty record, or a duplicate of one already here. */
export function toCards(entries: readonly CharacterEntry[] | null | undefined): CharacterCard[] {
  const cards: CharacterCard[] = [];
  const seen = new Set<string>();
  for (const entry of entries ?? []) {
    const hero = clean(entry.hero);
    const identity = clean(entry.identity);
    // A record that names nobody cannot sit on the strip: it has no headline to draw.
    if (hero === "" && identity === "") continue;
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    const name = identity !== "" ? identity : hero;
    const where = [clean(entry.earth), clean(entry.publisher)].filter((part) => part !== "").join(" · ");
    const icon = iconOf(entry.icon);
    cards.push({
      key,
      // The hero name is the eyebrow only when the headline says something else.
      eyebrow: identity !== "" ? hero : "",
      name,
      where,
      initials: initialsOf(name),
      ...(icon === undefined ? {} : { icon }),
    });
  }
  return cards;
}

/**
 * Which of the strip's states the page is in.
 *
 * Cards win: a title with characters shows them even while a refresh is in flight, so a reload
 * never blanks the row that is already there. Only when there is nothing to show does loading beat
 * "none" and "empty" — the difference the copy draws between a title nobody has looked at and a
 * lookup that came back with no one.
 */
export function stripState(input: StripInput): StripState {
  const cards = toCards(input.characters);
  if (cards.length > 0) return { kind: "ready", cards };
  if (input.loading === true) return { kind: "loading" };
  const message = clean(input.error);
  if (message !== "") return { kind: "error", message };
  return input.searched === true ? { kind: "none" } : { kind: "empty" };
}
