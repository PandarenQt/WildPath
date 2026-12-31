import {MOVEMENT_KINDS} from "../helpers/movement.mjs";
import {collectTriggeredAutomations} from "../helpers/automation-events.mjs";
import {encounterTurnKey, movementTracked} from "../helpers/combat.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  MULTIPLAYER_MESSAGE_TYPES,
  authorityDirectory,
  clonePlainData,
  createBoundedIdCache,
  pushBounded,
  createResolutionSocketEnvelope,
  evaluateLocalCommitPermission,
  recipientMatchesEnvelope,
  selectResolutionAuthority,
  sendResolutionEnvelope,
  validateResolutionSocketEnvelope
} from "../helpers/multiplayer-authority.mjs";
import {fieldKey} from "../helpers/grid-footprints.mjs";
import {REACTION_NOTICE_MS} from "./multiplayer-action-coordinator.mjs";
import {
  movementReactionBoundary, needsBeforeStepReactions, needsMovementReactionCheckpoints
} from "../helpers/movement-reaction-boundaries.mjs";
import {normalizeEntityRef, uuidRef} from "../helpers/entity-refs.mjs";
import {
  advanceMovementProgress, completedMovementPrefix, createMovementProgress, movementEventId, movementPaymentDelta,
  sameMovementFootprint
} from "../helpers/movement-events.mjs";
import {canJump, overGround} from "../adapters/foundry-v14-jump.mjs";
import {foundryBeforeStepReaction} from "../adapters/foundry-v14-reaction-services.mjs";
import {
  RESOURCE_RESOLUTION_CODES,
  commitActorResourceMutationPlan,
  createActorResourceMutationPlan
} from "./resource-resolver.mjs";
import {resolveFoundryMovementDocuments,
  FOUNDRY_MOVEMENT_CODES,
  approvedWithoutRoute,
  authorizeFoundryMovementIntent,
  createMovementPaymentPlan,
  currentTokenAnchor,
  expectedMovementDestinationAnchor,
  expectedMovementDestinationState,
  foundryMovementCompletionToMovementPath,
  getCompleteFoundryMovementWaypoints,
  isTeleportRegionMove,
  movementKey,
  movementResolutionId,
  movementPaymentFromEvaluation,
  refusedOutsideScene,
  resolveMovementCompletionDocuments,
  sanitizeMovementCompletion,
  sanitizeMovementIntent
} from "../adapters/foundry-v14-movement-adapter.mjs";
import {stringOrNull} from "../helpers/values.mjs";
import {eventHostId} from "./triggered-event-host.mjs";

const DEFAULT_APPROVAL_TIMEOUT_MS = 15000;
// A step held while its reactions resolve (prompts included) waits at most this long. A Player who disconnects
// has their prompts routed again (GM fallback); shortcut: a connected but idle Player can still hold it this long. The
// mover's own client waits a little longer, so the authority's answer, which says why, comes first.
const REACTION_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

/* -------------------------------------------- */

export function createMultiplayerMovementAuthority({
  userId=null,
  users=[],
  activeGMUserId=null,
  transport=null,
  game=globalThis.game,
  persistencePort=null,
  allowLocalWithoutGM=false,
  canCommitLocally=false,
  measurementMode=null,
  authorizeMovement=authorizeFoundryMovementIntent,
  approvalTimeoutMs=DEFAULT_APPROVAL_TIMEOUT_MS,
  duplicateCacheLimit=200,
  logger=null,
  notify=null,
  onAutomationEvent=null,
  reactionServices=() => ({}),
  actionCoordinator=null,
  reactionPauseAdapter=null,
  beforeStepReaction=foundryBeforeStepReaction,
  areas=null,
  // Told to the mover whose step another authority holds up (a reaction), unless its own client is what is asked.
  onOwnWaiting=null,
  // Whether a move took another creature along (`carry.tookAlong`), once every creature it takes has moved.
  tookAlong=null
}={}) {
  const localUserId = stringOrNull(userId ?? transport?.userId ?? game?.user?.id ?? game?.userId);
  const {activeGMId, userDirectory} = authorityDirectory(users, activeGMUserId);
  const send = (messageType, recipientUserId, resolutionId, payload) => sendResolutionEnvelope(transport,
    createResolutionSocketEnvelope({messageType, senderUserId: localUserId, recipientUserId, resolutionId, payload}));
  const approvedMovements = new Map();
  const operationRoots = new Map();
  // A committed root keeps its approval record until it falls out of this bounded cache.
  const committedMovements = createBoundedIdCache({limit: duplicateCacheLimit, onEvict: key => {
    for ( const operation of approvedMovements.get(key)?.operations ?? [] ) operationRoots.delete(movementKey(operation.intent));
    approvedMovements.delete(key);
  }});
  const inFlightMovementCommits = new Map();
  // The Tokens with a step that waits for somebody's answer, by uuid.
  const awaitingAnswer = new Set();
  const pendingApprovals = new Map();
  const initiatedAuthorities = createBoundedIdCache({limit: duplicateCacheLimit});
  // Root movements whose step approvals wait on before-step reactions (initiator side).
  const reactiveMovements = createBoundedIdCache({limit: duplicateCacheLimit});
  const seenMessages = createBoundedIdCache({limit: duplicateCacheLimit});
  const notifications = [];
  const errors = [];

  const authorityFor = (initiatorUserId, canCommit) => selectResolutionAuthority({initiatorUserId, localUserId, users: userDirectory(),
    activeGMUserId: activeGMId(), allowLocalWithoutGM, canCommitLocally: canCommit});
  /** Whether this client may commit `context`'s move itself with no GM connected. */
  const mayCommitLocally = context => evaluateLocalCommitPermission(canCommitLocally, {...context, userId: localUserId, users: userDirectory()});

  const api = {
    userId: localUserId,
    approvedMovements,
    committedMovements,
    notifications,
    errors,
    prepareReactionCheckpoints: !!actionCoordinator,
    expectReactionPause: boundary => reactionPauseAdapter?.expect(boundary),
    pauseReactionBoundary: (token, operationId) => reactionPauseAdapter?.pause(token, operationId),
    register() {
      if ( !transport || typeof transport.register !== "function" ) return {
        ok: false,
        code: MULTIPLAYER_AUTHORITY_CODES.TRANSPORT_UNAVAILABLE,
        reason: "No ResolutionTransportPort is available."
      };
      return transport.register(handleEnvelope);
    },
    /** The active GM left while another one is there: they answer no move any more. */
    authorityGone: authorityRestarted,
    requestMovementApproval,
    observeMovementCompletion,
    observeMovementProgress: observeMovementCompletion,
    commitMovementCompletion,
    handleEnvelope,
    getApproval(value={}) {
      return approvedMovements.get(recordKey(value)) ?? null;
    },
    getCommitted(value={}) {
      return committedMovements.get(recordKey(value)) ?? null;
    },
    getMovementProgress(value={}) {
      const record = approvedMovements.get(recordKey(value));
      return record ? progressSnapshot(record) : null;
    }
  };

  return api;

  async function handleEnvelope(envelope) {
    const validation = validateResolutionSocketEnvelope(envelope);
    if ( !validation.ok ) return validation;
    const data = validation.envelope;
    if ( !recipientMatchesEnvelope(data, localUserId) ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      ignored: true
    };
    if ( (data.messageType === MULTIPLAYER_MESSAGE_TYPES.CLIENT_READY) && (data.senderUserId === activeGMId())
      && (data.senderUserId !== localUserId) ) return authorityRestarted(data.senderUserId);
    if ( !isMovementMessageType(data.messageType) ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      ignored: true
    };
    if ( seenMessages.has(data.messageId) ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      duplicate: true
    };
    seenMessages.add(data.messageId);

    switch ( data.messageType ) {
      case MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_INTENT:
        return receiveMovementIntent(data);
      case MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_APPROVAL:
        return receiveMovementApproval(data);
      case MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_COMMIT:
        return receiveMovementCommit(data);
      case MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_RESULT:
        return receiveMovementResult(data);
      case MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_CONTINUATION: {
        if ( data.resolutionId !== movementResolutionId(data.payload?.boundary?.operationId) ) return failure(
          "MOVEMENT_BOUNDARY_MISMATCH", "Continuation envelope and boundary operation do not match.");
        const expected = initiatedAuthorities.get(data.resolutionId);
        if ( !expected || expected !== data.senderUserId || expected !== activeGMId() ) return failure(
          MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY, "Movement continuation requires the current approved authority.");
        notifyAreaStop(data.payload);
        return reactionPauseAdapter?.release(data.payload) ?? failure("MOVEMENT_BOUNDARY_MISMATCH", "No local reaction pause exists.");
      }
    }
  }

  /**
   * The active GM's page loaded (again), or closed while another GM is there: it knows no move this client asked it about. Each approval still waited for is
   * refused, and a move held on its Token stops where it stands, with one notice when there was either.
   */
  function authorityRestarted(authorityUserId) {
    const waiting = [...pendingApprovals.values()].filter(pending => pending.authorityUserId === authorityUserId);
    const held = reactionPauseAdapter?.cancelAll?.() === true;
    const refusal = failure(MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_RESTARTED, "The GM reloaded; make the move again.");
    if ( waiting.length || held ) failAndNotify(refusal);
    for ( const pending of waiting ) {
      pendingApprovals.delete(pending.intent.resolutionId);
      pending.resolve({...refusal, approved: false, movementId: pending.intent.movementId});
    }
    return {ok: true, code: MULTIPLAYER_AUTHORITY_CODES.OK, refused: waiting.length};
  }

  async function requestMovementApproval(intent={}) {
    const sanitized = fromUser(sanitizeMovementIntent(intent), localUserId);
    // Every refusal returned here is notified once, here; the Token document does not warn again.
    if ( !sanitized.movementId ) return failAndNotify(failure(FOUNDRY_MOVEMENT_CODES.MISSING_MOVEMENT_ID,
      "MovementIntent requires movementId."));

    const authority = authorityFor(sanitized.sourceUserId, await mayCommitLocally({intent: sanitized}));
    if ( !authority.ok ) return failAndNotify(authority);

    initiatedAuthorities.add(sanitized.resolutionId, authority.userId);
    if ( authority.userId === localUserId ) {
      const approval = await authorizeAndRecord(sanitized, {
        initiatorUserId: sanitized.sourceUserId,
        localCommitAllowed: authority.mode === "local-no-active-gm"
      });
      notifyApproval(approval);
      return approval;
    }

    const pending = createPendingApproval({
      intent: sanitized,
      authorityUserId: authority.userId,
      timeoutMs: reactiveMovements.has(sanitized.foundry?.chain?.[0] ?? sanitized.movementId)
        ? REACTION_APPROVAL_TIMEOUT_MS + approvalTimeoutMs : approvalTimeoutMs
    });
    pendingApprovals.set(sanitized.resolutionId, pending);
    const sent = await send(MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_INTENT, authority.userId, sanitized.resolutionId, {intent: sanitized});
    if ( !sent.ok ) {
      pending.resolve(null);
      pendingApprovals.delete(sanitized.resolutionId);
      return failAndNotify(sent);
    }
    const approval = await pending.promise;
    if ( sanitized.metadata?.reactionPreparation === true && approval?.beforeStepReactions ) {
      reactiveMovements.add(sanitized.movementId);
    }
    return approval;
  }

  async function receiveMovementIntent(envelope) {
    const intent = fromUser(sanitizeMovementIntent(envelope.payload?.intent ?? envelope.payload), envelope.senderUserId);
    const answer = approval => sendToMover(MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_APPROVAL, envelope.senderUserId, {approval});
    const refuse = (code, reason) => answer({ok: true, approved: false, code, reason, movementId: intent.movementId,
      resolutionId: envelope.resolutionId});
    if ( intent.sourceUserId !== envelope.senderUserId ) return refuse(MULTIPLAYER_AUTHORITY_CODES.WRONG_USER,
      "MovementIntent sourceUserId does not match the socket sender.");

    const authority = authorityFor(envelope.senderUserId, (envelope.senderUserId === localUserId) && await mayCommitLocally({intent}));
    if ( !authority.ok ) return refuse(authority.code, authority.reason);
    if ( authority.userId !== localUserId ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      reason: "This client is not the selected movement authority.",
      authorityUserId: authority.userId
    };

    return answer(await authorizeAndRecord(intent, {
      initiatorUserId: envelope.senderUserId,
      localCommitAllowed: authority.mode === "local-no-active-gm"
    }));
  }

  function receiveMovementApproval(envelope) {
    const pending = pendingApprovals.get(envelope.resolutionId);
    if ( !pending ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.REQUEST_NOT_PENDING,
      reason: "No pending movement approval request exists for this movement."
    };
    if ( pending.authorityUserId !== envelope.senderUserId ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      reason: "Movement approval did not come from the selected authority.",
      expectedAuthorityUserId: pending.authorityUserId,
      senderUserId: envelope.senderUserId
    };

    const approval = clonePlainData(envelope.payload?.approval ?? envelope.payload, "movementApproval");
    if ( approval?.movementId !== pending.intent.movementId ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.REQUEST_MISMATCH,
      reason: "Movement approval movementId does not match the pending request."
    };

    pending.resolve(approval);
    pendingApprovals.delete(envelope.resolutionId);
    notifyApproval(approval);
    return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      approval
    };
  }

  async function observeMovementCompletion(completion={}, {tokenDocument=null, sourcePosition=null}={}) {
    const sanitized = sanitizeMovementCompletion(completion);
    if ( !sanitized.movementId ) return failure(FOUNDRY_MOVEMENT_CODES.MISSING_MOVEMENT_ID, "MovementCompletion requires movementId.");

    const key = recordKey(sanitized);
    const record = approvedMovements.get(key);
    if ( record?.authorityUserId === localUserId ) {
      const committed = await applyMovementCompletion(sanitized, {
        senderUserId: sanitized.sourceUserId,
        tokenDocument,
        sourcePosition
      });
      const pressedAreas = (committed.ok && !committed.stale) ? await dispatchMovementReactions(record) : [];
      // The areas its step ended go back to its mover, whose client tells its user (receiveMovementResult).
      const result = pressedAreas.length ? {...committed, pressedAreas} : committed;
      if ( record.initiatorUserId && record.initiatorUserId !== localUserId ) {
        await sendToMover(MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_RESULT, record.initiatorUserId, {result});
      }
      return result;
    }

    const expectedAuthorityUserId = initiatedAuthorities.get(sanitized.resolutionId);
    if ( expectedAuthorityUserId && expectedAuthorityUserId !== localUserId ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      ignored: true,
      reason: "Movement completion will be observed by the selected movement authority.",
      authorityUserId: expectedAuthorityUserId,
      movementId: sanitized.movementId
    };

    if ( activeGMId() === localUserId ) return failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_NOT_APPROVED,
      "No local approval/progress record exists; movement cannot be reconstructed after reload or authority handoff.",
      {movementId: sanitized.movementId});
    return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      ignored: true,
      reason: "No local movement approval record exists for observed completion.",
      movementId: sanitized.movementId
    };
  }

  async function commitMovementCompletion(completion={}) {
    const sanitized = fromUser(sanitizeMovementCompletion(completion), localUserId);
    if ( !sanitized.movementId ) return failure(FOUNDRY_MOVEMENT_CODES.MISSING_MOVEMENT_ID, "MovementCompletion requires movementId.");

    let authorityUserId = initiatedAuthorities.get(sanitized.resolutionId);
    if ( !authorityUserId ) {
      const authority = authorityFor(sanitized.sourceUserId, await mayCommitLocally({completion: sanitized}));
      if ( !authority.ok ) return failAndNotify(authority);
      authorityUserId = authority.userId;
    }
    if ( authorityUserId === localUserId ) return retryMovementPayment(sanitized, localUserId);
    const sent = await send(MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_COMMIT, authorityUserId, sanitized.resolutionId, {completion: sanitized});
    return sent.ok ? {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      movementId: sanitized.movementId,
      sent
    } : failAndNotify(sent);
  }

  async function receiveMovementCommit(envelope) {
    const completion = fromUser(sanitizeMovementCompletion(envelope.payload?.completion ?? envelope.payload), envelope.senderUserId);
    const answer = result => sendToMover(MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_RESULT, envelope.senderUserId, {result});
    if ( completion.sourceUserId !== envelope.senderUserId ) return answer(failure(MULTIPLAYER_AUTHORITY_CODES.WRONG_USER,
      "Movement completion sourceUserId does not match the socket sender.", {movementId: completion.movementId}));

    const authority = authorityFor(envelope.senderUserId, (envelope.senderUserId === localUserId) && await mayCommitLocally({completion}));
    if ( !authority.ok ) return answer(failure(authority.code, authority.reason, {movementId: completion.movementId}));
    if ( authority.userId !== localUserId ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      reason: "This client is not the selected movement commit authority.",
      authorityUserId: authority.userId
    };

    return answer(await retryMovementPayment(completion, envelope.senderUserId));
  }

  function receiveMovementResult(envelope) {
    const expectedAuthorityUserId = initiatedAuthorities.get(envelope.resolutionId);
    if ( expectedAuthorityUserId && expectedAuthorityUserId !== envelope.senderUserId ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      reason: "Movement result did not come from the selected authority.",
      expectedAuthorityUserId,
      senderUserId: envelope.senderUserId
    };

    const result = clonePlainData(envelope.payload?.result ?? envelope.payload, "movementResult");
    const notification = {
      type: MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_RESULT,
      envelope,
      result
    };
    pushBounded(notifications, notification, duplicateCacheLimit);
    // Only a result for a movement this client asked for, from its authority, tells of ended areas (as a continuation must).
    if ( expectedAuthorityUserId ) for ( const area of result?.pressedAreas ?? [] ) notify?.({type: "areaPressed", area});
    if ( result?.ok === false ) {
      pushBounded(errors, notification, duplicateCacheLimit);
      notify?.(notification);
    }
    return {
      ok: result?.ok !== false,
      code: result?.code ?? MULTIPLAYER_AUTHORITY_CODES.OK,
      result
    };
  }

  async function authorizeAndRecord(intent, {initiatorUserId=null, localCommitAllowed=false}={}) {
    if ( intent.metadata?.reactionPreparation === true ) {
      const authority = verifyCurrentAuthority({initiatorUserId, localCommitAllowed}, intent);
      if ( !authority.ok ) return {...authority, approved: false, resolutionId: intent.resolutionId};
      // Refused here, Foundry drops the whole update; later it would still write back the path the undo restores.
      const refused = await refusedUndo(intent, initiatorUserId);
      if ( refused ) return refused;
      const {documents, triggers} = await movementReactionServices(intent);
      const outside = documents.ok ? refusedOutsideScene({token: documents.token, scene: documents.scene, intent, game}) : null;
      if ( outside ) return outside;
      const beforeStepReactions = needsBeforeStepReactions(triggers);
      const entryAreas = documents.ok && (areas?.hasCrossingAreas?.(documents.scene) === true);
      // Foundry has not constrained/split this route yet. This is only a preparation
      // capability, never approval of its speculative geometry, budget, or eligibility.
      return {approved: true, ok: true, movementId: intent.movementId, resolutionId: intent.resolutionId,
        reactionCheckpoints: needsMovementReactionCheckpoints(triggers) || beforeStepReactions || entryAreas, beforeStepReactions};
    }
    let chain = intent.foundry?.chain === undefined ? [] : intent.foundry.chain;
    if ( !Array.isArray(chain) || chain.some(id => typeof id !== "string" || !id) ) {
      return rejectedContinuation(intent, "Foundry movement chain must contain movement IDs.");
    }
    const root = movementKey({...intent, movementId: chain[0] ?? intent.movementId});
    // A gridless Scene's move has no approved route for its next step to follow: each step is approved by itself.
    const alone = chain.length && approvedWithoutRoute(approvedMovements.get(root)?.approval);
    if ( alone ) chain = [];
    const key = alone ? movementKey(intent) : root;
    return serializeMovement(key, () => authorizeOperation(intent, {initiatorUserId, localCommitAllowed, chain, key}));
  }

  async function authorizeOperation(intent, {initiatorUserId, localCommitAllowed, chain, key}) {
    const authorityContext = {initiatorUserId, localCommitAllowed};
    const authority = verifyCurrentAuthority(authorityContext, intent);
    if ( !authority.ok ) return {...authority, approved: false, resolutionId: intent.resolutionId};
    // A Player moves only a creature they own (checked once its Actor is known, below), and only by its own movement: a
    // forced move or a teleport (a push, Misty Step) is the authority's to make, never a Player's to claim for free.
    // Their own last move they may take back (Foundry's undo is a teleport), and a stairs or portal Region may take them.
    const playerSent = sentByPlayer(initiatorUserId);
    const undoes = undoneMove(intent, initiatorUserId);
    const refused = await refusedUndo(intent, initiatorUserId, undoes);
    if ( refused ) return refused;
    if ( playerSent && !undoes && ((intent.movementKind ?? MOVEMENT_KINDS.VOLUNTARY) !== MOVEMENT_KINDS.VOLUNTARY)
      && !(await isTeleportRegionMove({intent, game})) ) {
      return rejectedContinuation(intent, "Only the authority moves a creature by force or teleport.");
    }
    const record = approvedMovements.get(key);
    const existing = record?.operations.find(operation => operation.id === intent.movementId);
    if ( existing ) return JSON.stringify(existing.intent) === JSON.stringify(intent)
      && record.initiatorUserId === initiatorUserId
      ? clonePlainData(existing.approval) : rejectedContinuation(intent, "Movement identity was reused with different intent.");
    if ( chain.length && (!record?.progress || record.initiatorUserId !== initiatorUserId
      || record.reactionPending
      || ["interrupted", "completed"].includes(record.progress.status)
      || JSON.stringify(chain) !== JSON.stringify(record.operations.map(operation => operation.id))
      || !intent.foundry.subpathId || intent.foundry.subpathId !== record.operations[0].subpathId
      || intent.foundry.split === true
      || record.operations.at(-1).observedTransitionCount !== record.progress.completedTransitionCount) ) {
      return rejectedContinuation(intent, "Continuation requires the observed prior operation chain and the same subpath.");
    }
    const baseTransitionCount = record?.progress?.completedTransitionCount ?? 0;
    let approval;
    let progress = null;
    let reactionTriggers = [];
    let afterStepReactions = false;
    let stepReactions = null;
    let inPlace = false;
    let crossing = {areaEntries: [], areaExits: [], areaPasses: [], areaExitPosition: null, areaMoves: {}, auraSweeps: [], areaPresses: [],
      airborne: false, airborneAt: null};
    const authorizing = chain.length ? {...intent, movementKind: record.approval.path.movementKind,
      movementMode: record.approval.path.movementMode} : intent;
    const authorize = () => authorizeMovement({intent: authorizing, game, measurementMode: record?.progress?.measurementMode ?? measurementMode,
      diagonals: chain.length ? diagonalsWalked(record) : null});
    try {
      approval = await authorize();
      // The creature of the Token actually moved (never an Actor the client names), owned by the Player.
      const documents = playerSent && approval.approved ? await resolveFoundryMovementDocuments({intent, game}) : null;
      const moving = documents?.ok ? (documents.token?.actor ?? null) : null;
      const user = playerSent ? game?.users?.get?.(initiatorUserId) : null;
      if ( playerSent && approval.approved && (!moving || (user && (moving.testUserPermission?.(user, "OWNER") === false))) ) {
        return rejectedContinuation(intent, "A Player moves only a creature they own.");
      }
      if ( chain.length && approval.approved ) {
        const end = completedMovementPrefix(record.progress, approval.path, baseTransitionCount);
        if ( end !== record.progress.approvedTransitions.length
          || !approval.evaluation.footprints.every((footprint, index) =>
            sameMovementFootprint(footprint, record.progress.approvedFootprints[baseTransitionCount + index]))
          || JSON.stringify(approval.evaluation.transitions.map(step => step.cost)) !== JSON.stringify(
            record.progress.approvedTransitions.slice(baseTransitionCount).map(step => step.cost))
          || approval.actorRef?.uuid !== record.approval.actorRef?.uuid ) {
          return rejectedContinuation(intent, "Continuation route, footprint, Actor, or costs differ from the approved suffix.");
        }
      }
      if ( !chain.length && approval.approved && approval.path ) progress = createMovementProgress({
        movementId: approval.movementId,
        source: {
          actorRef: approval.actorRef?.uuid ? uuidRef(approval.actorRef.uuid) : normalizeEntityRef(approval.actorRef),
          actorId: approval.actorRef?.id ?? null,
          tokenRef: normalizeEntityRef(approval.tokenRef),
          tokenId: approval.tokenRef?.id,
          sceneRef: normalizeEntityRef(approval.sceneRef)
        },
        authority: {userId: localUserId, mode: localCommitAllowed ? "local-no-active-gm" : "active-gm"},
        evaluation: approval.evaluation
      });
      if ( approval.approved && approval.path ) {
        const {documents, services, triggers} = await movementReactionServices(intent);
        afterStepReactions = needsMovementReactionCheckpoints(triggers);
        const beforeStep = needsBeforeStepReactions(triggers);
        const entryAreas = documents.ok && (areas?.hasCrossingAreas?.(documents.scene) === true);
        const checkpointed = afterStepReactions || beforeStep || entryAreas;
        reactionTriggers = clonePlainData(triggers, "movementReactionTriggers");
        approval.reactionCheckpoints = checkpointed;
        if ( checkpointed && approval.evaluation.transitions.length ) {
          if ( !actionCoordinator ) throw new Error("Movement reactions require an Action coordinator.");
          if ( !documents.ok ) throw new Error(documents.reason ?? "Movement documents could not be resolved.");
          const passed = foundryMovementCompletionToMovementPath({
            completion: {...intent, waypoints: intent.foundry.passedWaypoints ?? []},
            approval, originState: approval.foundryOriginState, tokenDocument: documents.token, scene: documents.scene
          });
          // Foundry also stops a Token at the edge of a Region that acts on it (stairs), which may lie inside its own space:
          // no step is taken yet, so nothing answers one.
          inPlace = passed.ok && (passed.path.anchors.length === 1);
          if ( !inPlace && (!passed.ok || passed.path.anchors.length !== 2) ) throw new Error(
            "Reaction-capable movement must commit exactly one approved transition per Foundry checkpoint.");
          // A step into a lasting area pauses after it, like an after-step reaction, so the area acts first.
          // A step that carries the mover's own aura over others makes it enter them; the mover is not held.
          if ( entryAreas ) {
            crossing = areaCrossings({documents, record, intent, movementKind: approval.path.movementKind});
          }
          if ( !inPlace && (afterStepReactions || crossing.areaEntries.length) && (approval.evaluation.transitions.length > 1) ) {
            approval.reactionBoundary = movementReactionBoundary(record?.progress ?? progress, intent.movementId, baseTransitionCount);
          }
          if ( beforeStep && !inPlace ) stepReactions = await resolveBeforeStepReactions({approval, intent, documents, supplied: services, triggers,
            progress: record?.progress ?? progress, transitionIndex: baseTransitionCount,
            usedTriggerIds: record?.usedReactionTriggerIds ?? [], reauthorize: authorize});
        } else if ( entryAreas ) {
          // A change of height alone (the Token HUD, a fall) has no step, but it takes the creature into and out of areas.
          inPlace = !approval.evaluation.transitions.length;
          crossing = areaCrossings({documents, record, intent, movementKind: approval.path.movementKind});
        }
      }
    } catch (error) {
      approval = {
        ok: true,
        approved: false,
        code: chain.length ? FOUNDRY_MOVEMENT_CODES.MOVEMENT_CONTINUATION_MISMATCH : FOUNDRY_MOVEMENT_CODES.MOVEMENT_REJECTED,
        reason: error?.message ?? String(error),
        movementId: intent.movementId,
        resolutionId: intent.resolutionId
      };
    }
    for ( const id of stepReactions?.usedTriggerIds ?? [] ) {
      if ( record && !record.usedReactionTriggerIds.includes(id) ) record.usedReactionTriggerIds.push(id);
    }
    if ( stepReactions && !stepReactions.ok ) {
      if ( record?.progress && !["completed", "interrupted"].includes(record.progress.status) ) {
        interruptMovement(record, {reason: "reaction-stopped", eventId: stepReactions.eventId});
      }
      approval = {ok: true, approved: false, code: "MOVEMENT_REACTION_STOPPED", reason: stepReactions.reason,
        movementId: intent.movementId, resolutionId: intent.resolutionId};
    }
    if ( approval?.approved === true ) {
      const currentAuthority = verifyCurrentAuthority(authorityContext, intent);
      if ( !currentAuthority.ok ) return {...currentAuthority, approved: false, resolutionId: intent.resolutionId};
      const operation = {id: intent.movementId, chain, subpathId: intent.foundry?.subpathId ?? null,
        reactionTriggers, afterStepReactions, inPlace, ...crossing, baseTransitionCount, observedTransitionCount: null, paidFeet: 0, undone: false,
        intent: clonePlainData(intent), approval: clonePlainData(approval)};
      if ( chain.length ) record.operations.push(operation);
      else approvedMovements.set(key, {
        key,
        movementId: approval.movementId,
        resolutionId: approval.resolutionId ?? movementResolutionId(approval.movementId),
        initiatorUserId: stringOrNull(initiatorUserId) ?? intent.sourceUserId ?? null,
        authorityUserId: localUserId,
        localCommitAllowed,
        approval: clonePlainData(approval, "movementApproval"),
        originState: clonePlainData(approval.foundryOriginState, "movementOrigin"),
        progress,
        operations: [operation],
        undoes,
        turn: encounterTurnKey(movingActor(approval), {game}),
        lastActionId: lastActionId(),
        paidMovementCost: 0,
        paidTransitionCount: 0,
        paymentFailure: null,
        semanticEvents: [],
        eventDeliveryErrors: [],
        handledReactionEventIds: [],
        usedReactionTriggerIds: [...(stepReactions?.usedTriggerIds ?? [])],
        reactionPending: null,
        committed: false
      });
      operationRoots.set(movementKey(intent), key);
    }
    return clonePlainData(approval, "movementApproval");
  }

  /**
   * What the step an operation commits does with the Scene's lasting areas: those it enters, leaves, moves in, sweeps or
   * presses. Judged leg by leg where it turns between going along, straight up and straight down, so ground a route walks onto
   * before it rises is entered. `areaPasses`: those entered that it left again, which it leaves once they answered.
   */
  function areaCrossings({documents, intent, record, movementKind}) {
    const crossing = {areaEntries: [], areaExits: [], areaPasses: [], areaExitPosition: null, areaMoves: {}, auraSweeps: [],
      areaPresses: [], airborne: false, airborneAt: null};
    const add = (list, regions) => list.push(...regions.map(({region}) => region.id).filter(id => !list.includes(id)));
    const passed = (intent.foundry?.passedWaypoints ?? []).map(point => ({...intent.origin, ...point}));
    // Up (1), down (-1), or along (null).
    const climb = (from, to) => (((from.x === to.x) && (from.y === to.y)) ? Math.sign((to.elevation ?? 0) - (from.elevation ?? 0)) : null);
    const jumps = canJump(documents.token.actor);
    let previous = {...intent.origin, airborne: record?.operations.at(-1)?.airborne === true};
    // The step ends at the last passed waypoint: Foundry puts intermediate ones (a Region boundary) before it.
    // `airborne`: a jump goes on over that place (areaCovers), as it did where the step before this one ended.
    for ( const [index, point] of (passed.length ? passed : [intent.origin]).entries() ) {
      const next = passed[index + 1];
      if ( next && (climb(passed[index - 1] ?? intent.origin, point) === climb(point, next)) ) continue;
      const position = {...point, airborne: jumps && overGround(intent.waypoints ?? [], index + 1)};
      const step = {previous, position};
      const left = areas.exited?.(documents.token, step) ?? [];
      add(crossing.areaPasses, left.filter(({region}) => crossing.areaEntries.includes(region.id)));
      add(crossing.areaExits, left.filter(({region}) => !crossing.areaEntries.includes(region.id)));
      // Exits resolve after the Token may have moved on: an area it left hands over what it held where this step ended.
      if ( left.length ) crossing.areaExitPosition = clonePlainData(position, "areaExitPosition");
      add(crossing.areaEntries, areas.entered(documents.token, step));
      // How far the step moved in each area answering moving in it (Spike Growth); a teleport moves through none.
      for ( const {region, feet} of (movementKind === MOVEMENT_KINDS.TELEPORT) ? [] : areas.moved?.(documents.token, step) ?? [] ) {
        crossing.areaMoves[region.id] = (crossing.areaMoves[region.id] ?? 0) + feet;
      }
      crossing.auraSweeps.push(...(areas.swept?.(documents.token, step) ?? [])
        .map(({region, tokens, event}) => ({regionId: region.id, tokenIds: tokens.map(token => token.id), event})));
      // Its own areas this step carries across a creature they bar end once it commits (Antilife Shell).
      add(crossing.areaPresses, (areas.pressed?.(documents.token, step) ?? []).map(region => ({region})));
      Object.assign(crossing, {airborne: position.airborne, airborneAt: position.airborne ? {x: position.x, y: position.y} : null});
      previous = position;
    }
    return crossing;
  }

  function sentByPlayer(userId) {
    const sender = userDirectory().find(user => user.id === userId);
    return Boolean(sender) && !sender.isGM;
  }

  function movingActor(approval) {
    return game?.scenes?.get?.(approval.sceneRef?.id)?.tokens?.get?.(approval.tokenRef?.id)?.actor ?? null;
  }

  /** The newest Action, not counting the windows a move's own steps open for reactions (a `host` with no intent). */
  function lastActionId() {
    return [...(actionCoordinator?.records?.values() ?? [])].findLast(entry => !entry.host || entry.intentId)?.resolutionId ?? null;
  }

  /**
   * What Foundry's undo (Ctrl+Z, method "undo") takes back: the last move of this Token, made by the same user and ending
   * where it stands now, from the operation that set out where the undo returns to (a move held at checkpoints is one
   * operation a step). Null when it is any other move.
   */
  function undoneMove(intent, userId) {
    if ( intent.foundry?.method !== "undo" ) return null;
    const token = normalizeEntityRef(intent.tokenRef);
    const record = [...approvedMovements.values()].findLast(entry => !entry.undoes && (normalizeEntityRef(entry.approval.tokenRef) === token)
      && entry.operations.some(operation => !operation.undone));
    const standing = record?.operations.filter(operation => !operation.undone) ?? [];
    if ( !record?.committed || record.paymentFailure || record.reactionPending || (record.initiatorUserId !== userId)
      || !samePlace(standing.at(-1).intent.destination, intent.origin) ) return null;
    const from = standing.findIndex(operation => samePlace(operation.intent.origin, intent.destination));
    return from < 0 ? null : {record, operations: standing.slice(from)};
  }

  /**
   * A Player takes back only their own last move, before anything answered it and if it took no other creature along (that
   * one would stay, moved for free); the GM's undo is never refused here.
   */
  async function refusedUndo(intent, userId, undoes=undoneMove(intent, userId)) {
    if ( (intent.foundry?.method !== "undo") || !sentByPlayer(userId) ) return null;
    const {record, operations=[]} = undoes ?? {};
    const answered = !record || (await tookAlong?.(normalizeEntityRef(record.approval.tokenRef), record.movementId))
      || record.usedReactionTriggerIds.length || operations.some(operation => Object.keys(operation.areaMoves).length
      || [operation.areaEntries, operation.areaExits, operation.areaPresses, operation.auraSweeps].some(areas => areas.length));
    // Outside an encounter the party's Actions and turns say nothing about this move.
    const actor = record && movingActor(record.approval);
    const passed = actor && movementTracked(actor) && ((record.turn !== encounterTurnKey(actor, {game})) || (record.lastActionId !== lastActionId()));
    return (answered || passed) ? rejectedContinuation(intent, "That move can no longer be undone.") : null;
  }

  /** Gives back what the undone operations paid, once, and only in the turn they were paid in (a new turn refills it all). */
  async function refundMove({record, operations}, actor) {
    const feet = operations.reduce((sum, operation) => sum + (operation.undone ? 0 : operation.paidFeet), 0);
    for ( const operation of operations ) operation.undone = true;
    if ( !(feet > 0) || !movementTracked(actor) || (record.turn !== encounterTurnKey(actor, {game})) ) return;
    const spent = Math.max((Number(actor.system.resources.movement.spent) || 0) - feet, 0);
    if ( !(await commitActorResourceMutationPlan(actor, {ok: true, updates: {"system.resources.movement.spent": spent}}, {persistencePort})) ) {
      throw new Error("The undone move's movement could not be given back.");
    }
  }

  async function applyMovementCompletion(completion, {senderUserId=null, tokenDocument=null, sourcePosition=null}={}) {
    const key = recordKey(completion);
    const record = approvedMovements.get(key);
    if ( !record ) return failure(
      FOUNDRY_MOVEMENT_CODES.MOVEMENT_NOT_APPROVED,
      "No active-GM approval record exists for this completed movement.",
      {movementId: completion.movementId}
    );
    if ( record.initiatorUserId && senderUserId && (record.initiatorUserId !== senderUserId) ) return failure(
      MULTIPLAYER_AUTHORITY_CODES.WRONG_USER, "Movement completion came from a user who did not receive the approval.",
      {expectedUserId: record.initiatorUserId, senderUserId, movementId: completion.movementId});

    return serializeMovement(key, () => executeMovementCompletionCommit({key, record, completion, tokenDocument, sourcePosition}));
  }

  async function verifyMovementCompletion({record, completion, tokenDocument=null, sourcePosition=null}) {
    const documents = await resolveMovementCompletionDocuments({completion, game, tokenDocument});
    if ( !documents.ok ) return documents;
    if ( approvedWithoutRoute(record.approval) ) return {ok: true, documents};

    const destination = currentTokenAnchor({
      tokenDocument: documents.token,
      scene: documents.scene,
      position: sourcePosition ?? documents.sourcePosition ?? null
    });
    if ( !destination.ok ) return destination;
    const expectedDestination = expectedMovementDestinationAnchor(record.approval);
    const partial = record.progress && completion.foundry?.progressStatus;
    if ( !partial && (!expectedDestination || !anchorsMatch(destination.anchor, expectedDestination, destination.topology)) ) {
      return failure(
        FOUNDRY_MOVEMENT_CODES.DESTINATION_MISMATCH,
        "Completed Token position does not match the approved movement destination.",
        {
          movementId: completion.movementId,
          expectedDestination,
          actualDestination: destination.anchor
        }
      );
    }
    const expectedState = expectedMovementDestinationState(record.approval);
    const mismatches = movementStateMismatches(sourcePosition ?? documents.sourcePosition, expectedState);
    if ( mismatches.length ) return failure(FOUNDRY_MOVEMENT_CODES.DESTINATION_MISMATCH,
      "Completed Token footprint state does not match the approved resize destination.",
      {movementId: completion.movementId, mismatches, expectedDestination: expectedState, actualDestination: documents.sourcePosition});
    return {ok: true, documents, destination};
  }

  function verifyCurrentAuthority(record, completion) {
    const authority = authorityFor(record.initiatorUserId, record.localCommitAllowed);
    if ( !authority.ok ) return {...authority, movementId: completion.movementId};
    if ( authority.userId !== localUserId ) return failure(MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      "Movement authority changed before the operation could be reconciled.", {movementId: completion.movementId});
    return {ok: true};
  }

  function reconcileMovementFacts({record, completion, verified}) {
    if ( !record.progress ) return {ok: true};
    const operation = record.operations.find(entry => entry.id === completion.movementId);
    if ( !operation || JSON.stringify(completion.foundry?.chain === undefined ? [] : completion.foundry.chain) !== JSON.stringify(operation.chain)
      || (operation.subpathId && completion.foundry?.subpathId !== operation.subpathId)
      || completion.waypoints.some(waypoint => waypoint.movementId != null && waypoint.movementId !== operation.id) ) {
      return failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_CONTINUATION_MISMATCH,
        "Observed movement does not match its approved operation and subpath.", {movementId: completion.movementId});
    }
    const observed = foundryMovementCompletionToMovementPath({
      completion,
      approval: operation.approval,
      originState: operation.approval.foundryOriginState,
      tokenDocument: verified.documents.token,
      scene: verified.documents.scene
    });
    if ( !observed.ok ) return {...observed, movementId: completion.movementId};
    const status = completion.foundry?.progressStatus ?? "completed";
    let reconciled;
    let count = null;
    try {
      if ( observed.path.topology !== record.approval.path.topology ) throw new Error("Observed topology differs from approval.");
      count = completedMovementPrefix(record.progress, observed.path, operation.baseTransitionCount);
      // Identity and ordered route must match before classifying history. A strictly
      // older prefix cannot change facts/payment and may arrive against a newer source.
      if ( count < record.progress.completedTransitionCount ) return {ok: true, duplicate: true, stale: true};
      // Held for what its last step met, which moved the Token itself (an area pushed it): that ends the move as it closes.
      if ( record.reactionPending && (status === "interrupted") && (count === record.progress.completedTransitionCount) ) {
        return {ok: true, duplicate: true, stale: true};
      }
      // Ended already where it met that, and moved by it since: a creature a web holds in the air falls.
      if ( (record.progress.status === "interrupted") && (status === "interrupted") && (count === record.progress.completedTransitionCount) ) {
        return {ok: true, duplicate: true};
      }
      if ( !sameMovementFootprint(verified.destination.footprint, record.progress.approvedFootprints[count]) ) {
        throw new Error("Observed source footprint differs from the completed prefix.");
      }
      if ( count === record.progress.completedTransitionCount && record.progress.status === "paused" && status === "moving" ) {
        return {ok: true, duplicate: true, stale: true};
      }
      if ( count === record.progress.completedTransitionCount && ["interrupted", "completed"].includes(record.progress.status) ) {
        return {ok: true, duplicate: true};
      }
      const provenance = {source: "foundry-v14", lifecycle: completion.metadata?.foundryLifecycle ?? "moveToken",
        timing: status === "completed" ? "completion-reconciled" : "prefix-reconciled", finished: status === "completed"};
      if ( status !== "completed" || operation.chain.length ) Object.assign(provenance, {
        operationId: operation.id, chain: operation.chain, subpathId: operation.subpathId,
        split: completion.foundry?.split === true, state: completion.foundry?.state ?? null
      });
      reconciled = advanceMovementProgress(record.progress, {
        completedTransitionCount: count,
        actualFootprint: verified.destination.footprint,
        status,
        provenance,
        ...(status === "interrupted" ? {interruption: {
          reason: completion.foundry?.constrained ? "foundry-constrained" : "foundry-stopped",
          source: "foundry-v14", resumable: false
        }} : {})
      });
      operation.observedTransitionCount = count;
    } catch (error) {
      return failure(status === "completed" ? FOUNDRY_MOVEMENT_CODES.COMPLETION_ROUTE_MISMATCH
        : FOUNDRY_MOVEMENT_CODES.MOVEMENT_PREFIX_MISMATCH, error.message, {
        movementId: completion.movementId,
        observation: {
          lifecycle: completion.metadata?.foundryLifecycle ?? null,
          operationId: operation.id, rootMovementId: record.movementId,
          chain: operation.chain, subpathId: operation.subpathId,
          state: completion.foundry?.state ?? null, status,
          observedTransitionCount: count,
          authoritativeTransitionCount: record.progress.completedTransitionCount,
          observedAnchors: observed.path.anchors,
          observedSourceFootprint: verified.destination.footprint,
          expectedFootprint: count === null ? null : record.progress.approvedFootprints[count],
          authoritativeActualFootprint: record.progress.actualFootprint
        }
      });
    }
    // Facts describe verified locomotion independently of payment success. Store the new
    // prefix before notifying consumers so reentrant or retried delivery cannot re-emit it.
    record.progress = reconciled.progress;
    const boundary = operation.approval.reactionBoundary;
    if ( boundary && count === boundary.transitionIndex + 1 && !["completed", "interrupted"].includes(status) ) {
      record.reactionPending ??= clonePlainData(boundary);
    }
    record.semanticEvents.push(...clonePlainData(reconciled.events, "movementEvents"));
    for ( const event of reconciled.events ) {
      try {
        // `settled`: once this move is paid for, for a consumer writing the mover's movement itself (a ram).
        onAutomationEvent?.(clonePlainData(event, "movementEvent"), {settled: () => serializeMovement(record.key, async () => {})});
      } catch (error) {
        const deliveryError = failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_EVENT_DELIVERY_FAILED,
          error?.message ?? String(error), {movementId: completion.movementId, eventId: event.id});
        record.eventDeliveryErrors.push(deliveryError);
        pushBounded(errors, deliveryError, duplicateCacheLimit);
        logger?.error?.("Wild Path | Movement event consumer failed", deliveryError);
      }
    }
    return {ok: true, duplicate: reconciled.duplicate};
  }

  async function executeMovementCompletionCommit({key, record, completion, tokenDocument=null, sourcePosition=null}) {
    const authority = verifyCurrentAuthority(record, completion);
    if ( !authority.ok ) return authority;
    let documents;
    let duplicate = false;
    if ( tokenDocument ) {
      const verified = await verifyMovementCompletion({record, completion, tokenDocument, sourcePosition});
      if ( !verified.ok ) return {...verified, movementId: completion.movementId};
      documents = verified.documents;
      const currentAuthority = verifyCurrentAuthority(record, completion);
      if ( !currentAuthority.ok ) return currentAuthority;
      if ( record.approval.actorRef?.uuid && documents.actor?.uuid !== record.approval.actorRef.uuid ) {
        return failure(FOUNDRY_MOVEMENT_CODES.ACTOR_NOT_FOUND, "The approved Token Actor association changed.", {movementId: completion.movementId});
      }
      const facts = reconcileMovementFacts({record, completion, verified});
      if ( !facts.ok ) return facts;
      if ( facts.stale ) return {ok: true, code: FOUNDRY_MOVEMENT_CODES.MOVEMENT_ALREADY_COMMITTED,
        movementId: completion.movementId, duplicate: true, stale: true, committed: false, progress: progressSnapshot(record)};
      duplicate = facts.duplicate === true;
    } else {
      // Socket messages can retry a debt already proved locally, never authorize a prefix.
      if ( !record.progress || record.progress.status === "pending" ) return failure(
        FOUNDRY_MOVEMENT_CODES.MOVEMENT_PROGRESS_UNVERIFIED,
        "Payment requires a locally verified movement prefix before a retry can be requested.", {movementId: completion.movementId});
      documents = await resolveMovementCompletionDocuments({completion, game});
      if ( !documents.ok ) return {...documents, movementId: completion.movementId};
      if ( documents.actor?.uuid !== record.approval.actorRef?.uuid ) return failure(
        FOUNDRY_MOVEMENT_CODES.ACTOR_NOT_FOUND, "The approved Token Actor association changed.", {movementId: completion.movementId});
      duplicate = true;
    }
    const paymentAuthority = verifyCurrentAuthority(record, completion);
    if ( !paymentAuthority.ok ) return paymentAuthority;
    let delta = {amount: 0, cumulativeCost: 0};
    try {
      if ( record.progress ) delta = movementPaymentDelta(record.progress, record.paidMovementCost);
    } catch (error) {
      return failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_PAYMENT_MISMATCH, error.message, {movementId: completion.movementId});
    }
    const payment = record.progress ? movementPaymentFromEvaluation({
      ...record.approval.evaluation,
      cost: {...record.approval.evaluation.cost, amount: delta.amount}
    }, {paid: record.paidMovementCost}) : record.committed ? null : record.approval.payment;
    const paymentPlan = createMovementPaymentPlan({movementId: record.movementId, payment});
    paymentPlan.id += `:prefix:${record.progress?.completedTransitionCount ?? 0}`;
    let mutationPlan = null;
    let paymentFailure = null;
    // Outside an encounter a move is not paid for: movement is not tracked.
    if ( paymentPlan.resources.length && movementTracked(documents.actor) ) {
      mutationPlan = createActorResourceMutationPlan(documents.actor.system, paymentPlan);
      if ( !mutationPlan.ok ) paymentFailure = failure(
        mutationPlan.code ?? RESOURCE_RESOLUTION_CODES.COMMIT_FAILED, mutationPlan.reason, {movementId: completion.movementId});
      else {
        try {
          if ( await commitActorResourceMutationPlan(documents.actor, mutationPlan, {persistencePort}) !== true ) {
            paymentFailure = failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_COMMIT_FAILED,
              "Movement resource mutation could not be committed.", {movementId: completion.movementId});
          }
        } catch (error) {
          paymentFailure = failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_COMMIT_FAILED, error?.message ?? String(error), {movementId: completion.movementId});
        }
      }
    }
    if ( paymentFailure ) {
      record.paymentFailure = clonePlainData(paymentFailure);
      return {...paymentFailure, paymentPlan, mutationPlan, progress: progressSnapshot(record)};
    }
    if ( mutationPlan ) {
      const operation = record.operations.find(entry => entry.id === completion.movementId) ?? record.operations[0];
      operation.paidFeet += paymentPlan.resources[0].amount;
    }
    record.paidMovementCost = delta.cumulativeCost;
    record.paidTransitionCount = record.progress?.completedTransitionCount ?? 0;
    record.paymentFailure = null;
    const alreadyCommitted = record.committed;
    record.committed = !record.progress || ["completed", "interrupted"].includes(record.progress.status);
    const result = {
      ok: true,
      code: (duplicate || alreadyCommitted) && !delta.amount ? FOUNDRY_MOVEMENT_CODES.MOVEMENT_ALREADY_COMMITTED : FOUNDRY_MOVEMENT_CODES.OK,
      movementId: completion.movementId,
      rootMovementId: record.movementId,
      duplicate: (duplicate || alreadyCommitted) && !delta.amount,
      committed: !((duplicate || alreadyCommitted) && !delta.amount),
      spent: paymentPlan.resources.length > 0,
      paymentPlan,
      mutationPlan,
      progress: progressSnapshot(record)
    };
    record.commit = clonePlainData(result);
    if ( record.committed ) committedMovements.add(key, result);
    if ( record.committed && !alreadyCommitted && record.undoes ) await refundMove(record.undoes, documents.actor);
    return result;
  }

  async function retryMovementPayment(completion, senderUserId) {
    const result = await applyMovementCompletion(completion, {senderUserId});
    const pressedAreas = result.ok ? await dispatchMovementReactions(approvedMovements.get(recordKey(completion))) : [];
    return pressedAreas.length ? {...result, pressedAreas} : result;
  }

  /** Resolves each committed step's areas and reactions once; returns the labels of the areas its steps pressed and ended. */
  async function dispatchMovementReactions(record) {
    const pressed = [];
    if ( !actionCoordinator || record.paymentFailure || record.paidTransitionCount !== record.progress?.completedTransitionCount ) return pressed;
    for ( const event of record.semanticEvents ) {
      if ( event.type !== "movement.transition" || record.handledReactionEventIds.includes(event.id) ) continue;
      const operation = record.operations.find(entry => !entry.inPlace && (entry.baseTransitionCount === event.data.transitionIndex));
      record.handledReactionEventIds.push(event.id);
      if ( operation ) pressed.push(...await resolvePassedAreas(operation));
      // Only after-step subscriptions and entered areas pause here; before-step reactions resolved in the approval.
      if ( !operation?.afterStepReactions && !operation?.areaEntries?.length ) continue;
      const boundary = movementReactionBoundary(record.progress, operation.id, event.data.transitionIndex);
      const terminal = ["completed", "interrupted"].includes(record.progress.status);
      if ( !terminal ) record.reactionPending = boundary;
      if ( operation.areaEntries?.length ) {
        // A voluntary move stops where a lasting area affected the mover; the rest of the move stays unspent.
        const stoppedBy = await resolveAreaCrossings(operation, operation.areaEntries, "area.entered");
        await resolveAreaCrossings(operation, operation.areaPasses, "area.exited", {}, operation.areaExitPosition);
        const stop = stoppedBy && ((record.approval.path?.movementKind ?? "voluntary") === "voluntary");
        await closeMovementReaction(record, boundary, {status: stop ? "cancelled" : "completed", metadata: {}},
          stop ? {reason: "entered-area", stoppedBy} : {});
        continue;
      }
      const supplied = suppliedFor(operation.intent, await movementDocuments(operation.intent), "movement", clonePlainData(event));
      // Those to movement as they were when the step was approved; those to what answers it, as they are now.
      const approved = new Set(operation.reactionTriggers.map(trigger => trigger.id));
      const services = {...supplied, reactions: {...supplied.reactions,
        triggers: [...operation.reactionTriggers, ...listed(supplied.reactions?.triggers, {event}).filter(trigger => !approved.has(trigger.id))],
        usedTriggerIds: [...(supplied.reactions?.usedTriggerIds ?? []), ...record.usedReactionTriggerIds]}};
      const hosted = await actionCoordinator.resolveTriggeredEvent({event: clonePlainData(event), services,
        options: {persistencePort, targetActors: services.targetActors},
        onComplete: ({state}) => closeMovementReaction(record, boundary, state)
      });
      if ( !hosted.ok && !hosted.state ) {
        failAndNotify(hosted);
        await closeMovementReaction(record, boundary, {status: "failed", metadata: {}});
      }
    }
    // Moving inside its own space (a change of height alone) told no transition: what it entered or left answers once it is done.
    for ( const inPlace of record.operations.filter(entry => entry.inPlace && !entry.answered && (entry.observedTransitionCount !== null)) ) {
      inPlace.answered = true;
      pressed.push(...await resolvePassedAreas(inPlace));
      await resolveAreaCrossings(inPlace, inPlace.areaEntries, "area.entered");
    }
    await landStoppedJump(record);
    return pressed;
  }

  /** What a step did with lasting areas before it entered any; returns those of the mover it ended (resolveAreaPresses). */
  async function resolvePassedAreas(operation) {
    // Leaving an area never holds the mover; it applies before any area this step enters.
    if ( operation.areaExits.length ) await resolveAreaCrossings(operation, operation.areaExits, "area.exited", {}, operation.areaExitPosition);
    const pressed = operation.areaPresses.length ? await resolveAreaPresses(operation) : [];
    if ( operation.auraSweeps.length ) await resolveAuraSweeps(operation);
    // Moving in an area acts once per step, never holding the mover, before any area the step enters.
    if ( Object.keys(operation.areaMoves).length ) {
      await resolveAreaCrossings(operation, Object.keys(operation.areaMoves), "area.moved", operation.areaMoves);
    }
    return pressed;
  }

  /** A jump stopped in the air comes down where it stopped: it enters what lies on the ground there, once. */
  async function landStoppedJump(record) {
    const last = record.operations.findLast(entry => entry.observedTransitionCount === record.progress.completedTransitionCount);
    if ( (record.progress.status !== "interrupted") || !last?.airborneAt ) return;
    const at = last.airborneAt;
    last.airborneAt = null;
    const documents = await resolveMovementCompletionDocuments({completion: last.intent, game});
    // What moved it off meanwhile (a push) was a move of its own, into what lies where it took it.
    if ( !documents.ok ) return;
    const {x, y} = documents.token.toObject(true);
    if ( (x !== at.x) || (y !== at.y) ) return;
    const position = {...last.intent.origin, ...at, airborne: false};
    const entered = areas.entered(documents.token, {previous: {...position, airborne: true}, position}).map(({region}) => region.id);
    last.areaEntries = [...last.areaEntries, ...entered];
    await resolveAreaCrossings(last, entered, "area.entered");
  }

  /**
   * Applies each lasting area the step entered (or left, or moved in: `feet` by Region id); returns the name of the first
   * that affected the mover. `position`: where the step ended, for leaving (the areas adapter's release).
   */
  async function resolveAreaCrossings(operation, regionIds, event, feet={}, position=null) {
    const documents = await resolveMovementCompletionDocuments({completion: operation.intent, game});
    if ( !documents.ok ) return null;
    let stoppedBy = null;
    for ( const regionId of regionIds ) {
      const region = documents.scene.regions?.get?.(regionId);
      const flag = region?.flags?.wildpath?.area;
      if ( !flag ) continue;
      try {
        const results = await areas.apply(region, flag, documents.token, event, {feet: feet[regionId] ?? 0, position});
        if ( results.length ) stoppedBy ??= flag.label;
      } catch (error) {
        logger?.error?.(`Wild Path | A lasting area failed on ${event}`, error);
      }
    }
    return stoppedBy;
  }

  /**
   * The mover's aura entered (or left) these creatures on this step; each is affected as if it had walked in (or out), and
   * a trigger waiting for its anchor's step (`mover: "anchor"`) answers too (`swept`).
   */
  async function resolveAuraSweeps(operation) {
    const documents = await resolveMovementCompletionDocuments({completion: operation.intent, game});
    if ( !documents.ok ) return;
    for ( const {regionId, tokenIds, event="area.entered"} of operation.auraSweeps ) {
      const region = documents.scene.regions?.get?.(regionId);
      const flag = region?.flags?.wildpath?.area;
      for ( const token of tokenIds.map(id => documents.scene.tokens?.get?.(id)).filter(Boolean) ) {
        if ( !flag ) break;
        try { await areas.apply(region, flag, token, event, {swept: true}); }
        catch (error) { logger?.error?.(`Wild Path | An aura failed on ${event}`, error); }
      }
    }
  }

  /** The step pressed these areas of the mover across a creature they bar: each ends before anything it would sweep. */
  async function resolveAreaPresses(operation) {
    const ended = [];
    const documents = await resolveMovementCompletionDocuments({completion: operation.intent, game});
    if ( !documents.ok ) return ended;
    for ( const region of operation.areaPresses.map(id => documents.scene.regions?.get?.(id)).filter(Boolean) ) {
      const flag = region.flags?.wildpath?.area;
      try { await areas.press(region); if ( flag ) ended.push(String(flag.label ?? "")); }
      catch (error) { logger?.error?.("Wild Path | A pressed area failed to end", error); }
    }
    return ended;
  }

  function notifyAreaStop(payload) {
    if ( (payload?.directive === "cancel-parent") && payload.stoppedBy ) notify?.({type: "movementStoppedByArea", area: payload.stoppedBy});
  }

  async function closeMovementReaction(record, boundary, state, {reason: stopReason=null, stoppedBy=null}={}) {
    const result = await serializeMovement(record.key, async () => {
      const authority = verifyCurrentAuthority(record, {movementId: record.movementId});
      if ( !authority.ok ) return authority;
      for ( const window of state.metadata.reactionWindows ?? [] ) {
        for ( const candidate of window.candidates ) {
          if ( window.resolvedCandidateIds.includes(candidate.id) && !record.usedReactionTriggerIds.includes(candidate.triggerId) ) {
            record.usedReactionTriggerIds.push(candidate.triggerId);
          }
        }
      }
      if ( ["completed", "interrupted"].includes(record.progress.status) ) return {ok: true, ignored: true};
      if ( record.reactionPending?.eventId !== boundary.eventId
        || record.progress.completedTransitionCount !== boundary.transitionIndex + 1 ) return failure(
        "MOVEMENT_BOUNDARY_MISMATCH", "Reaction completion does not match the verified movement boundary.");
      let cancelled = state.status !== "completed";
      let reason = cancelled ? (stopReason ?? "reaction-parent-cancelled") : null;
      if ( !cancelled ) {
        let validation;
        try { validation = await revalidateRemainingMovement(record); }
        catch (error) { validation = failure("MOVEMENT_SUFFIX_INVALID", error.message); }
        cancelled = !validation.ok;
        reason = validation.reason ?? "movement-suffix-invalid";
      }
      // Recheck after asynchronous reconstruction; an old GM cannot release locomotion.
      const currentAuthority = verifyCurrentAuthority(record, {movementId: record.movementId});
      if ( !currentAuthority.ok ) return currentAuthority;
      if ( cancelled ) interruptMovement(record, {reason, eventId: boundary.eventId});
      record.reactionPending = null;
      return {ok: true, payload: {boundary, directive: cancelled ? "cancel-parent" : "continue",
        ...(cancelled && stoppedBy ? {stoppedBy} : {})}};
    });
    if ( !result.ok || result.ignored ) return result;
    if ( record.initiatorUserId === localUserId ) {
      notifyAreaStop(result.payload);
      return reactionPauseAdapter?.release(result.payload);
    }
    return send(MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_CONTINUATION, record.initiatorUserId, movementResolutionId(boundary.operationId),
      result.payload);
  }

  function interruptMovement(record, {reason, eventId}) {
    const stopped = advanceMovementProgress(record.progress, {
      completedTransitionCount: record.progress.completedTransitionCount,
      actualFootprint: record.progress.actualFootprint, status: "interrupted",
      provenance: {source: "reaction-resolution", eventId},
      interruption: {reason, source: "reaction-resolution", resumable: false}
    });
    record.progress = stopped.progress;
    record.semanticEvents.push(...clonePlainData(stopped.events));
    for ( const event of stopped.events ) {
      try { onAutomationEvent?.(clonePlainData(event)); }
      catch (error) { record.eventDeliveryErrors.push({eventId: event.id, reason: error.message}); }
    }
    record.committed = true;
  }

  function listed(triggers, context) { return ((typeof triggers === "function") ? triggers(context) : triggers) ?? []; }

  /** The Scene and the moving Token, which the provider reads: native intents name them by entity refs it can't resolve. */
  async function movementDocuments(intent) {
    try { return await resolveMovementCompletionDocuments({completion: intent, game}); }
    catch (error) { return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, error?.message ?? String(error)); }
  }

  function suppliedFor(intent, documents, resolutionKind, event=null) {
    return reactionServices({intent, resolutionKind, ...(event ? {event} : {}), ...(documents.ok ? {scene: documents.scene, token: documents.token} : {})}) ?? {};
  }

  async function movementReactionServices(intent) {
    const documents = await movementDocuments(intent);
    // Only those to movement, asked at every step; the rest once one of them answers it (resolveBeforeStepReactions).
    const services = suppliedFor(intent, documents, "step");
    return {documents, services, triggers: listed(services.reactions?.triggers, {intent})};
  }

  /**
   * Before-step reactions (`movement.transition-proposed`). Foundry 14.369 re-enters `_preUpdateMovement` once
   * per checkpoint segment, before that segment plays, and holds the Token while its approval is pending; so
   * this step's reactions resolve here and the step is approved only after them. A reaction that does not
   * complete, or one that displaces the mover, stops the movement before the step.
   */
  async function resolveBeforeStepReactions(step) {
    const mover = step.documents.token.uuid ?? step.documents.token.id;
    let held = false;
    // Somebody is about to be asked. False when they already are: a key pressed again meanwhile makes the same step once more.
    const hold = () => {
      const waiting = awaitingAnswer.has(mover);
      if ( waiting && (step.approval.path.movementKind === MOVEMENT_KINDS.VOLUNTARY) ) return false;
      held = !waiting;
      awaitingAnswer.add(mover);
      return true;
    };
    try { return await askBeforeStepReactions(step, hold); }
    finally { if ( held ) awaitingAnswer.delete(mover); }
  }

  async function askBeforeStepReactions({approval, intent, documents, supplied, triggers, progress, transitionIndex, usedTriggerIds,
    reauthorize=null}, hold) {
    const eventId = movementEventId(progress, `transition-proposed:${transitionIndex}`);
    const [previous, proposed] = approval.evaluation.footprints;
    const prepare = () => beforeStepReaction({game, scene: documents.scene, token: documents.token, supplied, eventId,
      movement: {movementId: progress.movementId, movementKind: approval.path.movementKind, movementMode: approval.path.movementMode},
      step: {transitionIndex, previous, proposed, transition: approval.evaluation.transitions[0],
        cumulativeCost: progress.cumulativeCost ?? 0}});
    let prepared = prepare();
    // Someone answers this step: what may answer that reaction in turn (Shield on an Opportunity Attack) is needed too.
    const {context={}} = supplied.reactions ?? {};
    if ( collectTriggeredAutomations({triggers, event: prepared.event,
      context: (typeof context === "function") ? context({event: prepared.event}) : context}).matches.length ) {
      if ( !hold() ) return {ok: false, eventId, usedTriggerIds: [], reason: "The creature's last move still waits for an answer."};
      supplied = suppliedFor(intent, documents, "movement");
      triggers = listed(supplied.reactions?.triggers, {intent});
      prepared = prepare();
    }
    const services = {...prepared.services, reactions: {...prepared.services.reactions, triggers,
      usedTriggerIds: [...(supplied.reactions?.usedTriggerIds ?? []), ...usedTriggerIds]}};
    let finish;
    let timer = null;
    let unanswered = false;
    const finished = new Promise(resolve => { finish = resolve; });
    // Counted from before the host asks: it returns only once this client's own prompts (a GM's monster's) are answered.
    const timeUp = new Promise(resolve => {
      timer = globalThis.setTimeout(() => {
        unanswered = true;
        resolve({ok: false, state: {status: "failed"}});
        // Its prompts close where they are open, and a late answer changes nothing.
        void actionCoordinator.cancelResolution(eventHostId(prepared.event.id), {
          code: MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_UNANSWERED, reason: "Nobody answered in time."});
      }, REACTION_APPROVAL_TIMEOUT_MS);
    });
    let state;
    try {
      const hosted = await Promise.race([timeUp, actionCoordinator.resolveTriggeredEvent({event: prepared.event, services,
        options: {persistencePort, targetActors: services.targetActors}, onComplete: ({state: ended}) => finish(ended)})]);
      // Without a GM nobody can run the reactions: the step waits for one, and nothing "stopped" it.
      if ( hosted.code === MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY ) return {ok: false, eventId, usedTriggerIds: [],
        reason: MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE};
      // A terminal host has already called onComplete; a failure short of terminal never will.
      const terminal = ["completed", "failed", "cancelled"].includes(hosted.state?.status);
      state = (hosted.duplicate || (!hosted.ok && !terminal)) ? (hosted.state ?? {status: "failed"})
        : await Promise.race([finished, timeUp.then(({state: ended}) => ended)]);
    } finally { globalThis.clearTimeout(timer); }
    const used = (state.metadata?.reactionWindows ?? []).flatMap(window => window.candidates
      .filter(candidate => window.resolvedCandidateIds.includes(candidate.id)).map(candidate => candidate.triggerId));
    if ( state.status !== "completed" ) return {ok: false, eventId, usedTriggerIds: used,
      reason: unanswered ? MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_UNANSWERED : "A reaction stopped the movement."};
    const current = currentTokenAnchor({tokenDocument: documents.token, scene: documents.scene,
      position: documents.token.toObject(true)});
    if ( !current.ok || !sameMovementFootprint(current.footprint, previous) ) return {ok: false, eventId, usedTriggerIds: used,
      reason: "The moving Token was displaced during a reaction."};
    // What the reactions did to the mover (Speed 0, movement spent, a condition) counts: the rest of the route is
    // authorized again, as it now stands.
    const again = reauthorize ? await reauthorize() : null;
    if ( again && !again.approved ) return {ok: false, eventId, usedTriggerIds: used,
      reason: again.reason ?? "A reaction stopped the movement."};
    return {ok: true, eventId, usedTriggerIds: used};
  }

  async function revalidateRemainingMovement(record) {
    const operation = record.operations.at(-1);
    const documents = await resolveMovementCompletionDocuments({completion: operation.intent, game});
    if ( !documents.ok ) return documents;
    const current = currentTokenAnchor({tokenDocument: documents.token, scene: documents.scene,
      position: documents.token.toObject(true)});
    if ( !current.ok || !sameMovementFootprint(current.footprint, record.progress.actualFootprint)
      || documents.actor.uuid !== record.approval.actorRef.uuid ) return failure(
      "MOVEMENT_SUFFIX_INVALID", "The moving Token footprint or Actor association changed during the reaction.");
    const complete = getCompleteFoundryMovementWaypoints({intent: operation.intent,
      tokenDocument: documents.token, origin: operation.intent.origin});
    if ( !complete.ok ) return complete;
    const remaining = [];
    let index = operation.baseTransitionCount;
    for ( const point of complete.waypoints ) {
      const position = currentTokenAnchor({tokenDocument: documents.token, scene: documents.scene, position: point});
      if ( !position.ok ) return position;
      const {anchors, levels} = record.progress.approvedPath;
      if ( !anchorsMatch(position.anchor, anchors[index], record.approval.path.topology)
        || (levels && (position.footprint.levels?.bottom !== levels[index]?.bottom)) ) index++;
      if ( index > record.progress.completedTransitionCount ) remaining.push(point);
    }
    const intent = {...operation.intent, origin: documents.token.toObject(true), waypoints: remaining,
      movementKind: record.approval.path.movementKind, movementMode: record.approval.path.movementMode};
    const approval = await authorizeMovement({intent, game, measurementMode: record.progress.measurementMode, diagonals: diagonalsWalked(record)});
    const start = record.progress.completedTransitionCount;
    if ( !approval.approved || completedMovementPrefix(record.progress, approval.path, start) !== record.progress.approvedTransitions.length
      || !approval.evaluation.footprints.every((footprint, i) => sameMovementFootprint(footprint, record.progress.approvedFootprints[start + i]))
      || JSON.stringify(approval.evaluation.transitions.map(step => step.cost)) !== JSON.stringify(record.progress.approvedTransitions.slice(start).map(step => step.cost)) ) {
      return failure("MOVEMENT_SUFFIX_INVALID", approval.reason ?? "The original movement suffix is no longer valid.");
    }
    return {ok: true};
  }

  function recordKey(value) {
    const key = movementKey(value);
    return operationRoots.get(key) ?? key;
  }

  function rejectedContinuation(intent, reason) {
    return {ok: true, approved: false, code: FOUNDRY_MOVEMENT_CODES.MOVEMENT_CONTINUATION_MISMATCH,
      reason, movementId: intent.movementId, resolutionId: intent.resolutionId};
  }

  async function serializeMovement(key, run) {
    const previous = inFlightMovementCommits.get(key) ?? Promise.resolve();
    const pending = previous.then(run, run);
    inFlightMovementCommits.set(key, pending);
    try { return await pending; }
    finally { if ( inFlightMovementCommits.get(key) === pending ) inFlightMovementCommits.delete(key); }
  }

  function progressSnapshot(record) {
    const progress = record.progress;
    if ( !progress ) return null;
    return clonePlainData({
      movementId: record.movementId,
      operationIds: record.operations.map(operation => operation.id),
      approvedTransitionCount: progress.approvedTransitions.length,
      completedTransitionCount: progress.completedTransitionCount,
      remainingTransitionCount: progress.approvedTransitions.length - progress.completedTransitionCount,
      actualDestination: {anchor: progress.actualFootprint.anchor, footprint: progress.actualFootprint},
      status: progress.status,
      cumulativeMovementCost: progress.cumulativeCost,
      committedMovementCost: record.paidMovementCost,
      paidTransitionCount: record.paidTransitionCount,
      measurementMode: progress.measurementMode,
      paymentFailure: record.paymentFailure
    });
  }

  function createPendingApproval({intent, authorityUserId, timeoutMs=approvalTimeoutMs}) {
    const pending = {intent, authorityUserId};
    let timer = null;
    const notice = onOwnWaiting ? globalThis.setTimeout(() => { if ( !actionCoordinator?.isAsked?.() ) onOwnWaiting(); }, REACTION_NOTICE_MS) : null;
    pending.promise = new Promise(done => { pending.resolve = approval => { [timer, notice].forEach(id => globalThis.clearTimeout(id)); done(approval); }; });
    if ( Number(timeoutMs) > 0 ) timer = globalThis.setTimeout(() => {
      pendingApprovals.delete(intent.resolutionId);
      pending.resolve(failAndNotify(failure(MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE,
        "Timed out waiting for active-GM movement approval.", {movementId: intent.movementId})));
    }, Number(timeoutMs));
    return pending;
  }

  /** `value` as sent by `userId` unless it names its own sender. */
  function fromUser(value, userId) {
    return {...value, sourceUserId: value.sourceUserId ?? userId};
  }

  /** Sends the mover's client its `approval` or its `result`. */
  async function sendToMover(messageType, recipientUserId, payload) {
    const answer = payload.approval ?? payload.result;
    const sent = await send(messageType, recipientUserId, answer.resolutionId ?? movementResolutionId(answer.movementId), payload);
    return sent.ok ? {ok: answer.ok !== false, code: payload.result?.code ?? MULTIPLAYER_AUTHORITY_CODES.OK, ...payload, sent} : sent;
  }

  function failAndNotify(result) {
    const failureResult = clonePlainData(result, "movementFailure");
    pushBounded(errors, {type: "movementFailure", error: failureResult}, duplicateCacheLimit);
    notify?.({type: "movementFailure", error: failureResult});
    return failureResult;
  }

  function notifyApproval(approval) {
    if ( approval?.approved !== false ) return;
    const notification = {
      type: MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_APPROVAL,
      error: {
        code: approval.code ?? FOUNDRY_MOVEMENT_CODES.MOVEMENT_REJECTED,
        reason: approval.reason ?? "Movement was rejected.",
        movementId: approval.movementId
      },
      approval
    };
    pushBounded(errors, notification, duplicateCacheLimit);
    notify?.(notification);
  }
}

/* -------------------------------------------- */

/** The diagonal steps behind the part of its route `record` has walked, for a Scene whose rule for them alternates; else null. */
const diagonalsWalked = record => record.progress.approvedTransitions[record.progress.completedTransitionCount - 1]?.diagonals ?? null;

function isMovementMessageType(type) {
  return [
    MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_INTENT,
    MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_APPROVAL,
    MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_COMMIT,
    MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_RESULT,
    MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_CONTINUATION
  ].includes(type);
}

/** Whether two Token positions are the same spot at the same height. */
function samePlace(left, right) {
  return ["x", "y", "elevation"].every(key => Number(left?.[key] ?? 0) === Number(right?.[key] ?? 0));
}

function anchorsMatch(left, right, topology) {
  if ( !left || !right ) return false;
  return fieldKey(left, topology) === fieldKey(right, topology);
}

function movementStateMismatches(actual, expected) {
  return ["x", "y", "elevation", "width", "height", "depth", "shape"]
    .filter(field => (expected?.[field] != null) && ((actual?.[field] == null) || (Number(actual[field]) !== Number(expected[field]))))
    .map(field => ({field, expected: expected[field], actual: actual?.[field] ?? null}));
}

function failure(code, reason=null, data={}) {
  return {
    ok: false,
    code,
    reason,
    ...clonePlainData(data, "movementFailure")
  };
}
