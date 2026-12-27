import {test} from "node:test";
import assert from "node:assert/strict";
import {hitPointsForLevel, improvementUpdates, levelSteps, multiclassShortfalls, pointBuySpent, poolOptions, stepsForLevel, traitUpdates,
  usesPool} from "../module/helpers/level-up.mjs";

test("a level's steps: its entries, the original class's or a multiclass's", () => {
  const advancement = [{level: 1, type: "grant", title: "Class Features"}, {level: 1, type: "trait", title: "Saves", classRestriction: "primary"},
    {level: 1, type: "trait", title: "Armor", classRestriction: "secondary"}, {level: 3, type: "subclass"}, {level: 0, type: "size"}];
  assert.deepEqual(levelSteps(advancement, 1).map(step => step.title), ["Class Features", "Saves"]);
  assert.deepEqual(levelSteps(advancement, 1, {original: false}).map(step => step.title), ["Class Features", "Armor"]);
  assert.deepEqual(levelSteps(advancement, 3).map(step => step.kind), ["subclass"]);
  assert.deepEqual(levelSteps(advancement, 0).map(step => step.kind), ["size"], "a species or background at creation");
});

test("2024 hit points: the Hit Die's maximum at first level, its average rounded up after, plus Fortitude", () => {
  assert.equal(hitPointsForLevel({hitDie: 10, first: true, fortitude: 2}), 12);
  assert.equal(hitPointsForLevel({hitDie: 10, first: false, fortitude: 2}), 8);
  assert.equal(hitPointsForLevel({hitDie: 6, first: false, fortitude: -5}), 1, "at least 1");
});

test("choices and what they change: skills, saves, training and ability increases", () => {
  assert.deepEqual(poolOptions(["skills:*"], {skills: ["athletics", "stealth"]}), ["skills:athletics", "skills:stealth"]);
  assert.equal(poolOptions(["masteries:martial:*"], {skills: []}).includes("masteries:longsword"), true);
  const system = {skills: {stealth: {proficiency: 2}}, training: {armor: ["light"]}, abilities: {might: {value: 15}, agility: {value: 19}}};
  assert.deepEqual(traitUpdates(["skills:athletics", "skills:stealth", "saves:might", "armor:light", "armor:heavy", "weapons:martial",
    "masteries:longsword", "skills:*"], system), {"system.skills.athletics.proficiency": 1, "system.skills.stealth.proficiency": 2,
    "system.abilities.might.saveProficient": true, "system.training.armor": ["light", "heavy"], "system.training.weapons": ["martial"],
    "system.training.masteries": ["longsword"]});
  assert.deepEqual(improvementUpdates({might: 2, agility: 1}, system), {"system.abilities.might.value": 17},
    "two points: Might takes both");
  assert.deepEqual(improvementUpdates({agility: 1, might: 1}, system), {"system.abilities.agility.value": 20, "system.abilities.might.value": 16});
  assert.deepEqual(improvementUpdates({agility: 1}, {abilities: {agility: {value: 20}}}, {cap: 1, points: 1, max: 30}), {"system.abilities.agility.value": 21},
    "an Epic Boon's maximum is 30");
  assert.deepEqual(improvementUpdates({agility: 1}, {abilities: {agility: {value: 22}}}), {"system.abilities.agility.value": 22}, "past 20 already: kept");
  assert.deepEqual(improvementUpdates({might: 3}, system, {cap: 2, points: 3}), {"system.abilities.might.value": 17}, "at most 2 to one");
});

test("multiclassing wants 13 in a class's primary abilities: all of them, or one", () => {
  const classes = [{name: "Fighter", primaryAbility: {abilities: ["might", "agility"], all: false}},
    {name: "Paladin", primaryAbility: {abilities: ["might", "presence"], all: true}}, {name: "Homebrew"}];
  assert.deepEqual(multiclassShortfalls(classes, {might: 13, presence: 12}), ["Paladin"]);
  assert.deepEqual(multiclassShortfalls(classes, {agility: 14, might: 15, presence: 13}), []);
  assert.deepEqual(multiclassShortfalls(classes, {}), ["Fighter", "Paladin"], "a missing score is 10");
});

test("ability score generation: point buy costs 27 for 15/15/15/8/8/8, and an array is used once each", () => {
  assert.equal(pointBuySpent([15, 15, 15, 8, 8, 8]), 27);
  assert.equal(pointBuySpent([15, 14, 13, 12, 10, 8]), 27);
  assert.equal(pointBuySpent([16, 8, 8, 8, 8, 8]), null, "16 cannot be bought");
  assert.equal(usesPool([8, 10, 12, 13, 14, 15], [15, 14, 13, 12, 10, 8]), true);
  assert.equal(usesPool([15, 15, 13, 12, 10, 8], [15, 14, 13, 12, 10, 8]), false);
});

test("training from its Items merges over its own: a union, proficiency at least 1, Expertise 2; nothing is written", async () => {
  const {mergeTraining, poolOptions} = await import("../module/helpers/level-up.mjs");
  const system = {skills: {stealth: {proficiency: 0}, arcana: {proficiency: 1}, history: {proficiency: 2}},
    abilities: {agility: {saveProficient: false}}, training: {armor: ["light"], weapons: []}};
  mergeTraining(system, ["skills:stealth", "expertise:arcana", "skills:history", "saves:agility", "armor:light", "armor:medium",
    "weapons:hand-crossbow", "skills:*", "skills:unknown"]);
  assert.deepEqual([system.skills.stealth.proficiency, system.skills.arcana.proficiency, system.skills.history.proficiency], [1, 2, 2]);
  assert.equal(system.abilities.agility.saveProficient, true);
  assert.deepEqual([system.training.armor, system.training.weapons], [["light", "medium"], ["hand-crossbow"]]);
  assert.deepEqual(poolOptions(["expertise:*"], {skills: ["arcana", "stealth"]}), ["expertise:arcana", "expertise:stealth"]);
  assert.ok(poolOptions(["masteries:*"], {skills: []}).includes("masteries:longsword"), "every weapon");
});

test("SRD classes: an Expertise step offers Expertise, and one weapon's training is its base name", async () => {
  const fs = await import("node:fs");
  const rogue = JSON.parse(fs.readFileSync("packs/_source/srd-classes/rogue-phbrgeRogue00000.json", "utf8")).system.advancement;
  const pools = rogue.filter(entry => entry.type === "trait").flatMap(entry => (entry.choices ?? []).flatMap(choice => choice.pool));
  assert.ok(pools.includes("expertise:*"), JSON.stringify(pools));
  const grants = rogue.filter(entry => entry.type === "trait").flatMap(entry => entry.grants ?? []);
  assert.ok(grants.includes("weapons:hand-crossbow") || grants.includes("weapons:rapier"), JSON.stringify(grants));
});

test("languages: a choice of any, standard or rare languages, merged as training while their source lasts", async () => {
  const {LANGUAGES, mergeTraining, poolOptions} = await import("../module/helpers/level-up.mjs");
  assert.deepEqual(poolOptions(["languages:standard:*"], {skills: []}), LANGUAGES.standard.map(language => `languages:${language}`));
  assert.equal(poolOptions(["languages:*"], {skills: []}).length, LANGUAGES.standard.length + LANGUAGES.rare.length);
  assert.ok(poolOptions(["languages:rare:*"], {skills: []}).includes("languages:cant"));
  const system = {skills: {}, abilities: {}, training: {languages: ["common"]}};
  mergeTraining(system, ["languages:elvish", "languages:common"]);
  assert.deepEqual(system.training.languages, ["common", "elvish"]);
});

test("source gates: the core books by their rules, other local books as supplements, UA by name, the rest third-party", async () => {
  const {sourceGate} = await import("../module/helpers/level-up.mjs");
  const source = (extra={}) => ({system: "dnd5e", book: "Player's Handbook", rules: "2024", ...extra});
  assert.equal(sourceGate(source(), "wildpath"), "core2024", "the SRD");
  assert.equal(sourceGate(source({rules: "2014"}), "wildpath-dnd-players-handbook"), "core2014");
  assert.equal(sourceGate(source({book: "Tasha's Cauldron of Everything"}), "wildpath-dnd-tashas-cauldron"), "supplement");
  assert.equal(sourceGate(source({book: "Unearthed Arcana: Mages of Strixhaven"}), "wildpath-ua"), "ua");
  assert.equal(sourceGate(source({thirdParty: true}), "wildpath-humblewood"), "thirdParty");
  assert.equal(sourceGate(undefined, "world"), "thirdParty", "homebrew WildPath did not convert");
  assert.equal(sourceGate(source(), "some-module"), "thirdParty");
});

test("a choice's options: what its creature lacks, and what it has that it may replace", async () => {
  const {choiceOptions} = await import("../module/helpers/level-up.mjs");
  const pool = ["Compendium.x.Item.archery", "Compendium.x.Item.defense", "Compendium.x.Item.dueling"];
  const items = [{id: "a", name: "Archery", system: {active: true}, _stats: {compendiumSource: "Compendium.x.Item.archery"}},
    {id: "d", name: "Defense", system: {active: false}, _stats: {compendiumSource: "Compendium.x.Item.defense"}},
    {id: "r", name: "Rope", system: {active: true}, _stats: {compendiumSource: null}}];
  assert.deepEqual(choiceOptions(pool, items), {options: ["Compendium.x.Item.defense", "Compendium.x.Item.dueling"],
    owned: [{id: "a", name: "Archery"}]}, "a replaced (inactive) Defense may be picked again");
});

test("prerequisites: a feat's level and abilities, training, spellcasting, a class level, what it has; text is not checked", async () => {
  const {unmetPrerequisites} = await import("../module/helpers/level-up.mjs");
  const facts = {level: 4, classLevels: {fighter: 4}, abilities: {might: 12, agility: 14}, training: {armor: ["light", "medium"], weapons: ["simple"]},
    spellcasting: false, identifiers: new Set(["fighting-style", "alert"])};
  assert.deepEqual(unmetPrerequisites({level: 4, abilities: [{ability: "might", min: 13}, {ability: "agility", min: 13}]}, facts), [], "Dexterity 14");
  assert.deepEqual(unmetPrerequisites({training: {armor: "heavy"}}, facts), ["training"], "Heavy Armor Master");
  assert.deepEqual(unmetPrerequisites({training: {weapons: "martial"}}, facts), ["training"]);
  assert.deepEqual(unmetPrerequisites({spellcasting: true}, facts), ["spellcasting"]);
  assert.deepEqual(unmetPrerequisites({classLevel: {class: "warlock", min: 5}}, facts), ["classLevel"]);
  assert.deepEqual(unmetPrerequisites({items: ["fighting-style"]}, facts), [], "a Fighting Style feat");
  assert.deepEqual(unmetPrerequisites({}, facts, {identifier: "alert"}), ["repeatable"], "it has Alert already");
  assert.deepEqual(unmetPrerequisites({repeatable: true}, facts, {identifier: "alert"}), []);
  assert.deepEqual(unmetPrerequisites({text: "Warlock Cantrip That Deals Damage"}, facts), []);
  assert.deepEqual(unmetPrerequisites({level: 19}, facts), ["level"], "an Epic Boon");
});

test("a species' levels follow its creature's: a Tiefling's cantrip at 1st, its spells at 3rd and 5th", () => {
  const tiefling = {type: "species", name: "Abyssal Tiefling", system: {advancement: [{level: 0, type: "size"}, {level: 0, type: "grant", title: "Traits"},
    {level: 1, type: "grant", title: "Poison Spray"}, {level: 3, type: "grant", title: "Ray of Sickness"}, {level: 5, type: "grant", title: "Hold Person"}]}};
  const background = {type: "background", system: {advancement: [{level: 0, type: "trait", title: "Skills"}]}};
  const fighter = {type: "class", system: {advancement: [{level: 1, type: "grant", title: "Fighting Style"}, {level: 3, type: "subclass"}]}};
  const champion = {type: "subclass", system: {advancement: [{level: 3, type: "grant", title: "Improved Critical"}]}};
  const titles = steps => steps.map(step => `${step.source?.name ?? ""}:${step.title ?? step.kind}`);
  assert.deepEqual(titles(stepsForLevel(tiefling, 0)), [":size", ":Traits"], "added at creation: its origin steps only");
  assert.deepEqual(titles(stepsForLevel(fighter, 1, {origins: [tiefling, background]})), [":Fighting Style", "Abyssal Tiefling:Poison Spray"],
    "1st level: the class's, and the species' 1st-level step");
  assert.deepEqual(titles(stepsForLevel(fighter, 3, {otherLevels: 0, subclasses: [champion], origins: [tiefling]})),
    [":subclass", ":Improved Critical", "Abyssal Tiefling:Ray of Sickness"]);
  assert.deepEqual(titles(stepsForLevel(fighter, 2, {otherLevels: 3, origins: [tiefling]})), ["Abyssal Tiefling:Hold Person"],
    "a multiclass level that makes the character 5th level");
  assert.deepEqual(titles(stepsForLevel(tiefling, 0, {otherLevels: 4})), [":size", ":Traits", ":Poison Spray", ":Ray of Sickness"],
    "added to a 4th-level character: every level up to 4th");
});

test("recorded damage and condition traits are rules: a Dwarf's Resistance to Poison, a Dragonborn's chosen one", async () => {
  const {trainingRuleElements} = await import("../module/helpers/level-up.mjs");
  const {damageProfileFromRuleElements, conditionImmunitiesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const rules = trainingRuleElements(["skills:ath", "dr:poison", "di:fire", "dv:cold", "ci:frightened", "dr:*", "languages:dwarvish"]);
  assert.deepEqual(rules.map(rule => rule.type), ["GrantResistance", "GrantImmunity", "GrantVulnerability", "ConditionImmunity"]);
  const profile = damageProfileFromRuleElements([{ruleElements: rules}]);
  assert.deepEqual([profile.resistances, profile.immunities, profile.vulnerabilities].map(entries => entries.flatMap(entry => entry.damageTypes)),
    [["poison"], ["fire"], ["cold"]]);
  assert.deepEqual(conditionImmunitiesFromRuleElements([{ruleElements: rules}]), ["frightened"]);
});

test("a spell choice (Magic Initiate): one option per spell on its lists at its level, its Items together; not one it has", async () => {
  const {spellChoiceOptions} = await import("../module/helpers/level-up.mjs");
  const spell = (uuid, name, id, spellLevel, spellLists) => ({uuid: uuid.includes(".") ? uuid : `Compendium.srd.Item.${uuid}`, name, flags: {wildpath: {source: {id}}},
    system: {definition: {metadata: {spellLevel, spellLists}}}});
  const entries = [spell("a", "Produce Flame (Cast)", "flame", 0, ["druid"]), spell("b", "Produce Flame (Hurl Fire)", "flame", 0, ["druid"]),
    spell("c", "Fire Bolt", "bolt", 0, ["sorcerer", "wizard"]), spell("d", "Eldritch Blast", "blast", 0, ["warlock"]),
    spell("e", "Bless", "bless", 1, ["cleric"]), {uuid: "f", name: "Alert", flags: {wildpath: {source: {id: "alert"}}}}];
  const pool = {spellLists: ["cleric", "druid", "wizard"], spellLevel: 0};
  assert.deepEqual(spellChoiceOptions(entries, pool, new Set()), [{value: "Compendium.srd.Item.c", label: "Fire Bolt"},
    {value: "Compendium.srd.Item.a,Compendium.srd.Item.b", label: "Produce Flame"}]);
  assert.deepEqual(spellChoiceOptions(entries, pool, new Set(["Compendium.srd.Item.b"])), [{value: "Compendium.srd.Item.c", label: "Fire Bolt"}], "it has Produce Flame");
  assert.deepEqual(spellChoiceOptions(entries, {...pool, spellLevel: 1}, new Set()), [{value: "Compendium.srd.Item.e", label: "Bless"}]);
  const copies = [spell("Compendium.srd.Item.x", "Fire Bolt", "bolt", 0, ["wizard"]), spell("Compendium.phb.Item.y", "Fire Bolt", "bolt", 0, ["wizard"])];
  assert.deepEqual(spellChoiceOptions(copies, pool, new Set()), [{value: "Compendium.srd.Item.x", label: "Fire Bolt"}], "the first package's copy");
});

test("a recorded choice (adept:fire) is plain data: its feat's own rules read it ({training:adept})", async () => {
  const {trainingRuleElements, mergeTraining, withRecordedChoices} = await import("../module/helpers/level-up.mjs");
  assert.deepEqual(trainingRuleElements(["adept:fire"]), [], "no rule of its own: the feat's rules name it");
  const system = {};
  mergeTraining(system, ["adept:fire"]);
  assert.deepEqual(system, {training: {}}, "not a proficiency");
  const dice = {schemaVersion: 1, id: "dice", type: "DamageDieMinimum", data: {domains: ["damage.spell"], minimum: 2, damageTypes: ["{training:adept}"]}};
  const other = {schemaVersion: 1, id: "other", type: "Modifier", data: {domain: "ac", value: 1}};
  assert.deepEqual(withRecordedChoices([dice, other], ["adept:fire", "skills:arcana"]),
    [{...dice, data: {...dice.data, damageTypes: ["fire"]}}, other], "its recorded type fills the list; another rule is untouched");
  assert.deepEqual(withRecordedChoices([dice, other], []), [other], "nothing recorded: the rule is dropped, never 'every type'");
  assert.deepEqual(withRecordedChoices([dice], ["adept:*"]), [], "a pending choice is not a choice");
  // A homebrew kind, nested: every value it records.
  const storm = {id: "storm", type: "RollOutcome", data: {outcome: "ignore-resistance", domains: ["damage"], damageTypes: ["{training:storm}", "acid"]}};
  assert.deepEqual(withRecordedChoices([storm], ["storm:lightning", "storm:thunder"])[0].data.damageTypes, ["lightning", "thunder", "acid"]);
});

test("a choice's options group by source: a rune's Invoke and Inscribe Items are one option", async () => {
  const {groupedOptions} = await import("../module/helpers/level-up.mjs");
  const source = {a: "cloud", b: "cloud", c: "fire", d: null};
  assert.deepEqual(groupedOptions(["a", "c", "b", "d"], uuid => source[uuid]), ["a,b", "c", "d"]);
});

test("an ability increase raises the stored score: a Belt's or an Ioun Stone's raise is not written into it", async () => {
  // Only the globals needed to import the level-up dialog (it imports the real Actor class).
  globalThis.Actor ??= class {};
  globalThis.foundry ??= {documents: {Combat: class {}, Combatant: class {}}, data: {fields: {}, ActiveEffectTypeDataModel: class {}}};
  globalThis.foundry.utils = {escapeHTML: value => String(value), mergeObject: (original, other) => Object.assign(original, other)};
  const answers = [];
  globalThis.foundry.applications = {api: {DialogV2: {wait: async () => answers.shift()}}};
  globalThis.game = {i18n: {localize: key => key, format: key => key}, packs: [], settings: {get: () => false}, items: {fromCompendium: data => data}};
  globalThis.CONFIG = {WILDPATH: {ABILITIES: {}, SKILLS: {}}};
  const {levelUp} = await import("../module/applications/level-up.mjs");
  // Might 14 stored, 21 with a Belt of Giant Strength; Agility 12 stored, 14 with an Ioun Stone; Presence 20.
  const written = [];
  const actor = {name: "Hero", items: {filter: () => []}, getActiveTokens: () => [], toObject: () => ({system: {pools: []}}),
    update: async data => { written.push(data); },
    system: {abilities: {might: {base: 14, value: 21}, agility: {base: 12, value: 14}, presence: {base: 20, value: 20}},
      resources: {health: {base: 10, value: 10}}}};
  const feat = {id: "asi", name: "Ability Score Improvement", type: "feature", update: async () => {},
    system: {advancement: [{type: "improvement", level: 0, fixed: {agility: 1}, abilities: ["might", "presence"], points: 2, cap: 2}]}};
  const form = new FormData();
  form.set("s0.might", "1");
  form.set("s0.presence", "1");
  answers.push(form);
  assert.equal(await levelUp(actor, feat, {level: 0}), true);
  assert.deepEqual(written, [{"system.abilities.might.value": 15, "system.abilities.agility.value": 13}],
    "the stored scores raised; Presence stays at its 20 maximum");
});
