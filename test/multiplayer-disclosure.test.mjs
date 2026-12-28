// Disclosure/confidentiality contract for the multiplayer transport. AUTHORITY (who decides),
// ROUTING (who processes) and DISCLOSURE (who may read) are tested as separate concerns here.
import {test} from "node:test";
import assert from "node:assert/strict";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  MULTIPLAYER_MESSAGE_TYPES,
  createResolutionSocketEnvelope,
  isPlainSerializableData,
  projectResolutionResultForCard,
  projectResolutionResultForDisclosure,
  projectRollRequestForChooser,
  pushBounded,
  sanitizeActionIntentPayload,
  sanitizePendingRequestForTransport,
  sanitizeResolutionErrorDataForTransport,
  validateResolutionSocketEnvelope
} from "../module/helpers/multiplayer-authority.mjs";
import {
  DEFAULT_DISCLOSURE_BY_MESSAGE_TYPE,
  DISCLOSURE_CLASSIFICATIONS as D,
  DISCLOSURE_CODES as C,
  DISCLOSURE_TRANSPORTS,
  assertBroadcastSafe,
  classifyEnvelopeDisclosure,
  selectDisclosureTransport
} from "../module/helpers/multiplayer-disclosure.mjs";
import {RESOLUTION_REQUEST_TYPES, RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {createPromptViewModel} from "../module/helpers/prompt-view-models.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {createTestResolutionTransportHub} from "./fixtures/test-resolution-transport.mjs";
import {createDisclosureRoutedTransport} from "../module/adapters/disclosure-routed-transport.mjs";
import {createFoundryV14ResolutionSocketAdapter} from "../module/adapters/foundry-v14-resolution-socket-adapter.mjs";
import {createFoundryV14UserQueryTransport} from "../module/adapters/foundry-v14-user-query-transport.mjs";
import {createMultiplayerActionCoordinator} from "../module/resolvers/multiplayer-action-coordinator.mjs";
import {createTestRollProvider, executeRollRequest} from "../module/resolvers/roll-provider-resolver.mjs";

const M = MULTIPLAYER_MESSAGE_TYPES;

/* -------------------------------------------- */
/*  Fixtures                                     */
/* -------------------------------------------- */

function actorSystem() {
  return {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1},
    movement: {value: 30, max: 30}}, pools: []};
}

function actorDocument(id, system) {
  return {id, uuid: `Actor.${id}`, name: id, type: "character", system, effects: []};
}

function attackFixture() {
  const definition = {
    schemaVersion: 1, id: "action:disclosure-attack", label: "Disclosure Attack",
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    targeting: {type: "single", required: true, count: 1},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "weapon", expression: {type: "constant", value: 9}, damageType: "slashing", provenance: "weapon-base"}]
  };
  const actor = actorDocument("actor-source", actorSystem());
  const targetActor = actorDocument("actor-enemy", {resources: {health: {value: 20, max: 20}}, pools: []});
  const target = {id: "enemy", actorId: "actor-enemy", actorRef: "Actor.actor-enemy", disposition: "enemy",
    defenses: {ac: {value: 12}}};
  return {
    actor,
    action: {id: definition.id, uuid: `Item.${definition.id}`, type: "action", name: definition.label, system: {definition}},
    targetActor,
    target,
    targetActors: {"actor:actor-enemy": targetActor, "Actor.actor-enemy": targetActor},
    persistencePort: createTestDocumentPersistenceAdapter()
  };
}

function users() {
  return [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false},
    {id: "player-b", active: true, isGM: false}
  ];
}

function fixtureResolver(fixture) {
  return () => ({
    ok: true,
    options: {
      actor: fixture.actor, action: fixture.action,
      source: {actorId: fixture.actor.id, actorRef: fixture.actor.uuid},
      targets: [fixture.target], targetActors: fixture.targetActors,
      attack: {defense: {value: 12}}, durability: true,
      persistencePort: fixture.persistencePort
    },
    services: {targetActors: fixture.targetActors},
    requestContext: {sourceControllerUserIds: ["player-a"], targetControllerUserIds: ["player-a"]}
  });
}

function setupClients({playerRollProviders=[]}={}) {
  const fixture = attackFixture();
  const hub = createTestResolutionTransportHub({users: users()});
  const transports = {
    gm: hub.createEndpoint({userId: "gm-a"}),
    playerA: hub.createEndpoint({userId: "player-a"}),
    playerB: hub.createEndpoint({userId: "player-b"})
  };
  const shared = {users: () => hub.userDirectory(), activeGMUserId: "gm-a"};
  const gm = createMultiplayerActionCoordinator({...shared, userId: "gm-a", transport: transports.gm,
    actionIntentResolver: fixtureResolver(fixture)});
  const playerA = createMultiplayerActionCoordinator({...shared, userId: "player-a", transport: transports.playerA,
    rollProviders: playerRollProviders});
  const playerB = createMultiplayerActionCoordinator({...shared, userId: "player-b", transport: transports.playerB});
  gm.register(); playerB.register();
  // Player A has not answered yet: a request without a roll provider stays open (one their client fails is handed to the GM).
  transports.playerA.register(envelope => (playerRollProviders.length || (envelope.messageType !== M.PENDING_REQUEST))
    ? playerA.handleEnvelope(envelope) : {ok: true});
  return {fixture, hub, transports, gm, playerA, playerB};
}

const INTENT = {intentId: "intent:disclosure", resolutionId: "resolution:disclosure"};

async function declare(clients) {
  return clients.playerA.declareActionIntent({...INTENT, actorRef: clients.fixture.actor.uuid,
    actionRef: clients.fixture.action.uuid, targetRefs: [clients.fixture.target.actorRef]});
}

/** A completed attack: player-a initiates, gm resolves, player-a rolls remotely, gm commits. */
async function completedAttack() {
  const clients = setupClients({playerRollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]});
  const declared = await declare(clients);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(clients.gm.getRecord(INTENT.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  return {...clients, declared};
}

/** An attack paused on the attack roll: player-a has no roll provider, so the request stays pending. */
async function pendingAttack() {
  const clients = setupClients();
  const declared = await declare(clients);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const pending = clients.hub.targetedMessages.find(m => m.envelope.messageType === M.PENDING_REQUEST);
  assert.ok(pending, "the attack roll request must have been routed on the targeted transport");
  const request = pending.envelope.payload.request;
  const provided = await executeRollRequest({request: request.payload.rollRequest,
    providers: [createTestRollProvider({result: {natural: 18, total: 22}})]});
  assert.equal(provided.ok, true);
  const response = (senderUserId, overrides={}) => createResolutionSocketEnvelope({
    messageType: M.REQUEST_RESPONSE, senderUserId, recipientUserId: "gm-a",
    resolutionId: request.resolutionId, requestId: request.id,
    payload: {response: {resolutionId: request.resolutionId, requestId: request.id, type: RESOLUTION_REQUEST_TYPES.ROLL,
      value: provided.result}},
    ...overrides
  });
  return {...clients, declared, request, response};
}

function envelope(overrides={}) {
  return createResolutionSocketEnvelope({
    messageType: M.PENDING_REQUEST, senderUserId: "gm-a", recipientUserId: "player-a",
    resolutionId: "resolution:disclosure", requestId: "request:1",
    payload: {request: {id: "request:1", type: "roll", payload: {rollRequest: {id: "request:1", secretDC: 17}}}},
    ...overrides
  });
}

function fakeSocket() {
  const listeners = new Map();
  const emitted = [];
  return {
    emitted,
    on(name, fn) { listeners.set(name, fn); },
    emit(name, ...args) { emitted.push({name, args}); },
    async receive(name, ...args) { await listeners.get(name)?.(...args); }
  };
}

function fakeGame({id="gm-a", isGM=true}={}) {
  return {socket: fakeSocket(), user: {id, isGM, active: true}, userId: id, users: []};
}

function recorder() {
  const warnings = [];
  return {warnings, logger: {warn: (...args) => warnings.push(args)}};
}

/* -------------------------------------------- */
/*  1-4: broadcast adapter fails closed          */
/* -------------------------------------------- */

test("1. a BROADCAST_SAFE envelope may use system.wildpath (real adapter and test bus)", async () => {
  const game = fakeGame();
  const adapter = createFoundryV14ResolutionSocketAdapter({game});
  const intent = envelope({messageType: M.ACTION_INTENT, senderUserId: "player-a", recipientUserId: "gm-a",
    requestId: null, payload: {actorRef: "Actor.actor-source"}});
  assert.equal(intent.disclosure, D.BROADCAST_SAFE, "ACTION_INTENT is classified BROADCAST_SAFE by policy");
  const sent = await adapter.send(intent);
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(game.socket.emitted.length, 1);
  assert.equal(game.socket.emitted[0].name, "system.wildpath");
  assert.equal(game.socket.emitted[0].args[0].disclosure, D.BROADCAST_SAFE);

  const hub = createTestResolutionTransportHub({users: users()});
  const gm = hub.createEndpoint({userId: "gm-a"});
  const player = hub.createEndpoint({userId: "player-a"});
  const seen = [];
  gm.register(e => { seen.push(e); return {ok: true}; });
  player.register(() => ({ok: true}));
  const routed = await player.send(intent);
  assert.equal(routed.ok, true);
  assert.equal(routed.transport, DISCLOSURE_TRANSPORTS.BROADCAST);
  assert.equal(hub.broadcastMessages.length, 1);
  assert.equal(seen.length, 1);
});

test("2. a PARTICIPANT_PRIVATE envelope is refused by the broadcast adapter with a structured code", async () => {
  const game = fakeGame();
  const adapter = createFoundryV14ResolutionSocketAdapter({game});
  const sent = await adapter.send(envelope());
  assert.equal(sent.ok, false);
  assert.equal(sent.code, C.PRIVATE_PAYLOAD_REQUIRES_TARGETED_TRANSPORT);
  assert.equal(sent.classification, D.PARTICIPANT_PRIVATE);
  assert.equal(game.socket.emitted.length, 0, "nothing may reach socket.emit");
});

test("3. a GM_PRIVATE envelope is refused by the broadcast adapter", async () => {
  const game = fakeGame();
  const adapter = createFoundryV14ResolutionSocketAdapter({game});
  const sent = await adapter.send(envelope({disclosure: D.GM_PRIVATE, recipientUserId: "gm-a", senderUserId: "player-a"}));
  assert.equal(sent.ok, false);
  assert.equal(sent.code, C.PRIVATE_PAYLOAD_REQUIRES_TARGETED_TRANSPORT);
  assert.equal(sent.classification, D.GM_PRIVATE);
  assert.equal(game.socket.emitted.length, 0);
  const hub = createTestResolutionTransportHub({users: users()});
  const gm = hub.createEndpoint({userId: "gm-a"});
  const bus = await gm.broadcast.send(envelope({disclosure: D.GM_PRIVATE}));
  assert.equal(bus.code, C.PRIVATE_PAYLOAD_REQUIRES_TARGETED_TRANSPORT);
  assert.equal(hub.broadcastMessages.length, 0);
});

test("4. an unclassified envelope fails closed everywhere; RESOLUTION_RESULT has no implicit classification", async () => {
  const unclassified = envelope({messageType: M.RESOLUTION_RESULT, requestId: null, recipientPolicy: "all",
    recipientUserId: null, payload: {result: {status: "completed"}}});
  assert.equal(unclassified.disclosure, null);
  assert.equal(classifyEnvelopeDisclosure(unclassified).code, C.UNCLASSIFIED_DISCLOSURE);

  const game = fakeGame();
  const adapter = createFoundryV14ResolutionSocketAdapter({game});
  assert.equal((await adapter.send(unclassified)).code, C.UNCLASSIFIED_DISCLOSURE);
  assert.equal(game.socket.emitted.length, 0);

  const hub = createTestResolutionTransportHub({users: users()});
  const gm = hub.createEndpoint({userId: "gm-a"});
  hub.createEndpoint({userId: "player-a"});
  const routed = await gm.send(unclassified);
  assert.equal(routed.ok, false);
  assert.equal(routed.code, C.UNCLASSIFIED_DISCLOSURE);
  assert.equal(hub.refusals.at(-1)?.code, C.UNCLASSIFIED_DISCLOSURE);
  assert.equal(hub.messages.length, 0);
  assert.equal((await gm.targeted.send(unclassified)).code, C.UNCLASSIFIED_DISCLOSURE);

  // Unknown classifications are invalid envelopes, not silently unclassified.
  const unknown = validateResolutionSocketEnvelope({...envelope(), disclosure: "SECRET"});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, MULTIPLAYER_AUTHORITY_CODES.INVALID_ENVELOPE);
  assert.throws(() => envelope({disclosure: "public"}), /Unknown disclosure classification/);

  // Every current message type except RESOLUTION_RESULT has an audited default.
  for ( const type of Object.values(M) ) {
    if ( type === M.RESOLUTION_RESULT ) assert.equal(DEFAULT_DISCLOSURE_BY_MESSAGE_TYPE[type], undefined);
    else assert.ok(DEFAULT_DISCLOSURE_BY_MESSAGE_TYPE[type], `${type} needs an audited default classification`);
  }
  assert.deepEqual(DEFAULT_DISCLOSURE_BY_MESSAGE_TYPE, {
    ACTION_INTENT: D.BROADCAST_SAFE, MOVEMENT_INTENT: D.BROADCAST_SAFE, MOVEMENT_COMMIT: D.BROADCAST_SAFE,
    PENDING_REQUEST: D.PARTICIPANT_PRIVATE, REQUEST_RESPONSE: D.PARTICIPANT_PRIVATE,
    RESOLUTION_ERROR: D.PARTICIPANT_PRIVATE, MOVEMENT_APPROVAL: D.PARTICIPANT_PRIVATE, MOVEMENT_RESULT: D.PARTICIPANT_PRIVATE,
    MOVEMENT_CONTINUATION: D.PARTICIPANT_PRIVATE, CLIENT_READY: D.BROADCAST_SAFE
  });
});

/* -------------------------------------------- */
/*  5-9: targeted delivery and unchanged authority */
/* -------------------------------------------- */

test("5. a targeted private request reaches only the intended logical user", async () => {
  const hub = createTestResolutionTransportHub({users: users()});
  const seen = {};
  const endpoints = Object.fromEntries(["gm-a", "player-a", "player-b"].map(id => {
    const endpoint = hub.createEndpoint({userId: id});
    endpoint.register(e => { (seen[id] ??= []).push(e); return {ok: true}; });
    return [id, endpoint];
  }));
  const sent = await endpoints["gm-a"].send(envelope());
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.transport, DISCLOSURE_TRANSPORTS.TARGETED);
  assert.equal(seen["player-a"].length, 1);
  assert.equal(seen["player-a"][0].payload.request.payload.rollRequest.secretDC, 17);
  assert.equal(seen["player-b"], undefined);
  assert.equal(seen["gm-a"], undefined);
  assert.equal(endpoints["player-b"].received.length, 0);
  assert.equal(hub.broadcastMessages.length, 0);
  assert.deepEqual(hub.targetedMessages.map(m => [m.senderUserId, m.recipientUserId]), [["gm-a", "player-a"]]);
  assert.equal(hub.messages.length, 1);
});

test("6. a wrong user cannot answer a targeted request, and cannot forge the chooser's identity", async () => {
  const f = await pendingAttack();
  const pendingStatus = f.gm.getRecord(INTENT.resolutionId).state.status;
  assert.notEqual(pendingStatus, RESOLUTION_STATE_STATUS.COMPLETED);
  const hp = () => f.fixture.targetActor.system.resources.health.value;

  const wrongUser = await f.transports.playerB.send(f.response("player-b"));
  assert.equal(wrongUser.ok, true, "transport delivered the answer; the authority rejects it");
  assert.equal(f.gm.errors.some(e => e.error?.code === MULTIPLAYER_AUTHORITY_CODES.WRONG_USER), true);
  assert.equal(f.playerB.errors.some(e => e.error?.code === MULTIPLAYER_AUTHORITY_CODES.WRONG_USER), true,
    "the rejection is delivered to the wrong user on the targeted transport");
  assert.equal(f.gm.getRecord(INTENT.resolutionId).state.status, pendingStatus);
  assert.equal(hp(), 20);

  const forged = await f.transports.playerB.send(f.response("player-a"));
  assert.equal(forged.ok, false);
  assert.equal(forged.code, C.DISCLOSURE_SENDER_MISMATCH, "the attested sender identity wins over the claimed one");
  assert.equal(f.gm.getRecord(INTENT.resolutionId).state.status, pendingStatus);

  const genuine = await f.transports.playerA.send(f.response("player-a"));
  assert.equal(genuine.ok, true);
  assert.equal(f.gm.getRecord(INTENT.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(hp(), 11);
});

test("7. a stale (replayed) request response remains rejected after completion", async () => {
  const f = await pendingAttack();
  await f.transports.playerA.send(f.response("player-a"));
  assert.equal(f.gm.getRecord(INTENT.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  const operations = f.fixture.persistencePort.operations.length;
  const replay = await f.transports.playerA.send(f.response("player-a", {messageId: "message:replay"}));
  assert.equal(replay.ok, true);
  assert.equal(replay.receipt?.duplicate, true, JSON.stringify(replay.receipt));
  assert.equal(replay.receipt?.code, MULTIPLAYER_AUTHORITY_CODES.DUPLICATE_REQUEST_RESPONSE);
  assert.equal(f.fixture.persistencePort.operations.length, operations, "no second commit");
  assert.equal(f.fixture.targetActor.system.resources.health.value, 11);
});

test("8. a response with the wrong resolution id remains rejected", async () => {
  const f = await pendingAttack();
  const wrong = await f.transports.playerA.send(f.response("player-a", {resolutionId: "resolution:other",
    payload: {response: {resolutionId: "resolution:other", requestId: f.request.id, type: RESOLUTION_REQUEST_TYPES.ROLL, value: {}}}}));
  assert.equal(wrong.ok, true);
  assert.equal(wrong.receipt?.code, MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_NOT_FOUND);
  assert.notEqual(f.gm.getRecord(INTENT.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(f.fixture.targetActor.system.resources.health.value, 20);
});

test("9. active-GM authority checks are unchanged; GM_PRIVATE additionally requires a GM recipient", async () => {
  const f = await completedAttack();
  assert.equal(f.declared.authorityUserId, "gm-a");
  assert.equal(f.gm.getRecord(INTENT.resolutionId).authorityUserId, "gm-a");

  // A forged result from a non-authority is still ignored, even though it is BROADCAST_SAFE.
  const before = f.playerA.getResult(INTENT.resolutionId);
  const forged = await f.transports.playerB.send(createResolutionSocketEnvelope({
    messageType: M.RESOLUTION_RESULT, senderUserId: "player-b", recipientPolicy: "all", disclosure: D.BROADCAST_SAFE,
    resolutionId: INTENT.resolutionId, payload: {result: {status: RESOLUTION_STATE_STATUS.COMPLETED, forged: true}}
  }));
  assert.equal(forged.ok, true);
  assert.deepEqual(f.playerA.getResult(INTENT.resolutionId), before);
  assert.equal(f.playerB.getResult(INTENT.resolutionId).forged, undefined);

  const toPlayer = await f.transports.gm.send(envelope({disclosure: D.GM_PRIVATE, resolutionId: "resolution:gm-note",
    payload: {request: {id: "request:1"}}}));
  assert.equal(toPlayer.ok, false);
  assert.equal(toPlayer.code, C.GM_PRIVATE_REQUIRES_GM_RECIPIENT);
  const toGM = await f.transports.playerA.send(envelope({disclosure: D.GM_PRIVATE, senderUserId: "player-a",
    recipientUserId: "gm-a", resolutionId: "resolution:gm-note", payload: {request: {id: "request:1"}}}));
  assert.equal(toGM.ok, true, JSON.stringify(toGM));
  assert.equal(toGM.transport, DISCLOSURE_TRANSPORTS.TARGETED);
  assert.equal(f.hub.broadcastMessages.some(m => m.disclosure === D.GM_PRIVATE), false);
});

/* -------------------------------------------- */
/*  11, 13-15: private contents, projections, serialization, routing vs disclosure */
/* -------------------------------------------- */

test("11. private roll request contents never appear in recorded broadcast envelopes, and the chooser payload is minimized", async () => {
  const f = await completedAttack();
  const bus = f.hub.broadcastMessages;
  assert.deepEqual([...new Set(bus.map(m => m.messageType))].sort(), [M.ACTION_INTENT, M.RESOLUTION_RESULT]);
  assert.equal(bus.every(m => m.disclosure === D.BROADCAST_SAFE), true);
  const text = JSON.stringify(bus);
  for ( const marker of ["rollRequest", "\"defense\"", "\"defenses\"", "\"dc\"", "committedMutations", "paymentPlan", "preview", "\"terms\""] ) {
    assert.equal(text.includes(marker), false, `broadcast traffic must not contain ${marker}`);
  }
  const pending = f.hub.targetedMessages.find(m => m.envelope.messageType === M.PENDING_REQUEST);
  assert.equal(pending.recipientUserId, "player-a");
  // Anywhere in the chooser's envelope: the attack, targets and targeting objects are not sent at all.
  for ( const entry of f.hub.targetedMessages.filter(m => m.envelope.messageType === M.PENDING_REQUEST) ) {
    const pendingText = JSON.stringify(entry.envelope);
    for ( const marker of ['"defense":', '"defenses":', '"dc":'] ) {
      assert.equal(pendingText.includes(marker), false, `a chooser payload must not contain ${marker}`);
    }
  }
  assert.deepEqual(Object.keys(pending.envelope.payload.request.payload), ["rollRequest"]);
  const rollRequest = pending.envelope.payload.request.payload.rollRequest;
  assert.equal(rollRequest.type, "attack");
  assert.equal(rollRequest.dc, undefined);
  assert.equal(rollRequest.data, undefined);
  assert.deepEqual(Object.keys(rollRequest.target ?? {}).filter(k => ["defense", "defenses", "actor", "system"].includes(k)), []);
  assert.equal(rollRequest.target.actorId, "actor-enemy", "the roller still learns which target it attacks");
  assert.ok(rollRequest.definition?.dice?.length, "the roller keeps the dice definition");
  assert.equal(rollRequest.expected?.primaryDieFaces, 20, "the roller keeps its expectations");
  assert.ok(Array.isArray(rollRequest.modifiers), "the roller keeps its modifier list");
  const response = f.hub.targetedMessages.find(m => m.envelope.messageType === M.REQUEST_RESPONSE);
  assert.equal(response.recipientUserId, "gm-a");
  assert.equal(response.envelope.payload.response.value.total, 22);
});

test("13. result traffic still works: the initiator gets the participant projection, everyone gets the public one", async () => {
  const f = await completedAttack();
  const results = f.hub.messages.filter(m => m.messageType === M.RESOLUTION_RESULT);
  assert.deepEqual(results.map(m => [m.disclosure, m.recipientUserId ?? m.recipientPolicy]),
    [[D.PARTICIPANT_PRIVATE, "player-a"], [D.BROADCAST_SAFE, "all"]]);

  const initiator = f.playerA.getResult(INTENT.resolutionId);
  assert.equal(initiator.disclosure, D.PARTICIPANT_PRIVATE, "the later broadcast projection must not downgrade the stored result");
  assert.equal(initiator.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(initiator.rolls[0].rollResult.total, 22);
  assert.equal(initiator.outcomes.attack.results[0].hit, true);
  // Default-deny: target defenses, mutations, preview and trace stay on the authority.
  assert.equal(initiator.outcomes.attack.results[0].defense, undefined);
  assert.equal(initiator.committedMutations, undefined);
  assert.equal(initiator.preview, undefined);
  assert.equal(initiator.trace, undefined);

  const unrelated = f.playerB.getResult(INTENT.resolutionId);
  assert.equal(unrelated.disclosure, D.BROADCAST_SAFE);
  assert.equal(unrelated.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(unrelated.ok, true);
  assert.equal(unrelated.initiatorUserId, "player-a");
  assert.equal(unrelated.outcomes.attack.results[0].hit, true);
  assert.equal(unrelated.outcomes.attack.results[0].defense, undefined);
  assert.equal(unrelated.outcomes.attack.results[0].margin, undefined);
  assert.equal(unrelated.targets[0].defenses, undefined);
  assert.equal(unrelated.committedMutations, undefined);
  assert.equal(unrelated.outcomes.damage, undefined);
  assert.equal(unrelated.outcomes.payment, undefined);
  assert.equal(unrelated.preview, undefined);
  assert.equal(unrelated.configuration, undefined);
  assert.deepEqual(unrelated.rolls, [], "system-visibility rolls are not broadcast");

  assert.equal(f.gm.getResult(INTENT.resolutionId).disclosure, D.PARTICIPANT_PRIVATE);
  assert.equal(f.playerB.notifications.length, 1);
  assert.equal(f.playerA.notifications.length, 2);
});

test("14. serialization remains plain-data safe with the disclosure field", async () => {
  const f = await completedAttack();
  for ( const message of f.hub.messages ) assert.equal(isPlainSerializableData(message), true);
  for ( const entry of f.hub.targetedMessages ) assert.equal(isPlainSerializableData(entry.envelope), true);
  const sample = envelope();
  const round = JSON.parse(JSON.stringify(sample));
  assert.deepEqual(round, sample);
  const validated = validateResolutionSocketEnvelope(round);
  assert.equal(validated.ok, true);
  assert.equal(validated.envelope.disclosure, D.PARTICIPANT_PRIVATE);
  assert.throws(() => createResolutionSocketEnvelope({...sample, payload: {request: {answer: () => 1}}}), /serializable/);
});

test("15. routing metadata never overrides the disclosure classification", async () => {
  const hub = createTestResolutionTransportHub({users: users()});
  const gm = hub.createEndpoint({userId: "gm-a"});
  const seen = {};
  for ( const id of ["player-a", "player-b"] ) {
    hub.createEndpoint({userId: id}).register(e => { (seen[id] ??= []).push(e); return {ok: true}; });
  }
  gm.register(() => ({ok: true}));

  // Private + "all" policy: refused, never widened.
  const everyone = await gm.send(envelope({recipientUserId: null, recipientPolicy: "all"}));
  assert.equal(everyone.code, C.PRIVATE_PAYLOAD_REQUIRES_SINGLE_RECIPIENT);
  // Private + several recipients: refused.
  const several = await gm.send(envelope({recipientUserId: null, recipientUserIds: ["player-a", "player-b"]}));
  assert.equal(several.code, C.PRIVATE_PAYLOAD_REQUIRES_SINGLE_RECIPIENT);
  assert.equal(hub.messages.length, 0);
  assert.equal(seen["player-a"], undefined);

  // Broadcast-safe + single recipient: the bus carries it, routing decides who processes it.
  const intent = envelope({messageType: M.ACTION_INTENT, senderUserId: "gm-a", recipientUserId: "player-a", requestId: null, payload: {}});
  const routed = await gm.send(intent);
  assert.equal(routed.transport, DISCLOSURE_TRANSPORTS.BROADCAST);
  assert.equal(seen["player-a"].length, 1);
  assert.equal(seen["player-b"], undefined);
  assert.equal(hub.broadcastMessages.length, 1);

  const matrix = [
    [{disclosure: D.BROADCAST_SAFE, recipientPolicy: "all"}, DISCLOSURE_TRANSPORTS.BROADCAST],
    [{disclosure: D.BROADCAST_SAFE, recipientUserId: "gm-a"}, DISCLOSURE_TRANSPORTS.LOCAL],
    [{disclosure: D.PARTICIPANT_PRIVATE, recipientUserId: "gm-a"}, DISCLOSURE_TRANSPORTS.LOCAL],
    [{disclosure: D.PARTICIPANT_PRIVATE, recipientUserId: "player-a"}, DISCLOSURE_TRANSPORTS.TARGETED],
    [{disclosure: D.GM_PRIVATE, recipientUserId: "gm-a"}, DISCLOSURE_TRANSPORTS.LOCAL]
  ];
  for ( const [fields, expected] of matrix ) {
    const route = selectDisclosureTransport({messageType: "X", messageId: "m", ...fields}, {localUserId: "gm-a", users: users(), targetedAvailable: true});
    assert.equal(route.transport, expected, JSON.stringify(fields));
  }
  const noTargeted = selectDisclosureTransport({disclosure: D.PARTICIPANT_PRIVATE, recipientUserId: "player-a"}, {localUserId: "gm-a", targetedAvailable: false});
  assert.equal(noTargeted.code, C.PRIVATE_PAYLOAD_REQUIRES_TARGETED_TRANSPORT);
});

test("regression: recipientUserId !== confidentiality — an addressed private envelope still cannot broadcast", async () => {
  const addressed = envelope({recipientUserId: "player-a"});
  assert.equal(addressed.recipientUserId, "player-a");
  assert.equal(addressed.disclosure, D.PARTICIPANT_PRIVATE);

  const {warnings, logger} = recorder();
  const game = fakeGame();
  const adapter = createFoundryV14ResolutionSocketAdapter({game, logger});
  const sent = await adapter.send(addressed);
  assert.equal(sent.ok, false);
  assert.equal(sent.code, C.PRIVATE_PAYLOAD_REQUIRES_TARGETED_TRANSPORT);
  assert.equal(game.socket.emitted.length, 0);
  assert.equal(assertBroadcastSafe(addressed).code, C.PRIVATE_PAYLOAD_REQUIRES_TARGETED_TRANSPORT);

  const hub = createTestResolutionTransportHub({users: users()});
  const gm = hub.createEndpoint({userId: "gm-a"});
  hub.createEndpoint({userId: "player-a"}).register(() => { throw new Error("must never be dispatched from the bus"); });
  const bus = await gm.broadcast.send(addressed);
  assert.equal(bus.code, C.PRIVATE_PAYLOAD_REQUIRES_TARGETED_TRANSPORT);
  assert.equal(hub.broadcastMessages.length, 0);
  assert.equal(hub.refusals.length, 1);

  // Receipt side: a private envelope that somehow arrives on the bus is dropped, not processed.
  const received = [];
  adapter.register(e => { received.push(e); return {ok: true}; });
  await game.socket.receive("system.wildpath", addressed, "gm-a");
  assert.equal(received.length, 0);
  assert.equal(warnings.at(-1)?.[1]?.code, C.PRIVATE_PAYLOAD_ON_BROADCAST_TRANSPORT);
});

/* -------------------------------------------- */
/*  Adapters: real socket receipt, User#query transport, local delivery */
/* -------------------------------------------- */

test("broadcast receipt drops envelopes whose claimed sender differs from the server-attested sender", async () => {
  const {warnings, logger} = recorder();
  const game = fakeGame({id: "gm-a"});
  const adapter = createFoundryV14ResolutionSocketAdapter({game, logger});
  const received = [];
  adapter.register((e, context) => { received.push({e, context}); return {ok: true}; });
  const intent = envelope({messageType: M.ACTION_INTENT, senderUserId: "player-a", recipientUserId: "gm-a", requestId: null, payload: {}});
  await game.socket.receive("system.wildpath", intent, "player-b");
  assert.equal(received.length, 0);
  assert.equal(warnings.at(-1)?.[1]?.code, C.DISCLOSURE_SENDER_MISMATCH);
  await game.socket.receive("system.wildpath", intent, "player-a");
  assert.equal(received.length, 1);
  assert.equal(received[0].context.attestedSenderUserId, "player-a");
  await game.socket.receive("system.wildpath", {...intent, messageId: "unattested-relay"});
  assert.equal(received.length, 1, "an envelope without a server-attested sender is dropped (fail closed)");
  assert.equal(warnings.at(-1)?.[1]?.code, C.DISCLOSURE_SENDER_MISMATCH);
});

/** Two clients with their own CONFIG.queries registries and a simulated server relay for User#query. */
function queryWorld({permissions={"gm-a": true, "player-a": true}, active={"gm-a": true, "player-a": true}, timeoutFor=null}={}) {
  const userList = [{id: "gm-a", isGM: true}, {id: "player-a", isGM: false}];
  const registries = {};
  const games = {};
  const queryCalls = [];
  const makeUser = (viewer, user) => ({
    id: user.id, isGM: user.isGM,
    get active() { return active[user.id] !== false; },
    isSelf: viewer === user.id,
    async query(name, data, options={}) {
      queryCalls.push({from: viewer, to: user.id, name, timeout: options.timeout});
      if ( !permissions[viewer] ) throw new Error("You do not have permission to query users");
      if ( timeoutFor === user.id ) throw new Error("operation has timed out");
      const handler = registries[user.id]?.[name];
      // The real recipient throws before acknowledging, so the sender only ever sees its timeout.
      if ( !handler ) throw new Error("operation has timed out");
      // socket.io serializes; the recipient sees the attested sender as a User document.
      return handler(JSON.parse(JSON.stringify(data)), {timeout: options.timeout, user: games[user.id].users.get(viewer)});
    }
  });
  for ( const user of userList ) {
    registries[user.id] = {};
    const view = new Map(userList.map(other => [other.id, makeUser(user.id, other)]));
    games[user.id] = {user: view.get(user.id), userId: user.id, users: view};
  }
  const adapters = Object.fromEntries(userList.map(user => [user.id,
    createFoundryV14UserQueryTransport({game: games[user.id], queries: registries[user.id], timeoutMs: 50, logger: {warn() {}}})]));
  return {registries, games, adapters, queryCalls, permissions, active};
}

test("User#query transport registers a prefixed CONFIG.queries handler and delivers only to the addressed user", async () => {
  const world = queryWorld();
  const received = {};
  for ( const [id, adapter] of Object.entries(world.adapters) ) {
    const registration = adapter.register((e, context) => { (received[id] ??= []).push({e, context}); return {ok: true}; });
    assert.equal(registration.ok, true);
    assert.equal(registration.queryName, "wildpath.resolutionEnvelope");
    assert.equal(typeof world.registries[id]["wildpath.resolutionEnvelope"], "function");
  }
  const sent = await world.adapters["gm-a"].send(envelope());
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.deepEqual(world.queryCalls, [{from: "gm-a", to: "player-a", name: "wildpath.resolutionEnvelope", timeout: 50}]);
  assert.equal(sent.receipt.receivedByUserId, "player-a");
  assert.equal(sent.receipt.messageId, sent.envelope.messageId);
  await Promise.resolve();
  assert.equal(received["player-a"].length, 1);
  assert.equal(received["player-a"][0].context.attestedSenderUserId, "gm-a");
  assert.equal(received["player-a"][0].e.payload.request.payload.rollRequest.secretDC, 17);
  assert.equal(received["gm-a"], undefined);
});

test("User#query transport validates the attested sender and the addressed recipient, and fails closed on transport errors", async () => {
  const world = queryWorld();
  for ( const adapter of Object.values(world.adapters) ) adapter.register(() => ({ok: true}));

  const forged = await world.adapters["gm-a"].send(envelope({senderUserId: "player-a", recipientUserId: "player-a"}));
  assert.equal(forged.ok, false);
  assert.equal(forged.code, C.DISCLOSURE_SENDER_MISMATCH);

  const misaddressed = world.registries["player-a"]["wildpath.resolutionEnvelope"];
  await assert.rejects(() => misaddressed(envelope({recipientUserId: "gm-a"}), {user: world.games["player-a"].users.get("gm-a")}),
    new RegExp(C.DISCLOSURE_RECIPIENT_MISMATCH));
  await assert.rejects(() => misaddressed({...envelope(), disclosure: null}, {user: world.games["player-a"].users.get("gm-a")}),
    new RegExp(C.UNCLASSIFIED_DISCLOSURE));

  assert.equal((await world.adapters["gm-a"].send(envelope({recipientUserId: null, recipientPolicy: "all"}))).code,
    C.PRIVATE_PAYLOAD_REQUIRES_SINGLE_RECIPIENT);
  assert.equal((await world.adapters["gm-a"].send(envelope({recipientUserId: "nobody"}))).code, C.TARGETED_RECIPIENT_UNAVAILABLE);
  assert.equal((await world.adapters["gm-a"].send({...envelope(), disclosure: null})).code, C.UNCLASSIFIED_DISCLOSURE);

  world.active["player-a"] = false;
  assert.equal((await world.adapters["gm-a"].send(envelope())).code, C.TARGETED_RECIPIENT_UNAVAILABLE);
  world.active["player-a"] = true;

  world.permissions["player-a"] = false;
  const forbidden = await world.adapters["player-a"].send(envelope({senderUserId: "player-a", recipientUserId: "gm-a"}));
  assert.equal(forbidden.code, C.TARGETED_TRANSPORT_FORBIDDEN);
  world.permissions["player-a"] = true;

  delete world.registries["player-a"]["wildpath.resolutionEnvelope"];
  assert.equal((await world.adapters["gm-a"].send(envelope())).code, C.TARGETED_TRANSPORT_TIMEOUT,
    "a recipient whose handler is not registered cannot acknowledge; the sender times out");

  const slow = queryWorld({timeoutFor: "player-a"});
  for ( const adapter of Object.values(slow.adapters) ) adapter.register(() => ({ok: true}));
  assert.equal((await slow.adapters["gm-a"].send(envelope())).code, C.TARGETED_TRANSPORT_TIMEOUT);
});

test("self-addressed envelopes are delivered locally: Foundry never echoes a custom socket message to its sender", async () => {
  // A GM initiating its own action addresses the ACTION_INTENT to itself; the bus would drop it.
  const fixture = attackFixture();
  const hub = createTestResolutionTransportHub({users: users()});
  const gmTransport = hub.createEndpoint({userId: "gm-a"});
  hub.createEndpoint({userId: "player-a"}).register(() => ({ok: true}));
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: gmTransport, actionIntentResolver: fixtureResolver(fixture),
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]});
  gm.register();
  const declared = await gm.declareActionIntent({...INTENT, resolutionId: "resolution:gm-self", actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef]});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(gm.getRecord("resolution:gm-self")?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(hub.localMessages.filter(m => m.messageType === M.ACTION_INTENT).length, 1);
  assert.equal(hub.broadcastMessages.filter(m => m.messageType === M.ACTION_INTENT).length, 0);
  assert.equal(hub.broadcastMessages.filter(m => m.messageType === M.RESOLUTION_RESULT).length, 1);
  assert.equal(hub.targetedMessages.length, 0, "the authority is the initiator: no participant projection is sent");

  // Production parity: detached local delivery does not wait for the handler to finish processing.
  const stubBus = {register: () => ({ok: true}), send: async () => ({ok: true})};
  const slowHandler = order => async () => { await new Promise(resolve => setTimeout(resolve, 5)); order.push("handled"); return {ok: true}; };
  const detachedOrder = [];
  const detached = createDisclosureRoutedTransport({userId: "u", broadcast: stubBus});
  detached.register(slowHandler(detachedOrder));
  const sent = await detached.send(envelope({senderUserId: "u", recipientUserId: "u"}));
  detachedOrder.push("returned");
  assert.equal(sent.local, true);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(detachedOrder, ["returned", "handled"]);
  const awaitedOrder = [];
  const awaited = createDisclosureRoutedTransport({userId: "u", broadcast: stubBus, localDelivery: "await"});
  awaited.register(slowHandler(awaitedOrder));
  await awaited.send(envelope({senderUserId: "u", recipientUserId: "u"}));
  awaitedOrder.push("returned");
  assert.deepEqual(awaitedOrder, ["handled", "returned"]);
});

test("finished resolutions and their records are released once they fall out of the bounded result cache", async () => {
  const hub = createTestResolutionTransportHub({users: users()});
  const gmTransport = hub.createEndpoint({userId: "gm-a"});
  hub.createEndpoint({userId: "player-a"}).register(() => ({ok: true}));
  const fixtures = {};
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: gmTransport, duplicateCacheLimit: 2, actionIntentResolver: ({intent}) => fixtureResolver(fixtures[intent.resolutionId])(),
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]});
  gm.register();
  for ( const id of ["resolution:bounded-1", "resolution:bounded-2", "resolution:bounded-3"] ) {
    const fixture = fixtures[id] = attackFixture();
    const declared = await gm.declareActionIntent({intentId: `intent:${id}`, resolutionId: id, actorRef: fixture.actor.uuid,
      actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef]});
    assert.equal(declared.ok, true, JSON.stringify(declared));
    assert.equal(gm.getRecord(id)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  }
  assert.equal(gm.records.size, 2);
  assert.equal(gm.getRecord("resolution:bounded-1"), null);
  assert.equal(gm.getResult("resolution:bounded-1"), null);
  assert.equal(gm.getResult("resolution:bounded-3")?.status, RESOLUTION_STATE_STATUS.COMPLETED);
});

test("bounded diagnostic logs keep only the newest entries", () => {
  const log = [];
  for ( let index = 0; index < 5; index++ ) pushBounded(log, index, 2);
  assert.deepEqual(log, [3, 4]);
});

/* -------------------------------------------- */
/*  Projections and minimization                 */
/* -------------------------------------------- */

function sampleResult() {
  return {
    resolutionId: "resolution:sample", status: "completed", code: null, ok: true, authorityUserId: "gm-a", initiatorUserId: "player-a",
    action: {id: "action:x", actionRef: "Item.x", label: "Strike", effectiveDefinition: {damage: []}},
    source: {actorId: "a", actorRef: "Actor.a", tokenId: "t", actorSystem: {resources: {health: {value: 9}}}},
    targets: [{id: "enemy", actorId: "e", actorRef: "Actor.e", defense: {value: 12}, defenses: {ac: {value: 12}}}],
    configuration: {id: "c", choices: {level: 3}, selectedPaymentOptionId: "p"},
    preview: {damage: [{total: 9}]},
    rolls: [
      {requestId: "r1", type: "attack", visibility: "public", rollResult: {natural: 18, total: 22, terms: [{faces: 20}]}},
      {requestId: "r2", type: "save", visibility: "gm-only", rollerKind: "target-controller", rollResult: {natural: 3, total: 5}},
      {requestId: "r3", type: "damage", visibility: "system", rollResult: {total: 9}},
      {requestId: "r4", type: "attack", visibility: "gm-only", rollerKind: "source-controller", rollResult: {natural: 7, total: 11}},
      {requestId: "r5", type: "attack", visibility: "blind", rollerKind: "source-controller", rollResult: {natural: 9, total: 13}}
    ],
    outcomes: {
      attack: {ok: true, results: [{target: {id: "enemy", actorRef: "Actor.e", defenses: {ac: {value: 12}}}, hit: true, critical: false,
        outcome: "hit", margin: 10, defense: {value: 12}, roll: {total: 22}}], hits: [], misses: []},
      save: {ok: true, results: [{target: {id: "enemy", actorRef: "Actor.e"}, success: false, critical: false, outcome: "failure",
        margin: -10, dc: {value: 15}}]},
      check: {ok: true, outcome: "success", success: true, margin: 4, dc: {value: 17}, roll: {total: 21}},
      damage: {results: [{target: {id: "enemy"}, total: 9}]},
      healing: null, effects: {applied: []},
      payment: {resources: [{id: "economy.action", amount: 1}]},
      movement: {completedTransitionCount: 3, intendedTransitionCount: 3, committed: true}
    },
    committedMutations: [{documentRef: "Actor.e", updates: {"system.resources.health.value": 11}}],
    trace: [{stageId: "action.commit", status: "completed"}]
  };
}

test("result projection: both BROADCAST_SAFE and PARTICIPANT_PRIVATE are allow-lists", () => {
  const sample = sampleResult();
  const publicResult = projectResolutionResultForDisclosure(sample, D.BROADCAST_SAFE);
  assert.deepEqual(publicResult, {
    resolutionId: "resolution:sample", status: "completed", code: null, ok: true, authorityUserId: "gm-a", initiatorUserId: "player-a",
    action: {id: "action:x", actionRef: "Item.x", label: "Strike"},
    source: {actorId: "a", actorRef: "Actor.a", tokenId: "t"},
    targets: [{id: "enemy", actorId: "e", actorRef: "Actor.e"}],
    outcomes: {
      attack: {ok: true, results: [{target: {id: "enemy", actorRef: "Actor.e"}, hit: true, critical: false, outcome: "hit"}]},
      save: {ok: true, results: [{target: {id: "enemy", actorRef: "Actor.e"}, success: false, critical: false, outcome: "failure"}]},
      check: {success: true},
      movement: {completedTransitionCount: 3, intendedTransitionCount: 3, committed: true}
    },
    rolls: [{requestId: "r1", type: "attack", visibility: "public", natural: 18, total: 22, formula: null, label: null, foundryRoll: null}],
    disclosure: D.BROADCAST_SAFE
  });
  const participant = projectResolutionResultForDisclosure(sample, D.PARTICIPANT_PRIVATE);
  // The initiator sees the public projection plus full roll results, except blind rolls and another
  // roller's GM-only rolls (Foundry's "Private GM Roll" is visible to the GM and the roller).
  const {disclosure: _public, ...publicFields} = publicResult;
  assert.deepEqual(participant, {
    ...publicFields,
    rolls: [
      {requestId: "r1", type: "attack", visibility: "public", label: null, rollResult: {natural: 18, total: 22, terms: [{faces: 20}]}},
      {requestId: "r3", type: "damage", visibility: "system", label: null, rollResult: {total: 9}},
      {requestId: "r4", type: "attack", visibility: "gm-only", label: null, rollResult: {natural: 7, total: 11}}
    ],
    disclosure: D.PARTICIPANT_PRIVATE
  });
  assert.notStrictEqual(participant.outcomes, sample.outcomes, "projections are detached copies");
  for ( const hidden of ["committedMutations", "trace", "preview", "configuration"] ) assert.equal(participant[hidden], undefined, hidden);
  assert.throws(() => projectResolutionResultForDisclosure(sample, null), /requires a disclosure classification/);
  assert.throws(() => projectResolutionResultForDisclosure(sample, "everyone"), /requires a disclosure classification/);
  assert.equal(isPlainSerializableData(publicResult), true);
});

test("a chat card shows the rolls every reader of it may see: all to GMs alone, the player's own to a self card, public ones to all", () => {
  // Live 2026-11-14: a GM-only card of a Bane with a Boon of Fate subtraction showed the GM no roll at all.
  const card = (messageMode, initiatorUserId="player-a") => projectResolutionResultForCard({...sampleResult(), rolls: [...sampleResult().rolls,
    {requestId: null, type: "save", visibility: "gm-only", rollerKind: "target-controller",
      label: {key: "WILDPATH.CHAT.Roll.Subtracted", name: "Boon of Fate", total: 2}, rollResult: {total: -3}}]},
  {messageMode, initiatorUserId, gmUserIds: ["gm-a"]});
  const shown = result => [result.disclosure, result.rolls.map(roll => roll.requestId ?? roll.label?.name)];
  assert.deepEqual(shown(card("gm", "gm-a")), [D.GM_PRIVATE, ["r1", "r2", "r3", "r4", "r5", "Boon of Fate"]], "a GM's GM-only card");
  assert.deepEqual(shown(card("blind")), [D.GM_PRIVATE, ["r1", "r2", "r3", "r4", "r5", "Boon of Fate"]], "a blind card hides from its author");
  assert.deepEqual(shown(card("self", "gm-a")), [D.GM_PRIVATE, ["r1", "r2", "r3", "r4", "r5", "Boon of Fate"]], "a GM's own");
  // A player's GM-only card is not blind, so Foundry shows it to its author too: no blind or other's GM-only roll.
  assert.deepEqual(shown(card("gm")), [D.PARTICIPANT_PRIVATE, ["r1", "r3", "r4"]], "a player's GM-only card");
  assert.deepEqual(shown(card("self")), [D.PARTICIPANT_PRIVATE, ["r1", "r3", "r4"]], "the initiator's: no blind or other's GM-only roll");
  assert.deepEqual(shown(card("ic")), [D.BROADCAST_SAFE, ["r1"]]);
  assert.deepEqual(shown(card(null)), [D.BROADCAST_SAFE, ["r1"]]);
  // Its rows as the card prints them, and nothing else of the result.
  const gmCard = card("gm", "gm-a");
  assert.deepEqual(gmCard.rolls.at(-1), {requestId: null, type: "save", visibility: "gm-only", natural: null, total: -3, formula: null,
    label: {key: "WILDPATH.CHAT.Roll.Subtracted", name: "Boon of Fate", total: 2}, foundryRoll: null});
  for ( const hidden of ["committedMutations", "trace", "preview", "configuration"] ) assert.equal(gmCard[hidden], undefined, hidden);
  assert.equal(gmCard.targets[0].defense, undefined);
});

test("public rolls carry the roller's Foundry Roll JSON only when evaluated and matching the validated total", () => {
  const foundryRoll = {class: "Roll", formula: "1d20 + 4", evaluated: true, total: 22, terms: [], options: {}};
  const publicRoll = rollResult => projectResolutionResultForDisclosure({...sampleResult(),
    rolls: [{requestId: "r1", type: "attack", visibility: "public", rollResult}]}, D.BROADCAST_SAFE).rolls[0].foundryRoll;
  assert.deepEqual(publicRoll({natural: 18, total: 22, raw: {foundryRoll}}), foundryRoll);
  assert.equal(publicRoll({natural: 18, total: 22, raw: {foundryRoll: {...foundryRoll, total: 40}}}), null, "forged total");
  assert.equal(publicRoll({natural: 18, total: 22, raw: {foundryRoll: {...foundryRoll, evaluated: false}}}), null, "unevaluated");
  // A floored total (Indomitable Might) is shown as it counted, without the lower dice.
  const floored = projectResolutionResultForDisclosure({...sampleResult(), rolls: [{requestId: "r1", type: "save", visibility: "public",
    rollResult: {natural: 4, total: 9, totalMinimum: 20, raw: {foundryRoll: {...foundryRoll, total: 9}}}}]}, D.BROADCAST_SAFE).rolls[0];
  assert.deepEqual([floored.total, floored.foundryRoll], [20, null]);
  // A roll's label: a card key and a plain damage type only.
  const labelOf = label => projectResolutionResultForDisclosure({...sampleResult(),
    rolls: [{requestId: "r1", type: "damage", visibility: "public", label, rollResult: {total: 9}}]}, D.BROADCAST_SAFE).rolls[0].label;
  assert.deepEqual(labelOf({key: "WILDPATH.CHAT.Roll.Damage", damageType: "fire", extra: 1}), {key: "WILDPATH.CHAT.Roll.Damage", damageType: "fire"});
  assert.equal(labelOf({key: "WILDPATH.REFUSAL.Generic"}), null, "only a roll key");
  assert.deepEqual(labelOf({key: "WILDPATH.CHAT.Roll.Damage", damageType: "<b>fire</b>"}), {key: "WILDPATH.CHAT.Roll.Damage"});
  assert.equal(publicRoll({natural: 18, total: 22}), null, "manual or physical result without Roll JSON");
  const gmOnly = projectResolutionResultForDisclosure({...sampleResult(),
    rolls: [{requestId: "r1", type: "attack", visibility: "gm-only", rollResult: {total: 22, raw: {foundryRoll}}}]}, D.BROADCAST_SAFE);
  assert.deepEqual(gmOnly.rolls, [], "non-public rolls never reach the public projection");
});

test("chooser minimization: per-request-type allow-lists send only what the chooser reads", () => {
  const rollRequest = {
    id: "r1", resolutionId: "res", type: "attack", formula: "1d20+4", rollMode: "normal",
    definition: {dice: [{id: "d20", number: 1, faces: 20}]}, modifiers: [{id: "m", value: 4}], expected: {primaryDieFaces: 20},
    metadata: {rollKind: "attack", checkRequest: {dc: {value: 14}}, defenseKey: "ac"},
    chooser: {kind: "specific", userId: "player-a"}, authority: {kind: "specific", userId: "player-a"},
    source: {actorId: "a", actorRef: "Actor.a", tokenId: "t", actorSystem: {resources: {}}},
    target: {id: "enemy", actorId: "e", actorRef: "Actor.e", uuid: "Actor.e", name: "Goblin", defense: {value: 12}, defenses: {ac: {value: 12}}},
    dc: {value: 15}, data: {mod: 4}
  };
  const projected = projectRollRequestForChooser(rollRequest);
  assert.equal(projected.dc, undefined);
  assert.equal(projected.data, undefined);
  assert.deepEqual(projected.target, {id: "enemy", actorId: "e", actorRef: "Actor.e", uuid: "Actor.e", name: "Goblin"});
  assert.deepEqual(projected.source, {actorId: "a", actorRef: "Actor.a", tokenId: "t"});
  assert.deepEqual(projected.definition, rollRequest.definition);
  assert.deepEqual(projected.modifiers, rollRequest.modifiers);
  assert.equal(projected.chooser.userId, "player-a");
  assert.deepEqual(projected.metadata, {rollKind: "attack"}, "roll metadata is allow-listed (a concentration DC never travels)");
  assert.equal(projectRollRequestForChooser(null), null);

  const sanitized = sanitizePendingRequestForTransport({
    id: "r1", resolutionId: "res", stageId: "attack", type: "roll", expectedResponseType: "roll-result",
    chooser: {kind: "specific", userId: "player-a"}, validation: {required: true},
    payload: {rollRequest, state: {secret: true}, dc: 15, defenses: {ac: 12}, targetSystems: {}, label: "Attack roll"}
  }, {expectedChooserUserId: "player-a"});
  assert.deepEqual(Object.keys(sanitized.payload).sort(), ["rollRequest"]);
  const save = sanitizePendingRequestForTransport({id: "s1", resolutionId: "res", type: "roll",
    payload: {rollRequest, rollKind: "save", targets: [{id: "g", target: {name: "Goblin"}, defenses: {ac: 12}}], save: {dc: 15}}});
  assert.deepEqual(Object.keys(save.payload).sort(), ["rollRequest", "saver"], "a save's roller learns only the saver's name");
  assert.equal(save.payload.saver, "Goblin");
  // With what it saves and against which Action; not against which when that card is whispered to the GMs.
  const savePrompt = (payload, options) => createPromptViewModel(sanitizePendingRequestForTransport({id: "s2", resolutionId: "res", type: "roll",
    payload: {rollRequest, rollKind: "save", targets: [{id: "g", name: "Goblin"}], ability: "agility", cause: "Fireball", ...payload}}, options));
  assert.deepEqual([savePrompt({}), savePrompt({}, {privateCause: true}), savePrompt({ability: "death", cause: "Death Saving Throw"})]
    .map(({title, titleData}) => [title.split(".").at(-1), titleData]), [
    ["SaveAgainst", {name: "Goblin", ability: "WILDPATH.ABILITIES.Agility", cause: "Fireball"}],
    ["SaveWith", {name: "Goblin", ability: "WILDPATH.ABILITIES.Agility", cause: null}],
    ["ActionBy", {name: "Goblin", label: "Death Saving Throw"}]]);
  // An attack's roller too, but not of a creature the GM keeps hidden, nor of several.
  const attackPrompt = targets => sanitizePendingRequestForTransport({id: "a1", resolutionId: "res", type: "roll",
    payload: {rollRequest, rollKind: "attack", targets, attack: {bonus: 5}}});
  const goblin = {id: "g", target: {name: "Goblin", hidden: false}, defenses: {ac: 12}};
  assert.deepEqual(Object.keys(attackPrompt([goblin]).payload).sort(), ["attacked", "rollRequest"]);
  const titleOf = targets => { const {title, titleData} = createPromptViewModel(attackPrompt(targets)); return [title, titleData?.name]; };
  assert.deepEqual([titleOf([goblin]), titleOf([{id: "o", name: "Ogre"}])],
    [["WILDPATH.PROMPT.Title.Attack", "Goblin"], ["WILDPATH.PROMPT.Title.Attack", "Ogre"]], "two rays, two titles");
  for ( const targets of [[{id: "h", name: "Assassin", hidden: true}], [goblin, {id: "o", name: "Ogre"}], [{id: "x"}], []] ) {
    assert.deepEqual(titleOf(targets), ["WILDPATH.PROMPT.Title.Roll", undefined]);
  }
  const local = createPromptViewModel({id: "a1", type: "roll", payload: {rollRequest, rollKind: "attack", targets: [goblin]}});
  assert.deepEqual([local.title, local.rollLabel], ["WILDPATH.PROMPT.Title.Attack", null], "the GM's own prompt, never sent");
  assert.equal(sanitized.payload.rollRequest.target.defenses, undefined);
  assert.equal(sanitized.metadata.multiplayer.expectedChooserUserId, "player-a");

  const choice = sanitizePendingRequestForTransport({id: "c", resolutionId: "res", type: "reaction-choice",
    payload: {candidates: [{id: "cand"}], options: [{id: "use"}], state: {secret: true},
      event: {id: "e", data: {relations: {otherObserver: {leavesReach: true, context: {hostile: true}}}}}}});
  assert.deepEqual(Object.keys(choice.payload).sort(), ["candidates", "options"]);

  const refinement = sanitizePendingRequestForTransport({id: "t", resolutionId: "res", type: "target-refinement",
    metadata: {title: "Pick one", internalNote: "gm-only"},
    payload: {
      targets: [{id: "orc", defenses: {ac: {value: 12}}}],
      candidates: [{id: "orc", name: "Orc", eligible: true, defense: {value: 12},
        target: {id: "orc", actorRef: "Actor.orc", defenses: {ac: {value: 12}}}, metadata: {secret: true}}],
      targeting: {required: true, refinementPolicy: {maxSelections: 1, eligibilityPolicy: {secret: true}}, candidates: []}
    }});
  assert.deepEqual(Object.keys(refinement.payload).sort(), ["candidates", "targeting"]);
  assert.equal(JSON.stringify(refinement.payload).includes("defense"), false);
  assert.deepEqual(refinement.payload.targeting, {required: true, decisions: [], refinementPolicy: {maxSelections: 1}});
  assert.deepEqual(Object.keys(refinement.metadata).sort(), ["multiplayer", "title"]);
  const view = createPromptViewModel(refinement);
  assert.equal(view.controls[0].options.length, 1, "the projected payload still renders the prompt");
  assert.equal(view.controls[0].max, 1);

  assert.deepEqual(sanitizePendingRequestForTransport({id: "x", resolutionId: "res", type: "unknown-kind",
    payload: {anything: "SECRET_STATISTIC_943"}}).payload, {}, "unknown request types send nothing");
});

test("error diagnostics on the wire are an allow-list: only the resolution status travels in data", () => {
  const data = sanitizeResolutionErrorDataForTransport({
    status: "failed", code: "WRONG_USER", reason: "x".repeat(2000), ok: false, dc: 15, expectedUserId: "gm-a",
    state: {pendingRequests: [{payload: {rollRequest: {}}}]}, provided: {request: {target: {defense: 12}}}, list: [1, 2]
  });
  assert.deepEqual(data, {status: "failed"});
  assert.deepEqual(sanitizeResolutionErrorDataForTransport({status: {nested: true}}), {});
  assert.deepEqual(sanitizeResolutionErrorDataForTransport(null), {});
  assert.deepEqual(sanitizeResolutionErrorDataForTransport([1, 2]), {});
});

test("authority errors cross the transport privately with allow-listed diagnostics while the local log keeps the full failure", async () => {
  const f = await pendingAttack();
  await f.transports.playerB.send(f.response("player-b"));
  const wire = f.hub.targetedMessages.find(m => m.envelope.messageType === M.RESOLUTION_ERROR && m.recipientUserId === "player-b");
  assert.ok(wire, "the rejection travels on the targeted transport");
  assert.equal(wire.envelope.disclosure, D.PARTICIPANT_PRIVATE);
  assert.equal(wire.envelope.payload.code, MULTIPLAYER_AUTHORITY_CODES.WRONG_USER);
  assert.deepEqual(Object.keys(wire.envelope.payload.data).filter(key => key !== "status"), []);
  assert.equal(typeof wire.envelope.payload.reason, "string", "the reason still explains the rejection");
  const local = f.gm.errors.find(e => e.error?.code === MULTIPLAYER_AUTHORITY_CODES.WRONG_USER);
  assert.equal(local.error.data.ok, false);
  assert.equal(f.hub.broadcastMessages.some(m => m.messageType === M.RESOLUTION_ERROR), false);
});

/* -------------------------------------------- */
/*  Secret-sentinel regression (default-deny)    */
/* -------------------------------------------- */

// Test data standing in for future secret mechanics. None of these is an implemented mechanic; the
// suite proves that unknown/extensible fields are never forwarded by any network projection.
const SECRET_SENTINELS = [
  "SECRET_MONSTER_AC_937", "SECRET_SAVE_DC_938", "SECRET_REACTION_CANDIDATE_939", "SECRET_GM_EFFECT_940",
  "SECRET_RESISTANCE_941", "SECRET_TRAP_DC_942", "SECRET_STATISTIC_943", "SECRET_BLIND_ROLL_944",
  "SECRET_TARGET_945", "SECRET_ACTION_METADATA_946", "SECRET_CONDITION_947", "SECRET_INVENTORY_948",
  "SECRET_MODIFIER_949"
];

const withSecret = (value, secret) => ({...value, hiddenField: secret, nested: {hiddenField: secret}});

const SENTINEL_PROJECTIONS = {
  "ACTION_INTENT": secret => sanitizeActionIntentPayload(withSecret({
    intentId: "i", resolutionId: "r", actorRef: "Actor.a", actionRef: "Item.x",
    source: withSecret({tokenId: "t"}, secret), targetRefs: ["Actor.e", withSecret({actorRef: "Actor.f"}, secret)],
    waypoints: [{x: 1, y: 2}],
    configuration: withSecret({choices: {level: 2}, effectiveDefinition: {label: secret}}, secret)
  }, secret)),
  "roll request": secret => sanitizePendingRequestForTransport(withSecret({id: "q", resolutionId: "r", type: "roll",
    metadata: withSecret({title: "Roll"}, secret),
    payload: withSecret({
      rollRequest: withSecret({id: "q", type: "attack", metadata: withSecret({rollKind: "attack"}, secret),
        target: withSecret({id: "e"}, secret), source: withSecret({actorId: "a"}, secret)}, secret),
      attack: withSecret({}, secret), save: withSecret({dc: {value: 13}}, secret), targets: [withSecret({id: "e"}, secret)]
    }, secret)}, secret)),
  "target refinement": secret => sanitizePendingRequestForTransport({id: "q", resolutionId: "r", type: "target-refinement",
    payload: withSecret({
      candidates: [withSecret({id: "e", target: withSecret({id: "e"}, secret), eligibility: withSecret({ok: true}, secret)}, secret)],
      targeting: withSecret({required: true, refinementPolicy: withSecret({maxSelections: 1}, secret)}, secret)
    }, secret)}),
  "reaction choice": secret => sanitizePendingRequestForTransport({id: "q", resolutionId: "r", type: "reaction-choice",
    payload: withSecret({candidates: [{id: "c"}], options: [{id: "use"}], event: withSecret({id: "ev"}, secret)}, secret)}),
  "action configuration": secret => sanitizePendingRequestForTransport({id: "q", resolutionId: "r", type: "action-configuration",
    payload: withSecret({requests: [{id: "choice"}], traces: [withSecret({}, secret)]}, secret)}),
  "unknown request type": secret => sanitizePendingRequestForTransport({id: "q", resolutionId: "r", type: "future-kind",
    payload: withSecret({}, secret)}),
  "public result": secret => projectResolutionResultForDisclosure(secretResult(secret), D.BROADCAST_SAFE),
  "participant result": secret => projectResolutionResultForDisclosure(secretResult(secret), D.PARTICIPANT_PRIVATE),
  "error data": secret => sanitizeResolutionErrorDataForTransport(withSecret({code: "X"}, secret))
};

function secretResult(secret) {
  const base = sampleResult();
  return withSecret({
    ...base,
    action: withSecret(base.action, secret),
    targets: base.targets.map(target => withSecret(target, secret)),
    outcomes: withSecret({
      ...base.outcomes,
      attack: withSecret({...base.outcomes.attack, results: base.outcomes.attack.results.map(entry => withSecret(entry, secret))}, secret),
      movement: withSecret({...base.outcomes.movement, footprint: withSecret({fields: []}, secret)}, secret)
    }, secret),
    // A blind roll's full result is withheld even from the initiator.
    rolls: [...base.rolls, {requestId: "r4", type: "save", visibility: "blind", rollResult: {total: 3, note: secret}}]
  }, secret);
}

for ( const [name, project] of Object.entries(SENTINEL_PROJECTIONS) ) {
  test(`secret sentinels never cross the ${name} projection`, () => {
    for ( const secret of SECRET_SENTINELS ) {
      const text = JSON.stringify(project(secret));
      assert.equal(text.includes(secret), false, `${name} forwarded ${secret}`);
    }
  });
}

test("secret sentinels planted in authoritative state reach neither the bus nor the chooser end to end", async () => {
  const clients = setupClients({playerRollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]});
  const {fixture} = clients;
  Object.assign(fixture.target, {secretStatistic: "SECRET_STATISTIC_943", resistances: ["SECRET_RESISTANCE_941"]});
  fixture.target.defenses.ac.secretNote = "SECRET_MONSTER_AC_937";
  Object.assign(fixture.targetActor.system, {trapDC: "SECRET_TRAP_DC_942", conditions: ["SECRET_CONDITION_947"],
    inventory: ["SECRET_INVENTORY_948"]});
  const definition = fixture.action.system.definition;
  definition.metadata = {secret: "SECRET_ACTION_METADATA_946"};
  definition.attack.secretModifier = "SECRET_MODIFIER_949";
  const declared = await clients.playerA.declareActionIntent({...INTENT, actorRef: fixture.actor.uuid, actionRef: fixture.action.uuid,
    targetRefs: [{actorRef: fixture.target.actorRef, secret: "SECRET_TARGET_945"}], gmEffect: "SECRET_GM_EFFECT_940",
    source: {tokenId: null, secret: "SECRET_SAVE_DC_938"}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(clients.gm.getRecord(INTENT.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);

  const leaks = text => SECRET_SENTINELS.filter(secret => text.includes(secret));
  assert.deepEqual(leaks(JSON.stringify(clients.hub.broadcastMessages)), [], "broadcast bus");
  const pending = clients.hub.targetedMessages.filter(m => m.envelope.messageType === M.PENDING_REQUEST);
  assert.ok(pending.length > 0);
  assert.deepEqual(leaks(JSON.stringify(pending)), [], "chooser payloads");
  const participant = clients.hub.targetedMessages.filter(m => m.envelope.messageType === M.RESOLUTION_RESULT);
  assert.equal(participant.length, 1);
  assert.deepEqual(leaks(JSON.stringify(participant)), [], "participant result");
});

test("an Action's choices asked unprompted name their creature and Action; only the GM reads whom it is on", () => {
  const request = {id: "q", resolutionId: "r", type: "action-configuration",
    payload: {requests: [], user: "Gazer", actionLabel: "Gaze", onto: "Hidden Hero"}};
  const title = asked => {const {title: key, titleData: data} = createPromptViewModel(asked); return [key, data?.name, data?.label, data?.target]};
  assert.deepEqual(title(request), ["WILDPATH.PROMPT.Title.ActionOnto", "Gazer", "Gaze", "Hidden Hero"]);
  assert.deepEqual(title(sanitizePendingRequestForTransport(request)), ["WILDPATH.PROMPT.Title.ActionBy", "Gazer", "Gaze", undefined]);
});
