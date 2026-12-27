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
}
globalThis.Actor = class {};
globalThis.game = {i18n: {has: () => false, localize: key => key, format: key => key}};
globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: Base => class extends Base {}, ApplicationV2: class {}, DialogV2: class {}},
  sheets: {ActorSheetV2: SheetBase, ItemSheetV2: SheetBase}},
data: {fields: new Proxy({}, {get: () => class {}}), ActiveEffectTypeDataModel: class {}}, abstract: {TypeDataModel: class {}},
utils: {isEmpty: value => Object.keys(value).length === 0, expandObject}};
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
