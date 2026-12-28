/**
 * The way a creature would walk to bring another within `feet` of it, for click to attack (applications/click-attack.mts).
 * Only a preview: the walk itself goes through the staged movement authority like any other move. Walls are Foundry's own
 * answer for each step; terrain, creatures' spaces and what a creature may not walk toward are the authority's
 * (voluntaryMovementPolicies). A creature this user can't see is left out, so the way never bends around one and gives it away.
 */

import {fieldsToFeet, footprintDistance} from "../helpers/grid-footprints.mjs";
import {findWalk} from "../helpers/walk-path.mjs";
import {voluntaryMovementPolicies} from "./foundry-v14-movement-adapter.mjs";
import {createFoundryV14TacticalGridAdapter} from "./foundry-v14-tactical-grid-adapter.mjs";

interface Point {x: number; y: number}
interface Offset {i: number; j: number}
interface WalkGrid {isGridless?: boolean; distance: number; getOffset(point: Point): Offset; getAdjacentOffsets(offset: Offset): Offset[];
  getCenterPoint(offset: Offset): Point; sizeX: number; sizeY: number}
interface WalkDocument {id: string; movementAction?: string; _source: Point & {elevation?: number}; hidden?: boolean;
  parent?: {grid: WalkGrid} | null; toObject(source: boolean): Record<string, unknown>}
export interface WalkToken {document: WalkDocument; visible?: boolean; getSnappedPosition(point: Point): Point;
  constrainMovementPath(waypoints: object[], options: object): [unknown[], boolean]}
type Distance = (from: unknown, to: unknown) => number;
type Policy<Result> = ((step: object) => Result | null) | null;
interface Policies {transitionPolicy: Policy<{ok: boolean}>; occupancyPolicy: Policy<{ok: boolean}>; stepCostPolicy: Policy<{amount: number}>}

/** `clear`: whether the attack can be made from a place at all (no Total Cover between them there). */
export function walkWithin({token, target, feet, most, clear=() => true}: {token: WalkToken; target: WalkToken; feet: number; most: number;
  clear?: (point: Point) => boolean}):
  {points: Point[]; cost: number} | null {
  const {document} = token;
  const scene = document.parent;
  if ( !scene || scene.grid.isGridless || !(most > 0) ) return null;
  const {grid} = scene;
  const adapter = createFoundryV14TacticalGridAdapter({scene: scene as never});
  const start = {x: document._source.x, y: document._source.y};
  const footprintAt = (each: WalkDocument, {x, y}: Point) => (adapter.tokenToFootprint(each as never,
    {position: {...each.toObject(true), x, y}}) as {footprint?: unknown}).footprint ?? null;
  const goal = footprintAt(target.document, target.document._source);
  if ( !goal ) return null;
  const distances = new Map<string, number>();
  const key = ({x, y}: Point) => `${Math.round(x)},${Math.round(y)}`;
  const distance = (point: Point) => {
    const known = distances.get(key(point));
    if ( known !== undefined ) return known;
    const footprint = footprintAt(document, point);
    const value = footprint ? fieldsToFeet((footprintDistance as Distance)(footprint, goal), grid.distance) : Infinity;
    distances.set(key(point), value);
    return value;
  };
  const action = document.movementAction;
  const waypoint = (point: Point) => ({...point, ...(action ? {action} : {})});
  const {transitionPolicy, occupancyPolicy, stepCostPolicy} = (voluntaryMovementPolicies as unknown as
    (token: unknown, options: object) => Policies)(document, {elevation: document._source.elevation,
    seen: (other: {hidden?: boolean; object?: {visible?: boolean} | null}) => !other.hidden && (other.object?.visible !== false)});
  // A step between, and the last one, which may not end in anyone's space: the policy tells them by their place in the path.
  const free = (point: Point, last: boolean) => occupancyPolicy?.({footprint: footprintAt(document, point), stepIndex: 1,
    path: {anchors: last ? [0, 1] : [0, 1, 2]}})?.ok !== false;
  const found = findWalk<Point>({start, key, most,
    neighbours: point => {
      const offset = grid.getOffset({x: point.x + (grid.sizeX / 2), y: point.y + (grid.sizeY / 2)});
      const centre = grid.getCenterPoint(offset);
      return grid.getAdjacentOffsets(offset).map(next => {
        const to = grid.getCenterPoint(next);
        return token.getSnappedPosition({x: point.x + to.x - centre.x, y: point.y + to.y - centre.y});
      });
    },
    stepCost: (from, to) => {
      if ( !free(to, false) || token.constrainMovementPath([waypoint(from), waypoint(to)], {preview: true})[1] ) return null;
      const step = {fromFootprint: footprintAt(document, from), toFootprint: footprintAt(document, to), movementKind: "voluntary",
        movementMode: action ?? "walk", transitionIndex: 0, defaultAmount: grid.distance, path: {anchors: [0, 1, 2]}};
      return (transitionPolicy?.(step)?.ok === false) ? null : (stepCostPolicy?.(step)?.amount ?? grid.distance);
    },
    arrives: point => (distance(point) <= feet) && free(point, true) && clear(point),
    toGo: point => Math.max(distance(point) - feet, 0),
    tie: point => Math.hypot(point.x - target.document._source.x, point.y - target.document._source.y)});
  return found && {points: found.places, cost: found.cost};
}
