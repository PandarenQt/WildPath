import assert from "node:assert/strict";
import test from "node:test";
import {clonePlain, finiteNumber, normalizeArray, stringOrNull, uniqueStrings} from "../module/helpers/values.mjs";

test("the shared value readers: nothing stays nothing, and a blank is neither a number nor a text", () => {
  const source = {a: [1, {b: 2}], gone: undefined};
  const copy = clonePlain(source);
  copy.a[1].b = 3;
  assert.deepEqual([source.a[1].b, "gone" in copy, clonePlain(null), clonePlain(undefined)], [2, false, null, undefined]);
  assert.deepEqual([null, "", "x", Infinity, "4.5", 0].map(finiteNumber), [null, null, null, null, 4.5, 0]);
  assert.deepEqual([null, "  ", " a ", 0].map(stringOrNull), [null, null, "a", "0"]);
  assert.deepEqual([null, "a", ["a"]].map(normalizeArray), [[], ["a"], ["a"]]);
  assert.deepEqual([uniqueStrings(["b", 1, "1", null, "", "b"]), uniqueStrings("a"), uniqueStrings(null)], [["b", "1"], ["a"], []]);
});
