import {test} from "node:test";
import assert from "node:assert/strict";
import {
  ECONOMY_CAPABILITIES,
  createBuiltinEconomyResource
} from "../module/helpers/action-economy.mjs";
import {
  AUTOMATION_CODES,
  AUTOMATION_EVENT_PHASES,
  AUTOMATION_EVENT_TYPES,
  createAutomationEvent,
  createReactionTrigger
} from "../module/helpers/automation-events.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  MULTIPLAYER_MESSAGE_TYPES,
  createResolutionSocketEnvelope
} from "../module/helpers/multiplayer-authority.mjs";
import {
  RESOLUTION_PIPELINE_CODES,
  RESOLUTION_REQUEST_TYPES,
  RESOLUTION_STATE_STATUS,
  completeResolutionStage,
  createResolutionPipelineStage,
  createResolutionState,
  resumeResolutionPipeline,
  runResolutionPipeline,
  updateResolutionState,
  validateResolutionStateSerializable
} from "../module/helpers/resolution-state.mjs";
import {createTestDocumentPersistenceAdapter} from "../module/adapters/test-persistence-adapter.mjs";
import {createTestPromptAdapter} from "../module/adapters/test-prompt-adapter.mjs";
import {createFoundryV14PromptAdapter} from "../module/adapters/foundry-v14-prompt-adapter.mjs";
import {coordinateResolutionPrompt} from "../module/resolvers/choice-coordinator.mjs";
import {createTestResolutionTransportHub} from "../module/adapters/test-resolution-transport.mjs";
import {resolveAttackTargets} from "../module/resolvers/attack-resolver.mjs";
import {
  createActionResolutionState,
  executeStagedActionResolution
} from "../module/resolvers/action-pipeline-resolver.mjs";
import {createMultiplayerActionCoordinator} from "../module/resolvers/multiplayer-action-coordinator.mjs";
import {
  REACTION_CHOICE_DECISIONS,
  REACTION_PARENT_DIRECTIVES,
  REACTION_RESOLVER_CODES,
  REACTION_WINDOW_STATUS,
  REACTION_WINDOW_TIMINGS,
  completeReactionChildResolution,
  createReactionChildResolution,
  createReactionWindowStage,
  discoverReactionCandidates,
  planReactionWindow,
  resolveReactionChoiceResponse
} from "../module/resolvers/reaction-resolver.mjs";

function parentState(overrides={}) {
  return createResolutionState({
    id: "resolution:parent",
    status: RESOLUTION_STATE_STATUS.RUNNING,
    currentStageId: "action.attack-outcome",
    source: {actorId: "attacker", actorRef: "actor:attacker"},
    actionDefinition: {
      id: "action:parent-attack",
      label: "Parent Attack"
    },
    targets: [{id: "defender", actorId: "defender"}],
    results: {
      attackResolution: resolveAttackTargets({
        roll: {total: 18, die: 13},
        targets: [{id: "defender", actorId: "defender", defenses: {ac: {value: 16}}}]
      })
    },
    ...overrides
  });
}

function hitEvent(actorId="defender") {
  return createAutomationEvent({
    id: "event:preliminary-hit",
    type: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: {actorId: "attacker"},
    targets: [{actorId}],
    tags: ["weapon-attack"],
    data: {
      outcome: "hit",
      attackTotal: 18,
      defenseValue: 16
    }
  });
}

function declaredEvent() {
  return createAutomationEvent({
    id: "event:declared",
    type: AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: {actorId: "caster"},
    tags: ["spell"]
  });
}

function reactionActionDefinition({
  id="action:reactive-guard",
  label="Reactive Guard",
  cost={allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}
}={}) {
  return {
    schemaVersion: 1,
    id,
    label,
    costs: cost
  };
}

function actionItem(definition) {
  return {
    id: definition.id,
    type: "action",
    name: definition.label,
    system: {definition}
  };
}

function actorSystem({reaction=1, action=1}={}) {
  return {
    resources: {
      action: {value: action, max: 1},
      bonus: {value: 1, max: 1},
      reaction: {value: reaction, max: 1},
      movement: {value: 30, max: 30}
    },
    pools: []
  };
}

function actorDocument(id, system=actorSystem()) {
  return {
    id,
    uuid: `Actor.${id}`,
    name: id,
    type: "character",
    system
  };
}

function reactionTrigger({
  id="trigger:reactive-guard",
  actorId="defender",
  action=reactionActionDefinition(),
  priority=10,
  predicate=null
}={}) {
  return createReactionTrigger({
    id,
    event: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    match: {
      phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
      targetActorId: actorId
    },
    actorId,
    actionId: action.id,
    actionRef: action.id,
    action,
    predicate,
    priority,
    metadata: {
      source: {type: "feature", slug: id}
    }
  });
}

function reactionResources(current=1) {
  return [createBuiltinEconomyResource("economy.reaction", {current, maximum: 1})];
}

function responseFor(request, value) {
  return {
    resolutionId: request.resolutionId,
    requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.REACTION_CHOICE,
    value
  };
}

test("ReactionResolver discovers matching Trigger RuleElements as ordered candidates without mutation", () => {
  const event = hitEvent();
  const action = reactionActionDefinition();
  const resources = reactionResources();
  const trigger = reactionTrigger({
    action,
    predicate: {equals: {path: "event.data.outcome", value: "hit"}}
  });
  const rejectedTrigger = reactionTrigger({
    id: "trigger:too-late",
    action: reactionActionDefinition({id: "action:late"}),
    predicate: {equals: {path: "event.data.outcome", value: "miss"}}
  });
  const before = JSON.stringify(resources);
  const result = discoverReactionCandidates({
    event,
    triggers: [rejectedTrigger, trigger],
    resourcesByActor: {defender: resources},
    controllerUserIdsByActor: {defender: ["player-b"]}
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.candidates.map(candidate => candidate.id), [
    "reaction-candidate:trigger:reactive-guard:defender:action:reactive-guard:event:preliminary-hit"
  ]);
  assert.equal(result.candidates[0].actionDefinition.id, action.id);
  assert.equal(result.candidates[0].chooser.kind, "specific");
  assert.equal(result.candidates[0].chooser.userId, "player-b");
  assert.equal(result.candidates[0].selectedPaymentOption.resources[0].resourceId, "economy.reaction");
  assert.equal(result.candidates[0].provenance.source.slug, "trigger:reactive-guard");
  assert.equal(result.rejected.find(entry => entry.triggerId === "trigger:too-late").code, AUTOMATION_CODES.PREDICATE_FAILED);
  assert.equal(JSON.stringify(resources), before);
});

test("ReactionResolver reports spent reaction resources as unavailable through Action Economy", () => {
  const result = discoverReactionCandidates({
    event: hitEvent(),
    triggers: [reactionTrigger()],
    resourcesByActor: {defender: reactionResources(0)}
  });

  assert.equal(result.candidates.length, 0);
  assert.equal(result.rejected.find(entry => entry.triggerId === "trigger:reactive-guard").code, AUTOMATION_CODES.REACTION_UNAVAILABLE);
});

test("ReactionResolver opens serializable reaction-choice requests and closes zero-candidate windows", () => {
  const waiting = planReactionWindow({
    parentState: parentState(),
    event: hitEvent(),
    timing: REACTION_WINDOW_TIMINGS.AFTER_OUTCOME,
    stageId: "reaction.after-outcome",
    triggers: [reactionTrigger()],
    resourcesByActor: {defender: reactionResources()},
    controllerUserIdsByActor: {defender: ["player-b"]}
  });
  const closed = planReactionWindow({
    parentState: parentState({id: "resolution:quiet"}),
    event: hitEvent(),
    timing: REACTION_WINDOW_TIMINGS.AFTER_OUTCOME,
    triggers: [],
    resourcesByActor: {defender: reactionResources()}
  });

  assert.equal(waiting.waiting, true);
  assert.equal(waiting.state.status, RESOLUTION_STATE_STATUS.AWAITING_CHOICE);
  assert.equal(waiting.state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.REACTION_CHOICE);
  assert.equal(waiting.state.pendingRequests[0].chooser.userId, "player-b");
  assert.equal(waiting.state.pendingRequests[0].payload.candidates[0].actionDefinition, undefined);
  assert.equal(waiting.state.metadata.reactionWindows[0].status, REACTION_WINDOW_STATUS.WAITING);
  assert.equal(validateResolutionStateSerializable(waiting.state).ok, true);
  assert.equal(closed.waiting, false);
  assert.equal(closed.code, REACTION_RESOLVER_CODES.NO_CANDIDATES);
  assert.equal(closed.state.metadata.reactionWindows[0].status, REACTION_WINDOW_STATUS.CLOSED);
});

test("a reaction's request says what happened in one line: its source's and one target's public names, by the event it answers", () => {
  const archer = {actorId: "archer", name: "QA8 Archer"};
  const ward = {actorId: "defender", name: "QA8 Ward"};
  const line = ({type, phase=AUTOMATION_EVENT_PHASES.INTERRUPT, source=archer, targets=[ward], tags=[], data={}}) => {
    const trigger = createReactionTrigger({id: "trigger:line", event: type, match: {phase}, actorId: "defender",
      actionId: "action:reactive-guard", actionRef: "action:reactive-guard", action: reactionActionDefinition()});
    const planned = planReactionWindow({parentState: parentState(), event: createAutomationEvent({id: `event:${type}`, type, phase, source,
      targets, tags, data}), timing: REACTION_WINDOW_TIMINGS.AFTER_OUTCOME, triggers: [trigger], resourcesByActor: {defender: reactionResources()}});
    const {label, labelData} = planned.state.pendingRequests[0].payload;
    return [label.replace("WILDPATH.REACTIONS.Event.", ""), labelData];
  };
  const named = {name: "QA8 Archer", target: "QA8 Ward"};
  // Q50: a Disadvantage reaction answers before the roll; Q48: Arrow-Catching Shield after the hit, before its damage.
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.ACTION_DECLARED, data: {attacks: true}}), ["AttackTo", named]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.ACTION_DECLARED, data: {action: {name: "Fireball"}}}),
    ["Use", {name: "QA8 Archer", action: "Fireball"}]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.ATTACK_HIT}), ["HitTo", named]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.ATTACK_MISS}), ["MissTo", named]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED, phase: AUTOMATION_EVENT_PHASES.BEFORE, tags: ["hit", "ranged"]}),
    ["HitTo", named], "a hit's damage about to land reads as the hit");
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED, phase: AUTOMATION_EVENT_PHASES.BEFORE}), ["DamageComingTo", named]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED}), ["DamagedTo", named]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.PUSH_APPLIED, phase: AUTOMATION_EVENT_PHASES.BEFORE, tags: ["pull"]}), ["PullTo", named]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.CHECK_SUCCEEDED}), ["Check", {name: "QA8 Archer"}]);
  // A hidden (unnamed) source is "A creature"; with several targets, or an unnamed one, none is named.
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.ATTACK_HIT, source: {actorId: "archer"}, targets: [ward, {actorId: "defender-2", name: "Ally"}]}),
    ["Hit", {name: "WILDPATH.REACTIONS.Event.Someone"}]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.ATTACK_HIT, targets: [{actorId: "defender"}]}), ["Hit", {name: "QA8 Archer"}]);
  assert.deepEqual(line({type: AUTOMATION_EVENT_TYPES.TURN_STARTED}), ["Default", undefined], "any other event asks plainly");
});

test("ReactionResolver offers multiple reactors in deterministic order and advances after decline", () => {
  const alphaTrigger = reactionTrigger({
    id: "trigger:alpha",
    actorId: "alpha",
    action: reactionActionDefinition({id: "action:alpha"})
  });
  const betaTrigger = reactionTrigger({
    id: "trigger:beta",
    actorId: "beta",
    action: reactionActionDefinition({id: "action:beta"})
  });
  const event = createAutomationEvent({
    id: "event:multi",
    type: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    targets: [{actorId: "alpha"}, {actorId: "beta"}]
  });
  const first = planReactionWindow({
    parentState: parentState({id: "resolution:multi"}),
    event,
    triggers: [betaTrigger, alphaTrigger],
    resourcesByActor: {alpha: reactionResources(), beta: reactionResources()},
    controllerUserIdsByActor: {alpha: ["player-a"], beta: ["player-b"]},
    ordering: {initiativeActorIds: ["alpha", "beta"]}
  });
  const declined = resolveReactionChoiceResponse({
    state: first.state,
    response: responseFor(first.request, {decision: REACTION_CHOICE_DECISIONS.DECLINE}),
    event,
    triggers: [betaTrigger, alphaTrigger],
    resourcesByActor: {alpha: reactionResources(), beta: reactionResources()},
    controllerUserIdsByActor: {alpha: ["player-a"], beta: ["player-b"]},
    ordering: {initiativeActorIds: ["alpha", "beta"]}
  });

  assert.deepEqual(first.request.payload.candidates.map(candidate => candidate.reactor.actorId), ["alpha"]);
  assert.equal(declined.waiting, true);
  assert.deepEqual(declined.request.payload.candidates.map(candidate => candidate.reactor.actorId), ["beta"]);
  assert.equal(declined.state.metadata.reactionWindows[0].declinedCandidateIds.length, 1);
});

for ( const decision of ["use", "decline"] ) test(`Foundry prompt through ChoiceCoordinator preserves ${decision} for a non-movement reaction`, async () => {
  const stages = [createReactionWindowStage({id: "reaction.after-outcome", event: hitEvent(),
    discovery: {triggers: [reactionTrigger()], resourcesByActor: {defender: reactionResources()},
      controllerUserIdsByActor: {defender: ["player-b"]}}})];
  const waiting = runResolutionPipeline({state: parentState(), stages});
  const request = waiting.state.pendingRequests[0];
  const candidateId = request.payload.options[0].id;
  const result = await coordinateResolutionPrompt({state: waiting.state, stages,
    context: {currentUserId: "player-b"},
    promptPorts: [createFoundryV14PromptAdapter({DialogV2: {async input() {
      return new Map([["choice:choice", decision === "use" ? candidateId : "decline"]]);
    }}})]});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.response.value, decision === "use" ? {decision, candidateId} : {decision});
  if ( decision === "use" ) {
    assert.equal(result.state.status, RESOLUTION_STATE_STATUS.PAUSED);
    const child = result.state.metadata.activeChildResolution;
    assert.ok(child, "A visible candidate selection must create a child ResolutionState.");
    assert.equal(child.parentId, waiting.state.id);
    assert.equal(child.relationship, "reaction");
    assert.equal(child.actionDefinition.id, "action:reactive-guard");
  } else {
    assert.equal(result.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    assert.equal(result.state.metadata.activeChildResolution, undefined);
    assert.equal(result.state.metadata.reactionWindows[0].childResolutionIds.length, 0);
  }
});

test("ReactionWindowStage pauses parent resolution and resumes after a decline", () => {
  let finalizationRuns = 0;
  const stages = [
    createReactionWindowStage({
      id: "reaction.after-outcome",
      timing: REACTION_WINDOW_TIMINGS.AFTER_OUTCOME,
      event: hitEvent(),
      discovery: {
        triggers: [reactionTrigger()],
        resourcesByActor: {defender: reactionResources()},
        controllerUserIdsByActor: {defender: ["player-b"]}
      }
    }),
    createResolutionPipelineStage({
      id: "action.finalization",
      run(state) {
        finalizationRuns += 1;
        return completeResolutionStage({state});
      }
    })
  ];
  const waiting = runResolutionPipeline({
    state: parentState({id: "resolution:stage"}),
    stages
  });
  const resumed = resumeResolutionPipeline({
    state: waiting.state,
    stages,
    response: {
      resolutionId: "resolution:stage",
      requestId: waiting.state.pendingRequests[0].id,
      type: RESOLUTION_REQUEST_TYPES.REACTION_CHOICE,
      value: {decision: REACTION_CHOICE_DECISIONS.DECLINE}
    }
  });

  assert.equal(waiting.state.status, RESOLUTION_STATE_STATUS.AWAITING_CHOICE);
  assert.equal(waiting.state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.REACTION_CHOICE);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(finalizationRuns, 1);
  assert.equal(resumed.state.metadata.reactionWindows[0].status, REACTION_WINDOW_STATUS.CLOSED);
});

test("ReactionWindowStage advances multiple decline prompts without replaying earlier responses", () => {
  let finalizationRuns = 0;
  const event = createAutomationEvent({
    id: "event:multi-stage",
    type: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    targets: [{actorId: "alpha"}, {actorId: "beta"}]
  });
  const alphaTrigger = reactionTrigger({
    id: "trigger:alpha-stage",
    actorId: "alpha",
    action: reactionActionDefinition({id: "action:alpha-stage"})
  });
  const betaTrigger = reactionTrigger({
    id: "trigger:beta-stage",
    actorId: "beta",
    action: reactionActionDefinition({id: "action:beta-stage"})
  });
  const stages = [
    createReactionWindowStage({
      id: "reaction.after-outcome",
      timing: REACTION_WINDOW_TIMINGS.AFTER_OUTCOME,
      event,
      discovery: {
        triggers: [betaTrigger, alphaTrigger],
        resourcesByActor: {alpha: reactionResources(), beta: reactionResources()},
        controllerUserIdsByActor: {alpha: ["player-a"], beta: ["player-b"]},
        ordering: {initiativeActorIds: ["alpha", "beta"]}
      }
    }),
    createResolutionPipelineStage({
      id: "action.finalization",
      run(state) {
        finalizationRuns += 1;
        return completeResolutionStage({state});
      }
    })
  ];
  const waitingFirst = runResolutionPipeline({
    state: parentState({id: "resolution:stage-multi"}),
    stages
  });
  const firstRequest = waitingFirst.state.pendingRequests[0];
  const waitingSecond = resumeResolutionPipeline({
    state: waitingFirst.state,
    stages,
    response: {
      resolutionId: "resolution:stage-multi",
      requestId: firstRequest.id,
      type: RESOLUTION_REQUEST_TYPES.REACTION_CHOICE,
      value: {decision: REACTION_CHOICE_DECISIONS.DECLINE}
    }
  });
  const secondRequest = waitingSecond.state.pendingRequests[0];
  const completed = resumeResolutionPipeline({
    state: waitingSecond.state,
    stages,
    response: {
      resolutionId: "resolution:stage-multi",
      requestId: secondRequest.id,
      type: RESOLUTION_REQUEST_TYPES.REACTION_CHOICE,
      value: {decision: REACTION_CHOICE_DECISIONS.DECLINE}
    }
  });

  assert.equal(waitingFirst.state.pendingRequests[0].payload.candidates[0].reactor.actorId, "alpha");
  assert.equal(waitingSecond.state.status, RESOLUTION_STATE_STATUS.AWAITING_CHOICE);
  assert.notEqual(secondRequest.id, firstRequest.id);
  assert.equal(secondRequest.payload.candidates[0].reactor.actorId, "beta");
  assert.equal(completed.ok, true);
  assert.equal(completed.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(completed.state.metadata.reactionWindows[0].declinedCandidateIds.length, 2);
  assert.equal(finalizationRuns, 1);
});

test("ReactionResolver creates normal child action states and parent remains paused while child is active", async () => {
  const defenderSystem = actorSystem({reaction: 1});
  const defender = actorDocument("defender", defenderSystem);
  const persistencePort = createTestDocumentPersistenceAdapter({actors: {"Actor.defender": defender}});
  const action = reactionActionDefinition();
  const waiting = planReactionWindow({
    parentState: parentState(),
    event: hitEvent(),
    triggers: [reactionTrigger({action})],
    resourcesByActor: {defender: reactionResources()},
    controllerUserIdsByActor: {defender: ["player-b"]}
  });
  const selected = resolveReactionChoiceResponse({
    state: waiting.state,
    response: responseFor(waiting.request, {
      decision: REACTION_CHOICE_DECISIONS.USE,
      candidateId: waiting.request.payload.candidates[0].id
    }),
    childResolutionId: "resolution:reaction-child",
    createChildState({candidate, baseChildState}) {
      return createActionResolutionState({
        id: baseChildState.id,
        parentId: baseChildState.parentId,
        relationship: baseChildState.relationship,
        sourceEvent: baseChildState.sourceEvent,
        depth: baseChildState.depth,
        maxDepth: baseChildState.maxDepth,
        ancestry: baseChildState.ancestry,
        triggerIdentities: baseChildState.triggerIdentities,
        actorSystem: defenderSystem,
        action: actionItem(candidate.actionDefinition),
        source: {actorId: "defender", actorRef: "Actor.defender"},
        metadata: baseChildState.metadata
      });
    }
  });
  const childCommitted = await executeStagedActionResolution({
    state: selected.childState,
    actor: defender,
    action: actionItem(action),
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"},
    persistencePort
  });

  assert.equal(selected.ok, true);
  assert.equal(selected.state.status, RESOLUTION_STATE_STATUS.PAUSED);
  assert.equal(selected.state.pendingRequests.length, 0);
  assert.equal(selected.childState.parentId, "resolution:parent");
  assert.equal(selected.childState.relationship, "reaction");
  assert.equal(childCommitted.ok, true);
  assert.equal(childCommitted.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(defender.system.resources.reaction.value, 0);
  assert.deepEqual(persistencePort.operations.map(operation => operation.type), ["updateActor"]);
});

test("a reaction whose push its chooser aims (push.choose) offers what to aim, and the landing chosen with it goes to its child (Q56)", async () => {
  // Gathered Swarm: the ranger's own hit offers a save that moves the creature hit, and a move of the ranger itself.
  const event = createAutomationEvent({id: "event:swarm-hit", type: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT, source: {actorId: "ranger", tokenId: "ranger-token"},
    targets: [{actorId: "wolf", tokenId: "wolf-token"}], tags: ["weapon"], data: {outcome: "hit"}});
  const push = {...reactionActionDefinition({id: "action:swarm-push", label: "Swarm (Push)", cost: {allOf: []}}),
    range: {type: "special"}, targeting: {type: "single", required: true, count: 1}, push: {distance: 15, choose: "space"}};
  const move = {...reactionActionDefinition({id: "action:swarm-move", label: "Swarm (Move)", cost: {allOf: []}}),
    range: {type: "self"}, targeting: {type: "self"}, push: {distance: 5, choose: "space"}};
  const plain = reactionActionDefinition({id: "action:swarm-damage", label: "Swarm", cost: {allOf: []}});
  const trigger = action => createReactionTrigger({id: `trigger:${action.id}`, event: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT, sourceActorId: "ranger"}, actorId: "ranger", tokenId: "ranger-token",
    actionId: action.id, actionRef: action.id, action});
  const waiting = planReactionWindow({parentState: parentState(), event, triggers: [push, move, plain].map(trigger),
    resourcesByActor: {ranger: reactionResources()}, controllerUserIdsByActor: {ranger: ["player-b"]}});
  const offered = Object.fromEntries(waiting.request.payload.candidates.map(candidate => [candidate.action.id, candidate.aim ?? null]));
  assert.deepEqual(offered, {"action:swarm-push": {tokenId: "wolf-token", push: {distance: 15, choose: "space"}, range: {type: "special"}},
    "action:swarm-move": {tokenId: "ranger-token", push: {distance: 5, choose: "space"}, range: {type: "self"}}, "action:swarm-damage": null},
    "the creature hit, the ranger itself, and nothing to aim");
  const chosen = (actionId, point) => resolveReactionChoiceResponse({state: waiting.state, childResolutionId: "resolution:swarm-child",
    response: responseFor(waiting.request, {decision: REACTION_CHOICE_DECISIONS.USE, ...(point ? {point} : {}),
      candidateId: waiting.request.payload.candidates.find(candidate => candidate.action.id === actionId).id})});
  assert.deepEqual(chosen("action:swarm-push", {x: 310, y: 20}).childState.input.pushTo, {tokenId: "wolf-token", x: 310, y: 20});
  assert.deepEqual(chosen("action:swarm-move", {x: "5", y: 60}).childState.input.pushTo, {tokenId: "ranger-token", x: 5, y: 60});
  assert.equal(chosen("action:swarm-push", null).childState.input.pushTo, undefined, "no landing, nobody to move");
  assert.equal(chosen("action:swarm-damage", {x: 1, y: 1}).childState.input.pushTo, undefined, "nothing aimed takes no landing");

  // The chooser's prompt asks for the landing once an aimed option is picked; cancelling it declines.
  const {createFoundryV14PromptAdapter} = await import("../module/adapters/foundry-v14-prompt-adapter.mjs");
  const {createPromptViewModel} = await import("../module/helpers/prompt-view-models.mjs");
  const control = createPromptViewModel(waiting.request, {}).controls[0];
  const answer = async (actionId, landing) => {
    const asked = [];
    const candidate = waiting.request.payload.candidates.find(entry => entry.action.id === actionId);
    const prompt = createFoundryV14PromptAdapter({DialogV2: {input: async () => ({[`choice:${control.choiceId ?? control.id}`]: candidate.id})},
      placeAim: async (aim, reactor) => { asked.push([aim.tokenId, reactor.tokenId]); return landing; }});
    const result = await prompt.request(waiting.request, {currentUserId: "player-b"});
    return {value: result.value, asked};
  };
  const aimed = await answer("action:swarm-push", {x: 310, y: 20});
  assert.deepEqual([aimed.value.point, aimed.asked], [{x: 310, y: 20}, [["wolf-token", "ranger-token"]]]);
  assert.deepEqual((await answer("action:swarm-move", null)).value, {decision: "decline"}, "a cancelled landing declines");
  const unaimed = await answer("action:swarm-damage", {x: 1, y: 1});
  assert.deepEqual([unaimed.value.point, unaimed.asked], [undefined, []], "nothing to aim asks nothing");
});

test("ReactionResolver resumes parent and stores generic outcome re-evaluation after child completion", () => {
  const action = reactionActionDefinition();
  const waiting = planReactionWindow({
    parentState: parentState(),
    event: hitEvent(),
    triggers: [reactionTrigger({action})],
    resourcesByActor: {defender: reactionResources()}
  });
  const selected = resolveReactionChoiceResponse({
    state: waiting.state,
    response: responseFor(waiting.request, {
      decision: REACTION_CHOICE_DECISIONS.USE,
      candidateId: waiting.request.payload.candidates[0].id
    })
  });
  const child = updateResolutionState(selected.childState, {
    status: RESOLUTION_STATE_STATUS.COMPLETED
  });
  const completed = completeReactionChildResolution({
    parentState: selected.state,
    childState: child,
    reevaluate({parentState: current}) {
      const before = current.results.attackResolution;
      const after = resolveAttackTargets({
        roll: {total: 18, die: 13},
        targets: [{id: "defender", actorId: "defender", defenses: {ac: {value: 21}}}]
      });
      return {
        ok: true,
        type: "attack-outcome",
        before: before.results[0].outcome,
        after: after.results[0].outcome,
        results: {attackResolution: after}
      };
    }
  });
  const highHit = completeReactionChildResolution({
    parentState: selected.state,
    childState: child,
    reevaluate() {
      const after = resolveAttackTargets({
        roll: {total: 26, die: 19},
        targets: [{id: "defender", actorId: "defender", defenses: {ac: {value: 21}}}]
      });
      return {
        ok: true,
        type: "attack-outcome",
        after: after.results[0].outcome,
        results: {attackResolution: after}
      };
    }
  });

  assert.equal(completed.ok, true);
  assert.equal(completed.state.status, RESOLUTION_STATE_STATUS.RUNNING);
  assert.equal(completed.state.results.attackResolution.misses.length, 1);
  assert.equal(completed.reevaluation.before, "hit");
  assert.equal(completed.reevaluation.after, "miss");
  assert.equal(highHit.state.results.attackResolution.hits.length, 1);
});

test("ReactionResolver treats repeated child completion as an idempotent no-op", () => {
  const action = reactionActionDefinition();
  const waiting = planReactionWindow({
    parentState: parentState(),
    event: hitEvent(),
    triggers: [reactionTrigger({action})],
    resourcesByActor: {defender: reactionResources()}
  });
  const selected = resolveReactionChoiceResponse({
    state: waiting.state,
    response: responseFor(waiting.request, {
      decision: REACTION_CHOICE_DECISIONS.USE,
      candidateId: waiting.request.payload.candidates[0].id
    })
  });
  const child = updateResolutionState(selected.childState, {
    status: RESOLUTION_STATE_STATUS.COMPLETED
  });

  const completed = completeReactionChildResolution({
    parentState: selected.state,
    childState: child
  });
  const duplicate = completeReactionChildResolution({
    parentState: completed.state,
    childState: child
  });

  assert.equal(completed.ok, true);
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.code, REACTION_RESOLVER_CODES.CHILD_RESOLUTION_ALREADY_COMPLETED);
  assert.equal(duplicate.duplicate, true);
  assert.deepEqual(duplicate.state, completed.state);
  assert.equal(duplicate.state.results.reactions.length, 1);
});

test("ReactionResolver supports explicit parent cancellation directives without throwing", () => {
  const action = reactionActionDefinition({id: "action:disrupt", label: "Disrupt"});
  const trigger = createReactionTrigger({
    id: "trigger:disrupt",
    event: AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT, tagsAny: ["spell"]},
    actorId: "defender",
    actionId: action.id,
    actionRef: action.id,
    action
  });
  const waiting = planReactionWindow({
    parentState: parentState({id: "resolution:interrupt"}),
    event: declaredEvent(),
    timing: REACTION_WINDOW_TIMINGS.AFTER_ACTION_DECLARED,
    triggers: [trigger],
    resourcesByActor: {defender: reactionResources()}
  });
  const selected = resolveReactionChoiceResponse({
    state: waiting.state,
    response: responseFor(waiting.request, {
      decision: REACTION_CHOICE_DECISIONS.USE,
      candidateId: waiting.request.payload.candidates[0].id
    }),
    childResolutionId: "resolution:interrupt-child"
  });
  const child = updateResolutionState(selected.childState, {
    status: RESOLUTION_STATE_STATUS.COMPLETED,
    results: {
      parentDirective: {
        type: REACTION_PARENT_DIRECTIVES.CANCEL_PARENT,
        code: "CANCELLED_BY_REACTION",
        reason: "Synthetic interrupt succeeded."
      }
    }
  });
  const cancelled = completeReactionChildResolution({
    parentState: selected.state,
    childState: child
  });

  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.code, "CANCELLED_BY_REACTION");
  assert.equal(cancelled.state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.equal(cancelled.state.metadata.activeChildResolution, undefined);
  assert.equal(cancelled.state.warnings.at(-1).reason, "Synthetic interrupt succeeded.");
});

test("ReactionResolver clears active child state when failed child policy cancels the parent", () => {
  const action = reactionActionDefinition({id: "action:failing-reaction", label: "Failing Reaction"});
  const waiting = planReactionWindow({
    parentState: parentState({id: "resolution:failed-child-parent"}),
    event: hitEvent(),
    triggers: [reactionTrigger({action})],
    resourcesByActor: {defender: reactionResources()}
  });
  const selected = resolveReactionChoiceResponse({
    state: waiting.state,
    response: responseFor(waiting.request, {
      decision: REACTION_CHOICE_DECISIONS.USE,
      candidateId: waiting.request.payload.candidates[0].id
    }),
    childResolutionId: "resolution:failed-child"
  });
  const child = updateResolutionState(selected.childState, {
    status: RESOLUTION_STATE_STATUS.FAILED,
    errors: [{code: "TEST_CHILD_FAILED", reason: "Synthetic child failure."}]
  });

  const cancelled = completeReactionChildResolution({
    parentState: selected.state,
    childState: child,
    childResult: {ok: false, resolutionId: child.id, status: child.status, reason: "Synthetic child failure."},
    failurePolicy: "cancel-parent"
  });
  const duplicate = completeReactionChildResolution({
    parentState: cancelled.state,
    childState: child,
    childResult: {ok: false, resolutionId: child.id, status: child.status},
    failurePolicy: "cancel-parent"
  });

  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.code, REACTION_RESOLVER_CODES.CHILD_RESOLUTION_FAILED);
  assert.equal(cancelled.state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.equal(cancelled.state.metadata.activeChildResolution, undefined);
  assert.equal(cancelled.window.status, REACTION_WINDOW_STATUS.CANCELLED);
  assert.equal(duplicate.code, REACTION_RESOLVER_CODES.CHILD_RESOLUTION_ALREADY_COMPLETED);
  assert.equal(duplicate.duplicate, true);
  assert.deepEqual(duplicate.state, cancelled.state);
});

test("ReactionResolver uses ResolutionState ancestry for loop protection", () => {
  const event = hitEvent();
  const action = reactionActionDefinition();
  const parent = parentState({
    triggerIdentities: [`trigger:reactive-guard:${event.id}:defender:${action.id}`]
  });
  const waiting = planReactionWindow({
    parentState: parent,
    event,
    triggers: [reactionTrigger({action})],
    resourcesByActor: {defender: reactionResources()}
  });
  const selected = resolveReactionChoiceResponse({
    state: waiting.state,
    response: responseFor(waiting.request, {
      decision: REACTION_CHOICE_DECISIONS.USE,
      candidateId: waiting.request.payload.candidates[0].id
    })
  });

  assert.equal(selected.ok, false);
  assert.equal(selected.code, RESOLUTION_PIPELINE_CODES.REPEATED_TRIGGER);
});

test("multiplayer coordinator routes reaction-choice requests to the expected chooser and rejects wrong users", async () => {
  const event = hitEvent();
  const trigger = reactionTrigger();
  const hub = createTestResolutionTransportHub({
    users: [
      {id: "gm-a", active: true, isGM: true, isActiveGM: true},
      {id: "player-a", active: true, isGM: false},
      {id: "player-b", active: true, isGM: false}
    ]
  });
  const gmTransport = hub.createEndpoint({userId: "gm-a"});
  const playerATransport = hub.createEndpoint({userId: "player-a"});
  hub.createEndpoint({userId: "player-b"});
  const gm = createMultiplayerActionCoordinator({
    userId: "gm-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: gmTransport,
    actionIntentResolver: () => ({
      ok: true,
      options: {},
      requestContext: {}
    }),
    planResolution: async () => planReactionWindow({
      parentState: parentState({id: "resolution:multiplayer-reaction"}),
      event,
      triggers: [trigger],
      resourcesByActor: {defender: reactionResources()},
      controllerUserIdsByActor: {defender: ["player-b"]}
    }),
    resumeResolution: async ({state, response}) => {
      const resolved = resolveReactionChoiceResponse({
        state,
        response,
        event,
        triggers: [trigger],
        resourcesByActor: {defender: reactionResources()},
        controllerUserIdsByActor: {defender: ["player-b"]}
      });
      const finalState = resolved.waiting
        ? resolved.state
        : updateResolutionState(resolved.state, {status: RESOLUTION_STATE_STATUS.COMPLETED});
      return {
        ...resolved,
        state: finalState,
        completed: finalState.status === RESOLUTION_STATE_STATUS.COMPLETED
      };
    }
  });
  const playerA = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: playerATransport
  });
  gm.register();
  playerA.register();

  await playerA.declareActionIntent({
    intentId: "intent:reaction-route",
    resolutionId: "resolution:multiplayer-reaction",
    actorRef: "Actor.attacker",
    actionRef: "Item.parent-action"
  });
  const request = gm.getRecord("resolution:multiplayer-reaction").state.pendingRequests[0];
  await playerATransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE,
    senderUserId: "player-a",
    recipientUserId: "gm-a",
    resolutionId: "resolution:multiplayer-reaction",
    requestId: request.id,
    payload: {
      response: responseFor(request, {decision: REACTION_CHOICE_DECISIONS.DECLINE})
    }
  }));

  assert.equal(hub.messages.some(message => {
    return message.messageType === MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST
      && message.recipientUserId === "player-b"
      && message.payload.request.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE;
  }), true);
  assert.equal(gm.errors.some(entry => entry.error?.code === MULTIPLAYER_AUTHORITY_CODES.WRONG_USER), true);
  assert.equal(gm.getRecord("resolution:multiplayer-reaction").state.status, RESOLUTION_STATE_STATUS.AWAITING_CHOICE);
});

test("a reaction set to Always is used without a prompt, also when the reactor before it declines", () => {
  const trigger = (actorId, metadata={}) => createReactionTrigger({id: `trigger:${actorId}`, event: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT}, actorId, action: reactionActionDefinition({id: `action:${actorId}`}),
    actionId: `action:${actorId}`, metadata});
  const event = createAutomationEvent({id: "event:auto", type: AUTOMATION_EVENT_TYPES.ATTACK_HIT, phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    targets: [{actorId: "alpha"}, {actorId: "beta"}]});
  const stages = triggers => [createReactionWindowStage({id: "reaction.after-outcome", event, discovery: {triggers,
    resourcesByActor: {alpha: reactionResources(), beta: reactionResources()},
    controllerUserIdsByActor: {alpha: ["player-a"], beta: ["player-b"]}, ordering: {initiativeActorIds: ["alpha", "beta"]}}})];

  const alone = runResolutionPipeline({state: parentState({id: "resolution:always"}), stages: stages([trigger("beta", {reactionPolicy: "always"})])});
  assert.equal(alone.state.status, RESOLUTION_STATE_STATUS.PAUSED, "the reaction runs as a child at once");
  assert.deepEqual(alone.state.pendingRequests, [], "no one is asked");
  assert.equal(alone.state.results.reactions[0].candidate.reactor.actorId, "beta");

  const both = stages([trigger("alpha"), trigger("beta", {reactionPolicy: "always"})]);
  const asked = runResolutionPipeline({state: parentState({id: "resolution:ask-then-always"}), stages: both});
  assert.deepEqual(asked.state.pendingRequests[0].payload.candidates.map(candidate => candidate.reactor.actorId), ["alpha"]);
  const declined = resumeResolutionPipeline({state: asked.state, stages: both,
    response: responseFor(asked.state.pendingRequests[0], {decision: REACTION_CHOICE_DECISIONS.DECLINE})});
  assert.equal(declined.state.status, RESOLUTION_STATE_STATUS.PAUSED);
  assert.deepEqual(declined.state.pendingRequests, []);
  assert.equal(declined.state.results.reactions[0].candidate.reactor.actorId, "beta");
});

test("event.data.damage on several creatures is all of it, each one's own in its relation", async () => {
  const target = id => ({id});
  const system = value => ({resources: {health: {value, max: 50, temp: 0}}});
  const state = createActionResolutionState({id: "blast", actorSystem: system(50), source: {actorId: "mage", tokenId: "t-mage"},
    action: {id: "blast", type: "action", name: "Blast", system: {definition: {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []},
      targeting: {type: "multiple", required: true, count: 2}, damage: [{id: "b", expression: {type: "constant", value: 10}, damageType: "fire"}]}}},
    targets: [target("a"), target("b")], targeting: {candidates: [target("a"), target("b")]},
    durability: {targetSystems: {a: system(50), b: system(50)}, adjustmentProfiles: {b: {resistances: ["fire"]}}}});
  const events = [];
  // Its commit has no Actors here; the window comes before it.
  const done = await executeStagedActionResolution({state, services: {reactions: {discover: ({event}) => { events.push(event); return null; }}}});
  const taken = events.find(event => event?.id.endsWith(":damage-taken"));
  assert.ok(taken, JSON.stringify([done.state?.status, done.state?.errors]).slice(0, 900));
  assert.deepEqual([taken.data.relations.a.damage, taken.data.relations.b.damage, taken.data.damage], [10, 5, 15]);
});

test("a knocking-out attack passes that on to what its own creature adds on the hit, not to another's reaction or an attack of its own", () => {
  const knocksOut = ({reactor="fighter", attack=null, knockOut=true}={}) => {
    const definition = {id: "action:smite", label: "Smite", ...(attack ? {attack} : {})};
    const parentState = createResolutionState({id: "hit", source: {tokenId: "fighter"}, input: {context: knockOut ? {knockOut: true} : {}}});
    const child = createReactionChildResolution({parentState, childResolutionId: "smite",
      candidate: {id: "c", triggerId: "smite", reactor: {actorId: reactor, tokenId: reactor}, actionDefinition: definition},
      createChildState: ({baseChildState}) => ({...baseChildState, source: {tokenId: reactor}, actionDefinition: definition})});
    assert.equal(child.ok, true, child.reason);
    return child.state.input.context?.knockOut ?? false;
  };
  assert.deepEqual([knocksOut(), knocksOut({reactor: "goblin"}), knocksOut({attack: {type: "melee"}}), knocksOut({knockOut: false})],
    [true, false, false, false]);
});
