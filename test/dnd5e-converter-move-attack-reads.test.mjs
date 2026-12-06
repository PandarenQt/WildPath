import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Leftover move-then-attack-standalone: a move-then-attack read on a document read alone (an MM option document such as
// Pounce), and 2014 "Before or after teleporting" on a stat block. Synthetic documents in dnd5e's shape; the wording is
// this project's own, shaped as the rows.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0"), type, sort: 0, activation: {type: "legendary", value: 1, override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const option = (text, activities={a: activity("utility")}, name="Leap Strike") => convertItem({_id: "testLeapStrike01", name, type: "feat",
  img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier: "leap-strike", description: {value: `<p>${text}</p>`}, properties: [],
    activities}});
const pool = result => result.items.flatMap(item => item.system?.ruleElements ?? []).find(rule => rule.id?.startsWith("move-attack-"))?.data;

test("standalone: its own move then one named attack, paid by that attack's id tag; not an ally's, a kind of attack's", () => {
  const read = text => {
    const result = option(text);
    const data = pool(result);
    if ( !data ) return null;
    const {definition} = result.items[0].system;
    return {restores: definition.restores.map(entry => entry.resourceId), teleport: definition.teleport ?? null,
      effects: (definition.effects ?? []).map(effect => effect.slug), actions: data.actions, pays: data.pays, notes: result.notes};
  };
  assertReads(read, {reads: [
    {name: "half its Speed", text: "The Leap Strike moves up to half its Speed, and it makes one Rend attack.", expected: {restores: ["movement",
      "move-attack-rend"], teleport: null, effects: [], actions: {tagsAny: ["id:action:srd-rend"]}, pays: ["action"], notes: []}},
    {name: "either of two", text: "The Leap Strike moves up to half its Speed, and it makes one Claw or Tail attack.", expected: {restores: ["movement",
      "move-attack-claw"], teleport: null, effects: [], actions: {tagsAny: ["id:action:srd-claw", "id:action:srd-tail"]}, pays: ["action"], notes: []}},
    {name: "without provoking", text: "It moves up to its Speed without provoking OpportunityAttacks, and it can make one Slam attack at any point "
      + "during that move.", expected: {restores: ["movement", "move-attack-slam"], teleport: null, effects: ["disengaged"],
      actions: {tagsAny: ["id:action:srd-slam"]}, pays: ["action"], notes: []}},
    {name: "a teleport", text: "The Leap Strike can teleport up to 30 feet to an unoccupied space it can see, and it makes one Claw attack.",
      expected: {restores: ["move-attack-claw"], teleport: {distance: 30}, effects: [], actions: {tagsAny: ["id:action:srd-claw"]}, pays: ["action"],
        notes: []}},
    {name: "dnd5e's @name lookup, its label rendered", text: "The [[lookup @name lowercase]]{monster} moves up to half its Speed, and it makes "
      + "one Rend attack.", expected: {restores: ["movement", "move-attack-rend"], teleport: null, effects: [], actions: {tagsAny: ["id:action:srd-rend"]},
      pays: ["action"], notes: []}},
    {name: "a teleport through the lookup", text: "The [[lookup @name lowercase]]{monster} can teleport up to 30 feet to an unoccupied space it "
      + "can see, and it makes one Claw attack.", expected: {restores: ["move-attack-claw"], teleport: {distance: 30}, effects: [],
      actions: {tagsAny: ["id:action:srd-claw"]}, pays: ["action"], notes: []}},
    {name: "a feature's you", text: "You move up to half your Speed, and you make one Glaive attack.", expected: {restores: ["movement",
      "move-attack-glaive"], teleport: null, effects: [], actions: {tagsAny: ["id:action:srd-glaive"]}, pays: ["action"], notes: []}}
  ], misses: [
    {name: "an ally", text: "Each ally within 30 feet of the Leap Strike can use its Reaction to move up to half its Speed and make one Rend attack."},
    {name: "another creature", text: "One creature the knight can see can move up to its Speed, then make one Rend attack."},
    {name: "another named creature", text: "The hound moves up to half its Speed, and it makes one Bite attack."},
    {name: "another creature beside the lookup", text: "The [[lookup @name lowercase]]{monster} howls. The hound moves up to half its Speed, "
      + "and it makes one Bite attack."},
    {name: "melee weapon", text: "The Leap Strike moves up to half its Speed, and it makes one melee weapon attack."},
    {name: "weapon", text: "It moves up to its Speed, and it makes one weapon attack."},
    {name: "no attack", text: "The Leap Strike moves up to half its Speed."}
  ]});
  const result = option("The Leap Strike moves up to half its Speed, and it makes one Rend attack.");
  assert.equal(validateActionDefinition(result.items[0].system.definition).ok, true);
  assert.deepEqual(result.items[0].flags.wildpath.conversion.notes, []);
});

test("standalone: only its by-hand utility Action is read; a save beside it keeps its own note", () => {
  const text = "The Leap Strike moves up to half its Speed, and it makes one Rend attack.";
  const save = activity("save", {_id: "actsave000000000", name: "Shove", save: {ability: ["str"], dc: {calculation: "", formula: "15"}},
    damage: {parts: []}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}}});
  const result = option(text, {a: activity("utility", {name: "Leap"}), b: save});
  const [leap, shove] = result.items.filter(item => item.type === "action");
  assert.ok(leap.system.ruleElements.some(rule => rule.id === "move-attack-rend-uses"));
  assert.deepEqual(leap.flags.wildpath.conversion.notes, []);
  assert.ok(!shove.system.ruleElements.some(rule => rule.id?.startsWith("move-attack-")), "the save is not read");
  assert.equal(shove.system.definition.restores, undefined);
  assert.ok(shove.flags.wildpath.conversion.notes.length, "the save keeps its note");
  for ( const note of shove.flags.wildpath.conversion.notes ) assert.ok(result.notes.includes(note), note);
  // A creature's own copy is read with its attacks (convertActor), not here.
  const owned = convertItem({_id: "testLeapStrike01", name: "Leap Strike", type: "feat", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "leap-strike", description: {value: `<p>${text}</p>`}, properties: [], activities: {a: activity("utility")}}},
  {creature: {name: "Leap Strike"}});
  assert.equal(pool(owned), undefined);
});

test("2014 'Before or after teleporting': the teleport fills its one attack, the attack before it noted by hand", () => {
  const bite = {_id: "testDogBite00001", name: "Bite", type: "weapon", system: {source: SRD, properties: [], range: {value: null, units: "ft", reach: 5},
    damage: {base: {number: 1, denomination: 6, types: ["piercing"]}},
    activities: {a: activity("attack", {activation: {type: "action", value: 1, override: false},
      attack: {ability: "dex", bonus: "", type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}})}}};
  const blink = {_id: "testDogBlink0001", name: "Blink", type: "feat", system: {source: SRD, description: {value: "<p>The hound magically teleports, "
    + "along with what it carries, up to 40 feet to an unoccupied space it can see. Before or after teleporting, the hound can make one bite attack.</p>"},
  activities: {a: activity("utility", {activation: {type: "action", value: 1, override: false}})}}};
  const {actor, notes} = convertActor({_id: "testBlinkHound01", name: "Blink Hound", type: "npc", system: {source: SRD, details: {cr: 1},
    abilities: {dex: {value: 16}}, attributes: {hp: {max: 22}, movement: {walk: "40"}}, traits: {size: "med"}}, items: [blink, bite]});
  const teleport = actor.items.find(item => item.name === "Blink");
  assert.deepEqual([teleport.system.definition.teleport, teleport.system.definition.restores], [{distance: 40}, [{resourceId: "move-attack-bite", amount: 1}]]);
  assert.deepEqual(actor.items.find(item => item.name === "Bite").system.definition.costs.anyOf[0], [{capability: "move-attack-bite", amount: 1}]);
  assert.deepEqual(teleport.flags.wildpath.conversion.notes, ["its attack before the teleport is by hand"]);
  assert.ok(notes.includes("Blink: its attack before the teleport is by hand"), notes.join("; "));
  assert.ok(!notes.some(note => note.startsWith("Blink: not automated")), notes.join("; "));
  assert.equal(validateActionDefinition(teleport.system.definition).ok, true);
});
