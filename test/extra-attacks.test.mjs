import {test} from "node:test";
import assert from "node:assert/strict";
import {packDocuments} from "./fixtures/packed.mjs";
import "./fixtures/foundry-actor-globals.mjs";

const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const ITEMS = packDocuments("srd-items");
const CLASSES = packDocuments("srd-classes");

/** A creature with these class levels, everything its classes grant by then (their real pack Items) and `more` by name. */
function character(levels, more=[]) {
  const ids = new Set();
  const items = Object.entries(levels).map(([name, level]) => {
    const found = CLASSES.find(entry => (entry.type === "class") && (entry.name === name));
    for ( const step of found.system.advancement ) if ( (step.type === "grant") && (step.level <= level) ) {
      for ( const uuid of step.items ) ids.add(uuid.split(".").pop());
    }
    return {...found, id: found._id, system: {...found.system, levels: level}};
  });
  const granted = ITEMS.filter(item => ids.has(item._id) || more.includes(item.name));
  items.push(...granted.map(item => ({...item, id: item._id})));
  return Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", type: "character", items, effects: [],
    statuses: new Set(), system: {pools: [], classes: Object.entries(levels).map(([name, level]) => ({id: name.toLowerCase(), name, level}))},
    allApplicableEffects: () => []});
}
const uses = (actor, pool) => actor.getGrantedResources().filter(grant => grant.id === pool).reduce((total, grant) => total + grant.maximum, 0);
const extra = (levels, more) => uses(character(levels, more), "extra-attack");

test("extra attacks from the real class Items: a Fighter's grow at 11 and 20, two classes' Extra Attack counts once", () => {
  assert.deepEqual([4, 5, 11, 20].map(level => extra({Fighter: level})), [0, 1, 2, 3]);
  assert.equal(extra({Fighter: 5, Barbarian: 5}), 1);
  assert.equal(extra({Fighter: 11, Barbarian: 5}), 2);
});

test("Thirsting Blade is an Extra Attack, which another class's does not add to; Devouring Blade makes it two", () => {
  assert.equal(extra({Warlock: 5}, ["Thirsting Blade"]), 1);
  assert.equal(extra({Warlock: 12}, ["Thirsting Blade", "Devouring Blade"]), 2);
  assert.equal(extra({Fighter: 5, Warlock: 5}, ["Thirsting Blade"]), 1);
});

test("each class has its own Channel Divinity uses, one pool for all of a class's Actions", () => {
  const both = levels => ["cleric", "paladin"].map(name => uses(character(levels), `channel-divinity-${name}`));
  assert.deepEqual(both({Cleric: 2, Paladin: 11}), [2, 3]);
  assert.deepEqual(both({Paladin: 3, Cleric: 18}), [4, 2]);
  assert.deepEqual(both({Cleric: 6, Paladin: 2}), [3, 0], "a Paladin has none before level 3");
  assert.equal(uses(character({Monk: 5}), "monk-s-focus"), 5);
});

test("every pack Action spending a Channel Divinity spends its own class's", () => {
  const spent = ITEMS.flatMap(item => (item.system.definition?.costs?.allOf ?? []).filter(cost => String(cost.capability).startsWith("channel-divinity"))
    .map(cost => [item.name, cost.capability.slice("channel-divinity-".length)]));
  assert.deepEqual(Object.fromEntries(spent), {"Abjure Foes": "paladin", "Channel Divinity": "paladin", "Sacred Weapon": "paladin",
    "Channel Divinity (Divine Spark: Heal)": "cleric", "Channel Divinity (Divine Spark: Save)": "cleric", "Channel Divinity (Turn Undead)": "cleric",
    "Preserve Life": "cleric", "Sear Undead": "cleric"});
});

/** That character as an Actor whose updates are stored; `stored()` is its pools' values by id. */
function stored(levels, pools=[]) {
  const source = {system: {pools}};
  const actor = Object.assign(new WildPathActor(), character(levels), {flags: {}, toObject: () => structuredClone(source),
    update: async data => {
      if ( !data["system.pools"] ) return;
      source.system.pools = structuredClone(data["system.pools"]);
      actor.system.pools = structuredClone(source.system.pools);
    }});
  for ( const item of actor.items ) item.toObject = () => { const {toObject, ...data} = item; return structuredClone(data); };
  actor.system.pools = structuredClone(pools);
  actor.system.resources = {};
  return {actor, stored: () => Object.fromEntries(source.system.pools.filter(pool => pool.id.startsWith("channel")).map(pool => [pool.id, pool.value]))};
}

test("a rest gives each class's Channel Divinity back, a new class brings its own, and losing one class leaves the other's", async t => {
  const {game, ChatMessage} = globalThis;
  t.after(() => Object.assign(globalThis, {game, ChatMessage}));
  globalThis.game = {i18n: {localize: key => key, format: key => key}, settings: {get: () => null}, wildpath: {}};
  const {actor, stored: values} = stored({Cleric: 6, Paladin: 3});
  await actor.syncItemRecords();
  assert.deepEqual(values(), {"channel-divinity-cleric": 3, "channel-divinity-paladin": 2});
  await actor.updatePools({"channel-divinity-cleric": 0, "channel-divinity-paladin": 1});
  await actor.rest("shortRest");
  assert.deepEqual(values(), {"channel-divinity-cleric": 1, "channel-divinity-paladin": 2}, "a Short Rest: one of each");
  await actor.updatePools({"channel-divinity-paladin": 0});
  await actor.rest("longRest");
  assert.deepEqual(values(), {"channel-divinity-cleric": 3, "channel-divinity-paladin": 2}, "a Long Rest: all of both");

  await actor.updatePools({"channel-divinity-cleric": 1});
  actor.items = actor.items.filter(item => item.name !== "Channel Divinity");
  await actor.syncItemRecords({prune: true});
  assert.deepEqual(values(), {"channel-divinity-cleric": 1}, "the level that gave the Paladin's taken back");
});

test("a refresh drops a count its Items no longer give, and keeps a full one full when its maximum rises", async () => {
  const {refreshItems} = await import("../module/adapters/foundry-v14-pack-refresh.mjs");
  const pool = (id, value, max) => ({id, label: id, value, max, base: 0, bonus: 0, recovery: "never"});
  const grant = (id, maximum) => ({schemaVersion: 1, id, type: "GrantResource", data: {resourceId: id, label: id, maximum, recovery: "never"}});
  const {actor} = stored({}, [pool("lamp", 0, 0), pool("rod", 1, 1), pool("wand", 1, 3)]);
  const gear = (id, rules) => ({id, name: `A ${id}`, type: "gear", system: {active: true, ruleElements: rules}, parent: actor, flags: {},
    toObject() { return structuredClone({name: this.name, type: "gear", system: this.system}); }});
  const items = [gear("lamp", [grant("lamp", 0)]), gear("rod", [grant("rod", 1)]), gear("wand", [grant("wand", 3)])];
  actor.items = items;
  const next = {lamp: [], rod: [grant("rod", 10)], wand: [grant("wand", 7)]};
  // The data model's own work: a pool's maximum follows its grant.
  const prepare = () => { for ( const entry of actor.system.pools ) entry.max = next[entry.id][0]?.data.maximum ?? entry.max; };
  const {update} = actor;
  actor.update = async data => { await update(data); prepare(); };
  actor.updateEmbeddedDocuments = async (_type, updates) => {
    for ( const update of updates ) items.find(item => item.id === update._id).system.ruleElements = update["system.ruleElements"];
    prepare();
    return updates;
  };
  await refreshItems(items.map(item => ({item, changes: {system: {ruleElements: next[item.id]}, flags: {}}})),
    {ForcedReplacement: {create: value => value}, Item: {updateDocuments: async () => assert.fail("not a world Item")}});
  assert.deepEqual(actor.toObject().system.pools.map(({id, value}) => [id, value]), [["rod", 10], ["wand", 1]]);
});

test("Refresh items on a character from before: each class's own pool starts with the uses the shared one had left", async () => {
  const {refreshItems} = await import("../module/adapters/foundry-v14-pack-refresh.mjs");
  const shared = {id: "channel-divinity", label: "Channel Divinity", value: 1, max: 3, base: 0, bonus: 0, recovery: "longRest"};
  const old = () => {
    const made = stored({Cleric: 6, Paladin: 3}, [structuredClone(shared)]);
    made.stale = made.actor.items.filter(item => item.name.startsWith("Channel Divinity")).map(item => {
      const changes = {system: {ruleElements: item.system.ruleElements}, flags: {}};
      item.system = {...item.system, ruleElements: JSON.parse(JSON.stringify(item.system.ruleElements).replace(/channel-divinity-(?:cleric|paladin)/g, "channel-divinity"))};
      return {item: Object.assign(item, {parent: made.actor, toObject: () => structuredClone({system: item.system})}), changes};
    });
    made.actor.updateEmbeddedDocuments = async (_type, updates) => {
      for ( const {_id, ...data} of updates ) {
        for ( const [path, value] of Object.entries(data) ) made.actor.items.find(item => item.id === _id).system[path.slice("system.".length)] = value;
      }
      void made.actor.syncItemRecords();
    };
    return made;
  };
  const all = old();
  assert.equal(all.stale.length, 4);
  await refreshItems(all.stale, {});
  assert.deepEqual(all.stored(), {"channel-divinity-cleric": 1, "channel-divinity-paladin": 1});
  assert.equal(all.actor.system.pools.find(pool => pool.id === "channel-divinity-cleric").label, "Channel Divinity (Cleric)");
  const some = old();
  await refreshItems(some.stale.filter(({item}) => item.name === "Channel Divinity"), {});
  assert.deepEqual(some.stored(), {"channel-divinity": 1, "channel-divinity-paladin": 1}, "one still granted by an unchecked Item stays");

  // An Item whose book is not converted again, or homebrew: its cost would have no pool left.
  const extra = (made, name, definition) => {
    const item = {id: name, name, type: "action", parent: made.actor, system: {definition}};
    item.toObject = () => structuredClone({system: item.system});
    made.actor.items.push(item);
    return item;
  };
  const mixed = old();
  const homebrew = extra(mixed, "Homebrew", {costs: {allOf: [{type: "resource", capability: "channel-divinity", amount: 1}]}});
  const other = {item: extra(mixed, "Other", {id: "old"}), changes: {system: {definition: {id: "new"}}, flags: {}}};
  const before = mixed.stale.map(({item}) => structuredClone(item.system));
  const result = await refreshItems([...mixed.stale, other], {ForcedReplacement: {create: value => value}});
  assert.deepEqual([result.count, result.held], [1, [{actor: mixed.actor, label: "Channel Divinity", by: [homebrew]}]]);
  assert.deepEqual(mixed.stale.map(({item}) => item.system), before, "those using the shared pool stay as they were");
  assert.deepEqual(mixed.stored(), {"channel-divinity": 1});
  assert.equal(other.item.system.definition.id, "new", "an Item that has nothing to do with it is refreshed");
  // Only a tag of that name: nothing spends it, so nothing is held.
  homebrew.system.definition = {tags: ["channel-divinity"]};
  assert.deepEqual(await refreshItems(mixed.stale, {}), {count: 4, held: []});
  assert.deepEqual(mixed.stored(), {"channel-divinity-cleric": 1, "channel-divinity-paladin": 1});
});
