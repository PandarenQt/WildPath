import {test} from "node:test";
import assert from "node:assert/strict";
import "./fixtures/restore-globals.mjs";
import "./fixtures/foundry-actor-globals.mjs";

const {default: WildPathActor, invalidateRules, untrainedArmor} = await import("../module/documents/actor.mjs");
const {attackProficient, attackTags} = await import("../module/helpers/combat-statistics.mjs");
const {speciesFacts, unmetAttunement} = await import("../module/helpers/effect-sources.mjs");
const {creatureFacts, isCreatureType} = await import("../module/helpers/creature-facts.mjs");
const {evaluatePredicate} = await import("../module/helpers/predicates.mjs");
const {evaluateRuleElement} = await import("../module/helpers/rule-elements.mjs");
const {defaultRule, ruleGaps, ruleIssues, rowsToRules, rulesToRows} = await import("../module/helpers/rule-builder.mjs");

const rule = (type, data, more={}) => ({schemaVersion: 1, id: "r", type, data, ...more});
const gear = (id, system={}) => ({id, uuid: `Actor.bearer.Item.${id}`, name: id, type: "gear", system: {active: true, modifiers: [], ruleElements: [], ...system}});
const creature = ({items=[], effects=[], system={}, ...more}={}) => {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "bearer", uuid: "Actor.bearer", name: "Bearer", effects, items,
    statuses: new Set(), flags: {}, system, allApplicableEffects: () => effects, ...more});
  invalidateRules();
  return actor;
};
const abilities = ["might", "agility"];
const edit = (rules, rows) => rowsToRules(rows, rules, {abilities}).ruleElements;

test("weapon.{item} makes its bearer proficient with that very weapon, not another of its kind, on an unlinked Token's creature too", () => {
  const own = gear("glass-axe", {ruleElements: [rule("Proficiency", {domains: ["weapon.{item}"]})]});
  const swing = weapon => ({id: `swing-${weapon}`, type: "action", flags: {wildpath: {grantedBy: weapon}},
    system: {active: true, definition: {id: "swing", attack: {type: "melee", proficient: true, weapon: {category: "martial", base: "battleaxe"}}}}});
  const items = [own, gear("other-axe"), swing("glass-axe"), swing("other-axe")];
  for ( const more of [{}, {isToken: true, uuid: "Scene.s.Token.t.Actor.bearer"}] ) {
    const actor = creature({items, system: {training: {weapons: ["simple"]}}, ...more});
    const proficient = item => attackProficient(actor, item.system.definition.attack, attackTags(actor, item.system.definition, {item}).tags);
    assert.deepEqual([proficient(items[2]), proficient(items[3])], [true, false]);
  }
});

test("a Proficiency on armor is its training: worn armor is no longer untrained; half is none", () => {
  const plate = gear("plate", {armor: "heavy"}), shield = gear("shield", {armor: "shield"});
  const untrained = (domains, level) => untrainedArmor(creature({system: {training: {armor: ["light"]}},
    items: [plate, shield, {...gear("drill", {ruleElements: [rule("Proficiency", {domains, ...(level ? {level} : {})})]}), type: "feature"}]})).map(item => item.id);
  assert.deepEqual([untrained(["armor.heavy"]), untrained(["armor.heavy", "armor.shield"]), untrained(["armor.heavy"], "half"), untrained(["check.stealth"])],
    [["shield"], [], ["plate", "shield"], ["plate", "shield"]]);
  assert.equal(evaluateRuleElement(rule("Proficiency", {domains: ["armor.cloth"]})).ok, false);
  // A Shield that trains its own wearer counts, though untrained armor's rules would not.
  assert.deepEqual(untrainedArmor(creature({system: {training: {armor: ["light"]}},
    items: [{...shield, system: {...shield.system, ruleElements: [rule("Proficiency", {domains: ["armor.shield"]})]}}]})), []);
});

test("proficientWeapon and proficientArmor ask for training, the creature's own or a rule's, a weapon by its category too", () => {
  const holds = (predicate, training, ...rules) => {
    const actor = creature({system: {training}, items: [{...gear("drill", {ruleElements: rules}), type: "feature"}]});
    return evaluatePredicate(predicate, {actor, actorSystem: actor.system}).ok;
  };
  assert.deepEqual([holds({proficientWeapon: "longsword"}, {weapons: ["martial"]}), holds({proficientWeapon: "martial"}, {weapons: ["longsword"]}),
    holds({proficientWeapon: "longsword"}, {weapons: ["simple"]}), holds({proficientWeapon: "longsword"}, {}, rule("Proficiency", {domains: ["weapon.martial"]})),
    holds({proficientArmor: "medium"}, {armor: ["medium"]}), holds({proficientArmor: "medium"}, {}),
    holds({proficientArmor: "medium"}, {}, rule("Proficiency", {domains: ["armor.medium"]}))], [true, false, false, true, true, false, true]);
  // The authority's `actorSystem` is a stored snapshot, without the training a class Item gives.
  const fighter = creature({system: {training: {weapons: ["martial"], armor: ["heavy"]}}});
  for ( const predicate of [{proficientWeapon: "martial"}, {proficientArmor: "heavy"}] ) {
    assert.equal(evaluatePredicate(predicate, {actor: fighter, actorSystem: {training: {weapons: [], armor: []}}}).ok, true);
  }
  // One that asks for itself is not proficient by that alone, and does not loop.
  assert.equal(holds({proficientArmor: "heavy"}, {}, rule("Proficiency", {domains: ["armor.heavy"]}, {predicate: {proficientArmor: "heavy"}})), false);
  for ( const wrong of [{proficientWeapon: ""}, {proficientArmor: "cloth"}, {proficientArmor: true}] ) assert.equal(evaluatePredicate(wrong, {}).code, "INVALID_PREDICATE");
  const item = gear("banner", {ruleElements: [rule("AttunementRequirement", {label: "trained with heavy armor or a martial weapon",
    requires: {any: [{proficientArmor: "heavy"}, {proficientWeapon: "martial"}]}})]});
  assert.equal(unmetAttunement(item, creature({system: {training: {weapons: ["martial"], armor: []}}})).length, 0);
  assert.equal(unmetAttunement(item, creature({system: {training: {weapons: ["simple"], armor: ["light"]}}})).length, 1);
});

test("GrantMovement extend gives a Speed or lengthens the one its creature has; walking is refused", () => {
  const speeds = (...grants) => creature({items: grants.map((data, index) => ({...gear(`g${index}`, {ruleElements: [rule("GrantMovement", data)]}), type: "feature"}))})
    .getGrantedMovement().map(({mode, distance, hover}) => [mode, distance, ...(hover ? ["hover"] : [])]);
  assert.deepEqual(speeds({mode: "swim", distance: 20, extend: true}), [["swim", 20]]);
  assert.deepEqual(speeds({mode: "swim", distance: 20, extend: true}, {mode: "swim", distance: 30}, {mode: "fly", distance: 30}), [["swim", 50], ["fly", 30]]);
  assert.deepEqual(speeds({mode: "fly", distance: 10, extend: true, hover: true}, {mode: "fly", distance: 10, extend: true}), [["fly", 20, "hover"]]);
  assert.deepEqual([{mode: "walk", distance: 5, extend: true}, {mode: "fly", distance: 5, extend: 1}, {mode: "fly", distance: 5, extend: true}]
    .map(data => evaluateRuleElement(rule("GrantMovement", data)).ok), [false, false, true]);
});

test("the rule rows offer this weapon, armor training and a lengthened Speed", () => {
  const own = edit([defaultRule("proficiency", "p")], {0: {appliesTo: "weapon.{item}"}});
  assert.deepEqual([own[0].data.domains, ruleIssues(own)], [["weapon.{item}"], []], "an Item's update with it is not refused");
  assert.deepEqual(ruleGaps([rule("Proficiency", {domains: ["armor.heavy"]})], {abilities}), []);
  const fly = edit([defaultRule("speed", "s")], {0: {speedExtend: true}});
  assert.equal(fly[0].data.extend, true);
  assert.deepEqual([rulesToRows(fly, {abilities})[0].speedExtend, ruleGaps(fly, {abilities}), ruleIssues(fly)], [true, [], []]);
  assert.equal("extend" in edit(fly, {0: {mode: "walk"}})[0].data, false, "every creature walks");
});

const feature = (id, ...rules) => ({...gear(id, {ruleElements: rules}), type: "feature"});
const bonus = (domain, value) => rule("Modifier", {domains: [domain], modifierType: "untyped", value});

test("a creature's rules change how many spells it prepares, a bonus to everything does not", async () => {
  const {preparedSpellLimit} = await import("../module/helpers/spellcasting.mjs");
  const limit = (...rules) => {
    const classItem = {type: "class", system: {levels: 1, spellcasting: {progression: "full", prepared: [4]}}};
    classItem.actor = creature({items: [feature("tome", ...rules)]});
    return preparedSpellLimit([classItem]);
  };
  assert.deepEqual([limit(), limit(bonus("spells.prepared", 2)), limit(bonus("spells.prepared", -9)), limit(bonus("all", 1))], [4, 6, 0, 4]);
  const fighter = {type: "class", system: {levels: 1}, actor: creature({items: [feature("tome", bonus("spells.prepared", 2))]})};
  assert.equal(preparedSpellLimit([fighter]), null, "a class that prepares none still has no limit");
});

test("breath: minutes added, multiplied, and the least it lasts", async () => {
  const {suffocate} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
  const turns = async (...rules) => {
    const flags = {}, effect = {statuses: new Set(["suffocating"]), flags: {wildpath: flags}, async setFlag(_scope, key, value) { flags[key] = value; }};
    await suffocate(creature({effects: [effect], items: [feature("gills", ...rules)], system: {abilities: {fortitude: {value: 14}}}, allApplicableEffects: () => []}));
    return flags.breathLeft + 1;
  };
  assert.deepEqual([await turns(), await turns(bonus("breath", 2)), await turns(bonus("breath.multiplier", 2)), await turns(bonus("breath.minimum", 15)),
    await turns(bonus("breath", -9)), await turns(bonus("breath.minimum", 1))], [30, 50, 60, 150, 3, 30]);
});

test("the rows offer both bonuses, not in an aura, and say a die in one is never rolled", () => {
  for ( const domain of ["spells.prepared", "breath"] ) {
    assert.deepEqual(ruleGaps([bonus(domain, 1)], {abilities}), []);
    assert.equal(ruleIssues([rule("Modifier", {domains: [domain], valueExpression: {type: "dice", number: 1, faces: 4}})]).length, 1);
    assert.equal(ruleIssues([rule("Aura", {radius: 10, affects: "allies", ruleElements: [bonus(domain, 1)]})]).length, 1);
  }
});

test("a CreatureType names a type; its row writes a type and a subtype", () => {
  for ( const data of [{}, {creatureType: "Undead"}, {creatureType: "undead", subtype: "Elf "}, {creatureType: "undead", subtype: 1}] ) {
    assert.equal(ruleIssues([rule("CreatureType", data)]).length, 1, JSON.stringify(data));
  }
  const [made] = edit([defaultRule("creatureType", "t")], {0: {creatureType: "fiend", creatureSubtype: " Devil"}});
  assert.deepEqual(made.data, {creatureType: "fiend", subtype: "devil"});
  assert.deepEqual([ruleIssues([made]), ruleGaps([made], {abilities})], [[], []]);
  const [beside] = edit([made], {0: {creatureTypeAdds: true}});
  assert.deepEqual(beside.data, {creatureType: "fiend", subtype: "devil", mode: "add"});
  assert.deepEqual([ruleIssues([beside]), ruleGaps([beside], {abilities})], [[], []]);
  assert.deepEqual(edit([beside], {0: {creatureTypeAdds: false}})[0].data, made.data);
  assert.equal(ruleIssues([rule("CreatureType", {creatureType: "undead", mode: "replace"})]).length, 1);
});

test("a creature that counts as two types is met by either, in its own data and in an event's facts", () => {
  const actor = {system: {details: {type: "humanoid", subtype: "", types: ["undead"], subtypes: ["elf"]}}};
  const asks = (path, value, context) => evaluatePredicate({equals: {path, value}}, context).ok;
  for ( const type of ["humanoid", "undead"] ) assert.equal(asks("actor.system.details.type", type, {actor}), true, type);
  assert.equal(asks("actor.system.details.type", "fiend", {actor}), false);
  assert.equal(evaluatePredicate({not: {oneOf: {path: "actor.system.details.type", values: ["undead", "ooze"]}}}, {actor}).ok, false);
  const attack = creatureFacts(actor, "target");
  assert.deepEqual(attack, {targetType: "humanoid", targetSubtype: null, targetTypes: ["undead"], targetSubtypes: ["elf"]});
  assert.deepEqual([asks("attack.targetType", "undead", {attack}), asks("attack.targetSubtype", "elf", {attack}), asks("attack.targetType", "elf", {attack})], [true, true, false]);
  assert.deepEqual(creatureFacts({system: {details: {type: "ooze"}}}, "saver"), {saverType: "ooze", saverSubtype: null}, "one type: the facts as before");
  assert.deepEqual(["humanoid", "undead", "ooze", ""].map(type => isCreatureType(actor, type)), [true, true, false, false]);
  assert.deepEqual(speciesFacts(actor), {elf: true}, "a subtype it also has names its species as its own does");
  // Another list of the same name beside a value is no such pair.
  assert.equal(asks("event.data.damageType", "cold", {event: {data: {damageType: "fire", damageTypes: ["cold"]}}}), false);
});

test("gear that needs attunement gives its rules once attuned; one says it counts either way, one only before", () => {
  const rules = [bonus("save", 1), rule("Modifier", {domains: ["save"], modifierType: "untyped", value: 10, attunement: "any"}, {id: "b"}),
    rule("Modifier", {domains: ["save"], modifierType: "untyped", value: 100, attunement: "unattuned"}, {id: "c"})];
  const saves = (attunement, ruleElements=rules, more={}) => creature({items: [gear("crown", {attunement, ruleElements,
    modifiers: [{id: "plain", label: "", type: "untyped", value: 1000, domains: ["save"]}], ...more})]}).getStatistic("save").totalModifier;
  assert.deepEqual([saves("required"), saves("attuned"), saves(""), saves("required", rules.slice(0, 1)), saves("required", rules, {active: false})],
    [110, 1011, 1011, 0, 0]);
  assert.equal(ruleIssues([rule("Modifier", {domains: ["save"], value: 1, attunement: "attuned"})]).length, 1);
});

test("its row says when it counts, a Trigger's too, and keeps it as the rest of the row changes", () => {
  const [made] = edit([bonus("save", 1)], {0: {attunement: "any"}});
  assert.equal(made.data.attunement, "any");
  assert.deepEqual([ruleIssues([made]), ruleGaps([made], {abilities})], [[], []]);
  assert.equal(edit([made], {0: {kind: "rollMode"}})[0].data.attunement, "any");
  assert.equal("attunement" in edit([made], {0: {attunement: ""}})[0].data, false);
  const [trigger] = edit([defaultRule("trigger", "t")], {0: {attunement: "unattuned"}});
  assert.deepEqual([trigger.data.attunement, ruleGaps([trigger], {abilities})], ["unattuned", []]);
  assert.equal(edit([trigger], {0: {when: "killed"}})[0].data.attunement, "unattuned");
});
