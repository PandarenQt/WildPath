import {test} from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to run the real NPC model's update guard on the real Actor class; no Foundry schema emulation.
const keys = path => path.split(".");
class Field {}
globalThis.Actor = class {};
globalThis.foundry = {
  abstract: {TypeDataModel: class { static defineSchema() { return {}; } async _preUpdate() {} }},
  data: {fields: new Proxy({}, {get: () => Field}), ActiveEffectTypeDataModel: class {}},
  utils: {
    isEmpty: value => !value || (Object.keys(value).length === 0),
    getProperty: (object, path) => keys(path).reduce((node, key) => node?.[key], object),
    setProperty: (object, path, value) => {
      const parts = keys(path);
      const last = parts.pop();
      parts.reduce((node, key) => (node[key] ??= {}), object)[last] = value;
    }
  }
};
const {default: WildPathNPC} = await import("../module/data/actor/npc.mjs");
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {refillAfterEncounter} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");

const counter = (max, spent=0) => ({max, spent, value: max - spent, recovery: "turn"});
/** A creature whose updates pass its model's `_preUpdate`, then land on its data, as Foundry's do. */
function creature(id, {spent=0, pools=[], grants=[], controllers=[]}={}) {
  const actor = Object.assign(new WildPathActor(), {uuid: `Actor.${id}`, name: id, getGrantedResources: () => grants, writes: 0});
  actor.system = Object.assign(new WildPathNPC(), {parent: actor, companion: {controllers}, pools: structuredClone(pools),
    resources: {action: counter(1, spent), bonus: counter(1), reaction: counter(1, spent), movement: counter(30, spent * 10)}});
  const stored = () => structuredClone({resources: actor.system.resources, pools: actor.system.pools});
  actor.toObject = () => ({system: stored()});
  actor.update = async updates => {
    actor.writes++;
    const changes = {};
    for ( const [path, value] of Object.entries(updates) ) foundry.utils.setProperty(changes, path, value);
    await actor.system._preUpdate(changes, {}, {});
    for ( const [resource, given] of Object.entries(changes.system.resources ?? {}) ) Object.assign(actor.system.resources[resource], given);
    if ( changes.system.pools ) actor.system.pools = changes.system.pools;
  };
  return actor;
}
const left = actor => ["action", "bonus", "reaction", "movement"].map(id => actor.system.resources[id].value);
const pool = (actor, id) => actor.system.pools.find(entry => entry.id === id).value;
const fight = (actor, started=true) => ({id: "c", started, combatants: [{actor}]});
const pay = actor => actor.update({"system.resources.action.spent": 1, "system.resources.reaction.spent": 1, "system.resources.movement.value": 5});
const ONCE = {id: "once", value: 1, max: 1, recovery: "turn"};
const ATTACKS = {id: "multiattack", value: 2, max: 2, recovery: "none"};
const EMPTIES = [{id: "multiattack", emptiesAtTurnStart: true}];

test("an Action or Reaction paid outside a started combat is there again; in one it stays spent", async t => {
  t.after(() => { delete globalThis.game; });
  const cleric = creature("cleric");
  for ( const combats of [[], [fight(cleric, false)], [fight(creature("other"))]] ) {
    globalThis.game = {combats};
    await pay(cleric);
    assert.deepEqual(left(cleric), [1, 1, 1, 30]);
    assert.equal(cleric.system.resources.action.spent, 0);
  }
  globalThis.game = {combats: [fight(cleric)]};
  await pay(cleric);
  assert.deepEqual(left(cleric), [0, 1, 0, 5]);
});

test("Hit Points raised from 0 by hand start the death saves over, but not over death saves the same write sets", async () => {
  const saves = async (changes, value=0) => {
    const cleric = creature("cleric");
    cleric.system.resources.health = {value, max: 20};
    cleric.system.deathSaves = {successes: 1, failures: 2};
    const write = structuredClone(changes);
    await cleric.system._preUpdate(write, {}, {});
    return write.system.deathSaves ?? null;
  };
  const health = value => ({resources: {health: {value}}});
  assert.deepEqual(await saves({system: health(7)}), {successes: 0, failures: 0});
  assert.equal(await saves({system: health(0)}), null);
  assert.equal(await saves({system: health(9)}, 3), null);
  assert.deepEqual(await saves({system: {...health(7), deathSaves: {failures: 1}}}), {failures: 1});
});

test("outside a fight a once-a-turn pool is never used up, a daily one is, and a Multiattack's keeps only the attacks it has", async t => {
  t.after(() => { delete globalThis.game; });
  const monk = creature("monk", {pools: [ONCE, {id: "daily", value: 2, max: 2, recovery: "longRest"}, ATTACKS], grants: EMPTIES});
  const spend = () => monk.updatePools({once: 0, daily: pool(monk, "daily") - 1, multiattack: 1});
  globalThis.game = {combats: []};
  await spend();
  assert.deepEqual(["once", "daily", "multiattack"].map(id => pool(monk, id)), [1, 1, 1]);
  globalThis.game = {combats: [fight(monk)]};
  await spend();
  assert.deepEqual(["once", "daily", "multiattack"].map(id => pool(monk, id)), [0, 0, 1]);
});

test("a fight's end gives its creatures and those they control their turn back, and empties a Multiattack", async () => {
  const pools = [{...ONCE, value: 0}, ATTACKS];
  const [ogre, elsewhere, sphere, stranger] = [creature("ogre", {spent: 1, pools, grants: EMPTIES}), creature("elsewhere", {spent: 1}),
    creature("sphere", {spent: 1, controllers: ["Actor.ogre"]}), creature("stranger", {spent: 1, controllers: ["Actor.nobody"]})];
  const gm = {id: "gm", isGM: true};
  const game = {user: gm, users: {activeGM: gm}, combats: [fight(elsewhere)],
    scenes: [{tokens: [{actor: sphere}, {actor: stranger}, {actor: null}]}]};
  const ended = [{actor: ogre}, {actor: elsewhere}, {actor: null}];
  await refillAfterEncounter(ended, {game: {...game, user: {id: "player", isGM: false}}});
  await refillAfterEncounter(ended, {game: {...game, user: {id: "gm2", isGM: true}}});
  assert.equal(ogre.writes, 0, "only the active GM writes");
  await refillAfterEncounter(ended, {game});
  assert.deepEqual(left(ogre), [1, 1, 1, 30]);
  assert.deepEqual([pool(ogre, "once"), pool(ogre, "multiattack")], [1, 0]);
  assert.deepEqual(left(sphere), [1, 1, 1, 30], "a summon with no Combatant");
  assert.deepEqual([left(elsewhere), left(stranger)], [[0, 1, 0, 20], [0, 1, 0, 20]], "still in another fight, or no part of this one");
});
