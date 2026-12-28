import {test} from "node:test";
import assert from "node:assert/strict";
import {allyNearTarget, createFoundryAuras, enemiesWithin, tokenDistance, tokensAround} from "../module/adapters/foundry-v14-auras.mjs";
import {coverBetween} from "../module/adapters/foundry-v14-cover.mjs";
import {enemyNear} from "../module/adapters/foundry-v14-senses.mjs";
import {redirectTokens, relationsToSource} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {createFoundryV14TacticalGridAdapter, FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";

/** Creatures on a gridless Scene of 100 pixels to 5 feet, placed anywhere: `[id, x, y, {width, elevation, disposition, auras}]`. */
function world(creatures, grid={}) {
  const scene = {id: "scene", regions: [], walls: [], tokenVision: false, dimensions: {distance: 5, size: 100, units: "ft"},
    grid: {type: FOUNDRY_GRID_TYPES.GRIDLESS, isGridless: true, isSquare: false, isHexagonal: false, distance: 5, size: 100, units: "ft",
      getVertices: () => [], ...grid}};
  scene.tokens = creatures.map(([id, x, y, {width=1, elevation=0, disposition=1, auras=[]}={}]) => ({id, uuid: `Scene.scene.Token.${id}`, name: id,
    documentName: "Token", parent: scene, disposition, x, y, width, height: width, depth: width, elevation, getOccupiedGridSpaceOffsets: () => [],
    actor: {id, uuid: `Actor.${id}`, items: [], effects: [], statuses: new Set(), system: {details: {size: "medium"}}, getAuras: () => auras}}));
  scene.tokens.get = id => scene.tokens.find(token => token.id === id) ?? null;
  return Object.assign(scene, Object.fromEntries(scene.tokens.map(token => [token.id, token])));
}
const ids = tokens => tokens.map(token => token.id);

test("without a grid two creatures are as far apart as their nearest edges, height included", () => {
  const scene = world([["hero", 0, 0], ["touching", 100, 0], ["near", 0, 200], ["far", 210, 0], ["corner", 160, 180], ["giant", 130, 0, {width: 3}],
    ["bird", 0, 0, {elevation: 15}]]);
  const feet = id => tokenDistance(scene.hero, scene[id]);
  assert.deepEqual(["touching", "near", "far", "corner", "giant", "bird"].map(feet), [0, 5, 5.5, 5, 1.5, 10], "rounded to a tenth of a foot");
  assert.equal(tokenDistance(world([["a", 0, 0], ["b", 300, 0]], {distance: 0}).a, scene.hero), null, "nothing to measure by");
  // The space has no fields, and what needs fields is still told so.
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  assert.deepEqual(adapter.tokenToSpace(scene.hero).footprint.fields, []);
  assert.equal(adapter.tokenToFootprint(scene.hero).code, "GRIDLESS_UNSUPPORTED");
});

test("without a grid what stands within 5 feet counts for Pack Tactics, auras, close combat and reactions", () => {
  const aura = {id: "ward", radius: 10, affects: "allies", ruleElements: [{type: "Modifier"}]};
  const scene = world([["orc", 0, 0, {disposition: -1}], ["fighter", 180, 0], ["cleric", 320, 0, {auras: [aura]}], ["archer", 900, 0]]);
  assert.deepEqual([allyNearTarget(scene.cleric, scene.orc), allyNearTarget(scene.fighter, scene.orc)], [true, false]);
  assert.deepEqual([5, 15].map(radius => ids(tokensAround(scene.orc, {radius}))), [["fighter"], ["fighter", "cleric"]]);
  assert.deepEqual([enemiesWithin(scene.orc)[5], enemiesWithin(scene.orc)[15]], [1, 2]);
  assert.deepEqual(["fighter", "archer"].map(id => createFoundryAuras().ownersFor({...scene[id].actor, isToken: true, token: scene[id]}).length), [1, 0]);
  assert.deepEqual(["fighter", "archer"].map(id => enemyNear(scene[id])), [true, false], "a ranged attack beside an enemy");
  assert.deepEqual(ids(redirectTokens(scene, {around: "orc", range: 5})), ["fighter"]);
  assert.equal(relationsToSource(scene, {source: {tokenId: "fighter"}}).orc.distance, 4);
});

test("without a grid a wall between two creatures gives cover, and so does a creature", () => {
  const scene = world([["archer", 0, 0], ["orc", 500, 0]]);
  const cover = collides => coverBetween({source: scene.archer, target: scene.orc, collides});
  assert.deepEqual([cover(() => false), cover(() => true)], ["none", "total"]);
  const crowded = world([["archer", 0, 0], ["ogre", 200, 0, {width: 2}], ["orc", 500, 0]]);
  assert.equal(coverBetween({source: crowded.archer, target: crowded.orc, collides: () => false}), "half");
});
