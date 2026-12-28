import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";

/* Handing gear from one creature's sheet to another's with the real sheet and Actor classes, on SRD Items: its pools go with it. */
const srd = new Map(readdirSync("packs/_source/srd-items").map(file => JSON.parse(readFileSync(`packs/_source/srd-items/${file}`, "utf8"))).map(item => [item._id, item]));
const named = name => [...srd.values()].find(item => item.name === name);
let refuses = false;
class ActorBase {
  _onCreateDescendantDocuments() {}
  _onUpdateDescendantDocuments() {}
  _onDeleteDescendantDocuments() {}
}
class SheetBase {
  async _onDropItem(_event, item) { return (refuses || !this.actor.isOwner) ? null : this.actor.add(item.toObject()); }
  async _prepareContext() { return {}; }
  async _onDragStart(event) { event.dataTransfer.setData("text/plain", JSON.stringify({type: "Item"})); }
}
globalThis.Actor = ActorBase;
globalThis.foundry = {
  applications: {api: {HandlebarsApplicationMixin: Base => class extends Base {}, ApplicationV2: class {}, DialogV2: class {}},
    sheets: {ActorSheetV2: SheetBase, ItemSheetV2: class {}}},
  documents: {Combat: class {}, Combatant: class {}},
  abstract: {TypeDataModel: class {}},
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0, escapeHTML: String}
};
globalThis.game = {user: {id: "me"}, i18n: {localize: key => key, format: key => key}, settings: {get: () => null}};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {default: WildPathActorSheet} = await import("../module/applications/actor-sheet.mjs");
const {default: WildPathVehicleSheet} = await import("../module/applications/vehicle-sheet.mjs");

/** A creature holding what is added to it, as Foundry calls its hooks; an Item's own Actions come unawaited, as in WildPathItem. */
function creature(id, {type="character", Sheet=WildPathActorSheet, isOwner=true}={}) {
  const items = Object.assign([], {get: wanted => items.find(item => item.id === wanted)});
  const source = {system: {pools: []}};
  let made = 0;
  const actor = Object.assign(new WildPathActor(), {id, uuid: `Actor.${id}`, name: id, type, documentName: "Actor", isOwner,
    items, effects: [], statuses: new Set(), flags: {}, system: {abilities: {}, resources: {}, details: {}}, rolled: 0,
    toObject: () => structuredClone(source), update: async data => { source.system.pools = structuredClone(data["system.pools"]); }});
  actor.rolledPoolsMissing = async pools => {
    actor.rolled += actor.rolledGrants().filter(grant => !pools.some(pool => pool.id === grant.id)).length;
    return [];
  };
  const remove = gone => {
    if ( !items.includes(gone) ) return;
    items.splice(items.indexOf(gone), 1);
    for ( const other of items.filter(entry => entry.flags?.wildpath?.grantedBy === gone.id) ) void Promise.resolve().then(() => remove(other));
    actor._onDeleteDescendantDocuments(actor, "items", [gone], [gone.id], {}, "me");
  };
  actor.add = data => {
    const item = {...structuredClone(data), id: `${id}-${made++}`, parent: actor, actor, effects: [], documentName: "Item"};
    item.toObject = () => { const {parent, actor: _actor, toObject, delete: _delete, update, ...rest} = item; return structuredClone(rest); };
    item.delete = async () => remove(item);
    item.update = async changes => { for ( const [path, value] of Object.entries(changes) ) {
      const keys = path.split("."), last = keys.pop();
      keys.reduce((object, key) => object[key] ??= {}, item)[last] = value;
    }
    actor._onUpdateDescendantDocuments(actor, "items", [item], [changes], {}, "me"); };
    items.push(item);
    actor._onCreateDescendantDocuments(actor, "items", [item], [data], {}, "me");
    for ( const granted of data.flags?.wildpath?.grants ?? [] ) void Promise.resolve().then(() => {
      const action = structuredClone(srd.get(granted));
      action.flags.wildpath.grantedBy = item.id;
      actor.add(action);
    });
    return item;
  };
  const sheet = Object.assign(Object.create(Sheet.prototype), {actor});
  Object.defineProperty(sheet, "isEditable", {value: true});
  const settled = async () => { for ( let turn = 0; turn < 5; turn++ ) { await new Promise(resolve => setImmediate(resolve)); await actor.recordsSettled(); } };
  return {actor, sheet, settled, item: name => items.find(item => item.name === name),
    pools: () => Object.fromEntries(source.system.pools.map(pool => [pool.id, pool.value])),
    take: async item => { await sheet._onDropItem({}, item); await settled(); }};
}
const wand = () => named("Wand of Fireballs");
const poolOf = action => named(action).system.ruleElements.find(rule => rule.type === "GrantResource").data.resourceId;

test("a spent wand handed over arrives as spent, and comes back so", async () => {
  const [wizard, cleric] = [creature("wizard"), creature("cleric")];
  const pool = poolOf("Wand of Fireballs: Fireball");
  wizard.actor.add(wand());
  await wizard.settled();
  assert.equal(wizard.pools()[pool], 7, "a new one is full");
  await wizard.actor.updatePools({[pool]: 0});
  await cleric.take(wizard.item("Wand of Fireballs"));
  await wizard.settled();
  assert.deepEqual([cleric.pools(), wizard.pools()], [{[pool]: 0}, {}]);
  assert.ok(cleric.item("Wand of Fireballs: Fireball"), "its Action came with it");
  await wizard.take(cleric.item("Wand of Fireballs"));
  await cleric.settled();
  assert.deepEqual([wizard.pools(), cleric.pools()], [{[pool]: 0}, {}]);
});

test("a rolled count goes along without a roll, and a receiver with its own wand keeps its own count", async () => {
  const [wizard, cleric] = [creature("wizard"), creature("cleric")];
  const [beads, charges] = [poolOf("Necklace of Fireballs: Fireball"), poolOf("Wand of Fireballs: Fireball")];
  await wizard.actor.addPools(() => [{id: beads, value: 2, base: 0, bonus: 0}]);
  for ( const name of ["Necklace of Fireballs", "Wand of Fireballs"] ) wizard.actor.add(named(name));
  cleric.actor.add(wand());
  await Promise.all([wizard.settled(), cleric.settled()]);
  await wizard.actor.updatePools({[charges]: 1});
  await cleric.actor.updatePools({[charges]: 5});
  await cleric.take(wizard.item("Necklace of Fireballs"));
  await cleric.take(wizard.item("Wand of Fireballs"));
  assert.deepEqual([cleric.pools(), cleric.actor.rolled], [{[charges]: 5, [beads]: 2}, 0]);
});

test("of two potions, one drunk, the one handed over is fresh; the last goes as it is, and a wand's charges go beside a second wand", async () => {
  const [fighter, cleric, wizard] = [creature("fighter"), creature("cleric"), creature("wizard")];
  const [potion, charges] = [poolOf("Potion of Healing"), poolOf("Wand of Fireballs: Fireball")];
  for ( const item of [named("Potion of Healing"), named("Potion of Healing"), wand(), wand()] ) fighter.actor.add(item);
  await fighter.settled();
  await fighter.actor.updatePools({[potion]: 0, [charges]: 2});
  await cleric.take(fighter.item("Potion of Healing"));
  await cleric.take(fighter.item("Wand of Fireballs"));
  await fighter.settled();
  assert.deepEqual([cleric.pools(), fighter.pools()], [{[potion]: 1, [charges]: 2}, {[potion]: 0, [charges]: 2}]);
  await wizard.take(fighter.item("Potion of Healing"));
  assert.deepEqual(wizard.pools(), {[potion]: 0});
});

test("of two potions stowed on a ship, one drunk, the one unloaded is fresh; the last goes as it is", async () => {
  const [fighter, cleric, vessel, wizard, bard] = [creature("fighter"), creature("cleric"), ship(), creature("wizard"), creature("bard")];
  const potion = poolOf("Potion of Healing");
  for ( const holder of [fighter, cleric] ) holder.actor.add(named("Potion of Healing"));
  await Promise.all([fighter.settled(), cleric.settled()]);
  await fighter.actor.updatePools({[potion]: 0});
  await vessel.take(fighter.item("Potion of Healing"));
  await vessel.take(cleric.item("Potion of Healing"));
  await wizard.take(vessel.item("Potion of Healing"));
  await vessel.settled();
  assert.deepEqual([wizard.pools(), vessel.pools()], [{[potion]: 1}, {[potion]: 0}]);
  await bard.take(vessel.item("Potion of Healing"));
  assert.deepEqual(bard.pools(), {[potion]: 0});
});

test("in a fight a worn Shield dropped on one's other character costs its wearer the Action", async () => {
  const [fighter, cleric] = [creature("fighter"), creature("cleric")];
  const warnings = [];
  globalThis.ui = {notifications: {warn: text => warnings.push(text)}};
  fighter.actor.add({...structuredClone(named("Shield")), system: {...named("Shield").system, active: true}});
  let action = 0;
  fighter.actor.spendResource = async () => (action-- > 0);
  globalThis.game.combats = [{started: true, combatants: [{actor: fighter.actor}], combatant: {actor: fighter.actor}}];
  await cleric.take(fighter.item("Shield"));
  assert.deepEqual([!!cleric.item("Shield"), warnings], [false, ["WILDPATH.SHEET.ShieldAction"]]);
  action = 1;
  await cleric.take(fighter.item("Shield"));
  assert.deepEqual([!!cleric.item("Shield"), !!fighter.item("Shield")], [true, false]);
  delete globalThis.game.combats;
});

test("a drop that makes nothing leaves no pool", async () => {
  const [wizard, cleric] = [creature("wizard"), creature("cleric")];
  wizard.actor.add(wand());
  await wizard.settled();
  refuses = true;
  await cleric.take(wizard.item("Wand of Fireballs"));
  refuses = false;
  assert.deepEqual(cleric.pools(), {});
  assert.ok(wizard.item("Wand of Fireballs"));
});

/** The SRD items as their compendium gives them. */
const inPack = data => ({...structuredClone(data), id: data._id, uuid: `Compendium.srd.Item.${data._id}`, inCompendium: true, pack: "srd", parent: null,
  effects: [], toObject: () => structuredClone(data)});
const srdPack = {getIndex: async () => [...srd.values()], getDocument: async id => inPack(srd.get(id))};

test("a weapon dropped from the compendium comes with all its attacks, once each, and nothing its gear brings itself", async () => {
  globalThis.game.packs = {get: id => ((id === "srd") ? srdPack : undefined)};
  const drop = async (name, changes={}) => {
    const hero = creature("hero");
    await hero.take({...inPack(named(name)), ...changes});
    return hero.actor.items.map(item => item.name).sort();
  };
  assert.deepEqual(await drop("Dagger"), ["Dagger", "Dagger (Thrown)"]);
  assert.deepEqual(await drop("Dagger (Thrown)"), ["Dagger", "Dagger (Thrown)"], "whichever is taken");
  assert.deepEqual(await drop("Spear"), ["Spear", "Spear (Thrown)", "Spear (Two-Handed)"]);
  assert.deepEqual(await drop("Elemental Gem (Emerald)"), ["Elemental Gem (Dismiss)", "Elemental Gem (Emerald)"], "a variant is another object; what it brings comes");
  const blade = ["Sun Blade", "Sun Blade", "Sun Blade (Two-Handed)"];
  assert.deepEqual(await drop("Sun Blade (Two-Handed)"), blade, "its gear, which brings its attacks");
  const gear = [...srd.values()].find(item => (item.name === "Sun Blade") && (item.type === "gear"));
  const hero = creature("hero");
  await hero.take(inPack(gear));
  assert.deepEqual(hero.actor.items.map(item => item.name).sort(), blade);
  const healing = ["Staff of Healing (attack)", "Staff of Healing (attack) (Two-Handed)", "Staff of Healing: Cure Wounds",
    "Staff of Healing: Lesser Restoration", "Staff of Healing: Mass Cure Wounds"];
  assert.deepEqual(await drop("Staff of Healing (attack)"), healing, "with the spells it casts");
  assert.deepEqual(await drop("Staff of Healing: Cure Wounds"), healing, "whichever is taken");
  const fire = ["Staff of Fire", "Staff of Fire (attack)", "Staff of Fire (attack) (Two-Handed)", "Staff of Fire: Burning Hands", "Staff of Fire: Fireball",
    "Staff of Fire: Wall of Fire", "Staff of Fire: Wall of Fire (Create Ring)"];
  for ( const name of ["Staff of Fire (attack)", "Staff of Fire: Fireball"] ) assert.deepEqual(await drop(name), fire, "its gear brings its spells, once each");
  assert.deepEqual(await drop("Potion of Speed: Haste"), ["Potion of Speed: Haste"], "cast by no weapon");
  assert.deepEqual(await drop("Dagger", {inCompendium: false, pack: null}), ["Dagger"], "from the Items directory: that Item");
  assert.deepEqual(await drop("Dagger", {parent: {documentName: "Actor", pack: "srd"}}), ["Dagger"], "from a compendium's creature: its own");
});

test("weapons made from copies of one weapon, kept in one compendium, are each their own", async () => {
  const copies = ["Frost Brand Longsword", "Longsword +2", "Longsword +2 (Two-Handed)"].map((name, index) => ({...named("Longsword"), _id: `copy${index}`, name}));
  globalThis.game.packs = {get: () => ({getIndex: async () => copies, getDocument: async id => inPack(copies.find(copy => copy._id === id))})};
  const taken = async copy => {
    const hero = creature("hero");
    await hero.take(inPack(copy));
    return hero.actor.items.map(item => item.name);
  };
  assert.deepEqual(await taken(copies[0]), ["Frost Brand Longsword"]);
  assert.deepEqual(await taken(copies[1]), ["Longsword +2", "Longsword +2 (Two-Handed)"]);
});


const ship = options => creature("ship", {type: "vehicle", Sheet: WildPathVehicleSheet, ...options});
/** What a vehicle's sheet lists: the names of its Actions and of its cargo. */
async function lists(vehicle) {
  Object.assign(vehicle.actor.system, {immunities: {damage: [], conditions: []}, aboard: []});
  const {actions, cargo} = await vehicle.sheet._prepareContext({});
  return {actions: actions.map(item => item.name), cargo: cargo.map(item => [item.name, item.quantity])};
}

test("rations dragged to a ship leave the character and are listed as its cargo; dragged back they leave the ship", async () => {
  const [hero, vessel] = [creature("hero"), ship()];
  hero.actor.add({name: "Rations", type: "gear", system: {quantity: 10, active: true}, flags: {}});
  await vessel.take(hero.item("Rations"));
  assert.equal(hero.item("Rations"), undefined);
  assert.deepEqual(await lists(vessel), {actions: [], cargo: [["Rations", 10]]});
  await hero.take(vessel.item("Rations"));
  assert.deepEqual([vessel.actor.items.length, hero.item("Rations").system.quantity], [0, 10]);
});

test("a stowed weapon, potion or wand is cargo and none of the ship's Actions, gives it no rules, and is ready again once taken back", async () => {
  const [hero, vessel] = [creature("hero"), ship()];
  const names = ["Longsword", "Potion of Healing", "Wand of Fireballs"];
  for ( const name of [...names, "Longsword (Two-Handed)"] ) hero.actor.add(named(name));
  vessel.actor.add({name: "Claw", type: "action", system: {active: true, definition: {}}, flags: {}});
  await hero.settled();
  for ( const name of names ) await vessel.take(hero.item(name));
  assert.deepEqual(hero.actor.items.map(item => item.name), []);
  const {actions, cargo} = await lists(vessel);
  assert.deepEqual(actions, ["Claw"]);
  assert.deepEqual(cargo.map(([name]) => name), ["Longsword", "Longsword (Two-Handed)", "Potion of Healing", "Wand of Fireballs"]);
  assert.ok(vessel.actor.items.filter(item => names.includes(item.name)).every(item => item.system.active === false));
  await vessel.item("Longsword").update({"system.active": true});
  assert.deepEqual((await lists(vessel)).actions, ["Claw", "Longsword"], "a GM turns it on: the ship's own weapon");
  await vessel.item("Longsword").update({"system.active": false});
  await hero.take(vessel.item("Longsword"));
  assert.deepEqual(hero.actor.items.map(item => [item.name, item.system.active]), [["Longsword", true], ["Longsword (Two-Handed)", true]]);
});

test("a weapon made by hand moves to another sheet or a ship's cargo; a natural attack is copied", async () => {
  const [hero, vessel] = [creature("hero"), ship()];
  const attack = {type: "melee", statistic: "weapon"};
  hero.actor.add({name: "Club", type: "action", system: {active: true, definition: {attack: {...attack, weapon: {category: "simple"}}}}, flags: {}});
  hero.actor.add({name: "Bite", type: "action", system: {active: true, definition: {attack}}, flags: {}});
  for ( const name of ["Club", "Bite"] ) await vessel.take(hero.item(name));
  assert.deepEqual(hero.actor.items.map(item => item.name), ["Bite"]);
  assert.deepEqual(await lists(vessel), {actions: ["Bite"], cargo: [["Club", null]]});
  await hero.take(vessel.item("Club"));
  assert.deepEqual([vessel.item("Club"), hero.item("Club").system.active], [undefined, true]);
});

test("cargo that can't be loaded stays where it was: a failed copy, a player who doesn't own the ship", async () => {
  const hero = creature("hero");
  hero.actor.add({name: "Rations", type: "gear", system: {quantity: 10}, flags: {}});
  refuses = true;
  await ship().take(hero.item("Rations"));
  refuses = false;
  const theirs = ship({isOwner: false});
  await theirs.take(hero.item("Rations"));
  assert.ok(hero.item("Rations"));
  assert.equal(theirs.actor.items.length, 0);
  assert.deepEqual([theirs.sheet._canDragStart(), hero.sheet._canDragStart()], [false, true], "an observer drags nothing off it");
});

test("an Action another Item brought is dragged to the hotbar alone; the creature's own as an Item", async () => {
  const hero = creature("hero");
  hero.actor.add({name: "Second Wind", type: "action", system: {}, flags: {wildpath: {grantedBy: "fighter"}}});
  hero.actor.add({name: "Club", type: "action", system: {}, flags: {}});
  const dragged = [];
  const drag = name => hero.sheet._onDragStart({currentTarget: {dataset: {itemId: hero.item(name).id}}, dataTransfer: {setData: (_type, data) => dragged.push(JSON.parse(data).type)}});
  await drag("Second Wind");
  await drag("Club");
  assert.deepEqual(dragged, ["WildPathHotbarAction", "Item"]);
});

test("the rows of both sheets can be dragged (V14 binds `.draggable`), but not what another Item brought", () => {
  const rows = file => [...readFileSync(`templates/actor/${file}`, "utf8").matchAll(/<li class="(sheet-row[^>]*)" data-item-id="\{\{item\.id\}\}"/gu)].map(match => match[1]);
  const [character, vehicle] = [rows("actor-sheet.hbs"), rows("vehicle-sheet.hbs")];
  // The Features and the Other items share one row.
  assert.deepEqual([character.length, vehicle.length], [3, 2]);
  assert.equal(readFileSync("templates/actor/actor-sheet.hbs", "utf8").split("{{> itemRow item=item}}").length - 1, 2);
  assert.ok([...character, ...vehicle].every(row => row.includes("draggable")));
  assert.equal([...character, ...vehicle].filter(row => row.includes("{{#unless item.granted}} draggable{{/unless}}")).length, 2, "not gear or cargo; a character's Action goes to the hotbar");
});
