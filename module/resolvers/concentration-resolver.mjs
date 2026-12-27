import {actorRef, normalizeEntityRef} from "../helpers/entity-refs.mjs";
import {preferredTargetRef, resolveTargetLookupValue} from "../helpers/target-actor-refs.mjs";
import {resolveSaveAgainstDC} from "./save-resolver.mjs";
import {collectionContents} from "../helpers/collections.mjs";
import {clonePlain, finiteNumber} from "../helpers/values.mjs";

export const CONCENTRATION_EVENT_TYPES = Object.freeze({
  SAVE_RESOLVED: "concentration.saveResolved",
  BROKEN: "concentration.broken"
});

export const CONCENTRATION_OUTCOMES = Object.freeze({
  BROKEN: "broken",
  MAINTAINED: "maintained"
});

/* -------------------------------------------- */

/**
 * The Concentration save each creature this damage hurt has to make, as damaged after its adjustments (resistance,
 * reduction, absorption). `concentrationStates`: what the runtime knows of each concentrating creature, by its refs
 * (`{actorId, actorRef?, sourceRef?, saveBonus?, saveDice?, naturalMinimum?, rollMode?}`); one without a state is not
 * concentrating. The DC is half the damage, at least 10 and at most `policy.maximumDC` (2024's 30; none in 2014).
 */
export function planConcentrationChecks({damageResolution=null, durabilityResolution=null, concentrationStates={}, policy={}}={}) {
  const adjusted = durabilityResolution?.adjustedDamageResults ?? [];
  const checkRequests = [];
  for ( const [index, damageResult] of (adjusted.length ? adjusted : damageResolution?.results ?? []).entries() ) {
    const target = damageResult.target ?? {};
    const damageTaken = finiteNumber(damageResult.total ?? damageResult.amount) ?? 0;
    if ( (damageResult.code === "TARGET_SKIPPED") || (damageResult.targetContext?.selected === false) || (damageTaken < 1) ) continue;
    const state = resolveTargetLookupValue(concentrationStates, target, damageResult);
    if ( !state ) continue;
    const targetRef = preferredTargetRef(target);
    const actorId = state.actorId ?? target.actorId ?? target.id ?? null;
    const actorReference = normalizeRef(state.actorRef) ?? actorIdRef(actorId);
    const dc = Math.max(10, Math.floor(damageTaken / 2));
    checkRequests.push({
      id: `concentration-check:${targetRef ?? index}:${index}`,
      type: "damage",
      actorId,
      actorRef: actorReference,
      sourceRef: normalizeRef(state.sourceRef) ?? actorReference,
      originRef: normalizeRef(state.originRef),
      target: clonePlain(target),
      targetRef,
      damageTaken,
      dc: (policy.maximumDC == null) ? dc : Math.min(dc, policy.maximumDC),
      saveKey: policy.saveKey ?? "concentration",
      ability: policy.ability ?? "con",
      saveBonus: state.saveBonus ?? null,
      // Its bonus dice (Bless, Synaptic Static's 1d4 off), rolled with the d20.
      saveDice: clonePlain(state.saveDice ?? []),
      // Its d20's floor (Starry Form's Dragon), carried to its roll request.
      ...((state.naturalMinimum > 1) ? {naturalMinimum: state.naturalMinimum} : {}),
      rollMode: state.rollMode ?? null
    });
  }
  return {checkRequests};
}

/* -------------------------------------------- */

/**
 * Each check judged on its result (`{requestId, total, natural, maintained?}`; `maintained`: kept outright, whatever it
 * rolled), and the break events of those that failed. A check without a rolled total is left undecided.
 */
export function resolveConcentrationCheckResults({checkRequests=[], results=[]}={}) {
  const decisions = [];
  for ( const request of checkRequests ) {
    const result = results.find(entry => entry.requestId === request.id);
    const save = result?.maintained ? {ok: true, success: true} : resolveSaveAgainstDC({
      roll: {total: result?.total ?? null, die: result?.natural ?? null},
      dc: {value: request.dc},
      target: request.target
    });
    if ( !save.ok ) continue;
    const total = finiteNumber(result.total);
    decisions.push({
      requestId: request.id,
      sourceRef: request.sourceRef,
      actorRef: request.actorRef,
      actorId: request.actorId,
      success: save.success,
      outcome: save.success ? CONCENTRATION_OUTCOMES.MAINTAINED : CONCENTRATION_OUTCOMES.BROKEN,
      total,
      dc: request.dc,
      margin: (total == null) ? null : total - request.dc,
      damageTaken: request.damageTaken,
      checkRequest: clonePlain(request)
    });
  }
  return {decisions, breakEvents: decisions.filter(decision => !decision.success).map(breakEvent)};
}

/* -------------------------------------------- */

/** Concentration saves decided elsewhere (`concentration.saveResolved` events), as what they break and what they keep. */
export function resolveConcentrationDecisions({events=[]}={}) {
  const saves = collectionContents(events).filter(event => event?.type === CONCENTRATION_EVENT_TYPES.SAVE_RESOLVED)
    .map(event => ({...event, ...event.data}));
  const failed = save => (save.success === false) || ["broken", "failed"].includes(save.outcome);
  return {breakEvents: saves.filter(failed).map(breakEvent), maintained: saves.filter(save => !failed(save))};
}

/** What ends all that hangs on a lost concentration (planEffectLifecycle), by its creature's own refs. */
function breakEvent({sourceRef=null, actorRef: ref=null, actorId=null}) {
  const actorReference = ref ?? actorIdRef(actorId);
  const source = sourceRef ?? actorReference;
  return {type: CONCENTRATION_EVENT_TYPES.BROKEN, ref: source, sourceRef: source, actorRef: actorReference, actorId};
}

function actorIdRef(id) {
  return id ? actorRef(id) : null;
}

function normalizeRef(value) {
  return normalizeEntityRef(value) ?? ((typeof value === "string") ? (value || null) : null);
}
