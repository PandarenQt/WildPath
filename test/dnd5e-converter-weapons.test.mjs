import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, listedAtOwnLevel, OWN_ATTACK_NOTE} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {realGapNotes} from "../module/helpers/conversion-notes.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// Made-up weapons and breaths in dnd5e's shape.
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, name: "Flare", activation: {type: "action", override: false}, range: {override: false},
  target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const convert = (type, activities=[], system={}, name="Reed Blade") => {
  const {items} = convertItem({_id: "testWeapons00001", name, type, img: "icons/svg/item-bag.svg", effects: [], system: {source: {license: "CC-BY-4.0", rules: "2024"}, description: {value: "<p>A blade of reeds.</p>"},
    properties: [], activities: Object.fromEntries(activities.map((entry, index) => [`a${index}`, entry])), ...system}});
  for ( const item of items ) if ( item.system.definition ) assert.deepEqual(validateActionDefinition(item.system.definition).errors, []);
  return items;
};
const damage = {base: {number: 1, denomination: 8, types: ["slashing"]}}, melee = {type: {value: "martialM", baseItem: ""}, range: {reach: 5, units: "ft"}};

test("a weapon whose data gives it nothing to attack with still attacks as a weapon", () => {
  const [plain, ...none] = convert("weapon", [], {...melee, damage});
  assert.equal(none.length, 0);
  assert.deepEqual([plain.type, plain.name, plain.system.definition.attack.statistic, plain.system.definition.damage[0].damageType], ["action", "Reed Blade", "weapon", "slashing"]);
  assert.ok(plain.flags.wildpath.conversion.notes.includes(OWN_ATTACK_NOTE));
  assert.deepEqual(realGapNotes([OWN_ATTACK_NOTE]), []);
  // Beside another use of it, the attack has a name of its own; one it has already is the only one.
  const beside = convert("weapon", [activity("utility")], {...melee, damage}).filter(item => item.type === "action");
  assert.deepEqual(beside.map(item => Boolean(item.system.definition.attack)), [false, true]);
  assert.equal(new Set(beside.map(item => item.name)).size, 2);
  const own = convert("weapon", [activity("attack", {attack: {type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}})], {...melee, damage});
  assert.deepEqual(own.filter(item => item.system.definition?.attack).map(item => item.flags.wildpath.conversion.notes.includes(OWN_ATTACK_NOTE)), [false]);
});

test("a weapon with no damage in its data is a thing one carries; of no kind of weapon, it stays a feature", () => {
  assert.deepEqual(convert("weapon", [], melee).map(item => item.type), ["gear"]);
  assert.deepEqual(convert("weapon", [], {type: {value: "", baseItem: ""}}).map(item => item.type), ["feature"]);
});

test("a spell an item lists with its cost alone is cast at its own level", () => {
  const text = "You can cast Shatter (2 charges), Command (1 charge, or 2 charges at 2nd level) or Bane (4th level, 3 charges).";
  assert.deepEqual(["Shatter", "Command", "Bane", "Fly"].map(spell => listedAtOwnLevel(text, spell)), [true, false, false, false]);
  assert.equal(listedAtOwnLevel("Its save DC is 15. You can cast these spells at 5th level: Bane (1 charge) or Shatter (2 charges).", "Shatter"), false);
});

test("a breath with a save in an area carries a tag a rule can ask for, and nothing else does", () => {
  const breath = (name, target) => convert("feat", [activity("save", {name: "", save: {ability: ["dex"], dc: {calculation: "", formula: "13"}}, damage: {parts: [{number: 2, denomination: 6, types: ["fire"]}]}, target: {override: false, affects: {}, ...target}})], {}, name)
    .filter(item => item.system.definition).map(item => item.system.definition.tags?.includes("breath-weapon") ?? false);
  const cone = {template: {type: "cone", size: "15", units: "ft"}};
  assert.deepEqual(breath("Ember Breath", cone), [true]);
  assert.deepEqual(breath("Ember Wave", cone), [false]);
  assert.deepEqual(breath("Breathless Wave", cone), [false]);
});
