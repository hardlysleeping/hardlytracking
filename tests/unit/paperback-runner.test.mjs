/**
 * Paperback sources: the `Application` host, the provider translation, and the route that offers one.
 *
 * Three things are proved here, and each one is a place a guess would be invisible:
 *
 * 1. The bridge a bundle resolves against — interceptor order, the request headers it sets, the
 *    bytes it gets back, and `Set-Cookie` split where a transport has flattened it.
 * 2. The provider shapes, against a stub bundle written to the *measured* contract
 *    (`docs/paperback-runner-spike.md`), including the two easy mistakes: the page number lives in
 *    the second argument of `getSearchResults`, and a `publishDate` in year 53 085 is not a date.
 * 3. That the Extensions screen offers an Install button for a Paperback row at all.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { memoryDatabase } from "../../src/lib/db/open.ts";
import { LibraryStore } from "../../src/lib/db/store.ts";
import { createProviders, providerFor } from "../../src/api/registry.ts";
import { createWorkerCore } from "../../src/lib/extensions/worker/core.ts";
import { cookiesFromHeader, paperbackBridge } from "../../src/lib/hosts/runners/paperback/host.ts";
import { installRoute } from "../../src/lib/extensions/neutral.ts";

/** The same stand-in the Suwatte tests use: the real worker core behind a message port. */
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

/**
 * A stub written to the measured shapes, not to what would be convenient.
 *
 * `getSearchResults` records which page it was given in the row title, so a test can tell the
 * second argument from the third. `publishDate` is the real broken value one source reported.
 */
const BUNDLE = `
var source = (function (e) {
  class TestPaperback {
    constructor() {
      this.sourceName = "Test Paperback";
      this.defaultBaseUrl = "https://pb.example";
      this.contentRating = "SAFE";
      this.registered = [];
    }
    async initialise() {
      Application.registerInterceptor(
        "main",
        Application.Selector(this, "interceptRequest"),
        Application.Selector(this, "interceptResponse"),
      );
    }
    async interceptRequest(request) {
      request.headers = { ...(request.headers ?? {}), referer: "https://pb.example/" };
      return request;
    }
    async interceptResponse(request, response, data) {
      return data;
    }
    async getDiscoverSections() {
      return [
        { id: "popular_section", title: "Popular", type: 0 },
        { id: "latest_section", title: "Latest Updates", type: 1 },
      ];
    }
    async getDiscoverSectionItems(section, metadata) {
      const page = typeof metadata?.page === "number" ? metadata.page : 1;
      return {
        items: [{ type: "featuredCarouselItem", mangaId: section.id === "latest_section" ? "m2" : "m1", title: "Moon", imageUrl: "https://cdn.test/m.jpg" }],
        ...(page < 2 ? { metadata: { page: page + 1 } } : {}),
      };
    }
    async getSearchResults(query, metadata, sortingOption) {
      const page = typeof metadata?.page === "number" ? metadata.page : 1;
      return {
        items: [{ mangaId: "m1", title: query.title + " p" + page, imageUrl: "https://cdn.test/m.jpg" }],
        ...(page < 3 ? { metadata: { page: page + 1 } } : {}),
      };
    }
    async getMangaDetails(id) {
      return {
        mangaId: id,
        mangaInfo: {
          primaryTitle: "Moon",
          secondaryTitles: ["Tsuki"],
          thumbnailUrl: "https://cdn.test/m.jpg",
          author: "Nishina Shotarou",
          artist: "Nishina Shotarou",
          synopsis: "A story",
          contentRating: "SAFE",
          status: "Completed",
          tagGroups: [],
          shareUrl: "https://pb.example/reader/" + id,
        },
      };
    }
    async getChapters(item) {
      return [
        { chapterId: 681, sourceManga: item, title: "Oneshot", volume: 0, chapNum: 0, publishDate: new Date("+053085-06-15T08:13:20.000Z") },
        { chapterId: 682, sourceManga: item, title: "Chapter 2", volume: 0, chapNum: 2, publishDate: new Date("2024-05-01T00:00:00.000Z") },
      ];
    }
    async getChapterDetails(item) {
      return {
        id: item.chapterId,
        mangaId: item.sourceManga.mangaId,
        pages: ["https://cdn.test/p0.png", "https://cdn.test/p1.png"],
      };
    }
  }
  return { TestPaperback: new TestPaperback() };
})({});
`;

function paperbackRow(overrides = {}) {
  return {
    extensionId: "paperback:TestPaperback",
    packageId: "TestPaperback",
    name: "Test Paperback",
    sources: [{ id: "TestPaperback", name: "Test Paperback", lang: "en" }],
    enabled: true,
    versionName: "1.0.0",
    versionCode: 0,
    runner: {
      format: "paperback",
      source: BUNDLE,
      metadata: { id: "TestPaperback", name: "Test Paperback", version: 0, website: "https://pb.example", languages: ["en"] },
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

test("the Application bridge hands a bundle its request, bytes and cookies", async () => {
  const requests = [];
  const bridge = paperbackBridge(async (request) => {
    requests.push(request);
    return {
      status: 200,
      headers: { "set-cookie": "a=1; Path=/; Expires=Wed, 21 Oct 2015 07:28:00 GMT, b=2; Max-Age=60" },
      body: "",
      bytes: new Uint8Array([1, 2, 3]),
    };
  });
  const { Application } = bridge;

  const selector = Application.Selector({ add: (request) => ({ ...request, headers: { ...request.headers, "x-test": "1" } }) }, "add");
  Application.registerInterceptor("one", selector, undefined);

  const [response, data] = await Application.scheduleRequest({ url: "https://pb.example/api", cookies: { sid: "abc" } });

  assert.equal(response.status, 200);
  assert.equal(data.byteLength, 3, "the bundle gets an ArrayBuffer, not a string");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers["x-test"], "1", "the interceptor ran before the request left");
  assert.match(requests[0].headers["user-agent"], /Mozilla/);
  assert.equal(requests[0].headers.cookie, "sid=abc");

  // A flattened Set-Cookie keeps a cookie's own comma (the Expires date) inside one cookie.
  assert.deepEqual(
    response.cookies.map((cookie) => cookie.name),
    ["a", "b"],
  );
  assert.ok(response.cookies[0].expires instanceof Date);

  Application.unregisterInterceptor("one");
  await Application.scheduleRequest("https://pb.example/again");
  assert.equal(requests[1].headers["x-test"], undefined, "an unregistered interceptor stops running");
});

test("Set-Cookie is split where a cookie starts, not on every comma", () => {
  const cookies = cookiesFromHeader("a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT, b=2; Path=/; HttpOnly");
  assert.deepEqual(
    cookies.map((cookie) => [cookie.name, cookie.value]),
    [
      ["a", "1"],
      ["b", "2"],
    ],
  );
  assert.deepEqual(cookiesFromHeader(undefined), []);
});

test("a saved Paperback source is a live provider on the next boot", async () => {
  const set = await boot([paperbackRow()]);
  const provider = providerFor(set.providers, "paperback:TestPaperback");
  assert.equal(provider?.kind, "paperback");
  assert.equal(set.portable.has("TestPaperback"), true, "the worker is owned by the registry, so it can be closed");

  assert.deepEqual(await provider.sources(), [
    {
      id: "paperback:TestPaperback",
      provider: "paperback",
      name: "Test Paperback",
      lang: "en",
      baseUrl: "https://pb.example",
      supportsLatest: true,
    },
  ]);

  const popular = await provider.popular("paperback:TestPaperback", 1);
  assert.deepEqual(popular.items.map((item) => item.id), ["paperback:m1"]);
  assert.equal(popular.items[0].cover, "https://cdn.test/m.jpg");
  assert.equal(popular.hasNext, true, "metadata.page is the source saying there is more");

  const latest = await provider.latest("paperback:TestPaperback", 1);
  assert.deepEqual(latest.items.map((item) => item.id), ["paperback:m2"], "the Latest section, not the Popular one");

  // The page travels in the *second* argument: a number in the third would silently search page 1.
  const search = await provider.search("paperback:TestPaperback", "moon", 2);
  assert.equal(search.items[0].title, "moon p2");
  assert.equal(search.hasNext, true);

  const details = await provider.details("paperback:m1");
  assert.equal(details.title, "Moon");
  assert.equal(details.author, "Nishina Shotarou");
  assert.equal(details.status, "Completed");
  assert.equal(details.url, "https://pb.example/reader/m1");
  assert.equal(details.description, "A story");

  const chapters = await provider.chapters("paperback:m1");
  assert.deepEqual(chapters.map((chapter) => chapter.id), ["paperback:m1::681", "paperback:m1::682"]);
  assert.equal(chapters[1].number, 2);
  assert.equal(chapters[0].uploadedAt, undefined, "year 53 085 is not a release date");
  assert.equal(chapters[1].uploadedAt, Date.parse("2024-05-01T00:00:00.000Z"));

  const pages = await provider.pages("paperback:m1::681");
  assert.deepEqual(pages.map((page) => [page.index, page.url]), [
    [0, "https://cdn.test/p0.png"],
    [1, "https://cdn.test/p1.png"],
  ]);

  assert.deepEqual(set.warnings, []);
});

test("a Paperback source that cannot boot is a warning naming it", async () => {
  const set = await boot([paperbackRow({ name: "Broken Source", runner: { format: "paperback", source: "var source = {};", metadata: { id: "x", name: "Broken Source", version: 0 } } })]);
  assert.equal(set.providers.some((provider) => provider.kind === "paperback"), false);
  assert.ok(set.warnings.some((warning) => /Broken Source: .*not a Paperback runner/.test(warning)), set.warnings.join(" | "));
});

test("the Extensions screen offers Install for a Paperback row", () => {
  assert.deepEqual(installRoute({ ecosystem: "paperback" }), { host: "paperback-js" });
  // Aidoku now has its own Worker host; an unknown ecosystem is still hostless.
  assert.deepEqual(installRoute({ ecosystem: "aidoku" }), { host: "aidoku-wasm", label: "Aidoku" });
  assert.equal(installRoute({ ecosystem: "unknown" }).host, null);
});