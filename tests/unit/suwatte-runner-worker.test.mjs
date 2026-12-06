import assert from "node:assert/strict";
import test from "node:test";

import { createWorkerCore } from "../../src/lib/extensions/worker/core.ts";
import { openRunnerWorker } from "../../src/lib/hosts/runners/suwatte/worker.ts";
import { createSuwatteProvider } from "../../src/lib/hosts/runners/suwatte/provider.ts";

/**
 * The real worker core behind a message port — the same stand-in `portable-worker.test.mjs` uses, so
 * the whole runner load → fetch → call → provider chain is exercised without a browser.
 */
function worker() {
  let handle = () => undefined;
  const core = createWorkerCore({
    post: (message) => queueMicrotask(() => handle({ data: message })),
  });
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

// A bundle in the real shape: classic script, ends by assigning SourcePackage, uses both host globals.
const BUNDLE = `
var SourcePackage = (function () {
  class TestSource {
    static info = { id: "en.test", name: "Test Runner", version: 7, website: "https://test.example", languages: ["en"], rating: 2 };
    async getHomePage() {
      return { feeds: [{ id: "popular_daily", title: "Popular" }, { id: "recently_updated", title: "Recent" }] };
    }
    async getItemList(query, page) {
      const client = new HttpClient({ baseUrl: "https://test.example", headers: { "x-runner": "1" } });
      const response = await client.get("/browse/" + query.key + "?page=" + page);
      const data = await response.json();
      return { items: data.items, isLastPage: false };
    }
    async getSearchResults(query, page) {
      const seen = ObjectStore.boolean("seen");
      const client = new HttpClient({ baseUrl: "https://test.example" });
      const response = await client.get("/search?q=" + encodeURIComponent(query.query || ""));
      const data = await response.json();
      ObjectStore.set("seen", true);
      return { items: data.items, isLastPage: seen };
    }
    async getContent(id) {
      return { title: "Naruto", coverImage: "https://cdn.test/n.jpg", status: 2, credits: [{ name: "Kishimoto", role: "Author" }] };
    }
    async getChapters(id) {
      return [{ id: "c1", number: 1, title: "Chapter 1", date: "2025-01-02T03:04:05.000Z" }];
    }
    async getChapterPages(manga, chapter) {
      return [{ url: "https://cdn.test/" + manga + "/" + chapter + "/0.webp" }];
    }
  }
  return { SourceMetadata: TestSource.info, SourceConfiguration: null, bootstrap: function () { return new TestSource(); } };
})();
`;

const answer = (items) => ({
  request: async () => new Response(JSON.stringify({ items }), { status: 200, headers: { "content-type": "application/json" } }),
});

test("a runner boots in the worker and answers the provider through it", async () => {
  const opened = await openRunnerWorker({
    packageId: "en.test",
    source: BUNDLE,
    spawn: worker,
    ...answer([
      { id: "rSmmf", title: "Naruto", coverImage: "https://cdn.test/n.jpg" },
      { id: "QVcli", title: "Naruto (Color)" },
    ]),
  });

  assert.equal(opened.runtime.id, "en.test");
  assert.equal(opened.runtime.name, "Test Runner");
  assert.equal(opened.runtime.lang, "en");
  assert.equal(opened.runtime.nsfw, true, "rating 2 is the mature tier");
  assert.equal(opened.runtime.supports("getSearchResults"), true);
  assert.equal(opened.runtime.supports("getSettingsPage"), false);

  const provider = createSuwatteProvider({ kind: "suwatte", packageId: "en.test", runtime: opened.runtime });

  const sources = await provider.sources();
  assert.equal(sources[0].id, "suwatte:en.test");
  assert.equal(sources[0].baseUrl, "https://test.example");

  const popular = await provider.popular("suwatte:en.test", 1);
  assert.deepEqual(popular.items.map((item) => item.title), ["Naruto", "Naruto (Color)"]);
  assert.equal(popular.items[0].id, "suwatte:rSmmf");

  const search = await provider.search("suwatte:en.test", "naruto", 1);
  assert.equal(search.items.length, 2);
  assert.equal(search.hasNext, true, "the second search is not the last page, per the runner's own store");

  const details = await provider.details("suwatte:rSmmf");
  assert.equal(details.title, "Naruto");
  assert.equal(details.author, "Kishimoto");
  assert.equal(details.status, "Completed");

  const chapters = await provider.chapters("suwatte:rSmmf");
  assert.equal(chapters[0].id, "suwatte:rSmmf::c1");

  const pages = await provider.pages("suwatte:rSmmf::c1");
  assert.equal(pages[0].url, "https://cdn.test/rSmmf/c1/0.webp");

  opened.close();
});

test("a bundle the worker cannot bootstrap fails its own card, not the app", async () => {
  await assert.rejects(
    openRunnerWorker({ packageId: "en.broken", source: "var SourcePackage = {};", spawn: worker }),
    /no bootstrap\(\)/,
  );
  await assert.rejects(
    openRunnerWorker({ packageId: "en.broken", source: "var somethingElse = 1;", spawn: worker }),
    /SourcePackage/,
  );
});

test("a method the runner does not define is a named refusal", async () => {
  const opened = await openRunnerWorker({ packageId: "en.test", source: BUNDLE, spawn: worker, ...answer([]) });
  await assert.rejects(opened.runtime.call("getSettingsPage", []), /has no getSettingsPage\(\)/);
  opened.close();
});
