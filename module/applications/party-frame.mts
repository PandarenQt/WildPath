import {concentrationsOf, isSustained} from "../adapters/foundry-v14-concentration.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {partyFrameContext, partyName, partyRoster, type PartyActor, type PartyEntry} from "../helpers/party-frame-context.mjs";
import {partyMembers} from "../helpers/related-creatures.mjs";
import {isPicking, pickAt} from "./area-placement.mjs";
import {effectSourceName} from "../helpers/effect-views.mjs";
import {conditionTip, type Tip} from "../helpers/tooltips.mjs";
import {followKeyboardFocus, goToToken, showTooltipOnFocus} from "./hud-focus.mjs";
import {describeTooltips} from "./tooltips.mjs";

type Data = Record<string, any>;
interface PlacedToken {document?: unknown; actor?: Creature | null; visible?: boolean; isOwner?: boolean; center: {x: number; y: number}}
type Creature = PartyActor & {isOwner?: boolean; getActiveTokens?(): PlacedToken[]; sheet?: {render(options: Data): unknown} | null;
  system?: PartyActor["system"] & {companion?: {controllers?: string[]}}};
interface AppInstance {element: HTMLElement; rendered: boolean; render(options?: Data): Promise<unknown>; close(options?: Data): Promise<unknown>;
  _insertElement(element: HTMLElement, options?: Data): Promise<void>; _onFirstRender(context: Data, options: Data): Promise<void>; _onClose(options: Data): void}
type AppClass = new (options?: Data) => AppInstance;
interface Globals {
  foundry: {applications: {api: {ApplicationV2: AppClass; HandlebarsApplicationMixin(base: AppClass): AppClass}}};
  canvas?: {scene?: unknown; tokens?: {placeables?: PlacedToken[]}};
  game: {actors: Iterable<Creature>; user: {isGM?: boolean}; i18n: {localize(key: string): string; format(key: string, data: Data): string};
    settings: {get(scope: string, key: string): unknown; set(scope: string, key: string, value: unknown): Promise<unknown>}};
  CONFIG: {WILDPATH: {CONDITIONS: Record<string, {id: string; name: string; img: string; stacking?: boolean}>}};
  ui: {notifications: {warn(message: string): unknown}};
  Hooks: {on(name: string, callback: (...args: any[]) => unknown): number};
}

const globals = globalThis as unknown as Globals;
const {ApplicationV2, HandlebarsApplicationMixin} = globals.foundry.applications.api;
/** Its entry among the folded parts of the HUD, which this browser remembers with the action bar's. */
const FOLDED = "party";
const foldedParts = () => (globals.game.settings.get("wildpath", "foldedBarGroups") ?? []) as string[];
/** A click this soon after one that aimed is the second half of a double click. */
const DOUBLE_CLICK_MS = 400;

/** The creatures shown, found once: what changes who they are clears it (registerPartyFrame). */
let roster: PartyEntry[] | null = null;

/** The party's characters, and below each the creatures on the viewed Scene it controls that this user owns. */
function currentRoster(): PartyEntry[] {
  if ( roster ) return roster;
  const own = [...new Set((globals.canvas?.tokens?.placeables ?? []).map(token => token.actor))].filter(actor => actor?.isOwner) as Creature[];
  return roster = partyRoster(partyMembers(globals.game.actors as never) as unknown as PartyActor[],
    member => own.filter(creature => creature.system?.companion?.controllers?.includes(member.uuid)));
}

/**
 * The party frame: the party's creatures in a column under Foundry's Scene navigation, so it moves with Foundry's own controls and
 * never lies over them. A click goes to a creature's Token, or, while an Action is aimed, aims at it as a click on the Token
 * does; a double click opens its sheet for a user who may read it.
 */
export class WildPathPartyFrame extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "wildpath-party-frame",
    classes: ["wildpath", "party-frame", "themed", "theme-dark"],
    tag: "aside",
    window: {frame: false, positioned: false},
    actions: {fold: WildPathPartyFrame.#onFold, member: WildPathPartyFrame.#onMember}
  };

  static PARTS = {party: {template: "systems/wildpath/templates/hud/party-frame.hbs", scrollable: [".party-members"]}};

  async _prepareContext() {
    const {game, CONFIG} = globals;
    this.#members = partyFrameContext({roster: currentRoster(), user: game.user,
      conditions: Object.values(CONFIG.WILDPATH.CONDITIONS), concentrationsOf: concentrationsOf()});
    return {folded: foldedParts().includes(FOLDED), members: this.#members};
  }

  /** The creatures as last drawn, for their tooltips. */
  #members: ReturnType<typeof partyFrameContext> = [];

  /** A creature with what it concentrates on and its conditions, or one of its conditions alone. */
  #describe(element: HTMLElement, full: boolean): Tip | null {
    const {i18n, user} = globals.game;
    const actor = this.#actorOf(element);
    const member = this.#members.find(({uuid}) => uuid === actor?.uuid);
    if ( !member ) return null;
    const conditions = member.conditions.filter(({id}) => (element.dataset.conditionId ?? id) === id)
      .map(condition => ({...condition, source: effectSourceName(actor as Parameters<typeof effectSourceName>[0], condition.id, user)}));
    if ( element.dataset.tip === "condition" ) return conditionTip({conditions, full, i18n});
    return conditionTip({name: member.name, conditions, full, i18n,
      notes: member.concentrations.map(({name}) => ({text: i18n.format("WILDPATH.AREA.Concentrating", {area: name}), said: true}))});
  }

  /** @inheritDoc */
  override async _insertElement(element: HTMLElement, options?: Data) {
    const column = document.getElementById("ui-left-column-2");
    if ( !column || document.getElementById(element.id) ) return super._insertElement(element, options);
    column.append(element);
  }

  #sizes: ResizeObserver | null = null;

  /** @inheritDoc */
  override async _onFirstRender(context: Data, options: Data) {
    await super._onFirstRender(context, options);
    const {element} = this;
    element.setAttribute("aria-label", globals.game.i18n.localize("WILDPATH.PARTY.Label"));
    followKeyboardFocus(element);
    describeTooltips(element, (target, full) => this.#describe(target, full));
    showTooltipOnFocus(element);
    element.addEventListener("dblclick", event => {
      const actor = this.#actorOf(event.target as Element);
      if ( actor && !this.#aimedJustNow() && actor.testUserPermission(globals.game.user, "LIMITED") ) void actor.sheet?.render({force: true});
    });
    // Where it ends, for the turn order to keep clear of (wildpath.css). Foundry's tools beside it take more columns on a low screen.
    this.#sizes = new ResizeObserver(() => document.body.style.setProperty("--wp-party-right", `${element.getBoundingClientRect().right}px`));
    for ( const sized of [element, document.getElementById("ui-left-column-1")] ) if ( sized ) this.#sizes.observe(sized);
  }

  /** @inheritDoc */
  override _onClose(options: Data) {
    super._onClose(options);
    this.#sizes?.disconnect();
    document.body.style.removeProperty("--wp-party-right");
  }

  #actorOf(target: Element) {
    const uuid = target.closest<HTMLElement>("[data-uuid]")?.dataset.uuid;
    return (currentRoster().find(({actor}) => actor.uuid === uuid)?.actor ?? null) as Creature | null;
  }

  #aimed = -Infinity;
  #aimedJustNow() { return (Date.now() - this.#aimed) < DOUBLE_CLICK_MS; }

  static async #onMember(this: WildPathPartyFrame, _event: Event, target: HTMLElement) {
    const actor = this.#actorOf(target);
    if ( !actor || (!isPicking() && this.#aimedJustNow()) ) return;
    const token = actor.getActiveTokens?.().find(({visible}) => visible);
    if ( isPicking() ) this.#aimed = Date.now();
    if ( token && isPicking() ) pickAt(token);
    else if ( !(await goToToken(token)) ) {
      globals.ui.notifications.warn(noticeText(globals.game.i18n.format("WILDPATH.PARTY.NotInSight", {name: partyName(actor)})));
    }
  }

  static async #onFold(this: WildPathPartyFrame) {
    const folded = foldedParts();
    await globals.game.settings.set("wildpath", "foldedBarGroups", folded.includes(FOLDED) ? folded.filter(id => id !== FOLDED) : [...folded, FOLDED]);
    await this.render();
  }
}

let frame: WildPathPartyFrame | null = null;
let pending: ReturnType<typeof setTimeout> | null = null;

/** Show the frame while this user wants it and there is a party, and draw it anew after a change. */
export function refreshPartyFrame() {
  if ( pending ) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    if ( (globals.game.settings.get("wildpath", "partyFrame") === true) && currentRoster().length ) void (frame ??= new WildPathPartyFrame()).render({force: true});
    // Also while it is being drawn, when it is not `rendered`: Foundry closes it once that is done, and one not open is left alone.
    else void frame?.close({animate: false});
  }, 50);
}

/** Register the hooks that keep the frame on the party (called once the game is ready). Only its own creatures' changes draw it, and what they may concentrate on elsewhere. */
export function registerPartyFrame() {
  const {Hooks} = globals;
  const anew = () => { roster = null; refreshPartyFrame(); };
  // Who is in it: a character made, given to a player or taken from one, a creature put on or off the viewed Scene.
  for ( const hook of ["createActor", "deleteActor", "canvasReady", "createUser", "deleteUser"] ) Hooks.on(hook, anew);
  Hooks.on("updateUser", (_user: unknown, changes: Data) => { if ( "role" in changes ) anew(); });
  for ( const hook of ["createToken", "deleteToken"] ) Hooks.on(hook, (token: Data) => { if ( token.parent === globals.canvas?.scene ) anew(); });
  Hooks.on("updateToken", (token: Data, changes: Data) => {
    if ( (token.parent === globals.canvas?.scene) && ["name", "actorId", "actorLink", "hidden"].some(key => key in changes) ) anew();
  });
  // A document's creature: itself, or the one its Item or an effect on that is of.
  const shows = (document: Data | null | undefined) => {
    const uuids = new Set((roster ?? []).map(({actor}) => actor.uuid));
    return [document, document?.parent, document?.parent?.parent].some(owner => uuids.has(owner?.uuid));
  };
  Hooks.on("updateActor", (actor: Data, changes: Data) => {
    if ( ("ownership" in changes) || ("sort" in changes) || changes.system?.companion ) anew();
    else if ( shows(actor) ) refreshPartyFrame();
  });
  for ( const kind of ["Item", "ActiveEffect"] ) for ( const change of ["create", "update", "delete"] ) {
    Hooks.on(`${change}${kind}`, (document: Data) => { if ( shows(document) || isSustained(document) ) refreshPartyFrame(); });
  }
  refreshPartyFrame();
}
