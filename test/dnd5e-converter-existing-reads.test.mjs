import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, convertItem, dashesForTemporary, describe, multiattackExtras, multiattackPlans, replacesAnAttack} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads, SRD, paddedActivity as activity} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {ECONOMY_AVAILABILITY, commitPaymentPlan, createEconomyResource, resolvePaymentOptions, selectDefaultPaymentOption}
  from "../module/helpers/action-economy.mjs";

// Gap-analysis F2: reads the converter already had, each widened to wording it missed (an identifier spelt otherwise, a
// regex too narrow, a 2014 shape). Synthetic documents in dnd5e's shape; all wording is our own.
const LEGACY = {license: "", rules: "2014", book: ""};
const passive = (type, data={}) => activity(type, {activation: {type: "", condition: "", override: false}, ...data});
const doc = (type, name, identifier, text, activities={}, system={}, effects=[]) => ({_id: `t${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16),
  name, type, img: "icons/svg/item-bag.svg", effects, system: {source: SRD, identifier, description: {value: `<p>${text}</p>`}, properties: [],
    activities, ...system}});
const creature = (name, items, system={}) => convertActor({_id: `c${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "npc", items,
  system: {source: SRD, details: {cr: 2}, abilities: {str: {value: 14}}, attributes: {hp: {max: 20}, movement: {walk: "30"},
    ac: {calc: "natural", flat: 12}}, traits: {size: "med"}, ...system}});
const actionsOf = result => (result.actor?.items ?? result.items).filter(item => item.type === "action");

test("a 2014 light source's identifier and its unnamed utility light it", () => {
  const lantern = identifier => convertItem(doc("consumable", "Lantern", identifier, "A lantern.", {a: activity("utility", {name: null})},
    {source: LEGACY}), {licensed: () => true});
  const light = identifier => {
    const result = lantern(identifier);
    const lit = actionsOf(result).flatMap(item => item.system.definition.effects ?? []).flatMap(effect => effect.ruleElements ?? [])
      .find(rule => rule.type === "GrantLight");
    return lit ? [actionsOf(result).length, lit.data, result.notes] : null;
  };
  assertReads(light, {reads: [{text: "bullseye-lantern", expected: [1, {bright: 60, dim: 120, angle: 60}, []]},
    {text: "hooded-lantern", expected: [1, {bright: 30, dim: 60}, []]}],
  misses: [{text: "brass-lantern"}]});
});

test("a 2014 maneuver spends a superiority die from its class's pool and adds that die to one weapon attack", () => {
  // Before, it stayed by hand: aliasing "@scale.battle-master.die" alone made it an unlimited Bonus Action dealing the die,
  // its die unspent. Now its Action pays Combat Superiority's pool and the die rides on the weapon attack it makes.
  const rows = {3: {number: 4, faces: 8}, 10: {number: 5, faces: 10}};
  const scales = {"battle-master.superiority": Object.defineProperty(rows, "key", {value: {type: "class-level", class: "fighter"}, enumerable: false})};
  const die = {type: "table", key: {type: "class-level", class: "fighter"}, rows: {3: {type: "dice", number: 1, faces: 8},
    10: {type: "dice", number: 1, faces: 10}}};
  const convert = (text, activation="bonus", formula="@scale.battle-master.die", options={scales}) => convertItem(doc("feat", "Quick Throw",
    "quick-throw", text, {a: activity("damage", {activation: {type: activation, override: false}, consumption: {targets: [{type: "itemUses",
      value: "1", target: ""}]}, damage: {parts: [{custom: {enabled: true, formula}, number: null, denomination: null, types: [], bonus: ""}]}})},
  {source: LEGACY, uses: {max: "", recovery: []}}), {licensed: () => true, ...options});
  const read = text => {
    const [action] = actionsOf(convert(text));
    const definition = action?.system.definition;
    return definition?.uses ? [definition.costs.allOf, definition.configuration.at(-1).optionsFrom, definition.uses] : null;
  };
  const used = [{action: "{{weapon}}", target: "pick", with: {damage: [{id: "quick-throw", expression: die}]}}];
  assertReads(read, {reads: [
    {text: "As a bonus action, you can expend one superiority die and make a ranged attack with a weapon that has the thrown property. "
      + "You may draw it as part of the attack. If you hit, add the superiority die to the weapon's damage roll.",
    expected: [[{capability: "bonus-action", amount: 1}, {capability: "combat-superiority", amount: 1}],
      {type: "weapons", each: "attack", thrown: true}, used]},
    {text: "As a bonus action, you can expend one superiority die and make one attack with the melee weapon you hold. If the attack "
      + "hits, add the superiority die to the weapon's damage roll.",
    expected: [[{capability: "bonus-action", amount: 1}, {capability: "combat-superiority", amount: 1}],
      {type: "weapons", each: "attack", melee: true}, used]}],
  misses: [{name: "a die naming no pool", text: "As a bonus action, you can expend one focus die and make one attack with a weapon. If "
    + "the attack hits, add the focus die to the weapon's damage roll."},
  {name: "a die not added to the attack", text: "As a bonus action, you can expend one superiority die and make one attack with a weapon."},
  {name: "no attack", text: "As a bonus action, you can expend one superiority die to steady yourself. Add the superiority die to the "
    + "weapon's damage roll."}]});

  // A sentence the read does not take (a draw, a rider on the target) is noted by hand, never dropped (review).
  const withRider = more => convert("As a bonus action, you can expend one superiority die and make one attack with the melee weapon you "
    + `hold.${more} If the attack hits, add the superiority die to the weapon's damage roll.`).notes;
  assert.deepEqual([withRider(""), withRider(" The target is knocked prone.")], [[], ["uses: the rest of its text is by hand"]]);

  // A maneuver read stays by hand where it reads nothing: no Action deals the die unpaid.
  const unread = convert("As a bonus action, you can expend one focus die to throw a dagger.");
  assert.deepEqual([actionsOf(unread).some(item => item.system.definition.damage?.length), unread.notes],
    [false, ["not automated (damage): using it spends its cost; its description says the rest",
      "damage 1: custom formula \"@scale.battle-master.die\" not converted"]]);
  // Nor without its class's scale (the class not converted beside it).
  const brace = "When a creature you can see enters the reach of the melee weapon you hold, you can use your reaction to expend one "
    + "superiority die and make one attack against that creature, using that weapon. If the attack hits, add the superiority die to "
    + "the weapon's damage roll.";
  assert.equal(actionsOf(convert(brace, "reaction", undefined, {}))[0]?.system.definition.uses, undefined);
  // Its reaction is used by hand (no Trigger offers it), paying its Reaction and the die.
  const braced = convert(brace, "reaction");
  const definition = actionsOf(braced)[0].system.definition;
  assert.deepEqual([definition.costs.allOf, definition.configuration.at(-1).optionsFrom, braced.notes],
    [[{capability: "reaction", amount: 1}, {capability: "combat-superiority", amount: 1}], {type: "weapons", each: "attack", melee: true},
      ["reaction: when it is used is by hand"]]);
  assert.equal(validateActionDefinition(definition).ok, true);

  // One superiority die paid from the pool, and refused once it is empty.
  const pay = current => resolvePaymentOptions({resources: [createEconomyResource({id: "combat-superiority", current, maximum: 4})],
    cost: definition.costs.allOf[1]});
  const paid = commitPaymentPlan([createEconomyResource({id: "combat-superiority", current: 1, maximum: 4})], selectDefaultPaymentOption(pay(1).options));
  assert.deepEqual([pay(1).code, paid.resources[0].current, pay(0).code], [ECONOMY_AVAILABILITY.AVAILABLE, 0, ECONOMY_AVAILABILITY.INSUFFICIENT_RESOURCE]);
});

test("a class die its feature's words give, where no class scale has it: Favored Foe's d4, d6 and d8", () => {
  const text = "When you hit a creature with an attack roll, you can mark it as your quarry for 1 minute. The first time on each of "
    + "your turns that you hit your quarry and deal damage to it, you can increase that damage by 1d4. This feature's extra damage "
    + "increases when you reach certain levels in this class: to 1d6 at 6th level and to 1d8 at 14th level.";
  const foe = (words, formula="@scale.ranger.die", scales={}) => convertItem(doc("feat", "Quarry Mark", "quarry-mark", words,
    {a: passive("damage", {consumption: {targets: [{type: "itemUses", value: "1", target: ""}]}, damage: {parts: [{custom: {enabled: true,
      formula}, number: null, denomination: null, types: [], bonus: ""}]}})}, {source: LEGACY, uses: {max: "@prof", recovery: [{period: "lr",
    type: "recoverAll"}]}}), {licensed: () => true, scales});
  const dieOf = words => actionsOf(foe(words))[0]?.system.definition.damage?.[0]?.expression ?? null;
  assertReads(dieOf, {reads: [{text, expected: {type: "table", key: {type: "class-level", class: "ranger"}, rows: {
    1: {type: "dice", number: 1, faces: 4}, 6: {type: "dice", number: 1, faces: 6}, 14: {type: "dice", number: 1, faces: 8}}}},
  {text: "When you hit a creature with an attack roll, you can increase that damage by 1d6. This feature's extra damage increases "
    + "when you reach certain levels in this class: to 2d6 at 11th level.", expected: {type: "table", key: {type: "class-level", class: "ranger"},
    rows: {1: {type: "dice", number: 1, faces: 6}, 11: {type: "dice", number: 2, faces: 6}}}}],
  misses: [{name: "no steps", text: "When you hit a creature with an attack roll, you can increase that damage by 1d4."},
    {name: "steps but no first die", text: "When you hit a creature with an attack roll, you can deal extra damage. This feature's extra "
      + "damage increases when you reach certain levels in this class: to 1d6 at 6th level."}]});
  // Its die is read; its first hit each turn is its offer's once-a-turn limit, its quarry by hand (review: neither was).
  const offer = actionsOf(foe(text))[0]?.system.ruleElements.find(rule => rule.type === "Trigger")?.data;
  assert.deepEqual([offer?.once, offer?.ownTurn, foe(text).notes], ["turn", true,
    ["hit offer: marking its quarry, and only a hit on that creature, are by hand"]]);
  // A scale its class does give is its class's own, not its words'.
  const own = Object.defineProperty({1: {number: 1, faces: 10}}, "key", {value: {type: "class-level", class: "ranger"}, enumerable: false});
  assert.deepEqual(actionsOf(foe(text, "@scale.ranger.die", {"ranger.die": own}))[0].system.definition.damage[0].expression.rows,
    {1: {type: "dice", number: 1, faces: 10}});
});

test("a 2014 Vampire Weaknesses trait is the vampire's weakness: sunlight's Disadvantage, its written damage read", () => {
  const trait = (name, text) => convertItem({...doc("feat", name, "", text), system: {source: LEGACY, description: {value: `<p>${text}</p>`},
    activities: {}}}, {licensed: () => true});
  const read = name => {
    const result = trait(name, "It takes 20 radiant damage when it starts its turn in sunlight. While in sunlight, it has disadvantage on attack rolls and ability checks.");
    const rule = result.items[0].system.ruleElements.find(entry => entry.id === "sunlight");
    return rule ? [rule.data, result.notes] : null;
  };
  // Its written damage is its sunlight Trigger (dnd5e-converter-trait-reads), so nothing is left by hand.
  assertReads(read, {reads: [{text: "Vampire Weaknesses", expected: [{domains: ["attack", "check"], mode: "disadvantage"}, []]}],
  misses: [{text: "Night Weaknesses"}]});
  // No damage in its words, no note; damage it can't read stays by hand.
  assert.deepEqual(trait("Vampire Weaknesses", "While in sunlight, it has disadvantage on attack rolls.").notes, []);
  assert.deepEqual(trait("Vampire Weaknesses", "It takes 4d6 radiant damage when it starts its turn in sunlight. While in sunlight, it has "
    + "disadvantage on attack rolls.").notes, ["its damage where it stands (its text) is by hand"]);
});

test("saves whose failure its conditions are all of, by identifier: the PHB and DMG spellings too", () => {
  const save = identifier => convertItem(doc("consumable", "Sticky Goo", identifier, "A creature must succeed on a DC 13 Constitution "
    + "saving throw or have the &amp;Reference[Poisoned] condition for 1 minute.", {a: activity("save", {save: {ability: ["con"],
    dc: {formula: "13"}}, damage: {parts: []}, duration: {units: "minute", value: "1"}})})).notes
    .some(note => note.startsWith("save: a failure gives")) ? null : "complete";
  assertReads(save, {reads: [{text: "carrion-crawler-mucus", expected: "complete"}, {text: "earthquake", expected: "complete"},
    {text: "sleet-storm", expected: "complete"}, {text: "beguiling-twist", expected: "complete"}],
  misses: [{text: "sticky-goo"}]});
});

test("a Multiattack's demonstrative replacement, a use before its attacks or after them, and one attack with its named weapon", () => {
  const names = ["Bite", "Claw", "Frost Gaze", "Root Grasp", "Rotting Fist", "Howl"];
  assertReads(text => multiattackExtras(text, names).replace, {reads: [
    {text: "The beast makes two Bite attacks. It can replace one of these attacks with a use of Howl.",
      expected: {names: ["Howl"], amount: 1, of: null}},
    {text: "The beast makes two Bite attacks. It can replace one attack with a use of Howl.", expected: {names: ["Howl"], amount: 1, of: null}}],
  misses: [{text: "The beast makes two Bite attacks. It can roar instead of one of these attacks."}]});
  assertReads(text => multiattackExtras(text, names).uses, {reads: [
    {text: "The beast can use its Frost Gaze and makes two attacks, using Bite or Claw in any combination.",
      expected: {names: ["Frost Gaze"], amount: 1}},
    {text: "The beast makes two attacks, using Bite or Claw in any combination. It also uses Root Grasp.",
      expected: {names: ["Root Grasp"], amount: 1}},
    {text: "The beast can use its Frost Gaze and makes one attack with its rotting fist.", expected: {names: ["Frost Gaze"], amount: 1}}],
  misses: [{text: "The beast makes two attacks, using Bite or Claw in any combination. It then roars."},
    {text: "The beast makes two Bite attacks. A creature it bites also uses its Reaction."}]});
  assert.equal(multiattackExtras("The beast can use its Frost Gaze and makes two attacks, using Bite or Claw in any combination.", names).unknown,
    false);
  assertReads(text => multiattackPlans(text, ["Rotting Fist", "Bite"]), {reads: [
    {text: "The beast can use its Frost Gaze and makes one attack with its rotting fist.", expected: [[{names: ["Rotting Fist"], amount: 1}]]},
    {text: "The beast makes one Bite attack.", expected: [[{names: ["Bite"], amount: 1}]]}],
  misses: [{text: "The beast makes one attack with its tail."}]});
  // Review: a sentence with more than its one weapon is not cut to its first (nor to the wrong one): by hand, as before.
  assertReads(text => multiattackPlans(text, ["Bite", "Claws"]), {reads: [{text: "The beast makes two attacks with its claws.",
    expected: [[{names: ["Claws"], amount: 2}]]}],
  misses: [{text: "The beast makes one attack with its bite and one with its claws."},
    {text: "The beast makes one attack with its bite, then one with its claws."},
    {text: "The beast makes two attacks with its claws or one with its bite."}]});
});

// Gap G2 read-multiattack: the books' Multiattack wordings, each read onto the existing pools. All wording is our own.
test("a Multiattack's glued links, bare alternatives, 2014 uses, either-or and only-one groups, and a use instead of an attack", () => {
  const itemId = name => `m${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
  const weapon = name => ({_id: itemId(name), name, type: "weapon", system: {source: SRD, properties: [], range: {value: null, units: "ft", reach: 5},
    damage: {base: {number: 1, denomination: 8, types: ["slashing"]}}, activities: {a: activity("attack", {attack: {ability: "str", bonus: "",
      type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}})}}});
  const ability = name => doc("feat", name, name.toLowerCase().replace(/\W+/g, "-"), "", {a: activity("save", {save: {ability: ["wis"],
    dc: {calculation: "cha"}}, damage: {onSave: "none", parts: []}})});
  // Each Multiattack Action's restores (pool:amount), and how the Actions it uses or replaces are paid; null when a part is by hand.
  const read = (attacks, abilities=[]) => text => {
    const items = creature("Beast", [...attacks.map(weapon), ...abilities.map(ability), doc("feat", "Multiattack", "multiattack", text,
      {a: activity("utility")})]).actor.items;
    const multiattacks = items.filter(item => item.name.startsWith("Multiattack"));
    if ( multiattacks.some(item => item.flags.wildpath.conversion.notes.length) ) return null;
    const paid = items.filter(item => abilities.includes(item.name)).map(item => [item.name, item.system.definition.costs.anyOf?.[0]
      ?.map(cost => cost.capability).join("+") ?? null]);
    return [multiattacks.map(item => item.system.definition.restores.map(entry => `${entry.resourceId}:${entry.amount}`)), paid];
  };
  // The books' links glued to the next word, or repeated by their own label.
  assertReads(read(["Psionic Lance", "Dread Scythe", "Deathly Ray"]), {reads: [
    {text: "The [[lookup @name lowercase]] makes three [[/item .mPsionicLance000]]attacks.", expected: [[["multiattack-psionic-lance:3"]], []]},
    {text: "The [[lookup @name lowercase]] makes two attacks, using [[/item .mDreadScythe0000]]Dread Scythe or [[/item .mDeathlyRay00000]] "
      + "in any combination.", expected: [[["multiattack:2"]], []]}],
  misses: [{text: "The [[lookup @name lowercase]] makes three [[/item .mPsionicLance000]]strikes."}]});
  assertReads(read(["Bite"], ["Hiss"]), {reads: [
    {text: "The [[lookup @name lowercase]]makes two [[/item .mBite00000000000]] attacks, and it can use Hiss.",
      expected: [[["multiattack-bite:2", "multiattack-hiss:1"]], [["Hiss", "multiattack-hiss"]]]}],
  misses: [{text: "The [[lookup @name lowercase]]makes two [[/item .mBite00000000000]] attacks, and it can use Shriek."}]});
  // A bare "or" before another count of attacks, its second attack named one letter short of its Item.
  assertReads(read(["Slam", "Spikes Launcher"]), {reads: [
    {text: "The beast makes three Slam attacks or three Spike Launcher attacks.", expected: [[["multiattack-slam:3"],
      ["multiattack-spikes-launcher:3"]], []]}],
  misses: [{text: "The beast makes three Slam attacks or three Spike Hurler attacks."}]});
  // A 2014 use in the sentence before the attacks, and a use worded "instead of its bite".
  assertReads(read(["Bite", "Claw", "Tail"], ["Awful Presence", "Gulp"]), {reads: [
    {text: "The beast can use its Awful Presence. It then makes three attacks: one with its bite and two with its claws.",
      expected: [[["multiattack-bite:1", "multiattack-claw:2", "multiattack-awful-presence:1"]], [["Awful Presence", "multiattack-awful-presence"],
        ["Gulp", null]]]},
    {text: "The beast makes three attacks: one with its bite, one with its claws, and one with its tail. It can use its Gulp instead of its bite.",
      expected: [[["multiattack-bite:1", "multiattack-claw:1", "multiattack-tail:1", "multiattack-replace:1"]], [["Awful Presence", null],
        ["Gulp", "multiattack-replace+multiattack-bite"]]]}],
  misses: [{text: "The beast can use its Dread Roar. It then makes three attacks: one with its bite and two with its claws."},
    {text: "The beast makes two attacks: one with its bite and one with its claws. It can use its Gulp instead of its wings."},
    // A use behind a condition, and one use for two attacks, stay by hand.
    {text: "If the beast is in its den, it can use its Awful Presence. It then makes three attacks: one with its bite and two with its claws."},
    {text: "The beast makes three attacks: one with its bite and two with its claws. It can use its Gulp instead of its two claw attacks."}]});
  // A bare "or" within an "and" list is not another alternative.
  assert.deepEqual(multiattackPlans("The beast makes one Bite attack and one Claw or one Tail attack.", ["Bite", "Claw", "Tail"])?.length, 1);
  // "Alternatively, it can use <an attack> twice" is an alternative of two of those attacks; a use of another Action is not.
  assertReads(read(["Claw", "Tail", "Fire Bolt"], ["Howl"]), {reads: [
    {text: "The beast makes three attacks: one with its tail and two with its claws. Alternatively, it can use Fire Bolt twice.",
      expected: [[["multiattack-tail:1", "multiattack-claw:2"], ["multiattack-fire-bolt:2"]], [["Howl", null]]]}],
  misses: [{text: "The beast makes three attacks: one with its tail and two with its claws. Alternatively, it can use Howl twice."}]});
  // "Either with its claws or its glaive" is a count those two share; "only one of which can be a bite", an alternative of
  // only its other attacks and one of them and the bite, each attack paid from one pool alone.
  assertReads(read(["Glaive", "Claws (Beast Form Only)"]), {reads: [
    {text: "The beast makes two attacks, either with its claws or its glaive.", expected: [[["multiattack:2"]], []]}],
  misses: [{text: "The beast makes two attacks, either with its claws or its horns."}]});
  assertReads(read(["Bite", "Claws"]), {reads: [
    {text: "The beast makes two attacks, only one of which can be a bite attack.", expected: [[["multiattack-claws:2"],
      ["multiattack-claws:1", "multiattack-bite:1"]], []]},
    {text: "The beast makes three attacks, only one of which can be a bite attack.", expected: [[["multiattack-claws:3"],
      ["multiattack-claws:2", "multiattack-bite:1"]], []]}],
  misses: [{text: "The beast makes two attacks, only one of which can be a bite or claws attack."}]});
  assert.deepEqual(read(["Bite", "Claws", "Tail"])("The beast makes three attacks, only one of which can be a bite attack."),
    [[["multiattack:3"], ["multiattack:2", "multiattack-bite:1"]], []], "two other attacks share a pool");
  const costs = creature("Beast", [weapon("Bite"), weapon("Claws"), doc("feat", "Multiattack", "multiattack",
    "The beast makes two attacks, only one of which can be a bite attack.", {a: activity("utility")})]).actor.items
    .filter(item => ["Bite", "Claws"].includes(item.name)).map(item => item.system.definition.costs.anyOf.map(option => option[0].capability));
  assert.deepEqual(costs, [["multiattack-bite", "action"], ["multiattack-claws", "action"]]);
  // A roll rule on one of its attacks is noted, its plan still read.
  const boss = creature("Boss", [weapon("Scimitar"), doc("feat", "Multiattack", "multiattack", "The beast makes two attacks with its scimitar. "
    + "Its second attack has Disadvantage.", {a: activity("utility")})]).actor.items.find(item => item.name === "Multiattack");
  assert.deepEqual([boss.system.definition.restores, boss.flags.wildpath.conversion.notes], [[{resourceId: "multiattack-scimitar", amount: 2}],
    ["Multiattack: an attack's Advantage or Disadvantage is applied by hand"]]);
});

test("an enricher's command in capitals is read as dnd5e reads it", () => {
  const read = text => describe(doc("feat", "Charge", "charge", text), {creature: {name: "Beast", itemNames: {}}})
    .replace(/<[^>]+>/g, "").trim() || null;
  assertReads(read, {reads: [{text: "It makes one [[/Item Rend]] attack.", expected: "It makes one Rend attack."},
    {text: "It makes one [[/item Rend]] attack.", expected: "It makes one Rend attack."}],
  misses: [{text: "[[/Item .unknownItemId]]"}]});
});

test("a 2014 teleport carrying its equipment is a teleport of that distance", () => {
  const read = text => actionsOf(convertItem(doc("feat", "Blink", "blink", text, {a: activity("utility", {range: {override: false}})})))[0]
    ?.system.definition.teleport ?? null;
  assertReads(read, {reads: [
    {text: "The fiend magically teleports, along with any equipment it is wearing or carrying, up to 60 feet to an unoccupied space it can see.",
      expected: {distance: 60}},
    {text: "The fiend magically teleports up to 30 feet to an unoccupied space it can see.", expected: {distance: 30}}],
  misses: [{text: "The fiend magically teleports, along with any creature it is grappling, up to 60 feet to an unoccupied space it can see."}]});
});

test("a stat block's spell copy restricted to itself is that 2024 spell on itself alone", () => {
  const vanish = {_id: "phbsplVanish0000", name: "Vanish", type: "spell", img: "icons/svg/item-bag.svg", effects: [{_id: "effvanish0000000",
    name: "Vanish", statuses: ["invisible"], changes: [], duration: {}, transfer: false}], system: {source: SRD, identifier: "vanish", level: 2,
    description: {value: "<p>A creature you touch has the Invisible condition until the spell ends.</p><p><strong>Using a Higher-Level Spell "
      + "Slot.</strong> You can target one additional creature for each spell slot level above 2.</p>"}, properties: ["vocal"],
    duration: {value: "1", units: "hour"}, activities: {a: activity("utility", {range: {units: "touch", override: false},
      target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, effects: [{_id: "effvanish0000000"}]})}}};
  const copy = name => ({_id: "copyvanish000000", name, type: "spell", effects: [], system: {source: LEGACY, level: 2,
    description: {value: "<p>A creature you touch becomes invisible.</p>"}, preparation: {mode: "innate"}, uses: {}}});
  const read = name => {
    const item = creature("Fiend", [copy(name)], {}).actor.items.find(entry => entry.name === name);
    return (item?.system.definition.targeting?.type === "self") ? [item.system.definition.range, item.flags.wildpath.conversion.notes] : null;
  };
  const spells = {phbsplVanish0000: vanish};
  const withSpells = name => {
    const result = convertActor({_id: "cFiend0000000000", name: "Fiend", type: "npc", items: [copy(name)], system: {source: SRD, details: {cr: 2},
      abilities: {}, attributes: {hp: {max: 20}, movement: {walk: "30"}, ac: {calc: "natural", flat: 12}}, traits: {size: "med"}}}, {spells});
    const item = result.actor.items.find(entry => entry.name === name);
    return (item?.system.definition.targeting?.type === "self") ? [item.system.definition.range, item.flags.wildpath.conversion.notes] : null;
  };
  assert.equal(read("Vanish (Self Only)"), null, "no 2024 spell to read it as: the copy as it was");
  assertReads(withSpells, {reads: [{text: "Vanish (Self Only)", expected: [{type: "self"}, []]}], misses: [{text: "Vanish"}]});
});

test("a check written inline and long frees what holds its creature", () => {
  const stuck = text => {
    const shield = doc("feat", "Gluey Shield", "gluey-shield", `<em>Failure:</em> The weapon sticks to the shield, and the target has the `
      + `&amp;Reference[Grappled apply=false] condition while it is stuck (escape DC 11). ${text}`, {
      s: activity("save", {_id: "actsave000000000", activation: {type: "reaction", override: false, condition: ""}, save: {ability: ["str"],
        dc: {formula: "11"}}, damage: {parts: []}, effects: [{_id: "effgrabbed000000"}]}),
      c: passive("check", {_id: "actfree000000000", name: "Free Weapon Check", check: {associated: ["ath"], ability: "", dc: {formula: "11"}}})},
    {}, [{_id: "effgrabbed000000", name: "Stuck", statuses: ["grappled"], changes: [], duration: {}, transfer: false}]);
    const result = creature("Gluer", [shield]);
    return result.notes.some(note => note.includes("Free Weapon Check")) ? null
      : result.actor.items.find(item => item.system.definition?.save)?.system.definition.effects[0].metadata.escapeSkills ?? null;
  };
  assertReads(stuck, {reads: [{text: "The target can take an action to make a [[/check ath dc=11 format=long]], freeing the weapon on a success.",
    expected: ["athletics"]}, {text: "The target can take an action to make a DC 11 Strength (Athletics) check, freeing the weapon.",
    expected: ["athletics"]}],
  misses: [{text: "The weapon can be pried loose with a tool."},
    // Review: one of two skills is either, not the first alone.
    {text: "The target can take an action to make a [[/check ath dc=11]] or [[/check acr dc=11]], freeing the weapon on a success."}]});
});

test("a 2014 aura on each creature of a kind it names (non-undead) leaves that kind out, and a keyed reference is read", () => {
  const visage = text => ({_id: "legacyVisage0000", name: "Ghastly Face", type: "feat", effects: [], system: {source: LEGACY,
    description: {value: `<p>${text}</p>`}, actionType: "save", activation: {type: "action", cost: 1}, range: {value: 60, units: "ft"},
    target: {value: null, type: "", units: ""}, save: {ability: "wis", dc: 13, scaling: "flat"}, damage: {parts: []}, uses: {},
    duration: {value: null, units: ""}}});
  const read = text => {
    const definition = convertItem(visage(text), {licensed: () => true, book: "A 2014 book"}).items[0].system.definition;
    return definition.area ? [definition.area.size.value, definition.targeting.eligible ?? null,
      (definition.effects ?? []).map(effect => effect.conditionId ?? null)] : null;
  };
  const notUndead = {not: {any: [{equals: {path: "actor.system.details.type", value: "undead"}},
    {equals: {path: "actor.system.details.subtype", value: "undead"}}]}};
  assertReads(read, {reads: [
    {text: "Each non-undead creature within 60 ft. of the ghost that can see it must succeed on a DC 13 Wisdom saving throw or be "
      + "&amp;Reference[condition=frightened]{frightened} for 1 minute.", expected: [60, {all: [{equals: {path: "seesSource", value: true}}, notUndead]},
      ["frightened"]]},
    {text: "Each non-undead creature within 60 ft. of the ghost must succeed on a DC 13 Wisdom saving throw or be "
      + "&amp;Reference[frightened] for 1 minute.", expected: [60, notUndead, ["frightened"]]}],
  misses: [{text: "Each non-hostile creature within 60 ft. of the ghost must succeed on a DC 13 Wisdom saving throw or be "
    + "&amp;Reference[frightened] for 1 minute."}, {text: "Each non-undead creature within 60 ft. of the ghost that is flying must succeed on a DC 13 Wisdom saving throw or be "
    + "&amp;Reference[frightened] for 1 minute."}]});
});

test("an item property named like a common trait is that trait, read from its own paragraph", () => {
  const relic = (name, text) => convertItem(doc("equipment", "Old Relic", "old-relic", text, {a: passive("heal", {name,
    range: {units: "self", override: false}, target: {override: false, template: {}, affects: {type: "self"}},
    healing: {number: 1, denomination: 10, types: ["healing"], bonus: ""}})}, {type: {value: "wondrous"}}));
  const read = text => {
    const result = relic("Regeneration", text);
    const rule = result.items.flatMap(item => item.system.ruleElements ?? []).find(entry => entry.id === "regeneration");
    return rule ? [rule.data.event, rule.data.predicate ?? null, result.notes] : null;
  };
  assertReads(read, {reads: [{text: "<strong>Warding.</strong> You resist poison.</p><p><strong>Regeneration.</strong> If you start your "
    + "turn with at least 1 Hit Point, you regain 1d10 Hit Points.", expected: ["turn.started", {not: {equals: {path: "actor.system.resources.health.value",
      value: 0}}}, []]}],
  // No paragraph of its own: as before, passive and noted.
  misses: [{text: "You regain some Hit Points now and then."}]});
  assert.ok(relic("Regeneration", "You regain some Hit Points now and then.").notes.some(note => note.startsWith("\"Regeneration\" is passive")));
  // Review: its other passive property keeps its note.
  const both = convertItem(doc("equipment", "Old Relic", "old-relic", "<strong>Regeneration.</strong> If you start your turn with at least 1 Hit "
    + "Point, you regain 1d10 Hit Points.</p><p><strong>Cold Grip.</strong> A creature you touch takes 1d6 Cold damage.", {
    a: passive("heal", {name: "Regeneration", healing: {number: 1, denomination: 10, types: ["healing"], bonus: ""}}),
    b: passive("damage", {_id: "actgrip000000000", name: "Cold Grip", damage: {parts: [{number: 1, denomination: 6, types: ["cold"], bonus: ""}]}})},
  {type: {value: "wondrous"}}));
  assert.ok(both.items.flatMap(item => item.system.ruleElements ?? []).some(entry => entry.id === "regeneration"));
  assert.deepEqual(both.notes.filter(note => note.includes("is passive")), ["\"Cold Grip\" is passive or triggered: not automated"]);
});

test("a passive hit rider whose only words are its activation's condition: a named form's attack", () => {
  const feature = condition => convertItem({_id: "testMoonForm0001", name: "Moon Form", type: "feat", effects: [], system: {source: SRD,
    description: {value: "<p>The moon's power fills you.</p>"}, activities: {a: passive("damage", {_id: "actmoon000000000", name: "",
      activation: {type: "", condition, override: false}, range: {units: "self", override: false},
      damage: {parts: [{number: 2, denomination: 10, types: ["radiant"], bonus: ""}]}})}}});
  const read = condition => {
    const trigger = actionsOf(feature(condition))[0]?.system.ruleElements.find(rule => rule.type === "Trigger")?.data;
    return trigger ? [trigger.event, trigger.whileStatus ?? null, trigger.once ?? null] : null;
  };
  assertReads(read, {reads: [{text: "Once per turn when you hit a target with a Wild Shape form's attack", expected: ["attack.hit", "wild-shape", "turn"]}],
    misses: [{text: "Once per turn when you hit a target with a Spirit Bolt"}]});
});

// Gap-analysis F3, read-hitoffer: hit offers on a named strike.
test("a passive save whose condition names its own Item's attack is offered on that attack's hits", () => {
  const feature = (condition, type="", text="Sparks gather around your fists.") => convertItem({_id: "testSparkStrike1", name: "Spark Stance",
    type: "feat", effects: [], system: {source: SRD, description: {value: `<p>${text}</p>`}, activities: {
      a: activity("attack", {_id: "actsparkstrike00", name: "Spark Strike", attack: {type: {value: "melee", classification: "unarmed"}}}),
      b: passive("save", {_id: "actsparksave0000", name: "Spark Save", activation: {type, condition, override: false},
        save: {ability: ["str"], dc: {calculation: "wis", formula: ""}}})}}});
  const read = condition => {
    const result = feature(condition);
    const save = actionsOf(result).find(item => item.name.includes("Spark Save"));
    const trigger = save?.system.ruleElements.find(rule => rule.type === "Trigger")?.data;
    const strike = actionsOf(result).find(item => item.name.includes("Spark Strike"));
    return trigger ? [trigger.event, trigger.match.tagsAll, strike.system.definition.tags ?? [], result.notes.filter(note => note.includes("is passive"))] : null;
  };
  const expected = ["attack.hit", ["hit:spark-stance"], ["hit:spark-stance"], []];
  assertReads(read, {reads: [{text: "When you deal Spark Strike damage", expected}, {text: "When you hit with your Spark Strike", expected}],
    misses: [{name: "another feature's strike", text: "When you deal damage to a target with your Psionic Strike"},
      {name: "no attack of that name", text: "When you deal Psionic Strike damage"}, {text: ""}]});
  // Review: one used as an Action is no free offer (widerHit's guard).
  const asAction = actionsOf(feature("When you deal Spark Strike damage", "action")).find(item => item.name.includes("Spark Save"));
  assert.equal(asAction.system.ruleElements.some(rule => rule.type === "Trigger"), false);
  assert.equal(asAction.system.definition.costs.allOf.some(cost => cost.capability === "action"), true);
  // Review: a push on a failed save is the save's alone, not also the strike's unsaved; a damage-type gate is noted.
  const pushed = feature("When you deal Spark Strike damage", "", "When you deal one of these types with it, you can also force the target to make "
    + "a Strength saving throw. On a failed save, you can move the target up to 10 feet toward or away from you.");
  const push = name => actionsOf(pushed).find(item => item.name.includes(name)).system.definition.push ?? null;
  assert.equal(push("Spark Strike"), null);
  assert.deepEqual(push("Spark Save"), {distance: 10, choose: "line"});
  assert.ok(pushed.notes.includes("hit offer: only a hit dealing the damage types its text names is by hand"));
  assert.ok(!feature("When you deal Spark Strike damage").notes.some(note => note.startsWith("hit offer:")));
});

test("a hit offer on a melee weapon hit answers melee weapon hits only", () => {
  const read = text => {
    const action = actionsOf(convertItem(doc("feat", "Jolt", "jolt", text, {a: passive("damage", {damage: {parts: [{number: 1, denomination: 6,
      types: ["lightning"]}]}})})))[0];
    return action?.system.ruleElements.find(rule => rule.type === "Trigger")?.data.match.tagsAll ?? null;
  };
  assertReads(read, {reads: [{text: "When you hit a creature with a melee weapon, it takes an extra 1d6 Lightning damage.", expected: ["weapon", "melee"]},
    {text: "When you hit a creature with a weapon, it takes an extra 1d6 Lightning damage.", expected: ["weapon"]}],
  misses: [{text: "When a creature hits you with a melee weapon, it takes 1d6 Lightning damage."}]});
});

test("a shield bash on a melee weapon hit within 5 feet as part of the Attack action is a once-a-turn offer needing a Shield", () => {
  const feat = text => convertItem({_id: "testShieldShove1", name: "Shield Shover", type: "feat", effects: [], system: {source: SRD,
    description: {value: `<p>You gain these benefits.</p><p>Shield Shove. ${text}</p>`}, activities: {
      a: passive("save", {_id: "actshieldshove00", name: "Shield Shove", save: {ability: ["str"], dc: {calculation: "str", formula: ""}}})}}});
  const read = text => {
    const action = actionsOf(feat(text))[0];
    const trigger = action?.system.ruleElements.find(rule => rule.type === "Trigger")?.data;
    return trigger ? [trigger.match.tagsAll, trigger.once ?? null, trigger.ownTurn ?? null, trigger.triggerPredicate ?? null,
      action.system.definition.requires ?? null, feat(text).notes.filter(note => note.startsWith("hit offer:"))] : null;
  };
  const within5 = {atMost: {path: "toTarget.{self}.distance", value: 5}};
  assertReads(read, {reads: [
    {name: "with a Shield", text: "If you attack a creature within 5 feet of you as part of the Attack action and hit with a Melee weapon, you can "
      + "shove the target with your Shield if it's equipped, forcing a Strength saving throw. If it fails, you either push the target 5 feet from "
      + "you or knock it Prone (your choice). You can use this benefit only once on each of your turns.",
    expected: [["weapon", "melee"], "turn", true, within5, {wearing: {shield: true}}, ["hit offer: pushing the target instead of its condition is by hand"]]},
    {name: "no Shield, any weapon, any distance", text: "If you attack a target as part of the Attack action and hit with a weapon, you can "
      + "force a Strength saving throw.", expected: [["weapon"], null, null, null, null, []]}
  ], misses: [{name: "no Attack action", text: "If you attack a creature with a Melee weapon, you can force a Strength saving throw."}]});
});

const committed = name => srdItem(name).system.definition;
const orNull = read => text => read(text) || null;

test("a Dash that also gives Temporary Hit Points does both (Adrenaline Rush), and Monk's Focus gives nothing more", () => {
  assertReads(orNull(dashesForTemporary), {reads: [{text: "You can take the Dash action as a Bonus Action. When you do so, you gain a number of Temporary "
    + "Hit Points equal to your bonus.", expected: true}],
  misses: [{name: "a Dash alone", text: "You can take the Dash action as a Bonus Action. Alternatively, you gain 3 Temporary Hit Points."}]});
  const rush = committed("adrenaline-rush-phbsptAdrenaline");
  assert.deepEqual([rush.healing[0].healingType, rush.effects.map(effect => [effect.slug, effect.ruleElements[0].data.domains])],
    ["temporary", [["dashing", ["speed.dash"]]]]);
  assert.equal(validateActionDefinition(rush).ok, true);
  assert.equal((committed("monk-s-focus-patient-defense-focus-point-1o2jrdoo4ayu4000").effects ?? []).some(effect => effect.slug === "dashing"), false);
});

test("the save a text puts in the place of one attack is paid as that attack (replacesAttack), not the Item's other uses", () => {
  assertReads(orNull(replacesAnAttack), {reads: [
    {name: "on your turn", text: "When you take the Attack action on your turn, you can replace one of your attacks with a breath.", expected: true},
    {name: "any turn", text: "When you take the Attack action, you can replace one of your attacks with throwing a flask.", expected: true}
  ], misses: [{name: "an attack added", text: "When you take the Attack action, you can make one more attack with a flask."}]});
  for ( const name of ["breath-weapon-cone-phbsptBreathWeap", "breath-weapon-line-egd63k1uu9vae000", "acid-phbagAcid0000000",
    "alchemist-s-fire-phbagAlchemistsF", "holy-water-phbagHolyWater00", "net-phbagNet00000000", "oil-throw-phbagOil00000000"] ) {
    assert.equal(committed(name).replacesAttack, true, name);
    assert.equal(validateActionDefinition(committed(name)).ok, true, name);
  }
  assert.equal(committed("oil-douse-space-14wrsq71y6fv4n00").replacesAttack, undefined, "poured on the ground, it is its own Action");
  const bonus = convertItem(doc("consumable", "Quick Flask", "quick-flask", "When you take the Attack action, you can replace one of your attacks with a throw.",
    {a: activity("save", {activation: {type: "bonus", override: false}, save: {ability: ["dex"], dc: {calculation: "", formula: "12"}}})}));
  assert.equal(actionsOf(bonus)[0].system.definition.replacesAttack, undefined, "one that costs no Action replaces nothing");
});

test("a creature's two Actions of one name at different costs are told apart by the cost", () => {
  const roar = (id, type) => doc("feat", "Roar", id, "It roars.", {a: activity("utility", {activation: {type, override: false}})});
  const names = (...types) => actionsOf(creature("Roarer", types.map((type, index) => roar(`roar-${index}`, type))))
    .map(({name, system: {definition}}) => [name, definition.label, definition.costs.allOf[0].capability]);
  assert.deepEqual(names("bonus", "action"), [["Roar (Bonus Action)", "Roar (Bonus Action)", "bonus-action"], ["Roar", "Roar", "action"]]);
  assert.deepEqual(names("action", "reaction").map(([name]) => name), ["Roar", "Roar (Reaction)"]);
  assert.deepEqual(names("bonus").map(([name]) => name), ["Roar"], "alone, it needs no more");
});
