import {test} from "node:test";
import assert from "node:assert/strict";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

globalThis.Actor = class {};
/** V14's ActiveEffect as its client source counts turns and rounds, and ends an effect at a turn's end. */
globalThis.ActiveEffect = class {
  async _preCreate() {}
  async _preUpdate() {}
  updateSource(changes) { for ( const [path, value] of Object.entries(changes) ) foundry.utils.setProperty(this, path, value); }
  updateDuration(context) { return this.duration = this._prepareCombatBasedDuration({...this.duration}, context); }
  _prepareCombatBasedDuration(duration, context) {
    const {combat, round, turn} = this.start;
    const now = {round: context?.round ?? combat.round, turn: 1 + (context?.turn ?? combat.turn)};
    const elapsed = (duration.units === "rounds") ? now.round - round
      : Math.max(0, (combat.turns.length - (turn + 1)) + (combat.turns.length * (now.round - round - 1))) + ((round === now.round) ? Math.max(0, now.turn - (turn + 1)) : now.turn);
    return Object.assign(duration, {remaining: duration.value - elapsed});
  }
  isExpiryEvent(event, {ended}) { return (this.duration.expiry === event) && (this.start.combatant === ended); }
};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {
  getProperty: (object, path) => path.split(".").reduce((at, key) => at?.[key], object),
  setProperty: (object, path, value) => { const keys = path.split("."), last = keys.pop(); keys.reduce((at, key) => (at[key] ??= {}), object)[last] = value; }}};
const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");
const {turnFacts} = await import("../module/helpers/combat.mjs");

/** A fight of a, b and c on a's turn, and `give`: an effect on a creature as V14 starts it. */
function fight(t) {
  restoreGlobals(t, "game");
  const entries = Object.fromEntries(["a", "b", "c", "late"].map(id => [id, {id, actor: {documentName: "Actor", uuid: `Actor.${id}`, effects: []}}]));
  const combat = {id: "f", started: true, round: 1, turn: 0, turns: [entries.a, entries.b, entries.c],
    get combatant() { return this.turns[this.turn]; }, get combatants() { return this.turns; }};
  globalThis.game = {combat, combats: [combat], user: {id: "gm", isGM: true}};
  const give = async (id, duration, {ends=id}={}) => {
    const effect = Object.assign(Object.create(WildPathActiveEffect.prototype), {parent: entries[id].actor, flags: {}, statuses: new Set(["marked"]), duration, _source: {duration},
      start: {combat, round: combat.round, turn: combat.turn, combatant: ends}});
    await effect._preCreate({}, {}, {});
    entries[id].actor.effects.push(effect);
    return effect;
  };
  /** Whether it ends as `id`'s turn ends: V14 tells it once the combat has gone on, the effect prepared again since or not. */
  const endsWith = (effect, id) => {
    const context = {combat, round: combat.round, turn: combat.turn, ended: id};
    Object.assign(combat, (combat.turn + 1 < combat.turns.length) ? {turn: combat.turn + 1} : {round: combat.round + 1, turn: 0});
    effect.updateDuration();
    return (effect.duration.remaining <= 0) && effect.isExpiryEvent("turnEnd", context);
  };
  const begun = id => turnFacts(entries[id].actor, {game: globalThis.game}).startedThisTurn.marked === true;
  return {combat, entries, give, endsWith, begun};
}
const NEXT_END = {value: 1, units: "turns", expiry: "turnEnd"};

test("an effect given on one's own turn until the end of the next lasts to it, though a creature joins ahead meanwhile", async t => {
  for ( const units of ["turns", "rounds"] ) for ( const joins of [false, true] ) {
    const {combat, entries, give, endsWith, begun} = fight(t);
    const effect = await give("a", {...NEXT_END, units});
    if ( joins ) Object.assign(combat, {turns: [entries.late, ...combat.turns], turn: 1});
    effect.updateDuration();
    assert.deepEqual([effect.duration.remaining, begun("a")], [1, true], "no turn has passed");
    assert.equal(endsWith(effect, "a"), false);
    assert.equal(begun("a"), false);
    while ( combat.combatant !== entries.a ) assert.equal(endsWith(effect, combat.combatant.id), false);
    assert.equal(endsWith(effect, "a"), true, `${units}, ${joins}`);
  }
});

test("the last in the order keeps such an effect past its own turn too", async t => {
  const {combat, give, endsWith} = fight(t);
  combat.turn = 2;
  const effect = await give("c", {...NEXT_END, units: "rounds"});
  assert.deepEqual([endsWith(effect, "c"), endsWith(effect, "a"), endsWith(effect, "b"), endsWith(effect, "c")], [false, false, false, true]);
});

test("an effect given in a turn an ally then takes over began in the waiting creature's turn, not the ally's", async t => {
  const {combat, entries, give, endsWith, begun} = fight(t);
  const effect = await give("a", {...NEXT_END});
  combat.turns = [entries.b, entries.a, entries.c];
  assert.equal(begun("a"), false, "b's turn");
  assert.equal(endsWith(effect, "b"), false);
  assert.equal(begun("a"), true, "its own goes on");
  assert.equal(endsWith(effect, "a"), false, "its next turn is next round's");
});

test("an effect begun again notes the turn it is given anew in; an undo does not", async t => {
  const {combat, give, begun} = fight(t);
  const effect = await give("a", {...NEXT_END});
  combat.turn = 1;
  const again = {start: {combat, round: 1, turn: 1}};
  await effect._preUpdate(again, {}, {isGM: true});
  assert.equal(again.flags.wildpath.begunTurn, "f:1:b");
  const back = {start: {combat, round: 1, turn: 0}};
  await effect._preUpdate(back, {wildpath: {rollback: true}}, {isGM: true});
  assert.deepEqual([back.flags, begun("a")], [undefined, false]);
});

test("a copy that keeps its start keeps the turn noted with it: carried to a summon on a later turn, it lasts no longer", async t => {
  const {combat, entries, give, endsWith} = fight(t);
  const effect = await give("a", {...NEXT_END});
  combat.turn = 2;
  const data = {start: {combat: "f", round: 1, turn: 0, combatant: "c"}, flags: structuredClone(effect.flags)};
  const copy = Object.assign(Object.create(WildPathActiveEffect.prototype), {parent: entries.c.actor, statuses: new Set(), duration: {...NEXT_END}, _source: {duration: NEXT_END},
    ...data, start: {...data.start, combat}});
  await copy._preCreate(data, {}, {});
  assert.equal(copy.flags.wildpath.begunTurn, "f:1:a");
  assert.equal(endsWith(copy, "c"), true);
});
