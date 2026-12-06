import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis G2 read-castspell: an item's cast whose spell its data names only by an old id, a copy, or a rest. Synthetic
// documents in dnd5e's shape; all wording is our own.
const SRD = {license: "CC-BY-4.0", rules: "2024"};
const LEGACY = {book: "", license: "", rules: "2014"};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0").slice(0, 16), type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const holding = (id, name, level, activities) => ({_id: id, name, type: "spell", effects: [{_id: "paralyze", name: "Paralyzed", statuses: ["paralyzed"]}],
  system: {source: SRD, level, preparation: {mode: "prepared"}, activation: {type: "action"}, range: {value: "60", units: "ft"},
    target: {affects: {count: "1"}, template: {}}, duration: {value: "1", units: "minute"}, description: {value: "<p>A test spell.</p>"},
    activities: activities ?? {a: activity("save", {save: {ability: "wis", dc: {calculation: "spellcasting"}}, damage: {parts: []},
      effects: [{_id: "paralyze", onSave: false}]})}}});
// A ward its effect carries, whose save is at its caster's DC (`fromSource`): the converter's Warded.
const ward = {_id: "phbSanctuary0000", name: "Sanctuary", type: "spell", effects: [{_id: "warded", name: "Warded", statuses: []}],
  system: {source: SRD, level: 1, preparation: {mode: "prepared"}, activation: {type: "bonus"}, range: {value: "30", units: "ft"},
    target: {affects: {count: "1", type: "creature"}, template: {}}, duration: {value: "1", units: "minute"},
    description: {value: "<p>A test ward.</p>"}, activities: {a: activity("utility", {activation: {type: "bonus", override: false},
      effects: [{_id: "warded"}]})}}};
const spells = Object.fromEntries([holding("phbsplBanishment", "Banishment", 4), holding("phbsplBeaconofHo", "Beacon of Hope", 3),
  holding("phbsplMassCureWo", "Mass Cure Wounds", 5), holding("phbsplOttosIrres", "Irresistible Dance", 6), ward,
  holding("phbsplTwoParts00", "Two Parts", 2, {a: activity("save", {save: {ability: "wis", dc: {calculation: "spellcasting"}}, damage: {parts: []},
    effects: [{_id: "paralyze", onSave: false}]}), b: activity("save", {_id: "actsecond0000000", name: "Again", save: {ability: "wis",
    dc: {calculation: "spellcasting"}}, damage: {parts: []}, effects: [{_id: "paralyze", onSave: false}]})})].map(spell => [spell._id, spell]));
const gear = (activities, text="<p>A test trinket.</p>", data={}) => ({_id: "testTrinket00001", name: "Test Trinket", type: "equipment", effects: [],
  system: {source: LEGACY, type: {value: "trinket"}, uses: {max: "", spent: 0, recovery: []}, description: {value: text}, activities}, ...data});
const options = {licensed: () => true, spells, names: {"Compendium.test.items.Item.testCrook0000001": "Test Crook"}};
const castLink = id => activity("cast", {spell: {uuid: `Compendium.dnd5e.spells.Item.${id}`, level: 1, ability: "", challenge: {}}});
const valid = definition => assert.equal(validateActionDefinition(definition).ok, true, definition.label);

test("a 2014 cast link with no label is the 2024 spell its old id was (LEGACY_SPELLS)", () => {
  // The Action its one cast becomes, by name; null when the spell is not found.
  const cast = id => convertItem(gear({a: castLink(id)}), options).items.find(item => item.type === "action" && item.name.includes(":"))?.name ?? null;
  assertReads(cast, {
    reads: [
      {name: "Banishment", text: "pxpb2eOB6bv4phAf", expected: "Test Trinket: Banishment"},
      {name: "Beacon of Hope", text: "ZU9d6woBdUP8pIPt", expected: "Test Trinket: Beacon of Hope"},
      {name: "Mass Cure Wounds", text: "Pyzmm8R7rVsNAPsd", expected: "Test Trinket: Mass Cure Wounds"},
      {name: "Irresistible Dance, its activity misnamed", text: "TfRzwEgBHHkCc6Ql", expected: "Test Trinket: Irresistible Dance"}],
    misses: [{name: "an old id no table names", text: "zzzUnknownSpell0"}]});
  assert.ok(convertItem(gear({a: castLink("zzzUnknownSpell0")}), options).notes.includes("cast: its spell was not found among the converted spells"));
});

test("a spell cast as a rest finishes is an automatic Trigger on that rest, at its item's DC, on its wearer", () => {
  const resting = (type, link="phbSanctuary0000") => ({...castLink(link), activation: {type, override: true},
    target: {override: true, template: {}, affects: {type: "self"}}});
  // The rest its Trigger answers; null when it has none.
  const rest = type => convertItem(gear({a: resting(type)}), options).items.flatMap(item => item.system.ruleElements ?? [])
    .find(rule => rule.data?.event === "rest.completed")?.data.predicate.equals.value ?? null;
  assertReads(rest, {
    reads: [{text: "longRest", expected: "longRest"}, {text: "shortRest", expected: "shortRest"}],
    misses: [{name: "a cast with an Action is that Action", text: "action"}]});
  assert.ok(convertItem(gear({a: resting("action")}), options).items.some(item => item.type === "action"));

  const text = "<p>As you finish a long rest, it casts @UUID[Compendium.dnd5e.spells.Item.phbSanctuary0000]{sanctuary}, "
    + "[[/save ability=wisdom dc=18]], on you, and the spell lasts for 24 hours.</p>";
  const molar = convertItem(gear({a: {...resting("longRest"), duration: {value: "24", units: "hour", override: true}}}, text), options);
  assert.deepEqual(molar.items.map(item => item.type), ["gear"], "no Action: it would be free and unlimited");
  const trigger = molar.items[0].system.ruleElements.find(rule => rule.type === "Trigger");
  assert.equal(trigger.data.kind, "automation");
  const action = trigger.data.action;
  valid(action);
  assert.deepEqual([action.range, action.targeting, action.costs.allOf], [{type: "self"}, {type: "self"}, []]);
  assert.deepEqual(action.effects[0].ruleElements[0].data.action.save.dc, {value: 18}, "its ward asks the item's DC, not its wearer's");
  assert.deepEqual(molar.notes, ["cast: its 24 hours (its activity) is by hand; it lasts as the spell does"]);

  // A spell of several Actions has no one Action to run, and one aimed at another creature would land on its wearer: by
  // hand, as before, with no Action (free and unlimited) in its stead.
  for (const byHand of [{...resting("longRest", "phbsplTwoParts00")}, {...castLink("phbsplBanishment"), activation: {type: "longRest", override: true}}]) {
    const result = convertItem(gear({a: byHand}), options);
    const spell = spells[byHand.spell.uuid.split(".").at(-1)].name;
    assert.ok(result.notes.includes(`cast: ${spell} is cast as a longRest finishes, which is by hand`), spell);
    assert.deepEqual(result.items.map(item => item.type), ["gear"], spell);
    assert.equal(JSON.stringify(result.items).includes("rest.completed"), false, spell);
  }
});

test("an inline save after a cast's spell link is its item's DC", () => {
  // The DC its ward asks when fixed; null when it is its caster's.
  const dc = text => convertItem(gear({a: castLink("phbSanctuary0000")}, `<p>${text}</p>`), options).items
    .find(item => item.type === "action").system.definition.effects[0].ruleElements[0].data.action.save.dc.value ?? null;
  assertReads(dc, {
    reads: [
      {name: "after its link", text: "It casts @UUID[Compendium.dnd5e.spells.Item.phbSanctuary0000]{sanctuary}, [[/save ability=wisdom dc=18]], on you.",
        expected: 18},
      {name: "a printed DC", text: "You can cast a ward from it (save DC 14).", expected: 14}],
    misses: [
      {name: "a save in another sentence", text: "Make a [[/save ability=wisdom dc=12]] to hold it. It casts "
        + "@UUID[Compendium.dnd5e.spells.Item.phbSanctuary0000]{sanctuary}."},
      {name: "no DC", text: "It casts @UUID[Compendium.dnd5e.spells.Item.phbSanctuary0000]{sanctuary}."}]});
});

test("a consumable copy of a spell paid with another item's charges casts that spell from them", () => {
  const copy = (name, data={}) => ({_id: "testCopy00000001", name, type: "consumable", effects: [],
    system: {source: LEGACY, uses: {max: "", spent: 0, recovery: []}, description: {value: "<p>A copied spell's text.</p>"},
      activities: {a: activity("utility", {consumption: {targets: [{type: "itemUses", target: "Compendium.test.items.Item.testCrook0000001",
        value: "3"}]}})}, ...data}});
  // Its cast Action's name and cost; null when it is no cast.
  const cast = document => {
    const action = convertItem(document, options).items.find(item => item.type === "action" && item.name.includes(": "));
    return action ? [action.name, action.system.definition.costs.allOf] : null;
  };
  assertReads(name => cast(copy(name)), {
    reads: [
      {text: "Mass Cure Wounds (3 charges)", expected: ["Mass Cure Wounds (3 charges): Mass Cure Wounds",
        [{capability: "action", amount: 1}, {capability: "test-crook", amount: 3}]]},
      {name: "no parentheses", text: "Beacon of Hope", expected: ["Beacon of Hope: Beacon of Hope",
        [{capability: "action", amount: 1}, {capability: "test-crook", amount: 3}]]}],
    misses: [{name: "no spell of its name", text: "Odd Draught (1 charge)"}]});
  const own = copy("Banishment (1 charge)");
  own.system.activities.a.consumption.targets[0].target = "";
  assert.equal(cast(own), null, "a copy spending its own uses is not another item's");
  const unknown = copy("Banishment (1 charge)");
  unknown.system.activities.a.consumption.targets[0].target = "Compendium.test.items.Item.testElsewhere001";
  assert.equal(cast(unknown), null, "an item whose charges it spends is not known: no cast, which would be free");
  assert.equal(cast({...copy("Banishment (1 charge)"), type: "equipment"}), null, "only a consumable copy");
});

test("a lasting spell's length its cast activity gives instead is noted; an instant spell's is not the spell's", () => {
  const lasting = (link, duration) => convertItem(gear({a: {...castLink(link), duration: {...duration, override: true}}}), options).notes;
  assert.ok(lasting("phbsplBanishment", {value: "24", units: "hour"}).includes("cast: its 24 hours (its activity) is by hand; it lasts as the spell does"));
  assert.equal(lasting("phbsplBanishment", {value: "1", units: "minute"}).some(note => note.includes("(its activity)")), false, "its own length");
  const instant = {...spells.phbsplBanishment, _id: "phbsplInstant000", name: "Instant", system: {...spells.phbsplBanishment.system,
    duration: {units: "inst"}}};
  assert.equal(convertItem(gear({a: {...castLink("phbsplInstant000"), duration: {value: "1", units: "round", override: true}}}),
    {...options, spells: {...spells, phbsplInstant000: instant}}).notes.some(note => note.includes("(its activity)")), false);
});
