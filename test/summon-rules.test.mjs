import {test} from "node:test";
import assert from "node:assert/strict";
import "./fixtures/foundry-actor-globals.mjs";

// Gap cluster summon-mod: a summoner's SummonRules read live by the creatures one of its Actions summoned. Only the
// globals needed to import the real Actor class.
globalThis.ActiveEffect = class { get isSuppressed() { return false; } };
const {default: WildPathActor, invalidateRules} = await import("../module/documents/actor.mjs");

const MARK_DIE = {type: "table", key: {type: "class-level", class: "ranger"}, rows: {1: {type: "dice", number: 1, faces: 6},
  20: {type: "dice", number: 1, faces: 10}}};
const FURY = {schemaVersion: 1, id: "fury", type: "SummonRules", predicate: {tagsAll: ["id:action:companion"]}, data: {rules: [
  {schemaVersion: 1, id: "fury", type: "ExtraDamage", predicate: {equals: {path: "attack.fromSummoner.hunters-mark", value: true}},
    data: {domains: ["damage"], expression: MARK_DIE, damageType: "force", once: "turn"}},
  {schemaVersion: 1, id: "hide", type: "Modifier", data: {domains: ["armorClass"], value: 2}}]}};

const creature = data => Object.assign(Object.create(WildPathActor.prototype), {effects: [], items: [], statuses: new Set(), flags: {}, ...data});

function setup(t, {tags=["id:action:companion"]}={}) {
  const fury = {id: "fury-item", uuid: "Actor.ranger.Item.fury-item", name: "Bestial Fury", type: "feature",
    system: {active: true, ruleElements: [FURY]}};
  const ranger = creature({documentName: "Actor", id: "ranger", uuid: "Actor.ranger", items: [fury],
    system: {classes: [{id: "ranger", levels: 5}]}});
  const beast = creature({documentName: "Actor", id: "beast", uuid: "Scene.s.Token.b.Actor.beast", system: {},
    token: {flags: {wildpath: {summon: {casterUuid: "Actor.ranger", kind: "summon", tags}}}}});
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => ((uuid === "Actor.ranger") ? ranger : null);
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
  invalidateRules();
  return {ranger, beast};
}

const furyDice = beast => beast.getExtraDamage(["damage"], {context: {attack: {fromSummoner: {"hunters-mark": true}}}})
  .map(entry => entry.expression);

test("SummonRules: the creature its Action summoned reads its summoner's rules live, numbers its summoner's (Bestial Fury)", t => {
  const {ranger, beast} = setup(t);
  assert.deepEqual(furyDice(beast), [{type: "dice", number: 1, faces: 6}], "its 5th-level ranger's 1d6 on its ranger's mark");
  assert.deepEqual(beast.getExtraDamage(["damage"], {context: {attack: {fromSummoner: {}}}}), [], "not on another creature");
  assert.equal(beast.getStatistic("armorClass").totalModifier, 2, "a Modifier too");
  assert.equal(beast.summonOwners()[0].source.name, "Bestial Fury", "named after its summoner's feature");
  // Its ranger levels: the beast already standing gains the larger die at once.
  ranger.system.classes[0].levels = 20;
  invalidateRules();
  assert.deepEqual(furyDice(beast), [{type: "dice", number: 1, faces: 10}], "1d10 once its ranger is 20th level");
  // A feature its ranger loses (or gains) counts at once too.
  ranger.items = [];
  invalidateRules();
  assert.deepEqual(furyDice(beast), [], "gone with its ranger's feature");
  assert.deepEqual(ranger.summonOwners(), [], "a creature nobody summoned reads none");
});

test("SummonRules: another Action's summons, or one summoned before its flag kept tags, read nothing", t => {
  assert.deepEqual(furyDice(setup(t, {tags: ["id:action:summon-beast"]}).beast), [], "another Action's");
  assert.deepEqual(furyDice(setup(t, {tags: null}).beast), [], "a summon flag with no tags");
});

test("SummonRules: a Trigger an unidentified Item gives runs under the name players may read", async t => {
  const {automationTriggers} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
  const {ranger, beast} = setup(t);
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  globalThis.game = {i18n: {localize: key => key}};
  const pulse = {schemaVersion: 1, id: "pulse", type: "Trigger", data: {event: "turn.started", action: {schemaVersion: 1, id: "action:pulse", label: "Horn of Storms: Pulse",
    costs: {allOf: []}, targeting: {type: "self"}}}};
  const horn = system => ({id: "horn", uuid: "Actor.ranger.Item.horn", name: "Horn of Storms", type: "gear", documentName: "Item",
    system: {active: true, ruleElements: [{...FURY, data: {rules: [pulse]}}]}, _source: {name: "Horn of Storms", system}});
  const ran = system => {
    ranger.items = [horn(system)];
    invalidateRules();
    const [{label, definition}] = automationTriggers(beast, {type: "turn.started"}, {});
    return [label, definition.label];
  };
  assert.deepEqual(ran({identified: false, unidentified: {name: "Old horn"}}), ["Old horn", "Old horn"]);
  assert.deepEqual(ran({identified: true}), ["Horn of Storms", "Horn of Storms: Pulse"]);
});
