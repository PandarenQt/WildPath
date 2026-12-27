import {test} from "node:test";
import assert from "node:assert/strict";
import {
  resolveActorAttackStatistic,
  resolveActorDefense
} from "../module/helpers/combat-statistics.mjs";

function statistic(domain, totalModifier) {
  return {
    totalModifier,
    trace: {
      domain,
      total: totalModifier,
      applied: [{id: `${domain}:bonus`, value: totalModifier}]
    }
  };
}

test("resolveActorDefense combines persisted defense base with WildPathStatistic modifiers", () => {
  const actor = {
    id: "actor-defender",
    uuid: "Actor.actor-defender",
    system: {defenses: {ac: {value: 14}}},
    getStatistic(domains) {
      return [domains].flat().includes("defense.ac") ? statistic("defense.ac", 2) : null;
    }
  };

  const defense = resolveActorDefense(actor, "ac");

  assert.equal(defense.value, 16);
  assert.equal(defense.slug, "ac");
  assert.equal(defense.source.base, 14);
  assert.equal(defense.source.modifier, 2);
  assert.equal(defense.source.statistic.domain, "defense.ac");
  assert.deepEqual(JSON.parse(JSON.stringify(defense)), defense);
});

test("an Armor Class floor (Barkskin's 17) holds after bonuses, typed or worked out, and is not a way to work it out", () => {
  const actor = (ac, armorClasses, bonus=0) => ({system: {defenses: {ac: {value: ac}}}, getArmorClasses: () => armorClasses,
    getStatistic: domains => ([domains].flat().includes("defense.ac") && bonus ? statistic("defense.ac", bonus) : null)});
  const floor = {value: 17, minimum: true};
  assert.equal(resolveActorDefense(actor(12, [floor]), "ac").value, 17, "a typed 12");
  assert.equal(resolveActorDefense(actor(15, [floor], 2), "ac").value, 17, "15 + 2 is not lower");
  assert.equal(resolveActorDefense(actor(16, [floor], 2), "ac").value, 18);
  assert.equal(resolveActorDefense(actor(null, [{value: 11}, floor], -2), "ac").value, 17, "worked out: 11 - 2");
  assert.equal(resolveActorDefense(actor(null, [{value: 11}, floor]), "ac").source.base, 11, "the floor is not its base");
});

test("an attack's own bonus replaces its creature's, and what changes any attack roll still counts", () => {
  const values = {attack: -4, "attack.ranged": 2, "attack.spell": 1};
  const actor = {id: "a", system: {abilities: {wits: {value: 20}}, spellcasting: {ability: "wits"}}, getStatistic: domains => ({
    totalModifier: domains.reduce((sum, domain) => sum + (values[domain] ?? 0), 0), dice: [{number: 1, faces: 4, sign: 1}], trace: {applied: [{id: "exhaustion", value: -2}]}})};
  const attack = resolveActorAttackStatistic(actor, {type: "ranged", statistic: "spell", proficient: true, fixedBonus: 7});
  assert.deepEqual([attack.totalModifier, attack.modifier, attack.dice], [5, 5, [{number: 1, faces: 4, sign: 1}]]);
  assert.deepEqual(attack.source.statistic, {applied: [{id: "exhaustion", value: -2}]}, "its card names them");
});

test("resolveActorAttackStatistic snapshots source attack modifiers into plain roll data", () => {
  const actor = {
    id: "actor-attacker",
    uuid: "Actor.actor-attacker",
    getStatistic(domains) {
      return [domains].flat().includes("attack.weapon") ? statistic("attack.weapon", 4) : null;
    }
  };

  const attack = resolveActorAttackStatistic(actor, {type: "melee", statistic: "weapon"});

  assert.equal(attack.key, "weapon");
  assert.equal(attack.domain, "attack.weapon");
  assert.equal(attack.totalModifier, 4);
  assert.equal(attack.source.statistic.domain, "attack.weapon");
  assert.deepEqual(JSON.parse(JSON.stringify(attack)), attack);
});

test("a spell attack or check whose ability names none of the creature's abilities (a hand-edited 'int') is warned about once", async t => {
  const {resolveActorCheckStatistic, resolveActorSaveStatistic} = await import("../module/helpers/combat-statistics.mjs");
  const warn = t.mock.method(console, "warn", () => {});
  const caster = {system: {abilities: {intellect: {value: 16}}, spellcasting: {ability: "int"}}, getStatistic: () => null};
  assert.equal(resolveActorAttackStatistic(caster, {type: "ranged", statistic: "spell"}), null, "no bonus is made up");
  resolveActorAttackStatistic(caster, {type: "ranged", statistic: "spell"});
  assert.equal(warn.mock.callCount(), 1, "told once, not on every attack");
  assert.match(warn.mock.calls[0].arguments[0], /"int" is not one of the creature's abilities \(intellect\)/);
  resolveActorCheckStatistic(caster, {ability: "wis"});
  assert.equal(warn.mock.callCount(), 2);
  assert.match(warn.mock.calls[1].arguments[0], /"wis"/);
  // A known ability, and a save's non-ability (a death save), are no such fault.
  resolveActorCheckStatistic(caster, {ability: "intellect"});
  resolveActorAttackStatistic({...caster, system: {...caster.system, spellcasting: {ability: "intellect"}}}, {statistic: "spell"});
  resolveActorSaveStatistic(caster, "death");
  assert.equal(warn.mock.callCount(), 2);
});

test("proficiency joins only an attack or save the creature is proficient in, by level or threat, and Modifiers change it", async () => {
  const {actorProficiencyBonus, proficiencyForLevel, resolveActorSaveStatistic} = await import("../module/helpers/combat-statistics.mjs");
  assert.deepEqual([0, 1, 4, 5, 9, 13, 17, 20].map(proficiencyForLevel), [2, 2, 2, 3, 4, 5, 6, 6]);
  const creature = (details, proficiencyModifier=0) => ({id: "c", system: {details, abilities: {might: {value: 16},
    agility: {value: 12, saveProficient: true}}}, getStatistic(domains) {
    return [domains].flat().includes("proficiency") ? statistic("proficiency", proficiencyModifier) : statistic("none", 0);
  }});
  const fighter = creature({level: 5});
  assert.equal(resolveActorAttackStatistic(fighter, {type: "melee", statistic: "weapon"}).totalModifier, 3, "not proficient: Might only");
  assert.equal(resolveActorAttackStatistic(fighter, {type: "melee", statistic: "weapon", proficient: true}).totalModifier, 6, "Might 3 + proficiency 3");
  assert.equal(actorProficiencyBonus(creature({threat: 10})), 4, "a creature's Challenge Rating sets it");
  assert.equal(actorProficiencyBonus(creature({level: 5}, -1)), 2, "a Modifier on proficiency changes it");
  assert.equal(resolveActorSaveStatistic(fighter, "agility").totalModifier, 4, "a proficient save adds it: Agility 1 + 3");
  assert.equal(resolveActorSaveStatistic(fighter, "might").totalModifier, 3, "a save it is not proficient in does not");
});

test("Elusive: no attack roll against it has Advantage unless it is Incapacitated; its Disadvantages stay", async () => {
  const {attackRollModeSources} = await import("../module/helpers/combat-statistics.mjs");
  const {rollModesFromRuleElements, rollOutcomesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const creature = (ruleElements, conditions=[]) => ({
    getRollModes: (domains, {context={}}={}) => rollModesFromRuleElements([{ruleElements}], {domains, context: {conditions, ...context}}),
    getRollOutcomes: (domains, {context={}}={}) => rollOutcomesFromRuleElements([{ruleElements}], {domains, context: {conditions, ...context}})});
  const elusive = {schemaVersion: 1, id: "elusive", type: "RollOutcome", predicate: {not: {any: [{hasCondition: "incapacitated"}, {hasCondition: "stunned"}]}},
    data: {domains: ["attacked"], outcome: "no-advantage"}};
  const reckless = {schemaVersion: 1, id: "reckless", type: "RollMode", data: {domains: ["attack"], mode: "advantage"}};
  const prone = {schemaVersion: 1, id: "dodging", type: "RollMode", data: {domains: ["attacked"], mode: "disadvantage"}};
  const modes = (target) => attackRollModeSources(creature([reckless]), target, {type: "melee"}).map(source => source.mode ?? source);
  assert.deepEqual(modes(creature([prone])), ["advantage", "disadvantage"], "without Elusive: both");
  assert.deepEqual(modes(creature([elusive, prone])), ["disadvantage"], "Elusive: the Advantage goes, the Disadvantage stays");
  assert.deepEqual(modes(creature([elusive, prone], ["stunned"])), ["advantage", "disadvantage"], "Stunned: Elusive does not apply");
});

test("no-disadvantage: its attacks have no Disadvantage, or none of the cause its predicate names; Advantage stays", async () => {
  const {attackRollModeSources} = await import("../module/helpers/combat-statistics.mjs");
  const {rollModesFromRuleElements, rollOutcomesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const creature = ruleElements => ({getRollModes: (domains, {context={}}={}) => rollModesFromRuleElements([{ruleElements}], {domains, context}),
    getRollOutcomes: (domains, {context={}}={}) => rollOutcomesFromRuleElements([{ruleElements}], {domains, context})});
  const mode = (id, domain, mode) => ({schemaVersion: 1, id, type: "RollMode", data: {domains: [domain], mode}});
  const steady = (domain, predicate) => ({schemaVersion: 1, id: "steady", type: "RollOutcome", ...(predicate ? {predicate} : {}),
    data: {domains: [domain], outcome: "no-disadvantage"}});
  const own = [mode("eager", "attack", "advantage"), mode("prone.own-attacks", "attack", "disadvantage")];
  const dodging = creature([mode("dodging", "attacked", "disadvantage")]);
  const left = (rules, type="melee") => attackRollModeSources(creature([...own, ...rules]), dodging, {type, statistic: "weapon", ability: "might"})
    .map(source => source.id);
  assert.deepEqual(left([]), ["eager", "prone.own-attacks", "dodging"]);
  assert.deepEqual(left([steady("attack")]), ["eager"]);
  assert.deepEqual(left([steady("attack.might")]), ["eager"]);
  assert.deepEqual(left([steady("attack.ranged")]), ["eager", "prone.own-attacks", "dodging"], "another kind of attack");
  assert.deepEqual(left([steady("attack", {equals: {path: "disadvantage.id", value: "prone.own-attacks"}})]), ["eager", "dodging"], "only that cause");
});

test("a check reads check.proficient for a skill its creature is proficient in (a Commoner's Training)", async () => {
  const {checkRollModeDomains} = await import("../module/helpers/combat-statistics.mjs");
  const commoner = {system: {skills: {perception: {proficiency: 1}, stealth: {proficiency: 0}}}};
  assert.deepEqual(checkRollModeDomains(commoner, {skill: "perception"}), ["check", "check.wits", "check.perception", "check.proficient"]);
  assert.deepEqual(checkRollModeDomains(commoner, {skill: "stealth"}), ["check", "check.agility", "check.stealth"]);
  assert.deepEqual(checkRollModeDomains(commoner, {ability: "might"}), ["check", "check.might"], "a plain ability check");
});

test("a Proficiency rule: the higher of the creature's own and its rules' counts, once; half is rounded down", async () => {
  const {proficienciesFromRuleElements, evaluateRuleElement} = await import("../module/helpers/rule-elements.mjs");
  const {checkRollModeDomains, resolveActorCheckStatistic, resolveActorSaveStatistic, skillProficiency} = await import("../module/helpers/combat-statistics.mjs");
  const actor = (own, saveProficient, ...grants) => ({system: {skills: {stealth: {proficiency: own}}, details: {level: 5},
    abilities: {agility: {value: 10, saveProficient}, might: {value: 10}}},
    getProficiencies: domains => proficienciesFromRuleElements([{ruleElements: grants.map(([to, level], index) =>
      ({id: `p${index}`, type: "Proficiency", data: {domains: [to], ...(level ? {level} : {})}}))}], {domains})});
  const check = who => resolveActorCheckStatistic(who, {ability: "agility", skill: "stealth"})?.totalModifier ?? 0;
  assert.deepEqual([check(actor(0, false)), check(actor(0, false, ["check.stealth"])), check(actor(0, false, ["check.stealth", "half"])),
    check(actor(0, false, ["check.stealth", "expertise"]))], [0, 3, 1, 6], "a bonus of +3 at level 5");
  assert.equal(check(actor(1, false, ["check.stealth"], ["check.stealth", "half"])), 3, "never added up");
  assert.equal(skillProficiency(actor(2, false, ["check.stealth"]), "stealth"), 2);
  assert.ok(checkRollModeDomains(actor(0, false, ["check.stealth"]), {ability: "agility", skill: "stealth"}).includes("check.proficient"));
  assert.ok(!checkRollModeDomains(actor(0, false, ["check.stealth", "half"]), {ability: "agility", skill: "stealth"}).includes("check.proficient"));
  const save = (who, ability) => resolveActorSaveStatistic(who, ability)?.totalModifier ?? 0;
  assert.deepEqual([save(actor(0, true, ["save.agility"]), "agility"), save(actor(0, false, ["save"]), "might"), save(actor(0, false, ["save.agility"]), "might")], [3, 3, 0]);
  for ( const data of [{}, {domains: ["attack.weapon"]}, {domains: ["check.stealth"], level: "double"}] )
    assert.equal(evaluateRuleElement({id: "x", type: "Proficiency", data}).ok, false, JSON.stringify(data));
});

test("the proficiencies asked for with no domains are all of them (the sheet's tools)", async () => {
  const {proficienciesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const owners = [{ruleElements: [{id: "lute", type: "Proficiency", data: {domains: ["tool.lute"]}}]}];
  assert.deepEqual(proficienciesFromRuleElements(owners, {domains: undefined}).map(entry => entry.domains), [["tool.lute"]]);
  assert.deepEqual(proficienciesFromRuleElements(owners, {domains: ["tool.drum"]}), []);
});

test("a \"double\" rule on an effect one of its Items carries doubles its damage too", async () => {
  const {damageMultiplier} = await import("../module/helpers/combat-statistics.mjs");
  const carried = {system: {ruleElements: [{type: "RollOutcome", data: {domains: ["damage"], outcome: "double"}}]}};
  const actor = {items: [], effects: [], allApplicableEffects: () => [carried], getRollOutcomes: () => [{outcome: "double"}]};
  assert.equal(damageMultiplier(actor, {damage: [{}]}), 2);
  assert.equal(damageMultiplier({...actor, allApplicableEffects: () => []}, {damage: [{}]}), 1);
});

test("a check with a tool adds the proficiency bonus once: the higher of its skill's and its tool's, none untrained", async () => {
  const {proficienciesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const {checkRollModeDomains, resolveActorCheckStatistic} = await import("../module/helpers/combat-statistics.mjs");
  const rogue = ({tools=[], skill=0, grant=null}={}) => ({system: {details: {level: 1}, abilities: {agility: {value: 16}}, training: {tools},
    skills: {"sleight-of-hand": {proficiency: skill}}},
    getProficiencies: domains => proficienciesFromRuleElements([{ruleElements: grant ? [{id: "p", type: "Proficiency", data: grant}] : []}], {domains})});
  const bonus = (who, check={}) => resolveActorCheckStatistic(who, {ability: "agility", tool: "thief", ...check}).totalModifier;
  assert.deepEqual([bonus(rogue()), bonus(rogue({tools: ["thief"]})), bonus(rogue({tools: ["Thieves' Tools"]})), bonus(rogue({tools: ["smith"]}))], [3, 5, 5, 3]);
  assert.deepEqual([bonus(rogue({tools: ["thief"], skill: 1}), {skill: "sleight-of-hand"}), bonus(rogue({tools: ["thief"], skill: 2}), {skill: "sleight-of-hand"}),
    bonus(rogue({skill: 1}), {skill: "sleight-of-hand"})], [5, 7, 5], "never added up");
  assert.deepEqual([bonus(rogue({grant: {domains: ["tool.thieves' tools"]}})), bonus(rogue({grant: {domains: ["tool.thief"], level: "half"}}))], [5, 4]);
  assert.ok(checkRollModeDomains(rogue({tools: ["thief"]}), {ability: "agility", tool: "thief"}).includes("check.proficient"));
  assert.ok(!checkRollModeDomains(rogue(), {ability: "agility", tool: "thief"}).includes("check.proficient"));
});
