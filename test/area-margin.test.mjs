import {test} from "node:test";
import assert from "node:assert/strict";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {createFoundryPersistentAreas} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {v14Dimensions, v14SquareGrid} from "./fixtures/foundry-grids.mjs";

// A lasting area's margin (`persistence.margin`): what is near it, or near one side of a wall or ring.

const heat = {schemaVersion: 1, id: "action:heat", label: "Heat", costs: {allOf: []},
  damage: [{id: "damage-1", expression: {type: "constant", value: 5}, damageType: "fire", provenance: "spell-base"}]};
const near = {triggers: [{on: ["turn.ended"], action: heat}]};
const definition = (margin, area={}, persistence={}, configuration=[]) => ({schemaVersion: 1, id: "action:hedge", label: "Hedge", costs: {allOf: []},
  targeting: {type: "area"}, configuration, area: {shape: "wall", size: {value: 30, unit: "ft"}, ...area, persistence: {margin, ...persistence}}});
const reasons = (...args) => validateActionDefinition(definition(...args)).errors.map(error => error.path);
const at = "area.persistence.margin";

test("a margin is validated: a placed area's, a side only for a wall or a ring, and nothing that ends or moves it alone", () => {
  assert.deepEqual(reasons({distance: 10, side: "caster", persistence: near}), []);
  assert.deepEqual(reasons({distance: 10, persistence: near}, {shape: "cube"}), [], "all round any placed area");
  const ring = {shape: "radial", size: {value: 20, unit: "ft"}};
  assert.deepEqual(reasons({distance: 10, side: "other", persistence: near}, {...ring, width: {value: 5, unit: "ft"}}), []);
  assert.deepEqual(reasons({distance: 10, side: "other", persistence: near}, ring), [`${at}.side`], "a full circle has no inside to stand in");
  for ( const bad of [3, {}, {distance: 0, persistence: near}, {distance: 10}, {distance: 10, side: "left", persistence: near},
    {distance: 10, side: "{{side}}", persistence: near}, {distance: 10, within: 5, persistence: near}] ) {
    assert.deepEqual(reasons(bad), [at], JSON.stringify(bad));
  }
  assert.deepEqual(reasons({distance: 10, persistence: near}, {shape: "emanation"}), [at]);
  assert.deepEqual(reasons({distance: 10, persistence: near}, {}, {hidden: true}), [at], "it would show where a trap lies");
  for ( const own of [{concentration: true}, {duration: {unit: "round", value: 1}}, {margin: {distance: 5, persistence: near}}, {clock: {ends: 2}}] ) {
    assert.deepEqual(reasons({distance: 10, persistence: {...near, ...own}}), [`${at}.persistence`], JSON.stringify(own));
  }
});

test("the caster picks the side as it casts", () => {
  const choice = {id: "side", label: "Side", type: "select-one", required: true, options: [{id: "caster", label: "Yours"}, {id: "other", label: "The other"}],
    effects: [{type: "bindChoice"}]};
  const chosen = definition({distance: 10, side: "{{side}}", persistence: near}, {}, {}, [choice]);
  assert.deepEqual(validateActionDefinition(chosen).errors, []);
  const {configuration} = resolveActionConfiguration({definition: chosen, actorSystem: {}, choices: {side: "other"}});
  assert.equal(configuration.effectiveDefinition.area.persistence.margin.side, "other");
});

/** A square 5-ft grid Scene with a caster at `[row, column]` and its Regions, on the active GM. */
function world([row, column]) {
  const scene = {id: "scene", grid: v14SquareGrid(), dimensions: v14Dimensions(), walls: [], regions: [],
    async createEmbeddedDocuments(type, data) {
      return data.map(entry => {
        const region = {...structuredClone(entry), id: `region-${scene.regions.length}`, parent: scene,
          async update(changes) {
            for ( const [path, value] of Object.entries(changes) ) {
              const keys = path.split(".");
              const last = keys.pop();
              keys.reduce((node, key) => (node[key] ??= {}), this)[last] = value;
            }
          },
          async delete() {
            scene.regions.splice(scene.regions.indexOf(this), 1);
            await areas.onRegionDeleted(this);
          }};
        scene.regions.push(region);
        return region;
      });
    },
    async deleteEmbeddedDocuments(type, ids) {
      for ( const region of scene.regions.filter(entry => ids.includes(entry.id)) ) await region.delete();
    }};
  const caster = {id: "caster", x: column * 100, y: row * 100, width: 1, height: 1, elevation: 0, parent: scene,
    actor: {id: "caster", uuid: "Actor.caster", statuses: new Set(), effects: []},
    getCenterPoint: () => ({x: caster.x + 50, y: caster.y + 50}), getOccupiedGridSpaceOffsets: () => [{i: caster.y / 100, j: caster.x / 100}]};
  scene.tokens = Object.assign([caster], {get: id => (id === "caster") ? caster : undefined});
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combat: null, combats: [], scenes: Object.assign([scene], {get: () => scene})};
  const areas = createFoundryPersistentAreas({game, logger: {warn() {}}, coordinator: {resolveAuthorityAction: async () => ({ok: false})},
    resolveAction: async () => ({ok: false, reason: "not run here"})});
  const cast = (fields, ...args) => areas.create({options: {persistentArea: {sceneId: "scene", sourceTokenId: "caster", definition: definition(...args),
    footprint: {topology: "square", fields: fields.map(([x, y]) => ({x, y}))}}}});
  return {scene, areas, cast};
}
const rows = region => [...new Set(region.flags.wildpath.area.fields.map(({x}) => x))].sort((a, b) => a - b);
const has = (region, x, y) => region.flags.wildpath.area.fields.some(field => (field.x === x) && (field.y === y));
/** A wall along row 5, columns 3 to 8. */
const wall = Array.from({length: 6}, (_, index) => [5, index + 3]);

test("a wall's margin lies on its caster's side, the other, or both; it goes where the wall goes and either's end ends both", async () => {
  for ( const [side, expected] of [["caster", [3, 4, 5]], ["other", [5, 6, 7]], [undefined, [3, 4, 5, 6, 7]]] ) {
    const {scene, areas, cast} = world([1, 5]);
    const made = await cast(wall, {distance: 10, ...(side ? {side} : {}), persistence: near});
    const margin = scene.regions[1];
    assert.equal(scene.regions.length, 2);
    assert.deepEqual(rows(margin), expected, String(side));
    assert.equal(margin.name, "Heat");
    await areas.move({options: {areaMove: {sceneId: "scene", regionId: made.id, fields: wall.map(([x, y]) => ({x: x + 2, y}))}}});
    assert.deepEqual(rows(margin), expected.map(row => row + 2), "moved with its wall");
    assert.equal(scene.regions.length, 2);
    await areas.end(margin);
    assert.deepEqual(scene.regions, []);
  }
});

test("a slanted wall and a ring have two sides too", async () => {
  const slant = world([1, 8]);
  await slant.cast([[2, 2], [3, 3], [4, 4], [5, 5], [6, 6]], {distance: 5, side: "caster", persistence: near});
  assert.ok(has(slant.scene.regions[1], 3, 4) && !has(slant.scene.regions[1], 4, 3));
  // A 3-field radius square ring round (6, 6), its caster outside.
  const ring = Array.from({length: 49}, (_, index) => [3 + Math.floor(index / 7), 3 + (index % 7)]).filter(([x, y]) => Math.max(Math.abs(x - 6), Math.abs(y - 6)) === 3);
  const area = {shape: "radial", size: {value: 20, unit: "ft"}, width: {value: 5, unit: "ft"}};
  const outer = world([0, 0]);
  await outer.cast(ring, {distance: 5, side: "other", persistence: near}, area);
  const inside = outer.scene.regions[1];
  assert.ok(has(inside, 4, 4) && has(inside, 6, 4) && has(inside, 3, 3) && !has(inside, 2, 2) && !has(inside, 2, 6));
  assert.equal(inside.flags.wildpath.area.fields.length, 24 + 16);
});
