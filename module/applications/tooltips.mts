import {plainText, type Tip, type TipKind} from "../helpers/tooltips.mjs";
import {LANGUAGE_TAG} from "./languages.mjs";

/**
 * Wild Path's own tooltips over Foundry's: an element marked `data-tip` is described when it is pointed at or focused, never
 * as it is drawn, and Foundry's TooltipManager shows what is written on it (`data-tooltip-html`) as any other tooltip. Until
 * then its `data-tooltip-text` names it, which Foundry needs to show a tooltip at all.
 */

/** What an element's tooltip says; `full`: at the full level. Null leaves its plain text. */
type Describe = (element: HTMLElement, full: boolean) => Tip | null;
type Template = (view: Record<string, unknown>) => string;
interface Binding {key: string; modifiers?: readonly string[]}
interface Globals {
  foundry: {applications: {handlebars: {loadTemplates(paths: readonly string[]): Promise<Template[]>}};
    helpers: {interaction: {KeyboardManager: {getKeycodeDisplayString(code: string): string}}}};
  game: {user?: {isGM?: boolean} | null; tooltip?: {element: HTMLElement | null; activate(element: HTMLElement): void}; keyboard: {hasFocus: boolean};
    settings: {get(scope: string, key: string): unknown}; i18n: {format(key: string, data: Record<string, unknown>): string};
    keybindings: {register(scope: string, key: string, data: Record<string, unknown>): void; get(scope: string, key: string): readonly Binding[]}};
}
const globals = globalThis as unknown as Globals;

const KINDS: readonly TipKind[] = ["action", "item", "condition", "roll"];
const templates = new Map<TipKind, Template>();
/** The element last pointed at or focused, and how it is described, for the held key. */
let last: {element: HTMLElement; describe: Describe} | null = null;
let held = false;

/** The templates, and the key that shows the full level while it is held. Called in `init`. */
export function registerTooltips() {
  const {foundry, game} = globals;
  void foundry.applications.handlebars.loadTemplates(KINDS.map(kind => `systems/wildpath/templates/tooltips/${kind}.hbs`))
    .then(loaded => loaded.forEach((template, index) => templates.set(KINDS[index]!, template)));
  game.keybindings.register("wildpath", "tooltipDetails", {name: "WILDPATH.TOOLTIP.Key", hint: "WILDPATH.TOOLTIP.KeyHint",
    editable: [{key: "KeyX"}], onDown: () => showDetails(true), onUp: () => showDetails(false)});
  // Foundry runs no keybinding while a button of the HUD or of a window has the focus, which is when the keyboard shows a tooltip.
  for ( const type of ["keydown", "keyup"] as const ) document.addEventListener(type, event => {
    if ( event.repeat || !game.keyboard.hasFocus || (event.target as HTMLElement).closest("input, select, textarea, [contenteditable]") ) return;
    if ( game.keybindings.get("wildpath", "tooltipDetails").some(binding => pressed(binding, event)) ) showDetails(type === "keydown");
  });
  // A key let go in another window is never told of here.
  window.addEventListener("blur", () => { if ( held ) showDetails(false); });
}

/** Whether `event` is this binding's key, with its modifiers and no other as it goes down. */
function pressed({key, modifiers = []}: Binding, event: KeyboardEvent) {
  const down = {Control: event.ctrlKey, Shift: event.shiftKey, Alt: event.altKey};
  return (event.code === key) && ((event.type === "keyup")
    || Object.entries(down).every(([modifier, on]) => (event.key === modifier) || (on === modifiers.includes(modifier))));
}

/** Show the full level (or the usual one again) of the tooltip that is open and of any opened after it. False when none is open. */
export function showDetails(on: boolean) {
  held = on;
  if ( !last?.element.isConnected ) return false;
  const {element, describe} = last;
  const changed = write(element, describe);
  // One still waiting to open shows what is written now.
  const {tooltip} = globals.game;
  if ( tooltip?.element !== element ) return false;
  if ( changed ) tooltip.activate(element);
  return true;
}

const isFull = () => held || (globals.game.settings.get("wildpath", "tooltipDetail") === "full");

/** "Hold X for more", with the key as this user has set it; none for a key taken off. */
function moreHint() {
  const {game, foundry} = globals;
  const [binding] = game.keybindings.get("wildpath", "tooltipDetails");
  if ( !binding ) return null;
  const key = foundry.helpers.interaction.KeyboardManager.getKeycodeDisplayString(binding.key);
  return game.i18n.format("WILDPATH.TOOLTIP.More", {key: [...(binding.modifiers ?? []), key].join("+")});
}

/** Write the element's tooltip at the level wanted now. False when it says that already. */
function write(element: HTMLElement, describe: Describe) {
  const full = isFull();
  const level = full ? "full" : "short";
  if ( element.dataset.tipLevel === level ) return false;
  const tip = describe(element, full);
  const template = tip && templates.get(tip.kind);
  if ( !template ) return false;
  const before = element.dataset.tooltipHtml;
  Object.assign(element.dataset, {tooltipHtml: template({...tip, hint: tip.more ? moreHint() : null}), tooltipClass: "wildpath-tip", tipLevel: level});
  return element.dataset.tooltipHtml !== before;
}

/**
 * Describe what is marked `data-tip` within `root` as it is pointed at or focused. Before `showTooltipOnFocus`, which opens
 * at once what this has written.
 */
export function describeTooltips(root: HTMLElement, describe: Describe) {
  for ( const type of ["pointerover", "focusin"] ) root.addEventListener(type, event => {
    const element = (event.target as Element).closest<HTMLElement>("[data-tip]");
    if ( !element ) return;
    // What it says may have changed since it was last pointed at, and its element not been drawn again.
    if ( last?.element !== element ) delete element.dataset.tipLevel;
    last = {element, describe};
    write(element, describe);
  });
}

/** An Item's description as a tooltip's plain text: an unidentified one's is what players see of it, and only the GM's reads tagged languages. */
export const descriptionOf = (item: {system?: {description?: unknown}} | null | undefined) =>
  plainText(String(item?.system?.description ?? "").replace(LANGUAGE_TAG, globals.game.user?.isGM ? "$2" : "…"));
