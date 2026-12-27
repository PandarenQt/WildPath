import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertItem, magicalSaveRules, textOnSave} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// Gap cluster p-success-none (Circle of Power): an aura's ward whose creatures save against magic with Advantage and take
// no damage on a success where a success halves it, a failure still taking it all. Synthetic documents in dnd5e's shape;
// the wording is this project's own, shaped as the book row.
const MAGIC = {tagsAny: ["magical"]};
const advantage = base => ({schemaVersion: 1, id: `${base}-magic-saves`, type: "RollMode", predicate: MAGIC,
  data: {domains: ["save"], mode: "advantage"}});
const none = (base, domain="save", predicate=MAGIC) => ({schemaVersion: 1, id: `${base}-none-on-success`, type: "RollOutcome",
  ...(predicate ? {predicate} : {}), data: {domains: [domain], outcome: "none-on-success"}});
const WARD = "Each ally in the Emanation, you included, has Advantage on saving throws against spells and other magical effects."
  + " When such a creature makes a saving throw against a spell or magical effect that lets it take only half damage on a success,"
  + " it instead takes no damage if it succeeds on the save.";

test("magicalSaveRules: Advantage on saves against magic, and none on a success where a success halves", () => {
  assertReads(text => magicalSaveRules(text, "ward"), {none: [], reads: [
    {name: "2024 shape", text: WARD, expected: [advantage("ward"), none("ward")]},
    {name: "2014 shape", text: "Until the spell ends, each friendly creature in the area has advantage on saving throws against spells and"
      + " other magical effects. Also, when an affected creature makes a saving throw against a spell or magical effect that allows it"
      + " to make a saving throw to take only half damage, it instead takes no damage if it succeeds on the saving throw.",
    expected: [advantage("ward"), none("ward")]},
    {name: "one ability, any source", text: "When you make a Dexterity saving throw to take only half damage, you instead take no damage if"
      + " you succeed.", expected: [none("ward", "save.agility", null)]},
    {name: "the Advantage alone", text: "You have Advantage on saving throws against spells and other magical effects.",
      expected: [advantage("ward")]}
  ], misses: [
    {name: "Evasion halves a failure too", text: "When you make a Dexterity saving throw to take only half damage, you instead take no"
      + " damage if you succeed on the saving throw and only half damage if you fail."},
    {name: "Disadvantage", text: "It has Disadvantage on saving throws against spells and other magical effects."},
    {name: "no half-damage save", text: "The creature takes no damage if it succeeds on a Constitution saving throw."}
  ]});
});

const BOOK = {license: "", rules: "2024", book: ""};
const circle = text => convertItem({_id: "testWardCircle00", name: "Ward Circle", type: "spell", img: "icons/svg/aura.svg",
  effects: [{_id: "effWardCircle000", name: "Circle's Ward", type: "base", transfer: false, changes: [], statuses: [],
    duration: {seconds: 600}}],
  system: {source: BOOK, identifier: "ward-circle", level: 5, school: "abj", properties: ["vocal", "concentration"],
    preparation: {mode: "prepared"}, activation: {type: "action", condition: ""}, duration: {value: "10", units: "minute"},
    range: {units: "self"}, target: {affects: {type: "ally"}, template: {type: "radius", size: "30", units: "ft"}},
    description: {value: `<p>${text}</p>`},
    activities: {u: {_id: "actWardCircle000", type: "utility", name: "", sort: 0, activation: {type: "action", override: false, condition: ""},
      range: {units: "self", override: false}, target: {override: false, prompt: true, template: {type: "radius", size: "30", units: "ft"},
        affects: {type: "ally"}}, effects: [{_id: "effWardCircle000"}], consumption: {targets: [], spellSlot: true},
      duration: {units: "minute", value: "10", override: false}}}}}, {licensed: () => true});

test("converted: the ward's marker takes both rules from its spell's words, and no longer leaves them by hand", () => {
  const {items, notes} = circle(WARD);
  const {definition} = items[0].system;
  const [ward] = definition.effects;
  assert.deepEqual(ward.ruleElements, [advantage("ward-circle"), none("ward-circle")]);
  assert.ok(!notes.some(note => note.includes("Circle's Ward")), notes.join("; "));
  assert.deepEqual(validateActionDefinition(definition).errors, []);

  const plain = circle("Each ally in the Emanation glows faintly.");
  assert.deepEqual(plain.items[0].system.definition.effects[0].ruleElements, [], "without the words, a marker");
  assert.ok(plain.notes.some(note => note === "effect: \"Circle's Ward\" marks its creature only; its rules are by hand"));
});

test("textOnSave: dnd5e's half on a success is none where only a failure takes the damage", () => {
  assertReads(text => ((textOnSave(text, "half") === "none") ? "none" : null), {reads: [
    {name: "or take", text: "The target must succeed on a Constitution saving throw or take 3d8 Necrotic damage. It repeats the saving throw later.", expected: "none"},
    {name: "a DC in brackets", text: "The target must succeed on a Dexterity saving throw (DC 8 plus your Dexterity modifier) or take 2d8 Radiant damage.", expected: "none"},
    {name: "struck", text: "Each creature must succeed on a DC 13 Dexterity saving throw or be struck by [[/r 1d3]] darts, taking 3 (1d6) Poison damage per dart.", expected: "none"},
    {name: "on a failed save", text: "Each creature makes a Strength saving throw. On a failed save, it takes 3d6 Bludgeoning damage, and it is held.", expected: "none"},
    {name: "you take", text: "Make a DC 15 Intelligence saving throw. On a failed save, you take 6d6 Psychic damage.", expected: "none"},
    {name: "a stat block", text: "Constitution Saving Throw: DC 12, one creature. Failure: 5 (2d4) Poison damage, and the target is held.", expected: "none"},
    {name: "a stat block's enriched dice", text: "Charisma Saving Throw: DC 17, one creature. Failure: [[/damage average]] damage. Failure or Success: It rests.", expected: "none"}
  ], misses: [
    {name: "half as much", text: "On a failed save, it takes 3d6 Cold damage or half as much damage on a successful one."},
    {name: "halved", text: "The target must succeed on a Dexterity saving throw or take 3d6 Fire damage. A success halves the damage."},
    {name: "a success dnd5e looks up", text: "Dexterity Saving Throw: DC 14, each creature in a Line. Failure: [[/damage average]] damage. Success: [[lookup @damage.onSave capitalize activity=a]] damage."},
    {name: "a table's rows", text: "Each creature makes a Dexterity saving throw. For each target, roll 1d8, consulting the Test Rays table."},
    {name: "a table beside it", text: "On a failed save, it takes 3d6 Fire damage as the table shows."},
    {name: "no failure's damage", text: "Dexterity Saving Throw: DC 14, one creature. Success: It takes 2d6 Fire damage."}
  ]});
  assert.equal(textOnSave("A creature makes a saving throw. Success: Half damage.", "none"), "half", "and the other way round, as before");
});

const committed = name => JSON.parse(readFileSync(new URL(`../packs/_source/${name}.json`, import.meta.url), "utf8"));
const successOf = definition => (definition.damage ?? []).map(part => part.saveOutcomePolicy?.success);

test("the committed SRD: Black Tentacles, Contagion and Holy Water deal nothing on a success, and Prismatic Spray still half", () => {
  const tentacles = committed("srd-items/black-tentacles-phbsplEvardsBlac").system.definition;
  assert.deepEqual([successOf(tentacles), successOf(tentacles.area.persistence.triggers[0].action)], [["none"], ["none"]]);
  assert.deepEqual(successOf(committed("srd-items/contagion-phbsplContagion0").system.definition), ["none"]);
  assert.deepEqual(successOf(committed("srd-items/holy-water-nshr9PBVyB03T7wB").system.definition), ["none"]);
  const spray = JSON.stringify(committed("srd-items/prismatic-spray-cast-phbsplPrismaticS").system.definition);
  assert.ok(spray.includes('"success":"half"') && !spray.includes('"success":"none"'));
});

test("the committed SRD: Ensnaring Strike deals its damage at its creature's turns alone, not at the hit too", () => {
  const {definition} = committed("srd-items/ensnaring-strike-save-phbsplEnsnaringS").system;
  assert.equal(definition.damage, undefined);
  assert.equal(definition.effects.find(effect => effect.slug === "ensnaring-strike-turn-damage").ruleElements[0].data.event, "turn.started");
});
