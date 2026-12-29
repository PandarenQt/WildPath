import assert from "node:assert/strict";
import test from "node:test";

import {MIGRATIONS, actorCreateFix, creatureTypeFix, featureShapeFix, fillFeatureShapes, fortitudeFix, recordFormStatistics, runMigrations, stalePoolIds,
  ownershipFix, removeInheritedOwnership, threatFix, worldPackDocuments}
  from "../module/helpers/migrations.mjs";

test("a pool is stale only when nothing names it and it has no base of its own", () => {
  const pools = [
    {id: "spell-slot.1", base: 0}, {id: "hit-die.d8", base: 0}, {id: "heroic-inspiration", base: 0},
    {id: "focus", base: 0}, {id: "wand-charges", base: 0}, {id: "rage", base: 0}, {id: "hand-made", base: 3}, {id: "gone", base: 0},
    {id: "lamp", base: 0}
  ];
  const documents = [
    // The Item a pool is named after, which no longer grants it.
    {system: {ruleElements: []}, flags: {wildpath: {source: {id: "phbagLamp", type: "consumable", identifier: "lamp"}}}},
    {system: {active: false, ruleElements: [{type: "GrantResource", data: {id: "wand-charges", maximum: 7}}]}},
    {system: {definition: {costs: [{resourceId: "focus", amount: 1}]}}},
    {effects: [{system: {ruleElements: [{type: "Modifier", data: {domains: ["pools.rage.max"]}}]}}]}
  ];
  assert.deepEqual(stalePoolIds(pools, documents), ["gone", "lamp"]);
});

test("a per-Item pool ({item} in its grant: Magic Initiate taken twice) stays while its Item is there", () => {
  const feat = id => ({_id: id, system: {ruleElements: [{type: "GrantResource", data: {resourceId: "free-cast.magic-initiate.{item}"}}]}});
  const pools = [{id: "free-cast.magic-initiate.a"}, {id: "free-cast.magic-initiate.b"}];
  assert.deepEqual(stalePoolIds(pools, [feat("a")]), ["free-cast.magic-initiate.b"], "b's feat is gone");
});

test("an NPC converted before fractional Challenge Ratings gets its fraction back", () => {
  const npc = (threat, challenge) => ({type: "npc", system: {details: {threat}}, flags: {wildpath: {source: {challenge}}}});
  assert.equal(threatFix(npc(0, 0.25)), 0.25);
  assert.equal(threatFix(npc(0.25, 0.25)), null);
  assert.equal(threatFix(npc(3, 0.25)), null, "a GM-raised Challenge Rating is kept");
  assert.equal(threatFix(npc(9, 5)), null, "a whole rating lost no fraction");
  assert.equal(threatFix({type: "npc", system: {details: {threat: 3}}}), null, "no converted rating: left as it is");
  assert.equal(threatFix({type: "character", flags: {wildpath: {source: {challenge: 2}}}}), null);
});

test("a character built by level-up records the Fortitude modifier its Hit Points count for each level", () => {
  const character = (fortitude, extra={}) => ({type: "character", system: {classes: [{id: "fighter", level: 3}],
    abilities: {fortitude: {value: fortitude}}, resources: {health: {base: 28, ...extra}}}});
  assert.equal(fortitudeFix(character(14)), 2);
  assert.equal(fortitudeFix(character(9)), -1);
  assert.equal(fortitudeFix(character(14, {perLevelFortitude: 1})), null, "already recorded");
  assert.equal(fortitudeFix({type: "character", system: {classes: [], abilities: {fortitude: {value: 14}}}}), null,
    "Hit Points typed by hand: nothing to count");
  assert.equal(fortitudeFix({type: "npc", system: {classes: [{}]}}), null);
});

test("an NPC converted before creatures carried a type takes it from its compendium creature", () => {
  const types = new Map([["mmZombie00000000", {type: "undead", subtype: ""}]]);
  const zombie = {type: "npc", _id: "worldCopy", system: {details: {type: ""}}, flags: {wildpath: {source: {id: "mmZombie00000000"}}}};
  assert.deepEqual(creatureTypeFix(zombie, types), {"system.details.type": "undead", "system.details.subtype": ""});
  assert.equal(creatureTypeFix({...zombie, system: {details: {type: "fiend"}}}, types), null, "it has one: left as it is");
  assert.equal(creatureTypeFix({...zombie, flags: {}}, types), null, "no compendium creature");
  assert.equal(creatureTypeFix({type: "character"}, types), null);
  const named = new Map([["name:Owl", {type: "beast"}], ["name:Guard", null]]);
  assert.deepEqual(creatureTypeFix({type: "npc", name: "Owl", system: {details: {}}}, named), {"system.details.type": "beast",
    "system.details.subtype": ""}, "no source: one compendium creature of its name");
  assert.equal(creatureTypeFix({type: "npc", name: "Guard", system: {details: {}}}, named), null, "a name several types share");
});

function world({version=0, isGM=true, active=true, contentStamp="", system="", modules=[]}={}) {
  const settings = {version, contentStamp};
  const user = {isGM};
  const told = [];
  return {
    told,
    settings,
    game: {
      user, users: {activeGM: active ? user : {}},
      system: {flags: {wildpath: {contentStamp: system}}}, modules,
      settings: {get: (_scope, key) => ((key === "contentStamp") ? settings.contentStamp : settings.version),
        set: async (_scope, key, value) => { settings[(key === "contentStamp") ? "contentStamp" : "version"] = value; }},
      i18n: {localize: key => key, format: key => key}
    },
    ui: {notifications: {info: text => told.push(["info", text]), warn: text => told.push(["warn", text])}}
  };
}

test("a re-runnable migration runs again when the converted content changes, once; a failure keeps the old stamp", async () => {
  const {contentStampOf} = await import("../module/helpers/migrations.mjs");
  const ran = [];
  const migrations = [{version: 1, name: "one", run: async () => { ran.push(1); }},
    {version: 2, name: "shapes", rerun: true, run: async () => { ran.push(2); }}];
  const book = stamp => ({id: "wildpath-dnd-players-handbook", active: true, flags: {wildpath: {contentStamp: stamp}}});
  const current = world({version: 2, system: "s1", modules: [book("b1"), {id: "other-module", active: true, flags: {}}]});
  current.settings.contentStamp = `${contentStampOf(current.game)}|migration-2:1`;
  assert.equal(contentStampOf(current.game), "system:s1|wildpath-dnd-players-handbook:b1", "the system's and the converted books'");
  await runMigrations({...current, migrations});
  assert.deepEqual(ran, [], "same content: nothing runs");
  current.game.modules[0].flags.wildpath.contentStamp = "b2";
  await runMigrations({...current, migrations});
  assert.deepEqual(ran, [2], "a book reconverted: the re-runnable one runs again, the others don't");
  assert.equal(current.settings.contentStamp, "system:s1|wildpath-dnd-players-handbook:b2|migration-2:1");
  await runMigrations({...current, migrations});
  assert.deepEqual(ran, [2], "and only once");
  // A world on version 1: migration 2 runs as new, once, not again as a re-run.
  const behind = world({version: 1, system: "s1"});
  await runMigrations({...behind, migrations});
  assert.deepEqual(ran, [2, 2]);
  // A failing re-run keeps the old stamp, so it runs again next start.
  const failing = world({version: 2, system: "s2", contentStamp: "system:s1"});
  const logger = console.warn;
  console.warn = () => {};
  try {
    await runMigrations({...failing, migrations: [{version: 2, name: "shapes", rerun: true, run: async () => { throw new Error("pack gone"); }}]});
  } finally { console.warn = logger; }
  assert.equal(failing.settings.contentStamp, "system:s1");
  // An improved re-runnable migration (its revision) runs again on unchanged content.
  const improved = world({version: 2, system: "s1", contentStamp: "system:s1|migration-2:1"});
  const rerun = [];
  await runMigrations({...improved, migrations: [{version: 2, name: "shapes", rerun: true, revision: 2, run: async () => { rerun.push(2); }}]});
  assert.deepEqual([rerun, improved.settings.contentStamp], [[2], "system:s1|migration-2:2"]);
});

test("migrations run once, in order, on the active GM only, and stop at a failure", async () => {
  const ran = [];
  const migrations = [
    {version: 2, name: "two", run: async () => { ran.push(2); }},
    {version: 1, name: "one", run: async () => { ran.push(1); }}
  ];
  const fresh = world();
  assert.equal(await runMigrations({...fresh, migrations}), 2);
  assert.deepEqual(ran, [1, 2]);
  assert.equal(fresh.settings.version, 2);
  assert.equal(await runMigrations({...fresh, migrations}), 2, "nothing left to run");
  assert.deepEqual(ran, [1, 2]);

  assert.equal(await runMigrations({...world({active: false}), migrations}), 0, "another GM is the active one");
  assert.equal(await runMigrations({...world({isGM: false}), migrations}), 0, "a Player never migrates");

  const failing = world({version: 1});
  const logger = console.warn;
  console.warn = () => {};
  try {
    const result = await runMigrations({...failing, migrations: [...migrations,
      {version: 3, name: "three", run: async () => { throw new Error("broken"); }},
      {version: 4, name: "four", run: async () => { ran.push(4); }}]});
    assert.equal(result, 2, "stops at the failure, with what came before recorded");
  } finally {
    console.warn = logger;
  }
  assert.equal(failing.settings.version, 2);
  assert.ok(!ran.includes(4));
  assert.ok(failing.told.some(([kind, text]) => (kind === "warn") && (text === "WILDPATH.MIGRATION.Failed")));
});

test("feature shapes (migration 5): an Item takes its compendium copy's generalized rules and spellChoice, additively", () => {
  const bond = {schemaVersion: 1, id: "life-bond", type: "Trigger", data: {kind: "shared-healing", event: "healing.applied", from: "summoner"}};
  const other = {schemaVersion: 1, id: "new-modifier", type: "Modifier", data: {domains: ["ac"], value: 1}};
  const pack = {type: "feature", system: {ruleElements: [bond, other]}, flags: {wildpath: {spellChoice: {flag: "mastered", levels: [1, 2]}}}};
  const stored = {type: "feature", system: {ruleElements: [{id: "own", type: "Modifier", data: {}}]}, flags: {wildpath: {}}};
  assert.deepEqual(featureShapeFix(stored, pack), {"system.ruleElements": [{id: "own", type: "Modifier", data: {}}, bond],
    "flags.wildpath.spellChoice": {flag: "mastered", levels: [1, 2]}}, "the shapes it lacks; an unrelated new pack rule is left out");
  const done = {type: "feature", system: {ruleElements: [bond]}, flags: {wildpath: {spellChoice: {flag: "own", levels: [3]}}}};
  assert.equal(featureShapeFix(done, pack), null, "it has them: nothing");
  const edited = {type: "feature", system: {ruleElements: [{...bond, data: {...bond.data, range: 30}}]}, flags: {wildpath: {}}};
  assert.deepEqual(Object.keys(featureShapeFix(edited, pack)), ["flags.wildpath.spellChoice"], "a rule with that id is never replaced");
  const adept = {type: "feature", system: {ruleElements: [{id: "dice", type: "DamageDieMinimum", data: {damageTypes: ["{training:adept}"]}},
    {id: "potent", type: "RollOutcome", data: {outcome: "half-on-success", domains: ["imposed.save"]}}]}};
  assert.equal(featureShapeFix({type: "feature", system: {}}, adept)["system.ruleElements"].length, 2, "a recorded choice's rule; half-on-success");
  assert.equal(featureShapeFix(stored, null), null, "no copy");
  // Revision 3: a test offer (Indomitable's reroll), when it has none.
  const offer = {tests: ["save"], reroll: true, pool: "indomitable", bonus: {type: "class-level", class: "fighter"}};
  assert.deepEqual(featureShapeFix({type: "feature", system: {}, flags: {}}, {type: "feature", system: {}, flags: {wildpath: {testOffer: offer}}}),
    {"flags.wildpath.testOffer": offer});
  assert.equal(featureShapeFix({type: "feature", system: {}, flags: {wildpath: {testOffer: {tests: ["check"]}}}},
    {type: "feature", system: {}, flags: {wildpath: {testOffer: offer}}}), null, "its own is kept");
  // Revision 4: an Action's own `cover.ignored` (Sacred Flame's, copied onto a cleric before the converter wrote it).
  const cover = {schemaVersion: 1, id: "cover-ignored", type: "Modifier", data: {domains: ["cover.ignored"], modifierType: "untyped", value: 2}};
  assert.deepEqual(featureShapeFix({type: "action", system: {ruleElements: []}}, {type: "action", system: {ruleElements: [cover]}}),
    {"system.ruleElements": [cover]});
  // An offer gated by a status per side (Cosmic Omen) brings the pack's rule giving those statuses, not other new rules.
  const omen = {tests: ["save"], side: "both", whileStatus: {allies: "omen-weal", foes: "omen-woe"}};
  const roll = {schemaVersion: 1, id: "omen-roll", type: "Trigger", data: {kind: "automation", event: "rest.completed",
    action: {effects: [{id: "weal", type: "effect", slug: "omen-weal"}, {id: "woe", type: "effect", slug: "omen-woe"}]}}};
  const omenPack = {type: "feature", system: {ruleElements: [roll, other]}, flags: {wildpath: {testOffer: omen}}};
  assert.deepEqual(featureShapeFix({type: "feature", system: {}, flags: {}}, omenPack),
    {"system.ruleElements": [roll], "flags.wildpath.testOffer": omen}, "the gated offer with its roll");
  assert.equal(featureShapeFix({type: "feature", system: {}, flags: {wildpath: {testOffer: {tests: ["save"]}}}}, omenPack), null,
    "its own offer kept: no roll either");
  assert.equal(featureShapeFix({...stored, type: "action"}, pack), null, "another type");
});

test("feature shapes (migration 5): an Item copied without its compendium link is found by its source id, the system's copy first", async () => {
  const potent = {schemaVersion: 1, id: "potent-cantrip", type: "RollOutcome", data: {outcome: "half-on-success", domains: ["imposed.save"]}};
  const docs = {"Compendium.wildpath.srd-items.Item.potent": {toObject: () => ({type: "feature", flags: {wildpath: {source: {id: "potent"}}},
    system: {ruleElements: [potent]}})}};
  const pack = (packageName, uuid) => ({documentName: "Item", metadata: {packageName},
    getIndex: async () => [{uuid, flags: {wildpath: {source: {id: "potent"}}}}]});
  const updates = [];
  const wizard = {id: "wizard", flags: {}, items: [{id: "p", type: "feature", toObject: () => ({_id: "p", type: "feature",
    flags: {wildpath: {source: {id: "potent"}}}, system: {ruleElements: []}})}],
  updateEmbeddedDocuments: async (name, changes) => updates.push(changes)};
  const game = {items: [], actors: [wizard], scenes: [], packs: [pack("wildpath-dnd-players-handbook", "Compendium.book.Item.potent"),
    pack("wildpath", "Compendium.wildpath.srd-items.Item.potent"), pack("some-module", "Compendium.other.Item.potent")]};
  const asked = [];
  await fillFeatureShapes(game, async uuid => { asked.push(uuid); return docs[uuid] ?? null; });
  assert.deepEqual(updates, [[{_id: "p", "system.ruleElements": [potent]}]]);
  assert.deepEqual(asked, ["Compendium.wildpath.srd-items.Item.potent"], "the system's copy, not the book's or another module's");
});

test("feature shapes (migration 5): a summoned steed's Items are found through its summonSource, a feat through its own copy", async () => {
  const bond = {schemaVersion: 1, id: "life-bond", type: "Trigger", data: {kind: "shared-healing", event: "healing.applied", from: "summoner"}};
  const potent = {schemaVersion: 1, id: "potent-cantrip", type: "RollOutcome", data: {outcome: "half-on-success", domains: ["imposed.save"]}};
  const source = id => ({wildpath: {source: {id}}});
  const packs = {
    "Compendium.wildpath.srd-creatures.Actor.steed": {toObject: () => ({items: [{type: "feature", flags: source("bond"),
      system: {ruleElements: [bond]}}]})},
    "Compendium.wildpath.srd-items.Item.potent": {toObject: () => ({type: "feature", flags: source("potent"), system: {ruleElements: [potent]}})}
  };
  const item = (id, data) => ({id, ...data, toObject: () => structuredClone({_id: id, ...data})});
  const updates = [];
  const actor = (id, flags, items) => ({id, flags, items,
    updateEmbeddedDocuments: async (name, changes) => updates.push([id, name, changes])});
  const steed = actor("steed", {wildpath: {summonSource: "Compendium.wildpath.srd-creatures.Actor.steed"}},
    [item("b", {type: "feature", flags: source("bond"), system: {ruleElements: []}})]);
  const wizard = actor("wizard", {}, [item("p", {type: "feature", flags: source("potent"), system: {ruleElements: []},
    _stats: {compendiumSource: "Compendium.wildpath.srd-items.Item.potent"}}), item("h", {type: "feature", flags: source("homebrew"),
    system: {ruleElements: []}})]);
  const game = {items: [], actors: [steed, wizard], scenes: []};
  await fillFeatureShapes(game, async uuid => packs[uuid] ?? null);
  assert.deepEqual(updates, [["steed", "Item", [{_id: "b", "system.ruleElements": [bond]}]],
    ["wizard", "Item", [{_id: "p", "system.ruleElements": [potent]}]]], "the homebrew feature, with no copy, is left as it is");
});

test("an Actor created from old content (import, paste) takes migrations 1 and 3 before it is stored", () => {
  const oldNpc = {type: "npc", system: {details: {threat: 0}}, flags: {wildpath: {source: {challenge: 0.25}}}};
  assert.deepEqual(actorCreateFix(oldNpc), {"system.details.threat": 0.25});
  const oldCharacter = {type: "character", system: {classes: [{}], abilities: {fortitude: {value: 14}}, resources: {health: {}}}};
  assert.deepEqual(actorCreateFix(oldCharacter), {"system.resources.health.perLevelFortitude": 2});
  assert.equal(actorCreateFix({type: "npc", system: {details: {threat: 3}}, flags: {wildpath: {source: {challenge: 3}}}}), null,
    "current content: nothing");
  assert.equal(actorCreateFix({type: "character", system: {classes: [], resources: {health: {}}}}), null);
});

function packOf(documentName, packageType, documents, {locked}={}) {
  // CompendiumCollection#locked (V14): config.locked ?? (metadata.packageType !== "world").
  return {documentName, metadata: {packageType}, locked: locked ?? (packageType !== "world"),
    getDocuments: async () => documents};
}

function oldNpc(id) {
  const updates = [];
  return {id, updates, items: [], effects: [], flags: {}, update: async change => { updates.push(change); },
    toObject: () => ({type: "npc", system: {details: {threat: 0}}, flags: {wildpath: {source: {challenge: 0.5}}}})};
}

test("world migrations reach the world's own unlocked packs, never locked, system or module packs", async () => {
  const world = oldNpc("world"), open = oldNpc("open"), closed = oldNpc("closed"), system = oldNpc("system"), module = oldNpc("module");
  const game = {actors: [world], scenes: [], packs: [packOf("Actor", "world", [open]), packOf("Actor", "world", [closed], {locked: true}),
    packOf("Actor", "system", [system], {locked: false}), packOf("Actor", "module", [module], {locked: false}), packOf("Item", "world", [])]};
  const opened = [];
  for await ( const actor of worldPackDocuments(game, "Actor") ) opened.push(actor.id);
  assert.deepEqual(opened, ["open"]);
  await MIGRATIONS.find(migration => migration.version === 1).run(game);
  assert.deepEqual([world, open, closed, system, module].map(actor => actor.updates.length), [1, 1, 0, 0, 0]);
  assert.deepEqual(open.updates, [{"system.details.threat": 0.5}]);
});

test("feature shapes (migration 5) also fill an Item stored in the world's own unlocked pack", async () => {
  const potent = {schemaVersion: 1, id: "potent-cantrip", type: "RollOutcome", data: {outcome: "half-on-success", domains: ["imposed.save"]}};
  const copy = {toObject: () => ({type: "feature", system: {ruleElements: [potent]}})};
  const updates = [];
  const stored = {_stats: {compendiumSource: "Compendium.wildpath.srd-items.Item.potent"}, flags: {},
    toObject: () => ({type: "feature", flags: {}, system: {ruleElements: []}}), update: async change => { updates.push(change); }};
  const game = {items: [], actors: [], scenes: [], packs: [packOf("Item", "world", [stored])]};
  await fillFeatureShapes(game, async uuid => ((uuid === "Compendium.wildpath.srd-items.Item.potent") ? copy : null));
  assert.deepEqual(updates, [{"system.ruleElements": [potent]}]);
});

test("creature types (migration 4) are written to a world's old creatures from the compendium's", async () => {
  const old = {updates: [], toObject: () => ({type: "npc", name: "Owl", system: {details: {type: ""}}}), async update(changes) { this.updates.push(changes); }};
  const typed = {updates: [], toObject: () => ({type: "npc", name: "Owl", system: {details: {type: "fey"}}}), async update(changes) { this.updates.push(changes); }};
  const pack = {documentName: "Actor", metadata: {packageType: "system"}, locked: true,
    getIndex: async () => [{_id: "owl", name: "Owl", system: {details: {type: "beast", subtype: "bird"}}}]};
  await MIGRATIONS.find(migration => migration.version === 4).run({actors: [old, typed], scenes: [], packs: [pack]});
  assert.deepEqual(old.updates, [{"system.details.type": "beast", "system.details.subtype": "bird"}]);
  assert.deepEqual(typed.updates, []);
});

test("form statistics (migration 7): a transformation from before they were stored gets its compendium form's, once", async () => {
  const effect = transformation => ({flags: {wildpath: {transformation}}, updates: [], async update(changes) { this.updates.push(changes); }});
  const old = effect({formRef: "Compendium.wildpath.srd-creatures.Actor.bear", takes: ["defenses.ac.value", "abilities.might.value"]});
  const kept = effect({formRef: "Compendium.wildpath.srd-creatures.Actor.bear", statistics: [["defenses.ac.value", 9]]});
  const world = effect({formRef: "Actor.bear", takes: ["defenses.ac.value"]});
  const gone = effect({formRef: "Compendium.closed.book.Actor.x", takes: ["defenses.ac.value"]});
  const form = {toObject: () => ({system: {defenses: {ac: {value: 11}}, abilities: {might: {value: 19}}}})};
  await recordFormStatistics({actors: [{effects: [old, kept, world, gone, {flags: {}}]}], scenes: [], packs: []},
    async uuid => { if ( uuid.includes("closed") ) throw new Error("no such pack"); return form; });
  assert.deepEqual(old.updates, [{"flags.wildpath.transformation.statistics": [["defenses.ac.value", 11], ["abilities.might.value", 19]]}]);
  assert.deepEqual([kept, world, gone].map(entry => entry.updates), [[], [], []]);
});

test("spellcasting abilities (migration 6) fill a creature's blank one from the compendium, once, on the active GM", async () => {
  const creature = (name, spellcastingAbility, {id=null, type="npc"}={}) => ({updates: [], async update(changes) { this.updates.push(changes); },
    toObject: () => ({type, name, system: {details: {threat: 1, type: "humanoid", spellcastingAbility}}, flags: {wildpath: {source: {id}}}})});
  const renamed = creature("Elminster", "", {id: "archmage"});
  const own = creature("Archmage", "wits", {id: "archmage"});
  const byName = creature("Archmage", undefined);
  const shared = creature("Cultist", "");
  const homebrew = creature("Village Witch", "");
  const character = creature("Archmage", "", {type: "character"});
  const synthetic = Object.assign(creature("Archmage", "", {id: "archmage"}), {actorLink: false});
  const entry = (_id, name, spellcastingAbility) => ({_id, name, system: {details: {type: "humanoid", spellcastingAbility}}});
  const pack = {documentName: "Actor", metadata: {packageType: "system"}, locked: true, getIndex: async ({fields}) => {
    assert.ok(fields.includes("system.details.spellcastingAbility"));
    return [entry("archmage", "Archmage", "intellect"), entry("old", "Archmage", ""), entry("c1", "Cultist", "wits"), entry("c2", "Cultist", "presence")];
  }};
  const stored = {migrationVersion: 5, contentStamp: ""};
  const gm = {isGM: true}, other = {isGM: true};
  const game = {user: other, users: {activeGM: gm}, i18n: {localize: key => key}, modules: [], items: [], packs: [pack],
    actors: [renamed, own, byName, shared, homebrew, character],
    scenes: [{tokens: [{actorLink: false, actor: synthetic}]}],
    settings: {get: (_scope, key) => stored[key], set: async (_scope, key, value) => { stored[key] = value; }}};
  const migrations = MIGRATIONS.filter(migration => migration.version === 6);
  await runMigrations({game, ui: null, migrations});
  assert.deepEqual([renamed.updates, stored.migrationVersion], [[], 5], "another GM's client leaves it");
  game.user = gm;
  await runMigrations({game, ui: null, migrations});
  await runMigrations({game, ui: null, migrations});
  const filled = [{"system.details.spellcastingAbility": "intellect"}];
  assert.deepEqual([renamed, byName, synthetic].map(actor => actor.updates), [filled, filled, filled], "each once");
  assert.deepEqual([own, shared, homebrew, character].map(actor => actor.updates), [[], [], [], []],
    "its own ability, a name two abilities share, no compendium creature, a character");
  assert.equal(stored.migrationVersion, 6);
});

test("a stored -1 ownership (migration 9) goes from world documents and unlinked Tokens' own creatures, never raising anyone's access", async () => {
  assert.equal(ownershipFix({default: 0, ana: 3}), null);
  assert.equal(ownershipFix(null), null);
  assert.deepEqual(ownershipFix({default: 0, ana: -1, bob: 3}), {default: 0, bob: 3});
  assert.deepEqual(ownershipFix({default: 2, ana: -1}), {default: 2, ana: 0}, "the default would let her in: she stays out");
  assert.deepEqual(ownershipFix({default: -1, ana: -1, bob: 1}), {default: 0, bob: 1});
  assert.deepEqual(ownershipFix({ana: -1, bob: -1}, {default: 0, ana: 3}), {ana: 0}, "her world Actor's 3 would show through");
  const document = (ownership, more={}) => ({ownership, writes: 0, async update(data) { this.writes++; this.ownership = data.ownership; }, ...more});
  const horse = document({default: 0, ana: -1});
  const page = document({default: -1});
  const journal = document({default: 0, bob: 2}, {pages: [page]});
  const delta = {ownership: {default: 0, ana: -1}};
  const synthetic = {writes: 0, async update(data) { this.writes++; delta.ownership = data.ownership; }};
  const plain = document({default: 0, ana: -1});
  const game = {collections: new Map([["Actor", [horse]], ["JournalEntry", [journal]], ["Setting", [{key: "x"}]]]),
    scenes: [{tokens: [{actorLink: false, actor: synthetic, delta, baseActor: horse}, {actorLink: false, actor: plain, delta: {ownership: null}, baseActor: horse}, {actorLink: true, actor: horse}]}]};
  await removeInheritedOwnership(game, value => value);
  await removeInheritedOwnership(game, value => value);
  assert.deepEqual([horse.ownership, delta.ownership, page.ownership, journal.ownership], [{default: 0}, {default: 0}, {default: -1}, {default: 0, bob: 2}]);
  assert.deepEqual([horse, synthetic, plain, page, journal].map(({writes}) => writes), [1, 1, 0, 0, 0], "once each; a Token storing none of its own follows its world Actor");
});
