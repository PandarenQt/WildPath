import test from "node:test";
import assert from "node:assert/strict";
import {reportReached} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

/* `action.received`: an Action that reached a creature, told once per creature after it completed. */

const target = id => ({actorId: id, tokenId: `token-${id}`});
const ward = {type: "Trigger", id: "ward", data: {event: "action.received", action: {id: "action:ward"}}};

function setting(ids, dead=[]) {
  const scene = {id: "s", tokens: new Map()};
  for ( const id of ids ) {
    const actor = {id, uuid: `Actor.${id}`, effects: [], statuses: new Set(dead.includes(id) ? ["dead"] : []), getActiveTokens: () => [],
      items: (id === "deaf") ? [] : [{id: "ward", type: "feature", system: {active: true, ruleElements: [ward]}}]};
    scene.tokens.set(`token-${id}`, {id: `token-${id}`, uuid: `Scene.s.Token.token-${id}`, actor, parent: scene});
  }
  return scene;
}

async function report(scene, {definition, targets, results={}, configuration, ...event}) {
  const seen = [];
  await reportReached({resolutionId: "r:1", options: {actor: scene.tokens.get("token-user").actor}, initiatorUserId: "ana",
    state: {id: "r:1", actionDefinition: definition, configuration, targets: targets.map(target), results, input: {},
      source: {...target("user"), tokenRef: "Scene.s.Token.token-user"}}, ...event},
  {automation: {dispatch: (type, raised) => { seen.push({type, ...raised}); return []; }},
    fromUuid: async uuid => [...scene.tokens.values()].find(token => token.uuid === uuid) ?? null});
  return seen;
}

test("each living creature an Action reached is told once, hit or missed, by whom and with what", async () => {
  const scene = setting(["user", "a", "b", "deaf", "gone"], ["gone"]);
  const ray = (id, instance) => ({target: target(id), outcome: "hit", targetContext: {instance}});
  const seen = await report(scene, {definition: {id: "action:rays", tags: ["spell"], attack: {type: "ranged", statistic: "spell"}},
    targets: ["a", "a", "b", "deaf", "gone"], results: {attackResolution: {hits: [ray("a", 0), ray("a", 1)], misses: [ray("b", 2)], results: []}}});
  assert.deepEqual(seen.map(({type, actor}) => [type, actor.id]), [["action.received", "a"], ["action.received", "b"]]);
  assert.deepEqual(seen.map(({data}) => [data.self, data.hitsOnTarget, data.missesOnTarget]), [[false, 2, 0], [false, 0, 1]]);
  assert.deepEqual([seen[0].targets, seen[0].initiatorUserId, seen[0].token.id], [[target("user")], null, "token-a"]);
  for ( const tag of ["spell", "cast", "ranged", "attack"] ) assert.ok(seen[1].tags.includes(tag), tag);
  assert.deepEqual(seen.map(({tags}) => tags.includes("hit")), [true, false], "`hit` only where it hit that creature");
});

test("its own Action tells its creature so; one left out, declined or run by a Trigger tells nobody", async () => {
  const scene = setting(["user", "a", "b"]);
  const mend = {definition: {id: "action:mend", tags: ["spell"]}, targets: ["user", "a"]};
  assert.deepEqual((await report(scene, mend)).map(({data, initiatorUserId}) => [data.self, initiatorUserId, "hitsOnTarget" in data]), [[true, "ana", false], [false, null, false]]);
  const skipped = {saveResolution: {results: [{target: target("a"), ok: true, code: "TARGET_SKIPPED"}, {target: target("b"), ok: true, code: "SAVE_SUCCESS"}]}};
  assert.deepEqual((await report(scene, {...mend, targets: ["a", "b"], results: skipped})).map(({actor}) => actor.id), ["b"]);
  assert.equal((await report(scene, {...mend, used: false})).length, 0);
  assert.equal((await report(scene, {...mend, used: false, ownUse: true})).length, 2);
  assert.equal((await report(scene, {...mend, configuration: {trace: [{status: "decline", data: {declined: true}}]}})).length, 0);
});
