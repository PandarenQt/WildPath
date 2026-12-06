import {test} from "node:test";
import assert from "node:assert/strict";
import {attackFactRules, convertItem, unactedTargetDamage} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";

// Gap cluster pred-facts: a passive feature's wording read as rules on its creature's attacks from facts about the target
// or the combat (the target as a related creature, attack.round, attack.targetActed) and an AC raised in one armor category
// (wearing.medium). Synthetic documents in dnd5e's shape (licensed as the SRD's, so convertItem takes them); the wording is
// this project's own, shaped as the book rows.
const BOOK ={license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "", override: false, condition: ""},
  range: {units: "self", override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: {targets: []}, duration: {units: "inst", override: false}, ...data});
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const document = (name, type, text, activities={}, effects=[]) => ({_id: id(name), name, type, img: "icons/svg/item-bag.svg", effects,
  system: {source: BOOK, identifier: name.toLowerCase().replace(/\W+/g, "-"), type: {value: type === "feat" ? "feat" : "wondrous"},
    description: {value: text}, activities}});
const advantage = (base, suffix, predicate) => ({schemaVersion: 1, id: `${base}-${suffix}`, type: "RollMode", predicate,
  data: {domains: ["attack"], mode: "advantage"}});
const FIRST_ROUND = {all: [{equals: {path: "attack.round", value: 1}}, {equals: {path: "attack.targetActed", value: false}}]};

test("attackFactRules: Advantage against a creature with a condition, in the first round against one that hasn't acted, and AC in one armor", () => {
  const read = text => { const rules = attackFactRules(text, "trait"); return rules.length ? rules : null; };
  const against = condition => advantage("trait", `attack-${condition}`, {related: {creature: "target", predicate: {hasCondition: condition}}});
  assertReads(read, {reads: [
    {name: "a creature's trait", text: "The shade has advantage on attack rolls against Frightened creatures.", expected: [against("frightened")]},
    {name: "the condition named", text: "You have Advantage on attack rolls against any creature that has the &Reference[Prone] condition.",
      expected: [against("prone")]},
    {name: "one creature", text: "It has advantage on attack rolls against a Restrained creature.", expected: [against("restrained")]},
    {name: "the first round", text: "During the first round of each combat, you have Advantage on attack rolls against any creature that"
      + " hasn’t taken a turn yet.", expected: [advantage("trait", "first-round", FIRST_ROUND)]},
    {name: "an AC raised in Medium armor", text: "While you're wearing Medium armor, you can add 3, rather than 2, to your AC if you have a"
      + " Dexterity score of 16 or higher.", expected: [{schemaVersion: 1, id: "trait-worn-ac", type: "Modifier",
      predicate: {all: [{wearing: {medium: true}}, {atLeast: {path: "actor.system.abilities.agility.value", value: 16}}]},
      data: {domains: ["defense.ac"], modifierType: "untyped", value: 1}}]}
  ], misses: [
    {name: "not a condition", text: "The shade has advantage on attack rolls against Bloodied creatures."},
    {name: "attacks against it", text: "Attack rolls against Frightened creatures have Advantage."},
    {name: "a gate before it", text: "While your Rage is active, you have Advantage on attack rolls against Frightened creatures."},
    {name: "another subject", text: "Allies within 10 feet of you have advantage on attack rolls against Prone creatures."},
    {name: "a qualifier after it", text: "It has advantage on attack rolls against Frightened creatures within 5 feet of it."},
    {name: "a negation", text: "You don't have advantage on attack rolls against Invisible creatures."},
    {name: "a first round qualified", text: "During the first round of each combat, you have Advantage on attack rolls against any creature"
      + " that hasn't taken a turn, if you are hidden."},
    {name: "another round", text: "During each round of combat, you have Advantage on attack rolls against any creature that hasn't taken a turn."},
    {name: "a lower AC", text: "While you're wearing Medium armor, you can add 1, rather than 2, to your AC if you have a Dexterity score of 16 or higher."},
    {name: "no score", text: "While you're wearing Medium armor, you can add 3, rather than 2, to your AC."}
  ]});
});

test("unactedTargetDamage: a passive damage activity dealt to a target that hasn't taken a turn is an ExtraDamage on attack.targetActed", () => {
  const blades = (parts=[{number: 2, denomination: 8, bonus: "", types: ["slashing"]}], activation="") => activity("actblades0000000", "damage",
    {activation: {type: activation, override: false, condition: ""}, damage: {parts}});
  const read = text => unactedTargetDamage(document("Ghost Blades", "equipment", text), blades());
  assertReads(read, {reads: [
    {name: "damage", text: "When you damage a target that hasn't taken a turn in this combat, it takes an extra 2d8 Slashing damage.",
      expected: {schemaVersion: 1, id: "ghost-blades-unacted-damage", type: "ExtraDamage",
        predicate: {equals: {path: "attack.targetActed", value: false}},
        data: {domains: ["damage"], expression: {type: "dice", number: 2, faces: 8}, damageType: "slashing"}}},
    {name: "a hit", text: "When you hit any creature that hasn’t taken a turn this combat, it takes an extra 2d8 Slashing damage.",
      expected: {schemaVersion: 1, id: "ghost-blades-unacted-damage", type: "ExtraDamage",
        predicate: {equals: {path: "attack.targetActed", value: false}},
        data: {domains: ["damage"], expression: {type: "dice", number: 2, faces: 8}, damageType: "slashing"}}}
  ], misses: [
    {name: "another target", text: "When you damage a target that has taken damage this combat, it takes an extra 2d8 Slashing damage."},
    {name: "no condition", text: "When you damage a target, it takes an extra 2d8 Slashing damage."},
    {name: "a qualifier", text: "When you hit a creature that hasn't taken a turn this combat with a weapon attack, it takes an extra 2d8"
      + " Slashing damage."},
    {name: "once per turn", text: "When you damage a target that hasn't taken a turn in this combat, it takes an extra 2d8 Slashing damage"
      + " once per turn."}
  ]});
  const text = "When you damage a target that hasn't taken a turn in this combat, it takes an extra 2d8 Slashing damage.";
  const item = document("Ghost Blades", "equipment", text);
  assert.equal(unactedTargetDamage(item, blades(undefined, "action")), null, "an activity used on its own");
  assert.equal(unactedTargetDamage(item, blades([{number: 2, denomination: 8, bonus: "", types: ["slashing", "fire"]}])), null,
    "a choice of types");
});

test("converted: each read's feature carries its rules and no note, while what it leaves stays by hand", () => {
  // A summoned creature's passive trait (Terror Frenzy's shape): its empty utility is the rule's.
  const frenzy = convertItem(document("Fear Feeder", "feat", "<p>The shade has advantage on attack rolls against Frightened creatures.</p>",
    {u: activity("actutility000000", "utility")}));
  assert.deepEqual(frenzy.notes, []);
  assert.deepEqual(frenzy.items[0].system.ruleElements, [advantage("fear-feeder", "attack-frightened",
    {related: {creature: "target", predicate: {hasCondition: "frightened"}}})]);

  // Assassinate's shape: Advantage on Initiative from its effect, the first-round Advantage read, its Sneak Attack damage by hand.
  const ambush = convertItem(document("Ambusher", "feat", "<p>You have Advantage on Initiative rolls. During the first round of each combat,"
    + " you have Advantage on attack rolls against any creature that hasn't taken a turn. If your Sneak Attack hits during that round, the"
    + " target takes extra damage.</p>", {d: activity("actdamage0000000", "damage", {damage: {parts: [{number: 1, denomination: 6, bonus: "",
      types: ["piercing"]}]}})}, [{_id: "effinit000000000", name: "Ambusher", transfer: true, statuses: [],
    changes: [{key: "system.attributes.init.roll.mode", mode: 2, value: "1"}]}]));
  const rules = ambush.items[0].system.ruleElements;
  assert.deepEqual(rules.map(rule => rule.data.domains[0]), ["initiative", "attack"]);
  assert.deepEqual(rules[1], advantage("ambusher", "first-round", FIRST_ROUND));
  assert.ok(ambush.notes.some(note => note.includes("is passive or triggered")), "its extra damage stays by hand");
  // ... and stays by hand when dnd5e carries it on a passive utility instead: only a condition read folds one.
  const quiet = convertItem(document("Ambusher", "feat", "<p>During the first round of each combat, you have Advantage on attack rolls"
    + " against any creature that hasn't taken a turn. If your Sneak Attack hits during that round, the target takes extra damage.</p>",
  {u: activity("actutility000000", "utility")}));
  assert.ok(quiet.notes.some(note => note.includes("is passive or triggered")), "a utility beside the first-round read keeps its note");

  // Medium Armor Master's shape: dnd5e's ungated +1 (and an unread key) give way to the gated Modifier.
  const wearer = changes => convertItem(document("Armored Grace", "feat", "<p>While you’re wearing Medium armor, you can add 3, rather than 2,"
    + " to your AC if you have a Dexterity score of 16 or higher.</p>", {}, [{_id: "effac00000000000", name: "Armored Grace", transfer: true,
    statuses: [], changes}]));
  for ( const key of ["system.attributes.bonus", "system.attributes.ac.bonus"] ) {
    const result = wearer([{key, mode: 2, value: "1"}]);
    assert.deepEqual(result.notes, [], key);
    const [modifier, ...rest] = result.items[0].system.ruleElements;
    assert.deepEqual([modifier.id, rest], ["armored-grace-worn-ac", []], key);
    const creature = (armor, agility) => ({items: [{type: "gear", system: {armor, active: true}}], system: {abilities: {agility: {value: agility}}}});
    assert.deepEqual([["medium", 16], ["medium", 15], ["heavy", 18]].map(([armor, agility]) => evaluatePredicate(modifier.predicate,
      {actor: creature(armor, agility)}).ok), [true, false, false], key);
  }

  // Halfling Canine's shape: gear whose passive damage is an ExtraDamage, no Action and no note.
  const canine = convertItem(document("Ghost Hound", "equipment", "<p>When you damage a target that hasn't taken a turn in this combat, the"
    + " target takes an extra 3d10 Slashing damage.</p>", {d: activity("actdamage0000000", "damage", {damage: {parts: [{number: 3,
    denomination: 10, bonus: "", types: ["slashing"]}]}})}));
  assert.deepEqual(canine.notes, []);
  const extra = canine.items.flatMap(item => item.system.ruleElements ?? []).filter(rule => rule.type === "ExtraDamage");
  assert.deepEqual(extra.map(rule => [rule.predicate, rule.data.expression, rule.data.damageType]),
    [[{equals: {path: "attack.targetActed", value: false}}, {type: "dice", number: 3, faces: 10}, "slashing"]]);
  assert.ok(!canine.items.some(item => item.type === "action"), "no Action to use by hand");
});
