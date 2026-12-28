import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {optionFacts, summarizeActionDefinition} from "../module/helpers/action-definition-summary.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";

const lang = JSON.parse(readFileSync("lang/en.json", "utf8"));
const localize = key => key.split(".").reduce((node, part) => node?.[part], lang) ?? key;
const source = name => packed("actions", `${name}.json`).system.definition;

test("the item sheet summarizes what a definition does, one line per part", () => {
  assert.deepEqual(summarizeActionDefinition(source("venom-burst"), localize), [
    ["Cost", "1 action"], ["Targets", "single (1)"], ["Range", "ranged 30 ft"], ["Save", "fortitude DC 13"],
    ["Damage", "2d6 poison"], ["Effects", "poisoned"]]);
  assert.deepEqual(summarizeActionDefinition(source("burning-ground"), localize).map(([label]) => label),
    ["Cost", "Targets", "Range", "Area", "Damage"]);
  assert.deepEqual(summarizeActionDefinition({costs: {anyOf: [[{capability: "spell-slot.1", amount: 1}],
    [{capability: "spell-slot.2", amount: 1}]]}, summon: {actorRef: "Actor.wolf", count: 2, concentration: true}}, localize), [
    ["Cost", "1 spell-slot.1 or 1 spell-slot.2"], ["Summon", "Actor.wolf ×2, concentration"]]);
  assert.deepEqual(summarizeActionDefinition({summon: {copyTarget: true}}, localize).at(-1), ["Summon", "copy of target ×1"]);
  assert.deepEqual(summarizeActionDefinition({transform: {formFrom: "target"}}, localize).at(-1), ["Transform", "body of target"]);
  assert.deepEqual(summarizeActionDefinition(null), []);
  // A count that grows (Eldritch Blast's beams by level, a table) is named as damage's expressions are, not "[object Object]".
  const blast = srdItem("eldritch-blast-phbsplEldritchBl").system.definition;
  assert.equal(new Map(summarizeActionDefinition(blast, localize)).get("Targets"), "multiple (table(level, 1: 1, 5: 2, 11: 3, 17: 4))");
  assert.deepEqual(summarizeActionDefinition({longUse: {value: 1, units: "hours"}}, localize), [["Cost", "Free"], ["Time", "1 hour"]]);
});

test("what a player choosing a spell or a weapon to master sees at a glance", () => {
  const facts = name => optionFacts(srdItem(name).system.definition, localize);
  assert.deepEqual(facts("fire-bolt-phbsplFireBolt00"), ["Evocation", "Cost: 1 action", "Range: ranged 120 ft", "Damage: 1d10 fire"]);
  assert.deepEqual(facts("burning-hands-phbsplBurningHan"), ["Evocation", "Cost: 1 action", "Range: self", "Area: cone 15 ft", "Save: agility", "Damage: 3d6 fire"]);
  assert.deepEqual(facts("longsword-phbwepLongsword0"), ["Mastery: Sap", "Cost: 1 action", "Range: reach 5 ft", "Damage: 1d8 slashing"]);
  assert.deepEqual(optionFacts(null), []);
});

test("the summary's labels and a free cost are lang keys the sheet localizes", () => {
  // The Builder's own section heading and free-cost hint, so the summary and the sections cannot drift apart.
  assert.deepEqual(summarizeActionDefinition({}), [["WILDPATH.BUILDER.Section.costs", "WILDPATH.BUILDER.Costs.Free"]]);
  assert.deepEqual(summarizeActionDefinition({}, key => `<${key}>`), [["<WILDPATH.BUILDER.Section.costs>", "<WILDPATH.BUILDER.Costs.Free>"]]);
  assert.deepEqual(summarizeActionDefinition({}, localize), [["Cost", "Free"]]);
});
