import {test} from "node:test";
import assert from "node:assert/strict";
import {companionOwnershipChanges} from "../module/adapters/foundry-v14-companions.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

const users = [{id: "gm", isGM: true}, {id: "ana"}, {id: "bo"}, {id: "cy"}];
// Ana owns the summoner, Bo the fighter, Cy nothing.
const owners = {"Actor.summoner": ["ana"], "Actor.fighter": ["bo"]};
const owns = (userId, ref) => (owners[ref] ?? []).includes(userId);

test("every Player who owns a controller controls the companion; GMs and others are left alone", () => {
  assert.deepEqual(companionOwnershipChanges({controllers: ["Actor.summoner"], users, owns}).changes, {ana: 3});
  assert.deepEqual(companionOwnershipChanges({ownership: {ana: 3}, previous: ["Actor.summoner"],
    controllers: ["Actor.summoner", "Actor.fighter"], users, owns}).changes, {bo: 3}, "sharing control adds the fighter's Player");
});

test("a Player who controlled a companion only through a removed controller returns to the default", () => {
  assert.deepEqual(companionOwnershipChanges({ownership: {ana: 3, bo: 3}, previous: ["Actor.summoner", "Actor.fighter"],
    controllers: ["Actor.fighter"], users, owns}).changes, {ana: -1});
  assert.deepEqual(companionOwnershipChanges({ownership: {cy: 3}, previous: ["Actor.summoner"], controllers: [], users, owns}).changes,
    {}, "an owner the GM set by hand is not touched");
});

test("a Player whose control ends has the ownership they had before it, whichever way it was given", async () => {
  const {createFoundryCompanions} = await import("../module/adapters/foundry-v14-companions.mjs");
  const heroes = Object.fromEntries(["one", "two"].map(name => [`Actor.${name}`, {uuid: `Actor.${name}`, testUserPermission: user => user?.id === "ana"}]));
  const game = {user: {id: "gm", isGM: true}, users: Object.assign([...users], {activeGM: {id: "gm"}})};
  const companions = createFoundryCompanions({game, fromUuid: ref => heroes[ref] ?? null, replace: value => value});
  const creature = (ownership, controllers=[]) => ({uuid: "Actor.horse", ownership, flags: {}, system: {companion: {kind: "companion", controllers}},
    async update(data) {
      for ( const [path, value] of Object.entries(data) ) {
        const keys = path.split("."), last = keys.pop();
        keys.reduce((at, key) => (at[key] ??= {}), this)[last] = value;
      }
    }});
  /** Ana's ownership after each of `steps` (who controls the creature then). */
  const levels = async (horse, ...steps) => {
    const seen = [];
    for ( const step of steps ) {
      await companions.setControllers(horse, {controllers: step.map(name => `Actor.${name}`)});
      seen.push(horse.ownership.ana);
    }
    return seen;
  };
  assert.deepEqual(await levels(creature({default: 0, ana: 3}), ["one"], [], ["one"], []), [3, 3, 3, 3], "the GM made her its Owner by hand");
  assert.deepEqual(await levels(creature({default: 0, ana: 2}), ["one"], [], ["one"], []), [3, 2, 3, 2], "an Observer");
  assert.deepEqual(await levels(creature({default: 0}), ["one"], []), [3, undefined], "a summon: nothing before, and no -1 kept");
  // Two heroes of one player, one after the other and overlapping.
  assert.deepEqual(await levels(creature({default: 0, ana: 2}), ["one"], ["one", "two"], ["two"], []), [3, 3, 3, 2]);
  assert.deepEqual(await levels(creature({default: 0, ana: 3}), ["one"], ["one", "two"], ["two"], []), [3, 3, 3, 3]);
  assert.deepEqual(await levels(creature({default: 0, ana: 2}), ["one"], ["two"], []), [3, 3, 2]);
  // A world from before the record: controlled already, with nothing noted.
  assert.deepEqual(await levels(creature({default: 0, ana: 3}, ["Actor.one"]), ["one", "two"], [], ["one"], []), [3, undefined, 3, undefined]);
  // The GM lowered it meanwhile: that stays.
  const lowered = creature({default: 0, ana: 3});
  await levels(lowered, ["one"]);
  lowered.ownership.ana = 1;
  assert.deepEqual(await levels(lowered, []), [1]);
  // Its controller deleted: the record still says whose control ends.
  const orphan = creature({default: 0, ana: 2});
  await levels(orphan, ["one"]);
  delete heroes["Actor.one"];
  assert.deepEqual(await levels(orphan, []), [2]);
});

test("controller costs are validated like the Action's own costs", () => {
  const definition = controllerCosts => ({schemaVersion: 1, id: "action:bite", label: "Bite", costs: {allOf: []}, controllerCosts});
  assert.equal(validateActionDefinition(definition({allOf: [{capability: "bonus-action", amount: 1},
    {capability: "movement", amount: 10}]})).ok, true);
  assert.deepEqual(validateActionDefinition(definition({allOf: [{capability: "bonus-action", amount: -1}]})).errors
    .map(error => error.path), ["controllerCosts.allOf.0.amount"]);
});

test("an effect giving control makes its creature its giver's companion while it lasts (metadata.control: Sway Rats' Swayed, Q18.6)", async t => {
  const {createFoundryCompanions} = await import("../module/adapters/foundry-v14-companions.mjs");
  const piper = {uuid: "Actor.piper", documentName: "Actor", testUserPermission: user => user?.id === "ana"};
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = ref => ((ref === piper.uuid) ? piper : null);
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
  const writes = [];
  const swarm = {uuid: "Scene.s.Token.rats.Actor.rats", ownership: {}, effects: [], system: {companion: {kind: "companion", controllers: []}},
    async update(data) {
      writes.push(data);
      this.system.companion = data["system.companion"];
      this.ownership = data.ownership ?? this.ownership;
    }};
  const effect = (id, metadata={control: true}, sourceRef=piper.uuid) => ({id, parent: swarm, disabled: false,
    flags: {wildpath: {conditionEffect: {sourceRef, metadata}}},
    async update(data) { if ( "flags.wildpath.controlRef" in data ) this.flags.wildpath.controlRef = data["flags.wildpath.controlRef"]; }});
  const game = {user: {id: "gm", isGM: true}, users: Object.assign([...users], {activeGM: {id: "gm"}})};
  const companions = createFoundryCompanions({game, fromUuid: ref => ((ref === piper.uuid) ? piper : null), replace: value => value});

  await companions.onEffectCreated(effect("plain", {}));
  assert.equal(writes.length, 0, "an effect giving no control");
  const swayed = effect("swayed");
  swarm.effects.push(swayed);
  await companions.onEffectCreated(swayed);
  assert.deepEqual(swarm.system.companion.controllers, ["Actor.piper"], "its giver controls it");
  assert.equal(swarm.ownership.ana, 3, "and the piper's Player owns it");
  const again = effect("again");
  swarm.effects.push(again);
  await companions.onEffectCreated(again);
  assert.equal(writes.length, 1, "a second such effect from the same giver changes nothing");
  swarm.effects.splice(swarm.effects.indexOf(swayed), 1);
  await companions.onEffectDeleted(swayed);
  assert.equal(writes.length, 1, "the control lasts while one is left");
  swarm.effects.splice(swarm.effects.indexOf(again), 1);
  await companions.onEffectDeleted(again);
  assert.deepEqual(swarm.system.companion.controllers, [], "the last one gone, it is no one's");
  assert.equal(swarm.ownership.ana, undefined, "and its Player's ownership returns to the default");

  // Only the active GM writes.
  const player = createFoundryCompanions({game: {...game, user: {id: "ana"}}, fromUuid: () => piper});
  await player.onEffectCreated(effect("swayed"));
  assert.equal(writes.length, 2);

  // A controller it had before the effect (its summoner) keeps it when the effect ends.
  swarm.system.companion = {kind: "summon", controllers: ["Actor.piper"]};
  const command = effect("command");
  swarm.effects.push(command);
  await companions.onEffectCreated(command);
  swarm.effects.splice(swarm.effects.indexOf(command), 1);
  await companions.onEffectDeleted(command);
  assert.deepEqual([writes.length, swarm.system.companion.controllers], [2, ["Actor.piper"]], "the effect gave nothing, so took nothing");

  // Its giver no longer found as the effect ends (a slain piper's Token deleted): the control it gave still goes.
  swarm.system.companion = {kind: "companion", controllers: []};
  const lost = effect("lost");
  swarm.effects.push(lost);
  await companions.onEffectCreated(lost);
  assert.deepEqual(swarm.system.companion.controllers, ["Actor.piper"]);
  lost.flags.wildpath.conditionEffect.sourceRef = "Scene.s.Token.gone";
  swarm.effects.splice(swarm.effects.indexOf(lost), 1);
  await companions.onEffectDeleted(lost);
  assert.deepEqual(swarm.system.companion.controllers, [], "no one's again, so another piper may sway it");
});

test("the GM ticks who controls a creature, those it has listed too; a cancel or a player changes nothing", async t => {
  restoreGlobals(t, "foundry", "game", "fromUuidSync");
  const {askCompanion} = await import("../module/applications/companion-control.mjs");
  const party = ["Ana", "Bo"].map(name => ({uuid: `Actor.${name}`, name, type: "character", hasPlayerOwner: true, system: {}}));
  let answer = null, shown = null;
  globalThis.foundry = {applications: {api: {DialogV2: {input: async options => { shown = options.content; return answer; }}}}, utils: {escapeHTML: text => text}};
  globalThis.game = {actors: party, user: {isGM: true}, i18n: {localize: key => key, format: key => key}};
  globalThis.fromUuidSync = uuid => ({"Scene.s.Token.lich": {name: "Lich"}, "Actor.Ana": party[0]}[uuid] ?? null);
  const set = [];
  const wolf = {uuid: "Actor.wolf", name: "Wolf", system: {companion: {kind: "summon", controllers: ["Scene.s.Token.lich", "Actor.gone"]}},
    setCompanion: async options => void set.push(options)};
  await askCompanion(wolf);
  assert.deepEqual(set, [], "cancelled");
  assert.match(shown, /controller\.0" checked> Lich.*controller\.1"> Ana.*controller\.2"> Bo/su);
  assert.match(shown, /value="summon" selected/u);
  answer = {"controller.0": false, "controller.1": true, "controller.2": true, kind: "companion"};
  await askCompanion(wolf);
  assert.deepEqual(set, [{kind: "companion", controllers: ["Actor.Ana", "Actor.Bo"]}]);
  globalThis.game.user.isGM = false;
  await askCompanion(wolf);
  assert.equal(set.length, 1, "a player is not asked");
});
