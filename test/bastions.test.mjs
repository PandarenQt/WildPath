import {test} from "node:test";
import assert from "node:assert/strict";
import {canAddSpecial, defendersLost, mapProblems, mapSize, recruited, specialSlots, tradeSale} from "../module/helpers/bastions.mjs";
import {admitFacility, askBastionTurn, bastionTurn, payFacility} from "../module/applications/bastions.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";

globalThis.foundry = {utils: {escapeHTML: text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
  unescapeHTML: text => text.replaceAll("&lt;", "<").replaceAll("&amp;", "&")}};

test("a Bastion's special facility slots and map size grow with its character's level", () => {
  assert.deepEqual([4, 5, 8, 9, 13, 17, 20].map(specialSlots), [0, 2, 2, 4, 5, 6, 6]);
  assert.deepEqual([5, 9, 13, 17].map(mapSize), [12, 16, 20, 24]);
});

test("a special facility needs character level 5, its own level, and a free slot", () => {
  assert.equal(canAddSpecial({level: 4})?.key, "WILDPATH.BASTION.TooYoung");
  assert.equal(canAddSpecial({level: 5, facilityLevel: 9})?.key, "WILDPATH.BASTION.TooLow");
  assert.equal(canAddSpecial({level: 5, facilityLevel: 5, specialCount: 2})?.key, "WILDPATH.BASTION.NoSlot");
  assert.equal(canAddSpecial({level: 9, facilityLevel: 5, specialCount: 2}), null);
});

test("a Bastion map is refused squares outside it, shared squares, and a facility past its space", () => {
  const facilities = {a: "cramped", b: "roomy"};
  assert.deepEqual(mapProblems([{x: 0, y: 0, facilityId: "a"}, {x: 1, y: 0, facilityId: "b"}], {size: 12, facilities}), []);
  const problems = mapProblems([{x: 12, y: 0, facilityId: "b"}, {x: 0, y: 0, facilityId: "b"}, {x: 0, y: 0, facilityId: "a"},
    ...[1, 2, 3, 4].map(x => ({x, y: 1, facilityId: "a"}))], {size: 12, facilities});
  assert.deepEqual(problems.map(problem => problem.key), ["WILDPATH.BASTION.MapOutside", "WILDPATH.BASTION.MapOverlap", "WILDPATH.BASTION.MapTooBig"]);
  assert.deepEqual(problems[2].data, {id: "a", count: 5, most: 4});
});

test("orders: Recruit adds up to 4 within what the facilities house, Trade sells at its profit, an attack costs each 1", () => {
  assert.equal(recruited(0, 12), 4);
  assert.equal(recruited(10, 12), 2);
  assert.equal(recruited(12, 12), 0);
  assert.equal(tradeSale(500, 10), 550);
  assert.equal(defendersLost([1, 3, 1, 6, 2, 1]), 3);
});

test("a Bastion turn: the orders issued its special facilities, and a quiet one when every facility maintains", () => {
  const facility = (name, kind, order) => ({type: "facility", name, system: {kind, current: {order}}});
  const busy = bastionTurn({items: [facility("Bedroom", "basic", "maintain"), facility("Arcane Study", "special", "craft"),
    facility("Garden", "special", "maintain")]});
  assert.deepEqual([busy.orders.map(entry => [entry.facility.name, entry.order]), busy.quiet], [[["Arcane Study", "craft"]], false]);
  assert.equal(bastionTurn({items: [facility("Garden", "special", "maintain")]}).quiet, true);
  assert.equal(bastionTurn({items: [facility("Bedroom", "basic", "maintain")]}).quiet, false, "no special facility: no Bastion turn");
});

test("facilities added together count against the slots and the gold, as one at a time would", () => {
  const actor = gp => ({type: "character", name: "Bastion", items: [], system: {details: {level: 5}, currency: {gp}}});
  const special = {type: "facility", system: {kind: "special", level: 5}};
  const basic = size => ({type: "facility", system: {kind: "basic", size}});
  const batch = {special: 0, basic: 0, cost: 0};
  const rich = actor(1000);
  assert.deepEqual([special, special, special].map(data => admitFacility(rich, data, batch).ok), [true, true, false], "2 slots at 5th");
  assert.deepEqual([basic("cramped"), basic("roomy"), basic("cramped"), basic("cramped")].map(data => admitFacility(rich, data, batch).cost),
    [0, 0, 500, 500], "the first two are free");
  assert.equal(batch.cost, 1000);
  assert.equal(admitFacility(rich, basic("cramped"), batch).ok, false, "the batch already spends all 1,000 gp");
});

/** A character with `gp`, whose coins are saved a moment after each write, and what its payments say. */
function builder(t, gp) {
  const [posted, warned, whispered] = [[], [], []];
  const actor = {uuid: "Actor.builder", name: "Ana", system: {currency: {gp}}, items: new Map(),
    async update(data) { await new Promise(resolve => setTimeout(resolve, 5)); this.system.currency = data["system.currency"]; return this; }};
  setGlobals(t, {ChatMessage: {create: async ({content, whisper}) => (whisper ? whispered.push([content, whisper]) : posted.push(content)),
    getSpeaker: () => ({}), getWhisperRecipients: () => [{id: "gm"}]}, ui: {notifications: {warn: text => warned.push(text)}},
    game: {i18n: {format: (key, {facility, cost}) => [key.split(".").pop(), facility, cost].filter(Boolean).join(" ")}}});
  const gold = () => Object.entries({pp: 10, gp: 1, sp: 0.1, cp: 0.01}).reduce((sum, [coin, worth]) => sum + ((actor.system.currency[coin] ?? 0) * worth), 0);
  const built = name => {
    const facility = {id: name, name, actor, delete: async () => actor.items.delete(name)};
    actor.items.set(name, facility);
    return facility;
  };
  return {actor, posted, warned, whispered, gold, built, names: () => [...actor.items.keys()]};
}

test("a built facility's cost comes off its character's coins, and the chat says so", async t => {
  const {posted, warned, gold, built, names} = builder(t, 2000);
  await payFacility(built("Bedroom"), {cost: 500, days: 20});
  assert.deepEqual([gold(), posted, warned, names()], [1500, ["Built Bedroom 500"], [], ["Bedroom"]]);
});

test("two facilities built together both cost their price; one deleted before its turn costs nothing", async t => {
  const {posted, warned, gold, built} = builder(t, 2000);
  const both = [payFacility(built("Bedroom"), {cost: 500, days: 20}), payFacility(built("Parlor"), {cost: 1000, days: 45})];
  const gone = built("Kitchen");
  both.push(payFacility(gone, {cost: 500, days: 20}));
  await gone.delete();
  await Promise.all(both);
  assert.deepEqual([gold(), posted, warned], [500, ["Built Bedroom 500", "Built Parlor 1000"], []]);
});

test("coins spent before a facility was paid: a warning, the facility gone, nothing taken and no message", async t => {
  const {posted, warned, whispered, gold, built, names} = builder(t, 100);
  await payFacility(built("Bedroom"), {cost: 500, days: 20});
  assert.deepEqual([gold(), names(), posted, warned, whispered], [100, [], [], ["CantBuild 500"], []]);
});

test("coins that could not be saved, or whose change was refused: the facility goes, and an error is kept", async t => {
  const {actor, posted, whispered, gold, built, names} = builder(t, 2000);
  actor.update = async () => undefined;
  await payFacility(built("Bedroom"), {cost: 500, days: 20});
  actor.update = async () => { throw new Error("no connection"); };
  await assert.rejects(payFacility(built("Parlor"), {cost: 500, days: 20}), /no connection/);
  assert.deepEqual([gold(), names(), posted, whispered], [2000, [], [], []]);
});

test("an unpaid facility that can't be removed is whispered to the GM; one whose coins were saved before an error stays", async t => {
  const {actor, whispered, gold, built, names} = builder(t, 100);
  t.mock.method(console, "error", () => {});
  await payFacility(Object.assign(built("Bedroom"), {delete: async () => { throw new Error("refused"); }}), {cost: 500, days: 20});
  await payFacility(Object.assign(built("Parlor"), {delete: async () => undefined}), {cost: 500, days: 20});
  assert.deepEqual([gold(), whispered], [100, [["Unpaid Bedroom 500", ["gm"]], ["Unpaid Parlor 500", ["gm"]]]]);
  actor.system.currency = {gp: 2000};
  actor.update = async data => { actor.system.currency = data["system.currency"]; throw new Error("a hook"); };
  await assert.rejects(payFacility(built("Kitchen"), {cost: 500, days: 20}), /a hook/);
  assert.deepEqual([gold(), names(), whispered.length], [1500, ["Bedroom", "Parlor", "Kitchen"], 2]);
});

test("a Bastion turn runs only on the active GM, and an order its player gave while it ran stays for the next turn", async t => {
  const {runBastionTurn} = await import("../module/applications/bastions.mjs");
  const updates = [];
  const facility = {name: "Workshop", system: {kind: "special", current: {order: "craft", craft: "Item.boots", progress: 0}},
    update: async data => {
      updates.push(data);
      // The player re-orders while the turn runs: after the craft's progress is written, before the reset.
      if ( "system.current.progress" in data ) facility.system.current.order = "trade";
    }};
  const actor = {type: "character", hasPlayerOwner: true, name: "Hero", items: [{...facility, type: "facility"}], system: {bastion: {}}};
  actor.items = [facility];
  facility.type = "facility";
  const messages = [];
  const game = (self, active) => ({user: {id: self}, users: {activeGM: {id: active}}, actors: [actor], time: {advance: async () => {}}});
  setGlobals(t, {fromUuid: async () => ({name: "Boots", type: "gear", system: {price: 5000, rarity: "rare"}, flags: {}})});
  await runBastionTurn({game: game("gm2", "gm1"), ChatMessage: {create: async data => { messages.push(data); }}});
  assert.deepEqual([updates.length, messages.length], [0, 0], "not the active GM: nothing runs");
  await runBastionTurn({game: game("gm1", "gm1"), ChatMessage: {create: async data => { messages.push(data); }}});
  assert.equal(messages.length, 1);
  assert.equal(facility.system.current.order, "trade", "the order given mid-turn is not reset to Maintain");
  assert.deepEqual(updates.map(data => Object.keys(data)), [["system.current.order"], ["system.current.progress"]],
    "Maintain is written before the order is carried out, never over the player's new order after it");
});

test("a shared Bastion pools its members' ground on a square grid just large enough", async () => {
  const {pooledSquares, sharedGrid} = await import("../module/helpers/bastions.mjs");
  assert.deepEqual([pooledSquares(5, null), pooledSquares(5), pooledSquares(9, 500), pooledSquares(5, 0), pooledSquares(5, "lots")],
    [144, 144, 256, 0, 0], "null is all its ground; more than it has (after a level lost) is clamped; garbage is none");
  const member = (level, squares=null) => ({system: {details: {level}, bastion: {shared: {id: "g", squares}}}});
  assert.deepEqual(sharedGrid([member(5), member(5)]), {capacity: 288, size: 17});
  assert.deepEqual(sharedGrid([member(5, 0), member(5, 144)]), {capacity: 144, size: 12});
  assert.deepEqual(sharedGrid([]), {capacity: 0, size: 0});
});

test("characters carrying the same shared id are one Bastion; one sharing none is a Bastion of its own", async () => {
  const {bastionGroups} = await import("../module/helpers/bastions.mjs");
  const character = (id, shared="") => ({id, system: {bastion: {shared: {id: shared, squares: null}}}});
  const groups = bastionGroups([character("a", "g"), character("b"), character("c", "g"), character("d")]);
  assert.deepEqual([...groups].map(([id, members]) => [id, members.map(member => member.id)]), [["g", ["a", "c"]], ["b", ["b"]], ["d", ["d"]]]);
});

test("a shared map: more squares than its ground, members' facilities apart, and nothing removed when it shrinks", () => {
  const facilities = {"a.f1": "cramped", "b.f1": "cramped"};
  const cells = [0, 1, 2, 3].map(x => ({x, y: 0, facilityId: "a.f1"})).concat([0, 1, 2].map(x => ({x, y: 1, facilityId: "b.f1"})));
  assert.deepEqual(mapProblems(cells, {size: 12, facilities, most: 7}), [], "the same item id under two members counts apart");
  assert.deepEqual(mapProblems(cells, {size: 12, facilities, most: 6}).map(problem => problem.key), ["WILDPATH.BASTION.MapFull"]);
  assert.deepEqual(mapProblems([...cells, {x: 0, y: 0, facilityId: "b.f1"}], {size: 12, facilities, most: 20}).map(problem => problem.key),
    ["WILDPATH.BASTION.MapOverlap"], "two members on one square");
  // A member leaves: the ground shrinks to 2 by 2, and every square is still there to be shown as a problem.
  const shrunk = mapProblems(cells, {size: 2, facilities, most: 4});
  assert.deepEqual([shrunk[0].key, shrunk.filter(problem => problem.key === "WILDPATH.BASTION.MapOutside").length, cells.length],
    ["WILDPATH.BASTION.MapFull", 3, 7]);
});

test("in a shared Bastion each member keeps its own slots and draws its own event", () => {
  const special = {type: "facility", system: {kind: "special", level: 5}};
  const member = level => ({type: "character", name: "Member", system: {details: {level}, bastion: {shared: {id: "g", squares: null}}},
    items: [{...special, system: {...special.system, current: {order: "maintain"}}}, {...special, system: {...special.system, current: {order: "maintain"}}}]});
  assert.equal(admitFacility(member(5), special).ok, false, "a level-5 member beside a level-17 one still has 2 slots");
  assert.equal(admitFacility(member(17), special).ok, true);
  assert.deepEqual([member(5), member(17)].map(actor => bastionTurn(actor).quiet), [true, true]);
});

/** Writes `data`'s dotted paths into `target`, as Document#update would. */
const writer = target => async data => {
  for ( const [path, value] of Object.entries(data) ) {
    const keys = path.split(".");
    const last = keys.pop();
    keys.reduce((object, key) => (object[key] ??= {}), target)[last] = value;
  }
};

test("an Attack that leaves a Bastion no defenders shuts a special facility down for its next turn", async t => {
  const {runBastionTurn} = await import("../module/applications/bastions.mjs");
  const facility = name => {
    const item = {type: "facility", name, system: {kind: "special", current: {order: "maintain"}}};
    item.update = writer(item);
    return item;
  };
  const workshop = facility("Workshop");
  const garden = facility("Garden");
  const actor = {type: "character", hasPlayerOwner: true, name: "Hero", items: [workshop, garden], system: {bastion: {defenders: 1}}};
  actor.update = writer(actor);
  const events = ["Attack", "All Is Well"];
  const table = {results: {size: 1}, draw: async () => ({results: [{name: events.shift()}]})};
  const messages = [];
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [actor], time: {advance: async () => {}},
    packs: [{documentName: "RollTable", getIndex: async () => [{name: "Bastion Events", _id: "t"}], getDocument: async () => table}]};
  const ChatMessage = {create: async data => { messages.push(data.content); }};
  const rolls = [];
  // Every d6 a 1, and the d2 picking the facility a 2: the Garden.
  setGlobals(t, {Roll: class {
    constructor(formula) { this.formula = formula; }
    async evaluate() {
      rolls.push(this.formula);
      Object.assign(this, {total: 2, dice: [{results: Array.from({length: 6}, () => ({result: 1}))}]});
      return this;
    }
  }});
  await runBastionTurn({game, ChatMessage});
  assert.deepEqual([actor.system.bastion.defenders, garden.system.current.shutDown, workshop.system.current.shutDown, rolls],
    [0, true, undefined, ["6d6", "1d2"]]);
  assert.match(messages[0], /WILDPATH\.BASTION\.ShutDown/);
  garden.system.current.order = "craft";
  await runBastionTurn({game, ChatMessage});
  assert.equal(garden.system.current.shutDown, false, "repaired after the turn it sat out");
  assert.equal(garden.system.current.order, "craft", "its order was not carried out, and waits");
  assert.match(messages[1], /WILDPATH\.BASTION\.Repaired/);
  assert.match(messages[1], /WILDPATH\.BASTION\.EventDrawn/, "a shut facility counts as maintaining: the Bastion still has its event");
});

test("a Bastion turn's card keeps a name with a <, and an event read from its table's HTML shows its & once", async t => {
  const {runBastionTurn} = await import("../module/applications/bastions.mjs");
  const garden = {type: "facility", name: "Garden", system: {kind: "special", current: {order: "maintain"}}};
  const actor = {type: "character", hasPlayerOwner: true, name: "Bob <the Bold>", items: [garden], system: {bastion: {}}};
  const table = {results: {size: 1}, draw: async () => ({results: [{description: "<p>Trade &amp;&nbsp;Travel</p>"}]})};
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [actor], time: {advance: async () => {}},
    packs: [{documentName: "RollTable", getIndex: async () => [{name: "Bastion Events", _id: "t"}], getDocument: async () => table}]};
  setGlobals(t, {game: {i18n: {localize: key => key, format: (_key, {name, event}) => `${name}: ${event}`}}});
  const messages = [];
  await runBastionTurn({game, ChatMessage: {create: async data => { messages.push(data.content); }}});
  assert.match(messages[0], /<li>Bob &lt;the Bold>: Trade &amp; Travel<\/li>/);
});

test("a shared Bastion map edits only this user's members, keeps squares off the grid, and saves each its own", async t => {
  const saved = {foundry: globalThis.foundry, game: globalThis.game, ui: globalThis.ui};
  t.after(() => Object.assign(globalThis, saved));
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { constructor(options) { this.options = options; } render() {} }}}};
  const {WildPathBastionMap} = await import("../module/applications/bastion-map.mjs");
  const itemsOf = list => Object.assign(list, {get: id => list.find(item => item.id === id), has: id => list.some(item => item.id === id)});
  const updates = [];
  const member = (id, isOwner, facilities, cells) => ({id, name: id, type: "character", isOwner, items: itemsOf(facilities),
    system: {details: {level: 5}, bastion: {shared: {id: "g", squares: null}, map: {cells}}}, update: async data => { updates.push([id, data]); }});
  const ann = member("ann", true, [{id: "f1", type: "facility", name: "Garden", system: {size: "roomy"}},
    {id: "f2", type: "facility", name: "Study", system: {size: "cramped"}}], [{x: 30, y: 0, facilityId: "f1"}, {x: 2, y: 0, facilityId: "f2"}]);
  const bob = member("bob", false, [{id: "f1", type: "facility", name: "Forge", system: {size: "cramped"}}], [{x: 1, y: 0, facilityId: "f1"}]);
  const warns = [];
  globalThis.game = {actors: [ann, bob], user: {isGM: false}, i18n: {format: key => key, localize: key => key}};
  globalThis.ui = {notifications: {warn: message => warns.push(message), info: () => {}}};
  const map = new WildPathBastionMap(ann);
  assert.equal(map.options.id, "wildpath-bastion-map-shared-g");
  const context = await map._prepareContext();
  assert.equal(context.size, 17, "two level-5 members pool 288 squares");
  assert.deepEqual(context.problems, ["WILDPATH.BASTION.MapOutside"], "the square off the grid is kept, as a problem");
  assert.deepEqual([context.rows[0][1].readonly, context.rows[0][2].readonly], [true, false], "Bob's square is his");
  assert.deepEqual(context.groups.map(group => group.facilities.map(facility => [facility.id, facility.pickable, facility.used])),
    [[["ann.f1", true, 1], ["ann.f2", true, 1]], [["bob.f1", false, 1]]]);
  const {pick, clear, save} = WildPathBastionMap.DEFAULT_OPTIONS.actions;
  await save.call(map);
  assert.deepEqual([warns.length, updates.length], [1, 0], "a map with problems is not saved");
  pick.call(map, null, {dataset: {facilityId: "bob.f1"}});
  assert.equal(map.selected, null, "another member's facility can't be picked");
  pick.call(map, null, {dataset: {facilityId: "ann.f1"}});
  clear.call(map);
  await save.call(map);
  assert.deepEqual(updates, [["ann", {"system.bastion.map.cells": [{x: 2, y: 0, facilityId: "f2"}]}]], "only Ann is written, in her own ids");
});

test("a Bastion map open since before another's save keeps both: its own edits go over what is stored now", async t => {
  const saved = {foundry: globalThis.foundry, game: globalThis.game, ui: globalThis.ui};
  t.after(() => Object.assign(globalThis, saved));
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { constructor(options) { this.options = options; } render() {} }}}};
  const {WildPathBastionMap} = await import("../module/applications/bastion-map.mjs");
  for ( const shared of ["g", ""] ) {
    const items = [{id: "f1", type: "facility", name: "Garden", system: {size: "roomy"}}, {id: "f2", type: "facility", name: "Study", system: {size: "cramped"}}];
    Object.assign(items, {get: id => items.find(item => item.id === id), has: id => items.some(item => item.id === id)});
    const ann = {id: "ann", name: "ann", type: "character", isOwner: true, items, system: {details: {level: 5},
      bastion: {shared: {id: shared, squares: null}, map: {cells: [{x: 0, y: 0, facilityId: "f1"}, {x: 5, y: 5, facilityId: "f2"}]}}},
      update: async data => { ann.system.bastion.map.cells = data["system.bastion.map.cells"]; }};
    globalThis.game = {actors: [ann], user: {isGM: true}, i18n: {format: key => key, localize: key => key}};
    globalThis.ui = {notifications: {warn: () => assert.fail("no problems"), info: () => {}}};
    const {pick, clear, save} = WildPathBastionMap.DEFAULT_OPTIONS.actions;
    const squares = () => ann.system.bastion.map.cells.map(({x, y, facilityId}) => `${x},${y},${facilityId}`).sort();
    const map = new WildPathBastionMap(ann);
    // This window clears the Study; meanwhile another client moves the Garden.
    pick.call(map, null, {dataset: {facilityId: "ann.f2"}});
    clear.call(map);
    ann.system.bastion.map.cells = [{x: 1, y: 0, facilityId: "f1"}, {x: 5, y: 5, facilityId: "f2"}];
    const context = await map._prepareContext();
    assert.deepEqual([context.rows[0][0].title, context.rows[0][1].title !== "", context.rows[5][5].title], ["", true, ""], "a redraw shows both");
    // And once more, unseen until the save.
    ann.system.bastion.map.cells = [{x: 1, y: 0, facilityId: "f1"}, {x: 2, y: 0, facilityId: "f1"}, {x: 5, y: 5, facilityId: "f2"}];
    await save.call(map);
    assert.deepEqual(squares(), ["1,0,f1", "2,0,f1"]);
    ann.system.bastion.map.cells = [{x: 3, y: 0, facilityId: "f1"}];
    await save.call(map);
    assert.deepEqual(squares(), ["3,0,f1"], "its saved edits are not edits any more");
  }
});

test("an open Bastion map follows its members' facilities: one added, removed or given another space", async t => {
  const saved = {foundry: globalThis.foundry, game: globalThis.game, Hooks: globalThis.Hooks};
  t.after(() => Object.assign(globalThis, saved));
  globalThis.foundry = {utils: {hasProperty: (object, key) => key in object}, applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { constructor(options) { this.options = options; } render() { this.renders = (this.renders ?? 0) + 1; } async _onFirstRender() {} _onClose() {} }}}};
  const hooks = new Map();
  globalThis.Hooks = {on: (name, listener) => { hooks.set(name, listener); return name; }, off: (name, id) => hooks.delete(id)};
  const {WildPathBastionMap} = await import("../module/applications/bastion-map.mjs?follows");
  const member = (id, shared) => ({id, type: "character", isOwner: true, items: [], system: {bastion: {shared: {id: shared}}}});
  const [ann, bob, eve] = [member("ann", "g"), member("bob", "g"), member("eve", "")];
  globalThis.game = {actors: [ann, bob, eve]};
  const map = new WildPathBastionMap(ann);
  await map._onFirstRender({}, {});
  for ( const name of ["createItem", "updateItem", "deleteItem"] ) hooks.get(name)({type: "facility", parent: bob});
  assert.equal(map.renders, 3);
  hooks.get("updateItem")({type: "gear", parent: ann});
  hooks.get("updateItem")({type: "facility", parent: eve});
  assert.equal(map.renders, 3);
  map._onClose({});
  assert.equal(hooks.size, 0);
});

test("a Bastion map is laid out from the keyboard: arrows move, Space gives a square, Delete clears it, and Tab comes back to it", async t => {
  const saved = {foundry: globalThis.foundry, game: globalThis.game};
  t.after(() => Object.assign(globalThis, saved));
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { constructor(options) { this.options = options; } get id() { return this.options.id; } render() { this.renders = (this.renders ?? 0) + 1; } _onRender() {} }}}};
  const {WildPathBastionMap} = await import("../module/applications/bastion-map.mjs?keyboard");
  const items = [{id: "f1", type: "facility", name: "Study", system: {size: "cramped"}}];
  Object.assign(items, {get: id => items.find(item => item.id === id), has: id => items.some(item => item.id === id)});
  const ann = {id: "ann", name: "ann", type: "character", isOwner: true, items, system: {details: {level: 5}, bastion: {map: {cells: []}}}};
  globalThis.game = {actors: [ann], user: {isGM: false}, i18n: {format: key => key, localize: key => key}};
  const map = new WildPathBastionMap(ann);
  const [on, cells] = [{}, new Map()];
  let focused;
  const cell = (x, y) => cells.get(`${x},${y}`) ?? cells.set(`${x},${y}`, {dataset: {x: `${x}`, y: `${y}`}, setAttribute(name, value) { this[name] = value; },
    closest() { return this; }, focus() { focused = this; on.focusin({target: this}); }}).get(`${x},${y}`);
  const grid = {addEventListener: (type, listener) => { on[type] = listener; }, querySelector: selector => {
    if ( selector === '[tabindex="0"]' ) return [...cells.values()].find(entry => entry.tabindex === "0") ?? null;
    const [x, y] = selector.match(/-?\d+/gu).map(Number);
    return ((x >= 0) && (y >= 0)) ? cell(x, y) : null;
  }};
  map.element = {querySelector: () => grid};
  map._onRender({}, {});
  let kept = 0;
  const press = (key, modifiers={}) => on.keydown({target: focused, key, preventDefault: () => { kept++; }, ...modifiers});
  const owned = async () => (await map._prepareContext()).rows.flat().filter(entry => entry.title).map(({x, y}) => [x, y]);
  cell(0, 0).focus();
  press("ArrowLeft");
  assert.equal(focused, cell(0, 0), "the edge holds");
  press("ArrowRight");
  press("ArrowDown");
  press(" ");
  assert.deepEqual(await owned(), [], "no facility picked yet");
  map.selected = "ann.f1";
  press(" ");
  assert.deepEqual([await owned(), map.renders], [[[1, 1]], 1]);
  const stops = (await map._prepareContext()).rows.flat().filter(entry => entry.stop).map(({x, y}) => [x, y]);
  assert.deepEqual(stops, [[1, 1]], "one stop for Tab: where it was left");
  assert.deepEqual([...cells.values()].filter(entry => entry.tabindex === "0"), [cell(1, 1)]);
  kept = 0;
  press("Tab");
  press("z", {ctrlKey: true});
  assert.equal(kept, 0, "other keys are the browser's and Foundry's");
  press("Delete");
  assert.deepEqual(await owned(), []);
  ann.isOwner = false;
  press(" ");
  press("ArrowUp");
  assert.deepEqual([await owned(), focused], [[], cell(1, 0)], "who only looks can move over it");
  // Foundry reads the keys of a focused div as the Scene's: Delete would delete the selected Tokens.
  const {readFileSync} = await import("node:fs");
  const template = readFileSync(new URL("../templates/apps/bastion-map.hbs", import.meta.url), "utf8");
  assert.match(template, /<div class="bastion-cell[^]*?data-keyboard-focus="true"/u);
  assert.match(template, /role="grid"[^]*role="row"[^]*role="gridcell"/u);
});

test("covering an ally's losses: one at a time from the member with the most defenders, the earlier on a tie", async () => {
  const {coverLosses} = await import("../module/helpers/bastions.mjs");
  assert.deepEqual(coverLosses(5, [{id: "a", defenders: 3}, {id: "b", defenders: 3}, {id: "c", defenders: 1}]),
    {by: [{id: "a", lost: 3}, {id: "b", lost: 2}], rest: 0});
  assert.deepEqual(coverLosses(4, [{id: "a", defenders: 1}, {id: "b", defenders: 0}]), {by: [{id: "a", lost: 1}], rest: 3},
    "what they can't cover is the attacked member's");
  assert.deepEqual([coverLosses(2, []), coverLosses(0, [{id: "a", defenders: 5}]), coverLosses("x", [{id: "a", defenders: "y"}])],
    [{by: [], rest: 2}, {by: [], rest: 0}, {by: [], rest: 0}]);
});

test("a Bastion turn lists a shared Bastion's lines under its members, and a covering member takes an Attack's losses", async () => {
  const {runBastionTurn} = await import("../module/applications/bastions.mjs");
  const character = (id, shared, defenders, order="maintain", cover=false) => {
    const facility = {type: "facility", name: `${id}-facility`, system: {kind: "special", current: {order}}};
    facility.update = writer(facility);
    const actor = {id, type: "character", hasPlayerOwner: true, name: id, items: [facility],
      system: {bastion: {defenders, shared: {id: shared, squares: null, cover}}}};
    actor.update = writer(actor);
    return actor;
  };
  // Six 1s on the Attack: Ann, attacked first, would lose every defender she has.
  const turn = async actors => {
    const events = ["Attack", "All Is Well"];
    const table = {results: {size: 1}, draw: async () => ({results: [{name: events.shift()}]})};
    const messages = [];
    const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors, time: {advance: async () => {}},
      packs: [{documentName: "RollTable", getIndex: async () => [{name: "Bastion Events", _id: "t"}], getDocument: async () => table}]};
    const previous = globalThis.Roll;
    globalThis.Roll = class {
      async evaluate() { return Object.assign(this, {total: 1, dice: [{results: Array.from({length: 6}, () => ({result: 1}))}]}); }
    };
    try {
      await runBastionTurn({game, ChatMessage: {create: async data => { messages.push(data.content); }}});
    } finally { globalThis.Roll = previous; }
    return messages;
  };
  const ann = character("Ann", "g", 1);
  const cal = character("Cal", "", 0, "harvest");
  const bob = character("Bob", "g", 10, "maintain", true);
  const messages = await turn([ann, cal, bob]);
  assert.deepEqual([ann.system.bastion.defenders, bob.system.bastion.defenders, ann.items[0].system.current.shutDown], [1, 9, undefined],
    "Bob takes Ann's one loss, so Ann keeps her defender and nothing shuts down");
  const none = character("Ann", "g", 0);
  const cover = character("Bob", "g", 10, "maintain", true);
  await turn([none, cover]);
  assert.deepEqual([none.system.bastion.defenders, cover.system.bastion.defenders, none.items[0].system.current.shutDown], [0, 10, true],
    "with no defenders Ann has nothing to cover: Bob loses none, and her facility shuts down");
  const [content] = messages;
  const at = key => content.indexOf(key);
  assert.ok((at("WILDPATH.BASTION.Order") < at("WILDPATH.BASTION.SharedTitle")) && (at("WILDPATH.BASTION.SharedTitle") < at("WILDPATH.BASTION.Attack")),
    "the solo Bastion's lines first, then the shared one's under its heading");
  assert.equal(content.split("<h4>").length, 2, "one heading for the shared Bastion");
  assert.match(content, /WILDPATH\.BASTION\.Covered/);
  assert.match(content, /WILDPATH\.BASTION\.EventDrawn/, "Bob draws his own event");
});

test("a craft with a recipe takes its components when done, and waits while they are missing", async t => {
  const {runBastionTurn, canCraft} = await import("../module/applications/bastions.mjs");
  const previous = globalThis.fromUuid;
  t.after(() => { globalThis.fromUuid = previous; });
  const system = {price: 0, recipe: {components: [{item: "Ore", quantity: 2}], days: 1, cost: 0}};
  const ring = {name: "Ring", type: "gear", system, flags: {}, toObject: () => ({name: "Ring", system: {...system, quantity: 1}})};
  assert.equal(canCraft(ring), true, "its recipe is enough without a price");
  globalThis.fromUuid = async () => ring;
  const facility = {type: "facility", name: "Forge", system: {kind: "special", current: {order: "craft", craft: "Item.ring", progress: 0}}};
  facility.update = writer(facility);
  const ore = {id: "ore", type: "gear", name: "Ore", system: {quantity: 1}};
  ore.update = writer(ore);
  const actor = {type: "character", hasPlayerOwner: true, name: "Hero", items: [facility, ore], system: {currency: {}, bastion: {defenders: 0}},
    createEmbeddedDocuments: async (type, data) => { actor.items.push(...data); return data; },
    deleteEmbeddedDocuments: async (type, ids) => { actor.items = actor.items.filter(item => !ids.includes(item.id)); }};
  actor.update = writer(actor);
  const cards = [];
  const turn = () => runBastionTurn({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [actor], time: {advance: async () => {}}}, ChatMessage: {create: async ({content}) => void cards.push(content)}});
  await turn();
  assert.match(cards[0], /BASTION\.CraftLacks/);
  assert.deepEqual([ore.system.quantity, facility.system.current.craft], [1, "Item.ring"]);
  ore.system.quantity = 2;
  facility.system.current.order = "craft";
  await turn();
  assert.deepEqual(actor.items.map(item => item.name), ["Forge", "Ring"]);
});

test("an order that fails at any write is put back and said in chat, and the next turn sells, buys, crafts, stocks and recruits once", async () => {
  const {runBastionTurn} = await import("../module/applications/bastions.mjs");
  const orders = {
    sale: [{name: "Storehouse", order: "trade", trade: {stockMax: 500, stock: 100, profit: 10}}, {gp: 0}, {gp: 110}],
    purchase: [{name: "Storehouse", order: "trade", trade: {stockMax: 500, stock: 0, profit: 10}}, {gp: 50}, {gp: 0}],
    armory: [{name: "Armory", order: "trade", trade: {stockMax: 0, stock: 0}}, {gp: 150}, {gp: 50}],
    crafted: [{name: "Workshop", order: "craft", craft: "Item.rope"}, {gp: 30}, {gp: 20}],
    crafting: [{name: "Workshop", order: "craft", craft: "Item.boots"}, {gp: 30}, {gp: 30}],
    recruit: [{name: "Barrack", order: "recruit", defenders: 12}, {gp: 0}, {gp: 0}]
  };
  const made = {"Item.rope": {name: "Rope", type: "gear", system: {price: 20}, flags: {}, toObject: () => ({_id: "r", name: "Rope", system: {price: 20, quantity: 5}})},
    "Item.boots": {name: "Boots", type: "gear", system: {price: 5000, rarity: "rare"}, flags: {}}};
  // Every document write (and the chat card) counts; the `failAt`th throws before it changes anything.
  const world = (key, failAt) => {
    const [{name, order, craft, trade, defenders}, gp] = structuredClone(orders[key]);
    let writes = 0;
    const tick = () => { if ( ++writes === failAt ) throw new Error("injected"); };
    const facility = {type: "facility", name, system: {kind: "special", defenders, trade, current: {order, craft, progress: 0}}};
    facility.update = async data => { tick(); await writer(facility)(data); };
    const actor = {type: "character", hasPlayerOwner: true, name: "Hero", items: [facility],
      system: {currency: {pp: 0, ...gp, ep: 0, sp: 0, cp: 0}, bastion: {defenders: 0}},
      update: async data => { tick(); await writer(actor)(data); },
      createEmbeddedDocuments: async (type, data) => { tick(); actor.items.push(...data); return data; }};
    const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [actor], time: {advance: async () => {}}};
    const cards = [];
    return {turn: () => runBastionTurn({game, ChatMessage: {create: async ({content}) => { tick(); cards.push(content); }}}),
      writes: () => writes, card: () => cards.at(-1), state: () => JSON.parse(JSON.stringify({system: actor.system, items: actor.items}))};
  };
  const previous = [globalThis.fromUuid, globalThis.Roll, console.error];
  const logged = [];
  console.error = (...args) => logged.push(args);
  globalThis.fromUuid = async uuid => made[uuid];
  // The next turn after the chat card failed: every order is done, so a quiet Bastion's d100 event, which writes nothing.
  globalThis.Roll = class { async evaluate() { return Object.assign(this, {total: 50}); } };
  try {
    for ( const key of Object.keys(orders) ) {
      const once = world(key);
      await once.turn();
      const expected = once.state();
      const {pp, gp} = expected.system.currency;
      assert.equal((pp * 10) + gp, orders[key][2].gp, `${key}: its gold after one turn`);
      for ( let failAt = 1; failAt <= once.writes(); failAt++ ) {
        const failed = world(key, failAt);
        // Only the chat card, the turn's last write, fails the turn; a character's error is a line on it.
        if ( failAt === once.writes() ) await assert.rejects(failed.turn(), /injected/);
        else {
          await failed.turn();
          assert.ok(failed.card().includes("WILDPATH.BASTION.Failed<"), `${key}: write ${failAt} failed, and the chat says so`);
          assert.equal(logged.at(-1)[1].message, "injected");
        }
        await failed.turn();
        assert.deepEqual(failed.state(), expected, `${key}: write ${failAt} failed, and the next turn carried the order out`);
      }
    }
    const results = Object.fromEntries(Object.keys(orders).map(key => [key, world(key)]));
    for ( const {turn} of Object.values(results) ) await turn();
    const [sale, purchase, armory, crafted, crafting, recruit] = Object.values(results).map(({state}) => state());
    assert.deepEqual([sale.items[0].system.trade.stock, purchase.items[0].system.trade.stock, armory.items[0].system.trade.stock,
      crafted.items.length, crafted.items[0].system.current, crafting.items[0].system.current.progress, recruit.system.bastion.defenders],
    [0, 50, 1, 2, {order: "maintain", craft: "", progress: 0}, 7, 4]);
  } finally { [globalThis.fromUuid, globalThis.Roll, console.error] = previous; }
});

test("one character's failed order does not stop the turn: the others are carried out, time moves on, and the chat lists all", async () => {
  const {runBastionTurn} = await import("../module/applications/bastions.mjs");
  const character = (name, current, gp) => {
    const facility = {type: "facility", name: "Workshop", system: {kind: "special", current}};
    facility.update = writer(facility);
    const actor = {type: "character", hasPlayerOwner: true, name, items: [facility], system: {currency: {gp}, bastion: {}},
      createEmbeddedDocuments: async () => []};
    actor.update = writer(actor);
    return actor;
  };
  // Bea's crafted item is refused (Foundry resolves a refused creation with none made): her coins and craft are put back.
  const [ann, bea, cal] = [character("Ann", {order: "maintain"}, 0), character("Bea", {order: "craft", craft: "Item.rope", progress: 0}, 30),
    character("Cal", {order: "maintain"}, 0)];
  let advanced = 0;
  const messages = [];
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [ann, bea, cal], time: {advance: async () => { advanced++; }}};
  const previous = [globalThis.fromUuid, globalThis.Roll, console.error];
  console.error = () => {};
  globalThis.fromUuid = async () => ({name: "Rope", type: "gear", system: {price: 20}, flags: {}, toObject: () => ({_id: "r", name: "Rope", system: {}})});
  globalThis.Roll = class { async evaluate() { return Object.assign(this, {total: 50}); } };
  try {
    await runBastionTurn({game, ChatMessage: {create: async ({content}) => { messages.push(content); }}});
    assert.equal(advanced, 1);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].match(/WILDPATH\.BASTION\.Event</g).length, 2, "Ann and Cal each have their event");
    assert.ok(messages[0].includes("WILDPATH.BASTION.Failed<"), "Bea's error is a line on the card");
    assert.deepEqual([bea.system.currency.gp, bea.items[0].system.current], [30, {order: "craft", craft: "Item.rope", progress: 0}],
      "Bea paid nothing and her order is still issued");
  } finally { [globalThis.fromUuid, globalThis.Roll, console.error] = previous; }
});

test("a craft whose item and refund both fail leaves its character short, says so, and is not carried out again", async () => {
  const {runBastionTurn} = await import("../module/applications/bastions.mjs");
  const facility = {type: "facility", name: "Workshop", system: {kind: "special", current: {order: "craft", craft: "Item.rope", progress: 0}}};
  facility.update = writer(facility);
  let refunds = 0;
  const actor = {type: "character", hasPlayerOwner: true, name: "Hero", items: [facility], system: {currency: {gp: 30}, bastion: {}},
    createEmbeddedDocuments: async () => { throw new Error("no item"); }};
  actor.update = async data => {
    if ( data["system.currency"].gp === 30 ) throw new Error(`no refund ${++refunds}`);
    await writer(actor)(data);
  };
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [actor], time: {advance: async () => {}}};
  const previous = [globalThis.fromUuid, globalThis.Roll, console.error];
  const logged = [];
  console.error = (...args) => logged.push(args[1]);
  globalThis.fromUuid = async () => ({name: "Rope", type: "gear", system: {price: 20}, flags: {}, toObject: () => ({_id: "r", name: "Rope", system: {}})});
  globalThis.Roll = class { async evaluate() { return Object.assign(this, {total: 50}); } };
  const messages = [];
  const ChatMessage = {create: async ({content}) => { messages.push(content); }};
  try {
    await runBastionTurn({game, ChatMessage});
    assert.ok(messages[0].includes("WILDPATH.BASTION.FailedUndo<"), "the chat says the GM must check its coins and facilities");
    assert.ok((logged[0] instanceof AggregateError) && (logged[0].errors.map(each => each.message).join() === "no item,no refund 1"));
    assert.deepEqual(facility.system.current, {order: "maintain", craft: "", progress: 0}, "the craft stays claimed, its order not given back");
    await runBastionTurn({game, ChatMessage});
    assert.deepEqual([actor.system.currency.pp * 10 + actor.system.currency.gp, actor.items.length, refunds], [20, 1, 1],
      "the next turn pays and makes nothing a second time");
  } finally { [globalThis.fromUuid, globalThis.Roll, console.error] = previous; }
});

test("a Bastion turn asks first: closed it does nothing, and 0 days carries the orders out without moving time", async () => {
  const facility = {type: "facility", name: "Workshop", system: {kind: "special", current: {order: "craft", craft: "Item.boots", progress: 0}}};
  facility.update = writer(facility);
  const quiet = {type: "character", hasPlayerOwner: true, name: "Bo", items: [], system: {bastion: {}}};
  const actor = {type: "character", hasPlayerOwner: true, name: "<b>Ana</b>", items: [facility], system: {bastion: {}}};
  const advanced = [];
  const messages = [];
  const asked = [];
  let answer = null;
  const world = {game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [actor, quiet], time: {advance: async seconds => advanced.push(seconds)}},
    ChatMessage: {create: async ({content}) => messages.push(content)}};
  const previous = [globalThis.fromUuid, globalThis.foundry, globalThis.game];
  globalThis.game = {i18n: {localize: key => key, format: (key, data) => `${key} ${data.name} ${data.orders ?? ""}`}};
  globalThis.fromUuid = async () => ({name: "Boots", type: "gear", system: {price: 5000, rarity: "rare"}, flags: {}});
  globalThis.foundry = {applications: {api: {DialogV2: {input: async config => { asked.push(config.content); return answer; }}}},
    utils: {escapeHTML: text => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}};
  try {
    await askBastionTurn(world);
    assert.match(asked[0], /AskOrders &lt;b&gt;Ana&lt;\/b&gt; Workshop \(WILDPATH\.BASTION\.Orders\.craft\)/);
    assert.ok(!asked[0].includes("Bo"), "no special facility: nothing to say");
    assert.deepEqual([facility.system.current.order, advanced, messages], ["craft", [], []], "closed: nothing happens");
    answer = {days: 0};
    await askBastionTurn(world);
    assert.deepEqual([facility.system.current.order, facility.system.current.progress, advanced, messages.length], ["maintain", 7, [], 1]);
    facility.system.current.order = "craft";
    answer = {days: 3};
    await askBastionTurn(world);
    assert.deepEqual([facility.system.current.progress, advanced], [14, [3 * 86400]], "a turn is 7 days' work however far the clock moves");
    await askBastionTurn({...world, game: {...world.game, user: {id: "gm2"}}});
    assert.equal(asked.length, 3, "only the active GM is asked");
    // A double click: one window, one turn.
    await Promise.all([askBastionTurn(world), askBastionTurn(world)]);
    assert.deepEqual([asked.length, advanced.length, messages.length], [4, 2, 3]);
    // A window that fails to open doesn't block the next.
    const {DialogV2} = globalThis.foundry.applications.api;
    const input = DialogV2.input;
    DialogV2.input = async () => { throw new Error("no window"); };
    await assert.rejects(askBastionTurn(world), /no window/);
    DialogV2.input = input;
    await askBastionTurn(world);
    assert.equal(asked.length, 5);
  } finally { [globalThis.fromUuid, globalThis.foundry, globalThis.game] = previous; }
});

test("a facility crafts only an object with a price: a stored spell or artifact, and an order with no Item, say so", async t => {
  const {carryOut} = await import("../module/applications/bastions.mjs");
  const items = {
    spell: {name: "Fireball", type: "action", system: {}, flags: {wildpath: {source: {type: "spell"}}}},
    artifact: {name: "Orb", type: "gear", system: {price: 0, rarity: "artifact"}, flags: {}},
    ring: {name: "Ring", type: "gear", system: {price: 0, rarity: "rare"}, flags: {}}
  };
  setGlobals(t, {fromUuid: async uuid => items[uuid]});
  const order = async craft => {
    const facility = {type: "facility", name: "Smithy", system: {current: {craft, progress: 0}}};
    facility.update = writer(facility);
    const line = await carryOut({name: "Ana", system: {currency: {gp: 0}}, update: () => assert.fail("nothing is paid"),
      createEmbeddedDocuments: () => assert.fail("nothing is made")}, facility, "craft");
    return [line, facility.system.current.progress];
  };
  assert.deepEqual([await order("spell"), await order("artifact"), await order(""), await order("ring")], [["WILDPATH.BASTION.CantCraft", 0],
    ["WILDPATH.BASTION.CantCraft", 0], ["WILDPATH.BASTION.CraftNothing", 0], ["WILDPATH.BASTION.Crafting", 7]]);
});

test("founding, joining and leaving a shared Bastion writes only the character's own id, and says so in chat", async () => {
  const {shareBastion} = await import("../module/applications/bastions.mjs");
  const character = (name, id="") => {
    const actor = {name, type: "character", visible: true, system: {bastion: {shared: {id, squares: null}}}};
    actor.update = writer(actor);
    return actor;
  };
  const ann = character("Ann");
  const bob = character("Bob");
  const messages = [];
  const options = {game: {actors: [ann, bob]}, ChatMessage: {getSpeaker: () => ({}), create: async data => { messages.push(data.content); }}};
  await shareBastion(ann, "g", options);
  await shareBastion(bob, "g", options);
  await shareBastion(bob, "g", options);
  assert.deepEqual([ann.system.bastion.shared.id, bob.system.bastion.shared.id], ["g", "g"]);
  await shareBastion(ann, "", options);
  assert.deepEqual([ann.system.bastion.shared.id, bob.system.bastion.shared.id], ["", "g"], "the one who leaves keeps the rest");
  assert.deepEqual(messages, ["WILDPATH.BASTION.Founded", "WILDPATH.BASTION.Joined", "WILDPATH.BASTION.Left"], "joining twice says nothing");
});

test("enlarging a basic facility asks, then takes its gold, once, and what can't be paid or enlarged changes nothing", async t => {
  const {enlargeFacility} = await import("../module/applications/bastions.mjs");
  const said = [];
  const asked = [];
  let answer = () => true;
  setGlobals(t, {foundry: {applications: {api: {DialogV2: {confirm: async config => { asked.push(config.content); return answer(); }}}},
    utils: {escapeHTML: text => text.replaceAll("<", "&lt;")}},
    game: {i18n: {localize: key => key, format: (key, data) => `${key} ${Object.values(data).join("|")}`}}, ChatMessage: globalThis.ChatMessage});
  globalThis.ChatMessage = {getSpeaker: ({actor}) => actor.name, create: async data => { said.push(data.speaker); }};
  const enlarge = async (gp, size, kind="basic") => {
    const actor = {name: "Ana", system: {currency: {gp}}};
    actor.update = writer(actor);
    const facility = {name: "<Bedroom>", actor, system: {kind, size}};
    facility.update = writer(facility);
    const done = await enlargeFacility(facility);
    const {pp=0, gp: gold=0} = actor.system.currency;
    return [done, (pp * 10) + gold, facility.system.size];
  };
  assert.deepEqual(await enlarge(600, "cramped"), [true, 100, "roomy"]);
  assert.deepEqual(await enlarge(2000, "roomy"), [true, 0, "vast"]);
  assert.deepEqual(said, ["Ana", "Ana"], "said by the character whose Bastion it is");
  assert.deepEqual(asked, ["<p>WILDPATH.BASTION.EnlargeAsk &lt;Bedroom>|WILDPATH.BASTION.Sizes.roomy|500|25</p>",
    "<p>WILDPATH.BASTION.EnlargeAsk &lt;Bedroom>|WILDPATH.BASTION.Sizes.vast|2000|80</p>"], "its name, new size, price and days");
  answer = () => false;
  assert.deepEqual(await enlarge(600, "cramped"), [false, 600, "cramped"], "not agreed: nothing is spent");
  answer = () => null;
  assert.deepEqual(await enlarge(600, "cramped"), [false, 600, "cramped"], "closed: nothing is spent");
  answer = () => true;
  asked.length = 0;
  assert.deepEqual(await enlarge(499, "cramped"), [false, 499, "cramped"]);
  assert.deepEqual(await enlarge(9000, "vast"), [false, 9000, "vast"]);
  assert.deepEqual(await enlarge(9000, "cramped", "special"), [false, 9000, "cramped"]);
  assert.deepEqual([said.length, asked.length], [2, 0], "what can't be done is not asked");
  // Two windows open for one facility: the first agreed enlarges it, the second does nothing.
  const actor = {name: "Ana", system: {currency: {gp: 5000}}};
  actor.update = writer(actor);
  const facility = {name: "Bedroom", actor, system: {kind: "basic", size: "cramped"}};
  facility.update = writer(facility);
  answer = async () => { answer = () => true; await enlargeFacility(facility); return true; };
  assert.equal(await enlargeFacility(facility), false);
  assert.deepEqual([facility.system.size, asked.length, said.length], ["roomy", 2, 3]);
});
