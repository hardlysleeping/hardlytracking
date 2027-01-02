import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../src/components/LibraryBand.svelte", import.meta.url), "utf8");
const flat = source.replace(/\s+/g, " ");

test("the visibility band's fold handle is a full-width row, not a narrow pill", () => {
  assert.match(source, /<button\s+class="tab"[\s\S]{0,500}<svg class="caret"/);
  assert.doesNotMatch(source, /class="grip"/, "the small centred grip is gone");
  const tab = source.slice(source.indexOf(".tab {"), source.indexOf("}", source.indexOf(".tab {")) + 1).replace(/\s+/g, " ");
  assert.match(tab, /width: 100%/);
  assert.match(tab, /min-height: 32px/);
  assert.match(tab, /padding: 0 var\(--s2\)/);
  assert.match(flat, /\.bandbox\.collapsed \.tab \{ min-height: 32px;[^}]*background: color-mix\(in srgb, var\(--surface-2\) 55%, transparent\)/);
  assert.match(flat, /\.tab:hover, \.tab:focus-visible \{ color: var\(--text-1\); background: color-mix\(in srgb, var\(--text-1\) 7%, transparent\); \}/);
  assert.match(flat, /\.tab:active \{ background: color-mix\(in srgb, var\(--text-1\) 12%, transparent\); \}/);
});

test("the whole row still toggles and announces its expanded state", () => {
  assert.match(flat, /<button class="tab" onclick=\{\(\) => privacy\.toggleBand\(\)\} aria-expanded=\{!privacy\.bandCollapsed\}/);
});
