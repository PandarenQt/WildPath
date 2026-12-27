import assert from "node:assert/strict";
import test from "node:test";
import {clonePlain, finiteNumber, normalizeArray, stringOrNull, uniqueStrings, findNonPlainData} from "../module/helpers/values.mjs";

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

test("what plain data can't hold is found with its path; a value seen twice is no circle", () => {
  const shared = {x: 1};
  const circle = {list: [shared, shared]};
  assert.equal(findNonPlainData(circle, "v"), null);
  circle.list.push(circle);
  assert.deepEqual(findNonPlainData(circle, "v"), {path: "v.list.2", reason: "v.list.2 must not contain circular references."});
  assert.equal(findNonPlainData({a: [0, NaN]}, "v").path, "v.a.1");
  assert.equal(findNonPlainData({a: () => 1}, "v", {data: "plain"}).reason, "v.a must be plain, not function.");
  assert.equal(findNonPlainData({a: new Map()}, "v").path, "v.a");
  const bare = {a: Object.create(null), b: undefined};
  assert.deepEqual([findNonPlainData(bare, "v")?.path, findNonPlainData(bare, "v", {nullPrototype: true})], ["v.a", null]);
});
