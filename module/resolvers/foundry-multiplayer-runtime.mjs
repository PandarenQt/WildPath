import {gmNotice, noticeText} from "../helpers/gm-notice.mjs";
import {eligibilityRefusal, movementMessage, refusalMessage} from "../helpers/refusal-messages.mjs";
export {refusalMessage};
import {createFoundryEnchantments} from "../adapters/foundry-v14-enchantments.mjs";
import {targetsAfterRefusal} from "../adapters/foundry-v14-targets.mjs";
import {controllerAuthority, portentOffer} from "../adapters/foundry-v14-portent.mjs";
import {combatOf, combatTurnContext, creatureToken, creatureTokens, deadCreature, initiativeSwap, mountOf, planeOf} from "../adapters/foundry-v14-creature-tokens.mjs";
import {enchantedObjectsWithin, enchantmentsOf} from "../adapters/foundry-v14-enchantments.mjs";
import {carriesRules} from "../adapters/foundry-v14-place-rules.mjs";
import {WILDPATH} from "../config.mjs";
import {durationSeconds, fightSeconds} from "../helpers/combat-timeline.mjs";
import {actionTags, rollModesFromRuleElements, rollOutcomesFromRuleElements, situationsFromRuleElements} from "../helpers/rule-elements.mjs";
import {effectStart} from "./condition-effect-commit-resolver.mjs";
import {createFoundryDigitalRollProvider} from "../adapters/foundry-digital-roll-provider.mjs";
import {createFoundryV14DocumentPersistenceAdapter} from "../adapters/foundry-v14-persistence-adapter.mjs";
import {closeFoundryPrompt, createFoundryV14PromptAdapter, setPassBackAvailable} from "../adapters/foundry-v14-prompt-adapter.mjs";
import {foundryActorSystemSnapshot} from "../adapters/foundry-v14-actor-system-adapter.mjs";
import {
  createFoundryV14ResolutionSocketAdapter,
  foundryUserDirectory
} from "../adapters/foundry-v14-resolution-socket-adapter.mjs";
import {createFoundryV14TacticalGridAdapter, foundryTokenCreatureSize, standingAt} from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import {brokenConcentrationTargets, outcomeTargets, pushable, pushedTargets, rolledTargets} from "../helpers/forced-movement.mjs";
import {createFoundryV14UserQueryTransport} from "../adapters/foundry-v14-user-query-transport.mjs";
import {createDisclosureRoutedTransport} from "../adapters/disclosure-routed-transport.mjs";
import {createFoundryV14ChatCardAdapter} from "../adapters/foundry-v14-chat-card-adapter.mjs";
import {createFoundryReactionProvider, redirectTokens, relationsToSource} from "../adapters/foundry-v14-reaction-provider.mjs";
import {SURPRISE_QUERY, createFoundryFights} from "../adapters/foundry-v14-fights.mjs";
import {askFight, askSurprised} from "../applications/fight-offer.mjs";
import {hostileTurns, recordTurnedHostile, tokensHostile} from "../adapters/foundry-v14-hostility.mjs";
import {foundryActionReactionServices, foundryBeforeStepReaction} from "../adapters/foundry-v14-reaction-services.mjs";
import {areaPlacementCount, areaPointHeight, foundryAreaFootprint, foundryAreaHeights, foundryAreaTargetTokens} from "../adapters/foundry-v14-area-placement.mjs";
import {noticeAreas} from "../adapters/foundry-v14-search.mjs";
import {areaBarsLanding, areaBarsReach, areaFieldsCenter, areaHiddenFromPlayers, areaOfFlag, areasEndedBy, areasLeftBy, createFoundryPersistentAreas, parentAreaOf, spellAreasWithin} from "../adapters/foundry-v14-persistent-areas.mjs";
import {combatTurnKey, isCombatantOf, movementTracked, requiresContext, requiresReason, slotTurnOf, tooFarGone, timedStart, tooLongForCombat, waitsForTurn} from "../helpers/combat.mjs";
import {barredUnprepared, FREE_OPTION, NO_LEVELED_SPELL_AFTER, switchedOffReason} from "../helpers/cast-options.mjs";
import {dipsNear} from "../adapters/foundry-v14-dip.mjs";
import {isLockAction, lockBeside, openLock} from "../adapters/foundry-v14-locks.mjs";
import {createFoundryTeleports, markedRegions, swapBarred, swapLandings, teleportDestination} from "../adapters/foundry-v14-teleport.mjs";
import {alliedTokens, alliesOf, allyDistance, allyNearTarget, createFoundryAuras, effectGiver, eligibleTargetInRange, enemiesWithin, helpedByAlly, inTheAir, tokenDistance} from "../adapters/foundry-v14-auras.mjs";
import {sunlightContext} from "../adapters/foundry-v14-sunlight.mjs";
import {environmentContext} from "../adapters/foundry-v14-environment.mjs";
import {AUTOMATION_QUERY, RELEASE_QUERY, answersEvent, breatheAgain, createFoundryAutomationDispatcher, creaturesWithEffects, playerOf, runAuthorityAction, tokenSource, worldCreatures} from "../adapters/foundry-v14-automation-dispatcher.mjs";
import {COMPANION_QUERY, createFoundryCompanions} from "../adapters/foundry-v14-companions.mjs";
import {createFoundryDying, dyingConsequence} from "../adapters/foundry-v14-dying.mjs";
import {createFoundrySummons} from "../adapters/foundry-v14-summons.mjs";
import {createFoundryTemporaryItems, grantBatch, isBatchGrant} from "../adapters/foundry-v14-temporary-items.mjs";
import {createFoundryForcedMovement, movedToward, pushLanding} from "../adapters/foundry-v14-forced-movement.mjs";
import {createFoundryForcedTurns} from "../adapters/foundry-v14-forced-turns.mjs";
import {castName} from "../adapters/foundry-v14-concentration.mjs";
import {createFoundryCarry} from "../adapters/foundry-v14-carry.mjs";
import {createFoundryFalling} from "../adapters/foundry-v14-falling.mjs";
import {createFoundryGmPrompts, GM_PROMPT_QUERY} from "../adapters/foundry-v14-gm-prompts.mjs";
import {createRollModeOffers, ROLL_MODE_QUERY} from "../adapters/foundry-v14-roll-mode-offers.mjs";
import {createFoundryTokenSize} from "../adapters/foundry-v14-token-size.mjs";
import {createFoundryRemoved, removedFromScene} from "../adapters/foundry-v14-removed.mjs";
import {createFoundryHolders} from "../adapters/foundry-v14-holders.mjs";
import {createFoundryTurnDamage} from "../adapters/foundry-v14-turn-damage.mjs";
import {knownTo, rollRecord} from "../adapters/foundry-v14-roll-breakdown.mjs";
import {attackSight, closeCombatContext, conditionImmunityFacts, ineligibleTarget, longRangeContext, placeContext, targetFacts, underwaterContext} from "../adapters/foundry-v14-senses.mjs";
import {actingOrigins, actingSight, standingFrom} from "../adapters/foundry-v14-acting-origin.mjs";
import {compelledAttackBarred, effectSourceOutOfSight, fearContext} from "../adapters/foundry-v14-fear.mjs";
import {COVER_BONUS, COVER_ORDER, coverBetween, foundrySightCollision, heldCover} from "../adapters/foundry-v14-cover.mjs";

/** Whether a creature's Token fails its Action's `targeting.eligible` (ineligibleTarget). */
const ineligible = (definition, token, sourceToken) => ineligibleTarget(definition?.targeting?.eligible, token, sourceToken);

/**
 * The cover `targetToken` has against an Action of `sourceToken` (2024): from its corners, or from an area's point of
 * origin (a radial area's first point, on the caster's Level at the height it is placed at; a cone or line starts at the
 * caster). "none" without walls to test (no canvas).
 * `noCover`: a lasting area's or aura's own trigger (Q37), or a GM card's entry on creatures the GM chose, which no wall
 * or creature covers against; only a creature's own Total Cover (a swallowed creature's) still keeps it out (Q103
 * default). `item`: the Action's Item, whose own `cover.ignored` Modifiers count for it alone (Sacred Flame's save).
 * `coverSource`: the Token its walls and creatures between are judged from instead (an anchored burst's centre, the
 * dispatcher's `coverFrom`), which has none against itself.
 */
export function actionCover({definition, sourceToken, targetToken, points=[], noCover=false, item=null, coverSource=null}) {
  if ( !sourceToken || !targetToken || (targetToken.id === (coverSource ?? sourceToken).id) ) return "none";
  // Its own cover condition (a swallowed creature's Total Cover: heldCover), else none; the walls' if better.
  const held = heldCover(targetToken, sourceToken);
  if ( noCover ) return (held === "total") ? "total" : "none";
  const collides = foundrySightCollision(targetToken.parent);
  let cover = held;
  if ( collides && (held !== "total") ) {
    const origin = ((definition?.targeting?.type === "area") && (definition.area?.shape === "radial") && points[0])
      ? {...points[0], elevation: areaPointHeight(sourceToken, points[0]), level: sourceToken._source?.level ?? sourceToken.level} : null;
    const walls = coverBetween({source: origin ? null : (coverSource ?? sourceToken), origin, target: targetToken, collides});
    cover = COVER_ORDER.indexOf(walls) >= COVER_ORDER.indexOf(held) ? walls : held;
  }
  // Cover its attacker's rules ignore (`cover.ignored` Modifiers, by the Action's tags, and the Action Item's own): 1 Half
  // Cover (2024 Wand of the War Mage's spell attacks), 2 Three-Quarters Cover too (Sharpshooter; Sacred Flame's own).
  // Its tags with its attack's type and statistic (Sharpshooter: a ranged weapon attack).
  const tags = [...actionTags(definition), definition?.attack?.type, definition?.attack?.statistic].filter(Boolean);
  const ignored = Math.trunc(Number(sourceToken.actor?.getStatistic?.("cover.ignored", {item, tags})?.totalModifier) || 0);
  return (((ignored >= 1) && (cover === "half")) || ((ignored >= 2) && (cover === "threeQuarters"))) ? "none" : cover;
}
import {createFoundryWeaponMastery} from "../adapters/foundry-v14-weapon-mastery.mjs";
import {lacksAmmunition, offerAmmunitionRecovery, spendAmmunition} from "../adapters/foundry-v14-ammunition.mjs";
import {consumeScrollOf, heldLevels, heldSpellEntry} from "../helpers/spell-scrolls.mjs";
import {applyItemOutcomes, destroyOriginItem, nameIn, postLines} from "../adapters/foundry-v14-item-outcomes.mjs";
import {handItem} from "../applications/hand-over.mjs";
import {afterChaseAction} from "../applications/chases.mjs";
import {GLIDE_QUERY, GLIDE_WAIT, placeFoundryGlide, placeReactionAim} from "../applications/area-placement.mjs";
import {TIME_WORK_QUERY, grantRests, partyMembers} from "../applications/party-rest.mjs";
import {createHandOver, HAND_OVER_CONSENT_QUERY, HAND_OVER_QUERY, handOverPorts} from "../applications/give-take.mjs";
import {createGmDamage, GM_DAMAGE_QUERY} from "../applications/gm-damage.mjs";
import {endOwedLevels} from "../helpers/owed-levels.mjs";
import {creatureFacts} from "../helpers/creature-facts.mjs";
import {createFoundryContagions} from "../adapters/foundry-v14-contagions.mjs";
import {
  buildFoundryMovementCompletion,
  buildFoundryMovementProgressObservation,
  FOUNDRY_MOVEMENT_CODES,
  resolveFoundryMovementDocuments
} from "../adapters/foundry-v14-movement-adapter.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  clonePlainData,
  sanitizeActionIntentPayload
} from "../helpers/multiplayer-authority.mjs";
import {ENDS_CAST_PREFIX, ENDS_CONCENTRATION_CHOICE, actionDefinitionActivationCost, actionDefinitionFromAction, actionDefinitionToResolverInput, canKnockOut, castLevelOf, controllerPaid,
  startsConcentration} from "../helpers/action-definitions.mjs";
import {isUnnamed, parseEntityRef, publicName, tokenRef} from "../helpers/entity-refs.mjs";
import {passiveScore, recordedAttackParts, signed, statisticParts} from "../helpers/breakdowns.mjs";
import {DAMAGE_TYPES} from "../helpers/damage-type-label.mjs";
import {INCAPACITATING} from "../adapters/foundry-v14-occupancy.mjs";
import {mutationTargetIdentity} from "../helpers/mutation-target.mjs";
import {completedTargetRefs, resolveTargetLookupValue, sameTargetRefs, targetLookupRefs} from "../helpers/target-actor-refs.mjs";
import {feetApart, fieldDistance} from "../helpers/grid-footprints.mjs";
import {piercesIllusion} from "../helpers/senses.mjs";
import {AUTOMATION_EVENT_TYPES, reactionPolicyOf} from "../helpers/automation-events.mjs";
import {attackEventTags, damagedTargetsOf, dealtDamageResults, planTaken} from "./action-pipeline-resolver.mjs";
import {attackCounts} from "./action-resolver.mjs";
import {damageFacts, healingFacts, regainedOf} from "../helpers/damage-facts.mjs";
import {seenBy, shownContributionName} from "../helpers/contribution-names.mjs";
import {ROLL_AUTHORITY, combineRollModes, countedRollTotal, d20Chance, droppedD20} from "../helpers/rolls.mjs";
import {evaluateValueExpression} from "../helpers/value-expressions.mjs";
import {surfacesOn} from "../helpers/surfaces.mjs";
import {attunementLets, castFor, concentrationCast, concentrationGroups, concentrationLimit, conditionsFrom, creatureRefs, endedByNew, effectAddedDice, effectEndings, effectGiverActor, effectMarks, effectsFrom, endsOn, freedItems, itemCounts, itemEndings, magicEndedBy, markedBy, revealedTo, shownName, sourceSuppressed, sustainsEffect} from "../helpers/effect-sources.mjs";
import {controllersOfToken, ownCharacterFirst, relatedContext, summonerFromToken, summonerUuid, tokensOf} from "../helpers/related-creatures.mjs";
import {previewTargetOutcome} from "./outcome-preview.mjs";
import {AREA_SOURCE_ENDINGS, CREATURE_SIZE_ORDER, customEffectId, rollsWithoutTarget} from "../helpers/action-definitions.mjs";
import {hitDieContext, isFollowUp} from "../helpers/spellcasting.mjs";

export {conditionsFrom, revealedTo};
import {commonAction, commonActionId, commonActionRules, effectGroupKey} from "../helpers/common-actions.mjs";
import {
  actionCombatStatistics,
  attackAbility,
  attackForcedOutcome,
  attackRollModeSources,
  attackTags,
  checkRollModeDomains,
  damageMultiplier,
  dropVerdict,
  ignoredDefenses,
  keptRollModes,
  resolveActorCheckStatistic,
  resolveActorSaveStatistic,
  resolveActorDefense,
  checkPick,
  checkProficiency,
  PLAIN_D20,
  slotRecallFor
} from "../helpers/combat-statistics.mjs";
import {createFoundryMounts} from "../adapters/foundry-v14-mounts.mjs";
import {createTakeBack} from "../adapters/foundry-v14-take-back.mjs";
import {answerPendingRequestLocally, answerRollLocally, createMultiplayerActionCoordinator} from "./multiplayer-action-coordinator.mjs";
import {createPhysicalDiceProvider} from "./roll-provider-resolver.mjs";
import {poolChanges, resolveActorResourcePayment} from "./resource-resolver.mjs";
import {castsWithSlot, configurationDeclined, drawnChoiceValue, resolveActionConfiguration, spendsSpellSlot, spentSlotLevel} from "../helpers/action-configuration.mjs";
import {killsAtZeroFor, zeroHpFor, zeroHpAgainst, beginPhase} from "../adapters/foundry-v14-zero-hp.mjs";
export {zeroHpFor};
import {evaluatePredicate} from "../helpers/predicates.mjs";
import {createMultiplayerMovementAuthority} from "./multiplayer-movement-authority.mjs";
import {createFoundryV14ReactionPauseAdapter} from "../adapters/foundry-v14-reaction-pause-adapter.mjs";
import {foundryMovementIntentToStagedOptions} from "../adapters/foundry-v14-staged-movement-adapter.mjs";
import {collectionContents} from "../helpers/collections.mjs";
import {normalizeArray, stringOrNull, uniqueStrings} from "../helpers/values.mjs";

/** Tells the GM which step of the game's upkeep failed, as a promise's catch. */
const stepFailed = step => error => gmNotice("WILDPATH.NOTICE.StepFailed",
  {step: globalThis.game?.i18n?.localize?.(`WILDPATH.NOTICE.Step.${step}`) ?? step}, error);

export function registerFoundryV14MultiplayerResolution({
  game=globalThis.game,
  systemId="wildpath",
  logger=globalThis.console
}={}) {
  if ( !game ) return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.TRANSPORT_UNAVAILABLE,
    reason: "Foundry game is not available."
  };
  if ( game.wildpath?.multiplayer?.coordinator && game.wildpath?.movement ) return {
    ok: true,
    code: MULTIPLAYER_AUTHORITY_CODES.OK,
    runtime: game.wildpath.multiplayer,
    reused: true
  };

  const persistencePort = createFoundryV14DocumentPersistenceAdapter();
  const resolveAction = options => foundryActionIntentToStagedOptions({...options, game, persistencePort});
  const localUserId = game.user?.id ?? game.userId ?? null;
  // Disclosure-routed transport: BROADCAST_SAFE envelopes use the system socket, private envelopes
  // use User#query, self-addressed envelopes are delivered locally. Unclassified data fails closed.
  const broadcast = createFoundryV14ResolutionSocketAdapter({game, systemId, logger});
  const targeted = createFoundryV14UserQueryTransport({game, systemId, logger});
  const transport = createDisclosureRoutedTransport({
    userId: localUserId,
    broadcast,
    targeted,
    users: () => foundryUserDirectory(game),
    logger
  });
  if ( typeof game.user?.hasPermission === "function" && game.user.hasPermission("QUERY_USER") === false ) {
    (logger ?? console).warn("Wild Path | This user lacks the QUERY_USER permission; private multiplayer replies "
      + "(prompt answers, roll results) cannot be sent from this client and will fail closed.");
  }
  // An Action's rolls and a sheet roll (requestRoll, below) share these: one dice policy, one roll prompt.
  const promptPorts = [createFoundryV14PromptAdapter({placeAim: placeReactionAim})];
  const rollProviders = [createFoundryDigitalRollProvider(), createPhysicalDiceProvider()];
  const rollContext = dicePolicyRollContext(game);
  // How an Action's `ends` ends what is no effect, through the adapters below.
  const endings = {fromUuid: uuid => globalThis.fromUuid?.(uuid) ?? null, endArea: region => areas.end(region),
    endOwnAreas: (actor, tags) => areas.endOwn(actor, tags), endSummon: (scene, tokenIds) => summons.dismissCast(scene, tokenIds),
    dismissSummon: (scene, tokenIds) => summons.dismiss(scene, tokenIds),
    turnSummons: (scene, tokenIds) => summons.turnHostile(scene, tokenIds),
    repeatSaves: (actor, token, effectIds) => automation.repeatSaves(actor, token, effectIds)
      .catch(error => logger.warn("Wild Path | A repeated save failed", error))};
  // Read as an Action completes: the adapters below are built after the coordinator.
  const completionPorts = () => ({game, logger, automation, endings, dying,
    // The surfaces it changes stay changed once it is taken back, and what they did is part of it.
    areas: {...areas, reach: event => takeBack.follow(() => areas.reach(event), "area")},
    falling, pushes, summons, enchantments, mounts, masteries, gmPrompts, fights,
    // Kept for endEffectsBeyondGiver, which waits until everyone has landed.
    teleports: {afterResolution: event => (teleporting = teleports.afterResolution(event)), toMarks: event => (teleporting = teleports.toMarks(event))}});
  // The newest Action, kept on the active GM's client so it can be taken back from its card.
  const takeBack = createTakeBack({isActiveGM: () => Boolean(localUserId) && (game.users?.activeGM?.id === localUserId), records: () => coordinator.records.values(),
    combats: () => game.combats ?? []});
  globalThis.Hooks?.on?.("renderChatMessageHTML", (message, html) => takeBack.onRender(message, html));
  const coordinator = createMultiplayerActionCoordinator({
    takeBack,
    userId: game.user?.id ?? game.userId ?? null,
    users: () => foundryUserDirectory(game),
    activeGMUserId: () => game.users?.activeGM?.id ?? null,
    transport,
    onClientReady: userId => setPassBackAvailable(userId, true),
    // Told to GMs only, so a hidden creature may be named.
    onWaiting: (userIds, reactors=[]) => {
      const users = userIds.map(id => game.users?.get?.(id)?.name ?? id).join(", ");
      const names = reactors.map(({actorId, tokenId}) => [...(game.scenes ?? [])].map(scene => scene.tokens?.get?.(tokenId)).find(Boolean)?.name
        ?? game.actors?.get?.(actorId)?.name).filter(Boolean);
      if ( names.length ) gmNotice("WILDPATH.NOTICE.WaitingOnReaction", {users, names: [...new Set(names)].join(", ")});
      else gmNotice("WILDPATH.NOTICE.WaitingOn", {users});
    },
    onOwnWaiting: () => globalThis.ui?.notifications?.info?.(game.i18n.localize("WILDPATH.NOTICE.OwnWaiting")),
    promptPorts,
    rollProviders,
    rollContext,
    actionIntentResolver: ({intent, envelope}) => intent.resolutionKind === "movement"
      ? foundryMovementIntentToStagedOptions({intent, resolutionId: envelope.resolutionId,
        senderUserId: envelope.senderUserId, game, persistencePort})
      : foundryActionIntentToStagedOptions({
      intent,
      senderUserId: envelope.senderUserId,
      game,
      persistencePort
    }),
    allowLocalWithoutGM: true,
    canCommitLocally: ({intent, userId}) => foundryCanCommitLocallyForIntent({
      intent,
      userId,
      game
    }),
    notify: event => notifyMultiplayerFailure(event, {logger}),
    publishResult: createFoundryV14ChatCardAdapter({game}),
    // A reaction's own push (Gathered Swarm's aimed move): only its state, so its landing is its own (`input.pushTo`).
    afterChildCompleted: event => afterReactionCompleted(event, completionPorts()),
    // Once its parent resumed (the attack it answers judged again): its creature's `action.cast` (Shield) and
    // `action.completed` Triggers (Beguiling Magic) and the Actions it uses (Glorious Defense's attack after a miss), not
    // awaited: they may wait on a prompt.
    afterChildResumed: ({resolutionId, state, parent, actor, initiatorUserId}) => {
      reportReactionCompleted({resolutionId, state, parent, actor, initiatorUserId}, {automation, fromUuid: globalThis.fromUuid ?? (() => null)})
        .catch(error => logger.warn("Wild Path | A reaction's follow-up failed", error));
    },
    afterCompleted: event => afterActionCompleted(event, completionPorts()),
    afterCancelled: event => afterActionCancelled(event, {game, automation, fromUuid: globalThis.fromUuid ?? (() => null),
      onError: stepFailed("ActionCompleted")}),
    logger
  });
  const registration = coordinator.register();
  // Lasting areas: Regions created by completed area Actions, whose triggers resolve as authority Actions.
  const areas = createFoundryPersistentAreas({game, coordinator, logger, fromUuid: globalThis.fromUuid ?? null, resolveAction,
    // Built below; only called once a carried area's spell ends (dispelled, or its budget spent).
    dismissSummon: (scene, tokenIds) => summons.dismissCast(scene, tokenIds)});
  // A Player who disconnects mid-resolution cannot answer; the client running it routes their requests again (GM fallback).
  // Once they are back and their client listens (its CLIENT_READY, `onClientReady`), the GM's prompt for such a request
  // can pass it back to them.
  const leads = () => game.users?.activeGM?.id === game.user?.id;
  let gmId = game.users?.activeGM?.id;
  globalThis.Hooks?.on?.("userConnected", (user, connected) => {
    const before = gmId;
    gmId = game.users?.activeGM?.id;
    const tookOver = (before !== gmId) && leads();
    // A GM who is the active one from now on: what this client still runs could no longer commit.
    if ( connected ) return void coordinator.yieldAuthority();
    setPassBackAvailable(user.id, false);
    // The GM who ran the Actions and moves left and another one leads: only their page knew them. With no other GM, they may come back to it.
    if ( gmId && (gmId !== before) && (user.id === before) ) {
      coordinator.authorityGone();
      movement.authorityGone(user.id);
    }
    void coordinator.releaseRequestsOf(user.id);
    // Only as it takes over: a turn's work of the GM who stays the active one still runs.
    if ( !tookOver ) return;
    tellCutTurns();
    seatRiders();
  });
  // A turn start or end that the last active GM's page was in the middle of went with it.
  const tellCutTurns = () => {
    if ( !leads() ) return;
    for ( const combat of game.combats?.contents ?? [] ) void combat.tellCutTurns?.()?.catch(error => logger?.warn?.("Wild Path | A cut-off turn could not be told", error));
  };
  // This client listens now: the active GM is told (it sends what it waits on from this user again), or tells everyone.
  void coordinator.announceReady();
  globalThis.Hooks?.on?.("deleteActiveEffect", effect => areas.onEffectDeleted(effect));
  // Auras: statistics read for rolls and defenses ask which auras surround a creature.
  game.wildpath = {...(game.wildpath ?? {}), auras: createFoundryAuras()};
  // V14 tracks an unlinked Token's effects for expiry only once its delta materializes, so after a reload a buff on
  // such a creature would never expire. The active GM registers them for the viewed Scene and every combat's Scene.
  const liveScenes = () => new Set([game.scenes?.viewed, ...(game.combats?.contents ?? []).map(combat => combat.scene)].filter(Boolean));
  const trackTokenEffects = () => {
    if ( game.users?.activeGM?.id !== game.user?.id ) return;
    const registry = globalThis.foundry?.documents?.ActiveEffect?.registry;
    for ( const scene of liveScenes() ) for ( const token of scene.tokens ) if ( !token.actorLink && token.actor ) registry?.addFromParent(token.actor);
  };
  // A creature's own carried areas (CarriedArea rules: a gibbering mouther's Aberrant Ground): the active GM keeps each of
  // its Tokens' Regions to what its Items and effects carry (areas.ownAreas, which only the active GM runs), as a Token is
  // placed or hidden, as an Item or effect of its creature changes, and for the viewed Scene and each combat's Scene.
  const ownAreasOf = tokens => {
    for ( const token of tokens ) void areas.ownAreas(token).catch(stepFailed("OwnAreas"));
  };
  const ownAreasOnScenes = () => {
    for ( const scene of liveScenes() ) ownAreasOf(scene.tokens);
  };
  for ( const run of [trackTokenEffects, ownAreasOnScenes] ) {
    globalThis.Hooks?.on?.("canvasReady", run);
    globalThis.Hooks?.on?.("combatStart", run);
    run();
  }
  globalThis.Hooks?.on?.("createToken", token => ownAreasOf([token]));
  globalThis.Hooks?.on?.("updateToken", (token, changed) => { if ( changed && ("hidden" in changed) ) ownAreasOf([token]); });
  for ( const hook of ["createItem", "updateItem", "deleteItem"] ) {
    globalThis.Hooks?.on?.(hook, item => ownAreasOf(creatureTokens(item.parent)));
  }
  for ( const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"] ) {
    globalThis.Hooks?.on?.(hook, effect => ownAreasOf(creatureTokens((effect.parent?.documentName === "Item") ? effect.parent.parent : effect.parent)));
  }
  for ( const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect", "createItem", "updateItem", "deleteItem"] ) {
    globalThis.Hooks?.on?.(hook, document => refreshSummonsOf(document, {game}));
  }
  followPlaceRules(game);
  // An effect whose duration runs out is deleted by V14 itself (CONFIG.ActiveEffect.expiryAction "delete", wildpath.mjs).
  globalThis.Hooks?.on?.("deleteRegion", region => areas.onRegionDeleted(region));
  // A Token taken to another Scene (a portal, cut and paste) is made there and deleted here, `replacements` naming the new
  // one: its creature has not gone.
  const changedScene = (token, options) => Boolean(options?.replacements?.[token.id]);
  // A wall section's Token gone (at 0 Hit Points or by hand) opens that section: its walls go.
  globalThis.Hooks?.on?.("deleteToken", token => void areas.onTokenDeleted(token).catch(stepFailed("OpenSection")));
  // A hold with a body (`metadata.holder`: a Net): its object Token lies on the held creature while the hold lasts, and
  // destroying it ends the hold (active GM only).
  const holders = createFoundryHolders({game});
  // On update too: a status condition's first instance gets its flags (and `holder`) in an update after it is created.
  globalThis.Hooks?.on?.("createActiveEffect", effect => void holders.onEffectChanged(effect).catch(stepFailed("Holder")));
  globalThis.Hooks?.on?.("updateActiveEffect", effect => void holders.onEffectChanged(effect).catch(stepFailed("Holder")));
  globalThis.Hooks?.on?.("deleteActiveEffect", effect => void holders.onEffectDeleted(effect).catch(stepFailed("Holder")));
  globalThis.Hooks?.on?.("deleteToken", (token, options) => {
    if ( !changedScene(token, options) ) void holders.onTokenDeleted(token).catch(stepFailed("Holder"));
  });
  // The GM dragging a lasting area's Region moves the area itself (its fields follow its cells).
  globalThis.Hooks?.on?.("updateRegion", (region, changed, operation) => void areas.onRegionUpdated(region, changed, operation).catch(stepFailed("AreaMove")));
  // What world time moving on starts here, for a Party Rest that waits for it to be done.
  const timeWork = new Set();
  const onTimePassed = (step, run) => globalThis.Hooks?.on?.("updateWorldTime", (worldTime, dt) => {
    const work = run(worldTime, dt).catch(stepFailed(step)).finally(() => timeWork.delete(work));
    timeWork.add(work);
  });
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[TIME_WORK_QUERY] = async () => {
    while ( timeWork.size ) await Promise.all(timeWork);
    return {ok: true};
  };
  // Items given for a while end as time passes or their maker rests, whoever has them by then.
  const temporaryItems = createFoundryTemporaryItems({game});
  onTimePassed("TemporaryItems", worldTime => temporaryItems.onWorldTime(worldTime));
  // Items' and effects' automatic triggers: turns and rests reach them from Combat and Actor#rest.
  const automation = createFoundryAutomationDispatcher({game, coordinator, logger, fromUuid: globalThis.fromUuid ?? null,
    // Built below; only called as a turn ends.
    dropToZero: actor => dying.dropToZero(actor), resolveAction,
    restEnded: (actor, restType) => temporaryItems.onRest(actor, restType)});
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[AUTOMATION_QUERY] = automation.handleQuery;
  // The GM's Release of a stored cast (Contingency), pressed on another GM's client.
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[RELEASE_QUERY] = automation.handleRelease;
  // An effect that ends runs its own `effect.ended` Triggers (Haste's lethargy); a rollback or replacement is no ending.
  globalThis.Hooks?.on?.("deleteActiveEffect", (effect, options, userId) => void takeBack.follow(() => automation.onEffectDeleted(effect, options, userId))
    .catch(stepFailed("EffectEnded")));
  // A status its creature newly gains runs that creature's `effect.applied` Triggers (a Flumph's Prone Deficiency).
  globalThis.Hooks?.on?.("createActiveEffect", (effect, options) => void takeBack.follow(() => automation.onEffectCreated(effect, options)).catch(stepFailed("EffectApplied")));
  // An Item deleted ends its effects (an enchantment's run on its creator), with the Item deletion's options: V14 raises
  // no deleteActiveEffect for the effects of an Item it deletes, so none runs twice. A hand-over is no ending. Nor does
  // it raise a deleteItem for the Items of a creature it deletes whole: a world Actor, or an unlinked Token's own (a
  // summon dismissed); a linked Token's Actor stays.
  const itemsGone = (items, options) => {
    for ( const item of items ?? [] ) for ( const effect of item.effects ?? [] ) void automation.onEffectDeleted(effect, options)
      .catch(stepFailed("EffectEnded"));
  };
  globalThis.Hooks?.on?.("deleteItem", (item, options) => itemsGone([item], options));
  globalThis.Hooks?.on?.("deleteActor", (actor, options) => itemsGone(actor.items, options));
  globalThis.Hooks?.on?.("deleteToken", (token, options) => { if ( !token.actorLink && !changedScene(token, options) ) itemsGone(token.actor?.items, options); });
  // World time the GM moves on runs the `time.elapsed` Triggers it covered (Ring of Regeneration), on the active GM.
  onTimePassed("Interval", (worldTime, dt) => automation.onWorldTime(dt, worldTime));
  // A new hour: what each client worked out by the time of day (an AC at night) is worked out again, on every client.
  globalThis.Hooks?.on?.("updateWorldTime", (worldTime, dt) => refreshTimeOfDay({dt, game}));
  // Dying and death (2024 death saves): after Actions, at turn start, and when Exhaustion reaches 6.
  const dying = createFoundryDying({game, coordinator, logger, resolveAction,
    // Built below; only called once a death settles.
    removeTokens: (scene, tokenIds) => summons.dismiss(scene, tokenIds),
    endWithSource: actor => areas.endWithSource(actor)});
  globalThis.Hooks?.on?.("createActiveEffect", (effect, options, userId) => void dying.onEffectChanged(effect, options, userId));
  // A creature in the air that gets Prone, or loses its Speed or its flight, falls (2024).
  // Where one glides to is asked of its player, else of this GM.
  const chooseGlide = async (token, feet) => {
    const [data, player] = [{sceneId: token.parent.id, tokenId: token.id, feet}, game.users?.get?.(playerOf(game, token.actor))];
    return player ? (await player.query(GLIDE_QUERY, data, {timeout: GLIDE_WAIT}).catch(() => null)) : placeFoundryGlide(data);
  };
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[GLIDE_QUERY] = (data, {user}={}) => (user?.isGM ? placeFoundryGlide(data) : null);
  const falling = createFoundryFalling({game, coordinator, logger, fromUuid: globalThis.fromUuid ?? (() => null), resolveAction, chooseGlide,
    raise: (type, options) => automation.dispatch(type, options), damageOf: state => damageFacts(dealtDamageResults(state)).damage});
  globalThis.Hooks?.on?.("createActiveEffect", effect => void takeBack.follow(() => falling.onEffectCreated(effect), "moved").catch(stepFailed("Fall")));
  globalThis.Hooks?.on?.("createActiveEffect", effect => void takeBack.follow(() => falling.onLifted(effect)).catch(stepFailed("Fall")));
  globalThis.Hooks?.on?.("deleteActiveEffect", (effect, options) => {
    if ( !effect.disabled ) void takeBack.follow(() => falling.onFlightEnded(effect, options), "moved").catch(stepFailed("Fall"));
  });
  globalThis.Hooks?.on?.("deleteToken", (token, options) => {
    if ( !changedScene(token, options) ) void takeBack.follow(() => falling.onDeckGone(token), "moved").catch(stepFailed("Fall"));
  });
  // A form's Fly Speed is on the Items it lent, which go as it ends (WildPathActor#deleteTransformationCopies).
  globalThis.Hooks?.on?.("deleteItem", (item, options) => {
    if ( options?.wildpath?.formEnded ) void takeBack.follow(() => falling.onFlightEnded(item), "moved").catch(stepFailed("Fall"));
  });
  globalThis.Hooks?.on?.("updateActiveEffect", (effect, changed, options) => {
    if ( changed?.disabled === true ) void takeBack.follow(() => falling.onFlightEnded(effect, options), "moved").catch(stepFailed("Fall"));
    if ( changed?.disabled === false ) void takeBack.follow(() => falling.onLifted(effect), "moved").catch(stepFailed("Fall"));
  });
  // The GM's decision card (`gmPrompt`): its buttons on a GM's client, a press from another GM's client run here. Its roll and
  // Open entries (an Action's `opens`) lay out and open the openings through the areas adapter.
  const gmPrompts = createFoundryGmPrompts({game, coordinator, logger, fromUuid: globalThis.fromUuid ?? (() => null), resolveAction,
    openings: {roll: (entry, card) => areas.rollOpenings(entry, card), open: (entry, card) => areas.openOpenings(entry, card)}});
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[GM_PROMPT_QUERY] = gmPrompts.handleQuery;
  globalThis.Hooks?.on?.("renderChatMessageHTML", (message, html) => gmPrompts.onRender(message, html));
  redrawEarlierCards({game});
  // What may change a sheet roll's Advantage or Disadvantage before its d20 (Q72), asked and paid on the active GM's client.
  const rollModeOffers = createRollModeOffers({game, logger, fromUuid: uuid => globalThis.fromUuidSync?.(uuid) ?? null,
    optionsFor: (token, roll) => withRollModeOffers(token, game, roll.save ? "save" : "check", {chooser: ROLL_AUTHORITY.TARGET_CONTROLLER,
      context: sheetRollContext(token.actor, token, roll, game), idle: !roll.asked && !token.combatant?.combat?.started}),
    // Asked on this client whoever it was addressed to: the offer's own part chose who is asked.
    prompt: async request => (await answerPendingRequestLocally({request: {...request, chooser: "local", authority: {kind: "local"}}, promptPorts})).response?.value ?? null,
    close: ({resolutionId, id}) => void closeFoundryPrompt({resolutionId, requestId: id}),
    paid: (actor, plan) => void automation.raisePoolChanges({actor, plans: [plan], key: `roll-mode:${foundry.utils.randomID()}`})
      .catch(error => logger.warn("Wild Path | A pool trigger failed", error)),
    notify: () => globalThis.ui?.notifications?.info?.(game.i18n.localize("WILDPATH.ROLLMODEOFFER.Waiting"))});
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[ROLL_MODE_QUERY] = rollModeOffers.handleQuery;
  // The GM's own damage and healing (the Token controls' tool), run on the active GM's client.
  const gmDamage = createGmDamage({game, coordinator, logger, fromUuid: globalThis.fromUuid ?? (() => null), resolveAction,
    abilities: Object.keys(globalThis.CONFIG?.WILDPATH?.ABILITIES ?? {})});
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[GM_DAMAGE_QUERY] = gmDamage.handleQuery;
  // Gear and coins given to another player's character, or taken from a dead or opened creature, on the active GM's client.
  const handOver = createHandOver({game, logger, fromUuid: globalThis.fromUuid ?? (() => null), ...handOverPorts});
  if ( globalThis.CONFIG?.queries ) Object.assign(globalThis.CONFIG.queries, {[HAND_OVER_QUERY]: handOver.handleQuery, [HAND_OVER_CONSENT_QUERY]: handOver.handleConsent});
  // Able to breathe by a new effect or Item, a suffocating creature does so at once (active GM).
  for ( const hook of ["createActiveEffect", "updateActiveEffect", "createItem", "updateItem"] ) {
    globalThis.Hooks?.on?.(hook, document => void automation.onBreathChanged(document).catch(stepFailed("EffectEnded")));
  }
  // Breathing again gives back the Exhaustion suffocating cost (active GM).
  globalThis.Hooks?.on?.("deleteActiveEffect", effect => void ((game.users?.activeGM?.id === game.user?.id) ? breatheAgain(effect) : null));
  // Levels an effect owes go when it ends (active GM).
  globalThis.Hooks?.on?.("deleteActiveEffect", (effect, options) => void takeBack.follow(() => endOwedLevels(effect, options, {game})).catch(stepFailed("EffectEnded")));
  // A possession whose deleting client could not give the body back its Hit Points (it doesn't own it) leaves them in
  // the operation; the active GM gives them (WildPathActiveEffect._preDeleteOperation).
  globalThis.Hooks?.on?.("deleteActiveEffect", (effect, options) => {
    const left = options?.wildpath?.formLeft?.[effect.id];
    if ( left && (game.users?.activeGM?.id === game.user?.id) ) void effect.parent?.giveFormBack?.(effect, left)?.catch?.(stepFailed("FormRelease"));
  });
  // A possession that stood its body aside (`inPlace`) another client ended: the active GM puts both back (its own
  // deletion did so before it was sent, WildPathActiveEffect._preDeleteOperation).
  globalThis.Hooks?.on?.("deleteActiveEffect", (effect, options, userId) => {
    if ( (userId !== game.user?.id) && (game.users?.activeGM?.id === game.user?.id) ) void effect.parent?.releasePlace?.(effect)?.catch?.(stepFailed("FormPlace"));
  });
  // A change of size (Enlarge/Reduce): its creature's Tokens grow or shrink while it lasts.
  const tokenSize = createFoundryTokenSize({game});
  for ( const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"] ) {
    globalThis.Hooks?.on?.(hook, effect => void tokenSize.onEffectChanged(effect).catch(stepFailed("Size")));
  }
  // Removed from the scene (a status's `removes`: Trapped): its creature's Tokens and Combatants are hidden while it lasts.
  const removed = createFoundryRemoved({game});
  for ( const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"] ) {
    globalThis.Hooks?.on?.(hook, effect => void removed.onEffectChanged(effect).catch(stepFailed("Removed")));
  }
  // Weapon Mastery that follows an attack (Topple, Graze), each as its own authority Action.
  const masteries = createFoundryWeaponMastery({game, coordinator, logger, fromUuid: globalThis.fromUuid ?? (() => null), resolveAction});
  // 2024: a stable creature regains 1 health after 1d4 hours; world time moving on (or a rest, Actor#rest) counts.
  onTimePassed("StableRecovery", worldTime => dying.onWorldTime(worldTime));
  // Afflictions (helpers/contagions.mjs): an infection's incubation, its symptoms and stages as time passes, its fight after a rest.
  const contagions = createFoundryContagions({game, logger, die: actor => dying.die(actor)});
  globalThis.Hooks?.on?.("createActiveEffect", effect => void contagions.onEffectCreated(effect).catch(stepFailed("Contagion")));
  globalThis.Hooks?.on?.("deleteActiveEffect", (effect, options) => void contagions.onEffectDeleted(effect, options).catch(stepFailed("Contagion")));
  globalThis.Hooks?.on?.("updateActiveEffect", (effect, changed) => void contagions.onEffectUpdated(effect, changed).catch(stepFailed("Contagion")));
  onTimePassed("Contagion", () => contagions.onWorldTime());
  // A condition's damage at turn start (Bleeding), resolved like any other damage (reactions, rescue, dying).
  const turnDamage = createFoundryTurnDamage({game, coordinator, logger, resolveAction});
  game.wildpath = {...(game.wildpath ?? {}), dying, turnDamage, endEffectsWhenChecked, endEffectsAtTurnEnd, contagions};
  // 2024: an Incapacitated creature's concentration ends; everything it sustains ends with it (active GM).
  globalThis.Hooks?.on?.("createActiveEffect", effect => void endConcentrationOnIncapacitation(effect, game, areas).catch(stepFailed("EndConcentration")));
  globalThis.Hooks?.on?.("updateActiveEffect", (effect, _changed, options, userId) => void dying.onEffectChanged(effect, options, userId));
  globalThis.Hooks?.on?.("deleteActiveEffect", effect => void dying.onDeadEnded(effect)
    .catch(error => logger.warn("Wild Path | Bringing a creature back failed", error)));
  // The status watcher (active GM): `statusEnds` and `sourceAway` endings, and the Temporary Hit Points an ending takes back.
  for ( const [hook, created] of [["createActiveEffect", true], ["deleteActiveEffect", false]] ) {
    globalThis.Hooks?.on?.(hook, (effect, options) => void endEffectsOnStatusChange(effect, options, {created, game}).catch(stepFailed("EffectEnded")));
  }
  // Wet, given or given again (it starts anew), ends magical sleep and invisibility while surfaces are on (active GM).
  globalThis.Hooks?.on?.("createActiveEffect", (effect, options) => void takeBack.follow(() => endMagicBy(effect, options, {game})).catch(stepFailed("EffectEnded")));
  globalThis.Hooks?.on?.("updateActiveEffect", (effect, changed, options) => {
    if ( changed?.start ) void takeBack.follow(() => endMagicBy(effect, options, {game})).catch(stepFailed("EffectEnded"));
  });
  // Gear put away, unattuned or gone ends the effects that last only with it (`itemGone`), on the active GM.
  globalThis.Hooks?.on?.("updateItem", (item, changed, options) => {
    void takeBack.follow(() => automation.onGearChanged(item, changed, options)).catch(stepFailed("GearOn"));
    if ( ["active", "attunement"].some(key => key in (changed?.system ?? {})) ) void Promise.all([endEffectsWithItem(item, {game}), summons.onItemEnded(item), areas.endWithItem(item)]).catch(stepFailed("EffectEnded"));
  });
  globalThis.Hooks?.on?.("deleteItem", item => void Promise.all([endEffectsWithItem(item, {gone: true, game}), summons.onItemEnded(item, {gone: true}),
    areas.endWithItem(item, {gone: true})])
    .catch(stepFailed("EffectEnded")));
  // A finished move ends its creature's `moves` effects (Booming Blade), on the active GM.
  globalThis.Hooks?.on?.("wildpath.automationEvent", event => void endEffectsWhenMoved(event, {game}).then(() => endEffectsByPlace(event, {game}))
    .catch(stepFailed("EffectEnded")));
  // Shared control of companions and summons: ownership follows their controllers (only a GM may change it).
  const companions = createFoundryCompanions({game, fromUuid: globalThis.fromUuid ?? (() => null)});
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[COMPANION_QUERY] = companions.handleQuery;
  // An effect giving control (`metadata.control`: Sway Rats' Swayed) makes its creature its giver's companion while it lasts.
  globalThis.Hooks?.on?.("createActiveEffect", effect => void companions.onEffectCreated(effect).catch(stepFailed("Control")));
  globalThis.Hooks?.on?.("deleteActiveEffect", effect => void companions.onEffectDeleted(effect).catch(stepFailed("Control")));
  // Gear that controls a creature (`ControlCreature`), as its wearer's gear or effects change or a creature is given another link.
  for ( const hook of ["createItem", "updateItem", "deleteItem", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"] ) {
    globalThis.Hooks?.on?.(hook, ({parent}) => void companions.onGearChanged(parent?.controlLinks ? parent : parent?.parent).catch(stepFailed("Control")));
  }
  globalThis.Hooks?.on?.("updateActor", (_actor, changed) => void companions.onLinkChanged(changed).catch(stepFailed("Control")));
  // Gear put on or taken off while no GM was there.
  for ( const actor of collectionContents(game?.actors) ) void companions.onGearChanged(actor).catch(stepFailed("Control"));
  // Summoned creatures: placed by the GM, controlled by their caster, gone with its concentration or their time.
  const summons = createFoundrySummons({game, companions, logger, fromUuid: globalThis.fromUuid ?? (() => null)});
  let dismissed;
  onTimePassed("DismissSummons", (worldTime, dt) => (dismissed = summons.onWorldTime(dt, worldTime)));
  // World time the GM moves on ends the lasting areas whose time is up, and ages those whose clocks count minutes or more.
  // After the summons: V14 writes each Token an ended area held, and the server refuses that for one deleted meanwhile.
  onTimePassed("AreaClock", async (worldTime, dt) => {
    await dismissed.catch(() => {});
    await areas.onWorldTime(dt, worldTime);
  });
  globalThis.Hooks?.on?.("deleteActiveEffect", effect => void summons.onEffectDeleted(effect));
  // A compendium summon's world import goes with its last Token, and comes back with a Token brought back (undo).
  globalThis.Hooks?.on?.("deleteToken", (token, options) => {
    if ( changedScene(token, options) ) void summons.onTokenMoved(token, options.replacements[token.id])
      .catch(error => logger?.warn?.("Wild Path | A summon's marker could not follow it to its new Scene", error));
    else void summons.onTokenDeleted(token).catch(stepFailed("EndConcentration"));
  });
  // A creature whose Token is deleted lets go of what it holds and sustains; one taken to another Scene keeps the areas
  // around it (active GM).
  globalThis.Hooks?.on?.("deleteToken", (token, options) => {
    if ( changedScene(token, options) ) void areas.onTokenMoved(token, options.replacements).catch(stepFailed("AreaMove"));
    else void endWithDeletedToken(token, {areas, summons, game}).catch(stepFailed("EffectEnded"));
  });
  globalThis.Hooks?.on?.("createToken", token => void summons.onTokenCreated(token).catch(stepFailed("RestoreSummonImport")));
  // Its caster's death takes the summons that go with it (a Homunculus Servant).
  globalThis.Hooks?.on?.("createActiveEffect", effect => void summons.onCasterDead(effect).catch(stepFailed("DismissSummons")));
  // Pushes and pulls: the GM moves each creature an Action forces, as forced movement.
  const pushes = createFoundryForcedMovement({game, logger, fromUuid: globalThis.fromUuid ?? (() => null), coordinator, resolveAction,
    fall: falling.fall});
  // How a fight begins: who is Surprised, asked of the active GM before the first Initiative roll.
  const fights = createFoundryFights({game, logger, riderOf: mount => mounts.riderControlling(mount), fromUuid: globalThis.fromUuid ?? (() => null), ask: {surprised: askSurprised, fight: askFight},
    createCombat: data => globalThis.CONFIG.Combat.documentClass.create(data)});
  if ( globalThis.CONFIG?.queries ) globalThis.CONFIG.queries[SURPRISE_QUERY] = fights.handleSurprise;
  const forcedTurns = createFoundryForcedTurns({game, coordinator, logger, repeatSaves: (actor, token, ids) => automation.repeatSaves(actor, token, ids),
    use: (token, action) => runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
      resolutionId: `forced:${token.id}:${foundry.utils.randomID()}`, definition: action.system.definition, label: action.name, actorRef: token.actor.uuid,
      uuid: action.uuid, source: tokenSource(token), target: {actorRef: token.actor.uuid, ...tokenSource(token)}})});
  globalThis.Hooks?.on?.("createActiveEffect", (effect, options) => void forcedTurns.onEffectCreated(effect, options).catch(stepFailed("EffectApplied")));
  const teleports = createFoundryTeleports({game, logger});
  globalThis.Hooks?.on?.("updateToken", (token, changed) => teleports.onTokenUpdated(token, changed));
  // Mounts: a rider goes with its mount, falls off it, and their places in the turn order stay together (active GM).
  const mounts = createFoundryMounts({game, coordinator, logger, fromUuid: globalThis.fromUuid ?? (() => null), resolveAction, falling,
    settled: () => carry.settled(), onDismounted: endEffectsOffMount});
  globalThis.Hooks?.on?.("updateToken", (token, changed, options) => void mounts.onTokenUpdated(token, changed, options).catch(stepFailed("Mount")));
  globalThis.Hooks?.on?.("createToken", (token, options) => void mounts.onTokenCreated(token, options).catch(stepFailed("Mount")));
  globalThis.Hooks?.on?.("deleteToken", (token, options) => void mounts.onTokenDeleted(token, options).catch(stepFailed("Mount")));
  globalThis.Hooks?.on?.("updateScene", (scene, changed) => {
    if ( changed?.active !== true ) return;
    fights.onSceneActivated();
    void mounts.onSceneActivated(scene).catch(stepFailed("Mount"));
  });
  globalThis.Hooks?.on?.("createScene", scene => void mounts.onSceneCreated(scene).catch(stepFailed("Mount")));
  globalThis.Hooks?.on?.("deleteScene", scene => void mounts.onSceneDeleted(scene).catch(stepFailed("Mount")));
  globalThis.Hooks?.on?.("createActiveEffect", effect => void takeBack.follow(() => mounts.onEffectCreated(effect), "moved").catch(stepFailed("Mount")));
  globalThis.Hooks?.on?.("deleteActiveEffect", effect => void mounts.onEffectDeleted(effect).catch(stepFailed("Mount")));
  globalThis.Hooks?.on?.("createCombatant", combatant => void mounts.onInitiative(combatant).catch(stepFailed("Mount")));
  globalThis.Hooks?.on?.("updateCombatant", (combatant, changed) => {
    if ( "initiative" in (changed ?? {}) ) void mounts.onInitiative(combatant).catch(stepFailed("Mount"));
  });
  // A mount moved while no GM was there to take its rider along.
  const seatRiders = () => void mounts.catchUp(liveScenes()).catch(stepFailed("Mount"));
  globalThis.Hooks?.on?.("canvasReady", seatRiders);
  globalThis.Hooks?.on?.("combatStart", seatRiders);
  // The last Action's teleport, until everyone it moves has landed (endEffectsBeyondGiver).
  let teleporting = null;
  // A creature carried along (Step of the Wind): after its carrier's move, the active GM walks it the same route.
  const carry = createFoundryCarry({game});
  globalThis.Hooks?.on?.("wildpath.automationEvent", event => {
    void carry.onMovementEvent(event).catch(stepFailed("Carry"));
    // Once those carried stand beside it again: effects ending when their creature and giver are too far apart (`sourceFar`).
    void endEffectsBeyondGiver(event, {game, settled: async () => { await carry.settled(); await teleporting; }})
    .then(() => summons.onMoved(event))
    // ... and lasting areas too far from their caster (`endsBeyond`).
    .then(() => {
      if ( ![AUTOMATION_EVENT_TYPES.MOVEMENT_COMPLETED, AUTOMATION_EVENT_TYPES.MOVEMENT_INTERRUPTED].includes(event?.type) ) return null;
      const ref = parseEntityRef(event.data?.tokenRef);
      return ref.ok ? areas.endBeyond(game.scenes?.get?.(String(ref.scope))) : null;
    })
    .catch(stepFailed("EffectEnded"));
  });
  // A hidden trap its walker's Passive Perception meets: the active GM tells the GMs.
  globalThis.Hooks?.on?.("wildpath.automationEvent", event => {
    if ( ![AUTOMATION_EVENT_TYPES.MOVEMENT_COMPLETED, AUTOMATION_EVENT_TYPES.MOVEMENT_INTERRUPTED].includes(event?.type)
      || (game.users?.activeGM?.id !== game.user?.id) ) return;
    const ref = parseEntityRef(event.data?.tokenRef);
    if ( ref.ok ) void noticeAreas(game.scenes?.get?.(String(ref.scope))?.tokens?.get?.(String(ref.id))).catch(stepFailed("Notice"));
  });
  // A ram (`occupancy.ram`: a Flaming Sphere rolled into a creature): what its creature carries answers `area.rammed`.
  globalThis.Hooks?.on?.("wildpath.automationEvent", (event, context) => void areas.rammed(event, context).catch(stepFailed("Ram")));
  // Item enchantments (infusions): the active GM puts an Action's effect on the Item it picked.
  const enchantments = createFoundryEnchantments({game, logger});
  // Whoever rolls, every client sees the Combatant update; the active GM dispatches it.
  globalThis.Hooks?.on?.("updateCombatant", (combatant, changed, options) => {
    if ( !Number.isFinite(changed?.initiative) ) return;
    // Its initiative rolled, Surprised has done its part (2024: Disadvantage on that roll); the active GM ends it.
    // (2014: it lasts through its first turn instead: documents/combat.mjs.)
    const surprised = combatant.actor?.statuses?.has?.("surprised") && (game.users?.activeGM?.id === game.user?.id)
      && (game.settings?.get?.("wildpath", "rulesVersion") !== "2014");
    if ( surprised ) void combatant.actor.toggleCondition?.("surprised", {levels: -1}).catch?.(stepFailed("Initiative"));
    // Only an initiative set where there was none (Combatant#_preUpdate): a GM's later edit or a Portent refills nothing.
    if ( !options?.wildpath?.initiativeRolled?.[combatant.id] ) return;
    void automation.dispatch("initiative.rolled", {actor: combatant.actor, token: combatant.token,
      data: {initiative: changed.initiative, natural: options.wildpath.initiativeNaturals?.[combatant.id] ?? null}}).catch(stepFailed("Initiative"));
  });
  const refill = combatants => refillAfterEncounter(combatants, {game}).catch(stepFailed("RefillTurn"));
  const settle = (combat, removed=null) => settleRoundEffects(combat, {removed, game}).catch(stepFailed("EffectEnded"));
  globalThis.Hooks?.on?.("deleteCombat", combat => {
    // What still fades leaves once its creature is written: the server refuses to write one deleted meanwhile.
    void Promise.all([refill([...(combat.combatants ?? [])]), settle(combat)]).then(() => summons.onCombatEnded(combat)).catch(stepFailed("DismissSummons"));
    void areas.onCombatEnded(combat).catch(stepFailed("AreaClock"));
    void offerAmmunitionRecovery(combat, {game}).catch(stepFailed("Ammunition"));
  });
  globalThis.Hooks?.on?.("deleteCombatant", combatant => {
    void refill([combatant]);
    void settle(combatant.parent, combatant);
  });
  const movement = createMultiplayerMovementAuthority({
    userId: game.user?.id ?? game.userId ?? null,
    users: () => foundryUserDirectory(game),
    activeGMUserId: () => game.users?.activeGM?.id ?? null,
    transport,
    game,
    persistencePort,
    allowLocalWithoutGM: true,
    canCommitLocally: ({intent, completion, userId}) => foundryCanCommitLocallyForMovement({
      intent,
      completion,
      userId,
      game
    }),
    notify: event => notifyMultiplayerMovementFailure(event, {logger}),
    logger,
    actionCoordinator: coordinator,
    onOwnWaiting: () => globalThis.ui?.notifications?.info?.(game.i18n.localize("WILDPATH.NOTICE.OwnMoveWaiting")),
    areas,
    tookAlong: carry.tookAlong,
    reactionPauseAdapter: createFoundryV14ReactionPauseAdapter(),
    beforeStepReaction: step => foundryBeforeStepReaction({...step, prepareSave: preparedSaveInput}),
    reactionServices: context => typeof game.wildpath?.reactionServices === "function"
      ? game.wildpath.reactionServices(context) : {},
    onAutomationEvent: (event, context) => globalThis.Hooks.callAll("wildpath.automationEvent", event, context)
  });
  const movementRegistration = movement.register();
  const runtime = {
    transport,
    coordinator,
    movement,
    registration,
    movementRegistration,
    declareActionIntent: intent => coordinator.declareActionIntent(intent),
    executeActionIntent: intent => coordinator.declareActionIntent(intent),
    executeMovementIntent: intent => coordinator.declareActionIntent({...intent, resolutionKind: "movement"}),
    requestMovementApproval: intent => movement.requestMovementApproval(intent),
    observeMovementCompletion: (completion, options={}) => movement.observeMovementCompletion(completion, options),
    observeMovementProgress: (observation, options={}) => movement.observeMovementProgress(observation, options),
    commitMovementCompletion: completion => movement.commitMovementCompletion(completion)
  };
  game.wildpath = {
    ...(game.wildpath ?? {}),
    // Production reactions come from the world's Trigger RuleElements; a supplied provider still wins.
    reactionServices: game.wildpath?.reactionServices ?? createFoundryReactionProvider(),
    multiplayer: runtime,
    movement,
    areas,
    automation,
    companions,
    dying,
    fights,
    forcedTurns,
    summons,
    resolutionTransport: transport,
    // A roll outside an Action (Actor#rollTest): one RollRequest to its RollResult, or null when not rolled.
    requestRoll: (rollRequest, {title=null}={}) => answerRollLocally({rollRequest, title, promptPorts, rollProviders,
      context: {...rollContext}, notify: event => notifyMultiplayerFailure(event, {logger})}),
    offerRollMode: rollModeOffers.offer,
    dealDamage: data => gmDamage.deal(data, game.user),
    handOver: handOver.request,
    executeActionIntent: runtime.executeActionIntent,
    executeMovementIntent: runtime.executeMovementIntent
  };
  seatRiders(); // its moves need game.wildpath.movement
  tellCutTurns(); // last: a missed turn start runs with everything above in place
  return {
    ok: registration.ok !== false && movementRegistration.ok !== false,
    code: registration.ok === false
      ? registration.code
      : (movementRegistration.code ?? registration.code ?? MULTIPLAYER_AUTHORITY_CODES.OK),
    reason: registration.reason ?? movementRegistration.reason ?? null,
    runtime,
    registration,
    movementRegistration
  };
}

/* -------------------------------------------- */

/**
 * Foundry draws the chat before `ready`, so before this runtime's own chat hooks: after a reload, the cards they add to (a
 * GM decision's buttons, "Taken back.") are drawn again. One not drawn yet gets the hooks by itself.
 */
export function redrawEarlierCards({game=globalThis.game, chat=globalThis.ui?.chat}={}) {
  for ( const message of game.messages ?? [] ) {
    const {gmPrompt, takenBack} = message.flags?.wildpath ?? {};
    if ( message.logged && (gmPrompt || takenBack) ) void chat?.updateMessage?.(message);
  }
}

/**
 * A move held at checkpoints is one Token update a step, and Foundry keeps an undo for each: a later step's is dropped, so
 * Ctrl+Z takes back the whole move. One with another change between keeps its own, and so does each step on a gridless
 * Scene, which the authority approved, and gives back, by itself.
 */
function joinMoveHistory(token, movement, history=globalThis.canvas?.tokens?.history) {
  if ( !movement?.chain?.length || !(history?.length > 1) || token.parent?.grid?.isGridless ) return;
  const [before, last] = history.slice(-2);
  if ( (last.data.length === 1) && last.options?.movement?.[token.id] && before.options?.movement?.[token.id] ) history.pop();
}

/**
 * Observe Foundry's post-update Token movement hook and route verified progress to the existing
 * WildPath movement authority. The hook's source snapshot survives later Token updates while the
 * authority queue runs. Documents are not stored in authority records or socket payloads.
 * @param {object} document
 * @param {object} movement
 * @param {object} operation
 * @param {object} user
 * @param {object} options
 * @returns {Promise<object>}
 */
export function onFoundryV14MoveToken(document, movement, operation={}, user=null, {
  game=globalThis.game,
  logger=globalThis.console
}={}) {
  // Only the authenticated active GM can publish the final position of a staged transaction.
  // The local pre-update bypass separately requires an in-flight registered document write.
  if ( operation.wildpathStagedMovement && user?.isGM && user.id === game?.users?.activeGM?.id ) {
    return Promise.resolve({ok: true, ignored: true, reason: "Position belongs to a staged movement transaction."});
  }
  // Hooks are synchronous. Establish the initiator's hold before any observation awaits.
  if ( (user?.id ?? movement?.user?.id) === (game?.user?.id ?? game?.userId) ) {
    game?.wildpath?.movement?.pauseReactionBoundary?.(document, movement.id);
    joinMoveHistory(document, movement);
  }
  return observeFoundryV14MoveToken(document, movement, operation, user, {game, logger})
    .catch(error => {
      const result = {
        ok: false,
        code: FOUNDRY_MOVEMENT_CODES.MOVEMENT_COMMIT_FAILED,
        reason: error?.message ?? String(error)
      };
      notifyMovementHookFailure(result, {logger});
      return result;
    });
}

async function observeFoundryV14MoveToken(document, movement, operation={}, user=null, {
  game=globalThis.game,
  logger=globalThis.console
}={}) {
  // Capture source data before yielding: another linked checkpoint can update the Token
  // while this observation waits for authority or persistence. Pending waypoints are plans.
  const currentMovement = document?.movement;
  if ( currentMovement?.id === movement?.id && currentMovement?.state === "stopped" ) {
    return observeFoundryMovementPrefix(document, currentMovement, user, "stopToken", "interrupted", {game, logger});
  }
  if ( movement?.passed?.waypoints?.length && movement?.pending?.waypoints?.length ) {
    return observeFoundryMovementPrefix(document, movement, user, "moveToken", "moving", {game, logger});
  }
  const completion = buildFoundryMovementCompletion({
    tokenDocument: document, movement, operation, user, game,
    foundryLifecycle: "moveToken", captureSource: true
  });
  const finished = await Promise.resolve(movement?.finished).catch(() => false);
  if ( finished !== true ) {
    // A later stop has its own synchronous hook snapshot. Do not pair this operation
    // with document.movement or source values read after the whole-chain Promise settles.
    return {
      ok: false, code: FOUNDRY_MOVEMENT_CODES.MOVEMENT_OBSERVATION_AMBIGUOUS,
      ignored: true, reason: "Movement completion alone does not establish a completed prefix or interruption."
    };
  }

  const runtime = game?.wildpath?.movement;
  if ( !runtime || typeof runtime.observeMovementCompletion !== "function" ) {
    const result = {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE,
      reason: "Wild Path movement authority is not available for completion observation."
    };
    notifyMovementHookFailure(result, {logger});
    return result;
  }

  if ( !completion.ok ) {
    notifyMovementHookFailure(completion, {logger});
    return completion;
  }

  const observed = await runtime.observeMovementCompletion(completion.completion, {
    tokenDocument: document, sourcePosition: completion.sourcePosition
  });
  if ( observed?.ok === false ) notifyMovementHookFailure(observed, {logger});
  return observed;
}

/** Public V14 lifecycle snapshots prove the passed section even when stop clears pending. */
export function onFoundryV14PauseToken(document, options={}) {
  const movement = document?.movement;
  return observeFoundryMovementPrefix(document, movement, movement?.user,
    "pauseToken", "paused", options);
}

export function onFoundryV14StopToken(document, options={}) {
  const movement = document?.movement;
  return observeFoundryMovementPrefix(document, movement, movement?.user,
    "stopToken", "interrupted", options);
}

async function observeFoundryMovementPrefix(document, movement, user, lifecycle, status, {
  game=globalThis.game, logger=globalThis.console
}={}) {
  try {
    const built = buildFoundryMovementProgressObservation({tokenDocument: document, movement, user, game, lifecycle, status});
    if ( !built.ok ) { notifyMovementHookFailure(built, {logger}); return built; }
    const runtime = game?.wildpath?.movement;
    if ( typeof runtime?.observeMovementProgress !== "function" ) return {
      ok: false, code: MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE,
      reason: "Wild Path movement authority is not available for progress observation."
    };
    const result = await runtime.observeMovementProgress(built.completion, {
      tokenDocument: document, sourcePosition: built.sourcePosition
    });
    if ( result?.ok === false ) notifyMovementHookFailure(result, {logger});
    return result;
  } catch (error) {
    const result = {ok: false, code: FOUNDRY_MOVEMENT_CODES.MOVEMENT_COMMIT_FAILED,
      reason: error?.message ?? String(error)};
    notifyMovementHookFailure(result, {logger});
    return result;
  }
}

function notifyMovementHookFailure(result={}, {logger=globalThis.console}={}) {
  // A player is told in words; the GM sees the reason (refusal-messages.mjs).
  if ( typeof globalThis.ui?.notifications?.warn === "function" ) {
    globalThis.ui.notifications.warn(noticeText(movementMessage(result)));
  } else {
    logger?.warn?.("Wild Path | Movement completion observation failed", result);
  }
}

/* -------------------------------------------- */

export const DICE_POLICY_PROVIDERS = Object.freeze({digital: "foundry-digital", physical: "physical-dice"});

/**
 * The GM's `wildpath.dicePolicy` picks the RollProvider on the rolling client. A getter, because the
 * coordinator spreads this context per roll: a changed policy applies to the next roll without a reload.
 * The physical provider asks for the dice through the roll prompt.
 */
export function dicePolicyRollContext(game=globalThis.game) {
  const setting = (namespace, key) => {
    try { return game?.settings?.get?.(namespace, key) ?? null; }
    catch { return null; } // unregistered (before init, or a test game)
  };
  return {
    get providerId() {
      return DICE_POLICY_PROVIDERS[setting("wildpath", "dicePolicy")] ?? null;
    },
    /** When several saves are rolled at once on this client: "physical", "always" or "never" (answerSaveBatchLocally). */
    get batchSaves() {
      return setting("wildpath", "batchSaves");
    },
    /** The roller's own message mode, for rolls whose request leaves visibility to the roller (saves). */
    get messageMode() {
      return setting("core", "messageMode");
    }
  };
}

/**
 * Build the non-authoritative Action intent a Foundry client sends when a player uses an
 * Action Item. Only stable references and the client's own Foundry-native target selection
 * (`game.user.targets`) are included; the authoritative client reconstructs everything else.
 * @param {object} options
 * @param {Actor} options.actor
 * @param {Item} options.action
 * @param {Game} [options.game]
 * @returns {{ok: boolean, code?: string, reason?: string, intent?: object}}
 */
export function buildFoundryActionUseIntent({actor=null, action=null, game=globalThis.game}={}) {
  if ( !actor || !action ) return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
    reason: "An Actor and an Action Item are required to build an Action intent."
  };
  // A linked Actor's Token on this client's canvas, the Scene its user acts on: the authority may view another.
  const onCanvas = actor.token ? [] : activeTokens(actor, true);
  // Of several, the one its user selected; none is guessed.
  const candidates = (onCanvas.length > 1) ? onCanvas.filter(token => token.object?.controlled) : onCanvas;
  const sourceToken = actor.token ?? ((candidates.length === 1) ? candidates[0] : null);
  return {
    ok: true,
    intent: {
      actorRef: actor.uuid ?? (actor.id ? `Actor.${actor.id}` : null),
      actionRef: action.uuid ?? (action.id ? `Item.${action.id}` : null),
      source: {
        tokenId: sourceToken?.id ?? null,
        tokenRef: sourceToken?.uuid ?? null,
        sceneId: sourceToken?.parent?.id ?? null
      },
      targetRefs: foundryUserTargetRefs(game),
      // The initiator's chat visibility (V14 `core.messageMode`; `core.rollMode` is a deprecated shim).
      messageMode: game?.settings?.get?.("core", "messageMode") ?? null
    }
  };
}

/** The intent's reference to a creature on its Token. */
const targetRefOf = (actor, token) => ({actorRef: actor?.uuid ?? null, actorId: actor?.id ?? null, tokenId: token?.id ?? null,
  sceneId: token?.parent?.id ?? null});

/** The user's Foundry targets as an intent's `targetRefs`, in the order they were targeted. */
export function foundryUserTargetRefs(game=globalThis.game) {
  const targets = game?.user?.targets;
  if ( !targets || typeof targets.values !== "function" ) return [];
  const refs = [];
  for ( const placeable of targets.values() ) {
    const tokenDocument = placeable?.document ?? placeable;
    const targetActor = tokenDocument?.actor ?? null;
    if ( !targetActor ) continue;
    refs.push(targetRefOf(targetActor, tokenDocument));
  }
  return refs;
}

/**
 * Report a multiplayer resolution failure to the local user through Foundry's notification UI.
 * This is intentionally minimal - a full chat-card/result surface is a later product milestone.
 */

/** A refusal meant for its player, in its words (`refused`): the authority's own checks. */
function refused(key, data={}) {
  return {ok: false, code: MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED, reason: globalThis.game?.i18n?.format?.(key, data) ?? key};
}

const toldCancelled = new Set();

/** How an Action its authority cancelled is told, and its chat line; one ended by a prompt somebody closed has none. */
const CANCELLED_MESSAGES = Object.freeze({
  [MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_CANCELLED_BY_GM]: {notice: "WILDPATH.NOTIFY.CancelledByGM", chat: "WILDPATH.NOTIFY.CancelledByGMChat"},
  [MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_TAKEN_OVER]: {notice: "WILDPATH.NOTIFY.TakenOver", chat: "WILDPATH.NOTIFY.TakenOverChat"},
  PROMPT_CANCELLED: {notice: "WILDPATH.REFUSAL.Cancelled"},
  REQUIRED_REQUEST_CANCELLED: {notice: "WILDPATH.REFUSAL.Cancelled"},
  [MULTIPLAYER_AUTHORITY_CODES.ROLL_NOT_ENTERED]: {notice: "WILDPATH.NOTIFY.RollNotEntered"}
});

function notifyMultiplayerFailure(event={}, {logger=globalThis.console}={}) {
  if ( !event?.error ) return;
  if ( !event.envelope?.requestId ) targetsAfterRefusal(event.envelope?.resolutionId);
  // The GM answered a request this user had open: withdraw its prompt and say so, as news rather than a failure.
  if ( event.error.code === MULTIPLAYER_AUTHORITY_CODES.REQUEST_ANSWERED_BY_GM ) {
    closeFoundryPrompt({resolutionId: event.envelope?.resolutionId ?? null, requestId: event.envelope?.requestId ?? null});
    globalThis.ui?.notifications?.info?.(globalThis.game?.i18n?.localize?.("WILDPATH.NOTIFY.AnsweredByGM") ?? "");
    return;
  }
  // Its time ran out: the prompt closes for whoever had it. The mover is told by the move itself (movementMessage).
  if ( event.error.code === MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_UNANSWERED ) {
    const {resolutionId=null, requestId=null} = event.envelope ?? {};
    if ( requestId && closeFoundryPrompt({resolutionId, requestId}) ) {
      globalThis.ui?.notifications?.info?.(globalThis.game?.i18n?.localize?.("WILDPATH.NOTIFY.Unanswered") ?? "");
    }
    return;
  }
  // The active GM's page loaded again: the prompts it had open here wait for nobody.
  if ( event.error.code === MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_RESTARTED ) {
    for ( const request of event.error.requests ?? [] ) closeFoundryPrompt(request);
    globalThis.ui?.notifications?.info?.(globalThis.game?.i18n?.localize?.("WILDPATH.NOTIFY.GMReloaded") ?? "");
    return;
  }
  // The GM cancelled the Action, another GM took over, or somebody closed a prompt of it: each prompt of it open here closes, and the user is told once.
  const cancelled = CANCELLED_MESSAGES[event.error.code];
  if ( cancelled ) {
    const resolutionId = event.envelope?.resolutionId ?? null;
    if ( event.envelope?.requestId ) closeFoundryPrompt({resolutionId, requestId: event.envelope.requestId});
    // A sheet roll has none.
    if ( resolutionId && toldCancelled.has(resolutionId) ) return;
    toldCancelled.add(resolutionId);
    if ( toldCancelled.size > 50 ) toldCancelled.delete(toldCancelled.values().next().value);
    globalThis.ui?.notifications?.info?.(globalThis.game?.i18n?.localize?.(cancelled.notice) ?? "");
    return;
  }
  if ( typeof globalThis.ui?.notifications?.warn === "function" ) {
    // A reaction this user chose that could not be made (the coordinator's tellFailedReaction) is named.
    const reason = refusalMessage(event.error), action = event.error.data?.reaction;
    globalThis.ui.notifications.warn(noticeText(action ? globalThis.game?.i18n?.format?.("WILDPATH.NOTIFY.ReactionFailed", {action, reason}) ?? reason : reason));
    logger?.debug?.("Wild Path | Action refused", event.error);
  } else {
    logger?.warn?.("Wild Path | Multiplayer action resolution failed", event.error);
  }
}

function notifyMultiplayerMovementFailure(event={}, {logger=globalThis.console}={}) {
  if ( event.type === "movementStoppedByArea" ) {
    globalThis.ui?.notifications?.info?.(noticeText(globalThis.game?.i18n?.format?.("WILDPATH.NOTIFY.MovementStoppedByArea", {area: event.area})
      ?? `Wild Path | Stopped in ${event.area}`));
    return;
  }
  // The mover's step ended one of its areas (the GM was told as it ended).
  if ( event.type === "areaPressed" ) {
    globalThis.ui?.notifications?.warn?.(noticeText(globalThis.game?.i18n?.format?.("WILDPATH.NOTICE.AreaPressed", {name: event.area})
      ?? `Wild Path | ${event.area}`));
    return;
  }
  const error = event.error ?? event.result;
  if ( error ) notifyMovementHookFailure(error, {logger});
}

/* -------------------------------------------- */

/**
 * `action` is for the authority's own Actions only (a lasting area's inline effect): it replaces the Item
 * lookup and is never reachable from a socket intent.
 */
/**
 * The acting creature's own check: its bonus, and its advantage or disadvantage on the same domains. `situations`: those
 * its roller said hold; without, those its rules ask about are listed as its own `situations` (situationChoices).
 */
function actionCheckInput(actor, {ability=null, skill=null, tool=null, escapes=null, against=null, pick=null}={}, sourceToken=null, situations=null, actionTags=[]) {
  if ( pick === PLAIN_D20 ) return {modifier: 0, breakdown: rollRecord({roller: actor, parts: () => []}), ...checkRollModes([])};
  // A skill check uses its skill's ability unless it names another (`check.might` reaches an Athletics check).
  const domains = checkRollModeDomains(actor, {ability, skill, tool});
  // What it escapes (Powerful Build: Advantage to end Grappled).
  // Its tags, as a save's: the Action's, the tool's (`tool:<tool>`), and the conditions it ends or avoids (`against:<condition>`).
  const tags = uniqueStrings([ability ?? globalThis.CONFIG?.WILDPATH?.SKILLS?.[skill]?.ability, skill, ...actionTags, tool ? `tool:${tool}` : null,
    ...[escapes, ...normalizeArray(against)].filter(Boolean).map(condition => `against:${condition}`)]);
  const context = {check: {ability, skill, ...(tool ? {tool} : {}), ...(escapes ? {escapes} : {})}, ...sunlightContext(sourceToken), ...environmentContext(sourceToken),
    ...fearContext(sourceToken), situations, tags};
  const bonus = resolveActorCheckStatistic(actor, {ability, skill, tool}, context);
  const asked = situations ? [] : (actor.getSituations?.([...domains, "check.unproficient"], {context}) ?? []);
  // Forced by its rules (`automatic-success` wins, as on a save).
  const forced = (actor.getRollOutcomes?.(domains, {context}) ?? []).map(entry => entry.outcome);
  const outcome = ["automatic-success", "automatic-failure"].find(entry => forced.includes(entry));
  const sources = actor.getRollModes?.(domains, {context}) ?? [];
  const breakdown = rollRecord({roller: actor, token: sourceToken, sources,
    parts: nameOf => statisticParts(bonus, ability ?? WILDPATH.SKILLS[skill]?.ability ?? null, nameOf)});
  return {breakdown, ...(asked.length ? {situations: asked} : {}), ...(outcome ? {outcome} : {}),
    ...(bonus ? {modifier: bonus.totalModifier} : {}), ...(bonus?.dice?.length ? {dice: bonus.dice} : {}),
    ...(bonus?.naturalMinimum ? {naturalMinimum: bonus.naturalMinimum} : {}),
    ...(bonus?.totalMinimum ? {totalMinimum: bonus.totalMinimum} : {}),
    ...checkRollModes(sources)};
}

/**
 * What the rules counting in `situations` change of a d20's prepared input (`prepare(situations)`: `{modifier, dice,
 * rollModeSources, naturalMinimum, totalMinimum, outcome, evasion}`), worked out against the same roll without them, so
 * what was added to the roll since (a Metamagic's Disadvantage) stays: `modifier`, `dice` and `rollModeSources` are what
 * they add, the rest what the roll has with them.
 * shortcut: a situational Modifier replacing a typed bonus' dice keeps both; upgrade to a full re-merge when a rule needs it.
 */
function situationChange(prepare, situations) {
  const [before, after] = [prepare([]), prepare(situations)];
  const added = key => {
    const rest = normalizeArray(before[key]).map(entry => JSON.stringify(entry));
    return normalizeArray(after[key]).filter(entry => {
      const index = rest.indexOf(JSON.stringify(entry));
      if ( index >= 0 ) rest.splice(index, 1);
      return index < 0;
    });
  };
  return {...after, modifier: (after.modifier ?? 0) - (before.modifier ?? 0), dice: added("dice"), rollModeSources: added("rollModeSources")};
}

/** A check's mode and the sources it combines (a reroll adds one more). */
function checkRollModes(sources) {
  return {rollMode: combineRollModes(sources), rollModeSources: sources};
}

export async function foundryActionIntentToStagedOptions({intent={}, senderUserId=null, game=globalThis.game, persistencePort=null,
  action: authorityAction=null, noCover=false, parentArea=null, ownUse=false, item=null, coverFrom=null, knockOut: usedKnockOut=false}={}) {
  // Only what the transport lets through, whoever calls (an internal Action, a test): a field it drops can't be relied on.
  intent = sanitizeActionIntentPayload({intent});
  const actorRef = intent.actorRef ?? intent.actorUuid ?? intent.source?.actorRef ?? intent.source?.uuid ?? null;
  const actor = await resolveFoundryDocumentRef(actorRef, {game, kind: "actor"});
  if ( !actor ) return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
    reason: "Action intent actorRef could not be resolved."
  };
  // The envelope sender is server-attested; a player may only act through Actors they own.
  const sender = userById(game?.users, senderUserId);
  if ( !documentOwnedByUser(actor, sender) ) return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.WRONG_USER,
    reason: "The Action sender must own the acting Actor."
  };

  // A common action that acts on another creature (Free) is built from its first declared target.
  const firstTarget = normalizeArray(intent.targetRefs ?? intent.targets)[0];
  const action = authorityAction
    ?? await resolveFoundryAction(intent.actionRef ?? intent.actionUuid ?? intent.itemRef ?? intent.itemId, actor,
      {game, targetRef: firstTarget ? targetActorRefFromIntent(firstTarget) : null, source: intent.source, user: sender});
  if ( !action ) return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
    reason: "Action intent actionRef could not be resolved."
  };
  // Compare by uuid: synthetic Token Actors may resolve to different instances of the same Actor.
  if ( !authorityAction && (!action.actor?.uuid || action.actor.uuid !== actor.uuid) ) return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
    reason: "The Action Item does not belong to the acting Actor."
  };

  let actorSystem;
  try { actorSystem = foundryActorSystemSnapshot(actor); }
  catch (error) {
    return {ok: false, code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED, reason: error.message};
  }
  const definitionResult = actionDefinitionFromAction(action, {actor, actorSystem: actor?.system ?? null});
  const definition = definitionResult.ok ? definitionResult.definition : null;
  // A follow-up of a spell already cast is at the level it was cast at, from its caster's record (never the sender's).
  // A Trigger's own Action (Ice Knife's burst) is no spell's, so the spell it follows is its Trigger's Item's.
  const fromCast = castLevelChoices(definition, action, actor, item);
  if ( fromCast ) intent = {...intent, configuration: {...(intent.configuration ?? {}),
    choices: {...(intent.configuration?.choices ?? {}), ...fromCast}}};
  // Its configuration as chosen, resolved once: its cast level, and the tags its chosen options add.
  const configured = (definition && intent.configuration?.choices)
    ? resolveActionConfiguration({definition, actorSystem, choices: intent.configuration.choices}).configuration ?? null : null;
  // Its rules see the tags its chosen options add (a focus cast option's `focus:<tool>`), as its completion does.
  const chosenTags = configured?.effectiveDefinition?.tags;
  const statisticsDefinition = chosenTags ? {...definition, tags: chosenTags} : definition;
  // Damage nobody deals (the GM's own, a fall) has its target as its source: what that creature's rules do to damage or
  // healing it gives does not count.
  const sourceless = Boolean(authorityAction) && (definition?.metadata?.sourceless === true);
  const combatStatistics = sourceless ? {} : actionCombatStatistics(actor, statisticsDefinition, {item: action,
    turn: combatTurnKey(actor, game)});
  // An Action the authority runs (a lasting area it already cast, a Trigger) skips its user's checks; one its creature uses
  // itself through it (`ownUse`: a drawn ray) is checked for Forbid, its gear, ammunition and Charmed as for a click.
  const unchecked = Boolean(authorityAction) && !ownUse;
  // What its rules forbid it (`Forbid`): Spell Taxed, Silenced, and its state's (a transformation's spells, Gaseous Form,
  // Command's Flee, armor it isn't trained with), as configured: a Subtle cast has no component a Silence or a hold bars,
  // and a Quickened one costs no Action (Action Surge's one Magic action).
  const chosenCosts = configured?.effectiveDefinition?.costs;
  const forbid = unchecked ? null : actor.forbiddingRule?.(chosenCosts ? {...statisticsDefinition, costs: chosenCosts} : statisticsDefinition) ?? null;
  if ( forbid ) return refused(forbid.reason ?? "WILDPATH.REFUSAL.Forbidden", {name: actor.name ?? "", by: forbid.name ?? ""});
  // 2024: a spell of 1st level or higher is cast only while prepared, or as its creature's cast option lets it (Ritual Adept).
  if ( !authorityAction && barredUnprepared(action) ) return refused("WILDPATH.ITEM.NotPrepared", {name: shownName(action)});
  // An Action another used takes its user's choice (`usedKnockOut`), which a ranged attack ignores.
  const knockOutAsked = authorityAction ? usedKnockOut : (intent.knockOut === true);
  const knockingOut = configured?.effectiveDefinition ?? definition;
  const knockOut = knockOutAsked && (knockingOut?.attack?.type === "melee");
  if ( knockOutAsked && !authorityAction && !canKnockOut(knockingOut) ) return refused("WILDPATH.REFUSAL.KnockOut");
  if ( !authorityAction && tooFarGone(definition, actor) ) return refused("WILDPATH.REFUSAL.Down", {name: actor.name ?? ""});
  if ( !authorityAction && tooLongForCombat(definition, actor, game) ) return refused("WILDPATH.REFUSAL.LongUse", {name: shownName(action)});
  // What the Action requires of its creature (`requires`: Steady Aim, not moved this turn), and of where its Token stands
  // (placeContext: Shadow Stealth, not in Bright Light; Hide, obscured or in cover), with none when it has no Token; a vehicle's, of the creature
  // aboard using it (`aboard.crew`), so the controller is found first: one the sender owns that meets it, if any does.
  const sourceTokenResolution = resolveFoundrySourceToken({actor, source: intent.source ?? {}, game});
  const placeToken = definition?.requires ? (sourceTokenResolution.token ?? null) : null;
  const place = placeContext(placeToken);
  const requiresMet = (controllerActor, requires=definition?.requires) => !requires || evaluatePredicate(requires,
    {...requiresContext(actor, {game, controller: controllerActor}), ...place, actorSystem, tags: definition.tags ?? [],
      get eligibleTargetInRange() { return eligibleTargetInRange(definition, placeToken); }}).ok;
  // A companion's Action may also cost the controller commanding it; the sender must own that controller.
  const controller = await foundryActionController({action, actor, intent, sender, game, accepts: requiresMet});
  if ( !controller.ok ) return {ok: false, code: controller.code, reason: controller.reason};
  if ( !authorityAction && !requiresMet(controller.actor) ) return refused(requiresReason(definition, part => requiresMet(controller.actor, part))
    ?? "WILDPATH.ITEM.CannotUse", {name: shownName(action)});
  if ( !authorityAction && waitsForTurn(action.system?.definition ?? definition, actor, {game, user: sender, controller: controller.actor}) ) {
    return refused("WILDPATH.REFUSAL.OwnTurn", {name: shownName(action)});
  }
  // A magic item's Action (a wand's spell) needs its item equipped and, when it needs attunement, attuned (2024).
  // An Action it replaced (inactive: an Invocation, a Maneuver) is not used.
  const off = authorityAction ? null : switchedOffReason(action);
  if ( off ) return refused(off, {name: shownName(action)});
  const grantedBy = action.flags?.wildpath?.grantedBy ? actor.items?.get?.(action.flags.wildpath.grantedBy) : null;
  const attunement = action.system?.definition?.attunement;
  if ( !unchecked && grantedBy && ((grantedBy.system?.active === false) || !attunementLets(grantedBy, attunement)) ) return refused((attunement === "unattuned")
    ? "WILDPATH.REFUSAL.EquipUnattuned" : (grantedBy.system?.attunement && (attunement !== "any")) ? "WILDPATH.REFUSAL.EquipAttune" : "WILDPATH.REFUSAL.Equip", {name: shownName(grantedBy)});
  const defenseKey = combatStatistics.defenseKey;
  if ( !sourceTokenResolution.ok ) return {
    ok: false,
    code: sourceTokenResolution.code,
    reason: sourceTokenResolution.reason
  };
  const sourceToken = sourceTokenResolution.token;
  if ( sourceToken && !documentOwnedByUser(sourceToken, sender) ) return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.WRONG_USER,
    reason: "The Action sender must own the source Token."
  };
  let controllerSystem = null;
  try { controllerSystem = controller.actor ? foundryActorSystemSnapshot(controller.actor) : null; }
  catch (error) {
    return {ok: false, code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED, reason: error.message};
  }
  // A creature removed from the scene (removedFromScene: Banished in Maze's demiplane) reaches only itself, so nothing it
  // does places, moves or ends anything there: an area, a teleport, a summon, a moved or dispelled area. Its creature
  // targets are judged by plane below (OtherPlane), another's enchanted object by enchantedObjectsWithin. shortcut: an
  // Action changing the scene by another part is not refused; add that part here once one is written. An Action it uses
  // itself (`ownUse`: a definition's `uses`) is refused too; a lasting area or Trigger the authority runs is not.
  if ( !unchecked && removedFromScene(actor) && ((definition?.targeting?.type === "area") || definition?.teleport
    || definition?.summon || definition?.moveArea || intent.dispelArea) ) return refused("WILDPATH.REFUSAL.RemovedFromScene");
  // Used from another creature's space (`actsFrom`): the one its player chose, looked for again here. Range, sight, cover and
  // its area are measured from there (`measured`); its costs, numbers and reactions stay its user's. An Action the authority
  // runs is measured from its user, as whoever made its targets measured them.
  const actsFrom = authorityAction ? null : (configured?.effectiveDefinition ?? definition)?.actsFrom ?? null;
  const origin = (actsFrom && intent.actFrom) ? actingOrigins(actsFrom, sourceToken, {user: sender})
    .find(token => token.id === intent.actFrom.tokenId) ?? null : null;
  if ( actsFrom && !origin && (intent.actFrom || !actsFrom.orSelf) ) return refused("WILDPATH.REFUSAL.NoOrigin", {name: shownName(action)});
  const measured = standingFrom(sourceToken, origin);
  const viewer = (actsFrom?.sight === "own") ? sourceToken : measured;
  const area = foundryActionArea({action, actor, intent, sourceToken, measured, viewer});
  if ( !area.ok ) return {ok: false, code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED, reason: area.reason};
  const areaMove = definition?.moveArea ? foundryAreaMove({definition, actor, intent, sourceToken}) : null;
  if ( areaMove && !areaMove.ok ) return refused(areaMove.key ?? "WILDPATH.REFUSAL.Generic", areaMove.data ?? {});
  // A teleport lands where its player clicked, checked again here: within its distance, on the Scene, on a free space.
  const landing = (definition?.teleport && !definition.teleport.to) ? teleportDestination({token: sourceToken ?? null, point: intent.teleport?.point ?? {x: NaN, y: NaN},
    distance: Number(definition.teleport.distance) || 0}) : null;
  if ( landing && !landing.ok ) return refused(`WILDPATH.TELEPORT.${landing.code}`);
  // Nor across the edge of a lasting area barring teleports (`bars.moves: ["teleport"]`: Forbiddance), as the client's
  // placement checked it; the clicked point is never trusted. Unlike reach, an Action the authority runs is barred too.
  if ( landing?.ok && areaBarsLanding(sourceToken, landing.position, "teleport") ) return refused("WILDPATH.TELEPORT.Barred");
  // One to a marked place (`teleport.to`) is refused before it is paid when no Region has the mark.
  const sent = unchecked ? null : (configured?.effectiveDefinition ?? definition)?.teleport;
  if ( sent?.to && (sent.who !== "targets") && !sourceToken ) return refused("WILDPATH.TELEPORT.NoToken");
  if ( sent?.to && !markedRegions(sent.to.marks, sourceToken?.parent, collectionContents(game?.scenes)).length ) return refused("WILDPATH.TELEPORT.NoMark");
  // Dispel Magic's "magical effect": a lasting spell area chosen in place of a creature, checked to be within its range.
  // It takes one target, a creature or an area.
  const dispelling = definition?.ends?.areas === true;
  const declaredAny = normalizeArray(intent.targetRefs ?? intent.targets).length > 0;
  const dispelRange = Number(definition?.range?.normal?.value ?? definition?.range?.distance?.value) || 0;
  const dispelArea = (dispelling && intent.dispelArea && sourceToken) ? (spellAreasWithin(measured, dispelRange)
    .find(({region}) => region.id === String(intent.dispelArea.regionId ?? "")) ?? null) : null;
  // ... or a spell on an object (2024 RAW: an enchanted Item, held within range).
  const dispelObject = (dispelling && intent.dispelObject && sourceToken) ? (enchantedObjectsWithin(measured, dispelRange)
    .find(({effect}) => effect.uuid === String(intent.dispelObject.effectUuid ?? "")) ?? null) : null;
  // Aimed at a lasting area that Action itself ends (areasEndedBy: Disintegrate at a Wall of Force), with no creature targeted.
  const aimedArea = (intent.dispelArea && !dispelArea && !declaredAny && !authorityAction) ? (areasEndedBy(measured, configured?.effectiveDefinition ?? definition, {hidden: sender?.isGM === true})
    .find(({region}) => region.id === String(intent.dispelArea.regionId ?? "")) ?? null) : null;
  if ( !dispelling && intent.dispelArea && !aimedArea ) return refused("WILDPATH.DISPEL.OutOfRange");
  if ( dispelling && ((intent.dispelArea && !dispelArea && !aimedArea) || (intent.dispelObject && !dispelObject)) ) return refused("WILDPATH.DISPEL.OutOfRange");
  if ( [dispelArea, dispelObject, declaredAny || null].filter(Boolean).length > 1 ) return refused("WILDPATH.DISPEL.OneTarget");
  if ( dispelling && !dispelArea && !aimedArea && !dispelObject && !declaredAny ) return refused("WILDPATH.DISPEL.NoTarget");
  // A Wild Shape form beyond its druid's level is refused before anything is paid.
  if ( definition?.transform?.limits ) {
    const formRef = chosenFormRef(definition.transform, intent.configuration?.choices);
    const form = formRef ? await globalThis.fromUuid?.(formRef) : null;
    const refusal = form ? formBeyondLimits(definition.transform.limits, actor, form) : null;
    if ( refusal ) return {ok: false, code: MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED, reason: refusal};
  }
  const targetActors = {};
  const targetSystems = {};
  // Each target's own grants (GrantResistance / GrantImmunity) shape the damage it takes.
  const targetProfiles = {};
  const systemSnapshots = new Map([[actor, actorSystem]]);
  const targets = [];
  const targetEntries = [];
  // Each target's own save (prepareTargetSave), keyed by Token.
  const saveInput = {};
  // Each d20 whose creature's rules ask about its situation (`onlyWhen`), prepared again with those said to hold.
  const situational = {};
  // Each saver as it was prepared, by its Token: prepared again once the Action's options have changed its save.
  const savers = new Map();
  // Prepares one saver, with the situations its rules ask about. Returns its save's context (`saving`) and whether its
  // cover changed its bonus.
  const prepareSaver = (prepared, key, saver) => {
    const {ability, covered, situations: checked} = prepareTargetSave(prepared, key, saver);
    const saving = saveContext(saver.definition, ability, saver.saverToken, {saver: saver.targetActor, source: actor, sourceToken, game});
    const domains = (ability === "death") ? ["save.death"] : ["save", `save.${ability}`];
    // Its own rules' situations, and those of the Action's own rules for its saver.
    const asked = saver.definition.save.check ? checked : uniqueStrings([...(saver.targetActor.getSituations?.(domains, saving) ?? []), ...situationsFromRuleElements(
      [{ruleElements: [...(saver.definition.save.rollModes ?? []), ...(saver.definition.save.rollOutcomes ?? [])]}],
      {domains, context: saverContext(saver.targetActor, saving.context)})]);
    if ( asked.length ) {
      (prepared.situationsByTarget ??= {})[key] = asked;
      situational[key] = situations => {
        const save = {};
        prepareTargetSave(save, key, {...saver, situations});
        return {modifier: save.modifiersByTarget[key], dice: save.diceByTarget?.[key], rollModeSources: save.rollModeSourcesByTarget?.[key],
          naturalMinimum: save.naturalMinimumByTarget?.[key], totalMinimum: save.totalMinimumByTarget?.[key],
          outcome: save.outcomesByTarget[key], evasion: save.evasionByTarget?.[key],
          breakdown: save.breakdownByTarget[key]};
      };
    }
    return {covered, saving};
  };
  // Each target's cover where it changed a roll (shown on the card): an attack's AC, a Dexterity save's bonus.
  const coverByTarget = [];
  // Each target its rules leave untouched by this Action (`Unaffected`), shown on the card.
  const unaffected = [];
  // Each creature turning this Action on its user (an Unaffected rule's `reflect`), with its chance, for the pipeline.
  const reflected = [];
  // What keeps each target up at 0 Hit Points, and which are hostile to this creature (Dark One's Blessing).
  const zeroHpByTarget = {};
  const deathWardsByTarget = {};
  const hostileKeys = [];
  const maximumByTarget = {};
  // Who pays for an offer on a roll (an ally's Countercharm, a player's Heroic Inspiration), committed on like targets.
  const offerPayers = [];
  const register = payer => { offerPayers.push(payer); };
  const payers = rerollPayers(game, sourceToken?.parent ?? null, register);
  const spellDcBonus = spellSaveDcBonus(actor, definition, action);
  // The level it is cast at (its slot's, or its charges'): an Unaffected rule or an area's bars test it (actionFacts, a spell's only).
  const castLevel = configured?.castingLevel ?? null;
  // Healing bonuses read the slot's alone (Disciple of Life: 2 + that level), none on a staff's charges.
  const slotLevel = spentSlotLevel(configured);
  // Its targeting as its choices configure it (a scaleTargets level reaching willing creatures from a self spell:
  // Etherealness at 8th level, Twinned Spell).
  const configuredTargeting = configured?.effectiveDefinition?.targeting ?? definition?.targeting;
  const ambiguousKeys = new Set();
  // The authority, not the client's selection, decides who a "self" or "no target" Action targets.
  // `targeting.selfIfNone`: its user when the client chose no creature (a potion drunk unless given to another).
  const targetingType = configuredTargeting?.type;
  const chosenTargets = (targetingType === "none") ? [] : (area.targetRefs ?? normalizeArray(intent.targetRefs ?? intent.targets));
  // Used with no confirmed target, as its user agreed (Q167 (c)): it is paid for and rolled, and nothing is applied.
  const untargeted = !authorityAction && !chosenTargets.length && (rollsWithoutTarget(definition) || Boolean(aimedArea)) && intent.untargeted;
  // A throw (push.thrown: a Kraken's Fling, Q42): the creatures on the ground where it lands are its targets too, after
  // the one thrown, each making its own save; not chosen, so with no cover (Q106 (d) default) and none of its targeting's
  // limits. Its landing is checked again below.
  const thrownToken = (definition?.push?.thrown && !authorityAction && intent.push?.point && chosenTargets.length)
    ? [...(sourceToken?.parent?.tokens ?? [])].find(token => token.id === chosenTargets[0]?.tokenId) ?? null : null;
  const thrownLanding = thrownToken ? pushLanding({token: thrownToken, sourceToken: measured, point: intent.push.point, push: definition.push, definition}) : null;
  // (With `on`, a throw lands on a free space only: whether it lands is not known yet.)
  const landingRefs = (thrownLanding?.ok ? thrownLanding.occupants ?? [] : []).map(token => targetRefOf(token.actor, token));
  const landingIds = new Set(landingRefs.map(ref => ref.tokenId));
  const declaredTargets = [...(((targetingType === "self") || (definition?.targeting?.selfIfNone && !chosenTargets.length))
    ? [targetRefOf(actor, sourceToken)]
    : chosenTargets), ...landingRefs];
  // A creature its source holds on another plane (`targeting.sourceCondition` naming a status with a `plane`: a mirror's
  // Free reaches its own prisoner, never another's): neither its plane nor the walls around where it was caught keep it out.
  const held = definition?.targeting?.sourceCondition;
  const heldThere = target => Boolean(WILDPATH.CONDITIONS[held]?.plane) && markedBy(target, actor, held, game);
  // An anchored burst's centre (the dispatcher's `coverFrom`, its own callers' only), which its cover is judged from.
  const coverSource = (authorityAction && coverFrom) ? [...(sourceToken?.parent?.tokens ?? [])].find(token => token.id === coverFrom) ?? null : null;
  // Targets measured from the first (`targeting.within`: Chain Lightning's bolts leaping on from it): each is judged from
  // its user or from another target, whichever covers it least; at least one must be in its user's sight.
  // shortcut: the first is not known before the range stage, so a target's cover is the least from any of the others;
  // upgrade when the range stage's first target is chosen before cover.
  const leapsFrom = (!authorityAction && definition?.targeting?.within)
    ? [...(sourceToken?.parent?.tokens ?? [])].filter(token => declaredTargets.some(ref => ref?.tokenId === token.id)) : [];
  let seenByUser = !leapsFrom.length;
  for ( const ref of declaredTargets ) {
    const targetRef = targetActorRefFromIntent(ref);
    const targetActor = await resolveFoundryDocumentRef(targetRef, {game, kind: "actor"});
    if ( !targetActor ) continue;
    try {
      if ( !systemSnapshots.has(targetActor) ) systemSnapshots.set(targetActor, foundryActorSystemSnapshot(targetActor));
    } catch (error) {
      return {ok: false, code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
        reason: `Action intent target ${targetRef} could not be snapshotted: ${error.message}`};
    }
    const hint = {
      tokenId: stringOrNull(typeof ref === "object" ? ref.tokenId : null),
      sceneId: stringOrNull(typeof ref === "object" ? ref.sceneId : null)
    };
    const targetToken = targetTokenFor(targetActor, hint, game);
    // Its cover against this Action (walls and creatures between): +2 or +5 to its AC and Dexterity saves.
    const holds = (targetActor !== actor) && heldThere(targetActor);
    const coverOf = from => (definition ? actionCover({definition, sourceToken: measured, targetToken,
      points: ref.areaPoints ?? intent.area?.points ?? [], noCover: Boolean(authorityAction && noCover) || landingIds.has(hint.tokenId) || holds
        || Boolean(ref.reflected), item: action, coverSource: from}) : "none");
    const fromUser = coverOf(coverSource);
    if ( fromUser !== "total" ) seenByUser = true;
    const cover = leapsFrom.filter(token => token.id !== targetToken?.id).map(coverOf)
      .reduce((least, next) => ((COVER_ORDER.indexOf(next) < COVER_ORDER.indexOf(least)) ? next : least), fromUser);
    // An automatic Action on several creatures (a death burst; an aura or lasting area only by its own Total Cover, a
    // swallowed creature's) leaves out one behind Total Cover or on another plane, rather than failing for all of them.
    if ( authorityAction && ((targetActor !== actor) || coverSource) && ((cover === "total") || ((planeOf(targetActor) !== planeOf(actor)) && !holds)) ) continue;
    // A creature its rules leave untouched by this Action (`Unaffected`; its own Actions on itself excepted): an area, or
    // an Action the authority runs (a lasting area's, an aura's), leaves it out; one aimed at it still targets it, so the
    // Action is spent on it for nothing (the pipeline leaves it out of what the Action does). So is one a lasting area's bars
    // shield from this Action aimed across its edge (`bars.unaffected`: Globe of Invulnerability, against a spell from outside).
    // An Action reflected onto its user is judged against the user's own rules too.
    const unaffecting = (definition && ((targetActor !== actor) || ref.reflected)) ? (targetActor.unaffectingRule?.(definition, {castLevel})
      ?? (sourceToken ? areaBarsReach(measured, targetToken, definition, {bar: "unaffected", castLevel}) : null)) : null;
    if ( unaffecting && (authorityAction || (targetingType === "area")) ) continue;
    const target = withActorDefense({
      id: targetActor.id ?? targetRef,
      actorId: targetActor.id ?? null,
      actorRef: targetActor.uuid ?? targetRef,
      uuid: targetActor.uuid ?? null,
      // Reaction triggers match "an attack on me" by Token (unlinked Tokens share a base Actor id).
      tokenId: targetToken?.id ?? hint.tokenId,
      name: publicTargetName(targetActor, hint, game)
    }, targetActor, defenseKey, targetToken);
    const key = target.tokenId ?? target.id;
    let coverCounted = Boolean(definition?.attack);
    if ( definition?.save ) {
      // Its damage as configured, whose types its save is known by (a breath's chosen type).
      const saver = {definition: {...definition, damage: configured?.effectiveDefinition?.damage ?? definition.damage}, targetActor, targetSystem: systemSnapshots.get(targetActor), saverToken: targetToken, cover, actor, actorSystem, sourceToken, game};
      savers.set(key, saver);
      const {covered, saving} = prepareSaver(saveInput, key, saver);
      if ( covered ) coverCounted = true;
      addSaveOffers(saveInput, key, {saver: targetActor, system: systemSnapshots.get(targetActor), token: targetToken, target,
        context: saving.context, definition: saver.definition, spentTags: chosenTags ?? [], payers, register, game});
    }
    // What keeps it from an effect that kills with no damage and from massive damage (Death Ward), and up at 0 Hit
    // Points. A use its effect's giver pays (Gift of the Protectors' warlock) commits on that giver, a payer like an ally offer's.
    const {zeroHp, deathWard} = zeroHpAgainst(targetActor, systemSnapshots.get(targetActor), definition, register);
    if ( deathWard ) deathWardsByTarget[key] = deathWard;
    if ( zeroHp ) zeroHpByTarget[key] = zeroHp;
    if ( definition?.damage?.length ) {
      // An attack's own turn to hostility counts already (hostileTurns): Dark One's Blessing on a neutral creature it drops.
      if ( tokensHostile(sourceToken, targetToken, game, definition.attack ? hostileTurns(sourceToken, [targetToken], game) : []) ) hostileKeys.push(key);
    }
    // One that regains the most any healing gives (Beacon of Hope) takes its healing's maximum, the others its roll.
    if ( definition?.healing?.length && targetActor.healingMaximized?.() ) maximumByTarget[key] = true;
    targets.push(target);
    if ( unaffecting ) unaffected.push({...target});
    // A reflecting creature (`reflect`, a Tarrasque's Reflective Carapace): the Action's user is its target too, prepared
    // as any (its save, its defense, no cover from itself), once; the pipeline keeps it only when a chance lands.
    // Its user takes the reflecting creatures' darts or rays (the pipeline's withReflectedUser), on one roll per creature.
    // One its user already aims at itself is not reflected, nor one reflected already reflected again.
    const reflecting = unaffecting?.reflect && sourceToken && !ref.reflected
      && !declaredTargets.some(entry => (entry.tokenId === sourceToken.id) && !entry.reflected);
    if ( reflecting ) {
      if ( !reflected.length ) declaredTargets.push({...targetRefOf(actor, sourceToken), reflected: true});
      reflected.push({by: {...target}, ...unaffecting.reflect, ...(unaffecting.name ? {label: unaffecting.name} : {})});
    }
    if ( ref.reflected ) for ( const entry of reflected ) entry.target = {...target};
    const lookups = uniqueStrings([targetActor.uuid, targetActor.id, `actor:${targetActor.id}`, targetRef,
      ...targetControllerKeys(targetActor, hint, game)]);
    for ( const lookup of lookups ) {
      if ( targetActors[lookup] && (targetActors[lookup] !== targetActor) ) ambiguousKeys.add(lookup);
      targetActors[lookup] = targetActor;
      targetSystems[lookup] = systemSnapshots.get(targetActor);
      // Read where it stands (Living Shadow: the light at the Token hit, not a guess).
      const profile = targetActor.getDamageProfile?.({token: targetToken}) ?? null;
      if ( profile ) targetProfiles[lookup] = clonePlainData(profile, "target.damageProfile");
    }
    targetEntries.push({actor: targetActor, hint, cover, ...((landingIds.has(hint.tokenId) || ref.reflected) ? {unchosen: true} : {})});
    if ( (cover !== "none") && coverCounted ) coverByTarget.push({target: {...target}, degree: cover});
  }
  // An Action the authority runs on creatures given to it, every one left out above (gone, behind Total Cover, on another
  // plane, Unaffected), ends here rather than waiting for targets nobody is asked for; `noTargets` has its GM told
  // (runAuthorityAction). One that may complete on no one (`required: false`) still does.
  if ( authorityAction && declaredTargets.length && !targetEntries.length && (definition?.targeting?.required !== false) ) {
    return {...refused("WILDPATH.NOTICE.AuthorityNoTargets", {name: String(definition?.label ?? authorityAction.name ?? "")}), noTargets: true};
  }
  // 2024 Charmed: a charmed creature can't attack its charmer or target it with damage or harmful effects. A row that
  // only takes a condition off its target (levels below 0: Free from a Net) helps it, so it is not harmful. One whose
  // drawn option uses another Action (Eye Rays) is that Action, refused before it is drawn (the used Action is checked
  // again as it runs, `ownUse`); so is one using another at its own targets (`uses` with "same"), unless that Action acts
  // only on its own creature (targets self or none: a Dodge after it).
  const usedTargeting = id => (String(id).startsWith("common:") ? commonAction(actor, String(id).slice("common:".length))
    : [...(actor.items ?? [])].find(item => (item.type === "action") && ((item.system?.definition?.id === id) || (item.id === id))))
    ?.system?.definition?.targeting?.type;
  // A contest against its target harms it too (a 2014 Push), not one against another creature (`by`: an Escape's grappler).
  const harmful = definition && (definition.attack || definition.save || definition.damage.length
    || (definition.check?.contest && !definition.check.contest.by)
    || definition.effects.some(effect => !((effect.type === "condition") && (Number(effect.levels) < 0)))
    || definition.configuration.some(choice => (choice?.id === definition.draw?.choiceId) && (choice.options ?? []).some(option => option?.useAction))
    || (definition.uses ?? []).some(use => ((use?.target ?? "same") === "same") && !["self", "none"].includes(usedTargeting(use?.action))));
  const charms = target => harmful && !unchecked && conditionsFrom(actor, target, game).charmed;
  // Its targeting's limits: each a creature it can't target and the refusal saying so (or how to work it out for that one).
  const tokenOf = entry => targetTokenFor(entry.actor, entry.hint, game);
  const above = Number(definition?.targeting?.maxSizeAboveSource);
  const rank = token => CREATURE_SIZE_ORDER.indexOf(foundryTokenCreatureSize(token));
  const maxSize = definition?.targeting?.maxSize;
  const limits = [
    // 2024 Grapple and Shove: "The target must be no more than one size larger than you" (`targeting.maxSizeAboveSource`).
    [entry => Number.isFinite(above) && Boolean(sourceToken) && (rank(tokenOf(entry)) > rank(sourceToken) + above), ["WILDPATH.COMMON.TooLarge"]],
    // 2024 mounts: "a willing creature that is at least one size larger than you" (`targeting.minSizeAboveSource`).
    [entry => (definition?.targeting?.minSizeAboveSource != null) && Boolean(sourceToken)
      && (rank(tokenOf(entry)) < rank(sourceToken) + definition.targeting.minSizeAboveSource), ["WILDPATH.COMMON.TooSmall"]],
    // No target larger than `targeting.maxSize` (Telekinesis: "a Huge or smaller creature"), judged as its push judges it.
    [entry => maxSize && !pushable(foundryTokenCreatureSize(tokenOf(entry)), maxSize),
      ["WILDPATH.COMMON.TargetTooLarge", {size: globalThis.game?.i18n?.localize?.(`WILDPATH.SIZES.${maxSize}`) ?? maxSize}]],
    // A willing creature only (`targeting.notHostile`): none on the other side from its source.
    [entry => configuredTargeting?.notHostile && sourceToken && tokensHostile(sourceToken, tokenOf(entry), game), ["WILDPATH.COMMON.NotWilling"]],
    // One its user can't see, when its targeting asks that among the rest: said so.
    [entry => (definition?.targeting?.type !== "area") && [definition?.targeting?.eligible, ...(definition?.targeting?.eligible?.all ?? [])]
      .some(part => (part?.equals?.path === "seenBySource") && ineligibleTarget(part, tokenOf(entry), viewer)), ["WILDPATH.COMMON.NotSeen"]],
    // Only a creature its `targeting.eligible` admits (Dreadful Glare: one that sees the mummy); refused, nothing spent (Q127
    // default). An area leaves the others out instead (foundryActionArea).
    [entry => (definition?.targeting?.type !== "area") && ineligible(definition, tokenOf(entry), viewer),
      entry => eligibilityRefusal(definition.targeting.eligible, part => ineligibleTarget(part, tokenOf(entry), viewer))],
    // A compulsion's attack (`Compel` `attack: "nearest"`: a berserk golem) only at the nearest creature it can see, or at its anchor.
    ...["nearest", "anchor"].map(only => [entry => !unchecked && Boolean(definition?.attack) && compelledAttackBarred(sourceToken, tokenOf(entry), only),
      [(only === "nearest") ? "WILDPATH.REFUSAL.CompelledNearest" : "WILDPATH.REFUSAL.CompelledAnchor", {name: actor.name ?? ""}]]),
    // Another creature only (`targeting.notSelf`: Help aids someone else).
    [entry => definition?.targeting?.notSelf && (entry.actor === actor), ["WILDPATH.COMMON.NotSelf"]],
    // Only a creature with this condition from its source (`targeting.sourceCondition`: Reel pulls one Grappled by it).
    // A custom mark's slug (Phantasmal Force's) is no condition name to show, so its refusal names none.
    [entry => held && !markedBy(entry.actor, actor, held, game), WILDPATH.CONDITIONS[held]
      ? ["WILDPATH.COMMON.NotHeld", {condition: globalThis.game?.i18n?.localize?.(WILDPATH.CONDITIONS[held].name) ?? held}]
      : ["WILDPATH.COMMON.NotMarked"]]
  ];
  // An Action the authority runs on one creature picked from those it prepared (`targetChoice`: a used Action's "pick", a
  // Trigger's) leaves out one its limits or Charmed bar, as one behind Total Cover (above), rather than refusing the pick
  // for all of them; refused as for a click when none is left.
  if ( authorityAction && ["creatures", "around"].includes(definition?.targetChoice?.from) ) {
    const barred = entry => charms(entry.actor) || limits.some(([fails]) => fails(entry));
    if ( targetEntries.some(entry => !barred(entry)) ) for ( let index = targetEntries.length - 1; index >= 0; index-- ) {
      if ( barred(targetEntries[index]) ) { targetEntries.splice(index, 1); targets.splice(index, 1); }
    }
  }
  // The creatures its user chose: a throw's landing creatures are not (above), nor its user a reflection makes its target,
  // so its targeting's limits skip them.
  const chosenEntries = targetEntries.filter(entry => !entry.unchosen);
  // 2024 Total Cover: a creature behind it can't be targeted directly (an area's is left out of the area).
  if ( !seenByUser || ((definition?.targeting?.type !== "area") && targetEntries.some(entry => entry.cover === "total")) ) return refused("WILDPATH.COVER.TotalRefused");
  // A weapon that fires ammunition its character has none of (2024).
  if ( !unchecked && lacksAmmunition(actor, definition, action) ) return refused("WILDPATH.REFUSAL.NoAmmunition");
  // Two creatures on different planes (one Ethereal) can't target each other (an area leaves out those on another plane:
  // foundryActionArea), unless the Action reaches one its source holds there (heldThere, above).
  if ( !authorityAction && (definition?.targeting?.type !== "area")
    && chosenEntries.some(({actor: target}) => (target !== actor) && (planeOf(target) !== planeOf(actor)) && !heldThere(target)) ) {
    return refused("WILDPATH.REFUSAL.OtherPlane");
  }
  // A lasting area's bars (`bars.attacks`: Antilife Shell) keep its creature from aiming this Action across its edge; an
  // Action the authority runs is exempt, as for Forbid. shortcut: an area Action is not judged per creature it covers.
  const reachBar = (unchecked || !sourceToken || !definition || (targetingType === "area")) ? null
    : chosenEntries.map(entry => areaBarsReach(measured, tokenOf(entry), definition, {castLevel})).find(Boolean) ?? null;
  if ( reachBar ) return refused("WILDPATH.REFUSAL.AreaBarredReach", {name: reachBar.label ?? ""});
  if ( targetEntries.some(({actor: target}) => charms(target)) ) return refused("WILDPATH.REFUSAL.Charmed");
  // Unlinked Tokens of one base Actor share its id (and `actor:<id>`); such a key would resolve every one of
  // them to whichever was registered last. Drop it so lookups fall through to the Token-specific keys.
  for ( const key of ambiguousKeys ) {
    delete targetActors[key];
    delete targetSystems[key];
    delete targetProfiles[key];
  }

  const source = {
    actorId: actor.id ?? null,
    actorRef: actor.uuid ?? actorRef,
    uuid: actor.uuid ?? null,
    tokenId: sourceToken?.id ?? intent.source?.tokenId ?? intent.tokenId ?? null,
    tokenRef: sourceToken?.uuid ?? intent.source?.tokenRef ?? intent.tokenRef ?? null,
    // Its side, as its targets' are labelled (Careful Spell ticks the creatures on it).
    ...(sourceToken ? {disposition: foundryDispositionLabel(sourceToken.disposition)} : {}),
    // Its public name, as its targets' (publicTargetName): a reaction prompt says who did what.
    ...publicName(sourceToken)
  };

  const spatial = buildFoundryActionSpatialContext({sourceToken, measured, targetEntries, game, defenseKey});
  const failed = limits.find(([fails]) => chosenEntries.some(fails));
  if ( failed ) return refused(...((typeof failed[1] === "function") ? failed[1](chosenEntries.find(failed[0])) : failed[1]));
  // One that must be willing unless this holds of it (`targeting.willingUnless`): the pipeline asks its controller.
  const askWilling = definition?.targeting?.willingUnless ? targets.filter((_target, index) => {
    const entry = targetEntries[index];
    return !entry.unchosen && (entry.actor !== actor) && ineligibleTarget(definition.targeting.willingUnless, tokenOf(entry), sourceToken);
  }) : [];
  // An aimed push lands where its user clicked (Telekinesis), checked again here as the placement checked it.
  let aimedPush = null;
  if ( definition?.push?.choose && !authorityAction ) {
    if ( !intent.push?.point ) return refused("WILDPATH.PUSH.Place");
    const pushed = targetEntries[0] ? tokenOf(targetEntries[0]) : null;
    // A throw's was judged above, for the same creature and point.
    const landing = thrownLanding ?? pushLanding({token: pushed ?? null, sourceToken: measured ?? null, point: intent.push.point,
      push: definition.push, definition});
    if ( !landing.ok ) return refused(landing.key);
    aimedPush = {tokenId: pushed.id, ...landing.position};
  }
  // Trading places with its target (`swap`: Bait and Switch) is refused before anything is spent when either would land
  // overlapping a third creature or off the Scene (Q113 default), as the completed swap judges it again.
  const swapPartner = (definition?.swap && targetEntries[0]) ? tokenOf(targetEntries[0]) : null;
  const swapping = swapPartner ? swapLandings(sourceToken, swapPartner) : null;
  if ( swapping && !swapping.ok ) return refused(`WILDPATH.TELEPORT.${swapping.code}`);
  // A swap is a teleport for both creatures: refused when either would land across a teleport bar. Both move at once,
  // so an area attached to the other moves with it and is skipped (`along`).
  if ( swapping?.ok && swapBarred(sourceToken, swapPartner, swapping) ) return refused("WILDPATH.TELEPORT.Barred");
  if ( definition?.swapInitiative && targetEntries[0] && !initiativeSwap(sourceToken, tokenOf(targetEntries[0]), game) ) {
    return refused("WILDPATH.REFUSAL.SwapInitiative");
  }
  // What the attack's rules see of each target, worked out once.
  const seenBySource = new Map();
  const seenOf = entry => {
    if ( !seenBySource.has(entry) ) seenBySource.set(entry, attackContext(definition, spatial, entry, game, sourceToken, actor, {item: action, measured, viewer}));
    return seenBySource.get(entry);
  };
  // 2024: underwater, a weapon's attack beyond its normal range misses by itself, so it is refused before it costs anything.
  if ( underwaterContext(measured, definition).weaponUnderwater && targetEntries.some(entry => longRangeContext(definition,
    seenOf(entry).attack.distance ?? null).longRange) ) return refused("WILDPATH.REFUSAL.UnderwaterRange");
  const attackRollModeSourceList = definition?.attack ? [...foundryAttackRollModeSources({actor, action, definition, targetEntries, seenOf}),
    ...((untargeted === "unseen") ? ["disadvantage"] : [])] : null;
  const attackRollMode = attackRollModeSourceList ? combineRollModes(attackRollModeSourceList) : null;
  // Each target's own sources, for an Action whose hits each roll their own attack (Scorching Ray's rays), marking those an
  // attack uses up (attackSpentSource) so only one ray has them, read against the tags its completion will carry (its
  // configured definition and choices: Subtle Spell's dropped components, its Metamagic).
  // shortcut: no `slot` tag (its payment is not resolved yet); add it when a ray ending filters on a paid slot.
  const rays = Boolean(definition?.attack && definition.targeting?.repeatable);
  const spentTags = rays ? actionCompletedEvent({state: {actionDefinition: definition, configuration: configured}}).tags : [];
  const attackRollModeSourcesByTarget = rays
    ? Object.fromEntries(targetEntries.map((entry, index) => [targets[index].tokenId ?? targets[index].id,
      foundryAttackRollModeSources({actor, action, definition, targetEntries: [entry], seenOf})
        .map(source => ({mode: source?.mode ?? source, ...attackSpentSource(source, actor, entry.actor, spentTags)}))])) : null;
  // With no confirmed target its rays share their attacker's own (no Token id: instanceRollMode).
  if ( rays && untargeted ) attackRollModeSourcesByTarget[""] = attackRollModeSourceList
    .map(source => ({mode: source?.mode ?? source, ...attackSpentSource(source, actor, null, spentTags)}));
  const attackOutcomes = definition?.attack ? foundryAttackOutcomes({actor, action, definition, targets, targetEntries, seenOf}) : null;
  const attackBonuses = definition?.attack ? foundryAttackBonuses({actor, action, definition, targets, targetEntries, game, sourceToken: measured, seenOf}) : {};
  // Extra damage that depends on this attack (Sneak Attack: Advantage, or an ally beside the target) sees it. A target's
  // own (Hunter's Mark, Hex) counts on it alone; with several targets, each one's on that one (its refs), and the attacker's
  // own are read for each of them.
  // A die its effect adds to this attack sees it too (Inspiring Help's: an ally beside the target).
  // shortcut: with several targets the attacker's damage modifier, its weapon's replaced die and what its rules make of its
  // damage dice still read the first target's facts; upgrade by reading those per target when content needs it.
  const firstAttack = definition?.attack ? seenOf(targetEntries[0]) : null;
  const ownAttackContext = firstAttack ? {...firstAttack, attack: {...firstAttack.attack, rollMode: attackRollMode}} : {};
  // The creatures its damage counts twice or half on (`double`, `half`), each judged by its own facts, an attack's or not.
  const multipliers = (definition && !sourceless) ? targetEntries.map((entry, index) => [targets[index].tokenId ?? targets[index].id,
    damageMultiplier(actor, statisticsDefinition, {item: action, contextOf: () => seenOf(entry)})]).filter(([, times]) => times !== 1) : [];
  // ... and what its creature's rules make of one it would drop to 0 Hit Points (`leaves-one`, `no-last-stand`).
  const dropVerdicts = (definition && !sourceless) ? targetEntries.map((entry, index) => [targets[index].tokenId ?? targets[index].id,
    dropVerdict(actor, statisticsDefinition, {item: action, contextOf: () => seenOf(entry)})]).filter(([, verdict]) => verdict) : [];
  const statistics = definition?.attack ? actionCombatStatistics(actor, statisticsDefinition, {item: action,
    turn: combatTurnKey(actor, game), context: ownAttackContext,
    target: targetEntries.length === 1 ? targetEntries[0].actor : null,
    targets: targetEntries.length > 1 ? targetEntries.map((entry, index) => ({actor: entry.actor, refs: targetLookupRefs(targets[index]),
      context: seenOf(entry)})) : null})
    : combatStatistics;
  // Where its d20's number comes from, for its card and its prompt, each ray's reasons by its target.
  const recordOf = (target, sources) => attackRecord({actor, token: sourceToken, measured, target, sources, item: action, definition, statistic: statistics.attack?.statistic});
  const attackBreakdown = definition?.attack ? {...recordOf(targetEntries[0]?.actor, attackRollModeSourceList),
    ...(rays ? {reasonsByTarget: Object.fromEntries(targetEntries.map((entry, index) => [targets[index].tokenId ?? targets[index].id,
      recordOf(entry.actor, foundryAttackRollModeSources({actor, action, definition, targetEntries: [entry], seenOf})).reasons]))} : {})} : null;
  if ( untargeted && statistics.damage?.extraComponents ) {
    statistics.damage = {...statistics.damage, extraComponents: statistics.damage.extraComponents.filter(onEveryHit)};
  }
  // Resistance and Immunity its damage ignores, by its creature's rules and the Action's own.
  const ignored = sourceless ? null : ignoredDefenses(actor, {tags: definition?.tags ?? [], attack: definition?.attack, context: ownAttackContext, item: action});
  const healingStatistic = (definition?.healing?.length && !sourceless) ? actionCombatStatistics(actor, statisticsDefinition, {item: action,
    context: {castLevel: slotLevel}}).healing ?? null : null;
  // Damage it may deal its own creature (`sourceDamage`, or a choice adding it: Overchannel's backlash) is planned and
  // committed on it like a target's, and checks its Concentration.
  const ownEntry = (damagesSource(definition) && !targetEntries.some(entry => entry.actor === actor))
    ? {actor, hint: {tokenId: sourceToken?.id ?? null, sceneId: sourceToken?.parent?.id ?? null}} : null;
  if ( damagesSource(definition) ) {
    for ( const key of uniqueStrings([actor.uuid, ...targetControllerKeys(actor, ownEntry?.hint ?? {}, game)]) ) {
      targetActors[key] ??= actor;
      targetSystems[key] ??= actorSystem;
      const profile = targetProfiles[key] ? null : actor.getDamageProfile?.({token: sourceToken}) ?? null;
      if ( profile ) targetProfiles[key] = clonePlainData(profile, "source.damageProfile");
    }
  }
  // What it concentrates on now, by cast (one, unless its rules let it keep more), what a new one ends, and the cast this
  // Action's effects are of (null for a creature that keeps one).
  const starts = startsConcentration(definition);
  const heldCasts = (starts || startsConcentration({...definition, metadata: null})) ? concentrationGroups(sustainedEffects(actor, game)) : [];
  const limit = starts ? concentrationLimit(actor) : 1;
  const endsConcentration = !starts ? [] : endedByNew(heldCasts, limit,
    configured?.choices?.find(choice => choice.id === ENDS_CONCENTRATION_CHOICE)?.value?.slice?.(ENDS_CAST_PREFIX.length) ?? null)
    .flatMap(({entries}) => entries.map(({effect}) => effect.uuid));
  const cast = parentArea ? game?.scenes?.get?.(parentArea.sceneId)?.regions?.get?.(parentArea.regionId)?.flags?.wildpath?.area?.concentrationCast ?? null
    : castFor({held: heldCasts, limit, starts, spell: spellKey(action) ?? spellKey(item) ?? action?.id ?? definition?.id});
  const concentration = foundryConcentrationContext({targetEntries: ownEntry ? [...targetEntries, ownEntry] : targetEntries, game,
    scene: sourceToken?.parent ?? null, sourceToken, starting: (damagesSource(definition) && starts) ? actor : null, cast, ending: endsConcentration,
    offers: (saver, saverToken) => concentrationOffer(saver, saverToken, game, {payers, spentTags: chosenTags ?? [],
      register})});
  addConcentrationHolders(targetActors, concentration);
  if ( controller.actor ) targetActors[controller.actor.uuid] = controller.actor;
  // Its check as configured (an Escape's chosen hold), whose skill its numbers and offers are for.
  const ownCheck = configured?.effectiveDefinition?.check ?? definition?.check ?? null;
  // An attack turns a neutral attacker hostile to its targets' sides, and a neutral target to its attacker's (Q47): its own
  // reads see that from the start (Q110 (b) default: its very first attack counts), and the GM records it once it completes.
  const turns = definition?.attack ? hostileTurns(sourceToken, targetEntries.map(tokenOf), game) : [];
  // A contest's other side: the creature it names (`by`: a hold's grappler), else the Action's one target.
  const contestBy = ownCheck?.contest?.by ? await resolveFoundryDocumentRef(ownCheck.contest.by, {game, kind: "actor"}) : null;
  const contestToken = contestBy ? (contestBy.token ?? [...(sourceToken?.parent?.tokens ?? [])].find(token => token.actor === contestBy) ?? null)
    : (targetEntries.length === 1) ? tokenOf(targetEntries[0]) : null;
  const contestActor = contestBy ?? (ownCheck?.contest ? targetEntries[0]?.actor : null) ?? null;
  const ownRoll = ownRollInput({definition, check: ownCheck, actor, actorSystem, item: action, sourceToken, context: ownAttackContext, turns,
    targets: targetEntries.map(entry => ({actor: entry.actor, token: tokenOf(entry)})), contestant: contestActor ? {actor: contestActor, token: contestToken} : null,
    spentTags: chosenTags ?? [], payers, register, game});
  // Its own reward for dropping a creature (Dark One's Blessing) is committed on it, its uuid its key.
  const onReduce = (definition?.damage?.length && !sourceless) ? reducedToZeroFor(actor, actorSystem) : null;
  if ( onReduce ) targetActors[actor.uuid] ??= actor;
  // And for healing another creature with a spell slot (Blessed Healer).
  const onHeal = (definition?.healing?.length && definition.tags?.includes("spell")) ? healedOthersFor(actor, actorSystem, slotLevel)
    : null;
  if ( onHeal ) targetActors[actor.uuid] ??= actor;
  // Shared healing (Find Steed's Life Bond): a summoned creature near its summoner regains what the Action heals the
  // summoner, when the Action fits its rule (`sharedHealingRule`: tags, cast level, range).
  const tags = definition?.tags ?? [];
  const bondedSteeds = (healed, token) => [...(token?.parent?.tokens ?? [])].filter(steed => {
    if ( !steed.actor || (summonerUuid(steed) !== healed.uuid) ) return false;
    const rule = sharedHealingRule(steed.actor);
    return rule && rule.tagsAll.every(tag => tags.includes(tag)) && ((Number(castLevel) || 0) >= rule.minimumCastLevel)
      && ((allyDistance(token, steed) ?? Infinity) <= rule.range);
  })
    .map(steed => {
      targetActors[steed.actor.uuid] ??= steed.actor;
      return {casterTokenId: token.id, sourceRef: steed.actor.uuid, actorSystem: foundryActorSystemSnapshot(steed.actor),
        target: {id: steed.actor.id, actorId: steed.actor.id, actorRef: steed.actor.uuid, uuid: steed.actor.uuid, tokenId: steed.id,
          name: steed.name}};
    });
  // Healing it gives its own creature (a healing entry's `appliesTo: "source"`: Vampiric Touch's) is committed on it, and
  // shared with its own bonded steeds too.
  if ( healsSource(definition) ) targetActors[actor.uuid] ??= actor;
  // An effect row on its own creature is committed on it, and its predicate reads that creature's statuses (effectEntrySkip):
  // its entry has the scene-less Token ref conditionEffectTargetsForRequest makes of the source, or without a Token its Actor's.
  if ( normalizeArray(definition?.effects).some(effect => effect?.appliesTo === "source") ) {
    for ( const key of [actor.uuid, sourceToken?.id ? tokenRef(sourceToken.id) : `actor:${actor.id}`] ) targetActors[key] ??= actor;
  }
  const lifeBonds = definition?.healing?.length
    ? [...targetEntries.flatMap(({actor: healed, hint}) => bondedSteeds(healed, targetTokenFor(healed, hint, game))),
      ...((healsSource(definition) && !targetEntries.some(entry => entry.actor === actor)) ? bondedSteeds(actor, sourceToken) : [])] : [];
  for ( const payer of offerPayers ) targetActors[payer.uuid] ??= payer;
  // Reactors on the Scene (Trigger RuleElements on Action events) and the acting creature they may answer.
  const scene = sourceToken?.parent ?? null;
  const reactions = scene ? foundryActionReactionServices({game, scene, token: sourceToken, prepareSave: preparedSaveInput,
    casting: castsWithSlot(configured?.selectedPaymentPlan, configured?.effectiveDefinition?.tags),
    supplied: game?.wildpath?.reactionServices?.({intent, scene, token: sourceToken, resolutionKind: "action", turned: turns, sourceless}) ?? {}}) : null;
  for ( const [key, document] of Object.entries(reactions?.actorDocuments ?? {}) ) {
    if ( targetActors[key] && (targetActors[key] !== document) ) delete targetActors[key];
    else targetActors[key] = document;
  }
  // An automatic Action's count is of the creatures it was given (runAuthorityAction); one left out above (behind Total
  // Cover, on another plane) leaves that count with it, so the others are still reached rather than none.
  const counted = authorityAction?.system?.definition?.targeting;
  const given = (authorityAction && (counted?.count === declaredTargets.length) && !counted.refinementPolicy
    && (targetEntries.length < declaredTargets.length)) ? {...authorityAction, system: {...authorityAction.system,
      definition: {...authorityAction.system.definition, targeting: {...counted, count: targetEntries.length}}}} : action;

  return {
    ok: true,
    options: {
      actor,
      actorSystem,
      action: given,
      source,
      targets,
      targetActors,
      // A throw's landing creatures (above) join its one chosen target, as a reflection's user does: its count is all of
      // them, none for its user to pick.
      // A GM-hidden creature is never offered to a player's choice among them ("each creature of your choice in" an area,
      // `refinementPolicy`); left unoffered, it stays chosen while the count has room (spareUndisclosed).
      targeting: spatial?.targetFootprints.length ? {candidates: spatial.targetFootprints.map(footprint => ((footprint?.metadata?.foundry?.hidden
        && actor?.hasPlayerOwner) ? {...footprint, undisclosed: true} : footprint)), ...((landingIds.size || reflected.length)
        ? {refinementPolicy: {minSelections: targets.length, maxSelections: targets.length}} : {}),
        // How many of its hits the user aimed at each (Magic Missile's darts), which the targeting stage checks add up.
        ...((!authorityAction && chosenTargets.some(ref => Number.isInteger(ref?.count)))
          ? {shares: Object.fromEntries(chosenTargets.map(ref => [ref.tokenId, ref.count]))} : {})} : null,
      context: {
        ...(spatial ? {spatial: spatial.context} : {}),
        ...(coverByTarget.length ? {cover: coverByTarget} : {}),
        ...(unaffected.length ? {unaffected} : {}),
        // Its save DC for its table to roll against, a player's creature's alone. Aimed at a lasting area, that area's name
        // instead, unless only the GM sees it.
        ...(untargeted ? {untargeted: {dc: (definition.save && actor.hasPlayerOwner && !aimedArea) ? actionNumbers(actor, definition, action).dc : null,
          ...((aimedArea && !areaHiddenFromPlayers(aimedArea)) ? {area: aimedArea.flag.label} : {})}} : {}),
        ...(askWilling.length ? {askWilling: askWilling.map(target => ({...target}))} : {}),
        ...(reflected.length ? {reflected} : {}),
        // Its area's placement (sanitized and range-checked), which action.declared reports (`toArea`, wave E B14).
        ...(((definition?.targeting?.type === "area") && normalizeArray(intent.area?.points).length)
          ? {areaPoints: clonePlainData(intent.area.points, "area.points")} : {}),
        ...(typeof intent.messageMode === "string" ? {messageMode: intent.messageMode} : {}),
        // Whom it drops is knocked out (the dying adapter's afterResolution).
        ...(knockOut ? {knockOut} : {}),
        // ... or by the melee attacks of the Actions it uses (useDrawnActions), not by its own damage.
        ...((knockOutAsked && !knockOut) ? {knockOutUses: true} : {}),
        // Its Hit Die outcomes, for the healing it pays with Hit Point Dice (Potion of Vitality, Periapt of Wound Closure).
        ...hitDieContext(actor?.hitDieOutcomes?.())
      },
      ...(statistics.damage ? {damage: {...statistics.damage, ...damageRecord(actor, sourceToken, statistics.damageStatistic)}} : {}),
      ...((healingStatistic || Object.keys(maximumByTarget).length) ? {healing: {...healingStatistic,
        ...(Object.keys(maximumByTarget).length ? {maximumByTarget} : {})}} : {}),
      ...((statistics.attack || attackRollMode) ? {attack: {...(statistics.attack ?? {}),
        ...(attackRollMode ? {rollMode: attackRollMode, rollModeSources: attackRollModeSourceList} : {}),
        ...(attackRollModeSourcesByTarget ? {rollModeSourcesByTarget: attackRollModeSourcesByTarget} : {}),
        ...(attackBreakdown ? {breakdown: attackBreakdown} : {}),
        ...ownRoll.attack,
        ...(attackOutcomes ? {outcomesByTarget: attackOutcomes} : {}),
        ...attackBonuses}} : {}),
      ...(saveInput.rollModesByTarget ? {save: {...saveInput,
        // Its creature's bonus to its spells' save DC (Innate Sorcery's +1, a Robe of the Archmagi's +2: `dc.spell`).
        ...(spellDcBonus ? {dcBonus: spellDcBonus} : {})}} : {}),
      // That bonus to the save DCs its effect rows carry too (Searing Smite's Seared, Dragon's Breath's Exhale).
      ...effectDcBonuses(actor, definition, action),
      ...(ownRoll.check ? {check: ownRoll.check} : {}),
      ...(definition?.summon && Array.isArray(intent.summon?.points) ? {summonPoints: intent.summon.points.slice(0, 20)
        .map(point => ({x: Number(point?.x), y: Number(point?.y)}))
        .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y))} : {}),
      // Rules consume plain effective snapshots; commit retains the exact live (possibly synthetic) Actors.
      durability: {targetSystems, ...(multipliers.length ? {multipliersByTarget: Object.fromEntries(multipliers)} : {}),
        ...(dropVerdicts.length ? {dropVerdictsByTarget: Object.fromEntries(dropVerdicts)} : {}), ...(Object.keys(targetProfiles).length ? {adjustmentProfiles: targetProfiles} : {}),
        ...(ignored ? {adjustments: ignored} : {}),
        ...(Object.keys(zeroHpByTarget).length ? {zeroHpByTarget} : {}),
        ...(Object.keys(deathWardsByTarget).length ? {deathWardsByTarget} : {}),
        ...(onReduce ? {onReduce: {...onReduce, hostileKeys}} : {}), ...(onHeal ? {onHeal} : {}), ...(lifeBonds.length ? {lifeBonds} : {})},
      configuration: clonePlainData(intent.configuration ?? null, "intent.configuration"),
      // Boon of Spell Recall: its d4 for a spell's slot (the pipeline judges which payments roll).
      ...(slotRecallFor(actor) ? {slotRecall: slotRecallFor(actor)} : {}),
      ...(concentration ? {concentration: concentration.input} : {}),
      ...(area.persistentArea ? {persistentArea: area.persistentArea} : {}),
      // Where its area lay, each placement's fields and heights, on whose Level: what a lasting area there is ended by (areas.reach).
      ...(area.footprints ? {areaFootprints: {sceneId: sourceToken.parent.id, level: area.level, footprints: area.footprints}} : {}),
      // The lasting area whose trigger runs it, as it stands now (an authority Action's only): its push out, fall and opens.
      ...((authorityAction && parentArea) ? {parentArea: parentAreaOf(game?.scenes?.get?.(parentArea.sceneId), parentArea.regionId)} : {}),
      // The Item it runs for (an authority Action's only: a Trigger's owner, a used Action Item): where its item rows'
      // `granting` Item is looked for (applyItemOutcomes).
      ...((authorityAction && item) ? {item} : {}),
      ...(areaMove ? {areaMove: areaMove.move} : {}),
      ...(landing?.ok ? {teleport: {sceneId: sourceToken.parent.id, tokenId: sourceToken.id, ...landing.position}} : {}),
      ...(aimedPush ? {pushTo: aimedPush} : {}),
      // Whose space it was used from, which its push goes away from or toward.
      ...(origin ? {actedFrom: {tokenId: origin.id}} : {}),
      ...(dispelArea ? {dispelArea: {sceneId: sourceToken.parent.id, regionId: dispelArea.region.id}} : {}),
      ...(aimedArea ? {aimedArea: {sceneId: sourceToken.parent.id, regionId: aimedArea.region.id}} : {}),
      ...(dispelObject ? {dispelObject: {effectUuid: dispelObject.effect.uuid}} : {}),
      // A new concentration ends the caster's earlier one once it completes: what it sustains now, by uuid.
      ...(starts ? {endsConcentration} : {}),
      ...(cast ? {concentrationCast: cast} : {}),
      ...(controller.actor ? {controller: {actorRef: controller.actor.uuid, actorSystem: controllerSystem}} : {}),
      persistencePort
    },
    requestContext: {
      sourceControllerUserIds: ownerUserIdsForDocument(actor, {game}),
      targetControllerUserIdsByTargetRef: Object.fromEntries(targetEntries.flatMap(({actor: targetActor, hint}) => {
        const owners = ownerUserIdsForDocument(targetActor, {game});
        return targetControllerKeys(targetActor, hint, game).map(key => [key, owners]);
      }))
    },
    // Damage and healing are planned on fresh snapshots of these Actors (a resolution may wait on a prompt).
    services: {...(reactions?.services ?? {}), targetActors, snapshotActor: foundryActorSystemSnapshot,
      damageProfileOf: actor => {
        const entry = targetEntries.find(candidate => candidate.actor === actor);
        return clonePlainData(actor.getDamageProfile?.({token: entry ? targetTokenFor(actor, entry.hint, game) : null}) ?? null,
          "target.damageProfile");
      },
      // What keeps a target up, read again as its damage is planned: a reaction to this Action may have used it up.
      zeroHpOf: (tokenId, against) => {
        const held = scene?.tokens?.get?.(tokenId)?.actor ?? null;
        return held ? zeroHpAgainst(held, foundryActorSystemSnapshot(held), against, payer => { targetActors[payer.uuid] ??= payer; }) : null;
      },
      // Its save (a reaction's own, by its reaction services) prepared again as its options made it (`set-save`: its own modes
      // and outcomes), over what was prepared from the Action as written.
      configuredSave: ({state, definition: configuredDefinition}) => {
        if ( state.parentId ) {
          const own = reactions?.services?.reactions?.configuredSave?.({state, definition: configuredDefinition});
          return own ? {...UNPREPARED_SAVE, ...own} : null;
        }
        if ( !savers.size ) return null;
        const save = {...UNPREPARED_SAVE};
        for ( const [key, saver] of savers ) {
          saver.definition = configuredDefinition;
          prepareSaver(save, key, saver);
        }
        return save;
      },
      redirectCandidates: options => redirectCandidates(scene, game, targetActors, {...options, turns}),
      situationChange: (key, situations, {skill=null}={}) => situationChange((key === "check")
        ? held => actionCheckInput(actor, {...ownCheck, ...(skill ? checkPick(skill) : {})}, sourceToken, held, tags)
        : (key === "contest") ? held => actionCheckInput(contestActor, checkPick(skill), contestToken, held) : situational[key], situations),
      // Read as the draw rolls, after this Action passed the one-Action guard, which waits for an earlier Action's
      // follow-ups (afterCompleted), so its draw's record is written.
      drawnThisTurn: id => drawnThisTurn(actor, id, game)}
  };
}

/**
 * The creatures on `scene` a reaction may move damage to (Cloud Rune, Protective Bond): the Tokens named (`tokenIds`), or
 * those redirectTokens finds around the Token `around` (within `range`, not `exclude`, hidden or dead; `notHostile`,
 * `notAllied`, `eligible`: a redirect's or a pick's own limits, Q47). Each is a damage target with what planning
 * needs (its snapshot, resistances and 0-HP rescue, under the keys it is committed by), and is committed on like a target.
 * Also a reaction's target picked as it is used (`targetChoice`: Potent Spellcasting). `coverFrom: {tokenId, tags}`: an
 * attack moved with its roll, so each one's AC has its cover from that attacker (Q114 default; `tags`, the attack's, for
 * cover its rules ignore), and one with Total cover from it is not offered.
 */
export function redirectCandidates(scene, game, targetActors, {tokenIds=null, around=null, viewer=null, range=5, exclude=[],
  notHostile=false, notAllied=false, eligible=null, turns=[], coverFrom=null}={}) {
  const tokens = scene?.tokens ? [...(scene.tokens.values?.() ?? scene.tokens)] : [];
  const attacker = coverFrom?.tokenId ? tokens.find(token => token.id === coverFrom.tokenId) ?? null : null;
  // shortcut: the attack's own Item `cover.ignored` is not read (no shipped attack has one); pass its Item when one does.
  const coverOf = token => (attacker ? actionCover({definition: {tags: coverFrom.tags ?? [], attack: {}},
    sourceToken: attacker, targetToken: token}) : "none");
  const grid = scene ? createFoundryV14TacticalGridAdapter({scene}) : null;
  const footprintOf = token => { const result = grid?.tokenToSpace(token); return result?.ok ? result.footprint : null; };
  return (tokenIds ? tokens.filter(token => token.actor && tokenIds.includes(token.id)
    && !ineligibleTarget(eligible, token, tokens.find(own => own.id === viewer) ?? token))
    : redirectTokens(scene, {around, viewer, range, exclude, notHostile, notAllied, eligible, turns}))
    .flatMap(token => {
      const actor = token.actor;
      // One with Total cover from the attacker could not have been its target (the attack path refuses it).
      const cover = coverOf(token);
      if ( cover === "total" ) return [];
      let actorSystem;
      try { actorSystem = foundryActorSystemSnapshot(actor); } catch { return []; }
      const keys = targetControllerKeys(actor, {tokenId: token.id, sceneId: scene.id}, game);
      for ( const key of keys ) targetActors[key] ??= actor;
      const ac = Number(resolveActorDefense(actor, "ac", {tags: coverFrom?.tags ?? [],
        context: {...sunlightContext(token), ...environmentContext(token)}})?.value ?? NaN);
      return [{target: {id: actor.id ?? null, actorId: actor.id ?? null, actorRef: actor.uuid ?? null, uuid: actor.uuid ?? null,
        tokenId: token.id, name: token.name ?? actor.name ?? ""}, keys, actorSystem,
      // Its AC, for an attack that becomes its (Cloud Rune: "using the same roll").
      ac: Number.isFinite(ac) ? ac + (COVER_BONUS[cover] ?? 0) : null,
      // Where it stands, for a reaction that makes it its target (`targetChoice`) to measure its range.
      footprint: clonePlainData(footprintOf(token), "redirect.footprint"),
      profile: clonePlainData(actor.getDamageProfile?.({token}) ?? null, "redirect.damageProfile"), zeroHp: zeroHpFor(actor, actorSystem,
        {register: payer => { targetActors[payer.uuid] ??= payer; }}), deathWard: zeroHpFor(actor, actorSystem, {instantDeath: true})}];
    });
}

/**
 * What an Action with `ends` ends on its targets once it completes (Remove Curse: effects tagged "curse"; `contagions`:
 * magical contagions, an Elixir of Health; `statuses`: each whole effect giving one, Guarded Mind's; Dispel Magic:
 * spells up to the level it was cast at). For a spell above that level its caster makes an ability check with its
 * spellcasting ability, DC 10 + that spell's level (2024 Dispel Magic), rolled as a sheet check (its bonuses, the
 * table's dice policy), and the spell ends on a success; the GM is told which ended and which stayed. Returns the ids it
 * deleted, by target. A lasting spell area chosen in its place (`options.dispelArea`) ends the same way, by the level
 * it was cast at, through `endArea` (a summon carrying it dismissed with its spell, Q31); so does a creature a lasting
 * spell summoned (its summon flag's `castLevel`), targeted itself, through `endSummon` (its whole cast dismissed, Q99 (f)).
 * `summons: true` dismisses any summoned creature it targets, that Token alone, through `dismissSummon` (a broom rendered
 * inanimate; with `fromSource`, only its own user's); on itself (`targeting.type: "self"`), every creature its user summoned.
 * `control: "hostile"` leaves those same creatures where they stand, no one's and turned on their summoner (`turnSummons`).
 * `ownAreas` ends its user's own lasting areas, whatever it targets (all with true, else those of the Actions with one of
 * its tags), through `endOwnAreas`; with `on`, only when some target's save had that outcome.
 * `instead` leaves the effects it picks: they repeat their own save now, through `repeatSaves` (not awaited: it may wait
 * on a prompt), or last longer (`addTime`).
 * `summonedBy` keeps either to the creatures an Action with one of those tags summoned (the summon flag's `tags`: `id:<action id>`).
 */
export async function endEffectsOnTargets({options, state}={}, {fromUuid=globalThis.fromUuid, game=globalThis.game,
  endArea=region => region.delete(), endOwnAreas=null, endSummon=null, dismissSummon=null, turnSummons=null, repeatSaves=null}={}) {
  const ends = state?.actionDefinition?.ends;
  if ( !ends ) return {};
  const tags = new Set(ends.tags ?? []);
  const statuses = new Set(ends.statuses ?? []);
  const calledBy = token => !ends.summonedBy || (token?.flags?.wildpath?.summon?.tags ?? []).some(tag => ends.summonedBy.includes(tag));
  const limit = ends.spells === "slot" ? Number(state.configuration?.castingLevel ?? state.actionDefinition?.metadata?.spellLevel)
    : Number(ends.spells);
  const source = await fromUuid?.(String(state.source?.tokenRef ?? ""));
  const scene = source?.parent ?? null;
  // Used on its user itself; a Trigger's Action on its own creature (no uuid) is resolved as a single target's (runAuthorityAction).
  const targeting = state.actionDefinition.targeting?.type;
  const onItself = token => Boolean(source?.actor?.uuid) && (token?.id === source.id)
    && ((targeting === "self") || ((targeting === "single") && !options?.action?.uuid));
  const ownSummons = () => [...scene.tokens].filter(other => (summonerUuid(other) === source.actor.uuid) && calledBy(other));
  const ended = {};
  const beyond = [];
  // What it ended, by name, for the line everyone sees: "Haste (Ogre)"; a hidden creature unnamed.
  const endedNames = [];
  const dismissed = token => { ended[token.uuid] = [token.id]; endedNames.push(token.hidden ? null : token.name); };
  // Its caster's check for a spell above the level it was cast at: DC 10 + that spell's level.
  const caster = options?.actor ?? null;
  const ability = caster?.system?.spellcasting?.ability || null;
  const check = async entry => {
    const total = (ability && (typeof caster?.rollTest === "function"))
      ? countedRollTotal(await caster.rollTest({ability, token: source, judged: true})) : null;
    entry.total = total;
    entry.ended = (total != null) && (total >= (10 + entry.level));
    return entry.ended;
  };
  // One spell judged alone (an area, a summon, an object's): within the level it ends; above it, on its caster's check.
  const dispels = async entry => {
    const within = Number.isFinite(limit) && (entry.level <= limit);
    if ( !within ) beyond.push(entry);
    return within || await check(entry);
  };
  // `on`: only the targets whose save had that outcome (Earthquake's failed saves).
  const targets = outcomeTargets(state, state.actionDefinition, ends.on);
  for ( const target of targets ) {
    const token = scene?.tokens?.get?.(String(target?.tokenId ?? ""));
    // A creature a lasting spell summoned is that spell: ending it dismisses the creatures it brought.
    const summoned = Number(token?.flags?.wildpath?.summon?.castLevel ?? NaN);
    // `fromSource`: only a creature its own user summoned.
    const ownSummon = calledBy(token) && (!ends.fromSource || (Boolean(source?.actor?.uuid) && (summonerUuid(token) === source.actor.uuid)));
    if ( (ends.control === "hostile") && turnSummons ) {
      const turned = (ownSummon && summonerUuid(token)) ? [token] : onItself(token) ? ownSummons() : [];
      if ( turned.length ) await turnSummons(scene, turned.map(other => other.id));
    }
    if ( (ends.summons === true) && dismissSummon && ownSummon && summonerUuid(token) ) {
      await dismissSummon(scene, [token.id]);
      dismissed(token);
      continue;
    }
    // Used on its user itself ("dismiss your summons"): every creature it summoned here.
    if ( (ends.summons === true) && dismissSummon && onItself(token) ) {
      const summons = ownSummons();
      if ( summons.length ) await dismissSummon(scene, summons.map(other => other.id));
      summons.forEach(dismissed);
    }
    if ( endSummon && ownSummon && !ends.instead && Number.isFinite(limit) && Number.isFinite(summoned)
      && await dispels({effect: {name: token.name}, level: summoned}) ) {
      await endSummon(scene, [token.id]);
      dismissed(token);
      continue;
    }
    // Its own user, using it without a Token on the scene.
    const actor = token?.actor ?? ((!target?.tokenId && caster?.id && (target?.actorId === caster.id)) ? caster : null);
    if ( !actor?.effects ) continue;
    // `fromSource`: only what its own user gave this creature (a holder letting go); each group is still ended whole.
    const own = ends.fromSource ? new Set(effectsFrom(actor, source?.actor ?? ((actor === caster) ? caster : null), game, {disabled: true}).map(effect => effect.id)) : null;
    const effects = [...actor.effects].filter(effect => !own || own.has(effect.id));
    const ids = [];
    for ( const effect of effects ) {
      const metadata = effect.flags?.wildpath?.conditionEffect?.metadata ?? {};
      const level = Number(metadata.spellLevel);
      // A magical contagion's effect names it (`metadata.contagion`, helpers/contagions.mjs), or is an affliction tagged one.
      if ( (metadata.tags ?? []).some(tag => tags.has(tag))
        || (ends.contagions && (metadata.contagion || (metadata.affliction && metadata.tags?.includes("contagion")))) ) ids.push(effect.id);
      else if ( Number.isFinite(limit) && Number.isFinite(level) ) {
        if ( level <= limit ) ids.push(effect.id);
        // Its caster's check is to end a spell: `instead` picks only those within the level.
        else if ( !ends.instead ) beyond.push({actor, effect, level});
      }
    }
    // `statuses`: each effect giving one of them, or given by the Action of that id, with every other effect its use gave from the same source (its effect
    // group: Hypnotic Pattern's Incapacitated beside its Charmed); a status toggled by hand has no group but itself.
    // One this very use has just given stays: a mode set anew ends the mode before it.
    const earlier = effect => !state.id || !(effect.flags?.wildpath?.conditionEffect?.metadata?.resolutionIds ?? []).includes(state.id);
    const groups = new Set(effects.filter(effect => earlier(effect) && effectMarks(effect).some(mark => statuses.has(mark)))
      .map(effectGroupKey));
    for ( const effect of actor.effects ) if ( earlier(effect) && groups.has(effectGroupKey(effect)) && !ids.includes(effect.id) ) ids.push(effect.id);
    // Above the level it was cast at: its caster's check for each.
    for ( const entry of beyond.filter(entry => entry.actor === actor) ) if ( await check(entry) ) ids.push(entry.effect.id);
    if ( ends.instead ) {
      if ( !ids.length ) continue;
      const updates = ends.instead.addTime ? ids.map(id => lengthened([...actor.effects].find(effect => effect.id === id), ends.instead.addTime)).filter(Boolean) : [];
      if ( updates.length ) await actor.updateEmbeddedDocuments("ActiveEffect", updates);
      if ( ends.instead.repeatSave ) void repeatSaves?.(actor, token, ids);
      continue;
    }
    // Gear a curse holds to its creature lets go; what its own user gave another creature is no gear of it.
    const freed = ends.fromSource ? [] : freedItems(actor, tags);
    for ( const {item} of freed ) {
      endedNames.push(token?.hidden ? shownName(item) : `${shownName(item)} (${token?.name ?? actor.name})`);
    }
    for ( const effect of actor.effects ) if ( ids.includes(effect.id) ) endedNames.push(token?.hidden ? effect.name : `${effect.name} (${token?.name ?? actor.name})`);
    if ( ids.length ) await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
    // After its effects: unattuning ends those that last with the Item (`itemGone`), which must not go twice.
    for ( const {item, changes} of freed ) await item.update(changes);
    ended[actor.uuid] = ids;
    // `enchantments`: the Item bindings with those keys this creature made, wherever their Items are, as an ending (its
    // spell over: Magic Jar's container is a container no more).
    for ( const key of ends.enchantments ?? [] ) for ( const {effect} of enchantmentsOf(game, key, actor.uuid) ) await effect.delete();
  }
  if ( ends.ownAreas && endOwnAreas && (!ends.on || targets.length) ) {
    endedNames.push(...new Set(await endOwnAreas(source?.actor ?? caster, Array.isArray(ends.ownAreas) ? ends.ownAreas : null)));
  }
  // shortcut: `fromSource` does not limit a chosen area or object (`areas: true`); upgrade when an Action pairs the two.
  const regions = options?.dispelArea ? game?.scenes?.get?.(options.dispelArea.sceneId)?.regions : null;
  const chosen = regions?.get?.(options.dispelArea.regionId) ?? null;
  // What an opened section left (`parentRegionId`: Frigid Air) is its wall's spell: the wall is judged, ended and named.
  const region = regions?.get?.(chosen?.flags?.wildpath?.area?.parentRegionId ?? "") ?? chosen;
  const area = region?.flags?.wildpath?.area ?? null;
  // No cast level (an area of no spell, or `dispellable: false`): nothing to dispel; Number(null) would read it as level 0.
  if ( area && (area.castLevel != null) && Number.isFinite(Number(area.castLevel)) && await dispels({effect: {name: area.label}, level: Number(area.castLevel)}) ) {
    await endArea(region);
    ended[region.uuid] = [region.id];
    endedNames.push(area.label);
  }
  // A spell on an object (an enchanted Item, 2024 RAW): the same, by the level it was cast at.
  const enchantment = options?.dispelObject ? await fromUuid?.(String(options.dispelObject.effectUuid)) : null;
  const objectLevel = Number(enchantment?.flags?.wildpath?.enchantment?.spellLevel);
  if ( enchantment && Number.isFinite(objectLevel) ) {
    const entry = {effect: {name: `${enchantment.name ?? ""} (${shownName(enchantment.parent)})`}, level: objectLevel};
    if ( await dispels(entry) ) {
      await enchantment.delete();
      ended[enchantment.uuid] = [enchantment.id];
      endedNames.push(entry.effect.name);
    }
  }
  const line = entry => game?.i18n?.format?.(entry.ended ? "WILDPATH.NOTIFY.DispelEnded" : "WILDPATH.NOTIFY.DispelStayed",
    {name: entry.effect.name ?? "", level: entry.level, dc: 10 + entry.level, total: entry.total ?? "-"}) ?? entry.effect.name;
  // Everyone sees what it ended, as its card would (the card is posted before this runs).
  const action = state.actionDefinition?.label ?? options?.action?.name ?? "";
  if ( endedNames.filter(Boolean).length ) await globalThis.ChatMessage?.create?.({speaker: {alias: options?.actor?.name ?? ""},
    content: `<p>${escape(game?.i18n?.format?.("WILDPATH.NOTIFY.EndedEffects", {action, list: endedNames.filter(Boolean).join(", ")})
      ?? `${action}: ${endedNames.join(", ")}`)}</p>`});
  if ( beyond.length ) await globalThis.ChatMessage?.create?.({content: beyond.map(entry => `<p>${escape(line(entry))}</p>`).join(""),
    whisper: game?.users?.filter?.(user => user.isGM)?.map?.(user => user.id) ?? []});
  return ended;
}

/**
 * The update that makes an effect last `time` longer from when it began, or null for one with no counted length (or one
 * counted in single turns). In its own unit where that stays whole, else in seconds.
 */
function lengthened(effect, time) {
  const {value, units} = effect._source?.duration ?? effect.duration ?? {};
  const unit = (units === "turns") ? 0 : durationSeconds({value: 1, units});
  if ( !unit || !Number.isFinite(value) ) return null;
  const more = durationSeconds(time) / unit;
  return {_id: effect.id, duration: Number.isInteger(more) ? {value: value + more, units} : {value: (value + more) * unit, units: "seconds"}};
}

/** Text as it reads in a chat card's HTML. */
const escape = value => String(value ?? "").replace(/[&<>"]/gu, character => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"})[character]);

/** The Action, Bonus Action or Reaction each economy capability spends (a counted resource stores what was spent). */
const WASTED_RESOURCES = Object.freeze({"action": "action", "bonus-action": "bonus", "reaction": "reaction"});

/**
 * An Action the GM cancelled, or another GM's login did, leaves one line in chat, for the GMs and the user who started
 * it, so the table sees why it stopped. It names no target and no result: nothing of it was applied.
 */
export async function noteCancelledByGM({options, state, initiatorUserId=null}={}, {game=globalThis.game}={}) {
  const message = (state?.warnings ?? []).map(warning => CANCELLED_MESSAGES[warning?.code]).find(entry => entry?.chat);
  if ( !message ) return null;
  const name = state.actionDefinition?.label ?? options?.action?.name ?? "";
  const whisper = [...new Set([...(game?.users ?? [])].filter(user => user.isGM).map(user => user.id).concat(initiatorUserId ?? []))]
    .filter(Boolean);
  return globalThis.ChatMessage?.create?.({speaker: {alias: options?.actor?.name ?? ""}, whisper,
    content: `<p>${escape(game?.i18n?.format?.(message.chat, {action: name}) ?? `${name}: cancelled by the GM.`)}</p>`}) ?? null;
}

/** What its Action costs its creature as it now stands: its payment worked out, not made. */
const castPayment = (actor, state) => resolveActorResourcePayment({
  actorSystem: foundryActorSystemSnapshot(actor),
  cost: actionDefinitionActivationCost(state.actionDefinition),
  action: {tags: actionTags(state.actionDefinition)},
  policies: {...(state.input?.context?.policies ?? {}), ...(state.input?.policies ?? {})},
  selectedPaymentOptionId: state.input?.selectedPaymentOptionId ?? null,
  selectedPaymentPlan: state.configuration?.selectedPaymentPlan ?? null
});

/**
 * A cast a counter stopped once its casting began (Counterspell, an Ioun Stone): what its creature's `action.cast`
 * Triggers ("when you cast", Q24) are told, as actionCompletedEvent tells a completed cast, tagged `countered`, and `slot`
 * when a spell slot would have paid for it (Q97 (b) default: still cast using a slot, though none is spent). Worked out
 * before afterCountered spends anything. Null for any other cancellation (a GM's cancel: Q97 (c) default) or no cast.
 */
export function counteredCastEvent({options, state}={}) {
  if ( !(state?.warnings ?? []).some(warning => warning?.code === "COUNTERED") || !options?.actor ) return null;
  const event = actionCompletedEvent({state});
  if ( !event.tags.includes("cast") ) return null;
  const payment = castPayment(options.actor, state);
  const slot = payment.ok && spendsSpellSlot(payment.paymentPlan) && !event.tags.includes("slot");
  return {...event, tags: [...event.tags, ...(slot ? ["slot"] : []), "countered"]};
}

/**
 * A cancelled Action's own steps (the coordinator's afterCancelled): what a counter wastes, a GM cancel's chat line, and,
 * for a countered cast a user used, its creature's `action.cast` Triggers (Q24). Their event is worked out before
 * afterCountered spends anything, as the slot that would have paid is part of it. The Triggers are not awaited (they
 * may wait on a prompt, as afterCompleted's follow-ups): `reported` is their run, its failure passed to `onError`.
 */
export async function afterActionCancelled(event, {game=globalThis.game, automation, fromUuid=globalThis.fromUuid,
  onError}={}) {
  const cast = event?.used ? counteredCastEvent(event) : null;
  await afterCountered(event, {game, automation});
  await noteCancelledByGM(event, {game});
  // Cast all the same: Hide's Invisible ends on a countered Verbal cast (`acts`).
  if ( cast ) await endEffectsOnActing(event, {fromUuid, countered: cast});
  return {reported: cast ? reportCountered(event, cast, {automation, fromUuid}).catch(onError) : null};
}

/**
 * What a turn's start gives back (Action, Bonus Action, Reaction, movement, once-a-turn pools), given to the creatures an
 * encounter leaves behind and those they control with no Combatant of their own: outside one it is not tracked. One still
 * in another encounter waits for its turn there. The active GM writes.
 */
export async function refillAfterEncounter(combatants, {game=globalThis.game}={}) {
  if ( !game?.user?.isGM || (game.users?.activeGM && (game.users.activeGM.id !== game.user.id)) ) return;
  const actors = new Set(combatants.map(combatant => combatant.actor).filter(Boolean));
  const left = new Set([...actors].map(actor => actor.uuid));
  for ( const scene of game.scenes ?? [] ) for ( const token of scene.tokens ?? [] ) {
    if ( controllersOfToken(token).some(uuid => left.has(uuid)) && token.actor ) actors.add(token.actor);
  }
  await Promise.all([...actors].filter(actor => !movementTracked(actor, {game})).map(actor => actor.refillTurn()));
}

/**
 * The effects whose rounds or turns a started combat counted, once it is deleted or its Combatant `removed` is (V14 counts
 * an effect on the Combatant its `start` names, else on its creature's). No turn of theirs will end them any more:
 * - its creature still fights, here or in another started combat: the rounds left go on from its own Combatant there;
 * - at most a round is left (Dodging, Shield, "this turn"): it ends, a deletion as V14's own when it runs out;
 * - else the rounds left pass by world time from now (WildPathActiveEffect#_prepareCombatBasedDuration).
 * One timed in seconds or longer that it counted (timedStart) keeps what is left: the rounds are taken off its start, and it
 * goes on from now in the fight that counts it next, if any. With nothing left it ends.
 * V14's registry holds every world and synthetic Actor's running effects. The active GM writes. One suppressed or switched
 * off meanwhile (Antimagic Field) is not in it: restingEffects adds the fight's own, which keep what is left and are never ended
 * here, as they come back with it.
 */
export async function settleRoundEffects(combat, {removed=null, game=globalThis.game,
  registry=globalThis.foundry?.documents?.ActiveEffect?.registry}={}) {
  if ( !combat?.started || !registry || (game?.users?.activeGM?.id !== game?.user?.id) ) return;
  const fights = [...(removed ? [combat] : []), ...[...(game.combats ?? [])].filter(other => other.started && (other.id !== combat.id))];
  const leaving = removed ? [removed] : [...combat.combatants];
  const holders = new Map();
  const resting = restingEffects([...combat.combatants, ...(removed ? [removed] : [])], combat, registry);
  for ( const effect of [...registry, ...resting] ) {
    const {start, duration} = effect._source;
    const actor = effect.actor;
    if ( !actor || !Number.isFinite(duration.value) || ["combatStart", "combatEnd"].includes(duration.expiry) ) continue;
    const here = start?.combat === combat.id;
    if ( !["rounds", "turns"].includes(duration.units) ) {
      const timed = {start, actor, flags: effect.flags};
      const counted = timedStart(timed, [...new Set([combat, ...fights])], entry => [...entry.combatants, ...((removed && (entry === combat)) ? [removed] : [])]);
      if ( (counted?.combat !== combat) || (removed && combat.combatants.get(counted.combatant)) ) continue;
      const time = start.time - fightSeconds(counted);
      const next = timedStart({...timed, start: {...start, combat: null}}, fights);
      if ( !holders.has(effect.parent) ) holders.set(effect.parent, {ended: [], updates: []});
      const length = durationSeconds(duration); // 0: months and years, which V14 counts
      if ( !next && length && !resting.has(effect) && (time + length <= game.time.worldTime) ) {
        registry.delete(effect);
        holders.get(effect.parent).ended.push(effect.id);
      }
      else holders.get(effect.parent).updates.push({_id: effect.id, start: {time, combat: next?.combat.id ?? null, combatant: next?.combatant ?? null,
        initiative: next?.initiative ?? null, round: next?.combat.round ?? null, turn: next?.combat.turn ?? null}});
      continue;
    }
    const own = leaving.find(combatant => isCombatantOf(combatant, actor));
    if ( here ? (removed && combat.combatants.get(start.combatant)) : (!own || game.combats.get(start?.combat)) ) continue;
    const rounds = (duration.units === "turns") ? Math.ceil(duration.value / Math.max(combat.turns.length, 1)) : duration.value;
    const left = Math.max(rounds - (combat.round - ((here ? start.round : null) ?? own?.roundJoined ?? combat.round)), 0);
    const [fight, combatant] = fights.map(entry => [entry, [...entry.combatants].find(other => isCombatantOf(other, actor))])
      .find(([, other]) => other) ?? [];
    if ( !holders.has(effect.parent) ) holders.set(effect.parent, {ended: [], updates: []});
    const {ended, updates} = holders.get(effect.parent);
    if ( !combatant && (left <= 1) && !resting.has(effect) ) {
      registry.delete(effect); // As V14's own expiry: no second hook ends it again.
      ended.push(effect.id);
    }
    else updates.push({_id: effect.id, duration: {value: left, units: "rounds"}, start: {time: game.time.worldTime, combat: fight?.id ?? null,
      combatant: combatant?.id ?? null, initiative: combatant?.initiative ?? null, round: fight?.round ?? null, turn: fight?.turn ?? null}});
  }
  await Promise.all([...holders].flatMap(([holder, {ended, updates}]) => [
    ended.length ? holder.deleteEmbeddedDocuments("ActiveEffect", ended) : null,
    // Told apart from an effect given again, which starts anew too (endMagicBy).
    updates.length ? holder.updateEmbeddedDocuments("ActiveEffect", updates, {wildpath: {settled: true}}) : null]));
}

/**
 * The effects of `combatants` that V14's registry leaves out, as they do nothing now, but whose time `combat` counts: a
 * suppressed one on its creature, and any that began in it. One switched off that began elsewhere may be kept to switch on
 * again (homebrew), and one on an Item waits for that Item: their time is left alone.
 * shortcut: only this fight's own creatures, not one outside it that a combatant gave an effect; read every Token when that matters.
 */
function restingEffects(combatants, combat, registry) {
  const running = new Set(registry);
  return new Set([...new Set(combatants.map(combatant => combatant.actor).filter(Boolean))]
    .flatMap(actor => [actor, ...(actor.items ?? [])].flatMap(holder => [...(holder.effects ?? [])]))
    .filter(effect => !running.has(effect) && effect._source?.start
      && ((effect._source.start.combat === combat.id) || (!effect.disabled && (effect.parent?.documentName !== "Item")))));
}

/**
 * An Action a reaction countered (2024 Counterspell): "the action, Bonus Action, or Reaction used to cast it is
 * wasted", but a spell slot is not expended. Its creature spends those, and a public line says what stopped it. A
 * counter that `wastes` (an Ioun Stone of Absorption: "any resources used to cast it are wasted") spends its whole cost,
 * its slot or per-day use too, as its payment would have; the pools that spends raise `pool.changed` on its creature (a
 * wand's last charge), not awaited. Returns the resources spent, or null for any other cancellation.
 */
export async function afterCountered({resolutionId, options, state}={}, {game=globalThis.game, automation=null}={}) {
  const countered = [...(state?.warnings ?? [])].reverse().find(warning => warning?.code === "COUNTERED");
  const actor = options?.actor ?? null;
  if ( !countered || !actor?.update ) return null;
  // shortcut: Boon of Spell Recall does not roll for a wasted slot (Q129's default); upgrade by running slotRecallRoll here.
  const wasted = (countered.data?.directive?.data?.wastes === true) ? castPayment(actor, state) : null;
  // With nothing left to pay it all with, its Action, Bonus Action or Reaction still is.
  const updates = wasted?.ok ? {...wasted.mutationPlan.updates} : {};
  if ( !wasted?.ok ) for ( const cost of state.actionDefinition?.costs?.allOf ?? [] ) {
    const key = WASTED_RESOURCES[cost?.capability];
    const resource = key ? actor.system?.resources?.[key] : null;
    if ( !resource || !Number.isFinite(Number(resource.spent)) ) continue;
    updates[`system.resources.${key}.spent`] = Math.min(Number(resource.max) || 0, Number(resource.spent) + (Number(cost.amount) || 1));
  }
  const slotTurn = (wasted?.ok && castsWithSlot(wasted.paymentPlan, state.actionDefinition?.tags)) ? slotTurnOf(actor, game) : null;
  if ( slotTurn ) updates[`flags.wildpath.onceUsed.${slotTurn.key}`] = slotTurn.turn;
  if ( Object.keys(updates).length ) await createFoundryV14DocumentPersistenceAdapter().updateActor({actor, updates});
  if ( wasted?.ok ) void automation?.raisePoolChanges?.({actor, plans: [wasted.mutationPlan],
    key: String(resolutionId ?? state?.id ?? "")})?.catch(error => globalThis.console?.warn?.("Wild Path | A pool trigger failed", error));
  const name = state.actionDefinition?.label ?? options?.action?.name ?? "";
  await globalThis.ChatMessage?.create?.({speaker: {alias: actor.name},
    content: `<p>${escape(game?.i18n?.format?.("WILDPATH.NOTIFY.Countered", {action: name, reason: countered.reason ?? ""})
      ?? `${name}: ${countered.reason ?? ""}`)}</p>`});
  return updates;
}

/**
 * An Action that transforms its creature (Wild Shape): once it completes, the source takes the fixed form, or the
 * form its configuration choice picked (the authority already held that choice to the Action's own options), or the
 * body of its target (`formFrom: "target"`), or returns to itself. The card was posted before this runs, so a line of its
 * own says who turned into what; a body taken is the target the card names.
 */
export async function applyActionTransformation({options, state, initiatorUserId=null}={},
  {logger=globalThis.console, fromUuid=globalThis.fromUuid, game=globalThis.game}={}) {
  const spec = state?.actionDefinition?.transform;
  const actor = options?.actor ?? null;
  if ( !spec || (typeof actor?.transform !== "function") ) return null;
  if ( spec.revert ) return actor.revertTransformation();
  const cast = state.input?.concentrationCast;
  const origin = {...(options?.action?.uuid ? {concentrationOrigin: options.action.uuid} : {}), ...(cast ? {concentrationCast: cast} : {})};
  const formRef = chosenFormRef(spec, state.configuration?.choices) ?? drawnChoiceValue(state, spec.choiceId);
  const [host] = (spec.formFrom === "target") ? outcomeTargets(state, state.actionDefinition, "failure") : [];
  // A possession whose every target made its save does nothing.
  if ( spec.formFrom && !host ) return null;
  const hostToken = host ? await targetToken(state, host, fromUuid) : null;
  const form = host ? (hostToken?.actor ?? null) : (formRef ? await fromUuid?.(formRef) : null);
  if ( !form ) {
    gmNotice("WILDPATH.NOTICE.FormMissing", {}, host ?? formRef, {logger});
    return null;
  }
  const policy = transformationPolicy(spec);
  // It lasts a share of its user's class level (Wild Shape: half the druid level, in hours, rounded down), or a fixed
  // duration (Shapechange's hour, Animal Shapes' 24 hours), for its user's own form and its targets' alike.
  const levels = Number(actor.system?.classes?.find?.(entry => entry.id === spec.duration?.class)?.level) || 0;
  const value = !spec.duration ? 0 : (spec.duration.class ? Math.floor(levels * (Number(spec.duration.perLevel) || 0))
    : (Number(spec.duration.value) || 0));
  const duration = (value > 0) ? {value, units: spec.duration.units ?? "hours"} : null;
  if ( !spec.targets ) {
    // 2014 Wild Shape: the form's Hit Points as Temporary Hit Points, reverting once they are gone (its limits were
    // checked when it was used). 2024 Shapechange (`untilTemporaryHealthLost: false`) goes on without them.
    // With `concentration` it ends with its user's concentration too.
    const tokenId = state.source?.tokenId ?? null;
    const taken = await actor.transform(form, {...policy, ...((spec.temporaryHealth === "form")
      ? {temporaryHealth: Number(form.system?.resources?.health?.max) || 0, untilTemporaryHealthLost: spec.untilTemporaryHealthLost !== false} : {}),
    ...(duration ? {duration} : {}),
    ...((spec.concentration && tokenId) ? {concentrationRef: `token:${tokenId}`, ...origin} : {}),
    ...((spec.inPlace && hostToken) ? {inPlace: await inPlaceRecord(state, hostToken, actor, fromUuid)} : {})});
    if ( !host ) await noteForms([actor], form, {options, initiatorUserId}, game);
    return taken;
  }
  // Polymorph: each creature that failed its save (an attack's: each it hit; with neither, each target: Animal Shapes'
  // willing creatures) takes the form, unless the form's Challenge Rating is above its own (or its level); a fixed cap (`limits.challenge`, a number,
  // refused before anything is paid) replaces that. It gains the form's Hit Points as Temporary Hit Points, and reverts
  // when they are gone (not with `untilTemporaryHealthLost: false`), when its caster's concentration ends, or after its
  // `duration`.
  const source = await fromUuid?.(String(state.source?.tokenRef ?? ""));
  const scene = source?.parent ?? null;
  const capped = typeof spec.limits?.challenge === "number";
  const transformed = [];
  const changed = [];
  for ( const ref of rolledTargets(state, state.actionDefinition, "failure") ) {
    const target = scene?.tokens?.get?.(String(ref?.tokenId ?? ""))?.actor;
    if ( !target?.transform ) continue;
    // Immutable Form (a golem): a creature that can't shape-shift keeps its shape.
    if ( target.getConditionImmunities?.(source?.actor ?? null, {giving: true})?.includes?.("transformed") ) {
      gmNotice("WILDPATH.NOTICE.CannotShapeShift", {name: target.name ?? ""});
      continue;
    }
    if ( !capped && (creatureRank(form) > Math.max(creatureRank(target), 0)) ) {
      globalThis.ui?.notifications?.warn?.(noticeText(globalThis.game?.i18n?.format?.("WILDPATH.TRANSFORMATION.TooMighty",
        {form: form.name, target: target.name}) ?? `${form.name} is beyond ${target.name}.`));
      continue;
    }
    changed.push(target);
    transformed.push(await target.transform(form, {...policy,
      temporaryHealth: (spec.temporaryHealth === "form") ? (Number(form.system?.resources?.health?.max) || 0) : 0,
      untilTemporaryHealthLost: (spec.temporaryHealth === "form") && (spec.untilTemporaryHealthLost !== false),
      ...(duration ? {duration} : {}),
      concentrationRef: (spec.concentration && source?.id) ? `token:${source.id}` : null, ...(spec.concentration ? origin : {})}));
  }
  await noteForms(changed, form, {options, initiatorUserId}, game);
  return transformed;
}

/** Says in chat which form each creature took, to whoever may read its card; of one players can't see, to the GMs alone. */
async function noteForms(creatures, form, {options, initiatorUserId}, game) {
  if ( !game?.i18n || !globalThis.ChatMessage?.create ) return;
  const secret = {...options, context: {...options?.context, messageMode: "gm"}};
  for ( const [readers, group] of [[options, creatures.filter(creature => !isUnnamed(creatureToken(creature)))],
    [secret, creatures.filter(creature => isUnnamed(creatureToken(creature)))]] ) {
    await postLines(group.map(creature => game.i18n.format("WILDPATH.NOTIFY.TurnedInto", {name: nameIn(readers, creature, game), form: form.name})),
      {options: readers, initiatorUserId}, game);
  }
}

/**
 * A concentration spell that sustains nothing automated (`concentration`, Fog Cloud): a marker on its caster names the
 * caster's Token as its concentration source, for the spell's duration, so a new concentration, a failed
 * concentration check or Incapacitated ends it like any concentration.
 */
export async function markCasterConcentration({options, state}={}, {game=globalThis.game}={}) {
  const concentration = state?.actionDefinition?.concentration;
  const actor = options?.actor ?? null;
  const tokenId = state?.source?.tokenId ?? null;
  if ( !concentration || !tokenId || (typeof actor?.createEmbeddedDocuments !== "function") ) return null;
  const label = state.actionDefinition.label ?? "";
  const name = game?.i18n?.format?.("WILDPATH.AREA.Concentrating", {area: label}) ?? label;
  // As its spell's own effects have it: up at its caster's turn, not as the round begins.
  const duration = concentration.duration ? {value: concentration.duration.value, units: concentration.duration.units, expiry: "turnStart"} : null;
  const start = duration ? effectStart({definition: {custom: true}, duration, source: {tokenId, actorId: actor.id, uuid: actor.uuid}}, actor) : null;
  // Extended Spell: Advantage on the Concentration saves it calls for.
  const system = concentration.advantage ? {ruleElements: [{schemaVersion: 1, id: "extended-concentration", type: "RollMode",
    data: {domains: ["concentration"], mode: "advantage"}}]} : {};
  const [effect] = await actor.createEmbeddedDocuments("ActiveEffect", [{name, type: "effect", system,
    ...(duration ? {duration} : {}), ...(start ? {start} : {}),
    flags: {wildpath: {concentrationMarker: true, conditionEffect: {concentration: {sourceRef: `token:${tokenId}`,
      ...(state.input?.concentrationCast ? {cast: state.input.concentrationCast} : {})}}}}}]) ?? [];
  return effect ?? null;
}

/**
 * A spell cast with a slot this combat turn, other than a Divine Smite (tagged `smite`): its creature's
 * `flags.wildpath.slotSpellTurn` becomes that turn, which Paladin's Smite's 2014 smite reads (reaction provider).
 * Outside combat nothing is recorded.
 */
export async function recordSlotSpell({options, state}={}, {game=globalThis.game}={}) {
  const tags = state?.actionDefinition?.tags ?? [];
  const actor = options?.actor ?? null;
  const turn = combatTurnKey(actor, game);
  if ( !turn || (typeof actor?.setFlag !== "function") || !tags.includes("spell") || tags.includes("smite") ) return;
  if ( !paidSpellSlot(state) ) return;
  if ( actor.flags?.wildpath?.slotSpellTurn !== turn ) await actor.setFlag("wildpath", "slotSpellTurn", turn);
}

/** Whether an Action's payment spent a spell slot. */
const paidSpellSlot = state => spendsSpellSlot(state?.results?.paymentResolution?.paymentPlan);

/** What a Trigger is told of a target. */
const idsOf = target => ({actorId: target?.actorId ?? null, tokenId: target?.tokenId ?? null});

/**
 * What an Action a user used tells its creature's `action.completed` Triggers: its tags (actionTags: `spell`,
 * `school:<x>`, `id:<definition id>`, ...) and `cast` for a spell cast (not a follow-up of one already cast: marked
 * `metadata.followUp`, Dispel Evil and Good's Dismissal, or with a `fromCast` choice, Flame Blade's attack), `slot` when
 * a spell slot paid for it (the tags its chosen options add are its definition's: a Metamagic option's `metamagic` and
 * `metamagic:<option>`; actionTags' `heals` when it restores Hit Points other than Temporary Hit Points: Starry Form's
 * Chalice); its targets; its definition id, cast level and resolution id; and what it dealt after defenses (damageFacts:
 * `damage`, 0 when it dealt none, `damageByType` and `dice`), so a burst around its target may deal a share of it, and what
 * its own healing gave (`healing`, healingFacts; absent when it healed nobody), a reward or a shared healing with a plan of its own apart; and of
 * its attacks at its first target, the one a `trigger-target` acts on, how many hit and missed (`hitsOnTarget`, `missesOnTarget`).
 * An attack is tagged as its own events are too (attackEventTags: `melee`, `hit`, `weapon:<id>`).
 */
export function actionCompletedEvent({state}={}) {
  const definition = state?.configuration?.effectiveDefinition ?? state?.actionDefinition ?? null;
  const tags = actionTags(definition);
  const cast = tags.includes("spell") && !isFollowUp(definition);
  // Its own healing alone carries what it comes from (healingMetadata).
  const healing = healingFacts(healingPlansOf(state).filter(({plan}) => plan?.metadata?.healingTags));
  const {hitNumber: _number, ...counts} = attackCounts(state?.results?.attackResolution, state?.targets?.[0]);
  // A spell attack that is no spell (a magic item's own) is not told as one.
  const shown = attackEventTags(state ?? {}, state?.input ?? {}).filter(tag => tag !== "spell");
  return {tags: [...new Set([...tags, ...shown, ...(cast ? ["cast"] : []), ...(paidSpellSlot(state) ? ["slot"] : [])])],
  targets: (state?.targets ?? []).map(idsOf),
  data: {actionDefinitionId: definition?.id ?? null, castLevel: castLevelOf(state),
    resolutionId: state?.id ?? null, ...counts, ...damageFacts(dealtDamageResults(state)), ...(healing ? {healing} : {})}};
}

/** A resolution's healing plans, `{target, targetRef, plan}`, as they committed. */
const healingPlansOf = state => (state?.mutationPlans ?? []).filter(entry => ["healing", "durabilityHealing"].includes(entry?.type));

/**
 * The other Actions its drawn options use (`useAction`: a Beholder's Eye Rays' ray), each once, with the creatures that
 * drew it: every target for one shared roll, each creature its own for a roll per creature (`perTarget`). Two that drew
 * the same option share one use of it, as they share a drawn part's roll.
 */
export function usedOptionActions(state) {
  const definition = state?.configuration?.effectiveDefinition ?? state?.actionDefinition ?? null;
  const choice = (definition?.configuration ?? []).find(entry => entry?.id === definition?.draw?.choiceId);
  const all = completedTargetRefs(state).map(idsOf);
  const uses = new Map();
  for ( const [key, ids] of Object.entries(state?.results?.drawResolution?.byTarget ?? {}) ) {
    // A per-creature roll is keyed by its Token; one no completed target names stays that key, so it is looked for on
    // the scene (and missed, the GM told) rather than lost, which would turn the Action on its own creature.
    const targets = (key === "all") ? all : [all.find(target => String(target.tokenId) === key) ?? {actorId: null, tokenId: key}];
    for ( const id of ids ?? [] ) {
      const option = (choice?.options ?? []).find(entry => entry?.id === id);
      const actionId = option?.useAction;
      if ( !actionId ) continue;
      const use = uses.get(actionId) ?? {actionId, label: option.label ?? null, targets: []};
      for ( const target of targets ) if ( !use.targets.some(entry => entry.tokenId === target.tokenId) ) use.targets.push(target);
      uses.set(actionId, use);
    }
  }
  return [...uses.values()];
}

/**
 * The other Actions its definition uses (`uses`: True Strike's weapon attack), each with its entry (`use`, which the
 * dispatcher builds the used Action from through usedDefinition), its place (`index`) and the creatures it completed on
 * (`targets`, for a "same" use). Read from the definition as configured, so a `{{weapon}}` is the attack picked (checked
 * against its options), and a declined one (its "Not now") uses nothing. A use with `when: "missed"` only for a reaction
 * whose answered Action missed (`answered.missed`, reportReactionCompleted), never for an Action that answers nothing. One
 * whose `action` is "answered" uses the very Action its creature had made, for a reaction to its own creature's alone; one
 * at another creature (`target: "other"`) leaves out those that Action was made at too.
 */
export function usedDefinitionActions(state, answered=null) {
  const definition = state?.configuration?.effectiveDefinition ?? state?.actionDefinition ?? null;
  const targets = completedTargetRefs(state).map(idsOf);
  const event = state?.sourceEvent ?? null;
  const own = event?.source?.tokenId && (event.source.tokenId === state.source?.tokenId);
  // By its own Item: two weapons of one kind may share a definition id. A weapon action's is its weapon's.
  const made = own && (/(?:\.Item\.|^common:weapon:[\w-]+:)([^.:]+)$/u.exec(String(event.data?.action?.uuid ?? ""))?.[1] ?? event.data?.action?.id);
  return (definition?.uses ?? []).map((use, index) => ({use, index,
    actionId: String(((use?.action === "answered") ? made : use?.action) || ""),
    targets: (use?.target === "other") ? [...targets, ...normalizeArray(event?.targets).map(idsOf)] : targets}))
    .filter(({use, actionId}) => actionId && ((use?.when !== "missed") || (answered?.missed === true)));
}

/**
 * An Action's `swapInitiative`: its creature and the target it affected trade Initiative, on the active GM. Judged again:
 * the turn may have moved on since it was declared.
 */
export async function swapInitiative({state}={}, {game=globalThis.game}={}) {
  const definition = state?.actionDefinition;
  if ( !definition?.swapInitiative || (state.results?.checkResolution?.success === false) || (game?.users?.activeGM?.id !== game?.user?.id) ) return;
  const [target] = pushedTargets(state, definition);
  const trade = target ? collectionContents(game.scenes).map(({tokens}) => initiativeSwap(tokens?.get?.(state.source?.tokenId),
    tokens?.get?.(target.tokenId), game)).find(Boolean) : null;
  if ( trade ) await trade.combat.updateEmbeddedDocuments("Combatant", trade.updates);
}

/** The steps after a completed Action or reaction that no adapter holds; a test gives recording ones in their place. */
export const COMPLETION_STEPS = Object.freeze({
  endEarlierConcentration, endReplacedEffects, applyActionTransformation, swapInitiative, grantChosenItems, spendAmmunition,
  afterChaseAction, consumeScrollOf, storeHeldSpell, releaseHeldSpell, endEffectsOnTargets, endEffectsAfterAction,
  endEffectsWhenChecked, endEffectsWhenEscaped, openLock, recordSlotSpell, recordCastLevel, recordActed, recordAttackTurn,
  recordAttackHostility, recordDrawnTurn, recordMagicTurn, recordQuickened, recordFreeOption,
  markCasterConcentration, endFailedConcentration, endLostConcentration, endBrokenConcentration, applyItemOutcomes, grantRests, reportDropped,
  reportTests, reportHealed, reportReached, actionCompletedFollowUps, raiseActionPoolChanges
});

/** What a completed reaction does (the coordinator's afterChildCompleted), before the Action it answers goes on. */
export async function afterReactionCompleted({resolutionId, state: settled, actor, initiatorUserId}, {game, logger, automation, endings, areas, dying,
  falling, pushes, summons, masteries, fights, steps=COMPLETION_STEPS}) {
  const fromUuid = globalThis.fromUuid ?? (() => null);
  // A state's parts are frozen, and Foundry writes into the data a document is made from.
  const state = structuredClone(settled);
  // The fight it would start, before anything ends with it.
  const offer = await fights.prepare({state}).catch(stepFailed("JoinFight"));
  // The earlier copies an effect it gave replaces (`replacesEarlier`), as a declared Action's.
  await steps.endReplacedEffects({options: {actor}, state}, {game});
  // The other falls it spares (Feather Fall), before the fall it answers goes on.
  falling.onReaction({state});
  // The lasting areas under those it struck (Hellish Rebuke at a webbed creature), before a push moves them.
  await areas.reach({state});
  // What each creature whose Concentration check it broke sustained.
  await steps.endFailedConcentration({state}, {fromUuid, game});
  // Who its damage, healing, conditions or `deathSaves` dropped, woke or killed, by the dying rules of a declared Action.
  const killed = await dying.afterResolution({state});
  const dropped = await dying.droppedBy({state});
  // What its push drives into something is hurt apart, as its parent waits for it here.
  await pushes.afterResolution({state, apart: true});
  // Nor is a mastery that follows its attack (an Opportunity Attack's Graze or Topple) waited for.
  masteries.afterResolution({state}).catch(error => logger.warn("Wild Path | A weapon mastery failed", error));
  // What its `ends` ends on its own targets, which its parent never reads.
  await steps.endEffectsOnTargets({options: {actor}, state}, endings);
  // What its attack, save, damage, healing or being used ends (Turn Undead's turned creature hurt by an Opportunity Attack).
  await steps.endEffectsAfterAction({state, used: reactionUsed(state)}, {game});
  await summons.onDamaged(damagedTargetsOf(state), actionCompletedEvent({state}).tags);
  // What ends with those it killed ends as it completes, not when its parent does: a parent it stops never completes.
  await dying.settleDeaths(killed, state.sourceEvent ?? {});
  // Its own item rows (Reflexive Antennae's Antennae wearing down the attacker's gear): its parent never reads them.
  const recharged = [];
  await steps.applyItemOutcomes({options: {actor}, state, initiatorUserId}, {fromUuid, game, recharged, handItem});
  await steps.grantRests({options: {actor}, state}, {game, fromUuid});
  // Its pools' `pool.changed` Triggers (Spell Absorption refilling its staff past its maximum), not awaited: its parent
  // goes on meanwhile.
  const poolFailed = error => logger.warn("Wild Path | A pool trigger failed", error);
  steps.raiseActionPoolChanges({resolutionId, state, recharged}, {automation, fromUuid, onError: poolFailed})
    ?.catch(poolFailed);
  // Nor its `creature.dropped` Triggers, for what its own damage dropped.
  steps.reportDropped({resolutionId, options: {actor}, state, initiatorUserId}, dropped,
    {automation, fromUuid}).catch(error => logger.warn("Wild Path | A drop trigger failed", error));
  // Nor the `test.resolved` Triggers of what it rolled or made roll.
  steps.reportTests({resolutionId, options: {actor}, state, initiatorUserId}, {automation, fromUuid})
    .catch(error => logger.warn("Wild Path | A test trigger failed", error));
  // Nor the `healing.received` Triggers of those it healed.
  steps.reportHealed({resolutionId, options: {actor}, state, initiatorUserId}, {automation, fromUuid})
    .catch(error => logger.warn("Wild Path | A healing trigger failed", error));
  // Nor the `action.received` Triggers of those it reached.
  steps.reportReached({resolutionId, options: {actor}, state, initiatorUserId, used: reactionUsed(state)}, {automation, fromUuid})
    .catch(error => logger.warn("Wild Path | An Action's target's trigger failed", error));
  // Nor the fight it starts, or whom it draws into one.
  fights.afterResolution({state}, offer).catch(stepFailed("JoinFight"));
  // A held spell cast as a reaction (Shield from a Ring of Spell Storing) leaves its gear too.
  await steps.releaseHeldSpell({options: {actor}, state});
}

/** What a completed Action does (the coordinator's afterCompleted), in this order. */
export async function afterActionCompleted(completed, {game, logger, automation, endings, areas, dying, falling, pushes, summons, enchantments,
  teleports, mounts, masteries, gmPrompts, fights, steps=COMPLETION_STEPS}) {
  const fromUuid = globalThis.fromUuid ?? (() => null);
  // Its own copy of the state: a state's parts are frozen, and Foundry writes into the data a document is made from.
  const event = {...completed, state: structuredClone(completed.state), options: configuredOptions(completed)};
  // The fight it would start, before anything ends with it: who is unnoticed or alive is read as the Action found them.
  const offer = await fights.prepare(event).catch(stepFailed("JoinFight"));
  // First, so the area or summon this Action leaves is not among what it ends.
  await steps.endEarlierConcentration(event);
  await steps.endReplacedEffects(event, {game});
  // What its area reaches that a lasting area is ended by (fire burning Web), before its own area is made.
  await areas.reach(event);
  await areas.create(event);
  await steps.endFailedConcentration(event, {fromUuid, game});
  const killed = await dying.afterResolution(event);
  // Who it dropped to 0 Hit Points, any rescue settled; read now, as a dead creature's Token may leave below.
  const dropped = await dying.droppedBy(event);
  await steps.applyActionTransformation(event, {logger});
  await steps.grantChosenItems(event);
  // Each carries the lasting area its summon gives it (summon.area: Flaming Sphere's flames).
  await areas.carry(event, await summons.afterResolution({...event, killed}));
  await enchantments.afterResolution(event);
  await steps.spendAmmunition(event, {game});
  await steps.afterChaseAction(event, {game});
  // A Spell Scroll read crumbles.
  if ( event.state?.actionDefinition?.scroll ) {
    if ( event.options?.action ) await steps.consumeScrollOf(event.options.action);
  }
  // A spell cast into gear is held there; one cast from it leaves it.
  await steps.storeHeldSpell(event);
  await steps.releaseHeldSpell(event);
  await pushes.afterResolution(event);
  // Its `fall`: the creatures it acts on drop into the opening below them.
  await falling.afterResolution(event);
  await areas.move(event);
  await teleports.afterResolution(event);
  await steps.swapInitiative(event, {game});
  // Up on its mount, or off it.
  await mounts.afterResolution(event);
  await masteries.afterResolution(event);
  await steps.endEffectsOnTargets(event, endings);
  await steps.endEffectsAfterAction(event, {game});
  await summons.onDamaged(damagedTargetsOf(event.state), actionCompletedEvent(event).tags);
  await steps.endEffectsWhenChecked(event.options?.actor, event.state?.input?.check ?? null);
  const opponent = event.state?.input?.check?.opponent;
  if ( opponent?.roll ) await steps.endEffectsWhenChecked(event.options?.targetActors?.[opponent.roller?.actorRef], opponent);
  await steps.endEffectsWhenEscaped(event, {fromUuid, game});
  // A lock picked, forced or opened with its key.
  await steps.openLock(event, {game});
  await steps.recordSlotSpell(event, {game});
  await steps.recordCastLevel(event);
  await steps.recordActed(event, {game});
  await steps.recordAttackTurn(event, {game});
  await steps.recordAttackHostility(event, {game, fromUuid});
  await steps.recordDrawnTurn(event, {game});
  await steps.recordMagicTurn(event, {game});
  await steps.recordQuickened(event, {game});
  await steps.recordFreeOption(event, {game});
  await steps.markCasterConcentration(event, {game});
  // Last, once all it sustains exists.
  await steps.endLostConcentration(event, {game, areas});
  await steps.endBrokenConcentration(event, {fromUuid, game});
  // Then what ends with each creature it killed (its Tokens that leave, the effects and areas that end with it): before
  // the follow-ups below, which are not awaited and may wait on a prompt, so a Trigger of theirs aimed at a killed
  // creature whose Token leaves finds none.
  await dying.settleDeaths(killed);
  // Its `gmPrompt` card, once its killed creatures' leaving Tokens are gone (they get no button).
  await gmPrompts.afterResolution(event);
  // Its item rows (an Item destroyed or dropped), once every step above has read the Items as they were, before the
  // Triggers below start.
  event.recharged = [];
  await steps.applyItemOutcomes(event, {fromUuid, game, recharged: event.recharged, handItem});
  // Whom it gives a rest's benefits.
  await steps.grantRests(event, {game, fromUuid});
  // Whom it sends to a marked place, after every step that writes to them: another Scene's Token is a new one.
  await teleports.toMarks(event);
  // The fight it starts, or whom it draws into one, not awaited: the GM's answer or an Initiative roll may take long.
  fights.afterResolution(event, offer).catch(stepFailed("JoinFight"));
  // Its creature's `creature.dropped` Triggers, not awaited: they may wait on a prompt.
  steps.reportDropped(event, dropped, {automation, fromUuid})
    .catch(error => logger.warn("Wild Path | A drop trigger failed", error));
  // Each creature's `test.resolved` Triggers, for its d20s here (its checks and attacks, its targets' saves).
  steps.reportTests(event, {automation, fromUuid})
    .catch(error => logger.warn("Wild Path | A test trigger failed", error));
  // Each creature's `healing.received` Triggers, for the Hit Points it regained here.
  steps.reportHealed(event, {automation, fromUuid})
    .catch(error => logger.warn("Wild Path | A healing trigger failed", error));
  // Each creature's `action.received` Triggers, for the Action having reached it.
  steps.reportReached(event, {automation, fromUuid})
    .catch(error => logger.warn("Wild Path | An Action's target's trigger failed", error));
  // Then the Actions its drawn options use and its creature's own Triggers, not awaited; its creature is held until
  // those Actions have run (`holdUntil`).
  return steps.actionCompletedFollowUps(event, {automation, fromUuid,
    onError: stepFailed("ActionCompleted")});
}

/**
 * A completed Action's last steps (the coordinator's afterCompleted): the Actions its drawn options use (Eye Rays' ray),
 * then its creature's own follow-ups (`action.completed` Triggers: Beguiling Magic) for an Action a user used. Not
 * awaited: they may wait on a prompt, which must not hold up this Action's own steps. `reported` is their run, its failure
 * passed to `onError`; `holdUntil`, when it used any, the run of those used Actions, so its creature acts again only once
 * they have resolved (Q27: the next ray's target is picked on the battlefield this one left), and of its pools'
 * `pool.changed` Triggers (raiseActionPoolChanges). Never its `action.completed` Triggers, which no later Action depends on
 * and which could leave it waiting on a prompt.
 */
export function actionCompletedFollowUps(event, {automation, fromUuid=globalThis.fromUuid, onError}={}) {
  const using = useDrawnActions(event, {automation, fromUuid});
  const reported = reportActionCompleted(event, {automation, fromUuid, using}).catch(onError);
  // Its pools' `pool.changed` Triggers (a wand's last charge) hold its creature too, so its next Action meets the wand
  // they left.
  const pools = raiseActionPoolChanges(event, {automation, fromUuid, onError});
  const pooled = pools?.catch(onError) ?? null;
  const holdUntil = (using && pooled) ? Promise.all([using, pooled]) : (using ?? pooled);
  return {reported, ...(holdUntil ? {holdUntil} : {})};
}

/**
 * `pool.changed` for each creature a completed resolution changed a pool of (raisePoolChanges, on the automation
 * dispatcher), once per creature and pool: by its payments and restores (its `resourcePayment` plans) and the charges its
 * item rows gave back (`recharged`, applyItemOutcomes' plans), its own creature (`options.actor`, else its source's) or
 * the payer a plan names (`payerRef`: a test offer's bearer); by its damage or healing (a durability plan on a pool: a
 * DamageAbsorption's ward spent), the creature it lands on. Any completed resolution, a reaction child (Spell Absorption
 * refilling its staff) or an authority Action too, keyed by its id. Each creature's run at once, as one may wait on a
 * prompt. Returns the run of its own and its payers', null without one: another creature its damage or healing landed on
 * runs apart, its failure passed to `onError`, so that one's prompt never holds the creature that acted.
 */
export function raiseActionPoolChanges({resolutionId, options, state, initiatorUserId=null, recharged=[]}={}, {automation,
  fromUuid=globalThis.fromUuid, onError}={}) {
  const plans = [...(state?.mutationPlans ?? []), ...recharged.map(plan => ({type: "resourcePayment", plan}))]
    .filter(plan => ((plan?.type === "resourcePayment") || plan?.plan?.path) && poolChanges(plan.plan).length);
  if ( !plans.length || !automation?.raisePoolChanges ) return null;
  const sourceRef = state?.source?.actorRef ?? null;
  const ownRef = options?.actor?.uuid ?? sourceRef;
  const byPayer = new Map();
  const targetActors = new Map();
  const held = new Set([ownRef]);
  for ( const plan of plans ) {
    let payerRef = plan.payerRef ?? ownRef;
    if ( plan.type !== "resourcePayment" ) {
      const target = mutationTargetIdentity(plan.target ?? plan.plan.target ?? {});
      const actor = resolveTargetLookupValue(options?.targetActors, target, plan, {selectValue: value => value?.actor ?? value});
      payerRef = actor?.uuid ?? target.actorRef ?? null;
      if ( actor ) targetActors.set(payerRef, actor);
    // What it did to a target's own pool (`targetPools`) runs apart as well.
    } else if ( !plan.ofTarget ) held.add(payerRef);
    byPayer.set(payerRef, [...(byPayer.get(payerRef) ?? []), plan.plan]);
  }
  const key = String(resolutionId ?? state?.id ?? "");
  const waits = [];
  for ( const [payerRef, payerPlans] of byPayer ) {
    const run = (async () => {
      const own = payerRef === ownRef;
      const actor = (own && options?.actor) ? options.actor
        : targetActors.get(payerRef) ?? await fromUuid?.(String(payerRef ?? "")) ?? null;
      // Its own creature on its Token as it acted; another payer on its own Token (the dispatcher finds it).
      const token = own ? await fromUuid?.(String(state?.source?.tokenRef ?? "")) ?? null : null;
      return automation.raisePoolChanges({actor, token, plans: payerPlans, key, initiatorUserId});
    })();
    if ( held.has(payerRef) ) waits.push(run);
    else run.catch(onError);
  }
  return waits.length ? Promise.all(waits).then(runs => runs.flat()) : null;
}

/**
 * The run of the Actions a completed Action uses (`useActions`, on the automation dispatcher): its drawn options' first,
 * then its definition's (`uses`), whoever started it, with its Token and its completed event (what a "pick" answers);
 * null when it used none. Never for an Action one used (`:use:` in its key).
 */
export function useDrawnActions({resolutionId, options, state, used=true, initiatorUserId=null, answered=null}={}, {automation,
  fromUuid=globalThis.fromUuid}={}) {
  const actor = options?.actor ?? null;
  const key = String(resolutionId ?? state?.id ?? "");
  // shortcut: an Action another used uses no further Actions, drawn or its own (no nesting, so two Actions using each other
  // never loop; a True Strike a Contingency releases does nothing past its casting); upgrade with a depth limit when a
  // consumer (the Wand of Wonder's nested d10) needs it.
  if ( !actor || !automation || !state?.actionDefinition || key.includes(":use:") ) return null;
  const uses = [...usedOptionActions(state), ...usedDefinitionActions(state, answered)];
  if ( !uses.length ) return null;
  return (async () => {
    const token = await fromUuid?.(String(state?.source?.tokenRef ?? "")) ?? null;
    const {tags, targets} = actionCompletedEvent({state});
    // Held, and checked as its creature's own use (Forbid, its gear), only for a user's own Action: a Trigger's or an
    // area's (cast already) neither holds its creature nor is checked again.
    // A reaction's follow what it answers (`ancestry`): the attack's damage, still to come, is not theirs to be ended by.
    const {knockOut, knockOutUses} = state.input?.context ?? {};
    return await automation.useActions?.({actor, token, uses, key, initiatorUserId, holdsActor: used, ownUse: used,
      ...((knockOut || knockOutUses) ? {knockOut: true} : {}),
      event: {tags, targets}, ...(state.ancestry?.length ? {ancestry: state.ancestry} : {})}) ?? [];
  })();
}

/**
 * An Action has completed: the Actions its drawn options use run first (`useActions`), whoever started it (a user, a
 * Trigger, a lasting area); then, for an Action a user used (`used`), its creature's `action.cast` Triggers for a cast
 * and its `action.completed` Triggers (on the
 * active GM, the automation dispatcher), with its Token, on behalf of that user (who answers their choices). Each is
 * keyed by this resolution, so it never runs twice for it.
 */
export async function reportActionCompleted({resolutionId, options, state, used=true, initiatorUserId=null, answered=null}={}, {automation,
  fromUuid=globalThis.fromUuid, using}={}) {
  const actor = options?.actor ?? null;
  // An Action, not a move (a staged movement's record has no ActionDefinition).
  if ( !actor || !automation || !state?.actionDefinition ) return [];
  const key = String(resolutionId ?? state?.id ?? "");
  // `using`: useDrawnActions' run, when the caller started it already (to hold the creature until it settles).
  using ??= useDrawnActions({resolutionId, options, state, used, initiatorUserId, answered}, {automation, fromUuid});
  if ( !used && !using ) return [];
  const ran = await using ?? [];
  if ( !used ) return ran;
  const token = await fromUuid?.(String(state?.source?.tokenRef ?? "")) ?? null;
  const {tags, targets, data} = actionCompletedEvent({state});
  const event = {actor, token, tags, targets, data, key, initiatorUserId, ...(state.ancestry?.length ? {ancestry: state.ancestry} : {})};
  // A completed cast is a cast too: its "when you cast" Triggers (`action.cast`) before its "after you cast" ones.
  const cast = tags.includes("cast") ? await automation.dispatch("action.cast", event) : [];
  return [...ran, ...cast, ...await automation.dispatch("action.completed", event)];
}

/**
 * `creature.dropped` on the creature whose Action (whoever started it: a user, a Trigger, its lasting area, a reaction)
 * reduced others to 0 Hit Points (`dropped`, the dying adapter's droppedBy), one after another, each keyed by this
 * resolution and that creature, so never twice for it; never for dropping itself. Tagged as the Action is and as its
 * attack's events are (`melee`, `weapon:<id>`, `critical`), a rider on its own hit or miss (Graze) as that attack too.
 */
export async function reportDropped({resolutionId, options, state, initiatorUserId=null}={}, dropped=[], {automation,
  fromUuid=globalThis.fromUuid}={}) {
  const actor = options?.actor ?? null;
  const others = dropped.filter(creature => creature.actorRef !== actor?.uuid);
  if ( !actor || !automation || !others.length ) return [];
  const token = await fromUuid?.(String(state?.source?.tokenRef ?? "")) ?? null;
  const hit = state?.sourceEvent;
  const riding = ["attack.hit", "attack.miss", "damage.applied"].includes(hit?.type) && Boolean(hit.source?.tokenId) && (hit.source.tokenId === state?.source?.tokenId);
  const tags = [...new Set([...actionCompletedEvent({state}).tags, ...attackEventTags(state, state?.input ?? {}), ...(riding ? hit.tags ?? [] : [])])];
  const raised = [];
  for ( const {actorRef, actorId, tokenId, data} of others ) raised.push(...await automation.dispatch(AUTOMATION_EVENT_TYPES.CREATURE_DROPPED,
    {actor, token, tags, targets: [{actorId, tokenId}], data, key: `${resolutionId ?? state?.id ?? ""}:dropped:${actorRef}`, initiatorUserId}));
  return raised;
}

/** What reportTests keys a test by, found in the id of every resolution that answers it, however far down. */
const TEST_KEY = /:test:(check|save|attack):\d+(:|$)/;

/** The ability and skill of the check a target made for `pick` (`save.check`). */
const testedBy = pick => {
  const {ability=null, skill=null} = checkPick(pick);
  return {ability: ability ?? WILDPATH.SKILLS[skill]?.ability ?? null, skill};
};

/**
 * The d20 tests of a completed resolution as they ended, rerolls and offers settled: `{test, target, targets, data}` each,
 * `target` the creature that rolled (null: the Action's own). `data` is what `test.resolved` tells: `{test, ability, skill,
 * success, natural, total, margin}`, plus `concentration` on a save to keep it, and `dropped` and `doubles` of a roll with two d20s (droppedD20). `natural` is the d20 as rolled, null for a
 * save that failed or succeeded without one. Never a creature the Action left out (`TARGET_SKIPPED`), nor a death save, whose
 * outcome is not applied yet (the dying adapter's). An attack roll shared by several creatures is one test, a success when it hit
 * any, its margin told only against one.
 */
export function resolvedTests(state) {
  const {checkResolution: check, saveResolution, attackResolution, concentrationResolution} = state?.results ?? {};
  const source = {actorId: state?.source?.actorId ?? null, tokenId: state?.source?.tokenId ?? null};
  const facts = (test, {ability=null, skill=null, success, natural=null, total=null, margin=null, roll=null}) =>
    ({test, ability, skill, success, natural, total, margin, ...droppedD20(roll)});
  const tests = [];
  const rolledBy = result => result.ok && (result.code !== "TARGET_SKIPPED");
  const {ability: checked, skill} = state?.input?.check ?? {};
  if ( check?.ok ) tests.push({test: "check", target: null, targets: normalizeArray(state.targets).map(idsOf), data: facts("check", {
    ability: checked ?? WILDPATH.SKILLS[skill]?.ability, skill, success: check.success,
    natural: check.roll?.die, total: check.total, margin: check.margin, roll: check.roll})});
  // A contest is its opponent's test too.
  const other = check?.ok ? check.contest : null;
  if ( other?.target ) tests.push({test: "check", target: other.target, targets: [source], data: facts("check", {
    ability: other.ability ?? WILDPATH.SKILLS[other.skill]?.ability, skill: other.skill, success: other.success, natural: other.natural, total: other.total,
    margin: (other.total == null) ? null : other.total - check.total, roll: state.input?.check?.opponent?.roll})});
  const attacks = new Map();
  for ( const result of normalizeArray(attackResolution?.results) ) {
    if ( !rolledBy(result) ) continue;
    const id = result.roll?.metadata?.rollRequestId ?? "";
    attacks.set(id, [...(attacks.get(id) ?? []), result]);
  }
  for ( const results of attacks.values() ) tests.push({test: "attack", target: null, targets: results.map(result => idsOf(result.target)),
    data: facts("attack", {ability: state.input?.attack?.statistic?.ability ?? state.input?.attack?.ability, success: results.some(result => result.hit),
      natural: results[0].roll?.die, total: results[0].roll?.total, margin: results.length === 1 ? results[0].margin : null, roll: results[0].roll})});
  const save = state?.input?.save;
  const saves = (save?.ability === "death") ? [] : normalizeArray(saveResolution?.results).filter(rolledBy);
  for ( const result of saves ) {
    const ability = save?.abilityByTarget?.[result.target?.tokenId] ?? save?.ability ?? save?.saveKey;
    const test = save?.check ? "check" : "save";
    tests.push({test, target: result.target, targets: [source], data: facts(test, {...(save?.check ? testedBy(ability) : {ability}), success: result.success,
      natural: result.roll?.die, total: result.total ?? result.roll?.total, margin: result.margin, roll: result.roll})});
  }
  for ( const {checkRequest, success, total, margin} of normalizeArray(concentrationResolution?.checks?.decisions) ) if ( checkRequest && (total != null) ) tests.push({
    test: "save", target: {...checkRequest.target, uuid: checkRequest.target?.uuid ?? checkRequest.target?.actorRef ?? checkRequest.targetRef}, targets: [source],
    data: {...facts("save", {ability: checkRequest.ability, success, total, margin,
      natural: state.input?.concentration?.rolled?.[checkRequest.id]?.natural}), ...(state.input?.concentration?.rolled?.[checkRequest.id]?.shown), concentration: true}});
  return tests;
}

/**
 * `test.resolved` on each creature a completed resolution had roll a d20 test (resolvedTests), once per test, tagged as the
 * Action is; a saver's names the Action's creature as its target. Never for a test of an Action such a Trigger ran, nor of one
 * that Action used in turn (both keyed by the test they answer, TEST_KEY), so two creatures' Triggers making each other
 * save never loop. Each creature's run at once, as one may wait on a prompt.
 */
export async function reportTests({resolutionId, options, state, initiatorUserId=null}={}, {automation, fromUuid=globalThis.fromUuid}={}) {
  const resolution = String(resolutionId ?? state?.id ?? "");
  if ( !automation || TEST_KEY.test(resolution) ) return [];
  const tests = resolvedTests(state);
  if ( !tests.length ) return [];
  const own = await fromUuid?.(String(state?.source?.tokenRef ?? "")) ?? null;
  const {tags} = actionCompletedEvent({state});
  const runs = await Promise.all(tests.map(async ({test, target, targets, data}, index) => {
    const placed = !target ? own : own?.parent?.tokens?.get?.(target.tokenId) ?? await fromUuid?.(String(target.uuid ?? "")) ?? null;
    const actor = target ? placed?.actor ?? placed : options?.actor ?? own?.actor ?? null;
    if ( !answersEvent(actor, AUTOMATION_EVENT_TYPES.TEST_RESOLVED) ) return [];
    return automation.dispatch(AUTOMATION_EVENT_TYPES.TEST_RESOLVED, {actor, token: placed?.actor ? placed : creatureToken(actor), tags, targets, data,
      key: `${resolution}:test:${test}:${index}`, initiatorUserId: target ? null : initiatorUserId});
  }));
  return runs.flat();
}

/**
 * `healing.received` on each creature a completed resolution gave Hit Points back, once for all it regained: `{amount,
 * overheal, self, healer, actionDefinitionId, resolutionId}`, its healer as the target, tagged as the Action is, any spell
 * `magical` too. Never for healing an Action such a Trigger ran gave, however far down (`:healed:` in its id), so healing
 * that heals does not loop. A write outside an Action tells its own (WildPathActor#_onUpdate).
 */
export async function reportHealed({resolutionId, state, initiatorUserId=null}={}, {automation, fromUuid=globalThis.fromUuid}={}) {
  const resolution = String(resolutionId ?? state?.id ?? "");
  if ( !automation || resolution.includes(":healed:") ) return [];
  const healed = new Map();
  for ( const entry of healingPlansOf(state) ) {
    const {amount, overheal} = regainedOf(entry.plan);
    if ( !(amount > 0) ) continue;
    const target = entry.target ?? {};
    const key = String(target.tokenId ?? target.uuid ?? target.actorRef ?? entry.targetRef ?? "");
    const before = healed.get(key);
    healed.set(key, {target: {...target, uuid: target.uuid ?? target.actorRef ?? entry.targetRef},
      amount: (before?.amount ?? 0) + amount, overheal: (before?.overheal ?? 0) + overheal});
  }
  if ( !healed.size ) return [];
  const own = await fromUuid?.(String(state?.source?.tokenRef ?? "")) ?? null;
  const {tags, data} = actionCompletedEvent({state});
  const healer = state?.source ? idsOf(state.source) : null;
  const runs = await Promise.all([...healed.values()].map(async ({target, amount, overheal}) => {
    const placed = own?.parent?.tokens?.get?.(target.tokenId) ?? await fromUuid?.(String(target.uuid ?? "")) ?? null;
    const actor = placed?.actor ?? placed;
    // Its own, or those of a creature near it (`around.on: "others"`).
    if ( ![actor, ...[...((placed?.actor ? placed : creatureToken(actor))?.parent?.tokens ?? [])].map(token => token.actor)]
      .some(each => answersEvent(each, AUTOMATION_EVENT_TYPES.HEALING_RECEIVED)) ) return [];
    const self = (healer?.tokenId && target.tokenId) ? healer.tokenId === target.tokenId : Boolean(healer?.actorId) && (healer.actorId === target.actorId);
    return automation.dispatch(AUTOMATION_EVENT_TYPES.HEALING_RECEIVED, {actor, token: placed?.actor ? placed : creatureToken(actor),
      tags: [...tags, ...((tags.includes("spell") && !tags.includes("magical")) ? ["magical"] : [])], targets: healer ? [healer] : [],
      data: {amount, overheal, self, healer, actionDefinitionId: data.actionDefinitionId, resolutionId: data.resolutionId},
      key: `${resolution}:healed:${actor.uuid ?? actor.id}`, initiatorUserId: self ? initiatorUserId : null});
  }));
  return runs.flat();
}

/**
 * `action.received` on each living creature an Action reached: its targets as it completed, hit or missed, once each however
 * many of its attacks were made at it, never one it left out (`TARGET_SKIPPED`). Tagged as the Action and its attack's events
 * are, `hit` and `critical` only where that creature was; the Action's creature is the target. `{self, actionDefinitionId,
 * castLevel, resolutionId}`, with `hitsOnTarget` and `missesOnTarget` of an attack. Only for an Action a creature used, or one
 * that Action used in turn (`ownUse`): never a Trigger's or a lasting area's run, so two such Triggers never answer each other.
 */
export async function reportReached({resolutionId, options, state, used=true, ownUse=false, initiatorUserId=null}={}, {automation,
  fromUuid=globalThis.fromUuid}={}) {
  if ( !automation || !state?.actionDefinition || !(used || ownUse) || configurationDeclined(state.configuration) ) return [];
  const {saveResolution, attackResolution} = state.results ?? {};
  const at = (list, target) => normalizeArray(list).filter(result => sameTargetRefs(targetLookupRefs(result?.target ?? {}), targetLookupRefs(target)));
  const reached = new Map(completedTargetRefs(state)
    .filter(target => target && ![saveResolution, attackResolution].some(resolved => at(resolved?.results, target).some(({code}) => code === "TARGET_SKIPPED")))
    .map(target => [String(target.tokenId ?? target.uuid ?? target.actorRef ?? ""), target]));
  if ( !reached.size ) return [];
  const own = await fromUuid?.(String(state.source?.tokenRef ?? "")) ?? null;
  // What its hits show is told to each creature apart (`shown`).
  const {tags, data: {actionDefinitionId, castLevel}} = actionCompletedEvent({state: attackResolution
    ? {...state, results: {...state.results, attackResolution: {...attackResolution, hits: []}}} : state});
  const user = state.source ? idsOf(state.source) : null;
  const runs = await Promise.all([...reached].map(async ([key, target]) => {
    const placed = own?.parent?.tokens?.get?.(target.tokenId) ?? await fromUuid?.(String(target.uuid ?? target.actorRef ?? "")) ?? null;
    const actor = placed?.actor ?? placed;
    if ( !answersEvent(actor, AUTOMATION_EVENT_TYPES.ACTION_RECEIVED) || deadCreature(actor) ) return [];
    const self = Boolean(options?.actor?.uuid) && (actor.uuid === options.actor.uuid);
    const hits = at(attackResolution?.hits, target);
    const shown = attackEventTags({...state, results: {...state.results, attackResolution: {...attackResolution, hits}}}, state.input ?? {});
    return automation.dispatch(AUTOMATION_EVENT_TYPES.ACTION_RECEIVED, {actor, token: placed?.actor ? placed : creatureToken(actor),
      tags: [...new Set([...tags, ...shown])], targets: user ? [user] : [],
      data: {self, actionDefinitionId, castLevel, resolutionId: state.id ?? null,
        ...(attackResolution ? {hitsOnTarget: hits.length, missesOnTarget: at(attackResolution.misses, target).length} : {})},
      key: `${resolutionId ?? state.id ?? ""}:reached:${key}`, initiatorUserId: self ? initiatorUserId : null});
  }));
  return runs.flat();
}

/**
 * A cast a counter stopped (counteredCastEvent's `cast`, for an Action a user used): its creature's `action.cast`
 * Triggers, as reportActionCompleted runs them, keyed by its resolution, so never twice for it.
 */
export async function reportCountered({resolutionId, options, state, initiatorUserId=null}={}, cast, {automation,
  fromUuid=globalThis.fromUuid}={}) {
  const actor = options?.actor ?? null;
  if ( !actor || !automation || !cast ) return [];
  const token = await fromUuid?.(String(state?.source?.tokenRef ?? "")) ?? null;
  return automation.dispatch("action.cast", {actor, token, ...cast, key: String(resolutionId ?? state?.id ?? ""), initiatorUserId});
}

/**
 * A completed reaction (the coordinator's afterChildResumed, `parent` the Action it answers as it resumed): an Action its
 * creature used, so reportActionCompleted runs the Actions it uses and its creature's `action.cast` (Shield, Counterspell)
 * and `action.completed` Triggers (Beguiling Magic after a reaction's spell), on behalf of the user who answered it, keyed
 * by its own resolution; a use with `when: "missed"` only when that Action missed the creature its event names
 * (answeredMissed). A declined reaction ("Not now") did nothing.
 */
export async function reportReactionCompleted({resolutionId, state, parent=null, actor, initiatorUserId=null}={}, {automation,
  fromUuid=globalThis.fromUuid}={}) {
  if ( !state?.actionDefinition || configurationDeclined(state.configuration) ) return [];
  return reportActionCompleted({resolutionId, options: {actor}, state, initiatorUserId, answered: {missed: answeredMissed(state, parent)}},
    {automation, fromUuid});
}

/**
 * Whether the Action a reaction answers (`parent`, as it resumed after the reaction) ended up missing the creature the
 * reaction's event names first (Glorious Defense's "If the attack misses"): an attack outcome listing it among its misses
 * and not its hits. False with no parent or no attack.
 */
export function answeredMissed(child, parent) {
  const target = child?.sourceEvent?.targets?.[0];
  const outcome = parent?.results?.attackResolution;
  if ( !target || !outcome ) return false;
  const refs = targetLookupRefs(target);
  // Of several rolls at it (rays), only the one its event showed, which is the one a reaction lowers.
  const instance = child?.sourceEvent?.data?.attackResults?.[0]?.targetContext?.instance;
  const names = entry => sameTargetRefs(targetLookupRefs(entry?.target ?? {}), refs)
    && ((instance == null) || (entry?.targetContext?.instance === instance));
  return (outcome.misses ?? []).some(names) && !(outcome.hits ?? []).some(names);
}

/** The spell an Action is part of: its converted source (a spell's Actions, its follow-ups included, share it). */
const spellKey = action => action?.flags?.wildpath?.source?.id ?? null;

/**
 * A spell cast with a slot: the level, kept on its caster under the spell (`flags.wildpath.castLevels`), for its
 * follow-ups (castLevelChoices). A declined one (a stored cast's "Not now") cast nothing, so records nothing.
 */
export async function recordCastLevel({options, state}={}) {
  const actor = options?.actor ?? null;
  const key = spellKey(options?.action);
  // A follow-up is cast at no level: recorded as 0, it would lose its spell's (Vampiric Touch again, upcast).
  const level = Number(state?.configuration?.castingLevel ?? NaN);
  if ( !key || !Number.isFinite(level) || configurationDeclined(state?.configuration) || !(state?.actionDefinition?.tags ?? []).includes("spell") || (typeof actor?.setFlag !== "function") ) return;
  if ( actor.flags?.wildpath?.castLevels?.[key] !== level ) await actor.setFlag("wildpath", `castLevels.${key}`, level);
}

/**
 * A follow-up's `fromCast` choices (Flame Blade's attack, Move Mark): the level its spell was last cast at by this
 * creature, else the lowest it offers (its spell's own level). Null when it has none. `item`: the Item an Action the
 * authority runs is for (a Trigger's), whose spell it is when the Action names none of its own.
 */
export function castLevelChoices(definition, action, actor, item=null) {
  const choices = (definition?.configuration ?? []).filter(choice => choice?.fromCast);
  if ( !choices.length ) return null;
  const recorded = Number(actor?.flags?.wildpath?.castLevels?.[spellKey(action) ?? spellKey(item)]);
  return Object.fromEntries(choices.map(choice => {
    const levels = (choice.options ?? []).map(option => Number(option.value)).filter(Number.isFinite);
    return [choice.id, levels.includes(recorded) ? recorded : Math.min(...levels)];
  }));
}

/**
 * The options a `draw.noRepeat: "turn"` draw gave its creature this combat turn, as `[definition id, option id]` pairs
 * in `flags.wildpath.drawnTurn` (`{turn, drawn}`; a list, since an object keyed by id would keep a stale turn's keys
 * when merged): appended within a turn, replaced on a new one. Outside combat nothing is recorded (Q98 default).
 */
export async function recordDrawnTurn({options, state}={}, {game=globalThis.game}={}) {
  const actor = options?.actor ?? null;
  const turn = combatTurnKey(actor, game);
  const definition = state?.configuration?.effectiveDefinition ?? state?.actionDefinition ?? null;
  const byTarget = state?.results?.drawResolution?.byTarget;
  if ( !turn || !definition?.draw?.noRepeat || !byTarget || (typeof actor?.setFlag !== "function") ) return;
  const record = actor.flags?.wildpath?.drawnTurn;
  const earlier = (record?.turn === turn) ? normalizeArray(record.drawn) : [];
  const fresh = [...new Set(Object.values(byTarget).flat())].map(id => [definition.id, id])
    .filter(([, id]) => !earlier.some(([definitionId, drawn]) => (definitionId === definition.id) && (drawn === id)));
  if ( fresh.length ) await actor.setFlag("wildpath", "drawnTurn", {turn, drawn: [...earlier, ...fresh]});
}

/** The option ids `actor` drew this combat turn with the Action `definitionId` (recordDrawnTurn). */
export function drawnThisTurn(actor, definitionId, game=globalThis.game) {
  const record = actor?.flags?.wildpath?.drawnTurn;
  const turn = combatTurnKey(actor, game);
  return (turn && (record?.turn === turn)) ? normalizeArray(record.drawn)
    .filter(([id]) => id === definitionId).map(([, option]) => option) : [];
}

/**
 * A use tagged NO_LEVELED_SPELL_AFTER (Quickened Spell's) this combat turn: its creature's `flags.wildpath.quickenedTurn`
 * becomes that turn, and it can't cast another spell of level 1+ this turn (the authority refuses it; the action bar greys it).
 */
export async function recordQuickened({options, state}={}, {game=globalThis.game}={}) {
  const actor = options?.actor ?? null;
  const turn = combatTurnKey(actor, game);
  const definition = state?.configuration?.effectiveDefinition ?? state?.actionDefinition ?? null;
  if ( !turn || !definition?.tags?.includes(NO_LEVELED_SPELL_AFTER) || (typeof actor?.setFlag !== "function") ) return;
  if ( actor.flags?.wildpath?.quickenedTurn !== turn ) await actor.setFlag("wildpath", "quickenedTurn", turn);
}

/** A cast option taken at no cost (its tag FREE_OPTION) is used up for this combat turn: `flags.wildpath.onceUsed.<tag>`. */
export async function recordFreeOption({options, state}={}, {game=globalThis.game}={}) {
  const actor = options?.actor ?? null;
  const turn = combatTurnKey(actor, game);
  const tag = (state?.configuration?.effectiveDefinition?.tags ?? []).find(entry => entry.startsWith(FREE_OPTION));
  if ( turn && tag && (typeof actor?.setFlag === "function") ) await actor.setFlag("wildpath", "onceUsed", {[tag]: turn});
}

/**
 * A Magic action taken this combat turn (2024: casting a spell with the Action): its creature's
 * `flags.wildpath.magicTurn` becomes that turn (requiresContext's `magicActionThisTurn`: Boon of Dimensional Travel). A
 * spell Quickened to a Bonus Action is not one.
 */
export async function recordMagicTurn({options, state}={}, {game=globalThis.game}={}) {
  const actor = options?.actor ?? null;
  const turn = combatTurnKey(actor, game);
  const definition = state?.configuration?.effectiveDefinition ?? state?.actionDefinition ?? null;
  if ( !turn || (typeof actor?.setFlag !== "function") || !definition?.tags?.includes("spell")
    || !(definition.costs?.allOf ?? []).some(cost => cost?.capability === "action") ) return;
  if ( actor.flags?.wildpath?.magicTurn !== turn ) await actor.setFlag("wildpath", "magicTurn", turn);
}

/** Whether it rolled its attack with no confirmed target (Q167 (c)): nothing judged it, but it was an attack. */
function attackedNobody(state) {
  return Boolean(state?.input?.context?.untargeted && state.input.attack?.roll);
}

/**
 * With shared turns on, a creature that used an Action, even a free one, this combat turn: `flags.wildpath.actedTurn` becomes that
 * turn, so nobody takes it over any more (goNext's `now`). Not one the authority runs by itself (a Trigger's as the turn starts).
 */
export async function recordActed({options, used=false}={}, {game=globalThis.game}={}) {
  const actor = options?.actor ?? null;
  if ( !used || (typeof actor?.setFlag !== "function") || (game?.settings?.get?.("wildpath", "sharedTurns") !== true) ) return;
  const turn = combatTurnKey(actor, game);
  if ( turn && (actor.flags?.wildpath?.actedTurn !== turn) ) await actor.setFlag("wildpath", "actedTurn", turn);
}

/**
 * An attack roll made this combat turn: its creature's `flags.wildpath.attackTurn` becomes that turn, which Reckless
 * Attack's `requires` reads ("your first attack roll on your turn": requiresContext). Outside combat nothing is recorded.
 */
export async function recordAttackTurn({options, state}={}, {game=globalThis.game}={}) {
  const actor = options?.actor ?? null;
  const turn = combatTurnKey(actor, game);
  if ( !turn || (typeof actor?.setFlag !== "function") || !(state?.results?.attackResolution?.ok || attackedNobody(state)) ) return;
  if ( actor.flags?.wildpath?.attackTurn !== turn ) await actor.setFlag("wildpath", "attackTurn", turn);
}

/**
 * A completed attack's turns to hostility (Q47: a neutral attacker's, to each attacked creature's side; a neutral attacked
 * creature's, to its attacker's), recorded on their Combat (recordTurnedHostile). Only an attack that went ahead: one
 * refused for range or payment, or stopped, completes nothing and records nothing.
 */
export async function recordAttackHostility({state}={}, {game=globalThis.game, fromUuid=globalThis.fromUuid}={}) {
  const attacked = (state?.results?.attackResolution?.results ?? []).filter(result => result?.ok !== false)
    .map(result => result?.target?.tokenId).filter(Boolean);
  if ( !attacked.length ) return false;
  const sourceToken = await fromUuid?.(String(state?.source?.tokenRef ?? ""));
  const tokens = sourceToken?.parent?.tokens;
  return recordTurnedHostile(sourceToken, attacked.map(id => tokens?.get?.(id) ?? [...(tokens ?? [])].find(token => token.id === id)), game);
}

/**
 * An Action giving its creature the Items its choice picked (`grantItems`: Circle of the Land Spells, as each Long Rest
 * ends): once it completes, granted by the feature whose rule the Action is (or the Action Item itself), which keeps the
 * choice (`flags.wildpath.grantChoice.<choiceId>`) so a level-up brings its rows to the new level (grantItemsFor). One with
 * `items`, `quantity`, `lasts` or `replaces`, or a compendium spell its choice picked, gives a batch each time (grantBatch).
 */
export async function grantChosenItems({options, state}={}, deps={}) {
  const spec = state?.actionDefinition?.grantItems;
  const actor = options?.actor ?? null;
  const value = spec ? chosenFormRef({choiceId: spec.choiceId}, state.configuration?.choices) : null;
  const batch = isBatchGrant(spec) && !configurationDeclined(state.configuration);
  if ( !(batch || spec?.options?.[value]) || (typeof actor?.createEmbeddedDocuments !== "function") ) return null;
  const id = state.actionDefinition.id;
  const granter = [...(actor.items ?? [])].find(item => (item.system?.ruleElements ?? []).some(rule => rule?.data?.action?.id === id))
    ?? actor.items?.get?.(options.action?.id) ?? null;
  if ( !granter ) return null;
  if ( batch ) {
    // A picked spell must be one its choice offers: the value comes from the client that asked.
    const offered = state.actionDefinition.configuration?.find(choice => choice?.id === spec.choiceId)?.options?.some(option => option?.value === value);
    const uuids = spec.items ?? (spec.options ? grantedRows(actor, spec, value) : offered ? value.split(",") : []);
    return uuids.length ? grantBatch(actor, granter, spec, uuids, {...deps, actionId: id, castLevel: castLevelOf(state)}) : null;
  }
  if ( (granter.flags?.wildpath?.grantChoice?.[spec.choiceId] !== value) && (typeof granter.update === "function") ) {
    await granter.update({[`flags.wildpath.grantChoice.${spec.choiceId}`]: value});
  }
  return grantItemsFor(actor, granter, spec, value, deps);
}

/**
 * A spell cast into gear (`storeSpell`: Ring of Spell Storing): the spell its `choiceId` choice picked, at the level its
 * slot paid, joins the gear that brought this Action (its `grantedBy`) as a held spell (heldSpellEntry), in the gear's
 * `grantedActions` and as an Action Item of its creature, while the gear's held levels with it fit `capacity`; otherwise
 * "the spell is expended without effect" (the GM is told). With `replaces` the spells it held go once it fits alone.
 * Returns the created Items, or null.
 */
export async function storeHeldSpell({options, state}={}, {randomID=globalThis.foundry?.utils?.randomID}={}) {
  const spec = state?.actionDefinition?.storeSpell;
  const actor = options?.actor ?? null;
  if ( !spec || configurationDeclined(state.configuration) || (typeof actor?.createEmbeddedDocuments !== "function") ) return null;
  const gear = actor.items?.get?.(options.action?.flags?.wildpath?.grantedBy ?? "") ?? null;
  const spell = actor.items?.get?.(chosenFormRef({choiceId: spec.choiceId}, state.configuration?.choices) ?? "") ?? null;
  const level = Number(state.configuration?.castingLevel);
  if ( !gear || !spell?.system?.definition || !Number.isInteger(level) ) return null;
  if ( ((spec.replaces ? 0 : heldLevels(gear)) + level) > spec.capacity ) {
    gmNotice("WILDPATH.NOTICE.HeldSpellFull", {gear: gear.name, name: spell.name, level});
    return null;
  }
  const entry = heldSpellEntry(spell, actor, level, {gear, randomID});
  const carried = gear.flags?.wildpath?.grantedActions ?? [];
  const gone = new Set(spec.replaces ? carried.map(each => each?.system?.definition).filter(definition => definition?.held).map(definition => definition.id) : []);
  await gear.update({"flags.wildpath.grantedActions": [...carried.filter(each => !gone.has(each?.system?.definition?.id)), entry]});
  const replaced = gone.size ? [...actor.items].filter(item => (item.flags?.wildpath?.grantedBy === gear.id) && gone.has(item.system?.definition?.id)) : [];
  if ( replaced.length ) await actor.deleteEmbeddedDocuments("Item", replaced.map(item => item.id));
  return actor.createEmbeddedDocuments("Item", [{...entry, flags: {wildpath: {grantedBy: gear.id}}}]);
}

/**
 * A held spell cast (`held`) leaves its gear: its entry in the gear's `grantedActions` and its Action Item. A reaction's
 * (no `options.action`) is found on its creature by its definition id, unique to each held copy.
 */
export async function releaseHeldSpell({options, state}={}) {
  const id = state?.actionDefinition?.id;
  const action = options?.action ?? [...(options?.actor?.items ?? [])].find(item => id && (item.system?.definition?.id === id)) ?? null;
  if ( !state?.actionDefinition?.held || configurationDeclined(state.configuration) || !action?.actor ) return;
  const gear = action.actor.items?.get?.(action.flags?.wildpath?.grantedBy ?? "") ?? null;
  const carried = gear?.flags?.wildpath?.grantedActions ?? [];
  const kept = carried.filter(entry => entry?.system?.definition?.id !== action.system?.definition?.id);
  if ( kept.length !== carried.length ) await gear.update({"flags.wildpath.grantedActions": kept});
  await action.delete?.();
}

/** The Item uuids a `grantItems` option has up to its creature's `class` level; every row without a class. */
function grantedRows(actor, spec, value) {
  const level = !spec.class ? Infinity : (actor.system?.classes ?? []).filter(entry => (entry?.id ?? entry?.identifier) === spec.class)
    .reduce((sum, entry) => sum + (Number(entry.level ?? entry.levels) || 0), 0);
  return Object.entries(spec.options[value] ?? {}).filter(([at]) => Number(at) <= level).flatMap(([, uuids]) => uuids);
}

/**
 * The Items `granter`'s `grantItems` option `value` gives its creature: its rows up to the `class` level (every row
 * without one), granted by `granter`, so they go with it and a spell among them is always prepared. What the other options
 * gave before goes; what both give stays. Its Items' own Actions come with them (WildPathItem#addGrantedActions).
 */
export async function grantItemsFor(actor, granter, spec, value, {fromUuid=globalThis.fromUuid, game=globalThis.game}={}) {
  if ( !spec?.options?.[value] ) return null;
  const wanted = grantedRows(actor, spec, value);
  const offered = new Set(Object.values(spec.options).flatMap(entry => Object.values(entry ?? {}).flat()));
  const sourceOf = item => item._stats?.compendiumSource ?? null;
  const held = [...(actor.items ?? [])].filter(item => (item.flags?.wildpath?.grantedBy === granter.id) && offered.has(sourceOf(item)));
  const stale = held.filter(item => !wanted.includes(sourceOf(item))).map(item => item.id);
  if ( stale.length ) await actor.deleteEmbeddedDocuments("Item", stale);
  const documents = (await Promise.all(wanted.filter(uuid => !held.some(item => sourceOf(item) === uuid)).map(uuid => fromUuid?.(uuid))))
    .filter(Boolean);
  if ( !documents.length ) return null;
  return actor.createEmbeddedDocuments("Item", documents.map(document => {
    const data = game.items.fromCompendium(document);
    return {...data, flags: {...data.flags, wildpath: {...data.flags?.wildpath, grantedBy: granter.id}}};
  }));
}

/**
 * The form a transform names: fixed, or its configuration choice's option (a resolved configuration lists selections,
 * each naming its choice; a used one maps choice ids to the option).
 */
function chosenFormRef(spec, choices) {
  const chosen = !spec.choiceId ? null : Array.isArray(choices) ? choices.find(entry => entry?.id === spec.choiceId)
    : choices?.[spec.choiceId];
  return spec.formRef ?? (typeof chosen === "string" ? chosen : chosen?.value ?? chosen?.optionId ?? null);
}

/**
 * A transform's `formFrom: "target"` body (a possession): the Token of its target (the first that failed its save; with
 * no save, the first) on its user's Scene, whose own Actor, synthetic or not, is the form.
 */
async function targetToken(state, target, fromUuid) {
  const scene = (await fromUuid?.(String(state.source?.tokenRef ?? "")))?.parent;
  return scene?.tokens?.get?.(String(target?.tokenId ?? "")) ?? null;
}

/**
 * Where a possession's creature stands in for its body (`transform.inPlace`): its user's acting Token, the body's Token
 * (the Action's `swap` trades them next), the group of effects this use gave the body (effectGroupKey: its Action and
 * its giver), which its ending ends without naming any of them, and where the acting Token stands now (`from`: the
 * body's Token stands there once the swap has run, which is how the ending tells it did).
 */
async function inPlaceRecord(state, token, actor, fromUuid) {
  const given = effectsFrom(token.actor, actor)
    .find(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.actionDefinitionId === state.actionDefinition.id);
  const source = await fromUuid?.(String(state.source?.tokenRef ?? ""));
  return {tokenUuid: state.source?.tokenRef ?? null, formTokenUuid: token.uuid ?? null, formEffectGroup: given ? effectGroupKey(given) : null,
    from: source ? {x: source.x, y: source.y} : null};
}

/** What a transform's creature keeps and takes of its form, as `WildPathActor#transform` reads it. */
const transformationPolicy = spec => ({...(spec.takes ? {takes: spec.takes} : {}), ...(spec.keepItemTypes ? {keepItemTypes: spec.keepItemTypes} : {}),
  ...(spec.keepsSpellcasting ? {keepsSpellcasting: true} : {}), ...(spec.status ? {status: spec.status} : {}),
  ...(Array.isArray(spec.copies) ? {copies: spec.copies} : {}), ...(["form", "fresh"].includes(spec.hitPoints) ? {hitPoints: spec.hitPoints} : {})});

/** A creature's level, else its Challenge Rating: what a form's Challenge Rating may not exceed (Polymorph, Shapechange). */
const creatureRank = creature => Number(creature?.system?.details?.level ?? creature?.system?.details?.threat) || 0;

/**
 * Why a form is beyond its creature's limits, or null (2014 Wild Shape: CR 1/4 and no Fly or Swim Speed until druid
 * level 4, CR 1/2 and no Fly Speed until 8, then CR 1). `limits`: `{class, rows: {level: {cr, fly, swim}}}`; the row for
 * its class level. A row without `swim` allows swimming. `{challenge: "self"}` (2024 Shapechange): no Challenge Rating
 * above its creature's level or Challenge Rating. `{challenge: <number>}` (Animal Shapes' 4): none above that.
 */
export function formBeyondLimits(limits, actor, form) {
  const name = form?.name ?? "";
  const said = (key, data, words) => globalThis.game?.i18n?.format?.(key, {form: name, ...data}) ?? words;
  const challenge = Number(form?.flags?.wildpath?.source?.challenge ?? form?.system?.details?.threat ?? 0);
  if ( limits?.challenge === "self" ) {
    const rank = creatureRank(actor);
    return (challenge > rank) ? said("WILDPATH.TRANSFORMATION.BeyondChallenge", {challenge, rank},
      `${name} (CR ${challenge}) is beyond level or CR ${rank}.`) : null;
  }
  if ( typeof limits?.challenge === "number" ) {
    return (challenge > limits.challenge) ? said("WILDPATH.TRANSFORMATION.BeyondChallengeCap", {challenge, cap: limits.challenge},
      `${name} (CR ${challenge}) is beyond CR ${limits.challenge}.`) : null;
  }
  if ( !limits?.rows ) return null;
  const level = (actor?.system?.classes ?? []).filter(entry => (entry?.id ?? entry?.identifier) === limits.class)
    .reduce((sum, entry) => sum + (Number(entry.level ?? entry.levels) || 0), 0);
  const row = Object.entries(limits.rows).filter(([at]) => Number(at) <= level).sort((a, b) => Number(b[0]) - Number(a[0]))[0]?.[1];
  const at = {class: limits.class, level};
  if ( !row ) return said("WILDPATH.TRANSFORMATION.NoFormYet", at, `${name}: no form yet at ${limits.class} level ${level}.`);
  if ( challenge > Number(row.cr) ) return said("WILDPATH.TRANSFORMATION.BeyondLevel", {...at, challenge, cap: row.cr},
    `${name} (CR ${challenge}) is beyond CR ${row.cr} at ${limits.class} level ${level}.`);
  const moves = mode => [...(form?.items ?? [])].some(item => (item.system?.ruleElements ?? [])
    .some(rule => (rule.type === "GrantMovement") && (rule.data?.mode === mode)));
  if ( !row.fly && moves("fly") ) return said("WILDPATH.TRANSFORMATION.NoFly", at,
    `${name} has a Fly Speed, not allowed at ${limits.class} level ${level}.`);
  if ( (row.swim === false) && moves("swim") ) return said("WILDPATH.TRANSFORMATION.NoSwim", at,
    `${name} has a Swim Speed, not allowed at ${limits.class} level ${level}.`);
  return null;
}

/**
 * When a condition that ends concentration (Incapacitated: Stunned, Unconscious, Dead) reaches a creature, every
 * effect it sustains ends, its lasting concentration areas included (their marker's deletion removes the
 * Region), and so do its lasting areas that end when it is Incapacitated (`persistence.endsWhen: "sourceIncapacitated"`; Unconscious or
 * Dead, `"sourceUnconscious"`,
 * through the areas adapter's endWithSource). A sustained effect names its source by Actor or Token ref. Last, its own
 * effects that end when it is Incapacitated (`incapacitated`: a Rage), and those it gave that end so (`of: "source"`: Turn
 * Undead's). Returns the uuids ended.
 */
export async function endConcentrationOnIncapacitation(effect, game=globalThis.game, areas=null) {
  if ( !WILDPATH.CONDITIONS[effect?.system?.type]?.endsConcentration ) return [];
  if ( game?.users?.activeGM?.id !== game?.user?.id ) return [];
  const actor = effect.parent;
  if ( !actor?.uuid ) return [];
  // An area that fails to end must not keep what it sustains alive: end those anyway, then report the failure.
  let failure = null;
  try {
    await areas?.endWithSource(actor, "sourceIncapacitated", ...(["unconscious", "dead"].includes(effect.system.type) ? ["sourceUnconscious"] : []));
  } catch (error) {
    failure = error;
  }
  const ended = await endSustained(actor, game);
  ended.push(...await endWhere(new Set([actor, ...creaturesWithEffects(game)]), (entry, holder) =>
    (((holder === actor) && endsIncapacitated(entry, "self", effect.system.type))
      || (endsIncapacitated(entry, "source", effect.system.type) && effectsFrom(holder, actor, game, {disabled: true}).includes(entry))) ? "incapacitated" : null));
  if ( failure ) throw failure;
  return ended;
}

/**
 * Whether `effect` ends once its creature (`of: "self"`) or its giver (`"source"`) is Incapacitated, by `conditionId`: one that
 * names some (`status`: Warding Bond's Unconscious or Dead) only by those, one with `where` only while that holds for its creature
 * (Rage's, without Persistent Rage).
 */
const endsIncapacitated = (effect, of, conditionId=null) => effectEndings(effect).some(ending => (ending.when === "incapacitated") && ((ending.of ?? "self") === of)
  && (!conditionId || !ending.status || [ending.status].flat().includes(conditionId))
  && (!ending.where || evaluatePredicate(ending.where, {actor: effect.parent}).ok));

/** Ends each effect on `holders` for which `endingOf(effect, holder)` names the ending that ends it; their uuids. */
async function endWhere(holders, endingOf) {
  const ended = [];
  for ( const holder of holders ) {
    // One blow brings several such conditions, each with its own hook (Unconscious, then Dead).
    const ending = collectionContents(holder.effects).filter(effect => !statusEndingsPending.has(`${holder.uuid}.${effect.id}`))
      .map(effect => ({effect, when: endingOf(effect, holder)})).filter(entry => entry.when);
    if ( !ending.length ) continue;
    await endOnce(holder, ending);
    ended.push(...ending.map(({effect}) => effect.uuid));
  }
  return ended;
}

/**
 * A Token deleted, its creature not taken to another Scene (the runtime's deleteToken hook), on the active GM.
 * - An unlinked Token's creature is gone: what it sustains ends (its areas and summons through its own markers, which went
 *   with it), then its lasting areas that end with it, then the effects it gave that end once it is Incapacitated or too
 *   far away (a Grapple).
 * - A linked one's creature lives on and keeps its spells: with no Token left on that Scene, only the effects it gave that
 *   end by distance do, unless both stand together on another Scene.
 * shortcut: undoing the deletion brings none of it back.
 * shortcut: while a duplicated Scene has a Token of the same id, deleting either ends nothing, until effects name their
 * source with its Scene.
 */
export async function endWithDeletedToken(token, {areas, summons, game=globalThis.game}={}) {
  if ( game?.users?.activeGM?.id !== game?.user?.id ) return [];
  const actor = token?.actor;
  if ( !actor?.uuid ) return [];
  // The Token is off its Scene already, so its refs are read from it.
  const giver = {uuid: actor.uuid, id: actor.id, token};
  const given = (effect, holder) => effectsFrom(holder, giver, game, {disabled: true}).includes(effect)
    || (effectGiverActor(effect, globalThis.fromUuidSync, game)?.uuid === actor.uuid);
  const far = effect => endsOn(effect, "sourceFar");
  if ( token.actorLink ) {
    const standsOn = (creature, scene) => collectionContents(scene?.tokens)
      .some(entry => creature.token ? (entry.id === creature.token.id) && (creature.token.parent === scene) : entry.actorLink && (entry.actorId === creature.id));
    if ( standsOn(actor, token.parent) ) return [];
    const scenes = collectionContents(game.scenes).filter(scene => standsOn(actor, scene));
    const left = creaturesWithEffects(game).filter(holder => (holder.uuid !== actor.uuid)
      && !scenes.some(scene => standsOn(holder, scene)));
    return endWhere(left, (effect, holder) => (far(effect) && given(effect, holder)) ? "sourceFar" : null);
  }
  // A duplicated Scene's Tokens keep their ids, and what a creature gave names its Token by id alone.
  if ( collectionContents(game.scenes).some(scene => (scene !== token.parent) && scene.tokens?.get(token.id)) ) return [];
  const ended = [];
  const refs = creatureRefs(actor, game);
  const steps = [
    ...collectionContents(actor.effects).filter(effect => sustainsEffect(actor, effect, actor, refs, game))
      .flatMap(effect => [() => areas?.onEffectDeleted(effect), () => summons?.onEffectDeleted(effect)]),
    async () => ended.push(...await endSustained(actor, game)),
    ...AREA_SOURCE_ENDINGS.map(ending => () => areas?.endWithSource(actor, ending)),
    async () => ended.push(...await endWhere(creaturesWithEffects(game), (effect, holder) =>
      ((far(effect) || endsIncapacitated(effect, "source")) && given(effect, holder)) ? (far(effect) ? "sourceFar" : "incapacitated") : null))
  ];
  // One that fails must not keep the rest alive; the first failure is reported.
  const failures = [];
  for ( const step of steps ) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if ( failures.length ) throw failures[0];
  return ended;
}

/**
 * A source that failed the check to keep the concentration its Action started (its own damage: Overchannel's backlash)
 * loses it: what it sustains once the Action completes, its lasting area's, summons' and marker's effects. Its earlier
 * concentration ended first (`endEarlierConcentration`), and the pipeline never created that concentration's effects.
 * Of several kept, only the one this Action started. A source Incapacitated or killed within its Action (a reaction to its
 * hit) keeps nothing that ends so either: its Grappled landed after that condition did.
 */
export async function endLostConcentration({options, state}={}, {game=globalThis.game, areas=null}={}) {
  const actor = options?.actor;
  if ( !actor?.uuid ) return [];
  const ended = [];
  for ( const effect of collectionContents(actor.effects).filter(entry => !entry.disabled) ) {
    ended.push(...await endConcentrationOnIncapacitation(effect, game, areas));
  }
  if ( state?.results?.concentrationResolution?.startedLost ) ended.push(...await endSustained(actor, game, state.input?.concentrationCast ?? null));
  return ended;
}

/**
 * Each creature whose Concentration check this Action's damage broke loses all it sustains (of several casts kept, the one
 * checked): the check's own commit ends
 * the conditions, and this the markers (a lasting area's, its summons', an unautomated spell's) and the forms it gave.
 */
export async function endFailedConcentration({state}={}, {fromUuid=globalThis.fromUuid, game=globalThis.game}={}) {
  const broken = state?.results?.concentrationResolution?.checks?.breakEvents ?? [];
  const ended = [];
  for ( const {actorRef: ref, cast=null} of new Map(broken.map(event => [`${event.actorRef}|${event.cast ?? ""}`, event])).values() ) {
    const actor = ref ? await fromUuid?.(ref) : null;
    if ( actor?.uuid ) ended.push(...await endSustained(actor, game, cast));
  }
  return ended;
}

/**
 * An Action that breaks its targets' concentration (`ends.concentration`; with `ends.on`, only those whose save had that
 * outcome: Earthquake's failed saves) ends what each sustains, once it completes. It runs after markCasterConcentration,
 * so a caster that fails its own save loses the concentration this Action just started too.
 */
export async function endBrokenConcentration({state}={}, {fromUuid=globalThis.fromUuid, game=globalThis.game}={}) {
  const targets = state ? brokenConcentrationTargets(state) : [];
  if ( !targets.length ) return [];
  const scene = (await fromUuid?.(String(state.source?.tokenRef ?? "")))?.parent ?? null;
  const ended = [];
  for ( const target of targets ) {
    const actor = scene?.tokens?.get?.(String(target?.tokenId ?? ""))?.actor;
    if ( actor?.uuid ) ended.push(...await endSustained(actor, game));
  }
  return ended;
}

/** The uuids of sustained effects being deleted: a blow that breaks concentration may also knock its creature out, which ends it too. */
const endingSustained = new Set();

/** Ends every effect `actor` sustains, or those of one `cast` it keeps ("" for those that name none); their uuids. */
export async function endSustained(actor, game, cast=null) {
  return deleteSustained(sustainedEffects(actor, game).filter(({effect}) => (cast === null) || (concentrationCast(effect) === cast)));
}

/**
 * Deletes `sustained` (`{holder, effect}`), each creature's together, so what ends with a lost status (Fear's Fleeing with
 * its Frightened) is never deleted twice; their uuids.
 */
async function deleteSustained(sustained) {
  for ( const holder of new Set(sustained.map(entry => entry.holder)) ) {
    // Read again: an earlier holder's ending may have ended these too (an inPlace possession ends its body's group).
    const present = collectionContents(holder.effects);
    const effects = sustained.filter(entry => (entry.holder === holder) && present.includes(entry.effect) && !endingSustained.has(entry.effect.uuid))
      .map(entry => entry.effect);
    if ( !effects.length ) continue;
    for ( const effect of effects ) endingSustained.add(effect.uuid);
    try {
      await holder.deleteEmbeddedDocuments("ActiveEffect", effects.map(effect => effect.id));
    } finally {
      for ( const effect of effects ) endingSustained.delete(effect.uuid);
    }
  }
  return sustained.map(entry => entry.effect.uuid);
}

/**
 * Every effect `actor` sustains by concentration, on any creature, with that creature (`{holder, effect}`): its
 * spells' effects and its lasting areas' and summons' markers (whose ending removes the Region or the summons).
 */
export function sustainedEffects(actor, game=globalThis.game) {
  if ( !actor?.uuid ) return [];
  const refs = creatureRefs(actor, game);
  return creaturesWithEffects(game).flatMap(holder => collectionContents(holder.effects)
    .filter(effect => sustainsEffect(actor, effect, holder, refs, game)).map(effect => ({holder, effect})));
}

/**
 * The enabled effects giving one of `statuses` that `giver` gave, on any creature, with that creature (`{holder, effect}`).
 * Its giver is read from the effect (effectGiverActor), so a copy given from a Token since deleted is still its own.
 */
export function givenEffects(giver, statuses, game=globalThis.game) {
  if ( !giver?.uuid ) return [];
  return creaturesWithEffects(game).flatMap(holder => collectionContents(holder.effects)
    .filter(effect => !effect?.disabled && [...(effect.statuses ?? [])].some(status => statuses.has(status))
      && (effectGiverActor(effect, globalThis.fromUuidSync, game)?.uuid === giver.uuid))
    .map(effect => ({holder, effect})));
}

/**
 * An effect that replaces its giver's earlier copies (`replacesEarlier`: Blessing of the Trickster, a talisman given to a
 * new wearer): once this Action gave a new one (`metadata.resolutionIds` names it), every other copy its user gave, on
 * any creature, ends. A copy is the same effect, by its status (a custom effect's slug, else its Action's and effect's
 * ids); one refreshed in place is the new one. Another giver's are its own (Q64).
 */
export async function endReplacedEffects({options, state}={}, {game=globalThis.game}={}) {
  const definition = state?.actionDefinition;
  const statuses = new Set((definition?.effects ?? []).filter(effect => effect?.replacesEarlier).map(effect => customEffectId(definition.id, effect)));
  if ( !statuses.size || !options?.actor?.uuid || !state?.id ) return [];
  const given = givenEffects(options.actor, statuses, game);
  const isNew = ({effect}) => (effect.flags?.wildpath?.conditionEffect?.metadata?.resolutionIds ?? []).includes(state.id);
  // Only a status this use gave anew: a use that gave none (its target saved) leaves the earlier copy.
  const renewed = new Set(given.filter(isNew).flatMap(({effect}) => [...effect.statuses]));
  const ended = given.filter(entry => !isNew(entry) && [...entry.effect.statuses].some(status => renewed.has(status)));
  for ( const holder of new Set(ended.map(entry => entry.holder)) ) {
    await holder.deleteEmbeddedDocuments("ActiveEffect", ended.filter(entry => entry.holder === holder).map(entry => entry.effect.id));
  }
  return ended.map(entry => entry.effect.uuid);
}

/**
 * The options the runtime prepared from the Action as written, less each one for a part its configuration took away
 * (`state.actionDefinition` is the configured one): a declined "you can" ends no earlier concentration, leaves no
 * lasting area, moves no area and teleports nobody.
 */
export function configuredOptions({options, state}={}) {
  const definition = state?.actionDefinition;
  if ( !options || !definition ) return options;
  const has = {endsConcentration: startsConcentration(definition), persistentArea: Boolean(definition.area?.persistence),
    areaMove: Boolean(definition.moveArea), teleport: Boolean(definition.teleport)};
  const configured = Object.fromEntries(Object.entries(options).filter(([key]) => has[key] ?? true));
  // A target deleted while the Action waited took no share of it (skippedWhenGone), so no follow-up writes to it either.
  const gone = options.persistencePort?.actorGone;
  if ( gone && options.targetActors ) configured.targetActors = Object.fromEntries(Object.entries(options.targetActors)
    .filter(([, target]) => !gone(target?.actor ?? target)));
  return configured;
}

/**
 * The caster's earlier concentration, as it stood when this Action was declared (`endsConcentration`), ends now; save
 * an effect this Action applied again, refreshed in place under the same id (`metadata.resolutionIds`: the same spell
 * recast on the same creature), which its new concentration now sustains.
 */
export async function endEarlierConcentration({options, state}={}, {fromUuid=globalThis.fromUuid}={}) {
  const earlier = [];
  for ( const uuid of options?.endsConcentration ?? [] ) {
    const effect = await fromUuid?.(uuid);
    if ( !effect ) continue;
    if ( state?.id && (effect.flags?.wildpath?.conditionEffect?.metadata?.resolutionIds ?? []).includes(state.id) ) continue;
    earlier.push({holder: effect.parent, effect});
  }
  return deleteSustained(earlier);
}

/**
 * 2024 advantage and disadvantage on an attack roll: the attacker's own (`attack`, `attack.<type>`, the Action's
 * included) and the first target's on attacks against it (`attacked`, `attacked.<type>`), combined so any of
 * each cancel. Predicates see `attack.type` and `attack.adjacent` (the attacker within 5 ft).
 */
/** Each source of an attack's Advantage or Disadvantage against its first target (a reroll adds one more). */
function foundryAttackRollModeSources({actor, action, definition, targetEntries, seenOf}) {
  const type = definition.attack.type ?? null;
  const target = targetEntries[0] ?? null;
  const ability = attackAbility(actor, definition.attack, {tags: definition.tags ?? []});
  // Its rules see all its damage rules do (attackTags: a spell attack, its weapon and the weapon's kind).
  const context = {...seenOf(target), tags: attackTags(actor, definition, {item: action, ability}).tags};
  return attackRollModeSources(actor, target?.actor, {type, statistic: definition.attack.statistic ?? null, item: action, ability, context});
}

/** `{breakdown}`: where a creature's damage modifier comes from (rollRecord), its `damageStatistic`'s (actionCombatStatistics). */
export function damageRecord(actor, token, statistic) {
  return statistic ? {breakdown: rollRecord({roller: actor, token, parts: nameOf => statisticParts(statistic, statistic.ability ?? null, nameOf)})} : {};
}

/** Where an attack roll's number comes from (rollRecord), a declared one's or a reaction's, on `target` with its `sources`. */
export function attackRecord({actor, token, measured=token, target=null, sources=[], item=null, definition, statistic}) {
  // Its close combat counts a foe its player doesn't know of; when only such a one is near, the record doesn't say what is.
  const unseenFoe = Boolean(token && normalizeArray(sources).some(source => source?.id === "close-combat")
    && !closeCombatContext(measured, {item, definition, counts: foe => knownTo(token, foe)}).enemyNear);
  return rollRecord({roller: actor, token, sources: normalizeArray(sources), others: [target], unseenFoe,
    parts: nameOf => recordedAttackParts(statistic, null, nameOf)});
}

/**
 * `{once: <endsWhen>}` when a roll-mode source comes from an effect an attack ends (endEffectsWhenAttacked): the attacker's
 * own that ends when it attacks (Sap: `attacks`; an Invisible condition's, from Invisibility or Hide, but not Greater
 * Invisibility's), or one its target has that ends when attacked (Guiding Bolt: `attacked`, Help, a Vex); else nothing.
 * An ending narrowed to some Actions (`actions`) counts only when this attack's `tags` match it.
 */
function attackSpentSource(source, attacker, target, tags=[]) {
  const parent = source?.source?.parent;
  if ( parent?.type !== "effect" ) return {};
  const effect = holder => [...(holder?.effects ?? [])].find(effect => effect.id === parent.id);
  if ( endsOn(effect(attacker), "attacks", tags) ) return {once: "attacks"};
  const when = effectEndings(effect(target)).map(ending => ending.when)
    .find(entry => entry.startsWith("attacked") && endsOn(effect(target), entry, tags));
  return when ? {once: when} : {};
}

/**
 * High ground (Baldur's Gate 3, the `highGround` world setting, off by default): +2 to an attack roll from 8 feet or more
 * above its target, -2 from 8 feet or more below. Measured between the Tokens' elevations.
 */
export function highGroundBonus(attackerElevation, targetElevation) {
  const difference = (Number(attackerElevation) || 0) - (Number(targetElevation) || 0);
  return difference >= 8 ? 2 : (difference <= -8 ? -2 : 0);
}

function highGroundOn(game) {
  try { return game?.settings?.get("wildpath", "highGround") === true; } catch (_error) { return false; }
}

/**
 * Each target's bonuses, keyed by Token like the targets: to the attack roll against it (`bonusByTarget`: high ground,
 * its own Modifiers, which see the attack as its roll modes do) and to its AC (`defenseBonusByTarget`: its cover), each left out when none applies.
 */
function foundryAttackBonuses({actor, action, definition, targets, targetEntries, game, sourceToken, seenOf}) {
  if ( !sourceToken ) return {};
  const {tags} = attackTags(actor, definition, {item: action, ability: attackAbility(actor, definition.attack, {tags: definition.tags ?? []})});
  const high = highGroundOn(game);
  const bonuses = {};
  const defenses = {};
  targetEntries.forEach((entry, index) => {
    const token = high ? resolveFoundryTargetToken({actor: entry.actor, hint: entry.hint, game, preferredSceneId: sourceToken.parent?.id ?? null}) : null;
    // Its own Modifiers on attacks against it (Sundering Blow's +5), seeing which of its effects this attacker gave it
    // (`from:<status>`: not the barbarian's own attacks).
    const from = sourceToken.actor ? Object.keys(conditionsFrom(entry.actor, sourceToken.actor, game)).map(id => `from:${id}`) : [];
    const own = Number(entry.actor?.getStatistic?.("attacked", {tags: [...tags, ...from], auras: true,
      context: seenOf(entry)})?.totalModifier) || 0;
    const key = targets[index].tokenId ?? targets[index].id;
    const bonus = (token ? highGroundBonus(standingAt(sourceToken).elevation, standingAt(token).elevation) : 0) + own;
    if ( bonus ) bonuses[key] = bonus;
    // Its cover raises its AC (2024), as its card and its Heroic Inspiration question show, not lowers the roll.
    const cover = COVER_BONUS[entry.cover ?? "none"] ?? 0;
    if ( cover ) defenses[key] = cover;
  });
  return {...(Object.keys(bonuses).length ? {bonusByTarget: bonuses} : {}),
    ...(Object.keys(defenses).length ? {defenseBonusByTarget: defenses} : {})};
}

/** The outcome forced on the attack against each target (attackForcedOutcome), keyed by Token like the targets. */
function foundryAttackOutcomes({actor, action, definition, targets, targetEntries, seenOf}) {
  const type = definition.attack.type ?? null;
  const {tags} = attackTags(actor, definition, {item: action, ability: attackAbility(actor, definition.attack, {tags: definition.tags ?? []})});
  const outcomes = {};
  targetEntries.forEach((entry, index) => {
    const judged = {type, attacker: actor, definition, item: action, context: {...seenOf(entry), tags}};
    const forced = attackForcedOutcome(entry.actor, judged);
    if ( forced ) outcomes[targets[index].tokenId ?? targets[index].id] = forced;
  });
  return Object.keys(outcomes).length ? outcomes : null;
}

/** Whether a creature is missing Hit Points (Colossus Slayer). */
export function targetDamaged(actor) {
  const health = actor?.system?.resources?.health;
  return Number.isFinite(Number(health?.value)) && (Number(health.value) < Number(health.max));
}

/** Whether a creature is Bloodied, at half its Hit Points or fewer (Warrior's Wrath), as the `bloodied` predicate reads it. */
export function targetBloodied(actor) {
  const health = actor?.system?.resources?.health;
  return (Number(health?.max) > 0) && ((Number(health.value) || 0) <= (Number(health.max) / 2));
}

/**
 * What the rules of `definition`'s attack see of its target `entry` (attackFacts), its bonuses, damage and roll modes alike:
 * also a ranged one beside an enemy (closeCombatContext, `counts` leaving out foes), beyond its normal range, or underwater.
 * Used from another space, it is measured from there and seen from `viewer` (actingSight).
 */
function attackContext(definition, spatial, entry, game, sourceToken, attacker=null, {item=null, counts, measured=sourceToken, viewer=measured}={}) {
  const token = entry ? resolveFoundryTargetToken({actor: entry.actor, hint: entry.hint, game,
    preferredSceneId: sourceToken?.parent?.id ?? null}) : null;
  const source = spatial?.context?.sourceFootprint ?? null;
  const footprint = source && token?.parent
    ? createFoundryV14TacticalGridAdapter({scene: token.parent}).tokenToSpace(token) : null;
  const distance = footprint?.ok ? feetApart(source, footprint.footprint, spatial.context.gridDistance) : null;
  const facts = attackFacts({type: definition.attack?.type ?? null, attacker, target: entry?.actor ?? null, attackerToken: sourceToken,
    targetToken: token, distance, game});
  if ( measured !== sourceToken ) Object.assign(facts.attack, actingSight({attacker, target: entry?.actor ?? null, measured, viewer, targetToken: token}));
  if ( definition.attack ) Object.assign(facts.attack, closeCombatContext(measured, {item, definition, counts}),
    longRangeContext(definition, distance), underwaterContext(measured, definition));
  return facts;
}

/**
 * What RuleElement predicates see about an attack on one target, a declared one or a reaction's: its type, whether it is
 * within 5 ft, the conditions the attacker has from that target (`fromTarget.grappled`) and the target from the attacker
 * (`fromAttacker`, a Vex), whether one of the attacker's allies stands within 5 ft of it (`allyNearTarget`, Pack Tactics),
 * and whether the attacker stands in sunlight (`inSunlight`). `distance`: feet between the two footprints (a target in its
 * attacker's own 15-foot Emanation, Conjure Minor Elementals), null when not measured. `footprint`: where the target is
 * when that isn't where its Token stands (a mover judged at its step).
 * @param {{type: string|null, attacker: object|null, target: object|null, attackerToken: object|null, targetToken: object|null,
 *   distance: number|null, footprint?: object|null, game: object}} options
 */
export function attackFacts({type, attacker, target, attackerToken, targetToken, distance, footprint=null, game}) {
  // A summoned attacker's summoner, by its Token's summon link.
  const summoner = summonerFromToken(attackerToken);
  return {attack: {type, ...(distance === null ? {} : {adjacent: distance <= 5, distance}),
    ...((attacker && target) ? attackSight({attacker, target, attackerToken, targetToken, distance}) : {}),
    // Whether an illusion around the target doesn't fool the attacker (Blur).
    undeceived: piercesIllusion(attacker, {distance, observed: target}),
    fromTarget: conditionsFrom(attacker, target, game), fromAttacker: conditionsFrom(target, attacker, game),
    // ... and from its summoner (`fromSummoner`: a beast's extra damage against its ranger's Hunter's Mark, Bestial Fury).
    fromSummoner: summoner ? conditionsFrom(target, summoner, game) : {},
    allyNearTarget: allyNearTarget(attackerToken, targetToken, footprint), targetDamaged: targetDamaged(target), targetBloodied: targetBloodied(target),
    // An ally of the attacker Helped against this target (2024 Help: its Distracted).
    helpedByAlly: helpedByAlly(attackerToken, target),
    // The attacker's allies' Token ids, for an aura granting its bearer's allies alone (`source.bearerTokenId`: Wolf).
    attackerAllies: alliesOf(attackerToken),
    // What it is (2024: a Mace of Disruption's Fiend or Undead).
    ...creatureFacts(target, "target"),
    // ... whether it is in the air
    targetFlying: inTheAir(targetToken),
    // ... and what attacks it (Protection from Evil and Good).
    ...creatureFacts(attacker, "attacker"),
    // Their sizes, and how many sizes larger the target is than its attacker (below 0: smaller).
    ...sizeFacts(attackerToken, targetToken),
    // Whether the target concentrates on anything.
    targetConcentrating: Boolean(target) && (sustainedEffects(target, game).length > 0),
    // Whether the attacker made an attack roll before this one this combat turn, as `requires` reads it.
    attackedThisTurn: requiresContext(attacker, {game}).attackedThisTurn,
    // The feet the attacker has moved straight toward it this turn.
    movedToward: movedToward(attackerToken, targetToken),
    // The combat's round and whether the target has taken a turn in it (Assassinate's first round).
    ...combatTurnContext(attackerToken, targetToken, game),
    // The attacker's own turn, and the target's side, immunities and place.
    ...targetFacts(attackerToken, targetToken, {attacker, target, game})},
    // Its two creatures as related ones (`{related: {creature: "target", predicate}}`: Terror Frenzy's Frightened creature).
    related: {target, attacker},
    // How many enemies stand near the attacker (`enemiesWithin.10`).
    enemiesWithin: enemiesWithin(attackerToken),
    ...sunlightContext(attackerToken), ...environmentContext(attackerToken), ...fearContext(attackerToken)};
}

/** `attackerSize`, `targetSize` and `targetLargerBy`, by their Tokens' sizes; nothing for a creature with no Token. */
function sizeFacts(attackerToken, targetToken) {
  const [attackerSize, targetSize] = [attackerToken, targetToken].map(token => (token ? foundryTokenCreatureSize(token) : null));
  const rank = size => CREATURE_SIZE_ORDER.indexOf(size);
  return {...(attackerSize ? {attackerSize} : {}), ...(targetSize ? {targetSize} : {}),
    ...((attackerSize && targetSize) ? {targetLargerBy: rank(targetSize) - rank(attackerSize)} : {})};
}

/** The damage types `actor`'s `kind` ("resistances", "immunities") covers, as facts (`{fire: true}`); one only `from` some causes is left out. */
function damageTypeFacts(actor, kind, token) {
  const entries = (actor?.getDamageProfile?.({token})?.[kind] ?? []).filter(entry => !entry.from?.length && !entry.wholeHit);
  return Object.fromEntries(DAMAGE_TYPES.filter(type => entries.some(entry => !entry.damageTypes?.length || entry.damageTypes.includes(type)))
    .map(type => [type, true]));
}

/**
 * A creature's Legendary Resistance for one save: one use of its `legendary-resistance` pool, paid by it, and its
 * policy (`flags.wildpath.commonPolicies["legendary-resistance"]`: always, never, else asked: it always turns the failure
 * into a success, so "When it matters" is each one). Null when it has no use left.
 */
function legendaryResistanceFor(actor, actorSystem, game) {
  const policy = actor.flags?.wildpath?.commonPolicies?.["legendary-resistance"] ?? "ask";
  if ( policy === "never" ) return null;
  const payment = resolveActorResourcePayment({actorSystem, cost: {allOf: [{capability: "legendary-resistance", amount: 1}]}});
  if ( !payment.ok ) return null;
  const pool = (actorSystem?.pools ?? []).find(entry => entry.id === "legendary-resistance") ?? {};
  const label = game?.i18n?.format?.("WILDPATH.LEGENDARY.Prompt", {name: actor.name ?? "", value: pool.value ?? 0, max: pool.max ?? 0}) ?? null;
  return {policy, payerRef: actor.uuid, plan: payment.mutationPlan, ...(label ? {label} : {})};
}

/** A roller's name in an offer: on an unlinked Token that Token's, so the GM knows which of several ogres rolled. */
const rollerNameOf = roller => roller?.token?.name ?? roller?.name ?? null;

/**
 * Heroic Inspiration for a d20 that `roller` rolls (BG3, G8):
 * - a player's character may spend its own point after a failure (`own`); its controller (`chooser`) is asked;
 * - for a monster's roll, the GM may spend any player character's point, while the `inspirationMonsterRerolls` world
 *   setting is on.
 * Each option carries its payer's payment plan. Null when nobody can pay. Every offer names its roller (`rollerName`, as
 * withTestOffers' and withAllyTestOffers' do), so the pipeline asks what its roll came to with the numbers (testOutcome);
 * `label` is its question when the roll gives none.
 */
export function inspirationOffer(roller, rollerSystem, game, {chooser, payers=() => []}={}) {
  const {pool} = WILDPATH.HEROIC_INSPIRATION;
  const format = (key, data) => game?.i18n?.format?.(key, data) ?? key;
  const option = (payer, system) => {
    const payment = resolveActorResourcePayment({actorSystem: system, cost: {allOf: [{capability: pool, amount: 1}]}});
    if ( !payment.ok ) return null;
    const value = (system?.pools ?? []).find(entry => entry.id === pool)?.value ?? 0;
    // Its `title` names the prompt when nothing else is offered beside it (the pipeline's inspirationReroll).
    return {value: `spend:${payer.uuid}`, payerRef: payer.uuid, plan: payment.mutationPlan, title: "WILDPATH.INSPIRATION.Title",
      label: format("WILDPATH.INSPIRATION.Spend", {name: payer.name ?? "", value})};
  };
  if ( roller?.hasPlayerOwner ) {
    const own = option(roller, rollerSystem);
    return own ? {own: true, chooser, rollerName: rollerNameOf(roller), label: format("WILDPATH.INSPIRATION.Own", {name: rollerNameOf(roller) ?? ""}),
      options: [own]} : null;
  }
  const options = payers().flatMap(payer => {
    try { return [option(payer, foundryActorSystemSnapshot(payer))].filter(Boolean); }
    catch { return []; }
  });
  return options.length ? {own: false, chooser: ROLL_AUTHORITY.GM, rollerName: rollerNameOf(roller),
    label: format("WILDPATH.INSPIRATION.Monster", {name: rollerNameOf(roller) ?? ""}), options} : null;
}

/**
 * A creature's own options joined to its offer, or an offer of their own. Beside a monster offer (the players' Heroic
 * Inspiration on a GM creature's roll, shown whatever the roll) they are still its own: offered only when its roll
 * failed (`failedOnly`), under its own label (owner's decision, Q3 2026-10-31).
 */
function joinOwnOptions(offer, options, {chooser, label, rollerName=null}) {
  if ( !options.length ) return offer;
  if ( !offer ) return {own: true, chooser, rollerName, label, options};
  return {...offer, options: [...offer.options, ...(offer.own ? options
    : options.map(option => (option.succeededOnly ? option : {...option, failedOnly: true, offerLabel: label})))]};
}

/**
 * Dice its effects let a creature add to a failed d20 test (2024 Bardic Inspiration: "roll the Bardic Inspiration die
 * and add the number rolled"): an option each, added to its own offer (or an offer alone). Its size and count
 * (`addDie: {faces, number?}`) are worked out from the creature that gave it (a bard's level), and using it ends the
 * effect (`payment`: a condition removal plan), unless it keeps it on a test that still fails (`refundOnFail`). One naming `tests` is offered only on those (`test`: "attack", "check",
 * "save"; Inspiring Help's on the roll its Help covers), and one with a `predicate` only when the roll's `context` fits it
 * (effectAddedDice).
 */
export function withAddedDice(offer, roller, game, {chooser, target, test=null, context={}, tags=[]}={}) {
  const format = (key, data) => game?.i18n?.format?.(key, data) ?? key;
  const options = [];
  for ( const effect of roller?.effects ?? [] ) {
    const flag = effect?.flags?.wildpath?.conditionEffect;
    // One the roll's own Action already spends (`tags`: its `spent-effect:<id>`, a held die added to the spell) is not offered again.
    const dice = (flag?.conditionId && !tags.includes(`spent-effect:${effect.id}`)) ? effectAddedDice(effect, roller, {test, context}) : null;
    if ( !dice ) continue;
    const {number: count, faces, refundOnFail} = dice;
    // `addDie.anyResult: true`, as a test offer's: offered whatever the roll shows, not only on a failure. `refundOnFail`:
    // the effect is kept when the test still fails.
    options.push({value: `add:${effect.id}`, addDice: {number: count, faces}, name: effect.name ?? "",
      ...((flag.metadata?.addDie?.anyResult === true) ? {anyResult: true} : {}), ...(refundOnFail ? {refundOnFail: true} : {}),
      label: (count > 1) ? format("WILDPATH.INSPIRATION.AddDice", {name: effect.name, number: count, faces})
        : format(refundOnFail ? "WILDPATH.INSPIRATION.AddDieKept" : "WILDPATH.INSPIRATION.AddDie", {name: effect.name, faces}),
      payment: {type: "conditionEffect", conditionId: flag.conditionId, levels: -1, action: "delete", stacking: false,
        existingEffectId: effect.id, target: clonePlainData(target, "target"), definition: {id: flag.conditionId, custom: true},
        metadata: {}}});
  }
  if ( !options.length ) return offer;
  return joinOwnOptions(offer, options, {chooser, rollerName: rollerNameOf(roller),
    label: format("WILDPATH.INSPIRATION.OwnTest", {name: rollerNameOf(roller) ?? ""})});
}

/** Its reward for reducing a creature to 0 Hit Points (Dark One's Blessing: Temporary Hit Points), or null. */
export function reducedToZeroFor(actor, actorSystem) {
  for ( const item of actor?.items ?? [] ) {
    if ( !itemCounts(item, actor) ) continue;
    const rule = (item?.system?.ruleElements ?? []).find(entry => (entry?.type === "Trigger") && (entry.data?.event === "health.reduced"));
    if ( !rule ) continue;
    const amount = Math.trunc(Number(evaluateValueExpression(rule.data.temporaryHitPoints, {actor, actorSystem}).value) || 0);
    if ( amount > 0 ) return {name: item.name ?? "", temporaryHitPoints: amount, hostileOnly: rule.data.hostileOnly === true,
      sourceRef: actor.uuid};
  }
  return null;
}

/** Its reward for healing another creature with a spell cast from a slot (Blessed Healer: 2 + the slot's level), or null. */
export function healedOthersFor(actor, actorSystem, castLevel) {
  if ( !(Number(castLevel) >= 1) ) return null;
  for ( const item of actor?.items ?? [] ) {
    if ( !itemCounts(item, actor) ) continue;
    const rule = (item?.system?.ruleElements ?? []).find(entry => (entry?.type === "Trigger") && (entry.data?.event === "healing.applied")
      && (entry.data?.kind === "healer"));
    if ( !rule ) continue;
    const amount = Math.trunc(Number(evaluateValueExpression(rule.data.hitPoints, {actor, actorSystem, castLevel}).value) || 0);
    if ( amount > 0 ) return {name: item.name ?? "", hitPoints: amount, sourceRef: actor.uuid};
  }
  return null;
}

/**
 * Its shared-healing rule (a Trigger `{kind: "shared-healing", event: "healing.applied", from: "summoner", range,
 * minimumCastLevel, tagsAll}` on an active Item: Find Steed's Life Bond): it regains what an Action with every tag in
 * `tagsAll`, cast at `minimumCastLevel` or higher, heals its summoner while within `range` feet of it. Defaults: 5 feet,
 * level 1, a spell. Null without one.
 * @param {object} actor
 * @returns {{name: string, range: number, minimumCastLevel: number, tagsAll: string[]}|null}
 */
export function sharedHealingRule(actor) {
  for ( const item of actor?.items ?? [] ) {
    if ( !itemCounts(item, actor) ) continue;
    const rule = (item?.system?.ruleElements ?? []).find(entry => (entry?.type === "Trigger") && (entry.data?.kind === "shared-healing")
      && (entry.data?.event === "healing.applied") && ((entry.data?.from ?? "summoner") === "summoner"));
    if ( !rule ) continue;
    const number = (value, fallback) => (Number.isFinite(Number(value)) && (value !== null) ? Number(value) : fallback);
    return {name: item.name ?? "", range: number(rule.data.range, 5), minimumCastLevel: number(rule.data.minimumCastLevel, 1),
      tagsAll: Array.isArray(rule.data.tagsAll) ? rule.data.tagsAll.map(String) : ["spell"]};
  }
  return null;
}

/**
 * Its own changes to a failed d20 test (testOffersOf: `{pool, faces, tests, refundOnFail?}` and the like): 2024
 * Peerless Skill's Bardic Inspiration die on a check or attack roll, kept if it still fails; Dark One's Own Luck's d10 on
 * a check or save. Each is paid with a use of `pool`, and its creature's Reaction too when it says so (`reaction`). Added
 * to its own offer, or an offer alone. One with a `predicate` is offered only when the roll's `context` fits it (a save's:
 * saveContext). One with `anyResult: true` is offered whatever the roll shows, not only on a failure (Ambush; an ally's
 * too). Sheet rolls and initiative get these on their card (applications/test-offer-card.mts).
 *
 * One with `givenStatus` (a status id) is a thing its bearer gives (Pact of the Talisman's "talisman"): offered to the
 * creature with an effect giving that status from its bearer, which decides, paid by its bearer (registered with
 * `register`, as an ally's), and to its bearer while it has one from itself, or with `heldUntilGiven` while no creature
 * has one from it (Q34, Q100 (a), (b) defaults).
 */
export function withTestOffers(offer, roller, rollerSystem, game, test, {chooser, tags=[], context={tags}, register=() => {}}={}) {
  const format = (key, data) => game?.i18n?.format?.(key, data) ?? key;
  const options = [];
  const entries = testOffersOf(roller, context).map(entry => ({...entry, bearer: roller, system: rollerSystem, value: `test-offer:${entry.id}`}));
  const givers = new Map();
  for ( const effect of roller?.effects ?? [] ) {
    const giver = effect?.disabled ? null : effectGiverActor(effect, globalThis.fromUuidSync, game);
    if ( !giver?.uuid || (giver.uuid === roller.uuid) ) continue;
    for ( const entry of testOffersOf(giver, context).filter(({spec}) => [...(effect.statuses ?? [])].includes(spec.givenStatus)) ) {
      const value = `given-offer:${giver.uuid}:${entry.id}`;
      if ( givers.has(value) ) continue;
      let system;
      try { system = foundryActorSystemSnapshot(giver); } catch { continue; }
      givers.set(value, {...entry, bearer: giver, system, value});
    }
  }
  for ( const {name, spec, bearer, system, value: offerValue} of [...entries, ...givers.values()] ) {
    // One with a range or a side is offered to its allies or foes too (withAllyTestOffers).
    if ( !spec.tests?.includes(test) || spec.range || spec.side || spec.before ) continue;
    // Its bearer's own while it has one from itself, or (`heldUntilGiven`: the talisman) while it has given none.
    if ( spec.givenStatus && (bearer === roller) ) {
      const holders = givenEffects(roller, new Set([spec.givenStatus]), game).map(({holder}) => holder.uuid);
      if ( !holders.includes(roller.uuid) && !(spec.heldUntilGiven && !holders.length) ) continue;
    }
    // Only for an Action with every one of its tags (Seeking Spell: a spell's attack).
    if ( (spec.tagsAll ?? []).some(tag => !tags.includes(tag)) ) continue;
    // Only while its creature has a status (Fanatical Focus: raging), never while it has another (Guarded Mind: Unconscious).
    if ( statusBarsOffer(spec, roller) ) continue;
    // Only on the rolls it names (Ring of Evasion: an Agility save; Scarab of Protection: against Necromancy or an Undead).
    if ( spec.predicate && !evaluatePredicate(spec.predicate, offerContext(bearer, context)).ok ) continue;
    // Its pool, and its Reaction beside it (`reaction`: Ring of Evasion). A free one (Halfling Luck) names neither.
    for ( const {uses, times, plan} of offerPayments(spec, system, Boolean(spec.reaction)) ) {
      if ( bearer !== roller ) register(bearer);
      const value = spec.spend ? `${offerValue}:${uses}` : offerValue;
      // Only when the d20 shows this number (Halfling Luck's 1), whatever it changes.
      const natural = (Number(spec.natural) > 0) ? {natural: Number(spec.natural)} : {};
      // `anyResult: true` (Ambush, Q101 (e) default): offered whatever the roll shows, not only on a failure.
      const push = option => options.push({value, group: offerValue, payerRef: bearer.uuid, offer: true, ...option,
        label: spec.spend ? format("WILDPATH.INSPIRATION.Spending", {label: option.label, uses}) : option.label,
        ...(bearer.hasPlayerOwner ? {} : {told: "WILDPATH.REASONS.Other"}), ...natural, ...(spec.anyResult ? {anyResult: true} : {})});
      // The failed save or check succeeds instead (`succeed`: Ring of Evasion, Mage Slayer's Guarded Mind), even an automatic
      // failure, as Legendary Resistance does (succeedInstead). An attack hits instead by `forceHit`.
      if ( spec.succeed ) {
        if ( test !== "attack" ) push({succeed: true, name, plan, label: format("WILDPATH.INSPIRATION.SucceedInstead", {name})});
        continue;
      }
      // A plain reroll (Disciplined Survivor; Halfling Luck, only on a natural 1: `natural`).
      if ( spec.reroll ) {
        // Its own Advantage or bonus on the new roll: a number or a value expression (Indomitable: its fighter level).
        const bonus = Math.trunc(Number((spec.bonus && (typeof spec.bonus === "object"))
          ? evaluateValueExpression(spec.bonus, {actor: bearer, actorSystem: system}).value : spec.bonus) || 0);
        push({name, ...(plan ? {plan} : {}),
          ...(spec.rollMode ? {rollMode: spec.rollMode} : {}), ...(bonus ? {bonus} : {}),
          label: bonus ? format("WILDPATH.INSPIRATION.RerollWithBonus", {name, bonus}) : format("WILDPATH.INSPIRATION.RerollWith", {name})});
        continue;
      }
      // Peerless Aim (Boon of Combat Prowess): the missed attack hits instead (`forceHit`).
      if ( spec.forceHit ) {
        push({forceHit: true, plan, label: format("WILDPATH.INSPIRATION.ForceHit", {name})});
        continue;
      }
      // Stroke of Luck: the roll becomes a 20 (`setNatural`), with no die of its own.
      if ( spec.setNatural ) {
        const setNatural = offerNatural(spec, bearer, system);
        if ( setNatural ) push({setNatural, plan, label: format("WILDPATH.INSPIRATION.SetNatural", {name, natural: setNatural})});
        continue;
      }
      const adds = offerAdds(spec, times, bearer, system);
      if ( !adds ) continue;
      const {added, faces, number} = adds;
      if ( (added !== null) && (faces > 0) ) push({addDice: {number, faces, plus: added}, name, plan, ...(spec.refundOnFail ? {refundOnFail: true} : {}),
        label: format(spec.refundOnFail ? "WILDPATH.INSPIRATION.AddDicePlusKept" : "WILDPATH.INSPIRATION.AddDicePlus", {name, number, faces, value: added})});
      else if ( added !== null ) push({addFlat: added, name, plan, label: format("WILDPATH.INSPIRATION.AddFlat", {name, value: added})});
      else if ( faces > 0 ) push({addDice: {number, faces}, name, plan, ...(spec.refundOnFail ? {refundOnFail: true} : {}),
        label: (number > 1) ? format("WILDPATH.INSPIRATION.AddDice", {name, number, faces})
          : format(spec.refundOnFail ? "WILDPATH.INSPIRATION.AddDieKept" : "WILDPATH.INSPIRATION.AddDie", {name, faces})});
    }
  }
  if ( !options.length ) return offer;
  return joinOwnOptions(offer, options, {chooser, rollerName: rollerNameOf(roller),
    label: format("WILDPATH.INSPIRATION.OwnTest", {name: rollerNameOf(roller) ?? ""})});
}

/**
 * The test offers a creature holds that count now, as `{id, name, spec}`: its Items' `flags.wildpath.testOffer` (converted
 * content) and the `TestOffer` rules of its features, gear and effects (a timed effect's too), whose predicates see `context`.
 */
function testOffersOf(bearer, context) {
  const items = [...(bearer?.items ?? [])];
  return [...items.filter(item => item?.flags?.wildpath?.testOffer && offerItemCounts(item, items, bearer))
    .map(item => ({id: item.id, name: shownName(item), spec: item.flags.wildpath.testOffer})),
  ...(bearer?.getTestOffers?.(context) ?? []).filter(({spec}) => !spec.requires || evaluatePredicate(spec.requires, requiresContext(bearer)).ok)];
}

/** What an Item's test offer's predicate sees: the roll, and its bearer's conditions as a `TestOffer` rule's does (getTestOffers). */
const offerContext = (bearer, context) => ({actor: bearer, actorSystem: bearer?.system ?? null, conditions: [...(bearer?.statuses ?? [])], ...context});

/**
 * The ways a test offer can be paid now, `{uses, times, plan}`: `amount` uses of its `pool` (and the Reaction, `reacts`),
 * or with `spend` one for each number of uses from there to `spend.max` its creature has; `times` is how many times what
 * it adds is added. A free one names no pool. shortcut: at most 20 uses, as the charges an Action's user chooses.
 */
function offerPayments(spec, system, reacts) {
  const spend = spec.pool ? spec.spend : null;
  const least = Number(spec.amount) || 1;
  const most = spend ? Math.max(least, Math.min(Number(spend.max) || 20, 20)) : least;
  const payments = [];
  for ( let uses = least; uses <= most; uses++ ) {
    const costs = [...(spec.pool ? [{capability: spec.pool, amount: uses}] : []),
      ...((reacts && (spec.pool !== "reaction")) ? [{capability: "reaction", amount: 1}] : [])];
    const payment = costs.length ? resolveActorResourcePayment({actorSystem: system, cost: {allOf: costs}}) : {ok: true, mutationPlan: null};
    if ( !payment.ok ) break;
    payments.push({uses, times: spend ? uses * (Number(spend.per) || 1) : 1, plan: payment.mutationPlan});
  }
  return payments;
}

/**
 * The number a test offer turns the d20 into (`setNatural`: a number, or a value expression, such as one stored earlier),
 * null when that is no face of a d20: it is not offered then.
 */
function offerNatural(spec, bearer, system) {
  const natural = Number((typeof spec.setNatural === "object") ? evaluateValueExpression(spec.setNatural, {actor: bearer, actorSystem: system}).value
    : spec.setNatural);
  return (Number.isInteger(natural) && (natural >= 1) && (natural <= 20)) ? natural : null;
}

/**
 * What a test offer adds, `times` over: `added`, a number (`addAbility`'s modifier, or `add`, a number or a value
 * expression; 1 for a `spend` naming neither), else null; and its dice, `number` of `faces` (0 without any), or both. Null
 * when what it adds comes to nothing or can't be worked out: it is not offered, so nothing is paid for it. Beside dice, a
 * number that comes to nothing leaves the dice alone.
 */
function offerAdds(spec, times, bearer, system) {
  const worth = expression => Math.trunc(Number(evaluateValueExpression((typeof expression === "object") ? expression
    : {type: "constant", value: Number(expression)}, {actor: bearer, actorSystem: system}).value) || 0);
  const adds = spec.addAbility ? {type: "ability-modifier", ability: spec.addAbility} : (spec.add ?? ((spec.spend && !spec.faces) ? 1 : null));
  const [add, faces] = [adds, spec.faces ?? null].map(value => ((value === null) ? null : worth(value)));
  if ( ((faces === null) && ((add ?? 1) < 1)) || ((faces ?? 1) < 1) ) return null;
  return {added: ((add === null) || (add < 1)) ? null : add * times, faces: faces ?? 0,
    number: Math.max(1, Math.trunc(Number(spec.number) || 1)) * times};
}

/**
 * Whether a test offer's creature (its roller, or an ally offer's bearer) may not use it: it lacks the `whileStatus`
 * status, or has one of its `unlessStatus` statuses (a status id or a list of them). `whileStatus` may instead name one
 * status per side, `{allies, foes}` (Cosmic Omen's Weal or Woe, which its Long Rest roll gives): the side it answers
 * (`foe`: a hostile roller's success; else its own or an ally's roll) needs its status, and a side it leaves out none.
 */
function statusBarsOffer(spec, actor, foe=false) {
  const needed = ((typeof spec.whileStatus === "object") && spec.whileStatus) ? spec.whileStatus[foe ? "foes" : "allies"] : spec.whileStatus;
  return Boolean(needed && !actor?.statuses?.has?.(needed))
    || [spec.unlessStatus ?? []].flat().some(status => actor?.statuses?.has?.(status));
}

/**
 * Whether a test offer's Item counts: active, attuned when it needs it, and the magic item that brought it (`grantedBy`)
 * equipped and attuned (2024), as its reactions (tokenReactions) and its Actions do; and not suppressed on its `bearer`
 * (sourceSuppressed: a Ring of Evasion inside an Antimagic Field); and its `requires` met by its bearer, over what an
 * Action's `requires` sees (requiresContext: Luck Blade's Luck only while its binding gives its benefits, Q43 (c)).
 */
function offerItemCounts(item, items, bearer) {
  const gear = item.flags?.wildpath?.grantedBy ? items.find(entry => entry?.id === item.flags.wildpath.grantedBy) : null;
  const requires = item.flags?.wildpath?.testOffer?.requires;
  return ![item, gear].some(entry => entry && ((entry.system?.active === false) || (entry.system?.attunement === "required")))
    && !sourceSuppressed(item, bearer) && (!requires || evaluatePredicate(requires, requiresContext(bearer)).ok);
}

/**
 * 2024 Countercharm: when a creature fails a save against an effect giving one of a feature's conditions (`against`:
 * Charmed, Frightened), it or an ally within the feature's `range` that has it may reroll the save for it with that
 * feature's `rollMode` (Advantage), paying its `pool` (its Reaction). Each paying creature is registered (`register`) so
 * its payment is committed on it. The saver's controller decides (2024 Countercharm has no sight clause). `predicate` and
 * `succeed` work as on its own offers (withTestOffers), against the roll's `context`.
 *
 * `side` (2026-11-14) also answers a hostile roller's success: "both" (Boon of Fate, Bend Luck: its dice taken off), or
 * "foes" only (Runic Shield's reroll; Guardian Emblem's `uncritical`, a critical hit made a normal one). A foe's roll is
 * offered only to a bearer that sees it (unless `unseen: true`), and so is an ally's on a row with `side` (Q71) or
 * `seen: true` (Q125 default); never a GM-hidden one to a player's creature (as Portent; nor a neutral one's with
 * `nonhostile`). With `side`, `range` may be left out: any distance. `rangeTo: "target"` measures `range`, `others` and sight to the attack's one target
 * (`targetToken`) instead of its roller.
 */
export function withAllyTestOffers(offer, saverToken, definition, game, test, {chooser, register=() => {}, context={}, targetToken=null,
  turns=[]}={}) {
  if ( !saverToken?.parent ) return offer;
  const conditions = new Set((definition?.effects ?? []).map(effect => effect?.conditionId).filter(Boolean));
  const format = (key, data) => game?.i18n?.format?.(key, data) ?? key;
  const options = [];
  // How far a Token is from a creature and whether it sees it, read once per creature and only when an offer needs it (an
  // ally's distance stays allyDistance's).
  const relations = new Map();
  const relation = (token, of) => {
    if ( token.id === of.id ) return {distance: 0, sees: true};
    if ( !relations.has(of.id) ) relations.set(of.id, relationsToSource(saverToken.parent, {source: {tokenId: of.id}}));
    return relations.get(of.id)[token.id] ?? {distance: null, sees: false};
  };
  for ( const token of saverToken.parent.tokens ?? [] ) {
    const bearer = token.actor;
    // A bearer on another plane than the roller (planeOf: an Ethereal one, a Banished one's hidden Token) can't help or hinder it.
    if ( (token.id !== saverToken.id) && (planeOf(bearer) !== planeOf(saverToken.actor)) ) continue;
    for ( const {id, name, spec} of testOffersOf(bearer, context) ) {
      if ( !(spec.range || spec.side) || !spec.tests?.includes(test) || spec.before ) continue;
      // Its allies' failures (no `side`), a foe's success too ("both") or only ("foes"); a critical hit is made normal only
      // on a foe's.
      const foe = (token.id !== saverToken.id) && tokensHostile(token, saverToken, game, turns);
      if ( foe ? !["both", "foes"].includes(spec.side) : ((spec.side === "foes") || spec.uncritical) ) continue;
      if ( statusBarsOffer(spec, bearer, foe) ) continue;
      // Measured to the attack's one target (Runic Shield: "another creature ... is hit"), else to the roller.
      const to = (spec.rangeTo === "target") ? targetToken : saverToken;
      if ( !to ) continue;
      // One for others only (Bountiful Luck: "an ally you can see"), not its own rolls.
      if ( spec.others && (token.id === to.id) ) continue;
      // A GM creature's own, beside the players' monster offer: not offered (as its Indomitable is not).
      if ( offer && !offer.own && (token.id === saverToken.id) ) continue;
      // Never a GM-hidden roller's to a player's creature (as Portent): a foe's, or another's when it reaches past allies
      // (`nonhostile`). `unseen: true` (Boon of Fate: no "you can see") drops the sight check, never the GM-hidden one.
      if ( (foe || (spec.nonhostile && (token.id !== saverToken.id))) && saverToken.hidden && bearer?.hasPlayerOwner ) continue;
      // Its bearer must see the creature ("you can see"): a foe always, an ally on a two-sided row (Bend Luck, Q71) or one
      // with `seen: true` (Flash of Genius, Q125 default).
      if ( (foe || spec.side || spec.seen) && !spec.unseen && !relation(token, to).sees ) continue;
      // Countercharm answers only saves against its conditions; Flash of Genius any check or save.
      if ( spec.against && !spec.against.some(condition => conditions.has(condition)) ) continue;
      if ( spec.predicate && !evaluatePredicate(spec.predicate, offerContext(bearer, context)).ok ) continue;
      // Only a save's stage turns a failure into a success. A foe's roll loses dice, is rerolled, loses its critical, or is decided.
      if ( spec.succeed && (test === "attack") ) continue;
      if ( foe && !(spec.faces || spec.reroll || spec.uncritical || spec.fail || spec.setNatural || spec.spend || spec.addAbility || (spec.add != null)) ) continue;
      // `nonhostile: true` (Guided Strike: "a creature") reaches a neutral roller too, which allyDistance leaves out.
      const distance = spec.range ? ((foe || (to !== saverToken) || spec.nonhostile) ? relation(token, to).distance
        : allyDistance(saverToken, token)) : 0;
      if ( (distance === null) || (distance > Number(spec.range ?? Infinity)) ) continue;
      let system;
      try { system = foundryActorSystemSnapshot(bearer); } catch { continue; }
      // Its pool, and its Reaction too when it names one beside it (`reaction`: Flash of Genius), or only on another
      // creature's roll (`reaction: "others"`: Guided Strike).
      const reacts = (spec.reaction === "others") ? (token.id !== saverToken.id) : Boolean(spec.reaction);
      const payments = offerPayments(spec, system, reacts);
      const setNatural = spec.setNatural ? offerNatural(spec, bearer, system) : null;
      if ( !payments.length || (spec.setNatural && !setNatural) ) continue;
      register(bearer);
      // Its bearer decides (its player, else the GM): its resource and Reaction (owner's decision, 2026-10-30).
      const deciders = (token.id !== saverToken.id) ? controllerAuthority(bearer, game) : null;
      const authority = deciders ? {authority: deciders.userIds.length ? deciders : {kind: ROLL_AUTHORITY.GM}} : {};
      for ( const {uses, times, plan} of payments ) {
        // Flash of Genius adds its bearer's modifier (`addAbility`) to the roll, a Sphinx of Wonder's Burst of Ingenuity a
        // number (`add`), Boon of Fate dice (`faces`, `number`: 2d4); Countercharm rerolls it.
        const adds = offerAdds(spec, times, bearer, system);
        if ( !adds ) continue;
        const {added, faces, number} = adds;
        const push = (kind, key, option) => {
          const label = format(`WILDPATH.INSPIRATION.${key}`, {name: bearer.name ?? "", feature: name, value: added, number, faces, natural: setNatural});
          options.push({value: `${kind}:${bearer.uuid}:${id}${spec.spend ? `:${uses}` : ""}`, group: `${kind}:${bearer.uuid}:${id}`, name, payerRef: bearer.uuid, offer: true, plan, ...authority, ...option,
            ...(bearer.hasPlayerOwner ? {} : {told: toldName(saverToken, token, "WILDPATH.REASONS.Other")}),
            label: spec.spend ? format("WILDPATH.INSPIRATION.Spending", {label, uses}) : label});
        };
        // Only when the d20 shows this number (Bountiful Luck's 1), and whatever the roll shows (`anyResult`).
        const natural = (Number(spec.natural) > 0) ? {natural: Number(spec.natural)} : {};
        const any = {...natural, ...(spec.anyResult ? {anyResult: true} : {})};
        // A number beside its dice counts with them.
        const both = (added !== null) && (faces > 0);
        const dice = {number, faces, ...(both ? {plus: added} : {})};
        // A foe's success (`succeededOnly`), asked of its bearer in its own words: its dice or number subtracted, its
        // critical hit made normal (`criticalOnly`), its roll failed or its d20 set, else its roller rolls the d20 again.
        if ( foe ) {
          const kind = spec.uncritical ? {uncritical: true, criticalOnly: true} : spec.fail ? {fail: true} : setNatural ? {setNatural} : (faces > 0) ? {addDice: {...dice, subtract: true}}
            : (added !== null) ? {addFlat: -added} : {};
          push("foe-offer", spec.uncritical ? "FoeUncritical" : spec.fail ? "FoeFail" : setNatural ? "FoeNatural" : both ? "FoeDicePlus" : (faces > 0) ? "FoeDice" : (added !== null) ? "FoeFlat" : "FoeReroll", {...kind, ...natural,
            succeededOnly: true, offerLabel: format((test === "save") ? "WILDPATH.INSPIRATION.FoeSave" : "WILDPATH.INSPIRATION.FoeTest",
              {name: saverToken.name ?? saverToken.actor?.name ?? ""})});
          continue;
        }
        // Its bearer's own words for these name its feature alone, as on its own roll.
        const instead = spec.succeed ? {succeed: true, label: format("WILDPATH.INSPIRATION.SucceedInstead", {name})}
          : spec.forceHit ? {forceHit: true, label: format("WILDPATH.INSPIRATION.ForceHit", {name})}
            : setNatural ? {setNatural, label: format("WILDPATH.INSPIRATION.SetNatural", {name, natural: setNatural})} : null;
        if ( instead ) {
          options.push({value: `ally-offer:${bearer.uuid}:${id}`, name, payerRef: bearer.uuid, offer: true, plan, ...authority, ...any, ...instead});
          continue;
        }
        push("ally-offer", both ? "AllyDicePlus" : (faces > 0) ? "AllyDice" : (added !== null) ? "AllyAdd" : spec.rollMode ? "AllyReroll" : "AllyRerollPlain", {...any,
          ...(spec.rollMode ? {rollMode: spec.rollMode} : {}), ...(((added !== null) && !both) ? {addFlat: added} : {}),
          ...((faces > 0) ? {addDice: dice} : {})});
      }
    }
  }
  if ( !options.length ) return offer;
  // Its options ask in the roll's own words (`offerLabel`), never another offer's question (a player's own Heroic
  // Inspiration beside them); a foe's (`succeededOnly`) keeps its own. Beside a monster offer (the players' Heroic
  // Inspiration on a GM creature's roll, shown whatever the roll) an ally's help is still its own: asked of its controller,
  // and only when the roll failed (`failedOnly`). Its label names the roll: a save, or any other d20 test (Guided Strike's attack).
  const ownLabel = format((test === "save") ? "WILDPATH.INSPIRATION.OwnSave" : "WILDPATH.INSPIRATION.OwnTest",
    {name: rollerNameOf(saverToken.actor) ?? ""});
  const labeled = options.map(option => (option.succeededOnly ? option : {...option, offerLabel: ownLabel}));
  return joinOwnOptions(offer, labeled, {chooser, rollerName: rollerNameOf(saverToken.actor), label: ownLabel});
}

/**
 * What a card says changed `roller`'s roll: `bearer`'s feature by its `name`, but on a player's roll another side's by no
 * name, and that of a creature they don't know of not at all.
 */
function toldName(roller, bearer, name) {
  if ( (bearer.id === roller.id) || !roller.actor?.hasPlayerOwner || bearer.actor?.hasPlayerOwner ) return name;
  return knownTo(roller, bearer) ? "WILDPATH.REASONS.OtherCreature" : "WILDPATH.REASONS.Unseen";
}

/** What an offer's predicate reads of a sheet roll (`Actor#rollTest`), before it or from its card. */
export function sheetRollContext(actor, token, {ability=null, skill=null, save=null}, game) {
  return save ? saveContext(null, save, token, {saver: actor, game}).context
    : {tags: [], check: checkContext(actor, {ability, skill})};
}

/**
 * Before a d20 (Q72): the features that may cancel `rollerToken`'s roll mode, `flags.wildpath.rollModeOffer: {tests,
 * range?, pool?, amount?, reaction?, side?, whileStatus?, unlessStatus?}` (2024 Restore Balance), one option each. Its
 * bearer must see the roller (its own roll counts), within `range` feet when it names one, and pay its `pool` and its
 * Reaction (`reaction`, `"others"` only on another creature's roll, as a test offer's). As a test offer's `side`, it
 * answers its own and its allies' rolls; with `side: "both"` a hostile roller's too; with "foes" only those. Never a
 * GM-hidden roller's to a player's creature. Its bearer decides (its controller, else the GM); each paying creature is
 * registered. The pipeline asks when the roll has Advantage or Disadvantage, either (rollModeCancel). Null when none
 * qualifies.
 * Added modes (Lucky, Storm Rune): `add` ("advantage", "disadvantage" or both in a list) gives the roll that mode
 * instead of cancelling, one option per mode, asked whenever it would change the roll's mode. `side: "self"` answers
 * only its own roll; `others: true` only another creature's, as on a test offer; `targeted: true` only an attack roll
 * whose one target (`targetToken`) is its bearer. The flag may be a list of these, each its own option.
 * A test offer made `before` the roll ("advantage", "disadvantage", a list of both, or "normal": the cancel) is one of
 * these too, reaching whom a test offer reaches (without a `range` or a `side`, its own rolls), its predicate judged over
 * the roll's `context`.
 * Its Item's reaction setting counts (reactionPolicyOf): Never is not offered, Always is used without asking, and with When it
 * matters a mode is not added to an `idle` roll: one made from the sheet out of combat that no roll request asked for, so
 * nothing the rules know hangs on it. A cancel is, as it answers only a roll that has a mode. One that adds a mode may also be
 * set to ask on saving throws only (`saves`), or only against the opposite mode (`disadvantage`: the option's `counters`).
 */
export function withRollModeOffers(rollerToken, game, test, {chooser, register=() => {}, turns=[], targetToken=null, context={}, idle=false}={}) {
  if ( !rollerToken?.parent ) return null;
  const format = (key, data) => game?.i18n?.format?.(key, data) ?? key;
  const options = [];
  let relations = null;
  for ( const token of rollerToken.parent.tokens ?? [] ) {
    const bearer = token.actor;
    const items = [...(bearer?.items ?? [])];
    // One option per spec, the flag a spec or a list of them.
    const flagged = items.flatMap(item => [item?.flags?.wildpath?.rollModeOffer ?? []].flat().map((spec, index) => ({
      id: Array.isArray(item.flags.wildpath.rollModeOffer) ? `${item.id}:${index}` : item.id, name: shownName(item), spec, item})));
    const before = testOffersOf(bearer, context).filter(({spec}) => spec.before).map(({id, name, spec}) => ({id, name,
      spec: {...spec, side: spec.side ?? (spec.range ? null : "self"), add: (spec.before === "normal") ? null : spec.before}}));
    for ( const {id, name, spec, item=null} of [...flagged, ...before] ) {
      if ( !spec?.tests?.includes(test) || (item && !offerItemCounts(item, items, bearer)) ) continue;
      // A test offer made before the roll has no setting, so it is always asked.
      const policy = item ? reactionPolicyOf(item) : "ask";
      if ( (policy === "never") || (idle && spec.add && (policy === "matters")) || ((policy === "saves") && (test !== "save")) ) continue;
      if ( !item && spec.predicate && !evaluatePredicate(spec.predicate, offerContext(bearer, context)).ok ) continue;
      const own = token.id === rollerToken.id;
      if ( own ? spec.others : (spec.side === "self") ) continue;
      if ( spec.targeted && (targetToken?.id !== token.id) ) continue;
      const foe = !own && tokensHostile(token, rollerToken, game, turns);
      if ( foe ? !["both", "foes"].includes(spec.side) : (spec.side === "foes") ) continue;
      if ( statusBarsOffer(spec, bearer, foe) ) continue;
      if ( !own && rollerToken.hidden && bearer?.hasPlayerOwner ) continue;
      relations ??= relationsToSource(rollerToken.parent, {source: {tokenId: rollerToken.id}}, {turns});
      const relation = own ? {distance: 0, sees: true} : (relations[token.id] ?? {distance: null, sees: false});
      if ( !relation.sees || (spec.range && !((relation.distance !== null) && (relation.distance <= Number(spec.range)))) ) continue;
      let system;
      try { system = foundryActorSystemSnapshot(bearer); } catch { continue; }
      const reacts = (spec.reaction === "others") ? !own : Boolean(spec.reaction);
      const [payment] = offerPayments({pool: spec.pool, amount: spec.amount}, system, reacts);
      if ( !payment ) continue;
      register(bearer);
      const deciders = own ? null : controllerAuthority(bearer, game);
      for ( const add of (spec.add ? [spec.add].flat() : [null]) ) {
        const label = add ? ((add === "advantage") ? "UseAdvantage" : "UseDisadvantage") : "Use";
        options.push({value: `roll-mode-offer:${bearer.uuid}:${id}${add ? `:${add}` : ""}`,
          name: toldName(rollerToken, token, name), payerRef: bearer.uuid, ...(add ? {add} : {}), ...((policy === "always") ? {always: true} : {}),
          ...((add && (policy === "disadvantage")) ? {counters: true} : {}), ...(payment.plan ? {plan: payment.plan} : {}),
          ...(deciders ? {authority: deciders.userIds.length ? deciders : {kind: ROLL_AUTHORITY.GM}} : {}),
          label: format(`WILDPATH.ROLLMODEOFFER.${label}`, {name: bearer.name ?? "", feature: name})});
      }
    }
  }
  // Its Token's name, which the GM may have given a disguise, before its Actor's (as a foe's test offer names it).
  return options.length ? {chooser, rollerName: rollerToken.name ?? rollerToken.actor?.name ?? null, options} : null;
}

/**
 * The player characters who may pay for a monster's reroll: those with a Token on the roll's Scene (the table's), each
 * once. None while the GM has turned monster rerolls off.
 */
export function monsterRerollPayers(game, scene) {
  let allowed = true;
  try { allowed = game?.settings?.get?.("wildpath", "inspirationMonsterRerolls") !== false; }
  catch { allowed = true; } // unregistered (a test game)
  if ( !allowed || !scene?.tokens ) return [];
  const tokens = typeof scene.tokens.values === "function" ? [...scene.tokens.values()] : [...scene.tokens];
  return [...new Set(partyMembers(tokens.map(token => token.actor)))];
}

/** Those payers (monsterRerollPayers), found once when an offer first asks for them, each then registered (`register`) to be committed on. */
export function rerollPayers(game, scene, register) {
  let payers = null;
  return () => (payers ??= monsterRerollPayers(game, scene).map(payer => { register(payer); return payer; }));
}

/** What a save's preparation (prepareTargetSave) leaves out when it has none: a second one, laid over the first, clears it. */
const UNPREPARED_SAVE = Object.freeze({abilityByTarget: null, rollModeSourcesByTarget: null, diceByTarget: null, naturalMinimumByTarget: null,
  totalMinimumByTarget: null, evasionByTarget: null, legendaryByTarget: null, situationsByTarget: null});

/**
 * Adds `targetActor`'s own save against `definition` to `save`, an Action's save input, under its Token `key` (unlinked
 * copies of one Actor share its id): the save it makes when it may choose (`abilityByTarget`), its Advantage and
 * Disadvantage and their sources, its bonus with its `cover` on a Dexterity save, its bonus dice (Bless), its total floor
 * (Indomitable Might), a forced outcome (automatic failure or success, Evasion) and its Legendary Resistance. The target
 * loop and a reaction's child (preparedSaveInput) both prepare each saver this way. Returns its `ability`, and whether its
 * cover changed its bonus (`covered`). `situations`: those its roller said hold (`onlyWhen`). For an ability check in the
 * save's place (`save.check`) it is the creature's check, with no cover, Evasion nor Legendary Resistance, and the
 * situations its rules ask about are returned (`situations`).
 */
export function prepareTargetSave(save, key, {definition, targetActor, targetSystem, saverToken=null, cover="none", actor=null,
  actorSystem=null, sourceToken=null, situations=null, game=globalThis.game}) {
  // A choice of saves (2024 Grapple: Might or Agility): the one it is likelier to pass.
  const ability = bestSaveAbility({definition, targetActor, saverToken, cover, actor, actorSystem, sourceToken, game});
  const checks = Boolean(definition.save.check);
  if ( checks || ((definition.save.abilities?.length ?? 0) > 1) ) (save.abilityByTarget ??= {})[key] = ability;
  const {sources, statistic: bonus, forced, breakdown, situations: asked=[]} = saveNumbers({definition, ability, targetActor, actor, token: saverToken, sourceToken, situations, game, cover});
  const modes = sources.map(entry => entry?.mode ?? entry);
  (save.rollModesByTarget ??= {})[key] = combineRollModes(modes);
  // Its sources too, so a reroll with a mode of its own (Countercharm's Advantage) cancels source for source.
  if ( modes.length ) (save.rollModeSourcesByTarget ??= {})[key] = modes;
  // Its own save bonus (Modifiers on save.<ability> and save).
  const covered = (!checks && (ability === "agility")) ? COVER_BONUS[cover] : 0;
  (save.breakdownByTarget ??= {})[key] = breakdown ?? rollRecord({roller: targetActor, token: saverToken?.document ?? saverToken, sources, others: [actor],
    fallback: definition.name ?? null, parts: nameOf => statisticParts(bonus, ability, nameOf, covered)});
  save.modifiersByTarget ??= {};
  if ( bonus || covered ) save.modifiersByTarget[key] = (bonus?.totalModifier ?? 0) + covered;
  if ( bonus?.dice?.length ) (save.diceByTarget ??= {})[key] = bonus.dice;
  if ( bonus?.naturalMinimum ) (save.naturalMinimumByTarget ??= {})[key] = bonus.naturalMinimum;
  if ( bonus?.totalMinimum ) (save.totalMinimumByTarget ??= {})[key] = bonus.totalMinimum;
  save.outcomesByTarget ??= {};
  if ( forced.includes("automatic-failure") ) save.outcomesByTarget[key] = "automatic-failure";
  // A save it can't fail (Trance against sleep magic) wins over one it can't pass.
  if ( forced.includes("automatic-success") ) save.outcomesByTarget[key] = "automatic-success";
  // Evasion's halved failure wins over a success alone taking none (Circle of Power).
  const evades = ["evasion", "none-on-success"].find(outcome => forced.includes(outcome));
  if ( evades ) (save.evasionByTarget ??= {})[key] = evades;
  const legendary = checks ? null : legendaryResistanceFor(targetActor, targetSystem, game);
  if ( legendary ) (save.legendaryByTarget ??= {})[key] = legendary;
  return {ability, covered: Boolean(covered), situations: asked};
}

/**
 * `actor`'s bonus to the save DC of its spell `definition` (`dc.spell`: Innate Sorcery's +1, a Robe of the Archmagi's +2):
 * its own save's, or one an effect row carries (its repeated save, repeatSaveMetadata; an Action it gives, withSourceDC).
 * An Action that is no spell has `dc.feature`, on a DC worked out from its creature alone: a fixed one (an item's 15, a
 * repeated save's, a trap's) is not its creature's own.
 */
export function spellSaveDcBonus(actor, definition, item) {
  if ( !(definition?.save || definition?.effects?.length) ) return 0;
  if ( !definition.tags?.includes("spell") ) return (!definition.save || definition.save.dc?.valueExpression || definition.save.dc?.expression)
    ? Number(actor?.getStatistic?.("dc.feature", {item, tags: definition.tags ?? []})?.totalModifier) || 0 : 0;
  // A spell cast with another's numbers (a spell gear holds) keeps its storer's bonus, fixed: `spellDcBonus`.
  if ( Number.isFinite(definition.spellDcBonus) ) return definition.spellDcBonus;
  return Number(actor?.getStatistic?.("dc.spell", {item, tags: definition.tags ?? []})?.totalModifier) || 0;
}

/**
 * `{effects}`: `actor`'s bonuses to the DCs `definition`'s effect rows carry, a declared Action's or a reaction's: their saves'
 * (`dcBonus`: spellSaveDcBonus) and their holds' escapes (`escapeBonus`, `dc.escape`: landedEffects). Nothing without one.
 */
export function effectDcBonuses(actor, definition, item) {
  if ( !definition?.effects?.length ) return {};
  const dcBonus = spellSaveDcBonus(actor, definition, item);
  const escapeBonus = definition.effects.some(effect => effect?.metadata?.escapeDC != null)
    ? Number(actor.getStatistic?.("dc.escape", {item, tags: definition.tags ?? []})?.totalModifier) || 0 : 0;
  return (dcBonus || escapeBonus) ? {effects: {...(dcBonus ? {dcBonus} : {}), ...(escapeBonus ? {escapeBonus} : {})}} : {};
}

/**
 * What `actor`'s own numbers make of its Action, for a tooltip: its attack bonus, the modifier its damage and its healing
 * add, a larger die in place of its weapon's, the dice its rules add to every hit (`extra`), and its save DC. What only
 * some targets or rolls add, or only once a turn, is not told. `castLevel`: the level of the slot its spell spends (Disciple of Life).
 */
export function actionNumbers(actor, definition, action, {castLevel=/** @type {number|null} */ (null)}={}) {
  const {attack, damage} = actionCombatStatistics(actor, definition, {item: action, turn: "tooltip"});
  const {healing} = actionCombatStatistics(actor, definition, {item: action, context: {castLevel}});
  const save = definition.save ? actionDefinitionToResolverInput(definition, {actorSystem: foundryActorSystemSnapshot(actor),
    save: {dcBonus: spellSaveDcBonus(actor, definition, action)}}).save : null;
  const extraComponents = (damage?.extraComponents ?? []).filter(onEveryHit);
  return {hit: attack?.modifierTotal ?? null, damage: damage?.modifierTotal ?? 0, baseExpression: damage?.baseExpression ?? null,
    // As the resolver takes them, for what its rolls can come to (outcomeEnds).
    rolled: {damage: damage && {...damage, extraComponents}, healing},
    extra: extraComponents
      .map(({expression, damageType, metadata}) => ({expression, damageType, less: metadata?.subtract === true})),
    healing: healing?.modifierTotal ?? 0, dc: save?.dc?.value ?? null};
}

/** Whether extra damage is on every hit, whatever its target, roll or turn. */
const onEveryHit = ({once, metadata={}}) => !once && !metadata.rollModes && !metadata.natural && !metadata.targetRefs;

/**
 * The save input of `definition`, used by `actor` (from `item`, its Token `sourceToken`) on `savers` ({actor, token} each),
 * each saver prepared as the target loop prepares a target (prepareTargetSave), keyed by its Token, with `actor`'s spell
 * save DC bonus: a reaction's child (reaction services: Hellish Rebuke's attacker, the creatures a `targetChoice` may pick),
 * whose savers the runtime's own Action never prepared. Null without a save or a saver.
 * With `register`, which keeps a payer for the child's commit, each saver has its offers too (addSaveOffers).
 * shortcut: no situational rules (`onlyWhen`) are asked, and no cover chip on its card; upgrade when a reaction's save needs them.
 */
export function preparedSaveInput({definition, actor, item=null, sourceToken=null, savers=[], register=null, game=globalThis.game}) {
  if ( !definition?.save ) return null;
  const actorSystem = foundryActorSystemSnapshot(actor);
  const save = {};
  const payers = rerollPayers(game, sourceToken?.parent ?? null, register);
  for ( const {actor: saver, token} of savers ) {
    let targetSystem;
    // One that can't be snapshotted is never a candidate either (redirectCandidates).
    try { targetSystem = foundryActorSystemSnapshot(saver); } catch { continue; }
    // Its cover from the user, as a declared Action's target's (no `noCover`: that is a lasting area's or an aura's).
    const key = token?.id ?? saver.id;
    const {ability} = prepareTargetSave(save, key, {definition, targetActor: saver, targetSystem, saverToken: token, actor,
      actorSystem, sourceToken, game, cover: actionCover({definition, sourceToken, targetToken: token, item})});
    if ( !register ) continue;
    register(saver);
    addSaveOffers(save, key, {saver, system: targetSystem, token, target: {id: saver.id ?? null, actorId: saver.id ?? null,
      actorRef: saver.uuid ?? null, uuid: saver.uuid ?? null, tokenId: token?.id ?? null},
    context: saveContext(definition, ability, token, {saver, source: actor, sourceToken, game}).context, definition, payers, register, game});
  }
  if ( !save.rollModesByTarget ) return null;
  const dcBonus = spellSaveDcBonus(actor, definition, item);
  return {...save, ...(dcBonus ? {dcBonus} : {})};
}

/**
 * The save a target makes when its Action lets it choose (`save.abilities`, 2024 Grapple and Shove: "a Strength or
 * Dexterity saving throw (it chooses)"): the one it is likelier to pass against the Action's DC, from its own bonus,
 * cover, Advantage or Disadvantage and automatic failures. Else the Action's one save. The check of several it may make
 * instead (`save.check`: "an Athletics or Acrobatics check") is chosen alike.
 */
export function bestSaveAbility({definition, targetActor, saverToken, cover="none", actor=null, actorSystem=null, sourceToken=null, game=globalThis.game}) {
  const save = definition.save ?? {};
  const choices = save.check ?? (save.abilities?.length ? save.abilities : [save.ability ?? save.saveKey ?? null]);
  if ( choices.length < 2 ) return choices[0];
  const dc = Number(save.dc?.value ?? evaluateValueExpression(save.dc?.valueExpression, {actor, actorSystem}).value) || 10;
  const chance = ability => passChance(saveNumbers({definition, ability, targetActor, actor, token: saverToken, sourceToken, game, cover}), dc);
  return choices.reduce((best, ability) => (chance(ability) > chance(best) ? ability : best));
}

/** A saver's numbers against `definition`: its roll-mode sources, its forced outcomes, its statistic, and its modifier with its `cover`. */
function saveNumbers({definition, ability, targetActor, actor, token, sourceToken, situations=null, game, cover}) {
  const context = saveContext(definition, ability, token, {saver: targetActor, source: actor, sourceToken, situations, game});
  if ( definition.save?.check ) {
    const {rollModeSources: sources, outcome, situations: asked, breakdown, ...statistic} = actionCheckInput(targetActor, checkPick(ability), token, situations, context.context.tags);
    return {sources, forced: outcome ? [outcome] : [], statistic: {...statistic, totalModifier: statistic.modifier ?? 0}, modifier: statistic.modifier ?? 0, breakdown,
      situations: asked};
  }
  const shared = {targetActor, actor, definition, ability, context};
  const statistic = resolveActorSaveStatistic(targetActor, ability, [], context.context);
  return {sources: saveRollModesFor(shared), forced: saveRollOutcomesFor(shared).map(entry => entry.outcome), statistic,
    modifier: (statistic?.totalModifier ?? 0) + ((ability === "agility") ? (COVER_BONUS[cover] ?? 0) : 0)};
}

/**
 * The chance a save of these numbers (saveNumbers) passes: one it can't fail wins over one it can't pass (Trance), which
 * wins over a total floor at the DC (Indomitable Might).
 */
function passChance({sources, forced, statistic, modifier}, dc) {
  if ( forced.includes("automatic-success") ) return 1;
  if ( forced.includes("automatic-failure") ) return 0;
  if ( Number(statistic?.totalMinimum) >= dc ) return 1;
  return d20Chance({modifier, target: dc, rollMode: combineRollModes(sources), naturalMinimum: statistic?.naturalMinimum, dice: statistic?.dice});
}

/**
 * What a test offer's predicate sees of a check, an Action's or a sheet roll's alike (test-offer-card): `ability` (its
 * skill's when not named), `skill` and `proficient` (a skill or `tool` it is proficient in, as resolveActorCheckStatistic counts it:
 * Psi-Bolstered Knack).
 */
export function checkContext(actor, {ability=null, skill=null, tool=null}={}) {
  return {ability: ability ?? globalThis.CONFIG?.WILDPATH?.SKILLS?.[skill]?.ability ?? null, skill,
    ...(tool ? {tool} : {}), proficient: checkProficiency(actor, {skill, tool}) >= 1};
}

/** The damage types an Action deals, as tags (`damage:fire`) its save is known by; one still to be chosen is none. */
const damageTags = definition => uniqueStrings(normalizeArray(definition?.damage).map(entry => entry?.damageType).filter(type => type && !String(type).includes("{{")))
  .map(type => `damage:${type}`).filter(tag => !definition.tags?.includes(tag));

/**
 * What a save's RuleElement predicates see: its ability, and the Action's tags and damage types (`damage:fire`). Every spell is `magical` too, so
 * Magic Resistance (`{tagsAny: ["magical"]}`) covers spells and Actions tagged `magical` (a magic item's).
 * `save.fromSource`: the conditions the saver bears from the Action's user (`{eldritch-struck: true}`: Eldritch Strike).
 * `save.fighting`: the saver's Token is a Combatant of a started combat, hostile to the user's Token ("Advantage if
 * you or your allies are fighting it").
 * `save.allied`: the saver's Token is the user's own or of its disposition (alliedTokens), so an Action's `save.rollOutcomes`
 * can fail it for a willing creature ("An unwilling creature can make a Wisdom saving throw": True Polymorph).
 * An ability check in the save's place (`save.check`, `ability` its pick) sees what a check does (`check`: checkContext).
 */
export function saveContext(definition, ability, token=null, {saver=null, source=null, sourceToken=null, situations=null, game=globalThis.game}={}) {
  const tags = definition?.tags ?? [];
  // A repeated save's Action runs as its saver (`save.giverRef`, repeatSaveDefinition): it is still against what its effect's giver is.
  source = (definition?.save?.giverRef && effectGiverActor({flags: {wildpath: {conditionEffect: {sourceRef: definition.save.giverRef}}}}, globalThis.fromUuidSync, game)) || source;
  // What the save is against (`against:poisoned`): the conditions a failure gives, or a repeated save ends
  // (`save.against`), so "Advantage on saves to avoid or end the Poisoned condition" is a RollMode on that tag.
  const against = [...new Set([...(definition?.effects ?? []).map(effect => effect?.conditionId),
    ...(definition?.save?.against ?? [])].filter(Boolean))].map(condition => `against:${condition}`);
  const seen = [...tags, ...(tags.includes("spell") && !tags.includes("magical") ? ["magical"] : []), ...damageTags(definition), ...against];
  if ( definition?.save?.check ) return {context: {check: checkContext(saver, checkPick(ability)), tags: seen, ...(situations ? {situations} : {}),
    ...sunlightContext(token), ...environmentContext(token), ...fearContext(token)}};
  // Any started combat holding its Token, not the viewed one (`game.combat`): the authority may view another Scene.
  const fighting = Boolean(tokensHostile(sourceToken, token, game) && combatOf(token?.document ?? token, game)?.started);
  // `save.sourceType` and `save.sourceSubtype`: what the Action's user is (Scarab of Protection: "a harmful effect originating from an Undead");
  // `save.saverType` and `save.saverSubtype`: what the saver is, for its Action's `save.rollOutcomes` ("demons succeed
  // automatically"); `save.saverSize`: its Token's size (Ensnaring Strike: "A Large or larger creature has Advantage").
  const allied = Boolean(token && sourceToken && ((token.id === sourceToken.id) || alliedTokens(sourceToken, token)));
  // `save.distance`: feet from the saver to the Action's user (absent when not measured); `save.immune`: the conditions the
  // saver can't be given by that user (`save.immune.charmed`).
  const distance = (token?.parent && sourceToken && (token.parent === sourceToken.parent)) ? tokenDistance(token, sourceToken) : null;
  // `save.fromSaver`: the conditions the Action's user bears from the saver. `save.resists.<type>`, `save.immuneTo.<type>`: the damage types
  // the saver has Resistance or Immunity to, worked out when read.
  return {context: {save: {ability, fighting, allied, ...(Number.isFinite(distance) ? {distance} : {}), immune: conditionImmunityFacts(saver, source), fromSource: (saver && source) ? conditionsFrom(saver, source, game) : {},
    fromSaver: (saver && source) ? conditionsFrom(source, saver, game) : {},
    get resists() { return damageTypeFacts(saver, "resistances", token?.document ?? token); }, get immuneTo() { return damageTypeFacts(saver, "immunities", token?.document ?? token); },
    ...creatureFacts(source, "source"), ...creatureFacts(saver, "saver"), saverSize: token ? foundryTokenCreatureSize(token) : null},
    tags: seen,
    ...(situations ? {situations} : {}), ...sunlightContext(token), ...environmentContext(token), ...fearContext(token)}};
}

/**
 * The Advantage and Disadvantage on `targetActor`'s save against `definition`: its own (`save`, `save.<ability>`), and
 * those the Action's user `actor` imposes on the saves its Actions force (`imposed.save`, `imposed.save.<ability>`:
 * Magical Ambush while Invisible), and the Action's own for its saver (`save.rollModes`: Charm Person's Advantage while
 * fighting it). The target loop, the choice of save and the odds all read it, so they agree.
 */
export function saveRollModesFor({targetActor, actor=null, definition, ability, token=null, sourceToken=null, situations=null, game=globalThis.game,
  context=saveContext(definition, ability, token, {saver: targetActor, source: actor, sourceToken, situations, game})}) {
  const domains = ["save", `save.${ability}`];
  // Its own rules take away what others put on its save too (`no-disadvantage`).
  return keptRollModes([...(targetActor?.getRollModes?.(domains, context) ?? []),
    ...(actor?.getRollModes?.(["imposed.save", `imposed.save.${ability}`], context) ?? []),
    ...rollModesFromRuleElements([{ruleElements: definition?.save?.rollModes ?? []}], {domains, context: saverContext(targetActor, context.context)})],
  facts => targetActor?.getRollOutcomes?.(domains, {...context, context: {...context.context, ...facts}}));
}

/**
 * The outcomes forced on `targetActor`'s save against `definition` (automatic success or failure, Evasion): its own
 * (`save`, `save.<ability>`), and the Action's own for its saver (`save.rollOutcomes`: the 2024 Vrock's "demons succeed
 * automatically"). The target loop, the choice of save and the odds all read it, so they agree.
 */
export function saveRollOutcomesFor({targetActor, actor=null, definition, ability, token=null, sourceToken=null, situations=null, game=globalThis.game,
  context=saveContext(definition, ability, token, {saver: targetActor, source: actor, sourceToken, situations, game})}) {
  const domains = ["save", `save.${ability}`];
  return [...(targetActor?.getRollOutcomes?.(domains, context) ?? []),
    ...rollOutcomesFromRuleElements([{ruleElements: definition?.save?.rollOutcomes ?? []}], {domains, context: saverContext(targetActor, context.context)})];
}

/** An Action's own save rules read its saver as the saver's rules do: its Items (`wearing`, `itemCount`), data and conditions. */
function saverContext(saver, context) {
  return saver ? {actor: saver, actorSystem: saver.system, conditions: [...(saver.statuses ?? [])], ...context} : context;
}

/**
 * Why a d20 has Advantage or Disadvantage, each `{mode, name}` once, `name` a name or a lang key. To a player, a rule
 * from the aura of a creature it is not shown (seenBy) names nothing.
 */
function rollModeReasons(sources, {user, scene, action}) {
  const reasons = new Map();
  for ( const source of sources ) {
    // The Action's own rule for its saver (Charm Person's) is on no document.
    const name = shownContributionName(source, {user, scene, fallback: action?.name});
    reasons.set(`${source.mode}|${name}`, {mode: source.mode, name});
  }
  return [...reasons.values()];
}

/**
 * The odds of `action` against each of `targetTokens`, from the authority's own numbers: for an attack, the chance
 * to hit (its modifier against the target's defense, with every advantage and disadvantage, adjacency included);
 * for a save, the chance the target fails it (its save bonus against the DC, its own roll mode, automatic failure).
 * `user` sees the odds against a target when they are the GM, when the table's house rule shows odds to players
 * (`playersSeeOdds`), or when the target reveals its defenses to `actor`; a player never of a target it no longer sees
 * (seenBy). An area or a self Action has none. `reasons`: what gives each Advantage and Disadvantage (rollModeReasons).
 */
export function foundryActionOdds({actor, action, sourceToken=null, targetTokens=[], user=null, game=globalThis.game}) {
  const definitionResult = actionDefinitionFromAction(action, {actorSystem: actor?.system ?? null});
  const definition = definitionResult.ok ? definitionResult.definition : null;
  if ( !definition || !(definition.attack || definition.save) || ["area", "self", "none"].includes(definition.targeting?.type) ) return [];
  const {measured, viewer} = previewedFrom(definition, sourceToken, user);
  let playersSeeOdds = false;
  try { playersSeeOdds = game?.settings?.get("wildpath", "playersSeeOdds") === true; } catch (_error) {}
  const entries = targetTokens.filter(token => token?.actor && seenBy(user, token) && (user?.isGM || playersSeeOdds || revealedTo(token.actor, actor, "defenses", game)))
    .map(token => ({token, actor: token.actor, hint: {tokenId: token.id, sceneId: token.parent?.id ?? null}}));
  if ( !entries.length ) return [];
  if ( definition.attack ) {
    const turn = combatTurnKey(actor, game);
    const {tags} = attackTags(actor, definition, {item: action, ability: attackAbility(actor, definition.attack, {tags: definition.tags ?? []})});
    const defenseKey = definition.attack.defenseKey ?? "ac";
    const spatial = buildFoundryActionSpatialContext({sourceToken, measured, targetEntries: entries, game, defenseKey});
    return entries.flatMap(entry => {
      const armor = resolveActorDefense(entry.actor, defenseKey, {tags, context: {...sunlightContext(entry.token), ...environmentContext(entry.token)}})?.value;
      if ( !Number.isFinite(armor) ) return [];
      // Close combat counts only the foes the user may be told of, while the roll itself counts a GM-hidden one.
      const seen = attackContext(definition, spatial, entry, game, sourceToken, actor, {item: action, counts: foe => seenBy(user, foe), measured, viewer});
      const seenOf = () => seen;
      const sources = foundryAttackRollModeSources({actor, action, definition, targetEntries: [entry], seenOf});
      const rollMode = combineRollModes(sources);
      // As the attack itself is worked out against this target: the attacker's Modifiers that read it, high ground, the
      // target's own Modifiers on attacks against it, and its cover, which raises its AC.
      const statistics = actionCombatStatistics(actor, definition, {item: action, turn, target: entry.actor,
        context: {...seen, attack: {...seen.attack, rollMode}}});
      const cover = sourceToken ? actionCover({definition, sourceToken: measured, targetToken: entry.token, item: action}) : "none";
      const bonuses = foundryAttackBonuses({actor, action, definition, targets: [{tokenId: entry.token.id}], targetEntries: [{...entry, cover}],
        game, sourceToken: measured, seenOf});
      const defense = armor + (bonuses.defenseBonusByTarget?.[entry.token.id] ?? 0);
      const total = (statistics.attack?.modifierTotal ?? 0) + (bonuses.bonusByTarget?.[entry.token.id] ?? 0);
      const forced = foundryAttackOutcomes({actor, action, definition, targets: [{tokenId: entry.token.id}], targetEntries: [entry], seenOf});
      return [{tokenId: entry.token.id, name: entry.token.name, kind: "attack", modifier: total, defense, rollMode,
        reasons: rollModeReasons(sources, {user, scene: entry.token.parent, action}),
        chance: (forced?.[entry.token.id] === "automatic-miss") ? 0 : d20Chance({modifier: total, target: defense, rollMode, natural: true,
          naturalMinimum: statistics.attack?.naturalMinimum, dice: statistics.attack?.dice})}];
    });
  }
  const actorSystem = foundryActorSystemSnapshot(actor);
  const dc = actionDefinitionToResolverInput(definition, {actorSystem, save: {dcBonus: spellSaveDcBonus(actor, definition, action)}}).save?.dc?.value;
  if ( !Number.isFinite(dc) ) return [];
  return entries.map(({token, actor: target}) => {
    const cover = actionCover({definition, sourceToken: measured, targetToken: token, item: action});
    // The save it would choose, when its Action lets it (Grapple: Might or Agility).
    const ability = bestSaveAbility({definition, targetActor: target, saverToken: token, cover, actor, actorSystem, sourceToken, game});
    const numbers = saveNumbers({definition, ability, targetActor: target, actor, token, sourceToken, game, cover});
    const {sources, forced, modifier} = numbers;
    const automatic = forced.includes("automatic-success") || forced.includes("automatic-failure");
    return {tokenId: token.id, name: token.name, kind: definition.save.check ? "check" : "save", ability, dc, modifier, rollMode: combineRollModes(sources), automatic,
      reasons: automatic ? [] : rollModeReasons(sources, {user, scene: token.parent, action}), chance: 1 - passChance(numbers, dc)};
  });
}

/** Where an Action is measured and seen from while its user still aims it. */
function previewedFrom(definition, sourceToken, user) {
  // One always used from another creature's space: from the first there is. shortcut: with several, the one its user will pick may differ.
  const measured = standingFrom(sourceToken, (definition.actsFrom && !definition.actsFrom.orSelf) ? actingOrigins(definition.actsFrom, sourceToken, {user})[0] : null);
  return {measured, viewer: (definition.actsFrom?.sight === "own") ? sourceToken : measured};
}

/** What a player knows of a creature whose `damage` is revealed (foundryKnownDefenses): these, not its reductions or thresholds. */
const REVEALED_DEFENSES = ["immunities", "resistances", "vulnerabilities"];
/** `healing.received` rules change the healing as it lands (WildPathActor#receiveHealing), after any plan. */
const RECEIVED_HEALING = ["healing.received", "healing.received.multiplier", "healing.received.ceiling"];

/**
 * What `action` does to each of `targetTokens` before it is used, at its least and its most, by the resolvers a roll goes
 * through (previewTargetOutcome): nothing is spent, rolled or written. `definition` is its configured one (a slot, a chosen
 * type), `castLevel` its slot's level, `shares` how many of its hits each target takes by Token id (evenly shared without).
 *
 * The GM and a target's owner are told all of it: `adjusted` numbers after every defense, healing up to its missing Hit
 * Points, `blocked` (why it can't be healed or affected) and `fate` (what the least and the most make of it at 0 Hit
 * Points). Another player gets the plain amounts, the same whatever the creature is, so they give nothing of it away;
 * one its target reveals `damage` to has them after the Immunities, Resistances and Vulnerabilities it knows, no more.
 * None of a target it no longer sees (seenBy).
 * shortcut: "the most" is an ordinary hit's, not a critical one's, and what a miss or an area does is not told; add them when asked for.
 */
export function foundryActionOutcomes({actor, action, definition: configured=null, castLevel=null, sourceToken=null, targetTokens=[], shares=null,
  knockOut=false, user=null, game=globalThis.game}) {
  const written = configured ? null : actionDefinitionFromAction(action, {actorSystem: actor?.system ?? null});
  const definition = configured ?? (written.ok ? written.definition : null);
  if ( !(definition?.damage?.length || definition?.healing?.length) || ["area", "self", "none"].includes(definition.targeting?.type) ) return [];
  const tokens = targetTokens.filter(token => token?.actor && seenBy(user, token));
  if ( !tokens.length ) return [];
  const actorSystem = foundryActorSystemSnapshot(actor);
  const {measured, viewer} = previewedFrom(definition, sourceToken, user);
  const turn = combatTurnKey(actor, game);
  // Its own damage whatever the target: what an unknown creature is shown. Worked out only for one, as each reads every rule of its user.
  let plain = null;
  const plainDamage = () => {
    if ( !plain ) {
      const {damage} = actionCombatStatistics(actor, definition, {item: action, turn});
      plain = {damage: damage && {...damage, extraComponents: (damage.extraComponents ?? []).filter(onEveryHit)}};
    }
    return plain.damage;
  };
  const healing = definition.healing?.length ? actionCombatStatistics(actor, definition, {item: action, context: {castLevel}}).healing : null;
  // Each target's part of its user's own healing, or of a pool shared among several, is known only once it is dealt out.
  const heals = Boolean(definition.healing?.length) && !definition.healing.some(entry => entry.appliesTo || entry.cap || (entry.divided && (definition.targeting?.type !== "single")));
  const instances = definition.targeting?.repeatable
    ? Number(actionDefinitionToResolverInput(definition, {actorSystem}).targeting?.refinementPolicy?.instances) || 1 : 1;
  const countOf = (token, index) => shares?.[token.id]
    ?? (definition.targeting?.repeatable ? Math.floor(instances / tokens.length) + ((index < (instances % tokens.length)) ? 1 : 0) : 1);
  const entries = tokens.map(token => ({token, actor: token.actor, hint: {tokenId: token.id, sceneId: token.parent?.id ?? null}}));
  const spatial = buildFoundryActionSpatialContext({sourceToken, measured, targetEntries: entries, game, defenseKey: definition.attack?.defenseKey ?? "ac"});
  return entries.flatMap((entry, index) => {
    const {token, actor: target} = entry;
    const count = countOf(token, index);
    if ( count < 1 ) return [];
    const ref = {id: target.id ?? token.id, actorId: target.id ?? null, actorRef: target.uuid ?? null, uuid: target.uuid ?? null, tokenId: token.id};
    const told = {tokenId: token.id, name: token.name, count, attack: Boolean(definition.attack), save: Boolean(definition.save),
      temporary: Boolean(definition.healing?.length) && definition.healing.every(component => component.healingType === "temporary")};
    const shown = {actorSystem, healing: heals ? healing : null, target: ref, count};
    const previewed = heals ? definition : {...definition, healing: []};
    if ( !documentOwnedByUser(target, user) ) {
      const profile = revealedTo(target, actor, "damage", game) ? target.getDamageProfile?.({token}) ?? {} : null;
      const durability = profile && {targetSystems: {[token.id]: {resources: {health: {value: Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER}}}},
        adjustmentProfiles: {[token.id]: Object.fromEntries(REVEALED_DEFENSES.map(kind => [kind, profile[kind] ?? []]))},
        ...ignoring(actor, action, definition, {})};
      const {damage} = previewTargetOutcome({...previewed, healing: []}, {...shown, damage: plainDamage(), durability});
      return [{...told, adjusted: Boolean(profile), damage, healing: previewTargetOutcome({...previewed, damage: []}, shown).healing, blocked: [], fate: null}];
    }
    const system = foundryActorSystemSnapshot(target);
    const context = attackContext(definition, spatial, entry, game, sourceToken, actor, {item: action, counts: foe => seenBy(user, foe), measured, viewer});
    const seenOf = () => context;
    const rollMode = definition.attack ? combineRollModes(foundryAttackRollModeSources({actor, action, definition, targetEntries: [entry], seenOf})) : "normal";
    const attack = {...context, attack: {...context.attack, rollMode}};
    const forcedHit = definition.attack ? foundryAttackOutcomes({actor, action, definition, targets: [{tokenId: token.id}], targetEntries: [entry], seenOf})?.[token.id] : null;
    const critical = forcedHit === "critical-on-hit";
    const cover = definition.save ? actionCover({definition, sourceToken: measured, targetToken: token, item: action}) : "none";
    const {forced} = definition.save ? saveNumbers({definition, targetActor: target, actor, token, sourceToken, game,
      ability: bestSaveAbility({definition, targetActor: target, saverToken: token, actor, actorSystem, sourceToken, game, cover}), cover}) : {forced: []};
    const evades = ["evasion", "none-on-success"].find(outcome => forced.includes(outcome));
    const saves = forced.includes("automatic-success") ? ["success"] : forced.includes("automatic-failure") ? ["failure"] : ["failure", "success"];
    const {zeroHp, deathWard} = zeroHpAgainst(target, system, definition);
    const times = damageMultiplier(actor, definition, {item: action, contextOf: seenOf});
    const verdict = dropVerdict(actor, definition, {item: action, contextOf: seenOf});
    const profile = target.getDamageProfile?.({token}) ?? null;
    const unaffecting = (target === actor) ? null : target.unaffectingRule?.(definition, {castLevel})
      ?? (sourceToken ? areaBarsReach(measured, token, definition, {bar: "unaffected", castLevel}) : null);
    const barred = healingBarred(target, definition, {user, scene: token.parent});
    const own = previewTargetOutcome(previewed, {...shown,
      damage: actionCombatStatistics(actor, definition, {item: action, turn, ...(definition.attack ? {target, context: attack} : {})}).damage,
      healing: (heals && target.healingMaximized?.()) ? {...healing, maximumByTarget: {[token.id]: true}} : shown.healing,
      rollMode, critical, saves, overrides: evades ? [{type: evades}] : [], stateOf: () => relatedContext(target),
      heals: () => !barred.length,
      durability: {targetSystems: {[token.id]: system}, ...(profile ? {adjustmentProfiles: {[token.id]: profile}} : {}),
        ...(times !== 1 ? {multipliersByTarget: {[token.id]: times}} : {}), ...(verdict ? {dropVerdictsByTarget: {[token.id]: verdict}} : {}),
        // One that asks for a save may fail it: it is no sure rescue (fateOf).
        ...((zeroHp?.mode === "set") ? {zeroHpByTarget: {[token.id]: zeroHp}} : {}), ...(deathWard ? {deathWardsByTarget: {[token.id]: deathWard}} : {}),
        ...ignoring(actor, action, definition, definition.attack ? attack : {})}});
    return [{...told, save: told.save && (saves.length > 1), adjusted: true, damage: unaffecting ? null : own.damage,
      healing: (unaffecting || barred.length || (!told.temporary && target.hasModifiers?.(RECEIVED_HEALING))) ? null : landedHealing(own.healing, told.temporary, system),
      blocked: unaffecting ? [{key: "WILDPATH.OUTCOME.Unaffected", data: {}}] : barred,
      fate: (unaffecting || (forcedHit === "automatic-miss")) ? null : fateOf(own.damage, {definition, actor: target, critical, asks: zeroHp?.mode === "save", count,
        legacyRules: game?.settings?.get?.("wildpath", "rulesVersion") === "2014",
        knockOut: knockOut && (definition.attack?.type === "melee")})}];
  });
}

const ignoring = (actor, item, definition, context) => {
  const adjustments = ignoredDefenses(actor, {tags: definition.tags ?? [], attack: definition.attack, context, item});
  return adjustments ? {adjustments} : {};
};

/** Healing as it lands: the Hit Points it gives back (a 2014 form's are its Temporary Hit Points). Temporary Hit Points are told as given, with what `system`'s rules add. */
function landedHealing(figure, temporary, system) {
  const bonus = temporary ? Number(system.temporaryHealthReceived) || 0 : 0;
  const given = ({min, max}) => ({min: min && Math.max(min + bonus, 0), max: max && Math.max(max + bonus, 0)});
  if ( figure && bonus ) return {...figure, total: given(figure.total), ranges: figure.ranges.map(range => ({...range, ...given(range)}))};
  if ( !figure?.ends || temporary ) return figure;
  // shortcut: healing that also gives Temporary Hit Points is told as rolled, uncapped; cap its healing alone when one matters.
  if ( figure.ranges.some(range => range.type === "temporary") ) return figure;
  const landed = plans => plans.reduce((sum, plan) => sum + Math.max(((plan.to ?? 0) - (plan.from ?? 0))
    + ((plan.metadata?.form && plan.temporary) ? (plan.temporary.to - plan.temporary.from) : 0), 0), 0);
  const total = {min: landed(figure.ends.min), max: landed(figure.ends.max)};
  return {...figure, total, ranges: [{type: "", ...total}]};
}

/** Why `target` regains no Hit Points from `definition` now, by name where a rule says so; empty when it can, or when it heals nothing. */
function healingBarred(target, definition, {user, scene}) {
  if ( !definition.healing?.some(entry => entry.healingType !== "temporary") ) {
    return (definition.healing?.length && (target.system?.resourceCaps?.temporaryHealth === 0)) ? [{key: "WILDPATH.OUTCOME.NoTemporary", data: {}}] : [];
  }
  const because = data => [{key: "WILDPATH.OUTCOME.NoHealing", data}];
  if ( deadCreature(target) && !definition.effects?.some(effect => (effect?.conditionId === "dead") && (Number(effect.levels) < 0)) ) return because({cause: "WILDPATH.OUTCOME.Dead"});
  if ( target.system?.resourceCaps?.healing === 0 ) {
    const [reason] = rollModeReasons(target.resourceCapSources?.("healing") ?? [], {user, scene});
    return because({cause: reason?.name ?? "WILDPATH.REASONS.Other"});
  }
  const {value, max} = target.system?.resources?.health ?? {};
  return (Number(value) >= Number(max)) ? [{key: "WILDPATH.OUTCOME.FullHealth", data: {}}] : [];
}

/**
 * What the least and the most of `damage` make of a creature above 0 Hit Points, by its own dying rule (dyingConsequence):
 * `dies`, `falls` (0 Hit Points, not dead) or `out` (knocked out). `least` is null unless even the least on a hit or a failed
 * save (`when`: hit, all of several, fail, or sure) does it, `most` when the most does not.
 */
function fateOf(damage, {definition, actor, critical, asks, count, legacyRules, knockOut}) {
  if ( !damage?.full.ends ) return null;
  const at = plans => {
    const change = plans.find(plan => (plan.from > 0) && (plan.to === 0));
    if ( !change ) return null;
    // Its form drops, not the creature.
    if ( actor.transformation?.policy?.hitPoints ) return "falls";
    const consequence = dyingConsequence(actor, change, {critical, kills: killsAtZeroFor(definition, actor), stable: definition.stableAtZero === true, knockOut, legacyRules});
    return consequence?.die ? "dies" : consequence?.knockedOut ? "out" : "falls";
  };
  const most = at(damage.full.ends.max);
  const least = asks ? null : at(damage.full.ends.min);
  const either = !damage.saved || (at(damage.saved.ends.min) === least);
  const when = definition.attack ? (!either ? null : (count > 1) ? "all" : "hit") : either ? "sure" : "fail";
  return most ? {most, least: when ? least : null, when} : null;
}

/**
 * The Immunities, Resistances and Vulnerabilities of each of `targetTokens` that `user` may know: the GM always, a player
 * when the target reveals `damage` to `actor` (a `Reveal` rule: Know Your Enemy's effect on it, Hunter's Lore on its own
 * mark). Each damage entry is its damage types (none: all damage); `conditions` are the conditions it is immune to
 * when `actor` gives them (those limited to some givers counted for `actor`). A player is told nothing of a target the GM
 * hid or its canvas no longer shows: Foundry keeps a target targeted after it is hidden or leaves sight.
 */
export function foundryKnownDefenses({actor, targetTokens=[], user=null, game=globalThis.game}) {
  return targetTokens.filter(token => token?.actor && seenBy(user, token) && (user?.isGM || revealedTo(token.actor, actor, "damage", game))).map(token => (
    {tokenId: token.id, name: token.name, ...creatureDefenses(token.actor, {token, giver: actor})}));
}

const limited = entry => Boolean(entry.from?.length || entry.notFrom?.length);

/** What `actor`'s own rules and the auras around it make it immune, resistant and vulnerable to, now (against `giver`'s conditions). */
export function creatureDefenses(actor, {token=null, giver=null}={}) {
  const profile = actor.getDamageProfile?.({token}) ?? null;
  // shortcut: an entry's damage types only, not its tags (no converted creature limits one by tags yet).
  const types = kind => (profile?.[kind] ?? []).filter(entry => !limited(entry)).map(entry => [...(entry.damageTypes ?? [])]);
  // Those against damage with some causes only (`from`, `notFrom`: a Ring of Feather Falling's falls), told as such.
  const some = {};
  for ( const kind of ["immunities", "resistances", "vulnerabilities"] ) {
    const entries = (profile?.[kind] ?? []).filter(limited);
    if ( entries.length ) some[kind] = entries.map(entry => [...(entry.damageTypes ?? [])]);
  }
  return {...(Object.keys(some).length ? {some} : {}), immunities: types("immunities"), resistances: types("resistances"), vulnerabilities: types("vulnerabilities"),
    conditions: [...(actor.getConditionImmunities?.(giver) ?? [])]};
}

/**
 * The controller that pays a companion's controller costs, or a vehicle's crew Action's (any creature aboard may be
 * one; the Action's `requires` reads its role): the one the intent names, else the first listed controller the sender
 * owns (a GM owns every one) that `accepts`, else the first it owns. An Action that is not its controller's needs none.
 */
async function foundryActionController({action, actor, intent, sender, game, accepts=() => true}) {
  const result = actionDefinitionFromAction(action, {actorSystem: actor?.system ?? null});
  // One its controller takes for free (`byController`: a pack's move) is the controller's too.
  if ( !result.ok || !controllerPaid(result.definition) ) return {ok: true, actor: null};
  const controllers = [...(actor.system?.companion?.controllers ?? []), ...(actor.system?.aboard ?? []).map(entry => entry.actorUuid)];
  const named = typeof intent.controllerRef === "string" ? [intent.controllerRef] : controllers;
  const owned = [];
  for ( const ref of [...new Set(named)].filter(entry => controllers.includes(entry)) ) {
    const candidate = await resolveFoundryDocumentRef(ref, {game, kind: "actor"});
    if ( candidate && documentOwnedByUser(candidate, sender) ) owned.push(candidate);
  }
  const chosen = owned.find(candidate => accepts(candidate)) ?? owned[0];
  if ( chosen ) return {ok: true, actor: chosen};
  return {ok: false, code: MULTIPLAYER_AUTHORITY_CODES.WRONG_USER,
    reason: "This Action costs its controller, and the sender controls none of its controllers."};
}

/**
 * What a completed Action or reaction ends by what it did: its attacks (the duplicates they hit too), saves, damage and
 * healing, and by being used (`used`, `ownUse`: endEffectsOnActing). Then a ward that kept a creature up at 0 Hit Points
 * (Death Ward) ends, and a phase that did (a mythic creature's) begins.
 */
export async function endEffectsAfterAction(event, {fromUuid=globalThis.fromUuid ?? (() => null), game=globalThis.game}={}) {
  await endEffectsWhenAttacked(event, {fromUuid, game});
  await spendDecoys(event, {fromUuid});
  await endEffectsWhenSaved(event, {fromUuid});
  await endEffectsWhenDamaged(event, {fromUuid});
  await endEffectsWhenHealed(event, {fromUuid});
  await endEffectsOnActing(event, {fromUuid});
  for ( const record of event.state?.results?.zeroHp ?? [] ) {
    if ( record.kept && record.effectUuid ) await (await fromUuid(record.effectUuid))?.delete?.();
    if ( record.kept && record.flag && record.actorUuid ) await beginPhase(await fromUuid(record.actorUuid), record, {game});
  }
}

/**
 * Whether its creature used a completed reaction, for its `acts` endings: a spell it cast or one that costs its Reaction,
 * not one declined nor a free rider on its own hit.
 */
export function reactionUsed(state) {
  const {tags} = actionCompletedEvent({state});
  return !configurationDeclined(state?.configuration) && (tags.includes("cast") || tags.includes("cost:reaction"));
}

/**
 * After an attack Action, the effects that end on an attack, now that the attack has had them (`endsWhen`): each
 * attacked creature's `attacked` effects (Help's Distracted) and those from the attacker (`attackedBySource`, a Vex),
 * and the attacker's own `attacks` effects (a Sap), and its `hits` effects on a hit. An effect this Action has just applied to a
 * creature it hit stays.
 */
/**
 * Effects that end once their creature makes a saving throw (`endsWhen: "saves"`: Staggering Blow), or one against an
 * Action of the creature that applied them (`savedBySource`: Eldritch Strike), after an Action's save. One this Action
 * has just applied stays.
 */
export async function endEffectsWhenSaved({state}, {fromUuid}) {
  const saved = (state?.results?.saveResolution?.results ?? []).filter(result => result?.ok !== false)
    .map(result => String(result?.target?.tokenId ?? "")).filter(Boolean);
  if ( !saved.length ) return [];
  const sourceToken = await fromUuid(String(state?.source?.tokenRef ?? ""));
  const scene = sourceToken?.parent ?? null;
  const source = sourceToken?.actor ?? null;
  const ended = [];
  const {tags} = actionCompletedEvent({state});
  const {check, abilityByTarget} = state.input?.save ?? {};
  for ( const tokenId of new Set(saved) ) {
    const actor = scene?.tokens?.get(tokenId)?.actor;
    // It made an ability check in the save's place, which ends what ends on one.
    if ( check ) {
      ended.push(...await endEffectsWhenChecked(actor, checkPick(abilityByTarget?.[tokenId] ?? check[0])));
      continue;
    }
    const fromSource = new Set((actor && source) ? effectsFrom(actor, source).map(effect => effect.id) : []);
    const effects = [...(actor?.effects ?? [])].map(effect => ({effect, when: endsOn(effect, "saves", tags) ? "saves"
      : (endsOn(effect, "savedBySource", tags) && fromSource.has(effect.id)
        && !(effect.flags.wildpath.conditionEffect.metadata?.resolutionIds ?? []).includes(state.id)) ? "savedBySource" : null}))
      .filter(entry => entry.when);
    ended.push(...await endEffects(actor, effects));
  }
  return ended;
}

/**
 * Effects that end once their creature makes the ability check they help (Assist: `endsWhen: "checks"`, its Advantage
 * on `check.<skill>`): after an Action's check, or one rolled from the sheet (documents/actor.mjs).
 */
export async function endEffectsWhenChecked(actor, check) {
  if ( !actor?.effects || !check ) return [];
  const domains = new Set(["check", check.ability ? `check.${check.ability}` : null, check.skill ? `check.${check.skill}` : null].filter(Boolean));
  const used = [...actor.effects].filter(effect => endsOn(effect, "checks")
    && (effect.system?.ruleElements ?? []).some(rule => (rule.data?.domains ?? []).some(domain => domains.has(domain))));
  return endEffects(actor, used.map(effect => ({effect, when: "checks"})));
}

/**
 * A successful Escape or Free from a hold whose end ends its whole spell (`metadata.escapeEndsAll`: Ensnaring Strike's
 * "On a success, the spell ends") ends the other effects that Action gave its creature too: the ids the common action
 * named (`check.endsEffects`, common-actions.mts) that the held creature still has (the Action's target: itself for
 * Escape, another for Free). A hold with `escapeItem` (`check.escapeItem`: Iron Bands) then destroys the Item it came from
 * (destroyOriginItem). The authority-built Slip (uuid `common:slip`) has no check: once completed, it ends the hold it
 * paid movement for and its group (`metadata.endsEffects`); so does an Escape or Free from a hold that asks no check, and
 * Stand its creature's every Prone, Extinguish its every Burning, and a Help that gets a creature up (`helpRevives`) what held it down.
 */
export async function endEffectsWhenEscaped(event={}, {fromUuid=globalThis.fromUuid ?? (() => null), game=globalThis.game}={}) {
  const {options, state} = event;
  const check = state?.actionDefinition?.check;
  // One without a check: Slip, Stand, an Escape or Free that takes none (`escapeDC: "none"`), or Help on a creature at 0 Hit Points.
  const slipped = !check && ["slip", "stand", "extinguish", "escape", "free", "help"].includes(commonActionId(options?.action?.uuid));
  if ( !slipped && (state?.results?.checkResolution?.success !== true) ) return [];
  const ids = new Set((slipped ? state?.actionDefinition?.metadata?.endsEffects : check?.endsEffects) ?? []);
  const actor = options?.targetActors?.[options?.targets?.[0]?.actorRef] ?? options?.actor;
  // Help got nobody up who can't regain Hit Points: it lies there as it did.
  if ( (commonActionId(options?.action?.uuid) === "help") && (actor?.system?.resources?.health?.value === 0) ) return [];
  const ended = [...(actor?.effects ?? [])].filter(effect => ids.has(effect.id)).map(effect => effect.id);
  if ( ended.length ) await actor.deleteEmbeddedDocuments("ActiveEffect", ended);
  const escapeItem = check?.escapeItem ?? state?.actionDefinition?.metadata?.escapeItem;
  // Only the authority-built Escape or Free (uuid `common:<id>`) is trusted to name an Item: an authored Action's check could
  // name any Item in the world. shortcut: a Trigger-run Escape (uuid null) destroys nothing; key it on the run if one needs it.
  if ( commonActionId(options?.action?.uuid) && (escapeItem?.outcome === "destroy") ) await destroyOriginItem(escapeItem.origin, event, {fromUuid, game});
  return ended;
}

/**
 * Effects that end when their creature takes damage (Knock Out's Unconscious, `metadata.endsWhen: "damaged"`): any damage
 * this Action dealt it ends them, except the damage of the resolution that applied them (its hit), named in their
 * `metadata.resolutionIds`, and that of the attacker's other riders on that same hit (Ammunition of Slaying's Force).
 * `damagedByAllyOfSource` (a charm): only damage dealt by the creature that gave the effect, or by an ally of it; none from
 * a trap, a fall or the creature itself.
 * shortcut: allies are told by the giver's Token on the damaging creature's Scene, so with the giver on another Scene only
 * its own damage ends it; upgrade by finding the giver on any Scene if play needs it.
 */
export async function endEffectsWhenDamaged({state}, {fromUuid}) {
  const damaged = damagedTargetsOf(state);
  const ended = [];
  const {tags} = actionCompletedEvent({state});
  // A rider's hit is its parent; a reaction of another creature, or one with an attack of its own, is no part of that hit.
  const rider = state?.sourceEvent?.source?.tokenId && (state.sourceEvent.source.tokenId === state.source?.tokenId) && !state.results?.attackResolution;
  const hit = [state?.id, rider ? state.parentId : null].filter(Boolean);
  const dealer = damaged.length ? await fromUuid(String(state?.source?.tokenRef ?? "")) : null;
  for ( const target of damaged ) {
    const document = await fromUuid(String(target.uuid ?? target.actorRef ?? ""));
    const actor = document?.actor ?? document;
    const byOther = Boolean(actor && dealer?.actor) && (dealer.actor.uuid !== actor.uuid);
    const fromDealer = new Set(byOther ? effectsFrom(actor, dealer.actor).map(effect => effect.id) : []);
    const ending = effect => (endsOn(effect, "damaged", tags) ? "damaged" : null)
      ?? ((byOther && endsOn(effect, "damagedByAllyOfSource", tags)
        && (fromDealer.has(effect.id) || alliedTokens(dealer, effectGiver(effect, actor, dealer.parent)))) ? "damagedByAllyOfSource" : null);
    const effects = [...(actor?.effects ?? [])].filter(effect =>
      !(effect.flags?.wildpath?.conditionEffect?.metadata?.resolutionIds ?? []).some(id => hit.includes(id)));
    ended.push(...await endEffects(actor, effects.map(effect => ({effect, when: ending(effect)})).filter(entry => entry.when)));
  }
  return ended;
}

/**
 * Effects that end once an Action restores Hit Points to their creature (`healed`: a wound "until a spell restores Hit
 * Points to it", `{when: "healed", actions: {tagsAny: ["spell"]}}`): its healing plans that raised Hit Points above where
 * they were (Temporary Hit Points are no healing). One this Action has just applied stays.
 */
export async function endEffectsWhenHealed({state}, {fromUuid}) {
  const healed = (state?.mutationPlans ?? []).filter(entry => ["healing", "durabilityHealing"].includes(entry?.type)
    && (entry.plan?.ok !== false) && ((Number(entry.plan?.appliedAmount) || 0) > 0)).map(entry => entry.target).filter(Boolean);
  const ended = [];
  const {tags} = actionCompletedEvent({state});
  for ( const target of healed ) {
    const document = await fromUuid(String(target.uuid ?? target.actorRef ?? ""));
    const actor = document?.actor ?? document;
    const effects = [...(actor?.effects ?? [])].filter(effect => endsOn(effect, "healed", tags)
      && !(effect.flags?.wildpath?.conditionEffect?.metadata?.resolutionIds ?? []).includes(state.id));
    ended.push(...await endEffects(actor, effects.map(effect => ({effect, when: "healed"}))));
  }
  return ended;
}

/**
 * Effects on an Action's own creature that end once it acts (Invisibility: "after the target makes an attack roll,
 * deals damage, or casts a spell"): `damages`, when it dealt damage above 0 (Temporary Hit Points too, Q23) to another
 * creature; `forcesSave`, when it made another creature save; `acts`, when it is an Action its creature used (not a
 * Trigger's or a lasting area's run: `used`), or one run as part of such a use (`ownUse`: a definition's `uses`), each matched against its tags (actionCompletedEvent: `cast` only for a
 * spell cast, not a follow-up such as moving Moonbeam). Damage and saves from its automatic runs count too (Q152 (a)
 * default). One this Action has just applied stays. Its attacks are endEffectsWhenAttacked's (`attacks`, `hits`).
 * `countered`: a cast a counter stopped (counteredCastEvent), still cast (Q97 (b)) but dealing nothing: only `acts`,
 * read against its tags.
 */
export async function endEffectsOnActing({state, used=true, ownUse=false}, {fromUuid, countered=null}) {
  // An Action, not a move (a staged movement's record has no ActionDefinition), as reportActionCompleted.
  if ( !state?.actionDefinition ) return [];
  const sourceToken = await fromUuid?.(String(state?.source?.tokenRef ?? ""));
  const actor = sourceToken?.actor ?? null;
  if ( !actor?.effects ) return [];
  let damages = false;
  for ( const entry of countered ? [] : (state?.mutationPlans ?? []) ) {
    if ( damages || (entry?.type !== "durabilityDamage") || (entry.plan?.ok === false) || !(planTaken(entry.plan) > 0) ) continue;
    const document = await fromUuid(String(entry.target?.uuid ?? entry.target?.actorRef ?? ""));
    damages = Boolean(document) && ((document.actor ?? document).uuid !== actor.uuid);
  }
  const forcesSave = !countered && !state?.input?.save?.check && (state?.results?.saveResolution?.results ?? [])
    .some(result => result?.target?.tokenId && (String(result.target.tokenId) !== String(sourceToken.id)));
  const {tags} = countered ?? actionCompletedEvent({state});
  // A held die its use added (`spent-effect:<id>`: a cast choice, cast-options.mts heldDiceChoices) is spent, unless countered.
  const ending = effect => ((!countered && tags.includes(`spent-effect:${effect.id}`)) ? "spent" : null)
    ?? ((damages && endsOn(effect, "damages", tags)) ? "damages" : null)
    ?? ((forcesSave && endsOn(effect, "forcesSave", tags)) ? "forcesSave" : null)
    ?? ((((used !== false) || ownUse) && endsOn(effect, "acts", tags)) ? "acts" : null);
  return endEffects(actor, [...actor.effects].filter(effect => !(effect.flags?.wildpath?.conditionEffect?.metadata?.resolutionIds ?? [])
    .includes(state.id)).map(effect => ({effect, when: ending(effect)})).filter(entry => entry.when));
}

/**
 * The status watcher, on the active GM, for an effect created (`created`) or deleted on a creature; not a rollback's
 * restore (`wildpath.rollback`) nor a rollback's or replacement's deletion (`wildpath.ended: false`):
 * - a deletion that took a status from its creature ends, on it, its effects watching that status (`{when: "statusEnds",
 *   status}`, `of: "self"` the default) and, on any creature, the ones it gave watching it as their giver's (`of:
 *   "source"`: Vitality of the Tree's Temporary Hit Points "when your Rage ends"), once none of `status` is left. A Rage
 *   replaced by a new one keeps `raging`, so nothing ends;
 * - a plane status coming or going (WILDPATH.CONDITIONS' `plane` or `removes`: Ethereal, Banished) ends the effects it
 *   gave whose creature is now on another plane, and its own whose giver is (`sourceAway`: an Aboleth's charm);
 * - an ending effect that gave Temporary Hit Points and takes them back (`temporaryHealthVanishes`, its `amount.value`
 *   the pool its Action gave: `amount: {temporaryHealth: true}`) clears its creature's, when they are no more than that.
 *   Same shortcut as a transformation's (documents/actor.mjs): a smaller pool gained since from elsewhere goes too.
 * shortcut: a status lost by an effect disabled, or with an Item deleted (no deleteActiveEffect), ends nothing; upgrade
 * by watching updateActiveEffect and deleteItem once a status rides on one.
 */
export async function endEffectsOnStatusChange(effect, options={}, {created=false, game=globalThis.game}={}) {
  if ( (game?.users?.activeGM?.id !== game?.user?.id) || (options?.wildpath?.ended === false) || options?.wildpath?.rollback ) return [];
  const parent = effect?.parent;
  const actor = (parent?.documentName === "Item") ? parent.actor : parent;
  if ( !actor?.effects ) return [];
  const definition = effect.flags?.wildpath?.conditionEffect?.definition;
  const temporary = Number(actor.system?.resources?.health?.temp) || 0;
  if ( !created && definition?.temporaryHealthVanishes && (temporary > 0) && (temporary <= (Number(definition.amount?.value) || 0)) ) {
    await actor.update({"system.resources.health.temp": 0});
  }
  const statuses = new Set(actor.statuses ?? []);
  // Its statuses this change gave (a creation) or took (a deletion: none left from another effect).
  const changed = [...(effect.statuses ?? [])].filter(status => created === statuses.has(status));
  const lost = !created && (changed.length > 0);
  const moved = changed.some(status => WILDPATH.CONDITIONS[status]?.plane || WILDPATH.CONDITIONS[status]?.removes);
  if ( !lost && !moved ) return [];
  const plane = planeOf(actor);
  // Only a watched status this change took: losing Prone ends no Rage watcher whose creature never raged.
  // Its own time ran out, as V14 deletes it then: no ending for one that watches for an `early` end (Flesh to Stone's stone).
  const ranOut = !created && (effect.duration?.remaining <= 0);
  const statusGone = (entry, of) => effectEndings(entry).some(ending => (ending.when === "statusEnds") && ((ending.of ?? "self") === of)
    && !(ending.early && ranOut)
    && [ending.status].flat().some(status => changed.includes(status))
    && ![ending.status].flat().some(status => statuses.has(status)));
  const away = entry => moved && endsOn(entry, "sourceAway");
  // A giver that is gone (no Token or Actor left) is no giver elsewhere: its death is `sourceDies`.
  const giverAway = entry => {
    const giver = effectGiverActor(entry, globalThis.fromUuidSync, game);
    return Boolean(giver) && (planeOf(giver) !== plane);
  };
  const ended = [];
  for ( const holder of new Set([actor, ...creaturesWithEffects(game)]) ) {
    const watching = [...(holder.effects ?? [])].filter(entry => endsOn(entry, "statusEnds") || endsOn(entry, "sourceAway"));
    if ( !watching.length ) continue;
    const given = new Set(effectsFrom(holder, actor, game).map(entry => entry.id));
    const own = holder === actor;
    const ending = watching.filter(entry => !statusEndingsPending.has(`${holder.uuid}.${entry.id}`)).map(entry => ({effect: entry,
      when: ((lost && own && statusGone(entry, "self")) || (lost && given.has(entry.id) && statusGone(entry, "source"))) ? "statusEnds"
        : ((away(entry) && given.has(entry.id) && (planeOf(holder) !== plane)) || (away(entry) && own && giverAway(entry))) ? "sourceAway"
          : null})).filter(entry => entry.when);
    if ( !ending.length ) continue;
    ended.push(...await endOnce(holder, ending));
  }
  return ended;
}

/**
 * Effects that end with the gear they came from (`itemGone`; `metadata.fromItem`, withCarrier), on whichever creature they
 * landed, on the active GM: once `item` is `gone` (deleted, handed over) or, still carried, is unequipped or needs an
 * attunement it no longer has. `itemLost` is the narrower one: not for being unequipped (itemEndings). A stack one smaller
 * still counts.
 */
export async function endEffectsWithItem(item, {gone=false, game=globalThis.game}={}) {
  if ( (game?.users?.activeGM?.id !== game?.user?.id) || !item?.actor ) return [];
  const endings = itemEndings(item, gone);
  const endingOf = effect => endings.find(when => endsOn(effect, when)) ?? null;
  const ended = [];
  for ( const holder of new Set([item.actor, ...creaturesWithEffects(game)]) ) {
    const ending = [...(holder.effects ?? [])].filter(effect => endingOf(effect) && !statusEndingsPending.has(`${holder.uuid}.${effect.id}`)
      && (effect.flags?.wildpath?.conditionEffect?.metadata?.fromItem === item.uuid));
    if ( !ending.length ) continue;
    ended.push(...await endOnce(holder, ending.map(effect => ({effect, when: endingOf(effect)}))));
  }
  return ended;
}

/** Ends the magic on its creature that `effect` ends as it is given (magicEndedBy), on the active GM, with the world's surfaces on; the chat says so. */
export async function endMagicBy(effect, options={}, {game=globalThis.game}={}) {
  if ( (game?.users?.activeGM?.id !== game?.user?.id) || options?.wildpath?.rollback || options?.wildpath?.settled || !surfacesOn() ) return [];
  const actor = effect.parent;
  const ending = magicEndedBy(effect).filter(({id}) => !statusEndingsPending.has(`${actor.uuid}.${id}`));
  if ( !ending.length ) return [];
  // Said as what an Action ends is: nothing else tells why it is seen again, or awake.
  const token = creatureToken(actor);
  const list = ending.map(({name}) => token?.hidden ? name : `${name} (${token?.name ?? actor.name})`).join(", ");
  const ended = await endOnce(actor, ending.map(each => ({effect: each, when: effect.system.type})));
  await globalThis.ChatMessage?.create?.({content: `<p>${escape(game.i18n.format("WILDPATH.NOTIFY.EndedEffects", {action: effect.name, list}))}</p>`});
  return ended;
}

/** Effects that end once their creature rides no mount (`dismounts`), on the active GM: foundry-v14-mounts tells when. */
export async function endEffectsOffMount(actor) {
  const ending = [...(actor?.effects ?? [])].filter(effect => endsOn(effect, "dismounts") && !statusEndingsPending.has(`${actor.uuid}.${effect.id}`));
  return ending.length ? endOnce(actor, ending.map(effect => ({effect, when: "dismounts"}))) : [];
}

// The effects a watcher run is deleting: one batch removing two statuses calls the hooks back to back on the same final
// statuses, and the second run must not delete them again.
const statusEndingsPending = new Set();

/**
 * Ends `ended` (`[{effect, when}]`, `when` the ending that ended it) on `holder`, one deletion per ending, each passing
 * its cause (`{wildpath: {endedBy: when}}`): an `effect.ended` Trigger reads it as `event.data.endedBy` (the dispatcher's
 * onEffectDeleted, from whichever client deleted it, so a Trigger must not rely on it to tell a player's deletion from an
 * automatic ending), so Booming Blade's thunder answers its creature moving and not its
 * duration running out. The ended effects' ids.
 */
export async function endEffects(holder, ended) {
  for ( const when of new Set(ended.map(entry => entry.when)) ) {
    await holder.deleteEmbeddedDocuments("ActiveEffect", ended.filter(entry => entry.when === when).map(entry => entry.effect.id),
      {wildpath: {endedBy: when}});
  }
  return ended.map(entry => entry.effect.id);
}

/** Ends `ended` as endEffects does, marked as pending until they are gone, so another watcher does not end them again. */
async function endOnce(holder, ended) {
  const keys = ended.map(({effect}) => `${holder.uuid}.${effect.id}`);
  for ( const key of keys ) statusEndingsPending.add(key);
  try {
    return await endEffects(holder, ended);
  } finally {
    for ( const key of keys ) statusEndingsPending.delete(key);
  }
}

// The feet each `moves` effect has seen its creature walk, by move (movementId), counted as each step lands.
const walkedSince = new Map();
// The same summed over a turn, for an ending with `feet`, by creature and effect: `{during, all, willing}`, `during` the
// turn (combatTurnKey), or the move itself outside combat.
const walkedDuring = new Map();

/**
 * Effects that end once their creature moves (`{when: "moves", feet?, willing?}`), on the active GM. With `feet` above 0:
 * at the step that brings what it walked this turn while the effect existed to that many (all of one move outside combat).
 * Without: as the move finishes (`movement.completed` and `movement.interrupted`, fired once, on the authority that
 * committed it), when it walked at least a step of it while the effect existed. Steps (`movement.transition`) are counted
 * on WildPath's grid, so Difficult Terrain does not count double; with `willing: true` only its own movement counts
 * (`movementKind: "voluntary"`, not a push, pull or teleport). A step's event fires before any reaction or area its
 * landing sets off, so an effect applied mid-move (a snare's area entered, an opportunity attack's Booming Blade) counts
 * only the steps after it. Booming Blade's "willingly moves 5 feet or more" is `{when: "moves", feet: 5, willing: true}`,
 * its thunder an `effect.ended` Trigger requiring `event.data.endedBy` to be "moves"; "until you stop moving" is
 * `{when: "moves"}`.
 * shortcut: a move without tactical anchors (gridless) ends nothing, and a reload forgets what was walked this turn;
 * upgrade by keeping the total on the effect if a rule needs it.
 */
export async function endEffectsWhenMoved(event, {game=globalThis.game}={}) {
  const data = event?.data;
  const finished = [AUTOMATION_EVENT_TYPES.MOVEMENT_COMPLETED, AUTOMATION_EVENT_TYPES.MOVEMENT_INTERRUPTED].includes(event?.type);
  if ( (!finished && (event?.type !== AUTOMATION_EVENT_TYPES.MOVEMENT_TRANSITION))
    || (game?.users?.activeGM?.id !== game?.user?.id) ) return [];
  const ref = parseEntityRef(data?.tokenRef);
  const scene = ref.ok ? game.scenes?.get?.(String(ref.scope)) : null;
  const actor = scene?.tokens?.get?.(String(ref.id))?.actor;
  const moving = [...(actor?.effects ?? [])].filter(effect => effectEndings(effect).some(ending => ending.when === "moves"));
  if ( !finished ) {
    // Counted before any await, so the step lands before the reactions and areas it sets off.
    if ( !moving.length || !data.from?.anchor || !data.to?.anchor ) return [];
    const climbed = (data.to.footprint?.levels?.bottom ?? 0) - (data.from.footprint?.levels?.bottom ?? 0);
    const step = Math.max(fieldDistance(data.from.anchor, data.to.anchor, data.from.footprint?.topology), Math.abs(climbed))
      * (Number(scene.grid?.distance) || 5);
    const walked = walkedSince.get(data.movementId) ?? new Map();
    walkedSince.set(data.movementId, walked);
    const turn = combatTurnKey(actor, game);
    const during = turn ?? data.movementId;
    // Another fight's turns say nothing of this one's.
    const past = total => turn && total.turn && (total.turn !== turn) && (total.turn.split(":")[0] === turn.split(":")[0]);
    for ( const [key, total] of walkedDuring ) if ( past(total) ) walkedDuring.delete(key);
    const reached = [];
    for ( const effect of moving ) {
      walked.set(effect.id, (walked.get(effect.id) ?? 0) + step);
      const key = `${actor.uuid}.${effect.id}`;
      const before = walkedDuring.get(key);
      const total = (before?.during === during) ? before : {turn, during, all: 0, willing: 0};
      total.all += step;
      if ( data.movementKind === "voluntary" ) total.willing += step;
      walkedDuring.set(key, total);
      if ( !statusEndingsPending.has(key) && effectEndings(effect).some(ending => (ending.when === "moves") && (ending.feet > 0)
        && ((ending.willing ? total.willing : total.all) >= ending.feet)) ) reached.push(effect);
    }
    return endMoved(actor, reached);
  }
  const walked = walkedSince.get(data?.movementId);
  walkedSince.delete(data?.movementId);
  if ( !walked ) return [];
  const willing = data.movementKind === "voluntary";
  for ( const [key, total] of walkedDuring ) if ( total.during === data.movementId ) walkedDuring.delete(key);
  return endMoved(actor, moving.filter(effect => walked.has(effect.id) && !statusEndingsPending.has(`${actor.uuid}.${effect.id}`)
    && effectEndings(effect).some(ending => (ending.when === "moves") && !(ending.feet > 0) && (willing || !ending.willing))));
}

/** Ends `effects` of `actor` its movement ends, each once: the next step must not delete one again. */
async function endMoved(actor, effects) {
  if ( !effects.length ) return [];
  for ( const effect of effects ) walkedDuring.delete(`${actor.uuid}.${effect.id}`);
  return endOnce(actor, effects.map(effect => ({effect, when: "moves"})));
}

/**
 * Effects that end once their creature's own move ends in a place (`{when: "place", where}`), on the active GM: `where` is
 * judged on what its Token stands in (sunlightContext, environmentContext): sunlight, Bright Light, out of water.
 * shortcut: only its creature's move is judged, not a light carried up to it or lit around it; upgrade with a light watcher.
 */
export async function endEffectsByPlace(event, {game=globalThis.game}={}) {
  if ( ![AUTOMATION_EVENT_TYPES.MOVEMENT_COMPLETED, AUTOMATION_EVENT_TYPES.MOVEMENT_INTERRUPTED].includes(event?.type)
    || (game?.users?.activeGM?.id !== game?.user?.id) ) return [];
  const ref = parseEntityRef(event.data?.tokenRef);
  const token = ref.ok ? game.scenes?.get?.(String(ref.scope))?.tokens?.get?.(String(ref.id)) : null;
  const watching = collectionContents(token?.actor?.effects).filter(effect => endsOn(effect, "place") && !statusEndingsPending.has(`${token.actor.uuid}.${effect.id}`));
  if ( !watching.length ) return [];
  const place = {...sunlightContext(token), ...environmentContext(token)};
  const ending = watching.filter(effect => effectEndings(effect).some(({when, where}) => (when === "place") && evaluatePredicate(where, place).ok));
  if ( !ending.length ) return [];
  // Another ending of the same move (`sourceFar`) must not end it a second time.
  return endOnce(token.actor, ending.map(effect => ({effect, when: "place"})));
}

/**
 * World time moved on by `dt` seconds into another hour: every creature with a rule or Action that reads the time of day
 * (`timeOfDay`) is prepared again on this client, its Tokens' vision and light with it, and its open sheets drawn. Nothing
 * is written. Returns those creatures.
 */
export function refreshTimeOfDay({dt=0, game=globalThis.game}={}) {
  const {calendar, components, worldTime} = game?.time ?? {};
  if ( calendar?.timeToComponents && (Math.abs(dt) < 3600)
    && (calendar.timeToComponents(worldTime - dt).hour === components?.hour) ) return [];
  const reads = document => JSON.stringify([document?.system?.ruleElements, document?.system?.definition]).includes('"timeOfDay"');
  // One V14 has not built yet (`isLazyDelta`) is prepared with this hour once something asks for it.
  const scenes = collectionContents(game.scenes).map(scene => ({tokens: collectionContents(scene.tokens).filter(token => !token.isLazyDelta)}));
  const reading = worldCreatures({actors: game.actors, scenes}).filter(actor => collectionContents(actor.items)
    .some(item => reads(item) || collectionContents(item.effects).some(reads)) || collectionContents(actor.effects).some(reads)
    // Those of the place it stands in too.
    || (actor.placeOwners?.() ?? []).some(system => reads({system})));
  // Its summons read its `SummonRules`, so they are prepared after it.
  const [prepared, summoners] = [new Set(reading), new Set(reading.map(actor => actor.uuid))];
  if ( summoners.size ) for ( const scene of scenes ) for ( const token of scene.tokens ) {
    if ( !token.actor || !summoners.has(summonerFromToken(token)?.uuid) ) continue;
    prepared.delete(token.actor);
    prepared.add(token.actor);
  }
  return prepareAgain([...prepared], game);
}

/**
 * A creature gained, changed or lost an effect or Item (`document`): the creatures it summoned are prepared again on this
 * client when it gives them `SummonRules`, which may ask about it (a summon's Speed while its summoner has a condition).
 * Returns those summons.
 * shortcut: a change of its own data (a level) waits for the summon's next preparation; hook updateActor when that shows.
 */
export function refreshSummonsOf(document, {game=globalThis.game}={}) {
  const summoner = (document?.parent?.documentName === "Item") ? document.parent.parent : document?.parent;
  if ( !summoner?.uuid ) return [];
  const gives = owner => (owner?.system?.ruleElements ?? []).some(rule => rule?.type === "SummonRules");
  if ( ![document, ...collectionContents(summoner.effects)].some(gives) && !collectionContents(summoner.items)
    .some(item => gives(item) || collectionContents(item.effects).some(gives)) ) return [];
  const summons = collectionContents(game?.scenes).flatMap(scene => collectionContents(scene.tokens))
    .filter(token => summonerFromToken(token)?.uuid === summoner.uuid).map(token => token.actor).filter(Boolean);
  return prepareAgain([...new Set(summons)], game);
}

/**
 * Of `actors`, those now under other rules of a place, a fight or an aura than they were prepared with (Actor#placeChanged) are
 * prepared again on this client: one came into a ruled Region or left it, or the GM changed its rules. Nothing is written.
 */
export function refreshPlaceRules(actors, {game=globalThis.game}={}) {
  const changed = [...new Set(actors)].filter(actor => actor?.placeChanged?.());
  return changed.length ? prepareAgain(changed, game) : [];
}

/** Runs refreshPlaceRules when a Token, a Region, a Scene's flags or a fight may have changed whose rules hold for whom. */
function followPlaceRules(game) {
  // One V14 has not built yet (`isLazyDelta`) is prepared where it stands once something asks for it.
  const creaturesOf = tokens => collectionContents(tokens).filter(token => !token.isLazyDelta).map(token => token.actor);
  const follow = (hooks, actorsOf) => {
    for ( const hook of hooks ) globalThis.Hooks?.on?.(hook, (...args) => refreshPlaceRules(actorsOf(...args), {game}));
  };
  // Near an aura whose rules stand on those in it (standingAuraOwners), another creature's move or change is theirs too.
  // shortcut: an aura whose `eligible` asks for light or terrain waits for the next move; hook their changes if one shows it.
  const besideAuras = (scenes, own) => [...own, ...[...new Set(scenes)].flatMap(scene => {
    const creatures = creaturesOf(scene?.tokens).filter(Boolean);
    return creatures.some(actor => actor.hasStandingAura?.()) ? creatures : [];
  })];
  const scenesOf = actor => (actor ? tokensOf(actor, game).map(token => token.parent) : []);
  follow(["updateToken"], token => besideAuras([token.parent], creaturesOf([token])));
  // A Token more or less, another Scene activated, or a fight begun, joined or left tells which Scene a creature with Tokens
  // on several is on (isWhereItIs), so those beside it on each are looked at. An unlinked one's creature goes with its Token.
  follow(["createToken"], token => besideAuras([token.parent, ...(token.actorLink ? scenesOf(token.actor) : [])], creaturesOf([token])));
  follow(["deleteToken"], token => besideAuras([token.parent, ...(token.actorLink ? scenesOf(token.actor) : [])], token.actorLink ? creaturesOf([token]) : []));
  follow(["createActiveEffect", "updateActiveEffect", "deleteActiveEffect", "createItem", "updateItem", "deleteItem", "updateActor"], document => {
    let actor = document;
    while ( actor && (actor.documentName !== "Actor") ) actor = actor.parent;
    return besideAuras(scenesOf(actor), []);
  });
  // Its Tokens' creatures are built as a Scene is drawn.
  follow(["canvasReady"], canvas => besideAuras([canvas?.scene], []));
  // Lasting areas come and move all the time: only a Region with rules, or whose flags changed, is looked at.
  follow(["createRegion", "updateRegion", "deleteRegion"], (region, changed) => ((carriesRules(region) || changed?.flags?.wildpath)
    ? creaturesOf(region.parent?.tokens) : []));
  follow(["updateScene", "deleteScene"], (scene, changed) => besideAuras((changed?.active === undefined) ? [] : collectionContents(game.scenes), creaturesOf(scene.tokens)));
  const fighting = (combat, around) => {
    const actors = collectionContents(combat.combatants).map(combatant => combatant.actor);
    return besideAuras(around ? actors.flatMap(scenesOf) : [], actors);
  };
  follow(["createCombat", "updateCombat"], (combat, changed) => fighting(combat, changed?.round !== undefined));
  follow(["deleteCombat"], combat => fighting(combat, true));
  follow(["createCombatant", "deleteCombatant"], combatant => besideAuras(scenesOf(combatant.actor), [combatant.actor]));
  // The world's Actors were prepared before its Scenes were there.
  refreshPlaceRules([...collectionContents(game.actors), ...collectionContents(game.scenes).flatMap(scene => creaturesOf(scene.tokens))], {game});
}

/** Prepares `changed` again on this client, their sheets and their Tokens' vision and light with them; nothing is written. */
function prepareAgain(changed, game) {
  for ( const actor of changed ) {
    actor.reset?.();
    actor.render?.(false);
  }
  // Foundry tells a Token of its Actor's updates, not of a preparation alone (GrantSense and GrantLight: documents/token.mjs).
  const uuids = new Set(changed.map(actor => actor.uuid));
  for ( const scene of game.scenes ?? [] ) for ( const token of scene.tokens ?? [] ) {
    // One not built yet (`isLazyDelta`) is none of those prepared.
    if ( !token.isLazyDelta && uuids.has(token.actor?.uuid) ) token._onRelatedUpdate?.();
  }
  return changed;
}

/** Where each Token's last finished move left it (`actualDestination.anchor`), as its event told (endEffectsBeyondGiver). */
const lastLandings = new WeakMap();

/** Whether `token` has left where its last finished move ended: another move is under way, whose own end is still to come. */
function movingOn(token) {
  const landing = lastLandings.get(token);
  if ( !landing ) return false;
  const {x, y, elevation} = token._source ?? token;
  const anchor = createFoundryV14TacticalGridAdapter({scene: token.parent}).tokenToFootprint(token, {position: {x, y, elevation}}).footprint?.anchor;
  return Boolean(anchor) && Object.keys(anchor).some(axis => anchor[axis] !== landing[axis]);
}

/**
 * Effects that end once their creature and the creature that gave them are more than `feet` apart (`{when: "sourceFar",
 * feet}`), on the active GM as a move ends (`movement.completed`, `movement.interrupted`): the mover's own, and those it
 * gave the others on its Scene. Measured between the nearest of their Tokens there, so one with no Token there is not judged.
 * `settled`: what to wait for first, the carries queued (each brings a dragged creature along) and the teleport under way,
 * which sets its companions down one after the other. A Token already moving on is judged as that move ends (movingOn).
 */
export async function endEffectsBeyondGiver(event, {game=globalThis.game, settled=null}={}) {
  if ( ![AUTOMATION_EVENT_TYPES.MOVEMENT_COMPLETED, AUTOMATION_EVENT_TYPES.MOVEMENT_INTERRUPTED].includes(event?.type)
    || (game?.users?.activeGM?.id !== game?.user?.id) ) return [];
  const ref = parseEntityRef(event.data?.tokenRef);
  const sceneTokens = () => (ref.ok ? collectionContents(game.scenes?.get?.(String(ref.scope))?.tokens) : []);
  const landed = sceneTokens().find(token => token.id === String(ref.id));
  if ( landed && event.data.actualDestination?.anchor ) lastLandings.set(landed, event.data.actualDestination.anchor);
  // A teleport that failed has told of it itself; where everyone stands now is what counts.
  await Promise.resolve(settled?.()).catch(() => null);
  const tokens = sceneTokens();
  const mover = tokens.find(token => token.id === String(ref.id))?.actor?.uuid;
  if ( !mover ) return [];
  const of = uuid => tokens.filter(token => token.actor?.uuid === uuid);
  const ended = [];
  for ( const holder of new Map(tokens.filter(token => token.actor).map(token => [token.actor.uuid, token.actor])).values() ) {
    const far = collectionContents(holder.effects).filter(effect => {
      const feet = Math.min(...effectEndings(effect).filter(ending => ending.when === "sourceFar").map(ending => Number(ending.feet)));
      if ( !Number.isFinite(feet) || statusEndingsPending.has(`${holder.uuid}.${effect.id}`) ) return false;
      const giver = effectGiverActor(effect, globalThis.fromUuidSync, game)?.uuid;
      if ( !giver || (giver === holder.uuid) || ![giver, holder.uuid].includes(mover) ) return false;
      if ( [...of(holder.uuid), ...of(giver)].some(movingOn) ) return false;
      const apart = of(holder.uuid).flatMap(token => of(giver).map(other => tokenDistance(token, other, {committed: true})))
        .filter(distance => distance !== null);
      return (apart.length > 0) && (Math.min(...apart) > feet);
    });
    if ( !far.length ) continue;
    ended.push(...await endOnce(holder, far.map(effect => ({effect, when: "sourceFar"}))));
  }
  return ended;
}

/**
 * 2024 Mirror Image: each hit that landed on a duplicate (`decoy`) destroys one. The effect whose reaction rolled for it
 * (its Trigger's `rider.missChance`) loses a level, and ends with its last. Returns what changed, by effect id.
 */
export async function spendDecoys({state}={}, {fromUuid=globalThis.fromUuid}={}) {
  const decoys = (state?.results?.attackResolution?.results ?? []).filter(result => result?.decoy && result.target?.tokenId);
  if ( !decoys.length ) return {};
  const scene = (await fromUuid?.(String(state?.source?.tokenRef ?? "")))?.parent ?? null;
  // Only the effect whose reaction made this decoy (`decoyFrom`): a duplicate isn't lost to Illusory Self's certain miss.
  const decoying = (effect, from) => (effect.system?.ruleElements ?? []).some(rule => (rule?.type === "Trigger")
    && rule.data?.action?.rider?.missChance && (!from || (rule.data.action.id === from)));
  const changed = {};
  for ( const result of decoys ) {
    const effect = [...(scene?.tokens?.get?.(result.target.tokenId)?.actor?.effects ?? [])]
      .find(entry => !entry.disabled && decoying(entry, result.decoyFrom));
    if ( !effect ) continue;
    const level = Number(effect.system?.level) || 1;
    if ( level <= 1 ) await effect.delete();
    else await effect.update({"system.level": level - 1});
    changed[effect.id] = level - 1;
  }
  return changed;
}

/** The effects on `holder` that `ends` picks and `giver` gave; whose they are is asked only of a creature with one. */
function marksFrom(holder, giver, game, ends) {
  return collectionContents(holder.effects).some(ends) ? effectsFrom(holder, giver, game).filter(ends) : [];
}

/**
 * The marks its attacker gave (`attacked`, the creatures it attacked): `sourceAttacksOther` ends one whose creature is not
 * the only one attacked, on any creature; for `sourceTurnWithoutAttack`, the creatures attacked this combat turn are kept
 * on the attacker (`flags.wildpath.attackedTurn`, `{turn, actors}`) until its turn ends (endEffectsAtTurnEnd), marked or
 * not, as a mark may be given after the attack. One this attack has just given stays.
 */
async function markAttacks(attacker, attacked, {ends, appliedNow, game}) {
  if ( !game || !attacker?.uuid || !attacked.length ) return [];
  const ended = [];
  for ( const holder of new Set([...attacked, ...creaturesWithEffects(game)]) ) {
    if ( attacked.every(({uuid}) => uuid === holder.uuid) ) continue;
    const marks = marksFrom(holder, attacker, game, effect => ends(effect, "sourceAttacksOther", appliedNow(effect)));
    if ( marks.length ) ended.push(...await endEffects(holder, marks.map(effect => ({effect, when: "sourceAttacksOther"}))));
  }
  const turn = combatTurnKey(attacker, game);
  const now = attacked.map(({uuid}) => uuid);
  const record = attacker.flags?.wildpath?.attackedTurn;
  const earlier = (record?.turn === turn) ? normalizeArray(record.actors) : [];
  if ( turn && now.some(uuid => !earlier.includes(uuid)) ) {
    await attacker.setFlag?.("wildpath", "attackedTurn", {turn, actors: [...new Set([...earlier, ...now])]});
  }
  return ended;
}

/**
 * As a combatant's turn ends, on the GM who runs it: the marks it gave whose creature it did not attack this turn
 * (`sourceTurnWithoutAttack`), and the effects on it whose giver stands more than `feet` away (`turnEndFar`), measured as
 * endEffectsBeyondGiver does: a giver with no Token on its Scene is not judged; and those whose giver is out of its line of
 * sight (`turnEndOutOfSight`, effectSourceOutOfSight).
 */
export async function endEffectsAtTurnEnd({combatant, context}, {game=globalThis.game}={}) {
  const {actor, combat} = combatant ?? {};
  if ( !actor?.uuid ) return [];
  // The combat has already passed on, so the turn is the one that ended.
  const record = actor.flags?.wildpath?.attackedTurn;
  const attacked = (record?.turn === `${combat?.id}:${context?.round}:${combatant.id ?? context?.turn ?? 0}`) ? normalizeArray(record.actors) : [];
  const ended = [];
  for ( const holder of new Set([actor, ...creaturesWithEffects(game)]) ) {
    if ( attacked.includes(holder.uuid) ) continue;
    const marks = marksFrom(holder, actor, game, effect => endsOn(effect, "sourceTurnWithoutAttack"));
    if ( marks.length ) ended.push(...await endEffects(holder, marks.map(effect => ({effect, when: "sourceTurnWithoutAttack"}))));
  }
  const token = combatant.token ?? null;
  const far = collectionContents(actor.effects).filter(effect => {
    const feet = Math.min(...effectEndings(effect).filter(ending => ending.when === "turnEndFar").map(ending => Number(ending.feet)));
    const giver = Number.isFinite(feet) ? effectGiverActor(effect, globalThis.fromUuidSync, game)?.uuid : null;
    const apart = giver ? collectionContents(token?.parent?.tokens).filter(other => other.actor?.uuid === giver)
      .map(other => tokenDistance(token, other, {committed: true})).filter(distance => distance !== null) : [];
    return (apart.length > 0) && (Math.min(...apart) > feet);
  });
  if ( far.length ) ended.push(...await endOnce(actor, far.map(effect => ({effect, when: "turnEndFar"}))));
  const unseen = collectionContents(actor.effects).filter(effect => !far.includes(effect) && endsOn(effect, "turnEndOutOfSight")
    && effectSourceOutOfSight(token, effect));
  if ( unseen.length ) ended.push(...await endOnce(actor, unseen.map(effect => ({effect, when: "turnEndOutOfSight"}))));
  return ended;
}

export async function endEffectsWhenAttacked({state, options}, {fromUuid, game=globalThis.game}) {
  const attacked = new Map();
  for ( const result of state?.results?.attackResolution?.results ?? [] ) {
    const tokenId = result?.target?.tokenId;
    if ( (result?.ok !== false) && tokenId ) attacked.set(tokenId, attacked.get(tokenId) || (result.hit === true));
  }
  const nobody = attackedNobody(state);
  if ( !attacked.size && !nobody ) return [];
  const sourceToken = await fromUuid(String(state?.source?.tokenRef ?? ""));
  const scene = sourceToken?.parent ?? null;
  // Without a map it has no Token.
  const attacker = sourceToken?.actor ?? (nobody ? options?.actor : null) ?? null;
  const definition = state?.actionDefinition ?? {};
  const applied = new Set((definition.effects ?? []).filter(effect => effect?.type === "effect").map(effect => customEffectId(definition.id, effect)));
  // What the attacker, by this attack or a reaction within it (Stunning Strike's success, Studied Attacks), just put on a
  // creature is not spent by it. The creature's own answer to it (Parry, Uncanny Dodge) is.
  const appliedNow = effect => (effect.flags?.wildpath?.conditionEffect?.metadata?.resolutionIds ?? []).includes(state.id);
  const {tags} = actionCompletedEvent({state});
  // An attacked creature is told its own hits alone (`hit`, `critical`), as reportReached tells it.
  const {attackResolution} = state?.results ?? {};
  const tagsAt = id => actionCompletedEvent({state: {...state, results: {...state.results, attackResolution: {...attackResolution,
    hits: normalizeArray(attackResolution.hits).filter(entry => entry?.target?.tokenId === id)}}}}).tags;
  const ends = (effect, when, spared=false, told=tags) => !spared && endsOn(effect, when, told);
  const ended = [];
  // Each effect with the ending that ends it (`{effect, when}`), or none.
  const end = async (actor, ending) => ended.push(...await endEffects(actor, [...actor.effects]
    .map(effect => ({effect, when: ending(effect)})).filter(entry => entry.when)));
  for ( const [tokenId, hit] of attacked ) {
    const actor = scene?.tokens?.get(tokenId)?.actor;
    if ( !actor ) continue;
    const fromAttacker = new Set(attacker ? effectsFrom(actor, attacker).map(effect => effect.id) : []);
    const told = tagsAt(tokenId);
    const attackedEnds = (effect, when) => ends(effect, when, appliedNow(effect) && fromAttacker.has(effect.id), told);
    const fits = {attacked: () => true, attackedBySource: effect => fromAttacker.has(effect.id),
      attackedByOther: effect => !fromAttacker.has(effect.id),
      // Help's: only its helper's ally's attack uses it up.
      attackedByAllyOfSource: effect => alliedTokens(sourceToken, effectGiver(effect, actor, scene))};
    await end(actor, effect => (hit && [...(effect.statuses ?? [])].some(status => applied.has(status))) ? null
      : Object.keys(fits).find(when => attackedEnds(effect, when) && fits[when](effect)) ?? null);
  }
  // ... and its `hits` ones once it hit (an injury poison's coat, delivered).
  const hitAny = [...attacked.values()].some(Boolean);
  const own = (effect, when) => ends(effect, when, appliedNow(effect));
  if ( attacker ) await end(attacker, effect => (own(effect, "attacks") ? "attacks" : null) ?? ((hitAny && own(effect, "hits")) ? "hits" : null));
  ended.push(...await markAttacks(attacker, [...attacked.keys()].map(id => scene?.tokens?.get(id)?.actor).filter(Boolean), {ends, appliedNow, game}));
  return ended;
}

/**
 * Where an Action that moves its creature's lasting area (`moveArea`, Moonbeam's Magic action) takes it: the area that
 * creature left with the Action `of`, laid out at the clicked point with its own shape and size, no farther than
 * `distance` feet from where it is (anywhere its shape may start, without one: Gust of Wind's Line from its caster), as hollow or thick as it was made (its `width`). `{ok, move: {sceneId, regionId, fields}}`,
 * a list of them with `each`.
 */
function foundryAreaMove({definition, actor, intent, sourceToken}) {
  const scene = sourceToken?.parent ?? null;
  const own = scene ? areasLeftBy(scene, {of: definition.moveArea.of, actorRef: actor.uuid}) : [];
  const none = {ok: false, key: "WILDPATH.REFUSAL.NoArea", reason: "There is no area of yours to move."};
  // `detach`: left where it is, so nothing is placed.
  if ( definition.moveArea.detach ) {
    const around = own.find(({flag}) => flag.attached);
    return around ? {ok: true, move: {sceneId: scene.id, regionId: around.region.id, fields: [], detach: definition.moveArea.detach}} : none;
  }
  if ( !definition.moveArea.each ) return own[0] ? areaMoveTo({definition, found: own[0], points: intent.area?.points ?? [], sourceToken}) : none;
  // `each`: every one it left, in turn (a Ring of Shooting Stars' spheres), each named by its Region and placed by its own
  // clicks (`intent.area.moves`); one not sent stays where it is.
  const sent = normalizeArray(intent.area?.moves);
  const ids = sent.map(entry => String(entry?.regionId ?? ""));
  if ( !sent.length || (new Set(ids).size !== ids.length) ) return none;
  const moves = [];
  for ( const [index, entry] of sent.entries() ) {
    const found = own.find(({region}) => region.id === ids[index]);
    const moved = found ? areaMoveTo({definition, found, points: entry?.points ?? [], sourceToken}) : none;
    if ( !moved.ok ) return moved;
    moves.push(moved.move);
  }
  return {ok: true, move: moves};
}

/** One lasting area moved to its clicked place (foundryAreaMove), or why not. */
function areaMoveTo({definition, found, points, sourceToken}) {
  const scene = sourceToken.parent;
  if ( found.flag.attached ) return {ok: false, key: "WILDPATH.REFUSAL.AreaAttached", reason: "That area moves with its creature."};
  // Its walls, and the creatures it pushed out, stay true to where it was made.
  if ( found.flag.persistence?.blocks ) return {ok: false, key: "WILDPATH.REFUSAL.AreaFixed", reason: "That area can't be moved."};
  const placed = foundryAreaFootprint({definition: {area: areaOfFlag(found.flag), targeting: {type: "area"}}, sourceToken, points});
  if ( !placed.ok ) return {ok: false, reason: placed.reason};
  const from = areaFieldsCenter(found.flag.fields, scene);
  const to = areaFieldsCenter(placed.footprint.fields, scene);
  const feet = (from && to) ? scene.grid?.measurePath?.([from, to])?.distance ?? null : null;
  if ( (feet === null) || (feet > Number(definition.moveArea.distance ?? Infinity)) ) {
    return {ok: false, key: "WILDPATH.REFUSAL.AreaTooFar", data: {distance: definition.moveArea.distance},
      reason: `The area moves at most ${definition.moveArea.distance} feet.`};
  }
  return {ok: true, move: {sceneId: scene.id, regionId: found.region.id, fields: placed.footprint.fields,
    ...(placed.footprint.direction ? {direction: placed.footprint.direction} : {})}};
}

/**
 * An area Action's targets are every creature its covered fields touch, recomputed here from the placement
 * clicks (`intent.area.points`) and the caster's own Token (`measured`: as it stands where the Action is used from, seen
 * from `viewer`); the client's targets are not consulted.
 * Returns `{ok: true}` without `targetRefs` for an Action that does not target an area.
 */
function foundryActionArea({action, actor, intent, sourceToken, measured=sourceToken, viewer=measured}) {
  const result = actionDefinitionFromAction(action, {actorSystem: actor?.system ?? null});
  const own = result.ok ? result.definition : null;
  if ( own?.targeting?.type !== "area" ) return {ok: true};
  if ( !sourceToken?.parent ) return {ok: false, reason: "An area Action needs its caster's Token on a Scene."};
  // Its size as chosen (Confusion's radius grows with the slot), as its caster placed it.
  const chosen = intent.configuration?.choices ? resolveActionConfiguration({definition: own, actorSystem: foundryActorSystemSnapshot(actor),
    choices: intent.configuration.choices}) : null;
  const definition = chosen?.ok ? (chosen.configuration?.effectiveDefinition ?? own) : own;
  // A use placing several areas (`count`: Meteor Swarm's spheres, a Ring of Shooting Stars') sends each other one's
  // clicks (`intent.area.more`), as many as it places, each placed as the first.
  const others = normalizeArray(intent.area?.more);
  if ( others.length !== (areaPlacementCount(definition) - 1) ) {
    return {ok: false, reason: `This Action places ${areaPlacementCount(definition)} areas; ${others.length + 1} were placed.`};
  }
  const placements = [{points: intent.area?.points ?? [], placed: foundryAreaFootprint({definition, sourceToken: measured, points: intent.area?.points ?? []})},
    ...others.map(points => ({points: normalizeArray(points), placed: foundryAreaFootprint({definition, sourceToken: measured, points: normalizeArray(points)})}))];
  const unplaced = placements.find(entry => !entry.placed.ok);
  if ( unplaced ) return unplaced.placed;
  const [{placed}] = placements;
  // A creature behind Total Cover from its point of origin is not in it, nor one on another plane (the Ethereal), nor
  // one its `targeting.eligible` leaves out (the Vrock's screech: one that can't hear it, a demon). In several, once.
  const seen = new Set();
  // Each of several keeps the placement it is in (`areaPoints`), whose origin its cover is then judged from.
  const targetRefs = placements.flatMap(({points, placed: {footprint}}) => foundryAreaTargetTokens({sourceToken: measured, footprint, definition})
    .filter(token => actionCover({definition, sourceToken: measured, targetToken: token, points}) !== "total").map(token => ({token, points})))
    .filter(({token}) => !seen.has(token.id) && seen.add(token.id))
    .filter(({token}) => (token.id === sourceToken.id) || (planeOf(token.actor) === planeOf(sourceToken.actor)))
    .filter(({token}) => !ineligible(definition, token, viewer))
    .map(({token, points}) => ({actorRef: token.actor?.uuid ?? null, tokenId: token.id, sceneId: token.parent?.id ?? null,
      ...(placements.length > 1 ? {areaPoints: points} : {})}))
    .filter(ref => ref.actorRef);
  // A lasting area becomes a Region once the Action completes (see createFoundryPersistentAreas), each of several its own.
  const persistentArea = definition.area?.persistence ? {footprint: clonePlainData(placed.footprint, "area.footprint"),
    ...(placements.length > 1 ? {more: placements.slice(1).map(entry => clonePlainData(entry.placed.footprint, "area.footprint"))} : {}),
    definition: clonePlainData(definition, "area.definition"), sourceTokenId: sourceToken.id, sceneId: sourceToken.parent.id,
    ...((measured !== sourceToken) ? {originTokenId: measured.id} : {})} : null;
  return {ok: true, footprint: placed.footprint, level: measured.level ?? null, footprints: placements.map(({placed: {footprint}}) =>
    clonePlainData({...footprint, heights: foundryAreaHeights({sourceToken: measured, footprint, definition})}, "area.footprint")),
    targetRefs, persistentArea};
}

/**
 * The offers on a creature's Concentration save, as on any save it makes (its Heroic Inspiration, its effects' added dice,
 * its own and its allies' test offers), each paying creature registered (`register`) so its payment is committed on it. A
 * test offer's predicate sees `save.ability` "fortitude" and `save.concentration: true` (Mind Sharpener: only a
 * Concentration save), and no Action's tags. shortcut: Portent and roll-mode offers (Restore Balance) are not asked on it;
 * upgrade when the concentration stage takes them as the save stage does. Null without any.
 */
export function concentrationOffer(saver, saverToken, game, {payers=() => [], register=() => {}, spentTags=[]}={}) {
  let system;
  try { system = foundryActorSystemSnapshot(saver); } catch { return null; }
  const base = saveContext(null, "fortitude", saverToken, {saver, game}).context;
  const context = {...base, save: {...base.save, concentration: true}};
  const target = {id: saver.id ?? null, actorId: saver.id ?? null, actorRef: saver.uuid ?? null, uuid: saver.uuid ?? null,
    tokenId: saverToken?.id ?? null};
  const offer = saveOffers(saver, system, saverToken, game, {payers, target, context, register, spentTags});
  // Its own options are paid by it, which a creature another's reaction moved the damage to may not be a target for.
  if ( offer ) register(saver);
  return offer ?? null;
}

/**
 * The offers on a creature's save, one chain for an Action's save targets and a Concentration save alike: its Heroic
 * Inspiration, its effects' added dice, its own test offers, then its allies'. Each sees the save's `context`. With `test`
 * "check", those on the check it answers a contest with.
 */
function saveOffers(saver, system, saverToken, game, {payers, target, context, definition={}, register, spentTags=[], test="save"}) {
  const chooser = ROLL_AUTHORITY.TARGET_CONTROLLER;
  // `spentTags`: the Action's chosen tags, so a held die its caster added to the spell is not offered again on its own save.
  const own = withTestOffers(withAddedDice(inspirationOffer(saver, system, game, {chooser, payers}), saver, game,
    {chooser, target, test, context, tags: spentTags}), saver, system, game, test, {chooser, tags: [...(definition.tags ?? []), ...damageTags(definition)], context, register});
  return withAllyTestOffers(own, saverToken, definition, game, test, {chooser, register, context});
}

/**
 * Adds the offers on one saver's save to `save`, an Action's or a reaction's save input, under its Token `key`: what may
 * change its result (saveOffers), a Diviner's foretelling die in place of its d20 (Portent), and a creature that sees it
 * changing its mode before the d20 (Restore Balance). Each paying creature is registered.
 */
function addSaveOffers(save, key, {saver, system, token, target, context, definition, spentTags=[], payers, register, game}) {
  const test = definition.save?.check ? "check" : "save";
  const offers = {
    inspirationByTarget: saveOffers(saver, system, token, game, {payers, target, context, definition, spentTags, register, test}),
    portentByTarget: portentOffer(token, game, {register}),
    rollModeOfferByTarget: withRollModeOffers(token, game, test, {chooser: ROLL_AUTHORITY.TARGET_CONTROLLER, register, context})
  };
  for ( const [name, offer] of Object.entries(offers) ) if ( offer ) (save[name] ??= {})[key] = offer;
}

/**
 * What the acting creature's own d20 is rolled with, a declared Action's and a reaction's alike: `{attack}`, the offers that
 * may change its attack roll, and `{check}`, its check (`check`, as configured) with its numbers, its offers, a DC read from
 * its target and its contest's other side (`contestant`). The offers are its Heroic Inspiration (the GM's pick of a player's
 * for a monster), its effects' added dice, its own test offers and its allies' (`inspiration`), a Diviner's foretelling die
 * (`portent`), and a change of its mode before the d20 (`rollModeOffer`: Restore Balance, or Lucky on an attack's target).
 * Its controller decides, an ally for its own; each payer is registered (`register`) so its payment is committed on it.
 * `context` is what the attack's rules see; a test offer's predicate reads it with the Action's tags, the Item it came from
 * (`identifier`: Homing Strikes, only a Psychic Blade's miss) and its check (checkContext). `situations`: as actionCheckInput's.
 */
export function ownRollInput({definition, check: ownCheck=definition?.check ?? null, actor, actorSystem, item=null, sourceToken=null, targets=[],
  contestant=null, context={}, turns=[], spentTags=[], situations=null, payers, register, game}) {
  const test = definition?.check ? "check" : definition?.attack ? "attack" : null;
  if ( !test ) return {};
  const chooser = ROLL_AUTHORITY.SOURCE_CONTROLLER;
  const tags = definition.tags ?? [];
  // shortcut: an offer measured to the attack's target (`rangeTo`) needs a single target; upgrade per target when one
  // d20 against several targets needs it.
  const onlyTarget = (targets.length === 1) ? targets[0].token : null;
  const base = withAddedDice(inspirationOffer(actor, actorSystem, game, {chooser, payers}), actor, game, {chooser, test, context, tags: spentTags,
    target: {id: actor.id, actorId: actor.id, actorRef: actor.uuid, uuid: actor.uuid, tokenId: sourceToken?.id ?? null}});
  const testContext = {...context, tags: definition.attack ? attackTags(actor, definition, {item, ability: attackAbility(actor, definition.attack, {tags})}).tags : tags,
    identifier: item?.flags?.wildpath?.source?.identifier ?? null, ...(ownCheck ? {check: checkContext(actor, ownCheck)} : {})};
  const inspirationFor = seen => {
    const own = withTestOffers(base, actor, actorSystem, game, test, {chooser, tags, context: seen, register});
    const inspiration = withAllyTestOffers(own, sourceToken, definition, game, test, {chooser, register, context: seen, turns, targetToken: onlyTarget});
    if ( inspiration ) register(actor);
    return inspiration ? {inspiration} : {};
  };
  const portent = portentOffer(sourceToken, game, {register});
  const offers = kind => {
    const rollModeOffer = withRollModeOffers(sourceToken, game, kind, {chooser, turns, register, targetToken: (kind === "attack") ? onlyTarget : null,
      context: testContext});
    return {...(portent ? {portent} : {}), ...(rollModeOffer ? {rollModeOffer} : {})};
  };
  const inspiration = inspirationFor(testContext);
  const attack = definition.attack ? {...inspiration, ...offers("attack")} : null;
  if ( !definition.check ) return {attack};
  const numbers = picked => actionCheckInput(actor, picked, sourceToken, situations, tags);
  // The number of its one target the check must meet (`dc.against`, an expression about its `target`).
  const dc = targets[0] ? checkDCOf(ownCheck.dc, {actor, actorSystem, target: targets[0].actor, token: targets[0].token, tags}) : null;
  return {attack, check: {...(((ownCheck.skills?.length > 1) || !(ownCheck.ability || ownCheck.skill)) ? skillChecks(ownCheck.skills, skill => {
    const picked = {...ownCheck, ...checkPick(skill)};
    return {...numbers(picked), ...inspirationFor({...testContext, check: checkContext(actor, picked)})};
  }) : {...numbers(ownCheck), ...inspiration}), ...offers("check"), ...((dc != null) ? {dc: {value: dc}} : {}),
  ...(contestant ? {opponent: contestOpponentInput({contest: ownCheck.contest, ...contestant, name: publicName(contestant.token).name, game, payers,
    register, situations})} : {})}};
}

/** A check its roller makes with one of several skills, abilities or a d20 alone (checkPick): what each gives (`numbersOf`) with its label, the largest bonus preselected. */
function skillChecks(skills, numbersOf) {
  const bySkill = Object.fromEntries(skills.map(skill => {
    const numbers = numbersOf(skill);
    const {pick=null, ...rolled} = checkPick(skill);
    const name = globalThis.game?.i18n?.localize?.((pick === PLAIN_D20) ? "WILDPATH.CONTEST.Plain" : (WILDPATH.SKILLS[skill] ?? WILDPATH.ABILITIES[skill])?.label) ?? skill;
    return [skill, {...numbers, ...(pick ? {...rolled, pick} : {}), label: `${name} (${signed(numbers.modifier ?? 0)})`}];
  }));
  const worth = skill => ((bySkill[skill].outcome === "automatic-failure") ? -Infinity : (bySkill[skill].modifier ?? 0));
  // What every one of them is forced to (a grappler's only skill) settles it whichever is picked, unless a situation may change it.
  const [forced, ...others] = new Set(skills.map(skill => (bySkill[skill].situations ? null : bySkill[skill].outcome ?? null)));
  return {skills, bySkill, ...((forced && !others.length) ? {outcome: forced} : {}), skill: skills.reduce((best, skill) => ((worth(skill) > worth(best)) ? skill : best))};
}

/**
 * A check's DC worked out from its target, on the authority: its Armor Class (`against: "ac"`), a passive score
 * (`against: "passive.perception"`), or a ValueExpression about it (`{type: "related", creature: "target"}`). Null for any other DC.
 * shortcut: one roll has one DC, its first target's; upgrade when a check is judged against several targets.
 */
function checkDCOf(dc, {actor, actorSystem, target, token, tags}) {
  if ( dc?.against === "ac" ) return resolveActorDefense(target, "ac", {tags, context: {...sunlightContext(token), ...environmentContext(token)}})?.value ?? null;
  if ( dc?.against ) return passiveScore(target, dc.against.slice("passive.".length));
  const expression = dc?.valueExpression ?? dc?.expression;
  if ( !JSON.stringify(expression ?? null).includes('"related"') ) return null;
  const result = evaluateValueExpression(expression, {actor, actorSystem, related: {target}});
  return result.ok ? result.value : null;
}

/**
 * The other side of a contest (`check.contest`), its own check prepared as any creature's: `actor`'s numbers and offers for
 * each skill it may roll, answered by its own controller, else the GM. With `contest.incapacitatedFails` one that is
 * Incapacitated loses without a roll (2014 Grapple and Shove).
 */
function contestOpponentInput({contest, actor, token, name, game, payers, register, situations=null}) {
  const deciders = controllerAuthority(actor, game);
  const authority = deciders.userIds.length ? deciders : {kind: ROLL_AUTHORITY.GM};
  const roller = {id: actor.id ?? null, actorId: actor.id ?? null, actorRef: actor.uuid ?? null, uuid: actor.uuid ?? null,
    tokenId: token?.id ?? null, name: name ?? actor.name ?? null};
  // It pays for its own offers, though it need not be the Action's target (a grappler its captive escapes).
  register(actor);
  const system = foundryActorSystemSnapshot(actor);
  const portent = portentOffer(token, game, {register});
  // Asked before its skill is picked: a predicate sees the skill only when there is but one.
  const modeOffer = withRollModeOffers(token, game, "check", {chooser: authority.kind, register,
    context: {tags: [], check: checkContext(actor, {skill: (contest.skills.length === 1) ? contest.skills[0] : null})}});
  const lost = contest.incapacitatedFails && INCAPACITATING.some(status => actor.statuses?.has(status));
  return {roller, chooser: authority.kind, authority, labelKey: "WILDPATH.CHAT.Roll.Opposed",
    ...(portent ? {portent} : {}), ...(modeOffer ? {rollModeOffer: {...modeOffer, authority}} : {}),
    ...skillChecks(contest.skills, skill => {
      const offer = saveOffers(actor, system, token, game, {payers, target: roller, context: {check: checkContext(actor, checkPick(skill)), tags: []}, register, test: "check"});
      // The players' offer on a GM creature's roll stays the GM's to answer.
      return {...actionCheckInput(actor, checkPick(skill), token, situations), ...(offer ? {inspiration: offer.own ? {...offer, authority} : offer} : {})};
    }), ...(lost ? {outcome: "automatic-failure"} : {})};
}

/**
 * Concentration is derived, not stored: a creature concentrates while it sustains some effect (sustainsEffect, as
 * sustainedEffects reads it: `flags.wildpath.conditionEffect.concentration.sourceRef`, a `token:<id>` or uuid ref).
 * Scans the Scene's Token Actors and the world's Actors for those effects and returns, for the targeted creatures that
 * sustain any, the pipeline's `concentration` input plus the holders to commit on. `starting`, a
 * source the Action damages that starts a concentration with it, gets a state either way: its check keeps that one.
 * A reaction's child builds its own the same way (foundry-v14-reaction-services). `offers(actor, token)`, the runtime's
 * concentrationOffer, gives each checking creature's offers (`offersBySource`, by its source ref).
 * A creature that keeps several casts checks for each (`state.casts`, `{cast, name}`); `cast` and `ending` are those of the
 * Action `starting` one, which is checked beside the kept, not the ended.
 */
export function foundryConcentrationContext({targetEntries=[], game=globalThis.game, scene=null, sourceToken=null, starting=null,
  cast=null, ending=[], offers=null}={}) {
  const offersBySource = {};
  const holders = [...new Set([
    ...collectionContents(scene?.tokens).map(token => token?.actor).filter(Boolean),
    ...collectionContents(game?.actors)
  ])];
  const sourceRefOf = ({effect}) => effect.flags.wildpath.conditionEffect.concentration.sourceRef;
  const sustained = holders.flatMap(holder => collectionContents(holder.effects)
    .filter(effect => effect?.flags?.wildpath?.conditionEffect?.concentration?.sourceRef && !effect.disabled).map(effect => ({holder, effect})));
  if ( !sustained.length && !starting ) return null;

  const states = {};
  const dependents = [];
  const usedHolders = new Set();
  const planned = new Set();
  // The targets, then every other concentrating creature on the Scene: a reaction may move the damage to one (Cloud Rune,
  // Protective Bond), and it makes its check like a target. Only a creature that takes damage is checked.
  const targeted = new Set(targetEntries.map(entry => entry.actor));
  const others = collectionContents(scene?.tokens).filter(token => token?.actor && !targeted.has(token.actor)
    && (token.id !== sourceToken?.id)).map(token => ({actor: token.actor, hint: {tokenId: token.id, sceneId: scene.id}}));
  for ( const {actor, hint} of [...targetEntries, ...others] ) {
    const token = targetTokenFor(actor, hint, game);
    const refs = uniqueStrings([token?.id ? `token:${token.id}` : null, ...targetControllerKeys(actor, hint, game)]);
    const known = new Set([...refs, ...creatureRefs(actor, game)]);
    const begins = (actor === starting) ? cast : null;
    const own = sustained.filter(({holder, effect}) => sustainsEffect(actor, effect, holder, known, game) && !(begins && ending.includes(effect.uuid)));
    // As its effects store it, so the check's commit finds them by it; what another ref names ends once the Action completes.
    const stored = own.map(sourceRefOf);
    const sourceRef = refs.find(ref => stored.includes(ref)) ?? stored[0] ?? ((actor === starting) ? refs[0] : null);
    if ( !sourceRef ) continue;
    const kept = [...concentrationGroups(own), ...(begins ? [{cast: begins, entries: []}] : [])];
    // 2024 Relentless Hunter: damage can't break its concentration on what a rule names (`automatic-success` on
    // `concentration`, whose predicate sees the statuses of what it sustains: `concentration.sustains.hunters-mark`).
    const safe = entries => {
      const sustains = Object.fromEntries(entries.flatMap(({effect}) => [...(effect.statuses ?? [])]).map(id => [id, true]));
      return (actor.getRollOutcomes?.(["concentration"], {context: {concentration: {sustains}}}) ?? []).some(entry => entry.outcome === "automatic-success");
    };
    const checked = (kept.length > 1) ? kept.filter(({entries}) => !safe(entries)) : kept;
    if ( (kept.length > 1) ? !checked.length : safe(own) ) continue;
    // Its concentration save adds its Fortitude save bonus (ability modifier and Modifiers) and its Modifiers on
    // `concentration` (Bladesong), their dice rolled with the d20 (Bless, Synaptic Static's 1d4 off).
    // Its Advantage or Disadvantage on it too: on Fortitude saves, and on Concentration (War Caster, Eldritch Mind).
    const statistic = resolveActorSaveStatistic(actor, "fortitude", ["concentration"]);
    // Its d20's floor too (Starry Form's Dragon on `concentration`, Trance of Order on `save`).
    const modes = actor.getRollModes?.(["save", "save.fortitude", "concentration"]) ?? [];
    const state = {concentrating: true, actorId: actor.id ?? null, actorRef: actor.uuid ?? null, sourceRef,
      saveBonus: statistic?.totalModifier ?? null, ...(statistic?.dice?.length ? {saveDice: statistic.dice} : {}),
      ...(statistic?.naturalMinimum ? {naturalMinimum: statistic.naturalMinimum} : {}),
      rollMode: combineRollModes(modes),
      breakdown: rollRecord({roller: actor, token, sources: modes, parts: nameOf => statisticParts(statistic, "fortitude", nameOf)}),
      ...((kept.length > 1) ? {casts: checked.map(({cast, entries}) => ({cast, name: entries.length ? castName(entries, game) : null}))} : {})};
    // Its own and its allies' test offers on a save (Mind Sharpener, Heroic Inspiration), from the runtime (`offers`).
    const offer = offers?.(actor, token);
    if ( offer ) offersBySource[sourceRef] = offer;
    for ( const key of refs ) states[key] = state;
    for ( const {holder, effect} of own.filter(entry => !planned.has(entry.effect)) ) {
      planned.add(effect);
      usedHolders.add(holder);
      dependents.push({
        target: {id: holder.token?.uuid ?? holder.uuid, actorId: holder.id, actorRef: holder.uuid, uuid: holder.uuid},
        effects: [clonePlainData(effect.toObject?.() ?? effect, "concentration.effect")]
      });
    }
  }
  if ( !Object.keys(states).length ) return null;
  // WildPath's concentration save is Fortitude; the DC policy is ConcentrationResolver's default, with the ruleset's cap.
  return {input: {states, dependents, policy: {ability: "fortitude", saveKey: "concentration", ...WILDPATH.CONCENTRATION},
    ...(Object.keys(offersBySource).length ? {offersBySource} : {})}, holders: [...usedHolders]};
}

/**
 * Holders of effects a broken concentration ends (`concentration.holders`) are committed on too; a key another Actor
 * already owns is ambiguous (copies of one base Actor) and is dropped, so lookups fall through to the holder's uuid;
 * a dropped key stays dropped, so a later copy (or a second pass over a filled map: a reaction child's) cannot re-add it.
 */
export function addConcentrationHolders(targetActors, concentration) {
  const dropped = new Set();
  for ( const holder of concentration?.holders ?? [] ) {
    for ( const key of uniqueStrings([holder.uuid, holder.token?.uuid, holder.id, `actor:${holder.id}`]) ) {
      if ( dropped.has(key) ) continue;
      if ( targetActors[key] && (targetActors[key] !== holder) ) {
        delete targetActors[key];
        dropped.add(key);
      }
      else targetActors[key] = holder;
    }
  }
}

/**
 * The Token's name is the one players see; a synthetic Actor carries the base Actor's name, which a
 * renamed Token may deliberately conceal. Hidden Tokens get no name, since results are public.
 */
function publicTargetName(actor, hint, game) {
  return publicName(targetTokenFor(actor, hint, game)).name ?? null;
}

/** Whether an Action heals its own creature: a healing entry given to its user (`appliesTo: "source"`). */
function healsSource(definition) {
  return normalizeArray(definition?.healing).some(component => component?.appliesTo === "source");
}

/** Whether an Action may damage its own creature: its `sourceDamage`, or a configuration choice that adds some. */
function damagesSource(definition) {
  const effects = choice => [...normalizeArray(choice?.effects), ...normalizeArray(choice?.options).flatMap(option => normalizeArray(option?.effects))];
  return !!definition?.sourceDamage?.length
    || normalizeArray(definition?.configuration).some(choice => effects(choice).some(effect => effect?.type === "add-source-damage"));
}

/**
 * Spatial targets (and the saves they roll) are identified by their Token, so controllers are keyed by every
 * Token-specific alias, never by the base Actor id that unlinked Tokens of one Actor share.
 */
function targetControllerKeys(actor, hint, game) {
  const token = targetTokenFor(actor, hint, game);
  const sceneId = token?.parent?.id ?? hint.sceneId;
  return uniqueStrings([actor?.uuid, token?.uuid, token?.id ? tokenRef(token.id, {sceneId}) : null]);
}

function targetTokenFor(actor, hint, game) {
  return actor?.token ?? game?.scenes?.get?.(hint.sceneId)?.tokens?.get?.(hint.tokenId) ?? null;
}

/**
 * Build WildPath TacticalGrid spatial context (source/target footprints) from real Foundry
 * Scene/Token data via the canonical Foundry V14 TacticalGrid adapter. Returns `null` when no
 * source Token/Scene can be resolved - non-spatial Actions must still be able to execute. Used from another space
 * (`measured`), its range counts from there; `ownFootprint` is then where its user stands, for what others measure to it.
 */
function buildFoundryActionSpatialContext({sourceToken=null, measured=sourceToken, targetEntries=[], game=globalThis.game, defenseKey=null}={}) {
  if ( !sourceToken?.parent ) return null;
  const adapter = createFoundryV14TacticalGridAdapter({scene: sourceToken.parent});
  const sceneContext = adapter.getSceneContext();
  if ( !sceneContext.ok ) return null;
  const sourceFootprintResult = adapter.tokenToSpace(measured);
  if ( !sourceFootprintResult.ok || !sourceFootprintResult.footprint ) return null;

  const targetFootprints = [];
  for ( const entry of targetEntries ) {
    const targetToken = resolveFoundryTargetToken({
      actor: entry.actor,
      hint: entry.hint,
      game,
      preferredSceneId: sourceToken.parent.id
    });
    if ( !targetToken || (targetToken.parent?.id ?? null) !== sourceToken.parent.id ) continue;
    const targetFootprintResult = adapter.tokenToTargetFootprint(targetToken, {
      disposition: foundryDispositionLabel(targetToken.disposition)
    });
    if ( targetFootprintResult.tokenFootprint ) {
      targetFootprints.push(withActorDefense(targetFootprintResult.tokenFootprint, entry.actor, defenseKey, targetToken));
    }
  }

  return {
    targetFootprints,
    context: {
      sceneContext: sceneContext.context,
      gridDistance: sceneContext.context.grid.distance,
      sourceFootprint: sourceFootprintResult.footprint,
      ...((measured !== sourceToken) ? {ownFootprint: adapter.tokenToSpace(sourceToken).footprint ?? null} : {}),
      targetFootprints
    }
  };
}

export function withActorDefense(value, actor, defenseKey, token, tags=[]) {
  if ( !value || !defenseKey ) return value;
  // Where it stands goes along (`standing`), for the pipeline to read its defense again there (attackInputWithCurrentDefenses).
  const standing = {...sunlightContext(token), ...environmentContext(token)};
  const defense = resolveActorDefense(actor, defenseKey, {tags, context: standing});
  if ( !defense ) return value;
  if ( Object.keys(standing).length ) defense.standing = standing;
  const add = part => (part ? {...part, defense, defenses: {...(part.defenses ?? {}), [defenseKey]: defense}} : part);
  return add({...value, target: add(value.target), actor: add(value.actor)});
}

function resolveFoundrySourceToken({actor, source={}, game=globalThis.game}={}) {
  if ( !actor ) return {ok: true, token: null};
  const known = resolveHintedFoundryToken({actor, hint: source, game}) ?? actor.token;
  const active = known ? [known] : activeTokens(actor);
  if ( active.length < 2 ) return {ok: true, token: active[0] ?? null};
  return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
    reason: "Actor has more than one canvas Token; a specific source Token reference is required."
  };
}

function resolveFoundryTargetToken({actor, hint={}, game=globalThis.game, preferredSceneId=null}={}) {
  if ( !actor ) return null;
  const known = resolveHintedFoundryToken({actor, hint, game}) ?? actor.token;
  if ( known ) return known;
  const active = activeTokens(actor);
  return (preferredSceneId && active.find(token => (token.parent?.id ?? null) === preferredSceneId)) || (active[0] ?? null);
}

function resolveHintedFoundryToken({actor, hint={}, game=globalThis.game}={}) {
  const tokenId = stringOrNull(hint.tokenId);
  if ( !tokenId ) return null;
  const sceneId = stringOrNull(hint.sceneId);
  const scene = sceneId
    ? (game?.scenes?.get?.(sceneId) ?? collectionContents(game?.scenes).find(candidate => candidate?.id === sceneId))
    : (actor?.token?.parent ?? game?.scenes?.viewed ?? game?.canvas?.scene ?? null);
  const token = scene?.tokens?.get?.(tokenId) ?? collectionContents(scene?.tokens).find(candidate => candidate?.id === tokenId);
  return (token && tokenBelongsToActor(token, actor)) ? token : null;
}

function tokenBelongsToActor(token, actor) {
  if ( !token || !actor ) return false;
  const tokenActorId = token.actor?.id ?? token.actorId ?? null;
  return (tokenActorId != null) && (tokenActorId === actor.id);
}

/** `linked`: only Tokens linked to `actor`; an unlinked one is a separate creature. */
const activeTokens = (actor, linked=false) => actor.getActiveTokens?.(linked, true) ?? [];

function foundryDispositionLabel(disposition) {
  const dispositions = globalThis.CONST?.TOKEN_DISPOSITIONS ?? {};
  if ( disposition === dispositions.HOSTILE ) return "enemy";
  if ( disposition === dispositions.FRIENDLY ) return "friendly";
  if ( disposition === dispositions.NEUTRAL ) return "neutral";
  return "unknown";
}

/* -------------------------------------------- */

/** The parts of an Action that only the active GM's client carries out, once it has been paid for (`afterCompleted`). */
const ACTIVE_GM_PARTS = Object.freeze(["mount", "teleport", "summon", "push", "swap", "swapInitiative", "fall", "enchant", "moveArea", "gmPrompt", "opens"]);

/** Whether an Action, configured as `choices` have it, leaves something only an active GM's client carries out. */
function needsActiveGM(action, actor, choices) {
  const {definition} = actionDefinitionFromAction(action, {actor, actorSystem: actor.system ?? null});
  const configured = (definition && choices)
    ? resolveActionConfiguration({definition, actorSystem: foundryActorSystemSnapshot(actor), choices}).configuration?.effectiveDefinition : null;
  const used = configured ?? definition;
  // shortcut: a contest named against another creature (`check.contest.by`: an Escape) always waits for a GM, though one user
  // may own both; upgrade by checking that creature's owner when a table without a GM needs it.
  return Boolean(used?.area?.persistence || used?.check?.contest?.by || used?.grantItems?.replaces || isLockAction(action.uuid)) || ACTIVE_GM_PARTS.some(part => used?.[part]);
}

/**
 * Whether this client may resolve an Action itself while no GM is connected: its user owns the creature and every target,
 * and nothing the Action does needs the GM's client, which would otherwise be paid for and never happen.
 */
export async function foundryCanCommitLocallyForIntent({intent={}, userId=null, game=globalThis.game}={}) {
  if ( game?.user?.isGM === true ) return true;
  const actor = await resolveFoundryDocumentRef(intent.actorRef ?? intent.actorUuid ?? intent.source?.actorRef ?? null, {game, kind: "actor"});
  if ( !actor || !userId ) return false;
  const user = userById(game?.users, userId);
  if ( !documentOwnedByUser(actor, user) ) return false;
  for ( const ref of normalizeArray(intent.targetRefs ?? intent.targets) ) {
    const targetActor = await resolveFoundryDocumentRef(targetActorRefFromIntent(ref), {game, kind: "actor"});
    if ( targetActor && !documentOwnedByUser(targetActor, user) ) return false;
  }
  if ( game?.users?.activeGM ) return true;
  // Only the active GM's client ends a lasting area aimed at (areas.reach, Dispel Magic).
  if ( intent.dispelArea ) return false;
  const action = await resolveFoundryAction(intent.actionRef ?? intent.actionUuid ?? intent.itemRef ?? intent.itemId, actor, {game, source: intent.source});
  return !action || !needsActiveGM(action, actor, intent.configuration?.choices);
}

export async function foundryCanCommitLocallyForMovement({intent=null, completion=null, userId=null, game=globalThis.game}={}) {
  if ( game?.user?.isGM === true ) return true;
  const movement = intent ?? completion ?? {};
  const resolved = await resolveFoundryMovementDocuments({intent: movement, game});
  if ( !resolved.ok ) return false;
  const user = userById(game?.users, userId);
  return documentOwnedByUser(resolved.token, user) || documentOwnedByUser(resolved.actor, user);
}

async function resolveFoundryAction(ref, actor, {game=globalThis.game, targetRef=null, source={}, user=null}={}) {
  // A common action (Dash, Shove...) is built here from its id, never taken from the client.
  const common = commonActionId(ref);
  if ( common ) {
    const target = targetRef ? await resolveFoundryDocumentRef(targetRef, {game, kind: "actor"}) : null;
    const rules = commonActionRules(game?.settings);
    return commonAction(actor, common, {localize: key => game?.i18n?.localize?.(key) ?? key, ...rules, target,
      dips: ((common === "dip") && rules.dipWeapons) ? dipsNear(resolveFoundrySourceToken({actor, source: source ?? {}, game}).token) : [],
      disarms: true,
      lock: isLockAction(ref) ? lockBeside(resolveFoundrySourceToken({actor, source: source ?? {}, game}).token) : null,
      mountable: true, ownsTarget: documentOwnedByUser(target, user), riding: mountOf(resolveFoundrySourceToken({actor, source: source ?? {}, game}).token) !== null,
      legacyRules: game?.settings?.get("wildpath", "rulesVersion") === "2014"});
  }
  const value = ref && await resolveFoundryDocumentRef(ref, {game, kind: "item"});
  if ( value ) return value;
  const id = stringOrNull(ref)?.replace(/^Item[.]/, "") ?? null;
  if ( !id ) return null;
  return actor?.items?.get?.(id)
    ?? collectionContents(actor?.items).find(item => item?.id === id || item?.uuid === ref)
    ?? null;
}

async function resolveFoundryDocumentRef(ref, {game=globalThis.game, kind="document"}={}) {
  const value = stringOrNull(ref);
  if ( !value ) return null;
  if ( typeof globalThis.fromUuid === "function" && /^[A-Z][A-Za-z]+[.]/.test(value) ) {
    const document = await globalThis.fromUuid(value);
    if ( document ) return document;
  }
  const id = value.replace(/^Actor[.]/, "").replace(/^Item[.]/, "").replace(/^actor:/, "").replace(/^item:/, "");
  if ( kind === "actor" ) return game?.actors?.get?.(id)
    ?? collectionContents(game?.actors).find(actor => actor?.id === id || actor?.uuid === value)
    ?? null;
  // Items resolve through their Actor (resolveFoundryAction); a world Item has no acting Actor.
  return null;
}

function ownerUserIdsForDocument(document, {game=globalThis.game}={}) {
  return collectionContents(game?.users)
    .filter(user => user && user.isGM !== true && documentOwnedByUser(document, user))
    .sort(ownCharacterFirst(document))
    .map(user => user.id)
    .filter(Boolean);
}

function documentOwnedByUser(document, user) {
  if ( !document || !user ) return false;
  if ( user.isGM === true ) return true;
  if ( typeof document.testUserPermission === "function" ) {
    return document.testUserPermission(user, "OWNER") === true;
  }
  return document.isOwner === true;
}

function userById(users, userId) {
  const id = stringOrNull(userId);
  return collectionContents(users).find(user => String(user?.id) === id) ?? null;
}

function targetActorRefFromIntent(value) {
  if ( typeof value === "string" ) return value;
  return value?.actorRef ?? value?.uuid ?? value?.actorUuid ?? value?.actorId ?? value?.id ?? null;
}
