import {CREATURE_SIZES} from "../../module/helpers/grid-footprints.mjs";
import {FOUNDRY_GRID_TYPES, FOUNDRY_HEX_OFFSET_VARIANTS} from "../../module/adapters/foundry-v14-tactical-grid-adapter.mjs";

/** A square grid whose offset `i` is the column and `j` the row. */
export class FakeSquareGrid {
  constructor({distance=5, units="ft", size=50}={}) {
    Object.assign(this, {type: FOUNDRY_GRID_TYPES.SQUARE, isSquare: true, isHexagonal: false, isGridless: false,
      distance, units, size, sizeX: size, sizeY: size});
  }

  getOffset(point) {
    return {i: Math.floor(Number(point.x) / this.sizeX), j: Math.floor(Number(point.y) / this.sizeY),
      ...(point.elevation != null ? {k: point.elevation} : {})};
  }

  getCenterPoint(offset) {
    return {x: (Number(offset.i) + 0.5) * this.sizeX, y: (Number(offset.j) + 0.5) * this.sizeY,
      ...(offset.k != null ? {elevation: offset.k} : {})};
  }

  getVertices(offset) {
    const x = Number(offset.i) * this.sizeX;
    const y = Number(offset.j) * this.sizeY;
    return [{x, y}, {x: x + this.sizeX, y}, {x: x + this.sizeX, y: y + this.sizeY}, {x, y: y + this.sizeY}];
  }

  getAdjacentOffsets({i, j}) {
    return [{i, j: j - 1}, {i: i + 1, j}, {i, j: j + 1}, {i: i - 1, j}];
  }
}

const squaredDistance = (a, b) => ((Number(a.x) - Number(b.x)) ** 2) + ((Number(a.y) - Number(b.y)) ** 2);

/** One that snaps a point to its field's nearest corner; without `getSnappedPoint` the adapter keeps the point as it is. */
export class SnappingSquareGrid extends FakeSquareGrid {
  getSnappedPoint(point) {
    return this.getVertices(this.getOffset(point)).sort((a, b) => squaredDistance(a, point) - squaredDistance(b, point))[0];
  }
}

const HEX_DIRECTIONS = [{q: 1, r: 0}, {q: 1, r: -1}, {q: 0, r: -1}, {q: -1, r: 0}, {q: -1, r: 1}, {q: 0, r: 1}];

/** A hex grid of any of Foundry's four offset types; `useCubeMethods` gives it Foundry's own conversions, counted. */
export class FakeHexGrid {
  constructor(type, {distance=5, units="ft", size=50, useCubeMethods=false}={}) {
    Object.assign(this, {type, isSquare: false, isHexagonal: true, isGridless: false,
      columns: type === FOUNDRY_GRID_TYPES.HEXODDQ || type === FOUNDRY_GRID_TYPES.HEXEVENQ,
      even: type === FOUNDRY_GRID_TYPES.HEXEVENR || type === FOUNDRY_GRID_TYPES.HEXEVENQ,
      distance, units, size, sizeX: size, sizeY: size, offsetToCubeCalls: 0, cubeToOffsetCalls: 0});
    if ( useCubeMethods ) {
      this.offsetToCube = offset => {
        this.offsetToCubeCalls += 1;
        return {...offsetToAxial(offset, this.variant), s: null};
      };
      this.cubeToOffset = cube => {
        this.cubeToOffsetCalls += 1;
        return axialToOffset(cube, this.variant);
      };
    }
  }

  get variant() {
    if ( this.columns ) return this.even ? FOUNDRY_HEX_OFFSET_VARIANTS.EVEN_Q : FOUNDRY_HEX_OFFSET_VARIANTS.ODD_Q;
    return this.even ? FOUNDRY_HEX_OFFSET_VARIANTS.EVEN_R : FOUNDRY_HEX_OFFSET_VARIANTS.ODD_R;
  }

  getOffset(point) {
    return {i: Math.floor(Number(point.x) / this.sizeX), j: Math.floor(Number(point.y) / this.sizeY)};
  }

  getCenterPoint(offset) {
    return {x: (Number(offset.i) + 0.5) * this.sizeX, y: (Number(offset.j) + 0.5) * this.sizeY};
  }

  getVertices(offset) {
    const center = this.getCenterPoint(offset);
    return Array.from({length: 6}, (_, index) => {
      const angle = (Math.PI / 3) * index;
      return {x: center.x + (Math.cos(angle) * this.sizeX * 0.5), y: center.y + (Math.sin(angle) * this.sizeY * 0.5)};
    });
  }

  getAdjacentOffsets(offset) {
    const {q, r} = offsetToAxial(offset, this.variant);
    return HEX_DIRECTIONS.map(direction => axialToOffset({q: q + direction.q, r: r + direction.r}, this.variant));
  }
}

/** How far the half-field offsets have moved line `line` (a row, or a column on a `-q` grid). */
function hexShift(line, variant) {
  const even = [FOUNDRY_HEX_OFFSET_VARIANTS.EVEN_Q, FOUNDRY_HEX_OFFSET_VARIANTS.EVEN_R].includes(variant);
  if ( !even && ![FOUNDRY_HEX_OFFSET_VARIANTS.ODD_Q, FOUNDRY_HEX_OFFSET_VARIANTS.ODD_R].includes(variant) ) throw new Error(`Unsupported hex variant: ${variant}`);
  return Math.floor((line + (even ? 1 : 0)) / 2);
}
const isColumns = variant => variant === FOUNDRY_HEX_OFFSET_VARIANTS.EVEN_Q || variant === FOUNDRY_HEX_OFFSET_VARIANTS.ODD_Q;

export function offsetToAxial({i, j}, variant) {
  return isColumns(variant) ? {q: i, r: j - hexShift(i, variant)} : {q: i - hexShift(j, variant), r: j};
}

export function axialToOffset({q, r}, variant) {
  return isColumns(variant) ? {i: q, j: r + hexShift(q, variant)} : {i: q + hexShift(r, variant), j: r};
}

/** Whether `data` names a place of its own, as Foundry reads a position given to a Token. */
export const explicitFoundryPosition = data => data && typeof data === "object" && Number.isFinite(Number(data.x)) && Number.isFinite(Number(data.y));

export const tokenGridUnitsForSize = size => ({[CREATURE_SIZES.LARGE]: 2, [CREATURE_SIZES.HUGE]: 3, [CREATURE_SIZES.GARGANTUAN]: 4})[size] ?? 1;

export function fakeScene(grid, {id="scene-a", uuid=`Scene.${id}`, name="Test Scene", tokens=[]}={}) {
  return {id, uuid, name, grid, tokens,
    dimensions: {distance: grid.distance, units: grid.units, size: grid.size, sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 1000,
      columns: 20, rows: 20}};
}

/** Foundry V14's own square convention on a 100-px, 5-ft grid: offset `i` is the row, `j` the column. */
export const v14SquareGrid = () => ({type: FOUNDRY_GRID_TYPES.SQUARE, isSquare: true, isHexagonal: false, isGridless: false,
  size: 100, sizeX: 100, sizeY: 100, distance: 5, units: "ft",
  getOffset: point => ({i: Math.floor(point.y / 100), j: Math.floor(point.x / 100)}),
  getTopLeftPoint: offset => ({x: offset.j * 100, y: offset.i * 100}),
  getCenterPoint: offset => ({x: (offset.j * 100) + 50, y: (offset.i * 100) + 50}),
  getVertices: ({i, j}) => [{x: j * 100, y: i * 100}, {x: (j + 1) * 100, y: i * 100}, {x: (j + 1) * 100, y: (i + 1) * 100}, {x: j * 100, y: (i + 1) * 100}],
  getAdjacentOffsets: ({i, j}) => [{i: i - 1, j}, {i, j: j + 1}, {i: i + 1, j}, {i, j: j - 1}],
  measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 100 * 5})});
/**
 * One of V14's four hex grids on 100-px, 5-ft cells: offset `i` is the row, `j` the column, whichever way its hexes stand, as its
 * own `offsetToCube` and `cubeToOffset` count them. A point's field is its 100-px square's, so only the topology is Foundry's.
 */
export function v14HexGrid(type) {
  const columns = [FOUNDRY_GRID_TYPES.HEXODDQ, FOUNDRY_GRID_TYPES.HEXEVENQ].includes(type);
  const even = [FOUNDRY_GRID_TYPES.HEXEVENR, FOUNDRY_GRID_TYPES.HEXEVENQ].includes(type);
  const shift = line => (line + ((even ? 1 : -1) * Math.abs(line % 2))) / 2;
  return {...v14SquareGrid(), type, isSquare: false, isHexagonal: true, columns, even,
    offsetToCube: ({i, j}) => { const [q, r] = columns ? [j, i - shift(j)] : [j - shift(i), i]; return {q, r, s: -q - r}; },
    cubeToOffset: ({q, r}) => (columns ? {i: r + shift(q), j: q} : {i: r, j: q + shift(r)})};
}
/** The dimensions of a 30 x 30 field Scene on that grid. */
export const v14Dimensions = () => ({distance: 5, units: "ft", size: 100, sceneX: 0, sceneY: 0, sceneWidth: 3000, sceneHeight: 3000, columns: 30, rows: 30,
  sceneRect: {contains: (x, y) => (x >= 0) && (y >= 0) && (x < 3000) && (y < 3000)}});

/**
 * Gives a fake Scene Foundry's `testSurfaceCollision` (documents/scene.mjs, side "below") over these floors: a Region's
 * surface at `elevation` that stops sight, everywhere but in `hole(x, y)`, on `levels` (every Level without them).
 */
export function withFloors(scene, floors) {
  scene.testSurfaceCollision = (origin, destination, {type, mode="any", level}) => {
    const [lower, upper] = (origin.elevation > destination.elevation) ? [destination, origin] : [origin, destination];
    const hits = floors.filter(floor => (type === "sight") && (!floor.levels || (level === undefined) || floor.levels.includes(level))
      && (floor.elevation > lower.elevation) && (floor.elevation <= upper.elevation)).map(floor => {
      const t = (floor.elevation - lower.elevation) / (upper.elevation - lower.elevation);
      return {floor, x: lower.x + (t * (upper.x - lower.x)), y: lower.y + (t * (upper.y - lower.y)), elevation: floor.elevation};
    }).filter(({floor, x, y}) => !floor.hole?.(x, y));
    if ( mode === "any" ) return hits.length > 0;
    return hits.sort((a, b) => Math.abs(a.elevation - origin.elevation) - Math.abs(b.elevation - origin.elevation))[0] ?? null;
  };
  return scene;
}
