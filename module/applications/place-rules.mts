/**
 * The GM's window for the rules of a place or a fight (`flags.wildpath.rules` on a Scene, Region or combat:
 * foundry-v14-place-rules.mts): "Edit Rules" on the Scene and Region config sheets, and in the combat tracker's menu. Rules
 * are built on an Item with the Builder and dropped here, or typed as an item's Advanced tab writes them.
 */

import {PLACE_SIDES, type PlaceRules} from "../adapters/foundry-v14-place-rules.mjs";
import {askForm} from "./ability-scores.mjs";
import {PREDICATE_CODES, evaluatePredicate} from "../helpers/predicates.mjs";
import {ruleProblems} from "../helpers/rule-guard.mjs";
import {placeRuleProblem} from "../helpers/rule-elements.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";

type Data = Record<string, unknown>;
interface RuledDocument {id?: string | null; documentName?: string; flags?: {wildpath?: {rules?: PlaceRules | null}};
  update(changes: Data, options?: Data): Promise<unknown>}
interface DroppedItem {name?: string; toObject(): {system?: {ruleElements?: Data[]}}}
interface Globals {
  game: {user?: {isGM?: boolean}; i18n: {localize(key: string): string; format(key: string, data: Data): string}};
  foundry: {utils: {escapeHTML(text: string): string}; data: {operators: {ForcedReplacement: {create(value: unknown): unknown}}};
    applications: {ux: {TextEditor: {implementation: {getDragEventData(event: Event): Data}}}}};
  ui: {notifications: {warn(message: string): void}};
  Item: {implementation: {fromDropData(data: Data): Promise<DroppedItem | null>}};
  Hooks?: {on(hook: string, fn: (...args: never[]) => void): number};
}
const globals = () => globalThis as unknown as Globals;
const localize = (key: string) => globals().game.i18n.localize(key);

const badJson = (label: string, error: unknown) =>
  globals().game.i18n.format("WILDPATH.PLACE.BadJson", {field: localize(label), reason: (error as Error).message});

/** What the window's fields say: the rules to store (null for none), or what is wrong with them, in words. */
export function readPlaceRules({name="", rules="", side="", except=""}: {name?: string; rules?: string; side?: string; except?: string}): {value: PlaceRules | null; errors: string[]} {
  const errors: string[] = [];
  const parsed = (text: string, label: string): unknown => {
    if ( !text.trim() ) return null;
    try { return JSON.parse(text); } catch (error) {
      errors.push(badJson(label, error));
      return null;
    }
  };
  const ruleElements = parsed(rules, "WILDPATH.PLACE.Rules");
  const exempt = parsed(except, "WILDPATH.PLACE.Except");
  if ( ruleElements !== null ) {
    errors.push(...(ruleProblems as (rules: unknown) => string[])(ruleElements));
    for ( const [index, rule] of (Array.isArray(ruleElements) ? ruleElements : []).entries() ) {
      const problem = (placeRuleProblem as (rule: unknown) => string | null)(rule);
      if ( problem ) errors.push(globals().game.i18n.format("WILDPATH.RULES.Issue", {n: index + 1, text: localize(problem)}));
    }
  }
  if ( (exempt !== null) && ((typeof exempt !== "object") || !Object.keys(exempt as Data).length
    || ((evaluatePredicate as (predicate: unknown, context: Data) => {code: string})(exempt, {}).code === PREDICATE_CODES.INVALID)) ) {
    errors.push(localize("WILDPATH.PLACE.BadExcept"));
  }
  if ( errors.length || !(ruleElements as Data[] | null)?.length ) return {value: null, errors};
  return {errors, value: {name: name.trim() || localize("WILDPATH.PLACE.DefaultName"), ruleElements: ruleElements as Data[],
    ...(PLACE_SIDES.includes(side as never) ? {side: side as PlaceRules["side"]} : {}), ...(exempt ? {except: exempt as Data} : {})}};
}

/** An Item dropped on the window adds its rules to those there, and gives its name where none is written. */
export async function addDropped(event: Event, form: HTMLFormElement) {
  event.preventDefault();
  const data = globals().foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
  const item = (data.type === "Item") ? await globals().Item.implementation.fromDropData(data) : null;
  if ( !item ) return;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;
  const box = field("rules");
  let before: unknown = null, problem = "";
  try { before = JSON.parse(box.value.trim() || "[]"); } catch (error) { problem = badJson("WILDPATH.PLACE.Rules", error); }
  // Nothing is added to a box that can't be read: what is typed there would be lost.
  if ( !Array.isArray(before) ) {
    globals().ui.notifications.warn(noticeText(problem || (ruleProblems as (rules: unknown) => string[])(before).join(" ")));
    return;
  }
  box.value = JSON.stringify([...before, ...(item.toObject().system?.ruleElements ?? [])], null, 2);
  if ( !field("name").value.trim() ) field("name").value = item.name ?? "";
}

/** Asks the GM for the rules of `document` (a Scene, Region or combat) and stores them; asked again while something is wrong. */
export async function editPlaceRules(document: RuledDocument) {
  if ( !globals().game.user?.isGM ) return;
  const {escapeHTML} = globals().foundry.utils;
  const stored = document.flags?.wildpath?.rules ?? {};
  let typed = {name: stored.name ?? "", rules: stored.ruleElements?.length ? JSON.stringify(stored.ruleElements, null, 2) : "",
    side: stored.side ?? "", except: stored.except ? JSON.stringify(stored.except) : ""};
  let errors: string[] = [];
  for ( ;; ) {
    const group = (key: string, field: string) => `<div class="form-group stacked"><label for="wildpath-place-${key}">${localize(`WILDPATH.PLACE.${key}`)}</label>
      ${field}<p class="hint">${localize(`WILDPATH.PLACE.${key}Hint`)}</p></div>`;
    const area = (key: string, name: string, rows: number, value: string) => group(key,
      `<textarea id="wildpath-place-${key}" name="${name}" class="json-editor" rows="${rows}" spellcheck="false">${escapeHTML(value)}</textarea>`);
    const form = await askForm({title: localize("WILDPATH.PLACE.Title"), width: 560, ok: localize("WILDPATH.PLACE.Save"),
      content: `<p>${localize("WILDPATH.PLACE.Intro")}</p>${errors.length ? `<ul class="json-errors" role="alert">${errors.map(text => `<li>${escapeHTML(text)}</li>`).join("")}</ul>` : ""}`
        + group("Name", `<input id="wildpath-place-Name" type="text" name="name" value="${escapeHTML(typed.name)}">`)
        + area("Rules", "rules", 12, typed.rules)
        + group("Side", `<select id="wildpath-place-Side" name="side">${["", ...PLACE_SIDES].map(side =>
          `<option value="${side}"${(side === typed.side) ? " selected" : ""}>${localize(`WILDPATH.PLACE.Sides.${side || "everyone"}`)}</option>`).join("")}</select>`)
        + area("Except", "except", 2, typed.except),
      watch: element => {
        element.addEventListener("dragover", event => event.preventDefault());
        element.addEventListener("drop", event => void addDropped(event, element));
      }});
    if ( !form ) return;
    typed = {name: String(form.get("name") ?? ""), rules: String(form.get("rules") ?? ""), side: String(form.get("side") ?? ""), except: String(form.get("except") ?? "")};
    const read = readPlaceRules(typed);
    ({errors} = read);
    if ( errors.length ) continue;
    // Its open config sheet is not drawn again: that would lose what is typed there and not saved yet.
    await document.update({"flags.wildpath.rules": read.value ? globals().foundry.data.operators.ForcedReplacement.create(read.value) : null}, {render: false});
    return;
  }
}

/** An "Edit Rules" button in its tab, once per render. */
function addRulesButton(app: {document?: RuledDocument}, element: HTMLElement, tab: string) {
  const panel = element.querySelector(`.tab[data-tab="${tab}"]`);
  if ( !app.document?.id || !globals().game.user?.isGM || !panel || panel.querySelector(".wildpath-place-rules") ) return;
  const group = globalThis.document.createElement("div");
  group.className = "form-group wildpath-place-rules";
  group.innerHTML = `<label>${localize("WILDPATH.PLACE.Title")}</label>
    <div class="form-fields"><button type="button"><i class="fa-solid fa-scroll" inert></i> ${localize("WILDPATH.PLACE.Edit")}</button></div>
    <p class="hint">${localize("WILDPATH.PLACE.Intro")}</p>`;
  group.querySelector("button")!.addEventListener("click", () => void editPlaceRules(app.document!));
  panel.append(group);
}

export function registerPlaceRules() {
  const hooks = globals().Hooks;
  hooks?.on("renderRegionConfig", (app: {document?: RuledDocument}, element: HTMLElement) => addRulesButton(app, element, "appearance"));
  hooks?.on("renderSceneConfig", (app: {document?: RuledDocument}, element: HTMLElement) => addRulesButton(app, element, "environment"));
  hooks?.on("getCombatContextOptions", (tracker: {viewed?: RuledDocument | null}, options: Data[]) => void options.push({label: "WILDPATH.PLACE.Fight",
    icon: "fa-solid fa-scroll", visible: () => Boolean(globals().game.user?.isGM && tracker.viewed), onClick: () => void editPlaceRules(tracker.viewed!)}));
}
