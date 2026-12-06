import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, rollModeAdds} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap cluster pre-d20: a roll given Advantage or Disadvantage before its d20 (`rollModeOffer.add`: 2024 Lucky, Tasha's
// Storm Rune). Synthetic documents in dnd5e's shape; the wording is this project's own, shaped as the book rows.
const BOOK = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (_id, type, data={}) => ({_id, type, name: "", sort: 0, activation: {type: "", override: false, condition: ""},
  range: {units: "self", override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: {targets: []}, duration: {units: "inst", override: false}, ...data});
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const document = (name, text, activities={}, effects=[]) => ({_id: id(name), name, type: "feat", img: "icons/svg/item-bag.svg", effects,
  system: {source: BOOK, identifier: name.toLowerCase().replace(/\W+/g, "-"), type: {value: "feat"}, description: {value: text},
    uses: {max: "@prof", recovery: [{period: "lr", type: "recoverAll"}]}, activities}});
const spend = {targets: [{type: "itemUses", value: "1", target: ""}]};
const ALL = ["attack", "check", "save"];
const OWN = "When you roll a d20 for a D20 Test, you can spend 1 Fortune Point to give yourself Advantage on the roll.";
const AGAINST = "When a creature rolls a d20 for an attack roll against you, you can spend 1 Fortune Point to impose Disadvantage on that roll.";
const GATED = "Until the state ends, when another creature you can see within 60 feet of you makes an attack roll, a saving throw, or an"
  + " ability check, you can use your reaction to cause the roll to have advantage or disadvantage.";

test("rollModeAdds: its own roll, an attack on it, or another creature's roll for its Reaction while a state lasts", () => {
  assertReads(rollModeAdds, {reads: [
    {name: "its own", text: `Fortune Points. You have some. Edge. ${OWN}`,
      expected: [{tests: ALL, spends: true, side: "self", add: "advantage"}]},
    {name: "an attack on it", text: AGAINST, expected: [{tests: ["attack"], spends: true, side: "both", targeted: true, add: "disadvantage"}]},
    {name: "both", text: `${OWN} ${AGAINST}`, expected: [{tests: ALL, spends: true, side: "self", add: "advantage"},
      {tests: ["attack"], spends: true, side: "both", targeted: true, add: "disadvantage"}]},
    {name: "while a state lasts", text: `You can enter a foreseeing state for 1 minute. ${GATED}`,
      expected: [{tests: ALL, range: 60, reaction: true, side: "both", others: true, add: ["advantage", "disadvantage"], gated: true}]},
    {name: "a save only, any creature", text: "When a creature you can see makes a saving throw, you can use your reaction to cause the roll"
      + " to have advantage or disadvantage.", expected: [{tests: ["save"], reaction: true, side: "both", add: ["advantage", "disadvantage"]}]}
  ], misses: [
    {name: "a qualifier", text: "When you roll a d20 for a D20 Test, you can spend 1 Fortune Point to give yourself Advantage on the roll if you are"
      + " Bloodied."},
    {name: "an ally", text: "When an ally rolls a d20 for a D20 Test, you can spend 1 Fortune Point to give it Advantage on the roll."},
    {name: "a cancel", text: "When a creature you can see within 60 feet of you is about to roll a d20 with Advantage or Disadvantage, you can take"
      + " a Reaction to prevent the roll from being affected by Advantage and Disadvantage."},
    {name: "a reroll", text: "When you roll a d20 for a D20 Test, you can spend 1 Fortune Point to reroll the die."}
  ]});
});

test("converted: Lucky's two uses are one feature's roll-mode offers from its pool; Storm Rune's waits for its Action's marker", () => {
  const lucky = convertItem(document("Fortunate", `<p>You have Fortune Points equal to your Proficiency Bonus.</p><p>Edge. ${OWN}</p>`
    + `<p>Hinder. ${AGAINST}</p>`, {a: activity("actedge000000000", "utility", {name: "Edge", consumption: spend}),
    b: activity("acthinder0000000", "utility", {name: "Hinder", consumption: spend})}));
  assert.deepEqual([lucky.items.map(item => item.type), lucky.notes], [["feature"], []], "no Action and no by-hand note");
  assert.deepEqual(lucky.items[0].system.ruleElements.map(rule => rule.data.resourceId), ["fortunate"]);
  assert.deepEqual(lucky.items[0].flags.wildpath.rollModeOffer, [{tests: ALL, side: "self", add: "advantage", pool: "fortunate"},
    {tests: ["attack"], side: "both", targeted: true, add: "disadvantage", pool: "fortunate"}]);
  // One sentence is one offer, not a list.
  const edge = convertItem(document("Fortunate", `<p>${OWN}</p>`, {a: activity("actedge000000000", "utility", {name: "Edge", consumption: spend})}));
  assert.deepEqual(edge.items[0].flags.wildpath.rollModeOffer, {tests: ALL, side: "self", add: "advantage", pool: "fortunate"});

  const invoke = (target="self") => ({a: activity("actinvoke0000000", "utility", {name: "Invoke", activation: {type: "bonus", override: false,
    condition: ""}, consumption: spend, target: {override: false, prompt: true, template: {}, affects: {type: target, count: "1"}},
    ...((target === "self") ? {} : {range: {units: "ft", value: "30", override: false}}),
  effects: [{_id: "effForesee000000"}]})});
  const foreseeing = [{_id: "effForesee000000", name: "Foreseeing", type: "base", transfer: false, changes: [], duration: {seconds: 60}, statuses: []}];
  const text = `<p>You can invoke this glyph as a Bonus Action to enter a foreseeing state for 1 minute. ${GATED}</p>`;
  const rune = convertItem(document("Squall Glyph", text, invoke(), foreseeing));
  const [action, offer] = rune.items;
  assert.deepEqual(action.system.definition.effects.map(effect => [effect.name, effect.slug]), [["Foreseeing", "squall-glyph"]]);
  assert.deepEqual(offer.flags.wildpath.rollModeOffer, {tests: ALL, range: 60, reaction: true, side: "both", others: true, add: ["advantage", "disadvantage"],
    whileStatus: "squall-glyph"});
  assert.deepEqual([rune.notes, action.flags.wildpath.conversion.notes], [[], []], "its marker is no longer rules by hand");
  // A marker its Action gives another creature is no state of its own: it stays by hand.
  const other = convertItem(document("Squall Glyph", text, invoke("creature"), foreseeing));
  assert.equal(other.items.some(item => item.flags.wildpath.rollModeOffer), false);
  assert.ok(other.notes.some(note => note.includes("marks its creature only")));
});
