import {test} from "node:test";
import assert from "node:assert/strict";
import {lastingAreaFixture} from "./fixtures/action-runtime.mjs";

/**
 * A lasting area (`options`: lastingAreaFixture's) cast at world time 1000, outside a fight unless `fight` is its caster's.
 * `pass(seconds)` moves the world's clock as V14 does: the time first, then the updateWorldTime hook.
 */
async function cast(t, {fight=null, ...options}={}) {
  const fixture = lastingAreaFixture(t, options);
  const {scene, game, player, areas, intent} = fixture;
  game.combat = fight;
  game.combats = fight ? [fight] : [];
  game.time = {worldTime: 1000};
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(scene.regions.length, 1);
  const pass = seconds => areas.onWorldTime(seconds, game.time.worldTime += seconds);
  return {...fixture, region: scene.regions[0], flag: () => scene.regions[0].flags.wildpath.area, standing: () => scene.regions.length, pass,
    turn: (combat, token, turn=combat.turn) => { combat.turn = turn; return areas.onTurn("turn.started", {combatant: {token, combat}}); }};
}
/** A started combat between the fixture's two creatures, the caster (`source`) or its target alone when `tokens` says so. */
const fightOf = (tokens=["source-token", "target-token"], id="fight") => {
  const turns = tokens.map(tokenId => ({id: `c-${tokenId}`, tokenId, sceneId: "scene-models"}));
  return {id, round: 1, turn: 0, started: true, turns, combatants: turns, get combatant() { return turns[this.turn]; }};
};

test("an area cast outside a fight ends once its rounds have passed as world time, 6 seconds each; one with no duration stays", async t => {
  const wall = await cast(t);
  await wall.pass(59);
  assert.equal(wall.standing(), 1);
  await wall.pass(1);
  assert.equal(wall.standing(), 0);
  const lasting = await cast(t, {persistence: {duration: null}});
  await lasting.pass(8 * 3600);
  assert.deepEqual([lasting.standing(), "lasted" in lasting.flag()], [1, false]);
});

test("only the active GM ends it, once; on a Scene no one views too", async t => {
  const fixture = await cast(t);
  const {game, region, scene} = fixture;
  let deleted = 0;
  const remove = region.delete;
  region.delete = async function() { deleted++; await remove.call(this); };
  // The canvas shows another Scene; this one is found through the world's Scenes.
  game.scenes.viewed = {id: "elsewhere", regions: []};
  const gm = game.user;
  game.user = game.users.get("player-a");
  await fixture.pass(3600);
  assert.deepEqual([deleted, scene.regions.length], [0, 1], "not a player's client");
  game.user = gm;
  void fixture.pass(3600);
  await fixture.pass(3600);
  assert.deepEqual([deleted, scene.regions.length], [1, 0]);
});

test("an area cast before a fight is counted by it from its first turn, what it had lasted kept, and by world time after it", async t => {
  const {turn, pass, standing, flag, game, areas, sourceToken, targetToken} = await cast(t);
  await pass(33);
  const fight = fightOf();
  game.combats = [fight];
  await turn(fight, sourceToken, 0);
  assert.deepEqual([flag().createdAt.combatId, flag().createdAt.round, flag().lasted], ["fight", 1, {at: 1033, seconds: 33}]);
  // 27 seconds left: 5 rounds.
  fight.round = 3;
  await turn(fight, targetToken, 1);
  assert.equal(standing(), 1);
  game.combats = [];
  await areas.onCombatEnded(fight);
  assert.deepEqual([flag().createdAt, flag().lasted], [null, {at: 1033, seconds: 45}]);
  await pass(14);
  assert.equal(standing(), 1);
  await pass(1);
  assert.equal(standing(), 0);
});

test("in a fight its rounds end it at the turn it was counted from, and time the GM moves on then counts as well", async t => {
  const fight = fightOf();
  const {turn, pass, standing, sourceToken, targetToken} = await cast(t, {fight});
  fight.round = 5;
  await turn(fight, sourceToken, 0);
  await pass(30);
  assert.equal(standing(), 1, "4 rounds and 5 of world time");
  await turn(fight, targetToken, 1);
  assert.equal(standing(), 1);
  fight.round = 6;
  await turn(fight, sourceToken, 0);
  assert.equal(standing(), 0);
  const other = await cast(t, {fight: fightOf()});
  await other.pass(8 * 3600);
  assert.equal(other.standing(), 0, "a Long Rest with the fight never ended");
});

test("where a round moves world time (CONFIG.time.roundTime), an area's rounds are not counted twice", async t => {
  const {CONFIG} = globalThis;
  globalThis.CONFIG = {...(CONFIG ?? {}), time: {roundTime: 6, turnTime: 0}};
  t.after(() => { globalThis.CONFIG = CONFIG; });
  const fight = fightOf();
  const {turn, pass, standing, flag, game, areas, sourceToken} = await cast(t, {fight});
  for ( fight.round = 2; fight.round <= 8; fight.round++ ) {
    await pass(6);
    await turn(fight, sourceToken, 0);
  }
  assert.equal(standing(), 1, "7 rounds, 42 seconds");
  fight.round = 8;
  game.combats = [];
  await areas.onCombatEnded(fight);
  assert.deepEqual(flag().lasted, {at: 1042, seconds: 42});
  await pass(12);
  assert.equal(standing(), 1);
  await pass(6);
  assert.equal(standing(), 0);
});

test("a fight elsewhere, and one its caster is not in while it fights another, leave its count alone", async t => {
  const own = fightOf(["source-token"], "own");
  const {turn, flag, game, targetToken} = await cast(t);
  const other = fightOf(["target-token"], "other");
  game.combats = [own, other];
  await turn(other, targetToken, 0);
  assert.equal(flag().createdAt, null, "its caster's own fight will count it");
  game.combats = [other];
  await turn(other, targetToken, 0);
  assert.equal(flag().createdAt.combatId, "other", "its caster in none: the fight around it does");
});

test("an area the tracker's fight counts, one elsewhere or never ended, goes over to its caster's own with what it had lasted", async t => {
  const elsewhere = fightOf(["someone"], "elsewhere");
  const {turn, standing, flag, game, sourceToken, targetToken} = await cast(t, {fight: elsewhere});
  assert.equal(flag().createdAt.combatId, "elsewhere");
  elsewhere.round = 4;
  const bystanders = fightOf(["target-token"], "bystanders");
  game.combats = [elsewhere, bystanders];
  await turn(bystanders, targetToken, 0);
  assert.equal(flag().createdAt.combatId, "elsewhere", "a fight its caster is not in takes nothing over");
  const own = fightOf(undefined, "own");
  game.combats = [elsewhere, own];
  await turn(own, sourceToken, 0);
  assert.deepEqual([flag().createdAt.combatId, flag().lasted.seconds], ["own", 18]);
  own.round = 7;
  await turn(own, sourceToken, 0);
  assert.equal(standing(), 1);
  own.round = 8;
  await turn(own, sourceToken, 0);
  assert.equal(standing(), 0);
});

test("time set back never ends an area early nor keeps it for good", async t => {
  const {pass, standing, flag} = await cast(t);
  await pass(30);
  await pass(-20);
  await pass(20);
  assert.equal(standing(), 1, "the same 30 seconds");
  await pass(-900);
  assert.deepEqual(flag().lasted, {at: 130, seconds: 0}, "set back to before its cast: counted from there");
  await pass(59);
  assert.equal(standing(), 1);
  await pass(1);
  assert.equal(standing(), 0);
});

test("an area made before its start was stored is counted from the first world time that passes, whatever fight it names", async t => {
  const old = async () => {
    const fixture = await cast(t);
    delete fixture.flag().lasted;
    fixture.flag().createdAt = {combatId: "long gone", round: 1, turn: 0};
    return fixture;
  };
  const wall = await old();
  await wall.pass(-50);
  await wall.pass(12);
  assert.deepEqual([wall.standing(), wall.flag().lasted], [1, {at: 950, seconds: 0}]);
  await wall.pass(48);
  assert.equal(wall.standing(), 0);
  const rested = await old();
  await rested.pass(8 * 3600);
  assert.equal(rested.standing(), 0, "gone after a Long Rest");
});

test("an area to its user's next turn, or a fuse of rounds, ends by world time outside a fight; a longer fuse is not cut at 24 ticks", async t => {
  const next = await cast(t, {persistence: {duration: {unit: "turnEnd"}}});
  await next.pass(5);
  assert.equal(next.standing(), 1);
  await next.pass(1);
  assert.equal(next.standing(), 0);
  const smoke = await cast(t, {persistence: {duration: null, clock: {every: {value: 1, units: "minutes"}, ends: 60}}});
  await smoke.pass(8 * 3600);
  assert.equal(smoke.standing(), 0);
});

test("what an opened section leaves lasts as its wall does, and one area that fails takes no other along", async t => {
  const {pass, scene, region, standing} = await cast(t);
  const child = {...region, id: "child", flags: structuredClone(region.flags)};
  child.flags.wildpath.area.parentRegionId = region.id;
  const broken = {...region, id: "broken", flags: structuredClone(region.flags), async delete() { throw new Error("already gone"); }};
  scene.regions.unshift(broken, child);
  await pass(60);
  assert.deepEqual([standing(), scene.regions.map(({id}) => id)], [2, ["broken", "child"]]);
});
