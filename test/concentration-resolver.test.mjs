import {test} from "node:test";
import assert from "node:assert/strict";
import {
  CONCENTRATION_EVENT_TYPES,
  CONCENTRATION_OUTCOMES,
  planConcentrationChecks,
  resolveConcentrationCheckResults,
  resolveConcentrationDecisions
} from "../module/resolvers/concentration-resolver.mjs";
import {ROLL_TYPES, createD20RollRequest, rollResultToResolverRoll} from "../module/helpers/rolls.mjs";
import {
  createTestRollProvider,
  executeRollRequest
} from "../module/resolvers/roll-provider-resolver.mjs";

const damaged = (total, id="caster", extra={}) => ({ok: true, code: "OK", target: {id, actorId: `actor-${id}`}, total,
  components: [{amount: total, damageType: "slashing"}], ...extra});
const states = {"actor:actor-caster": {concentrating: true, actorId: "actor-caster", sourceRef: "token:caster-token"}};
const plan = (total, options={}) => planConcentrationChecks({damageResolution: {results: [damaged(total)]}, concentrationStates: states, ...options});

test("ConcentrationResolver plans concentration checks from damage taken", () => {
  const {checkRequests} = plan(24);

  assert.equal(checkRequests.length, 1);
  assert.equal(checkRequests[0].dc, 12);
  assert.equal(checkRequests[0].damageTaken, 24);
  assert.equal(checkRequests[0].actorRef, "actor:actor-caster");
  assert.equal(checkRequests[0].sourceRef, "token:caster-token");
  assert.equal(checkRequests[0].saveKey, "concentration");
  assert.equal(checkRequests[0].ability, "con");
  assert.equal(plan(24, {policy: {ability: "fortitude"}}).checkRequests[0].ability, "fortitude");
});

test("ConcentrationResolver reads the damage as adjusted, and skips a target left out or not hurt", () => {
  const adjusted = plan(40, {durabilityResolution: {adjustedDamageResults: [damaged(30)]}}).checkRequests;
  assert.deepEqual(adjusted.map(check => [check.damageTaken, check.dc]), [[30, 15]]);
  const checks = results => planConcentrationChecks({damageResolution: {results}, concentrationStates: states}).checkRequests.length;
  assert.equal(checks([damaged(0)]), 0, "no damage taken");
  assert.equal(checks([damaged(9, "caster", {code: "TARGET_SKIPPED"})]), 0);
  assert.equal(checks([damaged(9, "caster", {targetContext: {selected: false}})]), 0);
});

test("ConcentrationResolver applies minimum DC and skips non-concentrating targets", () => {
  const {checkRequests} = planConcentrationChecks({
    damageResolution: {results: [damaged(3), damaged(20, "fighter")]},
    concentrationStates: states
  });

  assert.equal(checkRequests.length, 1);
  assert.equal(checkRequests[0].actorId, "actor-caster");
  assert.equal(checkRequests[0].dc, 10);
});

test("ConcentrationResolver caps the DC at a policy's maximumDC (2024's 30), and leaves it uncapped without one (2014)", () => {
  const dc = policy => plan(100, {policy}).checkRequests[0].dc;
  assert.equal(dc({maximumDC: 30}), 30, "100 damage: half is 50, capped at 30");
  assert.equal(dc({maximumDC: null}), 50);
  assert.equal(dc({}), 50, "no cap by default");
});

test("ConcentrationResolver carries its creature's bonus, dice, d20 floor and roll mode to the check", () => {
  const saveDice = [{number: 1, faces: 4, sign: -1}];
  const [check] = plan(10, {concentrationStates: {"actor:actor-caster": {...states["actor:actor-caster"], saveBonus: 4, saveDice,
    naturalMinimum: 10, rollMode: "advantage"}}}).checkRequests;
  assert.deepEqual([check.saveBonus, check.saveDice, check.naturalMinimum, check.rollMode], [4, saveDice, 10, "advantage"]);
  const [plain] = plan(10).checkRequests;
  assert.deepEqual([plain.saveBonus, plain.saveDice, "naturalMinimum" in plain, plain.rollMode], [null, [], false, null]);
});

test("ConcentrationResolver keeps the concentration of a check that meets its DC", () => {
  const {checkRequests} = plan(28);
  const result = resolveConcentrationCheckResults({checkRequests, results: [{requestId: checkRequests[0].id, total: 16, natural: 11}]});

  assert.equal(result.decisions.length, 1);
  assert.equal(result.decisions[0].success, true);
  assert.equal(result.decisions[0].outcome, CONCENTRATION_OUTCOMES.MAINTAINED);
  assert.equal(result.decisions[0].dc, 14);
  assert.equal(result.decisions[0].margin, 2);
  assert.equal(result.decisions[0].damageTaken, 28);
  assert.equal(result.breakEvents.length, 0);
});

test("ConcentrationResolver judges RollResults from the shared RollProvider path", async () => {
  const {checkRequests: [checkRequest]} = plan(28);
  const provided = await executeRollRequest({
    request: createD20RollRequest({
      id: checkRequest.id,
      resolutionId: "resolution:concentration-roll",
      type: ROLL_TYPES.CONCENTRATION,
      modifier: 5,
      dc: {value: checkRequest.dc}
    }),
    providers: [createTestRollProvider({natural: 9})]
  });
  const {total, natural} = rollResultToResolverRoll(provided.result);
  const result = resolveConcentrationCheckResults({checkRequests: [checkRequest], results: [{requestId: checkRequest.id, total, natural}]});

  assert.equal(provided.ok, true);
  assert.equal(provided.result.requestId, checkRequest.id);
  assert.equal(provided.result.total, 14);
  assert.equal(result.decisions[0].success, true);
  assert.equal(result.breakEvents.length, 0);
});

test("ConcentrationResolver resolves failed check rolls into break events, each check on its own result", () => {
  const {checkRequests} = planConcentrationChecks({damageResolution: {results: [damaged(30), damaged(30)]}, concentrationStates: states});
  const result = resolveConcentrationCheckResults({checkRequests, results: [
    {requestId: checkRequests[1].id, total: 9, natural: 4}, {requestId: checkRequests[0].id, total: 15, natural: 10}]});

  assert.deepEqual(result.decisions.map(decision => decision.outcome), [CONCENTRATION_OUTCOMES.MAINTAINED, CONCENTRATION_OUTCOMES.BROKEN]);
  assert.equal(result.decisions[1].checkRequest.dc, 15);
  assert.deepEqual(result.breakEvents, [{type: CONCENTRATION_EVENT_TYPES.BROKEN, ref: "token:caster-token", sourceRef: "token:caster-token",
    actorRef: "actor:actor-caster", actorId: "actor-caster"}]);
});

test("ConcentrationResolver keeps a concentration its result keeps outright, whatever it rolled", () => {
  const {checkRequests} = plan(30);
  const result = resolveConcentrationCheckResults({checkRequests, results: [{requestId: checkRequests[0].id, total: 3, natural: 2, maintained: true}]});

  assert.equal(result.decisions[0].outcome, CONCENTRATION_OUTCOMES.MAINTAINED);
  assert.equal(result.decisions[0].total, 3);
  assert.equal(result.breakEvents.length, 0);
});

test("ConcentrationResolver decides nothing for a check with no result or no total", () => {
  const {checkRequests} = plan(18);
  for ( const results of [[], [{requestId: checkRequests[0].id}], [{requestId: "another", total: 1, natural: 1}]] ) {
    assert.deepEqual(resolveConcentrationCheckResults({checkRequests, results}), {decisions: [], breakEvents: []});
  }
});

test("ConcentrationResolver reads concentration saves decided elsewhere", () => {
  const event = data => ({type: CONCENTRATION_EVENT_TYPES.SAVE_RESOLVED, data});
  const result = resolveConcentrationDecisions({events: [event({actorId: "caster", success: false}),
    event({sourceRef: "actor:priest", outcome: "failed"}), event({sourceRef: "actor:bard", success: true}), {type: "turn.end"}]});

  assert.deepEqual(result.breakEvents.map(({type, sourceRef, actorRef}) => ({type, sourceRef, actorRef})), [
    {type: CONCENTRATION_EVENT_TYPES.BROKEN, sourceRef: "actor:caster", actorRef: "actor:caster"},
    {type: CONCENTRATION_EVENT_TYPES.BROKEN, sourceRef: "actor:priest", actorRef: null}]);
  assert.deepEqual(result.maintained.map(save => save.sourceRef), ["actor:bard"]);
});
