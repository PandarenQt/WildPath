import {test} from "node:test";
import assert from "node:assert/strict";
import {createGmDamage, GM_DAMAGE_QUERY, gmDamageDefinition} from "../module/applications/gm-damage.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

const save = {ability: "agility", dc: 15, half: true};

test("the GM's damage is a valid Action: plain, with a save for half or none, healing, temporary Hit Points", () => {
  const made = (damage) => validateActionDefinition(gmDamageDefinition(damage, "Deal")).definition;
  assert.deepEqual([made({amount: 12, kind: "fire"}).damage[0].expression, made({amount: 12, kind: "fire"}).damage[0].damageType],
    [{type: "constant", value: 12}, "fire"]);
  for ( const half of [true, false] ) {
    const definition = made({amount: 12, kind: "cold", save: {...save, half}});
    assert.deepEqual(definition.save.dc, {value: 15});
    assert.deepEqual(definition.damage[0].saveOutcomePolicy, {failure: "full", success: half ? "half" : "none"});
  }
  for ( const kind of ["healing", "temporary"] ) {
    const definition = made({amount: 5, kind, save});
    assert.deepEqual([definition.healing[0].healingType, definition.save ?? null, definition.damage?.length ?? 0], [kind, null, 0]);
  }
});

test("damage that says nothing usable makes no Action", () => {
  for ( const bad of [{amount: 0, kind: "fire"}, {amount: -3, kind: "fire"}, {amount: 2.5, kind: "fire"}, {amount: NaN, kind: "fire"},
    {amount: 4, kind: "gravity"}, {amount: 4, kind: "fire", save: {...save, dc: NaN}}, {amount: 4, kind: "fire", save: {...save, ability: ""}}] ) {
    assert.equal(gmDamageDefinition(bad, "Deal"), null, JSON.stringify(bad));
  }
});

function table(userId="gm") {
  const runs = [];
  const asked = [];
  const scene = {id: "scene"};
  const tokens = {a: {id: "a", parent: scene, actor: {uuid: "Actor.a"}}, a2: {id: "a2", parent: scene, actor: {uuid: "Actor.a"}},
    b: {id: "b", parent: scene, actor: {uuid: "Actor.b"}}};
  const game = {user: {id: userId, isGM: true}, users: {activeGM: {id: "gm", query: async (...args) => { asked.push(args); return {ok: true}; }}}};
  const coordinator = {resolveAuthorityAction: async ({resolutionId, resolved, onComplete}) => {
    runs.push({resolutionId, intent: resolved.intent, noCover: resolved.noCover});
    onComplete({state: {status: "completed"}});
    return {ok: true, state: {status: "completed"}};
  }};
  const tool = createGmDamage({game, coordinator, resolveAction: async options => ({ok: true, ...options}), fromUuid: uuid => tokens[uuid] ?? null,
    abilities: ["agility"], logger: {warn: () => {}}});
  return {tool, runs, asked, game};
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const fire = {amount: 9, kind: "fire"};

test("each creature takes it once, as its own source, under an id never used before", async () => {
  const {tool, runs, game} = table();
  assert.deepEqual(await tool.deal({damage: fire, tokenUuids: ["a", "a2", "b", "gone"]}, game.user), {ok: true});
  await tool.deal({damage: fire, tokenUuids: ["b"]}, game.user);
  await settle();
  assert.deepEqual(runs.map(run => run.intent.actorRef), ["Actor.a", "Actor.b", "Actor.b"]);
  assert.ok(runs.every(run => run.noCover && (run.intent.targetRefs[0].actorRef === run.intent.actorRef)));
  assert.equal(new Set(runs.map(run => run.resolutionId)).size, 3);
  assert.equal(gmDamageDefinition(fire, "x").metadata.sourceless, true, "the creature's own rules on damage it deals do not count");
});

test("a player deals nothing, by the tool or by a query; nor does an unknown ability or no creature", async () => {
  const {tool, runs, asked, game} = table();
  assert.deepEqual(await tool.handleQuery({damage: fire, tokenUuids: ["a"]}, {user: {id: "p", isGM: false}}), {ok: false});
  assert.deepEqual(await tool.handleQuery({damage: fire, tokenUuids: ["a"]}), {ok: false});
  assert.deepEqual(await tool.deal({damage: {...fire, save: {...save, ability: "luck"}}, tokenUuids: ["a"]}, game.user), {ok: false});
  assert.deepEqual(await tool.deal({damage: fire, tokenUuids: ["gone"]}, game.user), {ok: false});
  await settle();
  assert.deepEqual([runs, asked], [[], []]);
});

test("another GM's client asks the active GM", async () => {
  const {tool, runs, asked, game} = table("gm2");
  assert.deepEqual(await tool.deal({damage: fire, tokenUuids: ["a"]}, game.user), {ok: true});
  assert.deepEqual([runs.length, asked[0][0], asked[0][1].tokenUuids], [0, GM_DAMAGE_QUERY, ["a"]]);
});
