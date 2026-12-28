import {test} from "node:test";
import assert from "node:assert/strict";
import {warnSceneUnits} from "../module/adapters/foundry-v14-scene-units.mjs";

test("the GM is told once per Scene that its grid isn't in feet; a Scene in feet or without a grid says nothing", t => {
  const before = {game: globalThis.game, ui: globalThis.ui};
  t.after(() => Object.assign(globalThis, before));
  t.mock.method(console, "warn", () => {});
  const warnings = [];
  const view = (isGM, scene) => {
    globalThis.game = {user: {isGM}, i18n: {format: (key, {units}) => `${key} ${units}`}};
    globalThis.ui = {notifications: {warn: text => warnings.push(text)}};
    warnSceneUnits(scene);
  };
  const metres = {uuid: "Scene.metres", grid: {units: "m", isGridless: false}};
  view(false, metres);
  assert.deepEqual(warnings, [], "a player is not told");
  view(true, metres);
  view(true, metres);
  assert.deepEqual(warnings, ["WILDPATH.NOTICE.SceneUnits m"]);
  view(true, {uuid: "Scene.cellar", grid: {units: "m", isGridless: false}});
  assert.equal(warnings.length, 2, "another Scene is told of too");
  for ( const units of ["ft", "Feet", "ft.", ""] ) view(true, {uuid: `Scene.${units}`, grid: {units, isGridless: false}});
  view(true, {uuid: "Scene.world", grid: {units: "mi", isGridless: true}});
  view(true, null);
  assert.equal(warnings.length, 2);
  view(true, {uuid: "Scene.field", grid: {units: "m", isGridless: true}});
  assert.equal(warnings.length, 3, "a battle map without a grid, in metres");
});
