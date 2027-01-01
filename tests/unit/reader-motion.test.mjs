import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  HOLD_FLIP_DELAY_MS,
  HOLD_FLIP_MAX_PAGES_PER_SECOND,
  HOLD_FLIP_RAMP_MS,
  HOLD_FLIP_START_PAGES_PER_SECOND,
  holdFlipSpeed,
  pageTurnEnabled,
} from "../../src/lib/reader-motion.ts";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");

test("hold-to-flip waits, starts slow, then eases up to its cap", () => {
  assert.equal(holdFlipSpeed(-10), 0);
  assert.equal(holdFlipSpeed(HOLD_FLIP_DELAY_MS - 1), 0);
  assert.equal(holdFlipSpeed(HOLD_FLIP_DELAY_MS), HOLD_FLIP_START_PAGES_PER_SECOND);
  const early = holdFlipSpeed(HOLD_FLIP_DELAY_MS + HOLD_FLIP_RAMP_MS * 0.5);
  const late = holdFlipSpeed(HOLD_FLIP_DELAY_MS + HOLD_FLIP_RAMP_MS * 0.8);
  assert.ok(early > HOLD_FLIP_START_PAGES_PER_SECOND);
  assert.ok(late > early, "the long press keeps speeding up");
  assert.ok(late < HOLD_FLIP_MAX_PAGES_PER_SECOND);
  assert.equal(holdFlipSpeed(HOLD_FLIP_DELAY_MS + HOLD_FLIP_RAMP_MS), HOLD_FLIP_MAX_PAGES_PER_SECOND);
  assert.equal(holdFlipSpeed(HOLD_FLIP_DELAY_MS + HOLD_FLIP_RAMP_MS * 4), HOLD_FLIP_MAX_PAGES_PER_SECOND);
});

test("page-turn animation is opt-in, vertical/duo only, and reduced-motion safe", () => {
  assert.equal(pageTurnEnabled("vertical", false, false, false), false);
  assert.equal(pageTurnEnabled("vertical", false, true, false), true);
  assert.equal(pageTurnEnabled("duo", true, true, false), true);
  assert.equal(pageTurnEnabled("duo", false, true, false), false);
  assert.equal(pageTurnEnabled("paged", false, true, false), false);
  assert.equal(pageTurnEnabled("vertical", false, true, true), false);
});

test("the reader wires the page-turn setting, the CSS leaf, and the fallback path", () => {
  const settings = read("src/state/settings.svelte.ts");
  const reader = read("src/views/Reader.svelte");
  const overlay = read("src/components/PageTurnOverlay.svelte");
  const viewSettings = read("src/views/Settings.svelte");
  assert.match(settings, /readerPageTurn: boolean/);
  assert.match(settings, /readerPageTurn = \$state\(false\)/);
  assert.match(settings, /read<unknown>\("readerPageTurn", false\)/);
  assert.match(flat(reader), /import PageTurnOverlay from "\.\.\/components\/PageTurnOverlay\.svelte"/);
  assert.match(flat(reader), /<PageTurnOverlay turn=\{turning\} active=\{turningActive\} ondone=\{finishTurn\} \/>/);
  assert.match(flat(reader), /if \(animateStep\(next, delta\)\) return;/);
  assert.match(flat(reader), /scrollToPage\(next, "instant"\)/);
  assert.match(flat(reader), /pageTurnEnabled\(settings\.readerMode, duo, settings\.readerPageTurn, prefersReducedMotion\(\)\)/);
  assert.match(flat(reader), /kind: "single"/);
  assert.match(flat(reader), /kind: "duo"/);
  assert.match(flat(overlay), /perspective: 1200px/);
  assert.match(flat(overlay), /rotateY\(-180deg\)/);
  assert.match(flat(overlay), /cubic-bezier\(0\.645, 0\.045, 0\.355, 1\)/);
  assert.match(flat(overlay), /backface-visibility: hidden/);
  assert.match(flat(reader), /symbol="pageTurn"/);
  assert.match(flat(viewSettings), /symbol="pageTurn"/);
});

test("hold-to-flip uses tap zones, cancels on movement/release, and stops at chapter ends", () => {
  const reader = flat(read("src/views/Reader.svelte"));
  assert.match(reader, /startHold\(event\.pointerId, event\.clientX, event\.clientY/);
  assert.match(reader, /holdCarry \+= holdFlipSpeed\(now - holdStartAt\)/);
  assert.match(reader, /Math\.hypot\(event\.clientX - holdStartX, event\.clientY - holdStartY\) > 10/);
  assert.match(reader, /if \(after === before\) \{ holdActive = false; return; \}/);
  assert.match(reader, /const engaged = holdEngaged;[\s\S]{0,180}if \(engaged\) \{[\s\S]{0,80}tap\.up\(event\.pointerId, event\.clientX, event\.clientY\); return;/);
  assert.match(reader, /onpointermove=\{\(event\) => surfaceMove\(event\)\}/);
  assert.match(reader, /cancelHold\(\);/);
});
