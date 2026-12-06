import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, convertItem, variantOnly} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {requiresContext} from "../module/helpers/combat.mjs";
import {readFileSync} from "node:fs";
import {VARIANT_PATH, creatureVariants, variantSelect} from "../module/helpers/variants.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap cluster p-variant: one stat block printed for several kinds of creature, its "(X Only)" rows usable only by that
// kind (`flags.wildpath.variant`), chosen as it is summoned (`summon.variantChoiceId`) or on its sheet. Synthetic
// documents in dnd5e's shape; the names and wording are this project's own.

test("variantOnly: the kinds a row's name limits it to", () => {
  assertReads(variantOnly, {reads: [
    {name: "one kind", text: "Sting (Hornet Only)", expected: ["hornet"]},
    {name: "two kinds, with a suffix", text: "Gore (Beetle or Hornet Only) (attack)", expected: ["beetle", "hornet"]},
    {name: "three kinds", text: "Howl (Wolf, Owl, or Toad Only)", expected: ["wolf", "owl", "toad"]}
  ], misses: [
    {name: "a form", text: "Bite (Bat or Vampire Form Only)"},
    {name: "its caster", text: "Invisibility (Self Only)"},
    {name: "a target limit", text: "Calm (Affects Beasts Only)"},
    {name: "no limit", text: "Sting"}
  ]});
});

const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const saveActivity = id => ({_id: id, type: "save", sort: 0, activation: {type: "action", override: false}, range: {override: false},
  target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []},
  save: {ability: ["con"], dc: {calculation: "", formula: "12"}}, damage: {onSave: "none", parts: []}});
const row = (n, name, {passive=false}={}) => ({_id: `testRow${String(n).padStart(9, "0")}`, name, type: "feat",
  system: {source: SRD, description: {value: "<p>A test row.</p>"}, activities: passive ? {} : {a: saveActivity(`actRow${String(n).padStart(10, "0")}`)}}});
const bug = names => ({_id: "testBug000000001", name: "Test Bug", type: "npc", system: {source: SRD, details: {cr: 1},
  abilities: {con: {value: 14}}, attributes: {hp: {max: 20}, movement: {walk: "30"}}, traits: {size: "med"}},
items: names.map((entry, n) => row(n, ...[entry].flat()))});
const requiresOf = (converted, name) => converted.actor.items.find(item => item.name === name)?.system.definition?.requires;

test("a stat block of two or more kinds: each kind's Action requires its creature's variant; a passive row is by hand", () => {
  const converted = convertActor(bug(["Sting (Hornet Only)", "Gore (Beetle or Hornet Only)", "Pinch", ["Shell (Beetle Only)", {passive: true}]]));
  assert.deepEqual(requiresOf(converted, "Sting (Hornet Only)"), {equals: {path: VARIANT_PATH, value: "hornet"}});
  assert.deepEqual(requiresOf(converted, "Gore (Beetle or Hornet Only)"), {oneOf: {path: VARIANT_PATH, values: ["beetle", "hornet"]}});
  assert.equal(requiresOf(converted, "Pinch"), undefined, "a row for every kind");
  assert.ok(converted.notes.some(note => note.startsWith("Shell (Beetle Only): variant:")), converted.notes.join("; "));
  for ( const item of converted.actor.items.filter(entry => entry.system.definition) ) {
    assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);
  }
  assert.deepEqual(creatureVariants(converted.actor.items), ["hornet", "beetle"], "what its sheet offers");
  assert.deepEqual(variantSelect(converted.actor.items, "None chosen"), {"": "None chosen", hornet: "Hornet", beetle: "Beetle"});
  assert.equal(variantSelect([], "None chosen"), null);
  // A kind it cannot read beside them (two words, an "and" list) is left open with a note; a form or "Self" is not noted.
  const mixed = convertActor(bug(["Sting (Hornet Only)", "Gore (Beetle Only)", "Ram (Stag Beetle Only)",
    "Buzz (Hornet, Moth, and Gnat Only)", "Bite (Hornet Form Only)", "Shield (Self Only)"]));
  assert.equal(requiresOf(mixed, "Ram (Stag Beetle Only)"), undefined);
  assert.deepEqual(mixed.notes.filter(note => note.includes("its kind is not read")).map(note => note.split(":")[0]),
    ["Ram (Stag Beetle Only)", "Buzz (Hornet, Moth, and Gnat Only)"]);
  // One kind named alone, or forms, are not read as variants.
  for ( const names of [["Sting (Hornet Only)", "Pinch"], ["Bite (Bat or Vampire Form Only)", "Claw (Vampire Form Only)"]] ) {
    const other = convertActor(bug(names));
    assert.equal(other.actor.items.some(item => item.system.definition?.requires), false, names.join(", "));
    assert.deepEqual(creatureVariants(other.actor.items), []);
  }
});

test("its variant gates an Action's requires where the authority and the action bar read it", () => {
  const requires = {all: [{equals: {path: "ownTurn", value: true}}, {equals: {path: VARIANT_PATH, value: "hornet"}}]};
  const actor = variant => ({system: {}, items: [], effects: [], statuses: new Set(), flags: variant ? {wildpath: {variant}} : {}});
  const holds = variant => evaluatePredicate(requires, requiresContext(actor(variant), {game: {}})).ok;
  assert.deepEqual([holds("hornet"), holds("beetle"), holds(null)], [true, false, false]);
});

test("only the GM can change a creature's kind on its sheet, so its owner cannot switch to another kind's Actions", () => {
  const template = readFileSync(new URL("../templates/actor/actor-sheet.hbs", import.meta.url), "utf8");
  assert.match(template, /<select name="flags\.wildpath\.variant" \{\{disabled \(not variantEditable\)\}\}>/u);
  const sheet = readFileSync(new URL("../module/applications/actor-sheet.mjs", import.meta.url), "utf8");
  assert.match(sheet, /context\.variantEditable = this\.isEditable && game\.user\.isGM;/u);
});

const spell = profiles => ({_id: "testSwarmSpell01", name: "Test Swarm", type: "spell", system: {source: SRD, level: 3,
  description: {value: "<p>A bug appears and uses the @UUID[Compendium.x.Actor.testBugBlock0001]{Test Bug} stat block.</p>"},
  duration: {value: "1", units: "minute"}, properties: [],
  activities: {s: {_id: "actSwarmSummon01", type: "summon", sort: 0, activation: {type: "action", override: false},
    range: {units: "ft", value: "30", override: false}, target: {override: false, template: {}, affects: {}}, effects: [],
    consumption: {targets: []}, duration: {units: "inst"}, profiles, summon: {mode: "", prompt: true}}}}});
const forms = [{_id: "p1", count: "", name: "", uuid: "Compendium.x.Actor.testBeetle00001"},
  {_id: "p2", count: "", name: "", uuid: "Compendium.x.Actor.testHornet00001"}];
const CREATURES = {testBugBlock0001: "Compendium.wildpath.test.Actor.bug"};

test("a summon of one stat block in several forms chooses the form as it is cast (summon.variantChoiceId)", () => {
  const converted = convertItem(spell(forms), {creatures: CREATURES, names: {testBeetle00001: "Giant Beetle", testHornet00001: "Giant Hornet"}});
  const {definition} = converted.items[0].system;
  assert.equal(definition.summon.actorRef, CREATURES.testBugBlock0001);
  assert.equal(definition.summon.variantChoiceId, "summon-variant");
  assert.deepEqual(definition.configuration.find(choice => choice.id === "summon-variant").options,
    [{id: "beetle", label: "Giant Beetle"}, {id: "hornet", label: "Giant Hornet"}]);
  assert.equal(validateActionDefinition(definition).ok, true);
  // Without its forms' names, or with one form, it summons the stat block with no choice.
  for ( const other of [convertItem(spell(forms), {creatures: CREATURES}),
    convertItem(spell(forms.slice(0, 1)), {creatures: CREATURES, names: {testBeetle00001: "Giant Beetle"}})] ) {
    const kept = other.items[0].system.definition;
    assert.equal(kept.summon.actorRef, CREATURES.testBugBlock0001);
    assert.equal(kept.summon.variantChoiceId, undefined);
    assert.equal((kept.configuration ?? []).some(choice => choice.id === "summon-variant"), false);
  }
  const shape = summon => validateActionDefinition({schemaVersion: 1, id: "action:s", label: "S", costs: {allOf: []}, summon}).ok;
  assert.deepEqual([shape({actorRef: "Actor.bug", variantChoiceId: "v"}), shape({actorRef: "Actor.bug", variantChoiceId: ""}),
    shape({actorRef: "Actor.bug", variantChoiceId: 3})], [true, false, false]);
});

test("the summoned creature takes the chosen form as its variant; none without the choice", async () => {
  const {createFoundrySummons} = await import("../module/adapters/foundry-v14-summons.mjs");
  const tokens = new Map();
  const flagged = [];
  const scene = {id: "s", tokens: {[Symbol.iterator]: () => tokens.values(), get: id => tokens.get(id)},
    grid: {getOffset: () => ({i: 0, j: 0}), getAdjacentOffsets: ({i, j}) => [{i: i + 1, j}, {i, j: j + 1}],
      getTopLeftPoint: ({i, j}) => ({x: i * 100, y: j * 100})},
    createEmbeddedDocuments: async (type, data) => data.map((entry, i) => { const token = {...entry, id: `g${i}`, parent: scene,
      actor: {items: [], setFlag: async (scope, key, value) => flagged.push([key, value])}}; tokens.set(token.id, token); return token; }),
    deleteEmbeddedDocuments: async () => {}};
  const casterToken = {id: "caster", x: 0, y: 0, parent: scene, getOccupiedGridSpaceOffsets: () => [{i: 0, j: 0}]};
  tokens.set("caster", casterToken);
  const source = {uuid: "Actor.bug", getTokenDocument: async data => ({toObject: () => ({...data})})};
  const summons = createFoundrySummons({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: [scene]},
    companions: {setControllers: async () => {}}, fromUuid: uuid => ({"Scene.s.Token.caster": casterToken, "Actor.bug": source})[uuid] ?? null});
  const summon = async (spec, choices) => summons.afterResolution({options: {actor: {uuid: "Actor.druid"}}, state: {source: {tokenRef: "Scene.s.Token.caster"},
    configuration: {choices}, actionDefinition: {id: "action:swarm", label: "Swarm", summon: {actorRef: "Actor.bug", count: 1, ...spec}}}});
  await summon({variantChoiceId: "summon-variant"}, [{id: "summon-variant", optionId: "hornet"}]);
  assert.deepEqual(flagged, [["variant", "hornet"]]);
  flagged.length = 0;
  await summon({}, [{id: "summon-variant", optionId: "hornet"}]);
  assert.deepEqual(flagged, [], "a summon without variantChoiceId writes none");
});
