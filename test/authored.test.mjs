import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {realGapNotes} from "../module/helpers/conversion-notes.mjs";
import {applyAuthored, applyEntry, authoredReport, named, problemsOf, readAuthored, textHash, textOf, unnamed} from "../scripts/content/authored.mjs";
import {checkEntries, checkEntry, knownWords} from "../scripts/content/authored-check.mjs";
import {slugify} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {unmatched, workOf, workText} from "../scripts/content/authored-work.mjs";

// Made-up items and texts.
const TEXT = "<p>This lamp hums. As an action, you can shake it: [[/r 2d6]] sparks. Its holder is @UUID[Compendium.x.Item.y]{Blinded}.</p><p><strong>Flavour.</strong> Old and dented.</p>";
const source = (_id, name, type="equipment", attunement="") => ({_id, name, type, system: {description: {value: TEXT}, attunement, quantity: 1, weight: {value: 1}}});
const flags = (name, notes=[]) => ({wildpath: {source: {identifier: slugify(name)}, conversion: {notes}}});
const action = (id, name, own, notes, definition) => ({_id: id, name, type: "action", img: "a.svg", flags: flags(own, notes), system: {active: true, description: "", ruleElements: [],
  definition: {schemaVersion: 1, id: `action:srd-${slugify(name)}`, label: name, tags: ["magical"], costs: {allOf: [{capability: "action", amount: 1}]}, range: {type: "self"}, targeting: {type: "self"}, ...definition}}});
const BY_HAND = "not automated (save): using it spends its cost; its description says the rest";
const lamp = (name="Humming Lamp", id="lamp", notes=[BY_HAND]) => [source(id, name), {ok: true, notes: ["text: also by hand: Shake it"], clauses: [], items: [
  {_id: `${id}g`, name, type: "gear", img: "a.svg", flags: flags(name, ["text: also by hand: Shake it"]), system: {attunement: "", ruleElements: []}}, action(`${id}a`, `${name} (Shake)`, name, notes)]}];
const blade = (name="Test Blade") => [source("blade", name, "weapon", "required"), {ok: true, notes: [], clauses: [], items: [action("bladea", `${name} (Attack)`, name, [], {
  attack: {type: "melee", statistic: "weapon", defenseKey: "ac", proficient: true}, targeting: {type: "single", required: true, count: 1}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
  damage: [{id: "base", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing"}]})]}];
const dice = (number, faces) => ({type: "dice", number, faces});
const notes = item => item.flags.wildpath.conversion.notes;

test("an item's text is read without its flavour, links or rolls, and its hash is the text's alone", () => {
  assert.equal(textOf(source("a", "A")), "This lamp hums. As an action, you can shake it: 2d6 sparks. Its holder is Blinded.");
  const moved = source("b", "B");
  moved.system.description.value = TEXT.replaceAll("<p>", "<div>").replaceAll("</p>", "</div>");
  assert.equal(textHash(moved), textHash(source("a", "A")));
  moved.system.description.value = TEXT.replace("2d6", "3d6");
  assert.notEqual(textHash(moved), textHash(source("a", "A")));
  assert.deepEqual(named(unnamed({at: "Red Lamp: Go", id: "action:red-lamp-go", other: "red-lamps"}, "Red Lamp"), "Blue Lamp"), {at: "Blue Lamp: Go", id: "action:blue-lamp-go", other: "red-lamps"});
});

test("an entry patches an Action, adds rules, a pool and a new Action, and corrects the notes", () => {
  const [document, result] = lamp(), before = structuredClone(result);
  const entry = {pools: [{maximum: 3, recovery: "longRest"}], ruleElements: [{type: "GrantLight", data: {bright: 10, dim: 20}}], byHand: ["hums near water"],
    actions: {"@{name} (Shake)": {name: "@{name}: Sparks", definition: {targeting: null, range: {type: "self"}, costs: {allOf: [{capability: "action", amount: 1}, {capability: "@{item}", amount: 1}]}, healing: [{expression: dice(2, 6)}]}}},
    add: [{name: "@{name}: Whisper", narrative: true, definition: {range: {type: "self"}}}]};
  const {ok, problems, result: made, dropped} = applyEntry(document, result, entry);
  assert.deepEqual([ok, problems], [true, []]);
  assert.deepEqual(result, before, "the source is untouched");
  const [gear, sparks, whisper] = made.items;
  assert.deepEqual(gear.system.ruleElements.map(rule => rule.type), ["GrantLight"]);
  assert.deepEqual([sparks.name, sparks.system.definition.label, "targeting" in sparks.system.definition, sparks.system.definition.healing[0].id], ["Humming Lamp: Sparks", "Humming Lamp: Sparks", false, "healing-1"]);
  assert.equal(sparks.system.definition.id, "action:srd-humming-lamp-shake", "a patched Action keeps its id");
  assert.equal(sparks.system.ruleElements[0].data.resourceId, "humming-lamp");
  assert.deepEqual(whisper.system.ruleElements, [], "only what spends a pool brings it");
  assert.ok(gear.flags.wildpath.grants.includes(whisper._id));
  assert.deepEqual(notes(sparks), []);
  assert.deepEqual([realGapNotes(notes(whisper)), notes(whisper).length], [[], 1]);
  assert.deepEqual(notes(gear), ["text: hums near water (by hand)"]);
  assert.deepEqual(dropped.includes(BY_HAND), true);
  assert.deepEqual(applyEntry(document, result, entry).result, made, "ids are the same on every run");
});

test("an Action the entry leaves alone keeps its notes", () => {
  const [document, result] = lamp();
  const {result: made} = applyEntry(document, result, {ruleElements: [{type: "GrantSense", data: {sense: "darkvision", range: 60}}]});
  assert.deepEqual(notes(made.items[1]), [BY_HAND]);
});

test("a weapon gets a gear for its rules, its hits a tag, and its Triggers wait for attunement", () => {
  const [document, result] = blade();
  const trigger = (kind, event, match, extra) => ({type: "Trigger", data: {kind, event, match, action: {range: {type: "self"}, targeting: {type: "self"}, healing: [{expression: dice(1, 4)}]}, ...extra}});
  const {ok, problems, result: made} = applyEntry(document, result, {attackRules: [{type: "Modifier", data: {domains: ["damage"], value: 1}}], ruleElements: [
    trigger("reaction", "attack.hit", {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["hit:@{item}"]}), trigger("automation", "turn.started", {}, {predicate: {bloodied: true}})]});
  assert.deepEqual([ok, problems], [true, []]);
  const [gear, attack] = made.items;
  assert.equal(gear.type, "gear");
  assert.ok(gear.flags.wildpath.grants.includes(attack._id));
  assert.ok(attack.system.definition.tags.includes("hit:test-blade"));
  assert.deepEqual(attack.system.ruleElements.map(rule => rule.type), ["Modifier"]);
  const [hit, turn] = gear.system.ruleElements;
  assert.deepEqual(turn.data.predicate, {all: [{bloodied: true}, {not: {equals: {path: "owner.system.attunement", value: "required"}}}]});
  assert.equal(hit.data.whileFeature, gear.flags.wildpath.source.identifier);
  assert.equal(new Set(gear.system.ruleElements.map(rule => rule.id)).size, 2);
  assert.deepEqual(problemsOf(made.items), []);
});

test("an entry with anything wrong is refused whole", () => {
  const refused = (entry, pattern, [document, result]=lamp()) => {
    const applied = applyEntry(document, result, entry);
    assert.equal(applied.ok, false);
    assert.match(applied.problems.join("\n"), pattern);
    assert.equal(applied.result, undefined);
  };
  const good = {type: "GrantSense", data: {sense: "darkvision", range: 60}};
  refused({ruleElements: [good], rules: []}, /unknown entry key "rules"/);
  refused({ruleElements: [good], actions: {"@{name} (Shake)": {defintion: {}}}}, /unknown key "defintion"/);
  refused({ruleElements: [good], actions: {"No Such": {narrative: true}}}, /no Action "No Such"/);
  refused({add: [{name: "@{name} (Shake)", definition: {}}]}, /already/);
  refused({add: [{name: "Boom", definition: {damage: [{expression: {type: "nonsense"}, damageType: "fire"}]}}]}, /damage/);
  // Deeper than the engine's own rule check: in a Trigger's Action, and in an effect's rules.
  refused({ruleElements: [{type: "Trigger", data: {event: "turn.started", action: {save: {ability: "wits", dc: {}}}}}]}, /save/);
  refused({ruleElements: [{type: "Trigger", predicate: {bloodied: true}, data: {event: "turn.started", action: {}}}]}, /goes in its data/);
  refused({add: [{name: "Bless", definition: {effects: [{type: "effect", name: "Blessed", ruleElements: [{type: "NoSuchRule", data: {}}]}]}}]}, /NoSuchRule|type/);
  refused({attackRules: [good]}, /no weapon attack/);
  const potion = lamp();
  potion[0].type = "consumable";
  potion[1].items.shift();
  refused({ruleElements: [good]}, /consumable without gear/, potion);
  const pooled = lamp();
  pooled[1].items[1].system.ruleElements = [{schemaVersion: 1, id: "uses", type: "GrantResource", data: {resourceId: "humming-lamp", maximum: 1}}];
  refused({pools: [{maximum: 2}]}, /already/, pooled);
});

test("authored files are read from a folder outside the repository, by id and text hash", () => {
  const folder = mkdtempSync(join(tmpdir(), "authored-"));
  try {
    const [document, result] = lamp(), [other, otherResult] = lamp("Quiet Lamp", "quiet");
    assert.equal(readAuthored(join(folder, "none")), null);
    assert.throws(() => readAuthored(join(process.cwd(), "authored")), /inside this repository/);
    const rule = {type: "GrantSense", data: {sense: "darkvision", range: 60}};
    mkdirSync(join(folder, "book"));
    writeFileSync(join(folder, "book", "one.json"), JSON.stringify({entries: [{ids: ["lamp"], textHash: textHash(document), ruleElements: [rule]}, {ids: ["quiet"], textHash: "old", ruleElements: [rule]}, {ids: ["gone"], textHash: "x"}]}));
    const authored = readAuthored(join(folder, "book"));
    assert.equal(applyAuthored(document, result, authored).items[0].system.ruleElements.length, 1);
    assert.equal(applyAuthored(other, otherResult, authored), otherResult);
    assert.equal(applyAuthored(other, otherResult, null), otherResult);
    assert.deepEqual([authored.log.applied.length, authored.log.skipped.length, authored.log.refused.length], [1, 1, 0]);
    assert.match(authoredReport(authored), /1 items, 1 skipped, 0 refused, 1 without their item/);
    writeFileSync(join(folder, "book", "two.json"), "{}");
    assert.throws(() => readAuthored(join(folder, "book")), /entries/);
  } finally { rmSync(folder, {recursive: true, force: true}); }
});

test("the check tells what does nothing, what is there twice and what is still by hand", () => {
  const known = knownWords();
  const checks = entry => checkEntry(...lamp(), entry, known).checks.join("\n");
  const ward = {save: {ability: "wits", dc: {value: 12}}, targeting: {type: "single", count: 1}, range: {type: "touch"}};
  assert.equal(checks({add: [{name: "Ward", definition: {...ward, effects: [{type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]}}]}), "");
  assert.match(checks({add: [{name: "Ward", definition: {...ward, sauce: 1, effects: [{type: "condition", conditionId: "sleepy"}]}}]}), /sleepy/);
  assert.match(checks({ruleElements: [{type: "RollMode", data: {domains: ["save.con"], mode: "advantage"}, predicate: {equals: {path: "isHappy", value: true}}}]}), /isHappy[\s\S]*save\.con/);
  assert.match(checks({ruleElements: [{type: "GrantResistance", data: {damageTypes: ["sonic"]}}]}), /"sonic" is no damage type/);
  assert.match(checks({add: [{name: "Pay", definition: {costs: {allOf: [{capability: "no-pool", amount: 1}]}}}]}), /nobody grants the pool "no-pool"/);
  const sense = {type: "GrantSense", data: {sense: "darkvision", range: 60}};
  assert.match(checks({ruleElements: [sense, sense]}), /twice/);
  const [document, result] = lamp(), textHashOf = textHash(document);
  const dump = [{document: {...document, textHash: textHashOf}, items: result.items, notes: result.notes}];
  const report = checkEntries([{ids: ["lamp"], textHash: textHashOf, ruleElements: [sense]}, {ids: ["nobody"], textHash: "x"}], dump, {known, explain: true});
  assert.equal(report.errors, 1);
  assert.match(report.lines.join("\n"), /still by hand[\s\S]*gear "Humming Lamp" \[GrantSense\][\s\S]*REFUSED/);
});

test("the work list has one entry for each text, alike for a weapon's kinds, that applies to all of them", () => {
  const converted = [lamp("Humming Lamp (Brass)", "one"), lamp("Humming Lamp (Tin)", "two"), [{...source("done", "Done"), system: {description: {value: "<p>Done.</p>"}}}, {ok: true, notes: [], clauses: [], items: lamp("Done", "done", [])[1].items.map(item => ({...item, flags: flags("Done")}))}]];
  const {entries, dump, counts} = workOf(converted);
  assert.deepEqual([entries.length, entries[0].ids, dump.length, counts.byHand, counts.actionsByHand], [1, ["one", "two"], 3, 2, 2]);
  assert.equal(entries[0].converted.actions[0].name, "@{name} (Shake)");
  assert.equal("differs" in entries[0].converted, false);
  assert.deepEqual(unmatched(entries, converted), []);
  assert.deepEqual(JSON.parse(workText("book", entries)).entries, JSON.parse(JSON.stringify(entries)));
});
