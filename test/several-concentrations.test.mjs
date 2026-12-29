import {test} from "node:test";
import assert from "node:assert/strict";
import "./fixtures/foundry-actor-globals.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";
import {castFor, concentrationGroups, concentrationLimit, endedByNew} from "../module/helpers/effect-sources.mjs";
import {actionDefinitionFromAction} from "../module/helpers/action-definitions.mjs";
import {rollLabel} from "../module/helpers/multiplayer-authority.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {endFailedConcentration, endLostConcentration, foundryConcentrationContext, sustainedEffects} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {concentrationName, concentrationViews, crowdedConcentrations, endConcentration} from "../module/adapters/foundry-v14-concentration.mjs";

const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const i18n = {localize: key => ((key === "WILDPATH.AREA.Concentrating") ? "Concentrating: {area}" : key), format: key => key};

// A creature that keeps two concentrations (`concentration.max` +1), each cast told apart by `concentration.cast`.
const MORE = {schemaVersion: 1, id: "two-minds", type: "Modifier", data: {domains: ["concentration.max"], value: 1}};
const effect = (id, cast=null, more={}) => ({toObject() { const {toObject: _own, statuses, ...source} = this; return {...source, statuses: [...statuses]}; }, id, uuid: `E.${id}`, name: `Concentrating: ${id}`, img: `${id}.webp`, type: "effect", system: {},
  statuses: new Set(more.statuses ?? []), flags: {wildpath: {...(more.held ? {} : {concentrationMarker: true}), conditionEffect: {conditionId: id, level: 1,
    definition: {id, label: id, custom: true}, concentration: {required: true, breakRemovesEffect: true, sourceRef: "uuid:Actor.sage", ...(cast ? {cast} : {})}}}}});
function creature(id, {rules=[], effects=[]}={}) {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, name: id, effects, statuses: new Set(), flags: {}, deleted: [],
    items: [{id: "f", uuid: `Actor.${id}.Item.f`, type: "feature", system: {active: true, modifiers: [], ruleElements: rules}}],
    system: {attributes: {prof: 2}, abilities: {}, training: {weapons: [], tools: []}}, testUserPermission: user => user.id === id});
  actor.allApplicableEffects = () => [];
  actor.deleteEmbeddedDocuments = async (_type, ids) => {
    actor.deleted.push(...ids);
    actor.effects = actor.effects.filter(entry => !ids.includes(entry.id));
  };
  return actor;
}
const world = (...actors) => ({user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors, scenes: [], i18n});
/** A sage keeping Fog (100) and Bond (200), the Bond's effect on an ally. */
function sage({rules=[MORE]}={}) {
  const ally = creature("ally", {effects: [effect("Bonded", "200:bond", {held: true, statuses: ["bonded"]})]});
  const actor = creature("sage", {rules, effects: [effect("Bond", "200:bond"), effect("Fog", "100:fog")]});
  return {actor, ally, game: world(actor, ally)};
}

test("a creature keeps one concentration, and one more for each its rules give it", () => {
  assert.deepEqual(ruleIssues([MORE]), []);
  assert.deepEqual([creature("a"), creature("b", {rules: [MORE]}), creature("c", {rules: [{...MORE, data: {domains: ["all"], value: 3}}]}), {}].map(concentrationLimit), [1, 2, 1, 1]);
});

test("a new concentration ends as many as must go: all with one kept, the picked one with several, then the oldest", () => {
  const {actor, game} = sage();
  const held = concentrationGroups(sustainedEffects(actor, game));
  assert.deepEqual(held.map(({cast, entries}) => [cast, entries.length]), [["100:fog", 1], ["200:bond", 2]], "oldest first");
  const ended = (...args) => endedByNew(held, ...args).map(({cast}) => cast);
  assert.deepEqual([ended(1), ended(2), ended(2, "200:bond"), ended(3)], [["100:fog", "200:bond"], ["100:fog"], ["200:bond"], []]);
  assert.deepEqual([castFor({held, limit: 1, starts: true, spell: "fog", now: 300}), castFor({held, limit: 2, starts: true, spell: "fog", now: 300}),
    castFor({held, limit: 2, starts: true, spell: "fog", now: 200})], [null, "300:fog", "201:fog"], "one that keeps one is stamped with nothing");
  assert.deepEqual([castFor({held, starts: false, spell: "fog"}), castFor({held, starts: false, spell: "other"}), castFor({held: [], starts: false, spell: "fog"})],
    ["100:fog", "200:bond", null], "a follow-up goes on with its own spell's");
});

test("starting one too many asks which ends; with room, with one kept, or without concentration nothing is asked", () => {
  const {actor, game} = sage();
  assert.deepEqual(crowdedConcentrations(actor, game), [{cast: "100:fog", name: "Fog"}, {cast: "200:bond", name: "Bond"}]);
  const roomy = creature("sage", {rules: [MORE], effects: [effect("Fog", "100:fog")]});
  assert.equal(crowdedConcentrations(roomy, world(roomy)), null, "room for one more");
  assert.equal(crowdedConcentrations(sage({rules: []}).actor, game), null);
  assert.deepEqual([concentrationName(actor, game), concentrationName(creature("sage", {effects: [effect("Fog")]}), world())], [null, null]);
  const previous = globalThis.game;
  globalThis.game = game;
  try {
    const choices = (definition, by=actor) => (actionDefinitionFromAction({id: "s", type: "action", name: "Ward", actor: by, system: {definition: {schemaVersion: 1, id: "action:ward",
      label: "Ward", costs: {allOf: []}, targeting: {type: "self"}, ...definition}}}).definition.configuration ?? []).filter(({id}) => id === "ends-concentration");
    const [asked] = choices({concentration: {}});
    assert.deepEqual([asked.defaultValue, asked.options.map(option => option.label)], ["cast:100:fog", ["Fog", "Bond"]]);
    assert.deepEqual([choices({}), choices({concentration: {}}, sage({rules: []}).actor), choices({concentration: {}, metadata: {followUp: true}})], [[], [], []]);
  } finally { globalThis.game = previous; }
});

test("hurt, it rolls for each it keeps, named; a failed one ends that cast's effects alone", async () => {
  const {actor, ally, game} = sage();
  const hit = {id: "sage", actorId: "sage", actorRef: actor.uuid, uuid: actor.uuid, disposition: "enemy"};
  const previous = globalThis.game;
  globalThis.game = game;
  try {
    const {input} = foundryConcentrationContext({targetEntries: [{actor, hint: {}}], game});
    const {state} = planStagedActionResolution({id: "resolution:hurt", actorSystem: {resources: {}, pools: []}, source: {actorId: "foe"}, targets: [hit],
      action: {id: "strike", type: "action", name: "Strike", system: {tags: [], getActivationCost: () => ({allOf: []})}},
      damage: {components: [{id: "bolt", amount: 22, damageType: "fire"}]}, concentration: input});
    const label = current => rollLabel(current.pendingRequests[0].payload.rollRequest);
    assert.deepEqual(label(state), {key: "WILDPATH.CHAT.Roll.ConcentrationOn", name: "Fog"});
    const kept = answerRoll(state, {natural: 19, total: 19}).state;
    assert.equal(label(kept).name, "Bond");
    const lost = answerRoll(kept, {natural: 2, total: 2}).state;
    const {decisions, breakEvents} = lost.results.concentrationResolution.checks;
    assert.deepEqual([decisions.map(each => each.outcome), breakEvents.map(each => each.cast)], [["maintained", "broken"], ["200:bond"]]);
    assert.equal(lost.results.concentrationResolution.endedEffects, 2, "the Bond and what it holds, not the Fog");
    await endFailedConcentration({state: lost}, {fromUuid: async () => actor, game});
    assert.deepEqual([actor.effects.map(({id}) => id), ally.deleted], [["Fog"], ["Bonded"]]);
  } finally { globalThis.game = previous; }
});

test("damage can't break one a rule keeps safe, but still tests the other; one kept is checked as ever", () => {
  const {actor, game} = sage();
  actor.getRollOutcomes = (_domains, {context}) => (context?.concentration?.sustains.bonded ? [{outcome: "automatic-success"}] : []);
  const states = of => foundryConcentrationContext({targetEntries: [{actor: of, hint: {}}], game: world(of)})?.input.states["Actor.sage"];
  assert.deepEqual(foundryConcentrationContext({targetEntries: [{actor, hint: {}}], game}).input.states["Actor.sage"].casts, [{cast: "100:fog", name: "Fog"}]);
  assert.equal(Object.hasOwn(states(creature("sage", {effects: [effect("Fog")]})), "casts"), false);
});

test("an Action hurting its own creature tests the concentration it starts beside those kept, and loses that alone", async () => {
  const {actor, game} = sage();
  const context = foundryConcentrationContext({targetEntries: [{actor, hint: {}}], game, starting: actor, cast: "300:pyre", ending: ["E.Fog"]});
  assert.deepEqual(context.input.states["Actor.sage"].casts.map(({cast}) => cast), ["200:bond", "300:pyre"], "the one it ends is not tested");
  actor.effects.push(effect("Pyre", "300:pyre"));
  await endLostConcentration({options: {actor}, state: {input: {concentrationCast: "300:pyre"}, results: {concentrationResolution: {startedLost: true}}}}, {game});
  assert.deepEqual(actor.deleted, ["Pyre"]);
});

test("an effect is stamped with its cast only for a creature that keeps several", () => {
  const plan = cast => planStagedActionResolution({id: "resolution:hold", actorSystem: {resources: {}, pools: []}, source: {actorId: "sage"}, targets: [{id: "foe", actorId: "foe"}],
    action: {id: "hold", type: "action", name: "Hold", system: {definition: {schemaVersion: 1, id: "action:hold", label: "Hold", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1}, effects: [{id: "held", type: "condition", conditionId: "restrained", concentration: true}]}}},
    ...(cast ? {concentrationCast: cast} : {})}).state.mutationPlans.find(entry => entry.type === "conditionEffect").concentration;
  assert.equal(plan("300:hold").cast, "300:hold");
  assert.equal(Object.hasOwn(plan(null), "cast"), false);
  assert.equal(plan("300:hold").sourceRef, plan(null).sourceRef);
});

test("the bar shows a chip for each, and its End ends that one", async () => {
  const {actor, ally, game} = sage();
  assert.deepEqual(concentrationViews(actor, sustainedEffects(actor, game), i18n).map(({name, cast, markers}) => [name, cast, markers]),
    [["Fog", "100:fog", ["Fog"]], ["Bond", "200:bond", ["Bond"]]]);
  globalThis.fromUuid = async () => actor;
  assert.deepEqual(await endConcentration(actor.uuid, {id: "sage"}, game, "200:bond"), {ok: true});
  assert.deepEqual([actor.deleted, ally.deleted], [["Bond"], ["Bonded"]]);
  assert.deepEqual(await endConcentration(actor.uuid, {id: "sage"}, game), {ok: true});
  assert.deepEqual(actor.deleted, ["Bond", "Fog"], "without a cast, all of it");
});

test("a player ending the one kept from before the rule ends it alone, though it names no cast", async () => {
  const actor = creature("sage", {rules: [{...MORE, type: "modifier"}], effects: [effect("Fog"), effect("Bond", "200:bond")]});
  const game = world(actor);
  assert.equal(concentrationLimit(actor), 2, "a rule's type is read as every reader reads it");
  assert.deepEqual(concentrationViews(actor, sustainedEffects(actor, game), i18n).map(({name, cast}) => [name, cast]), [["Fog", ""], ["Bond", "200:bond"]]);
  const asked = [];
  const client = {...game, user: {id: "sage"}, users: {activeGM: {id: "gm", query: async (_name, data) => { asked.push(data); return {ok: true}; }}}};
  await endConcentration(actor.uuid, client.user, client, "");
  await endConcentration(actor.uuid, client.user, client);
  assert.deepEqual(asked, [{actorUuid: "Actor.sage", cast: ""}, {actorUuid: "Actor.sage"}]);
  globalThis.fromUuid = async () => actor;
  await endConcentration(actor.uuid, {id: "sage"}, game, asked[0].cast);
  assert.deepEqual(actor.deleted, ["Fog"]);
});
