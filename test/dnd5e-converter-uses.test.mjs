import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {convertActor, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// Wave E C10 (use-action-within, the converter): an Action using another, read from wording. Synthetic documents in dnd5e
// 6.x's shape (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "action", override: false, condition: ""},
  range: {override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: {targets: [], spellSlot: true}, duration: {units: "inst", override: false}, ...data});
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);

const TRUE_STRIKE = "<p>Guided by a flash of magical insight, you make one attack with the weapon used in the spell's casting. The attack"
  + " uses your spellcasting ability for the attack and damage rolls instead of using Strength or Dexterity. If the attack deals damage,"
  + " it can be Radiant damage or the weapon's normal damage type (your choice).</p>";
const LEVELS = "(floor((@details.level + 1) / 6))d6";
// Its enchantment of a melee weapon (dnd5e's own changes) and of a ranged one, each carrying its "Spellcasting Attack".
const strikeEffect = (_id, damage) => ({_id, name: "True Strike", type: "enchantment", transfer: false, statuses: [], description: "",
  duration: {value: 1, units: "turns"}, system: {changes: [{key: "system.damage.base.types", value: "radiant", type: "add"},
    {key: "name", value: "{} (True Strike)", type: "override"}, damage,
    {key: "activities[attack].attack.ability", value: "spellcasting", type: "override"}]}});
const strikeAttack = (_id, kind) => activity(_id, "attack", {name: "Spellcasting Attack",
  attack: {ability: "spellcasting", type: {value: kind, classification: "weapon"}, flat: false, bonus: ""},
  damage: {includeBase: true, parts: [], critical: {bonus: ""}}});
const trueStrike = (text=TRUE_STRIKE, materials="a weapon with which you have proficiency and that is worth 1+ CP") => convertItem({
  _id: id("True Strike"), name: "True Strike", type: "spell", img: "icons/svg/item-bag.svg",
  effects: [strikeEffect("effmelee00000000", {key: "system.damage.parts", value: [[LEVELS, "radiant"]], type: "add"}),
    strikeEffect("effranged0000000", {key: "system.damage.base.bonus", value: `${LEVELS}[radiant]`, type: "add"})],
  system: {source: SRD, identifier: "true-strike", description: {value: text}, level: 0, school: "div", properties: ["somatic", "material"],
    materials: {value: materials}, preparation: {mode: "prepared"}, activation: {type: "action"}, duration: {units: "inst"},
    range: {units: "self"}, target: {affects: {}}, activities: {
      e: activity("actenchant000000", "enchant", {name: "Enchant Weapon", restrictions: {type: "weapon", allowMagical: true},
        effects: [{_id: "effmelee00000000", riders: {activity: ["actmelee00000000"]}}, {_id: "effranged0000000", riders: {activity: ["actranged0000000"]}}]}),
      m: strikeAttack("actmelee00000000", "melee"), r: strikeAttack("actranged0000000", "ranged")}}});

test("True Strike's enchantment is one attack with a weapon picked as it is cast (uses), its rider attacks folded in", () => {
  const result = trueStrike();
  assert.deepEqual(result.items.map(item => item.name), ["True Strike"], "the two Spellcasting Attacks are no Actions of their own");
  const definition = result.items[0].system.definition;
  valid(definition);
  assert.deepEqual(definition.targeting, {type: "none"});
  assert.deepEqual(definition.configuration, [{id: "weapon", type: "select-one", label: "Weapon", required: true, options: [],
    optionsFrom: {type: "weapons", each: "attack", proficient: true}, effects: [{type: "bindChoice"}]}]);
  const [use] = definition.uses;
  assert.deepEqual([use.action, use.target, use.with.attack], ["{{weapon}}", "pick", {ability: "spellcasting"}]);
  // Its extra Radiant from level 5 (1d6), 11 and 17, none below: its table's default.
  assert.deepEqual(use.with.damage, [{id: "true-strike-1", damageType: "radiant", expression: {type: "table", key: {type: "character-level"},
    default: {type: "constant", value: 0}, rows: {5: {type: "dice", number: 1, faces: 6}, 11: {type: "dice", number: 2, faces: 6},
      17: {type: "dice", number: 3, faces: 6}}}}]);
  // The weapon's type or Radiant, answered as the attack runs.
  assert.deepEqual(use.with.configuration[0].options.map(option => [option.value, option.effects ?? []]),
    [["weapon", []], ["radiant", [{type: "replace-damage-type", damageType: "radiant"}]]]);
  assert.deepEqual(result.notes, []);
  // A material any weapon serves leaves out none it lacks proficiency with.
  assert.equal(trueStrike(TRUE_STRIKE, "a weapon worth 1+ CP").items[0].system.definition.configuration[0].optionsFrom.proficient, undefined);
});

test("a weapon use whose text says more than `with` reads keeps a by-hand note", () => {
  const rider = TRUE_STRIKE.replace("</p>", " If the target willingly moves 5 feet or more before then, it takes 1d8 Thunder damage.</p>");
  const result = trueStrike(rider);
  assert.ok(result.items[0].system.definition.uses, "still the weapon use");
  assert.ok(result.items[0].flags.wildpath.conversion.notes.includes("uses: the rest of its text is by hand"));
});

test("an enchantment its text does not make one attack stays as it was, its rider attacks Actions of their own", () => {
  const result = trueStrike("<p>The weapon used in the spell's casting glows until the start of your next turn.</p>");
  assert.equal(result.items.length, 3);
  assert.equal(result.items.some(item => item.system.definition.uses), false);
});

// A stat block holding its Items (convertActor gives them its creature: its save DCs).
const piece = (name, text, activities) => ({_id: id(name), name, type: "feat", img: "icons/svg/item-bag.svg", effects: [],
  system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), description: {value: text}, activities, type: {value: "monster"}}});
const ANTENNAE = piece("Antennae", "<p>The rust monster targets one nonmagical metal object—armor or a weapon—worn or carried by a creature"
  + " within 5 feet of itself.</p>", {a: activity("actantennae00000", "save", {range: {override: false, units: "ft", value: "5"},
  target: {override: false, prompt: true, template: {}, affects: {type: "object", count: "1"}},
  save: {ability: ["dex"], dc: {calculation: "", formula: "8 + @mod + @prof"}}, damage: {parts: [], onSave: "none"}})});
const reflexive = response => piece("Reflexive Antennae", `<p class="feature"><em>Trigger:</em> An attack roll hits the rust monster.`
  + ` <em>Response:</em> ${response}</p>`, {a: activity("actreflexive0000", "utility", {name: "Expend Use",
  activation: {type: "reaction", override: false, condition: ""}, range: {override: false, units: "self"}, roll: {formula: ""}})});
const rustMonster = response => convertActor({_id: id("Rust Monster"), name: "Rust Monster", type: "npc", items: [ANTENNAE, reflexive(response)],
  system: {source: SRD, details: {cr: 1}, abilities: {dex: {value: 12}}, attributes: {hp: {max: 27}, movement: {walk: "40"},
    ac: {calc: "natural", flat: 14}}, traits: {size: "med"}}});
const reflex = result => result.actor.items.find(item => item.name === "Reflexive Antennae");

test("a reaction whose whole Response uses another Action of its creature names it (reaction.actionId), within its range", () => {
  const result = rustMonster("The rust monster uses Antennae.");
  const item = reflex(result);
  valid(item.system.definition);
  assert.deepEqual(item.system.ruleElements.filter(rule => rule.type === "Trigger").map(rule => rule.data), [{kind: "reaction",
    event: "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}"}, reaction: {actionId: "action:srd-antennae"},
    triggerPredicate: {atMost: {path: "toSource.{self}.distance", value: 5}}}]);
  assert.deepEqual(item.flags.wildpath.conversion.notes, []);
  assert.equal(result.notes.some(note => note.startsWith("Reflexive Antennae:")), false);
});

test("a Response doing more, or naming no Action of its creature, is not read and keeps its note", () => {
  for ( const response of ["The rust monster uses Antennae and moves up to 10 feet.", "The rust monster uses Bite."] ) {
    const item = reflex(rustMonster(response));
    assert.equal(item.system.ruleElements.some(rule => rule.type === "Trigger"), false, response);
    assert.ok(item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), response);
  }
});

// The reconverted SRD packs (convert-dnd5e-srd.mjs), read from packs/_source.
const files = folder => readdirSync(`packs/_source/${folder}`);
const read = (folder, prefix) => JSON.parse(readFileSync(`packs/_source/${folder}/${files(folder).find(file => file.startsWith(prefix))}`, "utf8"));

test("the reconverted SRD: True Strike uses the weapon picked, its attack documents are gone, and Reflexive Antennae uses Antennae", () => {
  const strike = read("srd-items", "true-strike-phbsplTrueStrike");
  valid(strike.system.definition);
  assert.deepEqual([strike.name, strike.system.definition.uses[0].action, strike.system.definition.uses[0].target], ["True Strike", "{{weapon}}", "pick"]);
  assert.deepEqual(files("srd-items").filter(file => file.startsWith("true-strike-")), ["true-strike-phbsplTrueStrike.json"]);
  const rust = read("srd-creatures", "rust-monster-");
  const trigger = rust.items.find(item => item.name === "Reflexive Antennae").system.ruleElements.find(rule => rule.type === "Trigger");
  assert.deepEqual([trigger.data.reaction, trigger.data.triggerPredicate.atMost.value], [{actionId: "action:srd-antennae"}, 5]);
  assert.ok(rust.items.some(item => item.system?.definition?.id === "action:srd-antennae"), "the Action it names is its creature's");
});
