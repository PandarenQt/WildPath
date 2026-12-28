import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, convertItem, spellcastingAbilities} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {actionCombatStatistics} from "../module/helpers/combat-statistics.mjs";
import {srdItem, packDocuments} from "./fixtures/packed.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";

const blocks = packDocuments("srd-creatures");
const block = name => blocks.find(actor => actor.name === name);
const action = (name, item) => block(name).items.find(entry => entry.name === item);
/** What an attack of a stat block adds to its rolls: [to hit, damage]. */
const totals = (name, item) => {
  const {attack, damage} = actionCombatStatistics({...block(name), uuid: `Actor.${name}`}, action(name, item).system.definition,
    {item: action(name, item)});
  return [attack.modifierTotal, damage?.modifierTotal ?? 0];
};
const saveOf = (actor, name) => actor.items.find(item => item.name.startsWith(name) && item.system.definition?.save).system.definition.save;
const dc = (save, actor) => {
  if ( save.dc.value != null ) return save.dc.value;
  const result = evaluateValueExpression(save.dc.valueExpression, {actorSystem: actor.system, actor: {system: actor.system}});
  assert.equal(result.ok, true, `${actor.name}: ${result.message}`);
  return result.value;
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
  assert.equal(srdItem("rod-of-lordly-might-button-3-attack").system.definition.range.distance.value, 5);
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
  const notes = srdItem("spare-the-dying-phbsplSparetheDy").flags.wildpath.conversion.notes;
  assert.deepEqual(notes, ["range: its growth at levels 5, 11 and 17 is by hand"]);
});

test("a save whose DC dnd5e writes as a formula uses its save's ability: Tarrasque, Rust Monster, Werewolf", () => {
  for ( const [name, action, expected] of [["Tarrasque", "Thunderous Bellow", 27], ["Rust Monster", "Antennae", 11], ["Werewolf", "Bite", 12]] ) {
    assert.equal(dc(saveOf(block(name), action), block(name)), expected, name);
  }
});

test("every SRD creature's save has a DC, and its text names it", () => {
  for ( const actor of blocks ) for ( const item of actor.items ?? [] ) {
    if ( item.system.definition?.save?.dc ) assert.ok(Number.isFinite(dc(item.system.definition.save, actor)), `${actor.name}: ${item.name}`);
    assert.doesNotMatch(item.system.description ?? "", /Saving Throw:<\/em> DC ,|escape DC \)|\bDC\s+[A-Z]/u, `${actor.name}: ${item.name}`);
  }
});

test("every SRD creature's attack reaches as far as its text says (Centaur Trooper's Pike: 10 feet)", () => {
  let read = 0;
  for ( const actor of blocks ) for ( const item of actor.items ?? [] ) {
    const range = item.system.definition?.range;
    const written = /Melee Attack Roll:[^.]*?reach (\d+) ft/u.exec(item.system.description ?? "");
    if ( !item.system.definition?.attack || (range?.type !== "reach") || !written ) continue;
    read += 1;
    assert.equal(range.distance.value, Number(written[1]), `${actor.name}: ${item.name}`);
  }
  assert.ok(read > 100);
});

test("a creature with spells names its spellcasting ability, so a spell added to it has a DC", () => {
  const fireball = srdItem("fireball-phbsplFireball00");
  assert.equal(dc(fireball.system.definition.save, block("Archmage")), 17);
  assert.equal(block("Mummy Lord").system.details.spellcastingAbility, "wits", "its text's Wisdom, not dnd5e's default Strength");
  assert.equal("spellcastingAbility" in block("Ogre").system.details, false, "no spells");
  const golem = convertActor({_id: "testGolem0000001", name: "Test Golem", type: "npc", items: [], system: {source: {license: "CC-BY-4.0", rules: "2024"},
    details: {cr: 5}, attributes: {hp: {max: 50}, movement: {walk: "30"}, spellcasting: "int"}, traits: {size: "med"}}});
  assert.equal("spellcastingAbility" in golem.actor.system.details, false, "dnd5e's ability without a spell to cast");
});

test("spellcastingAbilities: the ability a stat block casts with", () => {
  assertReads(spellcastingAbilities, {none: [],
    reads: [{text: "requiring no spell components and using Charisma as the spellcasting ability (spell save DC 12).", expected: ["presence"]}],
    misses: [{text: "using the same spellcasting ability as Spellcasting"}, {text: "Intelligence is your spellcasting ability for these spells"}]});
});

test("a stat block item in the older format, whose recovery is a string, converts beside one with a Recharge", () => {
  const costs = recovery => convertActor({_id: "testWhip00000001", name: "Whip Demon", type: "npc", system: {source: {license: "CC-BY-4.0", rules: "2024"}},
    items: [{_id: "testWhipItem0001", name: "Whip", type: "feat", effects: [], system: {source: {license: "CC-BY-4.0", rules: "2024"},
      uses: {max: "1", spent: 0, recovery}, description: {value: ""},
      activities: {a: {_id: "a", type: "utility", activation: {type: "action"}, consumption: {targets: []}}}}}]})
    .actor.items.find(item => item.name === "Whip").system.definition.costs.allOf.map(cost => cost.capability);
  for ( const recovery of ["", "1d4"] ) assert.deepEqual(costs(recovery), ["action"], JSON.stringify(recovery));
  assert.equal(costs([{period: "recharge", formula: "5"}]).length, 2, "a Recharge's one use is spent");
});
