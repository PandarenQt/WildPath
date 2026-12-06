import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, readDamageInOneTurn} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap cluster p-damage-threshold: a save its own creature makes once a turn's damage reaches a number (Tasha's Jagged
// Sliver of Tarrasque Tooth). Synthetic documents in dnd5e's shape; the wording is this project's own, shaped as the row.
const BOOK = {license: "", rules: "2014", book: ""};
const BOOK_OPTIONS = {licensed: () => true, book: "A 2014 book"};

test("readDamageInOneTurn: the number of a turn's damage its creature takes, not a swallower's", () => {
  assertReads(readDamageInOneTurn, {reads: [
    {text: "You take 20 or more damage in one turn", expected: 20},
    {text: "If the golem takes 15 damage or more on a single turn, it must succeed on a saving throw.", expected: 15}
  ], misses: [
    {text: "If the worm takes 30 damage or more on a single turn from a creature inside it, it must save."},
    {text: "You take 20 damage."},
    {text: "Whenever you take damage in one turn, roll a die."}
  ]});
});

const sliver = (condition, text, effects=[]) => ({_id: "testFurySliver00", name: "Fury Sliver", type: "equipment", img: "icons/svg/item-bag.svg",
  effects: effects.map(effect => ({type: "base", transfer: false, changes: [], ...effect})),
  system: {source: BOOK, identifier: "fury-sliver", type: {value: "trinket"}, description: {value: text},
    activities: {a: {_id: "actfurysliver000", type: "save", name: "", sort: 0, activation: {type: "special", override: false, condition},
      range: {units: "self", override: false}, target: {override: false, prompt: false, template: {}, affects: {type: "self"}},
      save: {ability: ["wis"], dc: {calculation: "", formula: "16"}}, damage: {parts: []},
      effects: effects.map(effect => ({_id: effect._id, onSave: false}))}}}});

test("converted: a save on the hit that brings its bearer's damage this turn to the number, the rest by hand", () => {
  const text = "<p>Implanted. Once you suffer 20 or more damage within a turn, you must pass a Wisdom save or lose your next turn to anger.</p>";
  const {items, notes} = convertItem(sliver("You take 20 or more damage in one turn", text), BOOK_OPTIONS);
  const triggers = items[0].system.ruleElements.filter(rule => rule.type === "Trigger");
  assert.equal(triggers.length, 1);
  const [{data}] = triggers;
  assert.equal(data.event, "damage.taken");
  assert.deepEqual(data.predicate, {all: [{atLeast: {path: "event.data.damageThisTurn", value: 20}},
    {not: {atLeast: {path: "event.data.damageBeforeThisTurn", value: 20}}}]});
  assert.deepEqual([data.action.save, data.action.targeting, data.action.costs, data.action.effects],
    [{ability: "wits", dc: {value: 16}}, {type: "self"}, {allOf: []}, undefined]);
  assert.equal(validateActionDefinition(data.action).ok, true);
  assert.ok(!notes.some(note => note.includes("passive or triggered")), notes.join("; "));
  assert.ok(notes.some(note => note.includes("what a failed save does is by hand")));
  // An effect its failed save applies is kept, and then nothing is noted by hand for it.
  const marked = convertItem(sliver("You take 20 or more damage in one turn", text,
    [{_id: "effFury000000000", name: "Fury", statuses: ["frightened"], duration: {rounds: 1}}]), BOOK_OPTIONS);
  const [kept] = marked.items[0].system.ruleElements.filter(rule => rule.type === "Trigger");
  assert.equal(kept.data.action.effects.length, 1);
  assert.ok(!marked.notes.some(note => note.includes("what a failed save does is by hand")));
  // An item that needs attunement answers only while attuned, as its other Triggers do.
  const attuned = sliver("You take 20 or more damage in one turn", text);
  attuned.system.attunement = "required";
  const [gated] = convertItem(attuned, BOOK_OPTIONS).items[0].system.ruleElements.filter(rule => rule.type === "Trigger");
  assert.deepEqual(gated.data.predicate.all.at(-1), {not: {equals: {path: "owner.system.attunement", value: "required"}}});
  assert.equal(data.predicate.all.length, 2);
  // Without the wording it stays a passive save by hand.
  const plain = convertItem(sliver("When you are struck", "<p>When you are struck, you must pass a Wisdom save.</p>"), BOOK_OPTIONS);
  assert.ok(!plain.items[0].system.ruleElements.some(rule => rule.type === "Trigger"));
  assert.ok(plain.notes.some(note => note.includes("passive or triggered")));
});
