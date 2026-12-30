import {test} from "node:test";
import assert from "node:assert/strict";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

const set = (target, path, value) => {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((at, key) => (at[key] ??= {}), target)[last] = value;
};
const merge = (target, changes) => {
  for ( const [path, value] of Object.entries(changes) ) {
    if ( path === "_id" ) continue;
    if ( value && (typeof value === "object") && !path.includes(".") && target[path] ) merge(target[path], value);
    else set(target, path, value);
  }
};

/** What Foundry V14's Combat and Combatant do with the order and its turns, as their client and server source reads. */
class FakeFoundryCombat {
  previous = null;
  active = true;
  sounds = [];
  _sortCombatants(a, b) {
    const [ia, ib] = [a, b].map(({initiative}) => initiative ?? -Infinity);
    return (ib - ia) || (a.id > b.id ? 1 : -1);
  }
  get started() { return this.round > 0; }
  get combatant() { return (this.turn === null) ? null : this.turns[this.turn]; }
  get nextCombatant() { return this.turns[(this.turn + 1) % this.turns.length]; }
  setupTurns() {
    this.turns = [...this.combatants.values()].sort(this._sortCombatants);
    this.current = {round: this.round, turn: this.turn, combatantId: this.combatant?.id ?? null};
  }
  async updateEmbeddedDocuments(_type, updates, options={}) {
    await null; // the server
    const running = this.combatant?.id;
    for ( const update of updates ) merge(this.combatants.get(update._id), update);
    // Combatant._preUpdateOperation: the turn stays on its Combatant, unless the operation says where it stays.
    const combatTurn = options.combatTurn ?? Math.max([...this.combatants.values()].sort(this._sortCombatants).findIndex(({id}) => id === running), 0);
    this._onUpdateDescendantDocuments(this, "combatants", [], updates, {...options, combatTurn, turnEvents: options.turnEvents ?? false}, "gm");
  }
  _onUpdateDescendantDocuments(_parent, _collection, _documents, _changes, {combatTurn}) {
    this.turn = combatTurn;
    this.setupTurns(); // `previous` stays as it is without turn events
  }
  /** Combatant._preCreateOperation: the turn stays on its Combatant. */
  async createEmbeddedDocuments(_type, data) {
    await null; // the server
    const running = this.combatant?.id;
    const made = data.map(entry => ({...entry, id: entry.tokenId, initiative: null, flags: {wildpath: {}}, players: this.players?.[entry.tokenId] ?? []}));
    for ( const combatant of made ) this.combatants.set(combatant.id, combatant);
    this.turn = [...this.combatants.values()].sort(this._sortCombatants).findIndex(({id}) => id === running);
    this.setupTurns();
    return made;
  }
  updateSource(changes) { Object.assign(this, changes); }
  async update(changes, options={}) {
    await this._preUpdate(changes, options, GM);
    await this.server;
    this.receive(changes, options);
    return this;
  }
  /** Every client, as the server has written an update. */
  receive(changes, options) {
    this.updateSource(changes);
    this._onUpdate(changes, options, "gm");
  }
  _onUpdate(_changes, options) {
    const prior = this.current;
    this.setupTurns();
    if ( (options.turnEvents === false) || (JSON.stringify(prior) === JSON.stringify(this.current)) ) return;
    this.previous = prior;
    this.events = this._manageTurnEvents(); // Foundry does not wait for it
  }
  async #advance(round, turn) { return this.update({round, turn}); }
  async nextTurn() {
    let turn = this.turn + 1;
    while ( this.turns[turn]?.isDefeated ) turn++;
    return (turn < this.turns.length) ? this.#advance(this.round, turn) : this.#advance(this.round + 1, 0);
  }
  async nextRound() { return this.#advance(this.round + 1, 0); }
  async previousTurn() { return this.#advance(this.round, this.turn - 1); }
  async _manageTurnEvents(previous=this.previous) {
    const {turns, current} = this;
    let prior = {combatant: this.combatants.get(previous.combatantId), round: previous.round, turn: previous.turn, skipped: false};
    const places = [];
    for ( let [round, turn] = [previous.round, previous.turn + 1]; (round < current.round) || ((round === current.round) && (turn <= current.turn)); turn++ ) {
      if ( turn >= turns.length ) { round++; turn = -1; continue; }
      places.push([round, turn]);
    }
    for ( const [round, turn] of places ) {
      const next = {combatant: turns[turn], round, turn, skipped: (round !== current.round) || (turn !== current.turn)};
      if ( prior.combatant ) await this._onEndTurn(prior.combatant, prior);
      await this._onStartTurn(next.combatant, next);
      prior = next;
    }
  }
  async _onStartTurn() {}
  async _onEndTurn() {}
  async _preUpdate() {}
  async _clearMovementHistoryOnStartTurn() {}
  updateCombatantActors() {}
  _playCombatSound(name) { this.sounds.push(name); }
}
const refreshed = [];
globalThis.foundry = {documents: {Combat: FakeFoundryCombat, ActiveEffect: {registry: {refresh: async event => { refreshed.push(event); }}}},
  utils: {escapeHTML: text => text}};
const {default: WildPathCombat} = await import("../module/documents/combat.mjs");
const {goNext} = await import("../module/adapters/foundry-v14-turn-groups.mjs");
const {combatCarouselContext} = await import("../module/helpers/combat-carousel-context.mjs");
const {recordActed} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");

class Collection extends Map { [Symbol.iterator]() { return this.values(); } }
const GM = {id: "gm", isGM: true, isSelf: true};
const ann = {owner: "ann"}, bo = {owner: "bo"}, foe = {side: -1}, friend = {side: 1};

/** A fight on the active GM's client with the turn at `turn`, whose start has run, and what ran of its creatures' turns (`log`). */
async function fight(t, entries, turn=0) {
  restoreGlobals(t, "game", "ui", "CONFIG", "Hooks");
  const log = [];
  const told = [];
  const settings = {sharedTurns: true};
  const combat = Object.assign(new WildPathCombat(), {id: "fight", round: 1, turn, combatants: new Collection()});
  const scene = {id: "s", grid: {distance: 5, size: 100, type: 1}, tokens: []};
  const add = ([id, initiative, {side=0, owner=null, hidden=false, defeated=false, before}={}]) => {
    const testUserPermission = user => (user.isGM === true) || (user.id === owner);
    const counted = () => ({spent: 0, max: 1, value: 1});
    const actor = {uuid: `Actor.${id}`, name: id, hasPlayerOwner: Boolean(owner), statuses: new Set(), effects: [], flags: {wildpath: {}}, testUserPermission,
      system: {resources: {action: counted(), bonus: counted(), reaction: counted(), movement: {spent: 0, max: 30, value: 30}}},
      startTurn: async ({again}) => {
        log.push(`${again ? "again" : "start"} ${id}`);
        for ( const resource of Object.values(actor.system.resources) ) resource.spent = 0;
        await combat.prompt;
        return {ok: true};
      },
      setFlag: async (_scope, key, value) => { actor.flags.wildpath[key] = value; }};
    const token = {id, name: id, disposition: side, actor, parent: scene, x: 0, y: 0, width: 1, height: 1, elevation: 0};
    scene.tokens.push(token);
    combat.combatants.set(id, {id, name: id, initiative, hidden, isDefeated: defeated, actor, token, tokenId: id, sceneId: "s", testUserPermission, parent: combat,
      hasPlayerOwner: Boolean(owner), isOwner: true, flags: {wildpath: before ? {before} : {}},
      update: (changes, options) => combat.updateEmbeddedDocuments("Combatant", [{_id: id, ...changes}], options)});
  };
  entries.forEach(add);
  globalThis.ui = {notifications: {warn: message => told.push(message)}};
  globalThis.CONFIG = {queries: {}};
  const hooks = [];
  globalThis.Hooks = {callAll: (name, _combat, ...args) => hooks.push([name, ...args])};
  globalThis.game = {user: GM, users: {activeGM: GM}, combat, combats: Object.assign([combat], {get: () => combat}), scenes: [scene],
    i18n: {localize: key => key.split(".").at(-1)}, settings: {get: (_scope, key) => settings[key]},
    wildpath: {automation: {dispatch: async (event, {actor}) => { if ( event === "turn.ended" ) log.push(`end ${actor.name}`); }},
      dying: {onTurnStart: async ({combatant}) => { log.push(`save ${combatant.id}`); }},
      forcedTurns: {onTurnStart: async ({combatant}) => { log.push(`forced ${combatant.id}`); }}}};
  combat.setupTurns();
  combat.setFlag = async () => {};
  await combat._onStartTurn(combat.combatant, {round: 1, turn, skipped: false});
  log.length = 0;
  const advance = async (how="nextTurn") => { await combat[how](); await combat.events; return combat.combatant.id; };
  return {combat, log, told, settings, hooks, scene, advance, actor: id => combat.combatants.get(id).actor, order: () => combat.turns.map(({id}) => id).join(" "),
    wildpath: id => combat.combatants.get(id).flags.wildpath};
}

test("an ally takes over from a creature that has done nothing: one start and one end each, and nothing of the waiting one runs twice", async t => {
  const {combat, log, hooks, advance, order, actor, wildpath, told} = await fight(t, [["a", 20, ann], ["b", 15, bo], ["c", 10, friend], ["foe", 5, foe]]);
  assert.equal(await combat.takeTurn("c"), true);
  assert.deepEqual([order(), combat.combatant.id, wildpath("a").turnHeld], ["c a b foe", "c", 1]);
  assert.deepEqual([...combat.combatants.values()].map(({initiative}) => initiative), [20, 15, 10, 5], "nobody's initiative changes");
  // Every client: whose turn it is changed, so what follows Foundry's turn hooks draws again, and its sound plays.
  assert.deepEqual(hooks.filter(([name]) => name.startsWith("combatTurn") || (name === "updateCombat")).map(([name, first]) => [name, first.combatantId ?? first.turn]),
    [["updateCombat", 0], ["combatTurnChange", "a"]]);
  assert.deepEqual(combat.sounds, ["yourTurn"]);
  actor("a").system.resources.reaction.spent = 1; // a Reaction while it waits
  assert.equal(await advance(), "a");
  assert.equal(wildpath("a").turnHeld, 0);
  assert.equal(actor("a").system.resources.reaction.spent, 1, "not given back");
  assert.equal(await advance(), "b");
  assert.equal(await advance(), "foe");
  assert.deepEqual(log, ["start c", "save c", "forced c", "end c", "forced a", "end a", "start b", "save b", "forced b", "end b", "start foe", "save foe", "forced foe"]);
  log.length = 0;
  assert.equal(await advance(), "c", "the next round goes in the order chosen");
  assert.equal(await advance(), "a");
  assert.deepEqual(log.filter(line => line.startsWith("start")), ["start c", "start a"]);
  assert.deepEqual(told, []);
});

test("the one waiting takes its turn back while the other has done nothing, and neither starts twice", async t => {
  const {combat, log, order, advance} = await fight(t, [["a", 20, ann], ["b", 15, bo]]);
  await combat.takeTurn("b");
  assert.equal(await combat.takeTurn("a"), true);
  assert.deepEqual([order(), combat.combatant.id], ["a b", "a"]);
  assert.equal(await advance(), "b");
  assert.deepEqual(log.filter(line => /^(start|again|end|save)/u.test(line)), ["start b", "save b", "end a"]);
});

test("nothing is taken over from a creature that has done something, moves, or uses an Action now", async t => {
  const {combat, actor, told, scene} = await fight(t, [["a", 20, ann], ["b", 15, bo]]);
  const may = () => goNext(combat, "b", {id: "bo"}, {now: true}) !== null;
  assert.equal(may(), true);
  for ( const id of ["action", "bonus", "movement"] ) {
    actor("a").system.resources[id].spent = 1;
    assert.equal(may(), false, id);
    actor("a").system.resources[id].spent = 0;
  }
  actor("a").system.resources.reaction.spent = 1;
  assert.equal(may(), true, "a Reaction is no part of its turn");
  scene.tokens[0].movement = {state: "pending"};
  assert.equal(may(), false, "a move under way");
  scene.tokens[0].movement = {state: "completed"};
  // Its familiar, which acts on its turn, having none of its own.
  const familiar = {id: "cat", actor: {uuid: "Actor.cat", flags: {}, system: {companion: {controllers: ["Actor.a"]}, resources: {movement: {spent: 5}}}}};
  scene.tokens.push(familiar);
  assert.equal(may(), false, "its familiar moved");
  familiar.actor.system.resources.movement.spent = 0;
  // A free Action: recorded once used by its user, not one a Trigger ran; with the setting off nothing is written.
  await recordActed({options: {actor: actor("a")}});
  assert.equal(may(), true);
  await recordActed({options: {actor: actor("a")}, used: true}, {game: {...globalThis.game, settings: {get: () => false}}});
  assert.equal(may(), true);
  await recordActed({options: {actor: actor("a")}, used: true});
  assert.equal(may(), false, "a free Action");
  actor("a").flags.wildpath = {};
  globalThis.game.wildpath.multiplayer = {coordinator: {isActing: who => who === actor("a")}};
  assert.equal(await combat.takeTurn("b"), false, "an Action not over yet");
  assert.deepEqual([combat.combatant.id, told], ["a", ["TakeTurnRefused"]]);
});

test("who may take over: a member of the group still to act, asked by the GM, its owner or the running creature's", async t => {
  const {combat, advance} = await fight(t, [["a", 20, ann], ["b", 15, bo], ["foe", 10, foe], ["c", 5, bo]]);
  const may = (id, user) => goNext(combat, id, user, {now: true}) !== null;
  assert.deepEqual([may("b", GM), may("b", {id: "bo"}), may("b", {id: "ann"}), may("b", {id: "cy"})], [true, true, true, false]);
  assert.deepEqual([may("a", GM), may("c", GM), may("foe", GM)], [false, false, false], "itself, another group, a foe");
  await advance();
  assert.equal(may("a", GM), false, "its turn over");
  // Sorted behind the running turn since, by an initiative changed by hand, its turn is still over.
  await combat.updateEmbeddedDocuments("Combatant", [{_id: "a", initiative: 12}]);
  assert.deepEqual([combat.combatant.id, may("a", GM)], ["b", false]);
});

test("a mount and its rider wait or go together; once the mount has gone, its rider's turn is not taken", async t => {
  const entries = [["horse", 20.0005, {...friend, before: "a"}], ["a", 20, ann], ["b", 15, bo]];
  const {combat, order, advance, log} = await fight(t, entries);
  await combat.takeTurn("b");
  assert.deepEqual([order(), combat.combatant.id], ["b horse a", "b"]);
  assert.deepEqual([await advance(), await advance()], ["horse", "a"]);
  assert.deepEqual(log.filter(line => line.startsWith("start")), ["start b", "start a"]);
  const late = await fight(t, entries, 1);
  assert.equal(await late.combat.takeTurn("b"), false);
  const other = await fight(t, [["b", 25, bo], ...entries.slice(0, 2)]);
  await other.combat.takeTurn("a");
  assert.deepEqual([other.order(), other.combat.combatant.id], ["horse a b", "horse"], "the mount first");
});

test("two who take over at once: the first does, and the second is told no; one asked as the turn starts waits for that start", async t => {
  const {combat, order, told} = await fight(t, [["a", 20, ann], ["b", 15, bo], ["c", 10, friend]]);
  assert.deepEqual(await Promise.all([combat.takeTurn("b"), combat.takeTurn("c")]), [true, false]);
  assert.deepEqual([order(), combat.combatant.id, told], ["b a c", "b", ["TakeTurnRefused"]]);
  // One going next, asked beside it, is judged on the order the other leaves.
  const both = await fight(t, [["a", 20, ann], ["b", 15, bo], ["c", 10, friend], ["d", 5, friend]]);
  assert.deepEqual(await Promise.all([both.combat.takeTurn("c"), both.combat.goNext("d")]), [true, true]);
  assert.deepEqual([both.order(), both.combat.combatant.id], ["c a d b", "c"]);
  await both.advance();
  let answer;
  both.log.length = 0;
  both.combat.prompt = new Promise(resolve => { answer = resolve; });
  await both.combat.nextTurn();
  const taken = both.combat.takeTurn("b");
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(both.combat.combatant.id, "d", "its start waits on a prompt");
  both.combat.prompt = null;
  answer();
  assert.equal(await taken, true);
  await both.combat.nextTurn(); // waits for b's start
  assert.deepEqual(both.log.filter(line => /^(start|save)/u.test(line)), ["start d", "save d", "start b", "save b"]);
});

test("a waiting creature that is defeated, leaves, or is passed by Next Round still ends properly", async t => {
  const entries = [["a", 20, ann], ["b", 15, bo], ["foe", 5, foe]];
  const fallen = await fight(t, entries);
  await fallen.combat.takeTurn("b");
  fallen.combat.combatants.get("a").isDefeated = true;
  assert.equal(await fallen.advance(), "foe");
  assert.deepEqual(fallen.log.slice(3), ["end b", "end a", "start foe", "save foe", "forced foe"], "its end, and no second start");
  const skipped = await fight(t, entries);
  await skipped.combat.takeTurn("b");
  await skipped.advance("nextRound");
  assert.deepEqual([skipped.log.filter(line => line === "end a").length, skipped.wildpath("a").turnHeld], [1, 0]);
  const gone = await fight(t, entries);
  await gone.combat.takeTurn("b");
  gone.combat.combatants.delete("a");
  gone.combat.setupTurns();
  assert.equal(await gone.advance(), "foe");
});

test("the order stepped back and forward while one waits: it still goes on with no second start", async t => {
  const {combat, log, advance, wildpath} = await fight(t, [["foe", 25, foe], ["a", 20, ann], ["b", 15, bo]], 1);
  await combat.takeTurn("b");
  await advance("previousTurn");
  assert.deepEqual([await advance(), await advance()], ["b", "a"]);
  assert.deepEqual(log.filter(line => /a$/u.test(line)), ["forced a"]);
  assert.equal(wildpath("a").turnHeld, 0);
});

test("a GM's page reloaded while one waits tells of no cut turn; the start of the one that took over runs if it never did", async t => {
  const {combat, log, wildpath} = await fight(t, [["a", 20, ann], ["b", 15, bo]]);
  globalThis.ChatMessage = {getWhisperRecipients: () => [], create: async ({content}) => { log.push(content); }};
  t.after(() => { delete globalThis.ChatMessage; });
  globalThis.game.i18n.format = (key, {name}) => `${key.split(".").at(-1)} ${name}`;
  await combat.takeTurn("b");
  await combat.tellCutTurns();
  assert.deepEqual(log, ["start b", "save b", "forced b"]);
  log.length = 0;
  wildpath("b").turnStarted = 0;
  await combat.tellCutTurns();
  assert.deepEqual(log, ["<p>MissedTurnStart b</p>", "start b", "save b", "forced b"]);
});

test("a player's client asks the active GM's to take over, for the turn it saw; with the setting off nothing changes", async t => {
  const {combat, settings, told} = await fight(t, [["a", 20, ann], ["b", 15, bo]]);
  WildPathCombat.registerGoNextQuery();
  const asked = [];
  globalThis.game.user = {id: "bo"};
  const ask = CONFIG.queries["wildpath.goNext"];
  globalThis.game.users.activeGM = {isSelf: false, query: async (name, data) => { asked.push([name, data]); return ask(data, {user: {id: "bo"}}); }};
  settings.sharedTurns = false;
  assert.equal(await combat.takeTurn("b"), false);
  settings.sharedTurns = true;
  assert.equal(await combat.takeTurn("b"), true);
  assert.deepEqual(asked[1], ["wildpath.goNext", {combatId: "fight", id: "b", turn: "fight:1:a"}]);
  assert.equal(await ask({combatId: "fight", id: "a", turn: "fight:1:a"}, {user: {id: "ann"}}), false, "a turn that has passed since");
  assert.deepEqual([combat.combatant.id, told], ["b", ["TakeTurnRefused"]]);
});

test("the turn order offers Go now while the running creature has done nothing, marks who waits, and tells of no hidden creature", async t => {
  const entries = [["a", 20, ann], ["b", 15, bo], ["c", 10, bo], ["foe", 5, foe]];
  const view = combat => combatCarouselContext({combat, sharedFor: {id: "bo"}}).turns.map(({id, canGoNow, canGoNext, waiting}) => [id, canGoNow, canGoNext, waiting]);
  const {combat, actor} = await fight(t, entries);
  const plain = view(combat);
  assert.deepEqual(plain, [["a", false, false, false], ["b", true, false, false], ["c", true, true, false], ["foe", false, false, false]]);
  await combat.takeTurn("b");
  await new Promise(resolve => setTimeout(resolve)); // b's start
  assert.deepEqual(view(combat), [["b", false, false, false], ["a", true, false, true], ["c", true, true, false], ["foe", false, false, false]]);
  actor("b").system.resources.movement.spent = 5;
  assert.deepEqual(view(combat).map(([, now, next]) => [now, next]), [[false, false], [false, false], [false, true], [false, false]]);
  for ( const at of [17, 12] ) for ( const lurker of [{...foe, hidden: true}, {hidden: true}] ) {
    const secret = await fight(t, [...entries, ["lurker", at, lurker]]);
    assert.deepEqual(view(secret.combat), plain, JSON.stringify([at, lurker]));
    assert.equal(await secret.combat.takeTurn("c"), true);
    assert.equal(secret.order().replace(" lurker", ""), "c a b foe");
  }
  const off = combatCarouselContext({combat: (await fight(t, entries)).combat, isGM: true}).turns;
  assert.deepEqual(off.map(({canGoNow, waiting}) => [canGoNow, waiting]), Array(4).fill([false, false]));
});

test("End Turn's tooltip in a group: what is unspent, who of this user's still acts, and who is next; nothing of others' or hidden ones", async t => {
  const entries = [["a", 20, bo], ["b", 15, bo], ["c", 10, ann], ["d", 8, bo], ["foe", 5, foe]];
  const recap = (combat, user) => {
    for ( const {actor, id} of combat.combatants.values() ) actor.isOwner = actor.testUserPermission(user) && (id !== "foe");
    return combatCarouselContext({combat, isGM: user.isGM, sharedFor: user}).recap;
  };
  const player = {id: "bo"};
  const {combat, advance} = await fight(t, entries);
  assert.deepEqual([recap(combat, player), recap(combat, GM)], [{still: ["b", "d"], next: "b"}, {still: ["b", "c", "d"], next: "b"}]);
  await combat.takeTurn("d");
  assert.deepEqual(recap(combat, player), {still: ["a", "b"], next: "a"}, "the one waiting too");
  const secret = await fight(t, [...entries, ["lurker", 17, {...foe, hidden: true}], ["corpse", 16, {...foe, defeated: true}]]);
  secret.combat.settings = {skipDefeated: true};
  assert.deepEqual([recap(secret.combat, player), recap(secret.combat, GM).next], [{still: ["b", "d"], next: "b"}, "lurker"]);
  await advance();
  await advance();
  await advance();
  assert.deepEqual(recap(combat, player), {still: [], next: "foe"}, "the last of the group");
  await advance();
  assert.equal(recap(combat, GM), null, "alone: as without shared turns");
  assert.equal(combatCarouselContext({combat, isGM: true}).recap, null);
  // As the button shows it: a name is text there.
  const shown = await fight(t, [["<b>Ann</b>", 20, bo], ["<i>Bo</i>", 15, bo]]);
  Object.assign(globalThis.foundry.utils, {escapeHTML: text => text.replaceAll("<", "&lt;")});
  Object.assign(globalThis.foundry, {applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class {}}}});
  globalThis.CONFIG.WILDPATH = {CONDITIONS: {}};
  Object.assign(globalThis.game.i18n, {lang: "en", format: (key, data) => `${key.split(".").at(-1)}: ${Object.values(data)}`});
  shown.actor("<b>Ann</b>").system.resources.action.value = 0;
  const {WildPathCombatCarousel} = await import("../module/applications/combat-carousel.mjs");
  assert.equal((await new WildPathCombatCarousel()._prepareContext()).endTurnText,
    "Unspent: BonusAction, MovementLeft: 30<br>StillToAct: &lt;i>Bo&lt;/i><br>NextTurn: &lt;i>Bo&lt;/i>");
});

test("End Turn pressed at the same moment: no turn is passed over, whichever the server has first", async t => {
  const entries = [["a", 20, ann], ["b", 15, bo], ["foe", 5, foe]];
  // From a player's client that has not heard of the takeover yet: written after it, it would end the turn of the one that took over.
  const late = await fight(t, entries);
  const options = {};
  await late.combat._preUpdate({round: 1, turn: 1}, options, null);
  await late.combat.takeTurn("b");
  late.combat.receive({round: 1, turn: 1}, options);
  await new Promise(resolve => setTimeout(resolve));
  assert.deepEqual([late.combat.combatant.id, late.combat.turn, late.log], ["b", 0, ["start b", "save b", "forced b"]]);
  assert.deepEqual([await late.advance(), await late.advance()], ["a", "foe"]);
  assert.deepEqual(late.log.filter(line => /^(start|again|end)/u.test(line)), ["start b", "end b", "end a", "start foe"]);
  // The GM's own, on its way as the takeover is asked: the turn asked for has passed.
  const own = await fight(t, entries);
  let written;
  own.combat.server = new Promise(resolve => { written = resolve; });
  const passing = own.combat.nextTurn();
  await new Promise(resolve => setTimeout(resolve));
  const taken = own.combat.takeTurn("b");
  await new Promise(resolve => setTimeout(resolve));
  written();
  assert.equal(await taken, false);
  await passing;
  await own.combat.events;
  assert.deepEqual([own.combat.combatant.id, own.order(), own.wildpath("a").turnHeld], ["b", "a b foe", undefined]);
  // With the setting off an advance names nothing.
  own.settings.sharedTurns = false;
  const plain = {};
  await own.combat._preUpdate({round: 1, turn: 2}, plain, null);
  assert.deepEqual(plain, {});
});

test("nothing is taken over from a creature with a once-a-turn record of this turn, or whose familiar is using an Action", async t => {
  const {combat, actor, scene} = await fight(t, [["a", 20, ann], ["b", 15, bo]]);
  const may = () => goNext(combat, "b", {id: "bo"}, {now: true}) !== null;
  const turn = "fight:1:a";
  for ( const notes of [{attackTurn: turn}, {drawnTurn: {turn, drawn: ["x"]}}, {onceUsed: {sneak: turn}}, {onceUsed: {opens: `${turn} t1 t2`}}] ) {
    actor("a").flags.wildpath = notes;
    assert.equal(may(), false, JSON.stringify(notes));
  }
  actor("a").flags.wildpath = {attackTurn: "fight:1:foe", drawnTurn: null, onceUsed: {sneak: null, other: "fight:0:a"}};
  assert.equal(may(), true, "of other turns");
  const cat = {uuid: "Actor.cat", flags: {}, system: {companion: {controllers: ["Actor.a"]}, resources: {movement: {spent: 0}}}};
  scene.tokens.push({id: "cat", actor: cat});
  let acting = cat;
  globalThis.game.wildpath.multiplayer = {coordinator: {isActing: who => who === acting}};
  assert.equal(await combat.takeTurn("b"), false);
  acting = null;
  assert.equal(await combat.takeTurn("b"), true);
});

test("a fight begun again leaves nobody waiting", async t => {
  const {combat, wildpath} = await fight(t, [["a", 20, ann], ["b", 15, bo]]);
  await combat.takeTurn("b");
  combat.round = 0;
  await combat._preUpdate({round: 1, turn: 0}, {}, null);
  assert.deepEqual([wildpath("a").turnHeld, wildpath("a").turnPlace], [0, null]);
});

test("a creature that joins a fight rolls once, hidden as its Token is, and the running turn stays; End Turn waits for its roll", async t => {
  const {combat, scene, advance, order} = await fight(t, [["a", 20, ann], ["foe", 5, foe]], 1);
  const token = (id, extra={}) => ({id, name: id, actorId: id, parent: scene, ...extra});
  const rolled = [];
  let roll;
  const rolling = new Promise(resolve => { roll = resolve; });
  combat.rollInitiative = async ids => {
    rolled.push(...ids);
    await rolling;
    return combat.updateEmbeddedDocuments("Combatant", ids.map(_id => ({_id, initiative: 12})));
  };
  // Two Actions that end at once, both striking the wolf.
  const joined = Promise.all([combat.join([token("wolf", {hidden: true})]), combat.join([token("wolf"), token("bear")])]);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([rolled, combat.combatants.get("wolf").hidden, combat.combatant.id], [["wolf", "bear"], true, "foe"]);
  const advanced = advance();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(combat.combatant.id, "foe", "waits");
  roll();
  await joined;
  assert.equal(await advanced, "a");
  assert.deepEqual([order(), combat.round], ["a bear wolf foe", 2]);
});

test("two clients that roll at once for creatures joining ahead of the running turn leave it on its creature, whatever place each sent", async t => {
  const {combat, log, order} = await fight(t, [["a", 20, ann], ["wolf", null, foe], ["cat", null, bo], ["foe", 5, foe]], 1);
  assert.equal(combat.combatant.id, "foe");
  // Each client knows its own roll only, so each sends place 2; the second, once both are in, is the cat's.
  const arrives = (id, initiative) => {
    combat.combatants.get(id).initiative = initiative;
    combat._onUpdateDescendantDocuments(combat, "combatants", [], [], {combatTurn: 2, turnEvents: false, wildpath: {turnStays: true}}, "gm");
  };
  arrives("wolf", 12);
  assert.deepEqual([order(), combat.combatant.id], ["a wolf foe cat", "foe"]);
  arrives("cat", 14);
  assert.deepEqual([order(), combat.combatant.id], ["a cat wolf foe", "foe"]);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([combat.turn, combat.combatant.id, log], [3, "foe", []], "written so, and no turn began or ended");
  // A place written before another joined ahead: worked out anew.
  combat.receive({turn: 2}, {turnEvents: false, wildpath: {turnKept: true}});
  assert.equal(combat.combatant.id, "foe");
});

test("a player who is connected rolls for their own creature that joins, on their client and only as a GM's client asks", async t => {
  const {combat, scene} = await fight(t, [["a", 20, ann], ["foe", 5, foe]]);
  WildPathCombat.registerRollQuery();
  const handler = CONFIG.queries["wildpath.rollInitiative"];
  const [here, asked] = [[], []];
  combat.rollInitiative = async ids => { here.push(ids); };
  const away = {id: "ann", active: false}, there = {id: "bo", active: true, query: async (name, data) => { asked.push([name, data]); }};
  combat.players = {cat: [away], dog: [away, there]};
  await combat.join(["cat", "dog", "wolf"].map(id => ({id, actorId: id, parent: scene})));
  assert.deepEqual([here, asked], [[["cat", "wolf"]], [["wildpath.rollInitiative", {combatId: "fight", ids: ["dog"]}]]]);
  // Their familiar: an unlinked Token of the GM's world Actor, which the server judges.
  combat.players.rat = [there];
  const {createEmbeddedDocuments} = combat;
  combat.createEmbeddedDocuments = async (...args) => (await createEmbeddedDocuments.apply(combat, args))
    .map(made => Object.assign(made, {token: {actorLink: false, baseActor: {testUserPermission: () => false}}}));
  await combat.join([{id: "rat", actorId: "rat", parent: scene}]);
  delete combat.createEmbeddedDocuments;
  assert.deepEqual([here.at(-1), asked.length], [["rat"], 1]);
  there.query = async () => { throw new Error("gone"); };
  combat.players.owl = [there];
  await combat.join([{id: "owl", actorId: "owl", parent: scene}]);
  combat.combatants.get("dog").testUserPermission = user => user === there;
  here.length = 0;
  await handler({combatId: "fight", ids: ["dog"]}, {user: {id: "ann", isGM: false}});
  assert.deepEqual(here, []);
  await handler({combatId: "fight", ids: ["dog"]}, {user: GM});
  assert.deepEqual(here, [["dog"]]);
});

test("a player who rolls for their own summon has the GM's client roll it, for a creature of theirs only; the rest they roll here", async t => {
  const {combat, told, settings} = await fight(t, [["a", null, ann], ["cat", null, ann], ["foe", null, foe]]);
  WildPathCombat.registerRollQuery();
  const handler = CONFIG.queries["wildpath.rollInitiative"];
  settings.sharedInitiative = false;
  const [player, asked, rolled] = [{id: ann.owner, isGM: false}, [], []];
  for ( const entry of combat.combatants.values() ) {
    entry.isOwner = entry.testUserPermission(player);
    entry.rollInitiativeDice = async formula => { rolled.push([game.user.id, entry.id, formula]); return {result: {total: 12}, roll: {toMessage: async () => ({})}}; };
  }
  restoreGlobals(t, "ChatMessage");
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async () => {}};
  globalThis.foundry.utils.mergeObject ??= (a, b) => ({...a, ...b});
  game.i18n.format = (key, {names}) => `${key.split(".").at(-1)} ${names}`;
  // The server's view (Foundry's own Combatant loads the world Actor): the cat is a Token of the GM's Actor.
  Object.assign(combat.combatants.get("cat").token, {actorLink: false, baseActor: {testUserPermission: user => user.isGM === true}});
  const {updateEmbeddedDocuments} = combat;
  combat.updateEmbeddedDocuments = async (type, updates, options) => {
    assert.ok(game.user.isGM || !updates.some(({_id}) => _id === "cat"), "the server refuses the player's write, and all in it");
    return updateEmbeddedDocuments.call(combat, type, updates, options);
  };
  const query = async (name, data) => {
    asked.push(data.ids);
    game.user = gm;
    try { return await handler(JSON.parse(JSON.stringify(data)), {user: player}); } finally { game.user = player; }
  };
  const gm = {...GM, isSelf: true, query};
  Object.assign(game, {user: player, users: {activeGM: gm}});
  const numbers = () => ["a", "cat", "foe"].map(id => combat.combatants.get(id).initiative);
  await combat.rollInitiative("cat", {formula: "7"});
  assert.deepEqual([asked, rolled, numbers()], [[["cat"]], [[gm.id, "cat", "7"]], [null, 12, null]]);
  rolled.length = 0;
  combat.combatants.get("cat").initiative = null;
  await combat.rollInitiative(["a", "cat", "foe"]);
  assert.deepEqual([asked.length, rolled.map(([, id]) => id).sort(), numbers()], [2, ["a", "cat"], [12, 12, null]]);
  rolled.length = 0;
  await handler({combatId: "fight", ids: ["foe"]}, {user: player});
  assert.deepEqual(rolled, [], "not theirs");
  game.users.activeGM = null;
  await combat.rollInitiative("cat");
  assert.deepEqual([rolled, told], [[], ["InitiativeNoGM cat"]]);
});

test("an End Turn the server has just before a change of the order wins: the change is taken back and nobody loses or repeats a turn", async t => {
  const entries = [["a", 20, ann], ["b", 15, bo], ["c", 10, ann], ["foe", 5, foe]];
  for ( const [ask, id] of [["takeTurn", "b"], ["goNext", "c"]] ) {
    const {combat, log, advance, order, wildpath} = await fight(t, entries);
    const {updateEmbeddedDocuments} = combat;
    combat.updateEmbeddedDocuments = async (type, updates, options) => {
      delete combat.updateEmbeddedDocuments;
      combat.receive({round: 1, turn: 1}, {});
      // Foundry has the client that asked send the place, which here is a's.
      return updateEmbeddedDocuments.call(combat, type, updates, {combatTurn: 0, ...options, wildpath: {turnStays: true, ...options.wildpath}});
    };
    assert.equal(await combat[ask](id), false, ask);
    await combat.events;
    assert.deepEqual([combat.combatant.id, order(), wildpath("a").turnHeld ?? 0], ["b", "a b c foe", 0], ask);
    assert.deepEqual([await advance(), await advance()], ["c", "foe"], ask);
    assert.deepEqual(log.filter(line => /^(start|again|end)/u.test(line)), ["end a", "start b", "end b", "start c", "end c", "start foe"], ask);
    await advance();
    assert.equal(await combat.takeTurn("b"), true, "the next one asked in time is done");
  }
});

test("an Initiative changed by hand while an ally waits passes over nobody still to act", async t => {
  const entries = [["a", 20, ann], ["b", 15, bo], ["c", 10, ann], ["foe", 5, foe]];
  for ( const [id, initiative] of [["a", 25], ["b", 3], ["foe", 30]] ) {
    const {combat, log, advance} = await fight(t, entries);
    await combat.takeTurn("b");
    // Combatant#_preUpdate: a new number ends the place it had taken.
    await combat.updateEmbeddedDocuments("Combatant", [{_id: id, initiative, "flags.wildpath.turnPlace": null}], {wildpath: {turnStays: true}});
    assert.equal(combat.combatant.id, "b");
    const acted = [await advance(), await advance(), await advance()];
    assert.deepEqual([acted.sort(), combat.round], [["a", "c", "foe"], 1], `${id} at ${initiative}`);
    assert.deepEqual(log.filter(line => /^again/u.test(line)), []);
    assert.equal((await advance(), combat.round), 2);
  }
  // One that rolls only now joins ahead, as ever; and with nobody waiting the number typed is the place.
  const joined = await fight(t, [...entries, ["late", null, bo]]);
  await joined.combat.takeTurn("b");
  await joined.combat.updateEmbeddedDocuments("Combatant", [{_id: "late", initiative: 30}], {wildpath: {turnStays: true, initiativeRolled: {late: true}}});
  await joined.combat.updateEmbeddedDocuments("Combatant", [{_id: "a", "flags.wildpath.turnHeld": 0}]);
  await joined.combat.updateEmbeddedDocuments("Combatant", [{_id: "foe", initiative: 40}], {wildpath: {turnStays: true}});
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([joined.order(), joined.combat.combatant.id], ["foe late b a c", "b"]);
});

test("the first turn a creature starts in a fight is recorded, in the round it joined or the next; one begun again starts anew", async t => {
  const {combat, advance, wildpath} = await fight(t, [["a", 20, ann], ["foe", 5, foe]]);
  await advance();
  assert.deepEqual([wildpath("a").firstTurn, wildpath("foe").firstTurn], [1, 1]);
  await combat.combatants.get("foe").update({"flags.wildpath.turnStarted": 0, "flags.wildpath.firstTurn": null}); // as one that joined ahead of the turn
  await advance();
  await advance();
  assert.deepEqual([wildpath("a").firstTurn, wildpath("a").turnStarted, wildpath("foe").firstTurn], [1, 2, 2]);
  combat.round = 0;
  await combat._preUpdate({round: 1, turn: 0}, {}, null);
  assert.deepEqual([wildpath("a").firstTurn, wildpath("foe").firstTurn], [null, null]);
});

test("a turn once taken back can still be taken over after the GM steps back to it", async t => {
  const {combat, order, wildpath} = await fight(t, [["a", 20, ann], ["b", 15, bo], ["foe", 5, foe]]);
  const {updateEmbeddedDocuments} = combat;
  combat.updateEmbeddedDocuments = async (...args) => {
    delete combat.updateEmbeddedDocuments;
    combat.receive({round: 1, turn: 1}, {});
    return updateEmbeddedDocuments.apply(combat, args);
  };
  assert.equal(await combat.takeTurn("b"), false);
  await combat.events;
  combat.receive({round: 1, turn: 0}, {turnEvents: false}); // Previous Turn
  await combat.combatants.get("b").update({"flags.wildpath.turnStarted": 0}); // as if it had not begun
  assert.equal(await combat.takeTurn("b"), true);
  assert.deepEqual([combat.combatant.id, order(), wildpath("a").turnHeld], ["b", "b a foe", 1]);
});
