import {createFoundryV14DocumentPersistenceAdapter, foldArrayElementUpdates} from "../module/adapters/foundry-v14-persistence-adapter.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {srdItem} from "./fixtures/packed.mjs";
import {setGlobals, restoreGlobals} from "./fixtures/restore-globals.mjs";

// Only the globals needed to import the real Actor class; no Foundry schema emulation.
globalThis.Actor = class {};
globalThis.foundry = {
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0, randomID: () => "abc", escapeHTML: String}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {answerRollLocally} = await import("../module/resolvers/multiplayer-action-coordinator.mjs");
const {createFoundryDigitalRollProvider} = await import("../module/adapters/foundry-digital-roll-provider.mjs");

function fixture({recovery="shortRest", rejectUpdate=false}={}) {
  const source = {system: {
    resources: {action: {base: 1, bonus: 0, max: 1, value: 1, recovery}},
    pools: [
      {id: "first", label: "Reserve", base: 2, bonus: 0, max: 0, value: 2, recovery: "none"},
      {id: "target", label: "Focus", base: 6, bonus: 1, max: 0, value: 6, recovery},
      {id: "second", label: "Resolve", base: 4, bonus: 0, max: 0, value: 3, recovery}
    ]
  }};
  const calls = [];
  const prepared = () => ({...structuredClone(source.system), pools: source.system.pools.map(pool => ({
    ...pool, max: pool.base + pool.bonus + 2, modifierBonus: 2
  })), getResource(id) {return this.resources[id] ?? this.pools.find(pool => pool.id === id) ?? null;}});
  const actor = Object.assign(new WildPathActor(), {
    id: "resource-fixture", uuid: "Actor.resource-fixture", effects: [], isOwner: true,
    system: prepared(),
    toObject(sourceOnly) {
      assert.equal(sourceOnly, true, "Resource persistence must request detached source data");
      return structuredClone(source);
    },
    async update(updates) {
      // V14 ArrayFields are replaced as complete leaf values. A permissive dot-path setter
      // would hide the defect. Reject that shape instead of pretending to emulate cleaning.
      assert.ok(!Object.keys(updates).some(path => path.startsWith("system.pools.")),
        "ArrayField element paths are not partial persistence updates");
      calls.push(structuredClone(updates));
      if (rejectUpdate) throw new Error("Persistence rejected");
      for (const [path, value] of Object.entries(updates)) {
        if (path === "system.pools") {
          assert.ok(Array.isArray(value));
          source.system.pools = structuredClone(value);
        } else {
          assert.match(path, /^system\.resources\.[^.]+\.value$/u);
          source.system.resources[path.split(".")[2]].value = value;
        }
      }
      this.system = prepared();
      return this;
    }
  });
  return {actor, source, calls};
}

test("spendResource replaces clean source pools at a nonzero index without changing neighbors or order", async () => {
  const {actor, source, calls} = fixture();
  const before = structuredClone(source.system.pools);
  const preparedBefore = structuredClone(actor.system.pools);
  // Match by ID in source, even if prepared enumeration order ever differs.
  actor.system.pools.unshift(actor.system.pools.pop());
  assert.equal(await actor.spendResource("target", 2), true);
  const expected = [before[0], {...before[1], value: 4}, before[2]];
  assert.deepEqual(calls, [{"system.pools": expected}]);
  assert.deepEqual(source.system.pools, expected);
  assert.equal(actor.getResource("target").value, 4);
  assert.equal(actor.getResource("target").max, 9);
  assert.equal(preparedBefore[1].modifierBonus, 2);
  assert.equal("modifierBonus" in source.system.pools[1], false);
  assert.equal(source.system.pools[1].max, 0, "The prepared maximum must not overwrite source");
});

test("spendResources combines built-in and two custom costs into one coherent Actor update", async () => {
  const {actor, source, calls} = fixture();
  const before = structuredClone(source.system.pools);
  assert.equal(await actor.spendResources({target: 2, action: 1, second: 1}), true);
  const pools = [before[0], {...before[1], value: 4}, {...before[2], value: 2}];
  assert.deepEqual(calls, [{"system.resources.action.value": 0, "system.pools": pools}]);
  assert.deepEqual(source.system.pools, pools);
  assert.equal(source.system.resources.action.value, 0);
});

test("spendResource rejects an unaffordable custom spend before any source or prepared mutation", async () => {
  const {actor, source, calls} = fixture();
  const before = structuredClone(source), preparedBefore = structuredClone(actor.system.pools);
  assert.equal(await actor.spendResource("target", 7), false);
  assert.deepEqual(calls, []);
  assert.deepEqual(source, before);
  assert.deepEqual(actor.system.pools, preparedBefore);
});

test("spendResources rejects an unaffordable custom cost without partially spending other resources", async () => {
  const {actor, source, calls} = fixture();
  const before = structuredClone(source), preparedBefore = structuredClone(actor.system.pools);
  assert.equal(await actor.spendResources({action: 1, target: 2, second: 4}), false);
  assert.deepEqual(calls, []);
  assert.deepEqual(source, before);
  assert.deepEqual(actor.system.pools, preparedBefore);
});

test("custom restores and forced spends retain prepared clamping with clean source replacements", async () => {
  for (const method of ["spendResource", "spendResources"]) {
    const {actor, source, calls} = fixture();
    const spend = (amount, options) => method === "spendResource"
      ? actor.spendResource("target", amount, options) : actor.spendResources({target: amount}, options);
    const before = structuredClone(source.system.pools);
    assert.equal(await spend(-100), true);
    assert.deepEqual(calls[0], {"system.pools": [before[0], {...before[1], value: 9}, before[2]]});
    assert.equal(await spend(100, {force: true}), true);
    assert.deepEqual(calls[1], {"system.pools": [before[0], {...before[1], value: 0}, before[2]]});
  }
});

test("rejected custom persistence leaves source and prepared values unchanged", async () => {
  for (const method of ["spendResource", "spendResources"]) {
    const {actor, source, calls} = fixture({rejectUpdate: true});
    const before = structuredClone(source), preparedBefore = structuredClone(actor.system.pools);
    const operation = method === "spendResource"
      ? () => actor.spendResource("target", 2) : () => actor.spendResources({action: 1, target: 2, second: 1});
    await assert.rejects(operation, /Persistence rejected/u);
    assert.equal(calls.length, 1);
    assert.deepEqual(source, before);
    assert.deepEqual(actor.system.pools, preparedBefore);
    assert.equal(actor.getResource("action").value, 1);
  }
});

test("built-in-only spending retains value paths and never replaces pools", async () => {
  for (const method of ["spendResource", "spendResources"]) {
    const {actor, source, calls} = fixture();
    const before = structuredClone(source.system.pools);
    actor.toObject = () => assert.fail("Built-in spending does not require a pool source snapshot");
    const result = method === "spendResource"
      ? await actor.spendResource("action", 1) : await actor.spendResources({action: 1});
    assert.equal(result, true);
    assert.deepEqual(calls, [{"system.resources.action.value": 0}]);
    assert.deepEqual(source.system.pools, before);
  }
});

for (const recovery of ["shortRest", "longRest"]) {
  test(`rest(${recovery}) replaces only matching pool values using prepared maxima and clean source`, async () => {
    const {actor, source, calls} = fixture({recovery});
    const before = structuredClone(source.system.pools);
    await actor.rest(recovery);
    const pools = [before[0], {...before[1], value: 9}, {...before[2], value: 6}];
    assert.deepEqual(calls, [{"system.resources.action.value": 1, "system.pools": pools}]);
    assert.deepEqual(source.system.pools, pools);
  });
}

test("a long rest also restores what a short rest does, and a short rest does not restore long-rest resources (2024)", async () => {
  const short = fixture({recovery: "shortRest"});
  await short.actor.rest("longRest");
  assert.deepEqual(short.source.system.pools.map(pool => pool.value), [2, 9, 6], "short-rest pools refill on a long rest");
  const long = fixture({recovery: "longRest"});
  await long.actor.rest("shortRest");
  assert.deepEqual(long.calls, [], "a short rest leaves long-rest resources alone");
});

test("a pool refills by its grant's recovery, not the one it was stored with (2014 Wild Shape: a Short Rest)", async () => {
  const {actor, source} = fixture({recovery: "longRest"});
  actor.items = [{id: "wild-shape", type: "action", system: {active: true, ruleElements: [{schemaVersion: 1, id: "target-uses",
    type: "GrantResource", data: {resourceId: "target", label: "Focus", maximum: 2, recovery: "shortRest"}}]}}];
  source.system.pools[1].value = 0;
  actor.system = {...actor.system, pools: actor.system.pools.map(pool => (pool.id === "target" ? {...pool, value: 0} : pool))};
  await actor.rest("shortRest");
  assert.equal(source.system.pools[1].value, 9, "its grant says a Short Rest");
  assert.equal(source.system.pools[2].value, 3, "an ungranted Long Rest pool waits");
});

test("the Foundry persistence adapter folds pool element paths into one whole-array source write", async () => {
  const source = {system: {pools: [{id: "spell-slot.1", base: 1, value: 1}, {id: "spell-slot.2", base: 1, value: 1}]}};
  const calls = [];
  const actor = {
    uuid: "Actor.caster",
    toObject(sourceOnly) {
      assert.equal(sourceOnly, true, "the fold must start from detached source data");
      return structuredClone(source);
    },
    async update(updates) { calls.push(updates); return this; }
  };
  const result = await createFoundryV14DocumentPersistenceAdapter().updateActor({actor,
    updates: {"system.pools.1.value": 0, "system.resources.action.value": 0}});
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [{
    "system.resources.action.value": 0,
    "system.pools": [{id: "spell-slot.1", base: 1, value: 1}, {id: "spell-slot.2", base: 1, value: 0}]
  }], "V14 drops ArrayField element paths, so the whole array is written");
  assert.equal(source.system.pools[1].value, 1, "the Document's own source is not mutated");
  assert.deepEqual(foldArrayElementUpdates(actor, {"system.pools.7.value": 0}), {"system.pools.7.value": 0},
    "a path to a missing element is left for Foundry to reject or ignore");
  const planned = {system: {pools: [{id: "pruned"}, {id: "spell-slot.1"}, {id: "spell-slot.2"}]}};
  assert.deepEqual(foldArrayElementUpdates(actor, {"system.pools.2.value": 0}, planned),
    {"system.pools": [{id: "spell-slot.1", base: 1, value: 1}, {id: "spell-slot.2", base: 1, value: 0}]},
    "a pool pruned since the indices were read moves the next one down; the write still reaches its own by id");
});

test("a Long Rest ends a Hit Point drain (restsLeft 1) before it refills health: full at the maximum restored", async () => {
  const drained = fixture({recovery: "longRest"});
  drained.source.system.resources.health = {base: 30, bonus: 0, max: 30, value: 12, recovery: "none"};
  // Its maximum is 30 less 18 for each drain it still has.
  const prepare = () => {
    drained.actor.system = {...drained.actor.system, resources: {...drained.actor.system.resources,
      health: {max: 30 - (18 * drained.actor.effects.length), value: 12}}};
  };
  drained.actor.effects = [{flags: {wildpath: {conditionEffect: {definition: {restsLeft: 1}}}},
    async delete() { drained.actor.effects = []; prepare(); }}];
  prepare();
  await drained.actor.rest("longRest");
  assert.equal(drained.actor.effects.length, 0, "the drain ends");
  assert.equal(drained.calls[0]["system.resources.health.value"], 30, "health refilled to the maximum without the drain");
});

test("an effect holding a domain's rests (holdsRests: a Mummy's curse) keeps a drain of it through a Long Rest", async () => {
  const cursed = fixture({recovery: "longRest"});
  cursed.source.system.resources.health = {base: 30, bonus: 0, max: 12, value: 12, recovery: "none"};
  const deleted = [];
  const lasting = (id, ruleElements, extra={}) => ({id, ...extra, flags: {wildpath: {conditionEffect: {definition: {restsLeft: 1, ruleElements}}}},
    async delete() { deleted.push(id); cursed.actor.effects = cursed.actor.effects.filter(effect => effect.id !== id); }});
  const drain = lasting("drain", [{type: "Modifier", data: {domains: ["resources.health.max"]}}]);
  const sickness = lasting("sickness", [{type: "Modifier", data: {domains: ["d20"]}}]);
  const curse = (disabled=false) => ({id: "curse", disabled, flags: {wildpath: {conditionEffect: {metadata: {holdsRests: ["resources.health.max"]}}}}});
  cursed.actor.effects = [curse(), drain, sickness];
  await cursed.actor.rest("longRest");
  assert.deepEqual(deleted, ["sickness"], "the drain is held; a Long Rest effect of another domain still ends");
  // Once the curse is gone (or suppressed), the next Long Rest ends the drain.
  cursed.actor.effects = [curse(true), drain];
  await cursed.actor.rest("longRest");
  assert.deepEqual(deleted, ["sickness", "drain"]);
});

test("a Long Rest leaves alone what its creature cast at its end (`before`), and does not judge again whether it may rest", async t => {
  setGlobals(t, {game: {user: {id: "gm", isGM: true}}});
  const run = async before => {
    const caster = fixture({recovery: "longRest"});
    const gone = [];
    const lasting = (id, modifiedTime) => ({id, _stats: {modifiedTime}, flags: {wildpath: {conditionEffect: {definition: {restsLeft: 1}}}}, async delete() { gone.push(id); }});
    caster.actor.effects = [lasting("old", 1), lasting("again", 5), lasting("cast", 5)];
    caster.actor.system = {...caster.actor.system, resources: {...caster.actor.system.resources, health: {max: 20, value: 0, temp: 8}}};
    caster.actor.restBenefits = () => true;
    caster.actor.statuses = new Set(["unconscious"]);
    caster.actor.toggleCondition = async (id, {levels}) => { gone.push(`${id}${levels}`); };
    caster.actor.forbidsActivity = () => { throw new Error("judged again"); };
    if ( !before ) caster.actor.forbidsActivity = () => false;
    let updates = null;
    caster.actor.updatePools = async (_values, changes) => { updates = changes; };
    await caster.actor.rest("longRest", {before});
    return [gone, updates["system.resources.health.temp"]];
  };
  assert.deepEqual(await run(null), [["old", "again", "cast"], 0]);
  assert.deepEqual(await run({effects: new Map([["old", 1], ["again", 1]])}), [["old", "unconscious-1"], undefined],
    "one cast again and the Temporary Hit Points it gave itself stay; dropped to 0 meanwhile, it wakes");
});

test("2024 long rest: all health back, but only for a creature with at least 1 health when it starts", async () => {
  const awake = fixture({recovery: "longRest"});
  awake.source.system.resources.health = {base: 20, bonus: 0, max: 20, value: 7, recovery: "none"};
  awake.actor.system = {...awake.actor.system, resources: {...awake.actor.system.resources, health: {max: 20, value: 7}}};
  await awake.actor.rest("longRest");
  assert.equal(awake.calls[0]["system.resources.health.value"], 20);
  const down = fixture({recovery: "longRest"});
  down.actor.system = {...down.actor.system, resources: {...down.actor.system.resources, health: {max: 20, value: 0}}};
  assert.equal(await down.actor.rest("longRest"), true, "it still rested (its hours passed)");
  assert.deepEqual(down.calls, [], "at 0 health a long rest gives no benefit");
});

test("a partial refill on a rest: one use back on a short rest, a wand's rolled charges on a long one", async t => {
  const messages = [];
  restoreGlobals(t, "game");
  setGlobals(t, {Roll: class Roll { static fromData(data) { return Object.assign(new Roll(data.formula), data); }
    constructor(formula) { this.formula = formula; }
    async evaluate() { this.total = 4; return this; }
    toJSON() { return {formula: this.formula, total: this.total}; }
    async toMessage(data, options) { messages.push({formula: this.formula, flavor: data.flavor, options}); } }, ChatMessage: {getSpeaker: () => ({})}});
  // Rolled by the dice policy (digital here), as every roll outside an Action is.
  const asked = [];
  globalThis.game = {i18n: {format: (key, data) => `${key}:${data.name}:${data.amount}`}, wildpath: {requestRoll: rollRequest => {
    asked.push(rollRequest.formula);
    return answerRollLocally({rollRequest, rollProviders: [createFoundryDigitalRollProvider()], context: {providerId: "foundry-digital"}});
  }}};
  const grant = (resourceId, regain, recovery="none") => ({id: resourceId, type: "gear", system: {active: true, ruleElements: [{schemaVersion: 1,
    id: `${resourceId}-uses`, type: "GrantResource", data: {resourceId, label: resourceId, maximum: 6, recovery, regain}}]}});
  const wand = fixture({recovery: "none"});
  wand.actor.items = [grant("first", {longRest: {type: "add", terms: [{type: "dice", number: 1, faces: 6}, {type: "constant", value: 1}]}})];
  wand.source.system.pools[0].value = 0;
  wand.actor.system = {...wand.actor.system, pools: wand.actor.system.pools.map((pool, index) => (index ? pool : {...pool, value: 0}))};
  await wand.actor.rest("shortRest");
  assert.deepEqual(wand.calls, [], "a wand's charges come back at dawn, not on a short rest");
  await wand.actor.rest("longRest");
  assert.equal(wand.source.system.pools[0].value, 4, "1d6 + 1 rolled 3 + 1, within its maximum of 4");
  assert.deepEqual(messages, [{formula: "1d6", flavor: "WILDPATH.REST.Regained:first:4", options: {messageMode: "gm"}}]);
  assert.deepEqual(asked, ["1d6"], "its die is a RollRequest");

  // Its die closed unrolled (physical dice): no charge comes back, not even the + 1.
  globalThis.game.wildpath.requestRoll = async () => null;
  const closed = fixture({recovery: "none"});
  closed.actor.items = wand.actor.items;
  closed.source.system.pools[0].value = 0;
  closed.actor.system = {...closed.actor.system, pools: closed.actor.system.pools.map((pool, index) => (index ? pool : {...pool, value: 0}))};
  await closed.actor.rest("longRest");
  assert.equal(closed.source.system.pools[0].value, 0);

  const wind = fixture({recovery: "none"});
  wind.actor.items = [grant("second", {shortRest: 1}, "longRest")];
  await wind.actor.rest("shortRest");
  assert.equal(wind.source.system.pools[2].value, 4, "Second Wind: one use back on a short rest");
});

test("Bardic Inspiration comes back on a Short Rest from bard level 5, and not before", async t => {
  const inspiration = srdItem("bardic-inspiration-phbbrdBardicInsp");
  setGlobals(t, {game: {i18n: {format: key => key}}});
  for ( const [level, value] of [[4, 0], [5, 4]] ) {
    const {actor, source} = fixture({recovery: "none"});
    actor.items = [{id: "inspiration", type: "action", system: {active: true, ruleElements: inspiration.system.ruleElements}}];
    source.system.pools[0] = {...source.system.pools[0], id: "bardic-inspiration", value: 0};
    actor.system = {...actor.system, classes: [{id: "bard", level}], abilities: {presence: {value: 18}},
      pools: actor.system.pools.map((pool, index) => (index ? pool : {...pool, id: "bardic-inspiration", value: 0}))};
    await actor.rest("shortRest");
    assert.equal(source.system.pools[0].value, value, `bard ${level}`);
  }
});

test("an Action whose effect grants a pool and whose payment is on the same creature keeps both pools (Potion of Speed)", async t => {
  const {executeResolutionTransaction, createActorUpdateTransactionOperation} = await import("../module/resolvers/resolution-transaction-resolver.mjs");
  const source = {system: {pools: [{id: "potion-uses", label: "Uses", base: 1, bonus: 0, max: 1, value: 1, recovery: "none"}]}};
  const granted = [];
  // A round trip: each write lands a tick after it is sent, in the order sent, as the server answers.
  const roundTrip = () => new Promise(resolve => setTimeout(resolve, 0));
  const actor = Object.assign(new WildPathActor(), {
    id: "drinker", uuid: "Actor.drinker", items: [],
    getGrantedResources: () => granted,
    toObject: () => structuredClone(source),
    async update(updates) {
      await roundTrip();
      Object.assign(source.system, {pools: structuredClone(updates["system.pools"] ?? source.system.pools)});
      return this;
    },
    async createEmbeddedDocuments(name, documents) {
      await roundTrip();
      granted.push({id: "haste-extra-action", label: "Hasted", maximum: 1, recovery: "turn"});
      // Foundry calls this before the create resolves; it starts the record sync without waiting for it.
      this._onCreateDescendantDocuments(this, "effects", documents, documents, {}, "user");
      return documents;
    }
  });
  Object.getPrototypeOf(WildPathActor.prototype)._onCreateDescendantDocuments ??= () => {};
  setGlobals(t, {game: {user: {id: "user"}}});
  const persistencePort = createFoundryV14DocumentPersistenceAdapter();
  const transaction = await executeResolutionTransaction({persistencePort, operations: [
    {id: "target:0", commit: async () => (await persistencePort.createEmbeddedDocuments({actor, embeddedName: "ActiveEffect",
      documents: [{name: "Hasted"}]})).ok},
    createActorUpdateTransactionOperation({id: "source:0:resourcePayment", actor, persistencePort,
      updates: {"system.pools.0.value": 0}, rollbackUpdates: {"system.pools.0.value": 1}})
  ]});
  assert.equal(transaction.ok, true);
  await actor.recordsSettled();
  assert.deepEqual(source.system.pools.map(pool => [pool.id, pool.value]), [["potion-uses", 0], ["haste-extra-action", 1]],
    "the payment's write starts from the pools the effect's record sync stored");
});

test("a payment and a refill of one creature at the same moment both land, whichever is on its way first", async () => {
  for ( const first of ["payment", "refill"] ) {
    const {actor, source} = fixture();
    const write = actor.update;
    actor.update = async function(updates) {
      const sent = structuredClone(updates);
      await new Promise(resolve => setTimeout(resolve, 30));
      return write.call(this, sent);
    };
    const payment = () => createFoundryV14DocumentPersistenceAdapter().updateActor({actor,
      updates: {"system.pools.1.value": 5, "system.resources.action.value": 0}});
    const refill = () => actor.updatePools({second: 4});
    const [one, other] = (first === "payment") ? [payment, refill] : [refill, payment];
    const sent = one();
    await new Promise(resolve => setTimeout(resolve, 1));
    await Promise.all([sent, other()]);
    assert.deepEqual(source.system.pools.map(pool => pool.value), [2, 5, 4], `${first} first`);
    assert.equal(source.system.resources.action.value, 0);
  }
});

test("an Action's payment from a pool whose refill is still being stored spends from the refilled pool", async () => {
  const {executeActionMutationTransaction} = await import("../module/resolvers/action-resolver.mjs");
  const {actor, source} = fixture();
  const write = actor.update;
  actor.update = async function(updates) {
    await new Promise(resolve => setTimeout(resolve, 5));
    return write.call(this, updates);
  };
  const path = "system.pools.2.value";
  const plan = {ok: true, updates: {[path]: 2}, payments: [{resourceId: "second", actorResourceId: "second", path, from: 3, to: 2, amount: 1}]};
  const refill = actor.updatePools({second: 6});
  const result = await executeActionMutationTransaction({actor, targetActors: {}, authority: true,
    persistencePort: createFoundryV14DocumentPersistenceAdapter(), snapshotActor: payer => structuredClone({...payer.system, getResource: null}),
    result: {ok: true, context: {}, mutationPlans: [{type: "resourcePayment", plan}]}});
  await refill;
  assert.equal(result.ok, true);
  assert.equal(source.system.pools[2].value, 5, "6, less the 1 it paid");
});

test("a 2014 Long Rest gives back half of all Hit Dice, a 2024 one every one", async t => {
  t.after(() => { delete globalThis.game; });
  const restedWith = async rulesVersion => {
    globalThis.game = {settings: {get: () => rulesVersion}};
    const {actor, source} = fixture({recovery: "longRest"});
    // The fixture's maxima are base + bonus + 2.
    source.system.pools = [{id: "hit-die.d10", label: "d10", base: 4, bonus: 0, max: 0, value: 0, recovery: "longRest"}];
    actor.system = {...actor.system, pools: [{...source.system.pools[0], max: 6}]};
    await actor.rest("longRest");
    return source.system.pools[0].value;
  };
  assert.deepEqual([await restedWith("2014"), await restedWith("2024")], [3, 6]);
});

test("a partial Long Rest brings pools up to half their maximum, rounded down, and never lowers one", async () => {
  const {actor, source} = fixture({recovery: "longRest"});
  source.system.pools[1].value = 1;
  source.system.pools[2].value = 5;
  actor.system.pools[1].value = 1;
  actor.system.pools[2].value = 5;
  await actor.rest("longRest", {partial: true});
  assert.deepEqual(source.system.pools.map(pool => pool.value).slice(1), [4, 5], "4 of 9; 5 of 6 stays");
});

test("a partial Long Rest never leaves a creature at 0 Hit Points by its rounding", async () => {
  for ( const [max, woke] of [[1, 1], [2, 1], [9, 4]] ) {
    const {actor, source} = fixture({recovery: "longRest"});
    for ( const system of [actor.system, source.system] ) system.resources.health = {value: 0, max, temp: 0};
    // It dropped to 0 while it cast at the end of its rest.
    await actor.rest("longRest", {partial: true, before: {effects: new Map()}});
    assert.equal(source.system.resources.health.value, woke, `of ${max}`);
  }
});
