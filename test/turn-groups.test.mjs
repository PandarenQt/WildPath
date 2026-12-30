import {test} from "node:test";
import assert from "node:assert/strict";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

// Foundry V14's Combat, as far as the order goes: sorted anew after each write, the turn kept on its Combatant.
class FakeFoundryCombat {
  _sortCombatants(a, b) {
    const [ia, ib] = [a, b].map(({initiative}) => initiative ?? -Infinity);
    return (ib - ia) || (a.id > b.id ? 1 : -1);
  }
  get turns() { return [...this.combatants.values()].sort(this._sortCombatants); }
  get turn() { return this.current ? this.turns.findIndex(({id}) => id === this.current) : null; }
  get combatant() { return this.combatants.get(this.current); }
  async _preUpdate() {}
  async updateEmbeddedDocuments(_type, updates) {
    this.written = updates;
    for ( const {_id, flags, initiative, ...dotted} of updates ) {
      const entry = this.combatants.get(_id);
      if ( initiative !== undefined ) entry.initiative = initiative;
      if ( flags || ("flags.wildpath.turnPlace" in dotted) ) entry.flags.wildpath.turnPlace = flags ? flags.wildpath.turnPlace : dotted["flags.wildpath.turnPlace"];
    }
  }
}
globalThis.foundry = {documents: {Combat: FakeFoundryCombat, Combatant: class {
  async _preUpdate() {}
  // As V14's: every write names the place of the turn this client sees.
  static async _preUpdateOperation(_documents, operation) { operation.combatTurn ??= 1; }
}}};
const {default: WildPathCombat} = await import("../module/documents/combat.mjs");
const {default: WildPathCombatant} = await import("../module/documents/combatant.mjs");
const {goNext, turnFrames, turnGroup} = await import("../module/adapters/foundry-v14-turn-groups.mjs");
const {initiativeSwap} = await import("../module/adapters/foundry-v14-creature-tokens.mjs");
const {combatCarouselContext} = await import("../module/helpers/combat-carousel-context.mjs");

/** Foundry's Collection iterates its values. */
class Collection extends Map { [Symbol.iterator]() { return this.values(); } }
const GM = {id: "gm", isGM: true};
const PLAYER = {id: "ann"};
/** Combatants `[id, initiative, {side, owner, hidden, defeated, before, ethereal}]`: a player's (`owner`) is friendly, any other by `side`. */
function fight(entries, current=null) {
  const combat = Object.assign(new WildPathCombat(), {id: "fight", started: true, round: 1, combatants: new Collection(), current});
  const scene = {id: "s", grid: {distance: 5, size: 100, type: 1}, tokens: []};
  for ( const [id, initiative, {side=0, owner=null, hidden=false, defeated=false, before, ethereal=false}={}] of entries ) {
    const testUserPermission = user => (user.isGM === true) || (user.id === owner);
    const actor = {uuid: `Actor.${id}`, hasPlayerOwner: Boolean(owner), statuses: new Set(ethereal ? ["ethereal"] : []), system: {}, effects: [], testUserPermission};
    const token = {id, disposition: side, actor, parent: scene, x: 0, y: 0, width: 1, height: 1, elevation: 0};
    scene.tokens.push(token);
    combat.combatants.set(id, {id, name: id, initiative, hidden, isDefeated: defeated, actor, token, tokenId: id, sceneId: "s", testUserPermission, parent: combat,
      flags: {wildpath: before ? {before} : {}}});
  }
  return combat;
}
const order = combat => combat.turns.map(({id}) => id).join(" ");
const move = async (combat, id, user=GM) => {
  const updates = goNext(combat, id, user);
  if ( updates ) await combat.updateEmbeddedDocuments("Combatant", updates);
  return updates ? order(combat) : null;
};
const ann = {owner: "ann"}, bo = {owner: "bo"}, foe = {side: -1}, friend = {side: 1};

test("creatures of one side next to each other are a group: a foe or a neutral creature parts them, the dead do not", () => {
  const combat = fight([["ann", 20, ann], ["corpse", 19, {...foe, defeated: true}], ["friend", 18, friend], ["foe", 17, foe], ["bo", 16, bo],
    ["stray", 15], ["last", 14, friend]]);
  const group = id => turnGroup(combat.turns, combat.combatants.get(id), GM).map(entry => entry.id).join(" ");
  assert.deepEqual(["ann", "friend", "foe", "bo", "stray", "corpse"].map(group), ["ann friend", "ann friend", "foe", "bo", "", ""]);
  assert.deepEqual([...turnFrames(combat.turns, GM)], [["ann", "first"], ["corpse", "within"], ["friend", "last"]]);
});

test("a creature with no initiative yet trades no place, so nobody is left last by it", async () => {
  const combat = fight([["a", 20, ann], ["b", 15, bo], ["late", null, bo]]);
  assert.equal(await move(combat, "late"), null);
  assert.equal(await move(combat, "b"), "b a late");
  assert.deepEqual([...turnFrames(combat.turns, GM).keys()], ["b", "a"]);
});

test("a new roll ends the place chosen, by the same number too; two in one place can still trade", async t => {
  restoreGlobals(t, "game", "ChatMessage");
  const combat = fight([["a", 20, ann], ["b", 15, bo], ["c", 10, bo], ["foe", 10, foe]]);
  await move(combat, "b");
  assert.equal(order(combat), "b a c foe");
  // Reset, then rolled by hand to what it was: V14 gives the Combatant that number alone.
  const b = Object.assign(Object.create(WildPathCombatant.prototype), {id: "b", initiative: null, flags: combat.combatants.get("b").flags});
  const changes = {initiative: 15, flags: {other: {x: 1}}};
  await b._preUpdate(changes, {}, null);
  assert.deepEqual(changes.flags, {other: {x: 1}, wildpath: {turnPlace: null}});
  const [same, traded] = [{initiative: 15}, {initiative: 12, flags: {wildpath: {turnPlace: {own: 12, initiative: 3}}}}];
  b.initiative = 15;
  await b._preUpdate(same, {}, null);
  await b._preUpdate(traded, {}, null);
  assert.deepEqual([same, traded.flags.wildpath.turnPlace.initiative], [{initiative: 15}, 3], "unchanged, and one written with its place");
  // Rolled again to the same number.
  Object.assign(globalThis.foundry, {utils: {mergeObject: (one, other) => ({...one, ...other}), escapeHTML: text => text}});
  globalThis.game = {settings: {get: () => false}, i18n: {format: key => key}};
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async () => {}};
  Object.assign(combat.combatants.get("b"), {isOwner: true, rollInitiativeDice: async () => ({result: {total: 15}, roll: {toMessage: async () => ({})}})});
  await combat.rollInitiative(["b"]);
  assert.equal(combat.combatants.get("b").flags.wildpath.turnPlace, null);
  // a holds b's old place, and b stands there again: each can go before the other, and the foe tied below stays last.
  assert.equal(order(combat), "a b c foe");
  assert.equal(await move(combat, "b"), "b a c foe");
  assert.equal(await move(combat, "a"), "a b c foe");
  assert.equal(await move(combat, "c"), "c a b foe");
});

test("the one who goes next trades places with its group alone, never past the running turn, and this holds in the next round", async () => {
  const combat = fight([["foe", 20, foe], ["a", 15, ann], ["b", 12, bo], ["c", 12, friend], ["last", 5, foe]], "foe");
  assert.equal(await move(combat, "c"), "foe c a b last", "before its group's turn comes, and out of a tie");
  assert.deepEqual([...combat.combatants.values()].map(entry => entry.initiative), [20, 15, 12, 12, 5], "nobody's initiative changes");
  combat.current = "c";
  assert.equal(await move(combat, "b"), "foe c b a last");
  assert.equal(await move(combat, "b"), null, "already next");
  assert.equal(await move(combat, "c"), null, "on its turn");
  combat.current = "b";
  assert.equal(await move(combat, "c"), null, "its turn over");
  Object.assign(combat, {round: 2, current: "foe"});
  assert.equal(order(combat), "foe c b a last");
  assert.equal(await move(combat, "a"), "foe a c b last", "changed again");
  combat.started = false;
  assert.equal(await move(combat, "b"), null, "no fight begun");
});

test("the order is one whatever order the Combatants come in, a new initiative voids a chosen place, and a joiner keeps its own", async () => {
  const combat = fight([["a", 15, ann], ["b", 12, bo], ["c", 9, friend], ["foe", 20, foe]], "foe");
  await move(combat, "c");
  const same = expected => {
    assert.equal(order(combat), expected);
    assert.equal([...combat.combatants.values()].reverse().sort(combat._sortCombatants).map(({id}) => id).join(" "), expected);
  };
  same("foe c a b");
  combat.combatants.set("new", {...fight([["new", 13, foe]]).combatants.get("new"), parent: combat});
  same("foe c new a b");
  assert.equal(await move(combat, "c"), null, "the foe parts them now: c is alone");
  assert.equal(await move(combat, "b"), "foe c new b a");
  combat.combatants.get("c").initiative = 10;
  same("foe new b c a");
  // Two that come to the same place by hand still have one order.
  for ( const id of ["a", "b"] ) combat.combatants.get(id).flags.wildpath.turnPlace = {own: combat.combatants.get(id).initiative, initiative: 30, id: "x"};
  same("a b foe new c");
});

test("a mount and its rider go as one, and wait for their turn together", async () => {
  const entries = [["foe", 20, foe], ["a", 15, ann], ["horse", 12.0005, {before: "rider"}], ["rider", 12, bo], ["c", 9, friend]];
  for ( const id of ["horse", "rider"] ) assert.equal(await move(fight(entries, "foe"), id), "foe horse rider a c", id);
  const combat = fight(entries, "horse");
  assert.equal(await move(combat, "c"), null, "the rider's turn is under way with its mount's: c is next already");
  assert.equal(await move(combat, "rider"), null);
  assert.deepEqual([...turnFrames(fight([["horse", 12.0005, {before: "rider"}], ["rider", 12, bo]]).turns, GM)], [], "alone they have nothing to choose");
});

test("a GM, its owner, or the owner of the group's running creature may have one go next", async () => {
  const entries = [["ann", 20, ann], ["a", 15, friend], ["bo", 12, bo], ["foe", 9, foe], ["far", 8, friend], ["bo2", 7, bo]];
  const may = (current, id, user) => goNext(fight(entries, current), id, user) !== null;
  assert.deepEqual([may("ann", "bo", GM), may("ann", "bo", {id: "bo"}), may("ann", "bo", PLAYER), may("ann", "bo", {id: "cy"})], [true, true, true, false]);
  assert.deepEqual([may("a", "bo", PLAYER), may("ann", "bo2", PLAYER), may("ann", "bo2", {id: "bo"}), may("ann", "nobody", GM)], [false, false, true, false],
    "not once her turn is over, nor for another group");
});

test("a creature hidden from a player changes nothing they see or may do; the GM orders hidden monsters with the rest", async t => {
  restoreGlobals(t, "game");
  globalThis.game = {user: PLAYER, combats: []};
  const entries = [["ann", 20, ann], ["bo", 15, bo], ["c", 9, ann], ["foe", 8, foe]];
  const [, ...rest] = entries;
  const seen = combat => {
    for ( const entry of combat.combatants.values() ) entry.visible = !entry.actor.statuses.has("ethereal");
    return combatCarouselContext({combat, sharedFor: PLAYER}).turns.map(({id, frame, canGoNext}) => [id, frame, canGoNext]);
  };
  const plain = seen(fight(entries, "ann"));
  // Without shared turns the same frames show, and nobody has anything to choose.
  assert.deepEqual(combatCarouselContext({combat: fight(entries, "ann"), user: PLAYER}).turns.map(({id, frame, canGoNext}) => [id, frame, canGoNext]),
    plain.map(([id, frame]) => [id, frame, false]));
  assert.deepEqual(plain, [["ann", "first", false], ["bo", "within", false], ["c", "last", true], ["foe", null, false]]);
  for ( const lurker of [{...foe, hidden: true}, {hidden: true}, {...friend, hidden: true}, {...foe, ethereal: true}] ) {
    for ( const at of [16, 10] ) {
      const combat = fight([...entries, ["lurker", at, lurker]], "ann");
      assert.deepEqual(seen(combat), plain, JSON.stringify([lurker, at]));
      assert.equal((await move(combat, "c", PLAYER)).replace(" lurker", ""), "ann c bo foe");
      assert.equal(combat.turns.findIndex(({id}) => id === "lurker"), (at === 16) ? 1 : 2, "it keeps its own place");
      assert.equal(await move(combat, "lurker", PLAYER), null);
    }
  }
  const goblins = fight([["ann", 20, ann], ["g1", 9, {...foe, hidden: true}], ["g2", 8, foe], ["g3", 7, {...foe, hidden: true}]], "ann");
  assert.equal(await move(goblins, "g3"), "ann g3 g1 g2");
  assert.equal(await move(fight([...rest, ["lurker", 12, {...foe, hidden: true}]], "bo"), "lurker"), null, "nothing to trade with");
});

test("without shared turns nothing is framed and nobody can go next", () => {
  const turns = combatCarouselContext({combat: fight([["a", 9, ann], ["b", 8, ann], ["c", 7, ann]], "a"), isGM: true}).turns;
  assert.deepEqual(turns.map(({frame, canGoNext}) => [frame, canGoNext]), Array(3).fill([null, false]));
});

test("creatures that trade Initiative trade the places they took too", async () => {
  const combat = fight([["a", 18, ann], ["b", 15, bo], ["e", 12, friend], ["c", 9, foe]]);
  await move(combat, "e");
  combat.current = "e";
  assert.equal(await move(combat, "b"), "e b a c");
  combat.current = "b";
  // By their numbers alone, c would come out ahead of the running turn and lose its own.
  const [a, c] = ["a", "c"].map(id => combat.combatants.get(id).token);
  await combat.updateEmbeddedDocuments("Combatant", initiativeSwap(a, c, {combats: [combat]}).updates);
  assert.equal(order(combat), "e b c a");
});

test("goNext: the active GM's client judges and writes it, a player's asks there, and every refusal reads the same", async t => {
  restoreGlobals(t, "game", "ui", "CONFIG");
  const told = [];
  let on = true;
  const combat = fight([["ann", 20, ann], ["bo", 15, bo], ["c", 9, ann]], "ann");
  globalThis.ui = {notifications: {warn: message => told.push(message)}};
  globalThis.CONFIG = {queries: {}};
  globalThis.game = {user: GM, users: {activeGM: {isSelf: true}}, combats: new Map([["fight", combat]]), i18n: {localize: key => key.split(".").at(-1)},
    settings: {get: (_scope, key) => (key === "sharedTurns") && on}};
  assert.equal(await combat.goNext("c"), true);
  assert.equal(order(combat), "ann c bo");
  WildPathCombat.registerGoNextQuery();
  const asked = [];
  let sender = PLAYER;
  globalThis.game.user = PLAYER;
  globalThis.game.users.activeGM = {isSelf: false, query: async (name, data) => { asked.push(data); return CONFIG.queries[name](data, {user: sender}); }};
  assert.equal(await combat.goNext("bo"), true);
  assert.deepEqual([order(combat), asked, told], ["ann bo c", [{combatId: "fight", id: "bo", turn: null}], []]);
  sender = {id: "cy"};
  assert.equal(await combat.goNext("c"), false, "judged for the user Foundry says asked");
  sender = PLAYER;
  on = false;
  assert.equal(await combat.goNext("c"), false, "the setting off");
  assert.equal(order(combat), "ann bo c", "an order chosen before stays");
  globalThis.game.users.activeGM = null;
  assert.equal(await combat.goNext("c"), false);
  assert.deepEqual(told, ["GoNextRefused", "GoNextRefused", "GoNextNeedsGM"]);
});

test("a fight begun again goes by the initiative rolled", async () => {
  const combat = fight([["a", 15, ann], ["b", 12, bo], ["foe", 20, foe]], "foe");
  await move(combat, "b");
  Object.assign(combat, {round: 0, current: null});
  await combat._preUpdate({round: 1, turn: 0}, {}, null);
  assert.equal(order(combat), "foe a b");
});

test("a Combatant's write that moves nobody leaves the turn's place out, so it can't put back a turn an ally has taken over", async () => {
  const sent = async (updates, options={}) => {
    const operation = {updates, ...options};
    await WildPathCombatant._preUpdateOperation([], operation, null);
    return operation.combatTurn;
  };
  assert.equal(await sent([{_id: "a", flags: {wildpath: {turnEnded: 1}}}]), undefined);
  assert.equal(await sent([{_id: "a", defeated: true}]), undefined);
  assert.equal(await sent([{_id: "a", defeated: true}, {_id: "b", initiative: 3}]), 1);
  assert.equal(await sent([{_id: "a", initiative: null}]), 1);
  const operation = {updates: [{_id: "a", initiative: 3}]};
  await WildPathCombatant._preUpdateOperation([], operation, null);
  assert.equal(operation.wildpath.turnStays, true, "each client works its place out itself");
  for ( const key of ["turnPlace", "before"] ) assert.equal(await sent([{_id: "a", flags: {wildpath: {[key]: null}}}]), 1, key);
  assert.equal(await sent([{_id: "a", flags: {wildpath: {turnEnded: 1}}}], {combatTurn: 0}), 0, "a place its caller names stays");
});
