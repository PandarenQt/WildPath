import { gmNotice } from "../helpers/gm-notice.mjs";
const FEET = /^\s*(ft|foot|feet|'|)\.?\s*$/i;
const METRES = /^\s*(m|met(er|re)s?)\.?\s*$/i;
const told = new Set();
/**
 * Tells the GM, once per Scene and session, that a Scene's units are not feet: every distance is read as feet,
 * whatever the Scene calls it. A Scene with no unit counts as feet; a gridless one is told of only in metres (a battle map,
 * where a world map is in miles).
 * shortcut: feet in another language ("pieds") are told too, once; upgrade by converting units.
 */
export function warnSceneUnits(scene) {
    const units = scene?.grid.units ?? "";
    if (!scene || (scene.grid.isGridless && !METRES.test(units)) || FEET.test(units) || told.has(scene.uuid)
        || !globalThis.game?.user?.isGM)
        return;
    told.add(scene.uuid);
    gmNotice("WILDPATH.NOTICE.SceneUnits", { units });
}
