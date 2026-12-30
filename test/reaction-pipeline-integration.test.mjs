import {test} from "node:test";
import assert from "node:assert/strict";
import {
  ECONOMY_CAPABILITIES,
  createBuiltinEconomyResource
} from "../module/helpers/action-economy.mjs";
import {
  AUTOMATION_EVENT_PHASES,
  AUTOMATION_EVENT_TYPES,
  createReactionTrigger
} from "../module/helpers/automation-events.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  MULTIPLAYER_MESSAGE_TYPES
} from "../module/helpers/multiplayer-authority.mjs";
import {
  RESOLUTION_REQUEST_TYPES,
  RESOLUTION_STATE_STATUS,
  updateResolutionState,
  validateResolutionStateSerializable
} from "../module/helpers/resolution-state.mjs";
import {ATTACK_OUTCOMES} from "../module/resolvers/attack-resolver.mjs";
import {
  createPhysicalDiceProvider,
  createTestRollProvider,
  executeRollRequest
} from "../module/resolvers/roll-provider-resolver.mjs";
import {createTestPromptAdapter} from "../module/adapters/test-prompt-adapter.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {createTestResolutionTransportHub} from "./fixtures/test-resolution-transport.mjs";
import {createMultiplayerActionCoordinator} from "../module/resolvers/multiplayer-action-coordinator.mjs";
import {dyingAfterChange} from "../module/adapters/foundry-v14-dying.mjs";
import {
  ACTION_PIPELINE_STAGE_IDS,
  completeStagedReactionChildResolution,
  createActionResolutionState,
  executeStagedActionResolution,
  planStagedActionResolution,
  resumeStagedActionResolution
} from "../module/resolvers/action-pipeline-resolver.mjs";
import {
  REACTION_CHOICE_DECISIONS,
  REACTION_PARENT_DIRECTIVES,
  REACTION_WINDOW_STATUS
} from "../module/resolvers/reaction-resolver.mjs";
import {actionCost, actionItem as plainActionItem} from "./fixtures/action-pipeline.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";

const GUARD_DEFENSE_BONUS = 5;
const GM = {isGM: true, userId: "gm-a", activeGMId: "gm-a"};

function actorSystem({
  action=1,
  reaction=1,
  hp=null,
  maxHp=20,
  ac=16,
  pools=[]
}={}) {
  return {
    defenses: {ac: {value: ac}},
    resources: {
      action: {value: action, max: 1},
      bonus: {value: 1, max: 1},
      reaction: {value: reaction, max: 1},
      movement: {value: 30, max: 30},
      ...(hp == null ? {} : {health: {value: hp, max: maxHp}})
    },
    pools
  };
}

function actorDocument(id, {system=actorSystem(), effects=[]}={}) {
  const actor = {
    id,
    uuid: `Actor.${id}`,
    name: id,
    type: "character",
    system,
    effects
  };
  actor.getStatistic = domains => {
    const list = [domains].flat();
    const domain = list[0];
    if ( !list.includes("defense.ac") && !list.includes("ac") ) return {totalModifier: 0, trace: {domain}};
    // The effects' own Modifier rules on defense.ac, as a real creature's statistic reads them.
    const effectBonus = (actor.effects ?? []).flatMap(effect => effect.system?.ruleElements ?? [])
      .filter(rule => (rule.type === "Modifier") && (rule.data?.domains ?? []).some(entry => list.includes(entry)))
      .reduce((sum, rule) => sum + (Number(rule.data.value) || 0), 0);
    return {
      totalModifier: effectBonus,
      trace: {
        domain,
        source: "test-effect-statistic",
        effectBonus
      }
    };
  };
  return actor;
}

const actionItem = definition => ({...plainActionItem(definition), uuid: `Item.${definition.id}`});

function reactionCost() {
  return {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]};
}

function parentStrikeDefinition({damage=6}={}) {
  return {
    schemaVersion: 1,
    id: "action:test-parent-strike",
    label: "Test Parent Strike",
    tags: ["weapon-attack"],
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

function reactiveGuardDefinition() {
  return {
    schemaVersion: 1,
    id: "action:test-reactive-guard",
    label: "Reactive Guard",
    costs: reactionCost(),
    targeting: {type: "self", required: true},
    // 2024 Shield: +5 AC until the start of your next turn, including against the triggering attack.
    effects: [{
      id: "guard-defense-bonus",
      type: "effect",
      name: "Shield",
      slug: "shielded",
      ruleElements: [{schemaVersion: 1, id: "shield-ac", type: "Modifier", data: {domains: ["defense.ac"], value: GUARD_DEFENSE_BONUS}}],
      duration: {value: 1, units: "turns", expiry: "turnStart"}
    }]
  };
}

function declaredDamageDefinition({damage=5}={}) {
  return {
    schemaVersion: 1,
    id: "action:test-declared-damage",
    label: "Test Declared Damage",
    tags: ["spell"],
    costs: actionCost(),
    targeting: {type: "single", required: true, count: 1},
    damage: [{
      id: "burst",
      expression: {type: "constant", value: damage},
      damageType: "force",
      provenance: "test-action"
    }]
  };
}

function disruptActionDefinition() {
  return {
    schemaVersion: 1,
    id: "action:test-disrupt-action",
    label: "Disrupt Action",
    costs: reactionCost(),
    targeting: {type: "single", required: true, count: 1},
    attack: {
      type: "reaction-check",
      statistic: "reaction",
      defenseKey: "ac"
    }
  };
}

function targetRef(actorId, extra={}) {
  return {
    id: actorId,
    actorId,
    actorRef: `Actor.${actorId}`,
    uuid: `Actor.${actorId}`,
    disposition: "enemy",
    ...extra
  };
}

function targetActorsFor(...actors) {
  return Object.fromEntries(actors.flatMap(actor => [
    [actor.id, actor],
    [`actor:${actor.id}`, actor],
    [actor.uuid, actor]
  ]));
}

function reactionResourcesFor(actor) {
  return [
    createBuiltinEconomyResource("economy.reaction", {
      current: actor.system.resources.reaction.value,
      maximum: actor.system.resources.reaction.max
    })
  ];
}

function guardTrigger(action=reactiveGuardDefinition(), {actorId="defender", userId="player-b"}={}) {
  return createReactionTrigger({
    id: "trigger:test-reactive-guard",
    event: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    match: {
      phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
      targetActorId: actorId
    },
    actorId,
    actionId: action.id,
    actionRef: action.id,
    action,
    chooser: {kind: "specific", userId},
    priority: 10,
    metadata: {
      source: {type: "test-feature", slug: "reactive-guard"}
    }
  });
}

function disruptTrigger(action=disruptActionDefinition(), {actorId="defender", userId="player-b"}={}) {
  return createReactionTrigger({
    id: "trigger:test-disrupt-action",
    event: AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    match: {
      phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
      tagsAny: ["spell"]
    },
    actorId,
    actionId: action.id,
    actionRef: action.id,
    action,
    chooser: {kind: "specific", userId},
    priority: 10,
    metadata: {
      source: {type: "test-feature", slug: "disrupt-action"}
    }
  });
}

function guardServices({defender, targetActors, action=reactiveGuardDefinition(), userId="player-b"}) {
  return {
    targetActors,
    reactions: {
      triggers: [guardTrigger(action, {actorId: defender.id, userId})],
      resourcesByActor: {[defender.id]: reactionResourcesFor(defender)},
      controllerUserIdsByActor: {[defender.id]: [userId]},
      actorDocumentsByActor: {[defender.id]: defender},
      actorSystemsByActor: {[defender.id]: defender.system}
    }
  };
}

function disruptServices({
  defender,
  attacker,
  targetActors,
  action=disruptActionDefinition(),
  userId="player-b"
}) {
  return {
    targetActors,
    reactions: {
      triggers: [disruptTrigger(action, {actorId: defender.id, userId})],
      resourcesByActor: {[defender.id]: reactionResourcesFor(defender)},
      controllerUserIdsByActor: {[defender.id]: [userId]},
      actorDocumentsByActor: {[defender.id]: defender},
      actorSystemsByActor: {[defender.id]: defender.system},
      createChildState({parentState, candidate, baseChildState}) {
        return createActionResolutionState({
          ...baseChildState,
          actorSystem: defender.system,
          action: actionItem(candidate.actionDefinition),
          source: candidate.reactor,
          targets: [targetRef(attacker.id, {defenses: {ac: {value: 15}}})],
          attack: {
            targetContexts: [{
              target: targetRef(attacker.id),
              selected: true,
              defenses: {ac: {value: 15}}
            }]
          },
          selectedPaymentOptionId: candidate.selectedPaymentOption?.id ?? null,
          metadata: {
            ...baseChildState.metadata,
            parentResolutionId: parentState.id
          }
        });
      }
    }
  };
}

function attackFixture({attackTotal=18, natural=13, defenderAc=16, defenderHp=20}={}) {
  const attacker = actorDocument("attacker", {system: actorSystem({action: 1, reaction: 1, ac: 14})});
  const defender = actorDocument("defender", {
    system: actorSystem({action: 1, reaction: 1, hp: defenderHp, maxHp: defenderHp, ac: defenderAc})
  });
  const targetActors = targetActorsFor(attacker, defender);
  const target = targetRef(defender.id, {defenses: {ac: {value: defenderAc}}});
  const action = parentStrikeDefinition();
  return {
    attacker,
    defender,
    target,
    targetActors,
    action,
    actionItem: actionItem(action),
    attack: {
      roll: {total: attackTotal, die: natural},
      targetContexts: [{
        target,
        selected: true,
        defenses: {ac: {value: defenderAc}}
      }],
      defenseKey: "ac"
    },
    persistencePort: createTestDocumentPersistenceAdapter()
  };
}

function responseFor(request, value) {
  return {
    resolutionId: request.resolutionId,
    requestId: request.id,
    type: request.type,
    value
  };
}

function resultDiagnostic(result) {
  return JSON.stringify({
    code: result?.code,
    reason: result?.reason,
    status: result?.state?.status,
    errors: result?.state?.errors,
    trace: result?.state?.trace?.slice(-3),
    attackResolution: result?.state?.results?.attackResolution
  }, null, 2);
}

function acceptResponse(request) {
  return responseFor(request, {
    decision: REACTION_CHOICE_DECISIONS.USE,
    candidateId: request.payload.candidates[0].id
  });
}

function declineResponse(request) {
  return responseFor(request, {decision: REACTION_CHOICE_DECISIONS.DECLINE});
}

async function provideRoll(state, rollInput, services={}) {
  const request = state.pendingRequests[0];
  assert.equal(request.type, RESOLUTION_REQUEST_TYPES.ROLL);
  const provided = await executeRollRequest({
    request: request.payload.rollRequest,
    providers: [createTestRollProvider({result: rollInput})]
  });
  assert.equal(provided.ok, true, provided.reason ?? provided.code);
  return answerRoll(state, provided.result, {services});
}

async function executeGuardChild({parentState, defender, targetActors, action, persistencePort}) {
  const childState = parentState.metadata.activeChildResolution;
  assert.equal(validateResolutionStateSerializable(childState).ok, true);
  const child = await executeStagedActionResolution({
    state: childState,
    actor: defender,
    action: actionItem(action),
    targetActors,
    authority: GM,
    persistencePort
  });
  assert.equal(child.ok, true);
  assert.equal(child.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  return child;
}

async function executeParentAfterReaction({fixture, state, services}) {
  return executeStagedActionResolution({
    state,
    actor: fixture.attacker,
    action: fixture.actionItem,
    targetActors: fixture.targetActors,
    services,
    authority: GM,
    persistencePort: fixture.persistencePort
  });
}

/** Scorching Ray's shape: three rays, each its own attack roll (`targeting.repeatable`). */
const rays = {...parentStrikeDefinition(), id: "action:test-rays", label: "Rays", tags: ["spell"],
  targeting: {type: "multiple", required: true, count: 3, repeatable: true, refinementPolicy: {minSelections: 1}},
  attack: {type: "ranged", statistic: "spell", defenseKey: "ac"}};
const words = {schemaVersion: 1, id: "action:test-cutting-words", label: "Cutting Words", costs: reactionCost(),
  targeting: {type: "single", required: true, count: 1}, rider: {attackPenalty: {dice: {type: "constant", value: 5}}}};
const flare = {schemaVersion: 1, id: "action:test-flare", label: "Flare", costs: reactionCost(), range: {type: "self"},
  targeting: {type: "self"}, rider: {addRollMode: "disadvantage"}};

/** Its source, targets and attack as the fixture has them; `extra` replaces some. */
const planStrike = (fixture, id, services, extra={}) => planStagedActionResolution({id, actor: fixture.attacker, action: fixture.actionItem,
  source: {actorId: fixture.attacker.id, actorRef: fixture.attacker.uuid}, targets: [fixture.target], attack: fixture.attack,
  durability: true, targetActors: services.targetActors, services, ...extra});

const accept = (state, services) => resumeStagedActionResolution({state, response: acceptResponse(state.pendingRequests[0]), services});

/** The first reaction offered is used: `reactor`'s child `action` commits, then the parent it paused reads the outcome. */
async function react(state, {services, reactor, action, persistencePort=createTestDocumentPersistenceAdapter()}) {
  const selected = accept(state, services);
  const child = await executeGuardChild({parentState: selected.state, defender: reactor, targetActors: services.targetActors, action, persistencePort});
  return {selected, child, resumed: completeStagedReactionChildResolution({parentState: selected.state, childState: child.state, services})};
}

/** A Trigger offering `reactor`'s `action` to player B when `event` happens. */
const reactorTrigger = (reactor, action, event, extra={}) => createReactionTrigger({id: `trigger:${action.id}`, event,
  match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT}, actorId: reactor.id, actionId: action.id, actionRef: action.id, action,
  chooser: {kind: "specific", userId: "player-b"}, ...extra});

/** Another creature's reaction at `targets`, its child built as the Foundry reaction services make it. */
const bystanderServices = ({reactor, trigger, targetActors, targets, resources=reactionResourcesFor(reactor)}) => ({targetActors,
  reactions: {triggers: [trigger], resourcesByActor: {[reactor.id]: resources}, controllerUserIdsByActor: {[reactor.id]: ["player-b"]},
    actorDocumentsByActor: {[reactor.id]: reactor}, actorSystemsByActor: {[reactor.id]: reactor.system},
    createChildState: ({parentState, candidate, baseChildState}) => createActionResolutionState({...baseChildState,
      actorSystem: reactor.system, action: actionItem(candidate.actionDefinition), source: candidate.reactor, targets,
      metadata: {...baseChildState.metadata, parentResolutionId: parentState.id}})}});

test("Reactive Guard child action commits effect and reaction payment before parent re-evaluates hit to miss", async () => {
  const fixture = attackFixture({attackTotal: 18, natural: 13});
  const guardAction = reactiveGuardDefinition();
  const services = guardServices({defender: fixture.defender, targetActors: fixture.targetActors, action: guardAction});
  const waiting = planStrike(fixture, "resolution:guard-hit-to-miss", services);

  assert.equal(waiting.ok, true, resultDiagnostic(waiting));
  assert.equal(waiting.state.status, RESOLUTION_STATE_STATUS.AWAITING_CHOICE);
  assert.equal(waiting.state.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ATTACK_OUTCOME);
  assert.equal(waiting.state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.REACTION_CHOICE);
  assert.equal(fixture.defender.system.resources.health.value, 20);
  assert.equal(fixture.defender.effects.length, 0);

  const {selected, resumed: resumedParent} = await react(waiting.state, {services, reactor: fixture.defender, action: guardAction,
    persistencePort: fixture.persistencePort});
  assert.equal(selected.state.status, RESOLUTION_STATE_STATUS.PAUSED, resultDiagnostic(selected));
  assert.equal(selected.state.metadata.reactionWindows.some(window => window.status === REACTION_WINDOW_STATUS.RESOLVING), true);
  assert.equal(fixture.defender.system.resources.reaction.value, 0);
  assert.equal(fixture.defender.effects.length, 1);
  assert.equal(resumedParent.ok, true);
  assert.equal(resumedParent.state.status, RESOLUTION_STATE_STATUS.RUNNING);
  assert.equal(resumedParent.state.metadata.activeChildResolution, undefined);
  assert.equal(resumedParent.state.results.attackResolution.results[0].outcome, ATTACK_OUTCOMES.MISS);

  const committed = await executeParentAfterReaction({fixture, state: resumedParent.state, services});
  assert.equal(committed.ok, true);
  assert.equal(committed.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(fixture.defender.system.resources.health.value, 20);
  assert.equal(fixture.attacker.system.resources.action.value, 0);
  assert.equal(committed.state.results.damageResolution.results.length, 0);
  assert.equal(committed.state.results.damageResolution.skipped[0].reason, "attack did not hit");
  assert.equal(committed.state.results.reactions[0].reevaluation.after.hitCount, 0);
  assert.equal(fixture.persistencePort.operations.some(operation => operation.type === "createEmbeddedDocuments"), true);
  assert.equal(fixture.persistencePort.operations.some(operation => {
    return operation.type === "updateActor"
      && operation.actorRef === fixture.defender.uuid
      && operation.updates["system.resources.reaction.value"] === 0;
  }), true);
});

test("Mirror Image: a hit is a miss when its duplicates' highest d6 is 3 or more; a lower roll leaves the hit", async () => {
  const decoyed = async (total, natural=13) => {
    const fixture = attackFixture({attackTotal: 18, natural});
    // The duplicates' roll as a fixed number here; the converted spell rolls a d6 per duplicate, keeping the highest.
    const duplicates = {schemaVersion: 1, id: "action:test-mirror-image", label: "Mirror Image", costs: {allOf: []}, targeting: {type: "self"},
      rider: {missChance: {dice: {type: "constant", value: total}, keep: "highest", atLeast: 3}}};
    const services = guardServices({defender: fixture.defender, targetActors: fixture.targetActors, action: duplicates});
    const waiting = planStrike(fixture, `resolution:mirror-${total}-${natural}`, services);
    const {resumed} = await react(waiting.state, {services, reactor: fixture.defender, action: duplicates, persistencePort: fixture.persistencePort});
    const [result] = resumed.state.results.attackResolution.results;
    return [result.outcome, result.decoy === true];
  };
  assert.deepEqual(await decoyed(4), [ATTACK_OUTCOMES.MISS, true], "a 4: a duplicate is hit instead");
  assert.deepEqual(await decoyed(3), [ATTACK_OUTCOMES.MISS, true], "3 or more");
  assert.deepEqual(await decoyed(2), [ATTACK_OUTCOMES.HIT, false], "a 2: the hit stands");
  assert.deepEqual(await decoyed(5, 20), [ATTACK_OUTCOMES.MISS, true], "even a critical hit lands on a duplicate");
});

test("Dwarven Plate: a creature an Action pushes may spend its Reaction to take 10 feet off that push (by its Token)", async () => {
  const plate = {schemaVersion: 1, id: "action:test-dwarven-plate", label: "Dwarven Plate", costs: reactionCost(),
    targeting: {type: "self"}, rider: {reducePush: 10}};
  const pushed = ({push={distance: 10}, attackTotal=18, size=null, riderPush=null}={}) => {
    const fixture = attackFixture({attackTotal});
    const target = {...fixture.target, tokenId: "defender-token"};
    const action = {...fixture.action, ...(push ? {push} : {})};
    const trigger = reactorTrigger(fixture.defender, plate, AUTOMATION_EVENT_TYPES.PUSH_APPLIED,
      {match: {phase: AUTOMATION_EVENT_PHASES.BEFORE, targetTokenId: "defender-token"}, tokenId: "defender-token"});
    const base = guardServices({defender: fixture.defender, targetActors: fixture.targetActors, action: plate});
    const services = {...base, reactions: {...base.reactions, triggers: [trigger]}};
    const state = createActionResolutionState({id: "resolution:dwarven-plate", actor: fixture.attacker, action: actionItem(action),
      source: {actorId: fixture.attacker.id, actorRef: fixture.attacker.uuid, tokenId: "attacker-token"}, targets: [target],
      attack: {...fixture.attack, targetContexts: [{...fixture.attack.targetContexts[0], target}]}, durability: true,
      ...(size ? {context: {spatial: {targetFootprints: [{target, size}]}}} : {})});
    // As a reaction's rider leaves it (Forceful Blow, in the attack's own window).
    const waiting = planStagedActionResolution({state: riderPush ? updateResolutionState(state, {input: {...state.input, riderPush}}) : state,
      targetActors: fixture.targetActors, services});
    return {fixture, services, waiting};
  };
  const {fixture, services, waiting} = pushed();
  assert.equal(waiting.state.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_BEFORE_PUSH, resultDiagnostic(waiting));
  assert.equal(waiting.state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.REACTION_CHOICE);
  const {resumed} = await react(waiting.state, {services, reactor: fixture.defender, action: plate, persistencePort: fixture.persistencePort});
  assert.equal(fixture.defender.system.resources.reaction.value, 0, "its Reaction is spent");
  assert.deepEqual(resumed.state.input.pushReduction, {"defender-token": 10});

  const declined = pushed();
  const kept = resumeStagedActionResolution({state: declined.waiting.state, response: declineResponse(declined.waiting.state.pendingRequests[0]),
    services: declined.services});
  assert.equal(kept.state.input.pushReduction, undefined, "declined: the full push");

  const noWindow = result => !result.state.pendingRequests.some(request => request.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE);
  assert.ok(noWindow(pushed({push: null}).waiting), "no push");
  assert.ok(noWindow(pushed({attackTotal: 2}).waiting), "a miss pushes nobody");
  assert.ok(noWindow(pushed({push: {distance: 10, maxSize: "large"}, size: "huge"}).waiting), "too big to be pushed: not asked");
  // Its worked-out feet (pushDistance), not its fallback distance: 0 feet pushes nobody, so nobody is asked.
  assert.ok(noWindow(pushed({push: {distance: 10, distanceExpression: {type: "constant", value: 0}}}).waiting), "a 0-foot push");
  assert.equal(pushed({push: {distance: 10, distanceExpression: {type: "constant", value: 25}}}).waiting.state.currentStageId,
    ACTION_PIPELINE_STAGE_IDS.REACTION_BEFORE_PUSH);
  // Forceful Blow: a reaction's push on its hit (`riderPush`), set before this window, opens it too.
  assert.equal(pushed({push: null, riderPush: {distance: 15}}).waiting.state.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_BEFORE_PUSH);
});

test("Shield raises AC by 5 against the triggering attack, but a natural 20 still hits as a critical", async () => {
  const fixture = attackFixture({attackTotal: 18, natural: 20});
  const guardAction = reactiveGuardDefinition();
  const services = guardServices({defender: fixture.defender, targetActors: fixture.targetActors, action: guardAction});
  const waiting = planStrike(fixture, "resolution:guard-natural-20", services);
  const {resumed} = await react(waiting.state, {services, reactor: fixture.defender, action: guardAction, persistencePort: fixture.persistencePort});
  assert.deepEqual(fixture.defender.effects.map(effect => effect.name), ["Shield"], "the reaction's custom effect is on the defender");
  assert.equal(resumed.state.results.attackResolution.results[0].outcome, ATTACK_OUTCOMES.CRITICAL_HIT,
    "18 is under AC 21, but a natural 20 always hits");
});

test("Reactive Guard decline leaves the hit intact while a still-hit guard applies damage after re-evaluation", async () => {
  const declined = attackFixture({attackTotal: 18, natural: 13});
  const guardAction = reactiveGuardDefinition();
  const declineServices = guardServices({defender: declined.defender, targetActors: declined.targetActors, action: guardAction});
  const waitingDecline = planStrike(declined, "resolution:guard-declined", declineServices);
  assert.equal(waitingDecline.ok, true, resultDiagnostic(waitingDecline));
  const readyAfterDecline = resumeStagedActionResolution({
    state: waitingDecline.state,
    response: declineResponse(waitingDecline.state.pendingRequests[0]),
    services: declineServices
  });
  const committedDecline = await executeParentAfterReaction({fixture: declined, state: readyAfterDecline.state, services: declineServices});

  assert.equal(readyAfterDecline.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, resultDiagnostic(readyAfterDecline));
  assert.equal(committedDecline.ok, true);
  assert.equal(declined.defender.system.resources.health.value, 14);
  assert.equal(declined.defender.system.resources.reaction.value, 1);
  assert.equal(declined.defender.effects.length, 0);
  assert.equal(committedDecline.state.results.attackResolution.results[0].outcome, ATTACK_OUTCOMES.HIT);

  const stillHit = attackFixture({attackTotal: 26, natural: 19});
  const hitServices = guardServices({defender: stillHit.defender, targetActors: stillHit.targetActors, action: guardAction});
  const waitingHit = planStrike(stillHit, "resolution:guard-still-hit", hitServices);
  assert.equal(waitingHit.ok, true, resultDiagnostic(waitingHit));
  const {resumed: resumedParent} = await react(waitingHit.state, {services: hitServices, reactor: stillHit.defender, action: guardAction,
    persistencePort: stillHit.persistencePort});
  const committedHit = await executeParentAfterReaction({fixture: stillHit, state: resumedParent.state, services: hitServices});

  assert.equal(resumedParent.state.results.attackResolution.results[0].outcome, ATTACK_OUTCOMES.HIT);
  assert.equal(resumedParent.state.results.attackResolution.results[0].defense.value, 21);
  assert.equal(committedHit.ok, true);
  assert.equal(stillHit.defender.system.resources.health.value, 14);
  assert.equal(stillHit.defender.system.resources.reaction.value, 0);
  assert.equal(stillHit.defender.effects.length, 1);
});

test("Disrupt Action can cancel at action declaration or fail and let the parent continue", async () => {
  const success = await runDisruptScenario({
    id: "resolution:disrupt-success",
    roll: {natural: 16, total: 18}
  });
  assert.equal(success.completed.ok, false);
  assert.equal(success.completed.state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.equal(success.defender.system.resources.health.value, 20);
  assert.equal(success.attacker.system.resources.action.value, 1);
  assert.equal(success.defender.system.resources.reaction.value, 0);

  const failure = await runDisruptScenario({
    id: "resolution:disrupt-failure",
    roll: {natural: 4, total: 9}
  });
  assert.equal(failure.completed.ok, true);
  assert.equal(failure.completed.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(failure.defender.system.resources.health.value, 15);
  assert.equal(failure.attacker.system.resources.action.value, 0);
  assert.equal(failure.defender.system.resources.reaction.value, 0);
  assert.equal(failure.completed.state.results.reactions[0].directive.type, REACTION_PARENT_DIRECTIVES.CONTINUE);
});

/** The GM, player A who acts and player B who takes the first reaction offered (`playerB`: its own options), registered on one hub. */
function reactionClients({options, services, playerB={}}) {
  const hub = createTestResolutionTransportHub({
    users: [
      {id: "gm-a", active: true, isGM: true, isActiveGM: true},
      {id: "player-a", active: true, isGM: false},
      {id: "player-b", active: true, isGM: false}
    ]
  });
  const client = (userId, extra={}) => {
    const coordinator = createMultiplayerActionCoordinator({userId, users: () => hub.userDirectory(), activeGMUserId: "gm-a",
      transport: hub.createEndpoint({userId}), ...extra});
    coordinator.register();
    return coordinator;
  };
  const gm = client("gm-a", {actionIntentResolver: () => ({ok: true, options, services,
    requestContext: {sourceControllerUserIds: ["player-a"], targetControllerUserIds: ["player-b"]}})});
  const playerA = client("player-a");
  client("player-b", {promptPorts: [createTestPromptAdapter({queue: [request => ({
    decision: REACTION_CHOICE_DECISIONS.USE,
    candidateId: request.payload.candidates[0].id
  })]})], ...playerB});
  return {hub, gm, playerA};
}

test("multiplayer authority routes reaction choice to defender controller and commits child plus parent only on GM adapter", async () => {
  const fixture = attackFixture({attackTotal: 18, natural: 13});
  const guardAction = reactiveGuardDefinition();
  const services = guardServices({
    defender: fixture.defender,
    targetActors: fixture.targetActors,
    action: guardAction,
    userId: "player-b"
  });
  const {hub, gm, playerA} = reactionClients({services, options: {
    actor: fixture.attacker,
    action: fixture.actionItem,
    source: {actorId: fixture.attacker.id, actorRef: fixture.attacker.uuid},
    targets: [fixture.target],
    attack: fixture.attack,
    durability: true,
    targetActors: fixture.targetActors,
    persistencePort: fixture.persistencePort
  }});

  await playerA.declareActionIntent({
    intentId: "intent:multiplayer-reaction",
    resolutionId: "resolution:multiplayer-reaction-proof",
    actorRef: fixture.attacker.uuid,
    actionRef: fixture.actionItem.uuid,
    targetRefs: [fixture.target.actorRef]
  });

  const record = gm.getRecord("resolution:multiplayer-reaction-proof");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, resultDiagnostic({state: record.state}));
  assert.equal(fixture.defender.system.resources.health.value, 20);
  assert.equal(fixture.defender.system.resources.reaction.value, 0);
  assert.equal(fixture.attacker.system.resources.action.value, 0);
  assert.equal(record.state.results.attackResolution.results[0].outcome, ATTACK_OUTCOMES.MISS);
  assert.equal(hub.messages.some(message => {
    return message.messageType === MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST
      && message.recipientUserId === "player-b"
      && message.payload.request.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE;
  }), true);
  assert.equal(hub.messages.some(message => {
    return message.messageType === MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_RESULT
      && message.senderUserId === "gm-a";
  }), true);
  const reactionChoiceResponse = hub.messages.find(message => {
    return message.messageType === MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE
      && message.senderUserId === "player-b"
      && message.payload?.response?.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE;
  });
  const operationCountBeforeDuplicate = fixture.persistencePort.operations.length;
  const duplicate = await gm.handleEnvelope({
    ...reactionChoiceResponse,
    messageId: "message:duplicate-reaction-choice-response"
  });

  assert.equal(duplicate.code, MULTIPLAYER_AUTHORITY_CODES.DUPLICATE_REQUEST_RESPONSE);
  assert.equal(duplicate.duplicate, true);
  assert.equal(fixture.persistencePort.operations.length, operationCountBeforeDuplicate);
  assert.equal(fixture.defender.effects.length, 1);
  assert.equal(fixture.defender.system.resources.health.value, 20);
  assert.equal(fixture.defender.system.resources.reaction.value, 0);
  assert.equal(fixture.attacker.system.resources.action.value, 0);
  assert.equal(fixture.persistencePort.operations.every(operation => {
    return operation.type === "createEmbeddedDocuments"
      || operation.type === "updateDocument"
      || operation.type === "updateActor";
  }), true);
});

test("multiplayer authority advances a reaction child roll through the existing request flow", async () => {
  const attacker = actorDocument("attacker", {system: actorSystem({action: 1, reaction: 1, ac: 14})});
  const defender = actorDocument("defender", {
    system: actorSystem({action: 1, reaction: 1, hp: 20, maxHp: 20, ac: 16})
  });
  const targetActors = targetActorsFor(attacker, defender);
  const parentAction = declaredDamageDefinition();
  const parentActionDoc = actionItem(parentAction);
  const disrupt = disruptActionDefinition();
  const target = targetRef(defender.id);
  const services = disruptServices({
    defender,
    attacker,
    targetActors,
    action: disrupt,
    userId: "player-b"
  });
  const persistencePort = createTestDocumentPersistenceAdapter();
  const {hub, gm, playerA} = reactionClients({services, options: {
    actor: attacker,
    action: parentActionDoc,
    source: {actorId: attacker.id, actorRef: attacker.uuid},
    targets: [target],
    durability: true,
    targetActors,
    persistencePort
  }, playerB: {rollProviders: [createPhysicalDiceProvider()], rollContext: {physicalRolls: [{natural: 16, total: 16}]}}});

  await playerA.declareActionIntent({
    intentId: "intent:multiplayer-reaction-child-roll",
    resolutionId: "resolution:multiplayer-reaction-child-roll",
    actorRef: attacker.uuid,
    actionRef: parentActionDoc.uuid,
    targetRefs: [target.actorRef]
  });

  const record = gm.getRecord("resolution:multiplayer-reaction-child-roll");
  const childRollMessage = hub.messages.find(message => {
    return message.messageType === MULTIPLAYER_MESSAGE_TYPES.PENDING_REQUEST
      && message.payload?.request?.type === RESOLUTION_REQUEST_TYPES.ROLL;
  });
  const childRollResponse = hub.messages.find(message => {
    return message.messageType === MULTIPLAYER_MESSAGE_TYPES.REQUEST_RESPONSE
      && message.resolutionId === childRollMessage?.resolutionId;
  });

  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, resultDiagnostic({state: record.state}));
  assert.equal(childRollMessage.recipientUserId, "player-b");
  assert.notEqual(childRollMessage.resolutionId, "resolution:multiplayer-reaction-child-roll");
  assert.equal(childRollMessage.metadata.parentResolutionId, "resolution:multiplayer-reaction-child-roll");
  assert.equal(childRollMessage.payload.request.payload.rollRequest.source.actorId, defender.id);
  assert.equal(childRollResponse.senderUserId, "player-b");
  assert.equal(childRollResponse.payload.response.metadata.rollProvider.type, "physical");
  assert.equal(record.state.results.reactions[0].childResolutionId, childRollMessage.resolutionId);
  assert.equal(record.state.results.reactions[0].childStatus, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(defender.system.resources.reaction.value, 0);
  assert.equal(attacker.system.resources.action.value, 0);
  assert.equal(defender.system.resources.health.value, 15);
});

async function runDisruptScenario({id, roll}) {
  const attacker = actorDocument("attacker", {system: actorSystem({action: 1, reaction: 1, ac: 14})});
  const defender = actorDocument("defender", {
    system: actorSystem({action: 1, reaction: 1, hp: 20, maxHp: 20, ac: 16})
  });
  const targetActors = targetActorsFor(attacker, defender);
  const action = declaredDamageDefinition();
  const actionDoc = actionItem(action);
  const disrupt = disruptActionDefinition();
  const target = targetRef(defender.id);
  const services = disruptServices({
    defender,
    attacker,
    targetActors,
    action: disrupt
  });
  const persistencePort = createTestDocumentPersistenceAdapter();
  const waiting = planStagedActionResolution({
    id,
    actor: attacker,
    action: actionDoc,
    source: {actorId: attacker.id, actorRef: attacker.uuid},
    targets: [target],
    durability: true,
    targetActors,
    services
  });
  assert.equal(waiting.ok, true, resultDiagnostic(waiting));
  assert.equal(waiting.state.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ACTION_DECLARED);
  assert.equal(waiting.state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.REACTION_CHOICE);

  const selected = accept(waiting.state, services);
  const childWaiting = await executeStagedActionResolution({
    state: selected.state.metadata.activeChildResolution,
    actor: defender,
    action: actionItem(disrupt),
    targetActors,
    services: {targetActors},
    authority: GM,
    persistencePort
  });
  assert.equal(childWaiting.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);
  const childReady = await provideRoll(childWaiting.state, roll, {targetActors});
  const childCommitted = await executeStagedActionResolution({
    state: childReady.state,
    actor: defender,
    action: actionItem(disrupt),
    targetActors,
    services: {targetActors},
    authority: GM,
    persistencePort
  });
  assert.equal(childCommitted.ok, true);
  const disrupted = childCommitted.state.results.attackResolution.hits.length > 0;
  const childWithDirective = updateResolutionState(childCommitted.state, {
    results: {
      ...childCommitted.state.results,
      parentDirective: disrupted
        ? {
            type: REACTION_PARENT_DIRECTIVES.CANCEL_PARENT,
            code: "PARENT_INTERRUPTED_BY_TEST_REACTION",
            reason: "Synthetic disruption succeeded."
          }
        : {
            type: REACTION_PARENT_DIRECTIVES.CONTINUE,
            reason: "Synthetic disruption failed."
          }
    }
  });
  const resumedParent = completeStagedReactionChildResolution({
    parentState: selected.state,
    childState: childWithDirective,
    services
  });
  const completed = resumedParent.state.status === RESOLUTION_STATE_STATUS.CANCELLED
    ? resumedParent
    : await executeStagedActionResolution({
        state: resumedParent.state,
        actor: attacker,
        action: actionDoc,
        targetActors,
        services,
        authority: GM,
        persistencePort
      });

  return {
    attacker,
    defender,
    targetActors,
    waiting,
    selected,
    childCommitted,
    completed,
    persistencePort
  };
}

test("Cutting Words on an ability check: a successful check is lowered by its die and judged again (a failed escape)", async () => {
  const escaper = actorDocument("escaper", {system: actorSystem({action: 1, reaction: 1, ac: 14})});
  const bard = actorDocument("bard", {system: actorSystem({action: 1, reaction: 1, hp: 20, ac: 12})});
  const targetActors = targetActorsFor(escaper, bard);
  const escape = {schemaVersion: 1, id: "action:test-escape", label: "Escape", costs: actionCost(), targeting: {type: "self"},
    check: {ability: "agility", skill: "acrobatics", dc: {value: 13}}};
  const trigger = reactorTrigger(bard, words, AUTOMATION_EVENT_TYPES.CHECK_SUCCEEDED);
  const services = bystanderServices({reactor: bard, trigger, targetActors, targets: [targetRef(escaper.id)]});
  // A check an offer made succeed instead stays one, as a save does: the die lowers a roll that no longer counts.
  const offer = {own: true, chooser: "source-controller", label: "x", options: [{value: "charm", label: "Charm", name: "Charm",
    succeed: true, payerRef: escaper.uuid, plan: null}]};
  const charmed = asked => answerRoll(planStagedActionResolution({id: "resolution:cutting-charmed", actor: escaper, action: actionItem(escape),
    source: {actorId: escaper.id, actorRef: escaper.uuid}, targets: [], check: {ability: "agility", skill: "acrobatics", dc: 13,
      roll: {total: 6, die: 2}, inspiration: offer}, targetActors, services: asked}).state, "charm", {services: asked}).state;
  assert.deepEqual(charmed(services).pendingRequests, [], "nothing its die could change, so not asked");
  // Set to Ask it is offered all the same.
  const askedServices = bystanderServices({reactor: bard, targetActors, targets: [targetRef(escaper.id)],
    trigger: reactorTrigger(bard, words, AUTOMATION_EVENT_TYPES.CHECK_SUCCEEDED, {metadata: {reactionPolicy: "ask"}})});
  const state = charmed(askedServices);
  assert.equal(state.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_CHECK_OUTCOME);
  const {resumed: after} = await react(state, {services: askedServices, reactor: bard, action: words});
  assert.deepEqual([after.state.results.checkResolution.success, after.state.results.checkResolution.succeededBy], [true, "Charm"]);

  Object.assign(bard, {system: actorSystem({action: 1, reaction: 1, hp: 20, ac: 12})});
  const waiting = planStagedActionResolution({id: "resolution:cutting-check", actor: escaper, action: actionItem(escape),
    source: {actorId: escaper.id, actorRef: escaper.uuid}, targets: [], check: {ability: "agility", skill: "acrobatics", dc: 13,
      roll: {total: 16, die: 12}}, targetActors, services});
  assert.equal(waiting.ok, true, resultDiagnostic(waiting));
  assert.equal(waiting.state.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_CHECK_OUTCOME, "offered once the check succeeds");
  assert.equal(waiting.state.results.checkResolution.success, true);
  const {resumed} = await react(waiting.state, {services, reactor: bard, action: words});
  assert.equal(resumed.ok, true, resultDiagnostic(resumed));
  assert.deepEqual([resumed.state.results.checkResolution.success, resumed.state.input.check.roll.total], [false, 11],
    "16 less 5 is 11 against DC 13: the escape fails");
});

test("a failed check opens the same window as check.failed, with how far it missed, and a reaction may answer it", async () => {
  const escaper = actorDocument("escaper", {system: actorSystem({action: 1, reaction: 1, ac: 14})});
  const bard = actorDocument("bard", {system: actorSystem({action: 1, reaction: 1, hp: 20, ac: 12})});
  const targetActors = targetActorsFor(escaper, bard);
  const escape = {schemaVersion: 1, id: "action:test-escape", label: "Escape", costs: actionCost(), targeting: {type: "self"},
    check: {ability: "agility", skill: "acrobatics", dc: {value: 13}}};
  const plan = (total, type) => planStagedActionResolution({id: `resolution:failed-${total}-${type}`, actor: escaper, action: actionItem(escape),
    source: {actorId: escaper.id, actorRef: escaper.uuid}, targets: [], check: {ability: "agility", skill: "acrobatics", dc: 13, roll: {total, die: 5}},
    targetActors, services: bystanderServices({reactor: bard, trigger: reactorTrigger(bard, words, type), targetActors, targets: [targetRef(escaper.id)]})}).state;
  const {CHECK_FAILED, CHECK_SUCCEEDED} = AUTOMATION_EVENT_TYPES;
  const failed = plan(9, CHECK_FAILED);
  assert.equal(failed.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_CHECK_OUTCOME);
  const {event} = failed.metadata.reactionWindows.at(-1);
  assert.deepEqual([event.type, event.data.total, event.data.margin, event.source.actorId], [CHECK_FAILED, 9, -4, escaper.id]);
  assert.deepEqual([plan(9, CHECK_SUCCEEDED).pendingRequests, plan(16, CHECK_FAILED).pendingRequests], [[], []], "each outcome tells its own event");
  // A contest nobody it was aimed at takes part in (`Unaffected`) is no failed check; one its opponent's rules win is.
  const foe = targetRef(bard.id);
  const tug = {...escape, id: "action:test-tug", targeting: {type: "single", required: true, count: 1}, check: {skill: "athletics", contest: {skills: ["athletics"]}}};
  const contested = (id, extra) => planStagedActionResolution({id: `resolution:${id}`, actor: escaper, action: actionItem(tug),
    source: {actorId: escaper.id, actorRef: escaper.uuid}, targets: [foe], targetActors, ...extra,
    services: bystanderServices({reactor: bard, trigger: reactorTrigger(bard, words, CHECK_FAILED), targetActors, targets: [targetRef(escaper.id)]})}).state;
  const windows = state => (state.metadata.reactionWindows ?? []).map(window => window.event.type).filter(type => type === CHECK_FAILED);
  const side = outcome => ({check: {skill: "athletics", contest: {skills: ["athletics"]}, opponent: {roller: foe, skill: "athletics", ...(outcome ? {outcome} : {})}}});
  const spared = contested("tug-untouched", {...side(), context: {unaffected: [foe]}});
  assert.deepEqual([spared.results.checkResolution?.success, windows(spared)], [false, []], JSON.stringify(spared.errors));
  assert.deepEqual(windows(contested("tug-lost", side("automatic-success"))), [CHECK_FAILED]);
});

test("Cutting Words on a contest: the opponent's check that held is lowered, and the lost contest is won", async () => {
  const mover = actorDocument("mover", {system: actorSystem({action: 1, reaction: 1, ac: 14})});
  const holder = actorDocument("holder", {system: actorSystem({action: 1, reaction: 1, ac: 14})});
  const bard = actorDocument("bard", {system: actorSystem({action: 1, reaction: 1, hp: 20, ac: 12})});
  const targetActors = targetActorsFor(mover, holder, bard);
  const tug = {schemaVersion: 1, id: "action:test-tug", label: "Tug", costs: actionCost(), targeting: {type: "single", required: true, count: 1},
    check: {skill: "athletics", contest: {skills: ["athletics"]}}};
  const services = bystanderServices({reactor: bard, trigger: reactorTrigger(bard, words, AUTOMATION_EVENT_TYPES.CHECK_SUCCEEDED), targetActors,
    targets: [targetRef(holder.id)]});
  const waiting = planStagedActionResolution({id: "resolution:cutting-contest", actor: mover, action: actionItem(tug),
    source: {actorId: mover.id, actorRef: mover.uuid}, targets: [targetRef(holder.id)], targetActors, services,
    check: {roll: {total: 15, die: 12}, opponent: {roller: targetRef(holder.id), skill: "athletics", roll: {total: 17, die: 14}}}});
  assert.equal(waiting.state.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_CHECK_OUTCOME, resultDiagnostic(waiting));
  assert.equal(waiting.state.results.checkResolution.success, false);
  assert.equal(waiting.state.pendingRequests[0].payload.event.source.id, "holder", "the check that held is its opponent's");
  const {resumed} = await react(waiting.state, {services, reactor: bard, action: words});
  const {success, contest} = resumed.state.results.checkResolution;
  assert.deepEqual([success, contest.total, contest.success], [true, 12, false], "17 less 5 is 12 against 15");
});

/** Scorching Ray at the fixture's defender, its rays rolled. */
function raysAt(fixture, id, totals, services) {
  let state = planStrike(fixture, id, services, {action: actionItem(rays), attack: {modifierTotal: 0, defenseKey: "ac"}}).state;
  for ( const [index, total] of totals.entries() ) {
    const request = state.pendingRequests.find(entry => entry.id === `request:${id}:attack-roll${index ? `:${index + 1}` : ""}`);
    state = answerRoll(state, {natural: total, total}, {request, services}).state;
  }
  return state;
}

const rayOutcomes = state => state.results.attackResolution.results.map(result => [result.targetContext.instance, result.outcome]);

test("Shield against three rays: its raised AC judges every ray at its creature again", async () => {
  const fixture = attackFixture();
  const guardAction = reactiveGuardDefinition();
  const services = guardServices({defender: fixture.defender, targetActors: fixture.targetActors, action: guardAction});
  const waiting = raysAt(fixture, "resolution:rays-shield", [18, 17, 10], services);
  assert.equal(waiting.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ATTACK_OUTCOME, resultDiagnostic({state: waiting}));
  assert.deepEqual(rayOutcomes(waiting), [[0, "hit"], [1, "hit"], [2, "miss"]], "18 and 17 hit AC 16, 10 misses");
  assert.deepEqual(waiting.pendingRequests[0].payload.event.targets.map(target => target.id), ["defender"], "asked once for both hits");
  const {resumed} = await react(waiting, {services, reactor: fixture.defender, action: guardAction, persistencePort: fixture.persistencePort});
  assert.equal(resumed.ok, true, resultDiagnostic(resumed));
  assert.deepEqual(rayOutcomes(resumed.state), [[0, "miss"], [1, "miss"], [2, "miss"]], "AC 21 turns both hits into misses");
});

test("Cutting Words against three rays: its penalty lowers the ray its event showed first, and only that one", async () => {
  const fixture = attackFixture();
  const bard = actorDocument("bard", {system: actorSystem({action: 1, reaction: 1, hp: 20, ac: 12})});
  const targetActors = {...fixture.targetActors, ...targetActorsFor(bard)};
  const trigger = reactorTrigger(bard, words, AUTOMATION_EVENT_TYPES.ATTACK_HIT);
  const services = bystanderServices({reactor: bard, trigger, targetActors, targets: [targetRef(fixture.attacker.id)]});
  // The first ray misses; the event shows the hits, the second ray first.
  const waiting = raysAt({...fixture, targetActors}, "resolution:rays-words", [10, 18, 17], services);
  assert.deepEqual(rayOutcomes(waiting), [[0, "miss"], [1, "hit"], [2, "hit"]], resultDiagnostic({state: waiting}));
  const {resumed} = await react(waiting, {services, reactor: bard, action: words});
  assert.equal(resumed.ok, true, resultDiagnostic(resumed));
  assert.deepEqual(rayOutcomes(resumed.state), [[0, "miss"], [1, "miss"], [2, "hit"]], "18 less 5 is 13: only the second ray misses now");
  assert.deepEqual(resumed.state.input.attack.rolls.map(roll => roll.total), [10, 13, 17]);
  assert.equal(resumed.state.input.attack.roll.total, 10, "the first ray's roll is unchanged");
});

test("a rider forgoing Advantage (Brutal Strike's forgoRollMode) drops every Advantage source, each ray's too, and keeps a Disadvantage (Q51)", async () => {
  const forgone = async (id, rider, attack, {single=false}={}) => {
    const fixture = attackFixture();
    const bard = actorDocument("bard", {system: actorSystem({action: 1, reaction: 1, hp: 20, ac: 12})});
    const targetActors = {...fixture.targetActors, ...targetActorsFor(bard)};
    const forgo = {schemaVersion: 1, id: "action:test-forgo", label: "Forgo", costs: reactionCost(),
      targeting: {type: "single", required: true, count: 1}, rider};
    const trigger = reactorTrigger(bard, forgo, AUTOMATION_EVENT_TYPES.ACTION_DECLARED);
    const services = bystanderServices({reactor: bard, trigger, targetActors, targets: [targetRef(fixture.attacker.id)]});
    // One attack roll (`single`) gets a pre-d20 roll-mode offer; the rays' own rolls do not.
    const waiting = planStrike(fixture, id, services, {action: single ? fixture.actionItem : actionItem(rays),
      attack: {modifierTotal: 0, defenseKey: "ac", ...attack}}).state;
    assert.equal(waiting.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ACTION_DECLARED, resultDiagnostic({state: waiting}));
    // Q50: its prompt says the (unnamed) creature is about to attack, not merely that it uses an Action.
    assert.deepEqual([waiting.pendingRequests[0].payload.label, waiting.pendingRequests[0].payload.labelData],
      ["WILDPATH.REACTIONS.Event.Attack", {name: "WILDPATH.REACTIONS.Event.Someone"}]);
    const {resumed} = await react(waiting, {services, reactor: bard, action: forgo});
    assert.equal(resumed.ok, true, resultDiagnostic(resumed));
    const rolling = planStagedActionResolution({state: resumed.state, services}).state;
    return {attack: resumed.state.input.attack, modes: rolling.pendingRequests.map(entry => entry.payload.rollRequest?.rollMode)};
  };
  // Reckless Attack and Help: both forgone (Q112 default), on the Action and on each ray at the defender.
  const helped = await forgone("resolution:rays-forgo", {forgoRollMode: "advantage"}, {rollMode: "advantage",
    rollModeSources: ["advantage", {mode: "advantage"}], rollModeSourcesByTarget: {defender: [{mode: "advantage"}, {mode: "advantage"}]}});
  assert.deepEqual(helped.modes, ["normal", "normal", "normal"]);
  assert.deepEqual([helped.attack.rollMode, helped.attack.rollModeSources, helped.attack.rollModeSourcesByTarget], ["normal", [], {defender: []}]);
  // A pre-d20 offer adding Advantage (2024 Lucky) is not asked on the attack whose Advantage was forgone; one adding
  // Disadvantage (a foe's Storm Rune) still is.
  const offer = option => ({rollModeOffer: {chooser: "source-controller", rollerName: "Orc", options: [{value: `offer:${option}`,
    name: "Offer", payerRef: "Actor.orc", plan: {ok: true, updates: {}, payments: []}, add: option, label: option}]}});
  const lucky = await forgone("resolution:rays-forgo-lucky", {forgoRollMode: "advantage"}, {rollMode: "advantage",
    rollModeSources: ["advantage"], ...offer("advantage")}, {single: true});
  assert.deepEqual([lucky.modes, lucky.attack.forgoneRollModes], [["normal"], ["advantage"]]);
  assert.deepEqual((await forgone("resolution:rays-forgo-rune", {forgoRollMode: "advantage"}, {rollMode: "advantage",
    rollModeSources: ["advantage"], ...offer("disadvantage")}, {single: true})).modes, [undefined], "the Disadvantage offer is asked");
  // Another creature's Disadvantage stays (Warding Flare's), though two Advantages outweighed it.
  const flared = {rollMode: "advantage", rollModeSources: ["advantage", "advantage", {mode: "disadvantage"}],
    rollModeSourcesByTarget: {defender: [{mode: "advantage"}, {mode: "advantage"}, {mode: "disadvantage"}]}};
  const kept = await forgone("resolution:rays-forgo-flared", {forgoRollMode: "advantage"}, flared);
  assert.deepEqual(kept.modes, ["disadvantage", "disadvantage", "disadvantage"], "only the Advantage goes");
  assert.deepEqual(kept.attack.rollModeSources, [{mode: "disadvantage"}]);
  // A Brutal Strike converted before forgoRollMode says rollMode "normal": it forgoes Advantage the same way.
  assert.deepEqual((await forgone("resolution:rays-forgo-legacy", {rollMode: "normal"}, flared)).modes,
    ["disadvantage", "disadvantage", "disadvantage"]);
  // An item written with another rollMode keeps its old meaning: that mode replaces every source, each ray's too.
  const replaced = await forgone("resolution:rays-legacy-mode", {rollMode: "disadvantage"}, {rollMode: "advantage",
    rollModeSources: ["advantage"], rollModeSourcesByTarget: {defender: [{mode: "advantage"}]}});
  assert.deepEqual([replaced.modes, replaced.attack.rollModeSources, replaced.attack.rollModeSourcesByTarget],
    [["disadvantage", "disadvantage", "disadvantage"], ["disadvantage"], undefined]);
  // Both parts on one rider combine: the Advantage goes and a Disadvantage comes.
  const both = await forgone("resolution:rays-forgo-add", {forgoRollMode: "advantage", addRollMode: "disadvantage"},
    {rollMode: "advantage", rollModeSources: ["advantage"]});
  assert.deepEqual([both.modes, both.attack.rollModeSources], [["disadvantage", "disadvantage", "disadvantage"], [{mode: "disadvantage"}]]);
});

test("Brutal Strike is withdrawn once a Warding Flare gives the attack Disadvantage in its window, and never offered with any (Q112)", async () => {
  const run = async (id, attack, {decline=false}={}) => {
    const fixture = attackFixture();
    const cleric = actorDocument("cleric", {system: actorSystem({action: 1, reaction: 1, hp: 20, ac: 12})});
    const targetActors = {...fixture.targetActors, ...targetActorsFor(cleric)};
    const strike = {schemaVersion: 1, id: "action:test-brutal", label: "Brutal", costs: {allOf: []}, range: {type: "self"},
      targeting: {type: "self"}, rider: {forgoRollMode: "advantage"}};
    const event = AUTOMATION_EVENT_TYPES.ACTION_DECLARED;
    // Brutal Strike's converted predicate; a reaction to its own Action comes after its target's (priority 200).
    const declared = {all: [{equals: {path: "event.data.attackRollMode", value: "advantage"}},
      {equals: {path: "event.data.attackDisadvantaged", value: false}}]};
    const actors = {[cleric.id]: cleric, [fixture.attacker.id]: fixture.attacker};
    const services = {targetActors, reactions: {triggers: [reactorTrigger(cleric, flare, event),
      reactorTrigger(fixture.attacker, strike, event, {predicate: declared, priority: 200})],
      resourcesByActor: {[cleric.id]: reactionResourcesFor(cleric), [fixture.attacker.id]: reactionResourcesFor(fixture.attacker)},
      controllerUserIdsByActor: {[cleric.id]: ["player-b"], [fixture.attacker.id]: ["player-b"]},
      actorDocumentsByActor: actors, actorSystemsByActor: {[cleric.id]: cleric.system, [fixture.attacker.id]: fixture.attacker.system},
      createChildState: ({parentState, candidate, baseChildState}) => createActionResolutionState({...baseChildState,
        actorSystem: actors[candidate.reactor.actorId].system, action: actionItem(candidate.actionDefinition), source: candidate.reactor,
        targets: [], metadata: {...baseChildState.metadata, parentResolutionId: parentState.id}})}};
    const waiting = planStrike(fixture, id, services, {attack: {modifierTotal: 0, defenseKey: "ac", ...attack}}).state;
    const offered = request => request?.payload.candidates?.map(candidate => candidate.actionRef) ?? [request?.type];
    assert.deepEqual(offered(waiting.pendingRequests[0]), [flare.id], "the target's reaction first");
    if ( decline ) {
      const declined = resumeStagedActionResolution({state: waiting, response: declineResponse(waiting.pendingRequests[0]), services});
      return offered(declined.state.pendingRequests[0]);
    }
    const {resumed} = await react(waiting, {services, reactor: cleric, action: flare});
    assert.equal(resumed.ok, true, resultDiagnostic(resumed));
    return offered(planStagedActionResolution({state: resumed.state, services}).state.pendingRequests[0]);
  };
  const reckless = {rollMode: "advantage", rollModeSources: ["advantage"]};
  assert.deepEqual(await run("resolution:brutal-declined", reckless, {decline: true}), ["action:test-brutal"], "no flare: offered");
  assert.deepEqual(await run("resolution:brutal-flared", reckless), [RESOLUTION_REQUEST_TYPES.ROLL],
    "the flare's Disadvantage: withdrawn, the attack rolled");
  // Reckless Attack and Help against another Disadvantage: Advantage outweighs it, but the roll has Disadvantage.
  assert.deepEqual(await run("resolution:brutal-outweighed", {rollMode: "advantage", rollModeSources: ["advantage", "advantage", "disadvantage"]},
    {decline: true}), [RESOLUTION_REQUEST_TYPES.ROLL], "never offered");
});

test("an Ioun Stone of Absorption cancels a spell of its level or lower as it is declared, paid by that level, and the spell is wasted", async () => {
  const {economyResourcesFromActorResources} = await import("../module/helpers/action-economy.mjs");
  const castLevel = {type: "context", path: "event.data.castLevel"};
  const stone = {schemaVersion: 1, id: "action:test-stone", label: "Ioun Stone", counters: true, wastes: true,
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}, {capability: "stone", amount: 1, amountExpression: castLevel}]},
    targeting: {type: "single", required: true, count: 1}};
  const run = async ({id, level, left=20, targets=null, area=false}) => {
    const fixture = attackFixture();
    const bard = actorDocument("bard", {system: actorSystem({reaction: 1, hp: 20, pools: [{id: "stone", value: left, max: 20}]})});
    const targetActors = {...fixture.targetActors, ...targetActorsFor(bard)};
    // Its 2024 Trigger: a spell of level 4 or lower; with `only` (the Rod's), one aimed at it alone and making no area.
    const trigger = reactorTrigger(bard, stone, AUTOMATION_EVENT_TYPES.ACTION_DECLARED, {
      match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT, tagsAll: ["spell"], ...(targets ? {targetActorId: bard.id} : {})},
      predicate: {all: [{atMost: {path: "event.data.castLevel", value: 4}}, ...(targets ? [{atMost: {path: "event.data.targetCount", value: 1}},
        {equals: {path: "event.data.area", value: false}}] : [])]},
      cost: stone.costs});
    const services = bystanderServices({reactor: bard, trigger, targetActors, targets: [targetRef(fixture.attacker.id)],
      resources: economyResourcesFromActorResources(bard.system)});
    const spell = {...declaredDamageDefinition(), metadata: {spellLevel: level}, ...(area ? {targeting: {type: "area", required: false}} : {}),
      ...(targets ? {targeting: {type: "multiple", required: true, count: 3, repeatable: true}} : {})};
    const waiting = planStrike(fixture, id, services, {action: actionItem(spell), targets: targets?.(bard) ?? [fixture.target], attack: undefined}).state;
    if ( waiting.currentStageId !== ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ACTION_DECLARED ) return {offered: false, waiting};
    const {resumed: parent} = await react(waiting, {services, reactor: bard, action: stone});
    return {offered: true, bard, attacker: fixture.attacker, parent};
  };
  const cancelled = await run({id: "resolution:stone-3", level: 3});
  // Q24: cancelled, not completed, so the coordinator runs afterCancelled (afterCountered), never afterCompleted's action.completed.
  assert.equal(cancelled.parent.state.status, RESOLUTION_STATE_STATUS.CANCELLED, resultDiagnostic(cancelled.parent));
  const warning = cancelled.parent.state.warnings.at(-1);
  assert.deepEqual([warning.code, warning.data.directive.data], ["COUNTERED", {wastes: true}], "afterCountered reads wastes here");
  // Its "when you cast" Triggers still hear of it (Q24): a cast, countered, no slot to name (it costs none here).
  const {counteredCastEvent} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const caster = {...cancelled.attacker, toObject: () => ({system: structuredClone(cancelled.attacker.system)})};
  assert.deepEqual(counteredCastEvent({options: {actor: caster}, state: cancelled.parent.state})?.tags
    .filter(tag => ["spell", "cast", "slot", "countered"].includes(tag)), ["spell", "cast", "countered"]);
  assert.equal(cancelled.bard.system.pools[0].value, 17, "three levels of its twenty");
  assert.equal((await run({id: "resolution:stone-5", level: 5})).offered, false, "a level-5 spell is beyond it");
  assert.equal((await run({id: "resolution:stone-left", level: 3, left: 2})).offered, false, "two levels left can't pay for three");
  // The Rod's "targeting only you and doesn't create an area of effect": three darts at it alone are one creature.
  const darts = bard => Array.from({length: 3}, () => targetRef(bard.id));
  assert.equal((await run({id: "resolution:rod-darts", level: 1, targets: darts})).offered, true, "three darts at it alone");
  assert.equal((await run({id: "resolution:rod-two", level: 1, targets: bard => [targetRef(bard.id), targetRef("defender")]})).offered, false,
    "a second creature targeted");
});

test("action.declared carries its area's placement (areaPoints), which a reaction's predicate reads, and nothing without one", async () => {
  const offered = areaPoints => {
    const fixture = attackFixture();
    const watcher = actorDocument("watcher", {system: actorSystem({reaction: 1, hp: 20})});
    const look = {schemaVersion: 1, id: "action:test-look", label: "Look", costs: reactionCost(), range: {type: "self"}, targeting: {type: "self"}};
    const trigger = reactorTrigger(watcher, look, AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
      {predicate: {equals: {path: "event.data.areaPoints.0.x", value: 125}}});
    const services = {targetActors: {...fixture.targetActors, ...targetActorsFor(watcher)}, reactions: {triggers: [trigger],
      resourcesByActor: {[watcher.id]: reactionResourcesFor(watcher)}, controllerUserIdsByActor: {[watcher.id]: ["player-b"]},
      actorDocumentsByActor: {[watcher.id]: watcher}, actorSystemsByActor: {[watcher.id]: watcher.system}}};
    const spell = declaredDamageDefinition();
    const waiting = planStagedActionResolution({id: `resolution:area-points-${Boolean(areaPoints)}`, actor: fixture.attacker,
      action: actionItem(spell), source: {actorId: fixture.attacker.id, actorRef: fixture.attacker.uuid}, targets: [fixture.target],
      ...(areaPoints ? {context: {areaPoints}} : {}), durability: true, targetActors: services.targetActors, services}).state;
    return waiting.currentStageId === ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ACTION_DECLARED;
  };
  assert.deepEqual([offered([{x: 125, y: 25}]), offered(null)], [true, false]);
});

test("action.declared says how an attack is made: a reaction to a melee attack is asked as it is declared, one to a ranged is not", () => {
  const offered = kind => {
    const fixture = attackFixture();
    const watcher = actorDocument("watcher", {system: actorSystem({reaction: 1, hp: 20})});
    const look = {schemaVersion: 1, id: "action:test-look", label: "Look", costs: reactionCost(), range: {type: "self"}, targeting: {type: "self"}};
    const trigger = reactorTrigger(watcher, look, AUTOMATION_EVENT_TYPES.ACTION_DECLARED, {match: {tagsAll: [kind]}});
    const services = bystanderServices({reactor: watcher, trigger, targetActors: {...fixture.targetActors, ...targetActorsFor(watcher)}});
    return planStrike(fixture, `resolution:declared-${kind}`, services).state.currentStageId === ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ACTION_DECLARED;
  };
  assert.deepEqual([offered("melee"), offered("ranged")], [true, false]);
});

test("a rider's added roll mode (Warding Flare's Disadvantage) is one more source: it cancels an Advantage, and only at its creature's rays", async () => {
  const flared = async attack => {
    const fixture = attackFixture();
    const cleric = actorDocument("cleric", {system: actorSystem({action: 1, reaction: 1, hp: 20, ac: 12})});
    const targetActors = {...fixture.targetActors, ...targetActorsFor(cleric)};
    const trigger = reactorTrigger(cleric, flare, AUTOMATION_EVENT_TYPES.ACTION_DECLARED);
    const services = bystanderServices({reactor: cleric, trigger, targetActors, targets: []});
    const id = `resolution:flare-${attack.rollMode}`;
    const waiting = planStrike(fixture, id, services, {action: actionItem(rays), attack: {modifierTotal: 0, defenseKey: "ac", ...attack}}).state;
    assert.equal(waiting.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_ACTION_DECLARED, resultDiagnostic({state: waiting}));
    const {resumed} = await react(waiting, {services, reactor: cleric, action: flare});
    assert.equal(resumed.ok, true, resultDiagnostic(resumed));
    const rolling = planStagedActionResolution({state: resumed.state, services}).state;
    return {attack: resumed.state.input.attack, modes: rolling.pendingRequests.map(entry => entry.payload.rollRequest?.rollMode)};
  };
  // Advantage at the defender (each ray's own sources) and at a creature not attacked: only the defender's gain it.
  const advantaged = await flared({rollMode: "advantage", rollModeSourcesByTarget: {defender: [{mode: "advantage"}], other: [{mode: "advantage"}]}});
  assert.deepEqual(advantaged.modes, ["normal", "normal", "normal"], "Advantage and Disadvantage: a straight roll");
  assert.deepEqual(advantaged.attack.rollModeSourcesByTarget, {defender: [{mode: "advantage"}, {mode: "disadvantage"}], other: [{mode: "advantage"}]});
  assert.deepEqual([advantaged.attack.rollMode, advantaged.attack.rollModeSources], ["normal", ["advantage", {mode: "disadvantage"}]]);
  const plain = await flared({rollMode: "normal"});
  assert.deepEqual(plain.modes, ["disadvantage", "disadvantage", "disadvantage"], "a straight attack: Disadvantage");
});

test("a certain decoy (Illusory Self: a constant 1 at least 1) makes even a critical hit a miss, naming the reaction that made it", async () => {
  const fixture = attackFixture({attackTotal: 25, natural: 20});
  const self = {schemaVersion: 1, id: "action:test-illusory-self", label: "Illusory Self", costs: reactionCost(), targeting: {type: "self"},
    rider: {missChance: {dice: {type: "constant", value: 1}, atLeast: 1}}};
  const services = guardServices({defender: fixture.defender, targetActors: fixture.targetActors, action: self});
  const waiting = planStrike(fixture, "resolution:illusory-self", services);
  const {resumed} = await react(waiting.state, {services, reactor: fixture.defender, action: self, persistencePort: fixture.persistencePort});
  const [result] = resumed.state.results.attackResolution.results;
  assert.deepEqual([result.outcome, result.decoy, result.decoyFrom], [ATTACK_OUTCOMES.MISS, true, "action:test-illusory-self"],
    "spendDecoys spends only the effect whose reaction this is");
});

/* -------------------------------------------- */
/*  Damage committed on the creature's health at commit (two Actions, one snapshot)  */
/* -------------------------------------------- */

const liveSnapshot = actor => structuredClone(actor.system);

/** Two creatures' 6-damage Actions on one defender at `hp`, both planned before either commits. */
function twoStrikes(hp=14) {
  const defender = actorDocument("defender", {system: actorSystem({hp, maxHp: 20})});
  const first = actorDocument("first", {system: actorSystem()});
  const second = actorDocument("second", {system: actorSystem()});
  const targetActors = targetActorsFor(first, second, defender);
  const action = actionItem(declaredDamageDefinition({damage: 6}));
  const plan = attacker => planStagedActionResolution({id: `resolution:strike-${attacker.id}`, actor: attacker, action,
    source: {actorId: attacker.id, actorRef: attacker.uuid}, targets: [targetRef(defender.id)], durability: true, targetActors});
  const commit = (attacker, planned, persistencePort=createTestDocumentPersistenceAdapter()) => executeStagedActionResolution({
    state: planned.state, actor: attacker, action, targetActors, authority: GM, persistencePort,
    services: {targetActors, snapshotActor: liveSnapshot}});
  return {defender, first, second, plan, commit};
}

const damageOf = state => state.mutationPlans.find(entry => entry.type === "durabilityDamage").plan;

test("two Actions' damage planned from one snapshot both land: the second on the 8 the first left", async () => {
  const {defender, first, second, plan, commit} = twoStrikes(14);
  const plans = [plan(first), plan(second)];
  assert.deepEqual(plans.map(planned => [damageOf(planned.state).from, damageOf(planned.state).to]), [[14, 8], [14, 8]]);
  const one = await commit(first, plans[0]);
  const two = await commit(second, plans[1]);
  assert.equal(one.ok && two.ok, true, resultDiagnostic(two));
  assert.equal(defender.system.resources.health.value, 2);
  const committed = damageOf(two.state);
  assert.deepEqual([committed.from, committed.to, committed.rebased], [8, 2, true], "the chat card and dying read what was written");
  assert.equal(damageOf(one.state).rebased, undefined, "a plan that was not stale commits as planned");
});

test("healing that lands between plan and commit is kept, and a planned drop to 0 that no longer happens is no drop", async () => {
  const {defender, first, plan, commit} = twoStrikes(4);
  const planned = plan(first);
  assert.equal(damageOf(planned.state).to, 0, "planned on 4 Hit Points");
  defender.system.resources.health.value = 10;
  const committed = await commit(first, planned);
  assert.equal(committed.ok, true, resultDiagnostic(committed));
  assert.equal(defender.system.resources.health.value, 4);
  const damage = damageOf(committed.state);
  assert.deepEqual([damage.from, damage.to, damage.zeroHpUnchecked], [10, 4, undefined]);
  assert.equal(dyingAfterChange({change: damage}), null, "no false Unconscious");
});

test("an Action whose payment fails takes back only its own damage; the other Action's stays and nothing is spent", async () => {
  const {defender, first, second, plan, commit} = twoStrikes(14);
  const plans = [plan(first), plan(second)];
  assert.equal((await commit(first, plans[0])).ok, true);
  const failing = createTestDocumentPersistenceAdapter({failOn: operation => (operation.actorRef === second.uuid)});
  const failed = await commit(second, plans[1], failing);
  assert.equal(failed.ok, false);
  assert.equal(failed.state.results.actionResult.steps.at(-1).data.transaction.rolledBack, true);
  assert.equal(defender.system.resources.health.value, 8, "the first Action's 6 stays");
  assert.deepEqual([first.system.resources.action.value, second.system.resources.action.value], [0, 1]);
});

test("a reaction healing the damaged creature commits first; the Action's damage then lands on the healed Hit Points", async () => {
  const defender = actorDocument("defender", {system: actorSystem({hp: 14, maxHp: 20})});
  const attacker = actorDocument("attacker", {system: actorSystem()});
  const targetActors = targetActorsFor(attacker, defender);
  const action = actionItem(declaredDamageDefinition({damage: 6}));
  const mend = {schemaVersion: 1, id: "action:test-mend", label: "Mend", costs: reactionCost(), targeting: {type: "self", required: true},
    healing: [{id: "mend", healingType: "healing", expression: {type: "constant", value: 5}}]};
  const trigger = reactorTrigger(defender, mend, AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED,
    {match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT, targetActorId: defender.id}});
  const base = guardServices({defender, targetActors, action: mend});
  const services = {...base, snapshotActor: liveSnapshot, reactions: {...base.reactions, triggers: [trigger],
    createChildState: ({candidate, baseChildState}) => createActionResolutionState({...baseChildState, actorSystem: defender.system,
      action: actionItem(mend), source: candidate.reactor, targets: [targetRef(defender.id)], durability: true})}};
  const persistencePort = createTestDocumentPersistenceAdapter();
  const waiting = planStagedActionResolution({id: "resolution:mend", actor: attacker, action, source: {actorId: attacker.id,
    actorRef: attacker.uuid}, targets: [targetRef(defender.id)], durability: true, targetActors, services});
  assert.equal(waiting.state.currentStageId, ACTION_PIPELINE_STAGE_IDS.REACTION_AFTER_DAMAGE, resultDiagnostic(waiting));
  const {resumed} = await react(waiting.state, {services, reactor: defender, action: mend, persistencePort});
  assert.equal(defender.system.resources.health.value, 19, "healed before the damage commits");
  const committed = await executeStagedActionResolution({state: resumed.state, actor: attacker, action, targetActors, services,
    authority: GM, persistencePort});
  assert.equal(committed.ok, true, resultDiagnostic(committed));
  assert.equal(defender.system.resources.health.value, 13, "6 from the healed 19, not the planned 14 -> 8");
  assert.deepEqual([damageOf(committed.state).from, damageOf(committed.state).to], [19, 13]);
  assert.equal(defender.system.resources.reaction.value, 0);
  assert.equal(persistencePort.operations.filter(operation => (operation.actorRef === defender.uuid)
    && (operation.updates?.["system.resources.reaction.value"] === 0)).length, 1, "its Reaction is spent once");
});

test("the events an Action offers reactions on: none of its attack roll, its save's roll or outcome", () => {
  const asked = input => {
    const seen = [];
    const fixture = attackFixture({attackTotal: input.total ?? 18});
    const planned = planStagedActionResolution({id: "resolution:asked", actor: fixture.attacker,
      source: {actorId: fixture.attacker.id, actorRef: fixture.attacker.uuid},
      targets: [fixture.target], targetActors: fixture.targetActors, durability: true, ...input.use(fixture),
      services: {targetActors: fixture.targetActors, reactions: {discover: ({event}) => { seen.push(event.type); return {triggers: []}; }}}});
    assert.equal(planned.ok, true, resultDiagnostic(planned));
    return [...new Set(seen)];
  };
  const strike = fixture => ({action: fixture.actionItem, attack: fixture.attack, damageRolls: {}});
  const ward = {schemaVersion: 1, id: "action:test-ward", label: "Ward", costs: actionCost(), targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 13}}, damage: [{id: "d", expression: {type: "constant", value: 4}, damageType: "fire", saveOutcomePolicy: "half"}]};
  const saved = total => ({use: () => ({action: actionItem(ward), save: {ability: "agility", dc: 13, roll: {total, die: 10}}})});
  assert.deepEqual(asked({use: strike}).filter(type => /^attack/.test(type)), ["attack.hit"]);
  assert.deepEqual(asked({use: strike, total: 3}).filter(type => /^attack/.test(type)), ["attack.miss"]);
  for ( const total of [18, 3] ) assert.deepEqual(asked(saved(total)), ["action.declared", "damage.applied"], `save ${total}`);
});
