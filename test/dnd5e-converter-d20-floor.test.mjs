import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, d20FloorRules, effectRules} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap cluster min-natural: a state that floors its creature's d20 on attack rolls, checks and saves and bars Advantage
// against it (2014 and 2024 Trance of Order). Synthetic documents in dnd5e's shape; the wording is this project's own,
// shaped as the book rows.
const ALL = ["attack", "check", "save"];
const floor = (domains, threshold=10) => ({schemaVersion: 1, id: "d20-floor", type: "RollOutcome", data: {domains, outcome: "minimum-natural", threshold}});
const NO_ADVANTAGE = {schemaVersion: 1, id: "no-advantage-against", type: "RollOutcome", data: {domains: ["attacked"], outcome: "no-advantage"}};

test("d20FloorRules: a floor on the rolls a whenever-sentence names, and no Advantage on attacks against its creature", () => {
  assertReads(d20FloorRules, {none: [], reads: [
    {name: "2014 list", text: "While calm, attack rolls against you can't benefit from advantage, and whenever you make an attack roll, an ability"
      + " check, or a saving throw, you can treat a roll of 9 or lower on the d20 as a 10.", expected: [NO_ADVANTAGE, floor(ALL)]},
    {name: "2024 D20 Test, linked rules", text: "Attack rolls against you can't benefit from &Reference[advantage]{Advantage}, and whenever you"
      + " make a &Reference[d20test]{D20 Test}, you can treat a roll of 9 or lower on the d20 as a 10.", expected: [NO_ADVANTAGE, floor(ALL)]},
    {name: "one kind and another floor", text: "Whenever you make a saving throw, you can treat a roll of 7 or lower on the d20 as an 8.",
      expected: [floor(["save"], 8)]},
    {name: "the bar alone", text: "For the duration, attack rolls against you cannot have advantage.", expected: [NO_ADVANTAGE]}
  ], misses: [
    {name: "a floor qualified by proficiency", text: "Whenever you make an ability check that uses one of your skill proficiencies, you can treat"
      + " a d20 roll of 9 or lower as a 10."},
    {name: "a floor on named abilities for concentration", text: "When you make an Intelligence or a Wisdom check or a Constitution saving"
      + " throw to maintain concentration on a spell, you can treat a roll of 9 or lower on the d20 as a 10."},
    {name: "a roll treated as more than one above it", text: "Whenever you make an attack roll, you can treat a roll of 9 or lower on the d20 as a 12."},
    {name: "Disadvantage against, not Advantage barred", text: "Attack rolls against you have Disadvantage."}
  ]});
});

test("effect changes: a save's roll.min is a floor on that ability's saves, beside a check's", () => {
  const rules = effectRules({name: "Test", transfer: false, changes: [{key: "system.abilities.dex.save.roll.min", value: "10", type: "upgrade"},
    {key: "system.abilities.str.check.roll.min", value: "10", type: "upgrade"}, {key: "system.abilities.xyz.save.roll.min", value: "10", type: "upgrade"}]}, []);
  assert.deepEqual(rules.map(({type, data}) => ({type, data})), [{type: "RollOutcome",
    data: {domains: ["save.agility", "check.might"], outcome: "minimum-natural", threshold: 10}}]);
});

const BOOK = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const changes = ["str", "dex", "con", "int", "wis", "cha"].flatMap(ability => ["check", "save"]
  .map(kind => ({key: `system.abilities.${ability}.${kind}.roll.min`, mode: 4, value: "10"})));
const stance = (text, effectChanges) => ({_id: id("Steady Mind"), name: "Steady Mind", type: "feat", img: "icons/svg/item-bag.svg",
  effects: [{_id: "effSteady0000000", name: "Steady Mind", type: "base", transfer: false, changes: effectChanges, duration: {seconds: 60}, statuses: []}],
  system: {source: BOOK, identifier: "steady-mind", type: {value: "feat"}, description: {value: text},
    uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]}, activities: {a: {_id: "actsteady0000000", type: "utility", name: "", sort: 0,
      activation: {type: "bonus", override: false, condition: ""}, range: {units: "self", override: false},
      target: {override: false, prompt: true, template: {}, affects: {type: "self"}}, effects: [{_id: "effSteady0000000"}],
      consumption: {targets: [{type: "itemUses", value: "1", target: ""}]}, duration: {units: "minute", value: "1", override: false}}}}});

test("converted: a state's words floor every d20 and bar Advantage against it, in place of its changes' per-ability floors", () => {
  const words = "<p>As a Bonus Action, you settle into a steady state for 1 minute. For the duration, attack rolls against you can't benefit"
    + " from Advantage, and whenever you make an attack roll, an ability check, or a saving throw, you can treat a roll of 9 or lower on"
    + " the d20 as a 10.</p>";
  for ( const [name, effectChanges] of [["with dnd5e's changes (2014)", changes], ["with none (2024)", []]] ) {
    const {items, notes} = convertItem(stance(words, effectChanges));
    const [effect] = items[0].system.definition.effects;
    assert.deepEqual(effect.ruleElements, [NO_ADVANTAGE, floor(ALL)], name);
    assert.deepEqual(notes, [], `${name}: no marker left by hand`);
  }
  // Given to another creature, "you" is not its bearer: its marker stays by hand.
  const given = stance(words, []);
  given.system.activities.a = {...given.system.activities.a, range: {units: "ft", value: "30", override: false},
    target: {override: false, prompt: true, template: {}, affects: {type: "creature", count: "1"}}};
  const other = convertItem(given);
  assert.deepEqual(other.items[0].system.definition.effects[0].ruleElements, []);
  assert.ok(other.notes.some(note => note.includes("marks its creature only")));
  // Without the sentence, its changes' floors stay as they were.
  const plain = convertItem(stance("<p>As a Bonus Action, you settle into a steady state for 1 minute.</p>", changes));
  assert.deepEqual(plain.items[0].system.definition.effects[0].ruleElements.map(rule => rule.data.domains.length), [12]);
});
