/**
 * Difficult Terrain (2024: "every foot of movement in Difficult Terrain costs 1 extra foot"). A Region with V14's core
 * "Modify Movement Cost" behavior makes its space cost that many times as much for each movement action (2 is Difficult
 * Terrain); a lasting area that makes Difficult Terrain (Web, Spike Growth) carries that behavior too. A creature's
 * voluntary step into such a space costs the highest difficulty there, unless it ignores that terrain: a `terrain.ignore`
 * Modifier ignores all of it (Freedom of Movement), `terrain.ignore.<kind>` only a lasting area's terrain of that kind
 * (Boots of the Winterlands: ice and snow). A `terrain.cost` Modifier (`terrain.cost.<kind>`) changes how many times as much
 * such a space costs its creature (-1: triple becomes double, double becomes normal), never below 1 (terrainCost).
 */

import {gridFieldToFoundryCenterPoint} from "./foundry-v14-tactical-grid-adapter.mjs";
import {areaSpares} from "./foundry-v14-hostility.mjs";
import type {SidedToken} from "./foundry-v14-hostility.mjs";

type Data = Record<string, unknown>;
interface Point {x: number; y: number}
interface Behavior {type?: string; disabled?: boolean; system?: {difficulties?: Record<string, number | null>}}
/** What a lasting area's Region flag says about its terrain and whom it slows. */
interface AreaTerrain {difficultTerrain?: {types?: string[]; cost?: number; toward?: string} | null; sourceTokenId?: string | null; persistence?: {affects?: string | null;
  includesAnchor?: boolean | null}; attached?: boolean; anchorTokenId?: string | null}
interface TerrainRegion {
  behaviors?: Iterable<Behavior>; testPoint?(point: {x: number; y: number; elevation: number}): boolean;
  flags?: {wildpath?: {area?: AreaTerrain | null}};
}
interface TerrainToken {
  id?: string; disposition?: number;
  elevation?: number; parent?: {id?: string; regions?: Iterable<TerrainRegion>; grid?: unknown; tokens?: {get(id: string): SidedToken | undefined}} | null;
  actor?: {getStatistic?(domains: string[]): {totalModifier?: number} | null} | null;
}
/** `points`: where the step is judged, on a Scene without fields; `from`: where it began there. `elevation`: where it ends. */
interface Step {elevation?: number | undefined; points?: Array<{x: number; y: number}>; from?: Array<{x: number; y: number}>; fromFootprint?: {fields?: Data[]}; toFootprint?: {fields?: Data[]}; defaultAmount?: number; movementKind?: string; movementMode?: string}

const toCenter = gridFieldToFoundryCenterPoint as unknown as (field: Data, options: {scene: unknown; grid: unknown}) =>
  {point?: {x: number; y: number}};

/** How much more a Region's space costs to move through by `action` (walking, flying): 1 when it costs nothing extra. */
export function regionDifficulty(region: TerrainRegion, action="walk") {
  return Math.max(1, ...[...(region.behaviors ?? [])].filter(behavior => (behavior.type === "modifyMovementCost") && !behavior.disabled)
    .map(behavior => Number(behavior.system?.difficulties?.[action] ?? behavior.system?.difficulties?.walk) || 1));
}

/** How many times as much a space of `difficulty` (above 1) with terrain of `types` costs `actor`, by its `terrain.cost` Modifiers. */
export function terrainCost(actor: TerrainToken["actor"], difficulty: number, types: readonly string[] = []) {
  if ( !(difficulty > 1) ) return difficulty;
  // Asked for together, so one Modifier naming several of these counts once.
  return Math.max(1, difficulty + (Number(actor?.getStatistic?.(["terrain.cost", ...types.map(type => `terrain.cost.${type}`)])?.totalModifier) || 0));
}

/**
 * The step cost policy (movement-paths.mjs) of `token`'s voluntary moves through Difficult Terrain; null when its Scene
 * has none. Forced movement and teleports cost no movement anyway.
 */
export function difficultTerrainPolicy(token: TerrainToken | null | undefined) {
  const scene = token?.parent;
  const regions = [...(scene?.regions ?? [])].filter(region => region.testPoint
    && [...(region.behaviors ?? [])].some(behavior => (behavior.type === "modifyMovementCost") && !behavior.disabled));
  if ( !scene || !regions.length ) return null;
  const ignores = (domain: string) => (Number(token?.actor?.getStatistic?.([domain])?.totalModifier) || 0) > 0;
  if ( ignores("terrain.ignore") ) return null;
  const standing = Number(token?.elevation) || 0;
  // A lasting area's terrain slows only the side it `affects` (Conjure Minor Elementals: enemies), and never the creature
  // it is attached to, which is not inside its own area unless it `includesAnchor` (areaCovers: a gibbering mouther in its
  // Aberrant Ground). The core behavior knows no such creature; the Token ruler asks this policy instead (token-ruler.mts).
  const spared = (area: AreaTerrain) => (area.attached && (area.persistence?.includesAnchor !== true)
    && ((area.anchorTokenId ?? area.sourceTokenId) === token?.id))
    || areaSpares(area.persistence?.affects, area.sourceTokenId ? scene.tokens?.get(area.sourceTokenId) : null, token!);
  const centers = (footprint?: {fields?: Data[]}) => (footprint?.fields ?? []).map(field => toCenter(field, {scene, grid: scene.grid}).point).filter(Boolean) as Point[];
  // Ground hard to cross only on the way to the creature that made it (`toward: "source"`: Gust of Wind's Line).
  // shortcut: a step whose start its caller does not know costs the more; upgrade that caller.
  const eased = (area: AreaTerrain, before: Point[], after: Point[]) => {
    const source = (area.difficultTerrain?.toward === "source") ? (scene.tokens?.get(area.sourceTokenId ?? "") as {getCenterPoint?(): Point} | undefined)?.getCenterPoint?.() : null;
    if ( !source || !before.length || !after.length ) return false;
    const away = (points: Point[]) => Math.hypot(...(["x", "y"] as const).map(axis => (points.reduce((sum, point) => sum + point[axis], 0) / points.length) - source[axis]));
    return away(after) >= away(before) - 1e-6;
  };
  return ({points: at, from, fromFootprint, toFootprint, defaultAmount, movementKind, movementMode, elevation = standing}: Step) => {
    if ( (movementKind && (movementKind !== "voluntary")) || (!at && !toFootprint?.fields?.length) ) return null;
    const points = at ?? centers(toFootprint);
    // Beside `points` its caller's `from` is points too; the path evaluator's is an anchor field, so its footprint counts.
    const before = at ? (from ?? []) : centers(fromFootprint);
    let worst = 1;
    for ( const region of regions ) {
      const area = region.flags?.wildpath?.area;
      const types = area?.difficultTerrain?.types ?? [];
      if ( (types.length && types.every(type => ignores(`terrain.ignore.${type}`))) || (area && (spared(area) || eased(area, before, points))) ) continue;
      if ( points.some(point => region.testPoint!({...point, elevation})) ) worst = Math.max(worst,
        terrainCost(token?.actor, regionDifficulty(region, movementMode ?? "walk"), types));
    }
    return (worst > 1) ? {amount: (Number(defaultAmount) || 0) * worst, source: "difficult-terrain"} : null;
  };
}

/** The core behavior a lasting area's Region gets when it is Difficult Terrain: `cost` times the cost for each movement action. */
export function difficultTerrainBehavior(cost=2) {
  const actions = (globalThis as {CONFIG?: {Token?: {movement?: {actions?: Record<string, {terrainAction?: unknown;
    deriveTerrainDifficulty?: unknown}>}}}}).CONFIG?.Token?.movement?.actions ?? {walk: {}};
  // The base actions (walk, fly, swim, burrow); the others (crawl, climb) derive theirs from them, as V14 does.
  const difficulties = Object.fromEntries(Object.entries(actions).filter(([, config]) => (config.terrainAction == null)
    && (typeof config.deriveTerrainDifficulty !== "function")).map(([action]) => [action, cost]));
  return {type: "modifyMovementCost", name: "Difficult Terrain", system: {difficulties}};
}
