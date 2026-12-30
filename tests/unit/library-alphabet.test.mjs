import assert from "node:assert/strict";
import { test } from "node:test";
import { alphabetIndex } from "../../src/lib/library/alphabet.ts";

test("the index keeps only the first visible position, folding accented letters", () => {
  const letters = alphabetIndex(["42", "alpha", "Apple", "Éclair", "東京"].map(title => ({title})), false);
  assert.equal(letters.length, 27);
  assert.deepEqual(letters.filter(stop => stop.index !== undefined), [
    {letter: "#", index: 0}, {letter: "A", index: 1}, {letter: "E", index: 3},
  ]);
});

test("descending order follows the already sorted title list, including virtual rows", () => {
  const rows = Array.from({length: 5000}, (_, i) => ({title: i < 4200 ? "Zulu" : "Alpha"}));
  const letters = alphabetIndex(rows, true);
  assert.equal(letters.length, 26);
  assert.deepEqual(letters[0], {letter: "Z", index: 0});
  assert.deepEqual(letters.at(-1), {letter: "A", index: 4200});
});
