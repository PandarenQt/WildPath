import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryHolders} from "../module/adapters/foundry-v14-holders.mjs";
import {OBJECT_RULE} from "../module/helpers/rule-elements.mjs";

const NET = {name: "Net", ac: 10, hp: 5, img: "icons/svg/net.svg",
  ruleElements: [{schemaVersion: 1, id: "net-immune", type: "GrantImmunity", data: {damageTypes: ["bludgeoning", "poison", "psychic"]}}]};

/**
 * A Scene with the held creature's Token, a world of Actors, and a hold on the creature: a Restrained from a Net (with
 * `holder`, `escapeEndsAll`) beside a second effect of the same use and an unrelated one. Deleting documents records them
 * and runs nothing else, as Foundry's hooks are called by the test.
 */
function fixture({user="gm", holder=NET, endsAll=true}={}) {
  const log = {created: [], deletedTokens: [], deletedEffects: [], deletedActors: []};
  const scene = {id: "scene", active: true, tokens: [],
    async createEmbeddedDocuments(type, data) {
      log.created.push({type, data});
      for ( const entry of data ) scene.tokens.push({...entry, id: `token${scene.tokens.length}`, parent: scene});
    },
    async deleteEmbeddedDocuments(type, ids) {
      log.deletedTokens.push(...ids);
      scene.tokens = scene.tokens.filter(token => !ids.includes(token.id));
    }};
  const actors = new Map();
  const meta = {actionDefinitionId: "throw-net", ...(holder ? {holder} : {}), escapeDC: 10, escapeByOthers: true,
    ...(endsAll ? {escapeEndsAll: true} : {})};
  const condition = metadata => ({conditionEffect: {sourceRef: "Actor.thrower", metadata}});
  const creature = {documentName: "Actor", effects: [],
    async deleteEmbeddedDocuments(type, ids) {
      log.deletedEffects.push(...ids);
      creature.effects = creature.effects.filter(effect => !ids.includes(effect.id));
    }};
  const held = {id: "netted", x: 300, y: 200, width: 1, height: 1, elevation: 0, level: "ground", parent: scene, actor: creature};
  creature.getDependentTokens = () => [held];
  scene.tokens.push(held);
  const hold = {id: "hold", uuid: "Actor.netted.ActiveEffect.hold", name: "Restrained", parent: creature,
    flags: {wildpath: condition(meta)}};
  const sibling = {id: "slowed", uuid: "Actor.netted.ActiveEffect.slowed", parent: creature,
    flags: {wildpath: condition({actionDefinitionId: "throw-net"})}};
  const other = {id: "blessed", uuid: "Actor.netted.ActiveEffect.blessed", parent: creature,
    flags: {wildpath: {conditionEffect: {sourceRef: "Actor.cleric", metadata: {actionDefinitionId: "bless"}}}}};
  creature.effects.push(hold, sibling, other);
  const previous = globalThis.CONFIG;
  globalThis.CONFIG = {Actor: {documentClass: {async create(data) {
    const actor = {id: `actor${actors.size}`, data,
      async getTokenDocument(tokenData) { return {toObject: () => ({...tokenData, actorId: actor.id, texture: data.prototypeToken.texture})}; },
      async delete() { log.deletedActors.push(actor.id); actors.delete(actor.id); }};
    actors.set(actor.id, actor);
    return actor;
  }}}};
  const game = {user: {id: user}, users: {activeGM: {id: "gm"}}, actors: {get: id => actors.get(id)}};
  const fromUuid = async uuid => creature.effects.find(effect => effect.uuid === uuid) ?? null;
  const holders = createFoundryHolders({game, fromUuid});
  const restore = () => { globalThis.CONFIG = previous; };
  return {log, scene, actors, creature, hold, holders, restore, bodyToken: () => scene.tokens.find(token => token.flags?.wildpath?.holds)};
}

test("a hold with a holder lands: the active GM makes its object Actor and a flagged Token over the held creature", async () => {
  const {log, actors, hold, holders, restore, bodyToken} = fixture();
  try {
    await holders.onEffectChanged(hold);
    const [actor] = actors.values();
    assert.equal(actor.data.name, "Net");
    assert.deepEqual([actor.data.system.defenses.ac.value, actor.data.system.resources.health.value, actor.data.img], [10, 5, "icons/svg/net.svg"]);
    assert.deepEqual(actor.data.items[0].system.ruleElements.map(rule => rule.type), [OBJECT_RULE.type, "GrantImmunity"], "the object rule, then its own");
    const token = bodyToken();
    assert.deepEqual([token.x, token.y, token.width, token.height, token.level, token.actorId], [300, 200, 1, 1, "ground", actor.id]);
    assert.deepEqual(token.flags.wildpath, {holds: {effectUuid: hold.uuid, tokenId: "netted"}, leavesAtDeath: true});
    assert.equal(log.created.length, 1);
  } finally { restore(); }
});

test("a hold that ends while its body is being made leaves no body behind", async () => {
  const {log, actors, creature, hold, holders, restore, bodyToken} = fixture();
  try {
    const making = holders.onEffectChanged(hold);
    // At once, its Actor still being made: there is no body yet to remove.
    creature.effects = creature.effects.filter(effect => effect !== hold);
    const ended = holders.onEffectDeleted(hold);
    assert.equal(log.created.length, 0);
    await Promise.all([making, ended]);
    assert.deepEqual([log.created.length, log.deletedTokens.length, bodyToken()], [1, 1, undefined]);
    // Foundry then calls the deleteToken hook.
    await holders.onTokenDeleted({id: "body", actorId: "actor0", parent: null, flags: log.created[0].data[0].flags});
    assert.equal(actors.size, 0);
  } finally { restore(); }
});

test("only the active GM makes a body, and only for an enabled hold with a holder", async () => {
  for ( const [options, change] of [[{user: "player"}, {}], [{holder: null}, {}], [{}, {disabled: true}]] ) {
    const {log, hold, holders, restore} = fixture(options);
    try {
      await holders.onEffectChanged({...hold, ...change});
      assert.deepEqual(log.created, [], JSON.stringify(options) + JSON.stringify(change));
    } finally { restore(); }
  }
});

test("the body's Token destroyed ends the hold and its escapeEndsAll group, then its Actor goes; once each", async () => {
  const {log, creature, hold, holders, restore, bodyToken} = fixture();
  try {
    await holders.onEffectChanged(hold);
    const token = bodyToken();
    // At 0 Hit Points the death settle step (or a GM) deletes it; Foundry then calls the deleteToken hook.
    await token.parent.deleteEmbeddedDocuments("Token", [token.id]);
    await holders.onTokenDeleted(token);
    assert.deepEqual(log.deletedEffects, ["hold", "slowed"], "the Bless another creature gave stays");
    assert.deepEqual(creature.effects.map(effect => effect.id), ["blessed"]);
    assert.deepEqual(log.deletedActors, ["actor0"]);
    // The hold's deletion hook then finds its Token gone.
    await holders.onEffectDeleted(hold);
    assert.deepEqual(log.deletedTokens, [token.id]);
  } finally { restore(); }
});

test("without escapeEndsAll the body's Token ends the hold alone", async () => {
  const {log, hold, holders, restore, bodyToken} = fixture({endsAll: false});
  try {
    await holders.onEffectChanged(hold);
    const token = bodyToken();
    await token.parent.deleteEmbeddedDocuments("Token", [token.id]);
    await holders.onTokenDeleted(token);
    assert.deepEqual(log.deletedEffects, ["hold"]);
  } finally { restore(); }
});

test("the hold ending (an escape) removes its body's Token, and that Token's deletion removes the Actor; once each", async () => {
  const {log, creature, hold, holders, restore, bodyToken} = fixture();
  try {
    await holders.onEffectChanged(hold);
    const token = bodyToken();
    await creature.deleteEmbeddedDocuments("ActiveEffect", ["hold"]);
    await holders.onEffectDeleted(hold);
    assert.deepEqual(log.deletedTokens, [token.id]);
    await holders.onTokenDeleted(token);
    assert.deepEqual(log.deletedEffects, ["hold"], "the hold already gone ends nothing more");
    assert.deepEqual(log.deletedActors, ["actor0"]);
  } finally { restore(); }
});

test("a player's client neither ends a hold nor removes a body", async () => {
  const {log, hold, holders, restore} = fixture({user: "player"});
  try {
    const token = {id: "t", actorId: "actor0", parent: null, flags: {wildpath: {holds: {effectUuid: hold.uuid, tokenId: "netted"}}}};
    await holders.onTokenDeleted(token);
    await holders.onEffectDeleted(hold);
    assert.deepEqual([log.deletedEffects, log.deletedTokens, log.deletedActors], [[], [], []]);
  } finally { restore(); }
});


test("a status hold made bare (toggleStatusEffect) gets its body when its flags arrive in the update; later updates make no second", async () => {
  const {log, hold, holders, restore, scene} = fixture();
  try {
    const flags = hold.flags;
    hold.flags = {};
    await holders.onEffectChanged(hold);
    assert.deepEqual(log.created, [], "created bare: no holder yet");
    hold.flags = flags;
    // The flag update, then a second update arriving before the first's Token is made, then one after.
    await Promise.all([holders.onEffectChanged(hold), holders.onEffectChanged(hold)]);
    await holders.onEffectChanged(hold);
    assert.equal(log.created.length, 1);
    assert.equal(scene.tokens.filter(token => token.flags?.wildpath?.holds).length, 1);
  } finally { restore(); }
});

test("a hold disabled when it lands gets its body once it is enabled", async () => {
  const {log, hold, holders, restore} = fixture();
  try {
    await holders.onEffectChanged({...hold, disabled: true});
    assert.deepEqual(log.created, []);
    await holders.onEffectChanged({...hold, disabled: false});
    assert.equal(log.created.length, 1);
  } finally { restore(); }
});
