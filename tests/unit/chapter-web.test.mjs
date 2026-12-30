import { test } from "node:test";
import assert from "node:assert/strict";
import { chapterWebUrl } from "../../src/lib/external.ts";

test("open a restored BatCave chapter before installing the source", () => {
  assert.equal(chapterWebUrl("dalvik:ch:7422099479605463706:/reader/1/2", []), "https://batcave.biz/reader/1/2");
});
test("only resolve web chapters within the matching source", () => {
  const sources = [{id:"dalvik:src:1",baseUrl:"https://example.org"}];
  const resolve = path => chapterWebUrl("dalvik:ch:1:" + path, sources);
  assert.equal(resolve("/chapter/1?a=b"), "https://example.org/chapter/1?a=b");
  for (const path of ["//other.org", "/\\other.org", "javascript:alert(1)", "https://user@example.org/", "https://other.org/", "42"]) {
    assert.equal(resolve(path), null);
  }
});
