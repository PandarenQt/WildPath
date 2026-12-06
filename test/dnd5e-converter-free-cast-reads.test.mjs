import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis G2 read-freecast: spells a feat or feature lets its creature cast without a slot (FREE_CASTS). Synthetic
// documents in dnd5e's shape; all wording is our own.
const SOURCE = {book: "", license: "", rules: "2024"};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0").slice(0, 16), type, sort: 0, name: "Spend a Use",
  activation: {type: "", override: false}, range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [],
  consumption: {targets: [{type: "itemUses", value: "1"}]}, ...data});
const feature = (identifier, text, activities={}, source=SOURCE) => ({_id: `i${identifier.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16),
  name: identifier.replace(/-/g, " "), type: "feat", effects: [],
  system: {identifier, source, type: {value: "feat", subtype: ""}, description: {value: `<p>${text}</p>`}, activities}});
const converted = document => convertItem(document, {licensed: () => true, names: {}}).items;
const read = prefix => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
  .find(file => file.startsWith(prefix))}`, "utf8"));

test("a free cast's feature: its spells, its pool (its own, or one its class has) and the spell it lets its creature mark", () => {
  // The one feature it becomes: its free cast, its pools' ids and maximums, its spell choice; null when it is no free cast.
  const shape = document => {
    const items = converted(document);
    const [only] = items;
    if ( (items.length !== 1) || !only.flags.wildpath.freeCast ) return null;
    return {freeCast: only.flags.wildpath.freeCast, pools: only.system.ruleElements.filter(rule => rule.type === "GrantResource")
      .map(rule => [rule.data.resourceId, rule.data.maximum]), ...(only.flags.wildpath.spellChoice ? {spellChoice: only.flags.wildpath.spellChoice} : {})};
  };
  const utility = {a: activity("utility")};
  assertReads(shape, {
    reads: [
      {name: "a fixed spell by a modifier, its tracking use dropped", text: feature("misty-wanderer",
        "You may cast a short teleport spell without a slot a few times a day.", {a: activity("utility", {activation: {type: "action"}})}),
      expected: {freeCast: {spells: ["misty-step"], resourceId: "free-cast.misty-wanderer"}, pools: [["free-cast.misty-wanderer",
        {type: "max", terms: [{type: "constant", value: 1}, {type: "ability-modifier", ability: "wits"}]}]]}},
      {name: "a pool its class has", text: feature("shadow-arts", "Spend a point of focus to cast a spell of gloom.", utility),
        expected: {freeCast: {spells: ["darkness"], resourceId: "monk-s-focus"}, pools: []}},
      {name: "two spells from Channel Divinity", text: feature("war-gods-blessing", "Spend a divine channel on one of two spells.", utility),
        expected: {freeCast: {spells: ["shield-of-faith", "spiritual-weapon"], resourceId: "channel-divinity"}, pools: []}},
      {name: "a named spell and a marked one, an enchantment its use", text: feature("fey-touched", "Two spells, each once a day.",
        {a: activity("enchant", {consumption: {targets: []}})}),
      expected: {freeCast: {spells: ["misty-step"], resourceId: "free-cast.fey-touched"},
        pools: [["free-cast.fey-touched", 1], ["free-cast.fey-touched.chosen", 1]],
        spellChoice: {flag: "feyTouched", levels: [1], tagsAny: ["school:divination", "school:enchantment"], resourceId: "free-cast.fey-touched.chosen"}}},
      {name: "two tracking uses", text: feature("shadow-touched", "Two spells, each once a day.", {a: activity("utility"),
        b: {...activity("utility"), _id: "actutility000001"}}),
      expected: {freeCast: {spells: ["invisibility"], resourceId: "free-cast.shadow-touched"},
        pools: [["free-cast.shadow-touched", 1], ["free-cast.shadow-touched.chosen", 1]],
        spellChoice: {flag: "shadowTouched", levels: [1], tagsAny: ["school:illusion", "school:necromancy"], resourceId: "free-cast.shadow-touched.chosen"}}},
      {name: "a 2024 chart's uses by a modifier", text: feature("star-map", "A chart lets you cast a bolt of starlight now and then."),
        expected: {freeCast: {spells: ["guiding-bolt"], resourceId: "free-cast.star-map"}, pools: [["free-cast.star-map",
          {type: "max", terms: [{type: "constant", value: 1}, {type: "ability-modifier", ability: "wits"}]}]]}},
      {name: "a legacy chart's (no rules marked) proficiency bonus uses", text: feature("star-map", "A chart lets you cast a bolt now and then.",
        {}, {book: "", license: ""}),
        expected: {freeCast: {spells: ["guiding-bolt"], resourceId: "free-cast.star-map"}, pools: [["free-cast.star-map", {type: "proficiency-bonus"}]]}},
      {name: "a legacy row without its own legacy maximum keeps its maximum", text: feature("misty-wanderer", "A short teleport.",
        {}, {book: "", license: "", rules: "2014"}),
      expected: {freeCast: {spells: ["misty-step"], resourceId: "free-cast.misty-wanderer"}, pools: [["free-cast.misty-wanderer",
        {type: "max", terms: [{type: "constant", value: 1}, {type: "ability-modifier", ability: "wits"}]}]]}}
    ],
    misses: [
      {name: "another feature's tracking use stays its Action", text: feature("wandering-step", "You may cast a short teleport spell.",
        {a: activity("utility", {activation: {type: "action"}})})},
      {name: "a free cast's cast activity stays its spell's Action", text: feature("star-map", "A chart.", {a: activity("cast",
        {activation: {type: "action"}, spell: {uuid: "Compendium.dnd5e.spells.Item.noSuchSpell00000"}})})}
    ]
  });
  const notes = converted(feature("war-gods-blessing", "Spend a divine channel.", {a: activity("utility")}))[0].flags.wildpath.conversion.notes;
  assert.deepEqual(notes, ["free cast: the spell lasting 1 minute without Concentration is by hand"], "its tracking use is not noted as passive");
});

test("speaking telepathically to any creature within a distance is Telepathy with that range", () => {
  const telepathy = text => converted(feature("telepathic", text))[0].system.ruleElements.find(rule => rule.type === "GrantLanguage")?.data ?? null;
  assertReads(telepathy, {
    reads: [
      {text: "You can speak telepathically to any creature you can see within 60 feet of yourself.", expected: {language: "telepathy", range: 60}},
      {text: "You can speak telepathically to any creature within 30 feet of you.", expected: {language: "telepathy", range: 30}}
    ],
    misses: [
      {name: "one creature", text: "You can speak telepathically to one creature within 60 feet of you."},
      {name: "no distance", text: "You can speak telepathically to any creature you can see."},
      {name: "a distance in the next sentence", text: "You can speak telepathically to any creature. It can be within 60 feet of you."}
    ]
  });
});

test("a free cast in play: its spell may spend its pool, the marked spell of its schools the chosen pool, another spell neither", () => {
  const touched = {...converted(feature("fey-touched", "Two spells.", {a: activity("enchant")}))[0], id: "fey"};
  const arts = {...converted(feature("shadow-arts", "Gloom.", {a: activity("utility")}))[0], id: "arts"};
  const actor = {items: [touched, arts], system: {pools: [{id: "free-cast.fey-touched", value: 1, max: 1},
    {id: "free-cast.fey-touched.chosen", value: 1, max: 1}, {id: "monk-s-focus", value: 3, max: 3}]}};
  const levels = (spell, flags={}) => actionDefinitionFromItem({...spell, flags: {...spell.flags, wildpath: {...spell.flags.wildpath, ...flags}}, actor})
    .definition.configuration.find(choice => choice.id === "spell-slot").levelByResourceId;
  const free = spell => Object.entries(levels(spell.item, spell.flags)).filter(([id]) => !id.startsWith("spell-slot."));
  assert.deepEqual(free({item: read("misty-step-phb")}), [["free-cast.fey-touched", 2]]);
  assert.deepEqual(free({item: read("darkness-phb")}), [["monk-s-focus", 2]], "a Focus Point instead of a slot");
  assert.deepEqual(free({item: read("charm-person-phb"), flags: {feyTouched: true}}), [["free-cast.fey-touched.chosen", 1]]);
  assert.deepEqual(free({item: read("charm-person-phb")}), [], "not marked");
  assert.deepEqual(free({item: read("magic-missile-phb"), flags: {feyTouched: true}}), [], "an evocation does not fit its schools");
});

test("a spell choice's tagsAny: only a spell with one of its tags may be marked", async () => {
  const {fitsSpellChoice, spellChoiceOf} = await import("../module/helpers/spellcasting.mjs");
  const choice = tagsAny => spellChoiceOf({name: "Homebrew", flags: {wildpath: {spellChoice: {flag: "mark", levels: [1], tagsAny}}}});
  const [charm, missile] = [read("charm-person-phb"), read("magic-missile-phb")].map(spell => spell.system.definition);
  assert.deepEqual([fitsSpellChoice(choice(["school:enchantment"]), charm), fitsSpellChoice(choice(["school:enchantment"]), missile)], [true, false]);
  assert.deepEqual([fitsSpellChoice(choice(undefined), missile), choice(undefined).tagsAny], [true, []], "without tagsAny any spell of its level");
});
