import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_REQUEST_TYPES, RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {createPhysicalDiceProvider, executeRollRequest} from "../module/resolvers/roll-provider-resolver.mjs";
import {createPromptViewModel} from "../module/helpers/prompt-view-models.mjs";
import {actionDefinitionToResolverInput, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionEffects} from "../module/resolvers/action-resolver.mjs";
import {commitConditionEffectMutationPlan} from "../module/resolvers/condition-effect-commit-resolver.mjs";
import {modifiersFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {WildPathStatistic} from "../module/helpers/modifiers.mjs";
import {rebaseActorDurabilityMutationPlan} from "../module/resolvers/durability-resolver.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";

// A Hit Point drain: an ordinary Modifier on the maximum, reading the amount stamped as the effect lands.
const drain = (amount, extra={}) => ({id: "effect-1", type: "effect", name: "Drained", stack: "separate", restsLeft: 1, amount,
  ruleElements: [{schemaVersion: 1, id: "hp-drain", type: "Modifier", data: {domains: ["resources.health.max"],
    valueExpression: {type: "multiply", terms: [{type: "context", path: "amount"}, -1]}}}], ...extra});
const action = ({damage=[], save=null, effects}) => ({schemaVersion: 1, id: "action:drain", label: "Drain", costs: {allOf: []},
  targeting: {type: "single", required: true, count: 1}, ...(save ? {save} : {}), damage, effects});
const hit = (value, damageType, extra={}) => ({id: `damage-${damageType}`, expression: {type: "constant", value}, damageType, ...extra});
const target = {id: "foe", actorId: "actor-foe", tokenId: "token-foe", name: "Foe", disposition: "enemy"};
const plan = (definition, health={value: 30, max: 30}) => planStagedActionResolution({id: "resolution:drain",
  actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
  action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "actor-wraith"},
  targets: [target], durability: {targetSystems: {"token-foe": {resources: {health}, pools: []}}}}).state;
const answer = (state, value) => {
  assert.ok(state.pendingRequests[0], "a request is pending");
  return answerRoll(state, value).state;
};
const stamped = state => state.mutationPlans.filter(entry => entry.type === "conditionEffect")
  .map(entry => entry.definition.ruleElements[0].data.valueExpression);
const fail = {natural: 2, total: 2};
const succeed = {natural: 20, total: 25};

test("a drain by the damage taken: the Hit Points it took, Temporary Hit Points included, stamped as a constant", () => {
  const state = plan(action({damage: [hit(18, "necrotic")], effects: [drain({damage: "all"})]}), {value: 30, max: 30, temp: 10});
  assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
  assert.deepEqual(stamped(state), [{type: "multiply", terms: [{type: "constant", value: 18}, -1]}],
    "18 taken, though its Temporary Hit Points absorbed 10 (pending the owner, Q23)");
  const effect = state.mutationPlans.find(entry => entry.type === "conditionEffect");
  assert.deepEqual([effect.definition.amount.value, effect.definition.restsLeft, effect.definition.separate], [18, 1, true]);
});

test("a drain counting one damage type only (Clay Golem's Acid), and none when nothing was taken", () => {
  const golem = plan(action({damage: [hit(12, "bludgeoning"), hit(6, "acid")], effects: [drain({damage: ["acid"]})]}));
  assert.deepEqual(stamped(golem)[0].terms[0], {type: "constant", value: 6});
  const immune = plan(action({damage: [hit(12, "bludgeoning")], effects: [drain({damage: ["acid"]})]}));
  assert.equal(immune.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(immune.errors));
  assert.deepEqual(stamped(immune), [], "no Acid taken: no drain");
});

test("Harm: a drain only on a failed save, capped so the maximum stays at 1; Succubus: on either outcome", () => {
  const harm = action({save: {ability: "fortitude", dc: {value: 15}}, damage: [hit(40, "necrotic", {saveOutcomePolicy: {success: "half", failure: "full"}})],
    effects: [drain({damage: ["necrotic"], cap: {type: "subtract", left: {type: "resource-max", resource: "health"}, right: 1}},
      {saveOutcomePolicy: "failure"})]});
  assert.deepEqual(stamped(answer(plan(harm), fail))[0].terms[0], {type: "constant", value: 29}, "40 taken, at most 30 - 1");
  assert.deepEqual(stamped(answer(plan(harm), succeed)), [], "half damage only on a success");

  const kiss = action({save: {ability: "fortitude", dc: {value: 15}}, damage: [hit(20, "psychic", {saveOutcomePolicy: {success: "half", failure: "full"}})],
    effects: [drain({damage: "all"})]});
  assert.deepEqual(stamped(answer(plan(kiss), succeed))[0].terms[0], {type: "constant", value: 10}, "a success: half the damage, drained");
});

test("a rolled drain (Demilich 4d6) is its user's RollRequest for its creature: physical dice, never rolled twice", async () => {
  const definition = action({save: {ability: "fortitude", dc: {value: 15}}, effects: [drain({formula: "4d6"}, {saveOutcomePolicy: "failure"})]});
  const saved = answer(plan(definition), succeed);
  assert.equal(saved.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "a success: nothing to roll");
  const waiting = answer(plan(definition), fail);
  const request = waiting.pendingRequests[0];
  assert.equal(request.id, `request:${waiting.id}:amount:effect-1:token-foe`);
  assert.deepEqual(createPromptViewModel(request).titleData, {label: "Drained", name: "Foe"}, "the prompt names its creature");
  const rollRequest = request.payload.rollRequest;
  const provided = await executeRollRequest({request: rollRequest, providers: [createPhysicalDiceProvider()], context: {physicalRolls: {
    [rollRequest.id]: {requestId: rollRequest.id, resolutionId: rollRequest.resolutionId, type: rollRequest.type, total: 14}}}});
  const rolled = resumeStagedActionResolution({state: waiting, response: {resolutionId: waiting.id, requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: provided.result}}).state;
  assert.equal(rolled.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(rolled.errors));
  assert.deepEqual(stamped(rolled)[0].terms[0], {type: "constant", value: 14});
  assert.equal(rolled.input.drawn["amount:effect-1:token-foe"], 14);
  const again = resumeStagedActionResolution({state: rolled, response: {resolutionId: rolled.id, requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {...provided.result, total: 3}}}).state;
  assert.deepEqual(stamped(again)[0].terms[0], {type: "constant", value: 14}, "a second answer changes nothing");
});

test("a row's predicate is judged on its creature before the Action (a Death Dog's Subsequent Failures): only one already Poisoned drains", () => {
  const definition = action({save: {ability: "fortitude", dc: {value: 12}}, effects: [
    {id: "effect-1", type: "condition", conditionId: "poisoned", saveOutcomePolicy: "failure"},
    drain({formula: "1d10"}, {id: "effect-2", saveOutcomePolicy: "failure", predicate: {hasCondition: "poisoned"}})]});
  assert.equal(validateActionDefinition(definition).ok, true);
  const services = statuses => ({targetActors: {"token-foe": {system: {}, statuses: new Set(statuses)}}});
  const run = statuses => {
    const state = planStagedActionResolution({id: "resolution:bite", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "actor-dog"},
      targets: [target], durability: {targetSystems: {"token-foe": {resources: {health: {value: 30, max: 30}}, pools: []}}},
      services: services(statuses)}).state;
    const resume = (current, value) => answerRoll(current, value, {services: services(statuses)}).state;
    return {failed: resume(state, fail), resume};
  };
  const given = state => state.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.conditionId);

  // Not Poisoned before: this failure poisons it, and nothing is rolled or drained.
  const first = run([]).failed;
  assert.equal(first.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(first.errors));
  assert.deepEqual(given(first), ["poisoned"], "the Poisoned this very Action gives does not open the gate");

  // Already Poisoned: the drain's dice are rolled for it and it lands beside the refreshed Poisoned.
  const {failed: waiting, resume} = run(["poisoned"]);
  assert.equal(waiting.pendingRequests[0].id, `request:${waiting.id}:amount:effect-2:token-foe`);
  const drained = resume(waiting, {total: 6});
  assert.equal(drained.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(drained.errors));
  assert.equal(given(drained).length, 2);
  assert.equal(drained.mutationPlans.find(entry => entry.definition?.amount)?.definition.amount.value, 6);

  // No creature to judge it on (the plain resolver): it fails, never a guess.
  const effects = actionDefinitionToResolverInput(action({effects: definition.effects.map(({saveOutcomePolicy, ...row}) => row)})).effects;
  const none = resolveActionEffects({effects, targetResolution: {targetContexts: [{target, selected: true}]}, actionContext: {source: {}},
    amountOf: () => 3});
  assert.deepEqual([none.ok, none.code], [false, "EFFECT_PREDICATE_UNREADABLE"]);
  const judged = statuses => resolveActionEffects({effects, targetResolution: {targetContexts: [{target, selected: true}]},
    actionContext: {source: {}}, amountOf: () => 3, stateOf: () => ({conditions: statuses})}).mutationPlans.length;
  assert.deepEqual([judged([]), judged(["poisoned"])], [1, 2]);

  // An item row is gated the same way (its own loop).
  const itemEffects = actionDefinitionToResolverInput(action({effects: [{id: "drops", type: "item", item: "held", outcome: "drop",
    predicate: {hasCondition: "frightened"}}]})).effects;
  const items = (stateOf=undefined) => resolveActionEffects({effects: itemEffects, targetResolution: {targetContexts: [{target, selected: true}]},
    actionContext: {source: {}}, stateOf});
  assert.equal(items().code, "EFFECT_PREDICATE_UNREADABLE");
  assert.deepEqual([items(() => ({conditions: []})).itemOutcomes.length, items(() => ({conditions: ["frightened"]})).itemOutcomes.length], [0, 1]);
});

test("two drains on one creature add up: each copy's rules have ids of their own", async () => {
  const state = plan(action({damage: [hit(7, "necrotic")], effects: [drain({damage: "all"})]}));
  const effectPlan = state.mutationPlans.find(entry => entry.type === "conditionEffect");
  const actor = {effects: [], async createEmbeddedDocuments(_name, documents) {
    const created = documents.map((data, index) => ({id: `effect-${actor.effects.length + index + 1}`, ...structuredClone(data)}));
    actor.effects.push(...created);
    return created;
  }};
  for ( let copy = 0; copy < 2; copy++ ) assert.equal((await commitConditionEffectMutationPlan(actor, structuredClone(effectPlan))).ok, true);
  const total = () => new WildPathStatistic("resources.health.max", actor.effects.flatMap(effect => modifiersFromRuleElements({
    ruleElements: effect.system.ruleElements, domain: "resources.health.max"}).modifiers)).totalModifier;
  assert.equal(total(), -14);
  // Another Action's drain reusing the rule id (every converted drain does) adds up too.
  const other = plan({...action({damage: [hit(10, "necrotic")], effects: [drain({damage: "all"})]}), id: "action:other-drain"})
    .mutationPlans.find(entry => entry.type === "conditionEffect");
  assert.notEqual(other.conditionId, effectPlan.conditionId);
  assert.equal((await commitConditionEffectMutationPlan(actor, other)).ok, true);
  assert.equal(total(), -24);
  // A middle copy removed by hand: the next drain takes the free id instead of one still in use.
  actor.effects.splice(1, 1);
  assert.equal((await commitConditionEffectMutationPlan(actor, structuredClone(effectPlan))).ok, true);
  assert.equal(total(), -24);
  assert.deepEqual(actor.effects.map(effect => effect.system.ruleElements[0].id), ["hp-drain", "hp-drain:3", "hp-drain:2"]);
});

test("the amount part is not the Hit Point maximum's only: an AbilityScore drain, and rules with no amount fail", () => {
  const sap = {id: "effect-1", type: "effect", name: "Sapped", stack: "separate", amount: {formula: "1d4"},
    ruleElements: [{schemaVersion: 1, id: "sap", type: "AbilityScore", data: {ability: "might", mode: "add",
      value: {type: "multiply", terms: [{type: "context", path: "amount"}, -1]}}}]};
  const definition = action({effects: [sap]});
  assert.equal(validateActionDefinition(definition).ok, true);
  const effects = actionDefinitionToResolverInput(definition).effects;
  const targetResolution = {targetContexts: [{target, selected: true}]};
  const resolved = resolveActionEffects({effects, targetResolution, actionContext: {source: {}}, amountOf: () => 3});
  assert.deepEqual(resolved.mutationPlans[0].definition.ruleElements[0].data.value, {type: "multiply", terms: [{type: "constant", value: 3}, -1]});
  const none = resolveActionEffects({effects, targetResolution, actionContext: {source: {}}});
  assert.deepEqual([none.ok, none.code], [false, "AMOUNT_UNAVAILABLE"], "never a rule reading nothing");
});

test("an effect's amount is its damage taken or a formula, and a formula is dice", () => {
  const refused = amount => validateActionDefinition(action({effects: [drain(amount)]})).errors.map(entry => entry.path);
  assert.deepEqual(refused({damage: "all"}), []);
  assert.deepEqual(refused({damage: ["acid"], cap: 5}), []);
  assert.deepEqual(refused({damage: "all", formula: "1d6"}), ["effects.0.amount"]);
  assert.deepEqual(refused({}), ["effects.0.amount"]);
  assert.deepEqual(refused({damage: []}), ["effects.0.amount"]);
  assert.deepEqual(refused({formula: "@abilities.con"}), ["effects.0.amount"]);
});

test("a custom effect lasting some Long Rests carries the count to the applied effect (Resurrection Sickness)", () => {
  const definition = action({effects: [{id: "sick", type: "effect", name: "Resurrection Sickness", ruleElements: [], restsLeft: 3}]});
  const effects = actionDefinitionToResolverInput(definition).effects;
  const resolved = resolveActionEffects({effects, targetResolution: {targetContexts: [{target, selected: true}]}, actionContext: {source: {}}});
  assert.equal(resolved.mutationPlans[0].definition.restsLeft, 3, "Actor#rest reads it there");
});

test("an amount of the Temporary Hit Points its Action gave (Armor of Agathys): the pool it set, 0 under a larger one", () => {
  const armor = {id: "effect-1", type: "effect", name: "Armored", amount: {temporaryHealth: true}, temporaryHealthVanishes: true,
    endsWhen: "temporaryHealthGone", ruleElements: []};
  const definition = {...action({effects: [armor]}), healing: [{id: "ward", healingType: "temporary", expression: {type: "constant", value: 5}}]};
  assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));
  const given = temp => plan(definition, {value: 30, max: 30, temp}).mutationPlans.find(entry => entry.type === "conditionEffect")?.definition;
  assert.deepEqual([given(0).amount.value, given(0).temporaryHealthVanishes], [5, true], "it set 5");
  assert.equal(given(3).amount.value, 5, "3 raised to 5: the 5 are its");
  assert.equal(given(8)?.amount.value, 0, "8 kept: it gave none, yet it lands (its ending still watches the pool)");
  // A drain's amount of 0 still gives nothing; only a pool given is exempt.
  assert.deepEqual(stamped(plan(action({damage: [hit(0, "necrotic")], effects: [drain({damage: "all"})]}))), []);
});

test("an amount is exactly one of damage, formula or temporaryHealth, and temporaryHealthVanishes needs the pool", () => {
  const refused = (effect) => validateActionDefinition(action({effects: [effect]})).errors.map(entry => entry.path);
  assert.deepEqual(refused(drain({temporaryHealth: true})), []);
  assert.deepEqual(refused(drain({temporaryHealth: true, damage: "all"})), ["effects.0.amount"]);
  assert.deepEqual(refused(drain({temporaryHealth: 5})), ["effects.0.amount"]);
  assert.deepEqual(refused(drain({temporaryHealth: true}, {temporaryHealthVanishes: true})), []);
  assert.deepEqual(refused(drain({damage: "all"}, {temporaryHealthVanishes: true})), ["effects.0.temporaryHealthVanishes"]);
  // Kept through both normalizations onto the applied effect's definition.
  const [entry] = actionDefinitionToResolverInput(action({effects: [drain({temporaryHealth: true}, {temporaryHealthVanishes: true})]})).effects.conditions;
  assert.equal(Object.values(entry.conditionDefinitions)[0].temporaryHealthVanishes, true);
});

test("raisesHealth (Heroes' Feast, Aid): its creature gains what its maximum rose by, after the effect, at full Hit Points too", () => {
  // `slot`: its slot choice as chosen (bindChoice), the resolver taking the configured definition.
  const packedAction = (item, slot=null) => {
    const definition = {...item.system.definition, costs: {allOf: []}, range: undefined, targeting: {type: "single", required: true, count: 1},
      configuration: []};
    return slot ? {...definition, effects: JSON.parse(JSON.stringify(definition.effects).replaceAll('"{{spell-slot}}"', String(slot)))} : definition;
  };
  const gained = state => {
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    assert.deepEqual(state.mutationPlans.map(entry => entry.type), ["conditionEffect", "durabilityHealing", "resourcePayment"], "the maximum rises first");
    const {plan: healing} = state.mutationPlans[1];
    assert.equal(healing.metadata.notHealing, true, "no healing: a Chill Touch does not stop it");
    const amount = state.results.healingResolution.results[0].total;
    // As the commit redoes it, once the maximum has risen.
    const live = rebaseActorDurabilityMutationPlan({resources: {health: {value: healing.from, max: healing.max + amount}}, pools: []}, healing);
    return [amount, live.to];
  };
  const feast = packedAction(srdItem("heroes-feast-consume-feast"));
  assert.equal(feast.healing, undefined);
  const eaten = health => gained(answer(plan(feast, health), {total: 11}));
  assert.deepEqual(eaten({value: 30, max: 30}), [11, 41], "at full Hit Points");
  assert.deepEqual(eaten({value: 12, max: 30}), [11, 23]);
  const aid = packedAction(srdItem("aid-"), 3);
  assert.deepEqual(gained(plan(aid, {value: 30, max: 30})), [10, 40], "a level 3 slot's 10");
  // Cast again on one already under it, the maximum stays and so do its Hit Points.
  const again = {id: "aided", statuses: new Set([`${aid.id}:effect-1`]), system: {ruleElements: aid.effects[0].ruleElements}};
  const recast = planStagedActionResolution({id: "resolution:aid", actorSystem: {resources: {}, pools: []},
    action: {id: aid.id, type: "action", name: aid.label, system: {definition: aid}}, source: {actorId: "actor-cleric"}, targets: [target],
    targetActors: {"token-foe": {id: "actor-foe", system: {resources: {health: {value: 10, max: 40}}}, effects: [again]}},
    durability: {targetSystems: {"token-foe": {resources: {health: {value: 10, max: 40}}, pools: []}}}}).state;
  assert.equal(recast.mutationPlans.filter(entry => entry.type === "conditionEffect").length, 1);
  assert.equal(recast.mutationPlans.some(entry => entry.type === "durabilityHealing"), false);
  // An ordinary effect raising the maximum heals nothing.
  const {raisesHealth: _raises, ...plain} = aid.effects[0];
  assert.equal(plan({...aid, effects: [plain]}).mutationPlans.some(entry => entry.type === "durabilityHealing"), false);
});
