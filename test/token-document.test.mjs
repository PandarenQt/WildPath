import test from "node:test";
import assert from "node:assert/strict";
import WildPathTokenDocument from "../module/documents/token.mjs";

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
