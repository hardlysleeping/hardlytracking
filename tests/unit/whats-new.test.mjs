import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { whatsNewFor, shouldShowWhatsNew } from "../../src/lib/whats-new.ts";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));

test("the current package version has What's New notes", () => {
  const features = whatsNewFor(pkg.version);
  assert.ok(features.length > 0, `${pkg.version} needs an entry in src/lib/whats-new.ts`);
  for (const feature of features) {
    assert.ok(feature.title.trim().length > 0, "every feature needs a title");
    assert.ok(feature.text.trim().length > 0, "every feature needs a sentence");
  }
});

test("What's New opens once for a newer version and never for the same one", () => {
  assert.equal(shouldShowWhatsNew("0.7.23", ""), true, "an existing install has no seen version yet");
  assert.equal(shouldShowWhatsNew("0.7.23", "0.7.22"), true);
  assert.equal(shouldShowWhatsNew("0.7.23", "0.7.9"), true, "versions compare as numbers, not strings");
  assert.equal(shouldShowWhatsNew("0.7.23", "0.7.23"), false);
  assert.equal(shouldShowWhatsNew("0.7.23", "0.7.24"), false, "a downgrade does not reopen the sheet");
  assert.equal(shouldShowWhatsNew("9.9.9", "0.7.23"), false, "a version without notes has no sheet");
});

test("the app wires the one-time sheet, its setting, and its manual reopen door", () => {
  const app = read("src/App.svelte");
  const welcome = read("src/components/Welcome.svelte");
  const state = read("src/state/whats-new.svelte.ts");
  const settings = read("src/state/settings.svelte.ts");
  const panel = read("src/components/LibrarySettingsPanel.svelte");
  const view = read("src/views/Settings.svelte");
  assert.match(app, /settings\.ready.*settings\.welcomed.*arrivedByLink.*library\.ready/);
  assert.match(app, /settings\.whatsNewEnabled/);
  assert.match(app, /shouldShowWhatsNew\(version, settings\.whatsNewSeen\)/);
  assert.match(app, /<WhatsNewSheet open=\{whatsNew\.open\}/);
  assert.match(welcome, /settings\.set\("whatsNewSeen", appVersion\(\)\)/);
  assert.match(state, /settings\.set\("whatsNewSeen", appVersion\(\)\)/);
  assert.match(settings, /whatsNewSeen = \$state\(""\)/);
  assert.match(settings, /whatsNewEnabled = \$state\(true\)/);
  assert.match(panel, /settings\.set\("whatsNewEnabled"/);
  assert.match(view, /whatsNew\.show\(\)/);
});

test("the release recipe keeps What's New in the version bump", () => {
  assert.match(read("docs/releasing.md"), /src\/lib\/whats-new\.ts/);
});
