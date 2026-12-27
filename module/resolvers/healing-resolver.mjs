import {normalizeTargetContexts, normalizeTargetRef, resolveComponentAmounts, targetContextSkipped} from "../helpers/target-contexts.mjs";
import {clonePlain, finiteNumber, uniqueStrings} from "../helpers/values.mjs";

export const HEALING_RESOLVER_CODES = Object.freeze({
  OK: "OK",
  NO_COMPONENTS: "NO_COMPONENTS",
  NO_TARGETS: "NO_TARGETS",
  NO_HEALABLE_TARGETS: "NO_HEALABLE_TARGETS",
  TARGET_SKIPPED: "TARGET_SKIPPED",
  INVALID_COMPONENT: "INVALID_COMPONENT",
  MISSING_AMOUNT: "MISSING_AMOUNT"
});

/* -------------------------------------------- */

export function resolveHealingComponents({components=[], context={}}={}) {
  return resolveComponentAmounts(components.map(normalizeHealingComponent),
    {codes: HEALING_RESOLVER_CODES, noun: "healing", type: "healingType", byType: "byHealingType", context});
}

/* -------------------------------------------- */

export function resolveHealingTargets({
  components=[],
  targetContexts=[],
  targets=[],
  context={},
  componentsForTarget=null
}={}) {
  const contexts = normalizeTargetContexts({targetContexts, targets});
  if ( !contexts.length ) {
    return {
      ok: false,
      code: HEALING_RESOLVER_CODES.NO_TARGETS,
      results: [],
      totals: {},
      failures: [],
      skipped: []
    };
  }

  const results = contexts.map(targetContext => {
    const own = (typeof componentsForTarget === "function") ? componentsForTarget(targetContext, components) : components;
    return resolveHealingTarget({components: own, targetContext, context, unmeant: components.length > 0 && !own.length});
  });
  const attempted = results.filter(result => result.code !== HEALING_RESOLVER_CODES.TARGET_SKIPPED);
  const failures = attempted.filter(result => !result.ok);
  const skipped = results.filter(result => result.code === HEALING_RESOLVER_CODES.TARGET_SKIPPED);
  const code = failures[0]?.code ?? (attempted.length ? HEALING_RESOLVER_CODES.OK : HEALING_RESOLVER_CODES.NO_HEALABLE_TARGETS);

  return {
    ok: attempted.length > 0 && failures.length === 0,
    code,
    results,
    totals: Object.fromEntries(attempted.filter(result => result.ok).map(result => [result.target.id, result.total])),
    failures,
    skipped
  };
}

/* -------------------------------------------- */

// `unmeant`: none of its Action's components is meant for it (componentsForTarget), so it is skipped as an unselected one.
function resolveHealingTarget({components, targetContext, context, unmeant=false}) {
  if ( targetContextSkipped(targetContext) || unmeant ) {
    return {
      ok: true,
      code: HEALING_RESOLVER_CODES.TARGET_SKIPPED,
      target: normalizeTargetRef(targetContext.target),
      targetContext,
      components: [],
      total: 0,
      byHealingType: {},
      reason: "target is not selected for this resolution"
    };
  }

  const healing = resolveHealingComponents({
    components,
    context: {
      ...context,
      target: normalizeTargetRef(targetContext.target)
    }
  });
  return {
    ...healing,
    target: normalizeTargetRef(targetContext.target),
    targetContext
  };
}

function normalizeHealingComponent(component={}) {
  const rolled = finiteNumber(component.rolled ?? component.roll);
  const bonus = finiteNumber(component.bonus ?? component.flat) ?? 0;
  const amount = finiteNumber(component.amount ?? component.total ?? component.value) ?? (rolled == null ? null : rolled + bonus);
  return {
    id: component.id == null ? null : String(component.id),
    amount,
    rolled,
    bonus,
    dice: component.dice ? clonePlain(component.dice) : null,
    healingType: String(component.healingType ?? component.type ?? "healing"),
    source: component.source ? clonePlain(component.source) : null,
    tags: uniqueStrings(component.tags ?? []),
    metadata: clonePlain(component.metadata ?? {}) ?? {}
  };
}
