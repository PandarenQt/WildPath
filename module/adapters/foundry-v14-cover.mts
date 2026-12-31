import {sceneCollision, wallsBlock} from "./foundry-v14-walls.mjs";
import {conditionsFrom} from "../helpers/effect-sources.mjs";
import {spacesOf, standingAt} from "./foundry-v14-tactical-grid-adapter.mjs";
import {deadCreature, liesOnCreature, mountOf, planeOf} from "./foundry-v14-creature-tokens.mjs";

/**
 * Cover (2024; worked out as the DMG does on a grid). From the corner of the attacker's space that sees the target
 * best (or from an area's point of origin), lines run to every corner of one of the spaces the target occupies; the
 * share a wall or floor that blocks sight cuts gives its cover: none, Half (at most half), Three-Quarters (more), or Total (every
 * line). A creature in the way gives at least Half. Half is +2 to AC and Dexterity saves, Three-Quarters +5; a target
 * behind Total Cover can't be targeted directly (an area's Total Cover keeps it out of the area).
 */

type Data = Record<string, unknown>;
export type CoverDegree = "none" | "half" | "threeQuarters" | "total";
/** What each degree adds to AC and Dexterity (Agility) saves. */
export const COVER_BONUS: Readonly<Record<CoverDegree, number>> = Object.freeze({none: 0, half: 2, threeQuarters: 5, total: 0});

interface Point {x: number; y: number; elevation?: number}
/** A corner of a creature's space, with the heights its body stands between. */
interface Corner extends Point {bottom?: number; top?: number}
interface Offset {i: number; j: number}
interface CoverToken {
  id: string; x?: number; y?: number; width?: number; height?: number; elevation?: number; depth?: number; level?: unknown; _source?: {level?: unknown}; actor?: {statuses?: Iterable<string> | null} | null;
  flags?: {wildpath?: {holds?: {tokenId?: string} | null}};
  getOccupiedGridSpaceOffsets?(position?: object): Offset[];
  parent?: CoverScene | null;
}
interface CoverScene {
  grid: {isGridless?: boolean; distance?: number; size?: number; getVertices(offset: Offset): Point[]; getCenterPoint?(offset: Offset): Point};
  tokens: Iterable<CoverToken>;
  levels?: {get?(id: string): unknown};
}
type Collides = (origin: Point, destination: Point, options: Data) => unknown;
const levelOf = (token: {level?: unknown; _source?: {level?: unknown}} | null) => token?._source?.level ?? token?.level ?? null;

/** Inset `point` toward `center` by a pixel, so a line along a wall's end or a grid edge is not counted as blocked. */
const inset = (point: Point, center: Point): Point => {
  const dx = center.x - point.x;
  const dy = center.y - point.y;
  const length = Math.hypot(dx, dy) || 1;
  return {x: point.x + (dx / length), y: point.y + (dy / length)};
};
const centerOf = (points: Point[]): Point => ({x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length});

/** The corners of the box `token` fills on a gridless Scene, its one space there. */
function boxCorners(token: CoverToken, size: number): Point[] {
  const {x, y} = standingAt(token);
  const [right, bottom] = [x + ((token.width ?? 1) * size), y + ((token.height ?? 1) * size)];
  return [{x, y}, {x: right, y}, {x: right, y: bottom}, {x, y: bottom}];
}

/** The corners of each space `token` occupies, each inset toward its space's center, at half its height (as Foundry's vision). */
function spaceCorners(token: CoverToken, scene: CoverScene): Corner[][] {
  const bottom = standingAt(token).elevation;
  const top = bottom + ((Number(token.depth) || 1) * (Number(scene.grid.distance) || 5));
  const elevation = (bottom + top) / 2;
  const spaces = scene.grid.isGridless ? [boxCorners(token, scene.grid.size ?? 100)]
    : spacesOf(token).map(offset => scene.grid.getVertices(offset));
  return spaces.map(corners => {
    const center = centerOf(corners);
    return corners.map(corner => ({...inset(corner, center), elevation, bottom, top}));
  });
}

/**
 * Whether the segment a-b passes through any of `spaces` (another creature's squares, as polygons) at that creature's height:
 * one upstairs, downstairs or flying overhead is not in the way. The line is as tall there as its two ends' bodies.
 */
function crosses(a: Corner, b: Corner, spaces: Corner[][]): boolean {
  const mix = (from=0, to=0, t: number) => from + ((to - from) * t);
  const segments = (polygon: Corner[]) => polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]!] as const);
  const intersects = (p: Corner, q: Corner, r: Corner, s: Corner) => {
    const d = (q.x - p.x) * (s.y - r.y) - (q.y - p.y) * (s.x - r.x);
    if ( !d ) return false;
    const t = ((r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x)) / d;
    const u = ((r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x)) / d;
    return (t > 0) && (t < 1) && (u >= 0) && (u <= 1)
      && (r.bottom! < mix(p.top, q.top, t)) && (r.top! > mix(p.bottom, q.bottom, t));
  };
  return spaces.some(polygon => segments(polygon).some(([r, s]) => intersects(a, b, r, s)));
}

/**
 * The cover `target` has from `source` (a Token, its corners) or from `origin` (an area's point of origin; `tokenId`: the
 * Token it is the centre of, a summon carrying the area; `elevation` and `level`: its height and Level, for the floors
 * between), on its Scene. `collides` tests a line against what blocks sight (foundrySightCollision): walls on the target's
 * Level, floors on the `levels` of both ends.
 */
export function coverBetween({source = null, origin = null, target, collides}: {source?: CoverToken | null;
  origin?: (Point & {tokenId?: string | null; level?: unknown}) | null; target: CoverToken; collides: Collides}): CoverDegree {
  const scene = target.parent;
  if ( !scene ) return "none";
  const level = scene.levels?.get?.(String(levelOf(target) ?? ""));
  const levels = [...new Set([origin ? origin.level : levelOf(source), levelOf(target)])].filter(Boolean);
  const height = origin?.elevation ?? standingAt(target).elevation;
  const from: Corner[] = origin ? [{...origin, bottom: height, top: height}] : (source ? spaceCorners(source, scene).flat() : []);
  const spaces = spaceCorners(target, scene);
  if ( !from.length || !spaces.length ) return "none";
  const blocked = (a: Point, b: Point) => Boolean(collides(a, b, {type: "sight", mode: "any", levels, ...(level ? {level} : {})}));
  // A creature between them (not either of them, nor the one its origin is the centre of, nor one on another plane than
  // the target's) gives Half Cover. A hold's body lying on its creature (foundry-v14-holders, `holds`) is none, nor is
  // the creature it holds when that body is the target; nor a rider, nor either's own mount; nor the dead, who lie on the ground.
  const others = [...scene.tokens].filter(token => ![target.id, source?.id, origin?.tokenId, target.flags?.wildpath?.holds?.tokenId,
    mountOf(target)?.id, mountOf(source)?.id]
    .includes(token.id) && !liesOnCreature(token) && !deadCreature(token.actor) && (planeOf(token.actor) === planeOf(target.actor)))
    .flatMap(token => spaceCorners(token, scene));
  // The attacker picks its best corner, and the target space it sees best: one past every wall and creature is no cover,
  // so of two foes side by side the one diagonal to the attacker has none from the other.
  let share = Infinity;
  for ( const a of from ) {
    for ( const corners of spaces ) {
      const cut = corners.filter(corner => blocked(a, corner)).length / corners.length;
      if ( !cut && !corners.some(corner => crosses(a, corner, others)) ) return "none";
      share = Math.min(share, cut);
    }
  }
  return (share <= 0.5) ? "half" : (share < 1) ? "threeQuarters" : "total";
}

/** The degrees from least to most. */
export const COVER_ORDER: readonly CoverDegree[] = Object.freeze(["none", "half", "threeQuarters", "total"]);
const HELD: Readonly<Record<string, CoverDegree>> = Object.freeze({coverTotal: "total", coverThreeQuarters: "threeQuarters", coverHalf: "half"});
interface HoldingToken {actor?: {statuses?: {has?(status: string): boolean}} | null}

/**
 * The cover condition `target`'s creature holds wherever it stands (coverTotal, coverThreeQuarters, coverHalf: a swallowed
 * creature's Total Cover, an arrow slit the GM marks), the best one; "none" without one. One that `source` gave it is
 * none against `source` itself (the worm that swallowed it).
 */
export function heldCover(target: HoldingToken, source: HoldingToken | null = null): CoverDegree {
  const given: Data = source?.actor ? conditionsFrom(target.actor, source.actor) : {};
  const status = Object.keys(HELD).find(id => target.actor?.statuses?.has?.(id) && !given[id]);
  return status ? HELD[status]! : "none";
}

interface CurtainWall {move?: number; sight?: number; flags?: {wildpath?: {areaRegion?: string; section?: number; solid?: boolean}}}
interface WalledScene {walls?: Iterable<CurtainWall> | null}
/** Whether a wall is a curtain: one an area raised that stops sight but nobody's way (Wall of Fire), no object's section nor a solid area's. */
const isCurtain = (wall: CurtainWall) => Boolean(wall.flags?.wildpath?.areaRegion) && (wall.flags?.wildpath?.section === undefined)
  && !wall.flags?.wildpath?.solid && !Number(wall.move) && (Number(wall.sight) > 0);
const curtainsOf = (scene: unknown) => [...((scene as WalledScene | null | undefined)?.walls ?? [])].filter(isCurtain);

/**
 * What blocks sight between two points on `scene`, for `coverBetween`: a floor (foundryFloorCollision) or a wall, whether
 * or not the canvas shows the Scene (foundry-v14-walls.mts); null with no Scene. A curtain (isCurtain) hides but gives no
 * cover, so attacks and areas pass it (Q168); only `curtains: true` counts it (line of sight alone: a fear's source, Hide).
 * shortcut: while a curtain stands, the wall documents decide in place of the canvas, so a Proximity or Distance wall
 * blocks at any distance; upgrade if a threshold matters beside one.
 */
export function foundrySightCollision(scene: unknown, {curtains = false}: {curtains?: boolean} = {}): Collides | null {
  if ( !scene ) return null;
  const walls = [...((scene as WalledScene).walls ?? [])];
  const solid = curtains ? walls : walls.filter(wall => !isCurtain(wall));
  const collides: Collides = (solid.length === walls.length) ? sceneCollision(scene as never)
    : (a, b, options) => wallsBlock({walls: solid as never}, a, b, options);
  const floors = foundryFloorCollision(scene);
  return (a, b, {levels, ...options}) => floors?.(a, b, {levels}) || collides(a, b, {...options, type: "sight"});
}

/** Whether curtains (isCurtain), with any other wall beside them, hide `target` from `source`: every line between them crosses one. */
export function curtainBetween(source: unknown, target: unknown): boolean {
  const scene = (target as CoverToken | null)?.parent;
  if ( !source || !scene || !curtainsOf(scene).length ) return false;
  return coverBetween({source: source as CoverToken, target: target as CoverToken, collides: foundrySightCollision(scene, {curtains: true})!}) === "total";
}

/** Whether a floor lies between `source` and `target` (one upstairs from the other): every line between them crosses one. */
export function floorBetween(source: unknown, target: unknown): boolean {
  const [from, to] = [source as CoverToken, target as CoverToken];
  // On one height none can.
  if ( !to?.parent || !from || (standingAt(from).elevation === standingAt(to).elevation) ) return false;
  const floors = foundryFloorCollision(to.parent);
  return !!floors && (coverBetween({source: from, target: to, collides: floors}) === "total");
}

interface FloorScene {testSurfaceCollision?(origin: Point, destination: Point, options: Data): boolean}
/**
 * Whether a floor (a Region with Foundry's Define Surface behavior that blocks sight) on either of `levels`, the two
 * ends' own, lies between two points of different height; null where the Scene can't tell.
 */
export function foundryFloorCollision(scene: unknown): Collides | null {
  const surfaces = scene as FloorScene | null | undefined;
  if ( !surfaces?.testSurfaceCollision ) return null;
  return (a, b, {levels}) => (levels as unknown[]).some(level => surfaces.testSurfaceCollision!(a, b, {type: "sight", mode: "any", level}));
}
