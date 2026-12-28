import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {LEGACY_METAMAGIC, NO_LEVELED_SPELL_AFTER, barredUnprepared, castsUnprepared, freeSlotBranch, withCastOptions} from "../module/helpers/cast-options.mjs";
import {recordFreeOption, recordQuickened} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {refusalMessage} from "../module/helpers/refusal-messages.mjs";
import {requiresContext} from "../module/helpers/combat.mjs";
import {discoverActionConfigurationChoices, resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";
import {actionDefinitionActivationCost, actionDefinitionFromAction, startsConcentration} from "../module/helpers/action-definitions.mjs";
import {createActionBarViewModel} from "../module/helpers/ui-view-models.mjs";
import {commitPaymentPlan, economyResourcesFromActorResources} from "../module/helpers/action-economy.mjs";
import {concentrationFreeCast, convertItem, metamagicWhileActive, paidCastOption, unpreparedRituals} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";

// Gap-analysis framework 4 (wave G1): cast options as data. Metamagic, a homebrew option, Dragon Companion's cast without
// Concentration and every creature's Ritual cast, all through flags.wildpath.castOption (cast-options.mts).
const pack = prefix => srdItem(`${prefix}-`);
const spell = prefix => pack(prefix).system.definition;
const caster = (items, pools=[]) => ({uuid: "Actor.caster", flags: {}, items,
  system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}}, pools: [...pools, ...[1, 2, 3, 4, 5].map(level =>
    ({id: `spell-slot.${level}`, value: 2, max: 2}))]}});
const choice = (definition, id) => definition.configuration.find(entry => entry.id === id);
const withCombat = (run) => {
  const previous = globalThis.game;
  globalThis.game = {combat: {started: true, id: "c", round: 1, turn: 0}};
  try { return run(); } finally { globalThis.game = previous; }
};

test("Cast options: a Metamagic feature's castOption and its old metamagic id offer the same options", () => {
  const quickened = pack("quickened-spell");
  assert.deepEqual(quickened.flags.wildpath.castOption, LEGACY_METAMAGIC.quickened, "the converter writes the option's data");
  const legacy = structuredClone(quickened);
  delete legacy.flags.wildpath.castOption;
  const read = item => choice(withCastOptions(spell("fireball"), caster([item], [{id: "font-of-magic", value: 5, max: 5}])), "metamagic");
  assert.deepEqual(read(legacy), read(quickened));
  assert.deepEqual(read(quickened).options.map(option => option.id), ["none", "quickened"]);
  const edited = structuredClone(quickened);
  edited.flags.wildpath.castOption.cost.amount = 6;
  assert.equal(read(edited), undefined, "its data, not its id, decides: 6 points are more than it has");
  assert.equal(read({...quickened, system: {active: false}}), undefined, "an inactive option is not known");
});

test("Cast options: Sculpt Spells is on every Evocation spell with a save, asking for no choice", () => {
  const sculpt = pack("sculpt-spells");
  const fireball = withCastOptions(spell("fireball"), caster([sculpt]));
  assert.deepEqual(fireball.save.spared, {type: "add", terms: [{type: "constant", value: 1}, {type: "context", path: "castLevel"}]});
  assert.equal(choice(fireball, "cast-option"), undefined);
  const [explosion] = withCastOptions(spell("delayed-blast-fireball-create-bead"), caster([sculpt])).area.persistence.triggers;
  assert.deepEqual(explosion.action.save.spared, fireball.save.spared, "the save its lasting area asks for later");
  assert.equal(withCastOptions(spell("hold-person"), caster([sculpt])).save.spared, undefined, "an Enchantment spell");
  assert.equal(withCastOptions(spell("fire-bolt"), caster([sculpt])).save, undefined, "an attack is given no save");
});

test("Cast options: a homebrew quicken limited to one school and paid from its feature's own uses", () => {
  const embodiment = {id: "law", type: "feature", name: "Embodiment", system: {active: true}, flags: {wildpath: {castOption: {value: "law",
    name: "Embodiment", cost: {capability: "law-uses", amount: 1}, when: {tagsAll: ["school:enchantment"]},
    effects: [{type: "replace-cost", from: "action", to: "bonus-action"}]}}}};
  const actor = caster([embodiment], [{id: "law-uses", value: 2, max: 2}]);
  const hold = withCastOptions(spell("hold-person"), actor);
  const offered = choice(hold, "cast-option");
  assert.deepEqual([offered.label, offered.options.map(option => option.id)], ["WILDPATH.CASTOPTION.Choice", ["none", "law"]]);
  assert.deepEqual([offered.options[1].label, offered.options[1].labelData], ["WILDPATH.CASTOPTION.CostOne", {name: "Embodiment", cost: 1}]);
  const resolved = resolveActionConfiguration({definition: hold, actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.2"}, "cast-option": "law"}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const costs = JSON.stringify(resolved.configuration.effectiveDefinition.costs);
  assert.ok(costs.includes("bonus-action") && costs.includes("law-uses") && !costs.includes("\"action\""), costs);
  assert.equal(choice(withCastOptions(spell("fireball"), actor), "cast-option"), undefined, "an evocation spell: not offered");
  assert.equal(choice(withCastOptions(spell("hold-person"), caster([embodiment], [{id: "law-uses", value: 0, max: 2}])), "cast-option"),
    undefined, "no uses left");
});

test("Cast options: Dragon Companion casts Summon Dragon without Concentration for 1 minute, its option only on that spell", () => {
  const companion = pack("dragon-companion");
  const actor = caster([companion]);
  const summon = withCastOptions(spell("summon-dragon"), actor);
  const offered = choice(summon, "cast-option");
  assert.deepEqual(offered.options.map(option => [option.id, option.label, option.labelData]),
    [["none", "WILDPATH.CASTOPTION.None", undefined], [companion._id, "WILDPATH.CASTOPTION.NoConcentration", {name: "Dragon Companion"}]],
    "an option naming no value is its Item's id");
  const configure = value => resolveActionConfiguration({definition: summon, actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.5"}, "summoner-gains": "fire", "cast-option": value}});
  const free = configure(companion._id);
  assert.equal(free.ok, true, JSON.stringify(free.errors));
  const definition = free.configuration.effectiveDefinition;
  assert.equal(startsConcentration(definition), false, "no Concentration: its summon and Shared Resistance");
  assert.deepEqual([definition.summon.rounds, definition.effects[0].duration], [10, {value: 1, units: "minutes"}]);
  assert.equal(startsConcentration(configure("none").configuration.effectiveDefinition), true, "None keeps its Concentration");
  assert.equal(choice(withCastOptions(spell("fireball"), actor), "cast-option"), undefined, "another spell: not offered");
});

test("Cast options: a Ritual spell may be cast without a slot at its own level, outside combat only", () => {
  const actor = caster([]);
  const detect = withCastOptions(spell("detect-magic"), actor);
  const slot = choice(detect, "spell-slot");
  assert.deepEqual([slot.cost.anyOf.at(-1), slot.metadata.freeCastLevel], [[], 1]);
  const free = discoverActionConfigurationChoices({definition: detect, actorSystem: actor.system}).requests
    .find(entry => entry.id === "spell-slot").options.find(option => !option.resources.length);
  const resolved = resolveActionConfiguration({definition: detect, actorSystem: actor.system, choices: {"spell-slot": free.id}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.configuration.castingLevel, 1, "not at a higher level");
  assert.deepEqual(resolved.configuration.selectedPaymentPlan.resources.map(entry => entry.resourceId), ["economy.action"], "no slot");
  const fought = withCombat(() => choice(withCastOptions(spell("detect-magic"), actor), "spell-slot"));
  assert.equal(fought.cost.anyOf.some(branch => !branch.length), false, "in combat: its 10 minutes can't pass");
  assert.equal(choice(withCastOptions(spell("fireball"), actor), "spell-slot").cost.anyOf.some(branch => !branch.length), false,
    "no Ritual tag: a slot");
});

test("Cast options: Ritual Adept casts an unprepared Ritual, outside combat and never with a slot", () => {
  const adept = {...pack("ritual-adept"), id: "adept"};
  const held = (prefix, more={}, items=[adept]) => {
    const found = pack(prefix);
    const item = {...found, id: prefix, system: {...found.system, prepared: false, ...more, getActivationCost: () => found.system.definition.costs}};
    item.actor = caster([item, ...items]);
    return item;
  };
  const branches = item => choice(actionDefinitionFromAction(item).definition, "spell-slot").cost.anyOf;
  const onBar = item => actionBarContext({actor: item.actor}).groups.flatMap(group => group.actions).find(action => action.id === item.id);
  const identify = held("identify");
  assert.deepEqual([castsUnprepared(identify), barredUnprepared(identify), branches(identify)], [true, false, [[]]]);
  assert.deepEqual(onBar(identify).slots.map(slot => [slot.name, slot.level]), [["WILDPATH.PROMPT.Ritual", 1]], "the Ritual alone");
  withCombat(() => assert.deepEqual([barredUnprepared(identify), onBar(identify)], [true, undefined], "in combat"));
  for ( const [item, why] of [[held("identify", {}, []), "without the feature"], [held("fireball"), "no Ritual"],
    [held("identify", {}, [{...adept, system: {...adept.system, active: false}}]), "the feature inactive"]] ) {
    assert.deepEqual([barredUnprepared(item), onBar(item)], [true, undefined], why);
  }
  const prepared = held("identify", {prepared: true});
  assert.deepEqual([castsUnprepared(prepared), branches(prepared)], [false, branches(held("identify", {prepared: true}, []))],
    "a prepared one keeps its slots");
  assert.ok(branches(prepared).length > 1);
  assert.equal(choice(actionDefinitionFromAction(prepared).definition, "cast-option"), undefined, "nothing to choose");
});

test("unpreparedRituals reads casting unprepared Rituals from the spellbook, and nothing else", () => {
  const expected = {unprepared: true, when: {all: [{tagsAll: ["ritual"]}, {equals: {path: "inCombat", value: false}}]}};
  assertReads(unpreparedRituals, {reads: [
    {name: "Ritual Adept (SRD)", text: "You can cast any spell as a @UUID[Compendium.x.y#z]{Ritual} if that spell has the Ritual tag and the spell is"
      + " in your spellbook. You needn't have the spell prepared, but you must read from the book.", expected},
    {name: "2014 wording", text: "You can cast a wizard spell as a ritual if that spell has the ritual tag and you have the spell in your spellbook."
      + " You don't need to have the spell prepared.", expected}
  ], misses: [
    {name: "prepared ones only", text: "You can cast any spell you know as a ritual if that spell has the ritual tag and you have the spell prepared."},
    {name: "the tag alone", text: "This spell has the Ritual tag and the spell is in your spellbook."}
  ]});
});

test("concentrationFreeCast reads a cast without Concentration for a set duration, and nothing else", () => {
  assertReads(concentrationFreeCast, {reads: [
    {name: "Dragon Companion (SRD)", text: "Whenever you start casting the spell, you can modify it so that it doesn't require Concentration. If you do"
      + " so, the spell's duration becomes 1 minute for that casting.", expected: {value: 1, units: "minutes"}},
    {name: "our own wording", text: "You may cast it so that it doesn’t require Concentration. If you do so, its duration becomes 10 rounds.",
      expected: {value: 10, units: "rounds"}}
  ], misses: [
    {name: "Concentration kept", text: "The spell requires Concentration, and its duration becomes 1 minute."},
    {name: "no duration named", text: "You can cast it so that it doesn't require Concentration."}
  ]});
});

test("the converter: a Ritual spell is tagged ritual; a feature's no-Concentration cast is its castOption", () => {
  const document = (name, type, system, text) => ({_id: `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type,
    img: "icons/svg/book.svg", effects: [], system: {source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: name.toLowerCase()
      .replace(/\W+/g, "-"), description: {value: text}, activities: {}, ...system}});
  const ritual = properties => convertItem(document("Quiet Ward", "spell", {level: 1, school: "abj", properties, preparation: {mode: "prepared"},
    activation: {type: "action", condition: ""}, duration: {value: "1", units: "hour"}, range: {units: "self"}, target: {affects: {}, template: {}}},
  "<p>A ward hums around you.</p>")).items[0].system.definition.tags;
  assert.ok(ritual(["vocal", "ritual"]).includes("ritual"));
  assert.equal(ritual(["vocal"]).includes("ritual"), false);
  const feature = text => convertItem(document("Bound Drake", "feat", {type: {value: "feat"}}, text)).items[0].flags.wildpath.castOption;
  const link = "@UUID[Compendium.dnd5e.spells24.Item.phbsplSummonDrag]{Summon Dragon}";
  assert.deepEqual(feature(`<p>You know ${link}. You can modify it so that it doesn't require Concentration. If you do so, the spell's`
    + " duration becomes 1 minute.</p>"), {name: "Bound Drake", label: "WILDPATH.CASTOPTION.NoConcentration",
    when: {tagsAny: ["spell:summon-dragon"]}, effects: [{type: "set-duration", duration: {value: 1, units: "minutes"}, concentration: false}]});
  assert.equal(feature(`<p>You know ${link}. It requires Concentration.</p>`), undefined, "no cast option");
});

test("Cast options: two options naming no value are both offered, one two Items give with the same data once", () => {
  const companion = pack("dragon-companion");
  const widen = {id: "widen", type: "feature", name: "Widen", system: {active: true}, flags: {wildpath: {castOption: {name: "Widen",
    effects: [{type: "scale-range", factor: 2}]}}}};
  const offered = actor => choice(withCastOptions(spell("summon-dragon"), caster(actor)), "cast-option").options.map(option => option.id);
  assert.deepEqual(offered([companion, widen]), ["none", companion._id, "widen"]);
  assert.deepEqual(offered([companion, widen, {...widen, id: "widen-2"}]), ["none", companion._id, "widen"], "the same option twice: once");
});

test("Cast options: a slot option with a cost pays it instead of a slot, never free; one with effects and no cost is refused; a free branch is added once", () => {
  const psionic = {id: "psi", type: "feature", name: "Psi", system: {active: true}, flags: {wildpath: {castOption: {slot: true,
    cost: {capability: "psi", amount: 1}}}}};
  const slot = actor => choice(withCastOptions(spell("fireball"), actor), "spell-slot");
  const paid = slot(caster([psionic], [{id: "psi", value: 4, max: 4}]));
  assert.equal(paid.cost.anyOf.some(branch => !branch.length), false, "no free branch");
  assert.deepEqual([paid.cost.anyOf.at(-1), paid.levelByResourceId.psi], [[{capability: "psi", amount: 1}], 3]);
  const effectsOnly = {id: "fx", type: "feature", name: "Fx", system: {active: true}, flags: {wildpath: {castOption: {slot: true,
    effects: [{type: "remove-components"}]}}}};
  assert.equal(slot(caster([effectsOnly])).cost.anyOf.some(branch => !branch.length), false, "effects with no cost: not offered");
  const free = {id: "free", type: "feature", name: "Free", system: {active: true}, flags: {wildpath: {castOption: {slot: true}}}};
  assert.equal(slot(caster([free])).cost.anyOf.filter(branch => !branch.length).length, 1, "a cost-free slot option still is");
  // Spell Mastery's free branch on a Ritual spell that already has one (withSpellChoices shares this).
  const ritual = choice(withCastOptions(spell("detect-magic"), caster([])), "spell-slot");
  assert.equal(freeSlotBranch(ritual, 1), ritual);
  assert.equal(freeSlotBranch(ritual, 1).cost.anyOf.filter(branch => !branch.length).length, 1);
});

test("Cast options: castLevel is the level a granted cast is bound to; a default label says its cost, not its count", () => {
  const big = {id: "big", type: "feature", name: "Big", system: {active: true}, flags: {wildpath: {castOption: {name: "Big",
    cost: {capability: "points", amount: 2}, when: {atLeast: {path: "castLevel", value: 4}},
    effects: [{type: "empower-damage", count: {type: "constant", value: 1}}]}}}};
  const actor = caster([big], [{id: "points", value: 5, max: 5}]);
  const fireball = spell("fireball");
  assert.equal(choice(withCastOptions(fireball, actor), "cast-option"), undefined, "a level 3 spell");
  const bound = choice(withCastOptions({...fireball, metadata: {...fireball.metadata, castLevel: 4}}, actor), "cast-option");
  assert.deepEqual([bound.options[1].label, bound.options[1].labelData], ["WILDPATH.CASTOPTION.Cost", {name: "Big", cost: 2, count: 1}]);
});

test("Cast options: set-duration gives a form its duration too", () => {
  const hold = {id: "hold", type: "feature", name: "Hold", system: {active: true}, flags: {wildpath: {castOption: {value: "hold", name: "Hold",
    effects: [{type: "set-duration", duration: {value: 1, units: "minutes"}, concentration: false}]}}}};
  const actor = caster([hold]);
  const polymorph = withCastOptions(spell("polymorph"), actor);
  const form = choice(polymorph, "form").options[0].id;
  const resolved = resolveActionConfiguration({definition: polymorph, actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.4"}, "cast-option": "hold", form}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const {transform} = resolved.configuration.effectiveDefinition;
  assert.deepEqual([transform.duration, transform.concentration], [{value: 1, units: "minutes"}, false]);
});

test("Cast options: a Metamagic option's tags are data; Quickened's bars a level 1+ spell after it", async () => {
  const font = [{id: "font-of-magic", value: 5, max: 5}];
  const actor = caster([pack("quickened-spell"), pack("transmuted-spell")], font);
  const fireball = withCastOptions(spell("fireball"), actor);
  const tags = value => resolveActionConfiguration({definition: fireball, actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.3"}, metamagic: value}}).configuration.effectiveDefinition.tags;
  assert.deepEqual(tags("quickened").slice(-3), ["metamagic", "metamagic:quickened", NO_LEVELED_SPELL_AFTER]);
  assert.deepEqual(tags("transmuted-cold").slice(-2), ["metamagic", "metamagic:transmuted"]);
  assert.equal(tags("none").includes("metamagic"), false);
  const game = {combat: {id: "c", started: true, round: 1, turn: 0}};
  const creature = () => {
    const sorcerer = {flags: {wildpath: {}}, system: {}};
    sorcerer.setFlag = async (scope, key, value) => { sorcerer.flags[scope][key] = value; };
    return sorcerer;
  };
  const cast = async definitionTags => {
    const sorcerer = creature();
    await recordQuickened({options: {actor: sorcerer}, state: {configuration: {effectiveDefinition: {tags: definitionTags}}}}, {game});
    return requiresContext(sorcerer, {game}).quickenedThisTurn;
  };
  assert.deepEqual([await cast(tags("quickened")), await cast(tags("transmuted-cold"))], [true, false]);
  assert.equal(await cast(["spell", NO_LEVELED_SPELL_AFTER]), true, "the tag, not the option's id, bars");
});

test("castOption is a reserved flag: a spell choice may not mark spells with it (each marked spell would offer an empty option)", async () => {
  const {spellChoiceProblem} = await import("../module/helpers/spellcasting.mjs");
  assert.match(spellChoiceProblem({name: "Homebrew", flags: {wildpath: {spellChoice: {flag: "castOption", levels: [1]}}}}) ?? "", /may not mark "castOption"/u);
});

// Leftover cast-option-slot-pool: a slot option paid from a pool scaled by the spell's level (Psionic Sorcery), a slot option
// with effects (Tome of the Stilled Tongue) and an option on an Action that is no spell (Amulet of the Devout).
const psionicSorcery = {id: "psi-sorcery", type: "feature", name: "Psionic Sorcery", system: {active: true}, flags: {wildpath: {castOption: {
  name: "Psionic Sorcery", slot: true, cost: {capability: "font-of-magic", amount: {type: "context", path: "castLevel"}},
  when: {equals: {path: "grantedBy.step", value: "Psionic Spells"}}, effects: [{type: "remove-components"}]}}}};
// As the level-up grants a subclass's spells: stamped with its class's id, listed by a grant step of the subclass.
const fireballSource = "Compendium.wildpath.srd-items.Item.fireball";
const psionicSpells = {id: "mind-subclass", type: "subclass", name: "Mind Sorcery", system: {active: true, advancement: [
  {level: 3, type: "grant", title: "Mind Tricks", items: ["Compendium.wildpath.srd-items.Item.other"]},
  {level: 5, type: "grant", title: "Psionic Spells", items: [fireballSource]}]}};
const grantedFireball = {id: "fireball-item", type: "action", _stats: {compendiumSource: fireballSource}, flags: {wildpath: {grantedBy: "sorcerer-class"}}};

test("Cast options: Psionic Sorcery casts a level 3 spell its Psionic Spells gave for 3 Sorcery Points and no slot", () => {
  const actor = caster([psionicSorcery, psionicSpells], [{id: "font-of-magic", value: 5, max: 5}]);
  const fireball = withCastOptions(spell("fireball"), actor, grantedFireball);
  const slot = choice(fireball, "spell-slot");
  assert.deepEqual([slot.cost.anyOf.at(-1), slot.levelByResourceId["font-of-magic"]], [[{capability: "font-of-magic", amount: 3}], 3]);
  const before = JSON.stringify(actor.system);
  const offered = discoverActionConfigurationChoices({definition: fireball, actorSystem: actor.system}).requests
    .find(entry => entry.id === "spell-slot").options.find(option => option.resources.some(entry => entry.resourceId === "font-of-magic"));
  assert.ok(offered, "the points are offered beside the slots");
  const resolved = resolveActionConfiguration({definition: fireball, actorSystem: actor.system, choices: {"spell-slot": offered.id}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.configuration.castingLevel, 3);
  const plan = resolved.configuration.selectedPaymentPlan;
  assert.deepEqual(plan.resources.filter(entry => entry.resourceId !== "economy.action").map(entry => [entry.resourceId, entry.amount]),
    [["font-of-magic", 3]], "3 points, no slot");
  assert.ok(resolved.configuration.effectiveDefinition.tags.includes("component:none"), "no Verbal, Somatic or plain Material component");
  assert.equal(JSON.stringify(actor.system), before, "discovery and configuration spend nothing");
  // Committed through the normal payment path: the points go, the slots stay.
  const committed = commitPaymentPlan(economyResourcesFromActorResources(actor.system), plan);
  assert.equal(committed.ok, true);
  const current = id => committed.resources.find(entry => entry.id === id).current;
  assert.deepEqual([current("font-of-magic"), current("spell-slot.3")], [2, 2]);
  // A slot keeps its components.
  const bySlot = resolveActionConfiguration({definition: fireball, actorSystem: actor.system, choices: {"spell-slot": {resourceId: "spell-slot.3"}}});
  assert.ok(bySlot.configuration.effectiveDefinition.tags.includes("component:verbal"));
});

test("Cast options: Psionic Sorcery is refused when short of points, and on a spell its Psionic Spells did not give", () => {
  const short = caster([psionicSorcery, psionicSpells], [{id: "font-of-magic", value: 2, max: 5}]);
  const fireball = withCastOptions(spell("fireball"), short, grantedFireball);
  assert.equal(choice(fireball, "spell-slot").cost.anyOf.some(branch => branch.some(cost => cost.capability === "font-of-magic")), false);
  const refused = resolveActionConfiguration({definition: fireball, actorSystem: short.system, choices: {"spell-slot": {resourceId: "font-of-magic"}}});
  assert.equal(refused.ok, false, "2 points do not pay a level 3 spell");
  const rich = caster([psionicSorcery, psionicSpells], [{id: "font-of-magic", value: 5, max: 5}]);
  assert.equal(JSON.stringify(choice(withCastOptions(spell("fireball"), rich, {id: "own", flags: {wildpath: {}}}), "spell-slot")).includes("font-of-magic"),
    false, "a spell it prepared itself");
  const otherStep = {...grantedFireball, _stats: {compendiumSource: "Compendium.wildpath.srd-items.Item.other"}};
  assert.equal(JSON.stringify(choice(withCastOptions(spell("fireball"), rich, otherStep), "spell-slot")).includes("font-of-magic"),
    false, "a spell another step of the subclass gave");
});

test("Cast options: Tome of the Stilled Tongue's use casts as a Bonus Action without a slot, Verbal or Somatic component", () => {
  const tome = {id: "tome", type: "feature", name: "Tome", system: {active: true}, flags: {wildpath: {castOption: {name: "Tome", slot: true,
    cost: {capability: "tome-uses", amount: 1}, effects: [{type: "replace-cost", from: "action", to: "bonus-action"},
      {type: "remove-components", components: ["verbal", "somatic"]}]}}}};
  const actor = caster([tome], [{id: "tome-uses", value: 1, max: 1}]);
  const fireball = withCastOptions(spell("fireball"), actor);
  const configure = choices => resolveActionConfiguration({definition: fireball, actorSystem: actor.system, choices}).configuration.effectiveDefinition;
  const used = configure({"spell-slot": {resourceId: "tome-uses"}});
  const costs = JSON.stringify(used.costs);
  assert.ok(costs.includes("bonus-action") && costs.includes("tome-uses") && !costs.includes("\"action\"") && !costs.includes("\"spell-slot."), costs);
  assert.deepEqual(used.tags.filter(tag => tag.startsWith("component:")), ["component:material"]);
  const slotted = configure({"spell-slot": {resourceId: "spell-slot.3"}});
  assert.ok(JSON.stringify(slotted.costs).includes("\"action\"") && slotted.tags.includes("component:verbal"), "a slot: its own cost and components");
  assert.equal(JSON.stringify(choice(withCastOptions(spell("fireball"), caster([tome], [{id: "tome-uses", value: 0, max: 1}])), "spell-slot"))
    .includes("tome-uses"), false, "used today");
  // Its Bonus Action keeps the spell usable on the bar once the Action is spent, as Quickened's option does.
  const bar = (uses) => {
    const owner = caster([tome], [{id: "tome-uses", value: uses, max: 1}]);
    owner.system.resources.action.value = 0;
    const definition = withCastOptions(spell("fireball"), owner);
    const item = {id: "fireball", type: "action", name: "Fireball", definition, system: {getActionDefinition: () => ({definition}),
      getActivationCost: () => actionDefinitionActivationCost(definition)}};
    return createActionBarViewModel({actor: owner, actions: [item]}).actions.find(entry => entry.id === "fireball").enabled;
  };
  assert.deepEqual([bar(1), bar(0)], [true, false], "a Tome use left pays it with the Bonus Action; none left, it is greyed");
});

test("Cast options: Amulet of the Devout pays a Channel Divinity Action with its own use, only while equipped and attuned", () => {
  const turn = {id: "action:turn-undead", label: "Turn Undead", tags: ["magical"], targeting: {type: "self"},
    costs: {allOf: [{capability: "action", amount: 1}, {capability: "channel-divinity-paladin", amount: 1}]}};
  const gear = (system = {}) => ({id: "amulet", type: "gear", name: "Amulet", system: {active: true, attunement: "attuned", ...system}, flags: {wildpath: {}}});
  const feature = {id: "amulet-feature", type: "feature", name: "Amulet", system: {active: true}, flags: {wildpath: {grantedBy: "amulet", castOption: {
    name: "Amulet", anyAction: true, choice: {id: "pay-with", label: "WILDPATH.CASTOPTION.PayChoice", none: "WILDPATH.CASTOPTION.UsualCost"},
    effects: [{type: "replace-cost", from: ["channel-divinity-cleric", "channel-divinity-paladin"], to: "amulet-uses"}]}}}};
  const pools = (amulet = 1) => [{id: "amulet-uses", value: amulet, max: 1}, {id: "channel-divinity-paladin", value: 2, max: 2}];
  const actor = caster([gear(), feature], pools());
  const configured = withCastOptions(turn, actor);
  const offered = choice(configured, "pay-with");
  assert.deepEqual([offered.label, offered.options.map(option => option.id)], ["WILDPATH.CASTOPTION.PayChoice", ["none", "amulet-feature"]]);
  const resolved = resolveActionConfiguration({definition: configured, actorSystem: actor.system, choices: {"pay-with": "amulet-feature"}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const costs = JSON.stringify(resolved.configuration.effectiveDefinition.costs);
  assert.ok(costs.includes("amulet-uses") && !costs.includes("channel-divinity"), costs);
  assert.equal(withCastOptions(turn, caster([gear(), feature], pools(0))), turn, "its use spent");
  assert.equal(withCastOptions(turn, caster([gear({active: false}), feature], pools())), turn, "not equipped");
  assert.equal(withCastOptions(turn, caster([gear({attunement: "required"}), feature], pools())), turn, "not attuned");
  const dash = {...turn, costs: {allOf: [{capability: "action", amount: 1}]}};
  assert.equal(withCastOptions(dash, actor), dash, "an Action with no Channel Divinity cost: unchanged");
  // An option without anyAction stays on spells.
  const plain = withCastOptions(turn, caster([pack("quickened-spell")], [{id: "font-of-magic", value: 5, max: 5}]));
  assert.equal(plain, turn);
});

test("paidCastOption reads a cast paid from a pool, an item's slotless cast and a feature use paid by an item", () => {
  const psionic = {name: "Mind Casting", slot: true, cost: {capability: "font-of-magic", amount: {type: "context", path: "castLevel"}},
    when: {equals: {path: "grantedBy.step", value: "Mind Spells"}}};
  assertReads(text => paidCastOption(text, {name: "Mind Casting", pool: "mind-casting"}), {reads: [
    {name: "a pool cast, every component", text: "Whenever you cast a level 1+ spell from your Mind Spells feature, you can cast it by expending a spell"
      + " slot as normal or by expending a number of Sorcery Points equal to the spell's level. Cast that way, it requires no Verbal or Somatic"
      + " components, and it requires no Material components unless the spell consumes them.",
    expected: {...psionic, effects: [{type: "remove-components"}]}},
    {name: "the older lower-case wording", text: "When you cast any spell of 1st level or higher from your Mind Spells feature, you can cast it by"
      + " expending a spell slot as normal or by spending a number of sorcery points equal to the spell's level.",
    expected: {...psionic, effects: []}}
  ], misses: [
    {name: "no feature named", text: "You can cast it by expending a spell slot as normal or by spending a number of sorcery points equal to the spell's level."},
    {name: "a pool it does not know", text: "When you cast a spell from your Mind Spells feature, you can cast it by expending a spell slot as normal"
      + " or by spending a number of focus beads equal to the spell's level."},
    {name: "a slot only", text: "When you cast a spell from your Mind Spells feature, you expend a spell slot as normal."}
  ]});
  const byHand = "cast option: only a spell written in it is by hand";
  assertReads(text => paidCastOption(text, {name: "Quiet Book", pool: "quiet-book"}), {reads: [
    {name: "a Bonus Action without V or S", text: "While holding the book, you can take a Bonus Action to cast one spell written in this book without"
      + " expending a spell slot or using any Verbal or Somatic components. This can't be done again until the next dawn.",
    expected: {name: "Quiet Book", slot: true, cost: {capability: "quiet-book", amount: 1}, effects: [{type: "replace-cost", from: "action",
      to: "bonus-action"}, {type: "remove-components", components: ["verbal", "somatic"]}], byHand}},
    {name: "the older Action wording", text: "As an action, you can cast a spell written in the book without expending a spell slot.",
      expected: {name: "Quiet Book", slot: true, cost: {capability: "quiet-book", amount: 1}, effects: [], byHand}}
  ], misses: [
    {name: "a spell slot spent", text: "You can cast a spell written in this book by expending a spell slot."},
    {name: "a scroll's text", text: "You can read the scroll to cast its spell without material components."}
  ]});
  assertReads(text => paidCastOption(text, {name: "Holy Token", pool: "holy-token"}), {reads: [
    {name: "a feature's use", text: "While you wear this token, you can use your Channel Divinity feature without expending one of the feature's uses."
      + " Once used, it can't be used again until the next dawn.",
    expected: {name: "Holy Token", anyAction: true, choice: {id: "pay-with", label: "WILDPATH.CASTOPTION.PayChoice", none: "WILDPATH.CASTOPTION.UsualCost"},
      effects: [{type: "replace-cost", from: ["channel-divinity-cleric", "channel-divinity-paladin"], to: "holy-token"}]}},
    {name: "a feature of one class", text: "You can use your Second Wind without expending one of its uses.",
      expected: {name: "Holy Token", anyAction: true, choice: {id: "pay-with", label: "WILDPATH.CASTOPTION.PayChoice", none: "WILDPATH.CASTOPTION.UsualCost"},
        effects: [{type: "replace-cost", from: "second-wind", to: "holy-token"}]}}
  ], misses: [
    {name: "its uses spent", text: "You can use your Channel Divinity feature, expending one of its uses."},
    {name: "regaining a use", text: "When you finish a Short Rest, you regain one expended use of your Channel Divinity feature."}
  ]});
  assert.equal(paidCastOption("you can use your Channel Divinity feature without expending one of the feature's uses", {}), null,
    "an item's read needs its own pool");
});

test("the converter: a magic item's paid option is a feature it grants with its pool, its utility no Action", () => {
  const gear = (name, text) => convertItem({_id: `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "equipment",
    img: "icons/svg/item-bag.svg", effects: [], system: {source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: name.toLowerCase()
      .replace(/\W+/g, "-"), description: {value: text}, attunement: "required", uses: {max: "1", spent: 0, recovery: [{period: "dawn", type: "recoverAll"}]},
    activities: {util0000000000000: {_id: "util0000000000000", type: "utility", activation: {type: ""}, consumption: {targets: [{type: "itemUses", value: "1"}]}}}}}).items;
  const items = gear("Holy Token", "<p>While you wear this token, you can use your Channel Divinity feature without expending one of the feature's uses."
    + " Once used, it can't be used again until the next dawn.</p>");
  const feature = items.find(item => item.type === "feature");
  assert.equal(items.some(item => item.type === "action"), false, "no utility Action");
  assert.equal(feature.system.ruleElements[0].type, "GrantResource");
  assert.deepEqual(feature.flags.wildpath.castOption.effects, [{type: "replace-cost", from: ["channel-divinity-cleric", "channel-divinity-paladin"], to: feature.system.ruleElements[0].data.resourceId}]);
  assert.deepEqual(items.find(item => item.type === "gear").flags.wildpath.grants, [feature._id]);
  const book = gear("Quiet Book", "<p>You can take a Bonus Action to cast one spell written in this book without expending a spell slot.</p>");
  const notes = book.find(item => item.type === "gear").flags.wildpath.conversion.notes;
  assert.ok(notes.includes("cast option: only a spell written in it is by hand"), JSON.stringify(notes));
  assert.equal(book.find(item => item.type === "feature").flags.wildpath.castOption.slot, true);
});

// Gap batch A6: a second Metamagic option while a feature's effect lasts, and one at no cost once a turn.
const sorcererOf = ({known=["heightened-spell", "careful-spell", "transmuted-spell"], points=5, statuses=["innate"], extra=[], flags={}}={}) => {
  const feature = (id, castOption) => ({id, type: "feature", name: id, system: {active: true}, flags: {wildpath: {castOption}}});
  const actor = caster([...known.map(pack), feature("incarnate", {again: "metamagic", label: "WILDPATH.METAMAGIC.Second", when: {hasCondition: "innate"}}), ...extra],
    [{id: "font-of-magic", value: points, max: 20}]);
  return {...actor, statuses: new Set(statuses), flags: {wildpath: flags}};
};
const apotheosis = {id: "apotheosis", type: "feature", name: "Apotheosis", system: {active: true}, flags: {wildpath: {castOption: {free: "metamagic",
  when: {all: [{hasCondition: "innate"}, {equals: {path: "ownTurn", value: true}}]}}}}};
const castAs = (actor, choices, name="fireball") => resolveActionConfiguration({definition: withCastOptions(spell(name), actor), actorSystem: actor.system,
  choices: {"spell-slot": {resourceId: "spell-slot.3"}, ...choices}});
const points = resolved => resolved.configuration.selectedPaymentPlan.resources.filter(entry => entry.resourceId === "font-of-magic")
  .reduce((total, entry) => total + entry.amount, 0);

test("Cast options: a second Metamagic option only while the effect lasts, never the first again, both paid", () => {
  const actor = sorcererOf();
  const second = choice(withCastOptions(spell("fireball"), actor), "metamagic:again");
  assert.equal(second.label, "WILDPATH.METAMAGIC.Second");
  assert.deepEqual(second.options, choice(withCastOptions(spell("fireball"), actor), "metamagic").options, "the same options");
  assert.equal(choice(withCastOptions(spell("fireball"), sorcererOf({statuses: []})), "metamagic:again"), undefined, "the effect is over");
  assert.equal(choice(withCastOptions(spell("fireball"), sorcererOf({known: ["careful-spell"]})), "metamagic:again"), undefined, "no other option to pick");
  const both = castAs(actor, {metamagic: "heightened", "metamagic:again": "careful"});
  assert.equal(both.ok, true, JSON.stringify(both.errors));
  const {save, tags} = both.configuration.effectiveDefinition;
  assert.deepEqual([save.heightened, Boolean(save.careful), points(both)], [true, true, 3]);
  assert.ok(tags.includes("metamagic:heightened") && tags.includes("metamagic:careful"));
  assert.equal(castAs(actor, {metamagic: "none", "metamagic:again": "none"}).ok, true, "None twice is no conflict");
  for ( const [first, again] of [["careful", "careful"], ["transmuted-cold", "transmuted-acid"]] ) {
    assert.equal(castAs(actor, {metamagic: first, "metamagic:again": again}).code, "CONFLICTING_SELECTIONS", `${first} and ${again}`);
  }
  const poor = sorcererOf({points: 2});
  assert.equal(castAs(poor, {metamagic: "heightened", "metamagic:again": "none"}).ok, true);
  assert.equal(castAs(poor, {metamagic: "heightened", "metamagic:again": "careful"}).code, "RESOURCE_UNAVAILABLE", "3 points, with 2 left");
});

test("Cast options: Heightened and Careful on one spell are both asked for at its save", async () => {
  const {planStagedActionResolution, resumeStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const target = (id, disposition) => ({id, actorId: `actor-${id}`, tokenId: id, name: id, disposition});
  const definition = {schemaVersion: 1, id: "action:burst", label: "Burst", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: 3},
    save: {ability: "agility", dc: {value: 13}, heightened: true, careful: 1}};
  let state = planStagedActionResolution({id: "resolution:both", actorSystem: {resources: {}, pools: []}, source: {actorId: "sorc", disposition: "friendly"},
    targets: [target("ally", "friendly"), target("foe", "hostile"), target("other", "hostile")],
    action: {id: definition.id, type: "action", name: "Burst", system: {definition}}}).state;
  const answer = value => {
    const request = state.pendingRequests[0];
    state = answerRoll(state, {choices: {[request.payload.id]: value}}).state;
    return request.payload.id;
  };
  const offered = state.pendingRequests[0].payload;
  assert.equal(offered.options.find(option => option.value === offered.defaultValue).label, "foe", "it starts on an enemy, not on the first creature");
  assert.equal(answer(offered.options.find(option => option.label === "foe").value), "heightened");
  assert.equal(answer([state.pendingRequests[0].payload.options.find(option => option.label === "ally").value]), "careful");
  const rolls = state.pendingRequests.map(request => request.payload.rollRequest);
  assert.equal(rolls.length, 2, "the ally succeeds without rolling");
  assert.deepEqual(rolls.map(roll => roll.rollMode), ["disadvantage", "normal"], "only the foe has Disadvantage");
});

test("Cast options: one option at no cost, once on each of its own turns, then paid", async t => {
  restoreGlobals(t, "game");
  const actor = {...sorcererOf({points: 0, extra: [apotheosis], known: ["heightened-spell", "careful-spell", "empowered-spell"]}), uuid: "Actor.caster"};
  actor.setFlag = async (scope, key, value) => { actor.flags[scope][key] = {...actor.flags[scope][key], ...value}; };
  const ids = (id="metamagic") => choice(withCastOptions(spell("fireball"), actor), id)?.options.map(option => option.id);
  const fight = (round, uuid) => ({combat: {started: true, id: "c", round, turn: 0, combatant: {actor: {uuid}}, combatants: [{actor: {uuid}}]}});
  globalThis.game = fight(1, "Actor.caster");
  assert.deepEqual([ids(), ids("empowered")], [["none", "heightened:free", "careful:free"], ["none", "empowered:free"]], "with no points left");
  const labels = choice(withCastOptions(spell("fireball"), actor), "metamagic").options.map(option => option.label);
  assert.equal(labels[1], "WILDPATH.METAMAGIC.CostFree");
  const cast = castAs(actor, {metamagic: "heightened:free", "metamagic:again": "none", empowered: "none"});
  assert.equal(cast.ok, true, JSON.stringify(cast.errors));
  assert.deepEqual([points(cast), cast.configuration.effectiveDefinition.save.heightened], [0, true]);
  assert.equal(castAs(actor, {metamagic: "heightened:free", "metamagic:again": "careful:free", empowered: "none"}).code, "CONFLICTING_SELECTIONS", "one, not two");
  assert.equal(castAs(actor, {metamagic: "none", "metamagic:again": "careful:free", empowered: "empowered:free"}).code, "CONFLICTING_SELECTIONS");
  actor.system.pools[0].value = 5;
  assert.deepEqual(ids(), ["none", "heightened", "heightened:free", "careful", "careful:free"], "it may keep the free one for later");
  assert.equal(points(castAs(actor, {metamagic: "heightened:free", "metamagic:again": "careful", empowered: "none"})), 1, "one free, the other paid");
  await recordFreeOption({options: {actor}, state: {configuration: {effectiveDefinition: {tags: ["metamagic"]}}}});
  assert.equal(ids().includes("careful:free"), true, "a paid option uses nothing up");
  await recordFreeOption({options: {actor}, state: cast});
  assert.deepEqual(ids(), ["none", "heightened", "careful"], "used this turn");
  globalThis.game = fight(2, "Actor.caster");
  assert.equal(ids().includes("heightened:free"), true, "its next turn");
  globalThis.game = fight(2, "Actor.other");
  assert.deepEqual(ids(), ["none", "heightened", "careful"], "another creature's turn");
  globalThis.game = fight(2, "Actor.caster");
  actor.statuses = new Set();
  assert.deepEqual([ids(), ids("metamagic:again")], [["none", "heightened", "careful"], undefined], "without the effect");
});

// Gap batch B12: the two SRD features that carry A6's data.
test("metamagicWhileActive reads a second Metamagic option, and one at no cost, while a feature is active", () => {
  const rage = {hasCondition: "raging"};
  assertReads(metamagicWhileActive, {reads: [
    {name: "a second pick, mid-text", text: "Its effect ends at dawn. In addition, while your Rage feature is active, you can use up to two of your Metamagic options on each spell you cast.",
      expected: {again: "metamagic", label: "WILDPATH.METAMAGIC.Second", when: rage}},
    {name: "one at no cost, the feature's status by its name", text: "While your Storm Heart is active, you can use one Metamagic option on each of your turns without spending Sorcery Points on it.",
      expected: {free: "metamagic", when: {all: [{hasCondition: "storm-heart"}, {equals: {path: "ownTurn", value: true}}]}}}
  ], misses: [
    {name: "no feature lasting", text: "You can use up to two of your Metamagic options on each spell you cast."},
    {name: "the usual limit", text: "While your Rage is active, you can use only one Metamagic option on a spell when you cast it."},
    {name: "another benefit", text: "While your Rage is active, you can use one Maneuver on each of your turns without spending a die on it."}]});
});

test("Sorcery Incarnate and Arcane Apotheosis improve Metamagic while Innate Sorcery lasts", () => {
  const [innate] = pack("innate-sorcery").system.definition.effects;
  assert.equal(innate.slug, "innate-sorcery", "the status its effect gives its creature");
  const ids = (extra, statuses, id="metamagic") => {
    const actor = {...caster([...["heightened-spell", "careful-spell"].map(pack), ...extra.map(pack)], [{id: "font-of-magic", value: 3, max: 7}]), statuses: new Set(statuses)};
    return choice(withCastOptions(spell("fireball"), actor), id)?.options.map(option => option.id);
  };
  const both = ["none", "heightened", "careful"];
  assert.deepEqual(ids(["sorcery-incarnate"], [innate.slug], "metamagic:again"), both);
  assert.equal(ids(["sorcery-incarnate"], [], "metamagic:again"), undefined, "Innate Sorcery is over");
  assert.equal(ids([], [innate.slug], "metamagic:again"), undefined, "a Sorcerer without the feature");
  assert.deepEqual(ids(["arcane-apotheosis"], [innate.slug]), ["none", "heightened", "heightened:free", "careful", "careful:free"]);
  assert.deepEqual(ids(["arcane-apotheosis"], []), both);
});

test("A converted feature with an Action of its own keeps its cast option on that Action", () => {
  const {items} = convertItem({_id: "testStormHeart00", name: "Storm Mind", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: "storm-mind", type: {value: "class"}, uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]},
      description: {value: "<p>While your Storm Heart feature is active, you can use up to two of your Metamagic options on each spell you cast.</p>"},
      activities: {a: {_id: "actStormMind0000", type: "heal", activation: {type: "bonus"}, target: {affects: {type: "self"}}, range: {units: "self"},
        consumption: {targets: [{type: "itemUses", value: "1", target: ""}]}, healing: {number: 1, denomination: 8, types: ["healing"]}}}}});
  assert.deepEqual(items.map(item => [item.type, item.flags.wildpath.castOption?.when]), [["action", {hasCondition: "storm-heart"}]]);
});

test("Cast options: every free label, and the refusal of two choices that clash, are in lang/en.json", () => {
  const {METAMAGIC, CASTOPTION} = JSON.parse(fs.readFileSync("lang/en.json", "utf8")).WILDPATH;
  const labels = [...Object.values(LEGACY_METAMAGIC).flatMap(option => [option.label, option.labelFrom]).filter(Boolean).map(key => METAMAGIC[`${key.split(".").pop()}Free`]),
    CASTOPTION.CostFree, CASTOPTION.Again, METAMAGIC.Second];
  assert.ok(labels.every(Boolean), JSON.stringify(labels));
  const game = {i18n: {localize: key => key}};
  const actor = sorcererOf();
  const {code, errors} = castAs(actor, {metamagic: "careful", "metamagic:again": "careful"});
  assert.equal(refusalMessage({code, reason: errors[0].reason}, game), "WILDPATH.REFUSAL.ChoicesConflict");
});
