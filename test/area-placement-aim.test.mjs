import {test} from "node:test";
import assert from "node:assert/strict";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {aimedRise, foundryAreaFootprint, foundryAreaTargetTokens, foundryPointInRange} from "../module/adapters/foundry-v14-area-placement.mjs";
import {GLIDE_WAIT, cancelPicking, isPicking, placeFoundryArea, placeFoundryGlide} from "../module/applications/area-placement.mjs";
import {askAndPaint} from "../module/applications/paint-surface.mjs";
import {GRID_TOPOLOGIES, fieldKey, footprintDistance} from "../module/helpers/grid-footprints.mjs";
import {sanitizeActionIntentPayload} from "../module/helpers/multiplayer-authority.mjs";
import {refusalMessage} from "../module/helpers/refusal-messages.mjs";
import {resolveTacticalDirection} from "../module/helpers/tactical-areas.mjs";
import {casterScene} from "./fixtures/caster-scene.mjs";
import {v14HexGrid} from "./fixtures/foundry-grids.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";
import {withGet} from "./fixtures/collection.mjs";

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

test("a second click on a wall's own start names no direction (a double click), so no wall of one field is cast", () => {
  const {caster} = casterScene();
  const place = (size, ...points) => foundryAreaFootprint({definition: {area: {shape: "wall", size: {value: size}},
    range: {type: "ft", normal: {value: 100}}, targeting: {type: "area"}}, sourceToken: caster, points});
  const [start, near, beyond] = [{x: 1250, y: 1150}, {x: 1262, y: 1155}, {x: 1350, y: 1150}];
  assert.equal(place(60, start, near).code, "NeedDirection");
  assert.equal(place(60, start, beyond).footprint.fields.length, 12);
  assert.equal(place(5, start, near).footprint.fields.length, 1, "one of one field needs none");
});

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

test("the preview is worked out again only on another field or corner, and always shows what a click there would hit", async t => {
  const scenes = {square: casterScene().caster, hex: hexScene(FOUNDRY_GRID_TYPES.HEXODDR).caster};
  const areas = [["radial", 20, "ft"], ["cube", 20, "ft"], ["cube", 15, "ft"], ["cube", 15, "self"], ["cone", 30, "self"], ["line", 60, "self"], ["wall", 30, "ft"]];
  let shown = [];
  let board;
  const heard = {};
  const view = {addEventListener: (name, handler) => { heard[name] = handler; }, removeEventListener() {}};
  setGlobals(t, {addEventListener: view.addEventListener, removeEventListener() {},
    canvas: {app: {view}, canvasCoordinatesFromClient: point => point,
      grid: {sizeX: 100, sizeY: 100, getTopLeftPoint: offset => board.getCenterPoint(offset)},
      interface: {grid: {addHighlightLayer() {}, destroyHighlightLayer() {}, clearHighlightLayer: () => { shown = []; },
        highlightPosition: (_layer, cell) => shown.push(cell)}}},
    game: {user: {color: 1, isGM: true}, i18n: {localize: key => key, format: key => key}}, ui: {notifications: {info() {}, warn: text => assert.fail(text)}}});
  for ( const [kind, caster] of Object.entries(scenes) ) for ( const [shape, size, type] of areas ) {
    const {grid} = caster.parent;
    board = grid;
    // Off the canvas's corner, beside creatures at several heights, which a cone or line tilts toward.
    const home = (kind === "hex") ? {i: 8, j: 8} : {i: 5, j: 5};
    const place = (token, offset) => Object.assign(token, {x: grid.getCenterPoint(offset).x - 50, y: grid.getCenterPoint(offset).y - 50,
      getOccupiedGridSpaceOffsets: () => [offset]});
    place(caster, home);
    let looked = 0;
    const others = [[0, 2, 15], [0, 3, 0], [1, 3, 30], [0, 5, 40], [2, 2, 0]].map(([i, j, elevation], index) => {
      const offset = {i: home.i + i, j: home.j + j};
      const other = place({...caster, id: `other${index}`, elevation, actor: {statuses: new Set()}}, offset);
      other.getOccupiedGridSpaceOffsets = () => { looked++; return [offset]; };
      return other;
    });
    const all = [caster, ...others];
    caster.parent.tokens = withGet(all);
    const definition = {area: {shape, size: {value: size}}, range: {type, normal: {value: 100}}, targeting: {type: "area"}};
    const placing = placeFoundryArea({definition, sourceToken: caster});
    const event = ({x, y}) => ({clientX: x, clientY: y, button: 0, target: view, stopImmediatePropagation() {}, preventDefault() {}});
    const middle = grid.getCenterPoint(home);
    const points = [];
    if ( (shape === "cone") || (shape === "line") || (shape === "wall") ) {
      points.push(shape === "wall" ? {x: middle.x + 100, y: middle.y} : grid.getVertices(home).find(({x, y}) => (x > middle.x) && (y < middle.y)));
      heard.pointerdown(event(points[0]));
    }
    const where = [kind, shape, size, type].join(" ");
    let fresh = 0;
    for ( let step = 0; step < 45; step++ ) {
      const cursor = {x: middle.x + 130 + (step * 8), y: middle.y - 40 + (step * 2)};
      looked = 0;
      heard.pointermove(event(cursor));
      if ( looked ) fresh++;
      const {ok, footprint} = foundryAreaFootprint({definition, sourceToken: caster, points: [...points, cursor]});
      if ( !ok ) {
        assert.deepEqual([shape, shown.length], ["wall", 0], `${where}, step ${step}: no direction yet`);
        continue;
      }
      const hit = foundryAreaTargetTokens({sourceToken: caster, footprint, definition});
      assert.equal(shown.length, footprint.fields.length + hit.length, `${where}, step ${step}`);
      const at = hit.map(token => grid.getCenterPoint(token.getOccupiedGridSpaceOffsets()[0])).map(({x, y}) => `${x},${y}`).sort();
      assert.deepEqual(shown.slice(footprint.fields.length).map(({x, y}) => `${x},${y}`).sort(), at, `${where}, step ${step}`);
    }
    if ( (kind === "hex") && (shape === "cube") && (type === "self") ) assert.equal(fresh, 45, "it follows the exact cursor");
    else assert.ok((fresh > 1) && (fresh < 30), `${where}: worked out ${fresh} times for 45 moves`);
    cancelPicking();
    assert.equal(await placing, null);
  }
});

test("a glide nobody answers is let go of, so the next fall is asked for", async t => {
  const {caster} = casterScene();
  const layer = {addHighlightLayer() {}, destroyHighlightLayer() {}, clearHighlightLayer() {}, highlightPosition() {}};
  const told = [];
  setGlobals(t, {canvas: {scene: {id: "scene", tokens: {get: () => caster}}, grid: caster.parent.grid, app: {view: {addEventListener() {}, removeEventListener() {}}}, interface: {grid: layer}},
    game: {user: {color: 1}, i18n: {localize: key => key, format: key => key}}, ui: {notifications: {info: text => told.push(text), warn() {}}},
    addEventListener() {}, removeEventListener() {}});
  t.mock.timers.enable({apis: ["setTimeout"]});
  const falls = [1, 2].map(() => placeFoundryGlide({sceneId: "scene", tokenId: caster.id, feet: 40}));
  for ( const [index, fall] of falls.entries() ) {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([told.length, isPicking()], [index + 1, true]);
    t.mock.timers.tick(GLIDE_WAIT);
    assert.equal(await fall, null);
  }
  assert.equal(isPicking(), false);
});

test("painting a surface says where to click once, not again for each of its clicks", async t => {
  const {scene, caster} = casterScene();
  const [told, painted, heard] = [[], [], {}];
  const view = {addEventListener: (name, handler) => { heard[name] = handler; }, removeEventListener() {}};
  const settled = () => new Promise(resolve => setImmediate(resolve));
  setGlobals(t, {addEventListener: view.addEventListener, removeEventListener() {},
    foundry: {applications: {api: {DialogV2: {input: async () => ({surface: "water", size: 5, rounds: ""})}}}},
    canvas: {scene, app: {view}, canvasCoordinatesFromClient: point => point, dimensions: {sceneRect: {x: 0, y: 0, width: 1000, height: 1000}},
      grid: Object.assign(Object.create(scene.grid), {sizeX: 100, sizeY: 100}),
      interface: {grid: {addHighlightLayer() {}, destroyHighlightLayer() {}, clearHighlightLayer() {}, highlightPosition() {}}}},
    game: {user: {id: "gm", color: 1, isGM: true}, users: {activeGM: {id: "gm"}}, i18n: {localize: key => key},
      wildpath: {areas: {paint: async ({fields}) => { painted.push(fields.length); }}}},
    ui: {notifications: {info: text => told.push(text), warn: text => assert.fail(text)}}});
  const painting = askAndPaint({Token: function Token() { return caster; }});
  for ( let click = 1; click <= 3; click++ ) {
    await settled();
    heard.pointerdown({clientX: 100 * click + 50, clientY: 150, button: 0, target: view, stopImmediatePropagation() {}, preventDefault() {}});
  }
  await settled();
  cancelPicking();
  await painting;
  assert.deepEqual([told, painted], [["WILDPATH.AREA.PlaceRadial"], [1, 1, 1]]);
});

test("the cast of a lasting area that acts on one side leaves the other side alone, as the area will", () => {
  const {scene, caster} = casterScene();
  Object.assign(caster, {disposition: 1});
  const tokens = [["ally", 1, 200], ["foe", -1, 300], ["neutral", 0, 400]].map(([id, disposition, x]) =>
    ({...caster, id, uuid: `Scene.${scene.id}.Token.${id}`, disposition, x, y: 0, actor: {statuses: new Set()},
      getCenterPoint: () => ({x: x + 50, y: 50}), getOccupiedGridSpaceOffsets: () => [{i: 0, j: x / 100}]}));
  scene.tokens = withGet([caster, ...tokens]);
  const covered = affects => { const definition = {area: {shape: "emanation", size: {value: 60}, persistence: {...(affects ? {affects} : {})}},
    range: {type: "self"}, targeting: {type: "area"}};
    return foundryAreaTargetTokens({sourceToken: caster, footprint: foundryAreaFootprint({definition, sourceToken: caster, points: []}).footprint, definition})
      .map(token => token.id).sort(); };
  assert.deepEqual(covered("enemies"), ["foe", "neutral"], "Spirit Guardians' cast hurts no ally");
  assert.deepEqual(covered("allies"), ["ally"]);
  assert.deepEqual(covered(null), ["ally", "foe", "neutral"]);
});

/** A caster on column 1 at `elevation`, creatures (`[id, column, elevation]`) along the row above it, and a 30-foot cone or 60-foot line down that row, aimed at the ground of its own. */
function flyer(elevation, creatures=[]) {
  const {scene, caster} = casterScene();
  const place = (token, column, height, y=400) => Object.assign(token, {x: column * 100, y, elevation: height,
    getCenterPoint: (p=token) => ({x: p.x + 50, y: p.y + 50}), getOccupiedGridSpaceOffsets: (p=token) => [{i: p.y / 100, j: p.x / 100}]});
  place(caster, 1, elevation, 500);
  const others = creatures.map(([id, column, height]) => place({...caster, id, actor: {uuid: `Actor.${id}`, statuses: new Set()}}, column, height));
  scene.tokens = withGet([caster, ...others]);
  const aim = (shape, column, {level=false, size=shape === "cone" ? 30 : 60}={}) => {
    const definition = {area: {shape, size: {value: size}}, range: {type: "self"}, targeting: {type: "area"}};
    const placed = foundryAreaFootprint({definition, sourceToken: caster, points: [{x: 200, y: 500}, {x: (column * 100) + 50, y: 550, ...(level ? {level} : {})}]});
    assert.equal(placed.ok, true, placed.reason);
    const {footprint} = placed;
    return {footprint, columns: [...new Set(footprint.fields.map(field => field.y))].sort((a, b) => a - b), rise: aimedRise({footprint, sourceToken: caster}).rise,
      hit: foundryAreaTargetTokens({sourceToken: caster, footprint, definition}).map(token => token.id).filter(id => id !== "caster").sort()};
  };
  return {scene, caster, aim};
}

test("a cone or line aimed from the air at empty ground goes down to it; kept level it passes over", () => {
  const {aim} = flyer(25, [["orc", 5, 0], ["harpy", 7, 25]]);
  for ( const shape of ["cone", "line"] ) {
    const [down, level] = [aim(shape, 6), aim(shape, 6, {level: true})];
    assert.deepEqual([down.rise, level.rise], [-25, 0], shape);
    assert.deepEqual(down.hit, ["orc"], shape);
    assert.deepEqual(level.hit, ["harpy"], `${shape}, level`);
  }
  assert.deepEqual(flyer(15, [["orc", 6, 0]]).aim("line", 3).hit, [], "aimed at the ground short of it, it has gone into the ground");
  assert.deepEqual(flyer(15, [["orc", 4, 0]]).aim("line", 5).hit, ["orc"]);
});

test("the fields shown end where the area goes into the ground, but a creature below that ground keeps its own", () => {
  const steep = flyer(30).aim("line", 3);
  assert.ok(Math.max(...steep.columns) <= 4, steep.columns.join());
  assert.equal(Math.max(...flyer(30).aim("line", 3, {level: true}).columns), 13);
  assert.equal(flyer(0).aim("line", 3).columns.length, 12, "on the ground nothing changes");
});

test("it goes no farther down than it is long, and from an upper floor it stays on that floor", () => {
  assert.deepEqual(flyer(60, [["orc", 4, 0]]).aim("cone", 4, {size: 30}).hit, [], "60 feet up, a 30-foot cone");
  assert.deepEqual(flyer(60, [["orc", 4, 0]]).aim("line", 4, {size: 60}).hit, ["orc"]);
  const upstairs = flyer(20, [["guard", 4, 20]]);
  upstairs.caster.level = "upper";
  upstairs.scene.levels = {get: () => ({elevation: {bottom: 20, top: 40}})};
  const {rise, hit} = upstairs.aim("line", 3);
  assert.deepEqual([rise, hit], [0, ["guard"]]);
});

test("the L key keeps a cone level, and a notice says what the next click does until it is placed", async t => {
  const {scene, caster} = flyer(25, [["orc", 5, 0]]);
  const [shown, heard, gone] = [[], {}, []];
  const view = {addEventListener: (name, handler) => { heard[name] = handler; }, removeEventListener() {}};
  const say = text => { shown.push(text); return {update: ({message}) => shown.push(message), remove: () => gone.push(shown.at(-1))}; };
  setGlobals(t, {addEventListener: view.addEventListener, removeEventListener() {},
    canvas: {app: {view}, canvasCoordinatesFromClient: point => point, grid: Object.assign(Object.create(scene.grid), {sizeX: 100, sizeY: 100}),
      interface: {grid: {addHighlightLayer() {}, destroyHighlightLayer() {}, clearHighlightLayer() {}, highlightPosition() {}}}},
    game: {user: {color: 1, isGM: true}, i18n: {localize: key => key, format: (key, {feet="", hits}) => `${key} ${feet} hits ${hits}`}}, ui: {notifications: {info: say, warn: text => assert.fail(text)}}});
  const event = (x, y) => ({clientX: x, clientY: y, button: 0, target: view, stopImmediatePropagation() {}, preventDefault() {}});
  const press = () => heard.keydown({key: "L", target: null, stopImmediatePropagation() {}, preventDefault() {}});
  const place = async keys => {
    shown.length = 0;
    const placing = placeFoundryArea({definition: {area: {shape: "cone", size: {value: 30}}, range: {type: "self"}, targeting: {type: "area"}}, sourceToken: caster, hint: null});
    press(); // before the first click there is nothing to keep level
    heard.pointerdown(event(200, 500));
    heard.pointermove(event(450, 550));
    for ( let index = 0; index < keys; index++ ) press();
    heard.pointerdown(event(450, 550));
    return (await placing).points[1];
  };
  assert.deepEqual([await place(0), [...shown]], [{x: 450, y: 550}, ["WILDPATH.AREA.AimDown 25 hits 1"]]);
  assert.deepEqual([await place(1), [...shown]], [{x: 450, y: 550, level: true}, ["WILDPATH.AREA.AimDown 25 hits 1", "WILDPATH.AREA.AimLevel  hits 0"]]);
  assert.deepEqual([await place(2), shown.at(-1), gone.length], [{x: 450, y: 550}, "WILDPATH.AREA.AimDown 25 hits 1", 3]);
  const sent = sanitizeActionIntentPayload({area: {points: [{x: 200, y: 500, level: "yes"}, {x: 450, y: 550, level: true}]}});
  assert.deepEqual(sent.area.points, [{x: 200, y: 500}, {x: 450, y: 550, level: true}], "and the GM's client is told");
});

test("a creature the GM hid does not give itself away by the height or the fields of an aim at its space", () => {
  const {scene, aim} = flyer(20, [["gargoyle", 4, 40]]);
  const at = () => { const {rise, columns} = aim("line", 4); return [rise, columns.at(-1)]; };
  // Aimed at its own field, a row up from the caster's.
  const place = foundry => { scene.tokens.get("gargoyle").y = 500; scene.tokens.get("gargoyle").hidden = foundry; };
  place(false);
  assert.equal(at()[0], 20);
  place(true);
  const hidden = at();
  scene.tokens = withGet([scene.tokens.get("caster")]);
  assert.deepEqual(hidden, at());
  assert.equal(hidden[0], -20);
});
