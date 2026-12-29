import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {dataModelStubs} from "./fixtures/data-model-stubs.mjs";

// Only the globals needed to import the real NPC model and its sheet; a schema field records what it holds.
globalThis.Actor = class {};
globalThis.foundry = {
  ...dataModelStubs,
  applications: {api: {HandlebarsApplicationMixin: Base => class extends Base {}, ApplicationV2: class {}, DialogV2: class {}},
    sheets: {ActorSheetV2: class { _processFormData(event, form, {object}) { return object; } }, ItemSheetV2: class {}}},
  utils: {isEmpty: value => Object.keys(value).length === 0}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathNPC} = await import("../module/data/actor/npc.mjs");
const {default: WildPathActorSheet} = await import("../module/applications/actor-sheet.mjs");
const {previewAction, sampleActorSystem} = await import("../module/helpers/action-preview.mjs");
const {actionCombatStatistics, attackAbility} = await import("../module/helpers/combat-statistics.mjs");

const wizard = {id: "wizard", level: 5, original: true, spellcasting: {progression: "full", ability: "wits"}};
/** A stored NPC of Challenge 5 with Intellect 16 and Wits 12. */
function source(spellcastingAbility, classes=[]) {
  const system = {...sampleActorSystem(), details: {threat: 5, type: "", subtype: "", spellcastingAbility}, classes};
  delete system.spellcasting;
  delete system.attributes;
  system.abilities.intellect.value = 16;
  system.abilities.wits.value = 12;
  return system;
}
function prepared(...data) {
  const system = Object.assign(new WildPathNPC(), source(...data), {parent: {type: "npc", items: [], effects: []}});
  system.prepareBaseData();
  system.prepareDerivedData();
  return system;
}

test("an NPC with no class casts with the ability its sheet names: a compendium Fireball's save and a spell attack", async () => {
  assert.equal(WildPathNPC.defineSchema().details.fields.spellcastingAbility.options.initial, "", "blank until picked");
  const {definition} = JSON.parse(readFileSync(new URL("../packs/_source/srd-items/fireball-phbsplFireball00.json", import.meta.url), "utf8")).system;
  const cast = async (...data) => (await previewAction(definition, {actorSystem: source(...data), d20: 1}));
  const save = result => result.saves[0]?.dc;
  assert.deepEqual((await cast("")).errors, ["MISSING_DC"]);
  assert.equal(save(await cast("intellect")), 14, "8 + 3 + 3");
  assert.equal(save(await cast("intellect", [wizard])), 12, "its class's Wits, not the NPC's own pick");

  assert.equal(prepared("").spellcasting.ability, null);
  assert.equal(prepared("intellect", [wizard]).spellcasting.ability, "wits");
  const actor = {system: prepared("intellect"), items: [], effects: []};
  assert.equal(attackAbility(actor, {type: "ranged", statistic: "spell"}), "intellect");
  assert.equal(actionCombatStatistics(actor, {attack: {type: "ranged", statistic: "spell"}, tags: ["spell"]}).attack.modifierTotal, 3, "its Intellect");
});

test("a cantrip's dice go by an NPC's Challenge Rating when it has no level, a fraction as 1", async () => {
  const damage = async (file, threat, options={}) => {
    const {definition} = JSON.parse(readFileSync(new URL(`../packs/_source/srd-items/${file}.json`, import.meta.url), "utf8")).system;
    const actorSystem = source("intellect");
    actorSystem.details.threat = threat;
    const result = await previewAction(definition, {actorSystem, ...options});
    assert.deepEqual(result.errors, []);
    return result.rolls.find(roll => roll.kind === "damage")?.formula;
  };
  assert.equal(await damage("sacred-flame-phbsplSacredFlam", 5, {d20: 1}), "2d8");
  assert.equal(await damage("ray-of-frost-phbsplRayofFrost", 5, {d20: 19}), "2d8");
  assert.equal(await damage("sacred-flame-phbsplSacredFlam", 0.5, {d20: 1}), "1d8");
  assert.equal(await damage("sacred-flame-phbsplSacredFlam", 11.5, {d20: 1}), "3d8");
});

test("the NPC sheet sets a creature type, a subtype in the lower case rules compare, and a spellcasting ability", () => {
  const sheet = Object.create(WildPathActorSheet.prototype);
  assert.deepEqual(sheet._processFormData(null, null, {object: {system: {details: {type: "undead", subtype: " Goblinoid "}}}}).system.details,
    {type: "undead", subtype: "goblinoid"});
  const template = readFileSync(new URL("../templates/actor/actor-sheet.hbs", import.meta.url), "utf8");
  for ( const key of ["type", "subtype", "spellcastingAbility"] ) assert.ok(template.includes(`name="system.details.${key}"`), key);
});

test("a character's sheet stores only an experience someone typed, never the least its level needs", () => {
  const sheet = Object.create(WildPathActorSheet.prototype);
  const post = (stored, xp) => {
    Object.defineProperty(sheet, "actor", {configurable: true, value: {type: "character", system: {details: {level: 5, xp: stored}}}});
    return sheet._processFormData(null, null, {object: {name: "Ana", system: {details: {xp}}}}).system.details;
  };
  assert.deepEqual(post(0, 6500), {}, "another field was edited: 0 stays stored");
  assert.deepEqual(post(9000, 9000), {});
  assert.deepEqual([post(0, 7000), post(9000, 6500)], [{xp: 7000}, {xp: 6500}]);
});

test("a rule that adds a creature type leaves its own, and one that replaces it changes the own", () => {
  const typesOf = (...rules) => {
    const system = Object.assign(new WildPathNPC(), source(""), {parent: {type: "npc", items: [], effects: [], getCreatureTypes: () => rules}});
    system.details = {...system.details, type: "humanoid", types: ["ooze"]};
    system.prepareBaseData();
    system.prepareDerivedData();
    return [system.details.type, system.details.types, system.details.subtypes];
  };
  const added = {creatureType: "undead", mode: "add"};
  assert.deepEqual(typesOf(), ["humanoid", undefined, undefined], "nothing kept from before");
  assert.deepEqual(typesOf(added, {...added, subtype: "elf"}), ["humanoid", ["undead"], ["elf"]]);
  assert.deepEqual(typesOf({creatureType: "beast"}, added), ["beast", ["undead"], undefined]);
});
