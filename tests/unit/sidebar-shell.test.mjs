import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../../src/components/AppShell.svelte", import.meta.url), "utf8");
const app = readFileSync(new URL("../../src/App.svelte", import.meta.url), "utf8");

test("sidebar collection highlight follows the shell destination, including library subroutes", () => {
  assert.match(shell, /@const current = active === "library" && libraryMemory\.collection === category\.id/);
  assert.doesNotMatch(shell, /\brouteName\b/, "the shell no longer needs a route-name prop for collections");
  assert.doesNotMatch(app, /<AppShell[^>]*\brouteName=/);
});
