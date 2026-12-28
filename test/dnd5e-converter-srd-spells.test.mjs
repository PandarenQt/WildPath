import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, convertItem, damageTypeLimit, targetTypesOf} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads, SRD, id, spellActivity, valid} from "./fixtures/converter-reads.mjs";

// SRD spell and stat-block wording read into rules. Synthetic documents in dnd5e 6.x's shape (mechanics only).
const effect = (_id, name, data={}) => ({_id, name, statuses: [], changes: [], duration: {}, transfer: false, ...data});
const spell = (name, text, activities, effects=[], system={}) => convertItem({_id: id(name), name, type: "spell", img: "icons/svg/book.svg", effects,
  system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), level: 1, school: "enc", properties: ["vocal"],
    activation: {type: "action"}, range: {value: 60, units: "ft"}, duration: {value: 1, units: "minute"}, target: {affects: {type: "creature", count: 1}, template: {}},
    description: {value: `<p>${text}</p>`}, activities, ...system}});
const definitionOf = (result, name) => (name ? result.items.find(item => item.name === name) : result.items[0]).system.definition;
const save = {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}};
const creature = (name, items, system={}) => convertActor({_id: id(name), name, type: "npc", items, system: {source: SRD, details: {cr: 1},
  abilities: {str: {value: 15}}, attributes: {hp: {max: 10}, movement: {walk: "30"}, ac: {calc: "natural", flat: 12}}, traits: {size: "med"}, ...system}});
const type = value => ({equals: {path: "actor.system.details.type", value}});

test("a spell's opening words limit its targets by creature type and size, not a clause about a type", () => {
  assertReads(text => { const read = targetTypesOf(text); return read.length ? read : null; }, {reads: [
    {text: "Choose a Humanoid that you can see within range. The target must save.", expected: [type("humanoid")]},
    {text: "Target a Beast that you can see within range.", expected: [type("beast")]},
    {text: "One Beast you can see within range must succeed", expected: [type("beast")]},
    {text: "A Tiny Beast of your choice that you can see within range must succeed", expected: [type("beast"), {equals: {path: "size", value: "tiny"}}]},
    {text: "Each Humanoid in a 20-foot-radius Sphere centered on a point must succeed", expected: [type("humanoid")]},
    {text: "You attempt to bind a Celestial, an Elemental, a Fey, or a Fiend to your service.",
      expected: [{oneOf: {path: "actor.system.details.type", values: ["celestial", "elemental", "fey", "fiend"]}}]}
  ], misses: [
    {text: "Choose a creature that you can see within range."},
    {text: "A Plant creature automatically fails the save."},
    {text: "A Humanoid killed by this spell rises as a Zombie."},
    {text: "Each creature in a 20-foot-radius Sphere must save. A Construct has Disadvantage on the save."}
  ]});
  const hold = definitionOf(spell("Test Hold", "Choose a Humanoid that you can see within range. The target must succeed on a Wisdom saving throw or have the "
    + "Paralyzed condition for the duration.", {a: spellActivity("act1", "save", {save, effects: [{_id: "eff1"}]})}, [effect("eff1", "Held", {statuses: ["paralyzed"]})]));
  assert.deepEqual(hold.targeting.eligible, {all: [{equals: {path: "seenBySource", value: true}}, type("humanoid")]});
  valid(hold);
});

test("damage only some creature types take is limited to them", () => {
  const some = {oneOf: {path: "actor.system.details.type", values: ["fiend", "undead"]}};
  assertReads(damageTypeLimit, {reads: [
    {text: "must save or take 2d8 Radiant damage if it is a Fiend or an Undead.", expected: some},
    {text: "The target takes 8d10 Psychic damage if it isn't a Fiend, and it has", expected: {not: {oneOf: {path: "actor.system.details.type", values: ["fiend"]}}}}
  ], misses: [{text: "takes 2d8 Radiant damage."}, {text: "takes 2d8 Radiant damage if it is in the area."}]});
  const water = definitionOf(spell("Test Water", "The target must succeed on a Dexterity saving throw or take 2d8 Radiant damage if it is a Fiend or an Undead.",
    {a: spellActivity("act1", "save", {save, damage: {onSave: "none", parts: [{number: 2, denomination: 8, types: ["radiant"]}]}})}));
  assert.deepEqual(water.damage[0].predicate, some);
  valid(water);
});

test("a grapple's escape DC is its creature's looked-up skill, a save's own DC when its text names none, else noted", () => {
  const bite = text => ({_id: id("Bite"), name: "Bite", type: "weapon", effects: [effect("eff1", "Grappled", {statuses: ["grappled"]})],
    system: {source: SRD, identifier: "bite", type: {value: "natural"}, damage: {base: {number: 1, denomination: 6, types: ["piercing"]}}, range: {reach: 5},
      description: {value: `<p>${text}</p>`}, activities: {a: spellActivity("act1", "attack", {attack: {ability: "str", type: {value: "melee", classification: "weapon"}},
        damage: {includeBase: true, parts: []}, effects: [{_id: "eff1"}]})}}});
  const toad = creature("Test Toad", [bite("It has the Grappled condition (escape DC [[lookup @skills.ath.passive]]).")]);
  assert.equal(toad.actor.items.find(item => item.name === "Bite").system.definition.effects[0].metadata.escapeDC, 12);
  const unread = creature("Test Toad", [bite("It has the Grappled condition (escape DC as the GM says).")]);
  assert.ok(unread.notes.some(note => note.includes("escape: its DC is by hand")));
  const shove = definitionOf(spell("Test Grapple", "Unarmed Strike Rules", {a: spellActivity("act1", "save", {save, effects: [{_id: "eff1"}]})},
    [effect("eff1", "Grappled", {statuses: ["grappled"]})]));
  assert.equal(shove.effects[0].metadata.escapeDC, "save");
});
