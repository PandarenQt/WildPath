import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {killedAtZero} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

const {zeroHpFor} = await import("../module/adapters/foundry-v14-zero-hp.mjs");

// Gap-analysis framework 6 (wave G1), first slice: a zero-HP rule another creature pays for (`poolOf: "source"`, Gift of
// the Protectors) and damage that kills outright at 0 (`killsAtZero`, Disintegrate).
const pack = prefix => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
  .find(file => file.startsWith(`${prefix}-`))}`, "utf8"));
const PROTECT = "gift-of-the-protectors-protect";
const giftRule = pack("gift-of-the-protectors-write-name").system.definition.effects[0].ruleElements[0];

function warlock(protect=1) {
  const system = {pools: [{id: PROTECT, value: protect, max: 1}]};
  return {uuid: "Actor.warlock", id: "warlock", documentName: "Actor", system, calls: [], toObject() { return {system: structuredClone(this.system)}; },
    async update(data) {
      this.calls.push(data);
      if ( data["system.pools"] ) this.system.pools = data["system.pools"];
    }};
}
const named = (sourceRef="Actor.warlock", rule=giftRule) => ({uuid: "Actor.ally.ActiveEffect.name", name: "Gift of the Protectors",
  flags: {wildpath: {conditionEffect: {sourceRef}}}, system: {ruleElements: [rule]}});
const withUuids = (actors, run) => {
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => actors.find(actor => actor.uuid === uuid) ?? null;
  try { return run(); } finally { globalThis.fromUuidSync = previous; }
};

test("a zero-HP rule with poolOf source spends its effect's giver's use, names that payer, and keeps its effect", () => {
  const giver = warlock();
  const ally = {uuid: "Actor.ally", items: [], effects: [named()]};
  const registered = [];
  const rule = withUuids([giver], () => zeroHpFor(ally, {pools: []}, {register: payer => registered.push(payer)}));
  assert.equal(rule.mode, "set");
  assert.equal(rule.hitPoints, 1);
  assert.equal(rule.payment.payerRef, "Actor.warlock", "the warlock pays, not the named creature");
  assert.deepEqual(rule.payment.plan.payments.map(entry => [entry.resourceId, entry.from, entry.to]), [[PROTECT, 1, 0]]);
  assert.deepEqual(registered, [giver], "its payer is given to the Action's commit");
  assert.equal(rule.effectUuid, undefined, "endsEffect: false: the name stays on the page");
  // Used already this Long Rest: no creature benefits.
  assert.equal(withUuids([warlock(0)], () => zeroHpFor(ally, {pools: []})), null);
  // Its giver gone: nothing pays, so nothing keeps it up.
  assert.equal(withUuids([], () => zeroHpFor(ally, {pools: []})), null);
  // Without poolOf the creature's own pool pays, and an effect's rule still ends its effect (Death Ward).
  const own = {...giftRule, data: {...giftRule.data, zeroHp: {mode: "set", hitPoints: 1, pool: PROTECT}}};
  const self = {uuid: "Actor.ally", items: [], effects: [named("Actor.warlock", own)]};
  assert.equal(withUuids([giver], () => zeroHpFor(self, {pools: []})), null, "the named creature has no such pool");
  const paid = withUuids([giver], () => zeroHpFor(self, {pools: [{id: PROTECT, value: 1, max: 1}]}));
  assert.equal(paid.payment.payerRef, "Actor.ally");
  assert.equal(paid.effectUuid, "Actor.ally.ActiveEffect.name");
});

test("a 'not killed outright' rule (notOn killed) gives way to an Action that kills at 0; Death Ward and other damage still keep it up", () => {
  const giver = warlock();
  const ally = {uuid: "Actor.ally", items: [], effects: [named()], system: {details: {type: "humanoid"}}};
  const registered = [];
  assert.deepEqual(giftRule.data.zeroHp.notOn, ["killed"]);
  assert.equal(withUuids([giver], () => zeroHpFor(ally, {pools: []}, {definition: {killsAtZero: true},
    register: payer => registered.push(payer)})), null, "Disintegrate: the name does not save it");
  assert.deepEqual(registered, [], "and nothing is paid");
  assert.equal(withUuids([giver], () => zeroHpFor(ally, {pools: []}, {definition: {killsAtZero: {types: ["humanoid"]}}})), null);
  assert.ok(withUuids([giver], () => zeroHpFor(ally, {pools: []}, {definition: {killsAtZero: {types: ["undead"]}}})),
    "another type's kill does not bar it");
  assert.ok(withUuids([giver], () => zeroHpFor(ally, {pools: []}, {definition: {}})), "ordinary damage");
  // A rule without the bar (Death Ward) still acts, after a barred one is passed over.
  const ward = {uuid: "Actor.ally.ActiveEffect.ward", name: "Death Ward", system: {ruleElements: [{schemaVersion: 1, id: "ward",
    type: "Trigger", data: {kind: "zero-hp", event: "health.zero", zeroHp: {mode: "set", hitPoints: 1}}}]}};
  const warded = withUuids([giver], () => zeroHpFor({...ally, effects: [named(), ward]}, {pools: []}, {definition: {killsAtZero: true}}));
  assert.equal(warded.name, "Death Ward");
  // The converter writes the bar on the Species and Barbarian features too.
  for ( const prefix of ["relentless-endurance", "relentless-rage"] ) {
    assert.deepEqual(pack(prefix).system.ruleElements.find(rule => rule.data?.event === "health.zero").data.zeroHp.notOn, ["killed"], prefix);
  }
});

test("instant death: only a rule that says so (the SRD's Death Ward) answers it", () => {
  const ward = {uuid: "Actor.ally.ActiveEffect.ward", name: "Protection from Death", system: {ruleElements: pack("death-ward").system.definition.effects[0].ruleElements}};
  const ally = effects => ({uuid: "Actor.ally", items: [pack("relentless-endurance")], effects});
  const system = {pools: [{id: "relentless-endurance", value: 1, max: 1}]};
  assert.equal(zeroHpFor(ally([]), system, {instantDeath: true}), null, "Relentless Endurance: killed outright");
  assert.equal(zeroHpFor(ally([ward]), system, {instantDeath: true}).effectUuid, ward.uuid);
});

test("outside an Action, a giver-paid rescue commits its use on the giver", async () => {
  const giver = warlock();
  const ally = {uuid: "Actor.ally", id: "ally", type: "character", items: [], effects: [named()], calls: [], flags: {},
    system: {resources: {health: {value: 0}}, deathSaves: {successes: 0, failures: 0}, pools: []},
    toObject() { return {system: structuredClone(this.system)}; },
    async update(data) { this.calls.push(data); if ( "system.resources.health.value" in data ) this.system.resources.health.value = data["system.resources.health.value"]; },
    async toggleCondition() {}, async toggleStatusEffect() {}, async setFlag() {}, async unsetFlag() {}};
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: []}, coordinator: {},
    resolveAction: async () => ({ok: false}), fromUuid: async uuid => ((uuid === giver.uuid) ? giver : null)});
  await withUuids([giver], () => dying.afterPlans(ally, [{type: "durabilityDamage", plan: {type: "damage", from: 3, to: 0, max: 20, amount: 4,
    overflow: 1}}], {rescue: true}));
  assert.equal(ally.system.resources.health.value, 1, "kept at 1 Hit Point");
  assert.equal(giver.system.pools[0].value, 0, "the warlock's Protect use is spent");
  assert.ok(!ally.calls.some(data => "system.pools" in data), "the named creature pays nothing");
});

test("in an Action, two named creatures dropping to 0 share their warlock's one use: the first stays up, the second drops", async () => {
  const {planStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const giver = warlock();
  const rule = withUuids([giver], () => zeroHpFor({uuid: "Actor.ally", items: [], effects: [named()]}, {pools: []}));
  const blast = {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: 2},
    damage: [{id: "blast", expression: {type: "constant", value: 20}, damageType: "force"}]};
  const state = planStagedActionResolution({id: "resolution:gift", actorSystem: {resources: {}, pools: []},
    action: {id: blast.id, type: "action", name: blast.label, system: {definition: blast}}, source: {actorId: "actor-source"},
    targets: ["a", "b"].map(id => ({id, actorId: `actor-${id}`, tokenId: `token-${id}`, disposition: "enemy"})),
    durability: {targetSystems: Object.fromEntries(["a", "b"].map(id => [`actor:actor-${id}`, {resources: {health: {value: 5, max: 30}}}])),
      zeroHpByTarget: {"token-a": rule, "token-b": rule}}}).state;
  const health = state.mutationPlans.filter(entry => entry.type === "durabilityDamage").map(entry => [entry.target.tokenId, entry.plan.to]);
  assert.deepEqual(health, [["token-a", 1], ["token-b", 0]]);
  const payments = state.mutationPlans.filter(entry => (entry.type === "resourcePayment") && entry.whenDropped);
  assert.deepEqual(payments.map(entry => entry.payerRef), ["Actor.warlock"], "one use, paid by the warlock");
});

/** A creature at `health` that records the conditions the dying rules give it. */
function target({type="character", creatureType="humanoid", health=5, regenerates=false}={}) {
  return {uuid: "Actor.hero", id: "hero", type, effects: [], flags: {},
    items: regenerates ? [{system: {active: true, ruleElements: [{type: "Regeneration", data: {deferDeath: true}}]}}] : [],
    system: {resources: {health: {value: health}}, deathSaves: {successes: 0, failures: 0}, details: {type: creatureType}},
    async update(data) { if ( data["system.deathSaves"] ) this.system.deathSaves = data["system.deathSaves"]; },
    async toggleCondition(id, {levels=1}={}) { if ( levels > 0 ) this.effects.push({system: {type: id}}); },
    async toggleStatusEffect(id) { this.effects.push({system: {type: id}}); },
    async setFlag() {}, async unsetFlag() {}};
}

test("killsAtZero: an Action's damage leaving a creature at 0 kills it outright, for any creature or only listed types", async () => {
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: []}, coordinator: {},
    resolveAction: async () => ({ok: false})});
  const hit = async (actor, killsAtZero, plan={type: "damage", from: actor.system.resources.health.value, to: 0, max: 40, amount: 8, overflow: 3}) => {
    const ref = {actorRef: "Actor.hero", tokenId: "hero-token"};
    const killed = await dying.afterResolution({options: {targetActors: {"token:hero-token": actor}}, state: {results: {},
      actionDefinition: {id: "action:test", ...(killsAtZero === undefined ? {} : {killsAtZero})}, mutationPlans: [{type: "durabilityDamage", target: ref, plan}]}});
    return [killed, actor.effects.map(effect => effect.system.type)];
  };
  assert.deepEqual(await hit(target(), undefined), [[], ["unconscious"]], "a character drops and makes death saves");
  assert.deepEqual(await hit(target(), true), [["Actor.hero"], ["dead"]], "disintegrated");
  assert.deepEqual(await hit(target(), {types: ["humanoid"]}), [["Actor.hero"], ["dead"]], "a Humanoid the breath drops dies");
  assert.deepEqual(await hit(target({creatureType: "elf-like"}), {types: ["humanoid"]}), [[], ["unconscious"]], "another type does not");
  assert.deepEqual(await hit(target({health: 0}), true, {type: "damage", from: 0, to: 0, max: 40, amount: 8, overflow: 8}),
    [["Actor.hero"], ["dead"]], "left at 0 while already there: dead, not a failed death save");
  assert.deepEqual(await hit(target({type: "npc", regenerates: true}), true), [["Actor.hero"], ["dead"]],
    "no Regeneration puts it off");
  assert.deepEqual(await hit(target({health: 20}), true, {type: "damage", from: 20, to: 12, max: 40, amount: 8, overflow: 0}), [[], []],
    "still standing");
});

test("stableAtZero: a creature its damage drops lies Stable at 0, a monster too; massive damage and killsAtZero still kill", async () => {
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: []}, coordinator: {},
    resolveAction: async () => ({ok: false}), rollHours: async () => 2});
  const hit = async (actor, extra, plan={type: "damage", from: actor.system.resources.health.value, to: 0, max: 40, amount: 8, overflow: 3}) => {
    const ref = {actorRef: "Actor.hero", tokenId: "hero-token"};
    const killed = await dying.afterResolution({options: {targetActors: {"token:hero-token": actor}}, state: {results: {},
      actionDefinition: {id: "action:test", ...extra}, mutationPlans: [{type: "durabilityDamage", target: ref, plan}]}});
    return [killed, actor.effects.map(effect => effect.system.type), actor.system.deathSaves];
  };
  const STABLE = {successes: 3, failures: 0};
  assert.deepEqual(await hit(target({type: "npc"}), {}), [["Actor.hero"], ["dead"], {successes: 0, failures: 3}], "without it a monster dies");
  assert.deepEqual(await hit(target({type: "npc"}), {stableAtZero: true}), [[], ["unconscious"], STABLE], "a monster lies stable");
  assert.deepEqual(await hit(target(), {stableAtZero: true}), [[], ["unconscious"], STABLE], "a character is stable, not dying");
  assert.deepEqual((await hit(target(), {stableAtZero: true}, {type: "damage", from: 5, to: 0, max: 40, amount: 50, overflow: 45}))[0],
    ["Actor.hero"], "massive damage kills");
  assert.deepEqual((await hit(target(), {stableAtZero: true, killsAtZero: true}))[0], ["Actor.hero"], "killsAtZero wins");
  // A drop only the commit's rebase made (zeroHpUnchecked) is not counted, as its whenDropped rows do not count it.
  assert.deepEqual(await hit(target({type: "npc"}), {stableAtZero: true}, {type: "damage", from: 5, to: 0, max: 40, amount: 8,
    overflow: 3, zeroHpUnchecked: true}), [["Actor.hero"], ["dead"], {successes: 0, failures: 3}], "a rebased drop: it dies");
  // Its stability records stableAtZero (stableSince.atZero), which alone spares a monster at its turn start.
  const flagged = target({type: "npc"});
  flagged.setFlag = async (scope, key, value) => { flagged.flags[scope] = {...flagged.flags[scope], [key]: value}; };
  await hit(flagged, {stableAtZero: true});
  assert.deepEqual(flagged.flags.wildpath.stableSince, {worldTime: flagged.flags.wildpath.stableSince.worldTime, hours: 2, atZero: true});
  const lying = ({atZero=false, regenerates=false}={}) => Object.assign(target({type: "npc", health: 0}),
    {items: regenerates ? [{system: {active: true, ruleElements: [{type: "Trigger", data: {deferDeath: true}}]}}] : []},
    {effects: [{system: {type: "unconscious"}}], flags: {wildpath: {stableSince: {worldTime: 0, hours: 2, ...(atZero ? {atZero} : {})}}}},
    {system: {resources: {health: {value: 0}}, deathSaves: {...STABLE}, details: {type: "humanoid"}}});
  const dead = actor => actor.effects.some(effect => effect.system.type === "dead");
  for ( const regenerates of [false, true] ) {
    const kept = lying({atZero: true, regenerates});
    await dying.onTurnStart({combatant: {actor: kept}});
    assert.ok(!dead(kept), `stableAtZero (regenerating ${regenerates}): it lies there`);
  }
  // One stable by its death saves while it made them (a swayed swarm its Player no longer controls) still dies.
  for ( const regenerates of [false, true] ) {
    const lapsed = lying({regenerates});
    await dying.onTurnStart({combatant: {actor: lapsed}});
    assert.ok(dead(lapsed), `stable without stableAtZero (regenerating ${regenerates}): it dies`);
  }
});

test("stableAtZero validates as true; an effect row's whenDropped as true on a condition or custom effect, never an item row", () => {
  const base = {schemaVersion: 1, id: "action:test", costs: {allOf: []}};
  assert.equal(validateActionDefinition({...base, stableAtZero: true}).ok, true);
  assert.deepEqual(validateActionDefinition({...base, stableAtZero: "yes"}).errors.map(entry => entry.path), ["stableAtZero"]);
  const row = extra => ({...base, targeting: {type: "single", required: true, count: 1}, effects: [{id: "effect-1", type: "condition",
    conditionId: "poisoned", ...extra}]});
  assert.equal(validateActionDefinition(row({whenDropped: true})).ok, true);
  assert.deepEqual(validateActionDefinition(row({whenDropped: "dropped"})).errors.map(entry => entry.path), ["effects.0.whenDropped"]);
  const item = {...base, targeting: {type: "single", required: true, count: 1}, effects: [{id: "effect-1", type: "item", item: "held",
    outcome: "drop", whenDropped: true}]};
  assert.ok(validateActionDefinition(item).errors.some(entry => entry.path === "effects.0.whenDropped"), "an item row has no mutation plan");
});

test("killsAtZero validates as true or a non-empty list of creature types", () => {
  const base = {schemaVersion: 1, id: "action:test", costs: {allOf: []}};
  assert.equal(validateActionDefinition({...base, killsAtZero: true}).ok, true);
  assert.equal(validateActionDefinition({...base, killsAtZero: {types: ["humanoid"]}}).ok, true);
  assert.equal(validateActionDefinition({...base, killsAtZero: {types: []}}).ok, false);
  assert.equal(validateActionDefinition({...base, killsAtZero: "yes"}).ok, false);
});

test("killedAtZero reads damage that kills at 0 Hit Points, and nothing else", () => {
  assertReads(killedAtZero, {reads: [
    {name: "Disintegrate (SRD)", text: "On a failed save, the target takes 10d6 + 40 Force damage. If this damage reduces it to 0 Hit Points, it"
      + " and everything nonmagical it is wearing and carrying are disintegrated into gray dust.", expected: true},
    {name: "our own wording, a type", text: "A Beast reduced to 0 Hit Points by this damage dies, and a husk rises in its place.",
      expected: {types: ["beast"]}},
    {name: "our own wording, dies", text: "If this damage leaves the target with 0 Hit Points, the target dies.", expected: true}
  ], misses: [
    {name: "made Stable instead", text: "If this damage reduces the target to 0 Hit Points, the target becomes Stable, and it has the Poisoned condition."},
    {name: "killed by the spell, rising", text: "A Humanoid killed by this spell rises at the start of your next turn as a Zombie."},
    {name: "a wall destroyed", text: "A Disintegrate spell destroys the wall instantly."}
  ]});
});

test("the converter: Gift of the Protectors names a creature, spends its warlock's Long Rest use, and erases; Disintegrate kills at 0", () => {
  const write = pack("gift-of-the-protectors-write-name");
  const definition = write.system.definition;
  assert.deepEqual(definition.targeting, {type: "single", required: true, count: 1});
  assert.deepEqual(giftRule.data.zeroHp, {mode: "set", hitPoints: 1, pool: PROTECT, poolOf: "source", endsEffect: false, notOn: ["killed"]});
  assert.deepEqual(definition.effects[0].metadata.tags, ["gift-of-the-protectors"]);
  const pool = write.system.ruleElements.find(rule => rule.data?.resourceId === PROTECT);
  assert.equal(pool?.data.recovery, "longRest", "the Protect use returns on a Long Rest");
  assert.equal(validateActionDefinition(definition).ok, true);
  const erase = pack("gift-of-the-protectors-erase-name").system.definition;
  assert.deepEqual(erase.ends, {tags: ["gift-of-the-protectors"], fromSource: true});
  assert.equal(validateActionDefinition(erase).ok, true);
  assert.equal(pack("disintegrate").system.definition.killsAtZero, true);
  assert.equal(pack("fireball").system.definition.killsAtZero, undefined);
});
