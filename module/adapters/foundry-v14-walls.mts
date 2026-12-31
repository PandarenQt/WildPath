/**
 * Walls on any Scene, not only the one the canvas shows. On the rendered Scene, Foundry's own polygon backends decide
 * (thresholds, levels), but for the edges of light and darkness sources: magical Darkness is no wall, and what it hides
 * is judged apart (foundry-v14-senses.mts). On any other, the Scene's wall documents do, as Foundry reads them: a one-way
 * wall only from its side, an open door not at all, Limited walls only two at once (sight and light).
 * shortcut: off the rendered Scene a Proximity or Distance wall blocks at any distance; upgrade if a threshold matters.
 *
 * It also derives Wall documents from an area's fields (areas.md "Walls from an area"): `cellPolygons` and
 * `outlineWallData` raise walls on its outline, and `segmentOutside` clips a wall to what lies outside its cells (an area
 * that opens the walls under it).
 */
import {gridFieldToFoundryOffset} from "./foundry-v14-tactical-grid-adapter.mjs";

type Data = Record<string, unknown>;
export interface Point {x: number; y: number}
export interface CollisionOptions {type?: "move" | "sight" | "light" | "sound"; mode?: string; level?: unknown}
export type Collides = (origin: Point, destination: Point, options?: CollisionOptions) => unknown;
interface WallLike {c?: number[]; move?: number; sight?: number; light?: number; sound?: number; dir?: number; door?: number; ds?: number;
  levels?: Iterable<string> | null}
interface SceneLike {walls?: Iterable<WallLike> | null; levels?: {get?(id: string): unknown} | null}
interface LevelToken {level?: string | null; _source?: {level?: string | null}}

const NONE = 0;
const LIMITED = 10;
const OPEN = 1;

/** Which side of the wall `point` is on, as Foundry's `Edge#orientPoint`: 0 on its line, 1 left, 2 right. */
function sideOf([ax, ay, bx, by]: number[], point: Point) {
  const orientation = ((ay! - point.y) * (bx! - point.x)) - ((ax! - point.x) * (by! - point.y));
  return orientation === 0 ? 0 : (orientation < 0 ? 1 : 2);
}

/** Whether the segment from `origin` to `destination` crosses the wall (touching it at the far end counts). */
function crosses([ax, ay, bx, by]: number[], origin: Point, destination: Point) {
  const rx = destination.x - origin.x;
  const ry = destination.y - origin.y;
  const sx = bx! - ax!;
  const sy = by! - ay!;
  const denominator = (rx * sy) - (ry * sx);
  if ( denominator === 0 ) return false;
  const t = (((ax! - origin.x) * sy) - ((ay! - origin.y) * sx)) / denominator;
  const u = (((ax! - origin.x) * ry) - ((ay! - origin.y) * rx)) / denominator;
  return (t > 0) && (t <= 1) && (u >= 0) && (u <= 1);
}

/** Whether `scene`'s wall documents stop a line of `type` from `origin` to `destination`. */
export function wallsBlock(scene: SceneLike | null | undefined, origin: Point, destination: Point,
  {type="move", level=null}: CollisionOptions = {}) {
  let limited = 0;
  for ( const wall of scene?.walls ?? [] ) {
    const sense = Number(wall[type] ?? NONE);
    if ( (sense === NONE) || !Array.isArray(wall.c) || (wall.c.length < 4) ) continue;
    if ( Number(wall.door) && (Number(wall.ds) === OPEN) ) continue;
    const levels = wall.levels ? [...wall.levels] : [];
    if ( level && levels.length && !levels.includes(String((level as {id?: string}).id ?? level)) ) continue;
    const side = sideOf(wall.c, origin);
    if ( !side ) continue;
    // A one-way wall ignores a line from the side it faces away from (Foundry's ClockwiseSweepPolygon, normal mode).
    if ( Number(wall.dir) && (side === Number(wall.dir)) ) continue;
    if ( !crosses(wall.c, origin, destination) ) continue;
    if ( (sense === LIMITED) && (type !== "move") ) {
      if ( ++limited >= 2 ) return true;
      continue;
    }
    return true;
  }
  return false;
}

/**
 * The wall test for lines on `scene`: Foundry's own while the canvas shows it, else its wall documents (`wallsBlock`).
 * `token`: walls are read on its Level unless a call names one; Foundry's own test would take the Level being viewed.
 */
export function sceneCollision(scene: SceneLike | null | undefined,
  {token=null, canvas=(globalThis as {canvas?: {scene?: unknown}}).canvas,
    backends=(globalThis as {CONFIG?: {Canvas?: {polygonBackends?: Record<string, {testCollision?: Collides}>}}}).CONFIG?.Canvas?.polygonBackends}:
  {token?: LevelToken | null; canvas?: {scene?: unknown} | undefined; backends?: Record<string, {testCollision?: Collides}> | undefined} = {}): Collides {
  return (origin, destination, given = {}) => {
    const level = given.level ?? scene?.levels?.get?.(String(token?._source?.level ?? token?.level ?? ""));
    const options = {...given, ...(level ? {level} : {})};
    const type = options.type ?? "move";
    const backend = (canvas?.scene === scene) ? backends?.[type] : null;
    if ( backend?.testCollision ) return backend.testCollision.call(backend, origin, destination,
      {mode: "any", edgeTypes: {source: false}, ...options, type} as Data);
    return wallsBlock(scene, origin, destination, {...options, type});
  };
}

/** The senses a wall can stop, as a Wall document's fields: an area's `persistence.blocks` lists some of them. */
export type WallSense = "move" | "sight" | "light" | "sound";
interface WallConstants {EDGE_SENSE_TYPES?: {NONE: number; NORMAL: number}; WALL_MOVEMENT_TYPES?: {NONE: number; NORMAL: number};
  EDGE_DIRECTIONS?: {BOTH: number}}
const toOffset = gridFieldToFoundryOffset as unknown as (field: unknown, options: {grid: unknown}) => {offset?: unknown};

/** The corners of each of `fields`' cells in pixels, in the perimeter order Foundry's `grid.getVertices` gives them. */
export function cellPolygons(scene: {grid: {getVertices(offset: unknown): Point[]}}, fields: readonly unknown[]): Point[][] {
  return fields.flatMap(field => {
    const offset = toOffset(field, {grid: scene.grid}).offset;
    return offset ? [scene.grid.getVertices(offset)] : [];
  });
}

/**
 * The edges of `polygons` that no two of them share: the outline of the cells they make up, as `c` (whole pixels, as a
 * Wall's `c` must be), each with the center of the cell it bounds (`inside`), so its side is known. Each keeps its own
 * cell's winding, so a square grid's outline is bastion-map's.
 */
export function outline(polygons: readonly Point[][]) {
  const edges = new Map<string, {c: number[]; count: number; inside: Point}>();
  for ( const polygon of polygons ) polygon.forEach((point, index) => {
    const next = polygon[(index + 1) % polygon.length]!;
    const c = [point.x, point.y, next.x, next.y].map(Math.round);
    const key = [`${c[0]},${c[1]}`, `${c[2]},${c[3]}`].sort().join(";");
    const entry = edges.get(key);
    if ( entry ) entry.count++;
    else edges.set(key, {c, count: 1, inside: {x: polygon.reduce((sum, corner) => sum + corner.x, 0) / polygon.length,
      y: polygon.reduce((sum, corner) => sum + corner.y, 0) / polygon.length}});
  });
  return [...edges.values()].filter(entry => entry.count === 1);
}

/**
 * A Wall document's four senses, stopping those `blocks` lists and nothing else (CONST's NORMAL and NONE): with none
 * listed, a wall that stops nothing, as an opened wall is hidden.
 */
export function wallSenses(blocks: readonly string[]) {
  const sense = (globalThis as {CONST?: WallConstants}).CONST?.EDGE_SENSE_TYPES ?? {NONE, NORMAL: 20};
  const movement = (globalThis as {CONST?: WallConstants}).CONST?.WALL_MOVEMENT_TYPES ?? {NONE, NORMAL: 20};
  const stops = (name: WallSense, types: {NONE: number; NORMAL: number}) => (blocks.includes(name) ? types.NORMAL : types.NONE);
  return {move: stops("move", movement), sight: stops("sight", sense), light: stops("light", sense), sound: stops("sound", sense)};
}

/**
 * One two-way Wall document's data for each edge (outlineWallData's movement walls, and its sight ones before they are turned out), stopping the senses `blocks` lists and nothing else: a WallDocument
 * starts every sense at NORMAL, so an unlisted one is written NONE. On the caster's Level (`level`) when it has one.
 */
export function areaWallData(edges: readonly number[][], {blocks, level=null, flags={}}: {blocks: readonly string[];
  level?: string | null; flags?: Data}) {
  const direction = (globalThis as {CONST?: WallConstants}).CONST?.EDGE_DIRECTIONS?.BOTH ?? 0;
  return edges.map(c => ({c: [...c], ...wallSenses(blocks), dir: direction, ...(level ? {levels: [level]} : {}), flags}));
}

/**
 * The walls of an area, or of one of its object sections (`persistence.sections`), on the outline of its cells, up to two
 * documents per edge: `move`, when listed, two-way, so nothing enters or crosses it; every other listed sense one-way,
 * facing out (`dir` the side away from its cell), so a line from outside passes the near edge and stops at the far one. The
 * area itself is then seen (Foundry shows players its Region only where they have vision), as is a section's Token,
 * attacked without cover, and nothing behind it is.
 */
export function outlineWallData(polygons: readonly Point[][], {blocks, level=null, flags={}}: {blocks: readonly string[];
  level?: string | null; flags?: Data}) {
  const directions = (globalThis as {CONST?: {EDGE_DIRECTIONS?: {LEFT: number; RIGHT: number}}}).CONST?.EDGE_DIRECTIONS ?? {LEFT: 1, RIGHT: 2};
  const senses = blocks.filter(sense => sense !== "move");
  const edges = outline(polygons);
  return [...(blocks.includes("move") ? areaWallData(edges.map(edge => edge.c), {blocks: ["move"], level, flags}) : []),
    ...(senses.length ? edges.map(({c, inside}) => ({...areaWallData([c], {blocks: senses, level, flags})[0]!,
      dir: (sideOf(c, inside) === directions.LEFT) ? directions.RIGHT : directions.LEFT})) : [])];
}

/**
 * The part of the segment from `t` = enter to exit that lies strictly inside the convex `polygon` (Cyrus-Beck), or null:
 * a segment only touching it, or running along its edge, is outside.
 */
function clipInside(polygon: readonly Point[], [ax, ay, bx, by]: number[]): [number, number] | null {
  const [dx, dy] = [bx! - ax!, by! - ay!];
  const winding = Math.sign(polygon.reduce((sum, point, index) => {
    const next = polygon[(index + 1) % polygon.length]!;
    return sum + ((point.x * next.y) - (next.x * point.y));
  }, 0));
  let [enter, exit] = [0, 1];
  for ( const [index, point] of polygon.entries() ) {
    const next = polygon[(index + 1) % polygon.length]!;
    const [ex, ey] = [next.x - point.x, next.y - point.y];
    // How far inside this edge the segment's start is, and how fast that changes along it (positive is inward).
    const start = winding * ((ex * (ay! - point.y)) - (ey * (ax! - point.x)));
    const rate = winding * ((ex * dy) - (ey * dx));
    if ( rate === 0 ) {
      if ( start <= 0 ) return null;
      continue;
    }
    if ( rate > 0 ) enter = Math.max(enter, -start / rate);
    else exit = Math.min(exit, -start / rate);
  }
  return (exit - enter) > 1e-9 ? [enter, exit] : null;
}

/** The spans (`t` from enter to exit) of the segment `c` strictly inside one of `polygons`. */
function spansInside(c: number[], polygons: readonly Point[][]): Array<[number, number]> {
  const [ax, ay, bx, by] = c as [number, number, number, number];
  return polygons.filter(polygon => {
    const xs = polygon.map(point => point.x);
    const ys = polygon.map(point => point.y);
    return (Math.max(ax, bx) > Math.min(...xs)) && (Math.min(ax, bx) < Math.max(...xs))
      && (Math.max(ay, by) > Math.min(...ys)) && (Math.min(ay, by) < Math.max(...ys));
  }).flatMap(polygon => {
    const span = clipInside(polygon, c);
    return span ? [span] : [];
  });
}

/**
 * The pieces of the wall `c` outside every one of `polygons` (convex cells), whole pixels: `[c]` itself, unchanged, when
 * no cell cuts it, so that is the test for whether it crosses them; none when they cover it. A wall drawn on a grid line
 * (as walls snap) lies on the cells' edges, which one cell alone never counts: it is inside where the cells are on both
 * sides of it, so each side is clipped half a pixel off it and only what is inside on both is cut (along the cells'
 * outline, one side only: outside).
 */
export function segmentOutside(c: number[], polygons: readonly Point[][]): number[][] {
  const [ax, ay, bx, by] = c as [number, number, number, number];
  const length = Math.hypot(bx - ax, by - ay) || 1;
  const [nx, ny] = [-(by - ay) / length / 2, (bx - ax) / length / 2];
  const right = spansInside([ax - nx, ay - ny, bx - nx, by - ny], polygons);
  const inside = spansInside([ax + nx, ay + ny, bx + nx, by + ny], polygons)
    .flatMap(([enter, exit]) => right.map(([from, to]): [number, number] => [Math.max(enter, from), Math.min(exit, to)]))
    .filter(([enter, exit]) => (exit - enter) > 1e-9).sort((a, b) => a[0] - b[0]);
  if ( !inside.length ) return [c];
  const spans: Array<[number, number]> = [];
  let from = 0;
  for ( const [enter, exit] of inside ) {
    if ( enter > from ) spans.push([from, enter]);
    from = Math.max(from, exit);
  }
  if ( from < 1 ) spans.push([from, 1]);
  return spans.map(([start, end]) => [ax + ((bx - ax) * start), ay + ((by - ay) * start), ax + ((bx - ax) * end), ay + ((by - ay) * end)]
    .map(Math.round)).filter(([x0, y0, x1, y1]) => (x0 !== x1) || (y0 !== y1));
}
