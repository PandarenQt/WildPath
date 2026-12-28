import {test} from "node:test";
import assert from "node:assert/strict";
import {askAndPlace, placedObjectData} from "../module/applications/place-object.mjs";
import {OBJECT_RULE} from "../module/helpers/rule-elements.mjs";

const stats = data => [data.system.defenses.ac.value, data.system.resources.health.value, data.prototypeToken.width];

test("an object's material sets its AC and its size its Hit Points; typed ones win", () => {
  const door = placedObjectData({name: "Door"});
  assert.deepEqual(stats(door), [15, 18, 1]);
  assert.deepEqual(stats(placedObjectData({name: "Vial", material: "crystal", size: "tiny", resilient: false, ac: null, hp: ""})), [13, 2, 0.5]);
  assert.deepEqual(stats(placedObjectData({name: "Gate", material: "iron", size: "large", ac: 20, hp: 60})), [20, 60, 2]);
  assert.deepEqual([door.system.details.type, door.prototypeToken.actorLink, door.prototypeToken.flags.wildpath.leavesAtDeath], ["object", false, true]);
  const [rule, immunity] = door.items[0].system.ruleElements;
  assert.deepEqual([rule, immunity.data.damageTypes], [structuredClone(OBJECT_RULE), ["poison", "psychic"]]);
});

test("the tool puts the object in the middle of the view, and nothing when closed", async t => {
  const saved = globalThis.foundry;
  t.after(() => { globalThis.foundry = saved; });
  let answer = null;
  globalThis.foundry = {applications: {api: {DialogV2: {input: async () => answer}}}};
  const made = [];
  const actors = [];
  const folders = [{id: "scenes", type: "Scene", name: "WILDPATH.OBJECT.Folder"}];
  const game = {folders};
  const Folder = {create: async data => { const folder = {id: `folder${folders.length}`, ...data}; folders.push(folder); return folder; }};
  const Actor = {create: async data => actors.push(data) && ({getTokenDocument: async place => ({toObject: () => ({name: data.name, ...place})})})};
  const canvas = {scene: {createEmbeddedDocuments: async (type, data) => made.push([type, ...data])}, stage: {pivot: {x: 260, y: 140}},
    level: {id: "upper", elevation: {base: 10}}, grid: {getTopLeftPoint: ({x, y}) => ({x: x - (x % 100), y: y - (y % 100)})}};
  await askAndPlace({canvas, Actor, Folder, game});
  assert.deepEqual([made, folders.length], [[], 1]);
  answer = {name: " Oak chest ", material: "wood", size: "small", resilient: true, ac: null, hp: null};
  await askAndPlace({canvas, Actor, Folder, game});
  assert.deepEqual(made, [["Token", {name: "Oak chest", x: 200, y: 100, level: "upper", elevation: 10}]]);
  assert.equal(actors[0].prototypeToken.appendNumber, false, "not \"Oak chest (1)\"");
  canvas.scene.tokens = [{name: "Oak chest"}, {name: "Oak chest (2)"}];
  await askAndPlace({canvas, Actor, Folder, game});
  assert.equal(made.at(-1)[1].name, "Oak chest (3)");
  actors.pop();
  await askAndPlace({canvas, Actor, Folder, game});
  assert.deepEqual([actors.map(({folder}) => folder), folders.slice(1)], [["folder1", "folder1"],
    [{id: "folder1", name: "WILDPATH.OBJECT.Folder", type: "Actor", flags: {wildpath: {objects: true}}}]],
  "one Actors folder, made by the first object, holds them all");
  folders[1].name = "Doors";
  await askAndPlace({canvas, Actor, Folder, game});
  assert.deepEqual([actors.at(-1).folder, folders.length], ["folder1", 2], "renamed, or in another language, it is still found");
  // One made before folders were flagged is found by its name, and from then on by its flag.
  const old = {id: "old", type: "Actor", name: "WILDPATH.OBJECT.Folder", update: async data => Object.assign(old, data)};
  folders.splice(0, 2, old);
  await askAndPlace({canvas, Actor, Folder, game});
  old.name = "Doors";
  await askAndPlace({canvas, Actor, Folder, game});
  assert.deepEqual([actors.slice(-2).map(({folder}) => folder), folders], [["old", "old"], [old]]);
});
