import {test} from "node:test";
import assert from "node:assert/strict";
import {armorKind, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {realGapNotes} from "../module/helpers/conversion-notes.mjs";

// Gap read-narrative: uses that only describe, which the converter left as gaps. Synthetic documents in dnd5e's shape;
// all wording is our own.
const SOURCE = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0"), type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const doc = (type, name, identifier, system={}, effects=[]) => ({_id: identifier.replace(/-/g, "").padEnd(16, "0").slice(0, 16), name, type,
  img: "icons/svg/item-bag.svg", effects, system: {source: SOURCE, identifier, description: {value: ""}, properties: [], ...system}});
const NARRATIVE = /^not automated \(\w+, narrative\)/u;
const narrative = result => (result.notes.some(note => NARRATIVE.test(note)) ? "narrative" : null);

test("a use's own cost (take a Bonus Action to) is not a rule its text names", () => {
  const use = text => narrative(convertItem(doc("equipment", "Cape", "cape", {type: {value: "wondrous"}, description: {value: `<p>${text}</p>`},
    activities: {a: activity("utility", {activation: {type: "bonus", override: false}})}})));
  assertReads(use, {reads: [
    {text: "While wearing this cape, you can take a Bonus Action to make it flutter grandly.", expected: "narrative"},
    {text: "As a Bonus Action, you change the cape's pattern and hue.", expected: "narrative"}],
  misses: [
    {text: "You can take a Bonus Action to gain a +1 bonus to your next attack roll."},
    {text: "As a Bonus Action, you give yourself Advantage on Stealth checks."},
    {text: "While wearing it, you can take a Bonus Action to Dash."},
    // An action or an attack it gives in another word order is a rule too.
    {text: "While wearing these, you can take the Disengage action as a Bonus Action."},
    {text: "As a Bonus Action, you can take the Dash or Hide action."},
    {text: "As a Bonus Action, you can make one strike with this sword and attack a creature near you."}]});
  // A use costing an action: a Bonus Action its text gives (eating what it makes) is a rule of what it makes.
  const made = narrative(convertItem(doc("equipment", "Bowl", "bowl", {type: {value: "wondrous"},
    description: {value: "<p>A nut appears in the bowl. A creature can take a Bonus Action to eat the nut.</p>"}, activities: {a: activity("utility")}})));
  assert.equal(made, null);
});

test("a Wondrous Item with no AC of its own is not armor, whatever kind dnd5e gives it", () => {
  const kind = text => armorKind({type: {value: "light", baseItem: ""}, armor: {value: null}, description: {value: text}});
  assertReads(kind, {reads: [{text: "<p><em>Armor (Light), Rare</em></p><p>This armor shimmers.</p>", expected: "light"},
    {text: "<p>Any light armor.</p>", expected: "light"}],
  misses: [{text: "<p><em>Wondrous Item, Very Rare (Requires Attunement)</em></p><p>This crown holds gems.</p>"},
    {text: "Wondrous item, rare. A circlet."}]});
  const crown = convertItem(doc("equipment", "Gem Crown", "gem-crown", {type: {value: "light", baseItem: ""}, armor: {value: null},
    description: {value: "<p><em>Wondrous Item, Very Rare</em></p><p>This crown holds gems.</p>"}}));
  assert.equal(crown.items[0].system.armor, "");
  assert.equal(crown.notes.some(note => note.startsWith("armor:")), false);
  // Armor with a kind and no AC still asks for its AC by hand.
  const armor = convertItem(doc("equipment", "Shiny Armor", "shiny-armor", {type: {value: "light", baseItem: ""}, armor: {value: null},
    description: {value: "<p><em>Armor (Light), Rare</em></p>"}}));
  assert.ok(armor.notes.includes("armor: of any kind; give it its armor's AC by hand"));
});

test("an enchantment that only renames its item is a narrative use; one changing a value its gear reads is not", () => {
  const changes = extra => [{key: "name", value: "Sooty {}", type: "override"}, {key: "system.rarity", value: "common", type: "override"},
    {key: "system.properties", value: "mgc", type: "add"}, ...extra];
  const enchanted = (text, extra=[]) => narrative(convertItem(doc("equipment", "Sooty Armor", "sooty-armor",
    {properties: ["mgc"], description: {value: `<p>${text}</p>`}, activities: {a: activity("enchant", {effects: [{_id: "effsooty00000000"}]})}},
    [{_id: "effsooty00000000", name: "Sooty Armor", type: "enchantment", statuses: [], changes: changes(extra), transfer: true}])));
  assertReads(text => enchanted(text), {reads: [{text: "Harmless soot drifts from this armor.", expected: "narrative"}],
    misses: [{text: "This armor sheds Bright Light in a 10-foot radius."}]});
  assert.equal(enchanted("Harmless soot drifts from this armor.", [{key: "system.armor.value", value: "14", type: "override"}]), null);
});

test("a check naming nothing to roll is a use: no check note, narrative when its text names no rule", () => {
  const tool = (check, text) => convertItem(doc("equipment", "Changing Tool", "changing-tool", {type: {value: "wondrous"},
    description: {value: `<p>${text}</p>`}, activities: {a: activity("check", {check})}}));
  const blank = tool({associated: [], dc: {}}, "As an action, this wrench becomes a hammer or a saw.");
  assert.equal(blank.notes.some(note => note.startsWith("check:")), false);
  assert.equal(narrative(blank), "narrative");
  // Rules in its text keep it a gap, though its blank check is not one.
  const ruled = tool({associated: [], dc: {}}, "As an action, it becomes a hammer. While holding it, you gain a +1 bonus to spell attack rolls.");
  assert.equal(ruled.notes.some(note => note.startsWith("check:")), false);
  assert.equal(narrative(ruled), null);
  // A tool Item's blank check is the tool's own (dnd5e rolls it with the tool): still noted, not narrative.
  const kit = convertItem(doc("tool", "Tinker Kit", "tinker-kit", {type: {value: "art", baseItem: "tinker"},
    description: {value: "<p>A set of small tools.</p>"}, activities: {a: activity("check", {check: {associated: [], dc: {}}})}}));
  assert.equal(narrative(kit), null);
  assert.ok(kit.notes.some(note => note.startsWith("check:")));
  // A check with an ability and no DC still notes what is missing.
  assert.ok(tool({ability: "str", dc: {}}, "Lift it.").notes.some(note => note.startsWith("check: str DC (?)")));
});

test("narrative markers match in any case, and a narrative marker's stray dnd5e status is not a missing condition", () => {
  const marker = (name, statuses=[]) => convertItem(doc("equipment", "Diving Cap", "diving-cap", {type: {value: "wondrous"},
    description: {value: "<p>You take an action to use it.</p>"}, activities: {a: activity("utility", {effects: [{_id: "effcap0000000000"}]})}},
    [{_id: "effcap0000000000", name, statuses, changes: [], transfer: false, duration: {}}])).notes;
  const bubble = marker("Air Bubble", ["transformed"]);
  assert.ok(bubble.includes('effect: "Air Bubble" marks its creature (narrative)'));
  assert.equal(bubble.some(note => note.includes("transformed")), false);
  assert.ok(marker("X-ray Vision").includes('effect: "X-ray Vision" marks its creature (narrative)'));
  // Not a marker: its rules by hand, and its unknown status noted.
  const other = marker("Glowing Skin", ["transformed"]);
  assert.ok(other.includes('effect: "Glowing Skin" marks its creature only; its rules are by hand'));
  assert.ok(other.includes("effect: transformed is not a WildPath condition yet"));
});

test("a lobster vessel's levers and a swan boat are narrative uses, and a learned secret a narrative save", () => {
  const vessel = identifier => convertItem(doc("equipment", "Vessel", identifier, {type: {value: "wondrous"},
    description: {value: "<p>It moves with a Speed of 30 feet and has AC 20.</p>"}, activities: {a: activity("utility")}}));
  assert.equal(narrative(vessel("apparatus-of-kwalish")), "narrative");
  assert.equal(narrative(vessel("swan-boat-quaals-feather-token")), "narrative");
  assert.equal(narrative(vessel("some-other-vessel")), null);
  const insight = convertItem(doc("feat", "Weird Insight", "weird-insight",
    {activities: {a: activity("save", {save: {ability: ["wis"], dc: {formula: "14"}}, damage: {parts: []}})}}));
  assert.deepEqual(insight.notes, ["rolled (save, narrative): who failed is all there is; its description says the rest"]);
  assert.deepEqual(realGapNotes(insight.notes), []);
});
