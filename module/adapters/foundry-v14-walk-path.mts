/**
 * The way a creature would walk to bring another within `feet` of it, for click to attack (applications/click-attack.mts).
 * Only a preview: the walk itself goes through the staged movement authority like any other move. Walls are Foundry's own
 * answer for each step; terrain, creatures' spaces and what a creature may not walk toward are the authority's
 * (voluntaryMovementPolicies). A creature this user can't see is left out, so the way never bends around one and gives it away.
 * A forced turn (foundry-v14-forced-turns.mts) walks the same way to the best place in reach.
 */

import {fieldsToFeet, footprintDistance} from "../helpers/grid-footprints.mjs";
import {plannedStepFeet} from "../helpers/movement-paths.mjs";
import {findWalk} from "../helpers/walk-path.mjs";
import {voluntaryMovementPolicies} from "./foundry-v14-movement-adapter.mjs";
import {createFoundryV14TacticalGridAdapter} from "./foundry-v14-tactical-grid-adapter.mjs";

interface Point {x: number; y: number}
interface Offset {i: number; j: number}
interface WalkGrid {isGridless?: boolean; distance: number; getOffset(point: Point): Offset; getAdjacentOffsets(offset: Offset): Offset[];
  getCenterPoint(offset: Offset): Point; sizeX: number; sizeY: number}
interface WalkDocument {id: string; movementAction?: string; _source: Point & {elevation?: number}; hidden?: boolean;
  parent?: {grid: WalkGrid} | null; toObject(source: boolean): Record<string, unknown>;
  getCompleteMovementPath?(waypoints: object[]): Point[]}
export interface WalkToken {document: WalkDocument; visible?: boolean; getSnappedPosition(point: Point): Point;
  constrainMovementPath(waypoints: object[], options: object): [unknown[], boolean]}
type Distance = (from: unknown, to: unknown) => number;
type Policy<Result> = ((step: object) => Result | null) | null;
interface Policies {transitionPolicy: Policy<{ok: boolean}>; occupancyPolicy: Policy<{ok: boolean}>; stepCostPolicy: Policy<{amount: number}>}

/** How `token` steps among places by `action`: whether it may be at one (`free`), and what a step costs (null: it can't). */
function stepper(token: WalkToken, action=token.document.movementAction) {
  const {document} = token;
  const scene = document.parent!;
  const adapter = createFoundryV14TacticalGridAdapter({scene: scene as never});
  const footprintOf = (each: WalkDocument, source: object, {x, y}: Point) => (adapter.tokenToFootprint(each as never,
    {position: {...source, x, y}}) as {footprint?: unknown}).footprint ?? null;
  const key = ({x, y}: Point) => `${Math.round(x)},${Math.round(y)}`;
  // Each place is asked for many times over: its document is read once, and each footprint worked out once.
  const own = document.toObject(true);
  const footprints = new Map<string, unknown>();
  const footprintAt = (point: Point) => {
    const at = key(point);
    if ( !footprints.has(at) ) footprints.set(at, footprintOf(document, own, point));
    return footprints.get(at);
  };
  const waypoint = (point: Point) => ({...point, ...(action ? {action} : {})});
  const {transitionPolicy, occupancyPolicy, stepCostPolicy} = (voluntaryMovementPolicies as unknown as
    (token: unknown, options: object) => Policies)(document, {elevation: document._source.elevation,
    seen: (other: {hidden?: boolean; object?: {visible?: boolean} | null}) => !other.hidden && (other.object?.visible !== false)});
  // A step between, and the last one, which may not end in anyone's space: the policy tells them by their place in the path.
  const free = (point: Point, last: boolean) => occupancyPolicy?.({footprint: footprintAt(point), stepIndex: 1,
    path: {anchors: last ? [0, 1] : [0, 1, 2]}})?.ok !== false;
  const stepCost = (from: Point, to: Point) => {
    if ( !free(to, false) || token.constrainMovementPath([waypoint(from), waypoint(to)], {preview: true})[1] ) return null;
    const [fromFootprint, toFootprint] = [footprintAt(from), footprintAt(to)] as ({anchor: object; topology: string} | null)[];
    const defaultAmount = (fromFootprint && toFootprint)
      ? plannedStepFeet(fromFootprint.anchor, toFootprint.anchor, toFootprint.topology, scene.grid) : scene.grid.distance;
    const step = {fromFootprint, toFootprint, movementKind: "voluntary",
      movementMode: action ?? "walk", transitionIndex: 0, defaultAmount, path: {anchors: [0, 1, 2]}};
    return (transitionPolicy?.(step)?.ok === false) ? null : (stepCostPolicy?.(step)?.amount ?? defaultAmount);
  };
  return {key, footprintOf, footprintAt, free, stepCost};
}

/**
 * What stops `token` on the straight way to a place by `action` (a jump): `blocked` by a wall, a creature it can't pass or an
 * edge it may not cross, or a place `taken` by a creature it sees; null when nothing does. The spaces between are Foundry's
 * own (`getCompleteMovementPath`), which the authority judges. Without a grid only walls are asked.
 */
export function straightWay(token: WalkToken, action: string): (to: Point) => "blocked" | "taken" | null {
  const {document} = token;
  const start = {x: document._source.x, y: document._source.y};
  const grid = document.parent?.grid;
  if ( !grid || grid.isGridless ) return to => (token.constrainMovementPath([{...start, action}, {...to, action}], {preview: true})[1] ? "blocked" : null);
  const {free, stepCost} = stepper(token, action);
  return to => {
    if ( !free(to, true) ) return "taken";
    let from = start;
    for ( const {x, y} of document.getCompleteMovementPath!([{...start, action}, {...to, action}]).slice(1) ) {
      if ( stepCost(from, {x, y}) === null ) return "blocked";
      from = {x, y};
    }
    return null;
  };
}

/**
 * How `token` walks among places: how far each is from the nearest of `targets` (null: none can be measured), whether it may
 * end there, and the way to the first that `arrives`, at most `most` feet. Null without a grid.
 */
function walker(token: WalkToken, targets: readonly {document: WalkDocument}[], most: number) {
  const {document} = token;
  const scene = document.parent;
  if ( !scene || scene.grid.isGridless || !(most > 0) ) return null;
  const {grid} = scene;
  const start = {x: document._source.x, y: document._source.y};
  const {key, footprintOf, footprintAt, free, stepCost} = stepper(token);
  const goals = targets.map(({document: target}) => footprintOf(target, target.toObject(true), target._source)).filter(Boolean);
  if ( !goals.length ) return null;
  const goalAt = targets[0]!.document._source;
  const distances = new Map<string, number>();
  const distance = (point: Point) => {
    const known = distances.get(key(point));
    if ( known !== undefined ) return known;
    const footprint = footprintAt(point);
    const value = footprint ? Math.min(...goals.map(goal => fieldsToFeet((footprintDistance as Distance)(footprint, goal), grid.distance))) : Infinity;
    distances.set(key(point), value);
    return value;
  };
  const way = (arrives: (point: Point) => boolean, toGo: (point: Point) => number, tries = 800) => findWalk<Point>({start, key, most, tries,
    neighbours: point => {
      const offset = grid.getOffset({x: point.x + (grid.sizeX / 2), y: point.y + (grid.sizeY / 2)});
      const centre = grid.getCenterPoint(offset);
      return grid.getAdjacentOffsets(offset).map(next => {
        const to = grid.getCenterPoint(next);
        return token.getSnappedPosition({x: point.x + to.x - centre.x, y: point.y + to.y - centre.y});
      });
    },
    stepCost,
    arrives, toGo, tie: point => Math.hypot(point.x - goalAt.x, point.y - goalAt.y)});
  return {start, key, distance, mayEnd: (point: Point) => free(point, true), way};
}

/** `clear`: whether the attack can be made from a place at all (no Total Cover between them there). */
export function walkWithin({token, target, feet, most, clear=() => true}: {token: WalkToken; target: WalkToken; feet: number; most: number;
  clear?: (point: Point) => boolean}):
  {points: Point[]; cost: number} | null {
  const on = walker(token, [target], most);
  const found = on?.way(point => (on.distance(point) <= feet) && on.mayEnd(point) && clear(point), point => Math.max(on.distance(point) - feet, 0));
  return found ? {points: found.places, cost: found.cost} : null;
}

/**
 * The way to the place in reach with the lowest `value` of its distance from the nearest of `targets` and of itself (the cheapest of equals);
 * null when it stands as well as anywhere it could go.
 */
export function walkBest({token, targets, value, most}: {token: WalkToken; targets: readonly {document: WalkDocument}[];
  value: (distance: number, point: Point) => number; most: number}): Point[] | null {
  const on = walker(token, targets, most);
  if ( !on ) return null;
  let least = value(on.distance(on.start), on.start);
  let best: string | null = null;
  // Every place is looked at, the cheapest first; then the way to the best one is walked.
  // shortcut: 2500 places reach 120 feet each way over open ground (a horse's Dash); a faster creature goes that far.
  const tries = 2500;
  on.way(point => {
    const each = value(on.distance(point), point);
    if ( (each < least) && on.mayEnd(point) ) [least, best] = [each, on.key(point)];
    return false;
  }, () => 0, tries);
  return best ? on.way(point => on.key(point) === best, () => 0, tries)?.places ?? null : null;
}
