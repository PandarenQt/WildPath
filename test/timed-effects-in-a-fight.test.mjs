import {test} from "node:test";
import assert from "node:assert/strict";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

globalThis.Actor = class {};
/** V14's ActiveEffect where time counts it, as its client source has it. */
globalThis.ActiveEffect = class {
  async _preCreate(data) {
    this.updateSource({start: {...this.constructor.getEffectStart(), ...data.start}});
  }
  static getEffectStart(combat=game.combat) {
    if ( !combat?.started ) combat = null;
    return {time: game.time.worldTime, combat: combat?.id ?? null, combatant: combat?.combatant?.id ?? null, initiative: null,
      round: combat?.round ?? null, turn: combat?.turn ?? null};
  }
  updateSource({start, ...flags}) {
    if ( start ) this._source.start = start;
    if ( flags["flags.wildpath.begunTurn"] ) this.flags.wildpath = {...this.flags.wildpath, begunTurn: flags["flags.wildpath.begunTurn"]};
  }
  get start() { return {...this._source.start, combat: game.combats.get(this._source.start.combat) ?? null}; }
  updateDuration(context) {
    const duration = {...this._source.duration};
    return this.duration = ["rounds", "turns"].includes(duration.units) ? this._prepareCombatBasedDuration(duration, context) : this._prepareTimeBasedDuration(duration, context);
  }
  _prepareCombatBasedDuration(duration, context) {
    const combat = this.start.combat ?? game.combat;
    return Object.assign(duration, {remaining: combat ? duration.value - ((context?.round ?? combat.round) - this.start.round) : Infinity});
  }
  _prepareTimeBasedDuration(duration) {
    const unit = {seconds: 1, minutes: 60, hours: 3600}[duration.units];
    const secondsRemaining = this.start.time + (duration.value * unit) - game.time.worldTime;
    return Object.assign(duration, {secondsRemaining, remaining: Math.ceil(secondsRemaining / unit)});
  }
  isExpiryEvent(event, context) {
    const {expiry} = this.duration;
    if ( !expiry ) return true;
    if ( event === "updateWorldTime" ) return !game.combat?.getCombatantsByActor(this.actor).length;
    if ( event !== expiry ) return false;
    const {combat} = context;
    const own = !combat.started ? null : (combat === this.start.combat) ? combat.combatants.get(this.start.combatant) : combat.getCombatantsByActor(this.actor)[0];
    return Boolean(own) && ((event === "turnEnd") ? (own.id === context.ended) : (combat.combatant === own));
  }
};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");
const {markCasterConcentration, settleRoundEffects} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");

const MINUTE = {value: 60, units: "seconds", expiry: "turnStart"};
const BARE_MINUTE = {value: 1, units: "minutes"};
const collection = entries => Object.assign(entries, {get: id => entries.find(entry => entry.id === id)});

/** A world with creatures a to d, `fights` of them, and V14's registry: what ends an effect, and when, is in `log`. */
function world(t) {
  restoreGlobals(t, "game", "CONFIG");
  const log = [];
  const registry = new Set();
  const actors = Object.fromEntries(["a", "b", "c", "d"].map(id => [id, {id, uuid: `Actor.${id}`, documentName: "Actor", effects: [],
    async deleteEmbeddedDocuments(_type, ids) { log.push(...ids.map(each => `${each} settled`)); },
    async updateEmbeddedDocuments(_type, updates) {
      for ( const {_id, start} of updates ) [...registry].find(effect => effect.id === _id)._source.start = start;
    },
    async createEmbeddedDocuments(_type, [data]) { return [await give("marker", id, data.duration, {data, flags: data.flags})]; }}]));
  const gm = {id: "gm", isGM: true};
  globalThis.game = {combat: null, combats: collection([]), user: gm, users: {activeGM: gm}, time: {worldTime: 1000}, _documentsReady: true, i18n: {format: key => key}};
  const combatant = (id, roundJoined=1) => ({id: `c-${id}`, actor: actors[id], actorId: id, tokenId: `t-${id}`, initiative: 10, roundJoined});
  const start = (id, ...members) => {
    const turns = collection(members.map(member => combatant(member)));
    const combat = {id, round: 1, turn: 0, turns, combatants: turns, get started() { return this.round > 0; }, get combatant() { return this.turns[this.turn]; },
      getCombatantsByActor(actor) { return this.combatants.filter(entry => entry.actor === actor); }};
    game.combats.push(combat);
    game.combat ??= combat;
    return combat;
  };
  async function give(id, bearer, duration, {data={}, flags={}, by=null}={}) {
    const effect = Object.assign(Object.create(WildPathActiveEffect.prototype), {id, parent: actors[bearer], actor: actors[bearer], statuses: new Set(),
      flags: by ? {wildpath: {conditionEffect: {sourceRef: `token:t-${by}`}}} : flags, _source: {duration, start: null}});
    await effect._preCreate(data, {}, {});
    effect.updateDuration();
    registry.add(effect);
    return effect;
  }
  const refresh = (event, context, where) => {
    for ( const effect of registry ) {
      if ( event !== "turnEnd" ) effect.updateDuration(context);
      if ( (effect.duration.remaining <= 0) && effect.isExpiryEvent(event, context) ) { registry.delete(effect); log.push(`${effect.id} ${where}`); }
    }
  };
  /** The next turn of `combat`, as V14 tells of it: every effect is prepared again once the combat has gone on. */
  const next = combat => {
    const past = {combat, round: combat.round, turn: combat.turn, ended: combat.combatant.id};
    Object.assign(combat, (combat.turn + 1 < combat.turns.length) ? {turn: combat.turn + 1} : {round: combat.round + 1, turn: 0});
    for ( const effect of registry ) effect.updateDuration();
    const at = `${combat.round}:${combat.turn}`;
    refresh("turnEnd", past, `at the end of ${past.round}:${past.turn}`);
    if ( combat.turn === 0 ) refresh("roundStart", {combat, round: combat.round}, `as round ${combat.round} began`);
    refresh("turnStart", {combat, round: combat.round, turn: combat.turn}, at);
  };
  const until = (combat, round, turn=0) => { while ( (combat.round < round) || (combat.turn < turn) ) next(combat); };
  const pass = seconds => { game.time.worldTime += seconds; refresh("updateWorldTime", {}, `after ${seconds} s`); };
  const end = async combat => {
    game.combats.splice(game.combats.indexOf(combat), 1);
    if ( game.combat === combat ) game.combat = null;
    combat.turn = null;
    await settleRoundEffects(combat, {game, registry});
    for ( const effect of registry ) effect.updateDuration();
  };
  const remove = async (combat, id) => {
    const gone = combat.combatants.get(`c-${id}`);
    combat.turns.splice(combat.turns.indexOf(gone), 1);
    await settleRoundEffects(combat, {removed: gone, game, registry});
    for ( const effect of registry ) effect.updateDuration();
  };
  return {actors, combatant, start, give, next, until, pass, end, remove, log, registry};
}

test("a minute is ten rounds, up as its caster's turn comes again, with an event to end it or none", async t => {
  for ( const duration of [MINUTE, BARE_MINUTE] ) {
    const {start, give, until, log} = world(t);
    const combat = start("f", "a", "b", "c");
    until(combat, 2, 1);
    await give("bless", "c", duration, {by: "b"});
    until(combat, 12, 0);
    assert.deepEqual(log, [], "the creature ahead of its caster has a turn of it left");
    until(combat, 12, 1);
    assert.equal(log.length, 1);
  }
});

test("a caster's marker (Fog Cloud) lasts until its own turn too", async t => {
  const {actors, start, until, log} = world(t);
  const combat = start("f", "a", "b");
  until(combat, 1, 1);
  await markCasterConcentration({options: {actor: actors.b}, state: {actionDefinition: {concentration: {duration: BARE_MINUTE}}, source: {tokenId: "t-b"}}}, {game});
  until(combat, 11, 1);
  assert.deepEqual(log, ["marker 11:1"]);
});

test("an effect up at a turn's end lasts its last round out", async t => {
  const {start, give, until, log} = world(t);
  const combat = start("f", "a", "b");
  until(combat, 2, 1);
  await give("slow", "b", {...MINUTE, expiry: "turnEnd"});
  until(combat, 14);
  assert.deepEqual(log, ["slow at the end of 12:1"]);
});

test("6 seconds are a round and 7 are two; an hour is hardly touched", async t => {
  const {start, give, until, log} = world(t);
  const combat = start("f", "a", "b");
  await give("six", "a", {...MINUTE, value: 6});
  await give("seven", "a", {...MINUTE, value: 7});
  const hour = await give("hour", "a", {value: 1, units: "hours"});
  until(combat, 5);
  assert.deepEqual(log, ["six 2:0", "seven 3:0"]);
  assert.equal(hour.duration.secondsRemaining, 3600 - 24);
});

test("one begun before the fight counts its rounds as well, all a spell sustains on its caster's turns", async t => {
  const {start, give, until, pass, log} = world(t);
  await give("on-a", "a", MINUTE, {by: "b"});
  await give("on-b", "b", MINUTE, {by: "b"});
  await give("on-a-bystander", "d", MINUTE, {by: "b"});
  pass(30);
  const combat = start("f", "a", "b", "c");
  until(combat, 6);
  assert.deepEqual(log, []);
  until(combat, 7);
  assert.deepEqual(log, ["on-a 6:1", "on-b 6:1", "on-a-bystander 6:1"]);
});

test("a creature that joins late counts from there, and keeps what is left as it leaves or the fight ends", async t => {
  const {start, combatant, give, until, end, remove, pass, log, registry} = world(t);
  const [early, late] = [await give("early", "a", MINUTE), await give("late", "c", BARE_MINUTE)];
  const combat = start("f", "a", "b");
  until(combat, 4);
  combat.turns.push(combatant("c", 4));
  until(combat, 6);
  assert.deepEqual([early, late].map(effect => effect.duration.secondsRemaining), [30, 48]);
  await remove(combat, "c");
  until(combat, 8);
  assert.deepEqual([early, late].map(effect => effect.duration.secondsRemaining), [18, 48], "out of the fight no round counts");
  await end(combat);
  assert.deepEqual([early, late].map(effect => effect.duration.secondsRemaining), [18, 48]);
  const again = start("g", "a", "c");
  until(again, 3);
  assert.deepEqual([early, late].map(effect => effect.duration.secondsRemaining), [6, 36], "the next fight goes on from there");
  await end(again);
  pass(6);
  assert.deepEqual([log, registry.size], [["early after 6 s"], 1]);
});

test("a minute that ran out in its last round ends with the fight", async t => {
  const {start, give, until, end, log} = world(t);
  const combat = start("f", "a", "b");
  until(combat, 1, 1);
  await give("bless", "b", MINUTE);
  until(combat, 11);
  await end(combat);
  assert.deepEqual(log, ["bless settled"]);
});

test("of two fights each counts its own, whichever the GM looks at; one left behind counts nothing", async t => {
  const {start, give, until, end, log} = world(t);
  const left = await give("before", "c", MINUTE);
  const [viewed, other] = [start("f", "a", "b"), start("g", "c", "d")];
  until(other, 5, 1);
  const effect = await give("mid", "d", MINUTE);
  assert.deepEqual([effect._source.start.combat, effect._source.start.round], ["g", 5]);
  until(viewed, 9);
  assert.deepEqual([left, effect].map(each => each.duration.secondsRemaining), [36, 60]);
  await end(viewed);
  until(other, 15, 1);
  assert.deepEqual(log, ["before 11:0", "mid 15:1"]);
  const [old, stale] = [start("old", "a"), await give("bystander", "d", MINUTE, {data: {start: {combat: "old", combatant: "c-a", round: 1, turn: 0}}})];
  until(other, 17);
  assert.equal(old.round, 1);
  assert.ok(stale.duration.secondsRemaining < 60, "begun by the fight on screen, which it is not in");
});

test("the GM's own time counts besides; a turned-back round is counted again; where turns move the clock only that counts", async t => {
  const {start, give, until, pass, log} = world(t);
  const combat = start("f", "a", "b");
  const effect = await give("bless", "a", MINUTE);
  until(combat, 4);
  pass(12);
  effect.updateDuration();
  assert.equal(effect.duration.secondsRemaining, 30);
  Object.assign(combat, {round: 2, turn: 1});
  assert.equal(effect.updateDuration({combat, round: 2, turn: 1}).secondsRemaining, 42);
  globalThis.CONFIG = {time: {roundTime: 6}};
  assert.equal(effect.updateDuration().secondsRemaining, 48);
  assert.deepEqual(log, []);
});

test("its caster's place in the order moves with a creature that joins ahead", async t => {
  const {start, combatant, give, until, log} = world(t);
  const combat = start("f", "a", "b");
  until(combat, 1, 1);
  await give("bless", "a", BARE_MINUTE);
  combat.turns.unshift(combatant("c"));
  combat.turn = 2;
  until(combat, 11, 1);
  assert.deepEqual(log, []);
  until(combat, 11, 2);
  assert.equal(log.length, 1);
});
