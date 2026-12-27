import {evaluatePredicate} from "./predicates.mjs";
import {
  GRID_TOPOLOGIES,
  expandFootprint,
  fieldDistance,
  fieldKey,
  getGridDirections,
  normalizeGridField,
  offsetGridField,
  sortGridFields
} from "./grid-footprints.mjs";

export const AREA_SHAPES = Object.freeze({
  RADIAL: "radial",
  LINE: "line",
  CONE: "cone",
  WALL: "wall",
  // Around the caster's own footprint, with no placement clicks; a lasting one moves with its Token.
  EMANATION: "emanation",
  // 2024: a Cube (or a square) of fields, its side its size; at a point, or against its caster's edge.
  CUBE: "cube"
});

export const ORIGIN_SOURCE_POLICIES = Object.freeze({
  SELF: "self",
  ELIGIBLE_CONTROLLED: "eligible-controlled",
  SELF_AND_ELIGIBLE_CONTROLLED: "self-and-eligible-controlled"
});

export const TACTICAL_AREA_CODES = Object.freeze({
  OK: "OK",
  GRIDLESS_UNSUPPORTED: "GRIDLESS_UNSUPPORTED",
  SOURCE_NOT_ELIGIBLE: "SOURCE_NOT_ELIGIBLE",
  TOKEN_NOT_CONTROLLED: "TOKEN_NOT_CONTROLLED",
  SOURCE_NOT_PRESENT_ON_SCENE: "SOURCE_NOT_PRESENT_ON_SCENE",
  VERTEX_NOT_ON_SOURCE_BOUNDARY: "VERTEX_NOT_ON_SOURCE_BOUNDARY",
  DIRECTION_REQUIRED: "DIRECTION_REQUIRED",
  INVALID_DIRECTION: "INVALID_DIRECTION"
});

/* -------------------------------------------- */

export function createGridFootprint({
  topology=GRID_TOPOLOGIES.SQUARE,
  fields=[],
  shape=null,
  origin=null,
  direction=null,
  metadata={}
}={}) {
  const normalizedTopology = normalizeTopology(topology);
  const normalizedFields = sortGridFields(fields.map(field => normalizeGridField(field, normalizedTopology)), normalizedTopology);
  return {
    type: "GridFootprint",
    topology: normalizedTopology,
    shape,
    origin: origin ? clonePlain(origin) : null,
    direction: direction ? clonePlain(direction) : null,
    fields: normalizedFields,
    fieldKeys: normalizedFields.map(field => fieldKey(field, normalizedTopology)),
    metadata: clonePlain(metadata)
  };
}

/* -------------------------------------------- */

/**
 * The fields within `radiusDistance` of `origin`. With `widthDistance` (feet, below the radius) it is hollow: only the
 * fields farther than `radiusDistance - widthDistance` (Blade Barrier's ring, Prismatic Wall's globe).
 */
export function createRadialFootprint({
  topology=GRID_TOPOLOGIES.SQUARE,
  origin,
  radiusDistance=0,
  gridDistance=5,
  layers=null,
  includeOrigin=true,
  widthDistance=0,
  metadata={}
}={}) {
  const normalizedTopology = normalizeTopology(topology);
  const resolvedLayers = layers ?? distanceToLayers(radiusDistance, gridDistance);
  const center = normalizeGridField(origin, normalizedTopology);
  const source = {
    topology: normalizedTopology,
    fields: [center]
  };
  // At least its outer row: a size and inside flooring to one layer (15 and 10 feet on a 10-ft grid) would leave none.
  const inside = (Number(widthDistance) > 0)
    ? Math.min(distanceToLayers(radiusDistance - widthDistance, gridDistance), resolvedLayers - 1) : -1;
  const fields = expandFootprint(source, resolvedLayers, {includeOrigin})
    .filter(field => fieldDistance(center, field, normalizedTopology) > inside);
  return createGridFootprint({
    topology: normalizedTopology,
    fields,
    shape: AREA_SHAPES.RADIAL,
    origin: normalizeGridField(origin, normalizedTopology),
    metadata: {layers: resolvedLayers, radiusDistance, gridDistance, ...metadata}
  });
}

/* -------------------------------------------- */

/**
 * A Cube on a square grid: `side` fields across, from its top-left field `corner`. Null on other grids.
 * @param {{topology?: string, corner: {x: number, y: number}, side: number, metadata?: object}} options
 */
export function createCubeFootprint({topology=GRID_TOPOLOGIES.SQUARE, corner, side, metadata={}}={}) {
  if ( normalizeTopology(topology) !== GRID_TOPOLOGIES.SQUARE ) return null;
  const fields = [];
  for ( let dx = 0; dx < side; dx++ ) for ( let dy = 0; dy < side; dy++ ) fields.push({x: Number(corner.x) + dx, y: Number(corner.y) + dy});
  return createGridFootprint({topology, fields, shape: AREA_SHAPES.CUBE, origin: corner, metadata: {side, ...metadata}});
}

/**
 * A wall on a square grid: the fields of a straight grid path from `start` toward `end`, at most `length` fields long
 * (Wall of Fire's 60 feet; a panel wall's panels, end to end), `thickness` fields thick (Tsunami's 50 feet: 10). Null on
 * other grids. A thick wall grows across its main axis (the one it steps a field a time on) only, `floor((thickness - 1) / 2)`
 * fields to one side and the rest to the other, so its length stays its own.
 * shortcut: a diagonal wall grows along y, so it is about 0.7 of its thickness thick across; upgrade with a true normal.
 * @param {{topology?: string, start: {x: number, y: number}, end: {x: number, y: number}, length: number, thickness?: number, metadata?: object}} options
 */
export function createWallFootprint({topology=GRID_TOPOLOGIES.SQUARE, start, end, length, thickness=1, metadata={}}={}) {
  if ( normalizeTopology(topology) !== GRID_TOPOLOGIES.SQUARE ) return null;
  const [x0, y0, x1, y1] = [start.x, start.y, end.x, end.y].map(Number);
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  // The direction from start to end, walked a field at a time, as far as the wall reaches.
  const [dx, dy] = steps ? [(x1 - x0) / steps, (y1 - y0) / steps] : [0, 0];
  const count = steps ? Math.max(1, length) : 1;
  const across = Math.max(1, Math.trunc(thickness) || 1);
  const [ax, ay] = (Math.abs(dy) > Math.abs(dx)) ? [1, 0] : [0, 1];
  const fields = [];
  for ( let i = 0; i < count; i++ ) {
    for ( let j = -Math.floor((across - 1) / 2); j <= Math.ceil((across - 1) / 2); j++ ) {
      fields.push({x: Math.round(x0 + (dx * i)) + (ax * j), y: Math.round(y0 + (dy * i)) + (ay * j)});
    }
  }
  return createGridFootprint({topology, fields, shape: AREA_SHAPES.WALL, origin: start,
    metadata: {length: count, ...metadata}});
}

/**
 * A wall's fields (createWallFootprint's), in order along it, split into sections of `perSection` fields (Wall of Ice's
 * 10-foot sections on a 5-foot grid: 2); the last may be shorter. A footprint's fields are sorted by their string keys
 * ("square:10,7" before "square:9,7"), so they are put in order again along the wall's longer axis, where each field
 * has its own coordinate (the wall steps one field a time on it). A section is `perSection` steps along it, every field
 * of each step, so a thick wall's sections cut across its whole thickness.
 * shortcut: the wall's start is not kept, so the short last section is at its high-coordinate end; keep the footprint's
 * origin if which end matters. A wall thicker than it is long is cut along its thickness; keep the wall's axis if one is.
 */
export function wallSections(fields, perSection) {
  const size = Math.max(1, Math.trunc(perSection) || 1);
  const span = axis => Math.max(...fields.map(field => field[axis])) - Math.min(...fields.map(field => field[axis]));
  const axis = (span("x") >= span("y")) ? "x" : "y";
  const steps = [...new Set(fields.map(field => field[axis]))].sort((a, b) => a - b)
    .map(step => fields.filter(field => field[axis] === step));
  return Array.from({length: Math.ceil(steps.length / size)}, (_, index) => steps.slice(index * size, (index + 1) * size).flat());
}

/**
 * The lanes a field lies in along each of a topology's own lines, one function per direction: square, its two axes and two
 * diagonals; hex, its three axes. Fields with the same lane form one line in that direction.
 */
const LANES = Object.freeze({
  [GRID_TOPOLOGIES.SQUARE]: [field => field.y, field => field.x, field => field.x - field.y, field => field.x + field.y],
  [GRID_TOPOLOGIES.HEX]: [field => field.r, field => field.q, field => field.q + field.r]
});

/**
 * Up to `count` bands across an area's `fields` (an Earthquake's fissures, lines of cracking ice), each `width` feet of
 * adjacent lanes along one of the topology's own lines, so through a disc each runs from edge to edge. The bands are spaced
 * evenly with at least one lane between two of them, so each field is in one band at most; fewer when `count` do not fit.
 * The evenly spaced set may slide whole across the area, so a structure under a band moves it aside. Of every direction and
 * slide, the one placing the most bands wins, then the lowest summed `cost` of their fields (`cost(field)`: the walls
 * crossing it, for openings kept off structures), then the smallest slide, then the first. Pure and deterministic: field
 * lists, which become Regions through the grid adapter as any area does.
 * shortcut: a band is `width` lanes in every direction, so a diagonal band on a square grid is about 0.7 of it wide; upgrade
 * if diagonal openings must be as wide as straight ones.
 */
export function suggestLanes({fields=[], topology=GRID_TOPOLOGIES.SQUARE, gridDistance=5, width=5, count=1, cost=() => 0}={}) {
  if ( !fields.length ) return [];
  const size = Math.max(1, Math.round((Number(width) || 0) / (Number(gridDistance) || 5)));
  const costs = fields.map(field => Number(cost(field)) || 0);
  let best = null;
  for ( const laneOf of LANES[normalizeTopology(topology)] ?? LANES[GRID_TOPOLOGIES.SQUARE] ) {
    const lanes = fields.map(field => Number(laneOf(field)));
    const low = Math.min(...lanes);
    const span = Math.max(...lanes) - low + 1;
    const placed = Math.max(0, Math.min(Math.trunc(Number(count)) || 0, Math.floor((span + 1) / (size + 1))));
    // One lane between bands first, then what is left shared evenly before, between and after them.
    const spare = span - (placed * size) - Math.max(placed - 1, 0);
    const starts = Array.from({length: placed}, (_, index) => low + Math.floor(((index + 1) * spare) / (placed + 1)) + (index * (size + 1)));
    // How far the set slides: its first band to the area's first lane, its last band to its last.
    const [from, to] = placed ? [low - starts[0], (low + span - size) - starts.at(-1)] : [0, 0];
    for ( let shift = from; shift <= to; shift++ ) {
      const bands = starts.map(start => fields.flatMap((_, at) => (((lanes[at] >= start + shift) && (lanes[at] < start + shift + size)) ? [at] : [])))
        .filter(band => band.length);
      const total = bands.flat().reduce((sum, at) => sum + costs[at], 0);
      const slide = Math.abs(shift);
      if ( !best || (bands.length > best.bands.length) || ((bands.length === best.bands.length)
        && ((total < best.total) || ((total === best.total) && (slide < best.slide)))) ) best = {bands, total, slide};
    }
  }
  return best.bands.map(band => band.map(at => fields[at]));
}

/**
 * Where a Cube originating from its caster may go: each `side`-wide block touching the caster's square footprint
 * without overlapping it, as its top-left field.
 */
export function cubeCornersAgainst(footprintFields, side) {
  const xs = footprintFields.map(field => Number(field.x));
  const ys = footprintFields.map(field => Number(field.y));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const corners = [];
  for ( let x = x0 - side; x <= x1 + 1; x++ ) {
    for ( let y = y0 - side; y <= y1 + 1; y++ ) {
      const overlaps = (x <= x1) && (x + side - 1 >= x0) && (y <= y1) && (y + side - 1 >= y0);
      if ( !overlaps ) corners.push({x, y});
    }
  }
  return corners;
}

/* -------------------------------------------- */

/**
 * A line of fields from its origin vertex. `widthDistance` (a 10-foot-wide Line: Gust of Wind, an ancient dragon's breath)
 * lays that many lanes side by side, the second on the vertex's other side, so an even one is centred on it; a diagonal on
 * a square grid takes about 1.4 times as many, each being narrower. Never on its source's own fields.
 */
export function createLineFootprint({
  topology=GRID_TOPOLOGIES.SQUARE,
  originVertex,
  directionVertex=null,
  direction=null,
  rangeDistance=0,
  gridDistance=5,
  steps=null,
  widthDistance=0,
  sourceFootprint=null,
  variableLength=false,
  metadata={}
}={}) {
  const normalizedTopology = normalizeTopology(topology);
  const resolvedDirection = resolveTacticalDirection({
    topology: normalizedTopology,
    originVertex,
    directionVertex,
    direction
  });
  if ( !resolvedDirection.ok ) return failedFootprint(resolvedDirection.code, resolvedDirection.reason);

  const configuredSteps = steps ?? distanceToLayers(rangeDistance, gridDistance);
  const maxSteps = variableLength && directionVertex
    ? Math.max(1, Math.min(configuredSteps, vertexDistance(originVertex, directionVertex, normalizedTopology)))
    : configuredSteps;
  const firstField = selectFirstAreaField({
    topology: normalizedTopology,
    originVertex,
    sourceFootprint,
    direction: resolvedDirection.direction
  });
  const occupied = new Set((sourceFootprint?.fields ?? []).map(field => fieldKey(field, normalizedTopology)));
  const fields = lineLanes({topology: normalizedTopology, direction: resolvedDirection.direction, firstField, originVertex,
    count: Math.max(1, Math.round((Number(widthDistance) || 0) / (Number(gridDistance) || 5)))}).flatMap((start, lane) =>
    Array.from({length: maxSteps}, (_, i) => offsetGridField(start, multiplyDirection(resolvedDirection.direction, i), normalizedTopology))
      .filter(field => !lane || !occupied.has(fieldKey(field, normalizedTopology))));

  return {
    ok: true,
    code: TACTICAL_AREA_CODES.OK,
    footprint: createGridFootprint({
      topology: normalizedTopology,
      fields,
      shape: AREA_SHAPES.LINE,
      origin: originVertex,
      direction: resolvedDirection.direction,
      metadata: {steps: maxSteps, configuredSteps, rangeDistance, gridDistance, variableLength, ...metadata}
    })
  };
}

/* -------------------------------------------- */

export function createConeFootprint({
  topology=GRID_TOPOLOGIES.SQUARE,
  originVertex,
  directionVertex=null,
  direction=null,
  rangeDistance=0,
  gridDistance=5,
  depth=null,
  sourceFootprint=null,
  policy="widen-by-layer",
  metadata={}
}={}) {
  const normalizedTopology = normalizeTopology(topology);
  const resolvedDirection = resolveTacticalDirection({
    topology: normalizedTopology,
    originVertex,
    directionVertex,
    direction
  });
  if ( !resolvedDirection.ok ) return failedFootprint(resolvedDirection.code, resolvedDirection.reason);

  const resolvedDepth = depth ?? distanceToLayers(rangeDistance, gridDistance);
  const firstField = selectFirstAreaField({
    topology: normalizedTopology,
    originVertex,
    sourceFootprint,
    direction: resolvedDirection.direction
  });
  const fields = [];
  for ( let layer = 0; layer < resolvedDepth; layer++ ) {
    const center = offsetGridField(firstField, multiplyDirection(resolvedDirection.direction, layer), normalizedTopology);
    fields.push(...coneLayerFields(center, resolvedDirection.direction, layer, normalizedTopology));
  }

  return {
    ok: true,
    code: TACTICAL_AREA_CODES.OK,
    footprint: createGridFootprint({
      topology: normalizedTopology,
      fields,
      shape: AREA_SHAPES.CONE,
      origin: originVertex,
      direction: resolvedDirection.direction,
      metadata: {depth: resolvedDepth, rangeDistance, gridDistance, policy, ...metadata}
    })
  };
}

/* -------------------------------------------- */

/* -------------------------------------------- */

export function resolveEligibleOriginSources({
  source=null,
  controlled=[],
  policy=ORIGIN_SOURCE_POLICIES.SELF,
  predicate=null,
  context={}
}={}) {
  const candidates = [];
  if ( policy === ORIGIN_SOURCE_POLICIES.SELF || policy === ORIGIN_SOURCE_POLICIES.SELF_AND_ELIGIBLE_CONTROLLED ) {
    if ( source ) candidates.push({...source, sourceRole: "self"});
  }
  if ( policy === ORIGIN_SOURCE_POLICIES.ELIGIBLE_CONTROLLED
    || policy === ORIGIN_SOURCE_POLICIES.SELF_AND_ELIGIBLE_CONTROLLED ) {
    candidates.push(...controlled.map(candidate => ({...candidate, sourceRole: "controlled"})));
  }

  const eligible = [];
  const rejected = [];
  for ( const candidate of candidates ) {
    const evaluation = evaluateOriginCandidate(candidate, predicate, context);
    if ( evaluation.ok ) eligible.push(normalizeOriginSource(candidate));
    else rejected.push({...evaluation, sourceId: candidate.id ?? candidate.token?.id ?? null});
  }

  return {
    ok: eligible.length > 0,
    code: eligible.length > 0 ? TACTICAL_AREA_CODES.OK : TACTICAL_AREA_CODES.SOURCE_NOT_ELIGIBLE,
    eligible,
    rejected
  };
}

/* -------------------------------------------- */

export function createSourceBoundarySelectionRequest({sources=[]}={}) {
  return {
    sources: sources.map(source => ({
      sourceId: source.id,
      token: clonePlain(source.token),
      actor: source.actor ? clonePlain(source.actor) : null,
      boundaryVertices: (source.footprint?.boundaryVertices ?? []).map(vertex => ({
        ...clonePlain(vertex),
        sourceId: source.id,
        selectable: true
      }))
    }))
  };
}

/* -------------------------------------------- */

export function selectSourceBoundaryOrigin({sources=[], sourceId=null, vertexId}={}) {
  for ( const source of sources ) {
    if ( sourceId && source.id !== sourceId ) continue;
    const vertex = (source.footprint?.boundaryVertices ?? []).find(candidate => candidate.id === vertexId);
    if ( vertex ) {
      return {
        ok: true,
        code: TACTICAL_AREA_CODES.OK,
        source,
        sourceId: source.id,
        token: clonePlain(source.token),
        actor: source.actor ? clonePlain(source.actor) : null,
        originVertex: clonePlain(vertex)
      };
    }
    const internal = (source.footprint?.internalVertices ?? []).find(candidate => candidate.id === vertexId);
    if ( internal ) {
      return {
        ok: false,
        code: TACTICAL_AREA_CODES.VERTEX_NOT_ON_SOURCE_BOUNDARY,
        reason: "vertex is internal to the source footprint"
      };
    }
  }
  return {
    ok: false,
    code: TACTICAL_AREA_CODES.VERTEX_NOT_ON_SOURCE_BOUNDARY,
    reason: "vertex is not on any eligible source boundary"
  };
}

/* -------------------------------------------- */

export function previewSourceBoundaryArea({
  shape,
  placement,
  directionVertex=null,
  direction=null,
  rangeDistance=0,
  gridDistance=5,
  widthDistance=0,
  topology=null
}={}) {
  if ( !placement?.ok ) return {ok: false, code: placement?.code ?? TACTICAL_AREA_CODES.SOURCE_NOT_ELIGIBLE};
  const resolvedTopology = normalizeTopology(topology ?? placement.source.footprint.topology);
  const common = {
    topology: resolvedTopology,
    originVertex: placement.originVertex,
    directionVertex,
    direction,
    rangeDistance,
    gridDistance,
    sourceFootprint: placement.source.footprint,
    metadata: {sourceId: placement.sourceId, token: placement.token, actor: placement.actor}
  };
  const result = shape === AREA_SHAPES.CONE ? createConeFootprint(common) : createLineFootprint({...common, widthDistance});
  if ( !result.ok ) return result;
  return {
    ok: true,
    code: TACTICAL_AREA_CODES.OK,
    preview: result.footprint,
    committed: result.footprint,
    resolved: result.footprint,
    placement: {
      sourceId: placement.sourceId,
      token: placement.token,
      actor: placement.actor,
      originVertex: placement.originVertex
    }
  };
}

/* -------------------------------------------- */

export function gridlessAreaLimitation(shape) {
  return {
    ok: false,
    code: TACTICAL_AREA_CODES.GRIDLESS_UNSUPPORTED,
    shape,
    reason: "Gridless scenes do not provide tactical fields or boundary vertices for this gridded area operation."
  };
}

/* -------------------------------------------- */

export function resolveTacticalDirection({topology=GRID_TOPOLOGIES.SQUARE, originVertex=null, directionVertex=null, direction=null}={}) {
  const normalizedTopology = normalizeTopology(topology);
  if ( direction ) {
    const normalized = normalizeDirection(direction, normalizedTopology);
    if ( isZeroDirection(normalized, normalizedTopology) ) {
      return {ok: false, code: TACTICAL_AREA_CODES.INVALID_DIRECTION, reason: "direction must not be zero"};
    }
    return {ok: true, code: TACTICAL_AREA_CODES.OK, direction: normalized};
  }
  if ( !originVertex || !directionVertex ) {
    return {ok: false, code: TACTICAL_AREA_CODES.DIRECTION_REQUIRED, reason: "direction vertex is required"};
  }
  if ( normalizedTopology === GRID_TOPOLOGIES.HEX ) {
    const vector = hexVertexVector(originVertex, directionVertex);
    return nearestDirection(vector, normalizedTopology);
  }
  return nearestDirection({x: Number(directionVertex.x) - Number(originVertex.x), y: Number(directionVertex.y) - Number(originVertex.y)},
    normalizedTopology);
}

/* -------------------------------------------- */

function evaluateOriginCandidate(candidate, predicate, context) {
  if ( candidate.present === false ) {
    return {ok: false, code: TACTICAL_AREA_CODES.SOURCE_NOT_PRESENT_ON_SCENE, reason: "source is not present"};
  }
  if ( candidate.sourceRole === "controlled" && candidate.controlled === false ) {
    return {ok: false, code: TACTICAL_AREA_CODES.TOKEN_NOT_CONTROLLED, reason: "token is not controlled"};
  }
  if ( !candidate.footprint ) {
    return {ok: false, code: TACTICAL_AREA_CODES.SOURCE_NOT_PRESENT_ON_SCENE, reason: "source has no footprint"};
  }
  const predicateResult = evaluatePredicate(predicate, {source: candidate, token: candidate.token, actor: candidate.actor, ...context});
  if ( !predicateResult.ok ) {
    return {ok: false, code: TACTICAL_AREA_CODES.SOURCE_NOT_ELIGIBLE, reason: predicateResult.reason};
  }
  return {ok: true, code: TACTICAL_AREA_CODES.OK};
}

function normalizeOriginSource(candidate) {
  return {
    id: String(candidate.id ?? candidate.token?.id),
    token: clonePlain(candidate.token ?? {id: candidate.id}),
    actor: candidate.actor ? clonePlain(candidate.actor) : null,
    footprint: candidate.footprint,
    sourceRole: candidate.sourceRole,
    provenance: candidate.provenance ? clonePlain(candidate.provenance) : null
  };
}

function selectFirstAreaField({topology, originVertex, sourceFootprint, direction}) {
  const incident = (originVertex.incidentFields ?? []).map(field => normalizeGridField(field, topology));
  const occupied = new Set((sourceFootprint?.fields ?? []).map(field => fieldKey(field, topology)));
  const outside = incident.filter(field => !occupied.has(fieldKey(field, topology)));
  const candidates = outside.length ? outside : incident;
  return candidates.sort((a, b) => {
    const projection = projectField(b, direction, topology) - projectField(a, direction, topology);
    if ( projection ) return projection;
    return fieldKey(a, topology).localeCompare(fieldKey(b, topology));
  })[0];
}

/** The first field of each of a line's `count` adjacent lanes: its own, then one side's and the other's in turn. */
function lineLanes({topology, direction, firstField, originVertex, count}) {
  const diagonal = (topology === GRID_TOPOLOGIES.SQUARE) && Boolean(direction.x && direction.y);
  const lanes = diagonal ? Math.round(count * Math.SQRT2) : count;
  if ( lanes === 1 ) return [firstField];
  // A lane beside a diagonal, or beside a hex line, lies a step ahead too: taken back every second one.
  const skewed = diagonal || (topology === GRID_TOPOLOGIES.HEX);
  const beside = new Set((originVertex.incidentFields ?? []).map(field => fieldKey(field, topology)));
  const lane = (side, step) => {
    const start = offsetGridField(firstField, multiplyDirection(side, step), topology);
    return skewed ? offsetGridField(start, multiplyDirection(direction, -Math.floor(step / 2)), topology) : start;
  };
  const touches = side => Number(beside.has(fieldKey(lane(side, 1), topology)));
  const sides = (diagonal ? [{x: direction.x, y: 0}, {x: 0, y: direction.y}] : lateralDirections(direction, topology))
    .sort((a, b) => touches(b) - touches(a));
  return Array.from({length: lanes}, (_, index) => (index ? lane(sides[(index - 1) % 2], Math.ceil(index / 2)) : firstField));
}

function coneLayerFields(center, direction, layer, topology) {
  if ( layer === 0 ) return [center];
  const sideDirections = lateralDirections(direction, topology);
  const fields = [center];
  for ( let distance = 1; distance <= layer; distance++ ) {
    for ( const side of sideDirections ) fields.push(offsetGridField(center, multiplyDirection(side, distance), topology));
  }
  return fields;
}

function lateralDirections(direction, topology) {
  const directions = getGridDirections(topology, {includeDiagonals: topology === GRID_TOPOLOGIES.SQUARE});
  const forwardKey = directionKey(normalizeDirection(direction, topology), topology);
  const reverseKey = directionKey(multiplyDirection(direction, -1), topology);
  if ( topology === GRID_TOPOLOGIES.SQUARE ) {
    const forward = normalizeDirection(direction, topology);
    return [
      {x: -forward.y, y: forward.x},
      {x: forward.y, y: -forward.x}
    ].filter(side => !isZeroDirection(side, topology));
  }
  const index = directions.findIndex(candidate => directionKey(candidate, topology) === forwardKey);
  if ( index >= 0 ) return [
    directions[(index + 1) % directions.length],
    directions[(index + directions.length - 1) % directions.length]
  ];
  return directions.filter(candidate => {
    const key = directionKey(candidate, topology);
    return key !== forwardKey && key !== reverseKey && dotDirection(candidate, direction, topology) >= 0;
  }).slice(0, 2);
}

function nearestDirection(vector, topology) {
  const normalizedTopology = normalizeTopology(topology);
  if ( isZeroDirection(vector, normalizedTopology) ) {
    return {ok: false, code: TACTICAL_AREA_CODES.INVALID_DIRECTION, reason: "direction must not be zero"};
  }
  const directions = getGridDirections(normalizedTopology, {includeDiagonals: normalizedTopology === GRID_TOPOLOGIES.SQUARE});
  // The grid direction nearest the aim by angle on the canvas, so a click a little off an axis keeps that axis.
  const aim = canvasVector(vector, normalizedTopology);
  const cosine = candidate => {
    const along = canvasVector(candidate, normalizedTopology);
    return ((along.x * aim.x) + (along.y * aim.y)) / Math.hypot(along.x, along.y);
  };
  const best = [...directions].sort((a, b) => {
    const projection = cosine(b) - cosine(a);
    if ( Math.abs(projection) > 1e-9 ) return projection;
    return directionKey(a, normalizedTopology).localeCompare(directionKey(b, normalizedTopology));
  })[0];
  return {ok: true, code: TACTICAL_AREA_CODES.OK, direction: normalizeDirection(best, normalizedTopology)};
}

// Axial hex to Euclidean (pointy layout; a flat layout is the same lattice rotated, so angles between vectors agree).
function canvasVector(vector, topology) {
  if ( topology !== GRID_TOPOLOGIES.HEX ) return {x: Number(vector.x ?? 0), y: Number(vector.y ?? 0)};
  const q = Number(vector.q ?? 0);
  const r = Number(vector.r ?? 0);
  return {x: q + (r / 2), y: r * Math.sqrt(3) / 2};
}

function hexVertexVector(originVertex, directionVertex) {
  const origin = vertexCentroid(originVertex, GRID_TOPOLOGIES.HEX);
  const target = vertexCentroid(directionVertex, GRID_TOPOLOGIES.HEX);
  return {q: target.q - origin.q, r: target.r - origin.r};
}

function vertexCentroid(vertex, topology) {
  const fields = vertex.incidentFields ?? [];
  const total = fields.reduce((sum, field) => {
    const normalized = normalizeGridField(field, topology);
    if ( topology === GRID_TOPOLOGIES.HEX ) return {q: sum.q + normalized.q, r: sum.r + normalized.r};
    return {x: sum.x + normalized.x, y: sum.y + normalized.y};
  }, topology === GRID_TOPOLOGIES.HEX ? {q: 0, r: 0} : {x: 0, y: 0});
  const divisor = Math.max(fields.length, 1);
  return topology === GRID_TOPOLOGIES.HEX
    ? {q: total.q / divisor, r: total.r / divisor}
    : {x: total.x / divisor, y: total.y / divisor};
}

function projectField(field, direction, topology) {
  return dotDirection(field, direction, topology);
}

function dotDirection(a, b, topology) {
  if ( topology === GRID_TOPOLOGIES.HEX ) return Number(a.q ?? 0) * Number(b.q ?? 0) + Number(a.r ?? 0) * Number(b.r ?? 0);
  return Number(a.x ?? 0) * Number(b.x ?? 0) + Number(a.y ?? 0) * Number(b.y ?? 0);
}

function directionKey(direction, topology) {
  const normalized = normalizeDirection(direction, topology);
  return topology === GRID_TOPOLOGIES.HEX ? `${normalized.q},${normalized.r}` : `${normalized.x},${normalized.y}`;
}

function normalizeDirection(direction, topology) {
  if ( topology === GRID_TOPOLOGIES.HEX ) {
    const q = Math.sign(Number(direction.q ?? direction.x ?? 0));
    const r = Math.sign(Number(direction.r ?? direction.y ?? 0));
    const directions = getGridDirections(GRID_TOPOLOGIES.HEX);
    const exact = directions.find(candidate => candidate.q === q && candidate.r === r);
    return exact ? {q: exact.q, r: exact.r} : {q, r};
  }
  return {x: Math.sign(Number(direction.x ?? direction.q ?? 0)), y: Math.sign(Number(direction.y ?? direction.r ?? 0))};
}

function multiplyDirection(direction, amount) {
  if ( "q" in direction || "r" in direction ) return {q: Number(direction.q ?? 0) * amount, r: Number(direction.r ?? 0) * amount};
  return {x: Number(direction.x ?? 0) * amount, y: Number(direction.y ?? 0) * amount};
}

function isZeroDirection(direction, topology) {
  if ( topology === GRID_TOPOLOGIES.HEX ) return !(Number(direction.q ?? 0) || Number(direction.r ?? 0));
  return !(Number(direction.x ?? 0) || Number(direction.y ?? 0));
}

function vertexDistance(originVertex, directionVertex, topology) {
  const origin = vertexCentroid(originVertex, topology);
  const target = vertexCentroid(directionVertex, topology);
  if ( topology === GRID_TOPOLOGIES.HEX ) return Math.max(1, fieldDistance(roundAxial(origin), roundAxial(target), topology));
  return Math.max(1, Math.max(Math.abs(Math.round(target.x - origin.x)), Math.abs(Math.round(target.y - origin.y))));
}

function roundAxial({q, r}) {
  let x = q;
  let z = r;
  let y = -x - z;
  let rx = Math.round(x);
  let ry = Math.round(y);
  let rz = Math.round(z);
  const xDiff = Math.abs(rx - x);
  const yDiff = Math.abs(ry - y);
  const zDiff = Math.abs(rz - z);
  if ( xDiff > yDiff && xDiff > zDiff ) rx = -ry - rz;
  else if ( yDiff > zDiff ) ry = -rx - rz;
  else rz = -rx - ry;
  return {q: rx, r: rz};
}

function distanceToLayers(distance, gridDistance) {
  return Math.max(Math.floor((Number(distance) || 0) / Math.max(Number(gridDistance) || 1, 1)), 0);
}

function failedFootprint(code, reason=null) {
  return {ok: false, code, reason, footprint: null};
}

function normalizeTopology(topology) {
  return String(topology ?? GRID_TOPOLOGIES.SQUARE).toLowerCase();
}

function clonePlain(value) {
  return JSON.parse(JSON.stringify(value));
}
