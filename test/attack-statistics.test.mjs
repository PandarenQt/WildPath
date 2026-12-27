import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

// Only the globals needed to import the real Actor class; no Foundry schema emulation.
globalThis.Actor = class {};
globalThis.foundry = {
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {resolveActorAttackStatistic, resolveActorDefense} = await import("../module/helpers/combat-statistics.mjs");

const modifier = (id, domains, value, extra={}) => ({id, label: id, domains, type: "untyped", value, enabled: true, ...extra});
const item = (id, type, modifiers) => ({id, uuid: `Actor.fighter.Item.${id}`, type, system: {active: true, modifiers}});

function fighter() {
  const proficiency = item("proficiency", "feature", [modifier("proficiency", ["attack"], 2)]);
  const archery = item("archery", "feature", [modifier("archery", ["attack.ranged"], 2)]);
  const keenEye = item("keen-eye", "feature", [modifier("keen-eye", ["attack"], 1, {predicate: {tagsAny: ["ranged"]}})]);
  const both = item("battle-focus", "feature", [modifier("battle-focus", ["attack", "attack.melee"], 1)]);
  const sword = item("sword", "action", [modifier("sword-plus-two", ["attack.weapon"], 2)]);
  const bow = item("bow", "action", []);
  const actor = Object.assign(Object.create(WildPathActor.prototype), {
    id: "fighter", uuid: "Actor.fighter", effects: [],
    items: [proficiency, archery, keenEye, both, sword, bow],
    system: {defenses: {ac: {value: 14}}}
  });
  actor.allApplicableEffects = () => [];
  return {actor, sword, bow};
}

test("every matching attack domain stacks, and each modifier applies only where its source and predicate allow", () => {
  const {actor, sword, bow} = fighter();
  const melee = resolveActorAttackStatistic(actor, {type: "melee", statistic: "weapon"}, {item: sword});
  // proficiency 2 (attack) + battle focus 1 (attack + attack.melee, counted once) + the sword's own +2.
  assert.equal(melee.totalModifier, 5);
  const ranged = resolveActorAttackStatistic(actor, {type: "ranged", statistic: "weapon"}, {item: bow});
  // proficiency 2 + archery 2 (attack.ranged) + keen eye 1 (predicate: ranged) + battle focus 1; never the sword's +2.
  assert.equal(ranged.totalModifier, 6);
  const applied = ranged.source.statistic.applied.map(entry => entry.id).sort();
  assert.deepEqual(applied, ["archery", "battle-focus", "keen-eye", "proficiency"]);
});

test("an Action's own modifiers count only for that Action, never Actor-wide", () => {
  const {actor, sword} = fighter();
  assert.equal(actor.getStatistic("attack.weapon").totalModifier, 0, "a sheet-level read excludes the sword's bonus");
  assert.equal(actor.getStatistic("attack.weapon", {item: sword}).totalModifier, 2);
});

test("defenses stack their domains too", () => {
  const {actor} = fighter();
  actor.items.push(item("shield", "gear", [modifier("shield", ["defense.ac"], 2)]),
    item("ring", "gear", [modifier("ring", ["ac"], 1)]));
  assert.equal(resolveActorDefense(actor, "ac").value, 17, "14 + defense.ac 2 + ac 1");
});

test("a RuleElement's own predicate sees the attack's tags and the creature's conditions", () => {
  const rule = (id, domains, value, predicate) => ({schemaVersion: 1, id, type: "Modifier", data: {domains, value}, predicate});
  const feat = {id: "feat", uuid: "Actor.barbarian.Item.feat", type: "feature", system: {active: true, modifiers: [], ruleElements: [
    rule("sharpshooter", ["attack"], 1, {tagsAny: ["ranged"]}),
    rule("rage", ["attack"], 2, {hasCondition: "raging"})
  ]}};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "barbarian", uuid: "Actor.barbarian", effects: [],
    items: [feat], statuses: new Set(), system: {}});
  actor.allApplicableEffects = () => [];
  const melee = () => resolveActorAttackStatistic(actor, {type: "melee", statistic: "weapon"}).totalModifier;
  assert.equal(melee(), 0, "not ranged, not raging");
  assert.equal(resolveActorAttackStatistic(actor, {type: "ranged", statistic: "weapon"}).totalModifier, 1, "the ranged tag reaches the rule");
  actor.statuses.add("raging");
  assert.equal(melee(), 2, "the raging condition reaches the rule");
});

test("damage adds the weapon's ability modifier and the creature's damage bonuses, each where it applies", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const rule = (id, domains, value, predicate=null) => ({schemaVersion: 1, id, type: "Modifier", data: {domains, value}, predicate});
  const feat = {id: "rage", uuid: "Actor.barbarian.Item.rage", type: "feature", system: {active: true, modifiers: [], ruleElements: [
    rule("rage-damage", ["damage.melee"], 2, {hasCondition: "raging"}),
    rule("spell-power", ["damage.spell"], 1)
  ]}};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "barbarian", uuid: "Actor.barbarian", effects: [],
    items: [feat], statuses: new Set(), system: {abilities: {might: {value: 16}}}});
  actor.allApplicableEffects = () => [];
  const weapon = (type, provenance="weapon-base") => ({attack: {type, statistic: "weapon"},
    damage: [{id: "hit", expression: {type: "dice", number: 1, faces: 8}, provenance}]});
  assert.deepEqual(actionCombatStatistics(actor, weapon("melee")).damage, {modifierTotal: 3}, "Might only");
  actor.statuses.add("raging");
  assert.deepEqual(actionCombatStatistics(actor, weapon("melee")).damage, {modifierTotal: 5}, "Might and Rage");
  assert.equal(actionCombatStatistics(actor, weapon("ranged")).damage, null,
    "Rage is melee only, and a ranged weapon uses Agility (+0 here)");
  const firebolt = {tags: ["spell"], attack: {type: "ranged", statistic: "spell"},
    damage: [{id: "fire", expression: {type: "dice", number: 1, faces: 10}, provenance: "spell-base"}]};
  assert.deepEqual(actionCombatStatistics(actor, firebolt).damage, {modifierTotal: 1}, "a spell bonus, but no ability modifier");
  assert.equal(actionCombatStatistics(actor, {attack: {type: "melee", statistic: "weapon"}}).damage, null, "no damage, no modifier");
});

test("extra damage rules join a matching attack's damage, and a once-per-turn rule drops out once used this turn", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const {validateRuleElementDefinition, evaluateRuleElement} = await import("../module/helpers/rule-elements.mjs");
  const sneak = {schemaVersion: 1, id: "sneak", type: "ExtraDamage",
    data: {domains: ["damage.melee"], expression: {type: "dice", number: 1, faces: 6}, damageType: "fire", once: "turn"}};
  assert.equal(validateRuleElementDefinition(sneak).ok, true);
  assert.equal(evaluateRuleElement({...sneak, data: {...sneak.data, domains: []}}).ok, false, "domains are required");
  assert.equal(evaluateRuleElement({...sneak, data: {...sneak.data, once: "round"}}).ok, false, "once is per turn only");
  const feature = {id: "flame-strike", uuid: "Actor.rogue.Item.flame-strike", type: "feature",
    system: {active: true, modifiers: [], ruleElements: [sneak]}};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "rogue", uuid: "Actor.rogue", effects: [],
    items: [feature], statuses: new Set(), flags: {}, system: {}});
  actor.allApplicableEffects = () => [];
  const melee = {attack: {type: "melee", statistic: "weapon"}, damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 4},
    provenance: "weapon-base"}]};
  const extra = actionCombatStatistics(actor, melee, {turn: "c:1:0"}).damage.extraComponents;
  assert.deepEqual(extra.map(entry => [entry.damageType, entry.expression.faces, entry.once?.turn]), [["fire", 6, "c:1:0"]]);
  assert.equal(actionCombatStatistics(actor, {...melee, attack: {type: "ranged", statistic: "weapon"}}, {turn: "c:1:0"}).damage, null,
    "a ranged attack is not a melee hit");
  actor.flags = {wildpath: {onceUsed: {[extra[0].once.key]: "c:1:0"}}};
  assert.equal(actionCombatStatistics(actor, melee, {turn: "c:1:0"}).damage, null, "used this turn");
  assert.equal(actionCombatStatistics(actor, melee, {turn: "c:1:1"}).damage.extraComponents.length, 1, "the next turn it is back");
  assert.equal(actionCombatStatistics(actor, melee, {turn: null}).damage.extraComponents[0].once, undefined, "no limit outside combat");
  // Savage Attacker: a weapon's damage rolled twice, once a turn; not a spell's, not once used this turn.
  const savage = Object.assign(Object.create(WildPathActor.prototype), {id: "savage", uuid: "Actor.savage", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items: [{id: "feat", type: "feature", flags: {wildpath: {damageTwice: true}},
      system: {active: true, modifiers: [], ruleElements: []}}]});
  const axe = {...melee, tags: ["weapon"]};
  // Its use is the feature's own (`<item>-damageTwice`), so two such features never share one.
  assert.deepEqual(actionCombatStatistics(savage, axe, {turn: "c:1:0"}).damage.bestOfTwo, {once: {key: "feat-damageTwice", turn: "c:1:0"}});
  // A weapon attack is one by its statistic (a pack weapon's Action has no "weapon" tag); a spell attack is not.
  assert.deepEqual(actionCombatStatistics(savage, melee, {turn: "c:1:0"}).damage.bestOfTwo, {once: {key: "feat-damageTwice", turn: "c:1:0"}});
  assert.equal(actionCombatStatistics(savage, {...melee, attack: {type: "melee", statistic: "spell"}, tags: ["spell"]}, {turn: "c:1:0"})
    .damage?.bestOfTwo, undefined, "not a weapon");
  savage.flags = {wildpath: {onceUsed: {"feat-damageTwice": "c:1:0"}}};
  assert.equal(actionCombatStatistics(savage, axe, {turn: "c:1:0"}).damage?.bestOfTwo, undefined, "used this turn");
  // A homebrew feature with the shape (`{tagsAll, once}`): melee weapon attacks only, its own use.
  savage.items.push({id: "heavy", type: "feature", flags: {wildpath: {damageTwice: {tagsAll: ["melee"], once: "turn"}}},
    system: {active: true, modifiers: [], ruleElements: []}});
  assert.deepEqual(actionCombatStatistics(savage, axe, {turn: "c:1:0"}).damage.bestOfTwo, {once: {key: "heavy-damageTwice", turn: "c:1:0"}},
    "Savage Attacker's use is spent: Heavy Hitter's own still applies");
  const bow = {...axe, attack: {type: "ranged", statistic: "weapon"}};
  assert.equal(actionCombatStatistics(savage, bow, {turn: "c:1:0"}).damage?.bestOfTwo, undefined, "a ranged attack: none");
  savage.items[1].flags.wildpath.damageTwice = {tagsAll: ["melee"], once: null};
  savage.flags = {wildpath: {onceUsed: {"feat-damageTwice": "c:1:0", "heavy-damageTwice": "c:1:0"}}};
  assert.deepEqual(actionCombatStatistics(savage, axe, {turn: "c:1:0"}).damage.bestOfTwo, {}, "`once: null`: every hit");
  feature.system.ruleElements = [{...sneak, id: "reduced", data: {...sneak.data, once: undefined, subtract: true}}];
  assert.equal(actionCombatStatistics(actor, melee, {turn: null}).damage.extraComponents[0].metadata.subtract, true,
    "a penalty (Reduce) is marked on its component");
});

test("Sneak Attack: a Finesse or ranged weapon, with Advantage or an ally beside the target, deals extra damage of its own type", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const sneak = {schemaVersion: 1, id: "sneak-attack", type: "ExtraDamage", predicate: {all: [
    {tagsAny: ["finesse", "ranged"]},
    {any: [{equals: {path: "attack.rollMode", value: "advantage"}}, {all: [{equals: {path: "attack.allyNearTarget", value: true}},
      {not: {equals: {path: "attack.rollMode", value: "disadvantage"}}}]}]}]},
    data: {domains: ["damage.weapon"], expression: {type: "dice", number: 2, faces: 6}, once: "turn"}};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "rogue", uuid: "Actor.rogue", effects: [], statuses: new Set(),
    flags: {}, system: {}, items: [{id: "sneak", uuid: "Actor.rogue.Item.sneak", type: "feature", system: {active: true, modifiers: [],
      ruleElements: [sneak]}}]});
  actor.allApplicableEffects = () => [];
  const rapier = {attack: {type: "melee", statistic: "weapon", properties: ["finesse"]},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "piercing", provenance: "weapon-base"}]};
  const extra = (definition, attack) => actionCombatStatistics(actor, definition, {context: {attack}}).damage?.extraComponents ?? [];
  assert.deepEqual(extra(rapier, {rollMode: "advantage"}).map(entry => [entry.damageType, entry.expression.number]), [["piercing", 2]],
    "the weapon's own damage type");
  // Each carries the modes it holds under (`metadata.rollModes`), as a cancel or a rider may still change the attack's
  // before its d20 (Warding Flare): only a hit rolled with one of them deals it.
  const modes = attack => extra(rapier, attack).map(entry => entry.metadata.rollModes);
  assert.deepEqual(modes({rollMode: "advantage"}), [["advantage"]], "Advantage alone");
  assert.deepEqual(modes({rollMode: "normal", allyNearTarget: true}), [["normal", "advantage"]], "an ally beside the target");
  assert.deepEqual(modes({rollMode: "disadvantage", allyNearTarget: true}), [["normal", "advantage"]], "but not with Disadvantage");
  assert.deepEqual(modes({rollMode: "normal"}), [["advantage"]], "neither: only if Advantage comes");
  const club = {...rapier, attack: {type: "melee", statistic: "weapon"}};
  assert.equal(extra(club, {rollMode: "advantage"}).length, 0, "not a Finesse weapon");
  const bow = {...rapier, attack: {type: "ranged", statistic: "weapon"}};
  assert.equal(extra(bow, {rollMode: "advantage"}).length, 1, "a ranged weapon");
});

test("an attack with a bound weapon carries its weapon and enchanted:<key> for each working binding on that weapon alone (wave E B6)", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const slaying = {schemaVersion: 1, id: "slaying", type: "ExtraDamage", predicate: {tagsAll: ["enchanted:slayer"]},
    data: {domains: ["damage.weapon"], expression: {type: "dice", number: 1, faces: 6}, damageType: "necrotic"}};
  const binding = (key, extra={}) => ({flags: {wildpath: {enchantment: {key}}}, disabled: false, isSuppressed: false, ...extra});
  const gear = (id, effects) => ({id, uuid: `Actor.hero.Item.${id}`, type: "gear", system: {active: true, modifiers: []}, effects});
  const strike = (id, grantedBy=null, effects=[]) => ({id, uuid: `Actor.hero.Item.${id}`, type: "action", effects,
    flags: grantedBy ? {wildpath: {grantedBy}} : {}, system: {active: true, modifiers: []}});
  const hero = items => Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", effects: [],
    statuses: new Set(), flags: {}, system: {}, allApplicableEffects: () => [], items: [{id: "feat", uuid: "Actor.hero.Item.feat",
      type: "feature", system: {active: true, modifiers: [], ruleElements: [slaying]}}, ...items]});
  const sword = {attack: {type: "melee", statistic: "weapon", weapon: {category: "martial", melee: true}},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const read = (items, item) => {
    const statistics = actionCombatStatistics(hero(items), sword, {item});
    return [statistics.attack.enchantments ?? [], (statistics.damage?.extraComponents ?? []).map(entry => entry.metadata.ruleId)];
  };
  const granted = strike("sword-strike", "sword");
  assert.deepEqual(read([gear("sword", [binding("slayer"), binding("bright")]), granted], granted), [["slayer", "bright"], ["slaying"]],
    "each working binding on the gear granting the attack, which an extra damage predicate sees");
  assert.deepEqual(read([gear("sword", [binding("slayer", {disabled: true})]), granted], granted), [[], []], "a disabled binding");
  assert.deepEqual(read([gear("sword", [binding("slayer", {isSuppressed: true})]), granted], granted), [[], []],
    "a suppressed binding (unattuned, or its gear unequipped)");
  assert.deepEqual(read([gear("sword", []), gear("axe", [binding("slayer")]), granted], granted), [[], []], "another weapon's binding");
  const dagger = strike("dagger", null, [binding("slayer")]);
  assert.deepEqual(read([dagger], dagger), [["slayer"], ["slaying"]], "a weapon that is its own attack Action");
  assert.deepEqual(read([dagger], null), [[], []], "no Item, no weapon");
  // Its weapon too, for its events' `weapon:<id>` (a binding's own hit rider answers `weapon:{{host}}`).
  assert.equal(actionCombatStatistics(hero([gear("sword", []), granted]), sword, {item: granted}).attack.weaponId, "sword");
  assert.equal(actionCombatStatistics(hero([dagger]), sword, {item: dagger}).attack.weaponId, "dagger");
  assert.equal(actionCombatStatistics(hero([dagger]), sword).attack.weaponId, undefined);
  // The other forms of a weapon whose attacks are Items of their own, with their bindings.
  const form = (id, effects=[]) => ({...strike(id, null, effects), flags: {wildpath: {source: {id: "spear"}}}, system: {active: true, modifiers: [],
    definition: {id, attack: sword.attack}}});
  const [stab, thrown] = [form("stab", [binding("slayer")]), form("thrown")];
  const {weaponId, weaponFormIds, enchantments, magical} = actionCombatStatistics(hero([stab, thrown]), sword, {item: thrown}).attack;
  assert.deepEqual({weaponId, weaponFormIds, enchantments, magical}, {weaponId: "thrown", weaponFormIds: ["stab"], enchantments: ["slayer"], magical: true});
  // Each Item it is with, a weapon or not: its own, what brought it and its other forms (its events' `item:<id>`).
  const itemsOf = (definition, item, items=[item]) => actionCombatStatistics(hero(items), definition, {item}).attack.itemIds;
  assert.deepEqual(itemsOf(sword, thrown, [stab, thrown]), ["thrown", "stab"]);
  assert.deepEqual(itemsOf(sword, granted), ["sword-strike", "sword"]);
  assert.deepEqual(itemsOf({attack: {type: "melee", statistic: "weapon"}}, strike("bite")), ["bite"], "a Bite of no weapon kind");
  assert.equal(itemsOf(sword, null, []), undefined);
});

test("2024 Armor Class: a typed AC wins; else worn armor, else the best unarmored way; a Shield adds", () => {
  const armorClass = (id, value, armor=false) => ({id, uuid: `Actor.hero.Item.${id}`, type: "gear", system: {active: true, modifiers: [],
    ruleElements: [{schemaVersion: 1, id, type: "ArmorClass", data: {value, ...(armor ? {armor: true} : {})}}]}});
  const agility = {type: "ability-modifier", ability: "agility"};
  const hero = (items, typed=null, type="character") => Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero",
    type, effects: [], items, system: {defenses: {ac: {value: typed}}, abilities: {agility: {value: 16}, fortitude: {value: 14}}},
    allApplicableEffects: () => []});
  assert.equal(resolveActorDefense(hero([]), "ac").value, 13, "unarmored: 10 + Agility modifier 3");
  assert.equal(resolveActorDefense(hero([], null, "npc"), "ac").value, 13, "any creature without a typed AC");
  const chain = armorClass("chain-mail", 16, true);
  const breastplate = armorClass("breastplate", {type: "add", terms: [{type: "constant", value: 14}, {type: "min", terms: [agility,
    {type: "constant", value: 2}]}]}, true);
  const unarmoredDefense = armorClass("unarmored-defense", {type: "add", terms: [{type: "constant", value: 10}, agility,
    {type: "ability-modifier", ability: "fortitude"}]});
  assert.equal(resolveActorDefense(hero([breastplate]), "ac").value, 16, "medium armor: 14 + Agility up to 2");
  assert.equal(resolveActorDefense(hero([unarmoredDefense]), "ac").value, 15, "Unarmored Defense: 10 + 3 + 2");
  assert.equal(resolveActorDefense(hero([unarmoredDefense, chain]), "ac").value, 16, "wearing armor, Unarmored Defense does not count");
  assert.equal(resolveActorDefense(hero([{...chain, system: {...chain.system, active: false}}]), "ac").value, 13, "unequipped");
  const shield = item("shield", "gear", [modifier("shield", ["defense.ac"], 2)]);
  assert.equal(resolveActorDefense(hero([chain, shield]), "ac").value, 18, "a Shield adds to armor");
  assert.equal(resolveActorDefense(hero([chain], 1), "ac").value, 1, "a typed AC wins, even below the armor's");
  assert.equal(resolveActorDefense(hero([chain, shield], 15, "npc"), "ac").value, 17, "a stat block's AC, and bonuses still add");
});

test("a magic item that needs attunement gives its rules only while attuned (2024)", () => {
  const {actor} = fighter();
  const cloak = {id: "cloak", uuid: "Actor.fighter.Item.cloak", type: "gear", system: {active: true, attunement: "required", modifiers: [],
    ruleElements: [{schemaVersion: 1, id: "cloak", type: "Modifier", data: {domains: ["defense.ac"], value: 1}}]}};
  actor.items.push(cloak);
  assert.equal(resolveActorDefense(actor, "ac").value, 14, "equipped, not attuned");
  cloak.system.attunement = "attuned";
  assert.equal(resolveActorDefense(actor, "ac").value, 15);
});

test("skill checks (G8): the skill's own ability, and the proficiency bonus once for proficiency and twice for expertise", async () => {
  const {resolveActorCheckStatistic} = await import("../module/helpers/combat-statistics.mjs");
  const rogue = proficiency => Object.assign(Object.create(WildPathActor.prototype), {id: "rogue", uuid: "Actor.rogue", type: "character",
    effects: [], items: [], allApplicableEffects: () => [], system: {details: {level: 5}, abilities: {agility: {value: 16}, wits: {value: 12}},
      skills: {stealth: {proficiency}}}});
  assert.equal(resolveActorCheckStatistic(rogue(0), {skill: "stealth"}).totalModifier, 3, "Stealth uses Agility (+3)");
  assert.equal(resolveActorCheckStatistic(rogue(1), {skill: "stealth"}).totalModifier, 6, "+3 proficiency at level 5");
  assert.equal(resolveActorCheckStatistic(rogue(2), {skill: "stealth"}).totalModifier, 9, "expertise: twice");
  assert.equal(resolveActorCheckStatistic(rogue(2), {ability: "wits", skill: "stealth"}).totalModifier, 7, "a check that names another ability");
});

test("Hit Dice (G8): one per class level, by each class's die size", async () => {
  const {deriveClassData} = await import("../module/helpers/spellcasting.mjs");
  assert.deepEqual(deriveClassData([{id: "fighter", level: 3, hitDie: 10}, {id: "wizard", level: 2, hitDie: 6},
    {id: "paladin", level: 1, hitDie: 10}, {id: "old", level: 4}]).hitDice, {"hit-die.d10": 4, "hit-die.d6": 2});
});

test("class records come from class and subclass Items (G8): levels, Hit Die, spellcasting, subclasses, the original class", async () => {
  const {classRecordsFromItems} = await import("../module/documents/actor.mjs");
  const item = (type, name, system) => ({type, name, system});
  const records = classRecordsFromItems([
    item("class", "Wizard", {identifier: "wizard", levels: 3, hitDie: 6, original: false, spellcasting: {progression: "full", ability: "intellect"}}),
    item("class", "Fighter", {identifier: "", levels: 2, hitDie: 10, original: true, spellcasting: {progression: "none", ability: ""}}),
    item("subclass", "Evoker", {identifier: "evoker", classIdentifier: "wizard"}),
    item("feature", "Second Wind", {})]);
  assert.deepEqual(records, [
    {id: "wizard", name: "Wizard", level: 3, hitDie: 6, original: false, subclasses: ["evoker"], spellcasting: {progression: "full", ability: "intellect"}},
    {id: "fighter", name: "Fighter", level: 2, hitDie: 10, original: true, subclasses: [], spellcasting: {progression: "none", ability: ""}}]);
  assert.equal(classRecordsFromItems([item("class", "Rogue", {levels: 1, hitDie: 8})])[0].original, true, "the first, when none is marked");
});

test("armor worn without training (2024): Disadvantage on Might and Agility tests, and a Shield gives no AC", async () => {
  const {untrainedArmor} = await import("../module/documents/actor.mjs");
  const gear = (id, armor, ruleElements) => ({id, uuid: `Actor.wizard.Item.${id}`, name: id, type: "gear",
    system: {active: true, armor, modifiers: [], ruleElements}});
  const shield = gear("shield", "shield", [{schemaVersion: 1, id: "shield", type: "Modifier", data: {domains: ["defense.ac"], value: 2}}]);
  const plate = gear("plate", "heavy", []);
  const wizard = (armor, items) => Object.assign(Object.create(WildPathActor.prototype), {id: "wizard", uuid: "Actor.wizard", effects: [],
    items, system: {defenses: {ac: {value: 12}}, training: {armor}}, allApplicableEffects: () => []});
  const modes = (actor, domains) => actor.getRollModes(domains).map(entry => entry.mode);

  const untrained = wizard(["light"], [shield, plate]);
  assert.deepEqual(untrainedArmor(untrained).map(item => item.id), ["shield", "plate"]);
  assert.equal(resolveActorDefense(untrained, "ac").value, 12, "the untrained Shield gives nothing");
  assert.deepEqual(modes(untrained, ["save", "save.agility"]), ["disadvantage"]);
  assert.deepEqual(modes(untrained, ["check", "check.might"]), ["disadvantage"]);
  assert.deepEqual(modes(untrained, ["attack", "attack.melee", "attack.might"]), ["disadvantage"]);
  assert.deepEqual(modes(untrained, ["save", "save.wits"]), [], "only Might and Agility");

  const trained = wizard(["light", "heavy", "shield"], [shield, plate]);
  assert.equal(resolveActorDefense(trained, "ac").value, 14);
  assert.deepEqual(modes(trained, ["save.agility"]), []);
  assert.deepEqual(untrainedArmor(wizard([], [shield, plate])), [], "no armor training at all: a stat block wears what it wears");
  assert.deepEqual(modes(wizard(["light"], [shield]), ["save.agility"]), [], "an untrained Shield alone only loses its AC");
});

test("Hunter's Mark: the target's mark adds its caster's extra damage on that caster's attacks only", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const mark = {schemaVersion: 1, id: "hunters-mark-damage", type: "ExtraDamage",
    data: {domains: ["attacked"], expression: {type: "dice", number: 1, faces: 6}, damageType: "force"},
    predicate: {equals: {path: "attack.fromAttacker.hunters-mark", value: true}}};
  const creature = (id, rules=[]) => Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, effects: [],
    statuses: new Set(), flags: {}, system: {}, items: [{id: "marked", uuid: `Actor.${id}.Item.marked`, type: "feature",
      system: {active: true, modifiers: [], ruleElements: rules}}], allApplicableEffects: () => []});
  const ranger = creature("ranger");
  const wolf = creature("wolf", [mark]);
  const bow = {attack: {type: "ranged", statistic: "weapon"},
    damage: [{id: "arrow", expression: {type: "dice", number: 1, faces: 8}, damageType: "piercing", provenance: "weapon-base"}]};
  const extra = (target, fromAttacker) => actionCombatStatistics(ranger, bow, {target, context: {attack: {type: "ranged", fromAttacker}}})
    .damage?.extraComponents ?? [];
  assert.deepEqual(extra(wolf, {"hunters-mark": true}).map(entry => [entry.damageType, entry.expression.faces]), [["force", 6]],
    "the caster's own mark");
  assert.equal(extra(wolf, {}).length, 0, "someone else's attack: the mark is not theirs");
  assert.equal(extra(null, {"hunters-mark": true}).length, 0, "no single target named");
  const fireBolt = {damage: [{id: "fire", expression: {type: "dice", number: 1, faces: 10}, damageType: "fire"}],
    save: {ability: "agility"}};
  assert.equal(actionCombatStatistics(ranger, fireBolt, {target: wolf, context: {attack: {fromAttacker: {"hunters-mark": true}}}})
    .damage?.extraComponents?.length ?? 0, 0, "only an attack roll");
});

test("two casters' marks on one creature: each adds only their own die (Hunter's Mark moved to it, Hex)", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const {conditionsFrom} = await import("../module/helpers/effect-sources.mjs");
  const bow = {attack: {type: "ranged", statistic: "weapon"},
    damage: [{id: "arrow", expression: {type: "dice", number: 1, faces: 8}, damageType: "piercing", provenance: "weapon-base"}]};
  for ( const [file, slug] of [["hunter-s-mark-move-mark-19luilffux18v000", "hunters-mark"], ["hex-curse-new-creature-sv2c511z0x3eb000", "hex"]] ) {
    const {ruleElements} = JSON.parse(readFileSync(new URL(`../packs/_source/srd-items/${file}.json`, import.meta.url), "utf8"))
      .system.definition.effects.find(effect => effect.slug === slug);
    const creature = (id, givers=[]) => Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, flags: {},
      system: {}, items: [], statuses: new Set(givers.length ? [slug] : []), effects: givers.map(giver => ({id: `by-${giver}`, type: "effect",
        statuses: new Set([slug]), system: {ruleElements}, flags: {wildpath: {conditionEffect: {sourceRef: `Actor.${giver}`}}}}))});
    const dice = (attacker, goblin) => (actionCombatStatistics(attacker, bow, {target: goblin,
      context: {attack: {type: "ranged", fromAttacker: conditionsFrom(goblin, attacker)}}}).damage?.extraComponents ?? [])
      .map(entry => entry.metadata.effectId);
    const goblin = creature("goblin", ["first", "second"]);
    assert.deepEqual(["first", "second", "other"].map(id => dice(creature(id), goblin)), [["by-first"], ["by-second"], []], slug);
  }
});

test("extra damage from unidentified gear, or an effect on it, is not named by its real name (its card row)", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const rule = id => ({schemaVersion: 1, id, type: "ExtraDamage",
    data: {domains: ["damage"], expression: {type: "constant", value: 7}, damageType: "bludgeoning"}});
  const ring = identified => ({id: "ring", uuid: "Actor.hero.Item.ring", name: "Ring of Smiting", type: "gear",
    _source: {system: {identified, unidentified: {name: "Plain Ring"}}}, system: {active: true, modifiers: [], ruleElements: [rule("ring")]}});
  const hero = identified => {
    const gear = ring(identified);
    const glow = {id: "glow", uuid: "Actor.hero.Item.ring.ActiveEffect.glow", name: "Smiting Glow", parent: gear, disabled: false,
      system: {ruleElements: [rule("glow")]}};
    return Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", effects: [], statuses: new Set(),
      flags: {}, system: {}, items: [gear], allApplicableEffects: () => [glow]});
  };
  const club = {attack: {type: "melee", statistic: "weapon"},
    damage: [{id: "club", expression: {type: "dice", number: 1, faces: 4}, damageType: "bludgeoning", provenance: "weapon-base"}]};
  const names = identified => actionCombatStatistics(hero(identified), club, {}).damage.extraComponents
    .map(entry => [entry.metadata.ruleId, entry.metadata.sourceName ?? null]);
  assert.deepEqual(names(true), [["ring", "Ring of Smiting"], ["glow", "Smiting Glow"]]);
  assert.deepEqual(names(false), [["ring", null], ["glow", null]], "the GM's client reads the real name; the card must not show it");
});

test("a weapon's attack names its weapon and ability among its tags, so a rule can reach that weapon alone", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const seen = [];
  const actor = {system: {abilities: {might: {value: 16}, agility: {value: 12}}, proficiencyBonus: 2},
    getStatistic: (domains, {tags=[]}={}) => { seen.push(tags); return {totalModifier: 0}; }};
  const definition = {attack: {type: "melee", statistic: "weapon", weapon: {base: "longsword"}},
    damage: [{id: "d", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  actionCombatStatistics(actor, definition, {item: {id: "sword-attack", flags: {wildpath: {grantedBy: "sword"}}}});
  assert.ok(seen.every(tags => tags.includes("weapon:sword")), JSON.stringify(seen));
  assert.ok(seen[0].includes("might"), "the attack roll's tags carry its ability");
});

test("Colossus Slayer and Frenzy (SRD): extra weapon damage when the target is missing Hit Points, or while raging and Reckless", async () => {
  const fs = await import("node:fs");
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const rules = file => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${file}.json`, "utf8")).system.ruleElements;
  const actorWith = (file, statuses=[]) => {
    const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", effects: [], statuses: new Set(statuses),
      flags: {}, system: {classes: [{id: "barbarian", level: 9}]}, items: [{id: "f", uuid: "Actor.hero.Item.f", type: "feature",
        system: {active: true, modifiers: [], ruleElements: rules(file)}}]});
    actor.allApplicableEffects = () => [];
    return actor;
  };
  const axe = {attack: {type: "melee", statistic: "weapon", ability: "might"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 12}, damageType: "slashing", provenance: "weapon-base"}]};
  const extra = (actor, attack) => actionCombatStatistics(actor, axe, {context: {attack}}).damage?.extraComponents ?? [];
  const slayer = actorWith("hunter-s-prey-phbrgrHuntersPre");
  assert.deepEqual(extra(slayer, {targetDamaged: true}).map(entry => [entry.damageType, entry.expression.faces]), [["slashing", 8]]);
  assert.equal(extra(slayer, {targetDamaged: false}).length, 0, "an unhurt target");
  assert.equal(extra(actorWith("frenzy-phbbrbFrenzy0000", ["raging", "reckless"]), {}).length, 1);
  assert.equal(extra(actorWith("frenzy-phbbrbFrenzy0000", ["raging"]), {}).length, 0, "not Reckless");
});

test("spell riders (SRD): Potent Spellcasting on a cantrip, Empowered Evocation, Elemental Affinity's type, Disciple of Life's 2 + level", async () => {
  const fs = await import("node:fs");
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const pack = prefix => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith(prefix))}`, "utf8"));
  const caster = rules => {
    const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "caster", uuid: "Actor.caster", effects: [], statuses: new Set(),
      flags: {}, system: {abilities: {wits: {value: 16}, intellect: {value: 18}, presence: {value: 14}}},
      items: [{id: "f", uuid: "Actor.caster.Item.f", type: "feature", system: {active: true, modifiers: [], ruleElements: rules}}]});
    actor.allApplicableEffects = () => [];
    return actor;
  };
  const fireBolt = pack("fire-bolt-").system.definition;
  const fireball = pack("fireball-").system.definition;
  assert.deepEqual(fireBolt.tags, ["spell", "cantrip", "school:evocation", "spell:fire-bolt", "component:verbal", "component:somatic", "damage:fire"]);
  const potent = caster(pack("blessed-strikes-potent-spellcasting").system.ruleElements);
  assert.equal(actionCombatStatistics(potent, fireBolt).damage?.modifierTotal, 3, "Wisdom 16 on a cantrip");
  assert.equal(actionCombatStatistics(potent, fireball).damage, null, "not on Fireball");
  assert.equal(actionCombatStatistics(caster(pack("empowered-evocation").system.ruleElements), fireball).damage?.modifierTotal, 4);
  // "one damage roll of that spell": all of it on one roll (`modifierOneRoll`), not each of Scorching Ray's rays.
  assert.equal(actionCombatStatistics(caster(pack("empowered-evocation").system.ruleElements), fireball).damage?.modifierOneRoll, 4);
  assert.equal(actionCombatStatistics(potent, fireBolt).damage?.modifierOneRoll, undefined, "Potent Spellcasting is on each roll");
  const fire = pack("elemental-affinity-choose").system.definition.effects.find(effect => effect.id === "fire").ruleElements;
  assert.equal(actionCombatStatistics(caster(fire), fireball).damage?.modifierTotal, 2, "Charisma 14 on fire");
  assert.equal(actionCombatStatistics(caster(fire), fireball).damage?.modifierOneRoll, 2);
  assert.equal(actionCombatStatistics(caster(fire), pack("lightning-bolt-").system.definition).damage, null);
  const life = caster(pack("disciple-of-life").system.ruleElements);
  const cure = pack("cure-wounds-").system.definition;
  assert.deepEqual(actionCombatStatistics(life, cure, {context: {castLevel: 2}}).healing, {modifierTotal: 4}, "2 + level 2");
  assert.equal(actionCombatStatistics(life, cure, {context: {castLevel: null}}).healing, undefined, "no slot: nothing");
  // Healer's Healing Rerolls: a reroll of 1s on its spells' healing dice, the highest threshold that applies; not on other healing.
  const rerolls = caster([1, 2].map(threshold => ({schemaVersion: 1, id: `reroll-${threshold}`, type: "RollOutcome",
    data: {domains: ["healing.spell"], outcome: "reroll", threshold}})));
  assert.deepEqual(actionCombatStatistics(rerolls, cure).healing, {modifierTotal: 0, reroll: 2});
  assert.equal(actionCombatStatistics(rerolls, {...cure, tags: []}).healing, undefined, "a heal that is no spell");
  // Supreme Healing: the dice of its spells and its Channel Divinity at their highest, not a potion's or another feature's.
  const supreme = caster(pack("supreme-healing").system.ruleElements);
  const highest = (who, definition) => actionCombatStatistics(who, definition).healing?.maximumDice ?? false;
  assert.deepEqual(["cure-wounds-", "staff-of-healing-mass-cure-wounds", "channel-divinity-divine-spark-heal", "second-wind", "potion-of-healing-p"]
    .map(prefix => highest(supreme, pack(prefix).system.definition)), [true, true, true, false, false]);
  assert.equal(highest(supreme, {...cure, tags: [...cure.tags, "spell-effect"]}), false, "a potion's spell effect is not cast");
  assert.equal(highest(life, cure), false, "another healer rolls");
});

test("cantrip invocations (SRD, house rule): Agonizing Blast adds Charisma to every cantrip; Repelling Blast answers a cantrip's hit", async () => {
  const fs = await import("node:fs");
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const pack = prefix => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith(prefix))}`, "utf8"));
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "warlock", uuid: "Actor.warlock", effects: [], statuses: new Set(),
    flags: {}, system: {abilities: {presence: {value: 16}}}, items: [{id: "f", uuid: "Actor.warlock.Item.f", type: "feature",
      system: {active: true, modifiers: [], ruleElements: pack("agonizing-blast-").system.ruleElements}}]});
  actor.allApplicableEffects = () => [];
  assert.equal(actionCombatStatistics(actor, pack("eldritch-blast-").system.definition).damage?.modifierTotal, 3);
  assert.equal(actionCombatStatistics(actor, pack("fire-bolt-").system.definition).damage?.modifierTotal, 3, "every cantrip (house rule)");
  assert.equal(actionCombatStatistics(actor, pack("fireball-").system.definition).damage, null, "not a leveled spell");
  const repelling = pack("repelling-blast-").system;
  const match = repelling.ruleElements.find(rule => rule.type === "Trigger").data.match;
  assert.deepEqual([match.tagsAll, match.notTagsAny, repelling.definition.rider], [["cantrip"], undefined, {push: {distance: 10, maxSize: "large"}}]);
});

test("Eldritch Spear: a damaging cantrip reaches 30 feet farther per warlock level; touch and harmless cantrips don't", async () => {
  const fs = await import("node:fs");
  const {actionDefinitionFromItem} = await import("../module/helpers/action-definitions.mjs");
  const spear = JSON.parse(fs.readFileSync("packs/_source/srd-items/eldritch-spear-phbinvEldritchSp.json", "utf8"));
  const warlock = (copies=1) => Object.assign(Object.create(WildPathActor.prototype), {id: "lock", uuid: "Actor.lock", effects: [],
    statuses: new Set(), flags: {}, system: {classes: {warlock: {levels: 5}}}, allApplicableEffects: () => [],
    items: Array.from({length: copies}, (_, index) => ({id: `spear${index}`, uuid: `Actor.lock.Item.spear${index}`, type: "feature",
      system: {active: true, modifiers: [], ruleElements: spear.system.ruleElements}}))});
  const cantrip = (tags, range) => ({id: "cantrip", type: "action", name: "Cantrip", system: {definition: {schemaVersion: 1, id: "action:cantrip",
    costs: {allOf: [{capability: "action", amount: 1}]}, tags, range, targeting: {type: "single", required: true, count: 1}}}});
  const read = (item, actor) => actionDefinitionFromItem({...item, actor}).definition.range;
  const blast = cantrip(["spell", "cantrip", "damage:force"], {type: "ranged", normal: {value: 120, unit: "ft"}});
  assert.equal(read(blast, warlock()).normal.value, 270, "120 + 30 x 5");
  assert.equal(read(blast, warlock(2)).normal.value, 270, "a second copy adds nothing");
  assert.equal(read(cantrip(["spell", "cantrip"], {type: "ranged", normal: {value: 120, unit: "ft"}}), warlock()).normal.value, 120, "no damage");
  assert.equal(read(cantrip(["spell", "cantrip", "damage:lightning"], {type: "touch", distance: {value: 5, unit: "ft"}}), warlock()).type, "touch");
});

test("Improved Elemental Fury: a cantrip reaches 300 feet farther only while its druid chose Potent Spellcasting", async () => {
  const fs = await import("node:fs");
  const {actionDefinitionFromItem} = await import("../module/helpers/action-definitions.mjs");
  const read = file => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${file}.json`, "utf8"));
  const improved = read("improved-elemental-fury-phbdrdImprovedEl");
  const druid = choices => Object.assign(Object.create(WildPathActor.prototype), {id: "druid", uuid: "Actor.druid", effects: [],
    statuses: new Set(), flags: {}, system: {}, allApplicableEffects: () => [],
    items: [improved, ...choices].map((item, index) => ({id: `f${index}`, uuid: `Actor.druid.Item.f${index}`, type: "feature", flags: item.flags,
      system: {active: true, modifiers: [], ruleElements: item.system.ruleElements}}))});
  const flame = read("produce-flame-hurl-fire-1a4ddlagdzvp0000");
  const range = actor => actionDefinitionFromItem({id: "flame", type: "action", name: "Hurl", system: flame.system, actor}).definition.range.normal.value;
  assert.equal(range(druid([read("elemental-fury-potent-spellcasting-phbFuryPotentSpe")])), 360, "60 + 300");
  assert.equal(range(druid([read("elemental-fury-primal-strike-phbFuryPrimalStr")])), 60, "Primal Strike chosen");
});

test("Defensive Tactics: Escape the Horde gives Opportunity Attacks against it Disadvantage; Multiattack Defense marks its attacker", async () => {
  const fs = await import("node:fs");
  const {attackRollMode} = await import("../module/helpers/combat-statistics.mjs");
  const choose = JSON.parse(fs.readFileSync("packs/_source/srd-items/defensive-tactics-choose-7z3faaj3zyrk0000.json", "utf8")).system.definition;
  assert.deepEqual([choose.costs.allOf, choose.configuration[0].options.map(option => option.value), choose.effects.map(effect => effect.slug)],
    [[{capability: "defensive-tactics", amount: 1}], ["escape-the-horde", "multiattack-defense"], ["defensive-tactics", "defensive-tactics"]]);
  const creature = (id, rules=[]) => Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, effects: [],
    statuses: new Set(), flags: {}, system: {}, allApplicableEffects: () => [],
    items: [{id: "rules", uuid: `Actor.${id}.Item.rules`, type: "feature", system: {active: true, modifiers: [], ruleElements: rules}}]});
  const ranger = creature("ranger", choose.effects[0].ruleElements);
  const orc = creature("orc");
  assert.deepEqual([attackRollMode(orc, ranger, {type: "melee", context: {attack: {type: "melee", opportunity: true}}}),
    attackRollMode(orc, ranger, {type: "melee", context: {attack: {type: "melee"}}})], ["disadvantage", "normal"]);
  // Multiattack Defense: its reaction marks the attacker; the mark gives Disadvantage on its attacks against the ranger only.
  const [trigger] = choose.effects[1].ruleElements;
  assert.deepEqual([trigger.data.event, trigger.data.match.targetTokenId, trigger.data.action.targeting.type], ["attack.hit", "{self}", "single"]);
  const marked = creature("orc2", trigger.data.action.effects[0].ruleElements);
  assert.deepEqual([attackRollMode(marked, ranger, {type: "melee", context: {attack: {type: "melee", fromTarget: {"multiattack-defended": true}}}}),
    attackRollMode(marked, orc, {type: "melee", context: {attack: {type: "melee", fromTarget: {}}}})], ["disadvantage", "normal"]);
});

test("a monk's Unarmored Defense counts without a Shield only; its Martial Arts die is for Monk weapons without armor", async () => {
  const fs = await import("node:fs");
  const read = name => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${name}.json`, "utf8"));
  const defense = read("unarmored-defense-phbmnkUnarmoredD").system.ruleElements;
  const arts = read("martial-arts-phbmnkMartialArt").system.ruleElements;
  const monk = gear => Object.assign(Object.create(WildPathActor.prototype), {id: "monk", uuid: "Actor.monk", effects: [], statuses: new Set(),
    flags: {}, system: {abilities: {agility: {value: 16}, wits: {value: 14}}}, allApplicableEffects: () => [],
    items: [{id: "features", uuid: "Actor.monk.Item.features", type: "feature", system: {active: true, modifiers: [], ruleElements: [...defense, ...arts]}},
      ...gear.map((armor, index) => ({id: `gear${index}`, uuid: `Actor.monk.Item.gear${index}`, type: "gear",
        system: {active: true, armor, modifiers: [], ruleElements: []}}))]});
  const unarmoredDefense = actor => actor.getArmorClasses().some(formula => formula.label === "Unarmored Defense");
  assert.deepEqual([unarmoredDefense(monk([])), unarmoredDefense(monk(["shield"]))], [true, false]);
  const dieOn = actor => actor.getExtraDamage(["damage.weapon"], {tags: ["melee", "category:simple"]}).length > 0;
  assert.deepEqual([dieOn(monk([])), dieOn(monk(["light"]))], [true, false], "a quarterstaff in leather armor is no Monk weapon strike");
});

test("an own emanation's extra damage counts on a creature within its feet, offering its attacker's types", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const rule = {schemaVersion: 1, id: "own-area-hit", type: "ExtraDamage", predicate: {atMost: {path: "attack.distance", value: 15}},
    data: {domains: ["damage"], expression: {type: "dice", number: 2, faces: 8}, damageTypes: ["acid", "cold", "fire", "lightning"]}};
  const marker = {id: "marker", uuid: "Actor.caster.ActiveEffect.marker", name: "Conjure Minor Elementals", disabled: false, isSuppressed: false,
    system: {ruleElements: [rule]}};
  const caster = Object.assign(Object.create(WildPathActor.prototype), {id: "caster", uuid: "Actor.caster", effects: [marker], items: [],
    statuses: new Set(), flags: {}, system: {abilities: {might: {value: 10}}}, allApplicableEffects: () => [marker]});
  const sword = {attack: {type: "melee", statistic: "weapon"}, damage: [{id: "hit", expression: {type: "dice", number: 1, faces: 8},
    damageType: "slashing", provenance: "weapon-base"}]};
  const extra = distance => actionCombatStatistics(caster, sword, {context: {attack: {type: "melee", distance}}}).damage?.extraComponents ?? [];
  const [within] = extra(15);
  assert.deepEqual([within.damageType, within.metadata.damageTypeOptions], ["acid", ["acid", "cold", "fire", "lightning"]]);
  assert.deepEqual([extra(20), extra(undefined)], [[], []], "beyond it, or with no attack facts (a save's damage), nothing");
});

test("Spell Sniper: a spell attack reaches 60 feet farther; a spell with a save doesn't", async () => {
  const {actionDefinitionFromItem} = await import("../module/helpers/action-definitions.mjs");
  const sniper = Object.assign(Object.create(WildPathActor.prototype), {id: "sniper", uuid: "Actor.sniper", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items: [{id: "feat", uuid: "Actor.sniper.Item.feat", type: "feature",
      system: {active: true, modifiers: [], ruleElements: [{schemaVersion: 1, id: "spell-sniper-range", type: "Modifier",
        predicate: {tagsAll: ["spell", "attack"]}, data: {domains: ["range.spell"], modifierType: "untyped", value: 60}}]}}]});
  const spell = extra => ({id: "s", type: "action", name: "Spell", actor: sniper, system: {definition: {schemaVersion: 1, id: "action:spell",
    costs: {allOf: [{capability: "action", amount: 1}]}, tags: ["spell", "cantrip"], range: {type: "ranged", normal: {value: 120, unit: "ft"}},
    targeting: {type: "single", required: true, count: 1}, ...extra}}});
  assert.deepEqual([actionDefinitionFromItem(spell({attack: {type: "ranged", statistic: "spell"}})).definition.range.normal.value,
    actionDefinitionFromItem(spell({save: {ability: "agility"}})).definition.range.normal.value], [180, 120]);
});

test("a damage profile's rules see their creature's conditions: Full of Stars resists only in Starry Form", async () => {
  const {evaluatePredicate} = await import("../module/helpers/predicates.mjs");
  const stars = {schemaVersion: 1, id: "full-of-stars", type: "GrantResistance", predicate: {hasCondition: "starry-form"},
    data: {damageTypes: ["bludgeoning", "piercing", "slashing"]}};
  const druid = statuses => Object.assign(Object.create(WildPathActor.prototype), {id: "druid", uuid: "Actor.druid", effects: [],
    statuses: new Set(statuses), flags: {}, system: {}, allApplicableEffects: () => [],
    items: [{id: "f", uuid: "Actor.druid.Item.f", type: "feature", system: {active: true, modifiers: [], ruleElements: [stars]}}]});
  assert.deepEqual([druid(["starry-form"]).getDamageProfile()?.resistances?.length ?? 0, druid([]).getDamageProfile()?.resistances?.length ?? 0], [1, 0]);
  // Living Shadow: outside Bright Light (the profile reads its Token's light: `inBrightLight`).
  const shadow = {not: {equals: {path: "inBrightLight", value: true}}};
  assert.deepEqual([evaluatePredicate(shadow, {}).ok, evaluatePredicate(shadow, {inBrightLight: true}).ok], [true, false]);
});

test("Warrior's Wrath: Advantage on melee attacks against a Bloodied target (attack.targetBloodied)", async () => {
  const {targetBloodied, targetDamaged} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const at = (value, max=20) => ({system: {resources: {health: {value, max}}}});
  assert.deepEqual([targetBloodied(at(10)), targetBloodied(at(11)), targetBloodied(at(0)), targetDamaged(at(19)), targetDamaged(at(20))],
    [true, false, true, true, false]);
  const {attackRollMode} = await import("../module/helpers/combat-statistics.mjs");
  const wrath = {schemaVersion: 1, id: "warriors-wrath", type: "RollMode", predicate: {equals: {path: "attack.targetBloodied", value: true}},
    data: {domains: ["attack.melee"], mode: "advantage"}};
  const creature = rules => Object.assign(Object.create(WildPathActor.prototype), {id: "c", uuid: "Actor.c", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items: [{id: "r", uuid: "Actor.c.Item.r", type: "feature",
      system: {active: true, modifiers: [], ruleElements: rules}}]});
  const mode = (type, bloodied) => attackRollMode(creature([wrath]), creature([]), {type, context: {attack: {type, targetBloodied: bloodied}}});
  assert.deepEqual([mode("melee", true), mode("melee", false), mode("ranged", true)], ["advantage", "normal", "normal"]);
});

test("granted movement sees its creature's conditions: Stride of the Elements' Fly Speed only while attuned", () => {
  const rule = {schemaVersion: 1, id: "stride-fly", type: "GrantMovement", predicate: {hasCondition: "elemental-attunement"},
    data: {mode: "fly", distance: 30}};
  const monk = statuses => Object.assign(Object.create(WildPathActor.prototype), {id: "m", uuid: "Actor.m", effects: [], statuses: new Set(statuses),
    flags: {}, system: {}, allApplicableEffects: () => [], items: [{id: "f", uuid: "Actor.m.Item.f", type: "feature",
      system: {active: true, modifiers: [], ruleElements: [rule]}}]});
  assert.deepEqual([monk(["elemental-attunement"]).getGrantedMovement().length, monk([]).getGrantedMovement().length], [1, 0]);
});

test("granted senses see their creature's conditions: Echolocation's Blindsight only while not Deafened", () => {
  const rule = {schemaVersion: 1, id: "sense-blindsight", type: "GrantSense", predicate: {not: {hasCondition: "deafened"}},
    data: {sense: "blindsight", range: 60}};
  const bat = statuses => Object.assign(Object.create(WildPathActor.prototype), {id: "b", uuid: "Actor.b", effects: [], statuses: new Set(statuses),
    flags: {}, system: {}, allApplicableEffects: () => [], items: [{id: "f", uuid: "Actor.b.Item.f", type: "feature",
      system: {active: true, modifiers: [], ruleElements: [rule]}}]});
  assert.deepEqual([bat([]).getGrantedSenses().length, bat(["deafened"]).getGrantedSenses().length], [1, 0]);
});

test("Great Weapon Fighting: a two-handed melee weapon's damage dice roll with min3; a one-handed one's don't", async () => {
  const fs = await import("node:fs");
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const {actionDefinitionToResolverInput} = await import("../module/helpers/action-definitions.mjs");
  const {createDamageRollRequest, rollFormulaForRequest} = await import("../module/helpers/rolls.mjs");
  const [gwf] = JSON.parse(fs.readFileSync("packs/_source/srd-items/great-weapon-fighting-phbfstGreatWeapo.json", "utf8")).system.ruleElements;
  const fighter = Object.assign(Object.create(WildPathActor.prototype), {id: "f", uuid: "Actor.f", effects: [], statuses: new Set(), flags: {},
    system: {abilities: {might: {value: 16}}}, allApplicableEffects: () => [],
    items: [{id: "s", uuid: "Actor.f.Item.s", type: "feature", system: {active: true, modifiers: [], ruleElements: [gwf]}}]});
  const sword = properties => ({schemaVersion: 1, id: "action:sword", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", properties, weapon: {category: "martial", base: "greatsword"}},
    damage: [{id: "base", expression: {type: "dice", number: 2, faces: 6}, damageType: "slashing", provenance: "weapon-base"}]});
  const formula = properties => {
    const definition = sword(properties);
    const damage = actionCombatStatistics(fighter, definition, {context: {attack: {type: "melee"}}}).damage;
    const input = actionDefinitionToResolverInput(definition, {damage});
    return rollFormulaForRequest(createDamageRollRequest({id: "r", components: input.damage.components})).formula;
  };
  assert.match(formula(["two-handed"]), /2d6min3/u);
  assert.doesNotMatch(formula([]), /min3/u);
});

test("half-on-success: a save against its creature's Action halves damage it would take none of (Potent Cantrip, homebrew)", async () => {
  const fs = await import("node:fs");
  const {actionDefinitionFromItem} = await import("../module/helpers/action-definitions.mjs");
  const flame = JSON.parse(fs.readFileSync("packs/_source/srd-items/sacred-flame-phbsplSacredFlam.json", "utf8"));
  // Potent Cantrip, as converted: a `half-on-success` RollOutcome on the saves its cantrips impose.
  const potent = JSON.parse(fs.readFileSync("packs/_source/srd-items/potent-cantrip-phbwzdPotentCant.json", "utf8"));
  const feat = rules => ({id: "f", type: "feature", flags: {}, system: {active: true, modifiers: [], ruleElements: rules}});
  const caster = rules => Object.assign(Object.create(WildPathActor.prototype), {id: "c", uuid: "Actor.c", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items: rules ? [feat(rules)] : []});
  const success = (actor, spell=flame) => actionDefinitionFromItem({...spell, actor}).definition.damage[0].saveOutcomePolicy.success;
  assert.deepEqual([success(caster(potent.system.ruleElements)), success(caster(null))], ["half", "none"]);
  // Homebrew "Searing Will": the same outcome on fire spells, any level; a radiant cantrip is left alone.
  const searing = caster([{schemaVersion: 1, id: "searing-will", type: "RollOutcome", predicate: {tagsAll: ["spell", "damage:fire"]},
    data: {outcome: "half-on-success", domains: ["imposed.save"]}}]);
  const fiery = {...flame, system: {...flame.system, definition: {...flame.system.definition,
    tags: ["spell", "school:evocation", "damage:fire"]}}};
  assert.deepEqual([success(searing, fiery), success(searing)], ["half", "none"]);
});

test("half-on-success on attack: a cantrip attack's damage parts deal half on a miss (Potent Cantrip), a leveled spell's none", async () => {
  const fs = await import("node:fs");
  const {actionDefinitionFromItem} = await import("../module/helpers/action-definitions.mjs");
  const read = name => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${name}.json`, "utf8"));
  const potent = read("potent-cantrip-phbwzdPotentCant");
  const feat = rules => ({id: "f", type: "feature", flags: {}, system: {active: true, modifiers: [], ruleElements: rules}});
  const caster = rules => Object.assign(Object.create(WildPathActor.prototype), {id: "c", uuid: "Actor.c", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items: rules ? [feat(rules)] : []});
  const onMiss = (actor, spell) => actionDefinitionFromItem({...spell, actor}).definition.damage.map(entry => entry.missOutcomePolicy ?? null);
  assert.deepEqual(potent.system.ruleElements[0].data.domains, ["imposed.save", "attack"]);
  assert.deepEqual(onMiss(caster(potent.system.ruleElements), read("fire-bolt-phbsplFireBolt00")), ["half"]);
  assert.deepEqual(onMiss(caster(null), read("fire-bolt-phbsplFireBolt00")), [null], "without the feature");
  assert.deepEqual(onMiss(caster(potent.system.ruleElements), read("guiding-bolt-phbsplGuidingBol")), [null], "not a cantrip");
  // The old save-only rule (an Item converted before) still halves only saves.
  const saveOnly = [{...potent.system.ruleElements[0], data: {outcome: "half-on-success", domains: ["imposed.save"]}}];
  assert.deepEqual(onMiss(caster(saveOnly), read("fire-bolt-phbsplFireBolt00")), [null]);
});

test("ignored Resistances: a feature's flag, and an ignore-resistance rule naming its recorded choice (Elemental Adept, homebrew)", async () => {
  const {ignoredResistances} = await import("../module/helpers/combat-statistics.mjs");
  const feat = (id, ruleElements, flags) => ({id, type: "feature", flags: {wildpath: flags}, system: {active: true, modifiers: [], ruleElements}});
  const creature = items => Object.assign(Object.create(WildPathActor.prototype), {id: "c", uuid: "Actor.c", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items});
  // Elemental Adept, as converted: its chosen type (`adept:fire`) feeds its own rule; spells only.
  const adept = feat("adept", [{schemaVersion: 1, id: "elemental-adept-resistance", type: "RollOutcome", predicate: {tagsAll: ["spell"]},
    data: {outcome: "ignore-resistance", domains: ["damage.spell"], damageTypes: ["{training:adept}"]}}], {training: ["adept:fire", "skills:arcana"]});
  const actor = creature([feat("boon", [], {ignoresResistance: ["slashing"]}), adept]);
  assert.deepEqual(ignoredResistances(actor, {tags: ["spell"]}), ["slashing", "fire"]);
  assert.deepEqual(ignoredResistances(actor, {tags: ["weapon"]}), ["slashing"], "a weapon's fire is resisted");
  assert.deepEqual(ignoredResistances(actor), ["slashing"]);
  adept.flags.wildpath.training = [];
  assert.deepEqual(ignoredResistances(actor, {tags: ["spell"]}), ["slashing"], "no type chosen yet: none, not every type");
  // Homebrew "Stormborn": two recorded types of its own kind, no predicate, on any damage.
  const storm = creature([feat("storm", [{schemaVersion: 1, id: "stormborn", type: "RollOutcome",
    data: {outcome: "ignore-resistance", domains: ["damage"], damageTypes: ["{training:storm}"]}}], {training: ["storm:lightning", "storm:thunder"]})]);
  assert.deepEqual(ignoredResistances(storm, {tags: ["weapon"]}), ["lightning", "thunder"], "a weapon attack too");
});

test("a companion's controller's proficiency bonus is its first controller's (Primal Bond); none without one", () => {
  const ranger = Object.assign(Object.create(WildPathActor.prototype), {id: "ranger", uuid: "Actor.ranger", effects: [], items: [],
    statuses: new Set(), flags: {}, system: {details: {level: 9}}, allApplicableEffects: () => []});
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => ((uuid === "Actor.ranger") ? ranger : null);
  try {
    const beast = Object.assign(Object.create(WildPathActor.prototype), {system: {companion: {controllers: ["Actor.ranger"]}}});
    assert.equal(beast.controllerProficiencyBonus, 4, "a 9th-level ranger's +4");
    assert.equal(Object.assign(Object.create(WildPathActor.prototype), {system: {companion: {controllers: []}}}).controllerProficiencyBonus, null);
  } finally { globalThis.fromUuidSync = previous; }
});

test("a pool its base Actor's new Item grants reaches its unlinked Tokens too (their own stored pools), not linked or unowned ones", async () => {
  const grant = {id: "focus", type: "feature", system: {active: true, modifiers: [], ruleElements: [{schemaVersion: 1, id: "focus-pool",
    type: "GrantResource", data: {resourceId: "focus", maximum: 2}}]}};
  // Real instances: syncItemRecords queues on a private field.
  const creature = (extra) => Object.assign(new WildPathActor(), {effects: [], statuses: new Set(), flags: {},
    items: [grant], allApplicableEffects: () => [], system: {pools: []}, ...extra});
  const writes = [];
  const actorOf = (name, extra={}) => {
    const actor = creature({name, isToken: true, isOwner: true, ...extra});
    actor.toObject = () => ({system: {pools: []}});
    actor.update = async data => { writes.push([name, data["system.pools"]?.map(pool => pool.id)]); };
    return actor;
  };
  const base = creature({name: "base", isToken: false, toObject: () => ({system: {pools: [{id: "focus", value: 2, max: 2}]}}),
    update: async () => {}, getDependentTokens: () => [{actorLink: false, actor: actorOf("unlinked")},
      {actorLink: true, actor: actorOf("linked")}, {actorLink: false, actor: actorOf("unowned", {isOwner: false})}]});
  await base.syncItemRecords();
  assert.deepEqual(writes, [["unlinked", ["focus"]]]);
});
test("a pack weapon's Action (no \"weapon\" tag) is a weapon attack by its statistic: damage rolled twice, ignored Resistances", async () => {
  const fs = await import("node:fs");
  const {actionCombatStatistics, ignoredResistances} = await import("../module/helpers/combat-statistics.mjs");
  const {actionDefinitionFromAction} = await import("../module/helpers/action-definitions.mjs");
  const read = file => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${file}.json`, "utf8"));
  const longsword = actionDefinitionFromAction(read("longsword-phbwepLongsword0")).definition;
  assert.deepEqual(longsword.tags, [], "no tag added by hand");
  const feat = (id, flags, ruleElements=[]) => ({id, type: "feature", flags: {wildpath: flags}, system: {active: true, modifiers: [], ruleElements}});
  const creature = items => Object.assign(Object.create(WildPathActor.prototype), {id: "c", uuid: "Actor.c", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items});
  // Savage Attacker as converted (`damageTwice: true`).
  const fighter = creature([feat("savage", read("savage-attacker-phbftSavageAttac").flags.wildpath)]);
  assert.deepEqual(actionCombatStatistics(fighter, longsword, {turn: "c:1:0"}).damage.bestOfTwo, {once: {key: "savage-damageTwice", turn: "c:1:0"}});
  // A homebrew unlimited melee one is taken before a once-a-turn use is spent, so that use is left for a later ranged hit.
  fighter.items.push(feat("brutal", {damageTwice: {tagsAll: ["melee"], once: null}}));
  assert.deepEqual(actionCombatStatistics(fighter, longsword, {turn: "c:1:0"}).damage.bestOfTwo, {}, "the unlimited one first");
  assert.deepEqual(actionCombatStatistics(fighter, {...longsword, attack: {...longsword.attack, type: "ranged"}}, {turn: "c:1:0"}).damage.bestOfTwo,
    {once: {key: "savage-damageTwice", turn: "c:1:0"}}, "a ranged hit: the once-a-turn one");
  // A homebrew `ignore-resistance` on `damage.weapon`, and one whose predicate asks for "weapon".
  const piercer = creature([feat("piercer", {}, [{schemaVersion: 1, id: "pierce", type: "RollOutcome",
    data: {outcome: "ignore-resistance", domains: ["damage.weapon"], damageTypes: ["slashing"]}},
  {schemaVersion: 1, id: "edge", type: "RollOutcome", predicate: {tagsAll: ["weapon"]},
    data: {outcome: "ignore-resistance", domains: ["damage"], damageTypes: ["fire"]}}])]);
  assert.deepEqual(ignoredResistances(piercer, {tags: longsword.tags, attack: longsword.attack}).sort(), ["fire", "slashing"]);
  assert.deepEqual(ignoredResistances(piercer, {tags: ["spell"], attack: {statistic: "spell"}}), [], "a spell attack: neither");
});

test("Piercer and Genie's Wrath (converted, synthetic): a crit's extra die and a once-a-turn reroll on piercing hits, PB extra damage", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const {convertItem} = await import("../scripts/content/dnd5e-to-wildpath.mjs");
  const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
  const converted = (identifier, name) => convertItem({_id: identifier.replace(/-/g, "").padEnd(16, "0").slice(0, 16), name, type: "feat",
    effects: [], system: {source: SRD, identifier, activities: {}, description: {value: ""}}}).items;
  const creature = rules => Object.assign(Object.create(WildPathActor.prototype), {id: "c", uuid: "Actor.c", effects: [], statuses: new Set(),
    flags: {wildpath: {onceUsed: {}}}, system: {attributes: {prof: 3}}, allApplicableEffects: () => [],
    items: [{id: "f", uuid: "Actor.c.Item.f", type: "feature", system: {active: true, modifiers: [], ruleElements: rules}}]});
  const weapon = damageType => ({attack: {type: "melee", statistic: "weapon", ability: "might"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType, provenance: "weapon-base"}]});
  const piercer = creature(converted("piercer", "Piercer")[0].system.ruleElements);
  const rapier = actionCombatStatistics(piercer, weapon("piercing"), {turn: "c:1:0"}).damage;
  assert.deepEqual(rapier.criticalDice, [{dice: 1, damageTypes: ["piercing"]}]);
  assert.deepEqual(rapier.rerollDice, [{count: 1, damageTypes: ["piercing"], once: {key: "f-piercer-puncture", turn: "c:1:0"}}], "piercing dice only");
  const sword = actionCombatStatistics(piercer, weapon("slashing"), {turn: "c:1:0"}).damage;
  assert.deepEqual([sword?.criticalDice, sword?.rerollDice], [undefined, undefined], "slashing: neither");
  piercer.flags.wildpath.onceUsed["f-piercer-puncture"] = "c:1:0";
  const again = actionCombatStatistics(piercer, weapon("piercing"), {turn: "c:1:0"}).damage;
  assert.deepEqual([again.rerollDice, again.criticalDice.length], [undefined, 1], "its reroll used this turn; the crit die stays");

  const fire = converted("genies-wrath", "Genie's Wrath")[1].system.definition.effects.find(effect => effect.id === "fire").ruleElements;
  const genie = creature(fire);
  const [extra] = actionCombatStatistics(genie, weapon("slashing"), {turn: "c:1:0"}).damage.extraComponents;
  assert.deepEqual([extra.damageType, extra.expression, extra.once.turn], ["fire", {type: "proficiency-bonus"}, "c:1:0"]);
  const {actionDefinitionToResolverInput} = await import("../module/helpers/action-definitions.mjs");
  const resolved = actionDefinitionToResolverInput(weapon("slashing"), {actorSystem: genie.system,
    damage: actionCombatStatistics(genie, weapon("slashing"), {turn: "c:1:0"}).damage}).damage.components;
  assert.deepEqual(resolved.map(component => [component.damageType, component.amount ?? null]), [["slashing", null], ["fire", 3]],
    "its Proficiency Bonus, a flat 3");
  const blast = {save: {ability: "agility"}, damage: [{id: "burst", expression: {type: "dice", number: 2, faces: 6}, damageType: "fire"}]};
  assert.equal(actionCombatStatistics(genie, blast, {turn: "c:1:0"}).damage, null, "a save's damage: no attack roll");
  genie.flags.wildpath.onceUsed[extra.once.key] = "c:1:0";
  assert.equal(actionCombatStatistics(genie, weapon("slashing"), {turn: "c:1:0"}).damage?.extraComponents, undefined, "once a turn");
});

test("a RollOutcome maximum on damage gated on an object target (Sword of Sharpness): maximumDice, its own component marked maximized", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const {actionDefinitionToResolverInput} = await import("../module/helpers/action-definitions.mjs");
  const sharp = Object.assign(Object.create(WildPathActor.prototype), {id: "c", uuid: "Actor.c", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items: [{id: "f", uuid: "Actor.c.Item.f", type: "feature", system: {active: true,
      modifiers: [], ruleElements: [{schemaVersion: 1, id: "sharp", type: "RollOutcome", data: {outcome: "maximum", domains: ["damage.weapon"]},
        predicate: {equals: {path: "attack.targetType", value: "object"}}}]}}]});
  const sword = {attack: {type: "melee", statistic: "weapon"}, damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8},
    damageType: "slashing", provenance: "weapon-base"}]};
  const against = targetType => actionCombatStatistics(sharp, sword, {context: {attack: {targetType}}}).damage;
  assert.equal(against("object")?.maximumDice, true);
  assert.equal(against("humanoid")?.maximumDice, undefined, "a creature: rolled");
  const resolved = actionDefinitionToResolverInput({...sword, damage: [...sword.damage]}, {actorSystem: {},
    damage: {...against("object"), extraComponents: [{id: "extra:fire", expression: {type: "dice", number: 1, faces: 6}, damageType: "fire"}]}})
    .damage.components;
  assert.deepEqual(resolved.map(component => component.metadata?.maximized ?? false), [true, false], "its own die, not the extra");
  // A once-a-turn Savage Attacker is not spent on dice at their highest; against a creature it rolls twice.
  sharp.items.push({id: "feat", type: "feature", flags: {wildpath: {damageTwice: true}}, system: {active: true, modifiers: [], ruleElements: []}});
  const savage = targetType => actionCombatStatistics(sharp, sword, {turn: "c:1:0", context: {attack: {targetType}}}).damage;
  assert.equal(savage("object")?.bestOfTwo, undefined, "maximized: not rolled twice");
  assert.deepEqual(savage("humanoid")?.bestOfTwo, {once: {key: "feat-damageTwice", turn: "c:1:0"}});
  // The rule on the acting Action's own Item (a weapon's attack, not a template's binding) counts too.
  const bare = Object.assign(Object.create(WildPathActor.prototype), {id: "b", uuid: "Actor.b", effects: [], statuses: new Set(), flags: {},
    system: {}, allApplicableEffects: () => [], items: []});
  const item = {id: "a", type: "action", system: {ruleElements: [{schemaVersion: 1, id: "own", type: "RollOutcome",
    data: {outcome: "maximum", domains: ["damage"]}, predicate: {equals: {path: "attack.targetType", value: "object"}}}]}};
  const own = targetType => actionCombatStatistics(bare, sword, {item, context: {attack: {targetType}}}).damage;
  assert.deepEqual([own("object")?.maximumDice, own("humanoid")?.maximumDice], [true, undefined]);
});

test("a RollOutcome damage-types on an attack's damage (Exceptional Training's Force): its own parts may deal those types, its extras not", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const {actionDefinitionToResolverInput} = await import("../module/helpers/action-definitions.mjs");
  const {validateRuleElementDefinition, collectRuleElementContributions} = await import("../module/helpers/rule-elements.mjs");
  const rule = (data, predicate) => ({schemaVersion: 1, id: "trained", type: "RollOutcome", data: {outcome: "damage-types",
    domains: ["damage.melee", "damage.ranged"], ...data}, ...(predicate ? {predicate} : {})});
  const beast = rules => Object.assign(Object.create(WildPathActor.prototype), {id: "b", uuid: "Actor.b", effects: [], statuses: new Set(),
    flags: {}, system: {}, allApplicableEffects: () => [], items: [{id: "f", uuid: "Actor.b.Item.f", type: "feature",
      system: {active: true, modifiers: [], ruleElements: rules}}]});
  const strike = {attack: {type: "melee", statistic: "weapon"}, damage: [{id: "bite", expression: {type: "dice", number: 1, faces: 8},
    damageType: "piercing", provenance: "weapon-base"}]};
  const damage = actionCombatStatistics(beast([rule({damageTypes: ["force"]})]), strike).damage;
  assert.deepEqual(damage?.damageTypeOptions, ["force"], "not filtered out as a type its damage lacks");
  const resolved = actionDefinitionToResolverInput({...strike, damage: [...strike.damage]}, {actorSystem: {},
    damage: {...damage, extraComponents: [{id: "extra:fire", expression: {type: "dice", number: 1, faces: 6}, damageType: "fire"}]}})
    .damage.components;
  assert.deepEqual(resolved.map(component => component.metadata?.damageTypeOptions ?? null), [["piercing", "force"], null],
    "its own type first, then the option; the extra keeps its own");
  assert.equal(actionCombatStatistics(beast([rule({damageTypes: ["force"]})]), {save: {ability: "agility"}, damage: strike.damage}).damage, null,
    "a save's damage: no attack");
  const own = actionDefinitionToResolverInput({...strike, damage: [{...strike.damage[0], damageType: "force"}]}, {actorSystem: {},
    damage}).damage.components;
  assert.equal(own[0].metadata?.damageTypeOptions, undefined, "already Force: nothing to pick");
  assert.equal(collectRuleElementContributions({ruleElements: [rule({})]}).failures.length, 1, "damageTypes are required");
  assert.equal(validateRuleElementDefinition(rule({damageTypes: ["force"]})).ok, true);
});

test("a forced damage type replaces the weapon's own (a blade that burns), from a timed effect too; its other parts keep theirs", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const {actionDefinitionToResolverInput} = await import("../module/helpers/action-definitions.mjs");
  const die = faces => ({type: "dice", number: 1, faces});
  const strike = {attack: {type: "melee", statistic: "weapon"}, damage: [{id: "blade", expression: die(8), damageType: "slashing", provenance: "weapon-base"},
    {id: "chill", expression: die(4), damageType: "cold", provenance: "additional"}]};
  const outcome = (id, data) => ({schemaVersion: 1, id, type: "RollOutcome", data: {domains: ["damage.weapon"], ...data}});
  const burning = damageTypes => outcome("burning", {outcome: "damage-types", damageTypes, force: true});
  const keen = outcome("keen", {outcome: "critical-dice", dice: 1, damageTypes: ["fire"]});
  const sneaky = {schemaVersion: 1, id: "ambush", type: "ExtraDamage", data: {domains: ["damage.weapon"], expression: die(6)}};
  const actor = rules => {
    const effect = {id: "oil", type: "base", disabled: false, isSuppressed: false, system: {ruleElements: rules}};
    return Object.assign(Object.create(WildPathActor.prototype), {id: "b", uuid: "Actor.b", effects: [effect], statuses: new Set(), flags: {},
      system: {}, items: [], allApplicableEffects: () => [effect]});
  };
  const parts = rules => {
    const damage = actionCombatStatistics(actor(rules), strike).damage;
    return actionDefinitionToResolverInput(structuredClone(strike), {actorSystem: {}, damage: damage ?? undefined}).damage.components
      .map(component => [component.damageType, component.metadata?.damageTypeOptions ?? null, component.metadata?.criticalDice ?? 0]);
  };
  assert.deepEqual(parts([]).map(([type]) => type), ["slashing", "cold"]);
  assert.deepEqual(parts([burning(["fire"]), keen, sneaky]), [["fire", null, 1], ["cold", null, 0], ["fire", null, 0]],
    "rules about fire damage see it, and untyped extra damage deals it");
  assert.deepEqual(parts([burning(["fire", "force"])]), [["fire", ["fire", "force"], 0], ["cold", null, 0]], "one of several, never slashing");
});

test("a save's roll modes: the caster's own on the saves it imposes (Magical Ambush), and marks the saver bears from it (Eldritch Strike)", async () => {
  const {saveRollModesFor} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {convertItem} = await import("../scripts/content/dnd5e-to-wildpath.mjs");
  const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
  const converted = (identifier, name, effects=[]) => convertItem({_id: identifier.replace(/-/g, "").padEnd(16, "0").slice(0, 16), name, type: "feat",
    effects, system: {source: SRD, identifier, activities: {}, description: {value: ""}}}).items;
  const creature = (id, rules, {statuses=[], effects=[]}={}) => Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`,
    effects, statuses: new Set(statuses), flags: {}, system: {}, allApplicableEffects: () => [],
    items: [{id: "f", uuid: `Actor.${id}.Item.f`, type: "feature", system: {active: true, modifiers: [], ruleElements: rules}}]});
  const game = {scenes: []};
  const spell = {tags: ["spell"], save: {ability: "agility"}};
  const mode = (target, actor, definition) => saveRollModesFor({targetActor: target, actor, definition, ability: "agility", game})
    .map(entry => entry?.mode ?? entry);
  const ambush = converted("magical-ambush", "Magical Ambush")[0].system.ruleElements;
  const plain = creature("orc", []);
  assert.deepEqual(mode(plain, creature("rogue", ambush, {statuses: ["invisible"]}), spell), ["disadvantage"]);
  assert.deepEqual(mode(plain, creature("rogue", ambush, {statuses: ["invisible"]}), {...spell, tags: ["weapon"]}), [], "not a spell");
  assert.deepEqual(mode(plain, creature("rogue", ambush), spell), [], "seen");

  const [mark] = converted("eldritch-strike", "Eldritch Strike")[0].system.ruleElements.find(rule => rule.type === "Trigger").data.action.effects;
  const knight = creature("knight", []);
  const struckBy = sourceRef => creature("orc", mark.ruleElements, {effects: [{id: "struck", statuses: new Set(["eldritch-struck"]),
    flags: {wildpath: {conditionEffect: {sourceRef}}}}]});
  assert.deepEqual(mode(struckBy("Actor.knight"), knight, spell), ["disadvantage"]);
  assert.deepEqual(mode(struckBy("Actor.knight"), knight, {...spell, tags: ["weapon"]}), [], "not the knight's spell");
  assert.deepEqual(mode(struckBy("Actor.other"), knight, spell), [], "another creature's mark");
});

test("an effect's extra damage worked out from its giver (Inspiring Help's dice by its sidekick's level) names its effect", async () => {
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const dice = {type: "dice", number: {type: "table", key: {type: "class-level", class: "expert"}, rows: {1: 1, 20: 2}, default: 1}, faces: 6};
  const rider = (fromSource=true) => ({schemaVersion: 1, id: "inspiring-help-damage", type: "ExtraDamage",
    data: {domains: ["damage.melee"], expression: dice, ...(fromSource ? {metadata: {fromSource: true}} : {})}});
  const sidekick = level => ({documentName: "Actor", uuid: `Actor.expert${level}`, system: {classes: [{id: "expert", level}]}});
  const givers = {"Actor.expert20": sidekick(20), "Actor.expert11": sidekick(11)};
  globalThis.fromUuidSync = uuid => givers[uuid] ?? null;
  const helped = (sourceRef, rule=rider()) => {
    const effect = {id: "helped", uuid: "Actor.fighter.ActiveEffect.helped", name: "Inspiring Help", disabled: false,
      flags: {wildpath: {conditionEffect: {sourceRef}}}, system: {ruleElements: [rule]}};
    return Object.assign(Object.create(WildPathActor.prototype), {id: "fighter", uuid: "Actor.fighter", effects: [effect], items: [],
      statuses: new Set(), flags: {}, system: {classes: [{id: "fighter", level: 20}]}, allApplicableEffects: () => [effect]});
  };
  const melee = {attack: {type: "melee", statistic: "weapon"}, damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8},
    provenance: "weapon-base"}]};
  const extra = actor => actionCombatStatistics(actor, melee).damage.extraComponents.map(entry => [entry.expression.number, entry.metadata.effectId]);
  assert.deepEqual(extra(helped("uuid:Actor.expert20")), [[2, "helped"]], "a level 20 sidekick's 2d6");
  assert.deepEqual(extra(helped("uuid:Actor.expert11")), [[1, "helped"]], "a level 11 sidekick's 1d6");
  assert.deepEqual(extra(helped("uuid:Actor.expert20", rider(false))), [[dice.number, "helped"]],
    "without fromSource it stays its holder's, worked out when rolled");
  delete globalThis.fromUuidSync;
});

test("2024 Ranged Attacks in Close Combat: every creature's ranged attack roll has Disadvantage beside an enemy (attack.enemyNear)", () => {
  const creature = (rules=[]) => Object.assign(Object.create(WildPathActor.prototype), {id: "archer", uuid: "Actor.archer", effects: [],
    statuses: new Set(), flags: {}, system: {}, items: [{id: "feat", uuid: "Actor.archer.Item.feat", type: "feature",
      system: {active: true, modifiers: [], ruleElements: rules}}], allApplicableEffects: () => []});
  const modes = (actor, domains, enemyNear, enemyNearIgnored) => actor.getRollModes(domains, {context: {attack: {enemyNear, enemyNearIgnored}}})
    .map(entry => entry.mode);
  assert.deepEqual(modes(creature(), ["attack", "attack.ranged"], true), ["disadvantage"]);
  assert.deepEqual(modes(creature(), ["attack", "attack.ranged"], false), [], "no enemy beside it");
  assert.deepEqual(modes(creature(), ["attack", "attack.melee"], true), [], "a melee attack");
  assert.deepEqual(modes(creature(), ["attack", "attack.ranged"], true, true), [], "its rules lift it for this attack (attack.enemyNearIgnored)");
  // A feat's lift (2024 Sharpshooter): an `enemyNear.ignored` Modifier, read by the attack's tags.
  const sharpshooter = creature([{schemaVersion: 1, id: "sharpshooter-close-combat", type: "Modifier", predicate: {tagsAll: ["weapon", "ranged"]},
    data: {domains: ["enemyNear.ignored"], modifierType: "untyped", value: 1}}]);
  assert.equal(sharpshooter.getStatistic("enemyNear.ignored", {tags: ["weapon", "ranged"]}).totalModifier, 1);
  assert.equal(sharpshooter.getStatistic("enemyNear.ignored", {tags: ["spell", "attack", "ranged"]}).totalModifier, 0, "not a spell attack");
});

test("each roll a roll outcome row offers for the critical range, the minimum d20 and ignored Resistance reaches the attack it names", async () => {
  const {actionCombatStatistics, ignoredResistances} = await import("../module/helpers/combat-statistics.mjs");
  const {ROLL_OUTCOMES, ruleDomains} = await import("../module/helpers/rule-builder.mjs");
  const attacks = [{type: "melee", statistic: "weapon"}, {type: "ranged", statistic: "spell"}];
  const reads = {
    "critical-range": ({attack}) => attack.policy?.criticalHitThreshold === 19,
    "critical-widen": ({attack}) => attack.policy?.criticalHitThreshold === 19,
    "minimum-natural": ({attack}) => attack.naturalMinimum === 10,
    "ignore-resistance": ({ignored}) => ignored.includes("fire")
  };
  for ( const [outcome, applies] of Object.entries(reads) ) {
    const domains = ruleDomains("rollOutcome", [], outcome).filter(domain => ["attack", "damage"].includes(domain.split(".")[0]));
    assert.equal(domains.length, 5, outcome);
    const {number, initial, types} = ROLL_OUTCOMES[outcome];
    for ( const domain of domains ) for ( const attack of attacks ) {
      const effect = {id: "e", type: "base", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1, id: "r", type: "RollOutcome",
        data: {domains: [domain], outcome: outcome === "critical-widen" ? "critical-range" : outcome, ...(number ? {[number]: initial} : {}),
          ...(types ? {damageTypes: ["fire"]} : {})}}]}};
      const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "b", uuid: "Actor.b", effects: [effect], statuses: new Set(), flags: {},
        system: {abilities: {might: {value: 10}, agility: {value: 10}}, spellcasting: {ability: "might"}}, items: [], allApplicableEffects: () => [effect]});
      const kind = domain.split(".")[1];
      assert.equal(applies({attack: actionCombatStatistics(actor, {attack, damage: []}).attack, ignored: ignoredResistances(actor, {attack})}),
        !kind || Object.values(attack).includes(kind), `${outcome} on ${domain}, a ${attack.type} ${attack.statistic} attack`);
    }
  }
});

test("damage added to an attack with no type of its own goes with a forced type", async () => {
  const {withForcedDamageType} = await import("../module/helpers/combat-statistics.mjs");
  const {usedDefinition, actionDefinitionToResolverInput} = await import("../module/helpers/action-definitions.mjs");
  const die = {type: "dice", number: 1, faces: 4};
  const own = {id: "action:cut", costs: {allOf: []}, damage: [{id: "blade", expression: die, damageType: "slashing", provenance: "weapon-base"}]};
  const used = usedDefinition(own, {with: {damage: [{id: "more", expression: die}, {id: "chill", expression: die, damageType: "slashing"}]}});
  assert.deepEqual(used.damage.map(part => part.damageType), ["slashing", "slashing", "slashing"], "unforced");
  assert.deepEqual(withForcedDamageType(used.damage, ["fire"]).map(part => part.damageType), ["fire", "fire", "slashing"]);
  assert.deepEqual(actionDefinitionToResolverInput(used, {actorSystem: {}, damage: {forcedDamageTypes: ["fire"]}}).damage.components
    .map(part => part.damageType), ["fire", "fire", "slashing"]);
  // The same from a choice's `add-damage`.
  const {resolveActionConfiguration} = await import("../module/helpers/action-configuration.mjs");
  const chosen = resolveActionConfiguration({definition: {schemaVersion: 1, label: "Cut", ...own, configuration: [{id: "more", type: "select", label: "More", required: true,
    options: [{id: "yes", label: "Yes", effects: [{type: "add-damage", damage: [{id: "held", expression: die}]}]}]}]}, choices: {more: "yes"}});
  assert.deepEqual(withForcedDamageType(chosen.configuration?.effectiveDefinition?.damage ?? [], ["fire"]).map(part => [part.id, part.damageType]),
    [["blade", "fire"], ["held", "fire"]], JSON.stringify(chosen.errors));
});

test("a reach Modifier lengthens a reach range once, by the Action's tags; a touch range stays", async () => {
  const {actionDefinitionFromItem, validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
  const {commonAction} = await import("../module/helpers/common-actions.mjs");
  const rule = (value, predicate) => ({schemaVersion: 1, id: "long-arms", type: "Modifier", ...(predicate ? {predicate} : {}),
    data: {domains: ["reach"], modifierType: "untyped", value}});
  const creature = (rules, extra=[]) => {
    const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "ogre", uuid: "Actor.ogre", effects: [], statuses: new Set(),
      flags: {}, system: {}, allApplicableEffects: () => []});
    actor.items = [{id: "f", uuid: "Actor.ogre.Item.f", type: "feature", system: {active: true, modifiers: [], ruleElements: rules}},
      ...extra.map(item => ({...item, actor}))];
    return actor;
  };
  const weapon = (range, extra={}) => ({id: "w", type: "action", name: "Test Pole", system: {active: true, modifiers: [], ruleElements: [],
    definition: {schemaVersion: 1, id: "action:pole", costs: {allOf: [{capability: "action", amount: 1}]}, range,
      attack: {type: "melee", statistic: "weapon"}, targeting: {type: "single", required: true, count: 1}, ...extra}}});
  const reach = (rules, range, extra) => actionDefinitionFromItem(creature(rules, [weapon(range, extra)]).items[1]).definition.range.distance?.value;
  const ten = {type: "reach", distance: {value: 10, unit: "ft"}};
  assert.deepEqual([reach([rule(5)], ten), reach([rule(5)], {type: "reach"}), reach([], ten), reach([rule(-5)], ten)], [15, 10, 10, 10]);
  assert.equal(reach([rule(5)], {type: "touch", distance: {value: 5, unit: "ft"}}), 5, "a touch is no reach");
  const weapons = rule(5, {tagsAny: ["attack:weapon"]});
  assert.deepEqual([reach([weapons], ten), reach([weapons], ten, {attack: {type: "melee", statistic: "spell"}})], [15, 10]);
  // The common Opportunity Attack takes the weapon's Action, already lengthened, and is read again as an Action of its own.
  const ogre = creature([rule(5)], [weapon(ten)]);
  const opportunity = actionDefinitionFromItem(commonAction(ogre, "opportunity"));
  assert.deepEqual([opportunity.definition.range.distance.value, validateActionDefinition(opportunity.definition).ok], [15, true], "once, not twice");
  assert.equal(actionDefinitionFromItem(commonAction(creature([weapons]), "grapple")).definition.range.distance.value, 5, "a Grapple is no weapon attack");
  assert.equal(actionDefinitionFromItem(commonAction(creature([rule(5)]), "grapple")).definition.range.distance.value, 10);
});
