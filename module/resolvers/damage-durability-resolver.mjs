import {
  preferredTargetRef,
  resolveTargetLookupValue,
  targetLabel,
  targetLookupRefs
} from "../helpers/target-actor-refs.mjs";
import {
  adjustDamageResult,
  mergeDamageAdjustmentProfiles,
  withChosenDamageTypes
} from "./damage-adjustment-resolver.mjs";
import {planConcentrationChecks} from "./concentration-resolver.mjs";
import {DAMAGE_RESOLVER_CODES} from "./damage-resolver.mjs";
import {
  createActorDamageMutationPlan,
  createActorHealingMutationPlan
} from "./durability-resolver.mjs";

export const DAMAGE_DURABILITY_RESOLUTION_CODES = Object.freeze({
  OK: "OK",
  NO_DAMAGE_RESOLUTION: "NO_DAMAGE_RESOLUTION",
  DAMAGE_RESOLUTION_FAILED: "DAMAGE_RESOLUTION_FAILED",
  DAMAGE_ADJUSTMENT_FAILED: "DAMAGE_ADJUSTMENT_FAILED",
  TARGET_ACTOR_SYSTEM_NOT_FOUND: "TARGET_ACTOR_SYSTEM_NOT_FOUND",
  DURABILITY_PLANNING_FAILED: "DURABILITY_PLANNING_FAILED"
});

export const DAMAGE_DURABILITY_MUTATION_TYPES = Object.freeze({
  DAMAGE: "durabilityDamage",
  ABSORPTION: "durabilityAbsorption"
});

/* -------------------------------------------- */

export function planDamageDurabilityMutations({
  damageResolution=null,
  targetSystems={},
  adjustments=null,
  adjustmentProfiles={},
  reductionsByTarget={},
  multipliersByTarget={},
  absorptionsByTarget={},
  concentration=null,
  resourceId="health",
  source=null,
  metadata={}
}={}) {
  if ( !damageResolution ) {
    return damageDurabilityFailure(DAMAGE_DURABILITY_RESOLUTION_CODES.NO_DAMAGE_RESOLUTION, {
      reason: "damage resolution is required",
      targetSystems,
      resourceId,
      source,
      metadata
    });
  }
  if ( damageResolution.ok === false ) {
    return damageDurabilityFailure(DAMAGE_DURABILITY_RESOLUTION_CODES.DAMAGE_RESOLUTION_FAILED, {
      reason: damageResolution.code,
      targetSystems,
      resourceId,
      source,
      metadata,
      damageResolution
    });
  }

  const mutationPlans = [];
  const failures = [];
  const skipped = [];
  const adjustedDamageResults = [];
  // One working snapshot per creature: a second result on it (damage redirected to it) builds on the first.
  const working = new Map();
  const spentReductions = new Set();
  // The working snapshot of the creature a target ref names (a ward's payer: Projected Ward's wizard), made on first use.
  const workingFor = ref => {
    const system = ref ? resolveTargetActorSystem(targetSystems, ref, {}) : null;
    if ( system && !working.has(system) ) working.set(system, clonePlain(system));
    return system ? working.get(system) : null;
  };
  for ( const damageResult of damageResolution.results ?? [] ) {
    if ( damageResult.code === DAMAGE_RESOLVER_CODES.TARGET_SKIPPED ) {
      skipped.push(clonePlain(damageResult));
      continue;
    }

    const target = damageResult.target ?? {};
    const actorSystem = resolveTargetActorSystem(targetSystems, target, damageResult);
    const planningSystem = actorSystem ? (working.get(actorSystem) ?? clonePlain(actorSystem)) : null;
    // Held before adjusting, so a ward naming this creature as its payer finds this snapshot (withPoolsHeld).
    if ( actorSystem ) working.set(actorSystem, planningSystem);
    const adjusted = adjustDamageForTarget({
      damageResult,
      target,
      adjustments,
      adjustmentProfiles,
      reductionsByTarget,
      multipliersByTarget,
      absorptionsByTarget,
      spentReductions,
      planningSystem,
      workingFor
    });
    if ( !adjusted.ok ) {
      failures.push({
        code: DAMAGE_DURABILITY_RESOLUTION_CODES.DAMAGE_ADJUSTMENT_FAILED,
        reason: adjusted.code,
        target: clonePlain(target),
        targetRefs: targetLookupRefs(target),
        failures: adjusted.failures
      });
      continue;
    }

    if ( !actorSystem ) {
      failures.push({
        code: DAMAGE_DURABILITY_RESOLUTION_CODES.TARGET_ACTOR_SYSTEM_NOT_FOUND,
        reason: `No target Actor system supplied for ${targetLabel(target)}.`,
        target: clonePlain(target),
        targetRefs: targetLookupRefs(target),
        damageResult: clonePlain(damageResult)
      });
      continue;
    }

    const mutationPlan = createActorDamageMutationPlan(planningSystem, {
      damageResult: adjusted.damageResult,
      resourceId,
      source,
      target,
      metadata: {
        originalDamageResult: clonePlain(adjusted.picked),
        damageAdjustments: adjusted.applications,
        ...metadata
      }
    });
    if ( !mutationPlan.ok ) {
      failures.push({
        code: DAMAGE_DURABILITY_RESOLUTION_CODES.DURABILITY_PLANNING_FAILED,
        reason: mutationPlan.reason,
        target: clonePlain(target),
        targetRefs: targetLookupRefs(target),
        mutationPlan
      });
      continue;
    }

    adjustedDamageResults.push(adjusted.damageResult);
    mutationPlans.push({
      type: DAMAGE_DURABILITY_MUTATION_TYPES.DAMAGE,
      resolver: "DurabilityResolver",
      targetRef: preferredTargetRef(target),
      target: clonePlain(target),
      plan: mutationPlan
    });
    applyMutationPlanToActorSystemSnapshot(planningSystem, mutationPlan);

    const absorptionPlans = createAbsorptionMutationPlans({
      actorSystem: planningSystem,
      workingFor,
      absorptionResults: adjusted.absorptionResults ?? [],
      source,
      target,
      originalDamageResult: adjusted.picked,
      adjustedDamageResult: adjusted.damageResult,
      metadata
    });
    failures.push(...absorptionPlans.failures);
    mutationPlans.push(...absorptionPlans.mutationPlans);
  }

  return {
    ok: failures.length === 0,
    code: failures[0]?.code ?? DAMAGE_DURABILITY_RESOLUTION_CODES.OK,
    mutationPlans,
    adjustedDamageResults,
    concentration: planConcentrationForAdjustedDamage({
      concentration,
      adjustedDamageResults,
      targetSystems,
      metadata
    }),
    failures,
    skipped,
    resourceId,
    metadata: clonePlain(metadata) ?? {}
  };
}

/* -------------------------------------------- */

function planConcentrationForAdjustedDamage({concentration, adjustedDamageResults, targetSystems, metadata}) {
  const options = normalizeConcentrationPlanningOptions(concentration);
  if ( !options ) return null;
  return planConcentrationChecks({
    damageResults: adjustedDamageResults,
    concentrationStates: options.states,
    targetSystems,
    policy: options.policy,
    metadata: {
      ...(clonePlain(metadata) ?? {}),
      ...(clonePlain(options.metadata) ?? {})
    }
  });
}

function normalizeConcentrationPlanningOptions(concentration) {
  if ( concentration === true ) return {states: true, policy: {}, metadata: {}};
  if ( !concentration ) return null;
  if ( typeof concentration !== "object" ) return null;

  const policyKeys = ["minimumDC", "maximumDC", "baseDC", "damageDivisor", "halfDamageDivisor", "rounding", "minimumDamage", "damageAmountPath", "saveKey", "ability"];
  const hasExplicitShape = Object.hasOwn(concentration, "states")
    || Object.hasOwn(concentration, "concentrationStates")
    || Object.hasOwn(concentration, "policy");
  const hasOnlyPolicyShape = policyKeys.some(key => Object.hasOwn(concentration, key));
  if ( hasExplicitShape || hasOnlyPolicyShape ) {
    return {
      states: concentration.states ?? concentration.concentrationStates ?? true,
      policy: concentration.policy ?? (hasOnlyPolicyShape ? concentration : {}),
      metadata: concentration.metadata ?? {}
    };
  }

  return {states: concentration, policy: {}, metadata: {}};
}

/* -------------------------------------------- */

function resolveTargetActorSystem(targetSystems, target, damageResult) {
  return resolveTargetLookupValue(targetSystems, target, damageResult, {
    selectValue: entry => entry?.system ?? entry?.actorSystem ?? entry ?? null
  });
}

/**
 * The profile with each pool's absorption (`metadata.fromPool`: DamageAbsorption) holding what that pool holds in the
 * working snapshot, so a second damage result on its creature (another dart) finds it spent by the first. Two rules
 * naming one pool share it (applyAbsorptions). The profile as given without a snapshot.
 */
function withPoolsHeld(profile, planningSystem, workingFor=() => null) {
  if ( !planningSystem || !profile.absorptions.some(entry => entry.metadata?.fromPool) ) return profile;
  // Another creature's pool (`metadata.payer`: Projected Ward's) is read from that creature's snapshot.
  const held = (id, payer) => {
    const system = payer ? workingFor(payer) : planningSystem;
    const pool = system?.resources?.[id] ?? (system?.pools ?? []).find(entry => entry.id === id);
    return Math.max(Number(pool?.value) || 0, 0);
  };
  // A payer that is the creature damaged is its own pool, the same pool its own ward of that id spends (counted once).
  const own = entry => (entry.metadata?.payer && (workingFor(entry.metadata.payer) === planningSystem)
    ? {...entry, metadata: (({payer, ...rest}) => rest)(entry.metadata)} : entry);
  return {...profile, absorptions: profile.absorptions.map(own).map(entry => (entry.metadata?.fromPool
    ? {...entry, amount: held(entry.metadata.fromPool, entry.metadata.payer)} : entry))};
}

function adjustDamageForTarget({damageResult, target, adjustments, adjustmentProfiles, reductionsByTarget={}, absorptionsByTarget={},
  multipliersByTarget={}, spentReductions=new Set(), planningSystem=null, workingFor}) {
  const targetProfile = resolveTargetLookupValue(adjustmentProfiles, target, damageResult) ?? null;
  // What a reaction took off this creature's own damage (Stone's Endurance), by its Token, and a reaction's pool taking it
  // (Projected Ward): one Reaction, one hit, so only its first damage result (Magic Missile's other darts on it keep
  // their damage).
  const once = byTarget => {
    const found = resolveTargetLookupValue(byTarget, target, damageResult) ?? null;
    if ( !found || spentReductions.has(found) || !((Number(damageResult.total) || 0) > 0) ) return null;
    spentReductions.add(found);
    return found;
  };
  const reductions = once(reductionsByTarget);
  const absorptions = once(absorptionsByTarget);
  // Doubled on this creature by its dealer's rules (damageMultiplier).
  const multiplier = resolveTargetLookupValue(multipliersByTarget, target, damageResult) ?? null;
  const profile = withPoolsHeld(mergeDamageAdjustmentProfiles(adjustments, targetProfile, ...(reductions ? [{reductions}] : []),
    ...(absorptions ? [{absorptions}] : []), ...(multiplier ? [{damageMultiplier: multiplier}] : [])), planningSystem, workingFor);
  // A type its attacker picks is picked for this creature before anything reads the result, so its damage events and
  // their tags (originalDamageResult) name the type it took, not the first option.
  const picked = withChosenDamageTypes(damageResult, profile);
  return {...adjustDamageResult(picked, profile), picked};
}

function createAbsorptionMutationPlans({
  actorSystem,
  workingFor=() => null,
  absorptionResults=[],
  source=null,
  target=null,
  originalDamageResult=null,
  adjustedDamageResult=null,
  metadata={}
}={}) {
  const mutationPlans = [];
  const failures = [];
  for ( const absorption of absorptionResults.filter(result => (result.absorbedAmount ?? 0) > 0) ) {
    // A pool's absorption spends the pool by what it took (an Arcane Ward); any other heals its resource.
    const fromPool = absorption.metadata?.fromPool;
    // Another creature's pool (Projected Ward's) is spent on that creature (withPoolsHeld found its snapshot).
    const payer = fromPool ? absorption.metadata?.payer ?? null : null;
    const system = payer ? workingFor(payer) : actorSystem;
    const spender = payer ?? target;
    const mutationPlan = (fromPool ? createActorDamageMutationPlan : createActorHealingMutationPlan)(system, {
      amount: absorption.absorbedAmount,
      resourceId: fromPool ?? absorption.resourceId ?? "health",
      source,
      target: spender,
      metadata: {
        absorption: clonePlain(absorption),
        originalDamageResult: clonePlain(originalDamageResult),
        adjustedDamageResult: clonePlain(adjustedDamageResult),
        ...metadata
      }
    });
    if ( !mutationPlan.ok ) {
      failures.push({
        code: DAMAGE_DURABILITY_RESOLUTION_CODES.DURABILITY_PLANNING_FAILED,
        reason: mutationPlan.reason,
        target: clonePlain(spender),
        targetRefs: targetLookupRefs(spender),
        absorption: clonePlain(absorption),
        mutationPlan
      });
      continue;
    }

    mutationPlans.push({
      type: DAMAGE_DURABILITY_MUTATION_TYPES.ABSORPTION,
      resolver: "DurabilityResolver",
      targetRef: preferredTargetRef(spender),
      target: clonePlain(spender),
      plan: mutationPlan
    });
    // The next builds on it: two absorptions spending one pool spend it in turn.
    applyMutationPlanToActorSystemSnapshot(system, mutationPlan);
  }
  return {mutationPlans, failures};
}

function applyMutationPlanToActorSystemSnapshot(actorSystem, mutationPlan) {
  for ( const [path, value] of Object.entries(mutationPlan?.updates ?? {}) ) {
    const systemPath = path.startsWith("system.") ? path.slice("system.".length) : path;
    setByPath(actorSystem, systemPath, value);
  }
}

function setByPath(object, path, value) {
  const parts = String(path).split(".").filter(Boolean);
  let cursor = object;
  for ( const part of parts.slice(0, -1) ) {
    if ( cursor?.[part] == null ) return;
    cursor = cursor[part];
  }
  if ( cursor && parts.length ) cursor[parts.at(-1)] = value;
}

function damageDurabilityFailure(code, {reason, targetSystems, resourceId, source, metadata, damageResolution=null}) {
  return {
    ok: false,
    code,
    mutationPlans: [],
    failures: [{
      code,
      reason,
      resourceId,
      source: source ? clonePlain(source) : null,
      metadata: clonePlain(metadata) ?? {}
    }],
    skipped: [],
    resourceId,
    damageResolution: damageResolution ? clonePlain(damageResolution) : null,
    metadata: {
      targetSystemCount: targetSystemCount(targetSystems),
      ...(clonePlain(metadata) ?? {})
    }
  };
}

function targetSystemCount(targetSystems) {
  if ( targetSystems instanceof Map || Array.isArray(targetSystems) ) return targetSystems.size ?? targetSystems.length;
  if ( targetSystems && typeof targetSystems === "object" ) return Object.keys(targetSystems).length;
  return typeof targetSystems === "function" ? null : 0;
}

function clonePlain(value) {
  if ( value == null ) return value;
  return JSON.parse(JSON.stringify(value));
}
