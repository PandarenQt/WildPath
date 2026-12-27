import {test} from "node:test";
import assert from "node:assert/strict";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {ACTION_CHOICE_TYPES} from "../module/helpers/action-configuration.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  MULTIPLAYER_MESSAGE_TYPES,
  createResolutionSocketEnvelope,
  validateResolutionSocketEnvelope
} from "../module/helpers/multiplayer-authority.mjs";
import {
  RESOLUTION_REQUEST_TYPES,
  RESOLUTION_STATE_STATUS
} from "../module/helpers/resolution-state.mjs";
import {
  ROLL_PROVENANCE_TYPES
} from "../module/helpers/rolls.mjs";
import {createTestPromptAdapter} from "../module/adapters/test-prompt-adapter.mjs";
import {closeFoundryPrompt, createFoundryV14PromptAdapter} from "../module/adapters/foundry-v14-prompt-adapter.mjs";
import {createTestDocumentPersistenceAdapter} from "../module/adapters/test-persistence-adapter.mjs";
import {createTestResolutionTransportHub} from "../module/adapters/test-resolution-transport.mjs";
import {createMultiplayerActionCoordinator} from "../module/resolvers/multiplayer-action-coordinator.mjs";
import {
  createPhysicalDiceProvider,
  createTestRollProvider,
  executeRollRequest
} from "../module/resolvers/roll-provider-resolver.mjs";

function actorSystem(overrides={}) {
  return {
    resources: {
      action: {value: 1, max: 1},
      bonus: {value: 1, max: 1},
      reaction: {value: 1, max: 1},
      movement: {value: 30, max: 30},
      ...(overrides.resources ?? {})
    },
    pools: overrides.pools ?? []
  };
}

function spellcastingActorSystem() {
  return actorSystem({
    pools: [
      {id: "spell-slot.1", label: "1st-level Slot", value: 1, max: 1},
      {id: "spell-slot.2", label: "2nd-level Slot", value: 1, max: 1},
      {id: "spell-slot.3", label: "3rd-level Slot", value: 1, max: 1},
      {id: "sorcery-point", label: "Sorcery Point", value: 1, max: 1}
    ]
  });
}

function targetActorSystem(value=20, max=20) {
  return {
    resources: {
      health: {value, max}
    },
    pools: []
  };
}

function actorDocument(id, {system=actorSystem(), effects=[]}={}) {
  return {
    id,
    uuid: `Actor.${id}`,
    name: id,
    type: "character",
    system,
    effects
  };
}

function actionItem(definition) {
  return {
    id: definition.id,
    uuid: `Item.${definition.id}`,
    type: "action",
    name: definition.label,
    system: {definition}
  };
}

function actionCost() {
  return {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]};
}

function attackDefinition({damage=9}={}) {
  return {
    schemaVersion: 1,
    id: "action:socket-test-attack",
    label: "Socket Test Attack",
    costs: actionCost(),
    targeting: {type: "single", required: true, count: 1},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{
      id: "weapon",
      expression: {type: "constant", value: damage},
      damageType: "slashing",
      provenance: "weapon-base"
    }]
  };
}

function scalingDefinition() {
  return {
    schemaVersion: 1,
    id: "action:socket-scaling-strike",
    label: "Socket Scaling Strike",
    tags: ["spell"],
    costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1},
    damage: [{
      id: "burst",
      expression: {type: "dice", number: 2, faces: 6},
      damageType: "fire",
      provenance: "spell-base"
    }],
    configuration: [{
      id: "casting-resource",
      type: ACTION_CHOICE_TYPES.RESOURCE,
      label: "Cast At",
      required: true,
      cost: {
        anyOf: [
          [{capability: "spell-slot.1", amount: 1}],
          [{capability: "spell-slot.2", amount: 1}],
          [{capability: "spell-slot.3", amount: 1}]
        ]
      },
      levelByResourceId: {
        "spell-slot.1": 1,
        "spell-slot.2": 2,
        "spell-slot.3": 3
      },
      effects: [{
        type: "scaleDamage",
        componentIds: ["burst"],
        levelChoiceId: "casting-resource",
        baseLevel: 1,
        dice: {number: 1, faces: 6}
      }]
    }]
  };
}

function conversionChoices() {
  return [
    {
      id: "enable-conversion",
      type: ACTION_CHOICE_TYPES.BOOLEAN,
      label: "Elemental Conversion",
      source: {type: "feature", slug: "elemental-conversion"},
      effects: [{
        type: "addCost",
        cost: {allOf: [{capability: "sorcery-point", amount: 1}]}
      }]
    },
    {
      id: "conversion-type",
      type: ACTION_CHOICE_TYPES.DAMAGE_TYPE,
      label: "Replacement Damage Type",
      required: true,
      dependsOn: {choiceId: "enable-conversion", equals: true},
      allowedDamageTypes: ["cold", "lightning"],
      source: {type: "feature", slug: "elemental-conversion"},
      effects: [{
        type: "replaceDamageType",
        componentIds: ["burst"],
        damageTypeChoiceId: "conversion-type"
      }]
    }
  ];
}

function attackFixture({sourceSystem=actorSystem(), targetHp=20, persistencePort=null}={}) {
  const actor = actorDocument("actor-source", {system: sourceSystem});
  const targetActor = actorDocument("actor-enemy", {system: targetActorSystem(targetHp, targetHp)});
  const target = {
    id: "enemy",
    actorId: "actor-enemy",
    actorRef: "Actor.actor-enemy",
    disposition: "enemy",
    defenses: {ac: {value: 12}}
  };
  return {
    actor,
    action: actionItem(attackDefinition()),
    targetActor,
    target,
    targetActors: {"actor:actor-enemy": targetActor, "Actor.actor-enemy": targetActor},
    persistencePort: persistencePort ?? createTestDocumentPersistenceAdapter()
  };
}

/** A Player who has not answered yet: their requests stay open (one their client fails is handed to the GM). */
function registerUnanswering(transport, coordinator) {
  transport.register(envelope => (envelope.messageType === MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST)
    ? {ok: true} : coordinator.handleEnvelope(envelope));
}

function users({activeGMId="gm-a", playerAActive=true, gmB=false}={}) {
  return [
    {id: "gm-a", active: activeGMId === "gm-a", isGM: true, isActiveGM: activeGMId === "gm-a"},
    ...(gmB ? [{id: "gm-b", active: activeGMId === "gm-b", isGM: true, isActiveGM: activeGMId === "gm-b"}] : []),
    {id: "player-a", active: playerAActive, isGM: false},
    {id: "player-b", active: true, isGM: false}
  ];
}

function createFixtureResolver(fixture, requestContext={}) {
  return ({intent}) => {
    assert.equal(intent.mutationPlans, undefined);
    assert.equal(intent.rollResults, undefined);
    return {
      ok: true,
      options: {
        actor: fixture.actor,
        action: fixture.action,
        source: {actorId: fixture.actor.id, actorRef: fixture.actor.uuid},
        targets: [fixture.target],
        targetActors: fixture.targetActors,
        attack: fixture.action.system.definition.attack ? {defense: {value: 12}} : null,
        durability: true,
        configurationContributions: requestContext.configurationContributions ?? [],
        persistencePort: fixture.persistencePort
      },
      services: {targetActors: fixture.targetActors},
      requestContext: {
        sourceControllerUserIds: ["player-a"],
        targetControllerUserIds: ["player-a"],
        ...requestContext
      }
    };
  };
}

function setupClients({
  userList=users(),
  activeGMUserId="gm-a",
  gmResolver=null,
  gmRollProviders=[],
  playerRollProviders=[],
  playerRollContext={},
  playerPromptPorts=[],
  allowGMRequestFallback=true
}={}) {
  const hub = createTestResolutionTransportHub({users: userList});
  const gmTransport = hub.createEndpoint({userId: activeGMUserId});
  const playerTransport = hub.createEndpoint({userId: "player-a"});
  const playerBTransport = hub.createEndpoint({userId: "player-b"});
  const gm = createMultiplayerActionCoordinator({
    userId: activeGMUserId,
    users: () => hub.userDirectory(),
    activeGMUserId,
    transport: gmTransport,
    actionIntentResolver: gmResolver,
    rollProviders: gmRollProviders,
    allowGMRequestFallback
  });
  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId,
    transport: playerTransport,
    rollProviders: playerRollProviders,
    rollContext: playerRollContext,
    promptPorts: playerPromptPorts
  });
  const playerB = createMultiplayerActionCoordinator({
    userId: "player-b",
    users: () => hub.userDirectory(),
    activeGMUserId,
    transport: playerBTransport
  });
  gm.register();
  player.register();
  playerB.register();
  return {hub, gm, player, playerB, transports: {gmTransport, playerTransport, playerBTransport}};
}

test("player action intent routes to active GM authority, remote attack roll, single commit, and sanitized result", async () => {
  const fixture = attackFixture();
  const {hub, gm, player} = setupClients({
    gmResolver: createFixtureResolver(fixture),
    playerRollProviders: [createTestRollProvider({result: {natural: 18, total: 18}})]
  });

  const declared = await player.declareActionIntent({
    intentId: "intent:attack",
    resolutionId: "resolution:socket-attack",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef],
    mutationPlans: [{type: "forged-client-plan"}],
    rollResults: [{requestId: "forged-roll"}]
  });
  const record = gm.getRecord("resolution:socket-attack");
  const result = player.getResult("resolution:socket-attack");

  assert.equal(declared.ok, true);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(fixture.targetActor.system.resources.health.value, 11);
  assert.equal(fixture.actor.system.resources.action.value, 0);
  assert.equal(fixture.persistencePort.operations.filter(operation => operation.type === "updateActor").length, 2);
  assert.equal(result.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(result.mutationPlans, undefined);
  assert.equal(result.rolls[0].rollResult.requestId, "request:resolution:socket-attack:attack-roll");
  assert.equal(hub.messages.some(message => message.messageType === MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST && message.recipientUserId === "player-a"), true);
  assert.equal(hub.messages.some(message => message.messageType === MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_RESULT), true);
});

test("a player's crafted intent reaches the authority without the authority's own run options", async () => {
  // runAuthorityAction's options: safe only while they stay off ACTION_INTENT_KEYS.
  const authorityOnly = {item: {uuid: "Actor.gm.Item.wand"}, ownUse: true, sourceEvent: {type: "turn.started"},
    initiatorUserId: "player-b", playerOf: "player-b", noCover: true, holdsActor: true, parentArea: {regionId: "web"}, coverFrom: "token-b"};
  const seen = [];
  const {transports} = setupClients({gmResolver: ({intent}) => {
    seen.push(intent);
    return {ok: false, reason: "captured"};
  }});
  const intent = {actorRef: "Actor.hero", actionRef: "Actor.hero.Item.strike", ...authorityOnly};
  // Sent past the player's own coordinator, which sanitizes too; the nested and the flat payload shape.
  for ( const [n, payload] of [{intent}, intent].entries() ) {
    await transports.playerTransport.send(createResolutionSocketEnvelope({messageType: MULTIPLAYER_MESSAGE_TYPES.ACTION_INTENT,
      senderUserId: "player-a", recipientUserId: "gm-a", resolutionId: `resolution:crafted-options:${n}`,
      payload: {intentId: `intent:crafted-options:${n}`, ...payload}}));
  }
  assert.equal(seen.length, 2, "both intents reached the authority's resolver");
  for ( const received of seen ) {
    assert.equal(received.actorRef, "Actor.hero");
    assert.deepEqual(Object.keys(authorityOnly).filter(key => key in received), []);
  }
});

test("authoritative stage failures project a bounded plain reason to the initiating Player", async () => {
  const fixture = attackFixture();
  fixture.action = actionItem({schemaVersion: 1, id: "action:invalid-target-system",
    targeting: {type: "single", required: true, count: 1}});
  // Invalid generic caller reproduces the validator failure without weakening the Foundry boundary.
  const longRef = `Scene.${"x".repeat(1400)}.Token.target.Actor.model`;
  fixture.targetActors = {[longRef]: {system: Object.create({runtimeOnly: true})}};
  const {gm, player, playerB} = setupClients({gmResolver: createFixtureResolver(fixture)});
  const declared = await player.declareActionIntent({actorRef: fixture.actor.uuid, actionRef: fixture.action.uuid});
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.FAILED);
  const stageReason = record.state.errors[0].reason;
  assert.match(stageReason, /input.durability.targetSystems.*must be plain JSON-serializable data/);
  assert.ok(stageReason.length > 1024);
  const failure = player.errors.find(e => e.envelope?.resolutionId === declared.resolutionId);
  assert.equal(failure.error.reason, stageReason.slice(0, 1024));
  assert.equal(failure.error.reason.length, 1024);
  assert.equal(failure.error.state, undefined);
  assert.equal(failure.error.errors, undefined);
  assert.equal(playerB.errors.length, 0);
  assert.equal(fixture.persistencePort.operations.length, 0);
});

test("configured action choice and damage roll are routed to the source controller and spend resources only at authority commit", async () => {
  const sourceSystem = spellcastingActorSystem();
  const fixture = attackFixture({sourceSystem});
  fixture.action = actionItem(scalingDefinition());
  const choices = {
    "casting-resource": {resourceId: "spell-slot.3"},
    "enable-conversion": true,
    "conversion-type": "lightning"
  };
  const {gm, player} = setupClients({
    gmResolver: createFixtureResolver(fixture, {configurationContributions: conversionChoices()}),
    playerPromptPorts: [createTestPromptAdapter({
      queue: [() => {
        assert.equal(sourceSystem.pools.find(pool => pool.id === "spell-slot.3").value, 1);
        assert.equal(sourceSystem.pools.find(pool => pool.id === "sorcery-point").value, 1);
        return {choices};
      }]
    })],
    playerRollProviders: [createTestRollProvider({result: {total: 14}})]
  });

  await player.declareActionIntent({
    intentId: "intent:scaling",
    resolutionId: "resolution:socket-scaling",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });
  const record = gm.getRecord("resolution:socket-scaling");

  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(record.state.results.preview.damage.components[0].formula, "4d6");
  assert.equal(record.state.results.preview.damage.components[0].damageType, "lightning");
  assert.equal(record.state.input.damage.components[0].amount, 14);
  assert.equal(fixture.targetActor.system.resources.health.value, 6);
  assert.equal(sourceSystem.pools.find(pool => pool.id === "spell-slot.3").value, 0);
  assert.equal(sourceSystem.pools.find(pool => pool.id === "sorcery-point").value, 0);
});

test("remote physical d20 rolls flow through RollProvider and resolve like digital results", async () => {
  const fixture = attackFixture();
  const {gm, player} = setupClients({
    gmResolver: createFixtureResolver(fixture),
    playerRollProviders: [createPhysicalDiceProvider()],
    playerRollContext: {physicalRolls: [{natural: 19, total: 19}]},
    playerPromptPorts: []
  });

  await player.declareActionIntent({
    intentId: "intent:physical",
    resolutionId: "resolution:physical-roll",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });

  const record = gm.getRecord("resolution:physical-roll");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(record.state.rollResults[0].rollResult.provenance.type, ROLL_PROVENANCE_TYPES.PHYSICAL);
});

test("a burst's saves go out together: the player rolls theirs while the GM types or rolls the monsters' in one window", async () => {
  const hub = createTestResolutionTransportHub({users: users()});
  const target = id => ({id, actorId: `actor-${id}`, tokenId: `token-${id}`, name: id, disposition: "enemy"});
  const batches = [];
  const window = {id: "batch-window", type: "test", canHandle: () => true,
    request: async () => ({ok: false, status: "failure", reason: "single prompt not expected"}),
    async requestBatch(requests) {
      batches.push({rows: requests.map(request => request.payload.targets[0].target.name),
        playerAsked: hub.messages.some(message => (message.messageType === MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST)
          && (message.recipientUserId === "player-a"))});
      return [{natural: 18, total: 18}, null];
    }};
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), promptPorts: [window],
    rollProviders: [createTestRollProvider({id: "foundry-digital", result: {natural: 3, total: 3}}), createPhysicalDiceProvider()],
    rollContext: {providerId: "physical-dice"},
    actionIntentResolver: () => ({ok: true, options: {
      actorSystem: actorSystem(), action: {id: "burst", type: "action", name: "Burst", system: {getActivationCost: actionCost}},
      source: {actorId: "actor-source"}, targets: [target("orc"), target("goblin"), target("goblin-2")],
      save: {saveKey: "dex", dc: {value: 10}},
      damage: {saveOutcomePolicy: {success: "half", failure: "full"}, components: [{id: "burst", amount: 10, damageType: "fire"}]}},
    requestContext: {sourceControllerUserIds: ["player-a"], targetControllerUserIdsByTargetRef: {orc: ["player-a"]}}})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"}), rollProviders: [createTestRollProvider({result: {natural: 15, total: 15}})]});
  gm.register();
  player.register();
  await player.declareActionIntent({intentId: "intent:burst", resolutionId: "resolution:burst", actorRef: "Actor.actor-source",
    actionRef: "Item.burst", targetRefs: ["orc", "goblin", "goblin-2"]});

  assert.deepEqual(batches, [{rows: ["goblin", "goblin-2"], playerAsked: true}],
    "one window for the GM's two saves, opened after the player's save went out");
  const state = gm.getRecord("resolution:burst").state;
  const outcomes = Object.fromEntries(state.results.saveResolution.results.map(entry => [entry.target.id, entry.success]));
  assert.deepEqual(outcomes, {orc: true, goblin: true, "goblin-2": false}, "typed 18, the player's 15, a rolled 3");
  const provenance = Object.fromEntries(state.rollResults.filter(entry => entry.type === "save-roll")
    .map(entry => [entry.targetKey, entry.rollResult.provenance.type]));
  assert.equal(provenance["token-goblin"], ROLL_PROVENANCE_TYPES.PHYSICAL, "the typed row keeps the physical dice");
  assert.notEqual(provenance["token-goblin-2"], ROLL_PROVENANCE_TYPES.PHYSICAL, "the empty row was rolled");
});

test("duplicate request responses and duplicate action intents do not commit twice", async () => {
  const fixture = attackFixture();
  const {hub, gm, player, transports} = setupClients({
    gmResolver: createFixtureResolver(fixture),
    playerRollProviders: [createTestRollProvider({result: {natural: 18, total: 18}})]
  });

  await player.declareActionIntent({
    intentId: "intent:dedupe",
    resolutionId: "resolution:dedupe",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });
  const responseEnvelope = hub.messages.find(message => message.messageType === MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE);
  const updateCount = fixture.persistencePort.operations.length;
  const hpAfterFirstCommit = fixture.targetActor.system.resources.health.value;

  await transports.playerTransport.send({
    ...responseEnvelope,
    messageId: "message:duplicate-response"
  });
  await player.declareActionIntent({
    intentId: "intent:dedupe",
    resolutionId: "resolution:dedupe",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });

  assert.equal(gm.getRecord("resolution:dedupe").state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(fixture.persistencePort.operations.length, updateCount);
  assert.equal(fixture.targetActor.system.resources.health.value, hpAfterFirstCommit);
});

test("wrong user, wrong request, and stale responses are rejected before resume", async () => {
  const fixture = attackFixture();
  const hub = createTestResolutionTransportHub({users: users()});
  const gmTransport = hub.createEndpoint({userId: "gm-a"});
  const playerTransport = hub.createEndpoint({userId: "player-a"});
  const playerBTransport = hub.createEndpoint({userId: "player-b"});
  const gm = createMultiplayerActionCoordinator({
    userId: "gm-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: gmTransport,
    actionIntentResolver: createFixtureResolver(fixture)
  });
  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: playerTransport
  });
  gm.register();
  registerUnanswering(playerTransport, player);

  await player.declareActionIntent({
    intentId: "intent:invalid-response",
    resolutionId: "resolution:invalid-response",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });
  const record = gm.getRecord("resolution:invalid-response");
  const request = record.state.pendingRequests[0];
  const provided = await executeRollRequest({
    request: request.payload.rollRequest,
    providers: [createTestRollProvider({result: {natural: 18, total: 18}})]
  });

  await playerBTransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
    senderUserId: "player-b",
    recipientUserId: "gm-a",
    resolutionId: record.resolutionId,
    requestId: request.id,
    payload: {
      response: {
        resolutionId: record.resolutionId,
        requestId: request.id,
        type: RESOLUTION_REQUEST_TYPES.ROLL,
        value: provided.result
      }
    }
  }));
  // An impossible result from its own chooser is refused back and the request stays open (it must not fail the Action).
  await playerTransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
    senderUserId: "player-a",
    recipientUserId: "gm-a",
    resolutionId: record.resolutionId,
    requestId: request.id,
    payload: {response: {resolutionId: record.resolutionId, requestId: request.id, type: RESOLUTION_REQUEST_TYPES.ROLL,
      value: {...provided.result, total: 999, natural: 999}}}
  }));
  assert.equal(gm.getRecord(record.resolutionId).state.pendingRequests.some(entry => entry.id === request.id), true, "still waiting");
  await playerTransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
    senderUserId: "player-a",
    recipientUserId: "gm-a",
    resolutionId: record.resolutionId,
    requestId: "request:missing",
    payload: {
      response: {
        resolutionId: record.resolutionId,
        requestId: "request:missing",
        type: RESOLUTION_REQUEST_TYPES.ROLL,
        value: provided.result
      }
    }
  }));
  await playerTransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
    senderUserId: "player-a",
    recipientUserId: "gm-a",
    resolutionId: record.resolutionId,
    requestId: request.id,
    payload: {
      response: {
        resolutionId: record.resolutionId,
        requestId: request.id,
        type: RESOLUTION_REQUEST_TYPES.ROLL,
        value: provided.result
      }
    }
  }));
  await playerTransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
    senderUserId: "player-a",
    recipientUserId: "gm-a",
    resolutionId: record.resolutionId,
    requestId: request.id,
    payload: {
      response: {
        resolutionId: record.resolutionId,
        requestId: request.id,
        type: RESOLUTION_REQUEST_TYPES.ROLL,
        value: provided.result
      }
    }
  }));

  assert.equal(gm.errors.some(entry => entry.error?.code === MULTIPLAYER_AUTHORITY_CODES.WRONG_USER), true);
  assert.equal(gm.errors.some(entry => entry.error?.code === MULTIPLAYER_AUTHORITY_CODES.REQUEST_NOT_PENDING), true);
  assert.equal(gm.getRecord(record.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(fixture.targetActor.system.resources.health.value, 11);
});

test("an Action's rolls are asked of whoever used it, a co-owner or the GM, whichever user id sorts first", async () => {
  // Who the attack roll is asked of: `acting` used it, player-a and player-b both control its creature.
  const askedFor = async ({acting=null, gmId="gm-a", authority=null, ownerIds=["player-a", "player-b"]}) => {
    const fixture = attackFixture();
    const hub = createTestResolutionTransportHub({users: [{id: gmId, active: true, isGM: true, isActiveGM: true},
      ...users().filter(user => !user.isGM)]});
    const gm = createMultiplayerActionCoordinator({userId: gmId, users: () => hub.userDirectory(), activeGMUserId: gmId,
      transport: hub.createEndpoint({userId: gmId}), rollProviders: [createTestRollProvider({result: {natural: 18, total: 18}})],
      actionIntentResolver: intent => {
        const resolved = createFixtureResolver(fixture, {sourceControllerUserIds: ownerIds})(intent);
        if ( authority ) resolved.options.attack = {...resolved.options.attack, authority};
        // As in play, where the reaction services know the acting creature's controllers too.
        resolved.services.reactions = {controllerUserIdsByActor: {[fixture.actor.uuid]: ownerIds}};
        return resolved;
      }});
    gm.register();
    const asked = [];
    const clients = {[gmId]: gm};
    for ( const userId of ["player-a", "player-b"] ) {
      const transport = hub.createEndpoint({userId});
      clients[userId] = createMultiplayerActionCoordinator({userId, users: () => hub.userDirectory(), activeGMUserId: gmId, transport});
      transport.register(envelope => {
        if ( envelope.messageType !== MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST ) return clients[userId].handleEnvelope(envelope);
        asked.push(userId);
        return {ok: true};
      });
    }
    if ( acting ) await clients[acting].declareActionIntent({intentId: "intent:own", resolutionId: "resolution:own",
      actorRef: fixture.actor.uuid, actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef]});
    else await gm.resolveAuthorityAction({resolutionId: "resolution:own",
      resolved: createFixtureResolver(fixture, {sourceControllerUserIds: ownerIds})({intent: {}})});
    if ( gm.getRecord("resolution:own").state.status === RESOLUTION_STATE_STATUS.COMPLETED ) asked.push(gmId);
    return asked;
  };
  assert.deepEqual(await askedFor({acting: "player-b"}), ["player-b"], "the co-owner who acted");
  assert.deepEqual(await askedFor({acting: "player-a"}), ["player-a"]);
  for ( const gmId of ["gm-a", "zz-gm"] ) {
    assert.deepEqual(await askedFor({acting: gmId, gmId}), [gmId], "the GM who acted for a player's creature");
    assert.deepEqual(await askedFor({acting: gmId, gmId, authority: {kind: "specific", userIds: ["player-a"]}}), ["player-a"],
      "another creature's own users are still asked");
  }
  assert.deepEqual(await askedFor({gmId: "zz-gm"}), ["player-a"], "an Action the authority starts asks its player");
});

test("disconnected chooser falls back only to GM when policy allows", async () => {
  const fixture = attackFixture();
  const fallback = setupClients({
    userList: users({playerAActive: false}),
    gmResolver: createFixtureResolver(fixture),
    gmRollProviders: [createTestRollProvider({result: {natural: 18, total: 18}})]
  });

  await fallback.player.declareActionIntent({
    intentId: "intent:fallback",
    resolutionId: "resolution:fallback",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });

  const unavailableFixture = attackFixture();
  const unavailable = setupClients({
    userList: users({playerAActive: false}),
    gmResolver: createFixtureResolver(unavailableFixture),
    allowGMRequestFallback: false
  });
  await unavailable.player.declareActionIntent({
    intentId: "intent:no-fallback",
    resolutionId: "resolution:no-fallback",
    actorRef: unavailableFixture.actor.uuid,
    actionRef: unavailableFixture.action.uuid,
    targetRefs: [unavailableFixture.target.actorRef]
  });

  assert.equal(fallback.gm.getRecord("resolution:fallback").state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(fixture.targetActor.system.resources.health.value, 11);
  assert.equal(unavailable.gm.errors.some(entry => entry.error?.code === MULTIPLAYER_AUTHORITY_CODES.REQUEST_AUTHORITY_UNAVAILABLE), true);
  assert.equal(unavailableFixture.targetActor.system.resources.health.value, 20);
});

test("no active GM allows owned local authority only when commit permission is proven", async () => {
  const userList = [{id: "player-a", active: true, isGM: false}];
  const fixture = attackFixture();
  const hub = createTestResolutionTransportHub({users: userList});
  const playerTransport = hub.createEndpoint({userId: "player-a"});
  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: null,
    transport: playerTransport,
    actionIntentResolver: createFixtureResolver(fixture),
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 18}})],
    allowLocalWithoutGM: true,
    canCommitLocally: true
  });
  player.register();

  const allowed = await player.declareActionIntent({
    intentId: "intent:local",
    resolutionId: "resolution:local-authority",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });
  const denied = await createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: null,
    transport: hub.createEndpoint({userId: "player-a-denied"}),
    actionIntentResolver: createFixtureResolver(attackFixture()),
    allowLocalWithoutGM: true,
    canCommitLocally: false
  }).declareActionIntent({
    intentId: "intent:denied",
    resolutionId: "resolution:denied",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });

  assert.equal(allowed.ok, true);
  assert.equal(player.getRecord("resolution:local-authority").state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE);
});

test("multiple active GM candidates still select exactly the designated active GM", async () => {
  const fixture = attackFixture();
  const userList = [
    {id: "gm-a", active: true, isGM: true, isActiveGM: false},
    {id: "gm-b", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ];
  const hub = createTestResolutionTransportHub({users: userList});
  const gmATransport = hub.createEndpoint({userId: "gm-a"});
  const gmBTransport = hub.createEndpoint({userId: "gm-b"});
  const playerTransport = hub.createEndpoint({userId: "player-a"});
  const gmA = createMultiplayerActionCoordinator({
    userId: "gm-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-b",
    transport: gmATransport,
    actionIntentResolver: createFixtureResolver(fixture),
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 18}})]
  });
  const gmB = createMultiplayerActionCoordinator({
    userId: "gm-b",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-b",
    transport: gmBTransport,
    actionIntentResolver: createFixtureResolver(fixture),
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 18}})]
  });
  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-b",
    transport: playerTransport,
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 18}})]
  });
  gmA.register();
  gmB.register();
  player.register();

  const declared = await player.declareActionIntent({
    intentId: "intent:gm-b",
    resolutionId: "resolution:gm-b",
    actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid,
    targetRefs: [fixture.target.actorRef]
  });

  assert.equal(declared.authorityUserId, "gm-b");
  assert.equal(gmA.getRecord("resolution:gm-b"), null);
  assert.equal(gmB.getRecord("resolution:gm-b").state.status, RESOLUTION_STATE_STATUS.COMPLETED);
});

test("socket envelopes reject non-plain data before transport", () => {
  const validation = validateResolutionSocketEnvelope({
    protocolVersion: 1,
    messageId: "message:bad",
    messageType: MULTIPLAYER_MESSAGE_TYPES.ACTION_INTENT,
    senderUserId: "player-a",
    recipientUserId: "gm-a",
    resolutionId: "resolution:bad",
    payload: {
      date: new Date()
    }
  });

  assert.equal(validation.ok, false);
  assert.equal(validation.code, MULTIPLAYER_AUTHORITY_CODES.NON_SERIALIZABLE_MESSAGE);
});

test("a Player's intent may not take an id the authority makes for itself (a death save's, a reaction child's)", async () => {
  const fixture = attackFixture();
  const hub = createTestResolutionTransportHub({users: users()});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), actionIntentResolver: createFixtureResolver(fixture)});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"})});
  gm.register();
  player.register();
  for ( const resolutionId of ["death-save:Actor.qa:1", "resolution:12"] ) {
    await player.declareActionIntent({intentId: `intent:${resolutionId}`, resolutionId, actorRef: fixture.actor.uuid,
      actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef]});
    assert.equal(gm.getRecord(resolutionId), null, resolutionId);
  }
});

test("a Player closing their prompt ends the Action on the authority, so their creature can act again", async () => {
  const fixture = attackFixture();
  const hub = createTestResolutionTransportHub({users: users()});
  const cancelled = [];
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), actionIntentResolver: createFixtureResolver(fixture),
    afterCancelled: event => cancelled.push(event)});
  const playerTransport = hub.createEndpoint({userId: "player-a"});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: playerTransport});
  gm.register();
  registerUnanswering(playerTransport, player);
  const declare = id => player.declareActionIntent({intentId: `intent:${id}`, resolutionId: `resolution:${id}`, actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef]});
  await declare("closed");
  const record = gm.getRecord("resolution:closed");
  assert.equal(record.state.pendingRequests.length > 0, true, "waiting on the Player's roll");
  await declare("refused");
  assert.equal(gm.getRecord("resolution:refused"), null, "one Action at a time");
  await playerTransport.send(createResolutionSocketEnvelope({messageType: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_ERROR, senderUserId: "player-a",
    recipientUserId: "gm-a", resolutionId: record.resolutionId, requestId: record.state.pendingRequests[0].id,
    payload: {code: "PROMPT_CANCELLED", reason: "closed"}}));
  assert.equal(gm.getRecord("resolution:closed").state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  // Its afterCancelled hears it was a user's own Action (`used`), as afterCompleted does (a countered cast's action.cast).
  assert.deepEqual(cancelled.map(event => [event.resolutionId, event.used]), [["resolution:closed", true]]);
  await declare("again");
  assert.notEqual(gm.getRecord("resolution:again"), null, "it may act again");
});

test("a creature is held until the work its completed Action's afterCompleted waits for (holdUntil) has settled (Q27)", async () => {
  const fixture = attackFixture();
  const hub = createTestResolutionTransportHub({users: users()});
  let release;
  let holdUntil = new Promise(resolve => { release = resolve; });
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), rollProviders: [createTestRollProvider({result: {natural: 15, total: 15}})],
    actionIntentResolver: createFixtureResolver(fixture, {sourceControllerUserIds: ["gm-a"], targetControllerUserIds: ["gm-a"]}),
    afterCompleted: () => (holdUntil ? {holdUntil} : undefined)});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"})});
  gm.register();
  player.register();
  const declare = id => player.declareActionIntent({intentId: `intent:${id}`, resolutionId: `resolution:${id}`, actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef]});
  await declare("first");
  assert.equal(gm.getRecord("resolution:first").state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  await declare("held");
  assert.equal(gm.getRecord("resolution:held"), null, "completed, but held until that work settles");
  const settled = holdUntil;
  holdUntil = null;
  release();
  await settled;
  await declare("after");
  assert.notEqual(gm.getRecord("resolution:after"), null, "then it acts again");
});

test("an authority Action that holds its creature (a drawn ray) blocks that creature's next Action until its follow-ups are written, never its move; one that does not (an area's tick) blocks nothing (Q27, Q98 (d))", async () => {
  for ( const holdsActor of [true, false] ) {
    const fixture = attackFixture();
    const hub = createTestResolutionTransportHub({users: users()});
    let entered, release;
    const inFollowUp = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
      transport: hub.createEndpoint({userId: "gm-a"}), actionIntentResolver: createFixtureResolver(fixture),
      rollProviders: [createTestRollProvider({result: {natural: 15, total: 15}})],
      afterCompleted: async event => { if ( event.resolutionId.includes(":use:") ) { entered(); await gate; } }});
    const playerTransport = hub.createEndpoint({userId: "player-a"});
    const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
      transport: playerTransport});
    gm.register();
    registerUnanswering(playerTransport, player);
    const declare = (id, extra={}) => player.declareActionIntent({intentId: `intent:${id}`, resolutionId: `resolution:${id}`,
      actorRef: fixture.actor.uuid, actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef], ...extra});
    // Its creature resolved again by uuid: another instance of the same creature (a synthetic Token Actor's).
    const resolved = createFixtureResolver(fixture)({intent: {}});
    resolved.options.actor = Object.assign(Object.create(Object.getPrototypeOf(fixture.actor)), fixture.actor);
    // On behalf of the Player whose Action it is part of, who rolls for it.
    await gm.resolveAuthorityAction({resolutionId: "resolution:ray:use:action:ray", resolved, holdsActor, initiatorUserId: "player-a"});
    assert.equal(gm.getRecord("resolution:ray:use:action:ray").state.pendingRequests.length > 0, true, "waiting on the Player's roll");
    await declare("next");
    assert.equal(gm.getRecord("resolution:next") === null, holdsActor, `holdsActor ${holdsActor}`);
    if ( !holdsActor ) continue;
    await declare("move", {resolutionKind: "movement"});
    assert.notEqual(gm.getRecord("resolution:move"), null, "a move is not held by an Action");
    await declare("move-again", {resolutionKind: "movement"});
    assert.equal(gm.getRecord("resolution:move-again"), null, "but waits for its other move");
    await gm.cancelResolution("resolution:move");
    // A crafted envelope naming a move beside the Action intent it carries is judged as the Action it is routed as.
    await playerTransport.send(createResolutionSocketEnvelope({messageType: MULTIPLAYER_MESSAGE_TYPES.ACTION_INTENT,
      senderUserId: "player-a", recipientUserId: "gm-a", resolutionId: "resolution:crafted", payload: {resolutionKind: "movement",
        intentId: "intent:crafted", resolutionId: "resolution:crafted",
        intent: {actorRef: fixture.actor.uuid, actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef]}}}));
    assert.equal(gm.getRecord("resolution:crafted"), null, "a crafted move is still an Action, held");
    // The GM answers the ray's roll: it completes, and holds its creature until its follow-ups are written.
    const answering = gm.answerForUsers("resolution:ray:use:action:ray");
    await inFollowUp;
    assert.equal(gm.getRecord("resolution:ray:use:action:ray").state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    await declare("following");
    assert.equal(gm.getRecord("resolution:following"), null, "held while the ray's follow-ups are written");
    release();
    await answering;
    await declare("freed");
    assert.notEqual(gm.getRecord("resolution:freed"), null, "then its creature acts again");
  }
});

test("the authority's own physical roll the rules reject is asked again, so a follow-up it starts is not lost", async () => {
  const fixture = attackFixture();
  fixture.action = actionItem({...attackDefinition(), id: "action:ray", label: "Ray", costs: {allOf: []}, attack: undefined,
    damage: [{id: "ray", expression: {type: "dice", number: 4, faces: 6}, damageType: "necrotic"}]});
  const hub = createTestResolutionTransportHub({users: users()});
  const asked = [];
  const notified = [];
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), rollProviders: [createPhysicalDiceProvider()],
    promptPorts: [createTestPromptAdapter({queue: [3, 14].map(total => request => { asked.push(request.id); return {total}; })})],
    notify: event => notified.push(event)});
  gm.register();
  const resolved = createFixtureResolver(fixture, {sourceControllerUserIds: ["gm-a"], targetControllerUserIds: ["gm-a"]})({intent: {}});
  let completed = null;
  await gm.resolveAuthorityAction({resolutionId: "resolution:ray:use:action:ray", resolved, onComplete: ({state}) => { completed = state; }});

  assert.equal(asked.length, 2, "the 3 on 4d6 is asked for again");
  assert.deepEqual(notified.map(event => [event.type, event.error.code, event.error.resolutionId]),
    [["answer-rejected", "INVALID_MANUAL_RESULT", "resolution:ray:use:action:ray"]], "the GM is told why");
  assert.equal(completed?.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(fixture.targetActor.system.resources.health.value, 6, "the second entry, 14, is dealt");
});

test("the authority's rejected entry is not asked again once the GM has cancelled that Action", async () => {
  const fixture = attackFixture();
  fixture.action = actionItem({...attackDefinition(), id: "action:ray", label: "Ray", costs: {allOf: []}, attack: undefined,
    damage: [{id: "ray", expression: {type: "dice", number: 4, faces: 6}, damageType: "necrotic"}]});
  const hub = createTestResolutionTransportHub({users: users()});
  const asked = [];
  const notified = [];
  let gm = null;
  // The GM cancels while their own prompt is open, then types an impossible total into it.
  const cancelThenMistype = request => { asked.push(request.id); gm.cancelResolution("resolution:ray"); return {total: 3}; };
  gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), rollProviders: [createPhysicalDiceProvider()],
    promptPorts: [createTestPromptAdapter({queue: [cancelThenMistype, () => ({total: 14})]})],
    notify: event => notified.push(event)});
  gm.register();
  const resolved = createFixtureResolver(fixture, {sourceControllerUserIds: ["gm-a"], targetControllerUserIds: ["gm-a"]})({intent: {}});
  const result = await gm.resolveAuthorityAction({resolutionId: "resolution:ray", resolved});

  assert.equal(asked.length, 1, "a cancelled Action asks for nothing more");
  assert.equal(notified.some(event => event.type === "answer-rejected"), false, "nor tells the GM to enter it again");
  assert.equal(result.code, MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_CANCELLED_BY_GM);
  assert.equal(fixture.targetActor.system.resources.health.value, 20, "nothing is dealt");
});

test("the GM's cancel closes their own open prompt for that Action, as it closes a Player's", async () => {
  const fixture = attackFixture();
  fixture.action = actionItem({...attackDefinition(), id: "action:ray", label: "Ray", costs: {allOf: []}, attack: undefined,
    damage: [{id: "ray", expression: {type: "dice", number: 4, faces: 6}, damageType: "necrotic"}]});
  const hub = createTestResolutionTransportHub({users: users()});
  let gm = null;
  let closed = false;
  // The GM cancels while their physical-dice window is open; the window answers only when closed (or, before the fix,
  // once the cancel has finished, standing in for the GM closing it by hand).
  const DialogV2 = {input(options) {
    return new Promise(resolve => {
      options.render(null, {close() { closed = true; resolve(null); }});
      gm.cancelResolution("resolution:ray").then(() => resolve(null));
    });
  }};
  gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), rollProviders: [createPhysicalDiceProvider()],
    promptPorts: [createFoundryV14PromptAdapter({DialogV2})],
    // The runtime's notify: a withdrawn request's prompt is closed (notifyMultiplayerFailure).
    notify: event => event.error?.code === MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_CANCELLED_BY_GM
      && closeFoundryPrompt({resolutionId: event.envelope?.resolutionId, requestId: event.envelope?.requestId})});
  gm.register();
  const resolved = createFixtureResolver(fixture, {sourceControllerUserIds: ["gm-a"], targetControllerUserIds: ["gm-a"]})({intent: {}});
  const result = await gm.resolveAuthorityAction({resolutionId: "resolution:ray", resolved});

  assert.equal(closed, true, "the cancel closed the GM's own window");
  assert.equal(result.code, MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_CANCELLED_BY_GM);
  assert.equal(fixture.targetActor.system.resources.health.value, 20, "nothing is dealt");
});

test("the batch-saves window is open under each save's request, so a cancel withdrawing one closes it", async () => {
  const save = id => ({id, resolutionId: "resolution:burst", type: RESOLUTION_REQUEST_TYPES.ROLL,
    payload: {rollKind: "save", targets: [{id, target: {name: id}}]}});
  let closed = false;
  const DialogV2 = {input: options => new Promise(resolve => {
    options.render(null, {close() { closed = true; resolve(null); }});
    assert.equal(closeFoundryPrompt({resolutionId: "resolution:burst", requestId: "save:goblin"}), true);
  })};
  const rows = await createFoundryV14PromptAdapter({DialogV2}).requestBatch([save("save:orc"), save("save:goblin")], {isGM: true});
  assert.deepEqual([closed, rows], [true, null], "closed, the window answers nothing");
  assert.equal(closeFoundryPrompt({resolutionId: "resolution:burst", requestId: "save:orc"}), false, "and is no longer open");
});

test("a late cancel or failure for a request already answered leaves the Action running", async () => {
  const fixture = attackFixture();
  // Rolled damage, so the Player is asked again after the attack.
  fixture.action.system.definition.damage[0].expression = {type: "dice", number: 1, faces: 8};
  const hub = createTestResolutionTransportHub({users: users()});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), actionIntentResolver: createFixtureResolver(fixture)});
  const playerTransport = hub.createEndpoint({userId: "player-a"});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: playerTransport});
  gm.register();
  registerUnanswering(playerTransport, player);
  await player.declareActionIntent({intentId: "intent:late", resolutionId: "resolution:late", actorRef: fixture.actor.uuid,
    actionRef: fixture.action.uuid, targetRefs: [fixture.target.actorRef]});
  const record = gm.getRecord("resolution:late");
  const attack = record.state.pendingRequests[0];
  const provided = await executeRollRequest({request: attack.payload.rollRequest,
    providers: [createTestRollProvider({result: {natural: 18, total: 18}})]});
  await playerTransport.send(createResolutionSocketEnvelope({messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
    senderUserId: "player-a", recipientUserId: "gm-a", resolutionId: record.resolutionId, requestId: attack.id,
    payload: {response: {resolutionId: record.resolutionId, requestId: attack.id, type: RESOLUTION_REQUEST_TYPES.ROLL,
      value: provided.result}}}));
  const waiting = gm.getRecord("resolution:late").state;
  assert.equal(waiting.pendingRequests.some(entry => entry.id === attack.id), false, "the attack roll was answered");
  assert.equal(waiting.pendingRequests.length > 0, true, "the damage roll waits");
  for ( const code of ["PROMPT_CANCELLED", "PROMPT_FAILED"] ) {
    await playerTransport.send(createResolutionSocketEnvelope({messageType: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_ERROR,
      senderUserId: "player-a", recipientUserId: "gm-a", resolutionId: record.resolutionId, requestId: attack.id,
      payload: {code, reason: "a second dialog closed"}}));
  }
  const after = gm.getRecord("resolution:late").state;
  assert.equal(after.status, waiting.status, "neither ends nor reroutes the Action");
  assert.deepEqual(gm.waitingRequests().map(entry => entry.userId), ["player-a"], "the damage roll is still the Player's");
});
