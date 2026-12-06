import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertItem, deathSaveFloorRule} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";

// Wave E C11 (hit-dice-spend, the converter): healing with Hit Point Dice, what spent Hit Point Dice heal, and a
// consumable's removals, read from dnd5e data and wording. Synthetic documents in dnd5e 6.x's shape (mechanics only); the
// wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "action", override: false, condition: ""},
  range: {override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: {targets: [], spellSlot: true}, duration: {units: "inst", override: false}, ...data});
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);
const POOLS = [12, 10, 8, 6].map(faces => ({resourceId: `hit-die.d${faces}`, faces}));
const passiveHeal = (_id, name, faces, value, formula) => activity(_id, "heal", {name, activation: {type: "", override: true, condition: ""},
  consumption: {targets: [{type: "hitDice", value: String(value), target: faces, scaling: {mode: "amount", formula: "1"}}], spellSlot: false},
  healing: {number: 2, denomination: faces.slice(1), bonus: "@mod", types: ["healing"], custom: {enabled: Boolean(formula), formula: formula ?? ""},
    scaling: {mode: "whole", number: 1}}});

const VIGOR = "<p>You tap into your life force to heal yourself. Roll one or two of your unexpended Hit Point Dice, and regain a number"
  + " of Hit Points equal to the roll's total plus your spellcasting ability modifier. Those dice are then expended.</p>";
const vigor = (text=VIGOR) => convertItem({_id: id("Arcane Vigor"), name: "Arcane Vigor", type: "spell", img: "icons/svg/item-bag.svg",
  effects: [], system: {source: SRD, identifier: "arcane-vigor", description: {value: text}, level: 2, school: "abj",
    properties: ["vocal", "somatic"], preparation: {mode: "prepared"}, activation: {type: "bonus"}, duration: {units: "inst"},
    range: {units: "self"}, target: {affects: {type: "creature", count: "1"}}, activities: {
      c: activity("actcast000000000", "utility", {name: "Cast", target: {override: false, prompt: true, template: {}, affects: {}}}),
      a: passiveHeal("actd6heal0000000", "Expend d6 Hit Dice", "d6", 2), b: passiveHeal("actd8heal0000000", "Expend d8 Hit Dice", "d8", 2)}}});

const LIFEDRINKER = "<p>Once per turn when you hit a creature with your pact weapon, you can deal an extra 1d6 Necrotic, Psychic, or"
  + " Radiant damage (your choice) to the creature, and you can expend one of your Hit Point Dice to roll it and regain a number of"
  + " Hit Points equal to the roll plus your Constitution modifier (minimum of 1 Hit Point).</p>";
const lifedrinker = (text=LIFEDRINKER) => {
  const heal = (_id, name, target) => activity(_id, "heal", {name, activation: {type: "", override: false, condition: "Once per turn"},
    range: {override: false, units: "self"}, target: {override: false, template: {}, affects: {type: "self"}},
    consumption: {targets: [{type: "hitDice", value: "1", target, scaling: {}}], spellSlot: true},
    healing: {number: null, denomination: 0, bonus: "", types: ["healing"], scaling: {number: 1},
      custom: {enabled: true, formula: `@attributes.hd.${target}Available + (max(1,@abilities.con.mod))`}}});
  return convertItem({_id: id("Lifedrinker"), name: "Lifedrinker", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "lifedrinker", description: {value: text}, type: {value: "feat", subtype: "eldritchInvocation"},
      activities: {
        d: activity("actdamage0000000", "damage", {name: "", activation: {type: "", override: false, condition: "Once per turn"},
          range: {override: false, units: "self"}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
          damage: {critical: {allow: false}, parts: [{number: 1, denomination: 6, bonus: "", types: ["necrotic", "psychic", "radiant"],
            custom: {enabled: false, formula: ""}, scaling: {number: 1}}]}}),
        l: heal("actlargest000000", "Heal (Largest Hit Die)", "largest"), s: heal("actsmallest00000", "Heal (Smallest Hit Die)", "smallest")}}});
};

test("Arcane Vigor heals its caster with one to slot-level Hit Point Dice plus its spellcasting modifier, never scaled by the slot", () => {
  const result = vigor();
  assert.deepEqual(result.items.map(item => item.name), ["Arcane Vigor (Cast)"], "its heal activities are no Actions of their own");
  const definition = result.items[0].system.definition;
  valid(definition);
  assert.deepEqual([definition.range, definition.targeting], [{type: "self"}, {type: "self"}]);
  assert.deepEqual(definition.healing, [{id: "healing-1", healingType: "healing",
    expression: {type: "add", terms: [{type: "dice", number: 1, faces: 12}, {type: "spellcasting-modifier"}]}}], "no scaleDice, no appliesTo");
  const dice = definition.configuration.find(choice => choice.id === "hit-dice");
  assert.deepEqual(dice, {id: "hit-dice", type: "number", label: "WILDPATH.PROMPT.HitPointDice", required: true, min: 1, defaultValue: 1,
    max: {type: "context", path: "choices.spell-slot.metadata.castingLevel"},
    effects: [{type: "spendAmount", componentIds: ["healing-1"], pools: POOLS, hitDie: true}]});
  assert.deepEqual(definition.configuration.find(choice => choice.id === "spell-slot").effects, [], "the slot adds no dice");
  assert.deepEqual(result.notes, [], "neither the utility nor the passive notes");
});

test("a spell whose slot adds two Hit Point Dice per level raises the maximum by two per slot level", () => {
  const heal = passiveHeal("actd8heal0000000", "Expend d8 Hit Dice", "d8", 3);
  heal.consumption.targets[0].scaling.formula = "2";
  const result = convertItem({_id: id("Deep Vigor"), name: "Deep Vigor", type: "spell", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "deep-vigor", description: {value: VIGOR}, level: 1, school: "abj", properties: ["vocal"],
      preparation: {mode: "prepared"}, activation: {type: "bonus"}, duration: {units: "inst"}, range: {units: "self"},
      target: {affects: {type: "creature", count: "1"}}, activities: {
        c: activity("actcast000000000", "utility", {name: "Cast", target: {override: false, prompt: true, template: {}, affects: {}}}),
        a: heal}}});
  const definition = result.items[0].system.definition;
  valid(definition);
  const slot = {type: "context", path: "choices.spell-slot.metadata.castingLevel"};
  assert.deepEqual(definition.configuration.find(choice => choice.id === "hit-dice").max, {type: "add", terms: [
    {type: "multiply", terms: [{type: "constant", value: 2}, slot]}, {type: "constant", value: 1}]}, "3 at level 1, 5 at level 2");
});

test("Lifedrinker's hit also heals its user with 0 or 1 Hit Point Die plus Fortitude, at least 1 per die", () => {
  const result = lifedrinker();
  assert.equal(result.items.length, 1);
  const definition = result.items[0].system.definition;
  valid(definition);
  assert.deepEqual(definition.targeting, {type: "single", required: true, count: 1}, "its hit creature, which earns the healing");
  assert.deepEqual(definition.healing, [{id: "healing-1", healingType: "healing", appliesTo: "source",
    expression: {type: "add", terms: [{type: "dice", number: 1, faces: 12}, {type: "ability-modifier", ability: "fortitude"}]}}]);
  const dice = definition.configuration.find(choice => choice.id === "hit-dice");
  assert.deepEqual([dice.min, dice.defaultValue, dice.max], [0, 0, {type: "constant", value: 1}]);
  assert.deepEqual(dice.effects[0].hitDie, {minimum: 1});
  assert.deepEqual(result.notes, []);
});

test("a Hit Point Dice heal is read only from its user's own dice", () => {
  // A Healer-like "its Hit Point Dice" (the target pays) is not read: its activities stay passive, as before.
  const result = vigor(VIGOR.replace("your unexpended Hit Point Dice", "its unexpended Hit Point Dice"));
  const definition = result.items[0].system.definition;
  assert.equal(definition.healing, undefined);
  assert.equal(definition.configuration.some(choice => choice.id === "hit-dice"), false);
  assert.equal(result.notes.filter(note => /is passive or triggered/u.test(note)).length, 2);
  // Without "(minimum of N ...)" there is no floor.
  const plain = lifedrinker(LIFEDRINKER.replace(" (minimum of 1 Hit Point)", "")).items[0].system.definition;
  assert.equal(plain.configuration.find(choice => choice.id === "hit-dice").effects[0].hitDie, true);
});

const potion = ({type="consumable", text}={}) => convertItem({_id: id("Potion of Vitality"), name: "Potion of Vitality", type,
  img: "icons/svg/item-bag.svg", effects: [{_id: "effvitality00000", name: "Full of Vitality", transfer: false, statuses: [],
    description: "", duration: {seconds: 86400}, changes: []}],
  system: {source: SRD, identifier: "potion-of-vitality", description: {value: text ?? ("<p>When you drink this potion, it removes any"
    + " &amp;Reference[Exhaustion apply=false] levels you have and ends the &amp;Reference[Poisoned apply=false] condition on you. For"
    + " the next 24 hours, you regain the maximum number of Hit Points for any Hit Point Die you spend.</p>")},
    type: {value: "potion"}, uses: {max: "1", spent: 0, autoDestroy: true}, activities: {
      d: activity("actdrink00000000", "utility", {name: "Drink", activation: {type: "bonus", override: false},
        range: {override: false, units: "self"}, consumption: {targets: [{type: "itemUses", value: "1", target: ""}], spellSlot: true},
        effects: [{_id: "effvitality00000"}]})}}});

test("Potion of Vitality: its effect maximizes spent Hit Point Dice, and drinking it ends Exhaustion and Poisoned", () => {
  const result = potion();
  const drink = result.items.find(item => item.system.definition).system.definition;
  valid(drink);
  const [vitality, ...removed] = drink.effects;
  assert.deepEqual(vitality.ruleElements, [{schemaVersion: 1, id: "potion-of-vitality-hit-die-maximum", type: "RollOutcome",
    data: {domains: ["healing.hitDie"], outcome: "maximum"}}]);
  assert.deepEqual(removed.map(({id: _id, ...effect}) => effect), [{type: "condition", conditionId: "exhaustion", levels: -6},
    {type: "condition", conditionId: "poisoned", levels: -1}]);
  assert.equal(result.notes.some(note => note.includes("marks its creature only")), false);
  // Gear with the same Action keeps the maximum on its effect only, not on the gear itself (carried, it would give it for
  // good), and a non-consumable's "ends the ... condition on you" is not read.
  const gear = potion({type: "equipment"});
  assert.deepEqual(gear.items.find(item => item.type === "gear").system.ruleElements, []);
  const worn = gear.items.find(item => item.system.definition).system.definition;
  assert.equal(worn.effects[0].ruleElements[0].data.outcome, "maximum");
  assert.equal(worn.effects.some(effect => effect.type === "condition"), false);
});

test("Periapt of Wound Closure doubles what its wearer's Hit Point Dice heal and floors its death saves at 10", () => {
  const text = "<p>While wearing this pendant, you gain the following benefits.</p><p><em><strong>Life Preservation.</strong></em>"
    + " Whenever you make a Death Saving Throw, you can change a roll of 9 or lower to a 10, turning a failed save into a successful one.</p>"
    + "<p><em><strong>Natural Healing Boost.</strong></em> Whenever you roll a Hit Point Die to regain Hit Points, double the number of"
    + " Hit Points it restores.</p>";
  const result = convertItem({_id: id("Periapt"), name: "Periapt of Wound Closure", type: "equipment", img: "icons/svg/item-bag.svg",
    effects: [], system: {source: SRD, identifier: "periapt-of-wound-closure", description: {value: text}, attunement: "required",
      type: {value: "trinket"}, activities: {}}});
  assert.deepEqual(result.items[0].system.ruleElements, [{schemaVersion: 1, id: "periapt-of-wound-closure-hit-die-double",
    type: "RollOutcome", data: {domains: ["healing.hitDie"], outcome: "double"}}, {schemaVersion: 1,
    id: "periapt-of-wound-closure-death-save-floor", type: "RollOutcome", data: {domains: ["save.death"], outcome: "minimum-natural", threshold: 10}}]);
  assert.deepEqual(result.notes, []);
});

test("a death-save floor is read from its change-a-roll wording only; other wording keeps the by-hand note", () => {
  const floor = threshold => ({schemaVersion: 1, id: "kit-death-save-floor", type: "RollOutcome",
    data: {domains: ["save.death"], outcome: "minimum-natural", threshold}});
  assertReads(text => deathSaveFloorRule(text, "kit"), {reads: [
    {text: "Whenever you make a Death Saving Throw, you can change a roll of 9 or lower to a 10.", expected: floor(10)},
    {text: "When you make a Death Saving Throw, you can change a roll of 4 or lower to a 5.", expected: floor(5)}], misses: [
    {name: "numbers that do not follow", text: "Whenever you make a Death Saving Throw, you can change a roll of 9 or lower to a 12."},
    {name: "a roll changed otherwise", text: "Whenever you make a Death Saving Throw, you can change a roll of 1 into a 20."},
    {name: "another save", text: "Whenever you make a Constitution Saving Throw, you can change a roll of 9 or lower to a 10."}]});
  const other = convertItem({_id: id("Charm"), name: "Charm", type: "equipment", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "charm", description: {value: "<p>Whenever you make a Death Saving Throw, you can change a roll of 1 into a 20.</p>"},
      type: {value: "trinket"}, activities: {}}});
  assert.deepEqual([other.items[0].system.ruleElements, other.notes], [[], ["death save: changing its roll is by hand"]]);
});

test("the reconverted SRD packs: Arcane Vigor's dice up to its slot level, Lifedrinker's one die, the Potion and the Periapt", () => {
  const read = name => JSON.parse(readFileSync(`packs/_source/srd-items/${name}.json`, "utf8"));
  const cast = read("arcane-vigor-cast-phbsplArcaneVigo").system.definition;
  valid(cast);
  const system = {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}},
    pools: [{id: "spell-slot.2", value: 1, max: 1}, {id: "spell-slot.3", value: 1, max: 1}, {id: "hit-die.d10", value: 1, max: 1},
      {id: "hit-die.d8", value: 3, max: 3}]};
  const configure = (definition, choices) => resolveActionConfiguration({definition, actorSystem: system, choices});
  assert.equal(configure(cast, {"spell-slot": "spell-slot.2", "hit-dice": 3}).ok, false, "3 dice above a level 2 slot");
  const three = configure(cast, {"spell-slot": "spell-slot.3", "hit-dice": 3});
  assert.equal(three.ok, true, JSON.stringify(three.errors));
  const healing = three.configuration.effectiveDefinition.healing[0];
  assert.deepEqual(healing.expression, {type: "add", terms: [{type: "dice", number: 1, faces: 10}, {type: "dice", number: 2, faces: 8},
    {type: "spellcasting-modifier"}]});
  assert.deepEqual(healing.metadata.hitDie, {count: 3});
  assert.equal(configure(cast, {"spell-slot": "spell-slot.2", "hit-dice": 0}).ok, false, "at least one die");
  const life = read("lifedrinker-damage-phbinvLifedrinke").system.definition;
  valid(life);
  const none = configure(life, {"damage-type-1": "radiant", "hit-dice": 0});
  assert.equal(none.ok, true, JSON.stringify(none.errors));
  assert.deepEqual(none.configuration.effectiveDefinition.healing ?? [], [], "no die spent: no healing");
  const one = configure(life, {"damage-type-1": "radiant", "hit-dice": 1}).configuration.effectiveDefinition.healing[0];
  assert.deepEqual([one.appliesTo, one.metadata.hitDie], ["source", {count: 1, minimum: 1}]);
  const vitality = read("potion-of-vitality-dmgPotionOfVital");
  assert.deepEqual(vitality.system.definition.effects.map(effect => effect.ruleElements?.[0]?.data.outcome ?? effect.conditionId),
    ["maximum", "exhaustion", "poisoned"]);
  assert.deepEqual(vitality.flags.wildpath.conversion.notes, []);
  const periapt = read("periapt-of-wound-closure-dmgPeriaptOfWoun");
  assert.deepEqual(periapt.system.ruleElements.map(rule => rule.data.outcome), ["double", "minimum-natural"]);
  assert.deepEqual(periapt.flags.wildpath.conversion.notes, []);
});
