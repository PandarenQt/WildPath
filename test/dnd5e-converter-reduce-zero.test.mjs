import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// A reaction's reduction read from its wording, and what it does once the damage is 0 (wave E C5, reduce-to-zero-redirect).
// Synthetic documents in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const FOCUS = "Compendium.dnd5e.classes24.Item.phbmnkMonksFocus";
const names = {phbmnkMonksFocus: "Monk's Focus"};
const target = (affects={}, template={}) => ({override: false, prompt: false, template: {contiguous: false, units: "ft", type: "", ...template},
  affects: {choice: false, ...affects}});
const heal = (condition, bonus, data={}) => ({_id: "actreduce0000000", type: "heal", name: "Reduce", sort: 0,
  activation: {type: "reaction", override: false, condition}, range: {override: false, units: "self"}, target: target({type: "self"}),
  effects: [], consumption: {targets: []}, healing: {number: 1, denomination: 10, types: ["healing"], custom: {enabled: false}, bonus}, ...data});
const redirect = ({condition="If you reduce the damage to 0", range={units: "self", special: "5 feet for melee attacks or 60 feet for ranged attacks"},
  types=["bludgeoning", "piercing", "slashing"], affects={type: "creature", count: "1", special: "Isn't behind Total Cover"}, template={},
  dc={calculation: "", formula: "15"}, formula="2d6 + @abilities.dex.mod", focus=true, name="Redirect"}={}) => ({_id: "actredirect00000", type: "save",
  name, sort: 1, activation: {type: "", override: false, condition}, range: {override: false, ...range}, target: target(affects, template),
  effects: [], consumption: {targets: focus ? [{type: "itemUses", value: "1", target: FOCUS, scaling: {}}] : []},
  damage: {parts: [{custom: {enabled: true, formula}, number: null, denomination: 0, bonus: "", types}], onSave: "none"},
  save: {ability: ["dex"], dc}});
const feature = (name, identifier, text, activities) => ({_id: name.replace(/\W/g, "").padEnd(16, "0").slice(0, 16), name, type: "feat",
  img: "icons/svg/shield.svg", effects: [], system: {source: SRD, identifier, description: {value: text}, activities}});
const trigger = (item, event) => item.system.ruleElements.filter(rule => (rule.type === "Trigger") && (rule.data.event === event));
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);

const DEFLECT = "<p>When an attack roll hits you and its damage includes Bludgeoning, Piercing, or Slashing damage, you can take a Reaction to"
  + " reduce the attack's total damage against you.</p><p>If you reduce the damage to 0, you can expend 1 Focus Point to redirect some of the"
  + " attack's force. If you do so, choose a creature you can see within 5 feet of yourself if the attack was a melee attack or a creature you"
  + " can see within 60 feet of yourself that isn't behind Total Cover if the attack was a ranged attack. That creature must succeed on a"
  + " Dexterity saving throw or take damage equal to two rolls of your Martial Arts die plus your Dexterity modifier. The damage is the same"
  + " type dealt by the attack.</p>";

test("zeroOutcomeTriggers: a Redirect per attack kind on damage.reduced, bound to its own Reduce, its Focus Point and the attack's type", () => {
  const result = convertItem(feature("Deflect Attacks", "deflect-attacks", DEFLECT, {
    r: heal("When an attack roll hits you and its damage includes Bludgeoning, Piercing, or Slashing damage", "@abilities.dex.mod"),
    s: redirect()}), {names});
  assert.equal(result.items.length, 1, "the Redirect is no Action Item of its own");
  const [reduce] = result.items;
  const redirects = trigger(reduce, "damage.reduced");
  assert.deepEqual(redirects.map(rule => [rule.id, rule.data.kind, rule.data.match, rule.data.action.id, rule.data.action.targetChoice]), [
    ["zero-redirect-melee", "reaction", {phase: "interrupt", tagsAll: ["melee"]}, "action:srd-deflect-attacks-redirect-melee",
      {from: "creatures", range: 5, eligible: {equals: {path: "seenBySource", value: true}}}],
    ["zero-redirect-ranged", "reaction", {phase: "interrupt", tagsAll: ["ranged"]}, "action:srd-deflect-attacks-redirect-ranged",
      {from: "creatures", range: 60, eligible: {equals: {path: "seenBySource", value: true}}}]]);
  assert.deepEqual(redirects[0].data.triggerPredicate, {all: [{atMost: {path: "event.data.reducers.{self}.to", value: 0}},
    {equals: {path: "event.data.reducers.{self}.actionId", value: reduce.system.definition.id}}]});
  const action = redirects[0].data.action;
  assert.deepEqual([action.costs, action.save.ability, action.save.dc, action.damage.map(part => [part.damageType, part.damageTypeFrom]),
    action.configuration, action.range, action.targeting], [{allOf: [{capability: "monk-s-focus", amount: 1}]}, "agility", {value: 15},
    [["bludgeoning", "event"]], undefined, {type: "special"}, {type: "single", required: true, count: 1}]);
  for ( const rule of redirects ) valid(rule.data.action);
  assert.deepEqual(result.notes, [], "no \"passive or triggered\" note on the Redirect");
});

test("zeroOutcomeTriggers: several offered types take the attack's with no choice; \"isn't behind Total Cover\" alone is seenBySource", () => {
  const all = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"];
  const result = convertItem(feature("Deflect Energy", "deflect-energy", "<p>You can now use your Deflect Attacks feature against attacks that"
    + " deal any damage type.</p>", {r: heal("When an attack roll hits you", "@abilities.dex.mod"), s: redirect({types: all})}), {names});
  const redirects = trigger(result.items[0], "damage.reduced");
  assert.equal(redirects.length, 2);
  for ( const {data: {action}} of redirects ) {
    assert.deepEqual([action.damage.map(part => part.damageTypeFrom), action.configuration, action.targetChoice.eligible],
      [["event"], undefined, {equals: {path: "seenBySource", value: true}}]);
    valid(action);
  }
});

test("zeroOutcomeTriggers: \"the same type dealt by the attack\" on a one-type part takes the attack's type and needs no choice", () => {
  const result = convertItem(feature("Mirror Shield", "deflect-attacks", DEFLECT, {
    r: heal("When an attack roll hits you", "@abilities.dex.mod"), s: redirect({types: ["radiant"]})}), {names});
  const redirects = trigger(result.items[0], "damage.reduced");
  assert.equal(redirects.length, 2);
  for ( const {data: {action}} of redirects ) {
    assert.deepEqual([action.damage.map(part => part.damageTypeFrom), action.configuration], [["event"], undefined]);
    valid(action);
  }
});

const GIANT = "<p><em>Trigger:</em> The giant is hit by a ranged attack roll and takes Bludgeoning, Piercing, or Slashing damage from it.</p>"
  + "<p><em>Response:</em> The giant reduces the damage it takes from the attack by 11, and if that damage is reduced to 0, the giant can"
  + " redirect some of the attack's force.</p><p><em>Dexterity Saving Throw:</em> DC 17, one creature the giant can see within 60 feet.</p>"
  + "<p><em>Failure:</em> 11 damage.</p>";

test("reductionAnswer: a reaction heal saying \"reduces the damage it takes\" is a reduction, its dice and bonus apart; its zero save one ranged Trigger", () => {
  const result = convertItem(feature("Deflect Missile", "deflect-missile", GIANT, {
    r: heal("hit by a ranged attack roll and takes Bludgeoning, Piercing, or Slashing damage from it", "@abilities.str.mod", {name: "Reduce Damage"}),
    s: redirect({condition: "", range: {units: "ft", special: "", value: "60"}, types: ["force"], affects: {type: "creature", count: "1", special: ""},
      template: {type: "radius", size: "", count: ""}, dc: {calculation: "", formula: "17"}, formula: "1d10 + 6", focus: false, name: "Save"})}));
  const [reduce] = result.items;
  assert.deepEqual([reduce.system.definition.healing, reduce.system.definition.rider.reduceDamage], [undefined,
    {dice: {type: "dice", number: 1, faces: 10}, bonus: {type: "ability-modifier", ability: "might"}}]);
  assert.deepEqual(trigger(reduce, "damage.applied")[0].data.match, {phase: "before", targetTokenId: "{self}", tagsAll: ["hit", "ranged"],
    tagsAny: ["damage:bludgeoning", "damage:piercing", "damage:slashing"]});
  const [zero, ...others] = trigger(reduce, "damage.reduced");
  assert.deepEqual([others.length, zero.data.match, zero.data.action.id, zero.data.action.costs, zero.data.action.targeting,
    zero.data.action.targetChoice, zero.data.action.damage.map(part => [part.damageType, part.damageTypeFrom])],
  [0, {phase: "interrupt", tagsAll: ["ranged"]}, "action:srd-deflect-missile-save", {allOf: []}, {type: "single", required: true, count: 1},
    {from: "creatures", range: 60, eligible: {equals: {path: "seenBySource", value: true}}}, [["force", undefined]]]);
  assert.equal(zero.data.triggerPredicate.all[1].equals.value, "action:srd-deflect-missile-reduce-damage");
  valid(zero.data.action);
  assert.deepEqual(result.notes, [], "no area note for the sizeless template, no passive note");
});

test("Neither read fires without its gate: the zero wording with no passive save, no reducing reaction, or a heal not saying it reduces", () => {
  // Gloves of Missile Snaring: "If you reduce the damage to 0" with no save or damage activity to answer it.
  const gloves = convertItem(feature("Gloves of Missile Snaring", "gloves-of-missile-snaring", "<p>If you reduce the damage to 0, you can catch"
    + " the ammunition.</p>", {r: heal("hit by an attack roll made with a Ranged or Thrown weapon", "@abilities.dex.mod")}));
  assert.deepEqual(trigger(gloves.items[0], "damage.reduced"), []);
  // A reaction heal with no "reduces the damage" wording stays a heal, and a zero-worded save beside it stays passive.
  const plain = convertItem(feature("Second Wind Ward", "second-wind-ward", "<p>You regain Hit Points. If you reduce the damage to 0, a"
    + " creature you can see must save.</p>", {r: heal("When you are hit", "2"), s: redirect({focus: false})}));
  const [item] = plain.items;
  assert.deepEqual([item.system.definition.healing?.length, item.system.definition.rider, trigger(item, "damage.reduced")], [1, undefined, []]);
  assert.ok(plain.notes.some(note => note.startsWith("\"Redirect\" is passive or triggered")), plain.notes.join("; "));
});

test("Slow Fall answers its own creature's fall, taking five times its monk level off the damage, and heals nothing", () => {
  const [item] = convertItem(feature("Slow Fall", "slow-fall", "<p>You can take a Reaction when you fall to reduce any damage you take from the"
    + " fall by an amount equal to five times your Monk level.</p>", {r: heal("When you fall", "", {healing: {types: ["healing"],
    custom: {enabled: true, formula: "5 * @classes.monk.levels"}}})})).items;
  const {definition} = item.system;
  assert.deepEqual([definition.healing, definition.rider], [undefined, {reduceDamage: {dice: {type: "multiply",
    terms: [{type: "constant", value: 5}, {type: "class-level", class: "monk"}]}}}]);
  assert.deepEqual(trigger(item, "damage.applied").map(rule => rule.data.match), [{phase: "before", targetTokenId: "{self}", tagsAll: ["fall"]}]);
  valid(definition);
});
