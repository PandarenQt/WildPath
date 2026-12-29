import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {createActionResolutionState, planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {actionCombatStatistics} from "../module/helpers/combat-statistics.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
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
  const definitionOn = {...definition, targeting: {type: "multiple", required: true, count: 1}};
  const asked = [], damage = [...rolls];
  const base = createActionResolutionState({id: "resolution:deal", actorSystem: health(20), action: {id: definition.id, type: "action", name: definition.label, system: {definition: definitionOn}},
    source: {actorId: "actor-user", tokenId: "token-user"},
    targeting: {required: true, candidates: [{id: "orc", target: {id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy", defenses: {ac: {value: ac}}},
      actor: {id: "actor-orc"}, disposition: "enemy", kind: "creature"}]},
    ...(definition.attack ? {attack: {modifierTotal: 0, ...(statistics.attack.policy ? {policy: statistics.attack.policy} : {})}} : {}), ...(statistics.damage ? {damage: {...statistics.damage, modifierTotal: 0}} : {}),
    durability: {targetSystems: {"token-orc": health(hp)}, ...durability}});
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
