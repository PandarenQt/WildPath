import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

/* The Actions a GM drops on gear's sheet: kept with the gear, on the creature that has it, and handed over with it. */
const warned = [];
globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base}, sheets: {ItemSheetV2: class {
  _onDropDocument(_event, document) { return ["core", document.documentName]; }
}}}, utils: {parseUuid: () => null, deepClone: structuredClone, mergeObject: (data, changes) => {
  data.flags = {...data.flags, wildpath: {...data.flags?.wildpath, grantedBy: changes["flags.wildpath.grantedBy"]}};
  return data;
}}};
globalThis.game = {user: {id: "gm", isGM: true}, i18n: {format: key => key, localize: key => key}};
globalThis.ui = {notifications: {warn: text => warned.push(text)}};
globalThis.Item = class { constructor(data) { Object.assign(this, data); } _onCreate() {} _onDelete() {} async _preUpdate() {} };
const {default: WildPathItem} = await import("../module/documents/item.mjs");
const {default: WildPathItemSheet} = await import("../module/applications/item-sheet.mjs");

let made = 0;
function creature() {
  const items = [];
  const actor = {items, createEmbeddedDocuments: async (_type, list) => { for ( const data of list ) add(actor, data); },
    deleteEmbeddedDocuments: async (_type, ids) => { for ( const id of ids ) items.splice(items.findIndex(item => item.id === id), 1); }};
  return actor;
}
function add(actor, data) {
  const item = new WildPathItem({...structuredClone(data), id: `made-${made++}`, documentName: "Item", actor});
  item.toObject = () => { const {actor: _actor, toObject, update, delete: _delete, ...rest} = item; return structuredClone(rest); };
  item.update = async changes => { item.flags = {wildpath: {...item.flags?.wildpath, grantedActions: changes["flags.wildpath.grantedActions"]}}; };
  item.delete = async () => actor.items.splice(actor.items.indexOf(item), 1);
  actor?.items.push(item);
  if ( actor ) item._onCreate({}, {}, "gm");
  return item;
}
const settled = () => new Promise(resolve => setImmediate(resolve));
const sheetOf = (item, isEditable=true) => Object.assign(new WildPathItemSheet(), {item, isEditable});
const remove = (item, index) => WildPathItemSheet.DEFAULT_OPTIONS.actions.grantedRemove.call(sheetOf(item), null, {dataset: {index: String(index)}});
const action = (name, definition={id: `action:${name}`}, wildpath={}) => ({documentName: "Item", type: "action", name, id: `${name}-loose`,
  toObject: () => ({_id: `${name}-loose`, folder: "f", sort: 5, ownership: {default: 3}, _stats: {compendiumSource: null}, type: "action", name, img: "i.webp",
    flags: {wildpath}, system: {definition: structuredClone(definition), ruleElements: []}})});
const scroll = {name: "Fireball (Scroll)", type: "action", system: {definition: {id: "action:fireball:scroll", scroll: true}, ruleElements: []}};
const carried = item => (item.flags.wildpath.grantedActions ?? []).map(({name}) => name);
const brought = (actor, gear) => actor.items.filter(item => item.flags?.wildpath?.grantedBy === gear.id).map(({name}) => name);

test("an Action dropped on held gear is its creature's at once, once, and goes with the gear", async () => {
  const [wizard, cleric] = [creature(), creature()];
  const wand = add(wizard, {type: "gear", name: "Wand of Sparks", flags: {wildpath: {grantedActions: [scroll]}}});
  await settled();
  await sheetOf(wand)._onDropDocument({}, action("Sparks", undefined, {grantedBy: "old-gear", grantedByEffect: "old", source: {id: "s"}}));
  assert.deepEqual([carried(wand), brought(wizard, wand)], [["Fireball (Scroll)", "Sparks"], ["Fireball (Scroll)", "Sparks"]], "what it had stays, and is not made again");
  const entry = wand.flags.wildpath.grantedActions[1];
  assert.deepEqual(Object.keys(entry).sort(), ["flags", "img", "name", "system", "type"]);
  assert.deepEqual(entry.flags.wildpath, {source: {id: "s"}}, "not the gear or effect it came from");
  const given = add(cleric, wand.toObject());
  await settled();
  assert.deepEqual(brought(cleric, given), ["Fireball (Scroll)", "Sparks"]);
  await remove(given, 1);
  assert.deepEqual([carried(given), brought(cleric, given)], [["Fireball (Scroll)"], ["Fireball (Scroll)"]]);
});

test("removing one of two copies of an Action removes that one, renamed on its creature or not", async () => {
  const actor = creature();
  const staff = add(actor, {type: "gear", name: "Staff", flags: {}});
  const loose = add(actor, action("Zap", {id: "action:zap"}).toObject());
  // Two copies share their definition's id; one never saved from the Builder has none.
  for ( const [name, id] of [["Zap", "action:zap"], ["Big Zap", "action:zap"], ["New", ""]] ) await sheetOf(staff)._onDropDocument({}, action(name, {id}));
  assert.equal(staff.flags.wildpath.grantedActions[2].system.definition.id, "action:New-loose");
  actor.items.find(item => item.name === "Big Zap").name = "Huge Zap";
  await remove(staff, 1);
  assert.deepEqual([carried(staff), brought(actor, staff)], [["Zap", "New"], ["Zap", "New"]]);
  await remove(staff, 0);
  assert.deepEqual([carried(staff), brought(actor, staff)], [["New"], ["New"]]);
  assert.ok(actor.items.includes(loose), "the loose one stays");
});

test("gear in no creature's hands only keeps it; anything but an Action, a player's drop and other sheets give nothing", async () => {
  const ring = add(null, {type: "gear", name: "Ring", flags: {}});
  await sheetOf(ring)._onDropDocument({}, action("Wish"));
  assert.deepEqual(carried(ring), ["Wish"]);
  assert.equal(await sheetOf(ring)._onDropDocument({}, {documentName: "Item", type: "gear", name: "Rope"}), null);
  assert.deepEqual(warned, ["WILDPATH.ITEMSHEET.GrantedNotAction"]);
  assert.deepEqual(await sheetOf(ring)._onDropDocument({}, {documentName: "ActiveEffect"}), ["core", "ActiveEffect"], "an effect as before");
  assert.deepEqual(await sheetOf(add(null, {type: "feature", flags: {}}))._onDropDocument({}, action("Wish")), ["core", "Item"]);
  await sheetOf(ring, false)._onDropDocument({}, action("Second"));
  game.user.isGM = false;
  await sheetOf(ring)._onDropDocument({}, action("Second"));
  game.user.isGM = true;
  assert.deepEqual(carried(ring), ["Wish"]);
  await remove(ring, 0);
  assert.deepEqual(carried(ring), []);
});

test("the gear sheet lists them for the GM alone, each with its remove button", () => {
  const header = readFileSync(new URL("../templates/item/header.hbs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const [list] = header.match(/\{\{#if canDisguise\}\}\n<div class="granted-actions">[\s\S]*?<\/div>\n\{\{\/if\}\}/) ?? [];
  assert.ok(list?.includes("{{#each grantedActions as |action|}}") && list.includes('data-action="grantedRemove" data-index="{{@index}}"'));
});

test("gear leaving a creature takes the Actions it brought, on the client that deleted it alone", async () => {
  const actor = creature();
  const wand = add(actor, {type: "gear", name: "Wand", flags: {wildpath: {grantedActions: [scroll]}}});
  add(actor, action("Zap").toObject());
  await settled();
  assert.deepEqual(actor.items.map(({name}) => name), ["Wand", "Fireball (Scroll)", "Zap"]);
  await wand.delete();
  wand._onDelete({}, "ana");
  assert.deepEqual(actor.items.map(({name}) => name), ["Fireball (Scroll)", "Zap"]);
  wand._onDelete({}, "gm");
  await settled();
  assert.deepEqual(actor.items.map(({name}) => name), ["Zap"]);
});

test("an Action dropped on a custom effect of the Builder comes with that effect, not with the Item", async () => {
  const definition = {schemaVersion: 1, id: "action:gift", label: "Gift", costs: {allOf: []}, effects: [{id: "effect-1", type: "effect", name: "Gift", duration: {value: 1, units: "minutes"}, ruleElements: []}]};
  const saved = [];
  const gift = {id: "gift", type: "action", system: {definition, schema: {fields: {definition: {getInitialValue: () => ({})}}}}, flags: {}, toObject: () => structuredClone({system: {definition}}), update: async changes => saved.push(changes)};
  const sheet = Object.assign(sheetOf(gift), {form: {}, render: async () => {}});
  const {applications, utils} = globalThis.foundry;
  applications.ux = {FormDataExtended: class { object = {}; }};
  utils.expandObject = () => ({wildpath: {builder: {}}});
  globalThis.CONFIG = {WILDPATH: {ABILITIES: {}, CONDITIONS: {}}};
  foundry.data ??= {operators: {ForcedReplacement: {create: value => value}}};
  const event = {target: {closest: () => ({dataset: {gives: "0"}})}};
  await sheet._onDropDocument(event, action("Breath"));
  assert.deepEqual(saved[0].system.definition.effects[0].grantedActions.map(({name, system}) => [name, system.definition.id]), [["Breath", "action:Breath"]]);
  warned.length = 0;
  await sheet._onDropDocument(event, {documentName: "Item", type: "gear", name: "Rope"});
  assert.deepEqual([saved.length, warned.length], [1, 1], "gear is no Action");
  // Picked from a list, which stays open while someone else removes the effect above: still that effect's.
  const above = {...definition.effects[0], id: "effect-0"};
  const give = async whileOpen => {
    gift.system.definition = {...definition, effects: [above, definition.effects[0]]};
    gift.toObject = () => structuredClone({system: {definition: gift.system.definition}});
    applications.api.DialogV2 = {input: async () => { whileOpen(); return {uuids: ["Item.breath"]}; }};
    await WildPathItemSheet.DEFAULT_OPTIONS.actions.builderGive.call(sheet, null, {closest: () => ({dataset: {gives: "1"}})});
  };
  Object.assign(utils, {escapeHTML: String});
  Object.assign(game, {collections: new Map([["Item", []]]), packs: []});
  globalThis.fromUuid = async () => action("Breath");
  await give(() => { gift.system.definition = definition; });
  assert.equal(saved[1].system.definition.effects[0].grantedActions.length, 1);
  await give(() => { gift.system.definition = {...definition, effects: [above]}; });
  assert.equal(saved.length, 2, "its own effect gone, nobody else's gets it");
  saved.length = 1;
  // Nobody who may not edit it adds one.
  await Object.assign(sheet, {isEditable: false})._onDropDocument(event, action("Breath"));
  assert.equal(saved.length, 1);
});

test("an Action given a new name says it on its cards too, unless they say something else on purpose", async () => {
  const parts = path => path.split(".");
  Object.assign(foundry.utils, {getProperty: (object, path) => parts(path).reduce((node, key) => node?.[key], object),
    setProperty: (object, path, value) => { const keys = parts(path), last = keys.pop(); keys.reduce((node, key) => node[key] ??= {}, object)[last] = value; }});
  const renamed = async (name, label, changes) => {
    await new WildPathItem({type: "action", _source: {name, system: {definition: {label}}}})._preUpdate(changes, {}, {isGM: true});
    return changes.system?.definition?.label;
  };
  assert.equal(await renamed("New Action", "New Action", {name: "Beast Shape"}), "Beast Shape");
  assert.equal(await renamed("Fireball (Copy)", "Fireball", {name: "Iceball"}), "Iceball", "a copy still has the first one's");
  assert.equal(await renamed("New Action", "New Action", {name: "Beast Shape", system: {definition: {label: "New Action", id: "a"}}}), "Beast Shape", "saved with the Builder's fields");
  assert.equal(await renamed("Ring: Gust of Wind", "Gust of Wind", {name: "Ring of Air"}), undefined);
  assert.equal(await renamed("Longsword", undefined, {name: "Foehammer"}), undefined, "what has no definition gets none");
});
