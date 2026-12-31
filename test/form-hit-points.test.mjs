import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {dataModelStubs} from "./fixtures/data-model-stubs.mjs";
import {hookGame, runtimeHooks} from "./fixtures/runtime-hooks.mjs";

// Only the globals needed to import the real Actor, ActiveEffect and vehicle model; a field records what it holds.
globalThis.Actor = class {};
globalThis.ActiveEffect = class { _onDelete() {} static async _preDeleteOperation() {} };
globalThis.foundry = {
  ...dataModelStubs,
  utils: {isEmpty: value => Object.keys(value).length === 0, setProperty: (object, path, value) => {
    const keys = path.split(".");
    const last = keys.pop();
    keys.reduce((node, key) => (node[key] ??= {}), object)[last] = value;
  }}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");
const {default: WildPathVehicle} = await import("../module/data/actor/vehicle.mjs");
const {default: WildPathActorBase} = await import("../module/data/actor/base.mjs");
const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
const {applyActionTransformation} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");

const HEALTH = ["system.resources.health.value", "system.resources.health.temp"];
/** A creature's Hit Points, stored and prepared alike, recording each update and its options. */
function withHealth(target, value, temp=0, max=value) {
  return Object.assign(target, {system: {resources: {health: {value, temp, max}}}, _source: {system: {resources: {health: {value, temp}}}},
    updates: [],
    async update(changes, options) {
      // The possession's mark on the body (flags.wildpath.possessedBy) is kept, not recorded as a Hit Point write.
      if ( "flags.wildpath.possessedBy" in changes ) return void (this.flags = {wildpath: {possessedBy: changes["flags.wildpath.possessedBy"]}});
      this.updates.push([HEALTH.map(path => changes[path]), options?.wildpath ?? null]);
      for ( const [path, key] of [[HEALTH[0], "value"], [HEALTH[1], "temp"]] ) {
        if ( path in changes ) this.system.resources.health[key] = this._source.system.resources.health[key] = changes[path];
      }
    }});
}
/**
 * Ana (30/30), the Guard whose body she takes (7 of 27, 3 Temporary) and a Bandit (11 of 11). An effect's deletion runs
 * the real `_preDeleteOperation` first, as V14's client backend does, and records its operation and Ana's Hit Points then.
 */
function scene() {
  const host = withHealth({name: "Guard", uuid: "Scene.s.Token.host.Actor.guard", prototypeToken: {width: 1, height: 1}, items: [], toObject: () => ({system: {}})}, 7, 3, 27);
  const bandit = withHealth({name: "Bandit", uuid: "Scene.s.Token.bandit.Actor.bandit", prototypeToken: {width: 1, height: 1}, items: [], toObject: () => ({system: {}})}, 11);
  const deletes = [];
  let made = 0;
  const caster = withHealth(Object.assign(Object.create(WildPathActor.prototype), {id: "ana", uuid: "Actor.ana", name: "Ana",
    effects: Object.assign([], {get(id) { return this.find(effect => effect.id === id); }}), items: [], flags: {}, statuses: new Set(),
    isToken: true, token: null,
    async createEmbeddedDocuments(type, data) {
      // Each document is stamped as V14's server does, so what was laid during a possession is told from what was before.
      const docs = data.map(entry => ({id: `${type}-${made++}`, disabled: false, parent: caster, ...entry, _stats: {createdTime: made},
        toObject() { return {_id: this.id, type: this.type, statuses: this.statuses, flags: this.flags}; },
        async delete(options={}) {
          const operation = {...options, ids: [this.id]};
          await WildPathActiveEffect._preDeleteOperation([this], operation, globalThis.game.user);
          deletes.push({operation, health: [caster.system.resources.health.value, caster.system.resources.health.temp]});
          caster.effects.splice(caster.effects.indexOf(this), 1);
        }}));
      if ( type === "ActiveEffect" ) this.effects.push(...docs);
      return docs;
    }}), 30);
  return {host, bandit, caster, deletes};
}
/** This client's user; the forms it can find, and which of them it owns. */
function asUser(id, {forms=[], owned=forms}={}) {
  const notices = [];
  for ( const form of forms ) form.isOwner = owned.includes(form);
  Object.assign(globalThis, {game: {i18n: {format: (key, data) => `${key} ${data.name ?? data.form ?? ""}`.trim()},
    user: {id, isGM: id === "gm"}, users: {activeGM: {id: "gm"}}}, ui: {notifications: {warn: text => notices.push(text)}},
  fromUuid: async uuid => forms.find(form => form.uuid === uuid) ?? null});
  return notices;
}
/** Ana possessing the Guard, then taking 5 damage. */
async function possessing({forms, owned}={}) {
  const world = scene();
  asUser("gm", {forms: [world.host, world.bandit]});
  await world.caster.transform(world.host, {copies: [], hitPoints: "form"});
  await world.caster.update({[HEALTH[0]]: 2});
  asUser("gm", {forms: forms?.(world) ?? [world.host, world.bandit], owned: owned?.(world)});
  return world;
}

test("hitPoints \"form\": the body's Hit Points become its creature's, its own and the body's maximum stored, written as no healing", async () => {
  const {host, caster} = scene();
  asUser("gm", {forms: [host]});
  await caster.transform(host, {copies: [], hitPoints: "form"});
  assert.deepEqual(caster.effects[0].flags.wildpath.transformation.hitPoints, {own: {value: 30, temp: 0}, max: 27});
  assert.deepEqual(caster.updates, [[[7, 3], {notHealing: true}]], "Chill Touch on the caster does not keep the body's");
  const plain = scene();
  await plain.caster.transform(plain.host, {copies: []});
  assert.equal(plain.caster.effects[0].flags.wildpath.transformation.hitPoints, undefined, "a form without it keeps its own");
  assert.deepEqual(plain.caster.updates, []);
});

test("hitPoints \"fresh\": a pool as large as the form's maximum, dropped as the form ends, the stat block never written to", async () => {
  const {host, caster} = scene();
  asUser("gm", {forms: [host]});
  await caster.transform(host, {copies: [], hitPoints: "fresh"});
  assert.deepEqual(caster.effects[0].flags.wildpath.transformation.hitPoints, {fresh: true, own: {value: 30, temp: 0}, max: 27});
  assert.deepEqual(caster.updates, [[[27, 0], {notHealing: true}]]);
  await caster.update({[HEALTH[0]]: 4});
  await caster.revertTransformation();
  assert.deepEqual([caster.updates.at(-1), host.updates, host.flags], [[[30, 0], {notHealing: true}], [], undefined]);

  const valid = transform => validateActionDefinition({schemaVersion: 1, id: "action:shift", label: "Shift", costs: {allOf: []},
    targeting: {type: "self"}, transform}).ok;
  assert.deepEqual([valid({formRef: "Actor.bear", hitPoints: "fresh"}), valid({choiceId: "form", hitPoints: "fresh"}), valid({formRef: "Actor.bear", hitPoints: "form"}),
    valid({revert: true, hitPoints: "fresh"}), valid({formRef: "Actor.bear", hitPoints: "fresh", temporaryHealth: "form"})], [true, true, false, false, false]);
  const calls = [];
  await applyActionTransformation({options: {actor: {transform: async (_form, policy) => calls.push(policy)}},
    state: {actionDefinition: {transform: {formRef: host.uuid, hitPoints: "fresh"}}, source: {}}}, {fromUuid: async () => host});
  assert.deepEqual(calls, [{hitPoints: "fresh"}]);
});

test("a form that ends says so to its creature's lent Items; one replaced or taken back does not", () => {
  const told = [];
  const ending = options => {
    const effect = Object.assign(Object.create(WildPathActiveEffect.prototype), {id: "form", flags: {wildpath: {transformation: {}}},
      parent: {documentName: "Actor", items: [], effects: [], deleteTransformationCopies: async (_id, _effect, {ended}) => told.push(ended)}});
    effect._onDelete(options, globalThis.game.user.id);
  };
  asUser("gm");
  [{}, {wildpath: {ended: false}}, {wildpath: {rollback: true}}].forEach(ending);
  assert.deepEqual(told, [true, false, false]);
});

test("a revert gives the creature its own Hit Points before the deletion, and an owned body what is left, once", async () => {
  const {host, caster, deletes} = await possessing();
  assert.equal(await caster.revertTransformation(), true);
  assert.deepEqual(host.updates, [[[2, 3], {notHealing: true}]], "5 damage reached the body");
  assert.deepEqual(caster.updates.at(-1), [[30, 0], {notHealing: true}], "its own Hit Points back");
  assert.deepEqual(deletes.map(({operation, health}) => [operation.wildpath, health]), [[undefined, [30, 0]]],
    "restored before the deletion, nothing left for the GM");
  assert.equal(caster.effects.length, 0);
  assert.equal(await caster.releaseForm({flags: {wildpath: {transformation: {formRef: "Actor.bear"}}}}), null, "a Wild Shape has none");
});

test("on a player's client the creature is restored there, and the body it doesn't own is left to the active GM's hook", async () => {
  const {host, caster, deletes} = await possessing({owned: () => []});
  asUser("player", {forms: [host], owned: []});
  const [effect] = caster.effects;
  await caster.revertTransformation();
  assert.deepEqual([host.updates, caster.updates.at(-1), deletes[0].health], [[], [[30, 0], {notHealing: true}], [30, 0]]);
  assert.deepEqual(deletes[0].operation.wildpath, {formLeft: {[effect.id]: {value: 2, temp: 3}}});

  // The runtime's deleteActiveEffect hook: only the active GM writes, only what an operation left it.
  const game = hookGame();
  const {deleteActiveEffect: handlers} = await runtimeHooks(game);
  const fire = async options => { for ( const handler of handlers ) handler(effect, options, "player"); await new Promise(setImmediate); };
  await fire({});
  await fire({wildpath: {formLeft: {other: {value: 9, temp: 0}}}});
  game.user.id = "player";
  await fire(deletes[0].operation);
  assert.deepEqual(host.updates, [], "no release without its Hit Points left, nor on a player's client");
  game.user.id = "gm";
  await fire(deletes[0].operation);
  assert.deepEqual(host.updates, [[[2, 3], {notHealing: true}]]);
});

test("the active GM gives Hit Points back only to a body this possession holds: an effect a player wrote naming another gives it nothing", async () => {
  const {host, bandit, caster} = await possessing();
  assert.equal(host.flags.wildpath.possessedBy, `Actor.ana.ActiveEffect.${caster.effects[0].id}`, "the body names its possession");
  const game = hookGame();
  const {deleteActiveEffect: handlers} = await runtimeHooks(game);
  // A player's own effect naming the Bandit, never possessed, and one naming the Guard, which another effect possesses.
  for ( const [id, form] of [["forged", bandit], ["other", host]] ) {
    const effect = {id, parent: caster, flags: {wildpath: {transformation: {formRef: form.uuid}}}};
    for ( const handler of handlers ) handler(effect, {wildpath: {formLeft: {[id]: {value: 0, temp: 0}}}}, "player");
  }
  await new Promise(setImmediate);
  assert.deepEqual([host.updates, bandit.updates], [[], []]);
});

/** Records a creature's effect writes (`created`, `deleted` with their options) on `target`. */
function recordsEffects(target) {
  return Object.assign(target, {created: [], deleted: [],
    async createEmbeddedDocuments(type, data, options) { this.created.push(...data); this.createdOptions = options; return data; },
    async deleteEmbeddedDocuments(type, ids, options) {
      this.deleted.push([ids, options]);
      for ( const id of ids ) this.effects.splice(this.effects.findIndex(effect => effect.id === id), 1);
    }});
}

test("a condition laid on the ridden body moves to the body when the possession ends; one from before stays with its creature", async () => {
  const lay = async caster => {
    const [prone] = await caster.createEmbeddedDocuments("ActiveEffect", [{type: "condition", statuses: ["prone"],
      flags: {wildpath: {conditionEffect: {sourceRef: "Actor.wolf"}}}}]);
    return prone;
  };
  // On the GM's client, owning the body.
  const gm = scene();
  asUser("gm", {forms: [gm.host]});
  const [frightened] = await gm.caster.createEmbeddedDocuments("ActiveEffect", [{type: "condition", statuses: ["frightened"]}]);
  await gm.caster.transform(gm.host, {copies: [], hitPoints: "form"});
  const prone = await lay(gm.caster);
  // Custom effects laid during the ride: a foe's Slowed is the body's, Ana's own Bless (from her Token) and a source-less
  // GM effect stay hers.
  const [slowed, bless, note] = await gm.caster.createEmbeddedDocuments("ActiveEffect", [
    {type: "effect", flags: {wildpath: {conditionEffect: {sourceRef: "Actor.mage"}}}},
    {type: "effect", flags: {wildpath: {conditionEffect: {sourceRef: "actor:ana"}}}}, {type: "effect", flags: {}}]);
  recordsEffects(gm.caster);
  recordsEffects(gm.host);
  await gm.caster.revertTransformation();
  assert.deepEqual(gm.host.created, [{type: "condition", statuses: ["prone"], flags: {wildpath: {conditionEffect: {sourceRef: "Actor.wolf"}}}},
    {type: "effect", statuses: undefined, flags: {wildpath: {conditionEffect: {sourceRef: "Actor.mage"}}}}],
    "the bite's Prone and the foe's Slowed, their sources kept");
  assert.deepEqual(gm.host.createdOptions, {wildpath: {applied: false}}, "moved to the body as no new application");
  assert.deepEqual(gm.caster.deleted, [[[prone.id, slowed.id], {wildpath: {ended: false}}]], "taken off its creature as no ending");
  assert.deepEqual(gm.caster.effects.map(each => each.id), [frightened.id, bless.id, note.id],
    "its own condition from before, its own Bless and a source-less effect stay");

  // A player's deletion of a body it doesn't own: the active GM's hook moves them.
  const player = await possessing({owned: () => []});
  await lay(player.caster);
  recordsEffects(player.caster);
  recordsEffects(player.host);
  asUser("player", {forms: [player.host], owned: []});
  const [effect] = player.caster.effects;
  await player.caster.revertTransformation();
  assert.deepEqual([player.host.created, player.caster.deleted], [[], []], "nothing the player could not write");
  asUser("gm", {forms: [player.host]});
  await player.caster.giveFormBack(effect, player.deletes[0].operation.wildpath.formLeft[effect.id]);
  assert.deepEqual(player.host.created.map(data => data.statuses), [["prone"]]);
  assert.equal(player.caster.effects.length, 0);
});

test("a plain deletion (a concentration ending), or a player's new transform, restores the creature before the next form is taken", async () => {
  const gm = await possessing();
  await gm.caster.effects[0].delete();
  await gm.caster.transform(gm.bandit, {copies: [], hitPoints: "form"});
  assert.deepEqual(gm.caster.effects[0].flags.wildpath.transformation.hitPoints.own, {value: 30, temp: 0}, "not the Guard's 2");
  assert.deepEqual(gm.host.updates, [[[2, 3], {notHealing: true}]]);

  const player = await possessing({owned: () => []});
  asUser("player", {forms: [player.host, player.bandit], owned: []});
  await player.caster.transform(player.bandit, {copies: [], hitPoints: "form"});
  assert.deepEqual(player.caster.effects[0].flags.wildpath.transformation.hitPoints.own, {value: 30, temp: 0});
  assert.deepEqual(player.caster.updates.slice(-2), [[[30, 0], {notHealing: true}], [[11, 0], {notHealing: true}]]);
  assert.deepEqual(player.deletes[0].operation.wildpath.formLeft, {[player.deletes[0].operation.ids[0]]: {value: 2, temp: 3}});
});

test("a body that is gone restores only its creature, and the GM is told", async () => {
  const {host, caster, deletes} = await possessing({forms: () => []});
  const [effect] = caster.effects;
  const notices = asUser("gm", {forms: []});
  await caster.revertTransformation();
  assert.deepEqual([host.updates, caster.updates.at(-1)], [[], [[30, 0], {notHealing: true}]]);
  await caster.giveFormBack(effect, deletes[0].operation.wildpath.formLeft[effect.id]);
  assert.deepEqual(notices, ["WILDPATH.NOTICE.FormGone Ana"]);
});

test("its creature's Hit Point maximum is the stored one, with the form unresolvable (a reload); without it, its own", () => {
  const prepared = transformation => {
    const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "ana", uuid: "Actor.ana", name: "Ana", type: "vehicle",
      items: [], statuses: new Set(), flags: {}, effects: transformation ? [{id: "form", disabled: false, flags: {wildpath: {transformation}},
        system: {ruleElements: []}}] : []});
    actor.allApplicableEffects = () => actor.effects;
    const system = Object.assign(new WildPathVehicle(), {parent: actor, biography: "", defenses: {ac: {base: 15}}, pools: [],
      resources: {health: {base: 30, bonus: 0, max: 30, value: 7, temp: 0}, movement: {base: 30, bonus: 0, max: 0, value: 0, spent: 0}},
      immunities: {damage: [], conditions: []}, aboard: []});
    actor.system = system;
    system.prepareBaseData();
    system.prepareDerivedData();
    return [system.resources.health.max, system.resources.health.value];
  };
  globalThis.fromUuidSync = () => null;
  try {
    assert.deepEqual(prepared({formRef: "Scene.s.Token.host.Actor.guard", hitPoints: {own: {value: 30, temp: 0}, max: 27}}), [27, 7]);
    assert.deepEqual(prepared({formRef: "Scene.s.Token.host.Actor.guard", hitPoints: {own: {value: 30, temp: 0}, max: 5}}), [5, 5],
      "its Hit Points are clamped to it");
    assert.deepEqual(prepared({formRef: "Actor.bear"}), [30, 7], "a form without it");
    assert.deepEqual(prepared(null), [30, 7]);
  } finally {
    delete globalThis.fromUuidSync;
  }
});

test("the SRD Vampire as a bat has the bat's Speeds, after a reload too, when only the Bat's index entry can be read", async () => {
  const pack = id => JSON.parse(readFileSync(new URL(`../packs/_source/srd-creatures/${id}.json`, import.meta.url), "utf8"));
  const [vampire, bat] = [pack("vampire-mmVampire0000000"), pack("bat-mmBat00000000000")];
  const {caster: actor} = scene();
  asUser("gm");
  Object.assign(actor, {type: "npc", items: vampire.items.map(item => ({...item, id: item._id, uuid: `Actor.ana.Item.${item._id}`}))});
  actor.allApplicableEffects = () => actor.effects;
  const speeds = () => {
    const {system} = structuredClone(vampire);
    actor.system = Object.assign(new WildPathActorBase(), {parent: actor, pools: [], classes: [], ...system});
    actor._source = {system: vampire.system};
    actor.statuses = new Set(actor.effects.flatMap(effect => effect.statuses ?? []));
    actor.system.prepareBaseData();
    actor.system.prepareDerivedData();
    return actor.system.speeds;
  };
  assert.deepEqual(speeds(), {walk: 40, climb: 40});
  const {formRef, ...policy} = vampire.items.find(item => item.name === "Shape-Shift").system.definition.transform;
  const form = {...bat, uuid: formRef, toObject: () => structuredClone(bat)};
  await actor.transform(form, policy);
  try {
    globalThis.fromUuidSync = () => ({_id: bat._id, uuid: formRef, name: bat.name});
    assert.deepEqual(speeds(), {walk: 5, fly: 30, climb: 0});
    // One taken before its statistics were stored still reads its form, when it can.
    delete actor.effects[0].flags.wildpath.transformation.statistics;
    globalThis.fromUuidSync = () => form;
    assert.equal(speeds().walk, 5);
  } finally {
    delete globalThis.fromUuidSync;
  }
});

test("a form's Fortitude does not change its creature's own Hit Point maximum; the creature's own changes still do", async () => {
  const {caster: actor} = scene();
  asUser("gm");
  Object.assign(actor, {type: "character", items: []});
  actor.allApplicableEffects = () => actor.effects;
  let raised = [];
  actor.getAbilityScoreChanges = () => raised;
  const source = () => ({abilities: {fortitude: {value: 15}}, details: {level: 5, type: "humanoid"},
    resources: {health: {base: 44, value: 44, temp: 0, bonus: 0, perLevelFortitude: 1}, movement: {base: 30, bonus: 0, value: 30, spent: 0}}});
  const prepared = () => {
    actor.system = Object.assign(new WildPathActorBase(), {parent: actor, pools: [], classes: [], ...source()});
    actor._source = {system: source()};
    actor.system.prepareBaseData();
    actor.system.prepareDerivedData();
    return [actor.system.abilities.fortitude.value, actor.system.resources.health.max];
  };
  assert.deepEqual(prepared(), [15, 49]);
  const wolf = {uuid: "Actor.wolf", name: "Wolf", type: "npc", system: {abilities: {fortitude: {value: 12}}}, items: []};
  await actor.transform({...wolf, toObject: () => structuredClone(wolf)}, {takes: ["abilities.fortitude.value"]});
  assert.deepEqual(prepared(), [12, 49], "the form's 12 is used for rolls, not for Hit Points");
  raised = [{ability: "fortitude", mode: "override", value: 19}];
  assert.deepEqual(prepared(), [19, 59], "an Amulet of Health still counts");
});

test("a character's gear does not weigh down a form with a Might of its own: a loaded fighter as a bat flies at the bat's Speed", async () => {
  const {caster: actor} = scene();
  asUser("gm");
  Object.assign(actor, {type: "character", items: [{id: "mail", name: "Chain Mail", type: "gear", flags: {}, system: {active: true, quantity: 1, weight: 200}}]});
  actor.allApplicableEffects = () => actor.effects;
  const source = () => ({abilities: {might: {value: 16}}, details: {level: 5, type: "humanoid"},
    resources: {health: {base: 44, value: 44, temp: 0, bonus: 0}, movement: {base: 30, bonus: 0, value: 30, spent: 0}}});
  const walk = () => {
    actor.system = Object.assign(new WildPathActorBase(), {parent: actor, pools: [], classes: [], ...source()});
    actor._source = {system: source()};
    actor.system.prepareBaseData();
    actor.system.prepareDerivedData();
    return actor.system.speeds.walk;
  };
  assert.equal(walk(), 30);
  const toad = {uuid: "Actor.toad", name: "Toad", type: "npc", system: {abilities: {might: {value: 1}}, resources: {movement: {base: 20}}}, items: []};
  await actor.transform({...toad, toObject: () => structuredClone(toad)}, {takes: ["abilities.might.value", "resources.movement.base"]});
  assert.equal(walk(), 20);
  actor.effects.splice(0);
  actor.items[0].system.weight = 300;
  assert.equal(walk(), 5, "over its own capacity, its own shape is slowed as before");
});

test("a cap on walking Speed leaves the Speeds beside it (a flying broom, a raven form); one on movement caps them all", () => {
  const {caster: actor} = scene();
  asUser("gm");
  Object.assign(actor, {type: "npc", items: []});
  actor.allApplicableEffects = () => actor.effects;
  const speeds = (resource, maximum) => {
    const rules = [["GrantMovement", {mode: "fly", distance: 50}], ["ResourceCap", {resources: [resource], maximum}]]
      .map(([type, data], index) => ({schemaVersion: 1, id: `r${index}`, type, data}));
    actor.effects.splice(0, Infinity, {id: `${resource}${maximum}`, name: "Broom", disabled: false, parent: actor, flags: {}, statuses: new Set(), system: {ruleElements: rules, modifiers: []}});
    const source = {abilities: {}, details: {type: "humanoid"}, resources: {health: {base: 9, value: 9, temp: 0, bonus: 0}, movement: {base: 30, bonus: 0, value: 30, spent: 0}}};
    actor.system = Object.assign(new WildPathActorBase(), {parent: actor, pools: [], classes: [], ...structuredClone(source)});
    actor._source = {system: source};
    actor.system.prepareBaseData();
    actor.system.prepareDerivedData();
    return {...actor.system.speeds};
  };
  assert.deepEqual([speeds("walk", 0), speeds("walk", 20), speeds("movement", 0)], [{walk: 0, fly: 50}, {walk: 20, fly: 50}, {walk: 0, fly: 0}]);
});

const POSSESS = {schemaVersion: 1, id: "action:possess", label: "Possess", costs: {allOf: []}, targeting: {type: "single"},
  save: {ability: "presence", dc: {value: 15}}, transform: {formFrom: "target", copies: [], hitPoints: "form"}};

test("hitPoints is \"form\" on a target's body without temporaryHealth, and reaches the transform", async () => {
  const valid = transform => validateActionDefinition({...POSSESS, transform: {...POSSESS.transform, ...transform}}).ok;
  assert.equal(valid({}), true);
  assert.equal(valid({hitPoints: "own"}), false);
  assert.equal(valid({hitPoints: true}), false);
  assert.equal(valid({temporaryHealth: "form"}), false, "the body's Hit Points are not also Temporary ones");
  assert.equal(valid({formFrom: undefined, formRef: "Actor.bear"}), false, "a stat block many share is given nothing back");
  assert.equal(valid({hitPoints: undefined}), true);
  const calls = [];
  const caster = {id: "caster", parent: {tokens: new Map([["host", {actor: {name: "Guard"}}]])}};
  await applyActionTransformation({options: {actor: {async transform(form, policy) { calls.push(policy); }}},
    state: {actionDefinition: POSSESS, source: {tokenRef: "Scene.s.Token.caster", tokenId: "caster"},
      results: {saveResolution: {results: [{ok: true, success: false, target: {tokenId: "host"}}]}}}},
  {fromUuid: async uuid => (uuid === "Scene.s.Token.caster" ? caster : null)});
  assert.deepEqual(calls, [{copies: [], hitPoints: "form"}]);
});
