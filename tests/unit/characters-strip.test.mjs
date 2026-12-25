import { test } from "node:test";
import assert from "node:assert/strict";
import { entryKey, initialsOf, stripState, toCards } from "../../src/lib/characters/strip.ts";
import { iconSource, reacquireIcon } from "../../src/lib/characters/icon.ts";
import { entryOf, loadSeriesCharacters } from "../../src/lib/characters/title.ts";
import { CharacterStore } from "../../src/lib/characters/store.ts";
import { memoryDatabase } from "../../src/lib/db/open.ts";

const peter = {
  hero: "Spider-Man",
  identity: "Peter Parker",
  earth: "Earth-616",
  publisher: "Marvel",
};

test("a record without an id is keyed by publisher, universe, hero and identity", () => {
  const a = entryKey({ publisher: "Marvel", earth: "Earth-616", hero: "Spider-Man", identity: "Peter Parker" });
  const b = entryKey({ publisher: "marvel", earth: "Earth 616", hero: "spider man", identity: "PETER  PARKER" });
  assert.equal(a, b);
  // A record that already carries a key trusts it: the character database's record id wins.
  assert.equal(entryKey({ key: "character:marvel|616|spider man", hero: "Spider-Man" }), "character:marvel|616|spider man");
  assert.notEqual(a, entryKey({ ...peter, identity: "Miles Morales" }));
});

test("a card is hero small, secret identity big, and where they come from under it", () => {
  const [card] = toCards([peter]);
  assert.equal(card.eyebrow, "Spider-Man");
  assert.equal(card.name, "Peter Parker");
  assert.equal(card.where, "Earth-616 · Marvel");
  assert.equal(card.initials, "PP");
});

test("where reads cleanly when one half or both are missing", () => {
  assert.equal(toCards([{ hero: "Venom", identity: "Eddie Brock", earth: "Earth-616" }])[0].where, "Earth-616");
  assert.equal(toCards([{ hero: "Venom", identity: "Eddie Brock", publisher: "Marvel" }])[0].where, "Marvel");
  assert.equal(toCards([{ hero: "Venom", identity: "Eddie Brock" }])[0].where, "");
});

test("a hero with no known secret identity is the headline, not printed twice", () => {
  const [card] = toCards([{ hero: "Carnage", publisher: "Marvel" }]);
  assert.equal(card.eyebrow, "");
  assert.equal(card.name, "Carnage");
  assert.equal(card.initials, "C");
});

test("a record that names nobody is dropped, and the same character listed twice shows once", () => {
  const cards = toCards([
    { publisher: "Marvel" },
    { hero: "  " },
    peter,
    { ...peter, publisher: "MARVEL", identity: "peter parker" },
    { hero: "Mary Jane", identity: "Mary Jane Watson" },
  ]);
  assert.deepEqual(cards.map((c) => c.name), ["Peter Parker", "Mary Jane Watson"]);
});

test("the icon travels only when it has something in it — bytes or a non-empty string", () => {
  const bytes = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  const withBytes = toCards([{ ...peter, key: "a", icon: bytes }])[0];
  const withUrl = toCards([{ ...peter, key: "b", icon: "https://example.test/peter.png" }])[0];
  const empty = new Blob([], { type: "image/png" });
  assert.equal(withBytes.icon, bytes);
  assert.equal(withUrl.icon, "https://example.test/peter.png");
  for (const icon of ["   ", "", undefined, empty]) {
    assert.equal("icon" in toCards([{ ...peter, key: "c", icon }])[0], false);
  }
});

test("initials are up to two letters and never empty for a named character", () => {
  assert.equal(initialsOf("Peter Parker"), "PP");
  assert.equal(initialsOf("  mary jane  watson "), "MJ");
  assert.equal(initialsOf("Venom"), "V");
  assert.equal(initialsOf(""), "");
});

test("states: a title nobody looked up is empty, a lookup with nobody in it is none", () => {
  assert.equal(stripState({ loading: true }).kind, "loading");
  assert.equal(stripState({}).kind, "empty");
  assert.equal(stripState({ searched: true }).kind, "none");
  assert.equal(stripState({ error: "the store would not open" }).kind, "error");
  assert.equal(stripState({ error: "   " }).kind, "empty");
  assert.equal(stripState({ loading: true, searched: true }).kind, "loading");
});

test("states: a recorded row is shown even while a refresh is in flight or one fails", () => {
  const ready = stripState({ characters: [peter], loading: true, error: "boom" });
  assert.equal(ready.kind, "ready");
  assert.equal(ready.cards.length, 1);
  // A record list that holds only unusable rows is no row at all.
  assert.equal(stripState({ characters: [{ publisher: "Marvel" }], searched: true }).kind, "none");
});

test("a stored character becomes a strip entry with its icon bytes kept", () => {
  const icon = new Blob([new Uint8Array([9])], { type: "image/png" });
  const entry = entryOf({
    id: "character:marvel|616|spider man",
    heroName: "Spider-Man",
    secretIdentity: "Peter Parker",
    universe: "Earth-616",
    publisher: "Marvel",
    icon,
    updatedAt: 1,
  });
  assert.deepEqual(entry, {
    key: "character:marvel|616|spider man",
    hero: "Spider-Man",
    identity: "Peter Parker",
    earth: "Earth-616",
    publisher: "Marvel",
    icon,
  });
  // A record with no optional fields carries none of them, not empty strings.
  assert.deepEqual(entryOf({ id: "character:||venom", heroName: "Venom", updatedAt: 1 }), {
    key: "character:||venom",
    hero: "Venom",
  });
});

test("the series page reads a title's characters through the character database, in tag order", async () => {
  const db = memoryDatabase();
  const characters = new CharacterStore(db);
  const spider = await characters.save({ ...peter, heroName: peter.hero, secretIdentity: peter.identity, universe: peter.earth });
  const venom = await characters.save({ heroName: "Venom", publisher: "Marvel" });
  await characters.setTitleCharacters("src:1", [venom.record.id, spider.record.id]);
  const store = { database: db };

  const found = await loadSeriesCharacters(store, "src:1");
  assert.deepEqual(found.entries.map((e) => e.hero), ["Venom", "Spider-Man"]);
  assert.equal(found.entries[1].identity, "Peter Parker");
  assert.equal(found.entries[1].earth, "Earth-616");
  assert.equal(found.entries[1].key, spider.record.id);
  assert.equal(found.error, undefined);

  // The cards those entries make keep the hero small and the identity big.
  const cards = toCards(found.entries);
  assert.equal(cards[1].eyebrow, "Spider-Man");
  assert.equal(cards[1].name, "Peter Parker");
  assert.equal(cards[0].name, "Venom");

  // A title nobody tagged has nothing recorded — not an error.
  assert.deepEqual(await loadSeriesCharacters(store, "src:2"), { entries: [] });
  assert.deepEqual(await loadSeriesCharacters(undefined, "src:1"), { entries: [] });
});

test("an icon already a picture is used as is, a URL goes through the image cache, a handle is resolved or dropped", async () => {
  assert.equal(await iconSource("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
  assert.equal(await iconSource("blob:https://app.test/1"), "blob:https://app.test/1");
  assert.equal(await iconSource("https://example.test/hero.png"), "https://example.test/hero.png");
  // Not a picture the cache can turn into one: the tile falls back to initials.
  assert.equal(await iconSource("character:spider-man"), undefined);
  assert.equal(await iconSource("  "), undefined);
  assert.equal(await iconSource(undefined), undefined);
  assert.equal(await reacquireIcon("character:spider-man"), undefined);
});
