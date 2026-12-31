import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {normalizeEntityRef} from "../module/helpers/entity-refs.mjs";
import {
  MOVEMENT_KINDS,
  MOVEMENT_MEASUREMENT_MODES
} from "../module/helpers/movement.mjs";
import {
  CREATURE_SIZES,
  GRID_TOPOLOGIES,
  createTokenGridFootprint,
  fieldKey
} from "../module/helpers/grid-footprints.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  MULTIPLAYER_MESSAGE_TYPES,
  createResolutionSocketEnvelope,
  isPlainSerializableData
} from "../module/helpers/multiplayer-authority.mjs";
import {createTestResolutionTransportHub} from "./fixtures/test-resolution-transport.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {createFoundryV14PromptAdapter} from "../module/adapters/foundry-v14-prompt-adapter.mjs";
import {foundryActorSystemSnapshot} from "../module/adapters/foundry-v14-actor-system-adapter.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {FakeSquareGrid, explicitFoundryPosition, fakeScene as sharedScene, tokenGridUnitsForSize} from "./fixtures/foundry-grids.mjs";
import {runtimeHooks} from "./fixtures/runtime-hooks.mjs";
import {
  FOUNDRY_GRID_TYPES,
  FOUNDRY_HEX_OFFSET_VARIANTS,
  createFoundryV14TacticalGridAdapter
} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {
  FOUNDRY_MOVEMENT_CODES,
  FOUNDRY_TOKEN_OPERATION_TYPES,
  authorizeFoundryMovementIntent,
  buildFoundryMovementCompletion,
  buildFoundryMovementIntent,
  classifyFoundryTokenOperation,
  foundryMovementIntentToMovementPath
} from "../module/adapters/foundry-v14-movement-adapter.mjs";
import {evaluateMovementPath} from "../module/helpers/movement-paths.mjs";
import {createMultiplayerMovementAuthority} from "../module/resolvers/multiplayer-movement-authority.mjs";
import {onFoundryV14MoveToken, onFoundryV14PauseToken, onFoundryV14StopToken, registerFoundryV14MultiplayerResolution} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import WildPathTokenDocument from "../module/documents/token.mjs";
import {createAutomationEvent, createReactionTrigger} from "../module/helpers/automation-events.mjs";
import {createBuiltinEconomyResource} from "../module/helpers/action-economy.mjs";
import {createMultiplayerActionCoordinator, answerPendingRequestLocally, REACTION_NOTICE_MS} from "../module/resolvers/multiplayer-action-coordinator.mjs";
import {createPhysicalDiceProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {createActionReactionChildState, createActionResolutionState} from "../module/resolvers/action-pipeline-resolver.mjs";
import {updateResolutionState} from "../module/helpers/resolution-state.mjs";
import {createFoundryV14ReactionPauseAdapter} from "../module/adapters/foundry-v14-reaction-pause-adapter.mjs";
import {createFoundryCarry} from "../module/adapters/foundry-v14-carry.mjs";
import {registerUndoQueue} from "../module/adapters/foundry-v14-undo-queue.mjs";
import {movementMessage} from "../module/helpers/refusal-messages.mjs";
import {prepareFoundryReactionCheckpoints} from "../module/adapters/foundry-v14-reaction-checkpoint-adapter.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

function movementReactionFixture({count=1, cancel=false, match=true, grid, size="medium", kind=null, largeHex=false,
  foundrySystems=false, reactorActors=null, moverActor=null, duplicateCacheLimit=undefined,
  event="movement.transition", beforeStepReaction=undefined, areas=undefined, asked=[]}={}) {
  const reactors = reactorActors ?? Array.from({length: count}, (_, i) => fakeActor(`reactor-${i}`));
  if ( foundrySystems ) reactors.forEach(withFoundryActorSystem);
  const action = {schemaVersion: 1, id: "action:test-event", label: "Test event action",
    costs: {allOf: [{capability: "reaction", amount: 1}]}, targeting: {type: "self", required: true},
    effects: [{id: "test-effect", type: "condition", conditionId: "prone", metadata: {source: "movement-reaction-test"}}]};
  const triggers = reactors.map((actor, i) => createReactionTrigger({id: `trigger:event-${i}`,
    event, actorId: actor.id, action, actionId: action.id,
    chooser: {kind: "specific", userId: PLAYER.id}, priority: 10 + i,
    predicate: {equals: {path: "event.data.transitionIndex", value: match ? 0 : 99}}}));
  const actorMap = Object.fromEntries(reactors.flatMap(actor => [[actor.id, actor], [actor.uuid, actor]]));
  const actorSystemsByActor = foundrySystems
    ? ({actorId}) => foundryActorSystemSnapshot(actorMap[actorId])
    : Object.fromEntries(reactors.flatMap(actor => [[actor.id, actor.system], [actor.uuid, actor.system]]));
  const services = {targetActors: actorMap, reactions: {
    triggers, actorSystemsByActor,
    resourcesByActor: () => Object.fromEntries(reactors.map(actor => [actor.id,
      [createBuiltinEconomyResource("economy.reaction", {current: actor.system.resources.reaction.value, maximum: 1})]]))
  }};
  if ( cancel ) services.reactions.createChildState = context => updateResolutionState(
    createActionReactionChildState({...context, services: {reactions: {actorSystemsByActor}}}),
    {results: {parentDirective: {type: "cancel-parent"}}});
  const fixture = largeHex ? footprintTranslationFixture({reactionServices: () => services})
    : createMovementRuntimeFixture({...(grid ? {grid} : {}), duplicateCacheLimit, beforeStepReaction, areas,
      actor: moverActor ?? fakeActor("mover", {size}), reactionServices: context => { asked.push(context); return services; }});
  let resumeCount = 0;
  let stopCount = 0;
  fixture.token.pauseMovement = function(key) {
    assert.equal(this.movement.state, "pending");
    this.movement = {...this.movement, state: "paused"};
    this.pauseKey = key;
    return new Promise(() => {});
  };
  fixture.token.resumeMovement = function(id, key) {
    assert.equal(id, this.movement.id);
    assert.equal(key, this.pauseKey);
    assert.equal(this.movement.state, "paused");
    resumeCount++;
    this.movement = {...this.movement, state: "pending"};
  };
  fixture.token.stopMovement = function() { stopCount++; this.movement = {...this.movement, state: "stopped"}; };
  return {...fixture, reactors, services, triggers, kind,
    resumeCount: () => resumeCount, stopCount: () => stopCount};
}

async function openMovementReaction(fixture, {authorityFirst=false, expectedObservationOK=true}={}) {
  const origin = fixture.scene.grid.getOffset(fixture.token.toObject(true));
  const offsets = [1, 2].map(step => ({i: origin.i + step, j: origin.j}));
  const operation = checkpointOperation(fixture.token, {passedCount: 1,
    offsets, kind: fixture.kind});
  await approveCheckpoint(fixture, operation);
  fixture.token.setOffset(offsets[0]);
  fixture.token.movement = {...operation, user: moverOf(operation), state: "pending"};
  const observe = game => onFoundryV14MoveToken(fixture.token, operation, {}, moverOf(operation), {game});
  if ( authorityFirst ) {
    assert.equal((await observe(fixture.gmGame)).ok, expectedObservationOK);
    await observe(fixture.playerGame);
  } else if ( forcedKind(operation) ) {
    // The GM moves it (a push, a teleport): it is the initiator and the authority at once.
    assert.equal((await observe(fixture.gmGame)).ok, expectedObservationOK);
  } else {
    const local = observe(fixture.playerGame);
    assert.equal(fixture.token.movement.state, "paused", "initiator establishes pause synchronously");
    await local;
    assert.equal((await observe(fixture.gmGame)).ok, expectedObservationOK);
  }
  return operation;
}

function latestReactionRequest(fixture) {
  return fixture.hub.messages.filter(message => message.messageType === "PENDING_REQUEST").at(-1);
}

function reactionResponse(request, decision="decline", extra={}) {
  const pending = request.payload.request;
  return createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: PLAYER.id,
    recipientUserId: GM.id, resolutionId: request.resolutionId, requestId: request.requestId,
    payload: {response: {resolutionId: request.resolutionId, requestId: request.requestId, type: "reaction-choice",
      value: {decision, ...(decision === "use" ? {candidateId: pending.validation.candidateIds[0]} : {})}}}, ...extra});
}

/** The Player uses the pending reaction in Foundry's dialog; `check` sees the dialog's configuration. */
async function useMovementReactionThroughFoundryPrompt(fixture, check=null) {
  const pending = latestReactionRequest(fixture);
  const candidateId = pending.payload.request.payload.options[0].id;
  const answered = await answerPendingRequestLocally({request: pending.payload.request,
    context: {currentUserId: PLAYER.id},
    promptPorts: [createFoundryV14PromptAdapter({DialogV2: {async input(config) {
      assert.equal(fixture.token.movement.state, "paused");
      check?.(config);
      return {"choice:choice": candidateId};
    }}})]});
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.deepEqual(answered.response.value, {decision: "use", candidateId});
  await fixture.playerTransport.send(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE",
    senderUserId: PLAYER.id, recipientUserId: GM.id, resolutionId: pending.resolutionId,
    requestId: pending.requestId, payload: {response: answered.response}}));
  return fixture.coordinator.records.get(pending.resolutionId);
}

async function finishMovementReactionRoute(fixture, root) {
  const continued = checkpointOperation(fixture.token, {id: "reaction-continuation", chain: [root.id],
    offsets: [{i: 2, j: 0}], passedCount: 1});
  await approveCheckpoint(fixture, continued);
  fixture.token.setOffset({i: 2, j: 0});
  fixture.token.movement = {...continued, user: PLAYER, state: "completed"};
  const result = await onFoundryV14MoveToken(fixture.token, continued, {}, PLAYER, {game: fixture.gmGame});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type),
    ["movement.started", "movement.transition", "movement.transition", "movement.completed"]);
  assert.equal(new Set(fixture.semanticEvents.gm.map(event => event.id)).size, 4);
  assert.equal(fixture.actor.system.resources.movement.value, fixture.kind ? 30 : 20);
  assert.equal(fixture.semanticEvents.player.length, 0);
  assert.equal(fixture.hub.messages.every(isPlainSerializableData), true);
}

for ( const foundrySystems of [false, true] ) for ( const cancel of [false, true] ) test(`movement reaction through real Foundry prompt commits a child then ${cancel ? "terminates" : "resumes"} with ${foundrySystems ? "DataModel snapshots" : "plain systems"}`, async () => {
  const fixture = movementReactionFixture({cancel, foundrySystems});
  const root = await openMovementReaction(fixture);
  await useMovementReactionThroughFoundryPrompt(fixture, ({buttons}) => {
    assert.match(buttons[0].label, /^Test event action/);
    assert.equal(fixture.token.x, 50);
    assert.equal(fixture.actor.system.resources.movement.value, 25);
    assert.equal(fixture.resumeCount(), 0);
  });
  const record = fixture.coordinator.records.get(`event-host:${fixture.semanticEvents.gm[1].id}`);
  assert.equal(record.state.results.reactions.length, 1);
  assert.equal(record.state.results.reactions[0].childStatus, "completed");
  assert.equal(fixture.reactors[0].system.resources.reaction.value, 0);
  assert.equal(fixture.reactors[0].effects.length, 1);
  assert.equal(fixture.reactors[0].effects[0].flags.wildpath.conditionEffect.metadata.source, "movement-reaction-test");
  if ( foundrySystems ) assert.deepEqual(fixture.reactors[0].sourceSnapshotCalls, [true]);
  if ( cancel ) {
    assert.equal(fixture.stopCount(), 1);
    assert.equal(fixture.resumeCount(), 0);
    assert.equal(fixture.token.movement.state, "stopped");
    assert.equal(fixture.token.x, 50);
    assert.equal(fixture.actor.system.resources.movement.value, 25);
    assert.equal(progressOf(fixture, root).remainingTransitionCount, 1);
    assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type),
      ["movement.started", "movement.transition", "movement.interrupted"]);
  } else {
    assert.equal(fixture.resumeCount(), 1);
    assert.equal(fixture.stopCount(), 0);
    await finishMovementReactionRoute(fixture, root);
  }
});

test("synthetic mover reaction snapshots Token delta data and commits only to that Token Actor", async () => {
  const world = fakeActor("synthetic", {movement: 45, maxMovement: 45});
  world.system.resources.reaction.value = 0;
  world.toObject = () => { throw new Error("The base world Actor must not supply the synthetic snapshot."); };
  const before = structuredClone({system: world.system, effects: world.effects});
  const synthetic = fakeActor(world.id);
  synthetic.uuid = "Scene.scene-a.Token.token-a.Actor.synthetic";
  synthetic.system.tokenDelta = {marker: "only-on-token"};
  const fixture = movementReactionFixture({foundrySystems: true, reactorActors: [synthetic], moverActor: synthetic});
  fixture.token.baseActor = world;
  synthetic.token = fixture.token;
  fixture.gmGame.actors.set(world.id, world);
  fixture.playerGame.actors.set(world.id, world);
  const sourceSystems = [];
  const serialize = synthetic.toObject;
  synthetic.toObject = function(source) {
    assert.equal(this, fixture.token.actor);
    const data = serialize.call(this, source);
    sourceSystems.push(data.system);
    return data;
  };
  const root = await openMovementReaction(fixture);
  const record = await useMovementReactionThroughFoundryPrompt(fixture);
  assert.equal(record.state.results.reactions[0].childStatus, "completed");
  assert.equal(sourceSystems.length, 1);
  assert.deepEqual(sourceSystems[0].tokenDelta, {marker: "only-on-token"});
  assert.equal(sourceSystems[0].resources.movement.value, 25, "Snapshot follows the paid prefix.");
  assert.equal(sourceSystems[0].resources.reaction.value, 1);
  assert.equal(synthetic.system.resources.reaction.value, 0);
  assert.equal(synthetic.effects.length, 1);
  assert.equal(fixture.resumeCount(), 1);
  await finishMovementReactionRoute(fixture, root);
  assert.equal(fixture.persistence.operations.every(operation => operation.actorRef === synthetic.uuid), true);
  assert.deepEqual({system: world.system, effects: world.effects}, before);
});

test("movement reaction snapshot failure preserves paid prefix without reaction or effect commit", async () => {
  const fixture = movementReactionFixture({foundrySystems: true});
  const root = await openMovementReaction(fixture);
  fixture.reactors[0].toObject = () => ({system: fixture.reactors[0].system});
  const record = await useMovementReactionThroughFoundryPrompt(fixture);
  assert.equal(record.state.status, "failed");
  assert.match(record.state.errors[0].reason, /Cannot snapshot Foundry Actor .* system/);
  assert.equal(record.knownResolutionIds.size, 1, "No child was registered or committed.");
  assert.equal(fixture.reactors[0].system.resources.reaction.value, 1);
  assert.equal(fixture.reactors[0].effects.length, 0);
  assert.equal(fixture.token.x, 50);
  assert.equal(fixture.actor.system.resources.movement.value, 25);
  assert.equal(progressOf(fixture, root).remainingTransitionCount, 1);
  assert.equal(fixture.stopCount(), 1);
  assert.equal(fixture.resumeCount(), 0);
  await onFoundryV14StopToken(fixture.token, {game: fixture.gmGame});
  assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type),
    ["movement.started", "movement.transition", "movement.interrupted"]);
  assert.equal(fixture.persistence.operations.length, 1, "Only the completed movement prefix was paid.");
});

test("movement reaction decline holds at B then resumes exact suffix once", async () => {
  const fixture = movementReactionFixture();
  const root = await openMovementReaction(fixture);
  assert.equal(fixture.token.x, 50);
  assert.equal(fixture.actor.system.resources.movement.value, 25);
  assert.equal(fixture.resumeCount(), 0);
  const response = reactionResponse(latestReactionRequest(fixture));
  await fixture.playerTransport.send(response);
  assert.equal(fixture.resumeCount(), 1);
  await finishMovementReactionRoute(fixture, root);
  assert.equal(fixture.hub.messages.filter(message => message.messageType === "PENDING_REQUEST").length, 1);
  await fixture.playerTransport.send({...response, messageId: "duplicate-decline"});
  assert.equal(fixture.resumeCount(), 1);
});

test("movement reaction accepted child commits through the normal multiplayer Action pipeline", async () => {
  const fixture = movementReactionFixture();
  const root = await openMovementReaction(fixture);
  const event = fixture.semanticEvents.gm[1];
  const record = fixture.coordinator.records.get(`event-host:${event.id}`);
  assert.deepEqual(record.state.sourceEvent, event);
  assert.equal(record.state.actionDefinition, null);
  const response = reactionResponse(latestReactionRequest(fixture), "use");
  await fixture.playerTransport.send(response);
  assert.equal(record.state.status, "completed", JSON.stringify(record.state.errors));
  assert.equal(fixture.reactors[0].system.resources.reaction.value, 0, JSON.stringify(record.state.results.reactions));
  assert.equal(fixture.reactors[0].effects.length, 1);
  assert.equal(fixture.resumeCount(), 1);
  const calls = fixture.persistence.operations.length;
  await Promise.all([fixture.playerTransport.send({...response, messageId: "duplicate-use-1"}),
    fixture.playerTransport.send({...response, messageId: "duplicate-use-2"})]);
  assert.equal(fixture.persistence.operations.length, calls);
  await finishMovementReactionRoute(fixture, root);
});

test("movement reaction parent cancellation preserves position and paid prefix", async () => {
  const fixture = movementReactionFixture({cancel: true});
  const root = await openMovementReaction(fixture);
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
  assert.equal(fixture.reactors[0].system.resources.reaction.value, 0);
  assert.equal(fixture.reactors[0].effects.length, 1);
  assert.equal(fixture.token.x, 50);
  assert.equal(fixture.actor.system.resources.movement.value, 25);
  assert.equal(fixture.stopCount(), 1);
  assert.equal(fixture.resumeCount(), 0);
  assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type),
    ["movement.started", "movement.transition", "movement.interrupted"]);
  assert.equal(progressOf(fixture, root).remainingTransitionCount, 1);
  await onFoundryV14StopToken(fixture.token, {game: fixture.gmGame});
  assert.equal(fixture.semanticEvents.gm.length, 3);
});

for ( const authorityFirst of [false, true] ) test(`false-positive reaction pause releases with authority first=${authorityFirst}`, async () => {
  const fixture = movementReactionFixture({match: false});
  const root = await openMovementReaction(fixture, {authorityFirst});
  assert.equal(fixture.resumeCount(), 1);
  assert.equal(fixture.hub.messages.some(message => message.messageType === "PENDING_REQUEST"), false);
  await finishMovementReactionRoute(fixture, root);
});

test("movement holds through ordered decline/use candidates without reoffering declined candidate", async () => {
  const fixture = movementReactionFixture({count: 3});
  await openMovementReaction(fixture);
  assert.equal(latestReactionRequest(fixture).payload.request.payload.candidates[0].triggerId, "trigger:event-0");
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture)));
  assert.equal(fixture.resumeCount(), 0);
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
  assert.equal(fixture.resumeCount(), 0);
  assert.equal(latestReactionRequest(fixture).payload.request.payload.candidates[0].triggerId, "trigger:event-2");
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
  assert.equal(fixture.resumeCount(), 1);
  assert.deepEqual(fixture.reactors.map(actor => actor.system.resources.reaction.value), [1, 0, 0]);
});

test("movement reaction revalidation rejects changed remaining movement budget", async () => {
  const fixture = movementReactionFixture();
  await openMovementReaction(fixture);
  fixture.actor.system.resources.movement.value = 0;
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
  assert.equal(fixture.stopCount(), 1);
  assert.equal(fixture.resumeCount(), 0);
  assert.equal(fixture.semanticEvents.gm.at(-1).type, "movement.interrupted");
});

test("reaction checkpoint preparation is authoritative, side-effect-free, and optional without triggers", async () => {
  for ( const enabled of [false, true] ) {
    const fixture = movementReactionFixture();
    if ( !enabled ) fixture.triggers.length = 0;
    const operation = {movement: {[fixture.token.id]: {waypoints: [{x: 100, y: 0}]}}};
    await prepareFoundryReactionCheckpoints(fixture.token, {}, operation, PLAYER, fixture.playerAuthority, "prepare-event-route");
    assert.equal(fixture.gmAuthority.approvedMovements.size, 0);
    assert.equal(fixture.persistence.operations.length, 0);
    assert.equal(fixture.semanticEvents.gm.length, 0);
    assert.deepEqual(operation.movement[fixture.token.id].waypoints.map(point => point.x), enabled ? [50, 100] : [100]);
    if ( enabled ) assert.equal(operation.movement[fixture.token.id].waypoints.every(point => point.checkpoint && !point.intermediate), true);
  }
  const fixture = movementReactionFixture();
  const resize = {movement: {[fixture.token.id]: {waypoints: [{x: 0, y: 0, width: 2, height: 2, action: "displace"}]}}};
  const before = structuredClone(resize);
  await prepareFoundryReactionCheckpoints(fixture.token, {}, resize, PLAYER, fixture.playerAuthority, "resize-preparation");
  assert.deepEqual(resize, before);
  assert.equal(fixture.hub.messages.length, 0);
});

test("reaction authority rejects a missing checkpoint before the route can move", async () => {
  const fixture = movementReactionFixture();
  const movement = checkpointOperation(fixture.token, {passedCount: 2, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  const built = buildFoundryMovementIntent({tokenDocument: fixture.token, movement, user: PLAYER});
  const result = await fixture.playerAuthority.requestMovementApproval(built.intent);
  assert.equal(result.approved, false);
  assert.equal(fixture.token.x, 0);
  assert.equal(fixture.semanticEvents.gm.length, 0);
});

test("movement reactions reject wrong and stale responses and duplicate continuation identities", async () => {
  const fixture = movementReactionFixture();
  await openMovementReaction(fixture);
  const response = reactionResponse(latestReactionRequest(fixture), "use");
  const wrong = await fixture.coordinator.handleEnvelope({...response, messageId: "wrong-controller", senderUserId: OTHER_PLAYER.id});
  assert.equal(wrong.code, "WRONG_USER");
  const stale = await fixture.coordinator.handleEnvelope({...response, messageId: "stale-choice", requestId: "stale",
    payload: {response: {...response.payload.response, requestId: "stale"}}});
  assert.equal(stale.ok, false);
  assert.equal(fixture.resumeCount(), 0);
  assert.equal(fixture.reactors[0].effects.length, 0);
  await Promise.all([fixture.playerTransport.send(response),
    fixture.playerTransport.send({...response, messageId: "concurrent-duplicate"})]);
  assert.equal(fixture.reactors[0].effects.length, 1);
  const directive = fixture.hub.messages.find(message => message.messageType === "MOVEMENT_CONTINUATION");
  const calls = fixture.persistence.operations.length;
  for ( const key of ["rootMovementId", "operationId", "transitionIndex", "eventId", "windowId", "pauseKey"] ) {
    const result = await fixture.playerAuthority.handleEnvelope({...directive, messageId: `bad-${key}`,
      payload: {...directive.payload, boundary: {...directive.payload.boundary,
        [key]: key === "transitionIndex" ? 99 : "wrong"}}});
    assert.equal(result.ok, false, key);
  }
  assert.equal((await fixture.playerAuthority.handleEnvelope({...directive, messageId: "wrong-gm", senderUserId: OTHER_PLAYER.id})).code, "WRONG_AUTHORITY");
  assert.equal((await fixture.playerAuthority.handleEnvelope({...directive, messageId: "duplicate-resume"})).duplicate, true);
  assert.equal(fixture.resumeCount(), 1);
  assert.equal(fixture.persistence.operations.length, calls);
  assert.equal(fixture.semanticEvents.gm.length, 2);
});

test("a GM's reload lets go of a move held for a reaction and of an approval still waited for, each told once", async t => {
  // The fixture's approval timeout (50 ms) must not run out first on a busy machine.
  t.mock.timers.enable({apis: ["setTimeout"]});
  const gmReady = fixture => fixture.playerAuthority.handleEnvelope(createResolutionSocketEnvelope({messageType: "CLIENT_READY", senderUserId: GM.id,
    resolutionId: "client-ready:gm-a"}));
  const codes = fixture => fixture.notices.player.map(entry => entry.error?.code);
  const held = movementReactionFixture();
  await gmReady(held);
  assert.deepEqual(codes(held), [], "a first login says nothing");
  await openMovementReaction(held);
  assert.equal(held.token.movement.state, "paused");
  await gmReady(held);
  await gmReady(held);
  assert.deepEqual([held.stopCount(), held.resumeCount(), codes(held)], [1, 0, ["AUTHORITY_RESTARTED"]]);

  // One its Player stopped by hand is over: nothing to let go of.
  const stopped = movementReactionFixture();
  await openMovementReaction(stopped);
  stopped.token.stopMovement();
  await gmReady(stopped);
  assert.deepEqual([stopped.stopCount(), codes(stopped)], [1, []]);

  // The GM's page was asked and went before it answered.
  const asking = createMovementRuntimeFixture();
  asking.hub.createEndpoint({userId: GM.id}).register(() => ({ok: true}));
  const built = buildFoundryMovementIntent({tokenDocument: asking.token, movement: checkpointOperation(asking.token,
    {passedCount: 1, offsets: [{i: 1, j: 0}]}), user: PLAYER});
  const waiting = asking.playerAuthority.requestMovementApproval(built.intent);
  await new Promise(resolve => { setImmediate(resolve); });
  await gmReady(asking);
  const refused = await waiting;
  t.mock.timers.tick(1000);
  assert.deepEqual([refused.approved, refused.code, codes(asking)], [false, "AUTHORITY_RESTARTED", ["AUTHORITY_RESTARTED"]], "nor a timeout told after it");
});

test("movement reaction Large hex canonical geometry preserves all occupied fields", async () => {
  const fixture = movementReactionFixture({largeHex: true});
  await openMovementReaction(fixture);
  const event = fixture.semanticEvents.gm[1];
  assert.equal(event.data.from.footprint.fields.length, 3);
  assert.equal(event.data.to.footprint.fields.length, 3);
  assert.deepEqual([event.data.leftFields.length, event.data.enteredFields.length, event.data.retainedFields.length], [2, 2, 1]);
  assert.equal(event.data.stepCost.amount, 5);
  const record = fixture.coordinator.records.get(`event-host:${event.id}`);
  assert.deepEqual(record.state.sourceEvent, event);
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture)));
  assert.equal(fixture.resumeCount(), 1);
});

for ( const kind of ["forced", "teleport"] ) test(`movement reaction predicates can allow or reject ${kind}`, async () => {
  for ( const allowed of [false, true] ) {
    const fixture = movementReactionFixture({kind});
    fixture.triggers[0].predicate = {all: [
      {equals: {path: "event.data.transitionIndex", value: 0}},
      {equals: {path: "event.data.movementKind", value: allowed ? kind : "voluntary"}}
    ]};
    await openMovementReaction(fixture);
    const event = fixture.semanticEvents.gm[1];
    assert.equal(event.data.movementKind, kind);
    assert.equal(event.data.discontinuous, kind === "teleport");
    assert.equal(fixture.actor.system.resources.movement.value, 30);
    assert.equal(!!latestReactionRequest(fixture), allowed);
    if ( allowed ) await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture)));
    assert.equal(fixture.resumeCount(), 1);
  }
});

test("movement reaction accepted Action can host a nested Action-triggered reaction", async () => {
  const fixture = movementReactionFixture({count: 2});
  fixture.triggers[1].event = {type: "action.declared"};
  fixture.triggers[1].predicate = {equals: {path: "event.source.actorId", value: fixture.reactors[0].id}};
  await openMovementReaction(fixture);
  const parentRequest = latestReactionRequest(fixture);
  await fixture.playerTransport.send(reactionResponse(parentRequest, "use"));
  const nestedRequest = latestReactionRequest(fixture);
  assert.notEqual(nestedRequest.resolutionId, parentRequest.resolutionId);
  assert.equal(nestedRequest.payload.request.type, "reaction-choice");
  assert.equal(fixture.resumeCount(), 0);
  assert.equal(fixture.reactors[0].system.resources.reaction.value, 1);
  await fixture.playerTransport.send(reactionResponse(nestedRequest, "use"));
  assert.equal(fixture.resumeCount(), 1);
  assert.deepEqual(fixture.reactors.map(actor => actor.effects.length), [1, 1]);
  assert.deepEqual(fixture.reactors.map(actor => actor.system.resources.reaction.value), [0, 0]);
});

test("movement reaction child roll is routed by child resolution ID while movement stays paused", async () => {
  const fixture = movementReactionFixture();
  fixture.services.reactions.controllerUserIdsByActor = {[fixture.reactors[0].id]: [PLAYER.id]};
  fixture.services.reactions.createChildState = ({candidate, baseChildState}) => createActionResolutionState({
    ...baseChildState, actorSystem: fixture.reactors[0].system,
    action: {id: "test-roll-child", type: "action", system: {definition: {schemaVersion: 1, id: "test-roll-child",
      label: "Test roll", costs: {allOf: [{capability: "reaction", amount: 1}]},
      targeting: {type: "single", required: true, count: 1}, attack: {type: "reaction-check", statistic: "reaction", defenseKey: "ac"}}}},
    source: candidate.reactor,
    targets: [{id: fixture.reactors[0].id, actorId: fixture.reactors[0].id, defenses: {ac: {value: 10}}}],
    attack: {modifier: 0, targetContexts: [{target: {actorId: fixture.reactors[0].id}, selected: true, defenses: {ac: {value: 10}}}]}
  });
  await openMovementReaction(fixture);
  const parent = latestReactionRequest(fixture);
  await fixture.playerTransport.send(reactionResponse(parent, "use"));
  const roll = latestReactionRequest(fixture);
  assert.notEqual(roll.resolutionId, parent.resolutionId);
  assert.equal(roll.payload.request.type, "roll");
  assert.equal(fixture.resumeCount(), 0);
  const answered = await answerPendingRequestLocally({request: roll.payload.request,
    rollProviders: [createPhysicalDiceProvider()], context: {physicalRolls: [{natural: 15, total: 15}]}});
  assert.equal(answered.ok, true);
  await fixture.playerTransport.send(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: PLAYER.id,
    recipientUserId: GM.id, resolutionId: roll.resolutionId, requestId: roll.requestId,
    payload: {response: answered.response}}));
  assert.equal(fixture.reactors[0].system.resources.reaction.value, 0);
  assert.equal(fixture.resumeCount(), 1);
});

test("movement reaction one-shot trigger stays handled across the semantic root", async () => {
  const fixture = movementReactionFixture();
  fixture.triggers[0].once = true;
  fixture.triggers[0].predicate = null;
  const root = await openMovementReaction(fixture);
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
  fixture.reactors[0].system.resources.reaction.value = 1;
  await finishMovementReactionRoute(fixture, root);
  assert.equal(fixture.hub.messages.filter(message => message.messageType === "PENDING_REQUEST").length, 1);
});

test("movement reaction revalidation stops a displaced mover without restoring its old position", async () => {
  const fixture = movementReactionFixture();
  await openMovementReaction(fixture);
  fixture.token.setOffset({i: 4, j: 0});
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
  assert.equal(fixture.token.x, 200);
  assert.equal(fixture.actor.system.resources.movement.value, 25);
  assert.equal(fixture.resumeCount(), 0);
  assert.equal(fixture.stopCount(), 1);
});

test("movement reaction composition preserves synthetic Token Actor payment", async () => {
  const fixture = movementReactionFixture();
  fixture.actor.uuid = `${fixture.token.uuid}.Actor.${fixture.actor.id}`;
  const worldActor = fakeActor(fixture.actor.id);
  fixture.gmGame.actors.set(worldActor.id, worldActor);
  const root = await openMovementReaction(fixture);
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture)));
  await finishMovementReactionRoute(fixture, root);
  assert.equal(worldActor.system.resources.movement.value, 30);
  assert.equal(fixture.actor.system.resources.movement.value, 20);
});

test("movement reaction pause cannot be released by an old GM after authority handoff", async () => {
  const fixture = movementReactionFixture();
  await openMovementReaction(fixture);
  fixture.gmGame.users.activeGM = {id: "new-gm", active: true, isGM: true};
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture)));
  assert.equal(fixture.resumeCount(), 0);
  assert.equal(fixture.token.movement.state, "paused");
  assert.equal(fixture.hub.messages.some(message => message.messageType === "MOVEMENT_CONTINUATION"), false);
});

test("movement reaction preparation runs before the inherited Foundry preUpdate path split", async () => {
  const fixture = movementReactionFixture();
  fixture.playerAuthority.prepareReactionCheckpoints = true;
  const base = Object.getPrototypeOf(WildPathTokenDocument.prototype);
  const previous = base._preUpdate;
  let reached = false;
  base._preUpdate = async function(changed, operation) {
    reached = true;
    assert.deepEqual(operation.movement[this.id].waypoints.map(point => point.x), [50, 100]);
    assert.equal(operation.movement[this.id].waypoints.every(point => point.checkpoint), true);
    return true;
  };
  try {
    const operation = {movement: {[fixture.token.id]: {id: "early-hook", waypoints: [{x: 100, y: 0}]}}};
    await withFoundryGlobals(fixture, () => fixture.token._preUpdate({}, operation, PLAYER));
    assert.equal(reached, true);
    assert.equal(fixture.gmAuthority.approvedMovements.size, 0);
  } finally {
    if ( previous === undefined ) delete base._preUpdate;
    else base._preUpdate = previous;
  }
});

test("movement reaction waits for failed prefix payment and opens once after verified-debt retry", async () => {
  const fixture = movementReactionFixture();
  const original = fixture.persistence.updateActor;
  let fail = true;
  fixture.persistence.updateActor = async args => {
    if ( fail ) { fail = false; throw new Error("Test movement payment failure"); }
    return original(args);
  };
  const root = await openMovementReaction(fixture, {expectedObservationOK: false});
  assert.equal(fixture.actor.system.resources.movement.value, 30);
  assert.equal(fixture.semanticEvents.gm.length, 2);
  assert.equal(fixture.resumeCount(), 0);
  assert.equal(latestReactionRequest(fixture), undefined);
  const {completion} = buildFoundryMovementCompletion({tokenDocument: fixture.token, movement: root,
    user: PLAYER, game: fixture.playerGame});
  await fixture.playerAuthority.commitMovementCompletion(completion);
  assert.equal(fixture.actor.system.resources.movement.value, 25);
  assert.equal(fixture.semanticEvents.gm.length, 2);
  assert.equal(latestReactionRequest(fixture).payload.request.type, "reaction-choice");
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture)));
  await finishMovementReactionRoute(fixture, root);
});

test("committed movement approvals are released once they fall out of the bounded cache", async () => {
  const fixture = movementReactionFixture({count: 0, duplicateCacheLimit: 1});
  for ( const [id, offset] of [["bounded-a", {i: 1, j: 0}], ["bounded-b", {i: 2, j: 0}]] ) {
    const operation = checkpointOperation(fixture.token, {id, passedCount: 1, offsets: [offset]});
    await approveCheckpoint(fixture, operation);
    fixture.token.setOffset(offset);
    fixture.token.movement = {...operation, state: "completed", user: PLAYER};
    await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
    assert.equal((await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  }
  assert.deepEqual([...fixture.gmAuthority.approvedMovements.values()].map(record => record.movementId), ["bounded-b"],
    "the older committed root is evicted with the bounded cache");
  assert.equal(fixture.actor.system.resources.movement.value, 20, "both movements were paid exactly once");
});

// The Foundry geometry of the step event is proven live; this builder keeps the authority flow under test.
function proposedStepReaction({eventId, token, supplied, movement, step}) {
  return {services: supplied, event: createAutomationEvent({id: eventId, type: "movement.transition-proposed",
    phase: "interrupt", source: {actorId: token.actor.id, tokenId: token.id}, data: {...movement, ...step}})};
}

async function until(condition) {
  for ( let i = 0; (i < 100) && !condition(); i++ ) await new Promise(resolve => setImmediate(resolve));
  assert.ok(condition(), "condition never held");
}

test("a step whose reactions no GM is there to run is refused in those words, not as stopped by a reaction", async () => {
  const fixture = movementReactionFixture({event: "movement.transition-proposed", beforeStepReaction: proposedStepReaction});
  const alone = createMultiplayerActionCoordinator({userId: PLAYER.id, users: [PLAYER], activeGMUserId: null,
    transport: fixture.playerTransport});
  fixture.coordinator.resolveTriggeredEvent = alone.resolveTriggeredEvent;
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  let drawn = 0;
  globalThis.canvas = {tokens: {hud: {rendered: true, document: fixture.token, render() { drawn += 1; }}}};
  try {
    assert.equal(await withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(operation, {})), false);
  } finally { delete globalThis.canvas; }
  assert.equal(drawn, 1, "an open Token HUD shows the height the Token still has, not the one typed into it");
  assert.equal(movementMessage(fixture.playerAuthority.errors.at(-1).error, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.NeedsGM");
});

for ( const cancel of [false, true] ) test(`a before-step reaction resolves inside the step's approval, then ${cancel ? "stops the movement" : "lets the step play"}`, async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const fixture = movementReactionFixture({cancel, event: "movement.transition-proposed", beforeStepReaction: proposedStepReaction});
  const prepared = {movement: {[fixture.token.id]: {waypoints: [pointForOffset(fixture.scene, {i: 2, j: 0})]}}};
  await prepareFoundryReactionCheckpoints(fixture.token, {}, prepared, PLAYER, fixture.playerAuthority, "checkpoint-root");
  assert.equal(prepared.movement[fixture.token.id].waypoints.length, 2, "before-step triggers still checkpoint every step");
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  let settled = false;
  const approval = withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(operation, {}))
    .then(result => { settled = true; return result; });
  await until(() => latestReactionRequest(fixture));
  // Longer than the fixture's 50 ms approval timeout: the prepared root waits on its reactions.
  t.mock.timers.tick(80);
  await new Promise(resolve => { setImmediate(resolve); });
  assert.equal(settled, false, "Foundry holds the step while its reaction is open");
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
  const result = await approval;
  assert.equal(fixture.reactors[0].effects.length, 1, "the reaction committed before the step was approved");
  assert.equal(fixture.token.x, 0);
  if ( cancel ) {
    assert.equal(result, false);
    assert.match(fixture.playerAuthority.errors.at(-1).error.reason, /A reaction stopped the movement/);
    assert.deepEqual(fixture.warnings, [], "the authority's notification is the only one");
    assert.equal(fixture.gmAuthority.approvedMovements.size, 0, "the stopped step is never approved");
    return;
  }
  assert.notEqual(result, false, fixture.warnings.at(-1));
  const [record] = fixture.gmAuthority.approvedMovements.values();
  assert.deepEqual(record.usedReactionTriggerIds, ["trigger:event-0"], "a used reaction is not offered again this movement");
  assert.equal(record.operations[0].afterStepReactions, false);
  assert.equal(record.approval.reactionBoundary, undefined, "no after-step pause is expected");
  // Committing the step neither pauses nor re-hosts it: before-step reactions already resolved.
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...operation, user: PLAYER, state: "pending"};
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
  assert.equal((await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  assert.equal(record.reactionPending, null);
  assert.equal(fixture.coordinator.records.size, 1);
});

test("a key pressed again while a step waits for an answer asks nobody twice, and the first step still plays", async () => {
  const fixture = movementReactionFixture({event: "movement.transition-proposed", beforeStepReaction: proposedStepReaction});
  const press = id => withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(
    {...checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}]}), id}, {}));
  const first = press("first");
  await until(() => latestReactionRequest(fixture));
  const request = latestReactionRequest(fixture);
  assert.equal(await press("again"), false);
  assert.equal(movementMessage(fixture.playerAuthority.errors.at(-1).error, {i18n: {localize: key => key}}), "WILDPATH.NOTICE.OwnMoveWaiting");
  assert.equal(latestReactionRequest(fixture), request, "no second window");
  await fixture.playerTransport.send(reactionResponse(request, "use"));
  assert.notEqual(await first, false, fixture.warnings.at(-1));
});

for ( const ownPrompt of [false, true] ) test(`a reaction left unanswered for its whole time ends the move in those words, and its prompt is withdrawn${ownPrompt ? " (the GM's own prompt: the host waits for it)" : ""}`, async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const fixture = movementReactionFixture({event: "movement.transition-proposed", beforeStepReaction: proposedStepReaction});
  const {resolveTriggeredEvent} = fixture.coordinator;
  if ( ownPrompt ) fixture.coordinator.resolveTriggeredEvent = async hosting => { await resolveTriggeredEvent(hosting); return new Promise(() => {}); };
  const prepared = {movement: {[fixture.token.id]: {waypoints: [pointForOffset(fixture.scene, {i: 2, j: 0})]}}};
  await prepareFoundryReactionCheckpoints(fixture.token, {}, prepared, PLAYER, fixture.playerAuthority, "checkpoint-root");
  const approval = withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(
    checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]}), {}));
  await until(() => latestReactionRequest(fixture));
  const request = latestReactionRequest(fixture);
  t.mock.timers.tick(10 * 60 * 1000 + 40);
  assert.equal(await approval, false);
  assert.equal(movementMessage(fixture.playerAuthority.errors.at(-1).error, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.ReactionUnanswered");
  assert.equal(fixture.playerAuthority.errors.length, 1, "told once");
  await until(() => fixture.hub.messages.some(message => (message.messageType === "RESOLUTION_ERROR") && (message.recipientUserId === PLAYER.id)));
  const withdrawn = fixture.hub.messages.find(message => (message.messageType === "RESOLUTION_ERROR") && (message.recipientUserId === PLAYER.id));
  assert.deepEqual([withdrawn.payload.code, withdrawn.requestId], ["RESOLUTION_UNANSWERED", request.requestId]);
  await fixture.playerTransport.send(reactionResponse(request, "use"));
  assert.equal(fixture.reactors[0].effects.length, 0, "a late answer does nothing");
});

test("a step nobody answers asks for the reactions to movement alone; one that is answered asks for the rest too", async () => {
  for ( const match of [false, true] ) {
    const asked = [];
    const fixture = movementReactionFixture({match, asked, event: "movement.transition-proposed", beforeStepReaction: proposedStepReaction});
    const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
    const approval = withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(operation, {}));
    if ( match ) {
      await until(() => latestReactionRequest(fixture));
      await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
    }
    assert.notEqual(await approval, false, fixture.warnings.at(-1));
    assert.deepEqual(asked.map(({resolutionKind}) => resolutionKind), match ? ["step", "movement"] : ["step"]);
  }
});

test("a reaction after a step asks for what may answer it with the Token that moved, not its refs alone", async () => {
  const asked = [];
  const fixture = movementReactionFixture({asked});
  await openMovementReaction(fixture);
  const {resolutionKind, token, scene, event} = asked.at(-1);
  assert.deepEqual([resolutionKind, token === fixture.token, scene === fixture.scene, event?.type], ["movement", true, true, "movement.transition"]);
});

test("after a before-step reaction the rest of the route is authorized again: a mover out of movement stops", async () => {
  const fixture = movementReactionFixture({event: "movement.transition-proposed", beforeStepReaction: proposedStepReaction});
  const prepared = {movement: {[fixture.token.id]: {waypoints: [pointForOffset(fixture.scene, {i: 2, j: 0})]}}};
  await prepareFoundryReactionCheckpoints(fixture.token, {}, prepared, PLAYER, fixture.playerAuthority, "checkpoint-root");
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  const approval = withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(operation, {}));
  await until(() => latestReactionRequest(fixture));
  // What the reaction did (a Sentinel's Speed 0, movement spent): the mover has none left when it is checked again.
  fixture.actor.system.resources.movement.value = 0;
  await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
  assert.equal(await approval, false, "the step that was approved before the reaction no longer is");
  assert.equal(fixture.gmAuthority.approvedMovements.size, 0);
});

/** Burning ground from the first field to the east: the mover's first step enters it. */
function burningGround() {
  const applied = [];
  const flag = {label: "Burning Ground"};
  const region = {id: "fire", flags: {wildpath: {area: flag}}};
  const inside = position => Number(position?.x) >= 50;
  return {applied, region, port: {
    hasCrossingAreas: () => true,
    entered: (token, {previous, position}) => (inside(position) && !inside(previous) ? [{region, flag}] : []),
    async apply(area, areaFlag, token, event) { applied.push([area.id, token.id, event]); return [{status: "completed"}]; }
  }};
}

for ( const kind of [null, "forced"] ) test(`a ${kind ?? "voluntary"} move into a lasting area is affected on entry and ${kind ? "continues" : "stops there, paying only the steps taken"}`, async () => {
  const hazard = burningGround();
  const fixture = movementReactionFixture({count: 0, kind, areas: hazard.port});
  fixture.scene.regions = new Map([["fire", hazard.region]]);
  const prepared = {movement: {[fixture.token.id]: {waypoints: [pointForOffset(fixture.scene, {i: 2, j: 0})]}}};
  await prepareFoundryReactionCheckpoints(fixture.token, {}, prepared, PLAYER, fixture.playerAuthority, "checkpoint-root");
  assert.equal(prepared.movement[fixture.token.id].waypoints.length, 2, "a Scene with an entry hazard checkpoints every step");
  const root = await openMovementReaction(fixture);
  assert.deepEqual(hazard.applied, [["fire", fixture.token.id, "area.entered"]]);
  if ( kind ) {
    assert.deepEqual([fixture.stopCount(), fixture.resumeCount()], [0, 1], "forced movement is not cut short");
    return;
  }
  assert.deepEqual([fixture.stopCount(), fixture.resumeCount()], [1, 0]);
  assert.equal(fixture.token.x, 50, "the mover stays where it entered");
  assert.equal(fixture.actor.system.resources.movement.value, 25, "the remaining movement is kept");
  assert.equal(progressOf(fixture, root).status, "interrupted");
  assert.equal(fixture.semanticEvents.gm.at(-1).data.interruption.reason, "entered-area");
});

test("the GM is told soon which creature's reaction a move waits for, and its mover that it waits, once, and not once it was answered", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const move = async () => {
    const fixture = movementReactionFixture({event: "movement.transition-proposed", beforeStepReaction: proposedStepReaction});
    const prepared = {movement: {[fixture.token.id]: {waypoints: [pointForOffset(fixture.scene, {i: 2, j: 0})]}}};
    await prepareFoundryReactionCheckpoints(fixture.token, {}, prepared, PLAYER, fixture.playerAuthority, "checkpoint-root");
    const approval = withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]}), {}));
    for ( let turn = 0; (turn < 200) && !latestReactionRequest(fixture); turn++ ) await Promise.resolve();
    return {fixture, approval};
  };
  const {fixture} = await move();
  t.mock.timers.tick(REACTION_NOTICE_MS - 1);
  assert.deepEqual(fixture.waitingTold, []);
  t.mock.timers.tick(1);
  t.mock.timers.tick(60_000);
  assert.deepEqual([fixture.waitingTold.length, fixture.waitingTold.mover], [1, 1]);
  assert.deepEqual([fixture.waitingTold[0][0], fixture.waitingTold[0][1].map(reactor => reactor.actorId)], [[PLAYER.id], ["reactor-0"]]);
  const answered = await move();
  await answered.fixture.playerTransport.send(reactionResponse(latestReactionRequest(answered.fixture), "decline"));
  for ( let turn = 0; turn < 200; turn++ ) await Promise.resolve();
  t.mock.timers.tick(60_000);
  assert.deepEqual([...answered.fixture.waitingTold], []);
  assert.equal(answered.fixture.waitingTold.mover, undefined);
});

test("a jump's steps are told as in the air until the one that lands", async () => {
  const steps = [];
  const fixture = movementReactionFixture({count: 0, areas: {hasCrossingAreas: () => true,
    entered: (token, step) => { steps.push([step.previous.airborne, step.position.airborne]); return []; }}});
  fixture.actor.system.abilities = {might: {value: 30}};
  const jumping = movement => { for ( const waypoint of [...movement.passed.waypoints, ...movement.pending.waypoints] ) waypoint.action = "jump"; return movement; };
  const first = jumping(checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]}));
  await approveCheckpoint(fixture, first);
  assert.deepEqual(steps.at(-1), [false, true]);
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...first, user: PLAYER, state: "pending"};
  await onFoundryV14MoveToken(fixture.token, first, {}, PLAYER, {game: fixture.playerGame});
  await onFoundryV14MoveToken(fixture.token, first, {}, PLAYER, {game: fixture.gmGame});
  await approveCheckpoint(fixture, jumping(checkpointOperation(fixture.token, {id: "second", chain: ["checkpoint-root"], passedCount: 1, offsets: [{i: 2, j: 0}]})));
  assert.deepEqual(steps.at(-1), [true, false], "it lands");
});

test("a jump stopped in the air comes down on what lies there, once; a Prone creature's jump is a crawl through it", async () => {
  const hazard = burningGround();
  const covers = ({x, airborne}) => (Number(x) >= 50) && !airborne;
  hazard.port.entered = (token, {previous, position}) => (covers(position) && !covers(previous) ? [{region: hazard.region, flag: {}}] : []);
  const step = async ({prone=false}={}) => {
    hazard.applied.length = 0;
    const fixture = movementReactionFixture({count: 0, areas: hazard.port});
    fixture.scene.regions = new Map([["fire", hazard.region]]);
    fixture.actor.system.abilities = {might: {value: 30}};
    fixture.actor.statuses = new Set(prone ? ["prone"] : []);
    const jump = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
    for ( const waypoint of [...jump.passed.waypoints, ...jump.pending.waypoints] ) waypoint.action = "jump";
    await approveCheckpoint(fixture, jump);
    fixture.token.setOffset({i: 1, j: 0});
    fixture.token.movement = {...jump, user: PLAYER, state: "pending"};
    await onFoundryV14MoveToken(fixture.token, jump, {}, PLAYER, {game: fixture.gmGame});
    return {fixture, jump};
  };
  const {fixture, jump} = await step();
  assert.deepEqual(hazard.applied, [], "over it");
  fixture.token.movement = {...jump, user: PLAYER, state: "stopped", pending: {waypoints: []}};
  for ( let told = 0; told < 2; told++ ) await onFoundryV14StopToken(fixture.token, {game: fixture.gmGame});
  assert.deepEqual(hazard.applied, [["fire", fixture.token.id, "area.entered"]]);
  await step({prone: true});
  assert.equal(hazard.applied.length, 1, "in it at once");
});

for ( const late of [false, true] ) test(`an area that moves the creature it stopped, ${late ? "as in a fall once the move has ended" : "at once"}, tells nobody that the move failed`, async () => {
  const hazard = burningGround();
  const fixture = movementReactionFixture({count: 0, areas: hazard.port});
  fixture.scene.regions = new Map([["fire", hazard.region]]);
  let stopped = null;
  const moved = async () => {
    // The push is a move of its own: Foundry stops the held one, whose Token stands elsewhere by the time that is told.
    fixture.token.setOffset({i: 1, j: 2});
    fixture.token.movement = {...fixture.token.movement, state: "stopped"};
    stopped = await onFoundryV14StopToken(fixture.token, {game: fixture.gmGame});
  };
  hazard.port.apply = async () => {
    if ( !late ) await moved();
    return [{status: "completed"}];
  };
  const prepared = {movement: {[fixture.token.id]: {waypoints: [pointForOffset(fixture.scene, {i: 2, j: 0})]}}};
  await prepareFoundryReactionCheckpoints(fixture.token, {}, prepared, PLAYER, fixture.playerAuthority, "checkpoint-root");
  const root = await openMovementReaction(fixture);
  if ( late ) await moved();
  assert.equal(stopped?.ok, true, stopped?.reason);
  assert.equal(progressOf(fixture, root).status, "interrupted");
  assert.equal(fixture.semanticEvents.gm.at(-1).data.interruption.reason, "entered-area", "its mover is still told what stopped it");
  assert.equal(fixture.actor.system.resources.movement.value, 25, "only the step taken is paid");
});

test("a mover's own aura enters a creature it sweeps over, without holding the mover", async () => {
  const applied = [];
  const flag = {label: "Guardian Aura"};
  const aura = {id: "aura", flags: {wildpath: {area: flag}}};
  const goblin = {id: "goblin"};
  const port = {
    hasCrossingAreas: () => true,
    entered: () => [],
    swept: (token, {position}) => (Number(position?.x) === 50 ? [{region: aura, flag, tokens: [goblin]}] : []),
    async apply(area, areaFlag, token, event, options) { applied.push([area.id, token.id, event, options?.swept]); return [{status: "completed"}]; }
  };
  const fixture = movementReactionFixture({count: 0, areas: port});
  fixture.scene.regions = new Map([["aura", aura]]);
  fixture.scene.tokens.set("goblin", goblin);
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  await approveCheckpoint(fixture, operation);
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...operation, user: PLAYER, state: "pending"};
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
  assert.equal(fixture.token.movement.state, "pending", "the mover is not held by its own aura");
  assert.equal((await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  assert.deepEqual(applied, [["aura", "goblin", "area.entered", true]], "as its anchor's step (swept), for a mover: \"anchor\" trigger");
  assert.equal(fixture.stopCount(), 0, "the mover's own aura never stops it");
});

/** A mover whose own barring emanation presses a creature as it steps onto x 50; `pressed` names each area ended by it. */
function pressingFixture() {
  const pressed = [];
  const shell = {id: "shell", flags: {wildpath: {area: {label: "Antilife Shell"}}}};
  const port = {
    hasCrossingAreas: () => true,
    entered: () => [],
    pressed: (token, {position}) => (Number(position?.x) === 50 ? [shell] : []),
    async press(region) { pressed.push(region.id); }
  };
  const fixture = movementReactionFixture({count: 0, areas: port});
  fixture.scene.regions = new Map([["shell", shell]]);
  return {fixture, pressed};
}

test("a mover's step that presses its own barring emanation across a creature ends it once the step commits", async () => {
  const {fixture, pressed} = pressingFixture();
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  await approveCheckpoint(fixture, operation);
  assert.deepEqual(pressed, [], "nothing ends on approval");
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...operation, user: PLAYER, state: "pending"};
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
  assert.equal(fixture.token.movement.state, "pending", "pressing its own area never holds the mover");
  assert.equal((await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  assert.deepEqual(pressed, ["shell"], "it ends once, after the step commits");
  assert.deepEqual(fixture.notices.player.filter(notice => notice.type === "areaPressed"), [{type: "areaPressed", area: "Antilife Shell"}],
    "its moving player is told, once (live QA round 1)");
  assert.deepEqual(fixture.notices.gm.filter(notice => notice.type === "areaPressed"), [], "the GM is told by the area as it ends");
  assert.equal(fixture.stopCount(), 0, "and the mover goes on");
});

test("a pressed area ended by the GM's retried payment is told to its moving player", async () => {
  const {fixture, pressed} = pressingFixture();
  const original = fixture.persistence.updateActor;
  let fail = true;
  fixture.persistence.updateActor = async args => {
    if ( fail ) { fail = false; throw new Error("Test movement payment failure"); }
    return original(args);
  };
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  await approveCheckpoint(fixture, operation);
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...operation, user: PLAYER, state: "pending"};
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
  assert.equal((await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame})).ok, false);
  assert.deepEqual(pressed, [], "an unpaid step ends nothing");
  const {completion} = buildFoundryMovementCompletion({tokenDocument: fixture.token, movement: operation,
    user: PLAYER, game: fixture.playerGame});
  await fixture.playerAuthority.commitMovementCompletion(completion);
  assert.deepEqual(pressed, ["shell"], "the retried payment ends it");
  assert.deepEqual(fixture.notices.player.filter(notice => notice.type === "areaPressed"), [{type: "areaPressed", area: "Antilife Shell"}],
    "through the commit message's result too");
});

test("a movement result for a movement this client never asked for tells it of no ended area", async () => {
  const fixture = movementReactionFixture({count: 0});
  const result = await fixture.playerAuthority.handleEnvelope(createResolutionSocketEnvelope({messageType: "MOVEMENT_RESULT",
    senderUserId: OTHER_PLAYER.id, recipientUserId: PLAYER.id, resolutionId: "movement:forged",
    payload: {result: {ok: true, pressedAreas: ["Wall of Force"]}}}));
  assert.equal(result.ok, true);
  assert.deepEqual(fixture.notices.player.filter(notice => notice.type === "areaPressed"), [], "another player can't forge the notice");
});

test("a step out of a lasting area is affected on leaving it, and the mover goes on", async () => {
  const applied = [];
  const flag = {label: "Clinging Mire"};
  const mire = {id: "mire", flags: {wildpath: {area: flag}}};
  const inside = position => Number(position?.x) < 50;
  const port = {
    hasCrossingAreas: () => true,
    entered: () => [],
    exited: (token, {previous, position}) => (inside(previous) && !inside(position) ? [{region: mire, flag}] : []),
    async apply(area, areaFlag, token, event, {position}={}) {
      applied.push([area.id, token.id, event]);
      ended.push([position?.x, position?.y]);
      return [{status: "completed"}];
    }
  };
  const ended = [];
  const fixture = movementReactionFixture({count: 0, areas: port});
  fixture.scene.regions = new Map([["mire", mire]]);
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  await approveCheckpoint(fixture, operation);
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...operation, user: PLAYER, state: "pending"};
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
  assert.equal(fixture.token.movement.state, "pending", "leaving an area does not hold the mover");
  assert.equal((await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  assert.deepEqual(applied, [["mire", fixture.token.id, "area.exited"]]);
  assert.deepEqual(ended, [[operation.passed.waypoints[0].x, operation.passed.waypoints[0].y]],
    "judged where the step ended (an overlapping area takes over what the mire held there)");
  assert.equal(fixture.stopCount(), 0, "nor stops it");
});

test("a step moved in a lasting area applies it once with the feet moved there, and the mover goes on", async () => {
  const applied = [];
  const flag = {label: "Thorns"};
  const thorns = {id: "thorns", flags: {wildpath: {area: flag}}};
  const port = {
    hasCrossingAreas: () => true,
    entered: () => [],
    moved: (token, {previous, position}) => [{region: thorns, flag, feet: Number(position?.x) - Number(previous?.x) === 50 ? 5 : 0}],
    async apply(area, areaFlag, token, event, {feet}={}) { applied.push([area.id, token.id, event, feet]); return [{status: "completed"}]; }
  };
  const fixture = movementReactionFixture({count: 0, areas: port});
  fixture.scene.regions = new Map([["thorns", thorns]]);
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  await approveCheckpoint(fixture, operation);
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...operation, user: PLAYER, state: "pending"};
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
  assert.equal(fixture.token.movement.state, "pending", "moving in an area does not hold the mover");
  assert.equal((await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  assert.deepEqual(applied, [["thorns", fixture.token.id, "area.moved", 5]], "once, on the GM, with the step's feet");
  assert.equal(fixture.stopCount(), 0, "nor stops it");
});

for ( const kind of ["forced", "teleport"] ) test(`a ${kind} move ${kind === "forced" ? "moves" : "never moves"} in a lasting area`, async () => {
  const applied = [];
  const flag = {label: "Thorns"};
  const thorns = {id: "thorns", flags: {wildpath: {area: flag}}};
  const port = {hasCrossingAreas: () => true, entered: () => [], moved: () => [{region: thorns, flag, feet: 5}],
    async apply(area, areaFlag, token, event, {feet}={}) { applied.push([event, feet]); return [{status: "completed"}]; }};
  const fixture = movementReactionFixture({count: 0, kind, areas: port});
  fixture.scene.regions = new Map([["thorns", thorns]]);
  await openMovementReaction(fixture);
  assert.deepEqual(applied, kind === "forced" ? [["area.moved", 5]] : [], "a teleport travels no distance in it");
});

test("a grid space up or down is a step of its own; a change within one goes with the step beside it", async () => {
  const route = async (...points) => {
    const fixture = movementReactionFixture({count: 0, areas: burningGround().port});
    fixture.token.getCompleteMovementPath = waypoints => waypoints.map(point => ({...point}));
    const waypoints = points.map(([x, elevation]) => ({x, y: 0, elevation}));
    const operation = {movement: {[fixture.token.id]: {waypoints}}};
    await prepareFoundryReactionCheckpoints(fixture.token, {}, operation, PLAYER, fixture.playerAuthority, "climb");
    const prepared = operation.movement[fixture.token.id].waypoints;
    const cut = prepared.findIndex(point => point.checkpoint) + 1;
    const movement = {id: "climb", chain: [], subpathId: "climb", split: false, origin: fixture.token.toObject(true), destination: prepared[cut - 1],
      method: "drag", constrained: false, passed: {waypoints: prepared.slice(0, cut)}, pending: {waypoints: prepared.slice(cut)}};
    const allowed = await withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(movement, {}));
    assert.notEqual(allowed, false, fixture.playerAuthority.errors.at(-1)?.error?.reason);
    return prepared.map(point => point.checkpoint);
  };
  assert.deepEqual(await route([0, 5], [50, 5], [100, 10]), [true, true, true], "up, then along, then both at once");
  assert.deepEqual(await route([0, 5], [0, 10]), [true, true], "straight up");
  assert.deepEqual(await route([0, 3], [50, 3], [100, 3]), [false, true, true], "a little up, then along");
  assert.deepEqual(await route([50, 0], [50, 3], [100, 3]), [true, false, true], "a little up on the way");
  assert.deepEqual(await route([50, 0], [100, 0], [100, 3]), [true, false, true], "a little up at the end");
});

/** Stands `fixture`'s Token where it is at `elevation`. */
function standAt(fixture, elevation) {
  fixture.token.elevation = elevation;
  fixture.token.setSourceOffset({i: 0, j: 0});
}

/** Moves `fixture`'s Token through `points` ([x, elevation]) as Foundry walks them: a grid space along and up at a time. */
async function climb(fixture, id, points, {diagonals=0, user=PLAYER}={}) {
  fixture.scene.grid.diagonals = diagonals;
  fixture.token.getCompleteMovementPath = waypoints => waypoints.flatMap((to, index) => {
    const from = waypoints[index - 1];
    if ( !from ) return [{...to}];
    const parts = Math.max(1, Math.abs(to.x - from.x) / 50, Math.ceil(Math.abs(to.elevation - from.elevation) / 5));
    return Array.from({length: parts}, (_, part) => ({...to, x: from.x + ((to.x - from.x) * (part + 1) / parts),
      elevation: from.elevation + ((to.elevation - from.elevation) * (part + 1) / parts)}));
  });
  const origin = fixture.token.toObject(true);
  const waypoints = points.map(([x, elevation]) => ({x, y: 0, elevation, action: "fly"}));
  const movement = {id, chain: [], subpathId: id, origin, destination: waypoints.at(-1), method: "drag",
    passed: {waypoints}, pending: {waypoints: []}, finished: Promise.resolve(true)};
  const game = user.isGM ? fixture.gmGame : fixture.playerGame;
  if ( (await withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(movement, {}), {game})) === false ) return false;
  fixture.token.elevation = waypoints.at(-1).elevation;
  fixture.token.setSourceOffset(fixture.scene.grid.getOffset(waypoints.at(-1)));
  assert.equal((await fireMoveTokenHook(fixture, {movement, user})).committed, true, fixture.gmAuthority.errors.at(-1)?.reason);
  moveTokenToOffset(fixture.token, fixture.scene.grid.getOffset(waypoints.at(-1)));
  return true;
}

test("movement up and down costs feet: straight, on a slant by the Scene's own rule, and no further than the Speed goes", async () => {
  const spent = async (points, options, elevation=0) => {
    const fixture = fightFixture();
    fixture.actor.system.speeds = {walk: 30, fly: 60};
    standAt(fixture, elevation);
    return (await climb(fixture, "fly", points, options)) ? fixture.spent() : null;
  };
  assert.equal(await spent([[0, 15]]), 15);
  assert.equal(await spent([[0, 0]], {}, 15), 15, "down as up");
  assert.equal(await spent([[100, 10]]), 10, "along and up at once is one diagonal a space");
  assert.equal(await spent([[100, 10]], {diagonals: 3}), 20, "rectilinear");
  assert.equal(await spent([[100, 10]], {diagonals: 4}), 15, "every second one double");
  assert.equal(await spent([[100, 10]], {diagonals: 1}), 14, "exact, the whole move rounded down");
  assert.equal(await spent([[0, 3]]), 0, "within one space nothing");
  assert.equal(await spent([[0, 60]]), 60);
  assert.equal(await spent([[0, 65]]), null, "past its Speed");
  assert.equal(await spent([[0, 65]], {user: GM}), null, "the GM's too, as along the ground");
});

test("an undo of a rise gives its feet back; a fall and a creature outside a fight pay none", async () => {
  const fixture = fightFixture();
  fixture.actor.system.speeds = {walk: 30, fly: 30};
  standAt(fixture, 0);
  assert.equal(await climb(fixture, "up", [[0, 10]]), true, fixture.warnings.at(-1));
  assert.equal(fixture.spent(), 10);
  const back = {...fixture.token.toObject(true), elevation: 0, action: "displace", movementId: "back", subpathId: "back"};
  const undo = {id: "back", chain: [], subpathId: "back", origin: fixture.token.toObject(true), destination: back, method: "undo",
    passed: {waypoints: [back]}, pending: {waypoints: []}, finished: Promise.resolve(true), wildpath: {movementKind: "teleport"}};
  await withFoundryGlobals(fixture, async () => assert.notEqual(await fixture.token._preUpdateMovement(undo, {}), false, fixture.warnings.at(-1)));
  standAt(fixture, 0);
  await fireMoveTokenHook(fixture, {movement: undo});
  assert.equal(fixture.spent(), 0);

  const falling = fightFixture();
  standAt(falling, 40);
  const {intent} = buildFoundryMovementIntent({tokenDocument: falling.token, user: GM, game: falling.gmGame,
    movement: {id: "fall", origin: falling.token.toObject(true), destination: {...falling.token.toObject(true), elevation: 0},
      passed: {waypoints: [{...falling.token.toObject(true), elevation: 0}]}, pending: {waypoints: []}, wildpath: {movementKind: "forced"}}});
  const fell = await authorizeFoundryMovementIntent({game: falling.gmGame, intent});
  assert.deepEqual([fell.approved, fell.payment.actorResourceAmount, fell.path.anchors.length, fell.path.levels], [true, 0, 1, undefined]);
});

test("on a slant, a waypoint Foundry adds at a Region's edge is no step of its own, unless the move stops there", () => {
  const walked = (points, elevation=0) => {
    const {token, scene, playerGame} = createMovementRuntimeFixture();
    token.elevation = elevation;
    token.setSourceOffset({i: 0, j: 0});
    token.getCompleteMovementPath = waypoints => waypoints;
    const waypoints = points.map(([x, height, checkpoint=false]) => ({x, y: 0, elevation: height, action: "fly", checkpoint}));
    const {intent} = buildFoundryMovementIntent({tokenDocument: token, user: PLAYER, game: playerGame,
      movement: {id: "slant", origin: token.toObject(true), destination: waypoints.at(-1), passed: {waypoints}, pending: {waypoints: []}}});
    const {path} = foundryMovementIntentToMovementPath({intent, tokenDocument: token, scene});
    return path.anchors.map(({x}, index) => `${x}:${path.levels[index].bottom}`);
  };
  assert.deepEqual(walked([[10, 4], [50, 0]], 5), ["0:1", "1:0"], "down, early in the step");
  assert.deepEqual(walked([[15, 3.5], [40, 1], [50, 0], [90, 0], [100, 0]], 5), ["0:1", "1:0", "2:0"], "two edges, then level");
  assert.deepEqual(walked([[40, 4], [50, 5], [90, 9], [100, 10]]), ["0:0", "1:1", "2:2"], "up");
  assert.deepEqual(walked([[10, 4, true], [50, 0]], 5), ["0:1", "0:0", "1:0"], "where it stops it has come down");
  assert.deepEqual(walked([[0, 5], [50, 5]]), ["0:0", "0:1", "1:1"], "a corner is no slant");
});

test("a flight a reaction stops goes on by the Scene's count of diagonals, and pays each step once", async () => {
  const fixture = movementReactionFixture();
  fixture.scene.grid.diagonals = 4;
  standAt(fixture, 0);
  fixture.token.getCompleteMovementPath = waypoints => waypoints.map(point => ({...point}));
  const fly = async ({id, chain=[], places, state}) => {
    const waypoints = places.map(([x, elevation], index) => ({x, y: 0, elevation, action: "walk", checkpoint: true,
      movementId: index ? null : id, subpathId: "one", userId: PLAYER.id}));
    const movement = {id, chain, subpathId: "one", origin: fixture.token.toObject(true), destination: waypoints[0], method: "drag", passed: {waypoints: waypoints.slice(0, 1)},
      pending: {waypoints: waypoints.slice(1)}, finished: (state === "completed") ? Promise.resolve(true) : new Promise(() => {})};
    await approveCheckpoint(fixture, movement);
    standAt(fixture, places[0][1]);
    fixture.token.setOffset({i: places[0][0] / 50, j: 0});
    fixture.token.movement = {...movement, user: PLAYER, state};
    if ( state === "pending" ) await onFoundryV14MoveToken(fixture.token, movement, {}, PLAYER, {game: fixture.playerGame});
    return onFoundryV14MoveToken(fixture.token, movement, {}, PLAYER, {game: fixture.gmGame});
  };
  assert.equal((await fly({id: "one", places: [[50, 5], [100, 10]], state: "pending"})).ok, true);
  assert.equal(fixture.actor.system.resources.movement.value, 25);
  await useMovementReactionThroughFoundryPrompt(fixture);
  assert.equal(fixture.resumeCount(), 1, fixture.warnings.at(-1));
  assert.equal((await fly({id: "two", chain: ["one"], places: [[100, 10]], state: "completed"})).ok, true);
  assert.equal(fixture.actor.system.resources.movement.value, 15, "5 and then 10 feet");
});

for ( const event of ["area.entered", "area.moved", "area.exited"] ) test(`a change of height alone tells the lasting area it goes ${event === "area.exited" ? "out of" : "into"} (${event}), once`, async () => {
  const applied = [];
  const flag = {label: "Webs"};
  const webs = {id: "webs", flags: {wildpath: {area: flag}}};
  const crossed = (token, {previous, position}) => ((previous.elevation !== position.elevation) ? [{region: webs, flag, feet: 5}] : []);
  const port = {hasCrossingAreas: () => true, entered: () => [], [event.slice("area.".length)]: crossed,
    async apply(area, areaFlag, token, areaEvent, {feet}={}) { applied.push([area.id, areaEvent, feet]); return [{status: "completed"}]; }};
  const fixture = movementReactionFixture({count: 0, areas: port});
  fixture.scene.regions = new Map([["webs", webs]]);
  standAt(fixture, 0);
  fixture.token.getCompleteMovementPath = waypoints => waypoints.map(point => ({...point}));
  const down = {...fixture.token.toObject(true), elevation: 10};
  const movement = {id: "drop", chain: [], subpathId: "drop", origin: fixture.token.toObject(true), destination: down, method: "config",
    passed: {waypoints: [down]}, pending: {waypoints: []}, finished: Promise.resolve(true)};
  await approveCheckpoint(fixture, movement);
  assert.deepEqual(applied, [], "not before it moved");
  standAt(fixture, 10);
  fixture.token.movement = {...movement, user: PLAYER, state: "completed"};
  for ( let times = 0; times < 2; times++ ) await onFoundryV14MoveToken(fixture.token, movement, {}, PLAYER, {game: fixture.gmGame});
  assert.deepEqual(applied, [["webs", event, event === "area.moved" ? 5 : 0]]);
  assert.equal(fixture.actor.system.resources.movement.value, 20, "a height costs its feet");
});

test("a route that ends by rising enters the ground it walked onto, and leaves it once that answered", async () => {
  const applied = [];
  const flag = {label: "Grease"};
  const grease = {id: "grease", flags: {wildpath: {area: flag}}};
  const inside = ({x, elevation}) => (x >= 50) && !elevation;
  const crossed = (from, to) => (token, step) => ((inside(step[from]) && !inside(step[to])) ? [{region: grease, flag}] : []);
  const port = {hasCrossingAreas: () => true, entered: crossed("position", "previous"), exited: crossed("previous", "position"),
    async apply(area, areaFlag, token, event) { applied.push(event); return [{status: "completed"}]; }};
  const fixture = movementReactionFixture({count: 0, areas: port});
  fixture.scene.regions = new Map([["grease", grease]]);
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}]});
  const [along] = operation.passed.waypoints;
  // Within one grid space: a whole space up would be a step of its own.
  operation.passed.waypoints = [{...along, checkpoint: false}, {...along, elevation: 3}];
  operation.destination = {...operation.destination, elevation: 3};
  await approveCheckpoint(fixture, operation);
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.elevation = 3;
  fixture.token.movement = {...operation, user: PLAYER, state: "completed"};
  for ( let times = 0; times < 2; times++ ) await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame});
  assert.deepEqual(applied, ["area.entered", "area.exited"]);
});

test("a step is Difficult Terrain by the height it ends at, not the one it began at", async () => {
  const cost = async (from, to) => {
    const fixture = createMovementRuntimeFixture({tokenOptions: {elevation: from}});
    fixture.token.getCompleteMovementPath = waypoints => waypoints.map(point => ({...point}));
    // Grease on the floor.
    fixture.scene.regions = [{behaviors: [{type: "modifyMovementCost", system: {difficulties: {walk: 2}}}], testPoint: ({elevation}) => elevation === 0}];
    const movement = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}]});
    for ( const point of [movement.passed.waypoints[0], movement.destination] ) point.elevation = to;
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, movement, user: PLAYER, game: fixture.playerGame});
    const approval = await fixture.playerAuthority.requestMovementApproval(intent);
    assert.equal(approval.approved, true, approval.reason);
    return approval.payment.actorResourceAmount;
  };
  assert.deepEqual([await cost(0, 0), await cost(0, 5), await cost(5, 0), await cost(5, 5)], [10, 5, 10, 5]);
});

// Foundry puts an intermediate waypoint where a Token crosses a Region with behaviours (Difficult Terrain), so the
// step's own end is the last passed waypoint, not the first.
for ( const event of ["area.entered", "area.exited"] ) test(`a step through a Region boundary waypoint still counts as ${event}`, async () => {
  const applied = [];
  const flag = {label: "Webs"};
  const webs = {id: "webs", flags: {wildpath: {area: flag}}};
  const inWebs = position => (event === "area.entered" ? Number(position?.x) >= 50 : Number(position?.x) < 50);
  const crossed = (token, {previous, position}) => (inWebs(position) !== inWebs(previous) ? [{region: webs, flag}] : []);
  const port = {
    hasCrossingAreas: () => true,
    entered: event === "area.entered" ? crossed : () => [],
    exited: event === "area.exited" ? crossed : () => [],
    async apply(area, areaFlag, token, areaEvent) { applied.push([area.id, token.id, areaEvent]); return [{status: "completed"}]; }
  };
  const fixture = movementReactionFixture({count: 0, areas: port});
  fixture.scene.regions = new Map([["webs", webs]]);
  const operation = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  operation.passed.waypoints.unshift({...operation.passed.waypoints[0], x: 49, checkpoint: false, intermediate: true});
  await approveCheckpoint(fixture, operation);
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...operation, user: PLAYER, state: "pending"};
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame});
  assert.deepEqual(applied, [["webs", fixture.token.id, event]]);
});

test("a stop at a Region's edge inside the mover's own space takes no step; the next step answers as usual", async () => {
  const {port, applied, region} = burningGround();
  const fixture = movementReactionFixture({count: 0, areas: port});
  fixture.scene.regions = new Map([["fire", region]]);
  const edge = checkpointOperation(fixture.token, {passedCount: 0, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  const stop = {...edge.pending.waypoints[0], x: 10, checkpoint: false, intermediate: true, movementId: edge.id};
  Object.assign(edge, {destination: stop, passed: {waypoints: [stop]}});
  await approveCheckpoint(fixture, edge);
  fixture.token.movement = {...edge, user: PLAYER, state: "pending"};
  assert.equal((await onFoundryV14MoveToken(fixture.token, edge, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  assert.equal(fixture.actor.system.resources.movement.value, 30, "nothing paid yet");
  const next = checkpointOperation(fixture.token, {id: "step", chain: [edge.id], passedCount: 1, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  await approveCheckpoint(fixture, next);
  fixture.token.setOffset({i: 1, j: 0});
  fixture.token.movement = {...next, user: PLAYER, state: "pending"};
  assert.equal((await onFoundryV14MoveToken(fixture.token, next, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  assert.equal(fixture.actor.system.resources.movement.value, 25);
  assert.equal(applied.length, 1, "the area the step entered acts once");
});

test("movement with an empty reaction provider retains the uninterrupted no-trigger path", async () => {
  const fixture = movementReactionFixture({count: 0});
  const operation = checkpointOperation(fixture.token, {passedCount: 2, offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
  await approveCheckpoint(fixture, operation);
  fixture.token.setOffset({i: 2, j: 0});
  fixture.token.movement = {...operation, state: "completed", user: PLAYER};
  await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.playerGame});
  assert.equal((await onFoundryV14MoveToken(fixture.token, operation, {}, PLAYER, {game: fixture.gmGame})).ok, true);
  assert.equal(fixture.resumeCount(), 0);
  assert.equal(fixture.coordinator.records.size, 0);
  assert.equal(fixture.actor.system.resources.movement.value, 20);
  assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type),
    ["movement.started", "movement.transition", "movement.transition", "movement.completed"]);
  assert.equal(fixture.semanticEvents.player.length, 0);
});

test("the runtime supplies creatures' spaces: a hostile Token blocks a Player's move, unless the world turns it off or the GM drags", async () => {
  const approve = async ({blocks=null, user=PLAYER, disposition=-1, to=2}={}) => {
    const fixture = createMovementRuntimeFixture();
    const orc = fakeTokenDocument({id: "orc", actor: fakeActor("orc", {owners: []}), scene: fixture.scene, offset: {i: 1, j: 0}});
    orc.disposition = disposition;
    const settings = fixture.gmGame.settings.get;
    fixture.gmGame.settings.get = (namespace, key) => ((key === "creaturesBlockMovement") && (blocks !== null) ? blocks
      : settings(namespace, key));
    const game = (user === GM) ? fixture.gmGame : fixture.playerGame;
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token,
      movement: movementOperation(fixture.token, {offsets: [{i: to, j: 0}]}), user, game});
    return ((user === GM) ? fixture.gmAuthority : fixture.playerAuthority).requestMovementApproval(intent);
  };
  const blocked = await approve();
  assert.deepEqual([blocked.approved, blocked.code], [false, "OCCUPANCY_BLOCKED"], "through a hostile Medium creature");
  assert.equal((await approve({disposition: 1})).approved, true, "through an ally");
  assert.equal((await approve({disposition: 1, to: 1})).approved, false, "ending in an ally's space");
  assert.equal((await approve({blocks: false})).approved, true, "the world setting off: as before");
  assert.equal((await approve({user: GM})).approved, true, "the GM's own drag");
});

test("the authority charges a Prone creature's walk as a crawl, and refuses one its Speed can't pay", async () => {
  const approve = async (steps, ...statuses) => {
    const fixture = createMovementRuntimeFixture();
    fixture.actor.statuses = new Set(statuses);
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, user: PLAYER, game: fixture.playerGame,
      movement: movementOperation(fixture.token, {offsets: Array.from({length: steps}, (_, index) => ({i: index + 1, j: 0}))})});
    const {approved, payment} = await fixture.playerAuthority.requestMovementApproval(intent);
    return [approved, payment?.actorResourceAmount];
  };
  assert.deepEqual(await approve(3), [true, 15]);
  assert.deepEqual(await approve(3, "prone"), [true, 30]);
  assert.equal((await approve(4))[0], true);
  assert.equal((await approve(4, "prone"))[0], false, "20 feet of crawling costs 40 of 30");
});

test("the authority charges a grappler's walk double as it drags its creature, on top of a crawl or Difficult Terrain", async () => {
  const approve = async (steps, {size="medium", statuses=[], rubble=false}={}) => {
    const fixture = createMovementRuntimeFixture();
    fixture.actor.statuses = new Set(statuses);
    if ( rubble ) fixture.scene.regions = [{behaviors: [{type: "modifyMovementCost", system: {difficulties: {walk: 2}}}], testPoint: () => true}];
    const hold = {statuses: new Set(["grappled"]), flags: {wildpath: {conditionEffect: {sourceRef: fixture.actor.uuid,
      metadata: {endsWhen: {when: "sourceFar", feet: 5}}}}}};
    // Beside the space the walk starts on, one along the other axis: the first step stays within reach.
    fakeTokenDocument({id: "held", scene: fixture.scene, offset: {i: 0, j: 1},
      actor: {id: "held", uuid: "Actor.held", effects: [hold], statuses: new Set(["grappled"]), system: {traits: {size}}}});
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, user: PLAYER, game: fixture.playerGame,
      movement: movementOperation(fixture.token, {offsets: Array.from({length: steps}, (_, index) => ({i: index + 1, j: 0}))})});
    const {approved, payment} = await fixture.playerAuthority.requestMovementApproval(intent);
    return [approved, payment?.actorResourceAmount];
  };
  assert.deepEqual(await approve(1), [true, 5], "still beside it");
  assert.deepEqual(await approve(2), [true, 15]);
  assert.deepEqual(await approve(2, {size: "tiny"}), [true, 10], "a Tiny creature");
  assert.deepEqual(await approve(2, {statuses: ["prone"]}), [true, 25], "crawling");
  assert.deepEqual(await approve(2, {rubble: true}), [true, 25], "through rubble");
});

test("Difficult Terrain and a mode's extra cost add up: 3 feet a foot for a Prone creature, in feet or in fields", async () => {
  const approve = async (steps, {statuses=[], mode="distance", action="walk", speed=30}={}) => {
    const fixture = createMovementRuntimeFixture({measurementMode: mode});
    fixture.actor.statuses = new Set(statuses);
    fixture.actor.system.resources.movement = {value: speed, max: speed, spent: 0};
    // Rubble on the first two fields.
    fixture.scene.regions = [{behaviors: [{type: "modifyMovementCost", system: {difficulties: {walk: 2}}}], testPoint: ({x}) => (x > 50) && (x < 150)}];
    const movement = movementOperation(fixture.token, {mode: action, offsets: Array.from({length: steps}, (_, index) => ({i: index + 1, j: 0}))});
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, user: PLAYER, game: fixture.playerGame, movement});
    const {approved, payment} = await fixture.playerAuthority.requestMovementApproval(intent);
    return [approved, payment?.actorResourceAmount];
  };
  for ( const mode of ["distance", "fields"] ) {
    assert.deepEqual(await approve(1, {mode}), [true, 10]);
    assert.deepEqual(await approve(1, {mode, statuses: ["prone"]}), [true, 15], mode);
    assert.deepEqual(await approve(2, {mode, statuses: ["prone"]}), [true, 30], mode);
    assert.equal((await approve(3, {mode, statuses: ["prone"]}))[0], false, mode);
    assert.deepEqual(await approve(1, {mode, action: "climb"}), [true, 15], "climbing with no climb Speed too");
    assert.deepEqual(await approve(1, {mode, statuses: ["prone"], speed: 15}), [true, 15], "an odd number of fields is spent whole");
  }
});

test("in an encounter a Prone creature can't fly or burrow, and its swim or climb is a crawl; outside one it moves freely", async t => {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const approve = async (action, {started=true}={}) => {
    const fixture = createMovementRuntimeFixture();
    Object.assign(fixture.actor, {statuses: new Set(["prone"])});
    fixture.actor.system.speeds = {walk: 30, fly: 60, swim: 60, climb: 60, burrow: 60};
    globalThis.game = {combats: [{started, combatants: [{actor: fixture.actor}]}]};
    const movement = movementOperation(fixture.token, {mode: action, offsets: [{i: 1, j: 0}]});
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, user: PLAYER, game: fixture.playerGame, movement});
    const {approved, code, payment} = await fixture.playerAuthority.requestMovementApproval(intent);
    return approved ? payment.actorResourceAmount : code;
  };
  assert.deepEqual([await approve("fly"), await approve("burrow"), await approve("swim"), await approve("climb")],
    ["MOVEMENT_PRONE", "MOVEMENT_PRONE", 10, 10]);
  assert.notEqual(await approve("fly", {started: false}), "MOVEMENT_PRONE");
});

test("the authority refuses a jump beyond the creature's reach in an encounter, the GM's drag never, and a leap costs 10 feet", async t => {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const approve = async (steps, {user=PLAYER, started=true, leap=0, rubble=false}={}) => {
    const fixture = createMovementRuntimeFixture();
    fixture.actor.system.abilities = {might: {value: 10}};
    if ( rubble ) fixture.scene.regions = [{behaviors: [{type: "modifyMovementCost", system: {difficulties: {walk: 2}}}], testPoint: () => true}];
    if ( leap ) fixture.actor.getStatistic = domains => ({applied: [].concat(domains).includes("jump.leap") ? [{domains: ["jump.leap"], value: leap}] : []});
    fixture.scene.grid.measurePath = ([a, b]) => { const spaces = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / fixture.scene.grid.size;
      return {spaces, distance: spaces * 5}; };
    globalThis.game = {combats: [{started, combatants: [{actor: fixture.actor}], combatant: {actor: fixture.actor}}]};
    for ( const each of [fixture.gmGame, fixture.playerGame] ) each.combats = globalThis.game.combats;
    const game = (user === GM) ? fixture.gmGame : fixture.playerGame;
    const movement = movementOperation(fixture.token, {offsets: Array.from({length: steps}, (_, index) => ({i: index + 1, j: 0}))});
    for ( const waypoint of movement.pending.waypoints ) waypoint.action = "jump";
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, user, game, movement});
    const {approved, code, payment} = await ((user === GM) ? fixture.gmAuthority : fixture.playerAuthority).requestMovementApproval(intent);
    return approved ? payment.actorResourceAmount : code;
  };
  assert.deepEqual([await approve(1), await approve(2)], [5, "MOVEMENT_JUMP_TOO_FAR"], "5 feet standing, of Might 10");
  assert.equal(await approve(2, {user: GM}), 10);
  assert.notEqual(await approve(2, {started: false}), "MOVEMENT_JUMP_TOO_FAR", "free outside an encounter");
  assert.equal(await approve(6, {leap: 30}), 10);
  assert.equal(await approve(1, {rubble: true}), 5, "over Difficult Terrain, not through it");
});

test("the runtime supplies area bars: a ward refuses a creature's walk into it, the GM's drag too", async () => {
  const approve = async ({user=PLAYER, bars={}, to=2}={}) => {
    const fixture = createMovementRuntimeFixture();
    fixture.scene.regions = [{id: "ward", flags: {wildpath: {area: {label: "Ward", topology: "square", fields: [{x: 2, y: 0}],
      attached: false, band: {bottom: null, top: null}, sourceTokenId: null, persistence: {triggers: [], ...(bars ? {bars} : {})}}}}}];
    const game = (user === GM) ? fixture.gmGame : fixture.playerGame;
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token,
      movement: movementOperation(fixture.token, {offsets: [{i: 1, j: 0}, {i: to, j: 0}]}), user, game});
    return ((user === GM) ? fixture.gmAuthority : fixture.playerAuthority).requestMovementApproval(intent);
  };
  const barred = await approve();
  assert.deepEqual([barred.approved, barred.code, barred.reason], [false, "AREA_BARRED", "Ward bars it from entering."]);
  assert.equal((await approve({user: GM})).code, "AREA_BARRED", "the GM moves monsters, so its drags are judged too");
  assert.equal((await approve({to: 1})).approved, true, "up to its edge");
  assert.equal((await approve({bars: null})).approved, true, "an area without bars");
});

test("a Player's move claimed as forced or teleport is refused, so it cannot skip a ward's voluntary-only bars", async () => {
  const approve = async ({user=PLAYER, kind}) => {
    const fixture = createMovementRuntimeFixture();
    fixture.scene.regions = [{id: "ward", flags: {wildpath: {area: {label: "Ward", topology: "square", fields: [{x: 2, y: 0}],
      attached: false, band: {bottom: null, top: null}, sourceTokenId: null, persistence: {triggers: [], bars: {}}}}}}];
    const game = (user === GM) ? fixture.gmGame : fixture.playerGame;
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token,
      movement: movementOperation(fixture.token, {offsets: [{i: 1, j: 0}, {i: 2, j: 0}], kind}), user, game});
    assert.equal(intent.movementKind, kind);
    return ((user === GM) ? fixture.gmAuthority : fixture.playerAuthority).requestMovementApproval(intent);
  };
  for ( const kind of ["forced", "teleport"] ) {
    const claimed = await approve({kind});
    assert.deepEqual([claimed.approved, claimed.reason], [false, "Only the authority moves a creature by force or teleport."], kind);
    const gm = await approve({user: GM, kind});
    assert.notEqual(gm.code, "AREA_BARRED", `the GM's ${kind} move is not judged by the voluntary bars`);
  }
});

test("Foundry's Teleport Token Region takes a Player's Token to its destination on the same Scene; any other claimed teleport is refused", async () => {
  const previous = {fromUuidSync: globalThis.fromUuidSync, CONFIG: globalThis.CONFIG};
  globalThis.CONFIG = {...previous.CONFIG, Token: {movement: {actions: {displace: {teleport: true}, walk: {}}}}};
  const move = async ({at={i: 2, j: 0}, to={i: 9, j: 5}, disabled=false, type="teleportToken", action="displace", elsewhere=false, chain=null}={}) => {
    const fixture = createMovementRuntimeFixture({tokenOptions: {offset: at}});
    const {scene, token} = fixture;
    // Judged as V14 does: the committed place unless given one, on a Level the Region is on.
    token._source.level = "ground";
    token.testInsideRegion = (region, data={}) => {
      const {x, y, level} = {...token._source, ...data};
      const {i, j} = scene.grid.getOffset({x, y});
      return region.levels.has(level) && region.squares.some(square => (square.i === i) && (square.j === j));
    };
    const upstairs = {id: "up", parent: elsewhere ? {id: "attic"} : scene, levels: new Set(["upper"]), squares: [{i: 9, j: 5}], behaviors: []};
    const stairs = {id: "stairs", parent: scene, levels: new Set(["ground"]), squares: [{i: 2, j: 0}],
      behaviors: [{type, disabled, system: {destinations: new Set([".up"])}}]};
    scene.regions = [stairs, upstairs];
    globalThis.fromUuidSync = (uuid, {relative}={}) => (((uuid === ".up") && (relative === stairs.behaviors[0])) ? upstairs : null);
    const waypoints = [...(chain ?? []), {to, action}].map(step => ({...pointForOffset(scene, step.to), action: step.action, explicit: true}));
    const {intent} = buildFoundryMovementIntent({tokenDocument: token, user: PLAYER, game: fixture.playerGame, movement: {id: "stairs-move", method: "api",
      origin: pointForToken(token), destination: waypoints.at(-1), passed: {waypoints, cost: 0, distance: 0, spaces: 0}, pending: {waypoints: []}}});
    const approval = await fixture.playerAuthority.requestMovementApproval(intent);
    return approval.approved ? approval.payment?.actorResourceAmount ?? 0 : approval.reason;
  };
  const refused = "Only the authority moves a creature by force or teleport.";
  try {
    assert.equal(await move(), 0, "up the stairs, for no movement");
    assert.equal(await move({at: {i: 1, j: 0}}), refused, "not from beside them");
    assert.equal(await move({to: {i: 8, j: 5}}), refused, "nor to anywhere else");
    assert.equal(await move({disabled: true}), refused, "the behavior switched off");
    assert.equal(await move({type: "pauseGame"}), refused, "another behavior");
    assert.equal(await move({elsewhere: true}), refused, "a destination on another Scene");
    assert.equal(await move({chain: [{to: {i: 3, j: 0}, action: "blink"}]}), refused, "a route that is more than the Region's jump");
  } finally {
    Object.assign(globalThis, previous);
  }
});

test("the runtime judges area bars on a move that only changes elevation, through a banded area's top", async () => {
  const rise = async bars => {
    const fixture = createMovementRuntimeFixture();
    fixture.scene.regions = [{id: "ward", flags: {wildpath: {area: {label: "Ward", topology: "square", fields: [{x: 0, y: 0}],
      attached: false, band: {bottom: 0, top: 10}, sourceTokenId: null, persistence: {triggers: [], bars}}}}}];
    const movement = movementOperation(fixture.token, {offsets: [{i: 0, j: 0}]});
    movement.destination.elevation = 30;
    const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, movement, user: PLAYER, game: fixture.playerGame});
    return fixture.playerAuthority.requestMovementApproval(intent);
  };
  const kept = await rise({way: "out"});
  assert.deepEqual([kept.approved, kept.code, kept.reason], [false, "AREA_BARRED", "Ward bars it from leaving."]);
  assert.equal((await rise({way: "in"})).code === "AREA_BARRED", false, "leaving is not barred by way in");
});

/* -------------------------------------------- */
/*  Fixtures                                    */
/* -------------------------------------------- */

class FakeHexGrid {
  constructor({distance=5, units="ft", size=50}={}) {
    this.type = FOUNDRY_GRID_TYPES.HEXODDR;
    this.isSquare = false;
    this.isHexagonal = true;
    this.isGridless = false;
    this.columns = false;
    this.even = false;
    this.distance = distance;
    this.units = units;
    this.size = size;
    this.sizeX = size;
    this.sizeY = size;
  }

  get variant() {
    return FOUNDRY_HEX_OFFSET_VARIANTS.ODD_R;
  }

  getOffset(point) {
    return {i: Math.floor(Number(point.x) / this.sizeX), j: Math.floor(Number(point.y) / this.sizeY)};
  }

  getCenterPoint(offset) {
    return {x: (Number(offset.i) + 0.5) * this.sizeX, y: (Number(offset.j) + 0.5) * this.sizeY};
  }

  getVertices(offset) {
    const center = this.getCenterPoint(offset);
    return Array.from({length: 6}, (_, index) => {
      const angle = (Math.PI / 3) * index;
      return {
        x: center.x + Math.cos(angle) * (this.size / 2),
        y: center.y + Math.sin(angle) * (this.size / 2)
      };
    });
  }

  getAdjacentOffsets(offset) {
    return [
      {i: offset.i + 1, j: offset.j},
      {i: offset.i + 1, j: offset.j - 1},
      {i: offset.i, j: offset.j - 1},
      {i: offset.i - 1, j: offset.j},
      {i: offset.i - 1, j: offset.j + 1},
      {i: offset.i, j: offset.j + 1}
    ];
  }

  offsetToCube(offset) {
    const q = Number(offset.i);
    const r = Number(offset.j);
    return {q, r, s: -q - r};
  }

  cubeToOffset(cube) {
    return {i: Number(cube.q), j: Number(cube.r)};
  }
}

class FakeOddRowHexGrid extends FakeHexGrid {
  offsetToCube({i, j}) {
    const q = i - ((j - Math.abs(j % 2)) / 2);
    return {q, r: j, s: -q - j};
  }

  cubeToOffset({q, r}) {
    return {i: q + ((r - Math.abs(r % 2)) / 2), j: r};
  }
}

const PLAYER = {id: "player-a", name: "Player", active: true, isGM: false, isSelf: true};
const OTHER_PLAYER = {id: "player-b", name: "Other Player", active: true, isGM: false};
const GM = {id: "gm-a", name: "GM", active: true, isGM: true, isActiveGM: true};

function actorSystem({movement=30, maxMovement=30, size=CREATURE_SIZES.MEDIUM}={}) {
  return {
    traits: {size},
    resources: {
      action: {value: 1, max: 1},
      bonus: {value: 1, max: 1},
      reaction: {value: 1, max: 1},
      movement: {value: movement, max: maxMovement}
    },
    pools: []
  };
}

function fakeActor(id, {movement=30, maxMovement=30, size=CREATURE_SIZES.MEDIUM, owners=["player-a"]}={}) {
  return {
    id,
    uuid: `Actor.${id}`,
    name: id,
    type: "character",
    system: actorSystem({movement, maxMovement, size}),
    effects: [],
    token: null,
    tokens: [],
    getActiveTokens() {
      return this.tokens;
    },
    testUserPermission(user) {
      return user?.isGM === true || owners.includes(user?.id);
    }
  };
}

const fakeScene = (grid, {id="scene-a"}={}) => ({...sharedScene(grid, {id, name: id}), tokens: new Map()});

function fakeTokenDocument({
  id="token-a",
  actor,
  scene,
  offset={i: 0, j: 0},
  size=actor?.system?.traits?.size ?? CREATURE_SIZES.MEDIUM,
  width=null,
  height=null,
  depth=1,
  shape=0,
  expandCompletePath=true,
  owners=["player-a"]
}={}) {
  const gridUnits = tokenGridUnitsForSize(size);
  const tokenWidth = width ?? gridUnits;
  const tokenHeight = height ?? gridUnits;
  const token = Object.assign(new WildPathTokenDocument(), {
    documentName: "Token",
    id,
    uuid: `Scene.${scene.id}.Token.${id}`,
    parent: scene,
    actor,
    wildpathSize: size,
    width: tokenWidth,
    height: tokenHeight,
    depth,
    shape,
    elevation: 0,
    _source: {},
    _sourcePosition: null,
    completePathCalls: 0,
    lastCompletePathWaypoints: null,
    expandCompletePath,
    disposition: 1,
    setOffset(nextOffset) {
      this.setPreparedOffset(nextOffset);
      this.setSourceOffset(nextOffset);
    },
    setPreparedOffset(nextOffset) {
      this.x = Number(nextOffset.i) * scene.grid.sizeX;
      this.y = Number(nextOffset.j) * scene.grid.sizeY;
      this.offset = {i: Number(nextOffset.i), j: Number(nextOffset.j)};
    },
    setSourceOffset(nextOffset) {
      const point = pointForOffset(scene, nextOffset);
      this._sourcePosition = {
        x: point.x,
        y: point.y,
        elevation: this.elevation,
        width: this.width,
        height: this.height,
        depth: this.depth,
        shape: this.shape
      };
      this._source = JSON.parse(JSON.stringify(this._sourcePosition));
    },
    toObject(source=true) {
      const position = source === true
        ? this._sourcePosition
        : {
            x: this.x,
            y: this.y,
            elevation: this.elevation,
            width: this.width,
            height: this.height,
            depth: this.depth,
            shape: this.shape
          };
      return JSON.parse(JSON.stringify({
        id: this.id,
        name: this.name ?? this.id,
        ...position
      }));
    },
    getOccupiedGridSpaceOffsets(data=null) {
      const position = explicitFoundryPosition(data) ? data : this;
      const base = scene.grid.getOffset(position);
      return occupiedOffsetsForTokenState({
        grid: scene.grid,
        offset: base,
        state: position,
        fallbackSize: size
      });
    },
    getCompleteMovementPath(waypoints) {
      this.completePathCalls += 1;
      this.lastCompletePathWaypoints = JSON.parse(JSON.stringify(waypoints));
      return completeMovementPathForToken(this, waypoints, {
        expand: this.expandCompletePath
      });
    },
    testUserPermission(user) {
      return user?.isGM === true || owners.includes(user?.id);
    }
  });
  token.setOffset(offset);
  scene.tokens.set(token.id, token);
  if ( actor ) {
    actor.token = token;
    actor.tokens = [token];
  }
  return token;
}

function fakeGame({user=PLAYER, users=[PLAYER, GM], scenes=[], actors=[], movementMode=MOVEMENT_MEASUREMENT_MODES.DISTANCE}={}) {
  const userCollection = new Map(users.map(entry => [entry.id, {...entry, isSelf: entry.id === user.id}]));
  userCollection.activeGM = userCollection.get("gm-a") ?? null;
  return {
    user: userCollection.get(user.id) ?? user,
    userId: user.id,
    users: userCollection,
    scenes: new Map(scenes.map(scene => [scene.id, scene])),
    actors: new Map(actors.map(actor => [actor.id, actor])),
    canvas: {scene: scenes[0] ?? null},
    settings: {
      get(namespace, key) {
        return namespace === "wildpath" && key === "movementMeasurementMode" ? movementMode : null;
      }
    },
    wildpath: {}
  };
}

function createMovementRuntimeFixture({
  grid=new FakeSquareGrid(),
  actor=fakeActor("actor-a"),
  tokenOptions={},
  measurementMode=MOVEMENT_MEASUREMENT_MODES.DISTANCE,
  persistenceOptions={},
  onAutomationEvent=null,
  reactionServices=null,
  duplicateCacheLimit=undefined,
  beforeStepReaction=null,
  areas=null,
  tookAlong=null
}={}) {
  const scene = fakeScene(grid);
  const token = fakeTokenDocument({actor, scene, ...tokenOptions});
  const users = [PLAYER, OTHER_PLAYER, GM];
  const hub = createTestResolutionTransportHub({users});
  const playerTransport = hub.createEndpoint({userId: PLAYER.id});
  const gmTransport = hub.createEndpoint({userId: GM.id});
  // The forging "other player" is a connected client too: targeted rejections must be deliverable.
  hub.createEndpoint({userId: OTHER_PLAYER.id});
  const persistence = createTestDocumentPersistenceAdapter({
    actors: {
      [actor.id]: actor,
      [actor.uuid]: actor
    },
    ...persistenceOptions
  });
  const playerGame = fakeGame({user: PLAYER, users, scenes: [scene], actors: [actor], movementMode: measurementMode});
  const gmGame = fakeGame({user: GM, users, scenes: [scene], actors: [actor], movementMode: measurementMode});
  const authorityOptions = {
    users: () => hub.userDirectory(),
    activeGMUserId: () => gmGame.users.activeGM?.id ?? null,
    persistencePort: persistence,
    measurementMode,
    approvalTimeoutMs: 50,
    ...(duplicateCacheLimit ? {duplicateCacheLimit} : {})
  };
  const semanticEvents = {player: [], gm: []};
  // What each authority hands its client to tell its user (the runtime's notify).
  const notices = {player: [], gm: []};
  const waitingTold = [];
  const pauseAdapter = createFoundryV14ReactionPauseAdapter();
  const coordinator = reactionServices ? createMultiplayerActionCoordinator({userId: GM.id,
    users: () => hub.userDirectory(), activeGMUserId: GM.id, transport: gmTransport, onWaiting: (...told) => waitingTold.push(told)}) : null;
  coordinator?.register();
  const playerAuthority = createMultiplayerMovementAuthority({
    ...authorityOptions,
    userId: PLAYER.id,
    transport: playerTransport,
    game: playerGame,
    reactionPauseAdapter: pauseAdapter,
    notify: event => notices.player.push(event),
    onOwnWaiting: () => { waitingTold.mover = (waitingTold.mover ?? 0) + 1; },
    onAutomationEvent: event => semanticEvents.player.push(event)
  });
  const gmAuthority = createMultiplayerMovementAuthority({
    ...authorityOptions,
    userId: GM.id,
    transport: gmTransport,
    game: gmGame,
    // As in play, where every client (the GM's too) pauses the moves it makes (a push, a teleport).
    reactionPauseAdapter: pauseAdapter,
    ...(reactionServices ? {reactionServices, actionCoordinator: coordinator} : {}),
    ...(beforeStepReaction ? {beforeStepReaction} : {}),
    ...(areas ? {areas} : {}),
    ...(tookAlong ? {tookAlong} : {}),
    notify: event => notices.gm.push(event),
    onAutomationEvent: (event, context) => {
      semanticEvents.gm.push(structuredClone(event));
      onAutomationEvent?.(event, context);
    }
  });
  playerAuthority.register();
  gmAuthority.register();
  playerGame.wildpath.movement = playerAuthority;
  gmGame.wildpath.movement = gmAuthority;
  return {
    actor,
    scene,
    token,
    users,
    hub,
    playerGame,
    gmGame,
    playerAuthority,
    gmAuthority,
    persistence,
    semanticEvents,
    notices, waitingTold,
    warnings: [],
    coordinator,
    playerTransport,
    pauseAdapter
  };
}

/** Persistence that refuses its first write. */
const failsOnce = () => {
  let failed = false;
  return {failOn: () => !failed && (failed = true)};
};

async function withFoundryGlobals(fixture, fn, {game=fixture.playerGame}={}) {
  const previousGame = globalThis.game;
  const previousUi = globalThis.ui;
  const warnings = fixture.warnings ?? [];
  globalThis.game = game;
  globalThis.ui = {
    notifications: {
      warn(message) {
        warnings.push(message);
      }
    }
  };
  try {
    return await fn();
  } finally {
    if ( previousGame === undefined ) delete globalThis.game;
    else globalThis.game = previousGame;
    if ( previousUi === undefined ) delete globalThis.ui;
    else globalThis.ui = previousUi;
  }
}

function movementOperation(token, {id="movement-a", offsets=[{i: 1, j: 0}], kind=null, mode=null, finished=true}={}) {
  const waypoints = offsets.map((offset, index) => ({
    ...pointForOffset(token.parent, offset),
    index
  }));
  return {
    id,
    origin: pointForToken(token),
    destination: waypoints.at(-1),
    method: "drag",
    pending: {waypoints},
    passed: {waypoints: []},
    finished: Promise.resolve(finished),
    ...(kind || mode ? {wildpath: {movementKind: kind, movementMode: mode}} : {})
  };
}

function resizeOperation(token, {
  id="resize-token",
  origin=null,
  destination=null,
  finished=true
}={}) {
  const originState = origin ?? tokenStateForOffset(token, token.offset ?? token.parent.grid.getOffset(token));
  const destinationState = destination ?? {
    ...originState,
    width: 2,
    height: 2,
    depth: 1,
    shape: 0
  };
  return {
    id,
    method: "config",
    origin: originState,
    destination: destinationState,
    constrained: false,
    constrainOptions: {
      ignoreWalls: true,
      ignoreCost: true
    },
    passed: {
      cost: 0,
      distance: 0,
      spaces: 0,
      diagonals: 0,
      waypoints: [{
        ...destinationState,
        cost: 0,
        action: "displace",
        explicit: true,
        intermediate: false,
        snapped: false
      }]
    },
    pending: {
      cost: 0,
      distance: 0,
      spaces: 0,
      diagonals: 0,
      waypoints: []
    },
    finished: Promise.resolve(finished)
  };
}

function completeMovementPathForToken(token, waypoints, {expand=true}={}) {
  const grid = token.parent.grid;
  if ( !waypoints.length ) return [];
  let cursor = grid.getOffset(waypoints[0]);
  const route = [pointForOffset(token.parent, cursor)];
  for ( const waypoint of waypoints.slice(1) ) {
    const target = grid.getOffset(waypoint);
    if ( !expand ) {
      cursor = target;
      route.push(pointForOffset(token.parent, cursor));
      continue;
    }
    while ( cursor.i !== target.i || cursor.j !== target.j ) {
      if ( cursor.i !== target.i ) cursor = {...cursor, i: cursor.i + Math.sign(target.i - cursor.i)};
      if ( cursor.j !== target.j ) cursor = {...cursor, j: cursor.j + Math.sign(target.j - cursor.j)};
      route.push(pointForOffset(token.parent, cursor));
    }
  }
  return route;
}

function pointForToken(token) {
  return {x: token.x, y: token.y};
}

function pointForOffset(scene, offset) {
  return {
    x: Number(offset.i) * scene.grid.sizeX,
    y: Number(offset.j) * scene.grid.sizeY
  };
}

function tokenStateForOffset(token, offset, dimensions={}) {
  return {
    ...pointForOffset(token.parent, offset),
    elevation: dimensions.elevation ?? token.elevation ?? 0,
    width: dimensions.width ?? token.width,
    height: dimensions.height ?? token.height,
    depth: dimensions.depth ?? token.depth,
    shape: dimensions.shape ?? token.shape ?? 0
  };
}

function anchorKeys(path) {
  return path.anchors.map(anchor => fieldKey(anchor, path.topology));
}

function moveTokenToOffset(token, offset) {
  token.setOffset(offset);
}

function resizeTokenSource(token, dimensions) {
  token.width = dimensions.width ?? token.width;
  token.height = dimensions.height ?? token.height;
  token.depth = dimensions.depth ?? token.depth;
  token.shape = dimensions.shape ?? token.shape;
  token.setSourceOffset(token.offset ?? token.parent.grid.getOffset(token));
}

function observedTokenAtOffset(token, offset) {
  return observedTokenWithOffsets(token, {
    preparedOffset: offset,
    sourceOffset: offset
  });
}

function observedTokenWithOffsets(token, {preparedOffset, sourceOffset}) {
  const observed = Object.assign(Object.create(Object.getPrototypeOf(token)), token);
  observed.setPreparedOffset(preparedOffset);
  observed.setSourceOffset(sourceOffset);
  return observed;
}

function sourcePointForToken(token) {
  const source = token.toObject(true);
  return {x: source.x, y: source.y};
}

function occupiedOffsetsForTokenState({grid, offset, state, fallbackSize=CREATURE_SIZES.MEDIUM}) {
  const topology = grid.isHexagonal ? GRID_TOPOLOGIES.HEX : GRID_TOPOLOGIES.SQUARE;
  const size = creatureSizeForTokenState(state, fallbackSize);
  const anchor = grid.isHexagonal
    ? {q: offset.i, r: offset.j}
    : {x: offset.i, y: offset.j};
  const footprint = createTokenGridFootprint({size, topology, anchor});
  return footprint.fields.map(field => grid.isHexagonal ? {i: field.q, j: field.r} : {i: field.x, j: field.y});
}

function creatureSizeForTokenState(state, fallbackSize=CREATURE_SIZES.MEDIUM) {
  const width = Number(state?.width);
  const height = Number(state?.height);
  const maximum = Math.max(Number.isFinite(width) ? width : 0, Number.isFinite(height) ? height : 0);
  if ( maximum >= 4 ) return CREATURE_SIZES.GARGANTUAN;
  if ( maximum >= 3 ) return CREATURE_SIZES.HUGE;
  if ( maximum >= 2 ) return CREATURE_SIZES.LARGE;
  return fallbackSize;
}

/** The client's answer to its own move before it is made: false refuses it. */
const approveMove = (fixture, movement, game=fixture.playerGame) =>
  withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(movement, {}), {game});

async function fireMoveTokenHook(fixture, {
  token=fixture.token,
  movement,
  operation={},
  user=PLAYER,
  game=fixture.gmGame
}={}) {
  return withFoundryGlobals(fixture, () => onFoundryV14MoveToken(token, movement, operation, user, {game}), {game});
}

function footprintTranslationFixture({topology=GRID_TOPOLOGIES.HEX, size=CREATURE_SIZES.LARGE, row=2, reactionServices=null}={}) {
  const hex = topology === GRID_TOPOLOGIES.HEX;
  const grid = hex ? new FakeOddRowHexGrid() : new FakeSquareGrid();
  const fixture = createMovementRuntimeFixture({
    grid,
    reactionServices,
    actor: fakeActor("footprint-actor", {size}),
    tokenOptions: {
      offset: hex ? grid.cubeToOffset({q: 2, r: row}) : {i: 2, j: row},
      expandCompletePath: false
    }
  });
  const occupiedStates = [];
  const defaultOccupancy = fixture.token.getOccupiedGridSpaceOffsets;
  fixture.token.getOccupiedGridSpaceOffsets = function(data=null) {
    const state = data ?? this;
    occupiedStates.push(JSON.parse(JSON.stringify(data ?? pointForToken(this))));
    if ( !hex ) return defaultOccupancy.call(this, data);

    // Contract fixture: multi-field occupied spaces have an anchor distinct from the
    // top-left placement field. These explicit samples do not emulate Foundry rendering.
    // Missing dimensions deliberately represent one field, exposing waypoint data loss.
    const offsets = state.width >= 3 && state.height >= 3
      ? [[0, 0], [0, 1], [1, -1], [1, 0], [1, 1], [2, -1], [2, 0]]
      : state.width >= 2 && state.height >= 2
        ? [[1, 0], [2, 0], [1, 1]]
        : [[0, 0]];
    const base = grid.offsetToCube(grid.getOffset(state));
    return offsets.map(([q, r]) => grid.cubeToOffset({q: base.q + q, r: base.r + r}));
  };
  return {...fixture, occupiedStates};
}

// V14 checkpoints commit passed waypoints and continue with a new ID plus the prior chain.
function checkpointOperation(token, {id="checkpoint-root", offsets=null, passedCount=2, chain=[], subpathId=chain[0] ?? id, kind=null}={}) {
  const origin = token.toObject(true);
  const start = token.parent.grid.getOffset(origin);
  const route = offsets ?? [1, 2, 3].map(step => ({i: start.i + step, j: start.j}));
  const waypoints = route.map((offset, index) => ({...pointForOffset(token.parent, offset),
    checkpoint: true, movementId: index < passedCount ? id : null, subpathId, userId: ((kind ?? "voluntary") === "voluntary" ? PLAYER : GM).id}));
  return {id, chain, subpathId, split: false, origin,
    destination: waypoints[passedCount - 1] ?? origin, method: "drag", constrained: false,
    passed: {waypoints: waypoints.slice(0, passedCount)}, pending: {waypoints: waypoints.slice(passedCount)},
    finished: passedCount < route.length ? new Promise(() => {}) : Promise.resolve(true),
    ...(kind ? {wildpath: {movementKind: kind}} : {})};
}

/** A forced move or a teleport is the GM's to make (a push, Misty Step); a Player's own is refused. */
const forcedKind = movement => (movement?.wildpath?.movementKind ?? "voluntary") !== "voluntary";
const moverGame = (fixture, movement) => (forcedKind(movement) ? fixture.gmGame : fixture.playerGame);
const moverOf = movement => (forcedKind(movement) ? GM : PLAYER);

async function approveCheckpoint(fixture, movement) {
  await withFoundryGlobals(fixture, async () => {
    assert.notEqual(await fixture.token._preUpdateMovement(movement, {}), false, fixture.warnings.at(-1));
  }, {game: moverGame(fixture, movement)});
}

function checkpointSnapshot(fixture, movement, state="pending") {
  const offset = fixture.scene.grid.getOffset(movement.passed.waypoints.at(-1) ?? movement.origin);
  const document = observedTokenAtOffset(fixture.token, offset);
  document.movement = {...movement, state, user: moverOf(movement),
    pending: state === "stopped" ? {waypoints: []} : movement.pending};
  return document;
}

const completionOf = (fixture, movement, user=PLAYER, game=fixture.playerGame) =>
  buildFoundryMovementCompletion({tokenDocument: fixture.token, movement, user, game}).completion;

function progressOf(fixture, movement) {
  const {completion} = buildFoundryMovementCompletion({tokenDocument: fixture.token, movement, user: PLAYER, game: fixture.gmGame});
  return fixture.gmAuthority.getMovementProgress(completion);
}

async function lifecycleHook(fixture, document, state, game=fixture.gmGame) {
  const handler = state === "paused" ? onFoundryV14PauseToken : onFoundryV14StopToken;
  return withFoundryGlobals(fixture, () => handler(document, {game}), {game});
}

for ( const topology of ["square", "hex"] ) for ( const size of ["medium", "large"] ) {
  test(`${size} ${topology} player stop after two of three steps pays 10 and preserves full footprints once`, async () => {
    const fixture = footprintTranslationFixture({topology, size});
    const movement = checkpointOperation(fixture.token);
    await approveCheckpoint(fixture, movement);
    assert.equal(progressOf(fixture, movement).completedTransitionCount, 0);
    const document = checkpointSnapshot(fixture, movement, "stopped");
    assert.equal((await lifecycleHook(fixture, document, "stopped", fixture.playerGame)).ignored, true);
    assert.equal((await lifecycleHook(fixture, document, "stopped")).ok, true);
    assert.equal((await lifecycleHook(fixture, document, "stopped")).duplicate, true);
    const events = fixture.semanticEvents.gm;
    assert.deepEqual(events.map(event => event.type), ["movement.started", "movement.transition", "movement.transition", "movement.interrupted"]);
    assert.deepEqual(events.filter(event => event.type === "movement.transition").map(event => event.data.transitionIndex), [0, 1]);
    const fields = size === "medium" ? 1 : topology === "hex" ? 3 : 4;
    assert.equal(events[1].data.to.footprint.fields.length, fields);
    assert.equal(events[2].data.to.footprint.fields.length, fields);
    assert.equal(events[1].data.stepCost.amount, 5);
    if ( size === "large" ) {
      assert.equal(events[1].data.enteredFields.length, 2);
      assert.equal(events[1].data.leftFields.length, 2);
      assert.equal(events[1].data.retainedFields.length, topology === "hex" ? 1 : 2);
    }
    const progress = progressOf(fixture, movement);
    assert.equal(progress.status, "interrupted");
    assert.equal(progress.completedTransitionCount, 2);
    assert.equal(progress.remainingTransitionCount, 1);
    assert.equal(progress.cumulativeMovementCost, 10);
    assert.equal(progress.committedMovementCost, 10);
    assert.equal(progress.paidTransitionCount, 2);
    assert.equal(fixture.actor.system.resources.movement.value, 20);
    assert.equal(fixture.persistence.operations.length, 1);
    assert.deepEqual(fixture.semanticEvents.player, []);
    assert.equal(isPlainSerializableData(progress), true);
    progress.operationIds.push("mutated");
    progress.actualDestination.footprint.fields.length = 0;
    assert.equal(progressOf(fixture, movement).operationIds.length, 1);
    assert.equal(progressOf(fixture, movement).actualDestination.footprint.fields.length, fields);
  });
}

test("concurrent increasing checkpoints serialize deltas and ignore a late lower prefix", async () => {
  const fixture = createMovementRuntimeFixture();
  const first = checkpointOperation(fixture.token, {passedCount: 1});
  const second = checkpointOperation(fixture.token, {passedCount: 2});
  await approveCheckpoint(fixture, first);
  const before = checkpointSnapshot(fixture, first);
  const after = checkpointSnapshot(fixture, second);
  await withFoundryGlobals(fixture, async () => {
    const results = await Promise.all([before, after, after].map(document =>
      onFoundryV14MoveToken(document, document.movement, {}, PLAYER, {game: fixture.gmGame})));
    assert.equal(results.every(result => result.ok), true);
  });
  assert.equal((await fireMoveTokenHook(fixture, {token: before, movement: before.movement})).duplicate, true);
  assert.equal(fixture.actor.system.resources.movement.value, 20);
  assert.deepEqual(fixture.persistence.operations.map(operation => operation.updates["system.resources.movement.value"]), [25, 20]);
  assert.equal(fixture.semanticEvents.gm.length, 3);
  assert.equal(progressOf(fixture, first).completedTransitionCount, 2);
});

test("checkpoint snapshots survive the same Token updating again before queued reconciliation", async () => {
  const fixture = createMovementRuntimeFixture();
  const first = checkpointOperation(fixture.token, {passedCount: 1});
  const second = checkpointOperation(fixture.token, {passedCount: 2});
  await approveCheckpoint(fixture, first);
  await withFoundryGlobals(fixture, async () => {
    fixture.token.setSourceOffset({i: 1, j: 0});
    const before = onFoundryV14MoveToken(fixture.token, first, {}, PLAYER, {game: fixture.gmGame});
    fixture.token.setSourceOffset({i: 2, j: 0});
    const after = onFoundryV14MoveToken(fixture.token, second, {}, PLAYER, {game: fixture.gmGame});
    assert.equal((await Promise.all([before, after])).every(result => result.ok), true);
  });
  assert.deepEqual(fixture.persistence.operations.map(operation => operation.updates["system.resources.movement.value"]), [25, 20]);
  assert.equal(fixture.semanticEvents.gm.length, 3);
  assert.equal(fixture.gmAuthority.getMovementProgress({movementId: first.id,
    sceneRef: fixture.scene.uuid, tokenRef: fixture.token.uuid}).completedTransitionCount, 2);
});

test("continuation approval waits for the prior checkpoint payment instead of dropping the new operation", async () => {
  const fixture = createMovementRuntimeFixture();
  const first = checkpointOperation(fixture.token, {passedCount: 1});
  await approveCheckpoint(fixture, first);
  let release, entered;
  const enteredPromise = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const update = fixture.persistence.updateActor;
  fixture.persistence.updateActor = async args => { entered(); await gate; return update(args); };
  await withFoundryGlobals(fixture, async () => {
    fixture.token.setOffset({i: 1, j: 0});
    const observing = onFoundryV14MoveToken(fixture.token, first, {}, PLAYER, {game: fixture.gmGame});
    await enteredPromise;
    const next = checkpointOperation(fixture.token, {id: "queued-continuation", chain: [first.id], passedCount: 1,
      offsets: [{i: 2, j: 0}, {i: 3, j: 0}]});
    const approving = fixture.token._preUpdateMovement(next, {});
    release();
    assert.equal((await observing).ok, true);
    assert.notEqual(await approving, false);
    assert.deepEqual(progressOf(fixture, next).operationIds, [first.id, next.id]);
  });
  assert.equal(fixture.actor.system.resources.movement.value, 25);
  assert.equal(fixture.persistence.operations.length, 1);
});

test("pause preserves the approved suffix and linked continuation completes without replay", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token);
  await approveCheckpoint(fixture, movement);
  const paused = checkpointSnapshot(fixture, movement, "paused");
  assert.equal((await lifecycleHook(fixture, paused, "paused")).ok, true);
  assert.equal((await lifecycleHook(fixture, paused, "paused")).duplicate, true);
  assert.equal(progressOf(fixture, movement).status, "paused");
  assert.equal(fixture.semanticEvents.gm.length, 3);
  fixture.token.setOffset({i: 2, j: 0});
  const resumed = checkpointOperation(fixture.token, {id: "checkpoint-resumed", chain: [movement.id], offsets: [{i: 3, j: 0}], passedCount: 1});
  await approveCheckpoint(fixture, resumed);
  assert.equal(progressOf(fixture, resumed).completedTransitionCount, 2);
  const completed = checkpointSnapshot(fixture, resumed, "completed");
  assert.equal((await fireMoveTokenHook(fixture, {token: completed, movement: resumed})).ok, true);
  assert.equal((await fireMoveTokenHook(fixture, {token: completed, movement: resumed})).duplicate, true);
  assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type), [
    "movement.started", "movement.transition", "movement.transition", "movement.transition", "movement.completed"
  ]);
  assert.deepEqual(fixture.semanticEvents.gm.filter(event => event.type === "movement.transition").map(event => event.data.transitionIndex), [0, 1, 2]);
  assert.equal(new Set(fixture.semanticEvents.gm.map(event => event.id)).size, 5);
  assert.equal(progressOf(fixture, movement).status, "completed");
  assert.equal(progressOf(fixture, resumed).committedMovementCost, 15);
  assert.equal(fixture.actor.system.resources.movement.value, 15);
  assert.equal(fixture.persistence.operations.length, 2);
});

test("late root moveToken after Large hex pause continuation ignores historical source mismatch", async () => {
  const fixture = footprintTranslationFixture();
  const {token, actor, gmAuthority} = fixture;
  actor.uuid = `Scene.${fixture.scene.id}.Token.${token.id}.Actor.${actor.id}`;
  const worldActor = fakeActor(actor.id, {size: CREATURE_SIZES.LARGE});
  fixture.gmGame.actors.set(actor.id, worldActor);
  fixture.playerGame.actors.set(actor.id, worldActor);
  const start = token.offset;
  const offsets = [1, 2, 3].map(step => ({i: start.i + step, j: start.j}));
  const root = checkpointOperation(token, {id: "delayed-root", offsets});
  await approveCheckpoint(fixture, root);
  // V14.367 dispatches pauseToken in the document update, while moveToken runs in
  // the operation post-workflow after an await. Keep that older raw operation pending.
  let deliverRoot;
  const rootReady = new Promise(resolve => { deliverRoot = resolve; });
  await withFoundryGlobals(fixture, async () => {
    const lateRoot = rootReady.then(() => onFoundryV14MoveToken(token, root, {}, PLAYER, {game: fixture.gmGame}));
    token.setOffset(offsets[1]);
    token.movement = {...root, state: "paused", user: PLAYER};
    assert.equal((await onFoundryV14PauseToken(token, {game: fixture.gmGame})).ok, true);
    assert.equal(progressOf(fixture, root).status, "paused");
    assert.equal(actor.system.resources.movement.value, 20);
    const prefixIds = fixture.semanticEvents.gm.map(event => event.id);
    const resumed = checkpointOperation(token, {id: "delayed-child", chain: [root.id], offsets: [offsets[2]], passedCount: 1});
    assert.notEqual(await token._preUpdateMovement(resumed, {}), false);
    token.setOffset(offsets[2]);
    token.movement = {...resumed, state: "completed", user: PLAYER};
    assert.equal((await onFoundryV14MoveToken(token, resumed, {}, PLAYER, {game: fixture.gmGame})).ok, true);
    const beforeLate = progressOf(fixture, root);
    assert.equal(beforeLate.completedTransitionCount, 3);
    assert.equal(beforeLate.committedMovementCost, 15);
    deliverRoot();
    const stale = await lateRoot;
    assert.equal(stale.ok, true, JSON.stringify(stale));
    assert.equal(stale.stale, true);
    assert.deepEqual(progressOf(fixture, root), beforeLate);
    assert.deepEqual(fixture.semanticEvents.gm.slice(0, 3).map(event => event.id), prefixIds);
    assert.equal((await onFoundryV14MoveToken(token, root, {}, PLAYER, {game: fixture.playerGame})).ignored, true);
  });
  assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type), [
    "movement.started", "movement.transition", "movement.transition", "movement.transition", "movement.completed"
  ]);
  assert.deepEqual(fixture.semanticEvents.gm.filter(event => event.type === "movement.transition").map(event => event.data.transitionIndex), [0, 1, 2]);
  assert.equal(new Set(fixture.semanticEvents.gm.map(event => event.id)).size, 5);
  for ( const event of fixture.semanticEvents.gm.filter(event => event.type === "movement.transition") ) {
    assert.equal(event.data.to.footprint.fields.length, 3);
    assert.equal(event.data.leftFields.length, 2);
    assert.equal(event.data.enteredFields.length, 2);
    assert.equal(event.data.retainedFields.length, 1);
    assert.equal(event.data.stepCost.amount, 5);
  }
  assert.deepEqual(fixture.persistence.operations.map(operation => operation.updates["system.resources.movement.value"]), [20, 15]);
  assert.equal(actor.system.resources.movement.value, 15);
  assert.equal(worldActor.system.resources.movement.value, 30);
  assert.deepEqual(fixture.semanticEvents.player, []);
  assert.deepEqual(fixture.warnings, []);
  assert.deepEqual(gmAuthority.errors, []);
});

test("historical checkpoints still validate ordered route and chain before being ignored", async () => {
  const fixture = createMovementRuntimeFixture();
  const first = checkpointOperation(fixture.token, {passedCount: 1});
  await approveCheckpoint(fixture, first);
  const second = checkpointOperation(fixture.token, {passedCount: 2});
  await lifecycleHook(fixture, checkpointSnapshot(fixture, second, "paused"), "paused");
  const document = checkpointSnapshot(fixture, second, "paused");
  const before = progressOf(fixture, first);
  const historical = await fireMoveTokenHook(fixture, {token: document, movement: first});
  assert.equal(historical.ok, true, JSON.stringify(historical));
  assert.equal(historical.stale, true);
  assert.equal(historical.committed, false);
  assert.deepEqual(fixture.warnings, []);
  assert.deepEqual(progressOf(fixture, first), before);
  const invalidRoute = {...first, passed: {waypoints: [{...first.passed.waypoints[0], y: 50}]}};
  assert.equal((await fireMoveTokenHook(fixture, {token: document, movement: invalidRoute})).ok, false);
  const invalidChain = {...first, chain: ["foreign-root"]};
  assert.equal((await fireMoveTokenHook(fixture, {token: document, movement: invalidChain})).code,
    FOUNDRY_MOVEMENT_CODES.MOVEMENT_CONTINUATION_MISMATCH);
  const invalidSubpath = {...first, subpathId: "foreign-subpath"};
  assert.equal((await fireMoveTokenHook(fixture, {token: document, movement: invalidSubpath})).ok, false);
  const invalidOperation = {...first, id: "foreign-operation"};
  assert.equal((await fireMoveTokenHook(fixture, {token: document, movement: invalidOperation})).ok, false);
  assert.deepEqual(progressOf(fixture, first), before);
  assert.equal(progressOf(fixture, first).completedTransitionCount, 2);
  assert.equal(fixture.semanticEvents.gm.length, 3);
  assert.equal(fixture.persistence.operations.length, 1);
});

test("stale history cannot retry unpaid debt or replay facts after a newer prefix", async () => {
  const fixture = createMovementRuntimeFixture({persistenceOptions: failsOnce()});
  const first = checkpointOperation(fixture.token, {passedCount: 1});
  const second = checkpointOperation(fixture.token, {passedCount: 2});
  await approveCheckpoint(fixture, first);
  const document = checkpointSnapshot(fixture, second, "paused");
  assert.equal((await lifecycleHook(fixture, document, "paused")).ok, false);
  const before = progressOf(fixture, first);
  assert.equal(before.completedTransitionCount, 2);
  assert.equal(before.committedMovementCost, 0);
  assert.notEqual(before.paymentFailure, null);
  const eventIds = fixture.semanticEvents.gm.map(event => event.id);
  const warningCount = fixture.warnings.length;
  for ( let i = 0; i < 2; i++ ) {
    const result = await fireMoveTokenHook(fixture, {token: document, movement: first});
    assert.equal(result.ok, true);
    assert.equal(result.stale, true);
    assert.equal(result.committed, false);
  }
  assert.deepEqual(progressOf(fixture, first), before);
  assert.equal(fixture.persistence.operations.length, 1);
  assert.equal(fixture.warnings.length, warningCount);
  assert.equal(fixture.actor.system.resources.movement.value, 30);
  // Current, spatially consistent evidence may still settle that existing debt once.
  assert.equal((await lifecycleHook(fixture, document, "paused")).ok, true);
  assert.equal(fixture.actor.system.resources.movement.value, 20);
  assert.deepEqual(fixture.semanticEvents.gm.map(event => event.id), eventIds);
});

test("finished false never reads a replacement lifecycle snapshot after awaiting", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token, {passedCount: 3});
  let finish;
  movement.finished = new Promise(resolve => { finish = resolve; });
  await approveCheckpoint(fixture, movement);
  await withFoundryGlobals(fixture, async () => {
    fixture.token.setOffset({i: 3, j: 0});
    fixture.token.movement = {...movement, user: PLAYER, state: "pending"};
    const observing = onFoundryV14MoveToken(fixture.token, movement, {}, PLAYER, {game: fixture.gmGame});
    fixture.token.movement = {...movement, user: PLAYER, state: "stopped"};
    finish(false);
    assert.equal((await observing).code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_OBSERVATION_AMBIGUOUS);
  });
  assert.equal(fixture.persistence.operations.length, 0);
  assert.equal(fixture.semanticEvents.gm.length, 0);
});

for ( const authoritativeCount of [1, 2] ) {
  test(`${authoritativeCount === 2 ? "same" : "advancing"}-prefix source mismatch includes plain reconciliation diagnostics`, async () => {
    const fixture = createMovementRuntimeFixture();
    const initial = checkpointOperation(fixture.token, {passedCount: authoritativeCount});
    await approveCheckpoint(fixture, initial);
    await lifecycleHook(fixture, checkpointSnapshot(fixture, initial, "paused"), "paused");
    const before = progressOf(fixture, initial);
    const events = structuredClone(fixture.semanticEvents);
    const bad = checkpointOperation(fixture.token, {passedCount: 2});
    const document = checkpointSnapshot(fixture, bad, "paused");
    document.setSourceOffset({i: 8, j: 0});
    const result = await lifecycleHook(fixture, document, "paused");
    assert.equal(result.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_PREFIX_MISMATCH);
    assert.equal(isPlainSerializableData(result.observation), true);
    assert.equal(result.observation.lifecycle, "pauseToken");
    assert.equal(result.observation.operationId, initial.id);
    assert.equal(result.observation.rootMovementId, initial.id);
    assert.equal(result.observation.observedTransitionCount, 2);
    assert.equal(result.observation.authoritativeTransitionCount, authoritativeCount);
    assert.notDeepEqual(result.observation.observedSourceFootprint, result.observation.expectedFootprint);
    assert.deepEqual(progressOf(fixture, initial), before);
    assert.deepEqual(fixture.semanticEvents, events);
    assert.equal(fixture.persistence.operations.length, 1);
  });
}

test("same-count moving checkpoint cannot hide corrupt source behind paused progress", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token);
  await approveCheckpoint(fixture, movement);
  const document = checkpointSnapshot(fixture, movement, "paused");
  await lifecycleHook(fixture, document, "paused");
  const before = progressOf(fixture, movement);
  document.setSourceOffset({i: 8, j: 0});
  const result = await fireMoveTokenHook(fixture, {token: document, movement});
  assert.equal(result.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_PREFIX_MISMATCH);
  assert.equal(result.observation.lifecycle, "moveToken");
  assert.equal(result.observation.observedTransitionCount, 2);
  assert.equal(result.observation.authoritativeTransitionCount, 2);
  assert.deepEqual(progressOf(fixture, movement), before);
  assert.equal(fixture.semanticEvents.gm.length, 3);
  assert.equal(fixture.persistence.operations.length, 1);
});

test("QA Token ref normalization selects the authoritative movement events for only that Scene Token", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token);
  await approveCheckpoint(fixture, movement);
  await lifecycleHook(fixture, checkpointSnapshot(fixture, movement, "paused"), "paused");
  const expectedRef = normalizeEntityRef({tokenId: fixture.token.id, sceneId: fixture.scene.id});
  const otherSceneRef = normalizeEntityRef({tokenId: fixture.token.id, sceneId: "other-scene"});
  assert.notEqual(fixture.semanticEvents.gm[0].data.tokenRef, fixture.token.uuid);
  assert.equal(fixture.semanticEvents.gm.filter(event => normalizeEntityRef(event.data.tokenRef) === normalizeEntityRef(expectedRef)).length, 3);
  assert.equal(fixture.semanticEvents.gm.filter(event => normalizeEntityRef(event.data.tokenRef) === normalizeEntityRef(otherSceneRef)).length, 0);
  assert.equal(fixture.semanticEvents.player.filter(event => normalizeEntityRef(event.data.tokenRef) === normalizeEntityRef(expectedRef)).length, 0);
});

test("pause followed by stop is terminal without replay or suffix payment", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token);
  await approveCheckpoint(fixture, movement);
  await lifecycleHook(fixture, checkpointSnapshot(fixture, movement, "paused"), "paused");
  await lifecycleHook(fixture, checkpointSnapshot(fixture, movement, "stopped"), "stopped");
  fixture.token.setOffset({i: 2, j: 0});
  const resumed = checkpointOperation(fixture.token, {id: "cannot-resume", chain: [movement.id], offsets: [{i: 3, j: 0}], passedCount: 1});
  await withFoundryGlobals(fixture, async () => assert.equal(await fixture.token._preUpdateMovement(resumed, {}), false));
  assert.equal(fixture.semanticEvents.gm.at(-1).type, "movement.interrupted");
  assert.equal(fixture.semanticEvents.gm.length, 4);
  assert.equal(fixture.persistence.operations.length, 1);
});

for ( const mismatch of ["route", "footprint", "movementId", "pending-id", "subpath", "missing-passed"] ) {
  test(`interruption fails closed for ${mismatch} evidence`, async () => {
    const fixture = createMovementRuntimeFixture();
    const movement = checkpointOperation(fixture.token);
    await approveCheckpoint(fixture, movement);
    const document = checkpointSnapshot(fixture, movement, "stopped");
    document.movement.passed = structuredClone(movement.passed);
    if ( mismatch === "route" ) document.movement.passed.waypoints[0].y += 50;
    if ( mismatch === "footprint" ) { document.width = 2; document.setSourceOffset({i: 2, j: 0}); }
    if ( mismatch === "movementId" ) document.movement.passed.waypoints[0].movementId = "unrelated";
    if ( mismatch === "pending-id" ) document.movement.passed.waypoints[0].movementId = null;
    if ( mismatch === "subpath" ) document.movement.subpathId = "unrelated";
    if ( mismatch === "missing-passed" ) delete document.movement.passed;
    assert.equal((await lifecycleHook(fixture, document, "stopped")).ok, false);
    assert.equal(fixture.persistence.operations.length, 0);
    assert.equal(fixture.semanticEvents.gm.length, 0);
    assert.equal(progressOf(fixture, movement).status, "pending");
  });
}

for ( const mismatch of ["chain", "malformed-chain", "subpath", "split", "route", "unobserved"] ) {
  test(`continuation rejects ${mismatch} rather than guessing the root or suffix`, async () => {
    const fixture = createMovementRuntimeFixture();
    const root = checkpointOperation(fixture.token);
    await approveCheckpoint(fixture, root);
    if ( mismatch !== "unobserved" ) await lifecycleHook(fixture, checkpointSnapshot(fixture, root, "paused"), "paused");
    fixture.token.setOffset({i: 2, j: 0});
    const next = checkpointOperation(fixture.token, {id: "next", chain: [root.id], offsets: [{i: 3, j: 0}], passedCount: 1});
    if ( mismatch === "chain" ) next.chain.push("missing-operation");
    if ( mismatch === "malformed-chain" ) next.chain = null;
    if ( mismatch === "subpath" ) next.subpathId = "other-subpath";
    if ( mismatch === "split" ) next.split = true;
    if ( mismatch === "route" ) next.passed.waypoints[0].y = 50;
    await withFoundryGlobals(fixture, async () => assert.equal(await fixture.token._preUpdateMovement(next, {}), false));
    assert.equal(progressOf(fixture, root).operationIds.length, 1);
    assert.equal(fixture.actor.system.resources.movement.value, mismatch === "unobserved" ? 30 : 20);
  });
}

test("repeated anchors are matched by ordered prefix, not by first endpoint occurrence", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token, {offsets: [{i: 1, j: 0}, {i: 0, j: 0}, {i: 1, j: 0}, {i: 2, j: 0}], passedCount: 3});
  await approveCheckpoint(fixture, movement);
  await lifecycleHook(fixture, checkpointSnapshot(fixture, movement, "stopped"), "stopped");
  assert.equal(progressOf(fixture, movement).completedTransitionCount, 3);
  assert.equal(fixture.actor.system.resources.movement.value, 15);
  assert.deepEqual(fixture.semanticEvents.gm.filter(event => event.type === "movement.transition").map(event => event.data.transitionIndex), [0, 1, 2]);
});

test("interrupted synthetic Token Actor payment preserves the unrelated world Actor", async () => {
  const synthetic = fakeActor("synthetic");
  synthetic.uuid = "Scene.scene-a.Token.token-a.Actor.synthetic";
  const fixture = createMovementRuntimeFixture({actor: synthetic});
  const worldActor = fakeActor("synthetic");
  fixture.playerGame.actors.set(worldActor.id, worldActor);
  fixture.gmGame.actors.set(worldActor.id, worldActor);
  const movement = checkpointOperation(fixture.token);
  await approveCheckpoint(fixture, movement);
  await lifecycleHook(fixture, checkpointSnapshot(fixture, movement, "stopped"), "stopped");
  assert.equal(synthetic.system.resources.movement.value, 20);
  assert.equal(worldActor.system.resources.movement.value, 30);
  assert.equal(fixture.persistence.operations[0].actorRef, synthetic.uuid);
});

test("forced interruption retains actual travel facts without ordinary movement payment", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token, {kind: "forced"});
  await approveCheckpoint(fixture, movement);
  await lifecycleHook(fixture, checkpointSnapshot(fixture, movement, "stopped"), "stopped");
  assert.equal(progressOf(fixture, movement).cumulativeMovementCost, 10);
  assert.equal(progressOf(fixture, movement).committedMovementCost, 0);
  assert.equal(fixture.actor.system.resources.movement.value, 30);
  assert.equal(fixture.semanticEvents.gm[2].data.budgetCost, 0);
  assert.equal(fixture.persistence.operations.length, 0);
});

test("teleport stopped before displacement does not invent the approved jump", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token, {kind: "teleport", passedCount: 0, offsets: [{i: 8, j: 0}]});
  await approveCheckpoint(fixture, movement);
  assert.equal((await lifecycleHook(fixture, checkpointSnapshot(fixture, movement, "stopped"), "stopped")).ok, true);
  assert.equal(progressOf(fixture, movement).completedTransitionCount, 0);
  assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type), ["movement.interrupted"]);
  assert.equal(fixture.actor.system.resources.movement.value, 30);
});

test("prefix payment failure preserves facts and retries only the unpaid cumulative amount", async () => {
  const fixture = createMovementRuntimeFixture({persistenceOptions: failsOnce(), onAutomationEvent() { throw new Error("observer failure"); }});
  const movement = checkpointOperation(fixture.token);
  await approveCheckpoint(fixture, movement);
  const stopped = checkpointSnapshot(fixture, movement, "stopped");
  assert.equal((await lifecycleHook(fixture, stopped, "stopped")).ok, false);
  const failed = progressOf(fixture, movement);
  assert.equal(failed.completedTransitionCount, 2);
  assert.equal(failed.committedMovementCost, 0);
  assert.equal(failed.paidTransitionCount, 0);
  assert.equal(failed.cumulativeMovementCost, 10);
  assert.equal(failed.paymentFailure.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_COMMIT_FAILED);
  assert.equal(fixture.semanticEvents.gm.length, 4);
  assert.equal((await lifecycleHook(fixture, stopped, "stopped")).ok, true);
  assert.equal((await lifecycleHook(fixture, stopped, "stopped")).duplicate, true);
  assert.equal(progressOf(fixture, movement).committedMovementCost, 10);
  assert.equal(progressOf(fixture, movement).paymentFailure, null);
  assert.equal(fixture.semanticEvents.gm.length, 4);
  assert.equal(fixture.actor.system.resources.movement.value, 20);
  assert.equal(fixture.persistence.operations.length, 2);
});

test("handoff or reload cannot infer an interrupted prefix from an approval on another client", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token);
  await approveCheckpoint(fixture, movement);
  const stopped = checkpointSnapshot(fixture, movement, "stopped");
  fixture.gmGame.users.activeGM = {id: "replacement", active: true, isGM: true};
  assert.equal((await lifecycleHook(fixture, stopped, "stopped")).ok, false);
  assert.equal(fixture.semanticEvents.gm.length, 0);
  fixture.gmGame.users.activeGM = GM;
  fixture.gmGame.wildpath.movement = createMultiplayerMovementAuthority({userId: GM.id, users: fixture.users,
    activeGMUserId: GM.id, game: fixture.gmGame, persistencePort: fixture.persistence});
  assert.equal((await lifecycleHook(fixture, stopped, "stopped")).code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_NOT_APPROVED);
  assert.equal(fixture.persistence.operations.length, 0);
});

test("authority loss during asynchronous approval cannot retain or approve the route", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token);
  const authority = createMultiplayerMovementAuthority({userId: GM.id, users: fixture.users,
    activeGMUserId: () => fixture.gmGame.users.activeGM?.id, game: fixture.gmGame,
    authorizeMovement: async options => {
      const result = await authorizeFoundryMovementIntent(options);
      fixture.gmGame.users.activeGM = OTHER_PLAYER;
      return result;
    }});
  const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, movement, user: PLAYER, game: fixture.playerGame});
  assert.equal((await authority.requestMovementApproval(intent)).approved, false);
  assert.equal(authority.getMovementProgress(intent), null);
  assert.equal(fixture.persistence.operations.length, 0);
});

test("a completed move tells its consumers before it is paid for, and settles once it is (a ram spends the rest then)", async () => {
  let paid = null;
  let atEvent = null;
  const fixture = createMovementRuntimeFixture({onAutomationEvent: (event, {settled}) => {
    if ( event.type !== "movement.completed" ) return;
    atEvent = fixture.persistence.operations.length;
    paid = settled().then(() => fixture.persistence.operations.length);
  }});
  const movement = checkpointOperation(fixture.token, {passedCount: 1, offsets: [{i: 1, j: 0}]});
  await approveCheckpoint(fixture, movement);
  assert.equal((await fireMoveTokenHook(fixture, {token: checkpointSnapshot(fixture, movement, "completed"), movement})).ok, true);
  assert.equal(atEvent, 0);
  assert.equal(await paid, 1);
});

test("three linked Large hex checkpoints retain one route and original measurement mode", async () => {
  const fixture = footprintTranslationFixture();
  const start = fixture.token.offset;
  const offsets = [1, 2, 3].map(step => ({i: start.i + step, j: start.j}));
  const chain = [];
  for ( let index = 0; index < 3; index++ ) {
    const movement = checkpointOperation(fixture.token, {id: `linked-${index}`, offsets: offsets.slice(index), passedCount: 1, chain: [...chain]});
    await approveCheckpoint(fixture, movement);
    // Later configuration changes must not change the approved route's cost units.
    fixture.gmGame.settings.get = () => MOVEMENT_MEASUREMENT_MODES.FIELDS;
    const document = checkpointSnapshot(fixture, movement, index === 2 ? "completed" : "pending");
    assert.equal((await fireMoveTokenHook(fixture, {token: document, movement})).ok, true);
    fixture.token.setOffset(offsets[index]);
    chain.push(movement.id);
    assert.equal(progressOf(fixture, movement).completedTransitionCount, index + 1);
    assert.equal(progressOf(fixture, movement).measurementMode, MOVEMENT_MEASUREMENT_MODES.DISTANCE);
    assert.equal(progressOf(fixture, movement).committedMovementCost, 5 * (index + 1));
  }
  assert.equal(fixture.actor.system.resources.movement.value, 15);
  assert.equal(fixture.semanticEvents.gm.length, 5);
  assert.equal(fixture.semanticEvents.gm.filter(event => event.type === "movement.transition").every(event => event.data.to.footprint.fields.length === 3), true);
});

test("field-mode interrupted cost converts only the newly verified fields into Actor movement", async () => {
  const fixture = createMovementRuntimeFixture({measurementMode: MOVEMENT_MEASUREMENT_MODES.FIELDS});
  const first = checkpointOperation(fixture.token, {passedCount: 1});
  await approveCheckpoint(fixture, first);
  await lifecycleHook(fixture, checkpointSnapshot(fixture, first, "paused"), "paused");
  const stopped = checkpointOperation(fixture.token, {passedCount: 2});
  await lifecycleHook(fixture, checkpointSnapshot(fixture, stopped, "stopped"), "stopped");
  assert.equal(progressOf(fixture, first).cumulativeMovementCost, 2);
  assert.equal(progressOf(fixture, first).committedMovementCost, 2);
  assert.deepEqual(fixture.persistence.operations.map(operation => operation.updates["system.resources.movement.value"]), [25, 20]);
});

test("a longer verified prefix retries failed debt together with only the new step", async () => {
  let attempt = 0;
  const fixture = createMovementRuntimeFixture({persistenceOptions: {failOn() { return ++attempt === 2; }}});
  const first = checkpointOperation(fixture.token, {passedCount: 1});
  await approveCheckpoint(fixture, first);
  assert.equal((await lifecycleHook(fixture, checkpointSnapshot(fixture, first, "paused"), "paused")).ok, true);
  const second = checkpointOperation(fixture.token, {passedCount: 2});
  assert.equal((await lifecycleHook(fixture, checkpointSnapshot(fixture, second, "paused"), "paused")).ok, false);
  assert.equal(progressOf(fixture, first).committedMovementCost, 5);
  const third = checkpointOperation(fixture.token, {passedCount: 3});
  const document = checkpointSnapshot(fixture, third, "completed");
  assert.equal((await fireMoveTokenHook(fixture, {token: document, movement: third})).ok, true);
  assert.equal(progressOf(fixture, first).committedMovementCost, 15);
  assert.equal(progressOf(fixture, first).paymentFailure, null);
  assert.equal(fixture.actor.system.resources.movement.value, 15);
  assert.equal(fixture.semanticEvents.gm.length, 5);
  assert.deepEqual(fixture.persistence.operations.map(operation => operation.updates["system.resources.movement.value"]), [25, 20, 15]);
});

test("a constrained stop at the approved final waypoint remains interruption, never guessed completion", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = checkpointOperation(fixture.token, {passedCount: 3});
  movement.constrained = true;
  movement.finished = Promise.resolve(false);
  await approveCheckpoint(fixture, movement);
  const document = checkpointSnapshot(fixture, movement, "stopped");
  assert.equal((await fireMoveTokenHook(fixture, {token: document, movement})).ok, true);
  assert.equal((await lifecycleHook(fixture, document, "stopped")).duplicate, true);
  assert.equal(progressOf(fixture, movement).status, "interrupted");
  assert.equal(progressOf(fixture, movement).remainingTransitionCount, 0);
  assert.equal(fixture.semanticEvents.gm.at(-1).data.interruption.reason, "foundry-constrained");
  assert.equal(fixture.semanticEvents.gm.some(event => event.type === "movement.completed"), false);
  assert.equal(fixture.actor.system.resources.movement.value, 15);
});

/* -------------------------------------------- */
/*  Tests                                       */
/* -------------------------------------------- */

for ( const row of [2, 3] ) {
  for ( const [dq, dr] of [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]] ) {
    test(`Large hex translation approves direction ${dq},${dr} from row ${row} and pays once`, async () => {
      const fixture = footprintTranslationFixture({row});
      const {token, actor, scene, gmAuthority, persistence, hub} = fixture;
      const adapter = createFoundryV14TacticalGridAdapter({scene});
      const original = adapter.tokenToFootprint(token);
      assert.equal(original.footprint.fields.length, 3);
      assert.notDeepEqual(adapter.pointToField(token).field, original.anchor);
      const target = scene.grid.cubeToOffset({q: 2 + dq, r: row + dr});
      const movement = movementOperation(token, {offsets: [target]});

      assert.notEqual(await approveMove(fixture, movement), false, fixture.warnings.join("\n"));
      const approval = [...gmAuthority.approvedMovements.values()][0].approval;
      assert.deepEqual(anchorKeys(approval.path), [`hex:3,${row}`, `hex:${3 + dq},${row + dr}`]);
      assert.equal(approval.evaluation.cost.amount, 5);
      assert.deepEqual(approval.evaluation.footprints.map(footprint => footprint.fields.length), [3, 3]);
      assert.equal(actor.system.resources.movement.value, 30);
      assert.equal(persistence.operations.length, 0);
      assert.deepEqual(fixture.semanticEvents, {player: [], gm: []});
      assert.equal(hub.messages.some(message => message.messageType === MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_INTENT
        && message.senderUserId === PLAYER.id && message.recipientUserId === GM.id), true);

      // V14 completion can expose old prepared values and updated source values.
      token.setSourceOffset(target);
      assert.equal((await fireMoveTokenHook(fixture, {movement, game: fixture.playerGame})).ignored, true);
      assert.equal((await fireMoveTokenHook(fixture, {movement})).committed, true);
      assert.equal((await fireMoveTokenHook(fixture, {movement})).duplicate, true);
      assert.equal(actor.system.resources.movement.value, 25);
      assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 1);
      assert.equal(hub.messages.every(message => isPlainSerializableData(message)), true);
      assert.deepEqual(fixture.semanticEvents.player, []);
      assert.deepEqual(fixture.semanticEvents.gm.map(event => event.type), [
        "movement.started", "movement.transition", "movement.completed"
      ]);
      const transition = fixture.semanticEvents.gm[1];
      assert.deepEqual(transition.data.from.footprint, approval.evaluation.footprints[0]);
      assert.deepEqual(transition.data.to.footprint, approval.evaluation.footprints[1]);
      assert.equal(transition.data.stepCost.amount, 5);
      assert.equal(transition.metadata.authority.userId, GM.id);
    });
  }
}

for ( const [topology, size, fieldCount] of [
  [GRID_TOPOLOGIES.SQUARE, CREATURE_SIZES.MEDIUM, 1],
  [GRID_TOPOLOGIES.HEX, CREATURE_SIZES.MEDIUM, 1],
  [GRID_TOPOLOGIES.SQUARE, CREATURE_SIZES.LARGE, 4],
  [GRID_TOPOLOGIES.HEX, CREATURE_SIZES.LARGE, 3],
  [GRID_TOPOLOGIES.HEX, CREATURE_SIZES.HUGE, 7]
] ) {
  for ( const steps of [1, 2] ) {
    test(`${size} ${topology} translation reconstructs dimensionless waypoints and spends ${steps * 5} ft`, async () => {
      const fixture = footprintTranslationFixture({topology, size});
      const {token, actor, scene, gmAuthority, persistence, occupiedStates} = fixture;
      const offsets = Array.from({length: steps}, (_, index) => topology === GRID_TOPOLOGIES.HEX
        ? scene.grid.cubeToOffset({q: 3 + index, r: 2}) : {i: 3 + index, j: 2});
      const movement = movementOperation(token, {offsets});
      assert.notEqual(await approveMove(fixture, movement), false, fixture.warnings.join("\n"));
      const approval = [...gmAuthority.approvedMovements.values()][0].approval;
      assert.equal(approval.path.size, size);
      assert.equal(approval.path.anchors.length, steps + 1);
      assert.deepEqual(approval.evaluation.footprints.map(footprint => footprint.fields.length), Array(steps + 1).fill(fieldCount));
      assert.equal(approval.evaluation.cost.amount, steps * 5);
      for ( const offset of offsets ) {
        const position = pointForOffset(scene, offset);
        assert.equal(occupiedStates.some(state => state.x === position.x && state.y === position.y
          && state.width === token.width && state.height === token.height
          && state.depth === token.depth && state.shape === token.shape && state.elevation === token.elevation), true);
      }
      token.setSourceOffset(offsets.at(-1));
      assert.equal((await fireMoveTokenHook(fixture, {movement})).committed, true);
      assert.equal(actor.system.resources.movement.value, 30 - steps * 5);
      assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 1);
      const transitions = fixture.semanticEvents.gm.filter(event => event.type === "movement.transition");
      assert.equal(transitions.length, steps);
      assert.deepEqual(transitions.map(event => event.data.transitionIndex), Array.from({length: steps}, (_, i) => i));
      for ( const [index, event] of transitions.entries() ) {
        assert.equal(event.data.from.footprint.fields.length, fieldCount);
        assert.equal(event.data.to.footprint.fields.length, fieldCount);
        assert.equal(event.data.cumulativeCost, (index + 1) * 5);
        assert.equal(event.data.leftFields.length + event.data.retainedFields.length, fieldCount);
        assert.equal(event.data.enteredFields.length + event.data.retainedFields.length, fieldCount);
      }
      assert.equal(fixture.semanticEvents.gm.at(-1).data.actualTotalCost, steps * 5);
    });
  }
}

test("Large translation validates and expands from source state while prepared origin is stale", async () => {
  const fixture = footprintTranslationFixture();
  const {token, scene, playerAuthority} = fixture;
  token.setSourceOffset(scene.grid.cubeToOffset({q: 3, r: 2}));
  const movement = movementOperation(token, {offsets: [scene.grid.cubeToOffset({q: 4, r: 2})]});
  movement.origin = token.toObject(true);
  const {intent} = buildFoundryMovementIntent({tokenDocument: token, movement, user: PLAYER});
  const approval = await playerAuthority.requestMovementApproval(intent);
  assert.equal(approval.approved, true, approval.reason);
  assert.deepEqual(anchorKeys(approval.path), ["hex:4,2", "hex:5,2"]);
  assert.deepEqual(token.lastCompletePathWaypoints[0], intent.origin);
  assert.equal(approval.payment.actorResourceAmount, 5);
});

test("stale Large origin position is rejected against source footprint with plain diagnostics", async () => {
  const fixture = footprintTranslationFixture();
  const {token, scene, playerAuthority, gmAuthority, actor, persistence} = fixture;
  const movement = movementOperation(token, {offsets: [scene.grid.cubeToOffset({q: 3, r: 2})]});
  const {intent} = buildFoundryMovementIntent({tokenDocument: token, movement, user: PLAYER});
  token.setSourceOffset(scene.grid.cubeToOffset({q: 4, r: 2}));
  const approval = await playerAuthority.requestMovementApproval(intent);
  assert.equal(approval.approved, false);
  assert.equal(approval.code, FOUNDRY_MOVEMENT_CODES.ORIGIN_MISMATCH);
  assert.deepEqual(approval.diagnostics.clientOriginAnchor, {q: 3, r: 2});
  assert.deepEqual(approval.diagnostics.authoritativeOriginAnchor, {q: 5, r: 2});
  assert.equal(approval.diagnostics.clientOriginFields.length, 3);
  assert.equal(approval.diagnostics.authoritativeOriginFields.length, 3);
  assert.equal(isPlainSerializableData(approval.diagnostics), true);
  assert.equal(token.completePathCalls, 0);
  assert.equal(gmAuthority.approvedMovements.size, 0);
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
});

test("client Large dimensions cannot authorize translation of an authoritative Medium Token", async () => {
  const fixture = footprintTranslationFixture();
  const {token, actor, playerAuthority} = fixture;
  const {intent} = buildFoundryMovementIntent({tokenDocument: token, movement: movementOperation(token), user: PLAYER});
  token.wildpathSize = actor.system.traits.size = CREATURE_SIZES.MEDIUM;
  token._sourcePosition = {...token._sourcePosition, width: 1, height: 1};
  const approval = await playerAuthority.requestMovementApproval(intent);
  assert.equal(approval.approved, false);
  assert.equal(approval.code, FOUNDRY_MOVEMENT_CODES.ORIGIN_MISMATCH);
  assert.equal(approval.diagnostics.authoritativeOriginFields.length, 1);
  assert.deepEqual(approval.diagnostics.mismatches.map(entry => entry.field), ["width", "height"]);
  assert.equal(token.completePathCalls, 0);
});

for ( const [field, value] of [["width", 2.5], ["height", 2.5], ["depth", 2], ["shape", 1], ["elevation", 5], ["width", null]] ) {
  test(`Large origin rejects stale or missing ${field}=${value} even with identical occupied fields`, async () => {
    const fixture = footprintTranslationFixture();
    const {token, playerAuthority} = fixture;
    const {intent} = buildFoundryMovementIntent({tokenDocument: token, movement: movementOperation(token), user: PLAYER});
    if ( value === null ) delete intent.origin[field];
    else intent.origin[field] = value;
    // An omitted width must be rejected even if Foundry can infer the same occupied fields.
    const occupied = token.getOccupiedGridSpaceOffsets;
    token.getOccupiedGridSpaceOffsets = function(data) {
      return occupied.call(this, {...data, width: data?.width ?? this.width});
    };
    const approval = await playerAuthority.requestMovementApproval(intent);
    assert.equal(approval.approved, false);
    assert.equal(approval.code, FOUNDRY_MOVEMENT_CODES.ORIGIN_MISMATCH);
    assert.deepEqual(approval.diagnostics.clientOriginFields, approval.diagnostics.authoritativeOriginFields);
    assert.equal(approval.diagnostics.mismatches.some(entry => entry.field === field), true);
    assert.equal(fixture.persistence.operations.length, 0);
  });
}

test("pixel origins representing the same full tactical footprint remain valid", async () => {
  const fixture = footprintTranslationFixture();
  const {token, scene, playerAuthority} = fixture;
  const movement = movementOperation(token, {offsets: [scene.grid.cubeToOffset({q: 3, r: 2})]});
  const {intent} = buildFoundryMovementIntent({tokenDocument: token, movement, user: PLAYER});
  intent.origin.x += 1;
  intent.origin.y += 1;
  const approval = await playerAuthority.requestMovementApproval(intent);
  assert.equal(approval.approved, true, approval.reason);
  assert.equal(approval.payment.actorResourceAmount, 5);
  const record = [...fixture.gmAuthority.approvedMovements.values()][0];
  assert.equal(record.originState.x, intent.origin.x - 1);
  assert.equal(record.originState.y, intent.origin.y - 1);
  token.setSourceOffset(scene.grid.cubeToOffset({q: 3, r: 2}));
  assert.equal((await fireMoveTokenHook(fixture, {movement})).committed, true);
  assert.equal(fixture.semanticEvents.gm.length, 3);
});

test("translation fails closed when authoritative Token source cannot be read", async () => {
  const fixture = footprintTranslationFixture();
  const {token, playerAuthority, persistence} = fixture;
  const {intent} = buildFoundryMovementIntent({tokenDocument: token, movement: movementOperation(token), user: PLAYER});
  token.toObject = () => { throw new Error("Source unavailable"); };
  const approval = await playerAuthority.requestMovementApproval(intent);
  assert.equal(approval.approved, false);
  assert.equal(approval.reason, "Source unavailable");
  assert.equal(token.completePathCalls, 0);
  assert.equal(persistence.operations.length, 0);
});

test("completed waypoint resize remains unsupported even if the intent was labeled translation", async () => {
  const fixture = footprintTranslationFixture();
  const {token, scene, playerAuthority} = fixture;
  const movement = movementOperation(token, {offsets: [scene.grid.cubeToOffset({q: 3, r: 2})]});
  const {intent} = buildFoundryMovementIntent({tokenDocument: token, movement, user: PLAYER});
  const completePath = token.getCompleteMovementPath;
  token.getCompleteMovementPath = function(waypoints) {
    return completePath.call(this, waypoints).map((waypoint, index) => index ? {...waypoint, width: 3} : waypoint);
  };
  const approval = await playerAuthority.requestMovementApproval(intent);
  assert.equal(approval.approved, false);
  assert.equal(approval.code, FOUNDRY_MOVEMENT_CODES.UNSUPPORTED_TOKEN_OPERATION);
  assert.equal(fixture.persistence.operations.length, 0);
});

test("resize then Large hex player movement spends only the synthetic Token Actor once", async () => {
  const fixture = footprintTranslationFixture({size: CREATURE_SIZES.MEDIUM});
  const {token, actor, scene, gmAuthority, persistence} = fixture;
  const worldActor = fakeActor(actor.id);
  actor.isToken = true;
  actor.parent = token;
  actor.uuid = `${token.uuid}.Actor.${actor.id}`;
  fixture.playerGame.actors.set(actor.id, worldActor);
  fixture.gmGame.actors.set(actor.id, worldActor);
  const resize = resizeOperation(token);
  assert.notEqual(await approveMove(fixture, resize), false);
  resizeTokenSource(token, {width: 2, height: 2});
  assert.equal((await fireMoveTokenHook(fixture, {movement: resize})).spent, false);
  assert.deepEqual(fixture.semanticEvents, {player: [], gm: []});
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);

  const target = scene.grid.cubeToOffset({q: 3, r: 2});
  const movement = movementOperation(token, {id: "move-after-resize", offsets: [target]});
  assert.notEqual(await approveMove(fixture, movement), false, fixture.warnings.join("\n"));
  const approval = [...gmAuthority.approvedMovements.values()].find(record => record.movementId === movement.id).approval;
  assert.equal(approval.path.size, CREATURE_SIZES.LARGE);
  assert.deepEqual(approval.evaluation.footprints.map(footprint => footprint.fields.length), [3, 3]);
  assert.equal(approval.actorRef.synthetic, true);
  token.setSourceOffset(target);
  assert.equal((await fireMoveTokenHook(fixture, {movement, game: fixture.playerGame})).ignored, true);
  const results = await withFoundryGlobals(fixture, () => Promise.all([
    onFoundryV14MoveToken(token, movement, {}, PLAYER, {game: fixture.gmGame}),
    onFoundryV14MoveToken(token, movement, {}, PLAYER, {game: fixture.gmGame})
  ]), {game: fixture.gmGame});
  assert.equal(results.filter(result => result.committed).length, 1);
  assert.equal(actor.system.resources.movement.value, 25);
  assert.equal(worldActor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 1);
  assert.equal(persistence.operations[0].actorRef, actor.uuid);
  assert.equal(fixture.semanticEvents.gm.length, 3);
  assert.deepEqual(fixture.semanticEvents.player, []);
  assert.equal(fixture.semanticEvents.gm.every(event => event.data.actorRef === `uuid:${actor.uuid}`), true);
});

test("WildPath registers the moveToken hook as the normal movement completion seam", () => {
  const source = readFileSync(new URL("../wildpath.mjs", import.meta.url), "utf8");
  const registrations = source.match(/Hooks\.on\("moveToken"/g) ?? [];
  assert.equal(registrations.length, 1);
  assert.match(source, /onFoundryV14MoveToken/);
});

test("production TokenDocument movement routes through active-GM authority and commits from moveToken once", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, hub, gmAuthority, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-medium-square",
    offsets: [{i: 1, j: 0}, {i: 2, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.deepEqual(anchorKeys(approval.path), ["square:0,0", "square:1,0", "square:2,0"]);
  assert.equal(approval.evaluation.valid, true);
  assert.equal(approval.evaluation.cost.amount, 10);
  assert.equal(approval.evaluation.affordable, true);
  assert.equal(hub.messages.some(message => message.messageType === MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_INTENT), true);
  assert.equal(hub.messages.every(message => isPlainSerializableData(message)), true);

  assert.equal(token._onUpdateMovement, undefined, "WildPath does not account movement there");
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);

  moveTokenToOffset(token, {i: 2, j: 0});
  const playerObserved = await fireMoveTokenHook(fixture, {
    movement,
    user: {...PLAYER, isSelf: true},
    game: fixture.playerGame
  });
  assert.equal(playerObserved.ok, true);
  assert.equal(playerObserved.ignored, true);

  const committed = await fireMoveTokenHook(fixture, {movement});
  assert.equal(committed.ok, true);
  assert.equal(committed.committed, true);

  assert.equal(actor.system.resources.movement.value, 20);
  assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 1);
  assert.equal(hub.messages.some(message => message.messageType === MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_COMMIT), false);
  assert.equal(hub.messages.some(message => message.messageType === MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_RESULT), true);
});

test("moveToken completion verifies source Token state while prepared state remains old", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, gmAuthority, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-source-state-prepared-old",
    offsets: [{i: 1, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement, fixture.gmGame), false);
  assert.equal(gmAuthority.approvedMovements.size, 1);

  assert.equal(token._onUpdateMovement, undefined, "WildPath does not account movement there");
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
  assert.equal(fixture.gmAuthority.errors.some(event => event.result?.code === FOUNDRY_MOVEMENT_CODES.DESTINATION_MISMATCH), false);
  assert.equal(fixture.warnings.some(message => message.includes(FOUNDRY_MOVEMENT_CODES.DESTINATION_MISMATCH)), false);

  const observedToken = observedTokenWithOffsets(token, {
    preparedOffset: {i: 0, j: 0},
    sourceOffset: {i: 1, j: 0}
  });
  assert.deepEqual(pointForToken(observedToken), pointForOffset(token.parent, {i: 0, j: 0}));
  assert.deepEqual(sourcePointForToken(observedToken), pointForOffset(token.parent, {i: 1, j: 0}));
  assert.deepEqual(observedToken.getOccupiedGridSpaceOffsets(), [{i: 0, j: 0}]);
  assert.deepEqual(observedToken.getOccupiedGridSpaceOffsets(observedToken.toObject(true)), [{i: 1, j: 0}]);
  const committed = await fireMoveTokenHook(fixture, {
    token: observedToken,
    movement,
    user: {...GM, isSelf: true},
    game: fixture.gmGame
  });

  assert.equal(committed.ok, true);
  assert.equal(committed.committed, true);
  assert.equal(actor.system.resources.movement.value, 25);
  assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 1);
  assert.equal(fixture.gmAuthority.errors.length, 0);
});

test("moveToken completion rejects source state that differs from the approved destination", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-source-mismatch",
    offsets: [{i: 1, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  const observedToken = observedTokenWithOffsets(token, {
    preparedOffset: {i: 1, j: 0},
    sourceOffset: {i: 2, j: 0}
  });

  const committed = await fireMoveTokenHook(fixture, {token: observedToken, movement});
  assert.equal(committed.ok, false);
  assert.equal(committed.code, FOUNDRY_MOVEMENT_CODES.DESTINATION_MISMATCH);

  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
});

test("moveToken completion does not trust movement.destination over Token source state", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-destination-disagrees-with-source",
    offsets: [{i: 1, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  assert.deepEqual({x: movement.destination.x, y: movement.destination.y}, pointForOffset(token.parent, {i: 1, j: 0}));
  const observedToken = observedTokenWithOffsets(token, {
    preparedOffset: {i: 0, j: 0},
    sourceOffset: {i: 2, j: 0}
  });

  const committed = await fireMoveTokenHook(fixture, {token: observedToken, movement});
  assert.equal(committed.ok, false);
  assert.equal(committed.code, FOUNDRY_MOVEMENT_CODES.DESTINATION_MISMATCH);
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
});

test("fake Foundry complete path expands only between supplied waypoints", () => {
  const fixture = createMovementRuntimeFixture();
  const {token} = fixture;
  const destination = pointForOffset(token.parent, {i: 2, j: 0});
  const origin = pointForOffset(token.parent, {i: 0, j: 0});

  const destinationOnly = token.getCompleteMovementPath([destination]);
  const withOrigin = token.getCompleteMovementPath([origin, destination]);

  assert.deepEqual(destinationOnly, [destination]);
  assert.deepEqual(withOrigin, [
    origin,
    pointForOffset(token.parent, {i: 1, j: 0}),
    destination
  ]);
});

test("raw Foundry movement serialization preserves Token footprint dimensions", () => {
  const fixture = createMovementRuntimeFixture();
  const {token} = fixture;
  const movement = resizeOperation(token, {id: "resize-serialize"});
  const built = buildFoundryMovementIntent({
    tokenDocument: token,
    movement,
    user: PLAYER,
    game: fixture.playerGame
  });

  assert.equal(built.ok, true);
  assert.equal(built.intent.origin.width, 1);
  assert.equal(built.intent.origin.height, 1);
  assert.equal(built.intent.origin.depth, 1);
  assert.equal(built.intent.origin.shape, 0);
  assert.equal(built.intent.destination.width, 2);
  assert.equal(built.intent.destination.height, 2);
  assert.equal(built.intent.destination.depth, 1);
  assert.equal(built.intent.destination.shape, 0);
  assert.equal(built.intent.waypoints[0].action, "displace");
  assert.equal(built.intent.waypoints[0].explicit, true);
  assert.equal(built.intent.waypoints[0].intermediate, false);
  assert.equal(built.intent.waypoints[0].snapped, false);
  assert.equal(built.intent.waypoints[0].cost, 0);
  assert.equal(isPlainSerializableData(built.intent), true);
  assert.deepEqual(JSON.parse(JSON.stringify(built.intent)), built.intent);
});

test("live-shaped zero-cost config displace payload is classified as footprint resize", () => {
  const fixture = createMovementRuntimeFixture();
  const {token} = fixture;
  const movement = resizeOperation(token, {id: "resize-classifier"});
  const built = buildFoundryMovementIntent({
    tokenDocument: token,
    movement,
    user: PLAYER,
    game: fixture.playerGame
  });
  const classified = classifyFoundryTokenOperation({
    movement,
    origin: built.intent.origin,
    destination: built.intent.destination,
    waypoints: built.intent.waypoints
  });

  assert.equal(classified.type, FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE);
  assert.equal(classified.hasFootprintChange, true);
  assert.equal(built.intent.movementKind, MOVEMENT_KINDS.VOLUNTARY);
  assert.equal(built.intent.foundry.tokenOperationType, FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE);
});

test("square Token resize is approved through production movement and consumes no movement", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, gmAuthority, persistence} = fixture;
  const movement = resizeOperation(token, {id: "resize-square"});

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.equal(approval.footprintTransition.operationType, FOUNDRY_TOKEN_OPERATION_TYPES.RESIZE);
  assert.equal(approval.payment.consumesBudget, false);
  assert.equal(approval.payment.amount, 0);
  assert.equal(approval.path, null);
  assert.equal(approval.footprintTransition.destination.footprint.size, CREATURE_SIZES.LARGE);
  assert.deepEqual(new Set(approval.footprintTransition.destination.footprint.fieldKeys), new Set([
    "square:0,0",
    "square:1,0",
    "square:0,1",
    "square:1,1"
  ]));

  resizeTokenSource(token, {width: 2, height: 2, depth: 1, shape: 0});
  const committed = await fireMoveTokenHook(fixture, {movement});

  assert.equal(committed.ok, true);
  assert.equal(committed.committed, true);
  assert.equal(committed.spent, false);
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
});

test("Token resize succeeds with nearly exhausted movement and does not refresh it", async () => {
  const actor = fakeActor("nearly-exhausted", {movement: 5, maxMovement: 30});
  const fixture = createMovementRuntimeFixture({actor});
  const {token, persistence} = fixture;
  const movement = resizeOperation(token, {id: "resize-nearly-exhausted"});

  assert.notEqual(await approveMove(fixture, movement), false);
  resizeTokenSource(token, {width: 2, height: 2, depth: 1, shape: 0});
  const committed = await fireMoveTokenHook(fixture, {movement});

  assert.equal(committed.ok, true);
  assert.equal(committed.spent, false);
  assert.equal(actor.system.resources.movement.value, 5);
  assert.equal(persistence.operations.length, 0);
});

test("stale Token resize origin is rejected before payment or completion", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const origin = tokenStateForOffset(token, {i: 0, j: 0}, {width: 1, height: 1, depth: 1, shape: 0});
  const movement = resizeOperation(token, {
    id: "resize-stale-origin",
    origin,
    destination: {...origin, width: 2, height: 2}
  });
  resizeTokenSource(token, {width: 2, height: 2, depth: 1, shape: 0});

  assert.equal(await approveMove(fixture, movement), false);

  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
  assert.equal(fixture.playerAuthority.errors.at(-1).approval.code, FOUNDRY_MOVEMENT_CODES.ORIGIN_MISMATCH);
});

test("hex Token resize uses the existing Large hex footprint provider and consumes no movement", async () => {
  const fixture = createMovementRuntimeFixture({
    grid: new FakeHexGrid()
  });
  const {actor, token, gmAuthority, persistence} = fixture;
  const movement = resizeOperation(token, {id: "resize-hex"});

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.equal(approval.code, FOUNDRY_MOVEMENT_CODES.OK);
  assert.equal(approval.footprintTransition.destination.footprint.topology, GRID_TOPOLOGIES.HEX);
  assert.equal(approval.footprintTransition.destination.footprint.size, CREATURE_SIZES.LARGE);
  assert.equal(approval.footprintTransition.destination.footprint.fields.length, 3);
  assert.equal(
    approval.footprintTransition.destination.footprint.fieldKeys.every(key => key.startsWith("hex:")),
    true
  );

  resizeTokenSource(token, {width: 2, height: 2, depth: 1, shape: 0});
  const committed = await fireMoveTokenHook(fixture, {movement});
  const actualFootprint = createFoundryV14TacticalGridAdapter({scene: token.parent}).tokenToFootprint(token);

  assert.equal(committed.ok, true);
  assert.equal(committed.spent, false);
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
  assert.equal(actualFootprint.footprint.size, CREATURE_SIZES.LARGE);
  assert.equal(actualFootprint.footprint.fields.length, 3);
});

test("config position changes with unchanged dimensions remain translation movement", async () => {
  const fixture = createMovementRuntimeFixture();
  const {token, gmAuthority} = fixture;
  const movement = movementOperation(token, {
    id: "move-config-position",
    offsets: [{i: 1, j: 0}]
  });
  movement.method = "config";
  movement.constrainOptions = {ignoreCost: true};

  const built = buildFoundryMovementIntent({
    tokenDocument: token,
    movement,
    user: PLAYER,
    game: fixture.playerGame
  });
  assert.equal(built.intent.foundry.tokenOperationType, FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION);

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.equal(approval.path.type, "MovementPath");
  assert.equal(approval.payment.consumesBudget, true);
  assert.equal(approval.evaluation.cost.amount, 5);
});

test("combined translation and resize is distinguished and explicitly rejected", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const origin = tokenStateForOffset(token, {i: 0, j: 0}, {width: 1, height: 1, depth: 1, shape: 0});
  const destination = tokenStateForOffset(token, {i: 1, j: 0}, {width: 2, height: 2, depth: 1, shape: 0});
  const movement = resizeOperation(token, {
    id: "resize-and-translate",
    origin,
    destination
  });
  movement.passed.cost = 5;
  movement.passed.distance = 5;
  movement.passed.spaces = 1;
  movement.passed.waypoints = [{
    ...destination,
    cost: 5,
    action: "move",
    explicit: true,
    intermediate: false,
    snapped: false
  }];

  const built = buildFoundryMovementIntent({
    tokenDocument: token,
    movement,
    user: PLAYER,
    game: fixture.playerGame
  });
  assert.equal(built.intent.foundry.tokenOperationType, FOUNDRY_TOKEN_OPERATION_TYPES.TRANSLATION_RESIZE);

  assert.equal(await approveMove(fixture, movement), false);

  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
  assert.equal(fixture.playerAuthority.errors.at(-1).approval.code, FOUNDRY_MOVEMENT_CODES.UNSUPPORTED_TOKEN_OPERATION);
});

test("10-ft orthogonal drag with one raw endpoint expands through the authoritative origin", async () => {
  const fixture = createMovementRuntimeFixture();
  const {token, gmAuthority} = fixture;
  const movement = movementOperation(token, {
    id: "move-raw-orthogonal-10",
    offsets: [{i: 2, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.deepEqual(anchorKeys(approval.path), ["square:0,0", "square:1,0", "square:2,0"]);
  assert.equal(approval.evaluation.valid, true);
  assert.equal(approval.evaluation.cost.amount, 10);
  assert.equal(approval.evaluation.failures.some(failure => failure.code === "NON_ADJACENT_STEP"), false);
});

test("adapter does not duplicate origin when Foundry waypoints already include it", () => {
  const fixture = createMovementRuntimeFixture();
  const {token, scene, gmGame} = fixture;
  const movement = movementOperation(token, {
    id: "move-origin-already-present",
    offsets: [{i: 0, j: 0}, {i: 2, j: 0}]
  });
  const built = buildFoundryMovementIntent({
    tokenDocument: token,
    movement,
    user: PLAYER,
    game: gmGame
  });
  const translated = foundryMovementIntentToMovementPath({
    intent: built.intent,
    tokenDocument: token,
    scene
  });

  assert.equal(translated.ok, true);
  assert.deepEqual(token.lastCompletePathWaypoints.map(({x, y}) => ({x, y})), [
    pointForOffset(token.parent, {i: 0, j: 0}),
    pointForOffset(token.parent, {i: 2, j: 0})
  ]);
  assert.deepEqual(anchorKeys(translated.path), ["square:0,0", "square:1,0", "square:2,0"]);
});

test("square diagonal TokenDocument movement is valid and costs one grid distance per step", async () => {
  const fixture = createMovementRuntimeFixture();
  const {token, gmAuthority} = fixture;
  const movement = movementOperation(token, {
    id: "move-square-diagonal",
    offsets: [{i: 1, j: 1}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.deepEqual(anchorKeys(approval.path), ["square:0,0", "square:1,1"]);
  assert.equal(approval.evaluation.valid, true);
  assert.equal(approval.evaluation.transitions[0].adjacent, true);
  assert.equal(approval.evaluation.cost.amount, 5);
});

test("two-step square diagonal route remains ordered route costing", async () => {
  const fixture = createMovementRuntimeFixture();
  const {token, gmAuthority} = fixture;
  const movement = movementOperation(token, {
    id: "move-square-diagonal-two-step",
    offsets: [{i: 2, j: 2}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.deepEqual(anchorKeys(approval.path), ["square:0,0", "square:1,1", "square:2,2"]);
  assert.equal(approval.evaluation.valid, true);
  assert.equal(approval.evaluation.transitions.length, 2);
  assert.equal(approval.evaluation.transitions.every(transition => transition.adjacent), true);
  assert.equal(approval.evaluation.cost.amount, 10);
});

test("unaffordable one-endpoint drag rejects before Foundry moves the Token", async () => {
  const actor = fakeActor("slow-actor", {movement: 5, maxMovement: 5});
  const fixture = createMovementRuntimeFixture({actor});
  const {token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-unaffordable-expanded",
    offsets: [{i: 2, j: 0}]
  });

  assert.equal(await approveMove(fixture, movement), false);

  assert.equal(actor.system.resources.movement.value, 5);
  assert.equal(token.x, 0);
  assert.equal(persistence.operations.length, 0);
  assert.equal(fixture.playerAuthority.errors.at(-1).approval.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_UNAFFORDABLE);
});

test("active GM duplicate moveToken observations remain idempotent", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-observed-duplicate",
    offsets: [{i: 1, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  moveTokenToOffset(token, {i: 1, j: 0});

  const first = await fireMoveTokenHook(fixture, {movement});
  assert.equal(first.ok, true);
  assert.equal(first.committed, true);

  const duplicate = await fireMoveTokenHook(fixture, {movement});
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_ALREADY_COMMITTED);

  assert.equal(actor.system.resources.movement.value, 25);
  assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 1);
});

test("moveToken observation does not spend when Foundry movement finished false", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-finished-false",
    offsets: [{i: 1, j: 0}],
    finished: false
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  moveTokenToOffset(token, {i: 1, j: 0});

  const observed = await fireMoveTokenHook(fixture, {movement});
  assert.equal(observed.ok, false);
  assert.equal(observed.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_OBSERVATION_AMBIGUOUS);
  assert.equal(observed.ignored, true);
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
});

test("unaffordable TokenDocument movement is rejected before commit and leaves budget unchanged", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-too-far",
    offsets: [{i: 7, j: 0}]
  });

  assert.equal(await approveMove(fixture, movement), false);

  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(token.x, 0);
  assert.equal(persistence.operations.length, 0);
  assert.equal(fixture.playerAuthority.errors.at(-1).approval.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_UNAFFORDABLE);
});

test("ordinary movement rejects non-adjacent topology when Foundry complete path is not expanded", async () => {
  const fixture = createMovementRuntimeFixture({
    tokenOptions: {
      expandCompletePath: false
    }
  });
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-endpoint-shortcut",
    offsets: [{i: 2, j: 0}]
  });

  assert.equal(await approveMove(fixture, movement), false);

  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
  assert.equal(fixture.playerAuthority.errors.at(-1).approval.code, "NON_ADJACENT_STEP");
});

test("Foundry segment endpoint waypoints are expanded before MovementPath evaluation", async () => {
  const fixture = createMovementRuntimeFixture();
  const {token, scene, gmGame} = fixture;
  const movement = movementOperation(token, {
    id: "move-expanded",
    offsets: [{i: 3, j: 0}]
  });
  const built = buildFoundryMovementIntent({
    tokenDocument: token,
    movement,
    user: PLAYER,
    game: gmGame
  });

  assert.equal(built.ok, true);
  assert.equal(built.intent.waypoints.length, 1);
  const translated = foundryMovementIntentToMovementPath({
    intent: built.intent,
    tokenDocument: token,
    scene
  });

  assert.equal(translated.ok, true);
  assert.equal(token.completePathCalls, 1);
  assert.deepEqual(token.lastCompletePathWaypoints.map(({x, y}) => ({x, y})), [
    pointForOffset(token.parent, {i: 0, j: 0}),
    pointForOffset(token.parent, {i: 3, j: 0})
  ]);
  assert.deepEqual(anchorKeys(translated.path), ["square:0,0", "square:1,0", "square:2,0", "square:3,0"]);
});

test("large square movement reconstructs the 2x2 footprint from the Foundry token", async () => {
  const actor = fakeActor("large-actor", {size: CREATURE_SIZES.LARGE});
  const fixture = createMovementRuntimeFixture({
    actor,
    tokenOptions: {
      id: "large-token",
      size: CREATURE_SIZES.LARGE
    }
  });
  const {token, gmAuthority} = fixture;
  const movement = movementOperation(token, {
    id: "move-large-square",
    offsets: [{i: 1, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.equal(approval.path.size, CREATURE_SIZES.LARGE);
  assert.deepEqual(new Set(approval.evaluation.footprints[1].fieldKeys), new Set([
    "square:1,0",
    "square:2,0",
    "square:1,1",
    "square:2,1"
  ]));
});

test("hex Foundry adapter movement produces hex MovementPath anchors", async () => {
  const fixture = createMovementRuntimeFixture({
    grid: new FakeHexGrid()
  });
  const {token, gmAuthority} = fixture;
  const movement = movementOperation(token, {
    id: "move-hex",
    offsets: [{i: 1, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);

  const approval = [...gmAuthority.approvedMovements.values()][0].approval;
  assert.equal(approval.path.topology, GRID_TOPOLOGIES.HEX);
  assert.deepEqual(anchorKeys(approval.path), ["hex:0,0", "hex:1,0"]);
  assert.equal(approval.evaluation.valid, true);
});

test("duplicate completed movement spends ordinary movement budget only once", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-duplicate-completion",
    offsets: [{i: 2, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  moveTokenToOffset(token, {i: 2, j: 0});
  assert.equal((await fireMoveTokenHook(fixture, {movement})).ok, true);

  const completion = completionOf(fixture, movement);
  const first = await fixture.playerAuthority.commitMovementCompletion(completion);
  const second = await fixture.playerAuthority.commitMovementCompletion(completion);

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(actor.system.resources.movement.value, 20);
  assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 1);
});

test("concurrent duplicate movement completions share one budget commit", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-concurrent-direct-completion",
    offsets: [{i: 2, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  moveTokenToOffset(token, {i: 2, j: 0});

  const completion = completionOf(fixture, movement);
  const [first, second] = await Promise.all([
    fixture.gmAuthority.observeMovementCompletion(completion, {tokenDocument: token}),
    fixture.gmAuthority.observeMovementCompletion(completion, {tokenDocument: token})
  ]);

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(actor.system.resources.movement.value, 20);
  assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 1);
});

test("concurrent movement commit socket envelopes spend movement once", async () => {
  const fixture = createMovementRuntimeFixture({persistenceOptions: failsOnce()});
  const {actor, token, gmAuthority, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-concurrent-socket-completion",
    offsets: [{i: 2, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  moveTokenToOffset(token, {i: 2, j: 0});
  assert.equal((await fireMoveTokenHook(fixture, {movement})).ok, false);
  assert.equal(fixture.semanticEvents.gm.length, 4);

  const completion = completionOf(fixture, movement);
  const envelopeA = createResolutionSocketEnvelope({
    messageId: "movement-commit-concurrent-a",
    messageType: MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_COMMIT,
    senderUserId: PLAYER.id,
    recipientUserId: GM.id,
    resolutionId: completion.resolutionId,
    payload: {completion}
  });
  const envelopeB = createResolutionSocketEnvelope({
    messageId: "movement-commit-concurrent-b",
    messageType: MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_COMMIT,
    senderUserId: PLAYER.id,
    recipientUserId: GM.id,
    resolutionId: completion.resolutionId,
    payload: {completion}
  });

  const results = await Promise.all([
    gmAuthority.handleEnvelope(envelopeA),
    gmAuthority.handleEnvelope(envelopeB)
  ]);

  assert.equal(results.every(result => result.ok === true), true);
  assert.equal(results.some(result => result.result.code === FOUNDRY_MOVEMENT_CODES.OK), true);
  assert.equal(results.some(result => result.result.code === FOUNDRY_MOVEMENT_CODES.MOVEMENT_ALREADY_COMMITTED), true);
  assert.equal(actor.system.resources.movement.value, 20);
  assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 2);
  assert.equal(fixture.semanticEvents.gm.length, 4);
});

test("failed movement commit clears the in-flight idempotency guard for retry", async () => {
  let failNextMovementSpend = true;
  const fixture = createMovementRuntimeFixture({
    persistenceOptions: {
      failOn(operation) {
        if ( operation.type !== "updateActor" || failNextMovementSpend !== true ) return false;
        failNextMovementSpend = false;
        return true;
      }
    }
  });
  const {actor, token, gmAuthority, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-commit-retry-after-failure",
    offsets: [{i: 2, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  moveTokenToOffset(token, {i: 2, j: 0});

  const completion = completionOf(fixture, movement);

  const failed = await fireMoveTokenHook(fixture, {movement});
  assert.equal(failed.ok, false);
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(gmAuthority.getCommitted(completion), null);
  assert.equal(fixture.playerAuthority.errors.at(-1).result.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_COMMIT_FAILED);

  const retry = await fixture.playerAuthority.commitMovementCompletion(completion);
  assert.equal(retry.ok, true);
  assert.equal(actor.system.resources.movement.value, 20);
  assert.equal(persistence.operations.filter(operation => operation.type === "updateActor").length, 2);
});

test("rejected movement completion does not spend without a valid approval record", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token, persistence} = fixture;
  const movement = movementOperation(token, {
    id: "move-rejected-completion",
    offsets: [{i: 7, j: 0}]
  });

  assert.equal(await approveMove(fixture, movement), false);
  moveTokenToOffset(token, {i: 7, j: 0});
  const completion = completionOf(fixture, movement);
  const result = await fixture.playerAuthority.commitMovementCompletion(completion);

  assert.equal(result.ok, true);
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(persistence.operations.length, 0);
  assert.equal(fixture.gmAuthority.errors.length, 0);
});

test("wrong user, wrong token, and stale movement id cannot reuse an approval", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, scene, token, gmAuthority} = fixture;
  const otherToken = fakeTokenDocument({
    id: "token-b",
    actor: fakeActor("actor-b"),
    scene,
    offset: {i: 0, j: 1}
  });
  const movement = movementOperation(token, {
    id: "move-secure",
    offsets: [{i: 1, j: 0}]
  });

  assert.notEqual(await approveMove(fixture, movement), false);
  moveTokenToOffset(token, {i: 1, j: 0});

  const completion = completionOf(fixture, movement);
  const wrongUserEnvelope = createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_COMMIT,
    senderUserId: OTHER_PLAYER.id,
    recipientUserId: GM.id,
    resolutionId: completion.resolutionId,
    payload: {
      completion: {...completion, sourceUserId: OTHER_PLAYER.id}
    }
  });
  const wrongUser = await gmAuthority.handleEnvelope(wrongUserEnvelope);
  assert.equal(wrongUser.result.code, MULTIPLAYER_AUTHORITY_CODES.WRONG_USER);
  assert.equal(actor.system.resources.movement.value, 30);

  const spoofedSourceUserEnvelope = createResolutionSocketEnvelope({
    messageId: "movement-commit-spoofed-source-user",
    messageType: MULTIPLAYER_MESSAGE_TYPES.MOVEMENT_COMMIT,
    senderUserId: OTHER_PLAYER.id,
    recipientUserId: GM.id,
    resolutionId: completion.resolutionId,
    payload: {
      completion: {...completion, sourceUserId: PLAYER.id}
    }
  });
  const spoofedSourceUser = await gmAuthority.handleEnvelope(spoofedSourceUserEnvelope);
  assert.equal(spoofedSourceUser.result.code, MULTIPLAYER_AUTHORITY_CODES.WRONG_USER);
  assert.equal(actor.system.resources.movement.value, 30);

  const wrongToken = await fixture.playerAuthority.commitMovementCompletion({
    ...completion,
    tokenRef: {
      ...completion.tokenRef,
      id: otherToken.id,
      ref: otherToken.uuid,
      uuid: otherToken.uuid
    }
  });
  assert.equal(wrongToken.ok, true);
  assert.equal(fixture.playerAuthority.errors.at(-1).result.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_NOT_APPROVED);
  assert.equal(actor.system.resources.movement.value, 30);

  const staleId = await fixture.playerAuthority.commitMovementCompletion({
    ...completion,
    movementId: "move-secure-stale",
    resolutionId: "movement:move-secure-stale"
  });
  assert.equal(staleId.ok, true);
  assert.equal(fixture.playerAuthority.errors.at(-1).result.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_NOT_APPROVED);
  assert.equal(actor.system.resources.movement.value, 30);
});

test("MovementIntent and movement socket envelopes survive JSON round-trip without Foundry objects", async () => {
  const fixture = createMovementRuntimeFixture();
  const {token, hub} = fixture;
  const movement = movementOperation(token, {
    id: "move-serializable",
    offsets: [{i: 1, j: 0}]
  });
  const built = buildFoundryMovementIntent({
    tokenDocument: token,
    movement,
    user: PLAYER,
    game: fixture.playerGame
  });

  assert.equal(built.ok, true);
  assert.equal(isPlainSerializableData(built.intent), true);
  assert.deepEqual(JSON.parse(JSON.stringify(built.intent)), built.intent);

  await fixture.playerAuthority.requestMovementApproval(built.intent);
  for ( const message of hub.messages ) {
    assert.equal(isPlainSerializableData(message), true);
    assert.deepEqual(JSON.parse(JSON.stringify(message)), message);
  }
});

test("explicit forced and teleport movement preserve no-ordinary-budget semantics", async () => {
  const fixture = createMovementRuntimeFixture();
  const {actor, token} = fixture;

  const forced = movementOperation(token, {
    id: "move-forced",
    offsets: [{i: 1, j: 0}],
    kind: MOVEMENT_KINDS.FORCED,
    mode: "walk"
  });
  assert.notEqual(await approveMove(fixture, forced, fixture.gmGame), false);
  moveTokenToOffset(token, {i: 1, j: 0});
  await fixture.gmAuthority.commitMovementCompletion(completionOf(fixture, forced, GM, fixture.gmGame));

  const teleport = movementOperation(token, {
    id: "move-teleport",
    offsets: [{i: 6, j: 0}],
    kind: MOVEMENT_KINDS.TELEPORT,
    mode: "teleport"
  });
  assert.notEqual(await approveMove(fixture, teleport, fixture.gmGame), false);
  moveTokenToOffset(token, {i: 6, j: 0});
  await fixture.gmAuthority.commitMovementCompletion(completionOf(fixture, teleport, GM, fixture.gmGame));

  assert.equal(actor.system.resources.movement.value, 30);
});

test("authoritative facts wait for finished and emit once across concurrent GM and repeated player observations", async () => {
  const fixture = createMovementRuntimeFixture();
  const {token, gmAuthority, semanticEvents, actor} = fixture;
  const movement = movementOperation(token, {offsets: [{i: 2, j: 0}]});
  let finish;
  movement.finished = new Promise(resolve => { finish = resolve; });
  assert.notEqual(await approveMove(fixture, movement), false);
  const record = [...gmAuthority.approvedMovements.values()][0];
  assert.equal(record.progress.status, "pending");
  assert.deepEqual(record.semanticEvents, []);
  token.setSourceOffset({i: 2, j: 0});
  await withFoundryGlobals(fixture, async () => {
    const observations = [fixture.playerGame, fixture.gmGame, fixture.gmGame].map(game =>
      onFoundryV14MoveToken(token, movement, {}, PLAYER, {game}));
    await Promise.resolve();
    assert.deepEqual(semanticEvents, {player: [], gm: []});
    assert.equal(actor.system.resources.movement.value, 30);
    finish(true);
    const results = await Promise.all(observations);
    assert.equal(results.filter(result => result.committed).length, 1);
  }, {game: fixture.gmGame});
  assert.equal((await fireMoveTokenHook(fixture, {movement})).duplicate, true);
  assert.equal((await fireMoveTokenHook(fixture, {movement, game: fixture.playerGame})).ignored, true);
  assert.deepEqual(semanticEvents.player, []);
  assert.deepEqual(semanticEvents.gm.map(event => event.type), [
    "movement.started", "movement.transition", "movement.transition", "movement.completed"
  ]);
  assert.equal(new Set(semanticEvents.gm.map(event => event.id)).size, 4);
  assert.equal(record.progress.status, "completed");
  assert.equal(record.progress.completedTransitionCount, 2);
  assert.equal(record.progress.cumulativeCost, 10);
  assert.equal(actor.system.resources.movement.value, 20);
  assert.equal(fixture.persistence.operations.length, 1);
  for ( const event of semanticEvents.gm ) {
    assert.equal(isPlainSerializableData(event), true);
    assert.deepEqual(event.metadata.authority, {userId: GM.id, mode: "active-gm"});
    assert.deepEqual(event.metadata.observation, {
      source: "foundry-v14", lifecycle: "moveToken", timing: "completion-reconciled", finished: true
    });
  }
});

for ( const outcome of ["false", "rejected", "missing"] ) {
  test(`movement with ${outcome} finished confirmation emits no movement facts`, async () => {
    const fixture = createMovementRuntimeFixture();
    const movement = movementOperation(fixture.token);
    assert.notEqual(await approveMove(fixture, movement), false);
    fixture.token.setSourceOffset({i: 1, j: 0});
    movement.finished = outcome === "missing" ? undefined
      : outcome === "rejected" ? Promise.reject(new Error("stopped")) : Promise.resolve(false);
    assert.equal((await fireMoveTokenHook(fixture, {movement})).ignored, true);
    assert.deepEqual(fixture.semanticEvents, {player: [], gm: []});
    assert.equal(fixture.persistence.operations.length, 0);
    assert.equal([...fixture.gmAuthority.approvedMovements.values()][0].progress.status, "pending");
  });
}

for ( const mismatch of ["source", "route", "missing-route"] ) {
  test(`completed movement rejects ${mismatch} mismatch without authoring approved route facts`, async () => {
    const fixture = createMovementRuntimeFixture();
    const movement = movementOperation(fixture.token, {offsets: [{i: 2, j: 0}]});
    assert.notEqual(await approveMove(fixture, movement), false);
    fixture.token.setSourceOffset({i: mismatch === "source" ? 1 : 2, j: 0});
    if ( mismatch === "route" ) movement.pending.waypoints.unshift(pointForOffset(fixture.scene, {i: 0, j: 1}));
    if ( mismatch === "missing-route" ) movement.pending.waypoints = [];
    const result = await fireMoveTokenHook(fixture, {movement});
    assert.equal(result.ok, false);
    assert.equal(result.code, mismatch === "source" ? FOUNDRY_MOVEMENT_CODES.DESTINATION_MISMATCH
      : FOUNDRY_MOVEMENT_CODES.COMPLETION_ROUTE_MISMATCH);
    assert.deepEqual(fixture.semanticEvents, {player: [], gm: []});
    assert.equal(fixture.persistence.operations.length, 0);
  });
}

/** A move along `offsets` in Foundry movement action `action`; returns whether the authority approved it. */
async function moveInMode(fixture, {action, offsets, id}) {
  const movement = movementOperation(fixture.token, {id, offsets});
  for ( const waypoint of movement.pending.waypoints ) waypoint.action = action;
  movement.destination.action = action;
  let approved;
  await withFoundryGlobals(fixture, async () => { approved = await fixture.token._preUpdateMovement(movement, {}) !== false; });
  if ( !approved ) return false;
  fixture.token.setSourceOffset(offsets.at(-1));
  assert.equal((await fireMoveTokenHook(fixture, {movement})).committed, true);
  moveTokenToOffset(fixture.token, offsets.at(-1));
  return true;
}

/** A creature whose movement is counted (spent stored) with the given Speeds. */
function modeFixture(speeds) {
  const fixture = createMovementRuntimeFixture();
  Object.assign(fixture.actor.system.resources.movement, {spent: 0});
  fixture.actor.system.speeds = speeds;
  return fixture;
}

test("a creature flies at its fly Speed, and what it flew counts against walking afterwards (2024)", async () => {
  const fixture = modeFixture({walk: 30, fly: 60});
  assert.equal(await moveInMode(fixture, {id: "fly-a", action: "fly", offsets: [{i: 1, j: 0}, {i: 2, j: 0}, {i: 3, j: 0},
    {i: 4, j: 0}, {i: 5, j: 0}, {i: 6, j: 0}, {i: 7, j: 0}]}), true, "35 ft of flight is within a 60 ft fly Speed");
  assert.equal(fixture.actor.system.resources.movement.spent, 35, "the spent count passes walking Speed");
  assert.equal(await moveInMode(fixture, {id: "walk-a", action: "walk", offsets: [{i: 8, j: 0}]}), false,
    "walking Speed 30 minus 35 already moved leaves nothing");
  assert.equal(await moveInMode(fixture, {id: "fly-b", action: "fly", offsets: [{i: 8, j: 0}]}), true, "flight still has 25 ft");
  assert.equal(fixture.actor.system.resources.movement.spent, 40);
});

test("flying needs a fly Speed, and swimming without a swim Speed costs double", async () => {
  const fixture = modeFixture({walk: 30});
  assert.equal(await moveInMode(fixture, {id: "fly", action: "fly", offsets: [{i: 1, j: 0}]}), false);
  assert.equal(fixture.actor.system.resources.movement.spent, 0);
  assert.equal(await moveInMode(fixture, {id: "swim", action: "swim", offsets: [{i: 1, j: 0}, {i: 2, j: 0}]}), true);
  assert.equal(fixture.actor.system.resources.movement.spent, 20, "10 ft of swimming spends 20 ft");
  assert.equal(await moveInMode(fixture, {id: "swim-far", action: "swim", offsets: [{i: 3, j: 0}, {i: 4, j: 0}]}), false,
    "another 10 ft would spend 20 of the 10 left");
});

test("movement.free: the first feet of one move spend no Speed, beside what is left of it; none with Speed 0", async () => {
  const fixture = modeFixture({walk: 30});
  fixture.actor.system.resources.movement.spent = 25;
  let free = 10;
  fixture.actor.getStatistic = domain => ({applied: (domain === "movement.free") ? [{domains: new Set([domain]), value: free}, {domains: new Set(["all"]), value: 5}] : [],
    totalModifier: 0});
  assert.equal(await moveInMode(fixture, {id: "far", action: "walk", offsets: [{i: 1, j: 0}, {i: 2, j: 0}, {i: 3, j: 0}, {i: 4, j: 0}]}), false,
    "20 ft is more than 10 free and 5 left");
  assert.equal(await moveInMode(fixture, {id: "free", action: "walk", offsets: [{i: 1, j: 0}, {i: 2, j: 0}]}), true);
  assert.equal(fixture.actor.system.resources.movement.spent, 25, "10 ft free");
  assert.equal(await moveInMode(fixture, {id: "part", action: "walk", offsets: [{i: 3, j: 0}, {i: 4, j: 0}, {i: 5, j: 0}]}), true);
  assert.equal(fixture.actor.system.resources.movement.spent, 30, "15 ft, 5 of them paid");
  free = 0;
  assert.equal(await moveInMode(fixture, {id: "none", action: "walk", offsets: [{i: 6, j: 0}]}), false, "a bonus on everything is no free feet");
  free = 10;
  fixture.actor.system.speeds = {walk: 0};
  assert.equal(await moveInMode(fixture, {id: "held", action: "walk", offsets: [{i: 6, j: 0}]}), false, "it can't move at all");
});

test("a free move paid step by step is charged as one: its free feet first", async () => {
  const {movementPaymentFromEvaluation} = await import("../module/adapters/foundry-v14-movement-adapter.mjs");
  const pay = (amount, paid) => movementPaymentFromEvaluation({cost: {amount, consumesBudget: true}, grid: {distance: 5},
    trace: {measurementMode: "fields"}, budget: {metadata: {costMultiplier: 1, freeFeet: 10}}}, {paid}).actorResourceAmount;
  assert.deepEqual([pay(1, 0), pay(2, 1), pay(1, 3), pay(4, 0)], [0, 5, 5, 10]);
});

test("socket claims cannot pay an unverified route or suppress later local GM observation", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = movementOperation(fixture.token);
  assert.notEqual(await approveMove(fixture, movement), false);
  fixture.token.setSourceOffset({i: 1, j: 0});
  const {completion} = buildFoundryMovementCompletion({
    tokenDocument: fixture.token, movement, user: PLAYER, game: fixture.playerGame
  });
  await fixture.playerAuthority.commitMovementCompletion(completion);
  assert.equal(fixture.actor.system.resources.movement.value, 30);
  assert.equal(fixture.playerAuthority.errors.at(-1).result.code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_PROGRESS_UNVERIFIED);
  assert.deepEqual(fixture.semanticEvents, {player: [], gm: []});
  assert.equal((await fireMoveTokenHook(fixture, {movement})).committed, true);
  assert.equal((await fireMoveTokenHook(fixture, {movement})).duplicate, true);
  assert.equal(fixture.semanticEvents.gm.length, 3);
  assert.equal(fixture.persistence.operations.length, 1);
});

test("verified movement facts survive payment failure without repeating on successful retry", async () => {
  const fixture = createMovementRuntimeFixture({persistenceOptions: failsOnce()});
  const movement = movementOperation(fixture.token);
  assert.notEqual(await approveMove(fixture, movement), false);
  fixture.token.setSourceOffset({i: 1, j: 0});
  assert.equal((await fireMoveTokenHook(fixture, {movement})).code, FOUNDRY_MOVEMENT_CODES.MOVEMENT_COMMIT_FAILED);
  assert.equal(fixture.semanticEvents.gm.length, 3);
  assert.equal(fixture.actor.system.resources.movement.value, 30);
  assert.equal((await fireMoveTokenHook(fixture, {movement})).committed, true);
  assert.equal(fixture.semanticEvents.gm.length, 3);
  assert.equal(fixture.actor.system.resources.movement.value, 25);
});

test("consumer mutation and synchronous failure cannot corrupt stored facts or repeat movement payment", async () => {
  const fixture = createMovementRuntimeFixture({onAutomationEvent(event) {
    event.data.movementId = "listener-mutated";
    throw new Error("consumer failed");
  }});
  const movement = movementOperation(fixture.token);
  assert.notEqual(await approveMove(fixture, movement), false);
  fixture.token.setSourceOffset({i: 1, j: 0});
  assert.equal((await fireMoveTokenHook(fixture, {movement})).committed, true);
  assert.equal((await fireMoveTokenHook(fixture, {movement})).duplicate, true);
  const record = [...fixture.gmAuthority.approvedMovements.values()][0];
  assert.equal(record.semanticEvents.length, 3);
  assert.equal(record.semanticEvents.every(event => event.data.movementId === movement.id), true);
  assert.equal(record.eventDeliveryErrors.length, 3);
  assert.equal(record.eventDeliveryErrors.every(error => error.code === FOUNDRY_MOVEMENT_CODES.MOVEMENT_EVENT_DELIVERY_FAILED), true);
  assert.equal(fixture.persistence.operations.length, 1);
});

for ( const kind of ["forced", "teleport"] ) {
  test(`${kind} production semantics retain costs and topology without ordinary payment`, async () => {
    const fixture = createMovementRuntimeFixture();
    const movement = movementOperation(fixture.token, {kind, offsets: [{i: 6, j: 0}]});
    assert.notEqual(await approveMove(fixture, movement, fixture.gmGame), false);
    fixture.token.setSourceOffset({i: 6, j: 0});
    assert.equal((await fireMoveTokenHook(fixture, {movement, user: GM})).spent, false);
    const events = fixture.semanticEvents.gm;
    const transitions = events.filter(event => event.type === "movement.transition");
    assert.equal(transitions.length, kind === "teleport" ? 1 : 6);
    assert.equal(events.every(event => event.data.movementKind === kind && event.data.consumesBudget === false), true);
    assert.equal(transitions.every(event => event.data.discontinuous === (kind === "teleport")), true);
    assert.equal(events.at(-1).data.actualTotalCost, kind === "teleport" ? 0 : 30);
    assert.equal(events.at(-1).data.budgetCost, 0);
    if ( kind === "teleport" ) {
      assert.deepEqual(transitions[0].data.leftFields, [{x: 0, y: 0}]);
      assert.deepEqual(transitions[0].data.enteredFields, [{x: 6, y: 0}]);
      assert.equal(fixture.token.completePathCalls, 0);
    }
    assert.equal(fixture.actor.system.resources.movement.value, 30);
    assert.equal(fixture.persistence.operations.length, 0);
  });
}

test("zero-transition production update emits no locomotion facts", async () => {
  const fixture = createMovementRuntimeFixture();
  const movement = movementOperation(fixture.token, {offsets: [{i: 0, j: 0}]});
  assert.notEqual(await approveMove(fixture, movement), false);
  assert.equal((await fireMoveTokenHook(fixture, {movement})).spent, false);
  assert.deepEqual(fixture.semanticEvents, {player: [], gm: []});
});

test("Foundry runtime publishes informational AutomationEvents through the generic hook", async () => {
  const fixture = createMovementRuntimeFixture();
  const game = fixture.gmGame;
  game.socket = {on() {}, emit() {}};
  const previousHooks = globalThis.Hooks;
  const delivered = [];
  globalThis.Hooks = {callAll(name, event) { delivered.push({name, event}); return false; }};
  try {
    const registered = registerFoundryV14MultiplayerResolution({game});
    assert.equal(registered.ok, true);
    const movement = movementOperation(fixture.token, {kind: "forced"});
    assert.notEqual(await approveMove(fixture, movement, game), false);
    fixture.token.setSourceOffset({i: 1, j: 0});
    assert.equal((await fireMoveTokenHook(fixture, {movement, user: GM})).committed, true);
    assert.equal(delivered.length, 3);
    assert.equal(delivered.every(({name, event}) => name === "wildpath.automationEvent" && event.phase === "information"), true);
  } finally {
    if ( previousHooks === undefined ) delete globalThis.Hooks;
    else globalThis.Hooks = previousHooks;
  }
});

test("initiative.rolled runs only for an initiative set where there was none, not a later change", async () => {
  const fixture = createMovementRuntimeFixture();
  const game = fixture.gmGame;
  game.socket = {on() {}, emit() {}};
  const handlers = await runtimeHooks(game);
  // The dispatcher reads a creature's Items for its Triggers once per event it runs.
  let dispatched = 0;
  const actor = {id: "ana", uuid: "Actor.ana", statuses: new Set(), effects: [], get items() { dispatched += 1; return []; }};
  const combatant = {id: "c1", actor, token: null};
  const update = (options) => handlers.updateCombatant.forEach(fn => fn(combatant, {initiative: 14}, options));
  update({});
  update({wildpath: {initiativeRolled: {other: true}}});
  assert.equal(dispatched, 0, "a GM's edit, a re-sort or Portent's replacement refills nothing");
  update({wildpath: {initiativeRolled: {c1: true}}});
  assert.equal(dispatched, 1, "its first initiative is rolled");
});

test("an Incapacitated creature's lasting areas that end so end with it through the runtime's own hook (persistence.endsWhen)", async () => {
  const fixture = createMovementRuntimeFixture();
  const game = fixture.gmGame;
  game.socket = {on() {}, emit() {}};
  game.scenes = [fixture.scene];
  const deleted = [];
  fixture.scene.regions = [{id: "fog", parent: fixture.scene, flags: {wildpath: {area: {sourceActorRef: fixture.actor.uuid,
    persistence: {endsWhen: "sourceIncapacitated"}}}}, async delete() { deleted.push(this.id); }}];
  const {createActiveEffect} = await runtimeHooks(game);
  const becomes = async type => {
    for ( const hook of createActiveEffect ) hook({system: {type}, parent: fixture.actor}, {}, GM.id);
    await new Promise(setImmediate);
  };
  await becomes("prone");
  assert.deepEqual(deleted, []);
  await becomes("stunned");
  assert.deepEqual(deleted, ["fog"]);
});

test("a disconnect releases what this client runs, active GM or not; a connect has it yield to a new active GM", async () => {
  const fixture = createMovementRuntimeFixture();
  const game = fixture.gmGame;
  game.socket = {on() {}, emit() {}};
  const handlers = await runtimeHooks(game);
  const {coordinator} = game.wildpath.multiplayer;
  const calls = [];
  coordinator.releaseRequestsOf = async id => { calls.push(`release ${id}`); };
  coordinator.yieldAuthority = async () => { calls.push("yield"); };
  game.users.activeGM = {id: "another-gm"};
  for ( const connected of [false, true] ) handlers.userConnected.forEach(fn => fn({id: "player-a"}, connected));
  assert.deepEqual(calls, ["release player-a", "yield"]);
});

test("a GM who leaves while another one is there lets go of the Actions and moves they ran; one who leaves alone does not", async () => {
  for ( const next of ["gm-b", null] ) {
    const fixture = createMovementRuntimeFixture();
    const game = fixture.playerGame ?? fixture.gmGame;
    game.socket = {on() {}, emit() {}};
    game.users.activeGM = {id: "gm-a"};
    const handlers = await runtimeHooks(game);
    const {coordinator, movement} = game.wildpath.multiplayer;
    const calls = [];
    coordinator.authorityGone = () => { calls.push("actions"); };
    movement.authorityGone = id => { calls.push(`moves ${id}`); };
    const leaves = id => handlers.userConnected.forEach(fn => fn({id}, false));
    leaves("player-a");
    assert.deepEqual(calls, []);
    game.users.activeGM = next ? {id: next} : null;
    leaves("gm-a");
    assert.deepEqual(calls, next ? ["actions", "moves gm-a"] : []);
  }
});

for ( const handoff of [false, true] ) {
  test(`approval owner cannot author events after its GM authority is ${handoff ? "replaced" : "unavailable"}`, async () => {
    const fixture = createMovementRuntimeFixture();
    const movement = movementOperation(fixture.token);
    assert.notEqual(await approveMove(fixture, movement), false);
    fixture.token.setSourceOffset({i: 1, j: 0});
    fixture.hub.users.set(GM.id, {...GM, active: false});
    const nextGM = handoff ? {...GM, id: "gm-b"} : null;
    fixture.gmGame.users.activeGM = nextGM;
    if ( nextGM ) fixture.hub.users.set(nextGM.id, nextGM);
    const result = await fireMoveTokenHook(fixture, {movement});
    assert.equal(result.ok, false);
    assert.equal(result.code, handoff ? MULTIPLAYER_AUTHORITY_CODES.WRONG_AUTHORITY : MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE, JSON.stringify(result));
    assert.deepEqual(fixture.semanticEvents, {player: [], gm: []});
    assert.equal(fixture.persistence.operations.length, 0);
  });
}

test("a move by a V14 action that teleports (Displace, Blink) is a teleport, not a walk; a push is forced", t => {
  const {token, scene} = footprintTranslationFixture();
  const movement = movementOperation(token, {offsets: [scene.grid.cubeToOffset({q: 6, r: 2})]});
  restoreGlobals(t, "CONFIG");
  globalThis.CONFIG = {Token: {movement: {actions: {displace: {teleport: true}, walk: {teleport: false}}}}};
  const kind = action => buildFoundryMovementIntent({tokenDocument: token, user: PLAYER,
    movement: {...movement, destination: {...movement.destination, action}}}).intent.movementKind;
  assert.equal(kind("displace"), "teleport");
  assert.equal(kind("walk"), "voluntary");
  assert.equal(buildFoundryMovementIntent({tokenDocument: token, movement, user: PLAYER,
    operation: {wildpath: {movementKind: "forced"}}}).intent.movementKind, "forced");
});

test("a creature thrown, or gliding as it falls, lands far off as a forced Blink; a forced walk still needs its path", t => {
  restoreGlobals(t, "CONFIG");
  globalThis.CONFIG = {Token: {movement: {actions: {blink: {teleport: true}, walk: {teleport: false}}}}};
  const lands = action => {
    const {token, scene, playerGame} = createMovementRuntimeFixture();
    token.getCompleteMovementPath = points => points;
    const movement = movementOperation(token, {offsets: [{i: 5, j: 3}]});
    movement.pending.waypoints[0].action = action;
    const {intent} = buildFoundryMovementIntent({tokenDocument: token, movement, user: PLAYER, game: playerGame, operation: {wildpath: {movementKind: "forced"}}});
    const {path} = foundryMovementIntentToMovementPath({intent, tokenDocument: token, scene});
    return [path.movementKind, evaluateMovementPath(path, {gridDistance: 5}).ok];
  };
  assert.deepEqual([lands("blink"), lands("walk")], [["forced", true], ["forced", false]]);
});

/** Foundry's Ctrl+Z on a move: the Token displaced back to `offset` with method "undo". Null when refused. */
async function undoTo(fixture, offset, {id, user=PLAYER, refire=false}={}) {
  const game = user.isGM ? fixture.gmGame : fixture.playerGame;
  const point = {...pointForOffset(fixture.scene, offset), action: "displace", movementId: id, subpathId: id};
  const movement = {...movementOperation(fixture.token, {id, offsets: [offset], kind: "teleport"}), method: "undo", subpathId: id, chain: [],
    passed: {waypoints: [point]}, pending: {waypoints: []}};
  const approved = await withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(movement, {}), {game});
  if ( approved === false ) return null;
  fixture.token.setSourceOffset(offset);
  const results = [await fireMoveTokenHook(fixture, {movement, user})];
  if ( refire ) results.push(await fireMoveTokenHook(fixture, {movement, user}));
  moveTokenToOffset(fixture.token, offset);
  return results;
}

/** A creature in a started combat, on its turn, its movement counted. */
function fightFixture() {
  const fixture = modeFixture({walk: 30});
  const combat = {id: "fight", started: true, round: 1, turn: 0, combatants: [{actor: fixture.actor}], get combatant() { return this.combatants[this.turn]; }};
  fixture.playerGame.combats = fixture.gmGame.combats = [combat];
  return {...fixture, combat, spent: () => fixture.actor.system.resources.movement.spent};
}
const step = (id, from, to) => ({id, action: "walk", offsets: Array.from({length: to - from}, (_, index) => ({i: from + index + 1, j: 0}))});

test("a player's undo of their last move is approved and gives its movement back once, then the move before it", async () => {
  const fixture = fightFixture();
  await moveInMode(fixture, step("one", 0, 2));
  await moveInMode(fixture, step("two", 2, 4));
  assert.equal(fixture.spent(), 20);
  assert.equal(await undoTo(fixture, {i: 0, j: 0}, {id: "skip"}), null, "not where the last move set out from");
  assert.equal(await undoTo(fixture, {i: 3, j: 0}, {id: "half"}), null);
  assert.equal(fixture.spent(), 20);
  assert.equal((await undoTo(fixture, {i: 2, j: 0}, {id: "back", refire: true})).every(result => result.ok), true);
  assert.equal(fixture.spent(), 10, "given back once, seen twice");
  assert.ok(await undoTo(fixture, {i: 0, j: 0}, {id: "back-again"}));
  assert.equal(fixture.spent(), 0);
  assert.equal(await undoTo(fixture, {i: 2, j: 0}, {id: "forward"}), null, "nothing left to undo");
});

test("a player's undo is refused once another user moved the Token or a new turn began; the GM's goes through, unpaid after its turn", async () => {
  const theirs = fightFixture();
  await moveInMode(theirs, step("walk", 0, 2));
  theirs.combat.turn = 1;
  assert.equal(await undoTo(theirs, {i: 0, j: 0}, {id: "late"}), null);
  assert.match(theirs.playerAuthority.errors.at(-1)?.error?.reason ?? "", /no longer be undone/);
  theirs.combat.turn = 0;
  assert.equal(await undoTo(theirs, {i: 0, j: 0}, {id: "gm", user: GM}) !== null, true, "the GM may put it back");
  assert.equal(theirs.spent(), 10, "but only its mover's own undo gives the movement back");
  assert.equal(await undoTo(theirs, {i: 2, j: 0}, {id: "moved"}), null);

  for ( const [turn, left] of [[0, 0], [1, 10]] ) {
    const own = fightFixture();
    const movement = movementOperation(own.token, {id: "gm-walk", offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
    await withFoundryGlobals(own, () => own.token._preUpdateMovement(movement, {}), {game: own.gmGame});
    own.token.setSourceOffset({i: 2, j: 0});
    await fireMoveTokenHook(own, {movement, user: GM});
    moveTokenToOffset(own.token, {i: 2, j: 0});
    assert.equal(own.spent(), 10);
    own.combat.turn = turn;
    assert.ok(await undoTo(own, {i: 0, j: 0}, {id: "gm-undo", user: GM}));
    assert.equal(own.spent(), left);
  }
});

test("a turn passing in another encounter takes no undo and no refund away", async () => {
  for ( const user of [PLAYER, GM] ) {
    const fixture = fightFixture();
    const other = {id: "other", started: true, round: 1, turn: 0, combatants: [{actor: fakeActor("elsewhere")}]};
    fixture.gmGame.combats.push(other);
    const movement = movementOperation(fixture.token, {id: "walk", offsets: [{i: 1, j: 0}, {i: 2, j: 0}]});
    await withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(movement, {}), {game: user.isGM ? fixture.gmGame : fixture.playerGame});
    fixture.token.setSourceOffset({i: 2, j: 0});
    await fireMoveTokenHook(fixture, {movement, user});
    moveTokenToOffset(fixture.token, {i: 2, j: 0});
    assert.equal(fixture.spent(), 10);
    other.turn = 1;
    assert.ok(await undoTo(fixture, {i: 0, j: 0}, {id: "back", user}), user.id);
    assert.equal(fixture.spent(), 0, user.id);
  }
});

test("a player's undo of a move that dragged a Grappled creature is refused, once the drag has run; the GM's is not", async () => {
  for ( const user of [PLAYER, GM] ) {
    let carry;
    const fixture = createMovementRuntimeFixture({onAutomationEvent: event => void carry.onMovementEvent(event),
      tookAlong: (...move) => carry.tookAlong(...move)});
    carry = createFoundryCarry({game: fixture.gmGame});
    fixture.actor.system.resources.movement.spent = 0;
    fixture.playerGame.combats = fixture.gmGame.combats = [{id: "fight", started: true, round: 1, turn: 0, combatants: [{actor: fixture.actor}], get combatant() { return this.combatants[this.turn]; }}];
    const ogre = fakeTokenDocument({id: "ogre", actor: fakeActor("ogre"), scene: fixture.scene, offset: {i: 1, j: 0}});
    ogre.actor.effects = [{statuses: new Set(["grappled"]), flags: {wildpath: {conditionEffect: {sourceRef: fixture.actor.uuid,
      metadata: {endsWhen: [{when: "sourceFar", feet: 5}]}}}}}];
    ogre.getCenterPoint = (point=ogre) => ({x: point.x + 25, y: point.y + 25});
    // As the server does: the position lands only after a round trip.
    ogre.update = async ({x, y}) => { await new Promise(setImmediate); ogre.setOffset({i: x / 50, j: y / 50}); };
    fixture.scene.tokens[Symbol.iterator] = fixture.scene.tokens.values;
    fixture.token.setOffset({i: 2, j: 0});

    await moveInMode(fixture, step("walk", 2, 3)); // spends 10: the step drags it
    assert.ok(await undoTo(fixture, {i: 2, j: 0}, {id: "undo", user}) ? user.isGM : !user.isGM, user.id);
    await carry.settled();
    assert.deepEqual([ogre.x, fixture.actor.system.resources.movement.spent > 0], [100, true], "dragged, and paid for");
  }
});

test("a second Ctrl+Z waits for the first, whose history entry it would otherwise lose", async () => {
  const calls = [];
  const finish = [];
  class Core {
    history = ["one", "two", "three"];
    undoHistory() { calls.push(this.history.pop()); return new Promise((resolve, reject) => finish.push({resolve, reject})); }
  }
  const config = {Canvas: {layers: {tokens: {layerClass: Core}}}};
  registerUndoQueue(config);
  const layer = new config.Canvas.layers.tokens.layerClass();
  const presses = [layer.undoHistory(), layer.undoHistory(), layer.undoHistory()];
  await new Promise(setImmediate);
  assert.deepEqual([calls, layer.history], [["three"], ["one", "two"]]);
  finish[0].reject(new Error("refused"));
  await assert.rejects(presses[0]);
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["three", "two"], "a failed undo holds nothing up");
  finish[1].resolve(["token"]);
  assert.deepEqual(await presses[1], ["token"]);
});

test("outside an encounter a player's undo is approved and changes no movement", async () => {
  const fixture = modeFixture({walk: 30});
  fixture.playerGame.combats = fixture.gmGame.combats = [];
  await moveInMode(fixture, step("explore", 0, 8));
  assert.ok(await undoTo(fixture, {i: 0, j: 0}, {id: "back"}));
  assert.deepEqual([fixture.token.x, fixture.actor.system.resources.movement.spent, fixture.persistence.operations.length], [0, 0, 0]);
});

test("a move held at checkpoints is undone whole with all it paid; not once a reaction or an Action answered it", async () => {
  for ( const answer of [null, "reaction", "action"] ) {
    const fixture = movementReactionFixture({match: answer === "reaction"});
    fixture.actor.system.resources.movement.spent = 0;
    fixture.playerGame.combats = fixture.gmGame.combats = [{id: "fight", started: true, round: 1, turn: 0, combatants: [{actor: fixture.actor}], get combatant() { return this.combatants[this.turn]; }}];
    const root = await openMovementReaction(fixture);
    if ( answer === "reaction" ) await fixture.playerTransport.send(reactionResponse(latestReactionRequest(fixture), "use"));
    const continued = checkpointOperation(fixture.token, {id: "rest", chain: [root.id], offsets: [{i: 2, j: 0}], passedCount: 1});
    await approveCheckpoint(fixture, continued);
    fixture.token.setOffset({i: 2, j: 0});
    fixture.token.movement = {...continued, user: PLAYER, state: "completed"};
    await onFoundryV14MoveToken(fixture.token, continued, {}, PLAYER, {game: fixture.gmGame});
    assert.equal(fixture.actor.system.resources.movement.spent, 10);
    if ( answer === "action" ) fixture.coordinator.records.set("strike", {resolutionId: "strike", intentId: "strike", host: null, state: {status: "completed"}});
    const undone = await undoTo(fixture, {i: 0, j: 0}, {id: "undo"});
    assert.deepEqual([undone !== null, fixture.actor.system.resources.movement.spent], answer ? [false, 10] : [true, 0], String(answer));
  }
});

test("a refused undo stops before Foundry's update; a move's steps join into one undo in its mover's history", async () => {
  const fixture = fightFixture();
  await moveInMode(fixture, step("walk", 0, 2));
  fixture.combat.turn = 1;
  const operation = {movement: {[fixture.token.id]: {method: "undo", waypoints: [{...pointForOffset(fixture.scene, {i: 0, j: 0}), action: "displace"}]}}};
  assert.equal(await prepareFoundryReactionCheckpoints(fixture.token, {}, operation, PLAYER, fixture.playerAuthority, "undo"), false);

  const entry = (id, tokens=[fixture.token.id]) => ({id, data: tokens.map(_id => ({_id})), options: {movement: Object.fromEntries(tokens.map(token => [token, {}]))}});
  const canvas = globalThis.canvas;
  const joined = (history, chain) => {
    globalThis.canvas = {tokens: {history}};
    void onFoundryV14MoveToken(fixture.token, {id: "step", chain}, {}, PLAYER, {game: fixture.playerGame, logger: {warn() {}, error() {}}});
    return history.map(({id}) => id);
  };
  try {
    assert.deepEqual(joined([entry("first"), entry("second")], ["walk"]), ["first"]);
    assert.deepEqual(joined([entry("first"), entry("second")], []), ["first", "second"], "two moves stay two");
    assert.deepEqual(joined([entry("first"), entry("other", ["other"]), entry("second")], ["walk"]), ["first", "other", "second"]);
  } finally {
    globalThis.canvas = canvas;
  }
});

test("outside an encounter a move is not limited by Speed; in a started combat it is", async () => {
  const {movementTracked} = await import("../module/helpers/combat.mjs");
  const fixture = modeFixture({walk: 30});
  fixture.playerGame.combats = fixture.gmGame.combats = [];
  const far = Array.from({length: 8}, (_, index) => ({i: index + 1, j: 0}));
  const explored = await moveInMode(fixture, {id: "explore", action: "walk", offsets: far});
  assert.equal(explored, true, `40 ft outside combat: ${JSON.stringify(fixture.warnings ?? [])}`);
  const back = modeFixture({walk: 30});
  back.playerGame.combats = back.gmGame.combats = [{started: true, combatants: [{actor: back.actor}]}];
  assert.equal(await moveInMode(back, {id: "fight", action: "walk", offsets: far}), false, "40 ft against a 30 ft Speed in combat");
  assert.equal(movementTracked(back.actor, {game: back.playerGame}), true);
  assert.equal(movementTracked(back.actor, {game: {combats: [{started: false, combatants: [{actor: back.actor}]}]}}), false, "a combat not started");
  assert.equal(movementTracked(back.actor, {game: {}}), true, "no world to tell: tracked");
  // A summon with no turn of its own moves in its caster's encounter (Q99 (c)), not freely.
  const eye = {uuid: "Actor.eye", system: {companion: {controllers: ["Actor.caster"]}}};
  const fight = started => ({combats: [{started, combatants: [{actor: {uuid: "Actor.caster"}, tokenId: "caster"}]}]});
  assert.equal(movementTracked(eye, {game: fight(true)}), true, "its controller fighting");
  assert.equal(movementTracked(eye, {game: fight(false)}), false, "its controller's combat not started");
  assert.equal(movementTracked({...eye, system: {companion: {controllers: ["Actor.other"]}}}, {game: fight(true)}), false,
    "controlled by another, not fighting");
});

test("whose turn it is never makes an unlinked Token's Actor that isn't there yet: preparing one asks, without end", async () => {
  const {movementTracked, movementTurn, requiresContext} = await import("../module/helpers/combat.mjs");
  // As a world loads with a combat under way: Foundry's Combatant#actor makes a lazy Token's Actor, which prepares it.
  const lazy = id => ({tokenId: id, actorId: "goblin", token: {isLazyDelta: true, uuid: `Scene.s.Token.${id}`},
    get actor() { throw new Error("made too soon"); }});
  const goblin = id => ({uuid: `Scene.s.Token.${id}.Actor.goblin`, isToken: true, token: {id}, system: {}, effects: [], items: []});
  const combat = {id: "c", started: true, round: 1, turn: 0, combatants: [lazy("a"), lazy("b")]};
  combat.combatant = combat.combatants[0];
  const game = {combat, combats: [combat]};
  assert.deepEqual(["a", "b", "elsewhere"].map(id => movementTracked(goblin(id), {game})), [true, true, false]);
  assert.deepEqual(["a", "b"].map(id => movementTurn(goblin(id), {game})), [true, false]);
  assert.deepEqual(["a", "b"].map(id => requiresContext(goblin(id), {game}).ownTurn), [true, false]);
  const pet = {...goblin("pet"), system: {companion: {controllers: [goblin("a").uuid]}}};
  assert.deepEqual([movementTracked(pet, {game}), movementTurn(pet, {game})], [true, true], "its controller's turn");
});

/** A Token on a gridless Scene, its creature in a started combat when `fighting`. */
function gridlessFixture({fighting=false}={}) {
  // Measured as Foundry's GridlessGrid does: straight, height included.
  const grid = Object.assign(new FakeSquareGrid(), {type: FOUNDRY_GRID_TYPES.GRIDLESS, isSquare: false, isGridless: true,
    measurePath: ([a, b]) => ({distance: Math.hypot(...[a.x - b.x, a.y - b.y].map(pixels => pixels / 50 * 5), a.elevation - b.elevation)})});
  const fixture = createMovementRuntimeFixture({grid, actor: fightFixture().actor});
  fixture.playerGame.combats = fixture.gmGame.combats = fighting
    ? [{id: "fight", started: true, round: 1, turn: 0, combatants: [{actor: fixture.actor}], get combatant() { return this.combatants[this.turn]; }}] : [];
  const drag = async (movement, user=PLAYER) => {
    const game = user.isGM ? fixture.gmGame : fixture.playerGame;
    if ( await withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(movement, {}), {game}) === false ) return null;
    const {x, y} = movement.passed.waypoints.at(-1) ?? movement.destination;
    fixture.token.setSourceOffset({i: x / 50, j: y / 50});
    const result = await fireMoveTokenHook(fixture, {movement, user});
    moveTokenToOffset(fixture.token, {i: x / 50, j: y / 50});
    return result;
  };
  return {...fixture, drag, spent: () => fixture.actor.system.resources.movement.spent};
}

test("in combat a player moves a creature on its own turn, or the feet an effect gives it on another's; a GM moves it at any time", async () => {
  for ( const gridless of [false, true] ) {
    const fixture = gridless ? gridlessFixture({fighting: true}) : fightFixture();
    const combat = fixture.gmGame.combats[0];
    combat.combatants.push({actor: fakeActor("other")});
    combat.turn = 1;
    const go = async (id, to, user=PLAYER) => {
      const movement = movementOperation(fixture.token, {id, offsets: [{i: to, j: 0}]});
      const game = user.isGM ? fixture.gmGame : fixture.playerGame;
      if ( await withFoundryGlobals(fixture, () => fixture.token._preUpdateMovement(movement, {}), {game}) === false ) return false;
      fixture.token.setSourceOffset({i: to, j: 0});
      const result = await fireMoveTokenHook(fixture, {movement, user});
      moveTokenToOffset(fixture.token, {i: to, j: 0});
      return result.ok;
    };
    const spent = () => fixture.actor.system.resources.movement.spent;
    assert.equal(await go("late", 1), false);
    assert.equal(movementMessage(fixture.playerAuthority.errors.at(-1).error, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.MovementTurn");
    assert.deepEqual([await go("gm", 1, GM), spent()], [true, 5], "the GM's drag pays as ever");
    fixture.actor.getStatistic = domain => ({applied: (domain === "movement.free") ? [{domains: ["movement.free"], value: 10}] : []});
    assert.equal(await go("far", 4), false, "15 feet of 10 given");
    assert.deepEqual([await go("given", 3), spent()], [true, 5], "given feet spend no Speed");
    delete fixture.actor.getStatistic;
    combat.turn = 0;
    assert.deepEqual([await go("own", 4), spent()], [true, 10]);
  }
});

test("on a gridless Scene a Token moves outside combat, or as the GM places it in one, and pays nothing", async () => {
  for ( const [label, options, user, kind] of [["a player exploring", {}, PLAYER], ["the GM in combat", {fighting: true}, GM, "teleport"]] ) {
    const fixture = gridlessFixture(options);
    const result = await fixture.drag(movementOperation(fixture.token, {offsets: [{i: 1, j: 1}, {i: 3, j: 2}], kind}), user);
    assert.equal(result?.ok, true, `${label}: ${result?.reason ?? fixture.warnings.at(-1)}`);
    assert.equal(result.spent, false, label);
    assert.deepEqual(fixture.warnings, [], label);
    assert.deepEqual(fixture.gmAuthority.errors, [], label);
    assert.equal(fixture.actor.system.resources.movement.value, 30, label);
  }
});

test("on a gridless Scene a route with waypoints goes on after each, and a Token may be resized", async () => {
  const fixture = gridlessFixture();
  const first = checkpointOperation(fixture.token, {offsets: [{i: 1, j: 0}, {i: 3, j: 2}], passedCount: 1});
  assert.equal((await fixture.drag(first))?.ok, true, fixture.warnings.at(-1));
  const second = checkpointOperation(fixture.token, {id: "checkpoint-next", offsets: [{i: 3, j: 2}], passedCount: 1, chain: [first.id]});
  assert.equal((await fixture.drag(second))?.ok, true, fixture.warnings.at(-1));

  const resized = gridlessFixture({fighting: true});
  const operation = resizeOperation(resized.token);
  assert.notEqual(await withFoundryGlobals(resized, () => resized.token._preUpdateMovement(operation, {}), {game: resized.gmGame}), false, resized.warnings.at(-1));
});

test("on a gridless Scene a move in combat costs the whole feet Foundry measures, and no more than the creature has left", async () => {
  const fixture = gridlessFixture({fighting: true});
  const first = movementOperation(fixture.token, {id: "first", offsets: [{i: 1, j: 1}, {i: 3, j: 2}]});
  assert.equal((await fixture.drag(first))?.spent, true, fixture.warnings.at(-1));
  assert.equal(fixture.spent(), 18, "7.07 and 11.18 feet");
  await fireMoveTokenHook(fixture, {movement: first});
  assert.equal(fixture.spent(), 18, "seen twice, paid once");
  assert.equal(await fixture.drag(movementOperation(fixture.token, {id: "far", offsets: [{i: 6, j: 2}]})), null, "15 feet with 12 left");
  assert.equal(movementMessage(fixture.playerAuthority.errors.at(-1).error, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.NoMovement");
  assert.equal((await fixture.drag(movementOperation(fixture.token, {id: "crawl", offsets: [{i: 4, j: 2}], mode: "crawl"}), GM))?.ok, true, fixture.warnings.at(-1));
  assert.equal(fixture.spent(), 28, "the GM's drag pays too, a crawl twice");

  const stale = movementOperation(fixture.token, {id: "stale", offsets: [{i: 4, j: 2}]});
  assert.equal(await fixture.drag({...stale, origin: {x: 0, y: 0}}), null, "from where it does not stand");
});

test("on a gridless Scene each step of a route pays its own way, Difficult Terrain twice, and a player's undo gives it back", async () => {
  const fixture = gridlessFixture({fighting: true});
  // Mud from x 100 to 150: the Token's middle walks 5 of the second step's 10 feet through it.
  fixture.scene.regions = [{behaviors: [{type: "modifyMovementCost", system: {difficulties: {walk: 2}}}], testPoint: ({x}) => (x >= 100) && (x < 150)}];
  const route = checkpointOperation(fixture.token, {offsets: [{i: 1, j: 0}, {i: 3, j: 0}], passedCount: 1});
  assert.equal((await fixture.drag(route))?.ok, true, fixture.warnings.at(-1));
  assert.equal(fixture.spent(), 5);
  const next = checkpointOperation(fixture.token, {id: "next", offsets: [{i: 3, j: 0}], passedCount: 1, chain: [route.id]});
  assert.equal((await fixture.drag(next))?.ok, true, fixture.warnings.at(-1));
  assert.equal(fixture.spent(), 20);
  // Each step keeps its own undo in the mover's history, as each is given back by itself.
  const canvas = globalThis.canvas;
  const entry = () => ({data: [{_id: fixture.token.id}], options: {movement: {[fixture.token.id]: {}}}});
  const history = [entry(), entry()];
  try {
    globalThis.canvas = {tokens: {history}};
    await onFoundryV14MoveToken(fixture.token, next, {}, PLAYER, {game: fixture.playerGame, logger: {warn() {}, error() {}}});
  } finally {
    globalThis.canvas = canvas;
  }
  assert.equal(history.length, 2);
  assert.ok(await undoTo(fixture, {i: 1, j: 0}, {id: "back"}), fixture.warnings.at(-1));
  assert.equal(fixture.spent(), 5);
  assert.ok(await undoTo(fixture, {i: 0, j: 0}, {id: "back-again"}), fixture.warnings.at(-1));
  assert.equal(fixture.spent(), 0);
});

test("on a gridless Scene a change of height costs its feet, alone and over ground", async () => {
  const fixture = gridlessFixture({fighting: true});
  const lifted = (id, i, elevation) => {
    const movement = movementOperation(fixture.token, {id, offsets: [{i, j: 0}]});
    for ( const point of [movement.destination, ...movement.passed.waypoints] ) point.elevation = elevation;
    return movement;
  };
  assert.equal((await fixture.drag(lifted("rise", 0, 15), GM))?.ok, true, fixture.warnings.at(-1));
  assert.equal(fixture.spent(), 15);
  assert.equal(await fixture.drag(lifted("leap", 1, 40), GM), null, "25 feet up with 15 left");
});

test("on a gridless Scene a player moves only their own Token", async () => {

  const theirs = gridlessFixture();
  theirs.actor.testUserPermission = user => user?.isGM === true;
  assert.equal(await theirs.drag(movementOperation(theirs.token, {offsets: [{i: 3, j: 2}]})), null, "the owner's alone, as on a grid");
});

test("a player's own move can't end outside the Scene; the GM's and a push can", async () => {
  const fixture = createMovementRuntimeFixture();
  fixture.scene.dimensions = {...fixture.scene.dimensions, sceneRect: {contains: x => x < 150}};
  fixture.token.getCenterPoint = ({x, y}) => ({x: x + 50, y: y + 50});
  const authorize = async (movement, user) => authorizeFoundryMovementIntent({game: fixture.gmGame,
    intent: buildFoundryMovementIntent({tokenDocument: fixture.token, movement, user, game: fixture.gmGame}).intent});
  const out = await authorize(checkpointOperation(fixture.token), PLAYER);
  assert.deepEqual([out.approved, out.reason], [false, "The move ends outside the Scene."]);
  assert.equal(movementMessage(out, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.OffScene");
  // Asked of the whole route before Foundry splits it, so the Token does not walk to the edge first.
  const {intent} = buildFoundryMovementIntent({tokenDocument: fixture.token, movement: checkpointOperation(fixture.token), user: PLAYER, game: fixture.gmGame});
  const prepared = await fixture.playerAuthority.requestMovementApproval({...intent, metadata: {reactionPreparation: true}});
  assert.deepEqual([prepared.approved, prepared.reason], [false, "The move ends outside the Scene."]);
  assert.equal((await authorize(checkpointOperation(fixture.token), GM)).approved, true);
  assert.equal((await authorize(checkpointOperation(fixture.token, {kind: "forced"}), GM)).approved, true);
  fixture.scene.dimensions.sceneRect.contains = () => true;
  assert.equal((await authorize(checkpointOperation(fixture.token), PLAYER)).approved, true);
});
