import {test} from "node:test";
import assert from "node:assert/strict";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {foundryAreaFootprint, foundryPointInRange} from "../module/adapters/foundry-v14-area-placement.mjs";
import {GRID_TOPOLOGIES, fieldKey, footprintDistance} from "../module/helpers/grid-footprints.mjs";
import {refusalMessage} from "../module/helpers/refusal-messages.mjs";
import {resolveTacticalDirection} from "../module/helpers/tactical-areas.mjs";
import {casterScene} from "./fixtures/caster-scene.mjs";
import {v14HexGrid} from "./fixtures/foundry-grids.mjs";

// WildPath field x is the Foundry row (canvas y) and y the column (canvas x); ranges below are [rows, columns].
const range = fields => ["x", "y"].map(axis => {
  const values = fields.map(field => field[axis]);
  return [Math.min(...values), Math.max(...values)];
});

test("an even Cube is centered on the grid corner clicked, an odd one on the field clicked", () => {
  const {caster} = casterScene();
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
  const {caster} = casterScene();
  const cone = second => foundryAreaFootprint({definition: {area: {shape: "cone", size: {value: 15}}, targeting: {type: "area"}},
    sourceToken: caster, points: [{x: 100, y: 0}, second]});
  // From the caster's top-right corner, aimed at a corner nine fields east and one south.
  const east = cone({x: 1000, y: 100});
  assert.equal(east.ok, true);
  assert.deepEqual(east.footprint.direction, {x: 0, y: 1}, "east, along the columns");
  const diagonal = cone({x: 1000, y: 1000}).footprint;
  assert.deepEqual(diagonal.direction, {x: 1, y: 1});
  assert.deepEqual([diagonal.fields.length, range(diagonal.fields)], [9, [[0, 2], [1, 3]]], "a 3 by 3 block, no farther than 15 feet");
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
  const {scene, caster} = casterScene();
  Object.assign(scene.grid, {type: FOUNDRY_GRID_TYPES.GRIDLESS, isSquare: false, isGridless: true});
  for ( const [shape, points] of [["radial", [{x: 500, y: 500}]], ["emanation", []]] ) {
    const placed = foundryAreaFootprint({definition: {area: {shape, size: {value: 10}}, targeting: {type: "area"}}, sourceToken: caster, points});
    assert.equal(placed.code, "NoGrid", shape);
    assert.equal(refusalMessage(placed, {i18n: {localize: key => key}}), "WILDPATH.AREA.NoGrid", shape);
  }
});

test("without a grid a point is as far as it lies from the caster's edge, at the caster's own height; a grid counts fields", () => {
  const definition = {range: {type: "ft", normal: {value: 10}}};
  const {scene, caster} = casterScene();
  const at = (x, y=50) => foundryPointInRange({definition, sourceToken: caster, point: {x, y}});
  assert.deepEqual([at(299), at(301)], [true, false], "the second field from the caster's, then the third");
  Object.assign(scene.grid, {type: FOUNDRY_GRID_TYPES.GRIDLESS, isSquare: false, isGridless: true});
  caster.elevation = 60;
  assert.deepEqual([at(150), at(300), at(305), at(250, 250), at(230, 230)], [true, true, false, false, true]);
  assert.equal(foundryPointInRange({definition: {}, sourceToken: caster, point: {x: 5000, y: 0}}), true, "no range");
});

/** The hex Scene of `type` with its hexes where they really lie: 100 px across, so a click near a corner finds that corner. */
function hexScene(type) {
  const {scene, caster} = casterScene();
  const grid = v14HexGrid(type);
  const step = 50 * Math.sqrt(3);
  const layout = ({q, r}) => (grid.columns ? {x: q * step, y: (r + (q / 2)) * 100} : {x: (q + (r / 2)) * 100, y: r * step});
  const getCenterPoint = offset => layout(grid.offsetToCube(offset));
  const near = Array.from({length: 26 * 26}, (_, n) => ({i: Math.floor(n / 26) - 3, j: (n % 26) - 3}));
  scene.grid = {...grid, getCenterPoint,
    getOffset: point => near.reduce((best, offset) => {
      const away = at => Math.hypot(getCenterPoint(at).x - point.x, getCenterPoint(at).y - point.y);
      return (away(offset) < away(best)) ? offset : best;
    }),
    getVertices: offset => Array.from({length: 6}, (_, n) => {
      const angle = ((n + (grid.columns ? 0 : 0.5)) * Math.PI) / 3;
      return {x: getCenterPoint(offset).x + (Math.cos(angle) * 100 / Math.sqrt(3)), y: getCenterPoint(offset).y + (Math.sin(angle) * 100 / Math.sqrt(3))};
    })};
  caster.getOccupiedGridSpaceOffsets = () => [{i: 8, j: 8}];
  return {caster, grid: scene.grid};
}

for ( const type of ["HEXODDR", "HEXEVENR", "HEXODDQ", "HEXEVENQ"] ) test(`on a ${type} grid a Cube and a wall are placed as on squares`, () => {
  const {caster, grid} = hexScene(FOUNDRY_GRID_TYPES[type]);
  const place = (shape, size, range, ...points) => foundryAreaFootprint({definition: {area: {shape, size: {value: size}},
    range, targeting: {type: "area"}}, sourceToken: caster, points});
  const ranged = {type: "ft", normal: {value: 20}};
  const keys = fields => fields.map(field => fieldKey(field, GRID_TOPOLOGIES.HEX)).sort();
  const field = offset => { const {q, r} = grid.offsetToCube(offset); return {q, r}; };
  // A click 15 px from a corner, toward its hex's center: the three hexes at that corner, whatever hex was clicked.
  const center = grid.getCenterPoint({i: 8, j: 11});
  const corner = grid.getVertices({i: 8, j: 11})[1];
  const click = {x: corner.x + ((center.x - corner.x) / 4), y: corner.y + ((center.y - corner.y) / 4)};
  const even = place("cube", 10, ranged, click);
  assert.equal(even.footprint.fields.length, 3);
  for ( const covered of even.footprint.fields ) {
    const at = grid.getCenterPoint(grid.cubeToOffset(covered));
    assert.ok(Math.abs(Math.hypot(at.x - corner.x, at.y - corner.y) - (100 / Math.sqrt(3))) < 1, "each covered hex has that corner");
  }
  assert.equal(place("cube", 20, ranged, click).footprint.fields.length, 12);
  assert.deepEqual(keys(place("cube", 5, ranged, click).footprint.fields), keys([field({i: 8, j: 11})]));
  assert.equal(place("cube", 15, ranged, center).footprint.fields.length, 7);
  assert.equal(place("cube", 5, ranged, grid.getCenterPoint({i: 8, j: 14})).code, "OutOfRange");
  // Thunderwave: beside its caster, on the side clicked.
  const source = {topology: GRID_TOPOLOGIES.HEX, fields: [field({i: 8, j: 8})]};
  for ( const size of [10, 15] ) {
    const own = place("cube", size, {type: "self"}, center);
    assert.equal(footprintDistance(source, own.footprint), 1, "touching its caster, not on it");
    const toward = own.footprint.fields.reduce((sum, covered) => sum + grid.getCenterPoint(grid.cubeToOffset(covered)).x, 0) / own.footprint.fields.length;
    assert.ok(toward > grid.getCenterPoint({i: 8, j: 8}).x + 80, "on the side clicked");
  }
  assert.equal(place("wall", 60, ranged, center).code, "NeedDirection");
  const wall = place("wall", 60, ranged, center, grid.getCenterPoint({i: 2, j: 12}));
  assert.equal(wall.footprint.fields.length, 12, "60 feet");
  assert.ok(keys(wall.footprint.fields).includes(keys([field({i: 2, j: 12})])[0]), "through the hex clicked");
});
