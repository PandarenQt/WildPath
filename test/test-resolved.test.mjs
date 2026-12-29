import test from "node:test";
import assert from "node:assert/strict";
import {createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {reportTests, resolvedTests} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {rollResultToResolverRoll} from "../module/helpers/rolls.mjs";

/* `test.resolved`: a creature's d20 tests of a completed Action, as they ended. */

const rule = predicate => ({type: "Trigger", id: "echo", data: {event: "test.resolved", predicate, action: {schemaVersion: 1, id: "action:echo", label: "Echo",
  costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"}, healing: [{id: "healing-1", expression: {type: "constant", value: 1}, healingType: "temporary"}]}}});
const is = (name, value) => ({equals: {path: `event.data.${name}`, value}});

/** A scene of creatures by id, each with the Trigger its predicate names (none: it listens for nothing). */
function setting(listeners) {
  const scene = {id: "s", tokens: new Map()};
  for ( const [id, predicate] of Object.entries(listeners) ) {
    const items = predicate ? [{id: "bell", type: "feature", name: "Bell", system: {active: true, ruleElements: [rule(predicate)]}}] : [];
    const actor = {id, uuid: `Actor.${id}`, items, effects: [], statuses: new Set(), system: {resources: {health: {value: 5, max: 9}}}, getActiveTokens: () => []};
    scene.tokens.set(`token-${id}`, {id: `token-${id}`, uuid: `Scene.s.Token.token-${id}`, actor, parent: scene});
  }
  return scene;
}

async function run(scene, state, {user="gm", used=new Set(), source="caster", resolutionId="r:1"}={}) {
  const runs = [];
  const seen = [];
  const dispatcher = createFoundryAutomationDispatcher({game: {user: {id: user}, users: {activeGM: {id: "gm"}, values: () => []}}, logger: {warn() {}},
    resolveAction: async ({intent, action}) => ({ok: true, intent, action}), coordinator: {resolveAuthorityAction: async ({resolutionId: id, resolved, onComplete}) => {
      if ( used.has(id) ) return {ok: true, duplicate: true};
      used.add(id);
      runs.push(resolved.intent.targetRefs[0].actorRef);
      onComplete({state: {status: "completed"}});
      return {ok: true};
    }}});
  const automation = {dispatch: (type, event) => { seen.push(event); return dispatcher.dispatch(type, event); }};
  const token = scene.tokens.get(`token-${source}`);
  await reportTests({resolutionId, options: {actor: token.actor}, initiatorUserId: "player", state: {actionDefinition: {id: "action:gust", tags: ["spell"]},
    source: {actorId: source, tokenId: token.id, tokenRef: token.uuid}, ...state}}, {automation, fromUuid: async uuid => [...scene.tokens.values()].find(entry => entry.uuid === uuid) ?? null});
  return {runs, seen};
}

const saver = (id, success, die, extra={}) => ({ok: true, success, margin: success ? 2 : -3, total: 10, roll: {total: 10, die},
  target: {actorId: id, tokenId: `token-${id}`}, ...extra});
// What the save and attack resolvers give for a creature left out of the Action: no failure of its own.
const skipped = id => ({...saver(id, false, 3), code: "TARGET_SKIPPED", outcome: null, hit: false, margin: null});
const saves = results => ({input: {save: {ability: "might", abilityByTarget: {"token-c": "cunning"}}}, results: {saveResolution: {results}}});

test("each saver's own Trigger answers its own save, once, on the active GM only", async () => {
  const scene = setting({caster: null, a: is("success", false), b: is("success", false), c: {all: [is("ability", "cunning"), is("natural", 1)]}, d: null});
  const state = saves([saver("a", false, 7), saver("b", true, 12), saver("c", false, 1), saver("d", false, 1), skipped("a")]);
  const used = new Set();
  const {runs, seen} = await run(scene, state, {used});
  assert.deepEqual(runs.sort(), ["Actor.a", "Actor.c"]);
  assert.equal(seen.length, 3, "a creature without such a Trigger raises nothing");
  assert.deepEqual(seen[0].data, {test: "save", ability: "might", skill: null, success: false, natural: 7, total: 10, margin: -3});
  assert.deepEqual([seen[0].targets, seen[0].tags, seen[0].initiatorUserId], [[{actorId: "caster", tokenId: "token-caster"}], ["spell", "id:action:gust", "cast"], null]);
  assert.deepEqual((await run(scene, state, {used})).runs, [], "reported again, it runs nothing twice");
  assert.deepEqual((await run(scene, state, {user: "player"})).runs, []);
});

test("its own check and attack rolls: one per roll, whatever it hits", async () => {
  const scene = setting({caster: is("natural", 1), a: is("test", "check")});
  const check = {ok: true, success: false, margin: -9, total: 4, roll: {total: 4, die: 1}};
  const {runs, seen} = await run(scene, {input: {check: {ability: "cunning", skill: "stealth"}}, targets: [{actorId: "a", tokenId: "token-a"}], results: {checkResolution: check}});
  assert.deepEqual(runs, ["Actor.caster"], "never the creature it acts on");
  const skillOnly = resolvedTests({input: {check: {skill: "stealth"}}, results: {checkResolution: check}});
  assert.equal(skillOnly[0].data.ability, "agility", "a skill check that names no ability uses its skill's");
  assert.deepEqual([seen[0].data.skill, seen[0].data.ability, seen[0].initiatorUserId], ["stealth", "cunning", "player"]);
  const swing = (id, hit, die, rollRequestId) => ({ok: true, hit, margin: hit ? 1 : -1, roll: {total: 15, die, metadata: {rollRequestId}}, target: {tokenId: `token-${id}`}});
  const tests = resolvedTests({input: {attack: {statistic: {ability: "might"}}}, results: {attackResolution: {results: [skipped("c"), swing("a", false, 9, "one"), swing("b", true, 9, "one"), swing("a", false, 1, "two")]}}});
  assert.equal(tests[0].data.ability, "might");
  assert.deepEqual(tests.map(({targets, data}) => [targets.length, data.success, data.natural, data.margin]), [[2, true, 9, null], [1, false, 1, -1]]);
});

test("a save to keep Concentration is told as one, and a save with no d20 has no natural die", () => {
  const [kept, failed] = resolvedTests({input: {save: {ability: "might"}, concentration: {rolled: {c1: {total: 14, natural: 12}}}}, results: {
    saveResolution: {results: [saver("a", false, null)]},
    concentrationResolution: {checks: {decisions: [{success: true, total: 14, margin: 4, checkRequest: {id: "c1", dc: 10, ability: "fortitude", target: {tokenId: "token-a"}}}]}}}}).reverse();
  assert.deepEqual(kept.data, {test: "save", ability: "fortitude", skill: null, success: true, natural: 12, total: 14, margin: 4, concentration: true});
  assert.equal(failed.data.natural, null);
});

test("a test of an Action such a Trigger ran, or of one that Action used, raises nothing, so two never answer each other for ever", async () => {
  const scene = setting({caster: null, a: is("success", false)});
  const state = saves([saver("a", false, 1)]);
  const used = new Set();
  await run(scene, state, {used});
  const [ran] = used;
  for ( const resolutionId of [ran, `${ran}:use:0:action:echo`] ) assert.equal((await run(scene, state, {resolutionId})).seen.length, 0, resolutionId);
  assert.equal((await run(scene, state, {resolutionId: "automation:a:bell:test:4"})).seen.length, 1, "another Trigger's Action does");
});

test("a death save raises nothing: what it means is written only after its Action", () => {
  assert.deepEqual(resolvedTests({input: {save: {ability: "death"}}, results: {saveResolution: {results: [saver("a", false, 1)]}}}), []);
});

test("a test rolled with two d20s tells the one it left out and whether they match", () => {
  const roll = (faces, {rollMode="advantage", set=null}={}) => {
    const kept = Math[(rollMode === "disadvantage") ? "min" : "max"](...faces);
    const rolled = rollResultToResolverRoll({natural: kept, total: kept, rollMode, dice: [{faces: 20, number: faces.length,
      results: faces.map((result, index) => ({result, active: index === faces.indexOf(kept), discarded: index !== faces.indexOf(kept)}))}]});
    return set ? {...rolled, die: set, natural: set} : rolled;
  };
  const told = (...given) => {
    const [{data}] = resolvedTests({input: {check: {skill: "stealth"}}, results: {checkResolution: {ok: true, success: true, total: 12, margin: 2, roll: roll(...given)}}});
    return [data.natural, data.dropped, data.doubles];
  };
  assert.deepEqual([told([12, 4]), told([4, 12], {rollMode: "disadvantage"}), told([7, 7]), told([12], {rollMode: "normal"}), told([12, 4], {set: 18})],
    [[12, 4, false], [4, 12, false], [7, 7, true], [12, undefined, undefined], [18, undefined, undefined]]);
});
