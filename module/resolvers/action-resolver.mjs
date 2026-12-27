import {
  ACTION_RESOLUTION_STAGES,
  ACTION_RESULT_STATUS,
  addResolutionStep,
  beginActionResult,
  createActionContext,
  createActionLifecycleEvent,
  createActionResult,
  failActionResult,
  succeedActionResult,
  withActionTargets
} from "../helpers/action-resolution.mjs";
import {
  AUTOMATION_EVENT_PHASES,
  AUTOMATION_EVENT_TYPES
} from "../helpers/automation-events.mjs";
import {
  rebaseActorResourceMutationPlan,
  resolveActorResourcePayment,
  revertActorResourceMutationPlan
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
import {resolveAttackTargets} from "./attack-resolver.mjs";
import {
  DAMAGE_RESOLVER_CODES,
  resolveDamageTargets
} from "./damage-resolver.mjs";
import {planDamageDurabilityMutations} from "./damage-durability-resolver.mjs";
import {planHealingDurabilityMutations} from "./healing-durability-resolver.mjs";
import {resolveHealingTargets} from "./healing-resolver.mjs";
import {resolveActionTargets} from "./target-resolver.mjs";
import {resolveWeaponDamageScaling} from "../helpers/weapon-sizing.mjs";
import {
  SAVE_RESOLVER_CODES,
  SAVE_OUTCOMES,
  resolveSaveTargets
} from "./save-resolver.mjs";
import {planConditionEffect} from "./effect-resolver.mjs";
import {evaluatePredicate} from "../helpers/predicates.mjs";
import {
  actionDefinitionActivationCost,
  actionDefinitionFromAction,
  actionDefinitionToResolverInput,
  CREATURE_SIZE_ORDER
} from "../helpers/action-definitions.mjs";
import {resolveTargetLookupValue, sameTargetRefs, targetLookupRefs} from "../helpers/target-actor-refs.mjs";
import {normalizeEntityRef} from "../helpers/entity-refs.mjs";
import {ROLL_MODES} from "../helpers/rolls.mjs";
import {
  resolveActionConfiguration,
  validateResolvedActionConfiguration
} from "../helpers/action-configuration.mjs";

export const ACTION_RESOLVER_CODES = Object.freeze({
  OK: "OK",
  TARGETING_FAILED: "TARGETING_FAILED",
  ATTACK_FAILED: "ATTACK_FAILED",
  SAVE_FAILED: "SAVE_FAILED",
  DAMAGE_FAILED: "DAMAGE_FAILED",
  HEALING_FAILED: "HEALING_FAILED",
  EFFECTS_FAILED: "EFFECTS_FAILED",
  ACTION_DEFINITION_INVALID: "ACTION_DEFINITION_INVALID",
  ACTION_CONFIGURATION_INVALID: "ACTION_CONFIGURATION_INVALID",
  PAYMENT_UNAVAILABLE: "PAYMENT_UNAVAILABLE",
  RESOURCE_COMMIT_FAILED: "RESOURCE_COMMIT_FAILED",
  MUTATION_COMMIT_FAILED: "MUTATION_COMMIT_FAILED",
  MUTATION_COMMIT_UNSUPPORTED: "MUTATION_COMMIT_UNSUPPORTED"
});

/* -------------------------------------------- */

export function planActionResolution({
  actorSystem,
  action,
  source=null,
  targets=[],
  targeting=null,
  attack=null,
  save=null,
  damage=null,
  healing=null,
  effects=null,
  durability=null,
  configuration=null,
  configurationContributions=[],
  context={},
  policies={},
  selectedPaymentOptionId=null,
  complete=true
}={}) {
  const definitionResult = action ? actionDefinitionFromAction(action, {actorSystem}) : null;
  let actionDefinition = definitionResult?.definition ?? null;
  const configurationResult = definitionResult?.ok && actionDefinition
    ? resolveConfigurationForAction({
        actionDefinition,
        actorSystem,
        configuration,
        configurationContributions,
        context,
        policies
      })
    : null;
  if ( configurationResult?.ok ) {
    actionDefinition = configurationResult.configuration.effectiveDefinition;
    context = {
      ...context,
      metadata: {
        ...(context.metadata ?? {}),
        resolvedActionConfiguration: summarizeResolvedConfiguration(configurationResult.configuration)
      }
    };
    if ( selectedPaymentOptionId == null ) selectedPaymentOptionId = configurationResult.configuration.selectedPaymentOptionId;
  }
  const definitionInput = definitionResult?.ok && actionDefinition
    ? actionDefinitionToResolverInput(actionDefinition, {
        actorSystem,
        source: source ?? context.source,
        targets,
        targeting,
        attack,
        save,
        damage,
        healing,
        effects,
        context,
        policies
      })
    : {targets, targeting, attack, save, damage, healing, effects, context, policies};
  targets = definitionInput.targets?.length ? definitionInput.targets : targets;
  targeting = definitionInput.targeting;
  attack = definitionInput.attack;
  save = definitionInput.save;
  damage = definitionInput.damage;
  healing = definitionInput.healing;
  effects = definitionInput.effects;
  context = definitionInput.context ?? context;
  policies = definitionInput.policies ?? policies;

  let actionContext = createActionContext({
    ...context,
    action: actionRef(action, actionDefinition, definitionResult),
    source: source ?? context.source,
    targets: targets.length ? targets : context.targets ?? [],
    policies: {...(context.policies ?? {}), ...policies}
  });
  let result = beginActionResult(actionContext);
  if ( result.status === ACTION_RESULT_STATUS.FAILED ) return result;
  if ( definitionResult && !definitionResult.ok ) {
    return failActionResult(result, {
      stage: ACTION_RESOLUTION_STAGES.VALIDATION,
      code: ACTION_RESOLVER_CODES.ACTION_DEFINITION_INVALID,
      reason: definitionResult.code,
      errors: definitionResult.errors,
      data: {
        actionDefinition: definitionResult.definition ?? null,
        validation: definitionResult
      }
    });
  }
  if ( configurationResult && !configurationResult.ok ) {
    return failActionResult(result, {
      stage: ACTION_RESOLUTION_STAGES.VALIDATION,
      code: ACTION_RESOLVER_CODES.ACTION_CONFIGURATION_INVALID,
      reason: configurationResult.code,
      errors: configurationResult.errors,
      data: {
        actionDefinition,
        configuration: configurationResult.configuration ?? null,
        validation: configurationResult
      }
    });
  }

  let targetResolution = null;
  if ( shouldResolveTargets({targeting, actionContext}) ) {
    targetResolution = resolveActionTargets({
      source: actionContext.source,
      targetSet: targeting?.targetSet ?? actionContext.targetSet,
      candidates: targeting?.candidates ?? [],
      targets: (targeting?.targets?.length ? targeting.targets : actionContext.targets) ?? [],
      eligibilityPolicy: targeting?.eligibilityPolicy ?? {},
      refinementPolicy: targeting?.refinementPolicy ?? {},
      decisions: targeting?.decisions ?? [],
      context: {action: actionContext.action, ...(targeting?.context ?? {})},
      required: targeting?.required ?? false,
      metadata: targeting?.metadata ?? {}
    });
    if ( !targetResolution.ok ) {
      return failActionResult(result, {
        stage: ACTION_RESOLUTION_STAGES.TARGETING,
        code: ACTION_RESOLVER_CODES.TARGETING_FAILED,
        reason: targetResolution.code,
        data: {targetResolution}
      });
    }

    actionContext = withActionTargets(
      actionContext,
      finalTargetRefs(targetResolution),
      targetResolution.refinement
    );
    result = createActionResult({...result, context: actionContext});
    result = addResolutionStep(result, {
      stage: ACTION_RESOLUTION_STAGES.TARGETING,
      events: [createActionLifecycleEvent(actionContext, {
        type: AUTOMATION_EVENT_TYPES.TARGETS_SELECTED,
        phase: AUTOMATION_EVENT_PHASES.AFTER,
        data: {targetResolution}
      })],
      consequences: [{
        type: "targetsSelected",
        targetContexts: targetResolution.targetContexts
      }],
      data: {targetResolution}
    });
  }

  let attackResolution = null;
  if ( shouldResolveAttack(attack) ) {
    attackResolution = resolveAttackTargets({
      roll: attack.roll,
      targetContexts: attack.targetContexts ?? targetResolution?.targetContexts ?? [],
      targets: attack.targets ?? (targetResolution ? [] : actionContext.targets),
      defense: attack.defense ?? null,
      defenseKey: attack.defenseKey ?? "ac",
      policy: {...(policies.attack ?? {}), ...(attack.policy ?? {})},
      context: {
        action: actionContext.action,
        source: actionContext.source,
        ...(attack.context ?? {})
      }
    });
    if ( !attackResolution.ok ) {
      return failActionResult(result, {
        stage: ACTION_RESOLUTION_STAGES.ROLL,
        code: ACTION_RESOLVER_CODES.ATTACK_FAILED,
        reason: attackResolution.code,
        data: {attackResolution}
      });
    }

    result = addResolutionStep(result, {
      stage: ACTION_RESOLUTION_STAGES.ROLL,
      events: attackEvents(actionContext, attackResolution),
      consequences: [{
        type: "attackResolved",
        attackResolution
      }],
      data: {attackResolution}
    });
  }

  let saveResolution = null;
  if ( shouldResolveSave(save) ) {
    saveResolution = resolveSaveTargets({
      roll: save.roll,
      targetContexts: save.targetContexts ?? targetResolution?.targetContexts ?? [],
      targets: save.targets ?? (targetResolution ? [] : actionContext.targets),
      dc: save.dc ?? null,
      dcKey: save.dcKey ?? "save",
      saveKey: save.saveKey ?? save.ability ?? null,
      policy: {...(policies.save ?? {}), ...(save.policy ?? {})},
      context: {
        action: actionContext.action,
        source: actionContext.source,
        ...(save.context ?? {})
      }
    });
    if ( !saveResolution.ok ) {
      return failActionResult(result, {
        stage: ACTION_RESOLUTION_STAGES.ROLL,
        code: ACTION_RESOLVER_CODES.SAVE_FAILED,
        reason: saveResolution.code,
        data: {saveResolution}
      });
    }

    result = addResolutionStep(result, {
      stage: ACTION_RESOLUTION_STAGES.ROLL,
      events: saveEvents(actionContext, saveResolution),
      consequences: [{
        type: "saveResolved",
        saveResolution
      }],
      data: {saveResolution}
    });
  }

  if ( shouldResolveDamage(damage) ) {
    const damageResolution = resolveActionDamage({
      damage,
      targetResolution,
      attackResolution,
      saveResolution,
      actionContext
    });
    if ( !damageResolution.ok ) {
      return failActionResult(result, {
        stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
        code: ACTION_RESOLVER_CODES.DAMAGE_FAILED,
        reason: damageResolution.code,
        data: {damageResolution}
      });
    }

    const durabilityResolution = resolveDamageDurability({
      damage,
      durability,
      damageResolution,
      actionContext
    });
    if ( durabilityResolution && !durabilityResolution.ok ) {
      return failActionResult(result, {
        stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
        code: ACTION_RESOLVER_CODES.DAMAGE_FAILED,
        reason: durabilityResolution.code,
        data: {damageResolution, durabilityResolution}
      });
    }

    result = addResolutionStep(result, {
      stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
      consequences: [{
        type: "damageResolved",
        damageResolution,
        ...(durabilityResolution ? {durabilityResolution} : {})
      }],
      mutationPlans: durabilityResolution?.mutationPlans ?? [],
      data: {
        damageResolution,
        ...(durabilityResolution ? {durabilityResolution} : {})
      }
    });
  }

  if ( shouldResolveHealing(healing) ) {
    const healingResolution = resolveActionHealing({
      healing,
      targetResolution,
      actionContext
    });
    if ( !healingResolution.ok ) {
      return failActionResult(result, {
        stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
        code: ACTION_RESOLVER_CODES.HEALING_FAILED,
        reason: healingResolution.code,
        data: {healingResolution}
      });
    }

    const durabilityResolution = resolveHealingDurability({
      healing,
      durability,
      healingResolution,
      actionContext
    });
    if ( durabilityResolution && !durabilityResolution.ok ) {
      return failActionResult(result, {
        stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
        code: ACTION_RESOLVER_CODES.HEALING_FAILED,
        reason: durabilityResolution.code,
        data: {healingResolution, durabilityResolution}
      });
    }

    result = addResolutionStep(result, {
      stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
      consequences: [{
        type: "healingResolved",
        healingResolution,
        ...(durabilityResolution ? {durabilityResolution} : {})
      }],
      mutationPlans: durabilityResolution?.mutationPlans ?? [],
      data: {
        healingResolution,
        ...(durabilityResolution ? {durabilityResolution} : {})
      }
    });
  }

  if ( shouldResolveEffects(effects) ) {
    const effectResolution = resolveActionEffects({
      effects,
      targetResolution,
      attackResolution,
      saveResolution,
      actionContext
    });
    if ( !effectResolution.ok ) {
      return failActionResult(result, {
        stage: ACTION_RESOLUTION_STAGES.EFFECTS,
        code: ACTION_RESOLVER_CODES.EFFECTS_FAILED,
        reason: effectResolution.code,
        data: {effectResolution}
      });
    }

    result = addResolutionStep(result, {
      stage: ACTION_RESOLUTION_STAGES.EFFECTS,
      consequences: [{
        type: "effectsResolved",
        effectResolution
      }],
      mutationPlans: effectResolution.mutationPlans,
      data: {effectResolution}
    });
  }

  const payment = resolveActorResourcePayment({
    actorSystem,
    cost: actionActivationCost(action, actionDefinition),
    action: actionContext.action,
    policies: actionContext.policies,
    selectedPaymentOptionId,
    selectedPaymentPlan: configurationResult?.configuration?.selectedPaymentPlan ?? null
  });
  if ( !payment.ok ) {
    return failActionResult(result, {
      stage: ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
      code: ACTION_RESOLVER_CODES.PAYMENT_UNAVAILABLE,
      reason: payment.code,
      data: {payment}
    });
  }

  const paymentRequiredEvent = createActionLifecycleEvent(actionContext, {
    type: AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED,
    phase: AUTOMATION_EVENT_PHASES.BEFORE,
    data: {
      paymentPlan: payment.paymentPlan,
      mutationPlan: payment.mutationPlan
    }
  });
  const withPayment = addResolutionStep(result, {
    stage: ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
    events: [paymentRequiredEvent],
    consequences: [{
      type: "resourcePayment",
      paymentPlan: payment.paymentPlan,
      resourcesAfter: payment.resourcesAfter
    }],
    mutationPlans: [{
      type: "resourcePayment",
      resolver: "ResourceResolver",
      plan: payment.mutationPlan
    }],
    data: {
      paymentPlan: payment.paymentPlan,
      discovery: payment.discovery
    }
  });

  return complete ? succeedActionResult(withPayment) : withPayment;
}

/* -------------------------------------------- */

export async function commitPlannedActionResult({result, actor, targetActors, authority, persistencePort=null, snapshotActor=null}={}) {
  if ( result?.status === ACTION_RESULT_STATUS.FAILED || result?.status === ACTION_RESULT_STATUS.CANCELLED ) {
    return result;
  }

  const transactionCommit = await executeActionMutationTransaction({
    result,
    actor,
    targetActors,
    authority,
    persistencePort,
    snapshotActor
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

export async function executeActionMutationTransaction({result, actor, targetActors, authority, persistencePort=null, snapshotActor=null}={}) {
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
    operations: [...targetOperations.operations, ...updateOperations, ...sourceOperations].map(operation => onDrop(operation, drops)),
    persistencePort,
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
      // A plan its drop to 0 no longer held (whenDropped) wrote nothing, so it is left out.
      mutationPlans: result.mutationPlans.flatMap(plan => {
        const payment = paymentMutationPlans.indexOf(plan);
        const committed = (payment >= 0) ? committedPayments.get(payment)
          : committedPlans.get(targetMutationPlans.indexOf(plan));
        if ( committed?.metadata?.skipped ) return [];
        if ( payment >= 0 ) return [committed?.metadata?.mutationPlan ?? plan];
        return [committed?.metadata?.mutationPlan?.plan?.rebased ? committed.metadata.mutationPlan : plan];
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
      const ok = await commitActorUpdateOperation(operation);
      committed = plan;
      return ok;
    }),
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
      const to = from + (payment.to - payment.from);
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

function resolveConfigurationForAction({
  actionDefinition,
  actorSystem,
  configuration,
  configurationContributions=[],
  context={},
  policies={}
}) {
  if ( !configuration && !configurationContributionCount(configurationContributions) ) return null;

  if ( configuration?.effectiveDefinition ) {
    const validation = validateResolvedActionConfiguration({
      configuration,
      actorSystem,
      context,
      policies
    });
    if ( !validation.ok ) return {
      ok: false,
      code: validation.code,
      errors: validation.errors,
      configuration,
      validation
    };
    return {
      ok: true,
      code: ACTION_RESOLVER_CODES.OK,
      configuration: {
        ...configuration,
        payment: {
          ...(configuration.payment ?? {}),
          discovery: validation.payment.discovery,
          selectedPaymentOptionId: validation.payment.selectedPaymentOptionId,
          selectedPaymentPlan: validation.payment.selectedPaymentPlan
        },
        selectedPaymentOptionId: validation.payment.selectedPaymentOptionId,
        selectedPaymentPlan: validation.payment.selectedPaymentPlan
      },
      validation
    };
  }

  const choices = configuration?.choices
    ?? configuration?.responses
    ?? configuration
    ?? {};
  const result = resolveActionConfiguration({
    definition: actionDefinition,
    actorSystem,
    choices,
    configurationContributions,
    context,
    policies
  });
  if ( !result.ok ) return {
    ok: false,
    code: result.code,
    errors: result.errors,
    configuration: result.configuration,
    validation: result
  };
  return result;
}

function configurationContributionCount(contributions) {
  if ( contributions == null ) return 0;
  if ( Array.isArray(contributions) ) return contributions.length;
  if ( contributions instanceof Set || contributions instanceof Map ) return contributions.size;
  return 1;
}

function summarizeResolvedConfiguration(configuration) {
  return {
    id: configuration.id,
    actionDefinitionId: configuration.actionDefinitionId,
    castingLevel: configuration.castingLevel ?? null,
    selectedPaymentOptionId: configuration.selectedPaymentOptionId ?? null,
    choices: (configuration.choices ?? []).map(choice => ({
      id: choice.id,
      type: choice.type,
      value: choice.value,
      optionId: choice.optionId ?? null,
      source: choice.source ?? null,
      metadata: choice.metadata ?? {}
    })),
    selectedDamageTypes: configuration.selectedDamageTypes ?? {}
  };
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

export function shouldResolveAttack(attack) {
  return !!attack;
}

export function shouldResolveSave(save) {
  return !!save;
}

export function shouldResolveDamage(damage) {
  return !!damage;
}

export function shouldResolveHealing(healing) {
  return !!healing;
}

export function shouldResolveEffects(effects) {
  if ( Array.isArray(effects) ) return effects.length > 0;
  if ( !effects ) return false;
  return !!effects.condition || !!effects.conditions?.length || !!effects.items?.length;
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
    adjustments: options.adjustments ?? options.damageAdjustments ?? null,
    adjustmentProfiles: options.adjustmentProfiles ?? options.targetAdjustments ?? {},
    reductionsByTarget: options.reductionsByTarget ?? {},
    multipliersByTarget: options.multipliersByTarget ?? {},
    absorptionsByTarget: options.absorptionsByTarget ?? {},
    concentration: options.concentration ?? damage?.concentration ?? null,
    resourceId: options.resourceId ?? "health",
    source: actionContext.source,
    metadata: {
      action: actionContext.action,
      ...(options.metadata ?? {})
    }
  });
}

export function resolveActionHealing({healing, targetResolution, actionContext}) {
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
 * Why `entry` (a creature an effect row reached) is left out, else null: bigger than its `maxSize` (Prone on one Huge or
 * smaller; an unknown size is not), not damaged by its Action (`whenDamaged`), not healed by it (`whenHealed`, `healedTargets`:
 * a divided total's creature given no share), not one its part was drawn for
 * (`metadata.targetRefs`: the ray each creature drew, as damage reads it), or failing its `predicate`, judged on its target
 * context as targeting judged it (tags, disposition, size) with what `stateOf(target)` gives laid over (`{actor, actorSystem,
 * conditions}`: the creature before this Action commits, so a condition this very Action gives is not yet there). A
 * predicate it cannot judge (no `stateOf`, or no creature) is `{code}`: a failure, never a guess. One check for condition
 * and item rows alike.
 */
export function effectEntrySkip(request, entry, damagedTargets=null, stateOf=null, healedTargets=null) {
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
    const result = evaluatePredicate(request.predicate, {...(entry.targetContext ?? {}), tags: entry.targetContext?.tags ?? entry.target?.tags,
      ...seen});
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
      const skip = effectEntrySkip(request, entry, damagedTargets, stateOf, healedTargets);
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
        ...(request.keepAttack ? {keepAttack: true} : {})});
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
      const skip = effectEntrySkip(request, entry, damagedTargets, stateOf, healedTargets);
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
        existingConditions: existingConditionsForEffectTarget(request, entry),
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
    }
  }

  if ( failures.length ) {
    return {
      ok: false,
      code: failures[0].code,
      resolver: "ActionResolver",
      effectType: "condition",
      conditionPlans,
      mutationPlans,
      itemOutcomes,
      skipped,
      failures,
      context: {
        action: actionContext.action,
        source: actionContext.source
      }
    };
  }

  return {
    ok: true,
    code: ACTION_RESOLVER_CODES.OK,
    resolver: "ActionResolver",
    effectType: "condition",
    conditionPlans,
    mutationPlans,
    itemOutcomes,
    skipped,
    failures: [],
    context: {
      action: actionContext.action,
      source: actionContext.source
    }
  };
}

function normalizeActionConditionEffectRequests({effects, actionContext}) {
  const root = Array.isArray(effects) ? {} : effects ?? {};
  const entries = Array.isArray(effects)
    ? effects
    : [
        ...(Array.isArray(root.conditions) ? root.conditions : []),
        ...(root.condition ? [root.condition] : [])
      ];

  return entries
    .filter(entry => entry && typeof entry === "object")
    .map((entry, index) => ({
      ...entry,
      conditionId: entry.conditionId ?? entry.id ?? entry.slug ?? entry.type ?? null,
      levels: entry.levels ?? entry.delta ?? entry.levelDelta ?? 1,
      conditionDefinitions: entry.conditionDefinitions ?? root.conditionDefinitions ?? root.definitions,
      existingConditions: entry.existingConditions ?? root.existingConditions ?? null,
      existingConditionsByTarget: entry.existingConditionsByTarget ?? root.existingConditionsByTarget ?? null,
      duration: entry.duration ?? root.duration ?? null,
      concentration: entry.concentration ?? root.concentration ?? null,
      source: entry.source ?? root.source ?? actionContext.source,
      origin: entry.origin ?? entry.spell ?? root.origin ?? root.spell ?? actionContext.action,
      saveOutcomePolicy: entry.saveOutcomePolicy ?? entry.savePolicy ?? root.saveOutcomePolicy ?? root.savePolicy ?? null,
      metadata: {
        ...(root.metadata ?? {}),
        ...(entry.metadata ?? {}),
        effectIndex: index
      }
    }));
}

export function conditionEffectTargetsForRequest({request, targetResolution, attackResolution, saveResolution, actionContext}) {
  const savePolicy = normalizeConditionSaveOutcomePolicy(request.saveOutcomePolicy);
  // An effect on the Action's own user (`appliesTo: "source"`), whatever its targets rolled; one with a save outcome
  // policy only once a creature's save matches it, as its user's own healing does.
  if ( request.appliesTo === "source" ) {
    const target = actionContext.source ? normalizeEntityRef(actionContext.source) : null;
    if ( target && savePolicy && !(saveResolution?.results ?? []).some(result => result.ok && (result.code !== SAVE_RESOLVER_CODES.TARGET_SKIPPED)
      && conditionSavePolicyMatches(result, savePolicy)) ) {
      return {ok: true, code: ACTION_RESOLVER_CODES.OK, entries: [], skipped: [{reason: "save outcome policy did not match", target}]};
    }
    return target ? {ok: true, code: ACTION_RESOLVER_CODES.OK, entries: [{target, targetContext: {target, selected: true}, saveResult: null}],
      skipped: []} : {ok: false, code: "MISSING_SOURCE", reason: "An effect on its Action's user requires the Action's source.",
      entries: [], skipped: []};
  }
  if ( savePolicy && !saveResolution ) {
    return {
      ok: false,
      code: "MISSING_SAVE_RESOLUTION",
      reason: "A save-gated condition effect requires a save resolution.",
      entries: [],
      skipped: []
    };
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
    return {ok: true, code: ACTION_RESOLVER_CODES.OK, entries, skipped};
  }

  if ( request.targetContexts?.length ) {
    return {
      ok: true,
      code: ACTION_RESOLVER_CODES.OK,
      entries: request.targetContexts.map(targetContext => ({
        target: targetContext.target ?? targetContext,
        targetContext,
        saveResult: null
      })),
      skipped: []
    };
  }

  if ( request.targets?.length ) {
    return {
      ok: true,
      code: ACTION_RESOLVER_CODES.OK,
      entries: request.targets.map(target => ({
        target,
        targetContext: {target, selected: true},
        saveResult: null
      })),
      skipped: []
    };
  }

  if ( attackResolution ) {
    return {
      ok: true,
      code: ACTION_RESOLVER_CODES.OK,
      // A creature several of its rays hit takes its effects once: only damage repeats per hit.
      entries: firstHitOnEachCreature(attackResolution.hits).map(hit => ({
        target: hit.target,
        targetContext: hit.targetContext ?? {target: hit.target, selected: true},
        saveResult: null
      })),
      skipped: attackResolution.misses.map(miss => ({
        reason: "attack did not hit",
        target: miss.target,
        attackResult: miss
      }))
    };
  }

  const targetContexts = targetResolution?.targetContexts ?? [];
  if ( targetContexts.length ) {
    return {
      ok: true,
      code: ACTION_RESOLVER_CODES.OK,
      entries: targetContexts
        .filter(targetContext => targetContext.selected !== false && !targetContext.excluded)
        .map(targetContext => ({
          target: targetContext.target ?? targetContext,
          targetContext,
          saveResult: null
        })),
      skipped: targetContexts
        .filter(targetContext => targetContext.selected === false || targetContext.excluded)
        .map(targetContext => ({
          reason: "target was not selected",
          target: targetContext.target ?? targetContext
        }))
    };
  }

  return {
    ok: true,
    code: ACTION_RESOLVER_CODES.OK,
    entries: (actionContext.targets ?? []).map(target => ({
      target,
      targetContext: {target, selected: true},
      saveResult: null
    })),
    skipped: []
  };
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

function existingConditionsForEffectTarget(request, entry) {
  const byTarget = request.existingConditionsByTarget;
  const target = entry.target ?? {};
  const keys = [
    target.ref,
    target.id,
    target.actorId,
    target.tokenId,
    target.uuid
  ].filter(Boolean);

  if ( byTarget instanceof Map ) {
    for ( const key of keys ) {
      if ( byTarget.has(key) ) return byTarget.get(key);
    }
  } else if ( byTarget && typeof byTarget === "object" ) {
    for ( const key of keys ) {
      if ( byTarget[key] ) return byTarget[key];
    }
  }

  if ( typeof request.existingConditions === "function" ) {
    return request.existingConditions({
      target,
      targetContext: entry.targetContext,
      saveResult: entry.saveResult
    });
  }
  return request.existingConditions;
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
      const skip = effectEntrySkip({id: component.id, predicate: component.predicate}, {target: targetContext.target ?? targetContext, targetContext}, null, stateOf);
      // One it can't judge has no amount, which fails the damage (MISSING_AMOUNT) rather than guess.
      return skip ? {...component, amount: skip.code ? null : 0, rolled: null} : component;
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
