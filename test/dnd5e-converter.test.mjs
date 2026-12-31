import {test} from "node:test";
import assert from "node:assert/strict";
import {activityText, immuneSaveOutcomes, checkOf, convertActor, convertFacility, convertItem, convertTable, withKnownActivations,
  creatureRef, describe, formulaExpression, houseText, lastingArea, linksOwnItem, typedSaveOutcomes, moveAreaDefinition, isSrd2024,
  nameIndex, blindBeyondRange, corpseRisesType, countedRepeat, creatureFormsOf, durationExpression, endsOnDamageOf, failureByMargin,
  legacyCreatureIds, healingBlockedWhile, immuneConditions, lockedCondition, readsThoughts, reflectChanceOf, retaliationDamageOf,
  scaleTables, selfSpreadPerLevel, spellEndsToo, stagedFailure, textBoundExpiry, withRedirects, upgradeLegacy, effectRules, changeValue,
  multiattackCount, multiattackPlans, convertProgression, traitKey, weaponOf, preparedTable, effectChanges, effectStatuses, senseRules,
  prerequisitesOf, spellSwapsOf, laterSpellSteps} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {normalizeActionDefinition, validateActionDefinition, actionDefinitionToResolverInput, actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration, createResolvedActionPreview} from "../module/helpers/action-configuration.mjs";
import {noteReason, realGapNotes} from "../module/helpers/conversion-notes.mjs";
import {repeatSaveGroups, automationTriggers} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import * as valueExpressions from "../module/helpers/value-expressions.mjs";
import {conditionImmunitiesFromRuleElements, rollModesFromRuleElements, unaffectingRule, resourceCapsFromRuleElements, forbiddingRule} from "../module/helpers/rule-elements.mjs";
import {assertReads, SRD, activity} from "./fixtures/converter-reads.mjs";
import {packed, srdItem, packFiles, packDocuments} from "./fixtures/packed.mjs";
import {attackAbility, resolveActorAttackStatistic, actionCombatStatistics} from "../module/helpers/combat-statistics.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {execFileSync} from "node:child_process";
import {castLevelChoices, saveRollOutcomesFor} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {selectTableRows} from "../module/helpers/value-expressions.mjs";
import {traitUpdates} from "../module/helpers/level-up.mjs";
import {withResourceRestores} from "../module/resolvers/resource-resolver.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";

// Synthetic documents in dnd5e 6.x's shape (mechanics only), not copies of its compendium.

const weapon = {_id: "testLongsword001", name: "Test Sword", type: "weapon", img: "icons/weapons/swords/sword.webp", system: {source: SRD,
  properties: ["ver", "fin"], range: {value: null, long: null, units: "ft", reach: null},
  damage: {base: {number: 1, denomination: 8, types: ["slashing"], bonus: ""}},
  activities: {a: activity("attack", {activation: {type: "action", value: 1, override: false}, range: {value: "5", units: "ft", override: false},
    attack: {ability: "", bonus: "", type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}})}}};

const burst = {_id: "testBurst0000001", name: "Test Burst", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [], system: {source: SRD,
  level: 3, preparation: {mode: "prepared"}, properties: ["vocal"], activation: {type: "action"}, range: {value: "150", units: "ft"},
  target: {template: {type: "sphere", size: "20", units: "ft"}, affects: {type: "creature"}},
  activities: {a: activity("save", {save: {ability: "dex", dc: {calculation: "spellcasting", formula: ""}},
    damage: {onSave: "half", parts: [{number: 8, denomination: 6, bonus: "", types: ["fire"], scaling: {mode: "whole", number: 1}}]}})}}};

const bolt = {_id: "testBolt00000001", name: "Test Bolt", type: "spell", effects: [], system: {source: SRD, level: 0, preparation: {mode: "always"},
  properties: [], activation: {type: "action"}, range: {value: "120", units: "ft"}, target: {affects: {count: "1", type: "creature"}, template: {}},
  activities: {a: activity("attack", {attack: {type: {value: "ranged", classification: ""}, ability: "", bonus: ""},
    damage: {parts: [{number: 1, denomination: 10, bonus: "", types: ["fire"], scaling: {mode: "whole"}}]}})}}};

const mend = {_id: "testMend00000001", name: "Test Mend", type: "spell", effects: [], system: {source: SRD, level: 1, preparation: {mode: "prepared"},
  properties: [], activation: {type: "action"}, range: {units: "touch"}, target: {affects: {count: "1", type: "creature"}, template: {}},
  activities: {a: activity("heal", {healing: {number: 2, denomination: 8, bonus: "@mod", types: ["healing"], scaling: {mode: "whole", number: 2}}})}}};

const secondWind = {_id: "testSecondWind01", name: "Test Wind", type: "feat", effects: [], system: {source: SRD,
  uses: {max: "@scale.fighter.second-wind", recovery: [{period: "lr", type: "recoverAll"}, {period: "sr", type: "formula", formula: "1"}]},
  activities: {a: activity("heal", {activation: {type: "bonus", override: false}, range: {units: "self", override: false},
    target: {affects: {type: "self"}, template: {}, override: false}, consumption: {targets: [{type: "itemUses", value: "1"}]},
    healing: {number: 1, denomination: 10, bonus: "@classes.fighter.levels", types: ["healing"]}})}}};

const hold = {_id: "testHold00000001", name: "Test Hold", type: "spell", system: {source: SRD, level: 2, preparation: {mode: "prepared"},
  properties: ["concentration"], activation: {type: "action"}, range: {value: "60", units: "ft"}, target: {affects: {count: "@item.level - 1"}, template: {}},
  activities: {a: activity("save", {save: {ability: "wis", dc: {calculation: "spellcasting"}}, damage: {parts: []},
    effects: [{_id: "paralyze", onSave: false}]})}}, effects: [{_id: "paralyze", name: "Paralyzed", statuses: ["paralyzed"]}]};

const trip = {_id: "testTrip00000001", name: "Test Trip", type: "feat", system: {source: SRD, properties: [],
  activities: {a: activity("save", {save: {ability: ["str", "dex"], dc: {calculation: "", formula: "13"}}, damage: {parts: []},
    effects: [{_id: "prone", onSave: false}]})}}, effects: [{_id: "prone", name: "Prone", statuses: ["prone"]}]};

const valid = item => assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);

test("only documents whose own source says SRD 5.2 (CC-BY-4.0, 2024) are converted", () => {
  assert.equal(isSrd2024(weapon), true);
  assert.equal(isSrd2024({system: {source: {license: "Unlicensed", rules: "2024"}}}), false, "the Free Rules are not SRD");
  assert.equal(isSrd2024({system: {source: {license: "CC-BY-4.0", rules: "2014"}}}), false);
  assert.deepEqual(convertItem({...weapon, system: {...weapon.system, source: {}}}), {ok: false, reason: "not SRD 5.2 (CC-BY-4.0)"});
});

test("a weapon becomes its attack: finesse, reach, and its own damage that the ability modifier joins", () => {
  const {items, notes} = convertItem(weapon);
  assert.equal(items.length, 2, "and its two-handed Action");
  valid(items[0]);
  assert.deepEqual(items[0].system.definition.attack, {type: "melee", statistic: "weapon", defenseKey: "ac", proficient: true,
    properties: ["finesse"]});
  assert.deepEqual(items[0].system.definition.range, {type: "reach", distance: {value: 5, unit: "ft"}});
  assert.deepEqual(items[0].system.definition.damage, [{id: "base", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing",
    provenance: "weapon-base"}]);
  assert.deepEqual(notes, []);
  assert.equal(items[0].img, "icons/weapons/swords/sword.webp", "core icons are kept");
  assert.deepEqual(items[0].flags.wildpath.source, {system: "dnd5e", pack: null, id: "testLongsword001", type: "weapon", book: "SRD 5.2",
    license: "CC-BY-4.0", rules: "2024", identifier: "test-sword", subtype: null});
});

test("a melee weapon thrown keeps Might (SRD 5.2 Thrown, weapon.melee); a ranged weapon, a finesse one and a bow do not", () => {
  const thrown = (type, properties, range={value: 30, long: 120, units: "ft"}, parts=[]) => convertItem({...weapon, system: {...weapon.system,
    type: {value: type}, properties, range, activities: {a: activity("attack", {range: {override: false},
      attack: {ability: "", bonus: "", type: {value: "", classification: "weapon"}}, damage: {includeBase: true, parts}})}}}).items.at(-1).system.definition;
  const javelin = thrown("simpleM", ["thr"]).attack;
  assert.deepEqual([javelin.type, javelin.ability, javelin.weapon.melee], ["ranged", undefined, true]);
  const dart = thrown("simpleR", ["fin", "thr"], {value: 20, long: 60, units: "ft"}).attack;
  assert.equal(dart.weapon.melee, undefined, "a Dart is a ranged weapon");
  const dagger = thrown("simpleM", ["fin", "lgt", "thr"], {value: 20, long: 60, units: "ft"}).attack;
  const longbow = thrown("martialR", ["two"], {value: 150, long: 600, units: "ft"}).attack;
  // A melee weapon's own melee attack gets a (Thrown) Action beside it, a melee weapon too.
  const handaxe = convertItem({...weapon, system: {...weapon.system, type: {value: "simpleM"}, properties: ["lgt", "thr"],
    range: {value: 20, long: 60, units: "ft"}}}).items;
  // One dnd5e leaves untyped is melee within its reach, thrown beside it; not beside a ranged attack of its own.
  const untyped = (...attacks) => convertItem({...weapon, system: {...weapon.system, type: {value: "simpleM"}, properties: ["thr", "ver"],
    range: {value: 30, long: 120, units: "ft"}, activities: Object.fromEntries(attacks.map(([name, type], sort) => [name, activity("attack",
      {_id: `act${name}`.padEnd(16, "0"), name, sort, range: {override: false}, attack: {ability: "", bonus: "", type: {value: type, classification: "weapon"}},
        damage: {includeBase: true, parts: []}})]))}}).items.map(item => [item.name, item.system.definition.attack.type, item.system.definition.range.type]);
  assert.deepEqual(untyped(["", ""]), [["Test Sword", "melee", "reach"], ["Test Sword (Thrown)", "ranged", "ranged"], ["Test Sword (Two-Handed)", "melee", "reach"]]);
  assert.deepEqual(untyped(["Attack", ""], ["Hurl", "ranged"]), [["Test Sword (Attack)", "melee", "reach"],
    ["Test Sword (Attack) (Two-Handed)", "melee", "reach"], ["Test Sword (Hurl)", "ranged", "ranged"]]);
  assert.deepEqual([handaxe.at(-1).name, handaxe.at(-1).system.definition.attack.type, handaxe.at(-1).system.definition.attack.weapon.melee],
    ["Test Sword (Thrown)", "ranged", true]);
  // A damage part's `@mod` is its attack's ability: Might for a melee weapon thrown.
  const modded = thrown("simpleM", ["thr"], undefined, [{custom: {enabled: true, formula: "1d4 + @mod"}, types: ["piercing"]}]);
  assert.match(JSON.stringify(modded.damage), /"ability-modifier","ability":"might"/u);

  // An Ogre (Might 19, Agility 8, CR 2) throws its Javelin at +6, not +1; its damage adds the same +4.
  const ogre = {id: "ogre", system: {details: {threat: 2}, abilities: {might: {value: 19}, agility: {value: 8}}}};
  assert.deepEqual(["ability", "abilityModifier", "totalModifier"].map(key => resolveActorAttackStatistic(ogre, javelin)[key]), ["might", 4, 6]);
  const rogue = {system: {abilities: {might: {value: 8}, agility: {value: 18}}}};
  assert.equal(attackAbility(rogue, javelin), "might");
  assert.equal(attackAbility(rogue, dagger), "agility", "a thrown Dagger takes the better");
  assert.equal(attackAbility(ogre, dagger), "might");
  assert.equal(attackAbility(rogue, dart), "agility");
  assert.equal(attackAbility(ogre, longbow), "agility", "a Longbow");
  assert.equal(attackAbility(ogre, {...javelin, ability: "agility"}), "agility", "an ability of its own still decides");

  // A Monk (Might 10, Agility 18) throwing a Javelin: a Monk weapon still, so Martial Arts' Dexterity applies; a Dart is not one.
  const feature = srdItem("martial-arts-phbmnkMartialArt");
  const dexterity = feature.system.ruleElements.find(rule => rule.id === "martial-arts-dexterity-attack");
  const seen = [];
  const monk = {system: {abilities: {might: {value: 10}, agility: {value: 18}}}, getStatistic: () => ({totalModifier: 0}),
    getRollOutcomes: () => [], flags: {}, getExtraDamage: (_domains, {tags}) => { seen.push(tags); return []; }};
  actionCombatStatistics(monk, {id: "javelin", tags: [], attack: javelin, damage: [{id: "base", expression: {type: "dice", number: 1, faces: 6},
    damageType: "piercing", provenance: "weapon-base"}]});
  assert.ok(seen[0].includes("melee-weapon"));
  assert.equal(evaluatePredicate(dexterity.predicate, {tags: seen[0]}).ok, true);
  assert.equal(evaluatePredicate(dexterity.predicate, {tags: ["ranged", "category:simple", "finesse", "thrown", "might"]}).ok, false, "a Dart");
});

test("an area save spell: a sphere, the spell save DC, half on a success, and a slot of its level or higher that scales", () => {
  const [item] = convertItem(burst).items;
  valid(item);
  const definition = item.system.definition;
  assert.deepEqual(definition.area, {shape: "radial", size: {value: 20, unit: "ft"}});
  const template = type => convertItem({...burst, system: {...burst.system, target: {...burst.system.target,
    template: {type, size: "10", height: "40", units: "ft"}}}}).items[0].system.definition.area;
  assert.deepEqual(template("cylinder"), {shape: "radial", size: {value: 10, unit: "ft"}, height: {value: 40, unit: "ft"}}, "a Cylinder's height");
  // A circle lies on the ground only where its text says so (Earthquake); else it is a Sphere (Storm of Vengeance's cloud).
  const described = (type, text, height = "") => convertItem({...burst, system: {...burst.system, description: {value: `<p>${text}</p>`},
    target: {...burst.system.target, template: {type, size: "20", height, units: "ft"}}}}).items[0].system.definition.area.height;
  assert.equal(template("circle").height, undefined, "a circle under a cloud is a Sphere");
  assert.deepEqual(described("circle", "Each creature on the ground in the area makes a Dexterity saving throw."), {value: 0, unit: "ft"},
    "a circle on the ground");
  // A Cylinder whose dnd5e height is blank takes its text's (Sleet Storm, Ice Storm); a written one wins.
  assert.deepEqual(described("cylinder", "Sleet falls in a 40-foot-tall, 20-foot-radius Cylinder."), {value: 40, unit: "ft"});
  assert.deepEqual(described("sphere", "Ice pounds in a 20-foot-radius, 40-foot-high Cylinder."), {value: 40, unit: "ft"});
  assert.deepEqual(described("cylinder", "A 40-foot-tall Cylinder.", "30"), {value: 30, unit: "ft"});
  assert.equal(described("sphere", "A 20-foot-radius Sphere."), undefined);
  // "Each creature of your choice in" it: its user leaves creatures out of its targets (Q105 (b)); a plain "each creature"
  // does not (Q74).
  const worded = text => {
    const converted = convertItem({...burst, system: {...burst.system, description: {value: `<p>${text}</p>`}}}).items[0];
    valid(converted);
    return converted.system.definition.targeting;
  };
  const chosen = {type: "area", refinementPolicy: {requiresSelection: true}};
  assert.deepEqual(worded("Each creature of your choice in a 5-foot-radius Sphere must succeed on a Wisdom saving throw."), chosen);
  assert.deepEqual(worded("Each creature of your choice within 30 feet of you must succeed on a DC 15 Wisdom saving throw."), chosen);
  assert.deepEqual(worded("You alter time around up to six creatures of your choice in a 40-foot Cube within range."),
    {...chosen, count: 6}, "Slow: at most six of them");
  assert.deepEqual(worded("Each creature in a 20-foot-radius Sphere makes a Dexterity saving throw."), {type: "area"});
  assert.deepEqual(worded("Each creature of your choice in range makes a Charisma saving throw."), {type: "area"}, "not an area's wording");
  assert.equal(definition.save.ability, "agility");
  assert.deepEqual(definition.damage[0].saveOutcomePolicy, {success: "half", failure: "full"});
  assert.deepEqual(definition.configuration[0].cost.anyOf.map(branch => branch[0].capability), [3, 4, 5, 6, 7, 8, 9].map(level => `spell-slot.${level}`));
  assert.deepEqual(definition.configuration[0].effects, [{type: "scaleDamage", levelChoiceId: "spell-slot", baseLevel: 3,
    componentIds: ["damage-1"], dice: {number: 1, faces: 6}}]);
  assert.equal(item.img, "icons/svg/item-bag.svg", "a dnd5e system icon is not used");
});

test("an attack cantrip, a healing spell and a class feature with uses", () => {
  const cantrip = convertItem(bolt);
  valid(cantrip.items[0]);
  assert.equal(cantrip.items[0].system.definition.attack.statistic, "spell");
  assert.equal(cantrip.items[0].system.definition.configuration, undefined, "a cantrip spends no slot");
  assert.deepEqual(cantrip.items[0].system.definition.damage[0].expression, {type: "table", key: {type: "character-level"},
    rows: {1: {type: "dice", number: 1, faces: 10}, 5: {type: "dice", number: 2, faces: 10}, 11: {type: "dice", number: 3, faces: 10},
      17: {type: "dice", number: 4, faces: 10}}}, "a cantrip's dice grow at levels 5, 11 and 17");
  assert.deepEqual(cantrip.notes, []);

  const heal = convertItem(mend);
  valid(heal.items[0]);
  assert.deepEqual(heal.items[0].system.definition.healing[0].expression, {type: "add", terms: [{type: "dice", number: 2, faces: 8},
    {type: "spellcasting-modifier"}]});
  assert.deepEqual(heal.notes, []);
  assert.deepEqual(heal.items[0].system.definition.configuration[0].effects, [{type: "scaleHealing", levelChoiceId: "spell-slot", baseLevel: 1,
    componentIds: ["healing-1"], dice: {number: 2, faces: 8}}], "2d8 more healing per slot level above 1st");

  const scales = scaleTables([{name: "Fighter", system: {identifier: "fighter", advancement: {x: {type: "ScaleValue", title: "Second Wind",
    configuration: {identifier: "", type: "number", scale: {1: {value: 2}, 4: {value: 3}, 10: {value: 4}}}}}}}]);
  const wind = convertItem(secondWind, {scales});
  valid(wind.items[0]);
  assert.deepEqual(wind.items[0].system.definition.costs.allOf, [{capability: "bonus-action", amount: 1}, {capability: "test-wind", amount: 1}]);
  assert.deepEqual(wind.items[0].system.definition.targeting, {type: "self"});
  assert.deepEqual(wind.items[0].system.ruleElements, [{schemaVersion: 1, id: "test-wind-uses", type: "GrantResource",
    data: {resourceId: "test-wind", label: "Test Wind", maximum: {type: "table", key: {type: "class-level", class: "fighter"},
      rows: {1: 2, 4: 3, 10: 4}}, recovery: "longRest", regain: {shortRest: 1}}}], "all on a long rest, one on a short rest");
  assert.deepEqual(wind.notes, []);
  const wand = {...secondWind, system: {...secondWind.system, uses: {max: "7", recovery: [{period: "dawn", type: "formula", formula: "1d6 + 1"}]}}};
  assert.deepEqual(convertItem(wand, {scales}).items[0].system.ruleElements[0].data, {resourceId: "test-wind", label: "Test Wind",
    maximum: {type: "constant", value: 7}, recovery: "none", regain: {longRest: {type: "add", terms: [{type: "dice", number: 1, faces: 6},
      {type: "constant", value: 1}]}}}, "a wand's 1d6 + 1 charges at dawn");
  // No recovery in its data: its text's full refill, else none.
  const told = (text, recovery=[]) => convertItem({...secondWind, system: {...secondWind.system, uses: {max: "2", recovery},
    description: {value: `<p>${text}</p>`}}}, {scales}).items[0].system.ruleElements[0].data.recovery;
  assert.equal(told("You can use this feature twice, and you regain all expended uses when you finish a long rest."), "longRest");
  assert.equal(told("You regain all expended uses of it when you finish a Short or Long Rest."), "shortRest");
  assert.equal(told("You regain all your expended Focus dice when you finish a Short Rest."), "shortRest");
  assert.equal(told("You regain one expended use when you finish a Long Rest."), "none", "a partial refill is not a full one");
  assert.equal(told("You regain all expended uses when you finish a long rest.", [{period: "dawn", type: "formula", formula: "1"}]), "none",
    "its data's recovery wins over its text");
  // "Can't do so again until you finish a Rest" is a single use's rest, never a larger pool's whose text says it of one of
  // its powers (2024 Psionic Power: one die back on a Short Rest, all on a Long Rest, Telekinetic Movement once a rest).
  const once = (max, text) => convertItem({...secondWind, system: {...secondWind.system, uses: {max, recovery: []},
    description: {value: `<p>${text}</p>`}}}, {scales}).items[0].system.ruleElements[0].data.recovery;
  assert.equal(once("1", "Once you use this feature, you can't do so again until you finish a Long Rest."), "longRest");
  assert.equal(once("4", "You regain one of your expended Psionic Energy Dice when you finish a Short Rest, and you regain all of them "
    + "when you finish a Long Rest. Once you take this action, you can't do so again until you finish a Short or Long Rest."), "none",
    "a pool of four keeps its rest by hand");
  // Older dnd5e data beside activities (a Tasha's subclass feature): its period in `per`, a partial refill's formula in `recovery`.
  const legacy = uses => convertItem({...secondWind, system: {...secondWind.system, uses: {max: "2", prompt: true, ...uses}}}, {scales})
    .items[0].system.ruleElements[0].data;
  assert.equal(legacy({per: "lr", recovery: ""}).recovery, "longRest");
  assert.equal(legacy({per: "sr", recovery: ""}).recovery, "shortRest");
  assert.deepEqual([legacy({per: "dawn", recovery: "1d4"}).recovery, legacy({per: "dawn", recovery: "1d4"}).regain],
    ["none", {longRest: {type: "dice", number: 1, faces: 4}}], "a partial refill at dawn");
});

test("what WildPath cannot automate is a manual Action that spends its cost, named, never approximated", () => {
  const paralysis = convertItem(hold);
  valid(paralysis.items[0]);
  assert.deepEqual(paralysis.items[0].system.definition.effects, [{id: "effect-1", type: "condition", conditionId: "paralyzed",
    saveOutcomePolicy: "failure", concentration: true}], "Paralyzed on a failed save, for as long as the caster concentrates");

  // dnd5e's "diseased" has no WildPath condition.
  const held = convertItem({...hold, _id: "testDisease00001", name: "Test Disease",
    effects: [{_id: "paralyze", name: "Diseased", statuses: ["diseased"]}]});
  const [manual] = held.items;
  assert.equal(manual.type, "action");
  assert.deepEqual(manual.system.definition.costs, {allOf: [{capability: "action", amount: 1}]}, "it still costs an Action");
  assert.equal(manual.system.definition.configuration[0].id, "spell-slot", "and spends its slot");
  assert.equal(manual.system.definition.save.ability, "wits", "its save is still rolled (2026-10-18); what follows is by hand");
  assert.equal(validateActionDefinition(manual.system.definition).ok, true);
  assert.ok(held.notes.some(note => /"Diseased" marks its creature only/.test(note)));
  assert.deepEqual(manual.system.definition.effects.map(effect => [effect.type, effect.name, effect.saveOutcomePolicy, effect.concentration]),
    [["effect", "Diseased", "failure", true]], "a creature that fails is marked, by its effect's name, while the caster concentrates");
  assert.ok(held.notes.includes("effect: diseased is not a WildPath condition yet"));

  const tripped = convertItem(trip);
  valid(tripped.items[0]);
  assert.deepEqual(tripped.items[0].system.definition.save, {ability: "might", abilities: ["might", "agility"], dc: {value: 13}},
    "a choice of saves: its target makes the one it is likelier to pass, as the common Grapple and Shove");
  assert.deepEqual(tripped.items[0].system.definition.effects, [{id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]);
  assert.deepEqual(tripped.notes, []);

  assert.deepEqual(formulaExpression("@abilities.str.mod"), {type: "ability-modifier", ability: "might"});
  assert.deepEqual(formulaExpression("max(1, @abilities.cha.mod)"), {type: "max", terms: [{type: "constant", value: 1},
    {type: "ability-modifier", ability: "presence"}]});
  assert.deepEqual(formulaExpression("1d8 + @prof"), {type: "add", terms: [{type: "dice", number: 1, faces: 8}, {type: "proficiency-bonus"}]});
  assert.equal(formulaExpression("@abilities.str.value"), null, "what WildPath cannot read stays out");
  assert.deepEqual(formulaExpression("(max(1,@abilities.wis.mod))d6"), {type: "dice", number: {type: "max", terms: [
    {type: "constant", value: 1}, {type: "ability-modifier", ability: "wits"}]}, faces: 6}, "dice counted by an expression (Stormborn)");
  assert.deepEqual(formulaExpression("(@prof)d4"), {type: "dice", number: {type: "proficiency-bonus"}, faces: 4});
  assert.equal(formulaExpression("(@scaling)d6"), null);
  const scales = {"rogue.sneak-attack": {1: {number: 1, faces: 6}, 3: {number: 2, faces: 6}}, "monk.martial-arts": {1: {number: 1, faces: 6}, 5: {number: 1, faces: 8}}};
  assert.deepEqual(formulaExpression("@scale.rogue.sneak-attack", {scales}), {type: "table", key: {type: "class-level", class: "rogue"},
    rows: {1: {type: "dice", number: 1, faces: 6}, 3: {type: "dice", number: 2, faces: 6}}});
  assert.deepEqual(formulaExpression("1@scale.monk.martial-arts.die + @mod", {scales, ability: "agility"}).terms[1],
    {type: "ability-modifier", ability: "agility"});
  assert.deepEqual(formulaExpression("@prof"), {type: "proficiency-bonus"});
  assert.deepEqual(formulaExpression("@mod", {ability: "might"}), {type: "ability-modifier", ability: "might"});
});

test("descriptions are the source's own text with dnd5e's enrichers resolved", () => {
  const names = {pageId: "Conditions"};
  const text = describe({system: {description: {value: "<p>[[lookup @labels.description.affects capitalize]] in a [[lookup @labels.description.template]] "
    + "makes a [[/save dex format=long]]; see @UUID[Compendium.dnd5e.content24.JournalEntry.x.JournalEntryPage.pageId] and &Reference[prone]. "
    + "@Embed[Compendium.dnd5e.content24.JournalEntry.x]Roll [[/r 1d4]] or @UUID[Item.y]{the wand}.</p>"},
  target: {template: {type: "sphere", size: "20"}, affects: {type: "creature"}}, activities: {}}}, {names});
  assert.equal(text, "<p>Each creature in a 20-foot-radius Sphere makes a Dexterity saving throw; see Conditions and Prone. Roll 1d4 or the wand.</p>");
});

test("a rule reference shows dnd5e's rule page name, not its glued key (live 11: Sleet Storm's Heavilyobscured)", () => {
  const names = nameIndex([{_id: "rules", name: "Rules", pages: [{_id: "p1", name: "Heavily Obscured"}, {_id: "p2", name: "Difficult Terrain"},
    {_id: "p3", name: "Total Cover"}]}]);
  const text = html => describe({system: {description: {value: `<p>${html}</p>`}, activities: {}}}, {names});
  assert.equal(text("The area is &amp;Reference[heavilyobscured]; the ground is &amp;Reference[difficultterrain apply=false]."),
    "<p>The area is Heavily Obscured; the ground is Difficult Terrain.</p>");
  assert.equal(text("&Reference[Total Cover], &Reference[rule=heavilyobscured] and &Reference[prone]{Prone!}."),
    "<p>Total Cover, Heavily Obscured and Prone!.</p>", "every word of a spaced key, a typed key, a label as written");
  assert.equal(text("&Reference[LightlyObscured], &Reference[Bright Light] and &Reference[blinded apply=false]."),
    "<p>Lightly Obscured, Bright Light and Blinded.</p>", "without its page: its own words, split where dnd5e capitalizes them");
});

test("checks and saves read as dnd5e renders them: the sentence's own 'check', and a DC formula resolved or left out (live 11, CS-8)", () => {
  const check = {type: "check", check: {ability: "dex", associated: ["slt"], dc: {calculation: "", formula: "12"}}};
  const save = {type: "save", save: {ability: ["con"], dc: {calculation: "", formula: "15"}}};
  const text = (html, creature=null) => describe({system: {description: {value: `<p>${html}</p>`}, activities: {a: check, b: save}}}, {creature});
  assert.equal(text("make an [[/check ability=int skill=arc dc=@attributes.spell.dc]] check against your spell save DC"),
    "<p>make an Intelligence (Arcana) check against your spell save DC</p>", "a spell on its own has no DC to show");
  assert.equal(text("[[/check prc 15]] check, [[/skill ath 10]], [[/check ability=str skill=ath format=long]] and [[/check format=long]]."),
    "<p>DC 15 Wisdom (Perception) check, DC 10 Strength (Athletics), Strength (Athletics) check and DC 12 Dexterity (Sleight of Hand) check.</p>",
    "a skill's own ability, a DC given by place, 'check' only in the long format, the check activity when nothing is named");
  assert.equal(text("another [[/save ability=wis dc=@attributes.spell.dc]] saving throw, a [[/save con 20]] saving throw, a [[/save format=long]]."),
    "<p>another Wisdom saving throw, a DC 20 Constitution saving throw, a DC 15 Constitution saving throw.</p>",
    "a named ability keeps the save activity's DC out; an unnamed one is the activity's");
  const creature = {spellDC: 14, saveDC: ability => ({value: {str: 16}[ability] ?? 10}), passive: skill => ({ath: 13}[skill] ?? 10)};
  assert.equal(text("a [[/check ability=int skill=arc dc=@attributes.spell.dc]] check, a [[/check ability=cha skill=per dc=@abilities.str.dc]] "
    + "check, a [[/check ath dc=@skills.ath.passive format=long]], a [[/save ability=wis dc=@attributes.spell.dc]] saving throw", creature),
  "<p>a DC 14 Intelligence (Arcana) check, a DC 16 Charisma (Persuasion) check, a DC 13 Strength (Athletics) check, a DC 14 Wisdom saving throw</p>",
  "a creature's spell save DC, an ability's DC and a passive skill");
  // A vehicle's items get a creature with only its name and items: a formula DC is left out rather than thrown on.
  assert.equal(text("a [[/check ability=cha skill=per dc=@abilities.str.dc]] check, a [[/check ath dc=@skills.ath.passive]] check, "
    + "a [[/save ability=wis dc=@attributes.spell.dc]] saving throw", {name: "Galley", itemNames: {}}),
  "<p>a Charisma (Persuasion) check, a Strength (Athletics) check, a Wisdom saving throw</p>", "a vehicle's partial creature");
});

test("a check's tool is named by its base item, given by place too (SRD Manacles: [[/tool thief dex 15]])", () => {
  const names = nameIndex([{_id: "phbtulThievesToo", name: "Thieves' Tools", type: "tool", system: {type: {baseItem: "thief"}}}]);
  const text = html => describe({system: {description: {value: `<p>${html}</p>`}, activities: {}}}, {names});
  assert.equal(text("a successful [[/tool thief dex 15]] check, a [[/check ability=dex tool=thief format=long]]"),
    "<p>a successful DC 15 Dexterity (Thieves' Tools) check, a Dexterity (Thieves' Tools) check</p>");
});

test("a mistyped reference does not run on into the next sentence (SRD Black Dragons' &Reference[Concentration})", () => {
  const names = nameIndex([{_id: "rules", name: "Rules", pages: [{_id: "p1", name: "Concentration"}, {_id: "p2", name: "Restrained"}]}]);
  const text = describe({system: {description: {value: "<p>maintain &amp;Reference[Concentration} until the end of its next turn.</p>"
    + "<p><em>Failure or Success:</em> The [[lookup @name lowercase]]{monster} can't take this action again; it is &Reference[Restrained apply].</p>"},
  activities: {}}}, {names, creature: {name: "Adult Black Dragon", itemNames: {}}});
  assert.equal(text, "<p>maintain Concentration until the end of its next turn.</p><p><em>Failure or Success:</em> The adult black dragon can't take "
    + "this action again; it is Restrained.</p>", "a stray word after a rule's name keeps the rule's page");
});

test("an inline damage formula is described as written, not as the first activity's damage (Earthquake's 50 to structures)", () => {
  const collapse = {type: "save", damage: {parts: [{number: 12, denomination: 6, types: ["bludgeoning"]}]}};
  const quake = html => describe({system: {description: {value: html}, activities: {a: collapse}}});
  assert.equal(quake("<p>The tremor deals [[/damage 50 type=bludgeoning]] damage.</p>"), "<p>The tremor deals 50 Bludgeoning damage.</p>");
  assert.equal(quake("<p>[[/damage 2d8 average type=piercing]], [[/damage 1d6 force]].</p>"), "<p>9 (2d8) Piercing, 1d6 Force.</p>");
  assert.equal(quake("<p>[[/damage average]], [[/damage 5d10 type=psyhic]], [[/damage (@item.level + 2)d8 type=acid]].</p>"),
    "<p>42 (12d6) Bludgeoning, 12d6 Bludgeoning, 12d6 Bludgeoning.</p>", "no formula, a misspelled type or an unread formula keeps the activity's");
});

test("a creature: proficient saves, its stat block's text with its numbers, and its passive and manual abilities", () => {
  const scimitar = {...weapon, _id: "scimitar00000001", name: "Scimitar", system: {...weapon.system, properties: ["fin"],
    damage: {base: {number: 1, denomination: 6, types: ["slashing"]}},
    description: {value: "<p>[[/attack extended]]. [[/damage average extended]].</p>"}}};
  const multiattack = {_id: "multiattack00001", name: "Multiattack", type: "feat", system: {source: SRD,
    description: {value: "<p>The [[lookup @name lowercase]]{monster} makes two attacks, using [[/item .scimitar00000001]].</p>"},
    activities: {a: activity("utility")}}};
  const pack = {_id: "packTactics00001", name: "Pack Tactics", type: "feat", system: {source: SRD, description: {value: "<p>Advantage.</p>"},
    activities: {}}};
  const captain = {_id: "captain000000001", name: "Bandit Captain", type: "npc", system: {source: SRD, details: {cr: 2},
    abilities: {str: {value: 15, proficient: 1}, dex: {value: 16, proficient: 1}, con: {value: 14}, int: {value: 14}, wis: {value: 11, proficient: 1},
      cha: {value: 14}}, attributes: {hp: {max: 52}, movement: {walk: "30"}, ac: {calc: "natural", flat: 15}}, traits: {size: "med"}},
    items: [scimitar, multiattack, pack]};
  const {actor} = convertActor(captain);
  assert.deepEqual(Object.entries(actor.system.abilities).filter(([, ability]) => ability.saveProficient).map(([key]) => key),
    ["might", "agility", "wits"]);
  const byName = name => actor.items.find(item => item.name === name);
  assert.equal(byName("Scimitar").system.description, "<p>Melee Attack Roll: +5, reach 5 ft. Hit: 6 (1d6 + 3) Slashing damage.</p>");
  assert.equal(byName("Multiattack").type, "action", "Multiattack is used: a manual Action costing an Action");
  assert.equal(byName("Multiattack").system.description, "<p>The bandit captain makes two attacks, using Scimitar.</p>");
  assert.equal(byName("Pack Tactics").type, "feature", "a passive ability is a feature with its text");
  assert.equal(byName("Pack Tactics").system.description, "<p>Advantage.</p>");

  const golem = convertActor({...captain, _id: "golem00000000001", name: "Golem", items: [], system: {...captain.system,
    traits: {size: "lg", dv: {value: ["thunder"]}, ci: {value: ["charmed", "petrified", "diseased"]}}}});
  const rules = golem.actor.items.find(item => item.name === "Traits").system.ruleElements;
  assert.deepEqual(rules.filter(rule => ["GrantVulnerability", "ConditionImmunity"].includes(rule.type)).map(rule => rule.data),
    [{damageTypes: ["thunder"]}, {conditions: ["charmed", "petrified"]}]);
  assert.ok(golem.notes.includes("condition immunities (diseased) not converted"));
});

test("a condition immunity reads Surprised, Bleeding and transformed, beside the conditions (gap cond-map)", () => {
  assertReads(immuneConditions, {none: [], reads: [
    {name: "a constructed servant's", text: ["surprised"], expected: ["surprised"]},
    {name: "a vehicle's", text: ["bleeding", "diseased", "surprised", "transformed"], expected: ["bleeding", "surprised", "transformed"]},
    {name: "Nature's Ward's poison", text: ["poison", "charmed"], expected: ["poisoned", "charmed"]}
  ], misses: [
    {name: "diseased alone", text: ["diseased"]},
    {name: "an unknown id", text: ["befuddled"]}
  ]});
  // A vehicle-like stat block: the three reach its ConditionImmunity; diseased alone keeps its note.
  const mortar = convertActor({_id: "mortar0000000001", name: "Flying Bowl", type: "npc", items: [], system: {source: SRD,
    details: {cr: 1}, abilities: {}, attributes: {hp: {max: 20}, movement: {fly: "60"}, ac: {calc: "flat", flat: 15}},
    traits: {size: "sm", ci: {value: ["bleeding", "diseased", "surprised", "transformed"]}}}});
  const rules = mortar.actor.items.find(item => item.name === "Traits").system.ruleElements;
  assert.deepEqual(rules.find(rule => rule.type === "ConditionImmunity").data, {conditions: ["bleeding", "surprised", "transformed"]});
  assert.ok(mortar.notes.includes("condition immunities (diseased) not converted"));
  assert.ok(!mortar.notes.some(note => /surprised|bleeding|transformed/u.test(note)));
});

test("a stat block's save adds its @mod as dnd5e resolves it (live 9, 1e); a thrown melee weapon's text gives its reach and range", () => {
  // A Couatl-like creature: Strength 16, Dexterity 20, Charisma 14, no spellcasting.
  const save = (id, dc, ability=["str"]) => ({_id: id, name: id, type: "feat", system: {source: SRD,
    description: {value: "<p><em>Failure:</em> [[/damage average]] damage.</p>"}, activities: {a: activity("save", {save: {ability, dc},
      damage: {onSave: "none", parts: [{number: 1, denomination: 6, bonus: "@mod", types: ["bludgeoning"]}]}})}}});
  const creature = {_id: "couatl0000000001", name: "Couatl", type: "npc", system: {source: SRD, details: {cr: 4},
    abilities: {str: {value: 16}, dex: {value: 20}, con: {value: 10}, int: {value: 10}, wis: {value: 10}, cha: {value: 14}},
    attributes: {hp: {max: 60}, movement: {walk: "30"}, ac: {calc: "natural", flat: 15}}, traits: {size: "lg"}},
    items: [save("constrict", {calculation: "dex", formula: ""}), save("mockery", {calculation: "", formula: "12"}, ["cha"]),
      save("spellish", {calculation: "spellcasting", formula: ""})]};
  const {actor} = convertActor(creature);
  const byName = name => actor.items.find(item => item.name === name);
  const modOf = name => byName(name).system.definition.damage[0].expression.terms[1];
  assert.deepEqual(modOf("constrict"), {type: "ability-modifier", ability: "agility"}, "its DC's ability, not its save's");
  assert.equal(byName("constrict").system.description, "<p><em>Failure:</em> 8 (1d6 + 5) Bludgeoning damage.</p>", "the text says the same");
  assert.deepEqual(modOf("mockery"), {type: "ability-modifier", ability: "presence"}, "no DC ability: its first save's");
  assert.equal(byName("mockery").system.description, "<p><em>Failure:</em> 5 (1d6 + 2) Bludgeoning damage.</p>");
  assert.deepEqual(modOf("spellish"), {type: "spellcasting-modifier"}, "a spellcasting DC: its caster's");
  // A spell's save stays on the spellcasting modifier whatever its DC.
  const spellSave = convertItem({...burst, system: {...burst.system, activities: {a: activity("save", {save: {ability: "dex",
    dc: {calculation: "con", formula: ""}}, damage: {onSave: "half", parts: [{number: 8, denomination: 6, bonus: "@mod", types: ["fire"]}]}})}}});
  assert.match(JSON.stringify(spellSave.items[0].system.definition.damage), /"spellcasting-modifier"/u);
  assert.doesNotMatch(JSON.stringify(spellSave.items[0].system.definition.damage), /"ability-modifier"/u);

  // dnd5e's range label: a thrown Melee weapon is a Melee or Ranged attack, its reach 5 ft (not its thrown 30) or its range.
  const thrown = (type, properties, range) => convertItem({...weapon, system: {...weapon.system, type: {value: type}, properties, range,
    description: {value: "<p>[[/attack extended]].</p>"}, activities: {a: activity("attack", {range: {value: String(range.value), units: "ft",
      override: false}, attack: {ability: "", bonus: "", type: {value: "", classification: "weapon"}}, damage: {includeBase: true, parts: []}})}}})
    .items[0].system.description;
  assert.equal(thrown("simpleM", ["thr"], {value: 30, long: 120, units: "ft", reach: null}),
    "<p>Melee or Ranged Attack Roll: reach 5 ft or range 30/120 ft.</p>");
  assert.equal(thrown("simpleR", ["fin", "thr"], {value: 20, long: 60, units: "ft", reach: null}), "<p>Ranged Attack Roll: range 20/60 ft.</p>");
  assert.equal(thrown("martialM", [], {value: null, long: null, units: "ft", reach: 10}), "<p>Melee Attack Roll: reach 10 ft.</p>");
  // dnd5e's weaponTypeMap makes a siege weapon Ranged only.
  assert.equal(thrown("siege", [], {value: 120, long: 480, units: "ft", reach: null}), "<p>Ranged Attack Roll: range 120/480 ft.</p>");
});

test("a book package keeps its art, and its script refuses to write inside the repository", () => {
  const owned = {_id: "goblinWarrior001", name: "Goblin", type: "npc", img: "modules/book/art/goblin.webp",
    prototypeToken: {texture: {src: "modules/book/tokens/goblin-*.webp"}, randomImg: true},
    system: {source: {license: "", rules: "2024"}, details: {cr: 0.25}, abilities: {}, attributes: {hp: {max: 10}}}, items: []};
  assert.equal(convertActor(owned).ok, false, "without the book's licence check it is not converted as SRD");
  const {actor} = convertActor(owned, {licensed: () => true, book: "Monster Manual", images: ["icons/", "modules/book/"]});
  assert.equal(actor.img, "modules/book/art/goblin.webp");
  assert.deepEqual(actor.prototypeToken.texture, {src: "modules/book/tokens/goblin-*.webp"});
  assert.equal(actor.prototypeToken.randomImg, true);
  assert.equal(actor.flags.wildpath.source.book, "Monster Manual");
  assert.throws(() => execFileSync(process.execPath, ["scripts/content/convert-dnd5e-module.mjs", "dnd-monster-manual", "--data", "test"],
    {stdio: "pipe"}), /inside this repository/);
});

test("a creature's token keeps the light dnd5e gives it, and one that sheds none gets no light", () => {
  const creature = light => convertActor({_id: "lightCreature001", name: "Light", type: "npc", prototypeToken: {light},
    system: {source: {license: "CC-BY-4.0", rules: "2024"}, details: {cr: 0}, abilities: {}, attributes: {hp: {max: 1}}}, items: []}).actor;
  const flame = {negative: false, alpha: 0.3, angle: 360, bright: 20, color: "#ff810a", coloration: 1, dim: 40, luminosity: 0.5,
    animation: {type: "flame", speed: 1, intensity: 3, reverse: false}, darkness: {min: 0, max: 1}};
  assert.deepEqual(creature(flame).prototypeToken.light,
    {bright: 20, dim: 40, color: "#ff810a", alpha: 0.3, animation: {type: "flame", speed: 1, intensity: 3, reverse: false}});
  // Dim light alone, no colour and no animation (Foundry's defaults stand).
  assert.deepEqual(creature({...flame, bright: 0, dim: 10, color: null, animation: {type: null, speed: 5}}).prototypeToken.light,
    {bright: 0, dim: 10, alpha: 0.3});
  assert.equal("light" in creature({...flame, bright: 0, dim: 0}).prototypeToken, false);
  assert.equal("light" in creature(undefined).prototypeToken, false);
  // dnd5e's 0.25-foot glow (the Floating Disk's) is decoration, not light a rule gives.
  assert.equal("light" in creature({...flame, bright: 0.25, dim: 0}).prototypeToken, false);
  // A passive trait that sheds light is a GrantLight, which a creature transformed into it gets too; one with an Action is
  // that Action's.
  const trait = activities => convertItem({_id: "testIllumination", name: "Illumination", type: "feat", img: "icons/svg/item-bag.svg",
    system: {source: SRD, identifier: "illumination", type: {value: "monster"}, activities, description:
      {value: "<p>The elemental sheds Bright Light in a 30-foot radius and Dim Light for an additional 30 feet.</p>"}}, effects: []}).items;
  assert.deepEqual(trait({}).map(item => item.system.ruleElements),
    [[{schemaVersion: 1, id: "illumination-light", type: "GrantLight", data: {bright: 30, dim: 60}}]]);
  assert.equal(trait({glow: {_id: "glow", type: "utility", activation: {type: "bonus"}}}).flatMap(item => item.system.ruleElements)
    .some(rule => rule.id === "illumination-light"), false);
  // The SRD's Light (the cantrip's and Continual Flame's summon) sheds 20 feet of bright light and 20 more of dim.
  const light = packed("srd-creatures", "light-phbsplLight00000");
  assert.equal(light.prototypeToken.light.bright, 20);
  assert.equal(light.prototypeToken.light.dim, 40);
  const elemental = packed("srd-creatures", "fire-elemental-mmFireElemental0");
  assert.deepEqual(elemental.items.find(item => item.name === "Illumination").system.ruleElements.map(rule => rule.data), [{bright: 30, dim: 60}]);
});

test("older dnd5e data (2014 modules, before activities) converts like the current format", () => {
  const legacy = {source: {license: "", rules: "2014"}};
  const own = {licensed: () => true, book: "A 2014 book"};
  const claw = {_id: "legacyClaw000001", name: "Claw", type: "weapon", system: {...legacy, actionType: "mwak", activation: {type: "action", cost: 1},
    range: {value: 5, units: "ft"}, properties: {fin: true}, damage: {parts: [["1d8 + @mod", "slashing"], ["1d6", "poison"]]}}};
  const [weaponAction] = convertItem(claw, own).items;
  assert.equal(validateActionDefinition(weaponAction.system.definition).ok, true);
  assert.deepEqual(weaponAction.system.definition.damage.map(entry => [entry.provenance, entry.damageType]), [["weapon-base", "slashing"], ["additional", "poison"]]);
  assert.deepEqual(weaponAction.system.definition.attack.properties, ["finesse"]);

  const breath = {_id: "legacyBreath0001", name: "Fire Breath", type: "feat", system: {...legacy, actionType: "save", activation: {type: "action", cost: 1},
    target: {value: 30, units: "ft", type: "cone"}, range: {units: "self"}, recharge: {value: 5}, uses: {},
    save: {ability: "dex", dc: 13, scaling: "flat"}, damage: {parts: [["7d6", "fire"]]}}};
  const result = convertItem(breath, own);
  const definition = result.items[0].system.definition;
  assert.deepEqual([definition.area.shape, definition.area.size.value, definition.save.dc.value], ["cone", 30, 13]);
  assert.deepEqual(definition.damage[0].saveOutcomePolicy, {success: "half", failure: "full"});
  assert.deepEqual(result.items[0].system.ruleElements[0].data, {resourceId: "fire-breath", label: "Fire Breath",
    maximum: {type: "constant", value: 1}, recovery: "none", recharge: 5}, "Recharge 5-6, rolled at the start of each turn");

  const bolt = upgradeLegacy({_id: "legacyBolt000001", name: "Bolt", type: "spell", system: {...legacy, level: 0, actionType: "rsak",
    activation: {type: "action", cost: 1}, range: {value: 120, units: "ft"}, scaling: {mode: "cantrip"}, damage: {parts: [["1d10", "fire"]]}}});
  assert.deepEqual(bolt.system.activities.legacy.damage.parts[0].scaling, {mode: "whole"});
  // Its uses' `per` and a partial refill's `recovery` read as an activities-era item's are (legacyRecovery).
  const wand = uses => convertItem({_id: "legacyWand000001", name: "Wand", type: "consumable", system: {...legacy, actionType: "util",
    activation: {type: "action", cost: 1}, uses}}, own).items[0].system.ruleElements[0].data;
  assert.deepEqual([wand({max: 7, per: "dawn", recovery: "1d6+1"}).recovery, wand({max: 7, per: "dawn", recovery: "1d6+1"}).regain],
    ["none", {longRest: {type: "add", terms: [{type: "dice", number: 1, faces: 6}, {type: "constant", value: 1}]}}], "1d6 + 1 at dawn");
  assert.equal(wand({max: 3, per: "lr", recovery: ""}).recovery, "longRest");
  // A wand or rod filed as a consumable is a thing its owner carries and attunes to, with its Actions; a potion is only its Actions.
  const kept = value => convertItem({_id: "legacyKept000001", name: "Kept", type: "consumable", system: {...legacy, actionType: "util", attunement: "required",
    type: {value}, activation: {type: "action", cost: 1}, uses: {max: 7, per: "dawn", recovery: "1d6+1"}}}, own).items;
  for ( const value of ["wand", "rod"] ) {
    const [gear, action] = kept(value);
    assert.deepEqual([gear.type, gear.system.attunement, gear.flags.wildpath.grants, action.type], ["gear", "required", [action._id], "action"], value);
  }
  assert.deepEqual(kept("potion").map(({type}) => type), ["action"]);
  const cure = convertItem({_id: "legacyCure000001", name: "Cure", type: "spell", system: {...legacy, level: 1, actionType: "heal",
    activation: {type: "action", cost: 1}, range: {units: "touch"}, target: {value: 1, type: "creature"}, preparation: {mode: "prepared"},
    scaling: {mode: "level", formula: "1d8"}, damage: {parts: [["1d8 + @mod", "healing"]]}}}, own);
  assert.deepEqual(cure.items[0].system.definition.configuration[0].effects[0], {type: "scaleHealing", levelChoiceId: "spell-slot", baseLevel: 1,
    componentIds: ["healing-1"], dice: {number: 1, faces: 8}});
  // A constant formula is a flat amount per level (2014 False Life's "5").
  const life = convertItem({_id: "legacyLife000001", name: "Life", type: "spell", system: {...legacy, level: 1, actionType: "heal",
    activation: {type: "action", cost: 1}, range: {units: "self"}, target: {type: "self"}, preparation: {mode: "prepared"},
    scaling: {mode: "level", formula: "5"}, damage: {parts: [["1d4 + 4", "temphp"]]}}}, own);
  assert.deepEqual(life.items[0].system.definition.configuration[0].effects[0], {type: "scaleHealing", levelChoiceId: "spell-slot", baseLevel: 1,
    componentIds: ["healing-1"], bonus: 5});
  // A stat block's legacy Magic Weapon enchants a weapon, as the 2024 spell does.
  const weaponSpell = upgradeLegacy({_id: "legacyMagicWeap1", name: "Magic Weapon", type: "spell", system: {...legacy, identifier: "magic-weapon",
    level: 2, actionType: "util", activation: {type: "bonus", cost: 1}, range: {units: "touch"}, target: {value: 1, type: "object"}}});
  assert.deepEqual(Object.values(weaponSpell.system.activities).map(entry => entry.type), ["enchant"]);

  // A passive trait (neither an action type nor an activation) gets no activity, as in dnd5e's own migration, so it
  // converts like its 2024 form instead of as a "passive or triggered" utility.
  const climbText = {value: "<p>The spider can climb difficult surfaces, including upside down on ceilings, without needing to make an ability check.</p>"};
  const oldClimb = {_id: "legacySpider001", name: "Spider Climb", type: "feat", effects: [], system: {...legacy, description: climbText,
    actionType: "", activation: {type: "", cost: null, condition: ""}, uses: {value: null, max: "", per: null}, damage: {parts: []}}};
  const newClimb = {_id: "legacySpider001", name: "Spider Climb", type: "feat", effects: [], system: {source: {license: "", rules: "2024"},
    description: climbText, activities: {}}};
  assert.deepEqual(upgradeLegacy(oldClimb).system.activities, {});
  const [oldResult, newResult] = [convertItem(oldClimb, own), convertItem(newClimb, own)];
  assert.deepEqual(oldResult.notes, newResult.notes);
  assert.deepEqual(oldResult.notes, []);
  assert.deepEqual([oldResult.items.map(item => item.type), newResult.items.map(item => item.type)], [["feature"], ["feature"]]);
  // A trait whose rule is not converted keeps its by-hand note, though 2014 text writes "advantage" in lower case.
  const keenText = {value: "<p>The lizard has advantage on Dexterity (Stealth) checks made to hide in rocky terrain.</p>"};
  const oldKeen = {...oldClimb, _id: "legacyKeenSens01", name: "Keen Hearing and Smell", system: {...oldClimb.system, description: keenText}};
  const newKeen = {...newClimb, _id: "legacyKeenSens01", name: "Keen Hearing and Smell", system: {...newClimb.system,
    description: {value: keenText.value.replace("advantage", "Advantage")}}};
  assert.deepEqual(convertItem(oldKeen, own).notes, convertItem(newKeen, own).notes);
  assert.deepEqual(convertItem(oldKeen, own).notes, ["silent: its text names a rule that is not converted (by hand)"]);
  // An activation, or a tool, still gets its activity.
  const bonusClimb = upgradeLegacy({...oldClimb, system: {...oldClimb.system, activation: {type: "bonus", cost: 1}}});
  assert.deepEqual(Object.values(bonusClimb.system.activities).map(entry => entry.type), ["utility"]);
  const tool = upgradeLegacy({_id: "legacyTool000001", name: "Tools", type: "tool", effects: [], system: {...legacy, actionType: ""}});
  assert.deepEqual(Object.values(tool.system.activities).map(entry => entry.type), ["utility"]);

  // A feature whose text links an Item of its own name (a subclass also grants that weapon Item) is passive, its use
  // being that Item's; its blank damage stub (`["", ""]`) is no damage and no note (gap read-feature-weapon).
  assertReads(text => linksOwnItem("Spirit Lance", text) || null, {
    reads: [{text: "<p>You call up a [[/item Spirit Lance]]{spirit lance} and attack with it.</p>", expected: true},
      {text: "<p>Make the attack with your [[/item spirit lance ]].</p>", expected: true}],
    misses: [{name: "another Item", text: "<p>You call up a [[/item Spirit Bow]]{spirit bow}.</p>"},
      {name: "no link", text: "<p>You call up a spirit lance and attack with it.</p>"},
      {name: "a link by id", text: "<p>You call up a [[/item .lanceItem000001]]{spirit lance}.</p>"}]});
  const lanceText = {value: "<p>When you take the Attack action, you can call up a [[/item Spirit Lance]]{spirit lance} and attack with it.</p>"};
  const lance = {_id: "legacyLanceFeat1", name: "Spirit Lance", type: "feat", effects: [], system: {...legacy, description: lanceText,
    actionType: "", activation: {type: "action", cost: 1, condition: ""}, range: {value: 60, units: "ft"}, uses: {value: null, max: "", per: null},
    damage: {parts: [["", ""]]}}};
  assert.deepEqual(upgradeLegacy(lance).system.activities, {});
  const lanceResult = convertItem(lance, own);
  assert.deepEqual([lanceResult.items.map(item => item.type), lanceResult.notes], [["feature"], []]);
  // Without the link it stays a utility Action, though its blank stub still adds no damage note.
  const unlinked = convertItem({...lance, system: {...lance.system, description: {value: "<p>You call up a spirit lance.</p>"}}}, own);
  assert.deepEqual([unlinked.items.map(item => item.type), unlinked.notes.filter(note => /custom formula/.test(note))], [["action"], []]);
  assert.ok(unlinked.notes.some(note => note.startsWith("not automated (utility")));
  // A blank stub beside a real part leaves the real part.
  const stubbed = upgradeLegacy({...claw, system: {...claw.system, damage: {parts: [["1d8 + @mod", "slashing"], ["", ""], ["1d6", "poison"]]}}});
  assert.deepEqual(stubbed.system.activities.legacy.damage.parts.map(part => part.custom.formula), ["1d6"]);
});

test("an effect with its own changes becomes a custom effect with the rules they map to, and its duration (G3)", () => {
  const attack = kind => ({key: `system.bonuses.${kind}.attack`, value: "1d4", type: "add"});
  const blessed = {name: "Blessed", system: {changes: [attack("mwak"), attack("rwak"), attack("msak"), attack("rsak"),
    {key: "system.bonuses.abilities.save", value: "1d4", type: "add"}]}};
  assert.deepEqual(effectRules(blessed).map(rule => [rule.type, rule.data.domains, rule.data.valueExpression]), [
    ["Modifier", ["attack"], {type: "dice", number: 1, faces: 4}], ["Modifier", ["save"], {type: "dice", number: 1, faces: 4}]]);
  const notes = [];
  const mixed = effectRules({name: "Mixed", system: {changes: [attack("mwak"), {key: "system.skills.ste.roll.mode", value: "-1", type: "add"},
    {key: "system.traits.ci.value", value: "charmed", type: "add"}, {key: "system.traits.ci.value", value: "diseased", type: "add"},
    {key: "system.attributes.movement.walk", value: "0", type: "override"}, {key: "system.attributes.movement.fly", value: "60", type: "upgrade"},
    {key: "system.attributes.ac.calc", value: "mage", type: "override"}]}}, notes);
  assert.deepEqual(mixed.map(rule => [rule.type, rule.predicate ?? null]), [["Modifier", {tagsAny: ["melee"]}], ["RollMode", null],
    ["ResourceCap", null], ["GrantMovement", null], ["ArmorClass", {wearing: {armor: false}}], ["ConditionImmunity", null]],
    "Mage Armor's AC counts while its creature wears no armor");
  assert.deepEqual(mixed[0].data.domains, ["attack.weapon"], "a melee weapon attack bonus");
  assert.deepEqual(mixed[2].data, {resources: ["walk"], maximum: 0}, "it flies: only its walking Speed is 0");
  assert.deepEqual(mixed[1].data, {domains: ["check.stealth"], mode: "disadvantage"});
  assert.deepEqual(mixed[4].data.value, {type: "add", terms: [{type: "constant", value: 13}, {type: "ability-modifier", ability: "agility"}]},
    "Mage Armor: 13 + Agility modifier while unarmored");
  assert.deepEqual(notes, ['effect: "Mixed" condition immunity diseased not converted']);
  assert.deepEqual(changeValue("-1d4"), {type: "subtract", left: {type: "constant", value: 0}, right: {type: "dice", number: 1, faces: 4}});

  const spell = {_id: "testBless0000001", name: "Test Bless", type: "spell", system: {source: SRD, level: 1, preparation: {mode: "prepared"},
    properties: ["concentration"], activation: {type: "action"}, range: {value: "30", units: "ft"}, target: {affects: {type: "creature", count: "3"}, template: {}},
    activities: {a: activity("utility", {effects: [{_id: "blessed00000001"}]})}},
    effects: [{_id: "blessed00000001", name: "Blessed", img: "bless.webp", ...blessed, duration: {value: 60, units: "seconds", expiry: "turnStart"}}]};
  const converted = convertItem(spell);
  valid(converted.items[0]);
  const [effect] = converted.items[0].system.definition.effects;
  assert.deepEqual([effect.type, effect.name, effect.concentration, effect.duration], ["effect", "Blessed", true,
    {value: 60, units: "seconds", expiry: "turnStart"}]);
  assert.deepEqual(actionDefinitionToResolverInput(converted.items[0].system.definition).targeting.refinementPolicy,
    {minSelections: 1, maxSelections: 3}, "up to three creatures: one is enough");
});

test("healing every so often as time passes (Ring of Regeneration) becomes a time.elapsed Trigger", () => {
  const ring = (condition, description, attunement="required", healing={number: 1, denomination: "6", bonus: "", types: ["healing"],
    custom: {enabled: false}}) => convertItem({_id: "testRegenRing001", name: "Test Ring", type: "equipment", system: {source: SRD,
    type: {value: "ring"}, attunement, description: {value: description}, activities: {a: activity("heal", {name: "",
      activation: {type: "special", condition}, healing})}}}).items;
  const [gear] = ring("Every 10 minutes", "<p>While wearing this ring, you regain 1d6 Hit Points every 10 minutes if you have at least 1 Hit "
    + "Point. If you lose a body part, the ring causes the missing part to regrow.</p>");
  const [rule] = gear.system.ruleElements;
  assert.deepEqual([rule.type, rule.data.event, rule.data.every, rule.data.predicate], ["Trigger", "time.elapsed", {value: 10, units: "minutes"},
    {all: [{equals: {path: "damaged", value: true}}, {not: {equals: {path: "actor.system.resources.health.value", value: 0}}},
      {not: {equals: {path: "owner.system.attunement", value: "required"}}}]}], "while missing Hit Points, at 1 at least, attuned");
  assert.deepEqual([rule.data.action.healing.length, rule.data.action.costs, rule.data.action.targeting], [1, {allOf: []}, {type: "self"}]);
  assert.deepEqual(gear.flags.wildpath.conversion.notes, ["interval: what else its description says is by hand"], "the lost body part");
  const [stone] = ring("once per hour if you have at least 1 Hit Point", "<p>Toss it.</p><p>You regain 15 Hit Points at the end of each hour.</p>",
    "", {number: null, denomination: "", bonus: "15", types: ["healing"], custom: {enabled: false}});
  assert.deepEqual([stone.system.ruleElements[0].data.every, stone.system.ruleElements[0].data.predicate.all.length,
    stone.flags.wildpath.conversion.notes], [{value: 1, units: "hours"}, 2, []], "no attunement: missing Hit Points, at 1 at least");
  const plain = ring("", "<p>You regain 1d6 Hit Points.</p>");
  assert.ok(!plain.some(item => item.system.ruleElements?.some(entry => entry.data?.event === "time.elapsed")), "no interval words: as before");
});

test("a rider on its creature's own cast that reaches a creature it picks: \"after\" on action.completed, \"when\" on action.cast (Q24)", () => {
  const convert = ({type="equipment", identifier="test-rider", description, kind="heal", target={affects: {type: "creature", count: "1"}},
    attunement="required", consumption={targets: []}, uses=null}) => convertItem({_id: "testCastRider001", name: "Test Rider", type,
    system: {source: SRD, identifier, ...(type === "equipment" ? {type: {value: "wondrous"}, attunement} : {type: {value: "class"}}),
      ...(uses ? {uses} : {}), description: {value: description}, activities: {a: activity(kind, {name: "", activation: {type: "special"},
        range: {value: "60", units: "ft"}, target, consumption,
        ...(kind === "heal" ? {healing: {number: 2, denomination: "10", bonus: "", types: ["temphp"], custom: {enabled: false}}}
          : {save: {ability: ["wis"], dc: {calculation: "spellcasting"}}, effects: [{_id: "charm", onSave: false}]})})}},
    effects: [{_id: "charm", name: "Charmed", statuses: ["charmed"]}]}).items;
  const trigger = items => items.flatMap(item => item.system.ruleElements ?? [])
    .find(rule => ["action.completed", "action.cast"].includes(rule.data?.event))?.data ?? null;

  // A feature's save, from its own pool, after an Enchantment or Illusion spell cast with a slot.
  const feature = convert({type: "feat", kind: "save", uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]},
    consumption: {targets: [{type: "itemUses", value: "1"}]}, description: "<p>Immediately after you cast an Enchantment or Illusion spell "
    + "using a spell slot, you can cause a creature you can see within 60 feet of yourself to make a Wisdom saving throw.</p>"});
  const save = trigger(feature);
  assert.deepEqual([save.kind, save.event, save.match, save.predicate ?? null], ["automation", "action.completed", {tagsAll: ["cast", "slot"],
    tagsAny: ["school:enchantment", "school:illusion"]}, null], "\"after you cast\": a countered cast never reaches it");
  assert.deepEqual([save.action.targetChoice, save.action.save.ability, save.action.costs.allOf.map(cost => cost.capability),
    save.action.configuration.map(choice => choice.id)], [{from: "creatures", range: 60}, "wits", ["test-rider"], ["use"]],
  "a creature it picks within 60 ft; its pool; asked");
  const notes = feature.flatMap(item => item.flags.wildpath.conversion.notes);
  assert.deepEqual(notes, [], "a Reaction's cast reports its completion too (reportReactionCompleted), so nothing is by hand");

  // Gear's Temporary Hit Points for itself or another, on a Metamagic option, while attuned.
  const gear = convert({description: "<p>When you use a Metamagic option on a spell while you hold the shard, you can use it: You or one "
    + "creature of your choice that you can see within 30 feet of you gains 2d10 temporary hit points.</p>"});
  const heal = trigger(gear);
  assert.deepEqual([heal.event, heal.match, heal.predicate, heal.action.targetChoice, heal.action.healing[0].healingType],
    ["action.cast", {tagsAll: ["cast", "metamagic"]}, {not: {equals: {path: "owner.system.attunement", value: "required"}}},
      {from: "creatures", range: 30, includeSelf: true}, "temporary"]);
  assert.ok(!gear.flatMap(item => item.flags.wildpath.conversion.notes).some(note => note.includes("cast as a Reaction")),
    "\"when you cast\": a spell cast as a reaction reports action.cast too, so nothing is by hand");
  // One whose rule dnd5e gives only on another document (an Outer Essence Shard's property): its wording from the table.
  assert.deepEqual(trigger(convert({identifier: "good-essence-shard", description: "<p>Good. You or one creature of your choice that you can "
    + "see within 30 feet of you gains 2d10 temporary hit points.</p>"}))?.match, {tagsAll: ["cast", "metamagic"]});
  // "Whenever you cast" is a "when", "after you cast" an "after", whatever follows.
  for ( const [lead, event] of [["Whenever", "action.cast"], ["After", "action.completed"]] ) {
    assert.equal(trigger(convert({description: `<p>${lead} you cast an abjuration spell, a creature you can see within 30 feet of you `
      + "gains 2d10 temporary hit points.</p>"}))?.event, event, lead);
  }

  // Not a creature it picks ("one target of the spell"), an area, or any spell at all: by hand, as before.
  for ( const [description, target, why] of [
    ["<p>When you cast an evocation spell, one target of the spell that you can see gains 2d10 temporary hit points.</p>", undefined, "a target of the spell"],
    ["<p>When you cast an abjuration spell, each creature of your choice that you can see within 10 feet of you gains them.</p>",
      {affects: {type: "creature"}, template: {type: "radius", size: "10", units: "ft"}}, "an area"],
    ["<p>When you cast a spell, a creature you can see within 30 feet of you gains 2d10 temporary hit points.</p>", undefined, "no school"]] ) {
    const items = convert({description, ...(target ? {target} : {})});
    assert.equal(trigger(items), null, why);
    assert.ok(items[0].flags.wildpath.conversion.notes.some(note => note.includes("passive or triggered")), why);
  }
});

test("a feature recharged with another pool: its use spends its own use, its recharge spends the other pool (Beguiling Magic's shape)", () => {
  const names = nameIndex([{_id: "phbbrdBardicInsp", name: "Bardic Inspiration", type: "feat", system: {identifier: "bardic-inspiration"}}]);
  const inspiration = {type: "itemUses", value: "1", target: "Compendium.dnd-players-handbook.classes.Item.phbbrdBardicInsp"};
  // dnd5e's 2024 data spends Bardic Inspiration on the save itself, beside the Recharge activity that spends it.
  const items = convertItem({_id: "testRechargedU01", name: "Test Charm", type: "feat", effects: [{_id: "charm", name: "Charmed",
    statuses: ["charmed"]}], system: {source: SRD, identifier: "test-charm", type: {value: "class"},
    uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]}, description: {value: "<p>Immediately after you cast an Enchantment "
      + "spell using a spell slot, you can cause a creature you can see within 60 feet of yourself to make a Wisdom saving throw.</p>"},
    activities: {
      a: activity("save", {name: "", activation: {type: "special"}, range: {value: "60", units: "ft"}, target: {affects: {type: "creature", count: "1"}},
        consumption: {targets: [inspiration]}, save: {ability: ["wis"], dc: {calculation: "spellcasting"}}, effects: [{_id: "charm", onSave: false}]}),
      b: activity("utility", {name: "Recharge with Inspiration", activation: {type: ""},
        consumption: {targets: [{type: "itemUses", value: "-1", target: ""}, inspiration]}})}}}, {names}).items;
  const trigger = items.flatMap(item => item.system.ruleElements ?? []).find(rule => rule.data?.event === "action.completed").data;
  assert.deepEqual(trigger.action.costs.allOf, [{capability: "test-charm", amount: 1}], "its own use only, not Bardic Inspiration");
  const recharge = items.find(item => item.name.includes("Recharge with Inspiration")).system.definition;
  assert.deepEqual([recharge.costs.allOf.filter(cost => !["action", "bonus-action", "reaction"].includes(cost.capability)), recharge.restores],
    [[{capability: "bardic-inspiration", amount: 1}], [{resourceId: "test-charm", amount: 1, refuseWhenFull: true}]],
    "Bardic Inspiration for its own use back, not that use too");
  // Two recharges on that pool, nothing spending its own uses: each still pays its pool, never a free restore.
  const two = convertItem({_id: "testRechargedU02", name: "Test Thing", type: "feat", system: {source: SRD, identifier: "test-thing",
    type: {value: "class"}, uses: {max: "2", recovery: [{period: "lr", type: "recoverAll"}]}, description: {value: "<p>Something.</p>"},
    activities: {
      b: activity("utility", {name: "Recharge One", activation: {type: ""}, consumption: {targets: [{type: "itemUses", value: "-1", target: ""},
        inspiration]}}),
      c: activity("utility", {name: "Recharge Two", activation: {type: ""}, consumption: {targets: [{type: "itemUses", value: "-2", target: ""},
        {...inspiration, value: "2"}]}})}}}, {names}).items;
  assert.deepEqual(two.map(item => item.system.definition.costs.allOf.filter(cost => !["action", "bonus-action", "reaction"].includes(cost.capability))),
    [[{capability: "bardic-inspiration", amount: 1}], [{capability: "bardic-inspiration", amount: 2}]], "each recharge pays its own Bardic Inspiration");
});

test("common monster traits (G5): Magic Resistance, Pack Tactics and Regeneration become their rules", () => {
  const trait = (id, name, activities={}, description="") => ({_id: `${id.replace(/-/g, "").slice(0, 12)}0000`, name, type: "feat",
    system: {source: SRD, identifier: id, activities, description: {value: description}}});
  const regenerating = description => trait("regeneration", "Regeneration", {a: activity("heal", {activation: {type: "special",
    condition: "starts its turn"}, healing: {number: null, denomination: null, bonus: "10", types: ["healing"], custom: {enabled: false}}})},
    description);
  const regeneration = regenerating("<p>The troll regains 10 Hit Points at the start of each of its turns. If the troll takes Acid or Fire "
    + "damage, this trait doesn't function on the troll's next turn. The troll dies only if it starts its turn with 0 Hit Points and "
    + "doesn't regenerate.</p>");
  const troll = {_id: "testTroll0000001", name: "Test Troll", type: "npc", system: {source: SRD, details: {cr: 5},
    abilities: {str: {value: 18}}, attributes: {hp: {max: 94}, movement: {walk: "30"}}, traits: {size: "lg"},
    resources: {legres: {max: 3, spent: 0}}},
    items: [trait("magic-resistance", "Magic Resistance"), trait("pack-tactics", "Pack Tactics"), regeneration, trait("flyby", "Flyby"),
      trait("legendary-resistance", "Legendary Resistance", {a: activity("utility", {activation: {type: "special", condition: "fails a saving throw"}})})]};
  const {actor} = convertActor(troll);
  const rules = name => actor.items.find(item => item.name === name).system.ruleElements;
  assert.deepEqual(rules("Magic Resistance").map(rule => [rule.type, rule.predicate, rule.data]),
    [["RollMode", {tagsAny: ["magical"]}, {domains: ["save"], mode: "advantage"}]]);
  assert.deepEqual(rules("Pack Tactics").map(rule => [rule.type, rule.predicate, rule.data]),
    [["RollMode", {equals: {path: "attack.allyNearTarget", value: true}}, {domains: ["attack"], mode: "advantage"}]]);
  const [regenerate] = rules("Regeneration");
  const stopped = type => ({not: {equals: {path: `actor.flags.wildpath.damageTaken.${type}`, value: true}}});
  assert.deepEqual([regenerate.type, regenerate.data.event, regenerate.data.stoppedBy, regenerate.data.deferDeath, regenerate.data.predicate],
    ["Trigger", "turn.started", ["acid", "fire"], true, {all: [stopped("acid"), stopped("fire")]}],
    "it works at 0 Hit Points, unless Acid or Fire stopped it; at 0 it dies only if it does not regenerate");
  assert.equal(describe(regenerating("<p>Regains [[lookup @healing.formula activity=actheal]] Hit Points.</p>")),
    "<p>Regains 10 Hit Points.</p>", "its healing, which dnd5e computes");
  const ruleOf = description => convertItem(regenerating(description), {creature: {name: "Test"}}).items[0].system.ruleElements[0].data;
  assert.deepEqual(ruleOf("<p>The oni regains 10 Hit Points at the start of each of its turns if it has at least 1 Hit Point.</p>").predicate,
    {not: {equals: {path: "actor.system.resources.health.value", value: 0}}}, "only while it has 1 Hit Point");
  const turnStart = convertItem({...regeneration, system: {...regeneration.system, activities: {a: {...regeneration.system.activities.a,
    activation: {type: "turnStart"}}}}}, {creature: {name: "Test"}}).items;
  assert.deepEqual(turnStart.map(item => [item.type, item.system.ruleElements[0].id]), [["feature", "regeneration"]],
    "healing activated at the start of the turn is the trait's too, not an Action");
  const vampire = ruleOf("<p>The vampire regains 20 Hit Points at the start of its turn if it has at least 1 Hit Point and isn't in sunlight "
    + "or running water. If it takes Radiant damage, this trait doesn't function at the start of its next turn.</p>");
  assert.deepEqual(vampire.predicate.all.map(entry => JSON.stringify(entry)).filter(entry => entry.includes("inSunlight")),
    [JSON.stringify({not: {equals: {path: "inSunlight", value: true}}})], "not in sunlight");
  const unstoppable = ruleOf("<p>The tarrasque regains 30 Hit Points at the start of each of its turns.</p>");
  assert.deepEqual([unstoppable.predicate, unstoppable.stoppedBy, unstoppable.deferDeath], [undefined, undefined, undefined],
    "nothing stops it");
  assert.deepEqual(regenerate.data.action.costs, {allOf: []});
  assert.equal(regenerate.data.action.healing[0].expression.value, 10);
  assert.equal(validateActionDefinition(regenerate.data.action).ok, true);
  assert.deepEqual(rules("Flyby").map(rule => [rule.type, rule.data]), [["AvoidOpportunityAttacks", {movementModes: ["fly"]}]]);
  // 2014 Lair Actions: one a round, from a pool its lair gives it.
  const lair = convertActor({...troll, _id: "testLair00000001", system: {...troll.system, resources: {lair: {value: true}}},
    items: [{_id: "lairEyeRay000001", name: "Lair Action: Eye Ray", type: "feat", system: {source: SRD,
      activities: {a: activity("utility", {activation: {type: "lair", value: 1}})}}}]}).actor;
  assert.deepEqual(lair.items.find(item => item.name === "Lair Action: Eye Ray").system.definition.costs,
    {allOf: [{capability: "lair-action", amount: 1}]});
  assert.deepEqual(lair.items.find(item => item.name === "Traits").system.ruleElements.find(rule => rule.id === "lair-actions").data,
    {resourceId: "lair-action", label: "Lair Action", maximum: 1, recovery: "none", refillsAtInitiative: 100});
  assert.deepEqual(convertItem(trait("two-extra-attacks", "Two Extra Attacks")).items[0].system.ruleElements.map(rule => [rule.type, rule.data]), [
    ["GrantResource", {resourceId: "extra-attack", label: "Extra Attack", maximum: 1, current: 0, recovery: "none", emptiesAtTurnStart: true}],
    ["ExtraAttack", {resourceId: "extra-attack"}]], "each Extra Attack feature adds one attack to the same pool");
  assert.deepEqual(["extra-attack", "thirsting-blade", "two-extra-attacks", "three-extra-attacks", "devouring-blade"]
    .map(id => convertItem(trait(id, id)).items[0].system.ruleElements[0].id),
  ["extra-attack-pool", "extra-attack-pool", "two-extra-attacks-pool", "three-extra-attacks-pool", "devouring-blade-pool"],
  "an upgrade's rule id is its own, so it adds; Extra Attack from two sources is one");
  const sunlit = (id, name, text, activities={}) => convertItem(trait(id, name, activities, `<p>${text}</p>`), {creature: {name: "Test"}}).items;
  const domainsOf = items => items[0].system.ruleElements[0].data.domains;
  assert.deepEqual(domainsOf(sunlit("sunlight-sensitivity", "Sunlight Sensitivity",
    "While in sunlight, the drider has Disadvantage on ability checks and attack rolls.")), ["attack", "check"]);
  assert.deepEqual(domainsOf(sunlit("", "Sunlight Sensitivity",
    "While in sunlight, the wraith has disadvantage on attack rolls, as well as on Wisdom (Perception) checks that rely on sight.")),
    ["attack", "check.perception"], "the 2014 text, matched by name");
  assert.deepEqual(domainsOf(sunlit("sunlight-weakness", "Sunlight Weakness", "While in sunlight, the shadow has Disadvantage on D20 Tests.")),
    ["attack", "check", "save"]);
  const burning = sunlit("sunlight-hypersensitivity", "Sunlight Hypersensitivity", "The vampire takes 20 Radiant damage if it starts its "
    + "turn in sunlight. While in sunlight, it has Disadvantage on attack rolls and ability checks.", {a: activity("damage", {activation: {type: ""},
      damage: {parts: [{number: null, denomination: null, bonus: "20", types: ["radiant"]}]}})});
  assert.deepEqual(burning[0].system.ruleElements.map(rule => [rule.type, rule.predicate ?? rule.data.predicate]), [["RollMode", {equals: {path: "inSunlight", value: true}}],
    ["Trigger", {equals: {path: "inSunlight", value: true}}]], "and it burns at the start of its turn there");
  // The 2024 Vampire Weakness: its Sunlight damage burns, and its Running Water damage where the GM tagged running water.
  const weak = sunlit("vampire-weakness", "Vampire Weakness", "Running Water. The vampire takes 20 Acid damage if it ends its turn in "
    + "running water. Sunlight. The vampire takes 20 Radiant damage if it starts its turn in sunlight. While in sunlight, it has "
    + "Disadvantage on attack rolls and ability checks.", {
    a: activity("damage", {name: "Damage: Running Water", activation: {type: ""}, damage: {parts: [{bonus: "20", types: ["acid"]}]}}),
    b: activity("damage", {name: "Damage: Sunlight", activation: {type: ""}, damage: {parts: [{bonus: "20", types: ["radiant"]}]}})});
  const burn = weak[0].system.ruleElements.find(rule => rule.id === "sunlight-damage");
  assert.deepEqual(burn.data.action.damage.map(part => part.damageType), ["radiant"]);
  const river = weak[0].system.ruleElements.find(rule => rule.id === "damage-running-water-turn");
  assert.deepEqual([river.data.event, river.data.predicate, river.data.action.damage.map(part => [part.damageType, part.expression])],
    ["turn.ended", {equals: {path: "environment.runningWater", value: true}}, [["acid", {type: "constant", value: 20}]]]);
  assert.deepEqual(weak[0].flags.wildpath.conversion.notes, [], "no passive note left");
  const daylight = convertItem({_id: "phbsplDaylight00", name: "Daylight", type: "spell", system: {source: SRD, identifier: "daylight", level: 3,
    preparation: {mode: "prepared"}, activation: {type: "action"}, range: {value: "60", units: "ft"}, duration: {value: "1", units: "hour"},
    target: {template: {type: "sphere", size: "60"}, affects: {}}, activities: {a: activity("utility", {target: {override: false, template: {}, affects: {}}})}}}).items[0];
  assert.deepEqual([daylight.system.definition.targeting.type, daylight.system.definition.area.persistence],
    ["area", {duration: {unit: "round", value: 600}, light: {bright: 60, dim: 120, sunlight: true, dispels: 3, spellLevel: 3},
      onObject: "on-object"}], "Daylight sheds sunlight for an hour, ends Darkness up to level 3, and can be cast on an object");
  assert.deepEqual(daylight.system.definition.configuration.at(-1), {id: "on-object", type: "boolean",
    label: "Cast on an object (the Token at its center)", required: false});
  assert.equal(validateActionDefinition(daylight.system.definition).ok, true);
  // 2024 Fog Cloud: a 20-foot Sphere that is Heavily Obscured, 20 feet wider per slot level above 1.
  const fog = convertItem({_id: "phbsplFogCloud00", name: "Fog Cloud", type: "spell", system: {source: SRD, identifier: "fog-cloud", level: 1,
    preparation: {mode: "prepared"}, properties: ["concentration"], activation: {type: "action"}, range: {value: "120", units: "ft"},
    duration: {value: "1", units: "hour"}, description: {value: "<p>The Sphere is &amp;Reference[heavilyobscured].</p>"},
    target: {template: {type: "sphere", size: "20 * @item.level"}, affects: {}},
    activities: {a: activity("utility", {target: {override: false, template: {}, affects: {}}})}}}).items[0];
  assert.deepEqual([fog.system.definition.area.size.value, fog.system.definition.area.persistence],
    [20, {duration: {unit: "round", value: 600}, concentration: true, obscures: "heavily"}]);
  assert.deepEqual(fog.system.definition.configuration.find(choice => choice.id === "spell-slot").effects.at(-1),
    {type: "scaleArea", levelChoiceId: "spell-slot", baseLevel: 1, perLevel: 20});
  assert.deepEqual(fog.flags.wildpath.conversion.notes, []);
  // An Eversmoking Bottle: an item's obscuring Emanation, its size a step its user picks (60 to 120 feet), lasting until
  // removed (its "after 10 minutes" is once closed); the rest of its text by hand.
  const [, bottle] = convertItem({_id: "dmgEversmokingBo", name: "Eversmoking Bottle", type: "equipment", system: {source: SRD,
    identifier: "eversmoking-bottle", type: {value: "wondrous"}, description: {value: "<p>The area within the smoke is Heavily Obscured. "
      + "Closing the bottle fixes the cloud until it disperses after 10 minutes.</p>"},
    activities: {a: activity("utility", {name: "Open Bottle", consumption: {targets: [], scaling: {allowed: true, max: "7"}},
      range: {units: "self"}, target: {override: true, template: {type: "radius", size: "50 + @scaling * 10", units: "ft"}, affects: {}}})}}}).items;
  assert.deepEqual([bottle.system.definition.area.shape, bottle.system.definition.area.size.value, bottle.system.definition.area.persistence],
    ["emanation", 60, {obscures: "heavily"}], "its smoke lasts while open: \"after 10 minutes\" is once closed");
  assert.equal(validateActionDefinition(bottle.system.definition).ok, true);
  const opened = resolveActionConfiguration({definition: bottle.system.definition, actorSystem: {resources: {action: {value: 1, max: 1}}},
    choices: {"area-scaling": {value: 7}}});
  assert.equal(opened.ok, true, JSON.stringify(opened.errors));
  assert.equal(opened.configuration.effectiveDefinition.area.size.value, 120, "step 7: 60 + 6 x 10");
  assert.match(bottle.flags.wildpath.conversion.notes.join(" "), /its area obscures; the rest of its description is by hand/u);
  // 2024 Stinking Cloud: its cloud obscures; its start-of-turn save (another activity) stays by hand, and says so.
  const cloud = convertItem({_id: "phbsplStinkingCl", name: "Stinking Cloud", type: "spell", system: {source: SRD, identifier: "stinking-cloud",
    level: 3, preparation: {mode: "prepared"}, properties: ["concentration"], activation: {type: "action"}, range: {value: "90", units: "ft"},
    duration: {value: "1", units: "minute"}, description: {value: "<p>The cloud is Heavily Obscured.</p>"},
    target: {template: {type: "sphere", size: "20"}, affects: {}},
    activities: {a: activity("utility", {name: "Create Cloud", target: {override: false, template: {}, affects: {}}}),
      b: activity("save", {_id: "actsave", name: "Start of Turn Save", activation: {type: ""}, save: {ability: ["con"], dc: {calculation: "spellcasting"}}})}}})
    .items.find(item => item.system.definition?.area);
  assert.equal(cloud.system.definition.area.persistence.obscures, "heavily");
  assert.match(cloud.flags.wildpath.conversion.notes.join(" "), /not automated \(utility\): its area obscures/u);
  // Storm of Vengeance's area is obscured only from turn 5: none from the cast (areas have no stages).
  const storm = (text, type) => lastingArea({document: {name: "Storm", system: {description: {value: text}}}, system: {duration: {value: 1, units: "minute"},
    properties: ["concentration"]}, definition: {id: "action:storm", targeting: {type: "area"}, area: {shape: "radial", size: {value: 300, unit: "ft"}},
    damage: [{id: "damage-1", expression: {type: "dice", number: 2, faces: 6}, damageType: type}]}}).area.persistence.obscures;
  assert.deepEqual([storm("<p>Turn 1. Each creature under the cloud takes damage when it starts its turn or enters it. Turns 5-10. The area is "
    + "Difficult Terrain and Heavily Obscured.</p>", "thunder"), storm("<p>Its area is Heavily Obscured. A creature that enters it or starts its turn "
    + "there takes damage.</p>", "poison")], [undefined, "heavily"]);
  // 2024 Insect Plague's swarm is Lightly Obscured (Q118 (c) default); a heavily obscured part wins over a lightly one.
  assert.deepEqual([storm("<p>Its area is LightlyObscured and DifficultTerrain. A creature that enters it or starts its turn there takes "
    + "damage.</p>", "piercing"), storm("<p>Its area is Lightly Obscured, and its eye is Heavily Obscured. A creature that enters it or starts its turn there takes "
    + "damage.</p>", "cold")], ["lightly", "heavily"]);
  const [evade] = convertItem(trait("evasion", "Evasion")).items[0].system.ruleElements;
  assert.deepEqual([evade.type, evade.data, evade.predicate.not.any.length], ["RollOutcome", {domains: ["save.agility"], outcome: "evasion"}, 6]);
  const [might] = convertItem(trait("indomitable-might", "Indomitable Might")).items[0].system.ruleElements;
  assert.deepEqual([might.type, might.data], ["RollOutcome", {domains: ["check.might", "save.might"], outcome: "minimum-score"}]);
  const [lifeBond] = convertItem(trait("life-bond", "Life Bond")).items[0].system.ruleElements;
  assert.deepEqual([lifeBond.type, lifeBond.data], ["Trigger", {kind: "shared-healing", event: "healing.applied", from: "summoner", range: 5,
    minimumCastLevel: 1, tagsAll: ["spell"]}], "Life Bond: a shared-healing Trigger, not an engine feature");
  const adept = convertItem(trait("elemental-adept", "Elemental Adept")).items[0];
  assert.deepEqual(adept.system.advancement[0].choices[0].pool, ["adept:acid", "adept:cold", "adept:fire", "adept:lightning", "adept:thunder"]);
  assert.deepEqual(adept.system.ruleElements.map(rule => [rule.type, rule.data.damageTypes]), [["DamageDieMinimum", ["{training:adept}"]],
    ["RollOutcome", ["{training:adept}"]]], "its recorded type feeds its own rules");
  const [bond] = convertItem(trait("primal-bond", "Primal Bond")).items[0].system.ruleElements;
  assert.deepEqual([bond.data.domains, bond.data.valueExpression], [["check", "save"], {type: "controller-proficiency-bonus"}]);
  const [avoid] = convertItem(trait("avoidance", "Avoidance")).items[0].system.ruleElements;
  assert.deepEqual([avoid.data, avoid.predicate.not.any.length], [{domains: ["save"], outcome: "evasion"}, 6], "every save, unless Incapacitated");
  const resilient = convertItem(trait("resilient", "Resilient")).items[0];
  assert.deepEqual([resilient.system.advancement[0].type, resilient.system.advancement[0].choices[0].pool.length,
    resilient.system.advancement[0].choices[0].pool[0]], ["trait", 6, "saves:might"]);
  const [fury] = convertItem(trait("improved-elemental-fury", "Improved Elemental Fury")).items[0].system.ruleElements;
  assert.deepEqual([fury.data.domains, fury.data.value, fury.predicate.all[1]], [["range.spell"], 300, {hasFeature: "elemental-fury-potent-spellcasting"}]);
  const sneak = convertItem(trait("sneak-attack", "Sneak Attack", {a: activity("damage", {activation: {type: ""},
    damage: {parts: [{custom: {enabled: true, formula: "@scale.rogue.sneak-attack"}, types: ["piercing"]}]}})}),
    {scales: {"rogue.sneak-attack": {1: {number: 1, faces: 6}, 3: {number: 2, faces: 6}}}}).items;
  assert.deepEqual(sneak.map(item => item.type), ["feature"], "its damage activity is the trait's");
  const [extra] = sneak[0].system.ruleElements;
  assert.deepEqual([extra.type, extra.data.domains, extra.data.once, extra.data.damageType, extra.data.expression.type],
    ["ExtraDamage", ["damage.weapon"], "turn", undefined, "table"], "by Rogue level, of the weapon's damage type");
  const wand = convertItem({...weapon, _id: "testMagicSword01", system: {...weapon.system, properties: [...weapon.system.properties, "mgc"]}});
  assert.deepEqual(wand.items[0].system.definition.tags, ["magical"], "a magic item's Action is magical");
  assert.deepEqual(rules("Legendary Resistance").map(rule => rule.data), [{resourceId: "legendary-resistance", label: "Legendary Resistance",
    maximum: 3, recovery: "longRest"}], "its uses, the pool a failed save spends");
  assert.ok(!actor.flags.wildpath.conversion.notes.some(note => /passive or triggered/.test(note)), "nothing is left as passive text");
});

test("a creature's notes name each item once, also when the item's own note already starts with its name", () => {
  const carapace = {_id: "reflectivecarap0", name: "Reflective Carapace", type: "feat",
    system: {source: SRD, identifier: "reflective-carapace", activities: {}, description: {value: ""}}};
  const {actor} = convertActor({_id: "testTarrasque001", name: "Test Tarrasque", type: "npc", system: {source: SRD, details: {cr: 30},
    abilities: {str: {value: 30}}, attributes: {hp: {max: 697}, movement: {walk: "60"}}, traits: {size: "grg"}}, items: [carapace]});
  assert.deepEqual(actor.flags.wildpath.conversion.notes.filter(note => note.includes("Reflective")),
    ["Reflective Carapace: reflecting the spell back at its caster on a 6 is by hand"]);
});

test("reflectChanceOf: a d6 whose 6 turns a spell on its caster becomes Unaffected's reflect (Reflective Carapace)", () => {
  const srd = "If the tarrasque is targeted by a Magic Missile spell or a spell that requires a ranged attack roll, roll 1d6. "
    + "On a 1–5 , the tarrasque is unaffected. On a 6 , the tarrasque is unaffected and reflects the spell, turning the caster into the target.";
  assertReads(reflectChanceOf, {
    reads: [{name: "SRD 5.2", text: srd, expected: {formula: "1d6", atLeast: 6}},
      {name: "2014", text: "Any time the tarrasque is targeted by a magic missile spell, a line spell, or a spell that requires a ranged "
        + "attack roll, roll a d6. On a 1 to 5, the tarrasque is unaffected. On a 6, the tarrasque is unaffected, and the effect is "
        + "reflected back at the caster as though it originated from the tarrasque, turning the caster into the target.",
      expected: {formula: "1d6", atLeast: 6}}],
    misses: [{name: "a roll without reflection", text: "Roll 1d6. On a 6, the creature regains the use of this action."},
      {name: "a Reaction's deflection (Ring of Spell Turning)", text: "you can take a Reaction to deflect the spell back at the "
        + "spell's caster; the caster must make a saving throw against the spell using their own spell save DC."}]});
  const carapace = {_id: "reflectivecarap0", name: "Reflective Carapace", type: "feat",
    system: {source: SRD, identifier: "reflective-carapace", activities: {}, description: {value: "<p>If the monster is targeted by a "
      + "spell that requires a ranged attack roll, roll [[/r 1d6]].</p><p>On a <strong>1–5</strong>, the monster is unaffected.</p>"
      + "<p>On a <strong>6</strong>, the monster is unaffected and reflects the spell, turning the caster into the target.</p>"}}};
  const {actor} = convertActor({_id: "testTarrasque001", name: "Test Tarrasque", type: "npc", system: {source: SRD, details: {cr: 30},
    abilities: {str: {value: 30}}, attributes: {hp: {max: 697}, movement: {walk: "60"}}, traits: {size: "grg"}}, items: [carapace]});
  const [rule] = actor.items[0].system.ruleElements;
  assert.deepEqual([rule.type, rule.data.reflect], ["Unaffected", {formula: "1d6", atLeast: 6}]);
  assert.ok(!actor.flags.wildpath.conversion.notes.some(note => note.includes("Reflective")), "no by-hand note");
});

test("summons (G4): its creature, a choice of creatures, for the spell's duration, and what it gains with the spell's level", () => {
  const profile = (id, name="") => ({_id: `p${id}`, uuid: `Compendium.dnd5e.actors24.Actor.${id}`, name, count: "", level: {min: null, max: null}});
  const summoning = (activityData, extra={}) => ({_id: "summonSpell00001", name: "Summon Test", type: "spell", system: {source: SRD, level: 3,
    preparation: {mode: "prepared"}, activation: {type: "action"}, range: {value: "90", units: "ft"}, duration: {value: "1", units: "hour"},
    properties: ["concentration"], activities: {a: activity("summon", {profiles: [profile("spirit000000001")], bonuses: {}, summon: {mode: ""},
      ...activityData})}, ...extra}});
  const creatures = {spirit000000001: "Compendium.wildpath.srd-creatures.Actor.spirit000000001",
    beast00000000001: "Compendium.wildpath.srd-creatures.Actor.beast00000000001"};
  const one = convertItem(summoning({bonuses: {ac: "@item.level", hp: "10 * (@item.level - 2)", healing: "@item.level"}}), {creatures}).items[0];
  valid(one);
  const {summon} = one.system.definition;
  assert.deepEqual([summon.actorRef, summon.count, summon.rounds, summon.concentration, summon.spellLevel],
    ["Compendium.wildpath.srd-creatures.Actor.spirit000000001", 1, 600, true, 3]);
  assert.deepEqual(summon.bonuses.ac, {type: "context", path: "castLevel"}, "AC + the level it was cast at");
  // Healing with the level is converted too (a steed's Healing Touch), as a Modifier on the summon's healing.
  assert.equal(one.flags.wildpath.conversion.notes.some(note => note.includes("(healing) is not added")), false);
  assert.deepEqual(summon.bonuses.healing, {type: "context", path: "castLevel"});
  const choice = convertItem(summoning({profiles: [profile("spirit000000001", "Spirit"), profile("beast00000000001", "Beast")]}), {creatures}).items[0];
  valid(choice);
  assert.equal(choice.system.definition.summon.choiceId, "summon-creature");
  assert.deepEqual(choice.system.definition.configuration.at(-1).options.map(option => option.label), ["Spirit", "Beast"]);
  const byChallenge = convertItem(summoning({summon: {mode: "cr"}}), {creatures}).items[0];
  assert.equal(byChallenge.system.definition.summon, undefined, "a creature chosen by Challenge Rating stays by hand");
  assert.equal(convertItem(summoning({}), {creatures: {}}).items[0].system.definition.summon, undefined, "nor one not converted");

  // A magic item's: Pipes of the Sewers call one swarm per charge spent; a Horn of Valhalla spends all its uses.
  const charged = (consumption, count, uses) => convertItem({_id: "summonItem000001", name: "Summon Item", type: "equipment", system: {
    source: SRD, type: {value: "wondrous"}, uses: {max: uses, spent: 0, recovery: [{period: "dawn", type: "formula", formula: "1"}]},
    activation: {type: "action"}, activities: {a: activity("summon", {profiles: [{...profile("spirit000000001"), count}], bonuses: {},
      summon: {mode: ""}, consumption})}}}, {creatures}).items.find(item => item.system.definition?.summon);
  const pipes = charged({scaling: {allowed: true, max: "3"}, targets: [{type: "itemUses", value: "1", target: "",
    scaling: {mode: "amount"}}]}, "@scaling", "3");
  valid(pipes);
  assert.deepEqual(pipes.system.definition.configuration.at(-1).effects, [{type: "spendAmount", collection: "summon",
    resourceId: "summon-item"}]);
  assert.equal(pipes.system.definition.costs.allOf.some(cost => cost.capability === "summon-item"), false, "spent by the number chosen");
  const horn = charged({scaling: {allowed: false}, targets: [{type: "itemUses", value: "@item.uses.max", target: ""}]}, "2", "7");
  assert.deepEqual(horn.system.definition.costs.allOf.find(cost => cost.capability === "summon-item"), {capability: "summon-item", amount: 7});
  assert.deepEqual(horn.flags.wildpath.conversion.notes, [], "its consumption is converted, and a summon's notes are kept");
});

test("Pipes of the Sewers: Play the Pipes, a called swarm no one's, and Sway Rats making a swarm its piper's companion (Q18.6, Q92 (d))", () => {
  const creatures = {mmSwarmOfRats000: "Compendium.wildpath.srd-creatures.Actor.mmSwarmOfRats000"};
  const pipes = {_id: "dmgPipesOfTheSew", name: "Pipes of the Sewers", type: "equipment", system: {source: SRD, type: {value: "wondrous"},
    identifier: "pipes-of-the-sewers", attunement: "required", uses: {max: "3", spent: 0, recovery: [{period: "dawn", type: "formula", formula: "1d3"}]},
    activities: {
      call: activity("summon", {_id: "callSwarm0000001", name: "Call Swarm of Rats", activation: {type: "bonus", override: false},
        consumption: {scaling: {allowed: true, max: "3"}, targets: [{type: "itemUses", value: "1", target: "", scaling: {mode: "amount"}}]},
        range: {units: "self", override: false}, profiles: [{_id: "rats", count: "@scaling", uuid: "Compendium.dnd5e.actors24.Actor.mmSwarmOfRats000"}],
        bonuses: {}, summon: {mode: ""}}),
      sway: activity("save", {_id: "swayRats00000001", name: "Sway Rats", activation: {type: "", override: false},
        range: {value: "30", units: "ft", override: false}, target: {affects: {type: "creature"}, template: {}, override: false},
        save: {ability: "wis", dc: {calculation: "", formula: "15"}}, damage: {parts: []}})}}};
  const items = convertItem(pipes, {creatures}).items;
  const action = name => items.find(item => item.name === `Pipes of the Sewers (${name})`)?.system.definition;
  const [play, call, sway] = ["Play the Pipes", "Call Swarm of Rats", "Sway Rats"].map(action);
  for ( const definition of [play, call, sway] ) assert.equal(validateActionDefinition(definition).ok, true, definition?.label);
  // Playing is a Magic action, its marker until the start of its piper's next turn; the call and the sway require it.
  assert.deepEqual([play.costs.allOf, play.tags, play.effects[0].slug, play.effects[0].duration],
    [[{capability: "action", amount: 1}], ["magical"], "pipes-of-the-sewers-playing", {value: 1, units: "rounds", expiry: "sourceTurnStart"}]);
  assert.deepEqual([call.requires, sway.requires], [{hasCondition: "pipes-of-the-sewers-playing"},
    {all: [{hasCondition: "pipes-of-the-sewers-playing"}, {equals: {path: "eligibleTargetInRange", value: true}}]}],
    "the sway is available only with an eligible swarm in range");
  assert.equal(call.summon.uncontrolled, true, "called swarms aren't under its piper's control");
  // Swaying: free while playing, on one Swarm of Rats no one controls within 30 feet, a DC 15 Wisdom save.
  assert.deepEqual([sway.costs.allOf, sway.range.normal.value, sway.save], [[], 30, {ability: "wits", dc: {value: 15}}]);
  assert.deepEqual(sway.targeting.eligible, {all: [{equals: {path: "actor.name", value: "Swarm of Rats"}},
    {atMost: {path: "actor.system.companion.controllers.length", value: 0}}]});
  const [immune, swayed] = sway.effects;
  assert.deepEqual([immune.saveOutcomePolicy, immune.duration, immune.ruleElements[0].data.actions],
    ["success", {value: 24, units: "hours"}, {tagsAll: [`id:${sway.id}`]}], "a success: not swayed by it for 24 hours");
  assert.deepEqual([swayed.saveOutcomePolicy, swayed.metadata, swayed.slug], ["failure", {control: true}, "pipes-of-the-sewers-swayed"]);
  // Its control ends as the swarm's turn starts with its piper more than 30 feet away (and 24 hours not swayed), or silent.
  const [far, silent] = swayed.ruleElements.map(rule => rule.data);
  assert.deepEqual([far.event, far.predicate, far.action.ends, far.action.effects.map(effect => effect.ruleElements[0].type)],
    ["turn.started", {not: {related: {creature: "giver", predicate: {atMost: {path: "distance", value: 30}}}}}, {statuses: ["pipes-of-the-sewers-swayed"]},
      ["Unaffected"]]);
  assert.deepEqual([silent.predicate.all[1], silent.action.ends, silent.action.effects],
    [{not: {related: {creature: "giver", predicate: {hasCondition: "pipes-of-the-sewers-playing"}}}}, {statuses: ["pipes-of-the-sewers-swayed"]}, []]);
  assert.equal(items.flatMap(item => item.flags.wildpath.conversion?.notes ?? []).length, 0, "nothing of it left by hand");
  assert.deepEqual(items[0].flags.wildpath.grants.length, 3, "the gear brings all three");
});

test("a creature its damage kills rises as its user's: the passive summon folds into the damaging Action (fromKilled)", () => {
  const zombie = "Compendium.wildpath.srd-creatures.Actor.mmZombie00000000";
  const killing = (text, name="Raise Zombie") => convertItem({_id: "killSpell0000001", name: "Kill Test", type: "spell", system: {source: SRD, level: 7,
    preparation: {mode: "prepared"}, activation: {type: "action"}, range: {value: "60", units: "ft"}, description: {value: text},
    activities: {a: activity("save", {save: {ability: ["con"], dc: {calculation: "spellcasting"}},
      damage: {onSave: "half", parts: [{number: 7, denomination: 8, bonus: "30", types: ["necrotic"]}]}}),
    b: activity("summon", {_id: "actsummon2", name, activation: {type: "", override: true}, sort: 1, bonuses: {}, summon: {mode: ""},
      profiles: [{_id: "p1", uuid: "Compendium.dnd5e.actors24.Actor.mmZombie00000000", count: "", level: {min: null, max: null}}]})}}},
  {creatures: {mmZombie00000000: zombie}});
  const killed = killing("<p>A Humanoid killed by this spell rises at the start of your next turn as a @UUID[Compendium.dnd5e.actors24.Actor.mmZombie00000000]{Zombie}.</p>");
  assert.equal(killed.items.length, 1);
  valid(killed.items[0]);
  assert.deepEqual(killed.items[0].system.definition.summon, {actorRef: zombie, fromKilled: {types: ["humanoid"]}});
  assert.deepEqual(killed.notes, [], "the passive summon is folded in");
  // "reduced to 0 Hit Points by this damage dies" (Shadow Breath), the creature's link inside the sentence: its Action kills
  // a Humanoid it drops, a character too (killsAtZero), so nothing is by hand.
  const breath = killing("<p>A Humanoid reduced to 0 Hit Points by this damage dies, and a @UUID[Compendium.dnd5e.actors24.Actor.mmZombie00000000]{Zombie} rises from its corpse.</p>", "Rises");
  assert.deepEqual(breath.items[0].system.definition.summon.fromKilled, {types: ["humanoid"]});
  assert.deepEqual(breath.items[0].system.definition.killsAtZero, {types: ["humanoid"]});
  assert.deepEqual(breath.notes, []);
  assert.equal(killed.items[0].system.definition.killsAtZero, undefined, "killed by it, not at 0: no outright kill");
  // "slain by this attack rises 24 hours later" (a Wight's Life Drain) is not this.
  assert.equal(killing("<p>A Humanoid slain by this attack rises 24 hours later as a Zombie.</p>").items[0].system.definition.summon, undefined);
});

test("corpses lying in a utility area rise as its user's: the area becomes the Action, its passive summon fromKilled.inArea", () => {
  // Synthetic wording in our own words, shaped like a book creature's corpse-raising area.
  assertReads(corpseRisesType, {reads: [
    {name: "an intact corpse there", text: "An intact Humanoid corpse there rises at once as a Zombie under its control.", expected: "humanoid"},
    {name: "a corpse in that area", text: "Each round, a Beast corpse in that area rises as a Skeleton.", expected: "beast"}
  ], misses: [
    {name: "killed by it (fromKilled's own read)", text: "A Humanoid killed by this spell rises as a Zombie."},
    {name: "a corpse that does not rise", text: "An intact Humanoid corpse there crumbles to dust."},
    {name: "no type", text: "A corpse there rises as a Zombie."}
  ]});
  const zombie = "Compendium.wildpath.srd-creatures.Actor.mmZombie00000000";
  const cone = (text, summon=true) => convertItem({_id: "testGraveCone001", name: "Grave Cone", type: "feat", system: {source: SRD,
    description: {value: text}, activities: {
      a: activity("utility", {_id: "actcone", activation: {type: "bonus", override: false}, range: {units: "self", override: false},
        target: {override: false, prompt: true, template: {type: "cone", size: "60", units: "ft"}, affects: {type: "creature"}}}),
      ...(summon ? {b: activity("summon", {_id: "actsummon2", name: "Raise Zombie", activation: {type: "", override: false}, sort: 1, bonuses: {},
        summon: {mode: ""}, profiles: [{_id: "p1", uuid: "Compendium.dnd5e.actors24.Actor.mmZombie00000000", count: "1", level: {min: null, max: null}}]})} : {})}}},
  {creatures: {mmZombie00000000: zombie}});
  const words = "<p>Grave energy fills a 60-foot Cone. Creatures in that area can't regain Hit Points until the start of the gazer's next turn."
    + " An intact Humanoid corpse there rises at once as a @UUID[Compendium.dnd5e.actors24.Actor.mmZombie00000000]{Zombie} under the gazer's control and takes its turn immediately after the gazer.</p>";
  const raised = cone(words);
  assert.equal(raised.items.length, 1);
  valid(raised.items[0]);
  const definition = raised.items[0].system.definition;
  assert.deepEqual([definition.range, definition.targeting, definition.area], [{type: "self"}, {type: "area"}, {shape: "cone", size: {value: 60, unit: "ft"}}]);
  // Q32's scope: "takes its turn immediately after" its creature still rolls its own Initiative (only a controlled mount
  // keeps its summoner's turn).
  assert.deepEqual(definition.summon, {actorRef: zombie, fromKilled: {types: ["humanoid"], inArea: true}});
  assert.deepEqual([definition.effects[0].duration, definition.effects[0].ruleElements[0].data],
    [{value: 1, units: "rounds", expiry: "sourceTurnStart"}, {resources: ["healing"], maximum: 0}], "kept from healing until the gazer's next turn");
  assert.deepEqual(raised.notes, [], "nothing of it by hand");
  assert.equal(cone(words.replace("Creatures in that area can't regain Hit Points until the start of the gazer's next turn. ", ""))
    .items[0].system.definition.effects, undefined, "no healing cap its text does not give");
  // Without the summon activity, or without the wording, it stays a use its description explains.
  for ( const plain of [cone(words, false), cone("<p>Grave energy fills a 60-foot Cone.</p>")] ) {
    assert.equal(plain.items[0].system.definition.summon, undefined);
    assert.ok(plain.notes.some(note => note.startsWith("not automated (utility")));
  }
});

test("the monster toolkit (G4): Multiattack's attacks, a Spellcasting's spells at their own uses, and Recharge", () => {
  assertReads(multiattackCount, {none: null, reads: [
    {text: "<p>The dragon makes three Rend attacks. It can replace one attack.</p>", expected: 3},
    {text: "makes one Claws attack and one Tail attack, or it makes two Hurl Flame attacks.", expected: 2},
    {text: "The dracolich can use its Frightful Presence. It then makes three attacks: one with its bite and two with its claws.", expected: 3}
  ], misses: [{name: "a count it cannot read", text: "makes a number of Reaping Scythe attacks equal to half"}]});

  const rend = {_id: "rend000000000001", name: "Rend", type: "weapon", system: {source: SRD, properties: [], range: {value: null, units: "ft", reach: 10},
    damage: {base: {number: 2, denomination: 8, types: ["slashing"]}},
    activities: {a: activity("attack", {range: {value: "10", units: "ft", override: false},
      attack: {ability: "str", bonus: "", type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}})}}};
  const multi = {_id: "multi00000000001", name: "Multiattack", type: "feat", system: {source: SRD,
    description: {value: "<p>The [[lookup @name lowercase]]{monster} makes two [[/item Rend]] attacks.</p>"}, activities: {a: activity("utility")}}};
  const fireball = {_id: "phbsplFireball00", name: "Fireball", type: "spell", system: {source: SRD, level: 3, preparation: {mode: "prepared"},
    activation: {type: "action"}, range: {value: "150", units: "ft"}, target: {template: {type: "sphere", size: "20"}, affects: {type: "creature"}},
    activities: {a: activity("save", {save: {ability: ["dex"], dc: {calculation: "spellcasting"}},
      damage: {onSave: "half", parts: [{number: 8, denomination: 6, types: ["fire"]}]}})}}};
  const casting = {_id: "spellcasting0001", name: "Spellcasting", type: "feat", system: {source: SRD, activities: {
    a: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.phbsplFireball00", level: 3, ability: ""},
      uses: {max: "2", recovery: [{period: "day", type: "recoverAll"}]}, consumption: {targets: [{type: "activityUses", value: "1"}]}})}}};
  const cached = {...fireball, _id: "cachedFireball01", flags: {dnd5e: {cachedFor: ".Item.spellcasting0001.Activity.a"}}};
  const caster = {_id: "testMage00000001", name: "Test Mage", type: "npc", system: {source: SRD, details: {cr: 6},
    abilities: {str: {value: 18}, int: {value: 17}}, attributes: {hp: {max: 80}, movement: {walk: "30"}, spellcasting: "int"}, traits: {size: "med"}},
    items: [rend, multi, casting, cached]};
  const {actor} = convertActor(caster, {spells: {phbsplFireball00: fireball}});
  const byName = name => actor.items.filter(item => item.name === name);
  assert.equal(byName("Fireball").length, 1, "the cached copy is not converted again");
  const [cast] = byName("Fireball");
  valid(cast);
  assert.deepEqual(cast.system.definition.costs, {allOf: [{capability: "action", amount: 1}, {capability: "spellcasting-phbsplfireball00", amount: 1}]});
  assert.equal(cast.system.definition.configuration, undefined, "no spell slot");
  assert.deepEqual(cast.system.definition.save.dc, {value: 14}, "8 + proficiency 3 + Intellect 3");
  assert.deepEqual(cast.system.ruleElements[0].data, {resourceId: "spellcasting-phbsplfireball00", label: "Spellcasting (Fireball)",
    maximum: {type: "constant", value: 2}, recovery: "longRest"});

  // A spell cast above its own level (a Lich's 5th-level Fireball): its scaling at that level, answered by the authority.
  const scaling = {...fireball, system: {...fireball.system, activities: {a: activity("save", {save: {ability: ["dex"], dc: {calculation: "spellcasting"}},
    damage: {onSave: "half", parts: [{number: 8, denomination: 6, types: ["fire"], scaling: {mode: "whole", number: 1}}]}})}}};
  const high = {...casting, system: {...casting.system, activities: {a: {...casting.system.activities.a,
    spell: {...casting.system.activities.a.spell, level: 5}}}}};
  const {actor: lich} = convertActor({...caster, items: [high]}, {spells: {phbsplFireball00: scaling}});
  const upcast = lich.items.find(item => item.name === "Fireball");
  valid(upcast);
  const [level] = upcast.system.definition.configuration;
  assert.deepEqual([level.id, level.type, level.fromCast, level.options.map(option => option.value), level.effects[0].baseLevel],
    ["spell-slot", "option", true, [5], 3]);
  assert.equal(upcast.flags.wildpath.conversion.notes.some(note => /cast at its own level/.test(note)), false);

  const [multiattack] = byName("Multiattack");
  valid(multiattack);
  assert.deepEqual(multiattack.system.definition.restores, [{resourceId: "multiattack-rend", amount: 2}], "the attacks it names");
  assert.deepEqual(multiattack.system.ruleElements.at(-1).data, {resourceId: "multiattack-rend", label: "Multiattack (Rend)", maximum: 2,
    current: 0, recovery: "none", emptiesAtTurnStart: true});
  assert.deepEqual(byName("Rend")[0].system.definition.costs, {anyOf: [[{capability: "multiattack-rend", amount: 1}], [{capability: "action", amount: 1}]]});
  assert.equal(multiattack.system.description, "<p>The test mage makes two Rend attacks.</p>", "an item named by name");
});

test("Multiattack's named attacks: one pool each, an Action per alternative, and one shared pool when it names none", () => {
  const plans = (text, names) => multiattackPlans(text, names)?.map(plan => plan.map(group => [group.names.join("|"), group.amount]));
  assert.deepEqual(plans("The griffon makes one Beak attack and two Claws attacks.", ["Beak", "Claws", "Tail"]), [[["Beak", 1], ["Claws", 2]]]);
  assert.deepEqual(plans("It makes three attacks: one with its bite and two with its claws.", ["Bite", "Claw"]), [[["Bite", 1], ["Claw", 2]]]);
  assert.deepEqual(plans("It makes two attacks: one Bite and one Claw.", ["Bite", "Claw"]), [[["Bite", 1], ["Claw", 1]]]);
  assert.deepEqual(plans("It makes two attacks, using Scimitar or Pistol in any combination.", ["Scimitar", "Pistol", "Kick"]),
    [[["Scimitar|Pistol", 2]]], "a count those attacks share");
  assert.equal(plans("It makes two attacks.", ["Slam"]), undefined, "it names none");
  const attack = (id, name) => ({_id: id, name, type: "weapon", system: {source: SRD, properties: [], range: {value: null, units: "ft", reach: 5},
    damage: {base: {number: 1, denomination: 8, types: ["bludgeoning"]}},
    activities: {a: activity("attack", {attack: {ability: "str", bonus: "", type: {value: "melee", classification: "weapon"}},
      damage: {includeBase: true, parts: []}})}}});
  const ogre = {_id: "testOgre00000001", name: "Test Ogre", type: "npc", system: {source: SRD, details: {cr: 2}, abilities: {str: {value: 19}},
    attributes: {hp: {max: 68}, movement: {walk: "40"}}, traits: {size: "lg"}},
    items: [attack("greatclub0000001", "Greatclub"), attack("javelin000000001", "Javelin"), attack("stomp00000000001", "Stomp"),
      {_id: "multiattack00002", name: "Multiattack", type: "feat", system: {source: SRD,
        description: {value: "<p>The ogre makes two Greatclub attacks, or it makes two Javelin attacks.</p>"}, activities: {a: activity("utility")}}}]};
  const {actor} = convertActor(ogre);
  const byName = name => actor.items.find(item => item.name === name);
  const [club, javelin] = ["Multiattack (2 Greatclub)", "Multiattack (2 Javelin)"].map(byName);
  for ( const item of [club, javelin] ) valid(item);
  assert.deepEqual([club.system.definition.restores, javelin.system.definition.restores],
    [[{resourceId: "multiattack-greatclub", amount: 2}], [{resourceId: "multiattack-javelin", amount: 2}]], "each alternative is an Action");
  assert.notEqual(club._id, javelin._id);
  assert.deepEqual(club.system.ruleElements.filter(rule => rule.type === "GrantResource").map(rule => rule.data.resourceId),
    ["multiattack-greatclub", "multiattack-javelin"], "the pools are granted once");
  assert.equal(javelin.system.ruleElements.filter(rule => rule.type === "GrantResource").length, 0);
  assert.deepEqual(byName("Javelin").system.definition.costs.anyOf[0], [{capability: "multiattack-javelin", amount: 1}]);
  assert.deepEqual(byName("Stomp").system.definition.costs, {allOf: [{capability: "action", amount: 1}]}, "an attack it does not name");

  // A summoned spirit: "a number of attacks equal to half this spell's level (round down)".
  const spirit = convertActor({...ogre, _id: "testSpirit000001", name: "Test Spirit", items: [attack("claws00000000001", "Claws"),
    {_id: "multiattack00004", name: "Multiattack", type: "feat", system: {source: SRD, description: {value: "<p>The spirit makes a number "
      + "of attacks equal to half this spell’s level (round down).</p>"}, activities: {a: activity("utility")}}}]}).actor;
  const spiritAttack = spirit.items.find(item => item.name === "Multiattack");
  assert.deepEqual(spiritAttack.system.ruleElements.at(-1).data.maximum, {type: "divide", numerator: {type: "context",
    path: "actor.flags.wildpath.summonLevel"}, denominator: {type: "constant", value: 2}, round: "floor"}, "half the level it was summoned at");
  assert.deepEqual(spiritAttack.system.definition.restores, [{resourceId: "multiattack", amount: 4}], "filled, whatever its size");
  assert.deepEqual(spirit.items.find(item => item.name === "Claws").system.definition.costs.anyOf[0], [{capability: "multiattack", amount: 1}]);
  assert.deepEqual(spiritAttack.flags.wildpath.conversion.notes, [], "naming none of them, any of them: the rule, not a shortcut");
  // "makes a number of Rend attacks equal to half this spell's level": its Rend's own pool, of that size.
  const render = convertActor({...ogre, _id: "testSpirit000002", name: "Test Rending Spirit", items: [attack("rend000000000001", "Rend"),
    attack("bite000000000001", "Bite"), {_id: "multiattack00005", name: "Multiattack", type: "feat", system: {source: SRD, description: {value:
      "<p>The spirit makes a number of Rend attacks equal to half this spell’s level (round down).</p>"}, activities: {a: activity("utility")}}}]}).actor;
  const rending = render.items.find(item => item.name === "Multiattack");
  assert.deepEqual([rending.system.definition.restores, rending.system.ruleElements.at(-1).data.maximum.numerator.path, rending.flags.wildpath.conversion.notes],
    [[{resourceId: "multiattack-rend", amount: 4}], "actor.flags.wildpath.summonLevel", []]);
  assert.deepEqual(render.items.find(item => item.name === "Bite").system.definition.costs, {allOf: [{capability: "action", amount: 1}]},
    "an attack it does not name");

  // "...and uses Constrict. It can replace the Claw attack with a use of Fire Breath."
  const save = (id, name, extra={}, consumption={targets: []}) => ({_id: id, name, type: "feat", system: {source: SRD, ...extra,
    activities: {a: activity("save", {save: {ability: ["str"], dc: {calculation: "str"}}, damage: {onSave: "none", parts: []}, consumption})}}});
  const chimera = {_id: "testChimera00001", name: "Test Chimera", type: "npc", system: {source: SRD, details: {cr: 6},
    abilities: {str: {value: 19}}, attributes: {hp: {max: 114}, movement: {walk: "30"}}, traits: {size: "lg"}},
    items: [attack("bite000000000001", "Bite"), attack("claw000000000001", "Claw"), save("constrict0000001", "Constrict"),
      save("firebreath000001", "Fire Breath", {uses: {max: "1", recovery: [{period: "recharge", formula: "5"}]}},
        {targets: [{type: "itemUses", value: "1"}]}),
      {_id: "multiattack00003", name: "Multiattack", type: "feat", system: {source: SRD, description: {value: "<p>The chimera makes one Bite "
        + "attack and one Claw attack and uses Constrict. It can replace the Claw attack with a use of Fire Breath.</p>"},
        activities: {a: activity("utility")}}}]};
  const beast = convertActor(chimera).actor;
  const named = name => beast.items.find(item => item.name === name);
  assert.deepEqual(named("Multiattack").system.definition.restores.map(entry => [entry.resourceId, entry.amount]), [["multiattack-bite", 1],
    ["multiattack-claw", 1], ["multiattack-constrict", 1], ["multiattack-replace", 1]]);
  assert.deepEqual(named("Multiattack").flags.wildpath.conversion.notes, [], "nothing left by hand");
  assert.deepEqual(named("Constrict").system.definition.costs.anyOf.map(option => option.map(cost => cost.capability)),
    [["multiattack-constrict"], ["action"]], "the Action it uses besides its attacks");
  assert.deepEqual(named("Fire Breath").system.definition.costs.anyOf.map(option => option.map(cost => cost.capability)),
    [["multiattack-replace", "multiattack-claw", "fire-breath"], ["action", "fire-breath"]],
    "instead of the Claw attack, still spending its own use");
  for ( const item of ["Multiattack", "Constrict", "Fire Breath"] ) valid(named(item));
});

test("forced movement (G6): a failed save pushes, a hit pulls, with any size limit; text with two distances is left", () => {
  const withText = (document, text) => ({...document, system: {...document.system, description: {value: `<p>${text}</p>`}}});
  const wave = convertItem(withText(burst, "On a failed save, a creature takes damage and is pushed 10 feet away from you. "
    + "Unsecured objects are pushed 10 feet away from you.")).items[0];
  valid(wave);
  assert.deepEqual(wave.system.definition.push, {distance: 10});
  const harpoon = convertItem(withText(bolt, "If the target is a Large or smaller creature, the merrow pulls the target up to "
    + "20 feet straight toward itself.")).items[0];
  valid(harpoon);
  assert.deepEqual(harpoon.system.definition.push, {distance: 20, toward: true, maxSize: "large"});
  assert.equal(harpoon.system.definition.targeting.maxSize, undefined, "a larger creature is still its target, only not moved");
  assert.equal(validateActionDefinition({...harpoon.system.definition, targeting: {...harpoon.system.definition.targeting, maxSize: "big"}}).ok,
    false, "an unknown targeting.maxSize");
  assert.equal(convertItem(withText(bolt, "It is pushed 10 feet away from you, or pushed 20 feet away from you.")).items[0]
    .system.definition.push, undefined, "two distances");
  assert.equal(convertItem(withText(mend, "It is pushed 10 feet away from you.")).items[0].system.definition.push, undefined,
    "nothing decides it");
  assert.equal(convertItem(withText(burst, "A creature within 25 feet of the whirlpool is pulled 10 feet toward it.")).items[0]
    .system.definition.push, undefined, "toward something else");
  assert.deepEqual(convertItem(withText(burst, "Failure: 19 Bludgeoning damage, and the target has the Prone condition. "
    + "Success: Half damage, and the target is pushed 5 feet straight away from the bulette.")).items[0].system.definition.push,
  {distance: 5, on: "success"}, "pushed on a success");
  assert.equal(validateActionDefinition({...wave.system.definition, push: {distance: 0}}).ok, false);
  assert.equal(validateActionDefinition({...wave.system.definition, push: {distance: 5, maxSize: "big"}}).ok, false);
  // Moved by its creature's mover, aimed by its user, or pulled closer; a moving cloud moves nobody.
  assert.deepEqual(convertItem(withText(bolt, "If the target is Large or smaller, the devil moves the target up to 30 feet straight "
    + "toward itself.")).items[0].system.definition.push, {distance: 30, toward: true, maxSize: "large"});
  assert.deepEqual(convertItem(withText(bolt, "If the attack hits, and if it is Large or smaller, you can pull it up to 10 feet closer "
    + "to you.")).items[0].system.definition.push, {distance: 10, toward: true, maxSize: "large"});
  const hook = convertItem(withText(bolt, "If the target is a Large or smaller creature, it moves the target 5 feet straight toward or "
    + "away from itself.")).items[0];
  valid(hook);
  assert.deepEqual(hook.system.definition.push, {distance: 5, choose: "line", maxSize: "large"});
  assert.equal(convertItem(withText(burst, "The Sphere moves 10 feet away from you at the start of each of your turns.")).items[0]
    .system.definition.push, undefined, "the cloud moves, not a creature");
  assert.equal(convertItem(withText(burst, "A creature that fails is moved 5 feet toward or away from you.")).items[0]
    .system.definition.push, undefined, "an area's many creatures can't each be aimed");
  assert.equal(validateActionDefinition({...hook.system.definition, push: {distance: 5, choose: "both"}}).ok, false);
  assert.equal(validateActionDefinition({...hook.system.definition, push: {distance: 5, choose: "space", inRange: "yes"}}).ok, false);
  assert.equal(validateActionDefinition({...hook.system.definition, targeting: {type: "multiple", required: true, count: 2},
    push: {distance: 5, choose: "space"}}).ok, false, "aimed at one creature only");
});

test("Telekinesis: an aimed push within the spell's range, Restrained until the caster's next turn ends, and again on later turns", () => {
  const spell = {_id: "testTelekinesis1", name: "Test Telekinesis", type: "spell", img: "icons/svg/hand.svg", effects: [], system: {source: SRD,
    identifier: "test-telekinesis", level: 5, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
    activation: {type: "action"}, duration: {value: "10", units: "minute"}, range: {value: "60", units: "ft"},
    target: {affects: {count: "1", type: "creature"}, template: {}},
    description: {value: "<p>When you cast the spell and as a Magic action on your later turns before the spell ends, you can exert your "
      + "will on one creature or object. If you switch targets, the prior target is no longer affected.</p><p>You can try to move a Huge "
      + "or smaller creature. The target must succeed on a Strength saving throw, or you move it up to 30 feet in any direction within "
      + "the spell's range. Until the end of your next turn, the creature has the &amp;Reference[Restrained] condition, and if you lift "
      + "it into the air, it is suspended there.</p>"},
    activities: {a: activity("save", {save: {ability: ["str"], dc: {calculation: "spellcasting", formula: ""}}})}}};
  const [cast, again, ...rest] = convertItem(spell).items;
  assert.equal(rest.length, 0);
  for ( const item of [cast, again] ) valid(item);
  const definition = cast.system.definition;
  assert.deepEqual(definition.push, {distance: 30, choose: "space", inRange: true, maxSize: "huge"});
  assert.deepEqual(definition.effects.map(({id, ...effect}) => effect), [
    {type: "condition", conditionId: "restrained", saveOutcomePolicy: "failure",
      duration: {value: 1, units: "rounds", expiry: "sourceTurnEnd"}, maxSize: "huge", concentration: true},
    {type: "effect", name: "Test Telekinesis", slug: "test-telekinesis", img: "icons/svg/hand.svg", appliesTo: "source",
      duration: {value: 10, units: "minutes"}, concentration: true, ruleElements: []}]);
  assert.equal(definition.concentration, undefined, "its concentration sustains its effects");
  assert.deepEqual(cast.flags.wildpath.conversion.notes,
    ["push: objects, lifting it into the air, switching targets by hand; its creature's move is automated"]);
  assert.equal(again.name, "Test Telekinesis (Again)");
  const later = again.system.definition;
  // On later turns (Q38): its marker must not have begun this turn (`startedThisTurn`).
  const onLaterTurns = {all: [{hasCondition: "test-telekinesis"}, {not: {equals: {path: "startedThisTurn.test-telekinesis", value: true}}}]};
  assert.deepEqual([later.costs, later.requires, later.metadata.followUp, later.configuration],
    [{allOf: [{capability: "action", amount: 1}]}, onLaterTurns, true, undefined], "an Action, no slot, while it lasts");
  assert.deepEqual([later.push, later.effects.map(effect => effect.conditionId)], [definition.push, ["restrained"]], "no new marker");
  // "You can try to move a Huge or smaller creature": a larger one is no target (Q41), on its later uses too.
  assert.deepEqual([definition.targeting.maxSize, later.targeting.maxSize], ["huge", "huge"]);
  // A cast copy (a Ring of Telekinesis) brings it along.
  const ring = {_id: "testRingTelekin1", name: "Test Ring", type: "equipment", system: {source: SRD, type: {value: "ring"}, properties: ["mgc"],
    activities: {c: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.testTelekinesis1", level: "5", ability: ""}})}}};
  const copies = convertItem(ring, {spells: {testTelekinesis1: spell}}).items;
  assert.deepEqual(copies.map(item => item.name), ["Test Ring", "Test Ring: Test Telekinesis", "Test Ring: Test Telekinesis (Again)"]);
  assert.deepEqual(copies[2].system.definition.requires, onLaterTurns);
});

test("a cast keeps every Action of its spell, each spending the cast's own pool at the cast's DC and level; its later uses at their own", () => {
  const save = (id, name, data={}) => activity("save", {_id: id, name, save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}},
    damage: {onSave: "half", parts: [{number: 4, denomination: 6, bonus: "", types: ["fire"], scaling: {mode: "whole", number: 1}}]},
    target: {template: {type: "sphere", size: "10", units: "ft"}, affects: {}, override: true}, ...data});
  const spell = {_id: "testWallSpell001", name: "Test Wall", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [], system: {source: SRD,
    identifier: "test-wall", level: 4, school: "evo", preparation: {mode: "prepared"}, properties: ["vocal"], activation: {type: "action"},
    range: {value: "120", units: "ft"}, target: {template: {}, affects: {}}, description: {value: "<p>Fire.</p>"},
    activities: {a: save("actWall", "Create Wall"), b: save("actRing", "Create Ring", {target: {template: {type: "cylinder", size: "20",
      units: "ft"}, affects: {}, override: true}}),
    // A later use that spends no slot (metadata.followUp): carried at its own timing and cost, as the spell's own is.
    c: save("actProbe", "Probe", {consumption: {spellSlot: false, targets: []}, damage: {parts: []},
      target: {template: {}, affects: {type: "creature", count: "1"}, override: true}})}}};
  const ring = {_id: "testRingOfWalls1", name: "Test Ring", type: "equipment", system: {source: SRD, type: {value: "ring"}, properties: ["mgc"],
    uses: {max: "3", spent: 0, recovery: [{period: "dawn", type: "recoverAll"}]},
    activities: {c: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.testWallSpell001", level: "4", ability: "",
      challenge: {attack: null, save: 15, override: true}}, consumption: {targets: [{type: "itemUses", value: "1"}]}})}}};
  const [gear, cast, ...others] = convertItem(ring, {spells: {testWallSpell001: spell}}).items;
  assert.deepEqual([cast, ...others].map(item => item.name), ["Test Ring: Test Wall", "Test Ring: Test Wall (Create Ring)",
    "Test Ring: Test Wall (Probe)"]);
  assert.deepEqual(gear.flags.wildpath.grants, [cast, ...others].map(item => item._id), "the ring brings each of them");
  for ( const item of [cast, others[0]] ) {
    valid(item);
    const {definition} = item.system;
    assert.deepEqual([definition.costs, definition.save.dc, definition.configuration], [cast.system.definition.costs, {value: 15}, undefined],
      `${item.name}: the ring's charge, its DC, no slot`);
    assert.ok(!item.flags.wildpath.conversion.notes.some(note => note.startsWith("cast: only")), item.name);
  }
  assert.deepEqual(cast.system.definition.costs.allOf, [{capability: "action", amount: 1}, {capability: "test-ring", amount: 1}]);
  // One pool, granted once: the others spend the first's.
  assert.deepEqual([cast, ...others].map(item => item.system.ruleElements.filter(rule => rule.type === "GrantResource").length), [1, 0, 0]);
  assert.deepEqual(new Set([cast, ...others].map(item => item.system.definition.id)).size, 3);
  assert.deepEqual([others[0].system.definition.area.shape, others[1].system.definition.metadata.followUp], ["radial", true]);
  valid(others[1]);
  assert.deepEqual([others[1].system.definition.costs, others[1].system.definition.save.dc], [{allOf: [{capability: "action", amount: 1}]},
    {value: 15}], "the Probe spends no charge, at the ring's DC");
  // Its stated DC takes no `dc.spell` bonus of its wearer's (a Robe of the Archmagi); without one the wearer's own DC does.
  const bonuses = made => made.items.filter(item => item.system.definition).map(item => item.system.definition.spellDcBonus);
  assert.deepEqual(bonuses({items: [cast, ...others]}), [0, 0, 0]);
  const plain = structuredClone(ring);
  plain.system.activities.c.spell.challenge = {};
  assert.deepEqual(bonuses(convertItem(plain, {spells: {testWallSpell001: spell}})), [undefined, undefined, undefined]);
  assert.deepEqual(others[1].flags.wildpath.conversion.notes, convertItem(spell).items.find(item => item.name === "Test Wall (Probe)")
    .flags.wildpath.conversion.notes, "what the Probe leaves by hand is still said");
  // A later use with no cost of its own (a 10-minute one) would be free and unlimited: by hand, said so.
  const slow = {...spell, system: {...spell.system, activities: {a: spell.system.activities.a, c: {...spell.system.activities.c, name: "Change",
    activation: {type: "minute", value: 10, override: true}}}}};
  const slowItems = convertItem(ring, {spells: {testWallSpell001: slow}}).items;
  assert.deepEqual(slowItems.map(item => item.name), ["Test Ring", "Test Ring: Test Wall"]);
  assert.ok(slowItems[1].flags.wildpath.conversion.notes.includes("cast: Test Wall (Change), with no cost of its own, is by hand"));
  // A concentration spell sustaining nothing: its cast leaves its marker, which that later use requires, so the ring
  // carries it, gated, and nothing of it is by hand.
  const utility = (id, name, data={}) => activity("utility", {_id: id, name, ...data});
  const held = {_id: "testSkySpell0001", name: "Test Sky", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [], system: {source: SRD,
    identifier: "test-sky", level: 8, school: "trs", preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
    activation: {type: "minute", value: 10}, duration: {value: "8", units: "hour"}, range: {units: "self"}, target: {template: {}, affects: {}},
    description: {value: "<p>Sky.</p>"}, activities: {a: utility("actSky", "Cast"), b: utility("actShift", "Shift", {sort: 1,
      activation: {type: "action", override: false}, consumption: {spellSlot: false, targets: []}})}}};
  const [skyCast, shift] = convertItem(held).items;
  assert.deepEqual([skyCast.system.definition.concentration, skyCast.system.definition.effects.map(effect => [effect.slug,
    effect.appliesTo, effect.concentration, effect.duration])], [undefined, [["test-sky", "source", true, {value: 8, units: "hours"}]]]);
  assert.deepEqual(shift.system.definition.requires, {hasCondition: "test-sky"});
  const heldItems = convertItem(ring, {spells: {testWallSpell001: held}}).items;
  assert.deepEqual(heldItems.map(item => item.name), ["Test Ring", "Test Ring: Test Sky", "Test Ring: Test Sky (Shift)"]);
  assert.deepEqual([heldItems[2].system.definition.requires, heldItems[2].system.definition.costs], [{hasCondition: "test-sky"}, {allOf: []}]);
  heldItems.slice(1).forEach(valid);
  assert.ok(!heldItems[1].flags.wildpath.conversion.notes.some(note => note.includes("with no cost of its own")));
  // One that sustains an effect keeps it beside the marker, which its costless later use requires too.
  const blessing = {_id: "testSkyEffect001", name: "Test Sky Ward", changes: [], duration: {}, flags: {}, statuses: ["blinded"]};
  const sustaining = {...held, _id: "testSkySpell0002", effects: [blessing], system: {...held.system, identifier: "test-sky-ward",
    activities: {...held.system.activities, a: utility("actSky", "Cast", {effects: [{_id: "testSkyEffect001"}]})}}};
  const [wardCast, wardShift] = convertItem(sustaining).items;
  assert.deepEqual([wardCast.system.definition.effects.length > 0, wardCast.system.definition.effects.some(effect => effect.slug === "test-sky-ward"),
    wardShift.system.definition.requires], [true, true, {hasCondition: "test-sky-ward"}]);
  const wardItems = convertItem(ring, {spells: {testWallSpell001: sustaining}}).items;
  assert.deepEqual([wardItems.length, wardItems[2].system.definition.requires], [3, {hasCondition: "test-sky-ward"}]);
  // An item whose cast is its only activity spends one of its uses on it though dnd5e's activity spends nothing (Cape of the
  // Mountebank), and so does each other Action of the spell.
  const lone = convertItem({...ring, _id: "testRingOfWalls2", system: {...ring.system, activities: {c: activity("cast", {spell: {uuid:
    "Compendium.dnd5e.spells24.Item.testWallSpell001", level: "4", ability: ""}})}}}, {spells: {testWallSpell001: spell}}).items;
  assert.deepEqual(lone.slice(1, 3).map(item => item.system.definition.costs.allOf), Array(2).fill([{capability: "action", amount: 1},
    {capability: "test-ring", amount: 1}]));
  // A stat block's cast keeps its section; the spell's other Actions keep their own timing (a Bonus Action Create Ring).
  const quick = {...spell, system: {...spell.system, activities: {...spell.system.activities, b: {...spell.system.activities.b,
    activation: {type: "bonus", override: true}}}}};
  const block = {_id: "testCasting00001", name: "Spellcasting", type: "feat", system: {source: SRD, activities: {c: activity("cast", {spell: {uuid:
    "Compendium.dnd5e.spells24.Item.testWallSpell001", level: "4", ability: ""}, uses: {max: "1", recovery: [{period: "day", type: "recoverAll"}]}})}}};
  const [blockCast, blockRing] = convertItem(block, {spells: {testWallSpell001: quick}, creature: {name: "Test"}}).items;
  assert.deepEqual([blockCast.system.definition.costs.allOf[0], blockRing.system.definition.costs.allOf[0]], [{capability: "action", amount: 1},
    {capability: "bonus-action", amount: 1}]);
  assert.deepEqual(blockRing.system.definition.costs.allOf.slice(1), blockCast.system.definition.costs.allOf.slice(1), "the same daily use");
  // Moving the area the cast leaves (Moonbeam's Magic action) is its later use: none without that area, so no charge of its own.
  const beam = {...spell, _id: "testBeamSpell001", name: "Test Beam", system: {...spell.system, identifier: "test-beam", level: 2,
    properties: ["vocal", "concentration"], duration: {value: "1", units: "minute"}, description: {value: "<p>A beam shines in a Cylinder. "
      + "Until the spell ends, you can take a Magic action on later turns to move the Cylinder up to 60 feet. A creature makes this save "
      + "when it enters the spell's area or ends its turn there.</p>"},
    activities: {a: save("actBeam", "", {target: {template: {type: "cylinder", size: "5", height: "40", units: "ft"}, affects: {}, override: true}})}}};
  const beamRing = {...ring, _id: "testRingOfBeams1", system: {...ring.system, activities: {c: activity("cast", {spell: {uuid:
    "Compendium.dnd5e.spells24.Item.testBeamSpell001", level: "2", ability: ""}, consumption: {targets: [{type: "itemUses", value: "1"}]}})}}};
  const [, beamCast, move] = convertItem(beamRing, {spells: {testBeamSpell001: beam}}).items;
  assert.equal(move.name, "Test Ring: Test Beam (Move)");
  assert.deepEqual([move.system.definition.moveArea, move.system.definition.costs], [{of: beamCast.system.definition.id, distance: 60},
    {allOf: [{capability: "action", amount: 1}]}]);
  // So is moving the area of the spell's second Action: it moves that Action's cast.
  const twoBeams = {...beam, system: {...beam.system, activities: {z: save("actProbe", "Probe", {damage: {parts: []},
    target: {template: {}, affects: {type: "creature", count: "1"}, override: true}}), ...beam.system.activities}}};
  const twoItems = convertItem(beamRing, {spells: {testBeamSpell001: twoBeams}}).items;
  const [areaCast, twoMove] = twoItems.slice(-2);
  assert.ok(twoItems.slice(1, -1).every(item => !item.system.definition.moveArea), "each other Action is a cast");
  assert.deepEqual([twoMove.system.definition.moveArea, twoMove.system.definition.costs], [{of: areaCast.system.definition.id, distance: 60},
    {allOf: [{capability: "action", amount: 1}]}]);
  assert.ok(areaCast.system.definition.area);
});

test("Reel: a pull with no roll of the creatures its user holds (targeting.sourceCondition); Fling: a throw of one it holds (push.thrown, Q42)", () => {
  const feature = (id, name, text, data={}) => ({_id: id, name, type: "feat", system: {source: SRD, description: {value: `<p>${text}</p>`},
    activities: {a: activity("utility", {activation: {type: "bonus", override: false}, range: {value: "30", units: "ft", override: false},
      target: {template: {type: "line", size: "25", units: "ft"}, affects: {count: "1", type: "creature"}, prompt: false, override: false}, ...data})}}});
  const roper = convertItem(feature("testReel00000001", "Reel", "The [[lookup @name lowercase]]{monster} pulls each creature Grappled by it "
    + "up to 30 feet straight toward it.")).items[0];
  valid(roper);
  const each = roper.system.definition;
  assert.deepEqual([each.targeting, each.range, each.push], [{type: "multiple", required: true, count: 20, refinementPolicy: {minSelections: 1},
    sourceCondition: "grappled"}, undefined, {distance: 30, toward: true}], "its hold, not a range, limits it");
  assert.deepEqual(roper.flags.wildpath.conversion.notes, []);
  const ettercap = convertItem(feature("testReel00000002", "Reel", "The [[lookup @name lowercase]]{monster} pulls [[lookup "
    + "@target.affects.labels.statblock]] within [[lookup @range.value]] feet of itself that is Restrained by its Web Strand up to 25 feet "
    + "straight toward itself.", {target: {template: {}, affects: {count: "1", type: "creature"}, prompt: false, override: false}})).items[0];
  valid(ettercap);
  assert.deepEqual([ettercap.system.definition.targeting, ettercap.system.definition.range, ettercap.system.definition.push],
    [{type: "single", required: true, count: 1, sourceCondition: "restrained"}, {type: "ranged", normal: {value: 30, unit: "ft"}},
      {distance: 25, toward: true}]);
  assert.equal(validateActionDefinition({...ettercap.system.definition, targeting: {type: "single", sourceCondition: 5}}).ok, false);
  // A save's line dnd5e never places, for one creature, is that creature (Conjure Infernal Chain), not an area.
  const chain = convertItem(feature("testChain0000001", "Chain", "Failure: the target has the Restrained condition. If the target is Large "
    + "or smaller, the devil moves the target up to 30 feet straight toward itself.", {type: "save",
    save: {ability: ["dex"], dc: {calculation: "", formula: "15"}}})).items[0];
  valid(chain);
  assert.deepEqual([chain.system.definition.targeting, chain.system.definition.area, chain.system.definition.push],
    [{type: "single", required: true, count: 1}, undefined, {distance: 30, toward: true, maxSize: "large"}]);
  const throwing = text => convertItem(feature("testFling0000001", "Fling", text, {type: "save", save: {ability: ["dex"],
    dc: {calculation: "", formula: "25"}}, target: {template: {}, affects: {count: "1", type: "creature"}, override: false}})).items[0];
  const fling = throwing("The kraken throws a Large or smaller creature Grappled by it to a space it can see within 60 feet of itself that "
    + "isn’t in the air. Failure: 18 Bludgeoning damage.");
  valid(fling);
  assert.deepEqual([fling.system.definition.push, fling.system.definition.targeting], [{distance: 60, choose: "space", thrown: true, seen: true},
    {type: "single", required: true, count: 1, sourceCondition: "grappled", maxSize: "large"}], "one it holds, to a space it sees");
  assert.deepEqual(fling.flags.wildpath.conversion.notes, []);
  assert.deepEqual(throwing("The giant throws a creature Restrained by it to a space within 30 feet of itself.").system.definition.push,
    {distance: 30, choose: "space", thrown: true}, "any size, unseen allowed");
  const unread = throwing("The giant throws the creature to a space of its choice.");
  assert.equal(unread.system.definition.push, undefined);
  assert.ok(unread.flags.wildpath.conversion.notes.includes("push: the throw to a space it picks is by hand"), "a throw it cannot read");
  assert.equal(noteReason("Fling: push: the throw to a space it picks is by hand"), "push: a move its text adds (a throw, objects, height: by hand)");
});

test("equipment is gear (G7): armor's AC by kind, a Shield's bonus, worn magic items' rules, and spells cast from items", () => {
  const armor = (name, type, armorData, extra={}) => ({_id: `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "equipment",
    effects: [], system: {source: SRD, type: {value: type, baseItem: extra.baseItem ?? ""}, armor: {value: null, magicalBonus: null, dex: null,
      ...armorData}, strength: extra.strength ?? null, properties: extra.properties ?? [], weight: {value: 20, units: "lb"}, quantity: 1,
      activities: {}}});
  const gear = document => { const [item] = convertItem(document).items; assert.equal(item.type, "gear", document.name); return item; };
  const plate = gear(armor("Test Plate", "heavy", {value: 18, dex: 0}, {strength: 15, properties: ["stealthDisadvantage"]}));
  assert.equal(plate.system.active, false, "carried, not worn, until equipped");
  assert.deepEqual(plate.system.ruleElements.map(rule => [rule.type, rule.data.value ?? rule.data.valueExpression ?? rule.data.mode]), [
    ["ArmorClass", 18], ["Modifier", {type: "table", key: {type: "ability-score", ability: "might"}, rows: {0: -10, 15: 0}}],
    ["RollMode", "disadvantage"]]);
  assert.equal(plate.system.ruleElements[0].data.armor, true);
  const agility = {type: "ability-modifier", ability: "agility"};
  assert.deepEqual(gear(armor("Test Breastplate", "medium", {value: 14, dex: 2})).system.ruleElements[0].data.value,
    {type: "add", terms: [{type: "constant", value: 14}, {type: "min", terms: [agility, {type: "constant", value: 2}]}]});
  assert.deepEqual(gear(armor("Test Leather", "light", {value: 11, magicalBonus: 1})).system.ruleElements[0].data.value,
    {type: "add", terms: [{type: "constant", value: 12}, agility]}, "+1 light armor: 12 + Agility");
  assert.deepEqual(gear(armor("Test Dwarven", "", {value: 18, magicalBonus: 2}, {baseItem: "plate"})).system.ruleElements[0].data.value, 20,
    "magic armor that names only its base armor");
  assert.deepEqual(gear(armor("Test Shield", "shield", {value: 2})).system.ruleElements.map(rule => [rule.type, rule.data.domains, rule.data.value]),
    [["Modifier", ["defense.ac"], 2]]);
  const any = convertItem(armor("Test Armor +1", "", {})).items[0];
  assert.deepEqual(any.system.ruleElements, []);

  const cloak = {...armor("Test Cloak", "wondrous", {}), effects: [{_id: "cloak", name: "Cloak", transfer: true, disabled: false,
    system: {changes: [{key: "system.attributes.ac.bonus", value: "1", type: "add"}, {key: "system.bonuses.abilities.save", value: "1", type: "add"}]}},
    {_id: "variant", name: "Variant", transfer: true, disabled: true, system: {changes: [{key: "system.attributes.ac.bonus", value: "3", type: "add"}]}}]};
  assert.deepEqual(gear(cloak).system.ruleElements.map(rule => [rule.data.domains, rule.data.value]), [[["defense.ac"], 1], [["save"], 1]],
    "its passive effects, never a disabled variant");
  assert.equal(gear(cloak).system.attunement, "");
  assert.equal(gear({...cloak, system: {...cloak.system, attunement: "required"}}).system.attunement, "required", "until attuned");

  const fireball = {...burst, _id: "testFireball0001", name: "Test Fireball"};
  const wand = {...armor("Test Wand", "wand", {}), system: {...armor("Test Wand", "wand", {}).system, uses: {max: "7", spent: 0, recovery: []},
    activities: {c: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.testFireball0001", level: "3", ability: "",
      challenge: {attack: null, save: 15, override: true}}, consumption: {targets: [{type: "itemUses", value: "1"}]}})}}};
  const converted = convertItem(wand, {spells: {testFireball0001: fireball}}).items;
  assert.deepEqual(converted.map(item => [item.type, item.name]), [["gear", "Test Wand"], ["action", "Test Wand: Test Fireball"]]);
  assert.deepEqual(converted[0].flags.wildpath.grants, [converted[1]._id], "its Actions come with it");
  assert.equal(plate.flags.wildpath.grants, undefined);
  valid(converted[1]);
  assert.deepEqual(converted[1].system.definition.save.dc, {value: 15}, "the item's own save DC");
  assert.deepEqual(converted[1].system.definition.costs.allOf.map(cost => cost.capability), ["action", "test-wand"], "a charge");
});

test("weapons (G7): a Versatile weapon's two-handed Action, and a magic weapon's bonus to its own attack and damage", () => {
  const items = convertItem(weapon).items;
  assert.deepEqual(items.map(item => item.name), ["Test Sword", "Test Sword (Two-Handed)"]);
  items.forEach(valid);
  assert.deepEqual(items.map(item => item.system.definition.damage[0].expression.faces), [8, 10]);
  assert.notEqual(items[0]._id, items[1]._id);
  const spear = {...weapon, system: {...weapon.system, damage: {base: {number: 1, denomination: 6, types: ["piercing"], bonus: ""},
    versatile: {number: null, denomination: 0}}}};
  assert.equal(convertItem(spear).items[1].system.definition.damage[0].expression.faces, 8, "no die given: one larger");
  const magic = {...weapon, system: {...weapon.system, properties: [], magicalBonus: 2}};
  const [sword] = convertItem(magic).items;
  assert.deepEqual(sword.system.ruleElements.map(rule => [rule.type, rule.data.domains, rule.data.value]),
    [["Modifier", ["attack"], 2], ["Modifier", ["damage"], 2]], "an Action's own Modifiers count for it alone");
  assert.deepEqual(sword.flags.wildpath.conversion.notes, []);
});

test("classes, subclasses, species and backgrounds (G8): their fields and what each level gives", () => {
  assert.deepEqual(["skills:ath", "skills:*", "saves:con", "armor:hvy", "weapon:mar", "tool:art:calligrapher", "languages:standard:*"]
    .map(key => traitKey(key)), ["skills:athletics", "skills:*", "saves:fortitude", "armor:heavy", "weapons:martial", "tools:calligrapher", "languages:standard:*"]);
  assert.deepEqual(["tool:*", "tool:music:*", "tool:thief"].map(key => traitKey(key)), ["tools:*", "tools:music:*", "tools:thief"], "a choice keeps its category");
  const dc = {calculation: "", formula: "15"};
  assert.equal(checkOf({ability: "dex", associated: [], dc}, {type: "tool", tool: "thief"}).tool, "thief");
  assert.equal(checkOf({ability: "wis", associated: [], dc}, {type: "tool", tool: "Three-dragon ante"}).tool, "three-dragon-ante", "by its name");
  assert.equal(checkOf({ability: "str", associated: ["smith"], dc}).tool, "smith", "the tool the check names");
  assert.ok(!("tool" in checkOf({ability: "str", associated: ["ath"], dc}, {tool: "Odd Box"})));
  assert.deepEqual(["languages:standard:elvish", "languages:exotic:primordial:aquan", "languages:exotic:*", "languages:*"]
    .map(key => traitKey(key)), ["languages:elvish", "languages:aquan", "languages:rare:*", "languages:*"]);
  assert.equal(traitKey("weapon:mar:*", {mastery: true}), "masteries:martial:*");
  const uuidOf = uuid => (uuid.endsWith("SecondWind") ? ["Compendium.wildpath.srd-items.Item.wind"] : []);
  const fighter = {_id: "testFighter00000", name: "Test Fighter", type: "class", system: {source: SRD, identifier: "fighter",
    hd: {denomination: "d10"}, spellcasting: {progression: "none", ability: ""}, advancement: {
      hp: {type: "HitPoints", configuration: {}},
      grant: {type: "ItemGrant", level: 1, title: "Class Features", configuration: {items: [{uuid: "Compendium.dnd5e.classes24.Item.SecondWind"},
        {uuid: "Compendium.dnd5e.classes24.Item.Missing"}]}},
      saves: {type: "Trait", level: 1, title: "Saves", classRestriction: "primary", configuration: {grants: ["saves:str", "saves:con"], choices: []}},
      skills: {type: "Trait", level: 1, title: "Skills", configuration: {grants: [], choices: [{count: 2, pool: ["skills:acr", "skills:ath"]}]}},
      asi: {type: "AbilityScoreImprovement", level: 4, configuration: {points: 2, cap: 2, locked: [], fixed: {}}},
      sub: {type: "Subclass", level: 3, configuration: {}},
      style: {type: "ItemChoice", title: "Fighting Style", configuration: {choices: {1: {count: 1}, 2: {count: null}},
        pool: [{uuid: "Compendium.dnd5e.classes24.Item.SecondWind"}]}}}}};
  // Missing is a source document that did not convert (a real gap); without it in the names, it is an id no source document has (left out).
  const {item, notes} = convertProgression(fighter, {uuidOf, names: {Missing: "Missing"}});
  assert.deepEqual([item.type, item.system.identifier, item.system.hitDie, item.system.levels], ["class", "fighter", 10, 1]);
  assert.deepEqual(item.system.advancement.map(entry => [entry.level, entry.type]), [[1, "grant"], [1, "trait"], [1, "trait"], [4, "improvement"],
    [3, "subclass"], [1, "choice"]]);
  assert.deepEqual(item.system.advancement[0].items, ["Compendium.wildpath.srd-items.Item.wind"]);
  assert.deepEqual(item.system.advancement[1], {level: 1, title: "Saves", classRestriction: "primary", type: "trait",
    grants: ["saves:might", "saves:fortitude"], choices: []});
  assert.deepEqual(item.system.advancement[2].choices, [{count: 2, pool: ["skills:acrobatics", "skills:athletics"]}]);
  assert.equal(item.system.advancement[3].feat, true, "a class's ability increase may be a feat instead");
  assert.equal("max" in item.system.advancement[3], false);
  // One with no points is its feature's, whose text gives its maximum: no feat instead.
  const capstone = structuredClone(fighter);
  capstone.system.advancement = {asi: {type: "AbilityScoreImprovement", level: 20, configuration: {points: 0, cap: 2, locked: [], fixed: {dex: 4, wis: 4}}},
    grant: {type: "ItemGrant", level: 20, configuration: {items: [{uuid: "x.Mind"}]}}, other: {type: "ItemGrant", level: 19, configuration: {items: [{uuid: "x.Else"}]}}};
  const texts = {"x.Mind": "Your Dexterity and Wisdom scores increase by 4, to a maximum of 25.", "x.Else": "Your Strength score increases by 2, to a maximum of 30."};
  const [step] = convertProgression(capstone, {uuidOf, documentOf: uuid => ({system: {description: {value: texts[uuid]}}})}).item.system.advancement;
  assert.deepEqual([step.fixed, step.max, step.feat], [{agility: 4, wits: 4}, 25, false]);
  assert.deepEqual(notes, ["grant: Missing was not converted"]);
  assert.deepEqual(convertProgression(fighter, {uuidOf}).notes, ["grant: Missing is not in the source (left out)"]);
  // Another book's document is outside the names though it exists: still a real gap.
  const crossBook = structuredClone(fighter);
  crossBook.system.advancement.grant.configuration.items[1].uuid = "Compendium.dnd-players-handbook.classes.Item.Missing";
  assert.deepEqual(convertProgression(crossBook, {uuidOf}).notes, ["grant: Missing was not converted"]);
  const background = {_id: "testBackground00", name: "Test Acolyte", type: "background", system: {source: SRD, advancement: {
    asi: {type: "AbilityScoreImprovement", level: 0, configuration: {points: 3, cap: 2, locked: ["str", "dex", "con"], fixed: {}}}}}};
  assert.deepEqual(convertProgression(background, {uuidOf}).item.system.advancement[0], {level: 0, title: null, type: "improvement", points: 3,
    cap: 2, abilities: ["intellect", "wits", "presence"], fixed: {}, feat: false});
  const species = {_id: "testSpecies00000", name: "Test Human", type: "race", system: {source: SRD, advancement: {
    size: {type: "Size", level: 0, configuration: {sizes: ["sm", "med"]}}}}};
  assert.deepEqual([convertProgression(species, {uuidOf}).item.type, convertProgression(species, {uuidOf}).item.system.size], ["species", "medium"]);
});

test("house text: the Defense Fighting Style's +1 AC needs no armor, and says so", () => {
  const html = "<p>While you're wearing Light, Medium, or Heavy armor, you gain a +1 bonus to Armor Class.</p>"
    + "<section id=\"secret-x\" class=\"secret\"><p>Disable it when you are not wearing armor.</p></section>";
  const defense = {name: "Defense", type: "feat", system: {type: {value: "feat", subtype: "fightingStyle"}}};
  assert.equal(houseText(defense, html), "<p>You gain a +1 bonus to Armor Class.</p>");
  assert.equal(houseText({...defense, name: "Archery"}, html), html, "other features keep their text");
});

test("dnd5e's notes on its own activities are not copied; a curse's secret text is", () => {
  const secret = text => `<section id="s" class="secret"><p>${text}</p></section>`;
  const value = `<p>Rules.</p>${secret("<strong>Foundry Note</strong></p><p>Roll it by hand.")}${secret("The Reduce activity heals you.")}${secret("Curse. It is cursed.")}`;
  assert.equal(describe({name: "Thing", type: "feat", system: {description: {value}}}), `<p>Rules.</p>${secret("Curse. It is cursed.")}`);
});

test("a weapon's kind: its base (WildPath's name), simple or martial, and its mastery", () => {
  assert.deepEqual(weaponOf({type: "weapon", system: {type: {value: "simpleR", baseItem: "lightcrossbow"}, mastery: "slow"}}),
    {category: "simple", base: "light-crossbow", mastery: "slow"});
  assert.deepEqual(weaponOf({type: "weapon", system: {type: {value: "martialM", baseItem: ""}}}), {category: "martial", melee: true});
  assert.equal(weaponOf({type: "weapon", system: {type: {value: "natural"}}}), null, "a claw is no weapon to train with");
  assert.equal(weaponOf({type: "spell", system: {}}), null);
});

test("a class's prepared spells by level, carried forward between its scale's entries", () => {
  const table = preparedTable({advancement: {a: {type: "ScaleValue", configuration: {identifier: "max-prepared",
    scale: {1: {value: 2}, 2: {value: 3}, 5: {value: 6}, 19: {value: 15}}}}}});
  assert.deepEqual(table.slice(0, 6), [2, 3, 3, 3, 6, 6]);
  assert.deepEqual([table.length, table[18], table[19]], [20, 15, 15]);
  assert.deepEqual(preparedTable({advancement: {}}), []);
  const cantrips = {advancement: {a: {type: "ScaleValue", title: "Cantrips Known", configuration: {identifier: "", scale: {1: {value: 3}, 4: {value: 4}}}}}};
  assert.deepEqual(preparedTable(cantrips, "cantrips-known").slice(0, 5), [3, 3, 3, 4, 4], "a scale without an identifier has its title's");
  assert.deepEqual(preparedTable(cantrips), []);
});

test("when a class replaces its spells, and a Savant's later ones, from the texts of what they grant", () => {
  const text = value => ({name: "Test Savant", system: {description: {value}}});
  const swaps = (...texts) => spellSwapsOf(texts.map(text));
  assert.deepEqual(swaps("<p>Whenever you gain a Bard level, you can replace one of your cantrips with another.</p><p>Whenever you gain a Bard level, you can replace one spell on your list with another.</p>"),
    {cantrips: "level", spells: "level"});
  assert.deepEqual(swaps("<p>Whenever you gain a Cleric level, you can replace one of your cantrips.</p>", "<p>Whenever you finish a Long Rest, you can change your list of prepared spells, replacing any.</p>"),
    {cantrips: "level", spells: "longRestAll"});
  assert.deepEqual(swaps("<p>Whenever you finish a Long Rest, you can replace one spell on your list with another Paladin spell.</p>"), {spells: "longRest"});
  assert.equal(swaps("<p>Whenever you finish a Short Rest, you can replace one of the level 1+ Wizard spells you have prepared.</p>"), null);
  const later = laterSpellSteps([text("<p>In addition, whenever you gain access to a new level of spell slots in this class, you can add one Wizard spell from the Illusion school to your spellbook for free.</p>"), text("")]);
  assert.deepEqual(later.map(({level, pool: {maxSpellLevel}}) => [level, maxSpellLevel]), [[5, 3], [7, 4], [9, 5], [11, 6], [13, 7], [15, 8], [17, 9]]);
  assert.deepEqual(later[0], {level: 5, title: "Test Savant", type: "spells", count: 1, pool: {spellLists: ["wizard"], maxSpellLevel: 3, tagsAll: ["school:illusion"]}});
});

test("a class's spellbook by level, from the text of a feature it grants", () => {
  const feature = {system: {description: {value: "<p>Your spellbook is an object. It starts with <strong>six</strong> level 1 Test spells of your choice.</p>"
    + "<p>Whenever you gain a Test level after 1, add two Test spells of your choice to your spellbook.</p>"}}};
  const mage = {_id: "testMage00000000", name: "Test Mage", type: "class", system: {source: SRD, identifier: "test-mage", hd: {denomination: "d6"},
    spellcasting: {progression: "full", ability: "int"}, advancement: {grant: {type: "ItemGrant", level: 1, configuration: {items: [{uuid: "x.Book"}]}}}}};
  const {spellcasting} = convertProgression(mage, {documentOf: uuid => (uuid === "x.Book" ? feature : null)}).item.system;
  assert.deepEqual([spellcasting.spellbook.length, ...spellcasting.spellbook.slice(0, 3)], [20, 6, 8, 10]);
  assert.equal("spellbook" in convertProgression(mage).item.system.spellcasting, false);
});

test("a check activity is its user's own check: its ability or skill, and its DC", () => {
  assert.deepEqual(checkOf({ability: "dex", associated: [], dc: {formula: "15"}}), {ability: "agility", dc: {value: 15}}, "Thieves' Tools");
  assert.deepEqual(checkOf({ability: "", associated: "slt", dc: {formula: "20"}}), {skill: "sleight-of-hand", dc: {value: 20}},
    "Manacles, with one associated skill as a string");
  const notes = [];
  assert.deepEqual(checkOf({associated: ["ath", "acr"], dc: {formula: "13"}}, {notes}), {skill: "athletics", dc: {value: 13}});
  assert.match(notes[0], /a choice of ath\/acr uses ath/u);
  assert.equal(checkOf({ability: "str", dc: {}}, {notes}), null, "no DC");
});

test("a save with nothing converted on it still rolls: its consequences are the description's", () => {
  const command = {...burst, _id: "testCommand00001", name: "Test Command", system: {...burst.system, level: 1,
    activities: {a: activity("save", {save: {ability: "wis", dc: {calculation: "spellcasting", formula: ""}}, damage: {parts: []}})}}};
  const [item] = convertItem(command).items;
  assert.deepEqual([item.type, item.system.definition.save.ability, item.system.definition.damage ?? []], ["action", "wits", []]);
  assert.ok(item.flags.wildpath.conversion.notes.includes("rolled (save); what it does is by hand"));
  // Nothing set: the ability and DC its text states once (a 2014 stat block's).
  const [kiss] = convertItem({...command, _id: "testKiss00000001", name: "Draining Kiss", system: {...command.system,
    description: {value: "<p>The target must make a DC 15 Constitution saving throw against this magic.</p>"},
    activities: {a: activity("save", {save: {ability: [], dc: {calculation: "", formula: ""}}, damage: {parts: []}})}}}).items;
  assert.deepEqual(kiss.system.definition.save, {ability: "fortitude", dc: {value: 15}});
});

test("2024 Speed multipliers: Haste doubles, Slow halves every Speed or one mode's, and 0 stops every Speed", () => {
  const multiplier = (value, type="multiply", key="system.attributes.movement.multiplier") => ({name: "Speed",
    system: {changes: [{key, value, type}]}});
  const [hasted] = effectRules(multiplier(2));
  assert.deepEqual([hasted.type, hasted.data.domains, hasted.data.value], ["Modifier", ["speed.multiplier"], 2]);
  assert.deepEqual(effectRules(multiplier(0.5, "multiply", "system.attributes.movement.fly"))[0].data,
    {domains: ["speed.fly.multiplier"], modifierType: "untyped", value: 0.5});
  assert.deepEqual(effectRules(multiplier(-10, "add", "system.attributes.movement.swim"))[0].data,
    {domains: ["speed.swim"], modifierType: "untyped", value: -10}, "Ray of Frost on a swimming Speed");
  assert.deepEqual(effectRules(multiplier(0, "override", "system.attributes.movement.climb"))[0].data.domains, ["speed.climb.multiplier"],
    "a mode set to 0 (Caltrops)");
  const notes = [];
  assert.deepEqual(effectRules(multiplier(0, "override"), notes).map(rule => [rule.type, rule.data.maximum]), [["ResourceCap", 0]]);
  assert.deepEqual(notes, []);
  assert.deepEqual(effectRules(multiplier("-10", "add", "system.attributes.movement.bonus"))[0].data.domains,
    ["resources.movement.max", "speed"], "Ray of Frost: every Speed");
  assert.deepEqual(effectRules(multiplier(1, "add", "system.attributes.death.roll.mode"))[0].data, {domains: ["save.death"],
    mode: "advantage"}, "Beacon of Hope");
  assert.deepEqual(effectRules(multiplier("1", "override", "flags.dnd5e.initiativeAdv"))[0].data, {domains: ["initiative"],
    mode: "advantage"});
});

test("a damage bonus with dice is extra damage on each hit: its own type, or the attack's", () => {
  const favor = effectRules({name: "Divine Favor", system: {changes: [{key: "system.bonuses.mwak.damage", value: "1d4[radiant]", type: "add"}]}});
  assert.deepEqual(favor.map(rule => [rule.type, rule.data.domains, rule.data.damageType, rule.predicate]),
    [["ExtraDamage", ["damage.weapon"], "radiant", {tagsAny: ["melee"]}]]);
  const notes = [];
  const reduced = effectRules({name: "Reduced", system: {changes: [{key: "system.bonuses.rwak.damage", value: "- 1d4", type: "add"}]}}, notes);
  assert.deepEqual(reduced.map(rule => [rule.type, rule.data.domains, rule.data.subtract, rule.data.expression.faces]),
    [["ExtraDamage", ["damage.weapon"], true, 4]], "a penalty in dice is taken off each hit");
  // dnd5e 2024's Reduce: a subtract change of 1d4 on its weapon damage rolls.
  const reduce = {name: "Reduced", system: {changes: [{key: "system.rolls.damage.mwak.bonus", value: "1d4", type: "subtract"}]}};
  const subtracted = effectRules(reduce, notes, {text: "deal 1d4 less damage on a hit (this can't reduce the damage below 1)."});
  assert.deepEqual(subtracted.map(rule => [rule.data.subtract, rule.data.minimum, rule.predicate]), [[true, 1, {tagsAny: ["melee"]}]]);
  assert.equal(effectRules(reduce, notes, {text: "deal 1d4 less damage."})[0].data.minimum, undefined);
  assert.equal(effectRules(reduce, notes, {text: "it also subtracts 1d8 from all its damage rolls."})[0].data.minimum, undefined,
    "Ray of Enfeeblement's text sets no minimum");
  const enfeebled = effectRules({name: "Enervated", system: {changes: ["mwak", "rwak", "msak", "rsak"].map(kind =>
    ({key: `system.rolls.damage.${kind}.bonus`, value: "1d8", type: "subtract"}))}}, notes);
  assert.deepEqual(enfeebled.map(rule => [rule.data.domains, rule.predicate]), [[["damage"], undefined]],
    "on all four kinds of attack: every damage roll");
  assert.equal(notes.length, 0);
});

test("spell effects dnd5e leaves empty take their 2024 rules by hand: Blur, even with no effect named", () => {
  const blur = {_id: "testBlur00000001", name: "Blur", type: "spell", img: "systems/dnd5e/icons/spell.webp",
    effects: [{_id: "blurred", name: "Blurred", transfer: false, system: {changes: []}, duration: {value: 60, units: "seconds"}}],
    system: {source: SRD, identifier: "blur", level: 2, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {units: "self"}, target: {affects: {type: "self"}, template: {}},
      activities: {a: activity("utility", {effects: []})}}};
  const [item] = convertItem(blur).items;
  const [effect] = item.system.definition.effects;
  assert.deepEqual([effect.name, effect.concentration, effect.ruleElements[0].data], ["Blurred", true, {domains: ["attacked"], mode: "disadvantage"}]);
  assert.deepEqual(item.flags.wildpath.conversion.notes, []);
});

test("an area that keeps acting by its 2024 wording becomes a lasting area repeating its save on a creature", () => {
  const definition = {id: "action:moonbeam", label: "Moonbeam", targeting: {type: "area"}, area: {shape: "radial", size: {value: 5, unit: "ft"}},
    save: {ability: "fortitude", dc: {value: 15}}, damage: [{id: "damage-1", expression: {type: "dice", number: 2, faces: 10},
      damageType: "radiant", saveOutcomePolicy: {success: "half", failure: "full"}}],
    effects: [{id: "effect-1", type: "condition", conditionId: "blinded", concentration: true}]};
  const spell = (text, duration={value: 1, units: "minute"}) => ({document: {name: "Moonbeam", system: {description: {value: text}}},
    system: {duration, properties: ["concentration"]}, definition});
  const lasting = lastingArea(spell("<p>A creature also makes this save when it enters the spell's area or ends its turn there. "
    + "A creature makes this save only once per turn.</p>"));
  const {duration, concentration, triggers: [trigger, ...others], affects, oncePerTurn} = lasting.area.persistence;
  assert.deepEqual([duration, concentration, trigger.on, others, oncePerTurn, affects],
    [{unit: "round", value: 10}, true, ["area.entered", "turn.ended"], [], undefined, undefined], "one trigger on the shared record");
  assert.deepEqual([trigger.action.save, trigger.action.damage.length, trigger.action.effects[0].concentration, trigger.action.costs],
    [definition.save, 1, undefined, {allOf: []}], "the same save and damage; the area holds the concentration");
  assert.equal(validateActionDefinition(lasting).ok, true);
  const guardians = lastingArea(spell("Whenever an enemy you can see enters the Emanation or ends its turn there, it makes a save."));
  assert.equal(guardians.area.persistence.affects, "enemies");
  // 2024 Sleet Storm, Web: a creature saves on entering or starting its turn there, not when it is cast; the triggers do it all.
  // With no "only once per turn", entering (once a turn, its own record) and starting a turn there are separate triggers.
  const sleet = lastingArea(spell("When a creature enters the Cylinder for the first time on a turn or starts its turn there, it saves."));
  assert.deepEqual([sleet.area.persistence.triggers.map(entry => [entry.on, entry.once, entry.action.save]), sleet.area.persistence.oncePerTurn,
    sleet.save, sleet.damage, sleet.effects],
    [[[["area.entered"], "turn", definition.save], [["turn.started"], undefined, definition.save]], false, undefined, undefined, undefined]);
  assert.equal(validateActionDefinition(sleet).ok, true);
  assert.deepEqual(lastingArea(spell("When it appears, each creature in it saves. A creature that enters it or starts its turn there saves."))
    .save, definition.save, "one that also acts when it appears keeps its cast's save");
  assert.equal(lastingArea(spell("It burns when a creature enters it or ends its turn there.", {})), null, "no duration (Oil)");
  assert.equal(lastingArea(spell("Each creature in the area makes a save.")), null, "no repeating wording");
});

test("a save its caster's turn repeats (Earthquake) is a caster-turn trigger on the ground, and an untimed condition outlasts concentration", () => {
  const quake = (text, extra={}) => convertItem({_id: "testQuakeSpell01", name: "Quake", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "quake", level: 8, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {value: "500", units: "ft"}, duration: {value: "1", units: "minute"},
      target: {template: {type: "circle", size: "100", units: "ft"}, affects: {}}, description: {value: text}, ...extra,
      activities: {a: activity("save", {save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}}})}}}).items[0].system.definition;
  const shakes = quake("<p>The ground there is Difficult Terrain.</p><p>When you cast this spell and at the end of each of your turns for the "
    + "duration, each creature on the ground in the area makes a Dexterity saving throw. On a failed save, a creature has the "
    + "&amp;Reference[Prone apply=false] condition, and its Concentration is broken.</p>");
  const {elevation, concentration, triggers} = shakes.area.persistence;
  const prone = {id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"};
  assert.deepEqual([elevation, concentration, shakes.effects], [{bottom: 0, top: 0}, true, [prone]],
    "only those on the ground; its Prone has no time in its sentence, so it stays when concentration ends");
  assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.turnOf, trigger.once, trigger.action.save, trigger.action.effects]),
    [[["turn.ended"], "source", undefined, shakes.save, [prone]]], "the same save again as its caster's turn ends");
  assert.equal(validateActionDefinition(shakes).ok, true);
  // A condition its sentence times stays its caster's to hold (Hideous Laughter's "for the duration"); one its caster's
  // turn does not repeat is no trigger, and a flyer is reached when the text does not say "on the ground".
  const held = quake("<p>The ground there is Difficult Terrain.</p><p>Each creature in the area makes a Dexterity saving throw. On a "
    + "failed save, a creature has the &amp;Reference[Prone apply=false] condition for the duration.</p>");
  assert.deepEqual([held.effects[0].concentration, held.area.persistence.triggers, held.area.persistence.elevation], [true, [], undefined]);
  assert.equal(quake("<p>On a failed save, a creature has the &amp;Reference[Restrained] condition until it escapes.</p>")
    .effects[0].concentration, true, "an end its sentence names (\"until it escapes\") keeps it held");
});

test("\"its Concentration is broken\" and \"lose Concentration\" end their targets' concentration, in a lasting area's triggers too", () => {
  const quake = text => convertItem({_id: "testQuakeSpell01", name: "Quake", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "quake", level: 8, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {value: "500", units: "ft"}, duration: {value: "1", units: "minute"},
      target: {template: {type: "circle", size: "100", units: "ft"}, affects: {}}, description: {value: text},
      activities: {a: activity("save", {save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}}})}}}).items[0].system.definition;
  const failed = {concentration: true, on: "failure"};
  // Earthquake: the cast and its caster-turn repeat both break the concentration of those that fail.
  const shakes = quake("<p>When you cast this spell and at the end of each of your turns for the duration, each creature on the ground in "
    + "the area makes a Dexterity saving throw. On a failed save, a creature has the &amp;Reference[Prone apply=false] condition, and its "
    + "Concentration is broken.</p>");
  assert.deepEqual([shakes.ends, shakes.area.persistence.triggers.map(trigger => trigger.action.ends)], [failed, [failed]]);
  assert.equal(validateActionDefinition(shakes).ok, true);
  // Sleet Storm: nothing happens as it appears, so the cast ends nothing (it has no save to gate it); both triggers do.
  const sleet = quake("<p>Ground in the Cylinder is &amp;Reference[difficultterrain]. When a creature enters the Cylinder for the first time "
    + "on a turn or starts its turn there, it must succeed on a Dexterity saving throw or have the &amp;Reference[prone] condition and lose "
    + "&amp;Reference[concentration].</p>");
  assert.deepEqual([sleet.save, sleet.ends, sleet.area.persistence.triggers.map(trigger => [trigger.on, trigger.action.ends])],
    [undefined, undefined, [[["area.entered"], failed], [["turn.started"], failed]]]);
  assert.equal(validateActionDefinition(sleet).ok, true);
  // Another save's sentence (a Thunderous Greatclub's Constitution save), "you lose" and "your Concentration" are not its own.
  for ( const text of ["Each creature in the area must succeed on a Dexterity saving throw or have the Prone condition. If that creature is "
    + "also concentrating, it must succeed on a Constitution saving throw or its Concentration is broken.",
  "Each creature in the area must succeed on a Dexterity saving throw or have the Prone condition. If you fail, you lose Concentration.",
  "Each creature in the area must succeed on a Dexterity saving throw or have the Prone condition. If your Concentration is broken, it ends."] ) {
    assert.equal(quake(`<p>${text}</p>`).ends, undefined, text);
  }
  // A negated loss is none ("can't", "cannot", "doesn't", "won't" lose), where the same sentence unnegated is one.
  const prone = "<p>Each creature in the area must succeed on a Dexterity saving throw or have the Prone condition. A creature in the area ";
  assert.deepEqual(quake(`${prone}loses Concentration.</p>`).ends, failed);
  for ( const negated of ["can't lose", "can’t lose", "cannot lose", "doesn't lose", "won't lose", "does not lose"] ) {
    assert.equal(quake(`${prone}${negated} Concentration.</p>`).ends, undefined, negated);
  }
  // An Action with no save of its own (a damage activity a lasting area repeats) takes no loss its sentence gives a failed save.
  const unsavedQuake = convertItem({_id: "testQuakeSpell02", name: "Quake", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "quake", level: 8, preparation: {mode: "prepared"}, properties: ["vocal"],
      activation: {type: "action"}, range: {value: "500", units: "ft"}, duration: {value: "", units: "inst"},
      target: {template: {type: "circle", size: "100", units: "ft"}, affects: {}}, description: {value: "<p>Each creature in the area takes "
        + "2d6 Bludgeoning damage. On a failed save, a creature has the Prone condition, and its Concentration is broken.</p>"},
      activities: {a: activity("damage", {damage: {parts: [{number: 2, denomination: 6, types: ["bludgeoning"], bonus: ""}]}})}}})
    .items[0].system.definition;
  assert.deepEqual([unsavedQuake.save, unsavedQuake.damage?.length, unsavedQuake.ends], [undefined, 1, undefined]);
  // An unsaved repeat (2024 Wall of Fire's entering damage) carries no `ends`: without a save it would reach everyone in it.
  const wall = {id: "action:wall", label: "Wall", targeting: {type: "area"}, area: {shape: "line", size: {value: 60, unit: "ft"}},
    save: {ability: "agility", dc: {value: 15}}, ends: failed, damage: [{id: "damage-1", expression: {type: "dice", number: 5, faces: 8},
      damageType: "fire", saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const walled = lastingArea({document: {name: "Wall", system: {description: {value: "A creature also takes this damage when it enters the wall or ends its turn there."}}},
    system: {duration: {value: 1, units: "minute"}, properties: ["concentration"], activities: {b: {type: "damage", damage: {parts: []}}}}, definition: wall});
  assert.deepEqual([walled.ends, walled.area.persistence.triggers.map(trigger => [trigger.action.save, trigger.action.ends])],
    [failed, [[undefined, undefined], [undefined, undefined]]]);
  // A repeat activity of its own (Wall of Thorns' Traversal Save) carries its own save's `ends` into each trigger.
  const repeated = lastingArea({document: {name: "Wall", system: {description: {value: "A creature also takes this damage when it enters the wall or ends its turn there."}}},
    system: {duration: {value: 1, units: "minute"}, properties: ["concentration"], activities: {}}, definition: wall,
    repeat: {save: wall.save, ends: failed, damage: wall.damage}});
  assert.deepEqual(repeated.area.persistence.triggers.map(trigger => [trigger.action.save, trigger.action.ends]),
    [[wall.save, failed], [wall.save, failed]]);
});

test("a lasting area's openings, its structures' damage and a collapse are read from its text (Earthquake: opens, gmPrompt)", () => {
  const passive = (id, data) => activity("save", {_id: id, name: id, activation: {type: "", override: true}, ...data});
  const quake = (text, extra={}) => convertItem({_id: "testQuakeSpell01", name: "Quake", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "quake", level: 8, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {value: "500", units: "ft"}, duration: {value: "1", units: "minute"},
      target: {template: {type: "circle", size: "100", units: "ft"}, affects: {}}, description: {value: text},
      activities: {a: activity("save", {save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}}}), ...extra}}});
  const shake = "<p>When you cast this spell and at the end of each of your turns for the duration, each creature on the ground in the area "
    + "makes a Dexterity saving throw. On a failed save, a creature has the &amp;Reference[Prone] condition.</p>";
  const fissures = "<p><strong>Fissures.</strong> A total of [[/r 1d6]] fissures open in the spell's area at the end of the turn you cast it. "
    + "Each fissure is [[/r 1d10 * 10]] feet deep and 10 feet wide. A creature in the same space as a fissure must succeed on a Dexterity "
    + "saving throw or fall in. A creature that successfully saves moves with the fissure's edge as it opens.</p>";
  const structures = "<p><strong>Structures.</strong> The tremor deals [[/damage 50 type=bludgeoning]] damage to any structure in contact "
    + "with the ground in the area when you cast the spell and at the end of each of your turns until the spell ends. A creature within a "
    + "distance from a collapsing structure equal to half the structure's height makes a Dexterity saving throw. On a failed save, the creature "
    + "takes 12d6 Bludgeoning damage, has the &amp;Reference[Prone apply=false] condition, and is buried in the rubble. On a successful save, "
    + "the creature takes half as much damage only.</p>";
  // dnd5e's passive saves for the fissures and the collapse, which the reads stand for.
  const own = {b: passive("actFissure", {save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}}, damage: {parts: []}}),
    c: passive("actCollapse", {save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}},
      damage: {parts: [{number: 12, denomination: 6, types: ["bludgeoning"], bonus: ""}], onSave: "half"}})};
  const converted = quake(`${shake}${fissures}${structures}`, own);
  const definition = converted.items[0].system.definition;
  const {triggers, oncePerTurn} = definition.area.persistence;
  const dc = definition.save.dc;
  assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.turnOf, trigger.once, trigger.action.targeting?.type]),
    [[["turn.ended"], "source", "area", "self"], [["turn.ended"], "source", undefined, "self"], [["turn.ended"], "source", undefined, undefined]],
    "the openings once in the area's life, then the structures, then the save, each on its caster's turn");
  // The openings and the structures keep records of their own, so the save keeps the area's once per turn.
  assert.equal(oncePerTurn, undefined);
  const opening = {schemaVersion: 1, id: `${definition.id}:opening`, label: "Fissure", costs: {allOf: []}, tags: ["spell"],
    save: {ability: "agility", dc}, push: {out: true, on: "success"},
    gmPrompt: [{for: "failed", action: {schemaVersion: 1, id: `${definition.id}:fall`, label: "Fissure", costs: {allOf: []}, fall: {}}}]};
  assert.deepEqual(triggers[0].action.opens, {label: "Fissure", count: {type: "dice", number: 1, faces: 6},
    depth: {type: "multiply", terms: [{type: "dice", number: 1, faces: 10}, {type: "constant", value: 10}]}, width: {value: 10, unit: "ft"},
    persistence: {walls: "open", dispellable: false, elevation: {bottom: 0, top: 0}, triggers: [{on: ["area.created"], action: opening}]}});
  const objects = ["spell", "affects:objects"];
  const entries = [{for: "picked", action: {schemaVersion: 1, id: `${definition.id}:structure-damage`, label: "Structure", costs: {allOf: []},
    tags: objects, damage: [{id: "structures", expression: {type: "constant", value: 50}, damageType: "bludgeoning"}]}},
  {for: "picked", action: {schemaVersion: 1, id: `${definition.id}:collapse`, label: "Collapsing structure", costs: {allOf: []}, tags: objects,
    save: {ability: "agility", dc}, damage: [{id: "collapse", expression: {type: "dice", number: 12, faces: 6}, damageType: "bludgeoning",
      saveOutcomePolicy: {success: "half", failure: "full"}}],
    effects: [{id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]}}];
  assert.deepEqual([definition.gmPrompt, triggers[1].action.gmPrompt], [entries, entries], "as it is cast and as its caster's turn ends");
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(converted.items.length, 1, "the passive saves are no Actions of their own");
  assert.ok(!converted.notes.some(note => note.includes("passive or triggered")), "nor passive abilities by hand");
  assert.ok(converted.notes.includes("collapse: what else its sentence says is by hand"), "being buried in the rubble");
  const unburied = quake(`${shake}${structures.replace(", and is buried in the rubble", "")}`, own);
  assert.ok(!unburied.notes.some(note => note.startsWith("collapse:")), "a collapse with nothing more to it is all read");
  // Without its read the passive saves stay by hand; without "on the ground" an opening lies at any height; a structure
  // sentence not on the turns repeats nothing; the Thunderous Greatclub's "Structures ... take 50" is none of these.
  const bare = quake(shake, own);
  assert.deepEqual([bare.items[0].system.definition.gmPrompt, bare.items[0].system.definition.area.persistence.triggers.length,
    bare.notes.filter(note => note.includes("passive or triggered")).length], [undefined, 1, 2]);
  const flying = quake(`${shake.replace("on the ground ", "")}${fissures}`).items[0].system.definition;
  assert.equal(flying.area.persistence.triggers[0].action.opens.persistence.elevation, undefined);
  const once = quake(`${shake}<p>The tremor deals [[/damage 50 type=bludgeoning]] damage to any structure when you cast the spell.</p>`)
    .items[0].system.definition;
  assert.deepEqual([once.gmPrompt.map(entry => entry.action.id), once.area.persistence.triggers.length], [[`${definition.id}:structure-damage`], 1]);
  const club = quake(`${shake}<p>Structures in contact with the ground in that area take 50 Bludgeoning damage. You can cause a 30-foot-deep, `
    + "10-foot-wide fissure to open up on the ground anywhere in the area.</p>").items[0].system.definition;
  assert.deepEqual([club.gmPrompt, club.area.persistence.triggers.length], [undefined, 1]);
});

test("a wall its text breaches section by section blocks, has sections and leaves its passive save in each opened one (Wall of Ice)", () => {
  const dex = {save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}},
    damage: {onSave: "half", parts: [{number: 10, denomination: 6, bonus: "", types: ["cold"], scaling: {mode: "whole", number: 2}}]}};
  const save = (id, name, template, data=dex) => activity("save", {_id: id, name, target: {template, affects: {}, override: true}, ...data});
  const frigid = activity("save", {_id: "actFrigid", name: "Cold Sheet", activation: {type: "", override: true},
    save: {ability: ["con"], dc: {calculation: "spellcasting", formula: ""}},
    damage: {onSave: "half", parts: [{number: 5, denomination: 6, bonus: "", types: ["cold"], scaling: {mode: "whole", number: 1}}]}});
  const sections = "<p>The wall is an object. It has AC 12 and 30 Hit Points per 10-foot section, and it has Immunity to Cold, Poison, and "
    + "Psychic damage and Vulnerability to Fire damage. Reducing a 10-foot section of wall to 0 Hit Points destroys it and leaves behind a "
    + "sheet of frigid air in the space the wall occupied.</p>";
  const crossing = "<p>A creature moving through the sheet of frigid air for the first time on a turn makes a Constitution saving throw.</p>";
  const wall = (text, activities={b: frigid}) => convertItem({_id: "testIceWall00001", name: "Ice Wall", type: "spell", img: "systems/dnd5e/icons/spell.webp",
    effects: [], system: {source: SRD, identifier: "ice-wall", level: 6, school: "evo", preparation: {mode: "prepared"},
      properties: ["vocal", "concentration"], activation: {type: "action"}, range: {value: "120", units: "ft"}, duration: {value: "10", units: "minute"},
      target: {template: {}, affects: {}}, description: {value: text},
      activities: {a: save("actPanels", "Create Panels", {type: "wall", size: "10", count: "10", width: "1", height: "10", units: "ft"}),
        g: save("actGlobe", "Create Globe", {type: "sphere", size: "10", units: "ft"}), ...activities}}});
  const panelsOf = items => items.find(item => item.name.includes("Panels")).system.definition;
  const converted = wall(`${sections}${crossing}`);
  const panels = panelsOf(converted.items);
  const {persistence} = panels.area;
  const leaves = {on: ["area.entered", "area.exited"], once: "turn", action: {schemaVersion: 1, id: `${panels.id}:leaves`, label: "Cold Sheet",
    costs: {allOf: []}, tags: ["spell", "school:evocation", "spell:ice-wall"], save: {ability: "fortitude", dc: panels.save.dc},
    damage: [{id: "leaves-damage-1", expression: {type: "dice", number: 5, faces: 6}, damageType: "cold", provenance: "spell-base",
      saveOutcomePolicy: {success: "half", failure: "full"}}]}};
  assert.deepEqual([persistence.duration, persistence.concentration, persistence.blocks, persistence.triggers], [{unit: "round", value: 100},
    true, ["move", "sight"], []], "a lasting wall that stops movement and sight, with nothing of its own on entering");
  assert.deepEqual(persistence.sections, {size: 10, ac: 12, hp: 30, ruleElements: [
    {schemaVersion: 1, id: "section-immunity", type: "GrantImmunity", data: {damageTypes: ["cold", "poison", "psychic"]}},
    {schemaVersion: 1, id: "section-vulnerability", type: "GrantVulnerability", data: {damageTypes: ["fire"]}}],
  leaves: {triggers: [leaves]}}, "crossing a sheet is one save a turn, entering and leaving it");
  assert.deepEqual(panels.configuration[0].effects.map(effect => [effect.componentIds, effect.dice.number]),
    [[["damage-1"], 2], [["leaves-damage-1"], 1]], "a higher slot adds to the wall's damage and the sheet's, each its own");
  assert.deepEqual([panels.save.ability, panels.damage.map(part => part.id)], ["agility", ["damage-1"]], "its cast still saves as it appears");
  assert.equal(validateActionDefinition(panels).ok, true);
  assert.ok(!converted.notes.some(note => note.includes("passive or triggered")), "its passive save is the sheet's");
  assert.ok(!converted.items.find(item => item.name.includes("Panels")).flags.wildpath.conversion.notes.some(note => note.startsWith("concentration:")),
    "its caster concentrates on the lasting wall");
  // The globe has no sections (Q143); without the sheet's own sentence what is left stays by hand; without the sections'
  // sentence the wall is an instant area as before; Resistance reads as Immunity does.
  assert.equal(converted.items.find(item => item.name.includes("Globe")).system.definition.area.persistence, undefined);
  const unread = wall(sections);
  assert.deepEqual([panelsOf(unread.items).area.persistence.sections.leaves, panelsOf(unread.items).configuration[0].effects.length,
    unread.notes.filter(note => note.includes("passive or triggered")).length], [undefined, 1, 1]);
  assert.equal(panelsOf(wall(crossing).items).area.persistence, undefined);
  const lingering = panelsOf(wall(`${sections}<p>A creature that starts its turn in the sheet of frigid air makes a Constitution saving throw.</p>`).items);
  assert.deepEqual(lingering.area.persistence.sections.leaves.triggers.map(trigger => [trigger.on, trigger.once]), [[["turn.started"], undefined]],
    "a turn boundary its sentence names, as any lasting area's");
  assert.deepEqual(panelsOf(wall(sections.replace("Immunity to Cold, Poison, and Psychic damage and Vulnerability", "Resistance"), {}).items)
    .area.persistence.sections.ruleElements, [{schemaVersion: 1, id: "section-resistance", type: "GrantResistance", data: {damageTypes: ["fire"]}}]);
});

test("a lasting area's effect its text holds only while in the area ends on leaving it or with the area (endsWhen leavesArea)", () => {
  const halved = {id: "effect-1", type: "effect", name: "Half Speed", ruleElements: [], duration: {value: 600, units: "seconds"}, concentration: true};
  const prone = {id: "effect-2", type: "condition", conditionId: "prone"};
  const area = (text, effects, description=null) => lastingArea({document: {name: "Guardians", system: {description: {value: text}},
    effects: description == null ? [] : [{name: "Half Speed", description}]}, system: {duration: {value: 10, units: "minute"}, properties: []},
    definition: {id: "action:guardians", targeting: {type: "area"}, area: {shape: "emanation", size: {value: 15, unit: "ft"}},
      save: {ability: "will"}, effects}});
  const lasting = (...args) => area(...args).area.persistence.triggers[0].action.effects;
  const enters = "Whenever a creature enters the Emanation or ends its turn there, it saves. A creature makes this save only once per turn.";
  // 2024 Spirit Guardians: its effect's own description; 2014: the text's "speed is halved in the area".
  assert.deepEqual(lasting(`Any other creature's Speed is halved in the Emanation. ${enters}`, [halved],
    "<p>The creature's speed is halved while within the Emanation.</p>")[0].metadata, {endsWhen: "leavesArea"});
  assert.deepEqual(lasting(`An affected creature's speed is halved in the area. ${enters}`, [halved])[0].metadata, {endsWhen: "leavesArea"});
  assert.equal(lasting(`An affected creature's speed is halved in the area. ${enters}`, [halved])[0].concentration, undefined);
  // The area gives it as it appears (heldOnly), so the cast, which acts here, does not: only a save-gated or timed one stays the cast's.
  assert.equal(area(`An affected creature's speed is halved in the area. ${enters}`, [halved]).effects, undefined);
  assert.deepEqual(area(`An affected creature's speed is halved in the area. ${enters}`,
    [halved, {...halved, id: "effect-2", saveOutcomePolicy: "failure"}]).effects.map(effect => effect.id), ["effect-2"]);
  assert.deepEqual(area(`Its Speed is halved in the area. ${enters}`, [halved], "<p>Its speed is halved until the end of its next turn.</p>")
    .effects.map(effect => effect.id), ["effect-1"]);
  // Its own description timing it ("until the end of its next turn") is left alone, as is a text with no such words.
  assert.equal(lasting(`Its Speed is halved in the area. ${enters}`, [halved], "<p>Its speed is halved until the end of its next turn.</p>")[0]
    .metadata, undefined);
  assert.equal(lasting(enters, [halved])[0].metadata, undefined);
  // A condition only when a sentence naming it holds it there (Web's "Restrained condition while in the webs"), keeping its escape.
  const [webbed, fallen] = lasting(`On a failed save it has the Restrained condition while in the webs. It also falls Prone. ${enters}`,
    [{id: "effect-1", type: "condition", conditionId: "restrained", metadata: {escapeDC: "save"}}, prone]);
  assert.deepEqual([webbed.metadata, fallen.metadata], [{escapeDC: "save", endsWhen: "leavesArea"}, undefined]);
});

test("a lasting area its caster may move gets a Move Action: that action's cost and how far", () => {
  const moonbeam = {name: "Moonbeam", system: {description: {value: "<p>Until the spell ends, Dim Light fills the Cylinder, and you can take a "
    + "Magic action on later turns to move the Cylinder up to 60 feet.</p>"}}};
  const definition = {id: "action:moonbeam", area: {shape: "radial", persistence: {duration: {unit: "round", value: 10}}}};
  const move = moveAreaDefinition(moonbeam, definition);
  assert.deepEqual([move.costs.allOf[0].capability, move.moveArea, move.targeting.type], ["action", {of: "action:moonbeam", distance: 60}, "none"]);
  assert.equal(validateActionDefinition(move).ok, true);
  assert.equal(moveAreaDefinition(moonbeam, {id: "action:x", area: {shape: "radial"}}), null, "not a lasting area");
  assert.equal(validateActionDefinition({...move, moveArea: {of: "", distance: 60}}).ok, false);
});

test("a follow-up attack of a spell is at the level the spell was cast, answered by the authority, never asked", () => {
  const blade = {_id: "testFlameBlade01", name: "Test Blade", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "test-blade", level: 2, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "bonus"}, range: {units: "self"}, target: {affects: {}, template: {}},
      activities: {a: activity("utility", {name: "Evoke", consumption: {spellSlot: true}}),
        b: activity("attack", {name: "Slash", consumption: {spellSlot: false}, attack: {type: {value: "melee", classification: "spell"}},
          damage: {parts: [{number: 3, denomination: 6, bonus: "", types: ["fire"], scaling: {mode: "whole", number: 1}}]}})}}};
  const slash = convertItem(blade).items.find(item => item.name.includes("Slash"));
  const [choice] = slash.system.definition.configuration;
  assert.deepEqual([choice.id, choice.type, choice.fromCast, choice.options.map(option => option.value)],
    ["cast-level", "option", true, [2, 3, 4, 5, 6, 7, 8, 9]]);
  assert.deepEqual(choice.effects.map(effect => [effect.type, effect.levelChoiceId, effect.baseLevel]), [["scaleDamage", "cast-level", 2]]);
  assert.equal(validateActionDefinition(slash.system.definition).ok, true);
  const action = {flags: {wildpath: {source: {id: "testFlameBlade01"}}}};
  assert.deepEqual(castLevelChoices(slash.system.definition, action, {flags: {wildpath: {castLevels: {testFlameBlade01: 4}}}}), {"cast-level": 4});
  assert.deepEqual(castLevelChoices(slash.system.definition, action, {flags: {}}), {"cast-level": 2}, "never cast: its own level");
  assert.equal(castLevelChoices({configuration: []}, action, {}), null);
});

test("a creature its caster must see is only a target when seen, by its own words (Q127)", () => {
  const eligible = file => srdItem(file).system.definition.targeting.eligible;
  const seen = {equals: {path: "seenBySource", value: true}};
  for ( const file of ["banishment-phbsplBanishment", "eyebite-initial-cast-phbsplEyebite000", "mass-heal-phbsplMassHeal00",
    "acid-phbagAcid0000000", "channel-divinity-divine-spark-heal-phbclcChannelDiv"] ) assert.deepEqual(eligible(file), seen, file);
  // "you can see or hear"; one detected instead of seen; a chain's later targets; Turn Undead beside Divine Spark.
  for ( const file of ["vicious-mockery-phbsplViciousMoc", "detect-thoughts-probe-deeper-14j4oxk1aj731k00", "chain-lightning-phbsplChainLight"] ) {
    assert.equal(eligible(file), undefined, file);
  }
});

test("creatures whose type decides their save pass or fail it on their own (Q126)", () => {
  const read = text => typedSaveOutcomes(text).map(({data, predicate}) => [data.outcome, predicate]);
  assert.deepEqual(read("It must save. Constructs automatically succeed on the save."),
    [["automatic-success", {equals: {path: "save.saverType", value: "construct"}}]]);
  assert.deepEqual(read("DC 15, each creature near it (demons succeed automatically). Failure: Stunned."),
    [["automatic-success", {equals: {path: "save.saverSubtype", value: "demon"}}]]);
  assert.deepEqual(read("Constructs, Oozes, Monstrosities, and Undead succeed on the save automatically."),
    [["automatic-success", {oneOf: {path: "save.saverType", values: ["construct", "ooze", "monstrosity", "undead"]}}]]);
  assert.deepEqual(read("A Plant creature automatically fails the save."), [["automatic-failure", {equals: {path: "save.saverType", value: "plant"}}]]);
  assert.deepEqual(read("The rakshasa automatically succeeds on saving throws against spells. After 1 minute, it succeeds automatically. "
    + "The target succeeds automatically if it is Huge or larger."), [], "no creature type");
});

test("a creature immune to the condition its save names succeeds on its own (Sleep, on a Skeleton)", () => {
  assertReads(text => immuneSaveOutcomes(text)[0]?.predicate.equals.path, {
    reads: [{text: "Creatures that don't sleep, such as elves, or that have Immunity to the Exhaustion condition automatically succeed on saves against this spell.",
      expected: "save.immune.exhaustion"}],
    misses: [{name: "no immunity", text: "Creatures that don't sleep automatically succeed on saves against this spell."},
      {name: "immunity it gives", text: "Creatures in the area have Immunity to the Charmed condition."}]
  });
  const definition = srdItem("sleep-phbsplSleep00000").system.definition;
  const saver = file => {
    const owners = packed("srd-creatures", file).items.map(item => ({ruleElements: item.system.ruleElements ?? []}));
    return {getConditionImmunities: () => conditionImmunitiesFromRuleElements(owners)};
  };
  const outcomes = file => saveRollOutcomesFor({targetActor: saver(file), definition, ability: "wits", game: {}}).map(entry => entry.outcome);
  assert.deepEqual([outcomes("skeleton-mmSkeleton000000"), outcomes("goblin-warrior-mmGoblinWarrior0")], [["automatic-success"], []]);
});

test("a Fly Speed whose user descends safely when it ends says so (Wind Walk, Winged Boots); the Fly spell's does not", () => {
  const flight = file => srdItem(file)
    .system.definition.effects.flatMap(effect => effect.ruleElements).find(rule => rule.type === "GrantMovement").data.safeDescent;
  assert.deepEqual(["wind-walk-phbsplWindWalk00", "winged-boots-dmgWingedBoots00", "fly-phbsplFly0000000"].map(flight), [true, true, undefined]);
});

test("a spell its caster makes again on later turns gets that repeat, at the level cast and for no slot (Vampiric Touch, Call Lightning)", () => {
  const spell = (name, identifier, text, activities, target={}) => convertItem({_id: `test${identifier}`.replace(/\W/g, "").padEnd(16, "0").slice(0, 16), name,
    type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [], system: {source: SRD, identifier, level: 3, school: "evo",
      preparation: {mode: "prepared"}, properties: ["vocal", "concentration"], activation: {type: "action"}, duration: {value: "10", units: "minute"},
      range: {value: "120", units: "ft"}, target: {affects: {}, template: {}, ...target}, description: {value: `<p>${text}</p>`}, activities}});
  const dice = (number, denomination, types=[]) => ({number, denomination, bonus: "", types, scaling: {mode: "whole", number: 1}});
  const storm = spell("Test Storm", "test-storm", "A cloud appears with a 60-foot radius. Each creature within 5 feet of that point makes a Dexterity "
    + "saving throw, taking 3d10 Lightning damage on a failed save or half as much damage on a successful one.</p><p>Until the spell ends, you can take "
    + "a Magic action to call down lightning in that way again.</p><p>If you're outdoors in a storm when you cast this spell, you control it. "
    + "Under such conditions, the spell's damage increases by 1d10.", {
    a: activity("save", {_id: "actSave", save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}},
      damage: {onSave: "half", parts: [dice(3, 10, ["lightning"])]}}),
    b: activity("damage", {_id: "actStorm", sort: 1, damage: {parts: [dice(4, 10)]}})}, {template: {type: "cylinder", size: "60", units: "ft"}});
  assert.deepEqual(storm.items.map(item => item.name), ["Test Storm", "Test Storm (Again)"], "the storm's damage is a choice, not an Action");
  assert.deepEqual(storm.notes, [], "what it sustains is its repeat");
  const [cast, again] = storm.items.map(item => item.system.definition);
  storm.items.forEach(valid);
  assert.deepEqual([cast.area.size.value, again.area.size.value], [5, 5], "the point's 5 feet, not the cloud's 60");
  assert.deepEqual([cast, again].map(definition => definition.configuration.map(choice => choice.id)), [["spell-slot", "storm"], ["cast-level", "storm"]]);
  assert.equal(again.metadata.followUp, true);
  assert.deepEqual([cast, again].map(({tags}) => tags.includes("component:none")), [false, true], "a later use is no casting to counter or silence");
  assert.deepEqual(again.requires.all[0], {hasCondition: "test-storm"});
  assert.deepEqual(cast.effects.map(effect => [effect.slug, effect.appliesTo, effect.concentration]), [["test-storm", "source", true]]);
  const damageWith = value => resolveActionConfiguration({definition: again, actorSystem: {resources: {action: {value: 1, max: 1}}},
    choices: {"cast-level": 4, storm: value}}).configuration.effectiveDefinition.damage[0].expression.number;
  assert.deepEqual([damageWith("no"), damageWith(1)], [4, 5], "one more die above its level, one more in a storm");
  // A repeat in another way (a Bonus Action, a wording of its own) adds none.
  const other = spell("Test Heat", "test-heat", "It burns. Until the spell ends, you can take that action again as a Bonus Action.",
    {a: activity("damage", {_id: "actHeat", damage: {parts: [dice(2, 8, ["fire"])]}})});
  assert.equal(other.items.length, 1);
});

test("a spell's activity its text gives a later turn is a follow-up though dnd5e has it spend a slot (Detect Thoughts' Probe Deeper)", () => {
  const spell = text => ({_id: "testThoughts0001", name: "Test Thoughts", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "test-thoughts", level: 2, school: "div", preparation: {mode: "prepared"},
      properties: ["vocal", "concentration"], activation: {type: "action"}, duration: {value: "1", units: "minute"},
      range: {units: "self"}, target: {template: {}, affects: {}}, description: {value: text},
      activities: {
        a: activity("utility", {_id: "actSense", name: "Sense Thoughts", sort: 1, consumption: {spellSlot: true, targets: []}}),
        b: activity("save", {_id: "actProbe", name: "Probe Deeper", sort: 2, consumption: {spellSlot: true, targets: []},
          save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}},
          target: {template: {}, affects: {type: "creature", count: "1"}, override: true}})}}});
  const later = spell("<p>You sense thoughts.</p><p>As a Magic action on your next turn, you can try to probe deeper into the target's mind.</p>");
  const [sense, probe] = convertItem(later).items;
  assert.deepEqual([sense.system.definition.metadata?.followUp, probe.system.definition.metadata?.followUp], [undefined, true]);
  assert.deepEqual([sense.system.definition.configuration?.[0]?.id, probe.system.definition.configuration], ["spell-slot", undefined],
    "the cast spends a slot, probing none");
  valid(probe);
  // Only while the spell runs: the cast's marker on its caster, which its concentration sustains, not begun this turn.
  assert.equal(sense.system.definition.concentration, undefined);
  assert.deepEqual(sense.system.definition.effects.map(effect => [effect.slug, effect.appliesTo, effect.concentration, effect.duration]),
    [["test-thoughts", "source", true, {value: 1, units: "minutes"}]]);
  assert.deepEqual(probe.system.definition.requires, {all: [{hasCondition: "test-thoughts"},
    {not: {equals: {path: "startedThisTurn.test-thoughts", value: true}}}]});
  // Named in no later turn's sentence, it is another cast, spending a slot as dnd5e has it.
  const [, cast] = convertItem(spell("<p>You can probe deeper. Until the spell ends, you can sense thoughts on your later turns.</p>")).items;
  assert.deepEqual([cast.system.definition.metadata?.followUp, cast.system.definition.configuration?.[0]?.id], [undefined, "spell-slot"]);
  // An item's cast of it: probing spends none of the item's charges, nor a stat block's daily use.
  const medallion = {_id: "testMedallion001", name: "Test Medallion", type: "equipment", system: {source: SRD, type: {value: "trinket"},
    properties: ["mgc"], uses: {max: "3", spent: 0, recovery: [{period: "dawn", type: "recoverAll"}]},
    activities: {c: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.testThoughts0001", level: "2", ability: ""},
      consumption: {targets: [{type: "itemUses", value: "1"}]}})}}};
  const [, castSense, castProbe] = convertItem(medallion, {spells: {testThoughts0001: later}}).items;
  assert.deepEqual([castSense.system.definition.costs.allOf, castProbe.system.definition.costs.allOf],
    [[{capability: "action", amount: 1}, {capability: "test-medallion", amount: 1}], [{capability: "action", amount: 1}]]);
  assert.equal(castProbe.system.definition.metadata.followUp, true);
  const block = {_id: "testCasting00002", name: "Spellcasting", type: "feat", system: {source: SRD, activities: {c: activity("cast", {spell: {uuid:
    "Compendium.dnd5e.spells24.Item.testThoughts0001", level: "2", ability: ""}, uses: {max: "1", recovery: [{period: "day", type: "recoverAll"}]},
    consumption: {targets: [{type: "activityUses", value: "1"}]}})}}};
  const [blockSense, blockProbe] = convertItem(block, {spells: {testThoughts0001: later}, creature: {name: "Test"}}).items;
  assert.equal(blockSense.system.definition.costs.allOf.length, 2, "the cast spends its daily use");
  assert.deepEqual(blockProbe.system.definition.costs.allOf, [{capability: "action", amount: 1}], "probing spends none");
  assert.equal(blockProbe.system.definition.requires.all[0].hasCondition, "test-thoughts", "nor without the cast's marker");
  assert.equal(blockSense.system.definition.effects.some(effect => effect.slug === "test-thoughts"), true);
  // A 2014 stat block's copy with uses a day (modernSpellCopy): the cast spends one, probing none.
  const copy = {_id: "legacyThoughts01", name: "Test Thoughts", type: "spell", system: {source: {license: "", rules: "2014"}, level: 2,
    preparation: {mode: "innate"}, uses: {value: 1, max: "1", per: "day"}, activation: {type: "action", cost: 1}, description: {value: "<p>Thoughts.</p>"}}};
  const {actor} = convertActor({_id: "testMind00000001", name: "Test Mind", type: "npc", system: {source: {license: "", rules: "2014"},
    details: {cr: 3}, abilities: {int: {value: 16}}, attributes: {hp: {max: 30}, movement: {walk: "30"}, spellcasting: "int"}, traits: {size: "med"}},
    items: [copy]}, {licensed: () => true, spells: {testThoughts0001: later}});
  const [copySense, copyProbe] = actor.items.filter(item => item.type === "action");
  assert.equal(copySense.system.definition.costs.allOf.some(cost => cost.capability === "test-thoughts"), true, "one of its uses");
  assert.deepEqual([copyProbe.system.definition.costs.allOf, copyProbe.system.definition.metadata.followUp],
    [[{capability: "action", amount: 1}], true]);
});

test("Hunter's Mark and Hex mark their target: extra damage on the caster's hits, Hex's one chosen ability, no slot to move it", () => {
  const spell = (id, name, effects, activities) => ({_id: id, name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects,
    system: {source: SRD, identifier: name === "Hex" ? "hex" : "hunters-mark", level: 1, preparation: {mode: "prepared"},
      properties: ["vocal", "concentration"], activation: {type: "bonus"}, range: {units: "ft", value: 90},
      target: {affects: {type: "creature", count: 1}, template: {}}, activities}});
  const markEffect = {_id: "mark", name: "Hunter's Mark", transfer: false, statuses: ["marked"], system: {changes: []},
    duration: {value: 3600, units: "seconds"}};
  const markTarget = {affects: {type: "creature", count: 1}, template: {}};
  const hunters = convertItem(spell("testHuntersMark1", "Hunter's Mark", [markEffect], {
    a: activity("utility", {name: "Mark Creature", target: markTarget, effects: [{_id: "mark"}], consumption: {spellSlot: true}}),
    b: activity("utility", {name: "Move Mark", target: markTarget, effects: [{_id: "mark"}], consumption: {spellSlot: false}})})).items;
  const [mark, move] = hunters;
  const [effect] = mark.system.definition.effects;
  assert.deepEqual([effect.slug, effect.concentration, effect.ruleElements[0].type, effect.ruleElements[0].data.damageType,
    effect.ruleElements[0].predicate], ["hunters-mark", true, "ExtraDamage", "force", {equals: {path: "attack.fromAttacker.hunters-mark", value: true}}]);
  assert.equal(mark.system.definition.configuration?.length, 1, "marking spends a slot");
  assert.equal(move.system.definition.configuration, undefined, "moving the mark spends none");
  assert.deepEqual([mark.system.definition.metadata?.followUp, move.system.definition.metadata?.followUp], [undefined, true],
    "moving the mark continues its concentration");
  assert.deepEqual(mark.flags.wildpath.conversion.notes, []);
  assert.equal(validateActionDefinition(mark.system.definition).ok, true);

  const hexed = (id, name, key) => ({_id: id, name, transfer: false, statuses: ["cursed"], duration: {value: 3600, units: "seconds"},
    system: {changes: [{key: `system.abilities.${key}.check.roll.mode`, value: -1, type: "add"}]}});
  const [hex] = convertItem(spell("testHex000000001", "Hex", [hexed("s", "Hexed Strength", "str"), hexed("d", "Hexed Dexterity", "dex")], {
    a: activity("utility", {name: "Place Curse", target: markTarget, effects: [{_id: "s"}, {_id: "d"}]})})).items;
  const {effects, configuration} = hex.system.definition;
  assert.deepEqual(effects.map(entry => [entry.slug, entry.ruleElements.map(rule => rule.type)]),
    [["hex", ["RollMode", "ExtraDamage", "RollMode"]], ["hex", ["RollMode", "ExtraDamage", "RollMode"]]]);
  // Its checks' roll mode on that ability's saves too, only with Eldritch Hex's marker.
  assert.deepEqual(effects.map(entry => [entry.ruleElements[2].data.domains, entry.ruleElements[2].data.mode, entry.ruleElements[2].predicate]),
    [[["save.might"], "disadvantage", {hasCondition: "hex-saves"}], [["save.agility"], "disadvantage", {hasCondition: "hex-saves"}]]);
  const choice = configuration.find(entry => entry.id === "effect-choice");
  assert.deepEqual([choice.type, choice.label, choice.options.map(option => option.label), choice.effects[0]],
    ["option", "Ability", ["Hexed Strength", "Hexed Dexterity"], {type: "keepEffect", effectIds: ["effect-1", "effect-2"],
      keep: {"effect-option-1": ["effect-1"], "effect-option-2": ["effect-2"]}}]);
  assert.equal(validateActionDefinition(hex.system.definition).ok, true);
});

test("ability score changes become AbilityScore rules: a Belt's at-least, an Ioun Stone's +2 to 20, a Tome's +2 to 30", () => {
  const effect = (name, changes) => ({name, changes: changes.map(([key, type, value]) => ({key, type, value}))});
  const notes = [];
  const rules = [
    ...effectRules(effect("Headband", [["system.abilities.int.value", "upgrade", 19]]), notes),
    ...effectRules(effect("Ioun Stone", [["system.abilities.str.value", "add", 2], ["system.abilities.str.value", "downgrade", 20]]), notes),
    ...effectRules(effect("Tome", [["system.abilities.wis.value", "add", 2], ["system.abilities.wis.max", "upgrade", 30]]), notes),
    ...effectRules(effect("Wish", [["system.abilities.str.value", "downgrade", 3]]), notes)];
  assert.deepEqual(rules.map(rule => [rule.type, rule.data]), [
    ["AbilityScore", {ability: "intellect", mode: "upgrade", value: 19}],
    ["AbilityScore", {ability: "might", mode: "add", value: 2, maximum: 20}],
    ["AbilityScore", {ability: "wits", mode: "add", value: 2, maximum: 30}],
    ["AbilityScore", {ability: "might", mode: "downgrade", value: 3}]]);
  assert.deepEqual(notes, []);
  effectRules(effect("Draining", [["system.abilities.str.value", "add", "-1d4"]]), notes);
  assert.equal(notes.length, 1, "a rolled change is left by hand");
});

test("charges its text gives when dnd5e leaves its uses empty (a Dragon Orb's 7, regaining 1d4 + 3 at dawn)", () => {
  const [, used] = convertItem({_id: "testOrbCharges01", name: "Test Orb", type: "equipment", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "test-orb", uses: {max: "", spent: 0, recovery: []},
      description: {value: "<p>The orb has 7 charges and regains 1d4 + 3 expended charges daily at dawn.</p>"},
      activities: {a: activity("utility", {consumption: {targets: [{type: "itemUses", value: "2", target: ""}]}})}}}).items;
  assert.ok(used.system.definition.costs.allOf.some(cost => (cost.capability === "test-orb") && (cost.amount === 2)));
  const pool = used.system.ruleElements.find(rule => rule.type === "GrantResource").data;
  assert.deepEqual([pool.maximum, pool.regain.longRest.terms[0]], [{type: "constant", value: 7}, {type: "dice", number: 1, faces: 4}]);
  assert.equal(used.flags.wildpath.conversion.notes.some(note => note.startsWith("consumption: itemUses")), false);
  for ( const file of packFiles("srd-items").filter(file => file.startsWith("dragon-orb")) ) {
    const orb = srdItem(file);
    assert.equal(orb.flags.wildpath.conversion.notes.some(note => note.startsWith("consumption: itemUses")), false, file);
  }
});

test("\"(@scaling)d6\": as many dice as the uses spent, a number chosen when used (Staff of Striking, Healing Light)", () => {
  const used = convertItem({_id: "testHealLight001", name: "Test Light", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "test-light", uses: {max: "5", spent: 0, recovery: [{period: "lr", type: "recoverAll"}]},
      description: {value: ""}, activities: {a: activity("heal", {activation: {type: "bonus", override: false},
        target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, range: {override: false, units: "ft", value: "60"},
        healing: {number: null, denomination: null, types: ["healing"], custom: {enabled: true, formula: "(@scaling)d6"}},
        consumption: {scaling: {allowed: true, max: "3"}, targets: [{type: "itemUses", value: "1", target: "", scaling: {mode: "amount"}}]}})}}}).items.find(item => item.type === "action");
  const definition = used.system.definition;
  assert.deepEqual([definition.healing[0].expression, definition.costs.allOf.some(cost => cost.capability === "test-light")],
    [{type: "dice", number: 1, faces: 6}, false]);
  assert.deepEqual(definition.configuration, [{id: "spent", type: "number", label: "Test Light", required: true, min: 1, max: 3,
    effects: [{type: "spendAmount", resourceId: "test-light", componentIds: ["healing-1"], collection: "healing", faces: 6}]}]);
  assert.deepEqual(used.flags.wildpath.conversion.notes, []);
});

test("Telepathy and a Proficiency Bonus change convert (a Myconid's Telepathy 30 ft., an Ioun Stone of Mastery)", () => {
  const notes = [];
  const telepathy = effectRules({name: "T", changes: [{key: "system.traits.languages.communication.telepathy.value", type: "upgrade", value: 30}]}, notes);
  const mastery = effectRules({name: "M", changes: [{key: "system.attributes.prof", type: "add", value: "1"}]}, notes);
  assert.deepEqual([telepathy.map(rule => rule.data), mastery.map(rule => [rule.type, rule.data])], [[{language: "telepathy", range: 30}],
    [["Modifier", {domains: ["proficiency"], modifierType: "untyped", value: 1}]]]);
  assert.deepEqual(notes, []);
});

test("an activity's several dnd5e effects are a choice of one: Blindness or Deafness, never both", () => {
  const blindness = {_id: "testBlindDeaf001", name: "Blindness/Deafness", type: "spell", img: "systems/dnd5e/icons/spell.webp",
    effects: [{_id: "blind", name: "Blindness", transfer: false, statuses: ["blinded"], system: {changes: []}},
      {_id: "deaf", name: "Deafness", transfer: false, statuses: ["deafened"], system: {changes: []}}],
    system: {source: SRD, identifier: "blindness-deafness", level: 2, preparation: {mode: "prepared"}, properties: ["vocal"],
      activation: {type: "action"}, range: {units: "ft", value: 120}, target: {affects: {type: "creature", count: 1}, template: {}},
      activities: {a: activity("save", {save: {ability: ["con"], dc: {calculation: "spellcasting"}},
        effects: [{_id: "blind", onSave: false}, {_id: "deaf", onSave: false}]})}}};
  const [item] = convertItem(blindness).items;
  const {effects, configuration} = item.system.definition;
  assert.deepEqual(effects.map(entry => entry.conditionId), ["blinded", "deafened"]);
  const choice = configuration.find(entry => entry.id === "effect-choice");
  assert.deepEqual([choice.label, choice.options.map(option => option.label)], ["Effect", ["Blindness", "Deafness"]]);
  assert.deepEqual(choice.effects[0].keep, {"effect-option-1": ["effect-1"], "effect-option-2": ["effect-2"]});
  assert.equal(validateActionDefinition(item.system.definition).ok, true);
});

test("scale values of a species, a subclass and a class feature follow the right level (Breath Weapon, Land's Aid, Divine Spark)", () => {
  const scale = (identifier, kind, rows) => ({x: {type: "ScaleValue", title: identifier, configuration: {identifier, type: kind, scale: rows}}});
  const scales = scaleTables([
    {type: "race", name: "Dragonborn", system: {identifier: "dragonborn", advancement: scale("breath", "dice",
      {0: {number: 1, faces: 10}, 5: {number: 2, faces: 10}})}},
    {type: "subclass", name: "Circle of the Land", system: {identifier: "land", classIdentifier: "druid", advancement: scale("lands-aid", "dice",
      {3: {number: 2, faces: 6}})}},
    {type: "feat", name: "Channel Divinity", system: {identifier: "channel-divinity-cleric", requirements: "Cleric",
      advancement: scale("spark", "number", {2: {value: 1}, 7: {value: 2}})}}]);
  assert.deepEqual(formulaExpression("@scale.dragonborn.breath", {scales}).key, {type: "character-level"});
  assert.deepEqual(formulaExpression("@scale.dragonborn.breath", {scales}).rows[5], {type: "dice", number: 2, faces: 10});
  assert.deepEqual(formulaExpression("@scale.land.lands-aid", {scales}).key, {type: "class-level", class: "druid"});
  const spark = formulaExpression("(@scale.channel-divinity-cleric.spark)d8 + @abilities.wis.mod", {scales});
  assert.notEqual(spark, null, "Divine Spark's dice count by Cleric level");
  assert.deepEqual(JSON.stringify(spark).includes("\"class\":\"cleric\""), true);
  assert.deepEqual(Object.keys(scales["dragonborn.breath"]), ["0", "5"], "the level key is not a row");
  const {selectTableRows, evaluateValueExpression} = valueExpressions;
  const atCleric = level => ({classLevels: {cleric: level}, actorSystem: {abilities: {wits: {value: 14}}}});
  assert.deepEqual(selectTableRows(spark, atCleric(7)).terms[0], {type: "dice", number: 2, faces: 8}, "2d8 at Cleric 7");
  assert.equal(evaluateValueExpression({...spark.terms[0], evaluation: "average"}, atCleric(2)).value, 4.5, "1d8 at Cleric 2");
});

test("a damage part of several types is a choice when used (Breath Weapon's acid, cold, fire, lightning or poison)", () => {
  const breath = {_id: "testBreath000001", name: "Breath Weapon", type: "feat", img: "icons/svg/fire.svg", effects: [],
    system: {source: SRD, identifier: "breath-weapon", activation: {type: "action"}, range: {}, target: {affects: {}, template: {}},
      activities: {a: activity("save", {save: {ability: ["dex"], dc: {formula: "13"}},
        damage: {onSave: "half", parts: [{number: 1, denomination: 10, types: ["acid", "cold", "fire"]}]},
        target: {override: false, template: {type: "cone", size: "15", units: "ft"}, affects: {}}})}}};
  const [item] = convertItem(breath).items;
  const choice = item.system.definition.configuration.find(entry => entry.id === "damage-type-1");
  assert.deepEqual([choice.type, choice.allowedDamageTypes, choice.effects[0]], ["damage-type", ["acid", "cold", "fire"],
    {type: "replaceDamageType", componentIds: ["damage-1"], damageTypeChoiceId: "damage-type-1"}]);
  assert.equal(item.flags.wildpath.conversion.notes.some(note => /a choice of/.test(note)), false);
  assert.equal(validateActionDefinition(item.system.definition).ok, true);
});

test("hovering goes on the fly Speed its effect grants (Fly, a Potion of Flying)", () => {
  const notes = [];
  const fly = effectRules({name: "Flight", changes: [{key: "system.attributes.movement.fly", type: "upgrade", value: 60},
    {key: "system.attributes.movement.hover", type: "override", value: true}]}, notes);
  const potion = effectRules({name: "Flyer", changes: [{key: "system.attributes.movement.hover", type: "override", value: "true"},
    {key: "system.attributes.movement.fly", type: "upgrade", value: "@attributes.movement.walk"}]}, notes);
  assert.deepEqual([fly[0].data, potion[0].data.hover], [{mode: "fly", distance: 60, hover: true}, true]);
  assert.deepEqual(notes, []);
});

test("an activity that takes a common action is that action at its own cost (Cunning Action); a \"Disengaged\" effect is Disengage's", () => {
  const feature = (id, name, activities, effects=[]) => ({_id: id, name, type: "feat", img: "icons/svg/walk.svg", effects,
    system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), activation: {type: "bonus"}, range: {},
      target: {affects: {}, template: {}}, activities}});
  const bonus = name => activity("utility", {_id: `act${name}`, name, activation: {type: "bonus", override: false}});
  const items = convertItem(feature("testCunningAct01", "Cunning Action", {a: bonus("Dash"), b: bonus("Disengage"), c: bonus("Hide")})).items;
  const [dash, disengage, hide] = items.map(item => item.system.definition);
  assert.deepEqual(items.map(item => item.system.definition.costs.allOf[0].capability), ["bonus-action", "bonus-action", "bonus-action"]);
  assert.equal(dash.effects[0].slug, "dashing");
  assert.equal(disengage.effects[0].slug, "disengaged");
  assert.deepEqual(hide.check, {ability: "agility", skill: "stealth", dc: {value: 15}});
  assert.deepEqual(items.map(item => item.flags.wildpath.conversion.notes), [[], [], []]);
  for ( const definition of [dash, disengage, hide] ) assert.equal(validateActionDefinition(definition).ok, true);

  const [step] = convertItem(feature("testStepOfWind01", "Step of the Wind", {a: activity("utility", {name: "Step of the Wind",
    activation: {type: "bonus", override: false}, effects: [{_id: "disengaged"}]})},
  [{_id: "disengaged", name: "Disengaged", transfer: false, statuses: [], system: {changes: []}}])).items;
  assert.equal(step.system.definition.effects[0].slug, "disengaged", "Step of the Wind's Disengaged is the common one");
  assert.deepEqual(step.flags.wildpath.conversion.notes, []);

  const focus = convertItem({...feature("testMonksFocus01", "Monk's Focus", {a: bonus("Patient Defense (Focus Point)"), b: bonus("Step of the Wind")},
    [{_id: "dodging", name: "Patient Defense (Focus Point)", transfer: false, statuses: ["dodging"], system: {changes: []}}]),
  system: {...feature("x", "x", {}).system, identifier: "monks-focus", activities: {a: bonus("Patient Defense (Focus Point)"), b: bonus("Step of the Wind")}}}).items;
  assert.deepEqual(focus.map(item => item.system.definition.effects.map(effect => effect.slug)), [["disengaged", "dodging"], ["disengaged", "dashing"]],
    "2024: with a Focus Point, Disengage and Dodge, or Disengage and Dash");
  assert.deepEqual(focus.map(item => item.flags.wildpath.conversion.notes), [[], []]);
  const heightened = identifier => convertItem({...feature("testHeightened01", "Heightened Focus", {}),
    system: {...feature("x", "x", {}).system, identifier, activities: {}}}).items.filter(item => item.type === "action").map(item => item.name);
  assert.deepEqual([heightened("heightened-focus"), heightened("heightened-other")], [["Heightened Focus (Step of the Wind)"], []],
    "Heightened Focus brings its carrying Step of the Wind; another feature none");
  assert.equal(convertItem({...feature("testHeightened01", "Heightened Focus", {}), system: {...feature("x", "x", {}).system,
    identifier: "heightened-focus", activities: {}}}).items.find(item => item.type === "action").system.definition.targeting.notHostile, true,
    "a willing creature: never one hostile to the monk");
  const [stealth] = convertItem({...feature("testShadowSteal1", "Shadow Stealth", {a: bonus("Expend Use")}), system: {...feature("x", "x", {}).system,
    identifier: "shadow-stealth", activities: {a: bonus("Expend Use")}}}).items;
  assert.deepEqual([stealth.system.definition.check.skill, stealth.system.definition.effects[0].id], ["stealth", "hidden"], "the Hide action");

  const nimble = convertItem({...feature("testNimbleEscap1", "Nimble Escape", {a: bonus("Expend Use")}), system: {...feature("x", "x", {}).system,
    identifier: "nimble-escape", activities: {a: bonus("Expend Use")}}}).items;
  assert.deepEqual(nimble.map(item => [item.name, item.system.definition.costs.allOf[0].capability, item.system.definition.effects[0].id,
    item.system.definition.check?.skill ?? null]),
  [["Nimble Escape (Disengage)", "bonus-action", "disengaged", null], ["Nimble Escape (Hide)", "bonus-action", "hidden", "stealth"]],
  "Disengage or Hide: an Action each, as a Bonus Action");
  assert.notEqual(nimble[0]._id, nimble[1]._id);
  // Only the Hide carries 2024 Hide's place requirement (Q118 (b) default), not the Disengage beside it.
  assert.deepEqual([nimble[0].system.definition.requires, nimble[1].system.definition.requires?.any?.map(entry => Object.keys(entry)[0])],
    [undefined, ["equals", "not"]]);
  const [hasten] = convertItem({...feature("testHasten000001", "Hasten", {a: bonus("Expend Use")}), system: {...feature("x", "x", {}).system,
    identifier: "hasten", activities: {a: bonus("Expend Use")}}}).items;
  assert.deepEqual(hasten.system.definition.effects.map(effect => effect.id), ["dashing", "disengaged"], "Dash and Disengage");
});

test("an activity whose own text takes common actions is those actions at its cost, with what its \"While\" requires", () => {
  const own = {licensed: () => true, book: "A 2014 book"};
  // A 2014 feature: one nameless activity from its action type, read from its whole text.
  const legacy = (id, name, text, extra={}) => convertItem({_id: id, name, type: "feat", effects: [], system: {source: {license: "", rules: "2014"},
    description: {value: text}, actionType: "util", activation: {type: "bonus", cost: 1}, range: {}, target: {}, uses: {}, damage: {parts: []},
    ...extra}}, own).items;
  const shape = items => items.map(item => [item.name, item.system.definition.costs.allOf[0].capability,
    item.system.definition.effects.map(effect => effect.id), item.system.definition.requires ?? null, item.flags.wildpath.conversion.notes]);
  const notBright = {not: {equals: {path: "inBrightLight", value: true}}};
  // 2024 Hide's own place requirement (Q118 (b) default): Heavily Obscured, or Three-Quarters Cover from every foe.
  const hidePlace = {any: [{equals: {path: "obscured", value: "heavily"}}, {not: {oneOf: {path: "coverFromFoes", values: ["none", "half"]}}}]};

  const quick = legacy("testQuickFeet001", "Quick Feet", "<p>The scout moves fast. On its turn in combat, it can take the &Reference[Dash], "
    + "&Reference[Disengage], or &Reference[Hide] action as a bonus action.</p>");
  assert.deepEqual(shape(quick), [["Quick Feet (Dash)", "bonus-action", ["dashing"], null, []],
    ["Quick Feet (Disengage)", "bonus-action", ["disengaged"], null, []], ["Quick Feet (Hide)", "bonus-action", ["hidden"], hidePlace, []]],
  "\"Dash, Disengage, or Hide\": an Action each, at its Bonus Action");
  assert.equal(new Set(quick.map(item => item._id)).size, 3);
  for ( const item of quick ) assert.equal(validateActionDefinition(item.system.definition).ok, true);
  // Each Action split off one of several keeps what its "While" requires; Dim Light (only Lightly Obscured) adds to Hide's
  // own, never replaces it (Shadow Stealth; Q118 (b) default: only the mantle relaxes it).
  const dim = legacy("testDimFeet00001", "Dim Feet", "<p>While in dim light or darkness, the scout can take the Dash, Disengage, or Hide "
    + "action as a bonus action.</p>");
  assert.deepEqual(shape(dim).map(([name, , , requires]) => [name, requires]), [["Dim Feet (Dash)", notBright],
    ["Dim Feet (Disengage)", notBright], ["Dim Feet (Hide)", {all: [hidePlace, notBright]}]]);

  // The SRD Spy's Cunning Action: a lookup subject, references with apply=false, "the" before each.
  const bonus = name => activity("utility", {_id: `act${name.replace(/\W/g, "")}`, name, activation: {type: "bonus", override: false}});
  const feature = (id, name, identifier, text, activities) => ({_id: id, name, type: "feat", img: "icons/svg/walk.svg", effects: [],
    system: {source: SRD, identifier, description: {value: text}, activation: {type: "bonus"}, range: {}, target: {affects: {}, template: {}}, activities}});
  const spy = convertItem(feature("testSpyCunning01", "Cunning Action", "cunning-action", "<p class=\"feature\">The [[lookup @name lowercase]]{monster} takes "
    + "the &amp;Reference[Dash apply=false], the &amp;Reference[Disengage apply=false], or &amp;Reference[Hide apply=false] action.</p>",
  {a: bonus("Expend Use")})).items;
  assert.deepEqual(shape(spy).map(([name, , effects]) => [name, effects]), [["Cunning Action (Dash)", ["dashing"]],
    ["Cunning Action (Disengage)", ["disengaged"]], ["Cunning Action (Hide)", ["hidden"]]]);

  // "While in Dim Light or Darkness": not in Bright Light, beside Hide's own place requirement, read from a tabled one's
  // text (the SRD Shadow) and from a bare lookup subject's own sentence.
  const [shadow] = convertItem(feature("testShadowStlth1", "Shadow Stealth", "shadow-stealth", "<p class=\"feature\">While in Dim Light or "
    + "Darkness, the [[lookup @name lowercase]]{monster} takes the &amp;Reference[Hide] action.</p>", {a: bonus("Expend Use")})).items;
  assert.deepEqual(shadow.system.definition.requires, {all: [hidePlace, notBright]});
  const [shade] = legacy("testShadeHide001", "Shade Hide", "<p>While in dim light or darkness, the [[lookup @name lowercase]] can take the "
    + "Hide action as a bonus action.</p>");
  assert.deepEqual(shape([shade]), [["Shade Hide", "bonus-action", ["hidden"], {all: [hidePlace, notBright]}, []]]);
  // Another "While" on its own sentence is left by hand.
  const [wet] = legacy("testWetHide00001", "Wet Hide", "<p>While underwater, the [[lookup @name lowercase]] takes the Hide action.</p>");
  assert.deepEqual([wet.system.definition.effects ?? [], wet.system.definition.requires, /^not automated \(utility/.test(wet.flags.wildpath.conversion.notes[0])],
    [[], undefined, true]);
  // "you can Hide as a bonus action" in a lightly obscured area, after another sentence's "While": where its Token is
  // obscured at all (Q59; Q118 (a) default: Heavily Obscured too), which relaxes Hide's own place requirement.
  const [mantle] = legacy("testMantle000001", "Leafy Cape", "<p>While worn, this cape is a focus. While you are in an area that is "
    + "&Reference[lightlyobscured], you can &Reference[hide] as a bonus action even when watched.</p>");
  assert.deepEqual(shape([mantle]), [["Leafy Cape", "bonus-action", ["hidden"], {oneOf: {path: "obscured", values: ["lightly", "heavily"]}}, []]]);
  // A "While" that is not the place adds to Hide's own; a move that may end in a Hide is not gated by it (a Weretiger's Prowl).
  const [raging] = legacy("testRageHide0001", "Rage Hide", "<p>While your Rage is active, you can take the Hide action as a bonus action.</p>");
  assert.deepEqual(raging.system.definition.requires.all[0], hidePlace);
  assert.ok(raging.system.definition.requires.all[1].hasCondition);
  const [prowl] = legacy("testProwlHide001", "Prowl", "<p>The cat moves up to its Speed without provoking Opportunity Attacks. It can take the "
    + "Hide action afterward.</p>");
  assert.deepEqual([prowl.system.definition.effects.map(effect => effect.id), prowl.system.definition.requires],
    [["dashing", "disengaged", "hidden"], undefined]);

  // Help: its attack half (Distracted), and in a 2014 text its check half, 2014 Help (Q119 (a) default: any check, any
  // distance, another creature not a foe) at the same cost, offered as its turn ends (Q61: `turnEndOffer`).
  const helpText = "<p>The aide is attentive; the aide can take the &Reference[Help] action as a bonus action.</p>";
  const [helper, assist, ...more] = legacy("testHelper000001", "Ready Hand", helpText);
  assert.deepEqual([helper.system.definition.effects[0].slug, helper.system.definition.range.type, helper.flags.wildpath.conversion.notes,
    helper.flags.wildpath.turnEndOffer, more.length], ["distracted", "reach", [], undefined, 0]);
  const assisted = assist.system.definition;
  assert.equal(validateActionDefinition(assisted).ok, true);
  assert.deepEqual([assist.name, assist.flags.wildpath.turnEndOffer, assisted.costs.allOf, assisted.range, assisted.targeting,
    assisted.effects[0].endsWhen, assisted.effects[0].duration.expiry, assisted.effects[0].ruleElements[0].data],
  ["Ready Hand (Assist)", true, [{capability: "bonus-action", amount: 1}], {type: "special"},
    {type: "single", required: true, count: 1, notHostile: true, notSelf: true}, "checks", "sourceTurnStart", {domains: ["check"], mode: "advantage"}]);
  // A 2024 text's check half would be the common Assist (its user's own skills): by hand, noted.
  const [modern, ...none] = legacy("testHelper000002", "Ready Hand", helpText, {source: {license: "", rules: "2024"}});
  assert.deepEqual([none.length, modern.flags.wildpath.conversion.notes],
    [0, ["common action: Help on an ability check (Assist), as this Action's cost, is by hand"]]);

  // The SRD's Fast Hands: Use an Object's own paragraph is Utilize, and its "or take the Magic action to use a magic item"
  // the choice it adds to its creature's magic item Actions (Q63, Q121's default: not a spell, nor a weapon's attack, nor a
  // feature's); its checks are unchanged.
  const fast = convertItem(feature("testFastHands001", "Fast Hands", "fast-hands", "<p>As a Bonus Action, you can do one of the following.</p>"
    + "<p><strong>Sleight of Hand.</strong> Make a Dexterity (Sleight of Hand) check to pick a lock or disarm a trap with Thieves' Tools or to "
    + "pick a pocket.</p><p><strong>Use an Object.</strong> Take the Utilize action, or take the Magic action to use a magic item that requires "
    + "that action.</p>", {a: activity("check", {_id: "actSleight", name: "Sleight of Hand", activation: {type: "bonus", override: false},
    check: {ability: "dex", associated: ["slt"], dc: {}}}), b: bonus("Use an Object")})).items;
  const use = fast.find(item => item.name === "Fast Hands (Use an Object)");
  assert.deepEqual([use.system.definition.costs.allOf[0].capability, use.system.definition.targeting, use.flags.wildpath.conversion.notes],
    ["bonus-action", {type: "self"}, []]);
  assert.deepEqual(use.flags.wildpath.choiceFor, {actions: {all: [{tagsAll: ["magical", "cost:action"], notTagsAny: ["spell", "attack:weapon", "check"]},
    {equals: {path: "grantedBy.type", value: "gear"}}]}, choice: {id: "fast-hands", type: "select-one", label: "Fast Hands", required: true,
    defaultValue: "no", options: [{id: "no", label: "WILDPATH.PROMPT.No", value: "no"}, {id: "bonus-action", label: "WILDPATH.RESOURCES.BonusAction",
      value: "bonus-action", effects: [{type: "replace-cost", from: "action", to: "bonus-action"}]}]}});
  const sleight = fast.find(item => item.name === "Fast Hands (Sleight of Hand)");
  assert.deepEqual([sleight.system.definition.effects?.length ?? 0, sleight.flags.wildpath.choiceFor], [0, undefined], "only the Action whose text says so");

  // Rage of the Wilds (Q62): Eagle (tabled) is kept as its own Disengage and Dash, but only in a Rage that took Eagle; its
  // choice, on Rage, rides each Action it keeps; Bear's passive activity is that choice's, neither an Action nor a note.
  const wilds = convertItem(feature("testRageWilds001", "Rage of the Wilds", "rage-of-the-wilds", "<p><strong>Bear.</strong> While your Rage is "
    + "active, you resist damage.</p><p><strong>Eagle.</strong> When you activate your Rage, you can take the Disengage and Dash actions as part "
    + "of it. While your Rage is active, you can take a Bonus Action to take both of those actions.</p>",
  {a: activity("utility", {_id: "actBear", name: "Bear", activation: {type: "", override: false}}), b: bonus("Eagle")}));
  assert.deepEqual([wilds.items.map(item => item.name), wilds.notes], [["Rage of the Wilds (Eagle)"], []]);
  const [eagle] = wilds.items;
  assert.deepEqual([eagle.system.definition.effects.map(effect => effect.id), eagle.system.definition.requires, eagle.flags.wildpath.conversion.notes],
    [["disengaged", "dashing"], {hasCondition: "rage-eagle"}, []]);
  const {choiceFor} = eagle.flags.wildpath;
  assert.deepEqual([choiceFor.identifier, choiceFor.keepsActions, choiceFor.choice.options.map(option => option.value), choiceFor.choice.defaultValue],
    ["rage", undefined, ["bear", "eagle", "wolf"], "bear"]);

  // Negatives: Monk's Focus' Flurry of Blows (no effects) never reads Patient Defense's paragraph; "to pour", "and moves
  // away", "If you issue no commands" and a text that never names its activity among several stay as they were.
  const focus = convertItem(feature("testMonksFocus02", "Monk's Focus", "monks-focus", "<p><strong>Flurry of Blows.</strong> You can expend 1 "
    + "Focus Point to make two Unarmed Strikes as a Bonus Action.</p><p><strong>Patient Defense.</strong> You can take the Disengage action as a "
    + "Bonus Action.</p>", {a: bonus("Flurry of Blows"), b: bonus("Patient Defense")})).items;
  assert.deepEqual(focus.map(item => [item.name, (item.system.definition.effects ?? []).map(effect => effect.id)]),
    [["Monk's Focus (Flurry of Blows)", []], ["Monk's Focus (Patient Defense)", ["disengaged"]]]);
  for ( const text of ["You can take the Utilize action to pour the oil.", "The creature takes the Dash action and moves away from you.",
    "If you issue no commands, the creature takes the Dodge action."] ) {
    const [item] = legacy("testNegative0001", "Negative", `<p>${text}</p>`);
    assert.equal(item.system.definition.effects?.length ?? 0, 0, text);
  }
  const ambiguous = convertItem(feature("testAmbiguous001", "Two Ways", "two-ways", "<p>You can take the Dash action as a bonus action.</p>",
    {a: bonus("First"), b: bonus("Second")})).items;
  assert.deepEqual(ambiguous.map(item => item.system.definition.effects?.length ?? 0), [0, 0]);
});

test("a grapple or restraint keeps its escape DC, from the Escape Check activity or \"escape DC 14\" in its text", () => {
  const grappled = {_id: "grappled", name: "Grappled", transfer: false, statuses: ["grappled"], system: {changes: []}};
  const restrained = {_id: "restrained", name: "Restrained", transfer: false, statuses: ["restrained"], system: {changes: []}};
  const strike = (id, name, effects, activities, text) => ({_id: id, name, type: "weapon", img: "icons/svg/net.svg", effects,
    system: {source: SRD, description: {value: text}, properties: [], range: {}, damage: {base: {number: 1, denomination: 6, types: ["bludgeoning"], bonus: ""}},
      activities}});
  const attack = effect => activity("attack", {range: {value: "5", units: "ft", override: false}, effects: [{_id: effect}],
    attack: {ability: "", bonus: "", type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}});
  const [tentacle] = convertItem(strike("testTentacle0001", "Tentacle", [grappled], {a: attack("grappled")},
    "<p>The target has the Grappled condition (escape DC 14).</p>")).items;
  assert.deepEqual(tentacle.system.definition.effects.map(effect => [effect.conditionId, effect.metadata.escapeDC]), [["grappled", 14]]);

  const [net] = convertItem(strike("testNetEscape001", "Net", [restrained], {a: attack("restrained"),
    b: activity("check", {_id: "actescape", name: "Escape Check", check: {ability: "str", dc: {formula: "10"}}})}, "<p>Escape DC 99 is not it.</p>")).items;
  assert.deepEqual(net.system.definition.effects[0].metadata, {escapeDC: 10}, "its Escape Check's DC, before the text");
  assert.equal(validateActionDefinition(net.system.definition).ok, true);

  const passive = strike("testConstrict001", "Constrict", [grappled], {a: attack("grappled"), b: activity("check", {_id: "actescape",
    name: "Escape Check", check: {ability: "", dc: {calculation: "", formula: "@skills.ath.passive"}}})},
    "<p>It has the &amp;Reference[Grappled apply=false] condition (escape DC [[lookup @skills.ath.passive]]).</p>");
  const snake = {_id: "testSnake0000001", name: "Snake", type: "npc", img: "icons/svg/mystery-man.svg", items: [passive], effects: [],
    system: {source: SRD, abilities: {str: {value: 19}}, skills: {ath: {ability: "str", value: 1, bonuses: {passive: ""}}}, details: {cr: 2},
      attributes: {hp: {value: 30, max: 30}, ac: {flat: 12}, movement: {walk: 30}}, traits: {size: "lg"}}};
  const converted = convertActor({...snake, system: {...snake.system, skills: {...snake.system.skills, ste: {value: 2}, prc: {value: 0.5}},
    attributes: {...snake.system.attributes, init: {bonus: "@prof * 2"}}}}).actor;
  assert.deepEqual(converted.items.find(item => item.name === "Traits").system.ruleElements.find(rule => rule.id === "initiative").data,
    {domains: ["initiative"], modifierType: "untyped", valueExpression: {type: "multiply", terms: [{type: "proficiency-bonus"}, {type: "constant", value: 2}]}},
    "2024 Initiative: twice its proficiency, beyond Agility");
  assert.deepEqual(converted.system.skills, {athletics: {proficiency: 1}, stealth: {proficiency: 2}}, "its skills; half proficiency is none");
  const constrict = convertActor(snake).actor.items.find(item => item.name.startsWith("Constrict"));
  assert.deepEqual(constrict.system.definition.effects[0].metadata.escapeDC, 10 + 4 + 2, "its passive Athletics");
});

test("an effect with nothing WildPath maps still marks its creature, for its duration and concentration (Alter Self)", () => {
  const alter = {_id: "testAlterSelf001", name: "Alter Self", type: "spell", img: "systems/dnd5e/icons/spell.webp",
    effects: [{_id: "altered", name: "Aquatic Adaptation", img: "icons/svg/water.svg", transfer: false, statuses: [], duration: {value: 1, units: "hours"},
      system: {changes: [{key: "flags.dnd5e.unknownTrait", mode: 2, value: "1"}]}}],
    system: {source: SRD, identifier: "alter-self", level: 2, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {units: "self"}, target: {affects: {type: "self"}, template: {}},
      activities: {a: activity("utility", {effects: [{_id: "altered"}]})}}};
  const [spell] = convertItem(alter).items;
  const [marker] = spell.system.definition.effects;
  assert.deepEqual([marker.type, marker.name, marker.img, marker.ruleElements, marker.concentration], ["effect", "Aquatic Adaptation",
    "icons/svg/water.svg", [], true]);
  assert.ok(marker.duration, "its own duration");
  assert.ok(spell.flags.wildpath.conversion.notes.some(note => /marks its creature only/.test(note)));
  assert.equal(spell.flags.wildpath.conversion.notes.some(note => /concentration: nothing/.test(note)), false);
  assert.equal(validateActionDefinition(spell.system.definition).ok, true);
});

test("a feature used as its creature hits, by its text, is offered on its own hits (a maneuver; once a turn when it says)", () => {
  const feature = (id, name, text, condition) => ({_id: id, name, type: "feat", effects: [], system: {source: SRD, description: {value: text},
    activities: {a: activity("damage", {activation: {type: "", condition, override: false}, range: {units: "self", override: false},
      damage: {parts: [{number: 1, denomination: 8, types: ["force"], bonus: ""}]}})}}});
  const [trip] = convertItem(feature("testTripAttack01", "Trip Attack", "<p>When you hit a creature with an attack roll using a weapon, you "
    + "can expend one Superiority Die.</p>", "When you hit a creature with an attack roll")).items;
  assert.equal(trip.type, "action");
  assert.equal(trip.flags.wildpath.conversion.notes.some(note => /passive or triggered/.test(note)), false);
  const [foe] = convertItem(feature("testFavoredFoe01", "Favored Foe", "<p>Once on each of your turns when you hit a creature with a weapon, "
    + "you can deal an extra 1d8.</p>", "")).items;
  assert.equal(foe.type, "action");
  const all = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing",
    "thunder"];
  const menacing = feature("testMenacing0001", "Menacing Attack", "<p>When you hit a creature with an attack roll, add the die to the "
    + "attack's damage roll.</p>", "");
  menacing.system.activities.a.damage.parts[0].types = all;
  const [menace] = convertItem(menacing).items;
  assert.deepEqual([menace.system.definition.damage, menace.system.definition.rider.damage.map(component => component.damageType)],
    [[], [undefined]], "any type: the attack's own, as a rider");
  assert.equal(menace.flags.wildpath.conversion.notes.some(note => /a choice of/.test(note)), false);
  const [still] = convertItem(feature("testPassive00001", "Thick Hide", "<p>It has resistance.</p>", "")).items;
  assert.ok(still.flags.wildpath.conversion.notes.some(note => /passive or triggered/.test(note)), "nothing about a hit");
});

test("Gathered Swarm (Q56): its save moves the creature hit where its user aims it, and a third offer moves its user, one use a turn", () => {
  const swarm = (move) => ({_id: "testGatheredSw01", name: "Gathered Swarm", type: "feat", effects: [], system: {source: SRD,
    description: {value: "<p>Once on each of your turns, you can cause the swarm to assist you in one of the following ways, immediately "
      + "after you hit a creature with an attack:</p><ul><li>The attack's target takes 1d6 Piercing damage from the swarm.</li><li>The "
      + "attack's target must succeed on a Strength saving throw against your spell save DC or be moved by the swarm up to 15 feet "
      + `horizontally in a direction of your choice.</li><li>${move}</li></ul>`},
    activities: {
      a: activity("damage", {_id: "actswarmdamage01", name: "Swarm Damage", activation: {type: "special", condition: "", override: false},
        damage: {parts: [{number: 1, denomination: 6, types: ["piercing"], bonus: ""}]}}),
      b: activity("save", {_id: "actswarmsave0001", name: "Swarm Push", activation: {type: "special", condition: "", override: false},
        save: {ability: ["str"], dc: {calculation: "spellcasting", formula: ""}}, damage: {onSave: "none", parts: []}})}}});
  const converted = convertItem(swarm("You are moved by the swarm 5 feet horizontally to an unoccupied space of your choice."));
  const actions = converted.items.filter(item => item.type === "action");
  for ( const item of actions ) valid(item);
  assert.deepEqual(actions.map(item => [item.name, item.system.definition.targeting, item.system.definition.push ?? null]), [
    ["Gathered Swarm (Swarm Damage)", {type: "single", required: true, count: 1}, null],
    ["Gathered Swarm (Move)", {type: "self"}, {distance: 5, choose: "space"}],
    ["Gathered Swarm (Swarm Push)", {type: "single", required: true, count: 1}, {distance: 15, choose: "space"}]],
  "damage, the ranger's own move, and the save's push it aims");
  const triggers = actions.map(item => item.system.ruleElements.find(rule => rule.type === "Trigger").data);
  assert.deepEqual(triggers.map(trigger => [trigger.event, trigger.once, trigger.onceKey, trigger.ownTurn]),
    actions.map(() => ["attack.hit", "turn", "gathered-swarm", true]), "one of the three, once on each of its turns");
  assert.equal(actions.some(item => item.system.ruleElements.find(rule => rule.type === "Trigger")?.data.policy === "always"), false, "each is asked, so it can be aimed");
  assert.deepEqual(actions.flatMap(item => item.flags.wildpath.conversion.notes).filter(note => note.includes("rolled (save)")), [],
    "its move is automated");
  // "The swarm moves you 5 feet horizontally ..." reads the same; a text without the move gives no third offer.
  assert.deepEqual(convertItem(swarm("The swarm moves you 5 feet horizontally to an unoccupied space of your choice.")).items
    .find(item => item.name === "Gathered Swarm (Move)")?.system.definition.push, {distance: 5, choose: "space"});
  assert.equal(convertItem(swarm("You gain temporary hit points.")).items.some(item => item.name === "Gathered Swarm (Move)"), false);
});

test("a passive hit rider's own wider wording: an Unarmed Strike, the first creature, after, within N feet, a named Item's extra damage", () => {
  const damage = (name, extra={}) => activity("damage", {_id: `act${name.replace(/\W/gu, "")}`.slice(0, 16), name,
    activation: {type: "", condition: "", override: false}, range: {units: "self", override: false},
    damage: {parts: [{number: 1, denomination: 6, types: ["necrotic"], bonus: ""}]}, ...extra});
  const feature = (id, name, text, activities) => ({_id: id, name, type: "feat", effects: [], system: {source: SRD,
    description: {value: text}, activities: Object.fromEntries(activities.map((entry, index) => [`a${index}`, entry]))}});
  const offers = document => convertItem(document).items.filter(item => item.type === "action")
    .map(item => item.system.ruleElements.find(rule => rule.type === "Trigger")?.data ?? null);
  const notes = document => convertItem(document).notes;
  const [harm] = offers(feature("testHandOfHarm01", "Hand of Harm", "<p>Once per turn when you hit a creature with an Unarmed Strike, you "
    + "can deal extra damage.</p>", [damage("")]));
  assert.deepEqual([harm.match.tagsAll, harm.once, harm.onceKey, harm.ownTurn], [["unarmed"], "turn", "hand-of-harm", undefined],
    "once per turn: any turn");
  // 2024 Divine Fury (Q52): one automatic offer whose type its user picks on that hit, its two activities differing only in
  // their type (one die's faces written "6").
  const radiant = damage("Radiant Fury");
  radiant.damage.parts[0] = {...radiant.damage.parts[0], denomination: "6", types: ["radiant"]};
  const furyText = "<p>You can channel divine power into your strikes. On each of your turns while your Rage is active, the first creature "
    + "you hit with a weapon or an Unarmed Strike takes extra damage. You choose the type each time.</p>";
  const furyItems = convertItem(feature("testDivineFury01", "Divine Fury", furyText, [damage("Necrotic Fury"), radiant])).items
    .filter(item => item.type === "action");
  assert.deepEqual(furyItems.map(item => [item.name, item.system.ruleElements.find(rule => rule.type === "Trigger")?.data.policy, item.system.definition.configuration
    .map(choice => [choice.type, choice.required, choice.allowedDamageTypes])]),
  [["Divine Fury", "always", [["damage-type", true, ["necrotic", "radiant"]]]]], "one Action, used on the hit, its type chosen then");
  const [fury] = furyItems.map(item => item.system.ruleElements.find(rule => rule.type === "Trigger").data);
  assert.deepEqual([fury.match.tagsAll, fury.once, fury.onceKey, fury.whileStatus, fury.ownTurn], [["weapon"], "turn", "divine-fury", "raging", true],
    "one use a turn, while raging, on its own turns");
  // Its sentence's "can": still asked. Siblings with another formula: an Action each.
  const asked = convertItem(feature("testFirstCan0001", "First Can", "<p>The first creature you hit with a weapon on each of your turns can "
    + "take extra damage.</p>", [damage("Necrotic"), damage("Radiant", {damage: {parts: [{number: 2, denomination: 6, types: ["radiant"],
    bonus: ""}]}})])).items.filter(item => item.type === "action");
  assert.deepEqual(asked.map(item => [item.name, item.system.ruleElements.find(rule => rule.type === "Trigger")?.data.policy]), [["First Can (Necrotic)", undefined],
    ["First Can (Radiant)", undefined]]);
  const [strike] = offers(feature("testPsiStrike001", "Psi Strike", "<p>Once on each of your turns, immediately after you hit a target within 30 "
    + "feet of you with an attack and deal damage to it with a weapon, you can deal force damage.</p>", [damage("")]));
  assert.deepEqual([strike.match.tagsAll, strike.triggerPredicate, strike.ownTurn], [["weapon"], {atMost: {path: "toTarget.{self}.distance",
    value: 30}}, true]);
  // Lunar Form (Q58): any attack while its creature is in Wild Shape (the status Wild Shape's transform gives), not Polymorph.
  const [lunar] = offers(feature("testLunarForm001", "Lunar Form", "<p>Once per turn, you can deal extra damage to a target you hit with a "
    + "Wild Shape form's attack.</p>", [damage("")]));
  assert.deepEqual([lunar.match.tagsAll, lunar.whileStatus, lunar.once, lunar.ownTurn], [[], "wild-shape", "turn", undefined],
    "any hit, once per turn on any turn, only while in Wild Shape");
  for ( const text of ["After you hit a creature with an attack, the swarm can pierce it.", "When you attack a creature and hit it with a weapon, "
    + "you can deal an extra 2d6.", "When you attack and hit a creature with a weapon, you can deal an extra 2d6."] ) {
    assert.equal(offers(feature("testAfterHit0001", "After Hit", `<p>${text}</p>`, [damage("")])).length, 1, text);
  }
  const rend = offers(feature("testRendMind0001", "Rend Mind", "<p>When you use your Psychic Blades to deal Sneak Attack damage to a creature, "
    + "it makes a save.</p>", [damage("")]));
  assert.deepEqual([rend[0].match.tagsAll, rend[0].triggerPredicate], [["extra:sneak-attack"],
    {oneOf: {path: "event.data.action.identifier", values: ["psychic-blades", "psychic-blade"]}}]);
  assert.deepEqual(offers(feature("testRendMind0002", "Rend Mind", "<p>When you deal Sneak Attack damage with your Psychic Blades, it makes a "
    + "save.</p>", [damage("")]))[0].triggerPredicate.oneOf.values, ["psychic-blades", "psychic-blade"]);
  // 2024 Rend Mind's free use and its Psionic Energy use (Q53): both may be taken on one hit (one key, 2 uses, no once a
  // turn), and the free use's own pool comes back on its text's Long Rest.
  const mind = rest => feature("testRendMind0003", "Rend Mind", "<p>When you use your Psychic Blades to deal Sneak Attack damage to a creature, "
    + `it makes a save. Once you use this feature, you can’t do so again until you finish a ${rest} unless you expend three Psionic Energy `
    + "Dice.</p>", [damage("Rend Mind (Free)", {uses: {spent: 0, max: "1", recovery: []}, consumption: {targets: [{type: "activityUses", value: "1"}]}}),
    damage("Rend Mind")]);
  assert.deepEqual(offers(mind("Long Rest")).map(data => [data.once, data.onceKey, data.uses]),
    [[undefined, "rend-mind", 2], [undefined, "rend-mind", 2]], "both on one hit, one after the other");
  const recovery = rest => convertItem(mind(rest)).items.flatMap(item => item.system.ruleElements)
    .find(rule => rule.type === "GrantResource")?.data.recovery;
  assert.deepEqual([recovery("Long Rest"), recovery("Short or Long Rest"), recovery("turn")], ["longRest", "shortRest", "none"],
    "its text's rest, none without one");
  assert.deepEqual([rend[0].onceKey, rend[0].uses], [undefined, undefined], "one answering activity shares nothing");
  // Still noted, never offered: an Action (End Vibrations), a hit only its dnd5e condition names (Envenom Weapons, Mighty Swarm),
  // a "deal" with no Item, another creature's later damage, a creature type's threshold, a utility.
  const noted = [
    feature("testEndVibrate01", "Quivering", "<p>When you hit a creature with an Unarmed Strike, you can start vibrations.</p>",
      [{...damage(""), activation: {type: "action", override: false}}]),
    feature("testEnvenom00001", "Envenom", "<p>When you use the Poison option of your Cunning Strike, the target also takes poison damage.</p>",
      [damage("", {activation: {type: "", condition: "When you deal Sneak Attack damage", override: false}})]),
    feature("testMightySwarm1", "Mighty Swarm", "<p>Your Gathered Swarm's damage increases.</p>",
      [damage("", {activation: {type: "special", condition: "After you hit a creature with an attack", override: false}})]),
    feature("testOrdersWrath1", "Wrath", "<p>If you deal your Divine Strike damage to a creature, it is cursed.</p>", [damage("")]),
    feature("testWails000001", "Wails", "<p>Immediately after you deal your Sneak Attack damage to a creature, another creature takes damage.</p>",
      [damage("")]),
    feature("testDisruption01", "Disruption", "<p>When you hit a Fiend or an Undead with this magic weapon, it takes extra damage.</p>", [damage("")]),
    feature("testInstill00001", "Instill", "<p>When you hit a creature with an Unarmed Strike, you can start vibrations.</p>",
      [{...damage(""), type: "utility"}])];
  for ( const document of noted ) {
    assert.equal(offers(document).some(Boolean), false, document.name);
    // An Action's own use stays one, at its Action's cost; the others stay noted.
    if ( document.name === "Quivering" ) assert.equal(convertItem(document).items.find(item => item.type === "action").system.definition.costs.allOf[0].capability, "action");
    else assert.ok(notes(document).some(note => /passive or triggered/.test(note)), document.name);
  }
});

test("an item's own \"On a hit, you can expend\" a charge is an offer on its own attacks' hits (Staff of Withering), and Withered's rules", () => {
  const staff = {_id: "testWithering001", name: "Test Withering", type: "weapon", img: "icons/svg/item-bag.svg", system: {source: SRD,
    properties: ["ver"], damage: {base: {number: 1, denomination: 6, types: ["bludgeoning"], bonus: ""}, versatile: {number: 1, denomination: 8}},
    range: {value: null, units: "ft"}, uses: {max: "3", recovery: [{period: "dawn", type: "formula", formula: "1d3"}]},
    description: {value: "<p>On a hit, it deals damage as a normal Quarterstaff, and you can expend 1 charge to deal an extra 2d10 Necrotic "
      + "damage to the target and force it to make a DC 15 Constitution saving throw.</p>"},
    activities: {a: activity("attack", {attack: {ability: "", bonus: "", type: {value: "melee", classification: "weapon"}},
      damage: {includeBase: true, parts: []}}),
    b: activity("save", {_id: "actwither", name: "Damage & Save", activation: {type: "", condition: "", override: false},
      consumption: {targets: [{type: "itemUses", value: "1", target: ""}]}, save: {ability: ["con"], dc: {calculation: "", formula: "15"}},
      damage: {onSave: "full", parts: [{number: 2, denomination: 10, types: ["necrotic"], bonus: ""}]}, effects: [{_id: "withered"}]})}},
    effects: [{_id: "withered", name: "Withered", changes: [], statuses: [], transfer: false, duration: {value: 3600, units: "seconds"}}]};
  const result = convertItem(staff);
  const actions = result.items.filter(item => item.type === "action");
  const offer = actions.find(item => item.system.ruleElements.some(rule => rule.type === "Trigger"));
  assert.deepEqual(offer.system.ruleElements.find(rule => rule.type === "Trigger").data.match.tagsAll, ["hit:test-withering"]);
  assert.ok(offer.system.definition.costs.allOf.length, "it spends a charge");
  assert.deepEqual(actions.filter(item => item !== offer).map(item => item.system.definition.tags.includes("hit:test-withering")),
    actions.filter(item => item !== offer).map(() => true), "each of its attacks (Two-Handed too) answers it");
  assert.deepEqual(offer.system.definition.effects[0].ruleElements[0].data, {domains: ["check.might", "check.fortitude", "save.might",
    "save.fortitude"], mode: "disadvantage"});
  assert.equal(result.notes.some(note => /passive or triggered/.test(note)), false);
});

test("Cunning Strike's dnd5e helper rolling Sneak Attack less the forgone dice is no Action and no note; Physician's Touch is a choice on Hand of Harm", () => {
  const cunning = {_id: "testCunningHelp1", name: "Cunning Strike", type: "feat", effects: [], system: {source: SRD, identifier: "cunning-strike",
    description: {value: "<p>When you deal Sneak Attack damage, you can add one of the following effects.</p>"},
    activities: {a: activity("damage", {_id: "actcunning", name: "Cunning Sneak Attack", activation: {type: "", condition: "", override: false},
      damage: {parts: [{custom: {enabled: true, formula: "(@scale.rogue.sneak-attack.number - @scaling)d6"}, types: ["acid"]}]}})}}};
  const result = convertItem(cunning);
  assert.deepEqual([result.items.filter(item => item.type === "action").length, result.notes], [0, []]);
  // Physician's Touch adds Poisoned to Hand of Harm's own offer (CHOICES_FOR), so it is no Action or offer of its own.
  for ( const [identifier, name] of [["physicians-touch", "Physician's Touch"], [undefined, "Physician's Touch"]] ) {
    const touch = {_id: "testPhysicians01", name, type: "feat", effects: [{_id: "poisoned", name: "Poisoned", statuses: ["poisoned"],
      changes: [], transfer: false}], system: {source: SRD, identifier, description: {value: "<p>Hand of Harm. When you use Hand of Harm "
        + "on a creature, you can also give that creature the Poisoned condition until the end of your next turn.</p>"},
      activities: {a: activity("damage", {_id: "actharm", name: "Hand of Harm", activation: {type: "", condition: "", override: false},
        damage: {parts: [{number: 1, denomination: 6, types: ["necrotic"], bonus: ""}]}, effects: [{_id: "poisoned"}]}),
      b: activity("heal", {_id: "actheal", name: "Healing Hand", activation: {type: "action", override: false}})}}};
    const converted = convertItem(touch);
    assert.deepEqual(converted.items.map(item => item.type), ["feature"], `${identifier ?? "Tasha's slug"}: no Action of its own`);
    const {choiceFor} = converted.items[0].flags.wildpath;
    assert.deepEqual([choiceFor.identifier, choiceFor.choice.options.at(-1).effects[0].effects[0].duration],
      ["hand-of-harm", {value: 1, units: "rounds", expiry: "sourceTurnEnd"}], "Poisoned until the end of the monk's next turn");
  }
});

test("a magic item template enchants an Item of its kind: a choice of its options, each with the effects it brings (Armor of Resistance)", () => {
  const option = (id, type) => ({_id: id, name: `Armor of ${type} Resistance`, type: "enchantment",
    system: {changes: [{key: "name", value: `{} of ${type} Resistance`, type: "override"}]}});
  const rider = (id, type) => ({_id: id, name: `${type} Resistance`, system: {changes: [{key: "system.traits.dr.value", value: type.toLowerCase(), type: "add"}]}});
  const armor = {_id: "testArmorResist1", name: "Armor of Resistance", type: "equipment", system: {source: SRD, description: {value: ""},
    activities: {a: activity("enchant", {effects: [{_id: "acid", riders: {effect: ["acidr"]}}, {_id: "fire", riders: {effect: ["firer"]}}]})}},
    effects: [option("acid", "Acid"), option("fire", "Fire"), rider("acidr", "Acid"), rider("firer", "Fire")]};
  const enchant = convertItem(armor).items.find(item => item.type === "action").system.definition;
  assert.deepEqual(enchant.configuration.map(choice => [choice.id, choice.optionsFrom?.kinds ?? choice.options.map(entry => entry.value)]),
    [["item", ["armor"]], ["enchantment", ["0", "1"]]], "2024 Armor of Resistance: Armor (any Light, Medium or Heavy), not a Shield");
  assert.deepEqual(enchant.enchant.effects.map(effect => effect.ruleElements.map(rule => rule.data.damageTypes)), [[["acid"]], [["fire"]]]);
  assert.equal(enchant.enchant.optionChoiceId, "enchantment");
});

test("a weapon enchantment adds its damage dice on each hit (Flame Tongue's 2d6 Fire, a Vicious Weapon's 2d6)", () => {
  const enchanted = (key, value) => convertItem({_id: "testFlameTongue1", name: "Test Tongue", type: "weapon", system: {source: SRD,
    description: {value: ""}, activities: {a: activity("enchant", {effects: [{_id: "engulf"}]})}},
    effects: [{_id: "engulf", name: "Engulf in Flames", type: "enchantment", system: {changes: [{key, value, type: "add"}]}}]})
    .items.find(item => item.type === "action")?.system.definition.enchant?.effects[0].ruleElements[0] ?? null;
  assert.deepEqual(enchanted("system.damage.parts", "2d6,fire"), {schemaVersion: 1, id: "engulf-in-flames-damage", type: "ExtraDamage",
    data: {domains: ["damage.weapon"], expression: {type: "dice", number: 2, faces: 6}, damageType: "fire"},
    predicate: {tagsAny: ["weapon:{{host}}"]}});
  assert.equal(enchanted("system.damage.base.bonus", "2d6").data.damageType, undefined, "the weapon's own type");
  assert.equal(enchanted("system.damage.parts", "(floor(@details.level / 6))d6"), null, "not literal dice");
  const read = prefix => packFiles("srd-items").filter(file => file.startsWith(prefix)).map(srdItem);
  assert.ok(JSON.stringify(read("frost-brand")).includes('"damageType":"cold"'), "Frost Brand's 1d6 Cold");
  for ( const item of [...read("flame-tongue"), ...read("vicious-weapon")] ) {
    assert.equal(item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false, item.name);
  }
});

test("a stat block attack's save happens on its hit (a Ghoul's Claw: \"it is subjected to the following effect\")", () => {
  const claw = condition => ({_id: "testGhoulClaw001", name: "Claw", type: "weapon", img: "icons/svg/item-bag.svg", system: {source: SRD,
    identifier: "claw", type: {value: "natural"}, properties: [], range: {value: null, long: null, units: "ft", reach: 5},
    damage: {base: {number: 1, denomination: 4, types: ["slashing"], bonus: ""}},
    description: {value: "<p>Melee Attack Roll: +4, reach 5 ft. Hit: 5 Slashing damage. If the target is a creature, it is subjected to the "
      + "following effect. Constitution Saving Throw: DC 10. Failure: The target has the Paralyzed condition until the end of its next turn.</p>"},
    activities: {a: activity("attack", {attack: {ability: "", bonus: "", flat: false, type: {value: "melee", classification: "weapon"}},
      damage: {includeBase: true, parts: []}}),
    b: activity("save", {_id: "actsave2", activation: {type: "", condition, override: false}, effects: [{_id: "para"}],
      save: {ability: ["con"], dc: {calculation: "", formula: "10"}}})}},
    effects: [{_id: "para", name: "Paralyzed", transfer: false, statuses: ["paralyzed"], system: {changes: []}, duration: {}}]});
  const actions = convertItem(claw("")).items.filter(item => item.type === "action");
  const attack = actions.find(item => item.system.definition.attack);
  const rider = actions.find(item => item.system.definition.save);
  assert.ok(attack.system.definition.tags.includes("hit:claw"));
  const trigger = rider.system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual([trigger.event, trigger.match.sourceTokenId, trigger.match.tagsAll], ["attack.hit", "{self}", ["hit:claw"]]);
  assert.deepEqual([rider.system.ruleElements.find(rule => rule.type === "Trigger")?.data.policy, rider.system.definition.save.ability, rider.system.definition.effects[0].conditionId,
    rider.system.definition.targeting.type, rider.system.definition.costs], ["always", "fortitude", "paralyzed", "single", {allOf: []}]);
  assert.equal(rider.flags.wildpath.conversion.notes.some(note => /passive or triggered/.test(note)), false);
  const after = convertItem(claw("Whenever the Poisoned target finishes a Long Rest"));
  assert.ok(after.notes.some(note => /passive or triggered/.test(note)), "a save with its own condition stays passive");
  const ghoul = packed("srd-creatures", "ghoul-");
  assert.equal(ghoul.flags.wildpath.conversion.notes.some(note => note.startsWith('Claw: "save" is passive')), false);
  // dnd5e leaves a save's ability empty: its stat block's "Constitution Saving Throw" names it (a Pit Fiend's Bite).
  const unnamed = claw("");
  unnamed.system.activities.b.save.ability = [];
  const named = convertItem(unnamed).items.find(item => item.system?.definition?.save);
  assert.equal(named?.system.definition.save.ability, "fortitude");
  const fiend = packed("srd-creatures", "pit-fiend-");
  const bite = fiend.items.find(item => item.name === "Bite (save)")?.system.definition.effects ?? [];
  assert.deepEqual(bite.filter(effect => effect.type === "condition").map(effect => effect.conditionId), ["poisoned"],
    "the Pit Fiend's Bite poisons on a hit");
  assert.deepEqual(bite.filter(effect => effect.type === "effect").map(effect => effect.slug), ["bite-turn-damage", "no-healing-while-poisoned"],
    "and while Poisoned, it takes damage each turn and can't regain Hit Points");
  const turn = bite.find(effect => effect.slug === "bite-turn-damage").ruleElements[0].data;
  assert.deepEqual([turn.event, turn.predicate, turn.action.damage[0].expression, turn.action.damage[0].damageType],
    ["turn.started", {hasCondition: "poisoned"}, {type: "dice", number: 6, faces: 6}, "poison"], "6d6 Poison at the start of each of its turns");
  assert.equal(fiend.items.some(item => /Add'l Poison Damage/u.test(item.name)), false, "no longer an Action of its own");
});

test("a weapon with the Ammunition property names the ammunition its attack spends (a Longbow's arrows)", () => {
  const bow = {...weapon, _id: "testLongbow00001", name: "Test Longbow", system: {...weapon.system, properties: ["amm", "two"],
    ammunition: {type: "arrow"}}};
  const [action] = convertItem(bow).items.filter(item => item.type === "action");
  assert.equal(action.system.definition.ammunition, "arrow");
  assert.equal(convertItem(weapon).items.find(item => item.type === "action").system.definition.ammunition, undefined, "a sword fires none");
});

test("\"Advantage on saving throws to avoid or end\" a condition is a RollMode on saves against it, from the 2024 wording", () => {
  const trait = (name, text) => convertItem({_id: `test${name}`.padEnd(16, "0").slice(0, 16), name, type: "feat", img: "icons/svg/item-bag.svg",
    system: {source: SRD, identifier: name.toLowerCase().replaceAll(" ", "-"), type: {value: "race"}, description: {value: `<p>${text}</p>`}, activities: {}}, effects: []});
  const [brave] = trait("Brave", "You have Advantage on saving throws you make to avoid or end the &amp;Reference[Frightened] condition.").items;
  assert.deepEqual(brave.system.ruleElements.map(rule => [rule.type, rule.predicate, rule.data]),
    [["RollMode", {tagsAny: ["against:frightened"]}, {domains: ["save"], mode: "advantage"}]]);
  const [not] = trait("Notice", "You gain Resistance to Poison damage but not Advantage on saving throws to avoid or end the Poisoned condition.").items;
  assert.deepEqual(not.system.ruleElements, [], "not when it says not");
  // A feature that converts to nothing while its text names a rule is noted, so the census counts it.
  assert.deepEqual(not.flags.wildpath.conversion.notes, ["silent: its text names a rule that is not converted (by hand)"]);
  assert.deepEqual(trait("Lore", "You know many stories.").items[0].flags.wildpath.conversion.notes, [], "no rule in its text");
  assert.deepEqual(brave.flags.wildpath.conversion.notes, [], "one that converts is not silent");
  const [swarm] = trait("Swarm", "The swarm can occupy another creature's space and vice versa. The swarm can't regain Hit Points or gain Temporary Hit Points.").items;
  assert.deepEqual(swarm.system.ruleElements.map(rule => [rule.type, rule.data]),
    [["ResourceCap", {resources: ["healing", "temporaryHealth"], maximum: 0}],
      ["Modifier", {domains: ["occupancy.share"], modifierType: "untyped", value: 1}]], "a swarm's own trait, sharing spaces");
  assert.deepEqual(swarm.flags.wildpath.conversion.notes, []);
  const [ghost] = trait("Incorporeal Movement", "The ghost can move through other creatures and objects as if they were Difficult Terrain.").items;
  assert.deepEqual(ghost.system.ruleElements.map(rule => rule.data.domains[0]), ["occupancy.pass", "occupancy.difficult"]);
  assert.deepEqual(trait("Rot", "While Poisoned, the target can't regain Hit Points.").items[0].system.ruleElements, [],
    "a target's, while poisoned, is its effect's");
  const [asi] = trait("Ability Score Improvement", "You gain a +2 bonus to one ability score.").items;
  assert.deepEqual(asi.flags.wildpath.conversion.notes, [], "its class's advancement is its rule (the level-up dialog)");
  assert.deepEqual(srdItem("antitoxin-").system.definition.effects[0].ruleElements.map(rule => rule.predicate), [{tagsAny: ["against:poisoned"]}],
    "a vial of Antitoxin: on its effect, for its hour");
  assert.equal(srdItem("antitoxin-").system.ruleElements.some(rule => rule.predicate?.tagsAny), false, "not on the vial itself");
});

test("a light source is lit by an Action that sheds its light from its user for its hours (a Torch: a Bonus Action)", () => {
  const torch = {_id: "testTorch0000001", name: "Torch", type: "consumable", effects: [], system: {source: SRD, identifier: "torch",
    description: {value: ""}, activities: {a: activity("attack", {attack: {ability: "", bonus: "", type: {value: "melee", classification: "weapon"}},
      damage: {includeBase: false, parts: [{number: 1, denomination: 1, types: ["fire"], bonus: ""}]}})}}};
  const light = convertItem(torch).items.find(item => item.name === "Torch (Light)");
  const [lit] = light.system.definition.effects;
  assert.deepEqual([light.system.definition.costs, lit.duration, lit.ruleElements[0].type, lit.ruleElements[0].data],
    [{allOf: [{capability: "bonus-action", amount: 1}]}, {value: 1, units: "hours"}, "GrantLight", {bright: 20, dim: 40}]);
  assert.equal(validateActionDefinition(light.system.definition).ok, true);
});

test("a Lamp or Lantern can be lit again: its lighting spends no use of its own; a Candle, burned up, still does", () => {
  const lit = (name, identifier) => convertItem({_id: "testLight0000001", name, type: "consumable", effects: [], system: {source: SRD, identifier,
    description: {value: ""}, uses: {max: "1", spent: 0, recovery: []}, activities: {a: activity("utility", {name: "Light",
      consumption: {targets: [{type: "itemUses", value: "1", target: "", scaling: {}}]}})}}}).items.find(item => item.type === "action");
  for ( const [name, identifier] of [["Lamp", "lamp"], ["Lantern, Hooded", "lantern-hooded"], ["Lantern, Bullseye", "lantern-bullseye"]] ) {
    const {system} = lit(name, identifier);
    assert.deepEqual([system.definition.costs, system.ruleElements], [{allOf: [{capability: "action", amount: 1}]}, []], name);
    assert.equal(system.definition.effects[0].ruleElements[0].type, "GrantLight");
    assert.equal(validateActionDefinition(system.definition).ok, true);
  }
  const candle = lit("Candle", "candle").system;
  assert.deepEqual([candle.definition.costs.allOf.at(-1), candle.ruleElements.map(rule => rule.data.resourceId)],
    [{capability: "candle", amount: 1}, ["candle"]]);
});

test("a trap's tier is an Action that sets it: a lasting 5-foot square anywhere that springs on each creature entering it", () => {
  const roof = {_id: "testTrapRoof0001", name: "Collapsing Roof", type: "equipment", effects: [], system: {source: SRD,
    description: {value: "<p>Deadly Trap.</p>"}, activities: {a: activity("save", {name: "Trigger (5-10)", activation: {type: "", override: false},
      save: {ability: ["dex"], dc: {calculation: "", formula: "15"}}, damage: {parts: [{number: 4, denomination: 10, types: ["bludgeoning"], bonus: ""}]}})}}};
  const tier = convertItem(roof).items.find(item => item.type === "action");
  const {area, targeting, range, costs} = tier.system.definition;
  const {a} = roof.system.activities;
  const tiers = convertItem({...roof, system: {...roof.system, activities: {a, b: {...a, _id: "b", name: "Trigger (11-16)"}}}}).items.filter(item => item.type === "action");
  assert.deepEqual(tiers.map(item => [item.name, item.system.definition.label]), ["5-10", "11-16"].map(levels =>
    [`Collapsing Roof (Trigger (${levels}))`, "Collapsing Roof"]), "the area players see doesn't name its level range");
  assert.deepEqual([targeting, range, costs, area.shape, area.size.value, area.persistence.duration], [{type: "area"}, {type: "special"},
    {allOf: []}, "cube", 5, null]);
  const [sprung] = area.persistence.triggers;
  assert.equal(area.persistence.hidden, true, "players see it once it springs");
  assert.deepEqual([sprung.on, sprung.action.label, sprung.action.save.dc, sprung.action.damage[0].damageType],
    [["area.entered"], "Collapsing Roof", {value: 15}, "bludgeoning"]);
  assert.equal(validateActionDefinition(tier.system.definition).ok, true);
  assert.deepEqual(tier.flags.wildpath.conversion.notes, []);
});

test("a pit's damage from the fall is a fall as deep as its dice say; its spikes and other traps' damage stay", () => {
  const pit = (parts, text) => {
    const tier = convertItem({_id: "testTrapPit00001", name: "Test Pit", type: "equipment", effects: [], system: {source: SRD,
      description: {value: `<p>${text}</p>`}, activities: {a: activity("damage", {name: "Trigger (5-10)", activation: {type: "", override: false},
        damage: {parts}})}}}).items.find(item => item.type === "action");
    assert.equal(validateActionDefinition(tier.system.definition).ok, true);
    const {fall, damage} = tier.system.definition.area.persistence.triggers[0].action;
    return [fall, damage?.map(part => part.damageType)];
  };
  const stones = {number: 3, denomination: 6, types: ["bludgeoning"], bonus: ""};
  const spikes = {number: 3, denomination: 8, types: ["piercing"], bonus: ""};
  assert.deepEqual(pit([stones], "A creature that falls into the pit takes 3 (1d6) Bludgeoning damage from the fall."), [{feet: 30}, undefined]);
  assert.deepEqual(pit([stones, spikes], "It takes 3 (1d6) Bludgeoning damage from the fall plus 9 (2d8) Piercing damage from the spikes."),
    [{feet: 30}, ["piercing"]]);
  assert.deepEqual(pit([stones], "It takes 3 (1d6) Bludgeoning damage from the falling stones."), [undefined, ["bludgeoning"]]);
});

test("a RollTable keeps its results, naming WildPath's documents where converted, else their text", () => {
  const table = {_id: "dmgGrayBagOfTric", name: "Gray Bag of Tricks", img: "modules/book/bag.webp", formula: "1d8", description: "",
    results: [{_id: "r1", type: "document", range: [1, 1], weight: 1, name: "Weasel", img: "modules/book/weasel.webp",
      documentUuid: "Compendium.dnd5e.actors24.Actor.mmWeasel00000000"},
    {_id: "r2", type: "document", range: [2, 2], name: "Rat King", documentUuid: "Compendium.dnd5e.actors24.Actor.unknownRatKing00"},
    {_id: "r3", type: "text", range: [3, 3], description: "Cast @UUID[Compendium.dnd5e.spells24.Item.phbsplDarkness00]{Darkness}, as "
      + "@UUID[Compendium.dnd5e.equipment24.Item.x.ActiveEffect.y] shows"}]};
  const uuidOf = uuid => ({mmWeasel00000000: "Compendium.wildpath.srd-creatures.Actor.mmWeasel00000000",
    phbsplDarkness00: "Compendium.wildpath.srd-items.Item.phbsplDarkness00"}[String(uuid).split(".").pop()] ?? null);
  const converted = convertTable(table, {uuidOf, source: {license: "CC-BY-4.0"}});
  assert.deepEqual(converted.results.map(result => [result.type, result.documentUuid ?? null, result.img]), [
    ["document", "Compendium.wildpath.srd-creatures.Actor.mmWeasel00000000", "icons/svg/d20-black.svg"],
    ["text", null, "icons/svg/d20-black.svg"], ["text", null, "icons/svg/d20-black.svg"]]);
  assert.equal(converted.results[2].description, "Cast @UUID[Compendium.wildpath.srd-items.Item.phbsplDarkness00]{Darkness}, as  shows");
  assert.deepEqual([converted.img, converted.formula, converted._key], ["icons/svg/d20-black.svg", "1d8", "!tables!dmgGrayBagOfTric"]);
});

test("a magic item whose table picks its creature draws it when used (a Bag of Tricks), its creatures by name", () => {
  const bag = {_id: "testBagOfTricks1", name: "Test Bag of Tricks", type: "equipment", effects: [], system: {source: SRD,
    description: {value: "<p>Roll on the table. @Embed[Compendium.dnd5e.tables24.RollTable.dmgTestBagTable rollable]</p>"},
    uses: {max: "3", recovery: [{period: "dawn", type: "recoverAll"}]},
    activities: {a: activity("summon", {profiles: [{_id: "p1", uuid: "Compendium.dnd5e.actors24.Actor.mmWeasel00000000"},
      {_id: "p2", uuid: "Compendium.dnd5e.actors24.Actor.mmGiantRat000000"}], summon: {mode: ""}})}}};
  const creatures = {mmWeasel00000000: "Compendium.wildpath.srd-creatures.Actor.mmWeasel00000000",
    mmGiantRat000000: "Compendium.wildpath.srd-creatures.Actor.mmGiantRat000000"};
  const action = convertItem(bag, {creatures, names: {mmWeasel00000000: "Weasel", mmGiantRat000000: "Giant Rat"},
    tables: {dmgTestBagTable: "Compendium.wildpath.srd-tables.RollTable.dmgTestBagTable"}}).items.find(item => item.type === "action");
  const {draw, configuration} = action.system.definition;
  assert.deepEqual(draw, {table: "Compendium.wildpath.srd-tables.RollTable.dmgTestBagTable", choiceId: "summon-creature"});
  assert.deepEqual(configuration.find(choice => choice.id === "summon-creature").options.map(option => option.label), ["Weasel", "Giant Rat"]);
});

test("a Bastion facility: special or basic, its level, size, hirelings and the order it takes", () => {
  const study = {_id: "testArcaneStudy1", name: "Arcane Study", type: "facility", system: {source: SRD, description: {value: "<p>Craft.</p>"},
    type: {value: "special", subtype: "arcaneStudy"}, level: 5, size: "roomy", hirelings: {max: 1}, order: "craft"}};
  const {item} = convertFacility(study);
  assert.deepEqual([item.type, item.system.kind, item.system.level, item.system.size, item.system.hirelings, item.system.order,
    item.system.current.order], ["facility", "special", 5, "roomy", 1, "craft", "maintain"]);
  assert.equal(convertFacility({...study, type: "feat"}).ok, false);
});

test("a summon's creature by its id, an old id a module redirects, or a PHB appendix id by its name", () => {
  const creatures = withRedirects({mmGriffon0000000: "griffon", mmWeasel00000000: "weasel", mmGiantCentipede: "centipede"},
    'CONFIG.compendium.uuidRedirects["Compendium.dnd-dungeon-masters-guide.actors.Actor.h052EIIUmRwJum65"] = "Compendium.dnd5e.actors24.Actor.mmGriffon0000000";');
  assert.equal(creatureRef(creatures, "Compendium.dnd5e.actors24.Actor.mmGriffon0000000"), "griffon");
  assert.equal(creatureRef(creatures, "Compendium.dnd5e.actors24.Actor.h052EIIUmRwJum65"), "griffon", "redirected");
  assert.equal(creatureRef(creatures, "Compendium.dnd5e.actors24.Actor.phbmobWeasel0000"), "weasel", "by name");
  assert.equal(creatureRef(creatures, "Compendium.dnd5e.actors24.Actor.phbmobGiantCenti"), "centipede", "a name cut short");
  assert.equal(creatureRef(creatures, "Compendium.dnd5e.monsters.Actor.OBujQLLPSmlJiZnL"), null, "a random id it does not know");
  assert.equal(creatureRef(withRedirects(creatures, {zzz: "mmGriffon0000000"}), "x.zzz"), "griffon", "a plain id map");
  assert.deepEqual(legacyCreatureIds([{_id: "old1", name: "Griffon"}, {_id: "old2", name: "Swarm of Poisonous Snakes"}, {_id: "old3", name: "Quipper"}],
    [{_id: "mmGriffon0000000", name: "Griffon"}, {_id: "mmSnakes", name: "Swarm of Venomous Snakes"}]), {old1: "mmGriffon0000000", old2: "mmSnakes"},
  "a 2014 creature is the 2024 one of its name");
});

test("what a creature does around itself at a turn boundary is an automatic Emanation Trigger (Fire Aura, Fear Aura)", () => {
  const passive = (id, name, text, data, effects=[]) => ({_id: id, name, type: "feat", effects, system: {source: SRD,
    description: {value: text}, activities: {a: activity(data.save ? "save" : "damage", {activation: {type: "", override: false},
      range: {units: "self", override: false}, ...data})}}});
  const [fire] = convertItem(passive("testFireAura0001", "Fire Aura", "<p>At the end of each of the azer's turns, each creature of the "
    + "azer's choice in a 5-foot Emanation originating from the azer takes 5 (1d10) Fire damage unless the azer has the Incapacitated condition.</p>",
    {target: {template: {type: "radius", size: "5"}, affects: {type: "creature"}, override: false},
      damage: {parts: [{number: 1, denomination: 10, types: ["fire"], bonus: ""}]}})).items;
  const [burn] = fire.system.ruleElements;
  assert.deepEqual([burn.type, burn.data.event, burn.data.around, burn.data.predicate], ["Trigger", "turn.ended",
    {radius: 5, affects: "enemies"}, {missingCondition: "incapacitated"}]);
  assert.equal(burn.data.action.damage[0].damageType, "fire");
  assert.equal(fire.flags.wildpath.conversion.notes.some(note => /passive or triggered/.test(note)), false);

  const [fear] = convertItem(passive("testFearAura0001", "Fear Aura", "<p>The fiend emanates an aura in a 20-foot Emanation while it doesn't "
    + "have the Incapacitated condition.</p><p>Wisdom Saving Throw: DC 21, [[lookup @target.affects.special]].</p><p>Failure: The target "
    + "has the Frightened condition until the start of its next turn.</p><p>Success: The target is immune to this fiend's Fear Aura for 24 hours.</p>",
    {target: {template: {type: "radius", size: "20"}, affects: {type: "enemy", special: "any enemy that starts its turn in the aura"}, override: false},
      save: {ability: ["wis"], dc: {calculation: "", formula: "21"}}, damage: {parts: []}, effects: [{_id: "afraid", onSave: false}]},
    [{_id: "afraid", name: "Frightened", statuses: ["frightened"], duration: {value: 1, units: "turns", expiry: "turnStart"}}])).items;
  const [burst] = convertItem(passive("testDeathBurst01", "Death Burst", "<p>The mephit explodes [[lookup @activation.condition]].</p>",
    {activation: {type: "special", condition: "when it dies", override: false}, target: {template: {type: "radius", size: "5"},
      affects: {type: "creature"}, override: false}, save: {ability: ["dex"], dc: {calculation: "", formula: "11"}},
      damage: {parts: [{number: 2, denomination: 6, types: ["fire"], bonus: ""}]}})).items;
  assert.deepEqual([burst.system.ruleElements[0].data.event, burst.system.ruleElements[0].data.around], ["creature.died",
    {radius: 5, affects: "others"}], "as it dies");
  const [worm] = convertItem(passive("testSwallow00001", "Swallow", "<p>Strength Saving Throw: DC 19.</p><p>Failure: The target is "
    + "swallowed by the purple worm. A swallowed creature has the Blinded and Restrained conditions, has Total Cover against attacks and "
    + "other effects outside the purple worm, and takes 17 (5d6) Acid damage at the start of each of the purple worm's turns.</p>",
    {name: "Damage: Swallowed", target: {affects: {type: "creature", special: "Swallowed by the behir"}, template: {}, override: false},
      damage: {parts: [{number: 5, denomination: 6, types: ["acid"], bonus: ""}]}})).items;
  const [digest] = worm.system.ruleElements;
  const [spit] = convertItem(passive("testRegurgitat01", "Swallow", "<p>If the purple worm takes 30 damage or more on a single turn from a "
    + "creature inside it, the purple worm must succeed on a DC 22 Constitution saving throw at the end of that turn or regurgitate all "
    + "swallowed creatures.</p>", {name: "Regurgitate: Save", save: {ability: ["con"], dc: {calculation: "", formula: "22"}},
    target: {affects: {type: "creature"}, template: {}, override: false}, damage: {parts: []}})).items;
  const [regurgitate] = spit.system.ruleElements;
  assert.deepEqual([regurgitate.data.event, regurgitate.data.around, regurgitate.data.action.save, regurgitate.data.action.effects],
    ["turn.ended", {on: "swallowed", threshold: 30}, {ability: "fortitude", dc: {value: 22}}, undefined], "only the save; the rest is the dispatcher's");
  assert.deepEqual([digest.data.event, digest.data.around, digest.data.action.damage[0].damageType], ["turn.started", {swallowed: true}, "acid"],
    "a swallow's damage reaches those it holds");
  const [aura] = fear.system.ruleElements;
  assert.deepEqual([aura.data.event, aura.data.around, aura.data.predicate], ["turn.started",
    {radius: 20, affects: "enemies", on: "others"}, {missingCondition: "incapacitated"}]);
  const [frightened, immune] = aura.data.action.effects;
  assert.deepEqual([frightened.conditionId, frightened.duration], ["frightened", {value: 1, units: "turns", expiry: "targetTurnStart"}],
    "until the start of its next turn");
  assert.deepEqual([immune.saveOutcomePolicy, immune.duration, immune.metadata, immune.ruleElements[0].type, immune.ruleElements[0].data.actions],
    ["success", {value: 24, units: "hours"}, undefined, "Unaffected", {tagsAll: [`id:${aura.data.action.id}`], notTagsAny: ["attack"]}],
    "the shared save-immunity part, not an aura-only mark");
  // Lookups in its text (a 2024 Sea Hag's), and its range as the distance.
  const [hag] = convertItem(passive("testVileAppear01", "Vile Appearance", "<p>Wisdom Saving Throw: DC 11, any [[lookup "
    + "@target.affects.special activity=x]] that starts its turn within [[lookup @range.value activity=x]] feet of the hag.</p>"
    + "<p>Failure: The target has the Frightened condition until the start of its next turn.</p>",
    {range: {value: "30", units: "ft", override: false}, target: {template: {type: ""}, affects: {type: "creature"}, override: false},
      save: {ability: ["wis"], dc: {calculation: "", formula: "11"}}, damage: {parts: []}, effects: [{_id: "afraid", onSave: false}]},
    [{_id: "afraid", name: "Frightened", statuses: ["frightened"], duration: {value: 1, units: "turns", expiry: "turnStart"}}])).items;
  assert.deepEqual(hag.system.ruleElements[0].data.around, {radius: 30, affects: "others", on: "others"});
});

test("a save's success making its creature immune for a while is an Unaffected effect on those that saved (saveImmunity)", () => {
  const save = {save: {ability: ["wis"], dc: {calculation: "", formula: "13"}}, damage: {parts: []}, effects: [{_id: "afraid", onSave: false}]};
  const frightened = [{_id: "afraid", name: "Frightened", statuses: ["frightened"], duration: {value: 1, units: "turns", expiry: "turnStart"}}];
  const feat = (id, name, text, activities, effects=frightened) => ({_id: id, name, type: "feat", effects,
    system: {source: SRD, description: {value: text}, activities}});
  const immuneOf = item => (item.system.definition.effects ?? []).find(effect => effect.ruleElements?.[0]?.type === "Unaffected");
  // 2024: its "Success:" clause.
  const [visage] = convertItem(feat("testVisage000001", "Horrific Visage", "<p>Wisdom Saving Throw: DC 13, each creature within 60 feet."
    + "</p><p>Failure: The target has the Frightened condition until the start of the ghost's next turn.</p><p>Success: The target is "
    + "immune to this [[lookup @name lowercase]]{monster}'s Horrifying Visage for 24 hours.</p>", {a: activity("save", save)})).items;
  const immune = immuneOf(visage);
  assert.deepEqual([immune.saveOutcomePolicy, immune.duration, immune.ruleElements[0].data.actions], ["success", {value: 24, units: "hours"},
    {tagsAll: [`id:${visage.system.definition.id}`], notTagsAny: ["attack"]}]);
  assert.equal(validateActionDefinition(visage.system.definition).ok, true);
  // A lycanthrope's bite: its attack and its save are two Actions of one id; only the save's success gives immunity, and
  // never against the attack.
  const bite = convertItem(feat("testBite00000001", "Bite", "<p>Melee Attack Roll: +4, reach 5 ft. Hit: 6 (1d8 + 2) Piercing damage. If the "
    + "target is a Humanoid, it is subjected to the following effect. Constitution Saving Throw: DC 12. Failure: The target is cursed. "
    + "Success: The target is immune to this werewolf's curse for 24 hours.</p>", {
    a: activity("attack", {attack: {type: {value: "melee", classification: "weapon"}, ability: "", bonus: "4"},
      damage: {parts: [{number: 1, denomination: 8, types: ["piercing"], bonus: "2"}]}}),
    b: {...activity("save", {save: {ability: ["con"], dc: {calculation: "", formula: "12"}}, damage: {parts: []}}), _id: "actsave2"}}, [])).items;
  const attackItem = bite.find(item => item.system.definition?.attack);
  const saveItem = bite.find(item => item.system.definition?.save);
  assert.equal(immuneOf(attackItem), undefined, "its attack gives none");
  assert.deepEqual(immuneOf(saveItem).ruleElements[0].data.actions.tagsAll, [`id:${saveItem.system.definition.id}`]);
  // A spell: by its identifier, so any cast of it (an item's, a creature's) is covered.
  const [imprisonment] = convertItem({_id: "testImprison0001", name: "Imprisonment", type: "spell", effects: [], system: {source: SRD,
    level: 9, preparation: {mode: "prepared"}, properties: ["vocal"], activation: {type: "minute", value: 1}, range: {value: "30", units: "ft"},
    target: {affects: {count: "1", type: "creature"}, template: {}}, description: {value: "<p>The target must make a Wisdom saving throw. "
      + "On a successful save, the target is unaffected, and it is immune to this spell for the next 24 hours. On a failed save, the target "
      + "is imprisoned.</p>"}, activities: {a: activity("save", {save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}},
      damage: {parts: []}})}}}).items;
  assert.deepEqual(immuneOf(imprisonment).ruleElements[0].data.actions.tagsAll, ["spell:imprisonment"]);
  // A sentence saying it succeeds (Pipes of Haunting); a failure's wording is never read; minutes and days.
  const ofText = text => immuneOf(convertItem(feat("testImmune000001", "Test Fear", `<p>${text}</p>`, {a: activity("save", save)})).items[0]);
  assert.deepEqual(ofText("Each creature must succeed on a DC 15 Wisdom saving throw or have the Frightened condition for 1 minute. A creature "
    + "that succeeds on its save is immune to the effect of these pipes for 24 hours.").duration, {value: 24, units: "hours"});
  assert.deepEqual(ofText("Success: The target is immune to its gaze for 10 minutes.").duration, {value: 10, units: "minutes"});
  assert.deepEqual(ofText("Success: The target is immune to its gaze for one day.").duration, {value: 24, units: "hours"});
  assert.equal(ofText("Failure: The target is possessed. When the possession ends, the target is immune to this ghost's Possession for 24 "
    + "hours."), undefined, "a Failure: clause");
  assert.equal(ofText("The target is immune to its gaze for 24 hours."), undefined, "not after a success");
  // 2014: "A target that succeeds on the saving throw is immune to ... of all mummies (but not mummy lords)"; "... and mummy lords" is
  // this stat block's only, and immunity once the effect ends is by hand.
  const mummy = text => convertItem(feat("testGlare0000001", "Dreadful Glare", `<p>${text}</p>`, {a: activity("save", save)})).items[0];
  const glare = mummy("The target must succeed on a DC 11 Wisdom saving throw or become frightened until the end of the mummy's next turn. "
    + "If the target fails the saving throw by 5 or more, it is also paralyzed for the same duration. A target that succeeds on the saving "
    + "throw is immune to the Dreadful Glare of all mummies (but not mummy lords) for the next 24 hours.");
  assert.deepEqual(immuneOf(glare).duration, {value: 24, units: "hours"});
  assert.equal(glare.flags.wildpath.conversion.notes.some(note => /immunity/u.test(note)), false);
  const lord = mummy("A target that succeeds on the saving throw is immune to the Dreadful Glare of all mummies and mummy lords for the next 24 hours.");
  assert.ok(immuneOf(lord));
  assert.ok(lord.flags.wildpath.conversion.notes.includes('save: immunity "of all mummies and mummy lords" covers this stat block only; the other is by hand'));
  const presence = mummy("Each creature must succeed on a DC 19 Wisdom saving throw or become frightened for 1 minute. If a creature's saving "
    + "throw is successful or the effect ends for it, the creature is immune to the dragon's Frightful Presence for the next 24 hours.");
  assert.ok(immuneOf(presence));
  assert.equal(presence.flags.wildpath.conversion.notes.some(note => /immunity/u.test(note)), false);
  const goats = mummy("Each creature must succeed on a DC 15 Wisdom saving throw or have the Frightened condition. The Frightened creature "
    + "repeats the save at the end of each of its turns. Once it succeeds on the save, a creature is immune to this effect for the next 24 hours.");
  assert.ok(goats.flags.wildpath.conversion.notes.includes("save: immunity after a later repeated save's success is by hand"));
  // On a stat block it is its creature's: creature Actions of one name share an id, and a Mummy's success must leave a
  // Mummy Lord's Dreadful Glare (no immunity of its own) untouched.
  const glareOf = (name, text) => convertItem(feat("testGlare0000001", "Dreadful Glare", `<p>Wisdom Saving Throw: DC 11, one creature.</p>`
    + `<p>Failure: The target has the Frightened condition.</p>${text}`, {a: activity("save", save)}), {creature: {name}}).items[0].system.definition;
  const ofMummy = glareOf("Mummy", "<p>Success: The target is immune to this mummy's Dreadful Glare for 24 hours.</p>");
  const ofLord = glareOf("Mummy Lord", "");
  assert.equal(ofMummy.id, ofLord.id, "one id");
  const owners = [{ruleElements: immuneOf({system: {definition: ofMummy}}).ruleElements}];
  assert.deepEqual(owners[0].ruleElements[0].data.actions.tagsAll, [`id:${ofMummy.id}`, "creature:mummy"]);
  assert.ok(unaffectingRule(owners, ofMummy), "the Mummy's own glare");
  assert.equal(unaffectingRule(owners, ofLord), null, "not the Mummy Lord's");
  assert.equal(ofMummy.targeting.eligible, undefined, "no sight in its words: any creature");
  // A 2024 stat block's "one creature the mummy can see" (Q127 default): only a target its user sees. "A point the dragon can
  // see" names no target, and dnd5e's tag before the colon (`<em>...</em>:`) is read alike.
  const sightOf = header => convertItem(feat("testGlare0000002", "Dreadful Glare", `<p><em>Wisdom Saving Throw</em>: DC 11, ${header}.</p>`
    + "<p>Failure: The target has the Frightened condition.</p>", {a: activity("save", save)}), {creature: {name: "Mummy"}}).items[0].system.definition;
  const sees = sightOf("one creature the [[lookup @name lowercase]]{monster} can see within 60 feet");
  assert.deepEqual(sees.targeting.eligible, {equals: {path: "seenBySource", value: true}});
  assert.equal(validateActionDefinition(sees).ok, true);
  assert.equal(sightOf("each creature in a 20-foot-radius Sphere centered on a point the [[lookup @name lowercase]]{monster} can see within "
    + "90 feet").targeting.eligible, undefined);
  // A summon whose text has a save and its immunity (the Goat of Terror's rider): neither is converted, so it is noted.
  const goat = convertItem({_id: "testGoatTerror01", name: "Goat of Terror", type: "equipment", effects: [], system: {source: SRD,
    type: {value: "wondrous"}, activation: {type: "action"}, description: {value: "<p>Each Hostile creature must succeed on a DC 15 Wisdom "
      + "saving throw or have the Frightened condition. Once it succeeds on the save, a creature is immune to this effect for the next 24 hours.</p>"},
    activities: {a: activity("summon", {profiles: [{_id: "pgoat", uuid: "Compendium.dnd5e.actors24.Actor.goat000000000001", name: "", count: "",
      level: {min: null, max: null}}], bonuses: {}, summon: {mode: ""}})}}},
  {creatures: {goat000000000001: "Compendium.wildpath.srd-creatures.Actor.goat000000000001"}}).items.find(item => item.system.definition?.summon);
  assert.ok(goat.flags.wildpath.conversion.notes.includes("save: the save it describes, and the immunity its success gives, are by hand"));
});

test("immunity once a failed save's effect ends is a marker whose ending gives it (saveImmunity, gap F3 read-presence)", () => {
  const saveOf = (ability, effects) => ({save: {ability: [ability], dc: {calculation: "", formula: "13"}}, damage: {parts: []}, effects});
  const conditions = [{_id: "afraid", name: "Frightened", statuses: ["frightened"], duration: {value: 1, units: "minute"}},
    {_id: "taken", name: "Incapacitated", statuses: ["incapacitated"]}];
  const convert = (text, applied, creature) => convertItem({_id: "testPresence0001", name: "Test Presence", type: "feat", effects: conditions,
    system: {source: SRD, description: {value: text}, activities: {a: activity("save", saveOf("wis", applied))}}}, creature ? {creature} : {}).items[0];
  const markerOf = item => item.system.definition.effects.find(effect => effect.endsWhen);
  // 2014 wording, in our own words: the success's immunity as before, and a marker on a failure ending with its Frightened.
  const presence = convert("<p>Each creature of the beast's choice within 90 feet must succeed on a DC 13 Wisdom saving throw or be "
    + "frightened for 1 minute. If a creature's saving throw is successful or the effect ends for it, the creature is immune to the beast's "
    + "Test Presence for the next 24 hours.</p>", [{_id: "afraid", onSave: false}], {name: "Test Beast"});
  const definition = presence.system.definition;
  const marker = markerOf(presence);
  assert.deepEqual([marker.name, marker.saveOutcomePolicy, marker.endsWhen], ["Test Presence", "failure", {when: "statusEnds", status: ["frightened"]}]);
  const [rule] = marker.ruleElements;
  assert.deepEqual([rule.type, rule.data.event, rule.data.action.costs], ["Trigger", "effect.ended", {allOf: []}]);
  const [given] = rule.data.action.effects;
  assert.equal(given.saveOutcomePolicy, undefined, "its creature failed already");
  assert.deepEqual([given.duration, given.ruleElements[0].data.actions], [{value: 24, units: "hours"},
    {tagsAll: [`id:${definition.id}`, "creature:test-beast"], notTagsAny: ["attack"]}]);
  assert.equal(definition.effects.filter(effect => effect.saveOutcomePolicy === "success").length, 1, "the success's own immunity");
  assert.equal(presence.flags.wildpath.conversion.notes.some(note => /immunity/u.test(note)), false);
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(validateActionDefinition(normalizeActionDefinition(rule.data.action)).ok, true);
  // A possession whose ending makes its target immune, beside a success saying so too.
  const possession = convert("<p>Failure: The target has the Incapacitated condition and is possessed. When the possession ends, the "
    + "target is immune to this spirit's Test Presence for 24 hours.</p><p>Success: The target is immune to this spirit's Test Presence for 24 "
    + "hours.</p>", [{_id: "taken", onSave: false}]);
  assert.deepEqual(markerOf(possession).endsWhen.status, ["incapacitated"]);
  // Misses: no condition its failure gives (nothing to watch), and no period in the ending's sentence: still by hand.
  const unwatched = convert("<p>Each creature must succeed on a DC 13 Wisdom saving throw or be marked. If its saving throw is successful or "
    + "the effect ends for it, the creature is immune to this Test Presence for the next 24 hours.</p>", []);
  assert.equal(markerOf(unwatched), undefined);
  assert.ok(unwatched.flags.wildpath.conversion.notes.includes("save: immunity once its effect ends is by hand"));
  const unbounded = convert("<p>Each creature must succeed on a DC 13 Wisdom saving throw or be frightened. When the effect ends, it is immune "
    + "to this Test Presence.</p>", [{_id: "afraid", onSave: false}]);
  assert.equal(markerOf(unbounded), undefined);
  assert.ok(unbounded.flags.wildpath.conversion.notes.includes("save: immunity once its effect ends is by hand"));
  // The wording, through the shared fixture runner: what the marker watches, or none.
  assertReads(text => markerOf(convert(`<p>${text}</p>`, [{_id: "afraid", onSave: false}]))?.endsWhen, {
    reads: [{name: "2014 effect ends", text: "If its saving throw is successful or the effect ends for it, the creature is immune to this "
      + "Test Presence for the next 24 hours.", expected: {when: "statusEnds", status: ["frightened"]}},
    {name: "after it ends", text: "On a failed save it is frightened. It is immune to this Test Presence for 1 hour after the fear ends.",
      expected: {when: "statusEnds", status: ["frightened"]}}],
    misses: [{name: "success only", text: "Success: The target is immune to this Test Presence for 24 hours."},
      {name: "ends, no immunity", text: "On a failed save it is frightened until the effect ends."}]});
});

test("a summoned spirit's turn aura and death burst in the books' wording (Whispering Aura, Stony Lethargy, Death Throes)", () => {
  const passive = (id, name, text, data, effects=[]) => ({_id: id, name, type: "feat", effects, system: {source: SRD,
    description: {value: text}, activities: {a: activity("save", {activation: {type: "", override: false}, range: {units: "ft", value: "5",
      override: false}, target: {template: {type: ""}, affects: {type: "creature"}, override: false},
      save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}}, damage: {parts: []}, ...data})}}});
  const psychic = {damage: {onSave: "none", parts: [{number: 2, denomination: 6, types: ["psychic"], bonus: ""}]}};
  const ruleOf = document => convertItem(document).items[0].system.ruleElements?.[0];
  // A curly apostrophe, its size as "within 5 feet of the spirit", "if it doesn't have the Incapacitated condition".
  const whisper = ruleOf(passive("testWhisperAura1", "Whispering Aura", "<p>At the start of each of the spirit’s turns, the spirit emits "
    + "psionic energy if it doesn’t have the Incapacitated condition.</p><p>Wisdom Saving Throw: DC equals your spell save DC, each creature "
    + "(other than you) within 5 feet of the spirit. Failure: 2d6 Psychic damage.</p>", psychic));
  // "(other than you)": every other creature there but its summoner (Q76).
  assert.deepEqual([whisper.data.event, whisper.data.around, whisper.data.predicate], ["turn.started", {radius: 5, affects: "others", notSummoner: true},
    {missingCondition: "incapacitated"}]);
  // 2014: "provided that the aberration isn't incapacitated" (a dnd5e reference), its size in a lookup's place.
  const tasha = ruleOf(passive("testWhisperAura2", "Whispering Aura", "<p>At the start of each of the aberration’s turns, each creature "
    + "within 5 feet of the [[lookup @name lowercase]] must succeed on a Wisdom saving throw against your spell save DC or take 2d6 psychic "
    + "damage, provided that the aberration isn’t &amp;Reference[incapacitated].</p>", {...psychic, range: {units: "", override: false}}));
  assert.deepEqual([tasha.data.around, tasha.data.predicate], [{radius: 5, affects: "others"}, {missingCondition: "incapacitated"}]);
  // One bitten enemy (a Faithful Hound's): one of the enemies within 5 feet, its controller's pick, never asked "you can".
  const bite = ruleOf(passive("testHoundBite001", "Bite", "<p>At the start of each of your turns, the hound attempts to bite one enemy "
    + "within 5 feet of it. That enemy must succeed on a Dexterity saving throw or take 4d8 Force damage.</p>", psychic));
  assert.deepEqual([bite.data.event, bite.data.around, bite.data.action.targetChoice, bite.data.action.configuration,
    bite.data.action.save.ability, bite.data.action.damage[0].damageType], ["turn.started", {radius: 5, affects: "enemies"},
    {from: "around"}, undefined, "wits", "psychic"]);

  // "When a creature starts its turn within 10 feet of the spirit, the spirit can target it": its enemies, as their turns start.
  // Its effect's words give what its changes don't: no Opportunity Attacks (2024), no Reaction (2014).
  const slowed = description => ({_id: "lethargic", name: "Stony Lethargy", description, statuses: [],
    duration: {value: 1, units: "rounds", expiry: "turnStart"},
    system: {changes: [{key: "system.attributes.movement.walk", value: 0.5, type: "multiply"}]}});
  const stony = ruleOf(passive("testStonyLethar1", "Stony Lethargy", "<p>When a creature starts its turn within 10 feet of the spirit, the "
    + "spirit can target it with magical energy if the spirit can see it.</p><p>Wisdom Saving Throw: DC equals your spell save DC, the "
    + "target. Failure: Until the start of its next turn, the target can’t make Opportunity Attacks, and its Speed is halved.</p>",
  {range: {units: "ft", value: "10", override: false}, effects: [{_id: "lethargic", onSave: false}]},
  [slowed("<p>Until the start of its next turn, the target can’t make Opportunity Attacks, and its Speed is halved.</p>")]));
  assert.deepEqual([stony.data.event, stony.data.around], ["turn.started", {radius: 10, affects: "enemies", on: "others"}]);
  const [lethargy] = stony.data.action.effects;
  assert.deepEqual([lethargy.slug, lethargy.ruleElements.map(rule => rule.data.domains ?? rule.data.resources)],
    ["no-opportunity-attacks", [["speed.walk.multiplier"]]], "the halved Speed its changes give, not twice");
  const old = ruleOf(passive("testStonyLethar2", "Stony Lethargy", "<p>When a creature the [[lookup @name lowercase]] can see starts its "
    + "turn within 10 feet of the [[lookup @name lowercase]], the [[lookup @name lowercase]] can force it to make a Wisdom saving throw "
    + "against your spell save DC. On a failed save, the target can’t use reactions and its speed is halved until the start of its next "
    + "turn.</p>", {effects: [{_id: "lethargic", onSave: false}]},
  [slowed("<p>Until the start of your next turn, you cannot use reactions and your speed is halved.</p>")]));
  assert.deepEqual([old.data.around, old.data.action.effects[0].ruleElements.map(rule => rule.data.domains ?? rule.data.resources)],
    [{radius: 10, affects: "enemies", on: "others"}, [["speed.walk.multiplier"], ["reaction"]]]);
  // A bare marker takes all of it from the failure's words.
  const bare = ruleOf(passive("testStonyLethar3", "Stony Lethargy", "<p>When a creature starts its turn within 10 feet of the spirit, the "
    + "spirit can target it.</p><p>Wisdom Saving Throw: DC 13, the target. Failure: Until the start of its next turn, the target can't make "
    + "Opportunity Attacks, and its Speed is halved.</p>", {effects: [{_id: "lethargic", onSave: false}]},
  [{...slowed(""), system: {changes: []}}]));
  assert.deepEqual([bare.data.action.effects[0].slug, bare.data.action.effects[0].ruleElements.map(rule => rule.data.domains)],
    ["no-opportunity-attacks", [["speed.multiplier"]]]);

  // "When the spirit drops to 0 Hit Points or the spell ends, the spirit explodes": as it dies.
  const throes = ruleOf(passive("testDeathThroes1", "Death Throes", "<p>When the spirit drops to 0 Hit Points or the spell ends, the spirit "
    + "explodes.</p><p>Dexterity Saving Throw: DC equals your spell save DC, each creature in a 10-foot Emanation originating from the "
    + "spirit. Failure: 2d10 plus this spell’s level Fire damage. Success: Half damage.</p>", {range: {units: "self", override: false},
    target: {template: {type: "radius", size: "10"}, affects: {type: "creature"}, override: false},
    save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}},
    damage: {onSave: "half", parts: [{number: 2, denomination: 10, types: ["fire"], bonus: ""}]}}));
  assert.deepEqual([throes.data.event, throes.data.around], ["creature.died", {radius: 10, affects: "others"}]);
  // "or the spell ends": the same burst again as its twin on creature.dismissed, and no note left by hand.
  const throesDocument = passive("testDeathThroes1", "Death Throes", "<p>When the spirit drops to 0 Hit Points or the spell ends, the "
    + "spirit explodes.</p><p>Dexterity Saving Throw: DC equals your spell save DC, each creature in a 10-foot Emanation originating from "
    + "the spirit. Failure: 2d10 Fire damage. Success: Half damage.</p>", {range: {units: "self", override: false},
    target: {template: {type: "radius", size: "10"}, affects: {type: "creature"}, override: false},
    damage: {onSave: "half", parts: [{number: 2, denomination: 10, types: ["fire"], bonus: ""}]}});
  const [died, dismissed, ...rest] = convertItem(throesDocument).items[0].system.ruleElements;
  assert.deepEqual([dismissed.id, dismissed.data.event, rest.length], [`${died.id}-dismissed`, "creature.dismissed", 0]);
  assert.deepEqual({...dismissed.data, event: died.data.event}, died.data, "the same burst, only its event differs");
  assert.deepEqual(convertItem(throesDocument).items[0].flags.wildpath.conversion.notes.filter(note => /spell ends/u.test(note)), []);
  // A death burst alone (a mephit's) has no twin.
  const burst = passive("testDeathBurst01", "Death Burst", "<p>The mephit explodes when it dies. Each creature within 5 feet of it must "
    + "make a Dexterity saving throw, taking 2d6 fire damage on a failed save.</p>", {target: {template: {type: "radius", size: "5"},
    affects: {type: "creature"}, override: false}, damage: {onSave: "half", parts: [{number: 2, denomination: 6, types: ["fire"], bonus: ""}]}});
  assert.deepEqual(convertItem(burst).items[0].system.ruleElements.map(rule => rule.data.event), ["creature.died"]);
  assertReads(spellEndsToo, {reads: [
    {text: "When the spirit drops to 0 Hit Points or the spell ends, the spirit explodes.", expected: true},
    {text: "When the guardian dies, or when the spell ends, it bursts into sparks.", expected: true}
  ], misses: [
    {name: "a death alone", text: "The mephit explodes when it dies."},
    {name: "the spell ending alone", text: "When the spell ends, the bead explodes."},
    {name: "another creature's death", text: "When a creature you can see drops to 0 Hit Points or the spell ends, you can move."}
  ]});

  // What the Trigger does not check stays a note; "can target it" asks its controller (`use`). "(other than you)" is read.
  const notesOf = document => convertItem(document).items[0].flags.wildpath.conversion.notes;
  assert.deepEqual(notesOf(passive("testWhisperAura1", "Whispering Aura", "<p>At the start of each of the spirit’s turns, the spirit emits "
    + "psionic energy.</p><p>Wisdom Saving Throw: each creature (other than you) within 5 feet of the spirit. Failure: 2d6 Psychic damage.</p>",
  psychic)), []);
  // 2014's comma form too, on another's turn (Tasha's Festering Aura).
  const festering = passive("testFesterAura01", "Festering Aura", "<p>Any creature, other than you, that starts its turn within 5 "
    + "feet of the spirit must succeed on a Wisdom saving throw or take 2d6 psychic damage.</p>", psychic);
  assert.deepEqual([ruleOf(festering).data.around, notesOf(festering)], [{radius: 5, affects: "others", on: "others", notSummoner: true}, []]);
  // "lose Concentration" reaches a turn aura's Trigger and a picked creature's (turnOwnTrigger) as their save's failure.
  const shaking = ruleOf(passive("testFesterAura02", "Shaking Aura", "<p>Any creature that starts its turn within 5 feet of the spirit must "
    + "succeed on a Wisdom saving throw or take 2d6 psychic damage and lose Concentration.</p>", psychic));
  const jolt = ruleOf(passive("testHoundBite002", "Jolt", "<p>At the start of each of your turns, the hound jolts one enemy within 5 feet of "
    + "it. That enemy must succeed on a Wisdom saving throw or take 4d8 Psychic damage and lose Concentration.</p>", psychic));
  assert.deepEqual([shaking.data.around.radius, shaking.data.action.ends, jolt.data.action.targetChoice, jolt.data.action.ends],
    [5, {concentration: true, on: "failure"}, {from: "around"}, {concentration: true, on: "failure"}]);
  assert.deepEqual(stony.data.action.configuration.map(choice => [choice.id, choice.options.map(option => option.value)]),
    [["use", ["use", "decline"]]]);
  assert.equal(throes.data.action.configuration, undefined, "Death Throes is no choice");
  const heard = ruleOf(passive("testWhisperAura3", "Whispering Aura", "<p>At the start of each of the spirit’s turns, each creature within 5 "
    + "feet of the spirit that can hear it must succeed on a Wisdom saving throw or take 2d6 Psychic damage.</p>", psychic));
  assert.deepEqual([heard.data.event, heard.data.action.configuration], ["turn.started", undefined], "its own turn's \"can\" is no choice");
});

test("a summoned spirit's poisoning turn aura sparing its summoner is read whole (Festering Aura, gap read-spirit-aura)", () => {
  // Synthetic wording in the books' two shapes; `name` picks the FAILURE_TEXT_COMPLETE row (another name keeps its note).
  const convert = ({name, text}) => convertItem({_id: "testFesterAura09", name, type: "feat", effects: [], system: {source: SRD,
    description: {value: `<p>${text}</p>`}, activities: {a: activity("save", {activation: {type: "", override: false},
      range: {units: "", override: false}, target: {template: {type: ""}, affects: {type: "creature"}, override: false},
      save: {ability: ["con"], dc: {calculation: "spellcasting", formula: ""}}, damage: {parts: []}})}}}).items[0];
  // What the Trigger does when nothing of it is left by hand: whom it spares, what a failure gives and until when.
  const read = fixture => {
    const item = convert(fixture);
    const rule = item.system.ruleElements?.[0];
    if ( item.flags.wildpath.conversion.notes.length || !rule?.data.around?.notSummoner ) return null;
    return [rule.data.event, rule.data.around.radius, rule.data.action.effects.map(({conditionId, duration}) => [conditionId, duration])];
  };
  const poisoned = radius => ["turn.started", radius, [["poisoned", {value: 1, units: "rounds", expiry: "targetTurnStart"}]]];
  assertReads(read, {
    reads: [
      {name: "2014 commas", expected: poisoned(10), text: {name: "Festering Aura", text: "Any creature, other than you, that starts its "
        + "turn within 10 feet of the husk must succeed on a Constitution saving throw or be poisoned until the start of its next turn."}},
      {name: "2024 parentheses", expected: poisoned(10), text: {name: "Festering Aura", text: "Constitution Saving Throw: any creature "
        + "(other than you) that starts its turn in a 10-foot Emanation originating from the husk. Failure: The creature has the "
        + "Poisoned condition until the start of its next turn."}}],
    misses: [
      {name: "another name keeps its note", text: {name: "Rotting Aura", text: "Any creature, other than you, that starts its turn within "
        + "10 feet of the husk must succeed on a Constitution saving throw or be poisoned until the start of its next turn."}},
      {name: "no summoner spared", text: {name: "Festering Aura", text: "Any creature that starts its turn within 10 feet of the husk "
        + "must succeed on a Constitution saving throw or be poisoned until the start of its next turn."}}]});
});

test("a feature's own turn start: on those a grapple binds to it, one around it its controller picks, or itself (around.condition, from: around)", () => {
  // Synthetic, paraphrased wordings in dnd5e's shape.
  const feature = (id, name, text, activities, extra={}) => ({_id: id, name, type: "feat", effects: [], system: {source: SRD, identifier: id,
    description: {value: text}, activities: Object.fromEntries(activities.map((entry, index) => [`a${index}`, {...entry, _id: `act${index}`}]))},
  ...extra});
  const damage = (dice, type, data={}) => activity("damage", {activation: {type: "", override: false}, range: {units: "touch", override: false},
    damage: {parts: [{number: dice[0], denomination: dice[1], types: [type], bonus: ""}]}, ...data});
  const special = (special, condition="") => ({target: {template: {}, affects: {type: "creature", count: "1", special}, override: false},
    activation: {type: "turnStart", condition, override: false}});
  const rules = converted => converted.items.flatMap(item => item.system.ruleElements ?? []).filter(rule => rule.type === "Trigger");
  const actions = converted => converted.items.filter(item => item.type === "action").map(item => item.name);

  // dnd5e's turnStart on a stat block's Barbed Hide: no free Action, but each creature it grapples or that grapples it.
  const hide = convertItem(feature("barbedHide000001", "Barbed Hide", "<p>At the start of each of its turns, the devil deals 5 (1d10) "
    + "Piercing damage to any creature [[lookup @target.affects.special]].</p>",
  [damage([1, 10], "piercing", special("it is grappling or any creature grappling it", "start of each of its turns"))]));
  const [barbs] = rules(hide);
  assert.deepEqual([actions(hide), barbs.data.event, barbs.data.around, barbs.data.action.targetChoice, barbs.data.action.configuration,
    barbs.data.action.costs, barbs.data.action.damage[0].damageType], [[], "turn.started", {condition: "grappled", from: "either"}, undefined,
    undefined, {allOf: []}, "piercing"]);
  assert.equal(hide.notes.some(note => /turnStart|passive or triggered/u.test(note)), false);
  // A turnStart damage it can't place on anyone (one attached by no attack of its own) stays the Action it was, noted.
  const attached = convertItem(feature("attachedDamage01", "Proboscis", "<p>The stirge deals 5 (1d4 + 3) Necrotic damage to the creature it "
    + "is attached to at the start of each of its turns.</p>", [damage([1, 4], "necrotic", special(""))]));
  assert.deepEqual([actions(attached), rules(attached).length], [["Proboscis"], 0]);

  // A standalone Whelm: "Until the grapple ends ... at the start of each of the whelm's turns" is the holder's turn, on each it
  // grapples; "unless it can breathe water" is no "you can".
  const whelm = convertItem(feature("whelmStandalone1", "Whelm", "<p>Until the grapple ends, the target is suffocating unless it can breathe "
    + "water, and takes 9 (2d8) Bludgeoning damage at the start of each of the whelm's turns.</p>",
  [damage([2, 8], "bludgeoning", {name: "Damage: Start of Turn", target: {template: {}, affects: {type: "creature", count: "1"}, override: false}})]));
  const [held] = rules(whelm);
  assert.deepEqual([held.data.event, held.data.around, held.data.action.configuration, held.data.action.targetChoice],
    ["turn.started", {condition: "grappled", from: "it"}, undefined, undefined]);
  // A stat block's own Sunlight trait is the Vampire's: its damage there as its turn starts, and Disadvantage there.
  const sun = convertItem(feature("sunlight", "Sunlight", "<p>The vampire takes 20 Radiant damage if it starts its turn in sunlight. While in "
    + "sunlight, it has Disadvantage on attack rolls and ability checks.</p>", [activity("damage", {activation: {type: "", override: false},
    range: {units: "self", override: false}, damage: {parts: [{number: null, denomination: "", types: ["radiant"], bonus: "20"}]}})]));
  assert.deepEqual([sun.items[0].system.ruleElements.map(rule => [rule.type, rule.data.event ?? rule.data.mode]), sun.notes],
    [[["RollMode", "disadvantage"], ["Trigger", "turn.started"]], []]);

  // "one creature grappled by you" (2014 wording, turnStart; 2024 wording, its condition and a reference): one it grapples, picked.
  for ( const [text, data] of [
    ["<p>At the start of each of your turns, you can deal 1d4 bludgeoning damage to one creature grappled by you.</p>", special("grappled by you")],
    ["<p>At the start of each of your turns, you can deal 1d4 Bludgeoning damage to one creature &amp;Reference[Grappled] by you.</p>",
      {...special("Grappled by you", "At the start of each of your turns"), activation: {type: "", condition: "At the start of each of your turns",
        override: false}}]] ) {
    const fighting = convertItem(feature("unarmedFighting1", "Unarmed Fighting", text, [damage([1, 4], "bludgeoning", data)]));
    const [grappled] = rules(fighting);
    assert.deepEqual([actions(fighting), grappled.data.around, grappled.data.action.targetChoice,
      grappled.data.action.configuration.map(choice => choice.id)], [[], {condition: "grappled", from: "it"}, {from: "around"}, ["use"]]);
  }

  // "another creature within 10 feet of yourself" while its Rage lasts: one of the others there, picked; its dice the Rage Damage
  // scale; only its own paragraph is read, so Vitality Surge's "When you activate your Rage" stays by hand.
  const table = (owner, rows) => Object.defineProperty(rows, "key", {value: {type: "class-level", class: owner}, enumerable: false});
  const temp = (formula, data) => activity("heal", {activation: {type: "", override: false}, range: {units: "self", override: false},
    healing: {number: null, denomination: null, bonus: "", types: ["temphp"], custom: {enabled: true, formula}}, ...data});
  const tree = convertItem(feature("vitalityOfTree01", "Vitality of the Tree", "<p>Your Rage taps into the tree.</p><p><strong>Vitality "
    + "Surge.</strong> When you activate your Rage, you gain Temporary Hit Points equal to your Barbarian level.</p><p><strong>Life-Giving "
    + "Force.</strong> At the start of each of your turns while your Rage is active, you can choose another creature within 10 feet of "
    + "yourself to gain Temporary Hit Points. Roll d6s equal to your Rage Damage bonus. If any of them remain when your Rage ends, they "
    + "vanish.</p>", [temp("@classes.barbarian.levels", {name: "Vitality Surge", activation: {type: "", condition: "When you activate your Rage",
    override: false}}), temp("(@scale.barbarian.rage-damage)d6", {name: "Life-Giving Force", activation: {type: "",
    condition: "Start of each of your turns while your Rage is active", override: false}, range: {units: "ft", value: "10", override: false},
    target: {template: {}, affects: {type: "creature", count: "1"}, override: false}})]),
  {scales: {"barbarian.rage-damage": table("barbarian", {1: 2, 9: 3, 16: 4})}});
  const [life] = rules(tree);
  assert.deepEqual([rules(tree).length, life.data.predicate, life.data.around, life.data.action.targetChoice,
    life.data.action.configuration.map(choice => choice.id), life.data.action.healing[0].healingType,
    life.data.action.healing[0].expression.number.rows], [1, {hasCondition: "raging"}, {radius: 10, affects: "others"}, {from: "around"},
    ["use"], "temporary", {1: 2, 9: 3, 16: 4}]);
  assert.deepEqual(tree.notes, ['"Vitality Surge" is passive or triggered: not automated', 'trigger: "when your Rage ends, they vanish" is by hand']);

  // "if you start your turn with the Charmed or Frightened condition, you can expend a die and end every effect on yourself giving
  // you those conditions": itself, while it has either, at its die's cost, ending each whole effect giving one (Q68). Tasha's
  // wording names them by reference.
  const pool = {type: "itemUses", value: "1", target: "Compendium.x.Item.psionicPower0001"};
  const end = data => activity("utility", {activation: {type: "", override: false}, range: {units: "self", override: false},
    target: {template: {}, affects: {type: "self"}, override: false}, consumption: {targets: [pool]}, ...data});
  for ( const words of ["with the Charmed or Frightened condition", "&amp;Reference[charmed] or &amp;Reference[frightened]"] ) {
    const mind = convertItem(feature("guardedMind00001", "Guarded Mind", `<p>You have Resistance to Psychic damage. Moreover, if you start your `
      + `turn ${words}, you can expend a Psionic Energy Die and end every effect on yourself giving you those conditions.</p>`, [end({name: "End Effects"})]),
    {names: {psionicPower0001: "Psionic Power"}});
    const [guard] = rules(mind);
    assert.deepEqual([guard.data.predicate, guard.data.around, guard.data.action.targeting, guard.data.action.costs,
      guard.data.action.effects, guard.data.action.ends], [{any: [{hasCondition: "charmed"}, {hasCondition: "frightened"}]},
      undefined, {type: "self"}, {allOf: [{capability: "psionic-power", amount: 1}]}, undefined, {statuses: ["charmed", "frightened"]}], words);
  }

  // Left by hand: a start it can't fully read, a removal it isn't told of, a heal on its user, a heal in an Emanation.
  const stays = (text, entry) => assert.equal(rules(convertItem(feature("staysByHand0001", "Stays", text, [entry]))).length, 0, text);
  stays("<p>If you start your turn with at least 1 Hit Point, you regain 10 Hit Points.</p>", temp("10"));
  stays("<p>If you start your turn underwater with 0 Hit Points, you regain 1 Hit Point.</p>", temp("1"));
  stays("<p>If you start your turn with the Charmed condition, you can expend a die.</p>", end({}));
  stays("<p>As a Bonus Action you gain these benefits for 1 minute. Regeneration. At the start of each of your turns, you regain 10 Hit Points.</p>",
    temp("10", {name: "Regeneration"}));
  stays("<p>An aura radiates from you in a 30-foot Emanation. At the start of each of your turns, you can restore 2d6 Hit Points to one "
    + "creature in it.</p>", temp("2d6", {target: {template: {}, affects: {type: "creature", count: "1"}, override: false}}));
});

test("an effect's words: legacy durations and saves, linked rules, a condition's while, and what another effect already gives", () => {
  const own = {licensed: () => true, book: "A 2014 book"};
  // Tasha's: its effect's duration as `{rounds: 1}`, ended by its text; what its words don't read is noted.
  const whip = convertItem({_id: "legacyMindWhip01", name: "Mind Whip", type: "spell", system: {source: {license: "", rules: "2014"}, level: 2,
    actionType: "save", activation: {type: "action", cost: 1}, range: {value: 90, units: "ft"}, target: {value: 1, type: "creature"},
    save: {ability: "int", scaling: "spell"}, damage: {parts: [["3d6", "psychic"]]}, preparation: {mode: "prepared"},
    description: {value: "<p>On a failed save, the target takes 3d6 psychic damage, and it can’t take a reaction until the end of its next turn. "
      + "On a successful save, the target takes half as much damage.</p>"}},
  effects: [{_id: "whipped", name: "Mind Whipped", changes: [], duration: {rounds: 1, turns: null, seconds: null},
    description: "<p>The impacted creature can’t take a reaction until the end of its next turn. Moreover, it must choose whether it gets "
      + "a move, an action, or a bonus action.</p>"}]}, own).items[0];
  const [whipped] = whip.system.definition.effects;
  assert.deepEqual([whipped.ruleElements.map(rule => rule.id), whipped.duration], [["no-reaction"], {value: 1, units: "rounds", expiry: "targetTurnEnd"}]);
  assert.ok(whip.flags.wildpath.conversion.notes.includes('effect: "Mind Whipped" takes no-reaction from its words; anything else they say is by hand'));
  assert.deepEqual(whip.system.definition.damage[0].saveOutcomePolicy, {success: "half", failure: "full"});
  // A legacy save whose text never says "half": nothing on a success.
  const star = convertItem({_id: "legacyStarSpawn1", name: "Whispering Aura", type: "feat", system: {source: {license: "", rules: "2014"},
    actionType: "save", activation: {type: "action", cost: 1}, save: {ability: "wis", scaling: "flat", dc: 13}, damage: {parts: [["2d6", "psychic"]]},
    description: {value: "<p>Each creature within 5 feet must succeed on a Wisdom saving throw or take 2d6 psychic damage.</p>"}}}, own).items[0];
  assert.deepEqual(star.system.definition.damage[0].saveOutcomePolicy, {success: "none", failure: "full"});

  const ray = (name, effects, text="") => convertItem({_id: "testWordRay00001", name, type: "feat", effects, system: {source: SRD,
    description: {value: text}, activities: {a: activity("save", {activation: {type: "action", override: false},
      range: {units: "ft", value: "60", override: false}, target: {affects: {type: "creature", count: "1"}, override: false},
      save: {ability: ["dex"], dc: {calculation: "", formula: "13"}}, damage: {parts: []},
      effects: effects.map(effect => ({_id: effect._id, onSave: false}))})}}}).items[0].system.definition.effects;
  const halved = {key: "system.attributes.movement.walk", value: 0.5, type: "multiply"};
  // The 2024 books link the rule ("&Reference[Reaction]{Reactions}"); a copy saying the same again adds nothing (not quarter Speed).
  const slowing = ray("Slowing Ray", [
    {_id: "slowRay000000001", name: "Half Speed/No Reactions", system: {changes: [halved]}, duration: {value: 1, units: "turns"},
      description: "<p>The target’s Speed is halved, and the target can’t take &amp;Reference[Reaction]{Reactions}.</p>"},
    {_id: "slowRay000000002", name: "Half Speed/No Reactions (Copy)", system: {changes: [{key: "system.traits.movement.multiplier",
      value: 0.5, type: "multiply"}]}, duration: {value: 1, units: "turns"}, description: "<p>The target’s Speed is halved.</p>"}]);
  assert.deepEqual(slowing.map(effect => effect.ruleElements.map(rule => rule.data.domains ?? rule.data.resources)),
    [[["speed.walk.multiplier"], ["reaction"]]]);
  // "While Poisoned, ... can't take Reactions" (a Dretch's Fetid Cloud): only while it has the condition.
  const fetid = ray("Fetid Cloud", [{_id: "fetidCloud000001", name: "Poisoned", statuses: ["poisoned"], system: {changes: []},
    duration: {value: 1, units: "turns"}}], "<p>Failure: The target has the Poisoned condition until the end of its next turn. While "
    + "Poisoned, the creature can’t take Reactions.</p>");
  assert.deepEqual(fetid.map(effect => effect.conditionId ?? effect.ruleElements.map(rule => rule.predicate)),
    ["poisoned", [{hasCondition: "poisoned"}]]);
});

test("a repeated save whose failure deals damage (repeatDamage), and Disadvantage on checks and attacks from its words", () => {
  const spell = (id, name, text, {level=4, rules="2024", activities, effects=[]}) => convertItem({_id: id, name, type: "spell", effects,
    system: {source: {...SRD, rules}, level, preparation: {mode: "prepared"}, properties: ["concentration"], activation: {type: "action"},
      range: {value: "120", units: "ft"}, duration: {value: "1", units: "minute"}, target: {affects: {type: "creature", count: "1"}, template: {}},
      description: {value: text}, activities}}, {licensed: () => true});
  const saveActivity = (parts, data={}) => activity("save", {save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}},
    damage: {onSave: "half", parts: parts.map(([number, type]) => ({number, denomination: 10, bonus: "", types: [type],
      scaling: {mode: "whole", number: 1}}))}, ...data});
  // Its own words: the Disadvantage, and the repeated save its Action reads, so nothing of them is left by hand.
  const fears = {_id: "fearsManifested1", name: "Fears Manifested", changes: [], duration: {seconds: 60}, description: "<p>The target has "
    + "Disadvantage on ability checks and attack rolls for the duration.</p><p>For the duration, the target makes a [[/save ability=wis]] "
    + "saving throw at the end of each of its turns. On a failed save, it takes the Psychic damage again. On a successful save, the spell ends.</p>"};
  // 2024: "it takes the Psychic damage again", the Action's own component (its id kept, so the slot's dice reach it).
  const killerText = "<p>The target makes a Wisdom saving throw. On a failed save, the target takes "
    + "4d10 Psychic damage and has Disadvantage on ability checks and attack rolls for the duration. On a successful save, the target takes "
    + "half as much damage, and the spell ends.</p><p>For the duration, the target makes a [[/save ability=wis dc=@attributes.spell.dc]] saving "
    + "throw at the end of each of its turns. On a failed save, it takes the Psychic damage again. On a successful save, the spell ends.</p>";
  const killer = spell("testKiller000001", "Phantasmal Killer", killerText,
  {activities: {a: saveActivity([[4, "psychic"]], {effects: [{_id: "fearsManifested1", onSave: false}]})}, effects: [fears]});
  valid(killer.items[0]);
  const [manifested] = killer.items[0].system.definition.effects;
  assert.deepEqual([manifested.repeatSave, manifested.repeatDamage.map(component => [component.id, component.expression, component.saveOutcomePolicy])],
    ["turnEnd", [["damage-1", {type: "dice", number: 4, faces: 10}, undefined]]]);
  assert.deepEqual(manifested.ruleElements.map(rule => [rule.type, rule.data.domains, rule.data.mode]), [["RollMode", ["check", "attack"], "disadvantage"]]);
  assert.deepEqual(killer.notes, [], "no marker note, no by-hand note");
  // A sentence beyond the repeat the Action reads (whose own text has it) is still by hand.
  const more = spell("testKiller000001", "Phantasmal Killer", killerText,
    {activities: {a: saveActivity([[4, "psychic"]], {effects: [{_id: "fearsManifested1", onSave: false}]})},
      effects: [{...fears, description: `${fears.description}<p>It can't speak.</p>`}]});
  assert.deepEqual(more.notes, ['effect: "Fears Manifested" takes disadvantage from its words; anything else they say is by hand'],
    "what else its words say is still noted");
  assert.equal(killer.items[0].system.definition.configuration[0].effects[0].componentIds[0], "damage-1");

  // Weird: the inline damage roll is its dice; dnd5e's passive End of Turn Save is that repeat, not a passive ability.
  const weird = spell("testWeird0000001", "Weird", "<p>On a failed save, a target takes 10d10 Psychic damage and has the &amp;Reference[Frightened "
    + "apply=false] condition for the duration.</p><p>A Frightened target makes a Wisdom saving throw at the end of each of its turns. On a failed "
    + "save, it takes [[/damage 5d10 type=psychic]] damage. On a successful save, the spell ends on that target.</p>", {level: 9, activities: {
    a: saveActivity([[10, "psychic"]], {effects: [{_id: "weirdFrightened1"}]}),
    b: saveActivity([[5, "psychic"]], {_id: "actEndOfTurn0001", name: "End of Turn Save", activation: {type: "", override: true}})},
  effects: [{_id: "weirdFrightened1", name: "Frightening Terrors", statuses: ["frightened"], changes: [], duration: {seconds: 60}}]});
  const [frightened] = weird.items.find(item => item.type === "action").system.definition.effects;
  assert.deepEqual([frightened.conditionId, frightened.repeatSave, frightened.repeatDamage],
    ["frightened", "turnEnd", [{id: "repeat-damage-1", expression: {type: "dice", number: 5, faces: 10}, damageType: "psychic"}]]);
  assert.equal(weird.notes.some(note => /End of Turn Save/.test(note)), false, "its passive save is consumed");

  // 2014: "the target must succeed on a Wisdom saving throw or take 4d10 psychic damage. On a successful save, the spell ends."
  const old = spell("testOldKiller001", "Phantasmal Killer", "<p>The target must make a Wisdom saving throw. On a failed save, the target becomes "
    + "frightened for the duration. At the end of each of the target's turns before the spell ends, the target must succeed on a Wisdom saving "
    + "throw or take 4d10 psychic damage. On a successful save, the spell ends.</p>", {rules: "2014",
    activities: {a: saveActivity([[4, "psychic"]], {effects: [{_id: "fearsManifested1", onSave: false}]})}, effects: [fears]});
  const [oldFears] = old.items[0].system.definition.effects;
  assert.deepEqual([oldFears.repeatSave, oldFears.repeatDamage.map(component => component.id)], ["turnEnd", ["damage-1"]]);

  // Disadvantage that names whose or which rolls is not this rule; plain Disadvantage on attack rolls is.
  const marked = sentence => spell("testMarkSpell001", "Test Mark", `<p>On a failed save, the target ${sentence}.</p>`, {level: 1,
    activities: {a: saveActivity([], {effects: [{_id: "testMarker000001", onSave: false}]})},
    effects: [{_id: "testMarker000001", name: "Test Mark", changes: [], duration: {seconds: 60}}]});
  const against = marked("has Disadvantage on attack rolls against you for the duration");
  // "against you": only its attacks on the Action's user, the effect's source (effectTextRules), not all its attacks.
  assert.deepEqual(against.items[0].system.definition.effects[0].ruleElements.map(rule => [rule.data, rule.predicate]),
    [[{domains: ["attack"], mode: "disadvantage"}, {equals: {path: "attack.fromTarget.test-mark", value: true}}]]);
  assert.ok(against.notes.includes('effect: "Test Mark" takes source-disadvantage, test-mark from its words; anything else they say is by hand'));
  assert.deepEqual(marked("has Disadvantage on attack rolls that rely on sight").items[0].system.definition.effects[0].ruleElements, []);
  assert.deepEqual(marked("has Disadvantage on attack rolls if it can see you").items[0].system.definition.effects[0].ruleElements, []);
  assert.deepEqual(marked("has Disadvantage on attack rolls and saving throws for the duration").items[0].system.definition.effects[0]
    .ruleElements[0].data.domains, ["attack", "save"]);
});

test("an effect's words: Advantage or Disadvantage on named rolls, the next attack roll, the turn it lasts to, a Long Rest", () => {
  // An effect of a save spell with these words (no description: its failed save's), and its effect notes.
  const told = (description, {text = "<p>On a failed save, the target is hindered.</p>", changes = []} = {}) => {
    const item = convertItem({_id: "testRollWords001", name: "Test Words", type: "spell", effects: [{_id: "testRollEffect01", name: "Test Words",
      changes, duration: {seconds: 60}, description}], system: {source: SRD, level: 1, preparation: {mode: "prepared"},
      activation: {type: "action"}, range: {value: "60", units: "ft"}, duration: {value: "1", units: "minute"},
      target: {affects: {type: "creature", count: "1"}, template: {}}, description: {value: text},
      activities: {a: activity("save", {save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}}, damage: {parts: []},
        effects: [{_id: "testRollEffect01", onSave: false}]})}}}, {licensed: () => true});
    const [effect] = item.items[0].system.definition.effects;
    return {effect, item, rolls: effect.ruleElements.map(rule => [rule.id, rule.data.domains, rule.data.mode]),
      notes: item.notes.filter(note => note.startsWith("effect: "))};
  };
  const words = 'effect: "Test Words" takes advantage from its words; anything else they say is by hand';
  // Named abilities and skills; a bare ability takes the next one's noun; dnd5e's enrichers are the ability's name.
  const athlete = told("<p>For the next 10 minutes, you have advantage on Strength (Athletics) and Dexterity (Acrobatics) checks; you can "
    + "carry twice as much weight as normal.</p>");
  assert.deepEqual([athlete.rolls, athlete.notes], [[["advantage", ["check.athletics", "check.acrobatics"], "advantage"]], [words]]);
  // "You and the chosen creatures" (Watcher's Will, Q66): the same effect on its user too, who spends no target on itself.
  const watcher = told("<p>For 1 minute, you and the chosen creatures have advantage on Intelligence, Wisdom, and Charisma saving throws.</p>");
  assert.deepEqual([watcher.rolls, watcher.notes], [[["advantage", ["save.intellect", "save.wits", "save.presence"], "advantage"]], []]);
  const [onTarget, onUser] = watcher.item.items[0].system.definition.effects;
  assert.deepEqual([onTarget.appliesTo, onUser.id, onUser.appliesTo, onUser.saveOutcomePolicy, onUser.ruleElements, onUser.duration],
    [undefined, "effect-2", "source", undefined, onTarget.ruleElements, onTarget.duration], "its user's copy, whatever the target's save");
  assert.equal(watcher.item.items[0].system.definition.targeting.count, 1, "no target spent on its user");
  assert.equal(validateActionDefinition(watcher.item.items[0].system.definition).ok, true);
  const chosen = told("<p>For 1 minute, the chosen creatures have advantage on Wisdom saving throws.</p>");
  assert.equal(chosen.item.items[0].system.definition.effects.length, 1, "only its targets: no copy");
  assert.deepEqual(told("<p>You have advantage on [[/check ability=str]] checks and [[/save ability=str]] saving throws.</p>").rolls,
    [["advantage", ["check.might", "save.might"], "advantage"]]);
  assert.deepEqual(told("<p>You are blessed with an otherworldly presence, gaining advantage on all Charisma checks.</p>").rolls,
    [["advantage", ["check.presence"], "advantage"]]);
  // Until the end of its own next turn, read whole: nothing of it is by hand.
  const swarm = told("<p>The target has Disadvantage on attack rolls and ability checks until the end of its next turn.</p>");
  assert.deepEqual([swarm.rolls, swarm.effect.duration, swarm.effect.endsWhen, swarm.notes],
    [[["disadvantage", ["attack", "check"], "disadvantage"]], {value: 1, units: "rounds", expiry: "targetTurnEnd"}, undefined, []]);
  // The next attack roll, to its source's next turn, ends on that attack.
  for ( const owner of ["the attacking creaturer’s", "the [[lookup @name lowercase]]'s'"] ) {
    const sap = told(`<p>The target has Disadvantage on its next attack roll before the start of ${owner} next turn.</p>`);
    assert.deepEqual([sap.rolls, sap.effect.duration, sap.effect.endsWhen, sap.notes], [[["next-attack", ["attack"], "disadvantage"]],
      {value: 1, units: "rounds", expiry: "sourceTurnStart"}, "attacks", []], owner);
  }
  // From the failed save's words, which end at "On a successful save" (a coin's other face after it is its own activity
  // in dnd5e's data). The damage before it is the Action's own only when it rolls damage, which this one does not, so
  // that stays by hand (read-turnrel's damage-first case is in dnd5e-converter-turn-relative-reads).
  const coin = told("", {text: "<p>On a failed save, the target takes 2d4 Psychic damage and has Disadvantage on the next attack roll it "
    + "makes before the end of its next turn. On a successful save, the target takes half as much damage only. Tails. You take 1d4 Psychic "
    + "damage.</p>"});
  const nextWords = 'effect: "Test Words" takes next-attack from its words; anything else they say is by hand';
  assert.deepEqual([coin.rolls, coin.effect.duration, coin.effect.endsWhen, coin.notes], [[["next-attack", ["attack"], "disadvantage"]],
    {value: 1, units: "rounds", expiry: "targetTurnEnd"}, "attacks", [nextWords]]);
  // What else the failure itself says is still noted by hand.
  assert.deepEqual(told("", {text: "<p>On a failed save, the target has Disadvantage on the next attack roll it makes before the end of its "
    + "next turn. It glows faintly.</p>"}).notes, [nextWords]);
  // A failed save's other sentences count toward the note (Mind Whip's choice of a move, an action or a bonus action).
  assert.deepEqual(told("", {text: "<p>On a failed save, the target can't take Reactions until the end of its next turn. Moreover, on its next "
    + "turn, it must choose whether it gets a move, an action, or a bonus action.</p>"}).notes,
  ['effect: "Test Words" takes no-reaction from its words; anything else they say is by hand']);
  // In a failed save's words "you" is the Action's user, not the target.
  assert.deepEqual(told("", {text: "<p>On a failed save, the target takes 2d6 Psychic damage, and you have Advantage on your next attack "
    + "roll.</p>"}).rolls, []);
  // "the creature's next turn" is its own.
  assert.deepEqual(told("<p>The creature has Disadvantage on attack rolls until the end of the creature's next turn.</p>").effect.duration,
    {value: 1, units: "rounds", expiry: "targetTurnEnd"});
  // Sentences of one mode and time are one rule; one timed otherwise than the first is left by hand, never cut or stretched.
  const both = told("<p>The target has Disadvantage on attack rolls. The target has Disadvantage on Wisdom saving throws.</p>");
  assert.deepEqual([both.rolls, both.notes], [[["disadvantage", ["attack", "save.wits"], "disadvantage"]], []]);
  const timed = told("<p>The target has Disadvantage on attack rolls until the end of its next turn. It has Advantage on Dexterity saving "
    + "throws.</p>");
  assert.deepEqual([timed.rolls, timed.effect.duration, timed.notes], [[["disadvantage", ["attack"], "disadvantage"]],
    {value: 1, units: "rounds", expiry: "targetTurnEnd"}, ['effect: "Test Words" takes disadvantage from its words; anything else they say is by hand']]);
  // Beside another rule its words give, a list keeps the effect's own time or is left by hand.
  const reacts = told("<p>The target can't take Reactions. It has Disadvantage on attack rolls until the end of its next turn.</p>");
  assert.deepEqual([reacts.rolls.map(([rule]) => rule), reacts.effect.duration?.expiry, reacts.notes],
    [["no-reaction"], undefined, ['effect: "Test Words" takes no-reaction from its words; anything else they say is by hand']]);
  // The next attack roll beside another rule its words give is left by hand: it would end that one on the attack too.
  for ( const [first, id] of [["The target has Disadvantage on ability checks for the duration.", "disadvantage"],
    ["The target can't take Reactions for the duration.", "no-reaction"]] ) {
    const beside = told(`<p>${first} It also has Disadvantage on its next attack roll.</p>`);
    assert.deepEqual([beside.rolls.map(([rule]) => rule), beside.effect.endsWhen, beside.notes],
      [[id], undefined, [`effect: "Test Words" takes ${id} from its words; anything else they say is by hand`]], first);
  }
  // This turn only.
  assert.deepEqual(told("<p>You have Advantage on the next attack roll you make this turn.</p>").effect.duration,
    {value: 0, units: "turns", expiry: "turnEnd"});
  // Until its bearer's Long Rest, beside a rule read; used again, the giver's earlier one ends (Q64), so nothing is by hand.
  // Not alone (Bastion of Law's ward).
  const blessed = told("<p>You have Advantage on Dexterity (Stealth) checks. This blessing lasts until the caster finishes a Long Rest or they "
    + "use this feature again.</p>");
  assert.deepEqual([blessed.rolls, blessed.effect.restsLeft, blessed.effect.replacesEarlier, blessed.effect.duration, blessed.notes],
    [[["advantage", ["check.stealth"], "advantage"]], 1, true, undefined, []]);
  assert.equal(validateActionDefinition(blessed.item.items[0].system.definition).ok, true);
  // A Long Rest alone replaces nothing, and its sentence stays by hand.
  const rested = told("<p>You have Advantage on Dexterity (Stealth) checks. This blessing lasts until the caster finishes a Long Rest.</p>");
  assert.deepEqual([rested.effect.restsLeft, rested.effect.replacesEarlier, rested.notes], [1, undefined, [words]]);
  const ward = told("<p>The ward absorbs the damage. It lasts until you finish a Long Rest.</p>");
  assert.deepEqual([ward.rolls, ward.effect.restsLeft, ward.notes], [[], undefined, ['effect: "Test Words" marks its creature only; its rules are by hand']]);

  // Not someone else's rolls, nor whose or which, nor a turn it cannot time, nor an unknown roll.
  for ( const sentence of ["Other creatures have Advantage on attack rolls.", "The target has Advantage on attack rolls against it.",
    "The target has Disadvantage on attack rolls until the start of Zealots next turn.", "You have Advantage on Death Saving Throws.",
    "The target has Advantage on the next attack roll made against it."] ) {
    assert.deepEqual(told(`<p>${sentence}</p>`).rolls, [], sentence);
  }
  // A next attack roll beside rules its changes give is not merged into them: it would end them on that attack.
  const slowed = told("<p>The target's Speed is reduced. It has Disadvantage on its next attack roll.</p>",
    {changes: [{key: "system.attributes.movement.walk", value: 0.5, type: "multiply"}]});
  assert.deepEqual([slowed.rolls.map(([id]) => id).includes("next-attack"), slowed.effect.endsWhen], [false, undefined]);
});

test("a save's effect whose words repeat an earlier effect's but for the next attack roll keeps it; one under \"Failure or Success:\" lands on either", () => {
  const save = (text, effects) => convertItem({_id: "testRollWords002", name: "Test Save", type: "feat", effects: effects.map(([name, description], index) => ({
    _id: `testRollEffect1${index}`, name, changes: [], duration: {seconds: 60}, description})), system: {source: SRD, description: {value: text},
    activities: {a: activity("save", {save: {ability: ["wis"], dc: {calculation: "", formula: "13"}}, damage: {parts: []},
      effects: effects.map((entry, index) => ({_id: `testRollEffect1${index}`, onSave: false}))})}}}, {licensed: () => true})
    .items[0].system.definition.effects;
  const [, second] = save("<p>Failure: The target is hindered.</p>", [["First", "<p>The target has Disadvantage on ability checks.</p>"],
    ["Second", "<p>The target has Disadvantage on ability checks. It has Disadvantage on its next attack roll.</p>"]]);
  assert.deepEqual([second?.ruleElements.map(rule => rule.id), second?.endsWhen], [["next-attack"], "attacks"]);
  const swarm = "<p>The target has Disadvantage on attack rolls and ability checks until the end of its next turn.</p>";
  const [either] = save(`<p>Failure: 1d6 damage. Success: Half damage. Failure or Success: ${swarm.slice(3)}`, [["Swarm", swarm]]);
  assert.equal(either.saveOutcomePolicy, undefined);
  // Not in a text of several saves, where the marker may be another's.
  const [failed] = save(`<p>1: Failure: 1d6 damage. Failure or Success: It burns. 2: ${swarm.slice(3, -4)} Failure: 1d6 damage.</p>`, [["Swarm", swarm]]);
  assert.equal(failed.saveOutcomePolicy, "failure");
});

test("an Action whose own effects replace dnd5e's (Steady Aim) leaves no notes of dnd5e's; one used at turn start keeps them", () => {
  const feature = (_id, identifier, change) => convertItem({_id, name: identifier, type: "feat", effects: [{_id: `${_id.slice(0, 12)}efct`,
    name: "Old Effect", changes: [change], duration: {turns: 1}}], system: {source: SRD, identifier, description: {value: "<p>It helps.</p>"},
    activities: {a: activity("utility", {activation: {type: "bonus", override: false}, effects: [{_id: `${_id.slice(0, 12)}efct`}]})}}},
  {licensed: () => true});
  const aim = feature("testSteadyAim001", "steady-aim", {key: "attributes.movement.walk", value: "0", type: "override"});
  assert.deepEqual([aim.items[0].system.definition.effects.map(effect => effect.name), aim.notes.filter(note => note.startsWith("effect: "))],
    [["Steady Aim", "Steady Aim (Speed 0)"], []]);
  const defense = feature("testSupDefense01", "superior-defense", {key: "system.attributes.encumbrance.multipliers.maximum", value: 2, type: "multiply"});
  assert.ok(defense.notes.some(note => note.startsWith('effect: "Old Effect"')), "its dnd5e effect is still its own");
});

test("an area whose size grows with the spell's level scales with its slot (Confusion)", () => {
  const [confusion] = convertItem({_id: "testConfusion001", name: "Confusion", type: "spell", effects: [], system: {source: SRD, level: 4,
    preparation: {mode: "prepared"}, properties: ["concentration"], activation: {type: "action"}, range: {value: "90", units: "ft"},
    target: {template: {type: "sphere", size: "@item.level * 5 - 10"}, affects: {type: "creature"}},
    activities: {a: activity("save", {save: {ability: ["wis"], dc: {calculation: "spellcasting"}}})}}}).items;
  assert.deepEqual(confusion.system.definition.area.size, {value: 10, unit: "ft"});
  assert.deepEqual(confusion.system.definition.configuration[0].effects.find(effect => effect.type === "scaleArea"),
    {type: "scaleArea", levelChoiceId: "spell-slot", baseLevel: 4, perLevel: 5});
  assert.equal(confusion.flags.wildpath.conversion.notes.some(note => /not supported/.test(note)), false);
});

test("what hitting a creature with a melee attack costs the attacker answers that hit at once (Corrosive Form)", () => {
  const [form] = convertItem({_id: "testCorrosive001", name: "Corrosive Form", type: "feat", effects: [], system: {source: SRD,
    description: {value: "<p>A creature that hits the pudding with a melee attack roll takes 4 (1d8) Acid damage.</p>"},
    activities: {a: activity("damage", {activation: {type: "", override: false}, damage: {parts: [{number: 1, denomination: 8,
      types: ["acid"], bonus: ""}]}})}}}).items;
  assert.equal(form.type, "action");
  assert.deepEqual([form.system.definition.costs, form.system.definition.damage[0].damageType], [{allOf: []}, "acid"]);
  assert.deepEqual(form.system.ruleElements[0].data, {kind: "reaction", event: "attack.hit",
    match: {phase: "interrupt", targetTokenId: "{self}", tagsAny: ["melee"]}, policy: "always"});
});

test("a 2014 utility whose text rolls what a melee hit on it costs is that retaliation, its other damage sentences riding it", () => {
  assertReads(retaliationDamageOf, {reads: [
    {name: "an enricher, its name a lookup", text: "Any creature that touches the [[lookup @name lowercase]] or hits it with a melee attack while "
      + "within 5 feet of it takes [[/damage 1d6 type=fire]] damage.", expected: {number: 1, denomination: 6, bonus: "", types: ["fire"]}},
    {name: "plain dice and 2014's ft.", text: "The wisp glows. A creature that hits the wisp with a melee attack while within 5 ft. of it takes "
      + "4 (1d8) Lightning damage.", expected: {number: 1, denomination: 8, bonus: "", types: ["lightning"]}},
    {name: "an enricher's type by position", text: "A creature that touches the spirit or hits it with a melee attack while within 5 feet of it "
      + "takes [[/damage 1d10 fire]] damage.", expected: {number: 1, denomination: 10, bonus: "", types: ["fire"]}}],
  misses: [
    {name: "no melee hit", text: "A creature that ends its turn within 5 feet of the wisp takes 4 (1d8) fire damage."},
    {name: "no damage type", text: "A creature that hits the wisp with a melee attack while within 5 feet of it takes 4 (1d8) extra damage."},
    {name: "a hit with no dice", text: "A creature that touches the wisp or hits it with a melee attack while within 5 feet of it takes fire damage."}]});

  const source = {license: "", rules: "2014", book: "A 2014 book"};
  const convert = (id, name, text) => convertItem({_id: id, name, type: "feat", effects: [], system: {source, description: {value: `<p>${text}</p>`},
    activities: {a: activity("utility", {activation: {type: "", override: false}})}}}, {licensed: () => true}).items;
  const reaction = {kind: "reaction", event: "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}", tagsAny: ["melee"]}, policy: "always"};
  const notes = item => item.flags.wildpath.conversion.notes;

  const [shell, ...extra] = convert("testHotShell0001", "Hot Shell", "Any creature that touches the [[lookup @name lowercase]] or hits it "
    + "with a melee attack while within 5 feet of it takes [[/damage 1d6 type=fire]] damage.");
  assert.equal(extra.length, 0);
  assert.deepEqual([shell.type, shell.system.definition.costs, shell.system.definition.damage[0].damageType],
    ["action", {allOf: []}, "fire"]);
  assert.deepEqual(shell.system.ruleElements.map(rule => rule.data), [reaction]);
  assert.equal(validateActionDefinition(normalizeActionDefinition(shell.system.definition)).ok, true);
  assert.deepEqual(notes(shell), [], "no passive note");

  const [skin] = convert("testCinderSkin01", "Cinder Skin", "At the start of each of the imp's turns, each creature within 10 feet of it takes "
    + "7 (2d6) fire damage, and loose paper near it smoulders. A creature that touches the imp or hits it with a melee attack while within 10 "
    + "feet of it takes 7 (2d6) fire damage.");
  const [hit, aura] = skin.system.ruleElements;
  assert.deepEqual(hit.data, reaction);
  assert.deepEqual([aura.data.event, aura.data.around, aura.data.action.damage[0].expression, aura.data.action.label],
    ["turn.started", {radius: 10, affects: "others"}, {type: "dice", number: 2, faces: 6}, "Cinder Skin"]);
  assert.notEqual(aura.data.action.id, skin.system.definition.id, "its own Action id");
  assert.equal(validateActionDefinition(normalizeActionDefinition(aura.data.action)).ok, true);
  assert.deepEqual(notes(skin), ['"Cinder Skin": what else a damage sentence of its says is by hand']);

  // Its carried area and occupancy are a feature's beside the Action: the runtime reads neither on an Action item.
  const [ember, trait, ...more] = convert("testEmberBody001", "Ember Body", "The wisp can slip through a crack 1 inch wide. A creature that "
    + "touches the wisp or hits it with a melee attack while within 5 ft. of it takes 4 (1d8) fire damage. The wisp can enter a hostile "
    + "creature's space and stop there. The first time it enters a creature's space on a turn, that creature takes 4 (1d8) fire damage and "
    + "starts smouldering.");
  assert.equal(more.length, 0);
  assert.equal(ember.system.definition.damage[0].expression.faces, 8);
  assert.deepEqual(ember.system.ruleElements.map(rule => rule.data), [reaction]);
  assert.deepEqual([trait.type, trait.name, trait.system.ruleElements.map(rule => rule.type)], ["feature", "Ember Body", ["Modifier", "CarriedArea"]]);
  assert.notEqual(trait._id, ember._id);
  const [occupancy, area] = trait.system.ruleElements;
  assert.deepEqual([area.data.area.persistence.includesSpace, area.data.area.persistence.triggers[0].mover,
    area.data.area.persistence.triggers[0].action.damage[0].damageType], [true, "anchor", "fire"]);
  assert.deepEqual(occupancy.data.domains, ["occupancy.enter.hostile"], "2014's hostile creature's space");
  // The crack it slips through is no part: noted, as is the smouldering.
  assert.deepEqual(notes(ember), ['"Ember Body": what else its text says is by hand', '"Ember Body": what else a damage sentence of its says is by hand']);

  // A turn aura with a save is not read as damage without one.
  const [saved, ...savedMore] = convert("testSavedAura001", "Saved Aura", "A creature that touches the imp or hits it with a melee attack "
    + "while within 5 feet of it takes 3 (1d6) fire damage. At the start of each of the imp's turns, each creature within 10 feet of it must "
    + "succeed on a DC 12 Constitution saving throw or take 7 (2d6) fire damage.");
  assert.equal(savedMore.length, 0);
  assert.deepEqual(saved.system.ruleElements.map(rule => rule.data), [reaction]);
  assert.deepEqual(notes(saved), ['"Saved Aura": a damage its text gives beside its retaliation is by hand']);

  // Without a melee hit sentence it stays a passive utility.
  const [aura2014] = convert("testCinderOnly01", "Cinder Aura", "At the start of each of the imp's turns, each creature within 10 feet of it "
    + "takes 7 (2d6) fire damage.");
  assert.equal(aura2014.type, "feature");
  assert.equal(notes(aura2014).some(note => /passive or triggered/u.test(note)), true);
});

// Synthetic spells in dnd5e 6.x's shape whose effect answers a melee hit on its creature (carriedRetaliation).
const carrier = ({id, name, level=4, text, activities, effects=[], properties=["vocal"], duration={value: "10", units: "minute"}}) => ({_id: id,
  name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects, system: {source: SRD, identifier: name.toLowerCase().replace(/ /g, "-"),
    level, preparation: {mode: "prepared"}, properties, activation: {type: "action"}, duration, range: {units: "self"},
    target: {affects: {}, template: {}}, description: {value: text}, activities}});
const shieldEffect = (id, name, resists) => ({_id: id, name, transfer: false, statuses: [], duration: {value: 600, units: "seconds"},
  system: {changes: [{key: "system.traits.dr.value", value: resists, type: "add"}]}});
const retaliationOf = effect => effect.ruleElements.find(rule => rule.id === "retaliation")?.data;

test("an effect answers a melee hit within 5 feet with the damage its text rolls for it (Fire Shield, no activity)", () => {
  const [spell] = convertItem(carrier({id: "testFireShield01", name: "Fire Shield", effects: [shieldEffect("w", "Warm Shield", "cold"),
    shieldEffect("c", "Chill Shield", "fire")], text: "<p>In addition, whenever a creature within 5 feet of you hits you with a melee attack "
      + "roll, the shield erupts with flame. The attacker takes [[/damage 2d8 type=fire]] damage from a warm shield or [[/damage 2d8 type=cold]] "
      + "damage from a chill shield.</p>", activities: {a: activity("utility", {range: {units: "self", override: false},
      target: {affects: {}, template: {}, override: false}, effects: [{_id: "w"}, {_id: "c"}]})}})).items;
  const [warm, chill] = spell.system.definition.effects.map(retaliationOf);
  assert.deepEqual([warm.event, warm.match, warm.policy, warm.triggerPredicate], ["attack.hit",
    {phase: "interrupt", targetTokenId: "{self}", tagsAny: ["melee"]}, "always", {atMost: {path: "toSource.{self}.distance", value: 5}}]);
  assert.deepEqual([warm.action.damage[0].expression, warm.action.damage[0].damageType, chill.action.damage[0].damageType],
    [{type: "dice", number: 2, faces: 8}, "fire", "cold"], "each shield's own type, by its name");
  assert.deepEqual([warm.action.costs, warm.action.targeting, warm.action.tags], [{allOf: []}, {type: "single", required: true, count: 1},
    ["magical"]], "free, on the attacker; magical, but no spell to counter");
  assert.equal(validateActionDefinition(warm.action).ok, true, JSON.stringify(validateActionDefinition(warm.action).errors));
});

test("a self spell's passive damage rides an effect for its duration, growing with the slot chosen (Armor of Agathys)", () => {
  const [cast] = convertItem(carrier({id: "testAgathys00001", name: "Armor of Agathys", level: 1, duration: {value: "1", units: "hour"},
    text: "<p>You gain 5 Temporary Hit Points. If a creature hits you with a melee attack roll before the spell ends, the creature takes 5 Cold "
      + "damage. The spell ends early if you have no Temporary Hit Points.</p>", activities: {
      a: activity("heal", {name: "Cast", range: {units: "self", override: false}, target: {affects: {}, template: {}, override: false},
        healing: {bonus: "5", types: ["temphp"], scaling: {mode: "whole", formula: "5"}}}),
      b: activity("damage", {_id: "actfrost", name: "Frost Damage", sort: 1, activation: {type: "", override: true,
        condition: "when a creature hits you with a melee attack"}, damage: {parts: [{number: null, denomination: "", bonus: "5", types: ["cold"],
        scaling: {mode: "whole", formula: "5"}}]}})}})).items;
  const [effect] = cast.system.definition.effects;
  assert.deepEqual([effect.name, effect.duration], ["Armor of Agathys", {value: 1, units: "hours"}]);
  const {action, triggerPredicate} = retaliationOf(effect);
  assert.equal(triggerPredicate, undefined, "any melee hit");
  assert.deepEqual([action.damage[0].expression.key, action.damage[0].expression.rows[1], action.damage[0].expression.rows[3],
    action.damage[0].expression.default], [{type: "constant", value: "{{spell-slot}}"}, 5, 15, {type: "constant", value: 5}]);
  assert.deepEqual(cast.system.definition.configuration.find(choice => choice.id === "spell-slot").effects.at(-1), {type: "bindChoice"});
  assert.deepEqual(cast.flags.wildpath.conversion.notes, ["\"Armor of Agathys\": ending early when its Temporary Hit Points are gone is by hand"],
    "its Frost Damage is its effect's now; the early end is by hand");
  assert.equal(cast.system.ruleElements.length, 0, "no Action of its own answering hits without the spell");
  const resolved = resolveActionConfiguration({definition: cast.system.definition, actorSystem: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}},
    pools: [{id: "spell-slot.3", value: 1, max: 1}]}, choices: {"spell-slot": {resourceId: "spell-slot.3"}}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const bound = retaliationOf(resolved.configuration.effectiveDefinition.effects[0]).action.damage[0].expression;
  assert.deepEqual(valueExpressions.selectTableRows(bound), {type: "constant", value: 15}, "a 3rd-level slot: 15 Cold damage");
  assert.deepEqual(valueExpressions.selectTableRows(action.damage[0].expression), {type: "constant", value: 5}, "no slot bound: its base");
});

test("damage at the start of each turn an effect carries grows with the slot chosen (Ensnaring Strike)", () => {
  const piercing = {number: 1, denomination: "6", bonus: "", types: ["piercing"], custom: {enabled: false, formula: ""},
    scaling: {mode: "whole", number: 1, formula: ""}};
  const [snare] = convertItem({_id: "testSnareGrows01", name: "Snare Grows", type: "spell", img: "spell.webp",
    effects: [{_id: "ensnared", name: "Ensnared", transfer: false, statuses: ["restrained"], duration: {value: 60, units: "seconds"}}],
    system: {source: SRD, level: 1, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"], activation: {type: "bonus"},
      duration: {value: "1", units: "minute"}, range: {units: "self"}, target: {affects: {}, template: {}},
      description: {value: "<p>On a failed save, the target has the Restrained condition until the spell ends. While Restrained, the target "
        + "takes 1d6 Piercing damage at the start of each of its turns.</p>"},
      activities: {a: activity("save", {save: {ability: "str", dc: {calculation: "spellcasting", formula: ""}}, effects: [{_id: "ensnared"}],
        damage: {onSave: "half", parts: [piercing]}}),
      b: activity("damage", {_id: "actturn", name: "Start of Turn Damage", sort: 1, activation: {type: "", override: true, condition: ""},
        damage: {parts: [piercing]}})}}}).items;
  const definition = snare.system.definition;
  const turn = definition.effects.find(effect => effect.slug === "snare-grows-turn-damage").ruleElements[0].data.action.damage[0];
  assert.deepEqual([turn.expression.key, turn.expression.rows[1], turn.expression.rows[3], turn.expression.default],
    [{type: "constant", value: "{{spell-slot}}"}, {type: "dice", number: 1, faces: 6}, {type: "dice", number: 3, faces: 6},
      {type: "dice", number: 1, faces: 6}]);
  assert.deepEqual(definition.configuration.find(choice => choice.id === "spell-slot").effects.at(-1), {type: "bindChoice"});
  assert.equal(snare.flags.wildpath.conversion.notes.some(note => /doesn't grow with a higher spell slot/u.test(note)), false);
  const resolved = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}},
    pools: [{id: "spell-slot.3", value: 1, max: 1}]}, choices: {"spell-slot": {resourceId: "spell-slot.3"}}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const bound = resolved.configuration.effectiveDefinition.effects.find(effect => effect.slug === "snare-grows-turn-damage")
    .ruleElements[0].data.action.damage[0].expression;
  assert.deepEqual(valueExpressions.selectTableRows(bound), {type: "dice", number: 3, faces: 6}, "a 3rd-level slot: 3d6 each turn");
});

test("an affected creature's effect has a Fiend or Undead hitting it save at its caster's DC, and attacks on it Disadvantage (Holy Aura)", () => {
  const [aura] = convertItem(carrier({id: "testHolyAura0001", name: "Holy Aura", level: 8, properties: ["vocal", "concentration"],
    duration: {value: "1", units: "minute"}, effects: [{_id: "h", name: "Holy Protection", transfer: false, statuses: [],
      duration: {value: 60, units: "seconds"}, system: {changes: [{key: "system.abilities.str.save.roll.mode", value: 1, type: "add"}]}},
    {_id: "b", name: "Blinded", transfer: false, statuses: ["blinded"], duration: {value: null, units: "seconds"}}],
    text: "<p>While in the aura, creatures of your choice have Advantage on all saving throws, and other creatures have Disadvantage on attack "
      + "rolls against them. In addition, when a Fiend or an Undead hits an affected creature with a melee attack roll, the attacker must "
      + "succeed on a Constitution saving throw or have the &amp;Reference[Blinded apply=false] condition until the end of its next turn.</p>",
    activities: {a: activity("utility", {range: {units: "self", override: false}, target: {template: {type: "radius", size: "30"}, affects: {},
      override: false}, effects: [{_id: "h"}]}), b: activity("save", {_id: "actsave", name: "Fiend/Undead Save", sort: 1,
      activation: {type: "", override: true}, duration: {units: "round", value: "1", override: true}, effects: [{_id: "b"}],
      save: {ability: ["con"], dc: {calculation: "spellcasting", formula: ""}}, damage: {parts: [], onSave: "half"}})}})).items;
  const [effect] = aura.system.definition.effects;
  assert.ok(effect.ruleElements.some(rule => (rule.type === "RollMode") && (rule.data.domains[0] === "attacked")
    && (rule.data.mode === "disadvantage")), "other creatures' attacks on it");
  const {triggerPredicate, action} = retaliationOf(effect);
  assert.deepEqual(triggerPredicate, {oneOf: {path: "sourceType", values: ["fiend", "undead"]}});
  assert.deepEqual([action.save.ability, action.save.dc.fromSource], ["fortitude", true], "its caster's spell save DC");
  assert.deepEqual(action.effects, [{id: "effect-1", type: "condition", conditionId: "blinded", saveOutcomePolicy: "failure",
    duration: {value: 1, units: "rounds", expiry: "targetTurnEnd"}}], "Blinded to the end of its next turn, on no one's concentration");
  assert.equal(aura.flags.wildpath.conversion.notes.some(note => /passive or triggered/.test(note)), false);
});

test("Disadvantage on attack rolls against creatures other than you: the effect's slug, a RollMode lifted against its source", () => {
  const told = (name, text, extra={}) => ({_id: name.slice(0, 1).toLowerCase(), name, transfer: false, statuses: [], description: `<p>${text}</p>`,
    duration: {value: 60, units: "seconds"}, system: {changes: []}, ...extra});
  // A save spell (Compelled Duel): its 60 seconds and its caster's concentration stay.
  const [duel] = convertItem(carrier({id: "testDuel00000001", name: "Test Duel", level: 1, properties: ["vocal", "concentration"],
    duration: {value: "1", units: "minute"}, text: "<p>On a failed save, the target has Disadvantage on attack rolls against creatures "
      + "other than you.</p>", effects: [told("Compelled", "The target has Disadvantage on attack rolls against creatures other than you, "
      + "and it can’t willingly move to a space that is more than 30 feet away from you.")], activities: {a: activity("save", {
      effects: [{_id: "c"}], save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}}, damage: {parts: [], onSave: "half"}})}})).items;
  // A hit's save (Goading Attack), its effect marked transfer as dnd5e marks Goaded.
  const sentence = "The target must succeed on a Wisdom saving throw or have Disadvantage on attack rolls against targets other than you "
    + "until the end of your next turn.";
  const goad = convertItem({_id: "testGoad00000001", name: "Test Goad", type: "feat", img: "icons/svg/sword.svg",
    effects: [told("Goaded", "The target has Disadvantage on attack rolls against targets other than you until the end of your next turn.",
      {transfer: true, duration: {value: 1, units: "turns", expiry: "turnStart"}})],
    system: {source: SRD, identifier: "test-goad", type: {value: "class", subtype: "maneuver"}, uses: {max: "", recovery: []},
      description: {value: `<p>When you hit a creature with an attack roll, you can goad it. ${sentence}</p>`},
      activities: {a: activity("save", {activation: {type: "", override: false, condition: "When you hit a creature with an attack roll"},
        effects: [{_id: "g"}], save: {ability: ["wis"], dc: {calculation: "", formula: "8 + @prof"}}, damage: {parts: [], onSave: "full"}})}}});
  // A weapon's hit (Thunder Gauntlets), its dnd5e duration in the older `{rounds}` shape.
  const [gauntlet] = convertItem({...weapon, _id: "testGauntlet0001", name: "Test Gauntlet", effects: [told("Thunder Gauntlets: Disadvantage",
    "A creature hit by the gauntlet has disadvantage on attack rolls against targets other than you until the start of your next turn.",
    {duration: {rounds: 1}})], system: {...weapon.system, activities: {a: {...weapon.system.activities.a, effects: [{_id: "t"}]}}}}).items
    .filter(item => item.type === "action");
  const found = [[duel, "compelled"], [goad.items[0], "goaded"], [gauntlet, "thunder-gauntlets-disadvantage"]].map(([item, slug]) => {
    const effect = item.system.definition.effects.find(entry => entry.type === "effect");
    assert.equal(effect.slug, slug, item.name);
    const rule = effect.ruleElements.find(entry => entry.id === "others-disadvantage");
    assert.deepEqual([rule.type, rule.data], ["RollMode", {domains: ["attack"], mode: "disadvantage"}], item.name);
    assert.deepEqual([evaluatePredicate(rule.predicate, {attack: {fromTarget: {[slug]: true}}}).ok,
      evaluatePredicate(rule.predicate, {attack: {fromTarget: {}}}).ok], [false, true], `${item.name}: none against its source, else Disadvantage`);
    assert.equal(validateActionDefinition(item.system.definition).ok, true, JSON.stringify(validateActionDefinition(item.system.definition).errors));
    return effect;
  });
  assert.deepEqual(found.map(effect => effect.duration), [{value: 60, units: "seconds"}, {value: 1, units: "rounds", expiry: "sourceTurnEnd"},
    {value: 1, units: "rounds", expiry: "sourceTurnStart"}], "the duel's minute; to the end or start of the source's next turn");
  assert.equal(found[0].concentration, true);
  assert.equal(goad.notes.some(note => note.startsWith("text:")), false, "the applied effect's sentence is no passive rule left by hand");
});

test("Disadvantage against creatures other than you stays by hand when no effect reads it, or when it spares others too", () => {
  const passive = (id, name, text, description="") => convertItem({_id: id, name, type: "feat", img: "icons/svg/sword.svg",
    effects: [{_id: "p", name, transfer: true, statuses: [], description, system: {changes: []}}],
    system: {source: SRD, identifier: name.toLowerCase().replace(/ /gu, "-"), type: {value: "class", subtype: ""}, uses: {max: "", recovery: []},
      description: {value: `<p>${text}</p>`}, activities: {}}});
  // An empty passive effect with no words of its own: nothing takes the rule.
  const bare = passive("testBareTaunt001", "Bare Taunt", "Creatures within 5 feet of you have Disadvantage on attack rolls against creatures other than you.");
  // "or another Barbarian" (Power of the Wilds' Lion): one slug cannot spare the others.
  const lion = "Your enemies within 5 feet of you have Disadvantage on attack rolls against targets other than you or another Barbarian who has this option active.";
  const roar = passive("testLionRoar0001", "Lion Roar", lion, `<p>${lion}</p>`);
  for ( const converted of [bare, roar] ) {
    assert.equal(converted.notes.some(note => note.startsWith("text:")), true, JSON.stringify(converted.notes));
    assert.equal(converted.items.some(item => JSON.stringify(item).includes("others-disadvantage")), false);
  }
});

test("a passive aura of Advantage is an Aura of RollModes on its allies (Aura of Authority)", () => {
  const [warlord] = convertItem({_id: "testAuthority001", name: "Aura of Authority", type: "feat", effects: [], system: {source: SRD,
    description: {value: "<p>While in a [[lookup @target.template.size activity=x]]-foot Emanation originating from the [[lookup @name "
      + "lowercase]]{monster}, the [[lookup @name lowercase]]{monster} and its allies have Advantage on attack rolls and saving throws, "
      + "provided the [[lookup @name lowercase]]{monster} doesn't have the Incapacitated condition.</p>"},
    activities: {a: activity("utility", {activation: {type: "special", override: false}, target: {template: {type: "radius", size: "10"},
      affects: {}, override: false}})}}}).items;
  const [aura] = warlord.system.ruleElements;
  assert.deepEqual([aura.type, aura.data.radius, aura.data.affects, aura.predicate, aura.data.ruleElements[0].data],
    ["Aura", 10, "allies", {missingCondition: "incapacitated"}, {domains: ["attack", "save"], mode: "advantage"}]);
  assert.equal(warlord.flags.wildpath.conversion.notes.some(note => /passive or triggered/.test(note)), false);
});

test("an empty effect known by its name gets its 2024 rules (Barkskin, a Morningstar's next attack, See Invisibility)", () => {
  // dnd5e's own changes for them do not convert (Barkskin's `system.attributes.ac.min`).
  const spell = (id, identifier, effect) => ({_id: id, name: effect, type: "spell", img: "systems/dnd5e/icons/spell.webp",
    effects: [{_id: "named", name: effect, transfer: false, statuses: [], duration: {value: 1, units: "hours"},
      system: {changes: [{key: "system.attributes.ac.min", value: 17, type: "upgrade"}]}}],
    system: {source: SRD, identifier, level: 2, preparation: {mode: "prepared"}, properties: ["vocal"], activation: {type: "action"},
      range: {units: "touch"}, target: {affects: {type: "creature", count: 1}, template: {}},
      activities: {a: activity("utility", {effects: [{_id: "named"}]})}}});
  const rulesOf = (id, identifier, effect) => {
    const [item] = convertItem(spell(id, identifier, effect)).items;
    assert.equal(item.flags.wildpath.conversion.notes.some(note => /marks its creature|not converted/.test(note)), false, effect);
    return item.system.definition.effects[0];
  };
  assert.deepEqual(rulesOf("testBarkskin0001", "barkskin", "Bark-like Skin").ruleElements[0].data, {value: 17, minimum: true});
  const next = rulesOf("testNextAttack01", "morningstar", "Next Attack: Disadv.");
  assert.deepEqual([next.endsWhen, next.ruleElements[0].data], ["attacks", {domains: ["attack"], mode: "disadvantage"}]);
  assert.deepEqual(rulesOf("testSeeInvisib01", "see-invisibility", "See Invisibility").ruleElements[0].data,
    {sense: "seeInvisibility", range: 5280});
  const protectedRules = rulesOf("testProtection01", "protection-from-evil-and-good", "Protected").ruleElements;
  assert.deepEqual(protectedRules[0].predicate.oneOf.path, "attack.attackerType");
  // "can't ... gain the Charmed or Frightened conditions from them" (gap-analysis fw-area-wards): refused, not suppressOnly.
  const charmWard = protectedRules.find(rule => rule.type === "ConditionImmunity");
  assert.deepEqual([charmWard.data.conditions, charmWard.data.from.oneOf.values, charmWard.data.suppressOnly],
    [["charmed", "frightened"], ["aberration", "celestial", "elemental", "fey", "fiend", "undead"], undefined]);
  assert.deepEqual(rulesOf("testChillTouch01", "chill-touch", "Blocked Healing").ruleElements[0].data, {resources: ["healing"], maximum: 0});
  const aim = rulesOf("testAimAdvantag1", "aim", "Aiming: Attack Advantage");
  assert.deepEqual([aim.endsWhen, aim.ruleElements[0].data.mode], ["attacks", "advantage"]);
  assert.deepEqual(rulesOf("testClouded00001", "cloud-of-insects", "Clouded").ruleElements[0].data, {domains: ["concentration"], mode: "disadvantage"});
  assert.deepEqual(rulesOf("testNoReactions1", "arms-of-hadar", "No Reactions").ruleElements[0].data, {resources: ["reaction"], maximum: 0});
  assert.equal(rulesOf("testWhipped00001", "bone-whip", "Whipped: No Opportunity Attacks").slug, "no-opportunity-attacks");
  assert.equal(rulesOf("testNoOpportun01", "bone-whip", "No Opportunity Attacks").slug, "no-opportunity-attacks");
  assert.deepEqual(rulesOf("testIntSaveDis01", "psychic-ooze", "Save Disadvantage: Intelligence").ruleElements[0].data,
    {domains: ["save.intellect"], mode: "disadvantage"});
  const regenerating = rulesOf("testRegenerate01", "regenerate", "Regenerating").ruleElements[0].data;
  assert.deepEqual([regenerating.event, regenerating.action.healing[0].expression], ["turn.started", {type: "constant", value: 1}]);
  assert.deepEqual(rulesOf("testClimber00001", "potion-of-climbing", "Climber").ruleElements[0].data,
    {mode: "climb", distance: {type: "context", path: "actorSystem.resources.movement.max"}});
  assert.equal(rulesOf("testFlyer0000001", "potion-of-flying", "Flyer").ruleElements[0].data.hover, true);
  assert.deepEqual(rulesOf("testBroomHigh001", "broom-of-flying", "Riding Broom (High Weight)").ruleElements[0].data,
    {mode: "fly", distance: 30, hover: true});
  const broom = spell("testBroomLow0001", "broom-of-flying", "Riding Broom (Low Weight)");
  broom.effects[0].statuses = ["flying"];
  const [ridden] = convertItem(broom).items;
  assert.deepEqual([ridden.system.definition.effects[0].ruleElements[0].data.distance,
    ridden.flags.wildpath.conversion.notes.some(note => /not a WildPath condition/.test(note))], [50, false], "its flying is its fly Speed");
  assert.equal(rulesOf("testPrayerHeal01", "prayer-of-healing", "Healed by Prayer").restsLeft, 1, "until a Long Rest");
  assert.deepEqual(rulesOf("testGlibness0001", "glibness", "Glib").ruleElements[0].data, {domains: ["check.presence"],
    outcome: "minimum-natural", threshold: 15});
  const [masked] = convertItem(spell("testMaskedAura01", "arcanists-magic-aura", "Masked")).items;
  assert.ok(masked.flags.wildpath.conversion.notes.includes('effect: "Masked" marks its creature (narrative)'));
});

test("a save with nothing else converted: the conditions its text gives on a failure, else a marker while it lasts", () => {
  const spell = (id, name, text, extra={}) => ({_id: id, name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), level: 1, preparation: {mode: "prepared"}, properties: ["vocal"],
      activation: {type: "action"}, range: {value: "60", units: "ft"}, target: {affects: {type: "creature", count: 1}, template: {}},
      description: {value: text}, duration: {value: "", units: "inst"}, ...extra,
      activities: {a: activity("save", {save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}}})}}});
  const slick = "<p>Each creature in its area must succeed on a Dexterity saving throw or have the &amp;Reference[Prone apply=false] condition.</p>";
  const [floor] = convertItem(spell("testSlickFloor01", "Slick Floor", slick)).items;
  assert.deepEqual(floor.system.definition.effects.map(effect => [effect.conditionId, effect.saveOutcomePolicy]), [["prone", "failure"]]);
  assert.ok(floor.flags.wildpath.conversion.notes.some(note => /a failure gives prone/.test(note)));
  // Grease: its Difficult Terrain and repeats are its lasting area's, so nothing of it is by hand.
  const [grease] = convertItem(spell("testGreaseSpell1", "Grease", slick)).items;
  assert.deepEqual(grease.flags.wildpath.conversion.notes, []);

  const [truth] = convertItem(spell("testZoneOfTruth1", "Zone of Truth", "<p>A creature that fails can't lie.</p>",
    {duration: {value: "10", units: "minute"}})).items;
  assert.deepEqual(truth.system.definition.effects.map(effect => [effect.type, effect.name, effect.duration, effect.saveOutcomePolicy, effect.ruleElements]),
    [["effect", "Zone of Truth", {value: 10, units: "minutes"}, "failure", []]]);
  assert.equal(validateActionDefinition(truth.system.definition).ok, true);

  // A Net: a DC in parentheses before its consequence, and how to escape it ("a [[/skill ath 10]] check, freeing").
  const [net] = convertItem(spell("testNetThrown001", "Net", "<p>The target must succeed on a Dexterity saving throw (DC 8 plus your Dexterity "
    + "modifier and Proficiency Bonus) or have the &amp;Reference[Restrained] condition until it escapes. To escape, the target or a creature "
    + "within 5 feet of it must take an action to make a [[/skill ath 10]] check, freeing the Restrained creature on a success.</p>")).items;
  assert.deepEqual(net.system.definition.effects.map(effect => [effect.conditionId, effect.metadata]),
    [["restrained", {escapeDC: 10, escapeSkills: ["athletics"], escapeByOthers: true}]], "a creature within 5 feet may free it (Free)");
  assert.equal(net.flags.wildpath.conversion.notes.some(note => note.startsWith("escape:")), false);
  // Web: its check against the spell save DC (the DC its save resolves to: "save"), Athletics only (its hold only while in
  // the webs is its lasting area's: areaEffects); the rest of its text (Lightly Obscured, anchoring) stays noted.
  const [web] = convertItem(spell("testWebSpell0001", "Web", "<p>It must succeed on a Dexterity saving throw or have the "
    + "&amp;Reference[restrained] condition while in the webs or until it breaks free. A creature Restrained by the webs can take an action to "
    + "make a [[/check ability=str skill=ath dc=@attributes.spell.dc]] check against your spell save DC. If it succeeds, it is no longer "
    + "Restrained.</p>")).items;
  assert.deepEqual(web.system.definition.effects[0].metadata, {escapeDC: "save", escapeSkills: ["athletics"]});
  assert.deepEqual(web.flags.wildpath.conversion.notes, ["save: a failure gives restrained (its text); the rest is by hand"]);
  // Ensnaring Strike: a success ends the spell (the rest of it on the creature too); a creature within reach may free it.
  // "until the spell ends": its concentration ends it (with neither that nor a duration, nothing would: see below).
  const snareText = "<p>On a failed save, the target has the &amp;Reference[restrained "
    + "apply=false] condition until the spell ends. The target or a creature within reach of it can take an action to make a [[/check "
    + "ability=str skill=ath dc=@attributes.spell.dc]] check against your spell save DC. On a success, the spell ends.</p>";
  const [snare] = convertItem(spell("testSnareSpell01", "Snare Strike", snareText, {properties: ["vocal", "concentration"]})).items;
  assert.deepEqual(snare.system.definition.effects[0].metadata, {escapeDC: "save", escapeSkills: ["athletics"], escapeEndsAll: true,
    escapeByOthers: true});
  assert.equal(snare.flags.wildpath.conversion.notes.some(note => note.startsWith("escape:")), false);

  const [counter] = convertItem(spell("testCounterspel1", "Counterspell", "<p>The creature's spell fails.</p>")).items;
  assert.equal(counter.system.definition.effects, undefined, "instantaneous: nothing to mark");
  const [orb] = convertItem(spell("testDragonOrb001", "Orb", "<p>On a failed save, the orb imposes the Charmed condition on you.</p>")).items;
  assert.equal(orb.system.definition.effects, undefined, "not a condition on its user");

  const [visage] = convertItem(spell("testVisage000001", "Horrifying Visage", "<p>Each non-undead creature within 60 feet that can see it "
    + "must succeed on a DC 13 Wisdom saving throw or be frightened for 1 minute.</p>")).items;
  assert.deepEqual(visage.system.definition.effects.map(effect => [effect.conditionId, effect.duration]), [["frightened", {value: 1, units: "minutes"}]],
    "2014 wording, and how long");
  const [gust] = convertItem(spell("testGustOfWind01", "Gust of Wind", "<p>Each creature in the Line must succeed on a Strength saving "
    + "throw or be pushed 15 feet away from you in a direction following the Line.</p>")).items;
  assert.deepEqual([gust.system.definition.effects, gust.system.definition.push.distance], [undefined, 15], "its push, no marker");
  assert.equal(gust.flags.wildpath.conversion.notes.some(note => note.startsWith("rolled (save)")), false, "the push is what follows");
  const [scry] = convertItem(spell("testScrying00001", "Scrying", "<p>The target makes a Wisdom saving throw.</p>",
    {duration: {value: "10", units: "minute"}})).items;
  assert.ok(scry.flags.wildpath.conversion.notes.includes("save: a failure marks its creature (narrative)"));
});

test("a 2014 save's failure in its own words: against a DC, of its source, until a turn, by 5 or more, a choice, the effect's time", () => {
  const legacy = {source: {license: "", rules: "2014"}};
  const own = {licensed: () => true, book: "A 2014 book"};
  const feat = (name, text, extra={}) => ({_id: "legacySaveWords1", name, type: "feat", effects: [], system: {...legacy,
    description: {value: `<p>${text}</p>`}, actionType: "save", activation: {type: "action", cost: 1}, range: {value: 30, units: "ft"},
    target: {value: null, type: "", units: ""}, save: {ability: "wis", dc: 13, scaling: "flat"}, damage: {parts: []}, uses: {},
    duration: {value: null, units: ""}, ...extra}});
  const convert = (...args) => convertItem(feat(...args), own).items[0];
  const effectsOf = item => (item.system.definition.effects ?? []).map(effect => [effect.conditionId, effect.saveOutcomePolicy, effect.duration ?? null]);
  const notesOf = item => item.flags.wildpath.conversion.notes;

  // "against your spell save DC" before its consequence, "frightened of the beast", its repeat at each turn's end.
  const howl = "Each creature within 30 feet of it must succeed on a Wisdom saving throw against your spell save DC or be "
    + "&amp;Reference[frightened] of the beast for 1 minute. The frightened creature can repeat the saving throw at the end of each of its "
    + "turns, ending the effect on itself on a success.";
  const dread = convert("Dread Howl", howl);
  assert.deepEqual(effectsOf(dread), [["frightened", "failure", {value: 1, units: "minutes"}]]);
  assert.equal(dread.system.definition.effects[0].repeatSave, "turnEnd");
  assert.deepEqual(notesOf(dread), ["save: a failure gives frightened (its text); the rest is by hand"]);
  // "Each creature within 30 feet of it must" with no target of its own but that range: an emanation around its user.
  assert.deepEqual([dread.system.definition.range, dread.system.definition.area], [{type: "self"}, {shape: "emanation", size: {value: 30, unit: "ft"}}]);
  assert.deepEqual(notesOf(convert("Dreadful Scream", howl)), [], "every word of its failure is read");
  assert.equal(dread.system.definition.targeting.eligible, undefined, "no qualifier: every creature in it");
  // One that qualifies its creatures (a Vrock's Stunning Screech, Q74): the emanation, and only those its qualifiers admit.
  const screech = convert("Stunning Screech", howl.replace("of it must", "of it that can hear it and that isn't a demon must"));
  assert.deepEqual([screech.system.definition.area?.shape, screech.system.definition.targeting], ["emanation", {type: "area",
    eligible: {all: [{missingCondition: "deafened"}, {not: {any: [{equals: {path: "actor.system.details.type", value: "demon"}},
      {equals: {path: "actor.system.details.subtype", value: "demon"}}]}}]}}]);
  assert.equal(validateActionDefinition(screech.system.definition).ok, true);
  assert.deepEqual(convert("Stunning Screech", howl.replace("of it must", "of it that can hear it and that isn’t a demon must"))
    .system.definition.targeting, screech.system.definition.targeting, "dnd5e's curly apostrophe alike");
  assert.deepEqual(convert("Dread Howl", howl.replace("of it must", "of it that can hear it must")).system.definition.targeting.eligible,
    {missingCondition: "deafened"});
  // A qualifier it can't read, a target of its own, or a range that differs stays one chosen target.
  for ( const [text, extra] of [[howl.replace("of it must", "of it that is flying must"), {}], [howl, {target: {value: 1, type: "creature"}}],
    [howl, {range: {value: 60, units: "ft"}}]] ) {
    assert.equal(convert("Dread Howl", text, extra).system.definition.area, undefined, `${text.slice(30, 70)} ${JSON.stringify(extra)}`);
  }

  // An enricher's label, "until the end of <its source>'s next turn", and 2014's "fails the saving throw by 5 or more".
  const sourceTurn = {value: 1, units: "rounds", expiry: "sourceTurnEnd"};
  assert.deepEqual(effectsOf(convert("Dread Stare", "The target must succeed on a DC 11 Wisdom saving throw against this magic or become "
    + "&amp;Reference[frightened]{frightened} until the end of the beast's next turn. If the target fails the saving throw by 5 or more, it "
    + "is also &amp;Reference[paralyzed]{paralyzed} for the same duration.")),
  [["frightened", "failure", sourceTurn], ["paralyzed", {failedBy: 5}, sourceTurn]]);
  // A 2014 Mummy's Dreadful Glare: its fear, paralysis and immunity are read, and only a target that sees the mummy (Q75).
  const glare = convert("Dreadful Glare", "If the target can see the mummy, it must succeed on a DC 11 Wisdom saving throw against this "
    + "magic or become frightened until the end of the mummy's next turn. If the target fails the saving throw by 5 or more, it is also "
    + "paralyzed for the same duration. A target that succeeds on the saving throw is immune to the Dreadful Glare of all mummies (but not "
    + "mummy lords) for the next 24 hours.");
  assert.deepEqual(effectsOf(glare).slice(0, 2), [["frightened", "failure", sourceTurn], ["paralyzed", {failedBy: 5}, sourceTurn]]);
  assert.deepEqual([notesOf(glare), glare.system.definition.targeting.eligible], [[], {equals: {path: "seesSource", value: true}}]);
  // Its whole 2014 text: "The mummy targets one creature it can see": the mummy must see it too.
  assert.deepEqual(convert("Dreadful Glare", "The mummy targets one creature it can see within 60 feet of it. If the target can see the mummy, "
    + "it must succeed on a DC 11 Wisdom saving throw against this magic or become frightened until the end of the mummy's next turn.")
    .system.definition.targeting.eligible, {all: [{equals: {path: "seesSource", value: true}}, {equals: {path: "seenBySource", value: true}}]});
  assert.deepEqual(effectsOf(convert("Dust", "The target must succeed on a Constitution saving throw or be &amp;Reference[blinded]{blinded} "
    + "until the end of the creature's next turn.")), [["blinded", "failure", {value: 1, units: "rounds", expiry: "targetTurnEnd"}]]);
  assert.deepEqual(effectsOf(convert("Spit", "The target must succeed on a Constitution saving throw or be poisoned until the start of its "
    + "next turn.")), [["poisoned", "failure", {value: 1, units: "rounds", expiry: "targetTurnStart"}]]);

  // "is Charmed or Frightened (your choice)": both, of which its user keeps one as it is used. Its other rule is by hand.
  const twist = convert("Beguiling Twist", "The target must make a Wisdom save against your spell save DC. On a failed save, the target "
    + "is &amp;Reference[Charmed] or &amp;Reference[Frightened] (your choice) for 1 minute. The target repeats the save at the end of each "
    + "of its turns, ending the effect on itself on a success.");
  const minute = {value: 1, units: "minutes"};
  assert.deepEqual(effectsOf(twist), [["charmed", "failure", minute], ["frightened", "failure", minute]]);
  assert.deepEqual(twist.system.definition.effects.map(effect => effect.repeatSave), ["turnEnd", "turnEnd"]);
  const choice = twist.system.definition.configuration.find(entry => entry.id === "effect-choice");
  assert.deepEqual(choice.options.map(option => option.label), ["Charmed", "Frightened"]);
  assert.deepEqual(choice.effects, [{type: "keepEffect", effectIds: ["effect-1", "effect-2"],
    keep: {"effect-option-1": ["effect-1"], "effect-option-2": ["effect-2"]}}]);
  assert.equal(validateActionDefinition(twist.system.definition).ok, true);
  // Every word of its failure is read (FAILURE_TEXT_COMPLETE, gap F2).
  assert.deepEqual(notesOf(twist), []);
  // "is" alone is no condition's verb ("is cursed", "is restrained" in a plain sentence).
  for ( const said of ["cursed", "restrained"] ) {
    assert.equal(convert("Hex Word", `On a failed save, the target is ${said}.`).system.definition.effects, undefined, said);
  }

  // 2014 "Otherwise, the effect lasts 24 hours" times a failure its sentence does not.
  assert.deepEqual(effectsOf(convert("Dread Charm", "The target must succeed on a DC 17 Wisdom saving throw against this magic or be "
    + "charmed by the beast. The charmed target regards the beast as a trusted friend. Otherwise, the effect lasts 24 hours.")),
  [["charmed", "failure", {value: 24, units: "hours"}]]);

  // "for the duration": its own duration, ended sooner with its concentration (as Hold Person's); with neither, nothing is
  // applied (never an endless one).
  const bound = extra => convertItem({_id: "legacyBound00001", name: "Bound Charm", type: "spell", effects: [], system: {...legacy, level: 1,
    preparation: {mode: "prepared"}, description: {value: "<p>The target must succeed on a Wisdom saving throw or be charmed by you for "
      + "the duration.</p>"}, actionType: "save", activation: {type: "action", cost: 1}, range: {value: 30, units: "ft"},
    target: {value: 1, type: "creature"}, save: {ability: "wis", dc: null, scaling: "spell"}, damage: {parts: []}, components: {},
    duration: {value: null, units: "inst"}, ...extra}}, own).items[0];
  const held = bound({components: {concentration: true}, duration: {value: 1, units: "hour"}});
  assert.deepEqual([effectsOf(held), held.system.definition.effects[0].concentration], [[["charmed", "failure", {value: 1, units: "hours"}]], true]);
  assert.deepEqual(effectsOf(bound({components: {concentration: true}})), [["charmed", "failure", null]], "concentration alone ends it");
  assert.deepEqual(effectsOf(bound({duration: {value: 1, units: "hour"}})), [["charmed", "failure", {value: 1, units: "hours"}]]);
  const loose = bound({});
  assert.deepEqual([loose.system.definition.effects, notesOf(loose)], [undefined, ["rolled (save); what it does is by hand"]]);

  // "X or Y (your choice)" where no choice is offered (a hit's, a dnd5e effect with no status): neither, never both.
  const claw = convertItem({_id: "legacyHitChoice1", name: "Twisting Claw", type: "feat", effects: [], system: {...legacy, description: {value:
    "<p>Hit: The target is charmed or frightened (your choice) until the end of its next turn.</p>"}, actionType: "mwak",
  activation: {type: "action", cost: 1}, range: {value: 5, units: "ft"}, target: {value: 1, type: "creature"}, damage: {parts: []}, uses: {}}}, own);
  assert.equal(claw.items[0].system.definition.effects, undefined);
  const mind = convertItem({_id: "testTwistMind001", name: "Twist Mind", type: "feat", system: {source: SRD, description: {value: "<p>On a "
    + "failed save, the target is Charmed or Frightened (your choice) for 1 minute.</p>"}, activities: {a: activity("save", {save: {ability: ["wis"],
    dc: {calculation: "", formula: "13"}}, damage: {parts: []}, effects: [{_id: "twisted"}]})}},
  effects: [{_id: "twisted", name: "Twisted Mind", changes: [], statuses: [], transfer: false, duration: {value: 60, units: "seconds"}}]});
  assert.deepEqual(mind.items[0].system.definition.effects.map(effect => effect.type), ["effect"], "its marker, as before");

  // Its time read from its condition on: a lead-in's "At the start of each of the hag's turns" is not it.
  assert.deepEqual(effectsOf(convert("Hag Stun", "At the start of each of the hag's turns, the target must succeed on a DC 13 Constitution "
    + "saving throw or be stunned until the end of its next turn.")), [["stunned", "failure", {value: 1, units: "rounds", expiry: "targetTurnEnd"}]]);

  // The 2014 margin beside a dnd5e status effect: its condition lasts as the failure's (never endlessly).
  const frightened = {_id: "legacyFright0001", name: "Frightened", statuses: ["frightened"], changes: [], transfer: false, duration: {rounds: 1}};
  const glared = convertItem({...feat("Dread Stare", "The target must succeed on a DC 11 Wisdom saving throw or become frightened until the "
    + "end of the beast's next turn. If the target fails the saving throw by 5 or more, it is also paralyzed for the same duration."),
  effects: [frightened]}, own).items[0];
  const [fear, paralysis] = effectsOf(glared);
  assert.deepEqual([fear[0], paralysis[0], paralysis[1]], ["frightened", "paralyzed", {failedBy: 5}]);
  assert.ok(fear[2], "the failure is timed");
  assert.deepEqual(paralysis[2], fear[2], "as long as the failure's");
  // A 2024 margin read by the save fallback ends early on damage, as on the dnd5e-effects path.
  const sting = convert("Sleep Sting", "Failure: The target has the Poisoned condition for 1 hour. Failure by 5 or More: The target also "
    + "has the Unconscious condition while Poisoned in this way. The Unconscious condition ends early if the target takes damage.");
  assert.deepEqual(sting.system.definition.effects.map(effect => [effect.conditionId, effect.saveOutcomePolicy, effect.metadata?.endsWhen ?? null]),
    [["poisoned", "failure", null], ["unconscious", {failedBy: 5}, "damaged"]]);

  // "for the duration" on a dnd5e effect with no status: the same rule as the save fallback's.
  const bare = {_id: "legacyBareCharm1", name: "Beast Charm", statuses: [], changes: [], transfer: false, duration: {}};
  const charm = extra => convertItem({...feat("Beast Charm", "The target must succeed on a Wisdom saving throw or be charmed by the beast "
    + "for the duration.", extra), effects: [bare]}, own).items[0].system.definition.effects.map(effect => [effect.type, effect.conditionId ?? null,
    effect.duration ?? null]);
  assert.deepEqual(charm({}), [["effect", null, null]], "neither a duration nor concentration: its marker, never an endless Charmed");
  assert.deepEqual(charm({duration: {value: 1, units: "hour"}}), [["condition", "charmed", {value: 1, units: "hours"}]]);

  // A legacy Wing Attack: "fly up to half its flying speed" does not halve its damage on a success.
  const wing = convertItem(feat("Wing Attack", "Each creature within 15 feet of the dragon must succeed on a DC 25 Dexterity saving throw "
    + "or take 17 (2d6 + 10) bludgeoning damage and be knocked prone. The dragon can then fly up to half its flying speed.",
  {range: {value: 15, units: "ft"}, damage: {parts: [["2d6 + 10", "bludgeoning"]]}}), own).items[0].system.definition;
  assert.deepEqual([wing.damage[0].saveOutcomePolicy, wing.area], [{success: "none", failure: "full"}, {shape: "emanation", size: {value: 15, unit: "ft"}}]);
});

test("Polymorph: a failed save transforms the creature into a Beast its caster chooses; a wand casting it keeps the choice", () => {
  const polymorph = {_id: "testPolymorph001", name: "Polymorph", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "polymorph", level: 4, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {value: "60", units: "ft"}, target: {affects: {type: "creature", count: 1}, template: {}},
      duration: {value: "1", units: "hour"}, activities: {a: activity("save", {save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}}})}}};
  const beasts = [{uuid: "Compendium.wildpath.srd-creatures.Actor.bear", name: "Brown Bear", cr: 1}];
  const [spell] = convertItem(polymorph, {beasts}).items;
  const {transform, configuration} = spell.system.definition;
  assert.deepEqual([transform.choiceId, transform.targets, transform.temporaryHealth, transform.concentration, transform.keepItemTypes],
    ["form", true, "form", true, []]);
  assert.deepEqual(configuration.find(choice => choice.id === "form").options, [{id: beasts[0].uuid, label: "Brown Bear (CR 1)"}]);
  assert.equal(validateActionDefinition(spell.system.definition).ok, true);
  assert.equal(convertItem(polymorph).items[0].system.definition.transform, undefined, "no Beasts to choose: a marker instead");

  const wand = {_id: "testWandPolymor1", name: "Wand of Polymorph", type: "wand", img: "icons/svg/wand.svg", effects: [],
    system: {source: SRD, identifier: "wand-of-polymorph", uses: {max: "7"}, activities: {a: activity("cast", {spell: {uuid: "Compendium.x.testPolymorph001"}})}}};
  const cast = convertItem(wand, {beasts, spells: {testPolymorph001: polymorph}}).items.find(item => item.type === "action");
  assert.deepEqual(cast?.system.definition.configuration?.map(choice => choice.id), ["form"], "no slot; its Beast choice stays");
  const charged = convertItem({...wand, system: {...wand.system, description: {value: "<p>You can expend 1 of its charges to cast Polymorph.</p>"}}},
    {beasts, spells: {testPolymorph001: polymorph}}).items.find(item => item.type === "action");
  assert.deepEqual(charged.system.definition.costs.allOf.map(cost => cost.capability), ["action", "wand-of-polymorph"],
    "its charge, from its text when dnd5e leaves it out");
});

test("Shapechange: its caster takes a form that is no Construct or Undead; a stat block's copy reads its limit", () => {
  const shapechange = {_id: "phbsplShapechang", name: "Shapechange", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "shapechange", level: 9, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {units: "self"}, target: {template: {}}, duration: {value: "1", units: "hour"},
      description: {value: "<p>You shape-shift into another creature.</p>"}, activities: {a: activity("utility")}}};
  const form = (id, name, cr, type) => ({uuid: `Compendium.wildpath.srd-creatures.Actor.${id}`, name, cr, type});
  const forms = [form("wolf", "Wolf", 0.25, "beast"), form("guard", "Guard", 0.125, "humanoid"), form("zombie", "Zombie", 0.25, "undead"),
    form("golem", "Clay Golem", 9, "construct"), form("unicorn", "Unicorn", 5, "celestial")];
  const [spell] = convertItem(shapechange, {forms}).items;
  const {transform, configuration, targeting, concentration} = spell.system.definition;
  assert.deepEqual(transform, {choiceId: "form", temporaryHealth: "form", untilTemporaryHealthLost: false, concentration: true,
    keepsSpellcasting: true, limits: {challenge: "self"}, duration: {value: 1, units: "hours"}});
  assert.deepEqual(configuration.find(choice => choice.id === "form").options.map(option => option.label),
    ["Wolf (CR 0.25)", "Guard (CR 0.125)", "Unicorn (CR 5)"], "neither the Zombie nor the Clay Golem");
  assert.deepEqual([targeting.type, concentration], ["self", undefined], "its form is what it concentrates on");
  assert.equal(spell.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false);
  valid(spell);

  const casting = {_id: "spellcasting0002", name: "Spellcasting", type: "feat", system: {source: SRD, description: {value:
    "<p><strong>At Will:</strong> <em>@UUID[Compendium.dnd5e.spells24.Item.phbsplShapechang]{Shapechange}</em> (Beast or Humanoid form only, "
    + "no Temporary Hit Points gained from the spell, and no Concentration or Temporary Hit Points required to maintain the spell)</p>"},
  activities: {a: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.phbsplShapechang", level: 9, ability: ""}})}}};
  const dragon = {_id: "testDragon000001", name: "Test Dragon", type: "npc", system: {source: SRD, details: {cr: 13},
    abilities: {cha: {value: 19}}, attributes: {hp: {max: 172}, movement: {walk: "40"}, spellcasting: "cha"}, traits: {size: "huge"}}, items: [casting]};
  const {actor} = convertActor(dragon, {spells: {phbsplShapechang: shapechange}, forms});
  const copy = actor.items.find(item => item.name === "Shapechange");
  valid(copy);
  assert.deepEqual(copy.system.definition.transform, {choiceId: "form", keepsSpellcasting: true, limits: {challenge: "self"},
    duration: {value: 1, units: "hours"}}, "no Temporary Hit Points, no Concentration");
  assert.deepEqual(copy.system.definition.configuration.find(choice => choice.id === "form").options.map(option => option.label),
    ["Wolf (CR 0.25)", "Guard (CR 0.125)"], "Beast or Humanoid only");
  assert.deepEqual(copy.system.definition.costs.allOf, [{capability: "action", amount: 1}], "at will, for its Action");
  assert.equal(copy.flags.wildpath.conversion.notes.some(note => /limit is by hand|not automated/.test(note)), false);

  const npc = (_id, name, cr, type) => ({_id, name, type: "npc", system: {details: {cr, type: {value: type}}}});
  assert.deepEqual(creatureFormsOf([npc("w", "Wolf", 0.25, "beast"), npc("d", "Draconic Spirit", null, "dragon"),
    npc("e", "Arcane Eye", 0, "custom"), npc("g", "Goblin", 0.25, "humanoid")], document => document._id),
  [{uuid: "g", name: "Goblin", cr: 0.25, type: "humanoid"}, {uuid: "w", name: "Wolf", cr: 0.25, type: "beast"}],
  "no summon without a Challenge Rating, no stat block without a creature type");
});

test("reactions by their 2024 trigger: Shield and Parry when hit, Counterspell when a spell is declared", () => {
  const reactionSpell = (id, identifier, name, activities, extra={}) => ({_id: id, name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier, level: 3, preparation: {mode: "prepared"}, properties: ["somatic"], activation: {type: "reaction"},
      range: {value: "60", units: "ft"}, target: {affects: {type: "creature", count: 1}, template: {}}, activities, ...extra}});
  const reacts = item => item.system.ruleElements.find(rule => rule.type === "Trigger")?.data;
  const [counter] = convertItem(reactionSpell("testCounterspl01", "counterspell", "Counterspell",
    {a: activity("save", {activation: {type: "reaction", override: false}, save: {ability: ["con"], dc: {calculation: "spellcasting", formula: ""}}})})).items;
  assert.deepEqual(reacts(counter), {kind: "reaction", event: "action.declared",
    match: {phase: "interrupt", tagsAll: ["spell"], notTagsAny: ["component:none"],
      notSourceTokenId: "{self}"}, triggerPredicate: {all: [{equals: {path: "toSource.{self}.sees", value: true}},
      {equals: {path: "toSource.{self}.hostile", value: true}}, {atMost: {path: "toSource.{self}.distance", value: 60}}]}},
    "another creature's spell, unless it has no component, a hostile one it sees within 60 feet, never its own");
  assert.ok(counter.system.definition.tags.includes("component:somatic"), "its own components are tags");
  const [silent] = convertItem(reactionSpell("testSilentSpel01", "silent", "Silent", {a: activity("utility", {})}, {properties: []})).items;
  assert.ok(silent.system.definition.tags.includes("component:none"), "no component: it can't be countered");
  assert.equal(counter.system.definition.counters, true);
  assert.equal(validateActionDefinition(counter.system.definition).ok, true);

  const parry = {_id: "testParry0000001", name: "Parry", type: "feat", img: "icons/svg/sword.svg", effects: [],
    system: {source: SRD, identifier: "parry", activation: {type: "reaction"}, range: {}, target: {affects: {}, template: {}},
      description: {value: "<p>It adds [[lookup @roll.formula]] to its AC against that attack.</p>"},
      activities: {a: activity("utility", {activation: {type: "reaction", override: false}, roll: {formula: "3"}})}}};
  const [guard] = convertItem(parry).items;
  assert.deepEqual(reacts(guard).match, {phase: "interrupt", targetTokenId: "{self}", tagsAny: ["melee"]}, "a melee attack on itself");
  assert.deepEqual([guard.system.definition.targeting, guard.system.definition.effects[0].endsWhen,
    guard.system.definition.effects[0].ruleElements[0].data], [{type: "self"}, "attacked",
    {domains: ["defense.ac"], modifierType: "untyped", value: 3}], "+3 AC on itself until that attack is over");
  assert.equal(validateActionDefinition(guard.system.definition).ok, true);
  // The 2024 Monster Manual's: "adds its Proficiency Bonus" (`@prof`).
  const [proficient] = convertItem({...parry, _id: "testParryProf001", system: {...parry.system,
    activities: {a: activity("utility", {activation: {type: "reaction", override: false}, roll: {formula: "@prof"}})}}}).items;
  assert.deepEqual(proficient.system.definition.effects[0].ruleElements[0].data, {domains: ["defense.ac"], modifierType: "untyped",
    valueExpression: {type: "proficiency-bonus"}});

  const [dodge] = convertItem({...parry, _id: "testUncannyDodg1", name: "Uncanny Dodge", system: {...parry.system, identifier: "uncanny-dodge",
    description: {value: "<p>Halve the attack's damage against you.</p>"}}}).items;
  assert.deepEqual([reacts(dodge).event, dodge.system.definition.effects[0].ruleElements[0], dodge.system.definition.effects[0].endsWhen],
    ["attack.hit", {schemaVersion: 1, id: "halved", type: "GrantResistance", data: {damageTypes: [], wholeHit: true}}, "attacked"],
    "halving that attack's damage: resistance to all of it, over the hit's total, until the attack is over");
  const [rebuke] = convertItem(reactionSpell("testHellishRebk1", "hellish-rebuke", "Hellish Rebuke",
    {a: activity("save", {activation: {type: "reaction", override: false}, save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}},
      damage: {parts: [{number: 2, denomination: 10, types: ["fire"]}]}})})).items;
  assert.deepEqual(reacts(rebuke), {kind: "reaction", event: "damage.applied",
    match: {phase: "interrupt", targetTokenId: "{self}", notSourceTokenId: "{self}"}}, "damage to it, from another creature");
});

test("reactions that change an attack aimed at a creature: Disadvantage on it, its target moved, a fixed penalty, a certain miss", () => {
  const feature = (identifier, name, text="", extra={}) => convertItem({_id: `test${identifier.replace(/-/g, "").slice(0, 12).padEnd(12, "0")}`,
    name, type: "feat", img: "icons/svg/shield.svg", effects: [], system: {source: SRD, identifier, activation: {type: "reaction"}, range: {},
      target: {affects: {}, template: {}}, description: {value: `<p>${text}</p>`},
      activities: {a: activity("utility", {activation: {type: "reaction", override: false}, ...extra})}}});
  const one = (...args) => { const {items: [item]} = feature(...args); return item; };
  const reacts = item => item.system.ruleElements.find(rule => rule.type === "Trigger")?.data;
  const notes = item => item.flags.wildpath.conversion.notes;
  const declared = {not: {equals: {path: "event.data.attackRollMode", value: null}}};

  // Warding Flare: a hostile creature it sees within 30 feet declares an attack roll: one more Disadvantage source, on itself.
  const flare = one("warding-flare", "Warding Flare");
  assert.deepEqual(reacts(flare), {kind: "reaction", event: "action.declared", match: {phase: "interrupt", notSourceTokenId: "{self}"},
    triggerPredicate: {all: [declared, {equals: {path: "toSource.{self}.sees", value: true}}, {equals: {path: "toSource.{self}.hostile", value: true}},
      {atMost: {path: "toSource.{self}.distance", value: 30}}]}});
  assert.deepEqual([flare.system.definition.rider, flare.system.definition.targeting, notes(flare)], [{addRollMode: "disadvantage"}, {type: "self"}, []]);
  assert.equal(validateActionDefinition(flare.system.definition).ok, true);
  // The 2014 text (Q46): "when you are attacked by a creature" is an attack on itself only; its blinded immunity is by hand.
  const legacyFlare = one("warding-flare", "Warding Flare", "When you are attacked by a creature within 30 feet of you that you can see, "
    + "you can use your reaction to impose disadvantage on the attack roll. An attacker that can’t be blinded is immune to this feature.");
  assert.deepEqual([reacts(legacyFlare).match, reacts(legacyFlare).triggerPredicate, notes(legacyFlare)],
    [{phase: "interrupt", notSourceTokenId: "{self}", targetTokenId: "{self}"}, reacts(flare).triggerPredicate,
      ["reaction: an attacker that can't be blinded is immune is by hand"]]);
  assert.equal(reacts(one("warding-flare", "Warding Flare", "When a creature you can see within 30 feet of you makes an attack roll, you can "
    + "impose Disadvantage on it.")).match.targetTokenId, undefined, "the 2024 text: any attack roll");
  const dodge = one("shadowy-dodge", "Shadowy Dodge");
  assert.deepEqual([reacts(dodge).match.targetTokenId, reacts(dodge).triggerPredicate, notes(dodge)],
    ["{self}", declared, ["reaction: the teleport after it is by hand"]]);
  // Limited Foresight: the same on an attack at itself, and a mark on the attacker its own attacks read (Studied Attacks').
  const foresight = one("limited-foresight", "Limited Foresight");
  assert.deepEqual([foresight.system.definition.targeting.type, foresight.system.definition.range.type, foresight.system.definition.rider],
    ["single", "special", {addRollMode: "disadvantage"}], "on the attacker, the trigger's source");
  assert.deepEqual(foresight.system.definition.effects[0].ruleElements[0], {schemaVersion: 1, id: "foreseen", type: "RollMode",
    predicate: {equals: {path: "attack.fromAttacker.foreseen", value: true}}, data: {domains: ["attacked"], mode: "advantage"}});
  assert.equal(validateActionDefinition(foresight.system.definition).ok, true);
  // Deflect Attack: never an attack on itself.
  assert.deepEqual(reacts(one("deflect-attack", "Deflect Attack")).triggerPredicate.all.at(-1),
    {not: {equals: {path: "toTarget.{self}.self", value: true}}});
  // Tasha's Improved Steel Defender's: "the attacker takes force damage", so it acts on the attacker, not on itself.
  const {items: [improved]} = convertItem({_id: "testImprovedDef0", name: "Deflect Attack", type: "feat", img: "icons/svg/shield.svg", effects: [],
    system: {source: SRD, identifier: "deflect-attack", activation: {type: "reaction"}, range: {}, target: {affects: {}, template: {}},
      description: {value: "<p>The attacker takes force damage.</p>"}, activities: {a: activity("damage", {activation: {type: "reaction", override: false},
        damage: {parts: [{number: 1, denomination: 4, bonus: "", types: ["force"]}]}})}}});
  assert.deepEqual([improved.system.definition.targeting.type, improved.system.definition.range.type, improved.system.definition.damage.length,
    improved.system.definition.rider], ["single", "special", 1, {addRollMode: "disadvantage"}], "its damage on the trigger's source");
  assert.equal(validateActionDefinition(improved.system.definition).ok, true);

  // Arrow-Catching Shield: a ranged hit on a creature within 5 feet becomes its own, with the same roll.
  const shield = one("arrow-catching-shield", "Arrow-Catching Shield");
  assert.deepEqual([reacts(shield).match.tagsAll, shield.system.definition.rider], [["hit", "ranged"],
    {redirectDamage: {to: "self", sameRoll: true}, protects: "target"}]);
  // Only a hostile creature's attack asks (Q46), here and for Glorious Defense.
  const hostile = {equals: {path: "toSource.{self}.hostile", value: true}};
  assert.deepEqual(reacts(shield).triggerPredicate.all.at(-1), hostile);
  // Redirect Attack: an ally (not hostile) within 5 feet, the same roll. The Bicuspid: hit instead.
  const redirect = one("redirect-attack", "Redirect Attack");
  assert.deepEqual([redirect.system.definition.rider.redirectDamage, redirect.system.definition.rider.swap, notes(redirect)],
    [{to: "chosen", range: 5, sameRoll: true, notHostile: true}, undefined, []]);
  // Q49: its text's "swap places" makes the two trade places (`rider.swap`), the 2014 and 2024 wordings alike; nothing by hand.
  for ( const text of ["The two goblins swap places, and the chosen goblin becomes the target instead.",
    "The goblin boss and that ally swap places, and the ally becomes the target of the attack instead."] ) {
    const swapping = one("redirect-attack", "Redirect Attack", text);
    assert.deepEqual([swapping.system.definition.rider.swap, notes(swapping).filter(note => /swap/u.test(note))], [true, []]);
    assert.equal(validateActionDefinition(swapping.system.definition).ok, true);
  }
  assert.equal(one("arrow-catching-shield", "Arrow-Catching Shield", "They swap places.").system.definition.rider.swap, undefined,
    "only a redirect to a creature it picks swaps with it");
  assert.deepEqual(one("golden-goblin-bicuspid", "Golden Goblin Bicuspid").system.definition.rider.redirectDamage,
    {to: "chosen", range: 5, notHostile: true});
  // Q47: the sizes its text allows the creature picked become `eligible` on size (the 2024 Goblin Boss); "another goblin"
  // stays the GM's pick (Q111's default), noted.
  const smallOrMedium = one("redirect-attack", "Redirect Attack", "The goblin boss chooses a Small or Medium ally within 5 feet of itself. "
    + "The goblin boss and that ally swap places, and the ally becomes the target of the attack instead.");
  assert.deepEqual(smallOrMedium.system.definition.rider.redirectDamage, {to: "chosen", range: 5, sameRoll: true, notHostile: true,
    eligible: {oneOf: {path: "size", values: ["small", "medium"]}}});
  assert.equal(validateActionDefinition(smallOrMedium.system.definition).ok, true);
  // dnd5e keeps the 2024 stat block's words on its activity's target ("a Small or Medium ally"), read the same way.
  assert.deepEqual(one("redirect-attack", "Redirect Attack", "", {target: {affects: {type: "ally", count: "1", special: "a Small or Medium ally"}}})
    .system.definition.rider.redirectDamage.eligible, {oneOf: {path: "size", values: ["small", "medium"]}});
  const goblin = one("golden-goblin-bicuspid", "Golden Goblin Bicuspid", "When you are hit by an attack, another goblin within 5 feet of you "
    + "is hit instead.");
  assert.deepEqual([goblin.system.definition.rider.redirectDamage.eligible, notes(goblin)],
    [undefined, ["reaction: the creature picked being another goblin is by hand (Q111)"]]);
  assert.equal(one("arrow-catching-shield", "Arrow-Catching Shield", "a Medium creature").system.definition.rider.redirectDamage.eligible,
    undefined, "only a redirect to a creature it picks reads sizes");

  // Glorious Defense: its Charisma modifier (at least 1) off the hit's roll, on the attacker wherever it is; no Damage Action.
  const {items: gloryItems} = feature("glorious-defense", "Glorious Defense", "", {roll: {formula: "max(1,@abilities.cha.mod)"}});
  const [glory] = gloryItems;
  assert.equal(gloryItems.length, 1, "no Cutting Words (Damage) Action");
  assert.deepEqual([glory.system.definition.range, glory.system.definition.rider.attackPenalty], [{type: "special"},
    {dice: {type: "constant", value: 0}, bonus: {type: "max", terms: [{type: "constant", value: 1}, {type: "ability-modifier", ability: "presence"}]}}]);
  // "If the attack misses": one attack at the attacker (its target) once that attack missed, nothing by hand.
  assert.deepEqual([reacts(glory).event, glory.system.ruleElements.filter(rule => rule.type === "Trigger").length, notes(glory),
    glory.system.definition.uses], ["attack.hit", 1, [], [{action: "common:opportunity", target: "same", when: "missed"}]]);
  // Only a reaction its row gives a use: one whose follow-up is no Action (a teleport after it) has none.
  assertReads(identifier => one(identifier, "Test Reaction").system.definition.uses, {
    reads: [{name: "an attack after a miss", text: "glorious-defense", expected: [{action: "common:opportunity", target: "same", when: "missed"}]}],
    misses: [{name: "a teleport after it", text: "shadowy-dodge"}, {name: "a penalty alone", text: "cutting-words"}]});
  assert.deepEqual(reacts(glory).triggerPredicate.all.at(-1), hostile);
  assert.equal(validateActionDefinition(glory.system.definition).ok, true);
  // Illusory Self: the hit on it misses for certain (Mirror Image's decoy, a constant).
  const illusory = one("illusory-self", "Illusory Self");
  assert.deepEqual([illusory.system.definition.rider, notes(illusory)], [{missChance: {dice: {type: "constant", value: 1}, atLeast: 1}}, []]);

  // The legacy Parry's "adds 2 to its AC against one melee attack that would hit it".
  const parry = one("parry", "Parry", "The knight adds 2 to its AC against one melee attack that would hit it. To do so, the knight must see the attacker.");
  assert.deepEqual(parry.system.definition.effects[0].ruleElements[0].data, {domains: ["defense.ac"], modifierType: "untyped", value: 2});
  // ... and only against an attacker it sees; the 2024 Parry, without those words, asks on any melee hit.
  assert.deepEqual(reacts(parry).triggerPredicate, {all: [{equals: {path: "toSource.{self}.sees", value: true}}]});
  assert.equal(reacts(one("parry", "Parry", "The knight adds 2 to its AC against that attack.")).triggerPredicate, undefined);
});

test("Command's five commands and Bestow Curse's curses: chosen when used, applied on a failed save", () => {
  const spell = (id, identifier, name, activities, effects=[], extra={}) => ({_id: id, name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects,
    system: {source: SRD, identifier, level: 1, preparation: {mode: "prepared"}, properties: ["vocal"], activation: {type: "action"},
      range: {value: "60", units: "ft"}, target: {affects: {type: "creature", count: 1}, template: {}}, duration: {value: "", units: "inst"},
      activities, ...extra}});
  const save = (data={}) => activity("save", {save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}}, ...data});
  const [command] = convertItem(spell("testCommandSpel1", "command", "Command", {a: save()})).items;
  const {effects, configuration} = command.system.definition;
  assert.deepEqual(configuration.find(choice => choice.id === "effect-choice").options.map(option => option.label),
    ["Approach", "Drop", "Flee", "Grovel", "Halt"]);
  assert.deepEqual(effects.find(effect => effect.conditionId).conditionId, "prone", "Grovel: Prone");
  assert.deepEqual(effects.at(-1).ruleElements[0].data, {resources: ["movement", "action", "bonus"], maximum: 0}, "Halt");
  // Approach, Drop and Flee are statuses the movement authority and the runtime enforce; their turn's caps, and the way
  // each must move from its commander (Compel).
  assert.deepEqual(effects.filter(effect => effect.slug).map(effect => [effect.slug, effect.ruleElements.flatMap(rule => rule.data.resources ?? []),
    effect.ruleElements.filter(rule => rule.type === "Compel").map(rule => rule.data.move)]),
  [["commanded-approach", ["action", "bonus"], ["toward"]], ["commanded-drop", ["movement", "action", "bonus"], []], ["commanded-flee", [], ["away"]]]);
  assert.deepEqual(["effect-1", "effect-3"].map(id => srdItem("command-phbspl").system.definition.effects.find(effect => effect.id === id).ruleElements.at(-1).data),
    [{move: "toward", forced: true}, {move: "away", forced: true, dash: true}], "both carried out as its turn starts, Flee with a Dash");
  assert.equal(effects.filter(effect => (effect.name === "Commanded: Grovel")).length, 1, "Grovel ends its turn too");
  assert.ok(effects.every(effect => effect.saveOutcomePolicy === "failure"));
  assert.equal(validateActionDefinition(command.system.definition).ok, true);

  const cursed = name => ({_id: name, name, transfer: false, statuses: ["cursed"], system: {changes: []}});
  const curse = spell("testBestowCurse1", "bestow-curse", "Bestow Curse", {
    a: save({_id: "actattacks", name: "Curse Attacks", effects: [{_id: "attacks"}]}),
    b: save({_id: "actresilien", name: "Curse Resilience", effects: [{_id: "resilience"}]})}, [cursed("attacks"), cursed("resilience")],
  {properties: ["vocal", "concentration"], level: 3, duration: {value: "1", units: "minute"}});
  const [attacks, resilience] = convertItem(curse).items.map(item => item.system.definition.effects[0]);
  assert.deepEqual([attacks.slug, attacks.ruleElements[0].predicate, attacks.saveOutcomePolicy, attacks.concentration],
    ["cursed-attacks", {equals: {path: "attack.fromTarget.cursed-attacks", value: true}}, "failure", true],
    "Disadvantage on its attacks against its caster, on a failed save (dnd5e's onSave defaults to false)");
  assert.deepEqual(resilience.ruleElements[0].data.expression, {type: "dice", number: 1, faces: 8});
  assert.deepEqual([attacks.metadata.tags, resilience.metadata.tags], [["curse"], ["curse"]], "curses, for Remove Curse");

  // Curse Actions: a save at the start of each of its turns that never ends it, each failure costing its action for a Dodge.
  // Curse Ability: checks and saves of the ability, though dnd5e's Wisdom gives saves twice.
  const mode = key => ({key: `system.abilities.wis.${key}.roll.mode`, value: -1, type: "add"});
  const [forced, wisdom] = convertItem(spell("testBestowCurse2", "bestow-curse", "Bestow Curse", {
    a: save({_id: "actactions", name: "Curse Actions", effects: [{_id: "Cursed Actions"}]}),
    b: save({_id: "actability", name: "Curse Ability", effects: [{_id: "Cursed Wisdom"}]})},
  [cursed("Cursed Actions"), {...cursed("Cursed Wisdom"), system: {changes: [mode("save"), mode("save")]}}], {level: 3})).items.map(item => item.system.definition);
  const repeat = forced.effects[0].metadata.repeatSave;
  assert.deepEqual([forced.effects[0].slug, repeat.timing, repeat.persists, repeat.failed.map(row => row.name), repeat.failed[0].ruleElements[0].data],
    ["cursed-actions", "turnStart", true, ["Forced to Dodge", "Dodging"], {resources: ["action"], maximum: 0}]);
  assert.equal(validateActionDefinition(forced).ok, true, JSON.stringify(validateActionDefinition(forced).errors));
  assert.deepEqual(wisdom.effects[0].ruleElements.flatMap(rule => rule.data.domains), ["check.wits", "save.wits"]);

  // Contagion: the ability chosen has Disadvantage on its saves while Poisoned; three successes end it, three failures only the saves.
  const infected = name => ({_id: name, name, transfer: false, statuses: ["poisoned"], system: {changes: []}, duration: {value: 604800, units: "seconds"}});
  const contagion = convertItem(spell("testContagion001", "contagion", "Contagion", {a: save({save: {ability: ["con"], dc: {calculation: "spellcasting", formula: ""}},
    effects: [{_id: "Infected (Strength)"}, {_id: "Infected (Wisdom)"}]})}, [infected("Infected (Strength)"), infected("Infected (Wisdom)")], {level: 5,
    description: {value: "<p>The target must repeat the saving throw at the end of each of its turns until it gets three successes or failures. If the target"
      + " succeeds on three of these saves, the spell ends on the target. If the target fails three of the saves, the spell lasts for 7 days on it.</p>"}})).items[0].system.definition;
  assert.deepEqual(contagion.effects.map(effect => [effect.conditionId ?? effect.ruleElements[0].data.domains, effect.repeatSave, effect.metadata.repeatSave]),
    ["poisoned", ["save.might"], "poisoned", ["save.wits"]].map(given => [given, "turnEnd", {successes: 3, failures: 3}]));
  assert.deepEqual(Object.values(contagion.configuration.find(choice => choice.id === "effect-choice").effects[0].keep), [["effect-1", "effect-2"], ["effect-3", "effect-4"]]);

  const remove = spell("testRemoveCurse1", "remove-curse", "Remove Curse", {a: activity("utility")}, [], {level: 3, range: {units: "touch"}});
  const dispel = spell("testDispelMagic1", "dispel-magic", "Dispel Magic", {a: activity("utility")}, [], {level: 3, range: {value: "120", units: "ft"}});
  const [removing, dispelling] = [remove, dispel].map(document => convertItem(document).items[0].system.definition);
  assert.deepEqual([removing.ends, removing.targeting.count, removing.metadata.spellLevel], [{tags: ["curse", "ended-by:remove-curse"]}, 1, 3]);
  assert.deepEqual([dispelling.ends, dispelling.range.normal.value, dispelling.targeting.required], [{spells: "slot", areas: true}, 120, false],
    "a creature or a lasting area: the authority requires one of them");
  assert.equal(validateActionDefinition(dispelling).ok, true);
});

test("a save its 2024 text repeats at each of the creature's turns marks the effects it gives (Hold Person)", () => {
  const held = text => convertItem({...hold, _id: "testHoldRepeat01", system: {...hold.system, description: {value: text}}}).items[0]
    .system.definition.effects[0].repeatSave;
  assert.equal(held("<p>At the end of each of its turns, the target repeats the save, ending the spell on itself on a success.</p>"), "turnEnd");
  assert.equal(held("<p>It repeats the save at the start of each of its turns, ending the effect on itself on a success.</p>"), "turnStart");
  assert.equal(held("<p>It takes 21 Poison damage at the start of each of its turns, and it repeats the save at the end of each of its"
    + " turns, ending the effect on itself on a success.</p>"), "turnEnd", "a Pit Fiend's: the save is at the end");
  assert.equal(held("<p>The target repeats the save at the end of each of its turns.</p>"), undefined, "nothing ends on a success");
  // 2014 wordings.
  assert.equal(held("<p>A creature can repeat the saving throw at the end of each of its turns, ending the effect on itself on a"
    + " success.</p>"), "turnEnd", "Frightful Presence");
  assert.equal(held("<p>At the end of each of its turns, the target can make another Wisdom saving throw. On a success, the spell ends"
    + " on the target.</p>"), "turnEnd");
  // A Tarrasque's Frightful Presence: the repeat's Disadvantage in a case its text names is noted, not dropped.
  const {notes} = convertItem({...hold, _id: "testHoldRepeat02", system: {...hold.system, description: {value: "<p>A creature can repeat"
    + " the saving throw at the end of each of its turns, with disadvantage if the tarrasque is within line of sight, ending the effect"
    + " on itself on a success.</p>"}}});
  assert.deepEqual(notes, ["save: its repeat's Disadvantage if the tarrasque is within line of sight is by hand"]);
  assert.equal(noteReason(`Frightful Presence: ${notes[0]}`),
    "save: its repeat's Advantage or Disadvantage in a case its text names (by hand)");
});

test("a save its text repeats as the creature takes damage (Dominate Person, Hideous Laughter) marks the effects it gives", () => {
  const converted = text => convertItem({...hold, _id: "testDamageRepeat", system: {...hold.system, description: {value: text}}});
  const dominate = converted("<p>The target has Advantage on the save if you or your allies are fighting it. Whenever the target takes"
    + " damage, it repeats the save, ending the spell on itself on a success.</p>");
  assert.deepEqual(dominate.items[0].system.definition.effects.map(effect => [effect.conditionId, effect.repeatSave, effect.repeatOnDamage]),
    [["paralyzed", undefined, true]]);
  // Its Advantage while fighting is the save's own RollMode, read by the runtime (`save.fighting`), not a note.
  const {save} = dominate.items[0].system.definition;
  assert.deepEqual(rollModesFromRuleElements([{ruleElements: save.rollModes}], {domains: ["save"], context: {save: {fighting: true}}})
    .map(entry => entry.mode), ["advantage"]);
  assert.deepEqual(rollModesFromRuleElements([{ruleElements: save.rollModes}], {domains: ["save"], context: {save: {fighting: false}}}), []);
  assert.deepEqual(dominate.notes, []);
  // 2024 Charm Person's wording: "It does so with Advantage if ...".
  const charm = converted("<p>It does so with Advantage if you or your allies are fighting it.</p>");
  valid(charm.items[0]);
  assert.equal(charm.items[0].system.definition.save.rollModes[0].id, "fighting-advantage");
  assert.deepEqual(charm.notes, []);
  // 2014 Charm Person's: "... and does so with advantage if you or your companions are fighting it."
  const charm2014 = converted("<p>It must make a Wisdom saving throw, and does so with advantage if you or your companions are fighting it.</p>");
  assert.equal(charm2014.items[0].system.definition.save.rollModes[0].id, "fighting-advantage");
  assert.deepEqual(charm2014.notes, []);
  // Modify Memory's: "If you are fighting the creature, it has Advantage on the save."
  const memory = converted("<p>If you are fighting the creature, it has Advantage on the save.</p>");
  assert.deepEqual([memory.items[0].system.definition.save.rollModes[0].id, memory.notes], ["fighting-advantage", []]);
  // Any other case its text names stays a note, in either wording.
  for ( const text of ["<p>The target has Advantage on the save if it can see you.</p>", "<p>It does so with Advantage if it can see you.</p>"] ) {
    const other = converted(text);
    assert.equal(other.items[0].system.definition.save.rollModes, undefined);
    assert.deepEqual(other.notes, ["save: its Advantage if it can see you is by hand"]);
    assert.equal(noteReason(`Charm: ${other.notes[0]}`), "save: Advantage in a case its text names (by hand)");
  }

  const laughter = converted("<p>It can't end the Prone condition on itself.</p><p>At the end of each of its turns and each time it takes"
    + " damage, it makes another [[/save ability=wis dc=@attributes.spell.dc]] saving throw. The target has Advantage on the save if the"
    + " save is triggered by damage. On a successful save, the spell ends.</p>");
  const {effects} = laughter.items[0].system.definition;
  valid(laughter.items[0]);
  assert.deepEqual(effects.map(effect => [effect.repeatSave, effect.repeatOnDamage]), [["turnEnd", true], ["turnEnd", true]],
    "its condition, and a marker its repeated save ends with it");
  const advantage = context => rollModesFromRuleElements([{ruleElements: effects[1].ruleElements}], {domains: ["save"], context})
    .map(entry => entry.mode);
  // On a creature also under another spell whose save its damage repeats (Dominate Person), the Advantage is its own save's.
  const {id, tags} = laughter.items[0].system.definition;
  const held = (effectId, actionDefinitionId, savedTags) => ({id: effectId, name: effectId, flags: {wildpath: {conditionEffect: {sourceRef: "caster",
    metadata: {actionDefinitionId, repeatSave: {onDamage: true, ability: "wits", dc: 13, tags: savedTags}}}}}});
  const groups = repeatSaveGroups([held("laughing", id, tags), held("charmed", "action:srd-dominate-person", ["spell",
    "spell:dominate-person"])], "damage.taken");
  assert.deepEqual(groups.map(group => advantage({tags: group.tags})), [["advantage"], []], "not on Dominate Person's save");
  assert.deepEqual(advantage({tags}), [], "nor on its own save at a turn's end");
  assert.deepEqual(laughter.notes, ["effect: its creature can't end prone on itself, which is by hand"], "no Prone row to lock");
  assert.deepEqual(converted("<p>It can’t end the Prone condition on itself.</p>").notes,
    ["effect: its creature can't end prone on itself, which is by hand"], "a curly apostrophe (the premium books)");
  // 2014 Tasha's Hideous Laughter: its turn's repeat and the damage-triggered save's Advantage too.
  const laughter2014 = converted("<p>At the end of each of its turns, and each time it takes damage, the target can make another Wisdom"
    + " saving throw. The target has advantage on the saving throw if it's triggered by damage. On a success, the spell ends.</p>");
  const old = laughter2014.items[0].system.definition.effects;
  assert.deepEqual(old.map(effect => [effect.repeatSave, effect.repeatOnDamage, effect.ruleElements?.[0]?.id]),
    [["turnEnd", true, undefined], ["turnEnd", true, "damaged-save-advantage"]]);
  assert.deepEqual(laughter2014.notes, []);
  assert.equal(converted("<p>Each time it takes damage, it makes another Wisdom saving throw, taking 1d6 on a failure.</p>").items[0]
    .system.definition.effects[0].repeatOnDamage, undefined, "nothing ends on a success");
});

test("lockedCondition: a condition its creature can't end itself locks its row (Hideous Laughter's Prone)", () => {
  assertReads(lockedCondition, {reads: [
    {name: "Hideous Laughter", text: "It can't end the Prone condition on itself.", expected: "prone"},
    {name: "a curly apostrophe (the premium books)", text: "It can’t end the Prone condition on itself.", expected: "prone"}
  ], misses: [
    {name: "another creature's ending", text: "It can't end the Prone condition on another creature."},
    {name: "a repeated save ending it", text: "It repeats the save, ending the Prone condition on itself on a success."},
    {name: "empty", text: ""}
  ]});
  const laughter = convertItem({...trip, _id: "testLockedProne1", type: "spell", system: {...trip.system, level: 1,
    description: {value: "<p>It can't end the Prone condition on itself.</p>"}}});
  valid(laughter.items[0]);
  assert.deepEqual(laughter.items[0].system.definition.effects.map(effect => [effect.conditionId, effect.metadata?.locked]),
    [["prone", true]]);
  assert.deepEqual(laughter.notes, [], "no note once its row is locked");
  const trip2 = convertItem(trip);
  assert.equal(trip2.items[0].system.definition.effects[0].metadata?.locked, undefined, "a Prone it may end is not locked");
});

test("a 2014 spell a document casts or carries is the converted 2024 spell of its name", () => {
  const repeats = "<p>At the end of each of its turns, the target repeats the save, ending the spell on itself on a success.</p>";
  const holdMonster = {...hold, _id: "phbsplHoldMonst0", name: "Hold Monster", system: {...hold.system, level: 5, description: {value: repeats}}};
  const laughter = {...hold, _id: "phbsplTashasHide", name: "Hideous Laughter", system: {...hold.system, level: 1}};
  const oldLaughter = {...laughter, _id: "tcoeOldLaughter0", name: "Tasha's Hideous Laughter", system: {...laughter.system, source: {rules: "2014"}}};
  const spells = {phbsplHoldMonst0: holdMonster, phbsplTashasHide: laughter, tcoeOldLaughter0: oldLaughter};
  const legacy = {license: "", rules: "2014"};
  const own = {licensed: () => true, spells};

  // A 2014 item's cast link (Compendium.dnd5e.spells): the spell its label names; the SRD's name drops the wizard.
  const book = {_id: "testDemonomicon1", name: "Test Book", type: "equipment", system: {source: legacy, uses: {max: "5", spent: 0, recovery: []},
    description: {value: "<p>You can cast @UUID[Compendium.dnd5e.spells.Item.zzzLegacyHold00]{hold monster} or "
      + "@UUID[Compendium.dnd5e.spells.Item.zzzLegacyLaugh0]{Tasha’s hideous laughter} from it (save DC 20).</p>"},
    activities: {a: activity("cast", {_id: "a", spell: {uuid: "Compendium.dnd5e.spells.Item.zzzLegacyHold00", level: 5, ability: ""},
      consumption: {targets: [{type: "itemUses", value: "1"}]}}),
    b: activity("cast", {_id: "b", spell: {uuid: "Compendium.dnd5e.spells.Item.zzzLegacyLaugh0", level: 1, ability: ""}}),
    c: activity("cast", {_id: "c", name: "Hold Monster (Fiends Only)", spell: {uuid: "Compendium.dnd5e.spells.Item.zzzLegacyHold00", level: 5,
      ability: ""}, consumption: {targets: [{type: "itemUses", value: "1"}]}})}}};
  const cast = convertItem(book, own);
  assert.deepEqual(cast.items.filter(item => item.type === "action").map(item => item.name), ["Test Book: Hold Monster", "Test Book: Hideous Laughter",
    "Test Book: Hold Monster (Fiends Only)"], "the 2024 spell, never a 2014 one of that name; a limited cast keeps its activity's name");
  assert.equal(cast.notes.some(note => /not found among the converted spells/.test(note)), false);
  assert.equal(cast.notes.some(note => note.includes("its limit is by hand")), false, "its creature-type limit is read");
  const [held, , fiends] = cast.items.filter(item => item.type === "action");
  assert.deepEqual(fiends.system.definition.targeting.eligible, {equals: {path: "actor.system.details.type", value: "fiend"}});
  assert.equal(held.system.definition.targeting.eligible, undefined, "the unlimited cast takes any creature");
  valid(held);
  assert.equal(held.system.definition.effects[0].repeatSave, "turnEnd");
  assert.deepEqual(held.system.definition.save.dc, {value: 20}, "the item's own DC its text gives, not its user's");

  // A spell cast as a rest finishes is no Action (free and unlimited as one). Hold Monster aims at a creature, which an
  // automatic Trigger cannot (it would hold its own reader): it stays by hand, with nothing in its stead.
  const resting = convertItem({...book, system: {...book.system, activities: {a: {...book.system.activities.a,
    activation: {type: "longRest", override: true}, consumption: {targets: []}}}}}, own);
  assert.equal(resting.items.some(item => item.type === "action"), false);
  assert.equal(JSON.stringify(resting.items).includes("rest.completed"), false);
  assert.equal(resting.notes.includes("cast: Hold Monster is cast as a longRest finishes, which is by hand"), true);

  // A 2014 stat block's copy (no activities): the 2024 spell, cast as the copy is (its preparation and uses a day).
  const copy = (system, name="Hold Monster") => ({_id: "legacyHoldMon001", name, type: "spell", system: {source: legacy, level: 5,
    actionType: "save", activation: {type: "action", cost: 1}, save: {ability: "wis", scaling: "spell"},
    description: {value: "<p>Paralyzed for the duration.</p>"}, ...system}});
  const fiend = items => convertActor({_id: "testFiend0000001", name: "Test Fiend", type: "npc", system: {source: legacy, details: {cr: 10},
    abilities: {cha: {value: 20}}, attributes: {hp: {max: 100}, movement: {walk: "30"}, spellcasting: "cha"}, traits: {size: "lg"}}, items}, own);
  const [prepared] = fiend([copy({preparation: {mode: "prepared", prepared: false}, uses: {value: null, max: "", per: null}})]).actor.items;
  valid(prepared);
  assert.equal(prepared.name, "Hold Monster");
  assert.equal(prepared.system.definition.effects[0].repeatSave, "turnEnd");
  assert.deepEqual(prepared.system.definition.save.dc, {value: 17}, "8 + proficiency 4 + Charisma 5");
  assert.deepEqual(prepared.system.definition.configuration[0].cost.anyOf[0], [{capability: "spell-slot.5", amount: 1}], "a 5th-level slot or higher");

  const [innate] = fiend([copy({preparation: {mode: "innate"}, uses: {value: 3, max: "3", per: "day"}})]).actor.items;
  valid(innate);
  assert.equal(innate.system.definition.configuration, undefined, "no slot");
  assert.equal(innate.system.definition.costs.allOf.some(cost => cost.capability === "hold-monster"), true, "one of its uses");
  assert.deepEqual(innate.system.ruleElements[0].data.maximum, {type: "constant", value: 3});

  // A copy restricted to its caster is that spell on itself alone (gap F2): its restriction kept as its targeting.
  const [self] = fiend([copy({preparation: {mode: "innate"}}, "Hold Monster (Self Only)")]).actor.items;
  assert.deepEqual([self.name, self.system.definition.range, self.system.definition.targeting],
    ["Hold Monster (Self Only)", {type: "self"}, {type: "self"}]);
});

test("a paladin's auras are auras: Protection to saves, Courage and Devotion to conditions, for allies in range", () => {
  const feature = (id, identifier, name, effects=[]) => ({_id: id, name, type: "feat", img: "icons/svg/aura.svg", effects,
    system: {source: SRD, identifier, type: {value: "class"}, activities: {}}});
  const [protection] = convertItem(feature("testAuraProtect1", "aura-of-protection", "Aura of Protection", [{_id: "p", name: "Protected",
    transfer: true, statuses: [], changes: [{key: "system.bonuses.abilities.save", mode: 2, value: "@abilities.cha.mod"}]}])).items;
  const [aura] = protection.system.ruleElements;
  assert.deepEqual([aura.type, aura.data.affects, aura.data.radius.rows, aura.predicate], ["Aura", "allies", {1: 10, 18: 30},
    {missingCondition: "incapacitated"}]);
  assert.equal(protection.system.ruleElements.length, 1, "not its dnd5e effect, which gave the paladin alone the bonus");
  const [courage] = convertItem(feature("testAuraCourage1", "aura-of-courage", "Aura of Courage")).items;
  assert.deepEqual(courage.system.ruleElements[0].data.ruleElements[0].data, {conditions: ["frightened"]});
  // dnd5e gives each aura a utility activity with no activation: the aura is its rule, not a passive note.
  const withActivity = {...feature("testAuraCourage2", "aura-of-courage", "Aura of Courage"), system: {source: SRD, identifier: "aura-of-courage",
    type: {value: "class"}, activities: {a: activity("utility", {name: "Aura of Courage", activation: {type: ""}})}}};
  const converted = convertItem(withActivity).items;
  assert.deepEqual([converted.length, converted[0].system.ruleElements[0].type, converted[0].flags.wildpath.conversion.notes], [1, "Aura", []]);
});

test("class features' dnd5e changes: a critical range, Advantage on Initiative and Concentration, Hit Points", () => {
  const rules = changes => effectRules({name: "Feature", changes}).map(rule => [rule.type, rule.data]);
  assert.deepEqual(rules([{key: "flags.dnd5e.weaponCriticalThreshold", mode: 3, value: "19"}]),
    [["RollOutcome", {domains: ["attack.weapon"], outcome: "critical-range", widen: 1}]], "Improved Critical: one wider, so it stacks");
  assert.deepEqual(rules([{key: "system.attributes.init.roll.mode", mode: 2, value: "1"}]), [["RollMode", {domains: ["initiative"], mode: "advantage"}]]);
  assert.deepEqual(rules([{key: "system.attributes.concentration.roll.mode", mode: 2, value: "1"}]),
    [["RollMode", {domains: ["concentration"], mode: "advantage"}]], "Eldritch Mind");
  // A bonus or penalty on Concentration saves alone (Bladesong, Synaptic Static), not a ruleless note.
  // Each fixture's text is the change's value, added (mode 2) unless it says otherwise.
  const concentrationBonus = value => rules([{key: "system.attributes.concentration.bonuses.save", mode: 2, value}]);
  assertReads(concentrationBonus, {none: [], reads: [
    {name: "Bladesong", text: "@abilities.int.mod", expected: [["Modifier", {domains: ["concentration"], modifierType: "untyped",
      valueExpression: {type: "ability-modifier", ability: "intellect"}}]]},
    {name: "Synaptic Static", text: "-1d4", expected: [["Modifier", {domains: ["concentration"], modifierType: "untyped",
      valueExpression: {type: "subtract", left: {type: "constant", value: 0}, right: {type: "dice", number: 1, faces: 4}}}]]}
  ], misses: [{name: "a blank value", text: ""}]});
  const notes = [];
  assert.deepEqual(effectRules({name: "Feature", changes: [{key: "system.attributes.concentration.bonuses.save", mode: 5, value: "3"}]}, notes), []);
  assert.match(notes[0] ?? "", /not converted/u, "an override is not a bonus: noted");
  assert.deepEqual(rules([{key: "system.attributes.hp.bonuses.overall", mode: 2, value: "@classes.sorcerer.levels"}])[0][1].domains,
    ["resources.health.max"], "Draconic Resilience");
  assert.deepEqual(rules([{key: "system.attributes.hp.bonuses.level", mode: 2, value: "2"}])[0][1].valueExpression,
    {type: "multiply", terms: [{type: "constant", value: 2}, {type: "character-level"}]}, "2 per level");
});

test("Action Surge: an Action of its own, paid from its uses, for one more Action this turn", () => {
  const surge = {_id: "testActionSurge1", name: "Action Surge", type: "feat", img: "icons/svg/aura.svg", effects: [],
    system: {source: SRD, identifier: "action-surge", type: {value: "class"}, uses: {max: "1", recovery: [{period: "sr", type: "recoverAll"}]},
      activities: {a: activity("utility", {activation: {type: "special", override: false}})}}};
  const items = convertItem(surge).items;
  const action = items.find(item => item.type === "action");
  assert.deepEqual(action.system.definition.costs, {allOf: [{capability: "action-surge", amount: 1}]}, "no Action of its own");
  assert.deepEqual(action.system.definition.effects[0].ruleElements[0].data, {domains: ["resources.action.max"], modifierType: "untyped", value: 1});
  assert.deepEqual(action.system.definition.effects[0].duration, {value: 0, units: "turns", expiry: "turnEnd"});
  assert.equal(validateActionDefinition(action.system.definition).ok, true);
  assert.deepEqual(convertItem(surge).notes, [], "its blank activity is the Action, not a passive ability");
});

test("broken dnd5e effect data: a blank change is no change, and a status stored as \"[object Set]\" is read from the name", () => {
  assert.deepEqual(effectChanges({changes: [{key: "", value: "", type: "add"}, {key: "system.attributes.ac.bonus", value: "1", type: "add"}]})
    .map(change => change.key), ["system.attributes.ac.bonus"]);
  assert.deepEqual(effectStatuses({name: "Prone", statuses: ["[object Set]"]}), ["prone"]);
  assert.deepEqual(effectStatuses({name: "Charmed (Destructive)", statuses: ["[object Set]"]}), ["charmed"]);
  assert.deepEqual(effectStatuses({name: "Glowing", statuses: ["[object Set]"]}), [], "no condition in its name: none");
  assert.deepEqual(effectStatuses({name: "Anything", statuses: ["blinded"]}), ["blinded"], "good data is as it is");
});

test("an Item whose passive effect dnd5e left blank takes its skill roll mode from its text (Boots of Elvenkind)", () => {
  const boots = {_id: "testElvenBoots01", name: "Test Boots", type: "equipment", img: "icons/svg/item-bag.svg",
    effects: [{_id: "e1", name: "Test Boots", transfer: true, disabled: false, changes: [{key: "", value: "", type: "add"}]}],
    system: {source: SRD, identifier: "test-boots", type: {value: "wondrous"}, activities: {},
      description: {value: "<p>While you wear these boots, your steps make no sound. You also have Advantage on Dexterity (Stealth) checks.</p>"}}};
  const {items, notes} = convertItem(boots);
  const gear = items.find(item => item.type === "gear");
  assert.deepEqual(gear.system.ruleElements.map(rule => [rule.type, rule.data]),
    [["RollMode", {domains: ["check.stealth"], mode: "advantage"}]]);
  assert.deepEqual(notes, [], "no note for its blank change");
  const cloak = {...boots, _id: "testElvenCloak01", name: "Test Cloak", system: {...boots.system, identifier: "test-cloak", description: {value:
    "<p>While you wear this cloak, Wisdom (Perception) checks made to see you have Disadvantage, and you have Advantage on Dexterity (Stealth) checks.</p>"}}};
  const converted = convertItem(cloak);
  assert.deepEqual(converted.items.find(item => item.type === "gear").system.ruleElements.map(rule => [rule.data.domains, rule.data.mode]),
    [[["check.stealth"], "advantage"], [["perceived"], "disadvantage"]], "others' checks to perceive it: its `perceived` Disadvantage");
  assert.deepEqual(converted.notes, []);
  // A sentence of Advantage it still can't read is noted, not dropped.
  const odd = convertItem({...boots, _id: "testOddCloak0001", name: "Odd Cloak", system: {...boots.system, identifier: "odd-cloak", description: {value:
    "<p>While you wear this cloak, creatures that hear you have Disadvantage.</p>"}}});
  assert.match(odd.notes[0], /^text: "While you wear this cloak/u);
});

test("a change on a class's scale reads its table: Rage's damage (Strength-based), Unarmored Movement", () => {
  const table = (owner, rows) => Object.defineProperty(rows, "key", {value: {type: "class-level", class: owner}, enumerable: false});
  const scales = {"barbarian.rage-damage": table("barbarian", {1: 2, 9: 3, 16: 4}), "monk.unarmored-movement": table("monk", {2: 10, 6: 15})};
  const [rage] = effectRules({name: "Rage", changes: [{key: "system.bonuses.mwak.damage", mode: 2, value: "+ @scale.barbarian.rage-damage"}]}, [], {scales});
  assert.deepEqual([rage.type, rage.data.valueExpression.rows, rage.predicate], ["Modifier", {1: 2, 9: 3, 16: 4}, {tagsAll: ["might"]}]);
  const [move] = effectRules({name: "Unarmored Movement", changes: [{key: "system.attributes.movement.walk", mode: 2,
    value: "@scale.monk.unarmored-movement"}]}, [], {scales});
  assert.deepEqual([move.data.domains, move.data.valueExpression.rows], [["resources.movement.max"], {2: 10, 6: 15}]);
});

test("Wild Shape: a Bonus Action, its transformation by the 2014 rules (limits, the Beast's Hit Points), and a Revert", () => {
  const wildShape = {_id: "testWildShape001", name: "Wild Shape", type: "feat", img: "icons/svg/aura.svg", effects: [],
    system: {source: SRD, identifier: "wild-shape", type: {value: "class"}, uses: {max: "@scale.druid.wild-shape-uses",
      recovery: [{period: "lr", type: "recoverAll"}, {period: "sr", type: "formula", formula: "1"}]},
      activities: {a: activity("transform", {activation: {type: "bonus", override: false}, consumption: {targets: [{type: "itemUses", value: "1"}]},
        transform: {preset: "wildshape", identifier: "druid"}, profiles: [{cr: "0.25", movement: ["fly"], level: {min: null, max: 3}}]})}}};
  const beasts = [{uuid: "Compendium.x.Actor.wolf", name: "Wolf", cr: 0.25}, {uuid: "Compendium.x.Actor.bear", name: "Brown Bear", cr: 1},
    {uuid: "Compendium.x.Actor.mammoth", name: "Mammoth", cr: 6}];
  const [shape, revert] = convertItem(wildShape, {beasts}).items;
  const {transform, configuration, costs} = shape.system.definition;
  assert.deepEqual(costs.allOf.map(cost => cost.capability), ["bonus-action", "wild-shape"]);
  assert.deepEqual(configuration.find(choice => choice.id === "form").options.map(option => option.label), ["Wolf (CR 0.25)", "Brown Bear (CR 1)"]);
  assert.deepEqual(transform.limits.rows, {2: {cr: 0.25, fly: false, swim: false}, 4: {cr: 0.5, fly: false, swim: true},
    8: {cr: 1, fly: true, swim: true}});
  assert.equal(transform.temporaryHealth, "form");
  assert.equal(transform.status, "wild-shape", "its creature's status while the form lasts (Q58)");
  assert.deepEqual(shape.system.ruleElements.find(rule => rule.type === "GrantResource").data,
    {resourceId: "wild-shape", label: "Wild Shape", maximum: {type: "constant", value: 2}, recovery: "shortRest"});
  assert.equal(validateActionDefinition(shape.system.definition).ok, true);
  assert.deepEqual([revert.name, revert.system.definition.transform], ["Wild Shape (Revert)", {revert: true}]);
});

test("Divine Smite: the 2024 spell on its own melee hit; Paladin's Smite brings the 2014 one and its free cast", () => {
  const damage = number => ({parts: [{number, denomination: 8, types: ["radiant"], scaling: {mode: "whole", number: 1}}]});
  const smite = {_id: "testDivineSmite1", name: "Divine Smite", type: "spell", img: "icons/svg/sun.svg", effects: [],
    system: {source: SRD, identifier: "divine-smite", level: 1, school: "evo", properties: ["vocal"], activation: {type: "bonus"},
      activities: {a: activity("damage", {name: "Cast", activation: {type: "bonus", override: false}, damage: damage(2), consumption: {scaling: {allowed: true}}}),
        b: activity("damage", {name: "Unholy Creature Damage", activation: {type: "bonus", override: false}, damage: damage(3), consumption: {scaling: {allowed: true}}})}}};
  const [plain, unholy] = convertItem(smite).items;
  assert.deepEqual([plain.name, unholy.name], ["Divine Smite", "Divine Smite (Undead or Fiend)"]);
  const {definition} = plain.system;
  assert.deepEqual([definition.tags, definition.costs.allOf.map(cost => cost.capability), definition.targeting.type],
    [["spell", "school:evocation", "spell:divine-smite", "component:verbal", "damage:radiant", "smite"], ["bonus-action"], "single"]);
  assert.deepEqual(Object.keys(definition.configuration[0].levelByResourceId).slice(-2), ["spell-slot.9", "paladins-smite"]);
  const unholyType = {oneOf: {path: "targetType", values: ["undead", "fiend"]}};
  assert.deepEqual(plain.system.ruleElements.find(rule => rule.type === "Trigger").data, {kind: "reaction", event: "attack.hit",
    match: {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["melee"], notTagsAny: ["spell"]}, triggerPredicate: {not: unholyType}, ownTurn: true});
  assert.deepEqual(unholy.system.ruleElements.find(rule => rule.type === "Trigger").data.triggerPredicate, unholyType,
    "the Undead or Fiend one only on such a creature");
  assert.equal(unholy.system.definition.damage[0].expression.number, 3);
  assert.equal(validateActionDefinition(definition).ok, true);

  const feature = {_id: "testPaladinSmite", name: "Paladin's Smite", type: "feat", img: "icons/svg/sun.svg", effects: [],
    system: {source: SRD, identifier: "paladins-smite", type: {value: "class"}, activities: {}}};
  const [text, free, freeUnholy] = convertItem(feature).items;
  assert.deepEqual(text.system.ruleElements.map(rule => rule.data), [{resourceId: "paladins-smite", label: "Paladin's Smite",
    maximum: 1, recovery: "longRest"}], "its free cast, once per Long Rest");
  assert.deepEqual([free.name, freeUnholy.name], ["Paladin's Smite", "Paladin's Smite (Undead or Fiend)"]);
  assert.deepEqual([free.system.definition.costs, free.system.definition.tags], [{allOf: []}, ["spell", "spell:divine-smite", "smite"]]);
  assert.deepEqual(Object.values(free.system.definition.configuration[0].levelByResourceId), [1, 2, 3, 4, 1], "5d8 at most");
  assert.equal(free.system.ruleElements[0].data.onlyWithoutOtherSlotSpell, true);
  assert.deepEqual([free, freeUnholy].map(item => item.system.ruleElements[0].data.triggerPredicate), [{not: unholyType}, unholyType],
    "each only on its kind of creature, as the 2024 spell's");
  assert.equal(free.system.ruleElements[0].data.ownTurn, undefined, "it takes no action, so on any turn");
  assert.equal(freeUnholy.system.definition.damage[0].expression.number, 3);
  assert.equal(validateActionDefinition(free.system.definition).ok, true);
});

test("Temporary Hit Points are healing of their own type (False Life)", () => {
  const life = {_id: "testFalseLife001", name: "False Life", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "false-life", level: 1, preparation: {mode: "prepared"}, properties: ["vocal"], activation: {type: "action"},
      range: {units: "self"}, target: {affects: {type: "self"}, template: {}},
      activities: {a: activity("heal", {healing: {number: 2, denomination: 4, bonus: "4", types: ["temphp"]}})}}};
  const [spell] = convertItem(life).items;
  assert.deepEqual(spell.system.definition.healing.map(row => row.healingType), ["temporary"]);
  assert.equal(spell.flags.wildpath.conversion.notes.some(note => /temporary/i.test(note)), false);
});

test("a revival ends Dead, heals what its text says, and is not left by hand", () => {
  const cast = (identifier, own) => convertItem({_id: "testRevival00001", name: identifier, type: "spell", img: "", effects: [], system: {source: SRD,
    identifier, level: 5, properties: ["vocal"], activation: {type: "action"}, range: {units: "touch"},
    target: {affects: {type: "creature", count: 1}, template: {}}, activities: {a: own}}}).items[0];
  const ended = item => item.system.definition.effects.map(effect => [effect.conditionId, effect.levels]);
  const revivify = cast("revivify", activity("damage", {damage: {parts: [{types: ["healing"], custom: {enabled: true, formula: "1"}}]}}));
  assert.deepEqual([ended(revivify), revivify.system.definition.healing[0].expression.value], [[["dead", -1]], 1], "dnd5e's damage of the type healing heals");
  assert.deepEqual([revivify.system.definition.damage, revivify.system.definition.tags.includes("damage:healing")], [undefined, false]);
  for ( const identifier of ["resurrection", "true-resurrection"] ) {
    const item = cast(identifier, activity("utility"));
    assert.deepEqual(ended(item), [["dead", -1], ["poisoned", -1]]);
    assert.equal(item.system.definition.healing[0].expression.value, 1000, "all its Hit Points");
    assert.deepEqual(item.flags.wildpath.conversion.notes, []);
    assert.equal(validateActionDefinition(item.system.definition).ok, true);
  }
});

test("every revival in the SRD packs ends Dead and heals, a creature's own cast too", () => {
  const found = ["srd-items", "srd-creatures"].flatMap(packDocuments).flatMap(document => [document, ...(document.items ?? [])])
    .map(item => item.system?.definition).filter(definition => definition?.tags?.some(tag => /^spell:(revivify|raise-dead|(true-)?resurrection)$/u.test(tag)));
  assert.equal(found.length, 11);
  for ( const definition of found ) {
    assert.ok(definition.effects.some(effect => (effect.conditionId === "dead") && (effect.levels === -1)), definition.label);
    assert.ok(definition.healing?.length && !definition.damage, definition.label);
    assert.equal(definition.configuration?.some(entry => entry.id === "effect-choice") ?? false, false, "every day of its sickness lands");
    assert.equal(validateActionDefinition(definition).ok, true, definition.label);
  }
});

test("spells that end conditions: Lesser Restoration's choice of four, Heal's three, Lay on Hands' Remove Poison only", () => {
  const spell = (id, identifier, name, activities, level=2) => ({_id: id, name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier, level, preparation: {mode: "prepared"}, properties: ["vocal"], activation: {type: "action"},
      range: {units: "touch"}, target: {affects: {type: "creature", count: 1}, template: {}}, activities}});
  const [lesser] = convertItem(spell("testLesserResto1", "lesser-restoration", "Lesser Restoration", {a: activity("utility")})).items;
  const {effects, configuration} = lesser.system.definition;
  assert.deepEqual(effects.map(effect => [effect.conditionId, effect.levels]),
    [["blinded", -1], ["deafened", -1], ["paralyzed", -1], ["poisoned", -1]]);
  const choice = configuration.find(entry => entry.id === "effect-choice");
  assert.deepEqual([choice.label, choice.options.map(option => option.label)], ["Condition", ["Blinded", "Deafened", "Paralyzed", "Poisoned"]]);
  assert.deepEqual(lesser.flags.wildpath.conversion.notes, []);
  assert.equal(validateActionDefinition(lesser.system.definition).ok, true);

  const [heal] = convertItem(spell("testHealSpell001", "heal", "Heal", {a: activity("heal", {healing: {number: 70, bonus: ""}})}, 6)).items;
  assert.deepEqual(heal.system.definition.effects.map(effect => effect.conditionId), ["blinded", "deafened", "poisoned"]);
  assert.equal(heal.system.definition.configuration.some(entry => entry.id === "effect-choice"), false, "Heal ends all three");

  const hands = {_id: "testLayOnHands01", name: "Lay on Hands", type: "feat", img: "icons/svg/heal.svg", effects: [],
    system: {source: SRD, identifier: "lay-on-hands", activation: {type: "bonus"}, range: {units: "touch"}, target: {affects: {}, template: {}},
      activities: {a: activity("heal", {healing: {number: 5, bonus: ""}}), b: activity("utility", {_id: "actpoison", name: "Remove Poison"})}}};
  const [healing, poison] = convertItem(hands).items;
  assert.equal(healing.system.definition.effects, undefined, "its healing ends nothing");
  assert.deepEqual(poison.system.definition.effects.map(effect => [effect.conditionId, effect.levels]), [["poisoned", -1]]);
  assert.deepEqual([poison.system.definition.range.type, poison.system.definition.targeting.type], ["touch", "single"], "a touched creature");
  const restoring = {_id: "testRestoringT01", name: "Restoring Touch", type: "feat", img: "icons/svg/heal.svg", effects: [],
    system: {source: SRD, identifier: "restoring-touch", activities: {a: activity("utility", {activation: {type: "bonus"}})}}};
  const [feature, ...rest] = convertItem(restoring).items;
  assert.deepEqual([feature.type, rest.length, feature.flags.wildpath.choiceFor.identifier], ["feature", 0, "lay-on-hands"],
    "a choice on Lay on Hands, not an Action of its own");
});

test("a feature spending another feature's uses spends that feature's pool (Channel Divinity's options, Land's Aid's Wild Shape)", () => {
  const names = nameIndex([{_id: "phbclcChannelDiv", name: "Channel Divinity", type: "feat", system: {identifier: "channel-divinity-cleric",
    uses: {max: "@scale.cleric.channel-divinity"}}},
    {_id: "phbdrdWildShape0", name: "Wild Shape", type: "feat", system: {identifier: "wild-shape"}}]);
  const spending = (id, target) => ({_id: id, name: id, type: "feat", img: "icons/svg/sun.svg", effects: [],
    system: {source: SRD, identifier: id, type: {value: "class"}, uses: {max: "", recovery: []},
      activities: {a: activity("heal", {activation: {type: "action", override: false}, consumption: {targets: [{type: "itemUses", value: "1", target}]},
        healing: {number: 1, denomination: 6, types: ["healing"]}})}}});
  for ( const [target, pool] of [["feat:channel-divinity-cleric", "channel-divinity-cleric"],
    ["Compendium.dnd5e.classes24.Item.phbclcChannelDiv", "channel-divinity-cleric"], ["Compendium.dnd5e.classes24.Item.phbdrdWildShape0", "wild-shape"]] ) {
    const [item] = convertItem(spending("preserve", target), {names}).items;
    assert.deepEqual(item.system.definition.costs.allOf.map(cost => cost.capability), ["action", pool]);
    assert.deepEqual(item.system.ruleElements.filter(rule => rule.type === "GrantResource"), [], "the spent feature grants the pool");
  }
});

test("a Tasha's option spending a 2014 class feature's uses spends the 2024 pool (Ki is Monk's Focus)", () => {
  const spending = target => ({_id: "testLegacyPool01", name: "Option", type: "feat", img: "icons/svg/sun.svg", effects: [],
    system: {source: SRD, identifier: "option", type: {value: "class"}, uses: {max: "", recovery: []},
      activities: {a: activity("utility", {activation: {type: "bonus", override: false},
        consumption: {targets: [{type: "itemUses", value: "1", target: `Compendium.dnd5e.classfeatures.Item.${target}`}]}})}}});
  for ( const [target, pool] of [["10b6z2W1txNkrGP7", "monk-s-focus"], ["8M7uOPhbTxoxxJSo", "channel-divinity-paladin"],
    ["YpiLQEKGalROn7iJ", "channel-divinity-cleric"]] ) {
    const [item] = convertItem(spending(target), {names: {}}).items;
    assert.deepEqual(item.system.definition.costs.allOf, [{capability: "bonus-action", amount: 1}, {capability: pool, amount: 1}]);
    assert.equal(item.flags.wildpath.conversion.notes.some(note => note.startsWith("consumption:")), false);
  }
  // Its own uses, which its activity leaves alone, still limit it (Hand of Ultimate Mercy once a long rest; a Rhythm-Maker's
  // Drum once a dawn, giving back Bardic Inspiration).
  const limited = (value, target) => {
    const option = spending(target);
    option.system.uses = {max: "1", recovery: [{period: "lr", type: "recoverAll"}]};
    option.system.activities.a.consumption.targets[0].value = value;
    return convertItem(option, {names: {}}).items.find(item => item.type === "action").system.definition;
  };
  assert.deepEqual(limited("1", "10b6z2W1txNkrGP7").costs.allOf.map(cost => cost.capability), ["bonus-action", "monk-s-focus", "option"]);
  const drum = limited("-1", "hpLNiGq7y67d2EHA");
  assert.deepEqual([drum.costs.allOf.map(cost => cost.capability), drum.restores.map(entry => entry.resourceId)],
    [["bonus-action", "option"], ["bardic-inspiration"]]);
  // More points chosen when used (Bastion of Law's 1 to 5) are by hand, and say so.
  const bastion = spending("LBKChJY5n02Afhnq");
  bastion.system.activities.a.consumption = {scaling: {allowed: true, max: "5"},
    targets: [{...bastion.system.activities.a.consumption.targets[0], scaling: {mode: "amount", formula: ""}}]};
  assert.deepEqual(convertItem(bastion, {names: {}}).items[0].flags.wildpath.conversion.notes
    .filter(note => note.startsWith("consumption:")), ["consumption: itemUses 1 spent; more chosen is by hand"]);
  // A 2014 Seeking Spell's reroll is 2 Sorcery Points, not the 2024 one's 1.
  const seeking = spending("LBKChJY5n02Afhnq");
  seeking.system.identifier = "seeking-spell";
  seeking.system.activities.a.consumption.targets[0].value = "2";
  assert.deepEqual(convertItem(seeking, {names: {}}).items[0].flags.wildpath.testOffer,
    {tests: ["attack"], reroll: true, tagsAll: ["spell"], pool: "font-of-magic", amount: 2});
});

test("a 2014-era enchantment with only a numeric mode (Tasha's Enhanced Weapon) gives its magic bonus", () => {
  const infusion = {_id: "testEnhancedWea1", name: "Enhanced Weapon", type: "feat", img: "icons/svg/sword.svg",
    effects: [{_id: "enhancedwpn00001", name: "Enhanced Weapon", type: "enchantment", transfer: false, disabled: false,
      changes: [{key: "system.magicalBonus", mode: 2, value: "1"}]}],
    system: {source: SRD, identifier: "enhanced-weapon", type: {value: "class", subtype: "artificerInfusion"}, uses: {max: "", recovery: []},
      activities: {a: activity("enchant", {activation: {type: "longRest", override: false}, restrictions: {type: "weapon"},
        effects: [{_id: "enhancedwpn00001"}]})}}};
  const [item] = convertItem(infusion).items;
  assert.deepEqual(item.system.definition.enchant.effects[0].ruleElements.map(rule => [rule.type, rule.data.domains, rule.data.value]),
    [["Modifier", ["attack"], 1], ["Modifier", ["damage"], 1]]);
  assert.equal(item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated (enchant)")), false);
  // Its lone weapon enchantment has an activation of its own (`longRest`): no template, so no limit of one Item.
  assert.equal(item.system.definition.enchant.limit, undefined);
});

test("a concentration spell that sustains nothing converted has its caster concentrate for its duration (Fog Cloud)", () => {
  const fog = {_id: "testFogCloud0001", name: "Fog Cloud", type: "spell", img: "icons/svg/cloud.svg", effects: [],
    system: {source: SRD, identifier: "fog-cloud", level: 1, school: "con", properties: ["vocal", "somatic", "concentration"],
      duration: {value: "1", units: "hour"}, activities: {a: activity("utility", {duration: {override: false}})}}};
  const [item] = convertItem(fog).items;
  assert.deepEqual(item.system.definition.concentration, {duration: {value: 1, units: "hours"}});
  assert.equal(validateActionDefinition(item.system.definition).ok, true);
  assert.ok(item.flags.wildpath.conversion.notes.includes("concentration: its caster concentrates; what it sustains is by hand"));
  const plain = {...fog, _id: "testMinorIllus01", system: {...fog.system, identifier: "minor", properties: ["vocal"]}};
  assert.equal(convertItem(plain).items[0].system.definition.concentration, undefined, "not a concentration spell");
});

test("Stunning Strike: offered once a turn on its own melee hit, 1 Focus Point, Stunned on a failed save until the monk's next turn", () => {
  const names = nameIndex([{_id: "phbmnkMonksFocus", name: "Monk's Focus", type: "feat", system: {identifier: "monks-focus"}}]);
  const stunning = {_id: "testStunningStr1", name: "Stunning Strike", type: "feat", img: "icons/svg/daze.svg", effects: [],
    system: {source: SRD, identifier: "stunning-strike", type: {value: "class"}, uses: {max: "", recovery: []},
      activities: {a: activity("save", {activation: {type: "", override: false},
        consumption: {targets: [{type: "itemUses", value: "1", target: "Compendium.dnd5e.classes24.Item.phbmnkMonksFocus"}]},
        save: {ability: ["con"], dc: {calculation: "wis", formula: ""}}})}}};
  const [item] = convertItem(stunning, {names}).items;
  const {definition} = item.system;
  assert.deepEqual(definition.costs.allOf, [{capability: "monk-s-focus", amount: 1}], "no action, a Focus Point");
  assert.deepEqual(definition.effects[0], {id: "effect-1", type: "condition", conditionId: "stunned", saveOutcomePolicy: "failure",
    duration: {value: 1, units: "rounds", expiry: "sourceTurnStart"}});
  assert.deepEqual([definition.effects[1].saveOutcomePolicy, definition.effects[1].endsWhen, definition.effects[1].ruleElements[0].data],
    ["success", "attacked", {domains: ["attacked"], mode: "advantage"}], "a success: Advantage on the next attack against it");
  assert.deepEqual([definition.effects[2].saveOutcomePolicy, definition.effects[2].ruleElements[0].data.domains,
    definition.effects[2].ruleElements[0].data.value], ["success", ["speed.multiplier"], 0.5], "and its Speed halved");
  assert.equal(definition.targeting.type, "single");
  const trigger = item.system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual([trigger.event, trigger.match.sourceTokenId, trigger.once], ["attack.hit", "{self}", "turn"]);
  assert.equal(validateActionDefinition(definition).ok, true);
});

test("Jack of All Trades and Remarkable Athlete: dnd5e's flags as WildPath rules", () => {
  const flagged = (id, key) => ({_id: id, name: id, type: "feat", img: "icons/svg/sun.svg", system: {source: SRD, identifier: id, type: {value: "class"},
    activities: {}}, effects: [{_id: `${id}eff`, name: id, transfer: true, disabled: false, changes: [{key, mode: 5, value: "1"}]}]});
  const [jack] = convertItem(flagged("jack", "flags.dnd5e.jackOfAllTrades")).items;
  assert.deepEqual(jack.system.ruleElements[0].data.domains, ["check.unproficient"]);
  assert.deepEqual(valueExpressions.evaluateValueExpression(jack.system.ruleElements[0].data.valueExpression,
    {actorSystem: {proficiencyBonus: 3}}).value, 1, "half of 3, rounded down");
  const [talent] = convertItem(flagged("talent", "flags.dnd5e.reliableTalent")).items;
  assert.deepEqual(talent.system.ruleElements[0].data, {domains: ["check.proficient"], outcome: "minimum-natural", threshold: 10});
  const [athlete] = convertItem(flagged("remarkable-athlete", "flags.dnd5e.remarkableAthlete")).items;
  assert.deepEqual(athlete.system.ruleElements[0], {schemaVersion: 1, id: "remarkable-athlete-1", type: "RollMode",
    data: {domains: ["initiative", "check.athletics"], mode: "advantage"}});
  const [nimble] = convertItem(flagged("halfling-nimbleness", "flags.dnd5e.halflingNimbleness")).items;
  assert.deepEqual(nimble.system.ruleElements[0].data, {domains: ["occupancy.pass.larger"], modifierType: "untyped", value: 1});
  assert.deepEqual(nimble.flags.wildpath.conversion.notes, []);
});

test("dnd5e's marked status: attack rolls against its creature have Advantage; only the next one when its text says so (Guiding Bolt)", () => {
  const bolt = (text) => ({_id: "testGuidingBolt1", name: "Guiding Bolt", type: "spell", img: "icons/svg/sun.svg",
    effects: [{_id: "markedEffect0001", name: "Guiding Bolt", statuses: ["marked"], changes: [], transfer: false, disabled: false, duration: {}}],
    system: {source: SRD, identifier: "guiding-bolt", level: 1, school: "evo", description: {value: text},
      activities: {a: activity("attack", {attack: {type: {value: "ranged", classification: "spell"}}, effects: [{_id: "markedEffect0001"}],
        damage: {parts: [{number: 4, denomination: 6, types: ["radiant"]}]}})}}});
  const next = convertItem(bolt("<p>The next attack roll made against it before the end of your next turn has Advantage.</p>")).items[0];
  const [effect] = next.system.definition.effects;
  assert.deepEqual(effect.ruleElements.at(-1).data, {domains: ["attacked"], mode: "advantage"});
  assert.deepEqual([effect.endsWhen, effect.duration], ["attacked", {value: 1, units: "rounds", expiry: "sourceTurnEnd"}]);
  assert.ok(!next.flags.wildpath.conversion.notes.some(note => note.includes("marked")));
  const lasting = convertItem(bolt("<p>Attack rolls against it have Advantage.</p>")).items[0].system.definition.effects[0];
  assert.equal(lasting.endsWhen, undefined, "every attack against it, for as long as it lasts");
});

test("weapon enchantments: Sacred Weapon (no longer passive) and Shillelagh pick a weapon; a rider attack is not an Action", () => {
  const names = nameIndex([{_id: "phbpdnChannelDiv", name: "Channel Divinity", type: "feat", system: {identifier: "channel-divinity-paladin",
    uses: {max: "@scale.paladin.channel-divinity"}}}]);
  const sacred = {_id: "testSacredWeap01", name: "Sacred Weapon", type: "feat", img: "icons/svg/sun.svg", effects: [],
    system: {source: SRD, identifier: "sacred-weapon", type: {value: "class"}, uses: {max: "", recovery: []},
      activities: {a: activity("enchant", {activation: {type: "special", override: false},
        consumption: {targets: [{type: "itemUses", value: "1", target: "feat:channel-divinity-paladin"}]},
        duration: {units: "minute", value: "10", override: false}})}}};
  const [item] = convertItem(sacred, {names}).items;
  const {definition} = item.system;
  assert.deepEqual(definition.costs.allOf.map(cost => cost.capability), ["channel-divinity-paladin"]);
  assert.deepEqual(definition.configuration.map(choice => [choice.id, choice.optionsFrom]), [["weapon", {type: "weapons"}]]);
  assert.deepEqual([definition.effects[0].duration, definition.effects[0].ruleElements[0].predicate],
    [{value: 10, units: "minutes"}, {tagsAny: ["weapon:{{weapon}}"]}]);
  const shillelagh = {_id: "testShillelagh01", name: "Shillelagh", type: "spell", img: "icons/svg/oak.svg", effects: [],
    system: {source: SRD, identifier: "shillelagh", level: 0, school: "trs", duration: {value: "1", units: "minute"},
      activities: {a: activity("enchant", {name: "Imbue Weapon", activation: {type: "bonus", override: false}}),
        b: activity("attack", {name: "Spellcasting Attack", attack: {type: {value: "melee", classification: "weapon"}}})}}};
  const converted = convertItem(shillelagh).items;
  assert.equal(converted.length, 1, "its Spellcasting Attack is the weapon's own, now");
  assert.deepEqual(converted[0].system.definition.configuration.at(-1).optionsFrom, {type: "weapons", melee: true, bases: ["club", "quarterstaff"]});
  assert.equal(validateActionDefinition(converted[0].system.definition).ok, true);
  // "You touch a nonmagical weapon" (Magic Weapon): a nonmagical one only (Q109).
  const magicWeapon = convertItem({...shillelagh, _id: "testMagicWeapon1", name: "Magic Weapon", system: {...shillelagh.system,
    identifier: "magic-weapon", level: 2, description: {value: "<p>You touch a nonmagical weapon. Until the spell ends, that weapon becomes a magic weapon.</p>"},
    activities: {a: activity("enchant", {activation: {type: "bonus", override: false}})}}}).items[0];
  assert.deepEqual(magicWeapon.system.definition.configuration.at(-1).optionsFrom, {type: "weapons", magical: false});
  // "becomes a magic weapon": its effect makes the weapon magical while it lasts; Shillelagh's (2024) does not.
  assert.deepEqual([magicWeapon.system.definition.effects[0].magicWeapon, converted[0].system.definition.effects[0].magicWeapon],
    ["{{weapon}}", undefined]);
});

test("Reckless Attack: a free Action whose effect (reckless) gives Advantage on Strength attacks and on attacks against it", () => {
  const reckless = {_id: "testReckless0001", name: "Reckless Attack", type: "feat", img: "icons/svg/fire.svg",
    effects: [{_id: "recklessEff00001", name: "Reckless", changes: [], transfer: false, disabled: false}],
    system: {source: SRD, identifier: "reckless-attack", type: {value: "class"}, uses: {max: "", recovery: []}, activities: {}}};
  const [, action] = convertItem(reckless).items;
  const {definition} = action.system;
  assert.deepEqual([definition.costs, definition.effects[0].slug, definition.effects[0].ruleElements.map(rule => rule.data)],
    [{allOf: []}, "reckless", [{domains: ["attack.might"], mode: "advantage"}, {domains: ["attacked"], mode: "advantage"}]]);
  assert.equal(validateActionDefinition(definition).ok, true);
});

test("Cunning Strike: Poison, Trip and Withdraw, each offered when Sneak Attack is in the hit and paid with one of its d6s", () => {
  const cunning = {_id: "testCunningStr01", name: "Cunning Strike", type: "feat", img: "icons/svg/dagger.svg",
    effects: [{_id: "poisonedEffect01", name: "Cunning Strike: Poisoned", statuses: ["poisoned"], changes: [], transfer: false, disabled: false},
      {_id: "trippedEffect001", name: "Cunning Strike: Tripped", statuses: ["prone"], changes: [], transfer: false, disabled: false}],
    system: {source: SRD, identifier: "cunning-strike", type: {value: "class"}, uses: {max: "", recovery: []},
      description: {value: "<p>Poison. The target repeats the save at the end of each of its turns, ending the effect on itself on a success.</p>"},
      activities: {
        a: activity("save", {_id: "actpoison", name: "Poison", activation: {type: "", override: false}, effects: [{_id: "poisonedEffect01"}],
          save: {ability: ["con"], dc: {calculation: "dex", formula: ""}}}),
        b: activity("save", {_id: "acttrip", name: "Trip", activation: {type: "", override: false}, effects: [{_id: "trippedEffect001"}],
          save: {ability: ["dex"], dc: {calculation: "dex", formula: ""}}}),
        c: activity("damage", {_id: "actcunning", name: "Cunning Sneak Attack", activation: {type: "", override: false}}),
        d: activity("utility", {_id: "actwithdraw", name: "Withdraw", activation: {type: "", override: false}})}}};
  const items = convertItem(cunning).items.filter(item => item.type === "action");
  assert.deepEqual(items.map(item => item.name), ["Cunning Strike (Poison)", "Cunning Strike (Trip)", "Cunning Strike (Withdraw)"]);
  for ( const item of items ) {
    const trigger = item.system.ruleElements.find(rule => rule.type === "Trigger").data;
    assert.deepEqual([trigger.match.tagsAll, trigger.once, trigger.onceKey], [["extra:sneak-attack"], "turn", "cunning-strike"]);
    assert.deepEqual(trigger.uses.rows, {1: 1, 11: 2}, "two at rogue level 11");
    assert.deepEqual(item.system.definition.rider, {forgoDice: {ruleId: "sneak-attack", dice: 1}});
    assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);
  }
  const [poison, trip, withdraw] = items.map(item => item.system.definition);
  assert.deepEqual([poison.effects[0].conditionId, poison.effects[0].repeatSave], ["poisoned", "turnEnd"]);
  assert.deepEqual([trip.effects[0].conditionId, trip.effects[0].repeatSave], ["prone", undefined], "Prone repeats nothing");
  assert.deepEqual([withdraw.targeting.type, withdraw.effects[0].slug], ["self", "disengaged"]);
});

test("Brutal Strike: its own Actions, a reckless Strength attack's rider and two blows", () => {
  const brutal = {_id: "testBrutalStrk01", name: "Brutal Strike", type: "feat", img: "icons/svg/fire.svg", effects: [],
    system: {source: SRD, identifier: "brutal-strike", type: {value: "class"}, uses: {max: "", recovery: []},
      activities: {a: activity("damage", {activation: {type: "special", override: false}})}}};
  const items = convertItem(brutal, {scales: {"barbarian.brutal-strike": {9: {number: 1, faces: 10}, 17: {number: 2, faces: 10}}}}).items;
  assert.deepEqual(items.map(item => [item.type, item.name]), [["feature", "Brutal Strike"], ["action", "Brutal Strike"],
    ["action", "Brutal Strike (Forceful Blow)"], ["action", "Brutal Strike (Hamstring Blow)"]]);
  const [, strike, forceful, hamstring] = items;
  const trigger = strike.system.ruleElements[0].data;
  assert.deepEqual([trigger.event, trigger.whileStatus, trigger.once], ["action.declared", "reckless", "turn"]);
  // It forgoes Advantage only (Q51), on a roll with no source of Disadvantage (Q112 default).
  assert.deepEqual([strike.system.definition.rider.forgoRollMode, strike.system.definition.rider.rollMode, strike.system.definition.rider.tags],
    ["advantage", undefined, ["brutal-strike"]]);
  assert.deepEqual(trigger.triggerPredicate.all.map(entry => [entry.equals.path, entry.equals.value]), [["event.data.attackRollMode", "advantage"],
    ["event.data.attackDisadvantaged", false], ["event.data.attackAbility", "might"]]);
  assert.deepEqual(forceful.system.definition.rider.push, {distance: 15});
  assert.deepEqual([forceful.system.ruleElements[0].data.onceKey, hamstring.system.ruleElements[0].data.match.tagsAll],
    ["brutal-blow", ["brutal-strike"]]);
  assert.equal(hamstring.system.definition.effects[0].ruleElements[0].data.value, -15);
  for ( const item of [strike, forceful, hamstring] ) assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);
});

test("an attack's \"one of the following effects:\" with an effect for only some: each its user's choice, the first that keeps one preselected", () => {
  // A Warrior Commander's Greatsword (Q65, Q122): Sap or Maneuver, Sap only when chosen.
  const sap = {_id: "testSapEffect001", name: "Disadvantage", changes: [], duration: {}, transfer: false,
    description: "<p>The target has Disadvantage on its next attack roll before the start of the attacking creature’s next turn.</p>"};
  const sword = text => convertItem({...weapon, _id: "testGreatsword01", name: "Greatsword", effects: [sap], system: {...weapon.system,
    description: {value: text}, activities: {a: {...weapon.system.activities.a, effects: [{_id: sap._id}]}}}}).items[0].system.definition;
  const listed = sword("<p>Hit: 12 Slashing damage. The commander also creates one of the following effects:</p><p class=\"feature-trait\"><em>"
    + "<strong>Sap</strong></em>. The target has Disadvantage on its next attack roll before the start of the commander's next turn.</p>"
    + "<p class=\"feature-trait\"><em><strong>Maneuver</strong></em>. One ally who can see the commander can take a Reaction to move.</p>");
  const choice = listed.configuration.find(entry => entry.id === "effect-choice");
  assert.deepEqual([choice.options.map(option => option.label), choice.defaultValue, choice.effects],
    [["Sap", "Maneuver"], "effect-option-1", [{type: "keepEffect", effectIds: ["effect-1"], keep: {"effect-option-1": ["effect-1"],
      "effect-option-2": []}}]]);
  assert.equal(validateActionDefinition(listed).ok, true);
  assert.equal((sword("<p>Hit: 12 Slashing damage, and the target has Disadvantage on its next attack roll.</p>").configuration ?? [])
    .some(entry => entry.id === "effect-choice"), false, "a Greatsword without the list: its effect on every hit");
});

test("summons chosen by Challenge Rating (Find Familiar) and counted by formula (Animate Dead) or by creature (Dancing Lights)", () => {
  const creatures = {mmSkeleton000000: "Compendium.x.Actor.skeleton", mmZombie00000000: "Compendium.x.Actor.zombie",
    tinyLight: "Compendium.x.Actor.tiny", mediumLight: "Compendium.x.Actor.medium"};
  const beasts = [{uuid: "Compendium.x.Actor.owl", name: "Owl", cr: 0}, {uuid: "Compendium.x.Actor.bat", name: "Bat", cr: 0},
    {uuid: "Compendium.x.Actor.wolf", name: "Wolf", cr: 0.25}];
  const spell = (id, name, level, summon, profiles) => ({_id: id, name, type: "spell", img: "icons/svg/aura.svg", effects: [],
    system: {source: SRD, identifier: name.toLowerCase().replace(/ /g, "-"), level, school: "con", activities: {a: activity("summon", {summon, profiles})}}});
  const [familiar] = convertItem(spell("testFamiliar0001", "Find Familiar", 1, {mode: "cr"},
    [{count: "1", cr: "0", types: ["beast"], uuid: "x.mmBat"}]), {beasts}).items;
  assert.deepEqual(familiar.system.definition.configuration.find(choice => choice.id === "summon-creature").options.map(option => option.id),
    ["Compendium.x.Actor.owl", "Compendium.x.Actor.bat"], "CR 0 Beasts only");
  // 2014 Conjure Animals (Q30): one kind, as many as the lowest-CR option it meets gives, whatever the profiles' order.
  const herd = [{uuid: "Compendium.x.Actor.wolf", name: "Wolf", cr: 0.25}, {uuid: "Compendium.x.Actor.boar", name: "Giant Boar", cr: 2}];
  const options = [["1", "2"], ["2", "1"], ["4", "0.5"], ["8", "0.25"]].map(([count, cr]) => ({count: `${count} * floor((@item.level - 1) / 2)`,
    cr, types: ["beast"], uuid: ""}));
  for ( const profiles of [options, [...options].reverse()] ) {
    const [animals] = convertItem(spell("testConjureAnim1", "Conjure Animals", 3, {mode: "cr"}, profiles), {beasts: herd}).items;
    const counts = animals.system.definition.summon.counts.map(entry => [entry.actorRef,
      valueExpressions.evaluateValueExpression(entry.count, {castLevel: 3}).value, valueExpressions.evaluateValueExpression(entry.count, {castLevel: 9}).value]);
    assert.deepEqual(counts, [["Compendium.x.Actor.wolf", 8, 32], ["Compendium.x.Actor.boar", 1, 4]], profiles[0].cr);
  }
  const [dead] = convertItem(spell("testAnimateDead1", "Animate Dead", 3, {mode: ""},
    [{count: "1 + @scaling.increase * 2", uuid: "x.mmSkeleton000000"}, {count: "1 + @scaling.increase * 2", uuid: "x.mmZombie00000000"}]), {creatures}).items;
  const expression = dead.system.definition.summon.counts.find(entry => entry.actorRef === "Compendium.x.Actor.skeleton").count;
  assert.equal(valueExpressions.evaluateValueExpression(expression, {castLevel: 5}).value, 5);
  const [lights] = convertItem(spell("testDancingLigh1", "Dancing Lights", 0, {mode: ""},
    [{count: "4", uuid: "x.tinyLight"}, {count: "1", uuid: "x.mediumLight"}]), {creatures}).items;
  assert.deepEqual(lights.system.definition.summon.counts, [{actorRef: "Compendium.x.Actor.tiny", count: 4},
    {actorRef: "Compendium.x.Actor.medium", count: 1}]);
  for ( const item of [familiar, dead, lights] ) assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);
});

test("Cutting Words: a reaction to another creature's hit within 60 ft, its Bardic Inspiration die taken off that attack roll", () => {
  const words = {_id: "testCuttingWord1", name: "Cutting Words", type: "feat", img: "icons/svg/sound.svg", effects: [],
    system: {source: SRD, identifier: "cutting-words", type: {value: "class"}, uses: {max: "", recovery: []},
      activities: {a: activity("utility", {name: "Cut with Words", activation: {type: "reaction", override: false},
        range: {value: "60", units: "ft", override: false}, roll: {formula: "@scale.bard.inspiration"}})}}};
  const [item] = convertItem(words, {scales: {"bard.inspiration": {1: {number: 1, faces: 6}, 5: {number: 1, faces: 8}}}}).items;
  const {definition} = item.system;
  assert.deepEqual(item.system.ruleElements[0].data.match, {phase: "interrupt", notSourceTokenId: "{self}"});
  assert.deepEqual([definition.range.normal.value, definition.targeting.type, definition.rider.attackPenalty.dice.type], [60, "single", "table"]);
  assert.equal(validateActionDefinition(definition).ok, true);
});

test("Improved Brutal Strike: Staggering and Sundering Blows answer a Brutal Strike's hit, one a turn with the others", () => {
  const improved = {_id: "testImpBrutal001", name: "Improved Brutal Strike", type: "feat", img: "icons/svg/fire.svg", effects: [],
    system: {source: SRD, identifier: "improved-brutal-strike", type: {value: "class"}, uses: {max: "", recovery: []},
      activities: {a: activity("utility", {name: "Sundering Blow", activation: {type: "", override: false}})}}};
  const items = convertItem(improved).items.filter(item => item.type === "action");
  assert.deepEqual(items.map(item => item.name), ["Brutal Strike (Staggering Blow)", "Brutal Strike (Sundering Blow)"]);
  const [staggering, sundering] = items;
  for ( const item of items ) {
    assert.deepEqual([item.system.ruleElements[0].data.match.tagsAll, item.system.ruleElements[0].data.onceKey], [["brutal-strike"], "brutal-blow"]);
    assert.deepEqual(item.system.ruleElements[0].data.uses.rows, {1: 1, 17: 2}, "two blows at barbarian level 17");
    assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);
  }
  assert.deepEqual(staggering.system.definition.effects.map(effect => [effect.endsWhen ?? null, effect.slug ?? null]),
    [["saves", null], [null, "no-opportunity-attacks"]]);
  const [sundered] = sundering.system.definition.effects;
  assert.deepEqual([sundered.endsWhen, sundered.ruleElements[0].data.value, sundered.ruleElements[0].predicate],
    ["attackedByOther", 5, {not: {tagsAny: ["from:sundered"]}}]);
});

test("consumption targets: a pool traded for another is an Action spending one and restoring the other (2024 recoveries)", () => {
  const shape = file => { const {costs, restores, configuration} = srdItem(file).system.definition;
    return {costs: costs.allOf.map(cost => cost.capability), restores: (restores ?? []).map(entry => entry.resourceId),
      choices: (configuration ?? []).map(choice => choice.id)}; };
  assert.deepEqual(shape("dragon-wings-restore-use-mc17dmye4h5e0000"), {costs: ["font-of-magic"], restores: ["dragon-wings"], choices: []},
    "3 Sorcery Points, not 3 of its own uses");
  assert.deepEqual(shape("intimidating-presence-recharge-with-rage-1yhh5661p9dup600"), {costs: ["rage"], restores: ["intimidating-presence"], choices: []});
  assert.deepEqual(shape("wild-resurgence-regain-wild-shape-phbdrdWildResurg"), {costs: [], restores: ["wild-shape"], choices: ["slot"]});
  assert.deepEqual(shape("wild-resurgence-regain-spell-slot-ioonfu2p71060000"), {costs: ["wild-resurgence", "wild-shape"],
    restores: ["spell-slot.1"], choices: []});
  assert.ok(srdItem("sacred-weapon-phbpdnSacredWeap").system.definition.costs.allOf.some(cost => cost.capability === "channel-divinity-paladin"),
    "a converter path without names still charges its feature's pool");
  assert.equal(packFiles("srd-items").some(file => file.startsWith("bag-of-beans-count-beans")), false,
    "a rolled give-back (3d4 beans) is no Action");
  // A Pact Magic slot for its use (Hurl Through Hell's Regain Use): no action, but never free.
  const regain = "hurl-through-hell-regain-use-";
  assert.deepEqual(shape(regain), {costs: ["spell-slot.pact"], restores: ["hurl-through-hell"], choices: []});
  assert.equal(srdItem(regain).system.definition.restores[0].refuseWhenFull, true, "refused while its use is there");
  // A Pact Magic slot given back (a Rod of the Pact Keeper's), once.
  const [rod] = convertItem({_id: "testPactRod00001", name: "Test Pact Rod", type: "equipment", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "test-pact-rod", type: {value: "rod"}, uses: {max: "", recovery: []}, description: {value: "<p>A rod.</p>"},
      activities: {a: activity("utility", {name: "Regain Spell Slot", uses: {max: "1", spent: 0, recovery: [{period: "lr", type: "recoverAll"}]},
        consumption: {targets: [{type: "activityUses", value: "1", target: ""}, {type: "attribute", value: "-1", target: "spells.pact.value"}]}})}}})
    .items.filter(item => item.type === "action");
  assert.deepEqual([rod.system.definition.restores, rod.flags.wildpath.conversion.notes],
    [[{resourceId: "spell-slot.pact", amount: 1, refuseWhenFull: true}], []]);
  // Its action and its own once-per-Long-Rest use: never a free, unlimited slot.
  assert.deepEqual(rod.system.definition.costs.allOf.map(cost => cost.capability), ["action", "test-pact-rod-regain-spell-slot"]);
  assert.deepEqual(rod.system.ruleElements.filter(rule => rule.type === "GrantResource")
    .map(rule => [rule.data.resourceId, rule.data.recovery]), [["test-pact-rod-regain-spell-slot", "longRest"]]);
  // Magical Cunning's half its slots back is its own restore, not a second one from its dnd5e formula.
  assert.equal(srdItem("magical-cunning-").system.definition.restores.length, 1);
});

test("monk: Martial Arts brings three Unarmed Strikes, Flurry of Blows fills its strikes, Open Hand answers a Flurry hit", () => {
  const feature = srdItem("martial-arts-phbmnkMartialArt");
  assert.equal(feature.flags.wildpath.grants.length, 3);
  // Monk weapons: the Martial Arts die in place of their own when larger, Dexterity in place of Strength.
  const [die, dexterity] = feature.system.ruleElements;
  assert.deepEqual([die.type, die.data.replacesBase, dexterity.data.domains], ["ExtraDamage", true, ["attack"]]);
  const monkWeapon = tags => evaluatePredicate(die.predicate, {tags}).ok;
  assert.deepEqual([monkWeapon(["melee", "category:martial", "light"]), monkWeapon(["melee", "category:simple"]),
    monkWeapon(["melee", "category:martial"]), monkWeapon(["ranged", "category:simple"]), monkWeapon(["ranged", "category:simple", "melee-weapon"])],
  [true, true, false, false, true], "a shortsword, a quarterstaff and a thrown javelin are Monk weapons; a longsword and a dart are not");
  // "When you use the Grapple or Shove option ... you can use your Dexterity modifier ... to determine the save DC".
  const save = feature.system.ruleElements.find(rule => rule.id === "martial-arts-dexterity-save-dc");
  assert.deepEqual(save.data.domains, ["dc.feature", "dc.escape"]);
  const agile = {actorSystem: {abilities: {might: {value: 10}, agility: {value: 19}}}};
  assert.equal(valueExpressions.evaluateValueExpression(save.data.valueExpression, agile).value, 4);
  const monk = {uuid: "Actor.monk", items: [], system: agile.actorSystem};
  for ( const id of ["grapple", "shove", "push"] ) {
    assert.equal(evaluatePredicate(save.predicate, {tags: commonAction(monk, id).system.definition.tags}).ok, true, id);
  }
  assert.equal(evaluatePredicate(save.predicate, {tags: ["unarmed"]}).ok, false, "no other save of its own, such as Stunning Strike's");
  const flurryStrike = srdItem("martial-arts-flurry-of-blows-strike");
  const definition = flurryStrike.system.definition;
  assert.deepEqual([definition.costs.allOf[0].capability, definition.tags, definition.attack.properties],
    ["flurry-of-blows", ["unarmed", "flurry"], ["finesse"]], "still an Unarmed Strike (Hand of Harm answers it)");
  // Grappler's Punch and Grab answers an Unarmed Strike of the Attack action, not a Flurry strike.
  assert.deepEqual(srdItem("grappler").system.ruleElements.find(rule => rule.id === "punch-and-grab").data.match.notTagsAny, ["flurry"]);
  assert.deepEqual(definition.damage[0].expression.rows["5"], {type: "dice", number: 1, faces: 8}, "the Martial Arts die");
  assert.equal(srdItem("martial-arts-unarmed-strike").system.definition.costs.allOf[0].capability, "action", "Extra Attack pays it");
  const flurry = srdItem("monk-s-focus-flurry-of-blows").system.definition;
  assert.deepEqual(flurry.restores.map(entry => entry.resourceId), ["flurry-of-blows"]);
  assert.deepEqual(flurry.restores[0].amountExpression.rows, {1: 2, 10: 3}, "Heightened Focus: three strikes from level 10");
  assert.deepEqual([feature.flags.wildpath.conversion.notes, srdItem("heightened-focus-phbmnk").flags.wildpath.conversion.notes], [[], []],
    "Martial Arts' Monk weapons and Heightened Focus are rules, not passive notes");
  // Heightened Focus: Patient Defense with a Focus Point gives Temporary Hit Points of two Martial Arts dice from level 10.
  const [shield] = srdItem("monk-s-focus-patient-defense-focus-point").system.definition.healing;
  const at = level => selectTableRows(shield.expression, {actorSystem: {classes: {monk: {levels: level}}, details: {level}}});
  assert.equal(shield.healingType, "temporary");
  assert.deepEqual([at(9), at(10), at(17)].map(expression => [expression.type, expression.number ?? expression.value, expression.faces ?? null]),
    [["constant", 0, null], ["dice", 2, 8], ["dice", 2, 12]]);
  // Heightened Focus: Step of the Wind with a Focus Point can take a willing creature along (Carried, until the monk's turn ends).
  const carry = srdItem("heightened-focus-step-of-the-wind").system.definition;
  assert.deepEqual(carry.costs.allOf, [{capability: "bonus-action", amount: 1}, {capability: "monk-s-focus", amount: 1}]);
  assert.deepEqual([carry.range, carry.targeting], [{type: "touch", distance: {value: 5, unit: "ft"}},
    {type: "single", required: true, count: 1, notHostile: true}], "a willing creature: never one hostile to the monk");
  assert.deepEqual(carry.effects.map(effect => [effect.slug, effect.appliesTo ?? null]),
    [["disengaged", "source"], ["dashing", "source"], ["carried", null]], "the monk Disengages and Dashes; the creature is Carried");
  const carried = carry.effects.at(-1);
  assert.deepEqual([carried.maxSize, carried.duration], ["large", {value: 0, units: "turns", expiry: "turnEnd"}],
    "Large or smaller, until the end of the monk's turn (a custom effect's duration starts on its source's Combatant)");
  assert.equal(validateActionDefinition(carry).ok, true);
  assert.deepEqual(srdItem("monk-s-focus-step-of-the-wind").system.definition.targeting, {type: "self"}, "the plain one stays the monk's own");
  const push = srdItem("open-hand-technique-push").system;
  const topple = srdItem("open-hand-technique-topple").system;
  assert.deepEqual(push.ruleElements[0].data.match.tagsAll, ["flurry"]);
  assert.deepEqual([push.definition.push?.distance, push.definition.effects.length], [15, 0]);
  assert.deepEqual([topple.definition.push, topple.definition.effects.map(effect => effect.conditionId)], [undefined, ["prone"]]);
  assert.equal(packed("srd-classes", "monk-phbmnkMonk000000").system.advancement
    .some(entry => (entry.items ?? []).some(uuid => uuid.endsWith(flurryStrike._id))), false, "the class grants the feature, which brings it");
});

test("monk: a Flurry of Blows that dnd5e records as an attack only refills the strikes, rolling nothing against its monk", () => {
  // The PHB's Flurry of Blows is an attack activity (an Unarmed Strike roll and its Martial Arts die); the SRD's is a utility.
  const [flurry] = convertItem({_id: "testMonksFocus03", name: "Monk's Focus", type: "feat", effects: [], system: {source: SRD,
    identifier: "monks-focus", description: {value: "<p><strong>Flurry of Blows.</strong> You can expend 1 Focus Point to make two Unarmed "
      + "Strikes as a Bonus Action.</p>"}, activation: {type: "bonus"}, range: {}, target: {affects: {}, template: {}},
    activities: {a: activity("attack", {name: "Flurry of Blows", activation: {type: "bonus", override: false},
      range: {units: "self", override: false}, target: {affects: {count: "1", type: "creature"}, template: {}, override: false},
      attack: {ability: "dex", bonus: "", type: {value: "melee", classification: "unarmed"}},
      damage: {includeBase: true, parts: [{number: 1, denomination: 8, bonus: "@mod", types: ["bludgeoning"]}]}})}}}).items;
  const definition = flurry.system.definition;
  assert.deepEqual([definition.attack, definition.damage, definition.save, definition.targeting], [undefined, undefined, undefined, {type: "self"}],
    "no attack, damage or save of its own: the strikes are Martial Arts' Flurry of Blows Strike");
  assert.deepEqual(definition.restores.map(entry => entry.resourceId), ["flurry-of-blows"]);
  assert.deepEqual(flurry.flags.wildpath.conversion.notes.filter(note => /^(rolled|damage)/u.test(note)), []);
  assert.equal(validateActionDefinition(definition).ok, true);
});

test("weapon hit extras: Divine Strike's type choice, Primal Strike's choice and Lifedrinker answer any weapon hit, once a turn", () => {
  const read = prefix => srdItem(prefix).system;
  for ( const [prefix, key] of [["blessed-strikes-divine-strike", "divine-strike"], ["elemental-fury-primal-strike", "primal-strike"],
    ["lifedrinker-damage", "lifedrinker"]] ) {
    const {data} = read(prefix).ruleElements.find(rule => rule.type === "Trigger");
    assert.deepEqual([data.match.tagsAll, data.once, data.onceKey], [["weapon"], "turn", key], prefix);
  }
  // Its Necrotic and Radiant activities are one offer, still asked, with a type choice (Q116's default).
  assert.equal(packFiles("srd-items").filter(file => file.startsWith("blessed-strikes-divine-strike")).length, 1);
  assert.deepEqual(read("blessed-strikes-divine-strike").definition.configuration[0].allowedDamageTypes, ["necrotic", "radiant"]);
  assert.equal(srdItem("blessed-strikes-divine-strike").flags.wildpath.reactionPolicy, undefined);
  assert.deepEqual(read("elemental-fury-primal-strike").definition.configuration[0].allowedDamageTypes, ["cold", "fire", "lightning", "thunder"]);
  assert.deepEqual(read("rage-phbbrbRage000000").definition.effects.map(effect => effect.slug), ["raging"]);
});

test("gaps: Nature's Ward, Second-Story Work, Sear Undead's (Wis)d8, Steady Aim and Superior Defense convert", () => {
  const read = prefix => srdItem(prefix).system;
  assert.deepEqual(read("nature-s-ward-").ruleElements.find(rule => rule.type === "ConditionImmunity").data.conditions, ["poisoned"]);
  assert.equal(read("second-story-work-").ruleElements.find(rule => rule.type === "GrantMovement").data.mode, "climb");
  assert.deepEqual(read("sear-undead-").definition.damage[0].expression.number, {type: "ability-modifier", ability: "wits"});
  const aim = read("steady-aim-").definition;
  assert.deepEqual([aim.costs.allOf[0].capability, aim.effects.map(effect => effect.ruleElements[0].type)], ["bonus-action", ["RollMode", "Modifier"]]);
  const defense = read("superior-defense-").definition;
  assert.deepEqual([defense.costs.allOf, defense.effects[0].ruleElements[0].type], [[{capability: "monk-s-focus", amount: 3}], "GrantResistance"]);
});

test("Divine Order: Protector and Primal Order: Warden carry the training they give, added as a trait step adds it", () => {
  const protector = srdItem("divine-order-protector-").flags.wildpath.training;
  assert.deepEqual(protector, ["weapons:martial", "armor:heavy"]);
  assert.deepEqual(srdItem("primal-order-warden-").flags.wildpath.training, ["armor:medium", "weapons:martial"]);
  assert.deepEqual(traitUpdates(protector, {training: {armor: ["light", "medium"], weapons: ["simple"]}}),
    {"system.training.weapons": ["simple", "martial"], "system.training.armor": ["light", "medium", "heavy"]});
});

test("warlock: Pact Magic classes, Magical Cunning's slots back (all at level 20), Mystic Arcanum pools", () => {
  assert.equal(packed("srd-classes", "warlock-").system.spellcasting.progression, "pact");
  const {restores} = packed("srd-items", "magical-cunning-").system.definition;
  const regained = (level, max) => {
    const actorSystem = {classes: [{id: "warlock", level, spellcasting: {progression: "pact"}}],
      pools: [{id: "spell-slot.pact", value: 0, max}]};
    return withResourceRestores(actorSystem, {ok: true, updates: {}, payments: []}, restores).updates["system.pools.0.value"];
  };
  assert.deepEqual([regained(11, 3), regained(5, 2), regained(20, 4)], [2, 1, 4]);
  const arcanum = packed("srd-items", "mystic-arcanum-").system.ruleElements.map(rule => [rule.data.resourceId, Object.keys(rule.data.maximum.rows)[0]]);
  assert.deepEqual(arcanum, [["mystic-arcanum.6", "11"], ["mystic-arcanum.7", "13"], ["mystic-arcanum.8", "15"], ["mystic-arcanum.9", "17"]]);
  const slot = item => item.system.definition.configuration.find(choice => choice.id === "spell-slot");
  assert.equal(JSON.stringify(slot(packed("srd-items", "disintegrate-")).cost).includes("mystic-arcanum"), false,
    "no spell offers an arcanum by itself: only the one its warlock marks (withSpellChoices)");
});

test("on-hit features: Devious Strikes, Eldritch Smite (a Pact Magic slot), Hurl Through Hell and Giant Ancestry answer a hit", () => {
  const read = prefix => srdItem(prefix).system;
  const trigger = system => system.ruleElements.find(rule => rule.type === "Trigger").data;
  for ( const [prefix, dice, condition, repeat] of [["devious-strikes-daze", 2, undefined, undefined],
    ["devious-strikes-knock-out", 6, "unconscious", "turnEnd"], ["devious-strikes-obscure", 3, "blinded", undefined]] ) {
    const system = read(prefix);
    assert.deepEqual([trigger(system).onceKey, trigger(system).match.tagsAll, system.definition.rider.forgoDice.dice], ["cunning-strike",
      ["extra:sneak-attack"], dice], prefix);
    assert.deepEqual([system.definition.effects[0].conditionId, system.definition.effects[0].repeatSave], [condition, repeat], prefix);
    assert.equal(validateActionDefinition(system.definition).ok, true, prefix);
  }
  const smite = read("eldritch-smite-");
  assert.deepEqual([trigger(smite).match.tagsAll, trigger(smite).once], [["weapon"], "turn"]);
  const actorSystem = {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}},
    classes: [{id: "warlock", level: 5, spellcasting: {progression: "pact"}}], pools: [{id: "spell-slot.pact", value: 2, max: 2}]};
  const preview = createResolvedActionPreview({definition: smite.definition, actorSystem, choices: {"spell-slot": {resourceId: "spell-slot.pact"}, prone: "prone"}});
  assert.equal(preview.preview.damageExpressions[0].formula, "4d8", "(1 + pact level 3)d8");
  const hurl = read("hurl-through-hell-phbwlk");
  assert.deepEqual([trigger(hurl).match.tagsAll, trigger(hurl).once, hurl.definition.costs.allOf[0].capability,
    hurl.definition.effects[0].conditionId], [[], "turn", "hurl-through-hell", "incapacitated"]);
  for ( const [prefix, pool] of [["fire-s-burn", "fire-s-burn"], ["frost-s-chill", "frost-s-chill"], ["hill-s-tumble", "hill-s-tumble"]] ) {
    const system = read(prefix);
    assert.deepEqual([trigger(system).match.tagsAll, system.definition.costs.allOf[0].capability], [[], pool], prefix);
  }
  assert.equal(read("hill-s-tumble").definition.effects[0].conditionId, "prone");
});

test("reactions: Retaliation's common attack, Countercharm's ally reroll, Stone's Endurance's reduction; Indomitable is a test offer", () => {
  const trigger = item => item.system.ruleElements.find(rule => rule.type === "Trigger")?.data;
  const retaliation = srdItem("retaliation-");
  assert.deepEqual([trigger(retaliation).event, trigger(retaliation).commonAction, trigger(retaliation).match.notSourceTokenId],
    ["damage.applied", "opportunity", "{self}"]);
  const countercharm = srdItem("countercharm-");
  assert.deepEqual([countercharm.type, countercharm.flags.wildpath.testOffer], ["feature", {tests: ["save"], pool: "reaction",
    rollMode: "advantage", range: 30, against: ["charmed", "frightened"]}]);
  const stone = srdItem("stone-s-endurance-");
  assert.deepEqual([trigger(stone).event, trigger(stone).match.targetTokenId, stone.system.definition.healing,
    stone.system.definition.rider.reduceDamage.dice.faces], ["damage.applied", "{self}", undefined, 12]);
  assert.equal(trigger(stone).match.phase, "before", "before its damage is planned, from anything");
  // Deflect Attacks: a hit with bludgeoning, piercing or slashing damage, reduced by 1d10 + Dex + monk level (no longer a heal).
  const deflect = srdItem("deflect-attacks-reduce-");
  assert.deepEqual([trigger(deflect).match.tagsAll, trigger(deflect).match.tagsAny.length, deflect.system.definition.healing,
    deflect.system.definition.rider.reduceDamage.dice.faces], [["hit"], 3, undefined, 10]);
  assert.equal(trigger(srdItem("deflect-energy-reduce-")).match.tagsAny, undefined, "Deflect Energy: any damage type");
  assert.equal(validateActionDefinition(stone.system.definition).ok, true);
  // Dwarven Plate: as a push or pull is about to move its wearer, 10 feet off it.
  const plate = srdItem("dwarven-plate-reduce-");
  assert.deepEqual([trigger(plate).event, trigger(plate).match, plate.system.definition.rider, plate.system.definition.targeting],
    ["push.applied", {phase: "before", targetTokenId: "{self}"}, {reducePush: 10}, {type: "self"}]);
  assert.equal(plate.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false);
  assert.equal(validateActionDefinition(plate.system.definition).ok, true);
  const indomitable = srdItem("indomitable-phbftr");
  assert.deepEqual([indomitable.type, indomitable.system.ruleElements.map(rule => rule.data.resourceId)], ["feature", ["indomitable"]],
    "no Action that does nothing; its pool pays its reroll");
  // Its reroll is a test offer whose bonus is its activity's roll (its fighter level), paid from its own pool.
  assert.deepEqual(indomitable.flags.wildpath.testOffer, {tests: ["save"], reroll: true, pool: "indomitable",
    bonus: {type: "class-level", class: "fighter"}});
  // Tactical Mind's die is one too, paid from the Second Wind its activity spends.
  assert.deepEqual(srdItem("tactical-mind-phbftr").flags.wildpath.testOffer, {tests: ["check"], refundOnFail: true, pool: "second-wind",
    faces: {type: "constant", value: 10}});
});

test("succeed instead on a failed save is a test offer: Ring of Evasion and Scarab of Protection bring it as a feature, Mage Slayer is one", () => {
  const ringGear = srdItem("ring-of-evasion-1lmuvcjtpbpk0000");
  const ring = srdItem("ring-of-evasion-dmgRingOfEvasion");
  // The gear brings a feature carrying the offer and the charges it spends: no Action that does nothing.
  assert.deepEqual([ringGear.type, ringGear.system.attunement, ringGear.flags.wildpath.grants, ring.type, ring.system.definition,
    ring.system.ruleElements.map(rule => rule.data.resourceId)], ["gear", "required", [ring._id], "feature", undefined, ["ring-of-evasion"]]);
  assert.deepEqual(ring.flags.wildpath.testOffer, {tests: ["save"], succeed: true, reaction: true, unlessStatus: "unconscious",
    predicate: {oneOf: {path: "save.ability", values: ["agility"]}}, pool: "ring-of-evasion"});
  assert.deepEqual([ringGear.flags.wildpath.conversion.notes, ring.flags.wildpath.conversion.notes], [[], []]);
  const scarabGear = srdItem("scarab-of-protection-g9gijx1qzzeff000");
  const scarab = srdItem("scarab-of-protection-dmgScarabOfProte");
  assert.deepEqual(scarab.flags.wildpath.testOffer.predicate,
    {any: [{tagsAll: ["school:necromancy"]}, {equals: {path: "save.sourceType", value: "undead"}}]});
  assert.deepEqual([scarab.type, scarab.flags.wildpath.testOffer.reaction, scarab.flags.wildpath.testOffer.pool, scarab.flags.wildpath.testOffer.unlessStatus],
    ["feature", true, "scarab-of-protection", "unconscious"]);
  // Its Spell Resistance while worn; its crumbling at its last charge is its pool's Trigger on the feature (wave E C9).
  assert.deepEqual(scarabGear.system.ruleElements.map(rule => [rule.type, rule.predicate ?? null, rule.data.domains]),
    [["RollMode", {tagsAny: ["spell"]}, ["save"]], ["Modifier", null, ["defense.ac"]]]);
  assert.deepEqual(scarabGear.flags.wildpath.conversion.notes, []);
  assert.deepEqual(scarab.system.ruleElements.map(rule => [rule.type, rule.data.event ?? null]), [["GrantResource", null], ["Trigger", "pool.changed"]]);

  // 2024 Mage Slayer (PHB): Guarded Mind once per Short Rest, on an Intelligence, Wisdom or Charisma save, no Reaction.
  const {items: [slayer], ok} = convertItem({_id: "testMageSlayer01", name: "Mage Slayer", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "mage-slayer", type: {value: "feat"}, description: {value: "<p>Guarded Mind.</p>"},
      uses: {max: "1", spent: 0, recovery: [{period: "sr", type: "recoverAll"}]},
      activities: {a: activity("utility", {name: "Guard Mind", activation: {type: "", override: false},
        consumption: {targets: [{type: "itemUses", value: "1"}]}})}}});
  assert.equal(ok, true);
  assert.deepEqual([slayer.type, slayer.flags.wildpath.testOffer, slayer.system.ruleElements.map(rule => [rule.data.resourceId, rule.data.recovery])],
    ["feature", {tests: ["save"], succeed: true, unlessStatus: "unconscious", predicate: {oneOf: {path: "save.ability", values: ["intellect", "wits", "presence"]}}, pool: "mage-slayer"},
      [["mage-slayer", "shortRest"]]]);
  assert.deepEqual(slayer.flags.wildpath.conversion.notes,
    ["Concentration Breaker: Disadvantage on the Concentration save of a creature it damages is by hand"]);

  // A gear with an Action beside its offer (a die offer's activity rolls; its other does not) still brings the offer, as a
  // feature of its own id.
  const {items: converted} = convertItem({_id: "testOfferGear001", name: "Lucky Charm", type: "equipment", img: "icons/svg/item-bag.svg",
    effects: [], system: {source: SRD, identifier: "peerless-skill", description: {value: "<p>Charm.</p>"},
      uses: {max: "3", spent: 0, recovery: [{period: "dawn", type: "recoverAll"}]},
      activities: {a: activity("utility", {name: "Luck", roll: {formula: "1d6"}, consumption: {targets: [{type: "itemUses", value: "1"}]}}),
        b: {...activity("utility", {name: "Glow", consumption: {targets: [{type: "itemUses", value: "1"}]}}), _id: "actGlow"}}}});
  const gear = converted.find(item => item.type === "gear");
  const offering = converted.find(item => item.flags.wildpath.testOffer);
  assert.ok(converted.some(item => item.type === "action"), "its other activity is an Action");
  assert.deepEqual([offering?.type, new Set(converted.map(item => item._id)).size, gear.flags.wildpath.grants.includes(offering?._id)],
    ["feature", converted.length, true]);

  // Tasha's Mind Sharpener (synthetic data): a failed Concentration save succeeds instead, for its Reaction and a charge.
  const {items: sharpener} = convertItem({_id: "testMindSharpen1", name: "Mind Sharpener", type: "equipment", img: "icons/svg/item-bag.svg",
    effects: [], system: {source: SRD, identifier: "mind-sharpener",
      description: {value: "<p>A charged trinket that steadies its wearer's focus.</p>"},
      uses: {max: "4", spent: 0, recovery: [{period: "dawn", type: "formula", formula: "1d4"}]},
      activities: {a: activity("utility", {name: "Steady", activation: {type: "reaction"}, consumption: {targets: [{type: "itemUses", value: "1"}]}})}}});
  const sharpenerOffer = sharpener.find(item => item.flags.wildpath.testOffer);
  assert.deepEqual([sharpener.some(item => item.type === "action"), sharpenerOffer?.type, sharpenerOffer?.flags.wildpath.testOffer],
    [false, "feature", {tests: ["save"], succeed: true, reaction: true, unlessStatus: "unconscious",
      predicate: {equals: {path: "save.concentration", value: true}}, pool: "mind-sharpener"}], "no free Action: only the offer");
});

test("dice, a bonus or a reroll on a failed d20 test as test-offer rows: by activity name, beside other Actions, a scale's .die", () => {
  const scales = {"soulknife.die": {3: {number: 4, faces: 6}, 5: {number: 6, faces: 8}},
    "battle-master.superiority": {3: {number: 4, faces: 8}, 10: {number: 5, faces: 10}}};
  const names = {phbftrCombatSupe: "Combat Superiority", phbclcChannelDiv: "Channel Divinity", "pool:phbclcChannelDiv": "channel-divinity-cleric", phbrgePsionicPow: "Psionic Power"};
  const passive = (id, name, data={}) => ({...activity("utility", {name, activation: {type: "", override: false}, ...data}), _id: id});
  const spends = target => ({consumption: {targets: [{type: "itemUses", value: "1", target: target ? `Compendium.dnd-players-handbook.classes.Item.${target}` : ""}]}});
  const convert = (identifier, activities, uses={max: "", recovery: []}) => convertItem({_id: `test${identifier.replace(/-/g, "").slice(0, 12)}`.padEnd(16, "0"),
    name: identifier, type: "feat", img: "icons/svg/sun.svg", effects: [], system: {source: SRD, identifier, type: {value: "class"}, uses,
      description: {value: "<p>Text.</p>"}, activities}}, {scales, names}).items;
  const offerOf = items => items.find(item => item.flags.wildpath.testOffer)?.flags.wildpath.testOffer ?? null;
  const notesOf = items => items.flatMap(item => item.flags.wildpath.conversion.notes);

  // Precision Attack: its die is a three-segment scale ("@scale.battle-master.superiority.die").
  const precision = convert("precision-attack", {a: passive("actPrecision0001", "", {roll: {formula: "@scale.battle-master.superiority.die"},
    ...spends("phbftrCombatSupe")})});
  assert.deepEqual([precision.length, offerOf(precision).pool, offerOf(precision).faces?.rows], [1, "combat-superiority", {3: 8, 10: 10}]);

  // Guided Strike: one offer for both activities, +10 for a Channel Divinity, a Reaction only on another creature's miss,
  // a neutral one's too (Q36).
  const guided = convert("guided-strike", {a: passive("actGuideSelf0001", "Guide Yourself", spends("phbclcChannelDiv")),
    b: passive("actGuideOther001", "Guide Another Creature", {...spends("phbclcChannelDiv"), activation: {type: "reaction", override: false}})});
  assert.deepEqual([guided.map(item => item.type), offerOf(guided), notesOf(guided)], [["feature"],
    {tests: ["attack"], range: 30, add: 10, reaction: "others", nonhostile: true, pool: "channel-divinity-cleric"}, []]);

  // Soul Blades: Homing Strikes (by its activity's name) is an offer feature of its own beside the Psychic Teleportation Action.
  const blades = convert("soul-blades", {a: passive("actHoming0000001", "Homing Strikes", {roll: {formula: "@scale.soulknife.die.die"},
    ...spends("phbrgePsionicPow")}), b: passive("actTeleport00001", "Psychic Teleportation", {...spends("phbrgePsionicPow"),
    activation: {type: "bonus", override: false}})});
  assert.deepEqual(blades.map(item => item.type).sort(), ["action", "feature"]);
  assert.deepEqual([offerOf(blades).predicate, offerOf(blades).refundOnFail, offerOf(blades).pool, offerOf(blades).faces?.rows],
    [{oneOf: {path: "identifier", values: ["psychic-blade", "psychic-blades"]}}, true, "psionic-power", {3: 6, 5: 8}]);
  assert.equal(new Set(blades.map(item => item._id)).size, 2);
  assert.equal(notesOf(blades).some(note => /Homing Strikes/.test(note)), false);

  // The Soulknife's Psionic Power: Psi-Bolstered Knack, from its own uses; Psychic Whispers stays an Action.
  const knackUses = {max: "@scale.soulknife.die.number", recovery: [{period: "lr", type: "recoverAll"}]};
  const knack = convert("psionic-power", {a: passive("actKnack00000001", "Psi-Bolstered Knack", {roll: {formula: "@scale.soulknife.die.die"},
    ...spends("")}), b: passive("actWhispers00001", "Psychic Whispers", {...spends(""), activation: {type: "action", override: false}})}, knackUses);
  assert.deepEqual([offerOf(knack).predicate, offerOf(knack).pool, offerOf(knack).faces?.rows],
    [{equals: {path: "check.proficient", value: true}}, "psionic-power", {3: 6, 5: 8}]);
  assert.ok(knack.some(item => item.type === "action"));
  // The Psi Warrior's (the same identifier, other activities) gets none.
  assert.equal(offerOf(convert("psionic-power", {a: passive("actField00000001", "Protective Field", {...spends(""),
    activation: {type: "reaction", override: false}})}, knackUses)), null);

  // Tasha's: a two-segment scale's die, Magical Guidance's reroll from Font of Magic, the talisman's 1d4 (noted).
  assert.deepEqual(offerOf(convert("homing-strikes", {a: passive("actHoming0000002", "", {roll: {formula: "@scale.soulknife.die"},
    ...spends("phbrgePsionicPow")})})).faces?.rows, {3: 6, 5: 8});
  const guidance = passive("actGuidance00001", "");
  guidance.consumption = {targets: [{type: "itemUses", value: "1", target: "Compendium.dnd5e.classfeatures.Item.LBKChJY5n02Afhnq"}]};
  assert.deepEqual(offerOf(convert("magical-guidance", {a: guidance})), {tests: ["check"], reroll: true, pool: "font-of-magic"});
  const talisman = convert("protection-of-the-talisman", {a: passive("actTalisman00001", "", {roll: {formula: "1d4"}, ...spends("")})},
    {max: "@prof", recovery: [{period: "lr", type: "recoverAll"}]});
  // Its wearer's, whoever has its warlock's "talisman" effect (Q34): no note.
  assert.deepEqual([offerOf(talisman), notesOf(talisman), talisman.length], [{tests: ["save"], givenStatus: "talisman", heldUntilGiven: true,
    pool: "protection-of-the-talisman", faces: {type: "constant", value: 4}}, [], 1]);
  // Pact of the Talisman gives that effect to a touched creature, free (Q100 (a) default), one wearer at a time (Q64's part).
  const pact = convert("pact-of-the-talisman", {a: passive("actPactTalisman1", "", {roll: {formula: "1d4"}, ...spends("")})},
    {max: "@prof", recovery: [{period: "lr", type: "recoverAll"}]});
  const give = pact.find(item => item.type === "action");
  assert.deepEqual([offerOf(pact), notesOf(pact)], [{tests: ["check"], givenStatus: "talisman", heldUntilGiven: true,
    pool: "pact-of-the-talisman", faces: {type: "constant", value: 4}}, []]);
  assert.deepEqual([give.name, give.system.definition.costs, give.system.definition.range.type, give.system.definition.targeting.count,
    give.system.definition.effects.map(effect => [effect.slug, effect.replacesEarlier, effect.duration])],
  ["pact-of-the-talisman (Give Talisman)", {allOf: []}, "touch", 1, [["talisman", true, undefined]]]);
  assert.equal(validateActionDefinition(give.system.definition).ok, true);
  assert.equal(normalizeActionDefinition(give.system.definition).effects[0].replacesEarlier, true, "kept as it is read");

  // Ambush, Commanding Presence, Tactical Assessment: a Superiority Die on a check whatever it shows (Q101 (e) default).
  const maneuver = identifier => offerOf(convert(identifier, {a: passive(`act${identifier.replace(/-/g, "").slice(0, 10)}`.padEnd(16, "0"), "",
    {roll: {formula: "@scale.battle-master.superiority.die"}, ...spends("phbftrCombatSupe")})}));
  const ambush = maneuver("ambush");
  assert.deepEqual([ambush.tests, ambush.anyResult, ambush.unlessStatus, ambush.pool, ambush.faces?.rows, ambush.predicate],
    [["check"], true, ["incapacitated", "stunned", "paralyzed", "petrified", "unconscious"], "combat-superiority", {3: 8, 10: 10}, {any: [{equals: {path: "check.skill", value: "stealth"}},
      {equals: {path: "check.initiative", value: true}}]}]);
  assert.deepEqual([maneuver("commanding-presence").predicate.oneOf.values, maneuver("tactical-assessment").predicate.oneOf.values],
    [["intimidation", "performance", "persuasion"], ["history", "investigation", "insight"]]);
});

test("a foe's success as test-offer rows (`side`): Bend Luck, Cosmic Omen, Runic Shield, and gear's Astromancy Archive and Guardian Emblem", () => {
  const reaction = (id, name, data={}) => ({...activity("utility", {name, activation: {type: "reaction", override: false}, ...data}), _id: id});
  const spends = target => ({consumption: {targets: [{type: "itemUses", value: "1", target: target ? `Compendium.dnd-players-handbook.classes.Item.${target}` : ""}]}});
  const convert = (identifier, activities, {type="feat", uses={max: "", recovery: []}, name=identifier}={}) => convertItem({
    _id: `test${identifier.replace(/-/g, "").slice(0, 12)}`.padEnd(16, "0"), name, type, img: "icons/svg/sun.svg", effects: [],
    system: {source: SRD, identifier, type: {value: (type === "feat") ? "class" : "trinket"}, uses, description: {value: "<p>Text.</p>"},
      ...((type === "feat") ? {} : {attunement: "required"}), activities}}, {names: {phbscrFontOfMagi: "Font of Magic"}}).items;
  const offerOf = items => items.find(item => item.flags.wildpath.testOffer)?.flags.wildpath.testOffer ?? null;
  const notesOf = items => items.flatMap(item => item.flags.wildpath.conversion.notes);
  const daily = {max: "@prof", recovery: [{period: "lr", type: "recoverAll"}]};

  // Bend Luck: its 1d4 for a Sorcery Point (its activity's) and its Reaction, any distance, both sides, never its own roll.
  const bend = convert("bend-luck", {a: reaction("actBendLuck00001", "Bend Luck", {roll: {formula: "1d4"}, ...spends("phbscrFontOfMagi")})});
  assert.deepEqual([bend.map(item => item.type), offerOf(bend), notesOf(bend)], [["feature"], {tests: ["check", "save", "attack"], reaction: true,
    others: true, side: "both", pool: "font-of-magic", faces: {type: "constant", value: 4}}, []]);
  // Cosmic Omen: the 2024 Weal and Woe activities and Tasha's one (which spends nothing) are one offer from its own uses,
  // each side only while its druid has the status its Long Rest roll gave (Q69).
  const omen = {tests: ["check", "save", "attack"], pool: "cosmic-omen", faces: {type: "constant", value: 6}, reaction: true, range: 30, side: "both",
    whileStatus: {allies: "cosmic-omen-weal", foes: "cosmic-omen-woe"}};
  const weal = convert("cosmic-omen", {a: reaction("actWeal000000001", "Weal (Even)", {roll: {formula: "1d6"}, ...spends("")}),
    b: reaction("actWoe0000000001", "Woe (Odd)", {roll: {formula: "1d6"}, ...spends("")})}, {uses: daily, name: "Cosmic Omen"});
  const tashas = convert("cosmic-omen", {a: reaction("actOmen000000001", "", {roll: {formula: "1d6"}})}, {uses: daily, name: "Cosmic Omen"});
  for ( const items of [weal, tashas] ) {
    assert.deepEqual([items.map(item => item.type), offerOf(items), [...new Set(notesOf(items))]], [["feature"], omen, []]);
    const rules = items[0].system.ruleElements;
    assert.deepEqual(rules.map(rule => rule.data.resourceId ?? rule.data.event), ["cosmic-omen", "rest.completed"], "its own pool, and its roll");
    // Each Long Rest rolls a d6 with no choice and keeps Weal on an even number, Woe on an odd one, for one Long Rest.
    const roll = rules[1].data;
    assert.deepEqual([roll.kind, roll.predicate, roll.action.draw, roll.action.costs], ["automation",
      {equals: {path: "event.data.restType", value: "longRest"}}, {choiceId: "omen", formula: "1d6"}, {allOf: []}]);
    assert.deepEqual(roll.action.effects.map(effect => [effect.id, effect.slug, effect.restsLeft]),
      [["weal", "cosmic-omen-weal", 1], ["woe", "cosmic-omen-woe", 1]]);
    const omenChoice = roll.action.configuration[0];
    assert.deepEqual(omenChoice.options.map(option => [option.range, omenChoice.effects[0].keep[option.id]]),
      [[[1, 1], ["woe"]], [[2, 2], ["weal"]], [[3, 3], ["woe"]], [[4, 4], ["weal"]], [[5, 5], ["woe"]], [[6, 6], ["weal"]]]);
    assert.equal(validateActionDefinition(roll.action).ok, true, JSON.stringify(validateActionDefinition(roll.action).errors));
  }
  // Runic Shield: a foe's hit on another creature within 60 feet rerolled, measured to that creature, from its uses.
  const shield = convert("runic-shield", {a: reaction("actShield0000001", "", spends(""))}, {uses: daily});
  assert.deepEqual(offerOf(shield), {tests: ["attack"], reroll: true, reaction: true, range: 60, rangeTo: "target", others: true, side: "foes",
    pool: "runic-shield"});
  // Guardian Emblem (gear): a foe's critical hit made normal, a feature it grants with its charges.
  const emblem = convert("guardian-emblem", {a: reaction("actEmblem0000001", "", spends(""))},
    {type: "equipment", uses: {max: "3", recovery: [{period: "dawn", type: "recoverAll"}]}, name: "Guardian Emblem"});
  const emblemOffer = emblem.find(item => item.flags.wildpath.testOffer);
  assert.deepEqual([emblem.map(item => item.type).sort(), emblemOffer.flags.wildpath.testOffer, emblemOffer.system.ruleElements[0].data.resourceId],
    [["feature", "gear"], {tests: ["attack"], uncritical: true, reaction: true, range: 30, rangeTo: "target", side: "foes", pool: "guardian-emblem"},
      "guardian-emblem"]);
  // Astromancy Archive (gear): its Reaction activity by name is the offer; its Study stays an Action.
  const archive = convert("astromancy-archive", {a: reaction("actArchive000001", "Reaction", {roll: {formula: "1d4"}, ...spends("")}),
    b: {...activity("utility", {name: "Study", activation: {type: "minute", override: false}, ...spends("")}), _id: "actStudy00000001"}},
  {type: "equipment", uses: {max: "3", recovery: [{period: "dawn", type: "formula", formula: "1d3"}]}, name: "Astromancy Archive"});
  assert.deepEqual([archive.map(item => item.type).sort(), offerOf(archive)], [["action", "feature", "gear"],
    {tests: ["check", "save", "attack"], reaction: true, range: 30, side: "both", pool: "astromancy-archive", faces: {type: "constant", value: 4}}]);
  // Flash of Genius ("you or a creature you can see within 30 feet"), allies only: its sight asked of an ally too (`seen`, Q125).
  assert.deepEqual(offerOf(convert("flash-of-genius", {a: reaction("actFlash00000001", "", spends(""))}, {uses: daily})),
    {tests: ["check", "save"], pool: "flash-of-genius", reaction: true, range: 30, addAbility: "intellect", seen: true});
});

test("Restore Balance is a roll-mode offer before the d20 (`rollModeOffer`, Q72), paid from its own uses and its Reaction", () => {
  const convert = (identifier, activities) => convertItem({_id: "testRestoreBal00", name: "Restore Balance", type: "feat",
    img: "icons/svg/sun.svg", effects: [], system: {source: SRD, identifier, type: {value: "class"}, description: {value: "<p>Text.</p>"},
      uses: {max: "@prof", recovery: [{period: "lr", type: "recoverAll"}]}, activities}}, {}).items;
  const items = convert("restore-balance", {a: {...activity("utility", {activation: {type: "reaction", override: false},
    consumption: {targets: [{type: "itemUses", value: "1", target: ""}]}}), _id: "actRestoreBal001"}});
  assert.deepEqual(items.map(item => item.type), ["feature"], "no Action to use by hand");
  assert.deepEqual(items[0].flags.wildpath.rollModeOffer, {tests: ["attack", "check", "save"], range: 60, reaction: true, side: "both",
    pool: "restore-balance"});
  assert.equal(items[0].flags.wildpath.testOffer, undefined);
  assert.deepEqual([items[0].system.ruleElements.map(rule => rule.data.resourceId), items[0].flags.wildpath.conversion.notes],
    [["restore-balance"], []]);
  // Another reaction is untouched.
  const other = convert("another-reaction", {a: {...activity("utility", {activation: {type: "reaction", override: false}}), _id: "actOther00000001"}});
  assert.equal(other.some(item => item.flags.wildpath.rollModeOffer), false);
});

test("small rules: Alert, Innate Sorcery, Disciplined Survivor, Luck and Powerful Build", () => {
  const [bonus, refill] = ["Modifier", "Trigger"].map(type => srdItem("alert-phbft").system.ruleElements.find(rule => rule.type === type));
  assert.deepEqual([bonus.data.domains, bonus.data.valueExpression, refill.data.event, refill.data.action.restores[0].resourceId],
    [["initiative"], {type: "proficiency-bonus"}, "initiative.rolled", "initiative-swap"]);
  // Its swap is an Action of its own: once for each Initiative rolled, before its first turn, with a willing ally.
  const swap = srdItem("alert-initiative-swap").system;
  assert.deepEqual([swap.definition.swapInitiative, swap.definition.costs.allOf, swap.definition.targeting.notHostile, swap.ruleElements[0].data.maximum],
    [true, [{capability: "initiative-swap", amount: 1}], true, 1]);
  const may = (acted, conditions=[]) => evaluatePredicate(swap.definition.requires, {acted, conditions}).ok;
  assert.deepEqual([may(false), may(true), may(false, ["incapacitated"])], [true, false, false]);
  const innate = srdItem("innate-sorcery-").system.definition.effects[0].ruleElements;
  assert.deepEqual(innate.map(rule => [rule.type, rule.data.domains, rule.predicate ?? null]),
    [["Modifier", ["dc.spell"], null], ["RollMode", ["attack"], {tagsAny: ["spell"]}]]);
  const survivor = srdItem("disciplined-survivor-").flags.wildpath;
  assert.deepEqual([survivor.testOffer, survivor.training.length], [{tests: ["save"], reroll: true, pool: "monk-s-focus"}, 6]);
  assert.deepEqual(srdItem("luck-phbspt").flags.wildpath.testOffer, {tests: ["check", "save", "attack"], reroll: true, natural: 1});
  const build = srdItem("powerful-build-").system.ruleElements[0];
  assert.deepEqual([build.type, build.data.domains, build.predicate], ["RollMode", ["check"], {equals: {path: "check.escapes", value: "grappled"}}]);
  assert.deepEqual(srdItem("powerful-build-").system.ruleElements[1].data, {domains: ["carrying.size"], modifierType: "untyped", valueExpression: 1},
    "one size larger for carrying");
  const sizes = srdItem("enlarge-reduce-phbspl").system.definition.effects.map(effect => effect.ruleElements
    .find(rule => rule.data.domains?.includes("size"))?.data.value);
  assert.deepEqual(sizes, [1, -1], "Enlarged one size larger, Reduced one smaller");
  const gaseous = srdItem("gaseous-form-phbspl");
  assert.deepEqual([gaseous.system.definition.effects[0].slug, gaseous.flags.wildpath.conversion.notes.some(note => /transformed/.test(note))],
    ["gaseous", false], "a misty cloud: it can't attack or cast spells (the runtime's refusal)");
  const later = prefix => srdItem(prefix).system.definition.effects[0].ruleElements[0].data.action.damage[0].expression;
  assert.deepEqual([later("vitriolic-sphere-").number, later("acid-arrow-").default.number], [5, 2], "each spell's own Lingering Acid damage");
  assert.deepEqual(srdItem("raise-dead-phbspl").system.definition.effects.filter(effect => effect.type === "effect").map(effect => effect.restsLeft), [1, 2, 3, 4],
    "Resurrection Sickness: each Long Rest lifts 1 of the -4");
  const taxed = srdItem("resurrection-taxing-cast-").system.definition.effects.find(effect => effect.name === "Spell Taxed");
  assert.deepEqual([taxed.appliesTo, taxed.restsLeft, taxed.duration, taxed.ruleElements.map(rule => rule.type)],
    ["source", 1, undefined, ["RollMode", "Forbid"]], "on its caster until a Long Rest: no spells, Disadvantage on D20 Tests");
  assert.deepEqual(srdItem("magic-jar-cast-").system.definition.effects.map(effect => effect.conditionId ?? effect.name), ["Magic Jar"],
    "Magic Jar's row gives its own state, not dnd5e's catatonic Silenced (wave D MJ1)");
  const confused = srdItem("confusion-phbspl");
  const rolls = item => item.system.definition.effects[0].ruleElements.filter(rule => rule.type === "Trigger")
    .map(rule => [rule.data.event, rule.data.action.draw.formula]);
  const byHand = ["draw: what else its result's text says is by hand"];
  assert.deepEqual([rolls(confused), confused.flags.wildpath.conversion.notes], [[["turn.started", "1d10"]], byHand], "Confusion rolls its behavior each turn");
  const glabrezu = packed("srd-creatures", "glabrezu-mmGlabrezu000000");
  const cast = glabrezu.items.find(item => item.name === "Confusion");
  assert.deepEqual([rolls(cast), cast.flags.wildpath.conversion.notes], [[["turn.started", "1d10"]], byHand], "a creature's Confusion rolls it too");
  const hag = packed("srd-creatures", "green-hag-mmGreenHag000000");
  assert.deepEqual([srdItem("dancing-lights-move-lights-"), hag.items.find(item => item.name === "Dancing Lights")]
    .map(item => item.flags.wildpath.conversion.notes.some(note => note.startsWith("concentration: nothing"))), [false, false],
    "a cantrip's later activity goes on with its first's concentration");
  // At a cost of its own it is no casting, and only while the spell runs; Elementalism's other uses are castings.
  assert.deepEqual(["dancing-lights-move-lights-", "produce-flame-hurl-fire-", "elementalism-sculpt-"].map(prefix => srdItem(prefix).system.definition)
    .map(({metadata, requires, tags}) => [metadata.followUp, requires?.hasCondition, tags.filter(tag => tag.startsWith("component:"))]),
  [[true, "dancing-lights", ["component:none"]], [true, "produce-flame", ["component:none"]], [undefined, undefined, ["component:verbal", "component:somatic"]]]);
  assert.equal(srdItem("produce-flame-cast-").system.definition.effects[0].slug, "produce-flame", "its flame is that marker");
  // The hand interposed: its own space is Difficult Terrain for its caster's enemies, who can enter it.
  const [interposed] = packed("srd-creatures", "arcane-hand-").items.find(item => item.name === "Interposing Hand").system.definition.effects;
  assert.deepEqual(interposed.ruleElements.map(rule => rule.data.domains?.[0] ?? rule.data.area.persistence), ["occupancy.share",
    {includesSpace: true, affects: "enemies", difficultTerrain: {types: []}, triggers: []}]);
  // An item's copies of a spell's two castings keep each its own gaps.
  assert.deepEqual(["staff-of-frost-wall-of-ice-98", "staff-of-frost-wall-of-ice-create-panels-"].map(prefix => srdItem(prefix).flags.wildpath.conversion.notes.length), [1, 0]);
  const cube = packed("srd-creatures", "gelatinous-cube-mmGelatinousCube");
  const engulf = cube.items.find(item => item.name === "Engulf (Save)").system.definition;
  assert.deepEqual([engulf.targeting.type, engulf.range.type], ["single", "special"], "the engulfed creature saves, not the cube");
  assert.deepEqual(engulf.effects.map(effect => effect.conditionId ?? effect.slug), ["coverTotal", "restrained", "suffocating", "engulf-barred-components"],
    "an engulfed creature can't breathe, nor cast a Verbal spell");
  assert.deepEqual(["raise-dead-phbspl", "shining-smite-phbspl", "potion-of-healing-dmg"].map(prefix => srdItem(prefix).system.definition)
    .map(({targeting, range}) => [targeting.type, range.type]), [["single", "special"], ["single", "special"], ["single", "touch"]],
  "Raise Dead's dead creature, a smite's creature hit; a potion is drunk or given within 5 feet, never healing one anywhere");
  // Scrying's save (dnd5e's "any" target at self range) is its target's, wherever it is, on the spell, an item's and a creature's cast.
  assert.deepEqual([srdItem("scrying-secondhand-and-picture-phbspl").system.definition, srdItem("crystal-ball-scrying-1").system.definition,
    hag.items.find(item => item.name === "Scrying").system.definition].map(({targeting, range}) => [targeting.type, range.type]),
  [["single", "special"], ["single", "special"], ["single", "special"]], "the scried creature saves, not its caster");
  const burst = srdItem("sorcerous-burst-").system.definition;
  assert.deepEqual([burst.damage[0].expression.rows[1], burst.configuration[0].type], [{type: "dice", number: 1, faces: 8}, "damage-type"],
    "Sorcerous Burst: its 1d8 of a chosen type (its dice don't explode)");
  // Difficult Terrain: dnd5e's region behavior (Web's webs), the text's (Grease), not an optional one (Speak with Plants).
  const terrain = prefix => srdItem(prefix).system.definition.area?.persistence?.difficultTerrain ?? null;
  assert.deepEqual([terrain("web-phbspl"), terrain("grease-phbspl"), terrain("speak-with-plants-phbspl")],
    [{types: ["web"]}, {types: []}, null]);
  assert.deepEqual(srdItem("entangle-phbspl").system.definition.area.persistence.triggers, [], "Entangle lasts for its terrain alone");
  // Earthquake and the Earth Ring's copy: the save again as its caster's turn ends, on the ground only; its Prone outlasts it.
  // Its fissures first (once in the area's life), then the structures' GM card, then the save (wave D EQ3).
  for ( const prefix of ["earthquake-cast-phbspl", "earth-ring-of-elemental-command-earthquake-"] ) {
    const {area: {persistence}, effects, gmPrompt} = srdItem(prefix).system.definition;
    assert.deepEqual([persistence.elevation, persistence.triggers.map(trigger => [trigger.on, trigger.turnOf, trigger.once,
      trigger.action.effects?.[0].conditionId ?? Object.keys(trigger.action).find(key => ["opens", "gmPrompt"].includes(key))]),
    effects.map(effect => effect.concentration)], [{bottom: 0, top: 0}, [[["turn.ended"], "source", "area", "opens"],
      [["turn.ended"], "source", undefined, "gmPrompt"], [["turn.ended"], "source", undefined, "prone"]], [undefined]], prefix);
    const {opens} = persistence.triggers[0].action;
    assert.deepEqual([opens.count, opens.width, opens.persistence.walls, opens.persistence.dispellable, opens.persistence.elevation,
      opens.persistence.triggers[0].action.gmPrompt[0].action.fall], [{type: "dice", number: 1, faces: 6}, {value: 10, unit: "ft"}, "open",
      false, {bottom: 0, top: 0}, {}], prefix);
    assert.deepEqual(gmPrompt.map(entry => [entry.for, entry.action.tags.includes("affects:objects"), entry.action.damage[0].expression]),
      [["picked", true, {type: "constant", value: 50}], ["picked", true, {type: "dice", number: 12, faces: 6}]], prefix);
    assert.deepEqual(persistence.triggers[1].action.gmPrompt, gmPrompt, prefix);
    assert.equal(persistence.oncePerTurn, undefined, prefix);
    assert.ok(srdItem(prefix).flags.wildpath.conversion.notes.includes("collapse: what else its sentence says is by hand"), prefix);
  }
  assert.ok(!srdItem("earth-ring-of-elemental-command-earthquake-").flags.wildpath.conversion.notes.some(note => note.includes("passive")));
  // The Thunderous Greatclub's Earthquake is an instant area: its structures, who concentrates and its fissure are its GM's
  // card (ACTIONS_BY_HAND), as are the Horn of Blasting's glass objects and what swims where a Freezing Sphere strikes water.
  const club = srdItem("thunderous-greatclub-earthquake-save-").system.definition;
  assert.deepEqual([club.gmPrompt.map(({for: picks, action}) => [picks, action.label, action.save?.dc.value, action.ends ?? action.fall ?? action.damage[0].expression]), club.area.persistence],
    [[["picked", "Object Damage", undefined, {type: "constant", value: 50}], ["picked", "Concentration Save", 20, {concentration: true, on: "failure"}],
      ["picked", "Fissure", 20, {feet: 30}]], undefined]);
  assert.deepEqual(["horn-of-blasting-blow-horn-", "freezing-sphere-cast-and-fire-", "freezing-sphere-throw-"].map(prefix =>
    srdItem(prefix).system.definition.gmPrompt.map(entry => entry.action.label)), [["Object Damage"], ["Freeze Water"], ["Freeze Water"]]);
  const [{action: {effects: [frozen]}}] = srdItem("freezing-sphere-cast-and-fire-").system.definition.gmPrompt;
  assert.deepEqual([frozen.conditionId, frozen.metadata.escapeDC], ["restrained", srdItem("freezing-sphere-cast-and-fire-").system.definition.save.dc]);
  // The Cloak of the Bat flies once its edges are gripped, until Bright Light or without it, and changes shape only out of
  // Bright Light, into a Bat that keeps its wearer's mind, without a save.
  const dim = {not: {equals: {path: "inBrightLight", value: true}}};
  const grip = srdItem("cloak-of-the-bat-grip-edges-");
  const {costs, requires, effects: [flies]} = grip.system.definition;
  assert.deepEqual([costs.allOf, requires, flies.ruleElements.map(({type, data}) => [type, data]), flies.metadata.endsWhen, grip.flags.wildpath.conversion.notes],
    [[], dim, [["GrantMovement", {mode: "fly", distance: 40}]], [{when: "place", where: dim.not}, "itemGone"], []]);
  const bat = srdItem("cloak-of-the-bat-polymorph-").system.definition;
  assert.deepEqual([bat.save, bat.requires, bat.configuration[0].options.map(option => option.label), bat.transform.takes.some(path => path.includes("wits"))],
    [undefined, dim, ["Bat (CR 0)"], false]);
  // Prismatic Wall blinds whoever comes within 20 feet of it or starts its turn there, once a turn, unless already Blinded.
  for ( const prefix of ["prismatic-wall-create-wall-", "prismatic-wall-create-globe-"] ) {
    const {distance, persistence} = srdItem(prefix).system.definition.area.persistence.margin;
    const [{on, action}] = persistence.triggers;
    assert.deepEqual([distance, persistence.affects, on, action.save.ability, action.effects[0].conditionId, action.targeting.eligible],
      [20, "enemies", ["area.entered", "turn.started"], "fortitude", "blinded", {not: {hasCondition: "blinded"}}], prefix);
  }
  // A Sphere of Annihilation is sent into a creature only by whoever took control of it.
  const control = srdItem("sphere-of-annihilation-control-").system.definition;
  const sent = srdItem("sphere-of-annihilation-engulfed-").system.definition;
  assert.deepEqual([control.check, control.effects[0].slug], [{ability: "intellect", skill: "arcana", dc: {value: 25}}, sent.requires.hasCondition]);
  assert.deepEqual([sent.costs.allOf[0].capability, sent.save.dc.value, sent.damage[0].saveOutcomePolicy, sent.killsAtZero], ["bonus-action", 19, {success: "none", failure: "full"}, true]);
  assert.match(srdItem("sphere-of-annihilation-control-").flags.wildpath.conversion.notes.join(), /moving it.*by hand/);
  // What breaks concentration: Earthquake, its copy and Sleet Storm on a failed save (Sleet Storm's triggers only); the
  // Tarrasque's World-Shaking Movement on every creature in it; not the Greatclub's Earthquake, whose second save does it.
  const failed = {concentration: true, on: "failure"};
  const ends = definition => [definition.ends, definition.area?.persistence?.triggers?.map(trigger => trigger.action.ends)];
  const tarrasque = packed("srd-creatures", "tarrasque-mmTarrasque00000");
  assert.deepEqual(["earthquake-cast-phbspl", "earth-ring-of-elemental-command-earthquake-", "sleet-storm-phbspl",
    "thunderous-greatclub-earthquake-save-"].map(prefix => ends(srdItem(prefix).system.definition)),
  // Earthquake's openings and structures triggers end nothing; its save's does.
  [[failed, [undefined, undefined, failed]], [failed, [undefined, undefined, failed]], [undefined, [failed, failed]], [undefined, undefined]]);
  const shaking = tarrasque.items.find(item => item.name === "World-Shaking Movement").system.definition;
  assert.deepEqual([shaking.ends, shaking.effects.map(effect => [effect.conditionId, effect.maxSize])], [{concentration: true}, [["prone", "medium"]]],
    "only a Medium or smaller creature is knocked Prone");
  // Wall of Ice's Panels: a lasting wall of 10-foot sections (AC 12, 30 Hit Points, Cold, Poison and Psychic immune, Fire
  // vulnerable), each leaving Frigid Air, a crossing a Constitution save once a turn whose 5d6 grows 1d6 a slot (wave D WI1).
  // Its Globe, and the item and creature casts that keep only the Globe, have none (Q143).
  const panels = srdItem("wall-of-ice-create-panels-");
  const {blocks, sections} = panels.system.definition.area.persistence;
  const [frigid] = sections.leaves.triggers;
  assert.deepEqual([blocks, sections.size, sections.ac, sections.hp, sections.ruleElements.map(rule => [rule.type, rule.data.damageTypes]),
    frigid.on, frigid.once, frigid.action.label, frigid.action.save.ability, frigid.action.damage[0].expression],
  [["move", "sight"], 10, 12, 30, [["GrantImmunity", ["cold", "poison", "psychic"]], ["GrantVulnerability", ["fire"]]],
    ["area.entered", "area.exited"], "turn", "Frigid Air", "fortitude", {type: "dice", number: 5, faces: 6}]);
  assert.deepEqual(panels.system.definition.configuration[0].effects.map(effect => [effect.componentIds[0], effect.dice.number]),
    [["damage-1", 2], ["leaves-damage-1", 1]]);
  assert.deepEqual([panels.system.definition.costs.allOf, panels.flags.wildpath.conversion.notes], [[{capability: "action", amount: 1}], []]);
  assert.equal(validateActionDefinition(panels.system.definition).ok, true);
  // (By file id: each cast's Panels file shares its name's start.)
  assert.deepEqual(["wall-of-ice-create-globe-", "staff-of-frost-wall-of-ice-98mq", "water-ring-of-elemental-command-wall-of-ice-igwh"]
    .map(prefix => srdItem(prefix).system.definition.area), Array(3).fill({shape: "radial", size: {value: 10, unit: "ft"}}));
  // Those casts keep the Panels too, as another cast of the spell spending the same charges.
  for ( const [prefix, id] of [["staff-of-frost-wall-of-ice-", "98mq"], ["water-ring-of-elemental-command-wall-of-ice-", "igwh"]] ) {
    const [globe, castPanels] = [srdItem(`${prefix}${id}`), srdItem(`${prefix}create-panels-`)];
    assert.deepEqual(castPanels.system.definition.costs, globe.system.definition.costs, prefix);
    assert.deepEqual(castPanels.system.definition.area.persistence.sections.size, 10, prefix);
    assert.ok(![globe, castPanels].some(item => item.flags.wildpath.conversion.notes.some(note => note.startsWith("cast: only"))), prefix);
  }
  // Nine Scrying casts on a Crystal Ball, at will as its first is; a creature's other cast spends its once a day (an Adult
  // Blue Dragon's Scrying); a Lich's Dimension Door (damage) goes on with its
  // once-a-day cast and spends nothing; a Helm of Brilliance's spends the spell's gem, and its Prismatic Spray's later Violet save, which
  // spends no slot, none; a Druid's Moonbeam (Move) is its cast's later use, moving the area that cast leaves. A potion that
  // gives "the effect of" Detect Thoughts keeps Probe Deeper by hand.
  assert.equal(packFiles("srd-items").filter(file => /^crystal-ball-scrying-/.test(file)).length, 9);
  const creature = file => packed("srd-creatures", file).items;
  const scrying = creature("adult-blue-dragon-mmAdultBlueDrago").filter(item => /^Scrying\b/.test(item.name)).map(item => item.system.definition.costs);
  assert.deepEqual([scrying.length, scrying[0].allOf.length, new Set(scrying.map(costs => JSON.stringify(costs))).size], [9, 2, 1]);
  const lich = creature("lich-mmLich0000000000");
  assert.deepEqual(["Dimension Door", "Dimension Door (damage)"].map(name => lich.find(item => item.name === name).system.definition.costs.allOf.length), [2, 0]);
  assert.deepEqual(["helm-of-brilliance-prismatic-spray-violet-save-wis-", "helm-of-brilliance-wall-of-fire-create-ring-"].map(prefix =>
    srdItem(prefix).system.definition.costs.allOf.at(-1).capability), ["action", "helm-of-brilliance-ruby"]);
  const druid = creature("druid-mmDruid000000000");
  const [moonbeam, move] = ["Moonbeam", "Moonbeam (Move)"].map(name => druid.find(item => item.name === name).system.definition);
  assert.deepEqual([move.moveArea.of, move.costs], [moonbeam.id, {allOf: [{capability: "action", amount: 1}]}], "no use of its own");
  // A potion's drinker probes deeper too, only while the potion's Detect Thoughts marker lasts.
  assert.deepEqual(srdItem("potion-of-mind-reading-detect-thoughts-8c00").flags.wildpath.conversion.notes.filter(note => note.startsWith("cast: only")), []);
  assert.deepEqual(srdItem("potion-of-mind-reading-detect-thoughts-probe-deeper").system.definition.requires.all[0], {hasCondition: "detect-thoughts"});
  // A Brass Dragon's 1/day Detect Thoughts probes deeper on a later turn without spending another (its text's "on your next turn").
  const probe = creature("adult-brass-dragon-mmAdultBrassDrag").find(item => item.name === "Detect Thoughts (Probe Deeper)").system.definition;
  assert.deepEqual([probe.costs, probe.metadata.followUp, probe.requires.all[0]], [{allOf: [{capability: "action", amount: 1}]}, true,
    {hasCondition: "detect-thoughts"}], "only while its cast's marker lasts");
  // A Storm Giant's Control Weather changes the conditions again only while its cast's marker lasts, not by hand.
  const giant = packed("srd-creatures", "storm-giant-mmStormGiant0000");
  const [weather, change] = ["Control Weather", "Control Weather (Change Conditions)"].map(name => giant.items.find(item => item.name === name).system.definition);
  assert.deepEqual([weather.effects[0].slug, weather.concentration, change.requires], ["control-weather", undefined, {hasCondition: "control-weather"}]);
  assert.ok(!giant.flags.wildpath.conversion.notes.some(note => note.includes("with no cost of its own")));
  // Escapes the text names: Web's hold ends on leaving its webs; Iron Bands' passive Break Check is its Restrained's DC 20.
  assert.deepEqual(srdItem("web-phbspl").system.definition.area.persistence.triggers[0].action.effects[0].metadata,
    {escapeDC: "save", escapeSkills: ["athletics"], endsWhen: "leavesArea"});
  assert.deepEqual(srdItem("entangle-phbspl").system.definition.effects[0].metadata, {escapeDC: "save", escapeSkills: ["athletics"]});
  const bands = srdItem("iron-bands-throw-bands-").system.definition.effects[0].metadata;
  assert.deepEqual([bands.escapeDC, bands.escapeSkills, bands.escapeByOthers], [20, ["athletics"], true],
    "a creature that can touch the bands may break them (Free)");
  assert.deepEqual(Object.keys(bands.escapeAdds), ["escape", "free"], "a failed try locks its attempter out (wave E C7)");
  assert.deepEqual([srdItem("iron-bands-1j4").flags.wildpath.conversion.notes, bands.escapeItem], [[], "destroy"],
    "its item destroyed once its creature escapes (wave E C9)");
  const sprung = srdItem("falling-net-trigger-1-4-");
  assert.ok(!sprung.flags.wildpath.conversion.notes.includes("escape: destroying what holds it is by hand"),
    "reducing the Net to 0 Hit Points is its body's (wave E C7)");
  assert.deepEqual(sprung.system.definition.area.persistence.triggers[0].action.effects[0].metadata.holder,
    {name: "Net", ac: 10, hp: 5, ruleElements: [{schemaVersion: 1, id: "holder-immunity", type: "GrantImmunity",
      data: {damageTypes: ["bludgeoning", "poison", "psychic"]}}]});
  assert.deepEqual(srdItem("freedom-of-movement-phbspl").system.definition.effects[0].ruleElements
    .filter(rule => rule.data.domains?.[0]?.startsWith("terrain")).map(rule => rule.data), [{domains: ["terrain.ignore"],
    modifierType: "untyped", value: 1}], "it ignores all Difficult Terrain");
  const torch = srdItem("torch-phbagTorch").system.definition;
  assert.deepEqual([torch.targeting.type, torch.range, torch.area], ["single", {type: "reach", distance: {value: 5, unit: "ft"}}, undefined],
    "a Torch hits one creature in reach; its 40-foot template is its light");
  assert.equal(srdItem("vampiric-touch-phbspl").system.definition.targeting.type, "single", "a melee spell attack at \"self\" range");
  const wall = srdItem("wall-of-fire-create-wall-").system.definition;
  const repeat = wall.area.persistence.triggers[0].action;
  assert.deepEqual([Boolean(wall.save), repeat.save, repeat.damage[0].saveOutcomePolicy], [true, undefined, undefined],
    "Wall of Fire: a save when it appears, none for entering it or ending a turn there");
});

test("size and range limits on offers: Hill's Tumble, Trip and Repelling Blast Large or smaller; Retaliation within 5 ft", () => {
  const read = prefix => srdItem(prefix).system;
  const predicate = prefix => read(prefix).ruleElements.find(rule => rule.type === "Trigger").data.triggerPredicate;
  const sized = (prefix, size) => evaluatePredicate(predicate(prefix), {event: {data: {targetSize: size}}}).ok;
  for ( const prefix of ["hill-s-tumble", "cunning-strike-trip", "repelling-blast"] ) {
    assert.deepEqual([sized(prefix, "large"), sized(prefix, "huge"), sized(prefix, undefined)], [true, false, true], prefix);
  }
  assert.equal(read("cunning-strike-trip").definition.effects[0].maxSize, "large");
  assert.equal(read("eldritch-smite-").definition.effects[0].maxSize, "huge");
  const near = distance => evaluatePredicate(predicate("retaliation-").atMost ? {atMost: {...predicate("retaliation-").atMost,
    path: "event.data.relations.me.distance"}} : null, {event: {data: {relations: {me: {distance}}}}}).ok;
  assert.deepEqual([near(5), near(10)], [true, false]);
});

test("a species whose text gives another Speed than 30 feet changes its character's; a Wood Elf's comes from its lineage alone", () => {
  const speeds = (pack, prefix) => (packed(pack, prefix).system.ruleElements ?? []).filter(rule => rule.data?.domains?.includes("resources.movement.max"))
    .map(rule => rule.data.value);
  assert.deepEqual(speeds("srd-classes", "goliath-"), [5]);
  assert.deepEqual(["elf-wood-", "dwarf-", "human-"].flatMap(prefix => speeds("srd-classes", prefix)), []);
  assert.deepEqual(speeds("srd-items", "elven-lineage-wood-elf-"), [5]);
});

test("senses: creatures', species' and effects' Darkvision, Blindsight, Tremorsense and Truesight become GrantSense", () => {
  assert.deepEqual(senseRules({ranges: {darkvision: 120, blindsight: null}}).map(rule => rule.data), [{sense: "darkvision", range: 120}]);
  assert.deepEqual(senseRules({darkvision: 60, trueseight: 30}).map(rule => rule.data), [{sense: "darkvision", range: 60},
    {sense: "truesight", range: 30}], "older keys, and the SRD's misspelling");
  assert.deepEqual(packed("srd-classes", "dwarf-").system.ruleElements.map(rule => rule.data), [{sense: "darkvision", range: 120}]);
  assert.deepEqual(packed("srd-items", "witch-sight-").system.ruleElements.map(rule => [rule.type, rule.data.sense, rule.data.range]),
    [["GrantSense", "truesight", 30]]);
  assert.deepEqual(packed("srd-items", "devil-s-sight-").system.ruleElements.map(rule => rule.data), [{sense: "devilsSight", range: 120}],
    "Devil's Sight is its own sense (it sees through magical Darkness), not Darkvision");
});

test("senses: \"blind beyond this radius\" becomes a blindBeyond limit at its Blindsight's range, without its by-hand note", () => {
  assertReads(text => blindBeyondRange({ranges: {blindsight: 30}, special: text}), {reads: [
    {text: "Blind beyond this radius", expected: 30},
    {text: "(blind beyond this radius.)", expected: 30}
  ], misses: [
    {name: "more than the limit", text: "blind beyond this radius; it smells blood within 1 mile"},
    {name: "another special sense", text: "sees through illusions within 10 feet"},
    {name: "no text", text: ""}
  ]});
  assert.equal(blindBeyondRange({special: "Blind beyond this radius"}), null, "no Blindsight range to limit it to");
  const construct = special => convertActor({_id: "plateguard000001", name: "Plate Guard", type: "npc", items: [], system: {source: SRD,
    details: {cr: 1}, abilities: {}, attributes: {hp: {max: 30}, movement: {walk: "25"}, ac: {calc: "flat", flat: 18},
      senses: {ranges: {blindsight: 60}, special}}, traits: {size: "med"}}});
  const limited = construct("Blind beyond this radius");
  assert.deepEqual(limited.actor.items.find(item => item.name === "Traits").system.ruleElements
    .filter(rule => rule.type === "GrantSense").map(rule => rule.data), [{sense: "blindsight", range: 60}, {sense: "blindBeyond", range: 60}]);
  assert.ok(!limited.notes.some(note => note.startsWith("senses:")));
  assert.ok(construct("smells blood").notes.includes("senses: \"smells blood\" by hand"), "other text keeps its note");
});

test("languages convert: a background's choices and a creature's own, with its free text and Telepathy", () => {
  const acolyte = packed("srd-classes", "acolyte-");
  assert.ok(JSON.stringify(acolyte.system.advancement).includes("languages:"), "its language step");
  assert.equal(JSON.stringify(acolyte.flags.wildpath.conversion.notes).includes("languages are not tracked"), false);
  const aboleth = packed("srd-creatures", "aboleth-");
  assert.deepEqual(aboleth.system.training.languages, ["deep"]);
  assert.deepEqual(aboleth.items.flatMap(item => item.system.ruleElements ?? []).filter(rule => rule.type === "GrantLanguage")
    .map(rule => rule.data), [{language: "telepathy", range: 120}], "its Telepathy is a rule with its range");
  // Gear's Telepathy is its rule while worn (30 feet), no longer a note.
  const helm = packed("srd-items", "helm-of-telepathy-dmg");
  assert.deepEqual(helm.system.ruleElements.filter(rule => rule.type === "GrantLanguage").map(rule => rule.data), [{language: "telepathy", range: 30}]);
  assert.equal(JSON.stringify(helm.flags.wildpath.conversion.notes).includes("traits.languages"), false);
  // The language spells: their understanding as rules.
  const understood = prefix => packed("srd-items", prefix).system.definition.effects.flatMap(effect => effect.ruleElements).map(rule => rule.data);
  assert.deepEqual([understood("comprehend-languages-"), understood("tongues-"), understood("speak-with-animals-"), understood("telepathic-bond-")],
    [[{language: "any"}], [{language: "any", spokenOnly: true, understood: true}], [{language: "beasts", spokenOnly: true}],
      [{language: "telepathy", bond: true}]]);
  // An effect a summon applies is the summoned creature's: the Onyx Dog's holder gets no Common, Blindsight or Intellect.
  const onyx = packed("srd-items", "onyx-dog-");
  assert.deepEqual([onyx.system.ruleElements, onyx.flags.wildpath.training], [[], undefined]);
});

test("the Diviner's Portent carries its dice by wizard level; nothing to use, no note", () => {
  const portent = convertItem({_id: "testPortent00001", name: "Portent", type: "feat",
    system: {identifier: "portent", description: {value: "<p>Roll two d20s.</p>"}, activities: {}, source: {license: "test"},
      uses: {max: "1", spent: 0, recovery: [{period: "lr", type: "recoverAll"}]}}},
  {licensed: () => true, book: "PHB"});
  const [feature] = portent.items;
  assert.equal(feature.type, "feature");
  assert.deepEqual(feature.flags.wildpath.portentDice, {type: "table", key: {type: "class-level", class: "wizard"}, rows: {1: 2, 14: 3}});
  assert.deepEqual(feature.flags.wildpath.conversion.notes, []);
  assert.deepEqual(feature.system.ruleElements, [], "its dnd5e use count is no pool");
});

test("prerequisites from dnd5e's data and requirements text, on chosen things only", () => {
  assert.deepEqual(prerequisitesOf({prerequisites: {level: 4}, requirements: "Strength or Dexterity 13+"}),
    {level: 4, abilities: [{ability: "might", min: 13}, {ability: "agility", min: 13}]});
  assert.deepEqual(prerequisitesOf({requirements: "Intelligence, Wisdom, or Charisma 13+"}).abilities.map(entry => entry.ability),
    ["intellect", "wits", "presence"]);
  assert.deepEqual(prerequisitesOf({requirements: "Heavy Armor Training"}), {training: {armor: "heavy"}});
  assert.deepEqual(prerequisitesOf({requirements: "Warlock 5"}), {classLevel: {class: "warlock", min: 5}});
  assert.deepEqual(prerequisitesOf({requirements: "Pact of the Blade Invocation"}), {items: ["pact-of-the-blade"]});
  assert.deepEqual(prerequisitesOf({requirements: "Spellcasting or Pact Magic Feature"}), {spellcasting: true});
  assert.deepEqual(prerequisitesOf({prerequisites: {level: 2, repeatable: true}, requirements: "Warlock Cantrip That Deals Damage"}),
    {level: 2, repeatable: true, text: "Warlock Cantrip That Deals Damage"});
  assert.equal(prerequisitesOf({}), null);
});

test("a feat giving another class's options: its choice from a pool by kind, and Metamagic Adept's 2 Sorcery Points", () => {
  const feat = identifier => convertItem({_id: `test${identifier.slice(0, 12)}`, name: identifier, type: "feat",
    system: {identifier, type: {value: "feat", subtype: ""}, description: {value: ""}, activities: {}, source: {license: "test"}}},
  {licensed: () => true, book: "Tasha"}).items[0];
  const adept = feat("eldritch-adept");
  assert.deepEqual(adept.system.advancement, [{level: 0, type: "choice", title: "Eldritch Invocation", count: 1, pool: {subtype: "eldritchInvocation"}}]);
  const metamagic = feat("metamagic-adept");
  assert.equal(metamagic.system.advancement[0].count, 2);
  assert.deepEqual(metamagic.system.ruleElements.map(rule => [rule.type, rule.data.resourceId, rule.data.maximum]), [["GrantResource", "font-of-magic", 2]]);
});

test("an empty effect named for its conditions gives them (Divine Word's \"Blinded, Deafened\")", () => {
  assert.deepEqual(effectStatuses({name: "Blinded, Deafened", statuses: []}), ["blinded", "deafened"]);
  assert.deepEqual(effectStatuses({name: "Deafened", statuses: []}), ["deafened"]);
  assert.deepEqual(effectStatuses({name: "Bark-like Skin", statuses: []}), [], "a name that is no condition");
  assert.deepEqual(effectStatuses({name: "Deafened", statuses: [], changes: [{key: "system.x", value: 1}]}), [], "an effect with changes keeps them");
});

test("Spare the Dying and a Healer's Kit make a creature at 0 Hit Points Stable", () => {
  const [spare] = convertItem({_id: "testSpareDying01", name: "Spare the Dying", type: "spell", effects: [{_id: "stab", name: "Stabilized", statuses: ["stable"]}],
    system: {source: SRD, identifier: "spare-the-dying", level: 0, preparation: {mode: "prepared"}, activation: {type: "action"},
      range: {units: "ft", value: "15 * pow(2, @scaling.increase)"}, target: {affects: {type: "creature", count: 1}, template: {}},
      activities: {a: activity("utility", {effects: [{_id: "stab"}]})}}}).items;
  assert.deepEqual([spare.system.definition.stabilize, spare.system.definition.effects, spare.flags.wildpath.conversion.notes], [true, undefined, []]);
});

test("a creature's own teleport written as a utility use is a teleport (a Blink Dog's), not one that does more", () => {
  const blink = (data={}) => convertItem({_id: "testBlinkDogTp01", name: "Teleport", type: "feat", effects: [], system: {source: SRD,
    description: {value: "<p>The blink dog teleports up to [[lookup @range.value activity=x]] feet to an unoccupied space it can see.</p>"},
    activities: {a: activity("utility", {activation: {type: "bonus", override: false}, range: {value: "40", units: "ft", override: true}, ...data})}}}).items[0];
  assert.deepEqual([blink().system.definition.teleport, blink().system.definition.targeting], [{distance: 40}, {type: "self"}]);
  assert.equal(blink({activation: {type: "reaction", override: false}}).system.definition.teleport, undefined, "a reaction that does more");
});

test("a one-turn effect ends where its 2024 text says, whatever dnd5e's data says", () => {
  const oneTurn = {value: 1, units: "turns", expiry: "turnStart"};
  const ghoul = "Constitution Saving Throw: DC 10. Failure: The target has the Paralyzed condition until the end of its next turn.";
  assert.deepEqual(textBoundExpiry(oneTurn, ghoul), {value: 1, units: "turns", expiry: "targetTurnEnd"});
  assert.deepEqual(textBoundExpiry({value: 1, units: "rounds", expiry: "turnEnd"}, "it can't take Reactions until the start of its next turn"),
    {value: 1, units: "rounds", expiry: "targetTurnStart"});
  assert.deepEqual(textBoundExpiry(oneTurn, "until the end of your next turn"), {value: 1, units: "turns", expiry: "sourceTurnEnd"},
    "the caster's turn is not the target's: its source's");
  assert.equal(textBoundExpiry(oneTurn, "until the start of its next turn, then until the end of its next turn"), oneTurn,
    "two boundaries: the data stands");
  const minute = {value: 10, units: "rounds", expiry: "turnStart"};
  assert.equal(textBoundExpiry(minute, "it can't move until the end of its next turn"), minute, "only a one-turn duration");
  assert.equal(textBoundExpiry(null, ghoul), null);
});

test("a Failure by 5 or More section: the conditions only it names, how long, and whether damage ends them", () => {
  const homunculus = "Failure: The target has the Poisoned condition until the end of the homunculus's next turn. Failure by 5 or More: "
    + "The target has the &amp;Reference[Poisoned apply=false] condition for 1 minute. While Poisoned, the target has the "
    + "&amp;Reference[Unconscious apply=false] condition, which ends early if the target takes any damage.";
  const pseudodragon = "Failure: 5 (2d4) Poison damage, and the target has the Poisoned condition for 1 hour. Failure by 5 or More: While "
    + "Poisoned, the target also has the Unconscious condition, which ends early if the target takes damage or a creature wakes it.";
  assertReads(failureByMargin, {none: null, reads: [
    {name: "homunculus", text: homunculus, expected: {by: 5, only: ["unconscious"], duration: {value: 1, units: "minutes"}, endsOnDamage: true}},
    {name: "pseudodragon", text: pseudodragon, expected: {by: 5, only: ["unconscious"], duration: {value: 1, units: "hours"}, endsOnDamage: true}},
    // 2014: "If the target fails the saving throw by 5 or more, it is also paralyzed" (its own time, else the failure's).
    {name: "2014 wording", text: "If the target fails the saving throw by 5 or more, it is also &amp;Reference[paralyzed]{paralyzed} for "
      + "the same duration.", expected: {by: 5, only: ["paralyzed"], duration: null, endsOnDamage: false}}
  ], misses: [
    {name: "no margin", text: "Failure: The target has the Prone condition."},
    {name: "no condition", text: "If the target fails the saving throw by 5 or more, it is also confused."},
    {name: "no condition, another rider", text: "If the target fails the saving throw by 5 or more, the target also ages 1d4 years."}
  ]});
});

test("an activity reads its own paragraph: a staff's Magic action is not a hit offer because another property says \"when you hit\"", () => {
  const staff = {name: "Staff of Thunder and Lightning", system: {description: {value: "<p><em>Lightning.</em> When you hit with a melee attack "
    + "using the staff, you can cause the target to take an extra 2d6 Lightning damage.</p><p><em>Thunder and Lightning.</em> Immediately after "
    + "you hit, you can take a Bonus Action.</p><p><em>Thunderclap.</em> You can take a Magic action to cause the staff to produce a "
    + "thunderclap.</p>"}, activities: {a: {name: "Lightning"}, b: {name: "Thunder and Lightning"}, c: {name: "Thunderclap"}}}};
  assert.match(activityText(staff, {name: "Thunderclap"}), /^Thunderclap\. You can take a Magic action/u);
  assert.doesNotMatch(activityText(staff, {name: "Thunderclap"}), /when you hit/iu);
  assert.match(activityText(staff, {name: "Lightning"}), /^Lightning\. When you hit/u);
  assert.doesNotMatch(activityText(staff, {name: "Lightning"}), /Thunderclap/u, "up to the next activity's paragraph");
  assert.match(activityText(staff, {name: "Unnamed"}), /Lightning\. When you hit/u, "no paragraph of its own: the whole text");
});

test("bloodied and wounded-target traits (Bloodied Frenzy, Bloodied Fury, Blood Frenzy) and Blurred Form become roll modes", () => {
  const feature = (identifier, name, text) => convertItem({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "feat",
    img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, activities: {}, description: {value: `<p>${text}</p>`}}}).items[0];
  const modes = (item, domains, context) => rollModesFromRuleElements([{ruleElements: item.system.ruleElements}], {domains, context})
    .map(entry => entry.mode ?? entry);
  const health = value => ({actorSystem: {resources: {health: {value, max: 67}}}});
  const frenzy = feature("bloodied-frenzy", "Bloodied Frenzy", "While Bloodied, the berserker has Advantage on attack rolls and saving throws.");
  assert.deepEqual(modes(frenzy, ["save"], health(33)), ["advantage"], "33 of 67 is Bloodied");
  assert.deepEqual(modes(frenzy, ["attack"], health(34)), [], "34 of 67 is not");
  const fury = feature("bloodied-fury", "Bloodied Fury", "While Bloodied, the boar has Advantage on attack rolls.");
  assert.deepEqual([modes(fury, ["attack"], health(10)), modes(fury, ["save"], health(10))], [["advantage"], []]);
  const blood = feature("blood-frenzy", "Blood Frenzy", "The sahuagin warrior has Advantage on attack rolls against any creature that doesn't have all its Hit Points.");
  assert.deepEqual([modes(blood, ["attack"], {attack: {targetDamaged: true}}), modes(blood, ["attack"], {attack: {targetDamaged: false}})],
    [["advantage"], []]);
  assert.deepEqual(feature("blood-frenzy", "Blood Frenzy", "The sahuagin has advantage on melee attack rolls against any creature that "
    + "doesn't have all its hit points.").system.ruleElements[0].data.domains, ["attack.melee"], "2014: melee attack rolls");
  const blurred = feature("blurred-form", "Blurred Form", "Attack rolls against the steam mephit are made with Disadvantage unless the steam "
    + "mephit has the Incapacitated condition.");
  assert.deepEqual([modes(blurred, ["attacked"], {conditions: []}), modes(blurred, ["attacked"], {conditions: ["stunned"]})], [["disadvantage"], []]);
  for ( const item of [frenzy, fury, blood, blurred] ) {
    assert.equal(item.flags.wildpath.conversion.notes.some(note => /^silent: /u.test(note)), false, `${item.name} is not silent`);
  }
});

test("class and species silent features: Precise Hunter, Mindless Rage, the Wood Elf's Speed, the Fiendish Legacies' resistances", () => {
  const feature = (identifier, name, text="") => convertItem({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16), name,
    type: "feat", img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, activities: {}, type: {value: "class"},
      description: {value: `<p>${text}</p>`}}}).items[0];
  const owners = item => [{ruleElements: item.system.ruleElements}];
  const precise = feature("precise-hunter", "Precise Hunter", "You have Advantage on attack rolls against the creature currently marked by your Hunter's Mark.");
  const modes = context => rollModesFromRuleElements(owners(precise), {domains: ["attack"], context}).map(entry => entry.mode ?? entry);
  assert.deepEqual([modes({attack: {fromAttacker: {"hunters-mark": true}}}), modes({attack: {fromAttacker: {}}})], [["advantage"], []]);
  const mindless = feature("mindless-rage", "Mindless Rage", "You have Immunity to the Charmed and Frightened conditions while your Rage is active.");
  assert.deepEqual([conditionImmunitiesFromRuleElements(owners(mindless), {conditions: ["raging"]}).sort(),
    conditionImmunitiesFromRuleElements(owners(mindless), {conditions: []})], [["charmed", "frightened"], []]);
  const wood = feature("elven-lineage-wood-elf", "Elven Lineage, Wood Elf", "Your Speed increases to 35 feet.");
  assert.deepEqual(wood.system.ruleElements.map(rule => [rule.type, rule.data.domains, rule.data.value]), [["Modifier", ["resources.movement.max"], 5]]);
  const resists = ["abyssal", "chthonic", "infernal"].map(kind => feature(`fiendish-legacy-${kind}`, `Fiendish Legacy, ${kind}`,
    "You have Resistance to some damage.").system.ruleElements[0]);
  assert.deepEqual(resists.map(rule => [rule.type, rule.data.damageTypes]), [["GrantResistance", ["poison"]], ["GrantResistance", ["necrotic"]],
    ["GrantResistance", ["fire"]]]);
});

test("features that are Actions of their own: Tactical Shift and Instinctive Pounce answer their own Second Wind or Rage", () => {
  const actionOf = (identifier, name) => convertItem({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "feat",
    img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, activities: {}, type: {value: "class"},
      description: {value: "<p>You can move up to half your Speed.</p>"}}}).items.find(item => item.type === "action");
  // A free one answering its event is its feature's own Trigger carrying the Action: nothing to use by hand.
  const reactionOf = (identifier, name) => {
    const {items} = convertItem({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "feat",
      img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, activities: {}, type: {value: "class"},
        description: {value: "<p>You can move up to half your Speed.</p>"}}});
    assert.deepEqual(items.map(item => item.type), ["feature"], `${name}: no Action Item`);
    return items[0].system.ruleElements.find(rule => rule.type === "Trigger").data;
  };
  const shift = reactionOf("tactical-shift", "Tactical Shift");
  assert.equal(validateActionDefinition(shift.action).ok, true);
  assert.deepEqual([shift.action.costs.allOf, shift.policy, shift.event, shift.triggerPredicate.equals.value],
    [[], "always", "action.declared", "action:srd-second-wind"]);
  assert.equal(shift.action.effects[0].slug, "disengaged", "it provokes no Opportunity Attacks");
  const pounce = reactionOf("instinctive-pounce", "Instinctive Pounce");
  assert.equal(pounce.triggerPredicate.equals.value, "action:srd-rage-expend-rage");
  assert.equal(pounce.action.effects[0].slug, undefined, "it moves, but may provoke");
  const patron = actionOf("contact-patron", "Contact Patron");
  assert.deepEqual([patron.system.definition.costs.allOf, patron.system.ruleElements[0].data.recovery],
    [[{capability: "contact-patron", amount: 1}], "longRest"], "once per Long Rest, from its own pool");
  const confer = actionOf("confer-fire-resistance", "Confer Fire Resistance");
  assert.equal(validateActionDefinition(confer.system.definition).ok, true);
  assert.deepEqual([confer.system.definition.targeting.type, confer.system.definition.effects[0].ruleElements[0].data.damageTypes],
    ["single", ["fire"]]);
  // "to a rider while it is on the nightmare".
  assert.deepEqual([confer.system.definition.targeting.eligible, confer.system.definition.effects[0].endsWhen],
    [{equals: {path: "ridesSource", value: true}}, "dismounts"]);
});

test("Studied Attacks: a missed attack marks its target, and the fighter's next attack against it has Advantage", () => {
  const studied = convertItem({_id: "studiedattacks00", name: "Studied Attacks", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "studied-attacks", activities: {}, type: {value: "class"},
      description: {value: "<p>If you make an attack roll against a creature and miss, you have Advantage on your next attack roll against that creature.</p>"}}})
    .items;
  // Its feature's own Trigger carries the mark: no Action Item to mark a creature by hand.
  assert.deepEqual(studied.map(item => item.type), ["feature"]);
  const [{data: reaction}] = studied[0].system.ruleElements;
  assert.equal(validateActionDefinition(reaction.action).ok, true);
  assert.deepEqual([reaction.event, reaction.policy], ["attack.miss", "always"]);
  const [mark] = reaction.action.effects;
  assert.deepEqual([mark.slug, mark.endsWhen, mark.ruleElements[0].predicate], ["studied", "attackedBySource",
    {equals: {path: "attack.fromAttacker.studied", value: true}}]);
});

test("Inspiring Help: the sidekick's own Help and Assist put one effect on the creature helped, its die and its damage", () => {
  const {items, notes} = convertItem({_id: "inspiringhelp000", name: "Inspiring Help", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "inspiring-help", activities: {}, type: {value: "class"},
      description: {value: "<p>When it takes the Help action, the creature it helps adds a bonus to the d20 roll.</p>"}}});
  assert.deepEqual([items.map(item => [item.type, item.name]), notes], [[["feature", "Inspiring Help"], ["action", "Inspiring Help (Help)"],
    ["action", "Inspiring Help (Assist)"]], []], "not silent: two Actions");
  const [help, assist] = items.slice(1).map(item => item.system.definition);
  for ( const definition of [help, assist] ) {
    assert.equal(validateActionDefinition(definition).ok, true);
    assert.deepEqual([definition.costs.allOf, definition.targeting.notHostile, definition.targeting.notSelf],
      [[{capability: "action", amount: 1}], true, true], "another creature, an ally, for an Action");
  }
  const sidekickDice = {type: "table", key: {type: "class-level", class: "expert"}, rows: {1: 1, 20: 2}, default: 1};
  const beside = {equals: {path: "attack.allyNearTarget", value: true}};
  const [helped] = help.effects;
  assert.deepEqual([helped.endsWhen, helped.metadata.addDie], ["attacks", {faces: 6, number: sidekickDice, tests: ["attack"], predicate: beside}]);
  const [advantage, damage] = helped.ruleElements;
  assert.deepEqual([advantage.type, advantage.data.mode, advantage.predicate], ["RollMode", "advantage", beside]);
  assert.deepEqual([damage.type, damage.data.expression, damage.data.metadata, damage.predicate], ["ExtraDamage",
    {type: "dice", number: sidekickDice, faces: 6}, {fromSource: true}, beside], "the same dice on its hit, the sidekick's, beside an ally too");
  const [assisted] = assist.effects;
  assert.deepEqual([assisted.endsWhen, assisted.metadata.addDie.tests, assisted.ruleElements.map(rule => rule.data.domains)],
    ["checks", ["check"], [["check"]]]);
});

test("Fiendish Resilience: once per rest, an Action choosing a damage type other than Force to resist", () => {
  const {items} = convertItem({_id: "fiendishresil000", name: "Fiendish Resilience", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "fiendish-resilience", activities: {}, type: {value: "class"},
      description: {value: "<p>Choose one damage type, other than Force, whenever you finish a Short or Long Rest. You have Resistance to that damage type.</p>"}}});
  const [feature, choose] = items;
  assert.deepEqual([feature.flags.wildpath.grants, feature.system.ruleElements.map(rule => [rule.type, rule.data.recovery])],
    [[choose._id], [["GrantResource", "shortRest"]]]);
  assert.equal(validateActionDefinition(choose.system.definition).ok, true);
  assert.deepEqual(choose.system.definition.costs.allOf, [{capability: "fiendish-resilience", amount: 1}]);
  const types = choose.system.definition.effects.map(effect => effect.ruleElements[0].data.damageTypes[0]);
  assert.equal(types.includes("force"), false);
  assert.equal(new Set(choose.system.definition.effects.map(effect => effect.slug)).size, 1, "one slug: a new choice replaces the last");
});

test("can't regain Hit Points while Poisoned or cursed: a cap on healing, only while the creature has that condition", () => {
  assertReads(healingBlockedWhile, {none: [], reads: [
    {text: "Failure: The target has the Poisoned condition. While Poisoned, the target can't regain Hit Points.", expected: ["poisoned"]},
    {text: "Until this poison ends, the target can’t regain Hit Points.", expected: ["poisoned"]},
    {text: "While cursed, the target can't regain Hit Points, its Hit Point maximum doesn't return.", expected: ["cursed"]}
  ], misses: [
    {name: "its own trait is not a target's", text: "The troll can't regain Hit Points if it took acid damage."},
    {name: "no healing clause", text: "Failure: The target has the Poisoned condition for 1 minute."}
  ]});
  const cap = [{ruleElements: [{schemaVersion: 1, id: "no-healing", type: "ResourceCap", predicate: {hasCondition: "poisoned"},
    data: {resources: ["healing"], maximum: 0}}]}];
  assert.deepEqual(resourceCapsFromRuleElements(cap, {conditions: ["poisoned"]}), {healing: 0});
  assert.deepEqual(resourceCapsFromRuleElements(cap, {conditions: []}), {}, "cured of the poison, it heals again");
});

test("a uses-spent choice whose dnd5e maximum is a formula (Healing Light's @abilities.cha.mod) keeps it, never below 1", () => {
  const used = convertItem({_id: "testHealLight002", name: "Test Light", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "test-light", uses: {max: "5", spent: 0, recovery: [{period: "lr", type: "recoverAll"}]},
      description: {value: ""}, activities: {a: activity("heal", {activation: {type: "bonus", override: false},
        target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, range: {override: false, units: "ft", value: "60"},
        healing: {number: null, denomination: null, types: ["healing"], custom: {enabled: true, formula: "(@scaling)d6"}},
        consumption: {scaling: {allowed: true, max: "@abilities.cha.mod"}, targets: [{type: "itemUses", value: "1", target: "",
          scaling: {mode: "amount"}}]}})}}}).items.find(item => item.type === "action");
  assert.deepEqual(used.system.definition.configuration[0].max, {type: "max", terms: [{type: "constant", value: 1},
    {type: "ability-modifier", ability: "presence"}]});
});

test("Scimitar of Speed attacks with the Action or the Bonus Action; Archdruid's Nature Magician turns Wild Shape into a slot", () => {
  const [action, bonus] = [srdItem("scimitar-of-speed-dmg"), srdItem("scimitar-of-speed-bonus-action")].map(item => item.system.definition);
  assert.deepEqual([action.costs.allOf, bonus.costs.allOf], [[{capability: "action", amount: 1}], [{capability: "bonus-action", amount: 1}]]);
  assert.deepEqual(bonus.attack, action.attack, "the same attack, +2 and all");
  assert.equal(srdItem("scimitar-of-speed-dmg").flags.wildpath.conversion.notes.some(note => /passive or triggered/u.test(note)), false);
  const magician = srdItem("archdruid-1555").system.definition;
  const resolved = (wildShape, value) => resolveActionConfiguration({definition: magician, actorSystem: {resources: {},
    pools: [{id: "archdruid", value: 1, max: 1}, {id: "wild-shape", value: wildShape, max: 4}, {id: "spell-slot.4", value: 0, max: 3}]},
    choices: {"slot-level": value}});
  const four = resolved(3, 4);
  assert.equal(four.ok, true, JSON.stringify(four.errors));
  assert.deepEqual([four.configuration.effectiveDefinition.costs.allOf.map(cost => [cost.capability, cost.amount]),
    four.configuration.effectiveDefinition.restores], [[["archdruid", 1], ["wild-shape", 2]], [{resourceId: "spell-slot.4", amount: 1}]]);
  assert.equal(srdItem("archdruid-phbdrd").flags.wildpath.conversion.notes.length, 0);
});

test("a magic item that is only a template enchants an Item with no activation (Armor +1/+2/+3); its riders come with the enchantment", () => {
  const bonus = n => ({_id: `armorbonus${n}000000`, name: `Armor +${n}`, type: "enchantment", transfer: false, disabled: false,
    changes: [{key: "system.armor.magicalBonus", type: "upgrade", value: String(n)}]});
  const armor = {_id: "testArmorPlusN01", name: "Armor, +1, +2, or +3", type: "equipment", img: "icons/svg/shield.svg",
    effects: [1, 2, 3].map(bonus), system: {source: SRD, type: {value: "medium"}, activities: {a: activity("enchant", {activation: {type: ""},
      effects: [1, 2, 3].map(n => ({_id: `armorbonus${n}000000`}))})}}};
  const items = convertItem(armor).items;
  const action = items.find(item => item.type === "action");
  assert.deepEqual([action.system.definition.costs.allOf, action.system.definition.enchant.effects.map(effect => effect.ruleElements[0].data)],
    [[], [1, 2, 3].map(value => ({domains: ["defense.ac"], modifierType: "untyped", value}))]);
  assert.equal(items.flatMap(item => item.flags.wildpath.conversion.notes).some(note => /passive or triggered/u.test(note)), false);
  const config = action.system.definition;
  assert.deepEqual([config.configuration.find(choice => choice.id === "item").optionsFrom.kinds, config.enchant.limit],
    [["armor"], {type: "constant", value: 1}], "armor only (Shield +N is its own item), one Item at a time");
  // Armor of Vulnerability: each choice brings its own Resistance and Vulnerabilities; the gear has none of them at once
  // (dnd5e's "bludegoning" read as bludgeoning).
  const rider = (id, dr, dv) => ({_id: id, name: id, transfer: true, disabled: false, changes: [
    {key: "system.traits.dr.value", type: "add", value: dr}, ...dv.map(value => ({key: "system.traits.dv.value", type: "add", value}))]});
  const vulnerable = {_id: "testArmorVulner1", name: "Armor of Vulnerability", type: "equipment", img: "icons/svg/shield.svg",
    effects: [{_id: "pickbludgeon00000", name: "Bludgeoning", type: "enchantment", transfer: false, changes: [{key: "name", type: "override", value: "{}"}]},
      rider("riderbludgeon0000", "bludegoning", ["piercing", "slashing"])],
    system: {source: SRD, type: {value: "heavy"}, activities: {a: activity("enchant", {activation: {type: ""},
      effects: [{_id: "pickbludgeon00000", riders: {effect: ["riderbludgeon0000"]}}]})}}};
  const converted = convertItem(vulnerable).items;
  const gear = converted.find(item => item.type === "gear");
  const pick = converted.find(item => item.type === "action").system.definition.enchant.effects[0].ruleElements;
  assert.deepEqual(pick.map(rule => [rule.type, rule.data.damageTypes]), [["GrantResistance", ["bludgeoning"]], ["GrantVulnerability", ["piercing", "slashing"]]]);
  assert.deepEqual(gear?.system.ruleElements ?? [], [], "not on the gear as well");
  // A rider's language stays the gear's training (Efreeti Chain's Primordial); its rules come with the enchantment.
  const chain = {...vulnerable, _id: "testEfreetiChain", name: "Efreeti Chain", effects: [vulnerable.effects[0], {...rider("riderbludgeon0000",
    "fire", []), changes: [{key: "system.traits.di.value", type: "add", value: "fire"},
    {key: "system.traits.languages.value", type: "add", value: "primordial"}]}]};
  const chainGear = convertItem(chain).items.find(item => item.type === "gear");
  assert.deepEqual(chainGear.flags.wildpath.training, ["languages:primordial"]);
});

test("the books' silent features, first batch: movement equal to Speed, Advantage traits, and narrative feats", () => {
  // Synthetic documents in dnd5e's shape: their identifiers and a placeholder text, never a book's.
  const feat = (identifier, name, description="<p>Rule text.</p>", effects=[]) => ({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16),
    name, type: "feat", img: "icons/svg/item-bag.svg", effects, system: {source: SRD, identifier, activities: {}, description: {value: description}}});
  const rules = document => convertItem(document).items[0].system.ruleElements;
  assert.deepEqual(rules(feat("athlete", "Athlete")).map(rule => [rule.type, rule.data.mode]), [["GrantMovement", "climb"]]);
  assert.deepEqual(rules(feat("aquatic-affinity", "Aquatic Affinity")).map(rule => rule.data.mode), ["swim"]);
  assert.deepEqual(rules(feat("displacement", "Displacement")).map(rule => [rule.type, rule.data.domains[0], rule.data.mode]),
    [["RollMode", "attacked", "disadvantage"]]);
  assert.deepEqual(rules(feat("battle-ready", "Battle Ready", "<p>You have Advantage on Initiative rolls.</p>")).map(rule => rule.data.domains),
    [["initiative"]]);
  assert.deepEqual(rules(feat("battle-ready", "Battle Ready", "<p>An artificer's weapon training.</p>")), [], "another Battle Ready");
  assert.deepEqual(rules(feat("blessing-of-magic-resistance", "Blessing of Magic Resistance")).map(rule => rule.id), ["magic-resistance"]);
  const narrative = convertItem(feat("crossbow-expert", "Crossbow Expert", "<p>You have no Disadvantage on attack rolls.</p>"))
    .items[0].flags.wildpath.conversion.notes;
  assert.match(narrative.join(" "), /narrative/u);
});

test("what a text makes of its creature's jumps: the 2024 Jump's leap, the 2014 one's tripled distance, a feature's Agility", () => {
  const rulesOf = document => convertItem({_id: "jump000000000001", name: "Jump", ...document}, {licensed: () => true}).items
    .flatMap(item => [...item.system.ruleElements ?? [], ...(item.system.definition?.effects ?? []).flatMap(effect => effect.ruleElements ?? [])])
    .map(rule => [rule.data.domains[0], rule.data.value]);
  const spell = (value, rules="2024") => rulesOf({type: "spell", system: {source: {...SRD, rules}, level: 1, properties: [], description: {value: `<p>${value}</p>`},
    activities: {a: {_id: "a", type: "utility", activation: {type: "bonus"}, target: {affects: {type: "self"}}, effects: [{_id: "j"}]}}},
    effects: [{_id: "j", name: "Jump", transfer: false, statuses: [], system: {changes: []}}]});
  assert.deepEqual(spell("That creature can jump up to 30 feet by spending 10 feet of movement."), [["jump.leap", 30]]);
  assert.deepEqual(spell("The creature's jump distance is tripled until the spell ends.", "2014"), [["jump.multiplier", 3]]);
  assert.deepEqual(spell("You can cast Jump on yourself."), [["jump.leap", 30]]);
  assert.deepEqual(rulesOf({type: "feat", name: "Jumper", system: {source: SRD, properties: [], activities: {},
    description: {value: "<p>You can determine your jump distance using your Dexterity rather than your Strength.</p>"}}}), [["jump.agility", 1]]);
});

test("a trap is found and disarmed as its text says, by dnd5e's lookups or in words", () => {
  const persistence = text => convertItem({_id: "trap000000000001", name: "Trap", type: "consumable", system: {source: SRD, type: {value: "trap"}, properties: [],
    description: {value: `<p>${text}</p>`}, activities: {a: {_id: "a", type: "save", name: "Trigger (1-4)", activation: {}, save: {ability: ["dex"], dc: {formula: "13"}},
      damage: {parts: [{number: 1, denomination: 6, types: ["fire"]}]}, target: {affects: {}}, effects: []}}}}).items
    .find(item => item.type === "action").system.definition.area.persistence;
  const read = text => { const {hidden, foundDC, foundBy, disarmDC} = persistence(text); return [hidden, foundDC, foundBy, disarmDC]; };
  assert.deepEqual(read("Make a [[/check prc 11]] check, detecting the trip wire. Once detected, the trip wire can be easily cut."), [true, 11, undefined, 0]);
  assert.deepEqual(read("Make a [[/check inv 15]] check, detecting the pit. Wedge it to prevent the lid from opening."), [true, 15, "investigation", 0]);
  assert.deepEqual(read("Make a [[/check prc 15]] check, detecting the plate. Or make a [[/check DC prc 10]] check, detecting a glyph."), [true, 10, undefined, undefined]);
  assert.deepEqual(read("Make a DC 15 Wisdom (Perception) check, detecting it. Try to disarm the trap, doing so with a successful [[/check slt 14]] check."),
    [true, 15, undefined, 14]);
  assert.deepEqual(read("It hurts."), [true, undefined, undefined, undefined]);
});

test("a weapon's Actions keep its weight beside its price; a natural weapon weighs nothing", () => {
  const weights = system => convertItem({...weapon, system: {...weapon.system, ...system}}).items.map(item => item.flags.wildpath.weight);
  assert.deepEqual([...new Set(weights({weight: {value: 3}}))], [3]);
  assert.deepEqual([...new Set(weights({weight: {value: 3}, type: {value: "natural"}}))], [undefined]);
});

test("the books' silent features, second batch: third-person saves, Fey Ancestry's sleep, ranged feats, thrown weapons, Sacred Weapon", () => {
  const feat = (identifier, name, description="<p>Rule text.</p>") => ({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16),
    name, type: "feat", img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, activities: {}, description: {value: description}}});
  const rules = document => convertItem(document).items[0].system.ruleElements;
  assert.deepEqual(rules(feat("poison-tolerant", "Poison Tolerant",
    "<p>The creature has Advantage on saving throws it makes to avoid or end the Poisoned condition.</p>")).map(rule => rule.predicate.tagsAny),
  [["against:poisoned"]], "a creature's trait in the third person");
  const fey = rules(feat("fey-ancestry", "Fey Ancestry",
    "<p>The creature has Advantage on saving throws it makes to avoid or end the Charmed condition, and magic can't put it to sleep.</p>"));
  assert.deepEqual(fey.map(rule => rule.id).sort(), ["fey-ancestry-against-charmed", "trance"]);
  assert.deepEqual(rules(feat("sharpshooter", "Sharpshooter")).map(rule => [rule.data.domains[0], rule.data.value, rule.predicate.tagsAll]),
    [["cover.ignored", 2, ["weapon", "ranged"]]]);
  assert.deepEqual(rules(feat("spell-sniper", "Spell Sniper")).map(rule => [rule.data.domains[0], rule.data.value]),
    [["cover.ignored", 2], ["range.spell", 60]]);
  // The 2024 feats' "within 5 feet of an enemy doesn't impose Disadvantage" (synthetic wording) lifts close combat's for their attacks.
  const melee = "<p>Close Quarters. Being within 5 feet of an enemy doesn't impose Disadvantage on these attack rolls.</p>";
  const lift = rule => rule.data.domains[0] === "enemyNear.ignored";
  assert.deepEqual(rules(feat("sharpshooter", "Sharpshooter", melee)).filter(lift).map(rule => [rule.id, rule.data.value, rule.predicate.tagsAll]),
    [["sharpshooter-close-combat", 1, ["weapon", "ranged"]]]);
  assert.deepEqual(rules(feat("sharpshooter", "Sharpshooter", "<p>Shooting at long range doesn't impose Disadvantage.</p>"))
    .filter(rule => rule.type === "RollOutcome").map(rule => [rule.id, rule.data.outcome, rule.predicate.all[1].equals.value]),
  [["sharpshooter-long-range", "no-disadvantage", "long-range"]]);
  assert.deepEqual(rules(feat("spell-sniper", "Spell Sniper", melee)).filter(lift).map(rule => rule.predicate.tagsAll), [["spell", "attack"]]);
  // Crossbow Expert (synthetic wording): 2014's lifts it for every ranged attack roll; 2024's, for crossbows only, is by hand.
  const crossbows = text => convertItem(feat("crossbow-expert", "Crossbow Expert", text)).items[0];
  const of2014 = crossbows("<p>Being within 5 feet of a hostile creature doesn't impose disadvantage on your ranged attack rolls.</p>");
  assert.deepEqual(of2014.system.ruleElements.map(rule => [rule.id, rule.data.domains[0], rule.predicate.tagsAll]),
    [["crossbow-expert-close-combat", "enemyNear.ignored", ["ranged"]]]);
  const of2024 = crossbows("<p>Being within 5 feet of an enemy doesn't impose Disadvantage on your attack rolls with Crossbows.</p>");
  assert.deepEqual(of2024.system.ruleElements, []);
  assert.match(of2024.flags.wildpath.conversion.notes.join(" "), /crossbow attacks only is by hand/u);
  const loader = crossbows("<p>You ignore the Loading property of crossbows.</p>");
  assert.deepEqual(loader.system.ruleElements.map(rule => [rule.id, rule.data.domains[0], rule.predicate.tagsAny.length]),
    [["crossbow-expert-loading", "loading.ignored", 3]]);
  // A save that ignores partial cover by its own words: its own Action's `cover.ignored` 2; not a conditional one, nor an attack.
  const described = (document, text) => ({...document, system: {...document.system, description: {value: text}}});
  const ownCover = document => convertItem(document).items.find(item => item.type === "action").system.ruleElements
    .filter(rule => rule.data?.domains?.includes("cover.ignored")).map(rule => rule.data.value);
  assert.deepEqual([ownCover(described(burst, "<p>The target gains no benefit from Half Cover or Three-Quarters Cover for this save.</p>")),
    ownCover(described(burst, "<p>The target gains no benefit from cover for this saving throw.</p>")),
    ownCover(described(burst, "<p>Against your sworn enemy, your target gains no benefit from Half Cover or Three-Quarters Cover.</p>")),
    ownCover(described(bolt, "<p>The target gains no benefit from Half Cover or Three-Quarters Cover for this save.</p>"))],
  [[2], [2], [], []]);
  assert.deepEqual(srdItem("sacred-flame-phbsplSacredFlam").system.ruleElements
    .map(rule => [rule.data.domains[0], rule.data.value]), [["cover.ignored", 2]], "SRD Sacred Flame");
  assert.deepEqual(rules(feat("thrown-weapon-fighting", "Thrown Weapon Fighting")).map(rule => rule.predicate.tagsAll), [["ranged", "thrown"]]);
  const javelin = convertItem({...weapon, _id: "testJavelin00001", name: "Test Javelin", system: {...weapon.system, properties: ["thr"]}}).items
    .find(item => item.type === "action");
  assert.deepEqual(javelin.system.definition.attack.properties, ["thrown"]);
  // A creature's weapon named Sacred Weapon is its attack, not the paladin's Channel Divinity enchantment.
  const sacred = convertItem({...weapon, _id: "testSacredWeap01", name: "Sacred Weapon", system: {...weapon.system, identifier: "sacred-weapon"}}).items;
  assert.equal(sacred.some(item => item.system?.definition?.attack), true);
  assert.equal(srdItem("sacred-weapon-phbpdnSacredWeap").system.definition.configuration[0].optionsFrom.melee, true, "2024's is for a Melee weapon");
});

test("Sentinel: Opportunity Attacks on a Disengage or a hit on another creature beside it, and its Halt on an Opportunity Attack hit", () => {
  const sentinel = {_id: "sentinelfeat0000", name: "Sentinel", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "sentinel", type: {value: "feat"}, activities: {}, description: {value: "<p>Rule text.</p>"}}};
  const {items} = convertItem(sentinel);
  assert.equal(items.length, 1, "its Halt is no Action Item to use by hand");
  const [feature] = items;
  assert.deepEqual(feature.system.ruleElements.filter(rule => rule.data.commonAction).map(rule => [rule.data.event, rule.data.commonAction]),
    [["action.declared", "opportunity"], ["attack.hit", "opportunity"]]);
  const halt = feature.system.ruleElements.find(rule => rule.id === "reaction").data;
  assert.deepEqual([halt.match.tagsAll, halt.action.effects[0].ruleElements[0].data], [["opportunity"], {resources: ["movement"], maximum: 0}]);
  const attack = commonAction({items: []}, "opportunity").system.definition;
  assert.equal(attack.tags.includes("opportunity"), true, "an Opportunity Attack says it is one");
});

test("War Caster: its reactive spell is a Trigger offering each one-action single-target spell as an Opportunity Attack, cast with the Reaction (Q8)", () => {
  const feat = {_id: "warcasterfeat000", name: "War Caster", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "war-caster", type: {value: "feat"}, activities: {}, description: {value: "<p>Rule text.</p>"}}};
  const {items, notes} = convertItem(feat);
  assert.equal(items.length, 1, "no Action Item to use by hand");
  const trigger = items[0].system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual([trigger.kind, trigger.event, trigger.asOpportunity, trigger.replaceCost],
    ["reaction", "movement.transition-proposed", true, {from: "action", to: "reaction"}]);
  assert.deepEqual(trigger.eachAction.all, [{tagsAll: ["spell", "cost:action"]}, {equals: {path: "action.targeting.count", value: 1}}],
    "one creature, whatever its targeting type (Eldritch Blast's one beam is \"multiple\")");
  assert.ok(notes.some(note => /several rays or darts .* is by hand/.test(note)), "a multi-ray spell at that creature is by hand");
});

test("Slasher: two reactions of one feat, Hamstring on a Slashing hit once a turn, and its Critical Hit rider", () => {
  const slasher = {_id: "slasherfeat00000", name: "Slasher", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "slasher", type: {value: "feat"}, activities: {}, description: {value: "<p>Rule text.</p>"}}};
  const {items} = convertItem(slasher);
  assert.equal(items.length, 1, "no Action Items to use by hand");
  const triggers = items[0].system.ruleElements.filter(rule => rule.type === "Trigger");
  assert.deepEqual(triggers.map(rule => [rule.id, rule.data.action.label]),
    [["reaction-hamstring", "Slasher (Hamstring)"], ["reaction-enhanced-critical", "Slasher (Enhanced Critical)"]]);
  const [hamstring, critical] = triggers.map(rule => rule.data);
  assert.deepEqual([hamstring.once, critical.match.tagsAll], ["turn", ["hit", "critical", "damage:slashing"]]);
  assert.notEqual(hamstring.action.id, critical.action.id);
});

test("Superior Hunter's Prey: its feature's reaction, once a turn after damage to its own Hunter's Mark, the mark's die moved within 30 ft", () => {
  const prey = {_id: "phbrgrSuperiorHu", name: "Superior Hunter's Prey", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "superior-hunters-prey", type: {value: "class"}, description: {value: "<p>Rule text.</p>"},
      // dnd5e's: no activation, the mark's die by formula.
      activities: {a: activity("damage", {activation: {type: "", override: false},
        damage: {parts: [{custom: {enabled: true, formula: "@scale.ranger.mark"}, number: null, denomination: 0, types: ["force"]}]}})}}};
  const {items} = convertItem(prey);
  assert.deepEqual(items.map(item => item.type), ["feature"], "no Action Item to use by hand");
  const [feature] = items;
  const {action: definition, ...trigger} = feature.system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual([definition.label, definition.costs.allOf], ["Superior Hunter's Prey", []]);
  assert.deepEqual(trigger, {kind: "reaction", event: "damage.applied", match: {phase: "interrupt", sourceTokenId: "{self}"},
    once: "turn", onceKey: "superior-hunters-prey", triggerPredicate: {equals: {path: "targetFrom.{self}.hunters-mark", value: true}}});
  const action = {system: {definition}};
  const mark = convertItem({_id: "testHuntersMark1", name: "Hunter's Mark", type: "spell", img: "systems/dnd5e/icons/spell.webp",
    effects: [{_id: "mark", name: "Hunter's Mark", transfer: false, statuses: ["marked"], system: {changes: []}, duration: {value: 3600, units: "seconds"}}],
    system: {source: SRD, identifier: "hunters-mark", level: 1, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "bonus"}, range: {units: "ft", value: 90}, target: {affects: {type: "creature", count: 1}, template: {}},
      activities: {a: activity("utility", {name: "Mark Creature", target: {affects: {type: "creature", count: 1}, template: {}},
        effects: [{_id: "mark"}], consumption: {spellSlot: true}})}}}).items[0];
  const [damage] = action.system.definition.damage;
  assert.deepEqual([damage.damageType, damage.expression], ["force", mark.system.definition.effects[0].ruleElements[0].data.expression],
    "the mark's own die, a d10 from ranger level 20");
  assert.deepEqual(action.system.definition.retarget, {range: 30});
  assert.equal(validateActionDefinition(action.system.definition).ok, true);
  assert.equal(JSON.stringify(feature.flags.wildpath.conversion.notes).includes("passive or triggered"), false);
});

test("Improved Blessed Strikes: its Potent Spellcasting heal is its feature's reaction after cantrip damage, its target picked as it is used", () => {
  const improved = {_id: "phbclcImprovedBl", name: "Improved Blessed Strikes", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "improved-blessed-strikes", type: {value: "class"}, description: {value: "<p>Rule text.</p>"},
      // dnd5e's: a heal with no activation.
      activities: {a: activity("heal", {name: "Potent Spellcasting: Heal", activation: {type: "", override: false},
        healing: {custom: {enabled: true, formula: "2 * @abilities.wis.mod"}, types: ["temphp"]}})}}};
  const {items} = convertItem(improved);
  assert.deepEqual(items.map(item => item.type), ["feature"], "no Action Item to use by hand");
  const {action: definition, ...trigger} = items[0].system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual(trigger, {kind: "reaction", event: "damage.applied", match: {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["cantrip"]},
    whileFeature: "blessed-strikes-potent-spellcasting"});
  assert.deepEqual([definition.costs.allOf, definition.targetChoice], [[], {from: "creatures", range: 60, includeSelf: true}]);
  assert.deepEqual(definition.healing.map(entry => entry.healingType), ["temporary"]);
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(JSON.stringify(items[0].flags.wildpath.conversion.notes).includes("passive or triggered"), false);
});

test("review fixes: Sentinel's attacks are Opportunity Attacks on any Disengage; a Flurry strike needs no unarmored monk; a Dagger is thrown", () => {
  const sentinel = convertItem({_id: "sentinelfeat0000", name: "Sentinel", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "sentinel", type: {value: "feat"}, activities: {}, description: {value: "<p>Rule text.</p>"}}}).items[0];
  assert.deepEqual(sentinel.system.ruleElements.filter(rule => rule.data.commonAction).map(rule => rule.data.opportunity), [true, true]);
  assert.deepEqual(sentinel.system.ruleElements[0].data.triggerPredicate.all[0], {equals: {path: "event.data.disengages", value: true}});
  assert.deepEqual([srdItem("martial-arts-flurry-of-blows-strike").system.definition.requires, srdItem("martial-arts-bonus-unarmed-strike").system.definition.requires],
    [undefined, {wearing: {armor: false, shield: false}}]);
  const thrown = srdItem("dagger-thrown").system.definition;
  assert.deepEqual([thrown.attack.type, thrown.attack.properties, thrown.range.normal.value], ["ranged", ["finesse", "light", "thrown"], 20]);
  const slasher = convertItem({_id: "slasherfeat00000", name: "Slasher", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "slasher", type: {value: "feat"}, activities: {}, description: {value: "<p>Rule text.</p>"}}}).items[0];
  const hamstring = slasher.system.ruleElements.find(rule => rule.id === "reaction-hamstring").data.action;
  assert.deepEqual(hamstring.effects[0].ruleElements[0].data.domains, ["resources.movement.max", "speed"], "every Speed");
});

test("Stride of the Elements: a Fly and Swim Speed while Elemental Attunement's status lasts; its activation sets it", () => {
  const feature = (identifier, name, activities={}) => ({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "feat",
    img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, activities, description: {value: "<p>Rule text.</p>"}}});
  const stride = convertItem(feature("stride-of-the-elements", "Stride of the Elements")).items[0].system.ruleElements;
  assert.deepEqual(stride.map(rule => [rule.data.mode, rule.predicate]), [["fly", {hasCondition: "elemental-attunement"}],
    ["swim", {hasCondition: "elemental-attunement"}]]);
  const attunement = convertItem(feature("elemental-attunement", "Elemental Attunement",
    {a: activity("utility", {name: "Activate Attunement", activation: {type: "action"}})})).items.find(item => item.type === "action");
  assert.deepEqual(attunement.system.definition.effects.map(effect => [effect.slug, effect.duration]),
    [["elemental-attunement", {value: 10, units: "minutes"}]]);
});

test("silent class features and feats become rules: Eldritch Hex, Eldritch Strike, Fanatical Focus, Magical Ambush, Piercer, Steadfast, "
  + "Twinkling Constellations, Genie's Wrath", () => {
  const scales = {"barbarian.rage-damage": {1: 2, 9: 3, 16: 4}};
  // Synthetic: only words that make the silent check fire (no book text).
  const feat = (identifier, name, extra={}) => convertItem({_id: identifier.replace(/-/g, "").padEnd(16, "0").slice(0, 16), name, type: "feat",
    img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, activities: {}, type: {value: "class"},
      description: {value: "<p>Disadvantage on a saving throw, extra damage, a Fly Speed.</p>"}}, ...extra}, {scales});
  const silent = notes => notes.some(note => note.startsWith("silent"));

  const hex = feat("eldritch-hex", "Eldritch Hex");
  assert.equal(silent(hex.notes), false);
  const {choiceFor} = hex.items[0].flags.wildpath;
  assert.deepEqual([choiceFor.identifier, choiceFor.choice.defaultValue, choiceFor.choice.options[0].effects[0].effects[0].slug],
    ["hex", "on", "hex-saves"]);

  const strike = feat("eldritch-strike", "Eldritch Strike", {effects: [{_id: "struck", name: "Struck", transfer: false, system: {changes: []}}]});
  assert.equal(silent(strike.notes), false);
  // A reaction on its feature alone: no Action Item to mark a creature by hand (nor Fanatical Focus's to refill its pool).
  assert.deepEqual(strike.items.map(item => item.type), ["feature"]);
  const struck = strike.items[0].system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.equal(validateActionDefinition(struck.action).ok, true);
  assert.deepEqual([struck.event, struck.match.tagsAll, struck.policy], ["attack.hit", ["weapon"], "always"]);
  const [mark] = struck.action.effects;
  assert.deepEqual([mark.slug, mark.endsWhen, mark.ruleElements[0].data, mark.ruleElements[0].predicate.all[1]],
    ["eldritch-struck", {when: "savedBySource", actions: {tagsAny: ["spell"]}}, {domains: ["save"], mode: "disadvantage"},
      {equals: {path: "save.fromSource.eldritch-struck", value: true}}]);

  const focus = feat("fanatical-focus", "Fanatical Focus");
  assert.equal(silent(focus.notes), false);
  assert.deepEqual(focus.items[0].flags.wildpath.testOffer, {tests: ["save"], reroll: true, pool: "fanatical-focus", whileStatus: "raging",
    bonus: {type: "table", key: {type: "class-level", class: "barbarian"}, rows: {1: 2, 9: 3, 16: 4}}});
  assert.equal(focus.items.length, 1);
  const refill = focus.items[0].system.ruleElements;
  assert.equal(validateActionDefinition(refill[1].data.action).ok, true);
  assert.deepEqual(refill[1].data.action.restores, [{resourceId: "fanatical-focus", amount: 1}]);
  assert.deepEqual(refill.map(rule => [rule.type, rule.data.maximum ?? rule.data.triggerPredicate.equals.value]),
    [["GrantResource", 1], ["Trigger", "action:srd-rage-expend-rage"]]);

  const ambush = feat("magical-ambush", "Magical Ambush");
  assert.deepEqual([silent(ambush.notes), ambush.items[0].system.ruleElements], [false, [{schemaVersion: 1, id: "magical-ambush",
    type: "RollMode", predicate: {all: [{tagsAny: ["spell"]}, {hasCondition: "invisible"}]}, data: {domains: ["imposed.save"], mode: "disadvantage"}}]]);

  const piercer = feat("piercer", "Piercer");
  assert.equal(silent(piercer.notes), false);
  assert.deepEqual(piercer.items[0].system.ruleElements.map(rule => rule.data), [
    {domains: ["damage.melee", "damage.ranged"], outcome: "reroll-damage-die", count: 1, once: "turn", damageTypes: ["piercing"]},
    {domains: ["damage.melee", "damage.ranged"], outcome: "critical-dice", dice: 1, damageTypes: ["piercing"]}]);

  const steadfast = feat("steadfast", "Steadfast");
  assert.equal(silent(steadfast.notes), false);
  const [aura] = steadfast.items[0].system.ruleElements;
  assert.deepEqual([aura.type, aura.data.radius, aura.data.affects, aura.data.bearerOnly, aura.data.ruleElements[0].data.conditions],
    ["Aura", 30, "allies", true, ["frightened"]]);

  const twinkling = feat("twinkling-constellations", "Twinkling Constellations");
  // The Dragon's Fly Speed while Starry Form's Dragon status is on; changing constellation each turn stays by hand.
  assert.deepEqual([silent(twinkling.notes), twinkling.notes.some(note => /Fly Speed/u.test(note)), twinkling.notes.some(note => /changing constellation/u.test(note))],
    [false, false, true]);
  assert.deepEqual(twinkling.items[0].system.ruleElements.map(({type, predicate, data}) => ({type, predicate, data})), [{type: "GrantMovement",
    predicate: {hasCondition: "starry-form-dragon"}, data: {mode: "fly", distance: 20, hover: true}}]);

  const wrath = feat("genies-wrath", "Genie's Wrath");
  assert.equal(silent(wrath.notes), false);
  const [genie, choose] = wrath.items;
  assert.deepEqual(genie.flags.wildpath.grants, [choose._id]);
  assert.equal(validateActionDefinition(choose.system.definition).ok, true);
  assert.deepEqual(choose.system.definition.configuration[0].options.map(option => option.value), ["bludgeoning", "thunder", "fire", "cold"]);
  assert.deepEqual(choose.system.definition.effects.find(effect => effect.id === "fire").ruleElements[0].data,
    {domains: ["damage.melee", "damage.ranged"], expression: {type: "proficiency-bonus"}, damageType: "fire", once: "turn"});
});

test("Unaffected (plan 7.10): a spell is tagged by itself; immunity to named spells or a school becomes an Unaffected rule", () => {
  // Synthetic documents in dnd5e's shape: placeholder names and text, never a book's.
  const bolt = {_id: "testSpellBolt001", name: "Spell A", type: "spell", img: "icons/svg/fire.svg", effects: [],
    system: {source: SRD, identifier: "spell-a", level: 1, school: "div", properties: ["vocal"], activities: {a: activity("utility")}}};
  assert.deepEqual(convertItem(bolt).items[0].system.definition.tags.slice(0, 3), ["spell", "school:divination", "spell:spell-a"]);
  const beam = {_id: "testSpellBeam001", name: "Spell B", type: "spell", img: "icons/svg/sun.svg", effects: [],
    system: {source: SRD, identifier: "spell-b", level: 2, school: "evo", properties: ["vocal", "concentration"],
      duration: {value: "1", units: "minute"},
      description: {value: "<p>A creature also makes this save when it enters the spell's area or ends its turn there.</p>"},
      activities: {a: activity("save", {target: {override: false, template: {type: "radius", size: "5", units: "ft"}, affects: {}},
        save: {ability: ["con"], dc: {calculation: "spellcasting", formula: ""}},
        damage: {onSave: "half", parts: [{number: 2, denomination: 10, types: ["radiant"]}]}})}}};
  const {area} = convertItem(beam).items[0].system.definition;
  assert.deepEqual(area.persistence.triggers.map(trigger => trigger.action.tags.filter(tag => /^(school|spell):/u.test(tag))),
    [["school:evocation", "spell:spell-b"], ["school:evocation", "spell:spell-b"]], "each of its lasting area's triggers (entering, turn end) is the same spell");

  const feat = (identifier, name, description) => ({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "feat",
    img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, type: {value: "monster"}, activities: {},
      description: {value: description}}});
  const rules = document => convertItem(document).items[0].system.ruleElements;
  const linked = "<p>Immune to <em>@UUID[Compendium.test-book.spells.Item.testSpellA000000]{Spell A}</em> and "
    + "<em>@UUID[Compendium.test-book.spells.Item.testSpellC000000]{Spell C Two}</em>, "
    + "<em>@UUID[Compendium.test-book.spells24.Item.testSpellD000000]{Zed's Spell D}</em>; "
    + "see @UUID[Compendium.test-book.rules.Item.r]{Rules}.</p>";
  assert.deepEqual(rules(feat("spell-immunity", "Spell Immunity", linked)).map(rule => [rule.type, rule.data.actions]),
    [["Unaffected", {tagsAny: ["spell:spell-a", "spell:spell-c-two", "spell:zeds-spell-d"]}]],
    "by each linked spell's identity (an apostrophe dropped, as dnd5e's identifiers drop it), from any spell pack; other links are not spells");
  assert.deepEqual(rules(feat("spell-immunity", "Spell Immunity", "<p>Immune to three spells.</p>")), [], "none linked: by hand");
  const shroud = convertItem(feat("telepathic-shroud", "Telepathic Shroud", "<p>Rule text.</p>")).items[0];
  assert.deepEqual(shroud.system.ruleElements.map(rule => [rule.type, rule.data.actions]),
    [["Unaffected", {tagsAny: ["school:divination", "mind-reading"]}]], "Divination spells and other thought reading");
  assert.ok(!shroud.flags.wildpath.conversion.notes.some(note => /mind-reading/u.test(note)), "nothing of it is by hand");
  // Thought reading (synthetic wording): a non-spell Action reading a creature's thoughts is tagged `mind-reading`.
  assertReads(readsThoughts, {
    reads: [{text: "The creature magically reads the surface thoughts of one creature it can see within 60 feet of it.", expected: true},
      {text: "It reads the target's thoughts until the end of its next turn.", expected: true},
      {text: "The ooze can read the thoughts of a creature touching it.", expected: true},
      {text: "Choose a creature within 30 feet. You learn what is most on the target's mind right now.", expected: true}],
    misses: [{name: "a sense that does not read", text: "You sense thinking creatures nearby, though you don't read the thoughts."},
      {name: "the ward's own text", text: "It is immune to any effect that would read its thoughts or sense its emotions."},
      {name: "the ward with another verb first", text: "The flumph is immune to any effect that would sense its emotions or read its thoughts."},
      {name: "unable to read", text: "It is unable to read the thoughts of constructs."},
      {name: "cannot read", text: "Its thoughts cannot be read; others cannot read its thoughts."},
      {name: "thoughts without reading", text: "It speaks its thoughts telepathically to a creature within 120 feet."}]});
  const reader = (identifier, name, activities, text) => {
    const document = feat(identifier, name, `<p>${text}</p>`);
    return convertItem({...document, system: {...document.system, activities}}).items[0];
  };
  const glance = reader("mind-glance", "Mind Glance", {glance: {_id: "glance", type: "utility", activation: {type: "action"}}},
    "The creature magically reads the surface thoughts of one creature within 60 feet of it.");
  assert.ok(glance.system.definition.tags.includes("mind-reading"), "its Action is tagged");
  assert.equal(unaffectingRule([{ruleElements: shroud.system.ruleElements}], glance.system.definition)?.id, "telepathic-shroud",
    "the shroud leaves its bearer unaffected by it");
  const speak = reader("mind-speech", "Mind Speech", {speak: {_id: "speak", type: "utility", activation: {type: "action"}}},
    "It speaks telepathically to one creature within 60 feet of it.");
  assert.ok(!(speak.system.definition.tags ?? []).includes("mind-reading"), "other telepathy is not tagged");
  // Only the activity whose own paragraph reads thoughts is tagged, not the item's other Action.
  const tricks = feat("mind-tricks", "Mind Tricks", "<p>Mind Push. The creature shoves one creature within 5 feet of it.</p>"
    + "<p>Mind Glance. The creature magically reads the surface thoughts of one creature within 60 feet of it.</p>");
  const tagsOf = convertItem({...tricks, system: {...tricks.system, activities: {
    push: {_id: "push", name: "Mind Push", type: "utility", activation: {type: "action"}},
    glance: {_id: "glance", name: "Mind Glance", type: "utility", activation: {type: "bonus"}}}}})
    .items.map(item => [item.name, (item.system.definition.tags ?? []).includes("mind-reading")]);
  assert.deepEqual(tagsOf, [["Mind Tricks (Mind Push)", false], ["Mind Tricks (Mind Glance)", true]]);
  // Beast Spells: an Allow lifting the transformed Forbid, but for a costly Material component (2024) or any (2014).
  const beast = text => convertItem(feat("beast-spells", "Beast Spells", `<p>${text}</p>`)).items[0];
  const costly = beast("Cast in form, except a spell that has a Material component with a cost specified.");
  assert.deepEqual(costly.system.ruleElements.map(rule => [rule.type, rule.data]),
    [["Allow", {lifts: "transformed", actions: {tagsAny: ["spell"], notTagsAny: ["component:costly-material"]}}]]);
  const material = beast("You can't provide material components.");
  assert.deepEqual(material.system.ruleElements[0].data.actions.notTagsAny, ["component:material"]);
  assert.ok(material.flags.wildpath.conversion.notes.some(note => /only druid spells/u.test(note)), "the druid-spells limit is noted");
  assert.deepEqual(beast("Rule text.").system.ruleElements, [], "another wording: by hand");
});

test("costs dnd5e gives that spend nothing, a potion's single use, an item's pool for its activity, a spell's own pool refilled", () => {
  const item = (type, system, activities) => ({_id: `test${type}`.padEnd(16, "0"), name: `Test ${type}`, type, img: "icons/svg/item-bag.svg",
    effects: [], system: {source: SRD, ...system, activities}});
  const spend = (value, extra={}) => ({consumption: {targets: [{type: "itemUses", value, target: ""}]}, ...extra});
  const only = document => convertItem(document).items.find(entry => entry.type === "action");
  // Its own uses when it has none (a Torch's attack): nothing spent, nothing noted.
  const torch = convertItem(item("consumable", {type: {value: "trinket"}, uses: {max: ""}, properties: []},
    {a: activity("attack", {attack: {type: {value: "melee"}}, damage: {parts: []}, ...spend("1")})}));
  assert.deepEqual(torch.items.find(entry => entry.type === "action").system.definition.costs, {allOf: [{capability: "action", amount: 1}]});
  assert.equal(torch.notes.some(note => note.startsWith("consumption:")), false);
  // A potion dnd5e leaves without uses: drunk once.
  const potion = only(item("consumable", {type: {value: "potion"}, uses: {max: ""}}, {a: activity("utility", spend("1"))}));
  assert.deepEqual(potion.system.definition.costs.allOf.at(-1), {capability: "test-consumable", amount: 1});
  assert.equal(potion.system.ruleElements[0].data.maximum.value, 1);
  // Uses on the item, spent through its activity's ("activityUses": a Dretch's Fetid Cloud).
  const daily = convertItem(item("feat", {uses: {max: "1", recovery: [{period: "day", type: "recoverAll"}]}},
    {a: activity("utility", {consumption: {targets: [{type: "activityUses", value: "1"}]}, uses: {max: ""}})}));
  assert.deepEqual(daily.items[0].system.definition.costs.allOf.at(-1), {capability: "test-feat", amount: 1});
  assert.equal(daily.notes.some(note => note.startsWith("consumption:")), false);
  // A slot its text says it doesn't spend (Pact of the Chain).
  const pact = convertItem(item("feat", {description: {value: "<p>Cast it without expending a spell slot.</p>"}},
    {a: activity("utility", {consumption: {targets: [{type: "attribute", value: "1", target: "spells.pact.value"}]}})}));
  assert.deepEqual([pact.items[0].system.definition.costs, pact.notes.some(note => note.startsWith("consumption:"))],
    [{allOf: [{capability: "action", amount: 1}]}, false]);
  // A spell's own pool, started spent, given back by one Action and spent by another (Freezing Sphere's held globe).
  const hold = convertItem(item("spell", {level: 6, preparation: {mode: "prepared"}, properties: [], uses: {max: "1", spent: 1, recovery: []}},
    {a: activity("utility", {name: "Hold", ...spend("-1")}), b: activity("utility", {_id: "actthrow", name: "Throw", ...spend("1")})}));
  const [held, thrown] = hold.items;
  assert.deepEqual(held.system.definition.restores, [{resourceId: "test-spell", amount: 1, refuseWhenFull: true}]);
  assert.equal(held.system.ruleElements[0].data.current, 0, "the pool starts empty");
  assert.ok(thrown.system.definition.costs.allOf.some(cost => cost.capability === "test-spell"));
  assert.equal(hold.notes.some(note => note.startsWith("consumption:")), false);
  // "Give back everything spent" (an Ivory Goat's "-@item.uses.spent"): its maximum less what is left, clamped by the restore.
  const goat = only(item("equipment", {uses: {max: "24", recovery: []}}, {a: activity("utility", spend("-@item.uses.spent"))}));
  assert.deepEqual(goat.system.definition.restores, [{resourceId: "test-equipment", amount: 1, refuseWhenFull: true, amountExpression: {type: "subtract",
    terms: [{type: "resource-max", resource: "test-equipment"}, {type: "resource-current", resource: "test-equipment"}]}}]);
  assert.deepEqual(formulaExpression("16 * @item.uses.value", {pool: "staff"}), {type: "multiply", terms: [{type: "constant", value: 16},
    {type: "resource-current", resource: "staff"}]});
  assert.equal(formulaExpression("16 * @item.uses.value"), null, "without its pool, by hand");
});

test("SRD gaps closed: Multiattack counts, casts and names; escapes; effects by name; refilled pools; a staff's Retributive Strike", () => {
  const actions = creature => Object.fromEntries(packed("srd-creatures", creature).items.filter(entry => entry.type === "action")
    .map(entry => [entry.name, entry]));
  const anyOf = entry => entry.system.definition.costs.anyOf.map(option => option.map(cost => cost.capability));
  // "Makes three Rend." and a text dnd5e left as a template (Ancient Gold): three Rend, and the replacement.
  for ( const dragon of ["ancient-bronze-dragon", "ancient-gold-dragon"] ) {
    const {Multiattack: multi} = actions(dragon);
    assert.deepEqual(multi.system.definition.restores, [{resourceId: "multiattack-rend", amount: 3},
      {resourceId: "multiattack-replace", amount: 1}], dragon);
  }
  assert.match(actions("ancient-gold-dragon").Multiattack.system.description, /makes three Rend attacks/u);
  // A spell its Spellcasting lists without a cast (Adult Brass Dragon's Scorching Ray) is cast, and replaces an attack.
  assert.deepEqual(anyOf(actions("adult-brass-dragon")["Scorching Ray"])[0], ["multiattack-replace", "multiattack-rend"]);
  // A spell's later use is a Magic action, not a cast that replaces an attack (Cloud Giant's Telekinesis (Again)).
  assert.deepEqual(actions("cloud-giant")["Telekinesis (Again)"].system.definition.costs, {allOf: [{capability: "action", amount: 1}]});
  // A spell named by the ability casting it (a Succubus's Charm: Dominate Person), spending the Charm's Recharge 5-6 use.
  assert.deepEqual(anyOf(actions("succubus")["Dominate Person"])[0], ["multiattack-charm-or-draining-kiss", "charm"]);
  // Half its summoner's Proficiency Bonus, rounded up, of an Action without an attack roll (an Avatar of Death's Reaping Scythe).
  const avatar = actions("avatar-of-death");
  assert.deepEqual(avatar.Multiattack.system.ruleElements[0].data.maximum, {type: "divide", numerator: {type: "controller-proficiency-bonus"},
    denominator: {type: "constant", value: 2}, round: "ceil"});
  assert.deepEqual(anyOf(avatar["Reaping Scythe"]), [["multiattack-reaping-scythe"], ["action"]]);
  // A grapple's escape is its condition's DC, not an Action; an attack's hit gives its text's condition.
  const crab = Object.values(actions("apparatus-of-the-crab"));
  assert.deepEqual(crab.find(entry => /^Grapple Attack/u.test(entry.name)).system.definition.effects,
    [{id: "effect-1", type: "condition", conditionId: "grappled", metadata: {escapeDC: 15,
      endsWhen: [{when: "incapacitated", of: "source"}, {when: "sourceFar", feet: 5}]}}]);
  assert.equal(crab.some(entry => /Escape/u.test(entry.name)), false);
  assert.equal(Object.keys(actions("shambling-mound")).some(name => /Escape/u.test(name)), false);
  // A Sphinx of Valor's Heroes' Feast fills its servings, and its Consume Feast comes with it.
  const sphinx = actions("sphinx-of-valor");
  assert.deepEqual(sphinx["Heroes' Feast"].system.definition.restores, [{resourceId: "heroes-feast", amount: 12, refuseWhenFull: true}]);
  assert.deepEqual(sphinx["Heroes' Feast (Consume Feast)"].system.definition.costs, {allOf: [{capability: "heroes-feast", amount: 1}]});
  // Retributive Strike: one Magic action, the others' save in a 30-foot Emanation at 4 times the staff's charges. Its
  // dnd5e save half is no free Action of its own; its user's damage (or escape) and the staff's destruction stay noted.
  for ( const staff of ["staff-of-power", "staff-of-the-magi"] ) {
    const item = packed("srd-items", `${staff}-retributive-strike-1`);
    const strike = item.system.definition;
    assert.deepEqual([strike.costs, strike.area, strike.save, strike.damage[0].saveOutcomePolicy, strike.damage[0].expression.terms[1]],
      [{allOf: [{capability: "action", amount: 1}]}, {shape: "emanation", size: {value: 30, unit: "ft"}}, {ability: "agility", dc: {value: 17}},
        {success: "half", failure: "full"}, {type: "resource-current", resource: staff}]);
    assert.equal(realGapNotes(item.flags.wildpath.conversion.notes).length, 1);
    assert.equal(packFiles("srd-items").some(file => file.startsWith(`${staff}-retributive-strike-save`)), false,
      "no free Action of its own");
  }
  // A custom AC formula while unarmored (Robe of the Archmagi); an extra cantrip as a choice.
  assert.deepEqual(packed("srd-items", "robe-of-the-archmagi").system.ruleElements.find(rule => rule.type === "ArmorClass").data.value,
    {type: "add", terms: [{type: "constant", value: 15}, {type: "ability-modifier", ability: "agility"}]});
  assert.deepEqual(packed("srd-items", "divine-order-thaumaturge").system.advancement[0].pool, {spellLists: ["cleric"], spellLevel: 0});
  // Effects by name.
  const effect = (prefix, name) => packed("srd-items", prefix).system.definition.effects.find(entry => entry.name === name);
  assert.deepEqual(effect("befuddlement", "Befuddled").ruleElements[0].data, {actions: {tagsAny: ["spell", "magical"]}});
  assert.deepEqual(effect("resilient-sphere", "Enclosed in Sphere").ruleElements.map(rule => rule.type), ["Unaffected", "Forbid"]);
  assert.deepEqual(effect("imprisonment", "Burial").ruleElements.map(rule => [rule.type, rule.data.actions]), [["Unaffected", {}], ["Forbid", {}]]);
  assert.equal(effect("irresistible-dance", "Short Dance").saveOutcomePolicy, "success");
  assert.equal(effect("draconic-flight", "Draconic Flight").ruleElements[0].data.mode, "fly");
  assert.equal(effect("feather-token-anchor", "Anchor").ruleElements[0].type, "ResourceCap");
  const {eligible: _bindable, ...bound} = packed("srd-items", "manacles-bind").system.definition.targeting;
  assert.deepEqual(bound, {type: "single", required: true, count: 1});
  assert.ok(packed("srd-items", "unarmed-strike-grapple-shove").system.definition.save.abilities.includes("agility"));
  for ( const prefix of ["staff-of-power-retributive-strike-1", "manacles-bind", "feather-token-anchor", "potion-of-mind-reading-detect",
    "freezing-sphere-cast-and-hold", "ivory-goats-goat-of-traveling"] ) valid(packed("srd-items", prefix));
  // None of them keeps a note naming its gap (the creatures' other features aside).
  for ( const [folder, prefix] of [["srd-creatures", "ancient-bronze-dragon"], ["srd-creatures", "ancient-gold-dragon"],
    ["srd-creatures", "adult-brass-dragon"], ["srd-creatures", "dretch"], ["srd-creatures", "avatar-of-death"], ["srd-creatures", "succubus"],
    ["srd-creatures", "apparatus-of-the-crab"], ["srd-creatures", "cloud-giant"], ["srd-creatures", "sphinx-of-valor"],
    ["srd-items", "sovereign-glue"], ["srd-items", "universal-solvent"], ["srd-items", "torch-phbag"], ["srd-items", "potion-of-mind-reading-detect"],
    ["srd-items", "deck-of-illusions"], ["srd-items", "marvelous-pigments"], ["srd-items", "instant-summons-inscribe"],
    ["srd-items", "iron-flask-add"], ["srd-items", "iron-flask-release"], ["srd-items", "ivory-goats-goat-of-traveling"],
    ["srd-items", "freezing-sphere-cast-and-hold"], ["srd-items", "heroes-feast-conjure"], ["srd-items", "pact-of-the-chain-find-familiar-phb"],
    ["srd-items", "investment-of-the-chain-master"], ["srd-items", "robe-of-the-archmagi"], ["srd-items", "divine-order-thaumaturge"],
    ["srd-items", "primal-order-magician"], ["srd-items", "alter-self-natural"], ["srd-items", "master-of-myriad-forms-natural"],
    ["srd-items", "animated-shield"], ["srd-items", "bardic-inspiration"], ["srd-items", "befuddlement"], ["srd-items", "candle-of-invocation-light"],
    ["srd-items", "cube-of-force-resilient"], ["srd-items", "resilient-sphere"], ["srd-items", "imprisonment"], ["srd-items", "draconic-flight"],
    ["srd-items", "feather-token-anchor"], ["srd-items", "feather-token-fan"],
    ["srd-items", "irresistible-dance"], ["srd-items", "manacles-bind"], ["srd-items", "unarmed-strike-grapple"],
    ["srd-items", "staff-of-power-retributive-strike-1"], ["srd-items", "staff-of-the-magi-retributive-strike-1"]] ) {
    const document = packed(folder, prefix);
    const notes = [document, ...(document.items ?? [])].flatMap(entry => entry.flags?.wildpath?.conversion?.notes ?? []);
    const named = /^(?:Multiattack|Grapple Attack|Fetid Cloud|Misty Step): |consumption: |a choice of |area: |change system\.(?:scale|attributes\.ac)|custom formula|(?:^|: )effect: "[^"]*" marks its creature only/u;
    assert.deepEqual(realGapNotes(notes).filter(note => named.test(note)), [], document.name);
  }
  // Phantasmal Force's phantasm damage is by hand, so its marker stays a gap, not narrative.
  assert.equal(realGapNotes(packed("srd-items", "phantasmal-force-cast").flags.wildpath.conversion.notes).length, 1);
  // A listed cast dnd5e leaves without uses ("1/Day Each: ... Zone of Truth", Adult Silver Dragon) has its list's.
  assert.ok(actions("adult-silver-dragon")["Zone of Truth"].system.definition.costs.allOf
    .some(cost => cost.capability === "spellcasting-phbsplzoneoftrut"));
  // Ice Knife, which SRD 5.2.1 prints and dnd5e leaves unlicensed, cast by both silver dragons (Q18.1), and in place of one Rend:
  // the ancient's Multiattack links its cast activity, named by its spell. Not shipped on its own (Q90's default).
  for ( const dragon of ["adult-silver-dragon", "ancient-silver-dragon"] ) {
    assert.deepEqual(actions(dragon)["Ice Knife"].system.definition.costs.anyOf.map(option => option.map(cost => cost.capability)),
      [["multiattack-replace", "multiattack-rend"], ["action"]], dragon);
    assert.equal(realGapNotes(actions(dragon).Multiattack.flags.wildpath.conversion.notes).length, 0, dragon);
  }
  assert.equal(packFiles("srd-items").some(file => file.startsWith("ice-knife")), false);
  assert.ok(actions("dryad").Multiattack.system.definition.restores.some(entry => entry.resourceId === "multiattack-charm-monster"),
    "\"to cast\" a linked activity: its spell, not any spell");
  // A consumable's cast that dnd5e leaves spending nothing uses the item up; its area lasts the 8 hours its text gives.
  const oil = packed("srd-items", "oil-of-slipperiness-grease");
  assert.ok(oil.system.definition.costs.allOf.some(cost => cost.capability === "oil-of-slipperiness"));
  assert.deepEqual(oil.system.definition.area.persistence.duration, {value: 4800, unit: "round"});
  assert.deepEqual(oil.flags.wildpath.conversion.notes, []);
  // A cast's length its text or activity gives is the cast's: Potion of Mind Reading's 10 minutes, a Vampire's Charm 24 hours.
  assert.deepEqual(packed("srd-items", "potion-of-mind-reading-detect-thoughts").system.definition.effects[0].duration,
    {value: 600, units: "seconds"});
  assert.equal(actions("vampire-mmVampire")["Charm Person"].system.definition.effects[0].duration.value, 86400);
  assert.equal(actions("sea-hag-mm")["Disguise Self"].system.definition.effects[0].duration.value, 86400);
  // Web's burning (2d4 Fire to a creature starting its turn in the fire) is not its save's: a failure Restrains.
  const web = packed("srd-items", "web-phbsplWeb").system.definition.area.persistence.triggers[0].action;
  assert.deepEqual([web.damage, web.effects.map(effect => effect.conditionId)], [undefined, ["restrained"]]);
});

// A synthetic spell in dnd5e 6.x's shape (2024 Haste): an extra action for listed actions, and what follows when it ends.
const HASTE_TEXT = "<p>Until the spell ends, the target's Speed is doubled, it gains a +2 bonus to Armor Class, and it gains an additional "
  + "action on each of its turns. That action can be used to take only the Attack (one attack only), Dash, Disengage, Hide, or Utilize "
  + "action.</p><p>When the spell ends, the target is Incapacitated and has a Speed of 0 until the end of its next turn.</p>";
const hasteSpell = () => carrier({id: "testHasteSpell01", name: "Test Haste", level: 3, properties: ["vocal", "concentration"],
  duration: {value: "1", units: "minute"}, text: HASTE_TEXT,
  effects: [{_id: "hasted", name: "Hasted", transfer: false, statuses: [], duration: {value: 60, units: "seconds"},
    system: {changes: [{key: "system.attributes.ac.bonus", value: 2, type: "add"}]}},
  {_id: "lethargy", name: "Lethargy", transfer: false, statuses: ["incapacitated"], duration: {value: null, units: "seconds"},
    system: {changes: [{key: "system.attributes.movement.multiplier", value: 0, type: "override"}]}}],
  activities: {a: activity("utility", {range: {units: "touch", override: false}, effects: [{_id: "hasted"}]}),
    b: activity("utility", {_id: "actlethargy", name: "Apply Lethargy", activation: {type: "", override: true},
      duration: {units: "round", value: "1", override: true}, effects: [{_id: "lethargy"}]})}});

test("an extra action for listed actions, and an effect that follows when its effect ends, ride the effect (Haste)", () => {
  const [cast] = convertItem(hasteSpell()).items;
  const [hasted] = cast.system.definition.effects;
  const grant = hasted.ruleElements.find(rule => rule.type === "GrantResource");
  assert.deepEqual(grant.data, {resourceId: "test-haste-extra-action", label: "WILDPATH.RESOURCES.ExtraAction", maximum: 1,
    recovery: "turn", pays: ["action"], actions: {tagsAny: ["attack", "id:common:grapple", "id:common:shove", "id:common:push",
      "id:common:dash", "id:common:disengage", "id:common:hide", "id:common:utilize"], notTagsAny: ["spell", "cost:bonus-action"]}});
  const ended = hasted.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual([ended.kind, ended.event, ended.action.costs], ["automation", "effect.ended", {allOf: []}]);
  const turn = {value: 1, units: "rounds", expiry: "targetTurnEnd"};
  assert.deepEqual(ended.action.effects.map(effect => [effect.conditionId ?? effect.ruleElements[0].data, effect.duration,
    "concentration" in effect]), [["incapacitated", turn, false], [{resources: ["movement"], maximum: 0}, turn, false]],
  "Incapacitated and Speed 0 until the end of its next turn, held by no concentration");
  assert.equal(validateActionDefinition(ended.action).ok, true, JSON.stringify(validateActionDefinition(ended.action).errors));
  assert.equal(hasted.concentration, true, "Hasted itself is still concentrated on");
  assert.deepEqual(cast.flags.wildpath.conversion.notes.filter(note => /Apply Lethargy|extra action/.test(note)), [],
    "the lethargy is no passive ability left by hand");
});

test("the 2014 wording of the extra action gives the same grant (Haste)", () => {
  const spell = hasteSpell();
  spell.system.description.value = HASTE_TEXT.replace("can be used to take only the Attack (one attack only), Dash, Disengage, Hide, or Utilize",
    "can be used only to take the Attack (one weapon attack only), Dash, Disengage, Hide, or Use an Object");
  const [cast] = convertItem(spell).items;
  const grant = cast.system.definition.effects[0].ruleElements.find(rule => rule.type === "GrantResource");
  assert.deepEqual(grant?.data.actions.tagsAny, ["attack", "id:common:grapple", "id:common:shove", "id:common:push",
    "id:common:dash", "id:common:disengage", "id:common:hide", "id:common:utilize"]);
  assert.deepEqual(cast.flags.wildpath.conversion.notes.filter(note => /extra action/.test(note)), []);
});

test("a potion of the spell without its ending's lethargy or Concentration gets the extra action, no effect.ended Trigger and no concentration (Potion of Speed)", () => {
  const potion = {_id: "testPotionSpeed1", name: "Test Potion of Speed", type: "consumable", effects: [], system: {source: SRD,
    identifier: "test-potion-of-speed", uses: {max: "1", spent: 0, recovery: []}, description: {value: "<p>When you drink this potion, you "
      + "gain the effect of the @UUID[Compendium.dnd5e.spells24.Item.testHasteSpell01]{Test Haste} spell for 1 minute (no Concentration "
      + "required) without suffering the wave of lethargy that typically occurs when the effect ends.</p>"},
    activities: {c: activity("cast", {activation: {type: "bonus", override: true}, spell: {uuid: "Compendium.dnd5e.spells24.Item.testHasteSpell01",
      level: "3", ability: ""}})}}};
  const cast = convertItem(potion, {spells: {testHasteSpell01: hasteSpell()}}).items.find(item => item.type === "action");
  const rules = cast.system.definition.effects[0].ruleElements;
  assert.deepEqual(rules.filter(rule => ["GrantResource", "Trigger"].includes(rule.type)).map(rule => [rule.type, rule.id]),
    [["GrantResource", "test-haste-extra-action"]], "the spell's grant (the same pool, never stacking), and no lethargy");
  assert.deepEqual(cast.flags.wildpath.conversion.notes.filter(note => /Apply Lethargy/.test(note)), []);
  assert.deepEqual(cast.system.definition.effects.map(effect => effect.concentration), [undefined], "its drinker does not concentrate on it");
  potion.system.description.value = potion.system.description.value.replace(" (no Concentration required)", "");
  const held = convertItem(potion, {spells: {testHasteSpell01: hasteSpell()}}).items.find(item => item.type === "action");
  assert.deepEqual(held.system.definition.effects.map(effect => effect.concentration), [true], "without the clause it is the spell's concentration");
});

test("a drunk magic potion is its user's or given to a willing creature within 5 feet (2024 potions: drink or administer)", () => {
  const given = [{type: "touch", distance: {value: 5, unit: "ft"}},
    {type: "single", required: true, count: 1, notHostile: true, selfIfNone: true}];
  const shape = item => [item.system.definition.range, item.system.definition.targeting];
  const potion = (id, text, activities, {magical=true}={}) => ({_id: id, name: id, type: "consumable", effects: [], system: {source: SRD,
    type: {value: "potion", subtype: ""}, properties: magical ? ["mgc"] : [], uses: {max: "1", spent: 0, recovery: []},
    description: {value: `<p>${text}</p>`}, activities}});
  const spent = {consumption: {targets: [{type: "itemUses", value: "1", target: ""}]}};
  const castOf = text => convertItem(potion("testPotionCast01", text, {c: activity("cast", {activation: {type: "bonus", override: true},
    ...spent, spell: {uuid: "Compendium.dnd5e.spells24.Item.testHasteSpell01", level: "3", ability: ""}})}),
  {spells: {testHasteSpell01: hasteSpell()}}).items.find(item => item.type === "action");
  const link = "@UUID[Compendium.dnd5e.spells24.Item.testHasteSpell01]{Test Haste}";

  const speed = castOf(`When you drink this potion, you gain the effect of the ${link} spell for 1 minute (no Concentration required).`);
  assert.deepEqual(shape(speed), given, "the spell's effect is its drinker's, not one cast 30 feet away");
  assert.deepEqual(speed.system.definition.effects.map(effect => [effect.name, effect.appliesTo]), [["Hasted", undefined]],
    "Hasted lands on the creature it is given to");
  assert.deepEqual(speed.system.definition.costs.allOf.map(cost => cost.capability), ["bonus-action", "testpotioncast01"],
    "a Bonus Action and its one use, as before");
  assert.deepEqual(shape(castOf(`When you drink this potion, you can cast the ${link} spell from it.`)),
    shape(convertItem(hasteSpell()).items[0]), "a spell its drinker casts keeps the spell's");

  const heal = activity("heal", {activation: {type: "bonus", value: 1, override: false}, ...spent, range: {units: "self", override: false},
    target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
    healing: {number: 2, denomination: "4", bonus: "2", types: ["healing"], scaling: {mode: "whole"}}});
  const healing = convertItem(potion("testPotionHeal01", "You regain 2d4 + 2 Hit Points when you drink this potion.", {h: heal})).items
    .find(item => item.type === "action");
  assert.deepEqual(shape(healing), given, "dnd5e's self: drunk, or given");
  assert.equal(healing.system.definition.healing.length, 1);
  const tonic = convertItem(potion("testTonicHeal001", "You regain 2d4 + 2 Hit Points when you drink this tonic.", {h: heal},
    {magical: false})).items.find(item => item.type === "action");
  assert.deepEqual(shape(tonic).map(entry => entry.type), ["self", "self"], "a mundane drink (Antitoxin) is no magic potion");
  const oil = convertItem(potion("testOilHeal00001", "Applying the oil takes 1 minute; the creature regains 2d4 + 2 Hit Points.",
    {h: heal})).items.find(item => item.type === "action");
  assert.deepEqual(shape(oil).map(entry => entry.type), ["self", "self"], "an oil is applied, not drunk");

  // Potion of Fire Breath: "After drinking this potion, you can take a Bonus Action to exhale fire at a target within 30 feet".
  const breath = activity("save", {_id: "actbreath", name: "Breathe Fire", activation: {type: "bonus", value: 1, override: false},
    range: {value: "30", units: "ft", override: false}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
    save: {ability: "dex", dc: {calculation: "", formula: "13"}}, damage: {parts: [{number: 4, denomination: 6, types: ["fire"]}]}});
  const exhale = convertItem(potion("testPotionFire01", "After drinking this potion, you can exhale fire at a target within 30 feet.",
    {b: breath})).items.find(item => item.type === "action").system.definition;
  assert.deepEqual([exhale.range.type, exhale.targeting.type, exhale.targeting.notHostile], ["ranged", "single", undefined],
    "its later exhale keeps its 30 feet, at a foe");
});

test("a potion's gained effect is its drinker's: no save, only its quoted option, for its text's length (Potions of Growth and Diminution)", () => {
  const effect = (id, name, resists) => ({_id: id, name, transfer: false, statuses: [], duration: {value: 60, units: "seconds"},
    system: {changes: [{key: "system.traits.dr.value", value: resists, type: "add"}]}});
  const resize = {_id: "testResizeSpl001", name: "Test Resize", type: "spell", img: "x.webp", effects: [effect("big", "Enlarged", "fire"),
    effect("small", "Reduced", "cold")], system: {source: SRD, identifier: "test-resize", level: 2, preparation: {mode: "prepared"},
    properties: ["vocal"], activation: {type: "action"}, duration: {value: "1", units: "minute"}, range: {value: "30", units: "ft"},
    target: {affects: {type: "creature", count: "1"}, template: {}},
    description: {value: "<p>A creature you can see. An unwilling creature makes a Constitution saving throw.</p>"},
    activities: {a: activity("save", {save: {ability: "con", dc: {calculation: "spellcasting", formula: ""}}, effects: [{_id: "big"}, {_id: "small"}]})}}};
  const link = "@UUID[Compendium.dnd5e.spells24.Item.testResizeSpl001]{Test Resize}";
  const drink = (option, length, text=`When you drink this potion, you gain the "${option}" effect of the ${link} spell for ${length} (no `
    + "Concentration required).") => convertItem({_id: "testPotionSmall1", name: "Test Potion", type: "consumable", effects: [], system: {source: SRD,
    type: {value: "potion"}, properties: ["mgc"], uses: {max: "1", spent: 0, recovery: []}, description: {value: `<p>${text}</p>`},
    activities: {c: activity("cast", {activation: {type: "bonus", override: true}, consumption: {targets: [{type: "itemUses", value: "1",
      target: ""}]}, spell: {uuid: "Compendium.dnd5e.spells24.Item.testResizeSpl001", level: "2", ability: ""}})}}},
  {spells: {testResizeSpl001: resize}}).items.find(item => item.type === "action");
  const reduced = drink("reduce", "10 minutes");
  const shape = item => [item.system.definition.save, item.system.definition.configuration, item.system.definition.effects
    .map(entry => [entry.name, entry.duration.value, entry.saveOutcomePolicy])];
  assert.deepEqual(shape(reduced), [undefined, undefined, [["Reduced", 600, undefined]]],
    "no save its drinker could pass to lose it, Reduced only, for 10 minutes");
  assert.equal(reduced.system.definition.targeting.notHostile, true, "still given only to a willing creature");
  assert.deepEqual(reduced.flags.wildpath.conversion.notes, []);
  const enlarged = drink("enlarge", "1d4 hours");
  assert.deepEqual(enlarged.system.definition.effects.map(entry => entry.duration), [{value: {type: "dice", number: 1, faces: 4},
    units: "hours"}], "a rolled length is its dice, rolled as it lands (Potion of Diminution)");
  assert.deepEqual(enlarged.flags.wildpath.conversion.notes, []);
  assert.equal(drink(null, null, `You can drink it to spread it, duplicating the effect of the ${link} spell there for 8 hours.`)
    .system.definition.save?.ability, "fortitude", "duplicating it in an area (an oil's Grease) is no creature gaining it: its save stays");
});

test("an item's cast takes the spell's own casting time unless it overrides it, and its own \"only yourself\" target (Rings of Jumping and Water Walking)", () => {
  const leap = hasteSpell();
  leap.system.activation = {type: "bonus"};
  Object.assign(leap.system, {range: {units: "touch"}, target: {affects: {type: "creature", count: "1"}, template: {}}});
  const ring = (cast, spell=leap) => convertItem({_id: "testRingLeap0001", name: "Test Ring", type: "equipment", effects: [], system: {source: SRD,
    type: {value: "ring"}, properties: ["mgc"], description: {value: `<p>You can cast @UUID[Compendium.dnd5e.spells24.Item.${spell._id}]{${spell.name}} `
      + "from it, but can target only yourself when you do so.</p>"}, activities: {c: activity("cast", {spell: {uuid:
      `Compendium.dnd5e.spells24.Item.${spell._id}`, level: "3", ability: ""}, ...cast})}}}, {spells: {[spell._id]: spell}})
    .items.find(item => item.type === "action").system.definition;
  const self = {target: {override: true, prompt: true, template: {}, affects: {type: "self", count: ""}}};
  const lift = carrier({id: "testLevitateSp01", name: "Test Levitate", text: "<p>One creature rises. An unwilling creature makes a "
    + "Constitution saving throw.</p>", effects: [shieldEffect("lift", "Lifted", "fire")], activities: {a: activity("save", {effects: [{_id: "lift"}],
    save: {ability: "con", dc: {calculation: "spellcasting", formula: ""}}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}}})}});
  const levitated = ring(self, lift);
  assert.deepEqual([levitated.targeting.type, levitated.save, levitated.effects.map(effect => effect.saveOutcomePolicy)], ["self", undefined, [undefined]],
    "an unwilling creature's save is not its willing wearer's (Boots of Levitation)");
  const own = ring(self);
  assert.deepEqual([own.range, own.targeting, own.costs.allOf.map(cost => cost.capability)], [{type: "self"}, {type: "self"}, ["bonus-action"]],
    "its wearer only, with the spell's Bonus Action (dnd5e stores \"action\" with no override)");
  const anyone = ring({});
  assert.deepEqual([anyone.targeting.type, anyone.costs.allOf.map(cost => cost.capability)], ["single", ["bonus-action"]],
    "no target override: the spell's target");
  assert.deepEqual(ring({activation: {type: "action", override: true}}).costs.allOf.map(cost => cost.capability), ["action"],
    "an overridden activation is the item's");
});

test("durationExpression: a dnd5e duration only a ValueExpression gives, at the cast level read when cast; never a plain number", () => {
  assertReads(durationExpression, {reads: [
    {name: "Magic Circle's hour more a slot level", text: "@item.level - 2",
      expected: {type: "subtract", terms: [{type: "context", path: "castLevel"}, {type: "constant", value: 2}]}},
    {name: "Quivering Palm's days by Monk level", text: "@classes.monk.levels", expected: {type: "class-level", class: "monk"}},
    {name: "a potion's rolled hours", text: "1d4", expected: {type: "dice", number: 1, faces: 4}}
  ], misses: [
    {name: "a plain number needs no expression", text: "10"},
    {name: "empty", text: ""},
    {name: "what WildPath can't read", text: "@flags.custom.length"}
  ]});
});

test("a potion that harms its drinker may be given to any creature (Potion of Poison)", () => {
  const poison = convertItem({_id: "testPotionPois01", name: "Test Poison", type: "consumable", effects: [], system: {source: SRD,
    type: {value: "potion"}, properties: ["mgc"], uses: {max: "1", spent: 0, recovery: []}, description: {value: "<p>If you drink this "
      + "potion, you take 4d6 Poison damage and must succeed on a DC 13 Constitution saving throw.</p>"},
    activities: {s: activity("save", {activation: {type: "bonus", value: 1, override: false}, range: {units: "self", override: false},
      target: {override: false, template: {}, affects: {type: "", count: ""}}, save: {ability: "con", dc: {calculation: "", formula: "13"}},
      damage: {parts: [{number: 4, denomination: 6, types: ["poison"]}]}})}}}).items.find(item => item.type === "action").system.definition;
  assert.deepEqual([poison.range.type, poison.targeting], ["touch", {type: "single", required: true, count: 1, selfIfNone: true}]);
});

test("an Action on \"a willing creature\" never targets one hostile to its user; one that may take an unwilling one, or harms it, may", () => {
  const targeting = (text, act={}) => convertItem(carrier({id: "testWillingSpl01", name: "Test Ward", text: `<p>${text}</p>`,
    effects: [shieldEffect("ward", "Warded", "fire")], activities: {a: activity("utility", {range: {units: "touch", override: true},
      target: {override: true, template: {}, affects: {type: "creature", count: "1"}}, effects: [{_id: "ward"}], ...act})}}))
    .items.find(item => item.type === "action").system.definition.targeting;
  assert.deepEqual([targeting("You touch a willing creature.").type, targeting("You touch a willing creature.").notHostile],
    ["single", true], "Haste, Fly, Mage Armor");
  assert.equal(targeting("Up to ten willing creatures you touch.", {target: {override: true, template: {},
    affects: {type: "creature", count: "10"}}}).notHostile, true, "Water Breathing: every one of them");
  assert.equal(targeting("You touch a creature. An unwilling creature makes a save; a willing creature doesn't.").notHostile,
    undefined, "Polymorph's unwilling creature");
  assert.equal(targeting("A willing creature you touch carries your message; the target makes a Wisdom saving throw.",
    {type: "save", save: {ability: "wis", dc: {calculation: "spellcasting"}}, damage: {parts: []}}).notHostile, undefined,
  "Dream: its willing creature is the messenger, its target may be a foe");
  // "another creature": never its user (wave D CO1 review), whom "a willing creature" does not leave out.
  assert.equal(targeting("You touch another creature that is willing.").notSelf, true, "Warding Bond");
  assert.equal(targeting("You touch a willing creature.").notSelf, undefined, "Mage Armor may ward its caster");
  assert.equal(srdItem("warding-bond-phbsplWardingBon").system.definition.targeting.notSelf, true);
});

test("selfSpreadPerLevel reads a self spell's more willing creatures per slot level and the distance they must be within", () => {
  const with10 = {range: {type: "ranged", normal: {value: 10, unit: "ft"}}, notHostile: true};
  assertReads(selfSpreadPerLevel, {reads: [
    {name: "2024", text: "You can target up to three willing creatures (including yourself) for each spell slot level above 7. The "
      + "creatures must be within 10 feet of you when you cast the spell.", expected: {perLevel: 3, perLevelWith: with10}},
    {name: "2014 wording, synthetic", text: "you can target up to two willing creatures (including you) for each slot level above 5th. "
      + "The creatures must be within 30 feet of you.", expected: {perLevel: 2, perLevelWith: {...with10,
      range: {type: "ranged", normal: {value: 30, unit: "ft"}}}}}
  ], misses: [
    {name: "no distance", text: "You can target up to three willing creatures (including yourself) for each spell slot level above 7."},
    {name: "not its user too", text: "You can target up to three willing creatures for each spell slot level above 7. The creatures "
      + "must be within 10 feet of you."},
    {name: "one additional creature", text: "You can target one additional creature for each spell slot level above 1."}
  ]});
});

test("a higher slot grows each spell as its text says, read from dnd5e's scaling modes", () => {
  // Real dnd5e shapes: every part stores `number: 1`; only mode "whole" grows.
  const spell = ({name, level, type="save", text="", count="1", parts=[], healing=null, data={}, effects=[]}) => convertItem({_id: `testUp${name}`.padEnd(16, "0").slice(0, 16),
    name, type: "spell", effects, system: {source: SRD, level, preparation: {mode: "prepared"}, properties: [], activation: {type: "action"},
      range: {value: "60", units: "ft"}, description: {value: `<p>${text}</p>`}, target: {affects: {type: "creature", count}, template: {}},
      activities: {a: activity(type, {...(type === "save" ? {save: {ability: "dex", dc: {calculation: "spellcasting", formula: ""}}} : {}),
        ...data, ...(parts.length ? {damage: {parts}} : {}), ...(healing ? {healing} : {})})}}});
  const part = (number, denomination, scaling, bonus="") => ({number, denomination, bonus, types: ["fire"], scaling});
  const at = (item, slot) => {
    const resolved = resolveActionConfiguration({definition: item.system.definition, actorSystem: {resources: {action: {value: 1, max: 1}},
      pools: [{id: `spell-slot.${slot}`, value: 1, max: 1}]}, choices: {"spell-slot": {resourceId: `spell-slot.${slot}`}}});
    assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
    return resolved.configuration.effectiveDefinition;
  };
  const slotEffects = item => item.system.definition.configuration.find(choice => choice.id === "spell-slot").effects;
  const notes = item => item.flags.wildpath.conversion.notes;

  // Magic Missile: more darts only; each dart stays 1d4 + 1.
  const [missile] = spell({name: "Missile", level: 1, type: "damage", count: "2 + @item.level",
    text: "Each dart strikes a creature of your choice. The darts all strike simultaneously, and you can direct them to hit one creature or several.",
    parts: [part(1, 4, {mode: "", number: 1, formula: ""}, "1")]}).items;
  assert.deepEqual(slotEffects(missile).map(effect => effect.type), ["scaleTargets"]);
  const missile3 = at(missile, 3);
  assert.equal(missile3.targeting.count, 5);
  assert.equal(actionDefinitionToResolverInput(missile3).targeting.refinementPolicy.instances, 5, "five darts at slot 3");
  assert.deepEqual(missile3.damage[0].expression, missile.system.definition.damage[0].expression, "no die added to a dart");

  // Fireball: 1d6 a level.
  const [fireball] = spell({name: "Fireball", level: 3, parts: [part(8, 6, {mode: "whole", number: 1, formula: ""})]}).items;
  assert.deepEqual(at(fireball, 5).damage[0].expression, {type: "dice", number: 10, faces: 6});

  // Cure Wounds: 2d8 a level, its modifier kept.
  const [cure] = spell({name: "Cure", level: 1, type: "heal", healing: {number: 2, denomination: 8, bonus: "@mod", types: ["healing"],
    scaling: {mode: "whole", number: 2, formula: ""}}}).items;
  assert.deepEqual(at(cure, 3).healing[0].expression, {type: "add", terms: [cure.system.definition.healing[0].expression,
    {type: "dice", number: 4, faces: 8}]}, "6d8 + its modifier at slot 3");

  // Heal: 10 a level, folded into its 70.
  const [heal] = spell({name: "Heal", level: 6, type: "heal", healing: {number: null, denomination: null, bonus: "70", types: ["healing"],
    scaling: {mode: "whole", number: null, formula: "10"}}}).items;
  assert.deepEqual(slotEffects(heal), [{type: "scaleHealing", levelChoiceId: "spell-slot", baseLevel: 6, componentIds: ["healing-1"], bonus: 10}]);
  assert.deepEqual(at(heal, 8).healing[0].expression, {type: "constant", value: 90});

  // False Life: 5 a level, no die (dnd5e's `number: null`).
  const [life] = spell({name: "Life", level: 1, type: "heal", healing: {number: 2, denomination: 4, bonus: "4", types: ["temphp"],
    scaling: {mode: "whole", number: null, formula: "5"}}}).items;
  const life3 = at(life, 3).healing[0].expression;
  assert.deepEqual([life3.type, life3.terms[1]], ["add", {type: "constant", value: 10}]);
  assert.deepEqual(life3.terms[0], life.system.definition.healing[0].expression, "its 2d4 + 4 unchanged");

  // Ice Storm: only the part dnd5e scales grows.
  const [storm] = spell({name: "Storm", level: 4, parts: [part(2, 10, {mode: "whole", number: 1, formula: ""}), part(4, 6, {mode: "", number: 1})]}).items;
  assert.deepEqual(slotEffects(storm), [{type: "scaleDamage", levelChoiceId: "spell-slot", baseLevel: 4, componentIds: ["damage-1"],
    dice: {number: 1, faces: 10}}]);

  // Heroes' Feast-style: `number: 1` with no mode is no growth.
  const [feast] = spell({name: "Feast", level: 6, type: "heal", healing: {number: 2, denomination: 10, bonus: "", types: ["healing"],
    scaling: {number: 1}}}).items;
  assert.deepEqual(slotEffects(feast), []);

  // Scorching Ray: rays its count doesn't hold are by hand, and noted.
  const [rays] = spell({name: "Rays", level: 2, type: "attack", count: "", text: "You create one additional ray for each spell slot level above 2.",
    data: {attack: {type: {value: "ranged", classification: "spell"}, ability: "", bonus: ""}}, parts: [part(2, 6, {mode: "", number: 1})]}).items;
  assert.deepEqual(slotEffects(rays), []);
  assert.ok(notes(rays).includes("upcast: the more targets its text gives for each slot level above its own are by hand"));
  // Etherealness: "up to three willing creatures ... for each slot level above", noted too.
  const [ether] = spell({name: "Ether", level: 7, type: "utility", count: "", text: "You can target up to three willing creatures (including "
    + "you) for each spell slot level above 7.", data: {effects: [{_id: "e"}]},
    effects: [{_id: "e", name: "Ethereal", transfer: false, statuses: [], system: {changes: []}}]}).items;
  assert.ok(notes(ether).includes("upcast: the more targets its text gives for each slot level above its own are by hand"));
  // With the distance its creatures must be within, a self spell's upcast is read: three willing creatures a level above
  // 7, its caster one of them, within 10 feet; at its own level it is still its caster's alone.
  const [border] = spell({name: "Border", level: 7, type: "utility", count: "", text: "You can target up to three willing creatures "
    + "(including yourself) for each spell slot level above 7. The creatures must be within 10 feet of you when you cast the spell.",
  data: {range: {units: "self", override: true}, target: {override: true, template: {}, affects: {type: "self"}}, effects: [{_id: "b"}]},
  effects: [{_id: "b", name: "Bordered", transfer: false, statuses: [], system: {changes: []}}]}).items;
  const tenFeet = {type: "ranged", normal: {value: 10, unit: "ft"}};
  assert.deepEqual(slotEffects(border), [{type: "scaleTargets", levelChoiceId: "spell-slot", baseLevel: 7, perLevel: 3, range: tenFeet,
    notHostile: true}]);
  assert.deepEqual(border.system.definition.targeting, {type: "self"});
  assert.equal(notes(border).some(note => note.startsWith("upcast:")), false);
  assert.deepEqual([at(border, 7).targeting.type, at(border, 7).range.type], ["self", "self"]);
  const border9 = at(border, 9);
  assert.deepEqual([border9.targeting.type, border9.targeting.count, border9.targeting.refinementPolicy.minSelections,
    border9.targeting.notHostile, border9.range.type, border9.range.normal], ["multiple", 6, 1, true, "ranged", tenFeet.normal], "six at 9th level, as few as one");

  // Jump: the more creatures its text gives, though its count is "1".
  const [jump] = spell({name: "Jump", level: 1, type: "utility", count: "1",
    text: "You can target one additional creature for each spell slot level above 1.", data: {effects: [{_id: "j"}]},
    effects: [{_id: "j", name: "Jumping", transfer: false, statuses: [], system: {changes: []}}]}).items;
  assert.deepEqual(slotEffects(jump), [{type: "scaleTargets", levelChoiceId: "spell-slot", baseLevel: 1, perLevel: 1}]);
  assert.equal(at(jump, 3).targeting.count, 3);
  assert.equal(notes(jump).some(note => note.startsWith("upcast:")), false);

  // A part growing every other level, or by a formula it can't read: noted, not guessed.
  const [half] = spell({name: "Half", level: 2, parts: [part(3, 6, {mode: "half", number: 1})]}).items;
  assert.deepEqual(slotEffects(half), []);
  assert.ok(notes(half).includes("upcast: damage 1 grows every other slot level (by hand)"));
  const [odd] = spell({name: "Odd", level: 2, parts: [part(3, 6, {mode: "whole", number: 1, formula: "1d4"})]}).items;
  assert.ok(notes(odd).includes("upcast: damage 1 grows by \"1d4\" a slot level (by hand)"), "dice of two sizes");
});

test("hits sent at one creature or several are repeatable targets: darts (Magic Missile), and rays and beams that each attack", () => {
  const darts = (type, data, {level=1, text="Each dart strikes a creature of your choice. The darts all strike simultaneously, and you can "
    + "direct them to hit one creature or several.", count="2 + @item.level"}={}) => ({_id: `testDarts${type}${level}0000`.slice(0, 16),
    name: "Test Darts", type: "spell", effects: [], system: {source: SRD,
    level, preparation: {mode: "prepared"}, properties: [], activation: {type: "action"}, range: {value: "120", units: "ft"},
    description: {value: `<p>${text}</p>`}, target: {affects: {type: "creature", count}, template: {}},
    activities: {a: activity(type, {...data, damage: {parts: [{number: 1, denomination: 4, bonus: "1", types: ["force"], scaling: {mode: ""}}]}})}}});
  const missile = convertItem(darts("damage", {})).items[0];
  valid(missile);
  assert.equal(missile.system.definition.targeting.repeatable, true);
  assert.deepEqual(actionDefinitionToResolverInput(missile.system.definition).targeting.refinementPolicy,
    {minSelections: 1, maxSelections: 3, instances: 3}, "three darts its user shares among one to three creatures");
  // Scorching Ray: dnd5e gives no count, only its text's inline total; each ray is its own attack, one more per slot level.
  const attack = {attack: {type: {value: "ranged", classification: "spell"}, ability: "", bonus: ""}};
  const rays = convertItem(darts("attack", attack, {level: 2, count: "", text: "You hurl three fiery rays. You can hurl them at one target "
    + "within range or at several. Make a ranged spell attack for each ray.</p><p>[[@item.level + 1]]{Total Rays}"})).items[0];
  valid(rays);
  assert.deepEqual(rays.system.definition.targeting, {type: "multiple", required: true, count: 3, refinementPolicy: {minSelections: 1},
    repeatable: true});
  assert.deepEqual(rays.system.definition.configuration.find(choice => choice.id === "spell-slot").effects,
    [{type: "scaleTargets", levelChoiceId: "spell-slot", baseLevel: 2, perLevel: 1}]);
  assert.equal(rays.flags.wildpath.conversion.notes.some(note => note.startsWith("upcast:")), false, "its rays are no longer by hand");
  // Eldritch Blast: dnd5e's count is 1; its inline total grows with character level, a table as a cantrip's dice are.
  const beams = convertItem(darts("attack", attack, {level: 0, count: "1", text: "You can direct the beams at the same target or at "
    + "different ones. Make a separate attack roll for each beam.</p><p>[[(floor((@details.level+1)/6)+1)]]{Total Beams}"})).items[0];
  valid(beams);
  assert.deepEqual(beams.system.definition.targeting.count, {type: "table", key: {type: "character-level"}, rows: {1: 1, 5: 2, 11: 3, 17: 4}});
  assert.equal(beams.system.definition.targeting.repeatable, true);
  assert.equal(actionDefinitionToResolverInput(beams.system.definition, {actorSystem: {details: {level: 11}}}).targeting.refinementPolicy
    .instances, 3, "three beams at character level 11");
});

// 2024 Prismatic Spray's shape: a d8 for each creature on the table it embeds picks its ray.
const RAY_RESULTS = [["Red", "[[/damage 12d6 fire]] damage."], ["Orange", "[[/damage 12d6]] acid damage."],
  ["Yellow", "[[/damage 12d6 lightning]] damage."], ["Green", "[[/damage 12d6 poison]] damage."], ["Blue", "[[/damage 12d6 cold]] damage."],
  ["Indigo", "The target has the &amp;Reference[Restrained] condition and makes a [[/save con]] saving throw at the end of each of its turns. If it fails three times, it has the &amp;Reference[Petrified] condition."],
  ["Violet", "The target has the &amp;Reference[Blinded] condition and makes a [[/save wis]] saving throw at the start of your next turn."],
  ["Special", "The target is struck by two rays. Roll twice, rerolling any 8."]];
const rays = (results=RAY_RESULTS) => ({_id: "testRays00000001", name: "Test Rays", formula: "1d8",
  results: results.map(([name, text], index) => ({_id: `ray${index}`, type: "text", range: [index + 1, index + 1], name,
    description: `<p><em>Failed Save:</em> ${text}</p>`}))});
const spray = {_id: "testSpray0000001", name: "Test Spray", type: "spell", img: "systems/dnd5e/icons/spell.webp",
  effects: [{_id: "effIndigo0000001", name: "Petrifying (Indigo)", statuses: ["restrained"], duration: {}, transfer: false, disabled: false, changes: []},
    {_id: "effViolet0000001", name: "Teleporting (Violet)", statuses: ["blinded"], duration: {value: 1, units: "rounds", expiry: "turnStart"},
      transfer: false, disabled: false, changes: []}],
  system: {source: SRD, identifier: "test-spray", level: 7, school: "evo", preparation: {mode: "prepared"}, properties: ["vocal", "somatic"],
    activation: {type: "action"}, range: {units: "self"}, target: {affects: {type: "creature"}, template: {type: "cone", size: "60", units: "ft"}},
    duration: {units: "inst"}, description: {value: "<p>Each creature in the Cone makes a Dexterity saving throw. For each target, roll 1d8 to "
      + "determine which color ray affects it, consulting the Test Rays table.</p><p>@Embed[Compendium.dnd5e.tables24.RollTable.testRays00000001 "
      + "rollable=true caption=false]{Test Rays}</p>"},
    activities: {a: activity("save", {name: "Cast", save: {ability: "dex", dc: {calculation: "spellcasting", formula: ""}},
      effects: [{_id: "effIndigo0000001", onSave: false}, {_id: "effViolet0000001"}],
      damage: {onSave: "half", parts: [{number: 12, denomination: 6, bonus: "", types: ["acid", "cold", "fire", "lightning", "poison"],
        scaling: {mode: ""}}]}})}}};

test("a table rolled for each target (Prismatic Spray's rays) is a choice its dice fill: each ray's damage or condition, an 8 two more", () => {
  const converted = convertItem(spray, {rollTables: {testRays00000001: rays()}});
  const definition = converted.items[0].system.definition;
  valid(converted.items[0]);
  assert.deepEqual(definition.draw, {choiceId: "drawn", formula: "1d8", perTarget: true});
  assert.deepEqual(definition.damage.map(component => [component.id, component.damageType, component.expression.number,
    component.saveOutcomePolicy?.success]), [["damage-1-fire", "fire", 12, "half"], ["damage-1-acid", "acid", 12, "half"],
    ["damage-1-lightning", "lightning", 12, "half"], ["damage-1-poison", "poison", 12, "half"], ["damage-1-cold", "cold", 12, "half"]]);
  assert.deepEqual(definition.configuration.map(choice => choice.id), ["spell-slot", "drawn"], "its damage-type and effect choices are gone");
  const drawn = definition.configuration[1];
  assert.deepEqual(drawn.options.map(option => [option.id, option.range, option.again]), [["red", [1, 1], undefined],
    ["orange", [2, 2], undefined], ["yellow", [3, 3], undefined], ["green", [4, 4], undefined], ["blue", [5, 5], undefined],
    ["indigo", [6, 6], undefined], ["violet", [7, 7], undefined], ["special", [8, 8], 2]]);
  const restrained = definition.effects.find(effect => effect.conditionId === "restrained").id;
  const blinded = definition.effects.find(effect => effect.conditionId === "blinded").id;
  assert.deepEqual(drawn.effects[0].keep, {red: ["damage-1-fire"], orange: ["damage-1-acid"], yellow: ["damage-1-lightning"],
    green: ["damage-1-poison"], blue: ["damage-1-cold"], indigo: [restrained], violet: [blinded], special: []});
  assert.ok(!converted.notes.some(note => note.includes("struck twice")), "a ray drawn twice is taken twice (Q21): " + converted.notes.join("; "));
  assert.ok(definition.tags.includes("damage:cold") && definition.tags.includes("damage:fire"), "each ray's damage type is its tag");

  const helm = {_id: "testHelm00000001", name: "Test Helm", type: "equipment", system: {source: SRD, identifier: "test-helm", uses: {max: "1"},
    activities: {a: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.testSpray0000001", level: 7, ability: ""},
      consumption: {targets: [{type: "itemUses", value: "1"}]}})}}};
  const cast = convertItem(helm, {spells: {testSpray0000001: spray}, rollTables: {testRays00000001: rays()}}).items
    .find(item => item.type === "action").system.definition;
  assert.deepEqual([cast.draw, cast.configuration.map(choice => choice.id), cast.damage.length],
    [{choiceId: "drawn", formula: "1d8", perTarget: true}, ["drawn"], 5], "the same through an item's cast of it");
});

test("a rolled table with a result it cannot read stays its user's choice, noted; text that rolls nothing is untouched", () => {
  const odd = rays(RAY_RESULTS.map(([name, text]) => [name, (name === "Violet") ? "The target is teleported." : text]));
  const kept = convertItem(spray, {rollTables: {testRays00000001: odd}});
  const definition = kept.items[0].system.definition;
  assert.equal(definition.draw, undefined);
  assert.deepEqual(definition.configuration.map(choice => choice.id), ["spell-slot", "damage-type-1", "effect-choice"]);
  assert.ok(kept.notes.includes('draw: "Test Rays" rolled for each target is chosen by its user instead; by hand'), kept.notes.join("; "));
  const told = {...spray, system: {...spray.system, description: {value: spray.system.description.value.replace("For each target, roll 1d8 to determine",
    "The caster chooses")}}};
  const plain = convertItem(told, {rollTables: {testRays00000001: rays()}});
  assert.deepEqual([plain.items[0].system.definition.draw, plain.notes.some(note => note.startsWith("draw:"))], [undefined, false]);
  // A follow-up save with none of the rays' parts (Indigo's repeated save) is not what rolls the table: no draw, no note.
  const followed = {...spray, system: {...spray.system, activities: {b: activity("save", {_id: "actIndigo", name: "Indigo Save (Con)",
    save: {ability: "con", dc: {calculation: "spellcasting", formula: ""}}, damage: {onSave: "half", parts: []}})}}};
  const follow = convertItem(followed, {rollTables: {testRays00000001: rays()}});
  assert.deepEqual([follow.items[0].system.definition.draw, follow.notes.some(note => note.startsWith("draw:"))], [undefined, false]);
});

test("a counted repeated save (countedRepeat): its timing, own ability, counts, failed condition and damage per failure", () => {
  const petrified = [{id: "failed-1", type: "condition", conditionId: "petrified"}];
  const d = (number, faces, damageType) => [{id: "repeat-damage-1", expression: {type: "dice", number, faces}, damageType}];
  assertReads(countedRepeat, {reads: [
    {name: "SRD Burnt Othur Fumes", text: "A creature subjected to Burnt Othur Fumes must succeed on a DC 13 Constitution saving throw or take"
      + " 10 (3d6) Poison damage, and it must repeat the save at the start of each of its turns. On each successive failed save, the creature"
      + " takes 3 (1d6) Poison damage. After three successful saves, the poison ends.",
    expected: {repeatSave: "turnStart", successes: 3, damage: d(1, 6, "poison")}},
    {name: "SRD Prismatic Indigo row", text: "<p><em>Failed Save:</em> The target has the &amp;Reference[Restrained] condition and makes a"
      + " [[/save con]] saving throw at the end of each of its turns. If it successfully saves three times, the condition ends. If it fails"
      + " three times, it has the &amp;Reference[Petrified] condition until it is freed by an effect like the <em>Greater Restoration</em> spell.</p>",
    expected: {repeatSave: "turnEnd", ability: "fortitude", successes: 3, failures: 3, failed: petrified}},
    // Synthetic, in a 2014 book's manner: the ability's full name, two successes, acid on each failure.
    {name: "synthetic venom", text: "The victim makes a Constitution saving throw at the end of each of its turns. On each failed save, the"
      + " victim takes 2 (1d4) acid damage. After two successful saves, the venom ends.",
    expected: {repeatSave: "turnEnd", ability: "fortitude", successes: 2, damage: d(1, 4, "acid")}},
    {name: "Flesh to Stone's spell-long Petrified", text: "A Restrained target makes another Constitution saving throw at the end of each of its"
      + " turns. If it successfully saves against this spell three times, the spell ends. If it fails its saves three times, it is turned to"
      + " stone and has the Petrified condition for the duration.",
    expected: {repeatSave: "turnEnd", ability: "fortitude", successes: 3, failures: 3, failed: petrified, lasts: true}}],
  misses: [
    {name: "a plain repeat (Hold Person)", text: "At the end of each of its turns, the target repeats the save, ending the spell on itself on a success."},
    {name: "another save ending it at once (Sunburst)", text: "A creature Blinded by this spell makes another Constitution saving throw at the end"
      + " of each of its turns, ending the effect on itself on a success."},
    {name: "a count with no turn boundary", text: "After three successful saves, the poison ends."}]});
});

test("Prismatic Spray's Indigo repeats its Con save to three of a kind; its follow-up save is no Action of its own", () => {
  const indigo = ["Indigo", "The target has the &amp;Reference[Restrained] condition and makes a [[/save con]] saving throw at the end of"
    + " each of its turns. If it successfully saves three times, the condition ends. If it fails three times, it has the"
    + " &amp;Reference[Petrified] condition."];
  const table = rays(RAY_RESULTS.map(row => ((row[0] === "Indigo") ? indigo : row)));
  const followed = {...spray, system: {...spray.system, activities: {...spray.system.activities, b: activity("save", {_id: "actIndigo",
    name: "Indigo Save (Con)", save: {ability: "con", dc: {calculation: "spellcasting", formula: ""}}, damage: {onSave: "half", parts: []}})}}};
  const converted = convertItem(followed, {rollTables: {testRays00000001: table}});
  const actions = converted.items.filter(item => item.type === "action");
  assert.deepEqual(actions.map(item => item.name), ["Test Spray (Cast)"], "the follow-up save is the effect's own repeat now");
  const definition = actions[0].system.definition;
  valid(actions[0]);
  const restrained = definition.effects.find(effect => effect.conditionId === "restrained");
  assert.deepEqual([restrained.repeatSave, restrained.metadata.repeatSave], ["turnEnd",
    {ability: "fortitude", successes: 3, failures: 3, failed: [{id: "failed-1", type: "condition", conditionId: "petrified"}]}]);
  assert.equal(definition.effects.find(effect => effect.conditionId === "blinded").repeatSave, undefined, "Violet's is not counted");
  // A second row naming the Restrained with a count replaces that effect again, never Violet's Blinded after it.
  const twice = convertItem(followed, {rollTables: {testRays00000001: rays(RAY_RESULTS.map(row => ((row[0] === "Indigo")
    || (row[0] === "Red") ? [row[0], indigo[1]] : row)))}}).items.find(item => item.name === "Test Spray (Cast)").system.definition;
  assert.deepEqual(twice.effects.map(effect => effect.conditionId).filter(Boolean), ["restrained", "blinded"]);
  // A row reading no counted repeat leaves its follow-up save an Action, as before.
  const kept = convertItem(followed, {rollTables: {testRays00000001: rays(RAY_RESULTS.map(row => ((row[0] === "Indigo")
    ? ["Indigo", "The target has the &amp;Reference[Restrained] condition."] : row)))}});
  assert.equal(kept.items.filter(item => item.type === "action").length, 2);
});

/**
 * A synthetic gazer (dnd5e's shape, not a copy of any book): "Gaze Rays" rolls 1d4 among numbered save activities, listed
 * out of order; its Multiattack uses it three times and a Legendary Action uses it once.
 */
const gazeRay = (id, name, ability, extra={}) => activity("save", {_id: id, name, range: {value: "120", units: "ft", override: false},
  save: {ability: [ability], dc: {calculation: "", formula: "13"}}, damage: {onSave: "none", parts: []}, ...extra});
const gazeRays = (names={}) => ({_id: "testGazeRays0001", name: "Gaze Rays", type: "feat", system: {source: SRD, description: {value:
  "<p>The gazer randomly shoots one of the following rays at a target it can see within 120 feet of itself (roll 1d4; reroll if the "
  + "gazer has already used that ray during this turn):</p><p><strong>1: Fear Ray.</strong></p><p><em>Failure:</em> The target has the "
  + "Frightened condition until the end of its next turn.</p><p><strong>2: Hold Ray.</strong></p><p><em>Failure:</em> The target has the "
  + "Paralyzed condition and repeats the save at the end of each of its turns, ending the effect on itself on a success.</p>"
  + "<p><strong>3-4: Stone Ray.</strong></p><p><em>First Failure:</em> The target has the Restrained condition. <em>Second Failure:</em> "
  + "The target has the Petrified condition instead.</p>"},
activities: {
  b: gazeRay("actHold", names.hold ?? "2: Hold Ray", "con", {effects: [{_id: "hold", onSave: false}]}),
  a: gazeRay("actFear", names.fear ?? "1: Fear Ray", "wis", {effects: [{_id: "fear", onSave: false}]}),
  c: gazeRay("actStone", names.stone ?? "3-4: Stone Ray", "con", {effects: [{_id: "stoneFirst", onSave: false}, {_id: "stone", onSave: false}],
    target: {override: false, template: {type: "cube", size: "10", units: "ft"}, affects: {}}}),
  r: activity("utility", {_id: "actRoll", name: "Roll 1d4", range: {value: "120", units: "ft", override: false}})}},
effects: [{_id: "fear", name: "Frightened", statuses: ["frightened"]}, {_id: "hold", name: "Paralyzed", statuses: ["paralyzed"]},
  // dnd5e's data error: a "Restrained" option marked petrified.
  {_id: "stoneFirst", name: "Restrained", statuses: ["petrified"]}, {_id: "stone", name: "Petrified", statuses: ["petrified"]}]});
const gazer = (items, name="Test Gazer") => ({_id: "testGazer0000001", name, type: "npc", system: {source: SRD, details: {cr: 5},
  abilities: {con: {value: 14}}, attributes: {hp: {max: 90}, movement: {walk: "0", fly: "30"}}, traits: {size: "lg"},
  resources: {legact: {max: 3}}}, items});
const usesIt = (id, text, activation="action") => ({_id: id, name: (activation === "legendary") ? "Glower" : "Multiattack", type: "feat",
  system: {source: SRD, description: {value: `<p>${text}</p>`}, activities: {a: activity("utility", {activation: {type: activation, override: false}})}}});

test("numbered results of a roll: the roll's Action draws one, each option using that result's own Action; a Multiattack and a Legendary Action use it", () => {
  const {actor} = convertActor(gazer([gazeRays(), usesIt("multiattack00009", "The gazer uses Gaze Rays three times."),
    usesIt("glower0000000001", "The gazer uses Gaze Rays.", "legendary")]));
  const byName = name => actor.items.find(item => item.name === name);
  const rolled = byName("Gaze Rays");
  const [fear, hold, stone] = ["Gaze Rays (1: Fear Ray)", "Gaze Rays (2: Hold Ray)", "Gaze Rays (3-4: Stone Ray)"].map(byName);
  for ( const item of [rolled, fear, hold, stone] ) valid(item);
  const definition = rolled.system.definition;
  assert.deepEqual(definition.draw, {choiceId: "drawn", formula: "1d4", noRepeat: "turn"}, "a ray already used this turn is rolled again");
  assert.deepEqual(definition.configuration.at(-1).options, [
    {id: "fear-ray", label: "Fear Ray", range: [1, 1], useAction: fear.system.definition.id},
    {id: "hold-ray", label: "Hold Ray", range: [2, 2], useAction: hold.system.definition.id},
    {id: "stone-ray", label: "Stone Ray", range: [3, 4], useAction: stone.system.definition.id}], "in the order of their results");
  assert.deepEqual([definition.targeting, definition.range], [{type: "single", required: true, count: 1},
    {type: "ranged", normal: {value: 120, unit: "ft"}}]);
  assert.deepEqual(rolled.flags.wildpath.conversion.notes, []);
  // A premium book converted before Q25 keeps the old note until reconverted.
  assert.equal(noteReason("draw: a result already drawn this turn is rerolled by hand"), "draw: no repeat in a turn (by hand)");
  // Each result keeps its own Action and cost; one shot at a target loses its dnd5e template.
  assert.deepEqual([stone.system.definition.targeting, stone.system.definition.area, stone.system.definition.costs],
    [{type: "single", required: true, count: 1}, undefined, {allOf: [{capability: "action", amount: 1}]}]);
  // Each repeats a save only as its own paragraph says.
  assert.deepEqual([fear, hold].map(item => item.system.definition.effects.map(effect => effect.repeatSave ?? null)), [[null], ["turnEnd"]]);
  // An option named for one condition but marked another takes the one its name says; its second failure is by hand.
  assert.deepEqual(stone.system.definition.effects.map(effect => effect.conditionId), ["restrained", "petrified"]);
  // Drawn, a result runs on its own: what its paragraph says beyond its save, damage and condition ("First Failure ...")
  // is noted on it; one saying no more has no note.
  assert.deepEqual(stone.flags.wildpath.conversion.notes, ["save: a second failure's outcome is by hand",
    "draw: what else its result's text says is by hand"]);
  assert.equal(noteReason(stone.flags.wildpath.conversion.notes[1]), "draw: what else a drawn result says (by hand)");
  assert.deepEqual([fear, hold].map(item => item.flags.wildpath.conversion.notes), [[], []]);

  // "uses Gaze Rays three times" and "The gazer uses Gaze Rays.": pools that pay Gaze Rays only, not its results.
  const multiattack = byName("Multiattack");
  assert.deepEqual([multiattack.system.definition.restores, multiattack.system.ruleElements.at(-1).data.maximum,
    multiattack.flags.wildpath.conversion.notes], [[{resourceId: "multiattack-gaze-rays", amount: 3}], 3, []]);
  assert.deepEqual(byName("Glower").system.definition.restores, [{resourceId: "use-gaze-rays", amount: 1}]);
  assert.deepEqual(definition.costs.anyOf, [[{capability: "use-gaze-rays", amount: 1}], [{capability: "multiattack-gaze-rays", amount: 1}],
    [{capability: "action", amount: 1}]]);
  for ( const item of [fear, hold, stone] ) assert.deepEqual(item.system.definition.costs, {allOf: [{capability: "action", amount: 1}]});

  // Results that leave a total out (1, 2, 4 of a d4) stay as they were.
  const gap = convertItem(gazeRays({stone: "4: Stone Ray"}), {creature: {name: "Test Gazer"}});
  const roll = gap.items.find(item => item.name === "Gaze Rays (Roll 1d4)");
  assert.deepEqual([roll.system.definition.draw, roll.flags.wildpath.conversion.notes[0].startsWith("not automated (utility)")], [undefined, true]);
  assert.equal(gap.items.find(item => item.name === "Gaze Rays (4: Stone Ray)").system.definition.targeting.type, "area");

  // "The skull uses Fire Ray twice.": a Multiattack making no attacks fills a pool of two its attack is paid from.
  const fireRay = {_id: "fireray000000001", name: "Fire Ray", type: "weapon", system: {source: SRD, properties: [],
    range: {value: 30, units: "ft"}, damage: {base: {number: 3, denomination: 6, types: ["fire"]}},
    activities: {a: activity("attack", {attack: {ability: "int", bonus: "", type: {value: "ranged", classification: "spell"}},
      damage: {includeBase: true, parts: []}})}}};
  const skull = convertActor(gazer([fireRay, usesIt("multiattack00010", "The skull uses Fire Ray twice.")], "Test Skull")).actor;
  assert.deepEqual(skull.items.find(item => item.name === "Multiattack").system.definition.restores, [{resourceId: "multiattack-fire-ray", amount: 2}]);
  assert.deepEqual(skull.items.find(item => item.name === "Fire Ray").system.definition.costs.anyOf[0], [{capability: "multiattack-fire-ray", amount: 1}]);
});

// Synthetic drawn results in our own words, in the shape of a 2024 stat block's numbered rays (no book's text).
const STAGED = "<p><em>First Failure:</em> The target has the &amp;Reference[Restrained apply=false] condition and repeats the save at the end"
  + " of its next turn if it is still Restrained, ending the effect on itself on a success.</p><p><em>Second Failure:</em> The target has the"
  + " &amp;Reference[Petrified apply=false] condition instead of the Restrained condition.</p>";
const LULLED = "<p><em>Failure:</em> 9 (2d8) Psychic damage, and the target has the &amp;Reference[Charmed apply=false] condition for 1 hour"
  + " or until it takes damage.</p><p><em>Success:</em> Half damage only.</p>";
const untag = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("drawn-result clauses: two stages are a counted repeat, an ending on damage is endsWhen, a duration's unit is read, and none leaves the draw note", () => {
  assertReads(stagedFailure, {reads: [{name: "two stages", text: untag(STAGED), expected: {condition: "restrained", repeatSave: "turnEnd",
    failures: 1, failed: [{id: "failed-1", type: "condition", conditionId: "petrified"}]}}],
  misses: [{name: "a second failure not replacing the first", text: untag(STAGED.replace(" instead of the Restrained condition", ""))},
    {name: "no repeat between them", text: "First Failure: The target has the Restrained condition. Second Failure: The target has the"
      + " Petrified condition instead of the Restrained condition."}]});
  assertReads(endsOnDamageOf, {none: null, reads: [{name: "a while or damage", text: untag(LULLED), expected: {conditions: ["charmed"], names: []}},
    {name: "its while as dnd5e's lookups", text: "the target has the Charmed condition for [[lookup @duration.value activity=x]]"
      + " [[lookup @duration.units activity=x]] or until it takes damage.", expected: {conditions: ["charmed"], names: []}},
    {name: "or shaken awake", text: "The target has the Unconscious condition for 1 hour, until it takes damage, or until"
      + " a creature within 5 feet of it takes an action to wake it.", expected: {conditions: ["unconscious"], names: [], shaken: true}},
    {name: "any damage, in the plural (Abjure Foes)", text: "Each target must succeed on a Wisdom saving throw or have the Frightened condition for 1 minute"
      + " or until it takes any damage.", expected: {conditions: ["frightened"], names: []}},
    {name: "another way out beside damage (Horror Nimbus)", text: "the target has the Frightened condition for 1 minute, until it takes damage, or until it"
      + " ends its turn out of line of sight.", expected: {conditions: ["frightened"], names: [], others: ["it ends its turn out of line of sight"]}},
    {name: "waking up (Eyebite)", text: "It wakes up if it takes any damage or if another creature takes an action to shake it awake.",
      expected: {conditions: ["unconscious"], names: [], shaken: true}},
    {name: "a condition ending early (Essence of Ether)", text: "While Poisoned, the target also has the Unconscious condition, which ends early if the"
      + " target takes damage or a creature within 5 feet of it takes an action to wake it.",
    expected: {conditions: ["unconscious"], names: [], shaken: true}},
    {name: "the whole spell (Hypnotic Pattern)", text: "The spell ends for an affected creature if it takes any damage or if someone else uses an action to"
      + " shake the creature out of its stupor.", expected: {all: true, shaken: true}},
    {name: "the whole spell, its other cause between (Modify Memory)", text: "If it takes any damage or is targeted by another spell, this spell ends, and no"
      + " memories are modified.", expected: {all: true, others: ["is targeted by another spell"]}},
    {name: "one named effect (Calm Emotions)", text: "This indifference ends if the target takes damage or witnesses its allies taking damage.",
      expected: {conditions: [], names: ["indifference"], others: ["witnesses its allies taking damage"]}},
    {name: "a charm its caster's side breaks (Charm Person)", text: "the target has the Charmed condition until the spell ends or until you or your allies"
      + " damage it.", expected: {conditions: ["charmed"], names: [], allies: true}},
    {name: "the same as a sentence (Animal Friendship)", text: "If you or one of your allies deals damage to the target, the spells ends.",
      expected: {all: true, allies: true}}],
    misses: [{name: "no damage ending", text: "the target has the Charmed condition for 1 hour."},
      {name: "a steed's damage (Phantom Steed)", text: "The spell ends early if the steed takes any damage."},
      {name: "a repeated save on damage (the Dominate spells)", text: "Whenever the target takes damage, it repeats the save, ending the spell on itself on a success."},
      {name: "an illusion's damage (Project Image)", text: "If the illusion takes any damage, it disappears, and the spell ends."}]});

  const ray = (id, name, ability, extra={}) => activity("save", {_id: id, name, range: {value: "120", units: "ft", override: false},
    save: {ability: [ability], dc: {calculation: "", formula: "12"}}, damage: {onSave: "none", parts: []}, ...extra});
  const halfDamage = type => ({onSave: "half", parts: [{number: 2, denomination: 8, bonus: "", types: [type]}]});
  const glare = ({staged=STAGED, lulled=LULLED}={}) => ({_id: "testGlareRays001", name: "Glare Rays", type: "feat", system: {source: SRD,
    description: {value: "<p>The glarer randomly shoots one of the following rays at a target it can see within 120 feet of itself (roll"
    + ` 1d4):</p><p><strong>1: Lull Ray.</strong></p><p><em>Wisdom Saving Throw:</em> DC 12.</p>${lulled}`
    + "<p><strong>2: Hold Ray.</strong></p><p><em>Constitution Saving Throw:</em> DC 12.</p><p><em>Failure:</em> The target has the"
    + " &amp;Reference[Paralyzed apply=false] condition and repeats the save at the end of each of its turns, ending the effect on itself on a"
    + " success. After 1 minute, it succeeds automatically.</p>"
    + `<p><strong>3: Stone Ray.</strong></p><p><em>Constitution Saving Throw:</em> DC 12.</p>${staged}`
    + "<p><strong>4: Sap Ray.</strong></p><p><em>Constitution Saving Throw:</em> DC 12.</p><p><em>Failure:</em> 9 (2d8) Poison damage, and"
    + " the target has the &amp;Reference[Poisoned apply=false] condition until the end of its next turn. While Poisoned, the target can't"
    + " regain Hit Points.</p><p><em>Success:</em> Half damage only.</p>"},
  activities: {
    a: ray("actLull", "1: Lull Ray", "wis", {damage: halfDamage("psychic"), effects: [{_id: "lull", onSave: false}]}),
    b: ray("actHold", "2: Hold Ray", "con", {effects: [{_id: "hold", onSave: false}]}),
    c: ray("actStone", "3: Stone Ray", "con", {effects: [{_id: "stoneFirst", onSave: false}, {_id: "stone", onSave: false}]}),
    d: ray("actSap", "4: Sap Ray", "con", {damage: halfDamage("poison"), effects: [{_id: "sap", onSave: false}]}),
    r: activity("utility", {_id: "actRoll", name: "Roll 1d4", range: {value: "120", units: "ft", override: false}})}},
  effects: [{_id: "lull", name: "Charmed", statuses: ["charmed"]},
    {_id: "hold", name: "Paralyzed", statuses: ["paralyzed"], duration: {value: 1, units: "minutes"}},
    // dnd5e's 1-turn stages, which would end the first before its repeat.
    ...[["stoneFirst", "Restrained"], ["stone", "Petrified"]].map(([_id, name]) => ({_id, name, statuses: [name.toLowerCase()],
      duration: {value: 1, units: "turns", expiry: "turnStart"}})),
    {_id: "sap", name: "Poisoned", statuses: ["poisoned"]}]});
  const rays = text => {
    const {actor} = convertActor(gazer([glare(text)], "Test Glarer"));
    return ["1: Lull Ray", "2: Hold Ray", "3: Stone Ray", "4: Sap Ray"].map(name => actor.items.find(item => item.name === `Glare Rays (${name})`));
  };
  const [lull, hold, stone, sap] = rays();
  for ( const item of [lull, hold, stone, sap] ) valid(item);
  // None says more than its Action reads, so none carries the draw's by-hand note.
  assert.deepEqual([lull, hold, stone, sap].map(item => item.flags.wildpath.conversion.notes), [[], [], [], []]);
  // "for 1 hour" its untimed dnd5e effect leaves out is read onto the row beside the ending on damage.
  assert.deepEqual(lull.system.definition.effects.map(effect => [effect.conditionId, effect.metadata?.endsWhen, effect.duration]),
    [["charmed", ["damaged"], {value: 1, units: "hours"}]]);
  // "After 1 minute, it succeeds automatically": its effect's own minute.
  assert.deepEqual(hold.system.definition.effects.map(effect => [effect.repeatSave, effect.duration?.value, effect.duration?.units]),
    [["turnEnd", 1, "minutes"]]);
  // Its effect untimed, that sentence is its minute; a Lull worded with dnd5e's lookups lasts its activity's while.
  const lookedUp = LULLED.replace("for 1 hour", "for [[lookup @duration.value activity=actLull]] [[lookup @duration.units activity=actLull]]");
  const timedGlare = glare({lulled: lookedUp});
  timedGlare.system.activities.a.duration = {value: "8", units: "hour"};
  timedGlare.effects.find(effect => effect._id === "hold").duration = {};
  const {actor: timed} = convertActor(gazer([timedGlare], "Test Glarer"));
  const [timedLull, timedHold] = ["1: Lull Ray", "2: Hold Ray"].map(name => timed.items.find(item => item.name === `Glare Rays (${name})`));
  assert.deepEqual(timedHold.system.definition.effects.map(effect => effect.duration), [{value: 1, units: "minutes"}]);
  assert.deepEqual(timedLull.system.definition.effects.map(effect => [effect.metadata?.endsWhen, effect.duration]),
    [[["damaged"], {value: 8, units: "hours"}]]);
  assert.deepEqual([timedLull, timedHold].map(item => item.flags.wildpath.conversion.notes), [[], []]);
  // "While Poisoned, the target can't regain Hit Points": the cap beside its Poisoned.
  assert.deepEqual(sap.system.definition.effects.map(effect => effect.conditionId ?? effect.slug), ["poisoned", "no-healing-while-poisoned"]);
  // The Restrained repeats once at its turn's end: a success ends it, a failure gives Petrified instead (the counted repeat
  // Prismatic Spray's Indigo already runs, its failures 1), with no option between them and no 1-turn duration.
  const definition = stone.system.definition;
  assert.deepEqual(definition.effects, [{id: "effect-1", type: "condition", conditionId: "restrained", saveOutcomePolicy: "failure",
    repeatSave: "turnEnd", metadata: {repeatSave: {failures: 1, failed: [{id: "failed-1", type: "condition", conditionId: "petrified"}]}}}]);
  assert.equal(definition.configuration, undefined);
  // Its wording otherwise (no repeat between the stages): both rows stay its user's option, the second failure and the draw by hand.
  const [, , unread] = rays({staged: STAGED.replace(" and repeats the save at the end of its next turn if it is still Restrained, ending the"
    + " effect on itself on a success", "")});
  assert.deepEqual(unread.system.definition.effects.map(effect => effect.conditionId), ["restrained", "petrified"]);
  assert.deepEqual(unread.flags.wildpath.conversion.notes, ["save: a second failure's outcome is by hand",
    "draw: what else its result's text says is by hand"]);
  // A creature waking it is the common Free, no check; the draw's note stays, since a draw's own reader does not know the wording.
  const [woken] = rays({lulled: LULLED.replace(" for 1 hour or until it takes damage.", " for 1 hour, until it takes damage, or until a"
    + " creature takes an action to wake it.")});
  assert.deepEqual(woken.system.definition.effects[0].metadata, {endsWhen: ["damaged"], escapeDC: "none", escapeByOthers: "only"});
  assert.deepEqual(woken.flags.wildpath.conversion.notes, ["draw: what else its result's text says is by hand"]);
});

test("a reaction cancelling a spell as it is cast (Ioun Stone of Absorption, Rod of Absorption, Staff of the Magi) is a counter with no save, paid by its level", () => {
  const castLevel = {type: "context", path: "event.data.castLevel"};
  const reacts = (data={}) => activity("utility", {activation: {type: "reaction", override: false}, ...data});
  const levels = value => ({scaling: {allowed: true, max: "9"}, targets: [{type: "itemUses", value, target: "", scaling: {mode: "amount"}}]});
  const gear = (name, text, activities, uses={max: "20", recovery: []}) => ({_id: `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16),
    name, type: "equipment", effects: [], system: {source: SRD, uses, description: {value: text}, activities}});
  const actions = document => convertItem(document).items.filter(item => item.type === "action");
  const trigger = item => item.system.ruleElements.find(rule => rule.type === "Trigger")?.data;

  // Its cap, sight and waste from the paragraph that cancels: never another paragraph's cap (a generic stone's).
  const stoneDoc = gear("Test Stone", "<p>You can take a Reaction to cancel a spell of level 4 or lower cast by a creature you can see. A canceled spell"
    + " has no effect, and any resources used to cast it are wasted.</p><p>A greater one cancels a spell of level 8 or lower.</p>",
  {a: reacts({consumption: levels("1")})});
  const [stone] = actions(stoneDoc);
  assert.deepEqual(trigger(stone), {kind: "reaction", event: "action.declared", match: {phase: "interrupt", tagsAll: ["spell"], notSourceTokenId: "{self}"},
    triggerPredicate: {all: [{equals: {path: "toSource.{self}.sees", value: true}}, {equals: {path: "toSource.{self}.hostile", value: true}},
      {atMost: {path: "event.data.castLevel", value: 4}}]}});
  assert.deepEqual([stone.system.definition.counters, stone.system.definition.wastes, stone.system.definition.save], [true, true, undefined]);
  assert.deepEqual(stone.system.definition.costs.allOf, [{capability: "reaction", amount: 1}, {capability: "test-stone", amount: 1, amountExpression: castLevel}]);
  assert.deepEqual(stone.flags.wildpath.conversion.notes, []);
  valid(stone);

  // "targeting only you and doesn't create an area of effect": aimed at it alone; its energy stored in a pool of its own.
  const rodDoc = gear("Test Rod", "<p>You can take a Reaction to absorb a spell that is targeting only you and doesn't create an area of effect. The"
    + " absorbed spell's effect is canceled, and the spell's energy—not the spell itself—is stored in the rod. Any resources used to cast it"
    + " are wasted.</p><p>You can convert energy stored in it into spell slots.</p>", {
    a: activity("utility", {name: "Restore Slots", activation: {type: "", override: false}, consumption: {scaling: {allowed: true, max: "5"},
      targets: [{type: "spellSlots", value: "-1", target: "1", scaling: {mode: "level"}}]}}),
    b: reacts({name: "Absorb Spell", consumption: levels("1")})}, {max: "50", recovery: []});
  const rod = actions(rodDoc);
  const absorb = rod.find(item => item.name.endsWith("(Absorb Spell)"));
  assert.deepEqual(trigger(absorb).match.targetTokenId, "{self}");
  assert.deepEqual(trigger(absorb).triggerPredicate.all.slice(1), [{atMost: {path: "event.data.targetCount", value: 1}},
    {equals: {path: "event.data.area", value: false}}], "one creature, each once, and no area");
  assert.deepEqual(absorb.system.definition.restores, [{resourceId: "test-rod-energy", amount: 1, amountExpression: castLevel}]);
  const energy = absorb.system.ruleElements.find(rule => rule.data?.resourceId === "test-rod-energy").data;
  assert.deepEqual([energy.current, energy.maximum, energy.recovery], [0, {type: "constant", value: 50}, "none"], "Q83: empty when found");
  const restore = rod.find(item => item.name.endsWith("(Restore Slots)")).system.definition;
  assert.deepEqual(restore.costs.allOf, [], "no Action of its own, but each level costs that much energy");
  const slot = (level, energyLeft, slots) => resolveActionConfiguration({definition: restore, actorSystem: {resources: {},
    pools: [{id: "test-rod-energy", value: energyLeft, max: 50}, ...(slots ? [{id: `spell-slot.${level}`, value: slots[0], max: slots[1]}] : [])]},
  choices: {"slot-level": `level-${level}`}});
  const three = slot(3, 5, [0, 2]);
  assert.equal(three.ok, true, JSON.stringify(three.errors));
  assert.deepEqual([three.configuration.effectiveDefinition.costs.allOf.map(cost => [cost.capability, cost.amount]),
    three.configuration.effectiveDefinition.restores], [[["test-rod-energy", 3]], [{resourceId: "spell-slot.3", amount: 1}]]);
  assert.equal(slot(3, 5, null).ok, false, "Q81: no level-3 slots, refused before any energy is spent");
  assert.equal(slot(3, 5, [2, 2]).ok, false, "a full level is refused");
  assert.deepEqual(convertItem(rodDoc).notes, [], "neither its utility nor its passive Restore Slots is left noted");
  assert.equal(convertItem(rodDoc).items.find(item => item.type === "gear")._id, rodDoc._id, "its gear keeps its id beside the new Action");

  // "gaining a number of charges equal to the absorbed spell's level": its own pool filled by it; its explosion by hand.
  const staff = actions(gear("Test Staff", "<p>Spell Absorption. You can take a Reaction when another creature casts a spell that targets only you."
    + " If you do, the staff absorbs the magic of the spell, canceling its effect and gaining a number of charges equal to the absorbed spell's"
    + " level. If that brings it above 50 charges, the staff explodes.</p>",
  {a: reacts({name: "Spell Absorption", consumption: levels("-1")})}, {max: "50", recovery: []}))[0];
  assert.deepEqual([staff.system.definition.restores, staff.system.definition.wastes, staff.system.definition.costs.allOf],
    [[{resourceId: "test-staff", amount: 1, amountExpression: castLevel}], true, [{capability: "reaction", amount: 1}]],
    "the absorbed spell was cast: its slot is spent, though its text never says wasted");
  assert.deepEqual(staff.flags.wildpath.conversion.notes, ["reaction: an explosion past its most charges is by hand"]);

  // Two answering activities: each reads its own paragraph's cap, never the first one's.
  const pair = actions(gear("Test Pair", "<p>Lesser. You can take a Reaction to cancel a spell of level 4 or lower.</p>"
    + "<p>Greater. You can take a Reaction to cancel a spell of level 8 or lower.</p>",
  {a: reacts({name: "Lesser", consumption: levels("1")}), b: reacts({name: "Greater", consumption: levels("1")})}));
  assert.deepEqual(pair.map(item => [item.name.match(/\((\w+)\)$/u)?.[1], trigger(item).triggerPredicate.all.at(-1).atMost.value]),
    [["Lesser", 4], ["Greater", 8]]);

  // Not a reaction that turns a spell back, nor one cancelling something other than a spell.
  for ( const text of ["<p>You can take a Reaction to deflect the spell back at the spell's caster.</p>",
    "<p>You can take a Reaction to cancel the effect of a trap.</p>"] ) {
    const [other] = actions(gear("Test Ring", text, {a: reacts()}));
    assert.equal(trigger(other), undefined, text);
    assert.equal(other.system.definition.counters, undefined, text);
  }
});

test("Antimagic Field is a 10-foot emanation its caster is in, not dispellable, holding Antimagic and Winked Out (wave D AM1)", () => {
  const field = (identifier, name="Test Field") => ({_id: "testAntimagic001", name, type: "spell", effects: [], system: {source: SRD, identifier,
    level: 8, school: "abj", preparation: {mode: "prepared"}, properties: ["vocal", "somatic", "material", "concentration"],
    activation: {type: "action"}, range: {units: "self"}, duration: {value: "1", units: "hour"},
    target: {template: {type: "radius", size: "10", units: "ft"}, affects: {type: "any"}},
    activities: {a: activity("utility", {name: "", duration: {units: "inst"}, target: {template: {}, affects: {}, prompt: true, override: false}})}}});
  const [item] = convertItem(field("antimagic-field")).items;
  const definition = item.system.definition;
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  assert.deepEqual([definition.range, definition.targeting, definition.area.shape, definition.area.size],
    [{type: "self"}, {type: "area"}, "emanation", {value: 10, unit: "ft"}]);
  const {triggers, ...persistence} = definition.area.persistence;
  assert.deepEqual(persistence, {duration: {unit: "round", value: 600}, concentration: true, includesAnchor: true, dispellable: false},
    "1 hour of concentration; its caster inside it (Q138 (a)); Dispel Magic has no effect on it");
  assert.equal(definition.concentration, undefined, "the area holds the concentration");
  assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.action.id, trigger.action.tags]), [
    [["area.entered"], "action:srd-test-field:lasting", ["school:abjuration", "spell:antimagic-field"]],
    [["area.entered"], "action:srd-test-field:lasting-summons", ["school:abjuration", "spell:antimagic-field"]]],
    "its triggers carry the spell's identity but not `spell` or `magical`: another field neither bars nor silences them");
  const [antimagic, winked] = triggers.map(trigger => trigger.action.effects[0]);
  assert.deepEqual([antimagic, winked].map(effect => [effect.name, effect.slug, effect.metadata, effect.saveOutcomePolicy]),
    [["Antimagic", "antimagic", {endsWhen: "leavesArea"}, undefined], ["Winked Out", "winked-out", {endsWhen: "leavesArea"}, undefined]],
    "both held while in it whatever happens (heldOnly)");
  assert.deepEqual(antimagic.ruleElements.map(rule => rule.type), ["Forbid", "Unaffected", "Suppress"]);
  assert.deepEqual(winked.ruleElements.map(rule => [rule.type, rule.data]), [["Unaffected", {actions: {}}], ["Forbid", {actions: {}}],
    ["ResourceCap", {resources: ["movement"], maximum: 0}]]);
  assert.equal(triggers[0].action.targeting, undefined, "Antimagic on everyone in it");
  assert.deepEqual(triggers[1].action.targeting, {eligible: {atLeast: {path: "summon.castLevel", value: 0}}}, "Winked Out on an ongoing spell's summon");
  assert.equal(item.flags.wildpath.conversion.notes.length, 1);
  assert.match(item.flags.wildpath.conversion.notes[0], /^Antimagic Field: .* are by hand$/u, "the utility and concentration notes are gone");
  // What the field's parts miss is named for the GM: an untagged feature's Magic action, a creature appearing in it, auras.
  for ( const gap of ["feature's Magic action", "teleporting into it", "appears in it", "an aura's rules crossing its edge", "transformations"] ) {
    assert.ok(item.flags.wildpath.conversion.notes[0].includes(gap), gap);
  }
  // Its row is keyed on the spell, not on its shape: another self-centred utility spell stays a manual Action.
  const other = convertItem(field("test-field")).items[0];
  assert.equal(other.system.definition.area, undefined);
  assert.match(other.flags.wildpath.conversion.notes[0], /^not automated \(utility\b/u);
  // The SRD document, as reconverted.
  const srd = srdItem("antimagic-field-phbsplAntimagicF");
  assert.deepEqual(validateActionDefinition(srd.system.definition).errors, []);
  assert.deepEqual([srd.system.definition.area.persistence.includesAnchor, srd.system.definition.area.persistence.dispellable,
    srd.system.definition.area.persistence.triggers.length], [true, false, 2]);
  assert.equal(srd.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false);
});

test("Simulacrum copies a touched Beast or Humanoid, and a spell lasting until dispelled has a dispellable summon (wave D SI1)", () => {
  const simulacrum = identifier => ({_id: "testSimulacrum01", name: "Test Copy", type: "spell", effects: [], system: {source: SRD, identifier,
    level: 7, school: "ill", preparation: {mode: "prepared"}, properties: ["vocal", "somatic", "material"],
    activation: {type: "hour", value: 12}, range: {units: "touch"}, duration: {value: "", units: "disp"},
    target: {affects: {type: "creature", count: "1"}, template: {}},
    activities: {a: activity("utility", {name: "Create Simulacrum", duration: {units: "inst", override: false}})}}});
  const [item] = convertItem(simulacrum("simulacrum")).items;
  const definition = item.system.definition;
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  assert.deepEqual([definition.range, definition.targeting], [{type: "touch", distance: {value: 5, unit: "ft"}},
    {type: "single", required: true, count: 1, eligible: {oneOf: {path: "actor.system.details.type", values: ["beast", "humanoid"]}}}]);
  const {rules, ...summon} = definition.summon;
  assert.deepEqual(summon, {copyTarget: {pools: {"spell-slot": "full", "heroic-inspiration": "empty"}}, limit: 1, initiative: "own",
    leavesAtDeath: true, system: {details: {type: "construct"}, dyingMode: "dies"}, dispellable: true},
    "full slots, no Heroic Inspiration (Q137 (b)); its own Initiative though it acts on its caster's turn (Q32); gone at 0 Hit Points, on a recast and when dispelled");
  assert.deepEqual(rules.map(rule => [rule.type, rule.data]), [
    ["Modifier", {domains: ["resources.health.max.multiplier"], modifierType: "untyped", value: 0.5}],
    ["Forbid", {actions: {tagsAny: ["spell:simulacrum", "rest", "level-up", "restore:spell-slot"]}}],
    ["ResourceCap", {resources: ["healing"], maximum: 0}]], "half Hit Points; no recast, rest, level or slot back (Q92 (h)); no healing");
  assert.equal(item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false);
  assert.ok(item.flags.wildpath.conversion.notes.some(note => /^Simulacrum: its repair .* is by hand$/u.test(note)));
  // Its row is keyed on the spell: another utility spell lasting until dispelled stays a manual Action, with no summon.
  const other = convertItem(simulacrum("test-copy")).items[0];
  assert.equal(other.system.definition.summon, undefined);
  assert.match(other.flags.wildpath.conversion.notes[0], /^not automated \(utility\b/u);

  // The `disp` reader: any spell's summon lasting until dispelled, not a timed one, nor an activity whose own duration is
  // instantaneous (Secret Chest's recalled chest), nor a magic item's.
  const creatures = {flame00000000001: "Compendium.wildpath.srd-creatures.Actor.flame00000000001"};
  const summoning = ({type="spell", duration={value: "", units: "disp"}, own={override: false}}={}) => convertItem({_id: "testFlame0000001",
    name: "Test Flame", type, system: {source: SRD, ...((type === "spell") ? {level: 2, preparation: {mode: "prepared"}} : {type: {value: "wondrous"}}),
      activation: {type: "action"}, range: {units: "touch"}, duration, activities: {a: activity("summon", {profiles: [{_id: "p1",
        uuid: "Compendium.dnd5e.actors24.Actor.flame00000000001", count: "", level: {min: null, max: null}}], bonuses: {}, summon: {mode: ""},
        duration: {units: "inst", ...own}})}}}, {creatures}).items.find(entry => entry.system.definition?.summon)?.system.definition.summon;
  assert.equal(summoning().dispellable, true);
  assert.equal(summoning({duration: {value: "1", units: "hour"}}).dispellable, undefined, "a timed one is lasting already");
  assert.equal(summoning({own: {override: true}}).dispellable, undefined);
  assert.equal(summoning({type: "equipment"}).dispellable, undefined);

  // The SRD documents, as reconverted.
  const read = name => srdItem(name).system.definition;
  assert.deepEqual(validateActionDefinition(read("simulacrum-phbsplSimulacrum")).errors, []);
  assert.deepEqual(["simulacrum-phbsplSimulacrum", "continual-flame-phbsplContinualF", "programmed-illusion-phbsplProgrammed",
    "secret-chest-recall-chest-1q6to4q1bfrook00"].map(name => read(name).summon.dispellable), [true, true, true, undefined]);
  assert.equal(read("simulacrum-phbsplSimulacrum").summon.leavesAtDeath, true);
});

test("Magic Jar is converted from the possession parts, a possession is tagged and a ward says so (wave D MJ1)", () => {
  const jar = identifier => convertItem({_id: "testMagicJar0001", name: "Test Jar", type: "spell", effects: [{_id: "catatonic", name: "Catatonic",
    statuses: ["silenced"]}], system: {source: SRD, identifier, level: 6, school: "nec", preparation: {mode: "prepared"},
    properties: ["vocal", "somatic", "material"], activation: {type: "minute", value: 1}, range: {units: "self"}, duration: {value: "", units: "disp"},
    target: {affects: {}, template: {}}, activities: {
      a: activity("utility", {_id: "cast", name: "Cast and Transfer Soul", effects: [{_id: "catatonic"}]}),
      b: activity("save", {_id: "possess", name: "Possess Humanoid", sort: 1, range: {value: "100", units: "ft", override: true},
        target: {affects: {count: "1", type: "creature"}, template: {}, override: true},
        save: {ability: ["cha"], dc: {calculation: "spellcasting", formula: ""}}, damage: {parts: []}}),
      c: activity("utility", {_id: "return", name: "Return from Host", sort: 2})}}}).items;
  const byName = (items, name) => items.find(item => item.name.includes(name)).system.definition;
  const items = jar("magic-jar");
  const [cast, possess, back] = ["Cast", "Possess", "Return"].map(name => byName(items, name));
  for ( const definition of [cast, possess, back] ) assert.deepEqual(validateActionDefinition(definition).errors, []);

  // Cast: a gear Item as the container, bound one at a time, and the caster's soul in it.
  assert.deepEqual(cast.requires, {not: {hasCondition: "magic-jar-vessel"}}, "not again while its soul is in a container");
  assert.deepEqual(cast.configuration.at(-1).optionsFrom, {type: "gear", kinds: ["other"]});
  // No `limit`: an older binding passing it would end as a real ending, its Trigger ending the new cast's state.
  assert.deepEqual([cast.enchant.choiceId, cast.enchant.key, cast.enchant.limit], ["vessel", "magic-jar", undefined]);
  assert.deepEqual(cast.enchant.effects[0].ruleElements[0].data.action.ends, {statuses: ["magic-jar-vessel"]}, "the container lost ends the soul's state");
  const [soul] = cast.effects;
  assert.deepEqual([cast.effects.length, soul.type, soul.statuses], [1, "effect", ["magic-jar-vessel"]], "no Silenced (Possess has a Verbal component)");
  // In the container: no movement or Reaction and no Action but Magic Jar's; in a host none of that.
  const owners = [{ruleElements: soul.ruleElements}];
  const jarred = {conditions: ["magic-jar-vessel"]};
  const hosted = {conditions: ["magic-jar-vessel", "magic-jar-possessing"]};
  assert.deepEqual(resourceCapsFromRuleElements(owners, jarred), {movement: 0, reaction: 0});
  assert.deepEqual(resourceCapsFromRuleElements(owners, hosted), {});
  assert.ok(forbiddingRule(owners, {id: "action:fire-bolt", tags: ["spell", "spell:fire-bolt"]}, jarred), "another spell");
  assert.ok(forbiddingRule(owners, {id: "common:dash", tags: []}, jarred), "a common Action");
  assert.equal(forbiddingRule(owners, possess, jarred), null, "Possess Humanoid");
  assert.equal(forbiddingRule(owners, {id: "action:fire-bolt", tags: ["spell", "spell:fire-bolt"]}, hosted), null, "its own spells in a host");
  // Its Triggers: a Trigger's Action skips its own `requires` (an authority Action), so each is gated by its Trigger's predicate.
  const fired = (type, context, data={}) => automationTriggers({id: "caster", items: [], effects: []}, {type, data}, context,
    [{id: "soul", name: "Magic Jar", system: {ruleElements: soul.ruleElements}}]).map(entry => entry.id.split(":").at(-1));
  // Every ending of the spell ends its container's binding too, so a container kept after it is none.
  assert.deepEqual(fired("effect.ended", {conditions: [], form: {distance: null}}), ["magic-jar.container-released"],
    "in the container: the soul just goes home");
  assert.deepEqual(fired("effect.ended", {conditions: ["magic-jar-possessing"], form: {distance: 60}}),
    ["magic-jar.soul-returns", "magic-jar.container-released"]);
  assert.deepEqual(fired("effect.ended", {conditions: ["magic-jar-possessing"], form: {distance: null}}),
    ["magic-jar.soul-returns", "magic-jar.container-released"], "unmeasured is not far");
  assert.deepEqual(fired("effect.ended", {conditions: ["magic-jar-possessing"], form: {distance: 105}}),
    ["magic-jar.soul-returns", "magic-jar.body-too-far", "magic-jar.container-released"], "past 100 feet of its body: back, then Dead");
  assert.deepEqual(fired("form.dropped", {}, {formRef: "Actor.host", died: true, distance: 100}), ["magic-jar.host-died"]);
  assert.deepEqual(fired("form.dropped", {}, {formRef: "Actor.host", died: true}), ["magic-jar.host-died"]);
  assert.deepEqual(fired("form.dropped", {}, {formRef: "Actor.host", died: true, distance: 110}), ["magic-jar.host-died-far"]);
  // A host that fell Unconscious (it makes death saves) did not die: the soul is back in the container, nothing more.
  assert.deepEqual(fired("form.dropped", {}, {formRef: "Actor.host", died: false, distance: 30}), [], "an Unconscious host");
  assert.deepEqual(fired("form.dropped", {}, {formRef: "Actor.host", died: false, distance: 110}), [], "an Unconscious host far away");
  const rule = id => soul.ruleElements.find(entry => entry.id === id).data.action;
  assert.deepEqual(rule("magic-jar.container-released").ends, {enchantments: ["magic-jar"]});
  assert.deepEqual(rule("magic-jar.soul-returns").transform, {revert: true});
  assert.deepEqual([rule("magic-jar.host-died").save.ability, rule("magic-jar.host-died").effects],
    ["presence", [{id: "effect-1", type: "condition", conditionId: "dead", saveOutcomePolicy: "failure"}]], "its own spellcasting DC, Dead on a failure");
  assert.deepEqual(rule("magic-jar.host-died-far").effects, [{id: "effect-1", type: "condition", conditionId: "dead"}]);

  // Possess Humanoid: a seen Humanoid's body, standing in its place, its soul Trapped; the caster's own statistics but those.
  assert.ok(possess.tags.includes("possession"));
  assert.deepEqual(possess.requires.all.slice(0, 2), [{hasCondition: "magic-jar-vessel"}, {not: {hasCondition: "magic-jar-possessing"}}]);
  assert.deepEqual(possess.targeting.eligible.all[1], {equals: {path: "actor.system.details.type", value: "humanoid"}});
  assert.deepEqual([possess.swap, possess.transform.formFrom, possess.transform.copies, possess.transform.hitPoints, possess.transform.inPlace,
    possess.transform.status, possess.transform.keepItemTypes.includes("gear")], [true, "target", [], "form", true, "magic-jar-possessing", false]);
  assert.deepEqual(possess.effects.map(effect => [effect.conditionId ?? effect.name, effect.saveOutcomePolicy]),
    [["trapped", "failure"], ["Magic Jar: resisted", "success"]]);
  // Return from Host: only in a host within 100 feet of the container.
  assert.deepEqual(back.transform, {revert: true});
  const returns = (conditions, distance) => evaluatePredicate(back.requires, {conditions, form: {distance}}).ok;
  assert.deepEqual([returns(["magic-jar-possessing"], 100), returns(["magic-jar-possessing"], 105), returns(["magic-jar-possessing"], null),
    returns([], 0)], [true, false, true, false]);
  assert.equal(items.find(item => item.name.includes("Return")).flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false);
  assert.ok(items.flatMap(item => item.flags.wildpath.conversion.notes).some(note => note.includes("returning from the container to your body")),
    "the spell's other way out of the container is in its note");
  // Its rows are keyed on the spell: another identifier keeps dnd5e's catatonic Silenced and a manual Return.
  const other = jar("test-jar");
  assert.deepEqual(byName(other, "Cast").effects.map(effect => effect.conditionId), ["silenced"], "dnd5e's silenced status is the Silenced condition");
  assert.equal(byName(other, "Return").transform, undefined);

  // The possession reader: a save whose failure possesses (2024 "Failure: ... is possessed", 2014 "or be possessed").
  const possession = (text, data={save: {ability: ["cha"], dc: {calculation: "", formula: "13"}}, damage: {parts: []}}) => convertItem({
    _id: "testPossession01", name: "Possession", type: "feat", effects: [], system: {source: SRD, description: {value: `<p>${text}</p>`},
      activities: {a: activity(data.save ? "save" : "utility", data)}}}).items[0].system.definition.tags ?? [];
  assert.ok(possession("Charisma Saving Throw: DC 13. Failure: The target is possessed by the ghost.").includes("possession"));
  assert.ok(possession("One Humanoid must succeed on a DC 13 Charisma saving throw or be possessed by the ghost.").includes("possession"));
  assert.equal(possession("Charisma Saving Throw: DC 13. Failure: The target has the Charmed condition. A possessed creature is calm.")
    .includes("possession"), false, "not another sentence's");
  assert.equal(possession("Failure: The target is possessed.", {}).includes("possession"), false, "no save");
  // The ward reader: an effect whose words say its creature "can't be possessed", given without a save.
  const ward = (description, save=null) => convertItem({_id: "testWard00000001", name: "Test Ward", type: "spell", effects: [{_id: "ward",
    name: "Warded", description, changes: []}], system: {source: SRD, level: 1, preparation: {mode: "prepared"}, activation: {type: "action"},
    range: {units: "touch"}, target: {affects: {count: "1", type: "creature"}, template: {}}, activities: {a: activity(save ? "save" : "utility",
      {effects: [{_id: "ward"}], ...(save ? {save, damage: {parts: []}} : {})})}}}).items[0].system.definition.effects?.[0]?.ruleElements ?? [];
  assert.deepEqual(ward("<p>The target also can’t be possessed by or gain the Charmed condition from them.</p>").at(-1),
    {schemaVersion: 1, id: "unpossessed", type: "Unaffected", data: {actions: {tagsAny: ["possession"]}}});
  assert.equal(ward("<p>If the target is already possessed, it has Advantage.</p>").some(entry => entry.type === "Unaffected"), false);
  assert.equal(ward("<p>The target can't be possessed.</p>", {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}})
    .some(entry => entry.type === "Unaffected"), false, "not what a failed save gives");

  // The SRD documents, as reconverted.
  const srd = name => srdItem(name).system.definition;
  for ( const name of ["magic-jar-cast-and-transfer-soul-phbsplMagicJar00", "magic-jar-possess-humanoid-1h80c37180kn4d00",
    "magic-jar-return-from-host-1hhzxs68t4eky000"] ) assert.deepEqual(validateActionDefinition(srd(name)).errors, []);
  assert.deepEqual(srd("magic-jar-possess-humanoid-1h80c37180kn4d00").effects.map(effect => effect.conditionId ?? effect.name),
    ["incapacitated", "Trapped Soul", "trapped", "Magic Jar: resisted"], "dnd5e's Incapacitated and still body, and Trapped");
  const ghost = packed("srd-creatures", "ghost-mmGhost000000000").items.find(item => item.name === "Possession").system.definition;
  assert.deepEqual(ghost.tags, ["possession", "creature:ghost"]);
  assert.deepEqual(ghost.targeting.eligible, {all: [{equals: {path: "seenBySource", value: true}},
    {equals: {path: "actor.system.details.type", value: "humanoid"}}]}, "one Humanoid it sees (dnd5e's \"Humanioid\")");
  for ( const name of ["protection-from-evil-and-good-phbEvilAndGoodPr", "staff-of-the-magi-protection-from-evil-and-good-7a0v9i1fj0ckk000"] ) {
    const protectedBy = [{ruleElements: srd(name).effects[0].ruleElements}];
    assert.ok(unaffectingRule(protectedBy, ghost), `${name}: a Ghost's Possession`);
    assert.ok(unaffectingRule(protectedBy, srd("magic-jar-possess-humanoid-1h80c37180kn4d00")), `${name}: Magic Jar's`);
    assert.equal(unaffectingRule(protectedBy, srd("magic-jar-return-from-host-1hhzxs68t4eky000")), null);
  }
});

test("A capturing object's passive save is a lasting emanation that traps, and its tally uses become Free or nothing (wave D MI1)", () => {
  const passive = {type: "special", value: null, override: false, condition: "Sees it"};
  const tally = (name, value) => activity("utility", {_id: `act${name}`, name, activation: {type: "", override: false},
    consumption: {targets: [{type: "itemUses", value, target: ""}]}});
  const object = (text, activities) => ({_id: "testCapture00001", name: "Test Idol", type: "equipment", effects: [], system: {source: SRD,
    identifier: "test-idol", type: {value: "wondrous"}, properties: ["mgc"], uses: {spent: 0, max: "12", recovery: []},
    description: {value: text}, activities}});
  const full = "<p>Any creature other than you that sees it while within 20 feet of the idol must succeed on a DC 14 Wisdom saving throw"
    + " or be trapped inside it. Constructs, Oozes, and Undead succeed on the save automatically.</p><p>You can take a Magic action to free"
    + " one creature trapped in the idol. The freed creature appears in the unoccupied space nearest to the idol.</p><p>If the idol is"
    + " destroyed, all creatures it contains are freed.</p>";
  const save = activity("save", {_id: "actSave", name: "", activation: passive, save: {ability: "wis", dc: {calculation: "", formula: "14"}}});
  const converted = convertItem(object(full, {a: save, b: tally("Add Prisoner", "1"), c: tally("Free Prisoner", "-1")}));
  const [gearItem, activate, free, ...rest] = converted.items;
  assert.deepEqual([gearItem.type, activate.name, free.name, rest.length], ["gear", "Test Idol (Activate)", "Test Idol (Free Prisoner)", 0],
    "the tally that adds a prisoner is no Action: the Trapped effects count them");
  for ( const item of [activate, free] ) {
    assert.deepEqual(validateActionDefinition(item.system.definition).errors, [], item.name);
    assert.deepEqual(item.system.definition.costs, {allOf: []}, `${item.name}: its GM's, used from its own Token as a trap is`);
    assert.deepEqual(item.system.ruleElements, [], `${item.name}: no 12-use pool`);
  }
  assert.equal(gearItem.flags.wildpath.grants, undefined, "carried, it brings no trapping aura around its carrier");
  const definition = activate.system.definition;
  const {triggers, ...persistence} = definition.area.persistence;
  assert.deepEqual([definition.range, definition.targeting, definition.area.shape, definition.area.size, persistence],
    [{type: "self"}, {type: "area"}, "emanation", {value: 20, unit: "ft"}, {duration: null, concentration: false, endsWhen: "sourceDies"}]);
  assert.deepEqual(definition.tags, ["magical"]);
  const [trigger] = triggers;
  assert.deepEqual(trigger.on, ["area.entered", "turn.started"]);
  assert.deepEqual([trigger.action.costs, trigger.action.save, trigger.action.targeting], [{allOf: []}, {ability: "wits", dc: {value: 14},
    rollOutcomes: [{type: "RollOutcome",
    data: {domains: ["save"], outcome: "automatic-success"}, predicate: {oneOf: {path: "save.saverType", values: ["construct", "ooze", "undead"]}}}]},
    {eligible: {all: [{equals: {path: "seesSource", value: true}},
      {not: {oneOf: {path: "actor.system.details.type", values: ["construct", "ooze", "undead"]}}}]}}]);
  assert.deepEqual(trigger.action.effects, [{id: "trapped", type: "condition", conditionId: "trapped", saveOutcomePolicy: "failure",
    metadata: {returns: "source", endsWhen: "sourceDies"}}]);
  assert.deepEqual([free.system.definition.range, free.system.definition.targeting, free.system.definition.effects, free.system.definition.restores],
    [{type: "special"}, {type: "single", required: true, count: 1, sourceCondition: "trapped"},
      [{id: "freed", type: "condition", conditionId: "trapped", levels: -1}], undefined], "Free reaches only its own prisoner and gives no use back");
  assert.deepEqual(converted.notes, ["capture: its Actions are its GM's, used from its own object Token (where its user must be to activate it, "
    + "and the action that costs, are by hand); deactivating it (delete its area), Advantage for a creature that knows its nature, sparing its "
    + "user, a thirteenth prisoner freeing one at random, and talking to a prisoner are by hand"], "no passive or utility note is left");

  // Only what its text says: no sight, no spared types, no landing beside it and nothing ending with it.
  const bare = convertItem(object("<p>Each creature within 10 feet of the idol must succeed on a DC 14 Wisdom saving throw or be trapped.</p>",
    {a: save})).items.find(item => item.type === "action").system.definition;
  assert.deepEqual([bare.area.size.value, bare.area.persistence.endsWhen, bare.area.persistence.triggers[0].action.targeting,
    bare.area.persistence.triggers[0].action.effects[0].metadata], [10, undefined, undefined, undefined]);

  // The qualifiers after its reach are read as a 2014 aura's are (aroundEligible); one not read leaves the sentence unread.
  const eligibleOf = text => convertItem(object(text, {a: save})).items.find(item => item.type === "action")?.system.definition.area
    ?.persistence.triggers[0].action.targeting?.eligible;
  assert.deepEqual(eligibleOf("<p>Each creature within 30 feet of the gem that can see it and that isn't an undead must succeed on a DC 14"
    + " Wisdom saving throw or be trapped.</p>"), {all: [{equals: {path: "seesSource", value: true}}, {not: {any: [
      {equals: {path: "actor.system.details.type", value: "undead"}}, {equals: {path: "actor.system.details.subtype", value: "undead"}}]}}]});
  for ( const text of ["<p>Each creature within 30 feet of the gem that is evil must succeed on a DC 14 Wisdom saving throw or be trapped.</p>",
    "<p>Any creature you choose within 30 feet of the gem must succeed on a DC 14 Wisdom saving throw or be trapped.</p>"] ) {
    assert.deepEqual(convertItem(object(text, {a: save})).notes, ['"save" is passive or triggered: not automated'], text);
  }

  // Not a capture: a save its user takes an action for (an Iron Flask's), or a passive save without the sentence, stays as it was.
  const active = convertItem(object(full, {a: activity("save", {name: "", save: {ability: "wis", dc: {formula: "14"}}})})).items
    .find(item => item.type === "action").system.definition;
  assert.equal(active.area, undefined);
  assert.deepEqual(convertItem(object("<p>A creature must succeed on a DC 14 Wisdom saving throw or be trapped.</p>", {a: save})).notes,
    ['"save" is passive or triggered: not automated']);

  // The SRD Mirror of Life Trapping, reconverted.
  const mirror = srdItem("mirror-of-life-trapping-activate-").system.definition;
  assert.deepEqual([mirror.costs, mirror.area.size.value, mirror.area.persistence.endsWhen], [{allOf: []}, 30, "sourceDies"]);
  assert.equal(srdItem("mirror-of-life-trapping-1bsx5q21rxcth800").flags.wildpath.grants, undefined);
  const sprung = mirror.area.persistence.triggers[0].action;
  assert.deepEqual([sprung.save, sprung.targeting.eligible, sprung.effects[0].metadata], [{ability: "presence", dc: {value: 15}},
    {all: [{equals: {path: "seesSource", value: true}}, {not: {oneOf: {path: "actor.system.details.type", values: ["construct"]}}}]},
    {returns: "source", endsWhen: "sourceDies"}]);
  assert.equal(srdItem("mirror-of-life-trapping-free-trapped-creature-").system.definition.targeting.sourceCondition, "trapped");
  assert.equal(packFiles("srd-items").some(file => file.startsWith("mirror-of-life-trapping-add-")), false);
});

test("a spell holding another of its caster's spells is read from its wording: a spells choice, a second slot and a stored cast (wave D CO1)", () => {
  const choose = "Choose a spell of level 3 or lower that you can cast, that has a casting time of an action, and that can target you.";
  const rest = " You cast that spell—called the held spell—as part of casting <em>Test Hold</em>, expending spell slots for both, but the held"
    + " spell doesn't come into effect. Instead, it takes effect when a certain trigger occurs.";
  const again = " If you cast this spell again, the effect of another <em>Test Hold</em> spell on you ends.";
  const hold = text => convertItem({_id: "testHoldSpell001", name: "Test Hold", type: "spell", img: "icons/svg/clockwork.svg", effects: [],
    system: {source: SRD, identifier: "test-hold", level: 4, school: "abj", preparation: {mode: "prepared"}, properties: ["vocal"],
      activation: {type: "minute", value: 10}, range: {units: "self"}, duration: {value: "10", units: "day"}, target: {affects: {type: "self"}, template: {}},
      description: {value: `<p>${text}</p>`}, activities: {a: activity("enchant", {name: "Create Hold", activation: {type: "action", override: false}})}}}).items[0];
  const item = hold(choose + rest + again);
  const definition = item.system.definition;
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  assert.deepEqual([definition.range, definition.targeting, definition.costs], [{type: "self"}, {type: "self"}, {allOf: []}]);
  assert.deepEqual(definition.configuration.map(choice => choice.id), ["spell-slot", "stored-spell", "stored-slot"],
    "its own slot first, so it is cast at its own level");
  const [, chosen, slot] = definition.configuration;
  assert.deepEqual(chosen.optionsFrom, {type: "spells", slotChoice: "stored-slot", actions: {all: [{atMost: {path: "spellLevel", value: 3}},
    {tagsAll: ["cost:action"]}, {any: [{equals: {path: "targeting.type", value: "self"}}, {all: [{oneOf: {path: "targeting.type",
      values: ["single", "multiple"]}}, {not: {equals: {path: "targeting.notSelf", value: true}}}]}]}]}});
  assert.deepEqual([slot.cost.anyOf.length, slot.cost.anyOf[0], slot.metadata, slot.levelByResourceId["spell-slot.1"]], [10, [], {freeCastLevel: 0}, 1],
    "a free option for a cantrip, then every slot");
  assert.deepEqual(definition.effects, [{id: "test-hold", type: "effect", name: "Test Hold", img: "icons/svg/clockwork.svg", slug: "test-hold",
    ruleElements: [], duration: {value: 10, units: "days"}, stack: "separate", replacesEarlier: true,
    storedCast: {action: "{{stored-spell}}", level: "{{stored-slot}}"}}]);
  assert.deepEqual(item.flags.wildpath.conversion.notes, ["activation: 10 minute is not an action-economy cost",
    "stored spell: deciding that its trigger occurred is the GM's (Release on its effect, on its caster's sheet), the stored spell's own choices are asked then; ending it when its material component leaves its caster is by hand"]);

  // The engine reads it: the caster's spells the qualifiers allow, each holding the second slot to its level, bound into the effect.
  const spell = (id, level, {cost="action", targeting={type: "single"}}={}) => ({id, type: "action", name: id, system: {definition: {schemaVersion: 1,
    id: `action:${id}`, tags: ["spell"], costs: {allOf: [{capability: cost, amount: 1}]}, targeting, metadata: {spellLevel: level},
    configuration: [{id: "spell-slot", type: "resource", label: "Slot", required: true, cost: {anyOf: [[{capability: `spell-slot.${level}`, amount: 1}]]},
      levelByResourceId: {[`spell-slot.${level}`]: level}}]}}});
  const own = {id: "hold", type: "action", name: "Test Hold", system: {definition}};
  const items = [own, spell("cure", 1), spell("fly", 3), spell("big", 4), spell("ball", 3, {targeting: {type: "area"}}),
    spell("quick", 1, {cost: "bonus-action", targeting: {type: "self"}}), spell("bond", 2, {targeting: {type: "single", notSelf: true}})];
  const actor = {items, system: {pools: []}};
  for ( const entry of items ) entry.actor = actor;
  const read = actionDefinitionFromItem(own).definition;
  assert.deepEqual(read.configuration.find(choice => choice.id === "stored-spell").options.map(option => option.value), ["cure", "fly"],
    "not above 3rd level, an area spell, a Bonus Action one nor one never targeting its caster");
  const pools = [1, 2, 3, 4].map(level => ({id: `spell-slot.${level}`, label: `Level ${level}`, value: 1, max: 1}));
  const configured = resolveActionConfiguration({definition: read, actorSystem: {resources: {action: {value: 1, max: 1}}, pools},
    choices: {"spell-slot": {resourceId: "spell-slot.4"}, "stored-spell": "cure", "stored-slot": {resourceId: "spell-slot.2"}}});
  assert.equal(configured.ok, true, JSON.stringify(configured.errors));
  assert.equal(configured.configuration.castingLevel, 4);
  assert.deepEqual(configured.configuration.effectiveDefinition.effects[0].storedCast, {action: "cure", level: 2});

  // Without the recast sentence, a casting refreshes as any effect does; a qualifier the read does not know, or no
  // second slot, leaves the spell unread.
  const plain = hold(choose + rest).system.definition.effects[0];
  assert.deepEqual([plain.stack, plain.replacesEarlier, plain.storedCast], [undefined, undefined, {action: "{{stored-spell}}", level: "{{stored-slot}}"}]);
  for ( const text of [choose.replace("that can target you", "that deals damage") + rest, choose + rest.replace("expending spell slots for both", "expending a spell slot")] ) {
    const unread = hold(text);
    assert.equal(unread.system.definition.effects, undefined);
    assert.match(unread.flags.wildpath.conversion.notes[0], /^not automated \(enchant\)/u);
  }

  // The SRD Contingency, as reconverted.
  const contingency = srdItem("contingency-phbsplContingenc");
  assert.deepEqual(validateActionDefinition(contingency.system.definition).errors, []);
  assert.deepEqual(contingency.system.definition.configuration.map(choice => choice.id), ["spell-slot", "stored-spell", "stored-slot"]);
  assert.equal(contingency.system.definition.configuration[1].optionsFrom.actions.all[0].atMost.value, 5);
  assert.deepEqual(contingency.system.definition.effects.map(effect => [effect.slug, effect.duration, effect.stack, effect.replacesEarlier]),
    [["contingency", {value: 10, units: "days"}, "separate", true]]);
  assert.equal(contingency.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false);
});

test("a stat block's AC: an unarmored calculation is its own formula, a flat AC with no value is none (gap read-flat-ac)", () => {
  // A synthetic stat block: Dexterity 16 (+3), Wisdom 16 (+3), Constitution 12 (+1), no worn armor.
  const shield = {_id: "shield0000000001", name: "Shield", type: "equipment", system: {source: SRD, equipped: true,
    type: {value: "shield"}, armor: {value: 2}}};
  const block = (ac, items=[]) => ({_id: "acblock000000001", name: "Warded Rogue", type: "npc", system: {source: SRD,
    details: {cr: 1}, abilities: {dex: {value: 16}, con: {value: 12}, wis: {value: 16}}, attributes: {hp: {max: 20},
      movement: {walk: "30"}, ac}, traits: {size: "med"}}, items});
  // A flat or natural AC with no value types none (the runtime's unarmored AC stands) and says it is not the source's;
  // every other read here has no AC note.
  const read = ({ac, items}) => {
    const converted = convertActor(block(ac, items));
    const value = converted.actor.system.defenses.ac.value;
    assert.deepEqual(converted.notes.filter(note => note.startsWith("AC:")),
      value == null ? [`AC: "${ac.calc}" has no value, worked out as unarmored`] : []);
    return value;
  };
  assertReads(read, {
    reads: [
      {name: "mage", text: {ac: {calc: "mage", flat: 16}}, expected: 16},
      {name: "mage with a shield", text: {ac: {calc: "mage"}, items: [shield]}, expected: 18},
      {name: "unarmored monk", text: {ac: {calc: "unarmoredMonk"}}, expected: 16},
      {name: "unarmored barbarian", text: {ac: {calc: "unarmoredBarb"}}, expected: 14},
      {name: "unarmored barbarian with a shield", text: {ac: {calc: "unarmoredBarb"}, items: [shield]}, expected: 16},
      {name: "flat with a value", text: {ac: {calc: "flat", flat: 11}}, expected: 11}
    ],
    misses: [
      {name: "a hazard's flat AC with no value", text: {ac: {calc: "flat"}}},
      {name: "natural with a blank value", text: {ac: {calc: "natural", flat: ""}}}
    ]
  });
  // A Shield ends a monk's Unarmored Defense (the effect read's wearing.shield: false): 10 + Agility + Shield, not 16 + 2.
  assert.equal(convertActor(block({calc: "unarmoredMonk"}, [shield])).actor.system.defenses.ac.value, 15);
  // An unknown calculation is still worked out from worn armor, and says so.
  const custom = convertActor(block({calc: "custom", formula: "12"}));
  assert.equal(custom.actor.system.defenses.ac.value, 13);
  assert.ok(custom.notes.includes("AC: \"custom\" worked out as worn armor"));
});

test("an activity's link to an effect the document no longer has is none: its words decide", () => {
  const orb = {_id: "testOrb000000001", name: "Test Orb", type: "consumable", effects: [], system: {source: SRD,
    description: {value: "<p>On a failed save, a creature takes 4d8 cold damage and its speed is halved until the start of its next turn.</p>"},
    activities: {a: activity("save", {effects: [{_id: "goneEffect000001"}], save: {ability: ["con"], dc: {calculation: "", formula: "15"}},
      damage: {onSave: "half", parts: [{number: 4, denomination: 8, bonus: "", types: ["cold"]}]}})}}};
  const linked = convertItem(structuredClone(orb));
  orb.system.activities.a.effects = [];
  assert.deepEqual(linked, convertItem(orb));
});

test("activation types dnd5e doesn't have: an attack's \"active\" is an action, \"bonus action\" a bonus action", () => {
  const costs = (type, kind) => withKnownActivations({system: {activities: {a: activity(kind, {activation: {type}})}}}).system.activities.a.activation.type;
  assert.equal(costs("active", "attack"), "action");
  assert.equal(costs("bonus action", "cast"), "bonus");
  assert.equal(costs("active", "utility"), "active", "its words may say anything: noted for by hand");
  const creature = withKnownActivations({items: [{system: {activities: {a: activity("attack", {activation: {type: "active"}})}}}]});
  assert.equal(creature.items[0].system.activities.a.activation.type, "action", "a stat block's own Items");
});

test("a summon of more than 20 creatures, more than an Action may bring, is by hand", () => {
  const grove = count => convertItem({_id: "testGrove0000001", name: "Test Grove", type: "spell", effects: [], system: {source: SRD, level: 3,
    activities: {a: activity("summon", {profiles: [{_id: "p", count, uuid: "Compendium.x.creatures.Actor.tree000000000001"}]})}}},
  {creatures: {tree000000000001: "Compendium.y.creatures.Actor.tree000000000001"}}).items[0];
  assert.equal(grove("20").system.definition.summon.count, 20);
  assert.equal(grove("24").system.definition.summon, undefined);
  assert.ok(grove("24").flags.wildpath.conversion.notes.includes('summon: a count of "24" is not converted'));
});

test("Athlete stands up for 5 feet of movement, on its own turn while Prone", () => {
  const {items} = convertItem({_id: "athlete000000000", name: "Athlete", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "athlete", activities: {}, description: {value: "<p>Rule text.</p>"}}});
  const {definition} = items.find(item => item.type === "action").system;
  assert.deepEqual([definition.costs, definition.targeting, definition.effects.map(({conditionId, levels}) => [conditionId, levels])],
    [{allOf: [{capability: "movement", amount: 5}]}, {type: "self"}, [["prone", -1]]]);
  const may = (conditions, movementTurn=true) => evaluatePredicate(definition.requires, {conditions, movementTurn}).ok;
  assert.deepEqual([may(["prone"]), may([]), may(["prone"], false), may(["prone", "incapacitated"])], [true, false, false, false]);
});
