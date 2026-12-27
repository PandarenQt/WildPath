import {test} from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to import the real runtime.
globalThis.Actor = class {};
globalThis.ActiveEffect = class {};
const {registerFoundryV14MultiplayerResolution} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");

test("an Item deleted passes each of its effects, with the deletion's options, to the effect.ended dispatch (an enchantment's creator)", async () => {
  const handlers = [];
  const looked = [];
  const game = {user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}}, socket: {on() {}, emit() {}}, i18n: {localize: key => key}};
  const previous = {Hooks: globalThis.Hooks, fromUuid: globalThis.fromUuid};
  globalThis.Hooks = {callAll() { return false; }, on(name, fn) { if ( name === "deleteItem" ) handlers.push(fn); }};
  // The creator looked up is the sign its Triggers would run; none is found, so nothing further runs.
  globalThis.fromUuid = async uuid => { looked.push(uuid); return null; };
  try {
    assert.equal(registerFoundryV14MultiplayerResolution({game}).ok, true);
  } finally {
    globalThis.Hooks = previous.Hooks;
  }
  try {
    const gem = {id: "gem", documentName: "Item", parent: {documentName: "Actor"}};
    const effect = (id, creatorRef) => ({id, parent: gem, flags: {wildpath: creatorRef ? {enchantment: {key: "vessel", creatorRef}} : {}},
      system: {ruleElements: [{type: "Trigger", data: {event: "effect.ended", action: {id: "action:ended"}}}]}});
    gem.effects = [effect("vessel", "Actor.wizard"), effect("own", null), effect("other", "Actor.cleric")];
    const fire = async options => { for ( const handler of handlers ) handler(gem, options, "gm"); await new Promise(setImmediate); };
    await fire({wildpath: {ended: false}});
    assert.deepEqual(looked, [], "a hand-over is no ending");
    await fire({});
    assert.deepEqual(looked, ["Actor.wizard", "Actor.cleric"], "each enchantment's creator; the Item's own effect names none");
  } finally {
    globalThis.fromUuid = previous.fromUuid;
  }
});

test("an Item that goes with its whole creature (an Actor deleted, an unlinked Token's) ends its enchantments; a linked Token's Actor stays", async () => {
  const handlers = {};
  const looked = [];
  const game = {user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}}, socket: {on() {}, emit() {}}, i18n: {localize: key => key}};
  const previous = {Hooks: globalThis.Hooks, fromUuid: globalThis.fromUuid};
  globalThis.Hooks = {callAll() { return false; }, on(name, fn) { (handlers[name] ??= []).push(fn); }};
  globalThis.fromUuid = async uuid => { looked.push(uuid); return null; };
  try {
    assert.equal(registerFoundryV14MultiplayerResolution({game}).ok, true);
  } finally {
    globalThis.Hooks = previous.Hooks;
  }
  try {
    // A summon holding an Item a wizard enchanted (its effect.ended Trigger runs on the wizard).
    const summon = () => {
      const actor = {documentName: "Actor", items: []};
      const gem = {id: "gem", documentName: "Item", parent: actor};
      gem.effects = [{id: "vessel", parent: gem, flags: {wildpath: {enchantment: {key: "vessel", creatorRef: "Actor.wizard"}}},
        system: {ruleElements: [{type: "Trigger", data: {event: "effect.ended", action: {id: "action:ended"}}}]}}];
      actor.items = [gem];
      return actor;
    };
    const fire = async (name, document, options={}) => {
      for ( const handler of handlers[name] ?? [] ) handler(document, options, "gm");
      await new Promise(setImmediate);
    };
    await fire("deleteToken", {actorLink: true, actor: summon()});
    assert.deepEqual(looked, [], "a linked Token's Actor stays");
    // Taken to another Scene: made there, deleted here with `replacements`.
    const body = {id: "net", actorLink: false, actor: summon(), flags: {wildpath: {holds: {effectUuid: "Actor.held.ActiveEffect.net"},
      summon: {casterUuid: "Actor.caster"}}}};
    const dispatched = [];
    game.wildpath.automation = {dispatch: async type => { dispatched.push(type); }};
    body.actor.system = {resources: {health: {value: 5}}};
    globalThis.fromUuidSync = uuid => ((uuid === "Actor.caster") ? {uuid} : null);
    await fire("deleteToken", body, {replacements: {net: "Scene.other.Token.net"}});
    assert.deepEqual([looked.splice(0), dispatched], [["Actor.caster"], []],
      "a creature on another Scene now has not gone: no Item, hold or summon ends, its caster's marker follows it");
    await fire("deleteToken", body, {replacements: {other: "Scene.other.Token.other"}});
    assert.deepEqual([looked.splice(0).sort(), dispatched], [["Actor.caster", "Actor.held.ActiveEffect.net", "Actor.wizard"], ["summon.ended"]],
      "one deleted has: its caster's concentration is looked at too");
    delete globalThis.fromUuidSync;
    await fire("deleteToken", {actorLink: false, actor: summon()});
    assert.deepEqual(looked, ["Actor.wizard"], "an unlinked Token takes its own Actor's Items with it");
    await fire("deleteActor", summon());
    assert.deepEqual(looked, ["Actor.wizard", "Actor.wizard"], "a world Actor deleted takes its Items with it");
    await fire("deleteActor", summon(), {wildpath: {ended: false}});
    assert.equal(looked.length, 2, "a deletion passing the flag is no ending");
    // The deleteActiveEffect hook forwards its user: the committing client's own deferred deletion waits for its
    // afterCommit, while another user's runs as it lands.
    const deferred = summon().items[0].effects[0];
    for ( const handler of handlers.deleteActiveEffect ) handler(deferred, {wildpath: {endsAfterCommit: true}}, "gm");
    await new Promise(setImmediate);
    assert.equal(looked.length, 2, "this client's own deferred ending waits for its commit");
    for ( const handler of handlers.deleteActiveEffect ) handler(deferred, {wildpath: {endsAfterCommit: true}}, "player");
    await new Promise(setImmediate);
    assert.deepEqual(looked.slice(2), ["Actor.wizard"], "another user's deferred deletion ends as it lands");
  } finally {
    globalThis.fromUuid = previous.fromUuid;
  }
});
