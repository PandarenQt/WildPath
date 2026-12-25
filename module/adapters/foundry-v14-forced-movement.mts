import {sceneCollision} from "./foundry-v14-walls.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {outcomeTargets, pushable, pushedTargets, type PushSpec} from "../helpers/forced-movement.mjs";
import {foundryTokenCreatureSize, gridFieldToFoundryOffset} from "./foundry-v14-tactical-grid-adapter.mjs";
import {blink, spaceBeside, teleportDestination, type TeleportToken} from "./foundry-v14-teleport.mjs";
import {foundryPointInRange} from "./foundry-v14-area-placement.mjs";
import {deadCreature, liesOnCreature, ownTurnCombat, planeOf} from "./foundry-v14-creature-tokens.mjs";
import {areaBarsLanding, areaFieldsCenter} from "./foundry-v14-persistent-areas.mjs";
/**
 * Forced movement (G6, areas.md): when an Action with `push` completes, the active GM moves each creature it pushed
 * (a hit, or a failed save) straight away from its source, or toward it (`toward`: a pull), a field at a time. The
 * creature stops at a wall, another creature, or the Scene's edge. It moves as `forced` movement, which spends no
 * Speed and (2024) provokes no Opportunity Attack; a lasting area it is pushed into still sees it enter. A reaction
 * may shorten its own creature's push first (Dwarven Plate: `input.pushReduction`, feet by Token id). A push its user
 * aims (`push.choose`: Telekinesis) walks its one creature the same way toward the landing its user picked
 * (`options.pushTo`, checked by `pushLanding`), stopping there; it may be its user itself (a self-targeted Action). A
 * reaction's aimed push carries the landing its chooser clicked on accepting the offer (`input.pushTo`), checked here.
 * A thrown one (`push.thrown`) sets its creature down on the landing, on the floor, without walking. One out of its area
 * (`push.out`: a fissure's edge, a wall appearing in a creature's space) steps each creature in it out (stepOut). One
 * `from: "area"` is measured from its area's centre; `half` moves those that saved half as far, down to a whole field.
 * `self` moves its source instead, away from (or toward) the nearest creature it would have pushed.
 */

type Data = Record<string, unknown>;
interface Point {x: number; y: number}
interface Offset {i: number; j: number}
export interface PushToken {
  id: string; x: number; y: number; width?: number; height?: number; elevation?: number; level?: string | null; name?: string;
  actor?: unknown; flags?: {wildpath?: {holds?: unknown}};
  parent?: PushScene | null;
  getCenterPoint(position?: Point): Point;
  getSnappedPosition(position?: Point): Point;
  getOccupiedGridSpaceOffsets?(position?: Point): Offset[];
  update(data: Data, operation?: Data): Promise<unknown>;
  object?: {checkCollision?(destination: Point, options: {origin: Point; type: string; mode: string}): boolean} | null;
}
export interface PushScene {
  grid: {isSquare?: boolean; sizeX?: number; sizeY?: number; size?: number; distance?: number};
  dimensions?: {sceneRect?: {contains(x: number, y: number): boolean}};
  levels?: {get(id: string): {elevation?: {bottom?: number | null}} | undefined};
  tokens: Iterable<PushToken> & {get(id: string): PushToken | undefined};
}

const key = (offset: Offset) => `${offset.i}.${offset.j}`;

/**
 * How many fields a straight line `dx`, `dy` pixels long crosses: on a square grid its longer axis's, so a diagonal one
 * crosses diagonals (a push, a drifting area: the areas adapter's driftArea).
 */
export function lineFields(grid: PushScene["grid"], dx: number, dy: number) {
  const [sizeX, sizeY] = [grid.sizeX ?? grid.size ?? 100, grid.sizeY ?? grid.size ?? 100];
  return grid.isSquare ? Math.max(Math.abs(dx) / sizeX, Math.abs(dy) / sizeY) : Math.hypot(dx / sizeX, dy / sizeY);
}

/**
 * The feet `token` has moved straight toward `target` this turn, up to where it stands: the longest last part of its
 * recorded path (V14's `movementHistory`, cleared as its own turn starts) that keeps within half a field of one line,
 * each step bringing it nearer; a teleport ends it. 0 outside its own turn of a started combat, where no path is kept.
 * shortcut: a push or a pull on its own turn counts as its own movement; upgrade by recording each step's movementKind.
 */
export function movedToward(token: (PushToken & {movementHistory?: Array<Point & {action?: string}>}) | null | undefined,
  target: PushToken | null | undefined): number {
  const grid = token?.parent?.grid;
  const path = token?.movementHistory ?? [];
  if ( !grid || !target || (path.length < 2) || !ownTurnCombat(token as never) ) return 0;
  const goal = target.getCenterPoint();
  const points = path.map(point => token!.getCenterPoint(point));
  const end = points.at(-1)!;
  const field = grid.sizeX ?? grid.size ?? 100;
  const away = (point: Point) => Math.hypot(point.x - goal.x, point.y - goal.y);
  let feet = 0;
  for ( let from = points.length - 2; from >= 0; from-- ) {
    if ( (path[from + 1]!.action === "blink") || !(away(points[from]!) > away(points[from + 1]!)) ) break;
    const [dx, dy] = [end.x - points[from]!.x, end.y - points[from]!.y];
    const straight = points.slice(from + 1, -1).every(point =>
      Math.abs((dx * (point.y - points[from]!.y)) - (dy * (point.x - points[from]!.x))) <= ((field * 0.51) * Math.hypot(dx, dy)));
    if ( straight ) feet = lineFields(grid, dx, dy) * (Number(grid.distance) || 5);
  }
  return feet;
}

/**
 * Where `token` ends up, pushed `fields` fields from `from` (or pulled toward it). Each step is one field along the
 * line between them: on a square grid the longer axis moves a whole field, so a diagonal push crosses diagonals.
 * `until` (a chosen landing's top-left, `from` its centre): it stops there rather than walking on past it.
 */
export function forcedDestination(token: PushToken, from: Point, fields: number, {toward=false, blocked, until}: {toward?: boolean;
  blocked: (origin: Point, destination: Point, position: Point, from: Point) => boolean; until?: Point}): Point | null {
  const centre = token.getCenterPoint();
  const [dx, dy] = toward ? [from.x - centre.x, from.y - centre.y] : [centre.x - from.x, centre.y - from.y];
  const scale = lineFields(token.parent!.grid, dx, dy);
  if ( !scale ) return null;
  let position = {x: token.x, y: token.y};
  const last = until ? Math.min(fields, Math.ceil(scale)) : fields;
  for ( let step = 1; step <= last; step++ ) {
    const next = token.getSnappedPosition({x: token.x + ((dx / scale) * step), y: token.y + ((dy / scale) * step)});
    if ( (next.x === position.x) && (next.y === position.y) ) continue;
    if ( blocked(token.getCenterPoint(position), token.getCenterPoint(next), next, position) ) break;
    position = next;
    if ( until && (position.x === until.x) && (position.y === until.y) ) break;
  }
  return ((position.x === token.x) && (position.y === token.y)) ? null : position;
}

/**
 * Whether a forced step of `token` to `position` (its top left; `origin` to `destination` its centre's path) is stopped:
 * by the Scene's edge, a wall (on any Scene, viewed or not: foundry-v14-walls.mts), or another creature's space (one on
 * another plane, planeOf, holds none). The `except` Tokens' spaces don't stop it (a carrier the creature moves along
 * with: foundry-v14-carry.mts). Given the top left it steps `from`, a lasting area whose `bars` judge forced moves stops
 * it at its edge as a wall would (areaBarsLanding: Antilife Shell against a Shove), unless the area is attached to an
 * `except` Token (its carrier's own emanation moves with it).
 */
export function forcedStepBlocker(scene: PushScene, token: PushToken, {collides=sceneCollision(scene as never), except=[]}:
  {collides?: ReturnType<typeof sceneCollision>; except?: readonly PushToken[]} = {}) {
  const plane = (other: PushToken) => planeOf(other.actor as {statuses?: Iterable<string> | null} | null | undefined);
  // A hold's body lying on its creature (foundry-v14-holders, `holds`) holds no space.
  const others = new Set([...scene.tokens].filter(other => (other !== token) && !except.includes(other) && (plane(other) === plane(token))
    && !liesOnCreature(other))
    .flatMap(other => (other.getOccupiedGridSpaceOffsets?.() ?? []).map(key)));
  return (origin: Point, destination: Point, position: Point, from?: Point) =>
    !(scene.dimensions?.sceneRect?.contains(destination.x, destination.y) ?? true)
    || Boolean(collides(origin, destination, {type: "move"}))
    || (token.getOccupiedGridSpaceOffsets?.(position) ?? []).some(offset => others.has(key(offset)))
    || Boolean(from && areaBarsLanding(token as never, position, "forced", {from, along: except}));
}

/**
 * Whether `token` may be pushed to the field at `point` by an Action whose `push` its user aims (`choose`), as the
 * client's placement and the authority both judge it: a free field on the Scene within `distance` feet of it (as a
 * teleport's landing), within the Action's range of `sourceToken` too with `inRange`, and with `choose: "line"` one on
 * the straight line through `sourceToken`, toward or away ("5 feet toward or away from you"), and one its walk reaches
 * (no creature or wall on the straight way). With `seen`, one `sourceToken` sees (no sight-blocking wall between their
 * centres). A `thrown` creature flies: `distance` is from `sourceToken`, nothing on the way stops it, and a field with
 * creatures on the ground (`occupants`) puts it in the nearest free space beside (Q106 (a) and (d) defaults; refused
 * when none is free, or on its thrower). A lasting area whose `bars` judge forced moves refuses a walk or a throw across
 * its edge (forcedStepBlocker, areaBarsLanding). A refusal is a lang key.
 */
export function pushLanding({token, sourceToken, point, push, definition}: {token: (PushToken & TeleportToken) | null;
  sourceToken: PushToken | null; point: Point; push: PushSpec; definition: Parameters<typeof foundryPointInRange>[0]["definition"]}):
  {ok: true; position: Point; occupants?: PushToken[]} | {ok: false; key: string} {
  const landing = teleportDestination({token, point, distance: push.thrown ? Infinity : (Number(push.distance) || 0),
    occupied: Boolean(push.thrown)});
  if ( !landing.ok ) return {ok: false, key: {NoToken: "WILDPATH.PUSH.NoTarget", OutOfRange: "WILDPATH.PUSH.OutOfRange",
    Occupied: "WILDPATH.TELEPORT.Occupied", OffScene: "WILDPATH.TELEPORT.OffScene"}[landing.code]};
  if ( !sourceToken ) return {ok: false, key: "WILDPATH.PUSH.NoTarget"};
  const scene = token!.parent!;
  const collides = sceneCollision(scene as never);
  // A throw reaches from its thrower's space (footprint distance, as an Action's range), not from its centre.
  const throwReach = {range: {normal: {value: Number(push.distance) || 0}}} as typeof definition;
  // shortcut: sight is walls only, from centre to centre (not darkness, invisibility or each field it covers); upgrade with tokenSees.
  const refusal = (at: Point) => ((push.thrown && !foundryPointInRange({definition: throwReach, sourceToken: sourceToken as never, point: at}))
    ? "WILDPATH.PUSH.OutOfRange"
    : (push.seen && collides(sourceToken.getCenterPoint(), at, {type: "sight"})) ? "WILDPATH.PUSH.NotSeen" : null);
  const at = token!.getCenterPoint(landing.position);
  if ( push.inRange && !foundryPointInRange({definition, sourceToken: sourceToken as never, point}) ) return {ok: false, key: "WILDPATH.PUSH.OutOfReach"};
  const refused = refusal(at);
  if ( refused ) return {ok: false, key: refused};
  if ( push.thrown ) {
    const spaces = new Set((token!.getOccupiedGridSpaceOffsets?.(landing.position) ?? []).map(key));
    const floor = (other: PushToken) => Number(scene.levels?.get(String(other.level))?.elevation?.bottom) || 0;
    // A lasting area whose bars judge forced moves keeps it from landing across its edge, on its floor (areaBarsLanding).
    const barred = (position: Point) => Boolean(areaBarsLanding(token as never, {...position, elevation: floor(token!)}, "forced"));
    if ( barred(landing.position) ) return {ok: false, key: "WILDPATH.TELEPORT.Barred"};
    const statuses = (other: PushToken | null) => (other?.actor as {statuses?: Set<string> | null} | null | undefined)?.statuses ?? null;
    // Only a living creature on its Level and its plane is where it lands (as foundry-v14-occupancy counts them), not a
    // hold's body lying on one.
    const there = [...scene.tokens].filter(other => (other !== token) && !liesOnCreature(other) && ((other.level ?? null) === (token!.level ?? null))
      && !deadCreature({statuses: statuses(other)}) && (planeOf({statuses: statuses(other)}) === planeOf({statuses: statuses(token)}))
      && (other.getOccupiedGridSpaceOffsets?.() ?? []).some(offset => spaces.has(key(offset))));
    if ( there.some(other => other === sourceToken) ) return {ok: false, key: "WILDPATH.TELEPORT.Occupied"};
    // Those in the air above it are not where it lands.
    const occupants = there.filter(other => (Number(other.elevation) || 0) <= floor(other));
    if ( !occupants.length ) return {...landing, occupants};
    // The space beside is one the throw reaches too: within its distance, seen with `seen`, and no wall from the landing.
    const beside = spaceBeside(token!, {getOccupiedGridSpaceOffsets: () => token!.getOccupiedGridSpaceOffsets?.(landing.position) ?? []},
      position => !refusal(token!.getCenterPoint(position)) && !barred(position) && !collides(at, token!.getCenterPoint(position), {type: "move"}));
    return beside ? {ok: true, position: beside, occupants} : {ok: false, key: "WILDPATH.TELEPORT.Occupied"};
  }
  const fields = Math.floor((Number(push.distance) || 0) / (Number(token!.parent?.grid.distance) || 5));
  if ( push.choose === "line" ) {
    const line: Point[] = [];
    // Toward ends at its user's space: the walk (forcedStepBlocker) never passes through it to the far side.
    const source = new Set((sourceToken.getOccupiedGridSpaceOffsets?.() ?? []).map(key));
    for ( const toward of [false, true] ) forcedDestination(token!, sourceToken.getCenterPoint(), fields, {toward,
      blocked: (_origin, _destination, at) => {
        if ( toward && (token!.getOccupiedGridSpaceOffsets?.(at) ?? []).some(offset => source.has(key(offset))) ) return true;
        line.push(at);
        return false;
      }});
    if ( !line.some(at => (at.x === landing.position.x) && (at.y === landing.position.y)) ) return {ok: false, key: "WILDPATH.PUSH.OffLine"};
  }
  // It walks there as afterResolution walks it: a landing a creature or wall on the way would stop it short of is refused,
  // so the click never promises a move the walk does not make.
  const stepBlocked = forcedStepBlocker(token!.parent!, token!);
  let stopped = false;
  forcedDestination(token!, token!.getCenterPoint(landing.position), fields, {toward: true, until: landing.position,
    blocked: (origin, destination, at, from) => (stopped = stepBlocked(origin, destination, at, from))});
  return stopped ? {ok: false, key: "WILDPATH.PUSH.Blocked"} : landing;
}

/**
 * Moves `token` out of `fields` (an area's GridFields) to the nearest free space beside it whose footprint lies wholly
 * outside them and no wall stands between (a creature a new wall appears on: "pushed to one side"), as a Blink of
 * `movementKind`. With none, it
 * stays and the GM is told; the landing, or null (also for one already outside them, which stays).
 * shortcut: one ring around its space (spaceBeside), so an area more than a field thick around it leaves it there;
 * upgrade to a wider search if play needs it.
 */
export async function stepOut(token: TeleportToken & {name?: string}, fields: readonly unknown[], movementKind: string) {
  const scene = token.parent;
  const offsetOf = gridFieldToFoundryOffset as unknown as (field: unknown, options: {grid: unknown}) => {offset?: Offset};
  const covered = new Set(fields.flatMap(field => {
    const offset = offsetOf(field, {grid: scene?.grid}).offset;
    return offset ? [key(offset)] : [];
  }));
  if ( !(token.getOccupiedGridSpaceOffsets?.() ?? []).some(offset => covered.has(key(offset))) ) return null;
  const collides = sceneCollision(scene as never);
  // A Blink passes walls, so a landing behind one (the next room, solid rock) is refused here.
  const landing = spaceBeside(token, token, position => !(token.getOccupiedGridSpaceOffsets?.(position) ?? [])
    .some(offset => covered.has(key(offset))) && !collides(token.getCenterPoint(), token.getCenterPoint(position), {type: "move"}));
  if ( !landing ) {
    gmNotice("WILDPATH.NOTICE.AreaNoRoom", {name: token.name ?? ""});
    return null;
  }
  await blink(token, landing, movementKind);
  return landing;
}

export function createFoundryForcedMovement({game, logger=console, fromUuid}: {game: {users?: {activeGM?: {id?: string} | null};
  user?: {id?: string}}; logger?: Pick<Console, "warn">; fromUuid: (uuid: string) => Promise<unknown> | unknown}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);

  async function afterResolution({state, options}: {state?: Data; options?: {pushTo?: {tokenId: string; x: number; y: number};
    persistentArea?: {footprint?: {fields?: unknown[]}; more?: {fields?: unknown[]}[]} | null; parentArea?: {fields?: unknown[]} | null;
    areaFootprints?: {footprints: {fields?: unknown[]}[]} | null}}) {
    const definition = state?.actionDefinition as {push?: PushSpec; save?: unknown; attack?: unknown} | undefined;
    // Its own push, or a reaction's rider's on it (Forceful Blow: the creature its attack hit).
    const spec = definition?.push ?? ((state?.input as {riderPush?: PushSpec} | undefined)?.riderPush);
    if ( !spec || !state || !isActiveGM() ) return [];
    const source = await fromUuid(String((state.source as Data | undefined)?.tokenRef ?? "")) as PushToken | null;
    const scene = source?.parent ?? null;
    if ( !source || !scene ) {
      gmNotice("WILDPATH.NOTICE.PushNoToken", {}, undefined, {logger});
      return [];
    }
    const gridDistance = Number(scene.grid.distance) || 5;
    const reduction = (state.input as {pushReduction?: Record<string, number>} | undefined)?.pushReduction ?? {};
    const own = source.getCenterPoint();
    const reached = pushedTargets(state, definition ?? {}).map(target => scene.tokens.get(String(target?.tokenId ?? "")));
    const others = spec.self ? reached.filter((token): token is PushToken => Boolean(token) && (token !== source)) : [];
    if ( spec.self && !others.length ) return [];
    // The centres of its area's placements, else of the lasting area whose trigger ran it: each creature moves from (or
    // toward) the one nearest it, and stays when it stands right on it.
    const centres = (spec.from === "area") ? (options?.areaFootprints?.footprints ?? [options?.parentArea ?? {}])
      .flatMap(({fields}) => areaFieldsCenter((fields ?? []) as never, scene as never) ?? []) : spec.self ? others.map(token => token.getCenterPoint()) : [own];
    if ( !centres.length ) {
      gmNotice("WILDPATH.NOTICE.PushNoArea", {}, undefined, {logger});
      return [];
    }
    const away = (token: PushToken, point: Point) => Math.hypot(token.getCenterPoint().x - point.x, token.getCenterPoint().y - point.y);
    const fromOf = (token: PushToken) => centres.reduce((best, point) => ((away(token, point) < away(token, best)) ? point : best));
    const saved = new Set(spec.half ? outcomeTargets(state, definition ?? {}, "success").map(target => String(target?.tokenId ?? "")) : []);
    // An aimed push moves only the creature its user aimed, to where they aimed it; none when nothing was aimed. A
    // reaction's landing (`input.pushTo`) came from its chooser's client, so it is checked as the authority checks an
    // Item's; a refused one moves nobody.
    const offered = (state.input as {pushTo?: {tokenId: string; x: number; y: number}} | undefined)?.pushTo;
    const checked = (spec.choose && !options?.pushTo && offered) ? pushLanding({token: scene.tokens.get(String(offered.tokenId)) as never ?? null,
      sourceToken: source, point: {x: Number(offered.x), y: Number(offered.y)}, push: spec, definition: definition as never}) : null;
    if ( checked && !checked.ok ) gmNotice("WILDPATH.NOTICE.PushLanding", {name: scene.tokens.get(String(offered!.tokenId))?.name ?? ""},
      undefined, {logger});
    const aimed = spec.choose ? (options?.pushTo ?? (checked?.ok ? {tokenId: String(offered!.tokenId), ...checked.position} : null)) : null;
    const distanceOf = (token: PushToken) => away(token, fromOf(token));
    const tokens = spec.self ? [source] : reached
      // An aimed push may move its user itself (a self-targeted Action), and a step out of an area its user too (a caster in
      // its own fissure); any other never moves its source.
      .filter((token): token is PushToken => Boolean(token) && (spec.choose ? (token!.id === aimed?.tokenId) : (spec.out || (token !== source)))
        // The size the before-push window judged (actor size on a 1x1 Token), so nobody asked is left behind, or moved unasked.
        && pushable(foundryTokenCreatureSize(token), spec.maxSize))
      // The farthest moves first when pushed, the nearest when pulled, so none blocks another needlessly.
      .sort((a, b) => (spec.toward ? 1 : -1) * (distanceOf(a) - distanceOf(b)));
    const moved = [];
    const collides = sceneCollision(scene as never);
    // Out of the Action's own lasting area (each of several it placed: persistence.count), else out of the area whose
    // trigger ran it (`parentArea`: a fissure's edge).
    const placed = options?.persistentArea?.footprint?.fields;
    const outOf = placed ? [...placed, ...(options?.persistentArea?.more ?? []).flatMap(footprint => footprint.fields ?? [])]
      : (options?.parentArea?.fields ?? []);
    for ( const token of tokens ) {
      // Out of an area: to the nearest free space beside it (Q142 default), one outside it already staying.
      if ( spec.out ) {
        if ( await stepOut(token as never, outOf, "forced") ) moved.push(token);
        continue;
      }
      // Thrown: set down on its landing (Q42: "not in the air"), so only an area there sees it arrive (Q106 (c) default).
      if ( spec.thrown && aimed ) {
        await blink(token, {x: aimed.x, y: aimed.y, elevation: Number(scene.levels?.get(String(token.level))?.elevation?.bottom) || 0}, "forced");
        moved.push(token);
        continue;
      }
      const fields = Math.floor(Math.max(((Number(spec.distance) || 0) / (saved.has(token.id) ? 2 : 1)) - (Number(reduction[token.id]) || 0), 0) / gridDistance);
      if ( !fields ) continue;
      const blocked = forcedStepBlocker(scene, token, {collides});
      const destination = aimed ? forcedDestination(token, token.getCenterPoint({x: aimed.x, y: aimed.y}), fields,
        {toward: true, blocked, until: {x: aimed.x, y: aimed.y}}) : forcedDestination(token, fromOf(token), fields, {toward: spec.toward === true, blocked});
      if ( !destination ) continue;
      await token.update({...destination}, {wildpath: {movementKind: "forced"}});
      moved.push(token);
    }
    return moved;
  }

  return {afterResolution};
}
