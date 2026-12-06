import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, missOnFailedSave} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap cluster p-certain-miss: a stat block reaction whose save, made by the attacker, turns its hit into a miss (the 2024
// Goblin Hexer's Jinx). Synthetic documents in dnd5e's shape; the wording is this project's own, shaped as the book row.
const SEES = {equals: {path: "toSource.{self}.sees", value: true}};
const read = (seen) => ({event: "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}", notSourceTokenId: "{self}"},
  ...(seen ? {triggerPredicate: SEES} : {}), missesOnFailedSave: true});

test("missOnFailedSave: a hit on itself the attacker's failed save makes a miss", () => {
  assertReads(missOnFailedSave, {reads: [
    {name: "seen attacker, lookups read", text: "Trigger: A creature it can see hits it with an attack roll. Response—Wisdom Saving Throw: DC it,"
      + " the triggering creature. Failure: The attack misses instead.", expected: read(true)},
    {name: "any attacker, named creature", text: "Trigger: A creature hits the hedge witch with an attack roll. Response - Charisma Saving"
      + " Throw: DC 12, the triggering creature. Failure: The attack misses instead.", expected: read(false)}
  ], misses: [
    {name: "a save with another failure", text: "Trigger: A creature it can see hits it with an attack roll. Response—Wisdom Saving Throw:"
      + " DC it, the triggering creature. Failure: The triggering creature has the Frightened condition."},
    {name: "an ally hit, not itself", text: "Trigger: A creature hits an ally within 5 feet of it with an attack roll. Response—Wisdom Saving"
      + " Throw: DC it, the triggering creature. Failure: The attack misses instead."},
    {name: "a miss without a save", text: "Trigger: A creature hits it with an attack roll. Response: The attack misses instead."}
  ]});
});

const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const hexer = text => ({_id: "testHexer0000001", name: "Test Hexer", type: "npc", system: {source: SRD, details: {cr: 1},
  abilities: {wis: {value: 14}}, attributes: {hp: {max: 20}, movement: {walk: "30"}}, traits: {size: "sm"}},
items: [{_id: "testHex000000001", name: "Test Hex", type: "feat", system: {source: SRD, description: {value: `<p>${text}</p>`},
  activities: {a: {_id: "actHex0000000001", type: "save", sort: 0, activation: {type: "reaction", override: false},
    range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []},
    save: {ability: ["wis"], dc: {calculation: "", formula: "13"}}, damage: {onSave: "none", parts: []}}}}}]});

const HEX = "<em>Trigger:</em> A creature the [[lookup @name lowercase]] can see hits it with an attack roll. <em>Response—Wisdom Saving"
  + " Throw:</em> DC [[lookup @save.dc.value activity=actHex0000000001]], the triggering creature. <em>Failure:</em> The attack misses instead.";

test("a Jinx-shaped reaction: the attacker saves, and its failure makes the hit on the reactor a certain miss; nothing by hand", () => {
  const item = convertActor(hexer(HEX)).actor.items.find(entry => entry.name === "Test Hex");
  const {definition} = item.system;
  assert.deepEqual([definition.range, definition.targeting, definition.rider, definition.save.ability],
    [{type: "special"}, {type: "single", required: true, count: 1},
      {missChance: {dice: {type: "constant", value: 1}, atLeast: 1}, saveOutcomePolicy: "failure"}, "wits"]);
  const trigger = item.system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual([trigger.event, trigger.match, trigger.triggerPredicate], ["attack.hit",
    {phase: "interrupt", targetTokenId: "{self}", notSourceTokenId: "{self}"}, SEES]);
  assert.deepEqual(item.flags.wildpath.conversion.notes, []);
  assert.equal(validateActionDefinition(definition).ok, true);
  // Another failure keeps its save by hand and gets no rider.
  const other = convertActor(hexer(HEX.replace("The attack misses instead.", "The triggering creature drops what it holds.")))
    .actor.items.find(entry => entry.name === "Test Hex");
  assert.equal(other.system.definition.rider, undefined);
  assert.ok(other.flags.wildpath.conversion.notes.some(note => note.startsWith("rolled (save)")), other.flags.wildpath.conversion.notes.join("; "));
});
