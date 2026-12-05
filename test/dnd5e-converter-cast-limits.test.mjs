import {test} from "node:test";
import assert from "node:assert/strict";
import {limitCast} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis F3 (read-only-cast): an item's cast named with a parenthetical "... Only" limit. A spell with one target
// and an effect choice of three resistances, in dnd5e-converted shape; the wording is our own.
const ward = id => ({id: `effect-${id}`, type: "effect", name: `${id} Ward`, ruleElements: []});
const spell = () => ({targeting: {type: "single", required: true, count: 1}, effects: [ward("acid"), ward("lightning"), ward("fire")],
  configuration: [{id: "effect-choice", type: "option", label: "Effect", required: true,
    options: ["acid", "lightning", "fire"].map(id => ({id: `option-${id}`, label: `${id[0].toUpperCase()}${id.slice(1)} Ward`, value: `option-${id}`})),
    effects: [{type: "keepEffect", effectIds: ["effect-acid", "effect-lightning", "effect-fire"],
      keep: {"option-acid": ["effect-acid"], "option-lightning": ["effect-lightning"], "option-fire": ["effect-fire"]}}]}]});
const read = (limit, definition=spell()) => (limitCast(definition, limit)
  ? {eligible: definition.targeting.eligible ?? null, effects: definition.effects.map(effect => effect.id), asked: Boolean(definition.configuration)}
  : null);
const kind = value => ({equals: {path: "actor.system.details.type", value}});
const all = ["effect-acid", "effect-lightning", "effect-fire"];

test("a cast's creature-type limit is its targeting's eligible creature type", () => {
  assertReads(read, {reads: [
    {text: "Affects Beasts Only", expected: {eligible: kind("beast"), effects: all, asked: true}},
    {text: "Fiends Only", expected: {eligible: kind("fiend"), effects: all, asked: true}},
    {text: "Undead or Fiends Only", expected: {eligible: {oneOf: {path: "actor.system.details.type", values: ["undead", "fiend"]}},
      effects: all, asked: true}}],
  misses: [{name: "a place, not a creature type", text: "to layers of the Abyss only"}, {name: "no 'only'", text: "Beasts"},
    {name: "one word not a creature type", text: "Beasts or Statues Only"}]});
  const sighted = spell();
  sighted.targeting.eligible = kind("humanoid");
  assert.deepEqual(read("Beasts Only", sighted).eligible, {all: [kind("humanoid"), kind("beast")]}, "beside an eligible it already has");
});

test("a cast's one-option limit keeps that option's effects and asks nothing", () => {
  assertReads(read, {reads: [
    {text: "Lightning Only", expected: {eligible: null, effects: ["effect-lightning"], asked: false}},
    {text: "fire only", expected: {eligible: null, effects: ["effect-fire"], asked: false}}],
  misses: [{name: "no such option", text: "Thunder Only"}, {name: "no 'only'", text: "Lightning"}]});
  const plain = {targeting: {type: "single"}, effects: [ward("acid")]};
  assert.equal(limitCast(plain, "Acid Only"), false, "no effect choice to narrow");
  assert.deepEqual(plain.effects.map(effect => effect.id), ["effect-acid"]);
});

test("a cast's one-option limit narrows as the engine's keepEffect does: an option without a keep entry, triggers and damage", () => {
  // A choice without a `keep` map keeps the effect named by its option's value.
  const keyless = {targeting: {type: "single"}, effects: [ward("acid"), ward("fire")],
    configuration: [{id: "kind", type: "option", options: ["acid", "fire"].map(id => ({id, label: `${id} Ward`, value: `effect-${id}`})),
      effects: [{type: "keepEffect", effectIds: ["effect-acid", "effect-fire"]}]}]};
  assert.equal(limitCast(keyless, "Fire Only"), true);
  assert.deepEqual(keyless.effects.map(effect => effect.id), ["effect-fire"]);
  assert.equal("damage" in keyless, false, "no damage list added where there was none");
  // Its ids may name a lasting area's triggers and damage components (a glyph's runes, a drawn ray).
  const glyph = {targeting: {type: "area"}, effects: [], damage: [{id: "burn", formula: "1d6"}, {id: "chill", formula: "1d6"}],
    area: {shape: "radial", persistence: {triggers: [{id: "burn", on: ["area.entered"]}, {id: "chill", on: ["area.entered"]}]}},
    configuration: [{id: "rune", type: "select-one", options: ["burn", "chill"].map(id => ({id, label: id, value: id})),
      effects: [{type: "keepEffect", effectIds: ["burn", "chill"]}]}]};
  assert.equal(limitCast(glyph, "Chill Only"), true);
  assert.deepEqual(glyph.area.persistence.triggers.map(trigger => trigger.id), ["chill"]);
  assert.deepEqual(glyph.damage.map(part => part.id), ["chill"]);
  assert.equal(glyph.configuration, undefined, "nothing asked");
});
