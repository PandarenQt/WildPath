import {test} from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to import and run the real Actor class's update guard; no Foundry schema emulation.
const path = key => key.split(".");
globalThis.Actor = class { async _preUpdate() { return undefined; } _onUpdate() {} };
globalThis.foundry = {
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {escapeHTML: String,
    randomID: () => "id",
    isEmpty: value => Object.keys(value).length === 0,
    getProperty: (object, key) => path(key).reduce((node, part) => node?.[part], object),
    setProperty: (object, key, value) => {
      const parts = path(key);
      const last = parts.pop();
      parts.reduce((node, part) => (node[part] ??= {}), object)[last] = value;
      return true;
    }
  }
};
const told = [];
globalThis.ui = {notifications: {info: message => told.push(message)}};
globalThis.game = {user: {id: "me"}, i18n: {format: key => key}};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const creature = caps => Object.assign(Object.create(WildPathActor.prototype), {name: "Swarm of Rats",
  system: {resources: {health: {value: 10, max: 24, temp: 0}}, resourceCaps: caps}});

test("a creature that can't regain Hit Points or gain Temporary Hit Points (a swarm) keeps them where they are", async () => {
  const swarm = creature({healing: 0, temporaryHealth: 0});
  const changes = {system: {resources: {health: {value: 18, temp: 5}}}};
  await swarm._preUpdate(changes, {}, {});
  assert.deepEqual(changes.system.resources.health, {value: 10, temp: 0});
  assert.deepEqual(told.splice(0), ["WILDPATH.NOTIFY.NoHealing", "WILDPATH.NOTIFY.NoTemporaryHealth"]);
  const hurt = {system: {resources: {health: {value: 4}}}};
  await swarm._preUpdate(hurt, {}, {});
  assert.equal(hurt.system.resources.health.value, 4, "damage still lands");

  // Chill Touch caps healing only: Temporary Hit Points are still gained.
  const chilled = creature({healing: 0});
  const shielded = {system: {resources: {health: {temp: 5}}}};
  await chilled._preUpdate(shielded, {}, {});
  assert.equal(shielded.system.resources.health.temp, 5);
});

test("healing.received.multiplier scales the healing a creature gets, by what it comes from, and halves the whole of a large one", async () => {
  const cursed = (value, tagsAny=null, factor=0.5) => Object.assign(creature({}), {system: {resources: {health: {value, max: 24, temp: 0}}, resourceCaps: {}},
    toObject: () => ({system: {pools: []}}),
    getStatistic: (domain, {tags=[]}={}) => ({applied: ((domain === "healing.received.multiplier") && (!tagsAny || tagsAny.some(tag => tags.includes(tag))))
      ? [{domains: [domain], value: factor}] : []})});
  const after = async (actor, value, healing) => {
    const changes = {system: {resources: {health: {value}}}};
    await actor._preUpdate(changes, healing ? {wildpath: {healing}} : {}, {});
    return changes.system.resources.health.value;
  };
  assert.equal(await after(cursed(4), 13), 8, "9 becomes 4, rounded down");
  assert.equal(await after(cursed(4), 24, {tags: [], amount: 60}), 24, "half of 60 still fills it");
  assert.equal(await after(cursed(4), 24, {tags: [], amount: 22}), 15, "not half of the 20 it lacked");
  assert.equal(await after(cursed(4, ["magical"]), 12, {tags: ["spell", "magical"], amount: 8}), 8);
  assert.equal(await after(cursed(4, ["magical"]), 12, {tags: ["medicine"], amount: 8}), 12, "limited to magic: other healing is whole");
  assert.equal(await after(cursed(4, null, 2), 9), 14, "raised");
  assert.equal(await after(cursed(4, null, 2), 20), 24, "never past its maximum");
  assert.equal(await after(cursed(4, null, 0), 9), 4, "none");
  assert.equal(await after(cursed(10), 3), 3, "damage is no healing");
});

test("each target of a healing Action is planned with the Action's tags", async () => {
  const {planStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const tagsOf = tags => {
    const definition = {schemaVersion: 1, id: "action:mend", label: "Mend", tags, costs: {allOf: []}, targeting: {type: "multiple", required: true, count: 2},
      healing: [{id: "mend", expression: {type: "constant", value: 9}}]};
    const hurt = {resources: {health: {value: 4, max: 24, temp: 0}}, pools: []};
    const {state} = planStagedActionResolution({id: "resolution:mend", actorSystem: hurt, action: {id: definition.id, type: "action", name: "Mend", system: {definition}},
      source: {actorId: "ana"}, targeting: {required: true, candidates: ["orc", "wolf"].map(id => ({id, target: {id, actorId: id, tokenId: `t-${id}`}, actor: {id}, kind: "creature"}))},
      durability: {targetSystems: {"t-orc": hurt, "t-wolf": hurt}}});
    return state.mutationPlans.filter(entry => entry.type === "durabilityHealing").map(entry => entry.plan.metadata.healingTags);
  };
  assert.deepEqual(tagsOf(["spell"]), [["spell", "magical"], ["spell", "magical"]]);
  assert.deepEqual(tagsOf(["medicine"]), [["medicine"], ["medicine"]]);
});

test("an Action's healing tells the creature it heals its tags and whole amount, rebased on its Hit Points then", async () => {
  const {commitActorDurabilityMutationPlan, createActorHealingMutationPlan, rebaseActorDurabilityMutationPlan} = await import("../module/resolvers/durability-resolver.mjs");
  const hurt = value => ({resources: {health: {value, max: 24, temp: 0}}});
  const plan = createActorHealingMutationPlan(hurt(20), {healingResult: {total: 12, byHealingType: {healing: 12}}, metadata: {healingTags: ["spell", "magical"]}});
  const written = [];
  const persistencePort = {updateActor: async write => { written.push(write.operation?.wildpath?.healing); return {ok: true}; }};
  await commitActorDurabilityMutationPlan({id: "a"}, plan, {persistencePort});
  await commitActorDurabilityMutationPlan({id: "a"}, rebaseActorDurabilityMutationPlan(hurt(10), plan), {persistencePort});
  assert.deepEqual(written, [{tags: ["spell", "magical"], amount: 12}, {tags: ["spell", "magical"], amount: 12}]);
});

/** A creature whose update runs the real guard, then writes what it kept. */
function updatable(caps, health) {
  const actor = creature(caps);
  actor.system.resources.health = {...health};
  actor.update = async function(updates, operation) {
    const changes = {};
    for ( const [key, value] of Object.entries(updates) ) foundry.utils.setProperty(changes, key, value);
    await this._preUpdate(changes, operation, {});
    for ( const key of Object.keys(updates) ) foundry.utils.setProperty(this, key, foundry.utils.getProperty(changes, key));
    return this;
  };
  return actor;
}

/** Its damage committed through the real target commit, then rolled back by a later write that fails. */
async function damageRolledBack(actor, amount) {
  const {prepareTargetMutationCommitOperations} = await import("../module/resolvers/target-mutation-commit-resolver.mjs");
  const {executeResolutionTransaction} = await import("../module/resolvers/resolution-transaction-resolver.mjs");
  const {createActorDamageMutationPlan} = await import("../module/resolvers/durability-resolver.mjs");
  const prepared = prepareTargetMutationCommitOperations({authority: true, targetActors: {"actor:victim": actor},
    snapshotActor: target => structuredClone(target.system),
    mutationPlans: [{type: "durabilityDamage", targetRef: "actor:victim", target: {id: "victim", actorId: "victim"},
      plan: createActorDamageMutationPlan(structuredClone(actor.system), {amount})}]});
  const failing = {id: "source:0:resourcePayment", type: "resourcePayment", commit: async () => false};
  return executeResolutionTransaction({operations: [...prepared.operations, failing]});
}

test("a rolled-back damage commit restores Hit Points a creature can't regain: an undo is not healing", async () => {
  const chilled = updatable({healing: 0}, {value: 10, max: 24, temp: 0});
  const result = await damageRolledBack(chilled, 6);
  assert.equal(result.rolledBack, true);
  assert.equal(chilled.system.resources.health.value, 10);
  // A swarm's Temporary Hit Points lost to the damage come back too.
  const swarm = updatable({healing: 0, temporaryHealth: 0}, {value: 10, max: 24, temp: 3});
  await damageRolledBack(swarm, 5);
  assert.deepEqual(swarm.system.resources.health, {value: 10, max: 24, temp: 3});
  assert.deepEqual(told.splice(0), [], "no refusal is announced");
  // Healing outside a rollback is still refused.
  const healed = {system: {resources: {health: {value: 20}}}};
  await chilled._preUpdate(healed, {}, {});
  assert.equal(healed.system.resources.health.value, 10);
  told.splice(0);
});

/** A creature whose `healing.received` Modifiers are `applied` (WildPathActor#receiveHealing), with one pool. */
function receiving(applied, {value=10, pool=1}={}) {
  const actor = creature({});
  actor.system.resources.health.value = value;
  actor.getStatistic = domain => ({applied: (domain === "healing.received") ? applied : []});
  actor.toObject = () => ({system: {pools: [{id: "boon", value: pool, max: 1}, {id: "other", value: 2, max: 2}]}});
  actor.getDependentTokens = () => [{id: "boon-token", parent: {id: "scene"}}];
  return actor;
}
/** A started combat in `round` at `turn`, its creature's Combatant at `at` in the turn order (none at -1). */
const fighting = (at, {round=1, turn=0}={}) => {
  const turns = [{id: "first"}, {id: "second"}];
  const combatants = at < 0 ? [] : [{id: turns[at].id, tokenId: "boon-token", sceneId: "scene",
    flags: {wildpath: {turnStarted: (at <= turn) ? round : round - 1}}}];
  game.combats = [{id: "combat", started: true, round, turn, combatants, turns}];
};
const boon = (value, fromPool="boon") => ({value, metadata: fromPool ? {fromPool} : {}});
const heal = async (actor, to, options={}) => {
  const changes = {system: {resources: {health: {value: to}}}};
  await actor._preUpdate(changes, options, {});
  return changes;
};

test("healing a creature receives adds its healing.received Modifiers, within its maximum, spending a pool only once it has had a turn in combat", async () => {
  fighting(0);
  try {
    const healed = await heal(receiving([boon(3)]), 15);
    assert.equal(healed.system.resources.health.value, 18, "Fortitude +3 on top");
    assert.deepEqual(healed.system.pools, [{id: "boon", value: 0, max: 1}, {id: "other", value: 2, max: 2}], "its use is spent");
    // Once that write lands its pool raises pool.changed; a write that spends none raises nothing.
    const {poolChanges} = await import("../module/resolvers/resource-resolver.mjs");
    const raised = [];
    game.wildpath = {automation: {raisePoolChanges: async ({plans, key}) => { raised.push([key, plans.flatMap(poolChanges)]); }}};
    for ( const pool of [1, 0] ) {
      const options = {};
      const actor = receiving([boon(3)], {pool});
      actor._onUpdate(await heal(actor, 15, options), options, "gm");
    }
    // One write to several creatures shares its options: only the one that spent its use raises it.
    const shared = {};
    const both = [receiving([boon(3)]), receiving([], {pool: 0})].map((actor, index) => Object.assign(actor, {uuid: `Actor.${index}`}));
    const changes = [];
    for ( const actor of both ) changes.push(await heal(actor, 15, shared));
    const owners = [];
    game.wildpath.automation.raisePoolChanges = async ({actor}) => { owners.push(actor.uuid); };
    both.forEach((actor, index) => actor._onUpdate(changes[index], shared, "gm"));
    assert.deepEqual(owners, ["Actor.0"]);
    delete game.wildpath;
    assert.deepEqual(raised, [["healing:id", [{resourceId: "boon", change: -1, past: 0}]]]);
    // Its pool spent this turn: nothing more until it refills.
    const spent = await heal(receiving([boon(3)], {pool: 0}), 15);
    assert.deepEqual(spent, {system: {resources: {health: {value: 15}}}});
    // Within the maximum; at the maximum already, nothing is added and nothing spent.
    assert.equal((await heal(receiving([boon(3)]), 23)).system.resources.health.value, 24);
    assert.deepEqual(await heal(receiving([boon(3)]), 24), {system: {resources: {health: {value: 24}}}});
    // One without a pool always counts; a penalty never takes back more than was healed.
    assert.deepEqual(await heal(receiving([boon(2, null)]), 15), {system: {resources: {health: {value: 17}}}});
    assert.equal((await heal(receiving([boon(-9, null)]), 15)).system.resources.health.value, 10);
    // Damage, a write that is no healing and a rollback get nothing.
    assert.deepEqual(await heal(receiving([boon(3)]), 6), {system: {resources: {health: {value: 6}}}});
    assert.deepEqual(await heal(receiving([boon(3)]), 15, {wildpath: {notHealing: true}}), {system: {resources: {health: {value: 15}}}});
    assert.deepEqual(await heal(receiving([boon(3)]), 15, {wildpath: {rollback: true}}), {system: {resources: {health: {value: 15}}}});
    // Before its first turn in a combat its pool, maybe still spent from the last one, is never used up; nor in a
    // combat it has no Combatant in. From round 2 it has had its turn.
    const stale = {system: {resources: {health: {value: 18}}}};
    fighting(1);
    assert.deepEqual(await heal(receiving([boon(3)], {pool: 0}), 15), stale, "round 1, its turn still to come");
    assert.deepEqual(await heal(receiving([boon(3)]), 15), stale, "nothing spent before its turn");
    fighting(-1);
    assert.deepEqual(await heal(receiving([boon(3)], {pool: 0}), 15), stale, "no Combatant");
    fighting(1, {round: 2});
    assert.deepEqual(await heal(receiving([boon(3)], {pool: 0}), 15), {system: {resources: {health: {value: 15}}}}, "round 2");
  } finally {
    delete game.combats;
  }
  // Outside combat its pool is never used up.
  assert.deepEqual(await heal(receiving([boon(3)], {pool: 0}), 15), {system: {resources: {health: {value: 18}}}});
  // A creature that can't regain Hit Points gains none of it.
  const chilled = receiving([boon(3)]);
  chilled.system.resourceCaps = {healing: 0};
  assert.equal((await heal(chilled, 15)).system.resources.health.value, 10);
  told.splice(0);
});

test("a dice healing.received Modifier is rolled and added, at its highest under Beacon of Hope, and a rest's Hit Dice read healing.received.hitDie", async () => {
  const asked = [];
  const posted = [];
  globalThis.foundry.utils.randomID = () => "id";
  globalThis.ChatMessage = {getSpeaker: () => ({})};
  globalThis.Roll = class { static fromData(data) { return {...data, toMessage: async message => { posted.push(message.flavor); }}; } };
  game.wildpath = {requestRoll: async request => { asked.push(request.formula); return {total: 5, raw: {foundryRoll: {formula: request.formula}}}; }};
  const meal = {value: 0, label: "Meal", dice: {number: 1, faces: 8, sign: 1}, valueExpression: {type: "dice", number: 1, faces: 8}, metadata: {}};
  const fed = (outcomes=[]) => Object.assign(receiving([]), {getRollOutcomes: () => outcomes,
    // Its meal counts only on a rest's Hit Dice: `healing.received.hitDie`.
    getStatistic: domain => ({applied: [domain].flat().includes("healing.received.hitDie") ? [meal] : []})});
  try {
    assert.equal((await heal(fed(), 15, {wildpath: {hitDice: true}})).system.resources.health.value, 20, "15 + a rolled 5");
    assert.deepEqual([asked, posted], [["1d8"], ["WILDPATH.ROLL.Whose"]], "rolled by the dice policy and shown");
    assert.equal((await heal(fed(), 15)).system.resources.health.value, 15, "any other healing reads healing.received alone");
    assert.equal((await heal(fed([{outcome: "maximum"}]), 15, {wildpath: {hitDice: true}})).system.resources.health.value, 23,
      "at its highest under maximum, unrolled");
    assert.equal(asked.length, 1);
    // Closed unrolled, it adds nothing.
    game.wildpath.requestRoll = async () => null;
    assert.equal((await heal(fed(), 15, {wildpath: {hitDice: true}})).system.resources.health.value, 15);
  } finally {
    delete game.wildpath;
  }
});

test("Hit Points regained outside an Action raise healing.received once written; an Action's, a rollback's and no healing do not", async () => {
  const raised = [];
  game.wildpath = {automation: {dispatch: async (type, event) => { raised.push([type, event.key, event.data]); }}};
  try {
    const write = async (to, operation, more={}) => {
      const actor = Object.assign(receiving([boon(3, null)]), {uuid: "Actor.a", ...more});
      const options = {wildpath: {...operation}};
      actor._onUpdate(await heal(actor, to, options), options, "me");
      return raised.splice(0);
    };
    assert.deepEqual(await write(15, {hitDice: true}), [["healing.received", "write:healed:id", {amount: 5, overheal: 0, self: true, healer: null, hitDice: true}]]);
    assert.deepEqual((await write(15, {})).map(([, , data]) => data), [{amount: 8, overheal: 0, self: false, healer: null}], "an edit or a rest, its bonus too");
    // An Action's own is told once it has completed (reportHealed).
    for ( const operation of [{endsAfterCommit: true}, {notHealing: true}, {rollback: true}] ) assert.deepEqual(await write(15, {...operation}), [], JSON.stringify(operation));
    assert.deepEqual(await write(4, {}), [], "damage");
  } finally { delete game.wildpath; }
});

test("healing.received.ceiling keeps healing from passing a share of the maximum, by its Hit Points and the healing's tags then", async () => {
  const {ruleIssues} = await import("../module/helpers/rule-builder.mjs");
  const rule = (value, more={}) => ({schemaVersion: 1, id: "blight", type: "Modifier", data: {domains: ["healing.received.ceiling"], value}, ...more});
  const blighted = (value, rules, factor=1) => {
    const actor = receiving([], {value});
    actor.system.resources.health.max = 25;
    const read = actor.getStatistic;
    actor.getStatistic = (domain, {tags=[]}={}) => ((domain === "healing.received.ceiling")
      ? new WildPathStatistic(domain, modifiersFromRuleElements({ruleElements: rules, domain, context: {tags, actorSystem: actor.system}}).modifiers
        .map(modifier => new WildPathModifier(modifier)), {context: {tags, actorSystem: actor.system}})
      : (domain === "healing.received.multiplier") ? {applied: [{domains: [domain], value: factor}]} : read(domain));
    return actor;
  };
  const {modifiersFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const {WildPathStatistic, WildPathModifier} = await import("../module/helpers/modifiers.mjs");
  const after = async (actor, to, options) => (await heal(actor, to, options)).system.resources.health.value;
  told.splice(0);
  assert.equal(await after(blighted(4, [rule(0.5)]), 20), 12, "half of 25, rounded down");
  assert.deepEqual(told.splice(0), ["WILDPATH.NOTIFY.HealingCeiling"]);
  assert.equal(await after(blighted(4, [rule(0.5)]), 11), 11);
  const less = blighted(4, [rule(0.5)]), read = less.getStatistic;
  less.getStatistic = (domain, options) => ((domain === "healing.received") ? {applied: [boon(-5, null)]} : read(domain, options));
  assert.equal(await after(less, 14), 9, "10 healed less 5, not the ceiling");
  assert.deepEqual(told.splice(0), []);
  assert.equal(await after(blighted(18, [rule(0.5)]), 22), 18, "what it already has stays");
  assert.equal(await after(blighted(4, [rule(0.5), rule(0.2, {id: "rot"})]), 20), 5, "the lowest");
  assert.equal(await after(blighted(4, [rule(0.5)], 0.5), 25, {wildpath: {healing: {tags: [], amount: 40}}}), 12, "half of the 40, then held");
  assert.equal(await after(blighted(18, [rule(0.5, {predicate: {bloodied: true}})]), 22), 22, "not Bloodied");
  assert.equal(await after(blighted(4, [rule(0.5, {predicate: {tagsAny: ["magical"]}})]), 20, {wildpath: {healing: {tags: ["medicine"], amount: 16}}}), 20);
  assert.equal(await after(blighted(4, [rule(0.5)]), 20, {wildpath: {notHealing: true}}), 20, "gained with its maximum");
  assert.equal(await after(blighted(4, [rule(0.5)]), 2), 2, "damage");
  told.splice(0);
  assert.deepEqual([rule(0.5), rule(1), rule(0), rule(50)].map(each => ruleIssues([each]).length), [0, 0, 1, 1]);
});

test("temporaryHealth.received adds to any Temporary Hit Points a creature is given, before they are compared with its own", async () => {
  const {createActorHealingMutationPlan, rebaseActorDurabilityMutationPlan} = await import("../module/resolvers/durability-resolver.mjs");
  const {foundryActorSystemSnapshot} = await import("../module/adapters/foundry-v14-actor-system-adapter.mjs");
  const system = temp => ({resources: {health: {value: 10, max: 24, temp}}});
  const snapshot = (temp, more) => foundryActorSystemSnapshot({system: system(temp), toObject: () => ({system: system(temp)}),
    getStatistic: domain => ({totalModifier: (domain === "temporaryHealth.received") ? more : 0, applied: []})});
  const give = (amount, type="temporary") => ({healingResult: {total: amount, byHealingType: {[type]: amount}}});
  const to = (temp, more, amount, type) => createActorHealingMutationPlan(snapshot(temp, more), give(amount, type)).temporary?.to ?? null;
  assert.deepEqual([to(0, 3, 5), to(0, 0, 5), to(6, 3, 5), to(6, 0, 5), to(0, -9, 5), to(0, 3, 5, "healing")], [8, 5, 8, null, null, null]);
  assert.equal(Object.hasOwn(snapshot(0, 0), "temporaryHealthReceived"), false);
  const plan = createActorHealingMutationPlan(snapshot(9, 3), give(5));
  assert.equal(plan.temporary, undefined, "it has more");
  assert.equal(rebaseActorDurabilityMutationPlan(snapshot(2, 3), plan).temporary.to, 8, "lost since: the whole 8 is given");
  assert.equal(plan.to, 10, "no Hit Points");
});
