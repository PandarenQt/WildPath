import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {commandedActions} from "../module/adapters/foundry-v14-summons.mjs";

// Gap-analysis G2 read-summon-cost: what a summoned creature's feature costs its summoner. Synthetic documents in dnd5e's
// shape (the newer activities and the older, pre-activity data); all wording is our own.
const LEGACY = {license: "", rules: "2014", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0").slice(0, 16), type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const BOLT = "<p>A bolt of force leaps from the device at one creature it can see.</p>";
// An older dnd5e feature: its activation, range, target and damage on the Item, its kind its action type.
const older = (name, system) => ({_id: `i${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "weapon", effects: [],
  system: {source: LEGACY, description: {value: BOLT}, activation: {type: "none", cost: null, condition: ""}, actionType: "rsak",
    range: {value: 90, units: "ft"}, target: {value: 1, type: "creature"}, damage: {parts: [["2d6", "force"]]}, ...system}});
const newer = (name, activities, system={}) => ({_id: `i${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "feat", effects: [],
  system: {source: LEGACY, identifier: name.toLowerCase().replace(/\W+/g, "-"), description: {value: BOLT}, properties: [], activities, ...system}});
const creature = (id, items) => convertActor({_id: id, name: "Device", type: "npc", items, system: {source: LEGACY, details: {cr: 1},
  abilities: {}, attributes: {hp: {max: 10}, movement: {walk: "15"}, ac: {calc: "natural", flat: 18}}, traits: {size: "sm"}}},
{licensed: () => true});
const actionsOf = result => result.actor.items.filter(item => item.type === "action");
const BONUS = {allOf: [{capability: "bonus-action", amount: 1}]};

test("an object its summoner activates: each feature doing something is its summoner's Bonus Action, costing it nothing", () => {
  // The first action's own and summoner's costs, or null when no Action comes of it or its summoner pays nothing.
  const costs = ({id, item}) => {
    const definition = actionsOf(creature(id, [item]))[0]?.system.definition;
    return definition?.controllerCosts ? [definition.costs, definition.controllerCosts] : null;
  };
  assertReads(costs, {
    reads: [
      {name: "an older feature with no activation", text: {id: "tcoeArtForceBall", item: older("Bolt", {})}, expected: [{allOf: []}, BONUS]},
      {name: "a newer feature with no activation", text: {id: "tcoeArtFlamethro", item: newer("Bolt", {a: activity("attack", {
        activation: {type: "", condition: "", override: false}, attack: {type: {value: "ranged", classification: "spell"}},
        range: {value: "90", units: "ft", override: true}, target: {override: true, template: {}, affects: {type: "creature", count: "1"}}})})},
      expected: [{allOf: []}, BONUS]}
    ],
    misses: [
      {name: "the same feature on a creature not activated", text: {id: "tSomeConstruct00", item: older("Bolt", {})}},
      {name: "a passive trait on the object", text: {id: "tcoeArtForceBall", item: older("Sturdy", {actionType: ""})}},
      {name: "a feature with its own activation", text: {id: "tcoeArtForceBall", item: older("Bolt", {activation: {type: "action", cost: 1}})}}
    ]
  });
  const result = creature("tcoeArtProtector", [older("Bolt", {})]);
  assert.ok(result.notes.some(note => note.startsWith("activation: how near its summoner must be")), "its range and move are by hand");
  assert.ok(!result.notes.some(note => note.includes("passive or triggered")));
  // A floor on the summoner's modifier and setting objects alight are named only when its features say so.
  assert.ok(!result.notes.some(note => /minimum|ignites/.test(note)));
  const said = creature("tcoeArtProtector", [older("Bolt", {description: {value: "<p>It mends for 1d8 + your Intelligence modifier (minimum of +1). The bolt ignites dry wood.</p>"}})]);
  const note = said.notes.find(entry => entry.startsWith("activation:"));
  assert.match(note, /the minimum of \+1 on its summoner's modifier/);
  assert.match(note, /the objects it ignites are by hand$/);
  assert.ok(!creature("tSomeConstruct00", [older("Bolt", {})]).notes.some(note => note.startsWith("activation:")));
});

test("an activated object's feature summoned as a commanded summon is charged once: its summoner's Bonus Action, never also an Action", () => {
  // Checkpoint 7 judged this by reading only: summon.controllerCosts (COMMANDED_SUMMON) must not add a second charge to a
  // feature ACTIVATED already made its summoner's (summoner-paid, costing the object nothing).
  const cannon = creature("tcoeArtForceBall", [older("Bolt", {})]);
  const bolt = actionsOf(cannon)[0];
  assert.deepEqual([bolt.system.definition.costs, bolt.system.definition.controllerCosts], [{allOf: []}, BONUS]);
  const asSummoned = {items: actionsOf(cannon).map(item => ({id: item._id, type: item.type, system: item.system}))};
  assert.deepEqual(commandedActions(asSummoned, BONUS), [], "an Action its summoner already pays for keeps its own terms");
  assert.deepEqual(commandedActions(asSummoned, {allOf: [{capability: "action", amount: 1}]}), []);
  // The bolt above costs nothing of its own, so only the controllerPaid guard keeps a summoner-paid Action that also costs
  // its own Action from being charged the command on top.
  const ACTION = {allOf: [{capability: "action", amount: 1}]};
  for ( const paid of [{controllerCosts: BONUS}, {byController: true}] ) {
    assert.deepEqual(commandedActions({items: [{id: "x", type: "action", system: {definition: {costs: ACTION, ...paid}}}]}, BONUS), [],
      JSON.stringify(paid));
  }
  // The same feature with its own Action (not activated) is the one a command charges, once.
  const own = creature("tSomeConstruct00", [older("Bolt", {activation: {type: "action", cost: 1}})]);
  const ownSummoned = {items: actionsOf(own).map(item => ({id: item._id, type: item.type, system: item.system}))};
  const [update] = commandedActions(ownSummoned, BONUS);
  assert.deepEqual([update["system.definition"].costs, update["system.definition"].controllerCosts],
    [{allOf: [{capability: "action", amount: 1}]}, BONUS]);
});

test("a feature its summoner's Bonus Action uses (dnd5e's \"Bonus Action used by summoner\") is read in older data and on an attack", () => {
  const paid = item => {
    const definition = actionsOf(creature("tConjuredHand000", [item]))[0]?.system.definition;
    return definition?.controllerCosts ? [definition.costs, definition.controllerCosts, Boolean(definition.attack)] : null;
  };
  const used = {type: "bonus", cost: 1, condition: "Bonus Action used by summoner"};
  assertReads(paid, {
    reads: [
      {name: "older data keeps the condition on the Item", text: older("Slam", {activation: used}), expected: [{allOf: []}, BONUS, true]},
      {name: "a newer attack", text: newer("Slam", {a: activity("attack", {activation: {...used, override: false},
        attack: {type: {value: "melee", classification: "spell"}}})}), expected: [{allOf: []}, BONUS, true]}
    ],
    misses: [
      {name: "its own Bonus Action", text: older("Slam", {activation: {type: "bonus", cost: 1, condition: ""}})},
      {name: "another condition", text: older("Slam", {activation: {type: "bonus", cost: 1, condition: "when it is bloodied"}})}
    ]
  });
});

test("itself and each creature of its user's choice within a range: the creatures its user picks there, itself among them", () => {
  const heal = (text, range=10, target={}) => ({...older("Burst", {actionType: "heal", activation: {type: "action", cost: 1}, description: {value: `<p>${text}</p>`},
    range: {value: range, units: "ft"}, target, damage: {parts: [["1d6", "temphp"]]}})});
  const picks = ({text, range, target}) => {
    const targeting = actionsOf(creature("tSomeConstruct00", [heal(text, range, target)]))[0]?.system.definition.targeting;
    return (targeting?.type === "multiple") ? targeting : null;
  };
  const multiple = {type: "multiple", required: true, count: 20, refinementPolicy: {minSelections: 1}};
  assertReads(picks, {
    reads: [
      {text: {text: "A glow gives itself and each creature of your choice within 10 feet of it 1d6 temporary hit points."}, expected: multiple},
      {text: {text: "You give yourself and each creature of your choice within 30 feet of you a ward.", range: 30}, expected: multiple}
    ],
    misses: [
      {name: "another range", text: {text: "A glow gives itself and each creature of your choice within 10 feet of it a ward.", range: 30}},
      {name: "not itself", text: {text: "A glow gives each creature of your choice within 10 feet of it a ward."}},
      {name: "a target of its own", text: {text: "A glow gives itself and each creature of your choice within 10 feet of it a ward.",
        target: {value: 1, type: "creature"}}}
    ]
  });
});
