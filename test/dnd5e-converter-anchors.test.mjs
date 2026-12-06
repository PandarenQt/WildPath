import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {aroundTargetFeet, convertItem, firstTargetWithin} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {castLevelChoices} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

// Gap-analysis framework 5 (F5d), first slice: anchors. A burst centred on its Action's target (Ice Knife), targets measured
// from the first target (Chain Lightning), a reaction measuring to a placed area (Robe of Eyes' Daylight, wave E B14).
// Synthetic documents in dnd5e 6.x's shape (mechanics only); the SRD's wording, else wording of our own.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "action", override: false, condition: ""},
  range: {units: "ft", value: "60", override: false}, target: {override: false, prompt: true, template: {}, affects: {type: "creature", count: "1"}},
  effects: [], consumption: {targets: [], spellSlot: true}, duration: {units: "inst", override: false}, ...data});
const spell = (name, text, activities) => convertItem({_id: id(name), name, type: "spell", img: "icons/svg/fire.svg", effects: [],
  system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), level: 1, school: "con", properties: ["somatic"],
    preparation: {mode: "prepared"}, activation: {type: "action", condition: ""}, duration: {value: "", units: "inst"},
    range: {units: "ft", value: "60"}, target: {affects: {type: "creature", count: "1"}, template: {}}, description: {value: text}, activities}});
const ICE = "<p>You create a shard of ice and fling it at one creature within range. Make a ranged spell attack against the target. On a"
  + " hit, the target takes 1d10 Piercing damage. Hit or miss, the shard then explodes. The target and each creature within 5 feet of it"
  + " must succeed on a Dexterity saving throw or take 2d6 Cold damage.</p>";
const shard = (text=ICE) => spell("Frost Shard", text, {
  a: activity("a", "attack", {attack: {type: {value: "ranged", classification: "spell"}}, damage: {includeBase: true, parts: [{number: 1,
    denomination: 10, bonus: "", types: ["piercing"], custom: {enabled: false, formula: ""}, scaling: {mode: "", number: null, formula: ""}}]}}),
  b: activity("b", "save", {name: "Shard Explosion", activation: {type: "", override: true, condition: ""},
    consumption: {targets: [], spellSlot: false}, target: {override: true, prompt: true, template: {type: "radius", size: "5", units: "ft"},
      affects: {type: "creature"}}, save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}},
    damage: {onSave: "none", parts: [{number: 2, denomination: 6, bonus: "", types: ["cold"], custom: {enabled: false, formula: ""},
      scaling: {mode: "whole", number: 1, formula: ""}}]}})});

test("aroundTargetFeet reads an Emanation centred on its Action's target, and nothing around anything else", () => {
  assertReads(aroundTargetFeet, {reads: [
    {name: "Ice Knife (SRD)", text: "Hit or miss, the shard then explodes. The target and each creature within 5 feet of it must succeed", expected: 5},
    {name: "our own wording", text: "Then each creature within 10 feet of the target makes a Wisdom saving throw.", expected: 10}
  ], misses: [
    {name: "around its user", text: "Each creature within 5 feet of you must succeed on a Dexterity saving throw."},
    {name: "one picked near the target", text: "One creature within 5 feet of the target takes 1d8 Fire damage."},
    {name: "around 'it' alone (a death burst)", text: "When it dies, each creature within 10 feet of it takes 2d6 Fire damage."},
    {name: "only on a hit (its Trigger would burst on a miss too)", text: "On a hit, each creature within 5 feet of the target takes 1d6"
      + " Thunder damage."},
    {name: "only if the attack hits", text: "If the attack hits, the target and each creature within 5 feet of it is pushed back."}
  ]});
});

test("firstTargetWithin reads targets measured from the first target, and no other distance", () => {
  assertReads(firstTargetWithin, {reads: [
    {name: "Chain Lightning (SRD)", text: "Three bolts then leap from that target to as many as three other targets of your choice, each of"
      + " which must be within 30 feet of the first target.", expected: {anchor: "first-target", feet: 30}},
    {name: "our own wording", text: "Pick up to two more creatures within 10 feet of the first target.", expected: {anchor: "first-target", feet: 10}}
  ], misses: [
    {name: "from its user", text: "Choose up to three creatures within 30 feet of you."},
    {name: "from the target", text: "Another creature within 5 feet of the target takes 1d8 Fire damage."}
  ]});
});

test("a passive save bursting around its own attack's target is an action.completed Trigger anchored on that target (Ice Knife)", () => {
  const {items, notes} = shard();
  const [action] = items;
  const burst = action.system.ruleElements.find(rule => rule.type === "Trigger");
  assert.deepEqual([burst.data.event, burst.data.match, burst.data.around], ["action.completed", {tagsAll: ["spell:frost-shard"]},
    {radius: 5, anchor: "trigger-target"}]);
  const {action: own} = burst.data;
  assert.deepEqual([own.costs, own.tags, own.save.ability, own.damage[0].damageType, own.damage[0].saveOutcomePolicy],
    [{allOf: []}, ["spell", "component:none"], "agility", "cold", {success: "none", failure: "full"}],
    "free, part of its cast (never countered on its own), a Dexterity save or 2d6 Cold");
  assert.deepEqual([own.configuration[0].id, own.configuration[0].fromCast, own.configuration[0].options.map(option => option.value)],
    ["cast-level", true, [1, 2, 3, 4, 5, 6, 7, 8, 9]], "1d6 more per level above, at the level of the cast it follows");
  assert.deepEqual(validateActionDefinition(own).errors, []);
  assert.equal(evaluateRuleElement(burst).ok, true);
  assert.equal(notes.some(note => /Shard Explosion" is passive/.test(note)), false, "no longer by hand");
  assert.equal(notes.some(note => note.startsWith("upcast:") && note.includes("burst")), false, "its level is its Item's last cast's (castLevelChoices)");
  // The Action the authority builds for it names no spell; the level is its Trigger's Item's last cast (a PC's level 3: 4d6).
  const built = {id: own.id, type: "action", system: {definition: own}};
  const cast = level => ({flags: {wildpath: {castLevels: {[action.flags.wildpath.source.id]: level}}}});
  assert.deepEqual(castLevelChoices(own, built, cast(3), action), {"cast-level": 3});
  assert.deepEqual(castLevelChoices(own, built, cast(3)), {"cast-level": 1}, "without its Item: the spell's own level");
  assert.deepEqual(castLevelChoices(own, built, {flags: {}}, action), {"cast-level": 1}, "never cast: its own level");
  // Without the target in its wording it stays by hand, as before.
  const plain = shard(ICE.replace("The target and each creature within 5 feet of it", "Each creature within 5 feet of you"));
  assert.equal(plain.items[0].system.ruleElements.some(rule => rule.type === "Trigger"), false);
  assert.equal(plain.notes.some(note => /Shard Explosion" is passive or triggered/.test(note)), true);
  // One that bursts only on a hit is left by hand too, never bursting on a miss.
  const onHit = shard(ICE.replace("Hit or miss, the shard then explodes.", "").replace("must succeed", "on a hit must succeed"));
  assert.equal(onHit.items[0].system.ruleElements.some(rule => rule.type === "Trigger"), false);
});

const pack = (folder, prefix) => JSON.parse(fs.readFileSync(`packs/_source/${folder}/${fs.readdirSync(`packs/_source/${folder}`)
  .find(file => file.startsWith(prefix))}`, "utf8"));

test("the SRD packs: the silver dragons' Ice Knife bursts at their cast level, Chain Lightning leaps from its first target, and the Robe of Eyes answers Daylight", () => {
  const knife = dragon => pack("srd-creatures", dragon).items.find(item => item.name === "Ice Knife");
  const levels = dragon => knife(dragon).system.ruleElements.find(rule => rule.id === "burst-shard-explosion").data.action.configuration[0]
    .options.map(option => option.value);
  assert.deepEqual(levels("adult-silver-dragon-"), [1, 2, 3, 4, 5, 6, 7, 8, 9], "the adult's at the spell's own level, the lowest");
  assert.deepEqual(levels("ancient-silver-dragon-"), [2], "the ancient's level 2 version: 3d6");
  assert.equal(knife("ancient-silver-dragon-").flags.wildpath.conversion.notes.some(note => note.startsWith("upcast: its burst")), false);
  for ( const prefix of ["chain-lightning-", "air-ring-of-elemental-command-chain-lightning-"] ) {
    assert.deepEqual(pack("srd-items", prefix).system.definition.targeting.within, {anchor: "first-target", feet: 30}, prefix);
  }
  const robe = pack("srd-items", "robe-of-eyes-").system.ruleElements.find(rule => rule.id === "robe-of-eyes-daylight");
  assert.deepEqual([robe.data.match, robe.data.triggerPredicate, robe.data.action.effects[0].metadata.repeatSave.dc],
    [{phase: "interrupt", tagsAll: ["spell:daylight"]}, {atMost: {path: "toArea.{self}.distance", value: 5}}, 15]);
  const own = pack("srd-items", "robe-of-eyes-").system.ruleElements.find(rule => rule.id === "robe-of-eyes-daylight-own");
  assert.deepEqual(own.data.match, {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["spell:daylight"]}, "its wearer's own Daylight");
});
