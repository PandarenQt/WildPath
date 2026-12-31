import {createFoundryV14TacticalGridAdapter} from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import {fieldsToFeet} from "../helpers/grid-footprints.mjs";
import {observersLeftBehind} from "../helpers/movement-transition.mjs";
import {areaCovers, areaFields, sceneAreas} from "../adapters/foundry-v14-persistent-areas.mjs";
import {rulesVersion} from "../helpers/rules-version.mjs";
import {economyResourcesFromActorResources, resolvePaymentOptions} from "../helpers/action-economy.mjs";
import {dragPolicy} from "../adapters/foundry-v14-carry.mjs";
import {foundryOffsetToGridField} from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import {canJump, jumpCheck, overGround} from "../adapters/foundry-v14-jump.mjs";
import {difficultTerrainPolicy} from "../adapters/foundry-v14-terrain.mjs";
import {freeMovementFeet, movementCounter, remainingMovement, willingCostMultiplier, willingMode} from "../helpers/movement-modes.mjs";
import {movementTracked, movementTurn} from "../helpers/combat.mjs";
import {onGround, perceives} from "../helpers/senses.mjs";
import type {MovementObserver} from "../helpers/movement-transition.mjs";
import type {TokenGridFootprint} from "../types/contracts.js";

/**
 * Movement that warns (after Baldur's Gate 3): a dragged Token's destination label also shows the movement it would
 * have left, and each hostile creature whose reach the path leaves while it still has its Reaction (an Opportunity
 * Attack). The reactors are the production reaction provider's own observers, and the reach relations are the
 * authority's (`movementTransitionRelations`), sampled at each grid step of the path. It also names each lasting area
 * the path walks into (a Wall of Fire, Spike Growth). Difficult terrain is in Foundry's own cost on the label.
 */

type Data = Record<string, unknown>;
interface TokenDocumentLike {id: string; name?: string; hidden?: boolean; parent?: unknown; movementAction?: string; actor?: {system?: Data; statuses?: Set<string>} | null; toObject(source: boolean): Data}
interface TokenLike {document: TokenDocumentLike; actor?: {statuses?: Set<string>; system?: {speeds?: Record<string, number>; resources?: {movement?: {value?: number; spent?: number}}}; getStatistic?(domain: string): {applied?: {domains?: string[]; value?: unknown}[]} | null} | null;
  getSnappedPosition(position: {x: number; y: number}): {x: number; y: number}}
interface Waypoint {x: number; y: number; elevation?: number; action?: string; userId?: string; stage?: "passed" | "pending" | "planned"; next?: unknown; previous?: Waypoint | null; measurement: {cost: number}}
interface Observer {id: string; token: TokenDocumentLike & {object?: {visible?: boolean} | null}; from?: Observer["token"]; reachFields: number; needsSight?: boolean; context?: {hostile?: boolean}}
interface SpaceCost {to: object; cost: number}
interface Globals {
  foundry: {canvas: {placeables: {tokens: {TokenRuler: new (...args: never[]) => {token: TokenLike;
    _getWaypointLabelContext(waypoint: Waypoint, state: object): Data | void; refresh(rulerData: {plannedMovement: Data}): void; clear(): void; destroy(): void}}}}};
  CONFIG: {Token: {rulerClass: unknown; movement: {costAggregator?: (results: SpaceCost[]) => number; actions: Record<string, {getCostFunction?: (token: TokenDocumentLike) =>
    (cost: number, from: unknown, to: unknown, distance: number) => number}>}}};
  canvas: {grid: {size: number; distance: number; units: string; isGridless?: boolean}};
  CONST: {REGION_VISIBILITY: {ALWAYS: number}};
  game: {user?: {id?: string; isGM?: boolean}; i18n: {format(key: string, data: Data): string; localize(key: string): string};
    wildpath?: {reactionServices?(context: Data): {movement?: {observers?: Observer[]}}}};
};
const globals = globalThis as unknown as Globals;
const leftBehind = observersLeftBehind as unknown as (path: TokenGridFootprint[], observers: MovementObserver[]) => string[];

/**
 * The path to `last` from its start, its last recorded waypoint. In combat the ruler goes on from this turn's moves
 * (`passed`), which are paid for already and whose Opportunity Attacks and areas have been answered.
 */
function plannedPath(last: Waypoint): Waypoint[] {
  const path = [last];
  for ( let start = last; (start.stage !== "passed") && start.previous; ) path.unshift(start = start.previous);
  return path;
}

/** The Token's positions along the path to `last`: its waypoints, and each grid step between them, from its start. */
function pathPositions(token: TokenLike, last: Waypoint): Data[] {
  const source = token.document.toObject(true);
  const waypoints = plannedPath(last);
  const size = globals.canvas.grid.size;
  return waypoints.flatMap((waypoint, index) => {
    const from = waypoints[index - 1] ?? waypoint;
    const height = (at: Waypoint) => Number(at.elevation ?? source["elevation"]) || 0;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(waypoint.x - from.x) / size, Math.abs(waypoint.y - from.y) / size,
      Math.abs(height(waypoint) - height(from)) / (globals.canvas.grid.distance || 5))));
    // In the air over all but a jump's last place (areaCovers).
    const over = (step: number) => (index > 0) && (waypoint.action === "jump") && canJump(token.document.actor as never) && ((step < steps) || overGround(waypoints, index + 1));
    return Array.from({length: steps + (index ? 0 : 1)}, (_, offset) => offset + (index ? 1 : 0)).map(step => ({...source, airborne: over(step),
      // A third of 35 feet must not end a hair under its space.
      elevation: Math.round((height(from) + ((height(waypoint) - height(from)) * step / steps)) * 1e6) / 1e6,
      ...token.getSnappedPosition({x: from.x + ((waypoint.x - from.x) * step / steps), y: from.y + ((waypoint.y - from.y) * step / steps)})}));
  });
}

/**
 * The lasting areas that act on a creature (with triggers: Burning Ground, not a Daylight) that the path walks into,
 * not covering its start. Areas hidden from Players are named to the GM only.
 */
function areasEntered(token: TokenLike, positions: Data[]): string[] {
  const document = token.document as never;
  const scene = (token.document.parent ?? {regions: []}) as never;
  const [start, ...rest] = positions;
  const visible = (region: {visibility?: number}) => globals.game.user?.isGM || (region.visibility === globals.CONST.REGION_VISIBILITY.ALWAYS);
  const covers = areaCovers as unknown as (flag: unknown, token: unknown, options: {fields: unknown; position: Data}) => boolean;
  return (sceneAreas(scene) as unknown as Array<{region: {name?: string; visibility?: number};
    flag: {persistence?: {triggers?: unknown[]}}}>).filter(({region, flag}) => {
    if ( !visible(region) || !flag.persistence?.triggers?.length ) return false;
    // Only the dragged Token's own aura moves with it, and areaCovers answers that one without its fields.
    const fields = areaFields(flag as never, scene);
    const inside = (position: Data) => covers(flag, document, {fields, position});
    return (!start || !inside(start)) && rest.some(inside);
  }).map(({region}) => region.name ?? "?");
}

/**
 * The hostile creatures around a dragged Token and where they stand, without one whose reaction needs to see it and can't
 * whatever the light and walls on the way (Blinded, or the mover Invisible, without a sense that reaches): the label is
 * redrawn at each mouse move, so they are kept until a rule moves (a Token moved, a creature prepared: WildPathActor's rules tick).
 */
const HOSTILES = new WeakMap<object, {version: number; observers: Observer[]; footprints: Map<string, MovementObserver>}>();
function hostilesAround(document: TokenDocumentLike) {
  const version = rulesVersion();
  const kept = HOSTILES.get(document);
  if ( kept?.version === version ) return kept;
  const observers = (globals.game.wildpath?.reactionServices?.({scene: document.parent, token: document, resolutionKind: "step"})?.movement?.observers ?? [])
    .filter(observer => observer.context?.hostile && (!observer.needsSight || perceives(observer.token.actor as never, document.actor as never,
      {distance: fieldsToFeet(observer.reachFields, (document.parent as {grid?: {distance?: number}} | null)?.grid?.distance),
        grounded: onGround(document as never)})));
  const adapter = createFoundryV14TacticalGridAdapter({scene: document.parent as never});
  const footprints = new Map<string, MovementObserver>(observers.flatMap(observer => {
    const stands = observer.from ?? observer.token;
    const result = adapter.tokenToFootprint(stands as never, {position: stands.toObject(true)}) as
      {ok: boolean; footprint?: TokenGridFootprint};
    return result.ok && result.footprint ? [[observer.id, {id: observer.id, footprint: result.footprint, reachFields: observer.reachFields}]] as const : [];
  }));
  const entry = {version, observers, footprints};
  HOSTILES.set(document, entry);
  return entry;
}

/** The hostile creatures, still with their Reaction, whose reach the path leaves. Hidden ones only for the GM. */
function opportunityThreats(token: TokenLike, positions: Data[]): string[] {
  const document = token.document;
  const hostiles = hostilesAround(document);
  const observers = hostiles.observers.filter(observer =>
    // As the reaction itself is paid: its own Reaction or an extra one for this (a Hydra's heads).
    (resolvePaymentOptions({cost: {capability: "reaction", amount: 1}, action: {tags: ["opportunity"]},
      resources: economyResourcesFromActorResources(observer.token.actor?.system ?? {}) as object[]}).options.length > 0)
      && (globals.game.user?.isGM || [observer.token, observer.from ?? observer.token].every(entry => !entry.hidden && (entry.object?.visible !== false))));
  if ( !observers.length ) return [];
  const adapter = createFoundryV14TacticalGridAdapter({scene: document.parent as never});
  const path = positions.flatMap(position => {
    const result = adapter.tokenToFootprint(document as never, {position}) as {ok: boolean; footprint?: TokenGridFootprint};
    return result.ok && result.footprint ? [result.footprint] : [];
  });
  const footprints = observers.flatMap(observer => hostiles.footprints.get(observer.id) ?? []);
  const ids = new Set(leftBehind(path, footprints));
  return observers.filter(observer => ids.has(observer.id)).map(observer => (observer.from ?? observer.token).name ?? "?");
}

/** What a move along `positions` would bring, in words: Opportunity Attacks and lasting areas entered. */
export function movementWarnings(token: TokenLike, positions: Data[]): string[] {
  const {i18n} = globals.game;
  return [...opportunityThreats(token, positions).map(name => i18n.format("WILDPATH.RULER.Threat", {name})),
    ...areasEntered(token, positions).map(name => i18n.format("WILDPATH.RULER.Area", {name}))];
}

/** The movement left after the path this user plans now (below 0: too far), by creature: several Tokens are dragged at once. */
const planned = new Map<unknown, number>();
let watcher: (() => void) | null = null;
/** The movement `actor` has left after the path this user plans for it, or null while there is none. */
export const movementAfterPath = (actor: unknown) => planned.get(actor) ?? null;
/** Call `callback` whenever that changes (the action bar's movement counter). */
export function watchPlannedPath(callback: () => void) { watcher = callback; }

function planPath(actor: unknown, left: number | null) {
  if ( left === movementAfterPath(actor) ) return;
  if ( left === null ) planned.delete(actor);
  else planned.set(actor, left);
  watcher?.();
}

/** Use the WildPath Token ruler (at init). */
export function registerTokenRuler() {
  const {TokenRuler} = globals.foundry.canvas.placeables.tokens;
  class WildPathTokenRuler extends TokenRuler {
    static WAYPOINT_LABEL_TEMPLATE = "systems/wildpath/templates/hud/waypoint-label.hbs";

    /** @inheritDoc The end of this user's plan (dropped, cancelled) ends what the action bar shows of it. */
    override refresh(rulerData: {plannedMovement: Data}) {
      super.refresh(rulerData);
      if ( !(globals.game.user?.id! in rulerData.plannedMovement) ) planPath(this.token.actor, null);
    }

    /** @inheritDoc A Token taken off the canvas (deleted, another Scene viewed) plans nothing. */
    override clear() {
      super.clear();
      planPath(this.token.actor, null);
    }

    /** @inheritDoc As clear(), which Foundry does not call then. */
    override destroy() {
      super.destroy();
      planPath(this.token.actor, null);
    }

    override _getWaypointLabelContext(waypoint: Waypoint, state: object) {
      const context = super._getWaypointLabelContext(waypoint, state);
      if ( !context || waypoint.next || (waypoint.stage === "passed") ) return context;
      const {i18n} = globals.game;
      const actor = this.token.actor;
      const {speeds, resources} = actor?.system ?? {};
      const walk = resources?.movement?.value;
      // Each mode has its own Speed, less what this turn has spent (movementBudgetForActor).
      const mode = willingMode(waypoint.action ?? this.token.document.movementAction ?? "walk", actor);
      const speed = (speeds && Number.isFinite(resources?.movement?.spent)) ? remainingMovement(mode, speeds, resources!.movement!.spent!) : walk;
      // On another creature's turn a player's creature has only the feet an effect gives it (movementBudgetForActor).
      const own = globals.game.user?.isGM || !actor || movementTurn(actor);
      const free = freeMovementFeet(actor);
      const value = Number.isFinite(speed) ? (own ? speed! : 0) + free : undefined;
      const [start, ...waypoints] = plannedPath(waypoint) as [Waypoint, ...Waypoint[]];
      // As the authority: a jump has a length only in an encounter.
      const tracked = movementTracked(actor as never);
      const jumps = tracked ? jumpCheck(this.token.document as never, {origin: start, waypoints}) : null;
      const planned = waypoint.measurement.cost - ((start.stage === "passed") ? start.measurement.cost : 0) - (jumps?.saved ?? 0);
      // Whole feet are charged, for a diagonal of 7.07 too (movementPaymentFromEvaluation), once the whole way is affordable;
      // two sums of Difficult Terrain's parts of a foot must not come to 9.99.
      const cost = (globals.canvas.grid.isGridless || !(planned > value!)) ? Math.floor(planned + 1e-6) : planned;
      const tooFar = globals.game.user?.isGM ? null : jumps?.tooFar;
      // Outside a fight no Speed limits a move, so there is none left to tell.
      const left = tracked && Number.isFinite(value) && Number.isFinite(cost) ? value! - cost : null;
      // What the counter will read: the feet an effect gives are walked first, and on another creature's turn only those are;
      // outside a fight a walk costs nothing. It counts the Speed its Token is set to move with, which another way may outrun.
      if ( (waypoint.stage === "planned") && (waypoint.userId === globals.game.user?.id) ) {
        const shown = movementCounter(this.token.document.movementAction, actor as never)?.current ?? walk!;
        const after = ((left === null) || !(own || free)) ? null : (left < 0) ? left : own ? Math.max(0, Math.min(shown + free - cost, shown)) : null;
        planPath(actor, (after === null) ? null : Math.round(after * 100) / 100);
      }
      return {...context, wildpath: {
        ...(left === null ? {} : {left: left < 0 ? i18n.localize((own || free) ? "WILDPATH.RULER.Over" : "WILDPATH.ACTIONBAR.Reason.OwnTurn")
          : i18n.format("WILDPATH.RULER.Left", {distance: Math.round(left * 100) / 100, units: globals.canvas.grid.units}), over: left < 0}),
        threats: [...(tooFar ? [i18n.format("WILDPATH.RULER.Jump", {limit: Math.floor(tooFar.limit), units: globals.canvas.grid.units})] : []),
          ...movementWarnings(this.token, pathPositions(this.token, waypoint))]}};
    }
  }
  globals.CONFIG.Token.rulerClass = WildPathTokenRuler;
  // Foundry's own cost of these moves, on the ruler: what the authority charges, the mode's extra feet beside the terrain's
  // and those of a creature it drags. V14 costs a larger Token space by space and takes the median; the authority charges
  // Difficult Terrain when any space is in it, and a drag when none is still beside the creature dragged.
  const drag = new WeakMap<object, number>();
  globals.CONFIG.Token.movement.costAggregator = results => {
    const dragged = results.map(({to}) => drag.get(to) ?? 0);
    return Math.max(...results.map(({cost}, index) => cost - dragged[index]!)) + Math.min(...dragged);
  };
  for ( const mode of ["walk", "jump", "crawl", "swim", "climb", "fly", "burrow"] ) {
    const action = globals.CONFIG.Token.movement.actions[mode];
    if ( action ) action.getCostFunction = token => {
      const extra = willingCostMultiplier(mode, token.actor) - 1;
      const drags = dragPolicy(token as never);
      const dragged = (to: unknown) => {
        const {field} = foundryOffsetToGridField(to as never, {scene: token.parent} as never) as {field?: Data};
        const {k} = to as {k?: number};
        const levels = (k === undefined) ? undefined : {bottom: k, top: k + Math.max(Math.ceil(Number((token as {depth?: number}).depth) || 1), 1) - 1};
        return Boolean(field && drags?.([field], levels));
      };
      const terrain = difficultTerrainPolicy(token as never);
      // Where the core counts terrain (its cost is not the distance), what that space costs this creature instead.
      const own = (cost: number, from: unknown, to: unknown, distance: number) => {
        if ( !(token.parent as {regions?: unknown} | null)?.regions || !Number.isFinite(cost) || (cost === distance) ) return cost;
        // A jump goes over the ground (jumpCheck).
        if ( (mode === "jump") && canJump(token.actor as never) ) return distance;
        const [before, field] = [from, to].map(at => (foundryOffsetToGridField(at as never, {scene: token.parent} as never) as {field?: Data}).field);
        // Without fields an offset is a pixel: the middle of a step the core cuts at each terrain's edge.
        const [a, b] = [from, to] as {i: number; j: number}[];
        const place = field ? {fromFootprint: {fields: before ? [before] : []}, toFootprint: {fields: [field]}}
          : {from: [{x: a!.j, y: a!.i}], points: [{x: (a!.j + b!.j) / 2, y: (a!.i + b!.i) / 2}]};
        // Where the step ends, as the authority judges it.
        const {elevation} = (token.parent as {grid?: {getTopLeftPoint?(offset: unknown): {elevation?: number}}} | null)?.grid?.getTopLeftPoint?.(to) ?? {};
        return terrain?.({...place, elevation, defaultAmount: distance, movementMode: mode})?.amount ?? distance;
      };
      return (cost, from, to, distance) => {
        const pulled = (drags && dragged(to)) ? distance : 0;
        drag.set(to as object, pulled); // `to` is the aggregator's own entry
        return own(cost, from, to, distance) + (distance * extra) + pulled;
      };
    };
  }
}
