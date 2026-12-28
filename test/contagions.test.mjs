import {test} from "node:test";
import assert from "node:assert/strict";
import {CONTAGIONS, fightContagion} from "../module/helpers/contagions.mjs";
import {createFoundryContagions} from "../module/adapters/foundry-v14-contagions.mjs";

test("fighting a contagion: Cackle Fever ends after three successes; Sewer Plague moves Exhaustion and ends at none", () => {
  let state = {successes: 0};
  for ( const success of [true, false, true] ) state = fightContagion("cackle-fever", state, success).state;
  assert.deepEqual(fightContagion("cackle-fever", state, true), {exhaustion: 0, state: {successes: 3}, ended: true});
  assert.deepEqual(fightContagion("sewer-plague", {}, false, {exhaustionLevel: 1}), {exhaustion: 1, state: {}, ended: false});
  assert.deepEqual(fightContagion("sewer-plague", {}, true, {exhaustionLevel: 2}), {exhaustion: -1, state: {}, ended: false});
  assert.equal(fightContagion("sewer-plague", {}, true, {exhaustionLevel: 1}).ended, true, "at no Exhaustion it ends");
  assert.equal(fightContagion("sight-rot", {}, true).ended, false, "magic ends it, not a save");
  assert.deepEqual([CONTAGIONS["sight-rot"].incubation, CONTAGIONS["sight-rot"].onset], [null, {condition: "blinded"}]);
});

test("Sight Rot: magic ending its Blinded ends it; a Blinded whose own time ran out does not, and its creature stays Blinded", async () => {
  const contagions = createFoundryContagions({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}});
  const make = (others=[]) => {
    const actor = {effects: [...others], toggled: [], async toggleCondition(type) { this.toggled.push(type); }};
    const rot = {id: "rot", parent: actor, deleted: false, flags: {wildpath: {contagion: {id: "sight-rot", started: true}}},
      async delete() { this.deleted = true; }};
    actor.effects.push(rot);
    const blinded = remaining => ({id: "blind", parent: actor, system: {type: "blinded"}, duration: {remaining}});
    return {actor, rot, blinded};
  };
  for ( const remaining of [5, Infinity, undefined] ) {
    const {rot, blinded} = make();
    await contagions.onEffectDeleted(blinded(remaining));
    assert.equal(rot.deleted, true, `cured with ${remaining} left (Lesser Restoration)`);
  }
  const expired = make();
  await contagions.onEffectDeleted(expired.blinded(0));
  assert.deepEqual([expired.rot.deleted, expired.actor.toggled], [false, ["blinded"]], "a spell's Blinded ran out: still Sight Rot, Blinded again");
  const moved = make();
  await contagions.onEffectDeleted(moved.blinded(5), {wildpath: {ended: false}});
  assert.deepEqual([moved.rot.deleted, moved.actor.toggled], [false, ["blinded"]],
    "a Blinded moved to a possessed body (no ending) is no cure: Blinded again");
  const stillBlind = make([{id: "other", system: {type: "blinded"}}]);
  await contagions.onEffectDeleted(stillBlind.blinded(0));
  assert.deepEqual([stillBlind.rot.deleted, stillBlind.actor.toggled], [false, []], "another Blinded remains: none added");
});

test("after a Long Rest a creature saves against each contagion that has started, and only a met DC helps", async () => {
  const contagions = createFoundryContagions({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}});
  const rest = async (id, total, state={started: true, successes: 0}) => {
    const actor = {effects: [{system: {type: "exhaustion", level: 2}}], levels: 0, asked: [],
      async toggleCondition(type, {levels}) { assert.equal(type, "exhaustion"); this.levels += levels; },
      async rollTest(options) { this.asked.push(options); return {total}; }};
    const effect = {parent: actor, flags: {wildpath: {contagion: {id, ...state}}}, async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; }};
    actor.effects.push(effect);
    await contagions.afterLongRest(actor);
    return {asked: actor.asked, levels: actor.levels, successes: effect.flags.wildpath.contagion.successes};
  };
  const {ability, dc} = CONTAGIONS["cackle-fever"].fight;
  const met = await rest("cackle-fever", dc);
  assert.deepEqual([met.asked, met.successes], [[{save: ability, judged: true}], 1]);
  assert.equal((await rest("cackle-fever", dc - 1)).successes, 0);
  const plague = CONTAGIONS["sewer-plague"].fight.dc;
  assert.deepEqual([(await rest("sewer-plague", plague)).levels, (await rest("sewer-plague", plague - 1)).levels], [-1, 1]);
  assert.deepEqual((await rest("cackle-fever", dc, {started: false, successes: 0})).asked, [], "still incubating");
});

test("world time starts a contagion on a creature V14 has not built yet, and builds none without an effect", async () => {
  const actor = {effects: [], toggled: [], async toggleCondition(type) { this.toggled.push(type); }};
  const fever = {id: "fever", parent: actor, flags: {wildpath: {contagion: {id: "cackle-fever", onsetAt: 50}}}, async setFlag() {}};
  actor.effects.push(fever);
  const plain = {isLazyDelta: true, _source: {delta: null}, baseActor: {effects: []}, get actor() { throw new Error("built"); }};
  const ill = {isLazyDelta: true, _source: {delta: {effects: [{}]}}, baseActor: {effects: []}, actor};
  await createFoundryContagions({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, time: {worldTime: 100}, actors: [],
    scenes: [{tokens: [plain, ill]}]}}).onWorldTime();
  assert.deepEqual(actor.toggled, ["exhaustion"]);
});
