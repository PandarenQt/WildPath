import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, listedRemoval} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis G2 read-casttrigger: what gear does on its creature's own Metamagic cast (castTrigger, chosenResistanceCast).
// Synthetic documents in dnd5e's shape; all wording is our own.
const LEGACY = {book: "", license: "", rules: "2014"};
const options = {licensed: () => true};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0").slice(0, 16), type, sort: 0, activation: {type: "special", override: false},
  range: {value: "30", units: "ft", override: false}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
  effects: [], consumption: {targets: []}, ...data});
const shard = (text, activities, identifier="test-shard") => ({_id: "testCastShard001", name: "Test Shard", type: "equipment", effects: [],
  system: {source: LEGACY, identifier, type: {value: "wondrous"}, attunement: "required", description: {value: text}, activities}});
const triggers = document => convertItem(document, options).items.flatMap(item => item.system.ruleElements ?? [])
  .filter(rule => rule.data?.event === "action.cast");
const valid = definition => assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));

test("a list of conditions its user ends one of is a removal choosing one (listedRemoval)", () => {
  assertReads(listedRemoval, {
    reads: [
      {text: "You can end one of the following conditions on yourself or a creature within 30 feet: blinded, deafened, or poisoned.",
        expected: {conditions: ["blinded", "deafened", "poisoned"], chooseOne: "Condition"}},
      {name: "dnd5e references", text: "End one of the following conditions affecting it: &amp;Reference[charmed], &amp;Reference[stunned] or "
        + "&amp;Reference[frightened].", expected: {conditions: ["charmed", "stunned", "frightened"], chooseOne: "Condition"}}],
    misses: [
      {name: "a condition WildPath lacks", text: "You can end one of the following conditions on yourself: blinded or dazzled."},
      {name: "no list", text: "You can end one condition on yourself."},
      {name: "no colon in its sentence", text: "You can end one of the following conditions. Blinded, deafened."}]});
});

test("an outer shard's ended condition on its Metamagic cast, on its user or a creature in range", () => {
  const text = "<p>Order. You can end one of the following conditions affecting yourself or one creature you can see within 30 feet of "
    + "you: blinded, frightened, or stunned.</p>";
  // Its Trigger's reach and the conditions it may end; null with no Trigger.
  const read = identifier => {
    const [rule] = triggers(shard(text, {a: activity("utility")}, identifier));
    return rule ? {match: rule.data.match, targetChoice: rule.data.action.targetChoice,
      ended: rule.data.action.effects.map(effect => [effect.conditionId, effect.levels])} : null;
  };
  assertReads(read, {
    reads: [{name: "its parent shard's wording (AFTER_CAST_WORDING)", text: "lawful-essence-shard", expected: {match: {tagsAll: ["cast", "metamagic"]},
      targetChoice: {from: "creatures", range: 30, includeSelf: true}, ended: [["blinded", -1], ["frightened", -1], ["stunned", -1]]}}],
    misses: [{name: "no cast it answers", text: "test-shard"}]});
  const [rule] = triggers(shard(text, {a: activity("utility")}, "lawful-essence-shard"));
  valid(rule.data.action);
  assert.deepEqual(rule.data.action.configuration.map(choice => choice.id), ["effect-choice", "use"], "one condition, picked; asked");
  assert.ok(!convertItem(shard(text, {a: activity("utility")}, "lawful-essence-shard"), options).notes
    .some(note => note.includes("passive or triggered")), "no longer a passive note");
});

test("a wave around its user on its Metamagic cast reaches each creature around it, with its push and Prone", () => {
  const text = "<p>When you use a Metamagic option on a spell while you hold the shard, you can use it:</p><p>Tide. A surge rolls out "
    + "around you. Each creature of your choice you can see in it takes [[/damage 2d6 type=cold]] damage and must succeed on a "
    + "[[/save ability=str]] saving throw against your spell save DC or be pushed 10 feet away from you and fall &amp;Reference[prone].</p>";
  const wave = (range="self", body=text, identifier="water-essence-shard") => shard(body, {a: activity("save", {range: {value: "", units: range, override: false},
    target: {override: false, template: {type: "radius", size: "10", units: "ft"}, affects: {type: "creature"}},
    save: {ability: ["str"], dc: {calculation: "spellcasting"}},
    damage: {onSave: "none", parts: [{number: 2, denomination: "6", bonus: "", types: ["cold"], custom: {enabled: false}}]}})}, identifier);
  // Its Emanation, push, conditions and the damage's save policy; null with no Trigger.
  const read = document => {
    const [rule] = triggers(document);
    return rule ? {around: rule.data.around, push: rule.data.action.push ?? null, area: rule.data.action.area ?? null,
      conditions: (rule.data.action.effects ?? []).map(effect => [effect.conditionId, effect.saveOutcomePolicy]),
      policy: rule.data.action.damage[0].saveOutcomePolicy ?? null} : null;
  };
  assertReads(read, {
    reads: [{name: "a radius from its user", text: wave(), expected: {around: {radius: 10, affects: "enemies"}, push: {distance: 10}, area: null,
      conditions: [["prone", "failure"]], policy: null}},
    {name: "every creature without \"of your choice\"", text: wave("self", text.replace(" of your choice", "")),
      expected: {around: {radius: 10, affects: "others"}, push: {distance: 10}, area: null, conditions: [["prone", "failure"]], policy: null}}],
    misses: [{name: "a radius placed in range", text: wave("ft")}]});
  const document = wave();
  valid(triggers(document)[0].data.action);
  assert.deepEqual(convertItem(document, options).items[0].flags.wildpath.conversion.notes, [], "all of it read (FAILURE_TEXT_COMPLETE)");
  assert.deepEqual(convertItem(wave("self", text, "test-shard"), options).items[0].flags.wildpath.conversion.notes,
    ["save: a failure gives prone (its text); the rest is by hand"], "the same text under another name keeps its note");
  // Its damage on a success is still dnd5e's without "takes ... damage and must succeed": none.
  const [plain] = triggers(wave("self", text.replace("takes [[/damage 2d6 type=cold]] damage and must succeed",
    "must succeed").replace(" or be pushed", " or take [[/damage 2d6 type=cold]] damage and be pushed")));
  assert.deepEqual(plain.data.action.damage[0].saveOutcomePolicy, {success: "none", failure: "full"});
});

test("a Resistance its user picks on its Metamagic cast, which dnd5e gives no activity (chosenResistanceCast)", () => {
  const attach = {a: activity("utility", {activation: {type: "action", override: false}, range: {units: "touch", override: false},
    target: {override: false, template: {}, affects: {type: "object", count: "1"}}})};
  // Its Trigger's match, duration and the types it offers; null with none.
  const read = text => {
    const rule = triggers(shard(`<p>${text}</p>`, attach)).find(entry => entry.id.endsWith("-resistance"));
    return rule ? {match: rule.data.match, duration: rule.data.action.effects[0].duration,
      types: rule.data.action.configuration[0].options.length, ids: rule.data.action.configuration.map(choice => choice.id)} : null;
  };
  const expected = {match: {tagsAll: ["cast", "metamagic"]}, duration: {value: 1, units: "rounds", expiry: "turnStart"}, types: 13,
    ids: ["type", "use"]};
  assertReads(read, {
    reads: [
      {text: "When you use a Metamagic option on a spell while you wear the shard, you can use it: Stone. You gain resistance to a damage "
        + "type of your choice until the start of your next turn.", expected},
      {name: "a dnd5e reference", text: "When you use a Metamagic option on a spell, you can use it: Stone. You gain "
        + "&amp;Reference[damageresistance]{resistance} to a damage type of your choice until the start of your next turn.", expected}],
    misses: [
      {name: "no cast it answers", text: "Stone. You gain resistance to a damage type of your choice until the start of your next turn."},
      {name: "another length", text: "When you use a Metamagic option on a spell, you gain resistance to a damage type of your choice for 1 hour."}]});
  const rule = triggers(shard("<p>When you use a Metamagic option on a spell, you can use it: Stone. You gain resistance to a damage type of "
    + "your choice until the start of your next turn.</p>", attach))[0];
  valid(rule.data.action);
  assert.deepEqual(rule.data.action.effects.find(effect => effect.id === "fire").ruleElements.map(entry => [entry.type, entry.data]),
    [["GrantResistance", {damageTypes: ["fire"]}]]);
});
