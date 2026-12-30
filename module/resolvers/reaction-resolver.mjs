import {summarizeNestedChildOutcome} from "../helpers/nested-child-outcome.mjs";
import {
  AUTOMATION_CODES,
  AUTOMATION_EVENT_TYPES,
  collectReactionWindows,
  reactionPolicyOf
} from "../helpers/automation-events.mjs";
import {ACTION_CHOICE_TYPES, discoverActionConfigurationChoices} from "../helpers/action-configuration.mjs";
import {withEventNumbers} from "../helpers/value-expressions.mjs";
import {
  RESOLUTION_REQUEST_TYPES,
  RESOLUTION_STATE_STATUS,
  cancelResolutionState,
  createChildResolutionState,
  completeResolutionStage,
  continueResolutionStage,
  createResolutionPipelineStage,
  createResolutionRequest,
  createResolutionState,
  failResolutionState,
  failResolutionStage,
  updateResolutionState,
  validateResolutionStateSerializable,
  waitResolutionStage
} from "../helpers/resolution-state.mjs";
import {reactionMatters, reactionsMatterTogether} from "./reaction-relevance.mjs";
import {clonePlain, normalizeArray, stringOrNull, uniqueStrings} from "../helpers/values.mjs";

export const REACTION_WINDOW_SCHEMA_VERSION = 1;

export const REACTION_WINDOW_TIMINGS = Object.freeze({
  AFTER_ACTION_DECLARED: "after-action-declared",
  // Once its ability check succeeds (Cutting Words).
  AFTER_CHECK_OUTCOME: "after-check-outcome",
  AFTER_OUTCOME: "after-outcome",
  BEFORE_DAMAGE: "before-damage",
  // Once it is known who an Action pushes, before its Tokens move (Dwarven Plate).
  BEFORE_PUSH: "before-push",
  // Once its damage is planned: "when you take damage from a creature" (Hellish Rebuke).
  AFTER_DAMAGE: "after-damage",
  // Once its damage is planned, when a reaction's reduction took some off: "if you reduce the damage to 0" (Deflect Attacks).
  AFTER_DAMAGE_REDUCED: "after-damage-reduced",
  BEFORE_COMMIT: "before-commit"
});

export const REACTION_WINDOW_STATUS = Object.freeze({
  OPEN: "open",
  WAITING: "waiting",
  RESOLVING: "resolving",
  CLOSED: "closed",
  CANCELLED: "cancelled"
});

export const REACTION_CHOICE_DECISIONS = Object.freeze({
  USE: "use",
  DECLINE: "decline"
});

export const REACTION_PARENT_DIRECTIVES = Object.freeze({
  CONTINUE: "continue",
  CANCEL_PARENT: "cancel-parent",
  REEVALUATE: "reevaluate",
  // A rider on the Action it answers (its definition's `rider`): its parent's re-evaluation applies it.
  AUGMENT: "augment"
});

export const REACTION_RESOLVER_CODES = Object.freeze({
  OK: "OK",
  WAITING: "WAITING",
  NO_CANDIDATES: "NO_CANDIDATES",
  REQUEST_MISMATCH: "REQUEST_MISMATCH",
  CANDIDATE_NOT_FOUND: "CANDIDATE_NOT_FOUND",
  CANDIDATE_HANDLED: "CANDIDATE_HANDLED",
  CHILD_RESOLUTION_CREATED: "CHILD_RESOLUTION_CREATED",
  CHILD_RESOLUTION_ALREADY_COMPLETED: "CHILD_RESOLUTION_ALREADY_COMPLETED",
  CHILD_RESOLUTION_FAILED: "CHILD_RESOLUTION_FAILED",
  PARENT_CANCELLED: "PARENT_CANCELLED",
  NON_SERIALIZABLE_REACTION_STATE: "NON_SERIALIZABLE_REACTION_STATE"
});

/* -------------------------------------------- */

/** @param {import("./triggered-event-host.mjs").ReactionStageOptions} [options] */
export function createReactionWindowStage({
  id,
  timing=REACTION_WINDOW_TIMINGS.AFTER_OUTCOME,
  event=null,
  eventSelector=null,
  discovery=null,
  createChildState=null,
  metadata={}
}={}) {
  return createResolutionPipelineStage({
    id,
    metadata: {
      timing,
      reactionWindow: true,
      ...(clonePlain(metadata) ?? {})
    },
    run(state, services={}) {
      const selectedEvent = typeof eventSelector === "function" ? eventSelector(state, services) : event;
      if ( !selectedEvent ) return continueResolutionStage({state});
      const options = reactionDiscoveryOptions({discovery, state, services, event: selectedEvent});
      const accepted = latestReactionChoiceResponse(state, {
        stageId: id,
        windowId: reactionWindowId({parent: state, timing, event: selectedEvent})
      });

      const answer = (request, response) => {
        state = updateResolutionState(state, {metadata: {...state.metadata,
          handledReactionRequestIds: [...(state.metadata.handledReactionRequestIds ?? []), request.id]}});
        // A factory its discovery supplies (the Foundry reaction services') wins, and gets the services too: its child adds
        // the Actors its commit reaches (a concentration's holders) to their `targetActors`.
        const childFactory = options.createChildState ?? createChildState;
        const stageChildStateFactory = typeof childFactory === "function"
          ? (context) => childFactory({...context, services, event: selectedEvent, timing})
          : null;
        const resolved = resolveReactionChoiceResponse({
          state: updateResolutionState(state, {pendingRequests: [request]}),
          response,
          event: selectedEvent,
          timing,
          stageId: id,
          ...options,
          createChildState: stageChildStateFactory
        });
        if ( !resolved.ok && !resolved.childState && !resolved.waiting ) {
          return failResolutionStage({
            state: resolved.state ?? state,
            code: resolved.code,
            reason: resolved.reason,
            data: resolved
          });
        }
        if ( resolved.waiting ) return always(resolved) ?? waitResolutionStage({
          state: resolved.state,
          request: resolved.request,
          reason: "Reaction window advanced to the next eligible reactor.",
          data: {
            reactionWindowId: resolved.window?.id ?? null
          }
        });
        if ( resolved.childState ) return completeResolutionStage({
          state: resolved.state,
          status: RESOLUTION_STATE_STATUS.PAUSED,
          code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_CREATED,
          data: {
            reactionWindowId: resolved.window.id,
            childResolutionId: resolved.childState.id
          }
        });
        return continueResolutionStage({
          state: resolved.state,
          data: {
            reactionWindowId: resolved.window?.id ?? null
          }
        });
      };
      // A reaction set to "Always" answers its own offer: the first such candidate is used, with no prompt.
      const always = offer => {
        const candidate = offer.waiting ? offer.offeredCandidates?.find(entry => entry.policy === "always") : null;
        if ( !candidate ) return null;
        state = offer.state;
        return answer(offer.request, {resolutionId: offer.state.id, requestId: offer.request.id,
          value: {decision: REACTION_CHOICE_DECISIONS.USE, candidateId: candidate.id}});
      };
      if ( accepted ) return answer(accepted.request, accepted.response);

      const planned = planReactionWindow({
        parentState: state,
        windowId: reactionWindowId({parent: state, timing, event: selectedEvent}),
        event: selectedEvent,
        timing,
        stageId: id,
        ...options
      });
      if ( planned.waiting ) return always(planned) ?? waitResolutionStage({
        state: planned.state,
        request: planned.request,
        reason: "Reaction choice is required before this window can close.",
        data: {
          reactionWindowId: planned.window.id,
          candidateCount: planned.candidates.length
        }
      });
      return continueResolutionStage({
        state: planned.state,
        data: {
          reactionWindowId: planned.window?.id ?? null,
          candidateCount: planned.candidates?.length ?? 0
        }
      });
    }
  });
}

/* -------------------------------------------- */

export function discoverReactionCandidates({
  event,
  timing=null,
  triggers=[],
  resourcesByActor={},
  actionDefinitionsById={},
  controllerUserIdsByActor={},
  context={},
  usedTriggerIds=[],
  handledCandidateIds=[],
  policies={},
  ordering={}
}={}) {
  const handled = new Set(uniqueStrings(handledCandidateIds));
  const discovery = collectReactionWindows({
    triggers,
    event,
    resourcesByActor,
    context,
    usedTriggerIds,
    policies
  });
  const candidates = [];
  const rejected = [...(discovery.rejected ?? [])];

  // A Trigger never answers the damage its own Action deals, nor damage that Action brings back ("when you deal damage, 1
  // Fire damage"; two creatures' thorns): each identity it was used under (reactionTriggerIdentity) starts with its id.
  const answered = window => (event?.type === AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED)
    && usedTriggerIds.some(id => String(id).startsWith(`${window.triggerId}:event:`));

  for ( const window of discovery.windows ?? [] ) {
    if ( answered(window) ) {
      rejected.push({ok: false, code: AUTOMATION_CODES.ALREADY_USED, triggerId: window.triggerId, eventId: window.eventId ?? null});
      continue;
    }
    const actionDefinition = resolveActionDefinition(window, actionDefinitionsById);
    const candidate = createReactionCandidate({
      window,
      timing,
      actionDefinition,
      controllerUserIdsByActor
    });
    if ( handled.has(candidate.id) ) {
      rejected.push({
        ok: false,
        code: REACTION_RESOLVER_CODES.CANDIDATE_HANDLED,
        triggerId: candidate.triggerId,
        eventId: candidate.eventId,
        candidateId: candidate.id
      });
      continue;
    }
    candidates.push(candidate);
  }

  return {
    ok: true,
    code: REACTION_RESOLVER_CODES.OK,
    candidates: candidates.sort((a, b) => compareReactionCandidates(a, b, ordering)),
    rejected
  };
}

/* -------------------------------------------- */

/**
 * Whether its creature has already used `candidate`'s once-key (`payload.once`) in this window as often as `uses` allows:
 * an automatic one too, and one that became eligible only through the first (a sleeper its own damage woke).
 */
function onceKeyUsedUp(window, candidate) {
  const {key, uses} = candidate.payload?.once ?? {};
  if ( !key || !window ) return false;
  const used = (window.candidates ?? []).filter(other => (window.resolvedCandidateIds ?? []).includes(other.id)
    && (other.payload?.once?.key === key) && (other.reactor?.actorId === candidate.reactor?.actorId));
  return used.length >= (Number(uses) || 1);
}

/**
 * The reactions offered now: one set to "When it matters" only when it could change what it answers, alone or, when nothing
 * else is offered, together with another creature's.
 */
function worthAsking(candidates, event, systemOf) {
  const held = new Map(candidates.filter(candidate => candidate.policy === "matters")
    .map(candidate => [candidate, relevanceFacts(candidate, event, systemOf)]));
  const asked = candidates.filter(candidate => !held.has(candidate) || reactionMatters(candidate.actionDefinition, event, held.get(candidate)));
  if ( asked.length || (held.size < 2) ) return asked;
  const together = new Set(reactionsMatterTogether([...held.values()], event));
  return candidates.filter(candidate => together.has(held.get(candidate)));
}

/** What reactionMatters needs to know of a candidate. */
function relevanceFacts(candidate, event, systemOf) {
  const definition = candidate.actionDefinition;
  const reactorId = candidate.reactor?.tokenId ?? null;
  const levels = Object.assign({}, ...normalizeArray(definition?.configuration).map(choice => choice.levelByResourceId ?? {}));
  const later = ["creatures", "around"].includes(definition?.targetChoice?.from);
  const slots = slotOptions(candidate, systemOf).map(({slot}) => Number(levels[slot?.resourceId]));
  return {definition, reactorId, helpedId: later ? null : reactionTargetTokenId(definition, reactorId, event),
    actorSystem: systemOf?.(reactorId) ?? null,
    // A slot of no told level leaves the most it can do unknown.
    castLevels: slots.every(level => level > 0) ? slots : []};
}

export function planReactionWindow({
  parentState=null,
  state=null,
  event,
  timing=REACTION_WINDOW_TIMINGS.AFTER_OUTCOME,
  stageId=null,
  triggers=[],
  resourcesByActor={},
  actionDefinitionsById={},
  controllerUserIdsByActor={},
  context={},
  usedTriggerIds=[],
  handledCandidateIds=[],
  policies={},
  ordering={},
  windowId=null,
  metadata={}
}={}) {
  const parent = createResolutionState(parentState ?? state);
  const explicitWindowId = stringOrNull(windowId);
  const existingWindow = explicitWindowId ? findReactionWindow(parent, explicitWindowId) : null;
  const handled = uniqueStrings([
    ...handledCandidateIds,
    ...(existingWindow?.handledCandidateIds ?? [])
  ]);
  const discovery = discoverReactionCandidates({
    event,
    timing,
    triggers,
    resourcesByActor,
    actionDefinitionsById,
    controllerUserIdsByActor,
    context,
    usedTriggerIds: uniqueStrings([...usedTriggerIds, ...(parent.triggerIdentities ?? [])]),
    handledCandidateIds: handled,
    policies,
    ordering
  });
  const id = explicitWindowId ?? existingWindow?.id ?? reactionWindowId({parent, timing, event});
  const able = discovery.candidates.filter(candidate => !onceKeyUsedUp(existingWindow, candidate)).map(candidate => ({
    ...candidate,
    reactionWindowId: id
  }));
  // One held back is kept with the window, unasked, so it is judged again when another reaction changes the numbers.
  const candidates = worthAsking(able, event, context?.systemOf);
  const window = createReactionWindowState({
    ...(existingWindow ?? {}),
    id,
    parentResolutionId: parent.id,
    timing,
    status: candidates.length ? REACTION_WINDOW_STATUS.WAITING : REACTION_WINDOW_STATUS.CLOSED,
    event,
    candidates: mergeCandidates(existingWindow?.candidates ?? [], able),
    discoveredCandidateIds: uniqueStrings([
      ...(existingWindow?.discoveredCandidateIds ?? []),
      ...candidates.map(candidate => candidate.id)
    ]),
    offeredCandidateIds: existingWindow?.offeredCandidateIds ?? [],
    handledCandidateIds: handled,
    declinedCandidateIds: existingWindow?.declinedCandidateIds ?? [],
    resolvedCandidateIds: existingWindow?.resolvedCandidateIds ?? [],
    childResolutionIds: existingWindow?.childResolutionIds ?? [],
    trace: [
      ...(existingWindow?.trace ?? []),
      {
        code: candidates.length ? REACTION_RESOLVER_CODES.WAITING : REACTION_RESOLVER_CODES.NO_CANDIDATES,
        candidateCount: candidates.length
      }
    ],
    metadata: {
      ...(existingWindow?.metadata ?? {}),
      ...clonePlain(metadata)
    }
  });

  if ( !candidates.length ) {
    const nextState = putReactionWindow(parent, window);
    return {
      ok: true,
      code: REACTION_RESOLVER_CODES.NO_CANDIDATES,
      waiting: false,
      state: appendReactionTrace(nextState, {
        stageId,
        code: REACTION_RESOLVER_CODES.NO_CANDIDATES,
        reason: "No eligible reactions were discovered for this window.",
        data: {reactionWindowId: id}
      }),
      window,
      candidates: [],
      rejected: discovery.rejected
    };
  }

  const offeredCandidates = nextOfferGroup(candidates);
  const offeredCandidateIds = uniqueStrings([
    ...window.offeredCandidateIds,
    ...offeredCandidates.map(candidate => candidate.id)
  ]);
  const waitingWindow = createReactionWindowState({
    ...window,
    offeredCandidateIds,
    status: REACTION_WINDOW_STATUS.WAITING,
    trace: [
      ...window.trace,
      {
        code: REACTION_RESOLVER_CODES.WAITING,
        offeredCandidateIds: offeredCandidates.map(candidate => candidate.id)
      }
    ]
  });
  const request = createReactionChoiceRequest({
    parentState: parent,
    window: waitingWindow,
    stageId,
    candidates: offeredCandidates,
    systemOf: context?.systemOf
  });
  const nextState = appendReactionTrace(updateResolutionState(putReactionWindow(parent, waitingWindow), {
    status: RESOLUTION_STATE_STATUS.AWAITING_CHOICE,
    currentStageId: stageId ?? parent.currentStageId,
    pendingRequests: [request]
  }), {
    stageId,
    code: REACTION_RESOLVER_CODES.WAITING,
    reason: "Reaction window is waiting for a controller choice.",
    requestIds: [request.id],
    data: {
      reactionWindowId: id,
      offeredCandidateIds
    }
  });

  return {
    ok: true,
    code: REACTION_RESOLVER_CODES.WAITING,
    waiting: true,
    state: nextState,
    window: waitingWindow,
    request,
    candidates,
    offeredCandidates,
    rejected: discovery.rejected
  };
}

/* -------------------------------------------- */

export function resolveReactionChoiceResponse({
  parentState=null,
  state=null,
  response,
  event=null,
  timing=null,
  stageId=null,
  triggers=[],
  resourcesByActor={},
  actionDefinitionsById={},
  controllerUserIdsByActor={},
  context={},
  usedTriggerIds=[],
  policies={},
  ordering={},
  childResolutionId=null,
  createChildState=null,
  metadata={}
}={}) {
  const parent = createResolutionState(parentState ?? state);
  const normalized = normalizeReactionResponse(response);
  const request = parent.pendingRequests.find(candidate => {
    if ( candidate.type !== RESOLUTION_REQUEST_TYPES.REACTION_CHOICE ) return false;
    if ( normalized.resolutionId && candidate.resolutionId !== normalized.resolutionId ) return false;
    return candidate.id === normalized.requestId;
  });
  if ( !request ) return {
    ok: false,
    code: REACTION_RESOLVER_CODES.REQUEST_MISMATCH,
    reason: "Reaction response did not match a pending reaction-choice request.",
    state: parent
  };

  const window = findReactionWindow(parent, request.payload?.reactionWindowId);
  if ( !window ) return {
    ok: false,
    code: REACTION_RESOLVER_CODES.REQUEST_MISMATCH,
    reason: "Reaction response references an unknown reaction window.",
    state: parent
  };

  if ( normalized.decision === REACTION_CHOICE_DECISIONS.DECLINE ) {
    const declinedIds = request.validation?.candidateIds ?? request.payload?.candidates?.map(candidate => candidate.id) ?? [];
    const declinedWindow = createReactionWindowState({
      ...window,
      status: REACTION_WINDOW_STATUS.OPEN,
      handledCandidateIds: uniqueStrings([...window.handledCandidateIds, ...declinedIds]),
      declinedCandidateIds: uniqueStrings([...window.declinedCandidateIds, ...declinedIds]),
      trace: [
        ...window.trace,
        {
          code: REACTION_RESOLVER_CODES.OK,
          decision: REACTION_CHOICE_DECISIONS.DECLINE,
          declinedCandidateIds: uniqueStrings(declinedIds)
        }
      ]
    });
    const afterDecline = updateResolutionState(putReactionWindow(parent, declinedWindow), {
      status: RESOLUTION_STATE_STATUS.RUNNING,
      pendingRequests: []
    });
    return planReactionWindow({
      parentState: afterDecline,
      event: event ?? declinedWindow.event,
      timing: timing ?? declinedWindow.timing,
      stageId: stageId ?? request.stageId,
      triggers,
      resourcesByActor,
      actionDefinitionsById,
      controllerUserIdsByActor,
      context,
      usedTriggerIds,
      policies,
      ordering,
      windowId: declinedWindow.id,
      metadata
    });
  }

  const candidateId = normalized.candidateId;
  const candidate = candidateById(window, candidateId);
  if ( !candidate || !(request.validation?.candidateIds ?? []).includes(candidateId) ) return {
    ok: false,
    code: REACTION_RESOLVER_CODES.CANDIDATE_NOT_FOUND,
    reason: "Reaction response selected a candidate that was not offered by this request.",
    state: parent,
    candidateId
  };
  if ( window.handledCandidateIds.includes(candidateId) ) return {
    ok: false,
    code: REACTION_RESOLVER_CODES.CANDIDATE_HANDLED,
    reason: "Reaction candidate has already been handled for this window.",
    state: parent,
    candidate
  };

  const child = createReactionChildResolution({
    parentState: parent,
    candidate,
    childResolutionId,
    createChildState,
    metadata
  });
  if ( !child.ok ) return {
    ...child,
    state: parent
  };
  // The landing its chooser clicked for its aimed push, from their client: the forced-movement adapter checks it.
  const aim = requestSafeCandidate(candidate, window.event).aim;
  const point = normalized.value?.point;
  if ( aim && Number.isFinite(Number(point?.x)) && Number.isFinite(Number(point?.y)) ) child.state = updateResolutionState(child.state, {
    input: {...child.state.input, pushTo: {tokenId: aim.tokenId, x: Number(point.x), y: Number(point.y)}}});
  // The slot its chooser picked with it (slotOptions): checked as an answer to its Action's own question is.
  const choices = normalized.value?.configuration?.choices;
  if ( choices ) child.state = updateResolutionState(child.state, {input: {...child.state.input, configuration: {choices: clonePlain(choices)}}});

  const resolvingWindow = createReactionWindowState({
    ...window,
    status: REACTION_WINDOW_STATUS.RESOLVING,
    chosenCandidateId: candidateId,
    handledCandidateIds: uniqueStrings([...window.handledCandidateIds, candidateId]),
    resolvedCandidateIds: uniqueStrings([...window.resolvedCandidateIds, candidateId]),
    childResolutionIds: uniqueStrings([...window.childResolutionIds, child.state.id]),
    trace: [
      ...window.trace,
      {
        code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_CREATED,
        decision: REACTION_CHOICE_DECISIONS.USE,
        candidateId,
        childResolutionId: child.state.id
      }
    ]
  });
  const parentWithWindow = putReactionWindow(parent, resolvingWindow);
  const nextState = appendReactionTrace(updateResolutionState(parentWithWindow, {
    status: RESOLUTION_STATE_STATUS.PAUSED,
    pendingRequests: [],
    metadata: {
      ...parentWithWindow.metadata,
      activeChildResolution: child.state
    },
    results: {
      ...parent.results,
      reactions: upsertReactionResult(parent.results?.reactions, {
        windowId: resolvingWindow.id,
        status: resolvingWindow.status,
        chosenCandidateId: candidateId,
        childResolutionId: child.state.id,
        candidate: requestSafeCandidate(candidate, window.event)
      })
    }
  }), {
    stageId: request.stageId,
    code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_CREATED,
    reason: "Reaction choice created a child resolution; parent remains paused.",
    data: {
      reactionWindowId: resolvingWindow.id,
      candidateId,
      childResolutionId: child.state.id
    }
  });

  return {
    ok: true,
    code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_CREATED,
    state: nextState,
    window: resolvingWindow,
    candidate,
    childState: child.state
  };
}

/* -------------------------------------------- */

export function createReactionChildResolution({
  parentState,
  candidate,
  childResolutionId=null,
  createChildState=null,
  metadata={}
}={}) {
  const parent = createResolutionState(parentState);
  const child = createChildResolutionState(parent, {
    id: childResolutionId,
    relationship: "reaction",
    sourceEvent: candidate?.event ?? null,
    actionDefinition: candidate?.actionDefinition ?? candidate?.action ?? null,
    input: {
      reactionWindowId: candidate?.reactionWindowId ?? null,
      reactionCandidateId: candidate?.id ?? null,
      triggerId: candidate?.triggerId ?? null,
      reactor: candidate?.reactor ?? null,
      selectedPaymentOption: candidate?.selectedPaymentOption ?? null
    },
    metadata: {
      ...(clonePlain(metadata) ?? {}),
      reactionWindowId: candidate?.reactionWindowId ?? null,
      reactionCandidateId: candidate?.id ?? null,
      triggerId: candidate?.triggerId ?? null,
      reactor: candidate?.reactor ?? null
    },
    triggerIdentity: reactionTriggerIdentity(candidate)
  });
  if ( !child.ok ) return {
    ok: false,
    code: child.code,
    reason: child.reason,
    state: null,
    child
  };
  if ( typeof createChildState !== "function" ) return {
    ok: true,
    code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_CREATED,
    state: child.state
  };

  let made;
  try {
    const created = createChildState({
      parentState: parent,
      candidate,
      baseChildState: child.state
    });
    made = createResolutionState(created?.state ?? created);
  } catch (error) {
    // Impossible by now (`impossible`: a creature it needs is gone): the reaction alone fails, before it pays, and what it
    // answers goes on. Its chooser is told (the coordinator's tellFailedReaction). Any other error is a fault, and stops all.
    if ( error?.impossible !== true ) throw error;
    made = failResolutionState(child.state, {code: error.code, reason: error.message});
  }
  // An attack that knocks out does so with what its own creature adds on the hit (a smite) too.
  const added = parent.input?.context?.knockOut && parent.source?.tokenId && (made.source?.tokenId === parent.source.tokenId)
    && !made.actionDefinition?.attack;
  const state = added ? updateResolutionState(made, {input: {...made.input, context: {...made.input?.context, knockOut: true}}}) : made;
  const validation = validateResolutionStateSerializable(state);
  if ( !validation.ok ) return {
    ok: false,
    code: REACTION_RESOLVER_CODES.NON_SERIALIZABLE_REACTION_STATE,
    reason: validation.reason,
    state: null,
    validation
  };
  return {
    ok: true,
    code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_CREATED,
    state
  };
}

/* -------------------------------------------- */

export function completeReactionChildResolution({
  parentState,
  childState=null,
  childResult=null,
  windowId=null,
  directive=null,
  reevaluate=null,
  failurePolicy="continue",
  metadata={}
}={}) {
  const parent = createResolutionState(parentState);
  const child = childState ? createResolutionState(childState) : null;
  const resolvedWindowId = windowId
    ?? child?.metadata?.reactionWindowId
    ?? childResult?.reactionWindowId
    ?? null;
  const window = findReactionWindow(parent, resolvedWindowId);
  if ( !window ) return {
    ok: false,
    code: REACTION_RESOLVER_CODES.REQUEST_MISMATCH,
    reason: "Completed reaction child does not match an open parent reaction window.",
    state: parent
  };

  const childResolutionId = stringOrNull(child?.id ?? childResult?.resolutionId);
  if (
    childResolutionId
    && window.childResolutionIds.length
    && !window.childResolutionIds.includes(childResolutionId)
  ) return {
    ok: false,
    code: REACTION_RESOLVER_CODES.REQUEST_MISMATCH,
    reason: "Completed reaction child does not belong to the parent reaction window.",
    state: parent,
    window
  };

  const activeChildResolutionId = stringOrNull(parent.metadata?.activeChildResolution?.id);
  if (
    [REACTION_WINDOW_STATUS.CLOSED, REACTION_WINDOW_STATUS.CANCELLED].includes(window.status)
    && (!activeChildResolutionId || activeChildResolutionId === childResolutionId)
  ) return {
    ok: ![RESOLUTION_STATE_STATUS.FAILED, RESOLUTION_STATE_STATUS.CANCELLED].includes(parent.status),
    code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_ALREADY_COMPLETED,
    reason: "Reaction child completion was already applied to the parent resolution.",
    duplicate: true,
    state: parent,
    window
  };

  const childStatus = child?.status ?? childResult?.status ?? null;
  const childFailed = [RESOLUTION_STATE_STATUS.FAILED, RESOLUTION_STATE_STATUS.CANCELLED].includes(childStatus)
    || childResult?.ok === false;
  const childOutcome = summarizeNestedChildOutcome(child, childResult);
  if ( childFailed && failurePolicy === "cancel-parent" ) {
    const failedWindow = createReactionWindowState({
      ...window,
      status: REACTION_WINDOW_STATUS.CANCELLED,
      trace: [
        ...window.trace,
        {
          code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_FAILED,
          childResolutionId,
          childStatus,
          directive: {type: REACTION_PARENT_DIRECTIVES.CANCEL_PARENT},
          failurePolicy
        }
      ],
      metadata: {
        ...window.metadata,
        ...(clonePlain(metadata) ?? {})
      }
    });
    const retained = updateResolutionState(parent, {results: {
      ...parent.results,
      reactions: upsertReactionResult(parent.results?.reactions, {
        windowId: failedWindow.id, status: failedWindow.status,
        chosenCandidateId: failedWindow.chosenCandidateId,
        childResolutionId, childStatus, childFailed, childOutcome
      })
    }});
    const cancelled = cancelResolutionState(clearActiveReactionChild(putReactionWindow(retained, failedWindow)), {
      stageId: parent.currentStageId,
      code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_FAILED,
      reason: childResult?.reason ?? "Reaction child resolution failed.",
      data: {
        reactionWindowId: window.id,
        childResolutionId
      }
    });
    return {
      ok: false,
      code: REACTION_RESOLVER_CODES.CHILD_RESOLUTION_FAILED,
      state: cancelled,
      window: failedWindow
    };
  }

  const normalizedDirective = normalizeParentDirective(directive ?? child?.results?.parentDirective ?? childResult?.directive);
  const closedWindow = createReactionWindowState({
    ...window,
    status: normalizedDirective.type === REACTION_PARENT_DIRECTIVES.CANCEL_PARENT
      ? REACTION_WINDOW_STATUS.CANCELLED
      : REACTION_WINDOW_STATUS.CLOSED,
    trace: [
      ...window.trace,
      {
        code: childFailed ? REACTION_RESOLVER_CODES.CHILD_RESOLUTION_FAILED : REACTION_RESOLVER_CODES.OK,
        childResolutionId,
        childStatus,
        directive: normalizedDirective
      }
    ],
    metadata: {
      ...window.metadata,
      ...(clonePlain(metadata) ?? {})
    }
  });

  let nextState = updateResolutionState(clearActiveReactionChild(putReactionWindow(parent, closedWindow)), {
    status: RESOLUTION_STATE_STATUS.RUNNING,
    pendingRequests: [],
    results: {
      ...parent.results,
      reactions: upsertReactionResult(parent.results?.reactions, {
        windowId: closedWindow.id,
        status: closedWindow.status,
        chosenCandidateId: closedWindow.chosenCandidateId,
        childResolutionId,
        childStatus,
        directive: normalizedDirective,
        childFailed,
        ...(childOutcome ? {childOutcome} : {})
      })
    }
  });

  const reevaluation = applyReevaluation({reevaluate, parentState: nextState, childState: child, window: closedWindow});
  if ( reevaluation.ok && reevaluation.evaluation ) {
    nextState = updateResolutionState(nextState, {
      input: {
        ...nextState.input,
        ...(reevaluation.evaluation.inputPatch ?? {})
      },
      results: {
        ...nextState.results,
        ...(reevaluation.evaluation.results ?? {}),
        reactions: upsertReactionResult(nextState.results?.reactions, {
          windowId: closedWindow.id,
          reevaluation: reevaluation.evaluation
        })
      }
    });
  }

  if ( normalizedDirective.type === REACTION_PARENT_DIRECTIVES.CANCEL_PARENT ) {
    const cancelled = cancelResolutionState(nextState, {
      stageId: nextState.currentStageId,
      code: normalizedDirective.code ?? REACTION_RESOLVER_CODES.PARENT_CANCELLED,
      reason: normalizedDirective.reason ?? "Parent resolution cancelled by reaction directive.",
      data: {
        reactionWindowId: closedWindow.id,
        childResolutionId,
        directive: normalizedDirective
      }
    });
    return {
      ok: false,
      code: normalizedDirective.code ?? REACTION_RESOLVER_CODES.PARENT_CANCELLED,
      state: cancelled,
      window: closedWindow,
      directive: normalizedDirective,
      reevaluation: reevaluation.evaluation ?? null
    };
  }

  nextState = appendReactionTrace(nextState, {
    stageId: nextState.currentStageId,
    code: childFailed ? REACTION_RESOLVER_CODES.CHILD_RESOLUTION_FAILED : REACTION_RESOLVER_CODES.OK,
    reason: childFailed
      ? "Reaction child failed or cancelled; parent resumed under failure policy."
      : "Reaction child completed; parent may resume from the reaction window.",
    data: {
      reactionWindowId: closedWindow.id,
      childResolutionId,
      childStatus,
      directive: normalizedDirective,
      reevaluation: reevaluation.evaluation ?? null
    }
  });

  return {
    ok: !childFailed,
    code: childFailed ? REACTION_RESOLVER_CODES.CHILD_RESOLUTION_FAILED : REACTION_RESOLVER_CODES.OK,
    state: nextState,
    window: closedWindow,
    directive: normalizedDirective,
    reevaluation: reevaluation.evaluation ?? null
  };
}

/* -------------------------------------------- */

function createReactionCandidate({window, timing, actionDefinition: written, controllerUserIdsByActor}) {
  // The event's own numbers (the damage a hit dealt) are known only here, so its Action carries them from now on.
  const actionDefinition = withEventNumbers(written ?? window.action ?? null, window.event, window.tokenId);
  const actionRef = stringOrNull(window.actionRef ?? actionDefinition?.id ?? window.actionId);
  const actionId = stringOrNull(window.actionId ?? actionDefinition?.id ?? actionRef);
  const actorId = stringOrNull(window.actorId);
  const controllerUserIds = uniqueStrings(lookupByActor(controllerUserIdsByActor, actorId));
  return {
    schemaVersion: REACTION_WINDOW_SCHEMA_VERSION,
    id: reactionCandidateId({window, actionRef, actionId}),
    reactionWindowId: window.id,
    timing: timing ?? null,
    triggerId: window.triggerId,
    eventId: window.eventId ?? window.event?.id ?? null,
    reactor: {
      actorId,
      tokenId: stringOrNull(window.tokenId),
      ref: actorId ? `actor:${actorId}` : null
    },
    actionId,
    actionRef,
    action: clonePlain(window.action ?? actionDefinition ?? {id: actionId, ref: actionRef}) ?? null,
    actionDefinition: clonePlain(actionDefinition ?? window.action ?? null),
    chooser: chooserForReaction(window, controllerUserIds),
    controllerUserIds,
    availability: {
      ok: true,
      code: AUTOMATION_CODES.OK,
      paymentOptions: clonePlain(window.paymentOptions ?? []) ?? [],
      selectedPaymentOption: clonePlain(window.selectedPaymentOption ?? null)
    },
    paymentOptions: clonePlain(window.paymentOptions ?? []) ?? [],
    selectedPaymentOption: clonePlain(window.selectedPaymentOption ?? null),
    trigger: {
      id: window.triggerId,
      source: clonePlain(window.metadata?.source ?? window.metadata ?? null)
    },
    event: clonePlain(window.event ?? null),
    payload: clonePlain(window.payload ?? {}) ?? {},
    provenance: {
      triggerId: window.triggerId,
      eventId: window.eventId ?? window.event?.id ?? null,
      source: clonePlain(window.metadata?.source ?? window.metadata ?? null),
      owner: clonePlain(window.owner ?? null)
    },
    priority: Number(window.priority ?? 100),
    policy: reactionPolicyOf({flags: {wildpath: window.metadata}})
  };
}

function createReactionWindowState({
  id,
  parentResolutionId,
  timing,
  status=REACTION_WINDOW_STATUS.OPEN,
  event=null,
  candidates=[],
  discoveredCandidateIds=[],
  offeredCandidateIds=[],
  handledCandidateIds=[],
  declinedCandidateIds=[],
  resolvedCandidateIds=[],
  childResolutionIds=[],
  chosenCandidateId=null,
  trace=[],
  metadata={}
}={}) {
  return clonePlain({
    schemaVersion: REACTION_WINDOW_SCHEMA_VERSION,
    id,
    parentResolutionId,
    timing,
    status,
    event,
    candidates,
    discoveredCandidateIds: uniqueStrings(discoveredCandidateIds),
    offeredCandidateIds: uniqueStrings(offeredCandidateIds),
    handledCandidateIds: uniqueStrings(handledCandidateIds),
    declinedCandidateIds: uniqueStrings(declinedCandidateIds),
    resolvedCandidateIds: uniqueStrings(resolvedCandidateIds),
    childResolutionIds: uniqueStrings(childResolutionIds),
    chosenCandidateId: stringOrNull(chosenCandidateId),
    trace,
    metadata
  });
}

/**
 * The slots a reaction can be cast with, when the slot is its Action's only choice: an answer for each, so choosing the
 * reaction and its slot is one step. One empty entry otherwise (its Action asks its own choices once it is chosen).
 */
function slotOptions(candidate, systemOf) {
  const definition = candidate.actionDefinition;
  const actorSystem = definition?.configuration?.length ? systemOf?.(candidate.reactor?.tokenId) : null;
  const discovery = actorSystem ? discoverActionConfigurationChoices({definition, actorSystem}) : null;
  const [request, ...others] = discovery?.ok ? discovery.requests : [];
  if ( !request || others.length || (request.type !== ACTION_CHOICE_TYPES.RESOURCE) || !request.options?.length ) return [{}];
  return request.options.map(option => {
    const paymentOptionId = option.paymentOptionId ?? option.id;
    return {id: `${candidate.id}:${paymentOptionId}`, configuration: {choices: {[request.id]: {paymentOptionId}}},
      slot: {label: option.label ?? option.id, labelData: option.labelData ?? null,
        resourceId: (option.resources?.length === 1) ? option.resources[0].resourceId : null}};
  });
}

function createReactionChoiceRequest({parentState, window, stageId=null, candidates=[], systemOf=null}) {
  const chooser = candidates[0]?.chooser ?? null;
  const offerSequence = Math.max(1, window.trace.filter(entry => {
    return Array.isArray(entry?.offeredCandidateIds) && entry.offeredCandidateIds.length > 0;
  }).length);
  // Only what costs a Reaction is one; anything else is a choice (Divine Smite), as the prompt's title says.
  const reacts = candidates.some(candidate => (candidate.selectedPaymentOption?.resources ?? []).some(({resourceId}) => resourceId === "economy.reaction"));
  return createResolutionRequest({
    id: `request:${parentState.id}:reaction:${window.id}:offer:${offerSequence}`,
    resolutionId: parentState.id,
    stageId: stageId ?? parentState.currentStageId,
    type: RESOLUTION_REQUEST_TYPES.REACTION_CHOICE,
    expectedResponseType: "reaction-choice",
    chooser,
    authority: chooser,
    validation: {
      required: false,
      reactionWindowId: window.id,
      offerSequence,
      candidateIds: candidates.map(candidate => candidate.id)
    },
    payload: {
      reactionWindowId: window.id,
      offerSequence,
      timing: window.timing,
      event: publicEventSnapshot(window.event),
      // What happened, as its question: "Archer's attack hit Ward." (the chooser never gets the event itself).
      ...reactionEventLine(window.event),
      candidates: candidates.map(candidate => requestSafeCandidate(candidate, window.event)),
      options: [
        ...candidates.flatMap(candidate => slotOptions(candidate, systemOf).map(({id, configuration, slot}) => ({
          id: id ?? candidate.id,
          label: candidate.action?.label ?? candidate.action?.name ?? candidate.actionId ?? candidate.id,
          value: {
            decision: REACTION_CHOICE_DECISIONS.USE,
            candidateId: candidate.id,
            ...(configuration ? {configuration} : {})
          },
          resources: candidate.selectedPaymentOption?.resources ?? [],
          paymentPlan: candidate.selectedPaymentOption ?? null,
          source: candidate.provenance?.source ?? null,
          metadata: {
            triggerId: candidate.triggerId,
            reactor: candidate.reactor,
            ...(slot ? {slot} : {})
          }
        }))),
        {
          id: "decline",
          label: reacts ? "WILDPATH.REACTIONS.Decline" : "WILDPATH.REACTIONS.DontUse",
          value: {
            decision: REACTION_CHOICE_DECISIONS.DECLINE
          },
          metadata: {
            reactionWindowId: window.id
          }
        }
      ]
    },
    metadata: {
      required: false,
      title: "WILDPATH.PROMPT.Title.ReactionAvailable",
      reactionWindowId: window.id,
      offerSequence
    }
  });
}

function latestReactionChoiceResponse(state, {stageId=null, windowId=null}={}) {
  return Object.values(state.requestResponses ?? {}).reverse().find(entry => {
    const request = entry?.request ?? {};
    if ( state.metadata.handledReactionRequestIds?.includes(request.id) ) return false;
    if ( request.type !== RESOLUTION_REQUEST_TYPES.REACTION_CHOICE ) return false;
    if ( stageId != null && request.stageId !== stageId ) return false;
    const requestWindowId = request.validation?.reactionWindowId
      ?? request.payload?.reactionWindowId
      ?? null;
    if ( windowId != null && requestWindowId !== windowId ) return false;
    return true;
  }) ?? null;
}

/**
 * The creature a reaction acts on before its targeting stage, as a Token id or null: its creature when it targets itself,
 * else the one its `targetChoice` names, else the one its creature's own Action hit (2014 Divine Smite), else the
 * creature whose Action it answers. Its child state's target (foundry-v14-reaction-services) and its aimed push's
 * creature (below) both read it, so the offer aims the creature the reaction acts on. "creatures" is picked later, in
 * its targeting stage, so an aimed push cannot use it (validation refuses that pair).
 */
export function reactionTargetTokenId(definition, reactorTokenId, event) {
  const from = definition?.targetChoice?.from;
  const target = normalizeArray(event?.targets)[0]?.tokenId ?? null;
  if ( (definition?.targeting?.type === "self") || (from === "self") ) return reactorTokenId ?? null;
  if ( from === "trigger-target" ) return target;
  if ( from === "trigger-source" ) return event?.source?.tokenId ?? null;
  return (reactorTokenId && (reactorTokenId === event?.source?.tokenId)) ? target : (event?.source?.tokenId ?? null);
}

/** What a creature a reaction picks (`targetChoice.from: "creatures"`) must be: the pick's own `eligible` and its Action's `targeting.eligible`. */
export function pickEligible(definition) {
  const all = [definition?.targetChoice?.eligible, definition?.targeting?.eligible].filter(Boolean);
  return (all.length > 1) ? {all} : (all[0] ?? null);
}

function requestSafeCandidate(candidate, event=null) {
  const push = candidate.action?.push;
  // A reaction whose push its chooser aims picks the landing as it accepts the offer (Q56, its declaration: Q39).
  const tokenId = push?.choose ? reactionTargetTokenId(candidate.action, candidate.reactor?.tokenId, candidate.event ?? event) : null;
  const aim = tokenId ? {tokenId, push: clonePlain(push), range: clonePlain(candidate.action.range ?? null)} : null;
  return {
    ...(aim ? {aim} : {}),
    id: candidate.id,
    timing: candidate.timing,
    triggerId: candidate.triggerId,
    eventId: candidate.eventId,
    reactor: clonePlain(candidate.reactor),
    actionId: candidate.actionId,
    actionRef: candidate.actionRef,
    action: candidate.action ? {
      id: candidate.action.id ?? candidate.actionId ?? null,
      label: candidate.action.label ?? candidate.action.name ?? null,
      slug: candidate.action.slug ?? null,
      category: candidate.action.category ?? candidate.action.type ?? null,
      source: clonePlain(candidate.action.source ?? null)
    } : null,
    chooser: clonePlain(candidate.chooser ?? null),
    payment: {
      selectedPaymentOption: clonePlain(candidate.selectedPaymentOption ?? null),
      options: clonePlain(candidate.paymentOptions ?? []) ?? []
    },
    provenance: clonePlain(candidate.provenance ?? null),
    priority: candidate.priority
  };
}

function putReactionWindow(state, window) {
  const windows = reactionWindows(state).filter(entry => entry.id !== window.id);
  return updateResolutionState(state, {
    metadata: {
      ...state.metadata,
      reactionWindows: [...windows, createReactionWindowState(window)]
    }
  });
}

function findReactionWindow(state, id=null) {
  const windows = reactionWindows(state);
  const ref = stringOrNull(id);
  if ( ref ) return windows.find(window => window.id === ref) ?? null;
  return windows.at(-1) ?? null;
}

function reactionWindows(state) {
  return (state.metadata?.reactionWindows ?? []).map(window => createReactionWindowState(window));
}

function clearActiveReactionChild(state) {
  const {activeChildResolution: _activeChildResolution, ...metadata} = state.metadata ?? {};
  return updateResolutionState(state, {metadata});
}

function upsertReactionResult(current, entry) {
  const entries = Array.isArray(current) ? current : [];
  return [
    ...entries.filter(candidate => candidate?.windowId !== entry.windowId),
    clonePlain(entry)
  ];
}

/**
 * A response used at once that pays nothing (a stat block attack's save, an effect's retaliation): no Reaction its creature
 * chooses. It comes after the ones its creatures are asked about (a Shield may turn the hit into a miss first), is never
 * offered with them, and does not use up its window (action-pipeline-resolver's siblingReoffer).
 */
export function automaticReaction(candidate) {
  return (candidate?.policy === "always") && !(candidate.selectedPaymentOption?.resources ?? []).length;
}

function nextOfferGroup(candidates) {
  const [first] = candidates;
  if ( !first ) return [];
  return candidates.filter(candidate => (candidate.reactor.actorId === first.reactor.actorId)
    && (automaticReaction(candidate) === automaticReaction(first)));
}

function mergeCandidates(existing, next) {
  const byId = new Map();
  for ( const candidate of [...existing, ...next] ) byId.set(candidate.id, clonePlain(candidate));
  return [...byId.values()];
}

function candidateById(window, id) {
  const ref = stringOrNull(id);
  if ( !ref ) return null;
  return (window.candidates ?? []).find(candidate => candidate.id === ref) ?? null;
}

function normalizeReactionResponse(response) {
  const value = response?.value ?? response?.result ?? response?.response ?? response ?? {};
  const decision = normalizeDecision(value.decision ?? value.action ?? value.type ?? (value.declined ? REACTION_CHOICE_DECISIONS.DECLINE : null));
  return {
    resolutionId: stringOrNull(response?.resolutionId ?? value.resolutionId),
    requestId: stringOrNull(response?.requestId ?? response?.id ?? value.requestId),
    type: stringOrNull(response?.type ?? response?.requestType) ?? RESOLUTION_REQUEST_TYPES.REACTION_CHOICE,
    decision: decision ?? (value.candidateId ? REACTION_CHOICE_DECISIONS.USE : REACTION_CHOICE_DECISIONS.DECLINE),
    candidateId: stringOrNull(value.candidateId ?? value.id),
    value: clonePlain(value)
  };
}

function normalizeDecision(value) {
  const decision = String(value ?? "").trim();
  if ( ["skip", "decline", "declined", "none", "cancel"].includes(decision) ) return REACTION_CHOICE_DECISIONS.DECLINE;
  if ( ["use", "accept", "selected", "react"].includes(decision) ) return REACTION_CHOICE_DECISIONS.USE;
  return null;
}

function chooserForReaction(window, controllerUserIds) {
  const explicit = window.reaction?.chooser ?? window.reaction?.authority ?? null;
  if ( explicit ) return clonePlain(explicit);
  if ( controllerUserIds.length === 1 ) return {
    kind: "specific",
    userId: controllerUserIds[0]
  };
  if ( controllerUserIds.length > 1 ) return {
    kind: "specific",
    userIds: controllerUserIds
  };
  return {kind: "target-controller"};
}

function resolveActionDefinition(window, actionDefinitionsById) {
  const ids = uniqueStrings([
    window.actionId,
    window.actionRef,
    window.action?.id,
    window.action?.slug
  ]);
  if ( typeof actionDefinitionsById === "function" ) {
    for ( const id of ids ) {
      const result = actionDefinitionsById(id, window);
      if ( result ) return result;
    }
    return null;
  }
  if ( actionDefinitionsById instanceof Map ) {
    for ( const id of ids ) {
      if ( actionDefinitionsById.has(id) ) return actionDefinitionsById.get(id);
    }
    return null;
  }
  for ( const id of ids ) {
    if ( actionDefinitionsById?.[id] ) return actionDefinitionsById[id];
  }
  return window.action ?? null;
}

function compareReactionCandidates(a, b, ordering) {
  const automatic = Number(automaticReaction(a)) - Number(automaticReaction(b));
  if ( automatic ) return automatic;
  const priority = (a.priority ?? 100) - (b.priority ?? 100);
  if ( priority ) return priority;
  const initiative = initiativeIndex(a.reactor.actorId, ordering) - initiativeIndex(b.reactor.actorId, ordering);
  if ( initiative ) return initiative;
  const actor = String(a.reactor.actorId ?? "").localeCompare(String(b.reactor.actorId ?? ""));
  if ( actor ) return actor;
  const action = String(a.actionRef ?? a.actionId ?? "").localeCompare(String(b.actionRef ?? b.actionId ?? ""));
  if ( action ) return action;
  return String(a.triggerId ?? "").localeCompare(String(b.triggerId ?? ""));
}

function initiativeIndex(actorId, ordering) {
  const order = ordering?.initiativeActorIds ?? ordering?.actorIds ?? [];
  const index = order.map(String).indexOf(String(actorId));
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

/**
 * The event a reaction answers, in one line (lang REACTIONS.Event): its source's public name (else "A creature") and its
 * one target's (else none named), on a spell about to be cast, by its name (one its unnamed caster casts reads as any other
 * Action), an attack about to be rolled (Q50), a hit or miss, a hit's damage about to land
 * (Q48: the hit), damage dealt or coming (or reduced: its hit, else its damage), a check's outcome, a push or pull, a
 * move. Any other event asks plainly.
 */
export function reactionEventLine(event) {
  const type = event?.type;
  const tags = event?.tags ?? [];
  const before = event?.phase === "before";
  const source = stringOrNull(event?.source?.name);
  const action = event?.data?.action?.name;
  const kind = {
    "action.declared": (action && source && tags.includes("spell")) ? "Cast" : event?.data?.attacks ? "Attack" : (action ? "Use" : null),
    "attack.hit": "Hit",
    "attack.miss": "Miss",
    "check.succeeded": "Check",
    "check.failed": "CheckFailed",
    "damage.applied": tags.includes("hit") && before ? "Hit" : (before ? "DamageComing" : "Damaged"),
    "push.applied": tags.includes("pull") ? "Pull" : "Push",
    // The hit (or other damage) the reactor's reduction took damage off.
    "damage.reduced": tags.includes("hit") ? "Hit" : "Damaged",
    "movement.transition-proposed": "Move"
  }[type];
  if ( !kind ) return {label: "WILDPATH.REACTIONS.Event.Default"};
  const targets = event.targets ?? [];
  const target = (targets.length === 1) ? stringOrNull(targets[0]?.name) : null;
  const named = target && !["Check", "CheckFailed", "Move", "Use"].includes(kind) && ((kind !== "Cast") || event.data.attacks);
  return {label: `WILDPATH.REACTIONS.Event.${kind}${named ? "To" : ""}`,
    labelData: {name: source ?? "WILDPATH.REACTIONS.Event.Someone",
      ...(named ? {target} : {}), ...(["Cast", "Use"].includes(kind) ? {action} : {})}};
}

function publicEventSnapshot(event) {
  if ( !event ) return null;
  return {
    id: event.id ?? null,
    type: event.type ?? null,
    phase: event.phase ?? null,
    source: clonePlain(event.source ?? null),
    targets: clonePlain(event.targets ?? []) ?? [],
    tags: clonePlain(event.tags ?? []) ?? [],
    data: clonePlain(event.data ?? {}) ?? {}
  };
}

function normalizeParentDirective(value) {
  if ( typeof value === "string" ) return {
    type: value,
    code: null,
    reason: null,
    data: {}
  };
  const data = value && typeof value === "object" ? clonePlain(value) : {};
  return {
    type: data.type ?? data.directive ?? REACTION_PARENT_DIRECTIVES.CONTINUE,
    code: data.code ?? null,
    reason: data.reason ?? null,
    data: data.data ?? {}
  };
}

function applyReevaluation({reevaluate, parentState, childState, window}) {
  if ( typeof reevaluate !== "function" ) return {ok: true, evaluation: null};
  const result = reevaluate({
    parentState: createResolutionState(parentState),
    childState: childState ? createResolutionState(childState) : null,
    window: createReactionWindowState(window)
  });
  if ( result == null ) return {ok: true, evaluation: null};
  return {
    ok: result.ok !== false,
    evaluation: clonePlain(result)
  };
}

function reactionDiscoveryOptions({discovery, state, services, event}) {
  const source = typeof discovery === "function"
    ? discovery({state: createResolutionState(state), services, event})
    : discovery ?? services.reactions ?? {};
  return {...(source ?? {})};
}

function reactionWindowId({parent, timing, event}) {
  return `reaction-window:${parent.id}:${timing}:${event?.id ?? event?.type ?? "event"}`;
}

function reactionCandidateId({window, actionRef, actionId}) {
  return `reaction-candidate:${window.triggerId}:${window.actorId}:${actionRef ?? actionId ?? "action"}:${window.eventId ?? window.event?.id ?? "event"}`;
}

function reactionTriggerIdentity(candidate) {
  return [
    candidate?.triggerId,
    candidate?.eventId ?? candidate?.event?.id ?? candidate?.event?.type,
    candidate?.reactor?.actorId,
    candidate?.actionRef ?? candidate?.actionId
  ].filter(Boolean).join(":") || null;
}

function appendReactionTrace(state, {stageId=null, code=REACTION_RESOLVER_CODES.OK, reason=null, requestIds=[], data={}}={}) {
  return updateResolutionState(state, {
    trace: [
      ...state.trace,
      {
        id: `trace:${state.id}:reaction:${state.trace.length + 1}`,
        stageId: stageId ?? state.currentStageId,
        status: state.status,
        result: code === REACTION_RESOLVER_CODES.WAITING ? "wait" : "continue",
        code,
        reason,
        requestIds: uniqueStrings(requestIds),
        data: clonePlain(data) ?? {}
      }
    ]
  });
}

function lookupByActor(mapLike, actorId) {
  if ( !actorId ) return [];
  if ( typeof mapLike === "function" ) return mapLike(actorId) ?? [];
  if ( mapLike instanceof Map ) return mapLike.get(actorId) ?? mapLike.get(`actor:${actorId}`) ?? [];
  return mapLike?.[actorId] ?? mapLike?.[`actor:${actorId}`] ?? [];
}
