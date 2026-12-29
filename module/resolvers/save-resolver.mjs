import {normalizeTargetContexts, normalizeTargetRef, targetContextSkipped} from "../helpers/target-contexts.mjs";
import {clonePlain, finiteNumber} from "../helpers/values.mjs";

export const SAVE_RESOLVER_CODES = Object.freeze({
  OK: "OK",
  NO_TARGETS: "NO_TARGETS",
  NO_SAVEABLE_TARGETS: "NO_SAVEABLE_TARGETS",
  TARGET_SKIPPED: "TARGET_SKIPPED",
  MISSING_SAVE_TOTAL: "MISSING_SAVE_TOTAL",
  MISSING_DC: "MISSING_DC"
});

export const SAVE_OUTCOMES = Object.freeze({
  CRITICAL_SUCCESS: "criticalSuccess",
  SUCCESS: "success",
  FAILURE: "failure",
  CRITICAL_FAILURE: "criticalFailure"
});

export const SAVE_DEFAULT_POLICY = Object.freeze({
  successOnTie: true,
  naturalCriticalSuccesses: false,
  naturalCriticalFailures: false,
  criticalSuccessThreshold: 20,
  criticalFailureThreshold: 1
});

/* -------------------------------------------- */

export function resolveSaveAgainstDC({
  roll,
  dc,
  target=null,
  policy={},
  context={}
}={}) {
  const normalizedRoll = normalizeSaveRoll(roll);
  const normalizedDC = normalizeSaveDC(dc);
  const targetRef = target ? normalizeTargetRef(target) : null;

  if ( normalizedRoll.total == null ) {
    return saveFailure(SAVE_RESOLVER_CODES.MISSING_SAVE_TOTAL, {
      roll: normalizedRoll,
      dc: normalizedDC,
      target: targetRef,
      context,
      reason: "save total is required"
    });
  }
  if ( normalizedDC.value == null ) {
    return saveFailure(SAVE_RESOLVER_CODES.MISSING_DC, {
      roll: normalizedRoll,
      dc: normalizedDC,
      target: targetRef,
      context,
      reason: "save DC is required"
    });
  }

  const activePolicy = normalizePolicy(policy);
  // A total floor (Indomitable Might) counts when judged, after anything that changed the roll.
  const total = (normalizedRoll.totalMinimum != null) ? Math.max(normalizedRoll.total, normalizedRoll.totalMinimum) : normalizedRoll.total;
  const margin = total - normalizedDC.value;
  // The d20 as it counts (a floored natural 1 is no critical failure); `die` stays as rolled.
  const counted = (normalizedRoll.die == null) ? null : Math.max(normalizedRoll.die, normalizedRoll.naturalMinimum ?? 0);
  const criticalSuccess = isNaturalCriticalSuccess(counted, activePolicy);
  const criticalFailure = isNaturalCriticalFailure(counted, activePolicy);
  // A roll a foe's feature made fail (`forcedFail`) fails, whatever it shows.
  const outcome = normalizedRoll.metadata?.forcedFail ? SAVE_OUTCOMES.FAILURE : saveOutcome({criticalSuccess, criticalFailure, margin, policy: activePolicy});

  return {
    ok: true,
    code: SAVE_RESOLVER_CODES.OK,
    outcome,
    success: outcome === SAVE_OUTCOMES.CRITICAL_SUCCESS || outcome === SAVE_OUTCOMES.SUCCESS,
    critical: outcome === SAVE_OUTCOMES.CRITICAL_SUCCESS || outcome === SAVE_OUTCOMES.CRITICAL_FAILURE,
    margin,
    // The roll as rolled (what Portent or Bardic Inspiration changes later), and the total it was judged at (its floor).
    roll: normalizedRoll,
    total,
    dc: normalizedDC,
    target: targetRef,
    context: clonePlain(context) ?? {}
  };
}

/* -------------------------------------------- */

export function resolveSaveTargets({
  roll=null,
  targetContexts=[],
  targets=[],
  dc=null,
  dcKey="save",
  saveKey=null,
  policy={},
  context={}
}={}) {
  const contexts = normalizeTargetContexts({targetContexts, targets}, saveFields);
  if ( !contexts.length ) {
    return {
      ok: false,
      code: SAVE_RESOLVER_CODES.NO_TARGETS,
      results: [],
      successes: [],
      failures: [],
      criticals: [],
      invalid: [],
      skipped: []
    };
  }

  const results = contexts.map(targetContext => resolveSaveTarget({
    roll,
    targetContext,
    dc,
    dcKey,
    saveKey,
    policy,
    context
  }));
  const attempted = results.filter(result => result.code !== SAVE_RESOLVER_CODES.TARGET_SKIPPED);
  const invalid = attempted.filter(result => !result.ok);
  const successes = attempted.filter(result => result.ok && result.success);
  const failures = attempted.filter(result => result.ok && !result.success);
  const criticals = attempted.filter(result => result.ok && result.critical);
  const skipped = results.filter(result => result.code === SAVE_RESOLVER_CODES.TARGET_SKIPPED);
  const code = invalid[0]?.code ?? (attempted.length ? SAVE_RESOLVER_CODES.OK : SAVE_RESOLVER_CODES.NO_SAVEABLE_TARGETS);

  return {
    ok: attempted.length > 0 && invalid.length === 0,
    code,
    results,
    successes,
    failures,
    criticals,
    invalid,
    skipped
  };
}

/* -------------------------------------------- */

/**
 * A target whose overrides say `succeed-instead` (Legendary Resistance; a creature's own offer, Ring of Evasion) turns a
 * failure, even an automatic one, into a success; `succeededBy` names what did when the override names it.
 */
function resolveSaveTarget(options) {
  const result = resolveSaveTargetRoll(options);
  if ( !result.ok || (result.success !== false) ) return result;
  const override = (result.targetContext?.overrides ?? []).find(entry => entry?.type === "succeed-instead");
  return override ? succeedInstead(result, override.name) : result;
}

/** A failed save or check turned into a success, `name` what did it. */
export function succeedInstead(result, name=null) {
  return {...result, outcome: SAVE_OUTCOMES.SUCCESS, success: true, succeededInstead: true, ...(name ? {succeededBy: String(name)} : {})};
}

function resolveSaveTargetRoll({roll, targetContext, dc, dcKey, saveKey, policy, context}) {
  if ( targetContextSkipped(targetContext) ) {
    return {
      ok: true,
      code: SAVE_RESOLVER_CODES.TARGET_SKIPPED,
      outcome: null,
      success: false,
      critical: false,
      margin: null,
      roll: normalizeSaveRoll(roll),
      dc: null,
      target: normalizeTargetRef(targetContext.target),
      targetContext,
      context: clonePlain(context) ?? {},
      reason: "target is not selected for this resolution"
    };
  }

  const targetDC = resolveTargetSaveDC(targetContext, dcKey, dc);
  // An automatic success (Careful Spell) needs no roll either.
  if ( targetContext.overrides.some(override => override?.type === "automatic-success") ) return {
    ok: true,
    code: SAVE_RESOLVER_CODES.OK,
    outcome: SAVE_OUTCOMES.SUCCESS,
    success: true,
    critical: false,
    automatic: true,
    margin: null,
    roll: null,
    dc: normalizeSaveDC(targetDC),
    target: normalizeTargetRef(targetContext.target),
    targetContext,
    context: clonePlain(context) ?? {}
  };
  // An automatic failure (a Stunned creature's Might save) needs no roll.
  if ( targetContext.overrides.some(override => override?.type === "automatic-failure") ) return {
    ok: true,
    code: SAVE_RESOLVER_CODES.OK,
    outcome: SAVE_OUTCOMES.FAILURE,
    success: false,
    critical: false,
    automatic: true,
    margin: null,
    roll: null,
    dc: normalizeSaveDC(targetDC),
    target: normalizeTargetRef(targetContext.target),
    targetContext,
    context: clonePlain(context) ?? {}
  };
  const targetRoll = resolveTargetSaveRoll(targetContext, saveKey, roll);
  return {
    ...resolveSaveAgainstDC({
      roll: targetRoll,
      dc: targetDC,
      target: targetContext.target,
      policy,
      context
    }),
    targetContext
  };
}

function saveOutcome({criticalSuccess, criticalFailure, margin, policy}) {
  if ( criticalSuccess ) return SAVE_OUTCOMES.CRITICAL_SUCCESS;
  if ( criticalFailure ) return SAVE_OUTCOMES.CRITICAL_FAILURE;
  const succeeds = policy.successOnTie ? margin >= 0 : margin > 0;
  return succeeds ? SAVE_OUTCOMES.SUCCESS : SAVE_OUTCOMES.FAILURE;
}

function saveFailure(code, {roll, dc, target, context, reason}) {
  return {
    ok: false,
    code,
    outcome: null,
    success: false,
    critical: false,
    margin: null,
    roll,
    dc,
    target,
    context: clonePlain(context) ?? {},
    reason
  };
}

function resolveTargetSaveRoll(targetContext, saveKey, fallback) {
  const key = saveKey ?? targetContext.saveKey ?? targetContext.ability ?? targetContext.target?.saveKey ?? targetContext.target?.ability ?? null;
  const sources = [
    targetContext.roll,
    targetContext.save,
    key ? targetContext.saves?.[key] : null,
    targetContext.target?.roll,
    targetContext.target?.save,
    key ? targetContext.target?.saves?.[key] : null,
    targetContext.target?.target?.save,
    key ? targetContext.target?.target?.saves?.[key] : null,
    targetContext.target?.actor?.save,
    key ? targetContext.target?.actor?.saves?.[key] : null,
    fallback
  ];
  return normalizeSaveRoll(sources.find(source => source != null));
}

function resolveTargetSaveDC(targetContext, dcKey, fallback) {
  const key = dcKey ?? "save";
  const sources = [
    targetContext.dc,
    targetContext.dcs?.[key],
    targetContext.target?.dc,
    targetContext.target?.dcs?.[key],
    targetContext.target?.target?.dc,
    targetContext.target?.target?.dcs?.[key],
    targetContext.target?.actor?.dc,
    targetContext.target?.actor?.dcs?.[key],
    fallback
  ];
  return normalizeSaveDC(sources.find(source => source != null));
}

function normalizeSaveRoll(roll={}) {
  if ( typeof roll === "number" ) roll = {total: roll};
  return {
    total: finiteNumber(roll?.total),
    ...((finiteNumber(roll?.totalMinimum) > 1) ? {totalMinimum: finiteNumber(roll.totalMinimum)} : {}),
    // Its d20's floor (Trance of Order), which a death save's natural 1 and a Portent read.
    ...((finiteNumber(roll?.naturalMinimum) > 1) ? {naturalMinimum: finiteNumber(roll.naturalMinimum)} : {}),
    die: finiteNumber(roll?.die ?? roll?.natural ?? roll?.d20),
    ability: roll?.ability ?? roll?.slug ?? roll?.key ?? null,
    formula: roll?.formula ?? null,
    mode: roll?.mode ?? null,
    statistic: roll?.statistic ? clonePlain(roll.statistic) : null,
    modifiers: (roll?.modifiers ?? []).map(clonePlain),
    metadata: clonePlain(roll?.metadata ?? {}) ?? {}
  };
}

function normalizeSaveDC(dc={}) {
  if ( typeof dc === "number" ) dc = {value: dc};
  return {
    value: finiteNumber(dc?.value ?? dc?.dc ?? dc?.total),
    slug: dc?.slug ?? dc?.key ?? "save",
    ability: dc?.ability ?? null,
    label: dc?.label ?? null,
    source: dc?.source ? clonePlain(dc.source) : null,
    metadata: clonePlain(dc?.metadata ?? {}) ?? {}
  };
}

function normalizePolicy(policy={}) {
  return {
    ...SAVE_DEFAULT_POLICY,
    ...clonePlain(policy)
  };
}

/** What a save reads of a target's context beyond the shared fields. */
function saveFields(context) {
  return {
    roll: context.roll != null ? clonePlain(context.roll) : null,
    save: context.save != null ? clonePlain(context.save) : null,
    saves: clonePlain(context.saves ?? null),
    dc: context.dc != null ? clonePlain(context.dc) : null,
    dcs: clonePlain(context.dcs ?? null),
    ability: context.ability ?? null,
    saveKey: context.saveKey ?? null
  };
}

function isNaturalCriticalSuccess(die, policy) {
  if ( die == null || !policy.naturalCriticalSuccesses ) return false;
  return die >= policy.criticalSuccessThreshold;
}

function isNaturalCriticalFailure(die, policy) {
  if ( die == null || !policy.naturalCriticalFailures ) return false;
  return die <= policy.criticalFailureThreshold;
}
