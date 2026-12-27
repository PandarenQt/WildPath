import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {convertActor, spellcastingAbilities} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";

const creatures = new URL("../packs/_source/srd-creatures/", import.meta.url);
const blocks = readdirSync(creatures).map(file => JSON.parse(readFileSync(new URL(file, creatures), "utf8")));
const block = name => blocks.find(actor => actor.name === name);
const saveOf = (actor, name) => actor.items.find(item => item.name.startsWith(name) && item.system.definition?.save).system.definition.save;
const dc = (save, actor) => {
  if ( save.dc.value != null ) return save.dc.value;
  const result = evaluateValueExpression(save.dc.valueExpression, {actorSystem: actor.system, actor: {system: actor.system}});
  assert.equal(result.ok, true, `${actor.name}: ${result.message}`);
  return result.value;
};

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
  const fireball = JSON.parse(readFileSync(new URL("../packs/_source/srd-items/fireball-phbsplFireball00.json", import.meta.url), "utf8"));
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
