import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, effectRules, hitsWithItself, rangedHitDamage} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Items and spells whose text says something other than dnd5e's own data. Synthetic documents in dnd5e 6.x's shape
// (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024"};
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, name: "Use", activation: {type: "action", override: false}, range: {override: false},
  target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const effect = (changes, data={}) => ({_id: "testEffect000001", name: "Test Effect", transfer: false, disabled: false, statuses: [], description: "", duration: {},
  changes: changes.map(([key, value, type="add"]) => ({key, value, type})), ...data});
const convert = (type, text, activities, {effects=[], system={}}={}) => {
  const {items, notes} = convertItem({_id: "testNumbers00001", name: "Test Thing", type, img: "icons/svg/item-bag.svg", effects,
    system: {source: SRD, description: {value: `<p>${text}</p>`}, properties: [], activities: Object.fromEntries(activities.map((entry, index) => [`a${index}`, entry])), ...system}});
  for ( const item of items ) if ( item.system.definition ) assert.deepEqual(validateActionDefinition(item.system.definition).errors, []);
  return {items, notes, actions: items.filter(item => item.system.definition), gear: items.find(item => item.type === "gear")};
};
const HEELS = "While you wear these boots, you can take a Bonus Action to click the boots' heels together. If you do, the boots double your Speed, and any creature that makes an "
  + "Opportunity Attack against you has Disadvantage on the attack roll. When you've used the boots' property for a total of 10 minutes, the magic ceases to function for you until you finish a Long Rest.";
const doubled = data => effect([["system.attributes.movement.walk", 2, "multiply"]], {transfer: true, ...data});

test("an effect an Item's own Action switches on is not had by wearing it: a Bonus Action on its wearer, its time by hand", () => {
  const {actions: [boots], gear, notes} = convert("equipment", HEELS, [activity("utility", {effects: [{_id: "testEffect000001"}]})], {effects: [doubled()], system: {type: {value: "wondrous"}}});
  assert.deepEqual(gear.system.ruleElements, []);
  const {costs, targeting, effects: [row]} = boots.system.definition;
  assert.deepEqual([costs.allOf, targeting], [[{capability: "bonus-action", amount: 1}], {type: "self"}]);
  const [speed, opportunity] = row.ruleElements;
  assert.deepEqual([speed.data.domains, speed.data.value], [["speed.walk.multiplier"], 2]);
  assert.deepEqual(opportunity.data, {domains: ["attacked"], mode: "disadvantage"});
  assert.deepEqual([true, false].map(value => evaluatePredicate(opportunity.predicate, {attack: {opportunity: value}}).ok), [true, false]);
  assert.deepEqual(notes, ["uses: its 10 minutes of use in all are counted by hand"]);
});

test("a worn effect no Action applies stays the gear's, and an Action whose text names no Bonus Action keeps its own cost", () => {
  const worn = convert("equipment", "Your Speed is doubled.", [activity("utility")], {effects: [doubled()], system: {type: {value: "wondrous"}}});
  assert.equal(worn.gear.system.ruleElements.length, 1);
  const other = convert("equipment", "You can take a Magic action to double your Speed.", [activity("utility", {effects: [{_id: "testEffect000001"}]})],
    {effects: [doubled()], system: {type: {value: "wondrous"}}});
  assert.equal(other.actions[0].system.definition.costs.allOf[0].capability, "action");
});

test("Bracers of Defense's bonus needs no armor and no Shield; another's does not", () => {
  const bonus = text => effectRules(effect([["system.attributes.ac.bonus", 2]]), [], {text})[0];
  const bracers = bonus("While wearing these bracers, you gain a +2 bonus to Armor Class if you are wearing no armor and using no Shield.");
  assert.deepEqual([bracers.data.value, bracers.predicate], [2, {wearing: {armor: false, shield: false}}]);
  assert.equal(bonus("You gain a +1 bonus to Armor Class and saving throws while you wear this cloak.").predicate, undefined);
});

test("extra damage of a ranged attack is not its melee attack's, and more against one kind of creature", () => {
  const text = "When you hit with a ranged attack using this weapon, it deals an extra [[/damage 1d8 type=force]] damage, or an extra [[/damage 2d8 type=force]] damage if the target is a Giant.";
  const read = said => rangedHitDamage({system: {description: {value: said}}});
  assertReads(read, {reads: [{text, expected: {number: 1, faces: 8, damageType: "force", type: "giant", more: 1}}],
    misses: [{text: "When you hit with a melee attack using this staff, you can expend up to 3 charges."}]});
  const damage = {damage: {includeBase: true, critical: {}, parts: [{number: 1, denomination: 8, types: ["force"], custom: {enabled: false}}]}};
  const {actions} = convert("weapon", text, [activity("attack", {...damage, _id: "actmelee", name: "Attack", attack: {type: {}, critical: {}}, range: {override: true, units: "ft", value: "5"}}),
    activity("attack", {...damage, _id: "actthrow", name: "Throw", attack: {type: {value: "ranged"}, critical: {}}})],
  {system: {type: {value: "martialM", baseItem: "warhammer"}, properties: ["mgc", "thr", "ver"], range: {value: 20, long: 60, reach: 5, units: "ft"},
    damage: {base: {number: 1, denomination: 8, types: ["bludgeoning"], custom: {enabled: false}}}}});
  assert.deepEqual(actions.map(({system}) => [system.definition.attack.type, system.definition.damage.map(part => part.damageType),
    system.ruleElements.filter(rule => rule.type === "ExtraDamage").length]),
  [["melee", ["bludgeoning"], 0], ["melee", ["bludgeoning"], 0], ["ranged", ["bludgeoning", "force"], 1]]);
  const giant = actions[2].system.ruleElements.find(rule => rule.type === "ExtraDamage");
  assert.deepEqual([giant.data.expression, giant.data.damageType], [{type: "dice", number: 1, faces: 8}, "force"]);
  assert.deepEqual(["giant", "dragon"].map(targetType => evaluatePredicate(giant.predicate, {attack: {targetType}}).ok), [true, false]);
});

test("a power on a hit \"with a melee attack using the staff\" answers only that item's own melee attacks", () => {
  assertReads(text => hitsWithItself(text) || null, {
    reads: ["When you hit a creature with a melee attack using the rod, you can force a save.", "When you hit with a melee attack using it, you can expend up to 3 charges.",
      "Immediately after you hit with a melee attack using the staff, you can take a Bonus Action."].map(text => ({text, expected: true})),
    misses: [{text: "When you hit a creature with a melee attack, you can force a save."}, {text: "When you make a melee attack using the staff, you gain a bonus."},
      {text: "When you hit with a melee attack using a weapon, you can force a save."}]});
  const attack = (id, name) => activity("attack", {_id: id, name, attack: {type: {value: "melee"}, critical: {}}, damage: {includeBase: true, critical: {}, parts: []}});
  const extra = activity("damage", {activation: {type: "", override: false}, name: "Charge", damage: {critical: {}, parts: [{number: 1, denomination: 6, types: ["force"], custom: {enabled: false}}]}});
  const system = {type: {value: "simpleM", baseItem: "quarterstaff"}, range: {reach: 5, units: "ft"},
    damage: {base: {number: 1, denomination: 6, types: ["bludgeoning"], custom: {enabled: false}}}};
  const split = text => {
    const {actions} = convert("weapon", text, [attack("actone", "Attack"), attack("acttwo", "Button"), extra], {system});
    const offer = actions.find(item => item.system.ruleElements.some(rule => rule.type === "Trigger"));
    return [offer.system.ruleElements.find(rule => rule.type === "Trigger").data.match.tagsAll,
      actions.filter(item => item !== offer).map(item => (item.system.definition.tags ?? []).includes("hit:test-thing"))];
  };
  assert.deepEqual(split("When you hit with a melee attack using it, the target takes an extra 1d6 Force damage."), [["hit:test-thing", "melee"], [true, true]]);
  assert.deepEqual(split("When you hit with a melee attack, the target takes an extra 1d6 Force damage."), [[], [false, false]]);
});

test("Foresight's wording: Advantage on attack rolls and death saves too, and attacks against it have Disadvantage", () => {
  const cast = text => convert("spell", text, [activity("utility", {effects: [{_id: "testEffect000001"}]})],
    {effects: [effect([["system.abilities.str.save.roll.mode", 1]])], system: {level: 9}}).actions[0].system.definition.effects[0].ruleElements
    .map(({type, data}) => [type, data.domains.join(), data.mode]).slice(1);
  assert.deepEqual(cast("For the duration, the target has Advantage on D20 Tests, and other creatures have Disadvantage on attack rolls against it."),
    [["RollMode", "attacked", "disadvantage"], ["RollMode", "attack,save.death", "advantage"]]);
  assert.deepEqual(cast("The target has Disadvantage on attack rolls, and other creatures have Advantage on attack rolls against it."), []);
});

test("damage dnd5e gives no type takes the one its text gives beside the same dice, its tag too; two or none stay untyped", () => {
  const dealt = text => {
    const {tags, damage} = convert("spell", text, [activity("save", {save: {ability: ["con"], dc: {calculation: "spellcasting"}},
      damage: {onSave: "half", parts: [{number: 10, denomination: "6", types: [], custom: {enabled: false}}]}})], {system: {level: 6}}).actions[0].system.definition;
    return [damage[0].damageType, tags.filter(tag => tag.startsWith("damage:")).join()];
  };
  assert.deepEqual(dealt("Each creature makes a Constitution saving throw, taking 10d6 Cold damage on a failed save."), ["cold", "damage:cold"]);
  assert.deepEqual(dealt("It takes 10d6 Cold damage, or 10d6 Fire damage in the sun."), ["untyped", "damage:untyped"]);
  assert.deepEqual(dealt("It takes 2d6 Cold damage and 10d6 more."), ["untyped", "damage:untyped"]);
});
