import {test} from "node:test";
import assert from "node:assert/strict";
import {abilityFloorRule, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap cluster p-starry: Starry Form's constellation is a status of its own (STATUS_OPTIONS), so what each constellation
// gives works only in that constellation (Tasha's Chalice and Dragon, each its own document). Synthetic documents in
// dnd5e's shape; the wording is this project's own, shaped as the book rows.
const BOOK = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0"), type, sort: 0, activation: {type: "", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const feat = (name, identifier, text, activities, {subtype="", effects=[]}={}) => ({_id: id(name), name, type: "feat", img: "icons/svg/sun.svg",
  effects, system: {source: BOOK, identifier, type: {value: "class", subtype}, description: {value: `<p>${text}</p>`}, activities}});

const FORM = feat("Starry Form", "starry-form", "As a Bonus Action you spend a use of Wild Shape to glow with stars for 10 minutes, picking a constellation.",
  {a: activity("utility", {activation: {type: "bonus", override: false}, range: {units: "self", override: false},
    target: {override: false, template: {}, affects: {type: "self"}}, effects: [{_id: "effStarry0000000"}]})},
  {effects: [{_id: "effStarry0000000", name: "Starry Form", type: "base", transfer: false, changes: [], duration: {seconds: 600}, statuses: []}]});
const ARROW = (subtype) => feat("Archer", "archer", "A luminous arrow, as a Bonus Action, against one creature within 60 feet.",
  {a: activity("attack", {activation: {type: "bonus", override: false}, range: {value: "60", units: "ft", override: false},
    target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
    attack: {type: {value: "ranged", classification: "spell"}, ability: "", bonus: ""},
    damage: {parts: [{number: 1, denomination: 8, bonus: "@abilities.wis.mod", types: ["radiant"]}]}})}, {subtype});
const CUP_TEXT = "Whenever you cast a spell using a spell slot that restores Hit Points to a creature, you or another creature within 30 feet"
  + " of you can regain 1d8 plus your Wisdom modifier Hit Points.";
const CUP = (subtype, text=CUP_TEXT) => feat("Chalice", "chalice", text, {a: activity("heal", {range: {value: "30", units: "ft", override: false},
  target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
  healing: {number: 1, denomination: 8, bonus: "@abilities.wis.mod", types: ["healing"]}})}, {subtype});
const WISE = (subtype) => feat("Dragon", "dragon", "While it shines, when you make an Intelligence or a Wisdom check or a Constitution saving throw"
  + " to maintain concentration on a spell, you can treat a roll of 9 or lower on the d20 as a 10.",
{a: activity("utility", {range: {units: "self", override: false}, target: {override: false, template: {}, affects: {type: "self"}}})}, {subtype});

const floor = (domains, threshold=10) => ({schemaVersion: 1, id: "ability-floor", type: "RollOutcome", data: {domains, outcome: "minimum-natural", threshold}});

test("abilityFloorRule: a floor on the named abilities' checks and saves, and on a save to maintain concentration", () => {
  assertReads(abilityFloorRule, {reads: [
    {name: "checks and a concentration save", text: "When you make an Intelligence or a Wisdom check or a Constitution saving throw to maintain"
      + " concentration on a spell, you can treat a roll of 9 or lower on the d20 as a 10.", expected: floor(["check.intellect", "check.wits", "concentration"])},
    {name: "2024 capital Concentration, no spell", text: "When you make a Wisdom check or a Constitution saving throw to maintain Concentration,"
      + " you can treat a roll of 9 or lower on the d20 as a 10.", expected: floor(["check.wits", "concentration"])},
    {name: "one ability's save, another floor", text: "Whenever you make a Strength saving throw, you can treat a roll of 4 or lower on the d20"
      + " as a 5.", expected: floor(["save.might"], 5)}
  ], misses: [
    {name: "every check (d20FloorRules' kind)", text: "Whenever you make an ability check, you can treat a roll of 9 or lower on the d20 as a 10."},
    {name: "a roll treated as more than one above it", text: "When you make a Wisdom check, you can treat a roll of 9 or lower on the d20 as a 12."},
    {name: "qualified by proficiency", text: "Whenever you make an ability check that uses one of your skill proficiencies, you can treat a d20"
      + " roll of 9 or lower as a 10."}
  ]});
});

test("Starry Form asks its constellation, each adding its own status to the form's effect", () => {
  const {items} = convertItem(FORM);
  const [form] = items;
  assert.equal(validateActionDefinition(form.system.definition).ok, true);
  assert.equal(form.system.definition.effects[0].slug, "starry-form");
  const [choice] = form.system.definition.configuration;
  assert.deepEqual([choice.id, choice.type, choice.required, choice.defaultValue], ["constellation", "select-one", true, "archer"]);
  assert.deepEqual(choice.options.map(option => [option.value, option.effects]), ["archer", "chalice", "dragon"].map(option =>
    [option, [{type: "add-to-effect", effect: "starry-form", statuses: [`starry-form-${option}`]}]]));
});

test("a constellation's own documents work only in their constellation: the Archer's Action, the Chalice's heal, the Dragon's floor", () => {
  const [archer] = convertItem(ARROW("constellation")).items;
  assert.deepEqual([archer.type, archer.system.definition.requires], ["action", {hasCondition: "starry-form-archer"}]);
  assert.equal(validateActionDefinition(archer.system.definition).ok, true);

  const chalice = convertItem(CUP("constellation"));
  const [trigger] = chalice.items[0].system.ruleElements;
  assert.deepEqual([trigger.data.event, trigger.data.match, trigger.data.predicate, trigger.data.action.targetChoice],
    ["action.cast", {tagsAll: ["cast", "slot", "heals"]}, {hasCondition: "starry-form-chalice"}, {from: "creatures", range: 30, includeSelf: true}]);
  assert.equal(validateActionDefinition(trigger.data.action).ok, true);
  assert.deepEqual(chalice.notes, [], "no longer by hand");

  const dragon = convertItem(WISE("constellation"));
  assert.deepEqual(dragon.items[0].system.ruleElements, [{...floor(["check.intellect", "check.wits", "concentration"]),
    predicate: {hasCondition: "starry-form-dragon"}}]);
  assert.deepEqual(dragon.notes, []);
});

test("not a constellation: no gate; a cast that does not say it uses a slot is not the Chalice's", () => {
  assert.equal(convertItem(ARROW("")).items[0].system.definition.requires, undefined);
  const [open] = convertItem(CUP("")).items[0].system.ruleElements;
  assert.equal(open.data.predicate, undefined);
  const noSlot = convertItem(CUP("constellation", "Whenever you cast a spell that restores Hit Points to a creature, you or another creature"
    + " within 30 feet of you can regain 1d8 Hit Points."));
  assert.deepEqual(noSlot.items[0].system.ruleElements, []);
  assert.equal(convertItem(WISE("")).items[0].system.ruleElements[0].predicate, undefined);
});

test("a floor beside its document's Actions is a granting feature of its own, not a rule on the first Action", () => {
  // The 2024 layout: one Starry Form document, its form and Archer Actions beside a Dragon utility activity.
  const whole = feat("Starry Form", "starry-form", "As a Bonus Action you glow with stars, picking a constellation.", {
    a: {...FORM.system.activities.a, name: "Starry Form"},
    b: {...ARROW("").system.activities.a, _id: "actArcher0000000", name: "Archer"},
    c: {...WISE("").system.activities.a, _id: "actDragon0000000", name: "Dragon"}
  }, {effects: FORM.effects});
  const {items} = convertItem({...whole, system: {...whole.system, description: {value: `<p>${WISE("").system.description.value}</p>`}}});
  const actions = items.filter(item => item.type === "action");
  assert.ok(actions.length >= 2);
  assert.equal(actions.some(item => item.system.ruleElements.some(rule => rule.type === "RollOutcome")), false);
  const features = items.filter(item => item.type === "feature");
  assert.deepEqual(features.map(item => item.system.ruleElements), [[{...floor(["check.intellect", "check.wits", "concentration"]),
    predicate: {hasCondition: "starry-form-dragon"}}]]);
  assert.equal(new Set(items.map(item => item._id)).size, items.length);
});
