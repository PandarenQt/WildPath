import {boxesOverlap, centreOf, spacesOf, standingAt, tokenBox} from "./foundry-v14-tactical-grid-adapter.mjs";
import {sceneCollision} from "./foundry-v14-walls.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {isUnnamed} from "../helpers/entity-refs.mjs";
import {outcomeTargets, pushDistance, pushFeet, pushable, pushedTargets, type PushImpact, type PushSpec} from "../helpers/forced-movement.mjs";
import {castLevelOf} from "../helpers/action-definitions.mjs";
import {foundryOffsetToGridField, foundryTokenCreatureSize, gridFieldToFoundryOffset} from "./foundry-v14-tactical-grid-adapter.mjs";
import {blink, spaceBeside, teleportDestination, type TeleportToken} from "./foundry-v14-teleport.mjs";
import {rollAmount} from "./foundry-digital-roll-provider.mjs";
import {runAuthorityAction} from "./foundry-v14-automation-dispatcher.mjs";
import {foundryPointInRange} from "./foundry-v14-area-placement.mjs";
import {keepsFlying, standsOnDeck} from "./foundry-v14-falling.mjs";
import {attackSight} from "./foundry-v14-senses.mjs";
import {tokenDistance} from "./foundry-v14-auras.mjs";
import {deadCreature, liesOnCreature, mountOf, ownTurnCombat, planeOf, ridersOf} from "./foundry-v14-creature-tokens.mjs";
import {areaBarsLanding, areaFieldsCenter, areaHeading} from "./foundry-v14-persistent-areas.mjs";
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
 * `self` moves its source instead, away from (or toward) the nearest creature it would have pushed. One `from: "nearest"`
 * is measured from the nearest part of its area; a `random` one goes a rolled way. One a wall or a creature stops short may
 * be hurt by it (`impact`), and what it struck, as Actions the authority runs for its source. How far it goes may depend on
 * its save (pushFeet), and one lifted (`up`) falls from there unless it flies.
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
  getCompleteMovementPath?(waypoints: Point[]): Point[];
  update(data: Data, operation?: Data): Promise<unknown>;
  object?: {checkCollision?(destination: Point, options: {origin: Point; type: string; mode: string}): boolean} | null;
}
export interface PushScene {
  grid: {isSquare?: boolean; isGridless?: boolean; columns?: boolean; sizeX?: number; sizeY?: number; size?: number; distance?: number};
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
  const goal = centreOf(target);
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
 * Walks `token` through `waypoints` as forced movement, one space an update: a longer move may be committed one checkpoint at
 * a time, the rest after its update returns (prepareFoundryReactionCheckpoints), when what follows (a carry, a lift) would run too soon.
 */
export async function walk(token: Pick<PushToken, "x" | "y" | "update">, waypoints: (Point & {elevation?: number})[]) {
  for ( const point of waypoints ) {
    await token.update({...point}, {wildpath: {movementKind: "forced"}});
    const at = standingAt(token);
    if ( (at.x !== point.x) || (at.y !== point.y) ) return;
  }
}

/** How many whole fields a push of `feet` goes: one at least from 5 feet up, on squares larger than that (Q168). */
function pushFields(feet: number, grid: PushScene["grid"]) {
  const fields = Math.floor(Math.max(feet, 0) / (Number(grid.distance) || 5));
  return (fields || grid.isGridless || (feet < 5)) ? fields : 1;
}

/**
 * Where `token` ends up, pushed `fields` fields from `from` (or pulled toward it). Each step is one field along the
 * line between them: on a square grid the longer axis moves a whole field, so a diagonal push crosses diagonals.
 * `until` (a chosen landing's top-left, `from` its centre): it stops there rather than walking on past it. Without a grid
 * it goes a foot at a time, so it ends against what stops it and never jumps a small creature.
 */
export function forcedDestination(token: PushToken, from: Point, fields: number, {toward=false, blocked, until}: {toward?: boolean;
  blocked: (origin: Point, destination: Point, position: Point, from: Point) => boolean; until?: Point}): Point | null {
  const centre = centreOf(token);
  const [dx, dy] = toward ? [from.x - centre.x, from.y - centre.y] : [centre.x - from.x, centre.y - from.y];
  const scale = lineFields(token.parent!.grid, dx, dy);
  if ( !scale ) return null;
  const start = standingAt(token);
  let position = {x: start.x, y: start.y};
  const last = until ? Math.min(fields, Math.ceil(scale)) : fields;
  const {isGridless, distance} = token.parent!.grid;
  const parts = isGridless ? Math.max(Math.ceil(Number(distance) || 5), 1) : 1;
  for ( let step = 1; step <= last * parts; step++ ) {
    const along = (isGridless && until) ? Math.min(step / parts, scale) : step / parts;
    const next = token.getSnappedPosition({x: start.x + ((dx / scale) * along), y: start.y + ((dy / scale) * along)});
    if ( (next.x === position.x) && (next.y === position.y) ) continue;
    if ( blocked(token.getCenterPoint(position), token.getCenterPoint(next), next, position) ) break;
    position = next;
    if ( until && (position.x === until.x) && (position.y === until.y) ) break;
  }
  return ((position.x === start.x) && (position.y === start.y)) ? null : position;
}

/** The Tokens whose spaces stop a forced step of `token`: the living on its plane (as occupancy counts them), without `except`. */
function inTheWay(scene: PushScene, token: PushToken, except: readonly PushToken[] = []) {
  const creature = (other: PushToken) => other.actor as {statuses?: Iterable<string> | null; type?: string} | null | undefined;
  // A vehicle is a deck to stand on (its `occupancy.share`), as in a move of one's own. A hold's body lying on its creature (foundry-v14-holders, `holds`) holds no space.
  return [...scene.tokens].filter(other => (other !== token) && !except.includes(other) && (creature(other)?.type !== "vehicle")
    && (planeOf(creature(other)) === planeOf(creature(token))) && !deadCreature(creature(other)) && !liesOnCreature(other));
}

/**
 * On a Scene without a grid, where no creature has fields: which of `others` `token` would overlap with its top left at a
 * position (boxesOverlap). None on a grid.
 */
function overlapping(scene: PushScene, token: PushToken, others: readonly PushToken[]) {
  if ( !scene.grid.isGridless ) return () => [];
  const boxes = others.map(other => [other, tokenBox(other)] as const);
  return (position: Point) => {
    const own = tokenBox(token, position);
    return boxes.filter(([, box]) => boxesOverlap(own, box)).map(([other]) => other);
  };
}

/** The living creatures on whose space `token` stands now, at its height: those it came down on. None beside its own mount or riders. */
export function creaturesUnder(token: PushToken): PushToken[] {
  const scene = token.parent;
  if ( !scene?.grid ) return [];
  const at = standingAt(token);
  const spaces = new Set(spacesOf(token).map(key));
  const inWay = inTheWay(scene, token, [mountOf(token as never), ...ridersOf(token as never)] as never);
  const under = overlapping(scene, token, inWay)(at);
  return inWay.filter(other => ((other.level ?? null) === (token.level ?? null)) && (Math.abs(standingAt(other).elevation - at.elevation) < 5)
    && (under.includes(other) || spacesOf(other).some(offset => spaces.has(key(offset)))));
}

/**
 * Whether a forced step of `token` to `position` (its top left; `origin` to `destination` its centre's path) is stopped:
 * by the Scene's edge, a wall (on any Scene, viewed or not: foundry-v14-walls.mts), or another creature's space (a dead one
 * and one on another plane, planeOf, hold none). The `except` Tokens' spaces don't stop it (a carrier the creature moves along
 * with: foundry-v14-carry.mts). Given the top left it steps `from`, a lasting area whose `bars` judge forced moves stops
 * it at its edge as a wall would (areaBarsLanding: Antilife Shell against a Shove), unless the area is attached to an
 * `except` Token (its carrier's own emanation moves with it).
 */
export function forcedStepBlocker(scene: PushScene, token: PushToken, {collides=sceneCollision(scene as never, {token}), except=[]}:
  {collides?: ReturnType<typeof sceneCollision>; except?: readonly PushToken[]} = {}) {
  const creatures = inTheWay(scene, token, except);
  const others = new Set(creatures.flatMap(other => spacesOf(other).map(key)));
  const overlapped = overlapping(scene, token, creatures);
  return (origin: Point, destination: Point, position: Point, from?: Point) =>
    !(scene.dimensions?.sceneRect?.contains(destination.x, destination.y) ?? true)
    || Boolean(collides(origin, destination, {type: "move"}))
    || (token.getOccupiedGridSpaceOffsets?.(position) ?? []).some(offset => others.has(key(offset)))
    || (overlapped(position).length > 0)
    || Boolean(from && areaBarsLanding(token as never, position, "forced", {from, along: except}));
}

/**
 * Whether `viewer`'s creature sees the space `token` would fill at `position`, as it sees a creature there (attackSight):
 * by the light and fog on it now, `token`'s own light still where it stands, and the viewer's senses. Walls aside.
 */
function seesPlace(viewer: PushToken, token: PushToken, position: Point & {elevation: number}): boolean {
  const {parent, level, width, height} = token;
  const at = {...position, width, height};
  const place = {id: "", parent, level, ...at, _source: at, actor: {}, getCenterPoint: (there: Point = at) => token.getCenterPoint(there),
    getOccupiedGridSpaceOffsets: (there: Point = at) => token.getOccupiedGridSpaceOffsets?.(there) ?? []};
  return attackSight({attacker: viewer.actor as never, target: place.actor as never, attackerToken: viewer as never, targetToken: place as never,
    distance: tokenDistance(viewer as never, place as never)}).seesTarget;
}

/**
 * Whether `token` may be pushed to the field at `point` by an Action whose `push` its user aims (`choose`), as the
 * client's placement and the authority both judge it: a free field on the Scene within `distance` feet of it (as a
 * teleport's landing), within the Action's range of `sourceToken` too with `inRange`, and with `choose: "line"` one on
 * the straight line through `sourceToken`, toward or away ("5 feet toward or away from you"), and one its walk reaches
 * (no creature or wall on the straight way). With `seen`, one `sourceToken` sees (seesPlace, and no sight-blocking wall
 * between their centres). A `thrown` creature flies: `distance` is from `sourceToken`, nothing on the way stops it, and a field with
 * creatures on the ground (`occupants`) puts it in the nearest free space beside (Q106 (a) and (d) defaults; refused
 * when none is free, or on its thrower); with `teleport` it is sent there, onto a free field only. A lasting area whose `bars` judge forced moves refuses a walk or a throw across
 * its edge (forcedStepBlocker, areaBarsLanding). A refusal is a lang key.
 */
export function pushLanding({token, sourceToken, point, push, definition}: {token: (PushToken & TeleportToken) | null;
  sourceToken: PushToken | null; point: Point; push: PushSpec; definition: Parameters<typeof foundryPointInRange>[0]["definition"]}):
  {ok: true; position: Point; occupants?: PushToken[]} | {ok: false; key: string} {
  const grid = token?.parent?.grid;
  const feet = Number(push.distance) || 0;
  const chosen = teleportDestination({token, point,
    distance: push.thrown ? Infinity : grid ? Math.max(feet, pushFields(feet, grid) * (Number(grid.distance) || 5)) : feet,
    occupied: Boolean(push.thrown && !push.on && !push.teleport)});
  if ( !chosen.ok ) return {ok: false, key: {NoToken: "WILDPATH.PUSH.NoTarget", OutOfRange: "WILDPATH.PUSH.OutOfRange",
    Occupied: "WILDPATH.TELEPORT.Occupied", OffScene: "WILDPATH.TELEPORT.OffScene"}[chosen.code]};
  let landing: {ok: true; position: Point} = chosen;
  if ( !sourceToken ) return {ok: false, key: "WILDPATH.PUSH.NoTarget"};
  const scene = token!.parent!;
  const collides = sceneCollision(scene as never, {token});
  const blocksSight = sceneCollision(scene as never, {token: sourceToken});
  // A throw reaches from its thrower's space (footprint distance, as an Action's range), not from its centre.
  const throwReach = {range: {normal: {value: Number(push.distance) || 0}}} as typeof definition;
  const floor = (other: PushToken) => Number(scene.levels?.get(String(other.level))?.elevation?.bottom) || 0;
  // shortcut: walls are judged from centre to centre, not for each field it covers; upgrade with coverBetween.
  const refusal = (position: Point, at = token!.getCenterPoint(position)) => ((push.thrown && !foundryPointInRange({definition: throwReach, sourceToken: sourceToken as never, point: at}))
    ? "WILDPATH.PUSH.OutOfRange"
    : (push.seen && (blocksSight(centreOf(sourceToken), at, {type: "sight"}) || !seesPlace(sourceToken, token!, {...position, elevation: floor(token!)}))) ? "WILDPATH.PUSH.NotSeen" : null);
  const at = token!.getCenterPoint(landing.position);
  if ( push.inRange && !foundryPointInRange({definition, sourceToken: sourceToken as never, point}) ) return {ok: false, key: "WILDPATH.PUSH.OutOfReach"};
  const refused = refusal(landing.position);
  if ( refused ) return {ok: false, key: refused};
  if ( push.thrown ) {
    const spaces = new Set((token!.getOccupiedGridSpaceOffsets?.(landing.position) ?? []).map(key));
    // A lasting area whose bars judge forced moves keeps it from landing across its edge, on its floor (areaBarsLanding).
    const barred = (position: Point) => Boolean(areaBarsLanding(token as never, {...position, elevation: floor(token!)}, push.teleport ? "teleport" : "forced"));
    if ( barred(landing.position) ) return {ok: false, key: "WILDPATH.TELEPORT.Barred"};
    // Only a creature in the way on its Level is where it lands.
    const inWay = inTheWay(scene, token!);
    const under = overlapping(scene, token!, inWay)(landing.position);
    const there = inWay.filter(other => ((other.level ?? null) === (token!.level ?? null))
      && (under.includes(other) || spacesOf(other).some(offset => spaces.has(key(offset)))));
    if ( there.some(other => other === sourceToken) ) return {ok: false, key: "WILDPATH.TELEPORT.Occupied"};
    // Those in the air above it are not where it lands.
    const occupants = there.filter(other => standingAt(other).elevation <= floor(other));
    if ( !occupants.length ) return {...landing, occupants};
    if ( push.on || push.teleport ) return {ok: false, key: "WILDPATH.TELEPORT.Occupied"};
    // The space beside is one the throw reaches too: within its distance, seen with `seen`, and no wall from the landing.
    const beside = spaceBeside(token!, token!, position => !refusal(position) && !barred(position)
      && !collides(at, token!.getCenterPoint(position), {type: "move"}), landing.position);
    return beside ? {ok: true, position: beside, occupants} : {ok: false, key: "WILDPATH.TELEPORT.Occupied"};
  }
  const fields = pushFields(Number(push.distance) || 0, scene.grid);
  if ( push.choose === "line" ) {
    const line: Point[] = [];
    // Toward ends at its user's space: the walk (forcedStepBlocker) never passes through it to the far side.
    const source = new Set(spacesOf(sourceToken).map(key));
    for ( const toward of [false, true] ) forcedDestination(token!, centreOf(sourceToken), fields, {toward,
      blocked: (_origin, _destination, at) => {
        if ( toward && (token!.getOccupiedGridSpaceOffsets?.(at) ?? []).some(offset => source.has(key(offset))) ) return true;
        line.push(at);
        return false;
      }});
    const {x, y} = landing.position;
    // Without a grid no click is exactly on the line: it takes the nearest point there within half a field's width.
    const {isGridless, size} = scene.grid;
    const off = (at: Point) => Math.hypot(at.x - x, at.y - y);
    const on = isGridless ? line.sort((a, b) => off(a) - off(b)).find(at => off(at) <= ((size ?? 100) / 2))
      : line.find(at => (at.x === x) && (at.y === y));
    if ( !on ) return {ok: false, key: "WILDPATH.PUSH.OffLine"};
    if ( isGridless ) landing = {ok: true, position: {x: Math.round(on.x), y: Math.round(on.y)}};
  }
  // It walks there as afterResolution walks it: a landing a creature or wall on the way would stop it short of is refused,
  // so the click never promises a move the walk does not make.
  const stepBlocked = forcedStepBlocker(token!.parent!, token!);
  let stopped = false;
  forcedDestination(token!, token!.getCenterPoint(landing.position), fields, {toward: true, until: landing.position,
    blocked: (origin, destination, at, from) => (stopped = stepBlocked(origin, destination, at, from))});
  return stopped ? {ok: false, key: "WILDPATH.PUSH.Blocked"} : landing;
}

/** One chat line for each creature a barrier moved, or held back from a push; one hidden from the players is "someone". */
async function tellMoved(told: readonly (readonly [token: {name?: string; hidden?: boolean; unseen?: boolean}, key: string, data?: Record<string, unknown>])[]) {
  const {ChatMessage, foundry, game} = globalThis as unknown as {ChatMessage?: {create?(data: Data): Promise<unknown>};
    foundry: {utils: {escapeHTML(text: string): string}}; game?: {i18n: {localize(key: string): string; format(key: string, data: Data): string}}};
  if ( !told.length || !game || !ChatMessage?.create ) return;
  await ChatMessage.create({content: told.map(([token, key, data={}]) => `<p>${foundry.utils.escapeHTML(game.i18n.format(`WILDPATH.PUSH.${key}`,
    {name: isUnnamed(token) ? game.i18n.localize("WILDPATH.REACTIONS.Event.Someone") : (token.name ?? ""), ...data}))}</p>`).join("")});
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
  if ( !spacesOf(token).some(offset => covered.has(key(offset))) ) return null;
  const collides = sceneCollision(scene as never, {token: token as never});
  // A Blink passes walls, so a landing behind one (the next room, solid rock) is refused here.
  const landing = spaceBeside(token, token, position => !(token.getOccupiedGridSpaceOffsets?.(position) ?? [])
    .some(offset => covered.has(key(offset))) && !collides(centreOf(token), token.getCenterPoint(position), {type: "move"}));
  if ( !landing ) {
    gmNotice("WILDPATH.NOTICE.AreaNoRoom", {name: token.name ?? ""});
    return null;
  }
  await blink(token, landing, movementKind);
  await tellMoved([[token, "SteppedOut"]]);
  return landing;
}

/** The ways a `random` push may go, by the die's face: a square's 8 (up, then clockwise), else 6 evenly apart. */
function randomDirections(grid: PushScene["grid"]): Point[] {
  if ( grid.isSquare ) return [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]].map(([x, y]) => ({x: x!, y: y!}));
  // Hexes in rows have neighbours to each side, those in columns above and below.
  const turn = grid.columns ? 0 : Math.PI / 6;
  return Array.from({length: 6}, (_, face) => ({x: Math.sin(turn + (face * Math.PI / 3)), y: -Math.cos(turn + (face * Math.PI / 3))}));
}

/**
 * The point a creature moves away from to go a rolled way (randomDirections), by the dice policy; null when the die is
 * closed unrolled.
 */
export async function randomOrigin(token: PushToken, game: {i18n?: {localize?(key: string): string}}): Promise<Point | null> {
  const {grid} = token.parent!;
  const ways = randomDirections(grid);
  const rolled = await rollAmount({type: "dice", number: 1, faces: ways.length}, {}, game.i18n?.localize?.("WILDPATH.PUSH.Direction") ?? null,
    {game: game as never}) as {total: number} | null;
  if ( !rolled ) return null;
  const way = ways[Math.max(1, Math.min(rolled.total, ways.length)) - 1]!;
  const centre = centreOf(token);
  const size = grid.sizeX ?? grid.size ?? 100;
  return {x: centre.x - (way.x * size), y: centre.y - (way.y * size)};
}

export function createFoundryForcedMovement({game, logger=console, fromUuid, coordinator=null, resolveAction=null, fall=null}: {
  game: {users?: {activeGM?: {id?: string} | null}; user?: {id?: string}; i18n?: {localize?(key: string): string}};
  logger?: Pick<Console, "warn">; fromUuid: (uuid: string) => Promise<unknown> | unknown; coordinator?: unknown; resolveAction?: unknown;
  /** Drops a Token to the floor and hurts it (the falling adapter's), unless it hovers. */
  fall?: ((actor: never, token: never) => Promise<unknown>) | null}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);
  let sequence = 0;

  /**
   * What stops `token`, pushed by `source` and `left` feet short, hurts it (`impact`), and those it `struck`: authority
   * Actions of `source`'s creature. One damage roll for all, but creatures that may save apart, in an Action of their own.
   */
  async function collide(impact: PushImpact, {source, token, struck, left, state}: {source: PushToken; token: PushToken;
    struck: PushToken[]; left: number; state: Data}) {
    const times = impact.per ? Math.floor(left / impact.per) : 1;
    const actorRef = (source.actor as {uuid?: string} | null | undefined)?.uuid;
    if ( !(times > 0) || !actorRef || !coordinator || !resolveAction ) return;
    const dice = impact.expression as {type?: string; number?: unknown; bonus?: unknown} | number;
    const by = (value: unknown) => (typeof value === "number") ? value * times : {type: "multiply", terms: [{type: "constant", value: times}, value]};
    const expression = (times === 1) ? dice : ((typeof dice === "object") && (dice.type === "dice") && (typeof dice.number === "number"))
      ? {...dice, number: dice.number * times, ...(dice.bonus ? {bonus: by(dice.bonus)} : {})} : by(dice);
    const label = game.i18n?.localize?.("WILDPATH.PUSH.Impact") ?? "Impact";
    const save = (typeof impact.struck === "object") ? impact.struck.save : null;
    const hit = impact.struck ? struck : [];
    const refOf = (other: PushToken) => ({actorRef: (other.actor as {uuid?: string}).uuid, tokenId: other.id, sceneId: (other.parent as {id?: string} | null)?.id});
    for ( const [targets, saving] of [[save ? [token] : [token, ...hit], null], [save ? hit : [], save]] as const ) {
      const refs = targets.filter(other => (other.actor as {uuid?: string} | null | undefined)?.uuid).map(refOf);
      if ( !refs.length ) continue;
      await runAuthorityAction({coordinator: coordinator as never, resolveAction: resolveAction as never, logger: logger as never,
        senderUserId: String(game.user?.id), resolutionId: `impact:${String(state.id ?? "push")}:${token.id}:${++sequence}`, label, actorRef, noCover: true,
        triggerIdentities: (state.triggerIdentities as string[] | undefined) ?? null,
        source: {tokenId: source.id, sceneId: (source.parent as {id?: string} | null)?.id}, targets: refs,
        definition: {schemaVersion: 1, id: "action:impact", label, costs: {allOf: []}, tags: ["impact"], range: {type: "special"},
          targeting: {type: (refs.length > 1) ? "multiple" : "single", required: true, count: refs.length},
          ...(saving ? {save: saving} : {}),
          ...((impact.expression == null) ? {} : {damage: [{id: "impact", expression, damageType: impact.damageType,
            ...(saving ? {saveOutcomePolicy: {failure: "full", success: "none"}} : {})}]}),
          ...(impact.effects?.length ? {effects: impact.effects.map(effect => ({...effect, ...(saving ? {saveOutcomePolicy: "failure"} : {})}))} : {})}});
    }
  }

  /** `apart`: the Actions its `impact` runs are not waited for (a reaction's push, which its parent waits for). */
  async function afterResolution({state, options, apart=false}: {state?: Data; apart?: boolean; options?: {pushTo?: {tokenId: string; x: number; y: number};
    persistentArea?: {footprint?: {fields?: unknown[]}; more?: {fields?: unknown[]}[]} | null; parentArea?: {fields?: unknown[]} | null;
    areaFootprints?: {footprints: {fields?: unknown[]}[]} | null; actedFrom?: {tokenId: string}}}) {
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
    // Worked out for its user as the before-push window worked it out (pushDistance).
    const feet = pushDistance(spec, {actorSystem: (state.input as {actorSystem?: unknown} | undefined)?.actorSystem ?? null,
      castLevel: castLevelOf(state)});
    const reduction = (state.input as {pushReduction?: Record<string, number>} | undefined)?.pushReduction ?? {};
    const own = centreOf(scene.tokens.get(options?.actedFrom?.tokenId ?? "") as PushToken | undefined ?? source);
    const reached = pushedTargets(state, definition ?? {}).map(target => scene.tokens.get(String(target?.tokenId ?? "")));
    const others = spec.self ? reached.filter((token): token is PushToken => Boolean(token) && (token !== source)) : [];
    if ( spec.self && !others.length ) return [];
    // The centres of its area's placements, else of the lasting area whose trigger ran it: each creature moves from (or
    // toward) the one nearest it, and stays when it stands right on it.
    // Along a Line: every creature the way it runs, wherever it stands across it.
    const line = (spec.from === "line") ? areaHeading((options?.areaFootprints?.footprints[0] ?? options?.parentArea) as never, scene as never) : null;
    const centres = (spec.from === "line") ? (line ? [own] : []) : spec.from ? (options?.areaFootprints?.footprints ?? [options?.parentArea ?? {}])
      .flatMap(({fields}) => ((spec.from === "nearest") ? (fields ?? []).map(field => [field]) : [fields ?? []]))
      .flatMap(fields => areaFieldsCenter(fields as never, scene as never) ?? []) : spec.self ? others.map(token => centreOf(token)) : [own];
    if ( !centres.length ) {
      gmNotice("WILDPATH.NOTICE.PushNoArea", {}, undefined, {logger});
      return [];
    }
    const away = (token: PushToken, point: Point) => Math.hypot(centreOf(token).x - point.x, centreOf(token).y - point.y);
    // Of an area's fields as near as each other (a wall two fields face), the middle.
    const fromOf = (token: PushToken) => {
      const nearest = Math.min(...centres.map(point => away(token, point)));
      const near = centres.filter(point => (spec.from === "nearest") ? (away(token, point) <= nearest + 0.5) : (away(token, point) === nearest));
      if ( spec.from !== "nearest" ) return near[0]!;
      return {x: near.reduce((sum, point) => sum + point.x, 0) / near.length, y: near.reduce((sum, point) => sum + point.y, 0) / near.length};
    };
    const saved = new Set((spec.half || (spec.success != null)) ? outcomeTargets(state, definition ?? {}, "success").map(target => String(target?.tokenId ?? "")) : []);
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
    const aboard = tokens.filter(token => standsOnDeck(token as never));
    const lifts = (token: PushToken) => (Number(spec.up) > 0) && !saved.has(token.id) && !mountOf(token as never);
    const moved: PushToken[] = [];
    const heldBack: Parameters<typeof tellMoved>[0][number][] = [];
    const impacts: Array<[PushImpact, Parameters<typeof collide>[1]]> = [];
    // Out of the Action's own lasting area (each of several it placed: persistence.count), else out of the area whose
    // trigger ran it (`parentArea`: a fissure's edge).
    const placed = options?.persistentArea?.footprint?.fields;
    // Its own user, out of the space it shares with those it acts on (it came down on them).
    const shared = (spec.self && spec.out) ? others.flatMap(other => spacesOf(other)).flatMap(offset => {
      const {field} = foundryOffsetToGridField(offset as never, {grid: scene.grid} as never) as {field?: unknown};
      return field ? [field] : [];
    }) : null;
    const outOf = shared ?? (placed ? [...placed, ...(options?.persistentArea?.more ?? []).flatMap(footprint => footprint.fields ?? [])]
      : (options?.parentArea?.fields ?? []));
    for ( const token of tokens ) {
      // Out of an area: to the nearest free space beside it (Q142 default), one outside it already staying.
      if ( spec.out ) {
        if ( await stepOut(token as never, outOf, "forced") ) moved.push(token);
        continue;
      }
      // Thrown: set down on its landing (Q42: "not in the air"), so only an area there sees it arrive (Q106 (c) default).
      if ( spec.thrown && aimed ) {
        await blink(token, {x: aimed.x, y: aimed.y, elevation: Number(scene.levels?.get(String(token.level))?.elevation?.bottom) || 0}, spec.teleport ? "teleport" : "forced");
        moved.push(token);
        continue;
      }
      const full = pushFeet(spec, feet, state, token.id);
      // What its own rules take off any push or pull (or add to it), when it moves at all; one it aimed at itself is its own.
      // Not a Modifier on `all`, which is for rolls.
      const ways = ["pushed", spec.toward ? "pushed.toward" : "pushed.away"];
      const resisted = ((full > 0) && (token !== source)) ? ((token.actor as {getStatistic?(domains: string[], options: object): {applied?: {domains?: Iterable<string>; value?: number}[]}} | null)
        ?.getStatistic?.(ways, {auras: true})?.applied ?? []).filter(({domains}) => [...(domains ?? [])].some(domain => ways.includes(domain)))
        .reduce((total, {value}) => total + (Number(value) || 0), 0) : 0;
      const pushed = full + resisted - (Number(reduction[token.id]) || 0);
      const fields = (pushed > 0) ? pushFields(pushed, scene.grid) : 0;
      if ( !fields ) continue;
      const collides = sceneCollision(scene as never, {token});
      const stops = forcedStepBlocker(scene, token, {collides});
      // The step something stopped, for its `impact`.
      let stopped: {origin: Point; destination: Point; position: Point} | null = null;
      const blocked: typeof stops = (origin, end, position, from) => {
        const stop = stops(origin, end, position, from);
        if ( stop ) stopped = {origin, destination: end, position};
        return stop;
      };
      const at = centreOf(token);
      let origin = line ? {x: at.x - line.x, y: at.y - line.y} : fromOf(token);
      if ( spec.random ) {
        const rolled = await randomOrigin(token, game);
        // Closed unrolled: it stays.
        if ( !rolled ) continue;
        origin = rolled;
      }
      const destination = aimed ? forcedDestination(token, token.getCenterPoint({x: aimed.x, y: aimed.y}), fields,
        {toward: true, blocked, until: {x: aimed.x, y: aimed.y}}) : forcedDestination(token, origin, fields, {toward: spec.toward === true, blocked});
      const start = standingAt(token);
      if ( destination ) {
        // One lifted next, or that may be off its deck, must stand there first, so it goes a field an update.
        if ( lifts(token) || aboard.includes(token) ) await walk(token, token.getCompleteMovementPath?.([start, destination]).slice(1).map(({x, y}) => ({x, y})) ?? [destination]);
        else await token.update({...destination}, {wildpath: {movementKind: "forced"}});
        moved.push(token);
      }
      const stop = stopped as {origin: Point; destination: Point; position: Point} | null;
      if ( !stop ) continue;
      // Whole fields, or whole feet without a grid.
      const unit = scene.grid.isGridless ? gridDistance : 1;
      const walked = destination ? Math.round(lineFields(scene.grid, destination.x - start.x, destination.y - start.y) * unit) / unit : 0;
      // shortcut: a pull ends against its puller, and an aimed push where it was aimed, so neither is told; tell them when a table asks.
      if ( !spec.toward && !aimed && !spec.self && (walked < fields) ) {
        heldBack.push(walked ? [token, "Short", {feet: walked * gridDistance}] : [token, "Held"]);
      }
      if ( !spec.impact ) continue;
      const spaces = new Set((token.getOccupiedGridSpaceOffsets?.(stop.position) ?? []).map(key));
      const inWay = inTheWay(scene, token);
      const struck = [...inWay.filter(other => spacesOf(other).some(offset => spaces.has(key(offset)))),
        ...overlapping(scene, token, inWay)(stop.position)];
      // The Scene's edge, or a lasting area's, is nothing to run into.
      if ( !struck.length && !collides(stop.origin, stop.destination, {type: "move"}) ) continue;
      impacts.push([spec.impact, {source, token, struck, left: Math.min((fields - walked) * gridDistance, pushed), state}]);
    }
    await tellMoved(heldBack);
    // Lifted where the push left them, but a rider only with its mount, off which it could not fall; one with no Fly Speed, or that can't use it now, falls from there.
    // shortcut: no ceiling stops it; upgrade with the Scene's floors (senses-and-cover.md "Floors") when a low room matters.
    const lifted = tokens.filter(lifts);
    for ( const token of lifted ) {
      const {x, y, elevation} = standingAt(token);
      // One update however high: a rise of several fields returns at the first of them in a fight, and the fall with it.
      await blink(token, {x, y, elevation: elevation + Number(spec.up)}, "forced");
      if ( !moved.includes(token) ) moved.push(token);
    }
    const offDeck = aboard.filter(token => moved.includes(token) && !lifted.includes(token) && !standsOnDeck(token as never));
    // Once everyone stands where the push left them.
    const hurt = (async () => {
      for ( const [impact, struck] of impacts ) await collide(impact, struck);
      await Promise.all([...lifted, ...offDeck].filter(token => token.actor && !keepsFlying(token.actor as never)).map(token => fall?.(token.actor as never, token as never)));
    })();
    if ( apart ) hurt.catch(error => logger.warn("Wild Path | A push's impact failed", error));
    else await hurt;
    return moved;
  }

  return {afterResolution};
}
