import assert from "node:assert/strict";
import {ECONOMY_CAPABILITIES} from "../../module/helpers/action-economy.mjs";
import {CREATURE_SIZES} from "../../module/helpers/grid-footprints.mjs";
import {RESOLUTION_STATE_STATUS} from "../../module/helpers/resolution-state.mjs";
import {planStagedActionResolution} from "../../module/resolvers/action-pipeline-resolver.mjs";
import {withFoundryActorSystem} from "./foundry-actor-system.mjs";
import {FakeSquareGrid, fakeScene as sharedScene} from "./foundry-grids.mjs";
import {packed} from "./packed.mjs";
import {actorSystem} from "./action-pipeline.mjs";
import {createTestResolutionTransportHub} from "../../module/adapters/test-resolution-transport.mjs";
import {createTestDocumentPersistenceAdapter} from "../../module/adapters/test-persistence-adapter.mjs";
import {createMultiplayerActionCoordinator} from "../../module/resolvers/multiplayer-action-coordinator.mjs";
import {createTestRollProvider} from "../../module/resolvers/roll-provider-resolver.mjs";
import {createTestPromptAdapter} from "../../module/adapters/test-prompt-adapter.mjs";
import {CHOICE_COORDINATOR_CODES, PROMPT_PORT_OUTCOMES} from "../../module/resolvers/choice-coordinator.mjs";
import {createFoundryReactionProvider} from "../../module/adapters/foundry-v14-reaction-provider.mjs";
import {createFoundryPersistentAreas} from "../../module/adapters/foundry-v14-persistent-areas.mjs";
import {createFoundryAutomationDispatcher} from "../../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {rollModesFromRuleElements, rollOutcomesFromRuleElements} from "../../module/helpers/rule-elements.mjs";
import {WILDPATH} from "../../module/config.mjs";
import {
  buildFoundryActionUseIntent, foundryActionIntentToStagedOptions, reportActionCompleted, actionCompletedFollowUps
} from "../../module/resolvers/foundry-multiplayer-runtime.mjs";

// The real Actor class, for what the authority asks of its Actor (its rules' Forbids). Only the globals importing it
// needs, restored once it is loaded so the tests run without them.
export const {default: WildPathActor, invalidateRules, CLOSE_COMBAT, LONG_RANGE, UNDERWATER} = await (async () => {
  const saved = {Actor: globalThis.Actor, foundry: globalThis.foundry};
  globalThis.Actor = class {};
  globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => !Object.keys(value).length}};
  try { return await import("../../module/documents/actor.mjs"); }
  finally { Object.assign(globalThis, saved); }
})();

/*
 * These tests exercise the REAL production wiring between a Foundry Actor/Item Action-use and
 * the modern staged Action pipeline: buildFoundryActionUseIntent(), foundryActionIntentToStagedOptions(),
 * and createMultiplayerActionCoordinator() are called directly - the same functions Foundry's
 * runtime uses (see module/resolvers/foundry-multiplayer-runtime.mjs and module/documents/item.mjs).
 * Nothing here manually assembles staged-resolution options or hand-builds TacticalGrid footprints;
 * that would repeat the previous false-confidence problem the audit identified.
 */

/** With no Token vision: all of it is lit (lightAt). */
export const fakeScene = (grid, options) => ({...sharedScene(grid, options), tokenVision: false});

export function fakeTokenDocument({id, actor, scene, offset, disposition=-1}) {
  return {
    documentName: "Token",
    id,
    uuid: `Scene.${scene.id}.Token.${id}`,
    parent: scene,
    actor,
    x: Number(offset.i) * scene.grid.sizeX,
    y: Number(offset.j) * scene.grid.sizeY,
    disposition,
    getOccupiedGridSpaceOffsets() {
      return [offset];
    },
    testUserPermission(user, level) {
      return actor?.testUserPermission?.(user, level) === true;
    }
  };
}

export function runtimeStatistic(domain, totalModifier) {
  return {
    totalModifier,
    trace: {domain, total: totalModifier, applied: [{id: `${domain}:test`, value: totalModifier}]}
  };
}

export function fakeActor(id, {system, size=CREATURE_SIZES.MEDIUM, statistics={}, owners=["player-a"]}={}) {
  const actor = {
    id,
    uuid: `Actor.${id}`,
    name: id,
    type: "character",
    system: {...(system ?? {}), traits: {...(system?.traits ?? {}), size}},
    effects: [],
    items: new Map(),
    token: null,
    tokens: [],
    testUserPermission(user, level) {
      assert.equal(level, "OWNER");
      return user?.isGM === true || owners.includes(user?.id);
    },
    getStatistic(domains) {
      return [domains].flat().map(domain => (typeof statistics === "function" ? statistics(domain) : statistics[domain]))
        .find(Boolean) ?? null;
    },
    getActiveTokens(linked, document) {
      return linked ? this.tokens.filter(token => token.actorLink !== false) : this.tokens;
    },
    forbiddingRule: WildPathActor.prototype.forbiddingRule,
    unaffectingRule: WildPathActor.prototype.unaffectingRule,
    toObject(source) {
      assert.equal(source, true);
      return {system: structuredClone(this.system)};
    }
  };
  return actor;
}

export function fakeGame({actors=[], scenes=[]}={}) {
  const users = new Map([
    ["gm-a", {id: "gm-a", isGM: true}],
    ["player-a", {id: "player-a", isGM: false}],
    ["player-b", {id: "player-b", isGM: false}]
  ]);
  users.activeGM = null;
  return {
    actors: new Map(actors.map(actor => [actor.id, actor])),
    scenes: new Map(scenes.map(scene => [scene.id, scene])),
    users
  };
}

export {actorSystem};

export function targetActorSystem(value=20, max=20, {ac=12}={}) {
  return {
    defenses: {ac: {value: ac}},
    resources: {health: {value, max}},
    pools: []
  };
}

/** Sets a global for one test; the end of the test puts back what was there, or removes it. */
export function setGlobal(t, name, value) {
  const had = name in globalThis;
  const previous = globalThis[name];
  globalThis[name] = value;
  t.after(() => { if ( had ) globalThis[name] = previous; else delete globalThis[name]; });
}

/** A GM (gm-a, the authority) and a Player (player-a), both connected. */
export const runtimeHub = () => createTestResolutionTransportHub({users: [{id: "gm-a", active: true, isGM: true, isActiveGM: true},
  {id: "player-a", active: true, isGM: false}]});

/**
 * Their registered coordinators, `gm` and `player` adding to each one's options. The GM's resolver is the REAL production
 * intent translator - no hand-built spatial, targeting, attack, or defense options - writing through `persistencePort`, or
 * a new one for each Action.
 */
export function runtimeClients({game, persistencePort=null, gm={}, player={}}) {
  const hub = runtimeHub();
  const client = (userId, options) => createMultiplayerActionCoordinator({userId, users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId}), ...options});
  const clients = {
    gm: client("gm-a", {actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent, senderUserId: envelope.senderUserId, game,
      persistencePort: persistencePort ?? createTestDocumentPersistenceAdapter()}), ...gm}),
    player: client("player-a", player)
  };
  clients.gm.register();
  clients.player.register();
  return {hub, ...clients};
}

/** The record of the Player's Action, completed. */
export async function completed({player, gm}, intent) {
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  return record;
}

/** Action Items are embedded on their Actor; the runtime rejects Items owned by another Actor. */
export function actionItem(definition, actor=null) {
  const item = {id: definition.id, uuid: `Item.${definition.id}`, type: "action", name: definition.label, system: {definition}};
  if ( actor ) {
    item.actor = actor;
    actor.items.set(item.id, item);
  }
  return item;
}

export function meleeStrikeDefinition() {
  return {
    schemaVersion: 1,
    id: "action:runtime-melee-strike",
    label: "Runtime Melee Strike",
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "reach", distance: {value: 5, unit: "ft"}},
    targeting: {type: "single", required: true, count: 1},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{
      id: "weapon",
      expression: {type: "constant", value: 6},
      damageType: "slashing",
      provenance: "weapon-base"
    }]
  };
}

// Synthetic Actors deliberately differ from their world bases and expose non-plain DataModels.
export function syntheticRuntimeFixture(t, definition=meleeStrikeDefinition(), {targetHealth=20}={}) {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-models"});
  const sourceActor = withFoundryActorSystem(fakeActor("source-model", {system: actorSystem(),
    statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}));
  const targetSource = targetActorSystem(targetHealth, 10, {ac: 14});
  Object.assign(targetSource.resources.health, {base: 30, bonus: 0});
  const targetActor = withFoundryActorSystem(fakeActor("target-model", {system: targetSource}));
  targetActor.system.resources.health.max = 30;
  targetActor.toObject = source => {
    assert.equal(source, true);
    targetActor.sourceSnapshotCalls.push(source);
    return {system: structuredClone(targetSource)};
  };
  const sourceBase = withFoundryActorSystem(fakeActor(sourceActor.id, {system: actorSystem()}));
  sourceBase.system.resources.action.value = 0;
  const targetBase = withFoundryActorSystem(fakeActor(targetActor.id, {system: targetActorSystem(99, 99)}));
  const sourceToken = fakeTokenDocument({id: "source-token", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "target-token", actor: targetActor, scene, offset: {i: 1, j: 0}});
  for (const [actor, token] of [[sourceActor, sourceToken], [targetActor, targetToken]]) {
    actor.uuid = `${token.uuid}.Actor.${actor.id}`;
    actor.isToken = true; actor.token = token; actor.tokens = [token];
  }
  scene.tokens = [sourceToken, targetToken];
  const action = actionItem(definition);
  action.uuid = `${sourceActor.uuid}.Item.${action.id}`;
  action.actor = sourceActor;
  sourceActor.items = new Map([[action.id, action]]);
  const refs = new Map([sourceActor, targetActor, action].map(d => [d.uuid, d]));
  refs.set("Actor.target-alias", targetActor);
  setGlobal(t, "fromUuid", async ref => refs.get(ref) ?? null);
  const game = fakeGame({actors: [sourceBase, targetBase], scenes: [scene]});
  const built = buildFoundryActionUseIntent({actor: sourceActor, action,
    game: {user: {targets: new Set([{document: targetToken}])}}});
  assert.equal(built.ok, true);
  return {scene, sourceActor, targetActor, targetSource, sourceBase, targetBase, sourceToken, targetToken, action, game, intent: built.intent};
}

/**
 * A fake creature under these conditions: its roll modes come from their real 2024 RollMode RuleElements. An array
 * instead of a condition id is the creature's own rules (a trait).
 */
export function withConditions(actor, ...ids) {
  const owners = ids.map(id => ({ruleElements: Array.isArray(id) ? id : WILDPATH.CONDITIONS[id].ruleElements}));
  // As the real Actor does, predicates see the creature's conditions.
  const conditions = ids.filter(id => typeof id === "string");
  actor.getRollModes = (domains, {context={}}={}) => rollModesFromRuleElements(owners, {domains, context: {conditions, ...context}});
  actor.getRollOutcomes = (domains, {context={}}={}) => rollOutcomesFromRuleElements(owners, {domains, context: {conditions, ...context}});
  return actor;
}

/** The planned resolution of an Action between two conditioned creatures (`attackRoll` answers the attack). */
export async function plannedWithConditions(definition, {attacker=[], target=[], offset={i: 1, j: 0}, targetStatistics={}, attackRoll=null,
  allies=[], enemies=[], prepareTarget=null, prepareSource=null, extraActors=[], saveRoll=null, sunlit=false, actionFlags=null, configuration=null,
  sourceTokenFlags=null, combat=null, services=false, environment=null, refused=false}={}) {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-roll-modes"});
  if ( sunlit ) scene.flags = {wildpath: {sunlight: true}};
  if ( environment ) scene.flags = {wildpath: {environment}};
  const sourceActor = withConditions(fakeActor("roll-source", {system: actorSystem(),
    statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}), ...attacker);
  const targetActor = withConditions(fakeActor("roll-target", {system: targetActorSystem(20, 20, {ac: 14}),
    statistics: targetStatistics}), ...target);
  prepareTarget?.(targetActor);
  prepareSource?.(sourceActor);
  const sourceToken = fakeTokenDocument({id: "source", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  // Its summon link, as the summons adapter writes it (a summoned beast's `attack.fromSummoner`).
  if ( sourceTokenFlags ) sourceToken.flags = sourceTokenFlags;
  const targetToken = fakeTokenDocument({id: "enemy", actor: targetActor, scene, offset});
  sourceActor.tokens = [sourceToken];
  targetActor.tokens = [targetToken];
  // The attacker's allies (its disposition), each at an offset and under its own conditions.
  const allyTokens = allies.map(({offset: at, conditions=[]}, index) => fakeTokenDocument({id: `ally-${index}`, scene, offset: at,
    actor: Object.assign(fakeActor(`roll-ally-${index}`, {system: actorSystem()}), {statuses: new Set(conditions)})}));
  // Creatures hostile to the attacker (the other disposition), each at an offset and under its own conditions.
  const enemyTokens = enemies.map(({offset: at, conditions=[], hidden=false}, index) => Object.assign(fakeTokenDocument({id: `foe-${index}`,
    scene, offset: at, disposition: 1, actor: Object.assign(fakeActor(`roll-foe-${index}`, {system: actorSystem()}), {statuses: new Set(conditions)})}),
  {hidden}));
  // Others at the table: each has a Token on the Scene, out of the way.
  const extraTokens = extraActors.map((actor, index) => fakeTokenDocument({id: `extra-${index}`, actor, scene, offset: {i: 6 + index, j: 6}}));
  for ( const [index, actor] of extraActors.entries() ) if ( !actor.tokens?.length ) actor.tokens = [extraTokens[index]];
  scene.tokens = [sourceToken, targetToken, ...allyTokens, ...enemyTokens, ...extraTokens];
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  const action = actionItem(definition, sourceActor);
  if ( actionFlags ) action.flags = actionFlags;
  const game = fakeGame({actors: [sourceActor, targetActor, ...extraActors], scenes: [scene]});
  // The combat its Tokens fight in, made from them (`attack.round`, `attack.targetActed`).
  if ( combat ) game.combats = [combat({sourceToken, targetToken, scene})];
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: {actorRef: sourceActor.uuid, actionRef: action.uuid,
    targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}], ...(configuration ? {configuration} : {})}});
  if ( refused ) return resolved;
  assert.equal(resolved.ok, true, resolved.reason);
  if ( attackRoll ) resolved.options.attack = {...resolved.options.attack, roll: attackRoll};
  if ( saveRoll ) resolved.options.save = {...resolved.options.save, roll: saveRoll};
  // Who its commit writes to besides its source (a paying ally).
  return {...planStagedActionResolution({...resolved.options, ...(services ? {services: resolved.services} : {})}),
    targetActors: resolved.options.targetActors};
}

export const fortitudeBlast = ability => ({schemaVersion: 1, id: `action:runtime-${ability}-blast`, label: "Blast", costs: {allOf: []},
  targeting: {type: "single", required: true, count: 1}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
  save: {ability, dc: {value: 13}},
  damage: [{id: "blast", expression: {type: "constant", value: 4}, damageType: "force", provenance: "spell-base"}]});
export const settled = () => new Promise(resolve => { setImmediate(resolve); });

/** A GM-controlled target whose Token answers "a hit on me" by striking back (authored Trigger RuleElement). */
export function counterattackFixture(t, {decision="use", reactor="target", event="attack.hit", natural=null, once=false, rider=null, extra=null,
  queue=null, pick=null, items=null, holderItems=null, gmQueue=null, gmMessageMode=null, choose=null, point=null, afterChild=null,
  afterResumed=null, playerPrompts=false}={}) {
  const fixture = syntheticRuntimeFixture(t, undefined, {targetHealth: 30});
  const {scene, sourceActor, targetActor, targetSource, game} = fixture;
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  sourceActor.system.defenses = {ac: {value: 10}};
  sourceActor.system.resources.health = {value: 20, max: 20};
  for ( const system of [targetSource, targetActor.system] ) system.resources.reaction = {value: 1, max: 1};
  targetActor.testUserPermission = user => user?.isGM === true;
  let holder = targetActor;
  if ( reactor === "bystander" ) {
    holder = withFoundryActorSystem(fakeActor("bystander", {system: {...targetActorSystem(), resources: {
      health: {value: 20, max: 20}, reaction: {value: 1, max: 1}}}, owners: []}));
    // An ally of the target: hostile to the attacker (Cutting Words answers only a hostile creature).
    const token = fakeTokenDocument({id: "bystander-token", actor: holder, scene, offset: {i: 0, j: 1}, disposition: 1});
    Object.assign(holder, {uuid: `${token.uuid}.Actor.bystander`, isToken: true, token, tokens: [token]});
    scene.tokens.push(token);
  }
  // Its own hit (a 2014 Divine Smite): no cost, damage to the creature hit, kept beside its attack.
  if ( reactor === "source" ) {
    holder = sourceActor;
    const smite = {id: "smite", type: "action", name: "Smite", system: {active: true,
      definition: {schemaVersion: 1, id: "action:smite", label: "Smite", costs: {allOf: []}, range: {type: "special"},
        targeting: {type: "single", required: true, count: 1}, ...(rider ? {rider} : {}),
        damage: [{id: "smite", expression: {type: "dice", number: 2, faces: 8}, damageType: "radiant", provenance: "spell-base"}]},
      ruleElements: [{schemaVersion: 1, id: "smite", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
        match: {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["melee"]}, ...(once ? {once: "turn"} : {})}}]}};
    sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([...sourceActor.items.entries(),
      ...(items ?? [smite]).map(item => [item.id, item])]);
    sourceActor.system.resources.reaction = {value: 1, max: 1};
    // Its own extra damage on this attack (a Sneak Attack).
    if ( extra ) sourceActor.getExtraDamage = domains => (domains.includes("damage.weapon") ? structuredClone(extra) : []);
  } else if ( holderItems ) holder.items = holderItems;
  else holder.items = [{id: "counter", type: "action", name: "Counterattack", system: {active: true,
    definition: {schemaVersion: 1, id: "action:counterattack", label: "Counterattack",
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
      attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
      damage: [{id: "riposte", expression: {type: "constant", value: 3}, damageType: "slashing", provenance: "weapon-base"}]},
    ruleElements: [{schemaVersion: 1, id: "riposte", type: "Trigger", data: {kind: "reaction", event,
      match: {phase: "interrupt", targetTokenId: "{self}"}}}]}}];
  // Reactions route to active controllers (the GM when none is connected), as Foundry's Users report them.
  for ( const user of game.users.values() ) user.active = user.id !== "player-b";
  game.user = game.users.get("gm-a");
  game.wildpath = {reactionServices: createFoundryReactionProvider()};
  const persistencePort = createTestDocumentPersistenceAdapter();
  const offers = [];
  const asked = [];
  const posts = [];
  // The GM rolls the counterattack; its requests are kept for their roll mode.
  const gmRollRequests = [];
  const playerRollRequests = [];
  const playerRolls = provider => ({...provider, execute: request => { playerRollRequests.push(request); return provider.execute(request); }});
  const gmProvider = createTestRollProvider({result: {natural: 15, total: 15}, ...(gmQueue ? {queue: gmQueue} : {})});
  const gmRolls = {...gmProvider, execute: request => { gmRollRequests.push(request); return gmProvider.execute(request); }};
  const {gm, player} = runtimeClients({game, persistencePort, gm: {publishResult: post => { posts.push(post); },
    ...(gmMessageMode ? {rollContext: {messageMode: gmMessageMode}} : {}), ...(afterChild ? {afterChildCompleted: afterChild} : {}),
    ...(afterResumed ? {afterChildResumed: afterResumed} : {}),
    // One answer for each creature asked in turn (a bard's Cutting Words, then the target's own reaction).
    promptPorts: [createTestPromptAdapter({id: "counterattack-choice", queue: Array.from({length: 3}, () => request => {
      // Its reaction's configuration (a number of ward dice): `choose` for each choice it asks, else the default.
      if ( request.type === "action-configuration" ) {
        asked.push(request);
        return {choices: Object.fromEntries(request.payload.requests.map(entry => [entry.id, choose ?? entry.defaultValue]))};
      }
      offers.push(request);
      // An offered option, by its place ("option-1").
      if ( decision.startsWith("option-") ) return request.payload.options[Number(decision.slice(7))].value;
      return decision === "use" ? {decision, candidateId: request.payload.candidates[0].id} : {decision};
    })})],
    rollProviders: [gmRolls]
  }, player: {
    // Its own reactions: the first candidate, or the one `pick` names (a Brutal Strike's blow); its choices too
    // (`playerPrompts`: a choice about its creature in another's reaction).
    ...((reactor === "source") || playerPrompts ? {promptPorts: [createTestPromptAdapter({id: "smite-choice", queue: Array.from({length: 4}, () => request => {
      // A choice its reaction asks for (whom it acts on): the Token `choose` names (or returns), else the default.
      if ( !request.payload?.candidates ) {
        asked.push(request);
        // Its Action's configuration (a damage type): `choose` for each choice it asks, or closed ("close").
        if ( (request.type === "action-configuration") && (decision === "close") ) return {ok: false,
          status: PROMPT_PORT_OUTCOMES.CANCELLED, code: CHOICE_COORDINATOR_CODES.PROMPT_CANCELLED, reason: "Prompt was cancelled."};
        if ( request.type === "action-configuration" ) return {choices: Object.fromEntries(request.payload.requests
          .map(entry => [entry.id, (typeof choose === "function" ? choose(request, scene) : choose) ?? entry.defaultValue]))};
        return {choices: {[request.payload.id]: (typeof choose === "function" ? choose(request, scene) : choose) ?? request.payload.defaultValue}};
      }
      offers.push(request);
      if ( decision === "decline" ) return {decision};
      const candidates = request.payload.candidates;
      // A landing for an aimed push (`point`), as the client's placement gives it.
      return {decision: "use", candidateId: (candidates.find(candidate => pick && String(candidate.actionId ?? "").includes(pick)) ?? candidates[0]).id,
        ...(point ? {point} : {})};
    })})]} : {}),
    // Its attack, then (its own reaction's) 2d8 or 4d8.
    rollProviders: [playerRolls(createTestRollProvider({queue: queue ?? (reactor === "source" ? [{natural: natural ?? 18, total: (natural ?? 18) + 4}, {total: 9}] : []),
      result: {natural: natural ?? 18, total: 22}}))]}});
  return {...fixture, gm, player, offers, asked, holder, posts, gmRollRequests, playerRollRequests};
}

/** An Item of a pack creature. */
export const packCreatureItem = (file, name) => {
  const item = packed("srd-creatures", `${file}.json`).items.find(entry => entry.name === name);
  return {id: item._id, ...item};
};

/** A 5-ft radial burst, 6 damage, cast from (0,0) at range 30 ft. A bystander stands at (5,0). */
export function areaFixture(t, {range=30, persistence=null, shape="radial", size=5, height=null, self=false, tags=null}={}) {
  const definition = {schemaVersion: 1, id: "action:runtime-burst", label: "Runtime Burst", ...(tags ? {tags} : {}),
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: self ? {type: "self"} : {type: "ranged", normal: {value: range, unit: "ft"}}, targeting: {type: "area"},
    area: {shape, size: {value: size, unit: "ft"}, ...(height ? {height} : {}), ...(persistence ? {persistence} : {})},
    damage: [{id: "burst", expression: {type: "constant", value: 6}, damageType: "fire", provenance: "spell-base"}]};
  const fixture = syntheticRuntimeFixture(t, definition, {targetHealth: 30});
  const {scene} = fixture;
  const far = withFoundryActorSystem(fakeActor("far-model", {system: targetActorSystem(30, 30)}));
  const farToken = fakeTokenDocument({id: "far-token", actor: far, scene, offset: {i: 5, j: 0}});
  Object.assign(far, {uuid: `${farToken.uuid}.Actor.far-model`, isToken: true, token: farToken, tokens: [farToken]});
  scene.tokens.push(farToken);
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  const resolveFirst = globalThis.fromUuid;
  globalThis.fromUuid = async ref => (ref === far.uuid ? far : resolveFirst(ref));
  return {...fixture, far, farToken};
}

/** An effect on a creature leaving it untouched by Actions tagged `spell:spell-a` (`Unaffected`). */
export const SPELL_A_IMMUNITY = {name: "Spell Immunity", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1,
  id: "immune", type: "Unaffected", data: {actions: {tagsAny: ["spell:spell-a"]}}}]}};

/**
 * Declares `intent` from player-a and resolves it on gm-a (every d20 a 1, or `rolls` first, in order); the GM's record of
 * it, and its card's data.
 */
export async function declaredRecord(game, intent, {rolls=[]}={}) {
  const posts = [];
  const rollProviders = [createTestRollProvider({result: {natural: 1, total: 1}, queue: rolls})];
  const {gm, player} = runtimeClients({game, gm: {rollProviders, publishResult: post => { posts.push(post); }}, player: {rollProviders}});
  const declared = await player.declareActionIntent(intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record?.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify([record?.state.trace?.slice(-3), record?.state.pendingRequests]).slice(-2500));
  return {...record, posts};
}

export const BURNING = {schemaVersion: 1, id: "action:burning-ground", label: "Burning Ground", costs: {allOf: []},
  damage: [{id: "flames", expression: {type: "constant", value: 4}, damageType: "fire", provenance: "spell-base"}]};

/** A burst whose ground keeps burning; the Scene can hold Regions and the GM runs the turn. */
export function lastingAreaFixture(t, {shape="radial", range=60, rounds=10, concentration=false, on=["turn.started"], light=null,
  affects=null, dismissSummon=null, failOn=null, rollProviders=[], rollContext={}, action=BURNING, obscures=null, triggers=null, persistence={},
  refine=null, height=null}={}) {
  const fixture = areaFixture(t, {shape, range, height, persistence: {duration: {unit: "round", value: rounds}, elevation: {bottom: 0, top: 0},
    concentration, triggers: triggers ?? [{on, action}], ...(light ? {light} : {}), ...(affects ? {affects} : {}), ...(obscures ? {obscures} : {}),
    ...persistence}});
  const {scene, game} = fixture;
  scene.regions = [];
  scene.lights = new Map();
  scene.createEmbeddedDocuments = async (type, data) => data.map(source => {
    if ( type === "AmbientLight" ) {
      const ambient = {id: `light-${scene.lights.size + 1}`, ...structuredClone(source), async delete() { scene.lights.delete(this.id); }};
      scene.lights.set(ambient.id, ambient);
      return ambient;
    }
    assert.equal(type, "Region");
    const region = {id: `region-${scene.regions.length + 1}`, parent: scene, ...structuredClone(source),
      async update(changes) {
        for ( const [path, value] of Object.entries(changes) ) {
          const keys = path.split(".");
          const last = keys.pop();
          keys.reduce((node, key) => (node[key] ??= {}), this)[last] = value;
        }
      },
      async delete() { scene.regions.splice(scene.regions.indexOf(this), 1); }};
    scene.regions.push(region);
    return region;
  });
  for ( const user of game.users.values() ) user.active = user.id !== "player-b";
  game.user = game.users.get("gm-a");
  game.users.activeGM = game.user;
  game.combat = {id: "combat-1", round: 1, turn: 0};
  game.scenes[Symbol.iterator] = function* () { yield* this.values(); };
  fixture.sourceActor.effects = [];
  fixture.sourceActor.createEmbeddedDocuments = async (type, data) => data.map(source => {
    const effect = {...structuredClone(source), uuid: `${fixture.sourceActor.uuid}.ActiveEffect.marker`,
      async delete() { fixture.sourceActor.effects.splice(fixture.sourceActor.effects.indexOf(this), 1); }};
    fixture.sourceActor.effects.push(effect);
    return effect;
  });
  const persistencePort = createTestDocumentPersistenceAdapter({failOn});
  let areas = null;
  // `refine(userId, request)`: each user's answer to a prompt it is asked (a trigger's target refinement), so a test sees whom.
  const prompts = userId => (refine ? {promptPorts: [createTestPromptAdapter({id: `${userId}-prompt`,
    queue: Array.from({length: 8}, () => request => refine(userId, request))})]} : {});
  const {gm, player} = runtimeClients({game, persistencePort,
    // As the runtime: what its area reaches first (endsWhenReached), then the area it leaves.
    gm: {afterCompleted: async event => (await areas.reach(event), areas.create(event)), rollProviders, rollContext, ...prompts("gm-a")},
    player: prompts("player-a")});
  areas = createFoundryPersistentAreas({game, coordinator: gm, dismissSummon,
    resolveAction: options => foundryActionIntentToStagedOptions({...options, game, persistencePort})});
  const automation = createFoundryAutomationDispatcher({game, coordinator: gm, fromUuid: globalThis.fromUuid,
    resolveAction: options => foundryActionIntentToStagedOptions({...options, game, persistencePort})});
  return {...fixture, gm, player, areas, automation};
}

/** Walls everywhere `blocks(a, b)` says on the fixture's Scene, for the length of the test. */
export function walled(t, scene, blocks=() => true) {
  const saved = {canvas: globalThis.canvas, CONFIG: globalThis.CONFIG};
  t.after(() => Object.assign(globalThis, saved));
  globalThis.canvas = {scene};
  globalThis.CONFIG = {...(saved.CONFIG ?? {}), Canvas: {polygonBackends: {sight: {testCollision: blocks}}}};
}

/** A feature carrying one Trigger RuleElement whose inline Action is BURNING. */
export const triggerFeature = (id, data, {active=true}={}) => ({id, type: "feature", name: id,
  system: {active, ruleElements: [{id: "trigger", type: "Trigger", data: {action: BURNING, ...data}}]}});

/**
 * A caster (the source, its player's) casts `tags` (its Action's, with a level 1 slot unless `slot` is false) at the
 * target; its feature's `action.completed` Trigger (`trigger`, its Item's reaction setting `policy`) is run by the GM's
 * dispatcher, as the runtime's afterCompleted does (reportActionCompleted), awaited here. Another creature, `ally` (the
 * GM's, +5 to Presence saves), stands 15 ft away and `far` 70 ft. `choose`: the Token its player picks for a `targetChoice`.
 * `follow`: the follow-ups run as the runtime runs them (actionCompletedFollowUps, not awaited; each kept in `followUps`);
 * `waitRoll`: awaited before each of its player's rolls. `configure` and `refine` answer its player's configuration and
 * target refinement prompts. `onCompleted(event, automation)`: awaited first on each completed Action, as the runtime's other
 * afterCompleted steps (the dying adapter's afterResolution) run before its follow-ups.
 */
export async function afterCastFixture(t, {tags=["spell", "school:enchantment"], slot=true, slots=1, trigger, choose=null,
  policy="always", pools=[], prepare=null, definition=null, actions=[], playerTotal=10, logger=undefined, follow=false,
  waitRoll=null, configure=null, refine=null, onCompleted=null}={}) {
  const spell = definition ?? {schemaVersion: 1, id: "action:charm", label: "Charm", tags,
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}, ...(slot ? [{capability: "spell-slot.1", amount: 1}] : [])]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "bolt", expression: {type: "constant", value: 1}, damageType: "psychic", provenance: "spell-base"}]};
  const fixture = syntheticRuntimeFixture(t, spell, {targetHealth: 30});
  const {scene, sourceActor, game} = fixture;
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  sourceActor.system.pools = [{id: "spell-slot.1", value: slots, max: 1}, ...pools];
  const feature = {id: "after-cast", type: "feature", name: "After Cast", system: {active: true,
    ruleElements: [{schemaVersion: 1, id: "after-cast", type: "Trigger", data: trigger}]}, flags: {wildpath: {reactionPolicy: policy}}};
  sourceActor.items.set(feature.id, feature);
  for ( const item of actions ) sourceActor.items.set(item.id, item);
  sourceActor.items[Symbol.iterator] = function* () { yield* this.values(); };
  const creatures = Object.fromEntries(Object.entries({ally: 3, far: 14}).map(([id, rows]) => {
    const actor = withFoundryActorSystem(fakeActor(id, {system: {...targetActorSystem(), resources: {health: {value: 20, max: 20}}},
      statistics: {"save.presence": runtimeStatistic("save.presence", 5)}, owners: []}));
    const token = fakeTokenDocument({id: `${id}-token`, actor, scene, offset: {i: 0, j: rows}});
    Object.assign(actor, {uuid: `${token.uuid}.Actor.${id}`, isToken: true, token, tokens: [token]});
    scene.tokens.push(token);
    return [id, actor];
  }));
  // Foundry finds them by uuid too (syntheticRuntimeFixture restores its own fromUuid afterwards).
  const found = globalThis.fromUuid;
  globalThis.fromUuid = async ref => Object.values(creatures).find(actor => actor.uuid === ref) ?? found(ref);
  for ( const user of game.users.values() ) user.active = user.id !== "player-b";
  game.user = game.users.get("gm-a");
  game.users.activeGM = game.user;
  const persistencePort = createTestDocumentPersistenceAdapter();
  const completed = [];
  const followUps = [];
  const gmRollRequests = [];
  const asked = [];
  // The chat cards it would post, by resolution id.
  const posted = [];
  // Its Token, by uuid, as Foundry's fromUuid finds it.
  const tokenOf = async uuid => scene.tokens.find(token => token.uuid === uuid) ?? null;
  const gmProvider = createTestRollProvider({result: {natural: 10, total: 15}});
  let automation = null;
  const playerProvider = createTestRollProvider({result: {natural: playerTotal, total: playerTotal}});
  const playerRolls = waitRoll ? {...playerProvider, execute: request => waitRoll(request).then(() => playerProvider.execute(request))}
    : playerProvider;
  const {gm, player} = runtimeClients({game, persistencePort, gm: {
    rollProviders: [{...gmProvider, execute: request => { gmRollRequests.push(request); return gmProvider.execute(request); }}],
    publishResult: post => { posted.push(post.resolutionId); },
    afterCompleted: async event => {
      completed.push(event);
      await onCompleted?.(event, automation);
      if ( !follow ) return void await reportActionCompleted(event, {automation, fromUuid: tokenOf});
      followUps.push(actionCompletedFollowUps(event, {automation, fromUuid: tokenOf, onError: error => { throw error; }}));
      return followUps.at(-1);
    }
  }, player: {rollProviders: [playerRolls],
    promptPorts: [createTestPromptAdapter({id: "after-cast-choice", queue: Array.from({length: 8}, () => request => {
      asked.push(request);
      // Its "you can" (an Action's configuration), as offered (or as `configure` answers it); then the creature it picks.
      if ( (request.type === "action-configuration") && configure ) return configure(request);
      if ( (request.type === "target-refinement") && refine ) return refine(request);
      if ( request.type === "action-configuration" ) return {choices: Object.fromEntries(request.payload.requests
        .map(entry => [entry.id, entry.defaultValue]))};
      return {choices: {[request.payload.id]: choose ?? request.payload.defaultValue}};
    })})]}});
  automation = createFoundryAutomationDispatcher({game, coordinator: gm, fromUuid: globalThis.fromUuid, logger,
    resolveAction: options => foundryActionIntentToStagedOptions({...options, game, persistencePort})});
  // The scene as it stands when the spell is cast (a creature dead, Unaffected).
  prepare?.({...fixture, ...creatures});
  const declared = await player.declareActionIntent(fixture.intent);
  return {...fixture, ...creatures, declared, record: gm.getRecord(declared.resolutionId), completed, asked, gmRollRequests, automation, tokenOf,
    persistencePort, gm, player, followUps, posted};
}
