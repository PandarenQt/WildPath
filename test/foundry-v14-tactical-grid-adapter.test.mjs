import {test} from "node:test";
import assert from "node:assert/strict";
import {resolveAreaTargetCandidates} from "../module/helpers/area-targeting.mjs";
import {resolveTargetEligibility} from "../module/helpers/targeting.mjs";
import {
  createConeFootprint,
  createLineFootprint
} from "../module/helpers/tactical-areas.mjs";
import {
  CREATURE_SIZES,
  GRID_TOPOLOGIES,
  adjacentFields,
  createReachFootprint,
  createTokenGridFootprint,
  fieldDistance,
  fieldKey,
  footprintDistance
} from "../module/helpers/grid-footprints.mjs";
import {
  FOUNDRY_GRID_TYPES,
  FOUNDRY_HEX_OFFSET_VARIANTS,
  FOUNDRY_TACTICAL_GRID_CODES,
  createFoundryV14TacticalGridAdapter,
  foundryOffsetToGridField,
  gridFieldToGridVertices
} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {foundryMovementIntentToMovementPath} from "../module/adapters/foundry-v14-movement-adapter.mjs";
import {creatureOccupancyPolicy} from "../module/adapters/foundry-v14-occupancy.mjs";
import {tokenDistance} from "../module/adapters/foundry-v14-auras.mjs";
import {evaluateMovementPath} from "../module/helpers/movement-paths.mjs";
import {FakeHexGrid, SnappingSquareGrid, axialToOffset, fakeScene, offsetToAxial, explicitFoundryPosition, tokenGridUnitsForSize, v14HexGrid, v14SquareGrid} from "./fixtures/foundry-grids.mjs";

/** Foundry V14's own square convention: offset `i` is the row, `j` the column; vertices clockwise from top-left. */
class FoundryOrderSquareGrid extends SnappingSquareGrid {
  getOffset(point) {
    return {i: Math.floor(Number(point.y) / this.sizeY), j: Math.floor(Number(point.x) / this.sizeX)};
  }

  getCenterPoint(offset) {
    return {x: (Number(offset.j) + 0.5) * this.sizeX, y: (Number(offset.i) + 0.5) * this.sizeY};
  }

  getVertices(offset) {
    const x = Number(offset.j) * this.sizeX;
    const y = Number(offset.i) * this.sizeY;
    return [{x, y}, {x: x + this.sizeX, y}, {x: x + this.sizeX, y: y + this.sizeY}, {x, y: y + this.sizeY}];
  }
}

class FakeGridlessGrid {
  constructor({distance=0, units="", size=50}={}) {
    this.type = FOUNDRY_GRID_TYPES.GRIDLESS;
    this.isSquare = false;
    this.isHexagonal = false;
    this.isGridless = true;
    this.distance = distance;
    this.units = units;
    this.size = size;
    this.sizeX = size;
    this.sizeY = size;
  }
}

function fakeToken({id, scene, grid, offset={i: 0, j: 0}, size=CREATURE_SIZES.MEDIUM, representedFields=null, elevation=0, levelId=null, disposition=-1}) {
  const representedOffsets = representedFields
    ? representedFields.map(field => fieldToOffset(field, grid))
    : null;
  const gridUnits = tokenGridUnitsForSize(size);
  return {
    documentName: "Token",
    id,
    uuid: `Scene.${scene.id}.Token.${id}`,
    name: id,
    parent: scene,
    sceneId: scene.id,
    actor: {
      id: `actor-${id}`,
      uuid: `Actor.actor-${id}`,
      name: `Actor ${id}`,
      type: "npc",
      system: {traits: {size}}
    },
    x: Number(offset.i) * grid.sizeX,
    y: Number(offset.j) * grid.sizeY,
    elevation,
    width: gridUnits,
    height: gridUnits,
    depth: gridUnits,
    levelId,
    disposition,
    wildpathSize: size,
    getOccupiedGridSpaceOffsets(data=null) {
      if ( !explicitFoundryPosition(data) && representedOffsets ) return representedOffsets;
      const base = grid.getOffset(explicitFoundryPosition(data) ? data : {x: this.x, y: this.y});
      return occupiedOffsetsForSize({grid, offset: base, size});
    }
  };
}

const keysOf = (fields, topology) => fields.map(field => fieldKey(field, topology)).sort();
/** The keys of the fields Foundry's own grid puts beside `offset`. */
const foundryAdjacentKeys = (offset, scene) => {
  const beside = scene.grid.getAdjacentOffsets(offset).map(each => foundryOffsetToGridField(each, {scene}));
  return keysOf(beside.map(({field}) => field), beside[0].topology);
};

test("scene context detects square, gridless, and all Foundry V14 hex offset variants", () => {
  const square = createFoundryV14TacticalGridAdapter({scene: fakeScene(new SnappingSquareGrid())}).getSceneContext();
  assert.equal(square.ok, true);
  assert.equal(square.context.grid.type, "square");
  assert.equal(square.context.grid.topology, GRID_TOPOLOGIES.SQUARE);
  assert.equal(square.context.grid.gridless, false);

  const expectedHex = new Map([
    [FOUNDRY_GRID_TYPES.HEXODDR, FOUNDRY_HEX_OFFSET_VARIANTS.ODD_R],
    [FOUNDRY_GRID_TYPES.HEXEVENR, FOUNDRY_HEX_OFFSET_VARIANTS.EVEN_R],
    [FOUNDRY_GRID_TYPES.HEXODDQ, FOUNDRY_HEX_OFFSET_VARIANTS.ODD_Q],
    [FOUNDRY_GRID_TYPES.HEXEVENQ, FOUNDRY_HEX_OFFSET_VARIANTS.EVEN_Q]
  ]);
  for ( const [type, variant] of expectedHex ) {
    const context = createFoundryV14TacticalGridAdapter({scene: fakeScene(new FakeHexGrid(type))}).getSceneContext();
    assert.equal(context.ok, true);
    assert.equal(context.context.grid.type, "hex");
    assert.equal(context.context.grid.topology, GRID_TOPOLOGIES.HEX);
    assert.equal(context.context.grid.offsetVariant, variant);
  }

  const gridless = fakeScene(new FakeGridlessGrid());
  const context = createFoundryV14TacticalGridAdapter({scene: gridless}).getSceneContext();
  assert.equal(context.ok, true);
  assert.equal(context.context.grid.gridless, true);
  assert.equal(foundryOffsetToGridField({i: 0, j: 0}, {scene: gridless}).code, FOUNDRY_TACTICAL_GRID_CODES.GRIDLESS_UNSUPPORTED);
});

test("square offsets, fields, centers, vertices, and adjacency round-trip through stable WildPath identities", () => {
  const grid = new SnappingSquareGrid({size: 50});
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});

  const field = foundryOffsetToGridField({i: 2, j: 3}, {scene});
  const offset = adapter.fieldToOffset(field.field);
  const center = adapter.fieldToCenterPoint(field.field);
  const point = adapter.pointToField({x: 126, y: 176});
  const verticesA = gridFieldToGridVertices({x: 0, y: 0}, {scene, grid});
  const verticesB = gridFieldToGridVertices({x: 1, y: 0}, {scene, grid});
  const shared = new Set(verticesA.vertices.map(vertex => vertex.id));

  assert.deepEqual(field.field, {x: 2, y: 3});
  assert.deepEqual(offset.offset, {i: 2, j: 3});
  assert.deepEqual(center.point, {x: 125, y: 175});
  assert.deepEqual(point.field, {x: 2, y: 3});
  assert.equal(verticesA.vertices.some(vertex => vertex.id === "square-vertex:1,0"), true);
  assert.equal(verticesB.vertices.some(vertex => shared.has(vertex.id)), true);
  assert.equal(verticesA.vertices[0].metadata.foundry.point != null, true);
  assert.deepEqual(keysOf(adjacentFields({x: 2, y: 3}, GRID_TOPOLOGIES.SQUARE), GRID_TOPOLOGIES.SQUARE), foundryAdjacentKeys({i: 2, j: 3}, scene));
  assert.deepEqual(foundryAdjacentKeys({i: 2, j: 3}, scene), [
    "square:1,3",
    "square:2,2",
    "square:2,4",
    "square:3,3"
  ]);
});

test("square click mapping can return a normalized GridVertex without storing pixel identity as the vertex id", () => {
  const grid = new SnappingSquareGrid({size: 50});
  const adapter = createFoundryV14TacticalGridAdapter({scene: fakeScene(grid)});
  const vertex = adapter.pointToVertex({x: 49, y: 1});

  assert.equal(vertex.ok, true);
  assert.equal(vertex.vertex.id, "square-vertex:1,0");
  assert.deepEqual(vertex.point, {x: 50, y: 0});
});

test("all Foundry V14 hex offset variants round-trip into canonical axial WildPath fields", () => {
  const fixtures = [
    {type: FOUNDRY_GRID_TYPES.HEXODDR, offset: {i: 3, j: 3}, field: {q: 2, r: 3}},
    {type: FOUNDRY_GRID_TYPES.HEXEVENR, offset: {i: 3, j: 3}, field: {q: 1, r: 3}},
    {type: FOUNDRY_GRID_TYPES.HEXODDQ, offset: {i: 3, j: 4}, field: {q: 3, r: 3}},
    {type: FOUNDRY_GRID_TYPES.HEXEVENQ, offset: {i: 3, j: 4}, field: {q: 3, r: 2}}
  ];

  for ( const fixture of fixtures ) {
    const grid = new FakeHexGrid(fixture.type);
    const scene = fakeScene(grid);
    const adapter = createFoundryV14TacticalGridAdapter({scene});
    const converted = foundryOffsetToGridField(fixture.offset, {scene});
    const roundTrip = adapter.fieldToOffset(converted.field);
    const adjacentKeys = keysOf(adjacentFields(converted.field, GRID_TOPOLOGIES.HEX), GRID_TOPOLOGIES.HEX);

    assert.deepEqual(converted.field, fixture.field);
    assert.deepEqual(roundTrip.offset, fixture.offset);
    assert.deepEqual(adjacentKeys, foundryAdjacentKeys(fixture.offset, scene));
    assert.equal(adjacentKeys.length, 6);
  }
});

test("hex conversion uses injected V14 HexagonalGrid cube/offset methods when they are available", () => {
  const grid = new FakeHexGrid(FOUNDRY_GRID_TYPES.HEXODDR, {useCubeMethods: true});
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});

  const converted = foundryOffsetToGridField({i: 3, j: 3}, {scene});
  const roundTrip = adapter.fieldToOffset(converted.field);

  assert.equal(converted.ok, true);
  assert.deepEqual(roundTrip.offset, {i: 3, j: 3});
  assert.equal(grid.offsetToCubeCalls > 0, true);
  assert.equal(grid.cubeToOffsetCalls > 0, true);
});

test("square Token placement becomes full WildPath footprints for Medium through Gargantuan sizes", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const expectations = [
    [CREATURE_SIZES.MEDIUM, 1],
    [CREATURE_SIZES.LARGE, 4],
    [CREATURE_SIZES.HUGE, 9],
    [CREATURE_SIZES.GARGANTUAN, 16]
  ];

  for ( const [size, count] of expectations ) {
    const expected = createTokenGridFootprint({size, topology: GRID_TOPOLOGIES.SQUARE, anchor: {x: 2, y: 2}});
    const token = fakeToken({id: `square-${size}`, scene, grid, offset: {i: 2, j: 2}, size, representedFields: expected.fields});
    const result = adapter.tokenToFootprint(token);

    assert.equal(result.ok, true, size);
    assert.equal(result.code, FOUNDRY_TACTICAL_GRID_CODES.OK, size);
    assert.equal(result.footprint.fields.length, count, size);
    if ( size !== CREATURE_SIZES.MEDIUM ) {
      assert.equal(result.footprint.boundaryVertices.some(vertex => vertex.id === "square-vertex:3,3"), false, size);
      assert.equal(result.footprint.internalVertices.some(vertex => vertex.id === "square-vertex:3,3"), true, size);
    }
  }
});

test("hex Token placement remains topology-aware across all Foundry offset variants", () => {
  for ( const type of [
    FOUNDRY_GRID_TYPES.HEXODDR,
    FOUNDRY_GRID_TYPES.HEXEVENR,
    FOUNDRY_GRID_TYPES.HEXODDQ,
    FOUNDRY_GRID_TYPES.HEXEVENQ
  ] ) {
    const grid = new FakeHexGrid(type);
    const scene = fakeScene(grid);
    const adapter = createFoundryV14TacticalGridAdapter({scene});
    const anchor = foundryOffsetToGridField({i: 4, j: 5}, {scene}).field;
    const largeExpected = createTokenGridFootprint({size: CREATURE_SIZES.LARGE, topology: GRID_TOPOLOGIES.HEX, anchor});
    const hugeExpected = createTokenGridFootprint({size: CREATURE_SIZES.HUGE, topology: GRID_TOPOLOGIES.HEX, anchor});
    const largeToken = fakeToken({id: `hex-large-${type}`, scene, grid, offset: {i: 4, j: 5}, size: CREATURE_SIZES.LARGE, representedFields: largeExpected.fields});
    const hugeToken = fakeToken({id: `hex-huge-${type}`, scene, grid, offset: {i: 4, j: 5}, size: CREATURE_SIZES.HUGE, representedFields: hugeExpected.fields});

    assert.equal(adapter.tokenToFootprint(largeToken).footprint.fields.length, 3);
    assert.equal(adapter.tokenToFootprint(hugeToken).footprint.fields.length, 7);
  }
});

test("Foundry occupied-space mismatches are diagnostics and do not rewrite WildPath creature-size rules", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const representedAsLarge = createTokenGridFootprint({
    size: CREATURE_SIZES.LARGE,
    topology: GRID_TOPOLOGIES.SQUARE,
    anchor: {x: 0, y: 0}
  });
  const token = fakeToken({
    id: "mismatched-huge",
    scene,
    grid,
    size: CREATURE_SIZES.HUGE,
    representedFields: representedAsLarge.fields
  });

  const permissive = adapter.tokenToFootprint(token);
  const strict = adapter.tokenToFootprint(token, {strictOccupancy: true});

  assert.equal(permissive.ok, true);
  assert.equal(permissive.code, FOUNDRY_TACTICAL_GRID_CODES.FOOTPRINT_MISMATCH);
  assert.equal(permissive.footprint.fields.length, 9);
  assert.equal(permissive.representedFields.length, 4);
  assert.equal(permissive.diagnostics[0].code, FOUNDRY_TACTICAL_GRID_CODES.FOOTPRINT_MISMATCH);
  assert.equal(strict.ok, false);
  assert.equal(strict.footprint.fields.length, 9);
});

test("explicit Token footprint position overrides stale prepared square position", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const token = fakeToken({
    id: "explicit-position",
    scene,
    grid,
    offset: {i: 0, j: 0}
  });
  const explicitPosition = {
    x: grid.sizeX,
    y: 0,
    width: token.width,
    height: token.height,
    depth: token.depth
  };

  const prepared = adapter.tokenToFootprint(token);
  const explicit = adapter.tokenToFootprint(token, {position: explicitPosition});

  assert.equal(prepared.ok, true);
  assert.equal(explicit.ok, true);
  assert.deepEqual(prepared.anchor, {x: 0, y: 0});
  assert.deepEqual(explicit.anchor, {x: 1, y: 0});
  assert.equal(explicit.metadata.anchorSource, "explicit-position");
});

test("a Token whose move is still being animated stands where it was written to, not at the frame on screen", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const token = fakeToken({id: "mover", scene, grid, offset: {i: 1, j: 0}});
  token._source = {x: 5 * grid.sizeX, y: 0, elevation: 0};
  assert.deepEqual(adapter.tokenToFootprint(token).anchor, {x: 1, y: 0}, "nothing moves it (a preview)");
  token.object = {movementAnimationPromise: Promise.resolve()};
  assert.deepEqual(adapter.tokenToFootprint(token).anchor, {x: 5, y: 0});
});

test("explicit Large square footprint uses B-based occupied spaces without a footprint mismatch", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const token = fakeToken({
    id: "explicit-large",
    scene,
    grid,
    offset: {i: 0, j: 0},
    size: CREATURE_SIZES.LARGE
  });
  const explicitPosition = {
    x: grid.sizeX,
    y: 0,
    width: token.width,
    height: token.height,
    depth: token.depth
  };

  const explicit = adapter.tokenToFootprint(token, {position: explicitPosition, strictOccupancy: true});

  assert.equal(explicit.ok, true);
  assert.equal(explicit.code, FOUNDRY_TACTICAL_GRID_CODES.OK);
  assert.deepEqual(explicit.anchor, {x: 1, y: 0});
  assert.equal(explicit.footprint.fields.length, 4);
  assert.deepEqual(new Set(explicit.representedFields.map(field => fieldKey(field, GRID_TOPOLOGIES.SQUARE))), new Set([
    "square:1,0",
    "square:2,0",
    "square:1,1",
    "square:2,1"
  ]));
});

test("adapter footprints compose with existing full-footprint range and reach on square and hex scenes", () => {
  const squareGrid = new SnappingSquareGrid();
  const squareScene = fakeScene(squareGrid);
  const squareAdapter = createFoundryV14TacticalGridAdapter({scene: squareScene});
  const squareSource = squareAdapter.tokenToFootprint(fakeToken({
    id: "square-source",
    scene: squareScene,
    grid: squareGrid,
    offset: {i: 0, j: 0},
    size: CREATURE_SIZES.LARGE,
    representedFields: createTokenGridFootprint({size: CREATURE_SIZES.LARGE, topology: GRID_TOPOLOGIES.SQUARE}).fields
  })).footprint;
  const squareTarget = squareAdapter.tokenToFootprint(fakeToken({
    id: "square-target",
    scene: squareScene,
    grid: squareGrid,
    offset: {i: 3, j: 0},
    size: CREATURE_SIZES.HUGE,
    representedFields: createTokenGridFootprint({size: CREATURE_SIZES.HUGE, topology: GRID_TOPOLOGIES.SQUARE, anchor: {x: 3, y: 0}}).fields
  })).footprint;

  const hexGrid = new FakeHexGrid(FOUNDRY_GRID_TYPES.HEXODDR);
  const hexScene = fakeScene(hexGrid);
  const hexAdapter = createFoundryV14TacticalGridAdapter({scene: hexScene});
  const hexSource = hexAdapter.tokenToFootprint(fakeToken({
    id: "hex-source",
    scene: hexScene,
    grid: hexGrid,
    offset: {i: 0, j: 0},
    size: CREATURE_SIZES.LARGE,
    representedFields: createTokenGridFootprint({size: CREATURE_SIZES.LARGE, topology: GRID_TOPOLOGIES.HEX}).fields
  })).footprint;
  const hexTarget = hexAdapter.tokenToFootprint(fakeToken({
    id: "hex-target",
    scene: hexScene,
    grid: hexGrid,
    offset: fieldToOffset({q: 4, r: 0}, hexGrid),
    size: CREATURE_SIZES.HUGE,
    representedFields: createTokenGridFootprint({size: CREATURE_SIZES.HUGE, topology: GRID_TOPOLOGIES.HEX, anchor: {q: 4, r: 0}}).fields
  })).footprint;

  assert.equal(fieldDistance(squareSource.anchor, squareTarget.anchor, GRID_TOPOLOGIES.SQUARE), 3);
  assert.equal(footprintDistance(squareSource, squareTarget), 2);
  assert.equal(createReachFootprint({source: squareSource, reachDistance: 10, gridDistance: 5}).fields.some(field => {
    return Math.min(...squareSource.fields.map(source => fieldDistance(source, field, GRID_TOPOLOGIES.SQUARE))) === 2;
  }), true);

  assert.equal(fieldDistance(hexSource.anchor, hexTarget.anchor, GRID_TOPOLOGIES.HEX), 4);
  assert.equal(footprintDistance(hexSource, hexTarget), 2);
  assert.equal(createReachFootprint({source: hexSource, reachDistance: 10, gridDistance: 5}).fields.some(field => {
    return Math.min(...hexSource.fields.map(source => fieldDistance(source, field, GRID_TOPOLOGIES.HEX))) === 2;
  }), true);
});

test("area candidate discovery consumes mechanical GridFootprints and deduplicates multi-field targets", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const huge = createTokenGridFootprint({
    size: CREATURE_SIZES.HUGE,
    topology: GRID_TOPOLOGIES.SQUARE,
    anchor: {x: 2, y: 0}
  });
  const hugeToken = fakeToken({
    id: "huge-target",
    scene,
    grid,
    offset: {i: 2, j: 0},
    size: CREATURE_SIZES.HUGE,
    representedFields: huge.fields
  });
  scene.tokens = [hugeToken];
  const area = {
    type: "GridFootprint",
    topology: GRID_TOPOLOGIES.SQUARE,
    fields: [{x: 2, y: 0}, {x: 3, y: 0}, {x: 4, y: 0}]
  };

  const result = adapter.resolveAreaTargetCandidates({footprint: area});

  assert.equal(result.ok, true);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].intersectingFields.length, 3);
});

test("square vertical proof adapts source boundary line placement through existing area targeting", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const sourceExpected = createTokenGridFootprint({size: CREATURE_SIZES.LARGE, topology: GRID_TOPOLOGIES.SQUARE});
  const targetExpected = createTokenGridFootprint({
    size: CREATURE_SIZES.HUGE,
    topology: GRID_TOPOLOGIES.SQUARE,
    anchor: {x: 4, y: -1}
  });
  const sourceToken = fakeToken({id: "dragon", scene, grid, size: CREATURE_SIZES.LARGE, representedFields: sourceExpected.fields});
  const targetToken = fakeToken({
    id: "ogre",
    scene,
    grid,
    offset: {i: 4, j: -1},
    size: CREATURE_SIZES.HUGE,
    representedFields: targetExpected.fields
  });
  const sourceFootprint = adapter.tokenToFootprint(sourceToken);
  const targetFootprint = adapter.tokenToTargetFootprint(targetToken);
  const source = sourceFootprint.footprint;
  const edge = id => source.boundaryVertices.find(vertex => vertex.id === id);
  const placedArea = createLineFootprint({
    originVertex: edge("square-vertex:2,0"),
    directionVertex: {id: "square-vertex:3,0", x: 3, y: 0, incidentFields: []},
    sourceFootprint: source,
    rangeDistance: 30,
    gridDistance: 5
  });
  const result = resolveAreaTargetCandidates({
    footprint: placedArea.footprint,
    tokenFootprints: [targetFootprint.tokenFootprint]
  });

  assert.equal(edge("square-vertex:1,1"), undefined, "the corner inside its space");
  assert.equal(placedArea.ok, true);
  assert.equal(result.ok, true);
  assert.deepEqual(result.candidates.map(target => target.id), [`token:${scene.id}.ogre`]);
  assert.equal(result.candidates[0].intersectingFields.length, 3);
});

test("hex vertical proof adapts source boundary cone placement through existing area targeting", () => {
  const grid = new FakeHexGrid(FOUNDRY_GRID_TYPES.HEXEVENQ);
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const sourceExpected = createTokenGridFootprint({size: CREATURE_SIZES.LARGE, topology: GRID_TOPOLOGIES.HEX});
  const targetExpected = createTokenGridFootprint({
    size: CREATURE_SIZES.HUGE,
    topology: GRID_TOPOLOGIES.HEX,
    anchor: {q: 3, r: 0}
  });
  const sourceToken = fakeToken({id: "wyvern", scene, grid, size: CREATURE_SIZES.LARGE, representedFields: sourceExpected.fields});
  const targetToken = fakeToken({
    id: "giant",
    scene,
    grid,
    offset: fieldToOffset({q: 3, r: 0}, grid),
    size: CREATURE_SIZES.HUGE,
    representedFields: targetExpected.fields
  });
  const sourceFootprint = adapter.tokenToFootprint(sourceToken);
  const targetFootprint = adapter.tokenToTargetFootprint(targetToken);
  const source = sourceFootprint.footprint;
  const origin = boundaryVertexWithOutsideField(source, {q: 2, r: 0});
  const placedArea = createConeFootprint({
    topology: GRID_TOPOLOGIES.HEX,
    originVertex: origin,
    direction: {q: 1, r: 0},
    sourceFootprint: source,
    rangeDistance: 15,
    gridDistance: 5
  });
  const result = resolveAreaTargetCandidates({
    footprint: placedArea.footprint,
    tokenFootprints: [targetFootprint.tokenFootprint]
  });

  assert.equal(origin.external, true);
  assert.equal(placedArea.ok, true);
  assert.equal(result.ok, true);
  assert.deepEqual(result.candidates.map(target => target.id), [`token:${scene.id}.giant`]);
});

test("an area leaves out Tokens on another Level than its source, and keeps those at another elevation", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const token = (id, levelId, elevation=0) => fakeToken({id, scene, grid, levelId, elevation});
  const source = token("source", "ground");
  scene.tokens = [source, token("same", "ground"), token("other-level", "balcony"), token("other-elevation", "ground", 10), token("no-level", null)];
  const footprint = {fields: [{x: 0, y: 0}]};
  const names = options => adapter.resolveAreaTargetCandidates({footprint, ...options}).candidates.map(({metadata}) => metadata.foundry.tokenId);

  assert.deepEqual(names({sourceToken: source}), ["source", "same", "other-elevation", "no-level"]);
  assert.deepEqual(names(), ["source", "same", "other-level", "other-elevation", "no-level"]);
});

test("target candidates keep Foundry disposition as metadata rather than automatic enemy eligibility", () => {
  const grid = new SnappingSquareGrid();
  const scene = fakeScene(grid);
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const token = fakeToken({id: "hostile-looking", scene, grid, disposition: -1});

  const result = adapter.tokenToTargetFootprint(token);
  scene.tokens = [token];
  const {targetSet} = adapter.resolveAreaTargetCandidates({footprint: {fields: [{x: 0, y: 0}]}});

  assert.equal(result.tokenFootprint.disposition, "unknown");
  assert.equal(result.tokenFootprint.metadata.foundry.disposition, -1);
  assert.deepEqual(resolveTargetEligibility(targetSet, {dispositions: ["enemy"]}).candidates.map(({eligibility}) => eligibility.ok), [false]);
});

function boundaryVertexWithOutsideField(footprint, outsideField) {
  const outsideKey = fieldKey(outsideField, footprint.topology);
  return footprint.boundaryVertices.find(vertex => {
    return vertex.incidentFields.some(field => fieldKey(field, footprint.topology) === outsideKey);
  });
}

function fieldToOffset(field, grid) {
  if ( grid.type === FOUNDRY_GRID_TYPES.SQUARE ) return {i: field.x, j: field.y};
  return axialToOffset(field, grid.variant);
}

function occupiedOffsetsForSize({grid, offset, size}) {
  const topology = grid.isHexagonal ? GRID_TOPOLOGIES.HEX : GRID_TOPOLOGIES.SQUARE;
  const anchor = grid.isHexagonal
    ? offsetToAxial(offset, grid.variant)
    : {x: offset.i, y: offset.j};
  const footprint = createTokenGridFootprint({size, topology, anchor});
  return footprint.fields.map(field => fieldToOffset(field, grid));
}

test("square vertices map to their own canvas corners when Foundry's offset i is the row (V14)", () => {
  const scene = fakeScene(new FoundryOrderSquareGrid({size: 100}));
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const field = adapter.pointToField({x: 250, y: 450}).field;
  const corners = Object.fromEntries(gridFieldToGridVertices(field, {scene, grid: scene.grid}).vertices
    .map(vertex => [vertex.id, vertex.metadata.foundry.point]));
  assert.deepEqual(corners, {
    [`square-vertex:${field.x},${field.y}`]: {x: 200, y: 400},
    [`square-vertex:${field.x},${field.y + 1}`]: {x: 300, y: 400},
    [`square-vertex:${field.x + 1},${field.y}`]: {x: 200, y: 500},
    [`square-vertex:${field.x + 1},${field.y + 1}`]: {x: 300, y: 500}
  });
  // A click near the bottom-right corner picks that corner, not a neighbour that once shared its point.
  assert.equal(adapter.pointToVertex({x: 296, y: 507}).vertex.id, `square-vertex:${field.x + 1},${field.y + 1}`);
});

test("a hex offset is read as Foundry's grid counts it, from its Scene alone too", () => {
  const read = [2, 3, 4, 5].map(type => foundryOffsetToGridField({i: 3, j: 4}, {scene: fakeScene(v14HexGrid(type))}).field);
  assert.deepEqual(read, [{q: 3, r: 3}, {q: 2, r: 3}, {q: 4, r: 1}, {q: 4, r: 1}]);
});

/** A Token on Foundry's own square grid (offset `i` the row) at that column and row, filling its rounded sides as V14 does; `walled` spaces are cut off. */
function sizedToken(scene, id, column, row, width, height, {size="medium", disposition=-1, walled=[]}={}) {
  const token = {documentName: "Token", id, parent: scene, x: column * 100, y: row * 100, elevation: 0, width, height, depth: 1, disposition,
    actor: {id, system: {traits: {size}}, statuses: new Set()},
    toObject() { return {x: this.x, y: this.y, elevation: 0, width: this.width, height: this.height, depth: 1}; },
    getCompleteMovementPath: waypoints => waypoints,
    getOccupiedGridSpaceOffsets(data={}) {
      const {i, j} = scene.grid.getOffset({x: data.x ?? this.x, y: data.y ?? this.y});
      const [rows, columns] = [data.height ?? this.height, data.width ?? this.width].map(side => Math.ceil(Math.round(side * 2) / 2));
      return Array.from({length: rows * columns}, (_, index) => ({i: i + Math.floor(index / columns), j: j + (index % columns), k: 0}))
        .filter(offset => !walled.includes(`${offset.i},${offset.j}`));
    }};
  scene.tokens.push(token);
  return token;
}
const sizedScene = () => fakeScene(v14SquareGrid(), {tokens: []});

test("a long or very big Token is measured from every square it fills, its creature size unchanged", () => {
  const feet = (width, height, column, row) => {
    const scene = sizedScene();
    return tokenDistance(sizedToken(scene, "big", 0, 0, width, height), sizedToken(scene, "foe", column, row, 1, 1));
  };
  assert.equal(feet(20, 4, 20, 2), 5, "at the stern of a 20x4 ship");
  assert.equal(feet(20, 4, 10, 4), 5, "along its side");
  assert.equal(feet(4, 20, 2, 20), 5, "a ship drawn upright");
  assert.equal(feet(4, 20, 20, 2), 85, "far off its side");
  assert.equal(feet(6, 6, 6, 5), 5, "touching a 6x6 colossus");
  assert.equal(feet(1, 2, 2, 0), 10, "one empty square from a 1x2 horse");
  assert.equal(feet(1, 2, 0, 2), 5, "behind it");
  assert.equal(feet(1, 1.5, 0, 2), 5, "a half square fills the whole one, as Foundry counts it");

  const scene = sizedScene();
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const ship = sizedToken(scene, "ship", 0, 0, 20, 4);
  const horse = sizedToken(scene, "horse", 0, 6, 1, 2);
  const [deck, rider] = [ship, horse].map(token => adapter.tokenToFootprint(token));
  assert.deepEqual([deck.code, deck.footprint.size, deck.footprint.fields.length], ["OK", "gargantuan", 80]);
  assert.deepEqual([rider.code, rider.footprint.size, rider.footprint.fields.length], ["OK", "large", 2]);
  assert.deepEqual(adapter.resolveAreaTargetCandidates({footprint: {fields: [{x: 3, y: 19}]}}).candidates.map(({metadata}) => metadata.foundry.tokenId),
    ["ship"], "an area at the stern catches it");
});

test("a wall across a deck leaves the ship its whole space, from its own corner", () => {
  const scene = sizedScene();
  const ship = sizedToken(scene, "ship", 3, 2, 20, 4, {walled: ["2,3", "5,22"]});
  const {anchor, footprint} = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(ship);
  assert.deepEqual([anchor, footprint.fields.length], [{x: 2, y: 3}, 80]);
});

test("a Large Token that a wall under its middle stops a pixel short stands where Foundry draws it", () => {
  const scene = sizedScene();
  const bear = sizedToken(scene, "bear", 2.99, 2, 2, 2, {size: "large"});
  // The wall cuts off its right half.
  bear.getOccupiedGridSpaceOffsets = () => [{i: 2, j: 3, k: 0}, {i: 3, j: 3, k: 0}];
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  assert.deepEqual(adapter.tokenToFootprint(bear).anchor, {x: 2, y: 3});
  assert.deepEqual(adapter.tokenToFootprint(bear, {position: {x: 299, y: 200}}).anchor, {x: 2, y: 3});
});

test("a Token of its creature size's own square, or on hexes, keeps that size's space", () => {
  const scene = sizedScene();
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  for ( const [size, side] of [["tiny", 0.5], ["tiny", 1], ["small", 1], ["medium", 1], ["medium", 1.2], ["large", 2], ["huge", 3], ["gargantuan", 4]] ) {
    const {footprint} = adapter.tokenToFootprint(sizedToken(scene, size, 2, 1, side, side, {size}));
    const own = createTokenGridFootprint({size, topology: GRID_TOPOLOGIES.SQUARE, anchor: {x: 1, y: 2}});
    assert.deepEqual([footprint.definition, footprint.fieldKeys], [own.definition, own.fieldKeys], `${size} ${side}`);
  }
  const hexes = fakeScene(v14HexGrid(FOUNDRY_GRID_TYPES.HEXODDR), {tokens: []});
  assert.equal(createFoundryV14TacticalGridAdapter({scene: hexes}).tokenToFootprint(sizedToken(hexes, "horse", 2, 2, 1, 2)).footprint.fields.length, 3);
});

test("a movement state's own sides count, not the Token's", () => {
  const scene = sizedScene();
  const token = sizedToken(scene, "growing", 0, 0, 1, 1);
  const {footprint} = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(token, {position: {x: 100, y: 0, width: 2, height: 3}});
  assert.deepEqual(footprint.fieldKeys, ["square:0,1", "square:0,2", "square:1,1", "square:1,2", "square:2,1", "square:2,2"]);
});

test("a long Token moves by the squares it fills, and keeps others out of them", () => {
  /** Whether `token`'s walk along `steps` (column, row) is allowed. */
  const walks = (token, steps) => {
    const waypoints = steps.map(([column, row]) => ({x: column * 100, y: row * 100}));
    const translated = foundryMovementIntentToMovementPath({tokenDocument: token, scene: token.parent,
      intent: {movementId: "walk", movementKind: "voluntary", origin: token.toObject(), destination: waypoints.at(-1), waypoints}});
    assert.equal(translated.ok, true, translated.reason);
    return evaluateMovementPath(translated.path, {gridDistance: 5, occupancyPolicy: creatureOccupancyPolicy(token)}).valid;
  };
  const south = [[0, 1], [0, 2], [0, 3]];
  const lane = (column, row) => {
    const scene = sizedScene();
    sizedToken(scene, "foe", column, row, 1, 1, {size: "large"});
    return sizedToken(scene, "horse", 0, 0, 1, 2, {disposition: 1});
  };
  assert.equal(walks(lane(1, 2), south), true, "a 1x2 horse passes a foe beside its lane");
  assert.equal(walks(lane(0, 4), south), false, "but not one its hind square would stand on");

  const scene = sizedScene();
  sizedToken(scene, "barge", 0, 0, 20, 4);
  // Huge, since anyone may pass through a creature two sizes larger.
  const pirate = sizedToken(scene, "pirate", 20, 2, 1, 1, {size: "huge", disposition: 1});
  assert.equal(walks(pirate, [[19, 2]]), false, "no one walks into the stern of a 20x4 Token");
  assert.equal(walks(pirate, [[20, 3]]), true, "past it is free");
  assert.equal(walks(scene.tokens[0], [[1, 0]]), false, "nor does it end its move on another");
  assert.equal(walks(scene.tokens[0], [[0, 1]]), true);
});
