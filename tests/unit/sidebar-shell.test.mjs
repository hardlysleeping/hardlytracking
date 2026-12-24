import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../../src/components/AppShell.svelte", import.meta.url), "utf8");
const app = readFileSync(new URL("../../src/App.svelte", import.meta.url), "utf8");
const bottomBar = readFileSync(new URL("../../src/components/BottomBar.svelte", import.meta.url), "utf8");
const settings = readFileSync(new URL("../../src/views/Settings.svelte", import.meta.url), "utf8");

test("sidebar collection highlight follows the shell destination, including library subroutes", () => {
  assert.match(shell, /@const current = active === "library" && libraryMemory\.collection === category\.id/);
  assert.doesNotMatch(shell, /\brouteName\b/, "the shell no longer needs a route-name prop for collections");
  assert.doesNotMatch(app, /<AppShell[^>]*\brouteName=/);
});

test("the phone bar puts a fixed center button between its destination groups", () => {
  assert.match(bottomBar, /from "\.\.\/lib\/nav-order"/);
  assert.match(bottomBar, /\bsplitAroundCenter\b/);
  assert.match(bottomBar, /import \{[^}]*SIDEBAR_PATH[^}]*\} from "\.\.\/lib\/categories"/);
  assert.match(bottomBar, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/);
  assert.match(bottomBar, /aria-label="Pinned collections"/);
  assert.match(bottomBar, /aria-haspopup="dialog"/);
  assert.match(bottomBar, /aria-expanded=\{live \? collectionsOpen : undefined\}/);
  assert.match(bottomBar, /oncollections/);
  assert.match(bottomBar, /\.center:active\s*\{\s*transform:\s*scale\(0\.94\)/);
});

test("the settings preview draws the real bar and says the center button is fixed", () => {
  assert.match(settings, /<BottomBar items=\{previewItems\} \/>/);
  assert.match(settings, /center button is fixed/i);
});

test("the center bar keeps 44px destination seats on a 320px phone", () => {
  assert.match(bottomBar, /\.item\.on::before\s*\{[^}]*width:\s*min\(52px, 100%\);/);
  const at = bottomBar.indexOf("@media (max-width: 360px)");
  assert.notEqual(at, -1, "the bar needs a narrow-phone geometry rule");
  const narrow = bottomBar.slice(at, bottomBar.indexOf("</style>", at));
  assert.match(narrow, /\.bar\.floating\s*\{[^}]*left:\s*calc\(2px \+ var\(--safe-l\)\);[^}]*right:\s*calc\(2px \+ var\(--safe-r\)\);/);
  assert.match(narrow, /\.bar\s*\{[^}]*padding:\s*2px;[^}]*gap:\s*0;/);
  assert.match(narrow, /\.group\s*\{[^}]*gap:\s*0;/);
  assert.match(narrow, /\.center\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/);
});

test("the phone center button opens the pinned-collections sheet, not a route", () => {
  assert.match(shell, /import Sheet from "\.\/Sheet\.svelte"/);
  assert.match(shell, /let collectionsOpen = \$state\(false\)/);
  assert.match(shell, /<BottomBar[\s\S]*?items=\{bar\}[\s\S]*?collectionsOpen=\{collectionsOpen\}[\s\S]*?oncollections=\{\(\) => \(collectionsOpen = true\)\}/);
  assert.match(shell, /<Sheet open=\{collectionsOpen\} title="Pinned collections" onclose=\{\(\) => \(collectionsOpen = false\)\}>/);
  assert.match(shell, /Collections are hidden while Privacy lock is on\./);
  assert.match(shell, /No collections are pinned to the sidebar yet\./);
  assert.match(shell, /openCollection\(category\.id\)/);
  assert.match(shell, /Open Library<\/button>/);
  assert.ok(
    shell.indexOf("privacy.locked") < shell.indexOf("{#each collections as category", shell.indexOf('<Sheet open={collectionsOpen}')),
    "the privacy lock branch must come before the collection list so names never render while locked",
  );
});

test("leaving the phone presentation closes the collections sheet", () => {
  assert.match(shell, /\$effect\(\(\) => \{\s*if \(device !== "phone"\) collectionsOpen = false;\s*\}\);/);
});
