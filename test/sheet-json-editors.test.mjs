import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {ADVANCEMENT_TYPES, advancementProblems} from "../module/helpers/level-up.mjs";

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

test("what each level gives is checked for what the level-up dialog reads", () => {
  const keys = value => advancementProblems(value).map(({key}) => key);
  const uuid = "Compendium.world.homebrew.Item.bloodPoints00000";
  assert.deepEqual(keys([{level: 1, type: "grant", items: [uuid, "Item.bloodPoints00000"]}, {level: 3, type: "subclass"}]), []);
  assert.deepEqual(keys({level: 1}), ["NotList"]);
  assert.deepEqual(keys(["grant"]), ["NotEntry"]);
  assert.deepEqual(keys([{type: "grant"}, {level: 1.5, type: "grant"}, {level: -1, type: "grant"}]), ["Level", "Level", "Level"]);
  assert.deepEqual(keys([{level: 1, type: "feature"}]), ["Type"]);
  assert.deepEqual(keys([{level: 1, type: "grant", items: uuid}, {level: 1, type: "choice", items: ["Blood Points"]}]), ["Items", "Items"]);
  // Shapes the dialog would stop at.
  assert.deepEqual(keys([{level: 1, type: "trait", choices: [{count: 1}]}, {level: 1, type: "equipment", options: [{coins: {gp: 5}}]}]), ["List", "List"]);
  const dialog = read("module/applications/level-up.mts");
  for ( const type of ADVANCEMENT_TYPES ) assert.ok(dialog.includes(`case "${type}":`), type);
  // Everything the converter writes passes, so opening an SRD class and editing it is never refused for what it had.
  for ( const file of readdirSync(new URL("../packs/_source/srd-items/", import.meta.url)) ) {
    const {advancement} = JSON.parse(read(`packs/_source/srd-items/${file}`)).system ?? {};
    if ( advancement ) assert.deepEqual(advancementProblems(advancement), [], file);
  }
});

test("the item sheet stores a valid advancement list, keeps an invalid one as a draft, and leaves an unchanged one alone", async t => {
  const previous = {foundry: globalThis.foundry, game: globalThis.game};
  t.after(() => void Object.assign(globalThis, previous));
  globalThis.game = {i18n: {format: key => key, localize: key => key}};
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base}, sheets: {ItemSheetV2: class {
    _processFormData(event, form, data) { return data; }
    async _processSubmitData() {}
  }}}, utils: {setProperty: (object, path, value) => { object[path] = value; }}};
  const {default: WildPathItemSheet} = await import("../module/applications/item-sheet.mjs");
  const stored = [{level: 1, type: "subclass"}];
  const sheet = new WildPathItemSheet();
  sheet.item = {type: "class", name: "Blood Mage", toObject: () => ({system: {ruleElements: [], advancement: stored}})};
  let renders = 0;
  sheet.render = async () => { renders++; };
  const post = advancementJson => sheet._processFormData(null, null, {wildpath: {advancementJson}});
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
});

test("a subclass has the spellcasting choices a class has, a third caster among them", () => {
  const header = read("templates/item/header.hbs").replace(/\r\n/g, "\n");
  const casts = header.match(/\{\{#if progression\.casts\}\}[\s\S]*?\{\{\/if\}\}/)?.[0] ?? "";
  for ( const key of ["progression", "ability"] ) assert.ok(casts.includes(`name="system.spellcasting.${key}"`), key);
  const sheet = read("module/applications/item-sheet.mjs");
  assert.match(sheet, /casts: \["class", "subclass"\]/);
  const labels = JSON.parse(read("lang/en.json")).WILDPATH.ITEMSHEET.Progression;
  for ( const key of ["none", "full", "half", "third", "pact"] ) assert.ok(labels[key] && sheet.includes(`WILDPATH.ITEMSHEET.Progression.${key}`), key);
});
