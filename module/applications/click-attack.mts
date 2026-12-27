import {chooseClickAttack, isPlainWeaponAttack, type ClickAttack} from "../helpers/click-attack.mjs";
import {actionUnavailableReason, oddsView, reasonLines, type OddsEntry} from "../helpers/action-bar-context.mjs";
import {actionDefinitionFromAction} from "../helpers/action-definitions.mjs";
import {commonAction} from "../helpers/common-actions.mjs";
import {eligibleTargetInRange, tokenDistance} from "../adapters/foundry-v14-auras.mjs";
import {deadCreature, ownTurnCombat} from "../adapters/foundry-v14-creature-tokens.mjs";
import {placeContext} from "../adapters/foundry-v14-senses.mjs";
import {tokensHostile} from "../adapters/foundry-v14-hostility.mjs";
import {rangeBandForDistance} from "../resolvers/action-pipeline-resolver.mjs";
import {cancelPicking, isPicking} from "./area-placement.mjs";
import {foundryActionOdds} from "../resolvers/foundry-multiplayer-runtime.mjs";

/**
 * Click an enemy to attack it: on its own turn, a player's plain click on a hostile creature targets it and uses the
 * attack `chooseClickAttack` picks, through `Item#use` like any other; hovering it shows that attack first. Every other
 * click stays Foundry's: the GM's, one on a creature its user owns, one with a key held, one off turn or out of combat.
 */

type Data = Record<string, unknown>;
interface AttackAction {id?: string | null; name?: string; type?: string; system?: {active?: boolean; definition?: unknown}; use?(): Promise<unknown>}
interface ClickActor {uuid: string; name?: string; items: Iterable<AttackAction>; statuses?: Iterable<string>; system?: Data; getExtraAttacks?(): string[]}
interface TokenDoc {id: string; name?: string; hidden?: boolean; disposition?: number; parent?: unknown; actor?: ClickActor | null}
export interface ClickToken {document: TokenDoc; actor?: ClickActor | null; isOwner?: boolean; visible?: boolean; destroyed?: boolean;
  center: {x: number; y: number}; bounds: {top: number}; setTarget(targeted: boolean, options: {releaseOthers: boolean}): void}
interface PointerLike {type?: string; button?: number; clientX: number; clientY: number;
  shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean}
interface TokenBase {
  _canControl(user: unknown, event?: PointerLike): boolean;
  _onClickLeft(event: PointerLike): unknown; _onUnclickLeft(event: PointerLike): unknown;
  _onLongPress(event: PointerLike, origin: unknown): unknown;
  _onHoverIn(event: PointerLike, options?: unknown): unknown; _onHoverOut(event: PointerLike, options?: unknown): unknown;
}
interface Globals {
  canvas?: {ready?: boolean; regions?: {_placementContext?: unknown};
    tokens?: {active?: boolean; controlled: ClickToken[]; hover?: ClickToken | null; _draggedToken?: unknown; _movementPlanningContext?: unknown};
    controls?: {ruler?: {active?: boolean}};
    clientCoordinatesFromCanvas(point: {x: number; y: number}): {x: number; y: number}};
  game: {activeTool?: string; user?: {isGM?: boolean}; settings?: {get(scope: string, key: string): unknown};
    i18n: {localize(key: string): string; format(key: string, data: Data): string}};
  ui: {notifications: {warn(message: string): unknown}};
  CONFIG: {Item: {documentClass: {prototype: {use(this: unknown): Promise<unknown>}}}};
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

/** The attack a plain click on `target` makes now, and the Token making it; null when that click is Foundry's. */
export function clickAttackOn(target: ClickToken): (ClickAttack<AttackAction> & {source: ClickToken}) | null {
  if ( globals.game.user?.isGM || target.isOwner || !target.actor || !target.visible || deadCreature(target.actor) ) return null;
  const source = actingToken();
  if ( !source || (source === target) || !tokensHostile(source.document as never, target.document as never) ) return null;
  const actor = source.actor!;
  const distance = tokenDistance(source.document as never, target.document as never);
  const extraAttacks = actor.getExtraAttacks?.() ?? [];
  const candidate = (action: AttackAction) => {
    const result = (actionDefinitionFromAction as (action: unknown, options: Data) => {ok: boolean;
      definition?: {attack?: {type?: string}; range?: unknown}})(action, {actorSystem: actor.system});
    if ( !result.ok || !isPlainWeaponAttack(result.definition as never, extraAttacks) ) return [];
    const band = (distance === null) ? null : (rangeBandForDistance as (range: unknown, distance: number) => {ok: boolean; band: string | null})(
      result.definition!.range, distance);
    return [{action, type: result.definition!.attack?.type ?? "melee", band: band?.ok ? band.band : null}];
  };
  const attacks = [...actor.items].filter(item => (item.type === "action") && (item.system?.active !== false)).flatMap(candidate);
  const unarmed = commonAction(actor, "unarmed", {localize: key => globals.game.i18n.localize(key)}) as AttackAction | null;
  const place = placeContext(source.document as never);
  const chosen = chooseClickAttack({attacks, fallback: (unarmed ? candidate(unarmed)[0] : null) ?? null,
    usable: action => !actionUnavailableReason({actor: actor as never, action, place, localize: key => globals.game.i18n.localize(key),
      targetInRange: definition => eligibleTargetInRange(definition as never, source.document as never)})});
  return chosen ? {...chosen, source} : null;
}

let attacking = false;
let attackedAt = -Infinity;
/** Make the attack a click on `target` makes. One at a time: a double click attacks once. */
export async function clickAttack(target: ClickToken) {
  const attack = attacking ? null : clickAttackOn(target);
  if ( !attack ) return;
  const {game, ui, CONFIG} = globals;
  if ( attack.state === "outOfRange" ) return void ui.notifications.warn(game.i18n.localize("WILDPATH.REFUSAL.OutOfRange"));
  attacking = true;
  hideCard();
  try {
    target.setTarget(true, {releaseOthers: true});
    // The Unarmed Strike is no Item: Item#use runs on the Action this creature has for it. An unusable one says why.
    await (attack.action.use ? attack.action.use() : CONFIG.Item.documentClass.prototype.use.call(attack.action));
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
  if ( attack.state === "outOfRange" ) lines.push(line("attack-refused", game.i18n.localize("WILDPATH.CLICKATTACK.OutOfRange")));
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
  document.body.dataset.wildpathCursor = (attack.state === "ready") ? "attack" : "refused";
  // Above the Token, or below its top edge when there is no room, and inside the window.
  const at = canvas!.clientCoordinatesFromCanvas({x: target.center.x, y: target.bounds.top});
  const {offsetWidth: width, offsetHeight: height} = card;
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

/** Let a player's click on an enemy's Token attack it (at init: Tokens drawn later use this class). */
export function registerClickAttack(config: {Token?: {objectClass?: unknown}}) {
  const Base = config.Token?.objectClass as (new (...args: never[]) => TokenBase) | undefined;
  if ( !config.Token || !Base ) return;
  class WildPathClickToken extends Base {
    /** Where the press that may attack began. */
    #press: {x: number; y: number} | null = null;

    /** @inheritDoc A player may not control an enemy's Token, so Foundry would drop the press before `_onClickLeft`. */
    override _canControl(user: unknown, event?: PointerLike) {
      return super._canControl(user, event) || (plain(event) && !!clickAttackOn(this as unknown as ClickToken));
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
    globals.Hooks.on(hook, () => { if ( shown || globals.canvas?.tokens?.hover ) refreshCard(); });
  }
  // Another Scene has none of the creatures being aimed at.
  globals.Hooks.on("canvasTearDown", cancelPicking);
  // The card stands on the screen, not on the canvas: a pan or zoom leaves it behind.
  for ( const hook of ["canvasPan", "canvasTearDown"] ) globals.Hooks.on(hook, () => { if ( shown ) hideCard(); });
}
