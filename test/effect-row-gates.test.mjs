import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {executeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {createTestDocumentPersistenceAdapter} from "../module/adapters/test-persistence-adapter.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// Leftover effect-row-gates: an effect row committed only while its Action's damage drops its creature to 0
// (`whenDropped`, a Phase Spider's Bite), and an effect row's predicate judged on its creature before the Action
// (a Death Dog's Bite: Poisoned on a first failure, its drain on a later one).
const source = {id: "actor-source", uuid: "Actor.actor-source", name: "Spider", type: "npc",
  system: {resources: {action: {value: 1, max: 1}}, pools: []}, effects: []};
const creature = ({health=10, statuses=[]}={}) => ({id: "actor-orc", uuid: "Actor.actor-orc", name: "Orc", type: "npc",
  system: {resources: {health: {value: health, max: 30}}, pools: []}, effects: [], statuses: new Set(statuses)});
const run = async (definition, actor, options={}) => {
  const result = await executeStagedActionResolution({id: `resolution:${definition.id}-${actor.system.resources.health.value}`,
    actor: structuredClone(source), action: {id: definition.id, type: "action", name: definition.label, system: {definition}},
    source: {actorId: "actor-source"}, targets: [{id: "orc", actorId: "actor-orc", disposition: "enemy"}], durability: true,
    targetActors: {"actor:actor-orc": actor}, authority: true, persistencePort: createTestDocumentPersistenceAdapter(), ...options});
  assert.equal(result.ok, true, JSON.stringify(result.state?.errors ?? result));
  return {result, conditions: actor.effects.map(effect => effect.system.type).sort(),
    card: result.state.results.effectResolution.mutationPlans.map(plan => plan.conditionId).sort()};
};

const bite = amount => ({schemaVersion: 1, id: "action:bite", label: "Bite", costs: {allOf: []}, stableAtZero: true,
  targeting: {type: "single", required: true, count: 1},
  damage: [{id: "base", expression: {type: "constant", value: amount}, damageType: "piercing"}],
  effects: [{id: "effect-1", type: "condition", conditionId: "poisoned", whenDropped: true},
    {id: "effect-2", type: "condition", conditionId: "paralyzed", whenDropped: true}]});

test("whenDropped: a hit leaving its creature above 0 gives nothing, a drop to 0 gives both, a kept-up creature nothing", async () => {
  assert.deepEqual(validateActionDefinition(bite(4)).errors, []);
  const standing = creature();
  const hit = await run(bite(4), standing);
  assert.deepEqual([standing.system.resources.health.value, hit.conditions, hit.card], [6, [], []], "still standing: neither");

  const downed = creature();
  const dropped = await run(bite(12), downed);
  assert.deepEqual([downed.system.resources.health.value, dropped.conditions, dropped.card], [0, ["paralyzed", "poisoned"],
    ["paralyzed", "poisoned"]], "dropped to 0: Poisoned and Paralyzed");

  // A zero-HP rule keeping it up at 1 (Relentless Endurance): no drop, so none, and the card shows none.
  const kept = creature();
  const rescue = {name: "Relentless Endurance", mode: "set", hitPoints: 1};
  const endured = await run(bite(12), kept, {durability: {zeroHpByTarget: {orc: rescue, "actor-orc": rescue}}});
  assert.deepEqual([kept.system.resources.health.value, endured.conditions, endured.card], [1, [], []], "kept up: neither");
});

const DOG = {schemaVersion: 1, id: "action:dog-bite", label: "Bite (save)", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
  save: {ability: "fortitude", dc: {value: 12}},
  effects: [{id: "effect-1", type: "condition", conditionId: "poisoned", saveOutcomePolicy: "failure", predicate: {missingCondition: "poisoned"}},
    {id: "effect-3", type: "effect", name: "Bite (Hit Point maximum)", stack: "separate", saveOutcomePolicy: "failure", restsLeft: 1,
      amount: {formula: "1d10"}, predicate: {hasCondition: "poisoned"}, ruleElements: [{schemaVersion: 1, id: "hit-point-drain", type: "Modifier",
        label: "Bite", data: {domains: ["resources.health.max"], valueExpression: {type: "multiply", terms: [{type: "context", path: "amount"}, -1]}}}]}]};

test("an effect row's predicate on its creature before the Action: a first failure Poisons, a later one drains only", async () => {
  assert.deepEqual(validateActionDefinition(DOG).errors, []);
  // A failed save, then (for the drain) its 1d10, answered by the test roll provider's default total.
  const resolveFailing = async actor => {
    const {planStagedActionResolution, resumeStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
    const {RESOLUTION_REQUEST_TYPES} = await import("../module/helpers/resolution-state.mjs");
    const targetActors = {"actor:actor-orc": actor};
    const action = {id: DOG.id, type: "action", name: DOG.label, system: {definition: DOG}};
    let {state} = planStagedActionResolution({id: `resolution:dog-${actor.statuses.size}`, actor: structuredClone(source), action,
      source: {actorId: "actor-source"}, targets: [{id: "orc", actorId: "actor-orc", disposition: "enemy"}], targetActors});
    while ( state.pendingRequests?.length ) {
      const request = state.pendingRequests[0];
      const save = request.payload.rollRequest.type === "save";
      ({state} = resumeStagedActionResolution({state, services: {targetActors}, response: {resolutionId: state.id, requestId: request.id,
        type: RESOLUTION_REQUEST_TYPES.ROLL, value: {ok: true, total: save ? 3 : 6, natural: save ? 3 : 6, dice: [{faces: save ? 20 : 10,
          results: [save ? 3 : 6]}]}}}));
    }
    return state.mutationPlans.filter(plan => plan.type === "conditionEffect")
      .map(plan => (plan.definition?.custom ? `${plan.definition.name} ${plan.definition.amount?.value}` : plan.conditionId));
  };
  assert.deepEqual(await resolveFailing(creature()), ["poisoned"], "first failure: Poisoned only");
  assert.deepEqual(await resolveFailing(creature({statuses: ["poisoned"]})), ["Bite (Hit Point maximum) 6"],
    "a failure while Poisoned: the drain only, its 1d10 rolled");
});

test("a Death Dog's Bite as converted: a failure while Poisoned gives Poisoned and its 24-hour save anew, beside the drain", async () => {
  const dog = JSON.parse(readFileSync("packs/_source/srd-creatures/death-dog-mmDeathDog000000.json", "utf8"));
  const {range: _range, damage: _damage, ...definition} = dog.items.map(item => item.system.definition).find(entry => entry?.save && entry.effects?.length);
  const bitten = creature();
  bitten.system.abilities = {fortitude: {value: 10}};
  const {planStagedActionResolution, resumeStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const bite = async id => {
    const targetActors = {"actor:actor-orc": bitten};
    const action = {id: definition.id, type: "action", name: definition.label, system: {definition}};
    let {state} = planStagedActionResolution({id, actor: structuredClone(source), action, source: {actorId: "actor-source"},
      targets: [{id: "orc", actorId: "actor-orc", disposition: "enemy"}], targetActors});
    while ( state.pendingRequests?.length ) {
      const [request] = state.pendingRequests;
      ({state} = resumeStagedActionResolution({state, services: {targetActors}, response: {resolutionId: state.id, requestId: request.id,
        type: "roll", value: {ok: true, total: 4, natural: 4}}}));
    }
    const result = await executeStagedActionResolution({state, actor: structuredClone(source), targetActors, authority: true,
      persistencePort: createTestDocumentPersistenceAdapter()});
    assert.equal(result.ok, true, JSON.stringify(result.state?.errors ?? result));
  };
  const names = () => bitten.effects.map(effect => effect.name ?? effect.system.type);
  await bite("resolution:first");
  const [poison, clock] = bitten.effects;
  assert.deepEqual(names(), ["WILDPATH.CONDITIONS.Poisoned", "Bite (every 24 hours)"], "a first failure: Poisoned and its 24-hour save, no drain");
  // 23 hours later it is bitten again.
  bitten.statuses.add("poisoned");
  clock.flags.wildpath.elapsed = {"bite-elapsed-save": 82800};
  await bite("resolution:second");
  assert.deepEqual(names(), ["WILDPATH.CONDITIONS.Poisoned", "Bite (every 24 hours)", "Bite (Hit Point maximum)"], "the drain beside the same Poisoned");
  assert.ok((bitten.effects[0] === poison) && (bitten.effects[1] === clock), "given again in place");
  assert.deepEqual(clock.flags.wildpath.elapsed, {"bite-elapsed-save": 0}, "the next save is 24 hours from this bite");
});

test("an effect row's predicate reads its creature's target context too (tags), and a row on its user refuses whenDropped", async () => {
  const marked = {schemaVersion: 1, id: "action:mark", label: "Mark", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    effects: [{id: "effect-1", type: "condition", conditionId: "frightened", predicate: {tagsAny: ["undead"]}}]};
  const targetsOf = tags => ({targets: [{id: "orc", actorId: "actor-orc", disposition: "enemy", tags}]});
  assert.deepEqual((await run(marked, creature(), targetsOf(["undead"]))).conditions, ["frightened"], "an Undead target: Frightened");
  assert.deepEqual((await run(marked, creature(), targetsOf(["humanoid"]))).conditions, [], "another: nothing");
  const self = extra => ({...marked, effects: [{id: "effect-1", type: "condition", conditionId: "frightened", appliesTo: "source", ...extra}]});
  // A predicate on its user's row is allowed since e64fe8f90 (read on its user), so only whenDropped is refused there.
  assert.deepEqual(validateActionDefinition(self({predicate: {hasCondition: "poisoned"}})).errors, []);
  assert.deepEqual(validateActionDefinition(self({whenDropped: true})).errors.map(entry => entry.path), ["effects.0.whenDropped"]);
  assert.deepEqual(validateActionDefinition(self({})).errors, []);
});
