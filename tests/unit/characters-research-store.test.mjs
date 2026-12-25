/**
 * Research-and-keep: records written once, one portrait per character downloaded once, reused
 * whenever the same character appears again, and the no-image case kept honest.
 *
 * Rules under test:
 * - characters are saved first and their portraits attached after; one portrait download per
 *   character ever, reused across another title and another source by the identity key,
 * - a character whose portrait could not be downloaded is kept without one (the initials
 *   fallback stands in) and a later run fills it,
 * - two people who share a codename are two records, not one,
 * - the title's tags are replaced with the researched cast only when a seriesId is given,
 * - a provider failure or unreadable answer writes nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { memoryDatabase } from "../../src/lib/db/open.ts";
import { CharacterStore } from "../../src/lib/characters/store.ts";
import { CharacterResearchError } from "../../src/lib/characters/research.ts";
import { researchAndKeepCharacters } from "../../src/lib/characters/researchStore.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PNG2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2, 2, 2, 2]);

const CAST = JSON.stringify({
  characters: [
    {
      hero: "Spider-Man",
      secretIdentity: "Peter Parker",
      publisher: "Marvel",
      universe: "Earth-616",
      imageUrls: ["https://example.org/spider.png"],
    },
    { hero: "Mary Jane Watson", publisher: "Marvel", universe: "Earth-616", imageUrls: [] },
  ],
});

const TITLE = { title: "The Amazing Spider-Man", kind: "comic" };

function asking(answer) {
  return async () => answer;
}

function serving(map) {
  return async (url) => {
    const bytes = map[url];
    if (bytes === undefined) return new Response("missing", { status: 404 });
    return new Response(new Blob([bytes], { type: "image/png" }), { status: 200 });
  };
}

test("one run stores the cast, tags the title, downloads each portrait once and reports the no-icon characters", async () => {
  const store = new CharacterStore(memoryDatabase());
  const asked = [];
  const ask = async (prompt, options) => {
    asked.push({ prompt, options });
    return CAST;
  };
  const result = await researchAndKeepCharacters(ask, TITLE, store, {
    seriesId: "mihon:1",
    now: 100,
    fetchers: { direct: serving({ "https://example.org/spider.png": PNG }), proxy: async () => null },
  });

  assert.equal(asked.length, 1);
  assert.equal(result.characters.length, 2);
  assert.equal(result.downloaded, 1);
  assert.equal(result.reused, 0);
  assert.equal(result.missingIcons, 1);

  const [spider, mj] = result.characters;
  assert.equal(spider.character.key, "character:marvel|616|spider man|peter parker");
  assert.equal(spider.record.id, spider.character.key);
  assert.equal(spider.record.heroName, "Spider-Man");
  assert.equal(spider.record.secretIdentity, "Peter Parker");
  assert.equal(spider.record.icon.type, "image/png");
  assert.deepEqual(new Uint8Array(await spider.record.icon.arrayBuffer()), PNG);
  assert.equal(spider.downloadedIcon, true);
  assert.equal(spider.reusedIcon, false);
  assert.equal(spider.icon.type, "png");

  assert.equal(mj.record.id, "character:marvel|616|mary jane watson|");
  assert.equal(mj.record.icon, undefined);
  assert.equal(mj.downloadedIcon, false);
  assert.equal(mj.icon, null);

  // The database, not the screen: records persisted and the title carries the cast in research order.
  assert.deepEqual((await store.list()).map((record) => record.id).sort(), [spider.record.id, mj.record.id].sort());
  assert.deepEqual(result.tagged, [spider.record.id, mj.record.id]);
  assert.deepEqual(await store.titleCharacters("mihon:1"), [spider.record.id, mj.record.id]);
  assert.deepEqual(await store.titleCharacters("mihon:other"), []);
});

test("the same character on another title and from another source reuses the stored portrait with no request", async () => {
  const store = new CharacterStore(memoryDatabase());
  await researchAndKeepCharacters(asking(CAST), TITLE, store, {
    seriesId: "mihon:1",
    now: 100,
    fetchers: { direct: serving({ "https://example.org/spider.png": PNG }), proxy: async () => null },
  });

  const requests = [];
  const refuseIfAsked = async (url) => {
    requests.push(url);
    throw new TypeError("Failed to fetch");
  };
  // Another spelling of publisher/earth, another civilian-name layout and another portrait URL.
  const otherSource = JSON.stringify({
    characters: [
      {
        hero: "Spider-Man (Peter Parker)",
        secretIdentity: "Peter Parker",
        publisher: "Marvel Comics",
        universe: "616",
        imageUrls: ["https://mcd.example/spider-other.png"],
      },
      { hero: "Mary Jane Watson", publisher: "Marvel", universe: "Earth-616", imageUrls: [] },
    ],
  });
  const result = await researchAndKeepCharacters(asking(otherSource), { title: "Marvel Team-Up" }, store, {
    seriesId: "komga:7",
    now: 200,
    fetchers: { direct: refuseIfAsked, proxy: async () => null },
  });

  assert.deepEqual(requests, [], "a record that already has a portrait is never downloaded again");
  const [spider, mj] = result.characters;
  assert.equal(result.reused, 1, "Spider-Man's portrait is reused; Mary Jane has none and no URL to try");
  assert.equal(result.downloaded, 0);
  assert.equal(result.missingIcons, 1);
  assert.equal(spider.reusedIcon, true);
  assert.equal(spider.record.id, "character:marvel|616|spider man|peter parker", "same record, not a second one");
  assert.deepEqual(new Uint8Array(await spider.record.icon.arrayBuffer()), PNG, "the stored bytes are kept, not replaced");
  assert.equal(spider.icon, null);
  assert.deepEqual(await store.titleCharacters("komga:7"), [spider.record.id, mj.record.id]);
  assert.equal((await store.list()).length, 2, "still two records in the whole database");
});

test("a character with no portrait is kept and a later run fills it once a picture can be downloaded", async () => {
  const store = new CharacterStore(memoryDatabase());
  const failAll = async () => new Response("forbidden", { status: 403 });
  const first = await researchAndKeepCharacters(asking(CAST), TITLE, store, {
    now: 100,
    fetchers: { direct: failAll, proxy: async () => new Response(textBytes("<html>hotlink blocked</html>"), { status: 200 }) },
  });
  const [spiderOne, mjOne] = first.characters;
  assert.equal(first.downloaded, 0);
  assert.equal(first.missingIcons, 2);
  assert.equal(spiderOne.record.icon, undefined, "the name survives a failed portrait");
  assert.equal(mjOne.record.icon, undefined);

  const later = JSON.stringify({
    characters: [
      { hero: "Spider-Man", secretIdentity: "Peter Parker", publisher: "Marvel", universe: "Earth-616", imageUrls: ["https://example.org/spider.png"] },
      { hero: "Mary Jane Watson", publisher: "Marvel", universe: "Earth-616", imageUrls: ["https://example.org/mj.png"] },
    ],
  });
  const second = await researchAndKeepCharacters(asking(later), TITLE, store, {
    now: 200,
    fetchers: {
      direct: serving({ "https://example.org/spider.png": PNG, "https://example.org/mj.png": PNG2 }),
      proxy: async () => null,
    },
  });
  assert.equal(second.downloaded, 2);
  assert.equal(second.missingIcons, 0);
  const [spiderTwo, mjTwo] = second.characters;
  assert.equal(spiderTwo.record.id, spiderOne.record.id);
  assert.equal(mjTwo.record.id, mjOne.record.id);
  assert.deepEqual(new Uint8Array(await spiderTwo.record.icon.arrayBuffer()), PNG);
  assert.deepEqual(new Uint8Array(await mjTwo.record.icon.arrayBuffer()), PNG2);
  assert.equal(spiderTwo.downloadedIcon, true);
  assert.equal(spiderTwo.reusedIcon, false);

  // Now both have portraits: a third run makes no requests at all.
  const requests = [];
  const third = await researchAndKeepCharacters(asking(later), TITLE, store, {
    now: 300,
    fetchers: { direct: async (url) => { requests.push(url); throw new Error("should not be asked"); }, proxy: async () => null },
  });
  assert.deepEqual(requests, []);
  assert.equal(third.reused, 2);
  assert.equal(third.downloaded, 0);
});

test("two people who share a codename are two records with their own portraits and tags", async () => {
  const store = new CharacterStore(memoryDatabase());
  const bothSpiders = JSON.stringify({
    characters: [
      { hero: "Spider-Man", secretIdentity: "Peter Parker", publisher: "Marvel", universe: "Earth-616", imageUrls: ["https://example.org/peter.png"] },
      { hero: "Spider-Man", secretIdentity: "Miles Morales", publisher: "Marvel", universe: "Earth-616", imageUrls: ["https://example.org/miles.png"] },
    ],
  });
  const result = await researchAndKeepCharacters(asking(bothSpiders), { title: "Spider-Men" }, store, {
    seriesId: "mihon:3",
    now: 100,
    fetchers: {
      direct: serving({ "https://example.org/peter.png": PNG, "https://example.org/miles.png": PNG2 }),
      proxy: async () => null,
    },
  });
  assert.equal(result.characters.length, 2);
  const [peter, miles] = result.characters;
  assert.equal(peter.record.id, "character:marvel|616|spider man|peter parker");
  assert.equal(miles.record.id, "character:marvel|616|spider man|miles morales");
  assert.notEqual(peter.record.id, miles.record.id);
  assert.deepEqual(new Uint8Array(await peter.record.icon.arrayBuffer()), PNG);
  assert.deepEqual(new Uint8Array(await miles.record.icon.arrayBuffer()), PNG2);
  assert.deepEqual(await store.titleCharacters("mihon:3"), [peter.record.id, miles.record.id]);
  assert.equal((await store.list()).length, 2);
});

test("without a seriesId the global records are kept but no title is tagged", async () => {
  const store = new CharacterStore(memoryDatabase());
  const result = await researchAndKeepCharacters(asking(CAST), TITLE, store, {
    now: 100,
    fetchers: { direct: failAllFetcher, proxy: async () => null },
  });
  assert.equal(result.tagged, null);
  assert.equal(result.characters.length, 2);
  assert.equal((await store.list()).length, 2);
  assert.deepEqual(await store.titleCharacters("mihon:1"), []);
  assert.deepEqual(await store.titleCharacters(""), []);
});

test("a portrait URL that is not a public http(s) link is never requested, and its character is still kept", async () => {
  const store = new CharacterStore(memoryDatabase());
  const requests = [];
  const answer = JSON.stringify({
    characters: [
      { hero: "Spider-Man", secretIdentity: "Peter Parker", imageUrls: ["javascript:alert(1)", "http://127.0.0.1/a.png", "https://example.org/ok.png"] },
    ],
  });
  const result = await researchAndKeepCharacters(asking(answer), TITLE, store, {
    now: 100,
    fetchers: {
      direct: async (url) => {
        requests.push(url);
        return new Response(new Blob([PNG], { type: "image/png" }), { status: 200 });
      },
      proxy: async () => null,
    },
  });
  assert.deepEqual(requests, ["https://example.org/ok.png"]);
  assert.equal(result.characters[0].record.icon.type, "image/png");
  assert.equal(result.downloaded, 1);
});

test("a provider failure or an unreadable answer writes nothing to the database", async () => {
  const store = new CharacterStore(memoryDatabase());
  const providerError = new Error("No API key is saved for this provider.");
  await assert.rejects(
    researchAndKeepCharacters(async () => { throw providerError; }, TITLE, store, { seriesId: "mihon:1" }),
    (error) => error === providerError,
  );
  assert.equal((await store.list()).length, 0);
  assert.deepEqual(await store.titleCharacters("mihon:1"), []);

  await assert.rejects(
    researchAndKeepCharacters(asking("no idea"), TITLE, store, { seriesId: "mihon:1" }),
    (error) => error instanceof CharacterResearchError,
  );
  assert.equal((await store.list()).length, 0);
  assert.deepEqual(await store.titleCharacters("mihon:1"), []);
});

function textBytes(text) {
  return new TextEncoder().encode(text);
}

async function failAllFetcher() {
  return new Response("missing", { status: 404 });
}
