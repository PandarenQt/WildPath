import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// SRD gap push-distance-expression: a push whose feet grow with its user's spellcasting modifier ("up to 5 feet plus a
// number of feet equal to five times your spellcasting ability modifier": Arcane Hand's Forceful Hand) is push.distanceExpression.
// A synthetic save Action in dnd5e's shape, written for these tests.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const shove = (text, options={}) => convertItem({_id: "testForceShove00", name: "Force Shove", type: "feat", img: "icons/svg/wind.svg",
  effects: [], system: {source: SRD, identifier: "force-shove", activation: {type: "bonus"}, range: {}, target: {affects: {}, template: {}},
    description: {value: `<p>${text}</p>`}, activities: {a: {_id: "actShove00000000", type: "save", sort: 0,
      activation: {type: "bonus", override: false}, range: {override: false, units: "ft", value: "5"}, duration: {units: "inst", override: false},
      save: {ability: ["str"], dc: {calculation: "", formula: "15"}}, damage: {onSave: "none", parts: []},
      target: {override: false, prompt: true, template: {}, affects: {count: "1", type: "creature"}}, effects: [], consumption: {targets: []}}}}},
options).items[0];
const fivePlus = (times, mod) => ({type: "add", terms: [{type: "constant", value: 5}, {type: "multiply", terms: [{type: "constant", value: times}, mod]}]});
const TEXT = "It tries to push a Huge or smaller creature within 5 feet of it. The target must succeed on a Strength saving throw, or it "
  + "pushes the target up to 5 feet plus a number of feet equal to five times your spellcasting ability modifier. It moves with the "
  + "target, remaining within 5 feet of it.";

test("\"pushes the target up to 5 feet plus N times your spellcasting ability modifier\" is a push whose feet are worked out", () => {
  assertReads(text => shove(text).system.definition.push, {
    reads: [{name: "five times, Huge", text: TEXT, expected: {distance: 5, distanceExpression: fivePlus(5, {type: "spellcasting-modifier"}),
      maxSize: "huge"}},
    {name: "two times", text: "On a failed save, it pushes the target up to 5 feet plus a number of feet equal to two times your "
      + "spellcasting ability modifier.", expected: {distance: 5, distanceExpression: fivePlus(2, {type: "spellcasting-modifier"})}}],
    misses: [{name: "another number", text: "On a failed save, it pushes the target up to 5 feet plus a number of feet equal to your "
      + "Strength score."},
    {name: "two distances", text: "On a failed save, it pushes the target up to 5 feet plus a number of feet equal to five times your "
      + "spellcasting ability modifier, or it is pushed 20 feet away from you."}]});
});

test("a creature's push by \"your\" modifier is its summoner's (summon.mod); its following the target stays by hand", () => {
  const hand = shove(TEXT, {creature: {name: "Hand", proficiency: 2}});
  // "tries to push a Huge or smaller creature" refuses a Gargantuan target before its save (Q41), as "try to move" does.
  assert.equal(hand.system.definition.targeting.maxSize, "huge");
  assert.equal(shove(TEXT.replace("It tries to push a Huge or smaller creature within 5 feet of it. ", "")).system.definition.targeting.maxSize,
    undefined);
  assert.deepEqual(hand.system.definition.push.distanceExpression, fivePlus(5, {type: "context", path: "summon.mod"}));
  assert.deepEqual(validateActionDefinition(hand.system.definition).errors, []);
  const notes = hand.flags.wildpath.conversion.notes;
  assert.ok(notes.includes("follow-up: \"It moves with the target, remaining within 5 feet of it\" is by hand"), JSON.stringify(notes));
  assert.equal(notes.some(note => /what it does is by hand/.test(note)), false, "its push is no longer by hand");
});
