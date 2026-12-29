import test from "node:test";
import assert from "node:assert/strict";
import {createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {executeActionMutationTransaction} from "../module/resolvers/action-resolver.mjs";
import {createActorHealingMutationPlan} from "../module/resolvers/durability-resolver.mjs";
import {actionCompletedEvent, reportHealed} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {regainedOf} from "../module/helpers/damage-facts.mjs";

/* `healing.received`: Hit Points a creature regained, told once per creature; and an Action's own healing on `action.completed`. */

// "What heals you past your maximum becomes Temporary Hit Points."
const overflow = {type: "Trigger", id: "overflow", data: {event: "healing.received", predicate: {atLeast: {path: "event.data.overheal", value: 1}},
  action: {schemaVersion: 1, id: "action:overflow", label: "Overflow", costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"},
    healing: [{id: "extra", expression: {type: "context", path: "event.data.overheal"}, healingType: "temporary"}]}}};

function setting(ids, listening=ids) {
  const scene = {id: "s", tokens: new Map()};
  for ( const id of ids ) {
    const items = listening.includes(id) ? [{id: "cup", type: "feature", name: "Cup", system: {active: true, ruleElements: [overflow]}}] : [];
    const actor = {id, uuid: `Actor.${id}`, items, effects: [], statuses: new Set(), system: {resources: {health: {value: 5, max: 9}}}, getActiveTokens: () => []};
    scene.tokens.set(`token-${id}`, {id: `token-${id}`, uuid: `Scene.s.Token.token-${id}`, actor, parent: scene});
  }
  return scene;
}

const target = id => ({actorId: id, tokenId: `token-${id}`});
const health = (value, extra={}) => ({resources: {health: {value, max: 9, temp: 0, ...extra}}});
const die = {rollRequestId: "roll-1", rollResult: {formula: "2d8", total: 9, dice: [{faces: 8, results: [{result: 1, active: true}, {result: 8, active: true}]}]}};
/** A committed plan of `amount` Hit Points (and `temporary`) for a creature at `from`, the Action's own unless `own` is false. */
const heals = (id, from, amount, {temporary=0, own=true, system=health(from)}={}) => ({type: "durabilityHealing", target: target(id), plan: createActorHealingMutationPlan(system, {
  target: target(id), healingResult: {total: amount + temporary, byHealingType: {healing: amount, temporary}, components: [{id: "warmth", amount, healingType: "healing", metadata: die}]},
  metadata: own ? {healingTags: ["spell", "magical"]} : {}})});
const stateOf = (mutationPlans, source="caster") => ({id: "r:1", actionDefinition: {id: "action:mend", tags: ["spell"]}, mutationPlans,
  targets: [], source: {...target(source), tokenRef: `Scene.s.Token.token-${source}`}});

async function report(scene, state, {resolutionId="r:1", user="gm"}={}) {
  const seen = [], ran = [];
  const dispatcher = createFoundryAutomationDispatcher({game: {user: {id: user}, users: {activeGM: {id: "gm"}, values: () => []}}, logger: {warn() {}},
    resolveAction: async ({intent, action}) => ({ok: true, intent, action}), coordinator: {resolveAuthorityAction: async ({resolutionId: id, resolved, onComplete}) => {
      ran.push({id, on: resolved.intent.targetRefs[0].actorRef, gives: (resolved.action.system?.definition ?? resolved.action).healing[0].expression.value});
      onComplete({state: {status: "completed"}});
      return {ok: true};
    }}});
  await reportHealed({resolutionId, state, initiatorUserId: "ana"}, {automation: {dispatch: (type, event) => { seen.push({type, ...event}); return dispatcher.dispatch(type, event); }},
    fromUuid: async uuid => [...scene.tokens.values()].find(token => token.uuid === uuid) ?? null});
  return {seen, ran};
}

test("each creature an Action healed is told once what it regained, by whom, and what was over its maximum", async () => {
  const scene = setting(["caster", "a", "b", "c", "deaf"], ["caster", "a", "b", "c"]);
  const state = stateOf([heals("a", 5, 7), heals("b", 9, 7), heals("c", 2, 0, {temporary: 6}), heals("deaf", 1, 3), heals("caster", 1, 2), heals("caster", 3, 1, {own: false})]);
  const {seen, ran} = await report(scene, state);
  assert.deepEqual(seen.map(event => event.actor.id), ["a", "caster"], "not one at its maximum, nor for Temporary Hit Points, nor one without such a Trigger");
  assert.deepEqual([seen[0].type, seen[0].data, seen[0].targets, seen[0].tags, seen[0].initiatorUserId], ["healing.received",
    {amount: 4, overheal: 3, self: false, healer: target("caster"), actionDefinitionId: "action:mend", resolutionId: "r:1"}, [target("caster")],
    ["spell", "id:action:mend", "heals", "cast", "magical"].filter(tag => seen[0].tags.includes(tag)), null]);
  assert.ok(["spell", "magical"].every(tag => seen[0].tags.includes(tag)));
  assert.deepEqual([seen[1].data.amount, seen[1].data.self, seen[1].initiatorUserId], [3, true, "ana"], "all it regained, a reward's too");
  assert.deepEqual(ran.map(({on, gives}) => [on, gives]), [["Actor.a", 3]], "the 3 over become its Temporary Hit Points");

  assert.deepEqual((await report(scene, state, {user: "ana"})).ran, [], "on the active GM alone");
  assert.deepEqual((await report(scene, state, {resolutionId: ran[0].id})).seen, [], "healing such a Trigger gives tells nothing, so it never loops");
});

test("an Action tells what its own healing came to, and nothing when it healed nobody", () => {
  const {healing} = actionCompletedEvent({state: stateOf([heals("a", 5, 9), heals("b", 9, 9), heals("caster", 1, 2, {own: false})])}).data;
  assert.deepEqual([healing.total, healing.amount, healing.overheal], [18, 4, 14]);
  assert.deepEqual(healing.targets, [{...target("a"), amount: 4, overheal: 5}, {...target("b"), amount: 0, overheal: 9}]);
  assert.deepEqual([healing.dice.count, healing.dice.total, healing.dice.maximum, healing.dice.parts.warmth.highest], [2, 9, 1, 8], "a shared roll once");
  for ( const plans of [[], [heals("a", 5, 0, {temporary: 4})], [heals("a", 5, 2, {own: false})]] )
    assert.equal("healing" in actionCompletedEvent({state: stateOf(plans)}).data, false);
});

test("what a 2014 form regained is its Temporary Hit Points, and Hit Points a higher maximum brings are none", () => {
  const form = {...health(5, {temp: 6}), formHealth: 10};
  assert.deepEqual(regainedOf(heals("a", 5, 7, {system: form}).plan), {amount: 4, overheal: 3});
  const raised = heals("a", 5, 3).plan;
  assert.deepEqual(regainedOf({...raised, metadata: {...raised.metadata, notHealing: true}}), {amount: 0, overheal: 0});
});

test("what landed counts, where the creature's own rules changed the healing", async () => {
  const run = async changed => {
    const actor = {id: "a", uuid: "Actor.a", type: "npc", system: {...health(2), pools: []}, async update(updates) {
      actor.system.resources.health.value = changed(updates["system.resources.health.value"]);
      return true;
    }};
    const committed = await executeActionMutationTransaction({result: {mutationPlans: [{...heals("a", 2, 3), targetRef: "Actor.a"}], context: {}}, actor,
      targetActors: {"Actor.a": actor, "token:token-a": actor}, authority: true, snapshotActor: entry => structuredClone(entry.system)});
    assert.equal(committed.ok, true, JSON.stringify(committed));
    return regainedOf(committed.mutationPlans[0].plan);
  };
  assert.deepEqual(await run(value => value), {amount: 3, overheal: 0});
  assert.deepEqual(await run(() => 2), {amount: 0, overheal: 0}, "it can't regain Hit Points");
  assert.deepEqual(await run(value => value + 2), {amount: 5, overheal: 0}, "2 more to healing it receives");
});

test("healing a creature without such a Trigger is still told where one near it answers", async () => {
  const scene = setting(["caster", "a", "near"], []);
  scene.tokens[Symbol.iterator] = scene.tokens.values; // Foundry's Collection iterates its values.
  Object.assign(scene, {grid: {type: 1, size: 100, distance: 5}});
  const state = stateOf([heals("a", 5, 7)]);
  assert.deepEqual((await report(scene, state)).seen, [], "nobody answers, so no event");
  scene.tokens.get("token-near").actor.items.push({id: "bell", type: "feature", name: "Bell", system: {active: true,
    ruleElements: [{type: "Trigger", id: "bell", data: {event: "healing.received", around: {on: "others", radius: 30}, action: overflow.data.action}}]}});
  assert.deepEqual((await report(scene, state)).seen.map(event => [event.actor.id, event.data.amount]), [["a", 4]]);
});
