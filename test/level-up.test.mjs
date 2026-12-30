import {test} from "node:test";
import assert from "node:assert/strict";
import {LANGUAGES, TOOLS, WEAPONS, advancementProblems, choiceOptions, groupedOptions, hitPointsForLevel, improvementUpdates, levelSteps, mergeTraining,
  multiclassShortfalls, pointBuySpent, poolOptions, sourceGate, spellChoiceOptions, stepsForLevel, toolKey, trainingRuleElements, traitUpdates,
  unmetPrerequisites, usesPool, withRecordedChoices} from "../module/helpers/level-up.mjs";

/** V14's Document#clone, as far as a level-up reads it: the maximum is the base it is given. */
const copied = ({system}) => ({system: {resources: {health: {max: system.resources.health.base}}}});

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
  assert.deepEqual(improvementUpdates({agility: 2, might: 1}, system), {"system.abilities.agility.value": 20, "system.abilities.might.value": 16},
    "a point past the maximum is not spent: the next ability has it");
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
  assert.deepEqual(poolOptions(["languages:standard:*"], {skills: []}), LANGUAGES.standard.map(language => `languages:${language}`));
  assert.equal(poolOptions(["languages:*"], {skills: []}).length, LANGUAGES.standard.length + LANGUAGES.rare.length);
  assert.ok(poolOptions(["languages:rare:*"], {skills: []}).includes("languages:cant"));
  const system = {skills: {}, abilities: {}, training: {languages: ["common"]}};
  mergeTraining(system, ["languages:elvish", "languages:common"]);
  assert.deepEqual(system.training.languages, ["common", "elvish"]);
});

test("source gates: the core books by their rules, other local books as supplements, UA by name, the rest third-party", async () => {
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
  const pool = ["Compendium.x.Item.archery", "Compendium.x.Item.defense", "Compendium.x.Item.dueling"];
  const items = [{id: "a", name: "Archery", system: {active: true}, _stats: {compendiumSource: "Compendium.x.Item.archery"}},
    {id: "d", name: "Defense", system: {active: false}, _stats: {compendiumSource: "Compendium.x.Item.defense"}},
    {id: "r", name: "Rope", system: {active: true}, _stats: {compendiumSource: null}}];
  assert.deepEqual(choiceOptions(pool, items), {options: ["Compendium.x.Item.defense", "Compendium.x.Item.dueling"],
    owned: [{id: "a", name: "Archery"}]}, "a replaced (inactive) Defense may be picked again");
});

test("prerequisites: a feat's level and abilities, training, spellcasting, a class level, what it has; text is not checked", async () => {
  const facts = {level: 4, classLevels: {fighter: 4}, abilities: {might: 12, agility: 14}, training: {armor: ["light", "medium"], weapons: ["simple"]},
    spellcasting: false, identifiers: new Set(["fighting-style", "alert"])};
  assert.deepEqual(unmetPrerequisites({level: 4, abilities: [{ability: "might", min: 13}, {ability: "agility", min: 13}]}, facts), [], "Dexterity 14");
  assert.deepEqual(unmetPrerequisites({training: {armor: "heavy"}}, facts), ["training"], "Heavy Armor Master");
  assert.deepEqual(unmetPrerequisites({training: {weapons: "martial"}}, facts), ["training"]);
  assert.deepEqual(unmetPrerequisites({spellcasting: true}, facts), ["spellcasting"]);
  assert.deepEqual(unmetPrerequisites({classLevel: {class: "warlock", min: 5}}, facts), ["classLevel"]);
  assert.deepEqual(unmetPrerequisites({items: ["fighting-style"]}, facts), [], "a Fighting Style feat");
  assert.deepEqual(unmetPrerequisites({}, facts, {identifier: "alert"}), ["repeatable"], "it has Alert already");
  // An option chosen earlier: an Item, any one of several, or a recorded pick.
  const chose = {...facts, identifiers: new Set(["giant-mark", "adept:fire"])};
  const unmet = items => unmetPrerequisites({items}, chose);
  assert.deepEqual([unmet([["storm-mark", "giant-mark"]]), unmet(["adept:fire"]), unmet(["giant-mark", ["adept:cold", "adept:fire"]])], [[], [], []]);
  assert.deepEqual([unmet([["storm-mark", "sea-mark"]]), unmet(["adept:cold"]), unmet(["storm-mark", ["giant-mark"]])], [["items"], ["items"], ["items"]]);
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
  const {damageProfileFromRuleElements, conditionImmunitiesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const rules = trainingRuleElements(["skills:ath", "dr:poison", "di:fire", "dv:cold", "ci:frightened", "dr:*", "languages:dwarvish"]);
  assert.deepEqual(rules.map(rule => rule.type), ["GrantResistance", "GrantImmunity", "GrantVulnerability", "ConditionImmunity"]);
  const profile = damageProfileFromRuleElements([{ruleElements: rules}]);
  assert.deepEqual([profile.resistances, profile.immunities, profile.vulnerabilities].map(entries => entries.flatMap(entry => entry.damageTypes)),
    [["poison"], ["fire"], ["cold"]]);
  assert.deepEqual(conditionImmunitiesFromRuleElements([{ruleElements: rules}]), ["frightened"]);
});

test("a spell choice (Magic Initiate): one option per spell on its lists at its level, its Items together; not one it has", async () => {
  const spell = (uuid, name, id, spellLevel, spellLists) => ({uuid: uuid.includes(".") ? uuid : `Compendium.srd.Item.${uuid}`, name, flags: {wildpath: {source: {id}}},
    system: {definition: {metadata: {spellLevel, spellLists}}}});
  const entries = [spell("a", "Produce Flame (Cast)", "flame", 0, ["druid"]), spell("b", "Produce Flame (Hurl Fire)", "flame", 0, ["druid"]),
    spell("c", "Fire Bolt", "bolt", 0, ["sorcerer", "wizard"]), spell("d", "Eldritch Blast", "blast", 0, ["warlock"]),
    spell("e", "Bless", "bless", 1, ["cleric"]), {uuid: "f", name: "Alert", flags: {wildpath: {source: {id: "alert"}}}}];
  const pool = {spellLists: ["cleric", "druid", "wizard"], spellLevel: 0};
  assert.deepEqual(spellChoiceOptions(entries, pool, new Set()), [{value: "Compendium.srd.Item.c", label: "Fire Bolt", level: 0},
    {value: "Compendium.srd.Item.a,Compendium.srd.Item.b", label: "Produce Flame", level: 0}]);
  assert.deepEqual(spellChoiceOptions(entries, pool, new Set(["Compendium.srd.Item.b"])), [{value: "Compendium.srd.Item.c", label: "Fire Bolt", level: 0}], "it has Produce Flame");
  assert.deepEqual(spellChoiceOptions(entries, {...pool, spellLevel: 1}, new Set()), [{value: "Compendium.srd.Item.e", label: "Bless", level: 1}]);
  const copies = [spell("Compendium.srd.Item.x", "Fire Bolt", "bolt", 0, ["wizard"]), spell("Compendium.phb.Item.y", "Fire Bolt", "bolt", 0, ["wizard"])];
  assert.deepEqual(spellChoiceOptions(copies, pool, new Set()), [{value: "Compendium.srd.Item.x", label: "Fire Bolt", level: 0}], "the first package's copy");
  // A class's spells: every level up to its highest slot, with the spell's Item by hand, not a magic item's casting of it.
  const move = castBy => ({uuid: `Compendium.srd.Item.move${castBy ?? ""}`, name: "Moonbeam (Move)", flags: {wildpath: {source: {id: "moon", type: "spell", ...(castBy ? {castBy} : {})}}}});
  const leveled = [move(), move("Wand"), spell("m", "Moonbeam", "moon", 2, ["druid"]), spell("g", "Goodberry", "berry", 1, ["druid"]),
    spell("s", "Call Lightning", "storm", 3, ["druid"]), ...entries];
  assert.deepEqual(spellChoiceOptions(leveled, {spellLists: ["druid"], maxSpellLevel: 2}, new Set()), [{value: "Compendium.srd.Item.g", label: "Goodberry", level: 1},
    {value: "Compendium.srd.Item.m,Compendium.srd.Item.move", label: "Moonbeam", level: 2}]);
});

test("a spell and a cantrip made in the Builder are offered, each on its own", async () => {
  const {applyActionTemplate, builderIssues, builderToDefinition} = await import("../module/helpers/action-builder.mjs");
  const build = (name, ...steps) => {
    const definition = steps.reduce((stored, values) => builderToDefinition(values, stored).definition, applyActionTemplate({id: name}, "areaSave"));
    return {uuid: `Compendium.world.homebrew.Item.${name}`, name, system: {definition}};
  };
  const lists = {basics: {spellLists: "wizard, sorcerer"}};
  const lance = build("Frost Lance", lists, {slot: {level: 1}});
  const spark = build("Spark", {basics: {cantrip: true, spellLists: "wizard"}});
  const orb = build("Orb", {slot: {level: 3}}, lists);
  assert.deepEqual([lance, spark, orb].map(entry => entry.system.definition.metadata), [{spellLists: ["wizard", "sorcerer"], spellLevel: 1},
    {spellLists: ["wizard"], spellLevel: 0}, {spellLists: ["wizard", "sorcerer"], spellLevel: 3}]);
  const offered = pool => spellChoiceOptions([lance, spark, orb], {spellLists: ["wizard"], ...pool}, new Set()).map(option => [option.value, option.level]);
  assert.deepEqual(offered({maxSpellLevel: 3}), [[lance.uuid, 1], [orb.uuid, 3]]);
  assert.deepEqual(offered({spellLevel: 0}), [[spark.uuid, 0]]);
  // Made before the field: its slot is set, its level is not. One edit of its lists gives it both.
  const old = {...lance.system.definition, metadata: {}};
  assert.deepEqual(builderToDefinition(lists, old).definition.metadata, {spellLists: ["wizard", "sorcerer"], spellLevel: 1});
  // On a monster, with no slot, it keeps its level; no longer a cantrip, it has none until a slot gives one.
  assert.equal(builderToDefinition({slot: {level: ""}}, lance.system.definition).definition.metadata.spellLevel, 1);
  const unticked = builderToDefinition({basics: {cantrip: false}}, spark.system.definition).definition;
  assert.deepEqual(unticked.metadata, {spellLists: ["wizard"]});
  assert.deepEqual([spark, {system: {definition: unticked}}].map(entry => builderIssues(entry.system.definition).map(issue => issue.key)), [[], ["NoSpellLevel"]]);
});

test("a renamed copy of a compendium spell in the world's compendium is offered beside it; a same-named copy or a book's other name is not", async () => {
  const spell = (pack, name, spellLevel=3, id="ball") => ({uuid: `Compendium.${pack}.Item.${name}`, name, flags: {wildpath: {source: {id, type: "spell"}}},
    system: {definition: {metadata: {spellLevel, spellLists: ["wizard"]}}}});
  const labels = entries => spellChoiceOptions(entries, {spellLists: ["wizard"], maxSpellLevel: 3}, new Set()).map(option => option.label);
  const srd = spell("wildpath.srd-items", "Fireball");
  const frost = spell("world.homebrew", "Frostball", 2);
  for ( const entries of [[srd, frost], [frost, srd]] ) assert.deepEqual(labels(entries), ["Frostball", "Fireball"]);
  assert.equal(labels([srd, spell("world.homebrew", "Fireball"), spell("world.homebrew", "Fireball (Cold)")]).length, 1);
  assert.deepEqual(labels([spell("wildpath.srd-items", "Acid Arrow"), spell("wildpath-phb.items", "Melf's Acid Arrow")]), ["Acid Arrow"]);
  const parts = [spell("world.homebrew", "Frostball (Cast)"), spell("world.homebrew", "Frostball (Burst)"),
    {uuid: "Compendium.world.homebrew.Item.move", name: "Frostball (Move)", flags: {wildpath: {source: {id: "ball", type: "spell"}}}}];
  assert.deepEqual(spellChoiceOptions([srd, ...parts], {spellLists: ["wizard"], maxSpellLevel: 3}, new Set()).map(option => option.value),
    [srd.uuid, parts.map(part => part.uuid).join(",")], "its Items are one option");
});

test("a recorded choice (adept:fire) is plain data: its feat's own rules read it ({training:adept})", async () => {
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
  // `other` was read above and is known to name no choice; changed, it is a new object, read again.
  assert.deepEqual(withRecordedChoices([{...other, data: {domains: ["{training:storm}"]}}], ["storm:ac"])[0].data.domains, ["ac"]);
});

test("a choice's options group by source: a rune's Invoke and Inscribe Items are one option", async () => {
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
  const actor = {name: "Hero", items: {filter: () => []}, getActiveTokens: () => [], clone: copied, toObject: () => ({system: {pools: []}, items: []}),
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

test("the ability points window counts only points a score has room for, and confirms once no more fit", async () => {
  const {levelUp} = await import("../module/applications/level-up.mjs");
  /** The inputs' maxima, and whether OK is open once `typed` is typed. */
  const window = async (scores, typed, entry={}) => {
    let result = null;
    const {DialogV2} = globalThis.foundry.applications.api;
    DialogV2.wait = async ({content, render}) => {
      const inputs = [...content.matchAll(/name="s0\.(\w+)" value="0" min="0" max="(\d+)"/gu)].map(([, ability, max]) => ({ability, max, value: "0"}));
      const group = {dataset: {points: /data-points="(\d+)"/u.exec(content)[1]}, querySelector: () => null, querySelectorAll: () => inputs, closest: () => group};
      const ok = {disabled: false};
      let change = null;
      render(null, {element: {querySelector: () => ({addEventListener: (_type, check) => { change = check; }, querySelector: selector => (selector.startsWith("button") ? ok : null),
        querySelectorAll: selector => ((selector === "[data-points]") ? [group] : [])})}});
      for ( const input of inputs ) input.value = String(typed[input.ability] ?? 0);
      change({target: {name: ""}});
      result = [inputs.map(({max}) => Number(max)), !ok.disabled];
      return null;
    };
    const abilities = Object.fromEntries(Object.entries(scores).map(([key, value]) => [key, {value}]));
    await levelUp({name: "Hero", items: {filter: () => []}, system: {abilities, resources: {health: {base: 10, value: 10}}}},
      {id: "asi", name: "Feat", type: "feature", system: {advancement: [{type: "improvement", level: 0, abilities: Object.keys(scores), points: 2, cap: 2, ...entry}]}}, {level: 0});
    return result;
  };
  assert.deepEqual(await window({might: 19, agility: 14}, {might: 2}), [[1, 2], false], "one of the two would be lost");
  assert.deepEqual(await window({might: 19, agility: 14}, {might: 1, agility: 1}), [[1, 2], true]);
  assert.deepEqual(await window({might: 14, agility: 14}, {might: 2}, {fixed: {might: 5}}), [[1, 2], false], "after the step's fixed raise");
  assert.deepEqual(await window({might: 19, agility: 22}, {}), [[1, 0], false]);
  assert.deepEqual(await window({might: 19, agility: 22}, {might: 1}), [[1, 0], true], "no more fits");
  assert.deepEqual(await window({might: 20, agility: 22}, {}), [[0, 0], true], "nothing fits");
  assert.deepEqual(await window({}, {}, {feat: true}), [[], false], "only a feat to take: still asked for");
});

const srdClass = async name => {
  const fs = await import("node:fs");
  const file = fs.readdirSync("packs/_source/srd-classes").find(entry => entry.startsWith(`${name}-`));
  return JSON.parse(fs.readFileSync(`packs/_source/srd-classes/${file}`, "utf8"));
};

test("a casting class's level asks for its cantrips and spells, from its own list up to its highest slot", async () => {
  const asked = (item, level, options) => stepsForLevel(item, level, options).filter(step => ["cantrips", "spells"].includes(step.kind))
    .map(({kind, entry}) => [kind, entry.count, entry.pool.spellLists.join(), entry.pool.maxSpellLevel ?? entry.pool.spellLevel]);
  const wizard = await srdClass("wizard");
  assert.deepEqual(asked(wizard, 1), [["cantrips", 3, "wizard", 0], ["spells", 6, "wizard", 1]], "a spellbook of six");
  assert.deepEqual(asked(wizard, 2), [["spells", 2, "wizard", 1]]);
  assert.deepEqual(asked(wizard, 3), [["spells", 2, "wizard", 2]], "2nd-level slots");
  assert.deepEqual(asked(wizard, 1, {original: false, otherLevels: 8}), asked(wizard, 1), "a multiclass Wizard 1 learns as a Wizard 1");
  assert.deepEqual(asked(await srdClass("cleric"), 1), [["cantrips", 3, "cleric", 0], ["spells", 4, "cleric", 1]]);
  assert.deepEqual(asked(await srdClass("paladin"), 1), [["spells", 2, "paladin", 1]], "no cantrips");
  assert.deepEqual(asked(await srdClass("paladin"), 6), [], "its table does not rise");
  assert.deepEqual(asked(await srdClass("warlock"), 5), [["cantrips", 0, "warlock", 0], ["spells", 1, "warlock", 3]], "Pact Magic's slot level; one cantrip may be replaced");
  assert.deepEqual(asked(await srdClass("fighter"), 1), []);
  const {cantrips, spellbook, ...spellcasting} = wizard.system.spellcasting;
  assert.deepEqual(asked({...wizard, system: {...wizard.system, spellcasting}}, 1), [["spells", 4, "wizard", 1]], "a class Item from before: its prepared spells");
});

/** The level-up dialog on a new level 1 caster, with the globals it needs: its shown content, and what it creates. */
async function casterLevelUp(answer, more=[]) {
  const uuid = id => `Compendium.x.Item.${id}`;
  const spell = (id, level) => ({uuid: uuid(id), name: id, type: "action", flags: {wildpath: {source: {id, type: "spell"}}},
    system: {definition: {tags: ["spell"], configuration: level ? [{id: "spell-slot"}] : [], metadata: {spellLevel: level, spellLists: ["mage"]}}}});
  const entries = [spell("spark", 0), spell("a", 1), spell("b", 1), spell("c", 1), spell("given", 1), spell("far", 2)];
  globalThis.Actor ??= class {};
  globalThis.foundry ??= {documents: {Combat: class {}, Combatant: class {}}, data: {fields: {}, ActiveEffectTypeDataModel: class {}}};
  globalThis.foundry.utils = {escapeHTML: value => String(value), randomID: () => crypto.randomUUID(), mergeObject: (original, other) => {
    const merged = structuredClone(original);
    for ( const [path, value] of Object.entries(other) ) {
      const keys = path.split(".");
      keys.slice(0, -1).reduce((at, key) => (at[key] ??= {}), merged)[keys.at(-1)] = value;
    }
    return merged;
  }};
  let content = "";
  let fields = [];
  globalThis.foundry.applications = {api: {DialogV2: {wait: async config => { content = config.content; return answer; }}}};
  globalThis.game = {i18n: {localize: key => key, format: key => key}, settings: {get: () => true}, items: {fromCompendium: data => data},
    packs: [{documentName: "Item", metadata: {packageName: "x"}, getIndex: async options => { fields = options.fields; return entries; }}]};
  globalThis.fromUuid = async id => entries.find(entry => entry.uuid === id);
  globalThis.fromUuidSync = () => null;
  globalThis.CONFIG = {WILDPATH: {ABILITIES: {}, SKILLS: {}}};
  const {levelUp} = await import("../module/applications/level-up.mjs");
  const mage = {id: "mage", name: "Mage", type: "class", flags: {}, update: async changes => { mage.flags.wildpath = {levelUps: changes["flags.wildpath.levelUps"]}; }, system: {identifier: "mage", levels: 1, hitDie: 6,
    spellcasting: {progression: "full", ability: "wits", prepared: [2], cantrips: [1], spellbook: [3]},
    advancement: [{type: "grant", level: 1, items: [uuid("given")]}, ...more]}};
  const created = [];
  const actor = {name: "Hero", items: {filter: fn => [mage, ...created].filter(fn)}, getActiveTokens: () => [], clone: copied, toObject: () => ({system: {pools: []}, items: []}),
    update: async () => {}, system: {abilities: {}, resources: {health: {base: 0, value: 0}}},
    createEmbeddedDocuments: async (_type, data) => { created.push(...data); return data; }};
  assert.equal(await levelUp(actor, mage, {level: 1}), true);
  return {content, fields, created: created.map(item => [item.name, item.flags.wildpath.grantedBy ?? null, item.system.prepared ?? null])};
}

test("spells picked at level-up are the creature's own; those past what it prepares arrive unprepared", async () => {
  const form = new FormData();
  form.append("s1", "Compendium.x.Item.spark");
  for ( const id of ["a", "b", "c"] ) form.append("s2", `Compendium.x.Item.${id}`);
  const {content, created} = await casterLevelUp(form);
  assert.deepEqual(created, [["given", "mage", null], ["spark", null, null], ["a", null, null], ["b", null, null], ["c", null, false]]);
  const offered = [...content.matchAll(/name="(s\d)" value="Compendium\.x\.Item\.(\w+)"/gu)].map(match => `${match[1]}:${match[2]}`);
  assert.deepEqual(offered, ["s1:spark", "s2:a", "s2:b", "s2:c"], "not the spell this level grants, nor one above its slots");
});

/** The SRD Items and classes by uuid, read once; srdCreature copies what it uses. */
let srdDocuments = null;
/** A creature with an SRD class a level below `level` and the SRD Items `held` it picked itself, and the globals to level it up. */
async function srdCreature(name, {level, held=[], training={}}) {
  await casterLevelUp(new FormData());
  const {readdirSync, readFileSync} = await import("node:fs");
  const documents = srdDocuments ??= new Map(["srd-items", "srd-classes"].flatMap(pack => readdirSync(`packs/_source/${pack}`).map(file => {
    const data = JSON.parse(readFileSync(`packs/_source/${pack}/${file}`, "utf8"));
    return [`Compendium.wildpath.${pack}.Item.${data._id}`, data];
    // By id, as a compendium's index is: a weapon's two-handed form can stand before it.
  }).sort(([a], [b]) => (a < b ? -1 : 1))));
  const uuidOf = wanted => [...documents].find(([, data]) => data.name === wanted)[0];
  const items = [];
  const own = (data, id) => {
    const item = {...structuredClone(data), id: id ?? `${data.name}-${items.length}`};
    item.update = async changes => Object.assign(item, globalThis.foundry.utils.mergeObject({...item, update: undefined}, changes), {update: item.update});
    items.push(item);
    return item;
  };
  globalThis.game.settings.get = () => false;
  globalThis.game.items.fromCompendium = data => ({...structuredClone(data), _stats: {compendiumSource: `Compendium.wildpath.${
    ["class", "subclass"].includes(data.type) ? "srd-classes" : "srd-items"}.Item.${data._id}`}});
  globalThis.game.packs = [{documentName: "Item", metadata: {packageName: "wildpath"}, getIndex: async () => [...documents].map(([uuid, data]) => ({uuid, ...data}))}];
  globalThis.fromUuid = async uuid => documents.get(uuid);
  const classData = [...documents.values()].find(data => (data.type === "class") && (data.name === name));
  const classItem = own({...classData, system: {...classData.system, levels: level - 1}});
  for ( const wanted of held ) own(globalThis.game.items.fromCompendium(documents.get(uuidOf(wanted))));
  globalThis.ui = {notifications: {warned: [], warn(message) { this.warned.push(message); }}};
  globalThis.foundry.applications.instances = new Map();
  const actor = {uuid: "Actor.hero", name: "Hero", items: {filter: fn => items.filter(fn)}, getActiveTokens: () => [], clone: copied, toObject: () => ({system: {pools: []}, items: []}),
    system: {abilities: {}, training, resources: {health: {base: 0, value: 0}}},
    update: async changes => {
      for ( const field of ["base", "value"] ) actor.system.resources.health[field] = changes[`system.resources.health.${field}`] ?? actor.system.resources.health[field];
    },
    createEmbeddedDocuments: async (_type, data, {keepId}={}) => data.map(entry => own(entry, keepId ? entry._id : undefined))};
  return {actor, classItem, items, uuidOf};
}

/** That creature leveled up to `level`: its Items by name, given by whom. */
async function srdLevelUp(name, {level, held=[], picks={}, traits=[], training={}}) {
  const {actor, classItem, items, uuidOf} = await srdCreature(name, {level, held, training});
  const form = new FormData();
  for ( const [kind, wanted] of Object.entries(picks) ) form.append(`s${stepsForLevel(classItem, level).findIndex(step => step.kind === kind)}`, uuidOf(wanted));
  // Each trait picked where its choice is offered: the first box with its key.
  const answers = [content => {
    for ( const key of traits ) form.append(content.split(`" value="${key}"`)[0].split('name="').at(-1), key);
    return form;
  }];
  let content = "";
  globalThis.foundry.applications.api.DialogV2.wait = async config => { content ||= config.content; return answers.shift()?.(config.content) ?? new FormData(); };
  const {levelUp} = await import("../module/applications/level-up.mjs");
  const {preparedSpellCount} = await import("../module/helpers/spellcasting.mjs");
  assert.equal(await levelUp(actor, classItem, {level}), true);
  return {copies: wanted => items.filter(item => item.name === wanted).map(item => [items.find(({id}) => id === item.flags?.wildpath?.grantedBy)?.name ?? null,
    item.system.prepared !== false]), prepared: preparedSpellCount(items), content, training: classItem.flags?.wildpath?.training ?? []};
}

test("a picked spell the class gives later becomes the given one, no longer counted as prepared; a feature is still added", async () => {
  const {copies, prepared} = await srdLevelUp("Paladin", {level: 2, held: ["Divine Smite", "Divine Smite (Undead or Fiend)", "Fighting Style", "Bless"]});
  assert.deepEqual([copies("Divine Smite"), copies("Divine Smite (Undead or Fiend)"), copies("Bless")],
    [[["Paladin", true]], [["Paladin", true]], [[null, true]]]);
  assert.equal(prepared, 1, "Bless alone");
  assert.deepEqual(copies("Fighting Style"), [[null, true], ["Paladin", true]], "only spells are taken over");
});

test("a spell picked in the dialog that chooses the subclass giving it is not given twice", async () => {
  const {copies, prepared} = await srdLevelUp("Cleric", {level: 3, held: ["Bless"], picks: {subclass: "Life Domain", spells: "Aid"}});
  assert.deepEqual(["Aid", "Bless", "Cure Wounds"].map(copies), Array(3).fill([["Life Domain", true]]));
  assert.equal(prepared, 0);
});

test("undoing a level: what it gave goes, a spell it took over is picked again, and a replaced Item comes back", async () => {
  const {levelUp, undoLevel} = await import("../module/applications/level-up.mjs");
  const cases = [
    {name: "Cleric", level: 3, held: ["Bless"], picks: {subclass: "Life Domain", spells: "Aid"}, gives: ["Life Domain", "Aid", "Cure Wounds"]},
    {name: "Fighter", level: 4, held: ["Defense"], picks: {choice: "Archery"}, replaces: "Defense", gives: ["Archery"]}];
  for ( const {name, level, held, picks, replaces, gives} of cases ) {
    const {actor, classItem, items, uuidOf} = await srdCreature(name, {level, held});
    Object.assign(items.at(-1).system, {prepared: false});
    actor.items.get = id => items.find(item => item.id === id);
    actor.deleteEmbeddedDocuments = async (_type, ids) => { for ( const id of ids ) items.splice(items.findIndex(item => item.id === id), 1); };
    globalThis.foundry.applications.api.DialogV2.confirm = async () => true;
    const shown = () => items.map(item => [item.name, item.system.levels ?? null, item.system.active !== false, item.system.prepared,
      item.flags.wildpath.grantedBy ?? null, item.flags.wildpath.replaced ?? null, item.flags.wildpath.training ?? []]);
    const before = shown();
    const form = new FormData();
    for ( const [kind, wanted] of Object.entries(picks) ) {
      const at = stepsForLevel(classItem, level).findIndex(step => step.kind === kind);
      form.append(`s${at}`, uuidOf(wanted));
      if ( replaces ) form.append(`s${at}.replace`, items.find(item => item.name === replaces).id);
    }
    const answers = [form];
    globalThis.foundry.applications.api.DialogV2.wait = async () => answers.shift() ?? new FormData();
    assert.equal(await levelUp(actor, classItem, {level}), true);
    for ( const wanted of gives ) assert.ok(items.some(item => item.name === wanted), wanted);
    if ( replaces ) assert.equal(items.find(item => item.name === replaces).system.active, false);
    else assert.equal(items.find(item => item.name === "Bless").flags.wildpath.grantedBy !== undefined, true);
    assert.equal(await undoLevel(actor, classItem), true);
    assert.deepEqual(shown(), before, name);
  }
});

test("a level's new slots, uses and Hit Die of a pool already owned are there to spend, and undoing the level takes them back", async () => {
  const {raisedPools} = await import("../module/helpers/level-up.mjs");
  assert.deepEqual(raisedPools([{id: "slot", value: 1}, {id: "same", value: 0}, {id: "new", value: 2}, {id: "gone", value: 1}],
    {slot: 2, same: 3, gone: 1}, {slot: 4, same: 3, new: 2}), {pools: [{id: "slot", value: 3}, {id: "same", value: 0}, {id: "new", value: 2}, {id: "gone", value: 1}],
    added: [{id: "slot", value: 2}]}, "one spent stays spent");
  const {deriveClassData, spellSlotPoolId} = await import("../module/helpers/spellcasting.mjs");
  const {levelUp, undoLevel} = await import("../module/applications/level-up.mjs");
  const {actor, classItem, items} = await srdCreature("Wizard", {level: 2});
  // As the data model works them out: maxima from the class's level, a missing pool made full.
  const stored = [{id: "heroic-inspiration", value: 1, recovery: "none"}, {id: "attacks", value: 0, recovery: "turn"}];
  const maxima = () => {
    const {spellcasting, hitDice} = deriveClassData([{id: "wizard", level: classItem.system.levels, hitDie: 6, spellcasting: {progression: "full"}}]);
    return {...Object.fromEntries(spellcasting.slots.map((count, at) => [spellSlotPoolId(at + 1), count]).filter(([, count]) => count)), ...hitDice,
      "heroic-inspiration": 1 + classItem.system.levels, attacks: classItem.system.levels};
  };
  const settle = () => { for ( const [id, max] of Object.entries(maxima()) ) if ( !stored.some(pool => pool.id === id) ) stored.push({id, value: max, recovery: "longRest"}); };
  settle();
  stored.find(pool => pool.id === "spell-slot.1").value = 1;
  Object.defineProperty(actor.system, "pools", {get: () => stored.map(pool => ({...pool, max: maxima()[pool.id] ?? 0, value: Math.min(pool.value, maxima()[pool.id] ?? 0)}))});
  Object.assign(actor, {recordsSettled: async () => settle(), toObject: () => structuredClone({system: {pools: stored}, items: []}),
    getGrantedResources: () => [{id: "attacks", current: 0, maximum: 2}], deleteEmbeddedDocuments: async (_type, ids) => {
      for ( const id of ids ) items.splice(items.findIndex(item => item.id === id), 1); }});
  const {update} = actor;
  actor.update = async changes => { for ( const pool of changes["system.pools"] ?? [] ) stored.find(entry => entry.id === pool.id).value = pool.value; return update(changes); };
  const left = () => Object.fromEntries(actor.system.pools.filter(pool => pool.max).map(pool => [pool.id, `${pool.value}/${pool.max}`]));
  globalThis.foundry.applications.api.DialogV2.wait = async () => new FormData();
  globalThis.foundry.applications.api.DialogV2.confirm = async () => true;
  const start = left();
  assert.deepEqual(start, {"heroic-inspiration": "1/2", attacks: "0/1", "spell-slot.1": "1/2", "hit-die.d6": "1/1"});
  for ( const level of [2, 3] ) await levelUp(actor, classItem, {level});
  assert.deepEqual(left(), {"heroic-inspiration": "1/4", attacks: "0/3", "spell-slot.1": "3/4", "hit-die.d6": "3/3", "spell-slot.2": "2/2"}, "the one spent stays spent");
  for ( let level = 3; level > 1; level-- ) assert.equal(await undoLevel(actor, classItem), true);
  assert.deepEqual(left(), start);
});

test("a level lets a class replace one of its cantrips and spells, not one something gave it, and undoing the level brings them back", async () => {
  const {levelUp, undoLevel} = await import("../module/applications/level-up.mjs");
  const {actor, classItem, items, uuidOf} = await srdCreature("Bard", {level: 2, held: ["Vicious Mockery", "Light", "Charm Person", "Bane", "Sleep", "Faerie Fire"]});
  globalThis.game.settings.get = (_scope, key) => key !== "rollHitPoints";
  actor.items.get = id => items.find(item => item.id === id);
  actor.deleteEmbeddedDocuments = async (_type, ids) => { for ( const id of ids ) items.splice(items.findIndex(item => item.id === id), 1); };
  globalThis.foundry.applications.api.DialogV2.confirm = async () => true;
  const held = name => items.find(item => item.name === name);
  held("Light").flags.wildpath.grantedBy = "feat";
  const steps = stepsForLevel(classItem, 2);
  const at = kind => `s${steps.findIndex(step => step.kind === kind)}`;
  assert.deepEqual(stepsForLevel(classItem, 1).map(step => !!step.entry.replacement).includes(true), false, "nothing to replace at level 1");
  const form = new FormData();
  form.append(`${at("cantrips")}.replace`, held("Vicious Mockery").id);
  form.append(at("cantrips"), uuidOf("Mending"));
  form.append(`${at("spells")}.replace`, held("Bane").id);
  for ( const name of ["Healing Word", "Identify"] ) form.append(at("spells"), uuidOf(name));
  let content = "";
  globalThis.foundry.applications.api.DialogV2.wait = async config => { content ||= config.content; return form; };
  const before = items.map(item => [item.name, item.system.active !== false, item.system.prepared !== false]);
  assert.equal(await levelUp(actor, classItem, {level: 2}), true);
  const list = kind => content.split(`name="${at(kind)}.replace"`)[1].split("</select>")[0];
  assert.ok(list("cantrips").includes(">Vicious Mockery<") && !list("cantrips").includes("Light"));
  assert.deepEqual(["Bane", "Charm Person", "Vicious Mockery"].map(name => list("spells").includes(`>${name}<`)), [true, true, false]);
  assert.match(content, new RegExp(`<fieldset data-count="0" data-optional><legend>WILDPATH\\.LEVELUP\\.Step\\.cantrips.*?ReplaceOnly`, "su"));
  assert.deepEqual(["Bane", "Vicious Mockery", "Charm Person"].map(name => held(name).system.active !== false), [false, false, true]);
  assert.deepEqual(["Healing Word", "Identify", "Mending"].map(name => held(name).system.prepared !== false), [true, true, true], "Bane's place is free again");
  assert.equal(await undoLevel(actor, classItem), true);
  assert.deepEqual(items.map(item => [item.name, item.system.active !== false, item.system.prepared !== false]), before);
});

test("Expertise names a skill as the skills list does", async () => {
  const {actor, classItem} = await srdCreature("Bard", {level: 2});
  globalThis.CONFIG.WILDPATH.SKILLS = {"sleight-of-hand": {label: "Sleight of Hand"}};
  let content = "";
  globalThis.foundry.applications.api.DialogV2.wait = async config => { ({content} = config); return null; };
  await (await import("../module/applications/level-up.mjs")).levelUp(actor, classItem, {level: 2});
  assert.match(content, /value="expertise:sleight-of-hand"[^>]*> Sleight of Hand</u);
});

test("a replaced spell or cantrip needs another in its place before OK", async () => {
  const boxes = ["a", "b", "c"].map(value => ({value, name: "s0", dataset: {}, checked: false, defaultChecked: false, disabled: false}));
  const select = {value: "", required: false};
  const ok = {disabled: false};
  await casterLevelUp(new FormData());
  const {actor, classItem} = await srdCreature("Bard", {level: 2});
  let render = null;
  globalThis.foundry.applications.api.DialogV2.wait = async config => { ({render} = config); return null; };
  await (await import("../module/applications/level-up.mjs")).levelUp(actor, classItem, {level: 2});
  const told = {textContent: ""};
  globalThis.game.i18n.format = (key, data) => `${key.split(".").at(-1)} ${data.count}/${data.of}`;
  const group = {dataset: {count: "1", optional: ""}, querySelectorAll: () => boxes, querySelector: selector => ((selector === "[data-chosen]") ? told : select), closest: () => group};
  let change = null;
  const form = {addEventListener: (_type, check) => { change = check; }, querySelector: selector => (selector.startsWith("button") ? ok : null),
    querySelectorAll: selector => (selector === "[data-count]") ? [group] : selector.startsWith("input[type=checkbox]:checked") ? boxes.filter(box => box.checked) : []};
  render(null, {element: {querySelector: () => form}});
  assert.equal(ok.disabled, false, "both may be left");
  select.value = "old";
  change();
  assert.equal(ok.disabled, true);
  boxes[0].checked = true;
  change();
  assert.deepEqual([ok.disabled, boxes[1].disabled], [false, false], "one in its place, and the new one");
  assert.equal(told.textContent, "Chosen 1/2");
});

test("each step says how many of its choices are made: points, an option, a list; a feat taken asks for no points", async () => {
  const {actor, classItem} = await srdCreature("Bard", {level: 2});
  let render = null;
  globalThis.foundry.applications.api.DialogV2.wait = async config => { ({render} = config); return null; };
  await (await import("../module/applications/level-up.mjs")).levelUp(actor, classItem, {level: 2});
  globalThis.game.i18n.format = (key, data) => `${key.split(".").at(-1)} ${data.count}/${data.of}`;
  const step = (dataset, parts) => {
    const told = {};
    const group = {dataset, told, querySelector: selector => ((selector === "[data-chosen]") ? told : parts[selector] ?? null), querySelectorAll: selector => parts[`${selector}s`] ?? [], closest: () => group};
    return group;
  };
  const [feat, subclass, input] = [{value: ""}, {value: ""}, {value: "1", max: "2"}];
  const groups = {"[data-points]": step({points: "2"}, {select: feat, "input[type=number]s": [input]}), "[data-one]": step({}, {}), "[data-pick]": step({}, {select: subclass})};
  let change = null;
  const form = {addEventListener: (_type, check) => { change = check; }, querySelector: () => null, querySelectorAll: selector => (groups[selector] ? [groups[selector]] : [])};
  render(null, {element: {querySelector: () => form}});
  const told = () => Object.values(groups).map(group => group.told.textContent);
  assert.deepEqual(told(), ["Spent 1/2", "Chosen 0/1", "Chosen 0/1"]);
  feat.value = "alert";
  subclass.value = "life";
  change();
  assert.deepEqual(told(), ["", "Chosen 0/1", "Chosen 1/1"]);
});

test("a spell the subclass chosen in the same window always gives can't be picked, also when the subclass changes after the pick", async () => {
  const {actor, classItem, uuidOf} = await srdCreature("Cleric", {level: 3});
  // A book's copy of the subclass and of a spell it gives, beside the SRD's.
  const bookSpell = "Compendium.wildpath-book.items.Item.aid";
  const {fromUuid} = globalThis;
  const [srdPack] = globalThis.game.packs;
  const aid = await fromUuid(uuidOf("Aid"));
  const book = {uuid: "Compendium.wildpath-book.items.Item.life", name: "Book Domain", type: "subclass", flags: {wildpath: {source: {id: "life"}}},
    system: {classIdentifier: "cleric", advancement: [{type: "grant", level: 3, items: [bookSpell]}, {type: "grant", level: 5, items: [uuidOf("Bless")]}]}};
  globalThis.game.packs = [srdPack, {documentName: "Item", metadata: {packageName: "wildpath-book"}, getIndex: async () => [{...aid, uuid: bookSpell},
    {...await fromUuid(uuidOf("Silence")), uuid: "Compendium.wildpath-book.items.Item.silence"}, book]}];
  classItem.system.advancement.push({type: "grant", level: 3, items: ["Compendium.wildpath-book.items.Item.silence"]});
  globalThis.fromUuid = async uuid => (uuid === book.uuid) ? book : fromUuid(uuid);
  let config = null;
  globalThis.game.settings.get = () => true;
  globalThis.foundry.applications.api.DialogV2.wait = async asked => { config = asked; return null; };
  await (await import("../module/applications/level-up.mjs")).levelUp(actor, classItem, {level: 3});
  const gives = Object.fromEntries([...config.content.matchAll(/<option value="[^"]*" data-gives="([^"]*)">([^<]+)</gu)].map(([, uuids, name]) => [name, uuids]));
  assert.ok(["Aid", "Bless", "Cure Wounds", "Lesser Restoration"].every(name => gives["Life Domain"].split(",").includes(uuidOf(name))));
  assert.deepEqual(gives["Book Domain"].split(",").sort(), [bookSpell, uuidOf("Aid")].sort(), "the SRD's copy too, not what a later level gives");
  assert.match(config.content, /<select name="s\d+" data-subclass required>/u);
  assert.ok(config.content.includes(`value="${uuidOf("Augury")}"`) && !config.content.includes(`value="${uuidOf("Silence")}"`), "what the class gives in the book's copy is not offered in the SRD's");
  const box = name => ({value: uuidOf(name), name: "s1", dataset: {}, checked: false, defaultChecked: false, disabled: false, closest: () => ({textContent: ` ${name}`})});
  const boxes = ["Aid", "Bless", "Augury"].map(box);
  const [aidBox, bless, augury] = boxes;
  const subclass = {selectedOptions: [{dataset: {}}]};
  const told = {textContent: ""};
  const group = {dataset: {count: "2", optional: ""}, querySelectorAll: () => boxes, querySelector: selector => (selector === "[data-given]") ? told : null, closest: () => group};
  let change = null;
  const form = {addEventListener: (_type, check) => { change = check; }, querySelector: selector => (selector === "select[data-subclass]") ? subclass : null,
    querySelectorAll: selector => (selector === "[data-count]") ? [group] : selector.startsWith("input[type=checkbox]:checked") ? boxes.filter(({checked}) => checked) : []};
  globalThis.game.i18n.format = (key, data) => data?.spells ? `${key}:${data.spells}` : key;
  config.render(null, {element: {querySelector: () => form}});
  aidBox.checked = bless.checked = true;
  change();
  assert.deepEqual([aidBox.checked, bless.checked, augury.disabled, told.textContent], [true, true, true, ""], "no subclass chosen yet");
  subclass.selectedOptions = [{dataset: {gives: gives["Life Domain"]}}];
  change();
  assert.deepEqual(boxes.map(({checked, disabled}) => [checked, disabled]), [[false, true], [false, true], [false, false]]);
  assert.equal(told.textContent, "WILDPATH.LEVELUP.SubclassGives:Aid, Bless");
  subclass.selectedOptions = [{dataset: {gives: gives["Book Domain"]}}];
  change();
  assert.deepEqual([aidBox.disabled, bless.disabled, told.textContent], [true, false, "WILDPATH.LEVELUP.SubclassGives:Aid"]);
});

test("a subclass several classes may take is offered to each of them, follows the one it is taken with, and is not offered again", async () => {
  const {levelUp} = await import("../module/applications/level-up.mjs");
  const {actor, classItem, items, uuidOf} = await srdCreature("Wizard", {level: 3});
  const shared = {uuid: "Compendium.home.items.Item.shared", _id: "shared", name: "Order of Two Schools", type: "subclass", flags: {wildpath: {}},
    system: {identifier: "two-schools", classIdentifier: "", classIdentifiers: ["bard", "wizard"], advancement: [{type: "grant", level: 3, items: [uuidOf("Aid")]}]}};
  const other = {...shared, uuid: "Compendium.home.items.Item.other", _id: "other", name: "Order of Song", system: {...shared.system, classIdentifiers: ["bard"]}};
  const {fromUuid} = globalThis;
  globalThis.game.packs.push({documentName: "Item", metadata: {packageName: "home"}, getIndex: async () => [shared, other]});
  globalThis.fromUuid = async uuid => [shared, other].find(entry => entry.uuid === uuid) ?? fromUuid(uuid);
  const shown = [];
  const form = new FormData();
  form.append(`s${stepsForLevel(classItem, 3).findIndex(step => step.kind === "subclass")}`, shared.uuid);
  globalThis.foundry.applications.api.DialogV2.wait = async ({content}) => { shown.push(content); return (shown.length === 1) ? form : new FormData(); };
  globalThis.game.settings.get = (_scope, key) => key !== "rollHitPoints";
  assert.equal(await levelUp(actor, classItem, {level: 3}), true);
  assert.deepEqual([shown[0].includes(shared.name), shown[0].includes(other.name)], [true, false]);
  const {system} = items.find(item => item.name === shared.name);
  assert.deepEqual([system.classIdentifier, system.classIdentifiers], ["wizard", ["bard", "wizard"]]);
  assert.ok(items.some(item => item.name === "Aid"), "and gives what the level gives");
  // Its second class: the other is offered, not the one it has.
  const bard = await actor.createEmbeddedDocuments("Item", [{id: "bard", type: "class", name: "Bard",
    system: {...structuredClone(classItem.system), identifier: "bard", levels: 2, original: false}, flags: {wildpath: {}}}]);
  shown.length = 1;
  await levelUp(actor, bard[0], {level: 3});
  assert.deepEqual([shown[1].includes(shared.name), shown[1].includes(other.name)], [false, true]);
});

/** The window after a Long Rest for a level `level` caster holding `held` (`unprepared` some of them): what it shows, and what its answer (`change`) leaves. */
async function restSpells(name, {level, held, unprepared=[], change=null}) {
  const {actor, classItem, items, uuidOf} = await srdCreature(name, {level: level + 1, held});
  globalThis.game.settings.get = () => true;
  for ( const item of items ) if ( unprepared.includes(item.name) ) item.system.prepared = false;
  let shown = null;
  globalThis.foundry.applications.api.DialogV2.wait = async config => {
    shown = config.content;
    if ( !change ) return "keep";
    const form = new FormData();
    for ( const [, field, value] of shown.matchAll(/name="(spells\d)" value="([^"]+)" checked/gu) ) form.append(field, value);
    change(form, wanted => [...shown.matchAll(/name="(spells\d)" value="([^"]+)"(?: checked)?> ([^<]+)<\/label>/gu)].find(([, , , label]) => label === wanted).slice(1, 3), items);
    return form;
  };
  await (await import("../module/applications/level-up.mjs")).changeRestPicks(actor);
  return {shown, items, classItem, uuidOf, spells: items.filter(item => item.type === "action").map(item => [item.name, item.system.active !== false, item.system.prepared !== false]),
    offers: wanted => !!shown?.includes(`> ${wanted}</label>`)};
}
/** An answer that unticks `old` and ticks `next`. */
const swapSpells = (old, next) => (form, find) => {
  const [field, value] = find(old);
  const kept = form.getAll(field).filter(entry => entry !== value);
  form.delete(field);
  for ( const entry of [...kept, find(next)[1]] ) form.append(field, entry);
};

test("after a Long Rest a class changes its prepared spells: a Cleric any, a Paladin one, a Wizard from its spellbook and one cantrip", async () => {
  const cleric = await restSpells("Cleric", {level: 5, held: ["Sacred Flame", "Bless", "Cure Wounds", "Aid", "Command"], unprepared: ["Command"], change: swapSpells("Bless", "Command")});
  assert.match(cleric.shown, /data-count="9" data-swaps="9" data-min="3" data-optional><legend>Cleric: WILDPATH\.LEVELUP\.Step\.spells/u);
  assert.deepEqual(["Bless", "Spirit Guardians", "Guardian of Faith", "Fireball", "Sacred Flame"].map(cleric.offers), [true, true, false, false, false],
    "its list up to its slots; its cantrips change at a level");
  assert.deepEqual(cleric.spells, [["Sacred Flame", true, true], ["Bless", true, false], ["Cure Wounds", true, true], ["Aid", true, true], ["Command", true, true]],
    "the one it has is prepared, not added again");
  const added = await restSpells("Cleric", {level: 5, held: ["Bless", "Aid"], change: swapSpells("Bless", "Spirit Guardians")});
  assert.deepEqual(added.spells.slice(0, 3), [["Bless", true, false], ["Aid", true, true], ["Spirit Guardians", true, true]]);
  assert.equal(added.items.at(-1).flags.wildpath.grantedBy, undefined, "its own, so it counts");
  const paladin = await restSpells("Paladin", {level: 2, held: ["Bless", "Command", "Cure Wounds"]});
  assert.match(paladin.shown, /data-count="3" data-swaps="1" data-min="3"/u);
  assert.deepEqual(paladin.spells.every(([, active, prepared]) => active && prepared), true, "kept");
  const wizard = await restSpells("Wizard", {level: 1, held: ["Fire Bolt", "Light", "Mage Hand", "Mage Armor", "Sleep", "Detect Magic", "Magic Missile", "Identify"], unprepared: ["Identify"],
    change: (...args) => { swapSpells("Fire Bolt", "Ray of Frost")(...args); swapSpells("Sleep", "Identify")(...args); }});
  assert.deepEqual([wizard.offers("Ray of Frost"), wizard.offers("Burning Hands")], [true, false], "a spell only from its spellbook");
  assert.deepEqual(Object.fromEntries(wizard.spells.map(([name, ...state]) => [name, state.join()])), {"Fire Bolt": "false,true", Light: "true,true", "Mage Hand": "true,true",
    "Mage Armor": "true,true", Sleep: "true,false", "Detect Magic": "true,true", "Magic Missile": "true,true", Identify: "true,true", "Ray of Frost": "true,true"});
  assert.equal((await restSpells("Bard", {level: 5, held: ["Bane"]})).shown, null, "a Bard changes one at a level");
  const stale = await restSpells("Cleric", {level: 5, held: ["Bless", "Aid"], change: (form, find, items) => {
    swapSpells("Bless", "Spirit Guardians")(form, find);
    items.find(item => item.name === "Aid").system.prepared = false;
  }});
  assert.deepEqual([stale.items.some(item => item.name === "Spirit Guardians"), globalThis.ui.notifications.warned], [false, ["WILDPATH.REST.SwapStale"]]);
});

test("after a Long Rest a multiclass caster's shared spells count for a class that can cast them, up to its table", async () => {
  const {spellSwapsOf} = await import("../module/helpers/level-up.mjs");
  const caster = (id, levels, spells) => ({id, type: "class", system: {identifier: id, levels, spellcasting: {progression: "full", prepared: [2, 3, 4], swaps: {spells}}}});
  const spell = (id, spellLevel, ...spellLists) => ({id, name: id, type: "action", system: {definition: {tags: ["spell"], configuration: [{id: "spell-slot"}], metadata: {spellLists, spellLevel}}}});
  const swaps = (...items) => spellSwapsOf(items).map(({owner, picked, count, changes}) => [owner.id, picked.map(({name}) => name).join(), count, changes]);
  const spells = [spell("a", 1, "x", "y"), spell("b", 1, "x", "y"), spell("c", 1, "x", "y"), spell("d", 1, "x"), spell("e", 2, "x", "y")];
  assert.deepEqual(swaps(caster("x", 1, "longRest"), caster("y", 3, "longRestAll"), ...spells), [["x", "d,a", 2, 1], ["y", "b,c,e", 4, 4]], "the 2nd-level one is y's");
  assert.deepEqual(swaps(caster("y", 3, "level"), caster("x", 1, "longRest"), ...spells), [["x", "d,a", 2, 1]], "y changes its own at a level");
  assert.deepEqual(swaps(caster("x", 1, "longRest"), spell("a", 1, "x"), spell("b", 1, "x"), spell("c", 1, "x")), [["x", "a,b,c", 3, 1]], "one class: all of them");
});

test("undoing a level takes a cantrip that replaced its own after a Long Rest", async () => {
  const {changeRestPicks, levelUp, undoLevel} = await import("../module/applications/level-up.mjs");
  const {actor, classItem, items, uuidOf} = await srdCreature("Wizard", {level: 4, held: ["Light", "Mage Hand", "Mending"]});
  globalThis.game.settings.get = (_scope, key) => key !== "rollHitPoints";
  actor.items.get = id => items.find(item => item.id === id);
  actor.deleteEmbeddedDocuments = async (_type, ids) => { for ( const id of ids ) items.splice(items.findIndex(item => item.id === id), 1); };
  globalThis.foundry.applications.api.DialogV2.confirm = async () => true;
  const answer = (...entries) => { const form = new FormData(); for ( const entry of entries ) form.append(...entry);
    globalThis.foundry.applications.api.DialogV2.wait = async () => form; };
  const active = () => items.filter(item => (item.type === "action") && (item.system.active !== false)).map(item => item.name);
  answer([`s${stepsForLevel(classItem, 4).findIndex(step => step.kind === "cantrips")}`, uuidOf("Fire Bolt")]);
  await levelUp(actor, classItem, {level: 4});
  assert.deepEqual(active(), ["Light", "Mage Hand", "Mending", "Fire Bolt"]);
  answer(...items.filter(item => ["Light", "Mage Hand", "Mending"].includes(item.name)).map(item => ["spells0", item.id]), ["spells0", uuidOf("Ray of Frost")]);
  await changeRestPicks(actor);
  assert.deepEqual(active(), ["Light", "Mage Hand", "Mending", "Ray of Frost"]);
  assert.equal(await undoLevel(actor, classItem), true);
  assert.deepEqual(active(), ["Light", "Mage Hand", "Mending"]);
});

test("undoing a level leaves a spell picked at it that a species dropped since gives", async () => {
  const {levelUp, undoLevel} = await import("../module/applications/level-up.mjs");
  const {actor, classItem, items, uuidOf} = await srdCreature("Wizard", {level: 1});
  classItem.system.levels = 1;
  actor.items.get = id => items.find(item => item.id === id);
  actor.deleteEmbeddedDocuments = async (_type, ids) => { for ( const id of ids ) items.splice(items.findIndex(item => item.id === id), 1); };
  globalThis.foundry.applications.api.DialogV2.confirm = async () => true;
  const form = new FormData();
  const at = stepsForLevel(classItem, 1).findIndex(step => step.kind === "cantrips");
  for ( const name of ["Prestidigitation", "Light"] ) form.append(`s${at}`, uuidOf(name));
  const answers = [form];
  globalThis.foundry.applications.api.DialogV2.wait = async () => answers.shift() ?? new FormData();
  assert.equal(await levelUp(actor, classItem, {level: 1}), true);
  const [gnome] = await actor.createEmbeddedDocuments("Item", [globalThis.game.items.fromCompendium(await globalThis.fromUuid(uuidOf("Gnome, Rock")))]);
  assert.equal(await levelUp(actor, gnome, {level: 0}), true);
  const givers = name => items.filter(item => item.name === name).map(item => item.flags.wildpath.grantedBy ?? null);
  assert.deepEqual([givers("Prestidigitation"), givers("Light")], [[gnome.id], [null]]);
  assert.equal(await undoLevel(actor, classItem), true);
  assert.deepEqual([givers("Prestidigitation"), givers("Light"), items.includes(classItem)], [[gnome.id], [], false]);
});

test("a second window open for the same level gives nothing more, not even while the first one's Hit Points are rolled", async () => {
  for ( const rolled of [false, true] ) {
    const {actor, classItem, items} = await srdCreature("Fighter", {level: 5});
    globalThis.game.settings.get = (_scope, key) => rolled && (key === "rollHitPoints");
    const windows = [];
    globalThis.foundry.applications.api.DialogV2.wait = () => new Promise(resolve => windows.push(resolve));
    const {levelUp} = await import("../module/applications/level-up.mjs");
    // The second window is confirmed while the first level-up waits for its die, else once it is done.
    let second = null;
    let reachedDice = false;
    globalThis.Roll = class { constructor(total) { this.total = Number(total); } async evaluate() { return this; } async toMessage() {} };
    globalThis.game.wildpath = {requestRoll: async () => {
      reachedDice = true;
      windows[1](new FormData());
      second = await opened[1];
      return {total: 7};
    }};
    const opened = [levelUp(actor, classItem, {level: 5}), levelUp(actor, classItem, {level: 5})];
    while ( windows.length < 2 ) await new Promise(resolve => setTimeout(resolve));
    windows[0](new FormData());
    assert.equal(await opened[0], true);
    if ( !rolled ) { windows[1](new FormData()); second = await opened[1]; }
    assert.equal(reachedDice, rolled);
    assert.equal(second, false);
    assert.equal(classItem.system.levels, 5);
    assert.equal(actor.system.resources.health.base, rolled ? 7 : 6, "one level's Hit Points");
    assert.equal(items.filter(item => item.name === "Extra Attack").length, 1);
    assert.deepEqual(globalThis.ui.notifications.warned, ["WILDPATH.LEVELUP.LevelChanged"]);
  }
});

test("a class dropped at its level is still applied when its next level was taken while its window was open", async () => {
  const {actor, classItem} = await srdCreature("Fighter", {level: 2});
  globalThis.foundry.applications.api.DialogV2.wait = async () => { classItem.system.levels = 2; return new FormData(); };
  const {levelUp} = await import("../module/applications/level-up.mjs");
  assert.equal(await levelUp(actor, classItem, {level: 1}), true, "false would delete the class again");
  assert.equal(classItem.system.levels, 2);
});

test("closing the window of the subclass just chosen still gives its features for the level, with a warning", async () => {
  const {actor, classItem, items, uuidOf} = await srdCreature("Bard", {level: 3});
  const form = new FormData();
  form.append(`s${stepsForLevel(classItem, 3).findIndex(step => step.kind === "subclass")}`, uuidOf("College of Lore"));
  globalThis.CONFIG.WILDPATH.SKILLS = {arcana: {label: "Arcana"}, stealth: {label: "Stealth"}, history: {label: "History"}};
  const answers = [form, null];
  globalThis.foundry.applications.api.DialogV2.wait = async () => answers.shift();
  const {levelUp} = await import("../module/applications/level-up.mjs");
  assert.equal(await levelUp(actor, classItem, {level: 3}), true);
  assert.equal(answers.length, 0, "both windows were shown");
  for ( const name of ["College of Lore", "Bonus Proficiencies", "Cutting Words"] ) assert.equal(items.filter(item => item.name === name).length, 1, name);
  assert.deepEqual(globalThis.ui.notifications.warned, ["WILDPATH.LEVELUP.LeftOpen"]);
});

test("closing the window of a feature the level gives keeps the level and warns once; answering it warns nothing", async () => {
  for ( const closed of [true, false] ) {
    const {actor, classItem, items, uuidOf} = await srdCreature("Bard", {level: 6, held: ["College of Lore"]});
    globalThis.game.i18n.format = (key, {name}) => `${key} ${name}`;
    globalThis.game.settings.get = (_scope, key) => key !== "rollHitPoints";
    const spells = new FormData();
    for ( const name of ["Guidance", "Fireball"] ) spells.append("s0", uuidOf(name));
    const answers = [new FormData(), closed ? null : spells];
    globalThis.foundry.applications.api.DialogV2.wait = async () => answers.shift();
    const {levelUp} = await import("../module/applications/level-up.mjs");
    assert.equal(await levelUp(actor, classItem, {level: 6}), true);
    assert.equal(answers.length, 0, "both windows were shown");
    assert.deepEqual([classItem.system.levels, items.filter(item => item.name === "Magical Discoveries").length], [6, 1]);
    assert.equal(items.some(item => item.name === "Fireball"), !closed);
    assert.deepEqual(globalThis.ui.notifications.warned, closed ? ["WILDPATH.LEVELUP.LeftOpen Magical Discoveries"] : []);
  }
});

test("closing the window of a feature the level gives still gives what it asks nothing about", async () => {
  const {actor, classItem, items} = await srdCreature("Bard", {level: 6, held: ["College of Lore"]});
  const fromUuid = globalThis.fromUuid;
  globalThis.fromUuid = async uuid => {
    const data = await fromUuid(uuid);
    return (data?.name !== "Magical Discoveries") ? data : {...data, system: {...data.system, advancement: [...data.system.advancement,
      {type: "improvement", level: 0, fixed: {might: 1}}, {type: "trait", level: 0, grants: ["languages:elvish"], choices: []}]}};
  };
  actor.system.abilities = {might: {value: 12}};
  const written = [];
  const update = actor.update;
  actor.update = async changes => { written.push(changes["system.abilities.might.value"]); return update(changes); };
  globalThis.game.settings.get = (_scope, key) => key !== "rollHitPoints";
  const answers = [new FormData(), null];
  globalThis.foundry.applications.api.DialogV2.wait = async () => answers.shift();
  const {levelUp} = await import("../module/applications/level-up.mjs");
  assert.equal(await levelUp(actor, classItem, {level: 6}), true);
  assert.deepEqual(written.filter(Boolean), [13]);
  assert.deepEqual(items.find(item => item.name === "Magical Discoveries").flags.wildpath.training, ["languages:elvish"]);
  assert.deepEqual(globalThis.ui.notifications.warned, ["WILDPATH.LEVELUP.LeftOpen"]);
});

test("a level's features that the compendiums no longer have are named in warnings", async () => {
  const {actor, classItem, items} = await srdCreature("Fighter", {level: 5});
  globalThis.fromUuid = async () => null;
  globalThis.game.i18n.format = (key, {name}) => `${key} ${name}`;
  globalThis.foundry.applications.api.DialogV2.wait = async () => new FormData();
  const {levelUp} = await import("../module/applications/level-up.mjs");
  assert.equal(await levelUp(actor, classItem, {level: 5}), true);
  assert.equal(items.length, 1);
  assert.deepEqual(globalThis.ui.notifications.warned, classItem.system.advancement.filter(entry => (entry.level === 5) && (entry.type === "grant"))
    .flatMap(entry => entry.items).map(uuid => `WILDPATH.LEVELUP.EquipmentMissing ${uuid}`));
  assert.ok(globalThis.ui.notifications.warned.length);
});

test("every choice an SRD class or subclass asks has options at its level, counting what that level gives", async () => {
  const {readdirSync, readFileSync} = await import("node:fs");
  const all = readdirSync("packs/_source/srd-classes").map(file => JSON.parse(readFileSync(`packs/_source/srd-classes/${file}`, "utf8")));
  const {levelUp} = await import("../module/applications/level-up.mjs");
  let walked = 0;
  for ( const {name, system: {advancement}} of all.filter(entry => entry.type === "class") ) {
    for ( const level of new Set(advancement.filter(entry => (entry.type === "choice") && entry.count).map(entry => entry.level)) ) {
      // As a level-up leaves it: what the earlier levels give is held.
      const earlier = advancement.filter(entry => (entry.type === "grant") && (entry.level < level)).flatMap(entry => entry.items);
      const {actor, classItem, items} = await srdCreature(name, {level});
      globalThis.game.settings.get = (_scope, key) => key !== "rollHitPoints";
      await actor.createEmbeddedDocuments("Item", await Promise.all(earlier.map(async uuid => globalThis.game.items.fromCompendium(await globalThis.fromUuid(uuid)))));
      assert.ok(items.length > earlier.length);
      let content = "";
      globalThis.foundry.applications.api.DialogV2.wait = async config => { content ||= config.content; return null; };
      actor.system.classes = [{id: classItem.system.identifier, level, spellcasting: classItem.system.spellcasting}];
      await levelUp(actor, classItem, {level});
      for ( const [index, step] of stepsForLevel(classItem, level).entries() ) {
        if ( (step.kind !== "choice") || !step.entry.count ) continue;
        walked++;
        assert.ok(content.split(`type="checkbox" name="s${index}"`).length > step.entry.count, `${name} ${level}: ${step.title}`);
      }
      assert.ok(!content.includes("data-empty"), `${name} ${level}`);
    }
  }
  assert.ok(walked > 15, String(walked));
});

test("a Fighter who left its Fighting Style open is offered one at its next level; a choice nothing fits is said, not skipped", async () => {
  const style = async options => (await srdLevelUp("Fighter", {level: 2, ...options})).content.split("<fieldset").find(step => step.includes("Fighting Style</legend>"));
  assert.match(await style({held: ["Fighting Style"]}), /^ data-count="1" data-optional>.*ChooseUpTo.*phbfstArchery000"/su);
  assert.match(await style({held: ["Fighting Style", "Defense"]}), /^ data-count="0">.*data-replace.*phbfstArchery000"/su);
  const {content} = await casterLevelUp(new FormData(), [{type: "choice", level: 1, count: 1, items: ["Compendium.x.Item.gone"]}, {type: "choice", level: 1, count: 1,
    title: "Lore", pool: {subtype: "none"}}]);
  assert.match(content, /<fieldset data-empty><legend>Lore<\/legend><p class="hint">WILDPATH\.LEVELUP\.NoOptions/u);
});

test("each option has a button that shows under it what the Item does, its Items' texts once; for a weapon, the weapon's facts", async () => {
  const spells = await casterLevelUp(new FormData());
  assert.match(spells.content, /value="Compendium\.x\.Item\.a"> a<\/label><button type="button" class="level-up-info" data-uuids="Compendium\.x\.Item\.a" aria-expanded="false" aria-label=/u);
  const {actor, classItem, uuidOf} = await srdCreature("Fighter", {level: 1});
  classItem.system.levels = 1;
  globalThis.game.settings.get = (_scope, key) => key !== "rollHitPoints";
  let shown = null;
  globalThis.foundry.applications.api.DialogV2.wait = async config => { shown = config; return null; };
  await (await import("../module/applications/level-up.mjs")).levelUp(actor, classItem, {level: 1});
  assert.ok(shown.content.includes(`value="masteries:longsword"> Longsword</label><button type="button" class="level-up-info" data-uuids="${uuidOf("Longsword")}"`));
  // Pressing one, on as little of a page as it needs.
  globalThis.foundry.applications.ux = {TextEditor: {implementation: {enrichHTML: async html => html}}};
  const listeners = {};
  const moved = [];
  globalThis.foundry.applications.instances = new Map([["level", {position: {top: 400}, setPosition: position => moved.push(position)}]]);
  const form = {querySelector: () => null, querySelectorAll: () => [], addEventListener: (type, listener) => (listeners[type] ??= []).push(listener),
    closest: () => ({id: "level"})};
  shown.render(null, {element: {querySelector: () => form}});
  const panels = [];
  const option = {ownerDocument: {createElement: () => ({setAttribute() {}})}, get nextElementSibling() { return {remove: () => panels.pop()}; }, after: panel => panels.push(panel)};
  const attributes = {"aria-expanded": "false"};
  const button = {dataset: {uuids: [uuidOf("Fighting Style"), uuidOf("Fighting Style"), uuidOf("Longsword")].join()}, parentElement: option,
    getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value; }};
  const press = async () => { listeners.click[0]({target: {closest: () => button}}); await new Promise(resolve => setTimeout(resolve)); };
  globalThis.game.i18n.has ??= () => true;
  globalThis.CONFIG.WILDPATH.ECONOMY_RESOURCES = {"economy.action": {label: "Action"}};
  await press();
  assert.equal(attributes["aria-expanded"], "true");
  assert.deepEqual(moved, [{top: 400}], "the grown dialog is placed again, inside the screen");
  assert.match(panels[0].innerHTML, /^<p>.+<p class="hint">.*WILDPATH\.MASTERY\.sap · WILDPATH\.PROMPT\.Configure\.Spends Action · WILDPATH\.PROMPT\.Configure\.Range\..*<\/p>$/su, "its mastery, then what its own sheet says it does");
  assert.equal(panels[0].innerHTML.split(srdDocuments.get(uuidOf("Fighting Style")).system.description).length, 2, "its text once");
  await press();
  assert.deepEqual([panels, attributes["aria-expanded"]], [[], "false"]);
});

test("a dialog that opens with choices to make puts the keyboard on the first, not on its disabled Confirm", async () => {
  const {askForm} = await import("../module/applications/ability-scores.mjs");
  let render = null;
  globalThis.foundry.applications.api.DialogV2.wait = async config => { ({render} = config); return null; };
  for ( const missing of [true, false] ) {
    const focused = [];
    const ok = {disabled: false};
    const form = {querySelector: selector => (selector.startsWith("button") ? ok : {focus: () => focused.push(selector)})};
    await askForm({title: "", content: "", ok: "", watch: (_form, button) => { button.disabled = missing; }});
    render(null, {element: {querySelector: () => form}});
    assert.equal(focused.length, missing ? 1 : 0);
  }
});

test("a level that asks for a subclass can be taken when the compendiums have none for the class", async () => {
  const {content} = await casterLevelUp(new FormData(), [{type: "subclass", level: 1}]);
  assert.ok(content.includes("WILDPATH.LEVELUP.NoSubclass"));
  assert.ok(!content.includes(" required"), "nothing keeps OK closed");
});

test("the spell steps of a level-up can be left open", async () => {
  const {content, created} = await casterLevelUp(new FormData());
  assert.deepEqual(created, [["given", "mage", null]]);
  assert.equal(content.match(/ data-optional>/gu)?.length, 2);
});

test("tools: a choice offers its category's tools by name, a Bard picks three, and a tool is known by key or name", async () => {
  const offered = pool => poolOptions([pool], {skills: []});
  assert.deepEqual(offered("tools:game:*"), ["tools:dice", "tools:chess", "tools:card", "tools:three-dragon-ante"]);
  assert.deepEqual([offered("tools:*").length, offered("tools:music:*").length, offered("tools:art:*").length], [Object.keys(TOOLS).length, 10, 17]);
  assert.deepEqual(["thief", "Thieves’ Tools", " Smith's tools ", "Glass Lute"].map(toolKey), ["thief", "thief", "smith", "glass lute"]);
  const {TOOLS: labels} = JSON.parse((await import("node:fs")).readFileSync("lang/en.json", "utf8")).WILDPATH;
  assert.deepEqual(Object.fromEntries(Object.entries(labels).map(([key, label]) => [key, label.toLowerCase()])),
    Object.fromEntries(Object.entries(TOOLS).map(([key, {name}]) => [key, name])), "every tool has its label");
  const picks = ["tools:lute", "tools:drum", "tools:viol"];
  const {content, training} = await srdLevelUp("Bard", {level: 1, traits: picks, training: {tools: ["pan flute"]}});
  assert.ok(content.includes("WILDPATH.TOOLS.lute") && !content.includes("tools:smith") && !content.includes('value="tools:*"'), "instruments only");
  assert.ok(!content.includes("tools:panflute"), "not the one typed on its sheet by name");
  assert.deepEqual(training.filter(key => key.startsWith("tools:")), picks);
});

test("Weapon Mastery offers only weapons its creature is proficient with, counting the training this level gives", async () => {
  const offered = async (...args) => [...(await srdLevelUp(...args)).content.matchAll(/ value="masteries:([\w-]+)"/gu)].map(([, weapon]) => weapon);
  assert.deepEqual(new Set(await offered("Rogue", {level: 1})), new Set([...WEAPONS.simple, "hand-crossbow", "rapier", "scimitar", "shortsword", "whip"]));
  assert.equal(new Set(await offered("Fighter", {level: 1})).size, WEAPONS.simple.length + WEAPONS.martial.length);
  assert.ok((await offered("Rogue", {level: 1, training: {weapons: ["martial"]}})).includes("greataxe"), "trained by something else");
  for ( const level of [1, 4, 10] ) {
    const barbarian = await offered("Barbarian", {level, training: {weapons: ["simple", "martial"]}});
    assert.deepEqual([barbarian.includes("greataxe"), barbarian.includes("longbow"), barbarian.includes("dart")], [true, false, false], `Barbarian ${level}: Melee weapons only`);
  }
});

/** The window after a Long Rest for `name`'s Weapon Mastery with these picks, answered with `answer`: what it shows and leaves. */
async function restPicks(name, {picks, training={}, answer=null, active=true, own=[], watch=null, meanwhile=null}) {
  const {actor, classItem, items} = await srdCreature(name, {level: 2, held: [], training: {masteries: [...picks, ...own].map(key => key.slice(10)), ...training}});
  classItem.flags = {wildpath: {...classItem.flags?.wildpath, training: ["armor:light", ...picks]}};
  const {readdirSync, readFileSync} = await import("node:fs");
  const wanted = classItem.system.advancement.flatMap(entry => entry.items ?? []);
  const mastery = readdirSync("packs/_source/srd-items").filter(file => file.startsWith("weapon-mastery-"))
    .map(file => JSON.parse(readFileSync(`packs/_source/srd-items/${file}`, "utf8"))).find(item => wanted.some(uuid => uuid.endsWith(item._id)));
  items.push({...mastery, id: "mastery", system: {...mastery.system, active}, flags: {wildpath: {...mastery.flags.wildpath, grantedBy: classItem.id}}});
  let shown = null;
  globalThis.foundry.applications.api.DialogV2.wait = async config => {
    shown = config;
    watch?.(config);
    await meanwhile?.(classItem);
    if ( !answer ) return "keep";
    const form = new FormData();
    for ( const key of answer ) form.append("s0", key);
    return form;
  };
  const {changeRestPicks} = await import("../module/applications/level-up.mjs");
  await changeRestPicks(actor);
  return {offered: shown && [...shown.content.matchAll(/ value="masteries:([\w-]+)"/gu)].map(([, weapon]) => weapon), content: shown?.content ?? "",
    buttons: shown?.buttons ?? [], training: classItem.flags.wildpath.training};
}

test("after a Long Rest a Weapon Mastery offers its class's weapons, the present ones ticked, and changes the picks on the class", async () => {
  const paladin = await restPicks("Paladin", {picks: ["masteries:longsword", "masteries:javelin"], own: ["masteries:mace"],
    training: {weapons: ["simple", "martial"]}, answer: ["masteries:javelin", "masteries:halberd"]});
  assert.match(paladin.content, /data-count="2" data-swaps="2"/u, "a Paladin may change all");
  assert.deepEqual([...paladin.content.matchAll(/ value="masteries:([\w-]+)" checked/gu)].map(([, weapon]) => weapon), ["javelin", "longsword"]);
  assert.deepEqual(["halberd", "longbow", "mace"].map(weapon => paladin.offered.includes(weapon)), [true, true, false], "not one it masters otherwise");
  assert.deepEqual(paladin.training, ["armor:light", "masteries:javelin", "masteries:halberd"]);
  assert.deepEqual(paladin.buttons.map(({action, default: first}) => [action, !!first]), [["keep", true], ["ok", false]]);
  const rogue = await restPicks("Rogue", {picks: ["masteries:dagger"], training: {weapons: ["simple", "rapier"]}});
  assert.deepEqual([rogue.offered.includes("rapier"), rogue.offered.includes("greataxe")], [true, false], "proficient weapons only");
  assert.deepEqual(rogue.training, ["armor:light", "masteries:dagger"], "kept");
  const barbarian = await restPicks("Barbarian", {picks: ["masteries:longbow", "masteries:greataxe"], training: {weapons: ["simple", "martial"]}});
  assert.match(barbarian.content, /data-count="2" data-swaps="1"/u, "a Barbarian changes one");
  assert.deepEqual([barbarian.offered.includes("longbow"), barbarian.offered.includes("shortbow"), barbarian.offered.includes("maul")], [true, false, true],
    "a Longbow picked before can go; no other Ranged weapon comes");
  assert.equal((await restPicks("Paladin", {picks: []})).offered, null, "no window with no picks recorded");
  assert.equal((await restPicks("Paladin", {picks: ["masteries:mace"], active: false})).offered, null, "nor with the feature switched off");
});

test("a Long Rest's answer is not used once its picks were changed in another window, so no mastery is gained", async () => {
  const picks = ["masteries:longsword", "masteries:javelin"];
  const {training} = await restPicks("Paladin", {picks, training: {weapons: ["simple", "martial"]}, answer: ["masteries:longsword", "masteries:maul"],
    meanwhile: owner => owner.update({"flags.wildpath.training": ["armor:light", "masteries:halberd", "masteries:javelin"]})});
  assert.deepEqual(training, ["armor:light", "masteries:halberd", "masteries:javelin"]);
  assert.deepEqual(globalThis.ui.notifications.warned.length, 1);
});

test("a creature's next Long Rest closes its window still open from the one before, and no other creature's", async () => {
  const closed = [];
  const {actor, classItem, items} = await srdCreature("Paladin", {level: 2, training: {weapons: ["martial"]}});
  classItem.flags = {wildpath: {training: ["masteries:longsword"]}};
  items.push({id: "mastery", name: "Weapon Mastery", type: "feature", system: {}, flags: {wildpath: {grantedBy: classItem.id, restSwap: {pool: ["masteries:*"]}}}});
  globalThis.foundry.applications.api.DialogV2.wait = async config => {
    const {id} = config;
    globalThis.foundry.applications.instances.set(id, {close: async () => closed.push(id)});
    return null;
  };
  const {changeRestPicks} = await import("../module/applications/level-up.mjs");
  await changeRestPicks(actor);
  await changeRestPicks({...actor, uuid: "Actor.other"});
  assert.deepEqual(closed, []);
  await changeRestPicks(actor);
  assert.deepEqual(closed, ["wildpath-rest-picks-Actor-hero"]);
});

test("that window lets a Fighter tick one new weapon, and no more, while a present one can always be ticked again", async () => {
  const boxes = ["longsword", "maul", "whip", "lance", "flail"].map((value, at) => ({value, name: "s0", dataset: {}, checked: at < 3, defaultChecked: at < 3, disabled: false}));
  let change = null;
  let ok = null;
  await restPicks("Fighter", {picks: ["masteries:longsword", "masteries:maul", "masteries:whip"], watch: ({content, render}) => {
    const [, count, swaps] = /data-count="(\d)" data-swaps="(\d)"/u.exec(content);
    const group = {dataset: {count, swaps}, querySelectorAll: () => boxes, querySelector: () => null, closest: () => group};
    ok = {disabled: false};
    const form = {addEventListener: (_type, check) => { change = check; }, querySelector: selector => (selector.startsWith("button") ? ok : null),
      querySelectorAll: selector => (selector === "[data-count]") ? [group] : selector.startsWith("input[type=checkbox]:checked") ? boxes.filter(box => box.checked) : []};
    render(null, {element: {querySelector: () => form}});
  }});
  const click = at => { boxes[at].checked = !boxes[at].checked; change(); return [boxes.filter(box => !box.disabled).map(box => box.value), !ok.disabled]; };
  assert.deepEqual(click(0), [["longsword", "maul", "whip", "lance", "flail"], false], "one unticked: any may take its place");
  assert.deepEqual(click(3), [["maul", "whip", "lance"], true], "lance instead");
  assert.deepEqual(click(1), [["longsword", "maul", "whip", "lance"], false], "a second change is not offered: only its own weapons");
  assert.deepEqual(click(1), [["maul", "whip", "lance"], true]);
});

test("a pool of Melee weapons' masteries, and one of spells with cantrips or by tag", async () => {
  const melee = poolOptions(["masteries:melee:*"], {skills: []});
  assert.ok(melee.includes("masteries:greataxe") && melee.includes("masteries:javelin"));
  assert.deepEqual(["dart", "sling", "longbow", "heavy-crossbow", "pistol"].filter(weapon => melee.includes(`masteries:${weapon}`)), []);
  const spell = (name, spellLevel, tags) => ({uuid: `Compendium.x.Item.${name}`, name, system: {definition: {tags, metadata: {spellLevel, spellLists: ["wizard"]}}}});
  const entries = [spell("Light", 0, ["school:evocation"]), spell("Alarm", 1, ["ritual"]), spell("Fireball", 3, ["school:evocation"]), spell("Wish", 9, [])];
  const labels = pool => spellChoiceOptions(entries, {spellLists: ["wizard"], ...pool}, new Set()).map(option => option.label);
  assert.deepEqual(labels({minSpellLevel: 0, maxSpellLevel: 3}), ["Light", "Alarm", "Fireball"]);
  assert.deepEqual(labels({maxSpellLevel: 3}), ["Alarm", "Fireball"], "a class's spells: no cantrips");
  assert.deepEqual(labels({maxSpellLevel: 3, tagsAll: ["school:evocation"]}), ["Fireball"]);
  assert.deepEqual(labels({spellLevel: 1, tagsAll: ["ritual"]}), ["Alarm"]);
  // In the dialog: the cantrips under their own heading, the tags read from the compendiums' index.
  const {content, fields} = await casterLevelUp(new FormData(), [{type: "choice", level: 1, count: 1,
    pool: {spellLists: ["mage"], minSpellLevel: 0, maxSpellLevel: 1, tagsAll: ["spell"]}}]);
  assert.match(content, /<p class="hint">WILDPATH\.LEVELUP\.Step\.cantrips<\/p><div class="level-up-option"><label><input type="checkbox" name="s1" value="Compendium\.x\.Item\.spark"/u);
  assert.ok(fields.includes("system.definition.tags"));
});

test("the SRD features that say to choose spells or an Origin feat ask for them (Blessed Warrior, Magical Discoveries, Pact of the Tome, Evocation Savant)", async () => {
  const fs = await import("node:fs");
  const {actionDefinitionFromItem} = await import("../module/helpers/action-definitions.mjs");
  const uuid = id => `Compendium.wildpath.srd-items.Item.${id}`;
  const entries = fs.readdirSync("packs/_source/srd-items").map(file => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${file}`, "utf8")))
    .map(entry => ({...entry, uuid: uuid(entry._id)}));
  const answers = [];
  const asked = [];
  const setPath = (target, keys, value) => { keys.slice(0, -1).reduce((at, key) => (at[key] ??= {}), target)[keys.at(-1)] = value; };
  globalThis.foundry.applications = {api: {DialogV2: {wait: async ({content}) => { asked.push(content); return answers.shift(); }}}};
  globalThis.foundry.utils = {escapeHTML: value => String(value), randomID: () => crypto.randomUUID(), mergeObject: (original, other) => {
    const merged = structuredClone(original);
    for ( const [path, value] of Object.entries(other) ) setPath(merged, path.split("."), value);
    return merged;
  }};
  globalThis.game = {i18n: {localize: key => key, format: key => key}, settings: {get: () => true}, items: {fromCompendium: data => data},
    packs: [{documentName: "Item", metadata: {packageName: "wildpath"}, getIndex: async () => entries}]};
  globalThis.fromUuid = async id => entries.find(entry => entry.uuid === id);
  globalThis.fromUuidSync = id => entries.find(entry => entry.uuid === id) ?? null;
  globalThis.CONFIG = {WILDPATH: {ABILITIES: {}, SKILLS: {arcana: {label: "Arcana"}, stealth: {label: "Stealth"}, history: {label: "History"}}}};
  const {levelUp} = await import("../module/applications/level-up.mjs");
  /** What taking `name` and picking `picks` (`second` in its second step; then answering `more`) asks and adds. */
  const take = async (name, picks, more=[], second=[]) => {
    asked.length = 0;
    const feature = {...entries.find(entry => entry.name === name), id: "feature", update: async () => {}};
    assert.deepEqual(advancementProblems(feature.system.advancement, {abilities: [], skills: []}), []);
    const created = [];
    const actor = {name: "Hero", items: {filter: fn => [feature, ...created].filter(fn)}, getActiveTokens: () => [], clone: copied, toObject: () => ({system: {pools: []}, items: []}),
      update: async () => {}, system: {abilities: {}, skills: {}, training: {}, resources: {health: {base: 9, value: 9}}},
      createEmbeddedDocuments: async (_type, data) => {
        const items = data.map((item, at) => ({...item, id: `new${created.length + at}`, update: async () => {}}));
        created.push(...items);
        return items;
      }};
    const form = new FormData();
    for ( const [step, names] of [["s0", picks], ["s1", second]] ) {
      for ( const pick of names ) form.append(step, entries.filter(entry => entry.name === pick).map(entry => entry.uuid).join());
    }
    answers.push(form, ...more);
    assert.equal(await levelUp(actor, feature, {level: 0}), true);
    return {created, feature, content: asked[0], asked: asked.length};
  };
  const abilities = {intellect: {value: 18}, wits: {value: 14}, presence: {value: 12}};
  for ( const [name, own, other, ability] of [["Blessed Warrior", "Sacred Flame", "Produce Flame", "presence"], ["Druidic Warrior", "Starry Wisp", "Sacred Flame", "wits"]] ) {
    const {created, feature, content} = await take(name, ["Guidance", own]);
    assert.match(content, /data-count="2"/u);
    assert.deepEqual([content.includes(own), content.includes(other), content.includes("Bless<")], [true, false, false], `${name}: its list's cantrips only`);
    assert.deepEqual(created.map(item => [item.name, item.flags.wildpath.grantedBy]), [["Guidance", "feature"], [own, "feature"]]);
    const cast = actionDefinitionFromItem({...created[1], actor: {items: [feature], system: {abilities}}}).definition;
    assert.equal(cast.attack?.ability ?? cast.save.dc.valueExpression.terms.at(-1).ability, ability, `${name}: cast with its own ability`);
  }
  const lessons = await take("Lessons of the First Ones", ["Skilled"], [new FormData()]);
  for ( const feat of ["Alert", "Magic Initiate", "Savage Attacker", "Skilled"] ) assert.ok(lessons.content.includes(feat), feat);
  assert.deepEqual([lessons.created.map(item => item.name), lessons.asked], [["Skilled"], 2], "then the feat's own three skills or tools");
  const offers = (content, names) => names.filter(entry => content.includes(`"> ${entry}</label>`));
  const given = ({created}) => created.map(item => [item.name, item.flags.wildpath.grantedBy ?? null]);
  const lore = await take("Magical Discoveries", ["Guidance", "Fireball"]);
  assert.match(lore.content, /data-count="2"/u);
  assert.deepEqual(offers(lore.content, ["Guidance", "Fireball", "Bless", "Entangle", "Vicious Mockery", "Eldritch Blast", "Polymorph"]),
    ["Guidance", "Fireball", "Bless", "Entangle"], "Cleric, Druid or Wizard, cantrips to level 3");
  assert.deepEqual(given(lore), [["Guidance", "feature"], ["Fireball", "feature"]], "always prepared");
  assert.equal(actionDefinitionFromItem({...lore.created[1], actor: {items: [lore.feature], system: {abilities}}}).definition.save.dc.valueExpression.terms.at(-1).ability,
    "presence", "as Bard spells");
  const tome = await take("Pact of the Tome", ["Guidance", "Vicious Mockery", "Fire Bolt"], [], ["Identify", "Speak with Animals"]);
  const [cantrips, rituals] = tome.content.split("</fieldset>");
  assert.deepEqual([cantrips.match(/data-count="(\d)"/u)[1], rituals.match(/data-count="(\d)"/u)[1]], ["3", "2"]);
  assert.deepEqual([offers(cantrips, ["Guidance", "Vicious Mockery", "Identify"]), offers(rituals, ["Identify", "Speak with Animals", "Bless", "Augury", "Guidance"])],
    [["Guidance", "Vicious Mockery"], ["Identify", "Speak with Animals"]], "level 1 rituals of any class");
  assert.deepEqual(new Set(given(tome).map(([, by]) => by)), new Set(["feature"]));
  const evoker = JSON.parse(fs.readFileSync("packs/_source/srd-classes/evoker-phbwzdEvoker0000.json", "utf8")).system.advancement;
  assert.deepEqual(evoker.filter(entry => entry.type === "spells").map(({level, count, pool}) => [level, count, pool.maxSpellLevel, pool.tagsAll.join()]),
    [5, 7, 9, 11, 13, 15, 17].map((level, at) => [level, 1, at + 3, "school:evocation"]), "one more with each new slot level");
  const savant = await take("Evocation Savant", ["Magic Missile", "Shatter"]);
  assert.match(savant.content, /data-count="2"/u);
  assert.deepEqual(offers(savant.content, ["Magic Missile", "Shatter", "Fireball", "Fire Bolt", "Shield", "Guiding Bolt"]), ["Magic Missile", "Shatter"]);
  assert.deepEqual(given(savant), [["Magic Missile", null], ["Shatter", null]], "in the spellbook, prepared like any other");
});

test("a second class level waits while the last still asks something, so its record is kept", async () => {
  const {actor, classItem, uuidOf} = await srdCreature("Wizard", {level: 3});
  const {levelUp} = await import("../module/applications/level-up.mjs");
  // As its subclass gives it: a feature with choices of its own.
  classItem.system.advancement.push({level: 3, type: "grant", items: [uuidOf("Evocation Savant")]});
  const answers = [];
  globalThis.foundry.applications.api.DialogV2.wait = async () => {
    answers.push((answers.length === 1) ? await levelUp(actor, classItem, {level: 4}) : "answered");
    return new FormData();
  };
  assert.equal(await levelUp(actor, classItem, {level: 3}), true);
  assert.deepEqual(answers, ["answered", false], "asked while the Savant's own spells were open");
  assert.deepEqual([classItem.system.levels, classItem.flags.wildpath.levelUps.map(({level}) => level)], [3, [3]]);
  assert.match(globalThis.ui.notifications.warned.join(), /StillOpen/u);
  assert.equal(await levelUp(actor, classItem, {level: 4}), true, "and is free once it is answered");
});

/** A Bard about to gain level 3, hurt and with a spent Hit Die, whose base counts another Fortitude modifier than it has now. */
async function cutOffBard() {
  const made = await srdCreature("Bard", {level: 3});
  const {actor, classItem, items, uuidOf} = made;
  actor.items.get = id => items.find(item => item.id === id);
  actor.deleteEmbeddedDocuments = async (_type, ids) => { for ( const id of ids ) items.splice(items.findIndex(item => item.id === id), 1); };
  const pools = [{id: "hit-die.d8", value: 1, recovery: "longRest"}];
  const health = {base: 15, value: 12, perLevelFortitude: 0};
  Object.defineProperty(health, "max", {enumerable: false, get: () => health.base + ((2 - (health.perLevelFortitude ?? 2)) * classItem.system.levels)});
  actor.system = {abilities: {fortitude: {value: 14}}, training: {}, resources: {health}, get pools() { return pools.map(pool => ({...pool, max: classItem.system.levels})); }};
  actor.toObject = () => structuredClone({system: {pools}, items: []});
  actor.update = async changes => {
    for ( const [path, value] of Object.entries(changes) ) {
      const field = path.split("system.resources.health.")[1];
      if ( field ) health[field] = value;
    }
    for ( const pool of changes["system.pools"] ?? [] ) Object.assign(pools.find(({id}) => id === pool.id), pool);
  };
  globalThis.foundry.applications.api.DialogV2.confirm = async () => true;
  globalThis.CONFIG.WILDPATH.SKILLS = {arcana: {label: "Arcana"}, stealth: {label: "Stealth"}, history: {label: "History"}};
  const form = new FormData();
  form.append(`s${stepsForLevel(classItem, 3).findIndex(step => step.kind === "subclass")}`, uuidOf("College of Lore"));
  const state = () => structuredClone({levels: classItem.system.levels, records: classItem.flags.wildpath?.levelUps ?? [], training: classItem.flags.wildpath?.training ?? [],
    items: items.map(({name}) => name), health: {...health, max: health.max}, pools});
  return {...made, form, state};
}
/** Until everything but the open window or die is done. */
const settled = () => new Promise(resolve => setTimeout(resolve, 200));

test("a level cut off at its Hit Point die or its subclass's window can be undone, back to exactly what was before", async () => {
  for ( const at of ["die", "subclass"] ) {
    const {actor, classItem, form, state} = await cutOffBard();
    globalThis.game.settings.get = (_scope, key) => (at === "die") && (key === "rollHitPoints");
    globalThis.game.wildpath = {requestRoll: () => new Promise(() => {})};
    const answers = [Promise.resolve(form), new Promise(() => {})];
    globalThis.foundry.applications.api.DialogV2.wait = () => answers.shift();
    const before = state();
    const {levelUp, undoLevel} = await import("../module/applications/level-up.mjs");
    void levelUp(actor, classItem, {level: 3});
    await settled();
    assert.equal(answers.length, (at === "die") ? 1 : 0, at);
    assert.deepEqual([classItem.system.levels, state().health.base], [3, (at === "die") ? 15 : 26], at);
    assert.equal(await undoLevel(actor, classItem), false, "not while its window is open on this client");
    // As after a reload: nothing of the open level-up is left.
    const {undoLevel: afterReload} = await import(`../module/applications/level-up.mjs?reload=${at}`);
    assert.equal(await afterReload(actor, classItem), true, at);
    assert.deepEqual(state(), before, at);
  }
});

test("a level cut off right before or after its Hit Points and scores are written, or before its Items record the increases, is undone whole", async () => {
  for ( const at of ["before", "after", "recorded", "feat before", "feat after", "later level, after"] ) {
    const {actor, classItem, items, form, state, uuidOf} = await cutOffBard();
    globalThis.game.settings.get = () => false;
    const feat = at.startsWith("feat");
    const improvement = {level: feat ? 0 : 3, type: "improvement", fixed: {fortitude: 1}};
    if ( feat ) {
      classItem.system.advancement.push({level: 3, type: "grant", items: [uuidOf("Grappler")]});
      const {createEmbeddedDocuments: create} = actor;
      // A feat whose own step raises a score by itself.
      actor.createEmbeddedDocuments = async (...data) => {
        const made = await create(...data);
        for ( const item of made ) if ( item.name === "Grappler" ) Object.assign(item, {type: "feature"}).system.advancement = [improvement];
        return made;
      };
    } else classItem.system.advancement.push(improvement);
    const {update, deleteEmbeddedDocuments: remove} = actor;
    const store = async changes => {
      const score = changes["system.abilities.fortitude.value"];
      if ( score !== undefined ) actor.system.abilities.fortitude.value = score;
      for ( const [path, id] of Object.entries(changes) ) {
        const order = path.split("flags.wildpath.levelWrite.")[1];
        if ( order ) ((actor.flags ??= {}).wildpath ??= {}).levelWrite = {...actor.flags.wildpath.levelWrite, [order]: id};
      }
      await update(changes);
    };
    // As WildPathActor#syncItemRecords: a deleted Item takes the increases it recorded along.
    actor.deleteEmbeddedDocuments = async (type, ids) => {
      for ( const {id, flags} of items ) if ( ids.includes(id) ) actor.system.abilities.fortitude.value -= flags?.wildpath?.increases?.fortitude ?? 0;
      await remove(type, ids);
    };
    const never = new Promise(() => {});
    let cut = 0;
    actor.update = async changes => {
      if ( !("system.abilities.fortitude.value" in changes) || (at === "recorded") ) return store(changes);
      cut++;
      if ( at.endsWith("after") ) await store(changes);
      return never;
    };
    const {update: change} = classItem;
    if ( at === "recorded" ) classItem.update = async changes => {
      await change.call(classItem, changes);
      if ( !changes["flags.wildpath.increases"] ) return undefined;
      cut++;
      return never;
    };
    const answers = [form];
    globalThis.foundry.applications.api.DialogV2.wait = async () => answers.shift() ?? new FormData();
    const shown = () => [{...state(), records: []}, actor.system.abilities.fortitude.value];
    const before = shown();
    const {levelUp} = await import(`../module/applications/level-up.mjs?write=${at}`);
    void levelUp(actor, classItem, {level: 3});
    await settled();
    assert.equal(cut, 1, at);
    Object.assign(actor, {update: store});
    classItem.update = change;
    assert.equal(actor.system.abilities.fortitude.value, at.endsWith("before") ? 14 : 15, at);
    const {undoLevel, levelUp: next} = await import(`../module/applications/level-up.mjs?reload=write-${at}`);
    // The player goes on with another level first, and takes that back too.
    if ( at.startsWith("later") ) {
      assert.equal(await next(actor, classItem, {level: 4}), true);
      assert.equal(await undoLevel(actor, classItem), true);
    }
    assert.equal(await undoLevel(actor, classItem), true, at);
    assert.deepEqual(shown(), before, at);
  }
});

test("a level cut off before its last writes, undone and taken again gives its coins once, and leaves no Item it made or took over", async () => {
  // Cut off at its subclass's window, or as each of its batches of Items has just been made or its picked spell just taken over.
  for ( const at of ["window", "class", "subclass", "taken"] ) {
    const {actor, classItem, items, form, state, uuidOf} = await cutOffBard();
    globalThis.game.settings.get = () => false;
    classItem.system.advancement.push({level: 3, type: "equipment", options: [{items: [], coins: {gp: 20}}]},
      {level: 3, type: "grant", items: [uuidOf("Bless"), uuidOf("Aid")]});
    await actor.createEmbeddedDocuments("Item", [globalThis.game.items.fromCompendium(await globalThis.fromUuid(uuidOf("Bless")))]);
    const [bless] = items.slice(-1);
    form.append(`s${stepsForLevel(classItem, 3).findIndex(step => step.kind === "equipment")}`, "0");
    actor.system.currency = {gp: 5};
    const {update, createEmbeddedDocuments: create} = actor;
    actor.update = async changes => {
      if ( "system.currency.gp" in changes ) actor.system.currency.gp = changes["system.currency.gp"];
      await update(changes);
    };
    const never = new Promise(() => {});
    let done = 0;
    if ( (at === "class") || (at === "subclass") ) actor.createEmbeddedDocuments = async (...data) => {
      const made = await create(...data);
      return ((at === "class") === made.some(({name}) => name === "Aid")) ? (done++, never) : made;
    };
    const {update: change} = bless;
    if ( at === "taken" ) bless.update = async changes => { await change(changes); done++; return never; };
    let answers = [Promise.resolve(form), never];
    globalThis.foundry.applications.api.DialogV2.wait = () => answers.shift();
    const given = () => items.map(({name, flags}) => [name, flags.wildpath?.grantedBy ?? null]);
    const before = [state(), given()];
    const {levelUp} = await import(`../module/applications/level-up.mjs?cut=${at}`);
    void levelUp(actor, classItem, {level: 3});
    await settled();
    assert.equal((at === "window") ? answers.length : done, (at === "window") ? 0 : 1, at);
    Object.assign(actor, {createEmbeddedDocuments: create});
    bless.update = change;
    const reloaded = await import(`../module/applications/level-up.mjs?reload=${at}-coins`);
    assert.equal(await reloaded.undoLevel(actor, classItem), true, at);
    assert.deepEqual([state(), given(), actor.system.currency.gp], [...before, 5], at);
    answers = [form];
    globalThis.foundry.applications.api.DialogV2.wait = async () => answers.shift() ?? new FormData();
    assert.equal(await reloaded.levelUp(actor, classItem, {level: 3}), true);
    assert.equal(actor.system.currency.gp, 25, "once");
    assert.equal(await reloaded.undoLevel(actor, classItem), true);
    assert.equal(actor.system.currency.gp, 25, "a finished level's coins stay, as the question says");
  }
});

test("a level undone on another client while its subclass's window or its die is open gives nothing more", async () => {
  for ( const at of ["die", "subclass"] ) {
    const {actor, classItem, form, state} = await cutOffBard();
    globalThis.game.settings.get = (_scope, key) => (at === "die") && (key === "rollHitPoints");
    let answer = null;
    const open = new Promise(resolve => { answer = resolve; });
    globalThis.Roll = class { constructor(total) { this.total = Number(total); } async evaluate() { return this; } async toMessage() {} };
    globalThis.game.wildpath = {requestRoll: () => open};
    const answers = [Promise.resolve(form), open];
    globalThis.foundry.applications.api.DialogV2.wait = () => answers.shift();
    const before = state();
    const {levelUp} = await import("../module/applications/level-up.mjs");
    const levelled = levelUp(actor, classItem, {level: 3});
    await settled();
    const {undoLevel: elsewhere} = await import(`../module/applications/level-up.mjs?other=${at}`);
    assert.equal(await elsewhere(actor, classItem), true);
    answer((at === "die") ? {total: 5} : new FormData());
    await levelled;
    assert.deepEqual(state(), before, at);
    assert.ok(globalThis.ui.notifications.warned.includes("WILDPATH.LEVELUP.UndoneMeanwhile"), at);
  }
});

test("a level undone and taken again on another client keeps its record and gets nothing twice from the window left open", async () => {
  const {actor, classItem, form, state} = await cutOffBard();
  globalThis.game.settings.get = () => false;
  let answer = null;
  const answers = [Promise.resolve(form), new Promise(resolve => { answer = resolve; }), Promise.resolve(form), Promise.resolve(new FormData())];
  globalThis.foundry.applications.api.DialogV2.wait = () => answers.shift();
  const {levelUp} = await import("../module/applications/level-up.mjs");
  const levelled = levelUp(actor, classItem, {level: 3});
  await settled();
  const elsewhere = await import("../module/applications/level-up.mjs?other=again");
  // Another id for each Item made, as in Foundry.
  const create = actor.createEmbeddedDocuments;
  actor.createEmbeddedDocuments = async (...made) => (await create(...made)).map(item => Object.assign(item, {id: `again-${item.id}`}));
  assert.equal(await elsewhere.undoLevel(actor, classItem), true);
  assert.equal(await elsewhere.levelUp(actor, classItem, {level: 3}), true);
  const after = state();
  answer(new FormData());
  await levelled;
  assert.deepEqual(state(), after);
  assert.equal(globalThis.ui.notifications.warned.filter(text => text === "WILDPATH.LEVELUP.UndoneMeanwhile").length, 1);
});

test("a level undone on another client while a feature it gave asks which Items it grants gives nothing more", async () => {
  const {actor, classItem, form, state} = await cutOffBard();
  globalThis.game.settings.get = () => false;
  const create = actor.createEmbeddedDocuments;
  const written = [];
  actor.createEmbeddedDocuments = async (...data) => {
    const made = await create(...data);
    for ( const item of made ) if ( item.type === "subclass" ) {
      item.system.ruleElements = [{data: {action: {label: "Land", grantItems: {choiceId: "land", options: {}}, configuration: [{id: "land", options: [{value: "arid"}]}]}}}];
      item.update = async changes => { written.push(changes); };
    }
    return made;
  };
  let answer = null;
  const answers = [Promise.resolve(form), Promise.resolve(new FormData()), new Promise(resolve => { answer = resolve; })];
  globalThis.foundry.applications.api.DialogV2.wait = () => answers.shift();
  const before = state();
  const {levelUp} = await import("../module/applications/level-up.mjs");
  const levelled = levelUp(actor, classItem, {level: 3});
  await settled();
  assert.equal(answers.length, 0);
  written.length = 0;
  const {undoLevel: elsewhere} = await import("../module/applications/level-up.mjs?other=grants");
  assert.equal(await elsewhere(actor, classItem), true);
  const land = new FormData();
  land.append("value", "arid");
  answer(land);
  await levelled;
  assert.deepEqual([state(), written], [before, []]);
  assert.ok(globalThis.ui.notifications.warned.includes("WILDPATH.LEVELUP.UndoneMeanwhile"));
});

test("a finished level-up's record", async () => {
  const {actor, classItem, form, state, items} = await cutOffBard();
  globalThis.game.settings.get = () => false;
  const answers = [form];
  globalThis.foundry.applications.api.DialogV2.wait = async () => answers.shift() ?? new FormData();
  const {levelUp} = await import("../module/applications/level-up.mjs");
  assert.equal(await levelUp(actor, classItem, {level: 3}), true);
  const {records: [record], ...now} = state();
  const {made, owners, ...rest} = record;
  assert.deepEqual(rest, {level: 3, order: 1, adopted: [], replaced: [], health: {value: 7, gained: 7, counted: 2, before: 0}, pools: [{id: "hit-die.d8", value: 1}]});
  assert.deepEqual(made, items.slice(1).map(({id}) => id));
  assert.deepEqual(now.health, {base: 26, value: 19, perLevelFortitude: 2, max: 26});
  assert.ok(owners);
});
