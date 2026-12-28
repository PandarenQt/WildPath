import {test} from "node:test";
import assert from "node:assert/strict";
import {darkvisionRange, failedUntilLongRest, summonerCondition} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {selectTableRows} from "../module/helpers/value-expressions.mjs";
import {actorSystem} from "./fixtures/action-pipeline.mjs";
import {assertReads, valid} from "./fixtures/converter-reads.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";

const SELF = {id: "mage", actorId: "mage", tokenId: "token-mage", disposition: "friendly"};

/** An SRD spell cast with a slot of `slot`, its d20 a `d20` and its damage 20: its final state. No distances are measured. */
function cast(definition, {slot, d20=1, targets=[]}={}) {
  valid(definition);
  let {state} = planStagedActionResolution({id: "resolution:cast", source: SELF, targets,
    actorSystem: actorSystem({pools: [2, 3, 4, 5, 6].map(level => ({id: `spell-slot.${level}`, value: 1, max: 1}))}),
    action: {id: definition.id, type: "action", name: definition.label, system: {definition: {...definition, range: {type: "special"}}}},
    configuration: {choices: {"spell-slot": {resourceId: `spell-slot.${slot}`}}}});
  for ( let [request] = state.pendingRequests; request; [request] = state.pendingRequests ) {
    const {id, type} = request.payload.rollRequest;
    ({state} = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: id, resolutionId: state.id, type, ...((type === "damage") ? {total: 20} : {natural: d20, total: d20})}}}));
  }
  assert.deepEqual(state.errors, []);
  return state;
}
const landed = state => state.mutationPlans.filter(plan => plan.type === "conditionEffect");

test("Mislead makes its caster Invisible until it attacks, deals damage or casts, though it has no target", () => {
  const [invisible, ...rest] = landed(cast(srdItem("mislead-").system.definition, {slot: 5}));
  assert.deepEqual([invisible.conditionId, invisible.target, invisible.duration, invisible.concentration.breakRemovesEffect, rest.length],
    ["invisible", "token:token-mage", {value: 1, units: "hours"}, true, 0]);
  assert.deepEqual(invisible.metadata.endsWhen, srdItem("invisibility-").system.definition.effects[0].metadata.endsWhen, "as Invisibility ends");
  assertReads(summonerCondition, {
    reads: [{text: "You gain the &amp;Reference[Invisible apply=false] condition at the same time that an illusory double of you appears where you are standing.", expected: "invisible"}],
    misses: [{text: "You gain the Invisible condition until the end of your next turn."}, {text: "A spirit appears. The target gains the Prone condition at the same time."}]});
});

test("a failed Contact Other Plane leaves its caster Incapacitated until a Long Rest; a success does not", () => {
  const {definition} = srdItem("contact-other-plane-").system;
  const [marker, incapacitated] = landed(cast(definition, {slot: 5, d20: 2, targets: [SELF]}));
  assert.deepEqual([marker.definition.restsLeft, incapacitated.conditionId, incapacitated.metadata.endsWhen],
    [1, "incapacitated", {when: "statusEnds", status: "contact-other-plane"}], "the marker counts the Long Rest and takes the condition with it");
  assert.equal(definition.effects[0].slug, "contact-other-plane");
  assert.deepEqual(landed(cast(definition, {slot: 5, d20: 20, targets: [SELF]})), []);
  assertReads(failedUntilLongRest, {
    reads: [{text: "On a failed save, you take 6d6 Psychic damage and have the &amp;Reference[Incapacitated] condition until you finish a Long Rest.", expected: "incapacitated"},
      {text: "On a failed save, the target takes 2d6 Cold damage and has the Poisoned condition until it finishes a Long Rest.", expected: "poisoned"}],
    misses: [{text: "On a failed save, you take 6d6 Psychic damage and have the Incapacitated condition until the end of your next turn."},
      {text: "On a failed save, you take 6d6 Psychic damage. You can't cast this spell again until you finish a Long Rest."}]});
});

test("the Darkvision spell gives the range its text says", () => {
  assert.equal(srdItem("darkvision-").system.definition.effects[0].ruleElements[0].data.range, 150);
  assertReads(darkvisionRange, {
    reads: [{text: "For the duration, a willing creature you touch has &amp;Reference[darkvision] with a range of 150 feet.", expected: 150}],
    misses: [{name: "a trait", text: "You have Darkvision with a range of 60 feet."}, {name: "the thing made", text: "You create an eye. It has Darkvision with a range of 30 feet."}]});
});

test("Acid Arrow's later damage grows with the slot, a dragon's with the level it casts it at", () => {
  const later = (definition, choice) => {
    const resolved = resolveActionConfiguration({definition, choices: {"spell-slot": choice}, actorSystem: actorSystem({pools: [2, 4]
      .map(level => ({id: `spell-slot.${level}`, value: 1, max: 1}))})});
    assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
    const {expression} = resolved.configuration.effectiveDefinition.effects[0].ruleElements[0].data.action.damage[0];
    const {number, faces} = selectTableRows(expression, {});
    return `${number}d${faces}`;
  };
  const {definition} = srdItem("acid-arrow-").system;
  assert.deepEqual([2, 4].map(level => later(definition, {resourceId: `spell-slot.${level}`})), ["2d4", "4d4"]);
  for ( const [dragon, level] of [["adult-black-dragon-", 3], ["ancient-black-dragon-", 4]] ) {
    const arrow = packed("srd-creatures", dragon).items.find(item => item.name.startsWith("Acid Arrow")).system.definition;
    assert.equal(later(arrow, `level-${level}`), `${level}d4`, dragon);
  }
});
