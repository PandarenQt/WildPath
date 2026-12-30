import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parseFormula} from "../module/helpers/formula.mjs";
import {optionFacts, summarizeActionDefinition} from "../module/helpers/action-definition-summary.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";

const lang = JSON.parse(readFileSync("lang/en.json", "utf8"));
const localize = key => key.split(".").reduce((node, part) => node?.[part], lang) ?? key;
const source = name => packed("actions", `${name}.json`).system.definition;

test("the item sheet summarizes what a definition does, one line per part", () => {
  assert.deepEqual(summarizeActionDefinition(source("venom-burst"), localize), [
    ["Cost", "Action"], ["Targets", "One creature"], ["Range", "Ranged 30 ft."], ["Save", "Fortitude DC 13"],
    ["Damage", "2d6 Poison"], ["Effects", "Poisoned"]]);
  assert.deepEqual(summarizeActionDefinition(source("burning-ground"), localize).map(([label]) => label),
    ["Cost", "Targets", "Range", "Area", "Damage"]);
  assert.deepEqual(summarizeActionDefinition({costs: {anyOf: [[{capability: "spell-slot.1", amount: 1}],
    [{capability: "spell-slot.2", amount: 1}]]}, summon: {actorRef: "Actor.wolf", count: 2, concentration: true}}, localize), [
    ["Cost", "Level 1 spell slot or Level 2 spell slot"], ["Summon", "Actor.wolf ×2, concentration"]]);
  assert.deepEqual(summarizeActionDefinition({summon: {copyTarget: true}}, localize).at(-1), ["Summon", "a copy of the target ×1"]);
  assert.deepEqual(summarizeActionDefinition({transform: {formFrom: "target"}}, localize).at(-1), ["Transform", "the target's body"]);
  assert.deepEqual(summarizeActionDefinition(null), []);
  // A count that grows (Eldritch Blast's beams by level, a table) is named as damage's expressions are, not "[object Object]".
  const blast = srdItem("eldritch-blast-phbsplEldritchBl").system.definition;
  assert.equal(new Map(summarizeActionDefinition(blast, localize)).get("Targets"), "Several creatures (1 at character level 1, 2 at character level 5, 3 at character level 11, 4 at character level 17)");
  assert.deepEqual(summarizeActionDefinition({longUse: {value: 1, units: "hours"}}, localize), [["Cost", "Free"], ["Time", "1 hour"]]);
});

test("the summary speaks the Builder's words, and names every cost: a spell's slot, a pool, and another way to pay", () => {
  const said = (definition, options) => Object.fromEntries(summarizeActionDefinition(definition, localize, options));
  assert.deepEqual(said(srdItem("fireball-phbsplFireball00").system.definition), {Cost: "Action + Level 3 spell slot or higher", Targets: "Everyone in an area",
    Range: "Ranged 150 ft.", Area: "20 ft. radius", Save: "Agility DC 8 + proficiency bonus + spellcasting modifier", Damage: "8d6 Fire", Choices: "Spell slot"});
  const cost = (costs, pools) => said({costs}, {pools}).Cost;
  assert.equal(cost({allOf: [{capability: "bonus-action", amount: 1}, {capability: "ki", amount: 2}, {capability: "movement", amount: 15}]},
    new Map([["ki", "Focus Points"]])), "Bonus Action + Focus Points ×2 + 15 ft of movement");
  assert.equal(cost({allOf: [{capability: "ki", amount: 1}]}), "ki", "a pool nobody named keeps its id");
  assert.equal(cost({anyOf: [[{capability: "action", amount: 1}], [{capability: "spell-slot.pact", amount: 1}], [{capability: "spell-slot.9", amount: 1}]]}),
    "Action, Pact Magic slot, or Level 9 spell slot");
  const sword = said(srdItem("longsword-phbwepLongsword0").system.definition);
  assert.equal(sword.Attack, "Melee, against Armor Class, proficient");
  assert.equal(said({attack: {type: "ranged", properties: ["two-handed", "odd"]}}).Attack, "Ranged, against Armor Class (Two-handed, odd)");
  assert.equal(said({area: {shape: "cone", size: {value: 15}, persistence: {}}}).Area, "15 ft. cone, lasting");
  assert.equal(said({check: {skill: "sleight-of-hand", dc: {value: 12}}}).Check, "Sleight of Hand DC 12");
  assert.equal(said({check: {ability: "agility", skill: "stealth", contest: {}}}).Check, "Agility (Stealth) against the target's check");
  assert.equal(said({save: {ability: "wits", dc: {valueExpression: {type: "add", terms: [{type: "constant", value: 8}, {type: "constant", value: 4}]}}}}).Save, "Wits DC 12");
  assert.equal(said({damage: [{expression: {type: "context", path: "summon.mod"}, damageType: "force"}]}).Damage, "a formula on the Advanced tab Force");
  assert.equal(said({summon: {actorRef: "Actor.wolf"}}, {creatureName: () => "Wolf"}).Summon, "Wolf ×1");
  const castLevel = {type: "context", path: "castLevel"};
  assert.equal(said({summon: {choiceId: "pick", count: 1, counts: [{actorRef: "a", count: castLevel}, {actorRef: "b", count: castLevel}]}}).Summon, "chosen when used ×spell level");
  assert.equal(said({summon: {choiceId: "pick", count: 1, counts: [{actorRef: "a", count: 4}, {actorRef: "b", count: 1}]}}).Summon, "chosen when used ×4 / 1");
});

test("the summary says how far or where it teleports, and who goes", () => {
  const said = teleport => Object.fromEntries(summarizeActionDefinition({teleport}, localize)).Teleport;
  assert.equal(said({distance: 30}), "30 ft.");
  assert.equal(said({distance: 500, withTargets: true}), "500 ft., with its targets");
  assert.equal(said({to: {marks: ["Harbor", "Tower"], random: true}, who: "targets"}), "Harbor / Tower, one at random, its targets");
});

test("the summary keeps two ways to pay apart from what is always paid, and names a later choice's cost and a pool in a formula", () => {
  const said = (definition, pools) => Object.fromEntries(summarizeActionDefinition(definition, localize, {pools}));
  const action = {allOf: [{capability: "action", amount: 1}]};
  const either = {anyOf: [[{capability: "spell-slot.1", amount: 1}], [{capability: "free-use", amount: 1}]]};
  assert.equal(said({costs: action, configuration: [{id: "slot", cost: either, dependsOn: []}]}, new Map([["free-use", "Free use"]])).Cost,
    "Action + (Level 1 spell slot or Free use)");
  assert.equal(said({configuration: [{id: "slot", cost: either}]}).Cost, "Level 1 spell slot or free-use");
  const later = said({costs: action, configuration: [{id: "a", label: "Smite"}, {id: "b", label: "Prone", cost: {allOf: [{capability: "ki", amount: 2}]}, dependsOn: ["a"]}]});
  assert.deepEqual([later.Cost, later.Choices], ["Action", "Smite, Prone (ki ×2)"]);
  const healing = (text, pools) => said({healing: [{expression: parseFormula(text).expression}]}, pools).Healing;
  assert.equal(healing("4 * resource(prof-staff)", new Map([["prof-staff", "Staff of Power"]])), "4 * Staff of Power left");
  assert.equal(healing("resourcemax(ki) + score(might)"), "ki maximum + Might score");
  assert.equal(healing("(table(level, 1: 1, 5: 2))d8"), "(1 at character level 1, 2 at character level 5)d8");
  assert.equal(healing("table(level(monk), 10: table(level(monk), 1: 2d6, 5: 2d8), else: 0)"),
    "(2d6 at Monk level 1, 2d8 at Monk level 5) at Monk level 10, 0 otherwise");
  assert.equal(said({effects: [{type: "item", item: "held", outcome: "drop"}, {type: "item", item: "granting", outcome: "destroy"}]}).Effects,
    "what the target holds, the item itself");
});

test("a spell a player may choose is told by its school, a weapon by its mastery", () => {
  const facts = name => optionFacts(srdItem(name).system.definition, localize);
  assert.deepEqual(facts("fire-bolt-phbsplFireBolt00"), ["Evocation"]);
  assert.deepEqual(facts("longsword-phbwepLongsword0"), ["Mastery: Sap"]);
  assert.deepEqual(optionFacts(null), []);
});

test("the summary's labels and a free cost are lang keys the sheet localizes", () => {
  // The Builder's own section heading and free-cost hint, so the summary and the sections cannot drift apart.
  assert.deepEqual(summarizeActionDefinition({}), [["WILDPATH.BUILDER.Section.costs", "WILDPATH.BUILDER.Costs.Free"]]);
  assert.deepEqual(summarizeActionDefinition({}, key => `<${key}>`), [["<WILDPATH.BUILDER.Section.costs>", "<WILDPATH.BUILDER.Costs.Free>"]]);
  assert.deepEqual(summarizeActionDefinition({}, localize), [["Cost", "Free"]]);
});
