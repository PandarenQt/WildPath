import {test} from "node:test";
import assert from "node:assert/strict";
import {formatFormula, parseFormula} from "../module/helpers/formula.mjs";
import {createDamageRollRequest, rollFormulaForRequest, simpleFormulaBounds} from "../module/helpers/rolls.mjs";
import {actionDefinitionToResolverInput, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {collectRuleElementContributions} from "../module/helpers/rule-elements.mjs";
import {convertItem, formulaExpression, receivedHealingRules, rerollsAOne, targetSpendsHitDie} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {rollAmount} from "../module/adapters/foundry-digital-roll-provider.mjs";

// Gap cluster heal-mod: a dice term that rerolls a low die once (Healer, Tavern Brawler), and Modifiers on the healing a
// creature receives (Boon of Fortitude). Synthetic documents in dnd5e's shape; the wording is this project's own, shaped as
// the book rows.
const rerolled = (faces, reroll=1) => ({type: "dice", number: 1, faces, reroll});

test("the formula grammar reads a reroll of a low die and refuses one Foundry would read otherwise", () => {
  assert.deepEqual(parseFormula("1d6r1 + prof").expression, {type: "add", terms: [rerolled(6), {type: "proficiency-bonus"}]});
  assert.deepEqual(parseFormula("1d10r<=2").expression, rerolled(10, 2));
  for ( const text of ["1d6r2", "1d6r<=6", "1d6r0"] ) assert.equal(parseFormula(text).ok, false, text);
  for ( const expression of [rerolled(4), rerolled(10, 2)] ) assert.deepEqual(parseFormula(formatFormula(expression)).expression, expression);
  assert.equal(formatFormula(rerolled(4)), "1d4r1");
  // The converter's dnd5e formula read goes through the same grammar.
  assert.deepEqual(formulaExpression("1d4r1 + @abilities.str.mod"), {type: "add", terms: [rerolled(4), {type: "ability-modifier", ability: "might"}]});
});

test("a rerolled die is rolled with Foundry's r modifier, alone or in a sum, and keeps the formula's bounds", () => {
  const request = expression => rollFormulaForRequest(createDamageRollRequest({components: [{id: "d", damageType: "bludgeoning", expression}],
    definition: {modifierTotal: 3}})).formula;
  assert.equal(request({type: "add", terms: [rerolled(4), {type: "constant", value: 3}]}), "1d4r1 + 3");
  assert.equal(request(rerolled(10, 2)), "1d10r<=2 + 3");
  assert.equal(request({type: "dice", number: 1, faces: 4}), "1d4 + 3", "a plain die is unchanged");
  assert.deepEqual(simpleFormulaBounds("1d4r1 + 3"), {formula: "1d4r1 + 3", min: 4, max: 7});
  // A lone die becomes its component's dice, which carry the modifier beside a floor (Great Weapon Fighting's min3).
  const definition = {schemaVersion: 1, id: "action:brawl", damage: [{id: "damage-1", expression: rerolled(4), damageType: "bludgeoning"}]};
  const input = actionDefinitionToResolverInput(definition, {actorSystem: {}, damage: {dieMinimums: [{minimum: 3}]}});
  assert.deepEqual(input.damage.components[0].dice.modifiers, ["r1", "min3"]);
});

test("a dice expression's reroll must be a whole number below its faces", () => {
  const valid = reroll => validateActionDefinition({schemaVersion: 1, id: "action:heal", targeting: {type: "self"},
    healing: [{id: "healing-1", expression: rerolled(8, reroll), healingType: "healing"}]}).ok;
  assert.equal(valid(1), true);
  assert.equal(valid(7), true);
  for ( const reroll of [0, 8, 1.5, "1"] ) assert.equal(valid(reroll), false, String(reroll));
});

test("a Modifier's pool is a pool id, kept on the modifier as metadata.fromPool", () => {
  const modifier = data => collectRuleElementContributions({ruleElements: [{schemaVersion: 1, id: "m", type: "Modifier",
    data: {domains: ["healing.received"], value: 2, ...data}}]});
  assert.equal(modifier({pool: "boon"}).contributions.modifiers[0].metadata.fromPool, "boon");
  assert.equal(modifier({}).contributions.modifiers[0].metadata.fromPool, undefined);
  for ( const pool of ["", 3, {id: "boon"}] ) assert.equal(modifier({pool}).ok, false, JSON.stringify(pool));
  // Only the healing a creature receives spends it, so on another domain it would never be limited: refused.
  assert.equal(modifier({pool: "boon", domains: ["damage"]}).ok, false);
  assert.equal(modifier({pool: "boon", domains: ["healing.received", "damage"]}).ok, false);
});

test("an amount rolled with dice (a rest's regained uses) keeps its die's reroll in the formula asked for", async () => {
  const asked = [];
  globalThis.foundry ??= {};
  globalThis.foundry.utils ??= {};
  globalThis.foundry.utils.randomID ??= () => "id";
  const game = {wildpath: {requestRoll: async request => { asked.push(request.formula); return null; }}};
  assert.equal(await rollAmount({type: "add", terms: [rerolled(6), {type: "constant", value: 1}]}, {}, null, {game}), null, "closed unrolled");
  await rollAmount({type: "dice", number: 2, faces: 6}, {}, null, {game});
  assert.deepEqual(asked, ["1d6r1", "2d6"]);
});

const BOOK = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (_id, type, data={}) => ({_id, type, name: "", sort: 0, activation: {type: "", override: false, condition: ""},
  range: {units: "self", override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: {targets: []}, duration: {units: "inst", override: false}, ...data});
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const document = (name, text, activities={}) => ({_id: id(name), name, type: "feat", img: "icons/svg/item-bag.svg", effects: [],
  system: {source: BOOK, identifier: name.toLowerCase().replace(/\W+/g, "-"), type: {value: "feat"}, description: {value: text},
    activities}});
const heal = (activation="", healing={number: null, denomination: "", bonus: "@abilities.con.mod", types: ["healing"], custom: {enabled: false}}) =>
  activity("actheal000000000", "heal", {name: "Sturdy Recovery", activation: {type: activation, override: false, condition: ""}, healing});

test("targetSpendsHitDie: a heal paid with the healed creature's own Hit Point Die", () => {
  assertReads(targetSpendsHitDie, {reads: [
    {text: "You tend a creature next to you. That creature can expend one of its Hit Point Dice, and you roll it.", expected: true},
    {text: "The target must spend one of its Hit Dice; it regains that roll.", expected: true}
  ], misses: [
    {text: "You can expend one of your Hit Point Dice to regain Hit Points."},
    {text: "That creature regains Hit Points equal to one roll of its Hit Point Die."}
  ]});
});

test("rerollsAOne: a die its creature rerolls on a 1 whenever it rolls one for something", () => {
  assertReads(rerollsAOne, {reads: [
    {text: "Whenever you roll a die to work out the Hit Points a spell of yours restores, you can reroll the die if it rolls a 1.",
      expected: true},
    {text: "Whenever you roll a damage die for your Unarmed Strike, you can reroll the die if it rolls a 1, keeping the new roll.",
      expected: true}
  ], misses: [
    {name: "a d20", text: "When you roll a 1 on the d20 of a D20 Test, you can reroll the die, and you must use the new roll."},
    {name: "a floor", text: "Whenever you roll a damage die for a spell, you can treat a 1 on it as a 2."}
  ]});
});

test("receivedHealingRules: more Hit Points whenever its creature regains some, once until its next turn when it says so", () => {
  const pool = "sturdy-received-healing";
  const modifier = extra => ({schemaVersion: 1, id: "sturdy-received-healing", type: "Modifier", data: {domains: ["healing.received"],
    modifierType: "untyped", valueExpression: {type: "ability-modifier", ability: "fortitude"}, ...extra}});
  const read = text => receivedHealingRules(document("Sturdy", text), heal());
  assertReads(read, {reads: [
    {name: "once a turn", text: "Your body mends well. Whenever you regain Hit Points, you can regain additional Hit Points equal to your"
      + " Constitution modifier (currently [[lookup @abilities.con.mod]]). Once you’ve regained these additional Hit Points, you can’t do so"
      + " again until the start of your next turn.",
    expected: [{schemaVersion: 1, id: `${pool}-uses`, type: "GrantResource", data: {resourceId: pool, label: "Sturdy Recovery", maximum: 1,
      recovery: "turn"}}, modifier({pool})]},
    {name: "every time", text: "Whenever you regain Hit Points, you regain additional Hit Points equal to your Constitution modifier.",
      expected: [modifier({})]}
  ], misses: [
    {name: "a qualifier", text: "Whenever you regain Hit Points, you can regain additional Hit Points equal to your Constitution modifier if you"
      + " are Bloodied."},
    {name: "another creature", text: "Whenever an ally regains Hit Points, it can regain additional Hit Points equal to your Constitution modifier."},
    {name: "no ability", text: "Whenever you regain Hit Points, you can regain additional Hit Points equal to your level."}
  ]});
  const text = "Whenever you regain Hit Points, you regain additional Hit Points equal to your Wisdom modifier.";
  assert.equal(receivedHealingRules(document("Sturdy", text), heal("action")), null, "a heal used on its own");
  assert.equal(receivedHealingRules(document("Sturdy", text), activity("u", "utility")), null, "not a heal");
});

test("converted: the received-healing feature carries its rules, a Battle Medic heal stays by hand, a brawler's die rerolls", () => {
  const sturdy = convertItem(document("Sturdy", "<p>Whenever you regain Hit Points, you can regain additional Hit Points equal to your"
    + " Constitution modifier. Once you’ve regained these additional Hit Points, you can’t do so again until the start of your next turn.</p>",
  {h: heal()}));
  assert.deepEqual(sturdy.notes, []);
  assert.deepEqual(sturdy.items[0].system.ruleElements.map(rule => rule.type), ["GrantResource", "Modifier"]);
  assert.ok(!sturdy.items.some(item => item.type === "action"), "no Action to use by hand");

  // A heal paid with the patient's own Hit Point Die would heal for free each Action: it stays a manual Action with a note.
  const medic = convertItem(document("Field Medic", "<p>As a Utilize action you tend a creature within 5 feet. That creature can expend one"
    + " of its Hit Point Dice, and you roll that die.</p>", {h: heal("action", {number: null, denomination: "", bonus: "", types: ["healing"],
    custom: {enabled: true, formula: "1d8r1 + @prof"}})}));
  assert.equal(medic.items[0].system.definition.healing, undefined);
  assert.ok(medic.notes.includes("healing: the creature healed spending one of its own Hit Point Dice is by hand"));
  assert.ok(!medic.notes.some(note => note.includes("custom formula")));
  // The same heal without that payment converts, its die rerolled.
  const mender = convertItem(document("Mender", "<p>As a Utilize action you tend a creature within 5 feet.</p>", {h: heal("action",
    {number: null, denomination: "", bonus: "", types: ["healing"], custom: {enabled: true, formula: "1d8r1 + @prof"}})}));
  assert.deepEqual(mender.items[0].system.definition.healing[0].expression, {type: "add", terms: [rerolled(8), {type: "proficiency-bonus"}]});
  assert.ok(!mender.notes.some(note => note.startsWith("reroll:")));
  // A reroll its text gives beyond its own formula is noted by hand.
  const rerolls = convertItem(document("Steady Hands", "<p>Whenever you roll a die to work out the Hit Points a spell of yours restores,"
    + " you can reroll the die if it rolls a 1.</p>", {h: heal()}));
  assert.ok(rerolls.notes.includes("reroll: a die rerolled on a 1 beyond this item's own formulas is by hand"));
});
