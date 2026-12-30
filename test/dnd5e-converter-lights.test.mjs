import {test} from "node:test";
import assert from "node:assert/strict";
import {srdItem} from "./fixtures/packed.mjs";
import {boundLight, buttonLight, shiningMote, wreathingLight} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {effectGrantedItems} from "../module/helpers/effect-sources.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

const lights = rules => rules.filter(rule => rule.type === "GrantLight").map(rule => rule.data);

test("the light a text gives is read with what it hangs on", () => {
  const shed = "Bright Light in a 10-foot radius and Dim Light for an additional 10 feet";
  assertReads(wreathingLight, {reads: [{text: `Wispy flames wreathe your body for the duration, shedding ${shed}.`, expected: {bright: 10, dim: 20}}],
    misses: [{text: `Wispy flames wreathe a tree, shedding ${shed}.`}]});
  assertReads(shiningMote, {reads: [
    {text: "a mote shines above you. It sheds Bright Light in a 30-foot radius and Dim Light for an additional 30 feet. This light is sunlight.", expected: {bright: 30, dim: 60, sunlight: true}},
    {text: "a mote shines in your hand. It sheds bright light in a 30-foot radius and dim light for an additional 30 feet.", expected: {bright: 30, dim: 60}, name: "2014, no sunlight"}],
  misses: [{text: `a mote shines on the altar. It sheds ${shed}.`}]});
  assertReads(boundLight, {reads: [
    {text: `use a command word to cause flames to engulf the blade. These flames shed ${shed}.`, expected: {light: {bright: 10, dim: 20}}},
    {text: `In freezing temperatures, the weapon sheds ${shed}.`, expected: {light: {bright: 10, dim: 20}, cold: true}}],
  misses: [{text: `The weapon sheds ${shed}.`}]});
  assertReads(buttonLight, {reads: [{text: `Button 1. A fiery blade sprouts from the end. The flames shed ${shed}.`, expected: {bright: 10, dim: 20}}],
    misses: [{text: `Button 2. The flames shed ${shed}.`}]});
});

test("an item or spell sheds its light only while it is lit, held or on its creature", () => {
  const definition = file => srdItem(file).system.definition;
  const tongue = definition("flame-tongue-108nz1fdau4cz000");
  const [bound] = tongue.enchant.effects;
  assert.deepEqual([tongue.costs.allOf, tongue.enchant.attunement, bound.ruleElements], [[], true, []], "Flame Tongue: made once and attuned once, not ablaze yet");
  const flames = bound.grantedActions[0].system.definition;
  assert.deepEqual([flames.costs.allOf[0].capability, flames.effects[0].toggle, flames.effects[0].endsWhen, lights(flames.effects[0].ruleElements)],
    ["bonus-action", true, "itemGone", [{bright: 40, dim: 80}]], "out by the same Bonus Action, or as it is put away or dropped");
  // Its extra damage counts on the weapon it is on alone.
  const binding = {id: "binding", parent: {id: "sword", documentName: "Item"}, flags: {wildpath: {enchantment: {key: "flame-tongue", grantedActions: bound.grantedActions}}}};
  const {items: [given], refused} = effectGrantedItems(binding, {fromUuidSync: () => null, randomID: () => "flames"});
  assert.deepEqual([refused, given.system.definition.effects[0].ruleElements[0].predicate, given.flags.wildpath.grantedBy], [[], {tagsAny: ["weapon:sword"]}, "sword"]);
  const [brand] = definition("frost-brand-dmgFrostBrand000").enchant.effects;
  assert.deepEqual(lights(brand.ruleElements), [], "Frost Brand: not in ordinary weather");
  const cold = brand.grantedActions[0].system.definition;
  assert.deepEqual([cold.costs.allOf, cold.effects[0].toggle, lights(cold.effects[0].ruleElements)], [[], true, [{bright: 10, dim: 20}]]);
  const mace = srdItem("mace-of-disruption-1ux02y21dupc0o00");
  assert.deepEqual([mace.type, mace.system.attunement, lights(mace.system.ruleElements)], ["gear", "required", [{bright: 20, dim: 40}]]);
  const button = definition("rod-of-lordly-might-button-1-1xonl2t1acyqv900");
  assert.deepEqual([button.costs.allOf[0].capability, button.effects[0].toggle, lights(button.effects[0].ruleElements)], ["bonus-action", true, [{bright: 40, dim: 80}]]);
  assert.equal(button.effects[0].endsWhen[1].actions.tagsAny.includes("id:action:srd-rod-of-lordly-might-button-2-attack"), true, "another button ends it");
  for ( const each of [flames, cold, button] ) assert.deepEqual(validateActionDefinition(each).errors ?? [], []);
  assert.deepEqual(definition("fire-shield-phbsplFireShield").effects.map(effect => lights(effect.ruleElements)), [[{bright: 10, dim: 20}], [{bright: 10, dim: 20}]]);
  assert.equal(JSON.stringify(definition("fire-shield-phbsplFireShield")).match(/GrantLight/gu).length, 2, "never on the attacker it burns");
  assert.deepEqual(lights(definition("shining-smite-phbsplShiningSmi").effects[0].ruleElements), [{bright: 5, dim: 5}], "on the creature hit");
  const mote = definition("sunbeam-initial-cast-phbsplSunbeam000").effects.find(effect => effect.appliesTo === "source");
  assert.deepEqual([lights(mote.ruleElements), mote.concentration], [[{bright: 30, dim: 60, sunlight: true}], true]);
});
