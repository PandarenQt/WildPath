import {test} from "node:test";
import assert from "node:assert/strict";
import {grantRests} from "../module/applications/party-rest.mjs";
import {endOwedLevels, owedLevels, owedSettled} from "../module/helpers/owed-levels.mjs";
import {normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {WILDPATH} from "../module/config.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";

// Only the globals needed to import the real Actor class.
globalThis.Actor = class {};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {escapeHTML: String}};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const effect = (id, data) => ({id, flags: {}, system: {}, ...data});
/** Exhausted (2, one owed to the curse), a drain and a sickness both lasting some rests, 0 of 2 Actions, 1 of 3 of each pool. */
function drained() {
  const levels = [], updates = [], deleted = [];
  const effects = [
    effect("curse", {type: "effect", flags: {wildpath: {conditionEffect: {conditionId: "dust-curse"}}}}),
    effect("exhausted", {type: "condition", system: {type: "exhaustion", level: 2}, flags: {wildpath: {owedLevels: [{to: "dust-curse", levels: 1}]}}}),
    effect("drain", {type: "effect", system: {ruleElements: [{type: "Modifier", data: {domains: ["resources.health.max"], value: -5}}]}, flags: {wildpath: {restsLeft: 1}}}),
    effect("sickness", {type: "effect", flags: {wildpath: {restsLeft: 1}}})
  ];
  for ( const each of effects ) each.delete = async () => { deleted.push(each.id); effects.splice(effects.indexOf(each), 1); };
  const actor = Object.assign(new WildPathActor(), {id: "ana", uuid: "Actor.ana", name: "Ana", items: [], isOwner: true, statuses: new Set(["exhaustion"]), effects,
    system: {resources: {health: {value: 3, max: 20, temp: 4, recovery: "none"}, action: {value: 0, max: 1, recovery: "turn"}},
      pools: [{id: "focus", value: 1, max: 3, recovery: "shortRest"}, {id: "horn", value: 0, max: 1, recovery: "longRest"}]}});
  actor.forbidsActivity = () => false;
  actor.getGrantedResources = () => [];
  actor.hiddenPoolNames = () => new Map();
  actor.updatePools = async (values, more) => { updates.push({...more, ...values}); };
  actor.toggleCondition = async (type, {levels: by}) => { levels.push([type, by]); };
  return {actor, effects, levels, updates, deleted};
}
const world = {user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}}, settings: {get: () => "2024"}, i18n: {localize: String, format: key => key}};

test("an Action's Long Rest gives back what recovers, and is no rest taken", async t => {
  setGlobals(t, {game: {...world, wildpath: {automation: {report: () => assert.fail("no Trigger on a rest")}, dying: {restHours: () => assert.fail("no hours")}}}});
  const {actor, levels, updates, deleted} = drained();
  assert.equal(await actor.rest("longRest", {granted: ["horn"]}), true);
  assert.deepEqual(updates, [{"system.resources.health.value": 20, focus: 3}], "not the turn's Action, the pool that paid, nor Temporary Hit Points");
  assert.deepEqual([levels, deleted], [[], ["drain"]], "Exhaustion stays; only the lowered maximum returns");
  actor.forbidsActivity = () => true;
  assert.equal(await actor.rest("longRest", {granted: []}), false, "one a rule bars from resting gets nothing");
});

test("a Long Rest leaves the Exhaustion an effect owes", async t => {
  setGlobals(t, {game: world});
  const {actor, effects, levels} = drained();
  await actor.rest("longRest");
  assert.deepEqual(levels, [["exhaustion", -1]], "one level was its own");
  effects.find(each => each.id === "exhausted").system.level = 1;
  await actor.rest("longRest");
  assert.equal(levels.length, 1, "the last is the curse's");
  effects.splice(effects.findIndex(each => each.id === "curse"), 1);
  await actor.rest("longRest");
  assert.equal(levels.length, 2, "nothing owes it once the curse is gone");
});

test("owed levels go when the effect that owes them ends, on the active GM, and not when it was only moved", async () => {
  const given = [];
  const exhausted = {id: "x", type: "condition", system: {type: "exhaustion", level: 3}, flags: {wildpath: {owedLevels: [{to: "dust-curse", levels: 2}]}},
    async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; }};
  const curse = {id: "c", type: "effect", flags: {wildpath: {conditionEffect: {conditionId: "dust-curse"}}}};
  const actor = curse.parent = {effects: [exhausted], toggleCondition: async (type, {levels}) => given.push([type, levels])};
  assert.equal(owedLevels(exhausted, [curse]), 2);
  await endOwedLevels(curse, {wildpath: {ended: false}}, {game: world});
  await endOwedLevels(curse, {}, {game: {...world, user: {id: "ana"}}});
  actor.effects.push({...curse, id: "c2"});
  await endOwedLevels(curse, {}, {game: world});
  assert.deepEqual(given, [], "moved, another client, another of its kind still there");
  actor.effects.pop();
  void endOwedLevels(curse, {}, {game: world});
  await owedSettled();
  assert.deepEqual([given, exhausted.flags.wildpath.owedLevels], [[["exhaustion", -2]], []]);
});

test("whom an Action rests: those that failed its save, each less the pools it paid with, once on the active GM", async t => {
  const said = [], rested = [];
  setGlobals(t, {game: world, ChatMessage: {create: async data => said.push(data), getWhisperRecipients: () => [], getSpeaker: ({actor}) => ({alias: actor.name})}, foundry: {utils: {escapeHTML: String}}});
  const actors = Object.fromEntries(["Actor.ana", "Actor.bo"].map(uuid => [uuid, {uuid, name: uuid, hasPlayerOwner: true, restBenefits: () => true,
    rest: async (kind, {granted}) => { rested.push([uuid, kind, granted]); return true; }}]));
  const state = {actionDefinition: {rest: "shortRest"}, source: {actorRef: "Actor.ana"}, targets: [{actorRef: "Actor.ana"}, {actorRef: "Actor.bo"}, {actorRef: "Actor.bo"}],
    mutationPlans: [{type: "resourcePayment", plan: {payments: [{resourceId: "horn", amount: 1}]}}]};
  const ports = {fromUuid: async uuid => actors[uuid]};
  await grantRests({state}, {...ports, game: {...world, user: {id: "ana"}}});
  assert.deepEqual(rested, []);
  await grantRests({state}, {...ports, game: world});
  assert.deepEqual(rested, [["Actor.ana", "shortRest", ["horn"]], ["Actor.bo", "shortRest", []]]);
  assert.match(said[0].content, /REST\.Granted/u);
  // As its resolution leaves them: targets picked at a prompt or by an area, and those that failed its save.
  const {planStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const target = {id: "bo", actorId: "bo", actorRef: "Actor.bo", uuid: "Actor.bo", tokenId: "tok"};
  const planned = planStagedActionResolution({id: "r", actorSystem: {resources: {}, pools: []}, source: {actorId: "ana", tokenId: "ana"}, targets: [target],
    action: {id: "n", type: "action", name: "Nap", system: {active: true, ruleElements: [], definition: {schemaVersion: 1, id: "action:nap", label: "Nap",
      costs: {allOf: []}, targeting: {type: "single", count: 1}, rest: "longRest"}}}}).state;
  const saved = {actionDefinition: {rest: "longRest", save: {}}, results: {saveResolution: {results: [
    {ok: true, success: false, target: {id: "bo", uuid: "Actor.bo", actorId: "bo", tokenId: "tok"}}, {ok: true, success: true, target: {uuid: "Actor.ana"}}]}}};
  for ( const settled of [planned, saved] ) {
    rested.length = 0;
    await grantRests({state: settled}, {...ports, game: world});
    assert.deepEqual(rested, [["Actor.bo", "longRest", []]]);
  }
  // A target on the Scene is named by its Token's uuid; the pools it paid with stay spent all the same.
  rested.length = 0;
  actors["Scene.s.Token.bo"] = {uuid: "Scene.s.Token.bo", actor: actors["Actor.bo"]};
  await grantRests({options: {actor: {uuid: "Actor.bo"}}, state: {actionDefinition: {rest: "longRest"}, targets: [{uuid: "Scene.s.Token.bo"}, {actorRef: "Actor.bo"}],
    mutationPlans: [{type: "resourcePayment", plan: {payments: [{resourceId: "horn", amount: 1}]}}]}}, {...ports, game: world});
  assert.deepEqual(rested, [["Actor.bo", "longRest", ["horn"]]]);
  // A creature no player owns is told to the GMs alone, not beside the others.
  said.length = 0;
  actors["Actor.bo"].hasPlayerOwner = false;
  globalThis.ChatMessage.getWhisperRecipients = () => [{id: "gm"}];
  await grantRests({state}, {...ports, game: world});
  assert.deepEqual(said.map(({speaker, whisper}) => [speaker.alias, whisper]), [["Actor.ana", []], ["Actor.bo", ["gm"]]]);
});

test("the parts are refused when wrong, kept when right, and shown in the Builder", () => {
  const row = {id: "e", type: "condition", conditionId: "exhaustion", levels: 1, metadata: {owedTo: "dust-curse"}};
  const written = (more={}) => normalizeActionDefinition({id: "a", label: "Draught", rest: "longRest", effects: [row], targeting: {type: "self"}, ...more});
  const paths = more => (validateActionDefinition(written(more), {conditionDefinitions: WILDPATH.CONDITIONS}).errors ?? []).map(({path}) => path);
  assert.deepEqual([written().rest, paths()], ["longRest", []]);
  assert.deepEqual(paths({rest: "nap"}), ["rest"]);
  for ( const wrong of [{levels: -1}, {conditionId: "prone"}, {metadata: {owedTo: 3}}] ) {
    assert.deepEqual(paths({effects: [{...row, ...wrong}]}), ["effects.0.metadata.owedTo"], JSON.stringify(wrong));
  }
  const view = definitionToBuilder(written());
  assert.deepEqual([view.basics.rest, view.effects[0].owedTo], ["longRest", "dust-curse"]);
  const save = changes => builderToDefinition(changes, written()).definition;
  assert.equal(save({basics: {...view.basics, rest: ""}}).rest, undefined);
  assert.equal(save({effects: {0: {...view.effects[0], owedTo: "ash"}}}).effects[0].metadata.owedTo, "ash");
});

test("the Builder names a custom effect by its slug, for a row it holds; a condition has none", () => {
  const curse = {id: "c", type: "effect", name: "Dust Curse", ruleElements: [], duration: {value: 1, units: "days"}};
  const stored = {schemaVersion: 1, id: "a", label: "Curse", targeting: {type: "self"}, effects: [curse]};
  const [shown] = definitionToBuilder(stored).effects;
  const save = (changes, definition=stored) => builderToDefinition({effects: {0: {...definitionToBuilder(definition).effects[0], ...changes}}}, definition).definition;
  assert.equal(shown.slug, "");
  const named = save({slug: " Dust Curse "});
  assert.equal(named.effects[0].slug, "dust-curse");
  assert.equal(builderToDefinition(definitionToBuilder(named), named).changed, false);
  assert.equal("slug" in save({slug: ""}, named).effects[0], false);
  assert.equal("slug" in save({kind: "condition", conditionId: "prone"}, named).effects[0], false);
});
