import {test} from "node:test";
import assert from "node:assert/strict";
import {normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {addBuilderRow, builderGaps, builderIssues, builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {executeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {poolChanges, rebaseActorResourceMutationPlan, revertActorResourceMutationPlan, targetPoolPlan} from "../module/resolvers/resource-resolver.mjs";
import {raiseActionPoolChanges} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {projectResolutionResultForDisclosure, sanitizeResolutionResultForTransport} from "../module/helpers/multiplayer-authority.mjs";
import {DISCLOSURE_CLASSIFICATIONS} from "../module/helpers/multiplayer-disclosure.mjs";
import {createResolutionCardViewModel} from "../module/helpers/chat-card-view-model.mjs";
import {actorSystem, fortitudeBlast, plannedWithConditions} from "./fixtures/action-runtime.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";

const pool = (id, value, max) => ({id, label: id, value, max});
const {save: _save, damage: _damage, ...plain} = fortitudeBlast("might");
/** A made-up Action whose one part is what it does to its target's pools. */
const touching = (targetPools, extra={}) => ({...plain, id: "action:touching", label: "Touching", targetPools, ...extra});
const after = (pools, entries, extra={}) => {
  const system = {pools, ...extra};
  const plan = targetPoolPlan(system, entries);
  const values = pools.map(entry => entry.value);
  for ( const payment of plan?.payments ?? [] ) values[Number(payment.path.split(".")[2])] = payment.to;
  return values;
};

test("a target's pool is filled up to its maximum or drained to 0, by its id or its family, the highest first", () => {
  assert.deepEqual(after([pool("focus", 1, 4)], [{resourceId: "focus", amount: 2}]), [3]);
  assert.deepEqual(after([pool("focus", 3, 4)], [{resourceId: "focus", amount: 2}]), [4]);
  assert.deepEqual(after([pool("focus", 1, 4)], [{resourceId: "focus", amount: 2, takes: true}]), [0]);
  assert.equal(targetPoolPlan({pools: [pool("focus", 4, 4)]}, [{resourceId: "focus", amount: 2}]), null, "full: nothing to do");
  assert.equal(targetPoolPlan({pools: []}, [{resourceId: "focus", amount: 2}]), null, "it has no such pool");
  const slots = () => [pool("spell-slot.1", 1, 4), pool("spell-slot.2", 0, 3), pool("spell-slot.3", 1, 2), pool("focus", 0, 5)];
  assert.deepEqual(after(slots(), [{resourceId: "spell-slot", amount: "all", maxLevel: 2}]), [4, 3, 1, 0], "every slot of level 2 or lower");
  assert.deepEqual(after(slots(), [{resourceId: "spell-slot", amount: 1, takes: true}]), [1, 0, 0, 0], "its highest slot left");
  assert.deepEqual(after(slots(), [{resourceId: "spell-slot.2", amount: 1}]), [1, 1, 1, 0], "one level alone");
  assert.deepEqual(after([pool("hit-die.d6", 0, 2), pool("hit-die.d10", 2, 3)], [{resourceId: "hit-die", amount: 2}]), [1, 3]);
  // Two entries on one pool count together.
  assert.deepEqual(after([pool("focus", 3, 4)], [{resourceId: "focus", amount: 1, takes: true}, {resourceId: "focus", amount: "all"}]), [4]);
});

test("a target's pool changed since is still only taken to 0 or filled to its maximum, and rolled back by its own change", () => {
  const plan = targetPoolPlan({pools: [pool("focus", 3, 4)]}, [{resourceId: "focus", amount: 2, takes: true}]);
  assert.deepEqual(poolChanges(plan), [{resourceId: "focus", change: -2, past: 0}]);
  const live = rebaseActorResourceMutationPlan({pools: [pool("focus", 1, 4)]}, plan);
  assert.deepEqual([live.ok, live.updates], [true, {"system.pools.0.value": 0}], "never refused");
  assert.deepEqual(revertActorResourceMutationPlan({pools: [pool("focus", 0, 4)]}, live), {"system.pools.0.value": 1});
});

/** Plans it on a target with `pools`, and commits it when nothing is left to ask. */
const used = async (definition, pools, {roll=null, saveRoll=null, prepareSource=null, failing=false}={}) => {
  const target = {};
  const write = actor => async updates => {
    if ( failing && (actor !== target.actor) ) throw new Error("not stored");
    for ( const [path, value] of Object.entries(updates) ) {
      const keys = path.split(".");
      keys.slice(0, -1).reduce((node, key) => node[key], actor)[keys.at(-1)] = value;
    }
    return actor;
  };
  let source = null;
  const planned = await plannedWithConditions(definition, {services: true, saveRoll, prepareTarget: actor => {
    target.actor = actor;
    actor.system.pools = pools;
    actor.update = write(actor);
  }, prepareSource: actor => {
    source = actor;
    prepareSource?.(actor);
    actor.update = write(actor);
  }});
  let {state} = planned;
  const services = {targetActors: planned.targetActors, snapshotActor: actor => structuredClone(actor.system)};
  const asked = [];
  while ( state.pendingRequests.length && roll ) {
    asked.push(state.pendingRequests[0].payload.rollRequest?.metadata?.rollKind);
    state = answerRoll(state, roll, {services}).state;
  }
  if ( state.status !== RESOLUTION_STATE_STATUS.READY_TO_COMMIT ) return {state, asked, pools};
  const done = await executeStagedActionResolution({state, actor: source, targetActors: planned.targetActors, services, authority: true});
  return {state: done.state, ok: done.ok, asked, pools: target.actor.system.pools.map(entry => entry.value), source};
};

test("the target's pool changes with the rest of the Action, for a failed save, and not when it saves", async () => {
  const drain = {...fortitudeBlast("might"), id: "action:drain", targetPools: [{resourceId: "focus", amount: 2, takes: true}]};
  const failed = await used(drain, [pool("focus", 3, 4)], {saveRoll: {total: 3, natural: 3, die: 3}});
  assert.deepEqual([failed.ok, failed.pools], [true, [1]]);
  const [plan] = failed.state.mutationPlans.filter(entry => entry.ofTarget);
  assert.equal(plan.payerRef, "Actor.roll-target");
  const saved = {total: 20, natural: 15, die: 15};
  assert.deepEqual((await used(drain, [pool("focus", 3, 4)], {saveRoll: saved})).pools, [3]);
  const onSuccess = {...drain, targetPools: [{...drain.targetPools[0], on: "success"}]};
  assert.deepEqual((await used(onSuccess, [pool("focus", 3, 4)], {saveRoll: saved})).pools, [1]);
  assert.deepEqual((await used(touching([{resourceId: "focus", amount: 2}]), [pool("focus", 1, 4)])).pools, [3], "no roll: its target");

  // A target's Triggers on it are not waited for.
  let raised = 0;
  const run = raiseActionPoolChanges({resolutionId: "r", state: failed.state}, {fromUuid: async () => null, onError: () => {},
    automation: {raisePoolChanges: async () => { raised += 1; }}});
  assert.equal(run, null);
  await new Promise(resolve => { setImmediate(resolve); });
  assert.equal(raised, 1);
});

test("a commit that fails leaves the target's pool as it was", async () => {
  const both = touching([{resourceId: "focus", amount: 2}], {costs: {allOf: [{capability: "bonus-action", amount: 1}]}});
  const failed = await used(both, [pool("focus", 1, 4)], {failing: true});
  assert.deepEqual([failed.ok, failed.pools], [false, [1]]);
});

test("dice of a target's pool are rolled once, only for somebody it reaches", async () => {
  const dice = touching([{resourceId: "focus", amount: 1, amountExpression: {type: "dice", number: 1, faces: 4}, takes: true}]);
  const taken = await used(dice, [pool("focus", 4, 4)], {roll: {natural: 3, total: 3, dice: [3]}});
  assert.deepEqual([taken.asked.length, taken.pools], [1, [1]]);
  const rolled = taken.state.rollResults.map(entry => entry.rollRequest?.metadata?.labelKey);
  assert.deepEqual(rolled, ["WILDPATH.CHAT.Roll.Taken"]);
  const gated = {...dice, save: fortitudeBlast("might").save};
  assert.deepEqual((await used(gated, [pool("focus", 4, 4)], {saveRoll: {total: 20, natural: 15, die: 15}})).pools, [4], "nobody failed: no roll");
});

test("a target's pool is refused where it is malformed, kept as written, and gone from a declined Action", () => {
  const paths = targetPools => validateActionDefinition(touching(targetPools)).errors.map(entry => entry.path);
  assert.deepEqual(paths([{resourceId: "focus"}, {resourceId: "spell-slot", amount: "all", maxLevel: 3, takes: true}]), []);
  assert.deepEqual(paths([{amount: 1}, {resourceId: "focus", amount: 0}, {resourceId: "focus", amount: "some"}, {resourceId: "focus", maxLevel: 0},
    {resourceId: "focus", takes: "yes"}, {resourceId: "focus", on: "failure"}, {resourceId: "focus", drain: true}, "focus"]),
  ["targetPools.0.resourceId", "targetPools.1.amount", "targetPools.2.amount", "targetPools.3.maxLevel", "targetPools.4.takes", "targetPools.5.on",
    "targetPools.6.drain", "targetPools.7"]);
  assert.equal(normalizeActionDefinition(plain).targetPools, undefined, "an Action without one is as before");
  const optional = touching([{resourceId: "focus", amount: 1}], {configuration: [{id: "use", type: "select-one", required: true,
    options: [{value: "use", label: "Use"}, {value: "decline", label: "Not now"}], effects: [{type: "decline"}]}]});
  const declined = resolveActionConfiguration({definition: optional, actorSystem: actorSystem(), choices: {use: "decline"}});
  assert.equal(declined.configuration.effectiveDefinition.targetPools, undefined);
});

test("the Builder adds, writes and removes a target's pool", () => {
  const save = {...fortitudeBlast("might"), id: "action:drain"};
  const added = addBuilderRow(save, "targetPools");
  assert.deepEqual(added.targetPools, [{resourceId: "uses", amount: 1}]);
  const write = (definition, row) => builderToDefinition({targetPools: {0: {...definitionToBuilder(definition).targetPools[0], ...row}}}, definition).definition;
  const slots = write(added, {resourceId: "spell-slot", amount: "all", takes: true, maxLevel: "3", on: "success"});
  assert.deepEqual(slots.targetPools, [{resourceId: "spell-slot", amount: "all", takes: true, maxLevel: 3, on: "success"}]);
  assert.deepEqual([validateActionDefinition(slots).ok, builderGaps(slots).filter(gap => gap.startsWith("targetPools"))], [true, []]);
  assert.deepEqual(builderIssues({...slots, damage: []}, {pools: []}), [], "the pool is the target's, and a save for it alone does something");
  assert.equal(builderToDefinition(definitionToBuilder(slots), slots).changed, false);
  assert.deepEqual(write(slots, {amount: "1d4", takes: false, maxLevel: "", on: "failure"}).targetPools,
    [{resourceId: "spell-slot", amount: 1, amountExpression: {type: "dice", number: 1, faces: 4}}]);
  const free = builderToDefinition({roll: {...definitionToBuilder(slots).roll, kind: "none"}}, slots).definition;
  assert.deepEqual([free.targetPools[0].on, validateActionDefinition(free).ok], [undefined, true], "no save, no outcome to wait for");
});

test("the card says what each target's pool was given or lost, as committed", async () => {
  const card = async (entry, pools) => {
    const {state} = await used(touching([entry]), pools);
    const result = projectResolutionResultForDisclosure(sanitizeResolutionResultForTransport({state}), DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
    return createResolutionCardViewModel(result).targets.map(target => target.pools ?? null);
  };
  assert.deepEqual(await card({resourceId: "focus", amount: 2}, [pool("focus", 3, 4)]), [[{label: "WILDPATH.CHAT.Outcome.PoolGained", resourceId: "focus", amount: 1}]]);
  assert.deepEqual(await card({resourceId: "focus", amount: 2, takes: true}, [pool("focus", 3, 4)]), [[{label: "WILDPATH.CHAT.Outcome.PoolLost", resourceId: "focus", amount: 2}]]);
  assert.deepEqual(await card({resourceId: "focus", amount: 2}, [pool("focus", 4, 4)]), [null], "full: nothing given");
});
