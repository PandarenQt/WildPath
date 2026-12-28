import {test} from "node:test";
import assert from "node:assert/strict";
import {
  TARGET_CODES,
  TARGET_DEFAULT_SELECTION,
  TARGET_OPERATIONS,
  createTargetCandidate,
  createTargetSelectionRequest,
  createTargetSet,
  refineTargetSet,
  resolveTargetEligibility
} from "../module/helpers/targeting.mjs";

function candidate(id, data={}) {
  return createTargetCandidate({
    id,
    target: {id: `token-${id}`},
    actor: {id: `actor-${id}`},
    occupiedFields: data.occupiedFields ?? [{id: `${id}:field`}],
    intersectingFields: data.intersectingFields ?? [{id: `${id}:hit`}],
    disposition: data.disposition ?? "enemy",
    kind: "creature",
    tags: data.tags ?? [],
    conditions: data.conditions ?? []
  });
}

/** A decision that keeps its target and changes how it resolves. */
const override = (targetId, type, source=null) => ({operation: TARGET_OPERATIONS.OVERRIDE, targetId, override: {type, source}});

test("default target refinement selects all eligible AoE candidates", () => {
  const set = resolveTargetEligibility(createTargetSet([
    candidate("a"), candidate("b"), candidate("c"), candidate("d")
  ]));
  const result = refineTargetSet({targetSet: set});
  assert.equal(result.finalTargets.length, 4);
  assert.equal(result.code, TARGET_CODES.OK);
});

test("deselect up to N supports optional 0, 1, and 2 choices and rejects 3", () => {
  const set = resolveTargetEligibility(createTargetSet([
    candidate("a"), candidate("b"), candidate("c"), candidate("d"), candidate("e")
  ]));
  const policy = {
    defaultSelection: TARGET_DEFAULT_SELECTION.ALL,
    allowedOperations: [TARGET_OPERATIONS.DESELECT],
    maxChoices: 2
  };

  assert.equal(refineTargetSet({targetSet: set, policy, decisions: []}).ok, true);
  assert.equal(refineTargetSet({targetSet: set, policy, decisions: [
    {operation: TARGET_OPERATIONS.DESELECT, targetId: "a"}
  ]}).ok, true);
  assert.equal(refineTargetSet({targetSet: set, policy, decisions: [
    {operation: TARGET_OPERATIONS.DESELECT, targetId: "a"},
    {operation: TARGET_OPERATIONS.DESELECT, targetId: "b"}
  ]}).ok, true);

  const invalid = refineTargetSet({targetSet: set, policy, decisions: [
    {operation: TARGET_OPERATIONS.DESELECT, targetId: "a"},
    {operation: TARGET_OPERATIONS.DESELECT, targetId: "b"},
    {operation: TARGET_OPERATIONS.DESELECT, targetId: "c"}
  ]});
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, TARGET_CODES.SELECTION_LIMIT_REACHED);
});

test("select up to N from default none enforces maximum selections", () => {
  const set = resolveTargetEligibility(createTargetSet([candidate("a"), candidate("b"), candidate("c"), candidate("d")]));
  const policy = {
    defaultSelection: TARGET_DEFAULT_SELECTION.NONE,
    allowedOperations: [TARGET_OPERATIONS.SELECT],
    maxSelections: 3
  };
  const valid = refineTargetSet({targetSet: set, policy, decisions: [
    {operation: TARGET_OPERATIONS.SELECT, targetId: "a"},
    {operation: TARGET_OPERATIONS.SELECT, targetId: "b"},
    {operation: TARGET_OPERATIONS.SELECT, targetId: "c"}
  ]});
  const invalid = refineTargetSet({targetSet: set, policy, decisions: [
    {operation: TARGET_OPERATIONS.SELECT, targetId: "a"},
    {operation: TARGET_OPERATIONS.SELECT, targetId: "b"},
    {operation: TARGET_OPERATIONS.SELECT, targetId: "c"},
    {operation: TARGET_OPERATIONS.SELECT, targetId: "d"}
  ]});

  assert.equal(valid.finalTargets.length, 3);
  assert.equal(invalid.code, TARGET_CODES.SELECTION_LIMIT_REACHED);
});

test("predicate-limited refinement rejects selecting invalid targets", () => {
  const set = resolveTargetEligibility(createTargetSet([
    candidate("ally", {disposition: "ally"}),
    candidate("enemy", {disposition: "enemy"})
  ]));
  const policy = {
    defaultSelection: TARGET_DEFAULT_SELECTION.NONE,
    allowedOperations: [TARGET_OPERATIONS.SELECT],
    selectionPredicate: {equals: {path: "disposition", value: "ally"}}
  };
  const result = refineTargetSet({targetSet: set, policy, decisions: [
    {operation: TARGET_OPERATIONS.SELECT, targetId: "enemy"}
  ]});

  assert.equal(result.ok, false);
  assert.equal(result.code, TARGET_CODES.TARGET_PREDICATE_FAILED);
});

test("selection limits can use ValueExpressions", () => {
  const set = resolveTargetEligibility(createTargetSet([candidate("a"), candidate("b"), candidate("c")]));
  const policy = {
    defaultSelection: TARGET_DEFAULT_SELECTION.NONE,
    allowedOperations: [TARGET_OPERATIONS.SELECT],
    maxSelections: {type: "context", path: "actor.proficiencyBonus"}
  };
  const result = refineTargetSet({
    targetSet: set,
    policy,
    context: {actor: {proficiencyBonus: 2}},
    decisions: [
      {operation: TARGET_OPERATIONS.SELECT, targetId: "a"},
      {operation: TARGET_OPERATIONS.SELECT, targetId: "b"},
      {operation: TARGET_OPERATIONS.SELECT, targetId: "c"}
    ]
  });
  assert.equal(result.code, TARGET_CODES.SELECTION_LIMIT_REACHED);
});

test("pure exclusion removes a target from final resolution", () => {
  const set = resolveTargetEligibility(createTargetSet([candidate("a"), candidate("b")]));
  const result = refineTargetSet({targetSet: set, decisions: [
    {operation: TARGET_OPERATIONS.EXCLUDE, targetId: "a"}
  ]});

  assert.deepEqual(result.finalTargets.map(t => t.id), ["b"]);
  assert.deepEqual(result.excluded, ["a"]);
});

test("resolution override keeps target in final set with override data", () => {
  const set = resolveTargetEligibility(createTargetSet([candidate("fighter", {disposition: "ally"})]));
  const result = refineTargetSet({targetSet: set, decisions: [
    override("fighter", "automatic-success", {type: "feature", slug: "protective-magic"})
  ]});

  assert.equal(result.finalTargets.length, 1);
  assert.equal(result.overrides.fighter[0].type, "automatic-success");
  assert.deepEqual(result.overrides.fighter[0].source, {type: "feature", slug: "protective-magic"});
});

test("mixed target result separates excluded, overridden, and normal targets", () => {
  const set = resolveTargetEligibility(createTargetSet([
    candidate("excluded"),
    candidate("protected"),
    candidate("normal-a"),
    candidate("normal-b")
  ]));
  const result = refineTargetSet({targetSet: set, decisions: [
    {operation: TARGET_OPERATIONS.EXCLUDE, targetId: "excluded"},
    override("protected", "half-damage")
  ]});

  assert.deepEqual(result.excluded, ["excluded"]);
  assert.equal(result.overrides.protected[0].type, "half-damage");
  assert.deepEqual(result.finalTargets.map(t => t.id), ["protected", "normal-a", "normal-b"]);
  assert.equal(result.targetContexts.find(ctx => ctx.target.id === "excluded").resolutionState, "excluded");
});

test("large token intersecting multiple fields appears once with merged fields", () => {
  const set = createTargetSet([
    candidate("large", {intersectingFields: [{id: "a"}], occupiedFields: [{id: "o1"}]}),
    candidate("large", {intersectingFields: [{id: "b"}], occupiedFields: [{id: "o2"}]})
  ]);
  assert.equal(set.candidates.length, 1);
  assert.deepEqual(set.candidates[0].intersectingFields.map(f => f.id), ["a", "b"]);
  assert.deepEqual(set.candidates[0].occupiedFields.map(f => f.id), ["o1", "o2"]);
});

test("target refinement does not mutate the AoE footprint", () => {
  const footprint = {id: "fireball-footprint", fields: [{id: "f1"}, {id: "f2"}]};
  const set = resolveTargetEligibility(createTargetSet([candidate("a"), candidate("b")], {footprint}));
  const result = refineTargetSet({targetSet: set, decisions: [
    {operation: TARGET_OPERATIONS.DESELECT, targetId: "a"}
  ]});

  assert.equal(result.footprint, footprint);
  assert.deepEqual(footprint.fields.map(f => f.id), ["f1", "f2"]);
});

test("selection request exposes future UI battlefield states", () => {
  const set = resolveTargetEligibility(createTargetSet([
    candidate("ally", {disposition: "ally"}),
    candidate("enemy", {disposition: "enemy"})
  ]));
  const request = createTargetSelectionRequest({
    targetSet: set,
    policy: {
      defaultSelection: TARGET_DEFAULT_SELECTION.NONE,
      allowedOperations: [TARGET_OPERATIONS.SELECT],
      selectionPredicate: {equals: {path: "disposition", value: "ally"}}
    }
  });

  assert.equal(request.candidates.find(c => c.targetId === "ally").selectable, true);
  assert.equal(request.candidates.find(c => c.targetId === "enemy").selectable, false);
});

test("selection request previews excluded, protected, and cannot-change states", () => {
  const set = resolveTargetEligibility(createTargetSet([
    candidate("excluded", {disposition: "ally"}),
    candidate("protected", {disposition: "ally"}),
    candidate("locked", {disposition: "enemy"})
  ]));
  const request = createTargetSelectionRequest({
    targetSet: set,
    policy: {
      allowedOperations: [TARGET_OPERATIONS.EXCLUDE, TARGET_OPERATIONS.OVERRIDE],
      selectionPredicate: {not: {equals: {path: "disposition", value: "enemy"}}}
    },
    decisions: [
      {operation: TARGET_OPERATIONS.EXCLUDE, targetId: "excluded"},
      override("protected", "automatic-success")
    ]
  });

  assert.deepEqual(request.currentlyExcluded, ["excluded"]);
  assert.deepEqual(request.currentlyProtected, ["protected"]);
  assert.equal(request.candidates.find(c => c.targetId === "excluded").excluded, true);
  assert.equal(request.candidates.find(c => c.targetId === "protected").protected, true);
  assert.equal(request.candidates.find(c => c.targetId === "locked").cannotChange, true);
});

test("a candidate its chooser is not shown never changes the answer about those shown", () => {
  const refine = (shown, hidden, policy, spared=[]) => refineTargetSet({policy,
    targetSet: resolveTargetEligibility(createTargetSet([...hidden.map(id => ({...candidate(id), undisclosed: true})), ...shown.map(id => candidate(id))])),
    decisions: spared.map(targetId => ({operation: TARGET_OPERATIONS.DESELECT, targetId}))});
  const kept = result => [result.ok, result.finalTargets.map(target => target.id)];
  const exactly = {minSelections: 2, maxSelections: 2};
  assert.deepEqual(kept(refine(["a", "b", "c"], ["x", "y"], exactly, ["a"])), [true, ["b", "c"]], "the hidden ones are spared");
  assert.deepEqual(kept(refine(["a", "b", "c"], ["x", "y"], {maxSelections: 2}, ["a", "b"])), [true, ["x", "c"]], "the first takes the room left");
  for ( const hidden of [[], ["x"]] ) {
    assert.equal(refine(["a", "b", "c"], hidden, exactly).code, TARGET_CODES.SELECTION_LIMIT_REACHED, "too many of those shown");
    assert.equal(refine(["a", "b", "c"], hidden, exactly, ["a", "b"]).code, TARGET_CODES.SELECTION_MINIMUM_NOT_MET, "too few");
  }
  assert.deepEqual(kept(refine(["a"], ["x"], exactly)), [true, ["x", "a"]], "fewer shown than the least kept: a hidden one still fills it");
});
