import {test} from "node:test";
import assert from "node:assert/strict";
import {
  AREA_TARGETING_CODES,
  resolveAreaTargetCandidates
} from "../module/helpers/area-targeting.mjs";
import {TARGET_OPERATIONS, refineTargetSet, resolveTargetEligibility} from "../module/helpers/targeting.mjs";

function token(id, fields, data={}) {
  return {
    id,
    target: {id: `token-${id}`},
    actor: {id: `actor-${id}`},
    occupiedFields: fields.map(field => ({id: field})),
    kind: data.kind ?? "creature",
    disposition: data.disposition ?? "enemy",
    tags: data.tags ?? [],
    conditions: data.conditions ?? []
  };
}

/** A decision that keeps its target and changes how it resolves. */
const override = (targetId, type, source=null) => ({operation: TARGET_OPERATIONS.OVERRIDE, targetId, override: {type, source}});

test("area targeting adapts physical grid intersections without mutating the footprint", () => {
  const footprint = {id: "burst", fields: [{id: "a"}, {id: "b"}, {id: "c"}]};
  const result = resolveAreaTargetCandidates({
    footprint,
    tokenFootprints: [
      token("inside", ["a"]),
      token("large", ["b", "c", "d"]),
      token("outside", ["z"])
    ]
  });

  assert.equal(result.ok, true);
  assert.equal(result.code, AREA_TARGETING_CODES.OK);
  assert.deepEqual(result.candidates.map(candidate => candidate.id), ["inside", "large"]);
  assert.deepEqual(result.targetSet.candidates.find(candidate => candidate.id === "large").intersectingFields.map(f => f.id), ["b", "c"]);
  assert.deepEqual(footprint.fields.map(field => field.id), ["a", "b", "c"]);
});

test("area targeting reports a structured failure when no footprint fields exist", () => {
  const result = resolveAreaTargetCandidates({footprint: {id: "empty", fields: []}, tokenFootprints: [token("a", ["a"])]});
  assert.equal(result.ok, false);
  assert.equal(result.code, AREA_TARGETING_CODES.NO_FOOTPRINT);
  assert.equal(result.targetSet.candidates.length, 0);
});

test("area targeting pipeline supports eligibility, refinement, and per-target overrides", () => {
  const footprint = {id: "fireball", fields: ["a", "b", "c", "d", "e", "f"]};
  const physical = resolveAreaTargetCandidates({
    footprint,
    tokenFootprints: [
      token("enemy-a", ["a"], {disposition: "enemy"}),
      token("enemy-b", ["b"], {disposition: "enemy"}),
      token("enemy-c", ["c"], {disposition: "enemy"}),
      token("ally-a", ["d"], {disposition: "ally"}),
      token("ally-b", ["e"], {disposition: "ally"}),
      token("crate", ["f"], {kind: "object", disposition: "neutral"})
    ]
  });
  const eligible = resolveTargetEligibility(physical.targetSet, {kinds: ["creature"]});
  const refinement = refineTargetSet({
    targetSet: eligible,
    policy: {
      allowedOperations: [TARGET_OPERATIONS.OVERRIDE],
      selectionPredicate: {equals: {path: "disposition", value: "ally"}},
      maxChoices: 2
    },
    decisions: [
      override("ally-a", "automatic-success", {type: "feature", slug: "protect"}),
      override("ally-b", "zero-damage", {type: "feature", slug: "protect"})
    ]
  });

  assert.equal(physical.ok && refinement.ok, true);
  assert.equal(physical.candidates.length, 6);
  assert.equal(eligible.candidates.filter(candidate => candidate.eligibility.ok).length, 5);
  assert.equal(refinement.finalTargets.length, 5);
  assert.equal(Object.keys(refinement.overrides).length, 2);
  assert.deepEqual(refinement.unchanged.map(target => target.id), ["enemy-a", "enemy-b", "enemy-c"]);
});
