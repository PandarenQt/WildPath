import {test} from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to import the real sheets; the base reads a form as Foundry's document sheet does.
const expandObject = flat => {
  const expanded = {};
  for ( const [path, value] of Object.entries(flat) ) {
    const keys = path.split(".");
    const last = keys.pop();
    keys.reduce((node, key) => (node[key] ??= {}), expanded)[last] = value;
  }
  return expanded;
};
class SheetBase {
  _processFormData(event, form, formData) { return expandObject(formData.object); }
  async _onRender() {}
  _attachFrameListeners() {}
  // As Foundry's: the focused box is found again by its name.
  _preSyncPartState(partId, newElement, priorElement, state) {
    const name = priorElement.querySelector(":focus")?.name;
    if ( name ) state.focus = `INPUT[name="${name}"]`;
  }
}
globalThis.Actor = class {};
globalThis.game = {i18n: {has: () => false, localize: key => key, format: key => key}};
globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: Base => class extends Base {}, ApplicationV2: class {}, DialogV2: class {}},
  sheets: {ActorSheetV2: SheetBase, ItemSheetV2: SheetBase}},
data: {fields: new Proxy({}, {get: () => class {}}), ActiveEffectTypeDataModel: class {}}, abstract: {TypeDataModel: class {}},
utils: {isEmpty: value => Object.keys(value).length === 0, expandObject, getProperty: (data, path) => path.split(".").reduce((node, key) => node?.[key], data)}};
const {default: WildPathActorSheet} = await import("../module/applications/actor-sheet.mjs");
const {default: WildPathVehicleSheet} = await import("../module/applications/vehicle-sheet.mjs");
const {default: WildPathItemSheet} = await import("../module/applications/item-sheet.mjs");

/** What `Sheet` saves of `shown` (its boxes by name) once `event` submits it. */
function saved(Sheet, shown, event, form=null, stored={}) {
  const actor = {type: "character", system: {details: {level: 1, xp: 0}}, toObject: () => ({system: structuredClone(stored)})};
  return Object.assign(Object.create(Sheet.prototype), {actor})._processFormData(event, form, {object: {...shown}});
}
const change = name => ({type: "change", target: {name}});

test("an edit saves only its own box: not a form's AC and Speed, a lost grant's 0 uses or a Grappled creature's 0 left", () => {
  const stored = {pools: [{id: "ki", value: 7, base: 0}, {id: "luck", value: 2, base: 3}]};
  const shown = {"name": "Ana", "system.resources.health.temp": 5,
    // A wolf's, not Ana's own.
    "system.defenses.ac.value": 13, "system.resources.movement.base": 40,
    // Its feature is off, so it has no uses for now.
    "system.pools.0.value": 0, "system.pools.1.value": 1,
    // Capped at 0 while Grappled and Stunned: saved, they would count as nothing spent.
    "system.resources.movement.value": 0, "system.resources.action.value": 0, "system.resources.reaction.value": 0,
    "system.training.languages": "elvish, Thieves' Cant"};
  const save = (...edit) => saved(WildPathActorSheet, shown, ...edit);
  assert.deepEqual(save(change("system.resources.health.temp")), {system: {resources: {health: {temp: 5}}}});
  assert.deepEqual(save(change("system.pools.1.value"), null, stored),
    {system: {pools: [{id: "ki", value: 7, base: 0}, {id: "luck", value: 1, base: 3}]}}, "one pool's edit leaves the others");
  assert.deepEqual(save(change("system.training.languages")), {system: {training: {languages: ["elvish", "Thieves' Cant"]}}});
  assert.deepEqual(save(change(undefined)), {}, "a control that is no field of the creature's");
  // A picked portrait: Foundry dispatches the form's own submit, with no box changed.
  const form = {querySelectorAll: selector => ((selector === "[data-edit]") ? [{dataset: {edit: "img"}}] : [])};
  assert.deepEqual(saved(WildPathActorSheet, {...shown, img: "ana.webp"}, {type: "submit", target: form}, form), {img: "ana.webp"});
  // A submit from code still sends the whole form.
  assert.equal(save({type: "submit", target: null}, form, stored).system.defenses.ac.value, 13);
});

test("a vehicle's edit saves only its own box", () => {
  const shown = {"system.resources.health.value": 40, "system.resources.movement.base": 0, "system.immunities.damage": "Poison, psychic"};
  assert.deepEqual(saved(WildPathVehicleSheet, shown, change("system.resources.health.value")), {system: {resources: {health: {value: 40}}}});
  assert.deepEqual(saved(WildPathVehicleSheet, shown, change("system.immunities.damage")), {system: {immunities: {damage: ["poison", "psychic"]}}});
});

test("a cleared number box saves nothing and shows its stored number again, unless blank means something there", () => {
  const cleared = (Sheet, name, stored="12") => {
    const box = {value: "", defaultValue: stored};
    const form = {elements: {namedItem: asked => ((asked === name) ? box : null)}};
    return [saved(Sheet, {name: "Ana", [name]: null}, change(name), form), box.value];
  };
  for ( const name of ["system.resources.health.value", "system.resources.health.base", "system.abilities.might.value", "system.currency.gp", "system.pools.0.value"] ) {
    assert.deepEqual(cleared(WildPathActorSheet, name), [{}, "12"], name);
  }
  assert.deepEqual(cleared(WildPathVehicleSheet, "system.travelSpeed"), [{}, "12"]);
  for ( const Sheet of [WildPathActorSheet, WildPathVehicleSheet] ) {
    assert.deepEqual(cleared(Sheet, "system.defenses.ac.value"), [{system: {defenses: {ac: {value: null}}}}, ""], "worked out from armor");
  }
  assert.deepEqual(cleared(WildPathActorSheet, "system.bastion.shared.squares"), [{system: {bastion: {shared: {squares: null}}}}, ""], "all the ground");
});

test("an item's cleared quantity or class level is not saved, and the rest of its form is; the Test tab's blanks stay", () => {
  const boxes = {"system.quantity": {value: "", defaultValue: "3"}, "system.levels": {value: "", defaultValue: "5"}, "wildpath.test.ac": {value: "", defaultValue: "15"}};
  const sheet = Object.assign(new WildPathItemSheet(), {item: {type: "gear", name: "Torch"}});
  const form = {elements: {namedItem: name => boxes[name]}};
  const object = {"name": "Torch", "system.weight": 1, "system.quantity": null, "system.levels": null, "wildpath.test.ac": null};
  assert.deepEqual(sheet._processFormData(change("system.quantity"), form, {object}), {name: "Torch", system: {weight: 1}});
  assert.deepEqual(Object.values(boxes).map(box => box.value), ["3", "5", ""]);
});

test("a gear row's cleared quantity changes nothing and shows the stored one again; a typed one is saved", async () => {
  const updates = [];
  let changed;
  const input = {value: "", defaultValue: "3", dataset: {itemField: "system.quantity"}, closest: () => ({dataset: {itemId: "torch"}}),
    addEventListener: (type, listener) => { changed = listener; }};
  const element = {querySelector: () => null, querySelectorAll: selector => ((selector === "input[data-item-field]") ? [input] : [])};
  const actor = {items: new Map([["torch", {update: async data => updates.push(data)}]])};
  await WildPathActorSheet.prototype._onRender.call(Object.defineProperties(Object.create(WildPathActorSheet.prototype),
    {actor: {value: actor}, element: {value: element}}), {}, {});
  changed({stopPropagation() {}});
  assert.deepEqual([updates, input.value], [[], "3"]);
  input.value = "0";
  changed({stopPropagation() {}});
  assert.deepEqual(updates, [{"system.quantity": 0}]);
});

/** A part of a sheet holding one box (focused in the part being replaced) and the rich text editors open in it. */
const part = (box, editors=[]) => ({querySelector: () => box, querySelectorAll: selector => ((selector === "prose-mirror[open]") ? editors : [])});
/** A box as the browser has it: a change goes to the sheet's frame, then to what the form saves. */
function boxOf(name, value, defaultValue=value, frame=null) {
  const box = {name, value, defaultValue, saved: [], selectionStart: null, matches: () => true, closest: () => null,
    dispatchEvent: event => { frame?.(Object.defineProperty(event, "target", {value: box})); box.saved.push(box.value); }};
  return box;
}

for ( const Sheet of [WildPathActorSheet, WildPathVehicleSheet, WildPathItemSheet] ) {
  test(`${Sheet.name}: a redraw keeps what is typed in the focused box, and leaving that box saves it once`, () => {
    let frame;
    const sheet = Object.defineProperty(new Sheet(), "element", {value: {addEventListener: (type, listener) => { frame = listener; }}});
    sheet.rendered = true;
    sheet._attachFrameListeners();
    const redraw = (prior, stored) => {
      const next = boxOf(prior.name, stored, stored, frame);
      sheet._preSyncPartState("sheet", part(next), part(prior), {});
      return next;
    };
    const typed = boxOf("system.resources.health.value", "1", "12", frame);
    const next = redraw(typed, "9");
    assert.equal(next.value, "1", "half-typed, over the 9 the damage left");
    // Redrawn again before it is left: carried on, and the box taken away saves nothing.
    const last = redraw(next, "8");
    assert.deepEqual([last.value, next.onblur, next.saved], ["1", null, []]);
    last.onblur();
    last.onblur();
    assert.deepEqual(last.saved, ["1"]);
    // Already announced (Enter) and stored as something else (capped): what is stored shows.
    assert.equal(redraw(last, "10").value, "10");
    const untouched = redraw(boxOf("system.resources.health.value", "12"), "9");
    assert.deepEqual([untouched.value, untouched.onblur], ["9", undefined], "focused only");
    // Entered while the sheet renders, when Foundry's form takes no change: still to be saved on leaving the box.
    const entered = boxOf("system.resources.health.value", "30", "25", frame);
    sheet.rendered = false;
    entered.dispatchEvent(new Event("change"));
    const kept = redraw(entered, "20");
    sheet.rendered = true;
    kept.onblur();
    assert.deepEqual([kept.value, kept.saved], ["30", ["30"]]);
    // A gear row's quantity has no name and saves itself, also then.
    const quantity = Object.assign(boxOf("", "3", "2", frame), {id: "quantity"});
    sheet.rendered = false;
    quantity.dispatchEvent(new Event("change"));
    const quantityNext = boxOf("", "1");
    sheet._preSyncPartState("sheet", part(quantityNext), part(quantity), {focus: "#quantity"});
    assert.equal(quantityNext.value, "1");
  });
}

test("a redraw with the focus on a tick box writes it no value, which its form would save as unticked", () => {
  // As a browser has a tick box with no value attribute.
  const tick = () => Object.assign(boxOf("system.active", "on", ""), {type: "checkbox"});
  const next = Object.defineProperty(tick(), "value", {get: () => "on", set: () => assert.fail("no value is written")});
  new WildPathItemSheet()._preSyncPartState("sheet", part(next), part(tick()), {});
  assert.equal(next.onblur, undefined);
});

test("a redraw gives the keyboard back to a button with no name, known by what it does unless others do the same", () => {
  globalThis.CSS ??= {escape: String};
  const button = {tagName: "BUTTON", attributes: [{name: "type", value: "button"}, {name: "data-action", value: "builderAdd"}, {name: "data-section", value: "picks"}, {name: "data-tooltip", value: "X"}]};
  const focusOf = (alike, state={}) => {
    new WildPathItemSheet()._preSyncPartState("sheet", {querySelectorAll: () => Array(alike)}, part(button), state);
    return state.focus;
  };
  assert.equal(focusOf(1), 'button[data-action="builderAdd"][data-section="picks"]');
  assert.deepEqual([focusOf(2), focusOf(0), focusOf(1, {focus: "#own"})], [undefined, undefined, "#own"]);
  button.dataset = {section: "picks"};
  assert.equal(focusOf(0), 'button[data-action="builderAdd"][data-section="picks"]', "a removed last row leaves it on the button that adds one");
});

test("a redraw leaves the caret where it was in the box being typed in", () => {
  const prior = Object.assign(boxOf("name", "alphaX, beta", "alpha, beta"), {selectionStart: 6, selectionEnd: 8, selectionDirection: "backward"});
  const next = boxOf("name", "alpha, beta");
  let caret;
  next.setSelectionRange = (...range) => { caret = [next.value, ...range]; };
  new WildPathActorSheet()._preSyncPartState("sheet", part(next), part(prior), {});
  assert.deepEqual(caret, ["alphaX, beta", 6, 8, "backward"], "set after the text, which moves it to the end");
});

test("a redraw never stores an editor's text over what someone else stored since it was opened", () => {
  const updates = [], shown = [];
  let stored = "<p>Old</p><p>Theirs</p>";
  const sheet = Object.defineProperty(new WildPathItemSheet(), "document", {value: {name: "Rope",
    toObject: () => ({system: {description: stored}}), update: async data => { updates.push(data); }}});
  const {DialogV2} = foundry.applications.api;
  DialogV2.prompt = async options => { shown.push(options.content); };
  const redraw = (value, _value="<p>Old</p>") => sheet._preSyncPartState("sheet", part(null), part(null, [{name: "system.description", value, _value,
    isDirty: () => true, querySelector: () => null}]), {});
  redraw("<p>Old, mine</p>");
  assert.deepEqual(updates, []);
  assert.equal(shown.length, 1);
  assert.ok(shown[0].includes("<p>Old, mine</p>"), "the writer can still copy it");
  redraw("<p>Old</p><p>Theirs</p>");
  assert.equal(shown.length, 1, "nothing lost, nothing to say");
  stored = "<p>Old</p>\r\n<p>Two</p>";
  redraw("<p>Mine</p>", "<p>Old</p>\n<p>Two</p>");
  assert.deepEqual([updates, shown.length], [[{"system.description": "<p>Mine</p>"}], 1], "the same text, as the browser reads its line breaks");
  delete DialogV2.prompt;
});

test("a redraw stores an open editor's changed text once, and an unchanged one's never", () => {
  const updates = [];
  const sheet = Object.defineProperty(new WildPathActorSheet(), "document", {value: {toObject: () => ({system: {biography: "<p>Old</p>"}}),
    update: async data => { updates.push(data); }}});
  const editor = (value, dirty, source=null) => ({name: "system.biography", value, _value: "<p>Old</p>", isDirty: () => dirty, querySelector: () => source});
  const redraw = (...editors) => sheet._preSyncPartState("sheet", part(null), part(null, editors), {});
  redraw(editor("<p>Old</p>", false));
  redraw(editor("<p>Old</p>", true));
  redraw(editor("<p>Old </p>", false));
  assert.deepEqual(updates, [], "clicked in, or only written out another way by the editor");
  redraw(editor("<p>New</p>", true));
  assert.deepEqual(updates.splice(0), [{"system.biography": "<p>New</p>"}]);
  redraw(editor("<p>Source</p>", false, {}));
  assert.deepEqual(updates.splice(0), [{"system.biography": "<p>Source</p>"}], "typed as HTML");
  // The redrawn sheet has it closed.
  redraw();
  assert.deepEqual(updates, []);
});
