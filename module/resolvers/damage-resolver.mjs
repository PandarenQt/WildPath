import {normalizeTargetContexts, normalizeTargetRef, resolveComponentAmounts, targetContextSkipped} from "../helpers/target-contexts.mjs";
import {clonePlain, finiteNumber, uniqueStrings} from "../helpers/values.mjs";

export const DAMAGE_RESOLVER_CODES = Object.freeze({
  OK: "OK",
  NO_COMPONENTS: "NO_COMPONENTS",
  NO_TARGETS: "NO_TARGETS",
  NO_DAMAGEABLE_TARGETS: "NO_DAMAGEABLE_TARGETS",
  TARGET_SKIPPED: "TARGET_SKIPPED",
  INVALID_COMPONENT: "INVALID_COMPONENT",
  MISSING_AMOUNT: "MISSING_AMOUNT"
});

export const DAMAGE_COMPONENT_PROVENANCE = Object.freeze({
  WEAPON_BASE: "weapon-base",
  SPELL_BASE: "spell-base",
  FEATURE: "feature",
  EFFECT: "effect",
  ADDITIONAL: "additional",
  UNKNOWN: "unknown"
});

export const DAMAGE_SCALING_CATEGORIES = Object.freeze({
  NONE: "none",
  WEAPON_SIZE: "weapon-size"
});

/* -------------------------------------------- */

export function resolveDamageComponents({components=[], context={}}={}) {
  return resolveComponentAmounts(components.map(normalizeDamageComponent),
    {codes: DAMAGE_RESOLVER_CODES, noun: "damage", type: "damageType", byType: "byDamageType", context});
}

/* -------------------------------------------- */

export function resolveDamageTargets({
  components=[],
  targetContexts=[],
  targets=[],
  context={},
  componentsForTarget=null
}={}) {
  const contexts = normalizeTargetContexts({targetContexts, targets}, damageFields);
  if ( !contexts.length ) {
    return {
      ok: false,
      code: DAMAGE_RESOLVER_CODES.NO_TARGETS,
      results: [],
      totals: {},
      failures: [],
      skipped: []
    };
  }

  // A target given several of the Action's instances (Magic Missile's darts) takes each as its own hit: one result per
  // instance, so each is its own damage for its concentration, a save its damage repeats, and its death saves. Components
  // naming different `metadata.damageInstance` values (two of Prismatic Spray's rays) split the same way, each its own
  // result; untagged components join the first.
  const results = contexts.flatMap(targetContext => {
    const own = (typeof componentsForTarget === "function") ? componentsForTarget(targetContext, components) : components;
    // None of its damage is meant for this creature (each part another creature's: the rays they drew): it takes none.
    if ( components.length && !own.length ) return [{ok: true, code: DAMAGE_RESOLVER_CODES.TARGET_SKIPPED,
      target: normalizeTargetRef(targetContext.target), targetContext,
      components: [], total: 0, byDamageType: {}, reason: "none of its damage is for this target"}];
    // A part one creature gets (`metadata.oneTarget`: a held die) is dealt with its first instance only.
    return Array.from({length: targetContext.instances ?? 1}, (_, i) => damageInstanceGroups(i ? own.filter(component => !component?.metadata?.oneTarget) : own)
      .map(group => resolveDamageTarget({components: group, targetContext, context}))).flat();
  });
  const attempted = results.filter(result => result.code !== DAMAGE_RESOLVER_CODES.TARGET_SKIPPED);
  const failures = attempted.filter(result => !result.ok);
  const skipped = results.filter(result => result.code === DAMAGE_RESOLVER_CODES.TARGET_SKIPPED);
  const code = failures[0]?.code ?? (attempted.length ? DAMAGE_RESOLVER_CODES.OK : DAMAGE_RESOLVER_CODES.NO_DAMAGEABLE_TARGETS);
  const totals = {};
  for ( const result of attempted.filter(entry => entry.ok) ) totals[result.target.id] = (totals[result.target.id] ?? 0) + result.total;

  return {
    ok: attempted.length > 0 && failures.length === 0,
    code,
    results,
    totals,
    failures,
    skipped
  };
}

/* -------------------------------------------- */

/** Components grouped by `metadata.damageInstance`, untagged ones with the first group; one group when one or none is named. */
function damageInstanceGroups(components) {
  const groups = new Map();
  for ( const component of components ) {
    const key = component?.metadata?.damageInstance ?? null;
    groups.set(key, [...(groups.get(key) ?? []), component]);
  }
  const untagged = groups.get(null) ?? [];
  groups.delete(null);
  if ( groups.size < 2 ) return [components];
  return [...groups.values()].map((group, index) => (index ? group : [...untagged, ...group]));
}

function resolveDamageTarget({components, targetContext, context}) {
  if ( targetContextSkipped(targetContext) ) {
    return {
      ok: true,
      code: DAMAGE_RESOLVER_CODES.TARGET_SKIPPED,
      target: normalizeTargetRef(targetContext.target),
      targetContext,
      components: [],
      total: 0,
      byDamageType: {},
      reason: "target is not selected for this resolution"
    };
  }

  const damage = resolveDamageComponents({
    components,
    context: {
      ...context,
      target: normalizeTargetRef(targetContext.target)
    }
  });
  return {
    ...damage,
    target: normalizeTargetRef(targetContext.target),
    targetContext
  };
}

function normalizeDamageComponent(component={}) {
  const rolled = finiteNumber(component.rolled ?? component.roll);
  const bonus = finiteNumber(component.bonus ?? component.flat) ?? 0;
  const amount = finiteNumber(component.amount ?? component.total ?? component.value) ?? (rolled == null ? null : rolled + bonus);
  const scalingCategory = component.scalingCategory
    ?? (component.weaponSizeScalable ? DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE : DAMAGE_SCALING_CATEGORIES.NONE);
  return {
    id: component.id == null ? null : String(component.id),
    amount,
    rolled,
    bonus,
    dice: component.dice ? normalizeDamageDice(component.dice) : null,
    damageType: String(component.damageType ?? component.type ?? "untyped"),
    provenance: component.provenance ?? DAMAGE_COMPONENT_PROVENANCE.UNKNOWN,
    scalingCategory,
    scalingCategories: uniqueStrings([
      ...(component.scalingCategories ?? []),
      scalingCategory
    ]).filter(category => category !== DAMAGE_SCALING_CATEGORIES.NONE),
    weaponSizeScalable: component.weaponSizeScalable ?? scalingCategory === DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE,
    source: component.source ? clonePlain(component.source) : null,
    tags: uniqueStrings(component.tags ?? []),
    metadata: clonePlain(component.metadata ?? {}) ?? {},
    ...(component.ignoreResistance ? {ignoreResistance: true} : {}),
    ...(component.ignoreImmunity ? {ignoreImmunity: true} : {}),
    ...((component.unreducible === true) ? {unreducible: true} : {}),
    // All its creature had, for its card to say so.
    ...((component.toZero === true) ? {toZero: true} : {})
  };
}

function normalizeDamageDice(dice={}) {
  return {
    number: Math.max(Math.floor(finiteNumber(dice.number ?? dice.count) ?? 0), 0),
    faces: Math.max(Math.floor(finiteNumber(dice.faces ?? dice.sides) ?? 0), 0),
    formula: dice.formula ?? null,
    metadata: clonePlain(dice.metadata ?? {}) ?? {}
  };
}

/** What damage reads of a target's context beyond the shared fields. */
function damageFields(context) {
  return {
    ...(Number.isInteger(context.instances) && (context.instances > 0) ? {instances: context.instances} : {}),
    // Which of them it is, when each was its own attack (Scorching Ray's rays): its own damage roll (`damage.byInstance`).
    ...(Number.isInteger(context.instance) ? {instance: context.instance} : {})
  };
}
