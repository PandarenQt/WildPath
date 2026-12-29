import {test} from "node:test";
import assert from "node:assert/strict";
import {CONTAGIONS, afflictionErrors, fightContagion} from "../module/helpers/contagions.mjs";
import {normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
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

/* An affliction written on its own effect (`metadata.affliction`). */
const DAY = 86400;
const drain = {schemaVersion: 1, id: "stiff", type: "AbilityScore", data: {ability: "agility", mode: "add",
  value: {type: "multiply", terms: [{type: "constant", value: -1}, {type: "context", path: "affliction.buildUp"}]}}};
const scales = {onset: {buildUp: {number: 1, faces: 4}, ruleElements: [drain]},
  fight: {ability: "fortitude", dc: 11, every: {value: 1, units: "days"}, successes: 2, buildUp: {failure: {number: 1, faces: 4}}}};

/** An effect of `affliction` on a creature whose saves come from `totals`; the GM's hooks run as Foundry would run them. */
function afflicted(affliction, {totals=[], own=[], isGM=true}={}) {
  const game = {user: {id: isGM ? "gm" : "player"}, users: {activeGM: {id: "gm"}}, time: {worldTime: 0}, actors: [], scenes: []};
  const deaths = [], effects = new Map();
  const wired = ["gm", ...(isGM ? [] : ["player"])].map(id => createFoundryContagions({game: Object.assign(Object.create(game), {user: {id}}), roll: async () => 3, die: async who => deaths.push(who)}));
  const [gm] = wired, mine = wired.at(-1);
  const actor = {id: "a", name: "A", statuses: new Set(), rolls: [],
    effects: {get: id => effects.get(id), [Symbol.iterator]: () => effects.values()},
    async toggleCondition(type, {levels=1}={}) {
      const had = [...effects.values()].find(entry => entry.system.type === type);
      if ( type === "exhaustion" && had ) return Object.assign(had, {system: {type, level: had.system.level + levels}});
      const made = {id: `${type}-${effects.size}`, parent: actor, system: {type, level: levels}, flags: {}};
      effects.set(made.id, made);
      actor.statuses.add(type);
      return made;
    },
    async deleteEmbeddedDocuments(_type, ids) { for ( const id of ids ) effects.delete(id); },
    async rollTest(options) { this.rolls.push(options); return {total: totals.shift() ?? 0}; }};
  const effect = {id: "ill", uuid: "Actor.a.ActiveEffect.ill", parent: actor, system: {ruleElements: own},
    flags: {wildpath: {conditionEffect: {metadata: {affliction}, definition: {ruleElements: own}}}},
    async setFlag(_scope, key, value) { this.flags.wildpath[key] = {...this.flags.wildpath[key], ...value}; await gm.onEffectUpdated(this, {flags: {wildpath: {[key]: value}}}); },
    async update(changes) { this.system.ruleElements = changes["system.ruleElements"]; },
    async delete(options) { effects.delete("ill"); await gm.onEffectDeleted(this, options); }};
  effects.set("ill", effect);
  game.actors.push(actor);
  return {game, actor, effect, deaths, gm, mine, effects, state: () => effect.flags.wildpath.contagion, async pass(days) { game.time.worldTime += days * DAY; await gm.onWorldTime(); }};
}

test("an affliction that builds up: each failed daily save adds to it, its rules read it, two successes end it", async () => {
  const {effect, actor, effects, gm, pass, state} = afflicted(scales, {totals: [5, 15, 4, 12]});
  await gm.onEffectCreated(effect);
  const drained = () => evaluateRuleElement(effect.system.ruleElements[0], {}).contributions.abilityScores[0].value;
  assert.deepEqual([state().started, drained()], [true, -3], "at once");
  await pass(1);
  assert.deepEqual([actor.rolls.length, drained()], [1, -6]);
  await pass(0.5);
  assert.equal(actor.rolls.length, 1, "not before the day is over");
  await gm.afterLongRest(actor);
  assert.equal(actor.rolls.length, 1, "it is saved against by the clock, not by a rest");
  await pass(1.5);
  assert.deepEqual([actor.rolls.length, state().successes, drained()], [3, 1, -9], "two days at once are two saves");
  await pass(1);
  assert.equal(effects.has("ill"), false);
});

test("an affliction's stages: failures bring one, a wide miss at once, time the next, its own save the last; the DC climbs", async () => {
  const curse = {incubation: {value: 2, units: "days"}, onset: {condition: "poisoned"}, fight: {ability: "presence", dc: 5, every: {value: 1, units: "days"}, rises: {success: 5}},
    stages: [{failures: 3, failBy: 10, condition: "blinded", fight: null}, {after: {value: 12, units: "hours"}, dies: true}]};
  const {effect, actor, deaths, gm, pass, state} = afflicted(curse, {totals: [5, 9, 9, 4]});
  await gm.onEffectCreated(effect);
  await pass(1);
  assert.deepEqual([state().started, actor.statuses.size], [false, 0], "incubating");
  await pass(1);
  assert.deepEqual([state().started, actor.statuses.has("poisoned"), actor.rolls.length], [true, true, 0]);
  await pass(2);
  assert.deepEqual([state().dcMore, state().failures, state().stage ?? 0], [5, 1, 0], "5 met DC 5, 9 missed DC 10");
  await pass(1);
  assert.equal(state().failures, 2);
  await pass(1);
  assert.deepEqual([state().stage, actor.statuses.has("blinded"), deaths.length], [1, true, 0], "the third failure");
  await pass(1);
  assert.deepEqual([state().stage, actor.rolls.length, deaths.length], [2, 4, 1], "no more saves, then death");
  assert.equal(fightContagion(curse, {}, false, {margin: -10}).advances, true, "one save failed by 10 is all three");
  assert.equal(fightContagion(curse, {}, false, {margin: -9}).advances, undefined);
});

test("what an affliction gave goes with it, magic ending its `endsWith` condition ends it, and an id's own data is the same shape", async () => {
  const rot = {onset: {condition: "blinded"}, endsWith: "blinded", stages: [{after: {value: 1, units: "days"}, condition: "deafened"}]};
  const {effect, actor, effects, gm, pass} = afflicted(rot);
  await gm.onEffectCreated(effect);
  await pass(1);
  assert.deepEqual([...effects.values()].map(entry => entry.system.type ?? "ill"), ["ill", "blinded", "deafened"]);
  const blinded = [...effects.values()].find(entry => entry.system.type === "blinded");
  effects.delete(blinded.id);
  await gm.onEffectDeleted(blinded, {});
  assert.equal(effects.size, 0, "it ended, and took the Deafened it gave");
  assert.equal(actor.statuses.has("deafened"), true, "(the fake keeps its statuses)");
  for ( const {name, ...affliction} of Object.values(CONTAGIONS) ) assert.deepEqual(afflictionErrors(affliction), [], name);
});

test("a player's client rolls its save after a Long Rest; the rules and the death are the GM's", async () => {
  const fever = {onset: {}, fight: {ability: "fortitude", dc: 10}, stages: [{failures: 1, ruleElements: [drain]}, {failures: 1, dies: true}]};
  const {effect, actor, deaths, gm, mine, state} = afflicted(fever, {isGM: false});
  await mine.onEffectCreated(effect);
  assert.equal(state(), undefined, "a player's client starts nothing");
  await gm.onEffectCreated(effect);
  await mine.afterLongRest(actor);
  assert.deepEqual([state().stage, effect.system.ruleElements.length, deaths.length], [1, 1, 0]);
  await mine.afterLongRest(actor);
  assert.equal(deaths.length, 1);
});

test("the validator refuses a wrong affliction, and one whose save nothing fills in", () => {
  const issues = (affliction, more={}) => validateActionDefinition(normalizeActionDefinition({schemaVersion: 1, id: "ill", label: "Ill", targeting: {type: "single", required: true, count: 1},
    effects: [{type: "effect", name: "Ill", ruleElements: [], metadata: {affliction}}], ...more})).errors.map(error => error.path);
  assert.deepEqual(issues(scales), []);
  const at = "effects.0.metadata.affliction";
  for ( const [wrong, path] of [[{fever: 1}, ""], [{incubation: {value: 2, units: "weeks"}}, ".incubation"], [{incubation: {number: 1}}, ".incubation"], [{onset: {condition: "itchy"}}, ".onset.condition"],
    [{onset: {dies: "yes"}}, ".onset.dies"], [{onset: {ruleElements: [{schemaVersion: 1, id: "x", type: "Nonsense", data: {}}]}}, ".onset.ruleElements.0"],
    [{endsWith: "blinded"}, ".endsWith"], [{fight: {ability: "luck", dc: 10}}, ".fight.ability"], [{fight: {ability: "wits", dc: 10, every: {value: 1}}}, ".fight.every"],
    [{fight: {ability: "wits", dc: 10, buildUp: 2}}, ".fight.buildUp"], [{fight: {ability: "wits", dc: 10, rises: {failure: 1.5}}}, ".fight.rises"],
    [{stages: []}, ".stages"], [{stages: [{condition: "prone"}]}, ".stages.0"], [{stages: [{failures: 2}]}, ".stages.0.failures"],
    [{stages: [{buildUp: 2, failBy: 5}]}, ".stages.0.failBy"], [{stages: [{after: {value: 1, units: "days"}, fight: {dc: 10, successes: 1}}]}, ".stages.0.fight.ability"]] ) assert.ok(issues(wrong).includes(`${at}${path}`), `${JSON.stringify(wrong)}: ${issues(wrong)}`);
  assert.deepEqual(issues({}, {effects: [{type: "condition", conditionId: "poisoned", metadata: {affliction: scales}}]}), [at], "a condition's own rules would be written over");
  const bare = {fight: {successes: 3}};
  assert.deepEqual(issues(bare), [`${at}.fight.ability`, `${at}.fight.dc`]);
  assert.deepEqual(issues(bare, {save: {ability: "fortitude", dc: {value: 12}}}), []);
});

test("chat tells the GMs and its creature's owners as symptoms start and when it kills, and nobody else", async t => {
  const previous = globalThis.ChatMessage;
  t.after(() => { globalThis.ChatMessage = previous; });
  const said = [];
  globalThis.ChatMessage = {create: async ({content, whisper}) => said.push([content, whisper])};
  const run = async (affliction, {level=0}={}) => {
    said.length = 0;
    const {effect, actor, gm, pass, game} = afflicted(affliction);
    effect.name = "Stone Lung";
    game.users = Object.assign([{id: "gm", isGM: true}, {id: "ana"}, {id: "ben"}], {activeGM: {id: "gm"}});
    game.i18n = {format: (key, {name, affliction: of}) => `${key.split(".").at(-1)} ${name} ${of}`};
    actor.testUserPermission = ({id}) => id === "ana";
    if ( level ) await actor.toggleCondition("exhaustion", {levels: level});
    await gm.onEffectCreated(effect);
    const early = said.length;
    await pass(3);
    return [early, ...said];
  };
  const whispered = text => [`<p>${text} A Stone Lung</p>`, ["gm", "ana"]];
  assert.deepEqual(await run({incubation: {value: 1, units: "days"}, onset: {condition: "poisoned"}, stages: [{after: {value: 1, units: "days"}, dies: true}]}),
    [0, whispered("Starts"), whispered("Kills")], "nothing while it incubates");
  assert.deepEqual(await run({onset: {exhaustion: 1}}, {level: 5}), [2, whispered("Starts"), whispered("Kills")], "the Exhaustion it gives kills");
  assert.deepEqual(await run({onset: {}, stages: [{after: {value: 9, units: "days"}, dies: true}]}), [0], "no symptoms yet");
});
