/**
 * Difficult Terrain (2024: "every foot of movement in Difficult Terrain costs 1 extra foot"). A Region with V14's core
 * "Modify Movement Cost" behavior makes its space cost that many times as much for each movement action (2 is Difficult
 * Terrain); a lasting area that makes Difficult Terrain (Web, Spike Growth) carries that behavior too. A creature's
 * voluntary step into such a space costs the highest difficulty there, unless it ignores that terrain: a `terrain.ignore`
 * Modifier ignores all of it (Freedom of Movement), `terrain.ignore.<kind>` only a lasting area's terrain of that kind
 * (Boots of the Winterlands: ice and snow).
 */
import { gridFieldToFoundryCenterPoint } from "./foundry-v14-tactical-grid-adapter.mjs";
import { areaSpares } from "./foundry-v14-hostility.mjs";
const toCenter = gridFieldToFoundryCenterPoint;
/** How much more a Region's space costs to move through by `action` (walking, flying): 1 when it costs nothing extra. */
export function regionDifficulty(region, action = "walk") {
    return Math.max(1, ...[...(region.behaviors ?? [])].filter(behavior => (behavior.type === "modifyMovementCost") && !behavior.disabled)
        .map(behavior => Number(behavior.system?.difficulties?.[action] ?? behavior.system?.difficulties?.walk) || 1));
}
/**
 * The step cost policy (movement-paths.mjs) of `token`'s voluntary moves through Difficult Terrain; null when its Scene
 * has none. Forced movement and teleports cost no movement anyway.
 */
export function difficultTerrainPolicy(token) {
    const scene = token?.parent;
    const regions = [...(scene?.regions ?? [])].filter(region => region.testPoint
        && [...(region.behaviors ?? [])].some(behavior => (behavior.type === "modifyMovementCost") && !behavior.disabled));
    if (!scene || !regions.length)
        return null;
    const ignores = (domain) => (Number(token?.actor?.getStatistic?.([domain])?.totalModifier) || 0) > 0;
    if (ignores("terrain.ignore"))
        return null;
    const elevation = Number(token?.elevation) || 0;
    // A lasting area's terrain slows only the side it `affects` (Conjure Minor Elementals: enemies), and never the creature
    // it is attached to, which is not inside its own area unless it `includesAnchor` (areaCovers: a gibbering mouther in its
    // Aberrant Ground). shortcut: Foundry's core ruler still shows the doubled cost to a spared creature (the core behavior
    // has no Token filter, unverified in V14); the authority charges it nothing. Upgrade if V14 can filter a Modify Movement
    // Cost behavior by Token.
    const spared = (area) => (area.attached && (area.persistence?.includesAnchor !== true)
        && ((area.anchorTokenId ?? area.sourceTokenId) === token?.id))
        || areaSpares(area.persistence?.affects, area.sourceTokenId ? scene.tokens?.get(area.sourceTokenId) : null, token);
    return ({ points: at, toFootprint, defaultAmount, movementKind, movementMode }) => {
        if ((movementKind && (movementKind !== "voluntary")) || (!at && !toFootprint?.fields?.length))
            return null;
        const points = at ?? toFootprint.fields.map(field => toCenter(field, { scene, grid: scene.grid }).point).filter(Boolean);
        let worst = 1;
        for (const region of regions) {
            const area = region.flags?.wildpath?.area;
            const types = area?.difficultTerrain?.types ?? [];
            if ((types.length && types.every(type => ignores(`terrain.ignore.${type}`))) || (area && spared(area)))
                continue;
            if (points.some(point => region.testPoint({ ...point, elevation })))
                worst = Math.max(worst, regionDifficulty(region, movementMode ?? "walk"));
        }
        return (worst > 1) ? { amount: (Number(defaultAmount) || 0) * worst, source: "difficult-terrain" } : null;
    };
}
/** The core behavior a lasting area's Region gets when it is Difficult Terrain: twice the cost for each movement action. */
export function difficultTerrainBehavior() {
    const actions = globalThis.CONFIG?.Token?.movement?.actions ?? { walk: {} };
    // The base actions (walk, fly, swim, burrow); the others (crawl, climb) derive theirs from them, as V14 does.
    const difficulties = Object.fromEntries(Object.entries(actions).filter(([, config]) => (config.terrainAction == null)
        && (typeof config.deriveTerrainDifficulty !== "function")).map(([action]) => [action, 2]));
    return { type: "modifyMovementCost", name: "Difficult Terrain", system: { difficulties } };
}
