import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, formulaExpression, scaleTables} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis G2 read-scale: roll-data spellings and scale shapes the formula reader missed. Synthetic documents in
// dnd5e's shape; all wording is our own.
const LEGACY = {license: "", rules: "2014", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0").slice(0, 16), type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const doc = (type, name, text, activities={}, system={}) => ({_id: `t${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type,
  img: "icons/svg/item-bag.svg", effects: [], system: {source: LEGACY, identifier: name.toLowerCase().replace(/\W+/g, "-"),
    description: {value: `<p>${text}</p>`}, properties: [], activities, ...system}});
const actionsOf = result => result.items.filter(item => item.type === "action");

test("the spellcasting modifier, an ability's save DC and a class's levels read in their other spellings", () => {
  assertReads(formula => formulaExpression(formula), {
    reads: [
      {name: "spellcasting modifier", text: "@attributes.spell.mod", expected: {type: "spellcasting-modifier"}},
      {name: "a spell's bonus", text: "1d8 + @attributes.spell.mod", expected: {type: "add", terms: [{type: "dice", number: 1, faces: 8},
        {type: "spellcasting-modifier"}]}},
      {name: "older class levels", text: "1d10 + @classes.warrior.system.levels", expected: {type: "add", terms: [
        {type: "dice", number: 1, faces: 10}, {type: "class-level", class: "warrior"}]}},
      {name: "current class levels", text: "@classes.warrior.levels", expected: {type: "class-level", class: "warrior"}}
    ],
    misses: [
      {text: "@attributes.spell.level"},
      {text: "@abilities.str.save"},
      {text: "@classes.warrior.system.hitDice"},
      {text: "@attributes.spell.modifier"},
      // A monk's Grapple/Shove DC: its own save Action would skip the common Grapple's size limit and escape DC.
      {name: "an ability's save DC", text: "max(@abilities.str.dc, @abilities.dex.dc)"}
    ]
  });
});

test("a string scale holding only numbers is a number scale; one holding words is not read", () => {
  const scale = values => scaleTables([{type: "subclass", name: "Tinkerer", system: {identifier: "tinkerer", classIdentifier: "artificer",
    advancement: {a: {type: "ScaleValue", title: "Brews", configuration: {identifier: "brews", type: "string",
      scale: Object.fromEntries(Object.entries(values).map(([level, value]) => [level, {value}]))}}}}}]);
  assertReads(text => {
    const scales = scale(JSON.parse(text));
    return scales["tinkerer.brews"] ? formulaExpression("@scale.tinkerer.brews", {scales}) : null;
  }, {
    reads: [{text: JSON.stringify({3: "1", 6: "2", 15: "3"}), expected: {type: "table", key: {type: "class-level", class: "artificer"},
      rows: {3: 1, 6: 2, 15: 3}}}],
    misses: [{text: JSON.stringify({3: "Large", 18: "Huge"})}, {name: "one word among numbers", text: JSON.stringify({3: "1", 9: "two"})},
      {name: "a blank row", text: JSON.stringify({3: "1", 9: ""})}]
  });
});

test("a spell's damage dice its cast level counts are its dice at its own level, growing by the same each level above", () => {
  const cast = (formula, level) => actionsOf(convertItem(doc("spell", "Glare Column", "A column of light flares.", {a: activity("save", {
    save: {ability: "con", dc: {calculation: "spellcasting", formula: ""}}, damage: {onSave: "half", parts: [{custom: {enabled: true, formula},
      number: null, denomination: null, bonus: "", types: ["radiant"], scaling: {mode: "", number: null, formula: ""}}]}})}, {level, school: "evo"}),
  {licensed: () => true}))[0].system.definition;
  const read = text => {
    const [formula, level] = text.split(" @ ");
    const definition = cast(formula, Number(level));
    const scaling = definition.configuration?.find(choice => choice.id === "spell-slot")?.effects?.filter(effect => effect.type === "scaleDamage");
    return definition.damage?.length ? [definition.damage[0].expression, scaling ?? []] : null;
  };
  assertReads(read, {
    reads: [
      {name: "one die a level", text: "(@item.level - 3)d10 @ 5", expected: [{type: "dice", number: 2, faces: 10}, [{type: "scaleDamage",
        levelChoiceId: "spell-slot", baseLevel: 5, componentIds: ["damage-1"], dice: {number: 1, faces: 10}}]]},
      {name: "two dice a level", text: "(2 * @item.level)d6 @ 4", expected: [{type: "dice", number: 8, faces: 6}, [{type: "scaleDamage",
        levelChoiceId: "spell-slot", baseLevel: 4, componentIds: ["damage-1"], dice: {number: 2, faces: 6}}]]},
      {name: "a 9th-level spell has no level above", text: "(@item.level)d6 @ 9", expected: [{type: "dice", number: 9, faces: 6}, []]}
    ],
    misses: [
      {name: "every other level", text: "(floor(@item.level - 1)/2)d8 @ 3"},
      {name: "no dice at its own level", text: "(@item.level - 3)d10 @ 3"},
      {name: "an unread term", text: "(@item.level)d6 + @abilities.str.value @ 3"}
    ]
  });
  assert.ok(convertItem(doc("spell", "Glare Column", "A column of light flares.", {a: activity("damage", {damage: {parts: [{custom:
    {enabled: true, formula: "(floor(@item.level - 1)/2)d8"}, number: null, denomination: null, bonus: "", types: ["cold"], scaling: {mode: ""}}]}})},
  {level: 3, school: "nec"}), {licensed: () => true}).notes.includes("damage 1: custom formula \"(floor(@item.level - 1)/2)d8\" not converted"),
  "uneven growth keeps its note");
});

test("a cantrip part with no dice at first is a weapon hit's rider, by hand, not a damage Action that never misses", () => {
  const cantrip = (number, bonus) => convertItem(doc("spell", "Leaping Spark", "After your weapon hits, a spark leaps to another creature.", {a: activity("damage", {
    target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, range: {units: "ft", value: "5", override: false},
    damage: {parts: [{custom: {enabled: false, formula: ""}, number, denomination: 8, bonus, types: ["fire"],
      scaling: {mode: "whole", number: 1, formula: ""}}]}})}, {level: 0, school: "evo"}), {licensed: () => true});
  const damageOf = result => actionsOf(result)[0].system.definition.damage?.[0]?.expression;
  for ( const bonus of ["@attributes.spell.mod", ""] ) {
    const result = cantrip(0, bonus);
    assert.equal(damageOf(result), undefined, `0d8 + "${bonus}" deals nothing by itself`);
    assert.ok(result.notes.some(note => note.startsWith("damage 1: a cantrip's damage after a weapon hit (0d8")), `0d8 + "${bonus}" notes it`);
  }
  assert.deepEqual(damageOf(cantrip(1, "")).rows[11], {type: "dice", number: 3, faces: 8}, "dice it starts with are multiplied as before");
});

test("a Grapple or Shove whose DC is the higher of two ability DCs stays by hand beside the common Grapple and Shove", () => {
  const result = convertItem(doc("weapon", "Open Hand", "You grab or shove a creature.", {a: activity("save", {name: "Grab or Shove",
    target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, range: {units: "ft", value: "5", override: false},
    save: {ability: ["str", "dex"], dc: {calculation: "", formula: "max(@abilities.str.dc, @abilities.dex.dc)"}}})}, {type: {value: "simpleM"}}),
  {licensed: () => true});
  assert.ok(!actionsOf(result).some(item => item.system.definition.save), "no save Action of its own");
  assert.ok(result.notes.includes("save: str/dex DC (max(@abilities.str.dc, @abilities.dex.dc)) not converted"));
});

test("a weapon's base damage leaves out its added @mod, which the engine joins, and a spellcasting attack keeps the spellcasting modifier", () => {
  const strike = (type, ability, {base, parts=[]}={}, system={}) => actionsOf(convertItem(doc(type, "Bare Fist", "You strike with your body.", {
    a: activity("attack", {attack: {ability, bonus: "", flat: false, type: {value: "melee", classification: "unarmed"}},
      range: {units: "ft", value: "5", override: false}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
      damage: {includeBase: Boolean(base), parts: parts.map(formula => ({custom: {enabled: true, formula}, types: ["bludgeoning"]}))}})},
  {...(base ? {damage: {base: {custom: {enabled: true, formula: base}, types: ["bludgeoning"]}}} : {}), ...system}),
  {licensed: () => true}))[0].system.definition;
  const mod = ability => ({type: "ability-modifier", ability});
  const prof = {type: "proficiency-bonus"};
  const fist = strike("weapon", "str", {base: "@mod + @prof"}, {type: {value: "simpleM"}});
  assert.equal(fist.attack.ability, "might");
  assert.equal(fist.damage[0].provenance, "weapon-base");
  // The engine adds the attack's ability modifier (might, as attack.ability) to a weapon-base component once.
  assert.deepEqual(fist.damage[0].expression, prof, "neither the spellcasting modifier nor Strength's counted a second time");
  assert.deepEqual(strike("weapon", "", {base: "@mod"}, {type: {value: "simpleM"}}).damage[0].expression, {type: "constant", value: 0},
    "a lone @mod is the modifier the engine adds");
  const dieBase = {number: 1, denomination: 6, bonus: "@mod", types: ["bludgeoning"]};
  const club = actionsOf(convertItem(doc("weapon", "Stick", "A plain stick.", {a: activity("attack", {attack: {ability: "str", bonus: "",
    flat: false, type: {value: "melee", classification: "weapon"}}, range: {units: "ft", value: "5", override: false},
  target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, damage: {includeBase: true, parts: []}})},
  {damage: {base: dieBase}, type: {value: "simpleM"}}), {licensed: () => true}))[0].system.definition;
  assert.deepEqual(club.damage[0].expression, {type: "dice", number: 1, faces: 6},"a bonus @mod left out too");
  assert.deepEqual(strike("weapon", "str", {base: "1d4 + @prof"}, {type: {value: "simpleM"}}).damage[0].expression,
    {type: "add", terms: [{type: "dice", number: 1, faces: 4}, prof]}, "a base without @mod unchanged");
  assert.deepEqual(strike("weapon", "spellcasting", {base: "@mod"}, {type: {value: "simpleM"}}).damage[0].expression,
    {type: "spellcasting-modifier"}, "a weapon attacking with the spellcasting ability keeps it");
  assert.deepEqual(strike("feat", "spellcasting", {parts: ["1d8 + @mod"]}).damage[0].expression,
    {type: "add", terms: [{type: "dice", number: 1, faces: 8}, {type: "spellcasting-modifier"}]}, "a spellcasting natural weapon keeps it");
  assert.deepEqual(strike("spell", "", {parts: ["1d10 + @mod"]}, {level: 1, school: "evo"}).damage[0].expression,
    {type: "add", terms: [{type: "dice", number: 1, faces: 10}, {type: "spellcasting-modifier"}]}, "a spell attack keeps it");
});
