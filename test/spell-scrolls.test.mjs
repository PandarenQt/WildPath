import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {srdItem} from "./fixtures/packed.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {castsAsOwn} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {WILDPATH} from "../module/config.mjs";
import {forbiddingRule} from "../module/helpers/rule-elements.mjs";
import {consumeScrollOf, heldSpellEntry, highestSpellLevel, scrollDefinition, scrollItemData, spellLevelOf} from "../module/helpers/spell-scrolls.mjs";
import {spellSaveDcBonus} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {resolveActorAttackStatistic} from "../module/helpers/combat-statistics.mjs";

const fireball = {schemaVersion: 1, id: "action:fireball", tags: ["spell"], costs: {allOf: [{capability: "action", amount: 1}]},
  save: {ability: "agility", dc: {valueExpression: {type: "spellcasting-dc"}}}, metadata: {spellLevel: 3},
  configuration: [{id: "spell-slot", type: "resource", levelByResourceId: {"spell-slot.3": 3, "spell-slot.4": 4}}]};

test("a Spell Scroll casts its spell at its own level, with no slot, and the scroll's DC and attack bonus", () => {
  const scroll = scrollDefinition(fireball);
  assert.deepEqual([scroll.id, scroll.scroll, scroll.configuration, scroll.save.dc, scroll.metadata.spellLevel, scroll.tags],
    ["action:fireball:scroll", true, [], {value: 15}, 3, ["spell", "component:none", "scroll"]]);
  const bolt = scrollDefinition({id: "action:bolt", tags: ["spell"], attack: {type: "ranged", statistic: "spell"}, configuration: []});
  assert.deepEqual([spellLevelOf(bolt), bolt.attack.fixedBonus], [0, 5], "a cantrip: +5");
  assert.equal(spellLevelOf({configuration: fireball.configuration}), 3, "the lowest its slot names");
  assert.equal(spellLevelOf({metadata: {spellLevel: null}, configuration: [{id: "spell-slot", levelByResourceId: {"spell-slot": {6: 6, 7: 7}}}]}),
    6, "a null spellLevel falls to its slot choice, read in Foundry's nested shape");
  const data = scrollItemData({name: "Fireball", img: "x.webp", system: {definition: fireball, description: "<p>Boom</p>"}});
  assert.deepEqual([data.name, data.type, data.flags.wildpath.grantedActions[0].name], ["Spell Scroll (Fireball)", "gear", "Fireball (Scroll)"]);
});

test("a spell cast from an item needs no components: a wand's, a scroll's and a held spell's, not a creature's or a feature's", async t => {
  const source = (pack, name) => JSON.parse(readFileSync(`packs/_source/${pack}/${name}.json`, "utf8"));
  const components = definition => definition.tags.filter(tag => tag.startsWith("component:"));
  const silenced = [{ruleElements: WILDPATH.CONDITIONS.silenced.ruleElements, source: {name: "Silenced"}}];
  const spell = source("srd-items", "fireball-phbsplFireball00"), revivify = source("srd-items", "revivify-phbsplRevivify00");
  assert.ok(forbiddingRule(silenced, spell.system.definition), "its caster's own is stopped by Silenced");
  const wizard = {id: "wizard", system: {spellcasting: {modifier: 4}}};
  for ( const [made, name] of [[source("srd-items", "wand-of-fireballs-fireball-1jmo8r3pdhyg3000").system.definition, "a wand's"],
    [scrollDefinition(revivify.system.definition), "a scroll's, its costly material too"],
    [heldSpellEntry(revivify, wizard, 3, {gear: {name: "Ring"}, randomID: () => "x"}).system.definition, "a held spell's"]] ) {
    assert.deepEqual([components(made), made.metadata.materials, forbiddingRule(silenced, made)], [["component:none"], undefined, null], name);
  }
  // One made before that rule still carries its spell's tags: its Item drops them as it is prepared.
  const saved = globalThis.Item;
  t.after(() => { globalThis.Item = saved; });
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } prepareDerivedData() {} };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  for ( const [mark, expected] of [[{scroll: true}, ["component:none"]], [{held: {level: 3}}, ["component:none"]],
    [{}, ["component:verbal", "component:somatic", "component:material"]]] ) {
    const item = new WildPathItem({type: "action", system: {definition: {...structuredClone(spell.system.definition), ...mark}}});
    item.prepareDerivedData();
    assert.deepEqual(components(item.system.definition), expected);
  }
  // A bound Luck Blade's Wish, from a binding made before that rule; an effect on a creature gives its own spell.
  for ( const [flags, tags, expected] of [[{grantedBy: "blade", grantedByEffect: "luck"}, ["spell", "component:verbal"], ["component:none"]],
    [{grantedBy: "boots", grantedByEffect: "infusion"}, ["attack"], []], [{grantedByEffect: "effect"}, ["spell", "component:verbal"], ["component:verbal"]]] ) {
    const item = new WildPathItem({type: "action", flags: {wildpath: flags}, system: {definition: {id: "action:x", tags}}});
    item.prepareDerivedData();
    assert.deepEqual(components(item.system.definition), expected);
  }
  assert.deepEqual(components(source("srd-items", "moon-wish-7rvx7t1c3nezv000").system.definition), ["component:verbal"], "the Moon's is its creature's own");
  const mage = source("srd-creatures", "mage-mmMage0000000000").items.find(item => item.name === "Fly");
  assert.ok(components(mage.system.definition).includes("component:verbal"), "a stat block's cast keeps its own");
});

test("castsAsOwn reads a spell an item's text gives the creature itself, not one cast from the item", () => {
  assertReads(text => castsAsOwn(text, "Wish"), {none: false, reads: [
    {text: "You gain the ability to cast Wish 1d3 times. Use this ability before you draw another card.", expected: true},
    {text: "You gain the ability to cast @UUID[Compendium.dnd5e.spells24.Item.phbsplWish000000]{Wish} 1d3 times.", expected: true}
  ], misses: [{text: "While in raven form, the figurine grants you the ability to cast Wish on it."}, {text: "You can cast Wish from the blade."},
    {text: "While holding the staff, you gain the ability to cast Wish."}, {text: "You gain the ability to cast Wish while you wear the ring."},
    {text: "You gain the ability to cast Fly 1d3 times."}]});
});

test("a scroll's DC is the scroll's for a save its effect gives too, and its reader's bonus raises neither", () => {
  for ( const [file, dc] of [["irresistible-dance-phbsplOttosIrres", 17], ["dragon-s-breath-cast-phbsplDragonsBre", 13]] ) {
    const spell = JSON.parse(readFileSync(`packs/_source/srd-items/${file}.json`, "utf8"));
    const definition = scrollItemData(spell).flags.wildpath.grantedActions[0].system.definition;
    const [given] = definition.effects.flatMap(effect => effect.grantedActions ?? []);
    assert.deepEqual(given.system.definition.save.dc, {value: dc}, file);
    const reader = {getStatistic: () => ({totalModifier: 2})};
    assert.equal(spellSaveDcBonus(reader, definition, null), 0, "a Robe of the Archmagi's +2 is for its wearer's own spells");
  }
});

test("its reader's highest spell level, its attack bonus fixed, and reading it uses up one", async () => {
  assert.equal(highestSpellLevel({system: {spellcasting: {slots: [4, 3, 2, 0, 0, 0, 0, 0, 0], pact: {slots: 0, level: 0}}}}), 3);
  assert.equal(highestSpellLevel({system: {spellcasting: {slots: [], pact: {slots: 2, level: 5}}}}), 5);
  assert.equal(highestSpellLevel({system: {}}), 0);
  const statistic = resolveActorAttackStatistic({id: "a", system: {}}, {type: "ranged", statistic: "spell", fixedBonus: 7}, {tags: ["spell"]});
  assert.equal(statistic.totalModifier, 7);
  const events = [];
  const scroll = {system: {quantity: 2}, update: async changes => events.push(changes), delete: async () => events.push("gone")};
  const action = {flags: {wildpath: {grantedBy: "s"}}, actor: {items: {get: () => scroll}}};
  await consumeScrollOf(action);
  scroll.system.quantity = 1;
  await consumeScrollOf(action);
  assert.deepEqual(events, [{"system.quantity": 1}, "gone"]);
});

test("a scroll is read only by a creature with its spell on one of its classes' spell lists (2024)", async () => {
  const {onSpellList} = await import("../module/helpers/spell-scrolls.mjs");
  const {spellListsOf} = await import("../scripts/content/dnd5e-to-wildpath.mjs");
  const lists = spellListsOf([{name: "Spells", pages: [
    {type: "spells", system: {identifier: "wizard", spells: ["Compendium.dnd5e.spells24.Item.phbsplFireball00"]}},
    {type: "spells", system: {identifier: "sorcerer", spells: ["Compendium.dnd5e.spells24.Item.phbsplFireball00"]}},
    {type: "text", system: {}}]}]);
  assert.deepEqual(lists, {phbsplFireball00: ["wizard", "sorcerer"]});
  const fireball = {metadata: {spellLevel: 3, spellLists: lists.phbsplFireball00}};
  const caster = classes => ({items: classes.map(identifier => ({type: "class", system: {identifier}}))});
  assert.equal(onSpellList(caster(["wizard"]), fireball), true);
  assert.equal(onSpellList(caster(["cleric"]), fireball), false);
  assert.equal(onSpellList(caster(["cleric", "sorcerer"]), fireball), true, "a multiclass character with the list");
  assert.equal(onSpellList(caster(["cleric"]), {metadata: {spellLevel: 3}}), true, "a spell on no list");
  const knight = {items: [{type: "class", system: {identifier: "fighter"}}, {type: "subclass", system: {spellcasting: {progression: "third"}}}]};
  assert.equal(onSpellList(knight, fireball), true, "an Eldritch Knight casts from the Wizard's list");
});

test("a scroll above its reader's spells is kept on a passed check, gone on a failed one, and kept when the roll is closed", async t => {
  const saved = Object.fromEntries(["Item", "game", "ui"].map(key => [key, globalThis[key]]));
  t.after(() => Object.assign(globalThis, saved));
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const said = [];
  globalThis.ui = {notifications: {warn: text => said.push(text)}};
  const read = async ({roll=null, ability="reason", slots=[2], spell=null, configuration=null, readers=null, lists=null}={}) => {
    const [declared, gone, asked] = [[], [], []];
    said.length = 0;
    globalThis.game = {user: {}, users: {}, ...(readers ? {settings: {get: (_scope, key) => ((key === "scrollReaders") ? readers : null)}} : {}), i18n: {localize: key => key, format: key => key},
      wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }}};
    const gear = {id: "gear", system: {quantity: 1}, delete: async () => gone.push("gear")};
    const definition = spell ?? {schemaVersion: 1, id: "action:fly:scroll", label: "Fly", scroll: true, costs: {allOf: []}, metadata: {spellLevel: 3, ...(lists ? {spellLists: lists} : {})},
      range: {type: "self"}, targeting: {type: "self"}};
    const actor = {id: "a", uuid: "Actor.a", name: "Ana", type: spell ? "npc" : "character", isOwner: true, effects: [], items: Object.assign([], {get: id => (id === "gear") ? gear : null}),
      statuses: new Set(), system: {spellcasting: {ability, slots}, resources: {}, pools: []},
      rollTest: async options => { asked.push(options); return (roll === null) ? null : {total: roll}; }};
    actor.toObject = () => ({system: structuredClone(actor.system)});
    const item = new WildPathItem({id: "s", uuid: "Actor.a.Item.s", type: "action", name: "Fly (Scroll)", actor,
      flags: {wildpath: {grantedBy: "gear"}}, system: {active: true, definition, ruleElements: []}});
    actor.items.push(item);
    await item.use({configuration});
    return {cast: declared.length, gone: gone.length, asked, said: [...said]};
  };
  const passed = await read({roll: 13});
  assert.deepEqual([passed.cast, passed.gone, passed.asked], [1, 0, [{ability: "reason", judged: true}]], "DC 10 + the spell's level");
  const failed = await read({roll: 12});
  assert.deepEqual([failed.cast, failed.gone, failed.said], [0, 1, ["WILDPATH.SCROLL.Lost"]]);
  const closed = await read();
  assert.deepEqual([closed.cast, closed.gone, closed.said], [0, 0, []], "no roll is no failure");
  const able = await read({slots: [4, 3, 2]});
  assert.deepEqual([able.cast, able.gone, able.asked], [1, 0, []], "a spell of its own level needs no check");
  const unable = await read({ability: ""});
  assert.deepEqual([unable.cast, unable.gone, unable.said], [0, 0, ["WILDPATH.SCROLL.CannotRead"]]);
  // The GM's setting: the class's list (the default), any spellcaster, or anyone (with Intellect, without a spellcasting ability).
  const outcome = async options => { const {cast, asked, said} = await read({roll: 13, lists: ["wizard"], ...options}); return [cast, asked[0]?.ability ?? null, said]; };
  assert.deepEqual(await outcome({}), [0, null, ["WILDPATH.SCROLL.NotOnList"]]);
  assert.deepEqual(await outcome({readers: "classList"}), [0, null, ["WILDPATH.SCROLL.NotOnList"]]);
  assert.deepEqual(await outcome({readers: "caster"}), [1, "reason", []]);
  assert.deepEqual(await outcome({readers: "caster", ability: ""}), [0, null, ["WILDPATH.SCROLL.CannotRead"]]);
  assert.deepEqual(await outcome({readers: "anyone"}), [1, "reason", []]);
  assert.deepEqual(await outcome({readers: "anyone", ability: "", slots: []}), [1, "intellect", []], "its check stays");
  // Create Undead's level 6 scroll brings Ghouls but no Mummy, which is refused before the check that could lose it.
  const spell = scrollDefinition(srdItem("create-undead-animate-corpses").system.definition);
  const raise = creature => read({roll: 1, spell, configuration: {choices: {
    "summon-creature": spell.configuration[0].options.find(option => option.label.includes(creature)).id}}});
  const mummy = await raise("Mummy");
  assert.deepEqual([mummy.cast, mummy.gone, mummy.asked, mummy.said], [0, 0, [], ["WILDPATH.REFUSAL.SummonsNothing"]]);
  const ghoul = await raise("Ghoul");
  assert.deepEqual([ghoul.asked.length, ghoul.gone], [1, 1], "one that comes is read as ever");
});

test("a scroll read by a creature that casts no spells reads its spellcasting modifier from Intellect", async () => {
  const {actionDefinitionFromAction} = await import("../module/helpers/action-definitions.mjs");
  const read = (spellcasting, scroll) => {
    const actor = {items: [], effects: [], system: {spellcasting, abilities: {intellect: {value: 16}}}};
    const {definition} = actionDefinitionFromAction({id: "mend", type: "action", name: "Mend", actor, system: {active: true, ruleElements: [], definition: {schemaVersion: 1,
      id: "action:mend", tags: ["spell"], costs: {allOf: []}, targeting: {type: "self"}, healing: [{expression: {type: "spellcasting-modifier"}}], ...(scroll ? {scroll: true} : {})}}});
    return definition.healing[0].expression.ability ?? null;
  };
  assert.deepEqual([read({ability: ""}, true), read({ability: "wits"}, true), read({ability: ""}, false)], ["intellect", null, null]);
});
