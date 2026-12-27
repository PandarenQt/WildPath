import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {convertActor, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {actionCombatStatistics} from "../module/helpers/combat-statistics.mjs";

const creatures = new URL("../packs/_source/srd-creatures/", import.meta.url);
const blocks = readdirSync(creatures).map(file => JSON.parse(readFileSync(new URL(file, creatures), "utf8")));
const block = name => blocks.find(actor => actor.name === name);
const action = (name, item) => block(name).items.find(entry => entry.name === item);
/** What an attack of a stat block adds to its rolls: [to hit, damage]. */
const totals = (name, item) => {
  const {attack, damage} = actionCombatStatistics({...block(name), uuid: `Actor.${name}`}, action(name, item).system.definition,
    {item: action(name, item)});
  return [attack.modifierTotal, damage?.modifierTotal ?? 0];
};

test("a flat attack's number is its whole bonus, with no ability in its damage; one with no number stays its caster's", () => {
  assert.deepEqual(totals("Violet Fungus", "Rotting Touch"), [2, 0], "+2 for 1d8, not its Strength of 3");
  assert.deepEqual(totals("Floating Whip", "Melee Spell Attack"), [9, 0], "+9, not +11");
  for ( const [name, item] of [["Arcane Hand", "Clenched Fist"], ["Spiritual Weapon", "Move and Attack"]] ) {
    assert.equal(action(name, item).system.definition.attack.fixedBonus, undefined, name);
  }
  assert.equal(action("Apparatus of the Crab", "Claw Attack").system.definition.attack.fixedBonus, 8, "a vehicle's as before");
});

test("a stat block's attack naming its own reach has it; a magic item's thrown form doesn't make its spear longer", () => {
  assert.equal(action("Bugbear Stalker", "Morningstar").system.definition.range.distance.value, 10);
  const items = new URL("../packs/_source/srd-items/", import.meta.url);
  const spear = readdirSync(items).find(file => file.startsWith("rod-of-lordly-might-button-3-attack"));
  assert.equal(JSON.parse(readFileSync(new URL(spear, items), "utf8")).system.definition.range.distance.value, 5);
});

test("a push written as a lookup is read (Adult Silver Dragon's Cold Gale, as the Ancient one's)", () => {
  assert.deepEqual(["Adult", "Ancient"].map(age => action(`${age} Silver Dragon`, "Cold Gale").system.definition.push), [{distance: 30}, {distance: 30}]);
});

test("a stat block's weapon has no two-handed form weaker than its one-handed one", () => {
  assert.deepEqual(block("Ettin").items.map(item => item.name).filter(name => name.startsWith("Battleaxe")), ["Battleaxe"]);
  const forms = (base, versatile) => convertItem({_id: "testAxe000000001", name: "Axe", type: "weapon", effects: [], system: {source: {license: "CC-BY-4.0", rules: "2024"},
    type: {value: "martialM"}, properties: ["ver"], range: {units: "ft"}, damage: {base: {number: base[0], denomination: base[1], types: ["slashing"]},
      versatile: {number: versatile[0], denomination: versatile[1]}}, activities: {a: {_id: "a", type: "attack", activation: {type: "action"},
      attack: {type: {value: "melee"}}, damage: {includeBase: true, parts: []}}}}}).items.length;
  assert.deepEqual([forms([2, 8], [1, 10]), forms([1, 8], [1, 10]), forms([2, 8], [null, null])], [1, 2, 2]);
});

test("Speeds kept under movement.speeds are read: the Steeds, and a Giant Insect that climbs", () => {
  for ( const name of ["Celestial Steed", "Fey Steed", "Fiend Steed", "Otherworldly Steed"] ) {
    assert.equal(block(name).system.resources.movement.base, 60, name);
  }
  const insect = block("Giant Insect");
  assert.equal(insect.system.resources.movement.base, 40);
  assert.deepEqual(insect.items.flatMap(item => item.system.ruleElements ?? []).filter(rule => rule.id === "speed-climb").map(rule => rule.data),
    [{mode: "climb", distance: 40}]);
});

test("a creature an effect of its own makes Invisible is, once; an Invisible Sensor is not blind or deaf", () => {
  for ( const name of ["Arcane Eye", "Faithful Hound", "Unseen Servant", "Invisible Sensor", "Invisible Stalker"] ) {
    assert.deepEqual(block(name).effects.map(effect => effect.statuses), [["invisible"]], name);
  }
});

test("Mage Armor in a stat block's AC: Mage 15, Archmage 17; one switched off counts for nothing", () => {
  assert.deepEqual(["Mage", "Archmage"].map(name => block(name).system.defenses.ac.value), [15, 17]);
  const caster = (value, disabled=false) => convertActor({_id: "testCaster000001", name: "Test Caster", type: "npc", items: [],
    effects: [{_id: "armor", name: "Mage Armor", disabled, statuses: [], changes: [{key: "system.attributes.ac.calc", value, type: "override"}]}],
    system: {source: {license: "CC-BY-4.0", rules: "2024"}, abilities: {dex: {value: 14}}, details: {cr: 5},
      attributes: {hp: {max: 50}, ac: {calc: "default"}, movement: {walk: "30"}}, traits: {size: "med"}}}).actor.system.defenses.ac.value;
  assert.deepEqual([caster("mage + 2"), caster("mage"), caster("mage", true)], [17, 15, 12]);
});

test("Spare the Dying says its growing range is by hand", () => {
  const notes = JSON.parse(readFileSync(new URL("../packs/_source/srd-items/spare-the-dying-phbsplSparetheDy.json", import.meta.url), "utf8")).flags.wildpath.conversion.notes;
  assert.deepEqual(notes, ["range: its growth at levels 5, 11 and 17 is by hand"]);
});
