import {v14Dimensions, v14SquareGrid} from "./foundry-grids.mjs";

/** A 100-px, 5-ft square Scene with a 1x1 caster at its top-left square. */
export function casterScene() {
  const scene = {id: "scene", grid: v14SquareGrid(), dimensions: v14Dimensions()};
  const caster = {id: "caster", x: 0, y: 0, width: 1, height: 1, elevation: 0, parent: scene, actor: {uuid: "Actor.caster", statuses: new Set()},
    getCenterPoint: (p=caster) => ({x: p.x + 50, y: p.y + 50}),
    getOccupiedGridSpaceOffsets: (p=caster) => [{i: p.y / 100, j: p.x / 100}]};
  scene.tokens = Object.assign([caster], {get: id => (id === "caster" ? caster : undefined)});
  return {scene, caster};
}
