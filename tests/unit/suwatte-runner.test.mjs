import assert from "node:assert/strict";
import test from "node:test";

import { asModule, loadRunner } from "../../src/lib/hosts/runners/suwatte/host.ts";

// A stand-in for a real `.stt`: same shape (a classic script that ends by assigning SourcePackage),
// same two host globals, no third-party code checked into this repository. The real bundle is
// measured by `scripts/suwatte-runner-spike.mjs`.
const BUNDLE = `
var SourcePackage = (function () {
  class TestSource {
    static info = { id: "en.test", name: "Test Source", version: 3, languages: ["en"], rating: 0 };
    getConfiguration() { return { imageReferer: "https://test.example/" }; }
    async getHomePage() {
      return { feeds: [{ id: "popular", title: "Popular", content: { list: { key: "popular" } } }] };
    }
    async getSearchResults(query, page) {
      const seen = ObjectStore.boolean("seenBefore");
      const client = new HttpClient({ baseUrl: "https://test.example", headers: { "x-runner": "1" } });
      const response = await client.get("/search?q=" + encodeURIComponent((query && query.query) || ""));
      const data = await response.json();
      ObjectStore.set("lastPage", page);
      ObjectStore.set("seenBefore", true);
      return { items: data.items.map(function (item) { return { id: item.id, title: item.title }; }), isLastPage: !!seen };
    }
  }
  return { SourceMetadata: TestSource.info, SourceConfiguration: null, bootstrap: function () { return new TestSource(); } };
})();
`;

function recordingFetch(answer) {
  const requests = [];
  return {
    requests,
    fetch: async (request) => {
      requests.push(request);
      return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(answer) };
    },
  };
}

test("a Suwatte bundle loads, bootstraps, and answers a search through the host's fetch", async () => {
  const store = new Map();
  const recorder = recordingFetch({ items: [{ id: "rSmmf", title: "Naruto" }, { id: "QVcli", title: "Naruto (Color)" }] });
  const runner = await loadRunner(BUNDLE, { fetch: recorder.fetch, store });

  assert.equal(runner.metadata.id, "en.test");
  assert.equal(runner.metadata.version, 3);
  assert.deepEqual(runner.metadata.languages, ["en"]);
  assert.deepEqual(runner.methods.sort(), ["getConfiguration", "getHomePage", "getSearchResults"]);

  const home = await runner.source.getHomePage();
  assert.equal(home.feeds[0].id, "popular");

  const result = await runner.source.getSearchResults({ query: "naruto" }, 2);
  assert.deepEqual(result.items.map((item) => item.title), ["Naruto", "Naruto (Color)"]);
  // The runner's own `baseUrl` and header reached the host's request.
  assert.equal(recorder.requests.length, 1);
  assert.equal(recorder.requests[0].url, "https://test.example/search?q=naruto");
  assert.equal(recorder.requests[0].headers["x-runner"], "1");
  assert.equal(recorder.requests[0].method, "GET");
  // ObjectStore is real memory: what the runner wrote is readable on the next call.
  assert.equal(store.get("lastPage"), 2);
  assert.equal(store.get("seenBefore"), true);
});

test("a runner's typed store answers the type it was asked for, and remembers a set", async () => {
  const store = new Map([["token", "abc"]]);
  const recorder = recordingFetch({ items: [] });
  const runner = await loadRunner(BUNDLE, { fetch: recorder.fetch, store });
  const first = await runner.source.getSearchResults({ query: "" }, 1);
  // `seenBefore` was false the first time, so the runner reports isLastPage false.
  assert.equal(first.isLastPage, false);
  const second = await runner.source.getSearchResults({ query: "" }, 1);
  assert.equal(second.isLastPage, true);
  // An unrelated key the runner never set is still there for it.
  assert.equal(store.get("token"), "abc");
});

test("a bundle that is not a runner is refused by name, not by crashing later", async () => {
  assert.throws(() => asModule("var somethingElse = 1;"), /does not define SourcePackage/);
  await assert.rejects(loadRunner("var somethingElse = 1;", { fetch: async () => ({ status: 200, headers: {}, body: "" }) }), /SourcePackage/);
  await assert.rejects(
    loadRunner("var SourcePackage = { SourceMetadata: { id: 'x' } };", { fetch: async () => ({ status: 200, headers: {}, body: "" }) }),
    /no bootstrap\(\)/,
  );
});

test("the module form binds the host and exports the package without evaluating a string", () => {
  const module = asModule("var SourcePackage = { bootstrap: function () { return {}; } };");
  assert.match(module, /^const \{ HttpClient, ObjectStore \} = globalThis\.__hardlytrackingRunner;/);
  assert.match(module, /export default SourcePackage;\n$/);
  // The rule the whole app is tested against: no eval, no new Function, anywhere in this path.
  assert.doesNotMatch(module, /(^|[^.\w])eval\(/);
  assert.doesNotMatch(module, /new Function\(/);
});
