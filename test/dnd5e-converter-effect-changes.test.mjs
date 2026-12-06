import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, effectRules, unburdenedSpeed} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {WildPathModifier, WildPathStatistic} from "../module/helpers/modifiers.mjs";
import {WILDPATH} from "../module/config.mjs";

// Gap read-effectchange: dnd5e effect change keys the converter now reads. Synthetic effects in dnd5e's shape; the
// wording is our own.
const change = (key, value, type="upgrade") => ({key, value, type});
// A fixture's `text` is the effect: its changes, whether it is passive, and its document's words.
const read = ({changes, transfer=true, text=""}) => {
  const rules = effectRules({name: "Test", transfer, changes}, [], {text});
  return rules.length ? rules.map(({type, data}) => ({type, data})) : null;
};
const notesOf = ({changes, transfer=true, text=""}) => {
  const notes = [];
  effectRules({name: "Test", transfer, changes}, notes, {text});
  return notes;
};

test("effect changes: a walk upgrade, attunement, roll minimums, custom Telepathy and blank values read as parts", () => {
  assertReads(read, {reads: [
    {name: "walk upgrade", text: {changes: [change("system.attributes.movement.walk", 30)]},
      expected: [{type: "GrantMovement", data: {mode: "walk", distance: 30}}]},
    {name: "attunement add", text: {changes: [change("system.attributes.attunement.max", 1, "add")]},
      expected: [{type: "Modifier", data: {domains: ["attunement.max"], modifierType: "untyped", value: 1}}]},
    {name: "attunement upgrade", text: {changes: [change("system.attributes.attunement.max", "5")]},
      expected: [{type: "Modifier", data: {domains: ["attunement.max"], modifierType: "upgrade", value: 2}}]},
    {name: "roll minimums", text: {changes: [change("system.abilities.str.check.roll.min", 10),
      change("system.skills.ani.roll.min", "10"), change("system.abilities.wis.check.roll.min", 12, "override")]},
    expected: [{type: "RollOutcome", data: {domains: ["check.might", "check.animal-handling"], outcome: "minimum-natural", threshold: 10}},
      {type: "RollOutcome", data: {domains: ["check.wits"], outcome: "minimum-natural", threshold: 12}}]},
    {name: "custom Telepathy", text: {transfer: false, changes: [change("system.traits.languages.custom", "Telepathy 90 ft.", "custom")]},
      expected: [{type: "GrantLanguage", data: {language: "telepathy", range: 90}}]},
    {name: "blank values from the text, legacy fly key", text: {transfer: false,
      text: "The target sprouts wings, gaining a flying speed of 40 feet, and a +2 bonus to AC.",
      changes: [change("system.attributes.ac.bonus", "", "add"), change("system.attributes.fly", "", "add")]},
    expected: [{type: "Modifier", data: {domains: ["defense.ac"], modifierType: "untyped", value: 2}},
      {type: "GrantMovement", data: {mode: "fly", distance: 40}}]},
    {name: "2024 Fly Speed wording", text: {transfer: false, text: "You have a Fly Speed of 60 feet.",
      changes: [change("system.attributes.movement.fly", "")]},
    expected: [{type: "GrantMovement", data: {mode: "fly", distance: 60}}]}
  ], misses: [
    {name: "walk upgrade to nothing", text: {changes: [change("system.attributes.movement.walk", "")]}},
    {name: "attunement upgraded to the base", text: {changes: [change("system.attributes.attunement.max", 3)]}},
    {name: "a minimum of 1 or on an unknown skill", text: {changes: [change("system.skills.ani.roll.min", 1),
      change("system.skills.xyz.roll.min", 10), change("system.abilities.str.check.roll.min", 10, "add")]}},
    {name: "a custom language that is no Telepathy", text: {transfer: false, changes: [change("system.traits.languages.custom", "Gnomish", "custom")]}},
    {name: "blank values the text does not give", text: {transfer: false, text: "Your AC improves and you can fly.",
      changes: [change("system.attributes.ac.bonus", "", "add"), change("system.attributes.fly", "", "add")]}},
    {name: "a passive skill or tool proficiency (its Item's training)", text: {changes: [change("system.skills.acr.value", 1),
      change("system.tools.brewer", 1)]}}
  ]});
  // What is not read keeps its note; a proficiency's is dropped only where its Item's training is written (convertItem).
  assert.equal(notesOf({changes: [change("system.attributes.attunement.max", 3)]}).length, 1);
  assert.equal(notesOf({transfer: false, text: "Your AC improves.", changes: [change("system.attributes.ac.bonus", "", "add")]}).length, 1);
  assert.equal(notesOf({changes: [change("system.skills.acr.value", 1), change("system.tools.brewer", 1)]}).length, 2);
  // A walking grant still takes the `speed` penalties (carrying, Heavy Armor): a Speed the text keeps unreduced is noted.
  assert.deepEqual(notesOf({text: "Your Speed becomes 25 feet, and your Speed isn't reduced by heavy loads.",
    changes: [change("system.attributes.movement.walk", 25)]}), ["effect: \"Test\": \"Speed isn't reduced by heavy loads\" is by hand"]);
  assert.deepEqual(notesOf({text: "Your Speed becomes 25 feet.", changes: [change("system.attributes.movement.walk", 25)]}), []);
});

test("effect changes: a Speed its text keeps unreduced by its load or Heavy Armor (carrying.unburdened, armor.unhindered)", () => {
  assertReads(unburdenedSpeed, {reads: [
    {text: "Your Speed isn't reduced by you carrying weight in excess of your carrying capacity or wearing Heavy Armor.",
      expected: ["carrying.unburdened", "armor.unhindered"]},
    {text: "Your Speed is not reduced by wearing Heavy Armor.", expected: ["armor.unhindered"]},
    {text: "Your Speed can't be reduced by encumbrance.", expected: ["carrying.unburdened"]}
  ], misses: [
    {text: "Your Speed isn't reduced by heavy loads."},
    {text: "Your Speed isn't reduced by difficult terrain, and you can carry more."},
    {text: "You can carry twice as much and wear Heavy Armor."}
  ]});
  const text = "Your Speed becomes 25 feet, and your Speed isn't reduced by you carrying weight beyond your carrying capacity or wearing Heavy Armor.";
  const changes = [change("system.attributes.movement.walk", 25)];
  assert.deepEqual(read({text, changes}), [{type: "GrantMovement", data: {mode: "walk", distance: 25}},
    {type: "Modifier", data: {domains: ["carrying.unburdened", "armor.unhindered"], modifierType: "untyped", valueExpression: 1}}]);
  assert.deepEqual(notesOf({text, changes}), [], "no by-hand note once it is read");
});

test("effect changes: attunement upgrades keep only the highest, beside an added slot", () => {
  // Three upgrades (4, 5, 6 slots) and an added one: the sheet's limit is 3 + 3 + 1.
  const modifiers = [[4, "upgrade"], [5, "upgrade"], [6, "upgrade"], [1, "add"]].flatMap(([value, type], index) =>
    effectRules({name: `Test ${index}`, transfer: true, changes: [change("system.attributes.attunement.max", value, type)]}, []))
    .map(({id, data}) => new WildPathModifier({slug: id, label: id, type: data.modifierType, value: data.value}));
  assert.equal(new WildPathStatistic("attunement.max", modifiers).totalModifier, 4);
  // A registered type, so the rule editor's type select offers it instead of resaving it as a stacking "untyped".
  assert.ok(WILDPATH.MODIFIER_TYPES[effectRules({name: "Test", transfer: true, changes: [change("system.attributes.attunement.max", 5)]})[0].data.modifierType]);
});

const SOURCE = {license: "CC-BY-4.0", rules: "2024", book: ""};
const document = (name, type, changes, system={}) => ({_id: `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type,
  img: "icons/svg/item-bag.svg", effects: [{_id: "effect0000000001", name: `${name} Effect`, transfer: true, disabled: false,
    changes}], system: {source: SOURCE, identifier: name.toLowerCase().replace(/\W+/g, "-"), description: {value: `<p>${name}.</p>`},
    activities: {}, ...system}});

test("effect changes: a skill's or tool's raised proficiency is its Item's training", () => {
  const [feature] = convertItem(document("Every Skill", "feat", [change("system.skills.acr.value", 1), change("system.skills.arc.value", "2"),
    change("system.skills.ath.value", 0.5)], {type: {value: "feat"}})).items;
  assert.deepEqual(feature.flags.wildpath.training, ["skills:acrobatics", "expertise:arcana"]);
  // Half proficiency is not training, and keeps its note.
  assert.deepEqual(feature.flags.wildpath.conversion.notes, ["effect: \"Every Skill Effect\" change system.skills.ath.value (upgrade) not converted"]);
  const gear = convertItem(document("Brewing Axe", "equipment", [change("system.tools.brewer", 1), change("system.tools.mason.value", 1)],
    {type: {value: "wondrous"}, attunement: "required"})).items.find(item => item.type === "gear");
  assert.deepEqual(gear.flags.wildpath.training, ["tools:brewer", "tools:mason"]);
  assert.deepEqual(gear.flags.wildpath.conversion.notes, []);
  // A feature with an Action carries no training, so its passive proficiency keeps its note.
  const {items, notes} = convertItem(document("Quick Sneak", "feat", [change("system.skills.ste.value", 1), change("system.tools.thief", 1)],
    {type: {value: "feat"}, activities: {use: {_id: "use", type: "utility", activation: {type: "bonus"}}}}));
  assert.equal(items.some(item => item.flags.wildpath.training), false);
  for ( const key of ["system.skills.ste.value", "system.tools.thief"] ) {
    assert.ok(notes.includes(`effect: "Quick Sneak Effect" change ${key} (upgrade) not converted`), key);
  }
});

test("effect changes: an extra cantrip's scale named without .value is its cantrip choice, not a note", () => {
  const convert = key => convertItem(document("Primal Order Magician", "feat", [change(key, 1, "add")], {type: {value: "class"}})).items[0];
  for ( const key of ["system.scale.druid.cantrips-known", "system.scale.druid.cantrips-known.value"] ) {
    assert.deepEqual(convert(key).flags.wildpath.conversion.notes, [], key);
  }
  // Another scale keeps its note.
  assert.equal(convert("system.scale.druid.wild-shape-uses").flags.wildpath.conversion.notes.length, 1);
});
