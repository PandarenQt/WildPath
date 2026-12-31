import {test} from "node:test";
import assert from "node:assert/strict";
import {clearForeignFolder, packItemFor, REFRESHED_SYSTEM_FIELDS, refreshChanges} from "../module/helpers/pack-refresh.mjs";
import {readFile} from "node:fs/promises";
import {addParts, announceStale, onRefreshCardRender, refreshItems, removeItems, renameItems, staleItems} from "../module/adapters/foundry-v14-pack-refresh.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

const packed = {type: "action", name: "Fireball", system: {definition: {id: "fireball", damage: [{faces: 6}]}, ruleElements: [],
  description: "<p>new</p>", active: true}, flags: {wildpath: {source: {id: "f"}, reactionPolicy: "never"}}};

test("a refresh takes what the converter writes and keeps what play changed", () => {
  const world = {type: "action", name: "My Fireball", system: {definition: {id: "fireball", damage: [{faces: 4}], stale: true},
    ruleElements: [], description: "<p>old</p>", active: false, prepared: false}, flags: {wildpath: {source: {id: "f"}, reactionPolicy: "always",
    grantedBy: "x"}}};
  assert.deepEqual(refreshChanges(world, packed), {system: {definition: packed.system.definition, description: "<p>new</p>"}, flags: {}},
    "its name, active, prepared, reaction setting and grantedBy stay");
  assert.equal(refreshChanges({...world, system: packed.system, flags: packed.flags}, packed), null, "nothing differs");
  assert.deepEqual(refreshChanges({...world, system: packed.system, flags: {}}, packed).flags, {source: {id: "f"}, reactionPolicy: "never"},
    "a converter flag, and a reaction setting it has none of");
  assert.deepEqual(refreshChanges({...world, type: "gear", system: {active: false, quantity: 3, description: "<p>old</p>"}}, packed),
    {type: "action", system: {...packed.system, active: false}, flags: {}}, "another type: the copy's whole system, with what play changed");
});

test("gear from before supplies is told it is food or water; one the table set stays", () => {
  const gear = system => ({type: "gear", system, flags: {}});
  const pint = gear({supply: "water", supplyPerDay: 8});
  assert.deepEqual(refreshChanges(gear({supply: "", supplyPerDay: 1}), pint).system, {supply: "water", supplyPerDay: 8});
  assert.equal(refreshChanges(gear({supply: "water", supplyPerDay: 4}), pint), null);
  assert.equal(refreshChanges(gear({supply: "food", supplyPerDay: 1}), gear({supply: "", supplyPerDay: 1})), null);
});

test("the same data stored in another field order, or with HTML line breaks written another way, does not differ", () => {
  const data = (system, flags) => ({type: "action", system, flags: {wildpath: flags}});
  const world = data({definition: {damage: [{type: "fire", faces: 6}], id: "f"}, description: "<p>a<br>b</p>"}, {source: {type: "spell", id: "f"}});
  const pack = data({definition: {id: "f", damage: [{faces: 6, type: "fire"}]}, description: "<p>a<br />b</p>"}, {source: {id: "f", type: "spell"}});
  assert.equal(refreshChanges(world, pack), null, "nothing to refresh, so the GM's list empties");
  const list = order => data({ruleElements: order}, {});
  assert.deepEqual(refreshChanges(list(["a", "b"]), list(["b", "a"])).system, {ruleElements: ["b", "a"]}, "a list's order still counts");
  assert.deepEqual(refreshChanges(world, data({definition: {id: "f", damage: [{faces: 8, type: "fire"}]}}, {})).system,
    {definition: {id: "f", damage: [{faces: 8, type: "fire"}]}}, "a changed value still counts");
});

test("the world's stale Items are found through their compendium source and refreshed, a batch per parent", async () => {
  const doc = (id, system, parent=null) => ({id, name: id, parent, _stats: {compendiumSource: "Compendium.wildpath.srd-items.Item.f"},
    toObject: () => ({type: "action", system, flags: {wildpath: {source: {id: "f"}}}})});
  const updates = [];
  const actor = {name: "Ana", updateEmbeddedDocuments: async (type, data) => updates.push(["actor", type, data])};
  const worldItem = doc("w", {definition: {id: "fireball", damage: [{faces: 4}]}});
  const owned = doc("o", packed.system, actor);
  actor.items = [owned, {id: "plain", _stats: {}}];
  let loads = 0;
  const fromUuid = async uuid => (loads++, uuid.endsWith(".f") ? {toObject: () => ({...packed, flags: {wildpath: {source: {id: "f"}}}})} : null);
  const {stale, removed} = await staleItems({items: [worldItem], actors: [actor]}, fromUuid);
  assert.deepEqual(removed, []);
  assert.deepEqual(stale.map(entry => entry.item.id), ["w"], "the owned copy already matches; an Item with no source is skipped");
  assert.equal(loads, 1, "each compendium copy is loaded once");
  const replaced = [];
  const {count} = await refreshItems([...stale, {item: owned, changes: {system: {description: "x"}, flags: {}}}], {
    ForcedReplacement: {create: value => (replaced.push(value), {replaced: value})},
    Item: {updateDocuments: async data => updates.push(["world", data])}});
  assert.equal(count, 2);
  assert.deepEqual(updates, [["world", [{_id: "w", "system.definition": {replaced: packed.system.definition}, "system.ruleElements": [],
    "system.description": "<p>new</p>"}]],
    ["actor", "Item", [{_id: "o", "system.description": "x"}]]], "an object replaced whole; a string as it is");
});

const fromPack = (id, system, parent=null, uuid="Compendium.wildpath.srd-items.Item.f") => ({id, name: id, parent, _stats: {compendiumSource: uuid},
  toObject: () => ({type: "action", system, flags: {wildpath: {source: {id: "f"}}}})});
const oldSystem = {definition: {id: "fireball", damage: [{faces: 4}]}};
const loadPacked = async uuid => (uuid.endsWith(".f") ? {toObject: () => ({...packed, flags: {wildpath: {source: {id: "f"}}}})} : null);

test("an unlinked Token's own Items are refreshed through its synthetic Actor; inherited ones and linked Tokens through the world Actor", async () => {
  const updates = [];
  const synthetic = {name: "Goblin", isToken: true, updateEmbeddedDocuments: async (type, data) => updates.push(["synthetic", type, data])};
  const changed = fromPack("changed", oldSystem, synthetic);
  const inherited = fromPack("inherited", oldSystem, synthetic);
  synthetic.items = [changed, inherited];
  const unlinked = {actorLink: false, actor: synthetic, delta: {items: {manages: id => id === "changed"}}};
  synthetic.token = unlinked;
  const worldActor = {name: "Ana", items: [fromPack("own", oldSystem)]};
  const linked = {actorLink: true, actor: worldActor, delta: {items: {manages: () => true}}};
  const gone = {actorLink: false, actor: null};
  const {stale} = await staleItems({actors: [worldActor], scenes: [{tokens: [unlinked, linked, gone]}]}, loadPacked);
  assert.deepEqual(stale.map(entry => entry.item.id), ["own", "changed"],
    "the delta's own copy is walked; an inherited copy is the world Actor's to refresh, a linked Token's Actor walked once");
  await refreshItems(stale.slice(1), {ForcedReplacement: {create: value => value}, Item: {updateDocuments: async () => assert.fail("not a world Item")}});
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].slice(0, 2), ["synthetic", "Item"], "written through the synthetic Actor, which Foundry routes to its ActorDelta");
  assert.equal(updates[0][2][0]._id, "changed");
});

test("an Item whose compendium copy is gone from an installed pack is reported and can be removed; an uninstalled pack's is not", async () => {
  const deletes = [];
  const actor = {name: "Ana", deleteEmbeddedDocuments: async (type, ids) => deletes.push(["actor", type, ids])};
  const removedOwned = fromPack("owned", oldSystem, actor, "Compendium.wildpath.srd-spells.Item.trueStrikeAttack");
  actor.items = [removedOwned, fromPack("offBook", oldSystem, actor, "Compendium.premium-book.spells.Item.x")];
  const removedWorld = fromPack("world", oldSystem, null, "Compendium.wildpath.srd-spells.Item.gone");
  const packs = new Map([["wildpath.srd-spells", {}], ["wildpath.srd-items", {}]]);
  const {stale, removed} = await staleItems({packs, items: [removedWorld, fromPack("current", packed.system)], actors: [actor]}, loadPacked);
  assert.deepEqual(stale, []);
  assert.deepEqual(removed.map(item => item.id), ["world", "owned"], "a turned-off book's Item is neither stale nor removed");
  assert.equal(await removeItems(removed, {Item: {deleteDocuments: async ids => deletes.push(["world", ids])}}), 2);
  assert.deepEqual(deletes, [["world", ["world"]], ["actor", "Item", ["owned"]]], "a batch per parent");
});

test("a stat block's Items, which carry no link of their own, refresh from the Item of their source id on their Actor's compendium copy", async () => {
  const updates = [];
  const statItem = (id, sourceId, parent) => ({id, name: id, parent, _stats: {compendiumSource: null}, flags: {wildpath: {source: {id: sourceId}}},
    toObject: () => ({type: "action", system: oldSystem, flags: {wildpath: {source: {id: sourceId}}}})});
  const actorUuid = "Compendium.wildpath.srd-creatures.Actor.bandit";
  const bandit = {name: "Bandit", _stats: {compendiumSource: actorUuid},
    updateEmbeddedDocuments: async (type, data) => updates.push(["bandit", data.map(update => update._id)])};
  bandit.items = [statItem("scimitar", "s1", bandit), statItem("added", "elsewhere", bandit)];
  const synthetic = {name: "Bandit", isToken: true, _stats: {compendiumSource: actorUuid},
    updateEmbeddedDocuments: async (type, data) => updates.push(["token", data.map(update => update._id)])};
  synthetic.items = [statItem("scimitar", "s1", synthetic), statItem("inherited", "s1", synthetic)];
  synthetic.token = {actorLink: false, actor: synthetic, delta: {items: {manages: id => id === "scimitar"}}};
  const packActor = {items: [{flags: {wildpath: {source: {id: "s1"}}}, toObject: () => ({...packed, flags: {wildpath: {source: {id: "s1"}}}})}]};
  const loads = [];
  const fromUuid = async uuid => (loads.push(uuid), uuid === actorUuid ? packActor : null);
  const {stale, removed} = await staleItems({packs: new Map([["wildpath.srd-creatures", {}]]), actors: [bandit],
    scenes: [{tokens: [synthetic.token]}]}, fromUuid);
  assert.deepEqual(stale.map(entry => [entry.item.parent.name, entry.item.id]), [["Bandit", "scimitar"], ["Bandit", "scimitar"]],
    "the world Actor's and the unlinked Token's own copy; an inherited copy is the world Actor's");
  assert.equal(stale[1].item.parent, synthetic);
  assert.deepEqual(removed, [], "an Item missing from the Actor's copy may have come from elsewhere, so it is not offered for removal");
  assert.deepEqual(loads, [actorUuid], "the Actor's copy is loaded once");
  await refreshItems(stale, {ForcedReplacement: {create: value => value}, Item: {updateDocuments: async () => assert.fail("not a world Item")}});
  assert.deepEqual(updates, [["bandit", ["scimitar"]], ["token", ["scimitar"]]]);
});

/** A pack creature's plain data as an Actor of `items` (plain data), linked to that pack creature. */
function imported(data, items=data.items) {
  const actor = {name: data.name, _stats: {compendiumSource: "Compendium.wildpath.srd-creatures.Actor.x"}};
  actor.items = items.map(item => ({...item, id: item._id, parent: actor, _stats: {}, toObject: () => structuredClone(item)}));
  return actor;
}
const creature = async file => JSON.parse(await readFile(new URL(`../packs/_source/srd-creatures/${file}.json`, import.meta.url)));

test("each form one source gives refreshes from its own copy, and a form an earlier refresh wrote over comes back", async () => {
  for ( const [file, first, form] of [["goblin-warrior-mmGoblinWarrior0", "Nimble Escape (Disengage)", "Nimble Escape (Hide)"],
    ["adult-black-dragon-mmAdultBlackDrag", "Fear", "Fear"], ["nightmare-mmNightmare00000", "Confer Fire Resistance", "Confer Fire Resistance"]] ) {
    const data = await creature(file);
    const fromUuid = async () => imported(data);
    assert.deepEqual(await staleItems({actors: [imported(data)]}, fromUuid), {stale: [], removed: [], missing: [], renamed: []}, `${file}: an up-to-date import has nothing to refresh`);
    const copy = data.items.find(item => (item.name === first) && (item.type === "action"));
    const damaged = data.items.findLast(item => (item.name === form) && (item.type === "action"));
    if ( copy === damaged ) continue;
    const items = data.items.map(item => ((item !== damaged) ? item : {...item, system: {...item.system, definition: copy.system.definition}}));
    // Its other form's place taken by the GM's deletion of it, too.
    for ( const left of [items, items.filter(item => item._id !== copy._id)] ) {
      const {stale} = await staleItems({actors: [imported(data, left)]}, fromUuid);
      assert.deepEqual(stale.map(entry => [entry.item.id, entry.changes.system.definition]), [[damaged._id, damaged.system.definition]]);
    }
  }
});

test("without its document id, a form is matched by its place, then its name and definition id, its name, its definition id", () => {
  const entry = (id, name, definition=name) => ({id, name, type: "action", flags: {wildpath: {source: {id: "s"}}}, system: {definition: {id: definition}}});
  const pack = [entry("a", "Fear", "fear"), entry("b", "Fear", "legendary-fear"), entry("c", "Revert", "revert")];
  const of = (item, items=[item]) => packItemFor(item, items, pack).id;
  const twins = [entry("x", "Fear", "fear"), entry("y", "Fear", "fear")];
  assert.deepEqual(twins.map(item => of(item, twins)), ["a", "b"], "as many as the copy has: by place");
  assert.equal(of(entry("x", "Fear", "legendary-fear")), "b", "fewer: by definition id");
  assert.equal(of(entry("x", "Revert", "fear")), "c", "by name");
  assert.equal(of(entry("x", "My Revert", "revert")), "c", "renamed: by definition id");
  assert.equal(of(entry("a", "Revert", "revert")), "c", "a document id a rebuild gave another form does not count");
  assert.equal(packItemFor({...entry("x", "Fear"), flags: {}}, [], pack), null);
  // Two alike until the copy told them apart by name (a Planetar's Lesser Restoration), sharing one definition id.
  const told = [entry("bonus", "Mend (Bonus Action)", "mend"), entry("main", "Mend", "mend")];
  const alike = [entry("bonus", "Mend", "mend"), entry("main", "Mend", "mend")];
  assert.deepEqual(alike.map(item => packItemFor(item, alike, told).id), ["bonus", "main"]);
});

test("a summoned creature keeps the numbers its summoner wrote into its Items; the import it came from still refreshes", async () => {
  const summonSource = "Compendium.wildpath.srd-creatures.Actor.defender";
  const flags = {wildpath: {source: {id: "s1"}}};
  const rend = parent => ({id: "rend", name: "Rend", parent, flags, toObject: () => ({type: "action", system: oldSystem, flags})});
  const creature = (name, own={}, token=null) => {
    const actor = {name, isToken: Boolean(token), flags: {wildpath: {summonSource, ...own}}};
    actor.items = [rend(actor)];
    if ( token ) actor.token = {actorLink: false, actor, delta: {items: {manages: () => true}}, ...token};
    return actor;
  };
  const summoned = creature("Summoned", {}, {flags: {wildpath: {summon: {casterUuid: "Actor.a"}}}});
  const placed = creature("Placed by the GM", {}, {flags: {}});
  const {stale, removed} = await staleItems({actors: [creature("Import"), creature("Copy of a summon", {summonLevel: 4})],
    scenes: [{tokens: [summoned.token, placed.token]}]}, async () => ({items: [{flags, toObject: () => ({...packed, flags})}]}));
  assert.deepEqual(stale.map(entry => entry.item.parent.name), ["Import", "Placed by the GM"]);
  assert.deepEqual(removed, []);
});

test("an Item whose compendium entry a rebuild changed to another type becomes that type", async () => {
  const retyped = async () => ({toObject: () => ({...packed, type: "feature"})});
  const {stale, removed} = await staleItems({packs: new Map([["wildpath.srd-items", {}]]), items: [fromPack("book", oldSystem)]}, retyped);
  assert.deepEqual(removed, []);
  const updates = [];
  await refreshItems(stale, {ForcedReplacement: {create: value => ({replaced: value})}, Item: {updateDocuments: async data => updates.push(...data)}});
  assert.deepEqual(updates.map(({_id, type, system}) => ({_id, type, system})), [{_id: "book", type: "feature", system: {replaced: packed.system}}],
    "Foundry changes a type only with the whole system replaced");
});

test("an armor whose id a rebuild gave its new Action refreshes from the entry of its own type, also renamed", async () => {
  const flags = {wildpath: {source: {id: "adamantine"}}};
  const [link, twin] = ["old", "new"].map(id => `Compendium.wildpath.srd-items.Item.${id}`);
  const owned = (name, type="gear") => ({_stats: {compendiumSource: link}, toObject: () => ({type, name, system: {description: "old"}, flags})});
  const entries = {[link]: {type: "action", name: "Adamantine Armor", system: {}, flags},
    [twin]: {type: "gear", name: "Adamantine Armor", system: {description: "new"}, flags}};
  const pack = {getIndex: async () => Object.entries(entries).map(([uuid, entry]) => ({uuid, ...entry}))};
  const refreshed = async item => {
    const {stale, removed} = await staleItems({packs: new Map([["wildpath.srd-items", pack]]), items: [item]}, async uuid => ({toObject: () => entries[uuid]}));
    return [stale.map(entry => entry.changes), removed];
  };
  for ( const name of ["Adamantine Armor", "Grandfather's Plate"] ) {
    assert.deepEqual(await refreshed(owned(name)), [[{system: {description: "new"}, flags: {}}], []], `${name} stays gear`);
  }
  entries.other = {...entries[twin], name: "Adamantine Shield"};
  assert.deepEqual(await refreshed(owned("Grandfather's Plate")), [[], []], "two it may be: left as it is");
  delete entries.other;
  delete entries[twin];
  assert.deepEqual(await refreshed(owned("Adamantine Armor")), [[], []], "none of its type: left as it is");
  assert.equal((await refreshed(owned("Old Aura", "feature")))[0][0].type, "action", "a feature still becomes the Action it is now");
});

test("the Action a held Item's compendium copy now brings is offered once for each such Item, brought by it; its weapon attacks are not", async () => {
  const PACK = "Compendium.wildpath.srd-items.Item.";
  const item = async file => JSON.parse(await readFile(new URL(`../packs/_source/srd-items/${file}.json`, import.meta.url)));
  const [action, gear] = [await item("adamantine-armor-dmgAdamantineArm"), await item("adamantine-armor-syp5wiwz72so0000")];
  const weapon = {_id: "swing", name: "Swing", type: "action", system: {definition: {attack: {weapon: {category: "simple"}}}}, flags: {}};
  gear.flags.wildpath.grants.push(weapon._id);
  const entries = [action, gear, weapon].map(data => ({...data, uuid: `${PACK}${data._id}`, toObject: () => structuredClone(data)}));
  const fromUuid = async uuid => entries.find(entry => entry.uuid === uuid) ?? null;
  const actor = {name: "Ana", type: "character", items: []};
  const own = (data, id) => ({...data, id, parent: actor, toObject: () => structuredClone(data)});
  actor.createEmbeddedDocuments = async (type, parts) => actor.items.push(...parts.map((data, index) => own(data, `new${index}`)));
  // As 0.10.0 made it: linked to the id its Action has now, and bringing nothing.
  const old = {...gear, _stats: {compendiumSource: `${PACK}${action._id}`}, flags: {wildpath: {source: gear.flags.wildpath.source}}};
  actor.items.push(own({...old, name: "Grandfather's Plate"}, "plate"), own(old, "spare"));
  const game = {packs: new Map([["wildpath.srd-items", {getIndex: async () => entries}]]), actors: [actor]};
  const {missing} = await staleItems(game, fromUuid);
  assert.equal(await addParts(missing), 2);
  assert.deepEqual(actor.items.slice(2).map(({name, type, flags, _stats}) => [name, type, flags.wildpath.grantedBy, _stats.compendiumSource]),
    ["plate", "spare"].map(id => [action.name, "action", id, `${PACK}${action._id}`]));
  assert.deepEqual((await staleItems(game, fromUuid)).missing, [], "added once");
  assert.equal(await addParts(missing), 0, "nor from another GM's window opened before");
});

test("two quick clicks on Add checked parts add them once, and a failure draws the window again", async t => {
  restoreGlobals(t, "foundry", "game", "ui", "fromUuid");
  const data = await creature("stirge-mmStirge00000000");
  const stirge = imported(data, data.items.filter(item => item.name !== "Proboscis (Detach)"));
  let renders = 0;
  class ApplicationV2 { element = {querySelectorAll: selector => ((selector === 'input[name="add-item"]:checked') ? [{value: "0"}] : [])}; async render() { renders++; await this._prepareContext(); } }
  Object.assign(globalThis, {foundry: {applications: {api: {ApplicationV2, HandlebarsApplicationMixin: base => base}}},
    game: {user: {isGM: true}, actors: [stirge], i18n: {format: key => key}}, ui: {}, fromUuid: async () => imported(data)});
  const {WildPathRefreshItems} = await import("../module/applications/refresh-items.mjs");
  const app = new WildPathRefreshItems();
  await app.render();
  const {add} = WildPathRefreshItems.DEFAULT_OPTIONS.actions;
  // As a browser does: a disabled button takes no click.
  const click = async button => { if ( !button.disabled ) await add.call(app, {}, button); };
  stirge.createEmbeddedDocuments = async () => { throw new Error("refused"); };
  await assert.rejects(click({}), /refused/);
  assert.equal(renders, 2, "drawn again, with a button that works");
  let created = 0;
  stirge.createEmbeddedDocuments = async (type, parts) => { await new Promise(resolve => setTimeout(resolve, 5)); created += parts.length; };
  const button = {};
  await Promise.all([click(button), click(button)]);
  assert.equal(created, 1);
});

test("Refresh items refreshes only the checked Items, and none when none is checked", async t => {
  const updates = [];
  const noted = [];
  restoreGlobals(t, "foundry", "game", "ui", "Item", "fromUuid");
  globalThis.foundry = {applications: {api: {ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base}},
    data: {operators: {ForcedReplacement: {create: value => value}}}};
  globalThis.game = {user: {isGM: true}, i18n: {localize: key => key, format: (key, {count}) => `${key} ${count}`}, items: [fromPack("staff", oldSystem), fromPack("bow", oldSystem)]};
  globalThis.ui = {notifications: {info: message => noted.push(message)}};
  globalThis.Item = {implementation: {updateDocuments: async data => updates.push(data.map(update => update._id))}};
  globalThis.fromUuid = loadPacked;
  const {WildPathRefreshItems} = await import("../module/applications/refresh-items.mjs");
  const app = new WildPathRefreshItems();
  app.render = async () => {};
  assert.deepEqual((await app._prepareContext()).entries.map(entry => entry.name), ["staff", "bow"]);
  const click = async values => {
    app.element = {querySelectorAll: selector => (selector === 'input[name="refresh-item"]:checked') ? values.map(value => ({value})) : []};
    await WildPathRefreshItems.DEFAULT_OPTIONS.actions.refresh.call(app);
  };
  await click([]);
  assert.deepEqual([updates, noted], [[], []]);
  await click(["1"]);
  assert.deepEqual([updates, noted], [[["bow"]], ["WILDPATH.REFRESH.DoneOne 1"]]);

  // A renamed pool another Item still spends: a warning names the creature, the pool and that Item.
  const pool = resourceId => ({...oldSystem, ruleElements: [{type: "GrantResource", data: {resourceId}}]});
  const cleric = {name: "Cleric", toObject: () => ({system: {pools: [{id: "shared", label: "Shared"}]}}), updateEmbeddedDocuments: async () => assert.fail("held")};
  cleric.items = [fromPack("prayer", pool("shared"), cleric), {id: "strike", name: "Strike", toObject: () => ({system: {definition: {costs: {allOf: [{capability: "shared"}]}}}})}];
  Object.assign(globalThis.game, {items: [], actors: [cleric]});
  globalThis.game.i18n.format = (key, data) => [key, ...Object.values(data)].join(" ");
  globalThis.ui.notifications.warn = message => noted.push(message);
  globalThis.fromUuid = async () => ({toObject: () => ({system: pool("own")})});
  await app._prepareContext();
  await click(["0"]);
  assert.deepEqual(noted.slice(1), ["WILDPATH.REFRESH.Done 0", "WILDPATH.REFRESH.Held Cleric Shared Strike"]);
});

test("Refresh items names what an item would take in words, each once", async t => {
  restoreGlobals(t, "foundry", "game");
  const lang = JSON.parse(await readFile(new URL("../lang/en.json", import.meta.url), "utf8")).WILDPATH.REFRESH;
  const word = key => key.replace("WILDPATH.REFRESH.", "").split(".").reduce((node, part) => node[part], lang);
  globalThis.foundry = {applications: {api: {ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base}}};
  globalThis.game = {i18n: {localize: word, format: (key, data) => word(key).replace(/\{(\w+)\}/gu, (_, name) => data[name])}};
  const {refreshParts} = await import("../module/applications/refresh-items.mjs");
  const all = [...REFRESHED_SYSTEM_FIELDS, "spellcasting.cantrips", "spellcasting.spellbook", "spellcasting.swaps.cantrips", "spellcasting.swaps.spells"];
  assert.equal(refreshParts({system: Object.fromEntries(all.map(key => [key, 1])), flags: {price: 1, conversion: 1, castOption: 1}}),
    "Changes: Action, rules, description, cost, what each level gives, spells by level, price, conversion notes");
  assert.equal(refreshParts({system: {}, flags: {source: 1}}), "Changes: source");
});

test("a redraw of Refresh items keeps the boxes the GM cleared, though the lists shift", async t => {
  restoreGlobals(t, "foundry", "game", "ui", "Item", "fromUuid");
  globalThis.foundry = {applications: {api: {ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base}},
    data: {operators: {ForcedReplacement: {create: value => value}}}};
  const data = await creature("stirge-mmStirge00000000");
  const stirge = Object.assign(imported(data, data.items.filter(item => item.name !== "Proboscis (Detach)")), {uuid: "Actor.stirge"});
  const items = ["bow", "sword"].map(id => ({...fromPack(id, oldSystem), uuid: `Item.${id}`}));
  const named = name => ({...fromPack(name, packed.system), uuid: `Item.${name}`, toObject: () => ({...packed, name, flags: {wildpath: {source: {id: "f"}}}})});
  items.push(named("mine"), named("old"));
  items.push(...["lost", "gone"].map(id => ({...fromPack(id, oldSystem, null, "Compendium.wildpath.srd-items.Item.z"), uuid: `Item.${id}`})));
  globalThis.game = {user: {isGM: true}, i18n: {localize: key => key, format: key => key}, items, actors: [stirge],
    packs: new Map([["wildpath.srd-items", {}]])};
  globalThis.ui = {};
  const updates = [];
  globalThis.Item = {implementation: {updateDocuments: async changes => {
    updates.push(changes.map(update => update.name ? [update._id, update.name] : update._id));
    for ( const {_id} of changes ) items.splice(items.findIndex(item => item.id === _id), 1);
  }}};
  globalThis.fromUuid = async uuid => (uuid.includes(".Actor.") ? imported(data) : loadPacked(uuid));
  const {WildPathRefreshItems} = await import("../module/applications/refresh-items.mjs");
  const app = new WildPathRefreshItems();
  let rows;
  // As the template draws them, and as Foundry replaces them.
  app.render = async () => {
    const {entries, missing, renamed, removed} = await app._prepareContext();
    rows = Object.entries({refresh: entries, add: missing, rename: renamed, remove: removed})
      .flatMap(([box, list]) => list.map(({name, checked}, index) => ({box, name, checked, value: String(index)})));
    app.element = {querySelectorAll: selector => rows.filter(row =>
      selector === `input[name="${row.box}-item"]${row.checked ? ":checked" : ":not(:checked)"}`)};
  };
  const shown = () => rows.map(({box, name, checked}) => [box, name, checked]);
  await app.render();
  assert.deepEqual(shown(), [["refresh", "bow", true], ["refresh", "sword", true], ["add", "Proboscis (Detach)", true],
    ["rename", "mine", false], ["rename", "old", false], ["remove", "lost", true], ["remove", "gone", true]], "all checked at first but the names");
  rows.find(row => row.name === "old").checked = true;
  for ( const row of rows ) if ( ["sword", "Proboscis (Detach)", "gone"].includes(row.name) ) row.checked = false;
  const {refresh, rename} = WildPathRefreshItems.DEFAULT_OPTIONS.actions;
  await refresh.call(app);
  const left = [["refresh", "sword", false], ["add", "Proboscis (Detach)", false], ["rename", "mine", false], ["rename", "old", true],
    ["remove", "lost", true], ["remove", "gone", false]];
  assert.deepEqual(shown(), left);
  await refresh.call(app);
  await app.render();
  assert.deepEqual([updates, shown()], [[["bow"]], left], "a second click leaves the cleared sword alone");
  await rename.call(app);
  await rename.call(app);
  assert.deepEqual([updates.slice(1), shown().filter(([box]) => box === "rename")], [[[["old", "Fireball"]]], [["rename", "mine", false]]], "only the name the GM checked");
  const template = await readFile(new URL("../templates/apps/refresh-items.hbs", import.meta.url), "utf8");
  // Never the bare word: a form's field named "remove" hides the form's own remove(), and the window cannot close.
  assert.ok(template.includes('name="{{../box}}-item" value="{{@index}}" {{checked entry.checked}}>'));
  for ( const box of ["refresh", "add", "rename", "remove"] ) assert.ok(template.includes(`{{> list box="${box}"`), box);
});

/** `data`'s Item named `name` as another form of it: its own id, name and definition id. */
const otherForm = (data, name, _id, form) => {
  const item = data.items.find(entry => entry.name === name);
  return {...item, _id, name: form, system: {...item.system, definition: {...item.system.definition, id: _id}}};
};

test("a form the compendium copy no longer has is offered for removal, and takes no other form's rules", async () => {
  for ( const [file, name, form] of [["boar-mmBoar0000000000", "Gore", "Gore (Moving Attack)"],
    ["medusa-mmMedusa00000000", "Petrifying Gaze (First Save)", "Petrifying Gaze (Second Save)"]] ) {
    const data = await creature(file);
    const fromUuid = async () => imported(data);
    const leftover = otherForm(data, name, "leftover00000000", form);
    const renamed = data.items.map(item => ((item.name === name) ? {...item, name: `${name} (Attack)`} : item));
    // Refreshed before by a version that wrote the first form's rules over it, too.
    const copied = {...leftover, system: data.items.find(item => item.name === name).system};
    for ( const extra of [leftover, copied] ) {
      const {stale, removed} = await staleItems({actors: [imported(data, [...renamed, extra])]}, fromUuid);
      assert.deepEqual([stale, removed.map(item => item.name)], [[], [form]], file);
    }
    const alone = await staleItems({actors: [imported(data, [...data.items.filter(item => item.name !== name), leftover])]}, fromUuid);
    assert.deepEqual([alone.stale.map(entry => entry.item.name), alone.removed], [[form], []], "the source's only Item is it, renamed");
  }
});

test("a Balor's aura that was an Action becomes the feature it is now", async () => {
  const data = await creature("balor-mmBalor000000000");
  const aura = data.items.find(item => item.name === "Fire Aura");
  const items = data.items.map(item => ((item === aura) ? {...item, type: "action", system: {active: true, definition: {id: "fire-aura"}}} : item));
  const {stale, removed} = await staleItems({actors: [imported(data, items)]}, async () => imported(data));
  assert.deepEqual([stale.map(entry => [entry.item.id, entry.changes.type, entry.changes.system.ruleElements]), removed],
    [[[aura._id, "feature", aura.system.ruleElements]], []]);
});

test("a stat block's Item with no source id (Traits) refreshes from the copy's own; one of the table's does not, nor is any reported removed", async () => {
  const data = await creature("vampire-mmVampire0000000");
  const traits = data.items.find(item => item.name === "Traits");
  assert.ok(!traits.flags.wildpath.source && traits.flags.wildpath.conversion);
  const old = {...traits, system: {...traits.system, ruleElements: []}};
  const mine = {_id: "mine", name: "Traits", type: "feature", flags: {}, system: {ruleElements: []}};
  for ( const id of [traits._id, "otherId"] ) {
    const items = [...data.items.filter(item => item !== traits), {...old, _id: id}, mine];
    const {stale, removed} = await staleItems({actors: [imported(data, items)]}, async () => imported(data));
    assert.deepEqual([stale.map(entry => [entry.item.id, entry.changes.system.ruleElements]), removed], [[[id, traits.system.ruleElements]], []]);
  }
  // Another creature's Traits copied onto it are not its own to refresh.
  const troll = await creature("troll-mmTroll000000000");
  assert.deepEqual(await staleItems({actors: [imported(troll, [...troll.items, traits])]}, async () => imported(troll)), {stale: [], removed: [], missing: [], renamed: []});
  const renamed = data.items.map(item => ((item === traits) ? {...old, name: "Homebrew Traits"} : item));
  assert.deepEqual(await staleItems({actors: [imported(data, renamed)]}, async () => imported(data)), {stale: [], removed: [], missing: [], renamed: []});
});

test("the Items a form lent are the form's: neither refreshed, taken for the creature's own, nor reported", async () => {
  const data = await creature("stirge-mmStirge00000000");
  const lent = {...data.items[0], _id: "lent", system: {definition: {id: "bite"}}, flags: {wildpath: {...data.items[0].flags.wildpath, transformedBy: "form"}}};
  const {stale, removed, missing} = await staleItems({actors: [imported(data, [...data.items, lent])]}, async () => imported(data));
  assert.deepEqual([stale, removed, missing], [[], [], []]);
  const [first, ...rest] = data.items;
  const without = await staleItems({actors: [imported(data, [...rest, {...first, _id: "lent", flags: lent.flags}])]}, async () => imported(data));
  assert.deepEqual([without.stale, without.missing.map(part => part.source.name)], [[], [first.name]], "the form's own does not stand in for one it lacks");
});

test("a feat's other half of its name is offered to who has one; its other names are choices", async () => {
  const PACK = "Compendium.wildpath.srd-items.Item.";
  const source = {id: "boon", type: "feat"};
  const index = [["cast", "Boon", "action"], ["passive", "Boon", "feature"], ["choice", "Boon (Fire)", "feature"]]
    .map(([id, name, type]) => ({uuid: `${PACK}${id}`, name, type, flags: {wildpath: {source}}, system: {}}));
  const fromUuid = async uuid => { const found = index.find(part => part.uuid === uuid); return found && {...found, toObject: () => structuredClone(found)}; };
  const actor = {name: "Ana", type: "character"};
  const held = ({uuid, ...data}) => ({...data, id: uuid, parent: actor, _stats: {compendiumSource: uuid}, toObject: () => structuredClone(data)});
  const game = {packs: new Map([["wildpath.srd-items", {getIndex: async () => index}]]), actors: [actor]};
  actor.items = [held(index[0])];
  assert.deepEqual((await staleItems(game, fromUuid)).missing.map(part => part.uuid), [`${PACK}passive`]);
  actor.items.push(held(index[1]));
  assert.deepEqual((await staleItems(game, fromUuid)).missing, []);
});

test("a refused update is not counted as refreshed", async () => {
  const actor = {name: "Ana", updateEmbeddedDocuments: async (type, updates) => updates.slice(1)};
  const entry = id => ({item: {id, parent: actor}, changes: {system: {description: "x"}, flags: {}}});
  const {count} = await refreshItems([entry("shield"), entry("b")], {ForcedReplacement: {create: value => value}, Item: {updateDocuments: async () => []}});
  assert.equal(count, 1);
});

test("a Stirge without its Detach is offered it, and only it; an unlinked Token takes its world Actor's", async () => {
  const data = await creature("stirge-mmStirge00000000");
  const stirge = imported(data, data.items.filter(item => item.name !== "Proboscis (Detach)"));
  const token = Object.assign(imported(data, []), {isToken: true});
  token.items = stirge.items.map(item => ({...item, parent: token}));
  token.token = {actorLink: false, actor: token, delta: {items: {manages: () => false}}};
  const game = {actors: [stirge], scenes: [{tokens: [token.token]}]};
  const {missing} = await staleItems(game, async () => imported(data));
  assert.deepEqual(missing.map(part => [part.actor === stirge, part.source.name]), [[true, "Proboscis (Detach)"]]);
  const created = [];
  stirge.createEmbeddedDocuments = async (type, parts) => created.push(...parts);
  assert.equal(await addParts(missing), 1);
  assert.deepEqual([created[0].name, created[0].system, created[0]._id], ["Proboscis (Detach)", data.items.find(item => item.name === "Proboscis (Detach)").system, undefined]);
  stirge.items.push({...created[0], id: "added", parent: stirge, _stats: {}, toObject: () => created[0]});
  assert.deepEqual((await staleItems(game, async () => imported(data))).missing, [], "added once");
});

test("a spell's new part is offered to who has the spell, granted and prepared as it is; a weapon's is not", async () => {
  const PACK = "Compendium.wildpath.srd-items.Item.";
  const entry = (id, name, source, flags={}) => ({uuid: `${PACK}${id}`, name, type: "action", flags: {wildpath: {source, ...flags}}});
  const touch = {id: "touch", type: "spell"};
  const index = [entry("touch", "Vampiric Touch", touch), entry("again", "Vampiric Touch (Again)", touch),
    entry("wand", "Wand: Vampiric Touch", {...touch, castBy: "Wand"}), entry("dagger", "Dagger", {id: "dagger", type: "weapon"}),
    entry("thrown", "Dagger (Thrown)", {id: "dagger", type: "weapon"})];
  const fromUuid = async uuid => { const found = index.find(part => part.uuid === uuid);
    return found && {...found, toObject: () => ({...structuredClone(found), _id: "x", folder: "f", system: {definition: {}}})}; };
  const created = [];
  const warlock = {name: "Ana", type: "character", createEmbeddedDocuments: async (type, parts) => created.push(...parts)};
  // The wand's spell as an older version stored it, not naming its wand.
  const held = (id, flags) => { const {uuid, ...data} = index.find(part => part.uuid === `${PACK}${id}`);
    return {...data, id, parent: warlock, flags: {wildpath: {source: {...data.flags.wildpath.source, castBy: undefined}, ...flags}}, system: {definition: {}, prepared: false},
      _stats: {compendiumSource: uuid}, toObject() { return {type: this.type, name: this.name, system: this.system, flags: this.flags}; }}; };
  warlock.items = [held("wand"), held("dagger")];
  const game = {packs: new Map([["wildpath.srd-items", {getIndex: async () => index}]]), actors: [warlock]};
  assert.deepEqual((await staleItems(game, fromUuid)).missing, [], "neither the plain spell for the wand's nor the thrown Dagger");
  warlock.items.push(held("touch", {grantedBy: "patron"}));
  await addParts((await staleItems(game, fromUuid)).missing);
  assert.deepEqual(created.map(({name, system, flags, _stats, folder}) => ({name, prepared: system.prepared, grantedBy: flags.wildpath.grantedBy, link: _stats.compendiumSource, folder})),
    [{name: "Vampiric Touch (Again)", prepared: false, grantedBy: "patron", link: `${PACK}again`, folder: undefined}]);
});

test("a class from before cantrip and spellbook tables gets them, and is then offered both; what it has stays", async () => {
  const {spellSteps} = await import("../module/helpers/level-up.mjs");
  const classItem = async file => JSON.parse(await readFile(new URL(`../packs/_source/srd-classes/${file}.json`, import.meta.url)));
  const offered = (source, changes) => spellSteps({...source, system: {...source.system, spellcasting: {...source.system.spellcasting,
    ...Object.fromEntries(Object.entries(changes?.system ?? {}).map(([field, value]) => [field.replace("spellcasting.", ""), value]))}}}, 4)
    .map(step => [step.kind, step.entry.count]);
  for ( const [file, before, after] of [["wizard-phbwzdWizard0000", [["spells", 1]], [["cantrips", 1], ["spells", 2]]],
    ["cleric-phbclcCleric0000", [["spells", 1]], [["cantrips", 1], ["spells", 1]]]] ) {
    const packClass = await classItem(file);
    const old = structuredClone(packClass);
    Object.assign(old.system.spellcasting, {cantrips: [], spellbook: [], swaps: {cantrips: "", spells: ""}, ability: "presence"});
    const changes = refreshChanges(old, packClass);
    assert.ok(Object.keys(changes.system).every(field => /^spellcasting\.(cantrips|spellbook|swaps\.(cantrips|spells))$/.test(field)), `${file}: its chosen ability stays`);
    assert.deepEqual([offered(old), offered(old, changes)], [before, after], file);
    old.system.spellcasting.cantrips = [9];
    assert.ok(!Object.hasOwn(refreshChanges(old, packClass)?.system ?? {}, "spellcasting.cantrips"), `${file}: a table filled in by hand stays`);
  }
});

test("an Action gear carries is the table's own: not refreshed as its creature's spell of the same source, nor taken for it", async () => {
  const data = await creature("mage-mmMage0000000000");
  const fireball = data.items.find(item => item.name.startsWith("Fireball"));
  const definition = {...fireball.system.definition, costs: [{resource: "wand-of-sparks", amount: 1}]};
  const {_id, ...copy} = fireball;
  const carried = {...copy, system: {...copy.system, definition}};
  const wand = {_id: "wand", type: "gear", name: "Wand of Sparks", system: {}, flags: {wildpath: {grantedActions: [carried]}}};
  const brought = {...carried, _id: "brought", flags: {wildpath: {...copy.flags.wildpath, grantedBy: "wand"}}};
  const refresh = items => staleItems({packs: new Map([["wildpath.srd-creatures", {}]]), actors: [imported(data, items)]}, async () => imported(data));
  assert.deepEqual(await refresh([...data.items, wand, brought]), {stale: [], removed: [], missing: [], renamed: []});
  // Its own Fireball, renamed and out of date, still finds its copy beside the wand's.
  const old = {...fireball, name: "Big Boom", _id: "old", system: {...fireball.system, definition: {...definition, id: "older"}}};
  const {stale} = await refresh([...data.items.filter(item => item !== fireball), old, wand, brought]);
  assert.deepEqual(stale.map(entry => entry.item.id), ["old"]);
  const loose = await refresh([...data.items, {...wand, flags: {wildpath: {}}}, brought]);
  assert.deepEqual(loose.stale.map(entry => entry.item.id), ["brought"], "one no gear lists is refreshed as before");
});

test("an Item takes the compendium's reaction setting only when it has none", async () => {
  const data = await creature("ghast-mmGhast000000000");
  const [save] = structuredClone(data.items);
  save.flags.wildpath.reactionPolicy = "always";
  const of = policy => refreshChanges({...save, flags: {wildpath: {...save.flags.wildpath, reactionPolicy: policy}}}, save);
  assert.deepEqual(of(undefined).flags, {reactionPolicy: "always"});
  for ( const policy of ["ask", "never"] ) assert.equal(of(policy), null, policy);
});

test("a compendium entry that fails to load is neither stale nor reported as removed", async () => {
  const {stale, removed} = await staleItems({packs: new Map([["wildpath.srd-items", {}]]), items: [fromPack("w", oldSystem)]},
    async () => { throw new Error("socket closed"); });
  assert.deepEqual([stale, removed], [[], []]);
});

test("after an update the GMs are told once how many Items to refresh; a new world, the same content, nothing to list or another GM's client tells none", async () => {
  const cards = async ({before="old", stamp="new", items=[fromPack("w", oldSystem), fromPack("current", packed.system)], active=true}={}) => {
    const user = {id: "gm", isGM: true};
    const created = [];
    const game = {items, user, users: {activeGM: active ? user : {id: "gm2", isGM: true}}, settings: {get: () => stamp},
      i18n: {format: (key, {count}) => `${key} ${count}`}};
    await announceStale(game, before, {fromUuid: loadPacked, ChatMessage: {create: async data => created.push(data),
      getWhisperRecipients: () => [{id: "gm"}, {id: "gm2"}]}});
    return created;
  };
  assert.deepEqual(await cards(), [{content: "<p>WILDPATH.REFRESH.Updated 1</p>", whisper: ["gm", "gm2"], flags: {wildpath: {refreshItems: true}}}]);
  for ( const none of [{before: ""}, {before: "new"}, {items: []}, {active: false}] ) assert.deepEqual(await cards(none), [], JSON.stringify(none));
});

test("that card's button opens Refresh items for a GM; other messages and players get no button", t => {
  restoreGlobals(t, "document");
  globalThis.document = {createElement: () => ({addEventListener(_type, listener) { this.click = listener; }})};
  let opened = 0;
  const buttons = (flags, isGM) => {
    const appended = [];
    onRefreshCardRender({flags}, {querySelector: () => ({append: button => appended.push(button)})},
      {game: {user: {isGM}, i18n: {localize: key => key}}, open: () => opened++});
    return appended;
  };
  const [button] = buttons({wildpath: {refreshItems: true}}, true);
  button.click();
  assert.deepEqual([button.textContent, opened], ["WILDPATH.REFRESH.Open", 1]);
  assert.deepEqual([buttons({wildpath: {refreshItems: true}}, false), buttons({}, true)], [[], []]);
});

test("a copy from a compendium leaves its compendium folder behind, and its folder is nothing to refresh", () => {
  const cleared = (over, worldFolders=[]) => {
    const updates = [];
    clearForeignFolder({_source: {folder: "packfolder000001"}, pack: null, parent: null, updateSource: change => updates.push(change), ...over}, new Set(worldFolders));
    return updates;
  };
  assert.deepEqual(cleared({}), [{folder: null}], "a world copy");
  assert.deepEqual(cleared({}, ["packfolder000001"]), [], "a folder the world has (Import All made it first)");
  assert.deepEqual(cleared({parent: {}}, ["packfolder000001"]), [{folder: null}], "an Item on a creature lies in no folder");
  assert.deepEqual(cleared({pack: "world.homebrew"}), []);
  assert.deepEqual(cleared({_source: {folder: null}}), []);
  assert.equal(refreshChanges({...packed, folder: null}, {...packed, folder: "packfolder000001"}), null);
});

test("an Action named otherwise in its compendium is listed with that name, apart from what a refresh takes, and renamed only when asked", async () => {
  const updates = [];
  const actor = {name: "Ana", updateEmbeddedDocuments: async (type, data) => updates.push(["actor", type, data])};
  const item = (id, name, type="action", parent=null) => ({id, name: "Unknown", parent, _stats: {compendiumSource: "Compendium.wildpath.srd-items.Item.f"},
    toObject: () => ({...packed, type, name, flags: {wildpath: {source: {id: "f"}}}})});
  const items = [item("typed", "My Fireball"), item("same", "Fireball"), item("gear", "Old Pouch", "gear")];
  actor.items = [item("old", "Fire Ball", "action", actor)];
  const {stale, renamed} = await staleItems({items, actors: [actor]}, loadPacked);
  assert.deepEqual([stale.map(entry => entry.item.id), renamed.map(entry => [entry.item.id, entry.name])], [[], [["typed", "Fireball"], ["old", "Fireball"]]]);
  assert.equal(await renameItems(renamed.slice(1), {Item: {updateDocuments: async () => assert.fail("not chosen")}}), 1);
  assert.deepEqual(updates, [["actor", "Item", [{_id: "old", name: "Fireball"}]]]);
});
