import assert from "node:assert/strict";
import test from "node:test";

import { createSuwatteProvider, runtimeOf } from "../../src/lib/hosts/runners/suwatte/provider.ts";

// The runner's real answer shapes, taken from a live `.stt` (docs/suwatte-runner-spike.md):
// `getContent` has no id, `getChapters` dates are ISO, `getChapterPages` is one `{url}` per page.
function fakeRunner(overrides = {}) {
  const calls = [];
  const answer = {
    getHomePage: () => ({ feeds: [{ id: "popular_daily", title: "Popular" }, { id: "recently_updated", title: "Recent" }] }),
    getItemList: (query) => {
      calls.push(["getItemList", query]);
      return { items: [{ id: "rSmmf", title: "Naruto", coverImage: "https://cdn.test/n.jpg" }], isLastPage: false };
    },
    getSearchResults: (query) => {
      calls.push(["getSearchResults", query]);
      return { items: [{ id: "QVcli", title: "Naruto (Color)" }], isLastPage: true };
    },
    getContent: () => ({
      title: "Naruto",
      coverImage: "https://cdn.test/n-large.avif",
      webUrl: "https://atsu.moe/manga/rSmmf",
      summary: "A ninja with a fox in him.",
      status: 2,
      credits: [{ name: "Masashi Kishimoto", role: "Author" }, { name: "Masashi Kishimoto", role: "Artist" }],
    }),
    getChapters: () => [
      { id: "2tqg5PYX", number: 700.5, title: "Chapter 700.5", date: "2025-07-14T01:11:27.603Z" },
      { id: "aaaa1111", number: 700, title: "Chapter 700" },
    ],
    getChapterPages: (manga, chapter) => {
      calls.push(["getChapterPages", manga, chapter]);
      return [{ url: `https://cdn.test/pages/${manga}/${chapter}/0.webp` }, { url: `https://cdn.test/pages/${manga}/${chapter}/1.webp` }];
    },
    ...overrides,
  };
  const methods = Object.keys(answer);
  return {
    calls,
    runtime: {
      id: "en.ldez.atsumaru",
      name: "Atsumaru",
      lang: "en",
      website: "https://atsu.moe",
      nsfw: true,
      supports: (method) => methods.includes(method),
      call: async (method, args) => answer[method](...args),
    },
  };
}

test("one runner is one source, named and namespaced", async () => {
  const { runtime } = fakeRunner();
  const provider = createSuwatteProvider({ kind: "suwatte", packageId: "en.ldez.atsumaru", runtime });
  assert.equal(provider.kind, "suwatte");
  // The runner has no read-state call, so this app's database owns progress.
  assert.equal(provider.ownsProgress, true);

  const sources = await provider.sources();
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0], {
    id: "suwatte:en.ldez.atsumaru",
    provider: "suwatte",
    name: "Atsumaru",
    lang: "en",
    baseUrl: "https://atsu.moe",
    nsfw: true,
    supportsLatest: true,
  });
});

test("browse uses the runner's own feed keys, and search its own call", async () => {
  const { runtime, calls } = fakeRunner();
  const provider = createSuwatteProvider({ kind: "suwatte", packageId: "en.ldez.atsumaru", runtime });

  const popular = await provider.popular("suwatte:en.ldez.atsumaru", 1);
  assert.equal(popular.items[0].id, "suwatte:rSmmf");
  assert.equal(popular.items[0].cover, "https://cdn.test/n.jpg");
  assert.equal(popular.hasNext, true);
  assert.deepEqual(calls[0], ["getItemList", { key: "popular_daily" }]);

  const latest = await provider.latest("suwatte:en.ldez.atsumaru", 2);
  assert.deepEqual(calls.at(-1), ["getItemList", { key: "recently_updated" }]);
  assert.equal(latest.items.length, 1);

  const found = await provider.search("suwatte:en.ldez.atsumaru", "naruto", 1);
  assert.equal(found.items[0].title, "Naruto (Color)");
  assert.equal(found.hasNext, false, "isLastPage true means there is no next page");
  assert.deepEqual(calls.at(-1), ["getSearchResults", { query: "naruto" }]);
});

test("details carries what the runner answered and nothing it did not", async () => {
  const { runtime } = fakeRunner();
  const provider = createSuwatteProvider({ kind: "suwatte", packageId: "en.ldez.atsumaru", runtime });
  const series = await provider.details("suwatte:rSmmf");
  assert.equal(series.id, "suwatte:rSmmf", "getContent has no id, so the asked-for one is used");
  assert.equal(series.title, "Naruto");
  assert.equal(series.cover, "https://cdn.test/n-large.avif");
  assert.equal(series.description, "A ninja with a fox in him.");
  assert.equal(series.author, "Masashi Kishimoto");
  assert.equal(series.status, "Completed", "status 2 is Completed");
  assert.equal(series.url, "https://atsu.moe/manga/rSmmf");
});

test("a chapter carries its manga, because pages() only receives a chapter id", async () => {
  const { runtime, calls } = fakeRunner();
  const provider = createSuwatteProvider({ kind: "suwatte", packageId: "en.ldez.atsumaru", runtime });

  const chapters = await provider.chapters("suwatte:rSmmf");
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].id, "suwatte:rSmmf::2tqg5PYX");
  assert.equal(chapters[0].seriesId, "suwatte:rSmmf");
  assert.equal(chapters[0].number, 700.5);
  assert.equal(chapters[0].pageCount, 0, "the runner does not say until pages are fetched");
  assert.equal(chapters[0].uploadedAt, Date.parse("2025-07-14T01:11:27.603Z"), "ISO date becomes ms");
  assert.equal(chapters[1].uploadedAt, undefined, "a missing date stays missing");

  const pages = await provider.pages("suwatte:rSmmf::2tqg5PYX");
  assert.deepEqual(pages.map((page) => page.index), [0, 1]);
  assert.equal(pages[1].url, "https://cdn.test/pages/rSmmf/2tqg5PYX/1.webp");
  assert.deepEqual(calls.at(-1), ["getChapterPages", "rSmmf", "2tqg5PYX"]);
});

test("read state is refused in words, not faked", async () => {
  const { runtime } = fakeRunner();
  const provider = createSuwatteProvider({ kind: "suwatte", packageId: "en.ldez.atsumaru", runtime });
  await assert.rejects(provider.setRead("suwatte:rSmmf::2tqg5PYX", true), /keeps no read state/);
});

test("a malformed answer names the runner that gave it", async () => {
  const { runtime } = fakeRunner({
    getSearchResults: () => ({ nope: true }),
  });
  const provider = createSuwatteProvider({ kind: "suwatte", packageId: "en.ldez.atsumaru", runtime });
  await assert.rejects(provider.search("suwatte:en.ldez.atsumaru", "x", 1), /en\.ldez\.atsumaru answered a page of results/);
});

test("runtimeOf adapts a loaded runner, including which methods exist", async () => {
  const instance = {
    getHomePage: async () => ({ feeds: [{ id: "popular_daily" }] }),
    getSearchResults: async () => ({ items: [{ id: "a", title: "A" }], isLastPage: true }),
  };
  const runtime = runtimeOf({
    metadata: { id: "en.test", name: "Test", website: "https://test", languages: ["en"], rating: 2 },
    source: instance,
    methods: Object.keys(instance),
  });
  assert.equal(runtime.id, "en.test");
  assert.equal(runtime.nsfw, true, "rating 2 is the mature tier");
  assert.equal(runtime.supports("getSearchResults"), true);
  assert.equal(runtime.supports("getChapters"), false);
  await assert.rejects(runtime.call("getChapters", ["x"]), /has no getChapters\(\)/);
});
