import test from "node:test";
import assert from "node:assert/strict";
import WildPathTokenDocument from "../module/documents/token.mjs";
import {hiddenSpeaker, publicName} from "../module/helpers/entity-refs.mjs";

/** A pending Token as Foundry's client builds it before creation, with the inherited _preCreate answering `inherited`. */
async function preCreate({actorLink=false, actorId="actor", delta=null, inherited=undefined}={}) {
  const base = Object.getPrototypeOf(WildPathTokenDocument.prototype);
  const previous = base._preCreate;
  base._preCreate = async () => inherited;
  const updates = [];
  const token = Object.assign(new WildPathTokenDocument(), {actorLink, actorId, _source: {delta},
    updateSource(changes) { updates.push(changes); }});
  try {
    return {allowed: await token._preCreate({}, {}, {id: "gm"}), updates};
  } finally {
    if ( previous === undefined ) delete base._preCreate;
    else base._preCreate = previous;
  }
}

test("an unlinked Token is created with its ActorDelta in its source, so the server keeps every later delta write (live QA round 1)", async () => {
  assert.deepEqual((await preCreate()).updates, [{delta: {}}], "a summon placed from getTokenDocument().toObject() (delta null)");
  assert.deepEqual((await preCreate({actorLink: true})).updates, [], "a linked Token has no delta");
  assert.deepEqual((await preCreate({actorId: null})).updates, [], "nor a Token with no Actor");
  assert.deepEqual((await preCreate({delta: {name: "Renamed"}})).updates, [], "a delta already given is kept");
  const refused = await preCreate({inherited: false});
  assert.equal(refused.allowed, false);
  assert.deepEqual(refused.updates, [], "a creation the inherited workflow refuses is left alone");
});

test("a copy of a Token, such as a drag shows, leaves its effects out of what Foundry counts for expiry: each ended twice in one batch", () => {
  const base = Object.getPrototypeOf(WildPathTokenDocument.prototype);
  const [inherited, foundry] = [base._onDeltaMaterialized, globalThis.foundry];
  const counted = new Set();
  const registry = {addFromParent: actor => counted.add(actor), deleteFromParent: actor => counted.delete(actor)};
  base._onDeltaMaterialized = function() { registry.addFromParent(this.actor); };
  globalThis.foundry = {documents: {ActiveEffect: {registry}}};
  try {
    const tokens = new Map();
    const token = actor => Object.assign(new WildPathTokenDocument(), {id: "ogre", actor, parent: {tokens}});
    const real = token("real");
    tokens.set("ogre", real);
    real._onDeltaMaterialized();
    token("copy")._onDeltaMaterialized();
    assert.deepEqual([...counted], ["real"]);
  } finally {
    globalThis.foundry = foundry;
    if ( inherited === undefined ) delete base._onDeltaMaterialized;
    else base._onDeltaMaterialized = inherited;
  }
});

test("a vehicle is drawn and clicked beneath the creatures aboard it, however often it is prepared", () => {
  const base = Object.getPrototypeOf(WildPathTokenDocument.prototype);
  const previous = base.prepareDerivedData;
  base.prepareDerivedData = () => {};
  const prepared = (type, sort) => {
    const token = Object.assign(new WildPathTokenDocument(), {actor: {type, items: [], effects: []}, sort, _source: {sort, light: {}}, light: {}});
    token.prepareDerivedData();
    token.prepareDerivedData();
    return token.sort;
  };
  try {
    assert.equal(prepared("npc", 3), 3);
    assert.ok(prepared("vehicle", 40) < 0, "even one placed last, with the highest sort");
    assert.equal(prepared("vehicle", 5) - prepared("vehicle", 4), 1, "two vehicles keep their own order");
  } finally {
    if ( previous === undefined ) delete base.prepareDerivedData;
    else base.prepareDerivedData = previous;
  }
});

test("a Token left on Fly walks while its creature has no Fly Speed, and flies again with one", () => {
  const base = Object.getPrototypeOf(WildPathTokenDocument.prototype);
  const inherited = ["prepareDerivedData", "_onRelatedUpdate", "_inferMovementAction"].map(name => [name, base[name]]);
  Object.assign(base, {prepareDerivedData() {}, _onRelatedUpdate() {}, _inferMovementAction: () => "walk"});
  try {
    const speeds = {walk: 30, fly: 60};
    const token = Object.assign(new WildPathTokenDocument(), {actor: {type: "character", items: [], effects: [], system: {speeds}}, light: {}, reset() {},
      movementAction: "fly", _source: {movementAction: "fly", light: {}}});
    token.prepareDerivedData();
    assert.equal(token.movementAction, "fly");
    delete speeds.fly;
    token._onRelatedUpdate();
    assert.equal(token.movementAction, "walk", "the Fly spell ended");
    token.prepareDerivedData();
    assert.equal(token.movementAction, "walk");
    speeds.fly = 60;
    token._onRelatedUpdate();
    assert.equal(token.movementAction, "fly", "cast again");
    token._source.movementAction = "swim";
    token.prepareDerivedData();
    assert.equal(token.movementAction, "swim", "no Speed of its own needed");
  } finally {
    for ( const [name, method] of inherited ) if ( method ) base[name] = method; else delete base[name];
  }
});

test("a creature on a plane no player's creature sees into is named by no public card, as a hidden one", () => {
  const parent = {grid: {distance: 5, size: 100, type: 1}, tokens: []};
  const place = (name, x, {statuses=[], senses={}, hasPlayerOwner=false}={}) => {
    const token = Object.assign(new WildPathTokenDocument(), {id: name, name, x, y: 0, width: 1, height: 1, elevation: 0, parent, hidden: false,
      actor: {uuid: `Actor.${name}`, statuses: new Set(statuses), system: {senses}, hasPlayerOwner}});
    parent.tokens.push(token);
    return token;
  };
  const ghost = place("Ghost", 0, {statuses: ["ethereal"]});
  const hero = place("Hero", 300, {hasPlayerOwner: true});
  assert.deepEqual(publicName(ghost), {});
  assert.equal(hiddenSpeaker(ghost, "A creature").alias, "A creature");
  assert.deepEqual(publicName(hero), {name: "Hero"});
  hero.actor.system.senses.etherealSight = 60;
  assert.deepEqual(publicName(ghost), {name: "Ghost"}, "one player's creature sees it");
  hero.actor.system.senses = {};
  ghost.actor.hasPlayerOwner = true;
  assert.equal(hiddenSpeaker(ghost, "A creature"), null, "a player's own");
});
