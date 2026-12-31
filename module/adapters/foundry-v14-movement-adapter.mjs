import {WILDPATH} from "../config.mjs";
import {
  createFoundryV14TacticalGridAdapter,
  FOUNDRY_TACTICAL_GRID_CODES
} from "./foundry-v14-tactical-grid-adapter.mjs";
import {
  ECONOMY_CAPABILITIES,
  ECONOMY_UNITS
} from "../helpers/action-economy.mjs";
import {
  MOVEMENT_KINDS,
  MOVEMENT_MEASUREMENT_MODES,
  createMovementCapability,
  deriveMovementBudget
} from "../helpers/movement.mjs";
import {freeMovementFeet, MOVEMENT_MODE_CODES, movementAllowance, willingCostMultiplier, willingMode} from "../helpers/movement-modes.mjs";
import {movementTracked, movementTurn} from "../helpers/combat.mjs";
import {canJump, jumpCheck} from "./foundry-v14-jump.mjs";
import {directedMovementPolicy} from "./foundry-v14-fear.mjs";
import {difficultTerrainPolicy} from "./foundry-v14-terrain.mjs";
import {creatureOccupancyPolicy, creatureSpaceTerrainPolicy} from "./foundry-v14-occupancy.mjs";
import {mountOf} from "./foundry-v14-creature-tokens.mjs";
import {dragPolicy} from "./foundry-v14-carry.mjs";
import {areaBarPolicy} from "./foundry-v14-persistent-areas.mjs";
import {
  alternatingDiagonals,
  createMovementPath,
  evaluateMovementPath,
  stepSpaces
} from "../helpers/movement-paths.mjs";
import {
  CREATURE_SIZES,
  fieldDistance,
  fieldKey
} from "../helpers/grid-footprints.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  clonePlainData,
  isPlainSerializableData
} from "../helpers/multiplayer-authority.mjs";
import {collectionContents} from "../helpers/collections.mjs";
import {clonePlain, normalizeArray, stringOrNull, uniqueStrings} from "../helpers/values.mjs";

export const FOUNDRY_MOVEMENT_CODES = Object.freeze({
  OK: "OK",
  INVALID_INTENT: "INVALID_INTENT",
  INVALID_COMPLETION: "INVALID_COMPLETION",
  NOT_ON_ITS_TURN: "MOVEMENT_NOT_ON_ITS_TURN",
  RIDING: "MOVEMENT_RIDING",
  MISSING_MOVEMENT_ID: "MISSING_MOVEMENT_ID",
  MOVEMENT_NOT_APPROVED: "MOVEMENT_NOT_APPROVED",
  MOVEMENT_ALREADY_COMMITTED: "MOVEMENT_ALREADY_COMMITTED",
  MOVEMENT_REJECTED: "MOVEMENT_REJECTED",
  JUMP_TOO_FAR: "MOVEMENT_JUMP_TOO_FAR",
  MOVEMENT_UNAFFORDABLE: "MOVEMENT_UNAFFORDABLE",
  MOVEMENT_COMMIT_FAILED: "MOVEMENT_COMMIT_FAILED",
  SCENE_NOT_FOUND: "SCENE_NOT_FOUND",
  TOKEN_NOT_FOUND: "TOKEN_NOT_FOUND",
  ACTOR_NOT_FOUND: "ACTOR_NOT_FOUND",
  MOVEMENT_RESOURCE_NOT_FOUND: "MOVEMENT_RESOURCE_NOT_FOUND",
  COMPLETE_PATH_UNAVAILABLE: "COMPLETE_PATH_UNAVAILABLE",
  COMPLETE_PATH_FAILED: "COMPLETE_PATH_FAILED",
  ORIGIN_MISMATCH: "ORIGIN_MISMATCH",
  DESTINATION_MISMATCH: "DESTINATION_MISMATCH",
  COMPLETION_ROUTE_MISMATCH: "COMPLETION_ROUTE_MISMATCH",
  MOVEMENT_PREFIX_MISMATCH: "MOVEMENT_PREFIX_MISMATCH",
  MOVEMENT_CONTINUATION_MISMATCH: "MOVEMENT_CONTINUATION_MISMATCH",
  MOVEMENT_PROGRESS_UNVERIFIED: "MOVEMENT_PROGRESS_UNVERIFIED",
  MOVEMENT_PAYMENT_MISMATCH: "MOVEMENT_PAYMENT_MISMATCH",
  MOVEMENT_OBSERVATION_AMBIGUOUS: "MOVEMENT_OBSERVATION_AMBIGUOUS",
  MOVEMENT_EVENT_DELIVERY_FAILED: "MOVEMENT_EVENT_DELIVERY_FAILED",
  GRID_ADAPTER_FAILED: "GRID_ADAPTER_FAILED",
  UNSUPPORTED_TOKEN_OPERATION: "UNSUPPORTED_TOKEN_OPERATION",
  NON_SERIALIZABLE_MOVEMENT: MULTIPLAYER_AUTHORITY_CODES.NON_SERIALIZABLE_MESSAGE
});

export const FOUNDRY_TOKEN_OPERATION_TYPES = Object.freeze({
  TRANSLATION: "translation",
  RESIZE: "resize",
  TRANSLATION_RESIZE: "translation-resize"
});

/* -------------------------------------------- */

/**
 * Build the plain movement proposal sent from a Foundry TokenDocument lifecycle method.
 * Foundry documents and measured movement cost are intentionally excluded from the intent.
 * @param {object} options
 * @returns {{ok: boolean, code?: string, reason?: string, intent?: object}}
 */
export function buildFoundryMovementIntent({
  tokenDocument=null,
  movement=null,
  operation={},
  user=null,
  game=globalThis.game
}={}) {
  const token = resolveTokenDocument(tokenDocument);
  if ( !token ) return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "A TokenDocument is required to build a MovementIntent.");

  const movementId = stringOrNull(movement?.id ?? movement?.movementId ?? operation?.movementId ?? operation?.id);
  if ( !movementId ) return failure(FOUNDRY_MOVEMENT_CODES.MISSING_MOVEMENT_ID, "Foundry movement operations require a stable movement id.");

  const sourceUserId = stringOrNull(
    user?.id
    ?? operation?.userId
    ?? operation?.user?.id
    ?? game?.user?.id
    ?? game?.userId
  );
  const scene = token.parent ?? game?.canvas?.scene ?? game?.scenes?.viewed ?? null;
  const actor = token.actor ?? null;
  const tokenState = tokenPositionState(token);
  const waypoints = foundryMovementWaypoints(movement);
  const origin = mergeTokenMovementState(tokenState, plainTokenMovementState(movement?.origin)) ?? tokenState;
  const destination = mergeTokenMovementState(origin, plainTokenMovementState(movement?.destination) ?? waypoints.at(-1)) ?? origin;
  const tokenOperation = classifyFoundryTokenOperation({
    movement,
    operation,
    origin,
    destination,
    waypoints
  });

  const intent = {
    type: "MovementIntent",
    schemaVersion: 1,
    intentId: `movement-intent:${movementId}:${sourceUserId ?? "unknown"}`,
    resolutionId: movementResolutionId(movementId),
    movementId,
    sceneRef: plainSceneRef(scene),
    tokenRef: plainTokenRef(token, scene),
    actorRef: plainActorRef(actor, token),
    sourceUserId,
    movementKind: movementKindFromFoundryOperation({movement, operation}),
    movementMode: movementModeFromFoundryOperation({movement, operation}),
    origin,
    destination,
    waypoints: clonePlain(waypoints),
    foundry: {
      method: stringOrNull(movement?.method ?? operation?.movement?.method ?? operation?.method),
      tokenOperationType: tokenOperation.type,
      tokenOperation,
      subpathId: stringOrNull(movement?.subpathId ?? operation?.subpathId),
      chain: movementChain(movement),
      split: movement?.split === true,
      constrained: movement?.constrained === true || operation?.constrained === true,
      passedWaypoints: normalizeMovementWaypoints(movement?.passed?.waypoints ?? [])
    },
    metadata: {
      source: "foundry-v14-token-movement",
      foundryLifecycle: "_preUpdateMovement"
    }
  };

  if ( !isPlainSerializableData(intent) ) {
    return failure(FOUNDRY_MOVEMENT_CODES.NON_SERIALIZABLE_MOVEMENT, "MovementIntent must be plain JSON-serializable data.");
  }
  return {ok: true, code: FOUNDRY_MOVEMENT_CODES.OK, intent};
}

/* -------------------------------------------- */

/**
 * Build the plain post-movement completion notice sent after Foundry reports movement finished.
 * @param {object} options
 * @returns {{ok: boolean, code?: string, reason?: string, completion?: object}}
 */
export function buildFoundryMovementCompletion({
  tokenDocument=null,
  movement=null,
  operation={},
  user=null,
  game=globalThis.game,
  foundryLifecycle="moveToken",
  captureSource=false
}={}) {
  const token = resolveTokenDocument(tokenDocument);
  if ( !token ) return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "A TokenDocument is required to build a movement completion.");

  const movementId = stringOrNull(movement?.id ?? movement?.movementId ?? operation?.movementId ?? operation?.id);
  if ( !movementId ) return failure(FOUNDRY_MOVEMENT_CODES.MISSING_MOVEMENT_ID, "Foundry movement completions require a stable movement id.");

  const sourceUserId = stringOrNull(user?.id ?? operation?.userId ?? game?.user?.id ?? game?.userId);
  const scene = token.parent ?? game?.canvas?.scene ?? game?.scenes?.viewed ?? null;
  const actor = token.actor ?? null;
  const tokenState = tokenPositionState(token);
  const waypoints = foundryMovementWaypoints(movement, {allowDestinationFallback: false});
  const origin = mergeTokenMovementState(tokenState, plainTokenMovementState(movement?.origin)) ?? tokenState;
  const destination = mergeTokenMovementState(origin, plainTokenMovementState(movement?.destination) ?? tokenPositionState(token) ?? waypoints.at(-1)) ?? null;
  const tokenOperation = classifyFoundryTokenOperation({
    movement,
    operation,
    origin,
    destination,
    waypoints
  });

  const completion = {
    type: "MovementCompletion",
    schemaVersion: 1,
    resolutionId: movementResolutionId(movementId),
    movementId,
    sceneRef: plainSceneRef(scene),
    tokenRef: plainTokenRef(token, scene),
    actorRef: plainActorRef(actor, token),
    sourceUserId,
    destination,
    waypoints: clonePlain(waypoints),
    foundry: {
      method: stringOrNull(movement?.method ?? operation?.movement?.method ?? operation?.method),
      tokenOperationType: tokenOperation.type,
      tokenOperation,
      subpathId: stringOrNull(movement?.subpathId ?? operation?.subpathId),
      chain: movementChain(movement),
      split: movement?.split === true,
      completed: true
    },
    metadata: {
      source: "foundry-v14-token-movement",
      foundryLifecycle
    }
  };

  if ( !isPlainSerializableData(completion) ) {
    return failure(FOUNDRY_MOVEMENT_CODES.NON_SERIALIZABLE_MOVEMENT, "MovementCompletion must be plain JSON-serializable data.");
  }
  const source = captureSource ? tokenSourceFootprintPosition(token) : null;
  if ( source && !source.ok ) return source;
  return {ok: true, code: FOUNDRY_MOVEMENT_CODES.OK, completion, sourcePosition: source?.position ?? null};
}

/* -------------------------------------------- */

/** Snapshot local lifecycle evidence before any await; pending waypoints never prove travel. */
export function buildFoundryMovementProgressObservation({tokenDocument, movement, user, game, lifecycle, status}) {
  if ( !["moving", "paused", "interrupted"].includes(status)
    || !Array.isArray(movement?.passed?.waypoints)
    || (lifecycle === "pauseToken" && movement.state !== "paused")
    || (lifecycle === "stopToken" && movement.state !== "stopped") ) {
    return failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_OBSERVATION_AMBIGUOUS,
      "Movement lifecycle lacks a correlated state and passed path.");
  }
  const built = buildFoundryMovementCompletion({tokenDocument, movement, user, game,
    foundryLifecycle: lifecycle, captureSource: true});
  if ( !built.ok ) return built;
  const passed = normalizeMovementWaypoints(movement.passed.waypoints);
  if ( passed.length !== movement.passed.waypoints.length || !plainTokenMovementState(movement.origin)
    || passed.some(waypoint => waypoint.movementId !== movement.id || waypoint.subpathId !== movement.subpathId) ) {
    return failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_OBSERVATION_AMBIGUOUS, "Passed movement waypoints are malformed.");
  }
  const completion = built.completion;
  completion.waypoints = passed.length ? passed : [plainTokenMovementState(movement.origin)];
  completion.foundry.completed = false;
  completion.foundry.progressStatus = status;
  completion.foundry.state = stringOrNull(movement.state);
  completion.foundry.constrained = movement.constrained === true;
  return built;
}

export function sanitizeMovementIntent(intent={}) {
  const data = clonePlainData(intent, "movementIntent") ?? {};
  const movementId = stringOrNull(data.movementId);
  return {
    type: "MovementIntent",
    schemaVersion: finiteInteger(data.schemaVersion) ?? 1,
    intentId: stringOrNull(data.intentId) ?? (movementId ? `movement-intent:${movementId}` : null),
    resolutionId: stringOrNull(data.resolutionId) ?? movementResolutionId(movementId),
    movementId,
    sceneRef: normalizeEntityRef(data.sceneRef),
    tokenRef: normalizeEntityRef(data.tokenRef),
    actorRef: normalizeEntityRef(data.actorRef),
    sourceUserId: stringOrNull(data.sourceUserId ?? data.userId),
    movementKind: normalizeMovementKind(data.movementKind),
    movementMode: stringOrNull(data.movementMode) ?? "walk",
    origin: plainTokenMovementState(data.origin),
    destination: plainTokenMovementState(data.destination),
    waypoints: normalizeMovementWaypoints(data.waypoints),
    foundry: clonePlain(data.foundry ?? {}),
    metadata: clonePlain(data.metadata ?? {})
  };
}

export function sanitizeMovementCompletion(completion={}) {
  const data = clonePlainData(completion, "movementCompletion") ?? {};
  const movementId = stringOrNull(data.movementId);
  return {
    type: "MovementCompletion",
    schemaVersion: finiteInteger(data.schemaVersion) ?? 1,
    resolutionId: stringOrNull(data.resolutionId) ?? movementResolutionId(movementId),
    movementId,
    sceneRef: normalizeEntityRef(data.sceneRef),
    tokenRef: normalizeEntityRef(data.tokenRef),
    actorRef: normalizeEntityRef(data.actorRef),
    sourceUserId: stringOrNull(data.sourceUserId ?? data.userId),
    destination: plainTokenMovementState(data.destination),
    waypoints: normalizeMovementWaypoints(data.waypoints),
    foundry: clonePlain(data.foundry ?? {}),
    metadata: clonePlain(data.metadata ?? {})
  };
}

/* -------------------------------------------- */

export async function resolveFoundryMovementDocuments({intent={}, game=globalThis.game}={}) {
  const sanitized = sanitizeMovementIntent(intent);
  const scene = await resolveSceneRef(sanitized.sceneRef, {game});
  if ( !scene ) return failure(FOUNDRY_MOVEMENT_CODES.SCENE_NOT_FOUND, "MovementIntent sceneRef could not be resolved.");

  const token = resolveTokenRef(sanitized.tokenRef, {scene});
  if ( !token ) return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "MovementIntent tokenRef could not be resolved on the authoritative Scene.");

  const actor = token.actor ?? null;
  const operationType = foundryTokenOperationTypeFromIntent(sanitized);
  if ( !actor && sanitized.movementKind === MOVEMENT_KINDS.VOLUNTARY && operationType === FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION ) {
    return failure(FOUNDRY_MOVEMENT_CODES.ACTOR_NOT_FOUND, "Voluntary Token movement requires the moving Token Actor.");
  }

  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    intent: sanitized,
    scene,
    token,
    actor
  };
}

/* -------------------------------------------- */

/**
 * Whether a teleport is one the GM drew on the map: Foundry's Teleport Token Region behavior, which moves the Token from
 * the client of the user who walked it in. Its committed place must be in a Region with that behavior enabled, and its
 * landing in one of the behavior's destinations on the same Scene.
 * @param {{intent?: object, game?: object}} options
 */
export async function isTeleportRegionMove({intent={}, game=globalThis.game}={}) {
  const documents = await resolveFoundryMovementDocuments({intent, game});
  if ( !documents.ok ) return false;
  const {scene, token, intent: {movementKind, waypoints, destination: landing}} = documents;
  if ( (movementKind !== MOVEMENT_KINDS.TELEPORT) || !landing || !waypoints.length
    || waypoints.some(waypoint => waypoint.action !== "displace") ) return false;
  const reaches = behavior => [...(behavior.system?.destinations ?? [])].some(uuid => {
    const region = globalThis.fromUuidSync?.(uuid, {relative: behavior});
    if ( region?.parent !== scene ) return false;
    // An intent has no Level; Foundry lands the Token on the destination's own.
    const [level] = region.levels ?? [];
    return token.testInsideRegion(region, {...landing, ...(level ? {level} : {})});
  });
  return [...(scene.regions ?? [])].some(region => token.testInsideRegion(region)
    && [...(region.behaviors ?? [])].some(behavior => (behavior.type === "teleportToken") && !behavior.disabled && reaches(behavior)));
}

/** @param {{intent?: object, tokenDocument?: object|null, scene?: object|null}} options */
export function foundryMovementIntentToMovementPath({
  intent={},
  tokenDocument=null,
  scene=null
}={}) {
  const token = resolveTokenDocument(tokenDocument);
  if ( !token ) return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "A TokenDocument is required to translate movement.");

  const sanitized = sanitizeMovementIntent(intent);
  const adapter = createFoundryV14TacticalGridAdapter({scene: scene ?? token.parent});
  const sceneContext = adapter.getSceneContext();
  if ( !sceneContext.ok ) return gridFailure(sceneContext);

  const sourceState = tokenSourceFootprintPosition(token);
  if ( !sourceState.ok ) return sourceState;

  const footprintResult = tokenFootprintAtMovementState({
    adapter,
    tokenDocument: token,
    state: sourceState.position
  });
  if ( !footprintResult.ok ) return footprintResult;

  const originCheck = validateIntentOrigin({
    intent: sanitized,
    adapter,
    tokenDocument: token,
    origin: footprintResult,
    sourceState: sourceState.position
  });
  if ( !originCheck.ok ) return originCheck;

  return translateFoundryMovementWaypoints({
    intent: sanitized, token, adapter, sceneContext, originState: sourceState.position, footprintResult
  });
}

/** Whether `place` lies on the straight way of one step along and up or down, from `from` to `to`. */
function withinStep(from, place, to, topology) {
  const climbed = to.elevation - from.elevation;
  const along = Math.hypot(to.x - from.x, to.y - from.y);
  if ( !climbed || !along || (fieldDistance(from.anchor, to.anchor, topology) > 1) || (Math.abs(to.levels.bottom - from.levels.bottom) > 1) ) return false;
  const part = Math.hypot(place.x - from.x, place.y - from.y) / along;
  // Foundry rounds the place to a whole pixel.
  return (part > 0) && (part < 1) && (Math.abs(part - ((place.elevation - from.elevation) / climbed)) < 0.05);
}

/** Reconstruct an observed completed route; source/destination authority is verified by the caller. */
export function foundryMovementCompletionToMovementPath({completion, approval, originState, tokenDocument, scene}) {
  const token = resolveTokenDocument(tokenDocument);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const sceneContext = adapter.getSceneContext();
  if ( !sceneContext.ok ) return gridFailure(sceneContext);
  const footprintResult = tokenFootprintAtMovementState({adapter, tokenDocument: token, state: originState});
  if ( !footprintResult.ok ) return footprintResult;
  if ( !completion.waypoints?.length ) return failure(
    FOUNDRY_MOVEMENT_CODES.COMPLETION_ROUTE_MISMATCH,
    "Observed movement must include route waypoints before semantic transitions can be confirmed."
  );
  const intent = sanitizeMovementIntent({
    ...completion,
    origin: originState,
    movementKind: approval.path.movementKind,
    movementMode: approval.path.movementMode
  });
  return translateFoundryMovementWaypoints({intent, token, adapter, sceneContext, originState, footprintResult});
}

function translateFoundryMovementWaypoints({intent: sanitized, token, adapter, sceneContext, originState, footprintResult}) {
  const complete = getCompleteFoundryMovementWaypoints({
    intent: sanitized,
    tokenDocument: token,
    origin: originState
  });
  if ( !complete.ok ) return complete;

  const converted = complete.waypoints.map((waypoint, index) => {
    // Foundry waypoints are Token placements, not tactical anchors. Pure translation
    // retains the source dimensions even when intermediate waypoints contain only x/y.
    const state = mergeTokenMovementState(originState, waypoint);
    if ( !sameFootprintDimensions(state, originState) ) return {
      ...failure(FOUNDRY_MOVEMENT_CODES.UNSUPPORTED_TOKEN_OPERATION,
        "Combined Token translation and footprint resize is not yet supported by Wild Path movement authority."),
      index
    };
    const result = tokenFootprintAtMovementState({adapter, tokenDocument: token, state});
    if ( !result.ok ) return {
      ok: false,
      index,
      code: result.code,
      reason: result.reason,
      waypoint
    };
    return {ok: true, index, anchor: result.anchor, levels: result.footprint.levels, elevation: state.elevation ?? 0,
      x: state.x, y: state.y, stops: waypoint.checkpoint === true};
  });
  const failed = converted.find(entry => !entry.ok);
  if ( failed ) return failure(
    failed.code ?? FOUNDRY_MOVEMENT_CODES.GRID_ADAPTER_FAILED,
    failed.reason ?? "A Foundry movement waypoint could not be converted to a Wild Path TokenGridFootprint.",
    {waypointIndex: failed.index}
  );

  // A willing creature moves up and down as it moves along: a grid space of height is a step of its own. What moves it by
  // force or at once (a fall, a push, a teleport) crosses fields alone, and a change within one space is no step.
  const rises = (sanitized.movementKind === MOVEMENT_KINDS.VOLUNTARY) && footprintResult.footprint.levels;
  const key = ({anchor, levels}) => `${fieldKey(anchor, footprintResult.topology)}|${rises ? levels?.bottom : ""}`;
  const places = [{anchor: footprintResult.anchor, levels: footprintResult.footprint.levels, elevation: originState.elevation ?? 0,
    x: originState.x, y: originState.y}];
  for ( const place of converted ) {
    // On a slant Foundry's waypoint at a Region's edge lies within one step, over the one field but at the other's height.
    if ( rises && (places.length > 1) && !places.at(-1).stops && withinStep(places.at(-2), places.at(-1), place, footprintResult.topology) ) places.pop();
    if ( key(place) !== key(places.at(-1)) ) places.push(place);
  }
  const anchors = places.map(({anchor}) => clonePlain(anchor));
  const movementPath = createMovementPath({
    id: sanitized.movementId,
    anchors,
    ...(rises ? {levels: places.map(({levels}) => levels)} : {}),
    topology: footprintResult.topology,
    size: footprintResult.footprint.size,
    footprintDefinition: footprintResult.footprint.definition,
    movementKind: sanitized.movementKind,
    movementMode: sanitized.movementMode,
    metadata: {
      source: "foundry-v14-token-movement",
      movementId: sanitized.movementId,
      sceneRef: sanitized.sceneRef?.ref ?? sanitized.sceneRef?.id ?? null,
      tokenRef: sanitized.tokenRef?.ref ?? sanitized.tokenRef?.id ?? null,
      // A creature thrown, or gliding as it falls: Foundry's Blink sets it down there, with no path between.
      ...(((sanitized.movementKind === MOVEMENT_KINDS.FORCED) && isTeleportAction(sanitized.movementMode)) ? {jumps: true} : {})
    }
  });

  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    intent: sanitized,
    sceneContext: sceneContext.context,
    tokenFootprint: footprintResult.footprint,
    originState: clonePlain(originState),
    anchors: clonePlain(anchors),
    // The height each anchor is reached at.
    elevations: places.map(({elevation}) => elevation),
    path: movementPath
  };
}

/* -------------------------------------------- */

/**
 * What judges each step of `token`'s voluntary move, for the authority and for a preview of it (foundry-v14-walk-path.mts,
 * whose `seen` leaves out the creatures it may not tell of). `elevation` is where the move ends.
 * @param {object} token
 * @param {{game?: object, elevation?: number|null, byGM?: boolean, seen?: ((token: object) => boolean)|undefined}} [options]
 */
export function voluntaryMovementPolicies(token, {game=globalThis.game, elevation, byGM=false, seen}={}) {
  const setting = key => game?.settings?.get?.("wildpath", key);
  // 2024 Frightened (and a Command to flee or approach): a willing step toward (or away from) its source is refused; so is
  // one across a lasting area's edge its `bars` keep the creature from crossing. Both judge the GM's drags too; the first
  // refusal wins.
  const bars = areaBarPolicy(token, {elevation});
  const policies = [directedMovementPolicy(token), bars].filter(Boolean);
  const terrain = creatureSpaceTerrainPolicy(token, difficultTerrainPolicy(token),
    {always: setting("creatureSpaceDifficultTerrain") === true, elevation, seen});
  const drags = dragPolicy(token, {game});
  return {bars,
    transitionPolicy: policies.length ? step => policies.map(policy => policy(step)).find(result => result?.ok === false) ?? {ok: true} : null,
    // 2024 Difficult Terrain: a step into it costs 1 extra foot per foot (foundry-v14-terrain.mts); another creature's
    // space too, with the world's optional rule on (foundry-v14-occupancy.mts). The payment multiplies a step by its mode's
    // cost, so the extra is divided by it here: a crawl's extra foot and terrain's add up, 3 per foot. So does a dragged
    // creature's (foundry-v14-carry.mts).
    stepCostPolicy: (terrain || drags) && (step => {
      const cost = step.airborne ? null : terrain?.(step);
      const extra = (cost ? cost.amount - step.defaultAmount : 0) + (drags?.(step.toFootprint?.fields ?? [], step.toFootprint?.levels) ? step.defaultAmount : 0);
      return extra ? {source: "dragging", ...cost, amount: step.defaultAmount
        + (extra / willingCostMultiplier(step.movementMode ?? "walk", token.actor))} : null;
    }),
    // 2024 creatures' spaces: not through a hostile one, never ending in one. The world may turn it off; the GM's own
    // drags place a Token anywhere.
    occupancyPolicy: (!byGM && (setting("creaturesBlockMovement") !== false)) ? creatureOccupancyPolicy(token, {elevation, seen}) : null};
}

/** The feet `actor` may still move in `movementMode` now, as the authority budgets them. @returns {number} */
export function movementLeft({actor, movementMode="walk", grid=null, game=globalThis.game}) {
  const {budget} = movementBudgetForActor({actor, movementMode, grid, measurementMode: resolveMovementMeasurementMode({game})});
  return Number(budget?.metadata.actorResourceCurrent) || 0;
}

/**
 * A move's jumps (foundry-v14-jump.mts), `refused` when one goes too far. A GM's drag jumps as far as they like, so a stat
 * block's own leap is theirs to judge.
 */
function movementJumps({intent, token, origin, waypoints=intent.waypoints ?? [], game}) {
  const jumps = jumpCheck(token, {origin, waypoints, chain: intent.foundry?.chain});
  const far = game?.users?.get?.(intent.sourceUserId)?.isGM ? null : jumps?.tooFar;
  return jumps && {...jumps, refused: far ? {code: FOUNDRY_MOVEMENT_CODES.JUMP_TOO_FAR,
    reason: `The jump goes ${far.feet} feet of ${far.limit}.`} : null};
}

/**
 * Off the map a creature sees and is seen by nobody, so a player's own move ends within it, as a teleport does. Asked of
 * the whole route before Foundry splits it (or the creature would walk to the edge and stop) and of each part of it.
 * @returns {object|null} The refusal, or null.
 */
export function refusedOutsideScene({token, scene, intent, game=globalThis.game}) {
  const landing = token.getCenterPoint?.(intent.destination);
  if ( !landing || (intent.movementKind !== MOVEMENT_KINDS.VOLUNTARY) || game?.users?.get?.(intent.sourceUserId)?.isGM
    || (scene.dimensions?.sceneRect?.contains(landing.x, landing.y) ?? true) ) return null;
  return movementApproval(false, {code: FOUNDRY_MOVEMENT_CODES.MOVEMENT_REJECTED, reason: "The move ends outside the Scene.", intent});
}

export async function authorizeFoundryMovementIntent({
  intent={},
  game=globalThis.game,
  measurementMode=null,
  stepCostPolicy=null,
  occupancyPolicy=null,
  transitionPolicy=null,
  diagonals=null
}={}) {
  const documents = await resolveFoundryMovementDocuments({intent, game});
  if ( !documents.ok ) return movementApproval(false, {
    code: documents.code,
    reason: documents.reason,
    intent: sanitizeMovementIntent(intent)
  });

  const outside = refusedOutsideScene({...documents, game});
  if ( outside ) return outside;
  // A rider goes where its mount goes; it gets off with Dismount.
  if ( mountOf(documents.token) && (documents.intent.movementKind === MOVEMENT_KINDS.VOLUNTARY) && !game?.users?.get?.(documents.intent.sourceUserId)?.isGM ) {
    return movementApproval(false, {code: FOUNDRY_MOVEMENT_CODES.RIDING, reason: "A mounted creature moves with its mount.", intent: documents.intent});
  }

  const gridless = authorizeGridlessMovement({documents, game});
  if ( gridless ) return gridless;

  const operationType = foundryTokenOperationTypeFromIntent(documents.intent);
  if ( operationType === FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE ) {
    return authorizeFoundryTokenResizeIntent({
      documents
    });
  }
  if ( operationType === FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION_RESIZE ) {
    return movementApproval(false, {
      code: FOUNDRY_MOVEMENT_CODES.UNSUPPORTED_TOKEN_OPERATION,
      reason: "Combined Token translation and footprint resize is not yet supported by Wild Path movement authority.",
      intent: documents.intent,
      foundryOperation: documents.intent.foundry?.tokenOperation ?? {type: operationType}
    });
  }

  const translated = foundryMovementIntentToMovementPath({
    intent: documents.intent,
    tokenDocument: documents.token,
    scene: documents.scene
  });
  if ( !translated.ok ) return movementApproval(false, {
    code: translated.code,
    reason: translated.reason,
    diagnostics: translated.diagnostics,
    intent: documents.intent
  });

  if ( documents.intent.movementKind === MOVEMENT_KINDS.VOLUNTARY ) {
    const own = voluntaryMovementPolicies(documents.token, {game, elevation: documents.intent.destination?.elevation,
      byGM: game?.users?.get?.(documents.intent.sourceUserId)?.isGM === true});
    const bars = transitionPolicy ? null : own.bars;
    // The height each step goes from and to; the last one ends where the move does, within its grid space.
    const heights = translated.elevations.with(-1, documents.intent.destination?.elevation ?? translated.elevations.at(-1));
    transitionPolicy ??= own.transitionPolicy && (step => own.transitionPolicy({...step,
      feet: [translated.elevations[step.transitionIndex], heights[step.transitionIndex + 1]]}));
    stepCostPolicy ??= own.stepCostPolicy && (step => own.stepCostPolicy({...step, elevation: translated.elevations[step.transitionIndex + 1]}));
    occupancyPolicy ??= own.occupancyPolicy;
    // A move within one grid space (a foot up) has no step to judge: its rise or drop through a banded area's top or bottom
    // is judged as one step in place.
    const [anchor] = translated.path.anchors;
    const inPlace = (bars && (translated.path.anchors.length === 1)) ? bars({fromFootprint: translated.tokenFootprint,
      toFootprint: translated.tokenFootprint, movementKind: MOVEMENT_KINDS.VOLUNTARY, transitionIndex: 0,
      path: {anchors: [anchor, anchor]}}) : null;
    if ( inPlace?.ok === false ) return movementApproval(false, {code: inPlace.code, reason: inPlace.reason, intent: documents.intent,
      path: translated.path});
    const jumps = movementTracked(documents.actor, {game}) ? movementJumps({intent: documents.intent, token: documents.token,
      origin: translated.originState, game}) : null;
    if ( jumps?.refused ) return movementApproval(false, {...jumps.refused, intent: documents.intent, path: translated.path});
    if ( jumps ) {
      // Over the ground, not through it: a jump pays no Difficult Terrain (a creature it drags still costs its foot).
      const priced = stepCostPolicy;
      stepCostPolicy = step => (jumps.free(step.transitionIndex) ? {source: "leap", amount: 0}
        : priced?.({...step, airborne: jumps.jumping(step.transitionIndex)}) ?? null);
    }
  }
  const resolvedMode = resolveMovementMeasurementMode({game, measurementMode});
  const budgetResult = movementBudgetForActor({
    actor: documents.actor,
    movementMode: documents.intent.movementMode,
    movementKind: documents.intent.movementKind,
    measurementMode: resolvedMode,
    grid: translated.sceneContext.grid,
    ownTurn: movesOnItsTurn(documents, game)
  });
  if ( !budgetResult.ok && documents.intent.movementKind === MOVEMENT_KINDS.VOLUNTARY ) {
    return movementApproval(false, {
      code: budgetResult.code,
      reason: budgetResult.reason,
      intent: documents.intent,
      path: translated.path
    });
  }

  const evaluation = evaluateMovementPath(translated.path, {
    measurementMode: resolvedMode,
    grid: translated.sceneContext.grid,
    distanceUnit: translated.sceneContext.grid?.units || "ft",
    budget: budgetResult.budget ?? null,
    occupancyPolicy,
    transitionPolicy,
    stepCostPolicy,
    diagonals: diagonals ?? diagonalsThisTurn({token: documents.token, sceneContext: translated.sceneContext, scene: documents.scene}),
    context: {
      source: "foundry-v14-token-movement",
      movementId: documents.intent.movementId,
      sceneRef: documents.intent.sceneRef,
      tokenRef: documents.intent.tokenRef,
      actorRef: documents.intent.actorRef
    }
  });

  const affordable = documents.intent.movementKind === MOVEMENT_KINDS.VOLUNTARY
    ? evaluation.affordable === true
    : evaluation.affordable !== false;
  const approved = evaluation.valid === true && evaluation.cost?.ok === true && affordable;
  const code = approved
    ? FOUNDRY_MOVEMENT_CODES.OK
    : movementRejectionCode(evaluation);
  const reason = approved ? null : movementRejectionReason(evaluation);
  return movementApproval(approved, {
    code,
    reason,
    intent: documents.intent,
    path: translated.path,
    evaluation,
    foundryOriginState: translated.originState,
    payment: movementPaymentFromEvaluation(evaluation)
  });
}

/**
 * The diagonal steps `token` has made this turn, for a Scene whose rule makes every second one cost more (stepSpaces);
 * null under any other. Foundry's ruler counts them from the same record.
 */
function diagonalsThisTurn({token, sceneContext, scene}) {
  const {diagonals: rule, topology} = sceneContext.grid;
  if ( !alternatingDiagonals(rule) ) return null;
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const actions = globalThis.CONFIG?.Token?.movement?.actions ?? {};
  let [before, last] = [null, null];
  for ( const waypoint of token.movementHistory ?? [] ) {
    const {anchor, footprint} = tokenFootprintAtMovementState({adapter, tokenDocument: token, state: waypoint});
    if ( !anchor ) continue;
    if ( last && (actions[waypoint.action]?.measure !== false) ) before = stepSpaces(last.anchor, anchor, {topology, rule, before,
      climbed: (footprint.levels?.bottom ?? 0) - (last.levels?.bottom ?? 0)}).diagonals;
    last = {anchor, levels: footprint.levels};
  }
  return before;
}

/** Whether a willing move may spend its creature's movement now: on its turn (`movementTurn`), or moved by a GM. */
const movesOnItsTurn = ({actor, intent}, game) => (game?.users?.get?.(intent.sourceUserId)?.isGM === true) || movementTurn(actor, {game});

/**
 * A gridless Scene has no fields to judge a move by, so it is approved without a path. In an encounter a creature's own move
 * costs the feet Foundry measures (gridlessMoveFeet), rounded down to whole feet, and is refused beyond the movement it has
 * left. Of a route with waypoints each step is approved, and paid, by itself. Null on a gridded Scene.
 * shortcut: what needs a creature's fields (Frightened, creatures' spaces, dragging, Opportunity Attacks, lasting areas)
 * isn't judged there, and `movement.free` counts for each step; upgrade with gridless geometry (tactical-grid.md).
 */
function authorizeGridlessMovement({documents, game}) {
  const {scene, token, actor, intent} = documents;
  const sceneContext = createFoundryV14TacticalGridAdapter({scene}).getSceneContext();
  if ( !sceneContext.context?.grid.gridless ) return null;
  const free = movementApproval(true, {intent});
  const refused = (code, reason) => movementApproval(false, {intent, code, reason});
  if ( !movementTracked(actor, {game}) ) return free;
  const operationType = foundryTokenOperationTypeFromIntent(intent);
  if ( operationType === FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION_RESIZE ) {
    return game?.users?.get?.(intent.sourceUserId)?.isGM ? free : refused(FOUNDRY_MOVEMENT_CODES.UNSUPPORTED_TOKEN_OPERATION,
      "Combined Token translation and footprint resize is not yet supported by Wild Path movement authority.");
  }
  if ( (operationType === FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE) || (intent.movementKind !== MOVEMENT_KINDS.VOLUNTARY) ) return free;

  const {position: origin} = tokenSourceFootprintPosition(token);
  if ( !origin || ["x", "y", "elevation"].some(key => (intent.origin?.[key] ?? 0) !== (origin[key] ?? 0)) ) return refused(
    FOUNDRY_MOVEMENT_CODES.ORIGIN_MISMATCH, "MovementIntent origin does not match the authoritative Token source state.");
  const {grid} = sceneContext.context;
  const {ok, code, reason, budget} = movementBudgetForActor({actor, movementMode: intent.movementMode,
    measurementMode: MOVEMENT_MEASUREMENT_MODES.DISTANCE, grid, ownTurn: movesOnItsTurn(documents, game)});
  if ( !ok ) return refused(code, reason);
  const jumps = waypoints => movementJumps({intent, token, origin, waypoints, game});
  const feet = waypoints => Math.max(gridlessMoveFeet({token, scene, origin, waypoints, movementMode: intent.movementMode})
    - Math.floor(jumps(waypoints)?.saved ?? 0), 0);
  const tooFar = jumps(intent.waypoints ?? [])?.refused;
  if ( tooFar ) return refused(tooFar.code, tooFar.reason);
  const whole = feet(intent.waypoints?.length ? intent.waypoints : [intent.destination]);
  if ( whole > budget.current ) return refused(FOUNDRY_MOVEMENT_CODES.MOVEMENT_UNAFFORDABLE, "Movement exceeds the available movement budget.");
  const passed = intent.foundry?.passedWaypoints;
  return movementApproval(true, {intent, payment: movementPaymentFromEvaluation({budget,
    cost: {amount: passed?.length ? feet(passed) : whole, unit: grid.units || "ft"}})});
}

/**
 * The whole feet of a move without a grid, as Foundry measures it from waypoint to waypoint, up and down too, Difficult
 * Terrain read at each foot.
 */
function gridlessMoveFeet({token, scene, origin, waypoints, movementMode}) {
  const ground = difficultTerrainPolicy(token);
  const jumps = canJump(token.actor);
  const {width, height} = token;
  const centre = {x: (Number(width) || 1) * scene.grid.size / 2, y: (Number(height) || 1) * scene.grid.size / 2};
  let feet = 0;
  let from = origin;
  for ( const waypoint of waypoints ) {
    const to = {...from, ...waypoint};
    const place = ({x, y, elevation}) => ({x, y, elevation: elevation ?? 0});
    const {distance} = scene.grid.measurePath([place(from), place(to)]);
    const terrain = (jumps && (waypoint.action === "jump")) ? null : ground;
    const height = part => (from.elevation ?? 0) + (((to.elevation ?? 0) - (from.elevation ?? 0)) * part);
    const steps = terrain ? Math.max(Math.ceil(distance), 1) : 1;
    for ( let step = 0; step < steps; step++ ) {
      const at = part => ({x: from.x + ((to.x - from.x) * part) + centre.x, y: from.y + ((to.y - from.y) * part) + centre.y});
      feet += terrain?.({elevation: height((step + 0.5) / steps), points: [at((step + 0.5) / steps)], from: [at(step / steps)], defaultAmount: distance / steps, movementMode})?.amount ?? (distance / steps);
    }
    from = to;
  }
  // Thirty steps of a foot must not add up to 29.99.
  return Math.floor(feet + 1e-6);
}

/** Whether a move was approved without a route to follow (authorizeGridlessMovement). */
export function approvedWithoutRoute(approval) {
  return (approval?.approved === true) && !approval.path && !approval.evaluation;
}

function authorizeFoundryTokenResizeIntent({documents={}}={}) {
  const intent = documents.intent ?? sanitizeMovementIntent();
  const adapter = createFoundryV14TacticalGridAdapter({scene: documents.scene});
  const sceneContext = adapter.getSceneContext();
  if ( !sceneContext.ok ) return movementApproval(false, {
    code: FOUNDRY_MOVEMENT_CODES.GRID_ADAPTER_FAILED,
    reason: sceneContext.reason,
    intent
  });

  const sourceState = tokenSourceFootprintPosition(documents.token);
  if ( !sourceState.ok ) return movementApproval(false, {
    code: sourceState.code,
    reason: sourceState.reason,
    intent
  });

  const origin = tokenFootprintAtMovementState({
    adapter,
    tokenDocument: documents.token,
    state: sourceState.position,
    fallbackSize: creatureSizeForMovementState(intent.origin, documents.token)
  });
  if ( !origin.ok ) return movementApproval(false, {
    code: origin.code,
    reason: origin.reason,
    intent
  });

  const originCheck = validateIntentOrigin({
    intent,
    sourceState: sourceState.position,
    origin,
    adapter,
    tokenDocument: documents.token
  });
  if ( !originCheck.ok ) return movementApproval(false, {
    code: originCheck.code,
    reason: originCheck.reason,
    diagnostics: originCheck.diagnostics,
    intent,
    foundryOperation: intent.foundry?.tokenOperation ?? {type: FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE}
  });

  const destination = tokenFootprintAtMovementState({
    adapter,
    tokenDocument: documents.token,
    state: intent.destination,
    fallbackSize: creatureSizeForMovementState(intent.destination, documents.token)
  });
  if ( !destination.ok ) return movementApproval(false, {
    code: destination.code,
    reason: destination.reason,
    intent
  });

  const transition = {
    type: "TokenFootprintTransition",
    operationType: FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE,
    origin: resizeEndpoint({
      state: sourceState.position,
      footprintResult: origin
    }),
    destination: resizeEndpoint({
      state: intent.destination,
      footprintResult: destination
    }),
    consumesBudget: false,
    amount: 0
  };
  const evaluation = createResizeEvaluation({
    intent,
    transition,
    sceneContext: sceneContext.context
  });

  return movementApproval(true, {
    code: FOUNDRY_MOVEMENT_CODES.OK,
    intent,
    evaluation,
    payment: movementPaymentFromEvaluation(evaluation),
    footprintTransition: transition,
    foundryOperation: intent.foundry?.tokenOperation ?? {type: FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE}
  });
}

/* -------------------------------------------- */

export function movementKey(value={}) {
  const movementId = stringOrNull(value.movementId);
  const sceneRef = normalizeEntityRef(value.sceneRef);
  const tokenRef = normalizeEntityRef(value.tokenRef);
  return [
    sceneRef?.ref ?? sceneRef?.id ?? "scene:unknown",
    tokenRef?.ref ?? tokenRef?.id ?? "token:unknown",
    movementId ?? "movement:unknown"
  ].join("|");
}

export function movementResolutionId(movementId) {
  const id = stringOrNull(movementId);
  return id ? `movement:${id}` : null;
}

/**
 * What a move costs its creature, in whole feet as its movement is kept (a Scene may count a diagonal as 7.07): the evaluation's cost less the feet its budget gives free (`freeFeet`, the first of the
 * move). `paid`: the part of the same move's cost already paid for, before this one.
 */
export function movementPaymentFromEvaluation(evaluation={}, {paid=0}={}) {
  const cost = evaluation.cost ?? {};
  const amount = Math.max(Number(cost.amount ?? 0) || 0, 0);
  if ( cost.consumesBudget === false || amount <= 0 ) {
    return {
      consumesBudget: false,
      amount: 0,
      actorResourceAmount: 0,
      unit: null,
      measurementMode: evaluation.trace?.measurementMode ?? null
    };
  }

  const measurementMode = evaluation.trace?.measurementMode
    ?? evaluation.routeCost?.measurementMode
    ?? evaluation.budget?.metadata?.measurementMode
    ?? MOVEMENT_MEASUREMENT_MODES.DISTANCE;
  const gridDistance = Number(evaluation.grid?.distance ?? evaluation.budget?.metadata?.gridDistance ?? 0) || 0;
  // A mode that costs extra (crawling, or swimming without a swim Speed) spends that much more movement.
  const costMultiplier = Number(evaluation.budget?.metadata?.costMultiplier) || 1;
  const feet = (measurementMode === MOVEMENT_MEASUREMENT_MODES.FIELDS ? gridDistance : 1) * costMultiplier;
  const freeFeet = Number(evaluation.budget?.metadata?.freeFeet) || 0;
  // The whole move is rounded down, not each part of it, and parts of a foot must not add up to 29.99.
  const charged = part => Math.floor(Math.max((part * feet) - freeFeet, 0) + 1e-6);
  const actorResourceAmount = charged(paid + amount) - charged(paid);

  return {
    consumesBudget: true,
    amount,
    actorResourceAmount,
    unit: cost.unit ?? null,
    measurementMode,
    gridDistance: gridDistance || null,
    resourceId: "economy.movement",
    capability: ECONOMY_CAPABILITIES.MOVEMENT,
    economyUnit: ECONOMY_UNITS.MOVEMENT,
    movementMode: evaluation.budget?.metadata?.movementMode ?? null
  };
}

/* -------------------------------------------- */

export async function resolveMovementCompletionDocuments({completion={}, game=globalThis.game, tokenDocument=null}={}) {
  const sanitized = sanitizeMovementCompletion(completion);
  const observedToken = resolveTokenDocument(tokenDocument);
  if ( observedToken ) return resolveObservedMovementCompletionDocuments({
    completion: sanitized,
    tokenDocument: observedToken,
    game
  });

  const scene = await resolveSceneRef(sanitized.sceneRef, {game});
  if ( !scene ) return failure(FOUNDRY_MOVEMENT_CODES.SCENE_NOT_FOUND, "MovementCompletion sceneRef could not be resolved.");
  const token = resolveTokenRef(sanitized.tokenRef, {scene});
  if ( !token ) return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "MovementCompletion tokenRef could not be resolved on the authoritative Scene.");
  const actor = token.actor ?? null;
  const operationType = foundryTokenOperationTypeFromIntent(sanitized);
  if ( !actor && operationType !== FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE ) {
    return failure(FOUNDRY_MOVEMENT_CODES.ACTOR_NOT_FOUND, "MovementCompletion Token Actor could not be resolved.");
  }
  const sourcePosition = tokenSourceFootprintPosition(token);
  if ( !sourcePosition.ok ) return sourcePosition;
  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    completion: sanitized,
    scene,
    token,
    actor,
    sourcePosition: sourcePosition.position
  };
}

async function resolveObservedMovementCompletionDocuments({completion={}, tokenDocument=null, game=globalThis.game}={}) {
  const token = resolveTokenDocument(tokenDocument);
  if ( !token ) return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "Observed moveToken document could not be resolved.");

  const scene = token.parent ?? await resolveSceneRef(completion.sceneRef, {game});
  if ( !scene ) return failure(FOUNDRY_MOVEMENT_CODES.SCENE_NOT_FOUND, "Observed moveToken Scene could not be resolved.");
  if ( !entityRefMatchesDocument(completion.sceneRef, scene, expandSceneRef) ) {
    return failure(FOUNDRY_MOVEMENT_CODES.SCENE_NOT_FOUND, "Observed moveToken Scene does not match the approved movement Scene.");
  }
  if ( !entityRefMatchesDocument(completion.tokenRef, token, expandTokenRef) ) {
    return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "Observed moveToken document does not match the approved movement Token.");
  }

  const actor = token.actor ?? null;
  const operationType = foundryTokenOperationTypeFromIntent(completion);
  if ( !actor && operationType !== FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE ) {
    return failure(FOUNDRY_MOVEMENT_CODES.ACTOR_NOT_FOUND, "Observed moveToken Actor could not be resolved.");
  }
  const sourcePosition = tokenSourceFootprintPosition(token);
  if ( !sourcePosition.ok ) return sourcePosition;
  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    completion,
    scene,
    token,
    actor,
    sourcePosition: sourcePosition.position
  };
}

export function currentTokenAnchor({tokenDocument=null, scene=null, position=null}={}) {
  const token = resolveTokenDocument(tokenDocument);
  if ( !token ) return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "A TokenDocument is required to resolve its current anchor.");
  const adapter = createFoundryV14TacticalGridAdapter({scene: scene ?? token.parent});
  const footprint = tokenFootprintAtMovementState({
    adapter,
    tokenDocument: token,
    state: position ?? tokenPositionState(token)
  });
  if ( !footprint.ok ) return footprint;
  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    anchor: footprint.anchor,
    topology: footprint.topology,
    footprint: footprint.footprint
  };
}

/** A Token's persisted state: approval and completion must agree on it even while prepared values lag. */
export function tokenSourceFootprintPosition(tokenDocument=null) {
  const token = resolveTokenDocument(tokenDocument);
  if ( !token ) return failure(FOUNDRY_MOVEMENT_CODES.TOKEN_NOT_FOUND, "A TokenDocument is required to read completed movement source position.");
  if ( typeof token.toObject !== "function" ) {
    return failure(
      FOUNDRY_MOVEMENT_CODES.INVALID_COMPLETION,
      "Completed movement verification requires TokenDocument#toObject(true) source data."
    );
  }

  let source;
  try {
    source = token.toObject(true);
  } catch (error) {
    return failure(
      FOUNDRY_MOVEMENT_CODES.INVALID_COMPLETION,
      error?.message ?? "TokenDocument#toObject(true) failed while reading completed movement source position."
    );
  }

  const position = plainTokenMovementState(source);
  if ( !position ) return failure(
    FOUNDRY_MOVEMENT_CODES.INVALID_COMPLETION,
    "TokenDocument#toObject(true) did not provide finite source x and y values for completed movement verification."
  );
  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    position
  };
}

export function expectedMovementDestinationAnchor(approval={}) {
  const transitionAnchor = approval?.footprintTransition?.destination?.anchor;
  if ( transitionAnchor ) return transitionAnchor;
  const path = approval.path ?? approval.evaluation?.path ?? null;
  return path?.anchors?.length ? path.anchors[path.anchors.length - 1] : null;
}

export function expectedMovementDestinationState(approval={}) {
  return plainTokenMovementState(approval?.footprintTransition?.destination?.state);
}

export function createMovementPaymentPlan({movementId=null, payment=null}={}) {
  if ( !payment?.consumesBudget || !(Number(payment.actorResourceAmount) > 0) ) {
    return {
      id: `movement-payment:${movementId ?? "unknown"}`,
      resources: []
    };
  }
  return {
    id: `movement-payment:${movementId ?? "unknown"}`,
    resources: [{
      resourceId: payment.resourceId ?? "economy.movement",
      amount: Number(payment.actorResourceAmount),
      capability: payment.capability ?? ECONOMY_CAPABILITIES.MOVEMENT,
      unit: payment.economyUnit ?? ECONOMY_UNITS.MOVEMENT,
      mode: "direct",
      source: {
        type: "movement",
        movementId,
        measurementMode: payment.measurementMode ?? null,
        movementMode: payment.movementMode ?? null,
        routeAmount: payment.amount ?? 0,
        routeUnit: payment.unit ?? null
      }
    }]
  };
}

/* -------------------------------------------- */

function tokenFootprintAtMovementState({adapter=null, tokenDocument=null, state=null, fallbackSize=null}={}) {
  const normalizedState = plainTokenMovementState(state);
  if ( !normalizedState ) return failure(
    FOUNDRY_MOVEMENT_CODES.INVALID_INTENT,
    "Token footprint state requires finite x and y values."
  );
  const footprint = adapter?.tokenToFootprint?.(tokenDocument, {
    position: normalizedState,
    size: creatureSizeForMovementState(normalizedState, tokenDocument, fallbackSize)
  });
  if ( !footprint?.ok || !footprint.footprint ) return gridFailure(footprint);
  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    state: normalizedState,
    anchor: footprint.anchor,
    topology: footprint.topology,
    footprint: footprint.footprint,
    representedFields: footprint.representedFields ?? [],
    diagnostics: footprint.diagnostics ?? []
  };
}

function validateIntentOrigin({intent={}, sourceState=null, origin=null, adapter=null, tokenDocument=null}={}) {
  if ( !intent.origin ) return failure(
    FOUNDRY_MOVEMENT_CODES.ORIGIN_MISMATCH,
    "MovementIntent must include the client-observed origin so authority can detect stale proposals."
  );

  const proposed = tokenFootprintAtMovementState({
    adapter,
    tokenDocument,
    state: intent.origin,
    fallbackSize: creatureSizeForMovementState(sourceState, tokenDocument)
  });
  if ( !proposed.ok ) return failure(
    FOUNDRY_MOVEMENT_CODES.ORIGIN_MISMATCH,
    proposed.reason ?? "MovementIntent origin could not be converted to a TokenGridFootprint.",
    {adapterCode: proposed.code}
  );

  const clientOriginFields = [...new Set(proposed.footprint.fieldKeys)].sort();
  const authoritativeOriginFields = [...new Set(origin.footprint.fieldKeys)].sort();
  const dimensionCheck = compareMovementStateDimensions(intent.origin, sourceState);
  const sameFootprint = proposed.topology === origin.topology
    && fieldKey(proposed.anchor, proposed.topology) === fieldKey(origin.anchor, origin.topology)
    && JSON.stringify(clientOriginFields) === JSON.stringify(authoritativeOriginFields);
  if ( !sameFootprint || !dimensionCheck.matches ) return failure(
    FOUNDRY_MOVEMENT_CODES.ORIGIN_MISMATCH,
    "MovementIntent origin footprint state does not match the authoritative Token source state.",
    {
      diagnostics: {
        mismatches: dimensionCheck.mismatches,
        clientOriginState: proposed.state,
        clientOriginTopology: proposed.topology,
        clientOriginAnchor: proposed.anchor,
        clientOriginFields,
        authoritativeOriginState: origin.state,
        authoritativeOriginTopology: origin.topology,
        authoritativeOriginAnchor: origin.anchor,
        authoritativeOriginFields
      }
    }
  );

  return {ok: true, code: FOUNDRY_MOVEMENT_CODES.OK};
}

function resizeEndpoint({state=null, footprintResult=null}={}) {
  return clonePlain({
    state: plainTokenMovementState(state),
    anchor: footprintResult?.anchor ?? null,
    topology: footprintResult?.topology ?? null,
    footprint: footprintResult?.footprint ?? null,
    representedFields: footprintResult?.representedFields ?? [],
    diagnostics: footprintResult?.diagnostics ?? []
  });
}

function createResizeEvaluation({intent={}, transition=null, sceneContext=null}={}) {
  return clonePlain({
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    valid: true,
    path: null,
    footprints: [
      transition?.origin?.footprint,
      transition?.destination?.footprint
    ].filter(Boolean),
    transitions: [{
      type: "footprint-resize",
      operationType: FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE,
      origin: transition?.origin?.anchor ?? null,
      destination: transition?.destination?.anchor ?? null,
      adjacent: null,
      cost: {
        amount: 0,
        unit: null,
        consumesBudget: false
      }
    }],
    routeCost: {
      ok: true,
      amount: 0,
      unit: null,
      consumesBudget: false
    },
    cost: {
      ok: true,
      code: "NO_MOVEMENT_BUDGET_CONSUMPTION",
      amount: 0,
      unit: null,
      consumesBudget: false,
      movementKind: intent.movementKind
    },
    budget: null,
    spend: {
      ok: true,
      code: "NO_MOVEMENT_BUDGET_CONSUMPTION",
      budget: null
    },
    affordable: true,
    failures: [],
    trace: {
      movementKind: intent.movementKind,
      movementMode: intent.movementMode,
      measurementMode: null,
      foundryOperationType: FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE
    },
    grid: sceneContext?.grid ?? null
  });
}

function compareMovementStateDimensions(left, right) {
  const leftState = plainTokenMovementState(left);
  const rightState = plainTokenMovementState(right);
  const mismatches = [];
  for ( const key of ["elevation", "width", "height", "depth", "shape"] ) {
    if ( (leftState?.[key] ?? null) !== (rightState?.[key] ?? null) ) {
      mismatches.push({
        field: key,
        expected: leftState?.[key] ?? null,
        actual: rightState?.[key] ?? null
      });
    }
  }
  return {
    matches: mismatches.length === 0,
    mismatches
  };
}

function foundryTokenOperationTypeFromIntent(intent={}) {
  return normalizeFoundryTokenOperationType(
    intent?.foundry?.tokenOperationType
    ?? intent?.foundry?.tokenOperation?.type
    ?? intent?.tokenOperationType
  );
}

function normalizeFoundryTokenOperationType(type) {
  const value = stringOrNull(type) ?? FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION;
  return Object.values(FOUNDRY_TOKEN_OPERATION_TYPES).includes(value)
    ? value
    : FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION;
}

function creatureSizeForMovementState(state=null, tokenDocument=null, fallbackSize=null) {
  return creatureSizeFromTokenDimensions(state)
    ?? normalizeCreatureSize(fallbackSize)
    ?? defaultTokenCreatureSize(tokenDocument)
    ?? CREATURE_SIZES.MEDIUM;
}

function defaultTokenCreatureSize(tokenDocument=null) {
  return normalizeCreatureSize(tokenDocument?.wildpathSize)
    ?? normalizeCreatureSize(tokenDocument?.actor?.system?.traits?.size)
    ?? normalizeCreatureSize(tokenDocument?.actor?.system?.details?.size)
    ?? normalizeCreatureSize(tokenDocument?.actor?.system?.size)
    ?? null;
}

function creatureSizeFromTokenDimensions(state=null) {
  const width = finiteNumber(state?.width);
  const height = finiteNumber(state?.height);
  const maximum = Math.max(width ?? 0, height ?? 0);
  if ( maximum >= 4 ) return CREATURE_SIZES.GARGANTUAN;
  if ( maximum >= 3 ) return CREATURE_SIZES.HUGE;
  if ( maximum >= 2 ) return CREATURE_SIZES.LARGE;
  return null;
}

function normalizeCreatureSize(size) {
  const value = stringOrNull(size)?.toLowerCase();
  return Object.values(CREATURE_SIZES).includes(value) ? value : null;
}

/* -------------------------------------------- */

export function getCompleteFoundryMovementWaypoints({intent={}, tokenDocument=null, origin=null}={}) {
  const token = resolveTokenDocument(tokenDocument);
  // Teleport waypoints are discontinuous endpoints. Foundry's direct-path expansion would
  // invent intermediate fields which were never traversed.
  if ( intent.movementKind === MOVEMENT_KINDS.TELEPORT ) return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    waypoints: prependPointIfDifferent(origin, intent.waypoints?.length ? intent.waypoints : [intent.destination].filter(Boolean))
  };
  if ( typeof token?.getCompleteMovementPath !== "function" ) {
    return failure(
      FOUNDRY_MOVEMENT_CODES.COMPLETE_PATH_UNAVAILABLE,
      "TokenDocument#getCompleteMovementPath is required for Foundry movement translation."
    );
  }

  const requested = normalizeMovementWaypoints(
    intent.waypoints?.length ? intent.waypoints : (intent.destination ? [intent.destination] : [])
  );
  if ( !requested.length ) return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    waypoints: origin ? [origin] : []
  };
  const completeInput = origin ? prependPointIfDifferent(origin, requested) : requested;

  let complete;
  try {
    complete = token.getCompleteMovementPath(completeInput.map(waypoint => clonePlain(waypoint)));
  } catch (error) {
    return failure(
      FOUNDRY_MOVEMENT_CODES.COMPLETE_PATH_FAILED,
      error?.message ?? String(error)
    );
  }

  const completedWaypoints = normalizeMovementWaypoints(complete);
  if ( !completedWaypoints.length ) return failure(
    FOUNDRY_MOVEMENT_CODES.COMPLETE_PATH_FAILED,
    "TokenDocument#getCompleteMovementPath returned no route for a non-empty movement proposal."
  );
  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    waypoints: origin ? prependPointIfDifferent(origin, completedWaypoints) : completedWaypoints
  };
}

/** The distance a move outside an encounter may cover: more than any one move reaches. */
const UNTRACKED_DISTANCE = 100000;

/** `ownTurn: false`: on another creature's turn a willing move has only the feet an effect gives it (`movement.free`). */
function movementBudgetForActor({actor=null, movementMode="walk", movementKind=MOVEMENT_KINDS.VOLUNTARY, measurementMode, grid=null, ownTurn=true}={}) {
  if ( movementKind !== MOVEMENT_KINDS.VOLUNTARY && !actor?.system?.resources?.movement ) {
    return {
      ok: true,
      code: FOUNDRY_MOVEMENT_CODES.OK,
      budget: null
    };
  }
  const resource = actor?.system?.resources?.movement ?? null;
  if ( !resource ) return failure(FOUNDRY_MOVEMENT_CODES.MOVEMENT_RESOURCE_NOT_FOUND, "Actor has no movement resource.");

  // 2024 rules: the mode's Speed minus what was already spent this turn, at that mode's cost per foot.
  const walk = Math.max(Number(resource.max ?? resource.value ?? 0) || 0, 0);
  const voluntary = movementKind === MOVEMENT_KINDS.VOLUNTARY;
  const mode = voluntary ? willingMode(movementMode, actor) : movementMode;
  // Outside an encounter a move is not limited by Speed (exploration): a budget no move reaches.
  const free = voluntary && !movementTracked(actor);
  if ( voluntary && !free && actor.statuses?.has("prone") && (mode !== "crawl") ) {
    return failure(MOVEMENT_MODE_CODES.PRONE, "A Prone creature can only crawl or stand up.");
  }
  const allowance = movementAllowance(mode, actor.system.speeds ?? {walk}, actor.system.resourceCaps);
  if ( !allowance.ok ) return failure(allowance.code, allowance.reason);
  const spent = Number.isFinite(resource.spent) ? resource.spent : Math.max(walk - (Number(resource.value) || 0), 0);
  // None for a creature that can't move.
  const freeFeet = (voluntary && !free && (allowance.speed > 0)) ? freeMovementFeet(actor) : 0;
  if ( voluntary && !free && !ownTurn && !freeFeet ) {
    return failure(FOUNDRY_MOVEMENT_CODES.NOT_ON_ITS_TURN, "A creature moves on its own turn.");
  }
  const maximum = free ? UNTRACKED_DISTANCE : (allowance.speed + freeFeet) / allowance.costMultiplier;
  const current = free ? UNTRACKED_DISTANCE : ((ownTurn ? Math.max(allowance.speed - spent, 0) : 0) + freeFeet) / allowance.costMultiplier;
  const capability = createMovementCapability({
    mode: movementMode,
    distance: maximum,
    unit: grid?.units || "ft"
  });
  const derivation = deriveMovementBudget({
    capability,
    measurementMode,
    grid,
    source: {
      type: "actor",
      actorRef: actor.uuid ?? actor.id ?? null,
      resourceId: "movement"
    },
    movementModes: [movementMode]
  });
  if ( !derivation.ok ) return derivation;

  const budget = clonePlain(derivation.budget);
  budget.metadata.movementMode = movementMode;
  budget.metadata.costMultiplier = allowance.costMultiplier;
  budget.metadata.actorResourceCurrent = current;
  if ( freeFeet ) budget.metadata.freeFeet = freeFeet;
  if ( measurementMode === MOVEMENT_MEASUREMENT_MODES.FIELDS ) {
    // Whole fields of movement, then what the mode makes of them: a crawl of 5 fields' movement goes 2.5.
    const fields = distance => Math.floor((distance * allowance.costMultiplier) / Number(grid?.distance ?? 1)) / allowance.costMultiplier;
    budget.maximum = fields(maximum);
    budget.current = Math.min(fields(current), budget.maximum);
  } else {
    budget.current = Math.min(current, budget.maximum);
  }

  return {
    ok: true,
    code: FOUNDRY_MOVEMENT_CODES.OK,
    budget
  };
}

function foundryMovementWaypoints(movement, {allowDestinationFallback=true}={}) {
  const waypoints = [
    ...sectionWaypoints(movement?.passed),
    ...sectionWaypoints(movement?.pending)
  ];
  if ( !waypoints.length ) waypoints.push(...normalizeArray(movement?.waypoints ?? movement?.path));
  // An endpoint can describe a proposal, but cannot substitute for an observed completed route.
  if ( allowDestinationFallback && !waypoints.length && movement?.destination ) waypoints.push(movement.destination);
  return normalizeMovementWaypoints(waypoints);
}

function movementChain(movement) {
  const chain = movement?.chain === undefined ? [] : movement.chain;
  return Array.isArray(chain) && chain.every(id => typeof id === "string" && id.length > 0)
    ? [...chain] : null;
}

function sectionWaypoints(section) {
  if ( !section ) return [];
  if ( Array.isArray(section.waypoints) ) return section.waypoints;
  if ( Array.isArray(section.path) ) return section.path;
  return [];
}

function normalizeMovementWaypoints(value) {
  return normalizeArray(value)
    .map((waypoint, index) => plainMovementWaypoint(waypoint, index))
    .filter(Boolean);
}

function plainMovementWaypoint(value, index=0) {
  const state = plainTokenMovementState(value);
  if ( !state ) return null;
  const action = stringOrNull(value?.action);
  const cost = finiteNumber(value?.cost);
  return {
    ...state,
    index,
    ...(action ? {action} : {}),
    ...(typeof value?.explicit === "boolean" ? {explicit: value.explicit} : {}),
    ...(typeof value?.intermediate === "boolean" ? {intermediate: value.intermediate} : {}),
    ...(typeof value?.snapped === "boolean" ? {snapped: value.snapped} : {}),
    ...(typeof value?.checkpoint === "boolean" ? {checkpoint: value.checkpoint} : {}),
    ...(Object.hasOwn(value, "movementId") ? {movementId: stringOrNull(value.movementId)} : {}),
    ...(value?.subpathId ? {subpathId: String(value.subpathId)} : {}),
    ...(value?.userId ? {userId: String(value.userId)} : {}),
    ...(typeof value?.teleport === "boolean" ? {teleport: value.teleport} : {}),
    ...(cost != null ? {cost} : {})
  };
}

const MOVEMENT_STATE_KEYS = ["x", "y", "elevation", "width", "height", "depth", "shape"];

/** The finite numbers of a Token's movement state, each as `read` finds it; null without a place. */
function movementState(read) {
  const state = {};
  for ( const key of MOVEMENT_STATE_KEYS ) {
    const value = finiteNumber(read(key));
    if ( value != null ) state[key] = value;
  }
  return ("x" in state) && ("y" in state) ? state : null;
}

function plainTokenMovementState(value) {
  if ( !value || typeof value !== "object" ) return null;
  return movementState(key => value[key] ?? (key === "elevation" ? value.z : null) ?? value.position?.[key]);
}

const tokenPositionState = token => movementState(key => token?.[key] ?? token?._source?.[key] ?? token?.object?.[key]);

function mergeTokenMovementState(base=null, override=null) {
  const normalizedBase = plainTokenMovementState(base);
  const normalizedOverride = plainTokenMovementState(override);
  if ( !normalizedBase ) return normalizedOverride;
  if ( !normalizedOverride ) return normalizedBase;
  return clonePlain({
    ...normalizedBase,
    ...normalizedOverride
  });
}

/** @param {{movement?: object|null, operation?: object, origin?: object|null, destination?: object|null, waypoints?: readonly object[]|null}} [options] */
export function classifyFoundryTokenOperation({
  movement=null,
  operation={},
  origin=null,
  destination=null,
  waypoints=null
}={}) {
  const normalizedOrigin = plainTokenMovementState(origin ?? movement?.origin);
  const normalizedDestination = plainTokenMovementState(destination ?? movement?.destination);
  const normalizedWaypoints = Array.isArray(waypoints) ? waypoints : foundryMovementWaypoints(movement);
  const metrics = foundryMovementMetrics(movement);
  const actions = normalizedWaypoints
    .map(waypoint => stringOrNull(waypoint?.action))
    .filter(Boolean);
  const hasFootprintChange = movementFootprintChanges({
    origin: normalizedOrigin,
    destination: normalizedDestination,
    waypoints: normalizedWaypoints
  });
  const hasPositiveMetrics = metrics.cost > 0 || metrics.distance > 0 || metrics.spaces > 0;
  const hasMovementAction = actions.some(action => action !== "displace");
  const ignoreCost = movement?.constrainOptions?.ignoreCost === true
    || operation?.constrainOptions?.ignoreCost === true
    || operation?.movement?.constrainOptions?.ignoreCost === true;
  const displaceOnly = actions.length > 0 && actions.every(action => action === "displace");
  const pureResizeEvidence = hasFootprintChange
    && !hasPositiveMetrics
    && !hasMovementAction
    && (ignoreCost || displaceOnly);

  let type = FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION;
  if ( hasFootprintChange && pureResizeEvidence ) type = FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE;
  else if ( hasFootprintChange ) type = FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION_RESIZE;

  return clonePlain({
    type,
    hasFootprintChange,
    metrics,
    ignoreCost,
    method: stringOrNull(movement?.method ?? operation?.movement?.method ?? operation?.method)
  });
}

function foundryMovementMetrics(movement=null) {
  return {
    cost: sectionMetricTotal(movement, "cost"),
    distance: sectionMetricTotal(movement, "distance"),
    spaces: sectionMetricTotal(movement, "spaces")
  };
}

function sectionMetricTotal(movement=null, key) {
  return [
    movement?.[key],
    movement?.passed?.[key],
    movement?.pending?.[key]
  ].reduce((total, value) => total + Math.max(finiteNumber(value) ?? 0, 0), 0);
}

function movementFootprintChanges({origin=null, destination=null, waypoints=[]}={}) {
  const baseline = plainTokenMovementState(origin);
  if ( !baseline ) return false;
  return [destination, ...waypoints]
    .map(plainTokenMovementState)
    .filter(Boolean)
    .some(state => !sameFootprintDimensions(baseline, state));
}

function sameFootprintDimensions(left=null, right=null) {
  const leftState = plainTokenMovementState(left);
  const rightState = plainTokenMovementState(right);
  for ( const key of ["width", "height", "depth", "shape"] ) {
    if ( leftState?.[key] == null || rightState?.[key] == null ) continue;
    if ( Number(leftState?.[key]) !== Number(rightState?.[key]) ) return false;
  }
  return true;
}

function plainSceneRef(scene) {
  const id = stringOrNull(scene?.id ?? scene?._id);
  return normalizeEntityRef({
    id,
    uuid: stringOrNull(scene?.uuid),
    ref: stringOrNull(scene?.uuid) ?? (id ? `Scene.${id}` : null),
    documentName: "Scene"
  });
}

function plainTokenRef(token, scene=null) {
  const id = stringOrNull(token?.id ?? token?._id);
  const sceneId = stringOrNull(scene?.id ?? scene?._id ?? token?.parent?.id ?? token?.parent?._id);
  return normalizeEntityRef({
    id,
    uuid: stringOrNull(token?.uuid),
    ref: stringOrNull(token?.uuid) ?? (sceneId && id ? `Scene.${sceneId}.Token.${id}` : id),
    sceneId,
    documentName: "Token"
  });
}

function plainActorRef(actor, token=null) {
  const id = stringOrNull(actor?.id ?? actor?._id ?? token?.actorId);
  return normalizeEntityRef({
    id,
    uuid: stringOrNull(actor?.uuid),
    ref: stringOrNull(actor?.uuid) ?? (id ? `Actor.${id}` : null),
    documentName: "Actor",
    synthetic: actor?.isToken === true || actor?.parent === token
  });
}

function normalizeEntityRef(value) {
  if ( value == null ) return null;
  if ( typeof value === "string" ) {
    const id = value.replace(/^(Scene|Token|Actor)[.]/, "").split(".").at(-1);
    return {
      id: stringOrNull(id),
      ref: value,
      uuid: value.includes(".") ? value : null
    };
  }
  const id = stringOrNull(value.id ?? value._id);
  const uuid = stringOrNull(value.uuid);
  const ref = stringOrNull(value.ref ?? value.documentRef ?? value.tokenRef ?? value.actorRef ?? value.sceneRef ?? uuid ?? id);
  return clonePlain({
    ...value,
    id,
    uuid,
    ref
  });
}

async function resolveSceneRef(ref, {game=globalThis.game}={}) {
  const data = normalizeEntityRef(ref);
  if ( !data ) return null;
  const candidates = uniqueStrings([data.id, data.ref, data.uuid].flatMap(expandSceneRef));
  for ( const candidate of candidates ) {
    const scene = game?.scenes?.get?.(candidate)
      ?? collectionContents(game?.scenes).find(entry => entry?.id === candidate || entry?.uuid === candidate);
    if ( scene ) return scene;
  }
  const uuid = stringOrNull(data.uuid ?? data.ref);
  if ( uuid && typeof globalThis.fromUuid === "function" && /^Scene[.]/.test(uuid) ) {
    return await globalThis.fromUuid(uuid);
  }
  return null;
}

function resolveTokenRef(ref, {scene=null}={}) {
  const data = normalizeEntityRef(ref);
  if ( !data || !scene ) return null;
  const candidates = uniqueStrings([data.id, data.ref, data.uuid].flatMap(expandTokenRef));
  for ( const candidate of candidates ) {
    const token = scene.tokens?.get?.(candidate)
      ?? collectionContents(scene.tokens).find(entry => entry?.id === candidate || entry?.uuid === candidate);
    if ( token ) return resolveTokenDocument(token);
  }
  return null;
}

function entityRefMatchesDocument(ref, document, expandRef) {
  const data = normalizeEntityRef(ref);
  if ( !data || !document ) return false;
  const expected = uniqueStrings([data.id, data.ref, data.uuid].flatMap(expandRef));
  const actual = uniqueStrings([document.id, document._id, document.uuid].flatMap(expandRef));
  return expected.some(value => actual.includes(value));
}

function expandSceneRef(value) {
  const ref = stringOrNull(value);
  if ( !ref ) return [];
  return [ref, ref.replace(/^Scene[.]/, "")];
}

function expandTokenRef(value) {
  const ref = stringOrNull(value);
  if ( !ref ) return [];
  return [ref, ref.replace(/^Token[.]/, ""), ref.split(".").at(-1)];
}

function resolveTokenDocument(token) {
  return token?.document ?? token ?? null;
}

const isTeleportAction = action => globalThis.CONFIG?.Token?.movement?.actions?.[action]?.teleport === true;

function movementKindFromFoundryOperation({movement=null, operation={}}={}) {
  const action = movement?.passed?.waypoints?.at(-1)?.action ?? movement?.destination?.action;
  return normalizeMovementKind(
    operation?.wildpath?.movementKind
    ?? movement?.wildpath?.movementKind
    ?? movement?.metadata?.wildpath?.movementKind
    ?? operation?.movementKind
    ?? movement?.movementKind
    // V14 actions that teleport (Displace, Blink) jump to their destination rather than walk there.
    ?? (isTeleportAction(action) ? MOVEMENT_KINDS.TELEPORT : null)
  );
}

function movementModeFromFoundryOperation({movement=null, operation={}}={}) {
  return stringOrNull(
    operation?.wildpath?.movementMode
    ?? movement?.wildpath?.movementMode
    ?? movement?.metadata?.wildpath?.movementMode
    // V14: each waypoint names the action that reached it; a move is measured in the action of its last step.
    ?? movement?.passed?.waypoints?.at(-1)?.action
    ?? movement?.pending?.waypoints?.at(-1)?.action
    ?? movement?.destination?.action
    ?? operation?.movementMode
    ?? movement?.movementMode
  ) ?? "walk";
}

function normalizeMovementKind(kind) {
  const normalized = String(kind ?? MOVEMENT_KINDS.VOLUNTARY).toLowerCase();
  return Object.values(MOVEMENT_KINDS).includes(normalized) ? normalized : MOVEMENT_KINDS.VOLUNTARY;
}

function resolveMovementMeasurementMode({game=globalThis.game, measurementMode=null}={}) {
  const configured = measurementMode
    ?? game?.settings?.get?.("wildpath", "movementMeasurementMode")
    ?? WILDPATH.DEFAULT_MOVEMENT_MEASUREMENT_MODE;
  return Object.values(MOVEMENT_MEASUREMENT_MODES).includes(configured)
    ? configured
    : MOVEMENT_MEASUREMENT_MODES.DISTANCE;
}

function prependPointIfDifferent(origin, waypoints) {
  const normalizedOrigin = plainTokenMovementState(origin);
  const normalizedWaypoints = normalizeMovementWaypoints(waypoints);
  if ( !normalizedOrigin ) return normalizedWaypoints;
  const first = normalizedWaypoints[0] ?? null;
  if ( first && samePoint(first, normalizedOrigin) ) return normalizedWaypoints;
  return [normalizedOrigin, ...normalizedWaypoints];
}

function samePoint(left, right) {
  return Number(left?.x) === Number(right?.x)
    && Number(left?.y) === Number(right?.y)
    && Number(left?.elevation ?? 0) === Number(right?.elevation ?? 0);
}

function movementApproval(approved, {
  code=FOUNDRY_MOVEMENT_CODES.OK,
  reason=null,
  intent=null,
  path=null,
  evaluation=null,
  payment=null,
  footprintTransition=null,
  foundryOperation=null,
  diagnostics=null,
  foundryOriginState=null
}={}) {
  const sanitizedIntent = intent ? sanitizeMovementIntent(intent) : null;
  const {anchorConvention: _convention, budgetDerivation: _derivation, ...summary} = evaluation ?? {};
  // The one copy: nothing in the message is shared with what it was made from.
  return clonePlain({
    ok: true,
    approved: approved === true,
    code,
    reason,
    ...(diagnostics ? {diagnostics} : {}),
    movementId: sanitizedIntent?.movementId ?? null,
    resolutionId: sanitizedIntent?.resolutionId ?? null,
    sceneRef: sanitizedIntent?.sceneRef ?? null,
    tokenRef: sanitizedIntent?.tokenRef ?? null,
    actorRef: sanitizedIntent?.actorRef ?? null,
    sourceUserId: sanitizedIntent?.sourceUserId ?? null,
    path,
    footprintTransition,
    evaluation: evaluation ? summary : null,
    payment,
    foundryOperation,
    foundryOriginState
  });
}

function movementRejectionCode(evaluation) {
  if ( evaluation.affordable === false ) return FOUNDRY_MOVEMENT_CODES.MOVEMENT_UNAFFORDABLE;
  return evaluation.failures?.[0]?.code ?? evaluation.cost?.code ?? FOUNDRY_MOVEMENT_CODES.MOVEMENT_REJECTED;
}

function movementRejectionReason(evaluation) {
  if ( evaluation.affordable === false ) return evaluation.spend?.reason ?? "Movement exceeds the available movement budget.";
  return evaluation.failures?.[0]?.reason ?? evaluation.cost?.reason ?? "Movement is not legal for the current Wild Path route.";
}

function gridFailure(result) {
  return failure(
    result?.code === FOUNDRY_TACTICAL_GRID_CODES.GRIDLESS_UNSUPPORTED
      ? result.code
      : FOUNDRY_MOVEMENT_CODES.GRID_ADAPTER_FAILED,
    result?.reason ?? "Foundry TacticalGrid adapter could not translate movement.",
    {adapterCode: result?.code ?? null}
  );
}

function failure(code, reason=null, data={}) {
  return {
    ok: false,
    code,
    reason,
    ...clonePlain(data)
  };
}

function finiteNumber(value) {
  if ( value == null || value === "" ) return null;
  if ( typeof value === "object" || typeof value === "function" || typeof value === "boolean" ) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function finiteInteger(value) {
  const number = finiteNumber(value);
  return number == null ? null : Math.floor(number);
}
