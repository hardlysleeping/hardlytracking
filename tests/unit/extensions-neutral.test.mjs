import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { installRoute, neutralEntries } from "../../src/lib/extensions/neutral.ts";
import { loadRepository } from "../../src/lib/extensions/repository.ts";
import { proposalOf } from "../../src/lib/extensions/proposal.ts";
import { readRepoIndex } from "../../src/lib/repos/parse.ts";

// The live files, same fixtures the parser tests use.
const fixture = (name) => fileURLToPath(new URL(`../fixtures/repos/${name}`, import.meta.url));
const suwatteRaw = readFileSync(fixture("suwatte-sources.json"), "utf8");
const aidokuRaw = readFileSync(fixture("aidoku-index.min.json"), "utf8");
const SUWATTE_BASE = "https://ld3z.github.io/suwatte-sources/sources.json";
const AIDOKU_BASE = "https://aidoku-community.github.io/sources/index.min.json";

test("a Suwatte list becomes rows the Extensions screen already draws", () => {
  const rows = neutralEntries(readRepoIndex(suwatteRaw, SUWATTE_BASE));
  assert.equal(rows.length, 145);
  const first = rows.find((row) => row.pkg === "en.ldez.atsumaru");
  assert.ok(first, "en.ldez.atsumaru survives the projection");
  assert.equal(first.name, "Atsumaru");
  assert.equal(first.ecosystem, "suwatte");
  // The package URL keeps the ecosystem's own meaning of "the bytes for this row".
  assert.equal(first.apkUrl, "https://ld3z.github.io/suwatte-sources/sources/atsumaru.stt");
  assert.equal(first.iconUrl, "https://ld3z.github.io/suwatte-sources/assets/atsumaru.jxl");
  assert.equal(first.version, "1.9");
  assert.equal(first.versionCode, 1.9);
  assert.equal(first.contentWarning, "NSFW");
  // No ecosystem publishes an equivalent of Mihon's extensionLib; nothing invents one.
  assert.equal(first.lib, "");
  assert.deepEqual(first.sources.map((s) => s.id), ["en.ldez.atsumaru"]);
});

test("an Aidoku list becomes rows too, and keeps its own package URL", () => {
  const rows = neutralEntries(readRepoIndex(aidokuRaw, AIDOKU_BASE));
  assert.equal(rows.length, 144);
  const first = rows.find((row) => row.pkg === "ar.aasq");
  assert.ok(first);
  assert.equal(first.ecosystem, "aidoku");
  assert.equal(first.apkUrl, "https://aidoku-community.github.io/sources/sources/ar.aasq-v2.aix");
  assert.equal(first.sources[0]?.homeUrl, "https://3asq.online");
});

test("routing is the row's answer, and a host that does not exist is named", () => {
  // Mihon: no ecosystem field, because those rows predate the others.
  assert.deepEqual(installRoute({}), { host: "dalvik" });
  assert.deepEqual(installRoute({ ecosystem: "mihon" }), { host: "dalvik" });
  // Ours: one module this app runs itself.
  assert.equal(installRoute({ portable: {} }).host, "portable-js");

  // A Suwatte runner is JavaScript in the worker this app already runs, so it installs.
  const suwatte = installRoute({ ecosystem: "suwatte" });
  assert.equal(suwatte.host, "suwatte-js");
  assert.equal(suwatte.missing, undefined);

  const aidoku = installRoute({ ecosystem: "aidoku" });
  assert.deepEqual(aidoku, { host: "aidoku-wasm", label: "Aidoku" });

  const unknown = installRoute({ ecosystem: "unknown" });
  assert.equal(unknown.host, null);
  assert.match(unknown.missing, /unknown packages cannot run/);

  // PaperBack used to be hostless too; its host landed, so it routes like Suwatte now.
  assert.deepEqual(installRoute({ ecosystem: "paperback" }), { host: "paperback-js" });
  assert.deepEqual(installRoute({ ecosystem: "suwatte" }), { host: "suwatte-js" });
});

test("a repository of any ecosystem loads through the one field", async () => {
  const repo = await loadRepository("https://example.test/sources.json", {
    fetchImpl: async () => new Response(suwatteRaw, { status: 200 }),
  });
  assert.equal(repo.kind, "suwatte");
  assert.equal(repo.indexUrl, "https://example.test/sources.json");
  assert.equal(repo.extensions.length, 145);
  assert.equal(repo.extensions[0].ecosystem, "suwatte");

  const aidoku = await loadRepository("https://example.test/index.min.json", {
    fetchImpl: async () => new Response(aidokuRaw, { status: 200 }),
  });
  assert.equal(aidoku.kind, "aidoku");
  assert.equal(aidoku.extensions.length, 144);
});

test("the confirmation panel names the ecosystem it actually read", async () => {
  const repo = await loadRepository("https://example.test/sources.json", {
    fetchImpl: async () => new Response(suwatteRaw, { status: 200 }),
  });
  const proposal = proposalOf(repo);
  assert.equal(proposal.ecosystem, "suwatte");
  assert.equal(proposal.ecosystemLabel, "Suwatte · JavaScript runners");
  assert.equal(proposal.packages, 145);
  assert.equal(proposal.host, "example.test");

  const aidoku = proposalOf(
    await loadRepository("https://example.test/index.min.json", {
      fetchImpl: async () => new Response(aidokuRaw, { status: 200 }),
    }),
  );
  // `index.min.json` is a name both Mihon and Aidoku publish; the rows settle it.
  assert.equal(aidoku.ecosystem, "aidoku");
  assert.equal(aidoku.ecosystemLabel, "Aidoku · WASM sources");
});

test("a repository root is tried for every ecosystem's index name", async () => {
  const asked = [];
  const repo = await loadRepository("https://example.test/repo", {
    fetchImpl: async (url) => {
      asked.push(String(url));
      if (String(url).endsWith("/sources.json")) return new Response(suwatteRaw, { status: 200 });
      return new Response("not found", { status: 404 });
    },
  });
  assert.deepEqual(asked.slice(0, 3), [
    "https://example.test/repo/index.json",
    "https://example.test/repo/index.min.json",
    "https://example.test/repo/sources.json",
  ]);
  assert.equal(repo.kind, "suwatte");
});
