/**
 * Teleporting an Action's own creature (Misty Step, Dimension Door: `teleport: {distance}`). The player clicks where
 * its Token lands; the client and the authority check that point the same way (`teleportDestination`), and once the
 * Action completes the active GM moves the Token as a teleport: V14's Blink, so it spends no movement, provokes no
 * Opportunity Attack and walks no path (`movementKind: "teleport"`).
 */
import {boxesOverlap, centreOf, spacesOf, standingAt, tokenBox} from "./foundry-v14-tactical-grid-adapter.mjs";
import {completedTargetRefs} from "../helpers/target-actor-refs.mjs";
import {pushedTargets} from "../helpers/forced-movement.mjs";
import {liesOnCreature, mountOf, planeOf} from "./foundry-v14-creature-tokens.mjs";
import {areaBarsLanding} from "./foundry-v14-persistent-areas.mjs";

interface Point {x: number; y: number}
interface Offset {i: number; j: number}
export interface TeleportToken {
  id: string; x: number; y: number; parent: TeleportScene | null; actor?: {statuses?: Iterable<string> | null} | null; flags?: object;
  getCenterPoint(data?: Partial<Point>): Point;
  getOccupiedGridSpaceOffsets?(data?: Partial<Point>): Offset[];
  update(data: object, operation?: object): Promise<unknown>;
}
export interface TeleportScene {
  id: string;
  tokens: Iterable<TeleportToken> & {get?(id: string): TeleportToken | undefined};
  grid: {getOffset(point: Point): unknown; getTopLeftPoint(offset: unknown): Point; measurePath(points: Point[]): {distance: number}; isGridless?: boolean};
  dimensions?: {sceneRect?: {contains(x: number, y: number): boolean}};
  updateEmbeddedDocuments(type: "Token", updates: object[], operation?: object): Promise<unknown>;
}

/** Why a destination is refused: a lang key under WILDPATH.TELEPORT. */
export type TeleportCode = "OutOfRange" | "Occupied" | "OffScene" | "NoToken";

const key = (offset: Offset) => `${offset.i},${offset.j}`;

/**
 * Where `token` lands when teleported to the field at `point`, its top-left there (without a grid, centered on `point`):
 * refused beyond `distance` feet (center to center), off the Scene, or onto another Token's space (unless `occupied`: a
 * throw's landing).
 */
export function teleportDestination({token, point, distance, occupied=false}: {token: TeleportToken | null; point: Point; distance: number;
  occupied?: boolean}): {ok: true; position: Point} | {ok: false; code: TeleportCode} {
  const scene = token?.parent;
  if ( !token || !scene ) return {ok: false, code: "NoToken"};
  const half = token.getCenterPoint({x: 0, y: 0});
  const position = scene.grid.isGridless ? {x: Math.round(point.x - half.x), y: Math.round(point.y - half.y)}
    : scene.grid.getTopLeftPoint(scene.grid.getOffset(point));
  const center = token.getCenterPoint(position);
  if ( !(scene.dimensions?.sceneRect?.contains(center.x, center.y) ?? true) ) return {ok: false, code: "OffScene"};
  const feet = scene.grid.measurePath([centreOf(token), center]).distance;
  if ( !(feet <= (Number(distance) || 0)) ) return {ok: false, code: "OutOfRange"};
  return occupied ? {ok: true, position: {x: position.x, y: position.y}} : freeLanding(token, position);
}

/** The other Tokens whose space `token` can't share: none on another plane, nor a hold's body. */
const holdingSpace = (token: TeleportToken) => [...token.parent!.tokens].filter(other => (other !== token) && !liesOnCreature(other)
  && (planeOf(other.actor) === planeOf(token.actor)));

/**
 * `token` at the top-left `position` as it is (no snapping), refused off the Scene or onto another Token's space (one on
 * another plane than `token`'s, or a hold's body, holds none). Without a grid its box stands for its space.
 */
export function freeLanding(token: TeleportToken, position: Point, ignoring?: TeleportToken):
  {ok: true; position: Point} | {ok: false; code: TeleportCode} {
  const scene = token.parent!;
  const center = token.getCenterPoint(position);
  if ( !(scene.dimensions?.sceneRect?.contains(center.x, center.y) ?? true) ) return {ok: false, code: "OffScene"};
  const inTheWay = holdingSpace(token).filter(other => other !== ignoring);
  const others = new Set(inTheWay.flatMap(other => spacesOf(other).map(key)));
  const box = tokenBox(token, position);
  if ( inTheWay.some(other => boxesOverlap(box, tokenBox(other)))
    || (token.getOccupiedGridSpaceOffsets?.(position) ?? []).some(offset => others.has(key(offset))) ) return {ok: false, code: "Occupied"};
  return {ok: true, position: {x: position.x, y: position.y}};
}

/**
 * The free space within 5 feet of `nextTo` nearest `token` (Protective Bond: "teleport to an unoccupied space within 5
 * feet of the first creature"): the fields around the spaces `nextTo` occupies (`at`: with its top-left there, not where
 * it stands), or without a grid the eight places touching its box (beside its own place, when a larger creature there
 * covers them all, those touching that creature); null when none is free. `accept` (its top-left there) may refuse more
 * (a throw's reach).
 */
export function spaceBeside(token: TeleportToken, nextTo: TeleportToken, accept: (position: Point) => boolean = () => true,
  at?: Point): Point | null {
  const scene = token.parent;
  if ( !scene ) return null;
  const occupied = at ? nextTo.getOccupiedGridSpaceOffsets?.(at) ?? [] : spacesOf(nextTo);
  const taken = new Set(occupied.map(key));
  const around = new Map<string, Offset>();
  for ( const {i, j} of occupied ) for ( const di of [-1, 0, 1] ) for ( const dj of [-1, 0, 1] ) {
    const offset = {i: i + di, j: j + dj};
    if ( !taken.has(key(offset)) ) around.set(key(offset), offset);
  }
  const from = centreOf(token);
  const free = (results: ReturnType<typeof freeLanding>[]) => results.flatMap(result => ((result.ok && accept(result.position)) ? [result.position] : []));
  const touching = (other: TeleportToken, there: Point) => free(placesTouching(token, other, there).map(position => freeLanding(token, position)));
  const place = at ?? standingAt(nextTo);
  let landings = scene.grid.isGridless ? touching(nextTo, place)
    : free([...around.values()].map(offset => teleportDestination({token, point: scene.grid.getTopLeftPoint(offset), distance: Infinity})));
  if ( !landings.length && scene.grid.isGridless && (nextTo === token) ) {
    const box = tokenBox(token, place);
    landings = holdingSpace(token).filter(other => boxesOverlap(box, tokenBox(other))).flatMap(other => touching(other, standingAt(other)));
  }
  const far = (point: Point) => scene.grid.measurePath([from, token.getCenterPoint(point)]).distance;
  return landings.sort((a, b) => far(a) - far(b))[0] ?? null;
}

/** The top-lefts at which `token` touches `nextTo` standing at `at`: at each side's middle and each corner. */
function placesTouching(token: TeleportToken, nextTo: TeleportToken, at: Point): Point[] {
  const [own, its] = [token, nextTo].map(each => each.getCenterPoint({x: 0, y: 0})) as [Point, Point];
  const along = (axis: "x" | "y") => [at[axis] - (2 * own[axis]), at[axis] + its[axis] - own[axis], at[axis] + (2 * its[axis])].map(Math.round);
  return along("x").flatMap((x, column) => along("y").flatMap((y, row) => ((column === 1) && (row === 1)) ? [] : [{x, y}]));
}

/**
 * Moves `token` to `point` as V14's Blink: no movement spent, no Opportunity Attack, no path walked. `movementKind`
 * "forced" for a creature thrown there (a push's `thrown`), which is moved, not teleported. `marks`: what else the
 * update's hooks are told (`options.wildpath`). `action` "displace" for one merely set there: no portal or stairs it lands on takes it.
 */
export function blink(token: Pick<TeleportToken, "id" | "update">, point: Point & {elevation?: number}, movementKind = "teleport", marks: object = {},
  action: "blink" | "displace" = "blink") {
  return token.update(point, {movement: {[token.id]: blinkMovement(point, action)}, wildpath: {...marks, movementKind}});
}

const blinkMovement = (point: Point, action = "blink") => ({waypoints: [{...point, action}], showRuler: false});

/**
 * Moves several Tokens of one Scene as Blinks in one Scene update (V14 keys `movement` by Token id, as its keyboard move
 * of several Tokens does), so Region and movement hooks see them all already landed, never one moved alone.
 */
export function blinkAll(scene: Pick<TeleportScene, "updateEmbeddedDocuments">,
  moves: {token: Pick<TeleportToken, "id">; point: Point & {elevation?: number}}[], movementKind = "teleport") {
  return scene.updateEmbeddedDocuments("Token", moves.map(({token, point}) => ({_id: token.id, ...point})),
    {movement: Object.fromEntries(moves.map(({token, point}) => [token.id, blinkMovement(point)])), wildpath: {movementKind}});
}

/**
 * Where two Tokens land when they swap places (Q49: `swap` on an Action, `rider.swap` on a redirect): each at the other's
 * top-left (Q113 default), refused when a landing is off the Scene or would overlap a third creature, or the two would
 * overlap each other (creatures of different sizes) on one plane (planeOf: a hidden possessed body holds no space).
 */
export function swapLandings(a: TeleportToken | null | undefined, b: TeleportToken | null | undefined):
  {ok: true; a: Point; b: Point} | {ok: false; code: TeleportCode} {
  if ( !a || !b || (a === b) || !a.parent || (a.parent !== b.parent) ) return {ok: false, code: "NoToken"};
  // Each Token's own x/y, not snapped again: on a hex grid a hex's top-left corner lies in its neighbour.
  const toA = freeLanding(a, standingAt(b), b);
  if ( !toA.ok ) return toA;
  const toB = freeLanding(b, standingAt(a), a);
  if ( !toB.ok ) return toB;
  const spaces = new Set((a.getOccupiedGridSpaceOffsets?.(toA.position) ?? []).map(key));
  if ( (planeOf(a.actor) === planeOf(b.actor)) && (boxesOverlap(tokenBox(a, toA.position), tokenBox(b, toB.position))
    || (b.getOccupiedGridSpaceOffsets?.(toB.position) ?? []).some(offset => spaces.has(key(offset)))) ) return {ok: false, code: "Occupied"};
  return {ok: true, a: toA.position, b: toB.position};
}

/**
 * Whether either creature of a swap (`landings`: swapLandings') would land across a lasting area's teleport bar
 * (Forbiddance), each judged along the other: an area attached to the partner moves with it.
 */
export function swapBarred(a: TeleportToken, b: TeleportToken, landings: {a: Point; b: Point}) {
  return !!(areaBarsLanding(a as never, landings.a, "teleport", {along: [b]})
    || areaBarsLanding(b as never, landings.b, "teleport", {along: [a]}));
}

/**
 * Two Tokens swap places, each as a Blink (no movement spent, no Opportunity Attack); nothing moves when it is refused.
 * One blinkAll moves both, so Region and movement hooks see both already landed: no moment where they share a space,
 * no area entered twice. `teleport`: a swap that is a teleport (not a form trading places) is refused across a teleport bar too.
 */
export async function swapTokens(a: TeleportToken | null | undefined, b: TeleportToken | null | undefined, {teleport=false} = {}) {
  const landings = swapLandings(a, b);
  if ( !landings.ok || (teleport && swapBarred(a!, b!, landings)) ) return false;
  await blinkAll(a!.parent!, [{token: a!, point: landings.a}, {token: b!, point: landings.b}]);
  return true;
}

type TargetRef = {tokenId?: string | null} | null | undefined;

/**
 * After an Action that teleports its creature (`options.teleport`: its Token and where it lands), or a reaction's rider
 * that moves its creature beside the one it protects (`state.input.riderTeleport`), on the active GM. With
 * `teleport.withTargets` the Action's targets go too (Dimension Door's willing creature, a Fey Steed's rider), each to the
 * free space beside the landing nearest it. Two creatures swap places after the Action resolves (Q113 default): a
 * reaction's creature and its partner (`state.input.riderSwap`, partner by reactor Token: Redirect Attack), or an Action's
 * creature and its one target it affected (`swap`: Bait and Switch; a failed check, a miss or a made save keeps them
 * put, as `pushedTargets` judges a push); a swap refused by swapLandings or across a teleport bar (swapBarred) moves neither.
 * shortcut: a target with no free space beside the landing (none outside a teleport bar) stays where it is (Dimension Door's 'teleportation fails, 4d6
 * Force' is the separate manual damage item); upgrade by refusing the cast up front.
 */
export function createFoundryTeleports({game}: {game: {user?: {id?: string}; users?: {activeGM?: {id?: string} | null};
  scenes?: {get(id: string): TeleportScene | undefined}}}) {
  // The Scene holding the Token `id` (a reaction's input names Tokens only).
  const sceneOf = (id: string | null | undefined) => (id
    ? [...((game.scenes as unknown as Iterable<TeleportScene> | undefined) ?? [])].find(each => each.tokens.get?.(id)) : undefined);
  async function afterResolution({options, state}: {options?: {teleport?: {sceneId: string; tokenId: string; x: number; y: number}};
    state?: {source?: {tokenRef?: string | null; tokenId?: string | null};
      input?: {riderTeleport?: {tokenId: string; nextTo: string}; riderSwap?: Record<string, string>};
      actionDefinition?: {teleport?: {withTargets?: boolean}; swap?: boolean; save?: unknown; attack?: unknown} | null;
      targets?: TargetRef[]; results?: {checkResolution?: {success?: boolean}}}}) {
    if ( !game.user?.id || (game.users?.activeGM?.id !== game.user.id) ) return null;
    const beside = state?.input?.riderTeleport;
    if ( beside ) {
      const scene = sceneOf(beside.tokenId);
      const mover = scene?.tokens.get?.(beside.tokenId);
      const protectedToken = scene?.tokens.get?.(beside.nextTo);
      // Never a space across a lasting area's teleport bar; an area the mover carries goes with it (barsHold skips its anchor).
      const point = (mover && protectedToken)
        ? spaceBeside(mover, protectedToken, position => !areaBarsLanding(mover as never, position, "teleport")) : null;
      if ( mover && point ) await blink(mover, point);
    }
    for ( const [tokenId, partner] of Object.entries(state?.input?.riderSwap ?? {}) ) {
      const scene = sceneOf(tokenId);
      await swapTokens(scene?.tokens.get?.(tokenId), scene?.tokens.get?.(partner), {teleport: true});
    }
    const definition = state?.actionDefinition;
    if ( definition?.swap && (state?.results?.checkResolution?.success !== false) ) {
      const scene = sceneOf(state?.source?.tokenId);
      const partner = (pushedTargets(state as Record<string, unknown>, definition) as TargetRef[])[0]?.tokenId;
      // Judged again at commit: a ward placed since the authority's check still refuses it.
      await swapTokens(scene?.tokens.get?.(String(state?.source?.tokenId)), scene?.tokens.get?.(String(partner ?? "")), {teleport: true});
    }
    const teleport = options?.teleport;
    if ( !teleport ) return null;
    const scene = game.scenes?.get(teleport.sceneId);
    const token = scene?.tokens.get?.(teleport.tokenId);
    if ( !token ) return null;
    await blink(token, {x: teleport.x, y: teleport.y});
    if ( !state?.actionDefinition?.teleport?.withTargets ) return token;
    for ( const target of completedTargetRefs(state) as TargetRef[] ) {
      const other = scene?.tokens.get?.(String(target?.tokenId ?? ""));
      // A rider has gone with its mount (foundry-v14-mounts).
      if ( !other || (other === token) || (mountOf(other) === token) ) continue;
      // Never a space across a lasting area's teleport bar (Forbiddance), skipping one its teleporter carries along.
      const point = spaceBeside(other, token, position => !areaBarsLanding(other as never, position, "teleport", {along: [token]}));
      if ( point ) await blink(other, point);
    }
    return token;
  }
  return {afterResolution};
}
