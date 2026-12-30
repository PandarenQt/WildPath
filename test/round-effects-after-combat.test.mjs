import {test} from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to import the real ActiveEffect class; its V14 parent counts rounds as V14 does: in the combat its
// start names, else in the viewed one (`game.combat`).
globalThis.Actor = class {};
globalThis.ActiveEffect = class {
  _prepareCombatBasedDuration(duration, context) {
    const combat = game.combats?.get(this.start.combat?.id) ?? game.combat;
    const [entry] = combat?.started ? combat.getCombatantsByActor(this.actor) : [];
    if ( entry ) return Object.assign(duration, {remaining: duration.value - ((context?.round ?? combat.round) - entry.roundJoined)});
    return Object.assign(duration, this.counted ?? {seconds: null, remaining: Infinity, label: "None"});
  }
  _prepareTimeBasedDuration(duration) {
    const left = this.start.time + duration.value - game.time.worldTime;
    return Object.assign(duration, {seconds: duration.value, remaining: left, secondsRemaining: left});
  }
};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");
const {settleRoundEffects} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");

const DODGE = {value: 1, units: "rounds", expiry: "turnStart"};
const gm = {id: "gm", isGM: true};

/** A creature, its writes kept in `log`: [what, ids or updates]. */
function creature(id, {token=null}={}) {
  const log = [];
  return {id, uuid: token ? `Scene.s.Token.${token}.Actor.${id}` : `Actor.${id}`, isToken: Boolean(token), token: token ? {id: token} : null, log,
    deleteEmbeddedDocuments: async (type, ids) => { log.push(["end", ids]); },
    updateEmbeddedDocuments: async (type, updates) => { log.push(["update", updates]); }};
}
const combatant = (actor, extra={}) => ({id: `c-${actor.token?.id ?? actor.id}`, actor, tokenId: actor.token?.id ?? null, initiative: 12, roundJoined: 1, ...extra});
function fight(id, combatants, {round=3, turn=0}={}) {
  return {id, round, turn, started: round > 0, turns: combatants, combatants: Object.assign([...combatants], {get: key => combatants.find(entry => entry.id === key)})};
}
const effect = (actor, id, duration, start, extra={}) => ({id, actor, parent: actor, _source: {duration, start}, ...extra});
const on = (combat, entry, round=combat.round) => ({time: 0, combat: combat.id, combatant: entry.id, round, turn: 0});
const NOWHERE = {time: 0, combat: null, combatant: null, round: null, turn: null};
/** The world once `combats` are what is left of its fights. */
const world = (combats, user=gm) => ({user, users: {activeGM: gm}, time: {worldTime: 500}, combats: Object.assign([...combats], {get: id => combats.find(entry => entry.id === id)})});
const AFTER = {time: 500, combat: null, combatant: null, initiative: null, round: null, turn: null};

test("a deleted fight ends what had at most a round left, on world and unlinked creatures; longer effects keep their rounds left", async () => {
  const [hero, ogre, stray] = [creature("hero"), creature("ogre", {token: "t1"}), creature("stray")];
  const [first, second] = [combatant(hero), combatant(ogre)];
  const combat = fight("f", [first, second], {round: 5});
  const minutes = {value: 60, units: "seconds", expiry: "turnStart"};
  const registry = new Set([
    effect(hero, "dodge", DODGE, on(combat, first)),
    effect(hero, "disengage", {value: 0, units: "turns", expiry: "turnEnd"}, on(combat, first)),
    effect(hero, "long", {value: 10, units: "rounds", expiry: null}, on(combat, first, 2)),
    effect(hero, "nearly", {value: 4, units: "rounds", expiry: "turnStart"}, on(combat, first, 2)),
    effect(hero, "before", {value: 10, units: "rounds", expiry: "turnStart"}, NOWHERE),
    effect(hero, "minute", minutes, {...on(combat, first), time: 500}),
    effect(hero, "until-fight-ends", {value: 1, units: "rounds", expiry: "combatEnd"}, on(combat, first)),
    effect(ogre, "stunned", DODGE, on(combat, first)),
    effect(stray, "shielded", DODGE, on(combat, first)),
    effect(stray, "elsewhere", DODGE, NOWHERE)
  ]);
  await settleRoundEffects(combat, {game: world([]), registry});
  assert.deepEqual(hero.log, [["end", ["dodge", "disengage", "nearly"]], ["update", [
    {_id: "long", duration: {value: 7, units: "rounds"}, start: AFTER}, {_id: "before", duration: {value: 6, units: "rounds"}, start: AFTER},
    {_id: "minute", start: AFTER}]]]);
  assert.deepEqual(ogre.log, [["end", ["stunned"]]]);
  assert.deepEqual(stray.log, [["end", ["shielded"]]], "given by a combatant to a creature outside the fight; one no fight counted stays");
  await settleRoundEffects(combat, {game: world([]), registry});
  assert.equal(hero.log.filter(([what]) => what === "end").length, 1, "never ended twice");
});

test("an effect suppressed or switched off as its fight ends keeps what is left, and is not ended", async () => {
  const hero = creature("hero");
  const entry = combatant(hero);
  const combat = fight("f", [entry], {round: 5});
  const ten = {value: 10, units: "rounds", expiry: "turnStart"};
  const running = effect(hero, "running", ten, on(combat, entry, 2));
  hero.effects = [running, effect(hero, "suppressed", ten, NOWHERE), effect(hero, "off", ten, on(combat, entry, 2), {disabled: true}),
    effect(hero, "spent", DODGE, on(combat, entry, 2), {disabled: true}), effect(hero, "kept to switch on", ten, NOWHERE, {disabled: true}),
    effect(hero, "minute", {value: 60, units: "seconds", expiry: "turnStart"}, {...on(combat, entry, 2), time: 480})];
  await settleRoundEffects(combat, {game: world([]), registry: new Set([running])});
  const rounds = (_id, value) => ({_id, duration: {value, units: "rounds"}, start: AFTER});
  assert.deepEqual(hero.log, [["update", [rounds("running", 7), rounds("suppressed", 6), rounds("off", 7), rounds("spent", 0),
    {_id: "minute", start: {...AFTER, time: 462}}]]]);
});

test("only the active GM settles, and only a fight that had started", async () => {
  const hero = creature("hero");
  const entry = combatant(hero);
  const combat = fight("f", [entry]);
  await settleRoundEffects(combat, {game: world([], {id: "player"}), registry: new Set([effect(hero, "dodge", DODGE, on(combat, entry))])});
  await settleRoundEffects(fight("f", [entry], {round: 0}), {game: world([]), registry: new Set([effect(hero, "dodge", DODGE, NOWHERE)])});
  assert.deepEqual(hero.log, []);
});

test("a creature still in another started fight keeps its effect, counted by its turns there; one not started counts nothing", async () => {
  const hero = creature("hero");
  const entry = combatant(hero);
  const combat = fight("f", [entry]);
  const other = fight("g", [combatant(hero, {id: "c-other", initiative: 7})], {round: 2, turn: 0});
  const dodge = () => new Set([effect(hero, "dodge", DODGE, on(combat, entry))]);
  await settleRoundEffects(combat, {game: world([other]), registry: dodge()});
  assert.deepEqual(hero.log, [["update", [{_id: "dodge", duration: {value: 1, units: "rounds"},
    start: {time: 500, combat: "g", combatant: "c-other", initiative: 7, round: 2, turn: 0}}]]]);
  await settleRoundEffects(combat, {game: world([{...other, started: false}]), registry: dodge()});
  assert.deepEqual(hero.log.at(-1), ["end", ["dodge"]]);
  hero.log.length = 0;
  await settleRoundEffects(combat, {game: world([other]), registry: new Set([effect(hero, "there", DODGE, on(other, other.combatants[0]))])});
  assert.deepEqual(hero.log, [], "one the other fight counts already");
});

test("a Combatant removed: its own effects end, one it gave goes on from its bearer's turns, one on another's turn is left", async () => {
  const [monk, ogre, cleric] = [creature("monk"), creature("ogre"), creature("cleric")];
  const [gone, foe, ally] = [combatant(monk), combatant(ogre), combatant(cleric)];
  const combat = fight("f", [foe, ally]);
  await settleRoundEffects(combat, {removed: gone, game: world([combat]), registry: new Set([
    effect(monk, "dodge", DODGE, on(combat, gone)),
    effect(monk, "blessed", DODGE, on(combat, ally)),
    effect(ogre, "stunned", DODGE, on(combat, gone)),
    effect(cleric, "shield", DODGE, on(combat, ally))
  ])});
  assert.deepEqual(monk.log, [["end", ["dodge"]]]);
  assert.deepEqual(ogre.log, [["update", [{_id: "stunned", duration: {value: 1, units: "rounds"},
    start: {time: 500, combat: "f", combatant: "c-ogre", initiative: 12, round: 3, turn: 0}}]]]);
  assert.deepEqual(cleric.log, []);
});

test("rounds no combat counts pass by world time, 6 seconds each; counted ones and \"until combat ends\" stay V14's", t => {
  t.after(() => { delete globalThis.game; });
  globalThis.game = {_documentsReady: true, time: {worldTime: 130}};
  const prepare = (duration, counted) => Object.assign(Object.create(WildPathActiveEffect.prototype), {start: {time: 100}, counted})._prepareCombatBasedDuration({...duration}, {});
  assert.deepEqual([prepare({value: 10, units: "rounds", expiry: "turnStart"})].map(({units, remaining}) => [units, remaining]), [["seconds", 30]]);
  assert.equal(prepare(DODGE).remaining, -24, "run out: the next time change ends it");
  assert.equal(prepare(DODGE, {remaining: 1}).units, "rounds");
  assert.equal(prepare({...DODGE, expiry: "combatEnd"}).remaining, Infinity);
  globalThis.game._documentsReady = false;
  assert.equal(prepare(DODGE).remaining, Infinity);
});

test("a minute given in a fight is ten of its rounds, and keeps what is left once the fight is over", async t => {
  t.after(() => { delete globalThis.game; });
  const hero = creature("hero");
  const combat = fight("f", [combatant(hero)], {round: 12});
  globalThis.game = {...world([combat]), _documentsReady: true};
  const minute = {value: 60, units: "seconds", expiry: "turnStart"};
  const left = (start, context) => Object.assign(Object.create(WildPathActiveEffect.prototype), {start})._prepareTimeBasedDuration({...minute}, context).remaining;
  assert.equal(left({time: 500, combat, round: 2}), 0);
  assert.equal(left({time: 500, combat, round: 3}), 6);
  assert.equal(left({time: 500, combat, round: 3}, {combat, round: 13}), 0, "the round V14 tells of");
  assert.equal(left({time: 500, combat, round: 3}, {combat: fight("g", []), round: 40}), 6, "another fight's round is not its own");
  assert.equal(left({time: 490, combat, round: 9}), 32, "world time the GM moves on counts as well");
  assert.equal(left({time: 500, combat: null, round: null}), 60);
  await settleRoundEffects(combat, {game: world([]), registry: new Set([effect(hero, "minute", minute, {...on(combat, combat.turns[0], 8), time: 500})])});
  assert.deepEqual(hero.log, [["update", [{_id: "minute", start: {...AFTER, time: 476}}]]]);
});

test("a creature in a started fight the GM does not view has its rounds counted there, not by world time", t => {
  t.after(() => { delete globalThis.game; });
  const [ogre, stray] = [creature("ogre"), creature("stray")];
  const seen = combat => Object.assign(combat, {getCombatantsByActor: actor => combat.combatants.filter(entry => entry.actor === actor)});
  const running = seen(fight("g", [combatant(ogre, {roundJoined: 2})], {round: 4}));
  const prepared = seen(fight("f", [combatant(ogre)], {round: 0}));
  const elsewhere = seen(fight("h", [combatant(creature("other"))], {round: 9}));
  const prepare = (duration, {viewed=null, actor=ogre, context}={}) => {
    globalThis.game = {...world([prepared, elsewhere, running]), _documentsReady: true, combat: viewed};
    return Object.assign(Object.create(WildPathActiveEffect.prototype), {start: {time: 500, combat: null}, actor})
      ._prepareCombatBasedDuration({...duration}, context);
  };
  const long = {value: 10, units: "rounds", expiry: "turnStart"};
  for ( const viewed of [null, prepared, elsewhere, running] ) {
    const dodge = prepare(DODGE, {viewed, context: {combat: running, round: 4}}).remaining;
    assert.ok((dodge <= 0) || (dodge === Infinity), "run out, as V14 reads it: its creature's next turn start ends it");
    assert.deepEqual([prepare(long, {viewed})].map(({units, remaining}) => [units, remaining]), [["rounds", 8]]);
    assert.equal(prepare(long, {viewed, context: {combat: running, round: 5}}).remaining, 7);
    assert.equal(prepare({value: 1, units: "rounds", expiry: null}, {viewed}).remaining, -1);
  }
  assert.equal(prepare(long, {viewed: elsewhere, context: {combat: elsewhere, round: 9}}).remaining, 8, "another fight's round is not its own");
  assert.equal(prepare(long, {viewed: running, actor: stray}).units, "seconds", "in no fight: world time");
});

test("a name that is a whole sentence does not float across the map", () => {
  const shown = [];
  ActiveEffect.prototype._displayScrollingStatus = function() { shown.push(this.name); };
  for ( const name of ["Dodging", "Confusion: The target does not move or take actions."] ) {
    WildPathActiveEffect.prototype._displayScrollingStatus.call({name, __proto__: WildPathActiveEffect.prototype}, true);
  }
  assert.deepEqual(shown, ["Dodging"]);
});
