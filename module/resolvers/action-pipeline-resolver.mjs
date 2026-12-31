import {attackedName} from "../helpers/multiplayer-authority.mjs";
import {
  TARGET_DEFAULT_SELECTION,
  TARGET_OPERATIONS
} from "../helpers/targeting.mjs";
import {WILDPATH} from "../config.mjs";
import {resolveTargetLookupValue, sameTargetRefs, targetLookupRefs} from "../helpers/target-actor-refs.mjs";
import {relatedContext} from "../helpers/related-creatures.mjs";
import {feetApart, footprintDistance} from "../helpers/grid-footprints.mjs";
import {resolveActorDefense} from "../helpers/combat-statistics.mjs";
import {hitDiceSpend, isFollowUp, withHitDieOutcomes} from "../helpers/spellcasting.mjs";
import {pushDistance, pushFeet, pushable, pushedTargets, rolledTargets} from "../helpers/forced-movement.mjs";
import {
  actionDefinitionActivationCost,
  actionDefinitionFromAction,
  actionDefinitionToResolverInput,
  castLevelOf,
  costsAtEvent,
  drawRange,
  isKeepEffect,
  startsConcentration,
  withRuleCriticalDice
} from "../helpers/action-definitions.mjs";
import {
  ACTION_CONFIGURATION_CODES,
  castsWithSlot,
  discoverActionConfigurationChoices,
  resolveActionConfiguration,
  validateResolvedActionConfiguration
} from "../helpers/action-configuration.mjs";
import {
  RESOLUTION_REQUEST_TYPES,
  RESOLUTION_STAGE_STATUS,
  RESOLUTION_STATE_STATUS,
  completeResolutionStage,
  continueResolutionStage,
  createResolutionPipelineStage,
  createResolutionRequest,
  createResolutionState,
  failResolutionStage,
  getResolutionResponse,
  resumeResolutionPipeline,
  runResolutionPipeline,
  updateResolutionState,
  waitResolutionStage
} from "../helpers/resolution-state.mjs";
import {
  ACTION_RESOLUTION_STAGES,
  ACTION_RESULT_STATUS,
  addResolutionStep,
  beginActionResult,
  createActionContext,
  createActionLifecycleEvent,
  createActionResult,
  failActionResult,
  withActionTargets
} from "../helpers/action-resolution.mjs";
import {
  AUTOMATION_EVENT_PHASES,
  AUTOMATION_EVENT_TYPES,
  createAutomationEvent
} from "../helpers/automation-events.mjs";
import {
  ROLL_AUTHORITY,
  ROLL_MODES,
  ROLL_TYPES,
  bonusDiceRequest,
  createD20RollRequest,
  createDamageRollRequest,
  normalizeRollResponseValue,
  rollBounds,
  rollFormulaForRequest,
  rollResultToDamageComponents,
  compoundFormula,
  isCompoundRoll,
  droppedD20,
  rollResultToResolverRoll,
  combineRollModes,
  diceRerollModifiers,
  normalizeRollMode,
  countedRollTotal
} from "../helpers/rolls.mjs";
import {
  ACTION_RESOLVER_CODES,
  actionActivationCost,
  actionRef,
  attackEvents,
  commitPlannedActionResult,
  conditionEffectTargetsForRequest,
  dealsDamageOnMiss,
  finalTargetRefs,
  gateShown,
  effectEntrySkip,
  resolveActionDamage,
  raisedMaximum,
  resolveActionEffects,
  resolveActionHealing,
  sameEffectTarget,
  resolveDamageDurability,
  resolveHealingDurability,
  saveEvents,
  shouldResolveEffects,
  shouldResolveTargets
} from "./action-resolver.mjs";
import {actorSystemAfterPayments, createActorResourceMutationPlan, resolveActorResourcePayment, targetPoolPlan, withResourceRestores} from "./resource-resolver.mjs";
import {ACTOR_RESOURCE_TO_ECONOMY_ID, SLOT_SPENT} from "../helpers/action-economy.mjs";
import {PACT_SLOT_POOL, pactMagic} from "../helpers/spellcasting.mjs";
import {createActorHealingMutationPlan, dropsToZero, fallsToZero, keptUp, standsNoChance} from "./durability-resolver.mjs";
import {evaluateValueExpression, expressionRange, selectTableRows} from "../helpers/value-expressions.mjs";
import {formatFormula} from "../helpers/formula.mjs";
import {TARGET_RESOLVER_CODES, resolveActionTargets} from "./target-resolver.mjs";
import {actionTags} from "../helpers/rule-elements.mjs";
import {effectEndings} from "../helpers/effect-sources.mjs";
import {resolveDamageTargets} from "./damage-resolver.mjs";
import {damageFacts} from "../helpers/damage-facts.mjs";
import {resolveHealingTargets} from "./healing-resolver.mjs";
import {ATTACK_DEFAULT_POLICY, isNaturalCriticalHit, resolveAttackTargets} from "./attack-resolver.mjs";
import {groupByDamageType, splitTotal} from "./damage-adjustment-resolver.mjs";
import {SAVE_OUTCOMES, resolveSaveAgainstDC, succeedInstead, resolveSaveTargets} from "./save-resolver.mjs";
import {CONCENTRATION_OUTCOMES, planConcentrationChecks, resolveConcentrationCheckResults} from "./concentration-resolver.mjs";
import {planEffectLifecycle} from "./effect-lifecycle-resolver.mjs";
import {
  REACTION_WINDOW_TIMINGS,
  automaticReaction,
  completeReactionChildResolution,
  pickEligible,
  planReactionWindow,
  createReactionWindowStage
} from "./reaction-resolver.mjs";
import {mutationTargetIdentity} from "../helpers/mutation-target.mjs";
import {clonePlain, finiteNumber} from "../helpers/values.mjs";

export const ACTION_PIPELINE_STAGE_IDS = Object.freeze({
  CONFIGURATION: "action.configuration",
  TARGETING: "action.targeting",
  RANGE: "action.range",
  WILLING: "action.willing",
  DRAW: "action.draw",
  CHECK_ROLL: "action.check-roll",
  CHECK_OUTCOME: "action.check-outcome",
  ATTACK_ROLL: "action.attack-roll",
  ATTACK_OUTCOME: "action.attack-outcome",
  REACTION_AFTER_ACTION_DECLARED: "action.reaction.after-action-declared",
  REACTION_AFTER_ATTACK_OUTCOME: "action.reaction.after-attack-outcome",
  REACTION_AFTER_CHECK_OUTCOME: "action.reaction.after-check-outcome",
  REACTION_BEFORE_DAMAGE: "action.reaction.before-damage",
  REACTION_AFTER_DAMAGE: "action.reaction.after-damage",
  REACTION_AFTER_DAMAGE_REDUCED: "action.reaction.after-damage-reduced",
  REACTION_BEFORE_PUSH: "action.reaction.before-push",
  SAVE_ROLL: "action.save-roll",
  SAVE_OUTCOME: "action.save-outcome",
  DAMAGE_ROLL: "action.damage-roll",
  HEALING_ROLL: "action.healing-roll",
  DAMAGE: "action.damage",
  HEALING: "action.healing",
  EFFECTS: "action.effects",
  CONCENTRATION: "action.concentration",
  PAYMENT: "action.payment",
  READY_TO_COMMIT: "action.ready-to-commit",
  COMMIT: "action.commit",
  FINALIZATION: "action.finalization"
});

export const ACTION_PIPELINE_CODES = Object.freeze({
  OK: "OK",
  ACTION_DEFINITION_INVALID: "ACTION_DEFINITION_INVALID",
  ACTION_CONFIGURATION_INVALID: "ACTION_CONFIGURATION_INVALID",
  RANGE_UNAVAILABLE: "RANGE_UNAVAILABLE",
  TARGET_OUT_OF_RANGE: "TARGET_OUT_OF_RANGE",
  ACTION_PLANNING_FAILED: "ACTION_PLANNING_FAILED"
});

/* -------------------------------------------- */

/** @param {object} options */
export function createActionResolutionState({
  id=null,
  actor=null,
  actorSystem=null,
  action=null,
  source=null,
  targets=[],
  targeting=null,
  attack=null,
  save=null,
  check=null,
  damage=null,
  healing=null,
  effects=null,
  durability=null,
  slotRecall=null,
  concentration=null,
  concentrationCast=null,
  reactions=null,
  configuration=null,
  context={},
  policies={},
  selectedPaymentOptionId=null,
  controller=null,
  parentId=null,
  relationship=null,
  sourceEvent=null,
  depth=0,
  maxDepth=8,
  ancestry=[],
  triggerIdentities=[],
  metadata={}
}={}) {
  const sourceActorSystem = actorSystem ?? actor?.system ?? null;
  const definitionResult = action ? actionDefinitionFromAction(action, {actor, actorSystem: sourceActorSystem}) : null;
  const actionDefinition = definitionResult?.definition ?? null;
  const actionForState = actionFromDefinition(actionDefinition, action);
  const actionSource = source ?? actorSource(actor);

  return createResolutionState({
    id,
    parentId,
    relationship,
    sourceEvent,
    depth,
    maxDepth,
    ancestry,
    triggerIdentities,
    actionDefinition,
    source: actionSource,
    configuration,
    targets,
    input: {
      actorSystem: sourceActorSystem,
      action: actionForState,
      source: actionSource,
      targets,
      targeting,
      attack,
      save,
      check,
      damage,
      healing,
      effects,
      durability,
      slotRecall,
      concentration,
      ...(concentrationCast ? {concentrationCast} : {}),
      reactions,
      configuration,
      context,
      policies,
      selectedPaymentOptionId,
      controller
    },
    validation: definitionResult ? [{
      type: "action-definition",
      ok: definitionResult.ok,
      code: definitionResult.code,
      errors: definitionResult.errors ?? []
    }] : [],
    metadata
  });
}

/* -------------------------------------------- */

export function createActionResolutionPipeline({reactions=false}={}) {
  const stages = [createConfigurationStage()];
  if ( reactions ) stages.push(createActionPipelineReactionStage(REACTION_WINDOW_TIMINGS.AFTER_ACTION_DECLARED));
  stages.push(
    createTargetingStage(),
    createRangeStage(),
    createWillingStage(),
    createDrawStage(),
    createCheckRollStage(),
    createCheckOutcomeStage()
  );
  if ( reactions ) stages.push(createActionPipelineReactionStage(REACTION_WINDOW_TIMINGS.AFTER_CHECK_OUTCOME));
  stages.push(
    createAttackRollStage(),
    createAttackOutcomeStage()
  );
  if ( reactions ) stages.push(createActionPipelineReactionStage(REACTION_WINDOW_TIMINGS.AFTER_OUTCOME));
  stages.push(
    createSaveRollStage(),
    createSaveOutcomeStage(),
    createDamageRollStage()
  );
  // "When you take damage" (Stone's Endurance): before its damage is planned, so a reaction can still change it.
  if ( reactions ) stages.push(createActionPipelineReactionStage(REACTION_WINDOW_TIMINGS.BEFORE_DAMAGE));
  stages.push(createDamageStage());
  if ( reactions ) stages.push(createActionPipelineReactionStage(REACTION_WINDOW_TIMINGS.AFTER_DAMAGE));
  // "If you reduce the damage to 0" (Deflect Attacks' Redirect): once a reaction's reduction is in its planned damage.
  if ( reactions ) stages.push(createActionPipelineReactionStage(REACTION_WINDOW_TIMINGS.AFTER_DAMAGE_REDUCED));
  // "If an effect moves you against your will" (Dwarven Plate): once a reaction's push is set too (Forceful Blow).
  if ( reactions ) stages.push(createActionPipelineReactionStage(REACTION_WINDOW_TIMINGS.BEFORE_PUSH));
  stages.push(
    createHealingRollStage(),
    createHealingStage(),
    createEffectStage(),
    createConcentrationStage(),
    createPaymentStage(),
    createReadyToCommitStage()
  );
  return stages.map(stage => (TARGETED_STAGE_IDS.has(stage.id) ? skippedWithoutTargets(stage) : stage));
}

/**
 * A target its rules leave untouched by this Action (`Unaffected`, found by the runtime: `context.unaffected`) stays
 * targeted, so the Action is still spent, but is excluded from what it does: no attack, save, damage or effect.
 */
function withoutUnaffected(resolution, unaffected=[], dropped=[]) {
  const keys = new Set(normalizeArray(unaffected).map(rollModeTargetKey));
  // A reflection that missed (reflectionLands): its user was never its target, so it leaves without a trace.
  const gone = new Set(normalizeArray(dropped).map(rollModeTargetKey));
  if ( !resolution.ok || !(keys.size || gone.size) ) return resolution;
  const spared = target => keys.has(rollModeTargetKey(target)) || gone.has(rollModeTargetKey(target));
  return {...resolution,
    refinement: {...resolution.refinement, finalTargets: (resolution.refinement?.finalTargets ?? []).filter(target => !spared(target))},
    targetContexts: (resolution.targetContexts ?? []).filter(context => !gone.has(rollModeTargetKey(context.target ?? context)))
      .map(context => (spared(context.target ?? context) ? {...context, excluded: true, resolutionState: "excluded", unaffected: true} : context))};
}

/**
 * Whether an Action reflected onto its user reaches it (`context.reflected`, found by the runtime: an `Unaffected` rule's
 * `reflect` on a creature it was aimed at, its user then prepared as a target too): it does when a reflecting creature's
 * chance lands (its `formula`, a RollRequest its controller answers, at least `atLeast`) or that creature has none.
 * Until each roll is answered, `{stage}`; then `{state}` with the rolls recorded and `dropped`: its user, when none landed.
 */
function reflectionLands(state, input) {
  const reflected = normalizeArray(input.context?.reflected).filter(entry => entry?.target);
  let current = state;
  let lands = false;
  for ( const entry of reflected ) {
    if ( entry.formula === undefined ) { lands = true; continue; }
    const by = entry.by ?? {};
    const rolled = rollForTargets(current, {stageId: ACTION_PIPELINE_STAGE_IDS.TARGETING,
      requestId: requestIdFor(current, `reflect:${by.tokenId ?? by.id}`), formula: entry.formula, targets: [by],
      label: entry.label ?? null, input, targetKey: rollModeTargetKey(by), chooser: ROLL_AUTHORITY.TARGET_CONTROLLER,
      reason: "A creature rolls whether it turns the Action on its user."});
    if ( rolled.stage ) return {stage: rolled.stage};
    current = rolled.state;
    if ( rolled.total >= Number(entry.atLeast) ) lands = true;
  }
  return {state: current, dropped: (reflected.length && !lands) ? [reflected[0].target] : []};
}

/**
 * The targeting of an Action reflected onto its user (`context.reflected`): its user is kept from a refinement prompt
 * (`undisclosed`), so the prompt neither reveals the reflection nor shares instances with it, and takes the reflecting
 * creatures' shares of the Action's instances (`sharesOf`: Magic Missile's darts at a Tarrasque all turn on its caster).
 */
function withReflectedUser(targeting, reflected) {
  const entries = normalizeArray(reflected).filter(entry => entry?.target);
  if ( !entries.length || !targeting?.candidates?.length ) return targeting;
  const userKey = rollModeTargetKey(entries[0].target);
  const byKeys = new Set(entries.map(entry => rollModeTargetKey(entry.by)));
  const user = targeting.candidates.find(candidate => rollModeTargetKey(candidate) === userKey);
  if ( !user ) return targeting;
  const by = targeting.candidates.filter(candidate => byKeys.has(rollModeTargetKey(candidate))).map(candidate => String(candidate.id));
  return {...targeting, candidates: targeting.candidates.map(candidate => ((candidate === user) ? {...candidate, undisclosed: true} : candidate)),
    refinementPolicy: {...(targeting.refinementPolicy ?? {}), sharesOf: {[String(user.id)]: by}}};
}

const TARGETED_STAGE_IDS = new Set([ACTION_PIPELINE_STAGE_IDS.DRAW, ACTION_PIPELINE_STAGE_IDS.ATTACK_ROLL, ACTION_PIPELINE_STAGE_IDS.ATTACK_OUTCOME,
  ACTION_PIPELINE_STAGE_IDS.SAVE_ROLL, ACTION_PIPELINE_STAGE_IDS.SAVE_OUTCOME, ACTION_PIPELINE_STAGE_IDS.DAMAGE_ROLL,
  ACTION_PIPELINE_STAGE_IDS.HEALING_ROLL,
  ACTION_PIPELINE_STAGE_IDS.DAMAGE, ACTION_PIPELINE_STAGE_IDS.HEALING, ACTION_PIPELINE_STAGE_IDS.EFFECTS]);

const UNTARGETED_ROLL_IDS = new Set([ACTION_PIPELINE_STAGE_IDS.ATTACK_ROLL, ACTION_PIPELINE_STAGE_IDS.DAMAGE_ROLL,
  ACTION_PIPELINE_STAGE_IDS.HEALING_ROLL]);

/**
 * An Action whose targets were optional and resolved to nobody (an area that caught no one) still happens:
 * its payment and lasting effects stand, but nothing is rolled against, saved, damaged or affected.
 */
function skippedWithoutTargets(stage) {
  // `from: "area"` healing may go to a creature its user left out of the area's targets (healingEarned: Land's Aid, Q77).
  const heals = [ACTION_PIPELINE_STAGE_IDS.HEALING_ROLL, ACTION_PIPELINE_STAGE_IDS.HEALING].includes(stage.id);
  return {...stage, run(state, ...rest) {
    const resolution = state.results?.targetResolution;
    const covered = heals && (coveredCandidates(resolution).length > 0)
      && normalizeArray((state.configuration?.effectiveDefinition ?? state.actionDefinition)?.healing).some(entry => entry?.appliesTo?.from === "area");
    // Its user's own rows (Retributive Strike's staff destroyed, Sunbeam's marker, with nobody in the area) still happen: the
    // effects stage then runs them alone (ownUserRows).
    const nobody = targetedNobody(state);
    // Used with no confirmed target (`context.untargeted`), its dice are still rolled, for its table to apply.
    if ( nobody && state.input?.context?.untargeted && UNTARGETED_ROLL_IDS.has(stage.id) ) return stage.run(state, ...rest);
    const owns = nobody && (stage.id === ACTION_PIPELINE_STAGE_IDS.EFFECTS) && (ownUserRows(preparedResolverInput(state).effects, state) !== null);
    return (nobody && !covered && !owns) ? continueResolutionStage({state, data: {skipped: "no-targets"}}) : stage.run(state, ...rest);
  }};
}

/** Whether its targets resolved to nobody (an area that caught no one, every target set aside). */
function targetedNobody(state) {
  const resolution = state.results?.targetResolution;
  return !!resolution && !normalizeArray(resolution.targetContexts ?? resolution.targets)
    .some(context => (context?.selected !== false) && !context?.excluded);
}

/**
 * Only its item rows and the concentration effects it leaves on its own user (`appliesTo: "source"`: the spell runs whoever
 * it caught) or switches on (`toggle`: a Nightmare's stride, going alone), no other condition, or null when it has none. A row its draw keeps is left out: with nobody targeted nothing
 * was drawn (the draw stage is skipped too).
 */
function ownUserRows(effects, state) {
  const definition = state.configuration?.effectiveDefinition ?? state.actionDefinition;
  const choice = definition?.draw ? normalizeArray(definition.configuration).find(entry => entry?.id === definition.draw.choiceId) : null;
  const drawn = new Set(normalizeArray(choice?.effects).filter(isKeepEffect).flatMap(effect => normalizeArray(effect.effectIds)));
  const own = entries => normalizeArray(entries).filter(entry => (entry?.appliesTo === "source") && !drawn.has(entry.id));
  const items = own(effects?.items);
  const conditions = own(effects?.conditions).filter(entry => entry.concentration || entry.toggle);
  return (items.length || conditions.length) ? {...effects, conditions, condition: null, items} : null;
}

/**
 * The eligible creatures its targeting found (an area's: those it covered), chosen or left out by its user's refinement,
 * never one set aside (`excluded`: Unaffected).
 */
function coveredCandidates(resolution) {
  const setAside = new Set(normalizeArray(resolution?.targetContexts).filter(context => context?.excluded).map(context => context.target?.id));
  return normalizeArray(resolution?.refinement?.physicalCandidates)
    .filter(candidate => (candidate?.eligibility?.ok !== false) && !setAside.has(candidate?.id));
}

/* -------------------------------------------- */

export function planStagedActionResolution(options={}) {
  const state = options.state
    ? createResolutionState(options.state)
    : createActionResolutionState(options);
  const services = {
    ...(options.services ?? {}),
    targetActors: options.targetActors ?? options.services?.targetActors ?? null
  };
  return runResolutionPipeline({
    state,
    stages: createActionResolutionPipeline({reactions: hasReactionPipelineWork(state, services)}),
    services
  });
}

/* -------------------------------------------- */

export function resumeStagedActionResolution({
  state,
  response,
  services={}
}={}) {
  const current = createResolutionState(state);
  return resumeResolutionPipeline({
    state: current,
    response,
    stages: createActionResolutionPipeline({reactions: hasReactionPipelineWork(current, services)}),
    services
  });
}

/* -------------------------------------------- */

export async function executeStagedActionResolution(options={}) {
  const settled = [RESOLUTION_STATE_STATUS.COMPLETED, RESOLUTION_STATE_STATUS.PAUSED, RESOLUTION_STATE_STATUS.READY_TO_COMMIT]
    .includes(options.state?.status);
  const planned = settled
    ? actionPipelineResult(createResolutionState(options.state), ACTION_PIPELINE_CODES.OK)
    : planStagedActionResolution(options);
  if ( planned.waiting || !planned.ok || planned.state.status !== RESOLUTION_STATE_STATUS.READY_TO_COMMIT ) {
    return planned;
  }

  const committing = markActionPipelineStage(planned.state, {
    stageId: ACTION_PIPELINE_STAGE_IDS.COMMIT,
    status: RESOLUTION_STAGE_STATUS.RUNNING,
    lifecycleStatus: RESOLUTION_STATE_STATUS.COMMITTING,
    code: ACTION_PIPELINE_CODES.OK,
    reason: "Committing planned action mutations through ActionResolver transaction boundary."
  });
  const input = committing.input ?? {};
  const actionResult = await commitPlannedActionResult({
    result: committing.results?.actionResult,
    actor: options.actor,
    targetActors: options.targetActors,
    authority: options.authority,
    persistencePort: options.persistencePort ?? input.persistencePort ?? null,
    snapshotActor: options.services?.snapshotActor ?? null,
    onOperations: options.onOperations ?? null
  });

  const committed = markActionPipelineStage(updateResolutionState(committing, {
    status: actionResult.ok ? RESOLUTION_STATE_STATUS.COMPLETED : RESOLUTION_STATE_STATUS.FAILED,
    actionContext: actionResult.context,
    mutationPlans: actionResult.mutationPlans,
    events: actionResult.events,
    results: {
      ...committing.results,
      actionResult,
      ...((actionResult.ok && committing.results?.zeroHp) ? {zeroHp: committedZeroHp(committing.results.zeroHp, actionResult.mutationPlans)} : {}),
      ...((actionResult.ok && committing.results?.effectResolution) ? {effectResolution: committedEffects(committing.results.effectResolution, actionResult.mutationPlans)} : {})
    },
    errors: actionResult.ok ? committing.errors : [...committing.errors, ...actionResult.errors]
  }), {
    stageId: ACTION_PIPELINE_STAGE_IDS.COMMIT,
    status: actionResult.ok ? RESOLUTION_STAGE_STATUS.COMPLETED : RESOLUTION_STAGE_STATUS.FAILED,
    lifecycleStatus: actionResult.ok ? RESOLUTION_STATE_STATUS.COMPLETED : RESOLUTION_STATE_STATUS.FAILED,
    code: actionResult.code,
    reason: actionResult.ok ? null : actionResult.errors[0]?.reason ?? actionResult.code,
    data: {
      actionResultStatus: actionResult.status,
      transaction: actionResult.steps?.at(-1)?.data?.transaction ?? null
    }
  });

  if ( !actionResult.ok ) return actionPipelineResult(committed, actionResult.code);

  const finalized = markActionPipelineStage(committed, {
    stageId: ACTION_PIPELINE_STAGE_IDS.FINALIZATION,
    status: RESOLUTION_STAGE_STATUS.COMPLETED,
    lifecycleStatus: RESOLUTION_STATE_STATUS.COMPLETED,
    code: ACTION_PIPELINE_CODES.OK,
    reason: "Action resolution completed."
  });
  return actionPipelineResult(finalized, ACTION_PIPELINE_CODES.OK);
}

/* -------------------------------------------- */

export function completeStagedReactionChildResolution({
  parentState,
  childState=null,
  childResult=null,
  services={},
  targetActors=null,
  directive=null,
  failurePolicy="continue",
  metadata={},
  reevaluate=null
}={}) {
  const parent = createResolutionState(parentState);
  const reactionServices = {
    ...services,
    targetActors: targetActors ?? services.targetActors ?? null
  };
  const reactionOptions = reactionOptionsForState(parent, reactionServices);
  const result = completeReactionChildResolution({
    parentState: parent,
    childState,
    childResult,
    directive,
    failurePolicy,
    metadata,
    reevaluate: reevaluate
      ?? reactionOptions.reevaluate
      ?? ((context) => reevaluateParentAfterReaction({...context, services: reactionServices}))
  });
  let state = result.state ? createResolutionState(result.state) : parent;
  const spent = (childState?.status === RESOLUTION_STATE_STATUS.COMPLETED) ? usedUp(childState) : [];
  if ( spent.length ) state = updateResolutionState(state, {metadata: {...state.metadata, spent: uniqueStrings([...(state.metadata?.spent ?? []), ...spent])}});
  // Another creature may still react, and its reactor may take another of its options (Improved Cunning Strike's second).
  if ( result.ok && result.window ) state = siblingReoffer(state, result.window, reactionServices) ?? state;
  return {
    ...result,
    state,
    status: state.status,
    waiting: state.status === RESOLUTION_STATE_STATUS.PAUSED || state.pendingRequests.length > 0,
    completed: state.status === RESOLUTION_STATE_STATUS.COMPLETED
  };
}

/** Each reaction window's pipeline stage, and the event it answers, by its timing. */
const REACTION_STAGE_BY_TIMING = Object.freeze({
  [REACTION_WINDOW_TIMINGS.AFTER_ACTION_DECLARED]: [ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ACTION_DECLARED, actionDeclaredReactionEvent],
  [REACTION_WINDOW_TIMINGS.AFTER_OUTCOME]: [ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ATTACK_OUTCOME, attackOutcomeReactionEvent],
  [REACTION_WINDOW_TIMINGS.AFTER_CHECK_OUTCOME]: [ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_CHECK_OUTCOME, checkOutcomeReactionEvent],
  [REACTION_WINDOW_TIMINGS.BEFORE_DAMAGE]: [ACTION_PIPELINE_STAGE_IDS.REACTION_BEFORE_DAMAGE, damageComingReactionEvent],
  [REACTION_WINDOW_TIMINGS.AFTER_DAMAGE]: [ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_DAMAGE, damageTakenReactionEvent],
  [REACTION_WINDOW_TIMINGS.AFTER_DAMAGE_REDUCED]: [ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_DAMAGE_REDUCED, damageReducedReactionEvent],
  [REACTION_WINDOW_TIMINGS.BEFORE_PUSH]: [ACTION_PIPELINE_STAGE_IDS.REACTION_BEFORE_PUSH, pushComingReactionEvent]
});

/**
 * Once a reaction resolves, its window offers again, in the window's order, every option of a creature that has not
 * reacted in it yet (a second creature's Counterspell or Cutting Words on the same trigger), the options of a reactor that
 * share its once-key while that key's `uses` in this window allow (`payload.once.uses`: Improved Cunning Strike's two
 * effects, Improved Brutal Strike's two blows at level 17), and every response not yet used that is answered at once at
 * no cost (automaticReaction: an attack's own save, an effect's retaliation), while what the window answers still holds
 * (a Shield that turned the hit into a miss ends it). Its stage runs again for the answer, asking no one for an automatic
 * one. Null when nothing is offered again.
 */
function siblingReoffer(state, window, services) {
  const candidates = window.candidates ?? [];
  const used = new Map();
  const reacted = new Set();
  for ( const candidate of candidates.filter(entry => window.resolvedCandidateIds.includes(entry.id)) ) {
    const key = candidate.payload?.once?.key;
    if ( key ) used.set(key, (used.get(key) ?? 0) + 1);
    reacted.add(candidate.reactor?.actorId);
  }
  const siblings = candidates.filter(candidate => !window.handledCandidateIds.includes(candidate.id) && (automaticReaction(candidate)
    || !reacted.has(candidate.reactor?.actorId)
    || (used.has(candidate.payload?.once?.key) && (used.get(candidate.payload.once.key) < (Number(candidate.payload.once.uses) || 1)))));
  const [stageId, select] = REACTION_STAGE_BY_TIMING[window.timing] ?? [];
  if ( !siblings.length || !stageId ) return null;
  const event = select(state, services);
  if ( !event || (event.id !== window.event?.id) ) return null;
  const discovery = actionReactionDiscoveryOptions({state, services, event, timing: window.timing});
  if ( !discovery ) return null;
  const planned = planReactionWindow({parentState: state, windowId: window.id, event, timing: window.timing, stageId,
    ...discovery, handledCandidateIds: candidates.filter(candidate => !siblings.includes(candidate)).map(candidate => candidate.id)});
  if ( !planned.waiting ) return null;
  const rerun = updateResolutionState(planned.state, {currentStageId: stageId,
    completedStageIds: planned.state.completedStageIds.filter(id => id !== stageId)});
  return automaticReaction(planned.offeredCandidates[0])
    ? updateResolutionState(rerun, {status: RESOLUTION_STATE_STATUS.RUNNING, pendingRequests: []}) : rerun;
}

/* -------------------------------------------- */

/**
 * `check.succeeded`: the Action's own ability check succeeded (an escape from a grapple), or the opponent's held in a
 * contest, before that counts. A reaction may lower it (Cutting Words), and it is judged again. Its source is the creature
 * that rolled it. `check.failed`: its own check failed, against its DC, with `margin` the points it missed by (below 0).
 */
function checkOutcomeReactionEvent(state) {
  const input = preparedResolverInput(state);
  const result = state.results?.checkResolution;
  const opponent = contestHeld(input.check, result) ? input.check.opponent : null;
  if ( !input.check || !result?.ok ) return null;
  const failed = !result.success && !opponent;
  // Everyone it was aimed at is untouched by it: nobody contested it, so nothing was tried or failed.
  if ( failed && input.check.contest && !input.check.contest.by && targetedNobody(state) ) return null;
  const own = state.actionContext?.source ?? input.source ?? state.source ?? null;
  const check = opponent ?? input.check;
  return createAutomationEvent({
    id: `event:${state.id}:check-${failed ? "failed" : "succeeded"}`,
    type: failed ? AUTOMATION_EVENT_TYPES.CHECK_FAILED : AUTOMATION_EVENT_TYPES.CHECK_SUCCEEDED,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: opponent ? opponent.roller : own,
    targets: opponent ? [own].filter(Boolean) : (input.targets ?? []),
    tags: uniqueStrings([...(state.actionContext?.action?.tags ?? []), check.ability, check.skill].filter(Boolean)),
    data: {action: state.actionContext?.action ?? actionRef(input.action, state.actionDefinition),
      total: Number(check.roll?.total) || 0, dc: opponent ? {value: result.total} : (input.check.dc ?? null),
      ...(failed ? {margin: result.margin ?? null} : {}),
      // What a lower roll could change (reactionMatters): nothing once it is `settled` without its roll; a tie of a contest;
      // a success's total that is kept (Hide's `foundDC`).
      ...((!failed && (input.check.outcome || result.succeededInstead)) ? {settled: true} : {}), ...(input.check.contest ? {contest: true} : {}),
      ...((!failed && !opponent && keepsCheckTotal(state)) ? {keepsTotal: true} : {}), timing: REACTION_WINDOW_TIMINGS.AFTER_CHECK_OUTCOME}
  });
}

/** Whether a successful check's total is kept as a number of its own (Hide's: the DC to find it), so more or less of it counts. */
function keepsCheckTotal(state) {
  return normalizeArray((state.configuration?.effectiveDefinition ?? state.actionDefinition)?.effects)
    .some(effect => effect?.metadata?.foundDC === "check");
}

/** Whether a contest's rolled opponent held out (a tie too, unless it is nobody's), so things stay as they were. */
function contestHeld(check, result) {
  return Boolean(check?.opponent && result && !result.success && !result.contest?.tied && !check.outcome);
}

/**
 * `damage.applied` in its `before` phase, once the Action's damage is rolled and before it is planned: its targets are
 * the creatures it will damage (any Action: an attack, a save, an area, a fall), its source the creature dealing it.
 * A reaction to it may still change that damage (Stone's Endurance's reduction). Null when nobody takes any.
 */
function damageComingReactionEvent(state, services={}) {
  const input = preparedResolverInput(state);
  if ( !input.damage ) return null;
  // Damage already moved to another creature (Superior Hunter's Prey's `retarget`) is coming to that creature.
  const damageResolution = redirectedDamage(resolveActionDamage({
    damage: input.damage,
    targetResolution: state.results?.targetResolution ?? null,
    attackResolution: state.results?.attackResolution ?? null,
    saveResolution: state.results?.saveResolution ?? null,
    actionContext: {action: state.actionContext?.action ?? actionRef(input.action, state.actionDefinition),
      source: state.actionContext?.source ?? input.source ?? state.source ?? null, targets: input.targets ?? []},
    stateOf: targetStateOf(services)
  }), input.durability?.redirectsByTarget, state.results?.attackResolution ?? null,
  {...(input.policies?.attack ?? {}), ...(input.attack?.policy ?? {})});
  const dealt = (damageResolution?.results ?? []).filter(result => result.ok && ((Number(result.total) || 0) > 0));
  const damaged = hitOnlyWhenHit(state, eachCreatureOnce(dealt.map(result => result.target)));
  if ( !damaged.length ) return null;
  // What a reaction may ask of it: an attack roll's hit (`hit`: Deflect Attacks, Interception), and its damage types
  // (`damage:<type>`: Deflect Attacks' bludgeoning, piercing or slashing).
  const damageTypes = dealtTypes(dealt);
  // As rolled: no Resistance or reduction has changed it yet.
  const related = withDamage(targetRelations(input, damaged), damaged, target => dealt
    .filter(result => sameTargetRefs(targetLookupRefs(result.target), targetLookupRefs(target))));
  // What it will leave each creature with (`healthComing`, `wouldDrop`) and how its save went (`saveSuccess`), its own in its relation.
  const comingFacts = comingOutcomes(state, input, services, damageResolution);
  for ( const target of damaged ) {
    const entry = related.relations?.[target?.tokenId ?? target?.id];
    if ( entry ) Object.assign(entry, comingFacts(target));
  }
  return createAutomationEvent({
    id: `event:${state.id}:damage-coming`,
    type: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED,
    phase: AUTOMATION_EVENT_PHASES.BEFORE,
    source: state.actionContext?.source ?? input.source ?? state.source ?? null,
    targets: damaged,
    // A Critical Hit is one too (Slasher's Enhanced Critical); its attack's kind (Arrow-Catching Shield: a ranged one).
    tags: uniqueStrings([...(state.actionContext?.action?.tags ?? []), ...attackEventTags(state, input),
      ...damageTypes.map(type => `damage:${type}`)]),
    data: {
      action: state.actionContext?.action ?? actionRef(input.action, state.actionDefinition),
      ...related,
      ...comingFacts(damaged[0]),
      damageTypes,
      timing: REACTION_WINDOW_TIMINGS.BEFORE_DAMAGE
    }
  });
}

/**
 * What the coming damage would do to a creature, planned now and written nowhere: `healthComing` `{from, to, max}` after its
 * Resistances and what reactions already changed, `wouldDrop` (it would fall to 0 Hit Points, and nothing sure to keep it
 * up does: a save against dropping is not known yet), `takes` (that damage by type, what a ward takes for it counted, without what nothing lowers: a drop to 0), and `saveSuccess` when it saved
 * against the Action.
 */
function comingOutcomes(state, input, services, damageResolution) {
  const durability = zeroHpRulesNow(preparePlanningDurabilityOptions(input.durability, services.targetActors, services.snapshotActor,
    services.damageProfileOf), state.actionDefinition, services.zeroHpOf);
  const planned = durability ? resolveDamageDurability({damage: input.damage, durability, damageResolution,
    actionContext: {action: null, source: state.source ?? null}}) : null;
  const sure = Object.fromEntries(Object.entries(durability?.zeroHpByTarget ?? {}).filter(([, rule]) => rule?.mode !== "save"));
  const plans = planned ? zeroHpOutcomes(state, {...input, durability: {...durability, zeroHpByTarget: sure, onReduce: null}}, planned)
    .durabilityResolution.mutationPlans : [];
  // A target's check in the save's place (`save.check`) is no save.
  const {successes=[], failures=[]} = (input.save?.check ? null : state.results?.saveResolution) ?? {};
  const among = (entries, target) => entries.some(entry => sameTargetRefs(targetLookupRefs(entry.target), targetLookupRefs(target)));
  return target => {
    const health = damagedHealth({mutationPlans: plans}, target);
    const refs = targetLookupRefs(target);
    const takes = {};
    for ( const {plan} of plans.filter(entry => (entry?.type === "durabilityDamage") && sameTargetRefs(targetLookupRefs(entry.target), refs)) ) {
      // With what a ward or pool of its takes for it, which less damage would spare.
      for ( const {damageType, amount, metadata, unreducible} of plan?.metadata?.damageResult?.components ?? [] ) if ( !unreducible ) takes[damageType] = (takes[damageType] ?? 0)
        + (Number(amount) || 0) + normalizeArray(metadata?.damageAdjustments).reduce((sum, entry) => sum + (Number(entry.absorbedAmount) || 0), 0);
    }
    return {...(health ? {healthComing: health, wouldDrop: (health.from > 0) && !(health.to > 0), takes} : {}),
      ...(among(successes, target) ? {saveSuccess: true} : among(failures, target) ? {saveSuccess: false} : {})};
  };
}

/**
 * The damage events' targets without a creature the attack only missed while it hit another (a ray's half on a miss,
 * missOutcomePolicy): their `hit` tag is the Action's (attackEventTags), so a missed creature would be offered a
 * reaction to being hit (Deflect Energy). A total miss carries no `hit`, so its missed creatures stay.
 * shortcut: the missed creature then gets no reaction to its half (Stone's Endurance) either; upgrade with per-target tags.
 */
function hitOnlyWhenHit(state, targets) {
  const {hits=[], misses=[]} = state.results?.attackResolution ?? {};
  if ( !hits.length || !misses.length ) return targets;
  const among = (entries, target) => entries.some(entry => sameTargetRefs(targetLookupRefs(entry.target), targetLookupRefs(target)));
  return targets.filter(target => among(hits, target) || !among(misses, target));
}

/**
 * An attack's kind ("melee", "ranged") and statistic ("weapon", "spell") as tags, on every event its Action's attack
 * makes (its hit or miss and its damage, before and after), so they cannot drift: a Parry answers a melee hit, Divine
 * Strike a weapon's, Arrow-Catching Shield a ranged attack's damage. A converted weapon's Action tags carry neither.
 */
function attackKindTags(state, input) {
  const attack = state.actionDefinition?.attack;
  return [attack?.type ?? input.attack?.type, attack?.statistic ?? input.attack?.statistic].filter(tag => typeof tag === "string" && tag);
}

/**
 * What an Action's attack shows on every event it makes (attack.hit/miss, damage.applied before and after), so a rider
 * keyed on one fact reads it the same on each: its kind (attackKindTags); `hit` and `critical` (any hit a Critical Hit:
 * Slasher's Enhanced Critical); each extra damage rule riding it (`extra:<rule id>`: Cunning Strike's Sneak Attack, a
 * slaying weapon's natural-20 rule), one gated on the d20 (`natural`) only when a hit showed it; a rider's tags
 * (`brutal-strike`); its weapon and that one's other forms (`weapon:<id>`, `input.attack.weaponId` and `weaponFormIds`: a
 * binding's own hit rider answers
 * `weapon:{{host}}`, Nine Lives Stealer's Life Stealing), the piece of ammunition it fires (`weapon:<id>` too,
 * `input.attack.ammunitionId`: a magic piece's rider) and each working binding on them (`enchanted:<key>`,
 * `input.attack.enchantments`), and each Item it is made with, a weapon or not (`item:<id>`, `input.attack.itemIds`: a
 * Bite's own "on a hit"), all from actionCombatStatistics. An Action with no attack roll gives only its extras'
 * and riders' tags.
 */
export function attackEventTags(state, input) {
  const hits = state.results?.attackResolution?.hits ?? [];
  return [...attackKindTags(state, input), hits.length ? "hit" : null,
    ...[input.attack?.weaponId, ...normalizeArray(input.attack?.weaponFormIds)].map(id => (id ? `weapon:${id}` : null)),
    input.attack?.ammunitionId ? `weapon:${input.attack.ammunitionId}` : null,
    ...normalizeArray(input.attack?.itemIds).map(id => `item:${id}`),
    ...normalizeArray(input.attack?.enchantments).map(key => `enchanted:${key}`),
    input.attack?.metal ? "metal" : null, hits.some(hit => hit.outcome === "criticalHit") ? "critical" : null,
    ...normalizeArray(input.damage?.extraComponents).map(component => ((component.metadata?.ruleId && rodeHit(component, input.damage.extraComponents, hits))
      ? `extra:${component.metadata.ruleId}` : null)),
    ...normalizeArray(input.riderTags)].filter(Boolean);
}

/**
 * The damage types damage results dealt, in component order, each once (`data.damageTypes` on every damage event:
 * what `damageTypeFrom: "event"` takes). Apart from the event's `damage:<type>` tags, which follow the Action's own (a
 * spell's static `damage:acid` beside a Chromatic Orb cast as fire).
 */
function dealtTypes(results) {
  return uniqueStrings(results.flatMap(result => Object.entries(result?.byDamageType ?? {})
    .filter(([, amount]) => Number(amount) > 0).map(([type]) => type)));
}

/**
 * A damage event's relations with what each creature takes of it (damageFacts of its damage results, `resultsOf`):
 * `relations.<Token id>.damage`, `damageByType` and `dice`, and all of it together at the top (`event.data.damage`).
 */
function withDamage(related, targets, resultsOf) {
  for ( const target of targets ) {
    const entry = related.relations?.[target?.tokenId ?? target?.id];
    if ( entry ) Object.assign(entry, damageFacts(resultsOf(target)));
  }
  return {...related, ...damageFacts(eachCreatureOnce(targets).flatMap(resultsOf))};
}

/** Each creature once, however many of the Action's hits are on it (Magic Missile's darts, Scorching Ray's rays). */
function eachCreatureOnce(targets) {
  return [...new Map(targets.filter(Boolean).map(target => [target.tokenId ?? target.actorId ?? target.id, target])).values()];
}

/**
 * `push.applied` in its `before` phase: its targets are the creatures the Action's push (or a reaction's, `riderPush`)
 * will move, as the forced-movement adapter picks them (not its source, none above its `maxSize`). A reaction may
 * shorten it (Dwarven Plate's `rider.reducePush`). Null when it pushes nobody. A creature the same Action drops to 0 Hit
 * Points pays as Incapacitated (actionReactionDiscoveryOptions).
 */
function pushComingReactionEvent(state) {
  const input = preparedResolverInput(state);
  const spec = state.actionDefinition?.push ?? input.riderPush;
  const distance = pushDistance(spec, {actorSystem: input.actorSystem ?? null, castLevel: castLevelOf(state)});
  // A throw flies over the ground (Q42): nothing along it shortens it. A push of its own user (`self`) moves no target.
  if ( !spec || spec.thrown || spec.self ) return null;
  const feetOf = target => pushFeet(spec, distance, state, target.tokenId);
  const source = state.actionContext?.source ?? input.source ?? state.source ?? null;
  const candidates = pushedTargets(state, state.actionDefinition ?? {})
    .filter(target => target && !(source?.tokenId && (target.tokenId === source.tokenId))
      && (feetOf(target) > 0));
  const sizes = targetRelations(input, candidates).relations ?? {};
  const pushed = eachCreatureOnce(candidates.filter(target => pushable(sizes[target.tokenId ?? target.id]?.size, spec.maxSize)));
  if ( !pushed.length ) return null;
  return createAutomationEvent({
    id: `event:${state.id}:push-coming`,
    type: AUTOMATION_EVENT_TYPES.PUSH_APPLIED,
    phase: AUTOMATION_EVENT_PHASES.BEFORE,
    source,
    targets: pushed,
    tags: uniqueStrings([...(state.actionContext?.action?.tags ?? []), spec.toward ? "pull" : "push"]),
    data: {
      action: state.actionContext?.action ?? actionRef(input.action, state.actionDefinition),
      distance: distance || Math.max(...pushed.map(feetOf)),
      ...targetRelations(input, pushed),
      timing: REACTION_WINDOW_TIMINGS.BEFORE_PUSH
    }
  });
}

/**
 * `damage.applied`, once the Action's damage is planned: its targets are the creatures that take some (Temporary Hit
 * Points it takes count), its source the creature dealing it. Null when nobody takes any.
 */
/** The damage one damage plan deals its creature: its Hit Points and the Temporary Hit Points it loses (Q23). */
export const planTaken = plan => (Number(plan?.amount) || 0) + Math.max((Number(plan?.temporary?.from) || 0) - (Number(plan?.temporary?.to) || 0), 0);
const damagePlans = state => (state?.mutationPlans ?? []).filter(entry => (entry?.type === "durabilityDamage") && (entry.plan?.ok !== false));

/** The creatures the Action's planned damage reaches: each takes some (Temporary Hit Points it loses count). */
export function damagedTargetsOf(state) {
  return damagePlans(state).filter(entry => planTaken(entry.plan) > 0).map(entry => entry.target).filter(Boolean);
}

/**
 * The creatures the Action's own planned healing reaches (a divided total's: each given a share), as an effect's
 * `whenHealed` reads: the healing stage's plans, not a feature's reward planned beside them (Blessed Healer, Life Bond,
 * Dark One's Blessing), which is that feature's healing, not this Action's.
 */
function healedTargetsOf(state) {
  return (state.results?.healingDurabilityResolution?.mutationPlans ?? []).filter(entry => entry?.plan?.ok !== false)
    .map(entry => entry.target).filter(Boolean);
}

/** The damage an Action dealt in all, as damagedTargetsOf counts it (a lasting area's `budget`). */
export function damageTaken(state) {
  return damagePlans(state).reduce((sum, entry) => sum + planTaken(entry.plan), 0);
}

/** The damage results an Action dealt, after defenses, one for each creature's share (what damageFacts reads). */
export function dealtDamageResults(state) {
  return damagePlans(state).map(entry => entry.plan?.metadata?.damageResult).filter(Boolean);
}

function damageTakenReactionEvent(state) {
  const damaged = hitOnlyWhenHit(state, eachCreatureOnce(damagedTargetsOf(state)));
  if ( !damaged.length ) return null;
  const input = preparedResolverInput(state);
  // Each creature's Hit Points join its relation (`relations.{self}.health`), the first's also at the top, as targetSize.
  const related = withDamage(targetRelations(input, damaged), damaged, target => damagePlans(state)
    .filter(entry => sameEffectTarget(entry.target, target)).map(entry => entry.plan?.metadata?.damageResult));
  for ( const target of damaged ) {
    const entry = related.relations?.[target?.tokenId ?? target?.id];
    const health = damagedHealth(state, target);
    if ( entry && health ) entry.health = health;
  }
  const health = damagedHealth(state, damaged[0]);
  return createAutomationEvent({
    id: `event:${state.id}:damage-taken`,
    type: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: state.actionContext?.source ?? input.source ?? state.source ?? null,
    targets: damaged,
    tags: uniqueStrings([...(state.actionContext?.action?.tags ?? []), ...attackEventTags(state, input)]),
    data: {
      action: state.actionContext?.action ?? actionRef(input.action, state.actionDefinition),
      ...related,
      ...(health ? {health} : {}),
      // Only in data: its tags never carried `damage:<type>`, and Triggers already match them.
      damageTypes: dealtTypes(damagePlans(state).filter(entry => planTaken(entry.plan) > 0)
        .map(entry => entry.plan.metadata?.originalDamageResult)),
      timing: REACTION_WINDOW_TIMINGS.AFTER_DAMAGE
    }
  });
}

/**
 * `{from, to, max}`: the Hit Points of `target` across this damage, its first plan's `from` and its last plan's `to`,
 * since a second result on it builds on the first (a slaying rider's "N Hit Points or fewer after taking this damage":
 * `event.data.health.to`). Null when it has no plan.
 */
function damagedHealth(state, target) {
  const refs = targetLookupRefs(target);
  const plans = damagePlans(state).filter(entry => sameTargetRefs(targetLookupRefs(entry.target), refs)).map(entry => entry.plan);
  return plans.length ? {from: plans[0].from, to: plans.at(-1).to, max: plans.at(-1).max} : null;
}

/**
 * `damage.reduced`, once the Action's damage is planned: its targets are the creatures a reaction's reduction took damage
 * off (riderDurability's entries, which carry their reactor `by` and its Action `actionId`), its source the creature
 * dealing it. `data.reducers.<reactor Token id>` is `{target, to, amount, actionId}`: whom it reduced, how much it took off
 * (never more than there was to take: "dealing the damage reduced to the attacker") and the damage that creature still takes (planTaken: Temporary Hit Points it loses count, so they never make it 0), read by the reactor's own
 * Trigger as `reducers.{self}` (Deflect Attacks' Redirect when `to` is 0, a homebrew ward on any reduction). Tags as the
 * damage events' (attackEventTags) and the reduced damage's types (`damage:<type>`; `data.damageTypes` in component
 * order: what `damageTypeFrom: "event"` takes). A zeroed creature is not one of damage.applied's targets. Null when no
 * reaction reduced anything.
 */
function damageReducedReactionEvent(state) {
  // Read before the input is rebuilt (preparedResolverInput keeps durability as it is): almost no Action has one.
  const byId = new Map(Object.values(state.input?.durability?.reductionsByTarget ?? {}).flat()
    .filter(reduction => reduction?.by).map(reduction => [reduction.id, reduction]));
  if ( !byId.size ) return null;
  const input = preparedResolverInput(state);
  const reducers = {};
  const reduced = [];
  const results = [];
  for ( const entry of damagePlans(state) ) {
    const applied = normalizeArray(entry.plan?.metadata?.damageAdjustments)
      .filter(application => byId.has(application?.id) && (Number(application.appliedAmount) > 0));
    if ( !applied.length ) continue;
    reduced.push(entry.target);
    for ( const application of applied ) {
      const {by, actionId} = byId.get(application.id);
      // What it took off in all: each of the Action's hits (`every`), or each creature it protected, counts.
      const amount = (reducers[by]?.amount ?? 0) + Number(application.appliedAmount);
      reducers[by] = {target: entry.target?.tokenId ?? null, to: planTaken(entry.plan), amount, actionId: actionId ?? null};
    }
    results.push(entry.plan.metadata.originalDamageResult);
  }
  const targets = eachCreatureOnce(reduced);
  if ( !targets.length ) return null;
  const damageTypes = dealtTypes(results);
  return createAutomationEvent({
    id: `event:${state.id}:damage-reduced`,
    type: AUTOMATION_EVENT_TYPES.DAMAGE_REDUCED,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: state.actionContext?.source ?? input.source ?? state.source ?? null,
    targets,
    tags: uniqueStrings([...(state.actionContext?.action?.tags ?? []), ...attackEventTags(state, input),
      ...damageTypes.map(type => `damage:${type}`)]),
    data: {
      action: state.actionContext?.action ?? actionRef(input.action, state.actionDefinition),
      ...targetRelations(input, targets),
      reducers,
      damageTypes,
      timing: REACTION_WINDOW_TIMINGS.AFTER_DAMAGE_REDUCED
    }
  });
}

function createActionPipelineReactionStage(timing) {
  const [id, eventSelector] = REACTION_STAGE_BY_TIMING[timing];
  return createReactionWindowStage({
    id,
    timing,
    eventSelector,
    discovery: ({state, services, event}) => actionReactionDiscoveryOptions({state, services, event, timing}),
    createChildState: args => withUnpaidCosts(createActionReactionChildState(args), unpaidCosts(args.parentState))
  });
}

/* -------------------------------------------- */

function createConfigurationStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.CONFIGURATION,
    run(state, services={}) {
      const input = state.input ?? {};
      const invalidDefinition = invalidActionDefinitionValidation(state);
      if ( invalidDefinition ) {
        return failActionPlanningStage({
          state,
          input,
          stage: ACTION_RESOLUTION_STAGES.VALIDATION,
          code: ACTION_PIPELINE_CODES.ACTION_DEFINITION_INVALID,
          reason: invalidDefinition.code,
          errors: invalidDefinition.errors ?? [],
          data: {validation: invalidDefinition}
        });
      }

      const definition = state.configuration?.effectiveDefinition ?? state.actionDefinition;
      if ( !definition ) return continueResolutionStage({state});
      if ( !definition.configuration?.length ) return continueResolutionStage({state});

      const accepted = getResolutionResponse(state, {
        requestId: requestIdFor(state, "configuration"),
        type: RESOLUTION_REQUEST_TYPES.ACTION_CONFIGURATION
      });
      // A configuration from the intent or the chooser's answer is untrusted: only its choices are read and the
      // authority derives the effective definition. Only the authority's own resumed state skips that.
      const suppliedConfiguration = state.configuration?.effectiveDefinition ? state.configuration : null;

      if ( suppliedConfiguration ) {
        const validation = validateResolvedActionConfiguration({
          configuration: suppliedConfiguration,
          actorSystem: input.actorSystem,
          policies: input.policies ?? {}
        });
        if ( !validation.ok ) return failResolutionStage({
          state,
          code: ACTION_CONFIGURATION_CODES.STALE_CONFIGURATION_STATE,
          reason: validation.code,
          errors: validation.errors,
          data: {validation}
        });
        const configuration = configurationWithValidatedPayment(suppliedConfiguration, validation);
        return continueResolutionStage({
          state: updateResolutionState(state, {
            actionDefinition: configuration.effectiveDefinition,
            configuration,
            input: {
              ...input,
              configuration,
              selectedPaymentOptionId: input.selectedPaymentOptionId ?? configuration.selectedPaymentOptionId
            }
          }),
          data: {
            configurationId: configuration.id,
            validation
          }
        });
      }

      // The event an automatic Trigger answers (`event.data.castLevel`), which a choice's bound may read (`maxValue`).
      const context = state.sourceEvent ? {...(input.context ?? {}), event: state.sourceEvent} : (input.context ?? {});
      const given = input.configuration ?? accepted?.response?.value;
      const configured = given?.configuration || given || {};
      const choices = configured.choices ?? configured.responses ?? (configured.effectiveDefinition ? {} : configured);
      // A cost worked out from its event or its creature's pools (costsAtEvent) at that amount, so the payment planned here is
      // the one the payment stage makes.
      const request = {
        definition: {...definition, costs: costsAtEvent(definition.costs, state.sourceEvent, input.actorSystem) ?? definition.costs},
        actorSystem: input.actorSystem,
        choices,
        context,
        policies: input.policies ?? {}
      };
      const discovery = discoverActionConfigurationChoices(request);
      if ( !discovery.ok ) return failResolutionStage({
        state,
        code: ACTION_PIPELINE_CODES.ACTION_DEFINITION_INVALID,
        reason: discovery.code,
        errors: discovery.errors ?? [],
        data: {discovery}
      });

      const missingRequired = discovery.requests.filter(request => request.required && !Object.hasOwn(discovery.choices, request.id));
      if ( missingRequired.length ) {
        return waitResolutionStage({
          state,
          request: createResolutionRequest({
            id: requestIdFor(state, "configuration"),
            resolutionId: state.id,
            stageId: ACTION_PIPELINE_STAGE_IDS.CONFIGURATION,
            type: RESOLUTION_REQUEST_TYPES.ACTION_CONFIGURATION,
            expectedResponseType: "action-configuration",
            payload: {
              actionDefinitionId: definition.id ?? null,
              // Whose Action it is, and on whom: a Trigger's comes unasked, so its prompt says so.
              user: input.source?.name ?? null,
              actionLabel: definition.label ?? null,
              onto: (input.targets?.length === 1) ? (input.targets[0].name ?? null) : null,
              requests: discovery.requests,
              traces: discovery.traces
            },
            validation: {
              missingRequiredChoiceIds: missingRequired.map(request => request.id)
            }
          }),
          reason: "Action configuration choices are required before resolution can continue.",
          data: {
            requestCount: discovery.requests.length,
            missingRequiredChoiceIds: missingRequired.map(request => request.id)
          }
        });
      }

      const resolved = resolveActionConfiguration(request);
      if ( !resolved.ok ) return failResolutionStage({
        state,
        code: ACTION_PIPELINE_CODES.ACTION_CONFIGURATION_INVALID,
        reason: resolved.code,
        errors: resolved.errors ?? [],
        data: {resolved}
      });

      // Its creatures' saves were prepared from the Action as written: again, when its options changed the save, or the damage
      // types it is known by (a breath's chosen type).
      const effective = resolved.configuration.effectiveDefinition;
      const known = definition => JSON.stringify([definition?.save, [...new Set((definition?.damage ?? []).map(part => part?.damageType))]]);
      const save = (input.save && effective.save && (known(effective) !== known(discovery.actionDefinition)))
        ? services.configuredSave?.({state, definition: effective}) ?? null : null;
      return continueResolutionStage({
        state: updateResolutionState(state, {
          actionDefinition: resolved.configuration.effectiveDefinition,
          configuration: resolved.configuration,
          input: {
            ...input,
            ...(save ? {save: {...input.save, ...save}} : {}),
            configuration: resolved.configuration,
            selectedPaymentOptionId: input.selectedPaymentOptionId ?? resolved.configuration.selectedPaymentOptionId
          }
        }),
        data: {
          configurationId: resolved.configuration.id,
          requestCount: discovery.requests.length
        },
        trace: resolved.traces.map(trace => ({
          id: `trace:${state.id}:configuration:${trace.choiceId ?? "choice"}`,
          stageId: ACTION_PIPELINE_STAGE_IDS.CONFIGURATION,
          status: RESOLUTION_STAGE_STATUS.COMPLETED,
          result: "continue",
          code: trace.code ?? ACTION_PIPELINE_CODES.OK,
          reason: trace.reason ?? null,
          requestIds: [],
          data: trace
        }))
      });
    }
  });
}

function createTargetingStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.TARGETING,
    run(state, services={}) {
      // A reaction that picks its creature as it is used (`targetChoice`), before anything else is worked out for it.
      const chosen = chosenTarget(state, services);
      if ( chosen?.stop ) return chosen.stop;
      if ( chosen?.state ) state = chosen.state;
      let input = preparedResolverInput(state);
      // An Action its creature cannot pay for (its Action spent, or capped at 0: Incapacitated, Command's Halt) is refused
      // before anything is rolled; the payment stage still pays it at the end.
      const affordable = actionPayment(state, input, state.actionContext?.action, input.policies ?? {});
      if ( !affordable.ok && input.actorSystem ) return failResolutionStage({state, code: ACTION_RESOLVER_CODES.PAYMENT_UNAVAILABLE,
        reason: ACTION_RESOLVER_CODES.PAYMENT_UNAVAILABLE, data: {payment: affordable}});
      const accepted = getResolutionResponse(state, {
        requestId: requestIdFor(state, "targets"),
        type: RESOLUTION_REQUEST_TYPES.TARGET_SELECTION
      }) ?? getResolutionResponse(state, {
        requestId: requestIdFor(state, "target-refinement"),
        type: RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT
      });
      if ( accepted ) {
        // The chooser contributes refinement decisions only. Candidates, targets, and policy remain the
        // authority's own, so refineTargetSet rejects unknown ids, ineligible targets, and bad counts.
        const value = accepted.response.value;
        // A decision's `count` is its target's share of the Action's instances (Magic Missile's darts).
        const decisions = normalizeArray(value?.decisions ?? value?.targeting?.decisions)
          .map(decision => ({operation: decision?.operation ?? null, targetId: decision?.targetId ?? null,
            ...(Number.isFinite(decision?.count) ? {count: decision.count} : {})}));
        input = {...input, targeting: {...(input.targeting ?? {}), decisions}};
        state = updateResolutionState(state, {input});
      }

      const reflectedTargeting = withReflectedUser(input.targeting, input.context?.reflected);
      const targeting = input.context?.untargeted ? {required: false}
        : accepted ? reflectedTargeting : withAimedShares(reflectedTargeting);
      if ( !accepted && needsTargetInput({targeting, targets: input.targets ?? []}) ) {
        // A required target with no creature targeted and no candidates offered: a chooser would open empty and could
        // only confirm nothing (its answer is decisions about offered candidates), so it is refused here instead.
        if ( !needsTargetRefinement(targeting) ) return failResolutionStage({state, code: TARGET_RESOLVER_CODES.NO_TARGETS,
          reason: TARGET_RESOLVER_CODES.NO_TARGETS});
        const offered = targetingWithDefaultSelection(state, input, targeting);
        return waitResolutionStage({
          state,
          request: createResolutionRequest({
            id: requestIdFor(state, "target-refinement"),
            resolutionId: state.id,
            stageId: ACTION_PIPELINE_STAGE_IDS.TARGETING,
            type: RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT,
            expectedResponseType: "target-refinement",
            payload: {
              actionDefinitionId: state.actionDefinition?.id ?? null,
              targeting: offered,
              targets: input.targets ?? [],
              candidates: offered?.candidates ?? [],
              targetSet: offered?.targetSet ?? null
            },
            validation: {
              required: targeting?.required === true,
              refinement: true
            }
          }),
          reason: "Target refinement is required before action resolution can continue."
        });
      }

      const planning = ensureActionPlanningResult(state, input);
      if ( planning.failed ) return planning.failed;
      let {actionContext, actionResult} = planning;
      if ( !shouldResolveTargets({targeting, actionContext}) ) {
        return continueResolutionStage({
          state: stateWithActionResult(state, {
            input,
            actionResult
          })
        });
      }

      const reflection = reflectionLands(state, input);
      if ( reflection.stage ) return reflection.stage;
      state = reflection.state;
      const targetResolution = withoutUnaffected(resolveActionTargets({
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
      }), input.context?.unaffected, reflection.dropped);
      if ( !targetResolution.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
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
      actionResult = createActionResult({...actionResult, context: actionContext});
      actionResult = addResolutionStep(actionResult, {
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

      return continueResolutionStage({
        state: stateWithActionResult(state, {
          input: {
            ...input,
            targets: finalTargetRefs(targetResolution),
            targeting
          },
          actionResult,
          results: {targetResolution},
          targets: finalTargetRefs(targetResolution),
          targetSet: targetResolution.refinement,
          targetRefinement: targetResolution.refinement
        }),
        data: {
          targetCount: targetResolution.refinement?.finalTargets?.length ?? 0
        }
      });
    }
  });
}

function createRangeStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.RANGE,
    run(state) {
      const input = preparedResolverInput(state);
      const range = rangeDefinitionFromInput(input);
      // Its user is always within its own reach (a potion drunk, a "self" Action), Token or none: only others are measured.
      const source = state.actionContext?.source ?? input.source ?? state.source ?? null;
      const targetContexts = (state.results?.targetResolution?.targetContexts ?? [])
        .filter(context => !sameCreature(context?.target?.target ?? context?.target ?? context, source));
      // An area's own placement is what its range limits (its point, its cube); whoever it covers is a target, however
      // far ("self" cones and cubes reach beyond the caster).
      const area = (state.actionDefinition?.targeting?.type ?? input.targeting?.type) === "area";
      if ( !range || !targetContexts.length || area ) return continueResolutionStage({
        state: updateResolutionState(state, {input})
      });

      const spatial = input.context?.spatial;
      const sourceFootprint = spatial?.sourceFootprint;
      const gridDistance = finiteNumber(spatial?.gridDistance);
      if ( !sourceFootprint || !gridDistance ) {
        const code = ACTION_PIPELINE_CODES.RANGE_UNAVAILABLE;
        return failActionPlanningStage({
          state,
          input,
          stage: ACTION_RESOLUTION_STAGES.TARGETING,
          code,
          // The code as the reason, as for a target with no footprint below: refusalMessage puts it in words.
          reason: code,
          data: {range, spatial: spatialSummary(input)}
        });
      }

      const checks = [];
      let failures = [];
      const footprints = new Map();
      for ( const targetContext of targetContexts.filter(context => context.selected !== false && !context.excluded) ) {
        const targetFootprint = targetFootprintForContext(input, targetContext);
        if ( !targetFootprint ) {
          failures.push({
            code: ACTION_PIPELINE_CODES.RANGE_UNAVAILABLE,
            reason: "Range validation requires target footprint.",
            target: targetContext.target ?? targetContext
          });
          continue;
        }
        // None on a gridless Scene.
        const fields = sourceFootprint.box ? null : footprintDistance(sourceFootprint, targetFootprint);
        const distance = feetApart(sourceFootprint, targetFootprint, gridDistance);
        const band = rangeBandForDistance(range, distance);
        const check = {
          ok: band.ok,
          code: band.code,
          target: clonePlain(targetContext.target ?? targetContext),
          targetRefs: targetLookupRefs(targetContext.target ?? targetContext),
          fields,
          distance,
          gridDistance,
          band: band.band,
          range
        };
        checks.push(check);
        footprints.set(check, targetFootprint);
        if ( !check.ok ) failures.push(check);
      }
      const within = (state.configuration?.effectiveDefinition ?? state.actionDefinition)?.targeting?.within;
      if ( within && (checks.length > 1) && !failures.some(failure => failure.code === ACTION_PIPELINE_CODES.RANGE_UNAVAILABLE) ) {
        failures = anchoredRangeFailures({checks, footprints, feet: Number(within.feet), gridDistance, chain: within.anchor === "previous-target"});
      }

      if ( failures.length ) {
        return failActionPlanningStage({
          state,
          input,
          stage: ACTION_RESOLUTION_STAGES.TARGETING,
          code: ACTION_PIPELINE_CODES.TARGET_OUT_OF_RANGE,
          // What the user is told: who is out of range, and how far (3D, with elevation).
          reason: Number.isFinite(failures[0].distance)
            ? `${failures[0].target?.name ?? "A target"} is out of range (${failures[0].distance} ft away).`
            : failures[0].code,
          data: {
            range,
            checks,
            failures
          }
        });
      }

      return continueResolutionStage({
        state: updateResolutionState(state, {
          input,
          results: {
            ...state.results,
            rangeResolution: {
              ok: true,
              code: ACTION_PIPELINE_CODES.OK,
              range,
              checks
            }
          }
        }),
        data: {
          checkCount: checks.length,
          range
        }
      });
    }
  });
}

/**
 * The targets the runtime found to need willingness (`context.askWilling`, from `targeting.willingUnless`): each one's
 * controller is asked, and one that is not willing refuses the Action before anything is rolled or paid.
 */
function createWillingStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.WILLING,
    run(state) {
      const kept = new Set(normalizeArray(state.results?.targetResolution?.targetContexts)
        .filter(context => (context?.selected !== false) && !context?.excluded).map(context => rollModeTargetKey(context.target ?? context)));
      for ( const target of normalizeArray(state.input?.context?.askWilling).filter(entry => kept.has(rollModeTargetKey(entry))) ) {
        const requestId = requestIdFor(state, `willing:${rollModeTargetKey(target)}`);
        const accepted = getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
        if ( !accepted ) return waitResolutionStage({state, request: choiceRequest(state, {id: requestId,
          stageId: ACTION_PIPELINE_STAGE_IDS.WILLING, chooser: ROLL_AUTHORITY.TARGET_CONTROLLER, title: "WILDPATH.WILLING.Title",
          payload: {id: "willing", label: target.name ? "WILDPATH.WILLING.Prompt" : "WILDPATH.WILLING.PromptUnnamed",
            labelData: {name: target.name ?? "", action: state.actionDefinition?.label ?? ""},
            options: [{value: "no", label: "WILDPATH.WILLING.No"}, {value: "yes", label: "WILDPATH.WILLING.Yes"}],
            defaultValue: "no", targets: [target]}}),
          reason: "A target's controller says whether it is willing."});
        const value = accepted.response?.value;
        if ( (value?.choices?.willing ?? value) !== "yes" ) return failActionPlanningStage({state, stage: ACTION_RESOLUTION_STAGES.TARGETING,
          code: ACTION_RESOLVER_CODES.TARGETING_FAILED, reason: "target is not willing"});
      }
      return continueResolutionStage({state});
    }
  });
}

/**
 * A choice its dice fill instead of its user (`draw: {choiceId, formula, perTarget}`: Prismatic Spray's d8 for each
 * creature, or one roll for all without `perTarget`): each total picks the option whose `range` holds it, and an option's
 * `again` rolls that many more, any landing in its own range rolled again ("Roll twice, rerolling any 8"). The parts its
 * options keep (the choice's keepEffect, over effects and damage) reach only the creatures that drew them
 * (`drawResolution.parts`, applied by preparedResolverInput), and a part nobody drew is dropped, its dice never rolled.
 * Each roll is a RollRequest its user's dice policy answers, kept in `input.drawn` so a resumed stage never rolls it again.
 * With `noRepeat: "turn"`, a total landing on an option its creature drew with this Action earlier in the combat turn
 * (`services.drawnThisTurn`, kept in `input.drawExcluded` so a resumed stage reads the same) is rolled again (Q25).
 * With `pick` its user picks the option instead (pickForTargets), and its parts reach those creatures the same way.
 */
function createDrawStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.DRAW,
    run(state, services={}) {
      const definition = state.configuration?.effectiveDefinition ?? state.actionDefinition;
      const draw = definition?.draw;
      const choice = (draw?.formula || draw?.pick) ? (definition.configuration ?? []).find(entry => entry?.id === draw.choiceId) : null;
      if ( !choice || state.results?.drawResolution ) return continueResolutionStage({state});
      const targets = normalizeArray(state.results?.targetResolution?.targetContexts)
        .filter(context => (context?.selected !== false) && !context?.excluded).map(context => context.target ?? context);
      const groups = draw.perTarget ? targets.map(target => [rollModeTargetKey(target), [target]]) : [["all", targets]];
      const input = (draw.noRepeat && !state.input?.drawExcluded)
        ? {...state.input, drawExcluded: normalizeArray(services.drawnThisTurn?.(definition.id))} : (state.input ?? {});
      const excluded = normalizeArray(input.drawExcluded);
      const drawn = {...(input.drawn ?? {})};
      let current = state;
      for ( const [key, group] of groups ) {
        // Picked by its user instead (`pick`: Conjure Celestial's light for each creature): one answer, kept as the option's id.
        if ( draw.pick ) {
          if ( drawn[key] ) continue;
          const picked = pickForTargets(current, {choice, targets: group, key, input: {...input, drawn}});
          if ( picked.stage ) return picked.stage;
          drawn[key] = [picked.id];
          continue;
        }
        while ( !drawnOptions(choice, drawn[key] ?? [], excluded).done ) {
          const count = (drawn[key] ?? []).length;
          const bonus = drawBonus(state, services, draw, group);
          if ( !bonus.ok ) return failResolutionStage({state: current, code: ACTION_PIPELINE_CODES.ACTION_CONFIGURATION_INVALID,
            reason: `${choice.label ?? "A draw"}: its bonus can't be read. ${bonus.reason ?? ""}`});
          const rolled = rollForTargets(current, {stageId: ACTION_PIPELINE_STAGE_IDS.DRAW, formula: `${draw.formula}${bonus.shown}`, targets: group,
            requestId: requestIdFor(current, `draw:${key}${count ? `:${count + 1}` : ""}`), label: choice.label ?? null,
            input: {...input, drawn}, targetKey: key, reason: `${choice.label ?? "A draw"} is rolled before the Action resolves.`});
          if ( rolled.stage ) return rolled.stage;
          drawn[key] = [...(drawn[key] ?? []), rolled.total + bonus.hidden];
          current = rolled.state;
        }
      }
      // A part one shared roll kept is everyone's (`true`); one drawn for each creature reaches the creatures that drew it.
      const parts = Object.fromEntries(normalizeArray(choice.effects).filter(isKeepEffect)
        .flatMap(effect => normalizeArray(effect.effectIds)).map(id => [id, []]));
      // A part the same creatures drew again (two rays of one colour, Q21) is another copy of it, rolled for them alone
      // (Q95), in `repeats`: one entry per copy, its creatures' refs or `true` for a shared roll.
      const repeats = {};
      const byTarget = {};
      for ( const [key, group] of groups ) {
        const options = draw.pick ? normalizeArray(choice.options).filter(option => option?.id === drawn[key]?.[0])
          : drawnOptions(choice, drawn[key] ?? [], excluded).options;
        byTarget[key] = options.map(option => option.id);
        const refs = draw.perTarget ? group.flatMap(target => targetLookupRefs(target)) : true;
        const seen = new Set();
        for ( const id of options.flatMap(option => [...new Set(drawKeptParts(choice, option))]) ) {
          if ( !(id in parts) ) continue;
          if ( seen.has(id) ) repeats[id] = [...(repeats[id] ?? []), refs];
          else parts[id] = (refs === true) ? true : [...parts[id], ...refs];
          seen.add(id);
        }
      }
      return continueResolutionStage({state: updateResolutionState(current, {input: {...input, drawn},
        results: {...current.results, drawResolution: {byTarget, rolls: drawn, parts, repeats}}}), data: {byTarget}});
    }
  });
}

/**
 * A draw's `bonus` for `group`: `shown`, written into the formula it rolls (dice at the table add it too), or `hidden`,
 * added to the total after, for one read from its target, whose Hit Points its roller must not learn.
 */
function drawBonus(state, services, draw, group) {
  if ( draw.bonus == null ) return {ok: true, shown: "", hidden: 0};
  const systems = preparePlanningDurabilityOptions(state.input?.durability || {}, services.targetActors, services.snapshotActor)?.targetSystems;
  const system = (systems && (group.length === 1)) ? resolveTargetLookupValue(systems, group[0]) : null;
  const worked = evaluateValueExpression(draw.bonus, {actorSystem: state.input?.actorSystem ?? null, castLevel: castLevelOf(state),
    related: {target: system ? {system} : null}});
  if ( !worked.ok ) return worked;
  const value = Math.trunc(worked.value);
  if ( JSON.stringify(draw.bonus).includes('"related"') ) return {ok: true, shown: "", hidden: value};
  return {ok: true, shown: value ? `${(value < 0) ? "-" : "+"}${Math.abs(value)}` : "", hidden: 0};
}

/**
 * One number its Action's user rolls for `targets` (a draw's d8 for a creature, an effect's rolled amount; `chooser`, another
 * roller: a reflecting creature's controller): a RollRequest its dice policy answers (physical dice too), named for its
 * creature when there is one. Until it is answered,
 * `{stage}`: the stage waits, keeping `input`. Then `{total, state}`, the roll recorded. A bad answer fails the stage.
 */
function rollForTargets(current, {stageId, requestId, formula, targets, label, name=null, input, targetKey, reason, chooser}) {
  const accepted = getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.ROLL});
  const rollRequest = rollRequestFromAcceptedResponse(accepted, () => drawRollRequest(current, targets, formula, requestId, chooser, name));
  if ( !accepted ) return {stage: waitResolutionStage({
    state: updateResolutionState(current, {input, rollRequests: appendRollRequest(current.rollRequests, rollRequest)}),
    request: rollResolutionRequest(current, rollRequest, {stageId, rollKind: "draw", payload: {label, targets: clonePlain(targets)}}),
    reason
  })};
  const {fail, result} = acceptedRoll(current, accepted.response.value, rollRequest);
  if ( fail ) return {stage: fail};
  return {total: Number(result.total), state: updateResolutionState(current, rollRecorded(current, rollRequest, result,
    {type: "draw-roll", roll: rollResultToResolverRoll(result), targetKey}))};
}

/**
 * The option its Action's user picks for `targets` (a picked draw: one creature's, or every creature's without
 * `perTarget`), asked of its source's controller as a choice naming the creature. Until it is answered, `{stage}`: the
 * stage waits, keeping `input`. Then `{id}`, the option picked; an answer naming no option fails the stage.
 */
function pickForTargets(current, {choice, targets, key, input}) {
  const requestId = requestIdFor(current, `draw:${key}`);
  const options = normalizeArray(choice.options).map(option => ({value: option?.id, label: option?.label ?? option?.id}));
  const accepted = getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
  if ( accepted ) {
    const value = accepted.response?.value?.choices?.[choice.id] ?? accepted.response?.value;
    if ( options.some(option => option.value === value) ) return {id: value};
    return {stage: failResolutionStage({state: current, code: ACTION_PIPELINE_CODES.ACTION_CONFIGURATION_INVALID,
      reason: `${choice.label ?? "A pick"} names none of its options.`, errors: [{requestId, value: clonePlain(value ?? null)}]})};
  }
  const name = (targets.length === 1) ? (targets[0]?.name ?? targets[0]?.target?.name ?? null) : null;
  // A creature with no public name (a GM-hidden Token) is picked for by the GM: the caster's player could not tell
  // which creature the pick is for, and the prompt would give the hidden creature away.
  const chooser = ((targets.length === 1) && !name) ? ROLL_AUTHORITY.GM : ROLL_AUTHORITY.SOURCE_CONTROLLER;
  return {stage: waitResolutionStage({state: updateResolutionState(current, {input}), request: choiceRequest(current, {id: requestId,
    stageId: ACTION_PIPELINE_STAGE_IDS.DRAW, chooser, title: choice.label ?? "WILDPATH.PROMPT.Title.Default",
    payload: {id: choice.id, type: "select-one", required: true, options, defaultValue: options[0]?.value ?? null,
      ...(name ? {label: "WILDPATH.PROMPT.PickFor", labelData: {name}} : {label: choice.label ?? choice.id})}}),
    reason: `${choice.label ?? "A pick"} is chosen before the Action resolves.`})};
}

/**
 * The options a draw's totals gave so far, and whether it is done: one roll, or the first's `again` more that land outside
 * its own range. The first is the first total not on an `excluded` option (drawn earlier this turn), or the first total
 * when every option is. shortcut: an option an extra roll lands on never rolls again itself, so no two options can loop; an
 * option's `again` reached through another's would need it. shortcut: `excluded` skips only the first option, not its
 * `again` rolls; no shipped noRepeat draw has `again`.
 */
function drawnOptions(choice, rolls, excluded=[]) {
  const options = normalizeArray(choice.options);
  const at = total => options.find(option => (total >= drawRange(option)[0]) && (total <= drawRange(option)[1])) ?? null;
  const start = options.every(option => excluded.includes(option?.id)) ? 0
    : rolls.findIndex(total => !excluded.includes(at(total)?.id));
  if ( start < 0 || !rolls.length ) return {options: [], done: false};
  const first = at(rolls[start]);
  const more = rolls.slice(start + 1).map(at).filter(option => !first || (option !== first));
  return {options: [first, ...more].filter(Boolean), done: more.length >= (Number(first?.again) || 0)};
}

/** The parts a drawn option keeps, by its choice's keepEffect (its own id when the keep map does not name it). */
function drawKeptParts(choice, option) {
  const id = option?.value ?? option?.id;
  return normalizeArray(choice?.effects).filter(isKeepEffect).flatMap(effect => normalizeArray(effect.keep?.[id] ?? String(id)));
}

/** A draw's roll, its user's to roll (the dice policy may prompt for physical dice), named for its creature. */
function drawRollRequest(state, targets, formula, requestId, chooser=ROLL_AUTHORITY.SOURCE_CONTROLLER, name=null) {
  return createDamageRollRequest({id: requestId, resolutionId: state.id, type: ROLL_TYPES.CUSTOM, formula,
    source: state.source ?? state.input?.source ?? null, target: (targets.length === 1) ? targets[0] : null,
    chooser, authority: {kind: chooser},
    metadata: {actionDefinitionId: state.actionDefinition?.id ?? null, rollKind: "draw",
      ...(name ? {labelKey: "WILDPATH.CHAT.Roll.Effect", labelName: name} : {})}});
}

/**
 * Each part a draw lists, only on the creatures that drew it (`metadata.targetRefs`, as the damage and effect resolvers
 * read it, within any refs it already had), and gone when nobody did. Applied to every stage's input, since that input is
 * rebuilt from the definition each time.
 */
function withDrawnParts(input, drawResolution, choice) {
  const parts = drawResolution?.parts;
  if ( !parts ) return input;
  const keptOn = (entry, refs) => {
    if ( !refs || (refs === true) ) return [entry];
    if ( !refs.length ) return [];
    // An effect on the Action's own user (appliesTo "source") is its user's whichever creature drew it.
    if ( entry.appliesTo === "source" ) return [entry];
    const own = Array.isArray(entry.metadata?.targetRefs) ? entry.metadata.targetRefs : null;
    const mine = [...new Set(own ? refs.filter(ref => own.includes(ref)) : refs)];
    return mine.length ? [{...entry, metadata: {...(entry.metadata ?? {}), targetRefs: mine}}] : [];
  };
  const drawnFor = list => normalizeArray(list).flatMap(entry => keptOn(entry, parts[entry?.id]));
  // Each ray is its own damage (`metadata.damageInstance`: the option keeping it, a repeat's copy numbered `<id>:<n>`),
  // so a creature two rays strike takes two damage results (the damage resolver splits them, Q95). Only damage is copied: a
  // condition drawn again does not stack (Q21). A copy is extra damage (`extraComponents`), so the input rebuilt from the
  // definition after each roll keeps it, with its roll, and it is added once, last, where that rebuild puts it.
  const list = Array.isArray(input.damage?.components) ? input.damage.components : null;
  const present = new Set(normalizeArray(list).map(entry => entry?.id));
  const tagged = (part, instance) => ({...part, metadata: {...(part.metadata ?? {}), damageInstance: instance}});
  const copies = [];
  const kept = list?.flatMap(entry => {
    const own = keptOn(entry, parts[entry?.id]);
    if ( !(entry?.id in parts) ) return own;
    // A part several options keep is not one ray's, so it stays untagged and joins its creature's first damage.
    const keepers = normalizeArray(choice?.options).filter(option => drawKeptParts(choice, option).includes(entry.id));
    const ray = (keepers.length === 1) ? keepers[0].id : null;
    copies.push(...normalizeArray(drawResolution.repeats?.[entry.id]).flatMap((refs, index) => {
      const id = `${entry.id}:${index + 2}`;
      return present.has(id) ? [] : keptOn({...entry, id}, refs).map(copy => tagged(copy, `${ray ?? entry.id}:${index + 2}`));
    }));
    return ray ? own.map(part => tagged(part, ray)) : own;
  });
  const components = kept ? withRuleCriticalDice([...kept, ...copies], input.damage.criticalDice) : null;
  // Nothing left of a kind is none of it, as a check that removes all of it leaves none (preparedResolverInput).
  // Item rows the same way: effects are none only when neither conditions nor item rows are left.
  const conditions = Array.isArray(input.effects?.conditions) ? drawnFor(input.effects.conditions) : null;
  const items = Array.isArray(input.effects?.items) ? drawnFor(input.effects.items) : null;
  const effects = (conditions || items) ? {...input.effects, ...(conditions ? {conditions} : {}), ...(items ? {items} : {})} : null;
  // Healing and the save are kept per creature the same way (Conjure Celestial's Healing Light, or Searing Light's save):
  // healing by its components' refs, the save (by its definition's `id`) rolled only by the creatures that drew it.
  const healing = Array.isArray(input.healing?.components) ? drawnFor(input.healing.components) : null;
  const saveRefs = parts[input.save?.context?.saveDefinition?.id];
  const save = (!input.save || !saveRefs || (saveRefs === true)) ? undefined
    : (saveRefs.length ? {...input.save, targetRefs: [...new Set(saveRefs)]} : null);
  return {...input,
    ...(healing ? {healing: healing.length ? {...input.healing, components: healing} : null} : {}),
    ...((save !== undefined) ? {save} : {}),
    ...(components ? {damage: components.length ? {...input.damage, components,
      ...(copies.length ? {extraComponents: [...normalizeArray(input.damage.extraComponents), ...copies]} : {})} : null} : {}),
    ...(effects ? {effects: (conditions?.length || items?.length) ? effects : null} : {})};
}

/**
 * The other side of a contest (`check.contest`), as a check input of its own with its `roller`: the runtime's prepared one
 * (`check.opponent`), else the Action's first target with nothing known of its roll. Null for a check against a DC.
 * shortcut: one opponent, the first creature prepared; upgrade when an Action contests several, or picks its target as it runs.
 */
function contestOpponent(input) {
  const {contest=null, opponent=null} = input.check ?? {};
  return contest ? (opponent ?? {roller: firstRollTarget(input), skills: contest.skills, labelKey: "WILDPATH.CHAT.Roll.Opposed",
    chooser: ROLL_AUTHORITY.TARGET_CONTROLLER, authority: {kind: ROLL_AUTHORITY.TARGET_CONTROLLER}}) : null;
}

/** What its rules force on a contest's initiator, from both sides' forced outcomes: no roll can change it, so none is asked. */
function contestOutcome(check, opponent) {
  if ( (check.outcome === "automatic-failure") || (opponent.outcome === "automatic-success") ) return "automatic-failure";
  return ((check.outcome === "automatic-success") || (opponent.outcome === "automatic-failure")) ? "automatic-success" : null;
}

/**
 * The skill a check is rolled with, its roller's pick when it has several (`check.skills`): `{wait}` while asked, then
 * `{check}` with that skill's own numbers and offers (`check.bySkill`, the runtime's).
 */
function checkSkill(state, input, check, {key, name, targets}) {
  const skills = normalizeArray(check.skills);
  if ( !skills.length ) return {check};
  let skill = skills[0];
  if ( skills.length > 1 ) {
    const requestId = requestIdFor(state, `${key}-skill`);
    const accepted = getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
    const chooser = check.chooser ?? ROLL_AUTHORITY.SOURCE_CONTROLLER;
    if ( !accepted ) return {wait: waitResolutionStage({state: updateResolutionState(state, {input}), request: choiceRequest(state, {id: requestId,
      stageId: ACTION_PIPELINE_STAGE_IDS.CHECK_ROLL, chooser, authority: check.authority ?? null, title: "WILDPATH.CONTEST.Title",
      payload: {id: "skill", type: "select-one", required: true, label: "WILDPATH.CONTEST.Ask", labelData: {name: name ?? ""},
        options: skills.map(value => ({value, label: check.bySkill?.[value]?.label ?? value})), defaultValue: check.skill ?? skills[0], targets}}),
      reason: "A check's roller chooses its skill."})};
    const value = accepted.response?.value;
    skill = value?.choices?.skill ?? value;
    if ( !skills.includes(skill) ) return {fail: failResolutionStage({state, code: ACTION_PIPELINE_CODES.ACTION_CONFIGURATION_INVALID,
      reason: "The check's skill is none of its options.", errors: [{requestId, value: clonePlain(value ?? null)}]})};
  }
  // An ability's plain check, or a d20 alone, says so itself (`skill: null`, `pick`: skillChecks).
  return {check: {...check, skill, ...(check.bySkill?.[skill] ?? {}), skills: null, bySkill: null}};
}

/** Which check a question before its d20 is about (`payload.roll`). */
const checkAsked = ({skill=null, ability=null}) => ({kind: "check", ability: skill ?? ability});

/**
 * One side's d20 of a check: its skill, its rules' situations and its roll-mode offers settled, then its roll. Returns
 * `{wait}` (with `rolling` once only its d20 is missing) or `{fail}`, else its `check` as settled, with its `roll` unless
 * its rules force its outcome. Run again on what it settled, it asks and adds nothing twice.
 */
function checkSide(state, input, services, {key, check: own, paid}) {
  if ( hasRollTotal(own.roll) ) return {check: own};
  const {roller=null} = own;
  const targets = roller ? [roller] : [];
  const name = roller?.name ?? state.source?.name ?? input.source?.name;
  const stageId = ACTION_PIPELINE_STAGE_IDS.CHECK_ROLL;
  const picked = own.outcome ? {check: own} : checkSkill(state, input, own, {key, name, targets});
  if ( picked.wait || picked.fail ) return picked;
  let {check} = picked;
  // Which of its rules' situations hold, before its other offers read its mode.
  const situated = situationChoices(state, input, services, {stageId, chooser: check.chooser ?? ROLL_AUTHORITY.SOURCE_CONTROLLER,
    authority: roller ? check.authority : null, asked: [{key, situations: check.situations, skill: check.pick ?? check.skill, name, targets,
      roll: checkAsked(check)}]});
  if ( situated.wait ) return situated;
  if ( situated.changes ) check = withCheckChange(check, situated.changes[key]);
  // Its rules force the outcome (`automatic-failure`, `automatic-success`): nothing is rolled.
  if ( check.outcome ) return {check};
  const before = rollModeCancel(state, input, {offer: check.rollModeOffer, mode: check.rollMode, sources: check.rollModeSources, key, stageId,
    targets, paid, roll: checkAsked(check)});
  if ( before.wait ) return before;
  if ( before.cancelled ) check = {...check, rollModeCancelled: before.cancelled};
  const planned = checkRollRequestForState(state, {...input, check}, {suffix: `${key}-roll`, mode: firstRollMode(before.cancelled)});
  const accepted = getResolutionResponse(state, {requestId: planned.id, type: RESOLUTION_REQUEST_TYPES.ROLL});
  if ( !accepted ) return {check, rolling: true, wait: waitResolutionStage({
    state: updateResolutionState(state, {input, rollRequests: appendRollRequest(state.rollRequests, planned)}),
    request: rollResolutionRequest(state, planned, {stageId, rollKind: roller ? "contest" : "check",
      payload: roller ? {targets, label: check.label ?? check.skill} : {}}),
    reason: "Check roll result is required before action resolution can continue."
  })};
  const rollRequest = rollRequestFromAcceptedResponse(accepted, () => planned);
  const {fail, result} = acceptedRoll(state, accepted.response.value, rollRequest);
  return fail ? {fail} : {check: {...check, roll: rollResultToResolverRoll(result)}, rolled: {rollRequest, result}};
}

/**
 * The Action's ability check: the acting creature's own d20, rolled by its controller like an attack. In a contest
 * (`check.contest`) the opponent's too, each asked of its own side, both at once.
 */
function createCheckRollStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.CHECK_ROLL,
    run(state, services={}) {
      const input = preparedResolverInput(state);
      const opponent = contestOpponent(input);
      if ( !input.check || (!opponent && hasRollTotal(input.check.roll)) ) return continueResolutionStage({state: updateResolutionState(state, {input})});
      // Everyone it was aimed at is untouched by it (`Unaffected`): nobody contests it, and nothing happens.
      if ( opponent && (!opponent.roller || (!input.check.contest.by && targetedNobody(state))) ) return continueResolutionStage({
        state: updateResolutionState(state, {input: {...input, check: {...input.check, outcome: "automatic-failure"}}})});
      // Settled before anyone is asked or pays. A situation still open may yet change what the initiator's rules force.
      const forced = (opponent && !(input.check.outcome && input.check.situations?.length)) ? contestOutcome(input.check, opponent) : null;
      if ( forced ) return continueResolutionStage({state: updateResolutionState(state, {input: {...input, check: {...input.check, outcome: forced}}})});
      const own = checkSide(state, input, services, {key: "check", check: input.check});
      // Its own questions come first: one paid with a Reaction leaves none for the same creature on the other side.
      if ( own.fail || (own.wait && !own.rolling) ) return own.fail ?? own.wait;
      const other = opponent ? checkSide(state, input, services, {key: "contest", check: opponent,
        paid: new Set(rollModeCancelPayments({check: own.check}).flatMap(spentPaths))}) : null;
      if ( other?.fail ) return other.fail;
      const outcome = (other?.check ? contestOutcome(own.check, other.check) : null) ?? own.check.outcome;
      const waiting = outcome ? [] : [own, other].map(side => side?.wait).filter(Boolean);
      // What each side settled is kept while the other is asked; a roll already in is read, and recorded, once both are.
      const kept = (side, before) => (side?.check ? {...side.check, roll: before.roll} : before);
      if ( waiting.length ) return waitResolutionStage({
        state: updateResolutionState(state, {input: {...input, check: {...kept(own, input.check), ...(opponent ? {opponent: kept(other, opponent)} : {})}}, rollRequests: waiting.flatMap(wait => wait.state.rollRequests)
          .reduce(appendRollRequest, state.rollRequests)}),
        requests: waiting.flatMap(wait => wait.requests), reason: waiting[0].reason});
      let next = updateResolutionState(state, {input: {...input, check: {...own.check, ...(outcome ? {outcome} : {}),
        ...(other ? {opponent: other.check} : {})}}});
      for ( const [key, side] of outcome ? [] : [["check", own], ["contest", other]] ) if ( side?.rolled ) {
        next = updateResolutionState(next, rollRecorded(next, side.rolled.rollRequest, side.rolled.result,
          {type: "check-roll", roll: side.check.roll, ...(other ? {targetKey: key} : {})}));
      }
      return continueResolutionStage({state: next, ...(own.rolled ? {data: {requestId: own.rolled.rollRequest.id,
        rollRequestId: own.rolled.rollRequest.id, semanticType: own.rolled.result.type}} : {})});
    }
  });
}

/** The check of a contest judged against its opponent's `roll`: its total is the number to beat, a tie its user's only with `tie: "user"`. */
function contestedCheck(check, opponent, roll) {
  return {...check, dc: {value: countedRollTotal(roll)}, policy: {...(check.policy ?? {}), successOnTie: check.contest?.tie === "user"}, opponent: {...opponent, roll}};
}

/** Whether a contest `judged` against its opponent's roll is a tie that is nobody's (`contest.tie: "nobody"`): neither side succeeds. */
const tiedForNobody = (contest, judged) => (contest?.tie === "nobody") && !judged.success && (judged.margin === 0);

/** What a contest's opponent came to, for the check's resolution: who it was, what it rolled, and whether it held (`tied`: neither did). */
function contestResult(opponent, success, tied=false) {
  return {target: opponent.roller ?? null, ability: opponent.ability ?? null, skill: opponent.skill ?? null, natural: opponent.roll?.die ?? null,
    total: opponent.roll ? countedRollTotal(opponent.roll) : null, success: success && !tied, ...(tied ? {tied} : {})};
}

/**
 * Success or failure of the Action's check: against its DC, by the same d20-vs-DC rule as a save, or against its
 * opponent's roll. Each side's offers are settled once: the side losing first, then the other, which may now be losing.
 */
function createCheckOutcomeStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.CHECK_OUTCOME,
    run(state) {
      const input = preparedResolverInput(state);
      if ( !input.check || state.results?.checkResolution ) return continueResolutionStage({state: updateResolutionState(state, {input})});
      const opponent = contestOpponent(input);
      if ( input.check.outcome ) {
        // As a save its rules force: no roll, so nothing that changes one is offered.
        const [resolved] = resolveSaveTargets({targetContexts: [{target: {}, overrides: [{type: input.check.outcome}]}],
          dc: input.check.dc ?? {value: 0}}).results;
        const checkResolution = opponent ? {...resolved, contest: contestResult(opponent, !resolved.success)} : resolved;
        return continueResolutionStage({state: updateResolutionState(state, {input, results: {...state.results, checkResolution}}),
          data: {success: checkResolution.success}});
      }
      const stageId = ACTION_PIPELINE_STAGE_IDS.CHECK_OUTCOME;
      const rolls = {check: input.check.roll, contest: opponent?.roll};
      const checked = () => ({...(opponent ? contestedCheck(input.check, opponent, rolls.contest) : input.check), roll: rolls.check});
      // The side whose failed check an offer made succeed instead, its roll kept.
      let instead = null;
      const judge = () => {
        const {roll, dc, policy} = checked();
        const judged = resolveSaveAgainstDC({roll, dc, policy: policy ?? {}});
        // The other side of a contest whose roll was made to fail.
        if ( judged.ok && !instead && rolls.contest?.metadata?.forcedFail ) return succeedInstead(judged, null);
        if ( !judged.ok || !instead ) return judged;
        return (instead.key === "check") ? succeedInstead(judged, instead.name) : {...judged, success: false, outcome: SAVE_OUTCOMES.FAILURE};
      };
      let checkResolution = judge();
      if ( !checkResolution.ok ) return failResolutionStage({state, code: checkResolution.code, reason: checkResolution.reason,
        data: {checkResolution}});
      const tied = () => !instead && tiedForNobody(input.check.contest, checkResolution);
      const won = key => ((key === "check") === checkResolution.success) && !tied();
      const order = !opponent ? ["check"] : checkResolution.success ? ["contest", "check"] : ["check", "contest"];
      const used = new Set();
      const paid = new Set(rollModeCancelPayments(input).flatMap(spentPaths));
      const settled = [];
      for ( const key of order ) {
        const side = (key === "check") ? input.check : opponent;
        // What the test comes to with another roll on this side; a success's total counts too where it is kept.
        const judged = roll => {
          const rolled = rolls[key];
          rolls[key] = roll;
          const result = judge();
          rolls[key] = rolled;
          if ( !instead && tiedForNobody(input.check.contest, result) ) return "tied";
          return result.success ? `success:${keepsCheckTotal(state) ? result.total : ""}` : "failure";
        };
        const common = {key, stageId, rollKind: "check", targets: side.roller ? [side.roller] : [], judge: judged};
        // Portent may replace its d20 with a foretelling roll.
        const portent = portentReplace(state, input, {...common, offer: side.portent, roll: rolls[key], used});
        if ( portent.wait || portent.fail ) return portent.wait ?? portent.fail;
        if ( portent.roll ) {
          rolls[key] = portent.roll;
          checkResolution = judge();
        }
        // Heroic Inspiration may reroll it (the creature's own failure, or a monster's check by the GM's choice).
        const reroll = inspirationReroll(state, input, {...common, offer: side.inspiration, failed: !won(key), roll: rolls[key], paid,
          judged: (key === "check") ? judgedTest([checkResolution], rolls.check)
            : {total: countedRollTotal(rolls.contest), against: checkResolution.total},
          makeRollRequest: (suffix, bonus=0, rollMode=null) => checkRollRequestForState(state, {...input, check: side}, {suffix, bonus, rollMode})});
        if ( reroll.wait || reroll.fail ) return reroll.wait ?? reroll.fail;
        // An offer may make the failed check succeed instead, its roll kept.
        if ( reroll.succeed ) instead = {key, name: reroll.name};
        if ( reroll.roll ) rolls[key] = reroll.roll;
        if ( reroll.succeed || reroll.roll ) checkResolution = judge();
        for ( const path of reroll.payment ? spentPaths(reroll.payment) : [] ) paid.add(path);
        settled.push({key, portent, reroll});
      }
      const check = checked();
      if ( opponent ) checkResolution = {...checkResolution, contest: contestResult(check.opponent, !checkResolution.success, tied())};
      const next = {...input, check};
      const rerolls = settled.flatMap(({portent, reroll}) => [portent, reroll]).filter(entry => entry.roll);
      if ( !settled.some(({portent, reroll}) => portent.payment || reroll.roll || reroll.succeed) ) return continueResolutionStage({
        state: withRerolls(updateResolutionState(state, {input: next, results: {...state.results, checkResolution}}), rerolls),
        data: {success: checkResolution.success}
      });
      // The point is paid in the Action's own transaction, like its costs; a die kept on a failure (`refundOnFail`) is not.
      const planning = ensureActionPlanningResult(state, next);
      if ( planning.failed ) return planning.failed;
      const actionResult = addResolutionStep(planning.actionResult, {stage: ACTION_RESOLUTION_STAGES.ROLL, events: [], consequences: [],
        mutationPlans: settled.flatMap(({key, portent, reroll}) => [portent.payment, (reroll.refundOnFail && !won(key)) ? null : reroll.payment])
          .filter(Boolean), data: {checkResolution}});
      return continueResolutionStage({
        state: withRerolls(stateWithActionResult(state, {input: next, actionResult, results: {checkResolution}}), rerolls),
        data: {success: checkResolution.success}
      });
    }
  });
}

function createAttackRollStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.ATTACK_ROLL,
    run(state) {
      const input = preparedResolverInput(state);
      // Several hits that each roll their own attack (Scorching Ray's rays at one creature or several).
      // shortcut: their rolls get no roll-mode offer before the d20 (rollModeCancel); upgrade to one per ray when a
      // document needs it.
      const instances = input.attack ? attackInstances(state, input) : [];
      if ( instances.length ) return requestInstanceAttacks(state, input, instances);
      const requestId = requestIdFor(state, "attack-roll");
      const accepted = getResolutionResponse(state, {
        requestId,
        type: RESOLUTION_REQUEST_TYPES.ROLL
      });
      if ( accepted ) {
        const rollRequest = rollRequestFromAcceptedResponse(accepted, () => attackRollRequestForState(state, input,
          {mode: firstRollMode(input.attack?.rollModeCancelled)}));
        return recordedD20(state, input, "attack", accepted, rollRequest);
      }

      if ( !input.attack || hasRollTotal(input.attack.roll) ) {
        return continueResolutionStage({
          state: updateResolutionState(state, {input})
        });
      }

      const attack = input.attack;
      const before = rollModeCancel(state, input, {offer: attack.rollModeOffer, mode: attack.rollMode ?? attack.advantageState ?? attack.roll?.mode,
        sources: attack.rollModeSources, forgone: attack.forgoneRollModes, key: "attack", stageId: ACTION_PIPELINE_STAGE_IDS.ATTACK_ROLL, targets: input.targets ?? [],
        roll: {kind: "attack", target: attackedName({rollKind: "attack", targets: input.targets})},
        paid: new Set(rollModeCancelPayments({check: input.check}).flatMap(spentPaths))});
      // Extra damage gated on the mode (Sneak Attack, `metadata.rollModes`) is judged on the mode its hit is rolled with
      // (gateShown), so this cancel, as a rider's added or forgone mode, decides it for this d20; a reroll keeps the attack's
      // own mode (Q72: the cancel is for that roll only), and the gate then follows the reroll's mode.
      if ( before.wait ) return before.wait;
      const attacking = before.cancelled ? {...input, attack: {...attack, rollModeCancelled: before.cancelled}} : input;
      const rollRequest = attackRollRequestForState(state, attacking, {mode: firstRollMode(before.cancelled)});
      return waitResolutionStage({
        state: updateResolutionState(state, {
          ...(before.cancelled ? {input: attacking} : {}),
          rollRequests: appendRollRequest(state.rollRequests, rollRequest)
        }),
        request: attackRollResolutionRequest(state, attacking, rollRequest, input.targets ?? []),
        reason: "Attack roll result is required before action resolution can continue."
      });
    }
  });
}

/** The request for an attack roll against `targets`. */
function attackRollResolutionRequest(state, input, rollRequest, targets) {
  return rollResolutionRequest(state, rollRequest, {stageId: ACTION_PIPELINE_STAGE_IDS.ATTACK_ROLL, rollKind: "attack",
    payload: {attack: input.attack, targets, targeting: input.targeting ?? null}});
}

/**
 * A repeatable Action's hits (`targeting.repeatable`) that each roll their own attack, in order: each selected target
 * repeated its share (`instances`) times, as `{context, target, instance}`. Empty unless there are more than one, so a
 * single attack (Eldritch Blast's one beam) keeps its one roll. With no confirmed target all of them have none.
 */
function attackInstances(state, input) {
  if ( input.context?.untargeted ) {
    const count = Number(input.targeting?.refinementPolicy?.instances) || 0;
    return (count > 1) ? Array.from({length: count}, (_, instance) => ({context: null, target: null, instance})) : [];
  }
  const contexts = normalizeArray(state.results?.targetResolution?.targetContexts).filter(attackInstanceContext);
  if ( !contexts.some(context => Number.isInteger(context.instances)) ) return [];
  const each = contexts.flatMap(context => Array.from({length: context.instances ?? 1}, () => context));
  return (each.length > 1) ? each.map((context, instance) => ({context, target: context.target ?? context, instance})) : [];
}

function attackInstanceContext(context) {
  return (context?.selected !== false) && !context?.excluded && (context?.resolutionState !== "excluded");
}

/**
 * Its target contexts with each hit its own context (`instance`, and its own `roll`), when it has a roll per hit
 * (`attack.rolls`, in instance order); a context it skips stays one. The attack resolver judges each on its own roll.
 */
function attackInstanceContexts(contexts, rolls) {
  if ( !rolls ) return contexts;
  let next = 0;
  return normalizeArray(contexts).flatMap(context => {
    if ( !attackInstanceContext(context) ) return [context];
    const {instances, ...own} = context;
    return Array.from({length: instances ?? 1}, () => ({...own, instance: next, roll: rolls[next++]}));
  });
}

/** Its attack with hit `index`'s roll replaced: `roll` is the first's, `rolls` each one's when it has several. */
function withAttackRoll(attack, index, roll) {
  return {...attack, ...(index === 0 ? {roll} : {}),
    ...(attack.rolls ? {rolls: attack.rolls.map((each, i) => (i === index ? roll : each))} : {})};
}

/**
 * Each hit rolls its own attack (Scorching Ray's rays), against its own target with its own roll mode (instanceRollMode),
 * all asked for at once as several targets' saves are. The first keeps the single attack's id (`attack-roll`), the others are
 * `attack-roll:<n>`. `attack.rolls` holds them in instance order and `attack.roll` the first, which Portent, Heroic
 * Inspiration, events and a reaction's penalty read.
 */
function requestInstanceAttacks(state, input, instances) {
  let current = state;
  const rolls = instances.map(({instance}) => input.attack.rolls?.[instance] ?? null);
  const waiting = [];
  const attacked = new Set();
  for ( const {target, instance} of instances ) {
    const key = rollModeTargetKey(target);
    const first = !attacked.has(key);
    attacked.add(key);
    if ( hasRollTotal(rolls[instance]) ) continue;
    const suffix = instance ? `attack-roll:${instance + 1}` : "attack-roll";
    const requestId = requestIdFor(current, suffix);
    const accepted = getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.ROLL});
    const mode = instanceRollMode(input.attack, key, {instance, first});
    const build = () => attackRollRequestForState(current, input, {suffix, target, mode});
    const rollRequest = accepted ? rollRequestFromAcceptedResponse(accepted, build) : build();
    if ( !accepted ) {
      current = updateResolutionState(current, {rollRequests: appendRollRequest(current.rollRequests, rollRequest)});
      waiting.push(attackRollResolutionRequest(current, input, rollRequest, target ? [target] : []));
      continue;
    }
    const {fail, result} = acceptedRoll(current, accepted.response.value, rollRequest);
    if ( fail ) return fail;
    rolls[instance] = rollResultToResolverRoll(result);
    current = updateResolutionState(current, rollRecorded(current, rollRequest, result, {type: "attack-roll", roll: rolls[instance], instance}));
  }
  const next = updateResolutionState(current, {input: {...input, attack: {...input.attack, rolls, roll: rolls[0]}}});
  if ( waiting.length ) return waitResolutionStage({
    state: next,
    requests: waiting,
    reason: "Attack roll results are required before action resolution can continue."
  });
  return continueResolutionStage({state: next, data: {attackRollCount: rolls.length}});
}

/**
 * One hit's roll mode from its creature's sources (`attack.rollModeSourcesByTarget`, from the runtime), or null without
 * them. A source an attack uses up (`once`: its effect's `endsWhen`) counts only on the attack that uses it: the Action's
 * first for one of its own (`attacks`: Sap), the first at its creature for one that creature has (`attacked...`: Guiding
 * Bolt's Advantage, Help's).
 */
function instanceRollMode(attack, key, {instance, first}) {
  const sources = attack?.rollModeSourcesByTarget?.[key];
  if ( !sources ) return null;
  return combineRollModes(sources.filter(source => !source?.once || ((source.once === "attacks") ? (instance === 0) : first)));
}

/**
 * The attack judged against each target with that target's own overrides (critical-on-hit, high ground, cover) and each
 * hit's own roll, `roll` being the first's: the same for its first resolution and once a reaction changed it.
 */
function resolveAttackRoll({state, input, attack, actionContext, roll=attack.roll}) {
  return resolveAttackTargets({
    roll,
    targetContexts: attackInstanceContexts(withAttackBonuses(withOutcomeOverrides(attack.targetContexts
      ?? state.results?.targetResolution?.targetContexts ?? [], attack.outcomesByTarget), attack),
      attack.rolls && [roll, ...attack.rolls.slice(1)]),
    targets: attack.targets ?? (state.results?.targetResolution ? [] : actionContext.targets),
    defense: attack.defense ?? null,
    defenseKey: attack.defenseKey ?? "ac",
    policy: {...(input.policies?.attack ?? {}), ...(attack.policy ?? {})},
    context: {
      action: actionContext.action,
      source: actionContext.source,
      ...(attack.context ?? {})
    }
  });
}

function createAttackOutcomeStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.ATTACK_OUTCOME,
    run(state, services={}) {
      let input = preparedResolverInput(state);
      if ( !input.attack ) return continueResolutionStage({
        state: updateResolutionState(state, {input})
      });
      const planning = ensureActionPlanningResult(state, input);
      if ( planning.failed ) return planning.failed;
      const {actionContext} = planning;
      let {actionResult} = planning;
      const attack = attackInputWithCurrentDefenses(input.attack, {
        state,
        targetActors: services.targetActors ?? null,
        targetContexts: state.results?.targetResolution?.targetContexts ?? [],
        targets: state.results?.targetResolution ? [] : actionContext.targets
      });
      input = {...input, attack};

      // `roll` is the first hit's when each hit rolls its own (`attack.rolls`): Portent and Heroic Inspiration replace it.
      const resolveAttack = roll => resolveAttackRoll({state, input, attack, actionContext, roll});
      let attackResolution = resolveAttack(attack.roll);
      // What a roll comes to, against each creature; a natural 20 is told apart, as some hits do more on one.
      const judge = roll => normalizeArray(resolveAttack(roll).results).map(result => `${result.outcome}:${result.roll?.die === 20}`).join();
      // Portent may replace its d20 with a foretelling roll.
      const portent = attackResolution.ok ? portentReplace(state, input, {offer: attack.portent, roll: attack.roll, key: "attack",
        stageId: ACTION_PIPELINE_STAGE_IDS.ATTACK_OUTCOME, rollKind: "attack", targets: input.targets ?? [], judge}) : {};
      if ( portent.wait || portent.fail ) return portent.wait ?? portent.fail;
      if ( portent.roll ) {
        input = {...input, attack: withAttackRoll(attack, 0, portent.roll)};
        attackResolution = resolveAttack(portent.roll);
      }
      // Heroic Inspiration may reroll it (a miss of a player's character, or a monster's attack by the GM's choice).
      // A foe's: its critical hit made normal (Guardian Emblem), or dice taken off unless its d20 hits anyway.
      // Of several rays only the first is rolled again, so it alone is judged, whatever the others did.
      const ofRoll = entries => entries.filter(entry => !(entry.targetContext?.instance > 0));
      const [hits, misses] = [ofRoll(attackResolution.hits ?? []), ofRoll(attackResolution.misses ?? [])];
      const attackPolicy = {...ATTACK_DEFAULT_POLICY, ...(input.policies?.attack ?? {}), ...(attack.policy ?? {})};
      const reroll = attackResolution.ok ? inspirationReroll(state, input, {offer: attack.inspiration, roll: input.attack.roll, judge,
        judged: judgedTest([...hits, ...misses], input.attack.roll),
        critical: hits.some(hit => hit.critical),
        naturalCritical: hits.some(hit => isNaturalCriticalHit(hit.roll?.die, attackPolicy)),
        failed: !hits.length, key: "attack", stageId: ACTION_PIPELINE_STAGE_IDS.ATTACK_OUTCOME, rollKind: "attack",
        paid: new Set(rollModeCancelPayments(input).flatMap(spentPaths)),
        makeRollRequest: (suffix, bonus=0, rollMode=null) => attackRollRequestForState(state, input, {suffix, bonus, rollMode})}) : {};
      if ( reroll.wait || reroll.fail ) return reroll.wait ?? reroll.fail;
      if ( reroll.roll ) {
        input = withoutSpentEffect({...input, attack: withAttackRoll(attack, 0, reroll.roll)}, reroll.payment);
        attackResolution = resolveAttack(reroll.roll);
      }
      if ( !attackResolution.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
          stage: ACTION_RESOLUTION_STAGES.ROLL,
          code: ACTION_RESOLVER_CODES.ATTACK_FAILED,
          reason: attackResolution.code,
          data: {attackResolution}
        });
      }

      actionResult = addResolutionStep(actionResult, {
        stage: ACTION_RESOLUTION_STAGES.ROLL,
        events: attackEvents(actionContext, attackResolution),
        consequences: [{
          type: "attackResolved",
          attackResolution
        }],
        // A die kept when the attack still misses (Peerless Skill) is not paid for.
        mutationPlans: [portent.payment, (reroll.refundOnFail && !attackResolution.hits?.length) ? null : reroll.payment].filter(Boolean),
        data: {attackResolution}
      });

      return continueResolutionStage({
        state: withRerolls(stateWithActionResult(state, {
          input,
          actionResult,
          results: {attackResolution}
        }), [portent, reroll].filter(entry => entry.roll)),
        data: {
          hitCount: attackResolution.hits.length,
          missCount: attackResolution.misses.length
        }
      });
    }
  });
}

/** Which save a question before its d20 is about (`payload.roll`). */
const saveAsked = (save, key) => ({kind: save.check ? "check" : "save", ability: save.abilityByTarget?.[key] ?? save.ability ?? null});

function createSaveRollStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.SAVE_ROLL,
    run(state, services={}) {
      let input = preparedResolverInput(state);
      const saveTargets = input.save ? selectedSaveTargets(state, input) : [];
      if ( savesForNobody(state, input) ) {
        return continueResolutionStage({state: updateResolutionState(state, {input})});
      }
      // Heightened and Careful Spell: its caster says who, before anyone rolls.
      const metamagic = metamagicSaves(state, input, saveTargets);
      if ( metamagic.wait ) return metamagic.wait;
      input = metamagic.input;
      // Each saver's own rules that count only in a situation: its controller says which hold, all asked at once.
      const situated = situationChoices(state, input, services, {stageId: ACTION_PIPELINE_STAGE_IDS.SAVE_ROLL,
        chooser: input.save?.chooser ?? ROLL_AUTHORITY.TARGET_CONTROLLER,
        asked: saveTargets.map(target => ({target, key: rollModeTargetKey(target)})).filter(({key}) => !input.save.outcomesByTarget?.[key])
          .map(({target, key}) => ({key, situations: input.save.situationsByTarget?.[key], name: target?.name ?? target?.target?.name,
            targets: [target], roll: saveAsked(input.save, key)}))});
      if ( situated.wait ) return situated.wait;
      if ( situated.changes ) input = {...input, save: withSaveChanges(input.save, situated.changes)};
      // A target that fails automatically rolls nothing; the others roll their own saves.
      const rolling = saveTargets.filter(target => !input.save?.outcomesByTarget?.[rollModeTargetKey(target)]);
      if ( rolling.length < saveTargets.length ) {
        return rolling.length ? requestPerTargetSaves(state, input, rolling)
          : continueResolutionStage({state: updateResolutionState(state, {input})});
      }
      if ( (saveTargets.length > 1) && !hasSaveRollInput(input.save, input) ) {
        return requestPerTargetSaves(state, input, saveTargets);
      }
      const requestId = requestIdFor(state, "save-roll");
      const accepted = getResolutionResponse(state, {
        requestId,
        type: RESOLUTION_REQUEST_TYPES.ROLL
      });
      if ( accepted ) {
        const rollRequest = rollRequestFromAcceptedResponse(accepted, () => saveRollRequestForState(state, input,
          {mode: firstRollMode(input.save?.rollModeCancelledByTarget?.[rollModeTargetKey(firstRollTarget(input))])}));
        return recordedD20(state, input, "save", accepted, rollRequest);
      }

      if ( !input.save || hasSaveRollInput(input.save, input) ) {
        return continueResolutionStage({
          state: updateResolutionState(state, {input})
        });
      }

      const before = saveRollModeCancels(state, input, [firstRollTarget(input)]);
      if ( before.wait ) return before.wait;
      const cancelled = before.input.save.rollModeCancelledByTarget?.[rollModeTargetKey(firstRollTarget(input))];
      const rollRequest = saveRollRequestForState(state, before.input, {mode: firstRollMode(cancelled)});
      return waitResolutionStage({
        state: updateResolutionState(state, {
          ...((cancelled || situated.changes) ? {input: before.input} : {}),
          rollRequests: appendRollRequest(state.rollRequests, rollRequest)
        }),
        request: saveRollResolutionRequest(state, input, rollRequest, input.targets ?? []),
        reason: "Saving throw result is required before action resolution can continue."
      });
    }
  });
}

/** The request for a saving throw of `targets`, naming its ability and the Action it is against (`cause`). */
function saveRollResolutionRequest(state, input, rollRequest, targets) {
  return rollResolutionRequest(state, rollRequest, {stageId: ACTION_PIPELINE_STAGE_IDS.SAVE_ROLL, rollKind: "save",
    payload: {save: input.save, targets, targeting: input.targeting ?? null, ability: rollRequest.metadata?.saveKey ?? null,
      ...(input.save?.check ? {check: true} : {}),
      cause: state.actionDefinition?.label ?? null}});
}

/**
 * Each selected target rolls its own save, routed to its own controller, one request after another. The
 * first keeps the single-target id (`save-roll`); each roll is recorded under the target's id and handed to
 * that target's context by the outcome stage.
 */
function requestPerTargetSaves(state, input, targets) {
  // Each roll-mode offer is decided before any save is asked for.
  const before = saveRollModeCancels(state, input, targets);
  if ( before.wait ) return before.wait;
  input = before.input;
  let current = state;
  let save = {...input.save, rollsByTarget: {...(input.save.rollsByTarget ?? {})}};
  // Every missing save is asked for at once: players roll side by side, and the GM gets the monsters' together.
  const waiting = [];
  for ( const [index, target] of targets.entries() ) {
    const key = saveTargetKey(target);
    if ( save.rollsByTarget[key] ) continue;
    const suffix = index === 0 ? "save-roll" : `save-roll:${index + 1}`;
    const requestId = requestIdFor(current, suffix);
    const accepted = getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.ROLL});
    const mode = firstRollMode(save.rollModeCancelledByTarget?.[rollModeTargetKey(target)]);
    const rollRequest = accepted
      ? rollRequestFromAcceptedResponse(accepted, () => saveRollRequestForState(current, input, {target, suffix, mode}))
      : saveRollRequestForState(current, input, {target, suffix, mode});
    if ( !accepted ) {
      current = updateResolutionState(current, {rollRequests: appendRollRequest(current.rollRequests, rollRequest)});
      waiting.push(saveRollResolutionRequest(current, input, rollRequest, [target]));
      continue;
    }
    const {fail, result} = acceptedRoll(current, accepted.response.value, rollRequest);
    if ( fail ) return fail;
    const roll = rollResultToResolverRoll(result);
    save = {...save, rollsByTarget: {...save.rollsByTarget, [key]: roll}};
    current = updateResolutionState(current, {input: {...input, save},
      ...rollRecorded(current, rollRequest, result, {type: "save-roll", roll, targetKey: key})});
  }
  if ( waiting.length ) return waitResolutionStage({
    state: updateResolutionState(current, {input: {...input, save}}),
    requests: waiting,
    reason: "Saving throw results are required before action resolution can continue."
  });
  return continueResolutionStage({state: current, data: {saveRollCount: targets.length}});
}

function selectedSaveTargets(state, input) {
  const contexts = state.results?.targetResolution?.targetContexts;
  const selected = contexts?.length ? contexts.filter(context => (context.selected !== false) && !context.excluded)
    .map(context => context.target ?? context) : normalizeArray(input.targets);
  const refs = savingRefs(state, input);
  return refs ? selected.filter(target => sameTargetRefs(targetLookupRefs(target), refs)) : selected;
}

/**
 * The refs of those a save is for, or null for every target: only some drew it (withDrawnParts: `save.targetRefs`), or with
 * `save.onHit` only those its Action's attack hit roll it.
 */
function savingRefs(state, input) {
  const drew = Array.isArray(input.save?.targetRefs) ? input.save.targetRefs : null;
  const attacked = state.actionDefinition?.save?.onHit ? state.results?.attackResolution : null;
  if ( !attacked ) return drew;
  const hit = normalizeArray(attacked.hits).flatMap(entry => targetLookupRefs(entry.target));
  return drew ? drew.filter(ref => hit.includes(ref)) : hit;
}

/** Whether an Action's `save.onHit` has nobody to roll it: its attack missed them all. */
const savesForNobody = (state, input) => Boolean(input.save && state.actionDefinition?.save?.onHit && state.results?.attackResolution && !savingRefs(state, input).length);

/** The Token a target (a ref, a candidate, or a candidate's target) stands for: how the runtime keys per-target data. */
function rollModeTargetKey(target) {
  return String(target?.tokenId ?? target?.target?.tokenId ?? target?.metadata?.foundry?.tokenId ?? target?.id ?? "");
}

/**
 * Heightened Spell (`save.heightened`): one target, its caster's pick (an enemy first) when there are several, has Disadvantage on the
 * save, one more roll-mode source. Careful Spell (`save.careful`: how many): the creatures its caster picks (its allies
 * ticked) succeed automatically (`automatic-success`) and take no damage on a success (evasion). Sculpt Spells
 * (`save.spared`: how many, a value expression over `castLevel`) is the same without a cost, so it asks only when a
 * creature other than its caster and no enemy is among them, and offers only those. One kept from its chooser
 * (`undisclosed`: GM-hidden) is never offered, and each asks as if it were not there: a missing or needless prompt would
 * tell of it. shortcut: whether its caster sees the others is not checked; upgrade when a target's context says so.
 * `{wait}` while asked.
 */
function metamagicSaves(state, input, saveTargets) {
  const save = state.actionDefinition?.save ?? {};
  // A target's check in the save's place (`save.check`) is no save for a Metamagic to change.
  if ( !input.save || input.save.check || !saveTargets.length || (!save.heightened && !save.careful && !save.spared) ) return {input};
  const keyOf = target => rollModeTargetKey(target);
  const shown = saveTargets.filter(target => target?.undisclosed !== true);
  const options = shown.map(target => ({value: keyOf(target), label: target?.name ?? target?.target?.name ?? keyOf(target)}));
  const ask = (id, payload) => {
    const requestId = requestIdFor(state, `metamagic:${id}`);
    const answer = getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
    if ( answer ) return {value: answer.response?.value?.choices?.[id] ?? answer.response?.value};
    return {wait: waitResolutionStage({state: updateResolutionState(state, {input}), request: choiceRequest(state, {id: requestId,
      stageId: ACTION_PIPELINE_STAGE_IDS.SAVE_ROLL, chooser: ROLL_AUTHORITY.SOURCE_CONTROLLER,
      payload: {id, options, ...payload}, title: `WILDPATH.METAMAGIC.${id}`}), reason: "Its caster chooses for its Metamagic."})};
  };
  // Who stands with its caster, and who against it (its source's disposition, as its targets' contexts label them).
  const side = input.source?.disposition ?? state.source?.disposition ?? "friendly";
  const contexts = normalizeArray(state.results?.targetResolution?.targetContexts);
  const sideOf = target => target?.disposition ?? contexts.find(context => keyOf(context?.target ?? context) === keyOf(target))?.target?.disposition
    ?? contexts.find(context => keyOf(context?.target ?? context) === keyOf(target))?.disposition ?? null;
  const against = {friendly: ["hostile", "enemy"], hostile: ["friendly", "ally"], enemy: ["friendly", "ally"]}[side] ?? [];
  let next = input;
  if ( save.heightened ) {
    const chosen = (shown.length < 2) ? {value: keyOf(shown[0] ?? saveTargets[0])}
      : ask("heightened", {type: "select-one", label: "WILDPATH.METAMAGIC.heightened", required: true,
        defaultValue: keyOf(shown.find(target => against.includes(sideOf(target))) ?? shown[0])});
    if ( chosen.wait ) return chosen;
    const key = String(chosen.value ?? "");
    if ( key ) {
      const own = next.save.rollModesByTarget?.[key] ?? next.save.rollMode ?? null;
      const sources = [...(next.save.rollModeSourcesByTarget?.[key] ?? [own].filter(Boolean)), "disadvantage"];
      next = {...next, save: {...next.save, rollModesByTarget: {...(next.save.rollModesByTarget ?? {}), [key]: combineRollModes(sources)},
        rollModeSourcesByTarget: {...(next.save.rollModeSourcesByTarget ?? {}), [key]: sources}}};
    }
  }
  if ( save.careful || save.spared ) {
    const own = target => Boolean(target?.actorId) && (target.actorId === (input.source?.actorId ?? state.source?.actorId));
    const spareable = save.spared ? shown.filter(target => !own(target) && !against.includes(sideOf(target))) : [];
    const castLevel = castLevelOf(state) ?? 0;
    for ( const [id, amount, among] of [["spared", evaluateValueExpression(save.spared, {castLevel}).value, spareable],
      ["careful", save.careful, shown]] ) {
      if ( !save[id] || !among.length ) continue;
      const most = Math.max(1, Number(amount) || 1);
      const allies = among.filter(target => sideOf(target) === side).slice(0, most).map(keyOf);
      const chosen = ask(id, {type: "select-many", label: `WILDPATH.METAMAGIC.${id}`, max: most, defaultValue: allies,
        options: options.filter(option => among.some(target => keyOf(target) === option.value))});
      if ( chosen.wait ) return chosen;
      const keys = normalizeArray(chosen.value).map(String).filter(key => among.some(target => keyOf(target) === key)).slice(0, most);
      if ( keys.length ) next = {...next, save: {...next.save,
        outcomesByTarget: {...(next.save.outcomesByTarget ?? {}), ...Object.fromEntries(keys.map(key => [key, "automatic-success"]))},
        evasionByTarget: {...(next.save.evasionByTarget ?? {}), ...Object.fromEntries(keys.map(key => [key, "evasion"]))}}};
    }
  }
  return {input: next};
}

/**
 * Before a d20 whose creature has rules that count only when its roller says so (`onlyWhen`): each of `asked` whose
 * `situations` (the runtime's, those rules' own texts) are not settled is asked which hold, none ticked. `{wait}` while
 * asked, then `{changes}`: what the chosen ones change of each roll by its key (`services.situationChange`, null for
 * none), or `{}` with nothing to ask. The caller writes the changes to its input, which settles them.
 */
function situationChoices(state, input, services, {stageId, chooser, authority=null, asked}) {
  const open = (typeof services?.situationChange === "function") ? asked.filter(entry => entry.situations?.length) : [];
  if ( !open.length ) return {};
  const id = "situations";
  const answers = open.map(entry => {
    const requestId = requestIdFor(state, `${id}:${entry.key}`);
    return {...entry, requestId, answer: getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE})};
  });
  const waiting = answers.filter(({answer}) => !answer).map(({requestId, situations, name, targets, roll}) => choiceRequest(state, {
    id: requestId, stageId, chooser, authority, title: "WILDPATH.SITUATION.Title",
    payload: {id, type: "select-many", label: "WILDPATH.SITUATION.Ask", labelData: {name: name ?? ""},
      options: situations.map(situation => ({value: situation, label: situation})), defaultValue: [], targets, roll}}));
  if ( waiting.length ) return {wait: waitResolutionStage({state: updateResolutionState(state, {input}), requests: waiting,
    reason: "A creature's roller says which of its rules' situations hold."})};
  return {changes: Object.fromEntries(answers.map(({key, situations, skill, answer}) => {
    const value = answer.response?.value;
    const held = normalizeArray(value?.choices?.[id] ?? (Array.isArray(value) ? value : [])).filter(entry => situations.includes(entry));
    return [key, held.length ? services.situationChange(key, held, {skill}) : null];
  }))};
}

/** The keys a check's bonus is read from, the first that is a number. */
const CHECK_MODIFIER_KEYS = ["checkBonus", "modifierTotal", "totalModifier", "modifier", "bonus"];

/** A check's input with what its situations change (`change`), settled so it is never asked again (a reroll keeps it). */
function withCheckChange(check, change) {
  if ( !change ) return {...check, situations: null};
  const key = CHECK_MODIFIER_KEYS.find(entry => finiteNumber(check[entry]) != null) ?? "modifier";
  const sources = [...(check.rollModeSources ?? [check.rollMode].filter(Boolean)), ...change.rollModeSources];
  return {...check, situations: null, [key]: (finiteNumber(check[key]) ?? 0) + change.modifier, dice: [...(check.dice ?? []), ...change.dice],
    rollModeSources: sources, rollMode: combineRollModes(sources), naturalMinimum: change.naturalMinimum, totalMinimum: change.totalMinimum,
    ...(change.breakdown ? {breakdown: change.breakdown} : {}), ...(change.outcome ? {outcome: change.outcome} : {})};
}

/** A save's input with what each saver's situations change (`changes`, by Token), as withCheckChange. */
function withSaveChanges(save, changes) {
  const next = {...save, situationsByTarget: null};
  const put = (map, key, value) => { next[map] = {...(next[map] ?? {}), [key]: value}; };
  for ( const [key, change] of Object.entries(changes) ) {
    if ( !change ) continue;
    const own = save.rollModesByTarget?.[key] ?? save.rollMode ?? null;
    const sources = [...(save.rollModeSourcesByTarget?.[key] ?? [own].filter(Boolean)), ...change.rollModeSources];
    put("rollModeSourcesByTarget", key, sources);
    put("rollModesByTarget", key, combineRollModes(sources));
    put("modifiersByTarget", key, (finiteNumber(save.modifiersByTarget?.[key]) ?? 0) + change.modifier);
    if ( change.dice.length ) put("diceByTarget", key, [...(save.diceByTarget?.[key] ?? []), ...change.dice]);
    if ( change.naturalMinimum ) put("naturalMinimumByTarget", key, change.naturalMinimum);
    if ( change.totalMinimum ) put("totalMinimumByTarget", key, change.totalMinimum);
    if ( change.breakdown ) put("breakdownByTarget", key, change.breakdown);
    if ( change.outcome ) put("outcomesByTarget", key, change.outcome);
    if ( change.evasion ) put("evasionByTarget", key, change.evasion);
  }
  return next;
}

/**
 * Target contexts with the outcome the runtime forced on them (keyed by Token) added as an override: its type, or the
 * override itself (`{type: "succeed-instead", name}`: what made it succeed).
 */
function withOutcomeOverrides(entries, outcomesByTarget) {
  if ( !outcomesByTarget ) return entries;
  return normalizeArray(entries).map(entry => {
    const outcome = outcomesByTarget[rollModeTargetKey(entry?.target ?? entry)];
    return outcome ? {...entry, overrides: [...(entry?.overrides ?? []),
      ...[outcome].flat().map(each => ((typeof each === "object") ? each : {type: each}))]} : entry;
  });
}

/**
 * Target contexts with the runtime's bonuses for each of them (keyed by Token) added as overrides: to the attack roll
 * against it (`bonusByTarget`: high ground) and to its defense (`defenseBonusByTarget`: its cover's +2 or +5 AC).
 */
function withAttackBonuses(entries, {bonusByTarget=null, defenseBonusByTarget=null}={}) {
  if ( !bonusByTarget && !defenseBonusByTarget ) return entries;
  return normalizeArray(entries).map(entry => {
    const key = rollModeTargetKey(entry?.target ?? entry);
    const added = [["attack-bonus", bonusByTarget], ["defense-bonus", defenseBonusByTarget]]
      .map(([type, byTarget]) => ({type, value: Number(byTarget?.[key]) || 0})).filter(override => override.value);
    return added.length ? {...entry, overrides: [...(entry?.overrides ?? []), ...added]} : entry;
  });
}

/**
 * Legendary Resistance: the failing targets that may succeed instead (`save.legendaryByTarget`, by Token, from the
 * runtime) and do: at once when their policy is `always`, else when their controller chooses to. Waits for the first
 * unanswered choice; each is asked once, of the target's own controller.
 */
function legendaryResistanceChoices(state, input, saveResolution) {
  const byTarget = input.save.legendaryByTarget ?? {};
  const chosen = [];
  for ( const failure of saveResolution.failures ) {
    const key = rollModeTargetKey(failure.target);
    const entry = byTarget[key];
    if ( !entry?.plan ) continue;
    if ( entry.policy === "always" ) {
      chosen.push(key);
      continue;
    }
    const requestId = requestIdFor(state, `legendary-resistance:${key}`);
    const accepted = getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
    if ( !accepted ) return {chosen, wait: waitResolutionStage({
      state: updateResolutionState(state, {input}),
      request: choiceRequest(state, {
        id: requestId,
        stageId: ACTION_PIPELINE_STAGE_IDS.SAVE_OUTCOME,
        chooser: ROLL_AUTHORITY.TARGET_CONTROLLER,
        title: "WILDPATH.LEGENDARY.Title",
        payload: {id: "legendary-resistance", label: entry.label ?? "WILDPATH.LEGENDARY.Title",
          options: [{value: "use", label: "WILDPATH.LEGENDARY.Use"}, {value: "decline", label: "WILDPATH.LEGENDARY.Decline"}],
          defaultValue: "use", targets: [failure.targetContext?.target ?? failure.target]}
      }),
      reason: "A creature that failed its save may choose to succeed instead."
    })};
    const value = accepted.response?.value;
    if ( (value?.choices?.["legendary-resistance"] ?? value) === "use" ) chosen.push(key);
  }
  return {chosen};
}

/**
 * Heroic Inspiration (BG3, G8) once a d20 has resolved. `offer` comes from the runtime:
 * - a player character's own point (`own`), offered only when the roll `failed`;
 * - a monster's roll, rerolled with any player character's point, the GM choosing (`gm`).
 * It asks a choice, then waits for the new roll (a fresh request id, `<kind>-roll:reroll:<key>`). It returns
 * `{roll, rollRequest, rollResult, payment}` (the payment is the payer's `resourcePayment`), `{wait}` meanwhile,
 * `{fail}` for a bad roll, and `{}` when the roll is kept or nothing is offered.
 */
/**
 * A die added to a failed d20 test (2024 Bardic Inspiration: "roll the Bardic Inspiration die and add the number
 * rolled"): its roller rolls it, and the test's total grows by it. Paid by the option's `payment` (ending the effect
 * that gave the die). Returns what inspirationReroll returns.
 */
function addedDie(state, input, {option, key, stageId, rollKind, makeRollRequest, targets, original}) {
  const base = makeRollRequest(`${rollKind}-roll:added:${key}`);
  const faces = Number(option.addDice.faces) || 6;
  const number = Number(option.addDice.number) || 1;
  // Only its highest die counts (`keep: "highest"`: Mirror Image's d6 for each duplicate).
  const highest = option.addDice.keep === "highest";
  const modifiers = [...diceRerollModifiers(option.addDice), ...(highest ? ["kh"] : [])];
  // A number added with its dice (`plus`), one amount on the card.
  const plus = Number(option.addDice.plus) || 0;
  const rollRequest = createDamageRollRequest({id: base.id, resolutionId: state.id, type: ROLL_TYPES.CUSTOM,
    formula: `${number}d${faces}${modifiers.join("")}${plus > 0 ? "+" : ""}${plus || ""}`,
    definition: {dice: [{number, faces, ...(modifiers.length ? {modifiers} : {})}], ...(plus ? {modifierTotal: plus} : {})}, source: base.source, target: base.target, chooser: base.chooser, authority: base.authority,
    metadata: {...(base.metadata ?? {}), rollKind: `${rollKind}-added-die`}});
  const accepted = getResolutionResponse(state, {requestId: rollRequest.id, type: RESOLUTION_REQUEST_TYPES.ROLL});
  if ( !accepted ) return {wait: waitResolutionStage({
    state: updateResolutionState(state, {input, rollRequests: appendRollRequest(state.rollRequests, rollRequest)}),
    request: rollResolutionRequest(state, rollRequest, {stageId, rollKind: `${rollKind}-added-die`, payload: {targets}}),
    reason: "The added die is required before action resolution can continue."
  })};
  const request = rollRequestFromAcceptedResponse(accepted, () => rollRequest);
  const {fail, result} = acceptedRoll(state, accepted.response.value, request);
  if ( fail ) return {fail};
  // A foe's dice are taken off its roll instead (`subtract`: Boon of Fate's penalty).
  const subtract = option.addDice.subtract === true;
  const added = (subtract ? -1 : 1) * (Number(result.total) || 0);
  const roll = {...(original ?? {}), total: (Number(original?.total) || 0) + added,
    modifiers: [...(original?.modifiers ?? []), {id: "added-die", value: added, label: option.label ?? null}]};
  // Paid by ending the effect that gave the die (Bardic Inspiration), or from a pool (Tactical Mind's Second Wind), which
  // it keeps when the test still fails (`refundOnFail`).
  return {roll, rollRequest: request,
    rollResult: rollResultRow(request, result, {type: `${rollKind}-added-die`, roll, reroll: true, targetKey: key, ...addedByOf(option),
      ...(subtract ? {subtracted: true} : {})}),
    payment: option.payment ?? optionPayment(option, testKind(input, rollKind), (Number(result.total) || 0) - plus),
    refundOnFail: option.refundOnFail === true};
}

/**
 * What an option taken costs its payer. A test offer's plan says what test it changed and what its own dice rolled
 * (`offer: {test, rolled}`), which its payer's `pool.changed` tells.
 */
const optionPayment = (option, test=null, rolled=null) => (option.plan ? {type: "resourcePayment", resolver: "ResourceResolver",
  plan: (test && option.offer) ? {...option.plan, offer: {test, rolled}} : option.plan, payerRef: option.payerRef} : null);

/** The offer that changed a test (`addedBy`: Precision Attack's die, a foe's success made to fail), so its card row is named by it. */
const addedByOf = option => ((typeof option?.name === "string") && option.name.trim() ? {addedBy: option.name} : {});

/**
 * Its damage without the extra damage of the effect a die added to its roll just spent (`metadata.effectId`): Inspiring
 * Help's die goes on the attack roll or on its damage, never both.
 */
function withoutSpentEffect(input, payment) {
  const spent = (payment?.type === "conditionEffect") ? payment.existingEffectId : null;
  if ( !spent || !input.damage ) return input;
  const kept = list => list.filter(component => component?.metadata?.effectId !== spent);
  return {...input, damage: {...input.damage, ...(Array.isArray(input.damage.components) ? {components: kept(input.damage.components)} : {}),
    ...(Array.isArray(input.damage.extraComponents) ? {extraComponents: kept(input.damage.extraComponents)} : {})}};
}

/**
 * What a payment (or an option's) spends, per payer: `${payerRef}:${path}` for each path its plan updates, and
 * `effect:${id}` for an effect it deletes (an added die's `payment`: Bardic Inspiration is spent once).
 */
function spentPaths(entry={}) {
  const {payerRef=null, plan=null} = entry;
  const deleted = entry.payment ?? entry;
  const effectId = ((deleted?.type === "conditionEffect") && (deleted.action === "delete")) ? deleted.existingEffectId : null;
  return [...Object.keys(plan?.updates ?? {}).map(path => `${payerRef}:${path}`), ...(effectId ? [`effect:${effectId}`] : [])];
}

/** Whether a payment's path holds what is spent (an Action, a Reaction, movement: it counts up from 0), not what is left. */
const countsSpent = path => path.endsWith(".spent");

/**
 * What a resolution used up, as spentPaths names it: each pool or resource its plans leave at 0, each counted resource
 * (countsSpent) they spend of, each mark they set and each effect they delete, its own cost included, and what was used up
 * around it (`metadata.spent`). A reaction starts with its parent's and hands its own back once committed, as each plans its
 * payments apart: the same Heroic Inspiration offered in both would fail the later commit.
 * shortcut: a pool left above 0 is not compared with what the other needs, so a cost above 1, or a third spend around one
 * hit, can still fail the later commit, and a creature with two Reactions is not offered its second around one hit; upgrade
 * to a running balance when play needs it.
 */
export function usedUp(state) {
  if ( !state ) return [];
  const input = state.input ?? {};
  const own = state.source?.actorRef ?? null;
  const cost = state.actionDefinition && input.actorSystem
    ? actionPayment(state, input, state.actionContext?.action, input.policies ?? {}).mutationPlan : null;
  const plans = [...normalizeArray(state.results?.actionResult?.mutationPlans), ...rollModeCancelPayments(input), ...(cost ? [{plan: cost}] : [])]
    .filter(entry => (entry?.type !== "durabilityDamage") && (entry?.type !== "durabilityHealing"))
    .map(entry => {
      const kept = new Set((entry.plan?.payments ?? []).filter(({path, from, to}) => (countsSpent(path) ? !(Number(to) > Number(from))
        : (Number(to) > 0))).map(payment => payment.path));
      const updates = Object.fromEntries(Object.entries(entry.plan?.updates ?? {}).filter(([path]) => !kept.has(path)));
      return {...entry, payerRef: entry.payerRef ?? own, plan: {updates}};
    });
  return uniqueStrings([...(state.metadata?.spent ?? []), ...plans.flatMap(spentPaths)]);
}

/** Whether an option spends what was used up around this resolution (`metadata.spent`: usedUp). */
const spentAround = (state, option) => spentPaths(option).some(path => state.metadata?.spent?.includes(path));

/**
 * Whether an option its Action's own creature pays leaves enough for the Action's cost, which is paid last: with 2
 * Sorcery Points, Quickened Spell's 2 leave none for Seeking Spell.
 */
function paysBesideAction(state, input, {payerRef=null, plan=null}) {
  if ( !plan?.payments?.length || !payerRef || (payerRef !== state.source?.actorRef) ) return true;
  const own = actionPayment(state, input, state.actionContext?.action, input.policies ?? {}).mutationPlan?.payments ?? [];
  return plan.payments.every(({path, from, to, actorResourceId}) => own.filter(cost => cost.path === path).every(cost => (countsSpent(path)
    ? ((to - from + cost.to - cost.from) <= input.actorSystem.resources[actorResourceId].value) : ((to - (cost.from - cost.to)) >= 0))));
}

/** The kind of test a roll is: a save its target makes as an ability check (`save.check`) is a check. */
const testKind = (input, rollKind) => (((rollKind === "save") && input?.save?.check) ? "check" : rollKind);

/**
 * The roll an option leaves, its dice at their highest (lowest for a foe's, taken off): a number added, or the d20 turned
 * into another. Null when what it does isn't told by a number (a reroll, a success instead).
 */
function rollWithOption(option, original) {
  const total = Number(original?.total) || 0;
  const changed = (value, id, d20={}) => ({...(original ?? {}), ...d20, total: total + value,
    modifiers: [...(original?.modifiers ?? []), {id, value, label: option.label ?? null}]});
  if ( option.addDice ) {
    const {number, faces, plus, subtract} = option.addDice;
    return changed((subtract ? -1 : 1) * (((Number(number) || 1) * (Number(faces) || 6)) + (Number(plus) || 0)), "added-die");
  }
  if ( (option.addFlat != null) && Number.isFinite(Number(option.addFlat)) ) return changed(Number(option.addFlat), "added");
  if ( !(Number(option.setNatural) > 0) ) return null;
  const natural = Number(option.setNatural);
  // Its total counted the d20 at its floor (Trance of Order), and counts the new one at it too.
  const floor = Number(original?.naturalMinimum) || 0;
  const before = Math.max(Number(original?.natural ?? original?.die) || 0, floor);
  return changed(Math.max(natural, floor) - before, "set-natural", {natural, die: natural, d20: natural});
}

/**
 * The options that could change the test, as the reaction policy "When it matters" (reactionMatters): `judge` says what a
 * roll comes to, and one whose number leaves that as it is (Bardic Inspiration's highest face still short of the DC) isn't
 * asked about. One for any result of a check (`anyResult`: Ambush) is, as a check's total may be read for more than its DC.
 * Options of one `group` (how many charges, which foretelling roll) stay together while one of them could.
 */
function optionsThatMatter(options, original, judge, test) {
  if ( !judge ) return options;
  const now = judge(original);
  // Not judged (no such result): nothing is known to change nothing.
  if ( !now ) return options;
  const groupOf = option => option.group ?? option.value;
  const matter = new Set(options.filter(option => {
    const roll = rollWithOption(option, original);
    return !roll || (option.anyResult && (test === "check")) || (judge(roll) !== now);
  }).map(groupOf));
  return options.filter(option => matter.has(groupOf(option)));
}

function inspirationReroll(state, input, {offer: offered, failed, key, stageId, rollKind, makeRollRequest, targets=[], roll: original=null,
  id="heroic-inspiration", judged=null, automatic=false, critical=false, naturalCritical=false, paid=new Set(), judge=null}) {
  const test = testKind(input, rollKind);
  // An option only for one natural (Halfling Luck's 1) is offered only when the d20 shows it.
  const natural = Number(original?.natural ?? original?.die) || 0;
  // A creature's own options (its own offer's, or `failedOnly` beside a monster offer) only when the roll failed; a foe's
  // (`succeededOnly`) only on a rolled success; one for any result (`anyResult`: Ambush) whatever it shows. A critical hit
  // made normal only on one (`criticalOnly`), dice or a number taken off never from a natural one's (it hits anyway). An option
  // spending what its payer already spent in this stage (`paid`: the same pool or its Reaction) is not asked again, nor one
  // the Action's own cost leaves too little for (paysBesideAction).
  // An automatic result rolled no d20 to change: only success instead (`succeed`) helps.
  const offer = offered ? {...offered, options: (offered.options ?? []).filter(option => (!automatic || option.succeed) && (!(Number(option.natural) > 0)
    || (Number(option.natural) === natural)) && (option.succeededOnly ? (!failed && !automatic)
      : (failed || option.anyResult || !(option.failedOnly || offered.own)))
    && (!option.criticalOnly || critical) && !((option.addDice?.subtract || (option.succeededOnly && (Number(option.addFlat) < 0))) && naturalCritical) && !spentPaths(option).some(path => paid.has(path))
    && !spentAround(state, option) && paysBesideAction(state, input, option))}
    : offered;
  if ( offer ) offer.options = optionsThatMatter(offer.options, original, judge, test);
  if ( !offer?.options?.length ) return {};
  // Each decider is asked in turn, and the first option taken is used: the offer's chooser for its own options, then
  // each ally for the options it pays for (`option.authority`: its controller, else the GM; owner's decision, 2026-10-30).
  let option = null;
  for ( const [round, decider] of offerDeciders(offer).entries() ) {
    const choiceId = requestIdFor(state, round ? `${id}:${key}:${round}` : `${id}:${key}`);
    const chosen = getResolutionResponse(state, {requestId: choiceId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
    // The roller's own options ask what its roll came to, with its numbers; an ally's ask in its own words.
    const outcome = decider.own ? testOutcome(state, offer, {rollKind: test, failed, judged, roll: original,
      gm: (decider.authority?.kind ?? decider.chooser) === ROLL_AUTHORITY.GM}) : null;
    if ( !chosen ) return {wait: waitResolutionStage({
      state: updateResolutionState(state, {input}),
      request: choiceRequest(state, {
        id: choiceId,
        stageId,
        chooser: decider.chooser,
        // Named users (a Diviner's player, else the GM: Portent; an ally's), or the chooser's kind.
        authority: decider.authority,
        payload: {id, label: outcome?.label ?? decider.label ?? offer.label ?? "WILDPATH.INSPIRATION.Title",
          ...(outcome ? {labelData: outcome.labelData} : {}),
          options:[...decider.options.map(entry => ({value: entry.value, label: entry.label})),
            {value: "keep", label: "WILDPATH.INSPIRATION.Keep"}],
          defaultValue: "keep", targets},
        // The offer's own title (Portent), else the one every option asked shares (`option.title`: Heroic Inspiration
        // alone), else a neutral one for any mix (Precision Attack beside Guided Strike).
        title: offer.title ?? (decider.options.every(entry => entry.title && (entry.title === decider.options[0].title))
          ? decider.options[0].title : "WILDPATH.INSPIRATION.OfferTitle")
      }),
      reason: "A d20 may be rerolled with Heroic Inspiration."
    })};
    const value = chosen.response?.value;
    option = decider.options.find(entry => entry.value === (value?.choices?.[id] ?? value)) ?? null;
    if ( option ) break;
  }
  if ( !option ) return {};
  // Ring of Evasion: the failed save succeeds instead (`succeed`), with no roll; the save stage keeps it as an override.
  if ( option.succeed ) return {succeed: true, name: option.name ?? null,
    payment: optionPayment(option, test)};
  // Bardic Inspiration adds a die to the roll instead of rolling it again.
  if ( option.addDice ) return addedDie(state, input, {option, key, stageId, rollKind, makeRollRequest, targets, original});
  // Flash of Genius adds a number to the roll (`addFlat`): its natural stays, so it is no critical.
  if ( Number.isFinite(Number(option.addFlat)) && (option.addFlat != null) ) {
    const added = Number(option.addFlat);
    const roll = rollWithOption(option, original);
    return {roll, rollResult: {requestId: null, type: `${rollKind}-added`, roll, reroll: true, targetKey: key, added,
      ...addedByOf(option), ...((added < 0) ? {subtracted: true} : {})},
      payment: optionPayment(option, test)};
  }
  // Peerless Aim (Boon of Combat Prowess): the miss hits instead (`forceHit`); its d20 stays, so it is no critical hit.
  // Guardian Emblem: a critical hit is a normal hit instead (`uncritical`), its d20 kept.
  // A foe's success fails instead (`fail`), whatever its d20 shows.
  if ( option.forceHit || option.uncritical || option.fail ) {
    const mark = option.forceHit ? {forcedHit: true} : option.fail ? {forcedFail: true} : {notCritical: true};
    const roll = {...(original ?? {}), metadata: {...(original?.metadata ?? {}), ...mark}};
    return {roll, rollResult: {requestId: null, type: `${rollKind}-${option.forceHit ? "forced-hit" : option.fail ? "forced-fail" : "uncritical"}`, roll, reroll: true, targetKey: key, ...addedByOf(option)},
      payment: optionPayment(option, test)};
  }
  // Stroke of Luck turns the d20 into a 20 (`setNatural`): a natural 20, so an attack's is a critical hit.
  if ( Number(option.setNatural) > 0 ) {
    const roll = rollWithOption(option, original);
    return {roll, rollResult: {requestId: null, type: `${rollKind}-set-natural`, roll, reroll: true, targetKey: key, ...addedByOf(option),
      // The foretelling roll used (Portent): one Diviner uses one die per resolution.
      ...(option.portent ? {portent: option.portent} : {})},
      payment: optionPayment(option, test)};
  }
  // A reroll may add a bonus (Indomitable: its fighter level), or have its own roll mode (Countercharm: Advantage).
  const rollRequest = makeRollRequest(`${rollKind}-roll:reroll:${key}`, Number(option.bonus) || 0, option.rollMode ?? null);
  const accepted = getResolutionResponse(state, {requestId: rollRequest.id, type: RESOLUTION_REQUEST_TYPES.ROLL});
  if ( !accepted ) return {wait: waitResolutionStage({
    state: updateResolutionState(state, {input, rollRequests: appendRollRequest(state.rollRequests, rollRequest)}),
    request: rollResolutionRequest(state, rollRequest, {stageId, rollKind, payload: {targets}}),
    reason: "The rerolled d20 is required before action resolution can continue."
  })};
  const request = rollRequestFromAcceptedResponse(accepted, () => rollRequest);
  const {fail, result} = acceptedRoll(state, accepted.response.value, request);
  if ( fail ) return {fail};
  const roll = rollResultToResolverRoll(result);
  return {roll, rollRequest: request,
    // Its card row tells what the roll was before, and by what (`rerolledBy`: a name, or Heroic Inspiration's lang key;
    // `rerolledTold`: as players may read it).
    rollResult: rollResultRow(request, result, {type: `${rollKind}-roll`, roll, reroll: true, targetKey: key,
      rerolledBy: option.name || option.title || "WILDPATH.REASONS.Other", ...(option.told ? {rerolledTold: option.told} : {})}),
    payment: optionPayment(option, test)};
}

/**
 * Who decides an offer's options, in the order they are asked: its chooser for the options with no `authority` of
 * their own, then each distinct `option.authority` (an ally's controller) for its options. Deciders with none are left out.
 */
function offerDeciders(offer) {
  const own = {own: true, chooser: offer.chooser, authority: offer.authority ?? null, options: [], label: null};
  const others = new Map();
  for ( const option of offer.options ) {
    if ( !option.authority ) {
      own.options.push(option);
      // The creature's own options beside the players' monster offer (`offerLabel`): the question says its roll failed,
      // whatever else is offered with them, not the players' Heroic Inspiration question.
      own.label ??= option.offerLabel ?? null;
      continue;
    }
    const key = JSON.stringify(option.authority);
    // An ally is asked in its own words (`offerLabel`), not the question of the offer it joins.
    if ( !others.has(key) ) others.set(key, {chooser: option.authority.kind, authority: option.authority, options: [],
      label: option.offerLabel ?? null});
    others.get(key).options.push(option);
  }
  return [own, ...others.values()].filter(decider => decider.options.length);
}

/**
 * Before the d20 (Q72): a roll's roll-mode offer (`offer`, the runtime's withRollModeOffers: 2024 Restore Balance), asked
 * only when the roll's `mode` is Advantage or Disadvantage (the owner's answer: either, whoever rolls), each decider in
 * turn (offerDeciders), never for what its payer already spent (`paid`, an earlier stage's cancel included: one Reaction
 * cancels once per Action). A cancel taken makes this d20 roll normally; a reroll of it keeps the roll's own mode
 * (its caller passes the normal mode to the first request only). Its record (`{mode, name, payment}`) goes on the roll's
 * input, so the payment stage pays it. Returns `{wait}` while asked, `{cancelled}` once one is taken, else `{}`. The
 * answers are read again on each run, in the same order.
 * An option that adds a mode (`add`: Lucky, Storm Rune) is one more source beside the roll's own `sources` (combined
 * source for source), offered on any roll whose mode it would change; its record's `rolled` is the mode this d20 is
 * requested with (firstRollMode). Each later decider is still asked while one of its options would change the mode as
 * the earlier answers left it (a foe's Lucky after its attacker's own), each one taken after the first kept in `more`.
 * One that `counters` is offered only while the roll has the opposite mode.
 * A decider's only open option set to Always (`always`) is taken without asking; where the asker pays as it answers
 * (`asks`, a sheet roll), it is told so instead (`automatic`). `roll` says which roll it is, for the prompt's title.
 */
function rollModeCancel(state, input, {offer, mode, sources=null, forgone=[], key, stageId, targets=[], paid=new Set(), asks=false, roll=null}) {
  const cancels = normalizeRollMode(mode);
  // What the d20 would roll with now (`now`, from `base`'s sources): each option taken changes it for the deciders after.
  let now = cancels;
  let base = normalizeArray(sources ?? [mode].filter(Boolean));
  const spent = new Set(paid);
  const rolledWith = option => (option.add ? combineRollModes([...base, option.add]) : ROLL_MODES.NORMAL);
  // A mode a rider forwent on this roll (Brutal Strike's Advantage) is not added back to it.
  const refused = new Set(normalizeArray(forgone).map(normalizeRollMode));
  const open = option => (option.add ? ((rolledWith(option) !== now) && !refused.has(normalizeRollMode(option.add))
    && (!option.counters || ((now !== ROLL_MODES.NORMAL) && (now !== normalizeRollMode(option.add)))))
    : [ROLL_MODES.ADVANTAGE, ROLL_MODES.DISADVANTAGE].includes(now))
    && !spentPaths(option).some(path => spent.has(path)) && !spentAround(state, option) && paysBesideAction(state, input, option);
  // Every decider, one with nothing to change yet too: an earlier answer may give the roll the mode its cancel answers.
  const options = normalizeArray(offer?.options);
  if ( !options.some(open) ) return {};
  const id = "roll-mode-offer";
  const taken = [];
  for ( const [round, entry] of offerDeciders({...offer, options}).entries() ) {
    // A later decider (a foe's Lucky after its attacker's) is asked about the roll as the earlier answers left it.
    const decider = {...entry, options: entry.options.filter(open)};
    if ( !decider.options.length ) continue;
    const modal = (now === ROLL_MODES.ADVANTAGE) || (now === ROLL_MODES.DISADVANTAGE);
    const choiceId = requestIdFor(state, round ? `${id}:${key}:${round}` : `${id}:${key}`);
    const automatic = ((decider.options.length === 1) && decider.options[0].always) ? decider.options[0].value : null;
    const chosen = getResolutionResponse(state, {requestId: choiceId, type: RESOLUTION_REQUEST_TYPES.CHOICE})
      ?? ((automatic && !asks) ? {response: {value: automatic}} : null);
    if ( !chosen ) return {wait: waitResolutionStage({
      state: updateResolutionState(state, {input}),
      request: choiceRequest(state, {id: choiceId, stageId, chooser: decider.chooser, authority: decider.authority,
        title: "WILDPATH.ROLLMODEOFFER.Title",
        payload: {id, ...(automatic ? {automatic} : {}), label: `WILDPATH.ROLLMODEOFFER.${modal ? ((now === ROLL_MODES.ADVANTAGE) ? "Advantage" : "Disadvantage") : "Normal"}`,
          labelData: {name: offer.rollerName ?? ""},
          options: [...decider.options.map(entry => ({value: entry.value, label: entry.label})),
            {value: "keep", label: "WILDPATH.ROLLMODEOFFER.Keep"}],
          defaultValue: "keep", targets, ...(roll ? {roll} : {})}}),
      reason: "A d20's Advantage or Disadvantage may be cancelled before it is rolled."
    })};
    const value = chosen.response?.value;
    const option = decider.options.find(entry => entry.value === (value?.choices?.[id] ?? value));
    if ( !option ) continue;
    const payment = optionPayment(option);
    taken.push({name: option.name ?? null, ...(option.add ? {add: option.add} : {}), payment});
    for ( const path of spentPaths(payment ?? {}) ) spent.add(path);
    now = rolledWith(option);
    // A cancel leaves no source behind; an added mode is one more.
    base = option.add ? [...base, option.add] : [];
  }
  if ( !taken.length ) return {};
  // The first taken is the record; any after it (`more`) are paid beside it (rollModeCancelPayments).
  const [first, ...more] = taken;
  return {cancelled: {mode: cancels, ...first, ...(taken.some(entry => entry.add) ? {rolled: now} : {}),
    ...(more.length ? {more} : {})}};
}

/**
 * The roll-mode offer of a d20 outside an Action (a sheet roll), which has no stages to wait in: rollModeCancel run until
 * it asks no more, each request answered by `ask` (an option's value once paid, else "keep"). What the d20 rolls with and
 * what `changed` it, as breakdownOf names them, or null when nothing did.
 */
export async function decideRollModeOffer({id, offer, mode, sources=null, roll=null, ask}) {
  let state = createResolutionState({id});
  for ( ;; ) {
    const {wait, cancelled} = rollModeCancel(state, {}, {offer, mode, sources, key: "sheet", stageId: ACTION_PIPELINE_STAGE_IDS.CHECK_ROLL, asks: true, roll});
    if ( !wait ) {
      return cancelled ? {mode: firstRollMode(cancelled), changed: breakdownOf({}, {mode: firstRollMode(cancelled), cancelled}).breakdown.changed} : null;
    }
    const [request] = wait.requests;
    const value = await ask(request);
    state = {...state, requestResponses: {...state.requestResponses, [request.id]: {request, response: {value}}}};
  }
}

/** The mode a d20 is first requested with after its roll-mode offer (rollModeCancel): normal, or an added mode's. */
function firstRollMode(record) {
  return record ? (record.rolled ?? ROLL_MODES.NORMAL) : null;
}

/**
 * Each saver's roll-mode offer (`save.rollModeOfferByTarget`), decided in turn before any of them rolls, a payer asked
 * once (rollModeCancel). `{wait}`, or `{input}` with what was cancelled (`save.rollModeCancelledByTarget`).
 */
function saveRollModeCancels(state, input, targets) {
  let save = input.save;
  // What the check's or attack's cancel spent counts; the savers' own are added as they are taken.
  const paid = new Set(rollModeCancelPayments({check: input.check, attack: input.attack}).flatMap(spentPaths));
  for ( const target of targets ) {
    const key = rollModeTargetKey(target);
    const before = rollModeCancel(state, input, {offer: save.rollModeOfferByTarget?.[key], mode: saveRollMode(save, key),
      sources: save.rollModeSourcesByTarget?.[key], key: `save:${key}`, stageId: ACTION_PIPELINE_STAGE_IDS.SAVE_ROLL, targets: [target], paid,
      roll: saveAsked(save, key)});
    if ( before.wait ) return before;
    if ( !before.cancelled ) continue;
    save = {...save, rollModeCancelledByTarget: {...(save.rollModeCancelledByTarget ?? {}), [key]: before.cancelled}};
    for ( const path of rollModeCancelPayments({check: {rollModeCancelled: before.cancelled}}).flatMap(spentPaths) ) paid.add(path);
  }
  return {input: (save === input.save) ? input : {...input, save}};
}

/** What its roll-mode offers taken cost (rollModeCancel), each its payer's: on its check, its attack and each saver's. */
function rollModeCancelPayments(input) {
  return [input.check?.rollModeCancelled, input.check?.opponent?.rollModeCancelled, input.attack?.rollModeCancelled, ...Object.values(input.save?.rollModeCancelledByTarget ?? {})]
    .flatMap(entry => [entry, ...(entry?.more ?? [])]).map(entry => entry?.payment).filter(Boolean);
}

/**
 * What a d20 test came to, as its offer's question: "Hero's attack roll of 17 missed." (lang INSPIRATION.Outcome).
 * `judged` is the total it was judged at and, for one target, the AC or DC it met; that number is shown only to the GM,
 * as players never see a creature's AC or a DC. Null (the offer's own words) without the roller's name
 * (`offer.rollerName`, from the runtime), a total, or for a blind roll asked of its player.
 */
function testOutcome(state, offer, {rollKind, failed, judged, roll, gm}) {
  const total = finiteNumber(judged?.total) ?? finiteNumber(roll?.total);
  if ( !offer.rollerName || !["attack", "check", "save", "concentration"].includes(rollKind) || (total == null) ) return null;
  const request = normalizeArray(state.rollRequests).find(entry => entry?.id === roll?.metadata?.rollRequestId);
  if ( !gm && [request?.visibility, roll?.metadata?.rollResult?.metadata?.visibility].includes("blind") ) return null;
  const against = gm ? finiteNumber(judged?.against) : null;
  return {label: `WILDPATH.INSPIRATION.Outcome.${rollKind}.${failed ? "Failed" : "Passed"}${(against == null) ? "" : "Against"}`,
    labelData: {name: offer.rollerName, total, ...((against == null) ? {} : {against})}};
}

/**
 * The total a d20 test was judged at, and the AC or DC it met when it was judged against one creature's. A hit a decoy
 * took (Mirror Image) beat that AC yet missed, so it names no AC.
 */
function judgedTest(results, roll) {
  const one = (results.length === 1) ? results[0] : null;
  return {total: finiteNumber(one?.total ?? one?.roll?.total) ?? finiteNumber(roll?.total),
    against: one?.decoy ? null : finiteNumber(one?.dc?.value ?? one?.defense?.value)};
}

/**
 * 2024 Portent: "You can replace any D20 Test made by you or a creature that you can see with one of these foretelling
 * rolls ... once per turn." By the maintainer's ruling (2026-10-20) it is chosen once the d20 is rolled, replacing it,
 * like Stroke of Luck (`setNatural`). `offer.holders` comes from the runtime (adapters/foundry-v14-portent): each Diviner
 * who may, its unused dice, and who answers for it (`authority`). Each is asked in turn (`portent:<n>:<key>`); one that
 * already used a die in this resolution (or in `used`, filled as it goes) isn't asked again. Returns what
 * inspirationReroll returns; its `rollResult.portent` is the die to spend.
 */
function portentReplace(state, input, {offer, roll, key, stageId, rollKind, targets=[], used=new Set(), judge=null}) {
  const spent = new Set([...used, ...normalizeArray(state.rollResults).map(result => result?.portent?.holderRef).filter(Boolean)]);
  for ( const [index, holder] of normalizeArray(offer?.holders).entries() ) {
    if ( !holder?.dice?.length || spent.has(holder.holderRef) ) continue;
    const result = inspirationReroll(state, input, {id: `portent:${index}`, key, stageId, rollKind, targets, roll, failed: true,
      // Its feature set to Ask asks every time.
      judge: holder.asks ? null : judge,
      makeRollRequest: () => null, offer: {own: false, chooser: holder.authority?.kind ?? ROLL_AUTHORITY.GM, authority: holder.authority,
        label: holder.label ?? "WILDPATH.PORTENT.Title", title: "WILDPATH.PORTENT.Title",
        // Its die is spent by the Diviner in the Action's transaction (`die.plan`).
        options: holder.dice.map(die => ({value: `use:${die.slot}`, label: die.label ?? String(die.value), setNatural: Number(die.value), group: "portent",
          ...(die.plan ? {plan: die.plan, payerRef: holder.holderRef} : {}),
          portent: {holderRef: holder.holderRef, slot: die.slot, value: Number(die.value)}}))}});
    if ( result.wait || result.fail ) return result;
    if ( result.roll ) {
      used.add(holder.holderRef);
      return result;
    }
  }
  return {};
}

/** A resolved stage's state with its Heroic Inspiration rerolls' rolls recorded (only once the stage continues). */
function withRerolls(state, rerolls) {
  if ( !rerolls.length ) return state;
  return updateResolutionState(state, {
    rollRequests: rerolls.reduce((requests, reroll) => (reroll.rollRequest ? appendRollRequest(requests, reroll.rollRequest) : requests),
      state.rollRequests),
    rollResults: [...state.rollResults, ...rerolls.map(reroll => reroll.rollResult)]
  });
}

/** Whose roll a save is: by Token first, since unlinked Tokens of one Actor (a pack of goblins) share its id. */
function saveTargetKey(target) {
  return String(target?.tokenId ?? target?.target?.tokenId ?? target?.id ?? target?.actorRef ?? target?.uuid ?? "");
}

/** The margins at which failing its save does something else ("by 5 or more"): an effect's, or its push's. */
function failedBySteps(state, input) {
  const definition = state.configuration?.effectiveDefinition ?? state.actionDefinition;
  return [...normalizeArray(definition?.effects).map(effect => (effect?.application?.saveOutcomePolicy ?? effect?.saveOutcomePolicy)?.failedBy),
    definition?.push?.failedBy?.by, input.riderPush?.failedBy?.by].map(Number).filter(by => by > 0);
}

/** Hand each target the save it rolled itself (per-target fan-out); others keep the shared roll. */
function withTargetSaveRolls(entries, rollsByTarget) {
  if ( !rollsByTarget ) return entries;
  return normalizeArray(entries).map(entry => {
    const roll = rollsByTarget[saveTargetKey(entry?.target ?? entry)];
    return roll ? {...entry, roll} : entry;
  });
}

function createSaveOutcomeStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.SAVE_OUTCOME,
    run(state) {
      let input = preparedResolverInput(state);
      if ( !input.save ) return continueResolutionStage({
        state: updateResolutionState(state, {input})
      });
      // Nobody saved, so nobody failed: what asks how the save went (its effects) finds an empty answer.
      if ( savesForNobody(state, input) ) return continueResolutionStage({state: updateResolutionState(state, {input,
        results: {...state.results, saveResolution: {ok: true, code: "OK", results: [], successes: [], failures: [], criticals: [], invalid: [], skipped: []}}})});
      const planning = ensureActionPlanningResult(state, input);
      if ( planning.failed ) return planning.failed;
      const {actionContext} = planning;
      let {actionResult} = planning;

      // Evasion (`save.evasionByTarget`) rides along as an override the damage step reads, and so does a failure its
      // creature's own offer turned into a success (`succeeded`, by target: Ring of Evasion), whatever is worked out again.
      const succeeded = {};
      const succeededPayments = [];
      // A save only some creatures drew, or were hit for, skips the rest, as its roll stage does (selectedSaveTargets).
      const refs = savingRefs(state, input);
      const drewSave = entry => !refs || sameTargetRefs(targetLookupRefs(entry?.target ?? entry), refs);
      const contextsFor = rollsByTarget => withOutcomeOverrides(withOutcomeOverrides(withOutcomeOverrides(withTargetSaveRolls(
        normalizeArray(input.save.targetContexts ?? state.results?.targetResolution?.targetContexts)
          .map(entry => drewSave(entry) ? entry : {...entry, selected: false}), rollsByTarget), input.save.outcomesByTarget),
        input.save.evasionByTarget), succeeded);
      let targetContexts = contextsFor(input.save.rollsByTarget);
      const resolveSaves = (contexts, rolls=input.save.rollsByTarget) => resolveSaveTargets({
        roll: input.save.roll,
        targetContexts: contexts,
        targets: withTargetSaveRolls(normalizeArray(input.save.targets ?? (state.results?.targetResolution ? [] : actionContext.targets))
          .filter(drewSave), rolls),
        dc: input.save.dc ?? null,
        dcKey: input.save.dcKey ?? "save",
        saveKey: input.save.saveKey ?? input.save.ability ?? null,
        policy: {...(input.policies?.save ?? {}), ...(input.save.policy ?? {})},
        context: {
          action: actionContext.action,
          source: actionContext.source,
          ...(input.save.context ?? {})
        }
      });
      let saveResolution = resolveSaves(targetContexts);
      // Every wait below stores the input as it was before any reroll, since the resumed stage works them all out again.
      const asked = input;
      // Portent: each target's d20 may be replaced with a foretelling roll, each Diviner's once.
      const rerolls = [];
      const foretelling = new Set();
      // What a save comes to with another roll of its target's: its outcome, and each "failed by 5 or more" it fails by.
      const failedBy = failedBySteps(state, input);
      const judgeOf = target => roll => {
        const key = saveTargetKey(target);
        const rolls = {...(input.save.rollsByTarget ?? {}), [key]: roll};
        const results = resolveSaves(contextsFor(rolls), rolls).results ?? [];
        const result = results.find(entry => saveTargetKey(entry.targetContext?.target ?? entry.target) === key);
        return result?.outcome ? `${result.outcome}:${failedBy.filter(by => result.margin <= -by).length}` : null;
      };
      for ( const result of saveResolution.ok ? [...saveResolution.failures, ...saveResolution.successes] : [] ) {
        // An automatic result rolls no d20 to replace.
        if ( result.automatic ) continue;
        const target = result.targetContext?.target ?? result.target;
        const portent = portentReplace(state, input, {offer: input.save.portentByTarget?.[rollModeTargetKey(result.target)],
          roll: result.roll ?? input.save.rollsByTarget?.[saveTargetKey(target)] ?? null, key: saveTargetKey(target),
          stageId: ACTION_PIPELINE_STAGE_IDS.SAVE_OUTCOME, rollKind: "save", targets: [target], used: foretelling, judge: judgeOf(target)});
        if ( portent.wait || portent.fail ) return portent.wait ?? portent.fail;
        if ( portent.roll ) rerolls.push({...portent, rollKey: saveTargetKey(target)});
      }
      if ( rerolls.length ) {
        input = {...input, save: {...input.save, rollsByTarget: {...(input.save.rollsByTarget ?? {}),
          ...Object.fromEntries(rerolls.map(reroll => [reroll.rollKey, reroll.roll]))}}};
        targetContexts = contextsFor(input.save.rollsByTarget);
        saveResolution = resolveSaves(targetContexts);
      }
      // Heroic Inspiration: a player character's failed save, or a monster's save by the GM's choice, may be rerolled
      // (before Legendary Resistance, which a rerolled failure can still use).
      const foretold = rerolls.length;
      // Each offer's payment was planned from the same snapshot, so one payer spends one pool or Reaction once in this
      // stage (a Bend Luck sorcerer is not asked for a second foe's save on one Fireball); what it pays from elsewhere
      // (its own Heroic Inspiration) is still asked. shortcut: a pool with uses for two is asked once; upgrade to a
      // running balance when a document needs both. What a payer spent cancelling a save's mode before its d20 counts too.
      const paid = new Set(rollModeCancelPayments(input).flatMap(spentPaths));
      for ( const result of saveResolution.ok ? [...saveResolution.failures, ...saveResolution.successes] : [] ) {
        const target = result.targetContext?.target ?? result.target;
        const key = rollModeTargetKey(result.target);
        const reroll = inspirationReroll(state, asked, {offer: input.save.inspirationByTarget?.[key], failed: !result.success, key,
          roll: result.roll ?? input.save.rollsByTarget?.[saveTargetKey(target)] ?? null, judged: judgedTest([result], result.roll),
          automatic: result.automatic === true, paid, judge: judgeOf(target),
          stageId: ACTION_PIPELINE_STAGE_IDS.SAVE_OUTCOME, rollKind: "save", targets: [target],
          makeRollRequest: (suffix, bonus=0, rollMode=null) => saveRollRequestForState(state, input, {target, suffix, bonus, rollMode})});
        if ( reroll.wait || reroll.fail ) return reroll.wait ?? reroll.fail;
        for ( const path of spentPaths(reroll.payment ?? {}) ) paid.add(path);
        if ( reroll.roll ) rerolls.push({...reroll, rollKey: saveTargetKey(target), targetKey: key});
        if ( reroll.succeed ) {
          succeeded[key] = {type: "succeed-instead", name: reroll.name};
          if ( reroll.payment ) succeededPayments.push(reroll.payment);
        }
      }
      if ( (rerolls.length > foretold) || Object.keys(succeeded).length ) {
        input = {...input, save: {...input.save, rollsByTarget: {...(input.save.rollsByTarget ?? {}),
          ...Object.fromEntries(rerolls.slice(foretold).map(reroll => [reroll.rollKey, reroll.roll]))}}};
        targetContexts = contextsFor(input.save.rollsByTarget);
        saveResolution = resolveSaves(targetContexts);
      }
      // A kept die is judged on the roll with it, before Legendary Resistance turns a failure into a success.
      const rolledFailures = saveResolution.failures ?? [];
      // Legendary Resistance: a target that fails may succeed instead, spending a use of its own pool.
      const legendary = saveResolution.ok ? legendaryResistanceChoices(state, asked, saveResolution) : {chosen: []};
      if ( legendary.wait ) return legendary.wait;
      if ( legendary.chosen.length ) {
        saveResolution = resolveSaves(withOutcomeOverrides(targetContexts,
          Object.fromEntries(legendary.chosen.map(key => [key, "succeed-instead"]))));
      }
      if ( !saveResolution.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
          stage: ACTION_RESOLUTION_STAGES.ROLL,
          code: ACTION_RESOLVER_CODES.SAVE_FAILED,
          reason: saveResolution.code,
          data: {saveResolution}
        });
      }

      actionResult = addResolutionStep(actionResult, {
        stage: ACTION_RESOLUTION_STAGES.ROLL,
        // Nobody saved when they made a check instead (`save.check`): test.resolved tells of it.
        events: input.save.check ? [] : saveEvents(actionContext, saveResolution),
        consequences: [{
          type: "saveResolved",
          saveResolution
        }],
        // Each use is paid by the creature that succeeded instead, in the Action's transaction; so is each reroll's point,
        // but for one kept when its save still fails (`refundOnFail`), as a check's and an attack's are.
        mutationPlans: [...legendary.chosen.map(key => ({type: "resourcePayment", resolver: "ResourceResolver",
          plan: input.save.legendaryByTarget[key].plan, payerRef: input.save.legendaryByTarget[key].payerRef})),
          ...rerolls.filter(reroll => !(reroll.refundOnFail && rolledFailures.some(result => rollModeTargetKey(result.target) === reroll.targetKey)))
            .map(reroll => reroll.payment).filter(Boolean), ...succeededPayments],
        data: {saveResolution}
      });

      // Counterspell: a failed save cancels the Action whose declaration it reacted to.
      const countered = (state.actionDefinition?.counters === true) && (saveResolution.failures.length > 0);
      return continueResolutionStage({
        state: withRerolls(stateWithActionResult(state, {
          input,
          actionResult,
          results: {saveResolution, ...(countered ? {parentDirective: counteredDirective(state.actionDefinition)} : {})}
        }), rerolls),
        data: {
          successCount: saveResolution.successes.length,
          failureCount: saveResolution.failures.length
        }
      });
    }
  });
}

function createDamageRollStage() {
  return createComponentRollStage({id: ACTION_PIPELINE_STAGE_IDS.DAMAGE_ROLL, kind: "damage", rollType: ROLL_TYPES.DAMAGE,
    request: "damage-roll"});
}

function createHealingRollStage() {
  return createComponentRollStage({id: ACTION_PIPELINE_STAGE_IDS.HEALING_ROLL, kind: "healing", rollType: ROLL_TYPES.HEALING,
    request: "healing-roll"});
}

/**
 * Rolls each damage or healing component that has no amount yet, one request per component, so each damage type is
 * its own roll (a physical total can be typed per type, and resistance lands on the right part). A component's flat
 * part ("1d8 + 3") rolls with it. Damage also: a critical hit doubles each component's dice, the creature's damage
 * modifier (`damage.modifierTotal`: ability modifier and bonuses) is added once, to the first weapon component or
 * else the first component, and nothing rolls when every attack missed, unless its damage deals some on a miss.
 */
function createComponentRollStage({id, kind, rollType, request}) {
  return createResolutionPipelineStage({
    id,
    run(state, services={}) {
      // Its creature picks who takes it before anything is rolled, so no die is rolled for nobody.
      const retarget = (kind === "damage") ? retargeted(state, services) : null;
      if ( retarget?.stop ) return retarget.stop;
      if ( retarget?.state ) state = retarget.state;
      if ( kind === "damage" ) state = withExtrasOnTheirHits(state);
      const input = preparedResolverInput(state);
      const resolves = kind === "damage" ? input.damage : input.healing;
      if ( !resolves || ((kind === "damage") && attackResolvedAsOnlyMisses(state) && !dealsDamageOnMiss(input.damage)) ) {
        const own = (kind === "damage") ? sourceDamageRolls(state, input, id) : ownHealingRolls(state, services, input, id);
        if ( own?.stop ) return own.stop;
        return continueResolutionStage({state: updateResolutionState(own?.state ?? state, {input: {...input, ...own?.patch}})});
      }
      const fixed = (kind === "damage") ? onlyForSomebody(state, services, withFixedModifier(input.damage)) : withFixedModifier(input[kind]);
      const rolled = rollEachComponent(state, input, {id, kind, rollType, request,
        values: (kind === "damage") ? withCriticalDice(state, input, onlyForHit(fixed, damagedInstances(state, input)[0])) : fixed});
      if ( rolled.stop ) return rolled.stop;
      let {values, state: current} = rolled;
      // Empowered Spell, Piercer's Puncture: its lowest damage dice are rolled again, once all are rolled.
      const empowered = (kind === "damage") ? empoweredReroll(current, input, values, id) : null;
      if ( empowered?.wait || empowered?.fail ) return empowered.wait ?? empowered.fail;
      if ( empowered?.values ) ({values, state: current} = empowered);
      // Sorcerous Burst: each die showing its `explode.on` face rolls one more, once every reroll is done.
      const exploded = (kind === "damage") ? explodedDice(current, input, values, id) : null;
      if ( exploded?.wait || exploded?.fail ) return exploded.wait ?? exploded.fail;
      if ( exploded ) ({values, state: current} = exploded);
      if ( kind === "damage" ) values = lessPenaltyDamage(values);
      // Each further hit of a repeatable attack rolls its own damage (Scorching Ray's second and third rays).
      const more = (kind === "damage") ? instanceHitRolls(current, input, values, {id, rollType}) : null;
      if ( more?.stop ) return more.stop;
      if ( more ) ({values, state: current} = more);
      // Then the damage it deals its own source (Overchannel's backlash), each part its own roll.
      // Its rolled damage kept, so waiting on these doesn't roll it again.
      // So is its healing for its own user (Vampiric Touch's, Consume Life's), after its targets'.
      const own = (kind === "damage") ? sourceDamageRolls(current, {...input, damage: values}, id)
        : ownHealingRolls(current, services, {...input, healing: values}, id);
      if ( own?.stop ) return own.stop;
      return continueResolutionStage({state: updateResolutionState(own?.state ?? current, {input: {...input, [kind]: values,
        ...own?.patch}})});
    }
  });
}

/**
 * Its state with its extra damage settled on the hits it rides (hitsRidden), so nothing is rolled for nobody: one that
 * rides none is left out (a Sneak Attack a Warding Flare took away, one for a creature its attack missed), and of several
 * hits a once-a-turn one is kept for the creature of its one hit (`metadata.targetRefs`), and for that hit of a repeatable
 * attack (`metadata.hitInstance`). One gated on the d20 (`natural`) is still rolled and then left out. Settling it again
 * changes nothing.
 */
function withExtrasOnTheirHits(state) {
  const extras = state.input?.damage?.extraComponents;
  const hits = state.results?.attackResolution?.hits ?? [];
  if ( !Array.isArray(extras) || !extras.some(component => component?.once || component?.metadata?.rollModes || component?.metadata?.targetRefs) ) return state;
  const settled = extras.flatMap(component => {
    const ridden = hitsRidden(component, extras, hits);
    // Without a hit (a save's damage, a miss's) only one gated on the roll mode has nothing to ride.
    if ( !ridden.length ) return (hits.length || Array.isArray(component?.metadata?.rollModes)) ? [] : [component];
    if ( !component.once || (hits.length === 1) ) return [component];
    const {instance} = ridden[0].targetContext ?? {};
    return [{...component, metadata: {...component.metadata, targetRefs: targetLookupRefs(ridden[0].target),
      ...(Number.isInteger(instance) ? {hitInstance: instance} : {})}}];
  });
  return updateResolutionState(state, {input: {...state.input, damage: {...state.input.damage, extraComponents: settled}}});
}

/**
 * Its damage dealt to its own source (`sourceDamage`), rolled once the Action's own damage is: never doubled by a critical
 * hit, maximized or rolled again. Rolled even when every attack missed. `{patch, state}`, `{stop}`, or null without any.
 */
function sourceDamageRolls(state, input, id) {
  // Without a target nothing is applied, so nothing is dealt to its user either.
  if ( !input.sourceDamage?.components?.length || input.context?.untargeted ) return null;
  const rolled = rollEachComponent(state, input, {id, kind: "sourceDamage", rollType: ROLL_TYPES.DAMAGE, request: "source-damage-roll",
    values: input.sourceDamage});
  return rolled.stop ? rolled : {state: rolled.state, patch: {sourceDamage: rolled.values}};
}

/**
 * The creatures that earned an own healing entry (`ownHealing`): those whose save matches its `saveOutcomePolicy`, else on
 * an attack those it hit, else each target, as an effect's (conditionEffectTargetsForRequest). Never its `appliesTo`,
 * which an effect reads as "whatever its targets rolled".
 */
function ownHealingEarned(state, input, component) {
  const selection = conditionEffectTargetsForRequest({request: {saveOutcomePolicy: component.saveOutcomePolicy ?? null},
    targetResolution: state.results?.targetResolution ?? null, attackResolution: state.results?.attackResolution ?? null,
    saveResolution: state.results?.saveResolution ?? null, actionContext: {source: input.source ?? null, targets: input.targets ?? []}});
  // An area's or a candidate's target wraps its creature's own refs (its Token) in `target`.
  return selection.ok ? selection.entries.map(entry => ((entry.target?.target && (typeof entry.target.target === "object"))
    ? entry.target.target : entry.target)) : [];
}

/**
 * ownHealingEarned, but `from: "area"` healing is earned by every creature the area covered (coveredCandidates), those its
 * user left out of the targets too (`refinementPolicy`: "each creature of your choice"), so it comes though none was chosen
 * (Q77, Q105 (b)); one an outcome earns, or a share of the damage dealt, is still earned by its targets.
 */
function healingEarned(state, input, component) {
  const covered = ((component.appliesTo?.from === "area") && !component.saveOutcomePolicy && !component.share)
    ? coveredCandidates(state.results?.targetResolution).map(candidate => (((typeof candidate.target === "object") && candidate.target)
      ? candidate.target : candidate))
    : [];
  return covered.length ? covered : ownHealingEarned(state, input, component);
}

/**
 * Its healing for its own user or one creature its user picks (`ownHealing`), for each entry some creature earned
 * (ownHealingEarned): the creature picked first (`appliesTo.from`), so no die is rolled for nobody; `"target"`, one within
 * `range` feet of the first creature that earned it, never that creature (Q78), its user first with `includeSelf`;
 * `"area"`, one its area covered, whatever its save (Q77), never a hidden or dead one (redirectCandidates' `around`). Then
 * each entry with dice and someone to heal is rolled, once however many earned it (Q79). Its amount by the damage dealt
 * (`share`) is the healing stage's. `{patch, state}` (`ownHealingTo`: the pick by entry id), `{stop}`, or null without any.
 */
function ownHealingRolls(state, services, input, id) {
  const components = normalizeArray(input.ownHealing?.components);
  if ( !components.length ) return null;
  const to = {};
  let durability = input.durability;
  for ( const component of components.filter(entry => entry.appliesTo?.from) ) {
    const earned = healingEarned(state, input, component);
    if ( !earned.length ) continue;
    const source = state.source?.tokenId ?? null;
    const spec = (component.appliesTo.from === "target")
      ? {around: earned[0].tokenId, range: component.appliesTo.range, includeSelf: component.appliesTo.includeSelf === true,
        exclude: [source].filter(Boolean)}
      : {around: source, range: Infinity, includeSelf: true, exclude: [], only: earned.map(target => target.tokenId).filter(Boolean)};
    if ( !spec.around ) continue;
    // Waiting keeps its targets' healing as rolled (`input`), so resuming doesn't roll it again.
    const choice = redirectChoice(updateResolutionState(state, {input}), services, spec, id, HEALING_CHOICE_PROMPT);
    if ( choice?.wait ) return {stop: choice.wait};
    if ( !choice?.candidate ) continue;
    to[component.id] = clonePlain(choice.candidate.target);
    durability = withCandidateDurability(durability ?? {}, choice.candidate);
  }
  const heals = component => ((component.appliesTo === "source") ? !!input.source : !!to[component.id])
    && healingEarned(state, input, component).length > 0;
  // Rolled ones stay listed (rollEachComponent skips them), so each keeps its request id when resumed.
  const rollable = components.filter(component => !component.share && heals(component));
  const merged = values => ({components: components.map(component => values.components.find(entry => entry.id === component.id) ?? component)});
  const rolled = rollable.length ? rollEachComponent(state, input, {id, kind: "ownHealing", rollType: ROLL_TYPES.HEALING,
    request: "own-healing-roll", values: {components: rollable}, store: values => ({ownHealing: merged(values)})}) : {values: null, state};
  if ( rolled.stop ) return rolled;
  return {state: rolled.state, patch: {ownHealing: rolled.values ? merged(rolled.values) : input.ownHealing, ownHealingTo: to,
    ...(durability ? {durability} : {})}};
}

/**
 * Each further hit of a repeatable attack (instanceHits after the first: Scorching Ray's second and third rays) rolls its
 * own damage, with its own critical hit, kept by instance in `damage.byInstance`; the first hit's is the Action's own
 * roll. Each is its definition's damage unrolled: a once-a-turn extra (Sneak Attack) stays on the one hit it rides
 * (withExtrasOnTheirHits) and a rider's added damage on the first, and the creature's damage modifier (Agonizing Blast) is on each but its one-roll part (Empowered Evocation:
 * `modifierOneRoll`). `{values, state}`, or `{stop}` while one rolls.
 * shortcut: Empowered Spell and a damage-die reroll (Piercer) reroll only the first hit's; upgrade if one should reach each.
 */
function instanceHitRolls(state, input, values, {id, rollType}) {
  const further = damagedInstances(state, input).slice(1);
  if ( !further.length ) return null;
  let current = state;
  let byInstance = {...(values.byInstance ?? {})};
  for ( const hit of further ) {
    const instance = hit.targetContext.instance;
    const rolled = rollEachComponent(current, input, {id, kind: "damage", rollType, request: `damage-roll:hit-${instance + 1}`, hit,
      values: byInstance[instance] ?? onlyForHit(withFixedModifier(unrolledDamage(state, instance)), hit),
      store: own => ({damage: {...values, byInstance: {...byInstance, [instance]: own}}})});
    if ( rolled.stop ) return rolled;
    byInstance = {...byInstance, [instance]: lessPenaltyDamage(rolled.values)};
    current = rolled.state;
  }
  return {values: {...values, byInstance}, state: current};
}

/**
 * The attacks of a repeatable attack that each roll damage: its hits, then, when its damage deals some on a miss (Potent
 * Cantrip), its missed ones. The Action's own roll is the first one's.
 * shortcut: a missed roll still rolls the extra damage riding a hit, which the miss then leaves out; upgrade if it matters.
 */
function damagedInstances(state, input) {
  const missed = dealsDamageOnMiss(input.damage) ? normalizeArray(state.results?.attackResolution?.misses)
    .filter(miss => Number.isInteger(miss?.targetContext?.instance)) : [];
  return [...instanceHits(state), ...missed];
}

/** Its damage with a part whose `predicate` leaves out every target 0 and unrolled (Power Word Kill's 12d12 on one it kills). */
function onlyForSomebody(state, services, damage) {
  const entries = state.results?.targetResolution?.targetContexts ?? [];
  if ( !entries.length || !damage?.components?.some(component => component?.predicate) ) return damage;
  const stateOf = targetStateOf(services);
  const nobodys = ({id, predicate}) => predicate && entries.every(entry => {
    const skip = effectEntrySkip({id, predicate}, {target: entry.target ?? entry, targetContext: entry}, null, stateOf, null, state.results?.attackResolution ?? null);
    return skip && !skip.code;
  });
  return {...damage, components: damage.components.map(component => (((component?.amount == null) && nobodys(component)) ? {...component, amount: 0} : component))};
}

/**
 * Its damage as this hit of a repeatable attack rolls it: a part meant for other creatures (`metadata.targetRefs`: another
 * ray's target's Hex) or for another of its hits (`metadata.hitInstance`) is 0 and unrolled, kept in its place so each part keeps its request id. As it is without `hit`.
 */
function onlyForHit(damage, hit) {
  if ( !hit ) return damage;
  const refs = targetLookupRefs(hit.target);
  return {...damage, components: normalizeArray(damage?.components).map(component => (((component?.amount == null)
    && ((Array.isArray(component?.metadata?.targetRefs) && !sameTargetRefs(component.metadata.targetRefs, refs))
      || (Number.isInteger(component?.metadata?.hitInstance) && (component.metadata.hitInstance !== hit.targetContext?.instance))))
    ? {...component, amount: 0} : component))};
}

/**
 * Its hits that each rolled their own attack (`targetContext.instance`), in order; empty for a single attack roll. With no
 * confirmed target nothing judged its attacks, so each one's damage is rolled, critical by its own d20.
 */
function instanceHits(state) {
  const {context, attack, policies} = state.input ?? {};
  if ( context?.untargeted ) {
    const policy = {...ATTACK_DEFAULT_POLICY, ...(policies?.attack ?? {}), ...(attack?.policy ?? {})};
    return (attack?.rolls ?? [attack?.roll]).filter(Boolean).map((roll, instance) => ({targetContext: {instance},
      outcome: isNaturalCriticalHit(roll.die, policy) ? "criticalHit" : "hit"}));
  }
  return normalizeArray(state.results?.attackResolution?.hits).filter(hit => Number.isInteger(hit?.targetContext?.instance));
}

/**
 * Its damage as its definition gives it, not yet rolled: the runtime's damage without its rolled components, with its
 * extras but a once-a-turn one another hit deals than `instance`'s. Its keys are left out, not set to undefined: a runtime
 * `components` key, even undefined, stands in for the definition's.
 */
function unrolledDamage(state, instance) {
  return preparedResolverInput(updateResolutionState(state, {input: {...state.input, damage: furtherHitDamage(state.input?.damage, instance)}})).damage;
}

/** The runtime's damage as a further hit (`instance`) has it: unrolled, without a once-a-turn extra riding another hit or a one-roll bonus. */
export function furtherHitDamage(runtime, instance=null) {
  const {components: _rolled, byInstance: _byInstance, modifierApplied: _applied, modifierOneRoll=0, ...damage} = runtime ?? {};
  const extraComponents = normalizeArray(damage.extraComponents).filter(component => !component?.once
    || (Number.isInteger(instance) && (component.metadata?.hitInstance === instance)));
  // Less the bonus only one damage roll of the Action gets (`modifierOneRoll`: Empowered Evocation), which the first hit has.
  const modifier = modifierOneRoll ? {modifierTotal: (Number(damage.modifierTotal) || 0) - (Number(modifierOneRoll) || 0)} : {};
  return {...damage, extraComponents, ...modifier};
}

/**
 * Each component without an amount rolled, one request at a time. Damage the Action maximizes (`metadata.maximized`:
 * Overchannel) is not rolled: each of its dice is at its highest. `{values, state}` once all have one, else `{stop}`.
 * `hit`: the hit it is the damage of (its critical, its target); `store(values)`: what to keep of it while it waits.
 * Healing paid with Hit Point Dice (`metadata.hitDie: {count, minimum?}`, spend-amount's stamp) reads its creature's Hit
 * Die outcomes (`context.hitDie: {maximum, factor, twice?, minimumDie?}`): each of its dice rolled twice or at least a
 * face (withHitDieOutcomes), unrolled at its highest under `maximum`, and its amount floored at
 * `minimum` per die, then multiplied by `factor`, as a rest's spend is (hitDiceSpend). Damage paid with them is not.
 */
function rollEachComponent(state, input, {id, kind, rollType, request, values, hit=null, store=null}) {
  let current = state;
  const definition = state.configuration?.effectiveDefinition ?? state.actionDefinition;
  const maximized = (kind === "damage") && (definition?.metadata?.maximized === true);
  const outcomes = input.context?.hitDie ?? {};
  for ( ;; ) {
    const components = values?.components ?? [];
    const index = components.findIndex(component => component?.amount == null);
    if ( index < 0 ) return {values, state: current};
    const hitDie = ((kind === "healing") || (kind === "ownHealing")) ? components[index].metadata?.hitDie : null;
    const requestId = requestIdFor(current, index ? `${request}:${index}` : request);
    const asked = hitDie ? {...values, components: components.map((component, at) => ((at === index)
      ? {...component, expression: withHitDieOutcomes(component.expression, outcomes)} : component))} : values;
    const build = () => componentRollRequestForState(current, input, {kind, rollType, requestId, index, values: asked, hit});
    const accepted = getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.ROLL});
    // One component its creature's rules maximize (`metadata.maximized`: a RollOutcome `maximum` on its damage or its healing).
    const highest = maximized || (["damage", "healing"].includes(kind) && (components[index].metadata?.maximized === true));
    if ( !accepted && !highest && !(hitDie && (outcomes.maximum === true)) ) {
      const rollRequest = build();
      return {stop: waitResolutionStage({
        state: updateResolutionState(current, {input: {...input, ...(store ? store(values) : {[kind]: values})},
          rollRequests: appendRollRequest(current.rollRequests, rollRequest)}),
        request: createResolutionRequest({
          id: rollRequest.id,
          resolutionId: current.id,
          stageId: id,
          type: RESOLUTION_REQUEST_TYPES.ROLL,
          expectedResponseType: "roll-result",
          chooser: rollRequest.chooser,
          authority: rollRequest.authority,
          validation: {rollRequestId: rollRequest.id, semanticType: rollRequest.type,
            formula: rollFormulaForRequest(rollRequest).formula ?? null},
          payload: {actionDefinitionId: current.actionDefinition?.id ?? null, rollKind: kind, rollRequest,
            [kind]: values, targets: input.targets ?? []}
        }),
        reason: `A ${kind} roll result is required before action resolution can continue.`
      })};
    }
    const rollRequest = accepted ? rollRequestFromAcceptedResponse(accepted, build) : build();
    const {fail, result} = acceptedRoll(current, accepted ? accepted.response.value : {total: highestRoll(rollRequest)}, rollRequest);
    if ( fail ) return {stop: fail};
    let [rolled] = rollResultToDamageComponents({result, components: [components[index]]});
    // Whole and never below 0: "1d4 - 2" can come to -1, half a die to 3.5. Unrolled, its dice show nothing (damageFacts).
    rolled = {...rolled, amount: Math.max(Math.floor(rolled.amount), 0),
      ...(accepted ? {} : {metadata: {...rolled.metadata, rerolledFaces: null}})};
    // Set once with its amount, so a resumed state never floors or doubles it again. Its flat part is in the total already.
    const spent = total => (hitDie ? hitDiceSpend(Number(hitDie.count) || 0, 0, 0,
      {minimum: Number(hitDie.minimum) || 0, factor: Number(outcomes.factor) || 1}).healing(total) : total);
    if ( hitDie ) rolled = {...rolled, amount: spent(rolled.amount)};
    // The most it can heal (`metadata.maximum`), for a creature its rules give that (`healing.maximumByTarget`: Beacon of Hope).
    // Temporary Hit Points are not healing, so they keep their roll.
    if ( (kind === "healing") && (rolled.healingType !== "temporary") && Object.keys(values?.maximumByTarget ?? {}).length ) {
      rolled = {...rolled, metadata: {...(rolled.metadata ?? {}), maximum: spent(highestRoll(rollRequest))}};
    }
    // The damage modifier rolled with this component's dice; it must not be added again to its amount.
    const modifierRolled = (kind !== "sourceDamage") && (index === modifierComponentIndex(values));
    values = {...values, components: components.map((component, i) => (i === index ? rolled : component)),
      ...(modifierRolled ? {modifierApplied: true} : {})};
    current = updateResolutionState(current, rollRecorded(current, rollRequest, result, {type: `${kind}-roll`, roll: {total: result.total}}));
  }
}

/**
 * What `definition`'s damage and healing can be rolled as before anything is: `{min, max}` for each (`damage`, `healing`),
 * the values its damage and healing stages read with every component's amount at its least or its most, as rollEachComponent
 * would leave them on a hit (`critical`: a critical one). So a preview is judged by the rules a roll is. `damage` and
 * `healing` of the options are its creature's own (actionCombatStatistics). Null for one it hasn't, or whose amount is
 * known only as it resolves (a random draw, a share of the damage dealt, Hit Point Dice to be spent).
 */
export function outcomeEnds(definition, {actorSystem=null, damage=null, healing=null, critical=false}={}) {
  const input = actionDefinitionToResolverInput(definition, {actorSystem, damage, healing});
  const hit = {outcome: critical ? "criticalHit" : "hit", target: null};
  const ends = (kind, written) => {
    const values = withFixedModifier(input[kind]);
    if ( !values?.components?.length || definition.draw || normalizeArray(values.rerollDice).some(entry => entry?.maximum) ) return null;
    const bounds = values.components.map((component, index) => {
      if ( component.metadata?.hitDie ) return null;
      if ( component.amount != null ) return {min: component.amount, max: component.amount};
      // The resolver counts a part it can't read as 0: a preview says nothing instead.
      if ( written[index] && !expressionRange(written[index].expression, {actorSystem, action: definition}) ) return null;
      const request = componentRollRequestForState({id: "preview"}, {}, {kind, rollType: ROLL_TYPES[kind.toUpperCase()], requestId: `preview:${index}`,
        index, values, hit});
      const rolled = rollBounds(request);
      if ( !rolled ) return null;
      const highest = ((kind === "damage") && (definition.metadata?.maximized === true)) || (component.metadata?.maximized === true);
      const more = component.explode ? component.explode.max * (Number(request.definition.dice?.[0]?.faces) || 0) : 0;
      return {min: Math.max(Math.floor(highest ? rolled.max : rolled.min), 0), max: Math.max(Math.floor(rolled.max), 0) + more};
    });
    if ( !bounds.every(Boolean) ) return null;
    // What comes off the damage (`subtract`) takes the most where the rest is at its least.
    const at = end => {
      const other = (end === "min") ? "max" : "min";
      const settled = {...values, modifierApplied: true, components: values.components.map((component, index) => ({...component,
        amount: bounds[index][component.metadata?.subtract ? other : end], metadata: {...component.metadata,
          // Temporary Hit Points are no healing a creature regains the most of (rollEachComponent).
          ...((component.healingType === "temporary") ? {} : {maximum: bounds[index].max})}}))};
      return (kind === "damage") ? lessPenaltyDamage(settled) : settled;
    };
    return {min: at("min"), max: at("max")};
  };
  return {damage: ends("damage", [...normalizeArray(definition.damage), ...normalizeArray(damage?.extraComponents)]),
    healing: ends("healing", normalizeArray(definition.healing).filter(component => !component.appliesTo))};
}

/** A roll request's highest total: the most its whole formula can come to, else every die at its largest face and its modifier. */
function highestRoll(rollRequest) {
  const bounds = isCompoundRoll(rollRequest.definition?.components?.[0]?.expression) ? rollBounds(rollRequest) : null;
  if ( bounds ) return bounds.max;
  return (rollRequest.definition?.dice ?? []).reduce((total, die) => total + ((die.modifiers?.includes("kh") ? 1 : Number(die.number) || 0) * (Number(die.faces) || 0)),
    Number(rollRequest.definition?.modifierTotal) || 0);
}

/**
 * Empowered Spell (`metadata.empowered`: how many) and its creature's `reroll-damage-die` rules (`rerollDice`: Piercer's
 * Puncture): its damage dice below their die's average, lowest first, up to that many, are rolled again and the new rolls
 * are used. One roll per die size. `{wait}` while rolled, `{values, state}` once done (`empowered: "done"`), null when
 * there is nothing to reroll. With no die to reroll, a once-a-turn reroll is not spent (its `rerollDice` is dropped).
 * A reaction's rerolls (`rider.rerollDamage`) are entries too, with `damageTypes` for dice of those types alone; those
 * bought once the damage was rolled (`late: true`) are done by the damage stage (`late`), and leave `rerollDice` there.
 */
function empoweredReroll(state, input, values, stageId, {late=false}={}) {
  const entries = normalizeArray(values?.rerollDice);
  const due = entries.filter(entry => Boolean(entry?.late) === late);
  const empowered = late ? 0 : (Number(state.actionDefinition?.metadata?.empowered) || 0);
  // Those for some damage types pick first, so one for any type is not used up on their dice. Those that make dice their
  // highest (`maximum`) come before them all, and the damaged creature's own (`high`) last, on dice no other rolled again.
  const own = due.filter(entry => !entry?.maximum && !entry?.high);
  const budgets = [...due.filter(entry => entry?.maximum), ...own.filter(entry => entry?.damageTypes?.length), {count: empowered},
    ...own.filter(entry => !entry?.damageTypes?.length), ...due.filter(entry => entry?.high)].filter(entry => Number(entry?.count) > 0);
  if ( !budgets.length || (!late && (values?.empowered === "done")) ) return null;
  const finished = kept => ({...kept, ...(late ? {rerollDice: entries.filter(entry => !entry?.late)} : {empowered: "done"})});
  // A penalty's dice (Reduce's 1d4 less) are not the spell's damage dice.
  const dice = normalizeArray(values?.components).map(component => ((component?.metadata?.subtract
    || !budgets.some(({damageTypes}) => !damageTypes?.length || damageTypes.includes(component?.damageType))) ? null
    // Its dice are asked for only when one could be picked, showing at least `least` of `faces`.
    : rolledDamageDice(state, component, (least, faces) => budgets.some(budget => (budget.maximum || budget.high
      || (least <= rerollLimit(budget, faces)))))));
  const ask = dice.find(entry => entry?.ask)?.ask;
  if ( ask ) return {wait: waitResolutionStage({state: updateResolutionState(state, {input: {...input, damage: values}}),
    request: createResolutionRequest({...ask, resolutionId: state.id, stageId}), reason: "Which dice are rolled again depends on what each shows."})};
  const left = dice.flatMap((rolled, i) => normalizeArray(rolled?.results)
    .map((value, j) => ({i, j, value: Number(value), faces: Number(rolled.faces)})))
    .filter(entry => entry.faces > 0)
    .sort((a, b) => ((a.value - ((a.faces + 1) / 2)) - (b.value - ((b.faces + 1) / 2))));
  const fits = ({maximum, high, threshold}, {value, faces}) => (maximum ? (value < faces)
    : high ? ((value >= (threshold ?? 0)) && (threshold || (value > ((faces + 1) / 2)))) : (value <= rerollLimit({threshold}, faces)));
  const highestFirst = {maximum: (a, b) => (b.faces - b.value) - (a.faces - a.value),
    high: (a, b) => (b.value - ((b.faces + 1) / 2)) - (a.value - ((a.faces + 1) / 2))};
  const picked = [];
  // Dice made their highest (`maximum` with a `count`), with no new roll.
  const maximized = [];
  // A once-a-turn reroll with no die of its own to pick is not spent, though another rule's rolls one.
  const idle = new Set();
  for ( const budget of budgets ) {
    const {count, damageTypes} = budget;
    const own = left.filter(entry => (!damageTypes?.length || damageTypes.includes(values.components[entry.i].damageType)) && fits(budget, entry));
    if ( budget.maximum || budget.high ) own.sort(budget.maximum ? highestFirst.maximum : highestFirst.high);
    own.splice(Number(count));
    if ( !own.length ) idle.add(budget);
    if ( budget.maximum ) maximized.push(...own);
    else picked.push(...own);
    for ( const entry of own ) left.splice(left.indexOf(entry), 1);
  }
  if ( !picked.length && !maximized.length ) {
    const {rerollDice: _unused, ...rest} = values;
    return {values: finished(late ? values : {...rest, ...(entries.some(entry => entry?.late) ? {rerollDice: entries.filter(entry => entry?.late)} : {})}), state};
  }
  const bySize = new Map();
  for ( const entry of picked ) bySize.set(entry.faces, [...(bySize.get(entry.faces) ?? []), entry]);
  let current = state;
  const rerolled = new Map(maximized.map(entry => [`${entry.i}:${entry.j}`, entry.faces]));
  const spread = new Set();
  for ( const [faces, entries] of bySize ) {
    const requestId = requestIdFor(current, `damage-roll:empowered:${faces}${late ? ":late" : ""}`);
    const rollRequest = createDamageRollRequest({id: requestId, resolutionId: current.id, type: ROLL_TYPES.CUSTOM, formula: `${entries.length}d${faces}`,
      definition: {dice: [{number: entries.length, faces}]}, source: current.source ?? input.source ?? null, chooser: ROLL_AUTHORITY.SOURCE_CONTROLLER,
      authority: {kind: ROLL_AUTHORITY.SOURCE_CONTROLLER}, metadata: {rollKind: "damage-empowered"}});
    // One size's new roll, kept by a wait for the next size's, is read again, not accepted twice (a completed request is refused).
    const kept = current.rollResults.find(entry => entry.requestId === requestId)?.rollResult;
    const accepted = kept ? null : getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.ROLL});
    if ( !kept && !accepted ) return {wait: waitResolutionStage({
      state: updateResolutionState(current, {input: {...input, damage: values}, rollRequests: appendRollRequest(current.rollRequests, rollRequest)}),
      request: rollResolutionRequest(current, rollRequest, {stageId, rollKind: "damage-empowered", payload: {targets: input.targets ?? []}}),
      reason: "Damage dice below their average are rolled again."})};
    const request = kept ? null : rollRequestFromAcceptedResponse(accepted, () => rollRequest);
    const {fail, result: rolled} = kept ? {result: kept} : acceptedRoll(current, accepted.response.value, request);
    if ( fail ) return {fail};
    const results = normalizeArray(rolled.dice?.[0]?.results).map(result => Number(result?.result ?? result)).filter(Number.isFinite);
    // Without each die's face (a total typed in), the total is spread evenly over the dice it rerolled.
    const newResults = results.length === entries.length ? results
      : entries.map((_, k) => Math.floor((Number(rolled.total) || 0) / entries.length) + ((k < ((Number(rolled.total) || 0) % entries.length)) ? 1 : 0));
    if ( (results.length !== entries.length) && (entries.length > 1) ) spread.add(faces);
    entries.forEach((entry, k) => rerolled.set(`${entry.i}:${entry.j}`, newResults[k]));
    if ( !kept ) current = updateResolutionState(current, rollRecorded(current, request, rolled, {type: "damage-roll", roll: {total: rolled.total}}));
  }
  const components = normalizeArray(values.components).map((component, i) => {
    const old = normalizeArray(dice[i]?.results);
    if ( !old.some((_, j) => rerolled.has(`${i}:${j}`)) ) return component;
    const results = old.map((value, j) => (rerolled.has(`${i}:${j}`) ? rerolled.get(`${i}:${j}`) : value));
    const delta = results.reduce((sum, value, j) => sum + (Number(value) - Number(old[j])), 0);
    return {...component, amount: Math.max((Number(component.amount) || 0) + delta, 0), rolled: (Number(component.rolled) || 0) + delta,
      dice: {...dice[i], results}, metadata: {...(component.metadata ?? {}), empowered: picked.filter(entry => entry.i === i).length,
        // What its dice show now, for its event (damageFacts); null when a typed total was spread over them.
        rerolledFaces: old.some((_, j) => rerolled.has(`${i}:${j}`) && spread.has(dice[i].faces)) ? null : results}};
  });
  return {values: finished({...values, components, ...(entries.length ? {rerollDice: entries.filter(entry => !idle.has(entry))} : {})}), state: current};
}

/** The highest face a reroll takes on a die: its `threshold`, else any below the die's average. */
function rerollLimit({threshold}, faces) {
  return threshold ?? (Math.ceil((faces + 1) / 2) - 1);
}

/**
 * A rolled component's dice, `{number, faces, results}` (its first kind of die, as a digital roll's). A total typed in
 * (physical dice) shows no die: `{ask}`, the choice asking whoever typed it what each die shows, until its faces add up to
 * that total, so physical and digital dice are rolled again alike. Unasked when only one answer is possible; null when no
 * die of it can be picked (`matters`, of the least one can show), or it has none.
 */
function rolledDamageDice(state, component, matters) {
  // shortcut: dice multiplied, halved or bounded are never rolled again, as one die's change is not the total's.
  if ( isCompoundRoll(component?.expression) ) return null;
  if ( component?.dice?.results?.length ) return component.dice;
  const request = normalizeArray(state.rollRequests).find(entry => entry?.id === component?.metadata?.rollRequestId);
  const terms = normalizeArray(request?.definition?.dice).filter(term => (Number(term.number) > 0) && (Number(term.faces) > 0));
  if ( !terms.length ) return null;
  const {number, faces} = terms[0];
  const dice = terms.flatMap(term => Array.from({length: term.number}, () => ({faces: term.faces, sign: term.sign ?? 1})));
  const sum = shown => dice.reduce((total, die, index) => total + (die.sign * shown[index]), 0);
  const [lowest, highest] = [-1, 1].map(end => dice.map(die => ((die.sign === end) ? die.faces : 1)));
  const total = (Number(component.metadata.rollResult?.total) || 0) - (Number(request.definition.modifierTotal) || 0);
  const summary = shown => ({number, faces, formula: `${number}d${faces}`, results: shown.slice(0, number)});
  if ( total <= sum(lowest) ) return summary(lowest);
  if ( total >= sum(highest) ) return summary(highest);
  if ( dice.length === 1 ) return summary([total]);
  // The least one of its dice can show, with every other at its best.
  if ( !matters(total - (sum(highest) - faces), faces) ) return null;
  for ( let attempt = 1; ; attempt++ ) {
    const id = `damage-dice:${attempt}`;
    const requestId = `${request.id}:${id}`;
    const answer = getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE})?.response?.value;
    if ( !answer ) return {ask: {id: requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE, expectedResponseType: "choice", chooser: request.chooser,
      authority: request.authority, metadata: {title: "WILDPATH.PROMPT.Title.Default"},
      payload: {id, type: "shares", label: "WILDPATH.PROMPT.DamageDice", required: true, max: Math.max(...dice.map(die => die.faces)),
        labelData: {total, formula: terms.map((term, index) => `${(term.sign < 0) ? "-" : (index ? "+" : "")}${term.number}d${term.faces}`).join("")},
        options: dice.map((die, index) => ({value: `die-${index}`, label: "WILDPATH.PROMPT.DieNumber", labelData: {faces: die.faces}}))}}};
    const shown = dice.map((_, index) => Number((answer.choices?.[id] ?? answer)[`die-${index}`]));
    if ( shown.every((value, index) => Number.isInteger(value) && (value >= 1) && (value <= dice[index].faces)) && (sum(shown) === total) ) return summary(shown);
  }
}

/**
 * Exploding damage dice (a component's `explode: {on, max}`, max worked out to a number: Sorcerous Burst's 8s, up to its
 * spellcasting modifier): each of its dice showing `on` rolls one more of its size, as its own RollRequest so physical dice
 * answer it too, and each extra die showing `on` rolls another, up to `max` extra dice in all; their total is added to the
 * component, which records how many (`metadata.exploded`). Without each die's face (a total typed in), its dice show `on`
 * only when the total says every one does (one die, or all at their highest).
 * shortcut: a repeatable attack's further hits and its source's damage do not explode; upgrade when content needs it.
 * `{wait}` while one rolls, `{values, state}` once done, null with nothing to explode.
 */
function explodedDice(state, input, values, stageId) {
  const due = component => component?.explode && (component.amount != null) && (component.metadata?.exploded == null);
  if ( !normalizeArray(values?.components).some(due) ) return null;
  let current = state;
  const components = [...values.components];
  for ( const [i, component] of components.entries() ) {
    if ( !due(component) ) continue;
    const {on, max} = component.explode;
    const asked = current.rollResults.find(entry => entry.rollRequest?.id === component.metadata?.rollRequestId)?.rollRequest;
    const dice = normalizeArray(asked?.definition?.dice);
    const faces = Number(dice[0]?.faces) || Number(component.dice?.faces) || 0;
    // How many of `count` dice show `on`: their faces, else what their dice total (`total`) can only be.
    const shown = (results, count, total) => (results.length === count ? results.filter(face => face === on).length
      : (((count === 1) || (on === faces)) && (total === count * on) ? count : 0));
    const number = dice.reduce((sum, die) => sum + (Number(die.number) || 0), 0);
    const ownFaces = normalizeArray(component.dice?.results).map(Number);
    // Its amount, not `rolled`: the input rebuilt from the definition after a wait keeps only the amount.
    let owed = Math.min(shown(ownFaces, number, (Number(component.amount) || 0) - (Number(asked?.definition?.modifierTotal) || 0)), max);
    let extra = 0;
    let added = 0;
    for ( let round = 1; (owed > 0) && faces; round++ ) {
      const requestId = requestIdFor(current, `damage-roll:explode:${i}:${round}`);
      const rollRequest = createDamageRollRequest({id: requestId, resolutionId: current.id, type: ROLL_TYPES.CUSTOM, formula: `${owed}d${faces}`,
        definition: {dice: [{number: owed, faces}]}, visibility: values.visibility ?? input.context?.messageMode, source: current.source ?? input.source ?? null, chooser: ROLL_AUTHORITY.SOURCE_CONTROLLER,
        authority: {kind: ROLL_AUTHORITY.SOURCE_CONTROLLER}, metadata: {rollKind: "damage-explode", componentId: component.id ?? null}});
      // A round kept by a wait for a later one is read again, not accepted twice (a completed request is refused).
      const kept = current.rollResults.find(entry => entry.requestId === requestId)?.rollResult;
      const accepted = kept ? null : getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.ROLL});
      if ( !kept && !accepted ) return {wait: waitResolutionStage({
        state: updateResolutionState(current, {input: {...input, damage: {...values, components}},
          rollRequests: appendRollRequest(current.rollRequests, rollRequest)}),
        request: rollResolutionRequest(current, rollRequest, {stageId, rollKind: "damage-explode", payload: {targets: input.targets ?? []}}),
        reason: "A damage die showed its exploding face: one more die is rolled."})};
      const request = kept ? null : rollRequestFromAcceptedResponse(accepted, () => rollRequest);
      const {fail, result: rolled} = kept ? {result: kept} : acceptedRoll(current, accepted.response.value, request);
      if ( fail ) return {fail};
      const total = Number(rolled.total) || 0;
      const results = normalizeArray(rolled.dice?.[0]?.results).map(result => Number(result?.result ?? result)).filter(Number.isFinite);
      added += total;
      extra += owed;
      owed = Math.min(shown(results, owed, total), max - extra);
      if ( !kept ) current = updateResolutionState(current, rollRecorded(current, request, rolled, {type: "damage-roll", roll: {total}}));
    }
    components[i] = {...component, amount: (Number(component.amount) || 0) + added, rolled: (Number(component.rolled) || 0) + added,
      metadata: {...(component.metadata ?? {}), exploded: extra}};
  }
  return {values: {...values, components}, state: current};
}

function createDamageStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.DAMAGE,
    run(state, services={}) {
      const input = {
        ...preparedResolverInput(state),
        durability: zeroHpRulesNow(preparePlanningDurabilityOptions(state.input?.durability, services.targetActors, services.snapshotActor,
          services.damageProfileOf), state.actionDefinition, services.zeroHpOf)
      };
      // Dice a reaction to its rolled damage rolls again (`rider.rerollDamage`), before anything reads that damage.
      const rerolled = input.damage
        ? empoweredReroll(state, input, input.damage, ACTION_PIPELINE_STAGE_IDS.DAMAGE, {late: true}) : null;
      if ( rerolled?.wait || rerolled?.fail ) return rerolled.wait ?? rerolled.fail;
      if ( rerolled ) {
        input.damage = rerolled.values;
        state = updateResolutionState(rerolled.state, {input});
      }
      const picked = oneTargetParts(state, input, "damage", ACTION_PIPELINE_STAGE_IDS.DAMAGE);
      if ( picked.stop ) return picked.stop;
      if ( picked.part ) input.damage = picked.part;
      if ( !input.damage && !sourceDamageComponents(input).length ) return continueResolutionStage({
        state: updateResolutionState(state, {input})
      });
      const planning = ensureActionPlanningResult(state, input);
      if ( planning.failed ) return planning.failed;
      const {actionContext} = planning;
      let {actionResult} = planning;

      // A reaction may have moved a creature's damage to another (Cloud Rune, Protective Bond).
      const damageResolution = withSourceDamage(input.damage ? redirectedDamage(resolveActionDamage({
        damage: input.damage,
        targetResolution: state.results?.targetResolution ?? null,
        attackResolution: state.results?.attackResolution ?? null,
        saveResolution: state.results?.saveResolution ?? null,
        actionContext,
        stateOf: targetStateOf(services)
      }), input.durability?.redirectsByTarget, state.results?.attackResolution ?? null,
      {...(input.policies?.attack ?? {}), ...(input.attack?.policy ?? {})}) : null, input, actionContext);
      if ( !damageResolution.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
          stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
          code: ACTION_RESOLVER_CODES.DAMAGE_FAILED,
          reason: damageResolution.code,
          data: {damageResolution}
        });
      }

      let durabilityResolution = resolveDamageDurability({
        damage: input.damage,
        durability: input.durability,
        damageResolution,
        actionContext
      });
      if ( durabilityResolution && !durabilityResolution.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
          stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
          code: ACTION_RESOLVER_CODES.DAMAGE_FAILED,
          reason: durabilityResolution.code,
          data: {damageResolution, durabilityResolution}
        });
      }

      // A creature it would drop to 0 Hit Points may stay up (Relentless Endurance, Relentless Rage, Undead Fortitude),
      // and dropping one may reward its source (Dark One's Blessing).
      const zero = zeroHpOutcomes(state, input, durabilityResolution);
      if ( zero.wait || zero.fail ) return zero.wait ?? zero.fail;
      durabilityResolution = zero.durabilityResolution;
      actionResult = addResolutionStep(actionResult, {
        stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
        consequences: [{
          type: "damageResolved",
          damageResolution,
          ...(durabilityResolution ? {durabilityResolution} : {}),
          ...(zero.records.length ? {zeroHp: zero.records} : {})
        }],
        mutationPlans: [...(durabilityResolution?.mutationPlans ?? []), ...zero.plans, ...onceUsePlans(input.damage, damageResolution, state.results?.attackResolution)],
        data: {
          damageResolution,
          ...(durabilityResolution ? {durabilityResolution} : {})
        }
      });

      return continueResolutionStage({
        state: stateWithActionResult(zero.state, {
          input: {...input, ...(zero.rolled ? {zeroHpRolled: zero.rolled} : {})},
          actionResult,
          results: {damageResolution, ...(durabilityResolution ? {damageDurabilityResolution: durabilityResolution} : {}),
            ...(zero.records.length ? {zeroHp: zero.records} : {})}
        }),
        data: {
          resultCount: damageResolution.results.length,
          mutationPlanCount: durabilityResolution?.mutationPlans?.length ?? 0
        }
      });
    }
  });
}

/** Its rolled damage to its own source (`sourceDamage`) that came to something. */
function sourceDamageComponents(input) {
  return normalizeArray(input.sourceDamage?.components).filter(component => Number(component?.amount) > 0);
}

/**
 * Its damage to its own source (Overchannel's backlash) as damage results on that creature, beside the Action's own, so
 * both are planned together (a source among its targets takes both from one snapshot) and its Concentration is checked
 * as any damaged creature's.
 */
function withSourceDamage(damageResolution, input, actionContext) {
  const components = sourceDamageComponents(input);
  if ( !components.length || !input.source ) return damageResolution;
  const own = resolveDamageTargets({components, targets: [input.source], context: {action: actionContext.action, source: actionContext.source}});
  if ( !damageResolution ) return own;
  const totals = {...(damageResolution.totals ?? {})};
  for ( const [key, total] of Object.entries(own.totals) ) totals[key] = (totals[key] ?? 0) + total;
  return {...damageResolution, ok: damageResolution.ok && own.ok, results: [...normalizeArray(damageResolution.results), ...own.results], totals};
}

/**
 * Its targets' healing with each `divided` component (Mass Heal's 700 Hit Points, Preserve Life's pool) split as its user
 * chooses among the creatures it heals: its rolled or fixed total asked of its source's controller once rolled, a whole
 * number for each creature (an even split among its source's side offered), adding up to no more than the total; each
 * share becomes that creature's own component (`metadata.targetRefs`), its healing bonus added, and a creature given none
 * is not healed. One creature takes it all unasked. A component's `cap` (a ValueExpression read on each creature as it
 * is now: Preserve Life's half its Hit Point maximum less its Hit Points) clips that creature's share, bonus included, and
 * one clipped to none is not healed; a cap that can't be read fails the Action rather than heal past it.
 * `{healing}`, or `{stop}` while asked or when the answer is not a split of the total.
 */
function dividedHealing(state, input) {
  const components = normalizeArray(input.healing?.components);
  if ( !components.some(component => component?.divided) ) return {healing: input.healing};
  const contexts = normalizeArray(input.healing?.targetContexts ?? state.results?.targetResolution?.targetContexts)
    .filter(context => (context?.selected !== false) && !context?.excluded && (context?.resolutionState !== "excluded"));
  // One creature takes it all, unasked: as written, unless a cap clips it.
  const capped = components.some(component => component?.divided && (component.cap != null));
  if ( !contexts.length || ((contexts.length < 2) && !capped) ) return {healing: input.healing};
  const targets = contexts.map(context => context.target ?? context);
  const options = targets.map(target => ({value: rollModeTargetKey(target), label: target?.name ?? target?.target?.name ?? null}));
  // A creature with no public name (a GM-hidden Token) would be given away to a player's prompt: the GM divides it then.
  const chooser = options.some(option => !option.label) ? ROLL_AUTHORITY.GM : ROLL_AUTHORITY.SOURCE_CONTROLLER;
  // The even split offered goes to those on its source's side (as Careful Spell's ticks), so a foe in its area gets none.
  const side = input.source?.disposition ?? state.source?.disposition ?? "friendly";
  const allies = options.filter((option, index) => (targets[index]?.disposition ?? targets[index]?.target?.disposition) === side);
  // A healing bonus (Disciple of Life's, already in its component's amount) goes to each creature healed, not into the pool.
  const bonusAt = (input.healing?.modifierApplied && Number.isFinite(input.healing?.modifierTotal))
    ? modifierComponentIndex(input.healing) : -1;
  const split = [];
  for ( const [at, component] of components.entries() ) {
    if ( !component?.divided ) {
      split.push(component);
      continue;
    }
    const bonus = (at === bonusAt) ? input.healing.modifierTotal : 0;
    const total = Math.max(Math.trunc((Number(component.amount) || 0) - bonus), 0);
    const id = `healing-shares:${component.id}`;
    const requestId = requestIdFor(state, id);
    const answer = (targets.length < 2) ? {response: {value: {[options[0].value]: total}}}
      : getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
    if ( !answer ) return {stop: waitResolutionStage({state: updateResolutionState(state, {input}), request: choiceRequest(state, {
      id: requestId, stageId: ACTION_PIPELINE_STAGE_IDS.HEALING, chooser, title: "WILDPATH.PROMPT.Title.Default",
      payload: {id, type: "shares", label: "WILDPATH.PROMPT.HealingShares", labelData: {total}, max: total, required: true, options,
        defaultValue: Object.fromEntries(options.map(option => [option.value, allies.includes(option)
          ? Math.floor(total / allies.length) + ((allies.indexOf(option) < (total % allies.length)) ? 1 : 0) : 0]))}}), reason: "Its user divides its healing among its targets."})};
    const given = answer.response?.value?.choices?.[id] ?? answer.response?.value;
    const shares = options.map(option => Number(given?.[option.value] ?? 0));
    if ( !given || (typeof given !== "object") || Object.keys(given).some(key => !options.some(option => option.value === key))
      || shares.some(share => !Number.isInteger(share) || (share < 0)) || (shares.reduce((sum, share) => sum + share, 0) > total) ) {
      return {stop: failResolutionStage({state, code: ACTION_PIPELINE_CODES.ACTION_CONFIGURATION_INVALID,
        reason: `The shares must be whole numbers adding up to no more than ${total}.`, errors: [{requestId, value: clonePlain(given ?? null)}]})};
    }
    const {divided: _divided, cap: _cap, ...own} = component;
    // A share is its user's pick, not a roll for its creature: no maximum of the roll (Beacon of Hope's) stands in for it.
    const {maximum: _maximum, ...metadata} = own.metadata ?? {};
    own.metadata = metadata;
    for ( const [index, target] of targets.entries() ) {
      if ( !(shares[index] > 0) ) continue;
      let amount = Math.max(shares[index] + bonus, 0);
      if ( component.cap != null ) {
        const system = resolveTargetLookupValue(input.durability?.targetSystems, target);
        const cap = system ? evaluateValueExpression(component.cap, {actorSystem: system}) : null;
        if ( !cap?.ok ) return {stop: failResolutionStage({state, code: ACTION_PIPELINE_CODES.ACTION_CONFIGURATION_INVALID,
          reason: `The healing cap of ${component.id} can't be read for ${target?.name ?? rollModeTargetKey(target)}.`})};
        amount = Math.min(amount, Math.max(Math.floor(cap.value), 0));
      }
      if ( amount > 0 ) split.push({...own, amount, metadata: {...(own.metadata ?? {}), targetRefs: targetLookupRefs(target)}});
    }
  }
  // Every share none: nothing for its targets to resolve.
  return {healing: split.length ? {...input.healing, components: split} : null};
}

/**
 * Its damage or healing (`collection`) with each part only one creature gets (`metadata.oneTarget`: a held die added to a
 * spell, Magical Inspiration's "choose a target affected by the spell") kept for that creature (`metadata.targetRefs`):
 * its user's pick, asked once the part is rolled, among the creatures it targets; the GM's when one has no public name,
 * as dividedHealing. One creature takes it unasked. It is dealt once: the copies a repeatable attack's further hits rolled
 * (`byInstance`) are dropped, and the part goes with its creature's first hit; its critical copy (`oneTargetOf`,
 * withCriticalDice) follows the pick, left out when that creature was not critically hit. `{part}` (the collection), or
 * `{stop}` while asked.
 * shortcut: a target its attack missed is offered too (its part then lands nowhere); upgrade by offering only those hit.
 */
function oneTargetParts(state, input, collection, stageId) {
  const part = input[collection];
  const components = normalizeArray(part?.components);
  const one = component => component?.metadata?.oneTarget || component?.metadata?.oneTargetOf;
  if ( !components.some(one) ) return {part};
  const byInstance = part.byInstance ? Object.fromEntries(Object.entries(part.byInstance).map(([instance, values]) => [instance,
    {...values, components: normalizeArray(values?.components).filter(component => !one(component))}])) : null;
  const targets = normalizeArray(part?.targetContexts ?? state.results?.targetResolution?.targetContexts)
    .filter(context => (context?.selected !== false) && !context?.excluded && (context?.resolutionState !== "excluded"))
    .map(context => context.target ?? context);
  if ( targets.length < 2 ) return {part: {...part, ...(byInstance ? {byInstance} : {})}};
  // Only a creature its other parts reach may take it (a drawn ray's: Prismatic Spray's Indigo deals none), and damage as
  // that creature's own first part's type (its ray's), so it adds to the damage that creature takes.
  const others = components.filter(component => !one(component));
  const ownParts = refs => others.filter(component => !Array.isArray(component.metadata?.targetRefs)
    || sameTargetRefs(refs, component.metadata.targetRefs));
  const reached = others.length ? targets.filter(target => ownParts(targetLookupRefs(target)).length) : targets;
  const typed = (component, refs) => {
    const type = (collection === "damage") ? ownParts(refs)[0]?.damageType : null;
    return {...component, ...(type ? {damageType: type} : {}), metadata: {...component.metadata, targetRefs: refs}};
  };
  const options = reached.map(target => ({value: rollModeTargetKey(target), label: target?.name ?? target?.target?.name ?? null}));
  const chooser = options.some(option => !option.label) ? ROLL_AUTHORITY.GM : ROLL_AUTHORITY.SOURCE_CONTROLLER;
  const kept = [];
  const picks = new Map();
  for ( const component of components ) {
    if ( !one(component) ) {
      kept.push(component);
      continue;
    }
    if ( component.metadata.oneTargetOf ) {
      const refs = picks.get(component.metadata.oneTargetOf);
      if ( refs && sameTargetRefs(refs, normalizeArray(component.metadata.targetRefs)) ) kept.push(typed(component, refs));
      continue;
    }
    // None reached: it lands nowhere; one: that creature takes it unasked.
    if ( !reached.length ) continue;
    const id = `one-target:${component.id}`;
    const requestId = requestIdFor(state, id);
    const answer = (reached.length === 1) ? null : getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
    if ( !answer && (reached.length > 1) ) return {stop: waitResolutionStage({state: updateResolutionState(state, {input}), request: choiceRequest(state, {
      id: requestId, stageId, chooser, title: "WILDPATH.TARGET_CHOICE.Title", payload: {id, type: "select-one", required: true, label: "WILDPATH.PROMPT.OneTarget",
        labelData: {name: component.metadata.sourceName ?? "", amount: Number(component.amount) || 0}, options, defaultValue: options[0].value}}), reason: "Its user chooses the creature this part goes to."})};
    const index = answer ? options.findIndex(option => option.value === choiceAnswer(answer, id)) : 0;
    if ( index < 0 ) return {stop: failResolutionStage({state, code: ACTION_PIPELINE_CODES.ACTION_CONFIGURATION_INVALID,
      reason: "The creature chosen is none of its targets.", errors: [{requestId, value: clonePlain(answer.response?.value ?? null)}]})};
    const refs = targetLookupRefs(reached[index]);
    picks.set(component.id, refs);
    const picked = typed(component, refs);
    // Its creature's first hit is a further one (another creature's was the Action's own roll): it rides that hit's damage.
    const first = instanceHits(state).find(hit => sameTargetRefs(targetLookupRefs(hit.target), refs))?.targetContext?.instance;
    if ( byInstance?.[first] ) byInstance[first] = {...byInstance[first], components: [...byInstance[first].components, picked]};
    else kept.push(picked);
  }
  return {part: {...part, components: kept, ...(byInstance ? {byInstance} : {})}};
}

function createHealingStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.HEALING,
    run(state, services={}) {
      const input = {
        ...preparedResolverInput(state),
        durability: preparePlanningDurabilityOptions(state.input?.durability, services.targetActors, services.snapshotActor,
          services.damageProfileOf)
      };
      const picked = oneTargetParts(state, input, "healing", ACTION_PIPELINE_STAGE_IDS.HEALING);
      if ( picked.stop ) return picked.stop;
      if ( picked.part ) input.healing = picked.part;
      const own = ownHealing(state, input);
      if ( !input.healing && !own.results.length ) return continueResolutionStage({
        state: updateResolutionState(state, {input})
      });
      // Worked out again from its user's answer on each run, so `input` keeps the undivided total.
      const divided = dividedHealing(state, input);
      if ( divided.stop ) return divided.stop;
      const planning = ensureActionPlanningResult(state, input);
      if ( planning.failed ) return planning.failed;
      const {actionContext} = planning;
      let {actionResult} = planning;

      // The dead regain no Hit Points, save from what also raises them (Revivify takes Dead away).
      const definition = state.configuration?.effectiveDefinition ?? state.actionDefinition;
      const revives = normalizeArray(definition?.effects).some(effect => (effect?.conditionId === "dead") && (Number(effect.levels) < 0));
      const targetHealing = divided.healing ? resolveActionHealing({
        healing: divided.healing,
        targetResolution: state.results?.targetResolution ?? null,
        actionContext,
        heals: target => revives || ![...(targetActorOf(services, target)?.statuses ?? [])].includes("dead")
      }) : null;
      if ( targetHealing && !targetHealing.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
          stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
          code: ACTION_RESOLVER_CODES.HEALING_FAILED,
          reason: targetHealing.code,
          data: {healingResolution: targetHealing}
        });
      }

      const targetDurability = targetHealing ? resolveHealingDurability({
        healing: divided.healing,
        durability: input.durability,
        healingResolution: targetHealing,
        actionContext,
        metadata: healingMetadata(state)
      }) : null;
      // Its own user's healing (ownHealing) beside its targets', on the card's rows and planned on its own: a creature that
      // also took this Action's damage is healed from what the damage leaves, as the commit rebases each plan in order.
      const healingResolution = targetHealing ? {...targetHealing, results: [...targetHealing.results, ...own.results],
        totals: {...targetHealing.totals, ...own.totals}} : {ok: true, code: "OK", results: own.results, totals: own.totals, failures: [], skipped: []};
      const durabilityResolution = (targetDurability || own.plans.length)
        ? {...(targetDurability ?? {ok: true, code: "OK", failures: [], skipped: []}),
          mutationPlans: [...(targetDurability?.mutationPlans ?? []), ...own.plans]} : null;
      if ( durabilityResolution && !durabilityResolution.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
          stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
          code: ACTION_RESOLVER_CODES.HEALING_FAILED,
          reason: durabilityResolution.code,
          data: {healingResolution, durabilityResolution}
        });
      }

      const healer = healerReward(input, lifeBondHealing(input, durabilityResolution?.mutationPlans ?? []));
      actionResult = addResolutionStep(actionResult, {
        stage: ACTION_RESOLUTION_STAGES.CONSEQUENCE,
        consequences: [{
          type: "healingResolved",
          healingResolution,
          ...(durabilityResolution ? {durabilityResolution} : {}),
          ...(healer.record ? {healerReward: healer.record} : {})
        }],
        mutationPlans: healer.plans,
        data: {
          healingResolution,
          ...(durabilityResolution ? {durabilityResolution} : {})
        }
      });

      return continueResolutionStage({
        state: stateWithActionResult(state, {
          input,
          actionResult,
          results: {healingResolution, ...(durabilityResolution ? {healingDurabilityResolution: durabilityResolution} : {})}
        }),
        data: {
          resultCount: healingResolution.results.length,
          mutationPlanCount: durabilityResolution?.mutationPlans?.length ?? 0
        }
      });
    }
  });
}

/**
 * An Action's effects as they land, each with what later rules read of the Action (`metadata`; an entry none of these
 * concerns stays as it is):
 * - `repeatSave`: an effect whose save is repeated (Hold Person) carries the save it repeats, so the creature rolls the
 *   same save at the end of each of its turns (foundry-v14-automation-dispatcher.mts). It keeps its own ability and DC
 *   (the Robe of Eyes' DC 11, a DC its user's statistics gave as it lands: repeatSaveMetadata) and takes what it leaves
 *   out from its Action's save; still without either, it is left as it is. The Action's tags too, so the repeated save is
 *   still against a spell (Magic Resistance) or a magical effect.
 * - `escapeDC: "save"` (Web's "check against your spell save DC"): the DC that save resolved to, which the common Escape
 *   rolls against (common-actions.mts). That DC, or its number, is raised by its user's `dc.escape` (`effects.escapeBonus`).
 * - `foundDC: "check"` (2024 Hide's "make note of your check's total, which is the DC for a creature to find you"): that
 *   check's judged total, which a search must meet (foundry-v14-search.mts).
 * - `spellLevel`: the level a spell was cast at (its slot's, else its own), for what ends spells by level (Dispel Magic).
 * - `tags`: its Action's tags beside its own (a union: a converter's `curse` stays): what a `Suppress` rule matches it by
 *   (a spell's `spell`, a magic item's `magical`) and what `ends: {tags}` ends.
 * - `resolutionIds`: an effect with an ending (effectEndings: its own `endsWhen` or its `metadata.endsWhen`) remembers the
 *   resolutions that applied it (this one and its ancestors), so the Action that brought it does not end it: the damage of
 *   the very hit that brought Knock Out's Unconscious (`damaged`, endEffectsWhenDamaged), or the very attack Stunning
 *   Strike's success answers (`attacked`, endEffectsWhenAttacked). So does one whose save repeats on damage, which that
 *   same hit's damage does not repeat (repeatSaveGroups), and one sustained by concentration: casting it again refreshes
 *   it in place, and the caster's earlier concentration, ending once this Action completes, must not end it
 *   (endEarlierConcentration). So does one of an Action that also `ends` statuses: it ends the earlier copy, never its own.
 * An entry lowering a condition's level (Greater Restoration's Exhaustion -1) ends part of an effect it did not make, so
 * it takes no `spellLevel` or `tags`: they would make the levels left its own.
 */
function landedEffects(effects, {save}, state) {
  if ( !effects?.conditions?.length ) return effects;
  const {saveResolution, checkResolution: check} = state.results ?? {};
  const saveDC = finiteNumber(save?.dc?.value ?? saveResolution?.results?.[0]?.dc?.value);
  // A check that succeeded without a roll (`automatic-success`) has no total: its own DC, the least a success shows.
  const checkTotal = finiteNumber(check?.total) ?? (check?.success ? finiteNumber(check.dc?.value ?? check.dc) : null);
  const cast = state.input?.concentrationCast;
  const spellLevel = castLevelOf(state);
  const strings = values => normalizeArray(values).filter(value => typeof value === "string");
  const tags = uniqueStrings(strings(state.actionDefinition?.tags));
  const resolutionIds = [state.id, ...normalizeArray(state.ancestry).map(entry => entry?.id)].filter(Boolean);
  return {...effects, conditions: effects.conditions.map(entry => {
    const metadata = entry?.metadata;
    const repeat = metadata?.repeatSave;
    const ability = repeat?.ability ?? save?.ability ?? save?.saveKey;
    const dc = finiteNumber(repeat?.dc) ?? saveDC;
    const definition = entry?.definition ?? entry?.conditionDefinitions?.[entry?.conditionId];
    const escapeDC = ((metadata?.escapeDC === "save") ? saveDC ?? NaN : Number(metadata?.escapeDC ?? NaN)) + (Number(effects.escapeBonus) || 0);
    // An affliction's own save (helpers/contagions.mjs) takes what it leaves out from the Action's, likewise.
    const fight = metadata?.affliction?.fight;
    const landed = {
      ...((fight && ((fight.ability == null) || (fight.dc == null))) ? {affliction: {...metadata.affliction,
        fight: {...fight, ability: fight.ability ?? save?.ability ?? save?.saveKey, dc: fight.dc ?? saveDC}}} : {}),
      ...((repeat && ability && (dc != null)) ? {repeatSave: {...repeat, ability, dc, ...(tags.length ? {tags} : {})}} : {}),
      ...((Number.isFinite(escapeDC) && (escapeDC !== metadata.escapeDC)) ? {escapeDC} : {}),
      ...(((metadata?.foundDC === "check") && (checkTotal != null)) ? {foundDC: checkTotal} : {}),
      ...((Number(entry?.levels) < 0) ? {} : {
        ...((spellLevel != null) ? {spellLevel} : {}),
        ...(tags.length ? {tags: uniqueStrings([...strings(metadata?.tags), ...tags])} : {})
      }),
      ...((entry?.concentration || definition?.replacesEarlier || (repeat?.onDamage === true)
        || state.actionDefinition?.ends?.statuses || effectEndings({definition, metadata}).length) ? {resolutionIds} : {})
    };
    // Which of several casts its creature keeps it is of (runtime `concentrationCast`).
    const sustained = (entry?.concentration && cast) ? {...entry, concentration: {...((typeof entry.concentration === "object")
      ? entry.concentration : {}), cast}} : entry;
    return Object.keys(landed).length ? {...sustained, metadata: {...metadata, ...landed}} : sustained;
  })};
}

/**
 * An effect's duration whose `value` is a ValueExpression, worked out as it lands on a creature (resolveActionEffects'
 * `durationOf`; one landing on nobody is never worked out nor rolled): Quivering Palm's days by Monk level, Magic Circle's
 * hours by cast level, read with its user (`actorSystem`) and the level it was cast at (`{type: "context", path:
 * "castLevel"}`). A lone dice expression (a Potion of Diminution's 1d4 hours) is rolled once for the effect by its user
 * (`duration:<effect>` in `drawn`, as an amount's dice; one not rolled yet joins `missing` once). One that can't be read,
 * or is not above 0 (a rolled total too), joins `unread`. A custom effect's duration is on its definition, a condition's
 * on its entry. shortcut: dice beside other terms ("1d4 + level") can't be read; upgrade by rolling each dice term.
 */
function effectDurations(state, input, drawn, missing, unread) {
  const work = (duration, request) => {
    if ( !duration?.value || (typeof duration.value !== "object") ) return duration;
    const context = {actorSystem: input.actorSystem ?? null, castLevel: castLevelOf(state)};
    const value = selectTableRows(duration.value, context);
    const key = `duration:${request.id}`;
    // No dice, or a number of them its user can't work out, is no duration (unread, below).
    if ( (value.type === "dice") && (Number(value.number ?? value.count ?? 1) > 0) ) {
      if ( !(key in drawn) ) {
        if ( !missing.some(entry => entry.key === key) ) missing.push({key, target: null, formula: formatFormula(value),
          label: request.conditionDefinitions?.[request.conditionId]?.name ?? request.id});
        return {...duration, value: 1};
      }
      const total = Number(drawn[key]) || 0;
      if ( !(total > 0) ) unread.push(request.id);
      return {...duration, value: total};
    }
    const worked = evaluateValueExpression(value, context);
    if ( !(worked.ok && (worked.value > 0)) ) unread.push(request.id);
    return {...duration, value: worked.ok ? worked.value : 0};
  };
  const expressed = duration => Boolean(duration?.value) && (typeof duration.value === "object");
  return (request, conditionDefinitions) => {
    const own = conditionDefinitions?.[request.conditionId];
    return {duration: expressed(request.duration) ? work(request.duration, request) : request.duration,
      conditionDefinitions: expressed(own?.duration)
        ? {...conditionDefinitions, [request.conditionId]: {...own, duration: work(own.duration, request)}} : conditionDefinitions};
  };
}

/** A target's Actor: by its lookup refs (a user's scene-less Token ref) first, else its Actor's own keys (`actor:<id>`). */
const targetActorOf = (services, target) => (services.targetActors ? resolveTargetLookupValue(services.targetActors, target) : null)
  ?? actorForTarget(services.targetActors, target);

/** What a row's or a damage part's `predicate` reads of its creature, null when no Actor stands for it. */
function targetStateOf(services) {
  return target => {
    const actor = targetActorOf(services, target);
    return actor ? relatedContext(actor) : null;
  };
}

/**
 * Its Dead rows without those on a creature warded from instant death (`durability.deathWardsByTarget`, the runtime's:
 * Death Ward), and the zeroHp record of each ward used, which ends it and shows it on the card as one that kept its
 * creature up. A ward this Action's own damage already used stops nothing. A Dead that needs its damage's drop to 0
 * (`whenDropped`) is not a death without damage.
 */
function withDeathWards(state, input, resolution) {
  const wards = input.durability?.deathWardsByTarget ?? {};
  const used = new Map();
  const warded = plan => {
    if ( (plan?.type !== "conditionEffect") || (plan.conditionId !== "dead") || !(Number(plan.levels) > 0) || plan.whenDropped ) return false;
    const key = rollModeTargetKey(plan.target);
    const ward = wards[key];
    if ( !ward || (state.results?.zeroHp ?? []).some(record => record.kept && (record.targetKey === key) && (record.effectUuid === ward.effectUuid)) ) return false;
    used.set(key, {targetKey: key, target: clonePlain(plan.target), name: ward.name, kept: true, instantDeath: true,
      ...(ward.effectUuid ? {effectUuid: ward.effectUuid} : {})});
    return true;
  };
  const mutationPlans = resolution.mutationPlans.filter(plan => !warded(plan));
  return {records: [...used.values()], effectResolution: used.size ? {...resolution, mutationPlans,
    conditionPlans: resolution.conditionPlans.filter(entry => !warded(entry.mutationPlan)),
    skipped: [...resolution.skipped, ...[...used.values()].map(({target, name}) => ({reason: `kept from death by ${name}`, target}))]} : resolution};
}

/**
 * The Hit Points creatures gain with their maximum (resolveActionEffects' `raised`: Aid), as plans to commit after the
 * effects that raise it: a creature at its old maximum gains them in full, as each plan is redone on its creature as it is
 * then (rebaseActorDurabilityMutationPlan). No healing (`notHealing`), so no "can't regain Hit Points" stops them and no
 * healing bonus adds to them. One already under the same effect gains only what this
 * one raises beyond it (Aid cast again: nothing). On the card beside what the Action healed. Null when no one gains any.
 */
function raisedHealing(state, services, raised, actionContext) {
  const gained = (raised ?? []).map(({target, total, conditionId}) => {
    const actor = conditionId ? targetActorOf(services, target) : null;
    const own = [...(actor?.effects ?? [])].find(effect => !effect.disabled && [...(effect.statuses ?? [])].includes(conditionId));
    return {target, total: total - raisedMaximum(own?.system?.ruleElements)};
  }).filter(entry => entry.total > 0);
  if ( !gained.length ) return null;
  const results = gained.map(({target, total}) => ({ok: true, code: "OK", target, components: [], total, byHealingType: {healing: total}}));
  const plans = resolveHealingDurability({healing: {}, actionContext, healingResolution: {ok: true, results}, metadata: {notHealing: true},
    durability: preparePlanningDurabilityOptions(state.input?.durability, services.targetActors, services.snapshotActor)})?.mutationPlans ?? [];
  const before = state.results?.healingResolution ?? {ok: true, code: "OK", results: [], totals: {}, failures: [], skipped: []};
  return {plans, healingResolution: {...before, results: [...before.results, ...results]}};
}

function createEffectStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.EFFECTS,
    run(state, services={}) {
      const input = preparedResolverInput(state);
      // With nobody targeted it runs only its user's own item rows, concentration effects and toggles (skippedWithoutTargets); any
      // other condition on its user is still skipped there.
      const effects = targetedNobody(state) ? ownUserRows(input.effects, state) : input.effects;
      if ( !shouldResolveEffects(effects) ) return continueResolutionStage({
        state: updateResolutionState(state, {input})
      });
      const planning = ensureActionPlanningResult(state, input);
      if ( planning.failed ) return planning.failed;
      const {actionContext} = planning;
      let {actionResult} = planning;

      // An effect's amount for each creature (`amount`: a Hit Point drain): the damage it took, or dice its user rolls for
      // it, kept in `input.drawn` as a draw's are so a resumed stage never rolls them again.
      const drawn = {...(state.input?.drawn ?? {})};
      const missing = [];
      const amountOf = effectAmounts(state, services, drawn, missing);
      const unread = [];
      const durationOf = effectDurations(state, input, drawn, missing, unread);
      const resolve = () => resolveActionEffects({
        effects: landedEffects(effects, input, state),
        targetResolution: state.results?.targetResolution ?? null,
        attackResolution: state.results?.attackResolution ?? null,
        saveResolution: state.results?.saveResolution ?? null,
        actionContext,
        // Who its damage reached (an effect `whenDamaged` is only theirs).
        damagedTargets: damagedTargetsOf(state),
        healedTargets: healedTargetsOf(state),
        amountOf,
        durationOf,
        // A row's predicate reads its creature as it is now: nothing this Action does is committed before this stage ends.
        stateOf: targetStateOf(services)
      });
      let effectResolution = resolve();
      // A duration its creature or cast can't give (a Monk level on a creature with none), or a roll of 0 or less, fails
      // rather than lasting forever.
      const unreadable = () => failActionPlanningStage({state, input, actionResult, stage: ACTION_RESOLUTION_STAGES.EFFECTS,
        code: ACTION_RESOLVER_CODES.EFFECTS_FAILED, reason: "EFFECT_DURATION_UNREADABLE", data: {effectIds: [...new Set(unread)]}});
      if ( unread.length ) return unreadable();
      let current = state;
      while ( missing.length ) {
        const {key, target, formula, label} = missing[0];
        const rolled = rollForTargets(current, {stageId: ACTION_PIPELINE_STAGE_IDS.EFFECTS, requestId: requestIdFor(current, key), formula,
          targets: target ? [target] : [], label, name: label, input: {...(state.input ?? {}), drawn}, targetKey: key, reason: `${label} is rolled as it lands.`});
        if ( rolled.stage ) return rolled.stage;
        drawn[key] = rolled.total;
        current = rolled.state;
        missing.length = 0;
        effectResolution = resolve();
      }
      if ( unread.length ) return unreadable();
      if ( !effectResolution.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
          stage: ACTION_RESOLUTION_STAGES.EFFECTS,
          code: ACTION_RESOLVER_CODES.EFFECTS_FAILED,
          reason: effectResolution.code,
          data: {effectResolution}
        });
      }
      const warded = withDeathWards(state, input, effectResolution);
      effectResolution = warded.effectResolution;
      const raised = raisedHealing(current, services, effectResolution.raised, actionContext);
      if ( raised?.plans.length ) effectResolution = {...effectResolution, mutationPlans: [...effectResolution.mutationPlans, ...raised.plans]};

      actionResult = addResolutionStep(actionResult, {
        stage: ACTION_RESOLUTION_STAGES.EFFECTS,
        consequences: [{
          type: "effectsResolved",
          effectResolution
        }],
        mutationPlans: effectResolution.mutationPlans,
        data: {effectResolution}
      });

      return continueResolutionStage({
        state: stateWithActionResult(current, {
          input: {...input, drawn},
          actionResult,
          results: {effectResolution, ...(raised ? {healingResolution: raised.healingResolution} : {}), ...(effectResolution.itemOutcomes?.length ? {itemOutcomes: effectResolution.itemOutcomes} : {}),
            ...(warded.records.length ? {zeroHp: [...(state.results?.zeroHp ?? []), ...warded.records]} : {})}
        }),
        data: {
          mutationPlanCount: effectResolution.mutationPlans.length
        }
      });
    }
  });
}

/**
 * How much of an effect's `amount` each creature gets: the damage its Action dealt it (`damage`: "all", or the types
 * counted), Temporary Hit Points it lost included as damagedTargetsOf counts them; the Temporary Hit Points its Action
 * gave it (`temporaryHealth`, temporaryHealthGiven); or its `formula`, rolled for it once
 * (`amount:<effect>:<token>` in `drawn`; one not rolled yet joins `missing` and is none for now). At most `cap`,
 * worked out on that creature as it is now (Harm: its Hit Point maximum less 1); a cap that can't be read is none.
 * shortcut: its stored health above the lowered maximum stays stored (derived data clamps it, and the next damage or
 * healing writes from that), so a drain the GM deletes by hand gives that back; upgrade by storing the clamp with the effect.
 */
function effectAmounts(state, services, drawn, missing) {
  // Its targets as they are now, read only for a cap.
  let systems;
  const systemsNow = () => (systems ??= preparePlanningDurabilityOptions(state.input?.durability || {}, services.targetActors,
    services.snapshotActor)?.targetSystems ?? null);
  return (spec, target, request) => {
    // One worked out on the Action's user is already in its rules (withUserAmount); one still here can't be read.
    if ( spec.expression ) return null;
    let amount;
    if ( spec.formula != null ) {
      const key = `amount:${request.id}:${rollModeTargetKey(target)}`;
      if ( !(key in drawn) ) {
        missing.push({key, target, formula: spec.formula,
          label: request.conditionDefinitions?.[request.conditionId]?.name ?? request.id});
        return null;
      }
      amount = Number(drawn[key]) || 0;
    } else if ( spec.temporaryHealth ) amount = temporaryHealthGiven(state, target);
    else amount = damageDealt(state, [target], spec.damage);
    if ( spec.cap == null ) return amount;
    const system = systemsNow() ? resolveTargetLookupValue(systemsNow(), target) : null;
    const cap = system ? evaluateValueExpression(spec.cap, {actorSystem: system, amount}) : null;
    return cap?.ok ? Math.min(amount, cap.value) : null;
  };
}

/**
 * The Temporary Hit Points this Action gave `target`: the pool its healing plan set (`temporary.to`) where that raised it,
 * else 0 (a larger pool it already had stays, and is not this Action's to take back: `temporaryHealthVanishes`).
 */
function temporaryHealthGiven(state, target) {
  return (state.mutationPlans ?? []).filter(entry => ["healing", "durabilityHealing"].includes(entry?.type) && (entry.plan?.ok !== false)
    && sameEffectTarget(entry.target, target)).reduce((given, entry) => {
    const temporary = entry.plan?.temporary;
    return ((Number(temporary?.to) || 0) > (Number(temporary?.from) || 0)) ? Math.max(given, Number(temporary.to)) : given;
  }, 0);
}

/**
 * The damage this Action dealt `targets` (its planned durabilityDamage), summed over the types counted (`types`: "all", or
 * a list), Temporary Hit Points they lost included (Q23): an effect's `amount` (effectAmounts) and a healing share's.
 */
function damageDealt(state, targets, types) {
  const counts = type => (types === "all") || normalizeArray(types).includes(type);
  return (state.mutationPlans ?? []).filter(entry => (entry?.type === "durabilityDamage") && (entry.plan?.ok !== false)
    && targets.some(target => sameEffectTarget(entry.target, target)))
    .reduce((sum, entry) => sum + Object.entries(entry.plan?.metadata?.damageResult?.byDamageType ?? {})
      .filter(([type]) => counts(type)).reduce((total, [, value]) => total + (Number(value) || 0), 0), 0);
}

/**
 * Its healing for its own user or the creature its user picked (`ownHealing`, `ownHealingTo`), for each entry some creature
 * earned (ownHealingEarned): its rolled or fixed amount, or its expression over the damage dealt to every creature that
 * earned it (`share`, `amount` in the expression; Q79). None comes to 0 (a save's success with no damage, an immunity).
 * Each is a healing result on its creature and a plan of its own (`{results, totals, plans}`), its creature's snapshot the
 * user's or its pick's (withCandidateDurability).
 */
function ownHealing(state, input) {
  const results = [];
  const plans = [];
  for ( const component of normalizeArray(input.ownHealing?.components) ) {
    const recipient = (component.appliesTo === "source") ? input.source : input.ownHealingTo?.[component.id];
    const earned = recipient ? healingEarned(state, input, component) : [];
    if ( !earned.length ) continue;
    const worked = component.share ? evaluateValueExpression(component.expression, {amount: damageDealt(state, earned, component.share.damage)})
      : {ok: true, value: component.amount};
    const amount = worked.ok ? Math.max(Math.trunc(Number(worked.value) || 0), 0) : 0;
    if ( !(amount > 0) ) continue;
    const [result] = resolveHealingTargets({components: [{id: component.id, amount, healingType: component.healingType}],
      targets: [recipient], context: {source: input.source ?? null}}).results;
    const system = sameCreature(recipient, input.source) ? input.actorSystem
      : resolveTargetLookupValue(input.durability?.targetSystems ?? {}, recipient);
    const plan = system ? createActorHealingMutationPlan(system, {healingResult: result, target: recipient, metadata: healingMetadata(state)}) : null;
    if ( !plan?.ok ) continue;
    results.push(result);
    plans.push({type: "durabilityHealing", resolver: "DurabilityResolver", targetRef: targetLookupRefs(recipient)[0] ?? null,
      target: clonePlain(recipient), plan});
  }
  return {results, plans, totals: Object.fromEntries(results.map(result => [result.target.id, result.total]))};
}

/**
 * A damaged creature that is concentrating checks to keep it (DC from the damage taken; ConcentrationResolver).
 * Each check is a save rolled by that creature's controller, one after another; a failed check ends every
 * effect that depends on that concentration in the same transaction as the damage. `input.concentration`
 * comes from the runtime: `{states, dependents: [{target, effects}], policy}`. A source that loses the concentration this
 * Action starts (`startingConcentration`) keeps none of its effects, and `results.concentrationResolution.startedLost`
 * tells the runtime to end what it sustains once it completes (its lasting area, summons, marker).
 * A creature the damage drops to 0 Hit Points can't concentrate any more, so it loses it without a save.
 */
function createConcentrationStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.CONCENTRATION,
    run(state) {
      const input = preparedResolverInput(state);
      const starting = startingConcentration(state, input);
      const concentration = starting ? {...(input.concentration ?? {}), states: starting.states} : input.concentration;
      if ( !concentration?.states || !state.results?.damageResolution ) return continueResolutionStage({state});
      const planningChecks = planConcentrationChecks({
        damageResolution: state.results.damageResolution,
        durabilityResolution: state.results.damageDurabilityResolution ?? null,
        concentrationStates: concentration.states,
        policy: concentration.policy ?? {}
      });
      if ( !planningChecks.checkRequests.length ) return continueResolutionStage({state});

      let current = state;
      const rolled = {...(concentration.rolled ?? {})};
      const dropped = new Set(normalizeArray(state.results.damageDurabilityResolution?.mutationPlans)
        .filter(entry => (entry.type === "durabilityDamage") && fallsToZero(entry.plan) && !keptUp(entry.plan))
        .map(entry => rollModeTargetKey(entry.target)));
      // What a payer already spent in this Action (a save's reroll, an attack's, a mode cancelled) counts too: every
      // offer was planned from one snapshot, so one Heroic Inspiration, Reaction or added die pays once per Action.
      const paid = new Set([...normalizeArray(current.results?.actionResult?.mutationPlans)
        .filter(plan => ["resourcePayment", "conditionEffect"].includes(plan?.type)), ...rollModeCancelPayments(input),
      ...Object.values(rolled).map(entry => entry.payment ?? {})].flatMap(spentPaths));
      for ( const [index, check] of planningChecks.checkRequests.entries() ) {
        if ( dropped.has(rollModeTargetKey(check.target)) ) rolled[check.id] = {lost: true};
        if ( rolled[check.id] ) continue;
        const requestId = requestIdFor(current, `concentration:${index + 1}`);
        const accepted = getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.ROLL});
        const rollRequest = accepted?.request?.payload?.rollRequest ?? concentrationRollRequest(current, check, requestId);
        if ( !accepted ) return waitResolutionStage({
          state: updateResolutionState(current, {
            input: {...input, concentration: {...concentration, rolled}},
            rollRequests: appendRollRequest(current.rollRequests, rollRequest)
          }),
          request: rollResolutionRequest(current, rollRequest, {stageId: ACTION_PIPELINE_STAGE_IDS.CONCENTRATION, rollKind: "concentration",
            payload: {targets: [check.target]}}),
          reason: "A concentration check is required before action resolution can continue."
        });
        const {fail, result} = acceptedRoll(current, accepted.response.value, rollRequest);
        if ( fail ) return fail;
        // Its offers, as on any save (inspirationReroll): asked before its roll is recorded, so a resumed stage records
        // it once. Each payer spends one pool or Reaction once in this stage, as the save stage's do.
        const roll = rollResultToResolverRoll(result);
        const offer = concentration.offersBySource?.[check.sourceRef];
        const reroll = offer ? inspirationReroll(current, {...input, concentration: {...concentration, rolled}}, {offer,
          failed: concentrationBroken(check, roll), judged: {against: check.dc}, key: `concentration:${index + 1}`, roll, paid, judge: tried => String(concentrationBroken(check, tried)),
          stageId: ACTION_PIPELINE_STAGE_IDS.CONCENTRATION, rollKind: "concentration", targets: [check.target],
          makeRollRequest: (suffix, extra=0, rollMode=null) => concentrationRollRequest(current, check, requestIdFor(current, suffix),
            {extra, rollMode})}) : {};
        if ( reroll.wait || reroll.fail ) return reroll.wait ?? reroll.fail;
        for ( const path of spentPaths(reroll.payment ?? {}) ) paid.add(path);
        // The failed save succeeds instead (`succeed`: Mind Sharpener), else it is judged on the new roll.
        // Its payment is kept with it, so a later check's wait keeps it; its point is kept when the save still fails
        // (`refundOnFail`), as on a save.
        const final = reroll.roll ?? roll;
        const pays = reroll.payment && !(reroll.refundOnFail && !reroll.succeed && concentrationBroken(check, final));
        rolled[check.id] = {total: final.total, natural: final.natural, shown: droppedD20(final), ...(reroll.succeed ? {maintained: true} : {}),
          ...(pays ? {payment: reroll.payment} : {})};
        current = updateResolutionState(current, rollRecorded(current, rollRequest, result,
          {type: "concentration-roll", roll, targetKey: check.targetRef}));
        if ( reroll.rollResult ) current = withRerolls(current, [{...reroll, rollResult: {...reroll.rollResult, targetKey: check.targetRef}}]);
      }

      const checks = resolveConcentrationCheckResults({
        checkRequests: planningChecks.checkRequests,
        results: planningChecks.checkRequests.map(check => concentrationResult(check, rolled[check.id]))
      });
      const lifecycle = normalizeArray(concentration.dependents).map(dependent => planEffectLifecycle({
        target: dependent.target,
        effects: dependent.effects,
        events: checks.breakEvents
      }));
      const mutationPlans = lifecycle.flatMap(entry => entry.mutationPlans ?? []);
      const planning = ensureActionPlanningResult(current, input);
      if ( planning.failed ) return planning.failed;
      const startedLost = !!starting && checks.decisions.some(decision => (decision.outcome === CONCENTRATION_OUTCOMES.BROKEN)
        && starting.refs.includes(decision.checkRequest?.targetRef) && [undefined, input.concentrationCast].includes(decision.cast));
      // Its own concentration effects, planned by the effects stage, are never created.
      const kept = startedLost ? {...planning.actionResult, mutationPlans: planning.actionResult.mutationPlans.filter(plan => !plan?.concentration)}
        : planning.actionResult;
      // What its offers cost, each paid by its payer in the Action's transaction.
      const payments = Object.values(rolled).map(entry => entry.payment).filter(Boolean);
      const actionResult = addResolutionStep(kept, {
        stage: ACTION_RESOLUTION_STAGES.EFFECTS,
        consequences: [{type: "concentrationResolved", checks}],
        mutationPlans: [...mutationPlans, ...payments],
        data: {concentration: checks}
      });
      return continueResolutionStage({
        state: stateWithActionResult(current, {
          input: {...input, concentration: {...concentration, rolled}},
          actionResult,
          results: {concentrationResolution: {checks, endedEffects: mutationPlans.length, ...(startedLost ? {startedLost} : {})}}
        }),
        data: {checkCount: planningChecks.checkRequests.length, endedEffects: mutationPlans.length}
      });
    }
  });
}

/** A Concentration check's result as ConcentrationResolver reads it: its roll, or kept (`maintained`) or lost (`lost`) outright. */
function concentrationResult(check, entry) {
  return {requestId: check.id, total: entry?.total, natural: entry?.natural, ...(entry?.maintained ? {maintained: true} : {}),
    ...(entry?.lost ? {lost: true} : {})};
}

/** Whether `roll` loses the concentration `check` tests, as ConcentrationResolver judges it. */
function concentrationBroken(check, roll) {
  return resolveConcentrationCheckResults({checkRequests: [check], results: [concentrationResult(check, roll)]})
    .decisions[0]?.outcome === CONCENTRATION_OUTCOMES.BROKEN;
}

/**
 * The source as concentrating on the concentration this Action starts, when the Action damages it (`sourceDamage`):
 * Overchannel's backlash comes once the spell is cast, so it threatens that spell, concentrating before or not. The
 * runtime's state for the source (its save bonus and roll mode) when it gave one, else a bare one. `{states, refs}` or null.
 */
function startingConcentration(state, input) {
  const source = input.source;
  if ( !source || !sourceDamageComponents(input).length
    || !startsConcentration(state.configuration?.effectiveDefinition ?? state.actionDefinition) ) return null;
  const states = input.concentration?.states ?? {};
  const refs = targetLookupRefs(source);
  const own = refs.map(ref => states[ref]).find(Boolean)
    ?? {concentrating: true, actorId: source.actorId ?? null, sourceRef: source.tokenId ? `token:${source.tokenId}` : null};
  return {states: {...states, ...Object.fromEntries(refs.map(ref => [ref, own]))}, refs};
}

/**
 * A creature the damage would drop to 0 Hit Points from above, with a rule keeping it up; massive damage only its ward
 * against instant death answers (`durability.deathWardsByTarget`: Death Ward, not Relentless Endurance)
 * (`durability.zeroHpByTarget`, worked out by the runtime): `set` keeps it at its hit points for a use (Relentless
 * Endurance); `save` asks its controller for a save, as concentration does, so the dice policy prompts or rolls it (DC:
 * its own, or `dcPlusDamage` + the damage: Undead Fortitude, which radiant damage or a critical hit bars). A use it pays
 * is paid on every attempt (Relentless Rage's DC rises). A creature still at 0 and hostile to the source gives it its
 * reward (`durability.onReduce`: Dark One's Blessing's Temporary Hit Points), once.
 * @returns {{durabilityResolution, plans, records, state, rolled}|{wait}|{fail}}
 */
export function zeroHpOutcomes(state, input, durabilityResolution) {
  const byTarget = input.durability?.zeroHpByTarget ?? {};
  const wards = input.durability?.deathWardsByTarget ?? {};
  // A reaction's own (`rider.leaveAt`), already paid for: it answers first, massive damage too, and spends no rule of the creature's.
  const leftAt = input.durability?.leftAtByTarget ?? {};
  const onReduce = input.durability?.onReduce ?? null;
  // What its dealer's rules make of a drop (dropVerdict), kept on each plan so a drop only the commit makes is judged alike.
  const verdicts = input.durability?.dropVerdictsByTarget ?? {};
  const entries = (durabilityResolution?.mutationPlans ?? []).map(entry => {
    const verdict = ((entry.type === "durabilityDamage") && entry.plan) ? verdicts[rollModeTargetKey(entry.target)] : null;
    return verdict ? {...entry, plan: {...entry.plan, metadata: {...entry.plan.metadata, dropVerdict: verdict}}} : entry;
  });
  const none = {durabilityResolution, plans: [], records: [], state, rolled: null};
  if ( !entries.length || (!onReduce && ![byTarget, wards, leftAt, verdicts].some(rules => Object.keys(rules).length)) ) return none;
  const critical = new Set((state.results?.attackResolution?.hits ?? []).filter(hit => hit.outcome === "criticalHit")
    .map(hit => rollModeTargetKey(hit.target)));
  const rolled = {...(input.zeroHpRolled ?? {})};
  let current = state;
  const plans = [];
  const records = [];
  let rewarded = false;
  const mutationPlans = [];
  // What this Action's rescues spent already, per payer and path: a use several creatures share (an effect's giver's,
  // `poolOf: "source"`) or one creature's second drop in it (another ray) is there only while its pool holds it.
  const spent = new Map();
  const spentKey = (payment, entry) => `${payment.payerRef}:${entry.path}`;
  const affordable = payment => (payment?.plan?.payments ?? []).every(entry => !Number.isFinite(entry.from)
    || ((entry.from - (spent.get(spentKey(payment, entry)) ?? 0)) >= (entry.from - entry.to)));
  for ( const entry of entries ) {
    const plan = entry.plan;
    if ( (entry.type !== "durabilityDamage") || !plan || !fallsToZero(plan) ) {
      mutationPlans.push(entry);
      continue;
    }
    const key = rollModeTargetKey(entry.target);
    const verdict = verdicts[key] ?? null;
    // Damage that leaves its target at 1 Hit Point does so whatever else could, which is not spent.
    const rule = leftAt[key] ?? ((verdict?.leavesOne != null) ? {name: verdict.leavesOne, mode: "set", hitPoints: 1} : (dropsToZero(plan) ? byTarget : wards)[key]);
    const byType = plan.metadata?.damageResult?.byDamageType ?? {};
    const barred = (verdict?.leavesOne == null) && standsNoChance(rule, {critical: critical.has(key), byType, verdict});
    let kept = false;
    if ( rule && !barred && (!rule.payment || affordable(rule.payment)) ) {
      if ( rule.mode === "save" ) {
        if ( !rolled[key] ) {
          const requestId = requestIdFor(current, `zero-hp:${key}`);
          const accepted = getResolutionResponse(current, {requestId, type: RESOLUTION_REQUEST_TYPES.ROLL});
          const rollRequest = accepted?.request?.payload?.rollRequest
            // Asked of its controller as a Concentration save is.
            ?? concentrationRollRequest(current, {...rule, target: entry.target}, requestId, {metadata: {rollKind: "zero-hp"}});
          if ( !accepted ) return {wait: waitResolutionStage({
            state: updateResolutionState(current, {input: {...input, zeroHpRolled: rolled},
              rollRequests: appendRollRequest(current.rollRequests, rollRequest)}),
            request: rollResolutionRequest(current, rollRequest, {stageId: ACTION_PIPELINE_STAGE_IDS.DAMAGE, rollKind: "zero-hp",
              payload: {targets: [entry.target]}}),
            reason: `${rule.name}: a save is required before the damage is applied.`})};
          const {fail, result} = acceptedRoll(current, accepted.response.value, rollRequest);
          if ( fail ) return {fail};
          rolled[key] = {total: result.total, natural: result.natural};
          current = updateResolutionState(current, rollRecorded(current, rollRequest, result,
            {type: "zero-hp-roll", roll: rollResultToResolverRoll(result), targetKey: key}));
        }
        const dc = rule.dc ?? ((Number(rule.dcPlusDamage) || 0) + (Number(plan.amount) || 0));
        kept = Number(rolled[key].total) >= dc;
        records.push({targetKey: key, target: clonePlain(entry.target), name: rule.name, dc, total: rolled[key].total, kept,
          hitPoints: kept ? rule.hitPoints : 0});
      } else {
        kept = true;
        records.push({targetKey: key, target: clonePlain(entry.target), name: rule.name, kept, hitPoints: rule.hitPoints,
          ...(rule.effectUuid ? {effectUuid: rule.effectUuid} : {}),
          // A Phase begins once the damage commits (its flag set on `actorUuid`).
          ...(rule.flag ? {flag: rule.flag, actorUuid: rule.actorUuid ?? null} : {})});
      }
      for ( const payment of rule.payment?.plan?.payments ?? [] ) {
        if ( Number.isFinite(payment.from) ) spent.set(spentKey(rule.payment, payment), (spent.get(spentKey(rule.payment, payment)) ?? 0) + (payment.from - payment.to));
      }
      // Paid only if the damage as it commits still drops it (executeActionMutationTransaction's whenDropped).
      if ( rule.payment ) plans.push({type: "resourcePayment", resolver: "ResourceResolver", plan: rule.payment.plan,
        payerRef: rule.payment.payerRef, whenDropped: {targets: [clonePlain(entry.target)]}});
    }
    if ( kept ) {
      const to = Math.min(rule.hitPoints, Number(plan.max) || rule.hitPoints);
      mutationPlans.push({...entry, plan: {...plan, to, updates: {...plan.updates, [plan.path]: to}}});
      continue;
    }
    mutationPlans.push(entry);
    if ( onReduce && !rewarded && dropsToZero(plan) && (!onReduce.hostileOnly || (onReduce.hostileKeys ?? []).includes(key)) ) {
      rewarded = true;
      const amount = Number(onReduce.temporaryHitPoints) || 0;
      const reward = createActorHealingMutationPlan(input.actorSystem ?? {}, {healingResult: {total: amount,
        byHealingType: {temporary: amount}}, target: input.source ?? null});
      if ( reward?.ok ) {
        // Given only if a creature it may come from is still at 0 once the damage commits, rebased on its health then.
        // shortcut: no reward is planned when none dropped at planning, so a drop only the commit makes gives none; plan
        // it with every eligible creature listed if that shows in play.
        const eligible = entries.filter(other => (other.type === "durabilityDamage") && other.plan
          && (!onReduce.hostileOnly || (onReduce.hostileKeys ?? []).includes(rollModeTargetKey(other.target))));
        plans.push({type: "durabilityHealing", resolver: "DurabilityResolver", targetRef: onReduce.sourceRef,
          target: clonePlain(input.source ?? null), plan: reward,
          whenDropped: {targets: eligible.map(other => clonePlain(other.target)), down: true}});
        records.push({targetKey: key, name: onReduce.name, temporaryHitPoints: amount});
      }
    }
  }
  return {durabilityResolution: {...durabilityResolution, mutationPlans}, plans, records, state: current,
    rolled: Object.keys(rolled).length ? rolled : null};
}

/**
 * Its effect plans as the commit left them: one whose drop to 0 no longer held (whenDropped) wrote nothing, so the card
 * shows none.
 */
function committedEffects(effects, mutationPlans) {
  if ( !normalizeArray(effects.mutationPlans).some(plan => plan?.whenDropped) ) return effects;
  const key = plan => JSON.stringify([plan?.metadata?.effectDefinitionId ?? null, plan?.conditionId ?? null, rollModeTargetKey(plan?.target)]);
  const kept = new Set(normalizeArray(mutationPlans).filter(plan => plan?.whenDropped).map(key));
  const holds = plan => !plan?.whenDropped || kept.has(key(plan));
  return {...effects, mutationPlans: effects.mutationPlans.filter(holds),
    conditionPlans: normalizeArray(effects.conditionPlans).filter(entry => holds(entry?.mutationPlan))};
}

/**
 * Its zeroHp records as the commit left them (each damage plan rebased on its creature's health then): one kept up whose
 * damage no longer drops it was not kept (no ward ends, no phase begins, the card shows none), and Dark One's Blessing's
 * record goes with a reward its whenDropped left out.
 */
function committedZeroHp(records, mutationPlans) {
  const plans = normalizeArray(mutationPlans);
  const rewarded = plans.some(entry => (entry?.type === "durabilityHealing") && entry.whenDropped);
  return records.flatMap(record => {
    if ( Object.hasOwn(record, "temporaryHitPoints") ) return rewarded ? [record] : [];
    // A ward against instant death answered no damage.
    if ( (record.kept !== true) || record.instantDeath ) return [record];
    const own = plans.filter(entry => (entry?.type === "durabilityDamage") && entry.plan && (rollModeTargetKey(entry.target) === record.targetKey));
    const kept = !own.length || own.some(({plan}) => keptUp(plan));
    return [kept ? record : {...record, kept: false, hitPoints: 0}];
  });
}

/**
 * Its caster's reward for healing another creature (`durability.onHeal`, the runtime's: Blessed Healer's 2 + the slot's
 * level), once, when some creature other than it regained Hit Points.
 */
function healerReward(input, plans) {
  const onHeal = input.durability?.onHeal ?? null;
  const amount = Math.trunc(Number(onHeal?.hitPoints) || 0);
  if ( !(amount > 0) || !input.source ) return {plans, record: null};
  const own = entry => sameCreature(entry?.target, input.source);
  const healed = entry => (Number(entry?.plan?.to) || 0) > (Number(entry?.plan?.from) || 0);
  // A steed's Life Bond healing is its own feature's, not this spell's healing of another creature.
  if ( !plans.some(entry => !own(entry) && !entry?.lifeBond && healed(entry)) ) return {plans, record: null};
  const rewarded = withMoreHealing(plans, amount, {target: input.source, system: input.actorSystem, sourceRef: onHeal.sourceRef});
  return {plans: rewarded, record: (rewarded === plans) ? null : {name: onHeal.name ?? "", hitPoints: amount}};
}

/**
 * `plans` with `amount` more Hit Points for `target`: on top of its own healing plan when it has one (two plans from the
 * same starting Hit Points would overwrite each other), else a plan of its own (`extra` its marks). The same list when
 * it can't be healed.
 */
function withMoreHealing(plans, amount, {target, system, sourceRef}, extra={}) {
  const own = plans.find(entry => sameCreature(entry?.target, target));
  if ( own?.plan?.path ) {
    const to = Math.min(Number(own.plan.max) || Infinity, (Number(own.plan.to) || 0) + amount);
    return plans.map(entry => ((entry !== own) ? entry : {...entry, plan: {...entry.plan, to, amount: entry.plan.amount + amount,
      updates: {...entry.plan.updates, [entry.plan.path]: to}}}));
  }
  const plan = createActorHealingMutationPlan(system ?? {}, {healingResult: {total: amount, byHealingType: {healing: amount}}, target});
  return plan?.ok ? [...plans, {type: "durabilityHealing", resolver: "DurabilityResolver", targetRef: sourceRef,
    target: clonePlain(target), plan, ...extra}] : plans;
}

/**
 * Life Bond (`durability.lifeBonds`, the runtime's: a Find Steed steed within 5 feet of its summoner): each bonded steed
 * regains the Hit Points its summoner regained from this spell, on top of any it regains itself.
 */
function lifeBondHealing(input, plans) {
  return (input.durability?.lifeBonds ?? []).reduce((result, bond) => {
    const caster = result.find(entry => entry?.plan && (entry.target?.tokenId === bond.casterTokenId));
    const amount = caster ? (Number(caster.plan.to) || 0) - (Number(caster.plan.from) || 0) : 0;
    return (amount > 0) ? withMoreHealing(result, amount, {target: bond.target, system: bond.actorSystem, sourceRef: bond.sourceRef},
      {lifeBond: true}) : result;
  }, plans);
}

/** Whether two creature refs name the same creature: its Token when both name one, else its Actor. */
function sameCreature(left, right) {
  if ( left?.tokenId && right?.tokenId ) return left.tokenId === right.tokenId;
  return Boolean(left?.actorId && (left.actorId === right?.actorId));
}

/**
 * A Concentration save's roll: its bonus and its bonus dice (Bless, Synaptic Static's 1d4 off: `check.saveDice`). A
 * reroll an offer gives may add its own `extra` bonus or `rollMode` (Countercharm's Advantage, a source beside its own).
 * Rolled as a save (its save modes apply), named on the card as what it is (`metadata`: a save to stay up at 0 Hit
 * Points, Relentless Rage's, is asked here too).
 */
function concentrationRollRequest(state, check, requestId, {extra=0, rollMode=null,
  metadata={rollKind: "concentration", ...(check.name ? {labelKey: "WILDPATH.CHAT.Roll.ConcentrationOn", labelName: check.name}
    : {labelKey: "WILDPATH.CHAT.Roll.Concentration"})}}={}) {
  // The DC stays on the authority (the chooser projection never sends it); the roller sees a plain save.
  const bonus = Number.isFinite(check.saveBonus) ? check.saveBonus + extra : (extra || null);
  const dice = bonusDiceRequest(check.saveDice, {known: bonus != null, value: bonus});
  // Its d20's floor (Starry Form's Dragon: `check.naturalMinimum`), its bonus dice kept.
  const floor = naturalMinimumRequest(check.naturalMinimum, dice.definition);
  const mode = rollMode ? combineRollModes([check.rollMode, rollMode].filter(Boolean)) : check.rollMode;
  return createD20RollRequest({
    id: requestId,
    resolutionId: state.id,
    type: ROLL_TYPES.SAVING_THROW,
    modifier: bonus ?? 0,
    modifiers: bonus == null ? [] : [{id: "save-modifier", value: bonus}],
    ...(mode ? {rollMode: mode} : {}),
    source: check.target,
    target: state.source ?? null,
    chooser: ROLL_AUTHORITY.TARGET_CONTROLLER,
    authority: {kind: ROLL_AUTHORITY.TARGET_CONTROLLER},
    ...((floor.definition ?? dice.definition) ? {definition: floor.definition ?? dice.definition} : {}),
    expected: {validateTotalFromNatural: bonus != null, modifierTotal: bonus, ...(dice.expected ?? {}), ...floor.expected},
    metadata: {actionDefinitionId: state.actionDefinition?.id ?? null, ability: check.ability, ...breakdownOf(check.breakdown), ...metadata}
  });
}

/**
 * The Action as a payment sees it: with the tags a Forbid tests it by (actionTags), so a limited extra Action's predicate
 * (GrantResource `actions`: Haste's Dash or one attack) reads them as they are, not only the definition's own.
 */
function paymentAction(state, action) {
  return {...(action ?? {}), tags: actionTags(state.actionDefinition)};
}

/**
 * Its creature's payment for the Action: checked before anything is rolled, and made at the end. A cost worked out from
 * the event it answers (costsAtEvent: an Ioun Stone's levels) with no event to read can't be paid.
 */
function actionPayment(state, input, action, policies) {
  const costs = state.actionDefinition ? costsAtEvent(state.actionDefinition.costs, state.sourceEvent, input.actorSystem) : undefined;
  if ( costs === null ) return {ok: false, code: "EVENT_REQUIRED"};
  return resolveActorResourcePayment({
    actorSystem: input.actorSystem,
    cost: actionActivationCost(input.action, state.actionDefinition && {...state.actionDefinition, costs}),
    action: paymentAction(state, action),
    policies,
    selectedPaymentOptionId: input.selectedPaymentOptionId ?? null,
    selectedPaymentPlan: state.configuration?.selectedPaymentPlan ?? input.configuration?.selectedPaymentPlan ?? null
  });
}

/**
 * What a counter (`counters`) tells the Action it cancels, with a save (Counterspell) or without (an Ioun Stone of
 * Absorption); its `wastes` rides along, for afterCountered to spend that Action's whole cost.
 */
function counteredDirective(definition) {
  return {type: "cancel-parent", code: "COUNTERED", reason: `${definition?.label ?? "A reaction"} stopped it.`,
    data: definition?.wastes ? {wastes: true} : {}};
}

function createPaymentStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.PAYMENT,
    run(state, services={}) {
      const input = preparedResolverInput(state);
      const planning = ensureActionPlanningResult(state, input);
      if ( planning.failed ) return planning.failed;
      const {actionContext} = planning;
      let {actionResult} = planning;

      const payment = actionPayment(state, input, actionContext.action, actionContext.policies);
      if ( !payment.ok ) {
        return failActionPlanningStage({
          state,
          input,
          actionResult,
          stage: ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
          code: ACTION_RESOLVER_CODES.PAYMENT_UNAVAILABLE,
          reason: payment.code,
          data: {payment}
        });
      }

      // A companion's Action may also cost the controller commanding it; that payment commits with the rest.
      const controllerCost = actionDefinitionActivationCost({costs: state.actionDefinition?.controllerCosts});
      let controllerPayment = null;
      if ( controllerCost.allOf?.length || controllerCost.anyOf?.length ) {
        controllerPayment = input.controller?.actorSystem ? resolveActorResourcePayment({
          actorSystem: input.controller.actorSystem,
          cost: controllerCost,
          action: paymentAction(state, actionContext.action),
          policies: actionContext.policies
        }) : {ok: false, code: "CONTROLLER_REQUIRED"};
        if ( !controllerPayment.ok ) {
          return failActionPlanningStage({
            state,
            input,
            actionResult,
            stage: ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
            code: ACTION_RESOLVER_CODES.PAYMENT_UNAVAILABLE,
            reason: controllerPayment.code,
            data: {payment: controllerPayment, payer: "controller"}
          });
        }
      }

      // Boon of Spell Recall: a roll of its slot's level keeps the slot. The plan still names the slot (the spell was cast
      // with it, at its level: Blessed Healer, recordCastLevel); only the slot's spending leaves the mutation.
      const recall = slotRecallRoll(state, input, payment.paymentPlan);
      if ( recall?.wait ) return recall.wait;
      if ( recall?.kept ) payment.mutationPlan = createActorResourceMutationPlan(input.actorSystem,
        {...payment.paymentPlan, resources: payment.paymentPlan.resources.filter(entry => entry !== recall.slot)});
      // The pools the Action refills (Multiattack) join its payment, their dice ("regains 1d4 charges") rolled only once it
      // is known to refill them and not be refused.
      const refilled = restores => withResourceRestores(input.actorSystem, payment.mutationPlan, restores,
        state.actionDefinition?.costs, {event: state.sourceEvent});
      const restores = state.actionDefinition?.restores ?? [];
      const planned = refilled(restores);
      const regained = rolledRestores(state, input, restores, planned);
      if ( regained.stop ) return regained.stop;
      payment.mutationPlan = regained.rolls.length ? refilled(regained.restores) : planned;
      if ( !payment.mutationPlan?.ok ) {
        return failActionPlanningStage({state, input, actionResult, stage: ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
          code: ACTION_RESOLVER_CODES.PAYMENT_UNAVAILABLE, reason: payment.mutationPlan?.code ?? "RESOURCE_FULL", data: {payment}});
      }
      // What it gives back to or takes from its targets' pools, on each of them, with the rest.
      const touched = targetPoolPlans(state, input, services);
      if ( touched.stop ) return touched.stop;

      const paymentRequiredEvent = createActionLifecycleEvent(actionContext, {
        type: AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED,
        phase: AUTOMATION_EVENT_PHASES.BEFORE,
        data: {
          paymentPlan: payment.paymentPlan,
          mutationPlan: payment.mutationPlan
        }
      });
      actionResult = addResolutionStep(actionResult, {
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
        }, ...(controllerPayment ? [{
          type: "resourcePayment",
          resolver: "ResourceResolver",
          plan: controllerPayment.mutationPlan,
          payerRef: input.controller.actorRef
        }] : []), ...oncePerTurnPlans(state.metadata?.once), ...attackOpeningPlans(state.actionDefinition, payment.paymentPlan,
          {attacked: input.targets, hits: state.results?.attackResolution?.hits}),
        // One spell slot per turn: a slot Boon of Spell Recall kept was not expended.
        ...((castsWithSlot(payment.paymentPlan, state.actionDefinition?.tags) && !recall?.kept) ? oncePerTurnPlans(input.actorSystem?.slotTurn) : []),
        // A roll's mode cancelled before its d20 (Restore Balance), paid by the creature that cancelled it.
        ...rollModeCancelPayments(input), ...touched.plans],
        data: {
          paymentPlan: payment.paymentPlan,
          discovery: payment.discovery,
          ...(recall ? {slotRecall: {level: recall.level, total: recall.total, kept: recall.kept}} : {}),
          ...(controllerPayment ? {controllerPaymentPlan: controllerPayment.paymentPlan} : {})
        }
      });

      // A rider gated on its own save (`saveOutcomePolicy`: "failure" for a Goblin Hexer's Jinx) does nothing, and rolls
      // nothing, unless some creature it targeted had that outcome; its Reaction is still spent.
      const gate = state.actionDefinition?.rider?.saveOutcomePolicy;
      const own = (gate && !state.results?.saveResolution?.[(gate === "success") ? "successes" : "failures"]?.length)
        ? null : state.actionDefinition?.rider;
      // Cutting Words: its die is rolled once it is paid for, and that much comes off the attack it answers. Stone's
      // Endurance: its roll comes off the damage of the attack it answers.
      const penalty = riderRoll(state, input, own?.attackPenalty, "penalty");
      if ( penalty?.wait ) return penalty.wait;
      // All of it (`all`), so nothing to roll.
      const reduction = own?.reduceDamage?.all ? null : riderRoll(state, input, own?.reduceDamage, "reduction");
      if ( reduction?.wait ) return reduction.wait;
      // Cutting Words on a damage roll: its die comes off that roll.
      const damagePenalty = riderRoll(state, input, own?.damagePenalty, "damage-penalty");
      if ( damagePenalty?.wait ) return damagePenalty.wait;
      // Mirror Image: its dice for the duplicates; at `atLeast` or more, the hit on its creature lands on a duplicate.
      const decoy = riderRoll(state, input, own?.missChance, "miss-chance");
      if ( decoy?.wait ) return decoy.wait;
      // Cloud Rune, Protective Bond: the creature that takes the damage instead, its creature's pick when there are several.
      const redirect = redirectChoice(state, services, own?.redirectDamage);
      if ( redirect?.wait ) return redirect.wait;
      // Nobody may take it (Q47: the one who could moved or fell since it was offered): it fails before it is paid for, so
      // its Reaction and its item's use are not spent, and the Action it answers goes on unchanged.
      if ( own?.redirectDamage && (typeof services?.redirectCandidates === "function") && !redirect?.candidate ) {
        return failActionPlanningStage({state, stage: ACTION_RESOLUTION_STAGES.TARGETING, code: ACTION_RESOLVER_CODES.TARGETING_FAILED,
          reason: "No creature can take the damage instead."});
      }
      // Projected Ward: its own pool takes the damage, so its creature is found as a damage target is (the pool's payer).
      const ward = own?.absorbFromPool?.pool ? redirectChoice(state, services, {to: "self"}) : null;
      // Its creature not found (no runtime listing it, or it is gone): its pool can take nothing, so it fails unpaid.
      if ( own?.absorbFromPool?.pool && !ward?.candidate ) {
        return failActionPlanningStage({state, stage: ACTION_RESOLUTION_STAGES.TARGETING, code: ACTION_RESOLVER_CODES.TARGETING_FAILED,
          reason: "No pool can take the damage."});
      }
      const rider = own
        ? {...clonePlain(own), ...(penalty ? {attackPenalty: penalty.total} : {}),
          ...(ward?.candidate ? {absorbFromPool: {...clonePlain(own.absorbFromPool), payer: ward.candidate}} : {}),
          ...(reduction ? {reduceDamage: (own.reduceDamage.types || own.reduceDamage.afterResistance) ? {amount: reduction.total,
            ...(own.reduceDamage.types ? {types: own.reduceDamage.types} : {}), ...(own.reduceDamage.afterResistance ? {afterResistance: true} : {})}
            : reduction.total} : {}), ...(damagePenalty ? {damagePenalty: damagePenalty.total} : {}),
          ...(redirect?.candidate ? {redirectTo: redirect.candidate} : {}),
          // Numbers its own creature's data decides, worked out as it pays.
          ...Object.fromEntries(["leaveAt", "reducePush"].filter(key => own[key] && (typeof own[key] === "object"))
            .map(key => [key, riderNumber(own[key], input)])),
          // How many dice it rolls again, by its own creature's numbers (Empowered Spell's kind, bought with charges).
          ...(own.rerollDamage ? {rerollDamage: {...clonePlain(own.rerollDamage), count: Math.trunc(Number((typeof own.rerollDamage.count === "object")
            ? evaluateValueExpression(own.rerollDamage.count, {actorSystem: input.actorSystem ?? null}).value : own.rerollDamage.count) || 0)}} : {}),
          ...(decoy ? {missChance: {...clonePlain(own.missChance), total: decoy.total,
            missed: decoy.total >= (Number(own.missChance.atLeast) || 1),
            // The reaction that made the decoy, so only its own effect loses a duplicate (spendDecoys).
            from: state.actionDefinition.id ?? null,
            // Its creature, keyed as the attack keys its targets.
            targetKey: rollModeTargetKey(state.source) || String(state.source?.actorId ?? "")}} : {})}
        : null;
      // Its dice are rolls of its own, on its card like any other (Mirror Image's d6s, a Cutting Words die).
      const riderRolls = [recall, ...regained.rolls, ...touched.rolls, penalty, reduction, damagePenalty, decoy].map(entry => entry?.rollResult).filter(Boolean);
      // A reaction that counters with no save (an Ioun Stone of Absorption) cancels the Action it answers once it is paid
      // for, whatever rider it also has, unless its check failed (a check gates it as it gates `stabilize`).
      const definition = state.actionDefinition ?? {};
      const cancels = (definition.counters === true) && !definition.save && (state.results?.checkResolution?.success !== false);
      const directive = cancels ? counteredDirective(definition) : (rider ? {type: "augment", data: rider} : null);
      return continueResolutionStage({
        state: stateWithActionResult(riderRolls.length ? {...state, rollResults: [...(state.rollResults ?? []), ...riderRolls]} : state, {
          input,
          actionResult,
          // A reaction with a rider (Cunning Strike) changes the Action it answers once it is paid for.
          results: {paymentResolution: payment, ...(directive ? {parentDirective: directive} : {})}
        }),
        data: {
          paymentPlan: payment.paymentPlan,
          mutationPlanCount: actionResult.mutationPlans.length
        }
      });
    }
  });
}

function createReadyToCommitStage() {
  return createResolutionPipelineStage({
    id: ACTION_PIPELINE_STAGE_IDS.READY_TO_COMMIT,
    run(state) {
      return completeResolutionStage({
        state,
        status: RESOLUTION_STATE_STATUS.READY_TO_COMMIT,
        code: ACTION_PIPELINE_CODES.OK,
        data: {
          mutationPlanCount: state.mutationPlans.length,
          eventCount: state.events.length
        }
      });
    }
  });
}

/* -------------------------------------------- */

function ensureActionPlanningResult(state, input=preparedResolverInput(state)) {
  const existing = state.results?.actionResult;
  if ( existing?.context ) return {
    actionContext: existing.context,
    actionResult: existing
  };

  const definitionValidation = state.validation?.find(entry => entry?.type === "action-definition") ?? null;
  const actionContext = createActionContext({
    ...(input.context ?? {}),
    action: actionRef(input.action, state.actionDefinition, definitionValidation),
    source: input.source ?? state.source,
    targets: (input.targets?.length ? input.targets : input.context?.targets ?? []),
    policies: {...(input.context?.policies ?? {}), ...(input.policies ?? {})}
  });
  const actionResult = beginActionResult(actionContext);
  if ( actionResult.status === ACTION_RESULT_STATUS.FAILED ) {
    return {
      failed: failResolutionStage({
        state: stateWithActionResult(state, {input, actionResult}),
        code: actionResult.code,
        reason: actionResult.errors[0]?.reason ?? actionResult.code,
        errors: actionResult.errors,
        data: {actionResult}
      })
    };
  }
  return {actionContext, actionResult};
}

function stateWithActionResult(state, {
  input=state.input,
  actionResult,
  results={},
  targets=null,
  targetSet=null,
  targetRefinement=null
}={}) {
  return updateResolutionState(state, {
    input,
    actionContext: actionResult.context,
    targets: targets ?? state.targets,
    targetSet: targetSet ?? state.targetSet,
    targetRefinement: targetRefinement ?? state.targetRefinement,
    mutationPlans: actionResult.mutationPlans,
    events: actionResult.events,
    results: {
      ...state.results,
      ...results,
      actionResult
    }
  });
}

function failActionPlanningStage({
  state,
  input=state.input,
  actionResult=null,
  stage=null,
  code=ACTION_PIPELINE_CODES.ACTION_PLANNING_FAILED,
  reason=null,
  errors=[],
  data={}
}={}) {
  let result = actionResult;
  if ( !result ) {
    const planning = ensureActionPlanningResult(state, input);
    if ( planning.failed ) return planning.failed;
    result = planning.actionResult;
  }

  const failedResult = failActionResult(result, {
    stage,
    code,
    reason,
    errors,
    data
  });
  return failResolutionStage({
    state: stateWithActionResult(state, {input, actionResult: failedResult}),
    code,
    reason,
    errors: failedResult.errors,
    data: {
      ...data,
      actionResult: failedResult
    }
  });
}

function invalidActionDefinitionValidation(state) {
  const validation = state.validation?.find(entry => entry?.type === "action-definition") ?? null;
  return validation && validation.ok === false ? validation : null;
}

function rangeDefinitionFromInput(input) {
  return input.context?.rangeDefinition
    ?? input.range
    ?? input.targeting?.range
    ?? input.attack?.range
    ?? input.action?.system?.definition?.range
    ?? null;
}

/**
 * Its targets' sizes and distances from its source in feet, by Token id (`relations.<tokenId>`: Retaliation's "within 5
 * feet of you"; from its source's own space, wherever the Action was used from), and the first target's size (`targetSize`: Eldritch Smite's "Huge or smaller").
 */
function targetRelations(input, targets) {
  const source = input.context?.spatial?.ownFootprint ?? input.context?.spatial?.sourceFootprint;
  const gridDistance = finiteNumber(input.context?.spatial?.gridDistance);
  const relations = {};
  for ( const target of targets ) {
    const key = target?.tokenId ?? target?.id;
    if ( !key ) continue;
    const refs = targetLookupRefs(target);
    const entry = targetFootprintEntries(input).find(candidate => sameTargetRefs(targetLookupRefs(candidate?.target ?? candidate), refs)
      || ((candidate?.id != null) && (candidate.id === target?.id)));
    const footprint = targetFootprintForContext(input, {target});
    relations[key] = {size: entry?.size ?? null,
      distance: (source && footprint && gridDistance) ? feetApart(source, footprint, gridDistance) : null};
  }
  const first = targets[0] ? relations[targets[0].tokenId ?? targets[0].id] : null;
  return Object.keys(relations).length ? {relations, targetSize: first?.size ?? null} : {};
}

function targetFootprintForContext(input, targetContext) {
  const target = targetContext?.target ?? targetContext;
  const refs = targetLookupRefs(target);
  for ( const entry of targetFootprintEntries(input) ) {
    const footprint = entry?.footprint ?? (entry?.type === "TokenGridFootprint" || entry?.fields ? entry : null);
    if ( !footprint ) continue;
    const entryRefs = targetLookupRefs(entry?.target ?? entry);
    if ( sameTargetRefs(refs, entryRefs) || entry?.id === targetContext?.id || entry?.id === target?.id ) {
      return footprint;
    }
  }
  return null;
}

function targetFootprintEntries(input) {
  return [
    ...normalizeArray(input.context?.spatial?.targetFootprints),
    ...normalizeArray(input.targeting?.candidates),
    ...normalizeArray(input.targeting?.targetSet?.candidates),
    ...normalizeArray(input.targets)
  ];
}

function spatialSummary(input) {
  const spatial = input.context?.spatial;
  return {
    hasSourceFootprint: !!spatial?.sourceFootprint,
    targetFootprintCount: targetFootprintEntries(input).filter(entry => entry?.footprint || entry?.fields).length,
    gridDistance: finiteNumber(spatial?.gridDistance)
  };
}

/**
 * `targeting.within: {anchor: "first-target", feet}` (Chain Lightning): one target, its first, is in the Action's range,
 * and every other is within `feet` of it, whatever its distance from the user. The first is any target that makes this so
 * (the order Foundry keeps targets in is its user's clicks, which need not be the bolt's order), its range check its own,
 * the others' checks marked as measured from it. None: the range checks' own failures, else the first target farther
 * than `feet` from the first one. Mutates the others' checks; returns the failures.
 * `chain` (`anchor: "previous-target"`): each other target within `feet` of one reached before it, whatever the order (a
 * branching path counts).
 */
function anchoredRangeFailures({checks, footprints, feet, gridDistance, chain=false}) {
  const apart = (a, b) => feetApart(footprints.get(a), footprints.get(b), gridDistance);
  const reached = start => {
    const links = [start];
    // The list grows as it is walked.
    for ( const link of links ) links.push(...checks.filter(other => !links.includes(other) && (apart(link, other) <= feet)));
    return links;
  };
  const first = checks.find(check => check.ok && (chain ? (reached(check).length === checks.length)
    : checks.every(other => (other === check) || (apart(check, other) <= feet))));
  if ( !first ) {
    const sourceFailures = checks.filter(check => !check.ok);
    if ( sourceFailures.length ) return sourceFailures;
    const links = chain ? reached(checks[0]) : null;
    const far = checks.find(check => links ? !links.includes(check) : (apart(checks[0], check) > feet));
    return [{...far, ok: false, code: ACTION_PIPELINE_CODES.TARGET_OUT_OF_RANGE, distance: apart(checks[0], far), band: null,
      anchor: "first-target"}];
  }
  for ( const check of checks ) if ( check !== first ) Object.assign(check, {ok: true, code: ACTION_PIPELINE_CODES.OK,
    band: "anchor", anchor: "first-target", distance: apart(first, check)});
  return [];
}

/** Whether `distance` feet is in an Action's `range`, and its band ("normal", "long", "reach"...): the one range rule. */
export function rangeBandForDistance(range, distance) {
  const type = range?.type ?? "special";
  if ( type === "self" ) {
    return distance <= 0
      ? {ok: true, code: ACTION_PIPELINE_CODES.OK, band: "self"}
      : {ok: false, code: ACTION_PIPELINE_CODES.TARGET_OUT_OF_RANGE, band: null};
  }

  if ( type === "touch" || type === "reach" ) {
    const maxDistance = distanceValue(range.distance ?? range.normal) ?? 5;
    return distance <= maxDistance
      ? {ok: true, code: ACTION_PIPELINE_CODES.OK, band: type}
      : {ok: false, code: ACTION_PIPELINE_CODES.TARGET_OUT_OF_RANGE, band: null};
  }

  if ( type === "ranged" ) {
    const normal = distanceValue(range.normal ?? range.distance);
    const long = distanceValue(range.long) ?? normal;
    if ( normal != null && distance <= normal ) return {ok: true, code: ACTION_PIPELINE_CODES.OK, band: "normal"};
    if ( long != null && distance <= long ) return {ok: true, code: ACTION_PIPELINE_CODES.OK, band: "long"};
    return {ok: false, code: ACTION_PIPELINE_CODES.TARGET_OUT_OF_RANGE, band: null};
  }

  const maxDistance = distanceValue(range.distance ?? range.normal ?? range.long);
  if ( maxDistance == null ) return {ok: true, code: ACTION_PIPELINE_CODES.OK, band: type};
  return distance <= maxDistance
    ? {ok: true, code: ACTION_PIPELINE_CODES.OK, band: type}
    : {ok: false, code: ACTION_PIPELINE_CODES.TARGET_OUT_OF_RANGE, band: null};
}

function distanceValue(distance) {
  if ( distance == null ) return null;
  if ( typeof distance === "number" ) return finiteNumber(distance);
  return finiteNumber(distance.value ?? distance.amount ?? distance.distance);
}

/**
 * Whether a creature its attack missed takes some of the shared damage roll (missOutcomePolicy, no roll per ray): a
 * critical then doubles the dice only for the creatures it critically hit (withCriticalDice), never the shared roll.
 */
function missesShareRoll(state, input) {
  return !instanceHits(state).length && !!state.results?.attackResolution?.misses?.length && dealsDamageOnMiss(input.damage);
}

function attackResolvedAsOnlyMisses(state) {
  const attackResolution = state.results?.attackResolution;
  return !!attackResolution && !attackResolution.hits?.length && !!attackResolution.misses?.length;
}

function componentRollRequestForState(state, input, {kind, rollType, requestId, index, values, hit=null}) {
  const component = values.components[index];
  // 2024: a critical hit rolls the attack's damage dice twice (flat modifiers once).
  // A reaction's damage added to its creature's own critical hit (2014 Divine Smite) is marked `damage.critical`.
  // A penalty's dice (Reduce's 1d4 less) are not the attack's damage dice, so they are rolled once.
  // With a roll per hit (Scorching Ray's rays), each hit's damage is critical on its own: the Action's own roll is the first's.
  const hits = hit ? [hit] : (instanceHits(state).length ? instanceHits(state).slice(0, 1) : (state.results?.attackResolution?.hits ?? []));
  const critical = (kind === "damage") && !component.metadata?.subtract
    && ((hits.length && hits.every(entry => entry.outcome === "criticalHit") && (hit || !missesShareRoll(state, input)))
      || (input.damage?.critical === true));
  // ... and a rule's extra dice on top (Piercer: `metadata.criticalDice`).
  const more = critical ? (Number(component.metadata?.criticalDice) || 0) : 0;
  // Its weapon's own dice may stay undoubled (`critical-undoubled`), the rule's extra dice still added.
  const undoubled = component.metadata?.criticalUndoubled === true;
  const rolled = !critical ? component : {...component,
    ...(component.dice ? {dice: {...component.dice, number: ((Number(component.dice.number) || 1) * (undoubled ? 1 : 2)) + more}} : {}),
    ...(component.expression ? {expression: withMoreDice(undoubled ? component.expression : withDoubledDice(component.expression), more)} : {})};
  const modifier = (Number(component.bonus) || 0)
    + (((index === modifierComponentIndex(values)) && Number.isFinite(values.modifierTotal)
      && !values.modifierApplied) ? values.modifierTotal : 0);
  return createDamageRollRequest({
    id: requestId,
    resolutionId: state.id,
    type: rollType,
    components: [rolled],
    // Dice multiplied, halved or bounded are no list of dice to add up: they roll as their whole formula.
    formula: isCompoundRoll(rolled.expression) ? `${compoundFormula(rolled.expression)}${modifier ? ` ${modifier < 0 ? "-" : "+"} ${Math.abs(modifier)}` : ""}`
      : (values.components.length === 1) ? (values.formula ?? values.rollFormula ?? null) : null,
    definition: {modifierTotal: modifier},
    visibility: values.visibility ?? input.context?.messageMode,
    source: state.source ?? input.source ?? null,
    target: hit?.target ?? firstRollTarget(input),
    chooser: values.chooser ?? ROLL_AUTHORITY.SOURCE_CONTROLLER,
    authority: values.authority ?? {kind: ROLL_AUTHORITY.SOURCE_CONTROLLER},
    metadata: {actionDefinitionId: state.actionDefinition?.id ?? null, rollKind: kind, componentId: component.id ?? null,
      ...((modifier && values.breakdown && (index === modifierComponentIndex(values))) ? {breakdown: values.breakdown} : {})}
  });
}

/** A once-a-turn reaction (Stunning Strike) records its use on its creature for this turn, with its payment. */
function oncePerTurnPlans(once) {
  if ( !once?.key || !once?.turn ) return [];
  const path = `flags.wildpath.onceUsed.${once.key}`;
  return [{type: "sourceUpdate", resolver: "ActionPipeline", updates: {[path]: once.turn}, rollbackUpdates: {[path]: null}}];
}

/**
 * What a weapon attack records of the attacks others open (withAttackOpenings), with its payment: that it was the opened
 * one, or that it opens one, being part of the Attack action (paid with the Action or a pool that Action fills) unless any
 * attack does (`anyAttack`). One limited to creatures near those attacked records whom: "<turn> <Token id> ..."; one that
 * opens only once it hits (`onHit`) records those hit, and nothing on a miss.
 */
function attackOpeningPlans(definition, paymentPlan, {attacked=[], hits=[]}={}) {
  const {opensAttack, openedAttack, loadingShot, reloads} = definition?.metadata ?? {};
  const attackAction = new Set(["action", ...normalizeArray(definition?.restores).map(entry => entry?.resourceId)]);
  const paid = (paymentPlan?.resources ?? []).some(entry => attackAction.has(entry.capability) && !entry.alternativeFor);
  // A new Action: the Loading weapons fired with the last one are ready again (loadingShots).
  const anew = (paymentPlan?.resources ?? []).some(entry => (entry.capability === "action") && !entry.alternativeFor);
  const ready = (anew ? normalizeArray(reloads) : []).filter(({key}) => key !== loadingShot?.key).map(({key, turn}) => {
    const path = `flags.wildpath.onceUsed.${key}`;
    return {type: "sourceUpdate", resolver: "ActionPipeline", updates: {[path]: null}, rollbackUpdates: {[path]: turn}};
  });
  const opens = normalizeArray(opensAttack).filter(entry => paid || entry.anyAttack);
  return [...[openedAttack, paid ? loadingShot : null, ...opens.filter(entry => !entry.targets)].flatMap(oncePerTurnPlans), ...ready,
    ...opens.filter(entry => entry.targets).flatMap(({key, turn, targets, onHit}) => {
      const struck = onHit ? normalizeArray(hits).map(({target}) => target) : normalizeArray(attacked);
      if ( !struck.length ) return [];
      const path = `flags.wildpath.onceUsed.${key}`;
      const now = [...new Set([...targets, ...struck.map(target => target?.tokenId).filter(Boolean)])];
      return [{type: "sourceUpdate", resolver: "ActionPipeline", updates: {[path]: [turn, ...now].join(" ")},
        rollbackUpdates: {[path]: targets.length ? [turn, ...targets].join(" ") : null}}];
    })];
}

/**
 * Damage dealt with a once-per-turn extra (Sneak Attack-like) records its use on the source for this turn, in the
 * same transaction. A miss deals none, so it records nothing; nor does an extra gated on a d20 no hit showed (`natural`).
 */
function onceUsePlans(damage, damageResolution, attackResolution) {
  if ( !(damageResolution?.results ?? []).some(result => (Number(result.total) || 0) > 0) ) return [];
  // Only a miss's damage (Potent Cantrip's half): no hit dealt the extra.
  if ( attackResolution && !attackResolution.hits?.length ) return [];
  // And its weapon's dice rolled twice (Savage Attacker), and its dice rerolled (Piercer's Puncture).
  return [...(damage?.extraComponents ?? []).filter(component => rodeHit(component, damage.extraComponents, attackResolution?.hits ?? [])),
    damage?.bestOfTwo ?? null, ...normalizeArray(damage?.rerollDice)]
    .flatMap(component => oncePerTurnPlans(component?.once));
}

/**
 * The hits extra damage rides, where its d20 gate (`natural`) is judged: those on the creatures it is meant for
 * (`metadata.targetRefs`) rolled with a mode it holds under (`metadata.rollModes`); a once-a-turn one only the first such
 * hit of all its entries (`extras` with its key), so it is dealt once however many creatures it could count on.
 * shortcut: a later hit's 20 gives a gated once-a-turn extra nothing; upgrade to ride the first hit that shows the number
 * when content needs it.
 */
function hitsRidden(component, extras, hits) {
  const fits = (entry, hit) => (!Array.isArray(entry?.metadata?.targetRefs) || sameTargetRefs(entry.metadata.targetRefs, targetLookupRefs(hit.target)))
    && gateShown({metadata: {rollModes: entry?.metadata?.rollModes}}, [hit]);
  const own = hits.filter(hit => fits(component, hit));
  if ( !component?.once ) return own;
  const first = hits.find(hit => normalizeArray(extras).some(entry => (entry?.once?.key === component.once.key) && fits(entry, hit)));
  return own.includes(first) ? [first] : [];
}

/** Whether extra damage counted on a hit (hitsRidden, gateShown). Without any hit (a save's damage) one with no gate did. */
function rodeHit(component, extras, hits) {
  const ridden = hitsRidden(component, extras, hits);
  return (ridden.length > 0 || !hits.length) && gateShown(component, ridden);
}

/** The component the creature's damage (or healing) modifier goes on: the first weapon component, else the first one. */
function modifierComponentIndex(damage) {
  return Math.max((damage?.components ?? []).findIndex(component => component?.provenance === "weapon-base"), 0);
}

/** Fixed damage (no dice, e.g. an Unarmed Strike's 1) adds the damage modifier to that component's amount, once. */
function withFixedModifier(damage) {
  const bonus = damage?.modifierTotal;
  const index = modifierComponentIndex(damage);
  const component = damage?.components?.[index];
  if ( !Number.isFinite(bonus) || !bonus || (component?.amount == null) || damage.modifierApplied ) return damage;
  const components = damage.components.map((entry, i) => (i === index ? {...entry, amount: Math.max((Number(entry.amount) || 0) + bonus, 0)} : entry));
  return {...damage, components, modifierApplied: true};
}

/**
 * A critical hit doubles the dice for the creature it hit only. With every hit one, the shared roll is doubled
 * (componentRollRequestForState); with only some, or a missed creature taking some of it (missesShareRoll), each unrolled component's dice (and a rule's extra critical dice) are
 * rolled once more as their own component, kept for the creatures critically hit (`metadata.targetRefs`), so the others
 * take the shared roll alone. They are extra damage (`extraComponents`), so the input rebuilt from the definition after each
 * roll keeps them, and are added once (`criticalSplit`).
 */
function withCriticalDice(state, input, damage) {
  const hits = state.results?.attackResolution?.hits ?? [];
  const critical = hits.filter(hit => hit.outcome === "criticalHit");
  // A roll per hit (Scorching Ray) already makes each hit's own damage critical.
  if ( !critical.length || ((critical.length === hits.length) && !missesShareRoll(state, input)) || (input.damage?.critical === true)
    || damage?.criticalSplit
    || instanceHits(state).length ) return damage;
  // Only the refs no other hit creature shares: unlinked copies of one Actor share its id, not their Token's.
  const others = new Set(hits.filter(hit => hit.outcome !== "criticalHit").flatMap(hit => targetLookupRefs(hit.target)));
  const extras = normalizeArray(damage?.components).flatMap(component => {
    if ( (component?.amount != null) || component?.metadata?.subtract ) return [];
    // Its own creatures only (Hunter's Mark on one of them), as the damage resolver keeps it.
    const own = Array.isArray(component.metadata?.targetRefs) ? component.metadata.targetRefs : null;
    const refs = critical.map(hit => targetLookupRefs(hit.target)).filter(hitRefs => !own || sameTargetRefs(hitRefs, own))
      .flat().filter(ref => !others.has(ref));
    const dice = isCompoundRoll(component.expression) ? rolledTermsOf(component.expression) : diceTermsOf(component.expression);
    if ( !refs.length || (!component.dice && !dice.length) ) return [];
    const more = Number(component.metadata?.criticalDice) || 0;
    const undoubled = component.metadata?.criticalUndoubled === true;
    if ( undoubled && !more ) return [];
    const {expression: _expression, bonus: _bonus, ...rest} = component;
    // A part one creature gets keeps its critical dice for the creature picked for it (`oneTargetOf`: oneTargetParts).
    const {oneTarget, ...metadata} = component.metadata ?? {};
    return [{...rest, id: `${component.id ?? "damage"}:critical`,
      ...(component.dice ? {dice: {...component.dice, number: (undoubled ? 0 : (Number(component.dice.number) || 1)) + more}}
        : {expression: undoubled ? {type: "dice", number: more, faces: diceTermsOf(component.expression)[0].faces}
          : withMoreDice({type: "add", terms: dice}, more)}),
      metadata: {...metadata, ...(oneTarget ? {oneTargetOf: component.id} : {}), targetRefs: refs}}];
  });
  return {...damage, components: [...normalizeArray(damage?.components), ...extras],
    extraComponents: [...normalizeArray(damage?.extraComponents), ...extras], criticalSplit: true};
}

/** A ValueExpression's dice terms, wherever they are nested, without its flat parts. */
function diceTermsOf(expression) {
  if ( !expression || (typeof expression !== "object") ) return [];
  if ( expression.type === "dice" ) return [expression];
  return Object.values(expression).flatMap(diceTermsOf);
}

/** The terms of a compound roll's sum that have dice, whole ("2 * 1d4"), without its flat parts. */
function rolledTermsOf(expression) {
  if ( expression?.type === "add" ) return normalizeArray(expression.terms).flatMap(rolledTermsOf);
  return diceTermsOf(expression).length ? [expression] : [];
}

/** A ValueExpression with every dice term's count doubled, wherever it is nested; of dice multiplied by dice, only the last. */
function withDoubledDice(expression) {
  if ( !expression || (typeof expression !== "object") ) return expression;
  if ( Array.isArray(expression) ) return expression.map(withDoubledDice);
  if ( (expression.type === "multiply") && Array.isArray(expression.terms) ) {
    const last = expression.terms.findLastIndex(term => diceTermsOf(term).length > 0);
    return {...expression, terms: expression.terms.map((term, index) => ((index === last) ? withDoubledDice(term) : term))};
  }
  const doubled = Object.fromEntries(Object.entries(expression).map(([key, value]) => [key, withDoubledDice(value)]));
  return expression.type === "dice" ? {...doubled, number: Number(expression.number ?? expression.count ?? 1) * 2} : doubled;
}

/** A ValueExpression with `extra` more dice in its first dice term (a Critical Hit's extra die: Piercer). */
function withMoreDice(expression, extra) {
  let left = extra;
  const walk = node => {
    if ( !left || !node || (typeof node !== "object") ) return node;
    if ( Array.isArray(node) ) return node.map(walk);
    if ( node.type === "dice" ) {
      const added = left;
      left = 0;
      return {...node, number: Number(node.number ?? node.count ?? 1) + added};
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]));
  };
  return walk(expression);
}

/* -------------------------------------------- */

function preparePlanningDurabilityOptions(durability, targetActors, snapshotActor=null, damageProfileOf=null) {
  if ( !durability || !targetActors ) return durability;
  const options = durability === true ? {} : {...durability};
  // Its targets as they are now, not as declared (`snapshotActor`, the runtime's): while it waited on a prompt or a
  // reaction, another Action may have hurt or healed them, and planning on the old health would undo that. Their
  // resistances too (`damageProfileOf`): Uncanny Dodge's, taken as a reaction to this very attack.
  if ( options.targetSystems && (typeof snapshotActor === "function") ) {
    const fresh = new Map();
    const profiles = {...(options.adjustmentProfiles ?? {})};
    const targetSystems = Object.fromEntries(Object.entries(options.targetSystems).map(([key, system]) => {
      const actor = targetActors[key];
      if ( !actor ) return [key, system];
      if ( !fresh.has(actor) ) fresh.set(actor, snapshotActor(actor) ?? system);
      const profile = (typeof damageProfileOf === "function") ? damageProfileOf(actor) : null;
      if ( profile ) profiles[key] = profile;
      return [key, fresh.get(actor)];
    }));
    return {...options, targetSystems, ...(Object.keys(profiles).length ? {adjustmentProfiles: profiles} : {})};
  }
  if ( options.targetSystems ) return durability;
  return {
    ...options,
    targetSystems: Object.fromEntries(Object.entries(targetActors).map(([ref, actor]) => [ref, actor?.system ?? actor?.actorSystem ?? actor]))
  };
}

/**
 * Its targets' zero-HP rules and wards as they are now (`zeroHpOf(tokenId, definition)`, the runtime's; null keeps what it
 * had): a reaction to this Action may have spent the use or ended the Death Ward it was declared with.
 */
function zeroHpRulesNow(durability, definition, zeroHpOf) {
  if ( typeof zeroHpOf !== "function" ) return durability;
  const refreshed = (name, part) => durability?.[name] ? {[name]: Object.fromEntries(Object.entries(durability[name]).flatMap(([key, rule]) => {
    const now = zeroHpOf(key, definition);
    const current = now ? now[part] : rule;
    return current ? [[key, current]] : [];
  }))} : {};
  return durability && {...durability, ...refreshed("zeroHpByTarget", "zeroHp"), ...refreshed("deathWardsByTarget", "deathWard")};
}

/* -------------------------------------------- */

function hasReactionPipelineWork(state, services={}) {
  if ( state.metadata?.reactionWindows?.length ) return true;
  if ( state.metadata?.activeChildResolution ) return true;
  if ( state.pendingRequests?.some(request => request.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE) ) return true;
  if ( Object.values(state.requestResponses ?? {}).some(entry => entry?.request?.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE) ) return true;
  return hasReactionDiscoveryOptions(reactionOptionsForState(state, services));
}

function hasReactionDiscoveryOptions(options) {
  return normalizeArray(options?.triggers).length > 0
    || typeof options?.discover === "function"
    || typeof options?.triggers === "function";
}

function reactionOptionsForState(state, services={}) {
  return {
    ...(state.input?.reactions ?? {}),
    ...(state.input?.context?.reactions ?? {}),
    ...(services.reactions ?? {})
  };
}

/** The economy resources an Incapacitated creature has none of (config.mjs's INCAPACITATED `ResourceCap`). */
const INCAPACITATED_ECONOMY = new Set(["action", "bonus", "reaction"].map(key => ACTOR_RESOURCE_TO_ECONOMY_ID[key]));

/**
 * A creature the Action's planned damage leaves at 0 Hit Points pays, in the windows that follow (after the damage, a
 * reduction, a push), as its Incapacitated will once committed: no Action, Bonus Action or Reaction, so a reaction
 * costing one is not offered, and a free Trigger of its own still is. One a rule keeps up (Relentless Endurance) has its
 * kept Hit Points in its plan. Before the damage is planned no creature is dropped.
 * shortcut: the cap is the Incapacitated one, not read from the condition its dying applies; upgrade if a 0 Hit Points
 * condition ever caps otherwise.
 */
function actionReactionDiscoveryOptions({state, services, event, timing}) {
  const discovery = afterUnpaidCosts(reactionDiscoveryOptions({state, services, event, timing}), state);
  const dropped = new Set((discovery?.triggers ?? []).filter(trigger => droppedByAction(state, trigger))
    .map(trigger => trigger.reaction?.actorId ?? trigger.owner?.actorId).filter(Boolean));
  if ( !dropped.size ) return discovery;
  const resourcesByActor = {...(discovery.resourcesByActor ?? {})};
  for ( const actorId of dropped ) resourcesByActor[actorId] = (resourcesByActor[actorId] ?? [])
    .map(resource => ((INCAPACITATED_ECONOMY.has(resource.id) || resource.paymentCapabilities?.some(id => ["action", "bonus-action", "reaction"].includes(id))) ? {...resource, current: 0} : resource));
  return {...discovery, resourcesByActor};
}

/** The one key of a creature here: its Actor's uuid, as a reaction's trigger names it (unlinked Tokens share a base id). */
const payerKey = source => source?.actorRef ?? source?.actorId ?? null;

/**
 * What the options taken on this Action's rolls will pay, each its payer's (a Ring of Evasion's Reaction), as unpaidCosts
 * lists it. The payment stage plans the roll-mode ones together with the Action's own cost, so they are read from the input
 * only until that cost, which names no payer, is planned.
 */
function takenOptionCosts(state, input) {
  const planned = normalizeArray(state.results?.actionResult?.mutationPlans).filter(plan => plan?.type === "resourcePayment");
  return [...planned, ...(planned.some(plan => !plan.payerRef) ? [] : rollModeCancelPayments(input))]
    .filter(plan => plan.payerRef && plan.plan?.payments?.length)
    .map(({payerRef, plan}) => ({actorId: payerRef, resources: plan.payments.map(({resourceId, amount}) => ({resourceId, amount})), slot: false}));
}

/**
 * What this Action, the options taken on its rolls and the Actions it answers, none of them committed yet, will pay:
 * `[{actorId, resources, slot}]` (`slot`: it casts with a spell slot, the one of that turn with `oneSpellSlotPerTurn` on).
 * A reaction's state keeps its parents' (`metadata.unpaid`), so one Reaction, or a last spell slot, is not spent twice in a chain of reactions.
 */
function unpaidCosts(state) {
  const input = preparedResolverInput(state);
  const unpaid = [...normalizeArray(state.metadata?.unpaid), ...takenOptionCosts(state, input)];
  const actorId = payerKey(input.source ?? state.source);
  if ( !state.actionDefinition || !input.actorSystem || !actorId ) return unpaid;
  const {paymentPlan} = actionPayment(state, input, actionRef(input.action, state.actionDefinition),
    {...(input.context?.policies ?? {}), ...(input.policies ?? {})});
  const resources = (paymentPlan?.resources ?? []).map(({resourceId, amount}) => ({resourceId, amount}));
  return resources.length ? [...unpaid, {actorId, resources, slot: castsWithSlot(paymentPlan, state.actionDefinition.tags)}] : unpaid;
}

const owedBy = (unpaid, actorId) => unpaid.filter(entry => entry.actorId === actorId).flatMap(entry => entry.resources);

/** A window's discovery with each creature's resources, and the system a cost or slot is read from, less what it has yet to pay. */
function afterUnpaidCosts(discovery, state) {
  const unpaid = discovery?.triggers?.length ? unpaidCosts(state) : [];
  if ( !unpaid.length ) return discovery;
  const resourcesByActor = {...(discovery.resourcesByActor ?? {})};
  for ( const {actorId, resources} of unpaid ) for ( const {resourceId, amount} of resources ) {
    resourcesByActor[actorId] = resourcesByActor[actorId]?.map(resource => ((resource.id === resourceId)
      ? {...resource, current: Math.max(resource.current - amount, 0)} : resource));
  }
  const {systemOf} = discovery.context ?? {};
  if ( !systemOf ) return {...discovery, resourcesByActor};
  const casting = new Set(unpaid.filter(entry => entry.slot).map(entry => entry.actorId));
  for ( const {reaction} of discovery.triggers ) if ( casting.has(reaction?.actorId) && systemOf(reaction.tokenId)?.slotTurn ) {
    resourcesByActor[reaction.actorId] = resourcesByActor[reaction.actorId]?.map(resource => (resource.id.startsWith("spell-slot.")
      ? {...resource, predicate: SLOT_SPENT} : resource));
  }
  const actorOf = tokenId => discovery.triggers.find(trigger => trigger.reaction?.tokenId === tokenId)?.reaction.actorId;
  return {...discovery, resourcesByActor, context: {...discovery.context, systemOf: tokenId => {
    const system = systemOf(tokenId);
    if ( !system ) return system;
    const after = actorSystemAfterPayments(system, owedBy(unpaid, actorOf(tokenId)));
    return (after.slotTurn && casting.has(actorOf(tokenId))) ? {...after, slotTurn: {...after.slotTurn, spent: true}} : after;
  }}};
}

/** A reaction's state that keeps what its parents have yet to pay, its own creature's part already off its resources. */
function withUnpaidCosts(made, unpaid) {
  if ( !unpaid.length ) return made;
  const child = createResolutionState(made?.state ?? made);
  const {actorSystem} = child.input ?? {};
  const owed = owedBy(unpaid, payerKey(child.source));
  return updateResolutionState(child, {metadata: {...child.metadata, unpaid},
    ...((actorSystem && owed.length) ? {input: {...child.input, actorSystem: actorSystemAfterPayments(actorSystem, owed)}} : {})});
}

/** Whether the Action's planned damage leaves a trigger's creature at 0 Hit Points. */
function droppedByAction(state, trigger) {
  const owner = trigger?.owner ?? trigger?.reaction ?? {};
  return damagedHealth(state, {tokenId: owner.tokenId ?? undefined, uuid: owner.actorId ?? undefined})?.to === 0;
}

function reactionDiscoveryOptions({state, services, event, timing}) {
  const options = reactionOptionsForState(state, services);
  if ( typeof options.discover === "function" ) {
    return options.discover({state: createResolutionState(state), services, event, timing}) ?? {};
  }
  if ( !hasReactionDiscoveryOptions(options) ) return null;
  const input = preparedResolverInput(state);
  const action = actionRef(input.action, state.actionDefinition, state.validation?.find(entry => entry?.type === "action-definition") ?? null);
  return {
    triggers: resolveMaybeFunction(options.triggers, {state, services, event, timing}) ?? [],
    resourcesByActor: resolveMaybeFunction(options.resourcesByActor, {state, services, event, timing}) ?? {},
    actionDefinitionsById: options.actionDefinitionsById ?? {},
    controllerUserIdsByActor: resolveMaybeFunction(options.controllerUserIdsByActor, {state, services, event, timing}) ?? {},
    context: {
      ...(input.context ?? {}),
      // Supplied for each event (each reactor's relation to its source: `toSource`).
      ...(resolveMaybeFunction(options.context, {state, services, event, timing}) ?? {}),
      event,
      timing,
      parentAction: action,
      parentSource: input.source ?? state.source ?? null,
      parentTargets: input.targets ?? state.targets ?? []
    },
    usedTriggerIds: uniqueStrings([...(options.usedTriggerIds ?? []), ...(state.triggerIdentities ?? [])]),
    handledCandidateIds: options.handledCandidateIds ?? [],
    policies: {
      ...(input.policies?.reactions ?? {}),
      ...(options.policies ?? {})
    },
    ordering: {
      ...(options.ordering ?? {}),
      initiativeActorIds: options.ordering?.initiativeActorIds
        ?? input.context?.initiativeActorIds
        ?? input.context?.combatActorOrder
        ?? null
    },
    metadata: {
      ...(options.metadata ?? {}),
      timing
    }
  };
}

function actionDeclaredReactionEvent(state) {
  const input = preparedResolverInput(state);
  const definitionValidation = state.validation?.find(entry => entry?.type === "action-definition") ?? null;
  const action = actionRef(input.action, state.actionDefinition, definitionValidation);
  if ( !action.id && !state.actionDefinition?.id ) return null;
  // What goes on with a spell already cast (a repeated save, its lasting area reaching a creature) casts none: no Counterspell.
  const casts = !isFollowUp(state.actionDefinition) && !state.actionDefinition?.metadata?.fromArea;
  return createAutomationEvent({
    id: `event:${state.id}:action-declared`,
    type: AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: input.source ?? state.source ?? null,
    targets: input.targets ?? state.targets ?? [],
    // How it attacks too, but a spell attack that is no spell (a magic item's own) is not declared as one.
    tags: [...(action.tags ?? []).filter(tag => casts || (tag !== "spell")), ...attackKindTags(state, input).filter(tag => tag !== "spell")],
    data: {
      action,
      actionDefinitionId: state.actionDefinition?.id ?? null,
      // It disengages (the Disengage action, Cunning Action's, Step of the Wind's): Sentinel answers it.
      disengages: (state.actionDefinition?.effects ?? []).some(effect => effect?.slug === "disengaged"),
      // Its attack roll's mode and ability, before it is rolled (Brutal Strike: an Advantage on a Strength attack).
      attackRollMode: input.attack?.rollMode ?? null,
      // Any source of Disadvantage on it, though Advantage outweighs it (Brutal Strike's "mustn't have Disadvantage", Q112).
      attackDisadvantaged: (input.attack?.rollModeSources ?? [input.attack?.rollMode])
        .some(source => normalizeRollMode(source?.mode ?? source) === "disadvantage"),
      // An attack roll or a damaging spell (what Sanctuary wards against).
      harmsTarget: Boolean(state.actionDefinition?.attack) || ((state.actionDefinition?.damage?.length > 0)
        && (state.actionDefinition?.tags ?? []).includes("spell")),
      // It makes an attack roll (a reaction prompt says the creature is about to attack).
      attacks: Boolean(state.actionDefinition?.attack),
      attackAbility: input.attack?.statistic?.ability ?? null,
      // A spell's cast level, null for no spell (an Ioun Stone of Absorption's "a spell of level 4 or lower"); whether it
      // makes an area, and how many creatures it targets, each once (Rod of Absorption: "targeting only you and doesn't
      // create an area of effect"; three darts at one creature are one).
      castLevel: castLevelOf(state),
      area: state.actionDefinition?.targeting?.type === "area",
      // Where it is placed (the authority's canvas points, its first the origin), which a reactor's `toArea` measures to.
      ...(normalizeArray(input.context?.areaPoints).length ? {areaPoints: clonePlain(input.context.areaPoints)} : {}),
      targetCount: eachCreatureOnce(normalizeArray(input.targets ?? state.targets)).length,
      timing: REACTION_WINDOW_TIMINGS.AFTER_ACTION_DECLARED
    }
  });
}

function attackOutcomeReactionEvent(state) {
  const input = preparedResolverInput(state);
  if ( !input.attack ) return null;
  const attackResolution = state.results?.attackResolution ?? null;
  if ( !attackResolution?.ok ) return null;
  const hits = attackResolution.hits ?? [];
  const misses = attackResolution.misses ?? [];
  const attackResults = hits.length ? hits : misses;
  if ( !attackResults.length ) return null;
  const outcome = hits.length ? "hit" : "miss";
  const first = attackResults[0];
  return createAutomationEvent({
    id: `event:${state.id}:attack-outcome:${outcome}`,
    type: hits.length ? AUTOMATION_EVENT_TYPES.ATTACK_HIT : AUTOMATION_EVENT_TYPES.ATTACK_MISS,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: state.actionContext?.source ?? input.source ?? state.source ?? null,
    targets: eachCreatureOnce(attackResults.map(result => result.target)),
    tags: uniqueStrings([...(state.actionContext?.action?.tags ?? []), outcome, ...attackEventTags(state, input)]),
    data: {
      action: state.actionContext?.action ?? actionRef(input.action, state.actionDefinition),
      attackResolution,
      attackResults,
      outcome,
      attackTotal: first?.roll?.total ?? null,
      defense: first?.defense ?? null,
      defenseValue: first?.defense?.value ?? null,
      attackPolicy: {...(input.policies?.attack ?? {}), ...(input.attack.policy ?? {})},
      ...targetRelations(input, eachCreatureOnce(attackResults.map(result => result.target))),
      timing: REACTION_WINDOW_TIMINGS.AFTER_OUTCOME
    }
  });
}

/** @param {object} options */
export function createActionReactionChildState({parentState, candidate, baseChildState, services={}}) {
  const reactionOptions = reactionOptionsForState(parentState, services);
  const custom = reactionOptions.createChildState;
  // Its services too: the child adds the Actors its commit reaches (a concentration's holders) to their `targetActors`.
  if ( typeof custom === "function" ) return custom({parentState, candidate, baseChildState, services});
  const actionDefinition = candidate.actionDefinition ?? candidate.action ?? null;
  if ( !actionDefinition ) return baseChildState;
  const actorSystem = actorSystemForReactionCandidate(candidate, reactionOptions.actorSystemsByActor);
  return createActionResolutionState({
    id: baseChildState.id,
    parentId: baseChildState.parentId,
    relationship: baseChildState.relationship,
    sourceEvent: baseChildState.sourceEvent,
    depth: baseChildState.depth,
    maxDepth: baseChildState.maxDepth,
    ancestry: baseChildState.ancestry,
    triggerIdentities: baseChildState.triggerIdentities,
    actorSystem,
    action: actionFromDefinition(actionDefinition, candidate.action),
    source: candidate.reactor,
    selectedPaymentOptionId: candidate.selectedPaymentOption?.id ?? null,
    metadata: baseChildState.metadata
  });
}

function actorSystemForReactionCandidate(candidate, actorSystemsByActor) {
  const actorId = candidate?.reactor?.actorId ?? null;
  const actorSystem = lookupActorMap(actorSystemsByActor, {actorId}) ?? null;
  return actorSystem?.system ?? actorSystem?.actorSystem ?? actorSystem ?? null;
}

function reevaluateParentAfterReaction({parentState, childState, window, services={}}) {
  let state = createResolutionState(parentState);
  let patch = null;
  const directive = childState?.results?.parentDirective;
  // A rider lowering its attack roll (Cutting Words) is checked again against its targets, as a Parry's AC is.
  const penalty = Number(directive?.data?.attackPenalty);
  // On a successful ability check (its own window), the check is lowered and judged again against its DC.
  if ( (directive?.type === "augment") && Number.isFinite(penalty) && penalty && (window?.timing === REACTION_WINDOW_TIMINGS.AFTER_CHECK_OUTCOME)
    && state.input?.check?.roll ) return recheckAfterPenalty(state, penalty, {window, childState});
  const decoy = directive?.data?.missChance;
  if ( (directive?.type === "augment") && Number.isFinite(penalty) && penalty && state.input?.attack?.roll ) {
    // Of several hits each with its own roll (Scorching Ray's rays), the one its event showed first.
    const shown = state.results?.attackResolution;
    const index = Number((shown?.hits?.[0] ?? shown?.misses?.[0])?.targetContext?.instance) || 0;
    const roll = state.input.attack.rolls?.[index] ?? state.input.attack.roll;
    state = updateResolutionState(state, {input: {...state.input, attack: withAttackRoll(state.input.attack, index, {...roll,
      total: (Number(roll.total) || 0) - penalty, modifiers: [...(roll.modifiers ?? []), {id: "attack-penalty", value: -penalty}]})}});
  } else if ( (directive?.type === "augment") && decoy?.missed && decoy.targetKey && state.input?.attack ) {
    // Mirror Image: its creature's hit lands on a duplicate, so the attack is judged again with that hit a miss.
    state = updateResolutionState(state, {input: {...state.input, attack: {...state.input.attack,
      outcomesByTarget: {...(state.input.attack.outcomesByTarget ?? {}), [decoy.targetKey]: {type: "decoy", from: decoy.from ?? null}}}}});
  } else if ( directive?.type === "augment" ) {
    patch = riderPatch(state, directive.data ?? {}, {window, childState});
    // `critical`: the hit it answers is a Critical Hit, so the attack is judged again with the rest of the rider in it.
    // shortcut: each of several hits on that creature (rays) is one then; upgrade with an override for one hit.
    const struck = rollModeTargetKey(state.results?.attackResolution?.hits?.[0]?.target);
    if ( (directive.data?.critical !== true) || !struck || (window?.timing !== REACTION_WINDOW_TIMINGS.AFTER_OUTCOME) ) return patch;
    const attack = patch.inputPatch.attack ?? state.input.attack;
    state = updateResolutionState(state, {input: {...state.input, ...patch.inputPatch, attack: {...attack, outcomesByTarget:
      {...(attack.outcomesByTarget ?? {}), [struck]: [attack.outcomesByTarget?.[struck] ?? [], "critical-on-hit"].flat()}}}});
  }
  if ( window?.timing !== REACTION_WINDOW_TIMINGS.AFTER_OUTCOME && window?.timing !== REACTION_WINDOW_TIMINGS.BEFORE_DAMAGE ) {
    return null;
  }
  if ( !state.results?.attackResolution ) return null;
  const input = preparedResolverInput(state);
  if ( !input.attack ) return null;

  const attack = attackInputWithCurrentDefenses(input.attack, {
    state,
    targetActors: services.targetActors ?? reactionOptionsForState(state, services).targetActors ?? null
  });
  const actionContext = state.results?.actionResult?.context ?? state.actionContext ?? createActionContext({
    ...(input.context ?? {}),
    action: actionRef(input.action, state.actionDefinition),
    source: input.source ?? state.source,
    targets: input.targets ?? state.targets ?? [],
    policies: {...(input.context?.policies ?? {}), ...(input.policies ?? {})}
  });
  const before = state.results.attackResolution;
  const after = resolveAttackRoll({state, input, attack, actionContext});
  if ( !after.ok ) return {
    ok: false,
    type: "attack-outcome",
    code: after.code,
    before,
    after
  };

  const actionResult = state.results?.actionResult
    ? addResolutionStep(state.results.actionResult, {
        stage: ACTION_RESOLUTION_STAGES.ROLL,
        events: attackEvents(actionContext, after),
        consequences: [{
          type: "attackReevaluated",
          before,
          after,
          reactionWindowId: window.id,
          childResolutionId: childState?.id ?? null
        }],
        data: {
          reactionWindowId: window.id,
          childResolutionId: childState?.id ?? null,
          before,
          after
        }
      })
    : null;
  return {
    ok: true,
    type: "attack-outcome",
    reactionWindowId: window.id,
    childResolutionId: childState?.id ?? null,
    before: summarizeAttackOutcome(before),
    after: summarizeAttackOutcome(after),
    inputPatch: {...patch?.inputPatch, attack},
    results: {
      attackResolution: after,
      ...(actionResult ? {actionResult} : {})
    }
  };
}

/**
 * A reaction's rider on the Action it answered (Cunning Strike, Brutal Strike), as a patch to its input:
 * - `forgoDamage: true`: it deals no damage at all, answering `attack.hit` (an Energy Bow's Arrow of Restraint);
 * - `forgoDice: {ruleId, dice}`: that many dice of its extra damage from that rule go unrolled (Sneak Attack's d6s);
 * - `damage`: more damage, of the Action's own type unless it names one (Brutal Strike's 1d10);
 * - `rollMode`: its attack roll's mode (Brutal Strike gives up Advantage);
 * - `tags`: on its later events (a blow answering a Brutal Strike's hit);
 * - `push`: the creatures it hits are pushed (Forceful Blow).
 */
/**
 * A rider's die (`{dice, bonus?}`: Cutting Words' attack penalty, its Bardic Inspiration die, a table by bard level;
 * Stone's Endurance's damage reduction, 1d12 plus its Fortitude modifier), rolled by its creature: `{total}`, `{wait}`
 * while it is rolled, or null without one.
 */
function riderRoll(state, input, spec, key) {
  const expression = spec?.dice;
  if ( !expression ) return null;
  const context = {actorSystem: input.actorSystem ?? null};
  let dice = expression;
  if ( dice.type === "table" ) {
    const key = evaluateValueExpression(dice.key, context);
    const row = Object.keys(dice.rows ?? {}).map(Number).filter(level => key.ok && (level <= key.value)).sort((a, b) => b - a)[0];
    dice = (row === undefined) ? null : dice.rows[String(row)] ?? dice.rows[row];
  }
  const bonus = spec.bonus ? (Number(evaluateValueExpression(spec.bonus, context).value) || 0) : 0;
  // Its dice and bonus together, times `multiply` ("five times the number rolled", "half"), rounded down.
  const amountOf = total => Math.max((spec.multiply == null) ? total : Math.floor(total * riderNumber(spec.multiply, input)), 0);
  // An amount without dice (a homebrew rider: a number, half the damage coming) needs no roll.
  if ( dice?.type !== "dice" ) {
    const flat = (dice == null) ? null : evaluateValueExpression(dice, context);
    return flat?.ok ? {total: amountOf(((spec.multiply == null) ? Math.floor(flat.value) : flat.value) + bonus)} : null;
  }
  if ( !(Number(dice.faces) > 0) ) return null;
  const rolled = addedDie(state, input, {option: {addDice: {number: Number(dice.number) || 1, faces: Number(dice.faces), reroll: dice.reroll, plus: bonus,
    ...(spec.keep === "highest" ? {keep: "highest"} : {})}, label: state.actionDefinition.label},
    key, stageId: ACTION_PIPELINE_STAGE_IDS.PAYMENT, rollKind: "rider",
    makeRollRequest: suffix => ({id: requestIdFor(state, suffix), source: state.source ?? input.source ?? null,
      chooser: ROLL_AUTHORITY.SOURCE_CONTROLLER, authority: {kind: ROLL_AUTHORITY.SOURCE_CONTROLLER}, metadata: {}}),
    targets: [], original: {total: 0}});
  if ( rolled.wait ) return {wait: rolled.wait};
  if ( rolled.fail ) return null;
  return {total: amountOf(Number(rolled.roll?.total) || 0), rollResult: rolled.rollResult ?? null};
}

/** A rider's number, its creature's when it is a value expression; 0 when it can't be worked out. */
function riderNumber(value, input) {
  return Number((value && (typeof value === "object")) ? evaluateValueExpression(value, {actorSystem: input.actorSystem ?? null}).value : value) || 0;
}

/**
 * Boon of Spell Recall (`input.slotRecall`: `{dice, maxLevel}`): a spell paid with a spell slot of level 1 to `maxLevel`
 * rolls its die, by its caster, once paid for; a roll equal to the slot's level keeps the slot. A Pact Magic slot is of
 * its Pact Magic's level. `{wait}` while it is rolled, `{slot, level, total, kept, rollResult}`, or null when nothing is
 * rolled: no boon, not a spell (Eldritch Smite's slot), no slot of those levels (a free cast, Mystic Arcanum).
 * shortcut: `resourcesAfter` on its step still shows the slot spent; nothing reads it today.
 */
function slotRecallRoll(state, input, paymentPlan) {
  const recall = input.slotRecall;
  if ( !recall || !(state.actionDefinition?.tags ?? []).includes("spell") ) return null;
  const slot = (paymentPlan?.resources ?? []).find(entry => String(entry?.resourceId ?? "").startsWith("spell-slot."));
  const level = (slot?.resourceId === PACT_SLOT_POOL) ? pactMagic(input.actorSystem?.classes ?? []).level
    : Number(/^spell-slot\.(\d+)$/.exec(slot?.resourceId ?? "")?.[1]);
  if ( !(level >= 1) || !(level <= (Number(recall.maxLevel) || 4)) ) return null;
  const rolled = riderRoll(state, input, {dice: recall.dice}, "slot-recall");
  if ( !rolled || rolled.wait ) return rolled;
  const kept = rolled.total === level;
  // Its line on the card says what the roll did (rollLabel reads the request's `labelKey`).
  const rollRequest = rolled.rollResult ? {...rolled.rollResult.rollRequest, metadata: {...(rolled.rollResult.rollRequest?.metadata ?? {}),
    labelKey: kept ? "WILDPATH.CHAT.Roll.SlotKept" : "WILDPATH.CHAT.Roll.SlotSpent"}} : null;
  return {...rolled, ...(rollRequest ? {rollResult: {...rolled.rollResult, rollRequest}} : {}), slot, level, kept};
}

/**
 * What an Action's `targetPools` do: `{plans, rolls}`, a plan for each creature one of them reaches (rolledTargets: its failed
 * saves or its successes, its hits, else its targets), with that target as its `ofTarget` and committed on it (`payerRef`), or `{stop}`
 * while an amount's dice are rolled, once for every target. Nothing is rolled when nobody is reached.
 */
function targetPoolPlans(state, input, services) {
  const definition = state.actionDefinition ?? {};
  const entries = definition.targetPools ?? [];
  const reached = new Map();
  entries.forEach((entry, index) => {
    for ( const target of rolledTargets(state, definition, entry.on) ) {
      const actor = targetActorOf(services, target);
      if ( !actor ) continue;
      if ( !reached.has(actor) ) reached.set(actor, {target: mutationTargetIdentity(target), indices: new Set()});
      reached.get(actor).indices.add(index);
    }
  });
  if ( !reached.size ) return {plans: [], rolls: []};
  const landing = entries.map((entry, index) => ([...reached.values()].some(({indices}) => indices.has(index)) ? entry : {...entry, amountExpression: null}));
  const rolled = rolledRestores(state, input, landing, {ok: true, restores: landing}, "target-pool");
  if ( rolled.stop ) return rolled;
  const context = {actorSystem: input.actorSystem ?? null, event: state.sourceEvent ?? null, castLevel: castLevelOf(state)};
  const plans = [...reached].flatMap(([actor, {target, indices}]) => {
    const plan = targetPoolPlan(services.snapshotActor?.(actor) ?? actor.system, rolled.restores.filter((entry, index) => indices.has(index)), context);
    return plan ? [{type: "resourcePayment", resolver: "ResourceResolver", plan, payerRef: actor.uuid, ofTarget: target}] : [];
  });
  return {plans, rolls: rolled.rolls};
}

/**
 * An Action's `restores` with each die of an `amountExpression` ("1d4 + 1") rolled by its creature, one request per dice
 * term, and its total written in: `{restores, rolls}`, or `{stop}` while one is rolled. Only those `planned` (their plan with
 * the dice as 0) refills: a refused or skipped restore rolls nothing.
 */
function rolledRestores(state, input, restores, planned, prefix="restore") {
  const applied = new Set(planned?.ok ? (planned.restores ?? []).map(restore => restore.restore ?? restore.resourceId) : []);
  const context = {actorSystem: input.actorSystem ?? null, event: state.sourceEvent ?? null};
  const rolls = [];
  let stop = null;
  // Whether the restore being rolled takes its amount instead (`targetPools`), for its line on the card.
  let takes = false;
  const roll = (expression, key) => {
    if ( stop || !expression || (typeof expression !== "object") ) return expression;
    if ( Array.isArray(expression) ) return expression.map((entry, index) => roll(entry, `${key}.${index}`));
    // Still a table: its key could not be read, so no row of it is the one to roll, and it adds nothing.
    if ( expression.type === "table" ) return expression;
    if ( expression.type !== "dice" ) return Object.fromEntries(Object.entries(expression).map(([name, value]) => [name, roll(value, `${key}.${name}`)]));
    // Dice that already have a number (a fixed total, an average) are not rolled.
    if ( evaluateValueExpression(expression, context).ok ) return expression;
    const number = Math.trunc(Number(expression.number ?? expression.count ?? 1)) || 0;
    const bonus = roll(expression.bonus ?? 0, `${key}.bonus`);
    if ( stop || !(number > 0) ) return bonus;
    const rolled = riderRoll(state, input, {dice: {type: "dice", number, faces: expression.faces ?? expression.sides, reroll: expression.reroll}}, `${prefix}:${key}`);
    if ( !rolled || rolled.wait ) {
      stop = rolled?.wait ?? failResolutionStage({state, code: ACTION_PIPELINE_CODES.ACTION_PLANNING_FAILED,
        reason: "The dice of what it refills could not be rolled."});
      return expression;
    }
    rolls.push({rollResult: {...rolled.rollResult, rollRequest: {...rolled.rollResult.rollRequest,
      metadata: {...(rolled.rollResult.rollRequest?.metadata ?? {}), labelKey: takes ? "WILDPATH.CHAT.Roll.Taken" : "WILDPATH.CHAT.Roll.Restored"}}}});
    return {type: "add", terms: [{type: "constant", value: rolled.total}, bonus]};
  };
  const next = restores.map((restore, index) => {
    if ( !restore.amountExpression || !applied.has(restore.resourceId) ) return restore;
    takes = restore.takes === true;
    return {...restore, amountExpression: roll(selectTableRows(restore.amountExpression, context), index)};
  });
  return stop ? {stop} : {restores: next, rolls};
}

/** Its ability check, or the check that held against it in a contest, lowered by `penalty` (Cutting Words) and judged again. */
function recheckAfterPenalty(state, penalty, {window, childState}) {
  const check = state.input.check;
  // One its rules forced has no roll to lower.
  if ( check.outcome ) return null;
  const lowered = roll => ({...roll, total: (Number(roll.total) || 0) - penalty,
    modifiers: [...(roll.modifiers ?? []), {id: "check-penalty", value: -penalty}]});
  const before = state.results?.checkResolution ?? null;
  const next = contestHeld(check, before) ? contestedCheck(check, check.opponent, lowered(check.opponent.roll))
    : {...check, roll: lowered(check.roll)};
  const judged = resolveSaveAgainstDC({roll: next.roll, dc: next.dc, policy: next.policy ?? {}});
  // One an offer made succeed instead has succeeded whatever its roll shows, as a save's does.
  const after = (judged.ok && before?.succeededInstead) ? succeedInstead(judged, before.succeededBy) : judged;
  if ( !after.ok ) return {ok: false, type: "check-outcome", code: after.code, before, after};
  if ( next.opponent ) after.contest = contestResult(next.opponent, !after.success, !after.succeededInstead && tiedForNobody(check.contest, after));
  return {ok: true, type: "check-outcome", reactionWindowId: window?.id ?? null, childResolutionId: childState?.id ?? null,
    before, after, inputPatch: {check: next}, results: {checkResolution: after}};
}

/** What the Action's healing comes from, on its plans, for its creature's `healing.received` rules: its tags, any spell `magical` too.
 * shortcut: a healer's own reward and a Life Bond's (healerReward, withLifeBonds) carry none; name them when a rule needs it. */
function healingMetadata(state) {
  const tags = state.actionDefinition?.tags ?? [];
  return {healingTags: uniqueStrings([...tags, ...(tags.includes("spell") ? ["magical"] : [])])};
}

/** Damage components with `penalty` taken off their rolled amounts in order, none below 0 (Cutting Words). */
function lessRolledDamage(components, penalty) {
  let left = Math.max(Number(penalty) || 0, 0);
  return normalizeArray(components).map(component => {
    const amount = Number(component?.amount);
    if ( !left || !Number.isFinite(amount) || component.unreducible ) return component;
    const taken = Math.min(amount, left);
    left -= taken;
    return {...component, amount: amount - taken};
  });
}

/**
 * Penalty dice (`metadata.subtract`: Reduce's 1d4 less damage), once rolled, come off the other components in order, down
 * to the largest `metadata.minimum` among them (Reduce's 1). A penalty taken is 0 and keeps its roll as
 * `metadata.subtracted`, so this runs once.
 */
function lessPenaltyDamage(values) {
  const components = normalizeArray(values?.components);
  const isPenalty = component => component?.metadata?.subtract === true;
  const rolled = components.filter(component => isPenalty(component) && (Number(component.amount) > 0));
  if ( !rolled.length ) return values;
  const dealt = components.filter(component => !isPenalty(component));
  const total = dealt.reduce((sum, component) => sum + (Number(component.amount) || 0), 0);
  const floor = Math.max(...rolled.map(component => Number(component.metadata.minimum) || 0));
  const penalty = Math.min(rolled.reduce((sum, component) => sum + Number(component.amount), 0), Math.max(total - floor, 0));
  const lessened = lessRolledDamage(dealt, penalty);
  let next = 0;
  return {...values, components: components.map(component => (!isPenalty(component) ? lessened[next++]
    : ((Number(component.amount) > 0) ? {...component, amount: 0, metadata: {...component.metadata, subtracted: Number(component.amount)}}
      : component)))};
}

function riderPatch(state, rider, {window, childState}) {
  const input = preparedResolverInput(state);
  const damage = input.damage ?? {};
  const forgo = rider.forgoDice ?? null;
  // Its damage is already planned as components (`damage.components`): the forgone rule's dice, and the rider's own,
  // planned the same way (a table of dice by level is its row).
  const lessDice = component => ((forgo?.ruleId && (component?.metadata?.ruleId === forgo.ruleId) && component.dice)
    ? {...component, dice: {...component.dice, number: Math.max((Number(component.dice.number) || 0) - (Number(forgo.dice) || 0), 0)}}
    : component);
  // Its untyped damage takes the type the attack deals, a forced one (`forcedDamageTypes`) too.
  const type = damage.components?.[0]?.damageType ?? state.actionDefinition?.damage?.[0]?.damageType ?? "untyped";
  const riderDefinitions = normalizeArray(rider.damage).map((component, index) => ({...clonePlain(component),
    id: component.id ?? `rider:${childState?.id ?? "rider"}:${index}`, damageType: component.damageType ?? type, provenance: "additional"}));
  const added = riderDefinitions.length ? (actionDefinitionToResolverInput({schemaVersion: 1, id: "rider", damage: riderDefinitions},
    {actorSystem: input.actorSystem ?? null}).damage?.components ?? []) : [];
  // Planned once here: later planning keeps a component's planned dice, and the rider's definitions keep its own.
  const components = [...normalizeArray(damage.components).map(lessDice), ...added];
  // Its healing for the Action's user (`rider.healing`: Sword of Life Stealing's Temporary Hit Points equal to the Necrotic
  // dealt), own healing (`appliesTo: "source"`) planned as the definition's own is; carried in `riderOwnHealing`, which
  // preparedResolverInput adds back after each rebuild from the definition.
  const healing = normalizeArray(rider.healing).map((entry, index) => ({...clonePlain(entry), id: `rider:${childState?.id ?? "rider"}:healing:${index}`}));
  const ownHealing = healing.length ? (actionDefinitionToResolverInput({schemaVersion: 1, id: "rider", healing},
    {actorSystem: input.actorSystem ?? null}).ownHealing?.components ?? []) : [];
  const extras = normalizeArray(damage.extraComponents);
  const durability = riderDurability(input, rider, childState);
  // Its attack's roll mode, its parts in turn so they combine on one rider: an item written before `forgoRollMode` with
  // `rollMode: "normal"` forgoes Advantage (Brutal Strike), and with another `rollMode` keeps its old meaning, that mode
  // replacing every source; `forgoRollMode` takes out every source of its mode (Brutal Strike); `addRollMode` adds one
  // more source (Warding Flare: the attack's Advantage and its Disadvantage cancel out).
  const legacyMode = (rider.rollMode && (rider.rollMode !== "normal")) ? rider.rollMode : null;
  const forgoMode = rider.forgoRollMode ?? ((rider.rollMode === "normal") ? "advantage" : null);
  // Its damage, each part of the rider in turn. Cutting Words on a damage roll: that much comes off the roll, before any
  // target's share of it is worked out. Dice rolled again (`rerollDamage`) join its other rerolls, `late` once rolled.
  let changed = (forgo || added.length) ? {...damage, ...(damage.components ? {components} : {}), extraComponents: [...extras, ...riderDefinitions]} : null;
  if ( (Number(rider.damagePenalty) > 0) && damage.components ) changed = {...(changed ?? damage),
    components: lessRolledDamage((changed ?? damage).components, rider.damagePenalty)};
  if ( Number(rider.rerollDamage?.count) > 0 ) {
    const base = changed ?? state.input?.damage ?? {};
    changed = {...base, rerollDice: [...normalizeArray(base.rerollDice), {count: rider.rerollDamage.count,
      ...(rider.rerollDamage.damageTypes?.length ? {damageTypes: [...rider.rerollDamage.damageTypes]} : {}),
      ...((window?.timing === REACTION_WINDOW_TIMINGS.BEFORE_DAMAGE) ? {late: true} : {})}]};
  }
  let attack = input.attack;
  if ( attack && legacyMode ) attack = {...Object.fromEntries(Object.entries(attack).filter(([key]) => key !== "rollModeSourcesByTarget")),
    rollMode: legacyMode, rollModeSources: [legacyMode]};
  if ( attack && forgoMode ) attack = withoutRollMode(attack, forgoMode);
  if ( attack && rider.addRollMode ) attack = withAddedRollMode(attack, rider.addRollMode, childState);
  return {
    ok: true,
    type: "rider",
    reactionWindowId: window?.id ?? null,
    childResolutionId: childState?.id ?? null,
    inputPatch: {
      ...(changed ? {damage: changed} : {}),
      ...(attack !== input.attack ? {attack} : {}),
      // "Instead of dealing damage to it": the hit stands, its damage is never rolled (preparedResolverInput).
      ...(rider.forgoDamage === true ? {damageForgone: true} : {}),
      ...(rider.tags?.length ? {riderTags: uniqueStrings([...(input.riderTags ?? []), ...rider.tags])} : {}),
      ...(ownHealing.length ? {riderOwnHealing: [...normalizeArray(input.riderOwnHealing), ...ownHealing]} : {}),
      ...(rider.push ? {riderPush: clonePlain(rider.push)} : {}),
      // Dwarven Plate: that many feet off the push on its own creature (adapters/foundry-v14-forced-movement).
      ...((Number(rider.reducePush) > 0) && childState?.source?.tokenId ? {pushReduction: {...(input.pushReduction ?? {}),
        [childState.source.tokenId]: Number(rider.reducePush)}} : {}),
      // Protective Bond: its creature teleports beside the creature it protects (adapters/foundry-v14-teleport).
      ...((rider.teleportNextTo && childState?.source?.tokenId && protectedTokenId(childState))
        ? {riderTeleport: {tokenId: childState.source.tokenId, nextTo: protectedTokenId(childState)}} : {}),
      // Redirect Attack: its creature and the creature its redirect picked swap places once the Action it answers resolves;
      // a redirect to itself (a bodyguard) swaps with the creature it protects. Keyed by its creature, as several may swap.
      ...((rider.swap && swapPartner(childState, rider)) ? {riderSwap: {...(input.riderSwap ?? {}),
        [childState.source.tokenId]: swapPartner(childState, rider)}} : {}),
      ...(durability !== input.durability ? {durability} : {})
    },
    results: {}
  };
}

/**
 * An attack with one more roll-mode source (`rider.addRollMode`: Warding Flare's Disadvantage), balanced against its own as
 * combineRollModes does. Of several hits each with its own sources (Scorching Ray's rays), only those at the reactor's own
 * creature, else at the creature its event names first, get it.
 * shortcut: several rays at that one creature all get it; upgrade with a per-instance source.
 */
function withAddedRollMode(attack, mode, childState) {
  const sources = [...(attack.rollModeSources ?? [attack.rollMode].filter(Boolean)), {mode}];
  const byTarget = attack.rollModeSourcesByTarget;
  const own = rollModeTargetKey(childState?.source);
  const key = (own && byTarget?.[own]) ? own : rollModeTargetKey(normalizeArray(childState?.sourceEvent?.targets)[0]);
  return {...attack, rollMode: combineRollModes(sources), rollModeSources: sources,
    ...(byTarget?.[key] ? {rollModeSourcesByTarget: {...byTarget, [key]: [...byTarget[key], {mode}]}} : {})};
}

/**
 * An attack without any source of `mode` (`rider.forgoRollMode`: Brutal Strike's "forgo any Advantage", every source of
 * it, Q112), each hit's own sources too (Scorching Ray's rays); another source's Disadvantage stays (Warding Flare's, Q51).
 * The mode is kept in `forgoneRollModes`, so a pre-d20 offer (Lucky, Storm Rune) cannot add it back.
 */
function withoutRollMode(attack, mode) {
  const kept = sources => sources.filter(source => normalizeRollMode(source?.mode ?? source) !== normalizeRollMode(mode));
  const sources = kept(attack.rollModeSources ?? [attack.rollMode].filter(Boolean));
  const byTarget = attack.rollModeSourcesByTarget;
  return {...attack, rollMode: combineRollModes(sources), rollModeSources: sources,
    forgoneRollModes: uniqueStrings([...normalizeArray(attack.forgoneRollModes), normalizeRollMode(mode)]),
    ...(byTarget ? {rollModeSourcesByTarget: Object.fromEntries(Object.entries(byTarget).map(([key, list]) => [key, kept(list)]))} : {})};
}

/** The creature a reaction protects (`rider.protects: "target"`: Interception, Cloud Rune): the first its event damages. */
function protectedTokenId(childState) {
  return normalizeArray(childState?.sourceEvent?.targets)[0]?.tokenId ?? null;
}

/** Who a rider's `swap` trades places with: the creature its redirect picked, else (picked itself) the one it protects. */
function swapPartner(childState, rider) {
  const own = childState?.source?.tokenId;
  const picked = rider.redirectTo?.target?.tokenId;
  if ( !picked ) return null;
  const partner = (picked !== own) ? picked : protectedTokenId(childState);
  return (own && partner && (partner !== own)) ? partner : null;
}

/**
 * Its durability options with a rider's reduction and redirect (both can apply): Stone's Endurance's roll comes off the
 * damage its own creature takes (the reactor's Token); Interception's off the creature it protects (`protects`). Cloud
 * Rune's and Protective Bond's damage to the protected creature goes to the creature chosen (`redirectTo`).
 */
function riderDurability(input, rider, childState) {
  let durability = input.durability;
  if ( !durability ) return durability;
  const protectedId = (rider.protects === "target") ? protectedTokenId(childState) : null;
  // Its reactor and Action (`by`, `actionId`) name it in damage.reduced (damageReducedReactionEvent); planning ignores them.
  // Off the damage of some types only (`types`), or all of it (`all`); off each of the Action's hits on it (`every`), not one.
  const {amount=rider.reduceDamage, types=null, all=false, every=false, afterResistance=false} = rider.reduceDamage ?? {};
  if ( all || (Number(amount) > 0) ) durability = withDamageReduction(durability,
    protectedId ?? childState?.source?.tokenId ?? childState?.source?.actorId ?? null,
    {id: `rider:${childState?.id ?? "rider"}`, ...(all ? {type: "scaled", scale: 1} : {type: "flat", amount: Number(amount)}), ...(types ? {damageTypes: types} : {}), ...(every ? {every: true} : {}),
      ...(afterResistance ? {afterResistance: true} : {}), by: childState?.source?.tokenId ?? null, actionId: childState?.actionDefinition?.id ?? null});
  if ( rider.redirectTo?.target ) durability = withRedirect(durability, protectedId ?? protectedTokenId(childState), rider.redirectTo,
    rider.redirectDamage);
  // It is left at that many Hit Points if the damage would drop it (zeroHpOutcomes).
  const saved = protectedId ?? rollModeTargetKey(childState?.source);
  if ( (Number(rider.leaveAt) >= 1) && saved ) durability = {...durability, leftAtByTarget: {...(durability.leftAtByTarget ?? {}),
    [saved]: {mode: "set", name: childState?.actionDefinition?.label ?? "", hitPoints: Math.trunc(Number(rider.leaveAt))}}};
  // Projected Ward: its creature's pool takes the damage (after Resistance, before Temporary Hit Points), spent on that
  // creature by what it took (its `payer`, found at payment).
  const payer = rider.absorbFromPool?.payer;
  if ( payer?.target ) durability = withPoolAbsorption(durability, protectedId ?? childState?.source?.tokenId ?? null, payer,
    {id: `rider:${childState?.id ?? "rider"}:absorb`, type: "flat", amount: 0,
      metadata: {fromPool: rider.absorbFromPool.pool, payer: clonePlain(payer.target)}});
  return durability;
}

/**
 * Durability options with a pool absorption for the creature at `key` (`absorptionsByTarget`, by Token), its pool another
 * creature's (`payer`, a redirect candidate): that creature's snapshot under each of its keys, unless planning has one.
 */
function withPoolAbsorption(durability, key, payer, absorption) {
  const options = (durability && (typeof durability === "object")) ? durability : {};
  if ( !key ) return options;
  const byTarget = options.absorptionsByTarget ?? {};
  return {...options, targetSystems: {...Object.fromEntries(normalizeArray(payer.keys).map(entry => [entry, payer.actorSystem])),
    ...(options.targetSystems ?? {})}, absorptionsByTarget: {...byTarget, [key]: [...normalizeArray(byTarget[key]), absorption]}};
}

/**
 * Durability options moving the damage to the creature at `fromKey` (by Token) onto `candidate`: its target, with what
 * planning its damage needs (its snapshot and resistances under each of its keys, what keeps it up at 0 Hit Points).
 */
function withRedirect(durability, fromKey, candidate, spec=null) {
  const options = (durability && (typeof durability === "object")) ? durability : {};
  if ( !fromKey || !candidate?.target ) return options;
  // The attack becomes the new creature's, with the same roll (Cloud Rune): against its AC.
  const to = {...candidate.target, ...((spec?.sameRoll && Number.isFinite(Number(candidate.ac))) ? {sameRollAgainst: Number(candidate.ac)} : {}),
    // Only a share of it, or as another type.
    ...((Number(spec?.share) > 0) ? {share: Number(spec.share)} : {}), ...(spec?.damageType ? {asType: spec.damageType} : {})};
  return {...withCandidateDurability(options, candidate), redirectsByTarget: {...(options.redirectsByTarget ?? {}), [fromKey]: to}};
}

/** Durability options with what planning a candidate's damage or healing needs, under each of its keys. */
function withCandidateDurability(options, candidate) {
  const keys = normalizeArray(candidate.keys);
  return {...options,
    targetSystems: {...(options.targetSystems ?? {}), ...Object.fromEntries(keys.map(key => [key, candidate.actorSystem]))},
    ...(candidate.profile ? {adjustmentProfiles: {...(options.adjustmentProfiles ?? {}),
      ...Object.fromEntries(keys.map(key => [key, candidate.profile]))}} : {}),
    ...(candidate.zeroHp ? {zeroHpByTarget: {...(options.zeroHpByTarget ?? {}), [candidate.target.tokenId]: candidate.zeroHp}} : {}),
    ...(candidate.deathWard ? {deathWardsByTarget: {...(options.deathWardsByTarget ?? {}), [candidate.target.tokenId]: candidate.deathWard}} : {})};
}

/**
 * Damage results with each redirected creature's (`redirectsByTarget`, by Token) moved onto the creature taking it
 * instead (`redirectedFrom` keeps who it was for). Its amount stays; that creature's resistances apply when planned, and
 * it makes a concentration check like a target. An attack that became the new creature's with the same roll (Cloud Rune:
 * `sameRollAgainst`, its AC with its cover) misses it when that roll is lower, unless its d20 is a natural 20 (the
 * attack's `policy` critical range): no damage. One Reaction moves one hit: only the creature's first damage result
 * moves (Magic Missile's other darts on it stay).
 * Of a `share` of it, rounded down over the hit's total, the rest stays on the first creature; `asType` is the type it is dealt as.
 * shortcut: the attack's other effects (a rider, a condition) stay with the first target; upgrade by retargeting them.
 * shortcut: a critical from an override (an Unconscious first target within 5 ft) keeps its doubled dice on the new
 * creature, though only a natural 20 should stay critical (Q114); its damage is rolled before the move, so un-doubling
 * it needs that hit's damage rolled again; upgrade then.
 * shortcut: the roll drops the first target's own attack bonuses but gains none of the new creature's but its cover (high
 * ground, its `attacked` Modifiers); upgrade by passing them with its AC.
 */
function redirectedDamage(damageResolution, redirectsByTarget, attackResolution=null, policy={}) {
  if ( !damageResolution?.ok || !redirectsByTarget || !Object.keys(redirectsByTarget).length ) return damageResolution;
  // The roll of the hit it moves, its creature's first (a ray before it may have missed).
  const rollAgainst = tokenId => normalizeArray(attackResolution?.hits ?? attackResolution?.results)
    .find(entry => String(entry?.target?.tokenId ?? "") === tokenId);
  const moved = new Set();
  return {...damageResolution, results: normalizeArray(damageResolution.results).flatMap(result => {
    const from = String(result?.target?.tokenId ?? "");
    const redirect = redirectsByTarget[from];
    if ( !redirect || moved.has(from) ) return result;
    moved.add(from);
    const {sameRollAgainst, share=1, asType=null, ...to} = redirect;
    const hit = rollAgainst(from);
    // The roll without the first target's own roll bonuses (high ground, its `attacked` Modifiers); cover is never in the
    // roll (it raises the target's AC), so the new creature's cover is in its AC alone.
    const ownBonus = normalizeArray(hit?.targetContext?.overrides).filter(override => override?.type === "attack-bonus")
      .reduce((sum, override) => sum + (Number(override.value) || 0), 0);
    const total = Number(hit?.total ?? hit?.attackTotal ?? hit?.roll?.total) - ownBonus;
    // A natural 20 (its critical range) hits the new creature too (Q48); an override's critical hits only by its total.
    const natural = isNaturalCriticalHit(hit?.roll?.die, {...ATTACK_DEFAULT_POLICY, ...policy});
    const missed = !natural && Number.isFinite(sameRollAgainst) && Number.isFinite(total) && (total < sameRollAgainst);
    const amounts = normalizeArray(result.components).map(component => Number(component.amount) || 0);
    const taken = (share < 1) ? splitTotal(Math.floor(amounts.reduce((sum, amount) => sum + amount, 0) * share), amounts) : amounts;
    const part = (share < 1) ? withComponents(result, result.components.map((component, index) => ({...component, amount: taken[index]}))) : result;
    const retyped = asType ? withComponents(part, normalizeArray(part.components).map(({metadata, ...component}) => {
      const {damageTypeOptions: _options, ...kept} = metadata ?? {};
      return {...component, damageType: asType, metadata: kept};
    })) : part;
    return [...((share < 1) ? [withComponents(result, result.components.map((component, index) => ({...component, amount: amounts[index] - taken[index]})))] : []),
      {...retyped, target: clonePlain(to), redirectedFrom: clonePlain(result.target),
        ...(missed ? {total: 0, components: [], byDamageType: {}, missed: true} : {})}];
  })};
}

/** A damage result of these components, its totals theirs. */
function withComponents(result, components) {
  return {...result, components, total: components.reduce((sum, component) => sum + (Number(component.amount) || 0), 0),
    byDamageType: groupByDamageType(components)};
}

/**
 * Who takes the damage instead (`rider.redirectDamage`): its own creature (`to: "self"`: Protective Bond), or a creature
 * within `range` of it (of the Token `around`, when given) other than itself, the attacker and the creature it protects
 * (`chosen`: Cloud Rune), its controller's pick when there are several. The runtime finds them
 * (`services.redirectCandidates`). `exclude` replaces those three; `includeSelf` offers its own creature first; `notHostile`
 * offers none hostile to its creature (the Golden Goblin Bicuspid's "an ally"); `notAllied`, none of its allies (a used
 * Action's "pick", Q148 default); `eligible`, only those its predicate admits,
 * judged from its creature (ineligibleTarget's facts: the 2024 Goblin Boss's "a Small or Medium ally", Q47; a `retarget`'s
 * or `targetChoice`'s own `eligible` too). `prompt` names the request and its text.
 * `tokenIds` offers only those Tokens (the creatures an automatic Trigger prepared). `count` over 1 picks up to that many
 * (`{candidates}`, a `targetChoice`'s). `{candidate}`, `{wait}`, or null.
 */
function redirectChoice(state, services, spec, stageId=ACTION_PIPELINE_STAGE_IDS.PAYMENT, prompt=REDIRECT_PROMPT) {
  if ( !spec || (typeof services?.redirectCandidates !== "function") ) return null;
  const event = state.sourceEvent ?? {};
  const reactor = state.source?.tokenId ?? null;
  // An attack moved with its roll is judged against each creature's AC with its cover from the attacker (Q114 default).
  const cover = (spec.sameRoll && event.source?.tokenId) ? {coverFrom: {tokenId: event.source.tokenId, tags: event.tags ?? []}} : {};
  const own = () => normalizeArray(services.redirectCandidates({tokenIds: [reactor], ...(spec.ownEligible ? {eligible: spec.ownEligible} : {}), ...cover}));
  const candidates = (spec.tokenIds ? normalizeArray(services.redirectCandidates({tokenIds: spec.tokenIds, ...cover}))
    : (spec.to === "self") ? own() : [...(spec.includeSelf ? own() : []),
    ...normalizeArray(services.redirectCandidates({...cover, around: spec.around ?? reactor, viewer: reactor, range: Number(spec.range) || 5,
      notHostile: spec.notHostile === true, ...(spec.notAllied ? {notAllied: true} : {}), ...(spec.eligible ? {eligible: spec.eligible} : {}), exclude: spec.exclude ?? [event.source?.tokenId, normalizeArray(event.targets)[0]?.tokenId, reactor].filter(Boolean)}))])
    .filter(candidate => !spec.only || spec.only.includes(candidate.target.tokenId));
  if ( candidates.length < 2 ) return candidates.length ? {candidate: candidates[0], candidates} : null;
  const several = Number(spec.count) > 1;
  const first = candidates.slice(0, several ? spec.count : 1).map(candidate => candidate.target.tokenId);
  const requestId = requestIdFor(state, prompt.id);
  const answer = getResolutionResponse(state, {requestId, type: RESOLUTION_REQUEST_TYPES.CHOICE});
  if ( !answer ) return {wait: waitResolutionStage({state, request: choiceRequest(state, {id: requestId, stageId,
    chooser: ROLL_AUTHORITY.SOURCE_CONTROLLER, title: prompt.title,
    payload: {id: prompt.id, type: several ? "select-many" : "select-one", required: true, label: prompt.label, ...(several ? {min: 1, max: spec.count} : {}),
      options: candidates.map(candidate => ({value: candidate.target.tokenId, label: candidate.target.name ?? candidate.target.tokenId})),
      defaultValue: several ? first : first[0]}}), reason: prompt.reason})};
  if ( several ) return {candidates: candidates.filter(candidate => pickedTokens(answer, prompt.id, spec.count).includes(candidate.target.tokenId))};
  const value = choiceAnswer(answer, prompt.id);
  return {candidate: candidates.find(candidate => candidate.target.tokenId === value) ?? candidates[0]};
}

/** The Token id a `select-one` answer names. */
function choiceAnswer(answer, id) {
  return String(answer.response?.value?.choices?.[id] ?? answer.response?.value ?? "");
}

/** The Token ids a `select-many` answer names, at most `count`, each once. */
function pickedTokens(answer, id, count) {
  const value = answer.response?.value?.choices?.[id] ?? answer.response?.value;
  return uniqueStrings(normalizeArray(value).map(String)).slice(0, count);
}

const REDIRECT_PROMPT = Object.freeze({id: "redirect", label: "WILDPATH.REDIRECT.Choose", title: "WILDPATH.REDIRECT.Title",
  reason: "Its creature chooses who takes the damage instead."});
const TARGET_CHOICE_PROMPT = Object.freeze({id: "target-choice", label: "WILDPATH.TARGET_CHOICE.Choose",
  title: "WILDPATH.TARGET_CHOICE.Title", reason: "Its creature chooses the creature its reaction acts on."});
// Its healing's creature (ownHealingRolls), in the same words.
const HEALING_CHOICE_PROMPT = Object.freeze({...TARGET_CHOICE_PROMPT, id: "healing-choice",
  reason: "Its creature chooses the creature its healing goes to."});

/**
 * A reaction's target picked as it is used (`targetChoice.from: "creatures"`: 2024 Potent Spellcasting's "itself or a
 * creature within 60 feet"): any creature within `range` feet of its own creature, itself too with `includeSelf`, none of
 * its allies with `notAllied` (a used Action's "pick"), its controller's pick when there are several (`redirectChoice`'s
 * prompt). The fixed ones ("self", "trigger-source", "trigger-target") are the runtime's, when it builds the reaction's child. `from: "around"`: one of the creatures its
 * automatic Trigger prepared as targets (those its `around` reaches: "one enemy within 5 feet of it"; an Action the
 * authority runs picks its "creatures" so too: runAuthorityAction). With `count`, up to that many of them, for its one
 * cost. `{state}` with those its targets, `{stop}` (a choice to wait for, or failing when nobody is in range), or null.
 */
function chosenTarget(state, services) {
  const spec = state.actionDefinition?.targetChoice;
  if ( !["creatures", "around"].includes(spec?.from) || !state.sourceEvent ) return null;
  // A save is prepared per target (its bonus, roll modes, Legendary Resistance) before this pick: with a save, only a
  // creature prepared so is offered, never one that would roll without them (one met since, Unaffected, out of reach).
  const prepared = state.actionDefinition?.save ? state.input?.save?.rollModesByTarget ?? null : null;
  const where = (spec.from === "around")
    ? {tokenIds: normalizeArray(state.input?.targets).map(target => target?.tokenId).filter(Boolean)}
    : {range: spec.range, includeSelf: spec.includeSelf === true, exclude: [], eligible: pickEligible(state.actionDefinition),
      ownEligible: state.actionDefinition.targeting?.eligible ?? null, notAllied: spec.notAllied};
  const count = Number(spec.count) || 1;
  const prompt = (count > 1) ? {...TARGET_CHOICE_PROMPT, label: "WILDPATH.TARGET_CHOICE.ChooseSeveral", title: "WILDPATH.TARGET_CHOICE.TitleSeveral"} : TARGET_CHOICE_PROMPT;
  const choice = redirectChoice(state, services, {...where, count, ...(prepared ? {only: Object.keys(prepared)} : {})},
    ACTION_PIPELINE_STAGE_IDS.TARGETING, prompt);
  if ( choice?.wait ) return {stop: choice.wait};
  const fail = reason => ({stop: failActionPlanningStage({state, stage: ACTION_RESOLUTION_STAGES.TARGETING,
    code: ACTION_RESOLVER_CODES.TARGETING_FAILED, reason})});
  const chosen = choice?.candidates ?? [choice?.candidate].filter(Boolean);
  if ( !choice ) return fail("No creature within range.");
  // The candidates are found again on the resume: a pick that has since left range, hidden or died isn't swapped for another.
  const answer = getResolutionResponse(state, {requestId: requestIdFor(state, TARGET_CHOICE_PROMPT.id), type: RESOLUTION_REQUEST_TYPES.CHOICE});
  const picks = !answer ? null : (count > 1) ? pickedTokens(answer, prompt.id, count) : [choiceAnswer(answer, prompt.id)];
  if ( !chosen.length || (picks && (picks.length !== chosen.length || chosen.some(({target}) => !picks.includes(target.tokenId)))) ) {
    return fail("The chosen creature can no longer be targeted.");
  }
  const context = state.input?.context ?? {};
  const targets = () => chosen.map(({target}) => clonePlain(target));
  // In place of the creature its child was built on: its candidates, and its footprint for the range stage to measure.
  const {actionDefinition} = state;
  return {state: updateResolutionState(state, {targets: targets(),
    // Fewer picked than it may pick are all its targets.
    ...((count > 1) ? {actionDefinition: {...actionDefinition, targeting: {...actionDefinition.targeting, count: chosen.length}}} : {}),
    input: {...state.input, targets: targets(),
    targeting: {...(state.input?.targeting ?? {}), candidates: [], targets: targets()},
    ...(context.spatial ? {context: {...context, spatial: {...context.spatial,
      targetFootprints: chosen.filter(({footprint}) => footprint).map(({target, footprint}) => ({...clonePlain(target), footprint: clonePlain(footprint)}))}}} : {}),
    durability: chosen.reduce(withCandidateDurability, state.input?.durability ?? {})}})};
}

/**
 * An Action's own damage moved off its target onto a creature within `retarget.range` feet of it, other than its own
 * creature and the creature whose event it answers (Superior Hunter's Prey), its controller's pick: `{state}` with the
 * redirect in its durability options, `{stop}` (a choice to wait for, or the Action failing when nobody is in range), or
 * null when it has no `retarget` or already chose.
 */
function retargeted(state, services) {
  const spec = state.actionDefinition?.retarget;
  const from = normalizeArray(state.input?.targets)[0]?.tokenId ?? null;
  if ( !spec || !from || state.input?.durability?.redirectsByTarget?.[from] ) return null;
  // It only answers a hit (its Trigger checks the mark and once a turn): used from the sheet, it has nothing to move.
  if ( !state.sourceEvent ) return {stop: failActionPlanningStage({state, stage: ACTION_RESOLUTION_STAGES.TARGETING,
    code: ACTION_RESOLVER_CODES.TARGETING_FAILED, reason: "Only as a reaction."})};
  const choice = redirectChoice(state, services, {range: spec.range, around: from, eligible: spec.eligible}, ACTION_PIPELINE_STAGE_IDS.DAMAGE_ROLL);
  if ( choice?.wait ) return {stop: choice.wait};
  if ( !choice?.candidate ) return {stop: failActionPlanningStage({state, stage: ACTION_RESOLUTION_STAGES.TARGETING,
    code: ACTION_RESOLVER_CODES.TARGETING_FAILED, reason: "No other creature within range."})};
  return {state: updateResolutionState(state, {input: {...state.input,
    durability: withRedirect(state.input?.durability, from, choice.candidate)}})};
}

/** Durability options with one more damage reduction for the creature at `key` (`reductionsByTarget`, by Token). */
function withDamageReduction(durability, key, reduction) {
  const options = (durability && (typeof durability === "object")) ? durability : {};
  if ( !key ) return options;
  const byTarget = options.reductionsByTarget ?? {};
  return {...options, reductionsByTarget: {...byTarget, [key]: [...normalizeArray(byTarget[key]), reduction]}};
}

function attackInputWithCurrentDefenses(attack, {state, targetActors=null, targetContexts: fallbackTargetContexts=[], targets: fallbackTargets=[]}={}) {
  // The tags its events carry (attackEventTags), for a defense that counts against some attacks only.
  const tags = [...(state.actionContext?.action?.tags ?? state.actionDefinition?.tags ?? []), ...attackEventTags(state, {attack})];
  const defenseKey = attack?.defenseKey ?? "ac";
  const hasTargetContexts = attack?.targetContexts != null || normalizeArray(fallbackTargetContexts).length > 0;
  const hasTargets = attack?.targets != null || normalizeArray(fallbackTargets).length > 0;
  // Its Actor's defense as it is now, not as declared, where its Token stood then (`standing`, withActorDefense).
  const withDefense = entry => {
    const standing = [entry, entry?.target, entry?.target?.target, entry?.target?.actor].map(part => part?.defenses?.[defenseKey]?.standing).find(Boolean);
    const defense = resolveActorDefense(actorForTarget(targetActors, entry), defenseKey, {tags, context: standing});
    return defense ? {...clonePlain(entry), defenses: {...(entry?.defenses ?? {}), [defenseKey]: {...defense, ...(standing ? {standing} : {})}}} : entry;
  };
  return {
    ...(attack ?? {}),
    ...(hasTargetContexts ? {targetContexts: normalizeArray(attack?.targetContexts ?? fallbackTargetContexts).map(withDefense)} : {}),
    ...(hasTargets ? {targets: normalizeArray(attack?.targets ?? fallbackTargets).map(withDefense)} : {})
  };
}

function actorForTarget(targetActors, target) {
  return lookupActorMap(targetActors, targetLookupRefObject(target));
}

function lookupActorMap(mapLike, target) {
  if ( !mapLike || !target ) return null;
  const refs = targetLookupRefs(targetLookupRefObject(target));
  const keys = uniqueStrings([
    ...refs,
    target.actorId,
    target.id,
    target.uuid,
    target.actorId ? `actor:${target.actorId}` : null,
    target.actorId ? `Actor.${target.actorId}` : null
  ]);
  if ( typeof mapLike === "function" ) {
    for ( const key of keys ) {
      const found = mapLike({actorId: target.actorId ?? null, ref: key, refs, target});
      if ( found ) return found;
    }
    return null;
  }
  for ( const key of keys ) {
    if ( mapLike?.[key] ) return mapLike[key];
  }
  return null;
}

function targetLookupRefObject(target) {
  const value = target?.target ?? target ?? {};
  return {
    ...value,
    actorId: value.actorId ?? value.actor?.id ?? null,
    uuid: value.uuid ?? value.actor?.uuid ?? null,
    id: value.id ?? value.actor?.id ?? null
  };
}

function summarizeAttackOutcome(resolution) {
  return {
    hitCount: resolution?.hits?.length ?? 0,
    missCount: resolution?.misses?.length ?? 0,
    outcomes: normalizeArray(resolution?.results).map(result => ({
      target: result?.target ?? null,
      outcome: result?.outcome ?? null,
      hit: result?.hit ?? false,
      defense: result?.defense ?? null,
      roll: result?.roll ?? null
    }))
  };
}

function resolveMaybeFunction(value, context) {
  return typeof value === "function" ? value(context) : value;
}

function uniqueStrings(values) {
  return [...new Set(normalizeArray(values).filter(value => value != null && value !== "").map(String))];
}

/* -------------------------------------------- */

/**
 * Once the Action's check is resolved, its damage, healing and effects are those for the outcome: an entry's
 * `checkOutcomePolicy` is "success" (the default), "failure" or "any". A tie that is nobody's is neither.
 */
function withCheckOutcome(definition, checkResolution) {
  if ( !definition || !checkResolution ) return definition;
  const outcome = checkResolution.success ? "success" : checkResolution.contest?.tied ? "tied" : "failure";
  const applies = entry => [outcome, "any"].includes(entry?.checkOutcomePolicy ?? "success");
  return {...definition, damage: (definition.damage ?? []).filter(applies), healing: (definition.healing ?? []).filter(applies),
    effects: (definition.effects ?? []).filter(applies), stabilize: definition.stabilize === true && checkResolution.success === true};
}

/**
 * Its damage components marked `damageTypeFrom: "event"` take the first damage type the event its reaction answers
 * dealt (`data.damageTypes`: damage.reduced's, either damage.applied phase's; never its tags, which list the Action's
 * static ones first), else keep their own `damageType` (Deflect Attacks' Redirect deals the type the attack dealt).
 * Worked out at every rebuild, so resistances, the card and hooks all see it.
 * shortcut: the first type only when the event dealt several (Q153 default); upgrade by feeding the event's types to a
 * damage-type configuration choice.
 */
function withEventDamageType(definition, event) {
  const type = normalizeArray(event?.data?.damageTypes)[0];
  if ( !type || !definition?.damage?.some(component => component?.damageTypeFrom === "event") ) return definition;
  return {...definition, damage: definition.damage.map(component => ((component?.damageTypeFrom === "event")
    ? {...component, damageType: type} : component))};
}

function preparedResolverInput(state) {
  const input = state.input ?? {};
  const effective = state.configuration?.effectiveDefinition ?? state.actionDefinition;
  const definition = withEventDamageType(withCheckOutcome(effective, state.results?.checkResolution), state.sourceEvent);
  if ( !definition ) return clonePlain(input) ?? {};
  // A kind the check removed entirely must not come back from the input earlier stages carried over.
  const removed = kind => !!effective?.[kind]?.length && !definition[kind]?.length;
  // Nor one entry of several: the effect rows of the check's other outcome.
  const left = new Set((definition.effects ?? []).map(effect => effect?.id));
  const unmet = new Set((effective?.effects ?? []).map(effect => effect?.id).filter(id => id && !left.has(id)));
  const effectsLeft = (unmet.size && input.effects) ? {...input.effects, ...Object.fromEntries(["conditions", "items"].filter(kind => input.effects[kind])
    .map(kind => [kind, input.effects[kind].filter(entry => !unmet.has(entry?.metadata?.effectDefinitionId))]))} : input.effects;
  // Nor one its configuration removed (a declined "you can"): the runtime prepared its roll from the Action as written.
  const unconfigured = kind => (state.configuration?.baseDefinition?.[kind] && !effective?.[kind]) ? null : input[kind];
  const prepared = actionDefinitionToResolverInput(definition, {
    actorSystem: input.actorSystem,
    source: input.source,
    targets: input.targets ?? [],
    targeting: input.targeting,
    attack: unconfigured("attack"),
    save: unconfigured("save"),
    check: unconfigured("check"),
    damage: removed("damage") ? null : input.damage,
    sourceDamage: input.sourceDamage,
    healing: removed("healing") ? null : input.healing,
    ownHealing: input.ownHealing,
    effects: removed("effects") ? null : effectsLeft,
    context: input.context ?? {},
    policies: input.policies ?? {}
  });
  // A rider's healing for its Action's user (`input.riderOwnHealing`, riderPatch) follows the definition's own, each as
  // rolled when it was (its copy in `ownHealing`), as a rider's damage rides `damage.extraComponents`.
  const rolledOwn = id => normalizeArray(input.ownHealing?.components).find(component => component?.id === id);
  const riderOwn = normalizeArray(input.riderOwnHealing).map(component => rolledOwn(component.id) ?? component);

  return withDrawnParts({
    ...input,
    ...prepared,
    // A rider gave its damage up (`forgoDamage`): whatever the definition or an earlier stage planned.
    ...(input.damageForgone ? {damage: null} : {}),
    // Read from the definition alone: an entry the check removed must not come back from the input carried over.
    ownHealing: riderOwn.length ? {...(prepared.ownHealing ?? {}), components: [...normalizeArray(prepared.ownHealing?.components), ...riderOwn]}
      : (prepared.ownHealing ?? null),
    actorSystem: input.actorSystem,
    action: input.action,
    source: input.source,
    durability: input.durability,
    configuration: input.configuration,
    selectedPaymentOptionId: input.selectedPaymentOptionId ?? null
  }, state.results?.drawResolution, (effective?.configuration ?? []).find(entry => entry?.id === effective?.draw?.choiceId));
}

function configurationWithValidatedPayment(configuration, validation) {
  return {
    ...clonePlain(configuration),
    payment: {
      ...(configuration.payment ?? {}),
      discovery: validation.payment.discovery,
      selectedPaymentOptionId: validation.payment.selectedPaymentOptionId,
      selectedPaymentPlan: validation.payment.selectedPaymentPlan
    },
    selectedPaymentOptionId: validation.payment.selectedPaymentOptionId,
    selectedPaymentPlan: validation.payment.selectedPaymentPlan
  };
}

function needsTargetInput({targeting, targets}) {
  if ( !targeting?.required && !needsTargetRefinement(targeting) ) return false;
  if ( needsTargetRefinement(targeting) ) return true;
  return !hasTargetInputs({targeting, targets});
}

/**
 * A refinement prompt shows the authority's default selection (all eligible, by default), so the chooser's
 * changes become real select/deselect decisions. Without it, ticking one of three counted as all three.
 */
function targetingWithDefaultSelection(state, input, targeting) {
  const preview = resolveActionTargets({
    source: state.source ?? input.source ?? null,
    targetSet: targeting.targetSet ?? null,
    candidates: targeting.candidates ?? [],
    targets: targeting.targets ?? [],
    eligibilityPolicy: targeting.eligibilityPolicy ?? {},
    refinementPolicy: targeting.refinementPolicy ?? {},
    context: {...(targeting.context ?? {})},
    metadata: targeting.metadata ?? {}
  });
  const selected = new Set((preview.selectionRequest?.currentlySelected ?? []).map(String));
  // Each one's default share of the instances, where the Action has them.
  const shares = new Map(normalizeArray(preview.targetContexts).filter(context => context.instances != null)
    .map(context => [String(context.target?.id), context.instances]));
  const mark = candidate => {
    const id = String(candidate.id ?? candidate.targetId);
    return {...candidate, selected: selected.has(id), ...(shares.has(id) ? {share: shares.get(id)} : {})};
  };
  return {
    ...targeting,
    ...(targeting.candidates ? {candidates: targeting.candidates.map(mark)} : {}),
    ...(targeting.targetSet ? {targetSet: {...targeting.targetSet, candidates: (targeting.targetSet.candidates ?? []).map(mark)}} : {})
  };
}

/**
 * Its user already gave each target its share of the Action's instances as it aimed (`shares`, by Token id: Magic Missile's
 * darts), so how they are shared is not asked again. Shares that don't fit its targets and count are ignored: it is asked.
 */
function withAimedShares(targeting) {
  const {instances, sharesOf} = targeting?.refinementPolicy ?? {};
  const candidates = (targeting?.candidates ?? []).filter(candidate => !sharesOf?.[candidate.id]);
  if ( !targeting?.shares || (instances == null) || !candidates.length || targeting.decisions?.length ) return targeting;
  const counts = candidates.map(candidate => targeting.shares[rollModeTargetKey(candidate)]);
  if ( counts.some(count => !Number.isInteger(count) || (count < 1))
    || (counts.reduce((sum, count) => sum + count, 0) !== finiteNumber(instances)) ) return targeting;
  return {...targeting, decisions: candidates.map((candidate, index) => ({operation: TARGET_OPERATIONS.SELECT, targetId: candidate.id, count: counts[index]}))};
}

function needsTargetRefinement(targeting) {
  if ( !targeting ) return false;
  const policy = targeting.refinementPolicy ?? {};
  // Asked as if no one kept from its chooser (`undisclosed`) were there: a prompt for them alone would tell of them.
  const candidates = (targeting.candidates ?? targeting.targetSet?.candidates ?? []).filter(candidate => candidate?.undisclosed !== true);
  if ( !candidates.length || (targeting.decisions ?? []).length ) return false;
  // One that must keep all those shown leaves no choice (as runAuthorityAction works it out), whether or not one is hidden:
  // a prompt only when nobody is would tell of it.
  if ( (policy.requiresSelection === true) && !(finiteNumber(policy.minSelections) >= candidates.length) ) return true;
  const min = positiveLimit(policy.minSelections ?? policy.minChoices);
  if ( (policy.defaultSelection ?? TARGET_DEFAULT_SELECTION.ALL) === TARGET_DEFAULT_SELECTION.NONE && min ) return true;
  const max = finiteNumber(policy.maxSelections ?? policy.maxChoices);
  // Fewer creatures than instances, but more than one: how they share them is its user's to say (one whose share is
  // others', `sharesOf`, not counted).
  const instances = finiteNumber(policy.instances);
  const sharing = candidates.filter(candidate => !policy.sharesOf?.[candidate.id]).length;
  if ( (instances != null) && (sharing > 1) && (sharing < instances) ) return true;
  return max != null && candidates.length > max;
}

function hasTargetInputs({targeting, targets}) {
  return !!targets?.length
    || !!targeting?.targets?.length
    || !!targeting?.candidates?.length
    || !!targeting?.targetSet?.candidates?.length
    || !!targeting?.targetSet;
}

function hasRollTotal(roll) {
  if ( roll == null ) return false;
  if ( typeof roll === "number" ) return Number.isFinite(roll);
  return Number.isFinite(Number(roll.total));
}

function rollRequestFromAcceptedResponse(accepted, fallbackFactory) {
  return accepted?.request?.payload?.rollRequest ?? fallbackFactory();
}

/**
 * A roll's mode: its own, or with a reroll's `extra` mode (Countercharm's Advantage) as one more source, cancelling
 * source for source against the sources it was rolled with (`rollModeSources`).
 */
function rerollMode(roll, own, extra=null) {
  if ( !extra ) return own;
  return combineRollModes([...(roll.rollModeSources ?? [own].filter(Boolean)), extra]);
}

/** A roll's modifier with a reroll's own `bonus` (Indomitable) added. */
function withRerollBonus(known, bonus) {
  return bonus ? {known: known.known, value: (Number(known.value) || 0) + bonus} : known;
}

/**
 * Where a d20's number comes from (the runtime's `breakdown`), for its request: `reasons` its own target's, and on its first
 * roll (`mode`: firstRollMode) what its roll-mode offers `changed`, by their features' names. Nothing without one.
 */
function breakdownOf(breakdown, {mode=null, cancelled=null, reasons=null}={}) {
  if ( !breakdown ) return {};
  const {reasonsByTarget: _reasonsByTarget, ...record} = breakdown;
  const changed = (mode && cancelled) ? [cancelled, ...(cancelled.more ?? [])]
    .map(({name, add}) => ({mode: add ? normalizeRollMode(add) : ROLL_MODES.NORMAL, name: name ?? "WILDPATH.REASONS.Other"})) : [];
  return {breakdown: {...record, ...(reasons ? {reasons} : {}), ...(changed.length ? {changed} : {})}};
}

function attackRollRequestForState(state, input, {suffix="attack-roll", bonus: rerollBonus=0, rollMode=null, target=null, mode=null}={}) {
  const attack = input.attack ?? {};
  const modifier = withRerollBonus(rollModifierInfo(attack, ["attackBonus", "modifierTotal", "totalModifier", "modifier", "bonus"]), rerollBonus);
  const bonus = bonusDiceRequest(attack.dice, modifier);
  const floor = naturalMinimumRequest(attack.naturalMinimum, bonus.definition);
  return createD20RollRequest({
    id: requestIdFor(state, suffix),
    resolutionId: state.id,
    type: ROLL_TYPES.ATTACK,
    modifier: modifier.value,
    formula: attack.formula ?? attack.rollFormula ?? null,
    // One of several attacks (Scorching Ray's rays) rolls with its own mode (instanceRollMode).
    rollMode: rerollMode(attack, mode ?? attack.rollMode ?? attack.advantageState ?? attack.roll?.mode, rollMode),
    visibility: attack.visibility ?? input.context?.messageMode,
    source: state.source ?? input.source ?? null,
    target: target ?? firstRollTarget(input),
    chooser: attack.chooser ?? ROLL_AUTHORITY.SOURCE_CONTROLLER,
    authority: attack.authority ?? {kind: ROLL_AUTHORITY.SOURCE_CONTROLLER},
    modifiers: (attack.modifiers && !rerollBonus) ? attack.modifiers : (modifier.known ? [{id: "attack-modifier", value: modifier.value}] : []),
    ...bonus,
    ...(floor.definition ? {definition: floor.definition} : {}),
    expected: {...(bonus.expected ?? {validateTotalFromNatural: modifier.known, modifierTotal: modifier.known ? modifier.value : null}), ...(floor.expected ?? {}),
      ...((attack.policy?.criticalOnDoubles) ? {asksDoubles: true} : {})},
    metadata: {
      actionDefinitionId: state.actionDefinition?.id ?? null,
      rollKind: "attack",
      defenseKey: attack.defenseKey ?? "ac",
      statistic: attack.statistic ?? null,
      attackType: attack.type ?? null,
      ...breakdownOf(attack.breakdown, {mode, cancelled: attack.rollModeCancelled, reasons: attack.breakdown?.reasonsByTarget?.[rollModeTargetKey(target)]})
    }
  });
}

/**
 * A d20 counted as at least `minimum` (Reliable Talent, Trance of Order): `min<N>` on the d20 of `definition` (its bonus
 * dice kept), and `expected.naturalMinimum`, so a typed natural is raised to it and an attack's natural 1 is not a miss.
 * Empty without a minimum over 1.
 */
function naturalMinimumRequest(minimum, definition=null) {
  const floor = (Number(minimum) > 1) ? Math.trunc(minimum) : null;
  if ( !floor ) return {};
  const dice = (definition?.dice ?? [{id: "d20", number: 1, faces: 20, purpose: "d20"}])
    .map(die => ((die.purpose === "d20") ? {...die, modifiers: [`min${floor}`]} : die));
  return {definition: {...(definition ?? {}), dice}, expected: {naturalMinimum: floor}};
}

function checkRollRequestForState(state, input, {suffix="check-roll", bonus: rerollBonus=0, rollMode=null, mode=null}={}) {
  const check = input.check ?? {};
  const modifier = withRerollBonus(rollModifierInfo(check, CHECK_MODIFIER_KEYS), rerollBonus);
  const bonus = bonusDiceRequest(check.dice, modifier);
  const floor = naturalMinimumRequest(check.naturalMinimum, bonus.definition);
  return createD20RollRequest({
    id: requestIdFor(state, suffix),
    resolutionId: state.id,
    type: check.skill ? ROLL_TYPES.SKILL_CHECK : ROLL_TYPES.ABILITY_CHECK,
    modifier: modifier.value,
    // Its first d20 with its mode cancelled (`mode`: rollModeCancel), never a reroll.
    rollMode: rerollMode(check, mode ?? check.rollMode, rollMode),
    // A contest's other side keeps `system`, as a save: its roller's own message mode decides, not the initiator's.
    visibility: check.visibility ?? (check.roller ? undefined : input.context?.messageMode),
    dc: check.dc ?? null,
    source: check.roller ?? state.source ?? input.source ?? null,
    chooser: check.chooser ?? ROLL_AUTHORITY.SOURCE_CONTROLLER,
    authority: check.authority ?? {kind: ROLL_AUTHORITY.SOURCE_CONTROLLER},
    modifiers: modifier.known ? [{id: "check-modifier", value: modifier.value}] : [],
    ...((floor.definition ?? bonus.definition) ? {definition: {dice: (floor.definition ?? bonus.definition).dice}} : {}),
    expected: {validateTotalFromNatural: modifier.known, modifierTotal: modifier.known ? modifier.value : null, ...(bonus.expected ?? {}),
      ...floor.expected, ...((Number(check.totalMinimum) > 1) ? {totalMinimum: Math.trunc(check.totalMinimum)} : {})},
    metadata: {actionDefinitionId: state.actionDefinition?.id ?? null, rollKind: "check", ability: check.ability ?? null,
      skill: check.skill ?? null, ...(check.labelKey ? {labelKey: check.labelKey} : {}),
      ...breakdownOf(check.breakdown, {mode, cancelled: check.rollModeCancelled})}
  });
}

/** A target's save mode: its own, or with a reroll's `extra` mode as one more source. */
function saveRollMode(save, key, extra=null) {
  const own = save.rollModesByTarget?.[key] ?? save.rollMode ?? save.advantageState ?? save.roll?.mode;
  if ( !extra ) return own;
  return combineRollModes([...(save.rollModeSourcesByTarget?.[key] ?? [own].filter(Boolean)), extra]);
}

function saveRollRequestForState(state, input, {target=null, suffix="save-roll", bonus=0, rollMode=null, mode=null}={}) {
  const save = input.save ?? {};
  // A check in the save's place (`save.check`): what its target rolls, marked so its roller is still the one asked and named.
  const pick = save.check ? save.abilityByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))] ?? save.check[0] : null;
  // Each target adds its own save bonus, which the runtime keys by Token.
  const targetBonus = save.modifiersByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))];
  const known = Number.isFinite(targetBonus) ? {known: true, value: targetBonus}
    : rollModifierInfo(save, ["saveBonus", "modifierTotal", "totalModifier", "modifier", "bonus"]);
  const modifier = bonus ? {known: known.known, value: (Number(known.value) || 0) + bonus} : known;
  const dice = bonusDiceRequest(save.diceByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))] ?? save.dice, modifier);
  const totalMinimum = save.totalMinimumByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))];
  const floor = naturalMinimumRequest(save.naturalMinimumByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))], dice.definition);
  return createD20RollRequest({
    id: requestIdFor(state, suffix),
    resolutionId: state.id,
    type: !pick ? ROLL_TYPES.SAVING_THROW : WILDPATH.SKILLS[pick] ? ROLL_TYPES.SKILL_CHECK : ROLL_TYPES.ABILITY_CHECK,
    modifier: modifier.value,
    formula: save.formula ?? save.rollFormula ?? null,
    // Each target rolls with its own advantage or disadvantage, which the runtime keys by Token; a reroll's own mode
    // (Countercharm's Advantage) is one more source, cancelling source for source.
    // Its first d20 with its mode cancelled (`mode`: rollModeCancel), never a reroll.
    rollMode: mode ?? saveRollMode(save, rollModeTargetKey(target ?? firstRollTarget(input)), rollMode),
    // Saves keep `system` visibility: the roller's own message mode decides (see withRollerVisibility).
    dc: save.dc ?? null,
    source: target ?? firstRollTarget(input) ?? state.source ?? input.source ?? null,
    target: state.source ?? input.source ?? null,
    chooser: save.chooser ?? ROLL_AUTHORITY.TARGET_CONTROLLER,
    authority: save.authority ?? {kind: ROLL_AUTHORITY.TARGET_CONTROLLER},
    modifiers: save.modifiers ?? (modifier.known ? [{id: "save-modifier", value: modifier.value}] : []),
    // Each target's own bonus dice (Bless), d20 floor (Trance of Order) and total floor (Indomitable Might), keyed by
    // Token like its bonus.
    ...((floor.definition ?? dice.definition) ? {definition: floor.definition ?? dice.definition} : {}),
    expected: {
      validateTotalFromNatural: modifier.known,
      modifierTotal: modifier.known ? modifier.value : null,
      ...(dice.expected ?? {}),
      ...floor.expected,
      ...((Number(totalMinimum) > 1) ? {totalMinimum: Math.trunc(totalMinimum)} : {})
    },
    metadata: {
      actionDefinitionId: state.actionDefinition?.id ?? null,
      rollKind: "save",
      // The save its target chose, when it may (a Grapple's Might or Agility).
      saveKey: save.abilityByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))] ?? save.saveKey ?? save.ability ?? null,
      ability: save.abilityByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))] ?? save.ability ?? null,
      dcKey: save.dcKey ?? "save",
      ...breakdownOf(save.breakdownByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))],
        {mode, cancelled: save.rollModeCancelledByTarget?.[rollModeTargetKey(target ?? firstRollTarget(input))]}),
      ...(pick ? {rollKind: "check", targetCheck: true, ability: WILDPATH.ABILITIES[pick] ? pick : null, skill: WILDPATH.SKILLS[pick] ? pick : null} : {})
    }
  });
}

function rollModifierInfo(data, keys) {
  for ( const key of keys ) {
    const value = finiteNumber(data?.[key]);
    if ( value != null ) return {known: true, value};
  }
  const statisticValue = finiteNumber(data?.statistic?.modifier ?? data?.statistic?.totalModifier ?? data?.statistic?.bonus);
  if ( statisticValue != null ) return {known: true, value: statisticValue};
  return {known: false, value: 0};
}

function firstRollTarget(input) {
  return input.targets?.[0]
    ?? input.targeting?.targets?.[0]
    ?? input.targeting?.candidates?.[0]?.target
    ?? input.targeting?.targetSet?.candidates?.[0]?.target
    ?? null;
}

/** The request that asks `rollRequest`'s roller for its roll; `payload` is what its prompt shows beside it. */
function rollResolutionRequest(state, rollRequest, {stageId, rollKind, payload={}}) {
  return createResolutionRequest({
    id: rollRequest.id,
    resolutionId: state.id,
    stageId,
    type: RESOLUTION_REQUEST_TYPES.ROLL,
    expectedResponseType: "roll-result",
    chooser: rollRequest.chooser,
    authority: rollRequest.authority,
    validation: {rollRequestId: rollRequest.id, semanticType: rollRequest.type,
      requireNatural: rollRequest.expected.requireNatural, formula: rollFormulaForRequest(rollRequest).formula ?? null},
    payload: {actionDefinitionId: state.actionDefinition?.id ?? null, rollKind, rollRequest, ...payload}
  });
}

/** What the answer `value` to `rollRequest` gives: `{result}`, or `{fail}` (the failed stage) when it is no such roll. */
function acceptedRoll(state, value, rollRequest) {
  const {ok, code, reason, validation, result} = normalizeRollResponseValue(value,
    {request: rollRequest, completedRequestIds: completedRollRequestIds(state)});
  if ( ok ) return {result};
  const requestId = rollRequest.id;
  return {fail: failResolutionStage({state, code, reason, errors: [{code, reason, requestId, validation}],
    data: {requestId, rollRequest, validation}})};
}

/** A roll's row in `rollResults`; `row` adds its `type`, `roll` and whose it is. */
function rollResultRow(rollRequest, result, {type, ...row}) {
  return {requestId: rollRequest.id, type, semanticType: result.type, rollRequest, rollResult: result, ...row};
}

/** The state patch that records an answered roll. */
function rollRecorded(state, rollRequest, result, row) {
  return {rollRequests: appendRollRequest(state.rollRequests, rollRequest),
    rollResults: [...state.rollResults, rollResultRow(rollRequest, result, row)]};
}

/** The end of a stage whose one d20 (`key`: its attack or save) is answered: the roll recorded and set on its input. */
function recordedD20(state, input, key, accepted, rollRequest) {
  const {fail, result} = acceptedRoll(state, accepted.response.value, rollRequest);
  if ( fail ) return fail;
  const roll = rollResultToResolverRoll(result);
  return continueResolutionStage({
    state: updateResolutionState(state, {input: {...input, [key]: {...input[key], roll}},
      ...rollRecorded(state, rollRequest, result, {type: `${key}-roll`, roll})}),
    data: {requestId: rollRequest.id, rollRequestId: rollRequest.id, semanticType: result.type}
  });
}

/** The request that asks `chooser` (`authority`: whom exactly, else that kind of user) for a choice. */
function choiceRequest(state, {id, stageId, chooser, authority=null, payload, title}) {
  return createResolutionRequest({id, resolutionId: state.id, stageId, type: RESOLUTION_REQUEST_TYPES.CHOICE,
    expectedResponseType: "choice", chooser, authority: authority ?? {kind: chooser}, payload, metadata: {title}});
}

function appendRollRequest(requests, rollRequest) {
  const normalized = normalizeArray(requests);
  if ( normalized.some(request => request?.id === rollRequest.id) ) {
    return normalized.map(request => request?.id === rollRequest.id ? rollRequest : request);
  }
  return [...normalized, rollRequest];
}

function completedRollRequestIds(state) {
  return normalizeArray(state.rollResults)
    .map(result => result?.rollResult?.requestId ?? result?.rollRequest?.id ?? result?.requestId)
    .filter(value => value != null)
    .map(String);
}

function hasSaveRollInput(save, input) {
  if ( hasRollTotal(save.roll) ) return true;
  const saveKey = save.saveKey ?? save.ability ?? null;
  return [save.targetContexts, save.targets, input.targets, input.targeting?.targets, input.targeting?.candidates,
    input.targeting?.targetSet?.candidates].some(entries => hasTargetSaveData(entries, saveKey));
}

function hasTargetSaveData(entries, saveKey) {
  return normalizeArray(entries).some(entry => {
    const target = entry?.target ?? entry;
    return hasRollTotal(entry?.roll) || hasRollTotal(target?.roll) || [entry, target, target?.target, target?.actor]
      .some(holder => hasRollTotal(holder?.save) || (saveKey && hasRollTotal(holder?.saves?.[saveKey])));
  });
}

function actionFromDefinition(definition, action) {
  if ( definition ) return {
    id: definition.id ?? action?.id ?? action?.uuid ?? null,
    type: definition.category ?? action?.type ?? "action",
    name: definition.label ?? action?.name ?? null,
    slug: definition.slug ?? action?.slug ?? action?.system?.slug ?? null,
    // The Item it came from (actionRef's `identifier`).
    identifier: action?.flags?.wildpath?.source?.identifier ?? action?.identifier ?? null,
    system: {
      definition: clonePlain(definition),
      tags: [...(definition.tags ?? [])],
      slug: definition.slug ?? null
    },
    metadata: {
      ...(definition.metadata ?? {}),
      actionDefinitionId: definition.id ?? null
    }
  };
  return {
    id: action?.id ?? action?.uuid ?? null,
    type: action?.type ?? "action",
    name: action?.name ?? null,
    slug: action?.slug ?? action?.system?.slug ?? null,
    identifier: action?.flags?.wildpath?.source?.identifier ?? action?.identifier ?? null,
    system: {
      definition: clonePlain(action?.definition ?? action?.actionDefinition ?? action?.system?.definition ?? action?.system?.actionDefinition ?? null),
      tags: clonePlain(action?.tags ?? action?.system?.tags ?? []) ?? []
    },
    metadata: clonePlain(action?.metadata ?? {}) ?? {}
  };
}

function actorSource(actor) {
  if ( !actor ) return null;
  return {
    id: actor.id ?? actor.uuid ?? null,
    uuid: actor.uuid ?? null,
    actorId: actor.id ?? null,
    name: actor.name ?? null,
    type: actor.type ?? "actor"
  };
}

function markActionPipelineStage(state, {
  stageId,
  status,
  lifecycleStatus,
  code=ACTION_PIPELINE_CODES.OK,
  reason=null,
  data={}
}) {
  return updateResolutionState(state, {
    status: lifecycleStatus,
    currentStageId: stageId,
    completedStageIds: status === RESOLUTION_STAGE_STATUS.COMPLETED
      ? appendUnique(state.completedStageIds, stageId)
      : state.completedStageIds,
    stageStatuses: {
      ...state.stageStatuses,
      [stageId]: status
    },
    trace: [
      ...state.trace,
      {
        id: `trace:${state.id}:${state.trace.length + 1}`,
        stageId,
        status,
        result: status === RESOLUTION_STAGE_STATUS.FAILED ? "fail" : "continue",
        code,
        reason,
        requestIds: [],
        data: clonePlain(data) ?? {}
      }
    ]
  });
}

function actionPipelineResult(state, code) {
  const {status} = state;
  return {
    ok: ![RESOLUTION_STATE_STATUS.FAILED, RESOLUTION_STATE_STATUS.CANCELLED].includes(status),
    code,
    status,
    waiting: state.pendingRequests.length > 0,
    completed: status === RESOLUTION_STATE_STATUS.COMPLETED,
    state
  };
}

function requestIdFor(state, suffix) {
  return `request:${state.id}:${suffix}`;
}

function positiveLimit(value) {
  if ( value == null ) return false;
  const number = finiteNumber(value);
  return number == null ? true : number > 0;
}

function normalizeArray(value) {
  if ( value == null ) return [];
  if ( Array.isArray(value) ) return value;
  if ( value instanceof Set ) return [...value];
  return [value];
}

function appendUnique(values, value) {
  return [...new Set([...values, value].filter(entry => entry != null).map(String))];
}
