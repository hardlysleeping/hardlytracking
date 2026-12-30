import { test } from "node:test";
import assert from "node:assert/strict";
import { planExtensionInstalls } from "../../src/lib/backup/restore-plan.ts";

const SOURCE_A = "2499283573021220255";
const SOURCE_B = "1234567890123456789";
const PKG_A = "eu.kanade.tachiyomi.extension.all.mangadex";
const PKG_B = "eu.kanade.tachiyomi.extension.all.mangafire";

function entry(pkg, sources = [], name = pkg) {
  return {
    name,
    pkg,
    version: "1.0",
    versionCode: 1,
    lib: "1.6",
    apkUrl: `https://example.invalid/${pkg}.apk`,
    contentWarning: "SAFE",
    sources: sources.map((id) => ({ id, name, lang: "en" })),
  };
}

test("a missing source is matched to the repository entry that exposes its exact id", () => {
  const catalogs = [
    {
      repoUrl: "https://example.invalid/repo",
      entries: [entry(PKG_B, ["999"]), entry(PKG_A, [SOURCE_A], "MangaDex")],
    },
  ];
  const plan = planExtensionInstalls([{ sourceId: SOURCE_A, seriesCount: 3 }], catalogs);
  assert.equal(plan.installs.length, 1);
  assert.equal(plan.installs[0].entry.pkg, PKG_A);
  assert.equal(plan.installs[0].repoUrl, "https://example.invalid/repo");
  assert.deepEqual(plan.unmatched, []);
  assert.deepEqual(plan.disabled, []);
});

test("a package needed by several series is installed once, and unrelated entries are ignored", () => {
  const catalogs = [
    {
      repoUrl: "https://example.invalid/repo",
      entries: [entry(PKG_A, [SOURCE_A, SOURCE_B], "MangaDex"), entry(PKG_B, ["999"], "MangaFire")],
    },
  ];
  const plan = planExtensionInstalls(
    [
      { sourceId: SOURCE_A, seriesCount: 2 },
      { sourceId: SOURCE_B, seriesCount: 1 },
    ],
    catalogs,
  );
  assert.equal(plan.installs.length, 1);
  assert.equal(plan.installs[0].entry.pkg, PKG_A);
  assert.deepEqual(plan.unmatched, []);
});

test("a mapping's package name matches when the source id is not published in the index", () => {
  const catalogs = [
    {
      repoUrl: "https://example.invalid/repo",
      entries: [entry(PKG_A, ["777"], "MangaDex")],
    },
  ];
  const plan = planExtensionInstalls(
    [{ sourceId: SOURCE_A, packageName: PKG_A, seriesCount: 1 }],
    catalogs,
  );
  assert.equal(plan.installs.length, 1);
  assert.equal(plan.installs[0].entry.pkg, PKG_A);
});

test("a source id match is preferred over a package name match in another repo", () => {
  const catalogs = [
    { repoUrl: "https://example.invalid/old", entries: [entry(PKG_A, ["777"])] },
    { repoUrl: "https://example.invalid/new", entries: [entry("other.pkg", [SOURCE_A])] },
  ];
  const plan = planExtensionInstalls(
    [{ sourceId: SOURCE_A, packageName: PKG_A, seriesCount: 1 }],
    catalogs,
  );
  assert.equal(plan.installs[0].repoUrl, "https://example.invalid/new");
  assert.equal(plan.installs[0].entry.pkg, "other.pkg");
});

test("an installed-but-switched-off extension is left off, never reinstalled", () => {
  const catalogs = [
    { repoUrl: "https://example.invalid/repo", entries: [entry(PKG_A, [SOURCE_A])] },
  ];
  const plan = planExtensionInstalls(
    [{ sourceId: SOURCE_A, packageName: PKG_A, seriesCount: 1, disabled: true }],
    catalogs,
  );
  assert.deepEqual(plan.installs, []);
  assert.equal(plan.disabled.length, 1);
  assert.deepEqual(plan.unmatched, []);
});

test("sources no repository offers are reported unmatched, not guessed", () => {
  const catalogs = [
    { repoUrl: "https://example.invalid/repo", entries: [entry(PKG_B, [SOURCE_B])] },
  ];
  const plan = planExtensionInstalls([{ sourceId: SOURCE_A, seriesCount: 4 }], catalogs);
  assert.deepEqual(plan.installs, []);
  assert.deepEqual(plan.unmatched, [{ sourceId: SOURCE_A, seriesCount: 4 }]);
});
