import {test} from "node:test";
import assert from "node:assert/strict";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {
  RESOURCE_RESOLUTION_CODES,
  commitActorResourceMutationPlan,
  createActorResourceMutationPlan,
  rebaseActorResourceMutationPlan,
  resolveActorResourcePayment,
  withResourceRestores
} from "../module/resolvers/resource-resolver.mjs";
import {actorSystem} from "./fixtures/action-pipeline.mjs";

test("resource resolver maps Action payment to Actor update paths without mutation", () => {
  const system = actorSystem();
  const result = resolveActorResourcePayment({
    actorSystem: system,
    cost: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    action: {id: "strike", tags: ["weapon-attack"]}
  });

  assert.equal(result.ok, true);
  assert.equal(result.code, RESOURCE_RESOLUTION_CODES.OK);
  assert.deepEqual(result.mutationPlan.updates, {"system.resources.action.value": 0});
  assert.equal(result.resourcesAfter.find(resource => resource.id === "economy.action").current, 0);
  assert.equal(system.resources.action.value, 1);
});

test("selected alternative payment can spend Action for a Bonus Action requirement", () => {
  const system = actorSystem({
    resources: {
      bonus: {value: 0, max: 1}
    }
  });
  const result = resolveActorResourcePayment({
    actorSystem: system,
    cost: {allOf: [{capability: ECONOMY_CAPABILITIES.BONUS_ACTION, amount: 1}]},
    policies: {allowActionForSpentBonusAction: true}
  });

  assert.equal(result.ok, true);
  assert.equal(result.paymentPlan.mode, "alternative");
  assert.equal(result.paymentPlan.resources[0].resourceId, "economy.action");
  assert.deepEqual(result.mutationPlan.updates, {"system.resources.action.value": 0});
});

test("resource resolver uses Action for spent Bonus Action requirements by default", () => {
  const system = actorSystem({
    resources: {
      action: {value: 1, max: 1},
      bonus: {value: 0, max: 1}
    }
  });
  const result = resolveActorResourcePayment({
    actorSystem: system,
    cost: {allOf: [{capability: ECONOMY_CAPABILITIES.BONUS_ACTION, amount: 1}]}
  });

  assert.equal(result.ok, true);
  assert.equal(result.paymentPlan.mode, "alternative");
  assert.equal(result.paymentPlan.resources[0].resourceId, "economy.action");
  assert.equal(result.paymentPlan.resources[0].policy, "action-for-spent-bonus-action");
  assert.deepEqual(result.mutationPlan.updates, {"system.resources.action.value": 0});
});

test("custom Actor pools map to indexed Actor update paths", () => {
  const system = actorSystem({
    pools: [
      {id: "focus", value: 3, max: 3},
      {id: "ki", value: 2, max: 2}
    ]
  });
  const result = resolveActorResourcePayment({
    actorSystem: system,
    cost: {allOf: [{capability: "ki", amount: 2}]}
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.mutationPlan.updates, {"system.pools.1.value": 0});
  assert.equal(result.mutationPlan.payments[0].actorResourceId, "ki");
});

test("payment spends exactly the cost even when a stored value exceeds its maximum", () => {
  // A stale snapshot with value above max must not lose the excess on payment.
  const plan = createActorResourceMutationPlan(actorSystem({pools: [{id: "focus", value: 5, max: 3}]}), {
    resources: [{resourceId: "focus", amount: 1}]
  });

  assert.equal(plan.ok, true);
  assert.deepEqual(plan.updates, {"system.pools.0.value": 4});
  assert.equal(plan.payments[0].from - plan.payments[0].to, 1);
});

test("payment planning rejects insufficient resources before mutation planning", () => {
  const result = resolveActorResourcePayment({
    actorSystem: actorSystem({resources: {action: {value: 0, max: 1}}}),
    cost: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, RESOURCE_RESOLUTION_CODES.PAYMENT_UNAVAILABLE);
  assert.equal(result.mutationPlan, null);
});

test("mutation planning rejects missing custom resources", () => {
  const plan = createActorResourceMutationPlan(actorSystem(), {
    resources: [{resourceId: "spell-slot.1", amount: 1}]
  });

  assert.equal(plan.ok, false);
  assert.equal(plan.code, RESOURCE_RESOLUTION_CODES.RESOURCE_NOT_FOUND);
  assert.deepEqual(plan.updates, {});
});

test("zero-cost resource payment succeeds with an empty mutation plan", async () => {
  const result = resolveActorResourcePayment({
    actorSystem: actorSystem(),
    cost: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 0}]}
  });
  const actor = {
    called: false,
    async update() {
      this.called = true;
    }
  };

  assert.equal(result.ok, true);
  assert.deepEqual(result.mutationPlan.updates, {});
  assert.equal(await commitActorResourceMutationPlan(actor, result.mutationPlan), true);
  assert.equal(actor.called, false);
});

test("commit adapter calls Actor.update with the planned updates", async () => {
  const result = resolveActorResourcePayment({
    actorSystem: actorSystem(),
    cost: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}
  });
  const calls = [];
  const actor = {
    async update(updates) {
      calls.push(updates);
    }
  };

  assert.equal(await commitActorResourceMutationPlan(actor, result.mutationPlan), true);
  assert.deepEqual(calls, [{"system.resources.reaction.value": 0}]);
});

test("a payment rebased at commit finds a restored counted resource by its actor id and refuses a use with no room left", () => {
  // Pounce: a legendary action that gives back movement, by the actor resource id "movement".
  const dragon = actorSystem({resources: {movement: {value: 40, max: 40, spent: 30}}, pools: [{id: "legendary-action", value: 3, max: 3}]});
  const paid = createActorResourceMutationPlan(dragon, {resources: [{resourceId: "legendary-action", amount: 1}]});
  const pounce = withResourceRestores(dragon, paid, [{resourceId: "movement", amount: 20}]);
  assert.equal(rebaseActorResourceMutationPlan(dragon, pounce), pounce, "nothing changed: the same plan");
  const moved = rebaseActorResourceMutationPlan({...dragon, resources: {...dragon.resources, movement: {value: 40, max: 40, spent: 35}}}, pounce);
  assert.equal(moved.ok, true, moved.reason);
  assert.deepEqual(moved.updates, {"system.pools.0.value": 2, "system.resources.movement.spent": 15}, "35 spent by now, less its 20");

  // Regain Use: a Pact Magic slot for a use, refused once another Action has given the use back.
  const warlock = actorSystem({pools: [{id: "spell-slot.pact", value: 2, max: 2}, {id: "hurl", value: 0, max: 1}]});
  const regain = withResourceRestores(warlock, createActorResourceMutationPlan(warlock, {resources: [{resourceId: "spell-slot.pact", amount: 1}]}),
    [{resourceId: "hurl", amount: 1, refuseWhenFull: true}]);
  assert.equal(regain.ok, true);
  const full = rebaseActorResourceMutationPlan({...warlock, pools: [{id: "spell-slot.pact", value: 1, max: 2}, {id: "hurl", value: 1, max: 1}]}, regain);
  assert.deepEqual([full.ok, full.code], [false, "RESOURCE_FULL"]);
});

test("a restore of Hit Dice of any size gives back the largest spent first, within what is spent", () => {
  const veteran = actorSystem({pools: [{id: "hit-die.d6", value: 1, max: 4}, {id: "hit-die.d10", value: 1, max: 3}]});
  const none = {ok: true, updates: {}, payments: []};
  const regain = (system, restore) => withResourceRestores(system, none, [{resourceId: "hit-die", ...restore}]);
  assert.deepEqual(regain(veteran, {amount: 1}).updates, {"system.pools.1.value": 2});
  assert.deepEqual(regain(veteran, {amount: 3}).updates, {"system.pools.1.value": 3, "system.pools.0.value": 2});
  assert.deepEqual(regain(veteran, {amount: 99}).updates, {"system.pools.1.value": 3, "system.pools.0.value": 4});
  assert.deepEqual(withResourceRestores(veteran, none, [{resourceId: "hit-die", amount: 2}, {resourceId: "hit-die", amount: 2}]).updates,
    {"system.pools.1.value": 3, "system.pools.0.value": 3}, "a second one goes on from the first");
  const rested = actorSystem({pools: [{id: "hit-die.d8", value: 5, max: 5}]});
  assert.equal(regain(rested, {amount: 1, refuseWhenFull: true}).code, "RESOURCE_FULL");
  assert.equal(regain(rested, {amount: 1}).updates["system.pools.0.value"], 5);
  assert.deepEqual(regain(actorSystem({pools: []}), {amount: 1}).updates, {}, "a creature with no Hit Dice regains none");
});

test("movement rebased at commit is checked against its Speed again: a move or a lowered Speed since planning refuses it", () => {
  const walker = actorSystem({resources: {movement: {value: 30, max: 30, spent: 0}}});
  const move = createActorResourceMutationPlan(walker, {resources: [{resourceId: "economy.movement", amount: 20}]});
  assert.equal(move.ok, true, move.reason);
  const after = (value, spent, extra={}) => rebaseActorResourceMutationPlan({...walker, ...extra,
    resources: {...walker.resources, movement: {value, max: 30, spent}}}, move);
  assert.deepEqual(after(20, 10).updates, {"system.resources.movement.spent": 30}, "10 moved meanwhile: 20 more is its Speed");
  assert.deepEqual([after(15, 15).ok, after(15, 15).code], [false, "INSUFFICIENT_RESOURCE"], "15 moved meanwhile: 15 left");
  assert.deepEqual([after(10, 0).ok, after(10, 0).code], [false, "INSUFFICIENT_RESOURCE"], "its Speed lowered to 10, nothing moved");
});

test("an Action whose creature died within it (a reaction's blow, Deflect Attacks' Redirect) is still paid for; one spent meanwhile is not", () => {
  const attacker = actorSystem({resources: {action: {value: 1, max: 1, spent: 0}}});
  const attack = createActorResourceMutationPlan(attacker, {resources: [{resourceId: "economy.action", amount: 1}]});
  assert.equal(attack.ok, true, attack.reason);
  const after = action => rebaseActorResourceMutationPlan({...attacker, resources: {...attacker.resources, action}}, attack);
  assert.deepEqual(after({value: 0, max: 0, spent: 0}).updates, {"system.resources.action.spent": 1}, "dead: no Action left to it, none spent");
  assert.deepEqual([after({value: 0, max: 1, spent: 1}).ok, after({value: 0, max: 1, spent: 1}).code], [false, "INSUFFICIENT_RESOURCE"], "spent meanwhile");
});
