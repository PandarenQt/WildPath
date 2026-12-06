import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis G2 read-lair: a 2014 stat block's Lair Actions heading and a Lair Action's timed Difficult Terrain. Synthetic
// documents in dnd5e's shape (the legacy, activity-less form the books keep); all wording is our own.
const SOURCE = {license: "", book: "", rules: "2014"};
const HEADING = "When a creature here has lair options, on initiative count 20 (losing initiative ties) it can use one of its "
  + "lair action options. It can't do so while incapacitated. If surprised, it can't use one until after its first turn.";
const SILENT = "silent: its text names a rule that is not converted (by hand)";
const feat = (id, name, text, system={}) => ({_id: id, name, type: "feat", system: {source: SOURCE, type: {value: "monster"},
  description: {value: `<p>${text}</p>`}, activation: {type: "", cost: null}, actionType: "", target: {}, range: {}, uses: {},
  save: {}, damage: {parts: []}, duration: {}, ...system}});
const lairOption = (id, name, text, system={}) => feat(id, name, text, {activation: {type: "lair", cost: 1}, ...system});
const creature = (items, lair=false) => convertActor({_id: "testLairBeast001", name: "Test Lair Beast", type: "npc",
  system: {source: SOURCE, details: {cr: 10}, abilities: {str: {value: 18}}, attributes: {hp: {max: 150}, movement: {walk: "30"}},
    traits: {size: "lg"}, resources: {legact: {max: 3}, lair: {value: lair}}}, items}, {licensed: () => true, book: "Test"});
const slither = lairOption("testSlither00001", "Lair Action: Slither", "A nearby wall grows a grasping vine for a while.");

test("a Lair Actions heading is the pool its Lair Actions spend and what they require (LAIR_HEADING)", () => {
  // What a Lair Action of a creature with this heading requires; null when nothing is read.
  const required = text => creature([feat("testLairHeading1", "Lair Actions", text), slither])
    .actor.items.find(item => item.name === "Lair Action: Slither").system.definition.requires ?? null;
  const incapacitated = required(HEADING).all[0];
  assertReads(required, {
    reads: [
      {name: "both clauses", text: HEADING, expected: {all: [incapacitated, {not: {hasCondition: "surprised"}}]}},
      {name: "the incapacitated clause alone", text: "On initiative count 20 it can use one of its lair action options. It can't do so "
        + "while incapacitated.", expected: {all: [incapacitated]}}],
    misses: [
      {name: "a heading without either clause", text: "On initiative count 20 it can use one of its lair action options."},
      {name: "no heading", text: "It can't do so while incapacitated. If surprised, it can't use one until after its first turn."}]});
  assert.deepEqual(incapacitated.not.any.map(entry => entry.hasCondition),
    ["incapacitated", "stunned", "paralyzed", "petrified", "unconscious", "dead"], "every condition that includes Incapacitated");

  // The pool, even with dnd5e's lair flag off, once it has a Lair Action; the heading's silent note is gone.
  const {actor, notes} = creature([feat("testLairHeading1", "Lair Actions", HEADING), slither]);
  const pool = rules => rules.find(rule => rule.id === "lair-actions")?.data ?? null;
  assert.deepEqual(pool(actor.items.find(item => item.name === "Traits").system.ruleElements),
    {resourceId: "lair-action", label: "Lair Action", maximum: 1, recovery: "none", refillsAtInitiative: 100});
  assert.ok(!notes.includes(`Lair Actions: ${SILENT}`), notes.join("\n"));
  assert.deepEqual(actor.items.find(item => item.name === "Lair Actions").flags.wildpath.conversion.notes, []);
  assert.equal(validateActionDefinition(actor.items.find(item => item.name === "Lair Action: Slither").system.definition).ok, true);

  // With the flag on, one pool, not two.
  const flagged = creature([feat("testLairHeading1", "Lair Actions", HEADING), slither], true).actor;
  assert.equal(flagged.items.find(item => item.name === "Traits").system.ruleElements.filter(rule => rule.id === "lair-actions").length, 1);
  // A creature with the heading and no Lair Action gets no pool, and its heading names nothing it has.
  const bare = creature([feat("testLairHeading1", "Lair Actions", HEADING)]);
  assert.equal(pool(bare.actor.items.find(item => item.name === "Traits")?.system.ruleElements ?? []), null);
  assert.ok(!bare.notes.includes(`Lair Actions: ${SILENT}`));
  // A Lair Action with no heading stays as it was: no requirement, no pool with the flag off.
  const unheaded = creature([slither]).actor;
  assert.equal(unheaded.items.find(item => item.name === "Lair Action: Slither").system.definition.requires, undefined);
  assert.equal(pool(unheaded.items.find(item => item.name === "Traits")?.system.ruleElements ?? []), null);
});

test("a Lair Action's Difficult Terrain until a later round's initiative count 20 is a lasting area for those rounds (LATER_ROUND)", () => {
  const ground = text => lairOption("testMuck00000001", "Lair Action: Muck", text, {target: {value: 20, units: "ft", type: "square"},
    range: {value: 90, units: "ft"}});
  // The converted option's lasting area: its rounds and its terrain; null when it is no lasting area.
  const area = text => {
    const {persistence, shape, size} = creature([ground(text)]).actor.items.find(item => item.name === "Lair Action: Muck")
      .system.definition.area ?? {};
    return persistence ? {shape, size: size.value, rounds: persistence.duration?.value, terrain: Boolean(persistence.difficultTerrain)} : null;
  };
  assertReads(area, {
    reads: [
      {name: "the next round", text: "The ground there turns to muck; that area is difficult terrain until initiative count 20 on the next round.",
        expected: {shape: "cube", size: 20, rounds: 1, terrain: true}},
      {name: "the round after next", text: "The floor there is difficult terrain until initiative count 20 on the round after next.",
        expected: {shape: "cube", size: 20, rounds: 2, terrain: true}}],
    misses: [
      {name: "no terrain", text: "The ground there glows until initiative count 20 on the next round."},
      {name: "no later round", text: "The ground there turns to muck; that area is difficult terrain."}]});
  const {actor, notes} = creature([ground("That area is difficult terrain until initiative count 20 on the next round.")]);
  assert.ok(!notes.some(note => note.startsWith("Lair Action: Muck: not automated")), notes.join("\n"));
  assert.ok(!notes.some(note => note.includes("area: what else")), notes.join("\n"));
  assert.equal(validateActionDefinition(actor.items.find(item => item.name === "Lair Action: Muck").system.definition).ok, true);
  // A rider sentence beside the terrain is not lost silently: the area is marked by hand.
  const rider = creature([ground("That area is difficult terrain until initiative count 20 on the next round. A creature that ends its turn there "
    + "is dragged 10 feet toward its middle.")]).notes;
  assert.ok(rider.some(note => note.includes("area: what else its description says is by hand")), rider.join("\n"));
});
