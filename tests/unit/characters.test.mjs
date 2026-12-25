/**
 * The global character database and its portable pack.
 *
 * Rules under test:
 * - the identity key folds spelling differences (hyphens, accents, publisher/earth spellings),
 * - an import merges by that identity and the secret-identity alias, fills only what is missing,
 *   keeps the local icon and display spelling, and never deletes,
 * - a pack carries icon bytes inline, is deterministic, refuses newer/foreign files by name, and
 *   never carries or reads title tags,
 * - the same store works over the in-memory door and the SQLite desktop engine (icon `Blob` round
 *   trip through base64 included).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { memoryDatabase, keyPathOf, STORES } from "../../src/lib/db/open.ts";
import {
  CHARACTERS_FORMAT,
  CHARACTERS_VERSION,
  MAX_ICON_BYTES,
  characterKey,
  cleanDraft,
  findCharacterMatch,
  foldText,
  mergeCharacter,
  mergeCharacters,
  namesSameCharacter,
  newCharacterRecord,
  publisherKey,
  universeKey,
} from "../../src/lib/characters/model.ts";
import { CharacterPackError, parseCharacterPack, serializeCharacterPack } from "../../src/lib/characters/pack.ts";
import { CharacterStore } from "../../src/lib/characters/store.ts";

const { SqliteDatabase } = await import("../../src/lib/db/sqlite.ts");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7]);

function icon(bytes = PNG, type = "image/png") {
  return new Blob([bytes], { type });
}

async function bytesOf(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

function draft(overrides = {}) {
  return {
    heroName: "Spider-Man",
    secretIdentity: "Peter Parker",
    universe: "Earth-616",
    publisher: "Marvel",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------------------------
// identity: folding and keys
// ---------------------------------------------------------------------------------------------

test("spelling differences fold to one comparison form", () => {
  assert.equal(foldText("Spider-Man"), "spider man");
  assert.equal(foldText("Spider  Man"), foldText("Spider-Man"));
  assert.equal(foldText("Renée"), "renee");
  assert.equal(foldText("M'Baku"), "mbaku");
  assert.equal(foldText("A & B"), "a and b");
  assert.equal(foldText("X-23!"), "x 23");
  // a non-Latin name is still a name, not folded to nothing
  assert.equal(foldText("ナルト"), "ナルト");
});

test("publisher and earth spellings from real sources fold to one key", () => {
  assert.equal(publisherKey("Marvel"), "marvel");
  assert.equal(publisherKey("Marvel Comics"), "marvel");
  assert.equal(publisherKey("DC Comics"), "dc");
  assert.equal(publisherKey("D.C. Comics"), "dc");
  assert.equal(publisherKey(undefined), "");
  assert.equal(universeKey("Earth-616"), "616");
  assert.equal(universeKey("earth 616"), "616");
  assert.equal(universeKey("616"), "616");
  assert.equal(universeKey("Earth-616 (Main)"), "616");
  assert.equal(universeKey("Earth-1610"), "1610");
  assert.equal(universeKey("Ultimate Universe"), "ultimate universe");
  assert.equal(universeKey("Earth Prime"), "prime");
  assert.notEqual(universeKey("Earth-616"), universeKey("Earth-1610"));
});

test("the identity key is publisher, earth, hero and secret identity — and needs a hero", () => {
  const key = characterKey({ heroName: "Spider-Man", publisher: "Marvel Comics", universe: "Earth-616" });
  assert.equal(key, "character:marvel|616|spider man|");
  assert.equal(key, characterKey({ heroName: "Spider Man", publisher: "Marvel", universe: "616" }));
  assert.equal(
    characterKey({ heroName: "Spider-Man", publisher: "Marvel", universe: "Earth-616", secretIdentity: "Peter Parker" }),
    "character:marvel|616|spider man|peter parker",
  );
  assert.notEqual(key, characterKey({ heroName: "Spider-Man", publisher: "Marvel", universe: "Earth-1610" }));
  assert.notEqual(key, characterKey({ heroName: "Spider-Man", publisher: "DC", universe: "Earth-616" }));
  assert.equal(characterKey({ heroName: "Spider-Man" }), "character:||spider man|");
  // Two people who share a codename on one Earth are two characters, not one.
  assert.notEqual(
    characterKey({ heroName: "Spider-Man", publisher: "Marvel", universe: "Earth-616", secretIdentity: "Peter Parker" }),
    characterKey({ heroName: "Spider-Man", publisher: "Marvel", universe: "Earth-616", secretIdentity: "Miles Morales" }),
  );
  assert.throws(() => characterKey({ heroName: "   " }), /hero name/);
});

test("a clean draft trims text, omits empty fields and refuses a non-icon icon", () => {
  const clean = cleanDraft({
    heroName: "  Spider-Man  ",
    secretIdentity: "  Peter   Parker ",
    universe: "",
    publisher: " Marvel ",
    icon: icon(),
  });
  assert.deepEqual({ ...clean }, {
    heroName: "Spider-Man",
    secretIdentity: "Peter Parker",
    publisher: "Marvel",
    icon: clean.icon,
  });
  assert.equal(clean.icon.type, "image/png");
  assert.equal(cleanDraft({ heroName: "   " }), null);
  assert.equal(cleanDraft({ secretIdentity: "Peter Parker" }), null);
  // an icon that is not an image, or is over the cap, is dropped rather than rejected
  assert.equal("icon" in cleanDraft({ heroName: "X", icon: icon(PNG, "text/html") }), false);
  const huge = icon(new Uint8Array(MAX_ICON_BYTES + 1));
  assert.equal("icon" in cleanDraft({ heroName: "X", icon: huge }), false);
  const exact = icon(new Uint8Array(MAX_ICON_BYTES));
  assert.equal("icon" in cleanDraft({ heroName: "X", icon: exact }), true);
});

// ---------------------------------------------------------------------------------------------
// matching and merging
// ---------------------------------------------------------------------------------------------

test("same character: hero folds equal, or secret identity folds equal, and publisher/earth agree", () => {
  const existing = draft();
  assert.equal(namesSameCharacter(existing, draft({ heroName: "spider  man" })), true);
  // an unknown publisher/earth is compatible with anything
  assert.equal(namesSameCharacter(existing, draft({ publisher: undefined, universe: undefined })), true);
  // a different known publisher or earth is a different character
  assert.equal(namesSameCharacter(existing, draft({ publisher: "DC" })), false);
  assert.equal(namesSameCharacter(existing, draft({ universe: "Earth-1610" })), false);
  // same person, different hero spelling, same publisher and earth
  assert.equal(
    namesSameCharacter(existing, draft({ heroName: "The Amazing Spider-Man", secretIdentity: "peter parker" })),
    true,
  );
  // same secret identity but different publisher does not merge
  assert.equal(
    namesSameCharacter(existing, draft({ heroName: "Other Hero", publisher: "DC", secretIdentity: "Peter Parker" })),
    false,
  );
  assert.equal(namesSameCharacter(existing, draft({ heroName: "Batman", secretIdentity: "Bruce Wayne" })), false);
  // Two known, different civilian names are never one person, even with the same codename.
  assert.equal(
    namesSameCharacter(existing, draft({ heroName: "Spider-Man", secretIdentity: "Miles Morales" })),
    false,
  );
});

test("an exact identity key outranks a wildcard match, and a tie resolves deterministically", () => {
  const earth616 = { ...newCharacterRecord(draft(), 100) };
  const earth1610 = { ...newCharacterRecord(draft({ universe: "Earth-1610" }), 200) };
  const records = [earth616, earth1610];
  // exact key
  assert.equal(findCharacterMatch(records, draft()).id, earth616.id);
  // unknown earth matches the more recently updated one (deterministic tie-break)
  const wildcard = draft({ universe: undefined });
  assert.equal(findCharacterMatch(records, wildcard).id, earth1610.id);
  // no match when publisher conflicts
  assert.equal(findCharacterMatch(records, draft({ publisher: "DC" })), undefined);
});

test("merge keeps every local field and icon; incoming only fills what is missing", () => {
  const local = { ...newCharacterRecord(draft({ secretIdentity: undefined, universe: undefined }), 100), icon: icon() };
  const incoming = draft({ heroName: "Spider Man", secretIdentity: "Peter Parker", icon: icon(new Uint8Array([9, 9, 9])) });
  const merged = mergeCharacter(local, incoming, 500);
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.filled, ["secretIdentity", "universe"]);
  assert.equal(merged.record.id, local.id);
  assert.equal(merged.record.heroName, "Spider-Man", "local display spelling stays");
  assert.equal(merged.record.secretIdentity, "Peter Parker");
  assert.equal(merged.record.universe, "Earth-616");
  assert.equal(merged.record.icon, local.icon, "the local icon is not replaced");
  assert.equal(merged.record.updatedAt, 500);

  // nothing missing: unchanged, timestamp untouched
  const again = mergeCharacter(merged.record, draft({ icon: icon(new Uint8Array([7])) }), 900);
  assert.equal(again.changed, false);
  assert.equal(again.record.updatedAt, 500);
  assert.equal(again.record.icon, local.icon);

  // an absent local icon is filled from the incoming draft
  const iconless = { ...newCharacterRecord(draft(), 100) };
  const withIcon = mergeCharacter(iconless, draft({ icon: icon() }), 300);
  assert.deepEqual(withIcon.filled, ["icon"]);
  assert.equal(withIcon.record.icon.type, "image/png");
});

test("batch merge: duplicates inside one file collapse, missing hero is skipped, nothing deleted", () => {
  const existing = [{ ...newCharacterRecord(draft(), 100) }];
  const batch = [
    draft({ heroName: "Spider-Man" }),
    draft({ heroName: "Spider Man", universe: "616" }),
    draft({ heroName: "Batman", secretIdentity: "Bruce Wayne", publisher: "DC", universe: "Earth-0" }),
    draft({ heroName: "batman", secretIdentity: "bruce wayne", publisher: "DC Comics", universe: "0" }),
    { heroName: "   " },
    null,
  ];
  const report = mergeCharacters(existing, batch, 500);
  assert.equal(report.added, 1, "only Batman is new");
  assert.equal(report.merged, 0);
  assert.equal(report.unchanged, 3, "two Spider-Men and the second Batman");
  assert.equal(report.skipped, 2);
  assert.equal(report.addedRecords[0].heroName, "Batman");
});

// ---------------------------------------------------------------------------------------------
// the portable pack
// ---------------------------------------------------------------------------------------------

test("pack bytes are deterministic and carry icons inline, with no title tags", async () => {
  const recordA = { ...newCharacterRecord(draft(), 10), icon: icon() };
  const recordB = { ...newCharacterRecord(draft({ heroName: "Batman", secretIdentity: "Bruce Wayne", publisher: "DC", universe: "Earth-0" }), 20) };
  const text = await serializeCharacterPack([recordB, recordA], 1234);
  const file = JSON.parse(text);
  assert.equal(file.format, CHARACTERS_FORMAT);
  assert.equal(file.version, CHARACTERS_VERSION);
  assert.equal(file.exportedAt, 1234);
  assert.deepEqual(file.characters.map((c) => c.heroName), ["Batman", "Spider-Man"], "sorted by id, not input order");
  const packedSpidey = file.characters.find((c) => c.heroName === "Spider-Man");
  assert.equal(packedSpidey.icon.mime, "image/png");
  assert.equal(packedSpidey.icon.data, Buffer.from(PNG).toString("base64"));
  assert.equal("icon" in file.characters.find((c) => c.heroName === "Batman"), false);
  assert.equal("tags" in file, false);
  assert.equal("titleCharacters" in file, false);
  assert.equal("tags" in file.characters[0], false);
  // same records and exportedAt → identical text
  assert.equal(await serializeCharacterPack([recordA, recordB], 1234), text);
});

test("a pack round-trips records and icon bytes", async () => {
  const record = { ...newCharacterRecord(draft(), 10), icon: icon() };
  const text = await serializeCharacterPack([record], 1234);
  const parsed = parseCharacterPack(text);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.records.length, 1);
  const back = parsed.records[0];
  assert.equal(back.heroName, "Spider-Man");
  assert.equal(back.secretIdentity, "Peter Parker");
  assert.equal(back.universe, "Earth-616");
  assert.equal(back.publisher, "Marvel");
  assert.equal(back.icon.type, "image/png");
  assert.deepEqual(await bytesOf(back.icon), PNG);
  assert.deepEqual(parsed.notes, []);
  assert.equal(parsed.titleTagsIgnored, false);
  // bytes input (a downloaded file) reads the same as text
  assert.equal(parseCharacterPack(new TextEncoder().encode(text)).records.length, 1);
});

test("a pack from another format or a newer version is refused by name", () => {
  assert.throws(() => parseCharacterPack(""), CharacterPackError);
  assert.throws(() => parseCharacterPack("not json"), /not JSON/);
  assert.throws(() => parseCharacterPack("[]"), /not a character pack/);
  assert.throws(
    () => parseCharacterPack(JSON.stringify({ format: "hardlytracking.sync", version: 3 })),
    /library backup, not a character pack/,
  );
  assert.throws(
    () => parseCharacterPack(JSON.stringify({ format: "something.else", version: 1, characters: [] })),
    /not a HardlyTracking character pack/,
  );
  assert.throws(
    () => parseCharacterPack(JSON.stringify({ format: CHARACTERS_FORMAT, version: 2, characters: [] })),
    /version 2.*refusing rather than dropping fields/,
  );
  assert.throws(() => parseCharacterPack(JSON.stringify({ format: CHARACTERS_FORMAT, version: 0, characters: [] })), /version/);
  assert.throws(
    () => parseCharacterPack(JSON.stringify({ format: CHARACTERS_FORMAT, version: 1 })),
    /no characters list/,
  );
});

test("bad entries and icons are skipped with notes, never fatal", () => {
  const pack = {
    format: CHARACTERS_FORMAT,
    version: 1,
    characters: [
      { heroName: "Spider-Man", publisher: "Marvel", universe: "Earth-616", icon: { mime: "image/png", data: "not base64!!" } },
      { heroName: "Batman", publisher: "DC", icon: { mime: "text/plain", data: Buffer.from(PNG).toString("base64") } },
      { heroName: "Wolverine", publisher: "Marvel", icon: { mime: "image/png", data: Buffer.alloc(MAX_ICON_BYTES + 10).toString("base64") } },
      { secretIdentity: "no hero name" },
      "not an object",
    ],
  };
  const parsed = parseCharacterPack(JSON.stringify(pack));
  assert.equal(parsed.records.length, 3);
  assert.equal(parsed.skipped, 2);
  assert.equal("icon" in parsed.records[0], false);
  assert.equal("icon" in parsed.records[1], false);
  assert.equal("icon" in parsed.records[2], false);
  const notes = parsed.notes.join(" | ");
  assert.match(notes, /2 entries had no hero name/);
  assert.match(notes, /3 icons were dropped/);
});

test("title tags in a pack are ignored, not imported", () => {
  const pack = {
    format: CHARACTERS_FORMAT,
    version: 1,
    characters: [{ heroName: "Spider-Man", publisher: "Marvel", universe: "Earth-616", tags: ["Amazing Spider-Man"] }],
    titleCharacters: [{ seriesId: "mihon:1", characters: ["character:marvel|616|spider man"] }],
    tags: ["Marvel"],
  };
  const parsed = parseCharacterPack(JSON.stringify(pack));
  assert.equal(parsed.titleTagsIgnored, true);
  assert.equal(parsed.records.length, 1);
  assert.match(parsed.notes.join(" | "), /title tags in this file were ignored/);
  assert.equal("tags" in parsed.records[0], false);
});

// ---------------------------------------------------------------------------------------------
// the store, over both engines
// ---------------------------------------------------------------------------------------------

test("the two character stores are declared with their key paths", async () => {
  assert.equal(STORES.includes("characters"), true);
  assert.equal(STORES.includes("characterTags"), true);
  assert.equal(keyPathOf("characters"), "id");
  assert.equal(keyPathOf("characterTags"), "seriesId");
  // the stores' rows need their key: the in-memory double refuses a keyless row, as the engine does
  const db = memoryDatabase();
  await assert.rejects(db.put("characters", { heroName: "Spider-Man" }), /no id/);
  await assert.rejects(db.put("characterTags", { characters: [] }), /no seriesId/);
});

test("save creates by identity, then merges through another source's spelling", async () => {
  const store = new CharacterStore(memoryDatabase());
  const first = await store.save(draft({ secretIdentity: undefined, universe: undefined, icon: icon() }), 100);
  assert.equal(first.created, true);
  assert.equal(first.record.id, "character:marvel||spider man|");
  assert.equal(first.record.updatedAt, 100);

  // the same hero from another source: different earth spelling, filled fields, its own icon
  const second = await store.save(draft({ universe: "616", icon: icon(new Uint8Array([1, 1])) }), 200);
  assert.equal(second.created, false);
  assert.equal(second.changed, true);
  assert.equal(second.record.id, first.record.id, "id is assigned once and never changes");
  assert.equal(second.record.heroName, "Spider-Man");
  assert.equal(second.record.secretIdentity, "Peter Parker");
  assert.equal(second.record.universe, "616");
  assert.equal(second.record.icon, first.record.icon, "the local icon stays");

  const third = await store.save(draft(), 300);
  assert.equal(third.created, false);
  assert.equal(third.changed, false);
  assert.equal((await store.list()).length, 1);

  await store.save(draft({ heroName: "Batman", secretIdentity: "Bruce Wayne", publisher: "DC", universe: "Earth-0" }), 150);
  assert.deepEqual((await store.list()).map((r) => r.heroName), ["Batman", "Spider-Man"]);
  await assert.rejects(() => store.save({ heroName: "  " }), /hero name/);
});

test("import into an empty store adds everything; a second import changes nothing", async () => {
  const source = new CharacterStore(memoryDatabase());
  await source.save(draft({ icon: icon() }), 10);
  await source.save(draft({ heroName: "Batman", secretIdentity: "Bruce Wayne", publisher: "DC", universe: "Earth-0" }), 20);
  const exported = await source.exportPack(1234);

  const target = new CharacterStore(memoryDatabase());
  const first = await target.importPack(exported, 500);
  assert.deepEqual({ added: first.added, merged: first.merged, unchanged: first.unchanged, skipped: first.skipped }, {
    added: 2,
    merged: 0,
    unchanged: 0,
    skipped: 0,
  });
  const records = await target.list();
  assert.equal(records.length, 2);
  const spidey = records.find((r) => r.heroName === "Spider-Man");
  assert.equal(spidey.icon.type, "image/png");
  assert.deepEqual(await bytesOf(spidey.icon), PNG);
  assert.equal(spidey.updatedAt, 500);

  const second = await target.importPack(exported, 900);
  assert.equal(second.added, 0);
  assert.equal(second.merged, 0);
  assert.equal(second.unchanged, 2);
  assert.equal((await target.list()).length, 2);
});

test("import fills gaps on a local record but never overwrites or deletes", async () => {
  const store = new CharacterStore(memoryDatabase());
  const local = await store.save(draft({ secretIdentity: undefined, universe: undefined, icon: icon() }), 100);
  await store.save(draft({ heroName: "Batman", secretIdentity: "Bruce Wayne", publisher: "DC", universe: "Earth-0" }), 100);

  const pack = {
    format: CHARACTERS_FORMAT,
    version: 1,
    characters: [
      {
        heroName: "Spider Man",
        secretIdentity: "Peter Parker",
        universe: "Earth-616",
        publisher: "Marvel",
        icon: { mime: "image/jpeg", data: Buffer.from([5, 5, 5]).toString("base64") },
      },
      { heroName: "Wolverine", publisher: "Marvel", universe: "Earth-616" },
    ],
  };
  const summary = await store.importPack(JSON.stringify(pack), 700);
  assert.equal(summary.added, 1);
  assert.equal(summary.merged, 1);
  assert.equal(summary.unchanged, 0);
  assert.equal((await store.list()).length, 3, "Batman was not in the pack and survives");

  const spidey = await store.get(local.record.id);
  assert.equal(spidey.secretIdentity, "Peter Parker");
  assert.equal(spidey.universe, "Earth-616");
  assert.equal(spidey.icon, local.record.icon, "the locally stored icon was not replaced");
  assert.equal(spidey.updatedAt, 700);
});

test("title character tags: local only, deduped, filtered to real characters, never in a pack", async () => {
  const store = new CharacterStore(memoryDatabase());
  const spidey = (await store.save(draft(), 10)).record;
  const batman = (await store.save(draft({ heroName: "Batman", secretIdentity: "Bruce Wayne", publisher: "DC", universe: "Earth-0" }), 10)).record;

  const kept = await store.setTitleCharacters("mihon:1", [batman.id, spidey.id, batman.id, "character:marvel|616|nobody"], 50);
  assert.deepEqual(kept, [batman.id, spidey.id]);
  assert.deepEqual(await store.titleCharacters("mihon:1"), [batman.id, spidey.id]);
  // the other source's row for the same title is its own row
  assert.deepEqual(await store.titleCharacters("komga:1:2"), []);

  // the export carries characters only — no series id, no tag row
  const pack = await store.exportPack(100);
  assert.equal(pack.includes("mihon:1"), false);
  assert.equal(pack.includes("characterTags"), false);
  assert.equal(pack.includes("titleCharacters"), false);

  // an import cannot touch a title's tags
  await store.importPack(pack, 200);
  assert.deepEqual(await store.titleCharacters("mihon:1"), [batman.id, spidey.id]);

  // a file that carries title tags imports its characters and ignores the tags
  const tagged = JSON.stringify({
    format: CHARACTERS_FORMAT,
    version: 1,
    titleCharacters: [{ seriesId: "mihon:2", characters: [spidey.id, batman.id] }],
    characters: [{ heroName: "Wolverine", publisher: "Marvel", universe: "Earth-616", tags: ["X-Men"] }],
  });
  const summary = await store.importPack(tagged, 300);
  assert.equal(summary.added, 1);
  assert.match(summary.notes.join(" | "), /title tags in this file were ignored/);
  assert.deepEqual(await store.titleCharacters("mihon:2"), []);
  assert.deepEqual(await store.titleCharacters("mihon:1"), [batman.id, spidey.id]);
  assert.equal((await store.list()).length, 3);

  // removing a character takes its id out of the tags; the title row survives until it is empty
  await store.remove(batman.id);
  assert.deepEqual(await store.titleCharacters("mihon:1"), [spidey.id]);
  await store.remove(spidey.id);
  assert.deepEqual(await store.titleCharacters("mihon:1"), []);
  assert.equal(await store.get("characterTags", "mihon:1"), undefined);

  await store.setTitleCharacters("mihon:1", ["character:marvel|616|nobody"]);
  await store.removeTitleCharacters("mihon:2");
  assert.equal(await store.get("characterTags", "mihon:2"), undefined);
  assert.deepEqual(await store.setTitleCharacters("mihon:1", []), []);
});

/** `$n` → `?` connector for node:sqlite, the same transport as `db-sqlite.test.mjs`. */
function connector(directory) {
  return async (name) => {
    const db = new DatabaseSync(join(directory, name));
    const order = (query) => [...query.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]) - 1);
    const bind = (query, values = []) => db.prepare(query.replace(/\$\d+/g, "?")).all(...order(query).map((at) => values[at]));
    const run = (query, values = []) => db.prepare(query.replace(/\$\d+/g, "?")).run(...order(query).map((at) => values[at]));
    return {
      async execute(query, values = []) {
        run(query, values);
      },
      async select(query, values = []) {
        return bind(query, values);
      },
      async close() {
        db.close();
        return true;
      },
    };
  };
}

test("the desktop SQLite engine keeps a character's icon bytes through the store", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ht-characters-"));
  try {
    const db = await SqliteDatabase.open("library.db", connector(directory));
    const store = new CharacterStore(db);
    const saved = await store.save(draft({ icon: icon() }), 100);
    const stored = await store.get(saved.record.id);
    assert.equal(stored.heroName, "Spider-Man");
    assert.equal(stored.icon instanceof Blob, true);
    assert.equal(stored.icon.type, "image/png");
    assert.deepEqual(await bytesOf(stored.icon), PNG);

    // and travels out in a pack from the same row
    const parsed = parseCharacterPack(await store.exportPack(1234));
    assert.equal(parsed.records.length, 1);
    assert.deepEqual(await bytesOf(parsed.records[0].icon), PNG);

    await store.setTitleCharacters("mihon:7", [saved.record.id], 100);
    assert.deepEqual(await store.titleCharacters("mihon:7"), [saved.record.id]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
