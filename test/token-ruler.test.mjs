import {test} from "node:test";
import assert from "node:assert/strict";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {createFoundryReactionProvider} from "../module/adapters/foundry-v14-reaction-provider.mjs";

// Only the globals needed to import the real Actor class; no Foundry schema emulation.
globalThis.Actor = class {};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
const {movementWarnings, registerTokenRuler} = await import("../module/applications/token-ruler.mjs");
const {invalidateRules} = await import("../module/documents/actor.mjs");

test("the ruler warns of an Opportunity Attack, but not from a creature that can't perceive the mover", t => {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const placed = (id, disposition, x) => ({id, name: id, disposition, x, y: 0, width: 1, height: 1, elevation: 0,
    toObject() { return {x: this.x, y: this.y, width: 1, height: 1, elevation: 0}; },
    actor: {id, uuid: `Actor.${id}`, items: [], statuses: new Set(), system: {senses: {}, resources: {reaction: {value: 1, max: 1}}}}});
  const [rogue, ogre] = [placed("rogue", 1, 100), placed("ogre", -1, 0)];
  const scene = {tokenVision: false, grid: {type: FOUNDRY_GRID_TYPES.SQUARE, size: 100, distance: 5}, dimensions: {size: 100, distance: 5},
    regions: [], tokens: [rogue, ogre]};
  for ( const entry of scene.tokens ) entry.parent = scene;
  globalThis.game = {user: {isGM: true}, i18n: {format: (_key, {name}) => name, localize: key => key},
    wildpath: {reactionServices: createFoundryReactionProvider({resolve: () => null})}};
  const warned = () => { invalidateRules();
    return movementWarnings({document: rogue}, [100, 200, 300].map(x => ({x, y: 0, width: 1, height: 1, elevation: 0}))); };
  assert.deepEqual(warned(), ["ogre"]);
  rogue.actor.statuses.add("invisible");
  assert.deepEqual(warned(), [], "an Invisible rogue");
  ogre.actor.system.senses = {blindsight: 30};
  assert.deepEqual(warned(), ["ogre"], "Blindsight finds it");
});

test("the ruler's own cost of a move is the authority's: a mode's extra feet, a Prone creature's crawl, beside the terrain's", () => {
  const actions = {walk: {}, jump: {}, crawl: {}, swim: {}, climb: {}, fly: {}};
  globalThis.foundry.canvas = {placeables: {tokens: {TokenRuler: class {}}}};
  globalThis.CONFIG = {Token: {movement: {actions}}};
  registerTokenRuler();
  const paid = (mode, terrainCost, statuses, speeds={walk: 30}) =>
    actions[mode].getCostFunction({actor: {statuses: new Set(statuses), system: {speeds}}})(terrainCost, {}, {}, 5);
  const cost = (mode, ...statuses) => paid(mode, 5, statuses);
  assert.deepEqual([cost("walk"), cost("walk", "prone"), cost("jump", "prone"), actions.fly.getCostFunction], [5, 10, 10, undefined]);
  assert.deepEqual([paid("walk", 10, []), paid("walk", 10, ["prone"]), paid("crawl", 10, [])], [10, 15, 15], "in Difficult Terrain");
  assert.deepEqual([cost("climb"), paid("climb", 5, [], {walk: 30, climb: 30}), paid("swim", 5, ["prone"], {walk: 30, swim: 30})], [10, 5, 10]);
});
