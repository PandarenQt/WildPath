import {actionBarContext, idList, knocksOut, knownDefensesLines, toggleKnockOut} from "../helpers/action-bar-context.mjs";
import type {KnownDefenses, OddsEntry, Reason} from "../helpers/action-bar-context.mjs";
import {actionNumbers, foundryActionOdds, foundryKnownDefenses, sustainedEffects} from "../resolvers/foundry-multiplayer-runtime.mjs";
import {damageTypeLabel} from "../helpers/damage-type-label.mjs";
import {COMMON_ACTION_IDS, commonAction, commonActionRules} from "../helpers/common-actions.mjs";
import {weaponActionIds} from "../helpers/weapon-actions.mjs";
import {asksBeforeRolls, REACTION_POLICIES, reactionPolicyOf} from "../helpers/automation-events.mjs";
import {chooseRollAsk} from "./roll-ask.mjs";
import {dipsNear} from "../adapters/foundry-v14-dip.mjs";
import {lockBeside} from "../adapters/foundry-v14-locks.mjs";
import {disarmableArea} from "../adapters/foundry-v14-persistent-areas.mjs";
import {placeContext} from "../adapters/foundry-v14-senses.mjs";
import {mayMount} from "../adapters/foundry-v14-mounts.mjs";
import {mountOf} from "../adapters/foundry-v14-creature-tokens.mjs";
import {eligibleTargetInRange} from "../adapters/foundry-v14-auras.mjs";
import {actionDefinitionFromAction, controllerPaid, startsConcentration} from "../helpers/action-definitions.mjs";
import {concentrationViews, endConcentration} from "../adapters/foundry-v14-concentration.mjs";
import {concentrationLimit, unidentifiedName} from "../helpers/effect-sources.mjs";
import {actionTip, conditionTip, type Tip} from "../helpers/tooltips.mjs";
import {effectSourceName} from "../helpers/effect-views.mjs";
import type {Sustained} from "../adapters/foundry-v14-concentration.mjs";
import {actionLines, firstConfigured} from "../adapters/foundry-v14-prompt-adapter.mjs";
import {foundryActorSystemSnapshot} from "../adapters/foundry-v14-actor-system-adapter.mjs";
import {namedOutcomes} from "./token-card.mjs";
import {isPicking} from "./area-placement.mjs";
import {movementAfterPath, watchPlannedPath} from "./token-ruler.mjs";
import {focusByKeyboard, followKeyboardFocus, pressEndTurn, showTooltipOnFocus} from "./hud-focus.mjs";
import {descriptionOf, describeTooltips} from "./tooltips.mjs";

type Data = Record<string, unknown>;
interface UseOptions {configuration?: unknown; controllerRef?: string; aim?: boolean; knockOut?: boolean}
interface BarActor {
  uuid: string; name?: string; img?: string; isOwner?: boolean; system?: Data;
  items: {get(id: string): {use(options?: UseOptions): Promise<unknown>;
    setFlag(scope: string, key: string, value: unknown): Promise<unknown>; system?: {definition?: unknown; active?: boolean}; flags?: {wildpath?: {grantedBy?: string}}} | undefined}
    & Iterable<{id?: string | null; flags?: Data}>;
  effects: Iterable<{system?: {type?: string; level?: number}; disabled?: boolean}>;
}
interface AppInstance {element: HTMLElement; rendered: boolean; render(options?: Data): Promise<unknown>; close(options?: Data): Promise<unknown>;
  _onFirstRender(context: Data, options: Data): Promise<void>; _onRender(context: Data, options: Data): Promise<void>}
type AppClass = new (options?: Data) => AppInstance;
interface BarToken {document: {id: string; actor?: unknown; parent?: unknown}; actor?: BarActor | null;
  setTarget(targeted: boolean, options: {releaseOthers: boolean}): void}
/** An Action's or a slot's button as last drawn (`actionBarContext`). */
interface ShownSlot {optionId: string; label: string; labelData?: Data; reason?: Reason}
interface ShownAction {id: string | null; label: string; enabled: boolean; reason?: Reason; slots?: ShownSlot[] | null; weaponActions?: ShownAction[]}
interface Globals {
  foundry: {applications: {api: {ApplicationV2: AppClass; HandlebarsApplicationMixin(base: AppClass): AppClass;
    DialogV2: {confirm(options: Data): Promise<boolean | null>}}};
    utils: {escapeHTML(text: string): string}};
  canvas?: {scene?: unknown; tokens?: {controlled?: BarToken[]; placeables?: BarToken[]}; currentMouseManager?: unknown};
  game: {combat?: {started?: boolean; combatant?: {isOwner?: boolean; actor?: {uuid?: string} | null} | null} | null;
    user?: {character?: BarActor | null; isGM?: boolean; targets?: Iterable<BarToken>}; settings?: {get(scope: string, key: string): unknown; set(scope: string, key: string, value: unknown): Promise<unknown>};
    i18n: {localize(key: string): string; format(key: string, data: Record<string, unknown>): string; has(key: string): boolean};
    tooltip?: {activate(element: HTMLElement): void; deactivate(): void}};
  CONFIG: {WILDPATH: {CONDITIONS: Record<string, {id: string; name: string; img: string; stacking?: boolean}>};
    Item: {documentClass: {prototype: {use(this: unknown, options?: UseOptions): Promise<unknown>}}}};
  ui?: {notifications?: {warn(text: string): void}};
  Hooks: {on(name: string, callback: (...args: unknown[]) => unknown): number};
}

const globals = globalThis as unknown as Globals;
/** The whole bar's entry among the folded groups: folded, it leaves the board free (a small screen). */
const WHOLE_BAR = "bar";
/** The ids of the groups this browser has folded. */
const foldedGroups = () => (globals.game.settings?.get("wildpath", "foldedBarGroups") ?? []) as string[];
const {ApplicationV2, HandlebarsApplicationMixin} = globals.foundry.applications.api;
/** The creatures controlling it (a summon's caster, a companion's): those who pay its `controllerCosts` (companions.md). */
const controllersOf = (creature: unknown): string[] =>
  (creature as {system?: {companion?: {controllers?: string[]}}} | null)?.system?.companion?.controllers ?? [];

/** An Action on the bar, by the creature whose it is when that is not the shown one. */
const shownKey = (hostUuid: string | null | undefined, id: string | null | undefined) => `${hostUuid ?? ""}|${id ?? ""}`;

/** Whether the turn order's End Turn waits for its second click. */
let endTurnAsks = false;

/** The bar's End Turn: only on the shown creature's own turn, for a user who may end it (as the turn order's); null for none. */
function endTurnOf(actor: BarActor | null) {
  const {combat, user} = globals.game;
  const combatant = combat?.started ? combat.combatant : null;
  if ( !actor || !combatant || (combatant.actor?.uuid !== actor.uuid) || !(user?.isGM || combatant.isOwner) ) return null;
  return endTurnAsks ? "asking" : "ready";
}

/**
 * The in-play action bar (M6): the controlled Token's creature, or the user's character when no Token is
 * controlled. Clicking an Action uses it through the real `Item.use()`, so the authority decides everything.
 */
export class WildPathActionBar extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "wildpath-action-bar",
    classes: ["wildpath", "action-bar", "themed", "theme-dark"],
    tag: "aside",
    window: {frame: false, positioned: false},
    actions: {use: WildPathActionBar.#onUse, useSlot: WildPathActionBar.#onUseSlot, reactionPolicy: WildPathActionBar.#onReactionPolicy,
      endConcentration: WildPathActionBar.#onEndConcentration,
      // A touch screen never hovers: a tap on a condition opens its tooltip.
      explain: (_event: Event, target: HTMLElement) => globals.game.tooltip?.activate(target), knockOut: WildPathActionBar.#onKnockOut, onlyResource: WildPathActionBar.#onOnlyResource, foldBar: WildPathActionBar.#onFoldBar, endTurn: WildPathActionBar.#onEndTurn}
  };

  static PARTS = {bar: {template: "systems/wildpath/templates/hud/action-bar.hbs", scrollable: ["", ".bar-groups"]}};

  /** The creature shown, when a test or caller sets it; otherwise it follows the controlled Token. */
  actor: BarActor | null = null;

  /** The creature the bar shows now. */
  get shownActor(): BarActor | null {
    return this.actor ?? globals.canvas?.tokens?.controlled?.[0]?.actor ?? globals.game.user?.character ?? null;
  }

  /** End Turn as last drawn (endTurnOf). */
  endTurn: ReturnType<typeof endTurnOf> = null;

  async _prepareContext() {
    const actor = this.shownActor;
    this.endTurn = endTurnOf(actor);
    if ( !actor ) return {shown: false};
    const common = this.#common(actor);
    // Where its Token stands, for what its Actions require of it (Shadow Stealth: not in Bright Light; Hide: obscured or in cover).
    // The canvas gives a TokenDocument; BarToken types only the fields the bar itself reads.
    const token = this.#sourceToken(actor) as Parameters<typeof placeContext>[0];
    if ( sustained?.actor !== actor ) sustained = {actor, entries: sustainedEffects(actor, globals.game) as Sustained[]};
    const concentrations = concentrationViews(actor, sustained.entries, globals.game.i18n);
    this.#odds = this.#oddsOf(actor, common);
    const context = actionBarContext({actor, without: concentrations.flatMap(({markers}) => markers), localize: (key: string) => globals.game.i18n.localize(key),
      conditions: Object.values(globals.CONFIG.WILDPATH.CONDITIONS),
      odds: this.#odds, common, place: placeContext(token), movementAction: (token as {movementAction?: string} | null)?.movementAction ?? null,
      targetInRange: definition => eligibleTargetInRange(definition, token as Parameters<typeof eligibleTargetInRange>[1])});
    const paid = (creature: BarActor, id: string | null) => controllerPaid(creature.items.get(id ?? "")?.system?.definition);
    // A controlled creature's Actions its controller pays for (`controllerCosts`) are on its controllers' bars only (Q99's default).
    if ( controllersOf(actor).length ) {
      for ( const group of context.groups ) group.actions = group.actions.filter(action => !paid(actor, action.id));
      context.groups = context.groups.filter(group => group.actions.length);
    }
    // The Actions of each vehicle it is aboard, in a group of their own: it uses them as crew, at its own cost. And those
    // the creatures it controls take at its cost (a summon's: an Arcane Eye's Move, a Flaming Sphere's Roll), a group each.
    const vehicles = this.#aboard(actor);
    this.#hosts = [...vehicles, ...this.#commanded(actor).filter(creature => !vehicles.includes(creature))];
    // Cargo (stowed, `active` false) and what it brought is no Action of the vehicle's, as on its sheet.
    const stowed = (host: BarActor, id: string | null | undefined) => host.items.get(id ?? "")?.system?.active === false;
    const usable = (host: BarActor, id: string | null) => !stowed(host, id) && !stowed(host, host.items.get(id ?? "")?.flags?.wildpath?.grantedBy);
    for ( const host of this.#hosts ) {
      const crew = actionBarContext({actor: host, controller: actor, localize: (key: string) => globals.game.i18n.localize(key)});
      const actions = crew.groups.filter(group => group.id !== "common").flatMap(group => group.actions)
        .filter(action => vehicles.includes(host) ? usable(host, action.id) : paid(host, action.id));
      if ( actions.length ) context.groups.push({id: `${vehicles.includes(host) ? "vehicle" : "companion"}-${host.uuid}`, label: host.name ?? "",
        actorUuid: host.uuid, actions} as never);
    }
    const {i18n} = globals.game;
    const {escapeHTML} = globals.foundry.utils;
    // Foundry reads a counter's tooltip as HTML: the names in it are escaped, those on the button are not.
    for ( const {cap} of context.resources ) if ( cap ) Object.assign(cap, {tooltipName: escapeHTML(cap.name), tooltipBy: escapeHTML(cap.by)});
    this.#shown = {actions: new Map(context.groups.flatMap(group => (group.actions as unknown as ShownAction[])
      .flatMap(action => [action, ...(action.weaponActions ?? [])]).map(action => [shownKey((group as {actorUuid?: string}).actorUuid, action.id), action]))), conditions: context.conditions};
    // A concentration spell cast now ends the one it has; a creature that keeps several is asked which, once it has no room.
    const concentration = (concentrationLimit(actor) > 1) ? null : concentrations[0];
    this.#ends = concentration ? i18n.format("WILDPATH.CONCENTRATION.Ends", {name: concentration.name}) : null;
    const folded = foldedGroups();
    for ( const group of context.groups ) Object.assign(group, {folded: folded.includes(group.id)});
    return {shown: true, folded: folded.includes(WHOLE_BAR), ...context, concentrations, knockOut: knocksOut(actor.uuid),
      endTurn: this.endTurn && {asking: this.endTurn === "asking"}};
  }

  /** @inheritDoc Pointing at or focusing an Action marks the counters it spends, or lacks. */
  override async _onFirstRender(context: Data, options: Data) {
    await super._onFirstRender(context, options);
    // Closed and shown again (its Token let go and controlled again): every Action.
    this.#only = null;
    followKeyboardFocus(this.element);
    this.element.setAttribute("aria-label", globals.game.i18n.localize("WILDPATH.ACTIONBAR.Label"));
    describeTooltips(this.element, (element, full) => ((element.dataset.tip === "condition") ? this.#describeCondition(element, full) : this.#describe(element, full)));
    for ( const type of ["pointerover", "focusin"] ) this.element.addEventListener(type, event => this.#markSpent(event.target as Element));
    for ( const type of ["pointerleave", "focusout"] ) this.element.addEventListener(type, () => this.#markSpent(null));
    // A toggle does not bubble. One comes as an open group is drawn, too: only a change is kept.
    this.element.addEventListener("toggle", event => {
      if ( this.#only ) return;
      const {open, dataset: {group = ""}} = event.target as HTMLDetailsElement;
      const folded = foldedGroups();
      if ( open !== folded.includes(group) ) return;
      void globals.game.settings?.set("wildpath", "foldedBarGroups", open ? folded.filter(id => id !== group) : [...folded, group]);
    }, {capture: true});
    showTooltipOnFocus(this.element);
  }

  /** @inheritDoc The bar is drawn anew when anything changes, also under a resting pointer. */
  override async _onRender(context: Data, options: Data) {
    await super._onRender(context, options);
    this.#markSpent(this.element.querySelector("[data-spends]:hover"));
    this.showPath();
    if ( this.#only && ((this.#only.actor !== this.shownActor) || !this.#counter(this.#only.id)) ) this.#only = null;
    if ( this.#only ) this.#showOnly();
  }

  /** The counter whose Actions alone are shown, the creature it is of, and the size of the groups before. */
  #only: {id: string; actor: BarActor | null; width: number; height: number} | null = null;

  #counter(id: string) {
    return [...this.element.querySelectorAll<HTMLElement>("[data-resource-id]")].find(counter => counter.dataset.resourceId === id) ?? null;
  }

  static #onOnlyResource(this: WildPathActionBar, _event: Event, target: HTMLElement) {
    const id = target.closest<HTMLElement>("[data-resource-id]")?.dataset.resourceId;
    const groups = this.element.querySelector<HTMLElement>(".bar-groups");
    if ( !id || !groups ) return;
    // As big as with every Action, so the counter clicked stays under the pointer.
    this.#only = (this.#only?.id === id) ? null : {width: groups.offsetWidth, height: groups.offsetHeight, ...this.#only, id, actor: this.shownActor};
    this.#showOnly();
  }

  /** Show every Action again. False when they all are. */
  showAll() {
    if ( !this.#only || !this.rendered ) return false;
    this.#only = null;
    this.#showOnly();
    return true;
  }

  /** Hide the Actions that don't spend the counter chosen, its groups open; with none chosen, show all as they were. */
  #showOnly() {
    const only = this.#only;
    const {element} = this;
    const groups = element.querySelector<HTMLElement>(".bar-groups");
    if ( !groups ) return;
    Object.assign(groups.style, {minWidth: only ? `${only.width}px` : "", minHeight: only ? `${only.height}px` : ""});
    for ( const counter of element.querySelectorAll<HTMLElement>("[data-resource-id]") ) {
      counter.querySelector(".bar-counter")?.setAttribute("aria-pressed", String(counter.dataset.resourceId === only?.id));
    }
    groups.classList.toggle("only", !!only);
    const folded = foldedGroups();
    let shown = 0;
    const kept = (entry: HTMLElement) => !only || (entry.dataset.costs ?? "").split(" ").includes(idList([only.id]));
    for ( const group of groups.querySelectorAll<HTMLDetailsElement>(".bar-group") ) {
      const entries = [...group.querySelectorAll<HTMLElement>(".bar-entry")];
      // A weapon stays with those of its small buttons that spend it, as its name.
      for ( const entry of [...entries, ...group.querySelectorAll<HTMLElement>(".bar-weapon-action")] ) entry.hidden = !kept(entry);
      const some = entries.filter(entry => !entry.hidden).length;
      group.hidden = !some;
      group.open = !!only || !folded.includes(group.dataset.group ?? "");
      shown += some;
    }
    const none = groups.querySelector(".bar-none");
    if ( none ) none.textContent = (only && !shown) ? globals.game.i18n.localize("WILDPATH.ACTIONBAR.NoneSpend") : "";
  }

  /** The movement counter while a path is planned: what is left after it. */
  showPath() {
    const counter = this.element.querySelector<HTMLElement>('[data-resource-id="economy.movement"]');
    const count = counter?.querySelector<HTMLElement>(".bar-count");
    if ( !counter || !count ) return;
    const left = movementAfterPath(this.shownActor);
    const {count: usual = "", current = ""} = count.dataset;
    count.textContent = (left === null) ? usual : globals.game.i18n.format("WILDPATH.ACTIONBAR.AfterPath", {from: current, left});
    const meter = counter.querySelector<HTMLElement>(".bar-meter");
    meter?.style.setProperty("--after", (left === null) ? "100%" : `${100 * Math.max(0, left) / Number(meter.dataset.maximum)}%`);
    counter.classList.toggle("planned", left !== null);
    counter.classList.toggle("not-enough", (left ?? 0) < 0);
  }

  /** What is on the bar as last drawn, and each Action's odds against the user's targets, for the tooltips. */
  #shown: {actions: ReadonlyMap<string, ShownAction>; conditions: ReturnType<typeof actionBarContext>["conditions"]} = {actions: new Map(), conditions: []};
  #odds: Record<string, readonly OddsEntry[]> = {};

  /** That a new concentration ends the one the shown creature has, in words; null when it wouldn't. */
  #ends: string | null = null;

  /** What an Action, or one of its slots, does, as its tooltip says it: worked out for the one pointed at, not for all. */
  #describe(button: HTMLElement, full: boolean): Tip | null {
    const actor = this.shownActor;
    const {itemId: id = "", choiceId, optionId} = button.dataset;
    const hostUuid = button.closest<HTMLElement>("[data-actor-uuid]")?.dataset.actorUuid;
    const host = hostUuid ? this.#hosts.find(entry => entry.uuid === hostUuid) : actor;
    const shown = this.#shown.actions.get(shownKey(hostUuid, id));
    if ( !actor || !host || !shown ) return null;
    const {i18n, user} = globals.game;
    const slot = choiceId ? shown.slots?.find(entry => entry.optionId === optionId) : null;
    const {reason} = slot ?? shown;
    const item = id.startsWith("common-") ? this.#common(actor).find(action => action.id === id) : host.items.get(id);
    const said = {name: slot ? i18n.format(slot.label, slot.labelData ?? {}) : shown.label, reason: reason ? i18n.format(reason.key, {...reason}) : null, full, i18n};
    // A slot that can't be used now says why, not what the spell would do with it.
    if ( slot && reason ) return actionTip(said);
    const {ok, definition} = actionDefinitionFromAction(item as never, {actorSystem: host.system as never}) as {ok: boolean; definition?: unknown};
    const description = descriptionOf(item as Parameters<typeof descriptionOf>[0]);
    // What an unidentified one does is not its player's to know, nor what a weapon action does with it.
    const {weaponItem} = item as {weaponItem?: string};
    const told = weaponItem ? host.items.get(weaponItem) : item;
    if ( !ok || (!user?.isGM && (unidentifiedName(told) !== null)) ) return actionTip({...said, description});
    const asked = {definition, actorSystem: foundryActorSystemSnapshot(host as never), ...(choiceId ? {choices: {[choiceId]: {paymentOptionId: optionId}}} : {})};
    const lines = (actionLines as unknown as (options: Data) => Array<[string, string]>)({...asked,
      numbers: (castLevel: number | null) => actionNumbers(host, definition, item, {castLevel})});
    // One that can't be used now does nothing to anyone.
    if ( reason ) return actionTip({...said, lines, description});
    const used = (firstConfigured as unknown as (options: Data) => {definition: unknown; slotLevel: number | null} | null)(asked);
    const targets = [...(user?.targets ?? [])].map(token => token.document);
    const outcomes = (used && targets.length) ? namedOutcomes({actor: host, action: item, definition: used.definition, castLevel: used.slotLevel,
      sourceToken: this.#sourceToken(host), knockOut: knocksOut(actor.uuid)}, targets) : [];
    // Its own Actions only: a vehicle's or a summon's is not the shown creature's concentration, nor by what it knows.
    const own = hostUuid ? null : actor.items.get(id)?.system?.definition as {damage?: readonly unknown[]; effects?: readonly {type?: string}[]} | undefined;
    const cast = slot ? used?.definition : own;
    // An immunity to a condition it applies counts as much as one to its damage.
    const hurts = !slot && (own?.damage?.length || own?.effects?.some(effect => effect.type === "condition"));
    return actionTip({...said, lines, description, outcomes, odds: slot || hostUuid ? [] : this.#odds[id] ?? [], known: hurts ? this.#known(actor) : [],
      ends: (cast && startsConcentration(cast as never)) ? this.#ends : null});
  }

  #describeCondition(element: HTMLElement, full: boolean): Tip | null {
    const condition = this.#shown.conditions.find(({id}) => id === element.dataset.conditionId);
    return condition ? conditionTip({conditions: [{...condition, source: effectSourceName(this.shownActor, condition.id, globals.game.user)}], full, i18n: globals.game.i18n}) : null;
  }

  #markSpent(from: Element | null) {
    const {spends = "", lacks = ""} = from?.closest<HTMLElement>("[data-spends]")?.dataset ?? {};
    for ( const counter of this.element.querySelectorAll<HTMLElement>("[data-resource-id]") ) {
      const id = idList([counter.dataset.resourceId ?? ""]);
      counter.classList.toggle("would-spend", spends.split(" ").includes(id));
      counter.classList.toggle("lacking", lacks.split(" ").includes(id));
    }
  }

  /** The vehicles the shown creature is aboard and the creatures it controls, on the viewed Scene (their Actions' buttons name them). */
  #hosts: BarActor[] = [];
  #ending = false;

  #aboard(actor: BarActor): BarActor[] {
    const found = new Map<string, BarActor>();
    for ( const token of globals.canvas?.tokens?.placeables ?? [] ) {
      const vehicle = token.actor;
      const aboard = (vehicle?.system?.aboard ?? []) as {actorUuid?: string}[];
      if ( vehicle?.isOwner && aboard.some(entry => entry.actorUuid === actor.uuid) ) found.set(vehicle.uuid, vehicle);
    }
    return [...found.values()];
  }

  /** The creatures the shown one controls (its summons, a companion) on the viewed Scene that the user owns. */
  #commanded(actor: BarActor): BarActor[] {
    const found = new Map<string, BarActor>();
    for ( const token of globals.canvas?.tokens?.placeables ?? [] ) {
      if ( token.actor?.isOwner && controllersOf(token.actor).includes(actor.uuid) ) found.set(token.actor.uuid, token.actor);
    }
    return [...found.values()];
  }

  /** The common actions as this creature's Actions (Dash, Shove...). */
  #common(actor: BarActor) {
    const localize = (key: string) => globals.game.i18n.localize(key);
    const rules = commonActionRules(globals.game.settings);
    const legacyRules = globals.game.settings?.get("wildpath", "rulesVersion") === "2014";
    // Escape and Free are offered only while there is something to escape or free (Free: the user's first target).
    const target = [...(globals.game.user?.targets ?? [])][0]?.actor ?? null;
    // Disarm: beside a trap it has found.
    const token = this.#sourceToken(actor);
    const disarms = disarmableArea(token as never) !== null;
    const lock = lockBeside(token as never);
    const dips = rules.dipWeapons ? dipsNear(token as never) : [];
    // Mount: only while its first target is a creature it may ride.
    const mountable = mayMount(token as never, [...(globals.game.user?.targets ?? [])][0]?.document as never);
    return [...COMMON_ACTION_IDS, ...weaponActionIds(actor, rules.weaponActions)].map(id => commonAction(actor, id, {localize, ...rules, legacyRules, target, disarms, lock, dips, mountable, ownsTarget: target?.isOwner === true,
      riding: mountOf(token) !== null})).filter(action => action !== null);
  }

  /** The shown creature's Token on the canvas: the controlled one, else its first. */
  #sourceToken(actor: BarActor) {
    return globals.canvas?.tokens?.controlled?.find(token => token.actor === actor)?.document
      ?? (actor as {getActiveTokens?(): BarToken[]}).getActiveTokens?.()[0]?.document ?? null;
  }

  /** The odds of each attack and save Action against the user's targets, as far as this user may see them. */
  #oddsOf(actor: BarActor, common: readonly unknown[]): Record<string, readonly OddsEntry[]> {
    const {user} = globals.game;
    const targets = [...(user?.targets ?? [])].map(token => token.document);
    if ( !targets.length ) return {};
    const sourceToken = this.#sourceToken(actor);
    const odds = foundryActionOdds as unknown as (options: Record<string, unknown>) => OddsEntry[];
    return Object.fromEntries([...actor.items, ...common].filter(item => (item as {type?: string}).type === "action")
      .map(item => [(item as {id?: string}).id ?? "", odds({actor, action: item, sourceToken, targetTokens: targets, user})]));
  }

  /** The tooltip lines of what the user knows of each target's defenses (a Reveal of `damage`); none when it knows none. */
  #known(actor: BarActor): string[] {
    const {user, i18n} = globals.game;
    const targets = [...(user?.targets ?? [])].map(token => token.document);
    if ( !targets.length ) return [];
    const known = foundryKnownDefenses as unknown as (options: Record<string, unknown>) => KnownDefenses[];
    const conditions = globals.CONFIG.WILDPATH.CONDITIONS;
    return knownDefensesLines(known({actor, targetTokens: targets, user}), {damage: type => damageTypeLabel(type, i18n), format: (key, data) => i18n.format(key, data),
      condition: id => i18n.localize(conditions[id]?.name ?? id)});
  }

  static async #onUse(this: WildPathActionBar, event: Event, target: HTMLElement) {
    const id = target.closest<HTMLElement>("[data-item-id]")?.dataset.itemId;
    const actor = this.shownActor;
    if ( !id || !actor ) return;
    // A click or tap shows why an action is unaffordable: a touch screen never hovers to open the tooltip.
    if ( target.getAttribute("aria-disabled") === "true" ) return globals.game.tooltip?.activate(target);
    // A common action is no Item: Item#use runs on the Action this creature has for it.
    const common = id.startsWith("common-") ? this.#common(actor).find(action => action.id === id) : null;
    // A vehicle's or a controlled creature's Action: it acts, this creature pays as its crew or controller.
    const hostUuid = target.closest<HTMLElement>("[data-actor-uuid]")?.dataset.actorUuid;
    const host = hostUuid ? this.#hosts.find(entry => entry.uuid === hostUuid) : null;
    // With nothing targeted, the next creatures clicked are its targets.
    const options = {aim: true, ...(knocksOut(actor.uuid) ? {knockOut: true} : {})};
    if ( host ) await host.items.get(id)?.use({controllerRef: actor.uuid, ...options});
    else if ( common ) await globals.CONFIG.Item.documentClass.prototype.use.call(common, options);
    else await actor.items.get(id)?.use(options);
  }

  /** End the shown creature's turn. A bar not yet redrawn since the turn moved on ends no other creature's. */
  static #onEndTurn(this: WildPathActionBar) {
    if ( endTurnOf(this.shownActor) ) pressEndTurn();
    else refreshActionBar();
  }

  /** Cast a spell with the slot its button names: no dialog, the authority checks the slot like any choice. */
  static async #onUseSlot(this: WildPathActionBar, event: Event, target: HTMLElement) {
    if ( target.getAttribute("aria-disabled") === "true" ) return void globals.game.tooltip?.activate(target);
    const {itemId, choiceId, optionId} = target.dataset;
    if ( !itemId || !choiceId || !optionId ) return;
    const actor = this.shownActor;
    await actor?.items.get(itemId)?.use({aim: true, configuration: {choices: {[choiceId]: {paymentOptionId: optionId}}},
      ...(knocksOut(actor.uuid) ? {knockOut: true} : {})});
  }

  /** Fold the bar to its creature and the turn's counters, or show all of it; this browser remembers it. */
  static async #onFoldBar(this: WildPathActionBar) {
    const folded = foldedGroups();
    await globals.game.settings?.set("wildpath", "foldedBarGroups", folded.includes(WHOLE_BAR) ? folded.filter(id => id !== WHOLE_BAR) : [...folded, WHOLE_BAR]);
    await this.render();
  }

  /** Whether the shown creature's melee attacks knock out whom they drop. */
  static async #onKnockOut(this: WildPathActionBar) {
    const actor = this.shownActor;
    if ( !actor ) return;
    toggleKnockOut(actor.uuid);
    await this.render();
  }

  /** End what the creature concentrates on, asked first: it may dismiss summons or remove an area. */
  static async #onEndConcentration(this: WildPathActionBar, _event: Event, target: HTMLElement) {
    const actor = this.shownActor;
    const {game: {i18n, user}, foundry: {applications: {api: {DialogV2}}, utils: {escapeHTML}}, ui} = globals;
    const held = actor ? concentrationViews(actor, sustainedEffects(actor, globals.game) as Sustained[], i18n) : [];
    const {name, cast} = held.find(each => each.cast === (target.dataset.cast ?? "")) ?? {};
    // A second click while it asks opens no second window.
    if ( !actor || !name || this.#ending ) return;
    this.#ending = true;
    const yes = await DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"], window: {title: i18n.localize("WILDPATH.CONCENTRATION.End")},
      content: `<p>${escapeHTML(i18n.format("WILDPATH.CONCENTRATION.EndAsk", {name}))}</p>`, rejectClose: false}).finally(() => { this.#ending = false; });
    if ( yes && !(await endConcentration(actor.uuid, user, globals.game, (held.length > 1) ? cast : null)).ok ) ui?.notifications?.warn(i18n.localize("WILDPATH.CONCENTRATION.EndFailed"));
  }

  /** Cycle a reaction between When it matters, Ask, Always and Never (Baldur's Gate 3's reaction settings); a feature that could be offered on every d20 has more, chosen in a window. */
  static async #onReactionPolicy(this: WildPathActionBar, event: Event, target: HTMLElement) {
    const actor = this.shownActor;
    const id = target.dataset.itemId ?? "";
    const policies = REACTION_POLICIES as readonly string[];
    const next = (current: unknown) => policies[(policies.indexOf(reactionPolicyOf(current)) + 1) % policies.length];
    // A common reaction (the Opportunity Attack) keeps its setting on the creature.
    const common = id.startsWith("common-") && actor ? this.#common(actor).find(action => action.id === id) : null;
    const creature = actor as unknown as {flags?: {wildpath?: {commonPolicies?: Record<string, unknown>}};
      setFlag(scope: string, key: string, value: unknown): Promise<unknown>};
    if ( common ) await creature.setFlag("wildpath", `commonPolicies.${id.slice("common-".length)}`, next(common));
    // Legendary Resistance's setting is the creature's own too.
    else if ( actor && (id === "legendary-resistance") ) await creature.setFlag("wildpath", `commonPolicies.${id}`,
      next({flags: {wildpath: {reactionPolicy: creature.flags?.wildpath?.commonPolicies?.[id]}}}));
    else {
      const hostUuid = target.closest<HTMLElement>("[data-actor-uuid]")?.dataset.actorUuid;
      const item = (hostUuid ? this.#hosts.find(entry => entry.uuid === hostUuid) : actor)?.items.get(id);
      const chosen = (item && asksBeforeRolls(item)) ? await chooseRollAsk(item) : next(item);
      // The window took the keyboard from the bar (a press with a key has no detail): back to the toggle, which may be redrawn.
      if ( !(event as UIEvent).detail ) focusByKeyboard(this.element?.querySelector<HTMLElement>(`[name="${(target as HTMLButtonElement).name}"]`) ?? null);
      if ( chosen ) await item?.setFlag("wildpath", "reactionPolicy", chosen);
    }
    // Its own click is answered at once, not after the pause a changed document waits for.
    refreshActionBar();
  }
}

/**
 * What the shown creature sustains, on any creature of the world: found once, and again when an effect or a Token
 * changes, not on every redraw.
 */
let sustained: {actor: BarActor; entries: Sustained[]} | null = null;

let bar: WildPathActionBar | null = null;
let pending: ReturnType<typeof setTimeout> | null = null;
let pendingWait = 0;
/** The pause that changes saved in several steps wait for (an Action's cost, damage and effects; a walk): one redraw, its odds worked out once. */
const SETTLE_MS = 250;

/**
 * Show the bar for the creature in focus, hide it when there is none; changes to that creature re-render it. `wait`: the
 * quiet milliseconds before it is worked out again; a longer one never puts off a shorter one already waiting.
 */
export function refreshActionBar(wait=50) {
  if ( pending && (wait > pendingWait) ) return;
  if ( pending ) clearTimeout(pending);
  pendingWait = wait;
  pending = setTimeout(() => {
    pending = null;
    bar ??= new WildPathActionBar();
    if ( bar.shownActor?.isOwner ) void bar.render({force: true});
    // At once: animated, Foundry leaves it a second, with a creature that is gone.
    else if ( bar.rendered ) void bar.close({animate: false});
  }, wait);
}

/** Register the hooks that keep the bar on the creature in focus (called once the game is ready). */
export function registerActionBar() {
  const concerns = (document: unknown) => {
    const shown = bar?.shownActor;
    // Its own, its Item's, or a binding's on its Item (attuning to it).
    const owner = (document as {parent?: {uuid?: string; parent?: {uuid?: string} | null}; uuid?: string} | null);
    // A target's own changes (an effect revealing its defenses) change the odds shown.
    const targets = [...(globals.game.user?.targets ?? [])].map(token => (token.actor as {uuid?: string} | null)?.uuid);
    return !!shown && [shown.uuid, ...targets].some(uuid => uuid && [owner?.uuid, owner?.parent?.uuid, owner?.parent?.parent?.uuid].includes(uuid));
  };
  // Before Foundry's own Escape, which closes windows and lets go of the Token; an aim or a drag under way or a field ends first.
  globalThis.window?.addEventListener("keydown", event => {
    if ( (event.key !== "Escape") || isPicking() || globals.canvas?.currentMouseManager
      || (event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable], dialog, .application:not(#wildpath-action-bar)") ) return;
    if ( !bar?.showAll() ) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, {capture: true});
  watchPlannedPath(() => { if ( bar?.rendered ) bar.showPath(); });
  globals.Hooks.on("controlToken", () => refreshActionBar());
  // End Turn is the turn order's: the bar's follows its question, and whose turn it shows.
  for ( const hook of ["renderWildPathCombatCarousel", "closeWildPathCombatCarousel"] ) {
    globals.Hooks.on(hook, (_app: unknown, _element: unknown, context: unknown) => {
      endTurnAsks = (context as {asking?: boolean} | null)?.asking === true;
      if ( bar?.shownActor && (endTurnOf(bar.shownActor) !== bar.endTurn) ) refreshActionBar();
    });
  }
  // First, so the redraws below read it anew. A concentration's effect may be on any creature, as one a creature holds
  // another by may (`holding`, placeContext).
  for ( const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect", "createToken", "deleteToken"] ) {
    globals.Hooks.on(hook, (document: unknown) => {
      sustained = null;
      const {conditionEffect} = (document as {flags?: {wildpath?: {conditionEffect?: {concentration?: unknown; sourceRef?: unknown}}}} | null)?.flags?.wildpath ?? {};
      if ( bar?.shownActor && (conditionEffect?.concentration || conditionEffect?.sourceRef) ) refreshActionBar(SETTLE_MS);
    });
  }
  // The odds change with the user's targets, and with where the creatures stand.
  globals.Hooks.on("targetToken", (user: unknown) => { if ( user === globals.game.user ) refreshActionBar(); });
  // Only where a creature stands or how big it is moves range and cover; its other changes come through its Actor.
  const placement = ["x", "y", "elevation", "width", "height", "shape"];
  // Any Token on the viewed Scene, where the shown Token stands, changes what its Actions require of that place: its own
  // move or light (Shadow Stealth's light), another's light, and a foe's move, appearing, hiding or leaving (Hide's cover
  // from its foes, placeContext); so do walls and Regions (a lasting area, the GM's "Lightly obscured" tag) and a foe's death.
  // shortcut: another lit Token's move may read its drawn light source still on the old square (lightReaches); upgrade by
  // measuring a moving Token's light by its radius, as its own is.
  const onViewed = (token: unknown) => !!bar?.shownActor && ((token as {parent?: unknown} | null)?.parent === globals.canvas?.scene);
  // A walk saved step by step sends each step as its own change: the bar waits for a pause in it.
  const steps = ["x", "y", "elevation"];
  // How it moves is the Speed its movement counter shows.
  const shaping = ["light", "hidden", "movementAction", ...placement];
  globals.Hooks.on("updateToken", (token: unknown, changes: unknown) => {
    const changed = shaping.filter(key => key in ((changes as Data) ?? {}));
    if ( onViewed(token) && changed.length ) refreshActionBar(changed.every(key => steps.includes(key)) ? SETTLE_MS : 50);
  });
  for ( const hook of ["createToken", "deleteToken"] ) globals.Hooks.on(hook, (token: unknown) => { if ( onViewed(token) ) refreshActionBar(); });
  for ( const hook of ["createWall", "updateWall", "deleteWall", "createRegion", "updateRegion", "deleteRegion"] ) {
    globals.Hooks.on(hook, () => { if ( bar?.shownActor ) refreshActionBar(); });
  }
  const defeated = () => (globals.CONFIG as unknown as {specialStatusEffects?: {DEFEATED?: string}} | undefined)?.specialStatusEffects?.DEFEATED ?? "dead";
  const defeats = (document: unknown) => [...((document as {statuses?: Iterable<string>} | null)?.statuses ?? [])].includes(defeated());
  // The house rule's first change creates its Setting; later ones update it.
  for ( const hook of ["createSetting", "updateSetting"] ) globals.Hooks.on(hook, (setting: unknown) => {
    if ( (setting as {key?: string}).key === "wildpath.playersSeeOdds" ) refreshActionBar();
  });
  // Sunlight (Sunlight Sensitivity) changes with the Scene's and the lights' tags.
  for ( const hook of ["updateScene", "createAmbientLight", "updateAmbientLight", "deleteAmbientLight"] ) globals.Hooks.on(hook, () => refreshActionBar());
  // The hour changes what `requires` reads of the time of day (`timeOfDay`).
  globals.Hooks.on("updateWorldTime", () => { if ( bar?.shownActor ) refreshActionBar(); });
  // The running turn moving on, or the combat starting or ending, changes what `requires` reads of it (`ownTurn`), though
  // neither creature's Actor need change.
  const turnKeys = ["turn", "round", "started"];
  globals.Hooks.on("updateCombat", (_combat: unknown, changes: unknown) => {
    if ( bar?.shownActor && turnKeys.some(key => key in ((changes as Data) ?? {})) ) refreshActionBar();
  });
  globals.Hooks.on("deleteCombat", () => { if ( bar?.shownActor ) refreshActionBar(); });
  for ( const hook of ["updateActor", "createItem", "updateItem", "deleteItem", "createActiveEffect", "updateActiveEffect",
    "deleteActiveEffect"] ) {
    globals.Hooks.on(hook, (document: unknown, changes: unknown) => {
      // Who controls a creature changing (a new summon's controllers and ownership, set after its Token) moves its Actions.
      // So does who is aboard a vehicle, and in which role.
      const system = ((changes as Data | null)?.system as Data | undefined) ?? {};
      const handed = (hook === "updateActor") && (("companion" in system) || ("aboard" in system));
      if ( handed || concerns(document) || (!!bar?.shownActor && defeats(document)) ) refreshActionBar(SETTLE_MS);
    });
  }
  refreshActionBar();
}
