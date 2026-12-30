import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, convertItem, damageTypeLimit, ownAbilityName, targetTypesOf} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {actionDefinitionToResolverInput} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {forbiddingRule} from "../module/helpers/rule-elements.mjs";
import {raisedMaximum} from "../module/resolvers/action-resolver.mjs";
import {assertReads, SRD, id, spellActivity, valid} from "./fixtures/converter-reads.mjs";
import {packDocuments, packed, srdItem} from "./fixtures/packed.mjs";

// SRD spell and stat-block wording read into rules. Synthetic documents in dnd5e 6.x's shape (mechanics only).
const effect = (_id, name, data={}) => ({_id, name, statuses: [], changes: [], duration: {}, transfer: false, ...data});
const spell = (name, text, activities, effects=[], system={}) => convertItem({_id: id(name), name, type: "spell", img: "icons/svg/book.svg", effects,
  system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), level: 1, school: "enc", properties: ["vocal"],
    activation: {type: "action"}, range: {value: 60, units: "ft"}, duration: {value: 1, units: "minute"}, target: {affects: {type: "creature", count: 1}, template: {}},
    description: {value: `<p>${text}</p>`}, activities, ...system}});
const definitionOf = (result, name) => (name ? result.items.find(item => item.name === name) : result.items[0]).system.definition;
const save = {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}};
const creature = (name, items, system={}) => convertActor({_id: id(name), name, type: "npc", items, system: {source: SRD, details: {cr: 1},
  abilities: {str: {value: 15}}, attributes: {hp: {max: 10}, movement: {walk: "30"}, ac: {calc: "natural", flat: 12}}, traits: {size: "med"}, ...system}});
const type = value => ({equals: {path: "actor.system.details.type", value}});

test("a spell's opening words limit its targets by creature type and size, not a clause about a type", () => {
  assertReads(text => { const read = targetTypesOf(text); return read.length ? read : null; }, {reads: [
    {text: "Choose a Humanoid that you can see within range. The target must save.", expected: [type("humanoid")]},
    {text: "Target a Beast that you can see within range.", expected: [type("beast")]},
    {text: "One Beast you can see within range must succeed", expected: [type("beast")]},
    {text: "A Tiny Beast of your choice that you can see within range must succeed", expected: [type("beast"), {equals: {path: "size", value: "tiny"}}]},
    {text: "Each Humanoid in a 20-foot-radius Sphere centered on a point must succeed", expected: [type("humanoid")]},
    {text: "You attempt to bind a Celestial, an Elemental, a Fey, or a Fiend to your service.",
      expected: [{oneOf: {path: "actor.system.details.type", values: ["celestial", "elemental", "fey", "fiend"]}}]}
  ], misses: [
    {text: "Choose a creature that you can see within range."},
    {text: "A Plant creature automatically fails the save."},
    {text: "A Humanoid killed by this spell rises as a Zombie."},
    {text: "Each creature in a 20-foot-radius Sphere must save. A Construct has Disadvantage on the save."}
  ]});
  const hold = definitionOf(spell("Test Hold", "Choose a Humanoid that you can see within range. The target must succeed on a Wisdom saving throw or have the "
    + "Paralyzed condition for the duration.", {a: spellActivity("act1", "save", {save, effects: [{_id: "eff1"}]})}, [effect("eff1", "Held", {statuses: ["paralyzed"]})]));
  assert.deepEqual(hold.targeting.eligible, {all: [{equals: {path: "seenBySource", value: true}}, type("humanoid")]});
  valid(hold);
});

test("damage only some creature types take is limited to them", () => {
  const some = {oneOf: {path: "actor.system.details.type", values: ["fiend", "undead"]}};
  assertReads(damageTypeLimit, {reads: [
    {text: "must save or take 2d8 Radiant damage if it is a Fiend or an Undead.", expected: some},
    {text: "The target takes 8d10 Psychic damage if it isn't a Fiend, and it has", expected: {not: {oneOf: {path: "actor.system.details.type", values: ["fiend"]}}}}
  ], misses: [{text: "takes 2d8 Radiant damage."}, {text: "takes 2d8 Radiant damage if it is in the area."}]});
  const water = definitionOf(spell("Test Water", "The target must succeed on a Dexterity saving throw or take 2d8 Radiant damage if it is a Fiend or an Undead.",
    {a: spellActivity("act1", "save", {save, damage: {onSave: "none", parts: [{number: 2, denomination: 8, types: ["radiant"]}]}})}));
  assert.deepEqual(water.damage[0].predicate, some);
  valid(water);
});

test("the Resistance cantrip takes a die off its type's damage once a turn, not Resistance to it", () => {
  const text = "Choose a damage type. When the creature takes damage of the chosen type before the spell ends, the creature reduces the total damage "
    + "taken by [[/r 1d4]]. A creature can benefit from this spell only once per turn.";
  const ward = words => definitionOf(spell("Test Ward", words, {a: spellActivity("act1", "utility", {effects: [{_id: "eff1"}, {_id: "eff2"}]})},
    [effect("eff1", "Acid Protection"), effect("eff2", "Fire Protection")]));
  const [, fire] = ward(text).effects;
  assert.deepEqual([fire.ruleElements.length, fire.ruleElements[0].type, fire.ruleElements[0].data.action.rider],
    [1, "Trigger", {reduceDamage: {dice: {type: "dice", number: 1, faces: 4}, types: ["fire"]}}]);
  assert.deepEqual([fire.ruleElements[0].data.policy, fire.ruleElements[0].data.once], ["always", "turn"]);
  assert.equal(ward("The creature has Resistance to that type.").effects[1].ruleElements[0].type, "GrantResistance");
  valid(ward(text));
});

test("Heroism's Temporary Hit Points come at the start of each turn, as many as its caster's modifier at the cast", () => {
  const give = words => definitionOf(spell("Test Bravery", words, {a: spellActivity("act1", "heal", {effects: [{_id: "eff1"}],
    healing: {custom: {enabled: true, formula: "@mod"}, types: ["temphp"]}})}, [effect("eff1", "Bravery", {changes: [{key: "system.traits.ci.value", mode: 2, value: "frightened"}]})]));
  const each = give("The creature gains Temporary Hit Points equal to your spellcasting ability modifier at the start of each of its turns.");
  assert.equal(each.healing?.length ?? 0, 0, "none at the cast");
  assert.deepEqual(each.effects[0].amount, {expression: {type: "spellcasting-modifier"}});
  const trigger = each.effects[0].ruleElements.at(-1);
  assert.deepEqual([trigger.data.event, trigger.data.action.healing[0].healingType], ["turn.started", "temporary"]);
  valid(each);
  const landed = level => actionDefinitionToResolverInput(each, {actorSystem: {abilities: {presence: {value: level}}, spellcasting: {ability: "presence"}}});
  const amount = level => Object.values(landed(level).effects.conditions[0].conditionDefinitions)[0].ruleElements.at(-1).data.action.healing[0].expression;
  assert.deepEqual([amount(16), amount(8)], [{type: "constant", value: 3}, {type: "constant", value: 0}], "the caster's, a constant once it lands");
  assert.equal(give("The creature gains Temporary Hit Points equal to your spellcasting ability modifier.").healing.length, 1);
});

test("an effect written once per slot level is one effect whose number follows the slot", () => {
  const step = (level, value) => effect(`eff${level}`, `Level ${level}: +${value} Max HP`, {changes: [{key: "system.attributes.hp.tempmax", mode: 2, value: String(value)}]});
  const aid = definitionOf(spell("Test Aid", "Each target's Hit Point maximum and current Hit Points increase by 5 for the duration.",
    {a: spellActivity("act1", "heal", {effects: [{_id: "eff2"}, {_id: "eff3"}], healing: {number: null, bonus: "5", types: ["healing"]}})},
    [step(2, 5), step(3, 10)], {level: 2}));
  valid(aid);
  assert.deepEqual(aid.configuration.map(choice => choice.id), ["spell-slot"], "no separate choice of its step");
  assert.deepEqual([aid.effects.length, aid.effects[0].name, aid.effects[0].raisesHealth], [1, "Test Aid", true]);
  const cast = slot => resolveActionConfiguration({definition: aid, choices: {"spell-slot": {resourceId: `spell-slot.${slot}`}},
    actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [{id: `spell-slot.${slot}`, value: 1, max: 1}]}}).configuration.effectiveDefinition;
  const raised = slot => raisedMaximum(cast(slot).effects[0].ruleElements);
  assert.deepEqual([raised(2), raised(3)], [5, 10]);
});

test("a grapple's escape DC is its creature's looked-up skill, a save's own DC when its text names none, else noted", () => {
  const bite = text => ({_id: id("Bite"), name: "Bite", type: "weapon", effects: [effect("eff1", "Grappled", {statuses: ["grappled"]})],
    system: {source: SRD, identifier: "bite", type: {value: "natural"}, damage: {base: {number: 1, denomination: 6, types: ["piercing"]}}, range: {reach: 5},
      description: {value: `<p>${text}</p>`}, activities: {a: spellActivity("act1", "attack", {attack: {ability: "str", type: {value: "melee", classification: "weapon"}},
        damage: {includeBase: true, parts: []}, effects: [{_id: "eff1"}]})}}});
  const toad = creature("Test Toad", [bite("It has the Grappled condition (escape DC [[lookup @skills.ath.passive]]).")]);
  assert.equal(toad.actor.items.find(item => item.name === "Bite").system.definition.effects[0].metadata.escapeDC, 12);
  const unread = creature("Test Toad", [bite("It has the Grappled condition (escape DC as the GM says).")]);
  assert.ok(unread.notes.some(note => note.includes("escape: its DC is by hand")));
  const shove = definitionOf(spell("Test Grapple", "Unarmed Strike Rules", {a: spellActivity("act1", "save", {save, effects: [{_id: "eff1"}]})},
    [effect("eff1", "Grappled", {statuses: ["grappled"]})]));
  assert.equal(shove.effects[0].metadata.escapeDC, "save");
});

test("Fear holds its creature's action to running and is saved against again only out of its caster's sight", () => {
  const text = "Each creature must succeed on a Wisdom saving throw or have the Frightened condition for the duration. A Frightened creature takes the Dash "
    + "action and moves away from you by the safest route on each of its turns unless there is nowhere to move. If the creature ends its turn in a space where "
    + "it doesn't have line of sight to you, the creature makes a Wisdom saving throw. On a successful save, the spell ends on that creature.";
  const {items: [item]} = spell("Test Dread", text, {a: spellActivity("act1", "save", {save, effects: [{_id: "eff1"}]})}, [effect("eff1", "Afraid", {statuses: ["frightened"]})]);
  const {effects} = item.system.definition;
  assert.deepEqual(effects.map(row => [row.conditionId ?? row.slug, row.repeatSave, row.metadata.repeatSave.when.equals.path]),
    [["frightened", "turnEnd", "sourceOutOfSight"], ["fleeing", "turnEnd", "sourceOutOfSight"]]);
  const strike = {id: "action:strike", costs: {allOf: [{capability: "action", amount: 1}]}};
  const barred = (action, conditions) => Boolean(forbiddingRule([effects[1]], action, {conditions}));
  assert.deepEqual([barred(strike, ["frightened"]), barred({...strike, id: "common:dash"}, ["frightened"]), barred(strike, [])], [true, false, false],
    "one Immune to Frightened is free to act");
  valid(item.system.definition);
});

test("a failed save that makes its creature use its Reaction to flee has it flee at once for that Reaction", () => {
  const definition = definitionOf(spell("Test Whispers", "The target makes a Wisdom saving throw. On a failed save, it takes 3d6 Psychic damage and must "
    + "immediately use its Reaction, if available, to move as far away from you as it can.",
  {a: spellActivity("act1", "save", {save, damage: {onSave: "half", parts: [{number: 3, denomination: 6, types: ["psychic"]}]}})}));
  const [spent] = definition.effects;
  assert.deepEqual([spent.saveOutcomePolicy, spent.ruleElements[0].type, spent.ruleElements[0].data, spent.duration.expiry],
    ["failure", "Compel", {move: "away", forced: true, reaction: true}, "targetTurnStart"]);
  valid(definition);
});

test("a bond that shares its creature's damage deals it to its caster and ends with distance or at the caster's 0 Hit Points", () => {
  const definition = definitionOf(spell("Test Bond", "You touch another creature. It gains a +1 bonus to AC. Also, each time it takes damage, you take the same "
    + "amount of damage. The spell ends if you drop to 0 Hit Points or if you and the target become separated by more than 60 feet. "
    + "It also ends if the spell is cast again on either of the connected creatures.",
  {a: spellActivity("act1", "utility", {effects: [{_id: "eff1"}]})}, [effect("eff1", "Bonded", {changes: [{key: "system.attributes.ac.bonus", mode: 2, value: "1"}]})]));
  const [bond] = definition.effects;
  const share = bond.ruleElements.at(-1).data;
  assert.deepEqual([share.event, share.actsFor, share.match, share.action.tags], ["damage.taken", "giver", {notTagsAny: ["shared-damage"]}, ["shared-damage"]]);
  assert.deepEqual(bond.metadata.endsWhen, [{when: "incapacitated", of: "source", status: ["unconscious", "dead"]}, {when: "sourceFar", feet: 60}]);
  assert.equal(bond.replacesEarlier, true, "cast again, the earlier bond ends");
  valid(definition);
});

test("an attack that grapples instead of dealing damage is one or the other, and its crush answers its target's turn", () => {
  const text = "If the target is a Medium or smaller creature, it can give it the Grappled condition (escape DC 13) instead of dealing damage. Until the grapple ends, "
    + "the target has the Restrained condition and takes 10 (2d6 + 3) Bludgeoning damage at the start of each of its turns.";
  const smother = {_id: id("Smother"), name: "Smother", type: "weapon", effects: [effect("eff1", "Grappled", {statuses: ["grappled", "restrained"]})],
    system: {source: SRD, identifier: "smother", type: {value: "natural"}, damage: {base: {number: 2, denomination: 6, types: ["bludgeoning"]}}, range: {reach: 5},
      description: {value: `<p>${text}</p>`}, activities: {
        a: spellActivity("act1", "attack", {attack: {ability: "str", type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}, effects: [{_id: "eff1"}]}),
        b: spellActivity("act2", "damage", {name: "Grappled: Damage", damage: {parts: [{number: 2, denomination: 6, bonus: "@abilities.str.mod", types: ["bludgeoning"]}]}})}}};
  const {actor} = creature("Test Rug", [smother]);
  const actions = actor.items.filter(item => item.type === "action");
  assert.equal(actions.length, 1, "its crush is no Action of its own");
  const {definition} = actions[0].system;
  valid(definition);
  const crush = definition.effects.at(-1);
  assert.deepEqual([crush.ruleElements[0].data.event, crush.amount], ["turn.started", {expression: {type: "ability-modifier", ability: "might"}}]);
  const chosen = option => resolveActionConfiguration({definition, choices: {"effect-choice": option}, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []}})
    .configuration.effectiveDefinition;
  const [hit, held] = [chosen("effect-option-1"), chosen("effect-option-2")];
  assert.deepEqual([hit.damage.length, hit.effects.length, held.damage.length, held.effects.length], [1, 0, 0, definition.effects.length]);
});

test("a Reaction to a hit \"or targeted by\" a named spell answers that spell's damage too, and leaves its creature Unaffected by it", () => {
  const ward = condition => spell("Test Barrier", "You have a +5 bonus to AC, and you take no damage from <em>@UUID[Compendium.x.y.Item.z]{Force Darts}</em>.",
    {a: spellActivity("act1", "utility", {effects: [{_id: "eff1"}]})}, [effect("eff1", "Barrier", {changes: [{key: "system.attributes.ac.bonus", mode: 2, value: "5"}]})],
    {activation: {type: "reaction", condition}}).items[0].system;
  const {definition, ruleElements} = ward("when you are hit by an attack roll or targeted by the Force Darts spell");
  assert.deepEqual(definition.effects[0].ruleElements.at(-1).data, {actions: {tagsAny: ["spell:force-darts"]}});
  const {event, match, rider} = ruleElements.at(-1).data;
  assert.deepEqual([event, match.tagsAll, rider], ["damage.applied", ["spell:force-darts"], {reduceDamage: {all: true, every: true}}]);
  valid(definition);
  assert.ok(!JSON.stringify(ward("when you are hit by an attack roll")).includes("force-darts"));
});

test("an attack's half damage on a miss, and a spell dnd5e leaves unmarked as Concentration", () => {
  const arrow = definitionOf(spell("Test Arrow", "On a hit, the target takes 4d4 Acid damage. On a miss, the arrow splashes the target with acid for half as much of the initial damage only.",
    {a: spellActivity("act1", "attack", {attack: {ability: "", type: {value: "ranged", classification: "spell"}}, damage: {parts: [{number: 4, denomination: 4, types: ["acid"]}]}})}));
  assert.equal(arrow.damage[0].missOutcomePolicy, "half");
  valid(arrow);
  const sealed = identifier => definitionOf(spell("Test Sphere", "An unwilling creature must succeed on a Dexterity saving throw or be enclosed for the duration.",
    {a: spellActivity("act1", "save", {save, effects: [{_id: "eff1"}]})}, [effect("eff1", "Enclosed")], {identifier}));
  assert.deepEqual([sealed("resilient-sphere").effects[0].concentration, sealed("other-sphere").effects[0].concentration], [true, undefined]);
});

test("areas the text puts on the ground lie flat, traps sprung by a step too; what has height keeps it", () => {
  const height = prefix => srdItem(prefix).system.definition.area.height?.value ?? null;
  assert.deepEqual(["grease-", "spike-growth-", "entangle-", "black-tentacles-", "hunting-trap-set-", "poisoned-darts-trigger-1-4-", "falling-net-trigger-1-4-"].map(height),
    [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(["web-phb", "sleet-storm-", "fog-cloud-", "poisoned-needle-trigger-1-4-", "insect-plague-"].map(height), [null, 40, null, null, null]);
});

test("gear that burns is a flame to dip a weapon in while it is lit", () => {
  const dip = prefix => srdItem(prefix).system.definition.effects?.find(effect => effect.ruleElements?.some(rule => rule.type === "GrantLight"))?.metadata?.dip;
  assert.deepEqual(["torch-light-", "candle-phb", "lamp-phb", "lantern-hooded-phb", "lantern-bullseye-phb", "lantern-of-revealing-dmg"].map(dip), Array(6).fill("fire"));
  assert.deepEqual(["gem-of-brightness-first", "flame-blade-evoke-", "starry-wisp-"].map(dip), Array(3).fill(undefined), "light without fuel");
});

test("template Items say what they go on, and dnd5e's effect names use this system's ability names", () => {
  const kinds = prefix => srdItem(prefix).system.definition.configuration.find(choice => choice.optionsFrom?.type === "gear").optionsFrom.kinds;
  assert.deepEqual(["ammunition-1-2-or-3-", "ammunition-of-slaying-", "oil-of-sharpness-apply-oil-to-ammunition-", "ring-of-resistance-dmg", "wand-of-the-war-mage-1-2-or-3-dmg"].map(kinds),
    [["ammunition"], ["ammunition"], ["ammunition"], ["other"], ["other"]]);
  for ( const document of packDocuments("srd-items") ) for ( const choice of document.system.definition?.configuration ?? [] ) {
    if ( choice.optionsFrom?.type === "gear" ) assert.ok(choice.optionsFrom.kinds?.length, `${document.name} offers everything carried`);
  }
  assert.deepEqual(["Hexed Strength", "Infected (Wisdom)", "Potion of Giant Strength", "Ioun Stone of Strength", "Strength of Clouds"].map(ownAbilityName),
    ["Hexed Might", "Infected (Wits)", "Potion of Giant Strength", "Ioun Stone of Strength", "Strength of Clouds"]);
  assert.equal(packed("srd-creatures", "shadow-").items.flatMap(item => item.system.definition?.effects ?? []).some(effect => effect.name === "Draining Swipe (Might)"), true);
});
