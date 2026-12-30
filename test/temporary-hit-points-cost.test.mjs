import test from "node:test";
import assert from "node:assert/strict";
import {economyResourcesFromActorResources} from "../module/helpers/action-economy.mjs";
import {actionDefinitionFromAction, usedDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {builderIssues} from "../module/helpers/action-builder.mjs";
import {summarizeActionDefinition} from "../module/helpers/action-definition-summary.mjs";
import {previewAction} from "../module/helpers/action-preview.mjs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";
import {RESOURCE_RESOLUTION_CODES, actorSystemAfterPayments, resolveActorResourcePayment} from "../module/resolvers/resource-resolver.mjs";
import {executeActionMutationTransaction} from "../module/resolvers/action-resolver.mjs";
import {createActorHealingMutationPlan} from "../module/resolvers/durability-resolver.mjs";

/* `temporary-hit-points` as an Action's cost. */

const cost = {allOf: [{capability: "temporary-hit-points", amount: 5}]};
const system = (temp, more={}) => ({resources: {health: {value: 10, max: 20, temp}, action: {value: 1, max: 1}}, pools: [], ...more});
const flare = {schemaVersion: 1, id: "action:flare", label: "Flare", costs: cost, range: {type: "self"}, targeting: {type: "self"},
  healing: [{id: "warmth", expression: {type: "constant", value: 2}, healingType: "healing"}]};

test("a creature pays with the Temporary Hit Points it has, never with a 2014 form's own Hit Points", () => {
  const paid = resolveActorResourcePayment({actorSystem: system(8), cost});
  assert.deepEqual([paid.ok, paid.mutationPlan.updates], [true, {"system.resources.health.temp": 3}]);
  for ( const short of [system(4), system(0), system(30, {formHealth: 30})] ) {
    assert.deepEqual([resolveActorResourcePayment({actorSystem: short, cost}).ok, resolveActorResourcePayment({actorSystem: short, cost}).code],
      [false, RESOURCE_RESOLUTION_CODES.PAYMENT_UNAVAILABLE]);
  }
  assert.deepEqual(actorSystemAfterPayments(system(8), paid.paymentPlan.resources).resources.health, {value: 10, max: 20, temp: 3});
  assert.equal(economyResourcesFromActorResources(system(0)).length, 1, "nothing new for a creature without any");
});

test("the Builder accepts it, says it in words and tests it; the bar lists it as no counter", async () => {
  assert.equal(validateActionDefinition(flare).ok, true);
  assert.deepEqual(builderIssues(flare, {pools: []}).filter(issue => issue.key === "UnknownPool"), []);
  const words = summarizeActionDefinition(flare, key => ((key === "WILDPATH.RESOURCES.TemporaryHitPoints") ? "Temporary Hit Points" : key));
  assert.ok(words.some(([, text]) => text.includes("Temporary Hit Points ×5")), JSON.stringify(words));
  assert.equal((await previewAction(flare)).status, "ready-to-commit");
  const item = {id: "flare", type: "action", name: "Flare", system: {active: true, definition: flare, getActivationCost: () => cost}};
  const shown = temp => actionBarContext({actor: {name: "Ada", items: [item], effects: [], system: system(temp)}});
  assert.deepEqual(shown(8).resources.map(resource => resource.id), ["economy.action"]);
  const [action] = shown(3).groups.flatMap(group => group.actions);
  assert.deepEqual([action.enabled, action.reason], [false, {key: "WILDPATH.ACTIONBAR.Reason.TooFew", name: "WILDPATH.RESOURCES.TemporaryHitPoints", need: 5, left: 3}]);
});

/** `plan`s committed by a creature with `temp` now, its payment planned on 8. */
async function commit(temp, plans=[], fails=false) {
  const log = [];
  const actor = {id: "ada", uuid: "Actor.ada", type: "character", system: system(temp),
    async update(updates, options) {
      if ( fails && ("system.resources.health.value" in updates) && !options?.wildpath?.rollback ) throw new Error("refused");
      for ( const [path, value] of Object.entries(updates) ) actor.system.resources.health[path.split(".").at(-1)] = value;
      log.push([updates, options?.wildpath?.endsAfterCommit === true]);
      return true;
    }, endTemporaryHealthEffects: () => { log.push("ended"); return Promise.resolve(); }};
  const payment = {type: "resourcePayment", plan: resolveActorResourcePayment({actorSystem: system(8), cost}).mutationPlan};
  const result = await executeActionMutationTransaction({result: {mutationPlans: [...plans, payment], context: {}}, actor,
    targetActors: {"actor:ada": actor}, authority: true, snapshotActor: entry => structuredClone(entry.system)});
  return {result, log, health: actor.system.resources.health};
}
const gives = healing => ({type: "durabilityHealing", targetRef: "Actor.ada", target: {actorId: "ada"},
  plan: createActorHealingMutationPlan(system(8), {healingResult: healing, target: {actorId: "ada"}})});

test("it is paid from what is left at the end, before the Action gives any, and ends what lasts with them once committed", async () => {
  assert.equal((await commit(6)).health.temp, 1);
  assert.equal((await commit(4)).result.ok, false, "a hit took them meanwhile");
  const last = await commit(5);
  assert.deepEqual([last.health.temp, last.log], [0, [[{"system.resources.health.temp": 0}, true], "ended"]]);
  const given = await commit(8, [gives({total: 9, byHealingType: {temporary: 9}})]);
  assert.equal(given.health.temp, 9, "all 9 it gives, not 9 less the 5 paid");
  const fewer = [gives({total: 6, byHealingType: {temporary: 6}})];
  assert.equal((await commit(8, fewer)).health.temp, 6, "more than the 3 left, though fewer than the 8 it had");
  assert.equal((await commit(20, fewer)).health.temp, 15, "it keeps the 15 left, as they do not add up");
});

test("an Action another one uses still pays them, and turning a toggle off costs none again", () => {
  const costs = {allOf: [{capability: "bonus-action", amount: 1}, ...cost.allOf]};
  assert.deepEqual(usedDefinition({...flare, costs}).costs, cost, "free of its turn's economy alone");
  const glow = {...flare, costs, healing: [], effects: [{id: "glow", type: "effect", label: "Glow", slug: "glow", appliesTo: "source", toggle: true}]};
  const status = actionDefinitionFromAction({id: "glow", type: "action", system: {definition: glow}}).definition;
  assert.equal(status.costs.allOf.length, 2, "turned on at its whole cost");
  const actor = {uuid: "Actor.ada", effects: [{statuses: ["glow"], origin: "Actor.ada"}], items: [], system: system(8)};
  const off = actionDefinitionFromAction({id: "glow", type: "action", actor, system: {definition: glow}}).definition;
  assert.deepEqual([off.metadata.followUp, off.costs.allOf.map(entry => entry.capability)], [true, ["bonus-action"]]);
});

test("an Action that fails gives them back, and ends nothing", async () => {
  const failed = await commit(5, [gives({total: 3, byHealingType: {healing: 3}})], true);
  assert.deepEqual([failed.result.ok, failed.health.temp, failed.log.includes("ended")], [false, 5, false]);
});
