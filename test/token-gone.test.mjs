import {test} from "node:test";
import assert from "node:assert/strict";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";

// Only the globals needed to import the real runtime.
globalThis.Actor = class {};
globalThis.ActiveEffect = class {};
const {registerFoundryV14MultiplayerResolution} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");

const collection = (documents=[]) => Object.assign(documents, {get: id => documents.find(entry => entry.id === id)});
const apply = (target, changes) => {
  for ( const [path, value] of Object.entries(changes) ) {
    const keys = path.split(".");
    const last = keys.pop();
    keys.reduce((node, key) => (node[key] ??= {}), target)[last] = value;
  }
};
const settled = async () => { for ( let i = 0; i < 20; i++ ) await new Promise(setImmediate); };

/**
 * Scenes, Actors and Tokens with the real runtime on their hooks. A deletion does what V14 does: every document leaves its
 * collection, then each one's hook runs, then a deleted Token's attached Regions are deleted, unawaited; deleting a document
 * that is gone fails.
 */
function world(t, {gm="gm"}={}) {
  const handlers = {};
  const fire = (name, ...args) => { for ( const handler of handlers[name] ?? [] ) handler(...args); };
  const failures = [];
  const scenes = collection();
  const actors = collection();
  const game = {user: {id: "gm", isGM: true}, users: {activeGM: {id: gm}}, scenes, actors, combat: null, combats: [],
    socket: {on() {}, emit() {}}, i18n: {localize: key => key, format: (key, data) => `${key} ${Object.values(data).join(" ")}`}};
  const resolve = uuid => {
    const [kind, id, ...rest] = String(uuid).split(".");
    let found = {Actor: actors, Scene: scenes}[kind]?.get(id) ?? null;
    for ( let i = 0; found && (i < rest.length); i += 2 ) {
      found = (rest[i] === "Token") ? found.tokens.get(rest[i + 1]) : (rest[i] === "Region") ? found.regions.get(rest[i + 1])
        : (rest[i] === "Actor") ? found.actor : (rest[i] === "ActiveEffect") ? found.effects.get(rest[i + 1]) : null;
    }
    return found ?? null;
  };
  const previous = {Hooks: globalThis.Hooks, fromUuid: globalThis.fromUuid, fromUuidSync: globalThis.fromUuidSync, warn: console.warn, error: console.error};
  globalThis.Hooks = {callAll() { return false; }, on(name, fn) { (handlers[name] ??= []).push(fn); }};
  globalThis.fromUuidSync = resolve;
  globalThis.fromUuid = async uuid => resolve(uuid);
  console.warn = console.error = (...args) => { failures.push(args); };
  t.after(() => { Object.assign(console, {warn: previous.warn, error: previous.error});
    Object.assign(globalThis, {Hooks: previous.Hooks, fromUuid: previous.fromUuid, fromUuidSync: previous.fromUuidSync}); });
  const take = (documents, ids, type) => ids.map(id => {
    const index = documents.findIndex(entry => entry.id === id);
    if ( index < 0 ) throw new Error(`${type} ${id} does not exist`);
    return documents.splice(index, 1)[0];
  });

  let made = 0;
  function creature(actor, effects=[]) {
    Object.assign(actor, {documentName: "Actor", name: actor.id, items: [], effects: collection(), statuses: new Set(), system: {resources: {health: {value: 10, max: 10}}},
      async createEmbeddedDocuments(_type, data) {
        return data.map(entry => {
          const id = entry._id ?? `effect-${made += 1}`;
          const effect = {documentName: "ActiveEffect", statuses: new Set(), ...structuredClone(entry), id, uuid: `${actor.uuid}.ActiveEffect.${id}`, parent: actor,
            async update(changes) { apply(effect, changes); fire("updateActiveEffect", effect, changes, {}, "gm"); },
            async delete() { return actor.deleteEmbeddedDocuments("ActiveEffect", [id]); }};
          actor.effects.push(effect);
          fire("createActiveEffect", effect, {}, "gm");
          return effect;
        });
      },
      async updateEmbeddedDocuments(_type, updates) { for ( const {_id, ...changes} of updates ) apply(actor.effects.get(_id), changes); },
      async deleteEmbeddedDocuments(_type, ids, options={}) {
        await null;
        if ( actor.token && !actor.token.parent.tokens.includes(actor.token) ) throw new Error(`${actor.uuid} does not exist`);
        for ( const effect of take(actor.effects, ids, "ActiveEffect") ) fire("deleteActiveEffect", effect, options, "gm");
      }});
    for ( const effect of effects ) void actor.createEmbeddedDocuments("ActiveEffect", [effect]);
    return actor;
  }
  const hero = (id, effects) => {
    const actor = creature({id, uuid: `Actor.${id}`, token: null}, effects);
    actor.getDependentTokens = () => scenes.flatMap(scene => scene.tokens.filter(token => token.actorLink && (token.actorId === id)));
    actors.push(actor);
    return actor;
  };

  function scene(id) {
    const grid = {isSquare: true, size: 100, sizeX: 100, sizeY: 100, distance: 5, units: "ft", type: FOUNDRY_GRID_TYPES.SQUARE,
      isHexagonal: false, isGridless: false,
      getOffset: point => ({i: Math.floor(point.y / 100), j: Math.floor(point.x / 100)}),
      getTopLeftPoint: offset => ({x: offset.j * 100, y: offset.i * 100}),
      getCenterPoint: offset => ({x: (offset.j * 100) + 50, y: (offset.i * 100) + 50}),
      getVertices: ({i, j}) => [{x: j * 100, y: i * 100}, {x: (j + 1) * 100, y: i * 100}, {x: (j + 1) * 100, y: (i + 1) * 100}, {x: j * 100, y: (i + 1) * 100}],
      getAdjacentOffsets: ({i, j}) => [{i: i - 1, j}, {i, j: j + 1}, {i: i + 1, j}, {i, j: j - 1}],
      measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 100 * 5})};
    const place = {id, uuid: `Scene.${id}`, grid, walls: [], tokens: collection(), regions: collection(), lights: collection(), levels: new Map(),
      dimensions: {distance: 5, units: "ft", size: 100, sceneX: 0, sceneY: 0, sceneWidth: 3000, sceneHeight: 3000, columns: 30, rows: 30},
      async createEmbeddedDocuments(type, data) {
        assert.equal(type, "Region");
        return data.map(entry => {
          const region = {...structuredClone(entry), id: `region-${made += 1}`, parent: place,
            async update(changes) { apply(region, changes); },
            async delete() { return place.deleteEmbeddedDocuments("Region", [region.id]); }};
          region.uuid = `Scene.${id}.Region.${region.id}`;
          place.regions.push(region);
          return region;
        });
      },
      async deleteEmbeddedDocuments(type, ids, options={}) {
        await null;
        const gone = take((type === "Token") ? place.tokens : place.regions, ids, type);
        for ( const document of gone ) fire(`delete${type}`, document, options, "gm");
        if ( type !== "Token" ) return;
        const attached = place.regions.filter(region => ids.includes(region.attachment?.token));
        for ( const region of attached ) region.attachment.token = null;
        if ( attached.length ) void place.deleteEmbeddedDocuments("Region", attached.map(region => region.id)).catch(error => failures.push([error]));
      }};
    scenes.push(place);
    return place;
  }

  /** A Token of `actor` (a hero's: linked), else of a creature of its own (`effects`). */
  function token(place, id, {actor=null, x=0, y=0, effects=[], light={bright: 0, dim: 0}, flags={}}={}) {
    const placed = {documentName: "Token", id, uuid: `${place.uuid}.Token.${id}`, parent: place, x, y, width: 1, height: 1, elevation: 0, disposition: -1,
      light, flags, actorLink: Boolean(actor), actorId: actor?.id ?? "template",
      toObject: () => structuredClone({light: placed.light}),
      getCenterPoint: (p=placed) => ({x: p.x + 50, y: p.y + 50}),
      getOccupiedGridSpaceOffsets: (p=placed) => [{i: p.y / 100, j: p.x / 100}],
      async update(changes) { apply(placed, changes); }};
    placed.actor = actor ?? creature({id: "template", uuid: `${placed.uuid}.Actor.template`, token: placed}, effects);
    place.tokens.push(placed);
    fire("createToken", placed, {}, "gm");
    return placed;
  }
  /** `placed` taken to `place` as a portal or a cut and paste does: made there, deleted here naming its replacement. */
  async function travel(placed, place, id=placed.id) {
    const there = token(place, id, {actor: placed.actorLink ? placed.actor : null, light: structuredClone(placed.light), flags: structuredClone(placed.flags)});
    if ( !placed.actorLink ) {
      for ( const effect of placed.actor.effects ) await there.actor.createEmbeddedDocuments("ActiveEffect", [{_id: effect.id, name: effect.name, flags: effect.flags, system: effect.system}]);
    }
    await placed.parent.deleteEmbeddedDocuments("Token", [placed.id], {replacements: {[placed.id]: there.uuid}});
    await settled();
    return there;
  }

  assert.equal(registerFoundryV14MultiplayerResolution({game}).ok, true);
  // It warns that there is no CONFIG.queries here.
  failures.length = 0;
  return {game, scene, hero, token, travel, failures};
}

/** An effect given by the creature of `sourceRef`, ending on `endsWhen`, or sustained by its concentration. */
const given = (id, sourceRef, {endsWhen=null, concentration=false, originRef=null}={}) => ({_id: id, name: id, flags: {wildpath: {conditionEffect: {sourceRef, originRef,
  ...(concentration ? {concentration: {sourceRef}} : {}), metadata: endsWhen ? {endsWhen} : {}}}}});
const GRAPPLED = [{when: "incapacitated", of: "source"}, {when: "sourceFar", feet: 5}];
const marker = (id, tokenId, links) => ({_id: id, name: id, flags: {wildpath: {...links, conditionEffect: {concentration: {sourceRef: `token:${tokenId}`}}}}});
/** A lasting area of `source` (a Token), placed at a corner unless `attached` to it. */
const area = (source, {attached=false, concentrationEffect=null, persistence={}, ...flag}={}) => ({attachment: {token: attached ? source.id : null}, shapes: [], levels: [],
  visibility: 2, flags: {wildpath: {area: {schemaVersion: 1, label: "Area", actionDefinitionId: "action:area", topology: "square", fields: [{x: 9, y: 9}],
    shape: attached ? "emanation" : "cube", size: 5, attached, band: {bottom: null, top: null}, sourceTokenId: source.id, sourceActorRef: source.actor.uuid,
    createdAt: null, applied: {}, concentrationEffect, persistence: {oncePerTurn: false, concentration: Boolean(concentrationEffect), duration: null, triggers: [], ...persistence}, ...flag}}}});
const ids = documents => [...documents].map(entry => entry.id).sort();

test("a creature whose Token the GM deletes lets go: its grapple, its spells on others, its areas and its summons end", async t => {
  const {scene, hero, token, failures} = world(t);
  const cave = scene("cave");
  const rogue = hero("rogue", [given("grappled", "token:ogre", {endsWhen: GRAPPLED}), given("cursed", "token:ogre"),
    given("held", "token:cave.mage", {concentration: true}), given("other-grapple", "token:guard", {endsWhen: GRAPPLED})]);
  token(cave, "rogue-token", {actor: rogue});
  const ogre = token(cave, "ogre", {x: 100});
  const mage = token(cave, "mage", {x: 500, effects: [marker("aura", "mage", {}), marker("web", "mage", {}),
    marker("calling", "mage", {summonTokens: {sceneId: "cave", tokenIds: ["wolf"]}})]});
  token(cave, "guard", {x: 200});
  token(cave, "wolf", {x: 600, flags: {wildpath: {summon: {casterUuid: mage.actor.uuid}}}});
  const uuid = id => mage.actor.effects.get(id).uuid;
  const [web, aura] = await cave.createEmbeddedDocuments("Region", [area(mage, {concentrationEffect: uuid("web")}),
    area(mage, {attached: true, concentrationEffect: uuid("aura")}), area(ogre), area(mage, {persistence: {endsWhen: "sourceDies"}}),
    area(mage, {attached: true, persistence: {endsWhen: "sourceIncapacitated"}})]);
  for ( const [id, region] of [["web", web], ["aura", aura]] ) await mage.actor.effects.get(id).update({"flags.wildpath.areaRegion": {sceneId: "cave", regionId: region.id}});

  await cave.deleteEmbeddedDocuments("Token", ["ogre", "mage"]);
  await settled();
  assert.deepEqual(ids(rogue.effects), ["cursed", "other-grapple"], "a curse with no such ending, and another's grapple, stay");
  assert.deepEqual(cave.regions.map(region => region.flags.wildpath.area.sourceTokenId), ["ogre"], "an area that needs nobody stays");
  assert.deepEqual(ids(cave.tokens), ["guard", "rogue-token"], "the summoned wolf left");
  assert.deepEqual(failures, [], "and nothing was deleted twice");
});

test("a copy's deletion leaves the original's spell; another client ends nothing", async t => {
  const {scene, token} = world(t);
  const cave = scene("cave");
  const mage = token(cave, "mage", {effects: [marker("web", "mage", {})]});
  const [web] = await cave.createEmbeddedDocuments("Region", [area(mage, {concentrationEffect: mage.actor.effects.get("web").uuid})]);
  const link = {areaRegion: {sceneId: "cave", regionId: web.id}};
  await mage.actor.effects.get("web").update({"flags.wildpath.areaRegion": link.areaRegion});
  token(cave, "copy", {effects: [marker("web", "mage", link)]});
  await cave.deleteEmbeddedDocuments("Token", ["copy"]);
  await settled();
  assert.deepEqual([ids(cave.regions), ids(mage.actor.effects)], [[web.id], ["web"]]);

  const player = world(t, {gm: "someone-else"});
  const den = player.scene("den");
  const rogue = player.hero("rogue", [given("grappled", "token:ogre", {endsWhen: GRAPPLED})]);
  player.token(den, "rogue-token", {actor: rogue});
  player.token(den, "ogre");
  await den.deleteEmbeddedDocuments("Token", ["ogre"]);
  await settled();
  assert.deepEqual(ids(rogue.effects), ["grappled"]);
});

test("a linked character whose Token is deleted keeps its spells; only its hold there ends, once it has no Token left on that Scene", async t => {
  const {scene, hero, token, failures} = world(t);
  const [cave, hall] = [scene("cave"), scene("hall")];
  const wizard = hero("wizard");
  const ally = hero("ally", [given("bless", "token:wizard-token", {concentration: true, originRef: "Actor.wizard.Item.bless"})]);
  const first = token(cave, "wizard-token", {actor: wizard});
  token(cave, "spare", {actor: wizard});
  token(cave, "ally-token", {actor: ally});
  const goblin = token(cave, "goblin", {effects: [given("grappled", "token:wizard-token", {endsWhen: GRAPPLED}),
    given("frightened", "token:wizard-token", {endsWhen: {when: "incapacitated", of: "source"}})]});
  await wizard.createEmbeddedDocuments("ActiveEffect", [marker("web", "wizard-token", {})]);
  const [web] = await cave.createEmbeddedDocuments("Region", [area(first, {concentrationEffect: wizard.effects.get("web").uuid})]);
  await wizard.effects.get("web").update({"flags.wildpath.areaRegion": {sceneId: "cave", regionId: web.id}});

  await cave.deleteEmbeddedDocuments("Token", ["spare"]);
  await settled();
  assert.deepEqual(ids(goblin.actor.effects), ["frightened", "grappled"], "its other Token still stands there");
  await cave.deleteEmbeddedDocuments("Token", ["wizard-token"]);
  await settled();
  assert.deepEqual([ids(goblin.actor.effects), ids(ally.effects), ids(wizard.effects), ids(cave.regions)], [["frightened"], ["bless"], ["web"], [web.id]]);

  // The party stands on the next Scene already: its old Tokens going ends no hold there.
  await ally.createEmbeddedDocuments("ActiveEffect", [given("dragged", "token:wizard-new", {endsWhen: GRAPPLED})]);
  token(cave, "wizard-old", {actor: wizard});
  token(hall, "wizard-new", {actor: wizard});
  token(hall, "ally-new", {actor: ally});
  await cave.deleteEmbeddedDocuments("Token", ["wizard-old"]);
  await settled();
  assert.deepEqual(ids(ally.effects), ["bless", "dragged"]);
  assert.deepEqual(failures, []);
});

test("a creature taken to another Scene ends nothing it gave", async t => {
  const {scene, hero, token, travel} = world(t);
  const [cave, hall] = [scene("cave"), scene("hall")];
  const rogue = hero("rogue", [given("grappled", "token:ogre", {endsWhen: GRAPPLED}), given("held", "token:ogre", {concentration: true})]);
  token(cave, "rogue-token", {actor: rogue});
  await travel(token(cave, "ogre"), hall);
  assert.deepEqual(ids(rogue.effects), ["grappled", "held"]);
});
