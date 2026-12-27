import {test} from "node:test";
import assert from "node:assert/strict";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {foundryAreaFootprint} from "../module/adapters/foundry-v14-area-placement.mjs";
import {GRID_TOPOLOGIES} from "../module/helpers/grid-footprints.mjs";
import {refusalMessage} from "../module/helpers/refusal-messages.mjs";
import {resolveTacticalDirection} from "../module/helpers/tactical-areas.mjs";

/** A 100-px, 5-ft square Scene with a 1x1 caster at its top-left square. */
function world() {
  const scene = {id: "scene", grid: {isSquare: true, size: 100, sizeX: 100, sizeY: 100, distance: 5, units: "ft",
    type: FOUNDRY_GRID_TYPES.SQUARE, isHexagonal: false, isGridless: false,
    getOffset: point => ({i: Math.floor(point.y / 100), j: Math.floor(point.x / 100)}),
    getTopLeftPoint: offset => ({x: offset.j * 100, y: offset.i * 100}),
    getCenterPoint: offset => ({x: (offset.j * 100) + 50, y: (offset.i * 100) + 50}),
    getVertices: ({i, j}) => [{x: j * 100, y: i * 100}, {x: (j + 1) * 100, y: i * 100}, {x: (j + 1) * 100, y: (i + 1) * 100}, {x: j * 100, y: (i + 1) * 100}],
    getAdjacentOffsets: ({i, j}) => [{i: i - 1, j}, {i, j: j + 1}, {i: i + 1, j}, {i, j: j - 1}]},
  dimensions: {distance: 5, units: "ft", size: 100, sceneX: 0, sceneY: 0, sceneWidth: 3000, sceneHeight: 3000, columns: 30, rows: 30}};
  const caster = {id: "caster", x: 0, y: 0, width: 1, height: 1, elevation: 0, parent: scene, actor: {uuid: "Actor.caster", statuses: new Set()},
    getCenterPoint: (p=caster) => ({x: p.x + 50, y: p.y + 50}),
    getOccupiedGridSpaceOffsets: (p=caster) => [{i: p.y / 100, j: p.x / 100}]};
  scene.tokens = Object.assign([caster], {get: id => (id === "caster" ? caster : undefined)});
  return {scene, caster};
}

// WildPath field x is the Foundry row (canvas y) and y the column (canvas x); ranges below are [rows, columns].
const range = fields => ["x", "y"].map(axis => {
  const values = fields.map(field => field[axis]);
  return [Math.min(...values), Math.max(...values)];
});

test("an even Cube is centered on the grid corner clicked, an odd one on the field clicked", () => {
  const {caster} = world();
  const place = (size, point) => foundryAreaFootprint({definition: {area: {shape: "cube", size: {value: size}},
    range: {type: "ft", normal: {value: 100}}, targeting: {type: "area"}}, sourceToken: caster, points: [point]});
  // A 20-ft cube clicked on the corner at (1200, 1100) covers the two fields on each side of it, not one field further.
  const even = place(20, {x: 1200, y: 1100});
  assert.equal(even.ok, true);
  assert.deepEqual(range(even.footprint.fields), [[9, 12], [10, 13]]);
  assert.equal(even.footprint.fields.length, 16);
  assert.deepEqual(range(place(20, {x: 1230, y: 1080}).footprint.fields), [[9, 12], [10, 13]], "a click near the corner snaps to it");
  assert.deepEqual(range(place(10, {x: 1170, y: 1120}).footprint.fields), [[10, 11], [11, 12]], "a 10-ft cube around the same corner");
  const odd = place(15, {x: 1250, y: 1150});
  assert.deepEqual(range(odd.footprint.fields), [[10, 12], [11, 13]], "a 15-ft cube around the clicked field");
  assert.deepEqual(odd.footprint.point, {x: 11, y: 12});
});

test("a cone aimed a little off an axis keeps that axis; one aimed nearer a diagonal takes the diagonal", () => {
  const {caster} = world();
  const cone = second => foundryAreaFootprint({definition: {area: {shape: "cone", size: {value: 15}}, targeting: {type: "area"}},
    sourceToken: caster, points: [{x: 100, y: 0}, second]});
  // From the caster's top-right corner, aimed at a corner nine fields east and one south.
  const east = cone({x: 1000, y: 100});
  assert.equal(east.ok, true);
  assert.deepEqual(east.footprint.direction, {x: 0, y: 1}, "east, along the columns");
  assert.deepEqual(cone({x: 1000, y: 1000}).footprint.direction, {x: 1, y: 1});
});

test("a direction from two vertices is the grid direction nearest its angle, on square and hex grids", () => {
  const square = (x, y) => resolveTacticalDirection({originVertex: {x: 0, y: 0}, directionVertex: {x, y}}).direction;
  assert.deepEqual(square(9, 1), {x: 1, y: 0});
  assert.deepEqual(square(3, 1), {x: 1, y: 0}, "18 degrees off the axis");
  assert.deepEqual(square(2, 1), {x: 1, y: 1}, "27 degrees off the axis, nearer the diagonal");
  assert.deepEqual(square(-4, 4), {x: -1, y: 1});
  assert.deepEqual(square(0, -5), {x: 0, y: -1});
  const hex = (q, r) => resolveTacticalDirection({topology: GRID_TOPOLOGIES.HEX,
    originVertex: {incidentFields: [{q: 0, r: 0}]}, directionVertex: {incidentFields: [{q, r}]}}).direction;
  assert.deepEqual(hex(3, -1), {q: 1, r: 0}, "19 degrees off the q axis, not its sign (1, -1) 60 degrees away");
  assert.deepEqual(hex(1, -1), {q: 1, r: -1});
  assert.equal(resolveTacticalDirection({originVertex: {x: 1, y: 1}, directionVertex: {x: 1, y: 1}}).ok, false, "no direction");
});

test("a gridless Scene refuses every area for its missing grid, an Emanation too", () => {
  const {scene, caster} = world();
  Object.assign(scene.grid, {type: FOUNDRY_GRID_TYPES.GRIDLESS, isSquare: false, isGridless: true});
  for ( const [shape, points] of [["radial", [{x: 500, y: 500}]], ["emanation", []]] ) {
    const placed = foundryAreaFootprint({definition: {area: {shape, size: {value: 10}}, targeting: {type: "area"}}, sourceToken: caster, points});
    assert.equal(placed.code, "NoGrid", shape);
    assert.equal(refusalMessage(placed, {i18n: {localize: key => key}}), "WILDPATH.AREA.NoGrid", shape);
  }
});

test("on a hex grid a Cube and a wall say they need a square grid, at the first click", () => {
  const {scene, caster} = world();
  Object.assign(scene.grid, {type: FOUNDRY_GRID_TYPES.HEXODDR, isSquare: false, isHexagonal: true, columns: false, even: false,
    getCube: ({i, j}) => ({q: j - ((i - (i & 1)) / 2), r: i, s: -(j - ((i - (i & 1)) / 2)) - i})});
  for ( const [shape, range] of [["cube", {type: "self"}], ["cube", {type: "ft", normal: {value: 100}}], ["wall", {type: "ft", normal: {value: 100}}]] ) {
    const placed = foundryAreaFootprint({definition: {area: {shape, size: {value: 15}}, range, targeting: {type: "area"}}, sourceToken: caster,
      points: [{x: 500, y: 500}]});
    assert.deepEqual([placed.code, placed.needs], ["NeedsSquareGrid", undefined], `${shape} ${range.type}`);
  }
});
