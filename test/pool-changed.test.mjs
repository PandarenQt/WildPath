import {test} from "node:test";
import assert from "node:assert/strict";
import {poolChanges, rebaseActorResourceMutationPlan, withResourceRestores} from "../module/resolvers/resource-resolver.mjs";
import {automationTriggers, createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {actionCompletedFollowUps, afterCountered, raiseActionPoolChanges} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

// Wave E B23: `pool.changed` (a pool's committed change or overfill) and identical Triggers answering once.

const spend = (resourceId, index, from, amount) => ({ok: true, updates: {[`system.pools.${index}.value`]: from - amount},
  payments: [{resourceId, actorResourceId: resourceId, path: `system.pools.${index}.value`, from, to: from - amount, amount}]});

test("poolChanges: a pool's own change, what its restores lost to the maximum, and nothing for other paths or no change", () => {
  assert.deepEqual(poolChanges(spend("wand", 0, 1, 1)), [{resourceId: "wand", change: -1, past: 0}], "the last charge");
  // A Staff of the Magi at 48 absorbing a 5th-level spell: 50, and 3 past it.
  const staff = {pools: [{id: "staff", value: 48, max: 50}]};
  const absorbed = withResourceRestores(staff, {ok: true, updates: {}, payments: []}, [{resourceId: "staff", amount: 5}]);
  assert.deepEqual(poolChanges(absorbed), [{resourceId: "staff", change: 2, past: 3}]);
  const full = withResourceRestores({pools: [{id: "staff", value: 50, max: 50}]}, {ok: true, updates: {}, payments: []},
    [{resourceId: "staff", amount: 2}]);
  assert.deepEqual(poolChanges(full), [{resourceId: "staff", change: 0, past: 2}], "a full pool's overfill still counts");
  // Rebased at its commit (another write took the staff to 49): its own change on what is there, the rest past.
  const rebased = rebaseActorResourceMutationPlan({pools: [{id: "staff", value: 49, max: 50}]}, absorbed);
  assert.deepEqual(poolChanges(rebased), [{resourceId: "staff", change: 1, past: 4}]);
  const action = {ok: true, updates: {"system.resources.action.spent": 1}, payments: [{resourceId: "action",
    path: "system.resources.action.spent", from: 0, to: 1, amount: 1}]};
  assert.deepEqual(poolChanges(action), [], "a built-in resource is no pool");
  assert.deepEqual(poolChanges({ok: true, payments: [{resourceId: "wand", path: "system.pools.0.value", from: 2, to: 2, amount: 0}]}), []);
  assert.deepEqual([poolChanges(null), poolChanges({ok: false, payments: spend("wand", 0, 1, 1).payments})], [[], []]);
});

/** A wand's last charge: d20-less here (a Scarab's), its Trigger copied onto each of its Action Items. */
const lastCharge = (resourceId="wand") => ({type: "Trigger", id: "wand-last-charge", data: {event: "pool.changed",
  triggerPredicate: {all: [{equals: {path: "event.data.resourceId", value: resourceId}}, {equals: {path: "event.data.to", value: 0}}]},
  action: {schemaVersion: 1, id: "action:wand-last-charge", label: "Last Charge", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, effects: [{id: "destroyed", type: "item", item: "granting", outcome: "destroy", appliesTo: "source"}]}}});
const actionItem = (id, rules, extra={}) => ({id, type: "action", name: id, system: {active: true, ruleElements: rules,
  definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}}}, ...extra});
const holder = (items, effects=[]) => ({id: "mage", uuid: "Actor.mage", items, effects, statuses: new Set(),
  system: {pools: [{id: "wand", value: 0, max: 7}]}, getDependentTokens: () => []});
const emptied = {type: "pool.changed", data: {resourceId: "wand", from: 1, to: 0, past: 0}};

test("identical Triggers on several Items answer once; another rule id, other data or an effect's answer apart (S11)", () => {
  // A Wand of Fear: its attack, Command and Fear each carry the same Trigger, as they carry its GrantResource.
  const wand = holder(["attack", "command", "fear"].map(id => actionItem(id, [lastCharge()])));
  const answering = automationTriggers(wand, emptied);
  assert.deepEqual(answering.map(entry => entry.id), ["automation:mage:attack:wand-last-charge"], "the first Item answers alone");
  const other = holder([actionItem("attack", [lastCharge()]), actionItem("staff", [lastCharge("staff")]),
    actionItem("copy", [{...lastCharge(), id: "another-rule"}])]);
  assert.deepEqual(automationTriggers(other, emptied).map(entry => entry.id),
    ["automation:mage:attack:wand-last-charge", "automation:mage:copy:another-rule"], "other data, another rule id: each its own");
  const effect = id => ({id, type: "effect", disabled: false, system: {ruleElements: [lastCharge()]}});
  assert.equal(automationTriggers(holder([], [effect("a"), effect("b")]), emptied).length, 2, "two effects (two casters') both answer");
  // A copy whose own Item fails its predicate leaves the next copy to answer.
  const attuned = rule => ({...rule, data: {...rule.data, triggerPredicate: {all: [rule.data.triggerPredicate,
    {equals: {path: "owner.system.attuned", value: true}}]}}});
  const unattuned = actionItem("first", [attuned(lastCharge())]);
  const worn = actionItem("second", [attuned(lastCharge())]);
  worn.system.attuned = true;
  assert.deepEqual(automationTriggers(holder([unattuned, worn]), emptied).map(entry => entry.id), ["automation:mage:second:wand-last-charge"]);
  // Two Action Items running themselves (no inline action): the same rule and data, but two Actions, so both answer.
  const self = {type: "Trigger", id: "aura", data: {event: "pool.changed"}};
  assert.deepEqual(automationTriggers(holder([actionItem("fire-aura", [self]), actionItem("frost-aura", [self])]), emptied)
    .map(entry => entry.runsFor.id), ["fire-aura", "frost-aura"]);
  // A "you can" copy its Item's Never skips leaves the next copy to answer.
  const optional = rule => ({...rule, data: {...rule.data, action: {...rule.data.action, configuration: [{id: "use"}]}}});
  const never = actionItem("never", [optional(lastCharge())], {flags: {wildpath: {reactionPolicy: "never"}}});
  assert.deepEqual(automationTriggers(holder([never, actionItem("ask", [optional(lastCharge())])]), emptied)
    .map(entry => [entry.runsFor.id, entry.policy]), [["never", "never"], ["ask", "matters"]]);
});

test("a completed Action's restore reads as committed: rebased on the pool then, so its overfill counts (pool.changed)", async () => {
  const {executeActionMutationTransaction} = await import("../module/resolvers/action-resolver.mjs");
  // A staff planned at 45 of 50 absorbing 5; another write took it to 47 before the commit: 47 to 50, 2 past.
  const staff = {id: "mage", uuid: "Actor.mage", system: {pools: [{id: "staff", value: 47, max: 50}]},
    async update(updates) { for ( const [path, value] of Object.entries(updates) ) this.system.pools[Number(path.split(".")[2])].value = value; }};
  const planned = withResourceRestores({pools: [{id: "staff", value: 45, max: 50}]}, {ok: true, updates: {}, payments: []},
    [{resourceId: "staff", amount: 5}]);
  const committed = await executeActionMutationTransaction({result: {mutationPlans: [{type: "resourcePayment", plan: planned}],
    context: {}}, actor: staff, targetActors: {}, snapshotActor: actor => structuredClone(actor.system)});
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.equal(staff.system.pools[0].value, 50);
  assert.deepEqual(poolChanges(committed.mutationPlans[0].plan), [{resourceId: "staff", change: 3, past: 2}]);
});

/** The GM's dispatcher (or a player's), each Action it runs recorded with its resolution id. */
function dispatcher(user="gm") {
  const runs = [];
  const resolveAction = async ({intent, action, item}) => ({ok: true, intent, action, item});
  const coordinator = {resolveAuthorityAction: async ({resolutionId, resolved, onComplete}) => {
    runs.push({resolutionId, action: resolved.action, item: resolved.item});
    onComplete({state: {status: "completed", id: resolutionId}});
    return {ok: true};
  }};
  return {runs, automation: createFoundryAutomationDispatcher({game: {user: {id: user}, users: {activeGM: {id: "gm"}, values: () => []}},
    coordinator, resolveAction, logger: {warn() {}}})};
}

test("raisePoolChanges: pool.changed with the pool's live value, keyed per payer and pool; once per key; the GM only", async () => {
  const items = ["attack", "fear"].map(id => actionItem(id, [lastCharge()]));
  const actor = holder(items);
  const {runs, automation} = dispatcher();
  // The plan says 2 to 1, but another write took a charge meanwhile: the wand is at 0 now, so `from` is 1.
  await automation.raisePoolChanges({actor, plans: [spend("wand", 0, 2, 1)], key: "zap:1"});
  assert.deepEqual(runs.map(run => [run.resolutionId, run.action.system.definition.id, run.item?.id]),
    [["automation:mage:attack:wand-last-charge:zap:1:pool:Actor.mage:wand", "action:wand-last-charge", "attack"]],
    "one run (its copies answer once), for the Item it is on (where its destroy row finds the wand)");
  // A Dwindling Charm's "falls to 2 or fewer" reads `to`, a Battery Staff's overfill `past`: the data as documented.
  const seen = [];
  const watcher = {...holder([]), system: {pools: [{id: "charm", value: 2, max: 5}]}, items: [actionItem("charm", [{type: "Trigger",
    id: "dwindle", data: {event: "pool.changed", triggerPredicate: {atMost: {path: "event.data.to", value: 2}},
      action: {schemaVersion: 1, id: "action:dwindle", label: "Dwindle", costs: {allOf: []}}}}])]};
  const charm = dispatcher();
  await charm.automation.raisePoolChanges({actor: watcher, plans: [spend("charm", 0, 3, 1)], key: "use:2"});
  seen.push(...charm.runs.map(run => run.resolutionId));
  await charm.automation.raisePoolChanges({actor: watcher, plans: [{ok: true, payments: [{resourceId: "charm",
    path: "system.pools.0.value", from: 2, to: 2, amount: 0}]}], key: "use:3"});
  assert.deepEqual(seen, ["automation:mage:charm:dwindle:use:2:pool:Actor.mage:charm"], "a pool left as it was raises nothing");
  assert.equal(charm.runs.length, 1);
  // Another payer's pool names that payer; a pool it no longer has is skipped.
  const none = dispatcher();
  await none.automation.raisePoolChanges({actor: holder(items), plans: [spend("gone", 3, 1, 1)], key: "use:4"});
  assert.equal(none.runs.length, 0);
  const player = dispatcher("player");
  assert.deepEqual(await player.automation.raisePoolChanges({actor, plans: [spend("wand", 0, 1, 1)], key: "zap:1"}), []);
  assert.equal(player.runs.length, 0, "only the active GM");
});

test("raiseActionPoolChanges: a completed resolution's payments by payer, its own creature on its Token, a test offer's bearer apart", async () => {
  const raised = [];
  const automation = {raisePoolChanges: async options => { raised.push(options); return [options.key]; }};
  const actor = {uuid: "Actor.mage"};
  const bearer = {uuid: "Actor.cleric"};
  const token = {id: "mage-token"};
  const fromUuid = async uuid => ({"Actor.cleric": bearer, "Scene.s.Token.m": token})[uuid] ?? null;
  const state = {id: "zap:1", source: {actorRef: "Actor.mage", tokenRef: "Scene.s.Token.m"}, mutationPlans: [
    {type: "resourcePayment", plan: spend("wand", 0, 1, 1)},
    {type: "resourcePayment", plan: spend("bardic", 1, 3, 1), payerRef: "Actor.cleric"},
    {type: "resourcePayment", plan: {ok: true, payments: [{resourceId: "action", path: "system.resources.action.spent", from: 0, to: 1}]}},
    {type: "durabilityDamage", plan: spend("wand", 0, 1, 1)}]};
  const ran = await raiseActionPoolChanges({resolutionId: "zap:1", options: {actor}, state, initiatorUserId: "player"}, {automation, fromUuid});
  assert.deepEqual(ran, ["zap:1", "zap:1"]);
  assert.deepEqual(raised.map(({actor: payer, token: at, plans, key, initiatorUserId}) => [payer.uuid, at?.id ?? null,
    plans.map(plan => plan.payments[0].resourceId), key, initiatorUserId]),
  [["Actor.mage", "mage-token", ["wand"], "zap:1", "player"], ["Actor.cleric", null, ["bardic"], "zap:1", "player"]]);
  // A reaction child has no options: its creature is its source's (Spell Absorption refilling its staff).
  raised.length = 0;
  const child = {id: "absorb:1", source: {actorRef: "Actor.cleric"}, mutationPlans: [{type: "resourcePayment", plan: spend("staff", 0, 3, 1)}]};
  await raiseActionPoolChanges({resolutionId: "absorb:1", state: child}, {automation, fromUuid});
  assert.deepEqual(raised.map(entry => [entry.actor, entry.key]), [[bearer, "absorb:1"]]);
  assert.equal(raiseActionPoolChanges({state: {mutationPlans: [{type: "resourcePayment",
    plan: {ok: true, payments: []}}]}}, {automation, fromUuid}), null, "no pool changed");
});

test("a completed Action's pool.changed Triggers hold its creature (holdUntil) until they have run; none without a pool change", async () => {
  let release;
  const running = new Promise(resolve => { release = resolve; });
  const automation = {dispatch: async () => [], raisePoolChanges: async () => { await running; return ["ran"]; }};
  const event = plans => ({resolutionId: "zap:1", options: {actor: {id: "mage", uuid: "Actor.mage"}},
    state: {id: "zap:1", actionDefinition: {id: "action:zap", tags: []}, source: {}, mutationPlans: plans}});
  const followed = actionCompletedFollowUps(event([{type: "resourcePayment", plan: spend("wand", 0, 1, 1)}]),
    {automation, fromUuid: async () => null, onError: error => { throw error; }});
  let settled = false;
  followed.holdUntil.then(() => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(settled, false, "held while its Trigger runs");
  release();
  assert.deepEqual(await followed.holdUntil, ["ran"]);
  const plain = actionCompletedFollowUps(event([]), {automation, fromUuid: async () => null});
  assert.equal(plain.holdUntil, undefined);
  await Promise.all([followed.reported, plain.reported]);
});

test("a counter that wastes raises pool.changed for the pools it spends; one that wastes nothing raises none", async () => {
  globalThis.ChatMessage = {create: async () => null};
  try {
    const raised = [];
    const automation = {raisePoolChanges: async options => { raised.push(options); return []; }};
    const system = {resources: {action: {value: 1, max: 1, spent: 0}}, pools: [{id: "wand", value: 1, max: 7}]};
    const actor = {name: "Mage", uuid: "Actor.mage", system, toObject: () => ({system: structuredClone(system)}), update: async () => null};
    const state = wastes => ({id: "fireball:1", warnings: [{code: "COUNTERED", reason: "", data: {directive: {data: wastes ? {wastes: true} : {}}}}],
      actionDefinition: {label: "Fireball", tags: ["spell"], costs: {allOf: [{capability: "action", amount: 1}, {capability: "wand", amount: 1}]}}});
    await afterCountered({resolutionId: "fireball:1", options: {actor}, state: state(true)}, {game: {}, automation});
    assert.deepEqual(raised.map(({actor: payer, key, plans}) => [payer, key, poolChanges(plans[0])]),
      [[actor, "fireball:1", [{resourceId: "wand", change: -1, past: 0}]]]);
    await afterCountered({resolutionId: "fireball:2", options: {actor}, state: state(false)}, {game: {}, automation});
    assert.equal(raised.length, 1, "its Action only: no pool");
  } finally {
    delete globalThis.ChatMessage;
  }
});

test("a ward spent by damage raises pool.changed on its own creature, once with a payment from the same pool", async () => {
  const raised = [];
  const automation = {raisePoolChanges: async options => { raised.push([options.actor.uuid, options.key, options.plans.flatMap(poolChanges)]); return []; }};
  const actor = {uuid: "Actor.striker"};
  const warded = {uuid: "Scene.s.Token.w.Actor.w"};
  const fromUuid = async uuid => ({[warded.uuid]: warded, [actor.uuid]: actor})[uuid] ?? null;
  const absorbed = (from, to, target) => ({type: "durabilityAbsorption", target, plan: {ok: true, type: "damage", resourceId: "shell",
    path: "system.pools.0.value", from, to, amount: from - to, overheal: 0, updates: {"system.pools.0.value": to}}});
  const health = {type: "durabilityDamage", target: {actorRef: warded.uuid}, plan: {ok: true, type: "damage", resourceId: "health",
    path: "system.resources.health.value", from: 9, to: 4, amount: 5, updates: {}}};
  // Two darts, the first on it by its Token's ref, both on one ward.
  const state = {id: "darts:1", source: {actorRef: actor.uuid}, mutationPlans: [health, absorbed(5, 2, {tokenId: "w", actorRef: warded.uuid}),
    absorbed(2, 0, {tokenId: "w", actorRef: warded.uuid})]};
  const expected = [[warded.uuid, "darts:1", [{resourceId: "shell", change: -3, past: 0}, {resourceId: "shell", change: -2, past: 0}]]];
  // Nothing of its own creature's to wait for: the warded one's run goes on apart.
  const apart = () => new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(raiseActionPoolChanges({resolutionId: "darts:1", options: {actor, targetActors: {"token:w": warded}}, state}, {automation, fromUuid}), null);
  await apart();
  assert.deepEqual(raised.splice(0), expected);
  // A reaction child has no target Actors.
  raiseActionPoolChanges({resolutionId: "darts:1", state}, {automation, fromUuid});
  await apart();
  assert.deepEqual(raised.splice(0), expected);
  // Its own damage on its own ward, which it also paid from: one raise for both.
  await raiseActionPoolChanges({resolutionId: "self:1", options: {actor}, state: {source: {actorRef: actor.uuid}, mutationPlans: [
    {type: "resourcePayment", plan: spend("shell", 0, 5, 1)}, absorbed(4, 0, {actorRef: actor.uuid})]}}, {automation, fromUuid});
  assert.deepEqual(raised.splice(0), [[actor.uuid, "self:1", [{resourceId: "shell", change: -1, past: 0}, {resourceId: "shell", change: -4, past: 0}]]]);
  // Healing a pool past its maximum reads as a restore's overfill.
  assert.deepEqual(poolChanges({ok: true, type: "healing", resourceId: "shell", path: "system.pools.0.value", from: 3, to: 5, overheal: 2}),
    [{resourceId: "shell", change: 2, past: 2}]);
});

test("charges an item row gives back join its Action's own payment in one pool.changed", async () => {
  const {applyItemOutcomes} = await import("../module/adapters/foundry-v14-item-outcomes.mjs");
  const written = [];
  const actor = {uuid: "Actor.mage", system: {pools: [{id: "rod", value: 0, max: 5}]}, updatePools: async values => written.push(values)};
  const rod = {id: "rod", type: "action", name: "Rod", actor, system: {ruleElements: [{id: "rod-uses", type: "GrantResource", data: {resourceId: "rod"}}]}, flags: {}};
  actor.items = Object.assign([rod], {get: id => (id === "rod" ? rod : undefined)});
  const recharged = [];
  await applyItemOutcomes({options: {actor, action: {id: "rod"}}, state: {results: {itemOutcomes: [{item: "granting", outcome: "recharge", source: true, amount: 7}]}}},
    {fromUuid: async () => null, game: {users: []}, recharged});
  assert.deepEqual([written, recharged.flatMap(poolChanges)], [[{rod: 5}], [{resourceId: "rod", change: 5, past: 2}]]);
  const raised = [];
  await raiseActionPoolChanges({resolutionId: "rod:1", options: {actor}, recharged, state: {source: {}, mutationPlans: [
    {type: "resourcePayment", plan: spend("rod", 0, 1, 1)}]}},
  {automation: {raisePoolChanges: async options => { raised.push([options.actor.uuid, options.plans.flatMap(poolChanges).map(entry => entry.change)]); return []; }},
    fromUuid: async () => null});
  assert.deepEqual(raised, [["Actor.mage", [-1, 5]]]);
});

test("a creature's ward Trigger waiting on a prompt holds neither the creature that hit it nor that one's own Trigger", async () => {
  const started = [];
  const never = new Promise(() => {});
  const automation = {dispatch: async () => [], raisePoolChanges: async ({actor}) => {
    started.push(actor.uuid);
    return (actor.uuid === "Actor.warded") ? never : ["ran"];
  }};
  const warded = {uuid: "Actor.warded"};
  const absorbed = {type: "durabilityAbsorption", target: {tokenId: "w", actorRef: warded.uuid}, plan: {ok: true, type: "damage", resourceId: "shell",
    path: "system.pools.0.value", from: 2, to: 0, amount: 2, overheal: 0}};
  const run = mutationPlans => actionCompletedFollowUps({resolutionId: "zap:2", options: {actor: {id: "mage", uuid: "Actor.mage"}, targetActors: {"token:w": warded}},
    state: {id: "zap:2", actionDefinition: {id: "action:zap", tags: []}, source: {}, mutationPlans}}, {automation, fromUuid: async () => null});
  const both = run([absorbed, {type: "resourcePayment", plan: spend("wand", 0, 1, 1)}]);
  assert.deepEqual(await Promise.race([both.holdUntil, new Promise(resolve => setTimeout(resolve, 20, "held"))]), ["ran"]);
  assert.deepEqual(started.splice(0).sort(), ["Actor.mage", "Actor.warded"]);
  assert.equal(run([absorbed]).holdUntil, undefined, "nothing of its own to wait for");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(started, ["Actor.warded"]);
});
