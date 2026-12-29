import {test} from "node:test";
import assert from "node:assert/strict";
import {ALIGNMENTS, ALIGNMENT_WORDS, alignmentKey, creatureFacts} from "../module/helpers/creature-facts.mjs";
import {bindRelated, evaluatePredicate} from "../module/helpers/predicates.mjs";
import {eligibilityRefusal} from "../module/helpers/refusal-messages.mjs";
import {readFileSync} from "node:fs";
import {convertActor} from "../scripts/content/dnd5e-to-wildpath.mjs";

const PATH = "actor.system.details.alignment";
const being = alignment => ({actor: {system: {details: {alignment}}}});
const is = (value, path=PATH) => ({equals: {path, value}});
const holds = (predicate, context) => evaluatePredicate(predicate, context).ok;

test("an alignment is asked whole or by one of its words", () => {
  assert.deepEqual(["good", "lawful", "lawful good", "evil", "neutral"].map(word => holds(is(word), being("lawful good"))), [true, true, true, false, false]);
  assert.equal(holds(is("neutral"), being("neutral evil")), true);
  assert.equal(holds({oneOf: {path: PATH, values: ["evil", "unaligned"]}}, being("unaligned")), true);
  assert.equal(holds({not: is("good")}, being("chaotic evil")), true);
  const attack = creatureFacts({system: {details: {alignment: "chaotic evil"}}}, "target");
  assert.equal(attack.targetAlignment, "chaotic evil");
  assert.equal(holds(is("evil", "attack.targetAlignment"), {attack}), true);
});

test("an empty alignment meets no question about alignment, its opposite neither", () => {
  for ( const context of [being(""), being(undefined), {}] ) {
    for ( const predicate of [is("good"), {not: is("good")}, {not: {oneOf: {path: PATH, values: ["good", "evil"]}}}, {not: {any: [is("good"), is("evil")]}},
      {not: {all: [is("good"), {all: []}]}}, {not: {not: is("good")}}] ) assert.equal(holds(predicate, context), false, JSON.stringify(predicate));
  }
  assert.equal("targetAlignment" in creatureFacts({system: {details: {alignment: ""}}}, "target"), false);
  // What is sure beside it still answers, in either order.
  const down = {hasCondition: "prone"};
  assert.equal(holds({not: {all: [is("good"), down]}}, being("")), true);
  assert.equal(holds({not: {all: [down, is("good")]}}, being("")), true);
  assert.equal(holds({any: [is("good"), {not: down}]}, being("")), true);
  // Bound early for another creature, it stays unknown.
  const bound = bindRelated({not: {related: {creature: "giver", predicate: is("good")}}}, {related: {giver: being("").actor}});
  assert.equal(holds(bound, being("lawful good")), false);
});

test("each alignment and each word has a name, and a refused target is told the rule", () => {
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const named = key => key.split(".").reduce((at, part) => at?.[part], lang);
  for ( const id of [...ALIGNMENTS, ...ALIGNMENT_WORDS] ) assert.equal(typeof named(alignmentKey(id)), "string", id);
  const i18n = {lang: "en", has: key => Boolean(named(key)), localize: named};
  assert.deepEqual(eligibilityRefusal(is("evil"), () => true, i18n), ["WILDPATH.COMMON.OnlyAlignment", {list: "Evil"}]);
  assert.deepEqual(eligibilityRefusal({not: is("evil")}, () => true, i18n), ["WILDPATH.COMMON.NotAlignment", {list: "Evil"}]);
});

test("a stat block's alignment converts, one that says none or any stays empty", () => {
  const convert = alignment => convertActor({_id: "testCreature0001", name: "Test Imp", type: "npc", items: [], effects: [],
    system: {source: {license: "CC-BY-4.0", rules: "2024"}, details: {cr: 1, type: {value: "fiend"}, alignment}, attributes: {}, abilities: {}, traits: {}}}).actor.system.details.alignment;
  assert.deepEqual(["Lawful Evil", "Typically Neutral", "Unaligned", "", "Any alignment"].map(convert), ["lawful evil", "neutral", "unaligned", undefined, undefined]);
});
