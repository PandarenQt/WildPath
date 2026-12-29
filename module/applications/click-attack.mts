import {chooseClickAttack, isPlainWeaponAttack, type ClickAttack} from "../helpers/click-attack.mjs";
import {actionUnavailableReason, knocksOut, oddsView, reasonLines, type OddsEntry} from "../helpers/action-bar-context.mjs";
import {actionDefinitionFromAction} from "../helpers/action-definitions.mjs";
import {commonAction} from "../helpers/common-actions.mjs";
import {eligibleTargetInRange, tokenDistance} from "../adapters/foundry-v14-auras.mjs";
import {deadCreature, ownTurnCombat} from "../adapters/foundry-v14-creature-tokens.mjs";
import {canBeSearched, searchCreature} from "./give-take.mjs";
import {lookingFrom} from "../adapters/foundry-v14-acting-origin.mjs";
import {placeContext, underwaterContext} from "../adapters/foundry-v14-senses.mjs";
import {tokensHostile} from "../adapters/foundry-v14-hostility.mjs";
import {rangeBandForDistance} from "../resolvers/action-pipeline-resolver.mjs";
import {cancelPicking, isPicking} from "./area-placement.mjs";
import {movementLeft} from "../adapters/foundry-v14-movement-adapter.mjs";
import {walkWithin, type WalkToken} from "../adapters/foundry-v14-walk-path.mjs";
import {actionCover, foundryActionOdds} from "../resolvers/foundry-multiplayer-runtime.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";

/**
 * Click an enemy to attack it: on its own turn, a player's plain click on a hostile creature targets it and uses the
 * attack `chooseClickAttack` picks, through `Item#use` like any other; hovering it shows that attack first. Out of range
 * or behind Total Cover,
 * the first click shows the way there within the movement left, and the second walks it and attacks. Every other
 * click stays Foundry's (but a player's double click on a creature that can be searched: give-take): the GM's, one on a creature its user owns, one with a key held, one off turn or out of combat.
 */

type Data = Record<string, unknown>;
interface AttackAction {id?: string | null; name?: string; type?: string; system?: {active?: boolean; definition?: unknown};
  use?(options?: UseOptions): Promise<unknown>}
interface UseOptions {knockOut?: boolean}
interface ClickActor {uuid: string; name?: string; items: Iterable<AttackAction>; statuses?: Iterable<string>; system?: Data; getExtraAttacks?(): string[]}
interface TokenDoc {id: string; name?: string; hidden?: boolean; disposition?: number; parent?: unknown; actor?: ClickActor | null;
  elevation?: number; depth?: number; level?: unknown}
export interface ClickToken {document: TokenDoc; actor?: ClickActor | null; isOwner?: boolean; visible?: boolean; destroyed?: boolean;
  center: {x: number; y: number}; bounds: {top: number}; setTarget(targeted: boolean, options: {releaseOthers: boolean}): void}
interface PointerLike {type?: string; button?: number; clientX: number; clientY: number;
  shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean}
interface HighlightGrid {addHighlightLayer(name: string): unknown; destroyHighlightLayer(name: string): void;
  highlightPosition(name: string, options: {x: number; y: number; color?: number; border?: number; alpha?: number}): void}
interface Walker extends WalkToken {document: WalkToken["document"] & {move(waypoints: object[], options: object): Promise<boolean>;
  getOccupiedGridSpaceOffsets?(position: object): unknown[]; parent?: {grid: {getTopLeftPoint(offset: unknown): {x: number; y: number}}} | null};
  movementAnimationPromise?: Promise<unknown> | null}
/** The way shown for the next click, until its target is left or a Token, creature or turn changes. */
interface Walk {source: Walker; target: ClickToken; points: Array<{x: number; y: number}>; cost: number; warnings: string[]}
interface TokenBase {
  _canControl(user: unknown, event?: PointerLike): boolean;
  _canView(user: unknown, event?: PointerLike): boolean; _onClickLeft2(event: PointerLike): unknown;
  _onClickLeft(event: PointerLike): unknown; _onUnclickLeft(event: PointerLike): unknown;
  _onLongPress(event: PointerLike, origin: unknown): unknown;
  _onHoverIn(event: PointerLike, options?: unknown): unknown; _onHoverOut(event: PointerLike, options?: unknown): unknown;
  _isVisionSource(): boolean;
}
interface Globals {
  canvas?: {ready?: boolean; level?: {id?: string}; visibility?: {tokenVision?: boolean}; grid: {units: string}; interface: {grid: HighlightGrid}; regions?: {_placementContext?: unknown};
    tokens?: {active?: boolean; controlled: ClickToken[]; hover?: ClickToken | null; _draggedToken?: unknown; _movementPlanningContext?: unknown};
    controls?: {ruler?: {active?: boolean}};
    clientCoordinatesFromCanvas(point: {x: number; y: number}): {x: number; y: number}};
  game: {activeTool?: string; user?: {isGM?: boolean}; settings?: {get(scope: string, key: string): unknown};
    i18n: {localize(key: string): string; format(key: string, data: Data): string}};
  ui: {notifications: {warn(message: string): unknown}};
  CONFIG: {Item: {documentClass: {prototype: {use(this: unknown, options?: UseOptions): Promise<unknown>}}}};
  Hooks: {on(name: string, callback: (...args: unknown[]) => unknown): number};
}
const globals = globalThis as unknown as Globals;

/** Beyond this distance between press and release it was a drag. */
const CLICK_SLOP_PX = 6;
/** A press this soon after an attack is the second half of a double click. */
const DOUBLE_CLICK_MS = 400;

const enabled = () => { try { return globals.game.settings?.get("wildpath", "clickToAttack") === true; } catch (_error) { return false; } };

/** The Token a click acts for: the one Token its user has selected, on its own turn; else null. */
function actingToken(): ClickToken | null {
  const {canvas, game} = globals;
  const layer = canvas?.tokens;
  if ( !enabled() || isPicking() || !canvas?.ready || !layer?.active || (game.activeTool !== "select") || (layer.controlled.length !== 1) ) return null;
  // Foundry's own click modes come first: measuring, a drag, a planned move, a Region being placed.
  if ( canvas.controls?.ruler?.active || layer._draggedToken || layer._movementPlanningContext || canvas.regions?._placementContext ) return null;
  const token = layer.controlled[0]!;
  return (token.isOwner && token.actor && ownTurnCombat(token.document as never)) ? token : null;
}

/** Whether `target` has Total Cover from this attack, made where `source` stands or from `point`. */
function covered(source: ClickToken, target: ClickToken, definition: unknown, point?: {x: number; y: number}) {
  const document = source.document as Walker["document"] & TokenDoc;
  const sourceToken = point ? {id: document.id, parent: document.parent, actor: source.actor, disposition: document.disposition,
    elevation: document.elevation, depth: document.depth, level: document.level,
    getOccupiedGridSpaceOffsets: () => document.getOccupiedGridSpaceOffsets?.({...document.toObject(true), ...point}) ?? []} : document;
  return actionCover({definition, sourceToken, targetToken: target.document}) === "total";
}

type AttackNow = ClickAttack<AttackAction> & {source: ClickToken; covered: boolean};
/**
 * The attack a plain click on `target` makes now, and the Token making it; null when that click is Foundry's. `covered`:
 * one it has in range is stopped by Total Cover alone, which counts as out of range (walk around it).
 */
export function clickAttackOn(target: ClickToken): AttackNow | null {
  if ( globals.game.user?.isGM || target.isOwner || !target.actor || !target.visible || deadCreature(target.actor) ) return null;
  const source = actingToken();
  if ( !source || (source === target) || !tokensHostile(source.document as never, target.document as never) ) return null;
  const actor = source.actor!;
  const distance = tokenDistance(source.document as never, target.document as never);
  const extraAttacks = actor.getExtraAttacks?.() ?? [];
  let hidden = false;
  const candidate = (action: AttackAction) => {
    const result = (actionDefinitionFromAction as (action: unknown, options: Data) => {ok: boolean;
      definition?: {attack?: {type?: string}; range?: unknown}})(action, {actorSystem: actor.system});
    if ( !result.ok || !isPlainWeaponAttack(result.definition as never, extraAttacks) ) return [];
    const band = (distance === null) ? null : (rangeBandForDistance as (range: unknown, distance: number) => {ok: boolean; band: string | null})(
      result.definition!.range, distance);
    let inBand = band?.ok ? band.band : null;
    // Underwater a weapon reaches no farther than its normal range.
    if ( (inBand === "long") && underwaterContext(source.document as never, result.definition as never).weaponUnderwater ) inBand = null;
    if ( inBand && covered(source, target, result.definition) ) {
      hidden = true;
      inBand = null;
    }
    return [{action, type: result.definition!.attack?.type ?? "melee", band: inBand}];
  };
  const attacks = [...actor.items].filter(item => (item.type === "action") && (item.system?.active !== false)).flatMap(candidate);
  const reason = (action: AttackAction, targetInRange: (definition: unknown) => boolean) => actionUnavailableReason({actor: actor as never, action, place,
    localize: key => globals.game.i18n.localize(key), targetInRange});
  const unarmed = commonAction(actor, "unarmed", {localize: key => globals.game.i18n.localize(key)}) as AttackAction | null;
  const place = placeContext(source.document as never);
  const chosen = chooseClickAttack({attacks, fallback: (unarmed ? candidate(unarmed)[0] : null) ?? null,
    usable: action => !reason(action, definition => eligibleTargetInRange(definition as never, source.document as never)),
    walkable: action => !reason(action, () => true)});
  return chosen ? {...chosen, source, covered: hidden && (chosen.state === "outOfRange")} : null;
}

/* -------------------------------------------- */
/*  The way to an enemy out of range            */
/* -------------------------------------------- */

const WALK_LAYER = "wildpath-walk";
let walk: Walk | null = null;

function forgetWalk() {
  if ( walk ) globals.canvas?.interface?.grid.destroyHighlightLayer(WALK_LAYER);
  walk = null;
}

const walkTo = (target: ClickToken) => ((walk?.target === target) ? walk : null);

/** Work out the way that brings `target` in the attack's normal range, and draw it; false without one. */
async function planWalk(attack: AttackNow, target: ClickToken): Promise<boolean> {
  forgetWalk();
  const actor = attack.source.actor!;
  const {definition} = (actionDefinitionFromAction as (action: unknown, options: Data) => {definition?: {range?: {normal?: {value?: unknown};
    distance?: {value?: unknown}; reach?: {value?: unknown}}}})(attack.action, {actorSystem: actor.system});
  const range = definition?.range;
  const feet = Number(range?.normal?.value ?? range?.distance?.value ?? range?.reach?.value);
  const source = attack.source as unknown as Walker;
  const left = movementLeft({actor, movementMode: source.document.movementAction ?? "walk", grid: source.document.parent?.grid as never});
  const way = Number.isFinite(feet) ? walkWithin({token: source, target: target as unknown as WalkToken, feet, most: left,
    clear: point => !covered(attack.source, target, definition, point)}) : null;
  if ( !way ) return false;
  const {movementWarnings} = await import("./token-ruler.mjs");
  if ( globals.canvas?.tokens?.hover !== target ) return true;
  const base = source.document.toObject(true);
  walk = {source, target, ...way,
    warnings: movementWarnings(source as never, way.points.map(point => ({...base, ...point})))};
  const {grid} = globals.canvas!.interface;
  grid.addHighlightLayer(WALK_LAYER);
  for ( const point of way.points.slice(1) ) for ( const offset of source.document.getOccupiedGridSpaceOffsets?.(point) ?? [] ) {
    grid.highlightPosition(WALK_LAYER, {...source.document.parent!.grid.getTopLeftPoint(offset), color: 0xe0b44c, border: 0xe0b44c, alpha: 0.35});
  }
  return true;
}

/** Walk the way shown, as any drag would (Opportunity Attacks, areas, terrain); true once it stands at its end. */
async function walkWay({source, points}: Walk) {
  const action = source.document.movementAction;
  const end = points.at(-1)!;
  await source.document.move(points.slice(1).map(point => ({...point, ...(action ? {action} : {})})), {method: "dragging"});
  await source.movementAnimationPromise;
  // Foundry stores whole pixels; a hex's own corner is none.
  return (source.document._source.x === Math.round(end.x)) && (source.document._source.y === Math.round(end.y));
}

let attacking = false;
let attackedAt = -Infinity;
/** Make the attack a click on `target` makes. One at a time: a double click attacks once. */
export async function clickAttack(target: ClickToken) {
  let attack = attacking ? null : clickAttackOn(target);
  if ( !attack ) return;
  const {game, ui, CONFIG} = globals;
  const way = walkTo(target);
  if ( (attack.state === "outOfRange") && !way ) {
    attackedAt = Date.now();
    if ( !attack.walkable ) return void ui.notifications.warn(game.i18n.localize(attack.covered ? "WILDPATH.COVER.TotalRefused" : "WILDPATH.REFUSAL.OutOfRange"));
    if ( !await planWalk(attack, target) ) return void ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.CLICKATTACK.NoWay", {name: target.document.name ?? ""})));
    return showCard(target);
  }
  attacking = true;
  hideCard();
  try {
    if ( attack.state === "outOfRange" ) {
      // Judged again where it stopped: something may have stopped it, or its target may be gone.
      const there = await walkWay(way!);
      const next = there ? clickAttackOn(target) : null;
      if ( next?.state !== "ready" ) return void ui.notifications.warn(game.i18n.localize("WILDPATH.CLICKATTACK.Stopped"));
      attack = next;
    }
    target.setTarget(true, {releaseOthers: true});
    // The Unarmed Strike is no Item: Item#use runs on the Action this creature has for it. An unusable one says why.
    const options = knocksOut(attack.source.actor!.uuid) ? {knockOut: true} : {};
    await (attack.action.use ? attack.action.use(options) : CONFIG.Item.documentClass.prototype.use.call(attack.action, options));
  } finally {
    attacking = false;
    attackedAt = Date.now();
    refreshCard();
  }
}

/* -------------------------------------------- */
/*  The hover card                              */
/* -------------------------------------------- */

let card: HTMLElement | null = null;
let shown: ClickToken | null = null;

function hideCard() {
  shown = null;
  forgetWalk();
  if ( card ) card.hidden = true;
  delete document.body.dataset.wildpathCursor;
}

/** The card over `target`: the attack, out of range or not, and its odds where this user may see them. */
function showCard(target: ClickToken) {
  const attack = attacking ? null : clickAttackOn(target);
  if ( !attack ) return hideCard();
  const {canvas, game} = globals;
  const line = (className: string, text: string) => {
    const element = document.createElement("div");
    element.className = className;
    element.textContent = text;
    return element;
  };
  if ( !card ) {
    card = document.createElement("div");
    card.id = "wildpath-click-attack";
    document.body.append(card);
  }
  const lines = [line("attack-name", attack.action.name ?? "")];
  const way = (attack.state === "outOfRange") ? walkTo(target) : null;
  if ( !way ) forgetWalk();
  if ( way ) lines.push(line("attack-chance", game.i18n.format("WILDPATH.CLICKATTACK.Walk", {distance: String(Math.round(way.cost)), units: canvas!.grid.units})),
    ...way.warnings.map(text => line("attack-refused", text)), line("attack-detail", game.i18n.localize("WILDPATH.CLICKATTACK.Again")));
  else if ( attack.state === "outOfRange" ) lines.push(line("attack-refused", game.i18n.localize(attack.covered ? "WILDPATH.CONDITIONS.CoverTotal" : "WILDPATH.CLICKATTACK.OutOfRange")),
    ...(attack.walkable ? [line("attack-detail", game.i18n.localize("WILDPATH.CLICKATTACK.ShowWay"))] : []));
  else if ( attack.state === "unavailable" ) lines.push(line("attack-refused", game.i18n.localize("WILDPATH.ACTIONBAR.Unavailable")));
  else {
    const odds = (foundryActionOdds as unknown as (options: Data) => OddsEntry[])({actor: attack.source.actor, action: attack.action,
      sourceToken: attack.source.document, targetTokens: [target.document], user: game.user});
    const view = oddsView(odds);
    const data = view?.lines[0]?.data;
    if ( view && data ) {
      const mode = view.lines[0]!.mode;
      lines.push(line("attack-chance", game.i18n.format("WILDPATH.CLICKATTACK.Chance", {chance: view.badge})),
        line("attack-detail", game.i18n.format("WILDPATH.CLICKATTACK.Versus", {...data, mode: mode ? game.i18n.localize(mode) : ""})),
        ...reasonLines(odds[0]?.reasons, game.i18n).map(text => line("attack-detail", text)));
    }
  }
  card.replaceChildren(...lines);
  card.hidden = false;
  shown = target;
  document.body.dataset.wildpathCursor = ((attack.state === "ready") || way) ? "attack" : "refused";
  // Above the Token, or below its top edge when there is no room, and inside the window.
  const at = canvas!.clientCoordinatesFromCanvas({x: target.center.x, y: target.bounds.top});
  const {width, height} = card.getBoundingClientRect();
  card.style.left = `${Math.max(4, Math.min(at.x - (width / 2), window.innerWidth - width - 4))}px`;
  card.style.top = `${Math.max(4, at.y - height - 8)}px`;
}

/** What the card says may have changed (a move, a turn, a spent Action): work it out again for the hovered Token. */
function refreshCard() {
  const hovered = globals.canvas?.tokens?.hover ?? null;
  if ( hovered && !hovered.destroyed ) showCard(hovered);
  else if ( shown ) hideCard();
}

/* -------------------------------------------- */

/** Whether a press is a plain left click: a key held is Foundry's (Shift adds to a selection). */
const plain = (event?: PointerLike) => (event?.type === "pointerdown") && ((event.button ?? 0) === 0)
  && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;

/** Whether a double click on `token` searches it: it can be, and this player may not open its sheet. */
const searchedOnly = (token: ClickToken) => !globals.game.user?.isGM && !token.document.hidden && canBeSearched(token.document.actor as never)
  && !(token.document.actor as unknown as {testUserPermission(user: unknown, level: string): boolean}).testUserPermission(globals.game.user, "LIMITED");

/** Let a player's click on an enemy's Token attack it (at init: Tokens drawn later use this class). */
export function registerClickAttack(config: {Token?: {objectClass?: unknown}}) {
  const Base = config.Token?.objectClass as (new (...args: never[]) => TokenBase) | undefined;
  if ( !config.Token || !Base ) return;
  class WildPathClickToken extends Base {
    /** Where the press that may attack began. */
    #press: {x: number; y: number} | null = null;

    /** @inheritDoc So is one an Action is being aimed from, sight of its own or not. */
    override _isVisionSource() {
      if ( super._isVisionSource() ) return true;
      const {canvas} = globals;
      const token = this as unknown as ClickToken & {document: {level?: string}};
      return !!lookingFrom(token.document) && !!canvas?.visibility?.tokenVision && (token.document.level === canvas.level?.id);
    }

    /** @inheritDoc A player may not control an enemy's Token, so Foundry would drop the press before `_onClickLeft`. */
    override _canControl(user: unknown, event?: PointerLike) {
      return super._canControl(user, event) || (plain(event) && !!clickAttackOn(this as unknown as ClickToken));
    }

    /** @inheritDoc A dead creature, or one the GM opened, is searched by a player who may not open its sheet. */
    override _canView(user: unknown, event?: PointerLike) {
      return super._canView(user, event) || (plain(event) && (globals.game.activeTool === "select") && searchedOnly(this as unknown as ClickToken));
    }

    /** @inheritDoc */
    override _onClickLeft2(event: PointerLike) {
      if ( !searchedOnly(this as unknown as ClickToken) ) return super._onClickLeft2(event);
      (event as unknown as Event).stopPropagation();
      const {actor, name} = (this as unknown as ClickToken).document;
      void searchCreature(actor as never, undefined, name);
    }

    /** @inheritDoc The attack waits for the release, so a drag or a long press (a ping) is none. */
    override _onClickLeft(event: PointerLike) {
      this.#press = null;
      if ( !plain(event) || !clickAttackOn(this as unknown as ClickToken) ) return super._onClickLeft(event);
      (event as unknown as Event).stopPropagation();
      if ( (Date.now() - attackedAt) > DOUBLE_CLICK_MS ) this.#press = {x: event.clientX, y: event.clientY};
    }

    /** @inheritDoc */
    override _onUnclickLeft(event: PointerLike) {
      const press = this.#press;
      this.#press = null;
      if ( !press ) return super._onUnclickLeft(event);
      (event as unknown as Event).stopPropagation();
      if ( Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP_PX ) void clickAttack(this as unknown as ClickToken);
    }

    /** @inheritDoc */
    override _onLongPress(event: PointerLike, origin: unknown) {
      this.#press = null;
      return super._onLongPress(event, origin);
    }

    /** @inheritDoc */
    override _onHoverIn(event: PointerLike, options?: unknown) {
      const result = super._onHoverIn(event, options);
      showCard(this as unknown as ClickToken);
      return result;
    }

    /** @inheritDoc */
    override _onHoverOut(event: PointerLike, options?: unknown) {
      if ( shown === (this as unknown as ClickToken) ) hideCard();
      return super._onHoverOut(event, options);
    }
  }
  config.Token.objectClass = WildPathClickToken;
  for ( const hook of ["controlToken", "updateToken", "deleteToken", "updateActor", "updateCombat", "deleteCombat"] ) {
    globals.Hooks.on(hook, () => { forgetWalk(); if ( shown || globals.canvas?.tokens?.hover ) refreshCard(); });
  }
  // A creature that dies is no longer aimed at, so the next Action asks for its target; one targeted when dead (Revivify) stays.
  globals.Hooks.on("applyTokenStatusEffect", (token, statusId, active) => {
    const target = token as {targeted?: Set<unknown>; setTarget(on: boolean, options: Data): void};
    if ( active && (statusId === "dead") && target.targeted?.has(globals.game.user) ) target.setTarget(false, {releaseOthers: false});
  });
  // Another Scene has none of the creatures being aimed at.
  globals.Hooks.on("canvasTearDown", cancelPicking);
  // The card stands on the screen, not on the canvas: a pan or zoom leaves it behind.
  for ( const hook of ["canvasPan", "canvasTearDown"] ) globals.Hooks.on(hook, () => { if ( shown ) hideCard(); });
}
