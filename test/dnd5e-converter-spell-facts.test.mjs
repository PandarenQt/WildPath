import {test} from "node:test";
import assert from "node:assert/strict";
import {casterMishaps, chosenUpTo, darkvisionRange, failedUntilLongRest, summonerCondition} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {RESOLUTION_REQUEST_TYPES} from "../module/helpers/resolution-state.mjs";
import {areaSpares} from "../module/adapters/foundry-v14-hostility.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {selectTableRows} from "../module/helpers/value-expressions.mjs";
import {actorSystem} from "./fixtures/action-pipeline.mjs";
import {assertReads, valid} from "./fixtures/converter-reads.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";

const SELF = {id: "mage", actorId: "mage", tokenId: "token-mage", disposition: "friendly"};

/**
 * An SRD spell cast with a slot of `slot`, its d20s a `d20` and its other dice 20, sparing the `leaves` (by id) it asks about: its
 * final state. No distances are measured, so an area covers its `targets`.
 */
function cast(definition, {slot, d20=1, targets=[], leaves=[]}={}) {
  valid(definition);
  const wounded = {resources: {health: {value: 5, max: 40}}};
  let {state} = planStagedActionResolution({id: "resolution:cast", source: SELF,
    ...((definition.targeting?.type === "area") ? {targeting: {...definition.targeting, candidates: targets.map(target => ({id: target.id, target}))}} : {targets}),
    durability: {targetSystems: Object.fromEntries(targets.map(({actorId}) => [`actor:${actorId}`, wounded]))},
    actorSystem: actorSystem({pools: [2, 3, 4, 5, 6, 8].map(level => ({id: `spell-slot.${level}`, value: 1, max: 1}))}),
    action: {id: definition.id, type: "action", name: definition.label, system: {definition: {...definition, range: {type: "special"}}}},
    configuration: {choices: {"spell-slot": {resourceId: `spell-slot.${slot}`}}}});
  for ( let [request] = state.pendingRequests; request; [request] = state.pendingRequests ) {
    if ( request.type === RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT ) {
      ({state} = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: {decisions: leaves.map(targetId => ({operation: "deselect", targetId}))}}}));
      continue;
    }
    const {id, type} = request.payload.rollRequest;
    ({state} = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: id, resolutionId: state.id, type, ...(["damage", "healing"].includes(type) ? {total: 20} : {natural: d20, total: d20})}}}));
  }
  assert.deepEqual(state.errors, []);
  return state;
}
const FIGHTER = {id: "fighter", actorId: "fighter", tokenId: "token-fighter", disposition: "friendly"};
const OGRE = {id: "ogre", actorId: "ogre", tokenId: "token-ogre", disposition: "hostile"};
const changed = (state, type) => state.mutationPlans.filter(plan => plan.type === type).map(plan => [plan.target.actorId, plan.plan.to]);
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

test("Mass Cure Wounds heals only the creatures its caster picks, at most six", () => {
  for ( const file of ["mass-cure-wounds-", "staff-of-healing-mass-cure-wounds-"] ) {
    assert.deepEqual(srdItem(file).system.definition.targeting, {type: "area", count: 6, refinementPolicy: {requiresSelection: true}}, file);
  }
  const state = cast(srdItem("mass-cure-wounds-").system.definition, {slot: 5, targets: [FIGHTER, OGRE], leaves: ["ogre"]});
  assert.deepEqual(changed(state, "durabilityHealing"), [["fighter", 25]], "not the ogre in the Sphere");
  assertReads(chosenUpTo, {
    reads: [{text: "Choose up to six creatures in a 30-foot-radius Sphere centered on that point.", expected: 6},
      {text: "You alter time around up to six creatures of your choice in a 40-foot Cube within range.", expected: 6}],
    misses: [{text: "Up to six creatures in a 30-foot Cone make a save."}, {text: "Choose up to three creatures within range."}]});
});

test("Conjure Woodland Beings spares its caster's side, and its cast the creatures its caster leaves out", () => {
  const {definition} = srdItem("conjure-woodland-beings-cast-").system;
  definition.save.dc = {value: 13};
  const {affects} = definition.area.persistence;
  const token = (id, disposition) => ({id, disposition});
  assert.deepEqual([token("fighter", 1), token("ogre", -1)].map(other => areaSpares(affects, token("druid", 1), other)), [true, false]);
  const spared = cast(definition, {slot: 4, targets: [FIGHTER], leaves: ["fighter"]});
  assert.deepEqual(landed(spared).map(plan => plan.target), ["token:token-mage"], "nobody saves, and the spell still stands");
  const forced = cast(definition, {slot: 4, targets: [FIGHTER, OGRE], leaves: ["fighter"]});
  assert.deepEqual(changed(forced, "durabilityDamage"), [["ogre", 0]]);
});

test("Holy Aura protects the creatures its caster picks", () => {
  const {definition} = srdItem("holy-aura-create-aura-").system;
  const state = cast(definition, {slot: 8, targets: [FIGHTER, OGRE], leaves: ["ogre"]});
  assert.deepEqual(landed(state).map(plan => plan.target.id), ["fighter"]);
});

test("Meld into Stone's cast spends the slot and hurts nobody; being expelled is a free follow-up on its caster alone", () => {
  const meld = srdItem("meld-into-stone-cast-").system.definition;
  const state = cast(meld, {slot: 3});
  assert.deepEqual([landed(state).map(plan => plan.target), changed(state, "durabilityDamage")], [["token:token-mage"], []]);
  assert.deepEqual([meld.effects[0].slug, meld.effects[0].duration], ["meld-into-stone", {value: 8, units: "hours"}]);
  assert.ok(state.mutationPlans.some(plan => JSON.stringify(plan).includes("spell-slot.3")), "the slot is spent");
  // Each damage keeps the id it had before the cast was added, so Refresh items updates it in place.
  for ( const [prefix, id, expression] of [["partial", "phbsplMeldintoSt", {type: "dice", number: 6, faces: 6}],
    ["complete", "jdua8w5boo600000", {type: "constant", value: 50}]] ) {
    const {_id, name, system: {definition}} = srdItem(`meld-into-stone-${prefix}-destruction-`);
    valid(definition);
    assert.equal(_id, id);
    assert.equal(name, `Meld into Stone (${prefix} destruction)`);
    assert.deepEqual([definition.costs.allOf, definition.configuration, definition.targeting, definition.requires, definition.ends],
      [[], undefined, {type: "self"}, {hasCondition: "meld-into-stone"}, {statuses: ["meld-into-stone"]}], prefix);
    assert.deepEqual([definition.damage[0].expression, definition.damage[0].damageType, definition.effects.map(effect => effect.conditionId)],
      [expression, "force", ["prone"]], prefix);
  }
});

test("a failed Dimension Door's damage costs nothing and reaches no enemy, wherever the spell is cast from", () => {
  const creature = (file, name) => packed("srd-creatures", file).items.find(item => item.name === name);
  for ( const [from, item] of [["the spell", srdItem("dimension-door-damage-")], ["a cape", srdItem("cape-of-the-mountebank-dimension-door-damage-")],
    ["a Lich", creature("lich-mmLich0000000000", "Dimension Door (damage)")], ["a naga", creature("spirit-naga-mmSpiritNaga0000", "Dimension Door (damage)")]] ) {
    const {definition} = item.system;
    valid(definition);
    const {count, selfIfNone, notHostile} = definition.targeting;
    assert.deepEqual([definition.costs.allOf, definition.configuration ?? [], definition.metadata.followUp, count, selfIfNone, notHostile],
      [[], [], true, 2, true, true], from);
  }
  assertReads(casterMishaps, {none: [],
    reads: [{text: "Its partial destruction expels you and deals 6d6 Force damage to you.", expected: [{roll: "6d6", type: "force", expels: true, cause: "partial destruction"}]},
      {text: "If you arrive in a filled space, you and any creature traveling with you each take 4d6 Force damage, and the spell fails.", expected: [{roll: "4d6", type: "force", passenger: true}]}],
    misses: [{text: "The target takes 4d6 Force damage."}, {text: "The creature deals 6d6 Force damage to a creature near you."},
      {text: "You and any creature within 5 feet each have Resistance to Force damage."}]});
});
