import {
  GRID_TOPOLOGIES,
  expandFootprint,
  fieldDistance,
  fieldKey,
  footprintDistance,
  getGridDirections,
  normalizeGridField,
  offsetGridField,
  sortGridFields
} from "./grid-footprints.mjs";
import {clonePlain} from "./values.mjs";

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

/* -------------------------------------------- */

export function createGridFootprint({
  topology=GRID_TOPOLOGIES.SQUARE,
  fields=[],
  shape=null,
  origin=null,
  direction=null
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
    fieldKeys: normalizedFields.map(field => fieldKey(field, normalizedTopology))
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
  widthDistance=0
}={}) {
  const normalizedTopology = normalizeTopology(topology);
  const layers = distanceToLayers(radiusDistance, gridDistance);
  const center = normalizeGridField(origin, normalizedTopology);
  const source = {
    topology: normalizedTopology,
    fields: [center]
  };
  // At least its outer row: a size and inside flooring to one layer (15 and 10 feet on a 10-ft grid) would leave none.
  const inside = (Number(widthDistance) > 0)
    ? Math.min(distanceToLayers(radiusDistance - widthDistance, gridDistance), layers - 1) : -1;
  const fields = expandFootprint(source, layers, {includeOrigin: true})
    .filter(field => fieldDistance(center, field, normalizedTopology) > inside);
  return createGridFootprint({
    topology: normalizedTopology,
    fields,
    shape: AREA_SHAPES.RADIAL,
    origin: center
  });
}

/* -------------------------------------------- */

/**
 * A Cube, `side` fields across: on a square grid from its top-left field `corner`, on hexes around its `core`, one field
 * for an odd side, the three fields that share an intersection for an even one (hexCubeCoresAgainst gives such cores).
 * @param {{topology?: string, corner?: {x: number, y: number}, core?: {q: number, r: number}[], side: number}} options
 */
export function createCubeFootprint({topology=GRID_TOPOLOGIES.SQUARE, corner, core, side}={}) {
  if ( normalizeTopology(topology) === GRID_TOPOLOGIES.HEX ) {
    return createGridFootprint({topology, fields: expandFootprint({topology, fields: core}, hexCubeLayers(side), {includeOrigin: true}),
      shape: AREA_SHAPES.CUBE, origin: core[0]});
  }
  const fields = [];
  for ( let dx = 0; dx < side; dx++ ) for ( let dy = 0; dy < side; dy++ ) fields.push({x: Number(corner.x) + dx, y: Number(corner.y) + dy});
  return createGridFootprint({topology, fields, shape: AREA_SHAPES.CUBE, origin: corner});
}

/** The rows of hexes around a hex Cube's core. */
const hexCubeLayers = side => Math.floor((side - 1) / 2);

/**
 * A wall: the fields of a straight grid path from `start` toward `end`, at most `length` fields long
 * (Wall of Fire's 60 feet; a panel wall's panels, end to end), `thickness` fields thick (Tsunami's 50 feet: 10). A thick
 * wall grows across its main axis (the one it steps a field a time on) only, `floor((thickness - 1) / 2)` fields to one side
 * and the rest to the other, so its length stays its own.
 * shortcut: a diagonal wall grows along y, so it is about 0.7 of its thickness thick across, and a thick hex wall has slanted
 * ends; upgrade with a true normal.
 * @param {{topology?: string, start: object, end: object, length: number, thickness?: number}} options
 */
export function createWallFootprint({topology=GRID_TOPOLOGIES.SQUARE, start, end, length, thickness=1}={}) {
  if ( normalizeTopology(topology) === GRID_TOPOLOGIES.HEX ) {
    return createGridFootprint({topology, fields: hexWallFields({start, end, length, thickness}), shape: AREA_SHAPES.WALL, origin: start});
  }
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
  return createGridFootprint({topology, fields, shape: AREA_SHAPES.WALL, origin: start});
}

/** createWallFootprint's fields on hexes: on the axis of q, r and s it runs along most, each step is one field on. */
function hexWallFields({start, end, length, thickness}) {
  const from = hexAxes(start);
  const run = hexAxes(end).map((value, axis) => value - from[axis]);
  const steps = Math.max(...run.map(Math.abs));
  const main = run.findIndex(value => Math.abs(value) === steps);
  const other = (main + 1) % 3;
  const across = Math.max(1, Math.trunc(thickness) || 1);
  const fields = [];
  for ( let i = 0; i < (steps ? Math.max(1, length) : 1); i++ ) {
    for ( let j = -Math.floor((across - 1) / 2); j <= Math.ceil((across - 1) / 2); j++ ) {
      const at = [];
      at[main] = from[main] + (Math.sign(run[main]) * i);
      at[other] = Math.round(from[other] + ((run[other] / (steps || 1)) * i)) + j;
      at[3 - main - other] = -at[main] - at[other];
      // Never -0, which a compare of fields tells from 0.
      fields.push({q: at[0] || 0, r: at[1] || 0});
    }
  }
  return fields;
}

/** A hex field's three cube coordinates: q, r and s. */
const hexAxes = ({q, r}) => [Number(q), Number(r), -Number(q) - Number(r)];

/**
 * A wall's fields (createWallFootprint's), in order along it, split into sections of `perSection` fields (Wall of Ice's
 * 10-foot sections on a 5-foot grid: 2); the last may be shorter. A footprint's fields are sorted by their string keys
 * ("square:10,7" before "square:9,7"), so they are put in order again along the axis the wall steps one field a time on:
 * the one with equally many fields at each step, the longest of several. A section is `perSection` steps along it, every
 * field of each step, so a thick wall's sections cut across its whole thickness.
 * shortcut: the wall's start is not kept, so the short last section is at its high-coordinate end; keep the footprint's
 * origin if which end matters. A wall thicker than it is long is cut along its thickness; keep the wall's axis if one is.
 */
export function wallSections(fields, perSection) {
  const size = Math.max(1, Math.trunc(perSection) || 1);
  const axes = fields.map(field => (("q" in field) ? hexAxes(field) : [field.x, field.y]));
  const along = (axes[0] ?? []).map((_, axis) => [...new Set(axes.map(at => at[axis]))].sort((a, b) => a - b)
    .map(step => fields.filter((field, index) => axes[index][axis] === step)));
  const uneven = lanes => Number(lanes.some(lane => lane.length !== lanes[0].length));
  const [steps=[]] = along.sort((a, b) => (uneven(a) - uneven(b)) || (b.length - a.length));
  return Array.from({length: Math.ceil(steps.length / size)}, (_, index) => steps.slice(index * size, (index + 1) * size).flat());
}

/**
 * A ring's fields (createRadialFootprint's with a width), in order round its middle, split into sections of about
 * `perSection` fields of arc, `thickness` fields thick; as equal as they come, so none is a sliver.
 */
export function ringSections(fields, perSection, thickness=1) {
  const points = fields.map(field => (("q" in field) ? {x: field.q + (field.r / 2), y: field.r * Math.sqrt(3) / 2} : field));
  const middle = axis => points.reduce((sum, point) => sum + point[axis], 0) / (points.length || 1);
  const [x, y] = [middle("x"), middle("y")];
  const round = fields.map((field, index) => ({field, angle: Math.atan2(points[index].y - y, points[index].x - x)}))
    .sort((a, b) => a.angle - b.angle).map(({field}) => field);
  const count = Math.ceil(fields.length / (Math.max(1, Math.trunc(thickness) || 1) * Math.max(1, Math.trunc(perSection) || 1)));
  const cut = index => Math.round((index * round.length) / count);
  return Array.from({length: count}, (_, index) => round.slice(cut(index), cut(index + 1)));
}

/**
 * Whether `point` is on the same side of an area as `of` is (`other`: on the other), by points on the Scene, `area` the
 * centers of its fields: of a `ring`, inside or outside it; else of the line the area runs along (a wall's, thick or
 * slanted). A point the line runs through has no side: it is on neither, and an `of` with none has both.
 */
export function onSideOf({area, ring=false, of, other=false}, point) {
  const count = area.length || 1;
  const mean = {x: area.reduce((sum, at) => sum + at.x, 0) / count, y: area.reduce((sum, at) => sum + at.y, 0) / count};
  const from = at => ({x: at.x - mean.x, y: at.y - mean.y});
  const around = area.map(from);
  let sideOf;
  if ( ring ) sideOf = at => {
    // The ring's own field nearest its direction from the middle: nearer the middle than that one is inside.
    const {x, y} = from(at);
    const facing = field => ((field.x * x) + (field.y * y)) / (Math.hypot(field.x, field.y) || 1);
    const edge = around.reduce((best, field) => (facing(field) > facing(best)) ? field : best);
    return Math.hypot(x, y) < Math.hypot(edge.x, edge.y) ? 1 : -1;
  };
  else {
    const sum = pick => around.reduce((total, at) => total + pick(at), 0);
    const angle = Math.atan2(2 * sum(at => at.x * at.y), sum(at => (at.x * at.x) - (at.y * at.y))) / 2;
    sideOf = at => {
      const across = (Math.cos(angle) * from(at).y) - (Math.sin(angle) * from(at).x);
      return (Math.abs(across) < 1e-6) ? 0 : Math.sign(across);
    };
  }
  const [own, its] = [sideOf(of), sideOf(point)];
  return !own || (its === (other ? -own : own));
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

/**
 * Where a Cube originating from its caster may go on hexes: the core (createCubeFootprint) of each `side`-wide one touching
 * the caster's footprint without overlapping it.
 */
export function hexCubeCoresAgainst(footprintFields, side) {
  const topology = GRID_TOPOLOGIES.HEX;
  const source = {topology, fields: footprintFields};
  const away = hexCubeLayers(side) + 1;
  const [east, northeast, northwest] = getGridDirections(topology);
  const fields = expandFootprint(source, away + 1, {includeOrigin: true});
  // Each intersection is the corner above a field, or the one above and to its right.
  const cores = (side % 2) ? fields.map(field => [field]) : fields.flatMap(field => [[east, northeast], [northeast, northwest]]
    .map(pair => [field, ...pair.map(step => offsetGridField(field, step, topology))]));
  return cores.filter(core => footprintDistance(source, {topology, fields: core}) === away);
}

/* -------------------------------------------- */

/**
 * A line of fields from its origin vertex, its first field the one a cone there starts on. `widthDistance` (a 10-foot-wide
 * Line: Gust of Wind, an ancient dragon's breath) lays that many lanes side by side, the second on the vertex's other side,
 * so an even one is centred on it; a diagonal on a square grid takes about 1.4 times as many, each being narrower. Never on
 * its source's own fields: aimed back through a Large one it has a gap there, and ends where it would have.
 */
export function createLineFootprint({
  topology=GRID_TOPOLOGIES.SQUARE,
  originVertex,
  directionVertex=null,
  direction=null,
  rangeDistance=0,
  gridDistance=5,
  widthDistance=0,
  sourceFootprint=null
}={}) {
  const normalizedTopology = normalizeTopology(topology);
  const resolvedDirection = resolveTacticalDirection({
    topology: normalizedTopology,
    originVertex,
    directionVertex,
    direction
  });
  if ( !resolvedDirection.ok ) return resolvedDirection;

  const steps = distanceToLayers(rangeDistance, gridDistance);
  const firstField = selectFirstAreaField({
    topology: normalizedTopology,
    originVertex,
    sourceFootprint,
    direction: resolvedDirection.direction
  });
  const occupied = new Set((sourceFootprint?.fields ?? []).map(field => fieldKey(field, normalizedTopology)));
  const fields = lineLanes({topology: normalizedTopology, direction: resolvedDirection.direction, firstField, originVertex,
    count: Math.max(1, Math.round((Number(widthDistance) || 0) / (Number(gridDistance) || 5)))}).flatMap(start =>
    Array.from({length: steps}, (_, i) => offsetGridField(start, multiplyDirection(resolvedDirection.direction, i), normalizedTopology))
      .filter(field => !occupied.has(fieldKey(field, normalizedTopology))));

  return {
    ok: true,
    footprint: createGridFootprint({
      topology: normalizedTopology,
      fields,
      shape: AREA_SHAPES.LINE,
      origin: originVertex,
      direction: resolvedDirection.direction
    })
  };
}

/* -------------------------------------------- */

/**
 * A cone from its origin vertex: layer k has 2k + 1 fields, each k steps from its first field, so it is never longer than
 * its range and has no gaps (coneLayerFields). Never on its source's own fields.
 */
export function createConeFootprint({
  topology=GRID_TOPOLOGIES.SQUARE,
  originVertex,
  directionVertex=null,
  direction=null,
  rangeDistance=0,
  gridDistance=5,
  sourceFootprint=null
}={}) {
  const normalizedTopology = normalizeTopology(topology);
  const resolvedDirection = resolveTacticalDirection({
    topology: normalizedTopology,
    originVertex,
    directionVertex,
    direction
  });
  if ( !resolvedDirection.ok ) return resolvedDirection;

  const depth = distanceToLayers(rangeDistance, gridDistance);
  const firstField = selectFirstAreaField({
    topology: normalizedTopology,
    originVertex,
    sourceFootprint,
    direction: resolvedDirection.direction
  });
  const occupied = new Set((sourceFootprint?.fields ?? []).map(field => fieldKey(field, normalizedTopology)));
  const fields = [];
  for ( let layer = 0; layer < depth; layer++ ) {
    const center = offsetGridField(firstField, multiplyDirection(resolvedDirection.direction, layer), normalizedTopology);
    fields.push(...coneLayerFields(center, resolvedDirection.direction, layer, normalizedTopology));
  }

  return {
    ok: true,
    footprint: createGridFootprint({
      topology: normalizedTopology,
      fields: fields.filter(field => !occupied.has(fieldKey(field, normalizedTopology))),
      shape: AREA_SHAPES.CONE,
      origin: originVertex,
      direction: resolvedDirection.direction
    })
  };
}

/* -------------------------------------------- */

export function resolveTacticalDirection({topology=GRID_TOPOLOGIES.SQUARE, originVertex=null, directionVertex=null, direction=null}={}) {
  const normalizedTopology = normalizeTopology(topology);
  if ( direction ) {
    const normalized = normalizeDirection(direction, normalizedTopology);
    if ( isZeroDirection(normalized, normalizedTopology) ) {
      return {ok: false, reason: "direction must not be zero"};
    }
    return {ok: true, direction: normalized};
  }
  if ( !originVertex || !directionVertex ) {
    return {ok: false, reason: "direction vertex is required"};
  }
  if ( normalizedTopology === GRID_TOPOLOGIES.HEX ) {
    const vector = hexVertexVector(originVertex, directionVertex);
    return nearestDirection(vector, normalizedTopology);
  }
  return nearestDirection({x: Number(directionVertex.x) - Number(originVertex.x), y: Number(directionVertex.y) - Number(originVertex.y)},
    normalizedTopology);
}

/* -------------------------------------------- */

function selectFirstAreaField({topology, originVertex, sourceFootprint, direction}) {
  const incident = (originVertex.incidentFields ?? []).map(field => normalizeGridField(field, topology));
  const occupied = new Set((sourceFootprint?.fields ?? []).map(field => fieldKey(field, topology)));
  const outside = incident.filter(field => !occupied.has(fieldKey(field, topology)));
  const candidates = outside.length ? outside : incident;
  return candidates.sort((a, b) => {
    const projection = alongDirection(b, direction, topology) - alongDirection(a, direction, topology);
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

/**
 * A cone's layer: its center and `layer` fields to each side. Straight on squares it runs across the direction; on a
 * diagonal it bends back along the two axes, and on hexes along the two sides of a hexagon, so each field is `layer` steps out.
 */
function coneLayerFields(center, direction, layer, topology) {
  if ( layer === 0 ) return [center];
  const sideDirections = coneSides(direction, topology);
  const fields = [center];
  for ( let distance = 1; distance <= layer; distance++ ) {
    for ( const side of sideDirections ) fields.push(offsetGridField(center, multiplyDirection(side, distance), topology));
  }
  return fields;
}

/** The two directions a cone's layer runs from its center (coneLayerFields). */
function coneSides(direction, topology) {
  if ( topology === GRID_TOPOLOGIES.SQUARE ) return (direction.x && direction.y)
    ? [{x: -direction.x, y: 0}, {x: 0, y: -direction.y}] : lateralDirections(direction, topology);
  // The hex direction two around from its own on each side.
  return lateralDirections(direction, topology).map((side, index) => lateralDirections(side, topology)[index]);
}

/** The two directions beside a line's own, or across a straight cone's on squares (resolveTacticalDirection's). */
function lateralDirections(direction, topology) {
  if ( topology === GRID_TOPOLOGIES.SQUARE ) return [{x: -direction.y, y: direction.x}, {x: direction.y, y: -direction.x}];
  const directions = getGridDirections(topology);
  const index = directions.findIndex(({q, r}) => (q === direction.q) && (r === direction.r));
  return [directions[(index + 1) % directions.length], directions[(index + directions.length - 1) % directions.length]];
}

function nearestDirection(vector, topology) {
  const normalizedTopology = normalizeTopology(topology);
  if ( isZeroDirection(vector, normalizedTopology) ) {
    return {ok: false, reason: "direction must not be zero"};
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
  return {ok: true, direction: normalizeDirection(best, normalizedTopology)};
}

// Axial hex to Euclidean (pointy layout; a flat layout is the same lattice rotated, so angles between vectors agree).
function canvasVector(vector, topology) {
  if ( topology !== GRID_TOPOLOGIES.HEX ) return {x: Number(vector.x ?? 0), y: Number(vector.y ?? 0)};
  const q = Number(vector.q ?? 0);
  const r = Number(vector.r ?? 0);
  return {x: q + (r / 2), y: r * Math.sqrt(3) / 2};
}

function hexVertexVector(originVertex, directionVertex) {
  const origin = hexVertexCentroid(originVertex);
  const target = hexVertexCentroid(directionVertex);
  return {q: target.q - origin.q, r: target.r - origin.r};
}

function hexVertexCentroid(vertex) {
  const fields = (vertex.incidentFields ?? []).map(field => normalizeGridField(field, GRID_TOPOLOGIES.HEX));
  const mean = axis => fields.reduce((sum, field) => sum + field[axis], 0) / Math.max(fields.length, 1);
  return {q: mean("q"), r: mean("r")};
}

/** How far a field lies along a direction on the canvas; the hex axes lean together, so each adds half of the other. */
function alongDirection(a, b, topology) {
  if ( topology === GRID_TOPOLOGIES.HEX ) return (a.q * b.q) + (a.r * b.r) + (((a.q * b.r) + (a.r * b.q)) / 2);
  return (a.x * b.x) + (a.y * b.y);
}

function directionKey(direction, topology) {
  const normalized = normalizeDirection(direction, topology);
  return topology === GRID_TOPOLOGIES.HEX ? `${normalized.q},${normalized.r}` : `${normalized.x},${normalized.y}`;
}

function normalizeDirection(direction, topology) {
  if ( topology === GRID_TOPOLOGIES.HEX ) {
    return {q: Math.sign(Number(direction.q ?? direction.x ?? 0)), r: Math.sign(Number(direction.r ?? direction.y ?? 0))};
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

function distanceToLayers(distance, gridDistance) {
  return Math.max(Math.floor((Number(distance) || 0) / Math.max(Number(gridDistance) || 1, 1)), 0);
}

function normalizeTopology(topology) {
  return String(topology ?? GRID_TOPOLOGIES.SQUARE).toLowerCase();
}
