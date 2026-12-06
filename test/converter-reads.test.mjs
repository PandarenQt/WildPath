import {test} from "node:test";
import assert from "node:assert/strict";
import {assertReads} from "./fixtures/converter-reads.mjs";

// A toy read: "deals N" gives N, anything else nothing.
const dealt = text => Number(/deals (\d+)/.exec(text)?.[1]) || null;

test("the converter read fixtures pass a read's positive and negative cases", () => {
  assertReads(dealt, {reads: [{text: "It deals 5 damage.", expected: 5}], misses: [{text: "It deals damage."}]});
  assertReads(text => dealt(text) ? [dealt(text)] : [], {none: [], reads: [{text: "deals 3", expected: [3]}], misses: [{text: "heals 3"}]});
});

test("the converter read fixtures fail a wrong answer, naming the case", () => {
  assert.throws(() => assertReads(dealt, {reads: [{name: "five", text: "deals 5", expected: 6}], misses: [{text: "none"}]}), {message: /^five: /});
  assert.throws(() => assertReads(dealt, {reads: [{text: "deals 5", expected: 5}], misses: [{name: "too wide", text: "deals 7"}]}),
    {message: /^too wide: read 7/});
  assert.throws(() => assertReads(text => dealt(text) ?? [], {none: [], reads: [{text: "deals 1", expected: 1}],
    misses: [{text: "it deals 2 more damage"}]}), {message: /^it deals 2 more damage: /}, "an unnamed case is named by its text");
  assert.throws(() => assertReads(() => undefined, {none: null, reads: [{text: "a", expected: undefined}], misses: [{text: "b"}]}),
    {message: /^b: /}, "an explicit none is matched exactly");
});

test("the converter read fixtures require a positive and a negative case", () => {
  assert.throws(() => assertReads(dealt, {reads: [{text: "deals 5", expected: 5}]}), /one positive and one negative/);
  assert.throws(() => assertReads(dealt, {misses: [{text: "none"}]}), /one positive and one negative/);
});
