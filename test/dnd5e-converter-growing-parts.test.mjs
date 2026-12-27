import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertActor, growingParts} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Leftover hydra-heads: parts a creature loses to heavy damage in one turn and grows back at its turn end (the SRD Hydra's
// Multiple Heads), and a Multiattack making as many attacks as it has of them. Synthetic documents in dnd5e's shape; the
// wording is this project's own, shaped as the row.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const doc = text => ({name: "Many Necks", system: {description: {value: `<p>${text}</p>`}}});

const NECKS = "The beast has three necks. Whenever the beast takes 30 damage or more on a single turn, one of its necks dies. "
  + "The beast dies if all its necks are dead. At the end of each of its turns when it has at least one living neck, the beast "
  + "grows two necks for each of its necks that died since its last turn, unless it has taken Cold damage since its last turn. "
  + "The beast regains 15 Hit Points when it grows new necks.";

/** What growingParts reads, in short: its pools, threshold, death, and regrowth. */
const summary = text => {
  const rules = growingParts(doc(text));
  if ( !rules ) return null;
  const byId = Object.fromEntries(rules.map(rule => [rule.id, rule.data]));
  const pool = Object.values(byId).find(data => data.resourceId && !data.resourceId.endsWith("-lost"));
  const grow = Object.entries(byId).find(([id]) => id.endsWith("-grow"))?.[1];
  return {pool: [pool.resourceId, pool.current, pool.maximum],
    threshold: Object.values(byId).find(data => data.event === "damage.taken").predicate.all[0].atLeast.value,
    dies: Object.values(byId).some(data => data.event === "pool.changed"),
    grow: grow ? [grow.action.restores[0].amountExpression.terms[0].value, grow.stoppedBy ?? null, grow.action.healing?.[0].expression.value ?? null]
      : null};
};

test("growingParts: a number of parts lost to heavy damage in one turn, its death at none, and its regrowth", () => {
  assertReads(summary, {reads: [
    {name: "every sentence", text: NECKS, expected: {pool: ["necks", 3, 12], threshold: 30, dies: true, grow: [2, ["cold"], 15]}},
    {name: "no stopping type nor healing", text: "The beast has four tails. Whenever it takes 20 or more damage in one turn, one of its "
      + "tails dies. At the end of each of its turns, it grows one tails for each of its tails that died since its last turn.",
    expected: {pool: ["tails", 4, 16], threshold: 20, dies: false, grow: [1, null, null]}},
    {name: "losing only", text: "The beast has two horns. Whenever it takes 10 damage or more on a single turn, one of its horns dies.",
      expected: {pool: ["horns", 2, 8], threshold: 10, dies: false, grow: null}}
  ], misses: [
    {name: "no count", text: "Whenever the beast takes 30 damage or more on a single turn, one of its necks dies."},
    {name: "no threshold", text: "The beast has three necks. Whenever it is hit, one of its necks dies."},
    {name: "another part dies", text: "The beast has three necks. Whenever it takes 30 damage or more on a single turn, one of its eyes dies."}
  ]});
});

test("growingParts: its rules, each Action valid; the turn end spends the whole lost pool, read from the creature's pools", () => {
  const rules = growingParts(doc(NECKS));
  const byId = Object.fromEntries(rules.map(rule => [rule.id, rule]));
  assert.deepEqual(Object.keys(byId), ["necks-pool", "necks-lost-pool", "necks-lose", "necks-none", "necks-grow", "necks-stopped"]);
  for ( const rule of rules.filter(entry => entry.type === "Trigger") ) assert.equal(validateActionDefinition(rule.data.action).ok, true, rule.id);
  assert.deepEqual(byId["necks-lose"].data.predicate.all, [{atLeast: {path: "event.data.damageThisTurn", value: 30}},
    {not: {atLeast: {path: "event.data.damageBeforeThisTurn", value: 30}}}]);
  assert.deepEqual([byId["necks-lose"].data.action.costs, byId["necks-lose"].data.action.restores],
    [{allOf: [{capability: "necks", amount: 1}]}, [{resourceId: "necks-lost", amount: 1}]]);
  assert.deepEqual(byId["necks-none"].data.action.effects, [{id: "effect-1", type: "condition", conditionId: "dead"}]);
  const lost = {type: "resource-current", resource: "necks-lost"};
  assert.deepEqual(byId["necks-grow"].data.action.costs, {allOf: [{capability: "necks-lost", amount: 1, amountExpression: lost}]});
  const cold = {equals: {path: "actor.flags.wildpath.damageTaken.cold", value: true}};
  assert.deepEqual(byId["necks-grow"].data.predicate.all, [{poolLeft: "necks-lost"}, {poolLeft: "necks"}, {not: cold}]);
  assert.deepEqual(byId["necks-stopped"].data.predicate.all, [{poolLeft: "necks-lost"}, cold]);
  assert.deepEqual(byId["necks-stopped"].data.action.costs, byId["necks-grow"].data.action.costs);
  assert.equal(byId["necks-stopped"].data.action.restores, undefined, "a stopped turn grows nothing");
});

const bite = {_id: "testNeckBite0001", name: "Snap", type: "weapon", system: {source: SRD, properties: [], range: {value: null, units: "ft", reach: 10},
  damage: {base: {number: 1, denomination: 10, types: ["piercing"]}},
  activities: {a: activity("attack", {attack: {ability: "str", bonus: "", type: {value: "melee", classification: "weapon"}},
    damage: {includeBase: true, parts: []}})}}};
const feat = (id, name, text, activities={}) => ({_id: id, name, type: "feat", system: {source: SRD, description: {value: `<p>${text}</p>`},
  activities}});
const beast = items => convertActor({_id: "testNeckBeast001", name: "Neck Beast", type: "npc", system: {source: SRD, details: {cr: 8},
  abilities: {str: {value: 20}}, attributes: {hp: {max: 150}, movement: {walk: "30"}}, traits: {size: "huge"}}, items});

test("Multiattack: as many attacks as a pool of its own holds now, and no attacks read without that pool", () => {
  const multi = feat("testNeckMulti001", "Multiattack", "The beast makes as many Snap attacks as it has necks.", {a: activity("utility")});
  const {actor, notes} = beast([feat("testNecks0000001", "Many Necks", NECKS), multi, bite]);
  const [multiattack] = actor.items.filter(item => item.name === "Multiattack");
  assert.deepEqual(multiattack.system.definition.restores, [{resourceId: "multiattack-snap", amount: 12,
    amountExpression: {type: "resource-current", resource: "necks"}}]);
  assert.equal(multiattack.system.ruleElements.at(-1).data.maximum, 12, "up to the necks' own maximum");
  assert.deepEqual(actor.items.find(item => item.name === "Snap").system.definition.costs,
    {anyOf: [[{capability: "multiattack-snap", amount: 1}], [{capability: "action", amount: 1}]]});
  assert.ok(!notes.some(note => note.startsWith("Multiattack")), notes.join("; "));
  // Without a necks pool it makes no attacks it can count, as before.
  const alone = beast([multi, bite]).actor.items.find(item => item.name === "Multiattack");
  assert.equal(alone.system.definition.restores, undefined);
});

test("an extra Reaction for each part beyond one is a pool counted from the parts; without them it is by hand", () => {
  const reactive = feat("testNeckReact001", "Neck Reactions", "For each neck the beast has beyond one, it gets an extra &amp;Reference[Reaction] that can be "
    + "used only for &amp;Reference[OpportunityAttacks].");
  const {actor, notes} = beast([feat("testNecks0000001", "Many Necks", NECKS), reactive]);
  assert.ok(!notes.some(note => note.startsWith("Neck Reactions")), notes.join("; "));
  assert.deepEqual(actor.items.find(item => item.name === "Neck Reactions").system.ruleElements.map(rule => rule.data), [{
    resourceId: "necks-reactions", label: "Neck Reactions", recovery: "none", pays: ["reaction"], maximum: 11, current: 2,
    actions: {tagsAny: ["opportunity"]},
    atTurnStart: {type: "subtract", terms: [{type: "resource-current", resource: "necks"}, {type: "constant", value: 1}]}}]);
  assert.ok(beast([reactive]).notes.includes("Neck Reactions: an extra Reaction for each neck beyond one, for Opportunity Attacks only, is by hand"));
  assert.deepEqual(beast([feat("testNeckReact001", "Neck Reactions", "It gets an extra Reaction on its turn.")]).notes, []);
});

test("SRD Hydra: its heads, their loss, death and regrowth, and a Multiattack of as many Bites as it has heads", () => {
  const hydra = JSON.parse(readFileSync(new URL("../packs/_source/srd-creatures/hydra-mmHydra000000000.json", import.meta.url), "utf8"));
  const heads = hydra.items.find(item => item.name === "Multiple Heads").system.ruleElements;
  assert.deepEqual(heads.map(rule => rule.id), ["heads-pool", "heads-lost-pool", "heads-lose", "heads-none", "heads-grow", "heads-stopped"]);
  assert.deepEqual(heads[0].data, {resourceId: "heads", label: "Heads", maximum: 20, current: 5, recovery: "none"});
  assert.deepEqual(heads[4].data.stoppedBy, ["fire"]);
  const multiattack = hydra.items.find(item => item.name === "Multiattack");
  assert.deepEqual(multiattack.system.definition.restores[0].amountExpression, {type: "resource-current", resource: "heads"});
  assert.deepEqual(hydra.flags.wildpath.conversion.notes, []);
  assert.equal(hydra.items.find(item => item.name === "Reactive Heads").system.ruleElements[0].data.current, 4);
});

test("SRD Marilith: one Reaction on every turn is a pool set as each turn starts", () => {
  const marilith = JSON.parse(readFileSync(new URL("../packs/_source/srd-creatures/marilith-mmMarilith000000.json", import.meta.url), "utf8"));
  assert.deepEqual(marilith.items.find(item => item.name === "Reactive").system.ruleElements.map(rule => rule.data), [{
    resourceId: "every-turn-reaction", label: "Reactive", recovery: "none", pays: ["reaction"], maximum: 1, current: 0,
    atEveryTurn: {type: "subtract", terms: [{type: "constant", value: 1}, {type: "resource-current", resource: "reaction"}]}}]);
});
