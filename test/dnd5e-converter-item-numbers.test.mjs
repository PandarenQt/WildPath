import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, effectRules, hitsWithItself, lengthensSense, namedWeaponTags, rangedHitDamage, turnsWearerInvisible, usedWhileWorn, withEffectInText,
  withLimitsInText} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {attackTags, resolveActorAttackStatistic} from "../module/helpers/combat-statistics.mjs";
import {endEffectsOnTargets} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {bestSenses} from "../module/helpers/senses.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {packed, packFiles} from "./fixtures/packed.mjs";

// Items and spells whose text says something other than dnd5e's own data. Synthetic documents in dnd5e 6.x's shape
// (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024"};
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, name: "Use", activation: {type: "action", override: false}, range: {override: false},
  target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const effect = (changes, data={}) => ({_id: "testEffect000001", name: "Test Effect", transfer: false, disabled: false, statuses: [], description: "", duration: {},
  changes: changes.map(([key, value, type="add"]) => ({key, value, type})), ...data});
const convert = (type, text, activities, {effects=[], system={}}={}) => {
  const {items, notes} = convertItem({_id: "testNumbers00001", name: "Test Thing", type, img: "icons/svg/item-bag.svg", effects,
    system: {source: SRD, description: {value: `<p>${text}</p>`}, properties: [], activities: Object.fromEntries(activities.map((entry, index) => [`a${index}`, entry])), ...system}});
  for ( const item of items ) if ( item.system.definition ) assert.deepEqual(validateActionDefinition(item.system.definition).errors, []);
  return {items, notes, actions: items.filter(item => item.system.definition), gear: items.find(item => item.type === "gear")};
};
const HEELS = "While you wear these boots, you can take a Bonus Action to click the boots' heels together. If you do, the boots double your Speed, and any creature that makes an "
  + "Opportunity Attack against you has Disadvantage on the attack roll. When you've used the boots' property for a total of 10 minutes, the magic ceases to function for you until you finish a Long Rest.";
const doubled = data => effect([["system.attributes.movement.walk", 2, "multiply"]], {transfer: true, ...data});

test("an effect an Item's own Action switches on is not had by wearing it: a Bonus Action on its wearer, its time by hand", () => {
  const {actions: [boots], gear, notes} = convert("equipment", HEELS, [activity("utility", {effects: [{_id: "testEffect000001"}]})], {effects: [doubled()], system: {type: {value: "wondrous"}}});
  assert.deepEqual(gear.system.ruleElements, []);
  const {costs, targeting, effects: [row]} = boots.system.definition;
  assert.deepEqual([costs.allOf, targeting], [[{capability: "bonus-action", amount: 1}], {type: "self"}]);
  const [speed, opportunity] = row.ruleElements;
  assert.deepEqual([speed.data.domains, speed.data.value], [["speed.walk.multiplier"], 2]);
  assert.deepEqual(opportunity.data, {domains: ["attacked"], mode: "disadvantage"});
  assert.deepEqual([true, false].map(value => evaluatePredicate(opportunity.predicate, {attack: {opportunity: value}}).ok), [true, false]);
  assert.deepEqual(notes, ["uses: its 10 minutes of use in all are counted by hand"]);
});

test("a worn effect no Action applies stays the gear's, and an Action whose text names no Bonus Action keeps its own cost", () => {
  const worn = convert("equipment", "Your Speed is doubled.", [activity("utility")], {effects: [doubled()], system: {type: {value: "wondrous"}}});
  assert.equal(worn.gear.system.ruleElements.length, 1);
  const other = convert("equipment", "You can take a Magic action to double your Speed.", [activity("utility", {effects: [{_id: "testEffect000001"}]})],
    {effects: [doubled()], system: {type: {value: "wondrous"}}});
  assert.equal(other.actions[0].system.definition.costs.allOf[0].capability, "action");
});

test("Bracers of Defense's bonus needs no armor and no Shield; another's does not", () => {
  const bonus = text => effectRules(effect([["system.attributes.ac.bonus", 2]]), [], {text})[0];
  const bracers = bonus("While wearing these bracers, you gain a +2 bonus to Armor Class if you are wearing no armor and using no Shield.");
  assert.deepEqual([bracers.data.value, bracers.predicate], [2, {wearing: {armor: false, shield: false}}]);
  assert.equal(bonus("You gain a +1 bonus to Armor Class and saving throws while you wear this cloak.").predicate, undefined);
});

test("Bracers of Archery's bonus is only a Longbow's and Shortbow's; another's is every ranged weapon's", () => {
  assertReads(namedWeaponTags, {reads: [{text: "You have proficiency with the Longbow and Shortbow, and you gain a +2 bonus to damage rolls made with such weapons.",
    expected: ["base:longbow", "base:shortbow"]}],
  misses: [{text: "You have proficiency with the Longbow and Shortbow."}, {text: "You gain a +2 bonus to damage rolls made with ranged weapons."}]});
  const reaches = text => {
    const [rule] = effectRules(effect([["system.bonuses.rwak.damage", 2]]), [], {text});
    return ["longbow", "shortbow", "heavycrossbow"].map(base => evaluatePredicate(rule.predicate,
      {tags: attackTags(null, {attack: {type: "ranged", weapon: {category: "martial", base}}}, {item: {id: "bow"}}).tags}).ok);
  };
  assert.deepEqual(reaches("You have proficiency with the Longbow and Shortbow, and you gain a +2 bonus to damage rolls made with such weapons."), [true, true, false]);
  assert.deepEqual(reaches("You gain a +2 bonus to damage rolls with ranged weapons."), [true, true, true]);
});

test("Goggles of Night lengthen the Darkvision their wearer has, or give their own", () => {
  const text = "While wearing these dark lenses, you have Darkvision out to 60 feet. If you already have Darkvision, wearing the goggles increases its range by 60 feet.";
  assertReads(said => lengthensSense(said, "darkvision", 60) || null, {reads: [{text, expected: true}],
    misses: [{text: "You have Darkvision out to 60 feet."}, {text: "If you already have Blindsight, wearing the goggles increases its range by 60 feet."}]});
  const goggles = said => effectRules(effect([["system.attributes.senses.darkvision", 60]]), [], {text: said})[0].data;
  assert.deepEqual([bestSenses([{sense: "darkvision", range: 120}, goggles(text)]).darkvision, bestSenses([goggles(text)]).darkvision], [180, 60]);
  assert.equal(bestSenses([{sense: "darkvision", range: 120}, goggles("You have Darkvision out to 60 feet.")]).darkvision, 120);
});

test("an item's own attack bonus is the whole bonus, whoever uses it: its cast's (+5 to hit), or its spell attack's with no ability", () => {
  const ray = {_id: "phbsplTestRay000", name: "Test Ray", type: "spell", effects: [], system: {source: SRD, level: 2, properties: [], description: {value: "<p>A ray.</p>"},
    activation: {type: "action"}, range: {value: "60", units: "ft"}, target: {affects: {count: "1", type: "creature"}, template: {}}, activities: {
      a: activity("attack", {attack: {type: {value: "ranged", classification: "spell"}, critical: {}}, damage: {critical: {}, parts: [{number: 2, denomination: 6, types: ["fire"], custom: {enabled: false}}]}})}}};
  const circlet = challenge => convertItem({_id: "testNumbers00001", name: "Test Thing", type: "equipment", img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD,
    description: {value: ""}, properties: [], activities: {a: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.phbsplTestRay000", level: "2", ability: "", challenge}})}}},
  {spells: {phbsplTestRay000: ray}}).items.find(item => item.type === "action");
  const ram = (attack, type="equipment", system={}) => convert(type, "", [activity("attack", {attack: {type: {value: "ranged", classification: "spell"}, critical: {}, bonus: "7", ...attack},
    damage: {critical: {}, parts: [{number: 2, denomination: 10, types: ["force"], custom: {enabled: false}}]}})], {system}).actions[0];
  const user = {system: {abilities: {might: {value: 10}, agility: {value: 10}, wits: {value: 20}}, attributes: {prof: 4, spellcasting: "wits"}}, items: [], getStatistic: () => ({totalModifier: 0})};
  const total = item => resolveActorAttackStatistic(user, item.system.definition.attack, {item})?.totalModifier;
  const own = item => item.system.ruleElements.filter(rule => rule.id === "attack-bonus").length;
  assert.deepEqual([circlet({attack: 5, save: null, override: true})].map(item => [total(item), own(item)]), [[5, 0]]);
  assert.equal(circlet({attack: 5, save: null, override: false}).system.definition.attack.fixedBonus, undefined, "a number it does not use");
  assert.deepEqual([total(ram({ability: "none"})), own(ram({ability: "none"}))], [7, 0]);
  const magic = ram({ability: "none"}, "weapon", {magicalBonus: "1"});
  assert.deepEqual([magic.system.definition.attack.fixedBonus, magic.system.ruleElements.map(rule => rule.id)], [7, ["magic-damage"]], "its +1 is not added on top");
  assert.deepEqual([ram({ability: ""}).system.definition.attack.fixedBonus, own(ram({ability: ""}))], [undefined, 1], "its user's ability, and the bonus on top");
});

test("extra damage of a ranged attack is not its melee attack's, and more against one kind of creature", () => {
  const text = "When you hit with a ranged attack using this weapon, it deals an extra [[/damage 1d8 type=force]] damage, or an extra [[/damage 2d8 type=force]] damage if the target is a Giant.";
  const read = said => rangedHitDamage({system: {description: {value: said}}});
  assertReads(read, {reads: [{text, expected: {number: 1, faces: 8, damageType: "force", type: "giant", more: 1}}],
    misses: [{text: "When you hit with a melee attack using this staff, you can expend up to 3 charges."}]});
  const damage = {damage: {includeBase: true, critical: {}, parts: [{number: 1, denomination: 8, types: ["force"], custom: {enabled: false}}]}};
  const {actions} = convert("weapon", text, [activity("attack", {...damage, _id: "actmelee", name: "Attack", attack: {type: {}, critical: {}}, range: {override: true, units: "ft", value: "5"}}),
    activity("attack", {...damage, _id: "actthrow", name: "Throw", attack: {type: {value: "ranged"}, critical: {}}})],
  {system: {type: {value: "martialM", baseItem: "warhammer"}, properties: ["mgc", "thr", "ver"], range: {value: 20, long: 60, reach: 5, units: "ft"},
    damage: {base: {number: 1, denomination: 8, types: ["bludgeoning"], custom: {enabled: false}}}}});
  assert.deepEqual(actions.map(({system}) => [system.definition.attack.type, system.definition.damage.map(part => part.damageType),
    system.ruleElements.filter(rule => rule.type === "ExtraDamage").length]),
  [["melee", ["bludgeoning"], 0], ["melee", ["bludgeoning"], 0], ["ranged", ["bludgeoning", "force"], 1]]);
  const giant = actions[2].system.ruleElements.find(rule => rule.type === "ExtraDamage");
  assert.deepEqual([giant.data.expression, giant.data.damageType], [{type: "dice", number: 1, faces: 8}, "force"]);
  assert.deepEqual(["giant", "dragon"].map(targetType => evaluatePredicate(giant.predicate, {attack: {targetType}}).ok), [true, false]);
});

test("a power on a hit \"with a melee attack using the staff\" answers only that item's own melee attacks", () => {
  assertReads(text => hitsWithItself(text) || null, {
    reads: ["When you hit a creature with a melee attack using the rod, you can force a save.", "When you hit with a melee attack using it, you can expend up to 3 charges.",
      "Immediately after you hit with a melee attack using the staff, you can take a Bonus Action."].map(text => ({text, expected: true})),
    misses: [{text: "When you hit a creature with a melee attack, you can force a save."}, {text: "When you make a melee attack using the staff, you gain a bonus."},
      {text: "When you hit with a melee attack using a weapon, you can force a save."}]});
  const attack = (id, name) => activity("attack", {_id: id, name, attack: {type: {value: "melee"}, critical: {}}, damage: {includeBase: true, critical: {}, parts: []}});
  const extra = activity("damage", {activation: {type: "", override: false}, name: "Charge", damage: {critical: {}, parts: [{number: 1, denomination: 6, types: ["force"], custom: {enabled: false}}]}});
  const system = {type: {value: "simpleM", baseItem: "quarterstaff"}, range: {reach: 5, units: "ft"},
    damage: {base: {number: 1, denomination: 6, types: ["bludgeoning"], custom: {enabled: false}}}};
  const split = text => {
    const {actions} = convert("weapon", text, [attack("actone", "Attack"), attack("acttwo", "Button"), extra], {system});
    const offer = actions.find(item => item.system.ruleElements.some(rule => rule.type === "Trigger"));
    return [offer.system.ruleElements.find(rule => rule.type === "Trigger").data.match.tagsAll,
      actions.filter(item => item !== offer).map(item => (item.system.definition.tags ?? []).includes("hit:test-thing"))];
  };
  assert.deepEqual(split("When you hit with a melee attack using it, the target takes an extra 1d6 Force damage."), [["hit:test-thing", "melee"], [true, true]]);
  assert.deepEqual(split("When you hit with a melee attack, the target takes an extra 1d6 Force damage."), [[], [false, false]]);
});

test("a limit only an item's text gives: a single use returns on a Long Rest or after that many, each spell it casts has its own", () => {
  const uses = (text, own={max: "1", recovery: []}, type="equipment") => {
    const {system} = withLimitsInText({type, system: {description: {value: `<p>${text}</p>`}, uses: own, activities: {a: {type: "utility", consumption: {targets: [{type: "itemUses", value: "1"}]}}}}});
    return [system.uses.max, system.uses.recovery.map(entry => entry.type).join(), system.activities.a.consumption.targets[0].value].join();
  };
  assertReads(text => { const read = uses(text); return (read === "1,,1") ? null : read; }, {
    reads: [{text: "After the djinni departs, it can't be summoned again for 24 hours.", expected: "1,recoverAll,1"},
      {text: "When the wings disappear, you can't use them again for [[/r 1d12]] hours.", expected: "1,recoverAll,1"},
      {text: "Once it has opened a portal, it can't do so again for [[/r 1d8 # Hours]] hours.", expected: "1,recoverAll,1"},
      {text: "Once used, this property can't be used again until 10 days have passed.", expected: "10,formula,@item.uses.max"}],
    misses: [{text: "A creature that saves can't be affected again for 24 hours."}, {text: "You can't use this action again until you finish a rest."},
      {text: "Once used, this property can't be used again for 1 hour."}, {text: "The potion lasts for 24 hours."}]});
  // plainText keeps a description's words by the description itself: the same Item with another text is read again.
  const changed = {type: "equipment", _id: "changed", system: {description: {value: "<p>Once used, it can't be used again for 24 hours.</p>"},
    uses: {max: "1", recovery: []}, activities: {}}};
  assert.equal(withLimitsInText(changed).system.uses.recovery.length, 1);
  changed.system.description.value = "<p>It has no limit.</p>";
  assert.equal(withLimitsInText(changed), changed);
  const daily = "it can't be used again for 24 hours.";
  assert.equal(uses(daily, {max: "3", recovery: []}), "3,,1", "several uses keep their own data");
  assert.equal(uses(daily, {max: "1", recovery: [{period: "dawn", type: "formula", formula: "1"}]}), "1,formula,1", "so does a recovery it has");
  assert.equal(uses(daily, undefined, "spell"), "1,,1");

  const rod = convert("equipment", "Once used, this property can't be used again until 10 days have passed.",
    [activity("utility", {consumption: {targets: [{type: "itemUses", value: "1"}]}})], {system: {type: {value: "rod"}, uses: {max: "1", recovery: []}}}).actions[0].system;
  assert.deepEqual(rod.definition.costs.allOf.at(-1), {capability: "test-thing", amount: 10});
  assert.deepEqual(rod.ruleElements[0].data, {resourceId: "test-thing", label: "Test Thing", maximum: {type: "constant", value: 10}, recovery: "none", regain: {longRest: 1}});
});

test("the Helm of Telepathy casts each of its spells once a day; probing deeper is free, as the spell goes on", () => {
  const helm = Object.fromEntries(packFiles("srd-items").filter(file => file.startsWith("helm-of-telepathy-") && !file.includes("dmgHelm")).map(file => {
    const {name, system} = packed("srd-items", file);
    return [name.replace("Helm of Telepathy: ", ""), [system.definition.costs.allOf.slice(1), system.ruleElements.map(({data}) => [data.resourceId, data.maximum.value, data.recovery])]];
  }));
  const once = id => [[{capability: id, amount: 1}], [[id, 1, "longRest"]]];
  assert.deepEqual(helm, {"Detect Thoughts": once("helm-of-telepathy-phbspldetectthou"), "Detect Thoughts (Probe Deeper)": [[], []],
    Suggestion: once("helm-of-telepathy-phbsplsuggestion")});
});

const srdItem = file => packed("srd-items", file).system;

test("what worn gear does for its wearer ends once it is taken off", () => {
  assertReads(usedWhileWorn, {reads: ["While wearing the boots, you can take a Magic action to fly.", "While you wear these boots, you can take a Bonus Action to click their heels.",
    "You can take a Magic action to be immune for 10 minutes or until you are no longer wearing the armor."].map(text => ({text, expected: true})),
  misses: [{text: "While holding this Shield, you can take a Bonus Action to cause it to animate."}, {text: "While wearing this ring, you have a Swim Speed of 40 feet."}]});
  for ( const file of ["winged-boots-dmgWingedBoots00", "wings-of-flying-dmgWingsOfFlying", "cloak-of-invisibility-dmgCloakOfInvisi", "boots-of-speed-dmgBootsOfSpeed0"] )
    assert.deepEqual(srdItem(file).definition.effects.map(({metadata}) => metadata?.endsWhen), ["itemGone"], file);
  assert.doesNotMatch(JSON.stringify(srdItem("potion-of-flying-dmgPotionOfFlyin").definition), /itemGone/);
});

test("a ring turns its wearer Invisible until it is removed or they end it, and ending it leaves another Invisible alone", async () => {
  const TEXT = "While wearing this ring, you can take a Magic action to give yourself the &amp;Reference[Invisible] condition. You remain Invisible until the ring is removed or until you take a Bonus Action to become visible again.";
  assertReads(turnsWearerInvisible, {reads: [{text: TEXT, expected: true}],
    misses: [{text: "While wearing the cloak, you can take a Magic action to give yourself the Invisible condition for 1 hour."},
      {text: "While wearing this ring, you can turn invisible as an action. You remain invisible until the ring is removed, until you attack or cast a spell."}]});
  const {gear, actions: [ring, visible], notes} = convert("equipment", TEXT, [], {system: {type: {value: "ring"}, attunement: "required"}});
  assert.deepEqual([gear._id, gear.flags.wildpath.grants, notes], ["testNumbers00001", [ring._id, visible._id], []]);
  const [row, ends] = [ring.system.definition.effects[0], visible.system.definition];
  assert.deepEqual([ring.system.definition.costs.allOf, row.conditionId, row.duration, row.metadata.endsWhen], [[{capability: "action", amount: 1}], "invisible", undefined, "itemGone"]);
  assert.deepEqual([ends.costs.allOf, ends.requires], [[{capability: "bonus-action", amount: 1}], {hasCondition: "invisible"}]);

  const worn = (id, tags) => ({id, name: id, statuses: new Set(["invisible"]), flags: {wildpath: {conditionEffect: {conditionId: "invisible", sourceRef: "Actor.thief", metadata: {tags}}}}});
  const actor = {uuid: "Actor.thief", effects: [worn("ring", ["magical", ...row.metadata.tags]), worn("spell", ["magical", "spell"])],
    deleteEmbeddedDocuments: async (_type, ids) => { actor.effects = actor.effects.filter(effect => !ids.includes(effect.id)); }};
  const token = {id: "thief", name: "Thief", actor};
  token.parent = {tokens: new Map([["thief", token]])};
  const previous = globalThis.ChatMessage;
  globalThis.ChatMessage = {create: async data => data};
  try {
    const targets = [{tokenId: "thief", actorId: "thief"}];
    await endEffectsOnTargets({state: {actionDefinition: ends, source: {tokenRef: "thief"}, targets, results: {actionResult: {context: {targets}}}}},
      {fromUuid: async () => token, game: {actors: [], scenes: []}});
  } finally {
    globalThis.ChatMessage = previous;
  }
  assert.deepEqual(actor.effects.map(effect => effect.id), ["spell"]);
});

test("a potion under a spell's effect gives that effect with its other use, and asks no Concentration", () => {
  const blessed = {_id: "testEffect000001"};
  const linked = (text, activities=[activity("heal")], effects=[blessed]) => {
    const {system} = withEffectInText({type: "consumable", effects, system: {description: {value: `<p>${text}</p>`}, activities}});
    return Object.values(system.activities)[0].effects[0]?._id;
  };
  const TEXT = "For the same duration, you are under the effect of the @UUID[Compendium.dnd5e.spells24.Item.phbsplBless00000]{Bless} spell (no Concentration required).";
  assertReads(linked, {reads: [{text: TEXT, expected: "testEffect000001"}],
    misses: [{text: "You regain Hit Points."}, {text: "You gain the effect of the Haste spell."}]});
  assert.equal(linked(TEXT, [activity("heal"), activity("utility")]), undefined, "which of two uses gives it is not said");
  assert.equal(linked(TEXT, undefined, [{...blessed, transfer: true}]), undefined);

  const {healing, effects: [row, ...rest]} = srdItem("potion-of-heroism-dmgPotionOfHeroi").definition;
  assert.deepEqual([healing[0].healingType, rest, row.concentration, row.duration.value], ["temporary", [], undefined, 3600]);
  assert.deepEqual(row.ruleElements.map(({type, data}) => [type, data.domains.join(), data.valueExpression]),
    ["save", "attack"].map(domain => ["Modifier", domain, {type: "dice", number: 1, faces: 4}]));
});

test("an Ioun Stone of Awareness helps Perception beside Initiative; a Ring of Free Action keeps off Paralyzed and Restrained", () => {
  assert.deepEqual(srdItem("ioun-stone-of-awareness-dmgAwarenessIoun").ruleElements.map(({type, data}) => [type, data.domains.join(), data.mode]),
    [["RollMode", "check.perception", "advantage"], ["RollMode", "initiative", "advantage"]]);
  assert.deepEqual(srdItem("ring-of-free-action-dmgRingOfFreeAct").ruleElements.map(({type, data}) => [type, data.conditions ?? data.domains]),
    [["ConditionImmunity", ["paralyzed", "restrained"]], ["Modifier", ["terrain.ignore"]]]);
});

test("Foresight's wording: Advantage on attack rolls and death saves too, and attacks against it have Disadvantage", () => {
  const cast = text => convert("spell", text, [activity("utility", {effects: [{_id: "testEffect000001"}]})],
    {effects: [effect([["system.abilities.str.save.roll.mode", 1]])], system: {level: 9}}).actions[0].system.definition.effects[0].ruleElements
    .map(({type, data}) => [type, data.domains.join(), data.mode]).slice(1);
  assert.deepEqual(cast("For the duration, the target has Advantage on D20 Tests, and other creatures have Disadvantage on attack rolls against it."),
    [["RollMode", "attacked", "disadvantage"], ["RollMode", "attack,save.death", "advantage"]]);
  assert.deepEqual(cast("The target has Disadvantage on attack rolls, and other creatures have Advantage on attack rolls against it."), []);
});

test("damage dnd5e gives no type takes the one its text gives beside the same dice, its tag too; two or none stay untyped", () => {
  const dealt = text => {
    const {tags, damage} = convert("spell", text, [activity("save", {save: {ability: ["con"], dc: {calculation: "spellcasting"}},
      damage: {onSave: "half", parts: [{number: 10, denomination: "6", types: [], custom: {enabled: false}}]}})], {system: {level: 6}}).actions[0].system.definition;
    return [damage[0].damageType, tags.filter(tag => tag.startsWith("damage:")).join()];
  };
  assert.deepEqual(dealt("Each creature makes a Constitution saving throw, taking 10d6 Cold damage on a failed save."), ["cold", "damage:cold"]);
  assert.deepEqual(dealt("It takes 10d6 Cold damage, or 10d6 Fire damage in the sun."), ["untyped", "damage:untyped"]);
  assert.deepEqual(dealt("It takes 2d6 Cold damage and 10d6 more."), ["untyped", "damage:untyped"]);
});
