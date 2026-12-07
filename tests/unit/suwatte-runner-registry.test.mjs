/**
 * A saved Suwatte runner booted through the real registry.
 *
 * The install path writes the `.stt` on the row, so a later launch has no repository and no
 * handshake to repeat: `createProviders` reads the text and the provider answers from it. This is
 * the half the worker test cannot see — a row in the store, a provider in the set, ids the library
 * already understands.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { memoryDatabase } from "../../src/lib/db/open.ts";
import { LibraryStore } from "../../src/lib/db/store.ts";
import { createProviders, providerFor } from "../../src/api/registry.ts";
import { createWorkerCore } from "../../src/lib/extensions/worker/core.ts";

/** The same stand-in the worker test uses: the real core behind a message port. */
function spawn() {
  let handle = () => undefined;
  const core = createWorkerCore({ post: (message) => queueMicrotask(() => handle({ data: message })) });
  return {
    postMessage: (message) => queueMicrotask(() => core.handle(message)),
    addEventListener: (_type, listener) => {
      handle = listener;
    },
    terminate: () => {
      handle = () => undefined;
    },
  };
}

// No HttpClient here: the boot is what is under test, so the bundle answers from its own data and
// the fetch path stays in the worker's own test.
const BUNDLE = `
var SourcePackage = (function () {
  class TestSource {
    static info = { id: "en.test", name: "Test Runner", version: 7, website: "https://test.example", languages: ["en"] };
    async getHomePage() {
      return { feeds: [{ id: "popular_daily", title: "Popular" }] };
    }
    async getItemList(query, page) {
      return { items: [{ id: "rSmmf", title: "Naruto" }, { id: "QVcli", title: "Naruto (Color)" }], isLastPage: false };
    }
    async getContent(id) {
      return { title: "Naruto", status: 2, credits: [{ name: "Kishimoto", role: "Author" }] };
    }
    async getChapters(id) {
      return [{ id: "c1", number: 1, title: "Chapter 1" }];
    }
    async getChapterPages(manga, chapter) {
      return [{ url: "https://cdn.test/" + manga + "/" + chapter + "/0.webp" }];
    }
  }
  return { SourceMetadata: TestSource.info, SourceConfiguration: null, bootstrap: function () { return new TestSource(); } };
})();
`;

/** A novel runner: `getChapterText` instead of pages, as `en.ldez.lnori` really is. */
const NOVEL_BUNDLE = `
var SourcePackage = (function () {
  class NovelSource {
    static info = { id: "en.novel", name: "Novel Runner", version: 1, website: "https://novel.example", languages: ["en"] };
    async getHomePage() {
      return { feeds: [{ id: "popular", title: "Popular" }] };
    }
    async getContent(id) {
      return { title: "A Novel", status: 1 };
    }
    async getChapters(id) {
      return [{ id: "v1", number: 1, title: "Volume 1" }];
    }
    async getChapterText(manga, chapter) {
      return "<p>Once upon a time.</p>";
    }
  }
  return { SourceMetadata: NovelSource.info, SourceConfiguration: null, bootstrap: function () { return new NovelSource(); } };
})();
`;

function runnerRow(overrides = {}) {
  return {
    extensionId: "suwatte:en.test",
    packageId: "en.test",
    name: "Test Runner",
    sources: [{ id: "en.test", name: "Test Runner", lang: "en" }],
    enabled: true,
    versionName: "7",
    versionCode: 7,
    runner: {
      source: BUNDLE,
      metadata: { id: "en.test", name: "Test Runner", version: 7, website: "https://test.example", languages: ["en"] },
    },
    ...overrides,
  };
}

async function boot(rows) {
  const library = new LibraryStore(memoryDatabase());
  for (const row of rows) await library.putExtension(row);
  return createProviders({
    store: library,
    localFirst: true,
    mihonBase: null,
    dalvikBase: null,
    spawnRunner: spawn,
  });
}

test("a runner saved on a row is a live provider on the next boot", async () => {
  const set = await boot([runnerRow()]);
  const provider = providerFor(set.providers, "suwatte:en.test");
  assert.equal(provider?.kind, "suwatte");
  assert.equal(set.portable.has("en.test"), true, "the worker is owned by the registry, so it can be closed");

  const sources = await provider.sources();
  assert.deepEqual(sources, [
    { id: "suwatte:en.test", provider: "suwatte", name: "Test Runner", lang: "en", baseUrl: "https://test.example", supportsLatest: true },
  ]);

  const popular = await provider.popular("suwatte:en.test", 1);
  assert.deepEqual(popular.items.map((item) => item.id), ["suwatte:rSmmf", "suwatte:QVcli"]);

  const chapters = await provider.chapters("suwatte:rSmmf");
  assert.deepEqual(chapters.map((chapter) => chapter.id), ["suwatte:rSmmf::c1"]);

  const pages = await provider.pages("suwatte:rSmmf::c1");
  assert.equal(pages[0].url, "https://cdn.test/rSmmf/c1/0.webp");

  assert.deepEqual(set.warnings, []);
});

test("a novel runner lists chapters and refuses pages by naming what it is", async () => {
  const set = await boot([
    runnerRow({
      extensionId: "suwatte:en.novel",
      packageId: "en.novel",
      name: "Novel Runner",
      sources: [{ id: "en.novel", name: "Novel Runner", lang: "en" }],
      runner: { source: NOVEL_BUNDLE, metadata: { id: "en.novel", name: "Novel Runner", version: 1 } },
    }),
  ]);
  const provider = providerFor(set.providers, "suwatte:en.novel");
  assert.equal(provider?.kind, "suwatte");

  const chapters = await provider.chapters("suwatte:r1");
  assert.deepEqual(chapters.map((chapter) => chapter.id), ["suwatte:r1::v1"]);

  // Not "has no getChapterPages()", which reads like a broken runner: the source is a novel.
  await assert.rejects(
    () => provider.pages("suwatte:r1::v1"),
    /is a novel source — its chapters are text, and this app does not read novels yet/,
  );
  assert.deepEqual(set.warnings, []);
});

test("a switched-off runner is not started", async () => {
  let spawned = 0;
  const library = new LibraryStore(memoryDatabase());
  await library.putExtension(runnerRow({ enabled: false }));
  const set = await createProviders({
    store: library,
    localFirst: true,
    mihonBase: null,
    dalvikBase: null,
    spawnRunner: () => {
      spawned += 1;
      return spawn();
    },
  });
  assert.equal(spawned, 0);
  assert.equal(set.providers.some((provider) => provider.kind === "suwatte"), false);
  assert.equal(set.portable.size, 0);
});

test("a runner that cannot boot is a warning naming it, never a failed launch", async () => {
  const set = await boot([runnerRow({ name: "Broken Runner", runner: { source: "var SourcePackage = {};", metadata: { id: "en.test", name: "Broken Runner", version: 1 } } })]);
  assert.equal(set.providers.some((provider) => provider.kind === "suwatte"), false);
  assert.ok(set.warnings.some((warning) => /Broken Runner: .*no bootstrap\(\)/.test(warning)), set.warnings.join(" | "));
});