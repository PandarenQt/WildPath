/**
 * Foundry's part of Wild Path's tooltips (applications/tooltips.mts), once a test has set its other globals: a template gives
 * its view as JSON. Returns `pointAt`, which points an application's `listeners` at an element and reads what its tooltip then
 * says, and `press`, which holds or lets go the key for the full level.
 */
export async function tips({level="short", hasFocus=false}={}) {
  const {game, foundry} = globalThis;
  foundry.applications.handlebars = {loadTemplates: async paths => paths.map(() => view => JSON.stringify(view))};
  foundry.helpers = {interaction: {KeyboardManager: {getKeycodeDisplayString: code => code.replace("Key", ""), translateKey: event => event.code}}};
  const get = game.settings?.get;
  game.settings = {...game.settings, get: (scope, key) => ((key === "tooltipDetail") ? level : get?.(scope, key))};
  game.keyboard = {hasFocus};
  const bindings = {};
  game.keybindings = {register: (_scope, key, data) => { bindings[key] = data; }, get: (_scope, key) => bindings[key]?.editable ?? []};
  const listeners = {};
  const on = (type, listener) => { listeners[type] = listener; };
  globalThis.window = {...globalThis.window, addEventListener: on};
  const hooks = {};
  globalThis.Hooks = {...globalThis.Hooks, on: (name, callback) => { hooks[name] = callback; }};
  const {registerTooltips} = await import("../../module/applications/tooltips.mjs");
  registerTooltips();
  await new Promise(resolve => setImmediate(resolve));
  const said = element => (element.dataset.tooltipHtml ? JSON.parse(element.dataset.tooltipHtml) : null);
  return {bindings, listeners, hooks, said,
    press: down => bindings.tooltipDetails[down ? "onDown" : "onUp"](),
    /** `owner`: what the element lies in (its row's or tile's dataset). */
    pointAt(on, dataset, owner=null) {
      const element = {dataset, isConnected: true, hovered: true, contains: other => other === element,
        matches(selector) { return selector.includes(":hover") && this.hovered; }, getAttribute: () => null,
        closest: selector => ((selector === "[data-tip]") ? element : owner ? {dataset: owner} : null)};
      for ( const listener of [on.pointerover].flat() ) listener({type: "pointerover", target: element});
      return {element, ...said(element)};
    }};
}
/** A tip's lines as text, with those a sighted reader waits for marked. */
export const linesOf = tip => tip.lines.map(({label, text, hidden}) => `${hidden ? "(later) " : ""}${label ? `${label}: ` : ""}${text}`);
