import {test} from "node:test";
import assert from "node:assert/strict";
import {allyNearTarget, createFoundryAuras, tokensAround} from "../module/adapters/foundry-v14-auras.mjs";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {invalidateRules} from "../module/helpers/rules-version.mjs";
import {v14HexGrid, v14SquareGrid, withFloors} from "./fixtures/foundry-grids.mjs";

/** Creatures `[id, column, row, {size, auras, disposition}]` on a Scene; `measured` counts how often one is asked where it stands. */
function world(grid, creatures) {
  const scene = {id: "scene", grid, measured: 0};
  scene.tokens = creatures.map(([id, column, row, {size="medium", auras=[], disposition=1}={}]) => {
    const width = {medium: 1, large: 2}[size];
    const token = {id, parent: scene, x: column * 100, y: row * 100, width, height: width, elevation: 0, disposition,
      actor: {uuid: `Actor.${id}`, statuses: new Set(), system: {details: {size}}, getAuras: () => auras, getDependentTokens: () => [token]}};
    if ( grid.isSquare ) token.getOccupiedGridSpaceOffsets = ({x=token.x, y=token.y}={}) => {
      scene.measured++;
      return Array.from({length: width * width}, (_, n) => ({i: (y / 100) + Math.floor(n / width), j: (x / 100) + (n % width)}));
    };
    return token;
  });
  return Object.assign(scene, Object.fromEntries(scene.tokens.map(token => [token.id, token])));
}
const ids = tokens => tokens.map(token => token.id);

test("an aura reaches the spaces around its bearer, to its radius, but not a creature wholly inside its bearer's space", () => {
  const scene = world(v14SquareGrid(), [["ogre", 4, 4, {size: "large"}], ["rider", 5, 5], ["half", 5, 5, {size: "large"}], ["near", 7, 3], ["far", 8, 4],
    ["ghost", 6, 4]]);
  scene.ghost.actor.statuses.add("dead");
  assert.deepEqual(ids(tokensAround(scene.ogre, {radius: 10})), ["half", "near"]);
  assert.deepEqual(ids(tokensAround(scene.ogre, {radius: 14})), ["half", "near"], "a part of a space is not reached");
  assert.deepEqual(ids(tokensAround(scene.ogre, {radius: 15})), ["half", "near", "far"]);
  assert.deepEqual(tokensAround(scene.ogre, {radius: 0}), []);
  const hexes = world(v14HexGrid(FOUNDRY_GRID_TYPES.HEXODDR), [["ogre", 4, 4], ["near", 5, 2], ["far", 6, 2]]);
  assert.deepEqual(ids(tokensAround(hexes.ogre, {radius: 10})), ["near"], "on hexes");
});

test("who stands where is worked out once for every creature's auras and every attack, until a rule moves", () => {
  const aura = {id: "protection", radius: 10, affects: "allies", ruleElements: [{type: "FlatModifier"}]};
  const scene = world(v14SquareGrid(), [["paladin", 0, 0, {auras: [aura]}], ["bard", 2, 0, {auras: [{...aura, id: "song"}]}], ["rogue", 9, 0],
    ["orc", 10, 0, {disposition: -1}]]);
  const {ownersFor} = createFoundryAuras();
  const held = () => scene.tokens.map(token => ownersFor(token.actor).map(owner => owner.source.aura));
  const twice = () => { scene.measured = 0; const first = [held(), allyNearTarget(scene.paladin, scene.orc)]; const {measured} = scene;
    assert.deepEqual([held(), allyNearTarget(scene.paladin, scene.orc)], first); return [...first, scene.measured - measured]; };
  invalidateRules();
  // The attack's target is measured each time (a dragged one's preview moves without a rule moving), every other creature once.
  const once = twice();
  assert.deepEqual(once.slice(0, 2), [[["protection", "song"], ["protection", "song"], [], []], true]);
  scene.rogue.x = 300;
  invalidateRules();
  assert.deepEqual(twice().slice(0, 2), [[["protection", "song"], ["protection", "song"], ["song"], []], false], "the rogue moved");
  scene.measured = 0;
  allyNearTarget(scene.paladin, scene.orc);
  assert.equal(scene.measured, once[2], "only the target is measured again");
});

test("a floor between an aura's bearer and a creature stops it (Q168); a hole over them, or one height, does not", () => {
  const aura = {id: "protection", radius: 15, affects: "allies", ruleElements: [{type: "FlatModifier"}]};
  const reached = (floors, elevation=10) => {
    const scene = withFloors(world(v14SquareGrid(), [["paladin", 4, 4, {auras: [aura]}], ["upstairs", 5, 4]]), floors);
    Object.assign(scene.paladin, {level: "ground"});
    Object.assign(scene.upstairs, {level: "upper", elevation});
    invalidateRules();
    const held = createFoundryAuras().ownersFor(scene.upstairs.actor).length > 0;
    assert.equal(tokensAround(scene.paladin, {radius: 15}).length > 0, held);
    return held;
  };
  assert.deepEqual([reached([]), reached([{elevation: 10}]), reached([{elevation: 10, hole: () => true}]), reached([{elevation: 10}], 0)],
    [true, false, true, true]);
});

test("a creature with Tokens on two Scenes bears and feels auras only on the one it is on: its fight's, else the active one", t => {
  const {game} = globalThis;
  t.after(() => { globalThis.game = game; });
  const aura = {id: "protection", radius: 10, affects: "allies", ruleElements: [{type: "FlatModifier"}]};
  const scenes = ["cave", "town"].map(id => Object.assign(world(v14SquareGrid(), [["paladin", 0, 0, {auras: [aura]}], [`${id}-ally`, 1, 0], ["bard", (id === "cave") ? 1 : 9, 0]]), {id}));
  const [cave, town] = scenes;
  // The paladin and the bard are one linked Actor each; every other creature is on one Scene.
  for ( const id of ["paladin", "bard"] ) {
    town[id].actor = cave[id].actor;
    cave[id].actor.getDependentTokens = () => [cave[id], town[id]];
  }
  const {ownersFor} = createFoundryAuras();
  const reached = () => { invalidateRules(); return [cave["cave-ally"], town["town-ally"], cave.bard, cave.paladin].map(({actor}) => ownersFor(actor).length); };
  globalThis.game = {combats: []};
  town.active = true;
  assert.deepEqual(reached(), [0, 1, 0, 1], "both are in town, the bard far off, though their Tokens in the cave stand together");
  globalThis.game = {combats: [{started: true, combatants: ["paladin", "bard"].map(tokenId => ({tokenId, sceneId: "cave"}))}]};
  assert.deepEqual(reached(), [1, 0, 1, 1], "they fight in the cave, whichever Scene is active");
});
