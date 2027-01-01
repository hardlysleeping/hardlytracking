import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { TOGGLE_SYMBOLS } from "../../src/lib/toggle-symbols.ts";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("every toggle symbol has a related on and off drawing", () => {
  for (const [name, pair] of Object.entries(TOGGLE_SYMBOLS)) {
    assert.ok(pair.on.trim().length > 0, `${name} has no on symbol`);
    assert.ok(pair.off.trim().length > 0, `${name} has no off symbol`);
    assert.notEqual(pair.on, pair.off, `${name}'s on and off symbols do not change`);
  }
});

test("the switch is accessible, uses the fallback setting, and respects reduce motion", () => {
  const component = read("src/components/SymbolMorphToggle.svelte");
  assert.match(component, /role="switch"/);
  assert.match(component, /aria-checked=\{checked\}/);
  assert.match(component, /aria-label=\{label\}/);
  assert.match(component, /settings\.animateToggleSymbols/);
  assert.match(component, /<input[\s\S]{0,120}type="checkbox"/);
  assert.match(component, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(component, /width: 44px;[\s\S]{0,80}height: 44px;/);
});

test("the approved boolean settings use the symbol switch", () => {
  const libraryPanel = read("src/components/LibrarySettingsPanel.svelte");
  const historyPanel = read("src/components/HistorySettingsPanel.svelte");
  const settings = read("src/views/Settings.svelte");
  const reader = read("src/views/Reader.svelte");
  const library = read("src/views/Library.svelte");
  const offline = read("src/components/KeepOfflinePanel.svelte");
  const theme = read("src/components/ThemePanel.svelte");
  const checks = [
    [libraryPanel, ["stackPanes", "continue", "whatsNew"]],
    [historyPanel, ["pauseHistory", "stackPanes"]],
    [settings, ["tapZones", "continueNext", "keepAwake", "maximizeSpace", "animate", "cacheImages", "pageTurn"]],
    [reader, ["tapZones", "keepAwake", "pageTurn"]],
    [library, ["continue"]],
    [offline, ["keepOnAdd"]],
    [theme, ["accentEdges", "glassPanels"]],
  ];
  for (const [file, symbols] of checks) {
    for (const symbol of symbols) assert.ok(file.includes(`symbol="${symbol}"`), `missing ${symbol}`);
    assert.match(file, /<SymbolMorphToggle/);
  }
  const settingsState = read("src/state/settings.svelte.ts");
  assert.match(settingsState, /animateToggleSymbols: boolean/);
  assert.match(settingsState, /animateToggleSymbols = \$state\(true\)/);
  assert.match(settingsState, /read<boolean>\("animateToggleSymbols"/);
});
