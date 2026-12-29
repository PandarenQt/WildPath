import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {EFFECT_TYPES} from "../module/helpers/action-configuration.mjs";
import {realGapNotes} from "../module/helpers/conversion-notes.mjs";
import {applyAuthored, applyEntry, authoredReport, named, problemsOf, readAuthored, textHash, textOf, unnamed} from "../scripts/content/authored.mjs";
import {checkEntries, checkEntry, knownWords, wordsOf} from "../scripts/content/authored-check.mjs";
import {CHOICE_EFFECTS, REACTION_EVENTS, lintsOf} from "../scripts/content/authored-lints.mjs";
import {owningItem} from "../module/adapters/foundry-v14-item-outcomes.mjs";
import {TRIGGER_MOMENTS} from "../module/helpers/trigger-builder.mjs";
import {readPack} from "../scripts/content/packs.mjs";
import {flagIssues, flagsOf} from "../scripts/content/authored-flags.mjs";
import {OWN_ATTACK_NOTE, slugify} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {convertedState, unmatched, workOf, workText} from "../scripts/content/authored-work.mjs";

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

/** Read once: every check only looks words up in it. */
const known = knownWords();

test("an item's text is read without its flavour, links or rolls, and its hash is the text's alone", () => {
  assert.equal(textOf(source("a", "A")), "This lamp hums. As an action, you can shake it: 2d6 sparks. Its holder is Blinded.");
  const moved = source("b", "B");
  moved.system.description.value = TEXT.replaceAll("<p>", "<div>").replaceAll("</p>", "</div>");
  assert.equal(textHash(moved), textHash(source("a", "A")));
  moved.system.description.value = TEXT.replace("2d6", "3d6");
  assert.notEqual(textHash(moved), textHash(source("a", "A")));
  assert.deepEqual(named(unnamed({at: "Red Lamp: Go", id: "action:red-lamp-go", other: "red-lamps"}, "Red Lamp"), "Blue Lamp"), {at: "Blue Lamp: Go", id: "action:blue-lamp-go", other: "red-lamps"});
  // A one-word name is as likely data as this item: only whole words, and only ids that start with it.
  const bolt = {ammunition: "crossbowBolt", damageType: "bolt", tags: ["bolt", "crossbow-bolt"], label: "Bolt: Hit", resourceId: "bolt", id: "action:srd-bolt-hit"};
  assert.deepEqual(unnamed(bolt, "Bolt"), {...bolt, label: "@{name}: Hit", resourceId: "@{item}", id: "action:srd-@{item}-hit"});
  assert.deepEqual(named(unnamed(bolt, "Bolt"), "Bolt"), bolt);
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

test("an entry takes away, merges or replaces what the conversion made", () => {
  const [document, result] = lamp();
  const grant = {schemaVersion: 1, id: "uses", type: "GrantResource", data: {resourceId: "humming-lamp", maximum: 3, recovery: "longRest", regain: dice(1, 3)}};
  const [gear, shake] = result.items;
  gear.system.ruleElements = [{schemaVersion: 1, id: "humming-lamp-glow", type: "GrantLight", data: {bright: 5, dim: 10}}];
  shake.system.definition.costs.allOf.push({capability: "humming-lamp", amount: 1});
  shake.system.ruleElements = [grant];
  const twin = (id, damage) => action(id, "Humming Lamp (Burst)", "Humming Lamp", [BY_HAND], {targeting: {type: "single", count: 1}, damage: [{id: "damage-1", expression: dice(damage, 6), damageType: "fire"}]});
  result.items.push(twin("b1", 1), twin("b2", 2));
  gear.flags.wildpath.grants = result.items.slice(1).map(item => item._id);
  const apply = entry => applyEntry(document, result, entry);

  const {ok, problems, result: made} = apply({converted: {"@{item}-glow": null}, pools: [{id: "@{item}", recovery: "none", regain: null, maximum: 5}],
    actions: {"@{name} (Burst) #1": null, "@{name} (Burst) #2": {into: "action:srd-@{item}-shake"}, "action:srd-@{item}-shake": {definition: {targeting: {type: "single", count: 2}}}}});
  assert.deepEqual([ok, problems], [true, []]);
  assert.deepEqual(made.items.map(item => item._id), ["lampg", "lampa"]);
  assert.deepEqual(made.items[0].flags.wildpath.grants, ["lampa"]);
  assert.deepEqual(made.items[0].system.ruleElements, []);
  const own = made.items[1].system;
  assert.deepEqual([own.definition.damage[0].expression.number, own.definition.targeting.count, own.definition.costs.allOf.length], [2, 2, 2]);
  assert.deepEqual(own.ruleElements[0].data, {resourceId: "humming-lamp", maximum: 5, recovery: "none"});
  const replaced = apply({converted: {"@{item}-glow": {type: "GrantSense", data: {sense: "darkvision", range: 60}}}}).result.items[0].system.ruleElements;
  assert.deepEqual(replaced.map(rule => [rule.id, rule.type]), [["humming-lamp-glow", "GrantSense"]]);
  const pooless = apply({pools: [{id: "@{item}", remove: true}], actions: {"@{name} (Shake)": {definition: {costs: {allOf: []}}}}});
  assert.deepEqual([pooless.problems, pooless.result.items[1].system.ruleElements], [[], []]);

  const refused = (entry, pattern) => assert.match(apply(entry).problems.join("\n"), pattern);
  refused({actions: {"@{name} (Burst)": {narrative: true}}}, /2 Actions are called .*#1.*#2/);
  refused({actions: {"@{name} (Burst) #3": null}}, /no Action/);
  refused({actions: {"@{name} (Burst) #1": {into: "@{name} (Burst) #2"}, "@{name} (Burst) #2": null}}, /does not stay/);
  refused({actions: {"@{name} (Burst) #1": {into: "x", name: "y"}}}, /nothing else/);
  refused({pools: [{id: "@{item}", remove: true}]}, /still names the pool/);
  refused({pools: [{id: "other", recovery: "none"}]}, /a new one has a maximum/);
  refused({converted: {nothing: null}}, /no rule "nothing".*humming-lamp-glow/);
  refused({converted: {uses: null}}, /change it in pools/);
  refused({actions: {"@{name} (Shake)": null}, ruleElements: [{type: "Trigger", data: {event: "turn.started", actionId: "action:srd-@{item}-shake"}}]}, /still runs/);
  shake.system.definition.save = {ability: "wits", dc: {value: 12}};
  result.items[2].system.definition.save = {ability: "wits", dc: {value: 14}};
  refused({actions: {"@{name} (Burst) #1": {into: "@{name} (Shake)"}}}, /both have a save/);
});

test("a merge keeps what it did on whom it did it, and a pool outlives the Action that spent it", () => {
  const [document, result] = lamp(), shake = result.items[1];
  const self = {range: {type: "self"}, targeting: {type: "self"}};
  shake.system.definition = {...shake.system.definition, range: {type: "touch"}, targeting: {type: "single", count: 1}, damage: [{id: "damage-1", expression: dice(1, 4), damageType: "fire"}]};
  const extra = (id, name, definition, rules=[]) => { const made = action(id, name, "Humming Lamp", [], definition); made.system.ruleElements = rules; return made; };
  const burst = n => extra(`b${n}`, `Burst ${n}`, {range: {type: "self"}, targeting: {type: "area"}, area: {shape: "cone", size: {value: 15, unit: "ft"}}, damage: [{id: "damage-1", expression: dice(n, 6), damageType: "cold"}]});
  const grant = {schemaVersion: 1, id: "uses", type: "GrantResource", data: {resourceId: "humming-lamp", maximum: 3, recovery: "longRest"}};
  result.items.push(burst(1), burst(2), extra("w", "Warm", {...self, costs: {allOf: [{capability: "humming-lamp", amount: 1}]}, healing: [{id: "healing-1", expression: dice(1, 8)}]}, [grant]), extra("s", "Scald", {...self, damage: [{id: "damage-1", expression: dice(1, 4), damageType: "fire"}], effects: [{type: "condition", conditionId: "prone"}]}));
  const apply = entry => applyEntry(document, result, entry);
  const merged = apply({actions: {"Burst 1": {into: "@{name} (Shake)"}, "Burst 2": {into: "@{name} (Shake)"}, Warm: {into: "@{name} (Shake)"}}});
  assert.deepEqual(merged.problems, []);
  const {damage, area, healing} = merged.result.items[1].system.definition;
  assert.deepEqual([area, healing[0].appliesTo, new Set(damage.map(part => part.id)).size], [undefined, "source", 3]);
  const scalded = apply({actions: {Scald: {into: "@{name} (Shake)"}}}).result.items[1].system.definition;
  assert.deepEqual([scalded.damage.length, scalded.effects[0].appliesTo], [2, undefined], "a leftover's damage and effects are for the target");

  // Its only spender gone, the pool goes with it; unless something new spends it, or the entry changes it.
  const poolsOf = made => made.result.items.flatMap(item => item.system.ruleElements ?? []).filter(rule => rule.type === "GrantResource").map(rule => rule.data.maximum);
  const pay = {name: "Pay", definition: {...self, costs: {allOf: [{capability: "@{item}", amount: 1}]}, healing: [{expression: dice(1, 4)}]}};
  assert.deepEqual(poolsOf(apply({actions: {Warm: null}})), []);
  assert.deepEqual(poolsOf(apply({actions: {Warm: null}, add: [pay]})), [3]);
  assert.deepEqual(poolsOf(apply({actions: {Warm: null}, add: [pay], pools: [{id: "@{item}", maximum: 5}]})), [5]);
  assert.deepEqual(apply({actions: {Warm: null}, pools: [{id: "@{item}", remove: true}]}).problems, []);
  assert.deepEqual(result.items[4].system.ruleElements, [grant], "the conversion itself is never changed");
});

test("a carried area's Actions are filled in as any other", () => {
  const [document, result] = lamp();
  const {problems, result: made} = applyEntry(document, result, {ruleElements: [{type: "CarriedArea", data: {area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {triggers: [
    {on: "area.entered", action: {targeting: {type: "single", count: 1}, range: {type: "self"}, healing: [{expression: dice(1, 4)}]}}]}}}}]});
  assert.deepEqual(problems, []);
  assert.match(made.items[0].system.ruleElements[0].data.area.persistence.triggers[0].action.id, /^action:humming-lamp-carriedarea/);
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
  const {result: early} = applyEntry(...blade(), {ruleElements: [trigger("automation", "turn.started", {}, {attunement: "any"})]});
  assert.equal(early.items[0].system.ruleElements[0].data.predicate, undefined, "one that says when it counts is left as written");
  assert.equal(hit.data.whileFeature, gear.flags.wildpath.source.identifier);
  assert.equal(new Set(gear.system.ruleElements.map(rule => rule.id)).size, 2);
  assert.deepEqual(problemsOf(made.items), []);
});

test("an entry gives its gear stages, a recipe and a harvest", () => {
  const gear = {stages: ["Dormant", "Awake"], recipe: {components: [{item: "Glow Dust", quantity: 2}]}, harvest: {skill: "nature", dc: 12}};
  const {ok, problems, result: made} = applyEntry(...blade(), {gear, ruleElements: [{type: "Modifier", data: {domains: ["save"], valueExpression: {type: "item-stage"}}, predicate: {itemStage: {atLeast: 2}}}]});
  assert.deepEqual([ok, problems], [true, []]);
  const {system} = made.items.find(item => item.type === "gear");
  assert.deepEqual([system.stages, system.recipe, system.harvest], [gear.stages, gear.recipe, gear.harvest]);
});

test("an entry with anything wrong is refused whole", () => {
  const refused = (entry, pattern, [document, result]=lamp()) => {
    const applied = applyEntry(document, result, entry);
    assert.equal(applied.ok, false);
    assert.match(applied.problems.join("\n"), pattern);
    assert.equal(applied.result, undefined);
  };
  const good = {type: "GrantSense", data: {sense: "darkvision", range: 60}};
  refused({gear: {stages: [""]}}, /gear\.stages/);
  refused({gear: {recipe: {components: []}}}, /gear\.recipe/);
  refused({gear: {harvest: {skill: "nature"}}}, /gear\.harvest: a check's dc/);
  refused({gear: {weight: 2}}, /gear\.weight: unknown key/);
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
  const spell = lamp();
  spell[0].type = "spell";
  spell[1].items.shift();
  refused({ruleElements: [good]}, /spell without gear/, spell);
  // A name no reader of a cap knows caps nothing.
  const cap = resources => ({add: [{name: "Daze", definition: {effects: [{type: "effect", name: "Dazed", slug: "@{item}-dazed", ruleElements: [{type: "ResourceCap", data: {resources, maximum: 0}}]}]}}]});
  refused(cap(["bonus-action"]), /caps no "bonus-action"/);
  assert.equal(applyEntry(...lamp(), cap(["bonus", "stabilizing"])).ok, true);
  const pooled = lamp();
  pooled[1].items[1].system.ruleElements = [{schemaVersion: 1, id: "uses", type: "GrantResource", data: {resourceId: "humming-lamp", maximum: 1}}];
  refused({pools: [{maximum: 2}]}, /already/, pooled);
});

test("a rule is judged with the value a choice writes into it", () => {
  const glow = (range, choice) => applyEntry(...lamp(), {add: [{name: "Glow", definition: {range: {type: "self"}, targeting: {type: "self"},
    effects: [{type: "effect", name: "Glow", slug: "@{item}-glow", ruleElements: [{type: "Modifier", data: {domains: ["speed"], valueExpression: {type: "constant", value: range}}},
      {type: "Trigger", data: {event: "turn.started", action: {range: {type: "self"}, targeting: {type: "self"}, healing: [{expression: {type: "constant", value: range}}]}}}]}],
    configuration: [{id: "feet", type: "number", label: "Feet", required: true, min: 5, max: 30, effects: [{type: "bindChoice"}], ...choice}]}}]});
  assert.equal(glow("{{feet}}").ok, true);
  assert.equal(glow("{{feet}}", {type: "option", options: [{id: "far", label: "Far", value: 30}]}).ok, true);
  assert.match(glow("{{feat}}").problems.join(), /numeric/, "no choice writes it");
  assert.match(glow("{{feet}}", {effects: []}).problems.join(), /numeric/, "it is not written in");
  assert.match(glow("{{feet}}", {type: "option", options: [{id: "far", label: "Far", value: "far"}]}).problems.join(), /numeric/, "a word is no number");
  // Only where the choice is written as it is used: an enchanted Item keeps its {{...}}, and so does what the choice's own options add.
  const speed = value => ({schemaVersion: 1, id: "speed", type: "Modifier", data: {domains: ["speed"], valueExpression: {type: "constant", value}}});
  const feet = {id: "feet", type: "number", label: "Feet", required: true, min: 5, max: 30, effects: [{type: "bindChoice"}]};
  const adds = value => ({id: "how", type: "option", label: "How", required: true, effects: [], options: [{id: "far", label: "Far", value: 30, effects: [{type: "add-effects", effects: [{id: "fast", type: "effect", name: "Fast", slug: "fast", ruleElements: [speed(value)]}]}]}]});
  const shine = definition => applyEntry(...lamp(), {add: [{name: "Shine", definition: {range: {type: "self"}, targeting: {type: "self"}, ...definition}}]});
  const enchanting = value => shine({configuration: [{id: "host", type: "select-one", label: "Weapon", required: true, options: [], optionsFrom: {type: "weapons"}}, feet], enchant: {choiceId: "host", key: "shine", effects: [{name: "Shine", ruleElements: [speed(value)]}]}});
  assert.equal(enchanting(5).ok, true);
  assert.match(enchanting("{{feet}}").problems.join(), /numeric/, "an enchantment is not written in");
  assert.equal(shine({configuration: [adds("{{feet}}"), feet]}).ok, true, "a later choice is written into what an earlier one adds");
  assert.match(shine({configuration: [feet, adds("{{feet}}")]}).problems.join(), /numeric/, "an earlier choice is not");
  assert.match(shine({configuration: [{...adds("{{how}}"), effects: [{type: "bindChoice"}]}]}).problems.join(), /numeric/, "nor a choice into its own options");
});

test("the options of a rolled draw only keep parts", () => {
  const drawn = effects => applyEntry(...lamp(), {add: [{name: "Roll", definition: {range: {type: "self"}, targeting: {type: "self"}, effects: [{id: "slow", type: "condition", conditionId: "prone"}],
    draw: {choiceId: "roll", formula: "1d2"}, configuration: [{id: "roll", type: "option", label: "Roll", required: true, effects: [{type: "keepEffect", effectIds: ["slow"], keep: {low: ["slow"], high: []}}],
      options: [{id: "low", label: "1", range: [1, 1], ...(effects ? {effects} : {})}, {id: "high", label: "2", range: [2, 2]}]}]}}]});
  assert.equal(drawn().ok, true);
  assert.equal(drawn([{type: "add-tags", tags: ["low"]}]).ok, false);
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
  const checks = entry => checkEntry(...lamp(), entry, known).checks.join("\n");
  const ward = {save: {ability: "wits", dc: {value: 12}}, targeting: {type: "single", count: 1}, range: {type: "touch"}};
  assert.equal(checks({add: [{name: "Ward", definition: {...ward, effects: [{type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]}}]}), "");
  assert.match(checks({add: [{name: "Ward", definition: {...ward, sauce: 1, effects: [{type: "condition", conditionId: "sleepy"}]}}]}), /sleepy/);
  assert.match(checks({ruleElements: [{type: "RollMode", data: {domains: ["save.con"], mode: "advantage"}, predicate: {equals: {path: "isHappy", value: true}}}]}), /isHappy[\s\S]*save\.con/);
  assert.match(checks({ruleElements: [{type: "GrantResistance", data: {damageTypes: ["sonic"]}}]}), /"sonic" is no damage type/);
  assert.match(checks({add: [{name: "Pay", definition: {costs: {allOf: [{capability: "no-pool", amount: 1}]}}}]}), /nobody grants the pool "no-pool"/);
  const sense = {type: "GrantSense", data: {sense: "darkvision", range: 60}};
  assert.match(checks({ruleElements: [sense, sense]}), /twice/);
  const druid = {type: "class-level", class: "druid"};
  const pool = maximum => ({ruleElements: [{type: "GrantResource", data: {resourceId: "@{item}", label: "Oil", maximum}}]});
  assert.match(checks(pool({type: "add", terms: [{type: "constant", value: 3}, druid]})), /creature without that class/);
  assert.doesNotMatch(checks(pool({type: "table", key: druid, rows: {1: druid}, default: 0})), /creature without that class/);
  const better = {type: "Modifier", data: {domains: ["attack"], value: 1}}, strike = name => ({name, ruleElements: [better], definition: {range: {type: "self"}, targeting: {type: "self"}, healing: [{expression: dice(name.length, 4)}]}});
  assert.equal(checks({add: ["One", "Three"].map(strike)}).includes("twice"), false, "each has it once");
  assert.match(checks({ruleElements: [better], add: [strike("One")]}), /twice/);
  const [paid, spending] = lamp();
  spending.items[1].system.definition.costs.allOf.push({capability: "humming-lamp", amount: 1});
  spending.items[1].system.ruleElements = [{schemaVersion: 1, id: "uses", type: "GrantResource", data: {resourceId: "humming-lamp", maximum: 1}}];
  assert.match(checkEntry(paid, spending, {actions: {"@{name} (Shake)": {definition: {costs: {allOf: []}}}}}, known).checks.join("\n"), /nothing spends its converted pool/);

  const [kept, holding] = lamp();
  holding.items[1].system.definition.costs.allOf.push({capability: "humming-lamp", amount: 1});
  holding.items[1].system.ruleElements = [{schemaVersion: 1, id: "uses", type: "GrantResource", data: {resourceId: "humming-lamp", maximum: 1}}];
  assert.doesNotMatch(checkEntry(kept, holding, {actions: {"@{name} (Shake)": {definition: {costs: {allOf: []}}}},
    ruleElements: [{type: "Trigger", data: {event: "health.zero", zeroHp: {hitPoints: 1, pool: "humming-lamp"}}}]}, known).checks.join("\n"), /converted pool/);

  // Shapes the engine takes and does nothing with; beside each, the one that works.
  const rule = (type, data, predicate) => ({ruleElements: [{type, data, ...(predicate ? {predicate} : {})}]});
  const reaction = (event, data) => rule("Trigger", {kind: "reaction", event, action: {range: {type: "self"}, targeting: {type: "self"}, healing: [{expression: dice(1, 4)}]}, ...data});
  const use = definition => ({add: [{name: "Use", definition}]});
  const near = {atMost: {path: "toSource.{self}.distance", value: 5}}, poisoned = {hasCondition: "poisoned"};
  const reduce = match => reaction("damage.applied", {match, action: {range: {type: "self"}, targeting: {type: "self"}, rider: {reduceDamage: {dice: dice(1, 6)}}}});
  const rider = (event, match, own, triggerPredicate) => reaction(event, {match, ...(triggerPredicate ? {triggerPredicate} : {}), action: {range: {type: "self"}, targeting: {type: "self"}, rider: own}});
  const drops = {equals: {path: "event.data.relations.{self}.wouldDrop", value: true}};
  const others = ["acid", "bludgeoning", "cold", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"].map(type => `damage:${type}`);
  const summons = (range, targeting) => use({range, targeting, ends: {summons: true, fromSource: true}});
  const spend = (requires, min=1) => ({pools: [{maximum: 5}], ...use({range: {type: "self"}, targeting: {type: "self"}, healing: [{id: "healing-1", expression: {type: "constant", value: 1}}], ...(requires ? {requires} : {}),
    configuration: [{id: "charges", type: "number", label: "Charges", min, max: 5, effects: [{type: "spendAmount", resourceId: "@{item}", componentIds: ["healing-1"], collection: "healing"}]}]})});
  const far = {atLeast: {path: "attack.distance", value: 30}}, wet = {equals: {path: "environment.water", value: true}}, sunny = {equals: {path: "inSunlight", value: true}};
  const automatic = data => rule("Trigger", {event: "turn.started", action: {range: {type: "self"}, targeting: {type: "self"}, healing: [{expression: dice(1, 4)}]}, ...data});
  const mending = type => use({range: {type: "self"}, targeting: {type: "self"}, healing: [{id: "mend", expression: dice(1, 4)}],
    configuration: [{id: "how", type: "option", label: "How", required: true, options: [{id: "mend", label: "Mend", value: "mend"}, {id: "rest", label: "Rest", value: "rest"}], effects: [{type, effectIds: ["mend"]}]}]});
  const bound = definition => use({...ward, ...definition, configuration: [{id: "charges", type: "number", label: "Charges", min: 1, max: 3, effects: [{type: "bindChoice"}]}]});
  const chosen = type => use({...ward, damage: [{id: "orb", expression: dice(3, 8), damageType: "acid"}], configuration: [{id: "element", type: "damage-type", label: "Element", required: true,
    options: [{id: "acid", label: "Acid", value: "acid"}, {id: "cold", label: "Cold", value: "cold"}], effects: [{type, componentIds: ["orb"], damageTypeChoiceId: "element"}]}]});
  const pushes = type => use({...ward, push: {distance: 5}, configuration: [{id: "charges", type: "number", label: "Charges", min: 1, max: 3, effects: [{type}]}]});
  const optioned = effects => use({...ward, configuration: [{id: "how", type: "option", label: "How", required: true, options: [{id: "one", label: "One", value: "one", effects}]}]});
  const many = targeting => use({...ward, targeting: {type: "multiple", required: true, ...targeting}});
  const burst = shape => use({range: {type: "ranged", normal: {value: 0, unit: "ft"}}, area: {shape, size: {value: 10, unit: "ft"}}, targeting: {type: "area", notSelf: true}, damage: [{expression: dice(1, 4), damageType: "fire"}]});
  const reaching = targeting => automatic({around: {radius: 10}, action: {targeting: {type: "multiple", required: true, ...targeting}, healing: [{expression: dice(1, 4)}]}});
  const penalty = amount => reaction("attack.hit", {action: {range: {type: "self"}, targeting: {type: "self"}, rider: {attackPenalty: {dice: amount}}}});
  const unresisted = {type: "RollOutcome", data: {domains: ["damage"], outcome: "ignore-resistance", damageTypes: ["fire"]}};
  // A condition row's own endsWhen is kept in its metadata, in an Action and in a Trigger's alike.
  const dazed = {...ward, effects: [{type: "condition", conditionId: "prone", endsWhen: "damaged"}]};
  assert.equal(checks(use(dazed)), "");
  for ( const kind of ["reaction", "automation"] ) assert.equal(checks(rule("Trigger", {kind, event: (kind === "reaction") ? "attack.hit" : "turn.started", action: dazed})), "", kind);
  for ( const [wrong, pattern, right] of [
    [pushes("scale-shove"), /another type is ignored/, pushes("scalePush")],
    [reaction("save.failure", {}), /no Trigger sees this event/, reaction("check.succeeded", {})],
    [reaction("attack.roll", {}), /no Trigger sees this event/, reaction("attack.miss", {})],
    [reaction("attack.hit", {predicate: near, triggerPredicate: near}), /only the first/, reaction("attack.hit", {predicate: near})],
    [rule("Suppress", {actions: {tagsAny: ["spell"]}}, poisoned), /without its creature's conditions/, rule("GrantLight", {bright: 10, dim: 20}, poisoned)],
    [rule("RollMode", {domains: ["attack"], mode: "advantage"}, {tagsAny: ["weapon"]}), /no attack has these tags/, rule("RollMode", {domains: ["attack.weapon"], mode: "advantage"}, {tagsAny: ["ranged"]})],
    [chosen("substitute-damage-type"), /another type is ignored/, chosen("replaceDamageType")],
    [summons({type: "self"}, {type: "none"}), /ends\.summons/, summons({type: "special"}, {type: "single", count: 1})],
    [spend(), /poolLeft/, spend({poolLeft: "@{item}"})],
    [rule("Modifier", {domains: ["defense.ac"], value: 2}, far), /without this fact of the roll/, rule("Modifier", {domains: ["damage"], value: 2}, far)],
    [rule("Modifier", {domains: ["dc.spell"], value: 1}, wet), /without this fact/, rule("ExtraDamage", {domains: ["damage"], expression: dice(1, 4)}, sunny)],
    [rule("Modifier", {domains: ["initiative"], value: 1}, {tagsAny: ["spell"]}), /sees no tags/, rule("Modifier", {domains: ["check"], value: 1}, {tagsAny: ["spell"]})],
    [rule("Modifier", {domains: ["damage"], value: 1}, {tagsAny: ["weapon"]}), /no attack has these tags/, rule("Modifier", {domains: ["damage.weapon"], value: 1}, {tagsAny: ["melee"]})],
    [automatic({match: {sourceTokenId: "{self}"}}), /does not know \{self\}/, automatic({})],
    [automatic({match: {phase: "interrupt"}}), /no phase/, automatic({match: {phase: "after"}})],
    [mending("scale-heal"), /another type is ignored/, mending("keepEffect")],
    [bound({save: {ability: "wits", dc: {value: "{{charges}}"}}}), /here its \{\{/, bound({})],
    [spend(), /poolLeft/, spend(null, 0)],
    [reduce({phase: "before", tagsAny: ["damage:fire"]}), /whole hit/, reduce({phase: "before", tagsAny: ["damage:fire"], notTagsAny: others})],
    [rider("damage.applied", {phase: "interrupt"}, {leaveAt: 1}), /rider\.leaveAt/, rider("damage.applied", {phase: "before"}, {leaveAt: 1})],
    [rider("damage.applied", {phase: "before"}, {critical: true}), /rider\.critical/, rider("attack.hit", {phase: "interrupt"}, {critical: true})],
    [rider("damage.applied", {phase: "interrupt"}, {tags: ["ward"]}, drops), /wouldDrop/, rider("damage.applied", {phase: "before"}, {leaveAt: 1}, drops)],
    [use({...ward, sourceDamage: [{expression: dice(1, 4), damageType: "fire", predicate: poisoned}]}), /row's predicate is never read/, use({...ward, damage: [{expression: dice(1, 4), damageType: "fire", predicate: poisoned, ignoreResistance: true, ignoreImmunity: true}]})],
    [optioned([{type: "add-healing", healing: [{expression: dice(1, 4), predicate: poisoned}]}]), /row's predicate is never read/, optioned([{type: "add-healing", healing: [{id: "more", expression: dice(1, 4), healingType: "temporary"}]}])],
    [reaction("attack.hit", {match: {notTargetTokenId: "{self}"}}), /match reads only/, reaction("attack.hit", {predicate: {not: {equals: {path: "toTarget.{self}.self", value: true}}}})],
    [reaction("attack.hit", {endsEffect: true}), /only an automatic Trigger reads/, automatic({endsEffect: true})],
    [automatic({around: {on: "others", radius: 10}, event: "damage.taken"}), /around\.on "others"/, automatic({around: {on: "others", radius: 10}, event: "creature.died"})],
    [automatic({around: {radius: 10, affects: "allies"}}), /around\.affects/, automatic({around: {radius: 10, affects: "others", includeSelf: true}})],
    [automatic({around: {condition: "grappled"}}), /around\.condition needs around\.from/, automatic({around: {condition: "grappled", from: "it"}})],
    [many({count: 3}), /exactly count targets/, many({count: 3, refinementPolicy: {minSelections: 1}})],
    [many({count: 3}), /exactly count targets/, many({count: 3, repeatable: true})],
    [reaching({count: 3}), /does not read count/, reaching({count: 3, refinementPolicy: {minSelections: 1}})],
    [reaching({count: 3}), /does not read count/, reaching({})],
    [burst("radial"), /when its user stands in it/, burst("emanation")],
    [reaction("attack.hit", {action: {range: {type: "self"}, targeting: {type: "self"}, teleport: {distance: 10}}}), /places no area/, use({range: {type: "self"}, targeting: {type: "self"}, teleport: {distance: 10}})],
    [penalty({type: "add", terms: [dice(1, 6), {type: "constant", value: 2}]}), /a rider's dice are one dice term/, penalty({type: "ability-modifier", ability: "might"})],
    [{add: [{name: "Use", definition: ward, ruleElements: [{...unresisted, data: {...unresisted.data, domains: ["damage.fire"]}}]}]}, /ignore-immunity are read on damage/, {add: [{name: "Use", definition: ward, ruleElements: [unresisted]}]}]
  ] ) {
    assert.match(checks(wrong), pattern);
    assert.equal(checks(right), "", String(pattern));
  }
  // Words the engine reads though no SRD rule has them; beside them, one misspelt in the same place.
  const saver = path => use({...ward, save: {...ward.save, rollModes: [{type: "RollMode", data: {domains: ["save"], mode: "advantage"}, predicate: {equals: {path, value: "undead"}}}]}});
  const granting = tag => rule("Trigger", {event: "action.completed", match: {tagsAll: [tag]}, action: {range: {type: "self"}, targeting: {type: "self"}, healing: [{expression: dice(1, 4)}]}});
  const granted = {name: "Gift", definition: {range: {type: "self"}, targeting: {type: "self"}, effects: [{type: "effect", name: "Gift", slug: "@{item}-gift", ruleElements: [], grantedActions: [{name: "Puff", system: {definition: {tags: ["puffing"], range: {type: "self"}, targeting: {type: "self"}}}}]}]}};
  for ( const [wrong, pattern, right] of [
    [saver("save.savertype"), /reads the fact "save\.savertype"/, saver("save.saverType")],
    [saver("actorSystem.skills.{{skill}}.proficient"), /reads the fact/, saver("actorSystem.skills.{{skill}}.proficiency")],
    [optioned([{type: "add-damage", damage: [{expression: dice(1, 4), damageType: "fire", ignoreResistence: true}]}]), /"Action damage\.ignoreResistence"/, optioned([{type: "add-damage", damage: [{expression: dice(1, 4), damageType: "fire", ignoreResistance: true}]}])],
    [use({...ward, damage: [{expression: dice(1, 4), damageType: "fire", unreducable: true}]}), /"Action damage\.unreducable"/, use({...ward, damage: [{expression: dice(1, 4), damageType: "fire", unreducible: true}]})],
    [use({...ward, sourceDamage: [{expression: dice(1, 4), type: "fire"}]}), /"Action sourceDamage\.type"/, use({...ward, sourceDamage: [{expression: dice(1, 4), damageType: "fire"}]})],
    [rule("Modifier", {domains: ["terrain.ignored.ice"], value: 1}), /applies to "terrain\.ignored\.ice"/, rule("Modifier", {domains: ["terrain.ignore.ice"], value: 1})],
    [rule("Modifier", {domains: ["pools.no-pool.max"], value: 1}), /nobody grants the pool "no-pool"/, {pools: [{maximum: 1}], ...rule("Modifier", {domains: ["pools.humming-lamp.max"], value: 1}), ...use({costs: {allOf: [{capability: "@{item}", amount: 1}]}, range: {type: "self"}, targeting: {type: "self"}})}],
    [{...granting("puffed"), add: [granted]}, /nothing is tagged "puffed"/, {...granting("puffing"), add: [granted]}],
    [rule("Modifier", {domains: ["save"], value: 1}, {hasCondition: "wild-shap"}), /status "wild-shap"/, rule("Modifier", {domains: ["save"], value: 1}, {hasCondition: "wild-shape"})],
    [rule("RollMode", {domains: ["attack"], mode: "advantage"}, {tagsAny: ["weapon"]}), /no attack has these tags/, rule("RollMode", {domains: ["attack"], mode: "advantage"}, {tagsAny: ["unarmed"]})]
  ] ) {
    assert.match(checks(wrong), pattern);
    assert.equal(checks(right), "", String(pattern));
  }
  const carried = light => rule("CarriedArea", {area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {light}}});
  assert.equal(checks(carried({bright: 5, dim: 10})), "");
  assert.match(checks(carried({brightt: 5})), /persistence\.light\.brightt/);

  // The same save in two places is there twice, but not when each asks something else first, nor in the parts of one Action.
  const scare = requires => ({...ward, ...(requires ? {requires} : {}), effects: [{type: "condition", conditionId: "frightened", saveOutcomePolicy: "failure"}]});
  const both = (one, two) => checks({add: [{name: "One", definition: one}, {name: "Two", definition: two}]});
  assert.match(both(scare(), scare()), /twice/);
  assert.match(both(scare({bloodied: true}), scare({bloodied: true})), /twice/);
  assert.match(both(scare({bloodied: true}), scare()), /twice/);
  assert.equal(both(scare({bloodied: true}), scare({not: {bloodied: true}})), "");
  assert.equal(both(scare(), {...scare(), effects: [{type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]}), "", "a different outcome");
  const bitten = id => ({id, type: "effect", name: id, slug: `@{item}-${id}`, ruleElements: [{type: "Trigger", data: {event: "turn.started", action: {damage: [{expression: dice(1, 4), damageType: "acid"}]}}}]});
  assert.equal(checks(use({range: {type: "self"}, targeting: {type: "self"}, effects: [bitten("one"), bitten("two")],
    configuration: [{id: "which", type: "option", label: "Which", required: true, options: ["one", "two"].map(id => ({id, label: id, value: id})), effects: [{type: "keepEffect", effectIds: ["one", "two"], keep: {one: ["one"], two: ["two"]}}]}]})), "");
  // Nor what never comes together: options of two Actions, and Triggers that answer different events or tags.
  const shock = [{expression: dice(2, 6), damageType: "lightning"}], option = name => ({name, ...optioned([{type: "add-damage", damage: shock}]).add[0], ...{name}});
  const plain = {name: "Plain", definition: {...ward, save: undefined, damage: shock}};
  assert.doesNotMatch(checks({add: [option("One"), option("Two")]}), /twice: damage/);
  assert.match(checks({add: [option("One"), plain]}), /twice: damage/);
  const shocks = (event, tag, phase) => ({type: "Trigger", data: {event, ...(tag ? {match: {tagsAll: [tag]}} : {}), ...(phase ? {kind: "reaction"} : {}), action: {targeting: {type: "single"}, damage: shock}}});
  assert.doesNotMatch(checks({ruleElements: [shocks("damage.taken"), shocks("turn.started")]}), /twice/);
  assert.doesNotMatch(checks({ruleElements: [shocks("action.completed", "spell"), shocks("action.completed", "weapon")]}), /twice/);
  assert.match(checks({ruleElements: [shocks("turn.started"), shocks("turn.started")]}), /twice/);
  // What an effect remembers of the damage (`amount`) is no damage; a condition only on whom the Action damaged is read.
  const drained = name => ({name, definition: {...ward, damage: [{expression: dice(name.length, 4), damageType: "acid", saveOutcomePolicy: "failure"}], effects: [{type: "effect", name, slug: `@{item}-${name.toLowerCase()}`, ruleElements: [], amount: {damage: ["acid"]}, whenDamaged: true}]}});
  assert.equal(checks({add: [drained("Sip"), drained("Gulp")]}), "");
  assert.doesNotMatch(checks({add: [{name: "Many", definition: many({count: 3}).add[0].definition}]}), /does not read count/);
  const [document, result] = lamp(), textHashOf = textHash(document);
  const dump = [{document: {...document, textHash: textHashOf}, items: result.items, notes: result.notes}];
  const report = checkEntries([{ids: ["lamp"], textHash: textHashOf, ruleElements: [sense]}, {ids: ["nobody"], textHash: "x"}], dump, {known, explain: true});
  assert.equal(report.errors, 1);
  assert.match(report.lines.join("\n"), /still by hand[\s\S]*gear "Humming Lamp" \[GrantSense\][\s\S]*REFUSED/);
});

test("the check knows the damage, test, area and economy building blocks, and tells where one does nothing", () => {
  const told = (entry, change=document => document) => { const [document, result] = lamp(), {errors, checks} = checkEntry(change(document), result, entry, known); return [...errors, ...checks].join("\n"); };
  const self = {range: {type: "self"}, targeting: {type: "self"}}, heal = {...self, healing: [{expression: {type: "constant", value: 3}}]};
  const is = (path, value) => ({equals: {path, value}}), least = (path, value) => ({atLeast: {path, value}}), context = path => ({type: "context", path});
  const rule = (type, data, predicate) => ({ruleElements: [{type, data, ...(predicate ? {predicate} : {})}]});
  const auto = (event, predicate, data) => rule("Trigger", {event, action: heal, ...(predicate ? {predicate} : {}), ...data});
  const react = (event, predicate, data) => rule("Trigger", {kind: "reaction", event, action: heal, ...(predicate ? {predicate} : {}), ...data});
  const use = (definition, ruleElements=[]) => ({add: [{name: "Use", definition: {...self, ...definition}, ruleElements}]});
  const both = (...entries) => ({ruleElements: entries.flatMap(entry => entry.ruleElements ?? []), add: entries.flatMap(entry => entry.add ?? [])});
  const answer = {type: "Trigger", data: {kind: "reaction", event: "attack.hit"}}, hits = {type: "single", required: true, count: 1};
  const reads = {action: {...self, healing: [{expression: context("event.data.dice.highest")}]}};
  const reduce = reduceDamage => react("damage.applied", null, {match: {phase: "before"}, action: {...self, rider: {reduceDamage}}});
  const half = {type: "divide", numerator: context("event.data.damageByType.fire"), denominator: {type: "constant", value: 2}};
  const burst = (around, tag="sizzling") => auto("action.completed", null, {match: {tagsAny: [tag]}, around: {radius: 5, anchor: "trigger-target", includeAnchor: false, ...around},
    action: {targeting: {type: "multiple", count: 99, notSelf: true}, damage: [{expression: dice(1, 4), damageType: "fire"}]}});
  const sizzle = use({...heal, tags: ["sizzling"]}), sizzled = auto("turn.started", null, {action: {...heal, tags: ["sizzling"]}});
  const reach = (value, tag) => rule("Modifier", {domains: ["reach"], value}, tag && {tagsAny: [tag]});
  const paid = {costs: {allOf: [{capability: "action", amount: 1}]}, replacesAttack: true, healing: heal.healing};
  const brand = componentIds => ({add: [{name: "Brand", definition: {...self, rider: {damage: [{id: "brand", damageType: "fire", expression: dice(1, 6)}]},
    configuration: [{id: "kind", type: "damage-type", label: "Kind", required: true, allowedDamageTypes: ["cold", "acid"], effects: [{type: "replaceDamageType", componentIds, damageTypeChoiceId: "kind"}]}]}, ruleElements: [answer]}]});
  const glow = (...values) => use({effects: [{type: "effect", name: "Glow", slug: "@{item}-glow", ruleElements: [{type: "GrantLight", data: {bright: "{{feet}}", dim: 5}}]}],
    configuration: [{id: "feet", type: "select-one", label: "Feet", required: true, options: values.map(value => ({id: value, label: value, value})), effects: [{type: "bindChoice"}]}]});
  const spark = {type: "effect", name: "Spark", slug: "@{item}-spark", statuses: ["sparked"], ruleElements: [], metadata: {tags: ["spark"]}, duration: {value: 60, units: "seconds"}};
  const marked = ends => both(use({effects: [spark, {type: "effect", name: "Spent", slug: "@{item}-spent", ruleElements: [], duration: {value: 3600, units: "seconds"}}]}), {add: [{name: "Stop", definition: {...self, ends}}]});
  const helper = {actorRef: "helper"};
  const situational = (type, data) => rule(type, {domains: ["check"], onlyWhen: "winding a clock", ...data});
  for ( const [wrong, pattern, right] of [
    // What the engine reads though no SRD rule has it.
    [rule("Modifier", {domains: ["check"], value: 1}, {tagsAny: ["stealthy"]}), /nothing is tagged "stealthy"/, rule("Modifier", {domains: ["check"], value: 1}, {tagsAny: ["stealth"]})],
    [rule("Forbid", {actions: {tagsAny: ["rests:longRest"]}}), /nothing is tagged "rests:longRest"/, rule("Forbid", {actions: {tagsAny: ["rest:longRest"]}})],
    [rule("RollMode", {domains: ["save"], mode: "advantage"}, is("actorSystem.abilities.wits.saveProficiency", true)), /reads the fact/, rule("RollMode", {domains: ["save"], mode: "advantage"}, is("actorSystem.abilities.wits.saveProficient", true))],
    [rule("ExtraDamage", {ids: "burn", domains: ["damage"], expression: dice(1, 4)}), /"ExtraDamage ids"/, rule("ExtraDamage", {id: "burn", domains: ["damage"], expression: dice(1, 4)})],
    [auto("turn.started", null, {actionIds: "use"}), /"Trigger actionIds"/, auto("turn.started", null, {actionId: "use"})],
    [react("attack.hit", null, {action: {...self, rider: {teleportNext: true}}}), /rider\.teleportNext"/, react("attack.hit", null, {action: {...self, rider: {teleportNextTo: true}}})],
    [use({summon: {...helper, endsWithSummoned: true}}), /summon\.endsWithSummoned"/, use({summon: {...helper, endsWithSummoner: true}})],
    [react("attack.hit", least("event.data.dice.same", 2)), /does not tell this fact/, react("damage.applied", least("event.data.dice.same", 2))],
    [auto("damage.taken", least("event.data.damageByType.sonic", 5)), /"sonic" is no damage type/, auto("damage.taken", least("event.data.damageByType.fire", 5))],
    [react("damage.applied", null, reads), /not always known/, react("damage.applied", least("event.data.dice.highest", 1), reads)],
    [reduce({all: true, types: ["sonic"]}), /"sonic" is no damage type/, reduce({all: true, types: ["fire"]})],
    [reduce({dice: {type: "add", terms: [dice(1, 4), half]}, types: ["fire"]}), /one dice term/, reduce({dice: half, types: ["fire"]})],
    [rule("Modifier", {domains: ["check"], modifier: {value: 2}}), /without a number/, situational("Modifier", {value: 2})],
    [rule("RollOutcome", {domains: ["check"], outcome: "evasion"}), /not read on check/, situational("RollOutcome", {outcome: "automatic-success"})],
    [situational("RollOutcome", {domains: ["check", "initiative"], outcome: "automatic-success"}), /not read on initiative/, situational("RollOutcome", {outcome: "automatic-failure"})],
    [rule("Modifier", {domains: ["speed.minimun"], value: 10}), /speed\.minimun/, rule("Modifier", {domains: ["speed.minimum"], value: 10})],
    [auto("test.resolved", is("event.data.ability", "str")), /never has that value/, auto("test.resolved", is("event.data.ability", "might"))],
    [react("test.resolved", is("event.data.test", "save")), /a reaction never sees/, auto("test.resolved", is("event.data.concentration", true))],
    [auto("creature.dropped", is("event.data.reason", "dropped")), /does not tell this fact/, auto("summon.ended", is("event.data.reason", "dropped"))],
    [auto("test.resolved", least("event.data.overheal", 1)), /does not tell this fact/, auto("healing.received", least("event.data.overheal", 1), {match: {tagsAny: ["magical"]}})],
    [auto("healing.received", least("event.data.missesOnTarget", 1)), /does not tell this fact/, auto("action.received", is("event.data.self", false), {match: {tagsAll: ["spell"]}})],
    [auto("damage.taken", least("event.data.landedOn", 1)), /does not tell this fact/, auto("fall.landed", least("event.data.feet", 20))],
    [rule("Modifier", {domains: ["fall.distance"], value: 10}), /fall\.distance/, rule("Modifier", {domains: ["fall.ignored"], value: 10})],
    [auto("damage.taken", least("event.data.healing.overheal", 1)), /does not tell this fact/, auto("action.completed", least("event.data.healing.overheal", 1))],
    [react("damage.applied", least("event.data.reducers.{self}.amount", 1)), /does not tell this fact/, react("damage.reduced", least("event.data.reducers.{self}.amount", 1))],
    [react("attack.hit", is("firstTurn", true)), /does not know firstTurn/, react("attack.hit", is("round", 1), {ownTurn: true})],
    [auto("damage.taken", is("sourceSubtype", "ooze")), /only a reaction knows/, react("attack.hit", is("sourceSubtype", "ooze"))],
    [rule("RollMode", {domains: ["attack"], mode: "advantage"}, is("damaged", true)), /a roll's rule does not know/, rule("RollMode", {domains: ["attack"], mode: "advantage"}, is("attack.firstTurn", true))],
    [use({...heal, requires: is("round", 1)}), /requires does not know/, use({...heal, requires: is("damaged", false)})],
    [both(burst(), sizzled), /raises action\.completed/, both(burst(), sizzle)],
    [both(burst({affects: "enemies"}), sizzle), /creature in its middle/, both(burst({affects: "others"}), sizzle)],
    [both(reach(5, "sizzling"), sizzled), /none of those is lengthened/, both(reach(5, "sizzling"), sizzle)],
    [reach(-5), /only ever made longer/, reach(5)],
    [reach(5, "opportunity"), /cannot select a reach/, reach(5, "attack:weapon")],
    [use(paid, [answer]), /replaces no attack/, use(paid)],
    [react("attack.hit", null, {action: {...self, rider: {push: {distance: 5, self: true}}}}), /push\.self/, use({targeting: hits, range: {type: "touch"}, save: {ability: "wits", dc: {value: 12}}, push: {distance: 5, self: true}})],
    [brand(["bramd"]), /does not have, so nothing/, brand(["brand"])],
    [glow("20", "far"), /ValueExpression/, glow("20", "40")],
    [marked({statuses: ["sparked"]}), /ends "humming-lamp-spent" too/, marked({tags: ["spark"]})],
    [rule("AttunementRequirement", {label: "a bard", alignment: "good"}), /alignment/, rule("AttunementRequirement", {label: "a bard", classes: ["bard"]})],
    [rule("AttunementGroup", {group: "Lamp Set"}), /group/, rule("AttunementGroup", {group: "lamp-set", shares: true})],
    [rule("Unremovable", {tags: []}), /tags/, rule("Unremovable", {tags: ["curse"]})],
    [rule("ControlCreature", {link: "Humming Lamp"}), /link/, rule("ControlCreature", {link: "humming-lamp"})],
    [rule("CompanionLimit", {challenge: 1, levels: {free: 1}}), /levels/, rule("CompanionLimit", {challenge: 1, creatureTypes: ["beast"], sizeAbove: 1, levels: {free: 1, per: 0.25}})],
    [rule("Modifier", {domains: ["attunement.slots"], value: 1}), /attunement\.slots/, rule("Modifier", {domains: ["attunement.max.lamp-set"], value: 1})],
    [rule("Modifier", {domains: ["check"], value: 1}, {timeOfDay: "noon"}), /timeOfDay/, rule("Modifier", {domains: ["check"], value: 1}, {timeOfDay: "night"})],
    [rule("Modifier", {domains: ["check"], value: 1}, {itemCount: {items: []}}), /itemCount/, rule("Modifier", {domains: ["check"], value: 1}, {itemCount: {items: ["humming-lamp", "longsword"], atLeast: 2}})],
    [rule("RollMode", {domains: ["save"], mode: "advantage"}, {creatureCount: {around: "target"}}), /target to count creatures around/, rule("RollMode", {domains: ["attack"], mode: "advantage"}, {creatureCount: {around: "target"}})],
    [rule("Modifier", {domains: ["resources.movement.max"], value: 5}, {creatureCount: {within: 5}}), /before a roll/, rule("Modifier", {domains: ["check"], value: 5}, {creatureCount: {within: 5}})],
    [rule("Modifier", {domains: ["check"], valueExpression: {type: "creature-count", creatureType: "wolf"}}), /"wolf" is no creature type/, rule("Modifier", {domains: ["check"], valueExpression: {type: "creature-count", creatureType: "beast"}})],
    [rule("Modifier", {domains: ["check"], value: 1}, {proficientSkill: "sneaking"}), /is no skill/, rule("Modifier", {domains: ["check"], value: 1}, {proficientSkill: "stealth"})],
    [rule("Modifier", {domains: ["check"], value: 1}, {knowsLanguage: "dragonish"}), /is no language/, rule("Modifier", {domains: ["check"], value: 1}, {knowsLanguage: "draconic"})]
  ] ) {
    assert.match(told(wrong), pattern);
    assert.equal(told(right), "", String(pattern));
  }
  // A Trigger may leave out its own Action by the tag only that has.
  assert.equal(told(auto("action.completed", null, {match: {notTagsAny: ["echoing"]}, action: {...heal, tags: ["echoing"]}})), "");
  const ward = use({effects: [{type: "effect", name: "Ward", slug: "@{item}-ward", ruleElements: [], endsWhen: ["itemGone"]}]});
  assert.equal(told(ward), "");
  assert.match(told(ward, document => ({...document, type: "consumable"})), /used up/);
  // What happens to a creature: death saves, places, distances and sides.
  assert.equal(told(auto("deathSave.resolved", {all: [is("event.data.success", false), least("event.data.failures", 2)]}, {action: {...self, deathSaves: {failures: {set: 0}, successes: {add: 1}}}})), "");
  assert.match(told(auto("test.resolved", least("event.data.failures", 2))), /does not tell this fact/);
  assert.equal(told(rule("ConditionImmunity", {conditions: ["suffocating", "drowning"]})), "");
  assert.equal(told(rule("ResourceCap", {resources: ["deathSaves"], maximum: 0})), "");
  assert.equal(told(use({range: {type: "special"}, targeting: {type: "single"}, swapInitiative: true})), "", "trading Initiative is a known part of an Action");
  assert.equal(told(use({effects: [{type: "effect", name: "Gloom", slug: "@{item}-gloom", ruleElements: [], endsWhen: ["itemLost", {when: "place", where: is("environment.water", false)}]}]})), "");
  assert.equal(told(use({range: {type: "special"}, targeting: {type: "single"}, ends: {control: "hostile"}})), "");
  assert.match(told(use({range: {type: "special"}, targeting: {type: "none"}, ends: {control: "hostile"}})), /act on the summoned creature/);
});

test("the choice effects the check knows are the ones the engine applies, and its reaction events the ones the item sheet offers", () => {
  const engine = readFileSync("module/helpers/action-configuration.mjs", "utf8");
  const body = engine.slice(engine.indexOf("function applyConfigurationEffect(")).split("\n}")[0];
  const handled = [...body.matchAll(/case "([^"]+)"/g)].map(([, type]) => type);
  assert.deepEqual([...new Set([...handled, ...EFFECT_TYPES.keys()])].sort(), [...CHOICE_EFFECTS].sort());
  for ( const {event, kind} of Object.values(TRIGGER_MOMENTS) ) assert.equal(REACTION_EVENTS.includes(event), kind === "reaction", event);
});

test("the work list has one entry for each text, alike for a weapon's kinds, that applies to all of them", () => {
  const converted = [lamp("Humming Lamp (Brass)", "one"), lamp("Humming Lamp (Tin)", "two"), [{...source("done", "Done"), system: {description: {value: "<p>Done.</p>"}}}, {ok: true, notes: [], clauses: [], items: lamp("Done", "done", [])[1].items.map(item => ({...item, flags: flags("Done")}))}]];
  const {entries, dump, counts} = workOf(converted);
  assert.deepEqual([entries.length, entries[0].ids, dump.length, counts.byHand, counts.actionsByHand], [1, ["one", "two"], 3, 2, 2]);
  assert.equal(entries[0].converted.actions[0].name, "@{name} (Shake)");
  assert.equal("differs" in entries[0].converted, false);
  assert.deepEqual(unmatched(entries, converted), []);
  assert.deepEqual(JSON.parse(workText("book", entries)).entries, JSON.parse(JSON.stringify(entries)));
  // What an author copies is whole ("every Action"), and names one Action.
  const [document, result] = lamp();
  result.items[0].system.ruleElements = [{schemaVersion: 1, id: "still", type: "Forbid", data: {actions: {}, options: {}}}];
  result.items.push(action("lampb", "Humming Lamp (Shake)", "Humming Lamp", [], {}));
  const state = convertedState(document, result);
  assert.deepEqual([state.gear.rules[0].data, state.actions.map(entry => entry.name)], [{actions: {}}, ["@{name} (Shake) #1", "@{name} (Shake) #2"]]);
});

test("the SRD packs have next to none of the shapes that do nothing", () => {
  const items = ["srd-items", "srd-creatures", "srd-classes", "actions"].flatMap(pack => readPack("packs/_source", pack)).flatMap(document => document.items ?? [document]);
  // Two areas centred on their user, and one pool whose use is offered while empty.
  assert.deepEqual(items.flatMap(item => lintsOf([item]).map(() => item.name)).sort(),
    ["Bag of Beans (Dump Beans)", "Pipes of the Sewers (Call Swarm of Rats)", "Whelm (Save)"]);
});

test("a creature's Legendary Action casting a spell its own Action casts too says so, and no Multiattack pays it", () => {
  const dragon = readPack("packs/_source", "srd-creatures").find(document => document.name === "Adult Red Dragon");
  const casts = dragon.items.filter(item => /^(Command|Scorching Ray)/.test(item.name));
  assert.deepEqual(casts.map(item => item.name).sort(),
    ["Command", "Command (Commanding Presence)", "Scorching Ray", "Scorching Ray (Fiery Rays)"]);
  assert.deepEqual(casts.find(item => item.name === "Scorching Ray (Fiery Rays)").system.definition.costs,
    {allOf: [{capability: "legendary-action", amount: 1}, {capability: "once-fiery-rays", amount: 1}]});
});

test("the check names the traps that do nothing, and is silent on what the engine reads", () => {
  const self = {range: {type: "self"}, targeting: {type: "self"}}, heal = {...self, healing: [{expression: dice(1, 4)}]};
  const lines = (entry, [document, result]=lamp()) => { const {errors, checks} = checkEntry(document, result, entry, known); return [...errors, ...checks].join("\n"); };
  const is = (path, value) => ({equals: {path, value}});
  const rule = (type, data, predicate) => ({ruleElements: [{type, data, ...(predicate ? {predicate} : {})}]});
  const saves = predicate => rule("Modifier", {domains: ["save"], value: 1}, predicate);
  const speeds = (...rules) => ({ruleElements: rules.flatMap(domains => rule("Modifier", {domains: [domains].flat(), value: 10}).ruleElements)});
  const react = (event, data) => rule("Trigger", {kind: "reaction", event, action: heal, ...data});
  const bind = kinds => ({add: [{name: "Bind", definition: {...self, configuration: [{id: "piece", type: "select-one", label: "Piece", required: true, optionsFrom: {type: "gear", kinds}}],
    enchant: {choiceId: "piece", key: "@{item}", effects: [{name: "Bound", lostOnHit: true, ruleElements: []}]}}}]});
  const counted = item => rule("Modifier", {domains: ["save"], valueExpression: {type: "item-count", items: [item]}});
  const lit = path => rule("RollMode", {domains: ["attack"], mode: "advantage"}, is(path, true));
  const slam = save => ({add: [{name: "Slam", definition: {targeting: {type: "single", count: 1}, range: {type: "touch"}, save: {ability: "might", dc: {value: 12}},
    push: {distance: 10, impact: {expression: dice(1, 6), damageType: "bludgeoning", struck: {save: {ability: "agility", dc: {value: 12}, ...save}}}}}}]});
  const most = key => ({add: [{name: "Pick", definition: {...heal, configuration: [{id: "how", type: "option", label: "How", required: true, [key]: {type: "constant", value: 1}, options: [{id: "1", label: "One", value: 1}]}]}}]});
  for ( const [wrong, pattern, right] of [
    [speeds("speed"), /walking Speed/, speeds(["resources.movement.max", "speed"])],
    [speeds("speed.walk"), /walking Speed/, speeds("speed.fly")],
    [speeds("speed", "speed.multiplier"), /walking Speed/, speeds("speed", "resources.movement.max")],
    [speeds(["speed", "speed.fly"]), /walking Speed/, speeds("speed.multiplier", "speed.walk.multiplier", "speed.minimum", "speed.walk.minimum", "speed.dash", "speed.dash.feet")],
    [bind(["weapon"]), /ammunition/, bind([])],
    [bind(["weapon", "armor"]), /ammunition/, bind(["other"])],
    ...["id:action:srd-use", "attack:melee", "cost:action", "range:reach"].map(tag => [react("attack.hit", {match: {tagsAll: [tag]}}), /never carries/, react("attack.hit", {match: {tagsAll: ["melee"]}})]),
    [react("action.declared", {match: {tagsAll: ["attack:melee"]}}), /never carries/, react("action.declared", {predicate: is("event.data.attacks", true)})],
    [react("damage.applied", {match: {tagsAll: ["id:x"]}}), /never carries/, rule("Trigger", {event: "action.completed", match: {tagsAll: ["id:x"]}, action: heal})],
    [counted("humming-lantern"), /"humming-lantern"/, counted("humming-lamp")],
    [saves({hasFeature: "wizzard"}), /"wizzard"/, saves({hasFeature: "wizard"})],
    [saves({itemCount: {items: ["humming-lantern"]}}), /"humming-lantern"/, saves({itemCount: {items: ["humming-lamp"]}})],
    [react("attack.hit", {whileFeature: "wizzard"}), /"wizzard"/, react("attack.hit", {whileFeature: "wizard"})],
    [rule("GrantSense", {sense: "darkvision", range: 60, extended: true}), /GrantSense extended/, rule("GrantSense", {sense: "darkvision", range: 60, extend: true})],
    [rule("Proficiency", {domains: ["weapon.club"], level: "proficient"}, {hasFeature: "wizzard"}), /"wizzard"/, rule("Proficiency", {domains: ["weapon.club"], level: "proficient"}, {proficientTool: "flute"})],
    [lit("attack.targetPlaces.environment.water"), /reads the fact/, lit("attack.targetPlace.environment.water")],
    [react("attack.hit", {predicate: is("event.data.action.ids", "x")}), /reads the fact/, react("attack.hit", {predicate: is("event.data.action.id", "x")})],
    [rule("Trigger", {event: "action.completed", action: heal, predicate: is("event.data.action.id", "x")}), /does not tell this fact/, react("push.applied", {predicate: is("event.data.action.id", "x")})],
    [react("damage.applied", {match: {tagsAny: ["impacts"]}}), /nothing is tagged/, react("damage.applied", {match: {tagsAny: ["impact"]}})],
    [react("attack.hit", {predicate: is("toSource.{self}.friendly", true)}), /reads the fact "toSource\.\{self\}\.friendly"/, react("attack.hit", {predicate: is("toSource.{self}.hostile", false)})],
    [saves({hasCondition: "@{item}-lit"}), /status "humming-lamp-lit"/, saves({hasCondition: "brass-body"})],
    [saves({hasCondition: "@{item}"}), /status "humming-lamp"/, saves({hasCondition: "brass-body"})],
    [rule("modifier", {domains: ["speed"], value: 10}), /walking Speed/, rule("modifier", {domains: ["speed.fly"], value: 10})],
    [saves({hasFeature: "wizzard"}), /"wizzard"/, saves({hasFeature: "{{class}}"})],
    [saves({related: {creature: "bearer", predicate: {bloodied: true}}}), /has a bearer/, rule("Aura", {radius: 10, affects: "allies", eligible: is("bondedToSource", true),
      ruleElements: saves({related: {creature: "bearer", predicate: {bloodied: true}}}).ruleElements})],
    [rule("Aura", {radius: 10, eligible: is("bondedToBearer", true), ruleElements: saves().ruleElements}), /reads the fact "bondedToBearer"/, rule("Aura", {radius: 10, eligible: is("isSource", false), ruleElements: saves().ruleElements})],
    [slam({abilitys: ["agility"]}), /struck\.save\.abilitys/, slam({abilities: ["agility", "might"]})],
    [most("maxValues"), /configuration\.maxValues/, most("maxValue")]
  ] ) {
    assert.match(lines(wrong), pattern, JSON.stringify(wrong));
    assert.equal(lines(right), "", JSON.stringify(right));
  }

  // A pool of the gear's own has nothing left once the gear is put away; an Action that spends it brings it too, and keeps it.
  const held = endedBy => ({add: [{name: "Hold", definition: {...self, effects: [{type: "effect", name: "Held", slug: "@{item}-held", endsWhen: ["itemGone"],
    ruleElements: [{type: "Trigger", data: {event: "effect.ended", predicate: endedBy, action: {...heal, costs: {allOf: [{capability: "@{item}", amount: 1}]}}}}]}]}}]});
  const stored = place => { const [document, result] = lamp(); result.items[place].system.ruleElements = [{schemaVersion: 1, id: "uses", type: "GrantResource", data: {resourceId: "humming-lamp", maximum: 3}}]; return [document, result]; };
  const gone = is("event.data.endedBy", "itemGone");
  assert.match(lines(held(gone), stored(0)), /only gear grants its pool "humming-lamp"/);
  assert.equal(lines(held({not: gone}), stored(0)), "", "another end");
  assert.equal(lines(held(is("event.data.endedBy", "damaged")), stored(0)), "", "its wound");
  assert.equal(lines(held(gone), stored(1)), "", "an Action brings it");
});

test("another item's name and pool are known by the items file", () => {
  const [document, result] = lamp(), [other, theirs] = lamp("Dented Bell", "bell");
  const pay = pools => ({ids: ["lamp"], textHash: textHash(document), pools: [{maximum: 2}], add: [{name: "Ring", definition: {range: {type: "self"}, targeting: {type: "self"}, healing: [{expression: dice(1, 4)}],
    costs: {anyOf: ["@{item}", ...pools].map(capability => [{capability, amount: 1}])}}}], ruleElements: [{type: "Modifier", data: {domains: ["save"], value: 1}, predicate: {hasFeature: "dented-bell"}}]});
  const dump = [[document, result], [other, theirs]].map(([own, {items, notes}]) => ({document: {...own, textHash: textHash(own)}, items, notes}));
  const lines = (entry, list=dump) => checkEntries([entry], list, {known}).lines.filter(line => line.startsWith("  check:")).join("\n");
  assert.equal(lines(pay(["dented-bell"])), "");
  assert.match(lines(pay(["dented-bells"])), /nobody grants the pool "dented-bells"/);
  assert.match(lines(pay([]), dump.slice(0, 1)), /"dented-bell"/);
  // A choice's cost is paid in one of several too, and the other's pool is known by its name (`@{item}`), whatever its identifier.
  const choose = pool => { const entry = pay([]), [{definition}] = entry.add; delete definition.costs;
    definition.configuration = [{id: "from", type: "select-one", label: "From", required: true, options: [{id: "a", label: "A"}], cost: {anyOf: ["@{item}", pool].map(capability => [{capability, amount: 1}])}}];
    return {...entry, ruleElements: []}; };
  const renamed = structuredClone(dump);
  for ( const item of renamed[1].items ) item.flags.wildpath.source = {...item.flags.wildpath.source, identifier: "dentedbell"};
  assert.equal(lines(choose("dented-bell"), renamed), "");
  assert.match(lines(choose("dented-bells"), renamed), /nobody grants the pool "dented-bells"/);
  // A weapon that converted to nothing but its spell is its own once an entry makes its gear (authored.mjs).
  const spell = (type, castBy) => [dump[0], {document: {...other, type}, items: [{...theirs.items[1], flags: {wildpath: {source: {identifier: "gleam", castBy}, conversion: {notes: []}}}}], notes: []}];
  assert.equal(lines(pay([]), spell("weapon", "Dented Bell")), "");
  assert.match(lines(pay([]), spell("consumable", "Dented Bell")), /"dented-bell"/);
});

test("a weapon's gear and new Actions are its own, not those of the spell it casts, and only gear asks who may attune", () => {
  const [document, result] = blade(), light = {type: "GrantLight", data: {bright: 10, dim: 20}}, who = {type: "AttunementRequirement", data: {label: "a bard", classes: ["bard"]}};
  const cast = {...action("cast", "Test Blade: Gleam", "Gleam", [], {}), flags: {wildpath: {source: {id: "spell", type: "spell", identifier: "gleam", castBy: "Test Blade"}, conversion: {notes: []}}}};
  const sources = items => applyEntry(document, {...result, items}, {ruleElements: [light], add: [{name: "Hum", narrative: true, definition: {range: {type: "self"}}}]}).result.items
    .filter(item => (item.type === "gear") || (item.name === "Hum")).map(({flags: {wildpath: {source: own}}}) => [own.identifier, own.castBy]);
  const own = [["test-blade", undefined], ["test-blade", undefined]];
  assert.deepEqual(sources([cast, ...result.items]), own);
  assert.deepEqual(sources([cast]), own, "with nothing but its spell");

  const [potion, brewed] = lamp();
  potion.type = "consumable";
  brewed.items.shift();
  assert.deepEqual(applyEntry(potion, brewed, {ruleElements: [who]}).result.items.map(item => item.type), ["gear", "action"]);
  assert.equal(applyEntry(document, result, {ruleElements: [who]}).ok, true);
  const feature = {...action("feat", "Test Blade", "Test Blade", [], {}), type: "feature", system: {active: true, ruleElements: []}};
  assert.match(checkEntry(document, {...result, items: [feature, ...result.items]}, {ruleElements: [light]}, known).checks.join("\n"), /converted to a feature/);
  assert.doesNotMatch(checkEntry(document, result, {ruleElements: [light]}, known).checks.join("\n"), /converted to a feature/);
});

test("a consumable that converted to Actions alone gets gear for its rules, which brings them", () => {
  const [document, result] = lamp();
  document.type = "consumable";
  document.system.attunement = "required";
  result.items = result.items.slice(1);
  const {ok, result: made} = applyEntry(document, result, {ruleElements: [{type: "GrantLight", data: {bright: 10, dim: 20}}], add: [{name: "Hum", narrative: true, definition: {range: {type: "self"}}}]});
  assert.equal(ok, true);
  const [gear, ...actions] = made.items;
  assert.deepEqual([gear.type, gear.system.attunement, gear.system.ruleElements.map(rule => rule.type)], ["gear", "required", ["GrantLight"]]);
  assert.deepEqual(gear.flags.wildpath.grants, actions.map(item => item._id), "it brings what converted and what is new");
  // Used up, it is the gear that has one fewer, however the Action that says so came to be.
  const items = new Map(made.items.map(({_id: id, ...item}) => [id, {...item, id, flags: {wildpath: {...item.flags.wildpath, ...((item.type === "action") ? {grantedBy: gear._id} : {})}}}]));
  for ( const {_id: id} of actions ) assert.equal(owningItem({items}, {id}).id, gear._id);
  // One whose Action enchants a weapon (an oil) is no template of one.
  const oil = structuredClone(result);
  oil.items[0].system.definition.enchant = {target: "weapon", effects: []};
  assert.doesNotMatch(applyEntry(document, oil, {ruleElements: [{type: "GrantLight", data: {bright: 10, dim: 20}}]}).problems.join(), /template/);
  // With no rule of its own it stays its Actions, as before; a pool goes on what spends it.
  const {result: plain} = applyEntry(document, result, {pools: [{maximum: 2}], actions: {"@{name} (Shake)": {definition: {costs: {allOf: [{capability: "@{item}", amount: 1}]}}}}});
  assert.deepEqual(plain.items.map(item => [item.type, item.system.ruleElements.map(rule => rule.type)]), [["action", ["GrantResource"]]]);
});

test("an entry sets the flags the engine reads, on its holder or on one Action, and takes the converted ones away", () => {
  const [document, result] = lamp(), offer = {tests: ["attack"], pool: "humming-lamp", reaction: true};
  const [gear, shake] = result.items;
  shake.flags.wildpath.rollModeOffer = offer;
  const apply = entry => applyEntry(document, result, entry);
  const flagsAt = (entry, key) => apply(entry).result.items.map(item => item.flags.wildpath[key]);
  assert.deepEqual(flagsAt({flags: {damageTwice: {tagsAll: ["spell"], once: null}, trained: true}}, "damageTwice"), [{tagsAll: ["spell"], once: null}, undefined]);
  assert.deepEqual(flagsAt({flags: {rollModeOffer: {tests: ["save"]}}}, "rollModeOffer"), [{tests: ["save"]}, undefined], "the entry's in place of the converted");
  assert.deepEqual(flagsAt({flags: {rollModeOffer: null}}, "rollModeOffer"), [undefined, undefined]);
  assert.deepEqual(flagsAt({actions: {"@{name} (Shake)": {flags: {rollModeOffer: null, slotRecall: {dice: dice(1, 4), maxLevel: 4}}}}}, "slotRecall"), [undefined, {dice: dice(1, 4), maxLevel: 4}]);
  assert.deepEqual(flagsAt({ruleElements: [{type: "GrantSense", data: {sense: "darkvision", range: 60}}]}, "rollModeOffer"), [undefined, offer], "left alone, it stays");
  assert.equal(apply({flags: {freeCast: {spells: ["gleam"], resourceId: "@{item}"}}}).result.items[0].flags.wildpath.freeCast.resourceId, "humming-lamp");
  assert.equal(gear.flags.wildpath.source.identifier, "humming-lamp");
  // The converted one goes, not the one its author gives an Action in the same entry.
  assert.deepEqual(flagsAt({flags: {rollModeOffer: null}, actions: {"@{name} (Shake)": {flags: {rollModeOffer: {tests: ["check"]}}}}}, "rollModeOffer"), [undefined, {tests: ["check"]}]);
  // A rule in a cast option's effects is checked as any other.
  assert.match(apply({flags: {castOption: {name: "Far", effects: [{type: "add-effects", effects: [{type: "effect", name: "Far", ruleElements: [{type: "NoSuchRule", data: {}}]}]}]}}}).problems?.join() ?? "", /castOption.*NoSuchRule/);

  const wrong = [[{grants: ["x"]}, /no flag "grants"/], [{trained: "yes"}, /trained: it is true/], [{damageTwice: {tagsAny: ["spell"]}}, /unknown key "tagsAny"/], [{slotRecall: {maxLevel: 4}}, /slotRecall: it needs dice/],
    [{freeCast: {resourceId: "x"}}, /it needs spells/], [{freeCast: {spells: ["gleam"]}}, /it needs resourceId/], [{rollModeOffer: {tests: ["damage"]}}, /tests has a wrong value/], [{rollModeOffer: []}, /an object/],
    [{castOption: {cost: {capability: "x"}, effects: []}}, /it needs name/], [{castOption: {name: "Far", effects: [{type: "scale-nothing"}]}}, /no effect "scale-nothing"/],
    [{castOption: {name: "Far", label: "Far away"}}, /language key/], [{castOption: {slot: true, effects: [{type: "scale-range", factor: 2}]}}, /needs a cost/], [{castOption: {name: "Far", when: {nonsense: 1}}}, /when has a wrong value/]];
  for ( const [flags, pattern] of wrong ) assert.match(apply({flags}).problems.join("\n"), pattern, JSON.stringify(flags));
  assert.match(apply({actions: {"@{name} (Shake)": {flags: {trained: true}}}}).problems.join(), /the entry's own/);
  // Every SRD Item's own are of the shapes an entry may write.
  const own = ["srd-items", "srd-classes"].flatMap(pack => readPack(new URL("../packs/_source", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"), pack)).map(flagsOf).filter(flags => Object.keys(flags).length);
  assert.ok(own.length > 20);
  for ( const flags of own ) assert.deepEqual(flagIssues(flags, {gear: true}), [], JSON.stringify(flags));

  // What they spend, ask for and name is checked as a rule's is.
  const checks = flags => checkEntry(document, result, {flags}, known).checks.join("\n");
  const offered = checks({rollModeOffer: {tests: ["attack"], pool: "humming-lamps", whileStatus: "humming-lamp-lit"}});
  assert.match(offered, /nobody grants the pool "humming-lamps"/);
  assert.match(offered, /nothing gives the status "humming-lamp-lit"/);
  assert.match(checks({freeCast: {spells: ["no-such-spell"], resourceId: "{item}-{spell}"}}), /"no-such-spell"/);
  assert.doesNotMatch(checks({freeCast: {spells: ["no-such-spell"], resourceId: "{item}-{spell}"}}), /nobody grants/);
  assert.match(checks({castOption: {name: "Far", cost: {capability: "humming-lamps", amount: 1}, effects: [{type: "scale-range", factor: 2}]}}), /nobody grants the pool "humming-lamps"/);
  document.system.attunement = "required";
  assert.match(checks({damageTwice: true}), /flag damageTwice is read while it is equipped/);
  assert.doesNotMatch(checks({rollModeOffer: {tests: ["attack"]}}), /is read while it is equipped/);
});

test("the attack a weapon got for want of one gives way to its entry's, whose attacks take its attack rules and its hit tag", () => {
  const [document, result] = blade(), attack = result.items[0].system.definition.attack;
  result.items[0].flags.wildpath.conversion.notes = [OWN_ATTACK_NOTE];
  const strike = (name, rest={}) => ({name, definition: {attack, damage: [{expression: dice(2, 8), damageType: "slashing"}], targeting: {type: "single", count: 1}, range: {type: "reach", distance: {value: 5, unit: "ft"}}}, ...rest});
  const keen = {type: "RollOutcome", data: {domains: ["attack"], outcome: "critical-range", threshold: 19}}, bonus = {type: "Modifier", data: {domains: ["damage"], value: 1}, predicate: {tagsAny: ["hit:@{item}"]}};
  const {ok, result: made} = applyEntry(document, result, {attackRules: [keen], ruleElements: [bonus], add: [strike("@{name}: Cleave"), strike("@{name}: Thrust", {ruleElements: [keen]})]});
  assert.equal(ok, true);
  const [gear, ...attacks] = made.items;
  assert.deepEqual(attacks.map(item => [item.name, item.system.ruleElements.length, item.system.definition.tags.includes("hit:test-blade")]), [["Test Blade: Cleave", 1, true], ["Test Blade: Thrust", 1, true]]);
  assert.deepEqual(gear.flags.wildpath.grants, attacks.map(item => item._id));
  // Named by its entry, it stays.
  assert.equal(applyEntry(document, result, {actions: {"@{name} (Attack)": {narrative: true}}, add: [strike("@{name}: Cleave")]}).result.items.length, 3);
  assert.deepEqual(realGapNotes([OWN_ATTACK_NOTE]), []);
});

test("a pool taken away is not still used by a rule that names its gear, which is spelled alike", () => {
  const [document, result] = blade();
  result.items[0].system.ruleElements = [{schemaVersion: 1, id: "uses", type: "GrantResource", data: {resourceId: "test-blade", maximum: 1}}];
  const entry = {pools: [{id: "@{item}", remove: true}], ruleElements: [{type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {phase: "interrupt", sourceTokenId: "{self}"}, policy: "always", action: {range: {type: "self"}, targeting: {type: "self"}, healing: [{expression: dice(1, 4)}]}}}]};
  const {ok, problems, result: made} = applyEntry(document, result, entry);
  assert.deepEqual([ok, problems], [true, []]);
  assert.equal(made.items[0].system.ruleElements[0].data.whileFeature, "test-blade");
  entry.ruleElements[0].data.action.costs = {allOf: [{capability: "@{item}", amount: 1}]};
  assert.match(applyEntry(document, result, entry).problems.join(), /still names the pool "test-blade"/);
});

test("what reads an extra damage rule's dice by its id as written reads the rule it became, and a damage part's own id stays", () => {
  const [document, result] = blade();
  const read = path => ({atLeast: {path: `event.data.dice.parts.${path}.maximum`, value: 1}});
  const spark = {id: "spark", type: "ExtraDamage", data: {domains: ["damage"], expression: dice(1, 4), damageType: "fire"}};
  const entry = {attackRules: [spark], ruleElements: [{type: "Trigger", data: {kind: "reaction", event: "damage.applied", match: {phase: "interrupt", sourceTokenId: "{self}"}, policy: "always",
    triggerPredicate: {all: [read("spark"), read("base")]}, action: {range: {type: "special"}, targeting: {type: "single", required: true, count: 1}, damage: [{expression: dice(1, 4), damageType: "fire"}]}}}]};
  const {ok, problems, result: made} = applyEntry(document, result, entry);
  assert.deepEqual([ok, problems], [true, []]);
  const [gear, attack] = made.items, [{id}] = attack.system.ruleElements;
  assert.notEqual(id, "spark");
  assert.deepEqual(gear.system.ruleElements[0].data.triggerPredicate.all, [read(id), read("base")]);
  // Two rules of one written id: which is meant can't be told.
  assert.match(applyEntry(document, result, {...entry, attackRules: [spark, {...spark, data: {...spark.data, damageType: "cold"}}]}).problems.join(), /2 rules are called "spark"/);
});

test("the check reads the rules, conditions and saves of an affliction, its stages' too", () => {
  const affliction = {onset: {condition: "dizzy", ruleElements: [{type: "Modifier", data: {domains: ["save"], valueExpression: {type: "context", path: "affliction.buildUp"}}}]},
    stages: [{failures: 1, ruleElements: [{type: "Modifier", data: {domains: ["nonsense"], value: 1}}]}]};
  const words = wordsOf([{system: {definition: {effects: [{type: "effect", name: "Ill", metadata: {affliction}}]}}}]);
  assert.deepEqual([[...words.condition], [...words.fact], [...words["domain:Modifier"]]], [["dizzy"], ["affliction.buildUp"], ["save", "nonsense"]]);
});
