import {normalizeRollResponseValue, ROLL_TYPES} from "../helpers/rolls.mjs";
import {
  RESOLUTION_REQUEST_TYPES,
  RESOLUTION_STATE_STATUS,
  cancelResolutionState,
  createResolutionState,
  updateResolutionState
} from "../helpers/resolution-state.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  MULTIPLAYER_MESSAGE_TYPES,
  authorityDirectory,
  clonePlainData,
  commitAuthorityForUser,
  createBoundedIdCache,
  pushBounded,
  createResolutionSocketEnvelope,
  evaluateLocalCommitPermission,
  projectResolutionResultForCard,
  projectResolutionResultForDisclosure,
  recipientMatchesEnvelope,
  resolveRequestChooser,
  sanitizeActionIntentPayload,
  sanitizePendingRequestForTransport,
  sanitizeResolutionErrorDataForTransport,
  sanitizeResolutionResultForTransport,
  selectResolutionAuthority,
  sendResolutionEnvelope,
  validateResolutionSocketEnvelope
} from "../helpers/multiplayer-authority.mjs";
import {DISCLOSURE_CLASSIFICATIONS, DISCLOSURE_CODES, isPrivateDisclosure} from "../helpers/multiplayer-disclosure.mjs";
import {chatVisibilityForMode} from "../helpers/chat-card-view-model.mjs";
import {configurationDeclined} from "../helpers/action-configuration.mjs";
import {REACTION_WINDOW_STATUS} from "./reaction-resolver.mjs";
import {ROLL_CODES, ROLL_PROVENANCE_TYPES, ROLL_PROVIDER_OUTCOMES, ROLL_VISIBILITY, normalizeRollVisibility} from "../helpers/rolls.mjs";

const MAX_PROMPT_ATTEMPTS = 3;
/** How long another user may take to answer before the GM is told the Action waits on them (`onWaiting`). */
export const WAITING_NOTICE_MS = 20_000;
/** The same for a reaction, which holds up everybody at the table. */
export const REACTION_NOTICE_MS = 5_000;
const REPROMPT_CODES = new Set([ROLL_CODES.INVALID_MANUAL_RESULT, ROLL_CODES.INVALID_ROLL_RESULT]);
import {
  completeStagedReactionChildResolution,
  executeStagedActionResolution,
  planStagedActionResolution,
  resumeStagedActionResolution
} from "./action-pipeline-resolver.mjs";
import {CHOICE_COORDINATOR_CODES, createChoiceCoordinator} from "./choice-coordinator.mjs";
import {createTriggeredEventHost} from "./triggered-event-host.mjs";
import {executeRollRequest} from "./roll-provider-resolver.mjs";
import {normalizeArray, stringOrNull} from "../helpers/values.mjs";

/** What a prompt its user closed comes back as; the Action it was for ends. */
const PROMPT_CLOSED_CODES = new Set([CHOICE_COORDINATOR_CODES.PROMPT_CANCELLED, CHOICE_COORDINATOR_CODES.REQUIRED_REQUEST_CANCELLED]);

export function createMultiplayerActionCoordinator({
  userId=null,
  users=[],
  transport=null,
  promptPorts=[],
  rollProviders=[],
  rollContext={},
  actionIntentResolver=null,
  planResolution=planStagedActionResolution,
  resumeResolution=resumeStagedActionResolution,
  executeResolution=executeStagedActionResolution,
  completeChildResolution=completeStagedReactionChildResolution,
  allowLocalWithoutGM=false,
  allowGMRequestFallback=true,
  canCommitLocally=false,
  activeGMUserId=null,
  duplicateCacheLimit=200,
  logger=null,
  notify=null,
  publishResult=null,
  afterCompleted=null,
  afterChildCompleted=null,
  afterChildResumed=null,
  afterCancelled=null,
  onClientReady=null,
  onWaiting=null,
  onOwnWaiting=null,
  takeBack=null
}={}) {
  const localUserId = stringOrNull(userId ?? transport?.userId);
  const {activeGMId, userDirectory} = authorityDirectory(users, activeGMUserId);
  const sendEnvelope = envelope => sendResolutionEnvelope(transport, envelope);
  // Unfinished resolutions stay in `records`; a finished one is kept until it falls out of the bounded
  // result cache, which then releases its record (and the live Documents the record holds).
  const records = new Map();
  const reservedResolutionIds = createBoundedIdCache({limit: duplicateCacheLimit});
  // Those `runActionIntent` waits for, by resolution, with what lets it go on.
  const awaitedIntents = new Map();
  const completedResults = createBoundedIdCache({limit: duplicateCacheLimit, onEvict: id => records.delete(id)});
  const notifications = [];
  const errors = [];
  const initiatedAuthorities = createBoundedIdCache({limit: duplicateCacheLimit});
  // Actions this client declared to another authority and has heard no end of, and that authority's requests open here.
  const unfinishedIntents = new Set();
  const openRequests = new Set();
  const seenMessages = createBoundedIdCache({limit: duplicateCacheLimit});
  const seenIntents = createBoundedIdCache({limit: duplicateCacheLimit});

  const api = {
    userId: localUserId,
    records,
    completedResults,
    notifications,
    errors,
    async resolveTriggeredEvent({event, services={}, options={}, onComplete=null}={}) {
      // This is an authority-local application port, never an accepted socket intent.
      if ( activeGMId() !== localUserId ) return failure(MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
        "Only the active GM may host an authoritative automation event.");
      const host = createTriggeredEventHost({event, services});
      const existing = records.get(host.state.id);
      if ( existing ) return {ok: true, duplicate: true, state: existing.state};
      const record = newRecord(host.state.id, {
        initiatorUserId: localUserId, state: host.state, options, services, host, onComplete, requestContext: {}
      });
      records.set(record.resolutionId, record);
      return advanceRecord(record);
    },
    /**
     * An Action the authority starts on its own (a lasting area's effect on a creature); never a socket intent.
     * `resolved` is what the intent translator returns. The record runs, routes and commits like any other,
     * and `onComplete` fires once it is finished. `initiatorUserId`: the user on whose behalf it runs (a follow-up of
     * that user's own Action), who then answers its creature's choices and gets its result; else the authority itself.
     * `holdsActor`: part of its creature's own Action (a drawn ray), so that creature acts again only once it is done,
     * follow-ups included; an area's tick or a Trigger never holds its creature.
     * `onFailure({code, reason})`: hears why it failed in place of its user (an automatic Trigger's, which its GM is told).
     */
    async resolveAuthorityAction({resolutionId, resolved, onComplete=null, initiatorUserId=null, holdsActor=false, onFailure=null}={}) {
      if ( activeGMId() !== localUserId ) return failure(MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
        "Only the active GM may start an authoritative Action.");
      if ( !resolved?.ok ) return resolved ?? failure(MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED, "No resolved Action.");
      if ( records.has(resolutionId) ) return {ok: true, duplicate: true, state: records.get(resolutionId).state};
      const options = resolved.options ?? resolved;
      const record = newRecord(resolutionId, {
        initiatorUserId: initiatorUserId ?? localUserId, state: null, host: null,
        options: {...options, id: resolutionId}, onComplete, onFailure, holdsActor: holdsActor === true,
        services: resolved.services ?? options.services ?? {targetActors: options.targetActors ?? null},
        requestContext: resolved.requestContext ?? options.requestContext ?? {}
      });
      records.set(resolutionId, record);
      return advanceRecord(record);
    },
    /**
     * Tells another user, as a refusal in its words (`reason`), why an Action the authority would have run for them did not
     * run (a used Action with no creature to act on, or one its rules refused). Nothing for this client's own user.
     */
    async tellUser({userId, resolutionId, reason}={}) {
      if ( !userId || (userId === localUserId) ) return {ok: false};
      return sendError({resolutionId, recipientUserId: userId, code: MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED, reason});
    },
    /** Requests this authority is waiting on another user to answer, for the GM's Rules Inspector. */
    waitingRequests() {
      return [...records.values()].filter(record => (record.authorityUserId === localUserId) && !isTerminalState(record.state))
        .flatMap(record => waitingExpectations(record).map(expectation => ({resolutionId: record.resolutionId,
          requestId: expectation.request?.id ?? null, type: expectation.request?.type ?? null, userId: expectation.expectedUserId})));
    },
    /**
     * The GM answers, on this client, every request of a resolution that still waits on another user: a Player
     * who is away, or who closed the prompt. That user is told, and their open prompt is withdrawn; an answer
     * they send afterwards is refused, as it no longer comes from the expected chooser.
     */
    async answerForUsers(resolutionId) {
      const record = findRecordForResolutionId(resolutionId);
      if ( !record || (record.authorityUserId !== localUserId) || isTerminalState(record.state) ) {
        return failure(MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_NOT_FOUND, "Only the authority can answer for a running resolution.");
      }
      const taken = [];
      for ( const [key, expectation] of openExpectations(record) ) {
        if ( expectation.expectedUserId === localUserId ) continue;
        record.requestExpectations.delete(key);
        record.routedRequestIds.delete(key);
        (record.requestOverrides ??= new Map()).set(key, localUserId);
        taken.push(expectation);
      }
      if ( !taken.length ) return failure(MULTIPLAYER_AUTHORITY_CODES.NOTHING_TO_ANSWER, "Nothing in this resolution waits on another user.");
      for ( const expectation of taken ) await sendError({resolutionId: expectation.resolutionId, requestId: expectation.request?.id ?? null,
        recipientUserId: expectation.expectedUserId, code: MULTIPLAYER_AUTHORITY_CODES.REQUEST_ANSWERED_BY_GM,
        reason: "The GM answered this for you."});
      return advanceRecord(record);
    },
    /**
     * The GM ends a running resolution that cannot finish on its own (a client's error left it waiting): nothing it
     * planned is committed, open prompts are withdrawn, and its creature can act again. Refused while it commits, as
     * the commit is the one step that spends. `cause`: another reason than the GM's own (`{code, reason}`).
     */
    async cancelResolution(resolutionId, cause={code: MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_CANCELLED_BY_GM, reason: "The GM cancelled this Action."}) {
      const record = findRecordForResolutionId(resolutionId);
      if ( !record || (record.authorityUserId !== localUserId) || isTerminalState(record.state) || record.cancelled ) {
        return failure(MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_NOT_FOUND, "Only the authority can cancel a running resolution.");
      }
      if ( record.committing ) return failure(MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_COMMITTING, "This resolution is being committed.");
      return cancelRecord(record, cause);
    },
    /**
     * Another GM connected and is the active one now: only they may commit, so what this client still runs is cancelled
     * and its users are told, rather than failing once it is answered. Nothing while this client is still the authority.
     */
    async yieldAuthority() {
      const gmId = activeGMId();
      if ( !gmId || (gmId === localUserId) ) return [];
      const running = [...records.values()].filter(record => (record.authorityUserId === localUserId)
        && !isTerminalState(record.state) && !record.cancelled && !record.committing);
      return Promise.all(running.map(record => cancelRecord(record, {code: MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_TAKEN_OVER,
        reason: "Another GM took over; use it again."})));
    },
    /**
     * A user who disconnected cannot answer: requests still waiting on them are routed again without them
     * (another controller, or the GM fallback). The authority calls this from Foundry's `userConnected` hook.
     * Each is remembered (`releasedFrom`), so the GM's prompt for it can pass it back once they return.
     */
    async releaseRequestsOf(userId) {
      return rerouteRequestsOf(userId, (record, key) => {
        // A request passed back to them is theirs no longer: it is routed again like any other.
        record.requestOverrides?.delete(key);
        (record.releasedFrom ??= new Map()).set(key, userId);
      });
    },
    /**
     * This client's WildPath socket is listening: the active GM is told, so it can send this user what it waits on
     * (Foundry marks a user active on connect, before this client's handler exists, so a request sent then is lost). The
     * active GM itself tells everyone, as what its page ran before is gone.
     */
    async announceReady() {
      const gmId = activeGMId();
      if ( !localUserId || !gmId ) return {ok: true, code: MULTIPLAYER_AUTHORITY_CODES.OK, skipped: true};
      return sendEnvelope(createResolutionSocketEnvelope({messageType: MULTIPLAYER_MESSAGE_TYPES.CLIENT_READY,
        senderUserId: localUserId, ...((gmId === localUserId) ? {recipientPolicy: "all"} : {recipientUserId: gmId}), resolutionId: `client-ready:${localUserId}:${Date.now()}`, payload: {}}));
    },
    /** The active GM left while another one is there: what they ran is gone for this client. */
    authorityGone: () => authorityRestarted(),
    register() {
      if ( !transport || typeof transport.register !== "function" ) return {
        ok: false,
        code: MULTIPLAYER_AUTHORITY_CODES.TRANSPORT_UNAVAILABLE,
        reason: "No ResolutionTransportPort is available."
      };
      return transport.register(envelope => handleEnvelope(envelope));
    },
    /** Whether an Action of `actor` is still running, as far as this client knows: any this user declared, or one it runs itself. */
    isActing: actor => (unfinishedIntents.size > 0) || actingHere(actor),
    async declareActionIntent(intent={}) {
      const sanitizedIntent = sanitizeActionIntentPayload(intent);
      const resolutionId = stringOrNull(sanitizedIntent.resolutionId) ?? createResolutionId("resolution:multiplayer");
      const intentId = stringOrNull(sanitizedIntent.intentId) ?? `intent:${resolutionId}:${localUserId ?? "unknown"}`;
      const canUseLocalAuthority = await evaluateLocalCommitPermission(canCommitLocally, {
        intent: sanitizedIntent,
        userId: localUserId,
        users: userDirectory()
      });
      const authority = selectResolutionAuthority({
        initiatorUserId: localUserId,
        localUserId,
        users: userDirectory(),
        activeGMUserId: activeGMId(),
        allowLocalWithoutGM,
        canCommitLocally: canUseLocalAuthority
      });
      if ( !authority.ok ) return authority;

      const envelope = createResolutionSocketEnvelope({
        messageType: MULTIPLAYER_MESSAGE_TYPES.ACTION_INTENT,
        senderUserId: localUserId,
        recipientUserId: authority.userId,
        resolutionId,
        payload: {
          ...sanitizedIntent,
          intentId,
          resolutionId
        },
        metadata: {
          authority,
          multiplayer: {
            intentOnly: true
          }
        }
      });
      // Before the send: the Action may end before the send is answered.
      if ( authority.userId !== localUserId ) unfinishedIntents.add(resolutionId);
      const sent = await sendEnvelope(envelope);
      if ( !sent.ok ) {
        unfinishedIntents.delete(resolutionId);
        return sent;
      }
      initiatedAuthorities.add(resolutionId, authority.userId);
      if ( onOwnWaiting ) noticeOwnWaiting(resolutionId);
      return {
        ok: true,
        code: MULTIPLAYER_AUTHORITY_CODES.OK,
        resolutionId,
        intentId,
        authorityUserId: authority.userId,
        envelope
      };
    },
    /**
     * Declares an intent and, where this client runs it, waits until it is over and its creature may act again (`actingHere`):
     * done with its follow-ups, refused or cancelled. For Actions one creature makes one after another (a forced Multiattack).
     */
    async runActionIntent(intent={}) {
      const resolutionId = createResolutionId("resolution:multiplayer");
      const over = new Promise(resolve => { awaitedIntents.set(resolutionId, resolve); });
      const declared = await api.declareActionIntent({...intent, resolutionId});
      if ( declared.ok && (declared.authorityUserId === localUserId) ) await over;
      awaitedIntents.delete(resolutionId);
      return declared;
    },
    async handleEnvelope(envelope) {
      return handleEnvelope(envelope);
    },
    /** Whether this client is being asked something right now. */
    isAsked: () => openRequests.size > 0,
    getRecord(resolutionId) {
      return records.get(String(resolutionId)) ?? null;
    },
    getResult(resolutionId) {
      return completedResults.get(String(resolutionId)) ?? null;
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
    if ( seenMessages.has(data.messageId) ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      duplicate: true
    };
    seenMessages.add(data.messageId);

    switch ( data.messageType ) {
      case MULTIPLAYER_MESSAGE_TYPES.ACTION_INTENT:
        // One refused leaves no record to end it.
        return receiveActionIntent(data).finally(() => { if ( !records.has(data.resolutionId) ) awaitedIntents.get(data.resolutionId)?.(); });
      case MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST:
        return receivePendingRequest(data);
      case MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE:
        return receiveRequestResponse(data);
      case MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_RESULT:
        return receiveResolutionResult(data);
      case MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_ERROR:
        return receiveResolutionError(data);
      case MULTIPLAYER_MESSAGE_TYPES.CLIENT_READY:
        return receiveClientReady(data);
      default:
        return {
          ok: false,
          code: MULTIPLAYER_AUTHORITY_CODES.UNKNOWN_MESSAGE_TYPE,
          reason: `Unknown multiplayer message type: ${data.messageType}.`
        };
    }
  }

  async function receiveActionIntent(envelope) {
    const authority = selectResolutionAuthority({
      initiatorUserId: envelope.senderUserId,
      localUserId,
      users: userDirectory(),
      activeGMUserId: activeGMId(),
      allowLocalWithoutGM,
      canCommitLocally: envelope.senderUserId === localUserId
        ? await evaluateLocalCommitPermission(canCommitLocally, {intent: envelope.payload, userId: localUserId, users: userDirectory()})
        : false
    });
    if ( !authority.ok ) return sendError({
      resolutionId: envelope.resolutionId,
      recipientUserId: envelope.senderUserId,
      code: authority.code,
      reason: authority.reason,
      data: authority
    });
    if ( authority.userId !== localUserId ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      reason: "This client is not the selected resolution authority.",
      authorityUserId: authority.userId
    };

    const intentId = stringOrNull(envelope.payload?.intentId) ?? envelope.messageId;
    const duplicateKey = `${envelope.senderUserId}:${intentId}`;
    if ( seenIntents.has(duplicateKey) ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.DUPLICATE_ACTION_INTENT,
      resolutionId: envelope.resolutionId,
      duplicate: true
    };
    seenIntents.add(duplicateKey);
    // Another client's id is only ever one it made (`resolution:`): never one of the authority's own (a reaction child's
    // `resolution:<n>`, a death save's, an aura's), which would then be skipped as already used.
    const remoteId = String(envelope.resolutionId ?? "");
    if ( (envelope.senderUserId !== localUserId) && (!remoteId.startsWith("resolution:") || /^resolution:\d+$/.test(remoteId)) ) return sendError({
      resolutionId: envelope.resolutionId,
      recipientUserId: envelope.senderUserId,
      code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
      reason: "Resolution ID is not a client's own."
    });
    // Reserve before document resolution awaits. A new intent must not replace a live root
    // (or reuse its request IDs after completion), even if it supplies a different intent ID.
    if ( records.has(envelope.resolutionId) || reservedResolutionIds.has(envelope.resolutionId) ) return sendError({
      resolutionId: envelope.resolutionId,
      recipientUserId: envelope.senderUserId,
      code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
      reason: "Resolution ID is already assigned to another intent."
    });
    reservedResolutionIds.add(envelope.resolutionId);

    if ( typeof actionIntentResolver !== "function" ) return sendError({
      resolutionId: envelope.resolutionId,
      recipientUserId: envelope.senderUserId,
      code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
      reason: "No authoritative action intent resolver is registered."
    });

    // Sanitized once: the guard below reads the same `resolutionKind` the resolver routes on.
    const intent = sanitizeActionIntentPayload(envelope.payload);
    let resolved;
    try {
      resolved = await actionIntentResolver({
        intent,
        envelope,
        coordinator: api
      });
    } catch (error) {
      resolved = {
        ok: false,
        code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
        reason: error?.message ?? String(error)
      };
    }
    if ( resolved?.host && (resolved.host.state?.id !== envelope.resolutionId || typeof resolved.host.execute !== "function") ) {
      resolved = {ok: false, reason: "Hosted intent must preserve its authoritative resolution ID and commit boundary."};
    }
    if ( resolved?.ok === false ) return sendError({
      resolutionId: envelope.resolutionId,
      recipientUserId: envelope.senderUserId,
      code: resolved.code ?? MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
      reason: resolved.reason ?? "Action intent was rejected by the authoritative resolver.",
      data: resolved
    });

    const options = resolved.options ?? resolved;
    // One Action at a time for a creature: a second one while the first waits (a reroll offer, a target's save) would pay
    // from the same remaining Actions and slots, so both would cost one; and until the first's follow-ups are written (a
    // draw's noRepeat record, the attacks it made this turn), so the second reads them.
    // Also while an Action run as part of its own is resolving (`holdsActor`: a drawn Eye Rays ray), and from the first's
    // afterCompleted until the work it said to wait for has settled (`held`: starting and running that ray), so its next
    // target is picked on the battlefield the last one left (Q27). A move waits only for another move (Q98 (d) default).
    const acting = options.actor ?? null;
    const movement = intent.resolutionKind === "movement";
    if ( acting && actingHere(acting, movement) ) {
      return sendError({
        resolutionId: envelope.resolutionId,
        recipientUserId: envelope.senderUserId,
        code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED,
        reason: "This creature is still resolving another Action."
      });
    }
    const record = newRecord(envelope.resolutionId, {
      intentId,
      initiatorUserId: envelope.senderUserId,
      state: resolved.host?.state ?? null,
      host: resolved.host ?? null,
      movement,
      options: {
        ...options,
        id: envelope.resolutionId
      },
      services: resolved.services ?? options.services ?? {targetActors: options.targetActors ?? null},
      requestContext: resolved.requestContext ?? options.requestContext ?? {},
      localCommitAllowed: authority.mode === "local-no-active-gm"
    });
    records.set(record.resolutionId, record);
    return advanceRecord(record);
  }

  /** A record this client runs, with nothing asked, answered or sent yet. */
  function newRecord(resolutionId, fields) {
    return {resolutionId, authorityUserId: localUserId, localCommitAllowed: false, requestExpectations: new Map(),
      processedRequestIds: new Set(), routedRequestIds: new Set(), knownResolutionIds: new Set([resolutionId]), resultSent: false, ...fields};
  }

  async function advanceRecord(record) {
    try {
      return await advanceRecordSteps(record);
    } catch (error) {
      return failUnexpectedly(record, error);
    }
  }

  /** A step of the take-back port (what a completed Action committed, kept for the GM); it never changes the Action. */
  function keepForTakeBack(step) {
    try {
      return step();
    } catch (error) {
      (logger ?? console).warn("Wild Path | An Action could not be kept for taking back", error);
      return null;
    }
  }

  /** An error no step expected ends its resolution, reported, rather than leaving it open and its creature unable to act. */
  async function failUnexpectedly(record, error) {
    (logger ?? console).error("Wild Path | Resolution failed", error);
    record.committing = false;
    return sendAuthorityError(record, {code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_RESOLUTION_FAILED,
      reason: String(error?.message ?? error).slice(0, 1024)});
  }

  /** Ends a running record, not committing, as cancelled (by the GM, or a prompt closed): its open prompts are withdrawn and its user is told `code`. */
  async function cancelRecord(record, {code, reason}) {
    // The authority's own open prompts too: the error it sends itself closes them as a Player's client closes theirs.
    const withdrawn = openExpectations(record).map(([, expectation]) => expectation);
    // Cancelled before anything is awaited, so a step still running (a plan, a send, a prompt) cannot bring it back:
    // each checks `cancelled` once its await returns.
    if ( record.state ) record.state = cancelResolutionState(record.state, {code, reason});
    record.cancelled = {code, reason};
    record.cancelledState = record.state;
    record.requestExpectations.clear();
    for ( const expectation of withdrawn ) await sendError({resolutionId: expectation.resolutionId,
      requestId: expectation.request?.id ?? null, recipientUserId: expectation.expectedUserId, code, reason});
    return sendAuthorityError(record, {code, reason});
  }

  /** A cancelled record keeps its cancelled state, whatever a step awaited at the time returned. */
  function cancelledResult(record) {
    record.state = record.cancelledState;
    return failure(record.cancelled.code, record.cancelled.reason, {state: record.state});
  }

  async function advanceRecordSteps(record) {
    while ( true ) {
      // It was cancelled while a step was awaited: what that step returned is dropped.
      if ( record.cancelled ) return cancelledResult(record);
      if ( record.state == null ) {
        const planned = await planResolution({
          ...record.options,
          services: record.services
        });
        if ( record.cancelled ) return cancelledResult(record);
        record.state = planned.state;
        rememberResolutionState(record, record.state);
        if ( !planned.ok && !planned.waiting ) return sendAuthorityError(record, planned);
        continue;
      }

      await resumedFollowUps(record);
      if ( record.cancelled ) return cancelledResult(record);
      const execution = activeResolutionExecution(record.state);
      rememberResolutionState(record, execution.state);

      if ( execution.state?.pendingRequests?.length ) return routePendingRequests(record, execution);
      if ( execution.state?.status === RESOLUTION_STATE_STATUS.READY_TO_COMMIT ) {
        record.committing = true;
        const options = optionsForResolutionState(record, execution.state);
        let undoable = null;
        // A reaction is taken back with the Action it answers; one inside a move or an event, which has no card, by itself.
        const root = record.host ? (execution.path[1] ?? record.resolutionId) : record.resolutionId;
        const committed = await (record.host && !execution.nested ? record.host.execute : executeResolution)({
          ...options,
          ...(takeBack ? {onOperations: operations => { undoable = keepForTakeBack(() => takeBack.prepare(operations,
            {record, root, state: execution.state, options})); }} : {}),
          state: execution.state,
          services: record.services,
          authority: commitAuthorityForUser({
            userId: localUserId,
            users: userDirectory(),
            activeGMUserId: activeGMId(),
            canCommit: record.localCommitAllowed
          }),
          persistencePort: record.options.persistencePort
        });
        record.committing = false;
        if ( undoable && committed.ok ) keepForTakeBack(() => takeBack.commit(undoable, {record, root, state: committed.state, options}));
        record.state = replaceResolutionInTree(record.state, execution.path, committed.state);
        rememberResolutionState(record, committed.state);
        if ( !committed.ok && !execution.nested ) return sendAuthorityError(record, committed);
        if ( !committed.ok && execution.nested && !isTerminalState(committed.state) ) {
          return sendAuthorityError(record, committed);
        }
        continue;
      }

      if ( isTerminalState(execution.state) ) {
        if ( execution.nested ) {
          await publishChildResult(record, execution.state);
          await tellFailedReaction(record, execution.state);
          await childFollowUps(record, execution.state);
          const completed = completeActiveChildResolution(record, execution);
          record.state = completed.state;
          rememberResolutionState(record, record.state);
          if ( !completed.ok && activeResolutionExecution(record.state, execution.state.id) ) {
            return sendAuthorityError(record, completed);
          }
          deferResumedFollowUps(record, execution.state, completed);
          continue;
        }
        return sendResolutionResult(record, {ok: record.state.status === RESOLUTION_STATE_STATUS.COMPLETED});
      }

      if ( execution.state?.status === RESOLUTION_STATE_STATUS.CREATED || execution.state?.status === RESOLUTION_STATE_STATUS.RUNNING ) {
        const planned = await (record.host && !execution.nested ? record.host.plan : planResolution)({
          ...optionsForResolutionState(record, execution.state),
          state: execution.state,
          services: record.services
        });
        if ( record.cancelled ) return cancelledResult(record);
        record.state = replaceResolutionInTree(record.state, execution.path, planned.state);
        rememberResolutionState(record, planned.state);
        if ( !planned.ok && !planned.waiting && !execution.nested ) return sendAuthorityError(record, planned);
        if ( !planned.ok && !planned.waiting && execution.nested && !isTerminalState(planned.state) ) {
          return sendAuthorityError(record, planned);
        }
        continue;
      }

      return {
        ok: true,
        code: MULTIPLAYER_AUTHORITY_CODES.WAITING,
        state: record.state
      };
    }
  }

  /** The routed requests a record still waits on, as `[key, expectation]`; a copy, so they may be deleted while looping. */
  function openExpectations(record) {
    const state = activeResolutionExecution(record.state)?.state;
    const pending = new Set((state?.pendingRequests ?? []).map(request => requestKey(request, state)));
    return [...record.requestExpectations].filter(([key]) => pending.has(key));
  }

  /** Routes afresh what this authority still waits on `userId` to answer, once `also(record, key)` has run for each. */
  async function rerouteRequestsOf(userId, also=null) {
    const results = [];
    for ( const record of [...records.values()] ) {
      if ( (record.authorityUserId !== localUserId) || isTerminalState(record.state) ) continue;
      const open = openExpectations(record).filter(([, expectation]) => expectation.expectedUserId === userId);
      for ( const [key] of open ) {
        record.requestExpectations.delete(key);
        record.routedRequestIds.delete(key);
        also?.(record, key);
      }
      if ( open.length ) results.push(await advanceRecord(record));
    }
    return results;
  }

  /** What a record still waits on another user to answer. */
  function waitingExpectations(record) {
    if ( isTerminalState(record.state) ) return [];
    return openExpectations(record).map(([, expectation]) => expectation).filter(expectation => expectation.expectedUserId !== localUserId);
  }

  /**
   * One notice naming whom these requests still wait on, and for reactions, sooner, each creature that may react
   * (`{actorId, tokenId}`); one answered, released, taken over or cancelled meanwhile is not.
   */
  function noticeWhenWaiting(record, sent) {
    if ( !onWaiting ) return;
    const reacts = ({request}) => request.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE;
    for ( const [expectations, wait] of [[sent.filter(reacts), REACTION_NOTICE_MS], [sent.filter(entry => !reacts(entry)), WAITING_NOTICE_MS]] ) {
      if ( expectations.length ) setTimeout(() => {
        const waiting = new Set(waitingExpectations(record));
        const open = expectations.filter(expectation => waiting.has(expectation));
        const reactors = open.filter(reacts).flatMap(({request}) => request.payload?.candidates?.[0]?.reactor ?? []);
        if ( open.length ) onWaiting([...new Set(open.map(expectation => expectation.expectedUserId))], reactors);
      }, wait);
    }
  }

  /**
   * Told once to the user whose Action another authority runs (`onOwnWaiting`): it has neither ended nor asked them anything
   * for two looks in a row (`quiet`: the last one's). Never whom it waits for: that may be a hidden creature.
   */
  function noticeOwnWaiting(resolutionId, quiet=false) {
    setTimeout(() => {
      if ( !unfinishedIntents.has(resolutionId) ) return;
      const idle = !openRequests.size;
      if ( idle && quiet ) onOwnWaiting();
      else noticeOwnWaiting(resolutionId, idle);
    }, REACTION_NOTICE_MS / 2);
  }

  async function routePendingRequests(record, execution=activeResolutionExecution(record.state)) {
    const state = execution.state;
    const requests = state.pendingRequests ?? [];
    // Sent and answered side by side, so a user whose client does not answer yet holds nobody else up.
    const local = [];
    const remote = [];
    for ( const request of requests ) {
      const key = requestKey(request, state);
      if ( record.routedRequestIds.has(key) ) continue;
      const sourceControllerUserIds = sourceControllerUserIdsForRequest(record, request, state);
      // The GM took this request over (answerForUsers), or passed it back to its Player: it goes there, whoever would
      // normally choose.
      let override = record.requestOverrides?.get(key);
      // A request passed back to a Player who has since left is released again, not sent to nobody.
      if ( override && (override !== localUserId) && !userDirectory().some(user => (user.id === override) && user.active) ) {
        record.requestOverrides.delete(key);
        (record.releasedFrom ??= new Map()).set(key, override);
        override = null;
      }
      const chooser = override ? {ok: true, userId: override, policy: (override === localUserId) ? "gm-answer" : "passed-back"} : resolveRequestChooser({
        request,
        users: userDirectory(),
        initiatorUserId: execution.nested ? null : record.initiatorUserId,
        // An Action a user used themselves, or a ray drawn by it; one the authority started asks its creature's player.
        preferInitiator: !execution.nested && Boolean(record.intentId || record.holdsActor),
        authorityUserId: record.authorityUserId,
        activeGMUserId: activeGMId(),
        sourceControllerUserIds,
        targetControllerUserIds: targetControllerUserIdsForRequest(record, request, state),
        allowGMFallback: allowGMRequestFallback
      });
      if ( !chooser.ok ) {
        const cancelled = cancelResolutionState(state, {
          stageId: request.stageId,
          code: MULTIPLAYER_AUTHORITY_CODES.REQUEST_AUTHORITY_UNAVAILABLE,
          reason: chooser.reason,
          data: {requestId: request.id, requestType: request.type, chooser}
        });
        record.state = replaceResolutionInTree(record.state, execution.path, cancelled);
        rememberResolutionState(record, cancelled);
        if ( execution.nested ) return advanceRecord(record);
        return sendAuthorityError(record, chooser, {requestId: request.id, resolutionId: state.id});
      }
      record.requestExpectations.set(key, {
        request: clonePlainData(request, "pendingRequest"),
        resolutionId: state.id,
        expectedUserId: chooser.userId,
        chooser
      });
      record.routedRequestIds.add(key);
      record.knownResolutionIds.add(state.id);

      if ( chooser.userId === localUserId ) {
        local.push(request);
        continue;
      }
      const envelope = createResolutionSocketEnvelope({
        messageType: MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST,
        senderUserId: localUserId,
        recipientUserId: chooser.userId,
        resolutionId: state.id,
        requestId: request.id,
        payload: {
          request: sanitizePendingRequestForTransport(request, {
            expectedChooserUserId: chooser.userId,
            privateCause: postsPrivately(record, execution),
            authority: {
              userId: localUserId,
              requestAuthority: chooser
            }
          })
        },
        metadata: {
          chooser,
          stateStatus: state.status,
          parentResolutionId: execution.parent?.id ?? null
        }
      });
      remote.push({key, expectation: record.requestExpectations.get(key), envelope});
    }
    noticeWhenWaiting(record, remote.map(({expectation}) => expectation));
    const outcomes = await Promise.all([...remote.map(sending => deliverRequest(record, sending)),
      ...(local.length ? [answerLocalRequests(record, state, local)] : [])]);
    if ( record.cancelled ) return cancelledResult(record);
    return outcomes.find(outcome => outcome?.ok === false) ?? outcomes.findLast(Boolean) ?? {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.REQUEST_ROUTED,
      state,
      pendingRequests: requests.length
    };
  }

  /**
   * Sends one routed request to its user; what its failure led to, else null. A user still loading (Foundry calls them
   * active before their client listens) keeps it, as their CLIENT_READY has it sent again and the GM can answer it; one
   * who left has theirs routed again without them. Any other failure ends the Action.
   */
  async function deliverRequest(record, {key, expectation, envelope}) {
    const sent = await sendEnvelope(envelope);
    // Too late to matter: the Action ended, or the request was answered or routed afresh meanwhile.
    if ( sent.ok || record.cancelled || isTerminalState(record.state) || record.processedRequestIds.has(key)
      || (record.requestExpectations.get(key) !== expectation) ) return null;
    const timedOut = sent.code === DISCLOSURE_CODES.TARGETED_TRANSPORT_TIMEOUT;
    const userId = expectation.expectedUserId;
    if ( !userDirectory().some(user => (user.id === userId) && user.active)
      && (timedOut || (sent.code === DISCLOSURE_CODES.TARGETED_RECIPIENT_UNAVAILABLE)) ) {
      return (await api.releaseRequestsOf(userId)).find(outcome => outcome?.ok === false) ?? null;
    }
    // Only the GM's client is told of a CLIENT_READY; another authority would wait forever.
    if ( timedOut && (activeGMId() === localUserId) ) return null;
    // Cleared first, so a second request that fails as this one is reported does not report it again.
    record.requestExpectations.clear();
    return sendAuthorityError(record, sent, {requestId: envelope.requestId, resolutionId: envelope.resolutionId});
  }

  /** Ends an Action this client did not answer: a prompt it closed closes the other users' too, as a Player's does (receiveResolutionError). */
  function endUnanswered(record, {code, reason}, requestId, state) {
    const ended = PROMPT_CLOSED_CODES.has(code) || (code === MULTIPLAYER_AUTHORITY_CODES.ROLL_NOT_ENTERED);
    return ended ? cancelRecord(record, {code, reason: reason ?? "The prompt was closed."})
      : sendAuthorityError(record, {code, reason}, {requestId, resolutionId: state.id});
  }

  /** Answer this client's own pending requests in turn; two or more of its saves are asked for together. */
  async function answerLocalRequests(record, state, requests) {
    const saves = requests.filter(request => (request.type === RESOLUTION_REQUEST_TYPES.ROLL) && (request.payload?.rollKind === "save"));
    const batch = (saves.length > 1) ? await answerSaveBatchLocally({requests: saves, promptPorts, rollProviders,
      context: localRequestContext(record, saves[0], state)}) : null;
    if ( record.cancelled ) return cancelledResult(record);
    if ( batch && !batch.ok ) return endUnanswered(record, batch, batch.requestId ?? null, state);
    let result = null;
    let passed = false;
    for ( const request of requests ) {
      // An earlier answer may have ended the resolution or moved it on.
      const pending = activeResolutionExecution(record.state, state.id)?.state?.pendingRequests ?? [];
      if ( !pending.some(entry => entry.id === request.id) ) continue;
      const answered = batch?.responses.has(request.id) ? {ok: true, response: batch.responses.get(request.id)}
        : await answerAskingAgain({request, promptPorts, rollProviders, context: localRequestContext(record, request, state),
          notify, error: {resolutionId: state.id}, stop: () => record.cancelled});
      if ( record.cancelled ) return cancelledResult(record);
      if ( answered.code === MULTIPLAYER_AUTHORITY_CODES.REQUEST_PASSED_BACK ) {
        passBack(record, requestKey(request, state));
        passed = true;
        continue;
      }
      if ( !answered.ok ) return endUnanswered(record, answered, request.id, state);
      result = await applyRequestResponse(record, createResolutionSocketEnvelope({
        messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
        senderUserId: localUserId,
        recipientUserId: localUserId,
        resolutionId: state.id,
        requestId: request.id,
        payload: {response: answered.response}
      }));
    }
    if ( passed ) return advanceRecord(record);
    return result ?? {ok: true, code: MULTIPLAYER_AUTHORITY_CODES.REQUEST_ROUTED, state, pendingRequests: requests.length};
  }

  /**
   * The GM passed back a request released from a Player who left (`releasedFrom`): routed to that Player again, and an
   * answer from anyone else (the GM's included) is then refused as not the expected chooser. A Player who is still away
   * is not sent it: it is routed afresh, so the GM is asked again.
   */
  function passBack(record, key) {
    const userId = record.releasedFrom?.get(key) ?? null;
    record.requestExpectations.delete(key);
    record.routedRequestIds.delete(key);
    if ( !userDirectory().some(user => (user.id === userId) && user.active) ) return;
    record.releasedFrom.delete(key);
    (record.requestOverrides ??= new Map()).set(key, userId);
  }

  /**
   * A user's client is listening again (a reload, a rejoin): what this authority still waits on from them is routed
   * afresh, so a request sent while their client loaded (and lost) reaches them now; the first answer still wins. The
   * GM's prompts may then pass released requests back to them (`onClientReady`). From the active GM: `authorityRestarted`.
   */
  async function receiveClientReady(envelope) {
    const userId = envelope.senderUserId;
    if ( (userId === activeGMId()) && (userId !== localUserId) ) return authorityRestarted();
    if ( activeGMId() !== localUserId ) return {ok: true, code: MULTIPLAYER_AUTHORITY_CODES.OK, ignored: true};
    onClientReady?.(userId);
    return {ok: true, code: MULTIPLAYER_AUTHORITY_CODES.OK, results: await rerouteRequestsOf(userId)};
  }

  /**
   * The active GM's page loaded (again), or closed while another GM is there: the records it ran are gone, so the requests open here wait for nobody and this
   * client's own unfinished Actions never end. One notice, and none when there was neither (a first login).
   */
  function authorityRestarted() {
    const requests = [...openRequests];
    for ( const request of requests ) request.withdrawn = true;
    if ( requests.length || unfinishedIntents.size ) notify?.({type: MULTIPLAYER_MESSAGE_TYPES.CLIENT_READY,
      error: {code: MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_RESTARTED, reason: "The GM reloaded; use the Action again.",
        requests: requests.map(({resolutionId, requestId}) => ({resolutionId, requestId}))}});
    unfinishedIntents.clear();
    return {ok: true, code: MULTIPLAYER_AUTHORITY_CODES.OK, withdrawn: requests.length};
  }

  async function receivePendingRequest(envelope) {
    const request = envelope.payload?.request ?? null;
    if ( !request ) return sendError({
      resolutionId: envelope.resolutionId,
      requestId: envelope.requestId,
      recipientUserId: envelope.senderUserId,
      code: MULTIPLAYER_AUTHORITY_CODES.INVALID_PAYLOAD,
      reason: "PENDING_REQUEST message is missing its request payload."
    });
    const expectedChooserUserId = request.metadata?.multiplayer?.expectedChooserUserId ?? envelope.recipientUserId ?? null;
    if ( expectedChooserUserId && expectedChooserUserId !== localUserId ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_USER,
      reason: "Pending request was routed to a different chooser."
    };

    const open = {resolutionId: envelope.resolutionId, requestId: request.id, withdrawn: false};
    openRequests.add(open);
    let answered;
    // A prompt that throws (a UI error on this client) is reported to the authority, so the request does not wait forever.
    try {
      answered = await answerAskingAgain({
        request,
        promptPorts,
        rollProviders,
        context: {
          ...rollContext,
          currentUserId: localUserId,
          users: userDirectory(),
          expectedChooserUserId
        },
        notify,
        error: {resolutionId: envelope.resolutionId, requestId: envelope.requestId},
        stop: () => open.withdrawn
      });
    } catch (error) {
      (logger ?? console).error("Wild Path | Prompt failed", error);
      answered = failure(MULTIPLAYER_AUTHORITY_CODES.PROMPT_FAILED, String(error?.message ?? error).slice(0, 1024));
    } finally {
      openRequests.delete(open);
    }
    // The GM is asked instead (receiveResolutionError).
    if ( !open.withdrawn && (answered.code === MULTIPLAYER_AUTHORITY_CODES.ROLL_NOT_ENTERED) && (envelope.senderUserId === activeGMId()) ) {
      notify?.({type: "answer-rejected", error: {code: MULTIPLAYER_AUTHORITY_CODES.ROLL_LEFT_TO_GM, reason: answered.reason}});
    }
    // Its authority no longer knows the Action: there is nobody to answer.
    if ( open.withdrawn ) return {ok: true, code: MULTIPLAYER_AUTHORITY_CODES.OK, ignored: true};
    if ( !answered.ok ) return sendError({
      resolutionId: envelope.resolutionId,
      requestId: envelope.requestId,
      recipientUserId: envelope.senderUserId,
      code: answered.code ?? MULTIPLAYER_AUTHORITY_CODES.PROMPT_FAILED,
      reason: answered.reason,
      data: answered
    });

    const responseEnvelope = createResolutionSocketEnvelope({
      messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
      senderUserId: localUserId,
      recipientUserId: envelope.senderUserId,
      resolutionId: envelope.resolutionId,
      requestId: request.id,
      payload: {
        response: answered.response
      },
      metadata: {
        answeredByUserId: localUserId
      }
    });
    return sendEnvelope(responseEnvelope);
  }

  async function receiveRequestResponse(envelope) {
    const record = findRecordForResolutionId(envelope.resolutionId);
    if ( !record ) {
      // Tell the responder (the authority may have reloaded) rather than leave their answer unanswered.
      const failed = {ok: false, code: MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_NOT_FOUND,
        reason: "That action is no longer running; the GM may have reloaded."};
      if ( envelope.senderUserId && (envelope.senderUserId !== localUserId) ) await sendError({
        resolutionId: envelope.resolutionId, requestId: envelope.requestId ?? null,
        recipientUserId: envelope.senderUserId, code: failed.code, reason: failed.reason});
      return failed;
    }
    if ( record.authorityUserId !== localUserId ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      reason: "Only the authoritative client may resume a resolution."
    };
    return applyRequestResponse(record, envelope);
  }

  /** Applies one answer and goes on. One at a time: two resumed at once would each start from the state before the other. */
  async function applyRequestResponse(record, envelope) {
    const applied = Promise.resolve(record.applying).then(() => resumeWithResponse(record, envelope));
    record.applying = applied.catch(() => null);
    return (await applied) ?? advanceRecord(record);
  }

  /** Resumes a record with an answer: null once it is part of its state, else what refused it or ended the Action. */
  async function resumeWithResponse(record, envelope) {
    const response = responseFromEnvelope(envelope);
    if ( isTerminalState(record.state) ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.DUPLICATE_REQUEST_RESPONSE,
      duplicate: true,
      reason: "Request response arrived after the authoritative resolution had already completed.",
      state: record.state,
      resolutionId: response.resolutionId,
      requestId: response.requestId
    };
    const execution = activeResolutionExecution(record.state, response.resolutionId ?? envelope.resolutionId);
    const validation = validateRequestResponse(record, envelope, response, execution);
    if ( validation.duplicate ) return validation;
    if ( !validation.ok ) {
      await sendError({
        resolutionId: record.resolutionId,
        requestId: envelope.requestId,
        recipientUserId: envelope.senderUserId,
        code: validation.code,
        reason: validation.reason,
        data: validation
      });
      return validation;
    }

    // A roll answered with an impossible result (a save of 999) is refused back to its sender and stays open: it must not
    // fail the whole Action for everyone else in it.
    const pending = (execution?.state?.pendingRequests ?? []).find(request => request.id === response.requestId);
    if ( (pending?.type === "roll") && pending.payload?.rollRequest ) {
      const checked = normalizeRollResponseValue(response.value, {request: pending.payload.rollRequest});
      if ( !checked.ok ) {
        const refusal = failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_MISMATCH, checked.reason ?? "That roll result is not possible.");
        await sendError({resolutionId: record.resolutionId, requestId: envelope.requestId, recipientUserId: envelope.senderUserId,
          code: refusal.code, reason: refusal.reason, data: refusal});
        return refusal;
      }
    }

    // Its sender's message mode (a reaction's chooser), for the card of what they chose.
    if ( envelope.senderUserId && (typeof response.metadata?.messageMode === "string") ) {
      (record.messageModeByUser ??= {})[envelope.senderUserId] = response.metadata.messageMode;
    }
    // Claim before yielding: concurrent duplicate envelopes cannot create two children.
    record.processedRequestIds.add(requestKey({id: response.requestId, resolutionId: execution.state.id}, execution.state));
    // A reaction that broke as it was chosen: its chooser hears of it too, beside the user of what it answered (who hears
    // nothing of an automatic Trigger's: `onFailure`).
    const tellChooser = async reason => {
      if ( !response.value?.candidateId || (!record.onFailure && (envelope.senderUserId === record.initiatorUserId)) ) return;
      await sendError({resolutionId: execution.state.id, recipientUserId: envelope.senderUserId,
        code: MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_RESOLUTION_FAILED, reason: String(reason).slice(0, 1024)});
    };
    let resumed;
    try {
      resumed = await (record.host && !execution.nested ? record.host.resume : resumeResolution)({
        state: execution.state,
        response,
        services: record.services
      });
    } catch (error) {
      await tellChooser(error?.message ?? error);
      return failUnexpectedly(record, error);
    }
    if ( record.cancelled ) return cancelledResult(record);
    record.state = replaceResolutionInTree(record.state, execution.path, resumed.state);
    rememberResolutionState(record, resumed.state);
    // Who chose this reaction, told if it can't be made (tellFailedReaction).
    const chosen = activeResolutionExecution(record.state)?.state;
    if ( response.value?.candidateId && (chosen?.metadata?.reactionCandidateId === response.value.candidateId) ) {
      (record.reactionChoosers ??= new Map()).set(chosen.id, envelope.senderUserId);
    }
    // A stage turns what it throws into a failed state.
    if ( !resumed.ok && !resumed.waiting ) await tellChooser(resumed.reason ?? resumed.state?.errors?.find(entry => entry?.reason)?.reason ?? resumed.code);
    if ( !resumed.ok && !resumed.waiting && !execution.nested ) {
      return sendAuthorityError(record, resumed, {requestId: response.requestId, resolutionId: execution.state.id});
    }
    if ( !resumed.ok && !resumed.waiting && execution.nested && !isTerminalState(resumed.state) ) {
      return sendAuthorityError(record, resumed, {requestId: response.requestId, resolutionId: execution.state.id});
    }
    return null;
  }

  function validateRequestResponse(record, envelope, response, execution) {
    const requestId = stringOrNull(response.requestId ?? envelope.requestId);
    if ( !requestId ) return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_MISMATCH, "REQUEST_RESPONSE is missing requestId.");
    const state = execution?.state ?? null;
    const resolutionId = stringOrNull(response.resolutionId ?? envelope.resolutionId ?? state?.id);
    const key = requestKey({id: requestId, resolutionId}, state);
    if ( record.processedRequestIds.has(key) ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.DUPLICATE_REQUEST_RESPONSE,
      duplicate: true,
      reason: "Request response was already processed."
    };
    if ( !state ) return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_NOT_PENDING, "Resolution request is not currently pending.");
    const expectation = record.requestExpectations.get(key);
    const pending = (state.pendingRequests ?? []).find(request => request.id === requestId);
    if ( !pending ) return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_NOT_PENDING, "Resolution request is not currently pending.");
    if ( !expectation ) return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_NOT_PENDING, "No routed request expectation exists.");
    if ( expectation.expectedUserId !== envelope.senderUserId ) {
      return failure(MULTIPLAYER_AUTHORITY_CODES.WRONG_USER, "Request response came from a user who was not the expected chooser.", {
        expectedUserId: expectation.expectedUserId,
        senderUserId: envelope.senderUserId
      });
    }
    if ( response.resolutionId !== state.id ) return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_MISMATCH, "Response resolutionId does not match the authoritative state.");
    if ( response.type !== pending.type ) return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_MISMATCH, "Response request type does not match the pending request.");
    return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      request: pending,
      expectation
    };
  }

  /** Whether an Action of `actor` (for a `movement`, only another move) runs on this client. */
  function actingHere(actor, movement=false) {
    return [...records.values()].some(other => (other.intentId || other.holdsActor)
      && sameActor(other.options?.actor, actor) && (!movement || other.movement)
      && (!isTerminalState(other.state) || other.followingUp || other.held));
  }

  function receiveResolutionResult(envelope) {
    const expectedAuthorityUserId = expectedAuthorityForResolution(envelope.resolutionId);
    if ( expectedAuthorityUserId && (envelope.senderUserId !== expectedAuthorityUserId) ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      reason: "Resolution result did not come from the authoritative client for this resolution.",
      resolutionId: envelope.resolutionId
    };
    unfinishedIntents.delete(envelope.resolutionId);
    const result = clonePlainData(envelope.payload?.result ?? envelope.payload, "resolutionResult");
    // The initiator receives its PARTICIPANT_PRIVATE projection first and the BROADCAST_SAFE one
    // afterwards; the local store keeps the richest projection it has been given.
    const stored = completedResults.get(envelope.resolutionId);
    if ( !(stored && isPrivateDisclosure(stored.disclosure) && !isPrivateDisclosure(result?.disclosure)) ) {
      completedResults.add(envelope.resolutionId, result);
    }
    const notification = {
      type: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_RESULT,
      envelope,
      result
    };
    pushBounded(notifications, notification, duplicateCacheLimit);
    notify?.(notification);
    return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      result
    };
  }

  function receiveResolutionError(envelope) {
    // A user this authority waits on closed its prompt (a physical roll, a choice): the Action ends here too, rather than
    // waiting for an answer that will not come.
    const hosted = findRecordForResolutionId(stringOrNull(envelope.resolutionId));
    const code = envelope.payload?.code ?? null;
    // Only a request still open counts: a late error about one already answered (a stray second dialog) changes nothing.
    const open = (hosted && (hosted.authorityUserId === localUserId) && (envelope.senderUserId !== localUserId)
      && !isTerminalState(hosted.state)) ? openExpectations(hosted) : [];
    const awaited = open.filter(([, expected]) => (expected.expectedUserId === envelope.senderUserId)
      && (!envelope.requestId || (expected.request?.id === envelope.requestId)));
    if ( awaited.length && PROMPT_CLOSED_CODES.has(code) ) {
      return cancelRecord(hosted, {code, reason: envelope.payload?.reason ?? "The prompt was closed."});
    }
    // Their prompt failed rather than being closed (an error on their client): the GM answers it instead, as for a user
    // who disconnected, so the Action goes on. An authority that is not the GM (no GM online) does not answer for another
    // Player: the Action ends.
    if ( awaited.length && (activeGMId() !== localUserId) ) {
      return sendAuthorityError(hosted, {code, reason: envelope.payload?.reason ?? "The prompt failed."});
    }
    if ( awaited.length ) {
      for ( const [key] of awaited ) {
        hosted.requestExpectations.delete(key);
        hosted.routedRequestIds.delete(key);
        (hosted.requestOverrides ??= new Map()).set(key, localUserId);
      }
      return advanceRecord(hosted);
    }
    const expectedAuthorityUserId = expectedAuthorityForResolution(envelope.resolutionId);
    if ( expectedAuthorityUserId && (envelope.senderUserId !== expectedAuthorityUserId) ) return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY,
      reason: "Resolution error did not come from the authoritative client for this resolution."
    };
    // One about a single request leaves the Action running.
    if ( !envelope.requestId ) unfinishedIntents.delete(envelope.resolutionId);
    const error = clonePlainData(envelope.payload ?? {}, "resolutionError");
    const notification = {
      type: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_ERROR,
      envelope,
      error
    };
    pushBounded(errors, notification, duplicateCacheLimit);
    notify?.(notification);
    return {
      ok: false,
      code: error.code ?? MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_RESOLUTION_FAILED,
      reason: error.reason ?? null,
      error
    };
  }

  function expectedAuthorityForResolution(resolutionId) {
    const id = stringOrNull(resolutionId);
    if ( !id ) return null;
    const record = findRecordForResolutionId(id);
    if ( record ) return record.authorityUserId;
    return initiatedAuthorities.get(id) ?? null;
  }

  /**
   * A reaction is an Action too: its completed child posts its own card, once, authored by the reactor's controller,
   * in that user's message mode (public, GM-only, blind) as their responses in this resolution carried it. A declined one
   * ("Not now") did nothing and posts none.
   */
  async function publishChildResult(record, state) {
    if ( (typeof publishResult !== "function") || (state.status !== RESOLUTION_STATE_STATUS.COMPLETED)
      || configurationDeclined(state.configuration) ) return;
    record.publishedChildIds ??= new Set();
    if ( record.publishedChildIds.has(state.id) ) return;
    record.publishedChildIds.add(state.id);
    const initiatorUserId = childInitiatorUserId(record, state);
    try {
      const sanitized = sanitizeResolutionResultForTransport({state, result: {ok: true},
        authorityUserId: record.authorityUserId, initiatorUserId});
      const messageMode = record.messageModeByUser?.[initiatorUserId] ?? null;
      await publishResult({resolutionId: state.id, initiatorUserId, messageMode,
        actor: actorForResolutionState(record, state), action: actionForResolutionState(record, state),
        result: projectResolutionResultForCard(sanitized, {messageMode, initiatorUserId, gmUserIds: gmUserIds()})});
    } catch (error) {
      (logger ?? console).warn("Wild Path | Result publication failed", error);
    }
  }

  /**
   * A chosen reaction that failed as it was run (its target out of reach, a creature it needs gone) committed nothing and
   * has no card: the user who chose it is told why, once. A cancelled one (countered, its prompt closed) is told as that.
   */
  async function tellFailedReaction(record, state) {
    const userId = record.reactionChoosers?.get(state.id);
    if ( !userId || (state.status !== RESOLUTION_STATE_STATUS.FAILED) ) return;
    record.reactionChoosers.delete(state.id);
    const error = state.errors.find(entry => entry?.reason) ?? state.errors[0];
    (logger ?? console).warn("Wild Path | A chosen reaction could not be made", error);
    await sendError({resolutionId: state.id, recipientUserId: userId, code: error?.code ?? MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_RESOLUTION_FAILED,
      reason: error?.reason ?? null, data: {reaction: String(state.actionDefinition?.label ?? "")}});
  }

  /** Whether the card of this Action (or of the reaction it now resolves) will be whispered, as the chat card adapter decides it. */
  function postsPrivately(record, {state, parent=null}) {
    const mode = parent ? record.messageModeByUser?.[childInitiatorUserId(record, state)] : record.options?.context?.messageMode;
    return (chatVisibilityForMode(mode, {gmUserIds: ["gm"]}).whisper.length > 0) || (state.actionDefinition?.area?.persistence?.hidden === true);
  }

  /** The user who answered a reaction for its creature (its controller), who authors its card and its follow-ups. */
  function childInitiatorUserId(record, state) {
    return lookupControllerUserIds(record.services?.reactions?.controllerUserIdsByActor, stateSourceRefs(state))[0] ?? null;
  }

  /**
   * A completed reaction's own follow-ups on the authority (its aimed push: Gathered Swarm's), once, before its parent
   * goes on; they never change its outcome. Only its own state: its parent's options (an Item's landing) are not its own.
   * One another reaction stopped (a Counterspell countered) has a cancelled Action's (`afterCancelled`): its Reaction is wasted.
   */
  async function childFollowUps(record, state) {
    const cancelled = state.status === RESOLUTION_STATE_STATUS.CANCELLED;
    if ( (typeof (cancelled ? afterCancelled : afterChildCompleted) !== "function")
      || (!cancelled && (state.status !== RESOLUTION_STATE_STATUS.COMPLETED)) ) return;
    record.followedChildIds ??= new Set();
    if ( record.followedChildIds.has(state.id) ) return;
    record.followedChildIds.add(state.id);
    try {
      // Its creature and its reactor's user: a cast's `action.cast` Triggers run on its behalf.
      const actor = actorForResolutionState(record, state);
      const initiatorUserId = childInitiatorUserId(record, state);
      if ( cancelled ) await afterCancelled({resolutionId: state.id, options: {actor}, state, used: true, initiatorUserId});
      else await afterChildCompleted({resolutionId: state.id, state, actor, initiatorUserId});
    } catch (error) {
      (logger ?? console).warn("Wild Path | Reaction follow-up failed", error);
    }
  }

  /**
   * A completed reaction's follow-ups that read what its parent became (`afterChildResumed`: its Triggers and the Actions it
   * uses, one only once the attack it answers missed), once each. Held until its window has closed (resumedFollowUps), as
   * the window may offer another creature's reaction (siblingReoffer) that changes the outcome again (a Shield after a
   * Glorious Defense turns the hit into a miss).
   */
  function deferResumedFollowUps(record, state, completed) {
    if ( (typeof afterChildResumed !== "function") || (state.status !== RESOLUTION_STATE_STATUS.COMPLETED) ) return;
    record.resumedChildIds ??= new Set();
    if ( record.resumedChildIds.has(state.id) ) return;
    record.resumedChildIds.add(state.id);
    (record.resumedFollowUps ??= []).push({state, parent: completed.parent ?? null, windowId: completed.window?.id ?? null});
  }

  /**
   * The held follow-ups whose window is no longer open on their parent, with that parent as it now stands (each window's
   * reactions judged), before it goes on.
   */
  async function resumedFollowUps(record) {
    if ( !record.resumedFollowUps?.length ) return;
    const due = [];
    record.resumedFollowUps = record.resumedFollowUps.filter(entry => {
      const parent = entry.parent?.id ? activeResolutionExecution(record.state, entry.parent.id)?.state ?? null : null;
      const open = (parent?.metadata?.reactionWindows ?? []).some(window => (window.id === entry.windowId)
        && ![REACTION_WINDOW_STATUS.CLOSED, REACTION_WINDOW_STATUS.CANCELLED].includes(window.status));
      if ( !open ) due.push({...entry, parent: parent ?? entry.parent});
      return open;
    });
    for ( const {state, parent} of due ) {
      try {
        await afterChildResumed({resolutionId: state.id, state, parent, actor: actorForResolutionState(record, state),
          initiatorUserId: childInitiatorUserId(record, state)});
      } catch (error) {
        (logger ?? console).warn("Wild Path | Reaction follow-up failed", error);
      }
    }
  }

  async function sendResolutionResult(record, result={}) {
    if ( record.resultSent ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.COMPLETED,
      duplicate: true,
      state: record.state
    };
    record.resultSent = true;
    // Its creature is still busy until its follow-ups (afterCompleted: what it spent and drew this turn) are written.
    record.followingUp = true;
    try {
      return await publishResolutionResult(record, result);
    } finally {
      record.followingUp = false;
      if ( !record.held ) awaitedIntents.get(record.resolutionId)?.();
      if ( takeBack ) keepForTakeBack(() => takeBack.settled(record));
    }
  }

  async function publishResolutionResult(record, result) {
    const sanitized = sanitizeResolutionResultForTransport({
      state: record.state,
      result,
      authorityUserId: record.authorityUserId,
      initiatorUserId: record.initiatorUserId
    });
    // Two explicit projections: the initiator's full sanitized result travels only on the targeted
    // transport; every connected client gets the allow-listed public projection on the bus.
    const participant = projectResolutionResultForDisclosure(sanitized, DISCLOSURE_CLASSIFICATIONS.PARTICIPANT_PRIVATE);
    const publicResult = projectResolutionResultForDisclosure(sanitized, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
    completedResults.add(record.resolutionId, participant);
    if ( record.onComplete ) await record.onComplete({state: record.state, result: participant});
    let participantSent = null;
    if ( record.initiatorUserId && record.initiatorUserId !== localUserId ) {
      participantSent = await sendEnvelope(createResolutionSocketEnvelope({
        messageType: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_RESULT,
        senderUserId: localUserId,
        recipientUserId: record.initiatorUserId,
        disclosure: DISCLOSURE_CLASSIFICATIONS.PARTICIPANT_PRIVATE,
        resolutionId: record.resolutionId,
        payload: {
          result: participant
        }
      }));
    }
    const envelope = createResolutionSocketEnvelope({
      messageType: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_RESULT,
      senderUserId: localUserId,
      recipientPolicy: "all",
      disclosure: DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE,
      resolutionId: record.resolutionId,
      payload: {
        result: publicResult
      }
    });
    const sent = await sendEnvelope(envelope);
    // Presentation (e.g. a chat card) sees only the public projection, with the rolls its readers may see, and never
    // changes the outcome; it comes before the follow-ups, so their own cards (a fall, a Graze) come after it. A declined
    // Action ("Not now": configurationDeclined) did nothing, so it posts no card.
    if ( (typeof publishResult === "function") && !configurationDeclined(record.state?.configuration) ) {
      try {
        const messageMode = record.options?.context?.messageMode ?? null;
        await publishResult({
          resolutionId: record.resolutionId,
          initiatorUserId: record.initiatorUserId,
          messageMode,
          actor: record.options?.actor ?? null,
          action: record.options?.action ?? null,
          result: projectResolutionResultForCard(sanitized, {messageMode, initiatorUserId: record.initiatorUserId, gmUserIds: gmUserIds()})
        });
      } catch (error) {
        (logger ?? console).warn("Wild Path | Result publication failed", error);
      }
    }
    // Authority follow-ups (e.g. a lasting area's Region) run once the outcome is committed; they never change it.
    if ( (typeof afterCompleted === "function") && (record.state?.status === RESOLUTION_STATE_STATUS.COMPLETED) ) {
      try {
        // `used`: a user's own Action (its intent), not one the authority started itself (an area's tick, a Trigger's);
        // `ownUse`: one the authority ran as part of that creature's own (`holdsActor`: a used Action, a drawn ray).
        const after = await afterCompleted({resolutionId: record.resolutionId, options: record.options, state: record.state,
          used: Boolean(record.intentId), ownUse: record.holdsActor, initiatorUserId: record.initiatorUserId});
        // `holdUntil`: work it started and does not await (the Actions its drawn options use, which wait on prompts), its
        // creature held until it settles; set before `followingUp` clears, so there is no gap.
        if ( typeof after?.holdUntil?.then === "function" ) {
          record.held = true;
          const release = () => {
            record.held = false;
            awaitedIntents.get(record.resolutionId)?.();
          };
          after.holdUntil.then(release, release);
        }
      } catch (error) {
        (logger ?? console).warn("Wild Path | Post-resolution step failed", error);
      }
    }
    // An Action a reaction stopped (Counterspell): the authority's consequences of that, once.
    if ( (typeof afterCancelled === "function") && (record.state?.status === RESOLUTION_STATE_STATUS.CANCELLED) ) {
      try {
        await afterCancelled({resolutionId: record.resolutionId, options: record.options, state: record.state,
          used: Boolean(record.intentId), initiatorUserId: record.initiatorUserId});
      } catch (error) {
        (logger ?? console).warn("Wild Path | Post-cancellation step failed", error);
      }
    }
    const ok = sent.ok && participantSent?.ok !== false;
    return {
      ok,
      code: ok ? MULTIPLAYER_AUTHORITY_CODES.COMPLETED : (participantSent?.ok === false ? participantSent.code : sent.code),
      state: record.state,
      result: participant,
      sent,
      participantSent
    };
  }

  async function sendAuthorityError(record, result, extra={}) {
    // The stage runner may return only FAILED; retain its useful reason without projecting runtime data.
    const stageReason = record.state?.errors?.find(error => typeof error?.reason === "string" && error.reason)?.reason;
    const payload = {
      code: result.code ?? MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_RESOLUTION_FAILED,
      reason: result.reason ?? stageReason?.slice(0, 1024) ?? result.code ?? "Authoritative resolution failed.",
      resolutionId: record.resolutionId,
      status: record.state?.status ?? null,
      ...clonePlainData(extra, "error.extra")
    };
    if ( record.onFailure ) record.onFailure({code: payload.code, reason: payload.reason});
    else await sendError({
      resolutionId: record.resolutionId,
      requestId: extra.requestId ?? null,
      recipientUserId: record.initiatorUserId,
      code: payload.code,
      reason: payload.reason,
      data: payload
    });
    // A failure that stopped the Action (a closed prompt, a failed stage) ends it: an open record would wait forever and
    // keep its creature from acting again.
    if ( record.state && !isTerminalState(record.state) ) {
      record.state = cancelResolutionState(record.state, {code: payload.code, reason: payload.reason});
    }
    if ( record.state && isTerminalState(record.state) ) {
      await sendResolutionResult(record, {ok: false, code: payload.code});
    }
    // One that failed before it had a state has nothing to finish: dropping it frees its creature.
    if ( !record.state ) records.delete(record.resolutionId);
    return {
      ok: false,
      code: payload.code,
      reason: payload.reason,
      state: record.state
    };
  }

  async function sendError({resolutionId, requestId=null, recipientUserId=null, code, reason=null, data={}}={}) {
    const payload = {
      code,
      reason,
      resolutionId,
      requestId,
      data: clonePlainData(data, "resolutionError.data") ?? {}
    };
    pushBounded(errors, {
      type: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_ERROR,
      error: payload
    }, duplicateCacheLimit);
    const envelope = createResolutionSocketEnvelope({
      messageType: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_ERROR,
      senderUserId: localUserId,
      recipientUserId,
      resolutionId,
      requestId,
      payload: {
        ...payload,
        data: sanitizeResolutionErrorDataForTransport(payload.data)
      }
    });
    const sent = await sendEnvelope(envelope);
    return {
      ok: false,
      code,
      reason,
      sent,
      error: payload
    };
  }

  function gmUserIds() {
    return userDirectory().filter(user => user.isGM).map(user => user.id);
  }

  function localRequestContext(record, request, state=record.state) {
    return {
      ...rollContext,
      currentUserId: localUserId,
      // Routed here, whoever the request names (a GM standing in for a user who left).
      expectedChooserUserId: localUserId,
      users: userDirectory(),
      resolutionId: state?.id ?? record.resolutionId,
      parentResolutionId: state?.parentId ?? record.resolutionId,
      requestId: request.id,
      // Released from a Player who left: the prompt can offer to pass it back to them.
      passBackUserId: record.releasedFrom?.get(requestKey(request, state)) ?? null
    };
  }

  function findRecordForResolutionId(resolutionId) {
    const id = stringOrNull(resolutionId);
    if ( !id ) return null;
    const direct = records.get(id);
    if ( direct ) return direct;
    for ( const record of records.values() ) {
      if ( record.knownResolutionIds?.has(id) ) return record;
      const execution = activeResolutionExecution(record.state, id);
      if ( execution ) {
        rememberResolutionState(record, record.state);
        return record;
      }
    }
    return null;
  }

  function completeActiveChildResolution(record, execution) {
    const childState = execution.state;
    const parentState = execution.parent;
    const completed = (record.host && execution.parentPath.length === 1 ? record.host.completeChild : completeChildResolution)({
      parentState,
      childState,
      services: record.services,
      targetActors: record.options.targetActors ?? record.services?.targetActors ?? null,
      failurePolicy: record.services?.reactions?.failurePolicy ?? record.options.reactionFailurePolicy ?? "continue"
    });
    return {
      ...completed,
      // The parent as it resumed, its outcome judged again (afterChildResumed reads it).
      parent: completed.state,
      state: replaceResolutionInTree(record.state, execution.parentPath, completed.state)
    };
  }

  function optionsForResolutionState(record, state) {
    const actor = actorForResolutionState(record, state);
    const action = actionForResolutionState(record, state);
    return {
      ...record.options,
      actor,
      action,
      source: state?.source ?? record.options.source ?? null,
      targets: state?.targets?.length ? state.targets : record.options.targets,
      targetActors: record.options.targetActors ?? record.services?.targetActors ?? null
    };
  }
}

/* -------------------------------------------- */

export async function answerPendingRequestLocally({
  request: pendingRequest,
  promptPorts=[],
  rollProviders=[],
  context={}
}={}) {
  let request = pendingRequest;
  if ( request?.type === RESOLUTION_REQUEST_TYPES.ROLL && rollProviders.length ) {
    const rollRequest = request.payload?.rollRequest ?? null;
    const provided = await executeRollRequest({
      request: rollRequest,
      providers: rollProviders,
      context
    });
    if ( provided.ok ) return {
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      response: {
        resolutionId: request.resolutionId,
        requestId: request.id,
        type: request.type,
        value: withRollerVisibility(provided.result, context),
        metadata: {
          rollProvider: provided.provider
        }
      }
    };
    if ( provided.status !== ROLL_PROVIDER_OUTCOMES.PENDING || !promptPorts.length ) {
      return {
        ok: false,
        code: provided.code ?? MULTIPLAYER_AUTHORITY_CODES.ROLL_FAILED,
        reason: provided.reason ?? "RollProvider failed to produce a result.",
        provided
      };
    }
    // The prompt collects what the deferring provider asked for: physical dice stay "physical".
    request = {...request, metadata: {...(request.metadata ?? {}), rollProvenanceType: provided.provider?.type ?? null}};
  }

  const localState = createResolutionState({
    id: request.resolutionId,
    pendingRequests: [request]
  });
  const coordinator = createChoiceCoordinator({
    promptPorts,
    resume: async ({state, response}) => ({
      ok: true,
      code: MULTIPLAYER_AUTHORITY_CODES.OK,
      state,
      response
    })
  });
  const coordinated = await coordinator.coordinate({
    state: localState,
    context
  });
  if ( !coordinated.ok ) return {
    ok: false,
    code: coordinated.code ?? MULTIPLAYER_AUTHORITY_CODES.PROMPT_FAILED,
    reason: coordinated.reason ?? "PromptPort failed to produce a response.",
    coordinated
  };
  return {
    ok: true,
    code: MULTIPLAYER_AUTHORITY_CODES.OK,
    response: withResponderMode(request?.type === RESOLUTION_REQUEST_TYPES.ROLL
      ? {...coordinated.response, value: withRollerVisibility(coordinated.response?.value, context)}
      : coordinated.response, context)
  };
}

/**
 * One roll outside an Action (a sheet roll), answered on this client as an Action's is: by the dice policy's RollProvider,
 * else the roll prompt (physical dice), a rejected answer asked again. The RollResult, or null when it was not rolled.
 */
export async function answerRollLocally({rollRequest, title=null, promptPorts=[], rollProviders=[], context={}, notify=null}={}) {
  const request = {id: rollRequest.id, resolutionId: rollRequest.resolutionId, type: RESOLUTION_REQUEST_TYPES.ROLL,
    expectedResponseType: "roll-result", payload: {rollRequest}, metadata: {title}};
  const answered = await answerAskingAgain({request, promptPorts, rollProviders, context, notify});
  if ( answered.ok ) return answered.response.value;
  // Closing the prompt is no failure: a roll is a required request, so its close comes back as REQUIRED_REQUEST_CANCELLED.
  if ( !PROMPT_CLOSED_CODES.has(answered.code) ) {
    notify?.({type: "answer-rejected", error: {code: answered.code, reason: answered.reason, requestId: request.id}});
  }
  return null;
}

/**
 * One request answered on this client (answerPendingRequestLocally), a prompted answer the rules reject (a mistyped
 * physical roll: a 3 on 4d6) asked again up to MAX_PROMPT_ATTEMPTS times, its roller told why before each new try;
 * cancelling is final, the last one ends as `ROLL_NOT_ENTERED`, and `stop` (the GM cancelled the Action meanwhile) asks no more. Each single request a user
 * answers comes through here: the authority's own (an Action's, a follow-up's, a trigger's), one routed to another
 * client and a sheet roll, so one bad entry does not end a run whose parent already paid. Saves rolled together keep
 * their own per-row loop in answerSaveBatchLocally.
 */
async function answerAskingAgain({request, notify=null, error={}, stop=null, ...options}) {
  let answered;
  for ( let attempt = 1; attempt <= MAX_PROMPT_ATTEMPTS; attempt++ ) {
    answered = await answerPendingRequestLocally({request, ...options});
    if ( answered.ok || !REPROMPT_CODES.has(answered.code) || stop?.() ) break;
    if ( attempt === MAX_PROMPT_ATTEMPTS ) return {...answered, code: MULTIPLAYER_AUTHORITY_CODES.ROLL_NOT_ENTERED};
    notify?.({type: "answer-rejected", error: {code: answered.code, reason: answered.reason, requestId: request.id, ...error}});
  }
  return answered;
}

/**
 * Two or more saves one client rolls for an Action (the GM's monsters in a Fireball). The roller's `batchSaves` setting
 * (in the roll context) decides:
 * - "never": each is rolled digitally;
 * - "always", or "physical" (the default) under physical dice: one window lists them all (a prompt port's
 *   `requestBatch`). A typed row is taken as rolled, an empty one is rolled digitally, and a row the rules reject is
 *   asked again on its own row.
 * Otherwise null: each is answered on its own, as before. `{ok, responses: Map<requestId, response>}`.
 */
export async function answerSaveBatchLocally({requests=[], promptPorts=[], rollProviders=[], context={}}={}) {
  const physical = context.providerId === "physical-dice";
  const mode = context.batchSaves ?? "physical";
  const port = ((mode === "always") || ((mode === "physical") && physical))
    ? promptPorts.find(entry => typeof entry?.requestBatch === "function") ?? null : null;
  if ( (mode !== "never") && !port ) return null;
  const digital = {rollProviders: rollProviders.filter(provider => provider?.type !== ROLL_PROVENANCE_TYPES.PHYSICAL),
    context: {...context, providerId: null}};
  const typedPort = value => ({id: "batch-saves", type: physical ? ROLL_PROVENANCE_TYPES.PHYSICAL : ROLL_PROVENANCE_TYPES.MANUAL,
    label: "Batch saves", canHandle: () => true, request: async () => ({ok: true, status: "response", value})});
  const responses = new Map();
  let asking = requests;
  for ( let attempt = 1; asking.length; attempt++ ) {
    const typed = port ? await port.requestBatch(asking, context) : asking.map(() => null);
    if ( !typed ) return {ok: false, code: CHOICE_COORDINATOR_CODES.PROMPT_CANCELLED, reason: "The saves were not rolled.",
      requestId: asking[0].id};
    const again = [];
    for ( const [index, request] of asking.entries() ) {
      const answered = typed[index]
        ? await answerPendingRequestLocally({request, promptPorts: [typedPort(typed[index])], context})
        : await answerPendingRequestLocally({request, ...digital});
      if ( answered.ok ) responses.set(request.id, answered.response);
      else if ( typed[index] && REPROMPT_CODES.has(answered.code) && (attempt < MAX_PROMPT_ATTEMPTS) ) again.push(request);
      else return {...answered, requestId: request.id,
        ...((typed[index] && REPROMPT_CODES.has(answered.code)) ? {code: MULTIPLAYER_AUTHORITY_CODES.ROLL_NOT_ENTERED} : {})};
    }
    asking = again;
  }
  return {ok: true, responses};
}

/**
 * The roller's own message mode (V14 `core.messageMode`, from the roll context) travels with their roll;
 * the authority uses it only where the request left visibility to the roller (`system`, e.g. saves).
 */
function withRollerVisibility(value, context) {
  if ( !value || (typeof value !== "object") || (typeof context.messageMode !== "string") ) return value;
  const visibility = normalizeRollVisibility(context.messageMode);
  if ( visibility === ROLL_VISIBILITY.SYSTEM ) return value;
  return {...value, metadata: {...(value.metadata ?? {}), visibility}};
}

/** The responder's own message mode travels with every answer they give (a reaction's card follows it). */
function withResponderMode(response, context) {
  if ( !response || (typeof context?.messageMode !== "string") ) return response;
  return {...response, metadata: {...(response.metadata ?? {}), messageMode: context.messageMode}};
}

function responseFromEnvelope(envelope) {
  const response = envelope.payload?.response ?? envelope.payload;
  return {
    resolutionId: stringOrNull(response?.resolutionId) ?? envelope.resolutionId,
    requestId: stringOrNull(response?.requestId ?? response?.id) ?? envelope.requestId,
    type: stringOrNull(response?.type ?? response?.requestType),
    value: clonePlainData(response?.value ?? response?.result ?? response?.response ?? null, "response.value"),
    metadata: clonePlainData(response?.metadata ?? {}, "response.metadata") ?? {}
  };
}

/** The running state in a resolution's tree (its deepest open child), or the one with `resolutionId`, with the way to it. */
function activeResolutionExecution(rootState, resolutionId=null) {
  const desiredId = stringOrNull(resolutionId);
  let parent = null;
  let parentPath = [];
  for ( let state = rootState; state; state = state.metadata?.activeChildResolution ) {
    const path = [...parentPath, state.id];
    if ( desiredId ? (state.id === desiredId) : !state.metadata?.activeChildResolution ) {
      return {state, parent, path, parentPath, nested: path.length > 1};
    }
    parent = state;
    parentPath = path;
  }
  return null;
}

function replaceResolutionInTree(state, path, replacement) {
  if ( !state || (path.length <= 1) ) return replacement;
  const child = state.metadata?.activeChildResolution;
  if ( !child ) return state;
  return updateResolutionState(state, {metadata: {...state.metadata,
    activeChildResolution: replaceResolutionInTree(child, path.slice(1), replacement)}});
}

function rememberResolutionState(record, state) {
  for ( let current = state; current; current = current.metadata?.activeChildResolution ) record.knownResolutionIds.add(current.id);
}

function requestKey(request, state=null) {
  const resolutionId = stringOrNull(request?.resolutionId ?? state?.id) ?? "resolution:unknown";
  const requestId = stringOrNull(request?.id ?? request?.requestId) ?? "request:unknown";
  return `${resolutionId}:${requestId}`;
}

function actorForResolutionState(record, state) {
  if ( !state ) return null;
  if ( state.id === record.resolutionId ) return record.options.actor ?? null;
  return lookupActorForState(record, state);
}

function lookupActorForState(record, state) {
  const refs = stateSourceRefs(state);
  const sources = [
    record.services?.targetActors,
    record.options?.targetActors,
    record.services?.reactions?.actorDocumentsByActor,
    record.services?.reactions?.actorSystemsByActor
  ];
  for ( const source of sources ) {
    const actor = lookupActorMap(source, refs);
    if ( actor?.system ) return actor;
  }
  return null;
}

function actionForResolutionState(record, state) {
  if ( !state ) return record.options.action ?? null;
  if ( state.id === record.resolutionId ) return record.options.action ?? state.input?.action ?? actionFromStateDefinition(state);
  return state.input?.action ?? actionFromStateDefinition(state) ?? null;
}

function actionFromStateDefinition(state) {
  const definition = state?.actionDefinition ?? null;
  if ( !definition ) return null;
  return {
    id: stringOrNull(state.input?.action?.id ?? definition.id),
    uuid: stringOrNull(state.input?.action?.uuid ?? definition.uuid ?? definition.ref ?? definition.id),
    type: stringOrNull(state.input?.action?.type) ?? "action",
    name: stringOrNull(state.input?.action?.name ?? definition.label ?? definition.name ?? definition.id) ?? "Action",
    system: {
      ...(state.input?.action?.system ?? {}),
      definition
    }
  };
}

function sourceControllerUserIdsForRequest(record, request, state=null) {
  const refs = uniqueStrings([
    ...requestSourceRefs(request),
    ...stateSourceRefs(state)
  ]);
  const perSource = lookupControllerUserIds(record.requestContext.sourceControllerUserIdsBySourceRef, refs);
  if ( perSource.length ) return perSource;
  const reactionSource = lookupControllerUserIds(record.services?.reactions?.controllerUserIdsByActor, refs);
  if ( reactionSource.length ) return reactionSource;
  const targetFallback = lookupControllerUserIds(record.requestContext.targetControllerUserIdsByTargetRef, refs);
  if ( targetFallback.length ) return targetFallback;
  return uniqueStrings(record.requestContext.sourceControllerUserIds ?? []);
}

function targetControllerUserIdsForRequest(record, request, state=null) {
  // The creature it asks first: a saving throw's roller is its roll's source (its target is the Action's user), any other
  // request's its target (a Legendary Resistance's saver). Its own controllers, an Action's target's or a reaction's
  // creature's, so a reaction's caster that was its Action's target is never asked for another's save.
  const rollRequest = request?.payload?.rollRequest;
  const asked = ((rollRequest?.type === ROLL_TYPES.SAVING_THROW) || rollRequest?.metadata?.targetCheck) ? refsFromObject(rollRequest.source) : requestTargetRefs(request);
  const maps = [record.requestContext.targetControllerUserIdsByTargetRef, record.services?.reactions?.controllerUserIdsByActor];
  for ( const map of maps ) {
    const own = lookupControllerUserIds(map, asked);
    if ( own.length ) return own;
  }
  // Listed with no player, it is the GM's: never its attacker's player, who may be a target of the same Action too.
  if ( maps.some(map => lookupByRefs(map, asked)) ) return [];
  const refs = uniqueStrings([
    ...requestTargetRefs(request),
    ...requestSourceRefs(request),
    ...stateSourceRefs(state)
  ]);
  const perTarget = lookupControllerUserIds(record.requestContext.targetControllerUserIdsByTargetRef, refs);
  if ( perTarget.length ) return perTarget;
  return uniqueStrings(record.requestContext.targetControllerUserIds ?? []);
}

function requestSourceRefs(request) {
  return uniqueStrings([
    ...refsFromObject(request?.source),
    ...refsFromObject(request?.payload?.source),
    ...refsFromObject(request?.payload?.rollRequest?.source),
    ...refsFromObject(request?.metadata?.source)
  ]);
}

function requestTargetRefs(request) {
  const targets = [
    request?.target,
    request?.payload?.target,
    request?.payload?.rollRequest?.target,
    ...(Array.isArray(request?.targets) ? request.targets : []),
    ...(Array.isArray(request?.payload?.targets) ? request.payload.targets : [])
  ];
  return uniqueStrings(targets.flatMap(refsFromObject));
}

function stateSourceRefs(state) {
  return uniqueStrings([
    ...refsFromObject(state?.source),
    ...refsFromObject(state?.input?.source),
    ...refsFromObject(state?.actionContext?.source)
  ]);
}

function refsFromObject(value) {
  if ( !value || typeof value !== "object" ) return [];
  const actorId = stringOrNull(value.actorId ?? value.id);
  // Its own uuid first: unlinked Tokens share their base Actor's id, which may name another of them (the Action's target).
  return uniqueStrings([
    value.actorRef,
    value.ref,
    value.uuid,
    actorId,
    actorId ? `actor:${actorId}` : null
  ]);
}

function lookupControllerUserIds(source, refs) {
  const value = lookupByRefs(source, refs);
  return uniqueStrings(value);
}

function lookupActorMap(source, refs) {
  const value = lookupByRefs(source, refs);
  if ( value ) return value;
  if ( source?.system && actorMatchesRefs(source, refs) ) return source;
  if ( Array.isArray(source) ) return source.find(entry => actorMatchesRefs(entry, refs)) ?? null;
  return null;
}

function lookupByRefs(source, refs) {
  if ( !source ) return null;
  const keys = expandedRefKeys(refs);
  if ( typeof source === "function" ) {
    for ( const key of keys ) {
      const value = source({actorId: key.replace(/^actor:/, ""), actorRef: key, ref: key, uuid: key});
      if ( value ) return value;
    }
    return null;
  }
  if ( source instanceof Map ) {
    for ( const key of keys ) {
      const value = source.get(key);
      if ( value ) return value;
    }
    return null;
  }
  if ( typeof source !== "object" || Array.isArray(source) ) return null;
  for ( const key of keys ) {
    const value = source[key];
    if ( value ) return value;
  }
  return null;
}

function actorMatchesRefs(actor, refs) {
  if ( !actor ) return false;
  const actorRefs = expandedRefKeys([
    actor.id,
    actor.actorId,
    actor.uuid,
    actor.actorRef,
    actor.ref
  ]);
  return expandedRefKeys(refs).some(ref => actorRefs.includes(ref));
}

function expandedRefKeys(refs) {
  return uniqueStrings(normalizeArray(refs).flatMap(ref => {
    const value = stringOrNull(ref);
    if ( !value ) return [];
    const withoutActorPrefix = value.replace(/^actor:/, "");
    return [
      value,
      withoutActorPrefix,
      `actor:${withoutActorPrefix}`
    ];
  }));
}

function uniqueStrings(values=[]) {
  return [...new Set(normalizeArray(values).map(stringOrNull).filter(Boolean))];
}

function isTerminalState(state) {
  return [
    RESOLUTION_STATE_STATUS.COMPLETED,
    RESOLUTION_STATE_STATUS.FAILED,
    RESOLUTION_STATE_STATUS.CANCELLED
  ].includes(state?.status);
}

/** One creature: a synthetic Token Actor resolved again by its uuid may be another instance. */
function sameActor(a, b) {
  return (a === b) || (Boolean(a?.uuid) && (a.uuid === b?.uuid));
}

function failure(code, reason, data={}) {
  return {
    ok: false,
    code,
    reason,
    ...clonePlainData(data, "failure")
  };
}

function createResolutionId(prefix) {
  return `${prefix}:${Math.random().toString(36).slice(2, 10)}`;
}
