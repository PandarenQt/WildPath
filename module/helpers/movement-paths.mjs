/**
 * Pure topology-aware MovementPath helpers for Wild Path.
 *
 * A MovementPath is ordered route data. Its anchors include the origin, so a path with
 * [A, B, C] has two transitions. Budget derivation and spending remain owned by
 * movement.mjs; this module turns ordered topology steps into the path-like costs that
 * those helpers already understand.
 */

import {
  MOVEMENT_CODES,
  MOVEMENT_KINDS,
  MOVEMENT_MEASUREMENT_MODES,
  deriveMovementBudget,
  measureMovementPath,
  spendMovementBudget
} from "./movement.mjs";
import {
  CREATURE_SIZE_ORDER,
  CREATURE_SIZES,
  DND5E_CREATURE_FOOTPRINT_PROVIDER,
  GRID_TOPOLOGIES,
  createTokenFootprintDefinition,
  createTokenGridFootprint,
  distanceAdjacentFields,
  fieldDistance,
  fieldKey,
  normalizeGridField
} from "./grid-footprints.mjs";
import {clonePlain} from "./values.mjs";

export const MOVEMENT_PATH_ANCHOR_CONVENTIONS = Object.freeze({
  ANCHORS_INCLUDE_ORIGIN: "anchors-include-origin"
});

export const MOVEMENT_PATH_CODES = Object.freeze({
  OK: "OK",
  MISSING_ANCHORS: "MISSING_ANCHORS",
  UNKNOWN_TOPOLOGY: "UNKNOWN_TOPOLOGY",
  UNKNOWN_SIZE: "UNKNOWN_SIZE",
  INVALID_FOOTPRINT: "INVALID_FOOTPRINT",
  REPEATED_ANCHOR: "REPEATED_ANCHOR",
  NON_ADJACENT_STEP: "NON_ADJACENT_STEP",
  OCCUPANCY_BLOCKED: "OCCUPANCY_BLOCKED",
  TRANSITION_BLOCKED: "TRANSITION_BLOCKED",
  INVALID_STEP_COST: "INVALID_STEP_COST",
  DISTANCE_REQUIRES_GRID_DISTANCE: "DISTANCE_REQUIRES_GRID_DISTANCE",
  FIELDS_REQUIRE_GRID: MOVEMENT_CODES.FIELDS_REQUIRE_GRID
});

/* -------------------------------------------- */

/** Foundry's rules for a diagonal step (CONST.GRID_DIAGONALS), a Scene's own `grid.diagonals`. */
const GRID_DIAGONALS = Object.freeze({EXACT: 1, APPROXIMATE: 2, RECTILINEAR: 3, ALTERNATING_1: 4, ALTERNATING_2: 5, ILLEGAL: 6});
/** Whether what a diagonal step costs depends on how many came before it this turn. */
export const alternatingDiagonals = rule => (rule === GRID_DIAGONALS.ALTERNATING_1) || (rule === GRID_DIAGONALS.ALTERNATING_2);

/**
 * How many grid spaces of movement a step from field `from` to `to` takes that also goes `climbed` spaces up or down. Height
 * is a direction like the two others: a step along and up is one diagonal, priced by the Scene's rule for them (`rule`),
 * exactly as Foundry's own measuring does, so its ruler and the authority agree. `before` and the returned `diagonals` are
 * the running count of the rules that alternate.
 * @param {{x?: number, y?: number, q?: number, r?: number}} from
 * @param {{x?: number, y?: number, q?: number, r?: number}} to
 * @param {{topology?: string, climbed?: number, rule?: number|null, before?: number|null}} [options]
 */
export function stepSpaces(from, to, {topology=GRID_TOPOLOGIES.SQUARE, climbed=0, rule=0, before=null}={}) {
  const hex = topology === GRID_TOPOLOGIES.HEX;
  const across = hex ? [fieldDistance(from, to, topology), 0] : [Math.abs(from.x - to.x), Math.abs(from.y - to.y)];
  const [most, middle, least] = [...across, Math.abs(climbed)].sort((a, b) => b - a);
  const start = before ?? ((rule === GRID_DIAGONALS.ALTERNATING_2) ? (hex ? 1 : 1.5) : 0);
  const diagonals = start + middle + (least / 2);
  const extra = {
    [GRID_DIAGONALS.EXACT]: ((Math.SQRT2 - 1) * (middle - least)) + ((Math.sqrt(3) - 1) * least),
    [GRID_DIAGONALS.APPROXIMATE]: (0.5 * (middle - least)) + (0.75 * least),
    [GRID_DIAGONALS.RECTILINEAR]: middle + least,
    [GRID_DIAGONALS.ILLEGAL]: middle + least,
    [GRID_DIAGONALS.ALTERNATING_1]: Math.floor(diagonals / 2) - Math.floor(start / 2),
    [GRID_DIAGONALS.ALTERNATING_2]: Math.floor(diagonals / 2) - Math.floor(start / 2)
  }[rule] ?? 0;
  return {spaces: most + extra, diagonals};
}

/**
 * The feet a step along the ground takes where a way is only looked for. shortcut: an alternating rule counts each diagonal
 * as one and a half, so a way may end half a space beyond what is left; count them along the way if that shows in play.
 */
export function plannedStepFeet(from, to, topology, grid) {
  const rule = alternatingDiagonals(grid?.diagonals) ? GRID_DIAGONALS.APPROXIMATE : grid?.diagonals;
  return stepSpaces(from, to, {topology, rule}).spaces * (Number(grid?.distance) || 5);
}

/* -------------------------------------------- */

/**
 * Create canonical, serializable MovementPath data.
 *
 * @param {object} options
 * @param {Array<object>} [options.anchors] Ordered anchors, including the origin.
 * @param {object} [options.origin] Origin fallback when anchors are omitted.
 * @param {Array<{bottom: number, top: number}>} [options.levels]  The grid-high cubes the creature fills at each anchor
 *   (footprintLevels). With them a step may go straight up or down, and distances from the path count height; without, it is flat.
 * @param {"square"|"hex"} [options.topology]
 * @param {string} [options.size]
 * @param {object} [options.footprintDefinition]
 * @param {object} [options.provider]
 * @param {object} [options.metadata]  `jumps`: a forced move that lands far off with no fields between (a throw, a glide)
 * @returns {import("./movement-events.mjs").MovementPathSnapshot}
 */
export function createMovementPath({
  id=null,
  anchors=null,
  levels=null,
  origin=null,
  topology=GRID_TOPOLOGIES.SQUARE,
  size=CREATURE_SIZES.MEDIUM,
  footprintDefinition=null,
  provider=DND5E_CREATURE_FOOTPRINT_PROVIDER,
  movementKind=MOVEMENT_KINDS.VOLUNTARY,
  movementMode="walk",
  metadata={}
}={}) {
  const normalizedTopology = normalizeMovementTopology(topology);
  const normalizedSize = normalizeMovementSize(footprintDefinition?.size ?? size);
  const sourceAnchors = Array.isArray(anchors) && anchors.length ? anchors : (origin ? [origin] : []);
  const normalizedAnchors = sourceAnchors.map(anchor => normalizeGridField(anchor, normalizedTopology));
  const definition = resolveFootprintDefinition({
    definition: footprintDefinition,
    provider,
    size: normalizedSize,
    topology: normalizedTopology
  });

  return {
    type: "MovementPath",
    id,
    anchorConvention: MOVEMENT_PATH_ANCHOR_CONVENTIONS.ANCHORS_INCLUDE_ORIGIN,
    topology: normalizedTopology,
    size: definition.size,
    origin: normalizedAnchors[0] ? clonePlain(normalizedAnchors[0]) : null,
    anchors: normalizedAnchors.map(clonePlain),
    ...(levels ? {levels: levels.map(({bottom, top}) => ({bottom, top}))} : {}),
    footprintDefinition: clonePlain(definition),
    movementKind: normalizeMovementKind(movementKind),
    movementMode,
    metadata: clonePlain(metadata)
  };
}

/* -------------------------------------------- */

/**
 * Evaluate an ordered MovementPath for route legality, route cost, and affordability.
 *
 * Runtime rule policies are functions passed to the evaluator. They are not stored in the
 * MovementPath or returned result, so both remain plain serializable data.
 *
 * @param {object} pathLike
 * @param {object} options  `diagonals`: the diagonal steps before this path, for a Scene whose rule alternates (stepSpaces)
 * @returns {import("./movement-events.mjs").MovementEvaluationSnapshot & {cost: {ok: boolean, consumesBudget: boolean, amount: number}, failures: readonly unknown[]}}
 */
export function evaluateMovementPath(pathLike={}, {
  measurementMode=MOVEMENT_MEASUREMENT_MODES.DISTANCE,
  grid=null,
  gridDistance=null,
  distanceUnit="ft",
  budget=null,
  capability=null,
  movementKind=null,
  movementMode=null,
  occupancyPolicy=null,
  transitionPolicy=null,
  stepCostPolicy=null,
  diagonals=null,
  context={}
}={}) {
  let path;
  try {
    path = createMovementPath(pathLike);
  } catch (error) {
    const code = classifyPathCreationError(error);
    return createEvaluationResult({
      path: null,
      measurementMode,
      movementKind: movementKind ?? pathLike?.movementKind ?? MOVEMENT_KINDS.VOLUNTARY,
      movementMode: movementMode ?? pathLike?.movementMode ?? "walk",
      failures: [createFailure({code, reason: error.message})],
      cost: createInvalidCost({code, movementKind: movementKind ?? pathLike?.movementKind}),
      grid: normalizeEvaluationGrid(grid, pathLike?.topology ?? GRID_TOPOLOGIES.SQUARE, gridDistance)
    });
  }

  const resolvedKind = normalizeMovementKind(movementKind ?? path.movementKind);
  const resolvedMode = movementMode ?? path.movementMode;
  const resolvedGrid = normalizeEvaluationGrid(grid, path.topology, gridDistance);
  const unit = measurementMode === MOVEMENT_MEASUREMENT_MODES.FIELDS ? "fields" : distanceUnit;
  const failures = [];

  if ( !path.anchors.length ) {
    failures.push(createFailure({
      code: MOVEMENT_PATH_CODES.MISSING_ANCHORS,
      reason: "MovementPath anchors must include at least the origin."
    }));
  }

  const footprints = failures.length ? [] : reconstructFootprintsSafely(path, failures);
  applyOccupancyPolicy({
    path,
    footprints,
    occupancyPolicy,
    movementKind: resolvedKind,
    movementMode: resolvedMode,
    context,
    failures
  });

  const transitions = createTransitions({
    path,
    footprints,
    measurementMode,
    distanceUnit: unit,
    grid: resolvedGrid,
    movementKind: resolvedKind,
    movementMode: resolvedMode,
    transitionPolicy,
    stepCostPolicy,
    diagonals,
    context,
    failures
  });

  const routeCost = createRouteCost(transitions, measurementMode, unit);
  const cost = createMovementCost({
    transitions,
    routeCost,
    measurementMode,
    movementKind: resolvedKind,
    grid: resolvedGrid,
    distanceUnit: unit,
    failures
  });

  const budgetResult = resolveBudget({
    budget,
    capability,
    cost,
    movementMode: resolvedMode,
    measurementMode,
    grid: resolvedGrid
  });
  if ( budgetResult.failure ) failures.push(budgetResult.failure);

  return createEvaluationResult({
    path,
    measurementMode,
    movementKind: resolvedKind,
    movementMode: resolvedMode,
    footprints,
    transitions,
    routeCost,
    cost,
    grid: resolvedGrid,
    budgetResult,
    failures
  });
}

/* -------------------------------------------- */

function reconstructFootprintsSafely(path, failures) {
  try {
    return path.anchors.map((anchor, index) => ({...createTokenGridFootprint({
      anchor,
      size: path.size,
      topology: path.topology,
      definition: path.footprintDefinition
    }), ...(path.levels?.[index] ? {levels: path.levels[index]} : {})}));
  } catch (error) {
    failures.push(createFailure({
      code: MOVEMENT_PATH_CODES.INVALID_FOOTPRINT,
      reason: error.message
    }));
    return [];
  }
}

function applyOccupancyPolicy({
  path,
  footprints,
  occupancyPolicy,
  movementKind,
  movementMode,
  context,
  failures
}) {
  if ( typeof occupancyPolicy !== "function" ) return;

  for ( const [stepIndex, footprint] of footprints.entries() ) {
    const policy = normalizePolicyResult(occupancyPolicy({
      path,
      anchor: path.anchors[stepIndex],
      footprint,
      stepIndex,
      movementKind,
      movementMode,
      context
    }), MOVEMENT_PATH_CODES.OCCUPANCY_BLOCKED);
    if ( policy.ok ) continue;
    failures.push(createFailure({
      code: policy.code,
      reason: policy.reason ?? "MovementPath occupancy policy blocked a footprint.",
      stepIndex,
      anchor: path.anchors[stepIndex],
      footprintIndex: stepIndex,
      metadata: policy.metadata
    }));
  }
}

function createTransitions({
  path,
  footprints,
  measurementMode,
  distanceUnit,
  grid,
  movementKind,
  movementMode,
  transitionPolicy,
  stepCostPolicy,
  diagonals=null,
  context,
  failures
}) {
  const transitions = [];
  if ( path.anchors.length < 2 ) return transitions;

  for ( let index = 0; index < path.anchors.length - 1; index++ ) {
    const from = path.anchors[index];
    const to = path.anchors[index + 1];
    const climbed = (path.levels?.[index + 1]?.bottom ?? 0) - (path.levels?.[index]?.bottom ?? 0);
    const inPlace = fieldKey(from, path.topology) === fieldKey(to, path.topology);
    const repeated = inPlace && !climbed;
    const adjacent = !repeated && (inPlace || areAdjacent(from, to, path.topology));
    const step = stepSpaces(from, to, {topology: path.topology, climbed, rule: grid?.diagonals, before: diagonals});
    diagonals = step.diagonals;
    const failuresBefore = failures.length;

    if ( repeated ) {
      failures.push(createFailure({
        code: MOVEMENT_PATH_CODES.REPEATED_ANCHOR,
        reason: "MovementPath transitions must not repeat the same anchor.",
        transitionIndex: index,
        from,
        to
      }));
    }

    if ( !repeated && !adjacent && (movementKind !== MOVEMENT_KINDS.TELEPORT) && !path.metadata?.jumps ) {
      failures.push(createFailure({
        code: MOVEMENT_PATH_CODES.NON_ADJACENT_STEP,
        reason: "Ordinary movement transitions must move between adjacent anchors.",
        transitionIndex: index,
        from,
        to
      }));
    }

    if ( typeof transitionPolicy === "function" ) {
      const policy = normalizePolicyResult(transitionPolicy({
        path,
        from,
        to,
        fromFootprint: footprints[index],
        toFootprint: footprints[index + 1],
        transitionIndex: index,
        movementKind,
        movementMode,
        context
      }), MOVEMENT_PATH_CODES.TRANSITION_BLOCKED);
      if ( !policy.ok ) {
        failures.push(createFailure({
          code: policy.code,
          reason: policy.reason ?? "MovementPath transition policy blocked a step.",
          transitionIndex: index,
          from,
          to,
          metadata: policy.metadata
        }));
      }
    }

    const cost = resolveStepCost({
      path,
      from,
      to,
      fromFootprint: footprints[index],
      toFootprint: footprints[index + 1],
      transitionIndex: index,
      measurementMode,
      distanceUnit,
      grid,
      movementKind,
      movementMode,
      stepCostPolicy,
      spaces: step.spaces,
      context
    });
    if ( !cost.ok ) {
      failures.push(createFailure({
        code: cost.code,
        reason: cost.reason,
        transitionIndex: index,
        from,
        to
      }));
    }

    transitions.push({
      index,
      from: clonePlain(from),
      to: clonePlain(to),
      fromFootprintIndex: index,
      toFootprintIndex: index + 1,
      adjacent,
      ...(alternatingDiagonals(grid?.diagonals) ? {diagonals} : {}),
      allowed: failures.length === failuresBefore && cost.ok,
      movementKind,
      movementMode,
      cost: {
        amount: cost.ok ? cost.amount : 0,
        unit: movementCostUnit(measurementMode, distanceUnit),
        measurementMode,
        source: cost.source,
        reason: cost.reason ?? null,
        metadata: clonePlain(cost.metadata ?? {})
      }
    });
  }

  return transitions;
}

function createRouteCost(transitions, measurementMode, unit) {
  return {
    amount: transitions.reduce((sum, transition) => sum + transition.cost.amount, 0),
    unit,
    measurementMode,
    transitionCount: transitions.length
  };
}

function createMovementCost({transitions, measurementMode, movementKind, grid, distanceUnit, failures}) {
  const costFailures = failures.filter(failure => [
    MOVEMENT_PATH_CODES.INVALID_STEP_COST,
    MOVEMENT_PATH_CODES.DISTANCE_REQUIRES_GRID_DISTANCE
  ].includes(failure.code));
  if ( costFailures.length ) {
    return createInvalidCost({
      code: costFailures[0].code,
      movementKind,
      unit: movementCostUnit(measurementMode, distanceUnit)
    });
  }

  const pathCost = measurementMode === MOVEMENT_MEASUREMENT_MODES.FIELDS
    ? {segments: transitions.map(transition => ({fields: transition.cost.amount}))}
    : {segments: transitions.map(transition => ({distance: transition.cost.amount}))};
  const cost = measureMovementPath(pathCost, {
    movementKind,
    measurementMode,
    grid,
    distanceUnit
  });
  if ( !cost.ok && cost.code === MOVEMENT_CODES.FIELDS_REQUIRE_GRID ) {
    failures.push(createFailure({
      code: MOVEMENT_PATH_CODES.FIELDS_REQUIRE_GRID,
      reason: cost.reason
    }));
  }
  return clonePlain(cost);
}

/** What the route takes of its budget, or of the one its capability gives; createEvaluationResult copies it all. */
function resolveBudget({budget, capability, cost, movementMode, measurementMode, grid}) {
  const unspent = {budget: budget || null, budgetDerivation: null, spend: null, affordable: null};
  if ( !cost.ok || (!budget && !capability) ) return unspent;
  const budgetDerivation = budget ? null : deriveMovementBudget({capability, measurementMode, grid});
  if ( budgetDerivation && !budgetDerivation.ok ) {
    return {...unspent, budgetDerivation, affordable: false,
      failure: createFailure({code: budgetDerivation.code, reason: budgetDerivation.reason})};
  }
  const resolvedBudget = budget || budgetDerivation.budget;
  const spend = spendMovementBudget(resolvedBudget, cost, {movementMode});
  return {budget: resolvedBudget, budgetDerivation, spend, affordable: spend.ok};
}

function createEvaluationResult({
  path,
  measurementMode,
  movementKind,
  movementMode,
  footprints=[],
  transitions=[],
  routeCost=null,
  cost=null,
  grid=null,
  budgetResult={},
  failures=[]
}) {
  const routeFailures = failures.filter(failure => ![
    MOVEMENT_CODES.MOVEMENT_BUDGET_EXCEEDED,
    MOVEMENT_CODES.MOVEMENT_MODE_NOT_SUPPORTED,
    MOVEMENT_PATH_CODES.DISTANCE_REQUIRES_GRID_DISTANCE,
    MOVEMENT_PATH_CODES.FIELDS_REQUIRE_GRID
  ].includes(failure.code));
  const valid = path !== null && routeFailures.length === 0;
  const resolvedCost = cost ?? createInvalidCost({
    code: failures[0]?.code ?? MOVEMENT_PATH_CODES.MISSING_ANCHORS,
    movementKind
  });

  return {
    ok: valid && resolvedCost.ok,
    code: failures[0]?.code ?? MOVEMENT_PATH_CODES.OK,
    valid,
    path: path ? clonePlain(path) : null,
    anchorConvention: MOVEMENT_PATH_ANCHOR_CONVENTIONS.ANCHORS_INCLUDE_ORIGIN,
    footprints: clonePlain(footprints),
    transitions: clonePlain(transitions),
    routeCost: clonePlain(routeCost ?? createRouteCost(transitions, measurementMode, movementCostUnit(measurementMode))),
    cost: clonePlain(resolvedCost),
    budget: clonePlain(budgetResult.budget ?? null),
    budgetDerivation: clonePlain(budgetResult.budgetDerivation ?? null),
    spend: clonePlain(budgetResult.spend ?? null),
    affordable: budgetResult.affordable ?? null,
    failures: clonePlain(failures),
    trace: {
      anchorConvention: MOVEMENT_PATH_ANCHOR_CONVENTIONS.ANCHORS_INCLUDE_ORIGIN,
      anchorCount: path?.anchors?.length ?? 0,
      transitionCount: transitions.length,
      movementKind: normalizeMovementKind(movementKind),
      movementMode,
      measurementMode,
      grid: clonePlain(grid)
    }
  };
}

function resolveStepCost({
  path,
  from,
  to,
  fromFootprint,
  toFootprint,
  transitionIndex,
  measurementMode,
  distanceUnit,
  grid,
  movementKind,
  movementMode,
  stepCostPolicy,
  spaces,
  context
}) {
  const defaultCost = defaultStepCost({movementKind, measurementMode, grid, spaces});
  const defaultAmount = defaultCost.amount;
  if ( typeof stepCostPolicy !== "function" ) {
    return defaultCost;
  }

  const policyCost = stepCostPolicy({
    path,
    from,
    to,
    fromFootprint,
    toFootprint,
    transitionIndex,
    defaultAmount,
    measurementMode,
    movementKind,
    movementMode,
    context
  });
  if ( (policyCost === undefined || policyCost === null) && !defaultCost.ok ) return defaultCost;
  return normalizeStepCost(policyCost, defaultAmount, measurementMode);
}

function normalizeStepCost(value, defaultAmount, measurementMode) {
  if ( value === undefined || value === null ) {
    return {
      ok: true,
      amount: defaultAmount,
      source: "default",
      metadata: {}
    };
  }

  const amount = typeof value === "number"
    ? value
    : value.amount ?? value.cost ?? (measurementMode === MOVEMENT_MEASUREMENT_MODES.FIELDS ? value.fields : value.distance);
  const numeric = Number(amount);
  if ( !Number.isFinite(numeric) || numeric < 0 ) {
    return {
      ok: false,
      code: MOVEMENT_PATH_CODES.INVALID_STEP_COST,
      reason: "MovementPath step cost policy must return a non-negative finite amount.",
      source: "policy",
      amount: 0
    };
  }

  return {
    ok: true,
    amount: numeric,
    source: typeof value === "number" ? "policy" : (value.source ?? "policy"),
    reason: typeof value === "object" ? (value.reason ?? null) : null,
    metadata: typeof value === "object" ? clonePlain(value.metadata ?? {}) : {}
  };
}

function normalizePolicyResult(result, defaultCode) {
  if ( result === undefined || result === null || result === true ) return {ok: true, code: MOVEMENT_PATH_CODES.OK};
  if ( result === false ) return {ok: false, code: defaultCode};
  if ( typeof result === "object" ) {
    const ok = result.ok ?? result.allowed ?? result.valid ?? true;
    return {
      ok: Boolean(ok),
      code: result.code ?? (ok ? MOVEMENT_PATH_CODES.OK : defaultCode),
      reason: result.reason ?? null,
      metadata: clonePlain(result.metadata ?? {})
    };
  }
  return Boolean(result) ? {ok: true, code: MOVEMENT_PATH_CODES.OK} : {ok: false, code: defaultCode};
}

function resolveFootprintDefinition({definition, provider, size, topology}) {
  if ( definition ) return createTokenFootprintDefinition({
    ...definition,
    size: definition.size ?? size,
    topology: definition.topology ?? topology
  });
  return provider.getDefinition({size, topology});
}

function areAdjacent(from, to, topology) {
  const destination = fieldKey(to, topology);
  return distanceAdjacentFields(from, topology).some(field => fieldKey(field, topology) === destination);
}

/** @param {{movementKind: string, measurementMode: string, grid: {distance?: unknown}|null, spaces: number}} step */
function defaultStepCost({movementKind, measurementMode, grid, spaces}) {
  if ( movementKind === MOVEMENT_KINDS.TELEPORT ) {
    return {ok: true, amount: 0, source: "default", metadata: {}};
  }
  if ( measurementMode === MOVEMENT_MEASUREMENT_MODES.FIELDS ) {
    return {ok: true, amount: spaces, source: "default", metadata: {}};
  }
  if ( Number(grid?.distance) > 0 ) {
    return {ok: true, amount: Number(grid.distance) * spaces, source: "default", metadata: {}};
  }
  return {
    ok: false,
    code: MOVEMENT_PATH_CODES.DISTANCE_REQUIRES_GRID_DISTANCE,
    reason: "Distance-mode MovementPath evaluation requires grid distance or a step-cost policy.",
    source: "default",
    amount: 0
  };
}

function normalizeEvaluationGrid(grid, topology, gridDistance) {
  if ( grid ) {
    return {
      ...clonePlain(grid),
      type: grid.type ?? topology,
      distance: grid.distance ?? gridDistance ?? null
    };
  }
  return {
    type: topology,
    distance: Number(gridDistance) > 0 ? Number(gridDistance) : null
  };
}

function movementCostUnit(measurementMode, distanceUnit="ft") {
  return measurementMode === MOVEMENT_MEASUREMENT_MODES.FIELDS ? "fields" : distanceUnit;
}

function normalizeMovementTopology(topology) {
  const normalized = String(topology ?? GRID_TOPOLOGIES.SQUARE).toLowerCase();
  if ( !Object.values(GRID_TOPOLOGIES).includes(normalized) ) {
    throw new Error(`Unknown movement path topology: ${topology}`);
  }
  return normalized;
}

function normalizeMovementSize(size) {
  const normalized = String(size ?? CREATURE_SIZES.MEDIUM).toLowerCase();
  if ( !CREATURE_SIZE_ORDER.includes(normalized) ) throw new Error(`Unknown movement path size: ${size}`);
  return normalized;
}

function normalizeMovementKind(movementKind) {
  const normalized = String(movementKind ?? MOVEMENT_KINDS.VOLUNTARY).toLowerCase();
  return Object.values(MOVEMENT_KINDS).includes(normalized) ? normalized : MOVEMENT_KINDS.VOLUNTARY;
}

function classifyPathCreationError(error) {
  if ( error.message?.includes("topology") || error.message?.includes("grid") ) return MOVEMENT_PATH_CODES.UNKNOWN_TOPOLOGY;
  if ( error.message?.includes("size") ) return MOVEMENT_PATH_CODES.UNKNOWN_SIZE;
  return MOVEMENT_PATH_CODES.INVALID_FOOTPRINT;
}

function createInvalidCost({code, movementKind, unit=null}) {
  return {
    ok: false,
    code,
    amount: 0,
    unit,
    consumesBudget: normalizeMovementKind(movementKind) === MOVEMENT_KINDS.VOLUNTARY,
    movementKind: normalizeMovementKind(movementKind)
  };
}

function createFailure({code, reason=null, ...details}) {
  return {
    code,
    reason,
    ...clonePlain(details)
  };
}
