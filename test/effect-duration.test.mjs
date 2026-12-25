import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_REQUEST_TYPES, RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// An effect duration whose value is a ValueExpression, worked out as the effect lands (Quivering Palm's days by Monk level,
// Magic Circle's hours by cast level, a Potion of Diminution's rolled 1d4 hours).
const target = {id: "foe", actorId: "actor-foe", tokenId: "token-foe", name: "Foe", disposition: "enemy"};
const marker = (duration, extra={}) => ({id: "effect-1", type: "effect", name: "Marked", ruleElements: [], duration, ...extra});
const action = (effects, extra={}) => ({schemaVersion: 1, id: "action:mark", label: "Mark", costs: {allOf: []},
  targeting: {type: "single", required: true, count: 1}, effects, ...extra});
const plan = (definition, actorSystem={}) => planStagedActionResolution({id: "resolution:mark",
  actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [], ...actorSystem},
  action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "actor-monk"},
  targets: [target]}).state;
const durations = state => state.mutationPlans.filter(entry => entry.type === "conditionEffect")
  .map(entry => entry.definition?.custom ? entry.definition.duration : entry.duration);

test("a duration by class level (Quivering Palm's days equal to its Monk level) is that number as it lands", () => {
  const definition = action([marker({value: {type: "class-level", class: "monk"}, units: "days"})]);
  assert.equal(validateActionDefinition(definition).ok, true);
  const state = plan(definition, {classes: [{id: "monk", level: 11}]});
  assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
  assert.deepEqual(durations(state), [{value: 11, units: "days"}]);
});

test("a duration by cast level reads the slot's level, on a condition as on a custom effect; a number is unchanged", () => {
  const byLevel = {value: {type: "subtract", terms: [{type: "context", path: "castLevel"}, {type: "constant", value: 2}]}, units: "hours"};
  const spell = action([marker(byLevel), {id: "effect-2", type: "condition", conditionId: "frightened", duration: byLevel},
    marker({value: 10, units: "minutes"}, {id: "effect-3", name: "Plain"})], {tags: ["spell"], metadata: {spellLevel: 3}});
  const state = plan(spell);
  assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
  assert.deepEqual(durations(state), [{value: 1, units: "hours"}, {value: 1, units: "hours"}, {value: 10, units: "minutes"}],
    "its own level 3: one hour");
});

test("a rolled duration (1d4 hours) is its user's RollRequest, rolled once for the effect and never again on resume", () => {
  const definition = action([marker({value: {type: "dice", number: 1, faces: 4}, units: "hours", expiry: "turnStart"})]);
  const waiting = plan(definition);
  const request = waiting.pendingRequests[0];
  assert.ok(request, "a roll is asked for");
  assert.equal(request.id, `request:${waiting.id}:duration:effect-1`);
  assert.equal(request.payload.rollRequest.formula, "1d4");
  const roll = request.payload.rollRequest;
  const rolled = resumeStagedActionResolution({state: waiting, response: {resolutionId: waiting.id, requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {requestId: roll.id, resolutionId: waiting.id, type: roll.type, total: 3}}}).state;
  assert.equal(rolled.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(rolled.errors));
  assert.deepEqual(durations(rolled), [{value: 3, units: "hours", expiry: "turnStart"}]);
  assert.equal(rolled.pendingRequests.length, 0);
});

test("a rolled duration with a worked-out number of dice asks for that many; none, or one it can't work out, fails the Action", () => {
  const lasting = number => action([marker({value: {type: "dice", number, faces: 4}, units: "hours"})]);
  const half = {type: "divide", numerator: {type: "class-level", class: "monk"}, denominator: {type: "constant", value: 2}, round: "floor"};
  const monk = level => ({classes: [{id: "monk", level}]});
  assert.equal(plan(lasting(half), monk(6)).pendingRequests[0].payload.rollRequest.formula, "3d4");
  for ( const classes of [monk(1), {classes: []}] ) {
    const state = plan(lasting(half), classes);
    assert.equal(state.status, RESOLUTION_STATE_STATUS.FAILED);
    assert.match(JSON.stringify(state.errors), /EFFECT_DURATION_UNREADABLE/);
  }
});

test("a duration its user can't give (a Monk level on a creature with none) fails the Action instead of lasting forever", () => {
  const state = plan(action([marker({value: {type: "class-level", class: "monk"}, units: "days"})]), {classes: []});
  assert.equal(state.status, RESOLUTION_STATE_STATUS.FAILED);
  assert.equal(state.mutationPlans.filter(entry => entry.type === "conditionEffect").length, 0);
  assert.match(JSON.stringify(state.errors), /EFFECT_DURATION_UNREADABLE/);
});

test("a lasting area's duration may be a ValueExpression of rounds; anything else is still refused", () => {
  const area = duration => ({...action([]), targeting: {type: "area"}, area: {shape: "radial", size: {value: 10, unit: "ft"},
    persistence: {duration, triggers: []}}});
  assert.equal(validateActionDefinition(area({unit: "round", value: {type: "multiply", terms: [600, {type: "context", path: "castLevel"}]}})).ok, true);
  assert.equal(validateActionDefinition(area({unit: "round", value: 10})).ok, true);
  for ( const duration of [{unit: "round", value: {}}, {unit: "round", value: "1d4"}, {unit: "round", value: 0}, {unit: "minute", value: 10}] ) {
    assert.equal(validateActionDefinition(area(duration)).ok, false, JSON.stringify(duration));
  }
});

/** The answer to `state`'s first pending roll request. */
const answer = (state, total, natural=null) => {
  const request = state.pendingRequests[0];
  const roll = request.payload.rollRequest;
  return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: RESOLUTION_REQUEST_TYPES.ROLL,
    value: {requestId: roll.id, resolutionId: state.id, type: roll.type, ...(natural ? {natural} : {}), total}}}).state;
};

test("a rolled duration totalling 0 or less (1d4 - 1 rolling a 1) fails the Action instead of lasting forever", () => {
  const waiting = plan(action([marker({value: {type: "dice", number: 1, faces: 4, bonus: -1}, units: "hours"})]));
  assert.equal(waiting.pendingRequests[0].payload.rollRequest.formula, "1d4 - 1");
  const rolled = answer(waiting, 0);
  assert.equal(rolled.status, RESOLUTION_STATE_STATUS.FAILED);
  assert.match(JSON.stringify(rolled.errors), /EFFECT_DURATION_UNREADABLE/);
});

test("a duration is worked out only for an effect that lands: a saved target asks no roll and fails nothing", () => {
  const saving = duration => action([{id: "effect-1", type: "condition", conditionId: "frightened", saveOutcomePolicy: "failure", duration}],
    {save: {ability: "fortitude", dc: {value: 15}}});
  const rolled = {value: {type: "dice", number: 1, faces: 4}, units: "rounds"};
  const saved = answer(plan(saving(rolled)), 18, 18);
  assert.equal(saved.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(saved.errors));
  assert.equal(saved.rollRequests.some(request => String(request.id).includes("duration")), false, "no duration die for nobody");
  assert.deepEqual(durations(saved), []);
  const unread = answer(plan(saving({value: {type: "class-level", class: "monk"}, units: "days"}), {classes: []}), 18, 18);
  assert.equal(unread.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "a duration nobody takes is never read");
  const failed = answer(plan(saving(rolled)), 4, 4);
  assert.equal(failed.pendingRequests[0]?.id, `request:${failed.id}:duration:effect-1`, "a failed save asks for it");
  assert.deepEqual(durations(answer(failed, 2)), [{value: 2, units: "rounds"}]);
});
