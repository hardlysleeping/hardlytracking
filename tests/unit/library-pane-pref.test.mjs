import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { libraryLayout } from "../../src/lib/layout-modes.ts";

const librarySource = readFileSync(new URL("../../src/views/Library.svelte", import.meta.url), "utf8");
const shellSource = readFileSync(new URL("../../src/components/AppShell.svelte", import.meta.url), "utf8");

test("Library passes its saved pane preference to the layout resolver", () => {
  assert.match(librarySource, /pane:\s*settings\.libraryPane/);
});

test("single stays one pane even when the window can split", () => {
  const layout = libraryLayout(1440, 900, { collectionCount: 6, pane: "single" });
  assert.equal(layout.mode, "single");
  assert.equal(layout.detailWidth, 0);
  assert.equal(layout.thirdWidth, 0);
});

test("split collapses only while narrow, then returns without changing the preference", () => {
  const options = { collectionCount: 6, pane: "split" };
  assert.equal(libraryLayout(1440, 900, options).mode, "split");
  assert.equal(libraryLayout(800, 900, options).mode, "single");
  assert.equal(options.pane, "split");
  assert.equal(libraryLayout(1440, 900, options).mode, "split");
});

test("only explicit pane-choice controls write the saved pane preference", () => {
  const writes = [...shellSource.matchAll(/settings\.set\(\s*["']libraryPane["']/g)];
  assert.equal(writes.length, 2, "the rail and phone picker own the preference");
  assert.ok(shellSource.includes('{#each ["single", "split", "three"]'));
  assert.equal(
    [...librarySource.matchAll(/settings\.set\(\s*["']libraryPane["']/g)].length,
    0,
    "the library draws no pane control of its own",
  );
  for (const name of ["library", "browse", "source", "search", "history"]) {
    assert.ok(shellSource.split("const paneSwap =")[1].split("\n")[0].includes(JSON.stringify(name)));
  }
  assert.match(shellSource, /settings.set\("historyPane"/);
});

test("stacking shares the last column, retaining the shelf when it fits", () => {
  const options = { pane: "three", stacked: true };
  const wide = libraryLayout(1200, 900, options);
  assert.equal(wide.stack, true);
  assert.ok(wide.thirdWidth >= 420);
  assert.equal(wide.detailWidth, wide.thirdWidth);
  assert.equal(wide.gridWidth + wide.detailWidth, libraryLayout(1200, 900, {pane: "single"}).gridWidth);
  for (const pane of ["split", "three"]) {
    const narrow = libraryLayout(390, 844, { ...options, pane });
    assert.equal(narrow.mode, "split");
    assert.equal(narrow.gridWidth, narrow.detailWidth);
    assert.equal(narrow.thirdWidth, 0);
  }
  assert.equal(libraryLayout(390, 844, { ...options, pane: "single" }).stack, false);
  assert.equal(libraryLayout(1200, 480, options).stack, false);
});
