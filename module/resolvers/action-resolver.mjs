import {
  ACTION_RESOLUTION_STAGES,
  ACTION_RESULT_STATUS,
  addResolutionStep,
  createActionLifecycleEvent,
  failActionResult,
  succeedActionResult
} from "../helpers/action-resolution.mjs";
import {
  AUTOMATION_EVENT_PHASES,
  AUTOMATION_EVENT_TYPES
} from "../helpers/automation-events.mjs";
import {
  rebaseActorResourceMutationPlan,
  revertActorResourceMutationPlan,
  spendsLastTemporaryHitPoints,
  spendsTemporaryHitPoints
} from "./resource-resolver.mjs";
import {prepareTargetMutationCommitOperations, serializeActorWrite} from "./target-mutation-commit-resolver.mjs";
import {mutationTargetIdentity} from "../helpers/mutation-target.mjs";
import {dropsToZero, keptUp} from "./durability-resolver.mjs";
import {
  commitActorUpdateOperation,
  createActorUpdateTransactionOperation,
  executeResolutionTransaction,
  rollbackActorUpdateOperation
} from "./resolution-transaction-resolver.mjs";
import {
  DAMAGE_RESOLVER_CODES,
  resolveDamageTargets
} from "./damage-resolver.mjs";
import {planDamageDurabilityMutations} from "./damage-durability-resolver.mjs";
import {withTypeChanges} from "../helpers/combat-statistics.mjs";
import {planHealingDurabilityMutations} from "./healing-durability-resolver.mjs";
import {resolveHealingTargets} from "./healing-resolver.mjs";
import {resolveWeaponDamageScaling} from "../helpers/weapon-sizing.mjs";
import {
  SAVE_RESOLVER_CODES,
  SAVE_OUTCOMES
} from "./save-resolver.mjs";
import {planConditionEffect} from "./effect-resolver.mjs";
import {evaluatePredicate} from "../helpers/predicates.mjs";
import {evaluateValueExpression} from "../helpers/value-expressions.mjs";
import {
  actionDefinitionActivationCost,
  CREATURE_SIZE_ORDER
} from "../helpers/action-definitions.mjs";
import {resolveTargetLookupValue, sameTargetRefs, targetLookupRefs} from "../helpers/target-actor-refs.mjs";
import {normalizeEntityRef} from "../helpers/entity-refs.mjs";
import {ROLL_MODES} from "../helpers/rolls.mjs";
import {ATTACK_OUTCOMES} from "./attack-resolver.mjs";

export const ACTION_RESOLVER_CODES = Object.freeze({
  OK: "OK",
  TARGETING_FAILED: "TARGETING_FAILED",
  ATTACK_FAILED: "ATTACK_FAILED",
  SAVE_FAILED: "SAVE_FAILED",
  DAMAGE_FAILED: "DAMAGE_FAILED",
  HEALING_FAILED: "HEALING_FAILED",
  EFFECTS_FAILED: "EFFECTS_FAILED",
  PAYMENT_UNAVAILABLE: "PAYMENT_UNAVAILABLE",
  RESOURCE_COMMIT_FAILED: "RESOURCE_COMMIT_FAILED",
  MUTATION_COMMIT_FAILED: "MUTATION_COMMIT_FAILED",
  MUTATION_COMMIT_UNSUPPORTED: "MUTATION_COMMIT_UNSUPPORTED"
});

/* -------------------------------------------- */

export async function commitPlannedActionResult({result, actor, targetActors, authority, persistencePort=null, snapshotActor=null, onOperations=null}={}) {
  if ( result?.status === ACTION_RESULT_STATUS.FAILED || result?.status === ACTION_RESULT_STATUS.CANCELLED ) {
    return result;
  }

  const transactionCommit = await executeActionMutationTransaction({
    result,
    actor,
    targetActors,
    authority,
    persistencePort,
    snapshotActor,
    onOperations
  });
  if ( !transactionCommit.ok ) {
    return failActionResult(result, {
      stage: transactionCommit.stage,
      code: transactionCommit.code,
      reason: transactionCommit.reason,
      data: transactionCommit.data
    });
  }

  // Its plans as committed (rebased on their creatures' health and pools then), for dying, the chat card, pool.changed and inspection.
  const committed = addResolutionStep({...result, mutationPlans: transactionCommit.mutationPlans}, {
    stage: ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
    status: ACTION_RESULT_STATUS.SUCCEEDED,
    code: ACTION_RESOLVER_CODES.OK,
    events: [createActionLifecycleEvent(result.context, {
      type: AUTOMATION_EVENT_TYPES.PAYMENT_COMMITTED,
      phase: AUTOMATION_EVENT_PHASES.AFTER,
      data: {
        mutationPlans: result.mutationPlans.filter(plan => plan.type === "resourcePayment")
      }
    })],
    data: {
      committed: true,
      transaction: transactionCommit.transaction
    }
  });
  return succeedActionResult(committed);
}

/* -------------------------------------------- */

export async function executeActionMutationTransaction({result, actor, targetActors, authority, persistencePort=null, snapshotActor=null, onOperations=null}={}) {
  const targetMutationPlans = result.mutationPlans.filter(plan => !["resourcePayment", "sourceUpdate"].includes(plan.type));
  const paymentMutationPlans = result.mutationPlans.filter(plan => plan.type === "resourcePayment");
  // Small updates to the acting creature itself (a once-per-turn use), committed with its payment.
  const sourceUpdatePlans = result.mutationPlans.filter(plan => plan.type === "sourceUpdate");
  const unsupportedMutationPlans = targetMutationPlans.filter(plan => !isSupportedTargetMutationPlan(plan));
  if ( unsupportedMutationPlans.length ) {
    return {
      ok: false,
      stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
      code: ACTION_RESOLVER_CODES.MUTATION_COMMIT_UNSUPPORTED,
      reason: "executeActionResolution does not yet have a commit adapter for these target mutation plans",
      data: {mutationPlans: unsupportedMutationPlans}
    };
  }

  const targetOperations = prepareTargetMutationCommitOperations({
    mutationPlans: targetMutationPlans,
    targetActors,
    authority,
    persistencePort,
    snapshotActor,
    // An Action's effect writes: its own Exhaustion 6 is settled with its killed (dying.afterResolution), not by the hook.
    commitOperation: ACTION_COMMIT_OPERATION,
    metadata: {action: result.context?.action ?? null}
  });
  if ( !targetOperations.ok ) {
    return {
      ok: false,
      stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
      code: ACTION_RESOLVER_CODES.MUTATION_COMMIT_FAILED,
      reason: targetOperations.code,
      data: {targetOperations}
    };
  }

  // A payment naming its payer (a companion's controller) commits on that Actor, in the same transaction.
  const payers = paymentMutationPlans.map(mutationPlan => (mutationPlan.payerRef ? targetActors?.[mutationPlan.payerRef] ?? null : actor));
  if ( payers.some(payer => !payer) ) {
    return {
      ok: false,
      stage: ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
      code: ACTION_RESOLVER_CODES.RESOURCE_COMMIT_FAILED,
      reason: "A payment names a payer that is not available to commit on.",
      data: {payerRefs: paymentMutationPlans.map(mutationPlan => mutationPlan.payerRef ?? null)}
    };
  }
  const chained = chainPayments(paymentMutationPlans, payers);
  const sourceOperations = chained.map((mutationPlan, index) => createActorUpdateTransactionOperation({
    id: `source:${index}:resourcePayment`,
    type: "resourcePayment",
    actorRef: payers[index]?.uuid ?? (payers[index]?.id ? `actor:${payers[index].id}` : null),
    actor: payers[index],
    mutationPlan: mutationPlan.plan,
    persistencePort,
    metadata: {
      role: "sourcePayment",
      action: result.context?.action ?? null,
      mutationPlan
    },
    ...((typeof snapshotActor === "function") ? livePaymentCommit(payers[index], snapshotActor) : {})
  }));
  const paysHealth = operation => spendsTemporaryHitPoints(operation.mutationPlan);
  const updateOperations = sourceUpdatePlans.map((mutationPlan, index) => createActorUpdateTransactionOperation({
    id: `source:${index}:sourceUpdate`,
    type: "sourceUpdate",
    actorRef: actor?.uuid ?? (actor?.id ? `actor:${actor.id}` : null),
    actor,
    updates: mutationPlan.updates,
    rollbackUpdates: mutationPlan.rollbackUpdates,
    persistencePort,
    metadata: {role: "sourceUpdate", action: result.context?.action ?? null, mutationPlan}
  }));
  const drops = [];
  const transaction = await executeResolutionTransaction({
    // Temporary Hit Points are paid before the Action gives or takes any, as they do not add up with what it gives.
    operations: [...sourceOperations.filter(paysHealth), ...targetOperations.operations, ...updateOperations,
      ...sourceOperations.filter(operation => !paysHealth(operation))].map(operation => onDrop(operation, drops)),
    persistencePort,
    onOperations,
    metadata: {action: result.context?.action ?? null}
  });
  if ( transaction.ok ) {
    const committedPlans = new Map(transaction.committed.filter(entry => entry.metadata?.role === "targetMutation")
      .map(entry => [Number(String(entry.id).split(":")[1]), entry]));
    // A payment as it committed (chained and rebased on its payer's pools then), so `pool.changed` reads what it did.
    const committedPayments = new Map(transaction.committed.filter(entry => entry.metadata?.role === "sourcePayment")
      .map(entry => [Number(String(entry.id).split(":")[1]), entry]));
    return {
      ok: true,
      transaction,
      // A plan its drop to 0 no longer held (whenDropped), or whose creature is gone, wrote nothing, so it is left out.
      mutationPlans: result.mutationPlans.flatMap(plan => {
        const payment = paymentMutationPlans.indexOf(plan);
        const committed = (payment >= 0) ? committedPayments.get(payment)
          : committedPlans.get(targetMutationPlans.indexOf(plan));
        if ( committed?.metadata?.skipped ) return [];
        if ( payment >= 0 ) return [committed?.metadata?.mutationPlan ?? plan];
        const written = committed?.metadata?.mutationPlan;
        return [(written?.plan?.rebased || (written?.plan?.landed != null)) ? written : plan];
      })
    };
  }

  const failedOperation = transaction.commitFailure?.operation ?? transaction.failures[0]?.operation ?? null;
  const sourcePaymentFailed = failedOperation?.type === "resourcePayment";
  return {
    ok: false,
    stage: sourcePaymentFailed ? ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT : ACTION_RESOLUTION_STAGES.CONSEQUENCE,
    code: sourcePaymentFailed ? ACTION_RESOLVER_CODES.RESOURCE_COMMIT_FAILED : ACTION_RESOLVER_CODES.MUTATION_COMMIT_FAILED,
    reason: transaction.code,
    data: {transaction}
  };
}

/** An Action's own effect writes carry this, so a hook can tell them from others (foundry-v14-dying's Exhaustion 6). */
const ACTION_COMMIT_OPERATION = Object.freeze({wildpath: {byAction: true}});

/**
 * A plan that holds only while its Action's damage drops a creature to 0 Hit Points (`whenDropped: {targets, down?}`: a
 * rescue's payment, Dark One's Blessing's reward), judged on that damage as it committed (rebased on its creature's
 * health then), not as it was planned: from above 0 to 0, not by massive damage, and with `down` still at 0 (not kept
 * up). Each damage operation records what it committed in `drops`, ahead of the plans that depend on it; one that no
 * longer holds writes nothing and is marked `metadata.skipped`.
 */
function onDrop(operation, drops) {
  const mutationPlan = operation.metadata?.mutationPlan;
  const commit = operation.commit ?? commitActorUpdateOperation;
  if ( mutationPlan?.type === "durabilityDamage" ) return {...operation, commit: async live => {
    const ok = await commit(live);
    // Its creature is gone (skippedWhenGone): it dropped nobody.
    if ( live.metadata?.skipped ) return ok;
    drops.push({refs: targetLookupRefs(mutationTargetIdentity(mutationPlan.target ?? mutationPlan.plan?.target ?? {})),
      plan: live.metadata?.mutationPlan?.plan ?? mutationPlan.plan ?? {}});
    return ok;
  }};
  const when = mutationPlan?.whenDropped;
  if ( !when ) return operation;
  const rollback = operation.rollback ?? rollbackActorUpdateOperation;
  let skipped = false;
  return {...operation,
    commit: live => {
      const targets = (when.targets ?? []).map(target => targetLookupRefs(mutationTargetIdentity(target ?? {})));
      // With `down`, a drop only the commit made (zeroHpUnchecked) does not count: its rescue, checked after, may keep it up.
      const holds = drops.some(({refs, plan}) => targets.some(target => sameTargetRefs(target, refs))
        && dropsToZero(plan) && (!when.down || (!keptUp(plan) && !plan.zeroHpUnchecked)));
      if ( holds ) return commit(live);
      skipped = true;
      live.updates = {};
      live.rollbackUpdates = {};
      live.metadata.skipped = true;
      return true;
    },
    rollback: live => (skipped ? true : rollback(live))};
}

/**
 * A payment planned when the Action began, spent from what its payer holds at commit (another Action's payment or a
 * refill may have landed while it waited on its rolls), one read-then-write at a time per creature; a rollback gives
 * back only its own spend. Refused (the transaction fails) when what is left no longer pays.
 */
function livePaymentCommit(payer, snapshotActor) {
  let committed = null;
  return {
    commit: operation => serializeActorWrite(payer, async () => {
      // A refill still being stored counts too.
      await payer?.recordsSettled?.();
      const plan = rebaseActorResourceMutationPlan(snapshotActor(payer), operation.mutationPlan);
      if ( !plan?.ok ) throw new Error(plan?.reason ?? plan?.code ?? "Payment no longer available.");
      operation.updates = {...plan.updates};
      operation.metadata.mutationPlan = {...operation.metadata.mutationPlan, plan};
      const ok = await commitActorUpdateOperation(operation, spendsTemporaryHitPoints(plan) ? {wildpath: {endsAfterCommit: true}} : null);
      committed = plan;
      return ok;
    }),
    // What lasts while it has Temporary Hit Points ends once the whole transaction has committed, as for its last ones lost to damage.
    afterCommit: () => {
      if ( spendsLastTemporaryHitPoints(committed) ) payer.endTemporaryHealthEffects?.()
        ?.catch?.(error => console.warn("Wild Path | Ending effects on lost Temporary Hit Points failed", error));
    },
    rollback: operation => serializeActorWrite(payer, async () => {
      await payer?.recordsSettled?.();
      return rollbackActorUpdateOperation({...operation,
        rollbackUpdates: revertActorResourceMutationPlan(snapshotActor(payer), committed)});
    })
  };
}

/**
 * Payments of one payer from the same pool, each planned from what it held before the Action (Quickened Spell's
 * points, then Seeking Spell's reroll): each spends from what the one before it left, not over it.
 */
function chainPayments(paymentMutationPlans, payers) {
  const left = new Map();
  return paymentMutationPlans.map((mutationPlan, index) => {
    const plan = mutationPlan.plan;
    if ( !plan?.payments?.length ) return mutationPlan;
    const updates = {...plan.updates};
    const payments = plan.payments.map(payment => {
      const key = `${payers[index]?.uuid ?? payers[index]?.id ?? index}:${payment.path}`;
      if ( !Number.isFinite(payment.from) || !Number.isFinite(payment.to) ) return payment;
      const from = left.get(key) ?? payment.from;
      const moved = from + (payment.to - payment.from);
      // What an Action does to a target's pool (`targetPools`) stops at 0 and at its maximum.
      const to = plan.clamped ? Math.min(Math.max(moved, 0), Math.max(payment.max, from)) : moved;
      left.set(key, to);
      if ( Object.hasOwn(updates, payment.path) ) updates[payment.path] = to;
      return {...payment, from, to};
    });
    return {...mutationPlan, plan: {...plan, updates, payments}};
  });
}

/* -------------------------------------------- */

export function actionRef(action, actionDefinition=null, definitionResult=null) {
  return {
    id: actionDefinition?.id ?? action?.id ?? action?.uuid ?? null,
    uuid: action?.uuid ?? null,
    type: action?.type ?? "action",
    name: actionDefinition?.label ?? action?.name ?? null,
    slug: actionDefinition?.slug ?? action?.slug ?? action?.system?.slug ?? null,
    // The Item it came from (a hit Trigger's `event.data.action.identifier`: Rend Mind, only a Psychic Blade's hit).
    identifier: action?.flags?.wildpath?.source?.identifier ?? action?.identifier ?? null,
    tags: uniqueStrings([...(actionDefinition?.tags ?? []), ...(action?.system?.tags ?? action?.tags ?? [])]),
    cost: action?.system?.cost ?? action?.cost ?? null,
    activationCost: actionActivationCost(action, actionDefinition),
    metadata: {
      ...(action?.metadata ?? {}),
      ...(actionDefinition ? {
        actionDefinition: {
          id: actionDefinition.id,
          schemaVersion: actionDefinition.schemaVersion,
          migrated: definitionResult?.migrated === true
        }
      } : {})
    }
  };
}

export function actionActivationCost(action, actionDefinition=null) {
  if ( actionDefinition ) return actionDefinitionActivationCost(actionDefinition);
  return action?.system?.getActivationCost?.() ?? action?.activationCost ?? action?.cost ?? {allOf: []};
}

function uniqueStrings(values) {
  return [...new Set(values.filter(value => value != null).map(String))];
}

function isSupportedTargetMutationPlan(plan) {
  return ["durabilityDamage", "durabilityHealing", "durabilityAbsorption", "conditionEffect"].includes(plan.type);
}

export function shouldResolveTargets({targeting, actionContext}) {
  return !!targeting || !!actionContext.targetSet || !!actionContext.targets?.length;
}

export function shouldResolveEffects(effects) {
  if ( Array.isArray(effects) ) return effects.length > 0;
  if ( !effects ) return false;
  return !!effects.conditions?.length || !!effects.items?.length;
}

export function finalTargetRefs(targetResolution) {
  return (targetResolution.refinement?.finalTargets ?? []).map(candidate => candidate.target ?? candidate);
}

export function attackEvents(actionContext, attackResolution) {
  const events = [createActionLifecycleEvent(actionContext, {
    type: AUTOMATION_EVENT_TYPES.ATTACK_ROLL,
    phase: AUTOMATION_EVENT_PHASES.AFTER,
    data: {attackResolution}
  })];
  if ( attackResolution.hits.length ) {
    events.push(createActionLifecycleEvent(actionContext, {
      type: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
      phase: AUTOMATION_EVENT_PHASES.AFTER,
      data: {attackResults: attackResolution.hits}
    }));
  }
  if ( attackResolution.misses.length ) {
    events.push(createActionLifecycleEvent(actionContext, {
      type: AUTOMATION_EVENT_TYPES.ATTACK_MISS,
      phase: AUTOMATION_EVENT_PHASES.AFTER,
      data: {attackResults: attackResolution.misses}
    }));
  }
  return events;
}

export function saveEvents(actionContext, saveResolution) {
  const events = [];
  for ( const result of saveResolution.results.filter(result => result.code !== SAVE_RESOLVER_CODES.TARGET_SKIPPED) ) {
    events.push(createActionLifecycleEvent(actionContext, {
      type: AUTOMATION_EVENT_TYPES.SAVE_ROLL,
      phase: AUTOMATION_EVENT_PHASES.AFTER,
      targets: [result.target],
      data: {saveResult: result}
    }));
    if ( !result.ok ) continue;
    events.push(createActionLifecycleEvent(actionContext, {
      type: result.success ? AUTOMATION_EVENT_TYPES.SAVE_SUCCESS : AUTOMATION_EVENT_TYPES.SAVE_FAILURE,
      phase: AUTOMATION_EVENT_PHASES.AFTER,
      targets: [result.target],
      tags: [result.outcome],
      data: {saveResult: result}
    }));
  }
  return events;
}

/**
 * Whether its damage deals something to a creature its attack missed: a component with a `missOutcomePolicy` (Acid
 * Arrow's splash, a cantrip with Potent Cantrip: "half").
 */
export function dealsDamageOnMiss(damage) {
  return (damage?.components ?? []).some(missDamaging);
}

/** A component dealing something on a miss: a policy above none ("none" only keeps Potent Cantrip's "half" off it). */
const missDamaging = component => (component?.missOutcomePolicy != null)
  && (normalizeDamageOutcomePolicy(component.missOutcomePolicy).multiplier > 0);

export function resolveActionDamage({damage, targetResolution, attackResolution, saveResolution, actionContext, stateOf=null}) {
  if ( attackResolution && !attackResolution.hits.length && !dealsDamageOnMiss(damage) ) {
    return emptyDamageResolutionFromMisses(attackResolution, {
      action: actionContext.action,
      source: actionContext.source,
      ...(damage.context ?? {})
    });
  }

  const targetContexts = damage.targetContexts
    ?? damageTargetContextsFromAttack(attackResolution, dealsDamageOnMiss(damage))
    ?? targetResolution?.targetContexts
    ?? [];
  const preparedDamage = prepareActionDamageComponents({damage, actionContext});
  const result = resolveDamageTargets({
    components: preparedDamage.components,
    targetContexts,
    targets: damage.targets ?? (targetContexts.length ? [] : actionContext.targets),
    context: {
      action: actionContext.action,
      source: actionContext.source,
      weaponDamageScaling: preparedDamage.weaponDamageScaling,
      // Dealt by an attack's hit, for a reduction only an attack's damage gets (`attackOnly`). shortcut: a creature the
      // attack missed but still damaged (a miss policy) counts too; split per target if a ward needs it.
      ...(attackResolution?.hits?.length ? {attackHit: true} : {}),
      ...(damage.context ?? {})
    },
    componentsForTarget: componentsForTargetFromDamage({
      damage,
      saveResolution,
      attackResolution,
      stateOf
    })
  });
  return preparedDamage.weaponDamageScaling ? {
    ...result,
    weaponDamageScaling: preparedDamage.weaponDamageScaling
  } : result;
}

export function resolveDamageDurability({damage, durability, damageResolution, actionContext}) {
  const options = normalizeDamageDurabilityOptions(durability ?? damage?.durability);
  if ( !options ) return null;
  return planDamageDurabilityMutations({
    damageResolution,
    targetSystems: options.targetSystems ?? {},
    adjustments: options.adjustments ?? null,
    adjustmentProfiles: options.adjustmentProfiles ?? {},
    reductionsByTarget: options.reductionsByTarget ?? {},
    multipliersByTarget: options.multipliersByTarget ?? {},
    absorptionsByTarget: options.absorptionsByTarget ?? {},
    source: actionContext.source,
    metadata: {action: actionContext.action}
  });
}

/** `heals(target)`: whether it can regain Hit Points at all (a dead creature cannot); one that can't is skipped. */
export function resolveActionHealing({healing, targetResolution, actionContext, heals=() => true}) {
  const targetContexts = healing.targetContexts
    ?? targetResolution?.targetContexts
    ?? [];
  return resolveHealingTargets({
    components: healing.components ?? [],
    // A component meant for some creatures only (`metadata.targetRefs`: the Healing Light each picked) heals only them.
    // A creature that regains the most any healing gives (`maximumByTarget`: Beacon of Hope) takes each rolled one's
    // `metadata.maximum` where the others take the roll.
    componentsForTarget: (targetContext, components) => {
      const target = targetContext.target ?? targetContext;
      if ( !heals(target) ) return [];
      const most = resolveTargetLookupValue(healing.maximumByTarget, target) === true;
      return components.filter(component => !Array.isArray(component.metadata?.targetRefs)
        || sameTargetRefs(component.metadata.targetRefs, targetLookupRefs(target)))
        .map(component => ((most && Number.isFinite(component.metadata?.maximum)) ? {...component, amount: component.metadata.maximum} : component));
    },
    targetContexts,
    targets: healing.targets ?? (targetContexts.length ? [] : actionContext.targets),
    context: {
      action: actionContext.action,
      source: actionContext.source,
      ...(healing.context ?? {})
    }
  });
}

export function resolveHealingDurability({healing, durability, healingResolution, actionContext, metadata={}}) {
  const options = normalizeDamageDurabilityOptions(durability?.healing ?? healing?.durability ?? durability);
  if ( !options ) return null;
  return planHealingDurabilityMutations({
    healingResolution,
    targetSystems: options.targetSystems ?? {},
    resourceId: options.resourceId ?? "health",
    source: actionContext.source,
    metadata: {
      action: actionContext.action,
      ...metadata,
      ...(options.metadata ?? {})
    }
  });
}

/**
 * A custom effect's definition with its amount stamped in: each `{type: "context", path: "amount"}` in its rules becomes
 * that number, so the applied effect carries ordinary rules (a Modifier of -18 to `resources.health.max`) and keeps
 * `amount.value` for its record. Its copies stack: a separate effect's rules get ids of their own as it is created
 * (customEffectDocumentData).
 */
export function stampEffectAmount(definition, amount) {
  const stamp = node => {
    if ( Array.isArray(node) ) return node.map(stamp);
    if ( !node || (typeof node !== "object") ) return node;
    if ( (node.type === "context") && (node.path === "amount") ) return {type: "constant", value: amount};
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, stamp(value)]));
  };
  return {...definition, amount: {...definition.amount, value: amount}, ruleElements: stamp(definition.ruleElements ?? [])};
}

/** Whether two target refs name the same creature (its Token first, else its Actor); a candidate is its `target`. */
export function sameEffectTarget(left, right) {
  const ref = value => ((value?.target && (typeof value.target === "object")) ? value.target : value);
  const a = ref(left);
  const b = ref(right);
  if ( a?.tokenId && b?.tokenId ) return a.tokenId === b.tokenId;
  return !!(a?.actorId && (a.actorId === b?.actorId)) || !!(a?.id && (a.id === b?.id));
}

/**
 * What a predicate reads of the attacks an Action made at `target` (all of them without one: a row on its user):
 * `hitsOnTarget`, `missesOnTarget` and `hitNumber`, which of its hits the one of `instance` is (1 its first, 0 a miss), so a
 * damage part of every hit can be dealt with one. None without an attack.
 */
export function attackCounts(attackResolution, target=null, instance=null) {
  if ( !attackResolution ) return {};
  const at = list => (list ?? []).filter(result => !target || sameEffectTarget(result.target, target));
  const hits = at(attackResolution.hits);
  return {hitsOnTarget: hits.length, missesOnTarget: at(attackResolution.misses).length,
    hitNumber: Number.isInteger(instance) ? hits.findIndex(hit => hit.targetContext?.instance === instance) + 1 : Math.min(hits.length, 1)};
}

/**
 * Why `entry` (a creature an effect row reached) is left out, else null: bigger than its `maxSize` (Prone on one Huge or
 * smaller; an unknown size is not), not damaged by its Action (`whenDamaged`), not healed by it (`whenHealed`, `healedTargets`:
 * a divided total's creature given no share), not one its part was drawn for
 * (`metadata.targetRefs`: the ray each creature drew, as damage reads it), or failing its `predicate`, judged on its target
 * context as targeting judged it (tags, disposition, size) with what `stateOf(target)` gives laid over (`{actor, actorSystem,
 * conditions}`: the creature before this Action commits, so a condition this very Action gives is not yet there) and how
 * many of the Action's attacks hit it (`attackResolution`, attackCounts). A
 * predicate it cannot judge (no `stateOf`, or no creature) is `{code}`: a failure, never a guess. One check for condition
 * and item rows alike.
 */
export function effectEntrySkip(request, entry, damagedTargets=null, stateOf=null, healedTargets=null, attackResolution=null) {
  const size = entry.targetContext?.size ?? entry.target?.size ?? null;
  if ( request.maxSize && size && (CREATURE_SIZE_ORDER.indexOf(size) > CREATURE_SIZE_ORDER.indexOf(request.maxSize)) ) {
    return {reason: `larger than ${request.maxSize}`, target: entry.target};
  }
  if ( request.whenDamaged && damagedTargets && !damagedTargets.some(target => sameEffectTarget(target, entry.target)) ) {
    return {reason: "took no damage", target: entry.target};
  }
  if ( request.whenHealed && healedTargets && !healedTargets.some(target => sameEffectTarget(target, entry.target)) ) {
    return {reason: "not healed", target: entry.target};
  }
  const refs = request.metadata?.targetRefs;
  if ( Array.isArray(refs) && !sameTargetRefs(targetLookupRefs(entry.target), refs) ) return {reason: "not drawn for it", target: entry.target};
  if ( request.predicate ) {
    const seen = stateOf ? stateOf(entry.target) : null;
    if ( !seen ) return {code: "EFFECT_PREDICATE_UNREADABLE", reason: `No creature to judge ${request.id}'s predicate on.`, target: entry.target};
    // Its size and side are its target's own where the context names neither.
    const result = evaluatePredicate(request.predicate, {size, disposition: entry.target?.disposition ?? null, ...(entry.targetContext ?? {}),
      tags: entry.targetContext?.tags ?? entry.target?.tags,
      ...attackCounts(attackResolution, (request.appliesTo === "source") ? null : entry.target, entry.targetContext?.instance), ...seen});
    if ( !result.ok ) return {reason: result.reason ?? "predicate failed", target: entry.target};
  }
  return null;
}

export function resolveActionEffects({effects, targetResolution, attackResolution, saveResolution, actionContext, damagedTargets=null,
  amountOf=null, durationOf=null, stateOf=null, healedTargets=null}) {
  const requests = normalizeActionConditionEffectRequests({effects, actionContext});
  const conditionPlans = [];
  const mutationPlans = [];
  const skipped = [];
  const failures = [];
  // What each creature gains with its Hit Point maximum (`raisesHealth`: Aid), healed once the effect has landed.
  const raised = [];
  // Item rows (`effects.items`): who each reaches, through the same targets and gates as a condition, recorded as
  // `{rowId, item, outcome, target, source?}` (`source`: on its user) for the authority to apply once the Action is committed (no mutation plan: deleting
  // an Item cannot be rolled back).
  const itemOutcomes = [];
  for ( const request of (Array.isArray(effects?.items) ? effects.items : []) ) {
    const selection = conditionEffectTargetsForRequest({request, targetResolution, attackResolution, saveResolution, actionContext});
    if ( !selection.ok ) {
      failures.push({code: selection.code, reason: selection.reason, request});
      continue;
    }
    skipped.push(...selection.skipped);
    for ( const entry of selection.entries ) {
      const skip = effectEntrySkip(request, entry, damagedTargets, stateOf, healedTargets, attackResolution);
      if ( skip?.code ) {
        failures.push({...skip, request});
        continue;
      }
      if ( skip ) {
        skipped.push(skip);
        continue;
      }
      // A recharge's charges (`amount: {formula}`) are rolled by `amountOf` as an effect's amount is; none yet waits for it.
      const amount = request.amount ? (amountOf ? amountOf(request.amount, entry.target, request) : null) : undefined;
      if ( amount === null ) {
        failures.push({code: "AMOUNT_UNAVAILABLE", reason: `No amount for ${request.id}.`, request, target: entry.target});
        continue;
      }
      itemOutcomes.push({rowId: request.id, item: request.item, outcome: request.outcome, target: entry.target,
        ...((request.appliesTo === "source") ? {source: true} : {}), ...(request.withPool ? {withPool: true} : {}),
        ...(request.wear ? {wear: request.wear} : {}), ...((amount !== undefined) ? {amount} : {}),
        ...(request.keepAttack ? {keepAttack: true} : {}), ...(request.stage ? {stage: request.stage} : {})});
    }
  }

  for ( const request of requests ) {
    const targetSelection = conditionEffectTargetsForRequest({
      request,
      targetResolution,
      attackResolution,
      saveResolution,
      actionContext
    });
    if ( !targetSelection.ok ) {
      failures.push({
        code: targetSelection.code,
        reason: targetSelection.reason,
        request
      });
      continue;
    }
    skipped.push(...targetSelection.skipped);

    for ( const entry of targetSelection.entries ) {
      const skip = effectEntrySkip(request, entry, damagedTargets, stateOf, healedTargets, attackResolution);
      if ( skip?.code ) {
        failures.push({...skip, request});
        continue;
      }
      if ( skip ) {
        skipped.push(skip);
        continue;
      }
      // An effect whose rules read an amount (`amount`: a Hit Point drain) gets this creature's, worked out by `amountOf`
      // (the damage it took, a roll); none at all is no effect, except Temporary Hit Points given: one that gave none (a
      // larger pool kept) still lands, with 0 to take back. Without one it fails, never a rule reading nothing.
      let conditionDefinitions = request.conditionDefinitions;
      const custom = conditionDefinitions?.[request.conditionId];
      if ( custom?.amount ) {
        const amount = amountOf ? amountOf(custom.amount, entry.target, request) : null;
        if ( amount == null ) {
          failures.push({code: "AMOUNT_UNAVAILABLE", reason: `No amount for ${custom.name ?? request.conditionId}.`, request, target: entry.target});
          continue;
        }
        if ( !(amount > 0) && !custom.amount.temporaryHealth ) {
          skipped.push({reason: "no amount", target: entry.target});
          continue;
        }
        conditionDefinitions = {...conditionDefinitions, [request.conditionId]: stampEffectAmount(custom, amount)};
      }
      // A duration worked out only for an effect that lands (`durationOf`: one that is a ValueExpression, or a roll).
      let duration = request.duration;
      if ( durationOf ) ({duration, conditionDefinitions} = durationOf(request, conditionDefinitions));
      const metadata = {
        ...(request.metadata ?? {}),
        target: entry.target,
        ...(entry.saveResult ? {
          saveOutcome: entry.saveResult.outcome,
          saveSuccess: entry.saveResult.success
        } : {})
      };
      const conditionPlan = planConditionEffect({
        conditionId: request.conditionId,
        type: request.type,
        levels: request.levels,
        target: entry.target,
        conditionDefinitions,
        duration,
        concentration: request.concentration,
        source: request.source,
        origin: request.origin,
        metadata
      });

      if ( !conditionPlan.ok ) {
        failures.push({
          code: conditionPlan.code,
          reason: conditionPlan.reason,
          request,
          target: entry.target,
          conditionPlan
        });
        continue;
      }

      // Committed only while the Action's damage, as committed, drops this creature to 0 and leaves it there (onDrop).
      if ( request.whenDropped ) conditionPlan.mutationPlan.whenDropped = {targets: [conditionPlan.mutationPlan.target], down: true};
      conditionPlans.push(conditionPlan);
      mutationPlans.push(conditionPlan.mutationPlan);
      const landing = conditionDefinitions?.[request.conditionId];
      const total = landing?.raisesHealth ? raisedMaximum(landing.ruleElements) : 0;
      if ( total > 0 ) raised.push({target: entry.target, total, ...(landing.separate ? {} : {conditionId: request.conditionId})});
    }
  }

  return {
    ok: !failures.length,
    code: failures[0]?.code ?? ACTION_RESOLVER_CODES.OK,
    resolver: "ActionResolver",
    effectType: "condition",
    conditionPlans,
    mutationPlans,
    itemOutcomes,
    raised,
    skipped,
    failures,
    context: {
      action: actionContext.action,
      source: actionContext.source
    }
  };
}

/** How much an effect's rules, its amount stamped in, raise the Hit Point maximum: their flat Modifiers. */
export function raisedMaximum(rules=[]) {
  return rules.filter(rule => (rule.type === "Modifier") && rule.data?.domains?.includes("resources.health.max")).reduce((sum, {data}) => {
    const worked = data.valueExpression ? evaluateValueExpression(data.valueExpression, {}) : {ok: true, value: Number(data.value)};
    return sum + ((worked.ok && Number(worked.value)) || 0);
  }, 0);
}

/** Its condition rows (as `resolverRequestFromEffectsDefinition` made them, or a plain list), each with what it shares filled in. */
function normalizeActionConditionEffectRequests({effects, actionContext}) {
  const root = Array.isArray(effects) ? {conditions: effects} : effects ?? {};
  return (root.conditions ?? []).map((entry, index) => ({
    ...entry,
    conditionId: entry.conditionId ?? entry.id ?? null,
    levels: entry.levels ?? 1,
    conditionDefinitions: entry.conditionDefinitions ?? root.conditionDefinitions,
    duration: entry.duration ?? null,
    concentration: entry.concentration ?? null,
    source: entry.source ?? actionContext.source,
    origin: entry.origin ?? actionContext.action,
    metadata: {
      ...(root.metadata ?? {}),
      ...(entry.metadata ?? {}),
      effectIndex: index
    }
  }));
}

export function conditionEffectTargetsForRequest({request, targetResolution, attackResolution, saveResolution, actionContext}) {
  const savePolicy = normalizeConditionSaveOutcomePolicy(request.saveOutcomePolicy);
  const selection = (entries, skipped=[]) => ({ok: true, code: ACTION_RESOLVER_CODES.OK, entries, skipped});
  const refusal = (code, reason) => ({ok: false, code, reason, entries: [], skipped: []});
  const unsaved = (target, targetContext) => ({target, targetContext: targetContext ?? {target, selected: true}, saveResult: null});
  // An effect on the Action's own user (`appliesTo: "source"`), whatever its targets rolled; one with a save outcome
  // policy only once a creature's save matches it, as its user's own healing does.
  if ( request.appliesTo === "source" ) {
    const target = actionContext.source ? normalizeEntityRef(actionContext.source) : null;
    if ( !target ) return refusal("MISSING_SOURCE", "An effect on its Action's user requires the Action's source.");
    if ( savePolicy && !(saveResolution?.results ?? []).some(result => result.ok && (result.code !== SAVE_RESOLVER_CODES.TARGET_SKIPPED)
      && conditionSavePolicyMatches(result, savePolicy)) ) {
      return selection([], [{reason: "save outcome policy did not match", target}]);
    }
    return selection([unsaved(target)]);
  }
  if ( savePolicy && !saveResolution ) {
    return refusal("MISSING_SAVE_RESOLUTION", "A save-gated condition effect requires a save resolution.");
  }

  if ( savePolicy ) {
    const entries = [];
    const skipped = [];
    for ( const saveResult of saveResolution.results.filter(result => result.code !== SAVE_RESOLVER_CODES.TARGET_SKIPPED) ) {
      if ( saveResult.ok && conditionSavePolicyMatches(saveResult, savePolicy) ) {
        entries.push({
          target: saveResult.target,
          targetContext: saveResult.targetContext,
          saveResult
        });
      } else {
        skipped.push({
          reason: saveResult.ok ? "save outcome policy did not match" : saveResult.reason,
          target: saveResult.target,
          saveResult
        });
      }
    }
    return selection(entries, skipped);
  }

  if ( attackResolution ) {
    // A creature several of its rays hit takes its effects once: only damage repeats per hit.
    return selection(firstHitOnEachCreature(attackResolution.hits).map(hit => unsaved(hit.target, hit.targetContext)),
      attackResolution.misses.map(miss => ({
        reason: "attack did not hit",
        target: miss.target,
        attackResult: miss
      })));
  }

  const targetContexts = targetResolution?.targetContexts ?? [];
  if ( targetContexts.length ) {
    const left = targetContext => (targetContext.selected === false) || targetContext.excluded;
    return selection(targetContexts.filter(targetContext => !left(targetContext))
      .map(targetContext => unsaved(targetContext.target ?? targetContext, targetContext)),
    targetContexts.filter(left).map(targetContext => ({
      reason: "target was not selected",
      target: targetContext.target ?? targetContext
    })));
  }

  return selection((actionContext.targets ?? []).map(target => unsaved(target)));
}

function normalizeConditionSaveOutcomePolicy(policy) {
  if ( !policy ) return null;
  // 2024 "Failure by 5 or More" (a Homunculus's Bite): only a save failed by at least that much.
  if ( Number(policy?.failedBy) > 0 ) return {any: false, outcomes: new Set(), successStates: new Set(), failedBy: Number(policy.failedBy)};
  const tokens = Array.isArray(policy)
    ? policy
    : typeof policy === "object"
      ? policy.applyOn ?? policy.outcomes ?? policy.outcome ?? []
      : [policy];
  const normalized = new Set([].concat(tokens).map(normalizeConditionSaveOutcomeToken).filter(Boolean));
  if ( normalized.has("any") ) return {any: true, outcomes: new Set(), successStates: new Set()};
  return {
    any: false,
    outcomes: new Set([...normalized].filter(token => token.startsWith("outcome:")).map(token => token.slice(8))),
    successStates: new Set([...normalized].filter(token => token.startsWith("success:")).map(token => token.slice(8) === "true"))
  };
}

function normalizeConditionSaveOutcomeToken(value) {
  const token = String(value ?? "").trim().toLowerCase().replace(/[-_\s]/g, "");
  switch ( token ) {
    case "any":
    case "all":
      return "any";
    case "success":
    case "succeeded":
    case "passed":
    case "pass":
      return "success:true";
    case "failure":
    case "failed":
    case "fail":
      return "success:false";
    case "criticalsuccess":
      return `outcome:${SAVE_OUTCOMES.CRITICAL_SUCCESS}`;
    case "criticalfailure":
      return `outcome:${SAVE_OUTCOMES.CRITICAL_FAILURE}`;
    default:
      return Object.values(SAVE_OUTCOMES).includes(value) ? `outcome:${value}` : null;
  }
}

function conditionSavePolicyMatches(saveResult, policy) {
  if ( policy.failedBy ) return (saveResult.success === false) && Number.isFinite(saveResult.margin) && (saveResult.margin <= -policy.failedBy);
  if ( policy.any ) return true;
  if ( policy.outcomes.has(saveResult.outcome) ) return true;
  return policy.successStates.has(saveResult.success);
}

function normalizeDamageDurabilityOptions(options) {
  if ( options === true ) return {};
  if ( !options ) return null;
  return options;
}

/**
 * Each target's components: those meant for it alone (`metadata.targetRefs`: its own Hunter's Mark on one of several
 * targets) only on it, those gated on the d20 (`metadata.natural`) only where its own hit showed it, one whose `predicate`
 * the creature fails (`stateOf`, as an effect row's: Power Word Kill's damage above 100 Hit Points) dealing 0, then its
 * save's outcome on the rest.
 */
function componentsForTargetFromDamage({damage, saveResolution, attackResolution, stateOf}) {
  const saved = componentsForTargetFromSaveOutcomePolicy({damage, saveResolution});
  return (targetContext, components) => {
    const refs = targetLookupRefs(targetContext.target ?? targetContext);
    // Its own hits: the one of its instance when each hit rolled its own attack.
    const mine = hit => sameTargetRefs(targetLookupRefs(hit.target), refs)
      && (!Number.isInteger(targetContext.instance) || (hit.targetContext?.instance === targetContext.instance));
    const hits = (attackResolution?.hits ?? []).filter(mine);
    // A further hit of a repeatable attack deals its own roll (Scorching Ray's second ray: `damage.byInstance`).
    const own = (damage.byInstance?.[targetContext.instance]?.components ?? components).filter(component => (!Array.isArray(component.metadata?.targetRefs)
      || sameTargetRefs(component.metadata.targetRefs, refs)) && gateShown(component, hits)).map(component => {
      const skip = effectEntrySkip({id: component.id, predicate: component.predicate}, {target: targetContext.target ?? targetContext, targetContext}, null, stateOf, null, attackResolution);
      // One it can't judge has no amount, which fails the damage (MISSING_AMOUNT) rather than guess.
      if ( skip ) return {...component, amount: skip.code ? null : 0, rolled: null};
      // "It drops to 0 Hit Points": as much as it has, its Temporary Hit Points included, and nothing takes from that.
      if ( component.toZero ) {
        const health = stateOf?.(targetContext.target ?? targetContext)?.actorSystem?.resources?.health;
        return {...component, amount: health ? ((Number(health.value) || 0) + (Number(health.temp) || 0)) : null, rolled: null, unreducible: true};
      }
      // The type a Critical Hit on this creature deals instead (`damage-types` with `critical`).
      return (component.metadata?.onCritical && hits.some(hit => hit.outcome === ATTACK_OUTCOMES.CRITICAL_HIT))
        ? withTypeChanges(component, component.metadata.onCritical) : component;
    });
    // Missed: only what its damage deals on a miss (damageTargetContextsFromAttack lists a miss only then).
    if ( !hits.length && (attackResolution?.misses ?? []).some(mine) ) return missedDamageComponents(own);
    return saved ? saved(targetContext, own) : own;
  };
}

/**
 * Whether extra damage gated on an attack's hit counts on any of `hits`: on its kept d20 (`metadata.natural`: Mace of
 * Smiting's "roll a 20", N or higher) and on the mode it was rolled with (`metadata.rollModes`: Sneak Attack's Advantage,
 * as a cancel or a rider left it). Always without a gate, never with no hit (a save's damage). Its amount may already be
 * rolled; a gated dice amount is rolled and then left out.
 */
export function gateShown(component, hits=[]) {
  const natural = component?.metadata?.natural;
  const modes = component?.metadata?.rollModes;
  if ( !natural && !Array.isArray(modes) ) return true;
  return hits.some(hit => (!natural || (Number(hit?.roll?.die) >= natural))
    && (!Array.isArray(modes) || modes.includes(hit?.roll?.mode ?? ROLL_MODES.NORMAL)));
}

function componentsForTargetFromSaveOutcomePolicy({damage, saveResolution}) {
  const policy = damage.saveOutcomePolicy ?? damage.savePolicy ?? null;
  if ( !policy || !saveResolution ) return null;
  const saveResults = saveResolution.results
    .filter(result => result.ok)
    .map(result => ({
      result,
      refs: targetLookupRefs(result.target)
    }));

  return (targetContext, components) => {
    const refs = targetLookupRefs(targetContext.target ?? targetContext);
    const saveResult = saveResults.find(entry => sameTargetRefs(refs, entry.refs))?.result ?? null;
    if ( !saveResult ) return components;
    return applySaveOutcomeDamagePolicy(components, saveResult, policy);
  };
}

function applySaveOutcomeDamagePolicy(components, saveResult, policy) {
  const normalized = normalizeSaveOutcomeDamagePolicy(policy);
  // Evasion: where a success halves the damage, the creature takes none on a success and only half on a failure;
  // `none-on-success` (Circle of Power) only the first.
  const evades = (saveResult.targetContext?.overrides ?? []).map(override => override?.type)
    .find(type => ["evasion", "none-on-success"].includes(type));
  if ( evades && (normalized.outcomes.success.multiplier === 0.5) ) {
    normalized.outcomes = {...normalized.outcomes, success: {multiplier: 0}, criticalSuccess: {multiplier: 0},
      ...((evades === "evasion") ? {failure: {multiplier: Math.min(normalized.outcomes.failure.multiplier, 0.5)},
        criticalFailure: {multiplier: Math.min(normalized.outcomes.criticalFailure?.multiplier ?? 1, 0.5)}} : {})};
  }
  const outcomePolicy = normalized.outcomes[saveResult.outcome]
    ?? normalized.outcomes[saveResult.success ? "success" : "failure"]
    ?? {multiplier: 1};
  if ( outcomePolicy.multiplier === 1 ) return components;

  return components.map(component => {
    const amount = component.amount == null
      ? component.amount
      : roundDamageAmount(component.amount * outcomePolicy.multiplier, normalized.rounding);
    return {
      ...component,
      amount,
      metadata: {
        ...(component.metadata ?? {}),
        saveOutcomeDamagePolicy: {
          outcome: saveResult.outcome,
          success: saveResult.success,
          multiplier: outcomePolicy.multiplier,
          originalAmount: component.amount,
          adjustedAmount: amount,
          rounding: normalized.rounding
        }
      }
    };
  });
}

function normalizeSaveOutcomeDamagePolicy(policy) {
  if ( typeof policy === "string" || typeof policy === "number" ) {
    return {
      rounding: "floor",
      outcomes: {
        success: normalizeDamageOutcomePolicy(policy),
        failure: normalizeDamageOutcomePolicy("full")
      }
    };
  }

  return {
    rounding: policy.rounding ?? "floor",
    outcomes: {
      success: normalizeDamageOutcomePolicy(policy.success ?? policy.onSuccess ?? "full"),
      failure: normalizeDamageOutcomePolicy(policy.failure ?? policy.onFailure ?? "full"),
      criticalSuccess: normalizeDamageOutcomePolicy(policy.criticalSuccess ?? policy.onCriticalSuccess ?? policy.success ?? policy.onSuccess ?? "full"),
      criticalFailure: normalizeDamageOutcomePolicy(policy.criticalFailure ?? policy.onCriticalFailure ?? policy.failure ?? policy.onFailure ?? "full")
    }
  };
}

function normalizeDamageOutcomePolicy(value) {
  if ( typeof value === "number" ) return {multiplier: Math.max(value, 0)};
  if ( typeof value === "object" && value ) return {
    multiplier: Math.max(Number(value.multiplier ?? value.amountMultiplier ?? 1) || 0, 0)
  };
  switch ( value ) {
    case "none": return {multiplier: 0};
    case "half": return {multiplier: 0.5};
    case "double": return {multiplier: 2};
    case "full":
    default: return {multiplier: 1};
  }
}

function roundDamageAmount(value, rounding) {
  switch ( rounding ) {
    case "ceil": return Math.ceil(value);
    case "round": return Math.round(value);
    case "none": return value;
    case "floor":
    default: return Math.floor(value);
  }
}

/** Its hits, only the first on each creature (several of Scorching Ray's rays on one). */
function firstHitOnEachCreature(hits) {
  const seen = new Set();
  return hits.filter(hit => {
    const key = hit.target?.tokenId ?? hit.target?.actorId ?? hit.target?.id;
    if ( seen.has(key) ) return false;
    seen.add(key);
    return true;
  });
}

/** The creatures its attack hit, then those it missed when its damage deals something on a miss (dealsDamageOnMiss). */
function damageTargetContextsFromAttack(attackResolution, misses=false) {
  if ( !attackResolution ) return null;
  return [...attackResolution.hits, ...(misses ? attackResolution.misses ?? [] : [])]
    .map(hit => hit.targetContext ?? {target: hit.target, selected: true});
}

/**
 * What a creature its attack missed takes: only its components with a `missOutcomePolicy` ("half", or a multiplier),
 * scaled and rounded down; extra damage riding a hit (Hex, Sneak Attack) has none, so it is left out.
 */
function missedDamageComponents(components) {
  return components.filter(missDamaging).map(component => {
    const {multiplier} = normalizeDamageOutcomePolicy(component.missOutcomePolicy);
    const amount = (component.amount == null) ? component.amount : roundDamageAmount(component.amount * multiplier, "floor");
    return {...component, amount, metadata: {...(component.metadata ?? {}),
      missOutcomeDamagePolicy: {multiplier, originalAmount: component.amount, adjustedAmount: amount}}};
  });
}

function prepareActionDamageComponents({damage, actionContext}) {
  if ( !shouldApplyWeaponSizeScaling(damage, actionContext) ) {
    return {
      components: damage.components ?? [],
      weaponDamageScaling: null
    };
  }

  const weaponSizeContext = damage.weaponSize ?? damage.weaponSizeContext ?? {};
  const weaponDamageScaling = resolveWeaponDamageScaling({
    ...weaponSizeContext,
    weapon: {
      ...(weaponSizeContext.weapon ?? {}),
      ...(damage.weapon ?? {})
    },
    damageComponents: damage.components ?? [],
    metadata: {
      action: actionContext.action,
      ...(weaponSizeContext.metadata ?? {})
    }
  }, weaponSizeContext.policyOptions ?? {});

  return {
    components: weaponDamageScaling.scaledComponents,
    weaponDamageScaling
  };
}

function shouldApplyWeaponSizeScaling(damage, actionContext) {
  const weaponSizeContext = damage?.weaponSize ?? damage?.weaponSizeContext ?? null;
  if ( !weaponSizeContext ) return false;
  if ( weaponSizeContext.manufactured === true || weaponSizeContext.weapon?.manufactured === true ) return true;
  if ( weaponSizeContext.manufactured === false || weaponSizeContext.weapon?.manufactured === false ) return false;

  const weapon = {
    ...(actionContext.action?.weapon ?? {}),
    ...(damage.weapon ?? {}),
    ...(weaponSizeContext.weapon ?? {})
  };
  const kind = String(weapon.kind ?? weapon.category ?? "").toLowerCase();
  return kind === "manufactured" || kind === "manufactured-weapon";
}

function emptyDamageResolutionFromMisses(attackResolution, context) {
  return {
    ok: true,
    code: DAMAGE_RESOLVER_CODES.OK,
    results: [],
    totals: {},
    failures: [],
    skipped: attackResolution.misses.map(miss => ({
      ok: true,
      code: DAMAGE_RESOLVER_CODES.TARGET_SKIPPED,
      target: miss.target,
      targetContext: miss.targetContext ?? null,
      components: [],
      total: 0,
      byDamageType: {},
      reason: "attack did not hit"
    })),
    context
  };
}
