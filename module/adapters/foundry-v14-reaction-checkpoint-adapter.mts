import {footprintLevels} from "../helpers/grid-footprints.mjs";
import {buildFoundryMovementIntent, classifyFoundryTokenOperation} from "./foundry-v14-movement-adapter.mjs";

type Waypoint = Record<string, unknown>;
interface CheckpointToken {
  readonly id: string;
  readonly parent?: {readonly grid?: {readonly distance?: number}} | null;
  toObject(source: boolean): Waypoint;
  getCompleteMovementPath(points: Waypoint[]): Waypoint[];
}
interface CheckpointOperation extends Record<string, unknown> {
  movement?: Record<string, {id?: string; waypoints?: Waypoint[]; [key: string]: unknown}>;
}
interface PreparationRuntime {
  requestMovementApproval(intent: unknown): Promise<{approved?: boolean; reason?: string; reactionCheckpoints?: boolean}>;
}

/** V14 _preUpdate is before the private path split; _preUpdateMovement is too late. */
export async function prepareFoundryReactionCheckpoints(token: CheckpointToken, changed: Waypoint,
  operation: CheckpointOperation, user: unknown, runtime: PreparationRuntime, movementId: string) {
  const configured = operation.movement?.[token.id];
  const origin = token.toObject(true);
  const waypoints = configured?.waypoints ?? (("x" in changed || "y" in changed || "elevation" in changed)
    ? [{...Object.fromEntries(["x", "y", "elevation", "width", "height", "depth", "shape", "level"]
      .map(key => [key, changed[key] ?? origin[key]]).filter(([, value]) => value !== undefined))}] : null);
  if ( !waypoints?.length ) return;
  // Footprint resize keeps its existing V14 path and zero-cost approval behavior.
  if ( classifyFoundryTokenOperation({origin, destination: waypoints.at(-1), waypoints}).type !== "translation" ) return;
  const built = buildFoundryMovementIntent({tokenDocument: token,
    movement: {id: movementId, origin, waypoints, method: configured?.method}, operation, user});
  if ( !built.ok || !built.intent ) throw new Error(built.reason);
  const approval = await runtime.requestMovementApproval({...built.intent,
    metadata: {reactionPreparation: true}});
  // The movement authority has notified the refusal; the caller only cancels the update.
  if ( !approval.approved ) return false;
  if ( !approval.reactionCheckpoints ) return;
  const kind = "movementKind" in built.intent ? built.intent.movementKind : null;
  const teleport = kind === "teleport";
  const full = teleport ? [origin, ...waypoints] : token.getCompleteMovementPath([origin, ...waypoints]);
  // A willing creature's grid space up or down is a step as one along is. Any other change of height (within a space, or by
  // force) crosses none: it goes with the step after it (the last ones with the step before), so each segment has one step.
  // The authority judges the areas of each part (areaCrossings).
  const space = (point: Waypoint) => (kind !== "voluntary") ? 0
    : (footprintLevels as (elevation: unknown, height: number, distance: unknown) => {bottom: number})(
      point["elevation"], 0, token.parent?.grid?.distance).bottom;
  const steps = full.slice(1).map((point, index) => (point.x !== full[index]!.x) || (point.y !== full[index]!.y)
    || (space(point) !== space(full[index]!)));
  const last = steps.lastIndexOf(true);
  operation.movement ??= {};
  operation.movement[token.id] = {...configured, id: movementId,
    waypoints: full.slice(1).map((point, index) => ({...point, intermediate: false,
      checkpoint: (index === steps.length - 1) || (steps[index]! && (index < last))}))};
}
