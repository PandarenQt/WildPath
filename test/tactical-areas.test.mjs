import {test} from "node:test";
import assert from "node:assert/strict";
import {
  CREATURE_SIZES,
  GRID_TOPOLOGIES,
  createTokenGridFootprint,
  fieldDistance,
  fieldKey,
  footprintDistance,
  getGridDirections,
  offsetGridField
} from "../module/helpers/grid-footprints.mjs";
import {
  AREA_SHAPES,
  createConeFootprint,
  createCubeFootprint,
  createLineFootprint,
  createRadialFootprint,
  createWallFootprint,
  cubeCornersAgainst,
  hexCubeCoresAgainst,
  suggestLanes,
  ringSections,
  wallSections
} from "../module/helpers/tactical-areas.mjs";

/** The corner `id` on a footprint's edge, as a cone or line picks its start (foundryAreaFootprint). */
const edge = (footprint, id) => footprint.boundaryVertices.find(vertex => vertex.id === id);
const large = topology => createTokenGridFootprint({size: CREATURE_SIZES.LARGE, topology});

function directionVertexSquare(x, y) {
  return {id: `square-vertex:${x},${y}`, x, y, incidentFields: []};
}

test("radial footprints expand by tactical layers on square and hex grids", () => {
  const square = createRadialFootprint({
    topology: GRID_TOPOLOGIES.SQUARE,
    origin: {x: 0, y: 0},
    radiusDistance: 10,
    gridDistance: 5
  });
  const hex = createRadialFootprint({
    topology: GRID_TOPOLOGIES.HEX,
    origin: {q: 0, r: 0},
    radiusDistance: 10,
    gridDistance: 5
  });

  assert.equal(square.fields.length, 25);
  assert.equal(hex.fields.length, 19);
});

test("a creature's edge has its outer vertices, not the one inside its space", () => {
  const dragon = large(GRID_TOPOLOGIES.SQUARE);
  assert.ok(edge(dragon, "square-vertex:2,0"));
  assert.equal(edge(dragon, "square-vertex:1,1"), undefined);
  assert.equal(dragon.internalVertices[0].id, "square-vertex:1,1");
  assert.equal(edge(dragon, "square-vertex:20,20"), undefined);
});

test("a fixed-length line begins at the selected corner and ignores how far the second click is", () => {
  const dragon = large(GRID_TOPOLOGIES.SQUARE);
  const line = createLineFootprint({
    originVertex: edge(dragon, "square-vertex:2,0"),
    directionVertex: directionVertexSquare(3, 0),
    sourceFootprint: dragon,
    rangeDistance: 30,
    gridDistance: 5
  });
  const occupied = new Set(dragon.fields.map(field => fieldKey(field, GRID_TOPOLOGIES.SQUARE)));

  assert.equal(line.ok, true);
  assert.equal(line.footprint.fields.length, 6);
  assert.equal(line.footprint.fields.every(field => !occupied.has(fieldKey(field, GRID_TOPOLOGIES.SQUARE))), true);
});

test("opposite corners of a Large source are both legal and produce different line footprints", () => {
  const dragon = large(GRID_TOPOLOGIES.SQUARE);
  const [top, bottom] = [0, 2].map(y => createLineFootprint({
    originVertex: edge(dragon, `square-vertex:2,${y}`),
    directionVertex: directionVertexSquare(3, y),
    sourceFootprint: dragon,
    rangeDistance: 30,
    gridDistance: 5
  }));

  assert.equal(top.ok, true);
  assert.equal(bottom.ok, true);
  assert.equal(top.footprint.fields.length, 6);
  assert.equal(bottom.footprint.fields.length, 6);
  assert.notDeepEqual(top.footprint.fieldKeys, bottom.footprint.fieldKeys);
});

test("a hex source's corner supports deterministic line and cone footprints", () => {
  const dragon = createTokenGridFootprint({size: CREATURE_SIZES.HUGE, topology: GRID_TOPOLOGIES.HEX});
  const options = {topology: GRID_TOPOLOGIES.HEX, originVertex: dragon.boundaryVertices[0], direction: {q: 1, r: 0}, sourceFootprint: dragon, gridDistance: 5};
  const line = createLineFootprint({...options, rangeDistance: 30});
  // This corner's outward side is up and to the left; aimed back through the dragon, both leave out its own fields.
  const cone = createConeFootprint({...options, direction: {q: 0, r: -1}, rangeDistance: 15});

  assert.equal(line.footprint.fields.length, 4, "six, two of them the dragon's");
  assert.equal(cone.footprint.fields.length, 9);
});

test("the same cone geometry works with free-vertex-style inputs", () => {
  const originVertex = {
    id: "square-vertex:0,0",
    x: 0,
    y: 0,
    incidentFields: [{x: -1, y: -1}, {x: 0, y: -1}, {x: -1, y: 0}, {x: 0, y: 0}]
  };
  const cone = createConeFootprint({
    topology: GRID_TOPOLOGIES.SQUARE,
    originVertex,
    directionVertex: directionVertexSquare(1, 0),
    rangeDistance: 15,
    gridDistance: 5
  });

  assert.equal(cone.ok, true);
  assert.equal(cone.footprint.fields.length, 9);
  assert.equal(cone.footprint.shape, AREA_SHAPES.CONE);
});

test("a Cube is a square block of fields; one originating from a creature touches its edge without covering it", () => {
  const cube = createCubeFootprint({corner: {x: 2, y: 3}, side: 2});
  assert.deepEqual(cube.fields.map(field => [field.x, field.y]).sort(), [[2, 3], [2, 4], [3, 3], [3, 4]]);
  assert.equal(cube.shape, AREA_SHAPES.CUBE);
  const corners = cubeCornersAgainst([{x: 0, y: 0}], 3);
  assert.equal(corners.length, 5 * 5 - 9, "every 3x3 block touching a 1x1 creature that does not cover it");
  assert.ok(corners.every(({x, y}) => !((x <= 0) && (x + 2 >= 0) && (y <= 0) && (y + 2 >= 0))));
});

test("on hexes an odd Cube is counted from a field, an even one from the three fields at an intersection", () => {
  const corner = [{q: 0, r: 0}, {q: 1, r: 0}, {q: 1, r: -1}];
  const rows = (side, core) => {
    const counts = {};
    for ( const {r} of createCubeFootprint({topology: GRID_TOPOLOGIES.HEX, core, side}).fields ) counts[r] = (counts[r] ?? 0) + 1;
    return Object.keys(counts).sort((a, b) => a - b).map(row => counts[row]);
  };
  assert.deepEqual([rows(1, [corner[0]]), rows(2, corner), rows(3, [corner[0]]), rows(4, corner)], [[1], [1, 2], [2, 3, 2], [2, 3, 4, 3]],
    "never wider than its side");
});

test("on hexes a Cube originating from a creature touches it without covering it, all around", () => {
  const large = [{q: 0, r: 0}, {q: 1, r: 0}, {q: 0, r: 1}];
  for ( const side of [1, 2, 3, 4] ) {
    const cubes = hexCubeCoresAgainst(large, side).map(core => createCubeFootprint({topology: GRID_TOPOLOGIES.HEX, core, side}));
    assert.equal(new Set(cubes.map(cube => cube.fieldKeys.join())).size, cubes.length, "each place once");
    assert.ok(cubes.every(cube => footprintDistance({topology: GRID_TOPOLOGIES.HEX, fields: large}, cube) === 1), `${side} wide`);
  }
  assert.deepEqual([1, 2, 3].map(side => hexCubeCoresAgainst([{q: 0, r: 0}], side).length), [6, 18, 12],
    "its neighbors; the outer corners of those; the ring beyond them");
});

test("on hexes a wall is a straight line of fields, each beside the last, for its whole length", () => {
  const wall = (end, length, thickness) => createWallFootprint({topology: GRID_TOPOLOGIES.HEX, start: {q: 2, r: 2}, end, length, thickness}).fields;
  assert.deepEqual(wall({q: 3, r: 2}, 4), [{q: 2, r: 2}, {q: 3, r: 2}, {q: 4, r: 2}, {q: 5, r: 2}]);
  assert.equal(wall({q: 2, r: 2}, 4).length, 1, "no direction");
  for ( const end of [{q: 5, r: 0}, {q: 1, r: 4}, {q: -4, r: 3}, {q: 3, r: 6}, {q: 4, r: -2}] ) {
    const fields = wall(end, 12);
    const far = field => fieldDistance({q: 2, r: 2}, field, GRID_TOPOLOGIES.HEX);
    assert.deepEqual(fields.map(far).sort((a, b) => a - b), Array.from({length: 12}, (_, i) => i), "one field a step");
    assert.ok(fields.some(field => (field.q === end.q) && (field.r === end.r)), "through the second point");
    const sections = wallSections(fields, 2);
    assert.deepEqual(sections.map(section => section.length), [2, 2, 2, 2, 2, 2]);
    assert.ok(sections.every(([a, b]) => fieldDistance(a, b, GRID_TOPOLOGIES.HEX) === 1), "a section's fields are adjacent");
  }
  const thick = wall({q: 9, r: 2}, 6, 3);
  assert.equal(thick.length, 18);
  assert.deepEqual([...new Set(thick.map(field => field.r))].sort(), [1, 2, 3], "one row to each side");
  assert.deepEqual(wallSections(thick, 2).map(section => section.length), [6, 6, 6], "a section cuts across the whole thickness");
});

test("a wall runs from its start toward the second point, at any angle, for its whole length", () => {
  const straight = createWallFootprint({start: {x: 0, y: 0}, end: {x: 0, y: 2}, length: 4});
  assert.deepEqual(straight.fields.map(field => [field.x, field.y]), [[0, 0], [0, 1], [0, 2], [0, 3]], "past the second point, to its length");
  const slanted = createWallFootprint({start: {x: 0, y: 0}, end: {x: 2, y: 4}, length: 5});
  assert.equal(slanted.fields.length, 5);
  assert.deepEqual(slanted.fields.map(field => field.y).sort((a, b) => a - b), [0, 1, 2, 3, 4], "one field a step");
});

test("a radial area with a width is hollow: only its fields farther than its size less its width (a ring, a globe)", () => {
  const ring = createRadialFootprint({origin: {x: 0, y: 0}, radiusDistance: 30, widthDistance: 5, gridDistance: 5});
  assert.equal(ring.fields.length, (13 * 13) - (11 * 11), "the outer row of a 13x13 block");
  assert.ok(ring.fields.every(({x, y}) => Math.max(Math.abs(x), Math.abs(y)) === 6), "its inside left out");
  const thick = createRadialFootprint({origin: {x: 0, y: 0}, radiusDistance: 30, widthDistance: 10, gridDistance: 5});
  assert.equal(thick.fields.length, (13 * 13) - (9 * 9), "two rows thick");
  const shell = createRadialFootprint({origin: {x: 0, y: 0}, radiusDistance: 15, widthDistance: 1, gridDistance: 5});
  assert.ok(shell.fields.length && shell.fields.every(({x, y}) => Math.max(Math.abs(x), Math.abs(y)) === 3), "a thin shell is one ring of fields");
  const hex = createRadialFootprint({topology: GRID_TOPOLOGIES.HEX, origin: {q: 0, r: 0}, radiusDistance: 10, widthDistance: 5, gridDistance: 5});
  assert.equal(hex.fields.length, 19 - 7, "a hex ring");
  // Its size and its inside flooring to one layer keep its outer row, not nothing.
  const globe = createRadialFootprint({origin: {x: 0, y: 0}, radiusDistance: 15, widthDistance: 5, gridDistance: 10});
  assert.equal(globe.fields.length, 9 - 1, "Prismatic Wall's globe on a 10-ft grid: a 3x3 block less its middle");
  assert.equal(createRadialFootprint({origin: {x: 0, y: 0}, radiusDistance: 12, widthDistance: 1, gridDistance: 5}).fields.length, 25 - 9);
  assert.equal(createRadialFootprint({origin: {x: 0, y: 0}, radiusDistance: 30, gridDistance: 5}).fields.length, 13 * 13, "no width, filled");
});

test("a thick wall grows across its main axis only, so its length stays its own", () => {
  const along = createWallFootprint({start: {x: 0, y: 0}, end: {x: 5, y: 0}, length: 60, thickness: 10});
  assert.equal(along.fields.length, 600);
  assert.deepEqual([Math.min(...along.fields.map(f => f.x)), Math.max(...along.fields.map(f => f.x))], [0, 59], "300 feet long, not longer");
  assert.deepEqual([Math.min(...along.fields.map(f => f.y)), Math.max(...along.fields.map(f => f.y))], [-4, 5], "4 fields to one side, 5 to the other");
  const down = createWallFootprint({start: {x: 3, y: 3}, end: {x: 3, y: 0}, length: 2, thickness: 3});
  assert.deepEqual(down.fields.map(f => [f.x, f.y]).sort(), [[2, 2], [2, 3], [3, 2], [3, 3], [4, 2], [4, 3]], "a wall along y grows along x");
  assert.equal(createWallFootprint({start: {x: 0, y: 0}, end: {x: 0, y: 2}, length: 4, thickness: 1}).fields.length, 4, "one field thick, as before");
});

test("a wall's sections: its fields in order from its start, so many to a section, the last perhaps shorter", () => {
  const wall = createWallFootprint({start: {x: 0, y: 0}, end: {x: 0, y: 1}, length: 20}).fields;
  const sections = wallSections(wall, 2);
  assert.equal(sections.length, 10, "100 feet in 10-foot sections on a 5-foot grid");
  assert.deepEqual(sections[1], [{x: 0, y: 2}, {x: 0, y: 3}], "the second section is the wall's third and fourth fields");
  assert.deepEqual(wallSections(wall.slice(0, 3), 2).map(section => section.length), [2, 1]);
  assert.deepEqual(wallSections(wall.slice(0, 3), 0).map(section => section.length), [1, 1, 1], "at least one field a section");
  // Across a change in digit count the footprint's string-sorted fields run 10..14, 9: each section is still adjacent.
  const across = createWallFootprint({start: {x: 9, y: 5}, end: {x: 20, y: 5}, length: 6}).fields;
  assert.deepEqual(wallSections(across, 2).map(section => section.map(field => field.x)), [[9, 10], [11, 12], [13, 14]]);
  // A slanted wall rising as it goes right: ordered by x, its longer axis, not by y.
  const slanted = createWallFootprint({start: {x: 8, y: 12}, end: {x: 12, y: 10}, length: 5}).fields;
  assert.deepEqual(wallSections(slanted, 2).map(section => section.map(field => [field.x, field.y])),
    [[[8, 12], [9, 12]], [[10, 11], [11, 11]], [[12, 10]]]);
  // A thick wall's section is so many steps along it, across its whole thickness.
  const thick = createWallFootprint({start: {x: 0, y: 0}, end: {x: 5, y: 0}, length: 4, thickness: 3}).fields;
  assert.deepEqual(wallSections(thick, 2).map(section => [...new Set(section.map(field => field.x))]), [[0, 1], [2, 3]]);
  assert.deepEqual(wallSections(thick, 2).map(section => section.length), [6, 6]);
});

test("a ring's sections: arcs of about the size asked for, each in one piece, every field in one", () => {
  const near = (a, b) => ("q" in a) ? Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r)) === 1
    : Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) === 1;
  for ( const [topology, origin, widthDistance, count] of [["square", {x: 9, y: 9}, 5, 16], ["square", {x: 9, y: 9}, 10, 14], ["hex", {q: 4, r: 4}, 5, 12]] ) {
    const {fields} = createRadialFootprint({topology, origin, radiusDistance: 20, gridDistance: 5, widthDistance});
    const sections = ringSections(fields, 2, widthDistance / 5);
    assert.equal(sections.length, count, `${topology} ${widthDistance}`);
    assert.equal(new Set(sections.flat()).size, fields.length);
    for ( const section of sections ) {
      const joined = [section[0]];
      for ( const field of joined ) joined.push(...section.filter(other => !joined.includes(other) && near(field, other)));
      assert.equal(joined.length, section.length, "one piece");
    }
  }
});

/** A disc of square fields `radius` fields around 0,0; a hex one `radius` steps around 0,0. */
const squareDisc = radius => Array.from({length: (2 * radius) + 1}, (_, i) => i - radius)
  .flatMap(x => Array.from({length: (2 * radius) + 1}, (_, j) => ({x, y: j - radius}))).filter(({x, y}) => (x * x) + (y * y) <= radius * radius);
const hexDisc = radius => Array.from({length: (2 * radius) + 1}, (_, i) => i - radius)
  .flatMap(q => Array.from({length: (2 * radius) + 1}, (_, j) => ({q, r: j - radius})))
  .filter(({q, r}) => Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) <= radius);

test("suggestLanes lays 1 to 6 disjoint bands of whole lanes across a disc, edge to edge, a lane apart", () => {
  const disc = squareDisc(10);
  for ( let count = 1; count <= 6; count++ ) {
    const bands = suggestLanes({fields: disc, gridDistance: 5, width: 10, count});
    assert.equal(bands.length, count, `${count} placed`);
    const keys = bands.flat().map(field => fieldKey(field));
    assert.equal(new Set(keys).size, keys.length, "no field in two bands");
    const rows = bands.map(band => [...new Set(band.map(field => field.y))].sort((a, b) => a - b));
    for ( const [index, band] of bands.entries() ) {
      assert.equal(rows[index].length, 2, "10 feet wide: two lanes");
      assert.equal(band.length, disc.filter(field => rows[index].includes(field.y)).length, "each lane whole: from edge to edge");
      if ( index ) assert.ok(rows[index][0] - rows[index - 1][1] >= 2, "at least one lane between two bands");
    }
  }
  assert.deepEqual(suggestLanes({fields: []}), []);
});

test("suggestLanes keeps the direction whose bands cross the fewest walls, and places fewer bands when they do not fit", () => {
  const disc = squareDisc(10);
  // A wall down column 0: every row and diagonal band crosses it; the columns -5, -4 and 3, 4 do not.
  const bands = suggestLanes({fields: disc, gridDistance: 5, width: 10, count: 2, cost: field => ((field.x === 0) ? 1 : 0)});
  assert.deepEqual(bands.map(band => [...new Set(band.map(field => field.x))].sort((a, b) => a - b)), [[-5, -4], [3, 4]]);
  assert.equal(suggestLanes({fields: squareDisc(2), gridDistance: 5, width: 10, count: 6}).length, 2, "a 10-foot disc fits two");
  const hex = suggestLanes({fields: hexDisc(4), topology: "hex", gridDistance: 5, width: 5, count: 3});
  assert.deepEqual(hex.map(band => [...new Set(band.map(field => field.r))]), [[-3], [0], [3]], "hex: along its own axes, evenly spread");
  assert.deepEqual(suggestLanes({fields: hexDisc(4), topology: "hex", gridDistance: 5, width: 5, count: 2,
    cost: field => ((field.q === 0) ? 1 : 0)}).map(band => [...new Set(band.map(field => field.q))]), [[-2], [2]],
    "the hex direction clear of a wall along q = 0");
});

test("suggestLanes slides its bands off a structure at the area's center, which every direction crosses", () => {
  const disc = squareDisc(10);
  const structure = field => (((Math.abs(field.x) <= 1) && (Math.abs(field.y) <= 1)) ? 1 : 0);
  for ( const count of [1, 3] ) {
    const bands = suggestLanes({fields: disc, gridDistance: 5, width: 10, count, cost: structure});
    assert.equal(bands.length, count);
    assert.equal(bands.flat().filter(structure).length, 0, `${count}: no band over the structure`);
  }
  const [band] = suggestLanes({fields: disc, gridDistance: 5, width: 10, count: 1, cost: structure});
  assert.deepEqual([...new Set(band.map(field => field.y))].sort((a, b) => a - b), [-3, -2], "the smallest slide clear of it");
});

test("a 10-foot-wide line is two lanes centred on its corner, three narrower ones on a diagonal, and two on hexes", () => {
  const line = (dragon, vertexId, direction, widthDistance) => createLineFootprint({topology: dragon.topology, direction, rangeDistance: 30, gridDistance: 5,
    widthDistance, sourceFootprint: dragon, originVertex: edge(dragon, vertexId)}).footprint;
  const square = large(GRID_TOPOLOGIES.SQUARE);
  const wide = line(square, "square-vertex:2,1", {x: 1, y: 0}, 10);
  assert.deepEqual([wide.fields.length, [...new Set(wide.fields.map(field => field.y))].sort()], [12, [0, 1]]);
  assert.equal(line(square, "square-vertex:2,1", {x: 1, y: 0}, 5).fields.length, 6);
  const diagonal = line(square, "square-vertex:2,2", {x: 1, y: 1}, 10);
  assert.deepEqual([...new Set(diagonal.fields.map(field => field.x - field.y))].sort((a, b) => a - b), [-1, 0, 1]);
  assert.equal(diagonal.fields.length, 18);
  const hex = large(GRID_TOPOLOGIES.HEX);
  for ( const {id} of hex.boundaryVertices ) {
    const lanes = line(hex, id, {q: 1, r: 0}, 10);
    const rows = [...new Set(lanes.fields.map(field => field.r))].sort((a, b) => a - b);
    assert.deepEqual([rows.length, rows[1] - rows[0]], [2, 1], id);
    const occupied = new Set(hex.fields.map(field => fieldKey(field, GRID_TOPOLOGIES.HEX)));
    assert.equal(lanes.fields.some(field => occupied.has(fieldKey(field, GRID_TOPOLOGIES.HEX))), false, "none of its source's own fields");
  }
});

/** Fields missing between two of a footprint's along one of the grid's lines. */
function gaps(fields, topology, directions) {
  const inside = new Set(fields.map(field => fieldKey(field, topology)));
  return fields.flatMap(field => directions.flatMap(step => {
    const missing = [];
    let at = offsetGridField(field, step, topology);
    for ( let i = 0; i < 30; i++, at = offsetGridField(at, step, topology) ) {
      if ( inside.has(fieldKey(at, topology)) ) return missing;
      missing.push(at);
    }
    return [];
  })).map(field => fieldKey(field, topology));
}

for ( const topology of Object.values(GRID_TOPOLOGIES) ) {
  test(`a cone on a ${topology} grid keeps to its size, has no holes and leaves its caster out, from every corner in every direction`, () => {
    const directions = getGridDirections(topology, {includeDiagonals: true});
    for ( const size of [CREATURE_SIZES.MEDIUM, CREATURE_SIZES.LARGE, CREATURE_SIZES.HUGE, CREATURE_SIZES.GARGANTUAN] ) {
      const caster = createTokenGridFootprint({size, topology});
      const own = new Set(caster.fields.map(field => fieldKey(field, topology)));
      for ( const originVertex of caster.boundaryVertices ) for ( const direction of directions ) for ( const layers of [1, 3, 6, 12] ) {
        const where = [size, originVertex.id, JSON.stringify(direction), layers].join(" ");
        const options = {topology, originVertex, direction, rangeDistance: layers * 5, gridDistance: 5};
        const {fields} = createConeFootprint({...options, sourceFootprint: caster}).footprint;
        const farthest = Math.max(...fields.map(field => footprintDistance(caster, {topology, fields: [field]})));
        assert.ok(farthest <= layers, `${where}: reaches ${farthest}`);
        assert.equal(fields.some(field => own.has(fieldKey(field, topology))), false, `${where}: covers its caster`);
        assert.deepEqual(gaps(fields, topology, directions).filter(key => !own.has(key)), [], `${where}: a hole`);
        // Without a caster to leave out, 1 field, then 3, then 5.
        assert.equal(createConeFootprint(options).footprint.fields.length, layers * layers, where);
      }
    }
  });
}

for ( const topology of Object.values(GRID_TOPOLOGIES) ) {
  test(`a line on a ${topology} grid starts where a cone does, keeps its length and leaves its caster out, from every corner in every direction`, () => {
    for ( const size of [CREATURE_SIZES.MEDIUM, CREATURE_SIZES.LARGE, CREATURE_SIZES.HUGE] ) {
      const caster = createTokenGridFootprint({size, topology});
      const own = new Set(caster.fields.map(field => fieldKey(field, topology)));
      for ( const originVertex of caster.boundaryVertices ) for ( const direction of getGridDirections(topology, {includeDiagonals: true}) ) {
        const where = [size, originVertex.id, JSON.stringify(direction)].join(" ");
        const options = {topology, originVertex, direction, gridDistance: 5, sourceFootprint: caster};
        const [start] = createConeFootprint({...options, rangeDistance: 5}).footprint.fields;
        const path = Array.from({length: 6}, (_, step) => fieldKey(offsetGridField(start,
          Object.fromEntries(Object.entries(direction).map(([axis, value]) => [axis, value * step])), topology), topology));
        const line = createLineFootprint({...options, rangeDistance: 30}).footprint;
        assert.deepEqual([...line.fieldKeys].sort(), path.filter(key => !own.has(key)).sort(), where);
      }
    }
  });
}

test("a 15-foot cone: straight on squares it is 1, 3 and 5 across, diagonally a 3 by 3 block, on hexes two wedges side by side", () => {
  const square = [{x: 0, y: 0}, {x: 1, y: 0}, {x: 0, y: 1}, {x: 1, y: 1}];
  const cone = (topology, incidentFields, direction) => createConeFootprint({topology, direction, rangeDistance: 15,
    originVertex: {incidentFields}, sourceFootprint: {fields: [incidentFields[0]]}}).footprint.fieldKeys;
  const keys = (topology, fields) => fields.map(([a, b]) => fieldKey(topology === "hex" ? {q: a, r: b} : {x: a, y: b}, topology)).sort();
  const same = (topology, incident, direction, fields) => assert.deepEqual([...cone(topology, incident, direction)].sort(), keys(topology, fields));
  same("square", square, {x: 1, y: 0}, [[1, 0], [2, -1], [2, 0], [2, 1], [3, -2], [3, -1], [3, 0], [3, 1], [3, 2]]);
  same("square", square, {x: 1, y: 1}, [[1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3], [3, 1], [3, 2], [3, 3]]);
  // From either corner of its east side, a cone aimed east starts on the hex to the east.
  for ( const other of [{q: 1, r: -1}, {q: 0, r: 1}] ) same("hex", [{q: 0, r: 0}, other, {q: 1, r: 0}], {q: 1, r: 0},
    [[1, 0], [2, 0], [2, -1], [1, 1], [3, 0], [3, -1], [3, -2], [2, 1], [1, 2]]);
});
