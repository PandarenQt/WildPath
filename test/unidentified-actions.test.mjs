import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";

// Only the globals needed to import the real Item, Actor and their data models.
class Field { constructor(options) { this.options = options; } }
class Container { constructor(fields, options) { Object.assign(this, {fields, options}); } }
globalThis.Actor = class {};
globalThis.Item = class { constructor(data) { Object.assign(this, data); } prepareDerivedData() {} _onUpdate() {} };
globalThis.foundry = {
  abstract: {TypeDataModel: class { static defineSchema() { return {}; } prepareBaseData() {} prepareDerivedData() {} }},
  data: {fields: {SchemaField: Container, ArrayField: Container, SetField: Container, NumberField: Field, StringField: Field,
    BooleanField: Field, HTMLField: Field, ObjectField: Field, AnyField: Field}, ActiveEffectTypeDataModel: class {}},
  utils: {randomID: () => "abc"}
};
const {default: WildPathItem} = await import("../module/documents/item.mjs");
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {default: WildPathAction} = await import("../module/data/item/action.mjs");
const {default: WildPathActorBase} = await import("../module/data/actor/base.mjs");
const {actionDefinitionFromItem} = await import("../module/helpers/action-definitions.mjs");
const {createFoundryReactionProvider} = await import("../module/adapters/foundry-v14-reaction-provider.mjs");
const {automationTriggers} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
const {answerRollLocally} = await import("../module/resolvers/multiplayer-action-coordinator.mjs");
const {createFoundryDigitalRollProvider} = await import("../module/adapters/foundry-digital-roll-provider.mjs");
const {otherForms} = await import("../module/helpers/crafting.mjs");

const folder = new URL("../packs/_source/srd-items/", import.meta.url);
const pack = prefix => readdirSync(folder).filter(file => file.startsWith(prefix)).map(file => JSON.parse(readFileSync(new URL(file, folder), "utf8")));
const asUser = isGM => { globalThis.game = {user: {isGM, id: "me"}, i18n: {localize: key => key}}; };

/** A creature holding copies of `docs` as this user's client has prepared them, recording the updates it is sent. */
function holding(docs, hidden) {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "ana", updates: [],
    async updateEmbeddedDocuments(type, updates, options) { this.updates.push({type, updates, options}); }});
  actor.items = Object.assign(docs.map(doc => {
    const system = {...structuredClone(doc.system), ...hidden};
    return new WildPathItem({...structuredClone(doc), id: doc._id, uuid: `Actor.ana.Item.${doc._id}`, actor, parent: actor, system,
      _source: {name: doc.name, system: structuredClone(system)}, toObject: () => ({system: structuredClone(system)})});
  }), {get(id) { return this.find(item => item.id === id); }});
  for ( const item of actor.items ) item.prepareDerivedData();
  return actor;
}
const bottle = {identified: false, unidentified: {name: "Red Potion", description: "It smells sweet."}};
/** Every name and label in an Action's definition. */
function namesIn(definition) {
  const names = [];
  JSON.stringify(definition, (key, value) => { if ( ["name", "label"].includes(key) && value ) names.push(value); return value; });
  return names.join("|");
}

test("an Action keeps whether it is identified, by default it is, as gear does", () => {
  const {identified, unidentified} = WildPathAction.defineSchema();
  assert.equal(identified.options.initial, true);
  assert.deepEqual(Object.keys(unidentified.fields), ["name", "description"]);
});

test("a Potion of Poison not yet identified: a player reads its other name on its row, its text and its pool; the GM the real one", () => {
  const [potion] = pack("potion-of-poison");
  const bat = JSON.parse(readFileSync(new URL("../srd-creatures/bat-mmBat00000000000.json", folder), "utf8"));
  const poolLabel = actor => {
    Object.assign(actor, {type: "npc", effects: [], statuses: new Set(), flags: {}, allApplicableEffects: () => []});
    actor.system = Object.assign(new WildPathActorBase(), {classes: [], ...structuredClone(bat.system), parent: actor,
      pools: ["Potion of Poison", "Ki"].map(label => ({id: label.toLowerCase().replaceAll(" ", "-"), label, base: 1, bonus: 0, value: 1}))});
    actor.system.prepareBaseData();
    actor.system.prepareDerivedData();
    return actor.system.pools.map(pool => pool.label);
  };
  asUser(false);
  const player = holding([potion], bottle);
  assert.deepEqual([player.items[0].name, player.items[0].system.description], ["Red Potion", "It smells sweet."]);
  assert.deepEqual(poolLabel(player), ["Red Potion", "Ki"]);
  assert.equal(holding([potion], {identified: false}).items[0].name, "WILDPATH.ITEM.Unidentified", "with no name written");
  assert.equal(holding([potion], {}).items[0].name, "Potion of Poison", "one stored before the field is identified");
  asUser(true);
  const gm = holding([potion], bottle);
  assert.deepEqual([gm.items[0].name, poolLabel(gm)], ["Potion of Poison", ["Potion of Poison", "Ki"]]);
});

test("the GM's client writes the cards: the Action it resolves carries the other name, in its parts too", () => {
  asUser(true);
  const [potion] = pack("potion-of-poison");
  const read = (doc, hidden) => actionDefinitionFromItem(holding([doc], hidden).items[0]).definition;
  assert.equal(read(potion, bottle).label, "Red Potion");
  assert.equal(read(potion, {}).label, "Potion of Poison");
  const coat = pack("dagger-of-venom").find(doc => doc.name.includes("Coat"));
  assert.match(namesIn(read(coat, {})), /Dagger of Venom/u);
  const plain = read(coat, {identified: false, unidentified: {name: "Plain Dagger"}});
  assert.doesNotMatch(namesIn(plain), /Venom/u);
  assert.equal(plain.effects[0].name, "Plain Dagger");
  assert.equal(plain.id, coat.system.definition.id, "what it is known by stays");
});

test("hiding one of an object's Items hides them all, and they are still handed over together", () => {
  const daggers = pack("dagger-of-venom");
  assert.equal(daggers.length, 3);
  const [potion] = pack("potion-of-poison");
  const hidden = {identified: false, unidentified: {name: "Plain Dagger", description: ""}};
  asUser(true);
  const gm = holding([...daggers, potion], hidden);
  gm.items[0]._onUpdate({system: {identified: false}}, {}, "me");
  const others = daggers.slice(1).map(doc => doc._id).sort();
  assert.deepEqual(gm.updates[0].updates.map(({_id}) => _id).sort(), others);
  assert.deepEqual(gm.updates[0].updates[0].system, hidden);
  gm.items[1]._onUpdate({system: {identified: false}}, gm.updates[0].options, "me");
  gm.items[0]._onUpdate({system: {active: false}}, {}, "me");
  gm.items[0]._onUpdate({system: {identified: false}}, {}, "someone else");
  assert.equal(gm.updates.length, 1, "not for that write itself, another change, or another user's");
  asUser(false);
  const player = holding([...daggers, potion], hidden);
  assert.deepEqual(player.items.slice(0, 3).map(item => item.name), ["Plain Dagger", "Plain Dagger", "Plain Dagger"]);
  assert.deepEqual(otherForms(player.items[0]).map(item => item.id).sort(), others);
});

test("a Trigger's own Action on a hidden Item is offered, asked and written under the other name, its options still told apart", () => {
  asUser(true);
  const hidden = {identified: false, unidentified: {name: "Old Sword", description: ""}, active: true, attunement: ""};
  const offered = (prefix, looks) => {
    const actor = Object.assign(holding(pack(prefix), looks), {uuid: "Actor.ana", system: {resources: {}, pools: []}, statuses: new Set(), effects: []});
    const token = {id: "t", uuid: "Scene.s.Token.t", disposition: 1, actor};
    return createFoundryReactionProvider({resolve: () => null})({scene: {grid: {distance: 5}, tokens: [token]}, token}).reactions.triggers
      .map(trigger => trigger.reaction.action.label);
  };
  assert.deepEqual(offered("vorpal-sword", hidden), ["Old Sword (Cut Off a Head)", "Old Sword (Extra 30 Slashing)"]);
  assert.deepEqual(offered("vorpal-sword", {active: true, attunement: ""}), ["Vorpal Sword (Cut Off a Head)", "Vorpal Sword (Extra 30 Slashing)"]);

  const [staff] = pack("staff-of-fire-fireball");
  const rule = staff.system.ruleElements.find(element => (element.type === "Trigger") && (element.data.event === "pool.changed"));
  const looks = {identified: false, unidentified: {name: "Charred Staff"}, active: true, attunement: ""};
  const item = holding([staff], looks).items[0];
  item.system.ruleElements = [{...rule, data: {...rule.data, triggerPredicate: undefined, predicate: undefined, match: {}}}];
  const [spent] = automationTriggers(item.actor, {type: "pool.changed", data: {}}, {}, [item]);
  assert.deepEqual([spent.label, spent.definition.label], ["Charred Staff", "Charred Staff"]);
  assert.doesNotMatch(namesIn(spent.definition), /Fire/u);
  const effect = {id: "e", name: "Staff of Fire", type: "base", documentName: "ActiveEffect", parent: Object.assign(item, {documentName: "Item"}),
    system: {ruleElements: item.system.ruleElements}};
  const [ended] = automationTriggers(item.actor, {type: "pool.changed", data: {}}, {}, [effect]);
  assert.deepEqual([ended.label, ended.definition.label], ["Charred Staff", "Charred Staff"], "an effect on it too");
});

test("a player's rest rolls a hidden staff's charges, and says how many, under its other name; the GM's under the real one", async () => {
  const [staff] = pack("staff-of-fire-fireball");
  const rule = staff.system.ruleElements.find(element => element.type === "GrantResource");
  const said = async isGM => {
    const lines = [];
    asUser(isGM);
    globalThis.game.i18n.format = (key, data) => `${key} ${data.roll ?? data.name}`;
    globalThis.game.wildpath = {requestRoll: (rollRequest, options) => {
      const request = rollRequest.rollRequest ?? rollRequest;
      lines.push(JSON.stringify([rollRequest, options]));
      return answerRollLocally({rollRequest: request, rollProviders: [createFoundryDigitalRollProvider()], context: {providerId: "foundry-digital"}});
    }};
    globalThis.ChatMessage = {getSpeaker: () => ({})};
    globalThis.Roll = class Roll { constructor(formula) { this.formula = formula; }
      static fromData(data) { return new Roll(data.formula); }
      async evaluate() { this.total = 4; return this; }
      toJSON() { return {formula: this.formula, total: this.total}; }
      async toMessage({flavor}) { lines.push(flavor); } };
    const actor = Object.assign(holding([staff], {identified: false, unidentified: {name: "Charred Staff"}}), {name: "Ana", type: "character",
      statuses: new Set(), effects: [], flags: {}, updatePools: async () => {}, getFlag: () => null});
    const pool = rule.data.resourceId.replaceAll("{item}", staff._id);
    actor.system = {resources: {health: {value: 5, max: 5}}, pools: [{id: pool, value: 2, max: 10, recovery: "none"}], classes: []};
    await actor.rest("longRest");
    actor.rolledGrants = () => [{id: pool, label: "Staff of Fire", maximum: 10, roll: {type: "dice", number: 1, faces: 6}}];
    await actor.rolledPoolsMissing([]);
    return lines;
  };
  const player = await said(false);
  assert.equal(player.length, 4, "a prompt and a message for each");
  for ( const line of player ) assert.match(line, /Charred Staff/u);
  assert.doesNotMatch(player.join(), /Staff of Fire/u);
  assert.match((await said(true)).join(), /Staff of Fire/u);
});

test("of two alike objects, hiding a row of one hides that one's rows", () => {
  asUser(true);
  const daggers = pack("dagger-of-venom");
  const again = daggers.map(doc => ({...doc, _id: `${doc._id}-2`}));
  const gm = holding([...daggers, ...again], {});
  for ( const [first, copy] of [[0, daggers], [3, again]] ) for ( const at of copy.keys() ) {
    assert.deepEqual(otherForms(gm.items[first + at]).map(item => item.id).sort(), copy.filter((_, index) => index !== at).map(doc => doc._id).sort());
  }
});

test("the sheet offers the GM the box on such an Action", () => {
  const header = readFileSync(new URL("../templates/item/header.hbs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(header, /\{\{#if canDisguise\}\}\n<div class="gear-fields">\n[^\n]*name="system\.identified"[^\n]*\n[^\n]*name="system\.unidentified\.name"/u);
});
