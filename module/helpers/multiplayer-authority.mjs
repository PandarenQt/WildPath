import {RESOLUTION_REQUEST_TYPES} from "./resolution-state.mjs";
import {ROLL_AUTHORITY, ROLL_TYPES, ROLL_VISIBILITY, countedRollTotal, normalizeRollVisibility, rollFormulaForRequest} from "./rolls.mjs";

import {
  DISCLOSURE_CLASSIFICATIONS,
  defaultDisclosureForMessageType,
  normalizeDisclosure
} from "./multiplayer-disclosure.mjs";
import {collectionContents} from "./collections.mjs";
import {MAX_AREA_PLACEMENTS} from "./action-definitions.mjs";
import {mutationTargetIdentity} from "./mutation-target.mjs";
import {resolveTargetLookupValue} from "./target-actor-refs.mjs";
import {chatVisibilityForMode} from "./chat-card-view-model.mjs";
import {CONCENTRATION_OUTCOMES} from "../resolvers/concentration-resolver.mjs";
import {damageDetails, loweredDetails, plainDetails, replacedDetails, rollDetails} from "./roll-details.mjs";
import {poolChanges} from "../resolvers/resource-resolver.mjs";
import {clonePlainData, findNonPlainData, normalizeArray, stringOrNull, uniqueStrings} from "./values.mjs";

export const MULTIPLAYER_PROTOCOL_VERSION = 1;

export const MULTIPLAYER_MESSAGE_TYPES = Object.freeze({
  ACTION_INTENT: "ACTION_INTENT",
  MOVEMENT_INTENT: "MOVEMENT_INTENT",
  MOVEMENT_APPROVAL: "MOVEMENT_APPROVAL",
  MOVEMENT_COMMIT: "MOVEMENT_COMMIT",
  MOVEMENT_RESULT: "MOVEMENT_RESULT",
  MOVEMENT_CONTINUATION: "MOVEMENT_CONTINUATION",
  PENDING_REQUEST: "PENDING_REQUEST",
  REQUEST_RESPONSE: "REQUEST_RESPONSE",
  RESOLUTION_RESULT: "RESOLUTION_RESULT",
  RESOLUTION_ERROR: "RESOLUTION_ERROR",
  // A client's WildPath socket is listening (sent once at `ready`): Foundry marks a user active earlier, on connect.
  // From the active GM it goes to everyone: what they waited on from its page before the reload is gone.
  CLIENT_READY: "CLIENT_READY"
});

export const MULTIPLAYER_AUTHORITY_CODES = Object.freeze({
  OK: "OK",
  WAITING: "WAITING",
  COMPLETED: "COMPLETED",
  AUTHORITY_UNAVAILABLE: "AUTHORITY_UNAVAILABLE",
  REQUEST_AUTHORITY_UNAVAILABLE: "REQUEST_AUTHORITY_UNAVAILABLE",
  REQUEST_ANSWERED_BY_GM: "REQUEST_ANSWERED_BY_GM",
  REQUEST_PASSED_BACK: "REQUEST_PASSED_BACK",
  RESOLUTION_CANCELLED_BY_GM: "RESOLUTION_CANCELLED_BY_GM",
  // Nobody answered in the time the move it holds waits (multiplayer-movement-authority).
  RESOLUTION_UNANSWERED: "RESOLUTION_UNANSWERED",
  // Another GM became the active one: this client may no longer commit what it was running.
  RESOLUTION_TAKEN_OVER: "RESOLUTION_TAKEN_OVER",
  // The active GM's page loaded again, so what it was running is gone.
  AUTHORITY_RESTARTED: "AUTHORITY_RESTARTED",
  RESOLUTION_COMMITTING: "RESOLUTION_COMMITTING",
  NOTHING_TO_ANSWER: "NOTHING_TO_ANSWER",
  REQUEST_ROUTED: "REQUEST_ROUTED",
  WRONG_USER: "WRONG_USER",
  WRONG_AUTHORITY: "WRONG_AUTHORITY",
  REQUEST_MISMATCH: "REQUEST_MISMATCH",
  REQUEST_NOT_PENDING: "REQUEST_NOT_PENDING",
  RESOLUTION_NOT_FOUND: "RESOLUTION_NOT_FOUND",
  DUPLICATE_ACTION_INTENT: "DUPLICATE_ACTION_INTENT",
  DUPLICATE_REQUEST_RESPONSE: "DUPLICATE_REQUEST_RESPONSE",
  UNSUPPORTED_PROTOCOL: "UNSUPPORTED_PROTOCOL",
  UNKNOWN_MESSAGE_TYPE: "UNKNOWN_MESSAGE_TYPE",
  INVALID_ENVELOPE: "INVALID_ENVELOPE",
  INVALID_PAYLOAD: "INVALID_PAYLOAD",
  NON_SERIALIZABLE_MESSAGE: "NON_SERIALIZABLE_MESSAGE",
  TRANSPORT_UNAVAILABLE: "TRANSPORT_UNAVAILABLE",
  TRANSPORT_SEND_FAILED: "TRANSPORT_SEND_FAILED",
  ACTION_INTENT_REJECTED: "ACTION_INTENT_REJECTED",
  // A refusal meant for its player, its reason already in their words (the authority's own rules checks).
  ACTION_REFUSED: "ACTION_REFUSED",
  ACTION_INTENT_RESOLUTION_FAILED: "ACTION_INTENT_RESOLUTION_FAILED",
  PROMPT_FAILED: "PROMPT_FAILED",
  ROLL_FAILED: "ROLL_FAILED",
  // A physical roll whose every try was impossible for its dice; a Player's then goes to the GM.
  ROLL_NOT_ENTERED: "ROLL_NOT_ENTERED",
  ROLL_LEFT_TO_GM: "ROLL_LEFT_TO_GM"
});

export const REQUEST_AUTHORITY_POLICIES = Object.freeze({
  SOURCE_CONTROLLER: ROLL_AUTHORITY.SOURCE_CONTROLLER,
  TARGET_CONTROLLER: ROLL_AUTHORITY.TARGET_CONTROLLER,
  GM: ROLL_AUTHORITY.GM,
  AUTOMATIC: ROLL_AUTHORITY.AUTOMATIC,
  SPECIFIC: ROLL_AUTHORITY.SPECIFIC,
  LOCAL: "local"
});

let nextMessageSequence = 1;

/* -------------------------------------------- */

export function createResolutionSocketEnvelope(options={}) {
  if ( options.disclosure != null && options.disclosure !== "" && !normalizeDisclosure(options.disclosure) ) {
    throw new TypeError(`Unknown disclosure classification: ${String(options.disclosure)}.`);
  }
  const envelope = normalizeResolutionSocketEnvelope({
    protocolVersion: options.protocolVersion ?? MULTIPLAYER_PROTOCOL_VERSION,
    messageId: options.messageId ?? createMessageId(options.messageType ?? options.type),
    messageType: options.messageType ?? options.type,
    senderUserId: options.senderUserId ?? options.senderId,
    recipientUserId: options.recipientUserId ?? options.recipientId ?? null,
    recipientUserIds: options.recipientUserIds ?? [],
    recipientPolicy: options.recipientPolicy ?? null,
    // Disclosure is classified once, here. Unknown message types stay unclassified and fail closed
    // at the transport boundary instead of being guessed.
    disclosure: options.disclosure ?? defaultDisclosureForMessageType(options.messageType ?? options.type) ?? null,
    resolutionId: options.resolutionId ?? options.payload?.resolutionId ?? null,
    requestId: options.requestId ?? options.payload?.requestId ?? options.payload?.request?.id ?? null,
    payload: options.payload ?? {},
    metadata: options.metadata ?? {}
  });
  const validation = validateResolutionSocketEnvelope(envelope);
  if ( !validation.ok ) {
    throw new TypeError(validation.reason ?? `Invalid resolution socket envelope: ${validation.code}`);
  }
  return validation.envelope;
}

/* -------------------------------------------- */

export function validateResolutionSocketEnvelope(value) {
  let envelope;
  try {
    envelope = normalizeResolutionSocketEnvelope(value);
  } catch (error) {
    return failure(
      MULTIPLAYER_AUTHORITY_CODES.NON_SERIALIZABLE_MESSAGE,
      error?.message ?? String(error)
    );
  }

  if ( envelope.protocolVersion !== MULTIPLAYER_PROTOCOL_VERSION ) {
    return failure(
      MULTIPLAYER_AUTHORITY_CODES.UNSUPPORTED_PROTOCOL,
      `Unsupported multiplayer protocol version: ${envelope.protocolVersion}.`,
      {envelope}
    );
  }
  if ( !Object.values(MULTIPLAYER_MESSAGE_TYPES).includes(envelope.messageType) ) {
    return failure(
      MULTIPLAYER_AUTHORITY_CODES.UNKNOWN_MESSAGE_TYPE,
      `Unknown multiplayer message type: ${envelope.messageType}.`,
      {envelope}
    );
  }
  const rawDisclosure = value?.disclosure ?? null;
  if ( rawDisclosure != null && rawDisclosure !== "" && !envelope.disclosure ) {
    return failure(MULTIPLAYER_AUTHORITY_CODES.INVALID_ENVELOPE,
      `Unknown disclosure classification: ${String(rawDisclosure)}.`, {envelope});
  }
  if ( !envelope.messageId ) return failure(MULTIPLAYER_AUTHORITY_CODES.INVALID_ENVELOPE, "Socket envelope requires messageId.", {envelope});
  if ( !envelope.senderUserId ) return failure(MULTIPLAYER_AUTHORITY_CODES.INVALID_ENVELOPE, "Socket envelope requires senderUserId.", {envelope});
  if ( !envelope.resolutionId ) return failure(MULTIPLAYER_AUTHORITY_CODES.INVALID_ENVELOPE, "Socket envelope requires resolutionId.", {envelope});
  if ( [MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST, MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE].includes(envelope.messageType)
    && !envelope.requestId ) {
    return failure(MULTIPLAYER_AUTHORITY_CODES.INVALID_ENVELOPE, "Request messages require requestId.", {envelope});
  }
  return {
    ok: true,
    code: MULTIPLAYER_AUTHORITY_CODES.OK,
    reason: null,
    envelope
  };
}

/* -------------------------------------------- */

export function normalizeResolutionSocketEnvelope(raw={}) {
  const source = clonePlainData(raw, "envelope") ?? {};
  return {
    protocolVersion: finiteInteger(source.protocolVersion) ?? MULTIPLAYER_PROTOCOL_VERSION,
    messageId: stringOrNull(source.messageId ?? source.id),
    messageType: stringOrNull(source.messageType ?? source.type),
    senderUserId: stringOrNull(source.senderUserId ?? source.senderId),
    recipientUserId: stringOrNull(source.recipientUserId ?? source.recipientId),
    recipientUserIds: uniqueStrings(source.recipientUserIds ?? source.recipients),
    recipientPolicy: stringOrNull(source.recipientPolicy ?? source.recipientAuthority ?? source.recipient),
    disclosure: normalizeDisclosure(source.disclosure),
    resolutionId: stringOrNull(source.resolutionId),
    requestId: stringOrNull(source.requestId),
    payload: clonePlainData(source.payload ?? {}, "envelope.payload") ?? {},
    metadata: clonePlainData(source.metadata ?? {}, "envelope.metadata") ?? {}
  };
}

/* -------------------------------------------- */

export function recipientMatchesEnvelope(envelope, userId) {
  const current = stringOrNull(userId);
  if ( !current ) return false;
  const data = normalizeResolutionSocketEnvelope(envelope);
  if ( data.recipientUserId ) return refsMatch(data.recipientUserId, current);
  if ( data.recipientUserIds.length ) return data.recipientUserIds.some(ref => refsMatch(ref, current));
  if ( ["all", "broadcast"].includes(data.recipientPolicy) ) return true;
  return true;
}

/* -------------------------------------------- */

/**
 * Default-deny projection of a client-declared intent: only the stable refs and movement facts the
 * authority's resolvers read cross the broadcast bus. Adding a field to an intent never publishes it.
 * The authority's own run options (runAuthorityAction's item, ownUse, sourceEvent, initiatorUserId, noCover, holdsActor,
 * parentArea, coverFrom) must never join this list, or a player could send them (multiplayer-authority.test.mjs pins it).
 */
const ACTION_INTENT_KEYS = Object.freeze([
  "intentId", "resolutionId", "resolutionKind",
  "actorRef", "actorUuid", "actionRef", "actionUuid", "itemRef", "itemId", "tokenId", "tokenRef", "configuration",
  "schemaVersion", "movementId", "sceneRef", "sourceUserId", "origin", "destination", "waypoints", "movementKind",
  "movementMode", "tokenOperationType", "foundry", "messageMode", "controllerRef"
]);
const INTENT_SOURCE_KEYS = Object.freeze(["actorRef", "uuid", "tokenId", "tokenRef", "sceneId"]);
const INTENT_CONFIGURATION_KEYS = Object.freeze(["choices", "responses", "selectedPaymentOptionId"]);
const INTENT_TARGET_KEYS = Object.freeze(["actorRef", "uuid", "actorUuid", "actorId", "id", "tokenId", "sceneId", "count"]);

export function sanitizeActionIntentPayload(payload={}) {
  const intent = clonePlainData(payload.intent ?? payload, "actionIntent") ?? {};
  const projected = pick(intent, ACTION_INTENT_KEYS);
  if ( intent.source && typeof intent.source === "object" ) projected.source = pick(intent.source, INTENT_SOURCE_KEYS);
  // Choices only: the authority derives the effective definition from the Actor's own Item.
  if ( intent.configuration && typeof intent.configuration === "object" ) {
    projected.configuration = pick(intent.configuration, INTENT_CONFIGURATION_KEYS);
  }
  // An area's placement is at most two canvas points, the second of a cone or line perhaps kept `level`; the authority derives its fields and targets from them. So is each
  // other one of a use placing several (`more`), and each area a `moveArea.each` moves (`moves`, by its Region id).
  const placement = points => normalizeArray(points).slice(0, 2).map(point => ({x: Number(point?.x), y: Number(point?.y),
    ...((point?.level === true) ? {level: true} : {})}))
    .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y));
  if ( Array.isArray(intent.area?.points) ) projected.area = {points: placement(intent.area.points),
    ...(Array.isArray(intent.area.more) ? {more: intent.area.more.slice(0, MAX_AREA_PLACEMENTS - 1).map(placement)} : {}),
    ...(Array.isArray(intent.area.moves) ? {moves: intent.area.moves.slice(0, 20).map(move => ({
      regionId: String(move?.regionId ?? "").slice(0, 64), points: placement(move?.points)}))} : {})};
  // Where a teleport lands: one canvas point, which the authority checks again.
  if ( Number.isFinite(Number(intent.teleport?.point?.x)) && Number.isFinite(Number(intent.teleport?.point?.y)) ) {
    projected.teleport = {point: {x: Number(intent.teleport.point.x), y: Number(intent.teleport.point.y)}};
  }
  // Where an aimed push lands its creature (Telekinesis): one canvas point, which the authority checks again.
  if ( Number.isFinite(Number(intent.push?.point?.x)) && Number.isFinite(Number(intent.push?.point?.y)) ) {
    projected.push = {point: {x: Number(intent.push.point.x), y: Number(intent.push.point.y)}};
  }
  // The lasting area Dispel Magic ends in place of a creature: one Region id, which the authority checks again.
  if ( (typeof intent.dispelArea?.regionId === "string") && intent.dispelArea.regionId ) {
    projected.dispelArea = {regionId: intent.dispelArea.regionId.slice(0, 64)};
  }
  // ... or the spell on an object (an enchanted Item's effect): its uuid, checked again too.
  if ( (typeof intent.dispelObject?.effectUuid === "string") && intent.dispelObject.effectUuid ) {
    projected.dispelObject = {effectUuid: intent.dispelObject.effectUuid.slice(0, 256)};
  }
  // The creature whose space it is used from (`actsFrom`): one Token id, which the authority looks for again.
  if ( (typeof intent.actFrom?.tokenId === "string") && intent.actFrom.tokenId ) projected.actFrom = {tokenId: intent.actFrom.tokenId.slice(0, 64)};
  // Its melee attack is to knock out whom it drops, not kill, which the authority checks again.
  if ( intent.knockOut === true ) projected.knockOut = true;
  // Used with no target confirmed, as its user agreed ("unseen": against a creature it can't see), which the authority checks again.
  if ( [true, "unseen"].includes(intent.untargeted) ) projected.untargeted = intent.untargeted;
  // Where a summon's creatures appear: one canvas point each, which the authority checks again.
  if ( Array.isArray(intent.summon?.points) ) projected.summon = {points: intent.summon.points.slice(0, 20)
    .map(point => ({x: Number(point?.x), y: Number(point?.y)}))
    .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y))};
  for ( const key of ["targetRefs", "targets"] ) {
    if ( intent[key] === undefined ) continue;
    projected[key] = normalizeArray(intent[key])
      .map(ref => ref && typeof ref === "object" ? pick(ref, INTENT_TARGET_KEYS) : ref);
  }
  return projected;
}

/* -------------------------------------------- */

/**
 * Keys never sent to a chooser at the top level of a pending request payload: they describe the
 * authority's state, other actors, or hidden numbers the chooser does not need in order to answer.
 */
/** The only keys of a source/target entry that a remote chooser or an unrelated client may see. */
const PUBLIC_REF_KEYS = Object.freeze([
  "id", "actorId", "actorRef", "uuid", "tokenId", "tokenRef", "actionRef", "itemRef", "slug", "name", "label"
]);

export function projectEntityRefForDisclosure(value) {
  if ( value == null || typeof value !== "object" || Array.isArray(value) ) return value == null ? null : clonePlainData(value, "ref");
  return Object.fromEntries(PUBLIC_REF_KEYS.filter(key => value[key] !== undefined).map(key => [key, clonePlainData(value[key], `ref.${key}`)]));
}

/**
 * A roller needs the request identity, the dice definition, modifiers, expectations, and stable refs.
 * It never needs the target's defenses, the DC, roll data resolved on the authority, or metadata such
 * as a concentration check request (which carries its DC).
 */
const ROLL_REQUEST_CHOOSER_KEYS = Object.freeze([
  "schemaVersion", "id", "resolutionId", "type", "formula", "definition", "modifiers", "rollMode", "visibility",
  "chooser", "authority", "provenance", "expected"
]);
// `breakdown` is where its number comes from, in names its roller may know (rollRecord), for the same prompt.
// `labelKey` is a lang key naming the roll (rollLabel), so the roller's prompt says which roll it is, with `labelName` for its {name}.
const ROLL_METADATA_CHOOSER_KEYS = Object.freeze(["rollKind", "d20", "providerId", "labelKey", "labelName", "breakdown"]);

export function projectRollRequestForChooser(rollRequest) {
  const data = clonePlainData(rollRequest, "rollRequest");
  if ( !data || typeof data !== "object" ) return data ?? null;
  return {
    ...pick(data, ROLL_REQUEST_CHOOSER_KEYS),
    metadata: pick(data.metadata ?? {}, ROLL_METADATA_CHOOSER_KEYS),
    source: projectEntityRefForDisclosure(data.source),
    target: projectEntityRefForDisclosure(data.target)
  };
}

const TARGET_CANDIDATE_FLAG_KEYS = Object.freeze(["targetId", "selected", "selectable", "eligible", "disposition", "kind", "share"]);
const TARGET_POLICY_CHOOSER_KEYS = Object.freeze(["minSelections", "maxSelections", "minChoices", "maxChoices", "instances"]);

function projectTargetCandidateForChooser(candidate) {
  if ( !candidate || typeof candidate !== "object" ) return null;
  return {
    ...projectEntityRefForDisclosure(candidate),
    ...pick(candidate, TARGET_CANDIDATE_FLAG_KEYS),
    ...(candidate.eligibility ? {eligibility: {ok: candidate.eligibility.ok !== false}} : {}),
    ...(candidate.target ? {target: projectEntityRefForDisclosure(candidate.target)} : {})
  };
}

/** The one creature an attack roll is against, for its roller's prompt; null for several, or one the GM keeps hidden. */
export function attackedName({rollKind, targets}) {
  if ( (rollKind !== "attack") || (targets?.length !== 1) ) return null;
  const target = targets[0]?.target ?? targets[0];
  return target?.hidden ? null : stringOrNull(target?.name);
}

/**
 * Default-deny chooser payloads: each request type sends only what the chooser-side prompt, roll
 * provider, and response validation read. Unknown request types send nothing.
 */
export function projectPendingRequestPayloadForChooser(type, payload, {privateCause=false}={}) {
  const data = payload ?? {};
  switch ( type ) {
    case RESOLUTION_REQUEST_TYPES.ROLL: {
      // A save's roller controls the saver, so its name travels: the prompt says whose save it is.
      const target = normalizeArray(data.targets)[0];
      const saver = (data.rollKind === "save") ? stringOrNull(target?.name ?? target?.target?.name) : null;
      // So does the creature a draw is rolled for (Prismatic Spray's ray), with the choice it fills,
      // or a contest's opponent, with the skill it rolls.
      const drawer = (["draw", "contest"].includes(data.rollKind) && (normalizeArray(data.targets).length === 1))
        ? stringOrNull(target?.name ?? target?.target?.name) : null;
      // And the one an attack is against: several rays ask for their rolls at once.
      const attacked = attackedName(data);
      // What it saves with, and against which Action, as its public card will name it; not one whose card only some may
      // read (`privateCause`).
      const ability = saver ? stringOrNull(data.ability) : null;
      const cause = (saver && !privateCause) ? stringOrNull(data.cause) : null;
      return {rollRequest: projectRollRequestForChooser(data.rollRequest ?? null), ...(saver ? {saver} : {}), ...(ability ? {ability} : {}), ...((saver && data.check) ? {check: true} : {}), ...(cause ? {cause} : {}), ...(attacked ? {attacked} : {}),
        ...(drawer ? {drawer, label: stringOrNull(data.label) ?? ""} : {})};
    }
    case RESOLUTION_REQUEST_TYPES.TARGET_SELECTION:
    case RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT: {
      const targeting = data.targeting ?? {};
      return {
        // One the authority keeps from its chooser (`undisclosed`: a GM-hidden creature in a player's area) is not sent.
        candidates: normalizeArray(data.candidates ?? data.targetSet?.candidates).filter(candidate => candidate?.undisclosed !== true)
          .map(projectTargetCandidateForChooser).filter(Boolean),
        targeting: {
          required: targeting.required === true,
          decisions: normalizeArray(targeting.decisions)
            .map(decision => ({operation: decision?.operation ?? null, targetId: decision?.targetId ?? null,
              ...(Number.isFinite(decision?.count) ? {count: decision.count} : {})})),
          refinementPolicy: pick(targeting.refinementPolicy ?? {}, TARGET_POLICY_CHOOSER_KEYS)
        }
      };
    }
    case RESOLUTION_REQUEST_TYPES.REACTION_CHOICE:
      // Candidates are already request-safe (reaction-resolver requestSafeCandidate); the event is not sent, only its line
      // (`label`, `labelData`: the public names of its source and one target, reactionEventLine).
      return pick(data, ["candidates", "options", "label", "labelData"]);
    case RESOLUTION_REQUEST_TYPES.ACTION_CONFIGURATION:
      // Its own creature and Action name the prompt; whom it is on (`onto`) stays with the GM, who may be hiding it.
      return pick(data, ["requests", "user", "actionLabel"]);
    // A choice (Legendary Resistance's yes or no; Careful Spell's creatures): its question, options, how many may be
    // picked (`type`, `max`) and what is picked already. Its question's data (`labelData`: an offer's roll total, never an
    // AC or DC, which the pipeline gives only a GM's question). `roll`: which d20 it is about (a hidden target unnamed).
    case RESOLUTION_REQUEST_TYPES.CHOICE:
      return pick(data, ["id", "label", "labelData", "description", "options", "defaultValue", "type", "max", "required", "roll"]);
    default:
      return {};
  }
}

export function sanitizePendingRequestForTransport(request, {expectedChooserUserId=null, authority=null, privateCause=false}={}) {
  const data = clonePlainData(request, "pendingRequest") ?? {};
  return {
    id: stringOrNull(data.id),
    resolutionId: stringOrNull(data.resolutionId),
    stageId: stringOrNull(data.stageId),
    type: stringOrNull(data.type),
    expectedResponseType: stringOrNull(data.expectedResponseType),
    chooser: clonePlainData(data.chooser ?? null, "pendingRequest.chooser"),
    authority: clonePlainData(data.authority ?? null, "pendingRequest.authority"),
    validation: clonePlainData(data.validation ?? {}, "pendingRequest.validation") ?? {},
    payload: projectPendingRequestPayloadForChooser(stringOrNull(data.type), data.payload, {privateCause}),
    metadata: {
      ...pick(data.metadata ?? {}, ["title", "required", "promptPortId"]),
      multiplayer: {
        expectedChooserUserId: stringOrNull(expectedChooserUserId),
        authority: clonePlainData(authority ?? null, "pendingRequest.metadata.multiplayer.authority")
      }
    }
  };
}

/* -------------------------------------------- */

/**
 * Damage or healing (`kind`) dealt with no roll (a fixed amount: Mace of Smiting's 7 on a 20, an Unarmed Strike's 1 and
 * its modifier, Heal's 70) as rows after the Action's last roll of that kind (else its last roll), so the card adds up to
 * what was dealt: one per component and hit (`targetContext.instance`) that dealt it, its amount before a save changed it
 * (a fixed penalty, `metadata.subtracted`, what it took off), labelled as a roll of it would be, extra damage by its item
 * or effect (`metadata.sourceName`), and seen as openly as that roll (else the source's own first roll, never a target's
 * save; else public).
 * shortcut: a rolled penalty (Reduce) spilling past the rolled components shows the fixed row lessened; record its amount
 * before the penalty if a fixed amount ever comes first.
 */
function withFixedAmounts(rolls, resolution, kind) {
  const seen = new Set();
  const fixed = normalizeArray(resolution?.results).flatMap(result => normalizeArray(result?.components).flatMap(component => {
    const amount = Number(component?.metadata?.subtracted ?? component?.metadata?.saveOutcomeDamagePolicy?.originalAmount
      ?? component?.amount);
    const key = `${component?.id}:${result.targetContext?.instance ?? ""}`;
    // Nothing was rolled and a save spared the creature all of it: there is nothing to add up.
    const spared = component?.metadata?.saveOutcomeDamagePolicy?.multiplier === 0;
    if ( component?.metadata?.rollRequestId || spared || !(amount > 0) || seen.has(key) ) return [];
    seen.add(key);
    return [{component, amount}];
  }));
  if ( !fixed.length ) return rolls;
  const at = rolls.map(roll => String(roll.type ?? "").toLowerCase().endsWith(`${kind}-roll`)).lastIndexOf(true);
  const like = rolls[at] ?? rolls.find(roll => roll.rollerKind === ROLL_AUTHORITY.SOURCE_CONTROLLER) ?? null;
  const rows = fixed.map(({component, amount}) => {
    const label = rollLabel({type: (kind === "healing") ? ROLL_TYPES.HEALING : ROLL_TYPES.DAMAGE, definition: {components: [component]}});
    const name = stringOrNull(component.metadata?.sourceName);
    return {requestId: null, type: `fixed-${kind}`, visibility: like?.visibility ?? ROLL_VISIBILITY.PUBLIC,
      rollerKind: like?.rollerKind ?? null, label: component.toZero ? {key: "WILDPATH.CHAT.Roll.ToZero"} : (name && (label?.key === "WILDPATH.CHAT.Roll.Damage"))
        ? {...label, key: "WILDPATH.CHAT.Roll.NamedDamage", name} : label, formula: null, rollResult: {total: amount}};
  });
  const cut = (at < 0) ? rolls.length : at + 1;
  return [...rolls.slice(0, cut), ...rows, ...rolls.slice(cut)];
}

/** A request's own visibility wins; where it leaves the choice to the roller (`system`), the roller's mode applies. */
function rollVisibility(request, rollResult) {
  const requested = request?.visibility ?? null;
  if ( requested && (requested !== ROLL_VISIBILITY.SYSTEM) ) return requested;
  const chosen = rollResult?.metadata?.visibility ? normalizeRollVisibility(rollResult.metadata.visibility) : null;
  return (chosen && (chosen !== ROLL_VISIBILITY.SYSTEM)) ? chosen : (requested ?? rollResult?.visibility ?? null);
}

export function sanitizeResolutionResultForTransport({state=null, result=null, authorityUserId=null, initiatorUserId=null}={}) {
  const current = state ?? result?.state ?? {};
  const actionResult = current.results?.actionResult ?? null;
  const transaction = actionResult?.steps?.at?.(-1)?.data?.transaction
    ?? actionResult?.steps?.[actionResult.steps.length - 1]?.data?.transaction
    ?? current.results?.transaction
    ?? null;
  // Several creatures' saves say whose each is.
  const several = normalizeArray(current.targets).length > 1;
  // What each damage or healing roll came to, for each creature.
  const dealt = Map.groupBy([current.results?.damageResolution, current.results?.healingResolution].flatMap(resolution => normalizeArray(resolution?.results))
    .flatMap(entry => normalizeArray(entry?.components)).filter(component => component?.metadata?.rollRequestId), component => component.metadata.rollRequestId);
  return clonePlainData({
    resolutionId: current.id ?? result?.resolutionId ?? null,
    status: current.status ?? result?.status ?? null,
    code: result?.code ?? null,
    ok: result?.ok !== false,
    authorityUserId: stringOrNull(authorityUserId),
    initiatorUserId: stringOrNull(initiatorUserId),
    action: actionResult?.context?.action ?? actionRefFromState(current),
    source: current.source ?? actionResult?.context?.source ?? null,
    targets: current.targets ?? actionResult?.context?.targets ?? [],
    configuration: current.configuration ? {
      id: current.configuration.id ?? null,
      choices: current.configuration.choices ?? current.configuration.responses ?? null,
      selectedPaymentOptionId: current.configuration.selectedPaymentOptionId ?? null
    } : null,
    rolls: withFixedAmounts(withFixedAmounts(withPenalties((current.rollResults ?? []).reduce((rolls, entry, index, entries) => {
      const requestId = entry.requestId ?? entry.rollRequest?.id ?? null;
      const request = entry.rollRequest ?? (current.rollRequests ?? []).find(candidate => candidate?.id === requestId) ?? null;
      // What an offer changed follows its own creature's roll (`targetKey`): a contest's other side may roll it hidden.
      const previous = rolls[entries.findLastIndex((other, at) => (at < index) && other.targetKey && (other.targetKey === entry.targetKey))]
        ?? rolls.at(-1);
      // A die or number an offer added to a test (Precision Attack's d8, Guided Strike's +10): named by its offer, with the
      // test's new total. A foe's dice or number taken off say so (`subtracted`: Boon of Fate's penalty).
      const added = entry.addedBy ? {key: entry.subtracted ? "WILDPATH.CHAT.Roll.Subtracted" : "WILDPATH.CHAT.Roll.Added",
        name: entry.addedBy, total: entry.roll?.total} : null;
      if ( added && !entry.rollResult && Number.isFinite(entry.added) && previous ) return [...rolls, {requestId: null,
        type: entry.type ?? null, visibility: previous.visibility, rollerKind: previous.rollerKind, label: added, formula: null,
        rollResult: {total: Math.abs(entry.added)}}];
      // A d20 set to a number (Stroke of Luck, Portent) rolls nothing: it shows as entered, seen as the roll it replaced.
      // Named by its offer with the new total, as an added die; one whose result alone was decided (Peerless Aim, a success
      // made to fail) says so, as its total stays.
      // What took a d20's place, rolled again (`rerolledBy`: Heroic Inspiration) or set to a number, stands for it on the card.
      const setTo = String(entry.type).endsWith("-set-natural") ? Number(entry.roll?.natural ?? entry.roll?.die) : null;
      const replaced = ((setTo !== null) || entry.rerolledBy) ? replacedD20(rolls, entries, index, entry) : {rolls};
      // The d20 itself, not a die added to it since, which its roller may roll more openly.
      const own = replaced.before ?? previous;
      if ( !entry.rollResult && Number.isFinite(entry.roll?.total) && previous ) return [...replaced.rolls, {requestId: null,
        type: entry.type ?? null, visibility: own.visibility, rollerKind: own.rollerKind,
        label: added ? {...added, ...((setTo !== null) ? {} : {key: "WILDPATH.CHAT.Roll.Decided"})} : (own.label ?? null),
        formula: String(own.formula ?? "").replace(/^\s*\d*d20(?:min\d+)?(?:k[hl]\d*)?/i, String(entry.roll.natural ?? entry.roll.die ?? "")) || (added ? String(entry.roll.total) : null),
        // Its floor too (Indomitable Might), so the card shows the total it counted at.
        ...((setTo !== null) ? {...replaced.row, ...detailsOf(replacedDetails(replaced.before?.details, setTo, countedRollTotal(entry.roll)))} : {}),
        rollResult: {total: entry.roll.total, natural: entry.roll.natural ?? entry.roll.die ?? null,
          ...((Number(entry.roll.totalMinimum) > 1) ? {totalMinimum: Number(entry.roll.totalMinimum)} : {})}}];
      const visibility = rollVisibility(request, entry.rollResult);
      // An added die rolled more openly than its test (a player's public die on a GM's private save) names its offer
      // but never shows the test's total.
      const label = (added && (visibility !== previous?.visibility)) ? {key: added.key, name: added.name} : added;
      return [...replaced.rolls, {
        requestId,
        type: entry.type ?? entry.semanticType ?? null,
        visibility,
        // Who rolls and what was rolled, from the authority's own request; the roller's copies are not trusted.
        rollerKind: request?.authority?.kind ?? null,
        label: label ?? withDealtType(several ? withSaver(rollLabel(request), request) : rollLabel(request), requestId, current.results?.damageResolution),
        formula: request ? (rollFormulaForRequest(request).formula ?? null) : null,
        rollResult: entry.rollResult ?? null,
        ...(replaced.row ? {...replaced.row, rerolledBy: entry.rerolledBy, ...(entry.rerolledTold ? {rerolledTold: entry.rerolledTold} : {})} : {}),
        // Damage dice rolled again (Empowered Spell): told on the damage they changed, where that is seen.
        ...((request?.metadata?.rollKind === "damage-empowered") ? {rolledAgain: true} : {}),
        ...detailsOf(rollDetails(request, entry.rollResult) ?? damageDetails(request, entry.rollResult, dealt.get(requestId)))
      }];
    }, []), current), current.results?.damageResolution, "damage"), current.results?.healingResolution, "healing"),
    outcomes: {
      attack: current.results?.attackResolution ?? null,
      save: checkedInstead(current),
      check: (current.results?.checkResolution && current.actionDefinition?.counters) ? {...current.results.checkResolution, counters: true}
        : current.results?.checkResolution ?? null,
      damage: current.results?.damageResolution ?? null,
      healing: current.results?.healingResolution ?? null,
      effects: current.results?.effectResolution ?? null,
      payment: current.results?.paymentResolution?.paymentPlan ?? null,
      ...(current.results?.movementOutcome ? {movement: current.results.movementOutcome} : {}),
      ...(current.results?.zeroHp?.length ? {zeroHp: current.results.zeroHp} : {}),
      ...(current.results?.concentrationResolution?.checks?.decisions?.length
        ? {concentration: current.results.concentrationResolution.checks.decisions} : {}),
      ...(current.input?.context?.cover?.length ? {cover: current.input.context.cover} : {}),
      ...(current.input?.context?.unaffected?.length ? {unaffected: current.input.context.unaffected} : {}),
      ...(current.input?.context?.untargeted ? {untargeted: current.input.context.untargeted} : {}),
      // Each target given more than one of the Action's instances (Magic Missile's darts at one creature): its share.
      ...(instanceShares(current).length ? {shares: instanceShares(current)} : {}),
      ...(stoppedDamage(current).length ? {stopped: stoppedDamage(current)} : {}),
      ...(targetPoolChanges(current).length ? {pools: targetPoolChanges(current)} : {})
    },
    committedMutations: sanitizeCommittedMutations(transaction),
    trace: (current.trace ?? []).map(entry => ({
      stageId: entry.stageId ?? null,
      status: entry.status ?? null,
      result: entry.result ?? null,
      code: entry.code ?? null,
      requestIds: entry.requestIds ?? []
    }))
  }, "resolutionResult");
}

/* -------------------------------------------- */

/**
 * Explicit, default-deny result projections. The sanitized result is Document-free but not
 * disclosure-safe: it carries target defenses, DCs, the initiator's payment, committed mutation values,
 * the trace, and the effective action definition; those stay on the authority.
 * - BROADCAST_SAFE: what any connected client may learn: identity, status, per-target attack/save
 *   outcome, movement outcome, and public-visibility roll totals.
 * - PARTICIPANT_PRIVATE (the initiator): the public projection plus the full roll results of every
 *   roll that is not GM-only or blind.
 */
const MOVEMENT_OUTCOME_KEYS = Object.freeze([
  "completedTransitionCount", "intendedTransitionCount", "cumulativeCost", "stopped", "reason", "committed"
]);
const FOOTPRINT_KEYS = Object.freeze(["type", "topology", "size", "anchor", "fields", "fieldKeys"]);

/**
 * What a roll is, for its line on the card, from the authority's own request: `{key}` (an attack, a save, a check,
 * healing), or for damage `{key, damageType}`; a penalty die (Reduce: `metadata.subtract`) is less damage. A request that
 * names its own comes first (`metadata.labelKey`: Boon of Spell Recall's d4, a concentration check rolled as a save). Null
 * for one the card names no other way (Empowered Spell's rerolled dice).
 */
export function rollLabel(request) {
  if ( typeof request?.metadata?.labelKey === "string" ) return {key: request.metadata.labelKey,
    ...(stringOrNull(request.metadata.labelName) ? {name: request.metadata.labelName} : {})};
  const component = request?.definition?.components?.[0] ?? null;
  const damageType = (typeof component?.damageType === "string") ? component.damageType : null;
  switch ( request?.type ) {
    case ROLL_TYPES.ATTACK: return {key: "WILDPATH.CHAT.Roll.Attack"};
    case ROLL_TYPES.SAVING_THROW: return {key: "WILDPATH.CHAT.Roll.Save"};
    case ROLL_TYPES.ABILITY_CHECK: case ROLL_TYPES.SKILL_CHECK: return {key: "WILDPATH.CHAT.Roll.Check"};
    case ROLL_TYPES.DAMAGE: return component?.metadata?.subtract ? {key: "WILDPATH.CHAT.Roll.LessDamage"}
      : {key: "WILDPATH.CHAT.Roll.Damage", ...(damageType ? {damageType} : {})};
    case ROLL_TYPES.HEALING: return {key: (component?.healingType === "temporary") ? "WILDPATH.CHAT.Roll.TemporaryHitPoints" : "WILDPATH.CHAT.Roll.Healing"};
    case ROLL_TYPES.CONCENTRATION: return {key: "WILDPATH.CHAT.Roll.Concentration"};
    default: return null;
  }
}

/**
 * A damage roll's label with the type it dealt, where that is one type: what the hit settled after the roll was asked
 * (`damage-types` with `critical`, the better of several types), not the type the request names.
 */
function withDealtType(label, requestId, damageResolution) {
  if ( !label?.damageType || !requestId ) return label;
  const types = new Set(normalizeArray(damageResolution?.results).flatMap(result => normalizeArray(result?.components))
    .filter(component => component?.metadata?.rollRequestId === requestId).map(component => component.damageType));
  const [type] = types;
  return ((types.size === 1) && type) ? {...label, damageType: type} : label;
}

/**
 * The d20 that `entry` (at `index`) took the place of, the last its creature rolled: `rolls` with it marked, and what
 * the new `row` keeps of it, its total with any die added since. Only `rolls` without one. Of an attack whose hits each
 * roll their own d20 (`instance`), only the first is ever rolled again or set (requestInstanceAttacks).
 */
function replacedD20(rolls, entries, index, entry) {
  const same = other => !(other.instance > 0) && (!other.targetKey || !entry.targetKey || (other.targetKey === entry.targetKey));
  const at = entries.findLastIndex((other, place) => (place < index) && same(other)
    && (other.rollRequest?.metadata?.d20 || String(other.type).endsWith("-set-natural")));
  const before = rolls[at];
  if ( !before ) return {rolls};
  const total = entries.slice(at, index).findLast(other => same(other) && Number.isFinite(other.roll?.total))?.roll ?? before.rollResult;
  return {before, rolls: rolls.with(at, {...before, replacedBy: index}),
    row: {replaces: {by: index, visibility: before.visibility, rollerKind: before.rollerKind, total: countedRollTotal(total)}}};
}

/**
 * `rolls` with the attack's and the check's own marked where a reaction took something off after the roll (Cutting Words:
 * `attack-penalty`, `check-penalty`), so its card's total agrees with its outcome. `rolls` stand in the order of
 * `rollResults`. shortcut: a contest's lowered roll is not marked; upgrade with the side each row belongs to.
 */
function withPenalties(rolls, {input, rollResults=[]}) {
  const marked = [...rolls];
  const mark = (kind, roll, instance=0) => {
    const taken = -normalizeArray(roll?.modifiers).reduce((sum, {id, value}) => sum + ((id === `${kind}-penalty`) ? value : 0), 0);
    const at = taken ? rollResults.findLastIndex(entry => ((entry.instance ?? 0) === instance)
      && ((entry.type === `${kind}-set-natural`) || (entry.rollRequest?.metadata?.d20 && (entry.rollRequest.metadata.rollKind === kind)))) : -1;
    if ( marked[at] ) marked[at] = {...marked[at], details: loweredDetails(marked[at].details, taken, countedRollTotal(roll))};
  };
  (input?.attack?.rolls ?? [input?.attack?.roll]).forEach((roll, instance) => mark("attack", roll, instance));
  if ( !input?.check?.opponent ) mark("check", input?.check?.roll);
  return marked;
}

/**
 * The rolls a card shows, a replaced one folded into the roll that took its place (`details.was`): both are seen by the
 * same readers, or else each stands as it is, with nothing of the hidden one. What rolled it again is named as players may
 * read it (`rerolledTold`) unless the card is GMs' alone (`whole`).
 */
function foldReplaced(rolls, shown, whole) {
  const folded = new Set();
  const seen = rolls.filter(shown);
  const again = seen.some(entry => entry.details?.again);
  return seen.filter(entry => !(again && entry.rolledAgain)).map(({replaces, rerolledBy, rerolledTold, ...entry}) => {
    if ( !replaces || !shown(replaces) || (replaces.total === null) ) return entry;
    folded.add(replaces.by);
    const by = (whole ? null : rerolledTold) ?? rerolledBy;
    return {...entry, details: {...entry.details, was: {total: replaces.total, ...(by ? {by} : {})}}};
  }).filter(entry => !folded.has(entry.replacedBy));
}

/** A roll's `details` (roll-details.mts), when it has any. */
const detailsOf = details => (details ? {details} : {});

/** The outcome of an Action's saves, each marked `check` where its targets made an ability check instead (`save.check`). */
function checkedInstead(state) {
  const saves = state.results?.saveResolution ?? null;
  return (saves && state.input?.save?.check) ? {...saves, results: normalizeArray(saves.results).map(result => ({...result, check: true}))} : saves;
}

/** `label` with the creature that rolled this save (`creature`), by its public name: a hidden Token has none (publicName). */
function withSaver(label, request) {
  const saver = ([ROLL_TYPES.SAVING_THROW, ROLL_TYPES.CONCENTRATION].includes(request?.type) || request?.metadata?.targetCheck) ? (request.source?.target ?? request.source) : null;
  return (label && saver?.name && !saver.hidden) ? {...label, creature: saver.name} : label;
}

/**
 * A roll's label as published: a card key, a damage type of plain letters, whose save it is, and an added die's offer name
 * and the test's new total; or null.
 */
function projectRollLabel(label) {
  if ( (typeof label?.key !== "string") || !label.key.startsWith("WILDPATH.CHAT.Roll.") ) return null;
  return {key: label.key, ...((typeof label.damageType === "string") && /^[a-z]+$/u.test(label.damageType) ? {damageType: label.damageType} : {}),
    ...(stringOrNull(label.creature) ? {creature: label.creature} : {}),
    ...(stringOrNull(label.name) ? {name: label.name} : {}), ...(Number.isFinite(label.total) ? {total: label.total} : {})};
}

export function projectResolutionResultForDisclosure(result, classification) {
  const disclosure = normalizeDisclosure(classification);
  if ( !disclosure ) throw new TypeError("Resolution result projection requires a disclosure classification.");
  const data = clonePlainData(result ?? {}, "resolutionResult") ?? {};
  const publicResult = projectPublicResolutionResult(data);
  if ( disclosure === DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE ) return {...publicResult, disclosure};
  return {
    ...publicResult,
    rolls: normalizeArray(data.rolls)
      .filter(participantMaySeeRoll)
      .map(entry => clonePlainData({
        requestId: entry.requestId ?? null,
        type: entry.type ?? null,
        visibility: entry.visibility ?? null,
        label: projectRollLabel(entry.label),
        rollResult: entry.rollResult ?? null
      }, "resolutionResult.rolls")),
    disclosure
  };
}

/**
 * The result a chat card shows: the public projection with the rolls every reader of the card may see. Foundry shows a
 * whispered card to its recipients (`chatVisibilityForMode`) and to its author (the initiator) unless it is blind, so a
 * card only GMs read (blind, or a GM's own) shows every roll, one a player reads (their GM-only or `self` card) the
 * rolls that player may see, and a public card public rolls only.
 */
export function projectResolutionResultForCard(result, {messageMode=null, initiatorUserId=null, gmUserIds=[]}={}) {
  const {whisper, blind} = chatVisibilityForMode(messageMode, {initiatorUserId, gmUserIds});
  const readers = blind || !initiatorUserId ? whisper : [...whisper, initiatorUserId];
  const disclosure = !whisper.length ? DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE
    : readers.every(id => gmUserIds.includes(id)) ? DISCLOSURE_CLASSIFICATIONS.GM_PRIVATE : DISCLOSURE_CLASSIFICATIONS.PARTICIPANT_PRIVATE;
  const shown = {[DISCLOSURE_CLASSIFICATIONS.GM_PRIVATE]: () => true,
    [DISCLOSURE_CLASSIFICATIONS.PARTICIPANT_PRIVATE]: participantMaySeeRoll}[disclosure];
  return {...projectPublicResolutionResult(clonePlainData(result ?? {}, "resolutionResult") ?? {}, shown,
    {whole: disclosure === DISCLOSURE_CLASSIFICATIONS.GM_PRIVATE}), disclosure};
}

/**
 * `gm-only` is Foundry's "Private GM Roll": the GM and the roller see it. The initiator owns the acting
 * Actor, so source-controller rolls are theirs; another roller's gm-only roll and every blind roll are not.
 */
function participantMaySeeRoll(entry) {
  if ( entry?.visibility === "blind" ) return false;
  return entry?.visibility !== "gm-only" || entry?.rollerKind === ROLL_AUTHORITY.SOURCE_CONTROLLER;
}

function projectMovementOutcome(movement) {
  if ( !movement || typeof movement !== "object" ) return null;
  return {
    ...pick(movement, MOVEMENT_OUTCOME_KEYS),
    ...(movement.footprint ? {footprint: pick(movement.footprint, FOOTPRINT_KEYS)} : {})
  };
}

/** `whole`: a card only GMs read, which tells where every roll came from; another's tells it of a player's creature alone. */
function projectPublicResolutionResult(data, shown=entry => entry?.visibility === "public", {whole=false}={}) {
  return clonePlainData({
    resolutionId: data.resolutionId ?? null,
    status: data.status ?? null,
    code: data.code ?? null,
    ok: data.ok !== false,
    authorityUserId: stringOrNull(data.authorityUserId),
    initiatorUserId: stringOrNull(data.initiatorUserId),
    action: projectEntityRefForDisclosure(data.action),
    source: projectEntityRefForDisclosure(data.source),
    targets: normalizeArray(data.targets).map(projectEntityRefForDisclosure),
    outcomes: {
      // A hit that landed on a duplicate (Mirror Image) is shown as such.
      attack: projectContestOutcome(data.outcomes?.attack, ["hit", "critical", "outcome"], ["decoy"]),
      // A save turned into a success, and by what when a feature or item did (Ring of Evasion: its name, as the card says).
      save: projectContestOutcome(data.outcomes?.save, ["success", "critical", "outcome"], ["succeededInstead", "check"], ["succeededBy"]),
      // The acting creature's own check: whether it succeeded, never its DC or margin.
      // `counters`: it decided whether the Action it answers was stopped, which the table sees.
      check: data.outcomes?.check ? {success: data.outcomes.check.success === true, ...(data.outcomes.check.counters ? {counters: true} : {})} : null,
      movement: projectMovementOutcome(data.outcomes?.movement),
      // Who stayed up at 0 Hit Points and by what (Relentless Endurance): never its DC or roll.
      ...(normalizeArray(data.outcomes?.zeroHp).some(entry => entry?.kept === true) ? {zeroHp: normalizeArray(data.outcomes.zeroHp)
        .filter(entry => (entry?.kept === true) && entry.target)
        .map(entry => ({target: projectEntityRefForDisclosure(entry.target), name: stringOrNull(entry.name), kept: true}))} : {}),
      // Whose concentration a check kept or ended, as its effects staying or ending show anyway: never its DC or roll.
      ...(publicConcentrationOutcomes(data.outcomes?.concentration).length
        ? {concentration: publicConcentrationOutcomes(data.outcomes.concentration)} : {}),
      // Each target's cover, as everyone at the table can see it.
      ...(normalizeArray(data.outcomes?.cover).length ? {cover: normalizeArray(data.outcomes.cover).filter(entry => entry?.target)
        .map(entry => ({target: projectEntityRefForDisclosure(entry.target), degree: stringOrNull(entry.degree)}))} : {}),
      // Who took a target's damage instead (`redirectedFrom`: Arrow-Catching Shield, Cloud Rune), as its reaction's own card
      // says too: the two creatures, never the amount.
      ...(publicRedirects(data.outcomes?.damage).length ? {redirected: publicRedirects(data.outcomes.damage)} : {}),
      // The targets the Action did nothing to (`Unaffected`), as the table sees nothing happen to them.
      ...(normalizeArray(data.outcomes?.unaffected).length ? {unaffected: normalizeArray(data.outcomes.unaffected)
        .map(projectEntityRefForDisclosure)} : {}),
      // It was used with no confirmed target; `dc` its save DC, there for a player's creature only; `area` the lasting area aimed at.
      ...(data.outcomes?.untargeted ? {untargeted: {dc: Number.isFinite(data.outcomes.untargeted.dc) ? data.outcomes.untargeted.dc : null,
        ...(stringOrNull(data.outcomes.untargeted.area) ? {area: String(data.outcomes.untargeted.area)} : {})}} : {}),
      // How many of its darts or rays each target was given, as the table sees them strike.
      ...(normalizeArray(data.outcomes?.shares).length ? {shares: normalizeArray(data.outcomes.shares).filter(entry => entry?.target)
        .map(entry => ({target: projectEntityRefForDisclosure(entry.target), count: Number(entry.count) || 0}))} : {}),
      // Whose damage a reaction took off whole (Shield against Magic Missile), as its Hit Points staying as they are shows.
      ...(normalizeArray(data.outcomes?.stopped).length ? {stopped: normalizeArray(data.outcomes.stopped)
        .map(projectEntityRefForDisclosure)} : {}),
      // What it gave to or took from a target's pools (`targetPools`): the pool's id and how much, never what is left. The card
      // names the pool, as players may read it.
      ...(normalizeArray(data.outcomes?.pools).length ? {pools: normalizeArray(data.outcomes.pools).filter(entry => entry?.target)
        .map(entry => ({target: projectEntityRefForDisclosure(entry.target), resourceId: stringOrNull(entry.resourceId), change: Number(entry.change) || 0}))} : {}),
      // The conditions and effects it gave or ended, by target, as their icons on its Tokens show anyway: a condition by
      // its id, an Action's own effect by its name; never their rules, durations or sources.
      ...(publicEffectOutcomes(data.outcomes?.effects).length ? {effects: publicEffectOutcomes(data.outcomes.effects)} : {})
    },
    rolls: foldReplaced(normalizeArray(data.rolls), shown, whole)
      // Damage whose dice were changed since is shown at what it counts, as a floored total.
      .map(entry => ((entry.details?.dice && entry.details.was) ? {...entry, rollResult: {total: entry.details.total}} : entry))
      .map(entry => ({
        requestId: entry.requestId ?? null,
        type: entry.type ?? null,
        visibility: entry.visibility,
        natural: entry.rollResult?.natural ?? null,
        total: countedRollTotal(entry.rollResult),
        formula: entry.formula ?? null,
        label: projectRollLabel(entry.label),
        // A floored total is shown as entered: the dice would show the lower roll.
        foundryRoll: (countedRollTotal(entry.rollResult) === (entry.rollResult?.total ?? null)) ? publicFoundryRoll(entry.rollResult) : null,
        ...detailsOf((whole || entry.details?.open || !entry.details) ? entry.details : plainDetails(entry.details))
      }))
  }, "resolutionResult.broadcast");
}

/** What a committed Action did to its targets' own pools (`targetPools`). */
function targetPoolChanges(state) {
  return normalizeArray(state.mutationPlans).filter(plan => plan?.ofTarget).flatMap(plan => poolChanges(plan.plan)
    .filter(({change}) => change).map(({resourceId, change}) => ({target: plan.ofTarget, resourceId, change})));
}

function instanceShares(state) {
  return normalizeArray(state.results?.targetResolution?.targetContexts)
    .filter(context => !context?.excluded && context.target && Number.isInteger(context.instances) && (context.instances > 1))
    .map(context => ({target: mutationTargetIdentity(context.target), count: context.instances}));
}

/** The targets a reaction's reduction (`reductionsByTarget`) left with no damage from any of the Action's hits on them. */
function stoppedDamage(state) {
  const reduced = state.input?.durability?.reductionsByTarget;
  if ( !reduced ) return [];
  const totals = new Map();
  for ( const {target, total} of normalizeArray(state.results?.damageDurabilityResolution?.adjustedDamageResults) ) {
    if ( !target || !resolveTargetLookupValue(reduced, target) ) continue;
    const identity = mutationTargetIdentity(target);
    const key = JSON.stringify(identity);
    totals.set(key, {identity, total: (totals.get(key)?.total ?? 0) + (Number(total) || 0)});
  }
  return [...totals.values()].filter(entry => entry.total === 0).map(entry => entry.identity);
}

/** A damage resolution's redirected results as the card shows them: whose damage it was, and who took it. */
function publicRedirects(damage) {
  return normalizeArray(damage?.results).filter(result => result?.redirectedFrom && result.target)
    .map(result => ({target: projectEntityRefForDisclosure(result.redirectedFrom), to: projectEntityRefForDisclosure(result.target)}));
}

/** A concentration check's decisions as the card shows them: who checked and whether it kept its concentration. */
function publicConcentrationOutcomes(decisions) {
  return normalizeArray(decisions).filter(decision => decision?.checkRequest?.target
    && [CONCENTRATION_OUTCOMES.BROKEN, CONCENTRATION_OUTCOMES.MAINTAINED].includes(decision.outcome))
    .map(decision => ({target: projectEntityRefForDisclosure(decision.checkRequest.target),
      kept: decision.outcome === CONCENTRATION_OUTCOMES.MAINTAINED}));
}

/**
 * An effect resolution's condition plans as the card shows them: who, which, and whether it ended. An Action's plan
 * targets a target context (`{id: "token:<scene>.<token>", target: <its ref>}`), whose ref the card matches its targets by.
 */
function publicEffectOutcomes(effects) {
  return normalizeArray(effects?.mutationPlans).filter(plan => (plan?.type === "conditionEffect") && plan.target
    && Number.isFinite(Number(plan.levels)) && (Number(plan.levels) !== 0))
    .map(plan => ({target: projectEntityRefForDisclosure(mutationTargetIdentity(plan.target)),
      ...(plan.definition?.custom ? {name: stringOrNull(plan.definition.name)} : {conditionId: stringOrNull(plan.conditionId)}),
      removed: Number(plan.levels) < 0}))
    .filter(entry => entry.name || entry.conditionId);
}

/**
 * The roller's Foundry Roll JSON, for chat dice display. It comes from the roller's client, so it is
 * published only when evaluated and matching the authority-validated total.
 * shortcut: individual die faces are not cross-checked against the validated dice; check them if a
 * consumer ever reads faces from this JSON for rules.
 */
function publicFoundryRoll(rollResult) {
  const roll = rollResult?.raw?.foundryRoll;
  if ( !roll || typeof roll !== "object" || roll.evaluated !== true ) return null;
  if ( !Number.isFinite(rollResult.total) || roll.total !== rollResult.total ) return null;
  return roll;
}

/** Each result's `keys` (null when missing), and its `flags` only when they are set. */
function projectContestOutcome(outcome, keys, flags=[], names=[]) {
  if ( !outcome || typeof outcome !== "object" ) return null;
  return {
    ok: outcome.ok !== false,
    results: normalizeArray(outcome.results).map(entry => ({
      target: projectEntityRefForDisclosure(entry?.target ?? null),
      ...Object.fromEntries(keys.map(key => [key, entry?.[key] ?? null])),
      ...Object.fromEntries(flags.filter(key => entry?.[key] === true).map(key => [key, true])),
      ...Object.fromEntries(names.filter(key => typeof entry?.[key] === "string").map(key => [key, entry[key]]))
    }))
  };
}

/**
 * Error diagnostics on the wire are default-deny: code and reason travel in the envelope itself, and
 * `data` keeps only the resolution status. Failure objects can carry the request, the local
 * ResolutionState, provider input, or scalar secrets; the sender's local error log keeps them.
 */
const ERROR_DATA_TRANSPORT_KEYS = Object.freeze(["status", "reaction"]);

export function sanitizeResolutionErrorDataForTransport(data) {
  if ( !data || typeof data !== "object" || Array.isArray(data) ) return {};
  return Object.fromEntries(ERROR_DATA_TRANSPORT_KEYS
    .filter(key => typeof data[key] === "string")
    .map(key => [key, data[key].slice(0, 64)]));
}

export function normalizeAuthorityUsers(users, {activeGMUserId=null}={}) {
  const collectionActiveGMId = stringOrNull(users?.activeGM?.id ?? users?.activeGM?.userId);
  const entries = collectionContents(users)
    .map(normalizeAuthorityUser)
    .filter(user => user.id);
  const designatedGMId = stringOrNull(activeGMUserId)
    ?? collectionActiveGMId
    ?? entries.find(user => user.active && user.isGM && user.isActiveGM)?.id
    ?? entries.filter(user => user.active && user.isGM)
      .sort((a, b) => a.id.localeCompare(b.id))[0]?.id
    ?? null;
  return entries
    .map(user => ({
      ...user,
      isActiveGM: user.id === designatedGMId
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function activeGMUserIdFrom(users, explicit=null) {
  return normalizeAuthorityUsers(users, {activeGMUserId: explicit})
    .find(user => user.active && user.isGM && user.isActiveGM)?.id ?? null;
}

/* -------------------------------------------- */

/** The active GM's id and the user directory as they are at each call: `users` and `activeGMUserId` may be functions of live state. */
export function authorityDirectory(users, activeGMUserId) {
  const activeGMId = () => (typeof activeGMUserId === "function" ? activeGMUserId() : activeGMUserId) ?? null;
  const userDirectory = () => normalizeAuthorityUsers(typeof users === "function" ? users() : users, {activeGMUserId: activeGMId()});
  return {activeGMId, userDirectory};
}

/** Whether this client may commit without a GM: `canCommitLocally`, or what it answers for `context`. Only `true` is a yes. */
export async function evaluateLocalCommitPermission(canCommitLocally, context) {
  return (typeof canCommitLocally === "function" ? await canCommitLocally(context) : canCommitLocally) === true;
}

/** Sends one envelope; a missing transport or one that throws is a refusal, never an exception. */
export async function sendResolutionEnvelope(transport, envelope) {
  if ( !transport || typeof transport.send !== "function" ) return {
    ok: false,
    code: MULTIPLAYER_AUTHORITY_CODES.TRANSPORT_UNAVAILABLE,
    reason: "No ResolutionTransportPort is available.",
    envelope
  };
  try {
    const sent = await transport.send(envelope);
    return sent?.ok === false
      ? sent
      : {ok: true, code: MULTIPLAYER_AUTHORITY_CODES.OK, envelope, sent};
  } catch (error) {
    return {
      ok: false,
      code: MULTIPLAYER_AUTHORITY_CODES.TRANSPORT_SEND_FAILED,
      reason: error?.message ?? String(error),
      envelope
    };
  }
}

/* -------------------------------------------- */

export function selectResolutionAuthority({
  initiatorUserId=null,
  localUserId=null,
  users=[],
  activeGMUserId=null,
  allowLocalWithoutGM=false,
  canCommitLocally=false
}={}) {
  const initiator = stringOrNull(initiatorUserId);
  const local = stringOrNull(localUserId) ?? initiator;
  const directory = normalizeAuthorityUsers(users, {activeGMUserId});
  const activeGMId = activeGMUserIdFrom(directory, activeGMUserId);
  if ( activeGMId ) {
    return authoritySuccess({
      userId: activeGMId,
      mode: initiator === activeGMId ? "initiating-gm" : "active-gm",
      activeGMUserId: activeGMId
    });
  }
  if ( allowLocalWithoutGM && initiator && local && refsMatch(initiator, local) && canCommitLocally === true ) {
    return authoritySuccess({
      userId: initiator,
      mode: "local-no-active-gm",
      activeGMUserId: null
    });
  }
  return failure(
    MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE,
    "No active GM is available and local authority is not permitted.",
    {initiatorUserId: initiator, activeGMUserId: activeGMId}
  );
}

/* -------------------------------------------- */

export function resolveRequestChooser({
  request=null,
  users=[],
  initiatorUserId=null,
  preferInitiator=false,
  authorityUserId=null,
  activeGMUserId=null,
  sourceControllerUserIds=[],
  targetControllerUserIds=[],
  allowGMFallback=true
}={}) {
  const directory = normalizeAuthorityUsers(users, {activeGMUserId});
  const activeGMId = activeGMUserIdFrom(directory, activeGMUserId);
  const policy = normalizeRequestAuthority(requestAuthorityFor(request));
  const kind = policy.kind ?? defaultRequestAuthorityKind(request);
  if ( kind === REQUEST_AUTHORITY_POLICIES.AUTOMATIC || kind === REQUEST_AUTHORITY_POLICIES.LOCAL ) {
    const authority = activeUserById(directory, authorityUserId) ?? activeUserById(directory, activeGMId);
    if ( authority ) return requestChooserSuccess(authority.id, {kind, policy});
    return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_AUTHORITY_UNAVAILABLE, "Automatic request authority is unavailable.", {kind, policy});
  }
  if ( kind === REQUEST_AUTHORITY_POLICIES.GM ) {
    const gm = activeUserById(directory, activeGMId) ?? firstActiveGM(directory);
    if ( gm ) return requestChooserSuccess(gm.id, {kind, policy});
    return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_AUTHORITY_UNAVAILABLE, "GM request authority is unavailable.", {kind, policy});
  }
  if ( kind === REQUEST_AUTHORITY_POLICIES.SPECIFIC ) {
    const candidates = uniqueStrings([
      policy.userId,
      policy.userRef,
      policy.id,
      ...(policy.userIds ?? []),
      ...(policy.userRefs ?? [])
    ]);
    // In the order the authority names them (a creature's players before the GM), not the directory's.
    const user = candidates.map(ref => activeUserById(directory, ref)).find(Boolean);
    return resolveControllerChooser({
      kind,
      policy,
      directory,
      controllerUserIds: user ? [user.id] : [],
      activeGMId,
      allowGMFallback,
      unavailableReason: "Specific request authority is unavailable."
    });
  }
  if ( kind === REQUEST_AUTHORITY_POLICIES.TARGET_CONTROLLER ) {
    return resolveControllerChooser({
      kind,
      policy,
      directory,
      controllerUserIds: targetControllerUserIds,
      activeGMId,
      allowGMFallback,
      unavailableReason: "Target controller is unavailable."
    });
  }
  // Who used the Action answers for its creature, not whichever of its controllers the directory lists first.
  const initiator = preferInitiator ? activeUserById(directory, initiatorUserId) : null;
  return resolveControllerChooser({
    kind: REQUEST_AUTHORITY_POLICIES.SOURCE_CONTROLLER,
    policy,
    directory,
    controllerUserIds: initiator ? [initiator.id] : uniqueStrings([...normalizeArray(sourceControllerUserIds), initiatorUserId]),
    activeGMId,
    allowGMFallback,
    unavailableReason: "Source controller is unavailable."
  });
}

/* -------------------------------------------- */

export function commitAuthorityForUser({userId=null, users=[], activeGMUserId=null, canCommit=false}={}) {
  const id = stringOrNull(userId);
  const directory = normalizeAuthorityUsers(users, {activeGMUserId});
  const user = activeUserById(directory, id);
  const activeGMId = activeGMUserIdFrom(directory, activeGMUserId);
  const activeGMCommit = !!activeGMId && id === activeGMId && user?.isGM === true;
  const localCommit = canCommit === true && !!id;
  return {
    isGM: user?.isGM === true,
    canCommit: activeGMCommit || localCommit,
    userId: id,
    activeUserId: activeGMId ?? (localCommit ? id : null),
    activeGMId
  };
}

/* -------------------------------------------- */

/**
 * Insertion-ordered cache that keeps the newest `limit` entries. `onEvict(key, value)` lets an owner
 * release state tied to an evicted entry (for example a finished resolution's record).
 */
export function createBoundedIdCache({limit=200, onEvict=null}={}) {
  const entries = new Map();
  const max = Math.max(finiteInteger(limit) ?? 200, 1);
  return {
    has(id) {
      return entries.has(String(id));
    },
    add(id, value=true) {
      const key = String(id);
      if ( entries.has(key) ) entries.delete(key);
      entries.set(key, value);
      while ( entries.size > max ) {
        const [oldest, evicted] = entries.entries().next().value;
        entries.delete(oldest);
        onEvict?.(oldest, evicted);
      }
      return value;
    },
    get(id) {
      return entries.get(String(id));
    },
    get size() {
      return entries.size;
    }
  };
}

/** Append to a diagnostic log, dropping the oldest entries beyond `limit`. */
export function pushBounded(list, entry, limit=200) {
  list.push(entry);
  const max = Math.max(finiteInteger(limit) ?? 200, 1);
  if ( list.length > max ) list.splice(0, list.length - max);
  return entry;
}

/* -------------------------------------------- */

export {clonePlainData};

export function isPlainSerializableData(value) {
  return findNonPlainData(value, "value") == null;
}

/* -------------------------------------------- */

function requestAuthorityFor(request) {
  return request?.authority
    ?? request?.chooser
    ?? request?.payload?.rollRequest?.authority
    ?? request?.payload?.rollRequest?.chooser
    ?? null;
}

function defaultRequestAuthorityKind(request) {
  if ( request?.type === RESOLUTION_REQUEST_TYPES.ROLL && request?.payload?.rollKind === "save" ) {
    return REQUEST_AUTHORITY_POLICIES.TARGET_CONTROLLER;
  }
  return REQUEST_AUTHORITY_POLICIES.SOURCE_CONTROLLER;
}

function normalizeRequestAuthority(value) {
  if ( typeof value === "string" ) return {kind: value};
  const data = value && typeof value === "object" ? value : {};
  return {
    ...clonePlainData(data, "authority"),
    kind: stringOrNull(data.kind ?? data.type ?? data.role)
  };
}

function resolveControllerChooser({
  kind,
  policy,
  directory,
  controllerUserIds,
  activeGMId,
  allowGMFallback,
  unavailableReason
}) {
  const user = selectActiveUser(directory, controllerUserIds);
  if ( user ) return requestChooserSuccess(user.id, {kind, policy});
  if ( allowGMFallback !== false ) {
    const gm = activeUserById(directory, activeGMId) ?? firstActiveGM(directory);
    if ( gm ) return requestChooserSuccess(gm.id, {kind, policy, fallback: "gm"});
  }
  return failure(MULTIPLAYER_AUTHORITY_CODES.REQUEST_AUTHORITY_UNAVAILABLE, unavailableReason, {kind, policy});
}

function normalizeAuthorityUser(user, index=0) {
  const id = stringOrNull(user?.id ?? user?.userId ?? user?.uuid ?? user?._id);
  return {
    id,
    userRef: stringOrNull(user?.uuid ?? user?.userRef ?? (id ? `User.${id}` : null)),
    active: user?.active !== false && user?.online !== false && user?.connected !== false,
    isGM: user?.isGM === true || user?.gm === true || user?.role === "gm",
    isActiveGM: user?.isActiveGM === true,
    label: stringOrNull(user?.name ?? user?.label) ?? id ?? `User ${index + 1}`,
    permissions: clonePlainData(user?.permissions ?? {}, "user.permissions") ?? {}
  };
}

function requestChooserSuccess(userId, data={}) {
  return {
    ok: true,
    code: MULTIPLAYER_AUTHORITY_CODES.OK,
    reason: null,
    userId,
    ...clonePlainData(data, "requestChooser")
  };
}

function authoritySuccess(data={}) {
  return {
    ok: true,
    code: MULTIPLAYER_AUTHORITY_CODES.OK,
    reason: null,
    ...clonePlainData(data, "authority")
  };
}

function actionRefFromState(state) {
  return {
    id: state.actionDefinition?.id ?? null,
    name: state.actionDefinition?.label ?? null,
    type: state.actionDefinition?.category ?? "action",
    source: state.actionDefinition?.source ?? null
  };
}

function sanitizeCommittedMutations(transaction) {
  const committed = transaction?.committed ?? transaction?.operations ?? [];
  return normalizeArray(committed).map(operation => ({
    id: operation?.id ?? null,
    type: operation?.type ?? null,
    actorRef: operation?.actorRef ?? operation?.metadata?.actorRef ?? null,
    ...(operation?.documentRef ? {documentRef: operation.documentRef} : {}),
    role: operation?.metadata?.role ?? null
  }));
}

function firstActiveGM(users) {
  return users.filter(user => user.active && user.isGM)
    .sort((a, b) => a.id.localeCompare(b.id))[0] ?? null;
}

function activeUserById(users, id) {
  const ref = stringOrNull(id);
  if ( !ref ) return null;
  return users.find(user => user.active && userMatchesRef(user, ref)) ?? null;
}

/** The first of `refs` who is active, in the order they are named (a creature's own player first), not the directory's. */
function selectActiveUser(users, refs) {
  return uniqueStrings(refs).map(ref => activeUserById(users, ref)).find(Boolean) ?? null;
}

function userMatchesRef(user, ref) {
  return refsMatch(user.id, ref) || refsMatch(user.userRef, ref);
}

function refsMatch(left, right) {
  const a = normalizeRef(left);
  const b = normalizeRef(right);
  return !!a && !!b && a === b;
}

function normalizeRef(value) {
  return stringOrNull(value)?.replace(/^User[.]/, "") ?? null;
}

/** Copy only the listed own keys, as detached plain data. */
function pick(value, keys) {
  if ( !value || typeof value !== "object" ) return {};
  return Object.fromEntries(keys.filter(key => value[key] !== undefined)
    .map(key => [key, clonePlainData(value[key], key)]));
}

function failure(code, reason, data={}) {
  return {
    ok: false,
    code,
    reason,
    ...clonePlainData(data, "failure")
  };
}

function createMessageId(type=null) {
  const token = String(type ?? "message").toLowerCase().replace(/[^a-z0-9-]+/g, "-") || "message";
  return `resolution-message:${token}:${Date.now()}:${nextMessageSequence++}`;
}

function finiteInteger(value) {
  if ( value == null || value === "" ) return null;
  if ( typeof value === "object" || typeof value === "function" || typeof value === "boolean" ) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : null;
}
