import {test} from "node:test";
import assert from "node:assert/strict";
import {isLockAction, lockBeside, openLock} from "../module/adapters/foundry-v14-locks.mjs";
import {placedObjectData} from "../module/applications/place-object.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

/** A square Scene (100-pixel, 5-foot fields) with a thief at (0, 0) and locked objects `{at: [x, y], lock, hidden, effects}`. */
function scene(objects, {items=[], walls=[]}={}) {
  const where = {id: "scene", grid: {type: 1, size: 100, distance: 5, isSquare: true}, walls, opened: [],
    updateEmbeddedDocuments: async (type, updates) => where.opened.push([type, ...updates])};
  const token = (id, [x, y], actor, extra={}) => ({id, name: id, x, y, width: 1, height: 1, elevation: 0, parent: where, actor, ...extra,
    getCenterPoint: data => ({x: data.x + 50, y: data.y + 50}),
    getOccupiedGridSpaceOffsets: (data={}) => [{i: (data.y ?? y) / 100, j: (data.x ?? x) / 100}]});
  where.tokens = [token("thief", [0, 0], {uuid: "Actor.thief", items}), ...objects.map(({at, lock, hidden=false, effects=[]}, index) => {
    const actor = {effects, flags: {wildpath: {lock}}, update: async data => { actor.flags.wildpath.lock = {...lock,
      ...Object.fromEntries(Object.entries(data).map(([key, value]) => [key.split(".").at(-1), value]))}; }};
    return token(`object${index}`, at, actor, {hidden});
  })];
  where.tokens.get = id => where.tokens.find(each => each.id === id);
  return where;
}
const ways = (lock, options, effects) => {
  const found = lockBeside(scene([{at: [100, 0], lock, effects}], options).tokens[0]);
  return found && [found.pickDC, found.forceDC, found.opens];
};
const silence = (extra={}) => [{flags: {wildpath: {conditionEffect: {metadata: {silencesSeal: true}}}}, ...extra}];

test("a lock opens by its DCs and its key; a seal raises them or shuts every way, until an effect silences it", () => {
  assert.deepEqual(ways({pickDC: 15, forceDC: 20}), [15, 20, false]);
  assert.deepEqual(ways({pickDC: 15}), [15, null, false], "no DC, no way");
  const items = [{name: "Rusty Key"}];
  assert.deepEqual([ways({key: "rusty key "}, {items}), ways({key: "rusty key"})], [[null, null, true], [null, null, false]]);
  assert.deepEqual(ways({pickDC: 15, forceDC: 20, key: "rusty key", seal: {bonus: 10}}, {items}), [25, 30, false], "the key does not turn");
  assert.deepEqual(ways({pickDC: 15, forceDC: 20, seal: {}}), [null, null, false]);
  assert.deepEqual(ways({pickDC: 15, forceDC: 20, seal: {}}, {}, silence()), [15, 20, false]);
  assert.deepEqual(ways({pickDC: 15, seal: {}}, {}, silence({disabled: true})), [null, null, false]);
  assert.deepEqual([ways({seal: {}}), ways({seal: {}}, {}, silence())], [[null, null, false], [null, null, true]], "held by the seal alone");
});

test("only the nearest locked object within 5 feet, never an open one or one the GM hides", () => {
  const lock = {pickDC: 12};
  const beside = objects => lockBeside(scene(objects).tokens[0])?.token.id ?? null;
  assert.equal(beside([{at: [200, 0], lock}]), null);
  assert.equal(beside([{at: [100, 0], lock: {...lock, open: true}}, {at: [0, 100], lock: null}, {at: [100, 100], lock, hidden: true}]), null);
  assert.equal(beside([{at: [100, 0], lock}, {at: [0, 0], lock}]), "object1");
});

test("the three lock Actions are offered only while their way is open, against the lock's own DC", () => {
  const actor = {uuid: "Actor.thief"};
  const built = (id, lock) => commonAction(actor, id, {lock})?.system.definition ?? null;
  const lock = {pickDC: 15, forceDC: null, opens: false};
  assert.deepEqual([built("picklock", lock).check, built("forcelock", lock), built("openlock", lock), built("picklock", null)],
    [{ability: "agility", tool: "thief", dc: {value: 15}}, null, null, null]);
  assert.deepEqual(built("forcelock", {...lock, forceDC: 20}).check, {ability: "might", skill: "athletics", dc: {value: 20}});
  for ( const id of ["picklock", "forcelock", "openlock"] ) assert.equal(validateActionDefinition(built(id, {pickDC: 1, forceDC: 1, opens: true})).ok, true, id);
  assert.deepEqual([isLockAction("common:picklock"), isLockAction("common:disarm"), isLockAction("Item.picklock")], [true, false, false]);
});

test("once one succeeds the active GM opens the lock and the drawn doors in its space, judging the lock again", async t => {
  const saved = [globalThis.ChatMessage, globalThis.foundry];
  t.after(() => { [globalThis.ChatMessage, globalThis.foundry] = saved; });
  const said = [];
  globalThis.ChatMessage = {create: async ({content}) => said.push(content), getSpeaker: () => ({})};
  globalThis.foundry = {utils: {escapeHTML: text => text}};
  const walls = [{id: "door", c: [200, 0, 200, 100], door: 1, ds: 2}, {id: "wall", c: [100, 0, 200, 0], door: 0, ds: 0},
    {id: "ajar", c: [100, 100, 200, 100], door: 1, ds: 1}, {id: "far", c: [500, 0, 500, 100], door: 1, ds: 2}];
  const where = scene([{at: [100, 0], lock: {pickDC: 15}}], {walls});
  const run = (id, success, user="gm") => openLock({options: {action: {uuid: `common:${id}`}}, state: {source: {tokenId: "thief"}, results: {checkResolution: {success}}}},
    {game: {user: {id: user}, users: {activeGM: {id: "gm"}}, scenes: new Map([["scene", where]]), i18n: {localize: key => key, format: (key, data) => `${key} ${data.name} ${data.lock}`}}});
  assert.deepEqual([await run("picklock", false), await run("forcelock", true), await run("openlock"), await run("disarm", true), await run("picklock", true, "player")],
    [null, null, null, null, null]);
  assert.deepEqual([where.opened, said], [[], []]);
  assert.equal((await run("picklock", true)).id, "object0");
  assert.deepEqual([where.tokens[1].actor.flags.wildpath.lock, where.opened, said],
    [{pickDC: 15, open: true, doorway: true}, [["Wall", {_id: "door", ds: 1}]], ["<p>WILDPATH.LOCK.Opened thief object0</p>"]]);
  assert.equal(await run("picklock", true), null, "open already");
  // Its duplicated Scene has the same Token ids; a hidden creature is not named.
  const copy = scene([{at: [100, 0], lock: {pickDC: 15}}]);
  copy.id = "copy";
  copy.tokens[0].hidden = true;
  where.tokens[1].actor.flags.wildpath.lock.open = false;
  await openLock({options: {action: {uuid: "common:picklock"}}, state: {source: {tokenId: "thief", sceneId: "copy"}, results: {checkResolution: {success: true}}}},
    {game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: new Map([["scene", where], ["copy", copy]]), i18n: {localize: () => "Someone", format: (key, data) => `${data.name} ${data.lock}`}}});
  assert.deepEqual([where.tokens[1].actor.flags.wildpath.lock.open, copy.tokens[1].actor.flags.wildpath.lock.open, said.at(-1)], [false, true, "<p>Someone object0</p>"]);
});

test("the GM's tool gives a placed object the lock typed, and none when nothing is", () => {
  assert.equal(placedObjectData({name: "Chest", pickDC: null, forceDC: null, key: " ", sealed: false, sealBonus: 10}).flags, undefined);
  const lock = placedObjectData({name: "Chest", pickDC: 15, forceDC: "20", key: " Rusty Key ", sealed: true, sealBonus: null}).flags.wildpath.lock;
  assert.deepEqual(lock, {pickDC: 15, forceDC: 20, key: "Rusty Key", seal: {}});
  assert.deepEqual(placedObjectData({name: "Vault", sealed: true, sealBonus: 10}).flags.wildpath.lock, {seal: {bonus: 10}});
});

test("an effect that silences a seal says so with true or false", () => {
  const silencing = silencesSeal => validateActionDefinition({schemaVersion: 1, id: "hush", label: "Hush", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, effects: [{id: "hush", type: "effect", name: "Hushed", slug: "hushed", duration: {value: 10, units: "minutes"}, ruleElements: [], metadata: {silencesSeal}}]}).ok;
  assert.deepEqual([silencing(true), silencing("yes")], [true, false]);
});
