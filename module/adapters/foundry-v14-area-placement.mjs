import { createFoundryV14TacticalGridAdapter, standingAt, tokenBox } from "./foundry-v14-tactical-grid-adapter.mjs";
import { AREA_SHAPES, createConeFootprint, createCubeFootprint, createLineFootprint, createRadialFootprint, createWallFootprint, cubeCornersAgainst, hexCubeCoresAgainst } from "../helpers/tactical-areas.mjs";
import { GRID_TOPOLOGIES, createReachFootprint, feetApart, fieldKey, fieldsToFeet, footprintDistance } from "../helpers/grid-footprints.mjs";
import { deadCreature } from "./foundry-v14-creature-tokens.mjs";
import { floorBetween } from "./foundry-v14-cover.mjs";
import { areaSpares } from "./foundry-v14-hostility.mjs";
// The JS area helpers infer narrow default types; these are the only places their shapes are asserted.
const radialFootprint = createRadialFootprint;
const createCone = createConeFootprint;
const createLine = createLineFootprint;
const reachFootprint = createReachFootprint;
const createCube = createCubeFootprint;
const createWall = createWallFootprint;
const cornersAgainst = cubeCornersAgainst;
const coresAgainst = hexCubeCoresAgainst;
/** Clicks that place this area: none for an emanation, one field for a radial area or a Cube, a corner and a direction otherwise. */
export function areaClickCount(definition) {
    const shape = definition.area?.shape;
    return shape === AREA_SHAPES.EMANATION ? 0 : (((shape === AREA_SHAPES.RADIAL) || (shape === AREA_SHAPES.CUBE)) ? 1 : 2);
}
/**
 * How many areas one use places (`count`: Meteor Swarm's four spheres; `persistence.count` for lasting ones: a Ring of
 * Shooting Stars'), bound by its choice by now, each by its own clicks; 1 without one.
 */
export function areaPlacementCount(definition) {
    const count = Math.trunc(Number(definition.area?.count ?? definition.area?.persistence?.count));
    return (count > 1) ? count : 1;
}
/** The lang key telling the player how to place this area: a wall starts on any field in range, a cone or line on the caster's edge. */
export function areaPlacementHint(definition) {
    if (areaClickCount(definition) === 1)
        return "WILDPATH.AREA.PlaceRadial";
    return definition.area?.shape === AREA_SHAPES.WALL ? "WILDPATH.AREA.PlaceWall" : "WILDPATH.AREA.PlaceFromEdge";
}
/** An Action's range in feet (`normal`, else `distance`); NaN without one. */
const rangeFeet = (definition) => Number(definition.range?.normal?.value ?? definition.range?.distance?.value);
/** Whether `target` lies beyond the Action's range of its caster; never without a range. */
const outOfRange = (definition, source, target, gridDistance) => fieldsToFeet(footprintDistance(source, target), gridDistance) > rangeFeet(definition);
const OUT_OF_RANGE = { ok: false, code: "OutOfRange", reason: "That point is out of range.", needs: "origin" };
/**
 * Whether a canvas point's field, or without a grid the point itself, is within the Action's range of the caster; true when
 * the Action has no range.
 */
export function foundryPointInRange({ definition, sourceToken, point }) {
    if (!Number.isFinite(rangeFeet(definition)))
        return true;
    const adapter = createFoundryV14TacticalGridAdapter({ scene: sourceToken.parent });
    const scene = adapter.getSceneContext();
    if (!scene.ok || !("context" in scene))
        return true;
    const { topology, distance: gridDistance, size, gridless } = scene.context.grid;
    if (gridless) {
        const box = tokenBox(sourceToken);
        if (!box)
            return false;
        // At the caster's own height, as a point on the canvas has none.
        const at = [point.x, point.y].map(pixels => pixels / size * gridDistance);
        return feetApart({ box }, { box: [...at.map(feet => [feet, feet]), box[2]] }, gridDistance) <= rangeFeet(definition);
    }
    const source = adapter.tokenToFootprint(sourceToken);
    const field = adapter.pointToField(point);
    if (!source.ok || !("footprint" in source) || !source.footprint || !field.ok || !field.field)
        return false;
    return !outOfRange(definition, source.footprint, { topology, fields: [field.field] }, gridDistance);
}
/**
 * The grid fields an area Action covers, from the canvas points that placed it. The client's preview and the
 * authority's resolution both call this, so the highlighted fields are exactly the ones that resolve.
 * Radial: `points[0]` picks the center field, within the Action's range of the caster. Cone and line:
 * `points[0]` picks a corner on the caster's Token edge and `points[1]` the direction, and how far up or down it goes
 * (aimedRise) unless that point says `level`.
 */
export function foundryAreaFootprint({ definition, sourceToken, points }) {
    const adapter = createFoundryV14TacticalGridAdapter({ scene: sourceToken.parent });
    const scene = adapter.getSceneContext();
    const grid = (scene.ok && ("context" in scene)) ? scene.context.grid : null;
    if (!grid || grid.gridless)
        return { ok: false, code: "NoGrid", reason: "Areas need a square or hex grid." };
    const { topology, distance: gridDistance } = grid;
    const sourceResult = adapter.tokenToFootprint(sourceToken);
    if (!sourceResult.ok || !("footprint" in sourceResult) || !sourceResult.footprint)
        return { ok: false, code: "NoFootprint", reason: "The caster's Token has no footprint." };
    const source = sourceResult.footprint;
    const shape = definition.area?.shape;
    const size = Number(definition.area?.size?.value) || 0;
    // An emanation surrounds the caster; its own fields are not part of it, unless it `includesSpace` (areaFields).
    if (shape === AREA_SHAPES.EMANATION) {
        const fields = reachFootprint({ source, reachDistance: size, gridDistance,
            includeOccupied: definition.area?.persistence?.includesSpace === true }).fields;
        return { ok: true, footprint: { topology, fields, shape } };
    }
    const [first, second] = points;
    if (!first)
        return { ok: false, code: "NeedOrigin", reason: "Choose where the area starts.", needs: "origin" };
    if (shape === AREA_SHAPES.RADIAL) {
        const fieldResult = adapter.pointToField(first);
        if (!fieldResult.ok || !fieldResult.field)
            return { ok: false, code: "OffGrid", reason: "That point is not on the grid.", needs: "origin" };
        if (outOfRange(definition, source, { topology, fields: [fieldResult.field] }, gridDistance))
            return OUT_OF_RANGE;
        // With a `width`, a hollow ring or globe of that thickness (createRadialFootprint).
        return { ok: true, footprint: radialFootprint({ topology, origin: fieldResult.field, radiusDistance: size, gridDistance,
                widthDistance: Number(definition.area?.width?.value) || 0 }) };
    }
    if (shape === AREA_SHAPES.CUBE)
        return cubeFootprint({ definition, adapter, source, point: first, topology, size, gridDistance });
    if (shape === AREA_SHAPES.WALL)
        return wallFootprint({ definition, adapter, source, points: [first, second], topology, size, gridDistance });
    if ((shape !== AREA_SHAPES.CONE) && (shape !== AREA_SHAPES.LINE))
        return { ok: false, code: "UnsupportedShape", reason: `Unsupported area shape: ${shape}.` };
    const corner = adapter.pointToVertex(first).vertex;
    const originVertex = corner && source.boundaryVertices?.find(vertex => vertex.id === corner.id);
    if (!originVertex)
        return { ok: false, code: "NotOnEdge", reason: "Start the area at a corner on your Token's edge.", needs: "origin" };
    if (!second)
        return { ok: false, code: "NeedDirection", reason: "Choose the area's direction.", needs: "direction" };
    const directionResult = adapter.pointToVertex(second);
    if (!directionResult.ok || !directionResult.vertex)
        return { ok: false, code: "BadDirection", reason: "That direction is not on the grid.", needs: "direction" };
    const options = { topology, originVertex, directionVertex: directionResult.vertex, sourceFootprint: source, rangeDistance: size, gridDistance };
    const area = (shape === AREA_SHAPES.CONE) ? createCone(options)
        : createLine({ ...options, widthDistance: Number(definition.area?.width?.value) || 0 });
    if (!area.ok)
        return { ok: false, code: "BadDirection", reason: area.reason, needs: "direction" };
    // Where it was aimed: the height there, above or below, tilts it (aimedRise).
    const footprint = { ...area.footprint, aim: { x: second.x, y: second.y, ...(second.level ? { level: true } : {}) } };
    return { ok: true, footprint: { ...footprint, fields: aboveGround({ sourceToken, footprint, definition }) } };
}
/** The fields of a cone or line that goes down at a slant which it reaches before it goes into the ground, and any a creature stands in below that ground. */
function aboveGround({ sourceToken, footprint, definition }) {
    const heights = foundryAreaHeights({ sourceToken, footprint, definition });
    if (!((heights.tilt?.slope ?? 0) < 0))
        return footprint.fields;
    const scene = sourceToken.parent;
    const adapter = createFoundryV14TacticalGridAdapter({ scene });
    return footprint.fields.filter(field => {
        const { point } = adapter.fieldToCenterPoint(field);
        const ground = groundHeight(sourceToken, field);
        if (!point || withinHeights(heights, point, { bottom: ground, top: null }, scene))
            return true;
        // A creature in a pit stands below that ground.
        return (heightStanding(sourceToken, footprint.topology, field) ?? ground) < ground;
    });
}
/**
 * A Cube (2024), `size` across. Originating from its caster ("a 15-foot Cube originating from you",
 * a `self` range), it touches the caster's Token on the side toward the click; otherwise it is centered on the click,
 * within range when any of its fields is.
 */
function cubeFootprint({ definition, adapter, source, point, topology, size, gridDistance }) {
    const side = Math.max(1, Math.round(size / gridDistance));
    const fieldResult = adapter.pointToField(point);
    if (!fieldResult.ok || !fieldResult.field)
        return { ok: false, code: "OffGrid", reason: "That point is not on the grid.", needs: "origin" };
    if (topology === GRID_TOPOLOGIES.HEX)
        return hexCubeFootprint({ definition, adapter, source, point, clicked: fieldResult.field, side, gridDistance });
    const clicked = fieldResult.field;
    const cube = (corner) => createCube({ topology, corner, side });
    if (definition.range?.type === "self") {
        // The block touching the caster whose center is nearest the click.
        const centerOf = (corner) => ({ x: corner.x + ((side - 1) / 2), y: corner.y + ((side - 1) / 2) });
        const corners = cornersAgainst(source.fields, side);
        const [best] = corners.sort((a, b) => Math.hypot(centerOf(a).x - clicked.x, centerOf(a).y - clicked.y)
            - Math.hypot(centerOf(b).x - clicked.x, centerOf(b).y - clicked.y));
        return { ok: true, footprint: cube(best) };
    }
    // An odd cube is centered on the clicked field; an even one has no center field, so it is centered on the grid
    // corner nearest the click (a square vertex x, y is the top-left corner of field x, y).
    const vertexResult = (side % 2) ? null : adapter.pointToVertex(point);
    if (vertexResult && (!vertexResult.ok || !vertexResult.vertex))
        return { ok: false, code: "OffGrid", reason: "That point is not on the grid.", needs: "origin" };
    const corner = cube(vertexResult?.vertex ? { x: vertexResult.vertex.x - (side / 2), y: vertexResult.vertex.y - (side / 2) }
        : { x: clicked.x - ((side - 1) / 2), y: clicked.y - ((side - 1) / 2) });
    // Its point (the clicked field) decides its height (areaHeights).
    const footprint = { ...corner, point: clicked };
    return outOfRange(definition, source, footprint, gridDistance) ? OUT_OF_RANGE : { ok: true, footprint };
}
/** cubeFootprint on hexes: an even side is counted from the grid corner nearest the click, as on squares. */
function hexCubeFootprint({ definition, adapter, source, point, clicked, side, gridDistance }) {
    const topology = GRID_TOPOLOGIES.HEX;
    if (definition.range?.type === "self") {
        // The one touching the caster whose center is nearest the click.
        const away = (core) => {
            const centers = core.map(field => adapter.fieldToCenterPoint(field).point);
            const mean = (axis) => centers.reduce((sum, center) => sum + center[axis], 0) / centers.length;
            return Math.hypot(mean("x") - point.x, mean("y") - point.y);
        };
        const best = coresAgainst(source.fields, side).reduce((nearest, core) => (away(core) < away(nearest) ? core : nearest));
        return { ok: true, footprint: createCube({ topology, core: best, side }) };
    }
    const vertex = (side % 2) ? null : adapter.pointToVertex(point).vertex;
    if (vertex === undefined)
        return { ok: false, code: "OffGrid", reason: "That point is not on the grid.", needs: "origin" };
    const footprint = { ...createCube({ topology, core: vertex?.incidentFields ?? [clicked], side }), point: clicked };
    return outOfRange(definition, source, footprint, gridDistance) ? OUT_OF_RANGE : { ok: true, footprint };
}
/**
 * A wall (2024: Wall of Fire, Wall of Thorns, Blade Barrier): it starts on the first clicked field,
 * within range, and runs toward the second for its whole length, in a straight grid path at any angle.
 */
function wallFootprint({ definition, adapter, source, points, topology, size, gridDistance }) {
    const field = (point) => adapter.pointToField(point).field ?? null;
    const start = points[0] ? field(points[0]) : null;
    if (!start)
        return { ok: false, code: "OffGrid", reason: "That point is not on the grid.", needs: "origin" };
    if (outOfRange(definition, source, { topology, fields: [start] }, gridDistance))
        return OUT_OF_RANGE;
    if (!points[1])
        return { ok: false, code: "NeedDirection", reason: "Choose the area's direction.", needs: "direction" };
    const end = field(points[1]);
    if (!end)
        return { ok: false, code: "BadDirection", reason: "That direction is not on the grid.", needs: "direction" };
    // A double click on its start names no direction: it would be one field long.
    if ((size > gridDistance) && (fieldKey(end, topology) === fieldKey(start, topology))) {
        return { ok: false, code: "NeedDirection", reason: "Choose the area's direction.", needs: "direction" };
    }
    // `width` feet thick (Tsunami's 50), at least one field.
    const thickness = Math.max(1, Math.round((Number(definition.area?.width?.value) || 0) / gridDistance));
    return { ok: true, footprint: createWall({ topology, start, end, length: Math.max(1, Math.round(size / gridDistance)), thickness }) };
}
/** Every Token on the caster's Scene and Level that any field of `footprint` touches, dead ones and the caster included. */
export function foundryAreaTokens({ sourceToken, footprint }) {
    const scene = sourceToken.parent;
    const candidates = createFoundryV14TacticalGridAdapter({ scene }).resolveAreaTargetCandidates({ footprint, sourceToken });
    return candidates.candidates.map(candidate => scene.tokens.get(String(candidate.metadata?.foundry?.tokenId))).filter(Boolean);
}
/**
 * Every Token on the caster's Scene and Level that any covered field touches, the caster included (not an emanation's), and
 * (given its `definition`) within the heights the area reaches (areaHeights) and on the side a lasting one acts on
 * (`persistence.affects`: Spirit Guardians' cast spares whom the area spares). Not a dead creature: it is an object (deadCreature).
 */
export function foundryAreaTargetTokens({ sourceToken, footprint, definition = null }) {
    const scene = sourceToken.parent;
    const tokensOn = (covered) => foundryAreaTokens({ sourceToken, footprint: covered });
    // Its `includesSpace` covers the caster's own cells for those sharing them, never for the caster itself (areaCovers).
    const tokens = tokensOn(footprint).filter(token => !deadCreature(token.actor)
        && !((definition?.area?.shape === AREA_SHAPES.EMANATION) && (token.id === sourceToken.id)));
    if (!definition)
        return tokens;
    const gridDistance = Number(scene.grid?.distance) || 5;
    const heights = foundryAreaHeights({ sourceToken, footprint, definition });
    return tokens.filter(token => {
        if (areaSpares(definition.area?.persistence?.affects, sourceToken, token))
            return false;
        const elevation = standingAt(token).elevation;
        return withinHeights(heights, centerOf(token, scene), { bottom: elevation, top: elevation + ((Number(token.depth) || 1) * gridDistance) }, scene);
    });
}
/** The heights a placed area reaches: whom it targets and which lasting areas it meets (`reach`) are judged by them alike. */
export function foundryAreaHeights({ sourceToken, footprint, definition }) {
    const scene = sourceToken.parent;
    const gridDistance = Number(scene.grid?.distance) || 5;
    // A cone or line (aimed) is level with its caster, or tilted from it, whatever stands at its corner.
    const point = (footprint.aim ? null : (footprint.point ?? footprint.origin));
    const pointHeight = point ? fieldHeight(sourceToken, footprint.topology, point) : 0;
    const { bottom, top } = areaHeights({ definition, sourceToken, pointHeight, gridDistance,
        ground: point ? groundHeight(sourceToken, point, pointHeight) : 0 });
    const { rise, across } = aimedRise({ footprint, sourceToken });
    // No farther up or down than it is long: distance counts height as any other direction.
    const length = Number(definition.area?.size?.value) || 0;
    const caster = standingAt(sourceToken).elevation;
    const tilt = rise ? { slope: rise / across, ...centerOf(sourceToken, scene),
        reach: { bottom: caster - length, top: caster + ((Number(sourceToken.depth) || 1) * gridDistance) + length } } : null;
    return { bottom, top: Number.isFinite(top) ? top : null, from: point ? pointHeight : standingAt(sourceToken).elevation, ...(tilt ? { tilt } : {}) };
}
/** Whether what stands or lies at `point`, from `bottom` to `top` (null: without end), is within an area's heights there. */
export function withinHeights(heights, point, { bottom, top }, scene) {
    const { tilt } = heights;
    const rise = tilt ? tilt.slope * feetAcross(tilt, point, scene) : 0;
    const [lowest, highest] = [heights.bottom + rise, (heights.top ?? Infinity) + rise];
    return ((bottom ?? -Infinity) <= Math.min(highest, tilt?.reach.top ?? Infinity)) && ((top ?? Infinity) >= Math.max(lowest, tilt?.reach.bottom ?? -Infinity));
}
/** How far apart two points of the Scene are, in feet. */
const feetAcross = (a, b, { grid }) => (Math.hypot(a.x - b.x, a.y - b.y) / (Number(grid?.size) || 100)) * (Number(grid?.distance) || 5);
const centerOf = (token, { grid }) => {
    const size = Number(grid?.size) || 100;
    return { x: standingAt(token).x + (((Number(token.width) || 1) * size) / 2), y: standingAt(token).y + (((Number(token.height) || 1) * size) / 2) };
};
/**
 * How high the ground of a field is for an area `sourceToken` places on it: the highest floor there at or under `from` (the
 * caster's own height), whatever Level it is drawn on, `from` itself when that is below ground under one, else 0.
 * shortcut: on an empty platform above the caster's feet it is the ground beneath; upgrade if platforms need aiming at.
 */
function groundHeight(sourceToken, field, from = standingAt(sourceToken).elevation) {
    const scene = sourceToken.parent;
    const { point } = createFoundryV14TacticalGridAdapter({ scene }).fieldToCenterPoint(field);
    const floor = point ? scene.testSurfaceCollision?.({ ...point, elevation: from }, { ...point, elevation: 0 }, { type: "sight", mode: "closest" }) : null;
    return floor ? Math.min(floor.elevation, from) : 0;
}
/**
 * The height of the creature standing on a field, the highest of several, also in a pit or under a gallery; null with
 * none. One a floor hides from the caster (upstairs, over the same field) is not what it aims at; `hidden` false leaves out
 * those the GM hid.
 */
function heightStanding(sourceToken, topology, field, { hidden = true } = {}) {
    const standing = foundryAreaTokens({ sourceToken, footprint: { topology, fields: [field] } })
        .filter(token => (hidden || !token.hidden) && !floorBetween(sourceToken, token))
        .map(token => standingAt(token).elevation);
    return standing.length ? Math.max(...standing) : null;
}
const fieldHeight = (sourceToken, topology, field) => heightStanding(sourceToken, topology, field) ?? groundHeight(sourceToken, field);
/** How high the clicked `point` of an area is (areaHeights' `pointHeight`): cover is judged from there. */
export function areaPointHeight(sourceToken, point) {
    const adapter = createFoundryV14TacticalGridAdapter({ scene: sourceToken.parent });
    const { field } = adapter.pointToField(point);
    if (!field)
        return standingAt(sourceToken).elevation;
    return fieldHeight(sourceToken, ("q" in field) ? GRID_TOPOLOGIES.HEX : GRID_TOPOLOGIES.SQUARE, field);
}
/**
 * How far up (or down, below 0) a cone or line goes to the point it was aimed at, `across` feet away, and so how it tilts:
 * from its caster's height to that of the creature standing there, else of the ground (2024: areas are 3D), so a dragon in
 * the air breathes down where it is told to. 0 on the caster's own height, and wherever its player keeps it level (`aim.level`).
 */
export function aimedRise({ footprint, sourceToken }) {
    const { aim } = footprint;
    const level = { rise: 0, across: 0 };
    if (!aim || aim.level)
        return level;
    const scene = sourceToken.parent;
    const adapter = createFoundryV14TacticalGridAdapter({ scene });
    const field = adapter.pointToField(aim).field ?? null;
    if (!field)
        return level;
    // To the field's center, not the exact click: anywhere on it tilts alike, as the preview keeps one result per field.
    const across = feetAcross(centerOf(sourceToken, scene), adapter.fieldToCenterPoint(field).point ?? aim, scene);
    const caster = standingAt(sourceToken).elevation;
    // Its player reads the height it is aimed at, so one the GM hid must not give itself away by it.
    const aimed = heightStanding(sourceToken, footprint.topology, field, { hidden: false }) ?? aimedGround(sourceToken, field);
    return across ? { rise: aimed - caster, across } : level;
}
/**
 * The height of the empty ground of a field a cone or line is aimed at. Where the Scene defines no floors, the bottom of the
 * caster's own Level is the ground it stands on, upstairs or in a cellar.
 * shortcut: past the edge of a balcony that is a Level of its own it stays level; aim at a creature there, or define its floor.
 */
function aimedGround(sourceToken, field) {
    const caster = standingAt(sourceToken).elevation;
    const ground = groundHeight(sourceToken, field);
    const { levels } = sourceToken.parent;
    const bottom = levels?.get?.(String(sourceToken.level))?.elevation?.bottom ?? -Infinity;
    return (Number.isFinite(bottom) && (bottom <= caster) && ((ground < bottom) || (ground > caster))) ? bottom : ground;
}
/**
 * How high an area reaches, in feet. On a grid, 2024's 3D areas count cubes as distance does: a Sphere reaches its
 * radius above and below its point, a Cylinder its `area.height` up from it (down when negative; one of height 0 lies on the ground, a circle or a square), a Cube
 * its side up from it. From its caster (a cone, a line, an emanation, a Cube "originating from you") it is level with
 * the caster. A point is as high as the creature standing on it (`pointHeight`), else the ground or the caster's floor.
 * A cone or line aimed up or down tilts (aimedRise).
 */
export function areaHeights({ definition, sourceToken, pointHeight = 0, gridDistance = 5, ground = 0 }) {
    const shape = definition.area?.shape;
    const size = Number(definition.area?.size?.value) || 0;
    const height = definition.area?.height?.value;
    const caster = standingAt(sourceToken).elevation;
    const casterTop = caster + ((Number(sourceToken.depth) || 1) * gridDistance);
    if (shape === AREA_SHAPES.LINE)
        return { bottom: caster, top: casterTop };
    if ((shape === AREA_SHAPES.CONE))
        return { bottom: caster - (size / 2), top: casterTop + (size / 2) };
    if (shape === AREA_SHAPES.EMANATION)
        return { bottom: caster - size, top: casterTop + size };
    // What lies on the ground (height 0: Earthquake's circle, Grease's square), even aimed at a flying creature's field.
    if ((height != null) && (Number(height) === 0))
        return { bottom: ground, top: ground };
    if (shape === AREA_SHAPES.CUBE) {
        const base = (definition.range?.type === "self") ? caster : pointHeight;
        return { bottom: base, top: base + size };
    }
    // shortcut: a negative height reaches down from its point (Control Water's whirlpool, 25 feet deep), no rule settles it;
    // upgrade if an owner ruling says otherwise.
    if (height != null)
        return { bottom: pointHeight + Math.min(0, Number(height)), top: pointHeight + Math.max(0, Number(height)) };
    // A wall without a height reaches up without end; a Sphere both ways.
    return (shape === AREA_SHAPES.WALL) ? { bottom: pointHeight, top: Infinity } : { bottom: pointHeight - size, top: pointHeight + size };
}
