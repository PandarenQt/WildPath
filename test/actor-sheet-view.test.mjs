import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sheets = ["templates/actor/actor-sheet.hbs", "templates/actor/vehicle-sheet.hbs"];

test("the commands of an Action, gear or effect row are one group, so they never each take a row of their own", () => {
  const rows = sheets.flatMap(file => read(file).match(/<li class="sheet-row (?:action|gear|effect)-row[\s\S]*?<\/li>/gu));
  assert.equal(rows.length, 5);
  for ( const row of rows ) {
    const [before, commands] = row.split('<div class="row-commands">');
    assert.ok(commands, row);
    assert.doesNotMatch(before, /data-action="(?:useItem|togglePrepared|toggleEquipped|toggleEffect|deleteItem|deleteEffect)"/u);
    assert.match(commands, /data-action="delete(?:Item|Effect)"[\s\S]*<\/button>\s*<\/div>\s*<\/li>$/u);
  }
});

test("each list says what its count counts, and the header's counts read right for one", () => {
  const sheet = read(sheets[0]);
  for ( const [label, count] of [["Features", "featureCount"], ["Gear", "gearCount"]] ) {
    assert.match(sheet, new RegExp(`<h4>\\{\\{localize "WILDPATH\\.SHEET\\.${label}"\\}\\}</h4>\\s*<span>\\{\\{summary\\.${count}\\}\\}</span>`, "u"));
  }
  const adds = sheet.match(/<button[^\n]*data-action="create(?:Item|Effect)"[^\n]*/gu);
  assert.equal(adds.length, 4);
  for ( const add of adds ) assert.match(add, /aria-label="\{\{localize "WILDPATH\.SHEET\.Create"\}\}: /u, "each Add names its list to a screen reader");
  const {ActionCount, ConditionCount} = JSON.parse(read("lang/en.json")).WILDPATH.SHEET;
  assert.deepEqual([ActionCount, ConditionCount], ["Actions {count}", "Conditions {count}"]);
});

const {WildPathActorSheet, WildPathVehicleSheet} = await (async () => {
  // Only the globals needed to import the real sheets; the base disables every control, as Foundry's does.
  class SheetBase {
    async _prepareContext() { return {document: this.actor}; }
    _toggleDisabled(disabled) { for ( const control of this.element.controls ) control.disabled = disabled; }
  }
  globalThis.Actor = class {};
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: Base => class extends Base {}, ApplicationV2: class {}, DialogV2: class {}},
    sheets: {ActorSheetV2: SheetBase, ItemSheetV2: class {}},
    ux: {TextEditor: {implementation: {enrichHTML: async (text, {secrets}) => (secrets ? text : text.replace(/<section class="secret">.*?<\/section>/gu, ""))}}}},
  data: {fields: new Proxy({}, {get: () => class {}}), ActiveEffectTypeDataModel: class {}}, abstract: {TypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0}};
  return {WildPathActorSheet: (await import("../module/applications/actor-sheet.mjs")).default,
    WildPathVehicleSheet: (await import("../module/applications/vehicle-sheet.mjs")).default};
})();
const sheetOf = (Sheet, properties) => Object.assign(Object.create(Sheet.prototype), properties);

test("a Limited viewer's sheet is given and shows who a creature is, not its numbers", async () => {
  const actor = {name: "Strahd", img: "strahd.webp", limited: true, isOwner: false, items: [], effects: [],
    system: {biography: '<p>Pale.</p><section class="secret">Undead</section>', resources: {health: {value: 144, max: 144}}}};
  assert.deepEqual(await sheetOf(WildPathActorSheet, {actor})._prepareContext({}),
    {document: actor, limited: true, enrichedBiography: "<p>Pale.</p>"});
  assert.deepEqual(await sheetOf(WildPathVehicleSheet, {actor})._prepareContext({}), {document: actor, limited: true});
  for ( const file of sheets ) {
    const [, limited, full] = /\r?\n\{\{#if limited\}\}\r?\n([\s\S]*?)\r?\n\{\{else\}\}\r?\n([\s\S]*)\r?\n\{\{\/if\}\}\s*$/u.exec(read(file)) ?? [];
    assert.ok(limited, file);
    const shown = [...limited.matchAll(/\{\{\{?([^}]*)\}/gu)].map(([, value]) => value)
      .filter(value => !["document.img", "document.name", "enrichedBiography", "#if enrichedBiography", "/if",
        'localize "WILDPATH.SHEET.Section.Biography"'].includes(value));
    assert.deepEqual(shown, [], file);
    assert.doesNotMatch(limited, /data-action|<input|<button/u);
    assert.match(full, /WILDPATH\.SHEET\.Health"/u);
  }
});

test("a sheet its viewer can't edit still opens, explains and searches; it uses, rolls and deletes nothing", () => {
  for ( const [Sheet, file, readable] of [
    [WildPathActorSheet, sheets[0], ["section", "openItem", "openEffect", "explain", "bastionMap", "filter"]], [WildPathVehicleSheet, sheets[1], ["openItem"]]] ) {
    const controls = [...read(file).matchAll(/<(?:button|input|select)\b[^>]*?(?:data-action="(\w+)"|(data-action-filter))/gu)]
      .map(([, action, filter]) => ({action: filter ? "filter" : action}));
    const element = {controls, querySelectorAll: selector => controls.filter(({action}) => selector.split(", ")
      .includes(action === "filter" ? "[data-action-filter]" : `[data-action="${action}"]`))};
    sheetOf(Sheet, {element})._toggleDisabled(true);
    assert.deepEqual(new Set(controls.filter(control => !control.disabled).map(control => control.action)), new Set(readable));
    for ( const action of ["useItem", "deleteItem"] ) assert.ok(controls.some(control => (control.action === action) && control.disabled), action);
  }
});

test("a condition's icon says what the condition does, also to the keyboard", async t => {
  const button = /<button type="button" class="condition [\s\S]*?<\/button>/u.exec(read(sheets[0]))[0];
  assert.match(button, /data-tooltip="<strong>\{\{localize condition\.name[\s\S]*condition\.summary[\s\S]*StackingHint/u);
  const {showTooltipOnFocus} = await import("../module/applications/hud-focus.mjs");
  const saved = globalThis.game;
  t.after(() => { globalThis.game = saved; });
  const calls = [];
  globalThis.game = {tooltip: {activate: element => void calls.push(element.id), deactivate: () => void calls.push("closed")}};
  const on = {};
  showTooltipOnFocus({addEventListener: (type, listener) => { on[type] = listener; }});
  const target = (id, visible) => ({id, matches: () => visible, closest() { return this; }});
  on.focusin({target: target("tabbed", true)});
  on.focusout();
  on.focusin({target: target("clicked", false)});
  on.focusout();
  assert.deepEqual(calls, ["tabbed", "closed"]);
});
