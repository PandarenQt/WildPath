import test from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to import the real Actor class.
globalThis.Actor = class {};
globalThis.CONST = {TOKEN_DISPOSITIONS: {HOSTILE: -1, NEUTRAL: 0, FRIENDLY: 1}};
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

test("a new character's Tokens share its sheet, are friendly and see; creation data that says either way, and any other creature, is left alone", async () => {
  const linked = {actorLink: true, disposition: 1, sight: {enabled: true}};
  const {actorLink, disposition, sight} = linked;
  const given = async prototypeToken => (await preCreate("character", {prototypeToken}))[0].prototypeToken;
  assert.deepEqual(await preCreate("character"), [{prototypeToken: linked}]);
  assert.deepEqual(await given({name: "Ash"}), linked);
  assert.deepEqual(await given({actorLink: false}), {disposition, sight}, "a duplicate or import kept unlinked");
  assert.deepEqual(await given({disposition: -1}), {actorLink, sight}, "a villain kept hostile");
  assert.deepEqual(await given({sight: {enabled: false}}), {actorLink, disposition}, "one kept blind");
  assert.deepEqual(await given({sight: {range: 60}}), linked);
  assert.deepEqual(await given({actorLink: false, disposition: 0, sight: {enabled: true}}), {}, "a whole copy is unchanged");
  assert.deepEqual(await preCreate("npc"), [], "each Token of an NPC is a creature of its own");
  assert.deepEqual(await preCreate("vehicle"), []);
  assert.deepEqual(await preCreate("character", {}, false), [], "a creation the inherited workflow refuses");
});
