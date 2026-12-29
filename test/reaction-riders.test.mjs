import {test} from "node:test";
import assert from "node:assert/strict";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {damageProfileFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {counterattackFixture} from "./fixtures/action-runtime.mjs";

const constant = value => ({type: "constant", value});
const equals = (path, value) => ({equals: {path, value}});
/** A made-up reaction Item: its rider on the Action it answers, for a Reaction. */
const ward = (rider, {event="damage.applied", match={phase: "before", notSourceTokenId: "{self}"}, triggerPredicate=null}={}) => ({id: "ward", type: "action",
  name: "Ward", system: {active: true, definition: {schemaVersion: 1, id: "action:ward", label: "Ward",
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}, range: {type: "self"}, targeting: {type: "self"}, rider},
  ruleElements: [{schemaVersion: 1, id: "ward", type: "Trigger", data: {kind: "reaction", event, match, ...(triggerPredicate ? {triggerPredicate} : {})}}]}});
/** The fixture's 6 Slashing hit on its target of `health`, answered by `item`. */
async function hit(t, item, {health=30, reactor="target", prepare=() => {}, ...options}={}) {
  const fixture = counterattackFixture(t, {reactor, holderItems: [item], ...options});
  for ( const system of [fixture.targetSource, fixture.targetActor.system] ) system.resources.health.value = health;
  prepare(fixture);
  const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  const event = timing => record.state.metadata.reactionWindows?.find(window => window.timing === timing)?.event;
  return {...fixture, record, event, left: fixture.targetActor.system.resources.health.value};
}
const resistant = fixture => { fixture.targetActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [
  {schemaVersion: 1, id: "hide", type: "GrantResistance", data: {damageTypes: ["slashing"]}}]}]); };

const drops = path => ({triggerPredicate: equals(`event.data.${path}wouldDrop`, true)});
for ( const reactor of ["target", "bystander"] ) test(`a hit about to drop a creature is answered by ${reactor === "target" ? "it" : "a creature beside it"} before it drops, and rider.leaveAt leaves it at 1`, async t => {
  const own = reactor === "target";
  const item = ward({leaveAt: 1, ...(own ? {} : {protects: "target"})}, drops(own ? "relations.{self}." : ""));
  const saved = await hit(t, item, {health: 5, reactor});
  assert.deepEqual([saved.offers.length, saved.left, saved.holder.system.resources.reaction.value], [1, 1, 0]);
  const spared = await hit(t, item, {health: 7, reactor});
  assert.deepEqual([spared.offers.length, spared.left], [0, 1], "7 less 6 drops nobody, so nobody is asked");
});

test("the Hit Points left are told after Resistance, and the save's result when there was one", async t => {
  const item = ward({leaveAt: 1}, drops("relations.{self}."));
  assert.equal((await hit(t, item, {health: 5, prepare: resistant})).offers.length, 0, "3 of the 6 leave it at 2");
  const told = await hit(t, ward({leaveAt: 1}), {health: 20, prepare: ({action}) => {
    delete action.system.definition.attack;
    Object.assign(action.system.definition, {save: {ability: "fortitude", dc: {value: 40}}, damage: [{id: "breath", expression: constant(8),
      damageType: "fire", provenance: "spell-base", saveOutcomePolicy: {success: "half", failure: "full"}}]});
  }});
  const {healthComing: health, wouldDrop, saveSuccess, relations} = told.event("before-damage").data;
  assert.deepEqual([health.from, health.to, wouldDrop, saveSuccess], [20, 12, false, false]);
  assert.deepEqual([relations["target-token"].healthComing.to, relations["target-token"].saveSuccess], [12, false]);
});

test("a redirect moves a share of the damage, as another type, and the rest stays", async t => {
  const item = ward({redirectDamage: {to: "self", share: 0.5, damageType: "necrotic"}, protects: "target"});
  // The reactor resists Slashing, not the Necrotic it takes.
  const shared = await hit(t, item, {reactor: "bystander", prepare: ({holder}) => resistant({targetActor: holder})});
  assert.deepEqual([shared.left, shared.holder.system.resources.health.value], [27, 17]);
  const whole = await hit(t, ward({redirectDamage: {to: "self"}, protects: "target"}), {reactor: "bystander", prepare: ({holder}) => resistant({targetActor: holder})});
  assert.deepEqual([whole.left, whole.holder.system.resources.health.value], [30, 17], "all 6, still Slashing, halved");
});

test("a rider's amount is multiplied, and may come off what is left after Resistance", async t => {
  assert.equal((await hit(t, ward({reduceDamage: {dice: constant(1), bonus: constant(1), multiply: 2}}))).left, 28, "(1 + 1) x 2 off the 6");
  assert.equal((await hit(t, ward({reduceDamage: {dice: constant(2)}}), {prepare: resistant})).left, 28, "(6 - 2) halved");
  assert.equal((await hit(t, ward({reduceDamage: {dice: constant(2), afterResistance: true}}), {prepare: resistant})).left, 29, "3 less 2");
});

test("rider.critical makes the hit it answers a Critical Hit, with the rest of the rider", async t => {
  const item = ward({critical: true, tags: ["overwhelmed"]}, {event: "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}"}});
  const {record} = await hit(t, item);
  assert.deepEqual(record.state.results.attackResolution.hits.map(entry => entry.outcome), ["criticalHit"]);
  assert.deepEqual(record.state.input.riderTags, ["overwhelmed"]);
});

test("rider.reducePush reads its creature's numbers", async t => {
  const item = ward({reducePush: {type: "multiply", terms: [{type: "proficiency-bonus"}, constant(5)]}},
    {event: "push.applied", match: {phase: "before", targetTokenId: "{self}"}});
  const {record} = await hit(t, item, {prepare: ({action, targetSource, targetActor}) => {
    action.system.definition.push = {distance: 20};
    for ( const system of [targetSource, targetActor.system] ) system.proficiencyBonus = 2;
  }});
  assert.deepEqual(record.state.input.pushReduction, {"target-token": 10});
});

test("a rider's numbers are refused by name when they are no number, share or type", () => {
  const issues = rider => validateActionDefinition({schemaVersion: 1, id: "action:ward", label: "Ward", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, rider}).errors.map(error => error.path);
  assert.deepEqual(issues({leaveAt: 1, reducePush: {type: "multiply", terms: [constant(5), constant(2)]}, critical: true,
    redirectDamage: {to: "self", share: 0.5, damageType: "cold"}, reduceDamage: {dice: constant(1), multiply: 2, afterResistance: true}}), []);
  for ( const [rider, path] of [[{leaveAt: 0}, "leaveAt"], [{leaveAt: "one"}, "leaveAt"], [{reducePush: "far"}, "reducePush"], [{critical: 1}, "critical"],
    [{redirectDamage: {to: "self", share: 1}}, "redirectDamage.share"], [{redirectDamage: {to: "self", damageType: 3}}, "redirectDamage.damageType"],
    [{attackPenalty: {dice: constant(1), multiply: 0}}, "attackPenalty.multiply"],
    [{reduceDamage: {all: true, afterResistance: true}}, "reduceDamage.afterResistance"]] ) assert.deepEqual(issues(rider), [`rider.${path}`], path);
});
