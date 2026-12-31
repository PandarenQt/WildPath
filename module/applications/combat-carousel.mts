import {concentrationsOf} from "../adapters/foundry-v14-concentration.mjs";
import {turnKeyOf} from "../helpers/combat.mjs";
import {combatCarouselContext, unspentOnTurn} from "../helpers/combat-carousel-context.mjs";
import {effectSourceName} from "../helpers/effect-views.mjs";
import {conditionTip, type Tip} from "../helpers/tooltips.mjs";
import {cancelPicking} from "./area-placement.mjs";
import {followKeyboardFocus, goToToken, showTooltipOnFocus} from "./hud-focus.mjs";
import {describeTooltips} from "./tooltips.mjs";

type Data = Record<string, unknown>;
type CarouselCombat = Parameters<typeof combatCarouselContext>[0]["combat"] & {
  started?: boolean; nextTurn(): Promise<unknown>; goNext(id: string): Promise<unknown>; takeTurn(id: string): Promise<unknown>; combatants: {get(id: string): {actor?: Parameters<typeof effectSourceName>[0]; token?: {object?: TokenObject | null} | null} | undefined};
};
interface TokenObject {visible?: boolean; destroyed?: boolean; _canHover(user: unknown, event: Event): boolean; _onHoverIn?(event: Event, options?: Data): unknown; _onHoverOut?(event: Event): unknown;
   center: {x: number; y: number}; control?(options?: Data): unknown; isOwner?: boolean}
interface AppInstance {element: HTMLElement; rendered: boolean; render(options?: Data): Promise<unknown>; close(options?: Data): Promise<unknown>;
  _onFirstRender(context: Data, options: Data): Promise<void>; _onRender(context: Data, options: Data): Promise<void>; _onClose(options: Data): void;
  _syncPartState(partId: string, newElement: HTMLElement, priorElement: HTMLElement, state: PartState): void}
interface PartState {focus?: string}
type AppClass = new (options?: Data) => AppInstance;
interface Globals {
  foundry: {applications: {api: {ApplicationV2: AppClass; HandlebarsApplicationMixin(base: AppClass): AppClass}}; utils: {escapeHTML(text: string): string}};
  game: {combat?: CarouselCombat | null; user?: {isGM?: boolean}; settings: {get(scope: string, key: string): unknown};
    i18n: {lang: string; localize(key: string): string; format(key: string, data: Data): string}};
  CONFIG: {WILDPATH: {CONDITIONS: Record<string, {id: string; name: string; img: string; stacking?: boolean}>}};
  ui?: {combat?: {render(options?: Data): unknown}};
  Hooks: {on(name: string, callback: (...args: unknown[]) => unknown): number};
}

const globals = globalThis as unknown as Globals;
const {ApplicationV2, HandlebarsApplicationMixin} = globals.foundry.applications.api;
/** A second click this soon after the question is a double click (or a held Enter), not an answer. */
const DOUBLE_CLICK_MS = 400;

/**
 * The in-play combat carousel (M6): the viewed combat's turn order across the top of the screen while it runs.
 * A portrait pans to its Token; the GM, or the owner of the creature whose turn it is, can end the turn through
 * Foundry's own `Combat#nextTurn`, so turn order stays Foundry's and WildPath's turn automation runs as usual.
 */
export class WildPathCombatCarousel extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "wildpath-combat-carousel",
    classes: ["wildpath", "combat-carousel", "themed", "theme-dark"],
    tag: "aside",
    window: {frame: false, positioned: false},
    actions: {next: WildPathCombatCarousel.#onNext, goNext: WildPathCombatCarousel.#onGoNext, takeTurn: WildPathCombatCarousel.#onTakeTurn,
      pan: WildPathCombatCarousel.#onPan}
  };

  static PARTS = {carousel: {template: "systems/wildpath/templates/hud/combat-carousel.hbs", scrollable: [".carousel-turns"]}};

  async _prepareContext() {
    const combat = globals.game.combat;
    if ( !combat?.started ) return {shown: false};
    const {i18n, user} = globals.game;
    const shared = globals.game.settings.get("wildpath", "sharedTurns") === true;
    const context = combatCarouselContext({combat, isGM: user?.isGM === true, conditions: Object.values(globals.CONFIG.WILDPATH.CONDITIONS),
      concentrationsOf: concentrationsOf(),
      user: user ?? null, sharedFor: shared ? user ?? null : null});
    this.#turns = context.turns;
    // Another creature's turn since (an ally took it and gave it back): that click no longer counts.
    if ( this.#asked && (this.#asked.turn !== turnKeyOf(combat)) ) this.#asked = null;
    const {unspent: {action, bonus, movement}, recap} = context;
    const listed = (names: string[]) => new Intl.ListFormat(i18n.lang, {type: "unit"}).format(names);
    const left = [action ? i18n.localize("WILDPATH.RESOURCES.Action") : "", bonus ? i18n.localize("WILDPATH.RESOURCES.BonusAction") : "",
      movement ? i18n.format("WILDPATH.CAROUSEL.MovementLeft", {feet: movement}) : ""].filter(Boolean);
    return {shown: true, shared, ...context, asking: this.#asks(combat) && (this.#asked?.turn === turnKeyOf(combat)),
      // One line each; HTML, as Foundry reads the tooltip.
      endTurnText: [left.length ? i18n.format("WILDPATH.CAROUSEL.Unspent", {list: listed(left)}) : "",
        ...[recap?.still.length ? i18n.format("WILDPATH.CAROUSEL.StillToAct", {list: listed(recap.still)}) : "",
          recap?.next ? i18n.format("WILDPATH.CAROUSEL.NextTurn", {name: recap.next}) : ""].map(line => line && globals.foundry.utils.escapeHTML(line))]
        .filter(Boolean).join("<br>")};
  }

  /** @inheritDoc */
  override async _onFirstRender(context: Data, options: Data) {
    await super._onFirstRender(context, options);
    followKeyboardFocus(this.element);
    describeTooltips(this.element, (element, full) => this.#describe(element, full));
    showTooltipOnFocus(this.element);
    const highlight = (event: Event) => this.#highlight((event.target as HTMLElement).closest<HTMLElement>("[data-combatant-id]")?.dataset.combatantId, event);
    for ( const type of ["mouseover", "focusin"] ) this.element.addEventListener(type, highlight);
    for ( const type of ["mouseleave", "focusout"] ) this.element.addEventListener(type, event => this.#highlight(undefined, event));
    this.element.setAttribute("aria-label", globals.game.i18n.localize("WILDPATH.CAROUSEL.Label"));
    // Opened again in the same turn (another Scene viewed meanwhile), it starts at its beginning.
    this.#scrolledTo = null;
  }

  /** @inheritDoc */
  override _onClose(options: Data) {
    super._onClose(options);
    this.#highlight(undefined, new Event("mouseleave"));
  }

  /** The turns as last drawn, for their tooltips. */
  #turns: ReturnType<typeof combatCarouselContext>["turns"] = [];

  /** A creature's portrait with its conditions, or one of its conditions alone. */
  #describe(element: HTMLElement, full: boolean): Tip | null {
    const {game} = globals;
    const turn = this.#turns.find(({id}) => id === element.closest<HTMLElement>("[data-combatant-id]")?.dataset.combatantId);
    if ( !turn ) return null;
    const actor = game.combat?.combatants.get(turn.id)?.actor;
    const conditions = turn.conditions.filter(({id}) => (element.dataset.conditionId ?? id) === id)
      .map(condition => ({...condition, source: effectSourceName(actor, condition.id, game.user)}));
    if ( element.dataset.tip === "condition" ) return conditionTip({conditions, full, i18n: game.i18n});
    return conditionTip({name: turn.name, conditions, full, i18n: game.i18n, notes: [
      ...(turn.health ? [{text: game.i18n.format("WILDPATH.SHEET.Health", {value: turn.health.value, max: turn.health.max}), said: true}] : []),
      ...(turn.waiting ? [{text: game.i18n.localize("WILDPATH.CAROUSEL.WaitingHint")}] : turn.acted ? [{text: game.i18n.localize("WILDPATH.CAROUSEL.Acted"), said: true}] : [])]});
  }

  /** The Token on the board whose tile is pointed at or has the focus. */
  #highlighted: TokenObject | null = null;
  #pointed: string | undefined;

  /** Highlight that creature's Token as pointing at it does, and no other. One this user can't see is left alone, as is a
   *  secret one, which the board does not highlight either. */
  #highlight(id: string | undefined, event: Event) {
    const placed = id ? globals.game.combat?.combatants.get(id)?.token?.object : null;
    const token = (placed?.visible && placed._canHover(globals.game.user, event)) ? placed : null;
    this.#pointed = id;
    if ( token === this.#highlighted ) return;
    if ( !this.#highlighted?.destroyed ) this.#highlighted?._onHoverOut?.(event);
    this.#highlighted = token;
    token?._onHoverIn?.(event, {hoverOutOthers: true});
  }

  /** @inheritDoc A creature that goes now or next has no such button any more: the keyboard that pressed it goes to its portrait, not off the strip. */
  override _syncPartState(partId: string, newElement: HTMLElement, priorElement: HTMLElement, state: PartState) {
    if ( state.focus && !newElement.querySelector(state.focus) ) state.focus = state.focus.replace('[name="next:', '[name="pan:');
    super._syncPartState(partId, newElement, priorElement, state);
  }

  /** The turn last scrolled to. */
  #scrolledTo: string | null = null;

  /** @inheritDoc A new turn's creature comes to the middle; any other redraw keeps the place the user scrolled to. */
  override async _onRender(context: Data, options: Data) {
    await super._onRender(context, options);
    // Its tile went (a creature left the fight, or hid from this user) with no pointer or focus leaving it.
    if ( this.#highlighted && !this.element.querySelector(`[data-combatant-id="${this.#pointed}"]`) ) this.#highlight(undefined, new Event("mouseleave"));
    const combat = globals.game.combat;
    const turn = combat?.started ? turnKeyOf(combat) : null;
    if ( turn === this.#scrolledTo ) return;
    this.#scrolledTo = turn;
    const strip = this.element.querySelector<HTMLElement>(".carousel-turns");
    const tile = strip?.querySelector<HTMLElement>(".carousel-turn.active");
    if ( !strip || !tile ) return;
    const [view, at] = [strip.getBoundingClientRect(), tile.getBoundingClientRect()];
    // The measured boxes are at Foundry's Interface Scale, what it scrolls is not.
    const scale = (view.width / strip.offsetWidth) || 1;
    strip.scrollLeft += ((at.left + (at.width / 2)) - (view.left + (view.width / 2))) / scale;
  }

  /** The turn End Turn has asked about, and when: the next click on that turn ends it. */
  #asked: {turn: string; at: number} | null = null;

  /** When a creature was last asked to go next or now. */
  #ordered = 0;

  /** Whether End Turn asks first: a player's creature still has its Action, unless that user turned the question off. */
  #asks(combat: CarouselCombat) {
    return (globals.game.user?.isGM !== true) && (unspentOnTurn(combat.combatant?.actor).action > 0)
      && (globals.game.settings.get("wildpath", "askEndTurn") === true);
  }

  static async #onNext(this: WildPathCombatCarousel) {
    const combat = globals.game.combat;
    if ( !combat ) return;
    if ( this.#asks(combat) ) {
      const turn = turnKeyOf(combat);
      if ( this.#asked?.turn !== turn ) {
        this.#asked = {turn, at: Date.now()};
        return void await this.render();
      }
      if ( (Date.now() - this.#asked.at) < DOUBLE_CLICK_MS ) return;
    }
    this.#asked = null;
    // What its creature still aims would keep the next one's action bar folded.
    cancelPicking();
    await combat.nextTurn();
  }

  static async #onGoNext(this: WildPathCombatCarousel, _event: Event, target: HTMLElement) {
    await this.#order("goNext", target);
  }

  static async #onTakeTurn(this: WildPathCombatCarousel, _event: Event, target: HTMLElement) {
    await this.#order("takeTurn", target);
  }

  /** A double click asks once: the tiles trade places in between, so its second click would land on the other creature's button. */
  async #order(how: "goNext" | "takeTurn", target: HTMLElement) {
    const id = target.closest<HTMLElement>("[data-combatant-id]")?.dataset.combatantId;
    if ( !id || ((Date.now() - this.#ordered) < DOUBLE_CLICK_MS) ) return;
    this.#ordered = Date.now();
    await globals.game.combat?.[how](id);
  }

  static async #onPan(this: WildPathCombatCarousel, event: Event, target: HTMLElement) {
    const id = target.closest<HTMLElement>("[data-combatant-id]")?.dataset.combatantId;
    await goToToken(id ? globals.game.combat?.combatants.get(id)?.token?.object : null);
  }
}

let carousel: WildPathCombatCarousel | null = null;
let pending: ReturnType<typeof setTimeout> | null = null;
/** The combatants this user was last shown (WildPathCombatant#visible): a plane or a move changes them, and draws Foundry's tracker again. */
let shown: string | null = null;

/** Show the carousel while the viewed combat runs, and hide it otherwise. */
export function refreshCombatCarousel() {
  if ( pending ) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    carousel ??= new WildPathCombatCarousel();
    const now = (globals.game.combat?.turns ?? []).filter(combatant => combatant.visible !== false).map(combatant => combatant.id).join();
    if ( (shown !== null) && (now !== shown) ) void globals.ui?.combat?.render();
    shown = now;
    if ( globals.game.combat?.started ) void carousel.render({force: true});
    else if ( carousel.rendered ) void carousel.close({animate: false});
  }, 50);
}

/** Register the hooks that keep the carousel on the viewed combat (called once the game is ready). */
export function registerCombatCarousel() {
  for ( const hook of ["createCombat", "updateCombat", "deleteCombat", "createCombatant", "updateCombatant", "deleteCombatant",
    "canvasReady", "updateActor", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect", "updateToken",
    // A sense an Item gives, or a Token that sees for its user, changes who is shown.
    "createToken", "deleteToken", "createItem", "updateItem", "deleteItem",
    // Shared turns turned on or off.
    "createSetting", "updateSetting"] ) {
    globals.Hooks.on(hook, () => { if ( globals.game.combat || carousel?.rendered ) refreshCombatCarousel(); });
  }
  refreshCombatCarousel();
}
