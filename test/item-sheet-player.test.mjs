import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {packed, srdItem} from "./fixtures/packed.mjs";
import "./fixtures/foundry-actor-globals.mjs";
import {WILDPATH} from "../module/config.mjs";

/* What a player opening an Item gets: its text and what it does, not the GM's Builder. */
const lang = JSON.parse(readFileSync("lang/en.json", "utf8"));
const find = key => key.split(".").reduce((node, part) => node?.[part], lang);
globalThis.CONFIG = {...globalThis.CONFIG, WILDPATH};
globalThis.game = {user: {isGM: false}, settings: {get: () => null}, i18n: {lang: "en", has: key => typeof find(key) === "string",
  localize: key => find(key) ?? key, format: (key, data={}) => (find(key) ?? key).replace(/\{(\w+)\}/gu, (_, name) => data[name] ?? "")}};
Object.assign(globalThis.foundry.applications ??= {}, {api: {HandlebarsApplicationMixin: base => base},
  ux: {TextEditor: {implementation: {enrichHTML: async text => text}}}, sheets: {ItemSheetV2: class {
    async _prepareContext() { return {}; }
    _getTabsConfig() { return {tabs: ["builder", "rules", "test", "advanced", "description"].map(id => ({id})), initial: "builder"}; }
    _configureRenderParts() { return Object.fromEntries(["header", "tabs", "builder", "rules", "test", "advanced", "description"].map(id => [id, {}])); }
  }}});
// Foundry's own.
String.prototype.capitalize ??= function() { return this.charAt(0).toUpperCase() + this.slice(1); };
const {default: WildPathItemSheet} = await import("../module/applications/item-sheet.mjs");
const {itemActionLines} = await import("../module/applications/action-facts.mjs");
const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const itemOf = (name, actor=null) => {
  const {type, system, ...rest} = srdItem(name);
  return {...rest, id: name, uuid: `Item.${name}`, name, type, actor, flags: {}, system: {active: true, modifiers: [], ruleElements: [], ...system},
    toObject: () => structuredClone({system})};
};
const sheetOf = item => Object.assign(new WildPathItemSheet(), {item, isEditable: true, tabGroups: {}});
const tabs = sheet => sheet._getTabsConfig("sheet").tabs.map(({id}) => id);

test("a player's item sheet has only its description; the GM keeps the Builder", () => {
  const sheet = sheetOf(itemOf("fireball-"));
  assert.deepEqual(tabs(sheet), ["description"]);
  assert.equal(sheet._getTabsConfig("sheet").initial, "description");
  assert.deepEqual(Object.keys(sheet._configureRenderParts({})), ["header", "tabs", "description"]);
  game.user.isGM = true;
  try {
    assert.deepEqual(tabs(sheet), ["builder", "rules", "test", "advanced", "description"]);
    assert.equal(sheet._getTabsConfig("sheet").initial, "builder");
  } finally { game.user.isGM = false; }
});

test("above the text a player reads what the Action does: as written in a compendium, with its creature's numbers on a sheet", async () => {
  const facts = async item => Object.fromEntries((await sheetOf(item)._prepareContext({})).facts.map(({label, text}) => [label, text]));
  assert.deepEqual(await facts(itemOf("fireball-")), {Spends: "Action", Range: "150 ft.", Area: "20 ft. radius", Damage: "8~48 Fire (8d6)", Save: "Agility"});
  assert.equal((await facts(itemOf("fire-bolt-"))).Damage, "1d10 Fire", "a table by level as its first row");
  assert.deepEqual([(await facts(itemOf("cure-wounds-"))).Healing, (await facts(itemOf("second-wind-"))).Healing],
    ["2d8 + spellcasting modifier", "1d10 + Fighter level"], "in no one's hands, its terms are named");
  const system = {abilities: {might: {value: 16}}, resources: {action: {value: 0, max: 1}}, defenses: {}, pools: []};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "pia", uuid: "Actor.pia", effects: [], statuses: new Set(), flags: {},
    items: [], system, allApplicableEffects: () => [], toObject: () => structuredClone({system})});
  const sword = itemOf("longsword-", actor);
  actor.items.push(sword);
  const held = await facts(sword);
  assert.deepEqual([held.Spends, held["To hit"], held.Damage], ["Action", "+5", "4~11 Slashing (1d8 + 3)"], "its Action spent, it still says what it costs");
  assert.ok(itemActionLines(sword, {costs: false}).every(([label]) => label !== "Spends"), "a row of the actor sheet leaves the cost out");
  sword._source = {system: {identified: false, unidentified: {name: "Old sword"}}};
  sword.system.identified = false;
  assert.deepEqual((await sheetOf(sword)._prepareContext({})).facts, [], "not of an unidentified one");
  assert.match(readFileSync("templates/item/description.hbs", "utf8"), /\{\{#each facts/u);
  assert.match(readFileSync("templates/actor/actor-sheet.hbs", "utf8"), /\{\{#each item\.facts as \|fact\|\}\}/u);
});

test("the actor sheet says no numbers of an unidentified weapon to its player", async () => {
  const system = {abilities: {might: {value: 16}}, resources: {action: {value: 1, max: 1}}, defenses: {}, pools: []};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "pia", uuid: "Actor.pia", effects: [], statuses: new Set(), flags: {},
    items: [], system, allApplicableEffects: () => [], toObject: () => structuredClone({system})});
  const sword = itemOf("longsword-", actor);
  actor.items.push(sword);
  sword._source = {system: {identified: false, unidentified: {name: "Old sword"}}};
  assert.deepEqual(itemActionLines(sword, {costs: false}), []);
  game.user.isGM = true;
  try { assert.ok(itemActionLines(sword, {costs: false}).length, "the GM sees them"); }
  finally { game.user.isGM = false; }
});

test("a player reads what their class is; its fields are the GM's", async () => {
  const {name, type, system, ...rest} = packed("srd-classes", "cleric-");
  const item = {...rest, id: "c", uuid: "Item.c", name, type, actor: null, flags: {}, system: {modifiers: [], ruleElements: [], ...system, levels: 5,
    // The schema's defaults, which the pack leaves out.
    spellcasting: {prepared: [], cantrips: [], spellbook: [], ...system.spellcasting}}, toObject() { return {system: structuredClone(this.system)}; }};
  const facts = async () => (await sheetOf(item)._prepareContext({})).ownFacts;
  assert.deepEqual(await facts(), [{label: "Levels", text: 5}, {label: "Hit Die", text: "d8"}, {label: "Spellcasting", text: "Full caster"},
    {label: "Spellcasting ability", text: "Wits"}]);
  game.user.isGM = true;
  try { assert.deepEqual(await facts(), []); } finally { game.user.isGM = false; }
});

test("a player reads what their gear and Bastion facility are; an unidentified object keeps its price to itself", async () => {
  const facts = async item => Object.fromEntries((await sheetOf(item)._prepareContext({})).ownFacts.map(({label, text}) => [label, text]));
  const mail = itemOf("chain-mail-");
  assert.deepEqual(await facts(mail), {"Weight (lb.)": 55, "Price (GP)": 75, Armor: "Heavy armor"});
  mail._source = {system: {identified: false, unidentified: {name: "Old mail"}}};
  assert.equal("Price (GP)" in (await facts(mail)), false);
  const study = {...itemOf("chain-mail-"), type: "facility", system: {modifiers: [], ruleElements: [], kind: "special", level: 5, size: "roomy", hirelings: 1, order: "craft"}};
  assert.deepEqual(await facts(study), {Kind: "Special facility", "Character level": 5, Space: "Roomy", Hirelings: 1, "Its order": "Craft"});
});

test("the GM sets a facility's space on its sheet, one of the three the map and the costs know", async () => {
  const study = {...itemOf("chain-mail-"), type: "facility", system: {modifiers: [], ruleElements: [], kind: "special", level: 5, size: "cramped", order: ""}};
  const {facilitySpaces} = await sheetOf(study)._prepareContext({});
  assert.deepEqual(Object.entries(facilitySpaces).map(([space, key]) => [space, game.i18n.localize(key)]), [["cramped", "Cramped"], ["roomy", "Roomy"], ["vast", "Vast"]]);
  assert.match(readFileSync("templates/item/header.hbs", "utf8"), /<select name="system\.size">\{\{selectOptions facilitySpaces selected=system\.size/u);
});

test("a sheet drawn again takes the title its item's shown name now makes", () => {
  const base = Object.getPrototypeOf(Object.getPrototypeOf(WildPathItemSheet.prototype));
  base._configureRenderOptions = () => {};
  const sheet = Object.assign(sheetOf(itemOf("longsword-")), {hasFrame: true, title: "Action: Longsword"});
  const options = {window: {icon: "x"}};
  sheet._configureRenderOptions(options);
  assert.deepEqual(options.window, {icon: "x", title: "Action: Longsword"});
});

test("a class sheet names what each level gives once, in words", async () => {
  const {name, type, system, ...rest} = packed("srd-classes", "fighter-");
  const item = {...rest, id: "f", uuid: "Item.f", name, type, actor: null, flags: {}, system: {modifiers: [], ruleElements: [], ...system}, toObject: () => structuredClone({system})};
  const {levels} = (await sheetOf(item)._prepareContext({})).progression;
  assert.match(levels[0].entries, /^Class Features, Saving Throw Proficiencies, Skill Proficiencies, .*, Starting equipment$/u);
  assert.equal(levels[0].entries.split("Armor Training").length, 2);
  assert.match(levels[2].entries, /^Subclass, Fighting Style$/u);
});
