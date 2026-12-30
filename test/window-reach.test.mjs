import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const files = (dir, end) => readdirSync(new URL(`../${dir}`, import.meta.url), {recursive: true}).map(file => `${dir}/${file}`.replaceAll("\\", "/")).filter(file => file.endsWith(end));

test("no template links within a window: Foundry opens every a[href] in a new tab", () => {
  for ( const file of files("templates", ".hbs") ) assert.doesNotMatch(read(file), /href="#/, file);
});

test("every section link of the actor sheet has its section", async () => {
  const {CHARACTER_SHEET_SECTIONS} = await import("../module/helpers/character-sheet-view-models.mjs");
  const template = read("templates/actor/actor-sheet.hbs");
  for ( const {id} of CHARACTER_SHEET_SECTIONS ) assert.ok(template.includes(`data-section="${id}"`), id);
});

test("a window that is no sheet or dialog is a form, or Foundry takes its Tab key", () => {
  const windows = files("module/applications", ".mjs").map(file => [file, read(file)])
    .filter(([, source]) => /extends HandlebarsApplicationMixin\(ApplicationV2\)/.test(source) && !/frame: false/.test(source));
  assert.ok(windows.length >= 3);
  for ( const [file, source] of windows ) assert.match(source, /tag: "form"/, file);
});

test("a redraw gives the focus back to the button the keyboard was on, never to one a click focused or to another item's", async t => {
  const {keepKeyboardFocus} = await import("../module/applications/hud-focus.mjs");
  t.after(() => { delete globalThis.Hooks; });
  let redrawn;
  globalThis.Hooks = {on: (_name, callback) => { redrawn = callback; }};
  const on = {}, body = {};
  const root = {body, activeElement: body, addEventListener: (type, listener) => { on[type] = listener; }};
  keepKeyboardFocus(root);
  const draw = (rows, id="ana") => {
    const form = {id, matches: () => true, querySelectorAll: () => buttons};
    const buttons = rows.map(([itemId, action, tooltip]) => ({isConnected: true, dataset: {action, tooltip}, visible: true,
      parentElement: {dataset: {itemId}, matches: () => false, parentElement: form}, matches(selector) { return selector.includes("focus-visible") && this.visible; },
      closest: () => form, focus() { root.activeElement = this; on.focusin({target: this}); }}));
    return {form, buttons};
  };
  const redraw = (old, rows, id) => { for ( const button of old.buttons ) button.isConnected = false; root.activeElement = body;
    const next = draw(rows, id); redrawn(null, next.form); return next; };
  const rows = [["a", "equip", "Equip"], ["b", "equip", "Equip"], ["b", "use", "Use"]];
  let sheet = draw(rows);
  sheet.buttons[1].focus();
  // As a tooltip described when shown leaves it.
  Object.assign(sheet.buttons[1].dataset, {tooltipHtml: "<div>Weight</div>", tooltipClass: "wildpath-tip", tipLevel: "short"});
  sheet = redraw(sheet, [["b", "equip", "Unequip"], ["b", "use", "Use"], ["a", "equip", "Equip"]]);
  assert.equal(root.activeElement, sheet.buttons[0], "the same item's button, wherever it is now");
  sheet = redraw(sheet, [["a", "equip", "Equip"]]);
  assert.equal(root.activeElement, body, "its item is gone");
  sheet = draw(rows);
  sheet.buttons[0].focus();
  on.pointerdown();
  sheet = redraw(sheet, rows);
  assert.equal(root.activeElement, body, "the mouse took over");
  sheet.buttons[0].visible = false;
  sheet.buttons[0].focus();
  redraw(sheet, rows);
  assert.equal(root.activeElement, body, "a click's focus is not the keyboard's");
  sheet = draw(rows);
  sheet.buttons[0].focus();
  redraw(sheet, rows, "bo");
  assert.equal(root.activeElement, body, "the same button of another window");
});

test("the tooltip the keyboard opened closes once its button is gone, by a redraw or a closed window", async t => {
  const {keepKeyboardFocus, showTooltipOnFocus} = await import("../module/applications/hud-focus.mjs");
  const saved = {game: globalThis.game, Hooks: globalThis.Hooks};
  t.after(() => Object.assign(globalThis, saved));
  const hooks = {}, on = {};
  globalThis.Hooks = {on: (name, callback) => { hooks[name] = callback; }};
  globalThis.game = {tooltip: {element: null, activate(element) { this.element = element; }, deactivate() { this.element = null; }}};
  keepKeyboardFocus({body: {}, addEventListener() {}});
  showTooltipOnFocus({addEventListener: (type, listener) => { on[type] = listener; }});
  for ( const name of ["renderApplicationV2", "closeApplicationV2"] ) {
    const button = {isConnected: true, matches: () => true, closest() { return this; }};
    on.focusin({target: button});
    hooks[name](null, {});
    assert.equal(game.tooltip.element, button, "still there");
    button.isConnected = false;
    hooks[name](null, {});
    assert.equal(game.tooltip.element, null, name);
  }
});
