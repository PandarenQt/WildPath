import {test} from "node:test";
import assert from "node:assert/strict";
import {actionDefinitionActivationCost, actionDefinitionFromItem, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";
import {createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {createFoundryWeaponMastery} from "../module/adapters/foundry-v14-weapon-mastery.mjs";
import {endEffectsOnTargets, foundryActionIntentToStagedOptions, reportDropped} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {packed} from "./fixtures/packed.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

/* `toggle`: an Action used again while its user bears its effect ends that effect. */

const glow = (over={}) => ({schemaVersion: 1, id: "action:glow", label: "Glow Jar",
  costs: {allOf: [{capability: "bonus-action", amount: 1}, {capability: "embers", amount: 1}]}, range: {type: "self"}, targeting: {type: "self", required: true},
  healing: [{id: "healing-1", expression: {type: "constant", value: 3}, healingType: "healing"}],
  effects: [{id: "effect-1", type: "effect", name: "Glowing", toggle: true, ruleElements: [], duration: {value: 1, units: "hours"}}], ...over});
const borne = (sourceRef="Actor.hero", status="action:glow:effect-1", id="glowing") => ({id, name: "Glowing", disabled: false, statuses: new Set([status]),
  flags: {wildpath: {conditionEffect: {sourceRef, metadata: {actionDefinitionId: "action:glow"}}}}});

/** A creature with no embers left, holding the Action, bearing `effects`. */
function hero(effects=[], definition=glow()) {
  const actor = withFoundryActorSystem({id: "hero", uuid: "Actor.hero", documentName: "Actor", name: "Hero", type: "character", effects, token: null,
    system: {resources: {health: {value: 5, max: 10}, action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}},
      pools: [{id: "embers", label: "Embers", value: 0, max: 1}]},
    testUserPermission: () => true, getStatistic: () => null, getActiveTokens: () => [], removed: [],
    async deleteEmbeddedDocuments(_type, ids) { this.removed.push(...ids); }});
  const item = {id: "glow-item", uuid: "Actor.hero.Item.glow-item", type: "action", name: "Glow Jar", actor, system: {definition}};
  // As the Action Item's data model reads them (module/data/item/action.mjs).
  item.system.getActionDefinition = options => actionDefinitionFromItem(item, options);
  item.system.getActivationCost = () => actionDefinitionActivationCost(item.system.getActionDefinition().definition);
  actor.items = new Map([[item.id, item]]);
  return {actor, item};
}

test("a toggle's Action ends its effect only while its user bears it from itself", () => {
  const read = (effects, definition) => actionDefinitionFromItem(hero(effects, definition).item).definition;
  const off = read([borne()]);
  assert.deepEqual(off.ends, {statuses: ["action:glow:effect-1"], fromSource: true});
  assert.deepEqual([off.effects, off.healing, off.costs.allOf.map(cost => cost.capability)], [[], [], ["bonus-action"]], "no pool, nothing given again");
  assert.equal(read([]).effects.length, 1);
  assert.equal(read([borne("Actor.friend")]).effects.length, 1, "another creature's");
  assert.equal(read([{...borne(), disabled: true}]).effects.length, 1);
  const {toggle: _toggle, ...plain} = glow().effects[0];
  assert.equal(read([borne()], glow({effects: [plain]})).effects.length, 1, "without toggle it is given again, as before");
  // Stored without an id, it is the Item's, as its effect's status is.
  const {id: _id, ...unnamed} = glow();
  const unnamedOff = read([borne("Actor.hero", "glow-item:effect-1")], unnamed);
  assert.deepEqual([unnamedOff.id, unnamedOff.ends?.statuses], ["glow-item", ["glow-item:effect-1"]]);
  // Either way to pay keeps its economy part; a slot choice and its slot are left out.
  const ways = read([borne()], glow({costs: {anyOf: [[{capability: "action", amount: 1}, {capability: "embers", amount: 1}], [{capability: "embers", amount: 2}]]}}));
  assert.deepEqual(ways.costs.allOf.map(cost => cost.capability), ["action"], "never free because one way was a pool alone");
  // On its user though it targets another.
  const cloaked = glow({targeting: {type: "single", count: 1}, effects: [{...glow().effects[0], slug: "cloaked", appliesTo: "source"}]});
  assert.deepEqual(read([borne("Actor.hero", "cloaked")], cloaked).targeting.type, "self");
});

test("a toggled condition: used again while its user has it from itself, a phase spider's jaunt brings it back", () => {
  const jaunt = packed("srd-creatures", "phase-spider").items.find(item => item.name === "Ethereal Jaunt").system.definition;
  const read = effects => actionDefinitionFromItem(hero(effects, jaunt).item).definition;
  assert.deepEqual([read([]).effects.map(effect => effect.conditionId), read([]).ends ?? null], [["ethereal"], null]);
  const back = read([borne("Actor.hero", "ethereal")]);
  assert.deepEqual([back.effects, back.ends, back.costs.allOf.map(cost => cost.capability)],
    [[], {statuses: ["ethereal"], fromSource: true}, ["bonus-action"]]);
  assert.equal(read([borne("Actor.friend", "ethereal")]).effects.length, 1, "sent there by another, it goes by its own jaunt as before");
});

test("a toggle on its user lands with nobody targeted: a nightmare may stride alone", () => {
  const definition = packed("srd-creatures", "nightmare").items.find(item => item.name === "Ethereal Stride").system.definition;
  const planned = planStagedActionResolution({id: "resolution:stride", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: definition.id, type: "action", name: definition.label, system: {definition}},
    source: {actorId: "nightmare", tokenId: "token-nightmare"}, targeting: {required: false, candidates: []}});
  assert.equal(planned.ok, true, JSON.stringify(planned.state?.errors));
  assert.deepEqual(planned.state.results.effectResolution.conditionPlans.map(plan => plan.conditionId),
    ["ethereal"], "itself, and nobody else");
});

test("the action bar, the authority and the pipeline agree: usable with its pool empty, only the Bonus Action spent, its effect ended", async t => {
  const usable = ({actor}) => actionBarContext({actor: {...actor, items: [...actor.items.values()]}, conditions: []}).groups.flatMap(group => group.actions)
    .find(action => action.id === "glow-item").enabled;
  assert.deepEqual([usable(hero()), usable(hero([borne()]))], [false, true]);
  const other = borne("Actor.friend", "action:glow:effect-1", "theirs");
  const {actor, item} = hero([borne(), other]);
  restoreGlobals(t, "fromUuid", "ChatMessage");
  globalThis.fromUuid = async uuid => ({[actor.uuid]: actor, [item.uuid]: item})[uuid] ?? null;
  globalThis.ChatMessage = {create: async data => data};
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player", intent: {actorRef: actor.uuid, actionRef: item.uuid},
    game: {actors: new Map([[actor.id, actor]]), scenes: new Map(), users: new Map([["player", {id: "player"}]])}});
  assert.equal(resolved.ok, true, resolved.reason);
  const planned = await planStagedActionResolution(resolved.options);
  assert.equal(planned.ok, true, JSON.stringify(planned.state.errors));
  assert.deepEqual(planned.state.mutationPlans.map(plan => plan.type), ["resourcePayment"]);
  assert.deepEqual(planned.state.mutationPlans[0].plan.payments.map(payment => payment.resourceId), ["economy.bonus-action"]);
  await endEffectsOnTargets({options: resolved.options, state: planned.state}, {fromUuid: globalThis.fromUuid, game: {actors: [actor], scenes: []}});
  assert.deepEqual(actor.removed, ["glowing"], "without a Token too; another giver's stays");
});

test("toggle is validated: true or false, on a custom effect or a condition its user gets", () => {
  const errors = definition => validateActionDefinition(definition).errors.map(entry => entry.path);
  const [row] = glow().effects;
  assert.deepEqual(errors(glow()), []);
  assert.deepEqual(errors(glow({effects: [{...row, toggle: "yes"}]})), ["effects.0.toggle"]);
  assert.deepEqual(errors(glow({targeting: {type: "single", count: 1}})), ["effects.0.toggle"]);
  assert.deepEqual(errors(glow({targeting: {type: "single", count: 1}, effects: [{...row, appliesTo: "source"}]})), []);
  const ethereal = {id: "effect-1", type: "condition", conditionId: "ethereal", toggle: true};
  assert.deepEqual(errors(glow({effects: [ethereal]})), []);
  assert.deepEqual(errors(glow({targeting: {type: "single", count: 1}, effects: [ethereal]})), ["effects.0.toggle"]);
  // Nothing ending it would silently replace or leave behind.
  const damage = [{id: "damage-1", expression: {type: "constant", value: 2}, damageType: "fire"}];
  for ( const part of [{attack: {type: "melee", statistic: "weapon"}}, {save: {ability: "wits", dc: {value: 12}}}, {damage},
    {concentration: {duration: {value: 1, units: "hours"}}}] ) {
    assert.deepEqual(errors(glow(part)), ["effects.0.toggle"], Object.keys(part)[0]);
    assert.deepEqual(errors(glow({...part, effects: [{...row, toggle: false}]})), []);
  }
  assert.deepEqual(errors(glow({effects: [{...row, concentration: true}]})), [], "the effect's own concentration ends with it");
});

/* `creature.dropped`: what a creature's Action reduced to 0 Hit Points. */

const creature = (id, health, {type="beast", threat=2, statuses=[]}={}) => ({id, uuid: `Actor.${id}`, type: "npc", items: [], effects: statuses.map(status => ({system: {type: status}})),
  system: {resources: {health: {value: health}}, details: {type, threat}}, getDependentTokens: () => []});
const dealing = amount => ({metadata: {damageResult: {byDamageType: {fire: amount - 1, cold: 1}}}});
const hit = (id, from, to, over={}) => ({type: "durabilityDamage", target: {actorRef: `Actor.${id}`, actorId: id, tokenId: `token-${id}`},
  plan: {type: "damage", from, to, amount: 9, max: 20, ...over}});

test("droppedBy: each creature the damage took to 0 and left there, once; a rescued or already fallen one is not", async () => {
  const actors = Object.fromEntries([creature("wolf", 0, {statuses: ["dead"]}), creature("knight", 0, {type: "humanoid", threat: null}),
    creature("ward", 1), creature("fallen", 0), creature("hurt", 4)].map(actor => [actor.uuid, actor]));
  const make = user => createFoundryDying({game: {user: {id: user}, users: {activeGM: {id: "gm"}}}, coordinator: {}, resolveAction: async () => ({ok: false}),
    fromUuid: async uuid => actors[uuid] ?? null});
  const state = {mutationPlans: [hit("wolf", 6, 3, dealing(3)), hit("wolf", 3, 0, dealing(7)), hit("wolf", 0, 0, dealing(2)), hit("knight", 8, 0, dealing(20)), hit("ward", 5, 0), hit("fallen", 0, 0), hit("hurt", 9, 4),
    {type: "durabilityHealing", target: hit("fallen").target, plan: {from: 1, to: 0}}]};
  assert.deepEqual((await make("gm").droppedBy({state})).map(({actorId, tokenId, data}) => [actorId, tokenId, data]), [
    ["wolf", "token-wolf", {killed: true, targetType: "beast", targetSubtype: null, hostile: false, size: null, challenge: 2, damage: 12, damageByType: {fire: 9, cold: 3}}],
    ["knight", "token-knight", {killed: false, targetType: "humanoid", targetSubtype: null, hostile: false, size: null, challenge: null, damage: 20, damageByType: {fire: 19, cold: 1}}]],
  "with all the Action dealt it, more than its Hit Points included");
  assert.deepEqual(await make("player").droppedBy({state}), [], "the active GM only");
});

test("droppedBy: an object or a vehicle is no creature", async () => {
  const actors = {"Actor.crate": creature("crate", 0, {type: "object"}), "Actor.cart": {...creature("cart", 0, {type: null}), type: "vehicle"}};
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, coordinator: {}, resolveAction: async () => ({ok: false}),
    fromUuid: async uuid => actors[uuid] ?? null});
  assert.deepEqual(await dying.droppedBy({state: {mutationPlans: [hit("crate", 9, 0), hit("cart", 9, 0)]}}), []);
});

test("a creature Graze drops counts as dropped by the weapon that missed it", async () => {
  const scene = {id: "s", tokens: new Map()};
  const attacker = {id: "hero", uuid: "Actor.hero", system: {abilities: {might: {value: 16}}}};
  const token = {id: "t", actor: attacker, parent: scene};
  scene.tokens.set("prey", {id: "prey", actor: {uuid: "Actor.prey"}, parent: scene});
  const ran = [];
  const masteries = createFoundryWeaponMastery({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, fromUuid: async () => token,
    resolveAction: async ({action}) => ({ok: true, options: {action}}), coordinator: {resolveAuthorityAction: async ({resolved, onComplete}) => {
      ran.push(resolved.options);
      onComplete({state: {status: "completed"}});
      return {ok: true};
    }}});
  const attack = {type: "melee", statistic: "weapon", ability: "might", mastery: "graze"};
  await masteries.afterResolution({state: {source: {tokenRef: "Scene.s.Token.t"}, input: {attack: {weaponId: "fang"}}, actionDefinition: {id: "action:swing", attack},
    // It hit another creature: the missed one was not hit.
    results: {attackResolution: {hits: [{outcome: "criticalHit"}], results: [{ok: true, hit: false, target: {tokenId: "prey"}}]}}}});
  assert.equal(ran.length, 1);
  const seen = [];
  await reportDropped({resolutionId: "g", options: {actor: attacker}, state: {actionDefinition: ran[0].action.system.definition, source: {tokenId: "t"}, sourceEvent: ran[0].sourceEvent, input: {}}},
    [{actorRef: "Actor.prey", actorId: "prey", tokenId: "prey", data: {}}], {fromUuid: () => null, automation: {dispatch: async (_type, event) => { seen.push(...event.tags); return []; }}});
  assert.deepEqual(["melee", "weapon", "weapon:fang", "weapon-mastery"].filter(tag => !seen.includes(tag)), []);
  assert.ok(!seen.includes("hit") && !seen.includes("critical"));
});

test("creature.dropped runs its causer's Triggers once per creature, by the Action's and its attack's tags, on the active GM only", async () => {
  const rule = {type: "Trigger", id: "feast", data: {event: "creature.dropped", match: {tagsAll: ["melee", "weapon:fang"]},
    predicate: {equals: {path: "event.data.targetType", value: "beast"}},
    action: {schemaVersion: 1, id: "action:feast", label: "Feast", costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"},
      healing: [{id: "healing-1", expression: {type: "constant", value: 4}, healingType: "temporary"}]}}};
  const actor = {...creature("hero", 9), statuses: new Set(), items: [{id: "fang", type: "feature", name: "Fang", system: {active: true, ruleElements: [rule]}}]};
  const run = async (user, state, dropped, {used=new Set()}={}) => {
    const runs = [];
    const automation = createFoundryAutomationDispatcher({game: {user: {id: user}, users: {activeGM: {id: "gm"}, values: () => []}}, logger: {warn() {}},
      resolveAction: async ({intent, action}) => ({ok: true, intent, action}), coordinator: {resolveAuthorityAction: async ({resolutionId, resolved, onComplete}) => {
        if ( used.has(resolutionId) ) return {ok: true, duplicate: true};
        used.add(resolutionId);
        runs.push([resolutionId, resolved.intent.targetRefs[0].actorRef]);
        onComplete({state: {status: "completed"}});
        return {ok: true};
      }}});
    await reportDropped({resolutionId: "bite:1", options: {actor}, state}, dropped, {automation, fromUuid: () => null});
    return runs;
  };
  const drop = (id, targetType="beast") => ({actorRef: `Actor.${id}`, actorId: id, tokenId: null, data: {killed: true, targetType, size: "medium", challenge: 1}});
  const bite = {id: "bite:1", actionDefinition: {id: "action:bite", tags: [], attack: {type: "melee", statistic: "weapon"}}, input: {attack: {weaponId: "fang"}}};
  const used = new Set();
  assert.deepEqual(await run("gm", bite, [drop("a"), drop("b"), drop("c", "undead"), drop("hero")], {used}), [
    ["automation:hero:fang:feast:bite:1:dropped:Actor.a", "Actor.hero"], ["automation:hero:fang:feast:bite:1:dropped:Actor.b", "Actor.hero"]],
  "each beast once, never itself");
  assert.deepEqual(await run("gm", bite, [drop("a")], {used}), [], "raised again, it runs nothing twice");
  assert.deepEqual(await run("player", bite, [drop("a")]), []);
  const burst = {id: "bite:1", actionDefinition: {id: "action:burst", tags: ["spell"]}, input: {}};
  assert.deepEqual(await run("gm", burst, [drop("a")]), [], "not by another Action");
  // Extra damage riding its own hit counts as that hit; the same Action answering something else does not.
  const riding = type => ({...burst, source: {tokenId: "t"}, sourceEvent: {type, source: {tokenId: "t"}, tags: ["melee", "weapon:fang"]}});
  assert.equal((await run("gm", riding("attack.hit"), [drop("a")])).length, 1);
  assert.equal((await run("gm", riding("action.completed"), [drop("a")])).length, 0);
});
