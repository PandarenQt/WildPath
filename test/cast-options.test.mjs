import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {LEGACY_METAMAGIC, NO_LEVELED_SPELL_AFTER, freeSlotBranch, withCastOptions} from "../module/helpers/cast-options.mjs";
import {recordQuickened} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {requiresContext} from "../module/helpers/combat.mjs";
import {discoverActionConfigurationChoices, resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {startsConcentration} from "../module/helpers/action-definitions.mjs";
import {concentrationFreeCast, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis framework 4 (wave G1): cast options as data. Metamagic, a homebrew option, Dragon Companion's cast without
// Concentration and every creature's Ritual cast, all through flags.wildpath.castOption (cast-options.mts).
const pack = prefix => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
  .find(file => file.startsWith(`${prefix}-`))}`, "utf8"));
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

test("Cast options: a slot option with a cost is not offered (its free branch would spend nothing); a free branch is added once", () => {
  const psionic = {id: "psi", type: "feature", name: "Psi", system: {active: true}, flags: {wildpath: {castOption: {slot: true,
    cost: {capability: "psi", amount: 1}}}}};
  const slot = actor => choice(withCastOptions(spell("fireball"), actor), "spell-slot");
  assert.equal(slot(caster([psionic], [{id: "psi", value: 4, max: 4}])).cost.anyOf.some(branch => !branch.length), false);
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
