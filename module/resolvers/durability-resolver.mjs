import {createFoundryV14DocumentPersistenceAdapter} from "../adapters/foundry-v14-persistence-adapter.mjs";
import {clonePlain} from "../helpers/values.mjs";

export const DURABILITY_RESOLUTION_CODES = Object.freeze({
  OK: "OK",
  RESOURCE_NOT_FOUND: "RESOURCE_NOT_FOUND",
  INVALID_AMOUNT: "INVALID_AMOUNT",
  INVALID_CHANGE_TYPE: "INVALID_CHANGE_TYPE"
});

export const DURABILITY_CHANGE_TYPES = Object.freeze({
  DAMAGE: "damage",
  HEALING: "healing"
});

/* -------------------------------------------- */

export function createActorDamageMutationPlan(actorSystem, {
  amount=null,
  damageResult=null,
  resourceId="health",
  source=null,
  target=null,
  metadata={}
}={}) {
  // Temporary Hit Points are lost first (2024): only what is left reaches the resource, so damage they absorb at 0
  // health is no failed death save. `temporary` records their loss.
  const total = amount ?? damageResult?.total;
  const temp = temporaryOf(actorSystem, resourceId);
  const absorbed = Math.min(temp, normalizeAmount(total) ?? 0);
  const plan = createActorDurabilityMutationPlan(actorSystem, {
    type: DURABILITY_CHANGE_TYPES.DAMAGE,
    amount: absorbed ? normalizeAmount(total) - absorbed : total,
    resourceId,
    source,
    target: target ?? damageResult?.target ?? null,
    metadata: {
      damageResult: damageResult ? clonePlain(damageResult) : null,
      ...metadata
    }
  });
  return absorbed ? withTemporary(plan, resourceId, temp, temp - absorbed) : plan;
}

/* -------------------------------------------- */

export function createActorHealingMutationPlan(actorSystem, {
  amount=null,
  healingResult=null,
  resourceId="health",
  source=null,
  target=null,
  metadata={}
}={}) {
  // Temporary Hit Points (`healingType: "temporary"`, False Life) heal nothing; they replace the creature's own only
  // when higher, as they never stack (2024).
  const temporary = Math.max(Number(healingResult?.byHealingType?.temporary) || 0, 0);
  const given = temporaryGiven(actorSystem, healingResult);
  const total = amount ?? healingResult?.total;
  const plan = createActorDurabilityMutationPlan(actorSystem, {
    type: DURABILITY_CHANGE_TYPES.HEALING,
    amount: temporary ? Math.max((normalizeAmount(total) ?? 0) - temporary, 0) : total,
    resourceId,
    source,
    target: target ?? healingResult?.target ?? null,
    metadata: {
      healingResult: healingResult ? clonePlain(healingResult) : null,
      ...metadata
    }
  });
  const temp = temporaryOf(actorSystem, resourceId);
  // In a form whose Hit Points are its Temporary Hit Points (2014 Wild Shape), healing heals the form, up to its own.
  const form = (resourceId === "health") ? Number(actorSystem?.formHealth) || 0 : 0;
  if ( form > 0 ) {
    const healed = Math.min(temp + Math.max((normalizeAmount(total) ?? 0) - temporary, 0), form);
    const formPlan = createActorDurabilityMutationPlan(actorSystem, {type: DURABILITY_CHANGE_TYPES.HEALING, amount: 0, resourceId,
      source, target: target ?? healingResult?.target ?? null, metadata: {healingResult: healingResult ? clonePlain(healingResult) : null,
        ...metadata, form: true}});
    return (healed > temp) ? withTemporary(formPlan, resourceId, temp, healed) : formPlan;
  }
  return (given > temp) ? withTemporary(plan, resourceId, temp, given) : plan;
}

/** The Temporary Hit Points a healing gives its creature, with what its own rules add to any it gains (`temporaryHealth.received`). */
function temporaryGiven(actorSystem, healingResult) {
  const temporary = Number(healingResult?.byHealingType?.temporary) || 0;
  return (temporary > 0) ? Math.max(temporary + (Number(actorSystem?.temporaryHealthReceived) || 0), 0) : 0;
}

/** A built-in resource's Temporary Hit Points (`health.temp`), 0 without any. */
function temporaryOf(actorSystem, resourceId) {
  return Math.max(Number(actorSystem?.resources?.[resourceId]?.temp) || 0, 0);
}

/** The plan, also setting the resource's Temporary Hit Points from `from` to `to` (rolled back with it). */
function withTemporary(plan, resourceId, from, to) {
  if ( !plan.ok ) return plan;
  const path = `system.resources.${resourceId}.temp`;
  return {...plan, temporary: {path, from, to}, updates: {...plan.updates, [path]: to}};
}

/* -------------------------------------------- */

export function createActorDurabilityMutationPlan(actorSystem, {
  type=DURABILITY_CHANGE_TYPES.DAMAGE,
  amount=0,
  resourceId="health",
  source=null,
  target=null,
  metadata={}
}={}) {
  if ( !Object.values(DURABILITY_CHANGE_TYPES).includes(type) ) {
    return durabilityFailure(DURABILITY_RESOLUTION_CODES.INVALID_CHANGE_TYPE, {
      type,
      amount,
      resourceId,
      reason: `Unsupported durability change type: ${type}`,
      source,
      target,
      metadata
    });
  }

  const normalizedAmount = normalizeAmount(amount);
  if ( normalizedAmount == null ) {
    return durabilityFailure(DURABILITY_RESOLUTION_CODES.INVALID_AMOUNT, {
      type,
      amount,
      resourceId,
      reason: "durability amount must be a finite non-negative number",
      source,
      target,
      metadata
    });
  }

  const ref = resolveActorResourceRef(actorSystem, resourceId);
  if ( !ref ) {
    return durabilityFailure(DURABILITY_RESOLUTION_CODES.RESOURCE_NOT_FOUND, {
      type,
      amount: normalizedAmount,
      resourceId,
      reason: `Actor resource not found for ${resourceId}`,
      source,
      target,
      metadata
    });
  }

  // A stale upper maximum must not amplify damage or turn healing into resource loss.
  const isDamage = type === DURABILITY_CHANGE_TYPES.DAMAGE;
  const to = isDamage
    ? Math.max(ref.current - normalizedAmount, 0)
    : Math.max(ref.current, Math.min(ref.current + normalizedAmount, ref.max));
  const appliedAmount = isDamage ? ref.current - to : to - ref.current;
  const remainder = Math.max(normalizedAmount - appliedAmount, 0);
  const updates = to === ref.current ? {} : {[ref.path]: to};

  return {
    ok: true,
    code: DURABILITY_RESOLUTION_CODES.OK,
    type,
    resourceId: ref.resourceId,
    actorResourceId: ref.actorResourceId,
    path: ref.path,
    from: ref.current,
    to,
    max: ref.max,
    amount: normalizedAmount,
    appliedAmount,
    overflow: type === DURABILITY_CHANGE_TYPES.DAMAGE ? remainder : 0,
    overheal: type === DURABILITY_CHANGE_TYPES.HEALING ? remainder : 0,
    updates,
    source: source ? clonePlain(source) : null,
    target: target ? clonePlain(target) : null,
    metadata: clonePlain(metadata) ?? {}
  };
}

/* -------------------------------------------- */

/** A damage plan that keeps its creature above what its damage leaves (Relentless Endurance's 1 Hit Point at 0). */
export const keptUp = plan => (Number(plan?.to) || 0) > Math.max((Number(plan?.from) || 0) - (Number(plan?.amount) || 0), 0);

/** A damage plan that takes its creature from above 0 to 0 Hit Points, by massive damage too (also when kept up). */
export const fallsToZero = plan => ((Number(plan?.from) || 0) > 0) && ((Number(plan.from) - (Number(plan.amount) || 0)) <= 0);

/** One that does so not by massive damage. */
export const dropsToZero = plan => fallsToZero(plan) && ((Number(plan.overflow) || 0) < (Number(plan.max) || 0));

/**
 * Whether what keeps a creature up (`rule`) does not against this damage: its own `notOn` reasons ("critical", or a damage
 * type in `byType`), or its dealer's `verdict` (dropVerdict's `beats`). A Phase (`flag`) is no such rule to a dealer.
 * @param {any} rule
 * @param {{critical?: boolean, byType?: Record<string, number>, verdict?: any}} [options]
 */
export function standsNoChance(rule, {critical=false, byType={}, verdict=null}={}) {
  const holds = reason => ((reason === "critical") ? critical : (Number(byType[reason]) > 0));
  const beaten = ({damageTypes, critical: onCritical}) => (!onCritical || critical) && (!damageTypes || damageTypes.some(holds));
  return (rule?.notOn ?? []).some(holds) || (!rule?.flag && (verdict?.beats ?? []).some(beaten));
}

/**
 * A damage or healing plan redone on its creature's health as it is now (`liveSystem`), for a commit after another
 * write landed on it since planning (two Actions planned from one snapshot). The rolled and adjusted amount stays; what
 * depends on its Hit Points (Temporary Hit Points absorbing, the clamp, overflow, the drop to 0, a pool's index) is
 * redone. The same plan when nothing changed. A creature kept up at 0 (Relentless Endurance) stays kept while the damage
 * still drops it, unless it became massive damage; `zeroHpUnchecked` marks a drop to 0 that planning never saw, or saw
 * as the other kind (massive damage or not), so its rescue is checked after commit.
 * What was decided from the planned drop follows the rebased one: a rescue's payment and Dark One's Blessing's reward
 * commit only while it holds (executeActionMutationTransaction's whenDropped), and a kept record is corrected after
 * (committedZeroHp).
 */
export function rebaseActorDurabilityMutationPlan(liveSystem, plan) {
  const isDamage = plan?.type === DURABILITY_CHANGE_TYPES.DAMAGE;
  if ( !plan?.ok || !plan.path || (!isDamage && (plan.type !== DURABILITY_CHANGE_TYPES.HEALING)) ) return plan;
  const ref = resolveActorResourceRef(liveSystem, plan.resourceId);
  if ( !ref ) return plan;
  const liveTemp = temporaryOf(liveSystem, plan.resourceId);
  // The Temporary Hit Points a healing was to give: none planned where its creature had as many, which it may have paid or lost since.
  const given = (isDamage || plan.metadata?.form) ? 0 : Number(plan.temporary?.to) || temporaryGiven(liveSystem, plan.metadata?.healingResult);
  const plannedTemp = plan.temporary?.from ?? (isDamage ? 0 : Math.max(liveTemp, given));
  if ( (ref.current === plan.from) && (ref.max === plan.max) && (ref.path === plan.path) && (liveTemp === plannedTemp) ) return plan;
  const options = {resourceId: plan.resourceId, source: plan.source, target: plan.target, metadata: plan.metadata};
  if ( !isDamage ) {
    const next = createActorHealingMutationPlan(liveSystem, {...options, amount: plan.amount});
    if ( plan.metadata?.form && plan.temporary ) {
      // A 2014 form's healing heals the form (its Temporary Hit Points) on what it has now, up to the form's own.
      const result = plan.metadata.healingResult;
      const gain = result ? Math.max((Number(result.total) || 0) - (Number(result.byHealingType?.temporary) || 0), 0)
        : plan.temporary.to - plan.temporary.from;
      const to = Math.max(Math.min(liveTemp + gain, Number(liveSystem?.formHealth) || 0), liveTemp);
      return {...withTemporary(next, plan.resourceId, liveTemp, to), rebased: true};
    }
    // Temporary Hit Points never stack: the higher of what it has and what the plan gives.
    const healed = (plan.temporary || (given > liveTemp)) ? withTemporary(next, plan.resourceId, liveTemp, Math.max(liveTemp, given)) : next;
    return {...healed, rebased: true};
  }
  const dealt = plan.amount + Math.max((plan.temporary?.from ?? 0) - (plan.temporary?.to ?? 0), 0);
  const next = createActorDamageMutationPlan(liveSystem, {...options, amount: dealt});
  // Only a ward answers massive damage (zeroHpOutcomes), so a plan kept from that kind stays kept from either.
  const sameDrop = fallsToZero(plan) && (dropsToZero(plan) === dropsToZero(next));
  if ( keptUp(plan) && fallsToZero(next) && (sameDrop || dropsToZero(next)) ) {
    const to = Math.min(plan.to, next.max);
    return {...next, to, updates: {...next.updates, [next.path]: to}, rebased: true};
  }
  return {...next, ...((fallsToZero(next) && !sameDrop) ? {zeroHpUnchecked: true} : {}), rebased: true};
}

/**
 * The updates that take back what a committed durability plan changed, from its creature's health as it is now: its own
 * change only, so a write that landed after it stays. `landedSystem` is its health right after the write, as what
 * landed may differ from the plan (a creature that can't regain Hit Points keeps them where they were).
 */
export function revertActorDurabilityMutationPlan(liveSystem, committed, landedSystem=null) {
  const updates = {};
  const ref = resolveActorResourceRef(liveSystem, committed?.resourceId);
  if ( ref && Object.hasOwn(committed.updates ?? {}, committed.path) ) {
    const to = landedSystem ? (resolveActorResourceRef(landedSystem, committed.resourceId)?.current ?? committed.to) : committed.to;
    updates[ref.path] = Math.min(Math.max(ref.current - (to - committed.from), 0), ref.max);
  }
  const temporary = committed?.temporary;
  if ( temporary?.path && Object.hasOwn(committed.updates ?? {}, temporary.path) ) {
    const to = landedSystem ? temporaryOf(landedSystem, committed.resourceId) : temporary.to;
    updates[temporary.path] = Math.max(temporaryOf(liveSystem, committed.resourceId) - (to - temporary.from), 0);
  }
  return updates;
}

/**
 * A committed healing plan with the Hit Points its creature then had (`landed`), where its own rules made them other than
 * planned (a bonus to healing received, no healing at all): what it regained (regainedOf). The same plan otherwise.
 */
export function landedHealingPlan(plan, landedSystem) {
  if ( (plan?.type !== DURABILITY_CHANGE_TYPES.HEALING) || !Object.hasOwn(plan.updates ?? {}, plan.path) ) return plan;
  const landed = resolveActorResourceRef(landedSystem, plan.resourceId)?.current;
  return ((landed == null) || (landed === plan.to)) ? plan : {...plan, landed};
}

/* -------------------------------------------- */

/** `deferEndings`: inside a transaction, its update ends no `temporaryHealthGone` effect; the transaction's afterCommit does. */
export async function commitActorDurabilityMutationPlan(actor, mutationPlan, {persistencePort=null, deferEndings=false}={}) {
  if ( !mutationPlan?.ok ) return false;
  if ( !Object.keys(mutationPlan.updates ?? {}).length ) return true;
  const persistence = persistencePort ?? createFoundryV14DocumentPersistenceAdapter();
  // Its damage types, most first, for the floating text over the creature (floating-text.mts).
  const byType = mutationPlan.metadata?.damageResult?.byDamageType ?? {};
  const damageTypes = Object.keys(byType).filter(type => Number(byType[type]) > 0).sort((a, b) => byType[b] - byType[a]);
  // What healing it is, for its creature's `healing.received` rules (WildPathActor#receiveHealing).
  const {healingTags, notHealing} = mutationPlan.metadata ?? {};
  const healing = healingTags ? {tags: healingTags, amount: mutationPlan.amount} : null;
  const result = await persistence.updateActor({
    actor,
    actorRef: actor?.uuid ?? (actor?.id ? `actor:${actor.id}` : null),
    updates: mutationPlan.updates,
    ...((damageTypes.length || deferEndings || healing || notHealing) ? {operation: {wildpath: {...(damageTypes.length ? {damageTypes} : {}),
      ...(healing ? {healing} : {}),
      // Hit Points gained with their maximum (raisedHealing).
      ...(notHealing ? {notHealing: true} : {}),
      ...(deferEndings ? {endsAfterCommit: true} : {})}}} : {}),
    metadata: {
      resolver: "DurabilityResolver",
      mutationPlan
    }
  });
  return result !== false && result?.ok !== false;
}

/* -------------------------------------------- */

function resolveActorResourceRef(actorSystem, resourceId) {
  const builtin = actorSystem?.resources?.[resourceId];
  if ( builtin ) {
    return {
      resourceId,
      actorResourceId: resourceId,
      path: `system.resources.${resourceId}.value`,
      current: Number(builtin.value ?? 0) || 0,
      max: Number(builtin.max ?? builtin.value ?? 0) || 0
    };
  }

  const index = (actorSystem?.pools ?? []).findIndex(pool => pool.id === resourceId);
  if ( index < 0 ) return null;
  const pool = actorSystem.pools[index];
  return {
    resourceId,
    actorResourceId: resourceId,
    path: `system.pools.${index}.value`,
    current: Number(pool.value ?? 0) || 0,
    max: Number(pool.max ?? pool.value ?? 0) || 0
  };
}

function durabilityFailure(code, {type, amount, resourceId, reason, source, target, metadata}) {
  return {
    ok: false,
    code,
    type,
    resourceId,
    actorResourceId: null,
    path: null,
    from: null,
    to: null,
    max: null,
    amount,
    appliedAmount: 0,
    overflow: 0,
    overheal: 0,
    updates: {},
    reason,
    source: source ? clonePlain(source) : null,
    target: target ? clonePlain(target) : null,
    metadata: clonePlain(metadata) ?? {}
  };
}

function normalizeAmount(amount) {
  if ( amount == null || amount === "" ) return null;
  const number = Number(amount);
  if ( !Number.isFinite(number) || number < 0 ) return null;
  return number;
}
