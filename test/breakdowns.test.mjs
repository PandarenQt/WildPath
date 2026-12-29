import {test} from "node:test";
import assert from "node:assert/strict";
import "./fixtures/foundry-actor-globals.mjs";

const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {armorClassBreakdown, breakdownTooltip, checkBreakdown, passivePerception, passiveScore, recordedAttackParts, recordedDefenseParts, saveBreakdown, spellDcBreakdowns} = await import("../module/helpers/breakdowns.mjs");

const gear = (name, ruleElements=[], modifiers=[]) => ({id: name, uuid: `Actor.hero.Item.${name}`, name, type: "gear",
  system: {active: true, modifiers, ruleElements: ruleElements.map((entry, index) => ({schemaVersion: 1, id: `${name}.${index}`, ...entry}))}});
const bonus = (domains, value) => ({type: "Modifier", data: {domains, ...((typeof value === "number") ? {value} : {valueExpression: value})}});
const armor = (value, extra={}) => ({type: "ArmorClass", data: {value, ...extra}});
const hero = (items=[], system={}) => Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", type: "character",
  effects: [], items, statuses: new Set(), allApplicableEffects: () => [], auraOwners: () => [], system: {details: {level: 5}, defenses: {ac: {value: null}},
    abilities: {agility: {value: 16}, wits: {value: 14}, might: {value: 8}}, skills: {stealth: {proficiency: 2}}, ...system}});
const parts = breakdown => breakdown.parts.map(part => `${part.name} ${part.value}`);

test("Armor Class: the armor, the typed number or the unarmored way, then each bonus by its item's name", () => {
  const shield = gear("Shield", [bonus(["defense.ac"], 2)]);
  const worn = armorClassBreakdown(hero([gear("Chain Mail", [armor(16, {armor: true})]), shield]));
  assert.deepEqual([worn.total, parts(worn)], [18, ["Chain Mail 16", "Shield +2"]]);
  const typed = armorClassBreakdown(hero([shield], {defenses: {ac: {value: 15}}}));
  assert.deepEqual([typed.total, parts(typed)], [17, ["WILDPATH.REASONS.Typed 15", "Shield +2"]]);
  const plain = armorClassBreakdown(hero());
  assert.deepEqual([plain.total, plain.parts.length, plain.parts[0].value], [13, 1, "13"]);
  const bark = armorClassBreakdown(hero([gear("Barkskin", [armor(17, {minimum: true})])]));
  assert.deepEqual([bark.total, parts(bark).at(-1)], [17, "Barkskin ≥ 17"], "a floor that raises it");
  const unneeded = armorClassBreakdown(hero([gear("Barkskin", [armor(17, {minimum: true})]), gear("Plate", [armor(18, {armor: true})])]));
  assert.deepEqual([unneeded.total, parts(unneeded)], [18, ["Plate 18"]], "a floor below it is not a part");
});

test("a save, a check and a skill: ability, proficiency, then each bonus, dice as dice", () => {
  const cloak = gear("Cloak", [bonus(["save"], 1), bonus(["save"], {type: "dice", number: 1, faces: 4})]);
  const save = saveBreakdown(hero([cloak]), "wits");
  assert.deepEqual([save.total, parts(save).slice(1)], [3, ["Cloak +1", "Cloak +1d4"]]);
  assert.equal(save.parts[0].value, "+2");
  const stealth = checkBreakdown(hero(), {skill: "stealth"});
  assert.deepEqual([stealth.total, stealth.parts.map(part => part.value)], [9, ["+3", "+6"]], "its own ability, Expertise");
  assert.deepEqual(checkBreakdown(hero(), {ability: "might"}).parts.map(part => part.value), ["-1"]);
});

test("Passive Perception: 10 and the check bonus, 5 up with Advantage, 5 down with Disadvantage, neither with both", () => {
  const mode = value => gear(value, [{type: "RollMode", data: {domains: ["check.perception"], mode: value}}]);
  const [keen, dulled] = [mode("advantage"), mode("disadvantage")];
  assert.deepEqual([[], [keen], [dulled], [keen, dulled]].map(items => passivePerception(hero(items))), [12, 17, 7, 12]);
  assert.equal(passivePerception(hero([gear("Lens", [bonus(["check.perception"], 3)])], {skills: {perception: {proficiency: 1}}})), 18, "its proficiency and bonuses too");
  assert.equal(passivePerception(hero([gear("Boots", [{type: "RollMode", data: {domains: ["check.stealth"], mode: "advantage"}}])])), 12, "another skill's");
  const watchful = hero([gear("Bell", [bonus(["passive"], 1), bonus(["passive.perception"], 4)])]);
  assert.deepEqual([passivePerception(watchful), passiveScore(watchful, "stealth"), checkBreakdown(watchful, {skill: "perception"}).total], [17, 20, 2], "rules on passive scores leave the roll alone");
});

test("the parts of every number add up to its total", () => {
  const actor = hero([gear("Ring", [bonus(["save", "check", "defense.ac", "dc.spell"], 1)])], {classes: [{spellcasting: {ability: "wits"}}]});
  for ( const breakdown of [armorClassBreakdown(actor), saveBreakdown(actor, "agility"), checkBreakdown(actor, {skill: "stealth"}), ...spellDcBreakdowns(actor)] ) {
    assert.equal(breakdown.parts.reduce((sum, part) => sum + Number(part.value), 0), breakdown.total, parts(breakdown).join(", "));
  }
});

test("a spell save DC for each ability a creature's classes cast with, and none without one", () => {
  const caster = hero([], {classes: [{spellcasting: {ability: "wits"}}, {spellcasting: {ability: "wits"}}, {spellcasting: {ability: "agility"}}, {}]});
  assert.deepEqual(spellDcBreakdowns(caster).map(entry => entry.total), [13, 14]);
  assert.deepEqual(spellDcBreakdowns(hero()), []);
});

test("a breakdown's tooltip escapes the names in it", () => {
  const escape = text => text.replaceAll("<", "&lt;");
  assert.equal(breakdownTooltip({total: 3, parts: [{name: "<b>Ring", value: "+1"}, {name: "KEY", value: "+2"}]},
    {localize: key => (key === "KEY" ? "Proficiency" : key), escape}), "&lt;b>Ring +1<br>Proficiency +2");
});

test("a recorded attack's bonus and Armor Class name their parts from the record alone, and always add up", async () => {
  const {resolveActorAttackStatistic, resolveActorDefense} = await import("../module/helpers/combat-statistics.mjs");
  const recorded = value => JSON.parse(JSON.stringify(value));
  const words = list => list.map(part => `${part.name} ${part.value}`);
  const actor = hero([gear("Bracers", [bonus(["attack"], 1), bonus(["attack"], {type: "dice", number: 1, faces: 4})]), gear("Shield", [bonus(["defense.ac"], 2)]),
    gear("Chain Mail", [armor(16, {armor: true})])]);
  const statistic = recorded(resolveActorAttackStatistic(actor, {statistic: "weapon", type: "melee", ability: "agility", proficient: true}));
  assert.deepEqual(words(recordedAttackParts(statistic)).slice(1), ["WILDPATH.SHEET.SkillProficiency.Label +3", "Bracers +1", "Bracers +1d4"]);
  assert.equal(recordedAttackParts(statistic)[0].value, "+3", "its ability");
  assert.deepEqual(words(recordedAttackParts(statistic, 9)).at(-1), "WILDPATH.REASONS.Other +2", "what the record doesn't name");
  assert.deepEqual(recordedAttackParts(null), []);
  const defense = recorded(resolveActorDefense(actor, "ac"));
  assert.deepEqual(words(recordedDefenseParts({...defense, value: 20}, 2)), ["WILDPATH.REASONS.Base 16", "Shield +2", "WILDPATH.COVER.half +2"]);
  assert.deepEqual(recordedDefenseParts({value: 16, source: {base: 16}}), [], "a base alone explains nothing");
  assert.deepEqual(recordedDefenseParts({value: 14}), [], "nor does a number with no record");
});
