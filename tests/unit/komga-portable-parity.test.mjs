/**
 * The acceptance test for a port: same fixture, native provider vs portable package.
 *
 * The point is not "the package works" but "the package answers *identically*" — same ids, same
 * covers and headers, same hasNext, same read state. Every saved library row, read mark, page
 * position, download and sync document is keyed by those strings, so a port that spells one of them
 * differently orphans it.
 *
 * The recorded responses are the shape Komga's own OpenAPI describes (`/api/v1/libraries`,
 * `/api/v1/series`, `/api/v1/books`, `/api/v1/books/{id}/pages`), so the fixture is what a Komga
 * actually says rather than what the two implementations happen to agree on.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createKomgaProvider } from "../../src/api/komga.ts";
import { createPortableProvider } from "../../src/lib/extensions/portable-provider.ts";
import komgaPackage from "../../extensions/komga/provider.js";

const BASE = "http://komga.test:25600";
const SERVER = { id: "s1", label: "Home", baseUrl: BASE, username: "reader", password: "hunter2" };

const LIBRARIES = [{ id: "lib-1", name: "Comics" }];
const SERIES = {
  "s-1": {
    id: "s-1",
    name: "Saga",
    libraryId: "lib-1",
    metadata: { title: "Saga", summary: "A family at war.", status: "ONGOING", titleSort: "Saga" },
    booksMetadata: { authors: [{ name: "Brian K. Vaughan", role: "WRITER" }, { name: "Brian K. Vaughan" }] },
  },
};
const BOOKS = [
  {
    id: "b-1",
    name: "Saga 001",
    number: 1,
    seriesId: "s-1",
    media: { pagesCount: 3 },
    metadata: { title: "Chapter 1", numberSort: 1, releaseDate: "2020-01-01" },
    readProgress: { completed: true, page: 2, readDate: "2020-02-01T10:00:00Z" },
  },
  {
    id: "b-2",
    name: "Saga 002",
    number: 2,
    seriesId: "s-1",
    media: { pagesCount: 2 },
    metadata: { numberSort: 2 },
    readProgress: { page: 0 },
  },
];

/** A fetch that records every request and answers from a table of path → body (longest prefix wins). */
function fakeKomga() {
  const calls = [];
  const table = {
    "/api/v1/libraries": LIBRARIES,
    "/api/v1/series/s-1": SERIES["s-1"],
    "/api/v1/series": { content: [SERIES["s-1"]], last: false, totalPages: 3, number: 0 },
    "/api/v1/books/b-1/pages": [{ number: 0 }, { number: 1 }, { number: 2 }],
    "/api/v1/books/b-1/read-progress": () => ({ status: 204 }),
    "/api/v1/books": { content: BOOKS, last: true },
  };
  const impl = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname + parsed.search, init });
    const key = Object.keys(table)
      .filter((pattern) => parsed.pathname.startsWith(pattern))
      .sort((a, b) => b.length - a.length)[0];
    if (key === undefined) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    const value = table[key];
    const body = typeof value === "function" ? value(parsed) : value;
    const status = body !== null && typeof body === "object" && "status" in body ? body.status : 200;
    if (status === 204) return new Response(null, { status });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { calls, impl };
}

/** Native, through its own options — the reference answer. */
function native(impl) {
  return createKomgaProvider({ ...SERVER, serverId: SERVER.id, libraryId: "lib-1", pageSize: 40, fetchImpl: impl });
}

/**
 * Portable, through the real provider, over a runtime that appends `api` exactly as the worker core
 * does. The config is what `portableConfig("komga")` builds from the app's own server list.
 */
function portable(impl) {
  const config = { servers: [{ ...SERVER, libraryId: "lib-1" }], proxied: false, origin: "" };
  const api = {
    packageId: "org.hardlytracking.komga",
    version: "1.0.0",
    config,
    fetch: async (request) => {
      const response = await impl(request.url, { method: request.method, headers: request.headers, body: request.body });
      const bytes = new Uint8Array(await response.arrayBuffer());
      const text = () => Promise.resolve(new TextDecoder().decode(bytes));
      return {
        status: response.status,
        ok: response.ok,
        headers: Object.fromEntries(response.headers),
        text,
        json: async () => JSON.parse(await text()),
        bytes: () => Promise.resolve(bytes),
      };
    },
  };
  const runtime = {
    supports: (method) => typeof komgaPackage[method] === "function",
    call: (method, args) => Promise.resolve(komgaPackage[method](...args, api)),
  };
  return createPortableProvider({ kind: "komga", packageId: "org.hardlytracking.komga", ownsProgress: false, runtime });
}

test("the portable Komga answers every call exactly as the native provider does", async () => {
  const nativeCalls = fakeKomga();
  const portableCalls = fakeKomga();
  const a = native(nativeCalls.impl);
  const b = portable(portableCalls.impl);

  // Same kind, same ownership: the server keeps progress, this app mirrors it.
  assert.equal(b.kind, "komga");
  assert.equal(b.ownsProgress, false);

  const sources = await a.sources();
  assert.deepEqual(await b.sources(), sources);
  // The aggregate first, then one per library — the card that reads the whole server by default.
  assert.deepEqual(
    sources.map((source) => source.id),
    ["komga:s1:all", "komga:s1:lib-1"],
  );

  const aggregate = "komga:s1:all";
  const library = "komga:s1:lib-1";
  const nativePopular = await a.popular(aggregate, 1);
  assert.deepEqual(await b.popular(aggregate, 1), nativePopular);
  assert.deepEqual(await b.latest(library, 1), await a.latest(library, 1));
  assert.deepEqual(await b.search(library, "saga", 1), await a.search(library, "saga", 1));
  assert.deepEqual(await b.details("komga:s1:s-1"), await a.details("komga:s1:s-1"));
  assert.deepEqual(await b.chapters("komga:s1:s-1"), await a.chapters("komga:s1:s-1"));
  assert.deepEqual(await b.pages("komga:s1:ch:b-1"), await a.pages("komga:s1:ch:b-1"));
  assert.deepEqual(await b.readState?.("komga:s1:s-1"), await a.readState?.("komga:s1:s-1"));

  // A cover and a page carry the login: an `<img>` cannot send it, so the app fetches the bytes.
  const series = nativePopular.items[0];
  assert.equal(series.cover, `${BASE}/api/v1/series/s-1/thumbnail`);
  assert.deepEqual(series.coverHeaders, { authorization: "Basic cmVhZGVyOmh1bnRlcjI=" });
  assert.equal(series.author, "Brian K. Vaughan");

  // The same requests in the same order, with one deliberate difference: the native provider caches
  // a series' book list so `chapters()` then `readState()` is one request, while the package asks
  // again — server read state is the thing being mirrored, so a package that answered from an older
  // list would report a mark it never read. Every native call still appears, in order.
  const portablePaths = portableCalls.calls.map((call) => call.path);
  const nativePaths = nativeCalls.calls.map((call) => call.path);
  let at = 0;
  for (const path of nativePaths) {
    const found = portablePaths.indexOf(path, at);
    assert.notEqual(found, -1, `the package never asked for ${path}`);
    at = found + 1;
  }
  assert.deepEqual(portablePaths.filter((path) => !nativePaths.includes(path)), []);
});

test("the aggregate source honours the saved library, and a library source ignores it", async () => {
  const nativeCalls = fakeKomga();
  const portableCalls = fakeKomga();
  const a = native(nativeCalls.impl);
  const b = portable(portableCalls.impl);

  await a.popular("komga:s1:all", 2);
  await b.popular("komga:s1:all", 2);
  await a.popular("komga:s1:lib-1", 1);
  await b.popular("komga:s1:lib-1", 1);

  const query = (calls, at) => new URL(`${BASE}${calls[at].path}`).searchParams;
  // The picker narrows the aggregate…
  assert.equal(query(nativeCalls.calls, 0).get("library_id"), "lib-1");
  assert.equal(query(portableCalls.calls, 0).get("library_id"), "lib-1");
  // …and a per-library source is always its own library, whatever the picker says.
  assert.equal(query(nativeCalls.calls, 1).get("library_id"), "lib-1");
  assert.equal(query(portableCalls.calls, 1).get("library_id"), "lib-1");
  // Page 2 is offset 1, not 2: Komga counts pages from zero.
  assert.equal(query(nativeCalls.calls, 0).get("page"), "1");
  assert.equal(query(portableCalls.calls, 0).get("page"), "1");
});

test("setRead writes the same request the native provider writes", async () => {
  const nativeCalls = fakeKomga();
  const portableCalls = fakeKomga();
  await native(nativeCalls.impl).setRead("komga:s1:ch:b-1", true);
  await portable(portableCalls.impl).setRead("komga:s1:ch:b-1", true);

  const only = (calls) => calls.filter((call) => call.path.endsWith("/read-progress"));
  assert.equal(only(nativeCalls.calls).length, 1);
  assert.equal(only(portableCalls.calls).length, 1);
  assert.equal(only(portableCalls.calls)[0].init.method, only(nativeCalls.calls)[0].init.method);
  assert.equal(only(portableCalls.calls)[0].init.body, only(nativeCalls.calls)[0].init.body);

  // Clearing is a DELETE, not a PATCH with `completed: false`.
  const clearing = fakeKomga();
  await portable(clearing.impl).setRead("komga:s1:ch:b-1", false);
  assert.equal(only(clearing.calls)[0].init.method, "DELETE");
});

test("two servers keep their own ids, and an id from a server this app does not have is named", async () => {
  const { impl } = fakeKomga();
  const config = {
    servers: [
      { ...SERVER, libraryId: "lib-1" },
      { id: "s2", label: "Flat", baseUrl: "http://flat.test:8080", username: "other", password: "pw" },
    ],
    proxied: false,
    origin: "",
  };
  const runtime = {
    supports: (method) => typeof komgaPackage[method] === "function",
    call: (method, args) => {
      const api = {
        packageId: "org.hardlytracking.komga",
        version: "1.0.0",
        config,
        fetch: async (request) => {
          const response = await impl(request.url, request);
          const bytes = new Uint8Array(await response.arrayBuffer());
          const text = () => Promise.resolve(new TextDecoder().decode(bytes));
          return { status: response.status, ok: response.ok, headers: {}, text, json: async () => JSON.parse(await text()), bytes: () => Promise.resolve(bytes) };
        },
      };
      return Promise.resolve(komgaPackage[method](...args, api));
    },
  };
  const provider = createPortableProvider({ kind: "komga", packageId: "org.hardlytracking.komga", ownsProgress: false, runtime });
  const sources = await provider.sources();
  assert.deepEqual(
    sources.map((source) => source.id),
    ["komga:s1:all", "komga:s1:lib-1", "komga:s2:all", "komga:s2:lib-1"],
  );
  await assert.rejects(() => provider.details("komga:s9:s-1"), /server "s9" is not configured/);
});
