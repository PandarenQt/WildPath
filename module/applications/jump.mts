import {placeLanding} from "./area-placement.mjs";
import {jumpCheck, jumpDistance} from "../adapters/foundry-v14-jump.mjs";
import {movementLeft} from "../adapters/foundry-v14-movement-adapter.mjs";
import {teleportDestination} from "../adapters/foundry-v14-teleport.mjs";
import {difficultTerrainPolicy} from "../adapters/foundry-v14-terrain.mjs";
import {createFoundryV14TacticalGridAdapter} from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import {straightWay} from "../adapters/foundry-v14-walk-path.mjs";
import {movementTracked} from "../helpers/combat.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {countedRollTotal} from "../helpers/rolls.mjs";

/**
 * The Jump action (common-actions, `metadata.jump`): its player clicks where the creature lands, and its Token goes there by
 * Foundry's `jump` action, a move like any other: the authority judges its length, price, Opportunity Attacks and areas.
 */

interface Point {x: number; y: number}
interface JumpActor {
  effects?: Iterable<unknown>;
  rollTest?(options: object): Promise<unknown>; toggleStatusEffect?(id: string, options: object): Promise<unknown>}
interface JumpToken {
  actor: JumpActor | null; _source: Point; object?: {movementAnimationPromise?: Promise<unknown> | null} | null;
  parent: {grid: {units: string; distance: number; isGridless?: boolean; measurePath(points: Point[]): {distance: number}}};
  getCenterPoint(): Point; move(waypoints: object[], options: object): Promise<unknown>}
interface Globals {game: {i18n: {format(key: string, data: object): string}};
  ui: {notifications: {info(message: string): void}}}
/** `feet`: how far Baldur's Gate 3's jump goes, whatever its run-up, for at most `LEAP` feet of movement. */
export interface JumpRule {feet?: number}

const LEAP = 10;
/** 2024: landing in Difficult Terrain takes a DC 10 Acrobatics check, or the creature falls Prone. */
const LANDING_DC = 10;

/**
 * Where a click at `point` lands `token` in one straight jump, or why not (a lang key): too far, somebody there, something in
 * the way, or more movement than it has. Outside an encounter there is room for a run-up and nothing is spent.
 */
export function jumpLanding(token: JumpToken, {feet: leap}: JumpRule) {
  const clear = straightWay(token.object as never, "jump");
  const tracked = movementTracked(token.actor as never);
  const from = {x: token._source.x, y: token._source.y};
  const left = tracked ? movementLeft({actor: token.actor, grid: token.parent.grid} as never) : Infinity;
  return (point: Point): {ok: true; position: Point} | {ok: false; key: string} => {
    const landing = teleportDestination({token: token as never, point, distance: Infinity});
    if ( !landing.ok ) return {ok: false, key: `WILDPATH.TELEPORT.${landing.code}`};
    const to = landing.position;
    if ( (to.x === from.x) && (to.y === from.y) ) return {ok: false, key: "WILDPATH.JUMP.Here"};
    const {distance} = token.parent.grid.measurePath([from, to]);
    const jump = (leap || !tracked) ? null : jumpCheck(token as never, {origin: from, waypoints: [{...to, action: "jump"}]});
    const tooFar = leap ? (distance > leap) : tracked ? Boolean(jump?.tooFar) : (distance > (jumpDistance(token.actor as never)?.running ?? 0));
    if ( tooFar ) return {ok: false, key: "WILDPATH.JUMP.TooFar"};
    if ( (leap ? Math.min(distance, LEAP) : distance - (jump?.saved ?? 0)) > left ) return {ok: false, key: "WILDPATH.JUMP.NoMovement"};
    return clear(to) ? landing : {ok: false, key: "WILDPATH.JUMP.Blocked"};
  };
}

/** The place its player clicks to jump to, or null when cancelled. */
export async function chooseJump(token: JumpToken, rule: JumpRule): Promise<Point | null> {
  const {game, ui} = globalThis as unknown as Globals;
  const landingAt = jumpLanding(token, rule);
  const reach = jumpDistance(token.actor as never);
  ui.notifications.info(noticeText(rule.feet ? game.i18n.format("WILDPATH.JUMP.PlaceWithin", {feet: rule.feet})
    : game.i18n.format("WILDPATH.JUMP.Place", {running: Math.floor(reach?.running ?? 0), standing: Math.floor(reach?.standing ?? 0)})));
  const placed = await placeLanding({token: token as never, hint: null, landingAt});
  const landing = placed && landingAt(placed.points[0]!);
  return landing?.ok ? landing.position : null;
}

/** Wait until the GM's client has given `actor` a paid jump of `feet`; false when it never came (the Action was stopped). */
async function leapGiven(actor: JumpActor | null, feet: number) {
  for ( let tries = 0; tries < 100; tries++ ) {
    if ( (jumpDistance(actor as never)?.leap ?? 0) >= feet ) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

/** Jump to `to`; whether it landed there. Landing in Difficult Terrain rolls its check (not Baldur's Gate 3's jump). */
export async function jumpTo(token: JumpToken, to: Point, {feet}: JumpRule) {
  const {actor} = token;
  if ( feet && !(await leapGiven(actor, feet)) ) return false;
  await token.move([{x: to.x, y: to.y, action: "jump"}], {method: "dragging"});
  await token.object?.movementAnimationPromise;
  if ( (token._source.x !== Math.round(to.x)) || (token._source.y !== Math.round(to.y)) ) return false;
  if ( feet || !difficultHere(token) ) return true;
  const total = countedRollTotal(await actor?.rollTest?.({skill: "acrobatics", judged: true}) as never) as number | null;
  if ( (total !== null) && (total < LANDING_DC) ) await actor?.toggleStatusEffect?.("prone", {active: true});
  return true;
}

function difficultHere(token: JumpToken) {
  const policy = difficultTerrainPolicy(token as never);
  if ( !policy ) return false;
  if ( token.parent.grid.isGridless ) return policy({points: [token.getCenterPoint()], defaultAmount: 1}) !== null;
  const {footprint} = createFoundryV14TacticalGridAdapter({scene: token.parent as never}).tokenToFootprint(token as never) as {footprint?: {fields: object[]}};
  return policy({toFootprint: footprint as never, defaultAmount: 1}) !== null;
}
