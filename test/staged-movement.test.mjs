import {test} from "node:test";
import assert from "node:assert/strict";
import {createReactionTrigger} from "../module/helpers/automation-events.mjs";
import {validateResolutionStateSerializable} from "../module/helpers/resolution-state.mjs";
import {createResolutionSocketEnvelope, MULTIPLAYER_MESSAGE_TYPES as MESSAGE} from "../module/helpers/multiplayer-authority.mjs";
import {createTestDocumentPersistenceAdapter} from "../module/adapters/test-persistence-adapter.mjs";
import {createTestResolutionTransportHub} from "../module/adapters/test-resolution-transport.mjs";
import {createTestPromptAdapter} from "../module/adapters/test-prompt-adapter.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {createMultiplayerActionCoordinator} from "../module/resolvers/multiplayer-action-coordinator.mjs";
import {foundryMovementIntentToStagedOptions} from "../module/adapters/foundry-v14-staged-movement-adapter.mjs";
import {foundryBeforeStepReaction} from "../module/adapters/foundry-v14-reaction-services.mjs";
import {rollModesFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {createMovementResolutionHost} from "../module/resolvers/movement-pipeline-resolver.mjs";
import {createTokenGridFootprint} from "../module/helpers/grid-footprints.mjs";
import {executeRollRequest} from "../module/resolvers/roll-provider-resolver.mjs";
import {movementTransitionRelations} from "../module/helpers/movement-transition.mjs";
import {isStagedMovementWrite, movementUpdatesMatch, stagedMovementPersistence} from "../module/adapters/foundry-v14-staged-movement-commit.mjs";
import {createFoundryV14DocumentPersistenceAdapter} from "../module/adapters/foundry-v14-persistence-adapter.mjs";
import {onFoundryV14MoveToken} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createFoundryV14TacticalGridAdapter} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {captureMovementQA, largeHexLayout, verifyMovementQA, verifyPendingMovementQA} from "../module/tests/quench/qa-helpers.mjs";

const users = [{id: "gm", isGM: true, active: true}, {id: "mover-user", active: true}, {id: "reactor-user", active: true}];
function actor(id, owner) {
  return {id, uuid: `Actor.${id}`, effects: [], system: {traits: {size: "medium"}, defenses: {ac: {value: 12}},
    resources: {movement: {value: 30, max: 30}, reaction: {value: 1, max: 1}, health: {value: 20, max: 20}}, pools: []},
  toObject() {return {system: structuredClone(this.system)};},
  getStatistic(domains) {
    const domain = [domains].flat()[0];
    return domain.startsWith("attack") ? {totalModifier: 4, trace: {domain}} : null;
  },
  testUserPermission(user) {return user.isGM || user.id === owner;}};
}
function squareGrid() {
  return {type: 1, isSquare: true, isHexagonal: false, isGridless: false, distance: 5, units: "ft", size: 50, sizeX: 50, sizeY: 50,
    getOffset(p) {return {i: Math.floor(p.x / 50), j: Math.floor(p.y / 50)};},
    getCenterPoint(p) {return {x: (p.i + 0.5) * 50, y: (p.j + 0.5) * 50};},
    getVertices(p) {return [{x: p.i*50,y:p.j*50},{x:(p.i+1)*50,y:p.j*50},{x:(p.i+1)*50,y:(p.j+1)*50},{x:p.i*50,y:(p.j+1)*50}];}};
}
function token(id, actor, scene, x, y, size="medium") {
  const width = size === "large" ? 2 : 1;
  const result = {id, uuid: `Scene.${scene.id}.Token.${id}`, documentName: "Token", parent: scene, actor,
    x, y, width, height: width, depth: 1, elevation: 0, shape: 0, disposition: 1,
    toObject() {return Object.fromEntries(["x", "y", "width", "height", "depth", "elevation", "shape"].map(key => [key,this[key]]));},
    getOccupiedGridSpaceOffsets(data) {
      const p = data ?? this, base = scene.grid.getOffset(p);
      return Array.from({length: p.width * p.height}, (_,i) => ({i: base.i+i%p.width,j: base.j+Math.floor(i/p.width)}));
    },
    getCompleteMovementPath(points) {return points;},
    testUserPermission(user) {return actor.testUserPermission(user);}};
  actor.system.traits.size = size;
  scene.tokens.set(id, result);
  return result;
}
function reactionDefinition({stop=false, targetChoice=null, weapon=null, ranged=false, range=null}={}) {
  return {schemaVersion: 1, id: "reaction:leave", label: "Movement reaction",
    costs: {allOf: [{capability: "reaction", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    range: range ?? {type: "reach", distance: {value: 5, unit: "ft"}},
    attack: {type: ranged ? "ranged" : "melee", statistic: "weapon", defenseKey: "ac", ...(weapon ? {weapon} : {})},
    damage: [{id: "weapon", expression: {type: "constant", value: 6}, damageType: "slashing", provenance: "weapon-base"}],
    ...(targetChoice ? {targetChoice} : {}),
    ...(stop ? {effects: [{id: "test-stop", type: "condition", conditionId: "prone", metadata: {testMovementStop: true}}]} : {})};
}
function fixture({reaction=true, decision="decline", roll=10, stop=false, auto=true, size="medium", failOn=null, fields=false, count=1, hex=false,
  observerId=i => `observer${i}`, targetChoice=null, weapon=null, moverRoll=null, ranged=false, range=null}={}) {
  const mover = actor("mover", "mover-user"), reactors = Array.from({length: count}, (_,i) => actor(`reactor${i}`, "reactor-user"));
  const scene = {id: "scene", uuid: "Scene.scene", grid: squareGrid(), tokens: new Map(),
    dimensions: {sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 1000, columns: 20, rows: 20}};
  const movingToken = token("mover-token", mover, scene, 0, 50, size);
  if (hex) {
    Object.assign(scene.grid, {type: 2, isSquare: false, isHexagonal: true, columns: false, even: false,
      offsetToCube: p => ({q:p.i,r:p.j,s:-p.i-p.j}), cubeToOffset: p => ({i:p.q,j:p.r})});
    movingToken.getOccupiedGridSpaceOffsets = function(data) {
      const p = data ?? this, base = scene.grid.getOffset(p);
      return size === "large" ? [base, {i:base.i+1,j:base.j}, {i:base.i,j:base.j+1}] : [base];
    };
  }
  const reactorTokens = reactors.map((a,i) => token(`reactor-token${i}`, a, scene, 0, 0));
  const gameUsers = new Map(users.map(u => [u.id, {...u}])); gameUsers.activeGM = gameUsers.get("gm");
  const definition = reactionDefinition({stop, targetChoice, weapon, ranged, range});
  const game = {user: gameUsers.get("gm"), users: gameUsers, scenes: new Map([[scene.id, scene]]),
    settings: {get() {return fields ? "fields" : "distance";}}, wildpath: {reactionServices: () => ({
      movement: {observers: reactorTokens.map((token,i) => ({id: observerId(i), token, reachFields: 1, context: {hostile: true}})),
        validate: () => stop && mover.effects.some(e => e.flags?.wildpath?.conditionEffect?.metadata?.testMovementStop)
          ? {decision: "stop", reason: "Test effect prevents remaining traversal."} : {decision: "continue"}},
      reactions: {triggers: reaction ? reactors.map((a,i) => createReactionTrigger({id: `leave${i}`,
        event: "movement.transition-proposed", match: {phase: "interrupt"}, actorId: a.id, tokenId: reactorTokens[i].id,
        action: definition, actionId: definition.id,
        predicate: {all: [{equals: {path: "event.data.movementKind", value: "voluntary"}},
          {equals: {path: `event.data.relations.${observerId(i)}.leavesReach`, value: true}},
          {equals: {path: `event.data.relations.${observerId(i)}.context.hostile`, value: true}}]}})) : []}
    })}};
  const persistence = createTestDocumentPersistenceAdapter({actors: [mover, ...reactors], failOn});
  const hub = createTestResolutionTransportHub({users});
  const transports = Object.fromEntries(users.map(user => [user.id, hub.createEndpoint({userId: user.id})]));
  const gm = createMultiplayerActionCoordinator({userId: "gm", users, activeGMUserId: "gm", transport: transports.gm,
    actionIntentResolver: ({intent, envelope}) => foundryMovementIntentToStagedOptions({intent,
      resolutionId: envelope.resolutionId, senderUserId: envelope.senderUserId, game, persistencePort: persistence})});
  // The mover's own rolls (`moverRoll`: its Concentration check), else it rolls nothing.
  const player = createMultiplayerActionCoordinator({userId: "mover-user", users, activeGMUserId: "gm", transport: transports["mover-user"],
    ...(moverRoll ? {rollProviders: [createTestRollProvider({result: {total: moverRoll, natural: moverRoll}})]} : {})});
  const reactorClient = createMultiplayerActionCoordinator({userId: "reactor-user", users, activeGMUserId: "gm", transport: transports["reactor-user"],
    promptPorts: [createTestPromptAdapter({queue: Array.from({length: count}, () => request => ({decision,
      ...(decision === "use" ? {candidateId: request.payload.candidates[0].id} : {})}))})],
    rollProviders: [createTestRollProvider({result: {total: roll + 4, natural: roll}})]});
  gm.register(); player.register(); if (auto) reactorClient.register();
  const intent = {resolutionKind: "movement", resolutionId: "resolution:movement", intentId: "intent:movement", movementId: "movement",
    sceneRef: scene.uuid, tokenRef: movingToken.uuid, origin: movingToken.toObject(true),
    waypoints: [50,100,150].map(x => ({...movingToken.toObject(true),x})), movementKind: "voluntary", movementMode: "walk"};
  return {mover, reactors, movingToken, reactorTokens, game, persistence, gm, player, reactorClient, hub, transports, intent,
    start: async () => {await player.declareActionIntent(intent);
      assert.ok(gm.getRecord(intent.resolutionId), JSON.stringify(hub.messages.at(-1)?.payload));},
    record: () => gm.getRecord(intent.resolutionId)};
}
const diagnostic = state => JSON.stringify({status: state?.status, errors: state?.errors,
  pending: state?.pendingRequests?.map(r => ({id:r.id,type:r.type})),
  child: state?.metadata?.activeChildResolution ? JSON.parse(diagnostic(state.metadata.activeChildResolution)) : null}, null, 2);

for (const size of ["medium", "large"]) test(`ordered ${size} square movement commits once without reactions`, async () => {
  const f = fixture({reaction: false, size}); await f.start();
  const state = f.record()?.state;
  assert.equal(state?.status, "completed", diagnostic(state));
  assert.equal(state.results.movement.completedTransitionCount, 3);
  assert.equal(state.input.movement.evaluation.footprints[0].fields.length, size === "large" ? 4 : 1);
  assert.equal(f.movingToken.x, 150);
  assert.equal(f.mover.system.resources.movement.value, 15);
  assert.equal(f.persistence.operations.filter(o => o.type === "updateDocument").length, 1);
  assert.equal(validateResolutionStateSerializable(state).ok, true);
  const result = f.hub.messages.find(m => m.messageType === MESSAGE.RESOLUTION_RESULT);
  assert.equal(result.payload.result.outcomes.movement.committed, true);
});

test("a movement window names its mover, never a hidden one: an Opportunity Attack's prompt says who is moving", async () => {
  for (const hidden of [false, true]) {
    // The staged host: the line its reactor's client receives.
    const f = fixture(); Object.assign(f.movingToken, {name: "QA8 Goblin", hidden}); await f.start();
    const request = f.hub.messages.find(m => m.messageType === MESSAGE.PENDING_REQUEST).payload.request.payload;
    assert.equal(request.label, "WILDPATH.REACTIONS.Event.Move");
    assert.deepEqual(request.labelData, {name: hidden ? "WILDPATH.REACTIONS.Event.Someone" : "QA8 Goblin"});
    // A native drag's before-step window.
    const scene = f.movingToken.parent, adapter = createFoundryV14TacticalGridAdapter({scene});
    const at = x => adapter.tokenToFootprint(f.movingToken, {position: {...f.movingToken.toObject(true), x}}).footprint;
    const {event} = foundryBeforeStepReaction({game: f.game, scene, token: f.movingToken, supplied: f.game.wildpath.reactionServices(),
      eventId: "event:step", movement: {movementId: "drag", movementKind: "voluntary", movementMode: "walk"},
      step: {transitionIndex: 0, previous: at(0), proposed: at(50), transition: {}, cumulativeCost: 5}});
    assert.equal(event.source.name, hidden ? undefined : "QA8 Goblin");
  }
});

test("declining a leave-reach window keeps ordered movement and consumes no reaction", async () => {
  const f = fixture(); await f.start();
  assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
  assert.equal(f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST).length, 1);
  assert.equal(f.reactors[0].system.resources.reaction.value, 1);
  assert.equal(f.mover.system.resources.movement.value, 15);
});

for (const [name,roll,hp] of [["miss",2,20],["hit",10,14]]) test(`nested reaction ${name} uses logical footprint and normal action commit`, async () => {
  const f = fixture({decision: "use", roll}); await f.start();
  const state = f.record()?.state;
  assert.equal(state?.status, "completed", diagnostic(state) + JSON.stringify(f.hub.messages.map(m => ({type:m.messageType,to:m.recipientUserId,code:m.payload.code,reason:m.payload.reason}))));
  assert.equal(f.mover.system.resources.health.value, hp);
  assert.equal(f.mover.system.resources.movement.value, 15);
  assert.equal(f.reactors[0].system.resources.reaction.value, 0);
  const requests = f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST);
  assert.deepEqual(requests.map(m => m.recipientUserId), ["reactor-user","reactor-user"]);
  assert.notEqual(requests[1].resolutionId, state.id);
});

test("a movement reaction honours targetChoice: itself with \"self\"; a target its step can't name fails explicitly", async () => {
  const self = fixture({decision: "use", targetChoice: {from: "self"}}); await self.start();
  assert.equal(self.record()?.state.status, "completed", diagnostic(self.record()?.state));
  assert.deepEqual([self.reactors[0].system.resources.health.value, self.mover.system.resources.health.value], [14, 20]);
  for ( const from of ["trigger-target", "creatures"] ) {
    const f = fixture({decision: "use", targetChoice: {from, range: 30}}); await f.start();
    const state = f.record()?.state;
    // Malformed content, like an invalid footprint: the resolution fails before anything moves or is spent.
    assert.equal(state?.status, "failed", diagnostic(state));
    assert.match(state.errors[0].reason, new RegExp(`targetChoice.from "${from}"`));
    assert.deepEqual([f.movingToken.x, f.mover.system.resources.health.value, f.reactors[0].system.resources.reaction.value], [0, 20, 1], from);
  }
});

test("an Opportunity Attack with a bound weapon carries its binding's key, as a declared attack does (wave E B6)", async () => {
  for ( const suppressed of [false, true] ) {
    const f = fixture({decision: "use", auto: false, weapon: {category: "martial", melee: true}});
    // The reactor's Opportunity Attack is granted by its sword, which carries a binding (an attuned one, then not).
    const definition = f.game.wildpath.reactionServices().reactions.triggers[0].reaction.action;
    f.reactors[0].items = [{id: "sword", type: "gear", system: {active: true}, effects: [{flags: {wildpath: {enchantment: {key: "slayer"}}},
      disabled: false, isSuppressed: suppressed}]},
      {id: "sword-strike", type: "action", flags: {wildpath: {grantedBy: "sword"}}, system: {active: true, definition}, effects: []}];
    // The reactor's client, which rolls the child's attack while the authority holds it as the parent's active child.
    let attack;
    const rolls = createTestRollProvider({result: {total: 14, natural: 10}});
    const execute = rolls.execute.bind(rolls);
    rolls.execute = async request => {
      attack ??= f.record()?.state.metadata.activeChildResolution?.input?.attack;
      return execute(request);
    };
    createMultiplayerActionCoordinator({userId: "reactor-user", users, activeGMUserId: "gm", transport: f.transports["reactor-user"],
      promptPorts: [createTestPromptAdapter({queue: [request => ({decision: "use", candidateId: request.payload.candidates[0].id})]})],
      rollProviders: [rolls]}).register();
    await f.start();
    assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
    assert.equal(f.mover.system.resources.health.value, 14, "the attack hit");
    assert.deepEqual(attack?.enchantments, suppressed ? undefined : ["slayer"], suppressed ? "a suppressed binding: none" : "its key");
    assert.equal(attack?.weaponId, "sword", "its weapon, for its events' weapon:<id>");
    assert.ok(attack.itemIds.includes("sword"), "and its item:<id>");
  }
});

test("an Opportunity Attack carries its creature's d20 floor (Trance of Order), as a declared attack does", async () => {
  const f = fixture({decision: "use", auto: false});
  f.reactors[0].getRollOutcomes = domains => (domains.includes("attack") ? [{outcome: "minimum-natural", threshold: 10}] : []);
  let request;
  const rolls = createTestRollProvider({result: {total: 14, natural: 10}});
  const execute = rolls.execute.bind(rolls);
  rolls.execute = async entry => { request ??= entry; return execute(entry); };
  createMultiplayerActionCoordinator({userId: "reactor-user", users, activeGMUserId: "gm", transport: f.transports["reactor-user"],
    promptPorts: [createTestPromptAdapter({queue: [entry => ({decision: "use", candidateId: entry.payload.candidates[0].id})]})],
    rollProviders: [rolls]}).register();
  await f.start();
  assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
  assert.deepEqual([request?.expected?.naturalMinimum, request?.definition?.dice?.[0]?.modifiers], [10, ["min10"]]);
});

test("an Opportunity Attack's critical range, ignored Resistances and its mover's own bonus see the attack, as a declared attack's do", async () => {
  const f = fixture({decision: "use", auto: false});
  const [reactor] = f.reactors;
  const seen = {};
  reactor.getRollOutcomes = (domains, {context={}}={}) => {
    if ( domains.includes("attack") ) return (context.tags?.includes("melee") ? [{outcome: "critical-range", threshold: 19}] : []);
    return (domains.includes("damage") && context.attack?.adjacent) ? [{outcome: "ignore-resistance", damageTypes: ["slashing"]}] : [];
  };
  const own = f.mover.getStatistic;
  f.mover.getStatistic = function(domain, options) {
    if ( domain === "attacked" ) Object.assign(seen, options);
    return own.call(this, domain, options);
  };
  let input;
  const rolls = createTestRollProvider({result: {total: 14, natural: 10}});
  const execute = rolls.execute.bind(rolls);
  rolls.execute = async request => { input ??= f.record()?.state.metadata.activeChildResolution?.input; return execute(request); };
  createMultiplayerActionCoordinator({userId: "reactor-user", users, activeGMUserId: "gm", transport: f.transports["reactor-user"],
    promptPorts: [createTestPromptAdapter({queue: [entry => ({decision: "use", candidateId: entry.payload.candidates[0].id})]})],
    rollProviders: [rolls]}).register();
  await f.start();
  assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
  assert.equal(input.attack.policy.criticalHitThreshold, 19);
  assert.deepEqual(input.attack.bonusByTarget, {"mover-token": 4});
  assert.deepEqual(input.durability.adjustments, {ignoresResistance: ["slashing"]});
  assert.deepEqual([seen.auras, seen.context.attack.opportunity, seen.tags.includes("melee")], [true, true, true]);
});

test("a ranged reaction attack beside a hostile creature that sees its reactor has close combat's Disadvantage, as an Action's own does", async () => {
  // Every creature's own close-combat rule (documents/actor.mjs), loaded with only the globals importing it needs.
  const saved = {Actor: globalThis.Actor, foundry: globalThis.foundry};
  globalThis.Actor = class {};
  globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => !Object.keys(value).length}};
  const {CLOSE_COMBAT} = await import("../module/documents/actor.mjs").finally(() => Object.assign(globalThis, saved));
  const rollMode = async ({hostile=true, lifted=false, far=false}={}) => {
    const f = fixture({decision: "use", auto: false, ranged: true});
    const reactor = f.reactors[0];
    // `far`: the mover starts 15 ft off, walks up beside the reactor and leaves from there, its document still at its origin.
    if ( far ) {
      f.movingToken.x = 150;
      Object.assign(f.intent, {origin: f.movingToken.toObject(true), waypoints: [100, 50, 100].map(x => ({...f.movingToken.toObject(true), x}))});
    }
    // Its Scene's Tokens as a Foundry collection iterates them, lit (no Token vision); the mover beside the reactor as it
    // starts to move.
    const scene = Object.assign(f.movingToken.parent, {tokenVision: false});
    scene.tokens = Object.assign(new Map(scene.tokens), {[Symbol.iterator]() { return this.values(); }});
    if ( hostile ) f.movingToken.disposition = -1;
    reactor.getRollModes = (domains, {context={}}={}) => rollModesFromRuleElements([{ruleElements: [CLOSE_COMBAT], source: {uuid: "Item.rule"}}],
      {domains, context: {actor: reactor, conditions: [], ...context}});
    // 2024 Sharpshooter's lift for a ranged weapon attack, by the attack's tags.
    const own = reactor.getStatistic;
    reactor.getStatistic = (domain, options={}) => ((domain === "enemyNear.ignored")
      ? {totalModifier: (lifted && (options.tags ?? []).includes("ranged")) ? 1 : 0} : own.call(reactor, domain, options));
    let attack;
    const rolls = createTestRollProvider({result: {total: 14, natural: 10}});
    const execute = rolls.execute.bind(rolls);
    rolls.execute = async request => {
      attack ??= f.record()?.state.metadata.activeChildResolution?.input?.attack;
      return execute(request);
    };
    createMultiplayerActionCoordinator({userId: "reactor-user", users, activeGMUserId: "gm", transport: f.transports["reactor-user"],
      promptPorts: [createTestPromptAdapter({queue: [request => ({decision: "use", candidateId: request.payload.candidates[0].id})]})],
      rollProviders: [rolls]}).register();
    await f.start();
    assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
    return attack?.rollMode;
  };
  assert.equal(await rollMode(), "disadvantage", "its hostile mover beside it");
  assert.equal(await rollMode({hostile: false}), "normal", "a mover of its own side");
  assert.equal(await rollMode({lifted: true}), "normal", "its rules lift it for this attack");
  assert.equal(await rollMode({far: true}), "disadvantage", "its mover beside it at the step it leaves from, not where it started");
});

test("a reaction's weapon attack is hindered underwater, and beyond its normal range refused, as an Action's own is", async () => {
  const attacked = async ({tags={underwater: true}, swims=false, ...own}={}) => {
    const f = fixture({decision: "use", auto: false, ...own, weapon: {category: "martial"}});
    const [reactor] = f.reactors;
    f.movingToken.parent.flags = {wildpath: {environment: tags}};
    if ( swims ) reactor.getGrantedMovement = () => [{mode: "swim", distance: 30}];
    let context;
    reactor.getRollModes = (_domains, options={}) => { context ??= options.context?.attack; return []; };
    createMultiplayerActionCoordinator({userId: "reactor-user", users, activeGMUserId: "gm", transport: f.transports["reactor-user"],
      promptPorts: [createTestPromptAdapter({queue: [request => ({decision: "use", candidateId: request.payload.candidates[0].id})]})],
      rollProviders: [createTestRollProvider({result: {total: 14, natural: 10}})]}).register();
    await f.start();
    return [context?.hinderedUnderwater === true, f.mover.system.resources.health.value < 20];
  };
  assert.deepEqual(await attacked(), [true, true]);
  assert.deepEqual(await attacked({swims: true}), [false, true]);
  assert.deepEqual(await attacked({tags: {water: true}}), [false, true], "wading");
  // Its mover 5 ft away, beyond a normal range of 2 ft.
  const shot = {ranged: true, range: {type: "ranged", normal: {value: 2, unit: "ft"}, long: {value: 60, unit: "ft"}}};
  assert.deepEqual(await attacked(shot), [true, false], "nothing is hit");
  assert.deepEqual(await attacked({...shot, tags: {water: true}}), [false, true]);
});

test("a summon's Opportunity Attack sees what its mover has from its summoner (Bestial Fury on Hunter's Mark), as a declared attack does", async t => {
  const previous = globalThis.fromUuidSync;
  t.after(() => { globalThis.fromUuidSync = previous; });
  const f = fixture({decision: "use", auto: false});
  const ranger = actor("ranger", "reactor-user");
  globalThis.fromUuidSync = uuid => ((uuid === ranger.uuid) ? ranger : null);
  f.reactorTokens[0].flags = {wildpath: {summon: {casterUuid: ranger.uuid, kind: "summon"}}};
  f.mover.effects.push({id: "mark", statuses: new Set(["hunters-mark"]), flags: {wildpath: {conditionEffect: {sourceRef: ranger.uuid}}}});
  let seen;
  f.reactors[0].getExtraDamage = (_domains, {context}) => { seen = context.attack.fromSummoner; return []; };
  createMultiplayerActionCoordinator({userId: "reactor-user", users, activeGMUserId: "gm", transport: f.transports["reactor-user"],
    promptPorts: [createTestPromptAdapter({queue: [request => ({decision: "use", candidateId: request.payload.candidates[0].id})]})],
    rollProviders: [createTestRollProvider({result: {total: 14, natural: 10}})]}).register();
  await f.start();
  assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
  assert.deepEqual(seen, {"hunters-mark": true});
});

test("an Opportunity Attack sees its mover as its target (related) and the combat's round and turns, as a declared attack does", async () => {
  // The reactor's rules: Advantage against a Frightened target, and in round 1 against one that hasn't acted (each alone).
  const advantage = predicate => [{schemaVersion: 1, id: "rule", type: "RollMode", predicate, data: {domains: ["attack"], mode: "advantage"}}];
  const frenzy = advantage({related: {creature: "target", predicate: {hasCondition: "frightened"}}});
  const ambush = advantage({all: [{equals: {path: "attack.round", value: 1}}, {equals: {path: "attack.targetActed", value: false}}]});
  const rollMode = async (rules, {statuses=[], turns=null}={}) => {
    const f = fixture({decision: "use", auto: false});
    const reactor = f.reactors[0];
    f.mover.statuses = new Set(statuses);
    // As a creature's own (WildPathActor.getRollModes): its rules judged with it as `actor` and the attack's context.
    reactor.getRollModes = (domains, {context={}}={}) => rollModesFromRuleElements([{ruleElements: rules, source: {uuid: "Item.rule"}}],
      {domains, context: {actor: reactor, conditions: [], ...context}});
    if ( turns ) {
      const combatants = [{id: "c-reactor", tokenId: f.reactorTokens[0].id, sceneId: "scene"}, {id: "c-mover", tokenId: f.movingToken.id, sceneId: "scene"}];
      f.game.combats = [{id: "fight", started: true, round: 1, turn: 0, combatants,
        turns: turns === "mover-first" ? [...combatants].reverse() : combatants, ...(turns === "mover-first" ? {turn: 1} : {})}];
    }
    let attack;
    const rolls = createTestRollProvider({result: {total: 14, natural: 10}});
    const execute = rolls.execute.bind(rolls);
    rolls.execute = async request => {
      attack ??= f.record()?.state.metadata.activeChildResolution?.input?.attack;
      return execute(request);
    };
    createMultiplayerActionCoordinator({userId: "reactor-user", users, activeGMUserId: "gm", transport: f.transports["reactor-user"],
      promptPorts: [createTestPromptAdapter({queue: [request => ({decision: "use", candidateId: request.payload.candidates[0].id})]})],
      rollProviders: [rolls]}).register();
    await f.start();
    assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
    return attack?.rollMode;
  };
  assert.equal(await rollMode(frenzy, {statuses: ["frightened"]}), "advantage", "a Frightened mover");
  assert.equal(await rollMode(frenzy), "normal", "a mover that is not");
  assert.equal(await rollMode(ambush, {turns: "reactor-first"}), "advantage", "round 1, the mover still to act");
  assert.equal(await rollMode(ambush, {turns: "mover-first"}), "normal", "the mover acted this round");
  assert.equal(await rollMode(ambush), "normal", "outside combat");
});

test("an Opportunity Attack's damage makes its concentrating mover's Concentration check: a failure ends what it sustains on another creature", async () => {
  for ( const [roll, kept] of [[2, false], [15, true]] ) {
    const f = fixture({decision: "use", moverRoll: roll});
    // A creature off the Scene holds the condition the mover concentrates on (its Hold Person), so only the check's
    // commit reaches it.
    const held = actor("held", "gm");
    const paralyzed = {id: "paralyzed", type: "condition", name: "Paralyzed", system: {type: "paralyzed", level: null},
      flags: {wildpath: {conditionEffect: {conditionId: "paralyzed", sourceRef: "token:mover-token",
        concentration: {required: true, sourceRef: "token:mover-token", breakRemovesEffect: true}}}}};
    held.effects = [{...paralyzed, parent: held, toObject: () => structuredClone(paralyzed)}];
    f.game.actors = [held];
    await f.start();
    const state = f.record()?.state;
    assert.equal(state?.status, "completed", diagnostic(state));
    assert.equal(f.mover.system.resources.health.value, 14, "the attack hit for 6");
    const check = f.hub.messages.find(m => (m.messageType === MESSAGE.PENDING_REQUEST)
      && (m.payload?.request?.payload?.rollRequest?.metadata?.rollKind === "concentration"));
    assert.equal(check?.recipientUserId, "mover-user", "the mover's player rolls its check");
    assert.equal(held.effects.length, kept ? 1 : 0, kept ? "a 15 keeps it" : "a 2 against DC 10 ends it");
  }
});

test("child effect stops the suffix and charges only the completed prefix", async () => {
  const f = fixture({decision: "use", stop: true}); await f.start();
  const state = f.record()?.state;
  assert.equal(state?.status, "completed", diagnostic(state));
  assert.equal(state.results.movement.stopped, true);
  assert.equal(state.results.movement.completedTransitionCount, 1);
  assert.equal(f.movingToken.x, 50);
  assert.equal(f.mover.system.resources.movement.value, 25);
  assert.equal(f.reactors[0].system.resources.reaction.value, 0);
});

test("Large hex traversal retains its three-field footprint and field measurement", async () => {
  const f = fixture({reaction:false, size:"large", hex:true, fields:true}); await f.start();
  const state = f.record().state;
  assert.equal(state.status, "completed", diagnostic(state));
  assert.equal(state.input.movement.evaluation.footprints[0].fields.length, 3);
  assert.equal(state.results.movement.cumulativeCost, 3);
  assert.equal(f.mover.system.resources.movement.value, 15);
});

test("entering reach does not trigger the configured leave rule", async () => {
  const f = fixture(); f.movingToken.x = 150; f.intent.origin = f.movingToken.toObject(true);
  f.intent.waypoints = [100,50,0].map(x => ({...f.intent.origin,x}));
  await f.start();
  assert.equal(f.record().state.status, "completed", diagnostic(f.record().state));
  assert.equal(f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST).length, 0);
});

test("a reactor without payable reaction has no executable candidate", async () => {
  const f = fixture(); f.reactors[0].system.resources.reaction.value = 0; await f.start();
  assert.equal(f.record().state.status, "completed");
  assert.equal(f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST).length, 0);
});

test("an Opportunity Attack that would drop the mover to 0 spends what keeps it up", async () => {
  const f = fixture({decision: "use", roll: 10});
  Object.assign(f.mover.system, {resources: {...f.mover.system.resources, health: {value: 5, max: 20}}, pools: [{id: "endurance", value: 1, max: 1}]});
  f.mover.items = [{id: "endurance", type: "feature", name: "Endurance", system: {active: true, ruleElements: [{type: "Trigger",
    data: {event: "health.zero", zeroHp: {mode: "set", hitPoints: 1, pool: "endurance"}}}]}}];
  await f.start();
  assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
  assert.deepEqual([f.mover.system.resources.health.value, f.mover.system.pools[0].value], [1, 0]);
});

test("two reactors use the existing ordered groups and each pays once", async () => {
  const f = fixture({decision:"use", count:2}); await f.start();
  assert.equal(f.record().state.status, "completed", diagnostic(f.record().state));
  assert.deepEqual(f.reactors.map(a => a.system.resources.reaction.value), [0,0]);
  assert.equal(f.mover.system.resources.health.value, 8);
  assert.equal(f.mover.system.resources.movement.value, 15);
  assert.equal(f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST).length, 4);
});

function response(request, value, senderUserId="reactor-user") {
  return createResolutionSocketEnvelope({messageType: MESSAGE.REQUEST_RESPONSE, senderUserId, recipientUserId:"gm",
    resolutionId:request.resolutionId, requestId:request.requestId,
    payload:{response:{resolutionId:request.resolutionId, requestId:request.requestId, type:request.payload.request.type,value}}});
}
const pending = f => f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST).at(-1);

function liveQAProofFixture(options={}) {
  const f = fixture({auto:false,observerId:() => "qaReactor",...options});
  f.mover.system.resources.health.value = 30;
  const adapter = createFoundryV14TacticalGridAdapter({scene:f.movingToken.parent});
  const capture = () => captureMovementQA(f.record().state,f.movingToken.toObject(),
    adapter.tokenToFootprint(f.movingToken).footprint);
  const proof = (prepared, pending, children=[]) => ({state:f.record().state,prepared,pending,children,
    after:{x:f.movingToken.x,y:f.movingToken.y,movement:f.mover.system.resources.movement.value,
      reaction:f.reactors[0].system.resources.reaction.value,hp:f.mover.system.resources.health.value,
      footprint:adapter.tokenToFootprint(f.movingToken).footprint}});
  return {...f,adapter,capture,proof};
}

for (const mode of ["miss","hit","stop"]) test(`live QA ${mode} rejects missing, rendered-origin and proposed child footprints`, async () => {
  const f = liveQAProofFixture({stop:mode === "stop"});
  const prepared = {mode,resolutionId:f.intent.resolutionId,moverTokenId:f.movingToken.id,
    origin:f.intent.origin,route:f.intent.waypoints};
  await f.start();
  const paused = f.capture();
  assert.equal(verifyPendingMovementQA(paused,prepared),true);
  const choice = pending(f);
  await f.gm.handleEnvelope(response(choice,{decision:"use",candidateId:choice.payload.request.payload.candidates[0].id}));
  const child = f.capture(), rollRequest = pending(f);
  const rolled = await executeRollRequest({request:rollRequest.payload.request.payload.rollRequest,
    providers:[createTestRollProvider({result:{total:mode === "miss" ? 6 : 14,natural:mode === "miss" ? 2 : 10}})]});
  assert.equal(rolled.ok,true);
  await f.gm.handleEnvelope(response(rollRequest,rolled.result));
  const proof = f.proof(prepared,paused,[child]);
  assert.equal(verifyMovementQA(proof),true);
  assert.throws(() => verifyMovementQA({...proof,children:[]}),/Missing reaction child footprint/);
  assert.throws(() => verifyMovementQA({...proof,pending:null}),/Missing matching interruption/);
  for (const wrong of [child.origin,child.event.data.proposed]) {
    const changed = structuredClone(child);
    changed.child.targetFootprints[0].footprint = wrong;
    assert.throws(() => verifyMovementQA({...proof,children:[changed]}),/last-completed logical footprint/);
  }
});

test("live QA Large hex decline proves full footprints, pre-transition discovery, resume and payment", async () => {
  const f = liveQAProofFixture({size:"large",hex:true});
  const layout = largeHexLayout(f.adapter,f.movingToken,f.reactorTokens[0]);
  Object.assign(f.reactorTokens[0],layout.reactorPosition);
  f.intent.waypoints = layout.route.map(p => ({...f.intent.origin,...p}));
  const prepared = {mode:"decline",variant:"large-hex-decline",resolutionId:f.intent.resolutionId,
    moverTokenId:f.movingToken.id,origin:f.intent.origin,route:layout.route};
  await f.start();
  const paused = f.capture();
  assert.equal(verifyPendingMovementQA(paused,prepared),true);
  assert.equal(f.persistence.operations.length,0,"Discovery precedes position/payment commit");
  const invalidPending = [
    p => {p.logical.topology = "square";},
    p => {p.event.data.proposed.fields.pop();},
    p => {p.event.data.relations.qaReactor.leavesReach = false;},
    p => {p.event.phase = "after";},
    p => {p.window.timing = "after-transition";},
    p => {p.window.offeredCandidateIds = [];},
    p => {p.cursor.completedTransitionCount = 2;},
    p => {p.renderedPosition.x++;}
  ];
  for (const change of invalidPending) {
    const modified = structuredClone(paused); change(modified);
    assert.throws(() => verifyPendingMovementQA(modified,prepared));
  }
  await f.gm.handleEnvelope(response(pending(f),{decision:"decline"}));
  const proof = f.proof(prepared,paused);
  assert.equal(verifyMovementQA(proof),true);
  assert.equal(f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST).length,1);
  assert.equal(f.record().knownResolutionIds.size,1,"Decline creates no child resolution");
  for (const change of [
    p => {p.after.movement = 20;},
    p => {p.after.reaction = 0;},
    p => {p.after.x = p.prepared.origin.x;},
    p => {p.after.footprint = p.pending.origin;},
    p => {p.state.results.movementOutcome.completedTransitionCount = 2;},
    p => {p.state.metadata.reactionWindows.find(w => w.offeredCandidateIds.length).declinedCandidateIds = [];}
  ]) {
    const modified = structuredClone(proof); change(modified);
    assert.throws(() => verifyMovementQA(modified));
  }
  // Field collection order is not geometry; retain the full three-field set.
  const reordered = structuredClone(proof); reordered.after.footprint.fields.reverse();
  assert.equal(verifyMovementQA(reordered),true);
});
test("wrong, duplicate and stale choice/roll responses cannot execute or spend twice", async () => {
  const f = fixture({auto:false}); await f.start();
  const choice = pending(f), value = {decision:"use",candidateId:choice.payload.request.payload.candidates[0].id};
  assert.equal(f.record().state.results.movement.completedTransitionCount, 1);
  assert.equal(f.record().state.results.proposedMovement.data.transitionIndex, 1);
  assert.equal(f.movingToken.x, 0); assert.equal(f.persistence.operations.length, 0);
  assert.equal((await f.gm.handleEnvelope(response(choice,value,"mover-user"))).code,"WRONG_USER");
  const accepted = response(choice,value); await f.gm.handleEnvelope(accepted);
  const rollRequest = pending(f);
  assert.equal(rollRequest.recipientUserId,"reactor-user");
  assert.notEqual(rollRequest.resolutionId, f.intent.resolutionId);
  const child = f.record().state.metadata.activeChildResolution;
  assert.equal(child.input.context.spatial.targetFootprints[0].footprint.anchor.x, 1);
  assert.equal(validateResolutionStateSerializable(child).ok,true);
  const rolled = await executeRollRequest({request:rollRequest.payload.request.payload.rollRequest,
    providers:[createTestRollProvider({total:14,natural:10})]});
  assert.equal(rolled.ok,true);
  const rollValue = rolled.result;
  assert.equal((await f.gm.handleEnvelope(response(rollRequest,rollValue,"mover-user"))).code,"WRONG_USER");
  const stale = response(rollRequest,rollValue);
  stale.requestId = "stale-request"; stale.payload.response.requestId = "stale-request";
  assert.equal((await f.gm.handleEnvelope(stale)).ok,false);
  await f.gm.handleEnvelope(response(rollRequest,rollValue));
  assert.equal(f.record().state.status,"completed",diagnostic(f.record().state));
  const operations = f.persistence.operations.length;
  assert.equal((await f.gm.handleEnvelope({...accepted,messageId:"duplicate-choice"})).code,"DUPLICATE_REQUEST_RESPONSE");
  assert.equal((await f.gm.handleEnvelope(response(rollRequest,rollValue))).code,"DUPLICATE_REQUEST_RESPONSE");
  await f.player.declareActionIntent(f.intent);
  assert.equal(f.persistence.operations.length,operations);
  assert.equal(f.reactors[0].system.resources.reaction.value,0);
  assert.equal(f.mover.system.resources.movement.value,15);
});

test("source position changing during a pending window invalidates the stale route", async () => {
  const f = fixture({auto:false}); await f.start(); f.movingToken.x = 250;
  await f.gm.handleEnvelope(response(pending(f),{decision:"decline"}));
  assert.equal(f.record().state.status,"failed");
  assert.equal(f.persistence.operations.length,0);
  assert.equal(f.movingToken.x,250);
});

test("current movement resource is revalidated after the reaction window", async () => {
  const f = fixture({auto:false}); await f.start(); f.mover.system.resources.movement.value = 5;
  await f.gm.handleEnvelope(response(pending(f),{decision:"decline"}));
  assert.equal(f.record().state.status,"completed",diagnostic(f.record().state));
  assert.equal(f.movingToken.x,50);
  assert.equal(f.mover.system.resources.movement.value,0);
});

test("movement payment failure rolls back the final position", async () => {
  const f = fixture({reaction:false,failOn:o => o.type === "updateActor"}); await f.start();
  assert.equal(f.record().state.status,"failed");
  assert.equal(f.record().state.results.transaction.rolledBack,true);
  assert.equal(f.movingToken.x,0);
  assert.equal(f.mover.system.resources.movement.value,30);
  assert.deepEqual(f.persistence.operations.map(o => o.type),["updateDocument","updateActor","updateDocument"]);
});

test("position failure leaves movement resources untouched", async () => {
  const f = fixture({reaction:false,failOn:o => o.type === "updateDocument"}); await f.start();
  assert.equal(f.record().state.status,"failed");
  assert.equal(f.mover.system.resources.movement.value,30);
  assert.equal(f.movingToken.x,0);
  assert.equal(f.persistence.operations.length,1);
});

test("a movement intent requires ownership even when sourceUserId is forged", async () => {
  const f = fixture();
  await assert.rejects(foundryMovementIntentToStagedOptions({intent:{...f.intent,sourceUserId:"mover-user"},
    resolutionId:"unowned",senderUserId:"reactor-user",game:f.game,persistencePort:f.persistence}),/own/);
  assert.equal(f.persistence.operations.length,0);
});

test("a staged write bypass requires a locally registered exact document and position", async () => {
  const f = fixture(); const op = {wildpathStagedMovement:"forged"};
  assert.equal(isStagedMovementWrite(f.movingToken,op,{x:50,y:50}),false);
  let checked = false;
  const base = {...f.persistence,updateDocument: async input => {
    checked = true;
    assert.equal(isStagedMovementWrite(f.movingToken,input.operation,input.updates),true);
    assert.equal(isStagedMovementWrite(f.movingToken,input.operation,{x:999,y:50}),false);
    return f.persistence.updateDocument(input);
  }};
  const port = stagedMovementPersistence(base,f.movingToken,"test",() => true);
  await port.updateDocument({document:f.movingToken,updates:{x:50,y:50}});
  assert.equal(checked,true); assert.equal(isStagedMovementWrite(f.movingToken,op),false);
  await assert.rejects(stagedMovementPersistence(base,f.movingToken,"test",() => false)
    .updateDocument({document:f.movingToken,updates:{x:100,y:50}}),/authority/);
});

test("configured pool payment and custom step costs use the shared resource resolver", async () => {
  const f = fixture({reaction:false}); f.mover.system.pools.push({id:"stamina",value:10,max:10,label:"Stamina"});
  const base = f.game.wildpath.reactionServices;
  f.game.wildpath.reactionServices = context => {const services = base(context); return {...services,
    movement:{...services.movement,payment:{capability:"stamina",unit:"points",scale:1},
      evaluationOptions:{measurementMode:"fields",stepCostPolicy:() => 2}}};};
  await f.start();
  assert.equal(f.record().state.status,"completed",diagnostic(f.record().state));
  assert.equal(f.mover.system.pools[0].value,4);
  assert.equal(f.mover.system.resources.movement.value,30);
});

test("pure movement host rejects nonauthority commit and coalesces concurrent commit attempts", async () => {
  const mover = actor("test","mover-user"), document = {x:0,y:0};
  const persistence = createTestDocumentPersistenceAdapter();
  const host = createMovementResolutionHost({id:"pure-move",source:{actorRef:mover.uuid},
    path:{anchors:[{q:0,r:0},{q:1,r:0},{q:2,r:0}],topology:"hex",size:"large"},
    evaluationOptions:{measurementMode:"distance",grid:{distance:5,units:"ft"}},
    payment:{capability:"movement",unit:"movement",scale:1}},
  {actor:mover,document,documentRef:"Token.test",persistencePort:persistence,originalPosition:{x:0,y:0},
    readActorSystem:() => mover.system,positionUpdates:footprint => ({x:footprint.anchor.q,y:footprint.anchor.r}),
    validate:() => ({decision:"continue"})});
  const planned = host.plan({state:JSON.parse(JSON.stringify(host.state))});
  assert.equal(planned.state.status,"ready-to-commit"); assert.equal(persistence.operations.length,0);
  assert.equal((await host.execute({state:planned.state,authority:{canCommit:false}})).ok,false);
  const attempts = await Promise.all([1,2].map(() => host.execute({state:planned.state,authority:{canCommit:true}})));
  assert.equal(attempts.every(r => r.ok),true);
  assert.equal(persistence.operations.length,2); assert.equal(mover.system.resources.movement.value,20);
  assert.equal((await host.execute({state:attempts[0].state,authority:{canCommit:true}})).duplicate,true);
});

test("observer facts retain Large occupied fields and reject conflicting identities", () => {
  const from = createTokenGridFootprint({anchor:{x:0,y:0},size:"large",topology:"square"});
  const to = createTokenGridFootprint({anchor:{x:1,y:0},size:"large",topology:"square"});
  const observer = {id:"watcher",reachFields:1,footprint:createTokenGridFootprint({anchor:{x:2,y:1},size:"medium",topology:"square"})};
  const facts = movementTransitionRelations(from,to,[observer]).watcher;
  assert.equal(facts.before,1); assert.equal(facts.after,0); assert.equal(facts.leavesReach,false);
  assert.throws(() => movementTransitionRelations(from,to,[observer,observer]),/unique/);
});

test("distinct synthetic Actors sharing a base ID retain independent payment and damage", async () => {
  const f = fixture({decision:"use"});
  f.reactors[0].id = f.mover.id;
  f.reactors[0].uuid = `Scene.scene.Token.reactor-token0.Actor.${f.mover.id}`;
  const provider = f.game.wildpath.reactionServices;
  f.game.wildpath.reactionServices = context => {
    const services = provider(context);
    services.reactions.triggers[0].reaction.actorId = f.reactors[0].uuid;
    return services;
  };
  await f.start();
  assert.equal(f.record().state.status,"completed",diagnostic(f.record().state));
  assert.equal(f.mover.system.resources.health.value,14,JSON.stringify(f.record().state.results.reactions));
  assert.equal(f.mover.system.resources.reaction.value,1);
  assert.equal(f.reactors[0].system.resources.health.value,20);
  assert.equal(f.reactors[0].system.resources.reaction.value,0);
  assert.equal(f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST).every(m => m.recipientUserId === "reactor-user"),true);
});

test("partial Foundry position application is restored before reporting failure", async () => {
  const f = fixture(); let attempts = 0;
  const base = {...f.persistence,updateDocument:async input => {
    attempts++;
    if (attempts === 1) {f.movingToken.x = input.updates.x; return {ok:true};}
    return f.persistence.updateDocument(input);
  }};
  const port = stagedMovementPersistence(base,f.movingToken,"partial",() => true);
  await assert.rejects(port.updateDocument({document:f.movingToken,updates:{x:100,y:100}}),/did not persist/);
  assert.equal(f.movingToken.x,0); assert.equal(f.movingToken.y,50);
  assert.equal(attempts,2);
});

test("resources changing during the position write fail payment and restore position", async () => {
  const f = fixture({reaction:false}); const write = f.persistence.updateDocument;
  f.persistence.updateDocument = async input => {
    const result = await write(input);
    if (!input.metadata?.rollback) f.mover.system.resources.movement.value = 25;
    return result;
  };
  await f.start();
  assert.equal(f.record().state.status,"failed");
  assert.equal(f.record().state.results.transaction.rolledBack,true);
  assert.equal(f.movingToken.x,0);
  assert.equal(f.mover.system.resources.movement.value,25);
});

for (const change of ["grid","deletion","ownership"]) test(`${change} changes during a pending reaction invalidate the route`, async () => {
  const f = fixture({auto:false}); await f.start();
  if (change === "grid") f.movingToken.parent.grid.distance = 10;
  if (change === "deletion") f.movingToken.parent.tokens.delete(f.movingToken.id);
  if (change === "ownership") f.movingToken.testUserPermission = () => false;
  await f.gm.handleEnvelope(response(pending(f),{decision:"decline"}));
  assert.equal(f.record().state.status,"failed");
  assert.equal(f.persistence.operations.length,0);
});

test("another intent cannot replace a pending movement with the same resolution ID", async () => {
  const f = fixture({auto:false}); await f.start();
  const record = f.record();
  await f.player.declareActionIntent({...f.intent,intentId:"replacement-intent"});
  assert.equal(f.record(),record);
  assert.equal(f.hub.messages.at(-1).payload.code,"ACTION_INTENT_REJECTED");
  assert.equal(f.persistence.operations.length,0);
});

test("registered final position uses Foundry persistence and skips duplicate native approval/observation", async () => {
  const originals = {TokenDocument:globalThis.TokenDocument,game:globalThis.game};
  try {
    globalThis.TokenDocument = class {
      async _preUpdate(changes,operation) {return this._preUpdateMovement({destination:changes},operation);}
      async _preUpdateMovement() {}
    };
    const {default:TokenClass} = await import("../module/documents/token.mjs?staged-movement-test");
    const f = fixture(); globalThis.game = f.game;
    let approvals = 0, observations = 0;
    f.game.wildpath.movement = {prepareReactionCheckpoints:true,requestMovementApproval:() => {approvals++; throw new Error("Unexpected native approval");}};
    Object.setPrototypeOf(f.movingToken,TokenClass.prototype);
    f.movingToken.update = async function(changes,operation) {
      assert.equal(operation.movement[this.id].waypoints[0].action,"displace");
      assert.notEqual(await this._preUpdate(changes,operation,f.game.user),false);
      Object.assign(this,changes);
      const result = await onFoundryV14MoveToken(this,{id:"rendered"},operation,f.game.user,{game:f.game});
      if (!result.ignored) observations++;
      return this;
    };
    await stagedMovementPersistence(createFoundryV14DocumentPersistenceAdapter(),f.movingToken,"registered",() => true)
      .updateDocument({document:f.movingToken,updates:{x:100,y:50}});
    assert.equal(f.movingToken.x,100); assert.equal(approvals,0); assert.equal(observations,0);
  } finally {
    for (const [key,value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
});

for (const failurePolicy of ["continue","cancel-parent"]) test(`failed child cleans up through the existing ${failurePolicy} policy`, async () => {
  const f = fixture({decision:"use",failOn:operation => operation.type === "updateActor"
    && operation.updates["system.resources.reaction.value"] === 0});
  const provider = f.game.wildpath.reactionServices;
  f.game.wildpath.reactionServices = context => {
    const services = provider(context); services.reactions.failurePolicy = failurePolicy; return services;
  };
  await f.start();
  const state = f.record().state;
  assert.equal(state.status,"completed",diagnostic(state));
  assert.equal(state.metadata.activeChildResolution ?? null,null);
  assert.equal(state.results.reactions[0].childFailed,true);
  assert.equal(state.results.reactions[0].childOutcome.transaction.rolledBack,true);
  assert.equal(f.mover.system.resources.health.value,20);
  assert.equal(f.reactors[0].system.resources.reaction.value,1);
  assert.equal(f.movingToken.x,failurePolicy === "continue" ? 150 : 50);
  assert.equal(f.mover.system.resources.movement.value,failurePolicy === "continue" ? 15 : 25);
});

test("staged position verification accepts Foundry integer canonicalization of hex pixel noise", async () => {
  const f = fixture(); const planned = {x:600,y:260.00000000000006};
  let inFlight = null;
  const base = {...f.persistence,updateDocument:async input => {
    // Foundry cleans Token x/y as integer NumberFields; movement hooks see the cleaned destination.
    inFlight = isStagedMovementWrite(f.movingToken,input.operation,{x:600,y:260});
    Object.assign(f.movingToken,{x:Math.round(input.updates.x),y:Math.round(input.updates.y)});
    return {ok:true};
  }};
  await stagedMovementPersistence(base,f.movingToken,"hex-noise",() => true)
    .updateDocument({document:f.movingToken,updates:planned});
  assert.equal(inFlight,true,"the authorized in-flight destination accepts a floating-point-equivalent coordinate");
  assert.equal(f.movingToken.x,600); assert.equal(f.movingToken.y,260);
  assert.equal(isStagedMovementWrite(f.movingToken,{wildpathStagedMovement:"hex-noise:commit"},{x:600,y:260}),false,
    "registration is released after the write");
});

test("staged position verification still rejects materially different persisted coordinates", async () => {
  for (const [planned,persisted] of [[{x:600,y:260.01},{x:600,y:260}],[{x:600,y:260},{x:601,y:260}]]) {
    const f = fixture(); let inFlight = null, writes = 0;
    const base = {...f.persistence,updateDocument:async input => {
      writes++;
      if (writes === 1) {inFlight = isStagedMovementWrite(f.movingToken,input.operation,persisted); Object.assign(f.movingToken,persisted);}
      else Object.assign(f.movingToken,input.updates);
      return {ok:true};
    }};
    await assert.rejects(stagedMovementPersistence(base,f.movingToken,"drift",() => true)
      .updateDocument({document:f.movingToken,updates:planned}),/did not persist the planned movement position/);
    assert.equal(inFlight,false,"a materially different destination is not the authorized in-flight write");
    assert.equal(writes,2,"the partial result is restored before the failure is reported");
    assert.equal(f.movingToken.x,0); assert.equal(f.movingToken.y,50);
  }
});

test("movement update comparison tolerates only positional floating-point noise", () => {
  assert.equal(movementUpdatesMatch({x:600,y:260},{x:600,y:260}),true);
  assert.equal(movementUpdatesMatch({x:600,y:260},{x:600,y:260.00000000000006}),true);
  assert.equal(movementUpdatesMatch({elevation:5},{elevation:5+Number.EPSILON*5}),true);
  assert.equal(movementUpdatesMatch({x:600,y:260},{x:600,y:260.01}),false);
  assert.equal(movementUpdatesMatch({x:600,y:260},{x:601,y:260}),false);
  assert.equal(movementUpdatesMatch({x:0,y:0},{x:0,y:1e-9}),false);
  assert.equal(movementUpdatesMatch({x:600},{x:NaN}),false);
  assert.equal(movementUpdatesMatch({x:"600"},{x:600}),false);
  assert.equal(movementUpdatesMatch({},{x:600}),false);
  // Keys outside the positional set and non-numbers remain strict.
  assert.equal(movementUpdatesMatch({width:2},{width:2.0000000000000004}),false);
  assert.equal(movementUpdatesMatch({shape:1},{shape:1}),true);
  assert.equal(movementUpdatesMatch({shape:1},{shape:"1"}),false);
});

test("restoration verification tolerates canonicalized coordinates when a write must be reverted", async () => {
  const f = fixture(); f.movingToken.y = 260.00000000000006; // uncleaned source noise before the write
  let writes = 0;
  const base = {...f.persistence,updateDocument:async input => {
    writes++;
    if (writes === 1) {f.movingToken.x = input.updates.x; return {ok:true};} // y silently not applied
    Object.assign(f.movingToken,{x:Math.round(input.updates.x),y:Math.round(input.updates.y)});
    return {ok:true};
  }};
  await assert.rejects(stagedMovementPersistence(base,f.movingToken,"restore",() => true)
    .updateDocument({document:f.movingToken,updates:{x:600,y:360}}),
    error => /did not persist the planned movement position/.test(error.message) && !/restoration failed/.test(error.message));
  assert.equal(writes,2);
  assert.equal(f.movingToken.x,0);
  assert.equal(f.movingToken.y,260,"a canonicalized restoration must not be reported as a restoration failure");
});

test("reaction-choice prompts and answers travel only on the targeted transport; the broadcast bus never carries them", async () => {
  const f = fixture(); await f.start();
  assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
  const bus = f.hub.broadcastMessages;
  assert.deepEqual([...new Set(bus.map(m => m.messageType))].sort(), [MESSAGE.ACTION_INTENT, MESSAGE.RESOLUTION_RESULT]);
  assert.equal(bus.every(m => m.disclosure === "BROADCAST_SAFE"), true);
  const text = JSON.stringify(bus);
  for (const marker of ["candidates", "reactionWindowId", "offerSequence", "\"options\"", "committedMutations", "paymentPlan"]) {
    assert.equal(text.includes(marker), false, `broadcast traffic must not contain ${marker}`);
  }
  const requests = f.hub.targetedMessages.filter(m => m.envelope.messageType === MESSAGE.PENDING_REQUEST);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].recipientUserId, "reactor-user");
  assert.equal(requests[0].envelope.disclosure, "PARTICIPANT_PRIVATE");
  assert.equal(requests[0].envelope.payload.request.type, "reaction-choice");
  assert.equal(requests[0].envelope.payload.request.payload.candidates.length, 1);
  assert.equal(requests[0].envelope.payload.request.payload.event, undefined, "the chooser never receives the event snapshot");
  const answers = f.hub.targetedMessages.filter(m => m.envelope.messageType === MESSAGE.REQUEST_RESPONSE);
  assert.deepEqual(answers.map(m => [m.senderUserId, m.recipientUserId]), [["reactor-user", "gm"]]);
  assert.equal(answers[0].envelope.payload.response.value.decision, "decline");
  // The mover keeps the participant projection; the reactor's client only ever sees the public one.
  const results = f.hub.messages.filter(m => m.messageType === MESSAGE.RESOLUTION_RESULT);
  assert.deepEqual(results.map(m => m.disclosure), ["PARTICIPANT_PRIVATE", "BROADCAST_SAFE"]);
  assert.equal(f.player.getResult(f.intent.resolutionId)?.disclosure, "PARTICIPANT_PRIVATE");
  assert.equal(f.player.getResult(f.intent.resolutionId)?.outcomes.movement.committed, true);
  assert.equal(f.reactorClient.getResult(f.intent.resolutionId)?.disclosure, "BROADCAST_SAFE");
  assert.equal(f.reactorClient.getResult(f.intent.resolutionId)?.outcomes.movement.completedTransitionCount, 3);
  assert.equal(f.reactorClient.getResult(f.intent.resolutionId)?.committedMutations, undefined);
});

test("a movement window's triggers read the provider's context for the step, staged and native (a reach bar's reachBarred gate)", async () => {
  const gated = (f, barred) => {
    const base = f.game.wildpath.reactionServices;
    f.game.wildpath.reactionServices = context => {const services = base(context); const [trigger] = services.reactions.triggers;
      return {...services, reactions: {...services.reactions, triggers: [{...trigger,
        predicate: {all: [trigger.predicate, {not: {equals: {path: "reachBarred.leave0", value: true}}}]}}],
      context: ({event}) => ({reachBarred: {leave0: barred && (event.type === "movement.transition-proposed")}})}};};
  };
  const offers = f => f.hub.messages.filter(m => m.messageType === MESSAGE.PENDING_REQUEST).length;
  for (const barred of [true, false]) {
    const f = fixture(); gated(f, barred); await f.start();
    assert.equal(f.record()?.state.status, "completed", diagnostic(f.record()?.state));
    assert.equal(offers(f), barred ? 0 : 1, `the staged host ${barred ? "withholds" : "offers"} the reaction`);
    // A native drag's before-step window (the triggered-event host).
    const native = fixture(); gated(native, barred);
    const scene = native.movingToken.parent, adapter = createFoundryV14TacticalGridAdapter({scene});
    const at = x => adapter.tokenToFootprint(native.movingToken, {position: {...native.movingToken.toObject(true), x}}).footprint;
    const {event, services} = foundryBeforeStepReaction({game: native.game, scene, token: native.movingToken,
      supplied: native.game.wildpath.reactionServices(), eventId: "event:step",
      movement: {movementId: "drag", movementKind: "voluntary", movementMode: "walk"},
      step: {transitionIndex: 1, previous: at(50), proposed: at(100), transition: {}, cumulativeCost: 5}});
    await native.gm.resolveTriggeredEvent({event, services, options: {persistencePort: native.persistence}});
    assert.equal(offers(native), barred ? 0 : 1, `the native host ${barred ? "withholds" : "offers"} the reaction`);
  }
});
