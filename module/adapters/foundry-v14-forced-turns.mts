/**
 * Forced turns: what a `Compel` with `forced` (rule-elements.md) makes its creature do, the active GM carries out as that
 * creature's turn starts, once the GM agrees: it moves as its `move` directs, on its own Speed and like any move of its own
 * (Opportunity Attacks, areas, terrain), then makes one attack on the creature its `attack` directs, paid like any it uses.
 * Everyone reads that it was forced; skipped, nothing is spent and its turn is its own (its other Compel rules still hold).
 */

import {actionUnavailableReason} from "../helpers/action-bar-context.mjs";
import {actionDefinitionFromAction} from "../helpers/action-definitions.mjs";
import {chooseClickAttack, isPlainWeaponAttack, type ClickAttack} from "../helpers/click-attack.mjs";
import {commonAction} from "../helpers/common-actions.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {rangeBandForDistance} from "../resolvers/action-pipeline-resolver.mjs";
import {WILDPATH} from "../config.mjs";
import {rollAmount} from "./foundry-digital-roll-provider.mjs";
import {tokenDistance} from "./foundry-v14-auras.mjs";
import {deadCreature, ownTurnCombat} from "./foundry-v14-creature-tokens.mjs";
import {anchorsOf, compelledBy, visibleCreatures, type Compulsion} from "./foundry-v14-fear.mjs";
import {forcedDestination, forcedStepBlocker, randomOrigin, type PushToken} from "./foundry-v14-forced-movement.mjs";
import {movementLeft, voluntaryMovementPolicies} from "./foundry-v14-movement-adapter.mjs";
import {placeContext} from "./foundry-v14-senses.mjs";
import {centreOf, createFoundryV14TacticalGridAdapter} from "./foundry-v14-tactical-grid-adapter.mjs";
import {sceneCollision} from "./foundry-v14-walls.mjs";
import {walkBest} from "./foundry-v14-walk-path.mjs";

type Data = Record<string, unknown>;
interface Point {x: number; y: number}
interface AttackItem {id?: string | null; uuid?: string | null; name?: string; type?: string; system?: {active?: boolean}}
interface ForcedActor {id: string; uuid: string; name?: string; items: Iterable<AttackItem>; statuses?: Iterable<string>; system?: Data; getExtraAttacks?(): string[]}
type ForcedToken = Omit<PushToken, "actor"> & {uuid?: string; hidden?: boolean; movementAction?: string; actor?: ForcedActor | null;
  parent?: (NonNullable<PushToken["parent"]> & {id?: string}) | null;
  move(waypoints: object[], options: object): Promise<boolean>};
type Effect = Parameters<typeof anchorsOf>[1];
interface Question {effect: string; name: string; move: string | null; attack: string | null}
interface ForcedGame {user?: {id?: string}; users?: {activeGM?: {id?: string} | null};
  i18n?: {localize?(key: string): string; format?(key: string, data: Data): string}}

const conditions = (WILDPATH as {CONDITIONS: Record<string, {endsConcentration?: boolean}>}).CONDITIONS;
const incapacitated = (actor: ForcedActor) => [...(actor.statuses ?? [])].some(status => conditions[status]?.endsConcentration);

/** How far from as directed `distance` feet from what a move is measured from is: the least is where the creature goes. */
const MISSES: Readonly<Record<string, (distance: number, feet: number) => number>> = Object.freeze({away: distance => -distance, toward: distance => distance,
  within: (distance, feet) => Math.max(distance - feet, 0), outside: (distance, feet) => Math.max(feet - distance, 0)});

/**
 * The places `token` walks through to go as `move` directs, at most `most` feet: on a grid the way to the reachable field
 * nearest to what is directed, else (and in a random direction) the straight line until something stops it. Null: it stays.
 */
async function forcedWay(token: ForcedToken, {move, feet = 0, from, most, game}: {move: string; feet?: number; from: ForcedToken[]; most: number; game: ForcedGame}): Promise<Point[] | null> {
  const scene = token.parent!;
  const collides = sceneCollision(scene as never, {token: token as never});
  if ( (move !== "random") && !scene.grid.isGridless ) return walkBest({token: {document: token as never,
    getSnappedPosition: point => token.getSnappedPosition(point),
    constrainMovementPath: ([start, end]) => [[], Boolean(collides(token.getCenterPoint(start as Point), token.getCenterPoint(end as Point), {type: "move"}))]},
    targets: from.map(document => ({document})) as never, most, value: distance => MISSES[move]!(distance, feet)});
  const start = {x: token.x, y: token.y};
  const anchor = [...from].sort((a, b) => tokenDistance(token as never, a as never)! - tokenDistance(token as never, b as never)!)[0];
  const distance = anchor ? tokenDistance(token as never, anchor as never) ?? 0 : 0;
  const goes = {random: most, away: most, toward: distance, within: distance - feet, outside: feet - distance}[move] ?? 0;
  if ( goes <= 0 ) return null;
  const origin = (move === "random") ? await randomOrigin(token as never, game) : centreOf(anchor!);
  if ( !origin ) return null;
  const stops = forcedStepBlocker(scene, token as never, {collides});
  const gridFeet = Number(scene.grid.distance) || 5;
  const {transitionPolicy, stepCostPolicy} = voluntaryMovementPolicies(token, {elevation: token.elevation ?? 0} as never) as unknown as {
    transitionPolicy: ((step: object) => {ok: boolean} | null) | null; stepCostPolicy: ((step: object) => {amount: number} | null) | null};
  const adapter = createFoundryV14TacticalGridAdapter({scene: scene as never});
  const footprintAt = (position: Point) => (adapter.tokenToFootprint(token as never, {position: {elevation: token.elevation ?? 0, ...position}}) as {footprint?: unknown}).footprint;
  let spent = 0;
  // Without a grid it goes a foot a step (forcedDestination).
  const defaultAmount = scene.grid.isGridless ? 1 : gridFeet;
  const blocked = (from: Point, to: Point, position: Point, before: Point) => {
    if ( stops(from, to, position) ) return true;
    const step = {fromFootprint: footprintAt(before), toFootprint: footprintAt(position), movementKind: "voluntary", movementMode: token.movementAction ?? "walk",
      transitionIndex: 0, defaultAmount, path: {anchors: [0, 1, 2]}, ...(scene.grid.isGridless ? {points: [to]} : {})};
    if ( transitionPolicy?.(step)?.ok === false ) return true;
    spent += stepCostPolicy?.(step)?.amount ?? defaultAmount;
    return spent > most;
  };
  const end = forcedDestination(token as never, origin, Math.ceil(Math.min(goes, most) / gridFeet), {toward: ["toward", "within"].includes(move), blocked});
  return end && [start, end];
}

export function createFoundryForcedTurns({game, coordinator, logger = console, ask = askGM}: {game: ForcedGame;
  coordinator: {declareActionIntent(intent: Data): Promise<{ok?: boolean} | null | undefined>}; logger?: Pick<Console, "warn">;
  /** Whether the GM lets it happen. */
  ask?: (question: Question) => Promise<boolean>}) {
  const localize = (key: string) => game.i18n?.localize?.(key) ?? key;

  /** Tells the table that `token` is forced (its GM alone for a hidden one). */
  async function tell(token: ForcedToken, data: Data) {
    const {ChatMessage, foundry} = globalThis as unknown as {ChatMessage?: {create(data: Data, options: Data): Promise<unknown>; getSpeaker(data: Data): unknown};
      foundry: {utils: {escapeHTML(text: string): string}}};
    await ChatMessage?.create({speaker: ChatMessage.getSpeaker({token}), content: `<p>${foundry.utils.escapeHTML(game.i18n?.format?.("WILDPATH.FORCED.Told", data) ?? "")}</p>`},
      token.hidden ? {messageMode: "gm"} : {});
  }

  /** Walks `token` at most its movement left; whether it moved. */
  async function go(token: ForcedToken, way: Omit<Parameters<typeof forcedWay>[1], "most" | "game">) {
    const mode = token.movementAction;
    const most = movementLeft({actor: token.actor, movementMode: mode ?? "walk", grid: token.parent?.grid as never, game} as never);
    const points = (most > 0) ? await forcedWay(token, {...way, most, game}) : null;
    if ( !points ) return false;
    const start = {x: token.x, y: token.y};
    await token.move(points.slice(1).map(point => ({...point, ...(mode ? {action: mode} : {})})), {method: "dragging"});
    return (token.x !== start.x) || (token.y !== start.y);
  }

  /** The attack `token`'s creature has for `target`, as a click on it would choose, and how near it must be. */
  function attackOn(token: ForcedToken, target: ForcedToken): (ClickAttack<AttackItem> & {feet: number}) | null {
    const actor = token.actor!;
    const extraAttacks = actor.getExtraAttacks?.() ?? [];
    const distance = tokenDistance(token as never, target as never);
    const place = placeContext(token as never);
    const definitionOf = (action: AttackItem) => (actionDefinitionFromAction as (action: unknown, options: Data) => {ok: boolean;
      definition?: {attack?: {type?: string}; range?: {normal?: {value?: unknown}; distance?: {value?: unknown}; reach?: {value?: unknown}}}})(action, {actorSystem: actor.system});
    const candidate = (action: AttackItem) => {
      const {ok, definition} = definitionOf(action);
      if ( !ok || !isPlainWeaponAttack(definition as never, extraAttacks) ) return [];
      const band = (distance === null) ? null : (rangeBandForDistance as (range: unknown, distance: number) => {ok: boolean; band: string | null})(definition!.range, distance);
      return [{action, type: definition!.attack?.type ?? "melee", band: band?.ok ? band.band : null}];
    };
    const unarmed = commonAction(actor, "unarmed", {localize}) as AttackItem | null;
    const usable = (action: AttackItem) => !actionUnavailableReason({actor: actor as never, action, place, localize, targetInRange: () => true});
    const chosen = chooseClickAttack({attacks: [...actor.items].filter(item => (item.type === "action") && (item.system?.active !== false)).flatMap(candidate),
      fallback: (unarmed ? candidate(unarmed)[0] : null) ?? null, usable, walkable: usable});
    if ( !chosen ) return null;
    const range = definitionOf(chosen.action).definition?.range;
    return {...chosen, feet: Number(range?.normal?.value ?? range?.distance?.value ?? range?.reach?.value) || 5};
  }

  /** One of `tokens`, by the dice policy when there are several; null when the die is closed unrolled. */
  async function oneOf(tokens: ForcedToken[]) {
    if ( tokens.length < 2 ) return tokens[0] ?? null;
    const rolled = await rollAmount({type: "dice", number: 1, faces: tokens.length}, {}, localize("WILDPATH.FORCED.Target"), {game: game as never}) as {total: number} | null;
    return rolled ? tokens[Math.max(1, Math.min(rolled.total, tokens.length)) - 1]! : null;
  }

  /**
   * Its one attack: on the nearest it can see, on one at random (of those it can attack where it stands, else of all it can
   * walk to) or on its anchor. Unless its rule moved it already, it first walks until the attack reaches.
   */
  async function attack(token: ForcedToken, effect: Effect, rule: Compulsion) {
    const seen = visibleCreatures(token as never, {hidden: false}) as unknown as ForcedToken[];
    const anchors = (rule.attack === "anchor") ? new Set(anchorsOf(token as never, effect, rule).map(({id}) => id)) : null;
    const options = seen.filter(({id}) => !anchors || anchors.has(id)).flatMap(target => {
      const chosen = attackOn(token, target);
      return (chosen && ((chosen.state === "ready") || (chosen.walkable && !rule.move))) ? [{target, chosen}] : [];
    });
    const ready = options.filter(({chosen}) => chosen.state === "ready");
    const nearest = (list: ForcedToken[]) => {
      const feet = list.map(target => tokenDistance(token as never, target as never) ?? Infinity);
      return list.filter((_target, index) => feet[index] === Math.min(...feet));
    };
    const pool = (rule.attack === "nearest") ? nearest(seen).filter(target => options.some(option => option.target === target))
      : (ready.length ? ready : options).map(({target}) => target);
    const target = await oneOf((rule.attack === "random") ? pool : nearest(pool));
    if ( !target ) return false;
    let chosen = attackOn(token, target);
    if ( chosen?.state === "outOfRange" ) {
      await go(token, {move: "within", feet: chosen.feet, from: [target]});
      chosen = attackOn(token, target);
    }
    if ( chosen?.state !== "ready" ) return false;
    const actor = token.actor!;
    const sceneId = token.parent?.id ?? null;
    const declared = await coordinator.declareActionIntent({actorRef: actor.uuid, actionRef: chosen.action.uuid ?? `Item.${chosen.action.id}`,
      source: {tokenId: token.id, tokenRef: token.uuid ?? null, sceneId}, targetRefs: [{actorRef: target.actor?.uuid ?? null, actorId: target.actor?.id ?? null, tokenId: target.id, sceneId}]});
    return declared?.ok !== false;
  }

  /**
   * As a creature's turn starts, after what else answers it: each `forced` compulsion on it, one after another, asked of the
   * GM first. A creature dead or Incapacitated does nothing. Never awaited by the turn.
   */
  async function onTurnStart({combatant}: {combatant?: {token?: unknown} | null}) {
    const token = (combatant?.token ?? null) as ForcedToken | null;
    const actor = token?.actor;
    if ( !token?.parent || !actor || !game.user?.id || (game.users?.activeGM?.id !== game.user.id) ) return;
    for ( const {effect, rules} of compelledBy(actor as never) ) for ( const rule of rules.filter(({forced}) => forced) ) {
      const holds = () => !deadCreature(actor as never) && !incapacitated(actor) && Boolean(ownTurnCombat(token as never, game as never))
        && compelledBy(actor as never).some(each => each.effect === effect);
      if ( !holds() ) continue;
      const data = {effect: effect.name ?? "", name: token.name ?? actor.name ?? ""};
      // The turn may have passed, or the effect ended, while the GM was asked.
      if ( !await ask({...data, move: rule.move ?? null, attack: rule.attack ?? null}) || !holds() ) continue;
      await tell(token, data);
      if ( rule.move ) {
        const from = (rule.move === "random") ? [] : anchorsOf(token as never, effect, rule) as unknown as ForcedToken[];
        if ( !((rule.move === "random") || from.length) || !await go(token, {move: rule.move, from, ...(rule.feet ? {feet: rule.feet} : {})}) ) gmNotice("WILDPATH.NOTICE.ForcedNoMove", data, undefined, {logger});
      }
      if ( rule.attack && holds() && !await attack(token, effect, rule) ) {
        gmNotice("WILDPATH.NOTICE.ForcedNoAttack", data, undefined, {logger});
      }
    }
  }

  return {onTurnStart};
}

/** Asks this GM whether a forced turn happens. */
async function askGM({effect, name, move, attack}: Question): Promise<boolean> {
  const {game: {i18n}, foundry: {applications: {api: {DialogV2}}, utils: {escapeHTML}}} = globalThis as unknown as {
    game: {i18n: {localize(key: string): string; format(key: string, data: Data): string}};
    foundry: {applications: {api: {DialogV2: {confirm(options: Data): Promise<boolean | null>}}}; utils: {escapeHTML(text: string): string}}};
  const what = [move && i18n.localize(`WILDPATH.FORCED.Move.${move}`), attack && i18n.localize(`WILDPATH.FORCED.Attack.${attack}`)].filter(Boolean);
  return await DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"], window: {title: i18n.localize("WILDPATH.FORCED.Title")},
    content: `<p>${escapeHTML(i18n.format("WILDPATH.FORCED.Ask", {effect, name}))}</p><ul>${what.map(line => `<li>${line}</li>`).join("")}</ul>`,
    yes: {label: i18n.localize("WILDPATH.FORCED.Yes")}, no: {label: i18n.localize("WILDPATH.FORCED.No")}, rejectClose: false}) === true;
}
