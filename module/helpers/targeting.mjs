import {evaluatePredicate} from "./predicates.mjs";
import {evaluateValueExpressionNumber} from "./value-expressions.mjs";

export const TARGET_CODES = Object.freeze({
  OK: "OK",
  TARGET_NOT_FOUND: "TARGET_NOT_FOUND",
  TARGET_NOT_ELIGIBLE: "TARGET_NOT_ELIGIBLE",
  TARGET_PREDICATE_FAILED: "TARGET_PREDICATE_FAILED",
  OPERATION_NOT_ALLOWED: "OPERATION_NOT_ALLOWED",
  SELECTION_LIMIT_REACHED: "SELECTION_LIMIT_REACHED",
  SELECTION_MINIMUM_NOT_MET: "SELECTION_MINIMUM_NOT_MET"
});

export const TARGET_OPERATIONS = Object.freeze({
  INCLUDE: "include",
  EXCLUDE: "exclude",
  SELECT: "select",
  DESELECT: "deselect",
  MARK: "mark",
  OVERRIDE: "override"
});

export const TARGET_DEFAULT_SELECTION = Object.freeze({
  ALL: "all",
  NONE: "none",
  PREDICATE: "predicate"
});

export const TARGET_OVERRIDE_TYPES = Object.freeze({
  AUTOMATIC_SUCCESS: "automatic-success",
  AUTOMATIC_FAILURE: "automatic-failure",
  CRITICAL_ON_HIT: "critical-on-hit",
  ADVANTAGE: "advantage",
  DISADVANTAGE: "disadvantage",
  IGNORE_DAMAGE: "ignore-damage",
  HALF_DAMAGE: "half-damage",
  ZERO_DAMAGE: "zero-damage",
  MODIFY_DAMAGE: "modify-damage",
  SKIP_CONSEQUENCE: "skip-consequence"
});

/* -------------------------------------------- */

/**
 * Normalize a physical target candidate. A candidate is not automatically a final target.
 * @param {object} data
 * @returns {object}
 */
export function createTargetCandidate(data) {
  const id = data.id ?? data.target?.id ?? data.target?.uuid;
  if ( !id ) throw new Error("TargetCandidate requires a stable id.");
  return {
    id: String(id),
    target: clonePlain(data.target ?? {id}),
    actor: data.actor ? clonePlain(data.actor) : null,
    occupiedFields: uniqueByKey(data.occupiedFields ?? []),
    intersectingFields: uniqueByKey(data.intersectingFields ?? []),
    disposition: data.disposition ?? "neutral",
    kind: data.kind ?? "creature",
    willing: !!data.willing,
    size: data.size ?? null,
    tags: [...(data.tags ?? [])],
    conditions: [...(data.conditions ?? [])],
    metadata: clonePlain(data.metadata ?? {}),
    eligibility: data.eligibility ?? {ok: true, code: TARGET_CODES.OK}
  };
}

/* -------------------------------------------- */

/**
 * Create an immutable-ish target set from candidates, de-duplicating large tokens by target id
 * while preserving all intersecting fields for debug and targeting trace output.
 * @param {object[]} candidates
 * @param {object} [options]
 * @returns {{candidates: object[], footprint: object|null, metadata: object}}
 */
export function createTargetSet(candidates=[], {footprint=null, metadata={}}={}) {
  const byId = new Map();
  for ( const raw of candidates ) {
    const candidate = createTargetCandidate(raw);
    const existing = byId.get(candidate.id);
    if ( !existing ) {
      byId.set(candidate.id, candidate);
      continue;
    }
    existing.occupiedFields = uniqueByKey([...existing.occupiedFields, ...candidate.occupiedFields]);
    existing.intersectingFields = uniqueByKey([...existing.intersectingFields, ...candidate.intersectingFields]);
  }
  return {
    candidates: [...byId.values()],
    footprint,
    metadata: clonePlain(metadata)
  };
}

/* -------------------------------------------- */

/**
 * Apply base target eligibility rules without changing physical candidate membership.
 * @param {object} targetSet
 * @param {object} [policy]
 * @param {object} [context]
 * @returns {object}
 */
export function resolveTargetEligibility(targetSet, policy={}, context={}) {
  return {
    ...targetSet,
    candidates: targetSet.candidates.map(candidate => ({
      ...cloneCandidate(candidate),
      eligibility: evaluateTargetEligibility(candidate, policy, context)
    }))
  };
}

/* -------------------------------------------- */

/* -------------------------------------------- */

export function targetSetContains(targetSet, targetId) {
  return targetSet.candidates.some(candidate => candidate.id === String(targetId));
}

/* -------------------------------------------- */

export function addTargetCandidate(targetSet, candidate) {
  return createTargetSet([...targetSet.candidates, candidate], {
    footprint: targetSet.footprint,
    metadata: targetSet.metadata
  });
}

/* -------------------------------------------- */

export function removeTargetCandidate(targetSet, targetId) {
  return {
    ...targetSet,
    candidates: targetSet.candidates.filter(candidate => candidate.id !== String(targetId)).map(cloneCandidate),
    metadata: clonePlain(targetSet.metadata ?? {})
  };
}

/* -------------------------------------------- */

export function filterTargetSet(targetSet, predicate, context={}) {
  return {
    ...targetSet,
    candidates: targetSet.candidates.filter(candidate => {
      return evaluatePredicate(predicate, targetPredicateContext(candidate, context)).ok;
    }).map(cloneCandidate),
    metadata: clonePlain(targetSet.metadata ?? {})
  };
}

/* -------------------------------------------- */

export function partitionTargetSet(targetSet, predicate, context={}) {
  const matching = [];
  const rest = [];
  for ( const candidate of targetSet.candidates ) {
    const result = evaluatePredicate(predicate, targetPredicateContext(candidate, context));
    (result.ok ? matching : rest).push(candidate);
  }
  return {
    matching: createTargetSet(matching, {footprint: targetSet.footprint, metadata: targetSet.metadata}),
    rest: createTargetSet(rest, {footprint: targetSet.footprint, metadata: targetSet.metadata})
  };
}

/* -------------------------------------------- */

export function applyTargetPredicate(targetSet, predicate, context={}) {
  const results = targetSet.candidates.map(candidate => {
    const result = evaluatePredicate(predicate, targetPredicateContext(candidate, context));
    return {
      targetId: candidate.id,
      ok: result.ok,
      code: result.code,
      reason: result.reason ?? null
    };
  });
  return {
    ok: results.every(result => result.ok),
    results,
    matching: targetSet.candidates.filter(candidate => results.find(r => r.targetId === candidate.id)?.ok).map(cloneCandidate),
    rejected: targetSet.candidates.filter(candidate => !results.find(r => r.targetId === candidate.id)?.ok)
      .map(cloneCandidate)
  };
}

/* -------------------------------------------- */

/**
 * Build structured state for future interactive targeting UI.
 * @param {object} options
 * @returns {object}
 */
export function createTargetSelectionRequest({targetSet, policy={}, decisions=[], context={}}) {
  const preview = decisions.length ? refineTargetSet({targetSet, policy, decisions, context}) : null;
  const selected = preview ? new Set(preview.selected) : defaultSelectedIds(targetSet.candidates, policy, context);
  const excluded = new Set(preview?.excluded ?? []);
  const overridden = new Set(Object.keys(preview?.overrides ?? {}));
  const allowed = new Set(policy.allowedOperations ?? [TARGET_OPERATIONS.SELECT, TARGET_OPERATIONS.DESELECT]);
  return {
    candidates: targetSet.candidates.map(candidate => {
      const eligible = !!candidate.eligibility?.ok;
      const predicate = evaluateSelectionPredicate(candidate, policy, context);
      const currentlySelected = selected.has(candidate.id);
      const selectable = eligible && predicate.ok && allowed.has(TARGET_OPERATIONS.SELECT) && !currentlySelected;
      const deselectable = eligible && predicate.ok && allowed.has(TARGET_OPERATIONS.DESELECT) && currentlySelected;
      const overridable = eligible && predicate.ok && allowed.has(TARGET_OPERATIONS.OVERRIDE);
      const excludable = eligible && predicate.ok && allowed.has(TARGET_OPERATIONS.EXCLUDE);
      return {
        targetId: candidate.id,
        eligible,
        physicallyInArea: true,
        selected: currentlySelected,
        excluded: excluded.has(candidate.id),
        selectable,
        deselectable,
        excludable,
        overridable,
        protected: overridden.has(candidate.id),
        cannotChange: !(selectable || deselectable || excludable || overridable),
        ineligibleReason: eligible ? null : candidate.eligibility?.reason ?? candidate.eligibility?.code,
        predicateReason: predicate.ok ? null : predicate.reason
      };
    }),
    currentlySelected: [...selected],
    currentlyExcluded: [...excluded],
    currentlyProtected: [...overridden],
    requiredMin: evaluateLimit(policy.minSelections ?? policy.minChoices ?? 0, context),
    allowedMax: evaluateLimit(policy.maxSelections ?? policy.maxChoices ?? targetSet.candidates.length, context),
    chooser: policy.chooser ?? "source-controller",
    reason: policy.reason ?? null,
    validation: preview?.validation ?? []
  };
}

/* -------------------------------------------- */

/**
 * Apply target refinement decisions to an eligible target set.
 * @param {object} options
 * @returns {object}
 */
export function refineTargetSet({targetSet, policy={}, decisions=[], context={}}) {
  const selected = defaultSelectedIds(targetSet.candidates, policy, context);
  const excluded = new Set();
  const overrides = new Map();
  const marks = new Map();
  const validation = [];
  const allowedOperations = new Set(policy.allowedOperations ?? [
    TARGET_OPERATIONS.SELECT,
    TARGET_OPERATIONS.DESELECT,
    TARGET_OPERATIONS.EXCLUDE,
    TARGET_OPERATIONS.INCLUDE,
    TARGET_OPERATIONS.OVERRIDE,
    TARGET_OPERATIONS.MARK
  ]);

  for ( const decision of decisions ) {
    const target = targetSet.candidates.find(candidate => candidate.id === decision.targetId);
    if ( !target ) {
      validation.push(error(TARGET_CODES.TARGET_NOT_FOUND, decision));
      continue;
    }
    if ( !target.eligibility?.ok ) {
      validation.push(error(TARGET_CODES.TARGET_NOT_ELIGIBLE, decision, target.eligibility.reason));
      continue;
    }
    if ( !allowedOperations.has(decision.operation) ) {
      validation.push(error(TARGET_CODES.OPERATION_NOT_ALLOWED, decision));
      continue;
    }
    const predicate = evaluateSelectionPredicate(target, policy, context);
    if ( !predicate.ok ) {
      validation.push(error(TARGET_CODES.TARGET_PREDICATE_FAILED, decision, predicate.reason));
      continue;
    }
    applyDecision({decision, selected, excluded, overrides, marks});
  }

  validateSelectionLimits({selected, decisions, policy, context, validation});

  const finalTargets = targetSet.candidates.filter(candidate => selected.has(candidate.id) && !excluded.has(candidate.id))
    .map(cloneCandidate);
  const shares = instanceShares({finalTargets, decisions, policy, context, validation});
  const excludedTargets = targetSet.candidates.filter(candidate => excluded.has(candidate.id)).map(cloneCandidate);
  const decisionTargetIds = new Set(decisions.map(decision => decision.targetId));
  const unchanged = targetSet.candidates.filter(candidate => {
    return selected.has(candidate.id) && !excluded.has(candidate.id) && !decisionTargetIds.has(candidate.id);
  }).map(cloneCandidate);

  return {
    ok: validation.length === 0,
    code: validation.length ? validation[0].code : TARGET_CODES.OK,
    footprint: targetSet.footprint,
    physicalCandidates: targetSet.candidates.map(cloneCandidate),
    selected: [...selected],
    excluded: [...excluded],
    finalTargets,
    excludedTargets,
    unchanged,
    overrides: Object.fromEntries([...overrides.entries()].map(([id, values]) => [id, values.map(clonePlain)])),
    marks: Object.fromEntries(marks),
    decisions: decisions.map(clonePlain),
    selectionDecisions: decisions.map(clonePlain),
    validation,
    targetContexts: buildTargetContexts(targetSet.candidates, selected, excluded, overrides, shares)
  };
}

/**
 * An Action of `policy.instances` separate hits its user shares among its targets (Magic Missile's darts): each final
 * target's share, from its select decision's `count`, else spread evenly in order (one target takes them all). Given
 * counts must each be at least 1 and add up to exactly `instances`. Null when the policy has no instances.
 * A target in `policy.sharesOf` (`{id: [ids]}`: a reflected Action's user) is not shared among: its share is the sum of
 * the listed targets' shares.
 */
function instanceShares({finalTargets, decisions, policy, context, validation}) {
  if ( policy.instances == null || !finalTargets.length ) return null;
  const instances = evaluateLimit(policy.instances, context);
  const sharesOf = policy.sharesOf ?? {};
  const shared = finalTargets.filter(candidate => !sharesOf[candidate.id]);
  const counted = new Map(decisions.filter(decision => [TARGET_OPERATIONS.SELECT, TARGET_OPERATIONS.INCLUDE].includes(decision.operation)
    && (decision.count != null)).map(decision => [decision.targetId, Number(decision.count)]));
  const shares = new Map(shared.map((candidate, index) => [candidate.id, counted.has(candidate.id) ? counted.get(candidate.id)
    : Math.floor(instances / shared.length) + ((index < (instances % shared.length)) ? 1 : 0)]));
  const values = [...shares.values()];
  for ( const candidate of finalTargets ) if ( sharesOf[candidate.id] ) {
    shares.set(candidate.id, sharesOf[candidate.id].reduce((sum, id) => sum + (shares.get(id) ?? 0), 0));
  }
  if ( counted.size && (values.some(share => !Number.isInteger(share) || (share < 1))
    || (values.reduce((sum, share) => sum + share, 0) !== instances)) ) {
    validation.push({code: TARGET_CODES.SELECTION_LIMIT_REACHED, reason: `the shares must add up to ${instances}`});
  }
  return shares;
}

/* -------------------------------------------- */

export function attachTargetOverride(decision, override, source=null) {
  return {
    operation: TARGET_OPERATIONS.OVERRIDE,
    targetId: decision.targetId ?? decision,
    override: {...override, source: source ? clonePlain(source) : override.source ?? null}
  };
}

/* -------------------------------------------- */

export function createTargetRefinementTrace(result, {label=null}={}) {
  const selected = new Set(result.selected ?? []);
  const excluded = new Set(result.excluded ?? []);
  const overrides = result.overrides ?? {};
  const marks = result.marks ?? {};
  const candidates = result.physicalCandidates ?? result.candidates ?? [];

  return {
    label,
    ok: result.ok ?? true,
    code: result.code ?? TARGET_CODES.OK,
    footprint: result.footprint ?? null,
    counts: {
      physical: candidates.length,
      selected: selected.size,
      excluded: excluded.size,
      final: result.finalTargets?.length ?? 0,
      overridden: Object.keys(overrides).length
    },
    validation: (result.validation ?? []).map(clonePlain),
    targets: candidates.map(candidate => {
      const targetOverrides = overrides[candidate.id] ?? [];
      return {
        targetId: candidate.id,
        target: clonePlain(candidate.target),
        actor: candidate.actor ? clonePlain(candidate.actor) : null,
        physicallyInArea: true,
        selected: selected.has(candidate.id),
        excluded: excluded.has(candidate.id),
        eligibility: clonePlain(candidate.eligibility ?? {ok: true, code: TARGET_CODES.OK}),
        status: targetTraceStatus(candidate, selected, excluded, targetOverrides),
        occupiedFields: candidate.occupiedFields.map(clonePlain),
        intersectingFields: candidate.intersectingFields.map(clonePlain),
        overrides: targetOverrides.map(clonePlain),
        mark: marks[candidate.id] ?? null
      };
    })
  };
}

/* -------------------------------------------- */

function evaluateTargetEligibility(candidate, policy, context) {
  if ( policy.kinds?.length && !policy.kinds.includes(candidate.kind) ) {
    return {ok: false, code: TARGET_CODES.TARGET_NOT_ELIGIBLE, reason: `kind ${candidate.kind} is not eligible`};
  }
  if ( policy.dispositions?.length && !policy.dispositions.includes(candidate.disposition) ) {
    return {ok: false, code: TARGET_CODES.TARGET_NOT_ELIGIBLE, reason: `disposition ${candidate.disposition} is not eligible`};
  }
  if ( policy.willing === true && !candidate.willing ) {
    return {ok: false, code: TARGET_CODES.TARGET_NOT_ELIGIBLE, reason: "target is not willing"};
  }
  const predicate = evaluatePredicate(policy.predicate, targetPredicateContext(candidate, context));
  if ( !predicate.ok ) return {ok: false, code: TARGET_CODES.TARGET_PREDICATE_FAILED, reason: predicate.reason};
  return {ok: true, code: TARGET_CODES.OK};
}

function evaluateSelectionPredicate(candidate, policy, context) {
  return evaluatePredicate(policy.selectionPredicate ?? policy.predicate, targetPredicateContext(candidate, context));
}

function targetPredicateContext(candidate, context) {
  return {
    ...context,
    target: candidate,
    tags: candidate.tags,
    conditions: candidate.conditions,
    disposition: candidate.disposition,
    kind: candidate.kind,
    willing: candidate.willing,
    size: candidate.size
  };
}

function defaultSelectedIds(candidates, policy, context) {
  const defaultSelection = policy.defaultSelection ?? TARGET_DEFAULT_SELECTION.ALL;
  if ( defaultSelection === TARGET_DEFAULT_SELECTION.NONE ) return new Set();
  if ( defaultSelection === TARGET_DEFAULT_SELECTION.PREDICATE ) {
    return new Set(candidates.filter(candidate => candidate.eligibility?.ok)
      .filter(candidate => evaluatePredicate(policy.defaultPredicate, targetPredicateContext(candidate, context)).ok)
      .map(candidate => candidate.id));
  }
  return new Set(candidates.filter(candidate => candidate.eligibility?.ok).map(candidate => candidate.id));
}

function applyDecision({decision, selected, excluded, overrides, marks}) {
  switch ( decision.operation ) {
    case TARGET_OPERATIONS.SELECT:
    case TARGET_OPERATIONS.INCLUDE:
      selected.add(decision.targetId);
      excluded.delete(decision.targetId);
      break;
    case TARGET_OPERATIONS.DESELECT:
      selected.delete(decision.targetId);
      break;
    case TARGET_OPERATIONS.EXCLUDE:
      selected.delete(decision.targetId);
      excluded.add(decision.targetId);
      break;
    case TARGET_OPERATIONS.OVERRIDE:
      if ( !overrides.has(decision.targetId) ) overrides.set(decision.targetId, []);
      overrides.get(decision.targetId).push(clonePlain(decision.override ?? {type: "generic"}));
      selected.add(decision.targetId);
      break;
    case TARGET_OPERATIONS.MARK:
      marks.set(decision.targetId, decision.mark ?? true);
      break;
  }
}

function validateSelectionLimits({selected, decisions, policy, context, validation}) {
  const choiceCount = new Set(decisions.map(decision => decision.targetId)).size;
  const maxChoices = policy.maxChoices == null ? Infinity : evaluateLimit(policy.maxChoices, context);
  const minChoices = policy.minChoices == null ? 0 : evaluateLimit(policy.minChoices, context);
  const maxSelections = policy.maxSelections == null ? Infinity : evaluateLimit(policy.maxSelections, context);
  const minSelections = policy.minSelections == null ? 0 : evaluateLimit(policy.minSelections, context);

  if ( choiceCount > maxChoices || selected.size > maxSelections ) {
    validation.push({code: TARGET_CODES.SELECTION_LIMIT_REACHED, reason: "too many target choices"});
  }
  if ( choiceCount < minChoices || selected.size < minSelections ) {
    validation.push({code: TARGET_CODES.SELECTION_MINIMUM_NOT_MET, reason: "not enough target choices"});
  }
}

function buildTargetContexts(candidates, selected, excluded, overrides, shares=null) {
  return candidates.filter(candidate => selected.has(candidate.id) || excluded.has(candidate.id))
    .map(candidate => ({
      target: cloneCandidate(candidate),
      selected: selected.has(candidate.id),
      excluded: excluded.has(candidate.id),
      resolutionState: excluded.has(candidate.id) ? "excluded" : "normal",
      overrides: (overrides.get(candidate.id) ?? []).map(clonePlain),
      ...(shares?.has(candidate.id) ? {instances: shares.get(candidate.id)} : {}),
      results: []
    }));
}

function targetTraceStatus(candidate, selected, excluded, overrides) {
  if ( excluded.has(candidate.id) ) return "excluded";
  if ( !candidate.eligibility?.ok ) return "ineligible";
  if ( overrides.length ) return "overridden";
  if ( selected.has(candidate.id) ) return "selected";
  return "unselected";
}

function evaluateLimit(expression, context) {
  return Math.max(Math.floor(evaluateValueExpressionNumber(expression, context, 0)), 0);
}

function error(code, decision, reason=null) {
  return {code, targetId: decision.targetId, operation: decision.operation, reason};
}

function cloneCandidate(candidate) {
  return createTargetCandidate(candidate);
}

function uniqueByKey(values) {
  const map = new Map();
  for ( const value of values ) map.set(fieldKey(value), clonePlain(value));
  return [...map.values()];
}

function fieldKey(value) {
  if ( typeof value === "string" ) return value;
  return value?.id ?? `${value?.q ?? value?.x ?? 0},${value?.r ?? value?.y ?? 0},${value?.s ?? ""}`;
}

function clonePlain(value) {
  return JSON.parse(JSON.stringify(value));
}
