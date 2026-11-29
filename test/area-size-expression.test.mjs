import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, scaleTables} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {actionDefinitionFromItem, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Wave E A20 (area-scale): an area whose size grows with its creature (a subclass scale on its class level), kept as a
// ValueExpression and worked out for the Action's creature whenever its definition is read. Synthetic documents in
// dnd5e's shape, written for these tests.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const scales = scaleTables([{type: "subclass", name: "Circle of Tides", system: {identifier: "tide", classIdentifier: "druid",
  advancement: {x: {type: "ScaleValue", title: "Surge Reach", configuration: {identifier: "surge-reach", type: "distance",
    scale: {3: {value: 5}, 6: {value: 10}}}}}}}]);
const surge = (text, {size="@scale.tide.surge-reach", type="radius", units="self"}={}) => convertItem({_id: "testTideSurge000", name: "Tide Surge",
  type: "feat", img: "icons/svg/water.svg", effects: [], system: {source: SRD, identifier: "tide-surge", activation: {type: "bonus"}, range: {},
    target: {affects: {}, template: {}}, description: {value: text}, activities: {a: {_id: "actSurge00000000", type: "save", sort: 0,
      activation: {type: "bonus", override: false}, range: {override: false, units}, duration: {units: "inst", override: false},
      save: {ability: ["con"], dc: {calculation: "spellcasting"}}, damage: {onSave: "none", parts: [{number: 1, denomination: 6, types: ["cold"]}]},
      target: {override: false, prompt: true, template: {type, size, units: "ft"}, affects: {choice: true, count: "1", type: "creature"}},
      effects: [], consumption: {targets: []}}}}}, {scales});
const TEXT = "<p>As a Bonus Action, you whip up a swirl of brine in an Emanation around you. You can choose another creature you can see "
  + "in the Emanation; it makes a Constitution saving throw or takes Cold damage.</p>";
const definitionOf = converted => converted.items[0].system.definition;
const SIZE = {type: "table", key: {type: "class-level", class: "druid"}, rows: {3: 5, 6: 10}};

test("an area sized by a subclass scale converts to its table, and one creature chosen in it", () => {
  const converted = surge(TEXT);
  const definition = definitionOf(converted);
  assert.deepEqual(definition.area, {shape: "emanation", size: {value: SIZE, unit: "ft"}});
  assert.deepEqual(definition.targeting, {type: "area", count: 1, refinementPolicy: {requiresSelection: true}});
  assert.equal(converted.notes.some(note => /area:/.test(note)), false, "no by-hand area note");
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  // A size no creature's numbers give (an unknown scale) is still noted, the user picking the targets.
  const unknown = surge(TEXT, {size: "@scale.tide.missing"});
  assert.equal(definitionOf(unknown).area, undefined);
  assert.equal(unknown.notes.some(note => /area: @scale\.tide\.missing-ft radius is not supported/.test(note)), true);
  // A placed one (a 60-ft range) and one whose text chooses no creature in it are not every creature in it: by hand.
  const byHand = converted => [definitionOf(converted).area, converted.notes.some(note => /area: @scale\.tide\.surge-reach-ft radius is not supported/.test(note))];
  assert.deepEqual(byHand(surge(TEXT, {units: "ft"})), [undefined, true]);
  assert.deepEqual(byHand(surge("<p>Your Tide Surge also lets you fly while it lasts.</p>")), [undefined, true]);
  // A numeric Emanation without the wording is still every creature in it, as before.
  const numeric = definitionOf(surge("<p>Each creature in the Emanation makes a Constitution saving throw.</p>", {size: "10"}));
  assert.deepEqual([numeric.area.size.value, numeric.targeting.count], [10, undefined]);
});

test("\"choose another creature in the Emanation\" is one creature of it, and only that wording", () => {
  assertReads(text => definitionOf(surge(text, {size: "10"})).targeting.count, {
    reads: [{name: "another", text: TEXT, expected: 1},
      {name: "one in the area", text: "<p>Choose one creature in the area. It must make a Constitution saving throw.</p>", expected: 1}],
    misses: [{name: "every creature", text: "<p>Each creature in the Emanation makes a Constitution saving throw.</p>"},
      {name: "outside the area", text: "<p>Choose another creature you can see within 30 feet of you.</p>"}]});
});

test("an area's expression size is its creature's number whenever the Action is read", () => {
  const stored = definitionOf(surge(TEXT));
  const read = (level, classes={druid: {level}}) => actionDefinitionFromItem({id: "surge", type: "action", name: "Tide Surge",
    system: {definition: stored}, actor: {system: {classes}, items: []}});
  assert.deepEqual(read(3).definition.area.size, {value: 5, unit: "ft"});
  assert.deepEqual(read(6).definition.area.size, {value: 10, unit: "ft"});
  assert.deepEqual(read(20).definition.area.size, {value: 10, unit: "ft"});
  // A creature without the class (no default) and an Item without a creature keep the expression as written.
  assert.deepEqual(read(0, {wizard: {level: 5}}).definition.area.size.value, SIZE);
  const unowned = actionDefinitionFromItem({id: "surge", type: "action", name: "Tide Surge", system: {definition: stored}});
  assert.equal(unowned.ok, true);
  assert.deepEqual(unowned.definition.area.size.value, SIZE);
});

test("an area's size must be a number or a well-formed ValueExpression", () => {
  const base = {schemaVersion: 1, id: "area", label: "Area", targeting: {type: "area"}};
  const check = size => validateActionDefinition({...base, area: {shape: "radial", size: {value: size, unit: "ft"}}});
  assert.equal(check(SIZE).ok, true);
  assert.equal(check(10).ok, true);
  assert.equal(check({type: "no-such-expression"}).ok, false);
  assert.equal(check(-5).ok, false);
});

test("the Builder shows no number for an expression size and keeps it when another area field changes", () => {
  const stored = definitionOf(surge(TEXT));
  const area = definitionToBuilder(stored).area;
  assert.equal(area.size, null);
  const kept = builderToDefinition({area: {...area, height: 10}}, stored);
  assert.deepEqual([kept.definition.area.size.value, kept.definition.area.height.value], [SIZE, 10]);
  const replaced = builderToDefinition({area: {...area, size: 15}}, stored);
  assert.equal(replaced.definition.area.size.value, 15);
});
