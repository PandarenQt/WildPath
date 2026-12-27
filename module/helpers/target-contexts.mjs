import {clonePlain} from "./values.mjs";

/**
 * The targets a resolver answers for, copied: its `targetContexts`, else one selected context per target. `own` gives the
 * fields only that resolver reads.
 */
export function normalizeTargetContexts({targetContexts, targets}, own=() => ({})) {
  return (targetContexts.length ? targetContexts : targets.map(target => ({target, selected: true}))).map(context => ({
    target: clonePlain(context.target ?? context) ?? {},
    selected: context.selected ?? true,
    excluded: !!context.excluded,
    resolutionState: context.resolutionState ?? "normal",
    overrides: (context.overrides ?? []).map(clonePlain),
    results: (context.results ?? []).map(clonePlain),
    ...own(context)
  }));
}

/** Whether a context's target is left out of this resolution. */
export function targetContextSkipped(context) {
  return !context.selected || context.excluded || (context.resolutionState === "excluded");
}

/** Who a target is, from the target itself or the candidate that wraps it. */
export function normalizeTargetRef(target={}) {
  return {
    id: target.target?.id ?? target.id ?? target.uuid ?? null,
    uuid: target.target?.uuid ?? target.uuid ?? null,
    actorId: target.target?.actorId ?? target.actorId ?? target.actor?.id ?? null,
    tokenId: target.target?.tokenId ?? target.tokenId ?? target.token?.id ?? null,
    name: target.target?.name ?? target.name ?? target.actor?.name ?? target.token?.name ?? null,
    type: target.target?.type ?? target.type ?? target.kind ?? null
  };
}

/**
 * A resolver's damage or healing `components`, each with an amount or a failure saying what it lacks, and their total,
 * by type too (`type`: the field naming a component's type, `byType`: the result's name for the totals).
 */
export function resolveComponentAmounts(components, {codes, noun, type, byType, context}) {
  const resolved = [];
  const failures = [];
  const totals = {};
  for ( const component of components ) {
    if ( component.amount == null ) {
      failures.push({...component, ok: false, code: codes.MISSING_AMOUNT, reason: `${noun} component amount is required`});
    } else if ( component.amount < 0 ) {
      failures.push({...component, ok: false, code: codes.INVALID_COMPONENT, reason: `${noun} component amount cannot be negative`});
    } else {
      resolved.push({...component, ok: true, code: codes.OK});
      totals[component[type]] = (totals[component[type]] ?? 0) + component.amount;
    }
  }
  const code = components.length ? (failures[0]?.code ?? codes.OK) : codes.NO_COMPONENTS;
  return {
    ok: code === codes.OK,
    code,
    components: resolved,
    total: resolved.reduce((sum, component) => sum + component.amount, 0),
    [byType]: totals,
    failures,
    context: clonePlain(context) ?? {}
  };
}
