import test from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to import the real Actor class.
globalThis.Actor = class {};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");

/** What an Actor being created changes in its own source, with the inherited _preCreate answering `inherited`. */
async function preCreate(type, data={}, inherited=undefined) {
  const base = Object.getPrototypeOf(WildPathActor.prototype);
  const previous = base._preCreate;
  base._preCreate = async () => inherited;
  const updates = [];
  const actor = Object.create(WildPathActor.prototype, {type: {value: type}, _source: {value: {type, system: {}}},
    updateSource: {value: changes => updates.push(changes)}});
  try {
    await actor._preCreate(data, {}, {id: "gm"});
    return updates;
  } finally {
    if ( previous === undefined ) delete base._preCreate;
    else base._preCreate = previous;
  }
}

test("a new character's Tokens share its sheet; creation data that says either way, and any other creature, is left alone", async () => {
  const linked = [{prototypeToken: {actorLink: true}}];
  assert.deepEqual(await preCreate("character"), linked);
  assert.deepEqual(await preCreate("character", {prototypeToken: {name: "Ash"}}), linked);
  assert.deepEqual(await preCreate("character", {prototypeToken: {actorLink: false}}), [], "a duplicate or import kept unlinked");
  assert.deepEqual(await preCreate("npc"), [], "each Token of an NPC is a creature of its own");
  assert.deepEqual(await preCreate("vehicle"), []);
  assert.deepEqual(await preCreate("character", {}, false), [], "a creation the inherited workflow refuses");
});
