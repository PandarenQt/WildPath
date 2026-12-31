import {test} from "node:test";
import assert from "node:assert/strict";
import {createGmDamage, GM_DAMAGE_QUERY, gmActionDefinition, gmDamageDefinition} from "../module/applications/gm-damage.mjs";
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
  return {tool, runs, asked, game, tokens};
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

test("a spell the GM lets happen to creatures takes no slot of theirs, asks them for none, and they don't concentrate on it", async () => {
  const definition = {schemaVersion: 1, id: "action:hold", label: "Hold", costs: {allOf: [{capability: "action", amount: 1}]}, area: {shape: "radial", size: {value: 20, unit: "ft"}}, targeting: {type: "area"}, metadata: {spellLevel: 2},
    effects: [{id: "held", type: "effect", name: "Held", concentration: true, duration: {value: 60, units: "seconds"}}], configuration: [{id: "spell-slot", type: "resource", required: true,
      cost: {anyOf: [[{capability: "spell-slot.2", amount: 1}], [{capability: "spell-slot.3", amount: 1}]]}, levelByResourceId: {"spell-slot": {2: 2, 3: 3}}}]};
  const made = gmActionDefinition({system: {getActionDefinition: () => ({ok: true, definition})}});
  assert.deepEqual([made.costs, made.area, made.metadata], [{allOf: []}, undefined, {spellLevel: 2, sourceless: true}]);
  assert.deepEqual([made.configuration[0].cost, made.configuration[0].metadata], [{anyOf: [[]]}, {freeCastLevel: 2}]);
  assert.equal(made.effects[0].concentration, false);
  assert.equal(definition.effects[0].concentration, true, "the Item's own is left as it is");
  const {tool, runs, game, tokens} = table();
  tokens.spell = {system: {getActionDefinition: () => ({ok: true, definition})}};
  await tool.deal({actionUuid: "spell", tokenUuids: ["b"]}, game.user);
  await settle();
  assert.deepEqual(runs[0].intent.configuration, {choices: {"spell-slot": {paymentOptionId: "payment-1"}}});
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

test("an Action Item runs on the creatures the GM names, without its costs or area", async () => {
  const {runs, game} = table();
  const definition = {schemaVersion: 1, id: "action:sand", label: "Sand", costs: {allOf: [{resource: "action", amount: 1}]}, area: {shape: "radial"},
    save: {ability: "agility", dc: {value: 12}}};
  const item = {system: {getActionDefinition: () => ({ok: true, definition})}};
  const from = createGmDamage({game, coordinator: {resolveAuthorityAction: async ({resolved, onComplete}) => {
    runs.push(resolved.action.system.definition); onComplete({state: {status: "completed"}}); return {ok: true}; }},
    resolveAction: async options => ({ok: true, ...options}), abilities: [], logger: {warn: () => {}},
    fromUuid: uuid => ({"Item.sand": item, "Item.rope": {system: {}}, b: {id: "b", parent: {id: "scene"}, actor: {uuid: "Actor.b"}}})[uuid] ?? null});
  assert.deepEqual(await from.deal({actionUuid: "Item.sand", tokenUuids: ["b"]}, game.user), {ok: true});
  await settle();
  assert.deepEqual([runs[0].label, runs[0].costs, runs[0].area, runs[0].save.dc, runs[0].metadata.sourceless], ["Sand", {allOf: []}, undefined, {value: 12}, true]);
  assert.deepEqual(await from.deal({actionUuid: "Item.rope", tokenUuids: ["b"]}, game.user), {ok: false});
  assert.deepEqual(await from.deal({actionUuid: "Item.sand", tokenUuids: ["b"]}, {id: "ana", isGM: false}), {ok: false});
});
