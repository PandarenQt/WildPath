import {test} from "node:test";
import assert from "node:assert/strict";
import {realGapNotes} from "../module/helpers/conversion-notes.mjs";
import {missingFacts, REVIEWED, withTextFacts} from "../scripts/content/text-facts.mjs";
import {packDocuments} from "./fixtures/packed.mjs";

const item = (name, description, definition, notes=[], id="a") => ({_id: id, name, type: "action", system: {description, definition, ruleElements: []},
  flags: {wildpath: {source: {id, type: "feat"}, conversion: {notes}}}});

test("a rule a text states and its data lacks is named once, by the data's shape and not its words", () => {
  const text = "<p>Choose a Humanoid. The target has the &amp;Reference[Prone] condition and repeats the save.</p>";
  assert.deepEqual(missingFacts("Hold", text, {}), ["which creature type it can target", "its repeated save", "the condition it gives"]);
  assert.deepEqual(missingFacts("Hold", text, {eligible: "humanoid", conditionId: "prone", repeatSave: {}}), []);
  assert.deepEqual(missingFacts("Hold", "The rug has the Grappled condition (escape DC 13).", {label: "escapeDC"}), ["the DC to escape it"], "a label is no rule");
});

test("a missing fact is a note on the result and its Item, a real gap; a document already partly by hand gets none", () => {
  const storm = item("Storm", "The ground becomes Difficult Terrain.", {});
  const result = withTextFacts({items: [storm], notes: []}, {document: {_id: "a"}});
  assert.deepEqual(result.notes, ["unread: its Difficult Terrain, which its text names, is by hand"]);
  assert.deepEqual([storm.flags.wildpath.conversion.notes, realGapNotes(result.notes)], [result.notes, result.notes]);
  assert.deepEqual(withTextFacts({items: [item("Storm", "It becomes Difficult Terrain.", {}, ["area: the rest is by hand"])], notes: []}).notes, []);
  // A spell its item casts: counted on the spell. A creature's part: named.
  assert.equal(withTextFacts({items: [item("Staff: Storm", "It becomes Difficult Terrain.", {}, [], "b")], notes: []}, {document: {_id: "a"}}).castNotes.length, 1);
  assert.match(withTextFacts({notes: []}, {actor: {name: "Toad", system: {}, items: [item("Bite", "Grappled (escape DC 12)", {})]}}).notes[0], /^Bite: unread: the DC/);
});

test("the SRD packs: every reviewed find is still found, so none outlives its reason", () => {
  const found = new Map();
  const items = [...packDocuments("srd-items").map(entry => [entry.name, entry]),
    ...packDocuments("srd-creatures").flatMap(actor => actor.items.map(entry => [`${actor.name}: ${entry.name}`, entry]))];
  for ( const [name, entry] of items ) {
    const key = REVIEWED[name] ? name : name.split(": ").pop();
    if ( REVIEWED[key] ) found.set(key, new Set([...(found.get(key) ?? []), ...missingFacts("", entry.system.description, entry)]));
  }
  for ( const [name, facts] of Object.entries(REVIEWED) ) for ( const fact of Object.keys(facts) ) assert.ok(found.get(name)?.has(fact), `${name}: ${fact}`);
});

test("features whose whole rule is missing say so (Thief's Reflexes, Fleet Step, Supreme Sneak, Words of Creation)", () => {
  const notes = Object.fromEntries(packDocuments("srd-items").map(entry => [entry.name, entry.flags.wildpath.conversion?.notes ?? []]));
  for ( const name of ["Thief's Reflexes", "Fleet Step", "Supreme Sneak", "Words of Creation", "Alert"] ) assert.ok(realGapNotes(notes[name]).length, name);
});
