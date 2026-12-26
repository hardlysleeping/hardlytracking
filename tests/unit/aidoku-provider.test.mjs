import assert from "node:assert/strict";
import test from "node:test";

import { PROVIDER_KINDS, providerLabel } from "../../src/api/source.ts";
import { providerFor } from "../../src/api/registry.ts";
import { createAidokuProvider } from "../../src/lib/hosts/wasm/aidoku-provider.ts";

const PACKAGE_ID = "en.example.test";

const INFO = {
  id: PACKAGE_ID,
  name: "Example Source",
  version: 1,
  url: "https://example.test",
  contentRating: 2,
  languages: ["en", "ja"],
  minAppVersion: "0.1.0",
};

function manga(overrides = {}) {
  return {
    key: "abc123",
    title: "Example Manga",
    cover: "https://cdn.example.test/cover.jpg",
    artists: ["Artist One"],
    authors: ["Author One"],
    description: "A description.",
    url: "https://example.test/manga/abc123",
    tags: null,
    status: "ongoing",
    contentRating: "safe",
    viewer: "unknown",
    updateStrategy: "always",
    nextUpdateTime: null,
    chapters: null,
    ...overrides,
  };
}

function fakeRuntime(result = { entries: [], hasNext: false }, packageId = PACKAGE_ID) {
  const calls = [];
  return {
    calls,
    runtime: {
      packageId,
      search: async (query, page) => {
        calls.push([query, page]);
        return typeof result === "function" ? result(query, page) : result;
      },
      close: () => {},
    },
  };
}

function providerWith(options = {}) {
  const packageId = options.packageId ?? PACKAGE_ID;
  const info =
    options.info ??
    (packageId === PACKAGE_ID ? INFO : { ...INFO, id: packageId, name: options.name ?? packageId });
  const fake = fakeRuntime(options.result, packageId);
  const imageCalls = [];
  const provider = createAidokuProvider({
    packageId,
    info,
    runtime: options.runtime ?? fake.runtime,
    image: (url) => {
      imageCalls.push(url);
      return `proxied:${url}`;
    },
  });
  return { provider, runtime: options.runtime ?? fake.runtime, calls: fake.calls, imageCalls };
}

test("aidoku is a known provider kind with its own label", () => {
  assert.equal(providerLabel("aidoku"), "Aidoku");
  assert.equal(PROVIDER_KINDS.includes("aidoku"), true);
});

test("one Aidoku package is one source, with optional language and nsfw mapped truthfully", async () => {
  const { provider } = providerWith();
  assert.equal(provider.kind, "aidoku");
  assert.equal(provider.ownsProgress, true);

  const sources = await provider.sources();
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0], {
    id: "aidoku:en.example.test",
    provider: "aidoku",
    name: "Example Source",
    lang: "en",
    baseUrl: "https://example.test",
    nsfw: true,
  });

  const { provider: noLang } = providerWith({
    info: { ...INFO, languages: [], contentRating: 1 },
  });
  const [plain] = await noLang.sources();
  assert.equal("lang" in plain, false, "an empty languages list omits lang");
  assert.equal(plain.nsfw, false, "contentRating below 2 is not nsfw");
});

test("search maps Aidoku manga rows and carries hasNext", async () => {
  const result = {
    entries: [
      manga(),
      manga({
        key: "def456",
        title: "Second",
        cover: "https://cdn.example.test/second.jpg",
        authors: null,
        artists: ["Artist Two"],
        description: null,
        url: null,
      }),
      manga({
        key: "ghi789",
        title: "Bare",
        cover: null,
        authors: [],
        artists: [],
        description: "",
        url: "",
      }),
    ],
    hasNext: true,
  };
  const { provider, calls, imageCalls } = providerWith({ result });

  const page = await provider.search("aidoku:en.example.test", "example", 2);
  assert.deepEqual(calls, [["example", 2]]);
  assert.equal(page.hasNext, true);
  assert.equal(page.items.length, 3);

  assert.deepEqual(page.items[0], {
    id: "aidoku:en.example.test:abc123",
    provider: "aidoku",
    title: "Example Manga",
    cover: "proxied:https://cdn.example.test/cover.jpg",
    author: "Author One",
    description: "A description.",
    url: "https://example.test/manga/abc123",
  });
  assert.deepEqual(imageCalls, [
    "https://cdn.example.test/cover.jpg",
    "https://cdn.example.test/second.jpg",
  ]);

  assert.deepEqual(page.items[1], {
    id: "aidoku:en.example.test:def456",
    provider: "aidoku",
    title: "Second",
    cover: "proxied:https://cdn.example.test/second.jpg",
    author: "Artist Two",
  });
  assert.equal("description" in page.items[1], false);
  assert.equal("url" in page.items[1], false);

  assert.deepEqual(page.items[2], {
    id: "aidoku:en.example.test:ghi789",
    provider: "aidoku",
    title: "Bare",
  });
});

test("each Aidoku package owns only its own source and series ids", async () => {
  const first = providerWith();
  const second = providerWith({ packageId: "fr.other.test", name: "Other Source" });
  const providers = [first.provider, second.provider];

  assert.equal(first.provider.owns?.("aidoku:en.example.test"), true);
  assert.equal(first.provider.owns?.("aidoku:en.example.test:abc123"), true);
  assert.equal(first.provider.owns?.("aidoku:fr.other.test"), false);
  assert.equal(first.provider.owns?.("aidoku:fr.other.test:abc123"), false);
  assert.equal(first.provider.owns?.("aidoku:en.example.test/other"), false);

  assert.equal(providerFor(providers, "aidoku:en.example.test"), first.provider);
  assert.equal(providerFor(providers, "aidoku:en.example.test:abc123"), first.provider);
  assert.equal(providerFor(providers, "aidoku:fr.other.test"), second.provider);
  assert.equal(providerFor(providers, "aidoku:fr.other.test:abc123"), second.provider);

  await assert.rejects(
    first.provider.search("aidoku:fr.other.test", "x", 1),
    /aidoku:fr\.other\.test is not a source from en\.example\.test/,
  );
  await assert.rejects(
    first.provider.search("aidoku:en.example.test:abc123", "x", 1),
    /is not a source from en\.example\.test/,
  );
  assert.deepEqual(first.calls, []);
  assert.deepEqual(second.calls, [], "a cross-package search never reaches either runtime");
});

test("search rejects a source id from another provider before calling the runtime", async () => {
  const { provider, calls } = providerWith();
  await assert.rejects(
    provider.search("mihon:en.example.test", "x", 1),
    /mihon:en\.example\.test is not a aidoku id/,
  );
  assert.deepEqual(calls, []);
});

test("unproven operations reject by name instead of returning empty results", async () => {
  const { provider, calls } = providerWith();
  const expected = (operation) =>
    `${PACKAGE_ID} ${operation}() is not supported yet: only search has been proven`;

  const operations = [
    ["popular", () => provider.popular("aidoku:en.example.test", 1)],
    ["latest", () => provider.latest("aidoku:en.example.test", 1)],
    ["details", () => provider.details("aidoku:en.example.test:abc123")],
    ["chapters", () => provider.chapters("aidoku:en.example.test:abc123")],
    ["pages", () => provider.pages("aidoku:en.example.test:abc123::1")],
    ["readState", () => provider.readState("aidoku:en.example.test:abc123")],
    ["setRead", () => provider.setRead("aidoku:en.example.test:abc123::1", true)],
    ["filters", () => provider.filters("aidoku:en.example.test")],
  ];

  for (const [operation, invoke] of operations) {
    await assert.rejects(invoke(), (error) => {
      assert.equal(error.message, expected(operation));
      return true;
    });
  }
  assert.deepEqual(calls, [], "no unproven operation reaches the runtime");
});
