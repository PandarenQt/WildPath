import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {resolveActorAttackStatistic} from "../module/helpers/combat-statistics.mjs";
import {heldLevels, heldSpellEntry} from "../module/helpers/spell-scrolls.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {releaseHeldSpell, spellSaveDcBonus, storeHeldSpell} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {heldSpellCapacity} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

const SPELL_DC = {type: "add", terms: [{type: "constant", value: 8}, {type: "proficiency-bonus"}, {type: "spellcasting-modifier"}]};
const slot = levels => ({id: "spell-slot", type: "resource", cost: {anyOf: levels.map(level => [{capability: `spell-slot.${level}`, amount: 1}])},
  levelByResourceId: Object.fromEntries(levels.map(level => [`spell-slot.${level}`, level]))});
const base = {schemaVersion: 1, costs: {allOf: [{capability: "action", amount: 1}]}, metadata: {spellLevel: 1}};

// A wizard with Intelligence 18 (+4) at level 5 (+3): DC 15, spell attack +7.
const caster = {id: "wizard", system: {details: {level: 5}, spellcasting: {modifier: 4, ability: "intelligence"}, abilities: {intelligence: {value: 18}}}};
const cure = {id: "cure", name: "Cure Wounds", img: "cure.webp", system: {description: "<p>Heal</p>", definition: {...base,
  id: "action:cure", tags: ["spell"], healing: [{id: "h", expression: {type: "add", terms: [{type: "dice", number: 2, faces: 8},
    {type: "spellcasting-modifier"}]}}], configuration: [slot([1, 2, 3])]}}};
const bolt = {id: "bolt", name: "Chromatic Orb", img: "orb.webp", system: {definition: {...base, id: "action:orb", tags: ["spell"],
  attack: {type: "ranged", statistic: "spell", proficient: true}, configuration: [slot([1, 2])]}}};
const hold = {id: "hold", name: "Hold Person", system: {definition: {...base, id: "action:hold", tags: ["spell"],
  save: {ability: "wisdom", dc: {valueExpression: SPELL_DC}}, configuration: [slot([2, 3])]}}};

let ids = 0;
const randomID = () => `r${++ids}`;

test("a held spell is its storer's: DC, spell attack bonus and spellcasting modifier fixed, free at its stored level", () => {
  const ring = {name: "Ring"};
  const healed = heldSpellEntry(cure, caster, 2, {gear: ring, randomID});
  const definition = healed.system.definition;
  assert.equal(healed.name, "Cure Wounds (Ring)");
  assert.deepEqual(definition.held, {level: 2});
  assert.match(definition.id, /^action:cure:held:r\d+$/u);
  assert.deepEqual(definition.healing[0].expression.terms[1], {type: "constant", value: 4}, "the storer's modifier, not the caster's");
  assert.deepEqual([definition.configuration[0].cost, definition.configuration[0].metadata.freeCastLevel], [{anyOf: [[]]}, 2]);
  assert.deepEqual(definition.costs, base.costs, "its own casting time is still paid");
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(heldSpellEntry(hold, caster, 3, {gear: ring, randomID}).system.definition.save.dc, {value: 15});
  assert.equal(heldSpellEntry(bolt, caster, 1, {gear: ring, randomID}).system.definition.attack.fixedBonus, 7);
  assert.notEqual(heldSpellEntry(cure, caster, 1, {gear: ring, randomID}).system.definition.id, definition.id, "each held copy is its own");
});

// A storer in a Robe of the Archmagi: +2 to its spell save DC (`dc.spell`) and +1 here to its spell attacks (`attack.spell`).
const robed = {...caster, getStatistic: domains => ({totalModifier: [domains].flat().includes("dc.spell") ? 2
  : [domains].flat().includes("attack.spell") ? 1 : 0})};

test("a held spell keeps its storer's DC and attack bonuses, and never takes its bearer's", () => {
  const held = heldSpellEntry(hold, robed, 3, {gear: {name: "Ring"}, randomID}).system.definition;
  assert.deepEqual([held.save.dc, held.spellDcBonus], [{value: 15}, 2]);
  assert.equal(heldSpellEntry(bolt, robed, 1, {gear: {name: "Ring"}, randomID}).system.definition.attack.fixedBonus, 8, "+7 and the robe's +1");
  const own = heldSpellEntry(bolt, robed, 1, {gear: {name: "Ring"}, randomID});
  assert.deepEqual([robed, caster].map(actor => resolveActorAttackStatistic(actor, own.system.definition.attack, {item: own}).totalModifier), [8, 8],
    "whoever casts it: its storer's bonus once, its bearer's not");
  // Exhaustion (-2 to any attack roll) is its caster's as it is cast, not its storer's as it was stored: neither missed nor twice.
  const tired = {...caster, getStatistic: domains => ({totalModifier: [domains].flat().includes("attack") ? -2 : 0})};
  const stored = heldSpellEntry(bolt, tired, 1, {gear: {name: "Ring"}, randomID}).system.definition.attack;
  assert.deepEqual([stored.fixedBonus, ...[caster, tired].map(actor => resolveActorAttackStatistic(actor, stored).totalModifier)], [7, 7, 5]);
  assert.equal(heldSpellEntry(hold, caster, 3, {gear: {name: "Ring"}, randomID}).system.definition.spellDcBonus, 0);
  // Cast by a bearer with its own +2: the storer's bonus is added, the bearer's is not.
  assert.equal(spellSaveDcBonus(robed, {...held, spellDcBonus: 0}, null), 0, "a plain storer's held spell, a robed bearer");
  assert.equal(spellSaveDcBonus(caster, held, null), 2, "a robed storer's held spell, a plain bearer");
  assert.equal(spellSaveDcBonus(robed, hold.system.definition, null), 2, "an ordinary cast still reads its caster");
  assert.equal(validateActionDefinition(held).ok, true);
  assert.equal(validateActionDefinition({...held, spellDcBonus: 1.5}).ok, false);
});

test("a held spell keeps its rules and source, and a summon it makes matches its storer", () => {
  const shield = {id: "shield", name: "Shield", system: {definition: {...base, id: "action:shield", tags: ["spell"],
    costs: {allOf: [{capability: "reaction", amount: 1}]}, configuration: [slot([1])]},
  ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "attack.hit"}}]},
  flags: {wildpath: {source: {id: "phbsplShield0000"}}}};
  const entry = heldSpellEntry(shield, caster, 1, {gear: {name: "Ring"}, randomID});
  assert.deepEqual(entry.system.ruleElements, shield.system.ruleElements, "its reaction Trigger offers it");
  assert.notEqual(entry.system.ruleElements, shield.system.ruleElements, "a copy");
  assert.deepEqual(entry.flags, {wildpath: {source: {id: "phbsplShield0000"}}}, "its cast level is recorded under the spell");
  const weapon = {id: "weapon", name: "Spiritual Weapon", system: {definition: {...base, id: "action:weapon", tags: ["spell"],
    configuration: [slot([2, 3])], summon: {actorRef: "Actor.w", match: {attacks: true}}}}};
  assert.deepEqual(heldSpellEntry(weapon, robed, 2, {gear: {name: "Ring"}, randomID}).system.definition.summon.match,
    {attacks: 7, modifier: 4}, "its spell attack modifier as match.attacks reads it, and its modifier");
  const sphere = {...weapon, system: {definition: {...weapon.system.definition, summon: {actorRef: "Actor.s", match: {saves: true}}}}};
  assert.deepEqual(heldSpellEntry(sphere, robed, 2, {gear: {name: "Ring"}, randomID}).system.definition.summon.match,
    {saves: 17, modifier: 4}, "its DC with its dc.spell bonus");
});

test("storeSpell and held are validated", () => {
  const store = {...base, id: "action:store", configuration: [], storeSpell: {choiceId: "held-spell", capacity: 5}};
  assert.equal(validateActionDefinition(store).ok, true);
  assert.equal(validateActionDefinition({...store, storeSpell: {choiceId: "held-spell", capacity: 0}}).ok, false);
  assert.equal(validateActionDefinition({...store, storeSpell: {capacity: 5}}).ok, false);
  assert.deepEqual([true, "yes"].map(replaces => validateActionDefinition({...store, storeSpell: {...store.storeSpell, replaces}}).ok), [true, false]);
  assert.equal(validateActionDefinition({...base, id: "action:held", held: {level: 10}}).ok, false);
  assert.equal(validateActionDefinition({...base, id: "action:held", held: {level: 3}}).ok, true);
});

/** An Actor holding `items` (by id), recording what it creates. */
function holderOf(items) {
  const created = [];
  const byId = new Map(items.map(item => [item.id, item]));
  return {created, actor: {system: caster.system, items: {get: id => byId.get(id) ?? null},
    createEmbeddedDocuments: async (_type, data) => { created.push(...data); return data; }}};
}

/** Gear whose `grantedActions` updates are applied to it. */
function gearOf(entries=[]) {
  const gear = {id: "ring", name: "Ring of Spell Storing", flags: {wildpath: {grantedActions: entries}},
    update: async changes => { gear.flags.wildpath.grantedActions = changes["flags.wildpath.grantedActions"]; }};
  return gear;
}

const storeEvent = (actor, level, choices=[{id: "held-spell", value: "cure"}]) => ({options: {actor, action: {flags: {wildpath: {grantedBy: "ring"}}}},
  state: {actionDefinition: {storeSpell: {choiceId: "held-spell", capacity: 5}}, configuration: {castingLevel: level, choices}}});

test("a spell cast into gear is held there while its levels fit, and expended without effect once they don't", async () => {
  const gear = gearOf();
  const {actor, created} = holderOf([gear, cure]);
  await storeHeldSpell(storeEvent(actor, 3), {randomID});
  assert.equal(heldLevels(gear), 3);
  assert.deepEqual([created.length, created[0].flags.wildpath.grantedBy, created[0].name], [1, "ring", "Cure Wounds (Ring of Spell Storing)"]);
  await storeHeldSpell(storeEvent(actor, 2), {randomID});
  assert.equal(heldLevels(gear), 5, "exactly full");
  assert.equal(await storeHeldSpell(storeEvent(actor, 1), {randomID}), null, "a sixth level is expended");
  assert.deepEqual([heldLevels(gear), created.length], [5, 2]);
  const declined = storeEvent(actor, 1);
  declined.state.configuration.trace = [{status: "decline", data: {declined: true}}];
  assert.equal(await storeHeldSpell(declined, {randomID}), null);
  assert.equal(await storeHeldSpell({...storeEvent(actor, 1), state: {actionDefinition: {}, configuration: {castingLevel: 1}}}), null,
    "an Action without storeSpell stores nothing");
});

test("gear that holds the last spell put in it (replaces) lets go of the earlier one, its own Actions kept", async () => {
  const gear = gearOf([{name: "Glow", system: {definition: {id: "action:glow"}}}]);
  const actor = {system: caster.system, items: Object.assign([gear, cure], {get(id) { return this.find(item => item.id === id) ?? null; }}),
    async createEmbeddedDocuments(_type, data) { const made = data.map(entry => ({...entry, id: `item-${entry.system.definition.id}`})); this.items.push(...made); return made; },
    async deleteEmbeddedDocuments(_type, ids) { this.items.splice(0, Infinity, ...this.items.filter(item => !ids.includes(item.id))); }};
  const store = level => { const event = storeEvent(actor, level); event.state.actionDefinition.storeSpell.replaces = true; return storeHeldSpell(event, {randomID}); };
  const held = () => gear.flags.wildpath.grantedActions.map(entry => entry.system.definition.held?.level ?? null);
  await store(3);
  await store(4);
  assert.deepEqual([held(), actor.items.length], [[null, 4], 3]);
  assert.equal(await store(6), null, "too high for it alone");
  assert.deepEqual(held(), [null, 4], "the earlier one stays");
});

test("a held spell cast leaves its gear and its creature; another Action does not", async () => {
  const entry = heldSpellEntry(cure, caster, 2, {gear: {name: "Ring"}, randomID});
  const other = heldSpellEntry(hold, caster, 3, {gear: {name: "Ring"}, randomID});
  const gear = gearOf([entry, other]);
  let deleted = 0;
  const action = {system: entry.system, flags: {wildpath: {grantedBy: "ring"}}, delete: async () => { deleted += 1; }};
  action.actor = holderOf([gear]).actor;
  await releaseHeldSpell({options: {action}, state: {actionDefinition: {id: entry.system.definition.id}, configuration: {}}});
  assert.deepEqual([gear.flags.wildpath.grantedActions.length, deleted], [2, 0], "an Action not held leaves nothing");
  const declined = {trace: [{status: "decline", data: {declined: true}}]};
  await releaseHeldSpell({options: {action}, state: {actionDefinition: entry.system.definition, configuration: declined}});
  assert.deepEqual([gear.flags.wildpath.grantedActions.length, deleted], [2, 0], "a declined cast keeps it");
  await releaseHeldSpell({options: {action}, state: {actionDefinition: entry.system.definition, configuration: {}}});
  assert.deepEqual([gear.flags.wildpath.grantedActions, deleted, heldLevels(gear)], [[other], 1, 3]);
});

test("a held spell cast as a reaction leaves its gear, found on its creature by its definition id", async () => {
  const entry = heldSpellEntry(cure, caster, 2, {gear: {name: "Ring"}, randomID});
  const gear = gearOf([entry]);
  let deleted = 0;
  const action = {system: entry.system, flags: {wildpath: {grantedBy: "ring"}}, delete: async () => { deleted += 1; }};
  const actor = {items: [gear, action], get: undefined};
  actor.items.get = id => actor.items.find(item => item.id === id);
  action.actor = actor;
  await releaseHeldSpell({options: {actor}, state: {actionDefinition: entry.system.definition, configuration: {}}});
  assert.deepEqual([gear.flags.wildpath.grantedActions, deleted], [[], 1]);
});

test("the converter reads gear holding spells cast into it", () => {
  const store = "It can store up to 3 levels worth of spells. Any creature can cast a spell of level 1 through 2 into the gem. "
    + "While you hold the gem, you can cast any spell stored in it.";
  assertReads(heldSpellCapacity, {
    reads: [{name: "a gem", text: store, expected: {capacity: 3, maxLevel: 2}},
      {name: "levels of spells", text: store.replace("levels worth of", "levels of"), expected: {capacity: 3, maxLevel: 2}}],
    misses: [{name: "no casting from it", text: store.replace("you can cast any spell stored in it", "it glows")},
      {name: "a catalogue of kinds", text: `Gem (Rare). ${store} Shard (Legendary). It shines.`},
      {name: "a spell storing nothing", text: "You cast a spell of level 1 through 3 at a creature."}]});
});

test("the SRD's spell-holding gear stores spells up to its capacity", () => {
  const read = file => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${file}`, "utf8"));
  const ring = read("ring-of-spell-storing-store-a-spell-hd7gremovve60000.json").system.definition;
  const ioun = read("ioun-stone-of-reserve-dmgReserveIounSt.json").system.definition;
  assert.deepEqual([ring.storeSpell, ioun.storeSpell], [{choiceId: "held-spell", capacity: 5}, {choiceId: "held-spell", capacity: 4}]);
  assert.equal(read("ring-of-spell-storing-dmgRingOfSpellSt.json").flags.wildpath.grants[0], "hd7gremovve60000");
  for ( const definition of [ring, ioun] ) {
    assert.equal(validateActionDefinition(definition).ok, true);
    assert.equal(definition.costs.allOf[0].capability, "action", "storing costs an Action and a slot, never free");
    assert.ok(definition.configuration[1].cost.anyOf.every(option => option.length === 1));
  }
});

test("a magic item's stated DC takes no bonus of its bearer's, on its save, its effects' or its lasting area's; a staff at the holder's DC does", () => {
  const read = name => {
    const folder = new URL("../packs/_source/srd-items/", import.meta.url);
    const file = fs.readdirSync(folder).find(entry => entry.startsWith(name));
    return JSON.parse(fs.readFileSync(new URL(file, folder), "utf8")).system.definition;
  };
  for ( const name of ["wand-of-binding-hold-person", "crystal-ball-scrying-", "eyes-of-charming-charm-person"] ) {
    assert.equal(spellSaveDcBonus(robed, read(name), null), 0, name);
  }
  // The actions the runtime runs from a Web's area, each a use of its own.
  const web = read("wand-of-web-web").area.persistence.triggers.map(trigger => trigger.action);
  assert.ok(web.length);
  for ( const action of web ) assert.equal(spellSaveDcBonus(robed, action, null), 0, "a Web's trigger");
  assert.equal(spellSaveDcBonus(robed, read("staff-of-fire-fireball"), null), 2, "your spell save DC");
  assert.equal(spellSaveDcBonus(robed, read("staff-of-power-hold-monster"), null), 2, "your spell save DC, and its repeated save");
});
