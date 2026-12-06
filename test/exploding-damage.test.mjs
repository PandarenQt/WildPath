import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, explodeOf} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {RESOLUTION_REQUEST_TYPES, RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {rollFormulaForRequest} from "../module/helpers/rolls.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// A damage part's exploding dice (`explode: {on, max}`): dnd5e's "x<max>=<face>" formula suffix read into it, and its
// most worked out for the creature. Synthetic documents in dnd5e's shape, in our own words.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const MOD = {type: "spellcasting-modifier"};

test("explodeOf reads a formula's x<max>=<face> suffix; any other formula, or one with no most, is not read", () => {
  assertReads(text => explodeOf(text, {spell: true}), {
    reads: [{text: "1d8x@mod=8", expected: {on: 8, max: MOD}}, {text: "2d6x3=6", expected: {on: 6, max: {type: "constant", value: 3}}}],
    misses: [{text: "1d8"}, {text: "1d8x=8", name: "no most"}, {text: "1d8x@mod", name: "no face"}, {text: "1d8x@mod=8 + 2", name: "more after it"}]
  });
});

const zap = formula => convertItem({_id: "testZapBolt00000", name: "Zap Bolt", type: "spell", img: "icons/svg/lightning.svg", effects: [],
  system: {source: SRD, identifier: "zap-bolt", level: 0, school: "evo", properties: ["vocal"], preparation: {mode: "prepared"},
    activation: {type: "action"}, duration: {units: "inst"}, range: {value: 60, units: "ft"}, target: {affects: {type: "creature", count: "1"}, template: {}},
    description: {value: "<p>Make a ranged spell attack. On a hit, the target takes 1d8 Lightning damage. Each 8 rolls one more die.</p>"},
    activities: {a: {_id: "actZapBolt000000", type: "attack", sort: 0, activation: {type: "action", override: false}, range: {override: false},
      target: {override: false, prompt: true, template: {}, affects: {}}, effects: [], consumption: {targets: []}, duration: {units: "inst", override: false},
      attack: {ability: "", type: {value: "ranged", classification: "spell"}},
      damage: {parts: [{number: 1, denomination: 8, bonus: "", types: ["lightning"], custom: {enabled: true, formula},
        scaling: {mode: "whole", number: 1, formula: ""}}]}}}}});

test("a cantrip's exploding custom formula converts to its part's explode, kept on every level's dice, with no note", () => {
  const converted = zap("1d8x@mod=8");
  const {definition} = converted.items[0].system;
  const [part] = definition.damage;
  assert.deepEqual(part.explode, {on: 8, max: MOD});
  assert.deepEqual(part.expression.rows[17], {type: "dice", number: 4, faces: 8}, "the cantrip's later dice in the same part");
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  assert.ok(!JSON.stringify(converted.notes ?? []).includes("explode"), JSON.stringify(converted.notes));
  // Unbounded explosion is not read: the note stays and no explode is written.
  const unbounded = zap("1d8x=8");
  assert.equal(unbounded.items[0].system.definition.damage[0].explode, undefined);
  assert.ok(JSON.stringify(unbounded).includes("its dice don't explode"));
});

test("explode validates: a face of 1 or more and a most", () => {
  const definition = explode => ({schemaVersion: 1, id: "action:burst", label: "Burst", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "burst", expression: {type: "dice", number: 1, faces: 8}, damageType: "acid", explode}]});
  assert.deepEqual(validateActionDefinition(definition({on: 8, max: MOD})).errors, []);
  for ( const bad of [{on: 0, max: 2}, {on: 8}, {max: 2}, {on: 8, max: {type: "nope"}}] ) {
    assert.ok(validateActionDefinition(definition(bad)).errors.some(error => error.path.startsWith("damage.0.explode")), JSON.stringify(bad));
  }
});

test("explode's most is worked out for its creature: a spellcasting modifier of 1 lets one 8 explode", () => {
  const plan = planStagedActionResolution({id: "resolution:burst-mod", source: {actorId: "actor-source"},
    actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [], spellcasting: {modifier: 1}},
    action: {id: "action:burst", type: "action", name: "Burst", system: {definition: {schemaVersion: 1, id: "action:burst", label: "Burst",
      costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      damage: [{id: "burst", expression: {type: "dice", number: 1, faces: 8}, damageType: "acid", explode: {on: 8, max: MOD}}]}}},
    targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}]}).state;
  const answer = (state, face) => resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: state.pendingRequests[0].id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {total: face, dice: [{number: 1, faces: 8, results: [{result: face, active: true}]}]}}}).state;
  let state = answer(plan, 8);
  assert.equal(rollFormulaForRequest(state.pendingRequests[0].payload.rollRequest).formula, "1d8");
  state = answer(state, 8);
  assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
  assert.deepEqual([state.input.damage.components[0].amount, state.input.damage.components[0].metadata.exploded], [16, 1]);
});
