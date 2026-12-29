import {test} from "node:test";
import assert from "node:assert/strict";
import {actorAbilityModifier, resolveActorCheckStatistic, resolveActorSaveStatistic} from "../module/helpers/combat-statistics.mjs";

const creature = (abilities, modifierTotal=null) => ({system: {abilities},
  ...(modifierTotal == null ? {} : {getStatistic: () => ({totalModifier: modifierTotal})})});

test("saves and checks add the ability modifier to their Modifiers; a save with no such ability adds nothing", () => {
  assert.equal(actorAbilityModifier(creature({fortitude: {value: 15}}), "fortitude"), 2);
  assert.equal(actorAbilityModifier(creature({fortitude: {value: 7}}), "fortitude"), -2);
  assert.equal(actorAbilityModifier(creature({}), "death"), null);
  assert.equal(resolveActorSaveStatistic(creature({fortitude: {value: 14}}, 1), "fortitude").totalModifier, 3);
  assert.equal(resolveActorSaveStatistic(creature({fortitude: {value: 14}}, -2), "death").totalModifier, -2, "a death save: Exhaustion only");
  assert.equal(resolveActorCheckStatistic(creature({wits: {value: 16}}, 2), {ability: "wits", skill: "medicine"}).totalModifier, 5);
  assert.equal(resolveActorCheckStatistic(creature({wits: {value: 16}}), {ability: "wits"}).totalModifier, 3, "no Modifiers to read");
  assert.equal(resolveActorCheckStatistic(creature({}), {skill: "medicine"}), null, "a skill alone names no ability");
});

test("an attack adds Might in melee, Agility at range, the better of the two with finesse, or the spellcasting ability", async () => {
  const {attackAbility, resolveActorAttackStatistic} = await import("../module/helpers/combat-statistics.mjs");
  const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
  const rogue = {system: {abilities: {might: {value: 12}, agility: {value: 18}, wits: {value: 14}}, spellcasting: {ability: "wits"}},
    getStatistic: () => ({totalModifier: 2})};
  assert.equal(attackAbility(rogue, {type: "melee", statistic: "weapon"}), "might");
  assert.equal(attackAbility(rogue, {type: "ranged", statistic: "weapon"}), "agility");
  assert.equal(attackAbility(rogue, {type: "melee", statistic: "weapon", properties: ["finesse"]}), "agility");
  assert.equal(attackAbility({system: {abilities: {might: {value: 16}, agility: {value: 12}}}},
    {type: "melee", properties: ["finesse"]}), "might", "finesse takes the better one");
  assert.equal(attackAbility(rogue, {type: "ranged", statistic: "spell"}), "wits");
  assert.equal(attackAbility(rogue, {type: "melee", statistic: "weapon"}, {tags: ["spell"]}), "wits");
  assert.equal(attackAbility(rogue, {type: "ranged", ability: "might"}), "might", "a thrown weapon can name Might");
  // True Strike's used attack: its spellcasting ability, still a weapon attack (not a spell attack).
  const struck = resolveActorAttackStatistic(rogue, {type: "melee", statistic: "weapon", ability: "spellcasting"});
  assert.deepEqual([struck.ability, struck.abilityModifier, struck.spell], ["wits", 2, false]);
  assert.equal(attackAbility({system: {abilities: {might: {value: 16}}}}, {type: "melee", ability: "spellcasting"}), null,
    "a creature without spellcasting has no such ability");
  // A list: the best of them, the first of equals, passing over one its creature does not have.
  assert.deepEqual([["might", "spellcasting"], ["wits", "agility", "might"], ["presence", "might"]].map(ability =>
    attackAbility(rogue, {type: "melee", statistic: "weapon", ability})), ["wits", "agility", "might"]);
  assert.equal(attackAbility({system: {abilities: {might: {value: 13}, wits: {value: 12}}}}, {ability: ["wits", "might"]}), "wits");
  assert.equal(resolveActorAttackStatistic(rogue, {type: "melee", statistic: "weapon", ability: ["might", "wits"]}).abilityModifier, 2);
  const dagger = resolveActorAttackStatistic(rogue, {type: "melee", statistic: "weapon", properties: ["finesse"]});
  assert.deepEqual([dagger.totalModifier, dagger.abilityModifier, dagger.spell], [6, 4, false], "proficiency 2 + Agility 4");

  const definition = attack => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, attack});
  assert.equal(validateActionDefinition(definition({type: "melee", statistic: "weapon", properties: ["finesse"]})).ok, true);
  assert.equal(validateActionDefinition(definition({type: "melee", statistic: "weapon", properties: "finesse"})).ok, false);
  assert.deepEqual([["might", "spellcasting"], [], ["luck"], {might: true}].map(ability =>
    validateActionDefinition(definition({type: "melee", ability})).ok), [true, false, false, false]);
});

test("weapon proficiency follows weapon training (G8); without training, the attack's own flag", async () => {
  const {attackProficient} = await import("../module/helpers/combat-statistics.mjs");
  const longsword = {proficient: true, weapon: {category: "martial", base: "longsword", mastery: "sap"}};
  const trained = weapons => ({system: {training: {weapons}}});
  assert.equal(attackProficient(trained(["simple", "martial"]), longsword), true);
  assert.equal(attackProficient(trained(["simple", "longsword"]), longsword), true, "the weapon itself");
  assert.equal(attackProficient(trained(["simple"]), longsword), false, "a Wizard with a longsword");
  assert.equal(attackProficient(trained([]), longsword), true, "a stat block keeps what the attack says");
  assert.equal(attackProficient(trained(["martial"]), {...longsword, proficient: false}), false, "unticked stays unticked");
  assert.equal(attackProficient(trained(["simple"]), {proficient: true}), true, "not a weapon: a spell attack");
});

test("a skill check without its proficiency also reads check.unproficient (Jack of All Trades); a proficient one or a plain ability check does not", () => {
  const read = [];
  const bard = {system: {abilities: {presence: {value: 14}}, skills: {performance: {proficiency: 1}}, proficiencyBonus: 2},
    getStatistic: domains => { read.push(domains); return {totalModifier: domains.includes("check.unproficient") ? 1 : 0}; }};
  assert.equal(resolveActorCheckStatistic(bard, {skill: "persuasion"}).totalModifier, 3, "unproficient: +1 from Jack of All Trades");
  assert.ok(read.at(-1).includes("check.unproficient"));
  resolveActorCheckStatistic(bard, {ability: "presence", skill: "performance"});
  assert.ok(!read.at(-1).includes("check.unproficient"), "proficient");
  resolveActorCheckStatistic(bard, {ability: "presence"});
  assert.ok(!read.at(-1).includes("check.unproficient"), "no skill");
});

test("a proficient skill check carries its minimum d20 (Reliable Talent); an unproficient one does not", () => {
  const rogue = {system: {abilities: {agility: {value: 16}}, skills: {stealth: {proficiency: 1}}, proficiencyBonus: 3},
    getStatistic: () => ({totalModifier: 0}),
    getRollOutcomes: domains => (domains.includes("check.proficient") ? [{outcome: "minimum-natural", threshold: 10}] : [])};
  assert.equal(resolveActorCheckStatistic(rogue, {skill: "stealth"}).naturalMinimum, 10);
  assert.equal(resolveActorCheckStatistic(rogue, {skill: "acrobatics"}).naturalMinimum, undefined);
});

test("an ability's minimum d20 applies with or without proficiency (Glibness: a Charisma check's d20 counts as at least 15)", () => {
  const bard = {system: {abilities: {presence: {value: 16}}, skills: {persuasion: {proficiency: 1}}, proficiencyBonus: 3},
    getStatistic: () => ({totalModifier: 0}),
    getRollOutcomes: domains => (domains.includes("check.presence") ? [{outcome: "minimum-natural", threshold: 15}] : [])};
  assert.equal(resolveActorCheckStatistic(bard, {skill: "deception"}).naturalMinimum, 15, "unproficient");
  assert.equal(resolveActorCheckStatistic(bard, {skill: "persuasion"}).naturalMinimum, 15, "proficient");
  assert.equal(resolveActorCheckStatistic(bard, {ability: "presence"}).naturalMinimum, 15, "no skill");
  assert.equal(resolveActorCheckStatistic(bard, {skill: "stealth"}).naturalMinimum, undefined, "another ability");
});

test("a minimum-score outcome floors a check's or save's total at its ability's score (Indomitable Might), on that ability only", () => {
  const barbarian = {system: {abilities: {might: {value: 20, saveProficient: true}, agility: {value: 14}}, skills: {athletics: {proficiency: 1}},
    proficiencyBonus: 4}, getStatistic: () => ({totalModifier: 0}),
    getRollOutcomes: domains => (domains.some(domain => ["check.might", "save.might"].includes(domain)) ? [{outcome: "minimum-score"}] : [])};
  assert.equal(resolveActorSaveStatistic(barbarian, "might").totalMinimum, 20, "a proficient save");
  assert.equal(resolveActorCheckStatistic(barbarian, {skill: "athletics"}).totalMinimum, 20, "a Might skill");
  assert.equal(resolveActorCheckStatistic(barbarian, {ability: "might"}).totalMinimum, 20, "a plain check");
  assert.equal(resolveActorSaveStatistic(barbarian, "agility").totalMinimum, undefined, "another save");
  assert.equal(resolveActorCheckStatistic(barbarian, {skill: "acrobatics"}).totalMinimum, undefined, "another skill");
});
