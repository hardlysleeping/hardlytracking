import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  closeSheetOnEscape,
  markSheetOpen,
  rememberFocus,
  sheetOpen,
} from "../../src/lib/sheet.ts";

test("an open sheet suppresses page shortcuts until every sheet releases", () => {
  assert.equal(sheetOpen(), false);
  const release = markSheetOpen();
  assert.equal(sheetOpen(), true);
  const second = markSheetOpen();
  assert.equal(sheetOpen(), true);
  release();
  release();
  assert.equal(sheetOpen(), true, "release is idempotent and waits for the other sheet");
  second();
  assert.equal(sheetOpen(), false);
});

test("Escape is claimed in capture phase before page shortcuts see it", () => {
  let listener = null;
  let capture = null;
  let removed = false;
  const target = {
    addEventListener(type, fn, options) {
      assert.equal(type, "keydown");
      listener = fn;
      capture = options;
    },
    removeEventListener(type, fn, options) {
      assert.equal(type, "keydown");
      assert.equal(fn, listener);
      assert.equal(options, capture);
      removed = true;
    },
  };

  let closed = 0;
  const release = closeSheetOnEscape(target, () => {
    closed++;
  });
  assert.equal(capture, true, "the listener runs before Reader's bubble-phase shortcuts");

  let prevented = false;
  let stopped = false;
  listener({
    key: "Escape",
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  });
  assert.equal(closed, 1);
  assert.equal(prevented, true);
  assert.equal(stopped, true);

  let otherPrevented = false;
  let otherStopped = false;
  listener({
    key: "ArrowRight",
    preventDefault: () => {
      otherPrevented = true;
    },
    stopPropagation: () => {
      otherStopped = true;
    },
  });
  assert.equal(closed, 1, "other keys belong to the sheet's own controls");
  assert.equal(otherPrevented, false);
  assert.equal(otherStopped, false);

  release();
  assert.equal(removed, true);
});

test("focus returns to the opener only while it is still in the document", () => {
  const opener = {
    isConnected: true,
    focused: 0,
    focus() {
      this.focused++;
    },
  };
  rememberFocus({ activeElement: opener })();
  assert.equal(opener.focused, 1);
  opener.isConnected = false;
  rememberFocus({ activeElement: opener })();
  assert.equal(opener.focused, 1, "a removed opener is not refocused");
});

test("Sheet wires the overlay guard, capture Escape and focus restoration", () => {
  const sheet = readFileSync(new URL("../../src/components/Sheet.svelte", import.meta.url), "utf8");
  assert.match(sheet, /import \{[^}]*\bcloseSheetOnEscape\b[^}]*\bmarkSheetOpen\b[^}]*\brememberFocus\b[^}]*\} from "\.\.\/lib\/sheet"/);
  assert.match(sheet, /const releaseSheet = markSheetOpen\(\)/);
  assert.match(sheet, /const releaseEscape = closeSheetOnEscape\(window, onclose\)/);
  assert.match(sheet, /const restoreFocus = rememberFocus\(document\)/);
  assert.match(sheet, /releaseEscape\(\);/);
  assert.match(sheet, /releaseSheet\(\);/);
  assert.match(sheet, /restoreFocus\(\);/);
});

test("Reader ignores its page shortcuts while any sheet is open", () => {
  const reader = readFileSync(new URL("../../src/views/Reader.svelte", import.meta.url), "utf8");
  assert.match(reader, /import \{[^}]*\bsheetOpen\b[^}]*\} from "\.\.\/lib\/sheet"/);
  assert.match(reader, /if \(settingsOpen \|\| sheetOpen\(\)\) return;/);
});
