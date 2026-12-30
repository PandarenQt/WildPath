import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {attackEventTags, createActionResolutionState, planStagedActionResolution, rangeBandForDistance} from "../module/resolvers/action-pipeline-resolver.mjs";
import {actionCombatStatistics, attackRollModeSources, attackTags, damageMultiplier, dropVerdict, ignoredDefenses} from "../module/helpers/combat-statistics.mjs";
import {actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {refusePlayerMechanics} from "../module/helpers/rule-guard.mjs";
import {lacksAmmunition, spendAmmunition} from "../module/adapters/foundry-v14-ammunition.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {adjustDamageResult, mergeDamageAdjustmentProfiles} from "../module/resolvers/damage-adjustment-resolver.mjs";
import {rollFormulaForRequest} from "../module/helpers/rolls.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";
import "./fixtures/foundry-actor-globals.mjs";

const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const rule = (data, more={}) => ({schemaVersion: 1, id: `${data.outcome ?? data.domains?.[0]}`, type: data.outcome ? "RollOutcome" : "Modifier", data, ...more});
const creature = (ruleElements=[], {id="wanderer", items=[]}={}) => {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, name: id, effects: [], flags: {}, statuses: new Set(),
    items: [{id: "charm", uuid: `Actor.${id}.Item.charm`, name: "Charm", type: "feature", system: {active: true, modifiers: [], ruleElements}}, ...items],
    system: {details: {level: 1}, abilities: {}, skills: {}, defenses: {ac: {value: 12}}, pools: [], resources: {health: {value: 20, max: 20}}}});
  actor.allApplicableEffects = () => [];
  actor.auraOwners = () => [];
  return actor;
};
const dice = (number, faces) => ({type: "dice", number, faces});
const part = (id, expression, damageType="slashing", more={}) => ({id, expression, damageType, provenance: "additional", ...more});
const blade = (damage, more={}) => ({schemaVersion: 1, id: "action:blade", label: "Blade", costs: {allOf: []}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}, damage, ...more});
const spell = (damage, more={}) => ({schemaVersion: 1, id: "action:spark", label: "Spark", tags: ["spell"], costs: {allOf: []}, damage, ...more});
const health = value => ({resources: {health: {value, max: value}}, pools: []});
const faces = (size, ...results) => ({total: results.reduce((sum, value) => sum + value, 0), dice: [{faces: size, number: results.length, results: results.map(result => ({result, active: true}))}]});

/** `definition` used by a creature with `rules` on one with `defends`: the d20 is `d20`, each damage roll the next of `rolls`. */
function deal(definition, {rules=[], defends=[], d20=15, rolls=[], durability={}, hp=100, ac=10}={}) {
  const [actor, target] = [creature(rules), creature(defends, {id: "orc"})];
  const statistics = actionCombatStatistics(actor, definition, {target, context: {attack: {}}});
  const [times, verdict, ignored] = [damageMultiplier(actor, definition, {}), dropVerdict(actor, definition, {}), ignoredDefenses(actor, {tags: definition.tags ?? [], attack: definition.attack})];
  const definitionOn = {...definition, targeting: {type: "multiple", required: true, count: 1}};
  const asked = [], damage = [...rolls];
  const base = createActionResolutionState({id: "resolution:deal", actorSystem: health(20), action: {id: definition.id, type: "action", name: definition.label, system: {definition: definitionOn}},
    source: {actorId: "actor-user", tokenId: "token-user"},
    targeting: {required: true, candidates: [{id: "orc", target: {id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy", defenses: {ac: {value: ac}}},
      actor: {id: "actor-orc"}, disposition: "enemy", kind: "creature"}]},
    ...(definition.attack ? {attack: {modifierTotal: 0, ...(statistics.attack.policy ? {policy: statistics.attack.policy} : {})}} : {}), ...(statistics.damage ? {damage: {...statistics.damage, modifierTotal: 0}} : {}),
    durability: {targetSystems: {"token-orc": health(hp)}, adjustmentProfiles: {"token-orc": target.getDamageProfile() ?? {}}, ...(ignored ? {adjustments: ignored} : {}),
      ...((times !== 1) ? {multipliersByTarget: {"token-orc": times}} : {}), ...(verdict ? {dropVerdictsByTarget: {"token-orc": verdict}} : {}), ...durability}});
  let {state} = planStagedActionResolution({state: base, services: {}});
  while ( state.pendingRequests.length ) {
    const [request] = state.pendingRequests;
    const attacks = request.id.includes("attack");
    if ( !attacks ) asked.push(rollFormulaForRequest(request.payload.rollRequest).formula);
    const next = attacks ? null : damage.shift();
    const resumed = answerRoll(state, attacks ? {natural: d20, die: d20, total: d20} : (typeof next === "number" ? {total: next} : next), {services: {}});
    assert.equal(resumed.ok, true, JSON.stringify(resumed.state.errors));
    state = resumed.state;
  }
  assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
  const results = state.results.damageResolution?.results ?? [];
  const plans = (state.mutationPlans ?? []).filter(plan => plan.type === "durabilityDamage").map(plan => plan.plan);
  return {state, asked, taken: hp - (plans.at(-1)?.to ?? hp), total: results.reduce((sum, result) => sum + result.total, 0), byType: results[0]?.byDamageType ?? {}};
}
const issue = data => ruleIssues([rule(data)]).length;

test("a damage type changed from a named type alone, on every part of it, for a save's damage too", () => {
  const cold = {domains: ["damage"], outcome: "damage-types", fromTypes: ["fire"], damageTypes: ["cold"], force: true};
  const parts = [part("edge", dice(1, 6), "slashing", {provenance: "weapon-base"}), part("ember", dice(1, 6), "fire")];
  assert.deepEqual(deal(blade(parts), {rules: [rule(cold)], rolls: [4, 3]}).byType, {slashing: 4, cold: 3});
  assert.deepEqual(deal(spell([part("bolt", dice(1, 6), "fire")]), {rules: [rule(cold)], rolls: [5]}).byType, {cold: 5});
  const added = {schemaVersion: 1, id: "coal", type: "ExtraDamage", data: {domains: ["damage"], expression: dice(1, 4), damageType: "fire"}};
  assert.deepEqual(deal(blade(parts.slice(0, 1)), {rules: [added, rule(cold)], rolls: [4, 2]}).byType, {slashing: 4, cold: 2}, "extra damage too");
  // Its user may pick the new type: the better one for this creature.
  const either = {...cold, force: undefined};
  const resists = {adjustmentProfiles: {"token-orc": {resistances: [{damageTypes: ["fire"]}]}}};
  assert.equal(deal(spell([part("bolt", dice(1, 6), "fire")]), {rules: [rule(either)], rolls: [5], durability: resists}).taken, 5);
  assert.deepEqual(deal(spell([part("bolt", dice(1, 6), "fire")]), {rules: [rule({domains: ["damage"], outcome: "damage-types", damageTypes: ["cold"], force: true})], rolls: [5]}).byType,
    {fire: 5}, "a plain one stays an attack's own, as before");
  assert.deepEqual([issue(cold), issue({...cold, fromTypes: []}), issue({...cold, critical: "yes"})], [0, 1, 1]);
});

test("a damage type changed only on a Critical Hit", () => {
  const radiant = rule({domains: ["damage.weapon"], outcome: "damage-types", damageTypes: ["radiant"], force: true, critical: true});
  const attack = blade([part("edge", dice(1, 6), "slashing", {provenance: "weapon-base"}), part("ember", dice(1, 6), "fire")]);
  assert.deepEqual(deal(attack, {rules: [radiant], rolls: [4, 3]}).byType, {slashing: 4, fire: 3});
  assert.deepEqual(deal(attack, {rules: [radiant], d20: 20, rolls: [4, 3]}).byType, {radiant: 4, fire: 3}, "the weapon's own part");
});

test("damage dice at their highest: every die of a type, or that many of those rolled", () => {
  const typed = rule({domains: ["damage"], outcome: "maximum", damageTypes: ["fire"]});
  const attack = blade([part("edge", dice(1, 6), "slashing", {provenance: "weapon-base"}), part("ember", dice(2, 6), "fire")]);
  const one = deal(attack, {rules: [typed], rolls: [2]});
  assert.deepEqual([one.byType, one.asked], [{slashing: 2, fire: 12}, ["1d6"]]);
  assert.deepEqual(deal(spell([part("bolt", dice(3, 8), "fire")]), {rules: [typed]}).byType, {fire: 24}, "a save's damage too");
  const two = rule({domains: ["damage"], outcome: "maximum", count: 2});
  const some = deal(spell([part("bolt", dice(3, 8), "fire")]), {rules: [two], rolls: [faces(8, 7, 2, 3)]});
  assert.deepEqual([some.byType, some.asked], [{fire: 23}, ["3d8"]], "the two lowest, with no new roll");
  assert.deepEqual([issue(two.data), issue({...two.data, count: 0}), issue({...two.data, domains: ["healing"]}), issue({domains: ["healing"], outcome: "maximum"})], [0, 1, 1, 0]);
});

test("low damage dice rolled again at or below a number, for spells too; a defender rerolls the high ones", () => {
  const low = rule({domains: ["damage"], outcome: "reroll-damage-die", threshold: 2});
  const bolt = spell([part("bolt", dice(4, 8), "fire")]);
  const again = deal(bolt, {rules: [low], rolls: [faces(8, 1, 2, 3, 8), faces(8, 5, 6)]});
  assert.deepEqual([again.total, again.asked], [22, ["4d8", "2d8"]]);
  const one = deal(bolt, {rules: [rule({...low.data, count: 1})], rolls: [faces(8, 1, 2, 3, 8), faces(8, 5)]});
  assert.deepEqual([one.total, one.asked], [18, ["4d8", "1d8"]]);
  assert.deepEqual(deal(bolt, {rules: [rule({domains: ["damage"], outcome: "reroll-damage-die"})], rolls: [faces(8, 1, 2, 3, 8)]}).asked, ["4d8"], "one without a number is an attack's, as before");
  const wary = rule({domains: ["attacked"], outcome: "reroll-damage-die", count: 1});
  const hit = deal(blade([part("edge", dice(2, 6))]), {defends: [wary], rolls: [faces(6, 3, 6), faces(6, 1)]});
  assert.deepEqual([hit.total, hit.asked], [4, ["2d6", "1d6"]]);
  assert.deepEqual(deal(blade([part("edge", dice(2, 6))]), {defends: [rule({...wary.data, threshold: 6, count: null})], rolls: [faces(6, 5, 5)]}).asked, ["2d6"]);
  assert.deepEqual([issue(low.data), issue({...low.data, threshold: 0}), issue({...wary.data, once: "turn"}), issue({...wary.data, domains: ["attacked", "damage"]})], [0, 1, 1, 1]);
});

const grant = (type, data) => ({schemaVersion: 1, id: type, type, data});
const edge = (number=2, damageType="slashing") => blade([part("edge", dice(number, 6), damageType)]);

test("a creature's own damage halved, after it is doubled, rounded down over the hit and before the target's Resistance", () => {
  const half = rule({domains: ["damage"], outcome: "half"});
  const mixed = blade([part("edge", dice(1, 6)), part("ember", dice(1, 6), "fire")]);
  assert.equal(deal(mixed, {rules: [half], rolls: [3, 4]}).taken, 3, "7 is 3, not 1 + 2 or 4");
  assert.equal(deal(mixed, {rules: [half, rule({domains: ["damage"], outcome: "double"})], rolls: [3, 4]}).taken, 7);
  assert.equal(deal(edge(), {rules: [half], defends: [grant("GrantResistance", {damageTypes: ["slashing"]})], rolls: [9]}).taken, 2, "9, 4, 2");
  assert.equal(deal(spell([part("bolt", dice(1, 6), "fire")]), {rules: [half], rolls: [5]}).taken, 2, "a save's damage too");
  assert.deepEqual([issue(half.data), issue({...half.data, domains: ["damage.received"]})], [0, 1]);
});

test("damage that never takes a creature below 1 Hit Point, even massive damage, and spends nothing that could keep it up", () => {
  const merciful = rule({domains: ["damage.weapon"], outcome: "leaves-one"});
  for ( const roll of [6, 11] ) assert.equal(deal(edge(), {rules: [merciful], hp: 5, rolls: [roll]}).taken, 4);
  const stands = {zeroHpByTarget: {"token-orc": {name: "Stubborn", mode: "set", hitPoints: 3, payment: {payerRef: "actor-orc", plan: {payments: [{path: "p", from: 1, to: 0}]}}}}};
  const {state, taken} = deal(edge(), {rules: [merciful], hp: 5, rolls: [6], durability: stands});
  assert.deepEqual([taken, state.mutationPlans.filter(plan => plan.payerRef === "actor-orc").length], [4, 0]);
  assert.equal(deal(edge(), {hp: 5, rolls: [6]}).taken, 5);
  assert.equal(deal(edge(), {rules: [merciful], hp: 20, rolls: [6]}).taken, 6);
});

test("damage that beats what keeps a creature up at 0 Hit Points: always, for a damage type, or on a Critical Hit", () => {
  const stands = {zeroHpByTarget: {"token-orc": {name: "Stubborn", mode: "set", hitPoints: 1}}, deathWardsByTarget: {"token-orc": {name: "Ward", mode: "set", hitPoints: 1}}};
  const taken = (more, options={}) => deal(edge(2, options.type), {rules: more ? [rule({domains: ["damage"], outcome: "no-last-stand", ...more})] : [], hp: 5, rolls: [6], durability: stands, ...options}).taken;
  assert.deepEqual([taken(null), taken({}), taken({}, {rolls: [12]})], [4, 5, 5]);
  assert.deepEqual([taken({damageTypes: ["fire"]}), taken({damageTypes: ["fire"]}, {type: "fire"})], [4, 5]);
  assert.deepEqual([taken({critical: true}), taken({critical: true}, {d20: 20})], [4, 5]);
  const both = {damageTypes: ["fire"], critical: true};
  assert.deepEqual([taken(both, {type: "fire"}), taken(both, {d20: 20}), taken(both, {type: "fire", d20: 20})], [4, 4, 5], "both asked for, both needed");
  const phase = {zeroHpByTarget: {"token-orc": {name: "Second form", mode: "set", hitPoints: 5, flag: "mythicPhase"}}};
  assert.equal(taken({}, {durability: phase}), 0, "a phase is no last stand");
  assert.equal(issue({domains: ["attack"], outcome: "no-last-stand"}), 1);
});

test("damage that leaves a creature at 1 names an unidentified item as players see it", () => {
  const actor = creature([rule({domains: ["damage"], outcome: "leaves-one"})]);
  Object.assign(actor.items[0], {type: "gear", name: "Rod of Mercy"});
  actor.items[0]._source = {system: {identified: false, unidentified: {name: "Odd Rod"}}};
  assert.equal(dropVerdict(actor, edge(), {}).leavesOne, "Odd Rod");
});

test("a drop only the commit makes is judged by the same verdict (standsNoChance, the plan's metadata)", async () => {
  const {rebaseActorDurabilityMutationPlan, standsNoChance} = await import("../module/resolvers/durability-resolver.mjs");
  const {state} = deal(edge(), {rules: [rule({domains: ["damage"], outcome: "leaves-one"})], hp: 20, rolls: [6]});
  const plan = rebaseActorDurabilityMutationPlan(health(5), state.mutationPlans.find(entry => entry.type === "durabilityDamage").plan);
  assert.deepEqual([plan.to, plan.zeroHpUnchecked, plan.metadata.dropVerdict], [0, true, {leavesOne: "Charm"}]);
  assert.deepEqual([standsNoChance({}, {}), standsNoChance({}, {verdict: {beats: [{}]}}), standsNoChance({notOn: ["critical"]}, {critical: true})], [false, true, true]);
});

test("damage that ignores the target's own reductions, not a reaction's", () => {
  const hide = grant("DamageReduction", {amount: 3, damageTypes: ["slashing"]});
  const pierces = more => [rule({domains: ["damage"], outcome: "ignore-reduction", ...more})];
  assert.equal(deal(edge(), {defends: [hide], rolls: [8]}).taken, 5);
  assert.equal(deal(edge(), {rules: pierces(), defends: [hide], rolls: [8]}).taken, 8);
  assert.equal(deal(edge(), {rules: pierces({damageTypes: ["fire"]}), defends: [hide], rolls: [8]}).taken, 5);
  assert.equal(deal(edge(), {rules: pierces(), defends: [hide], rolls: [8], durability: {reductionsByTarget: {"token-orc": [{amount: 2}]}}}).taken, 6);
});

test("a creature's own loss of a Resistance or an Immunity: whoever damages it, only the types named", () => {
  const lost = (outcome, ...damageTypes) => rule({domains: ["damage.received"], outcome, damageTypes});
  const taken = (defends, type="fire") => deal(edge(2, type), {defends, rolls: [8]}).taken;
  const resists = grant("GrantResistance", {damageTypes: ["fire", "cold"]});
  assert.deepEqual([taken([resists]), taken([resists, lost("ignore-resistance", "fire")]), taken([resists, lost("ignore-resistance", "fire")], "cold")], [4, 8, 4]);
  const every = grant("GrantResistance", {damageTypes: []});
  if ( !ruleIssues([every]).length ) assert.equal(taken([every, lost("ignore-resistance", "fire")]), 4, "a halving of every type stays");
  const whole = {adjustmentProfiles: {"token-orc": {...creature([lost("ignore-resistance", "fire")]).getDamageProfile(), resistances: [{id: "stone", multiplier: 0.5}]}}};
  assert.equal(deal(edge(2, "fire"), {rolls: [8], durability: whole}).taken, 4, "a halving of every type stays");
  const heals = grant("GrantImmunity", {damageTypes: ["fire"], heals: true});
  assert.deepEqual([taken([heals]), taken([heals, lost("ignore-immunity", "fire")])], [0, 8]);
  assert.equal(creature([lost("ignore-immunity", "fire")]).getDamageProfile().ignoresImmunity[0], "fire");
});

test("a hit by a margin over Armor Class is a Critical Hit, one less is not, and a miss never", () => {
  const keen = rule({domains: ["attack.weapon"], outcome: "critical-on-margin", margin: 5});
  const outcome = (ac, d20=15, more=[]) => deal(edge(), {rules: [keen, ...more], ac, d20, rolls: [6]}).state.results.attackResolution.results[0].outcome;
  assert.deepEqual([outcome(10), outcome(11), outcome(16)], ["criticalHit", "hit", "miss"]);
  assert.equal(outcome(5, 1), "criticalMiss", "a natural 1 misses still");
  assert.equal(outcome(12, 18, [rule({domains: ["attack.weapon"], outcome: "critical-range", threshold: 19})]), "criticalHit", "beside a critical range");
  assert.deepEqual([issue(keen.data), issue({...keen.data, margin: 0}), issue({...keen.data, domains: ["damage"]})], [0, 1, 1]);
});

test("one named source of Advantage or Disadvantage lifted, on either side of an attack, and on checks and saves", () => {
  const mode = (id, domain, value) => ({schemaVersion: 1, id, type: "RollMode", data: {domains: [domain], mode: value}});
  const lift = (outcome, domain, id) => rule({domains: [domain], outcome}, id ? {predicate: {equals: {path: `${outcome.slice(3)}.id`, value: id}}} : {});
  const ids = (attacker, target) => attackRollModeSources(creature(attacker), creature(target, {id: "orc"}), {type: "melee", statistic: "weapon", context: {attack: {}}}).map(entry => entry.id).sort();
  const eager = [mode("eager", "attack", "advantage"), mode("lucky", "attack", "advantage"), mode("dazed", "attack", "disadvantage")];
  assert.deepEqual(ids(eager, [lift("no-advantage", "attacked", "eager")]), ["dazed", "lucky"], "the target's");
  assert.deepEqual(ids(eager, [lift("no-advantage", "attacked")]), ["dazed"], "every one, as before");
  assert.deepEqual(ids([...eager, lift("no-advantage", "attack", "lucky")], []), ["dazed", "eager"], "the attacker's own");
  assert.deepEqual(ids(eager, [mode("blur", "attacked", "disadvantage"), lift("no-disadvantage", "attacked", "blur")]), ["dazed", "eager", "lucky"]);
  const saver = creature([mode("chill", "save", "disadvantage"), mode("fog", "save", "disadvantage"), mode("chill", "check", "disadvantage"), lift("no-disadvantage", "save", "chill"), lift("no-disadvantage", "check.agility")]);
  assert.deepEqual([["save", "save.agility"], ["check", "check.agility"], ["check", "check.might"]].map(domains => saver.getRollModes(domains).map(entry => entry.id)), [["fog"], [], ["chill"]]);
});

const modifier = (domain, value, more={}) => ({schemaVersion: 1, id: domain, type: "Modifier", data: {domains: [domain], value, modifierType: "untyped"}, ...more});

test("a range made longer or shorter: both bands, one of them, or times a number; a touch reaches farther only by its own domain", () => {
  const feet = value => ({value, unit: "ft"});
  const read = (range, rules, more={}) => {
    const actor = creature(rules);
    const item = {id: "bow", type: "action", name: "Bow", actor, system: {active: true, modifiers: [], ruleElements: [], definition: {schemaVersion: 1, id: "action:bow", label: "Bow", costs: {allOf: []}, range,
      attack: {type: "ranged", statistic: "weapon"}, targeting: {type: "single", required: true, count: 1}, ...more}}};
    actor.items.push(item);
    const {definition} = actionDefinitionFromItem(item);
    return [definition.range.normal?.value ?? definition.range.distance?.value, definition.range.long?.value ?? null];
  };
  const bow = {type: "ranged", normal: feet(80), long: feet(320)};
  assert.deepEqual([read(bow, []), read(bow, [modifier("range", 20)]), read(bow, [modifier("range.normal", 40)]), read(bow, [modifier("range.long", -100)])], [[80, 320], [100, 340], [120, 320], [80, 220]]);
  assert.deepEqual([read(bow, [modifier("range.multiplier", 2)]), read(bow, [modifier("range.multiplier", 2), modifier("range", 10)]), read(bow, [modifier("range.normal.multiplier", 1.5)])], [[160, 640], [180, 660], [120, 320]]);
  assert.deepEqual([read(bow, [modifier("range.multiplier", 0.5)]), read({type: "ranged", normal: feet(60)}, [modifier("range.multiplier", 2)])], [[40, 160], [120, null]]);
  assert.deepEqual([read(bow, [modifier("range", -30)]), read(bow, [modifier("range", -100)]), read(bow, [modifier("range", -30), modifier("range.multiplier", 0.5)])],
    [[50, 290], [5, 220], [25, 145]], "a penalty shortens both, never below 5 feet");
  assert.deepEqual([read(bow, [modifier("range.spell", -30)]), read(bow, [modifier("range.spell", -30)], {tags: ["spell"]})], [[80, 320], [50, 290]]);
  const onlySpells = modifier("range.multiplier", 2, {predicate: {tagsAny: ["spell"]}});
  assert.deepEqual([read(bow, [onlySpells]), read(bow, [onlySpells], {tags: ["spell"]})], [[80, 320], [160, 640]]);
  const touch = {type: "touch", distance: feet(5)};
  assert.deepEqual([read(touch, [modifier("reach", 5)]), read(touch, [modifier("reach.touch", 5)]), read({type: "touch"}, [modifier("reach.touch", 25)]), read({type: "reach", distance: feet(5)}, [modifier("reach.touch", 5)])],
    [[5, null], [10, null], [30, null], [5, null]]);
  assert.deepEqual([5, 10, 11].map(distance => rangeBandForDistance({type: "touch", distance: feet(10)}, distance).ok), [true, true, false], "the authority reads it");
});

test("ammunition not used up, or several pieces at once, over two stacks", async () => {
  const stack = (id, quantity) => { const item = {id, type: "gear", name: id, flags: {wildpath: {source: {subtype: "arrow"}}}, system: {quantity}, update: async changes => { item.system.quantity = changes["system.quantity"]; }}; return item; };
  const bow = {ammunition: "arrow", attack: {type: "ranged", statistic: "weapon"}};
  const shoot = async (rules, quantities, definition=bow) => {
    const stacks = quantities.map((quantity, index) => stack(`s${index}`, quantity));
    const actor = Object.assign(creature(rules, {items: stacks}), {type: "character", setFlag: async (_scope, key, value) => { actor.flags.wildpath = {[key]: value}; }});
    const lacks = lacksAmmunition(actor, definition);
    if ( !lacks ) await spendAmmunition({options: {actor}, state: {actionDefinition: definition}}, {game: {combat: {started: true, combatants: [{actor}]}}});
    return [lacks, stacks.map(item => item.system.quantity), actor.flags.wildpath?.ammunitionSpent ?? null];
  };
  assert.deepEqual(await shoot([], [2, 2]), [false, [1, 2], {s0: 1}]);
  assert.deepEqual(await shoot([modifier("ammunition", -1)], [2]), [false, [2], null], "not used up");
  assert.deepEqual(await shoot([modifier("ammunition", -1)], [0]), [true, [0], null], "it still needs one");
  assert.deepEqual(await shoot([modifier("ammunition", -2)], [0]), [false, [0], null], "its weapon makes its own");
  assert.deepEqual(await shoot([modifier("ammunition", -2)], [2]), [false, [2], null], "and leaves what its creature carries");
  assert.deepEqual(await shoot([modifier("ammunition", 2)], [2, 2]), [false, [0, 1], {s0: 2, s1: 1}]);
  assert.deepEqual(await shoot([modifier("ammunition", 2)], [1, 1]), [true, [1, 1], null], "three are needed");
  const near = Object.assign(creature([], {items: [stack("s0", 1)]}), {type: "character", auraOwners: () => [{ruleElements: [modifier("ammunition", 1)], source: null}]});
  assert.equal(lacksAmmunition(near, bow), true, "an aura's counts");
  assert.deepEqual(await shoot([modifier("ammunition", 2, {predicate: {tagsAny: ["thrown"]}})], [2]), [false, [1], {s0: 1}]);
});

test("a metal weapon's attack says so to rules and events, by its Action or the gear that grants it", () => {
  const item = (flags, id="club") => ({id, type: "action", system: {}, flags: {wildpath: flags}});
  const definition = {tags: [], attack: {type: "melee", statistic: "weapon", weapon: {category: "simple", base: "club", melee: true}}};
  const gear = {id: "case", type: "gear", system: {active: true}, flags: {wildpath: {metal: "yes"}}};
  const tagged = (own, items=[], action=definition) => attackTags(creature([], {items}), action, {item: own}).tags.includes("metal");
  assert.deepEqual([tagged(item({})), tagged(item({metal: "yes"})), tagged(item({metal: "no"})), tagged(item({grantedBy: "case"}), [gear])], [false, true, false, true]);
  assert.equal(tagged(item({metal: "yes"}), [], {attack: {type: "melee", statistic: "spell"}}), false, "only a weapon");
  const {attack} = actionCombatStatistics(creature([]), {...definition, damage: []}, {item: item({metal: "yes"})});
  assert.ok(attackEventTags({results: {}}, {attack}).includes("metal"));
  assert.equal(refusePlayerMechanics({type: "action"}, {"flags.wildpath.metal": "yes"}, {isGM: false}, {ui: {}, game: {}}), true);
});

test("a rule gives or raises a Damage Threshold", () => {
  const tough = value => modifier("defense.damageThreshold", value);
  assert.deepEqual([7, 8].map(roll => deal(edge(), {defends: [tough(8)], rolls: [roll]}).taken), [0, 8]);
  const hull = creature([tough(5)]);
  hull.system.resources.health.damageThreshold = 10;
  assert.equal(hull.getDamageProfile().damageThreshold, 15);
  assert.equal(creature([]).getDamageProfile(), null);
});

/** One hit of `parts` (`{fire: 8}`), through the profile its creature's rules and `dealer` (more profiles) make. */
const landed = (parts, defends, ...dealer) => adjustDamageResult({ok: true, code: "OK", components: Object.entries(parts)
  .map(([damageType, amount]) => ({id: damageType, amount, damageType})), context: {causes: ["attack"]}},
mergeDamageAdjustmentProfiles(creature(defends).getDamageProfile(), ...dealer)).damageResult;

test("an Immunity lowered to Resistance halves that damage once, by its attacker's rule or the creature's own", () => {
  const immune = grant("GrantImmunity", {damageTypes: ["fire"]});
  const lowers = (domain, type="fire") => rule({domains: [domain], outcome: "lower-immunity", damageTypes: [type]});
  assert.equal(deal(edge(2, "fire"), {defends: [immune], rolls: [8]}).taken, 0);
  assert.equal(deal(edge(2, "fire"), {rules: [lowers("damage")], defends: [immune], rolls: [8]}).taken, 4);
  assert.equal(deal(edge(2, "fire"), {rules: [lowers("damage", "cold")], defends: [immune], rolls: [8]}).taken, 0, "another type");
  assert.equal(deal(edge(2, "fire"), {defends: [immune, lowers("damage.received")], rolls: [8]}).taken, 4);
  const resists = grant("GrantResistance", {damageTypes: ["fire"]});
  assert.equal(landed({fire: 8}, [immune, resists, lowers("damage.received")]).total, 4, "once beside a Resistance");
  assert.equal(landed({fire: 8}, [immune], {lowersImmunity: ["fire"], ignoresResistance: ["fire"]}).total, 4, "no Resistance to ignore");
  assert.equal(landed({fire: 8}, [immune], {lowersImmunity: ["fire"], ignoresImmunity: ["fire"]}).total, 8, "ignored outright");
  assert.equal(landed({fire: 8}, [], {immunities: [{id: "all"}], lowersImmunity: ["fire"]}).total, 0, "an Immunity of every type stays");
  assert.equal(ruleIssues([lowers("damage")]).length, 0);
  assert.equal(ruleIssues([rule({domains: ["damage"], outcome: "lower-immunity"})]).length, 1, "its types are asked for");
  assert.equal(ruleIssues([rule({domains: ["attacked"], outcome: "lower-immunity", damageTypes: ["fire"]})]).length, 1);
});

test("a ceiling on what one hit deals and a threshold by damage type, beside a ward and the creature's own threshold", () => {
  const bound = (limit, amount, more={}) => grant("DamageReduction", {limit, amount, ...more});
  assert.equal(landed({fire: 30, cold: 10}, [bound("ceiling", 12)]).total, 12);
  assert.deepEqual(landed({fire: 30, cold: 10}, [bound("ceiling", 12, {damageTypes: ["fire"]})]).byDamageType, {fire: 12, cold: 10});
  assert.equal(landed({fire: 30}, [bound("ceiling", 12), bound("ceiling", 9)]).total, 9, "the lowest");
  assert.equal(landed({fire: 30}, [bound("ceiling", 12, {from: ["spell"]})]).total, 30, "from spells alone");
  assert.equal(landed({fire: 30}, [bound("ceiling", 12)], {ignoresReduction: ["*"]}).total, 12, "no reduction to ignore");
  const guarded = bound("threshold", 10, {damageTypes: ["fire"]});
  assert.deepEqual(landed({fire: 9, cold: 4}, [guarded]).byDamageType, {fire: 0, cold: 4});
  assert.deepEqual(landed({fire: 10, cold: 4}, [guarded]).byDamageType, {fire: 10, cold: 4});
  assert.equal(landed({fire: 9, cold: 4}, [guarded], {damageThreshold: 5}).total, 0, "the 4 left is under its own threshold");
  assert.equal(landed({fire: 30}, [bound("ceiling", 5)], {damageThreshold: 20}).total, 5, "the ceiling does not make a large hit small");
  assert.equal(landed({fire: 15, cold: 10}, [bound("ceiling", 1)], {damageThreshold: 20}).total, 1, "nor one of two types");
  const warded = landed({fire: 30}, [bound("ceiling", 12)], {absorptions: [{id: "ward", amount: 20}]});
  assert.deepEqual([warded.total, warded.adjustments.absorptionResults[0].absorbedAmount], [0, 12], "a ward takes no more than the ceiling lets through");
  assert.equal(ruleIssues([guarded, bound("ceiling", {type: "proficiency-bonus"})]).length, 0);
  assert.deepEqual([bound("floor", 5), bound("ceiling", 0)].map(each => ruleIssues([each]).length), [1, 1]);
});
