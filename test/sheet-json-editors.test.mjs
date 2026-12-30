import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {ADVANCEMENT_TYPES, advancementProblems, stepsForLevel} from "../module/helpers/level-up.mjs";
import {SPELLCASTING_PROGRESSIONS, preparedSpellLimit} from "../module/helpers/spellcasting.mjs";

const setProperty = (object, path, value) => { object[path] = value; };
/** The item sheet's class under the Foundry globals it reads, put back after the test. The module is cached, so its base class is the first call's. */
async function itemSheet(t, {economy={}, i18n={}, enrichHTML=async text => text, utils={}}={}) {
  const previous = {foundry: globalThis.foundry, game: globalThis.game, CONFIG: globalThis.CONFIG};
  t.after(() => void Object.assign(globalThis, previous));
  globalThis.CONFIG = {WILDPATH: {ABILITIES: {}, SKILLS: {}, CONDITIONS: {}, RESOURCES: {}, ACTION_COST_RESOURCES: [], MODIFIER_TYPES: {}, RESOURCE_RECOVERY: [], ...economy}};
  globalThis.game = {user: {isGM: true}, i18n: {format: key => key, localize: key => key, has: () => false, ...i18n}};
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base}, sheets: {ItemSheetV2: class {
    _processFormData(event, form, {object}) { return object; }
    async _processSubmitData() {}
    async _prepareContext() { return {}; }
  }}, ux: {TextEditor: {implementation: {enrichHTML}}}}, utils};
  return (await import("../module/applications/item-sheet.mjs")).default;
}

test("the sheets' RuleElement editors accept known types only, in a list", async t => {
  const previous = globalThis.foundry;
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base}, sheets: {ItemSheetV2: class {}}}};
  t.after(() => { globalThis.foundry = previous; });
  const {ruleProblems: ruleElementListErrors} = await import("../module/helpers/rule-guard.mjs");
  assert.deepEqual(ruleElementListErrors([{schemaVersion: 1, id: "ward", type: "Modifier", data: {domains: ["defense.ac"], value: 1}}]), []);
  assert.deepEqual(ruleElementListErrors([{type: "Nope"}]), ["1: Unknown RuleElement type: Nope"]);
  assert.equal(ruleElementListErrors([{id: "no-type"}]).length, 1);
  assert.deepEqual(ruleElementListErrors({type: "Modifier"}), ["RuleElements must be a list."]);
});

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const SYSTEM = {abilities: ["might", "agility", "fortitude", "intellect", "wits", "presence"],
  skills: [...read("module/config.mjs").matchAll(/^ {2}"?([\w-]+)"?: \{label: "WILDPATH\.SKILLS\./gmu)].map(match => match[1])};

test("what each level gives is checked for what the level-up dialog reads", () => {
  const keys = value => advancementProblems(value, SYSTEM).map(({key}) => key);
  const uuid = "Compendium.world.homebrew.Item.bloodPoints00000";
  assert.deepEqual(keys([{level: 1, type: "grant", items: [uuid, "Item.bloodPoints00000"]}, {level: 3, type: "subclass"}]), []);
  assert.deepEqual(keys({level: 1}), ["NotList"]);
  assert.deepEqual(keys(["grant"]), ["NotEntry"]);
  assert.deepEqual(keys([{}, {level: 1.5}, {level: -1}].map(entry => ({...entry, type: "subclass"}))), ["Level", "Level", "Level"]);
  assert.deepEqual(keys([{level: 1, type: "feature"}]), ["Type"]);
  assert.deepEqual(keys([{level: 1, type: "grant", items: uuid}, {level: 1, type: "choice", items: ["Blood Points"]}]), ["Items", "Items"]);
  // Shapes the dialog would stop at.
  assert.deepEqual(keys([{level: 1, type: "trait", choices: [{count: 1}]}, {level: 1, type: "equipment", options: [{coins: {gp: 5}}]}]), ["List", "List"]);
  const dialog = read("module/applications/level-up.mts");
  for ( const type of ADVANCEMENT_TYPES ) assert.ok(dialog.includes(`case "${type}":`), type);
  // Everything the converter writes passes, so opening an SRD class and editing it is never refused for what it had.
  const files = ["srd-items", "srd-classes"].flatMap(pack => readdirSync(new URL(`../packs/_source/${pack}/`, import.meta.url)).map(name => `${pack}/${name}`));
  for ( const file of files ) {
    const {advancement, ruleElements} = JSON.parse(read(`packs/_source/${file}`)).system ?? {};
    if ( advancement ) assert.deepEqual(advancementProblems(advancement, {...SYSTEM, ruleElements}), [], file);
  }
});

test("an entry the dialog could do nothing with, or never finish, is refused by name", () => {
  const problems = (entry, ruleElements) => advancementProblems([{level: 4, ...entry}], {...SYSTEM, ruleElements}).map(({key, data}) => [key, data.key ?? data.field].filter(Boolean).join(" "));
  const items = ["Compendium.world.homebrew.Item.bloodPoints00000"];
  const improvement = entry => problems({type: "improvement", ...entry});
  assert.deepEqual(improvement({points: 2, abilities: ["strength", "might"]}), ["Ability strength"]);
  assert.deepEqual(improvement({fixed: {dexterity: 2}}), ["Ability dexterity"]);
  assert.deepEqual(improvement({fixed: {might: "2"}}), ["List fixed"]);
  for ( const entry of [{}, {points: 2}, {points: -1, feat: true}, {points: 3, cap: 1, abilities: ["might", "wits"]}] ) {
    assert.deepEqual(improvement(entry), ["Needs.improvement"], JSON.stringify(entry));
  }
  for ( const entry of [{points: 2, feat: true}, {points: 2, abilities: ["might"]}, {fixed: {might: 4}, max: 25}] ) assert.deepEqual(improvement(entry), [], JSON.stringify(entry));
  assert.deepEqual(problems({type: "grant", item: items[0]}), ["Needs.grant"]);
  assert.deepEqual([{items}, {items, count: 0}, {count: 1}, {count: 1, pool: {}}].flatMap(entry => problems({type: "choice", ...entry})), Array(4).fill("Needs.choice"));
  assert.deepEqual([{items, count: 1}, {items, count: 0, replacement: true}, {count: 1, pool: {subtype: "metamagic"}}].flatMap(entry => problems({type: "choice", ...entry})), []);
  assert.deepEqual(problems({type: "choice", count: 1, pool: {spellLists: "wizard"}}), ["List pool.spellLists"]);
  for ( const type of ["trait", "size", "equipment", "cantrips", "spells"] ) assert.deepEqual(problems({type}), [`Needs.${type}`]);
  assert.deepEqual(problems({type: "trait", grants: ["stealth", "skills:Stealth", "saves:dexterity", "skills:*", "tools:lute"],
    choices: [{count: 1, pool: ["skill:arcana", "skills:*", "masteries:martial:*"]}]}),
  ["Trait stealth", "Trait skills:Stealth", "Trait saves:dexterity", "Trait skills:*", "Trait skill:arcana"]);
  // A kind of its own is a recorded choice its rules read.
  const storm = {type: "trait", choices: [{count: 1, pool: ["storm:fire", "storm:cold"]}]};
  assert.deepEqual(problems(storm), ["Trait storm:fire", "Trait storm:cold"]);
  assert.deepEqual(problems(storm, [{data: {damageTypes: ["{training:storm}"]}}]), []);
  const copy = JSON.parse(read("lang/en.json")).WILDPATH.ITEMSHEET.Advancement;
  for ( const type of ADVANCEMENT_TYPES.filter(type => type !== "subclass") ) assert.ok(copy.Needs[type], type);
});

test("the item sheet stores a valid advancement list, keeps an invalid one as a draft, and leaves an unchanged one alone", async t => {
  const WildPathItemSheet = await itemSheet(t, {utils: {setProperty}});
  const stored = [{level: 1, type: "subclass"}];
  const sheet = new WildPathItemSheet();
  sheet.item = {type: "class", name: "Blood Mage", system: {modifiers: [], advancement: stored}, toObject: () => ({system: {ruleElements: [], advancement: stored}})};
  let renders = 0;
  sheet.render = async () => { renders++; };
  const post = advancementJson => sheet._processFormData(null, null, {object: {wildpath: {advancementJson}}});
  assert.deepEqual(post(JSON.stringify(stored, null, 2)), {});
  assert.deepEqual(post("[{"), {});
  await sheet._processSubmitData();
  assert.deepEqual(post(JSON.stringify([{level: 1, type: "nope"}])), {});
  await sheet._processSubmitData();
  assert.equal(renders, 2);
  const next = [{level: 3, type: "subclass"}];
  assert.deepEqual(post(JSON.stringify(next)), {"system.advancement": next});
  await sheet._processSubmitData();
  assert.equal(renders, 2);
  // An emptied box is a draft too: still there, with its error.
  assert.deepEqual(post(""), {});
  const context = await sheet._prepareContext({});
  assert.equal(context.advancementJson, "");
  assert.equal(context.advancementErrors.length, 1);
  const [, shown] = read("templates/item/advanced.hbs").match(/\{\{#if (\w+)\}\}\s*<section[^>]*>(?:(?!<\/section>)[\s\S])*\{\{> jsonField field="advancement"/u);
  assert.ok(context[shown], `the box's section is shown by ${shown}`);
});

test("the Builder tab: a new Action opens with no error, and its creature's own pools are suggested and known", async t => {
  const {capitalize} = String.prototype;
  t.after(() => {
    if ( capitalize ) String.prototype.capitalize = capitalize;
    else delete String.prototype.capitalize;
  });
  // Foundry's own.
  String.prototype.capitalize = function() { return this.charAt(0).toUpperCase() + this.slice(1); };
  const WildPathItemSheet = await itemSheet(t, {economy: {ECONOMY_CAPABILITIES: {action: "action"}}, utils: {fromUuidSync: () => null},
    i18n: {format: (key, data) => `${key} ${data.pool ?? ""}`.trim(), has: () => false}});
  const item = (id, definition, ruleElements=[], actor=null) => ({id, type: "action", name: id, actor, flags: {}, system: {modifiers: [], definition, ruleElements},
    toObject: () => ({system: {definition, ruleElements}})});
  const pool = resourceId => ({schemaVersion: 1, id: resourceId, type: "GrantResource", data: {resourceId, maximum: 2}});
  const builder = async shown => {
    const sheet = new WildPathItemSheet();
    sheet.item = shown;
    return (await sheet._prepareContext({})).b;
  };
  assert.deepEqual((await builder(item("new", {id: "", costs: {}}))).issues, [], "its id is filled as it is first saved");
  const claw = {id: "claw", costs: {allOf: [{capability: "claws", amount: 1}, {capability: "tail", amount: 1}, {capability: "bite", amount: 1}]}};
  const actor = {items: [item("multiattack", {}, [pool("claws")]), item("ring", {}, [pool("ring.{item}")])], system: {pools: [{id: "tail"}]}};
  const owned = await builder(item("claw", claw, [], actor));
  assert.deepEqual(owned.issues.map(issue => [issue.level, issue.text]), [["warning", "WILDPATH.BUILDER.Section.costs: WILDPATH.BUILDER.Issue.UnknownPool bite"]]);
  assert.deepEqual(owned.capabilities.slice(0, 4), ["claws", "ring.ring", "tail", "action"]);
  const loose = await builder(item("claw", claw, [pool("claws")]));
  assert.deepEqual([loose.issues, loose.capabilities[0]], [[], "claws"], "in no creature's hands: its own pool, and no warning");

  // Its Test tab has that pool too.
  const tested = new WildPathItemSheet();
  tested.item = item("claw", {...claw, costs: {allOf: claw.costs.allOf.slice(0, 1)}}, [pool("claws")]);
  tested.render = async () => {};
  Object.assign(foundry.applications.ux, {FormDataExtended: class { object = {}; }});
  Object.assign(foundry.utils, {expandObject: () => ({wildpath: {}})});
  await WildPathItemSheet.DEFAULT_OPTIONS.actions.builderTest.call(tested);
  assert.equal((await tested._prepareContext({})).t.result.status, "ready-to-commit");
});

test("the reaction template says when it is offered, and an Action costing a reaction that nothing offers is pointed out", async t => {
  const {capitalize} = String.prototype;
  t.after(() => {
    if ( capitalize ) String.prototype.capitalize = capitalize;
    else delete String.prototype.capitalize;
  });
  String.prototype.capitalize = function() { return this.charAt(0).toUpperCase() + this.slice(1); };
  const WildPathItemSheet = await itemSheet(t, {economy: {ECONOMY_CAPABILITIES: {action: "action"}}, utils: {fromUuidSync: () => null}, i18n: {has: () => false}});
  globalThis.foundry.data = {operators: {ForcedReplacement: {create: value => value}}};
  const make = (ruleElements=[], {definition={}, items=null}={}) => {
    const system = {modifiers: [], definition, ruleElements, schema: {fields: {definition: {getInitialValue: () => ({})}}}};
    const item = {id: "ward", type: "action", name: "Ward", actor: items ? {items, system: {pools: []}} : null, flags: {}, system, toObject: () => ({system: structuredClone({definition, ruleElements})})};
    const sheet = Object.assign(new WildPathItemSheet(), {item, element: {querySelector: () => ({value: "reaction"})}});
    return {sheet, written: async () => {
      let update;
      item.update = async changes => { update = changes; };
      await WildPathItemSheet.DEFAULT_OPTIONS.actions.builderTemplate.call(sheet);
      return update.system;
    }};
  };
  const {definition, ruleElements} = await make().written();
  assert.deepEqual(ruleElements, [{schemaVersion: 1, id: "rule-1", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
    match: {phase: "interrupt", targetTokenId: "{self}"}}}]);
  assert.equal((await make(ruleElements).written()).ruleElements, undefined, "it has its moment already");

  const warnings = async made => (await made.sheet._prepareContext({})).b.issues.map(issue => [issue.level, issue.text]);
  const unoffered = [["warning", "WILDPATH.BUILDER.Section.costs: WILDPATH.BUILDER.Issue.ReactionNotOffered"]];
  assert.deepEqual(await warnings(make([], {definition})), unoffered);
  assert.deepEqual(await warnings(make(ruleElements, {definition})), []);
  const either = {...definition, costs: {anyOf: [[{capability: "reaction", amount: 1}], [{capability: "action", amount: 1}]]}};
  assert.deepEqual(await warnings(make([], {definition: either})), [], "or an Action");
  // Another Item of its creature may name it.
  const naming = actionId => [{system: {ruleElements: [{...ruleElements[0], data: {...ruleElements[0].data, reaction: {actionId}}}]}}];
  assert.deepEqual(await warnings(make([], {definition, items: naming(definition.id)})), []);
  assert.deepEqual(await warnings(make([], {definition, items: naming("action:other")})), unoffered);

  // A standing rule on an Action is pointed out; on a feature it works.
  const resistance = [{schemaVersion: 1, id: "rule-1", type: "GrantResistance", data: {damageTypes: ["fire"]}}];
  const {sheet} = make(resistance);
  const shown = await sheet._prepareContext({});
  assert.deepEqual([shown.rulesIssues, shown.rulesWarnings.length], [[], 1]);
  sheet.item.type = "feature";
  assert.deepEqual((await sheet._prepareContext({})).rulesWarnings, []);
  assert.match(read("templates/item/rules.hbs"), /\{\{#each rulesWarnings/u);
});

test("the GM writes what unidentified gear looks like; a player's sheet shows it and can't send it back as the real text", async t => {
  const WildPathItemSheet = await itemSheet(t, {enrichHTML: async text => `<p>${text}</p>`});
  const shown = async (isGM, {type="gear", identified=false}={}) => {
    globalThis.game = {user: {isGM}, i18n: {format: key => key, localize: key => key}};
    const system = {identified, unidentified: {name: "Plain Ring", description: "Tarnished."}, description: "Real.", modifiers: [], ruleElements: []};
    const {canDisguise, enrichedUnidentified, lookOnly} = await Object.assign(new WildPathItemSheet(), {item: {type, id: "x", name: "Ring", flags: {}, system,
      _source: {system}, toObject: () => ({system})}})._prepareContext({});
    return {canDisguise, enrichedUnidentified, lookOnly};
  };
  assert.deepEqual(await shown(true), {canDisguise: true, enrichedUnidentified: "<p>Tarnished.</p>", lookOnly: false});
  assert.deepEqual(await shown(false), {canDisguise: false, enrichedUnidentified: undefined, lookOnly: true});
  assert.equal((await shown(false, {identified: true})).lookOnly, false);
  assert.equal((await shown(true, {type: "feature"})).canDisguise, false);
  // A player's sheet of it has only its description: every other tab names it or says what it does.
  Object.assign(Object.getPrototypeOf(WildPathItemSheet.prototype), {_configureRenderParts: () => ({...WildPathItemSheet.PARTS}),
    _getTabsConfig: group => WildPathItemSheet.TABS[group]});
  for ( const [isGM, type, tabs] of [[false, "gear", ["description"]], [false, "action", ["description"]],
    [true, "action", ["builder", "rules", "test", "advanced", "description"]], [true, "gear", ["rules", "advanced", "description"]]] ) {
    globalThis.game = {user: {isGM}, i18n: {localize: key => key}};
    const sheet = Object.assign(new WildPathItemSheet(), {item: {type, name: "Ring", flags: {}, _source: {system: {identified: false}}}});
    const config = sheet._getTabsConfig("sheet");
    assert.deepEqual([config.tabs.map(tab => tab.id), config.initial], [tabs, tabs[0]]);
    assert.deepEqual(Object.keys(sheet._configureRenderParts({})), ["header", "tabs", ...tabs]);
  }
  const description = read("templates/item/description.hbs");
  assert.match(description, /\{\{#if canDisguise\}\}[^]*name="system\.unidentified\.description"[^]*\{\{\/if\}\}/u);
  assert.match(description, /name="system\.description"[^>]*\{\{disabled lookOnly\}\}/u);
  assert.match(read("templates/item/header.hbs"), /name="name"[^>]*\{\{disabled lookOnly\}\}/u);
});

test("a class's spell tables are typed as numbers by level: they give its limit and level-up steps, and a bad one stays with its error", async t => {
  const WildPathItemSheet = await itemSheet(t, {utils: {setProperty}});
  const made = (type, progression="full") => {
    const system = {identifier: "shaman", levels: 2, modifiers: [], advancement: [], spellcasting: {progression, ability: "wits", prepared: [], cantrips: [], spellbook: []}};
    return Object.assign(new WildPathItemSheet(), {render: async () => {}, item: {type, id: "x", name: "Shaman", system, toObject: () => ({system})}});
  };
  const sheet = made("class");
  const post = tables => sheet._processFormData(null, null, {object: {wildpath: {tables}}});
  assert.deepEqual(post({prepared: "", cantrips: "", spellbook: ""}), {}, "nothing typed, nothing changed");
  const typed = post({prepared: "4, 5,6", cantrips: "2, 3", spellbook: ""});
  assert.deepEqual(typed, {"system.spellcasting.prepared": [4, 5, 6], "system.spellcasting.cantrips": [2, 3]});
  Object.assign(sheet.item.system.spellcasting, {prepared: [4, 5, 6], cantrips: [2, 3]});
  assert.equal(preparedSpellLimit([sheet.item]), 5);
  assert.deepEqual(stepsForLevel(sheet.item, 2).map(({kind, entry}) => [kind, entry.count]), [["cantrips", 1], ["spells", 1]]);
  for ( const bad of ["4, five", "4,,5", "-1", "1.5", Array(21).fill(1).join(",")] ) assert.deepEqual(post({prepared: bad}), {}, bad);
  const shown = async of => (await of._prepareContext({})).progression.tables;
  post({prepared: "4, five"});
  assert.deepEqual((await shown(sheet)).map(({key, text, error}) => [key, text, error]), [["prepared", "4, five", "WILDPATH.ITEMSHEET.SpellTables.Invalid"],
    ["cantrips", "2, 3", null], ["spellbook", "", null]]);
  assert.deepEqual(post({prepared: ""}), {"system.spellcasting.prepared": []}, "emptied, the limit goes");
  assert.equal((await shown(sheet))[0].error, null);
  assert.deepEqual((await shown(made("subclass", "third"))).map(({key}) => key), ["prepared"], "all a subclass's casting reads");
  assert.deepEqual(await shown(made("class", "none")), []);
  assert.match(read("templates/item/header.hbs"), /name="wildpath\.tables\.\{\{table\.key\}\}"/u);
});

test("a class's sheet offers to undo its last recorded level, and not without a record or without permission", async t => {
  const WildPathItemSheet = await itemSheet(t, {utils: {setProperty}});
  const shown = async ({levelUps, editable=true}) => {
    const system = {identifier: "shaman", levels: 2, modifiers: [], advancement: [], spellcasting: {progression: "none"}};
    const item = {type: "class", id: "x", name: "Shaman", system, flags: {wildpath: {levelUps}}, toObject: () => ({system})};
    item.actor = {items: [item]};
    return (await Object.assign(new WildPathItemSheet(), {isEditable: editable, item})._prepareContext({})).undoLevel;
  };
  const levelUps = [{level: 2, order: 1}];
  assert.match(await shown({levelUps}), /WILDPATH\.LEVELUP\.Undo/u);
  assert.deepEqual([await shown({}), await shown({levelUps, editable: false}), await shown({levelUps: [{level: 1, order: 1}]})], [null, null, null]);
  assert.match(read("templates/item/header.hbs"), /\{\{#if undoLevel\}\}<button type="button" data-action="undoLevel">/u);
});

test("a subclass has the spellcasting choices a class has, a third caster among them", () => {
  const header = read("templates/item/header.hbs").replace(/\r\n/g, "\n");
  const casts = header.match(/\{\{#if progression\.casts\}\}[\s\S]*?\{\{\/if\}\}/)?.[0] ?? "";
  for ( const key of ["progression", "ability"] ) assert.ok(casts.includes(`name="system.spellcasting.${key}"`), key);
  const sheet = read("module/applications/item-sheet.mjs");
  assert.match(sheet, /casts: \["class", "subclass"\]/);
  const labels = JSON.parse(read("lang/en.json")).WILDPATH.ITEMSHEET.Progression;
  for ( const key of Object.values(SPELLCASTING_PROGRESSIONS) ) assert.ok(labels[key] && sheet.includes(`WILDPATH.ITEMSHEET.Progression.${key}`), key);
});

test("the GM's sheet writes an object's stages, recipe and harvest, only when changed, and empties them", async t => {
  const equals = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch { return false; } };
  const WildPathItemSheet = await itemSheet(t, {utils: {setProperty, equals}});
  globalThis.foundry.data = {operators: {ForcedReplacement: {create: value => ({replaced: value})}}};
  const system = {stages: [], recipe: null, harvest: null, ruleElements: [], modifiers: []};
  const sheet = Object.assign(new WildPathItemSheet(), {render: async () => {}, item: {type: "gear", id: "x", name: "Seed", system, toObject: () => ({system})}});
  const post = wildpath => sheet._processFormData(null, null, {object: {wildpath}});
  const recipe = {components: "2 Iron Bar\nFrost Gland", check: {skill: "", ability: "", tool: "", dc: null}, days: 3, cost: null, spoils: false};
  assert.deepEqual(post({stages: "Dormant, Awake,", recipe, harvest: {skill: "nature", ability: "", tool: "", dc: 12}}), {"system.stages": ["Dormant", "Awake"],
    "system.recipe": {replaced: {components: [{item: "Iron Bar", quantity: 2}, {item: "Frost Gland", quantity: 1}], days: 3}}, "system.harvest": {replaced: {skill: "nature", dc: 12}}});
  system.harvest = {skill: "nature", dc: 12};
  assert.deepEqual(post({harvest: {skill: "nature", ability: "", tool: "", dc: 12}}), {});
  assert.deepEqual(post({harvest: {skill: "", ability: "", tool: "", dc: 12}}), {"system.harvest": null});
});

test("a mistake set back to what is stored is gone from the sheet too", async t => {
  const WildPathItemSheet = await itemSheet(t, {utils: {setProperty}});
  let drawn = 0;
  const system = {ruleElements: [], modifiers: []};
  const sheet = Object.assign(new WildPathItemSheet(), {render: async () => { drawn++; await sheet._prepareContext({}); }, item: {type: "gear", id: "x", name: "Seed", system, toObject: () => ({system})}});
  const send = async ruleElementsJson => {
    const {system: changes, ...rest} = sheet._processFormData(null, null, {object: {wildpath: {ruleElementsJson}}});
    await sheet._processSubmitData(null, null, {system: changes, ...rest}, {});
    return drawn;
  };
  assert.equal(await send("[]"), 0, "nothing wrong, nothing changed");
  assert.equal(await send("["), 1);
  assert.equal(await send("[]"), 2);
  assert.equal(await send("[]"), 2, "once");
});
