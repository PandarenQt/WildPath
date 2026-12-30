import {test} from "node:test";
import {projectPendingRequestPayloadForChooser, projectResolutionResultForDisclosure, sanitizeResolutionResultForTransport} from "../module/helpers/multiplayer-authority.mjs";
import {createResolutionCardViewModel} from "../module/helpers/chat-card-view-model.mjs";
import assert from "node:assert/strict";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {
  RESOLUTION_PIPELINE_CODES,
  RESOLUTION_REQUEST_TYPES,
  RESOLUTION_STATE_STATUS
} from "../module/helpers/resolution-state.mjs";
import {ROLL_TYPES, rollBounds, rollFormulaForRequest} from "../module/helpers/rolls.mjs";
import {targetLookupRefs} from "../module/helpers/target-actor-refs.mjs";
import {AUTOMATION_EVENT_TYPES} from "../module/helpers/automation-events.mjs";
import {
  createPhysicalDiceProvider,
  createTestRollProvider,
  executeRollRequest
} from "../module/resolvers/roll-provider-resolver.mjs";
import {
  ACTION_PIPELINE_STAGE_IDS,
  createActionResolutionState,
  executeStagedActionResolution,
  planStagedActionResolution,
  resumeStagedActionResolution
} from "../module/resolvers/action-pipeline-resolver.mjs";
import {resolveActorResourcePayment} from "../module/resolvers/resource-resolver.mjs";
import {actorSystem as baseSystem, targetActorSystem, actionItem, configurableDefinition, target, legacyAction} from "./fixtures/action-pipeline.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";

const actorSystem = (value=1, {resources, pools}={}) => baseSystem({resources: {action: {value, max: 1}, ...resources}, pools});

function statistic(domain, totalModifier) {
  return {
    totalModifier,
    trace: {domain, total: totalModifier, applied: [{id: `${domain}:test`, value: totalModifier}]}
  };
}

function actorWithCalls(id, calls, {system=actorSystem(1), fail=false, statistics={}}={}) {
  return {
    id,
    name: id,
    type: "character",
    system,
    getStatistic(domains) {
      return [domains].flat().map(domain => statistics[domain]).find(Boolean) ?? null;
    },
    async update(updates) {
      calls.push({actorId: id, updates});
      if ( fail ) throw new Error(`update failed for ${id}`);
      return true;
    }
  };
}

/** Answers the first pending request with `value`, or with what it returns for that request. */
const respond = (state, value, services={}) => {
  const [request] = state.pendingRequests;
  return resumeStagedActionResolution({state, services, response: {resolutionId: state.id, requestId: request.id, type: request.type,
    value: typeof value === "function" ? value(request) : value}});
};
/** The full RollResult these fields are, for the request it answers. */
const rollOf = fields => ({payload: {rollRequest}, resolutionId}) => ({requestId: rollRequest.id, resolutionId, type: rollRequest.type, ...fields});
/** Answers the plan's first pending roll: the formula it asked for, and what comes `next`. */
const answerStep = ({state}, value) => ({formula: rollFormulaForRequest(state.pendingRequests[0].payload.rollRequest).formula, next: respond(state, value)});
/** An orc of this Armor Class as an attack's one target. */
const orcAt = ac => ({required: true, candidates: [{id: "orc", target: target("orc", {defenses: {ac: {value: ac}}}),
  actor: {id: "actor-orc"}, disposition: "enemy", kind: "creature"}]});

function attackDefinition() {
  return {
    schemaVersion: 1,
    id: "action:aimed-strike",
    label: "Aimed Strike",
    costs: {allOf: []},
    attack: {
      type: "melee",
      statistic: "weapon",
      defenseKey: "ac"
    }
  };
}

function targetedDefinition() {
  return {
    schemaVersion: 1,
    id: "action:point",
    label: "Point",
    costs: {allOf: []},
    targeting: {
      type: "single",
      required: true,
      count: 1
    }
  };
}

test("ActionPipeline plans a complete action without waiting and records expected stage sequence", () => {
  const result = planStagedActionResolution({
    id: "resolution:no-wait",
    actorSystem: actorSystem(1),
    action: legacyAction(),
    source: {actorId: "actor-source"}
  });

  assert.equal(result.ok, true);
  assert.equal(result.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.deepEqual(result.state.trace.map(entry => entry.stageId), [
    ACTION_PIPELINE_STAGE_IDS.CONFIGURATION,
    ACTION_PIPELINE_STAGE_IDS.TARGETING,
    ACTION_PIPELINE_STAGE_IDS.RANGE,
    ACTION_PIPELINE_STAGE_IDS.WILLING,
    ACTION_PIPELINE_STAGE_IDS.DRAW,
    ACTION_PIPELINE_STAGE_IDS.CHECK_ROLL,
    ACTION_PIPELINE_STAGE_IDS.CHECK_OUTCOME,
    ACTION_PIPELINE_STAGE_IDS.ATTACK_ROLL,
    ACTION_PIPELINE_STAGE_IDS.ATTACK_OUTCOME,
    ACTION_PIPELINE_STAGE_IDS.SAVE_ROLL,
    ACTION_PIPELINE_STAGE_IDS.SAVE_OUTCOME,
    ACTION_PIPELINE_STAGE_IDS.DAMAGE_ROLL,
    ACTION_PIPELINE_STAGE_IDS.DAMAGE,
    ACTION_PIPELINE_STAGE_IDS.HEALING_ROLL,
    ACTION_PIPELINE_STAGE_IDS.HEALING,
    ACTION_PIPELINE_STAGE_IDS.EFFECTS,
    ACTION_PIPELINE_STAGE_IDS.CONCENTRATION,
    ACTION_PIPELINE_STAGE_IDS.PAYMENT,
    ACTION_PIPELINE_STAGE_IDS.READY_TO_COMMIT
  ]);
  assert.equal(result.state.results.actionResult.mutationPlans.length, 1);
});

test("ActionPipeline pauses for required configuration and resumes with the resolved configuration", () => {
  const waiting = planStagedActionResolution({
    id: "resolution:configuration",
    actorSystem: actorSystem(1),
    action: actionItem(configurableDefinition()),
    source: {actorId: "actor-source"}
  });
  const resumed = resumeStagedActionResolution({
    state: waiting.state,
    response: {
      resolutionId: "resolution:configuration",
      requestId: "request:resolution:configuration:configuration",
      type: RESOLUTION_REQUEST_TYPES.ACTION_CONFIGURATION,
      value: {
        choices: {
          stance: true
        }
      }
    }
  });

  assert.equal(waiting.code, RESOLUTION_PIPELINE_CODES.WAITING);
  assert.equal(waiting.state.status, RESOLUTION_STATE_STATUS.AWAITING_CONFIGURATION);
  assert.equal(waiting.state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.ACTION_CONFIGURATION);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.equal(resumed.state.configuration.choices[0].id, "stance");
});

test("ActionPipeline reads only choices from a configuration answer, never the chooser's effective definition", () => {
  // The intent path is closed at the transport boundary (sanitizeActionIntentPayload keeps choices only).
  const forged = {...configurableDefinition(), label: "Forged",
    damage: [{id: "forged", expression: {type: "constant", value: 999}, damageType: "fire"}]};
  const waiting = planStagedActionResolution({
    id: "resolution:forged-answer",
    actorSystem: actorSystem(1),
    action: actionItem(configurableDefinition()),
    source: {actorId: "actor-source"}
  });
  const resumed = resumeStagedActionResolution({
    state: waiting.state,
    response: {
      resolutionId: "resolution:forged-answer",
      requestId: "request:resolution:forged-answer:configuration",
      type: RESOLUTION_REQUEST_TYPES.ACTION_CONFIGURATION,
      value: {configuration: {effectiveDefinition: forged, choices: {}}}
    }
  });
  assert.notEqual(resumed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT,
    "a forged resolved configuration without the required choice does not satisfy configuration");
  assert.equal(resumed.state.actionDefinition.label, "Focused Stance");
});

test("ActionPipeline refuses a required target with nothing targeted or offered", () => {
  const waiting = planStagedActionResolution({
    id: "resolution:targets",
    actorSystem: actorSystem(1),
    action: actionItem(targetedDefinition()),
    source: {actorId: "actor-source"}
  });

  // No empty chooser (live round 11: Cape of the Mountebank's damage opened "Choose targets" with no one in it).
  assert.equal(waiting.ok, false);
  assert.equal(waiting.state.status, RESOLUTION_STATE_STATUS.FAILED);
  assert.equal(waiting.state.errors.at(-1).code, "NO_TARGETS");
  assert.equal(waiting.state.pendingRequests.length, 0);
});

test("ActionPipeline target refinement accepts only decisions about the authority's own candidates", () => {
  const plan = id => planStagedActionResolution({
    id,
    actorSystem: actorSystem(1),
    action: actionItem(targetedDefinition()),
    source: {actorId: "actor-source"},
    targeting: {
      required: true,
      refinementPolicy: {maxSelections: 1},
      candidates: ["orc", "goblin"].map(name => ({id: name, target: target(name), actor: {id: `actor-${name}`},
        disposition: "enemy", kind: "creature"}))
    }
  });
  const answer = (waiting, value) => resumeStagedActionResolution({
    state: waiting.state,
    response: {resolutionId: waiting.state.id, requestId: `request:${waiting.state.id}:target-refinement`,
      type: RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT, value}
  });

  const waiting = plan("resolution:refine");
  assert.equal(waiting.state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT);
  // Overriding the authority's policy does not lift the one-target limit.
  assert.equal(answer(plan("resolution:policy"), {targeting: {refinementPolicy: {}}}).ok, false);
  // A target that was never offered is rejected.
  assert.equal(answer(plan("resolution:ghost"), {decisions: [{operation: "select", targetId: "ghost"}]}).ok, false);
  // A valid decision about an offered candidate resolves to exactly that selection.
  const resumed = answer(waiting, {decisions: [{operation: "deselect", targetId: "goblin"}]});
  assert.equal(resumed.ok, true, JSON.stringify(resumed.state.errors));
  assert.equal(resumed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.deepEqual(resumed.state.results.actionResult.context.targets.map(entry => entry.id), ["orc"]);
});

test("a refinement prompt starts from the authority's default selection, so keeping one of three resolves to it", async () => {
  const {createFoundryV14PromptAdapter, limitTicks} = await import("../module/adapters/foundry-v14-prompt-adapter.mjs");
  const waiting = planStagedActionResolution({
    id: "resolution:keep-one",
    actorSystem: actorSystem(1),
    action: actionItem(targetedDefinition()),
    source: {actorId: "actor-source"},
    targeting: {
      required: true,
      refinementPolicy: {maxSelections: 1},
      candidates: ["orc", "goblin", "kobold"].map(name => ({id: name, target: target(name), actor: {id: `actor-${name}`},
        disposition: "enemy", kind: "creature"}))
    }
  });
  const request = waiting.state.pendingRequests[0];
  assert.deepEqual(request.payload.candidates.map(candidate => candidate.selected), [true, true, true],
    "the default selection (all eligible) is shown");
  let rendered = "";
  const prompt = createFoundryV14PromptAdapter({DialogV2: {input: async ({content}) => {
    rendered = content;
    return {targetIds: ["goblin"]}; // the Player unticks Orc and Kobold
  }}});
  const answer = await prompt.request(request, {isGM: true});
  assert.equal((rendered.match(/ checked/g) ?? []).length, 3);
  // One more than it may keep would be refused and lose the Action: Confirm waits, and the list says how many.
  assert.match(rendered, /data-max="1">\s*<legend>WILDPATH\.PROMPT\.TargetRefinementUpTo/u);
  let ticked = 3, changed = null;
  const shut = [];
  const list = {dataset: {max: "1"}, querySelectorAll: () => ({length: ticked}), addEventListener: (_type, listener) => { changed = listener; }};
  limitTicks({querySelectorAll: () => [list], querySelector: () => ({toggleAttribute: (name, on) => shut.push([name, on])})});
  ticked = 1;
  changed();
  assert.deepEqual(shut, [["disabled", true], ["disabled", false]]);
  assert.deepEqual(answer.value.decisions, [
    {operation: "deselect", targetId: "orc"},
    {operation: "deselect", targetId: "kobold"}
  ]);
  const resumed = resumeStagedActionResolution({state: waiting.state, response: {resolutionId: waiting.state.id,
    requestId: request.id, type: RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT, value: answer.value}});
  assert.equal(resumed.ok, true, JSON.stringify(resumed.state.errors));
  assert.deepEqual(resumed.state.results.actionResult.context.targets.map(entry => entry.id), ["goblin"]);
});

test("ActionPipeline requests an attack RollResult and resumes without rerunning prior stages", () => {
  const waiting = planStagedActionResolution({
    id: "resolution:roll",
    actorSystem: actorSystem(1),
    action: actionItem(attackDefinition()),
    source: {actorId: "actor-source"},
    targeting: {
      required: true,
      candidates: [{
        id: "orc",
        target: target("orc", {defenses: {ac: {value: 12}}}),
        actor: {id: "actor-orc", name: "Orc"},
        disposition: "enemy",
        kind: "creature"
      }]
    }
  });
  const resumed = resumeStagedActionResolution({
    state: waiting.state,
    response: {
      resolutionId: "resolution:roll",
      requestId: "request:resolution:roll:attack-roll",
      type: RESOLUTION_REQUEST_TYPES.ROLL,
      value: {
        total: 17,
        die: 12
      }
    }
  });

  assert.equal(waiting.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);
  assert.equal(waiting.state.pendingRequests[0].expectedResponseType, "roll-result");
  assert.equal(waiting.state.pendingRequests[0].payload.rollRequest.type, ROLL_TYPES.ATTACK);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.deepEqual(resumed.state.rollResults.map(result => result.roll.total), [17]);
  assert.deepEqual(resumed.state.rollResults.map(result => result.rollResult.natural), [12]);
  assert.equal(resumed.state.trace.filter(entry => entry.stageId === ACTION_PIPELINE_STAGE_IDS.CONFIGURATION).length, 1);
  assert.equal(resumed.state.results.actionResult.consequences.some(entry => entry.type === "attackResolved"), true);
});

test("ActionPipeline attack outcome snapshots target defense from targetActors before initial resolution", () => {
  const targetActor = actorWithCalls("actor-orc", [], {
    system: {
      ...targetActorSystem(14, 20),
      defenses: {ac: {value: 13}}
    },
    statistics: {
      "defense.ac": statistic("defense.ac", 2)
    }
  });
  const targetActors = {"actor:actor-orc": targetActor};
  const waiting = planStagedActionResolution({
    id: "resolution:actor-defense",
    actorSystem: actorSystem(1),
    action: actionItem(attackDefinition()),
    source: {actorId: "actor-source"},
    targeting: {
      required: true,
      candidates: [{
        id: "orc",
        target: target("orc", {actorId: "actor-orc"}),
        actor: {id: "actor-orc", name: "Orc"},
        disposition: "enemy",
        kind: "creature"
      }]
    },
    targetActors
  });
  const resumed = resumeStagedActionResolution({
    state: waiting.state,
    response: {
      resolutionId: "resolution:actor-defense",
      requestId: "request:resolution:actor-defense:attack-roll",
      type: RESOLUTION_REQUEST_TYPES.ROLL,
      value: {
        total: 16,
        die: 16
      }
    },
    services: {targetActors}
  });

  assert.equal(resumed.ok, true);
  assert.equal(resumed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.equal(resumed.state.input.attack.targetContexts[0].defenses.ac.value, 15);
  assert.equal(resumed.state.results.attackResolution.results[0].defense.value, 15);
  assert.equal(resumed.state.results.attackResolution.hits.length, 1);
});

test("ActionPipeline resumes an attack from a physical RollResult and commits through ready-to-commit", async () => {
  const sourceCalls = [];
  const targetCalls = [];
  const actor = actorWithCalls("actor-source", sourceCalls, {system: actorSystem(1)});
  const action = actionItem(attackDefinition());
  const targetActor = actorWithCalls("actor-orc", targetCalls, {
    system: targetActorSystem(14, 20)
  });
  const targetActors = {"actor:actor-orc": targetActor};
  const waiting = planStagedActionResolution({
    id: "resolution:physical-attack",
    actor,
    action,
    source: {actorId: "actor-source"},
    targeting: {
      required: true,
      candidates: [{
        id: "orc",
        target: target("orc", {actorId: "actor-orc", defenses: {ac: {value: 12}}}),
        actor: {id: "actor-orc", name: "Orc"},
        disposition: "enemy",
        kind: "creature"
      }]
    },
    damage: {
      components: [{id: "slash", amount: 6, damageType: "slashing"}]
    },
    durability: true,
    targetActors
  });
  const rollRequest = waiting.state.pendingRequests[0].payload.rollRequest;
  const provided = await executeRollRequest({
    request: rollRequest,
    providers: [createPhysicalDiceProvider()],
    context: {
      physicalRolls: {
        [rollRequest.id]: {
          requestId: rollRequest.id,
          resolutionId: rollRequest.resolutionId,
          type: rollRequest.type,
          natural: 12,
          total: 17
        }
      }
    }
  });
  const resumed = resumeStagedActionResolution({
    state: waiting.state,
    response: {
      resolutionId: waiting.state.id,
      requestId: rollRequest.id,
      type: RESOLUTION_REQUEST_TYPES.ROLL,
      value: provided.result
    },
    services: {targetActors}
  });
  const committed = await executeStagedActionResolution({
    state: resumed.state,
    actor,
    action,
    targetActors,
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(waiting.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);
  assert.equal(rollRequest.type, ROLL_TYPES.ATTACK);
  assert.equal(provided.ok, true);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.equal(resumed.state.rollResults[0].rollResult.provenance.type, "physical");
  assert.equal(committed.ok, true);
  assert.equal(committed.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(targetCalls, [{actorId: "actor-orc", updates: {"system.resources.health.value": 8}}]);
  assert.deepEqual(sourceCalls, []);
  assert.equal(committed.state.stageStatuses[ACTION_PIPELINE_STAGE_IDS.COMMIT], "completed");
});

test("ActionPipeline planning produces mutation plans without mutating the source actor", () => {
  const calls = [];
  const actor = actorWithCalls("actor-source", calls, {system: actorSystem(1)});
  const result = planStagedActionResolution({
    id: "resolution:preview",
    actor,
    action: legacyAction()
  });

  assert.equal(result.ok, true);
  assert.equal(result.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.deepEqual(calls, []);
  assert.deepEqual(result.state.mutationPlans[0].plan.updates, {
    "system.resources.action.value": 0
  });
});

test("ActionPipeline executes an already ready-to-commit state", async () => {
  const calls = [];
  const actor = actorWithCalls("actor-source", calls, {system: actorSystem(1)});
  const action = legacyAction();
  const planned = planStagedActionResolution({
    id: "resolution:execute-ready",
    actor,
    action
  });
  const result = await executeStagedActionResolution({
    state: planned.state,
    actor,
    action
  });

  assert.equal(planned.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.equal(result.ok, true);
  assert.equal(result.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(calls, [{actorId: "actor-source", updates: {"system.resources.action.value": 0}}]);
  assert.equal(result.state.stageStatuses[ACTION_PIPELINE_STAGE_IDS.COMMIT], "completed");
});

test("ActionPipeline executes target save, damage, and transactional commit through existing resolvers", async () => {
  const sourceCalls = [];
  const targetCalls = [];
  const actor = actorWithCalls("actor-source", sourceCalls, {system: actorSystem(1)});
  const targetActor = actorWithCalls("actor-ogre", targetCalls, {
    system: targetActorSystem(14, 20)
  });
  const result = await executeStagedActionResolution({
    id: "resolution:commit",
    actor,
    action: legacyAction(),
    targeting: {
      required: true,
      candidates: [{
        id: "ogre",
        target: target("ogre", {
          actorId: "actor-ogre",
          saves: {
            dex: {total: 9, die: 4}
          }
        }),
        actor: {id: "actor-ogre", name: "Ogre"},
        disposition: "enemy",
        kind: "creature"
      }]
    },
    save: {
      saveKey: "dex",
      dc: {value: 15}
    },
    damage: {
      saveOutcomePolicy: {
        success: "half",
        failure: "full"
      },
      components: [{id: "burst", amount: 6, damageType: "fire"}]
    },
    durability: true,
    targetActors: {"actor:actor-ogre": targetActor},
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, true);
  assert.equal(result.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(targetCalls, [{actorId: "actor-ogre", updates: {"system.resources.health.value": 8}}]);
  assert.deepEqual(sourceCalls, [{actorId: "actor-source", updates: {"system.resources.action.value": 0}}]);
  assert.equal(result.state.events.at(-1).type, AUTOMATION_EVENT_TYPES.PAYMENT_COMMITTED);
  assert.equal(result.state.stageStatuses[ACTION_PIPELINE_STAGE_IDS.COMMIT], "completed");
});

test("each target rolls its own save, all asked for at once, and gets its own outcome", () => {
  const plan = planStagedActionResolution({
    id: "resolution:fan-out",
    actorSystem: actorSystem(1),
    action: legacyAction(),
    source: {actorId: "actor-source"},
    targets: [target("orc"), target("goblin")],
    save: {saveKey: "dex", dc: {value: 10}},
    damage: {saveOutcomePolicy: {success: "half", failure: "full"}, components: [{id: "burst", amount: 10, damageType: "fire"}]}
  });
  const answer = (state, natural) => answerRoll(state, {natural, total: natural});
  const [first, second] = plan.state.pendingRequests;
  assert.equal(plan.state.pendingRequests.length, 2, "both saves wait together, so their rollers roll side by side");
  assert.equal(first.id, "request:resolution:fan-out:save-roll", "the first save keeps the single-target id");
  assert.equal(first.payload.rollRequest.source.id, "orc", "the orc's controller rolls the orc's save");
  assert.equal(second.id, "request:resolution:fan-out:save-roll:2");
  assert.equal(second.payload.rollRequest.source.id, "goblin");
  const afterOrc = answer(plan.state, 15);
  assert.deepEqual(afterOrc.state.pendingRequests.map(request => request.id), [second.id], "the goblin's is still pending");
  const done = answer(afterOrc.state, 3);
  assert.equal(done.ok, true, JSON.stringify(done.state.errors));
  const outcomes = Object.fromEntries(done.state.results.saveResolution.results.map(entry => [entry.target.id, entry.success]));
  assert.deepEqual(outcomes, {orc: true, goblin: false});
  const damage = Object.fromEntries(done.state.results.damageResolution.results.map(entry => [entry.target.id, entry.total]));
  assert.deepEqual(damage, {orc: 5, goblin: 10}, "half for the orc's success, full for the goblin's failure");
  assert.equal(done.state.rollResults.filter(entry => entry.type === "save-roll").length, 2);
});

test("a concentrating creature that is damaged checks to keep it, and a failure ends the effects it sustains", () => {
  const plan = id => planStagedActionResolution({
    id,
    actorSystem: actorSystem(1),
    action: legacyAction(),
    source: {actorId: "actor-source"},
    targets: [target("caster")],
    damage: {components: [{id: "bolt", amount: 22, damageType: "fire"}]},
    concentration: {
      states: {caster: {concentrating: true, actorId: "actor-caster", sourceRef: "token:token-caster"}},
      dependents: [{target: {id: "victim", actorId: "actor-victim"}, effects: [{id: "held", type: "condition",
        system: {type: "stunned"}, flags: {wildpath: {conditionEffect: {conditionId: "stunned",
          concentration: {required: true, sourceRef: "token:token-caster", breakRemovesEffect: true}}}}}]}]
    }
  });
  const answer = (state, natural) => answerRoll(state, {natural, total: natural});
  const waiting = plan("resolution:concentration-break");
  const request = waiting.state.pendingRequests[0];
  assert.equal(request.payload.rollKind, "concentration");
  assert.equal(request.payload.rollRequest.source.id, "caster", "the damaged caster's controller rolls");
  assert.equal(request.payload.rollRequest.dc, null, "the DC (11 for 22 damage) stays on the authority");
  const broken = answer(waiting.state, 2);
  assert.equal(broken.ok, true, JSON.stringify(broken.state.errors));
  const ended = broken.state.mutationPlans.filter(entry => entry.type === "conditionEffect");
  assert.equal(ended.length, 1, "the stun it sustained ends with the damage");
  assert.equal(broken.state.results.concentrationResolution.checks.breakEvents.length, 1);
  const kept = answer(plan("resolution:concentration-kept").state, 19);
  assert.equal(kept.state.mutationPlans.filter(entry => entry.type === "conditionEffect").length, 0);
  assert.deepEqual(kept.state.results.concentrationResolution.checks.decisions.map(decision => decision.outcome), ["maintained"]);

  // Its card names the roll a concentration save and says whether the caster kept its concentration, never the DC.
  const card = state => createResolutionCardViewModel(projectResolutionResultForDisclosure(
    sanitizeResolutionResultForTransport({state}), "broadcast-safe"));
  const rollLabel = state => sanitizeResolutionResultForTransport({state}).rolls.find(roll => roll.requestId === request.id)?.label;
  assert.deepEqual(rollLabel(broken.state), {key: "WILDPATH.CHAT.Roll.Concentration"});
  assert.deepEqual(card(broken.state).targets[0].concentration, {label: "WILDPATH.CHAT.Outcome.ConcentrationLost", tone: "failure"});
  assert.deepEqual(card(kept.state).targets[0].concentration, {label: "WILDPATH.CHAT.Outcome.ConcentrationKept", tone: "success"});
  assert.doesNotMatch(JSON.stringify(projectResolutionResultForDisclosure(sanitizeResolutionResultForTransport({state: broken.state}),
    "broadcast-safe").outcomes.concentration), /dc|total/u);
});

test("ActionPipeline preserves transaction rollback when commit fails after target mutation", async () => {
  const sourceCalls = [];
  const targetCalls = [];
  const actor = actorWithCalls("actor-source", sourceCalls, {
    system: actorSystem(1),
    fail: true
  });
  const targetActor = actorWithCalls("actor-orc", targetCalls, {
    system: targetActorSystem(14, 20)
  });
  const result = await executeStagedActionResolution({
    id: "resolution:rollback",
    actor,
    action: legacyAction(),
    targets: [target("orc", {actorId: "actor-orc"})],
    damage: {
      components: [{id: "slash", amount: 6, damageType: "slashing"}]
    },
    durability: true,
    targetActors: {"actor:actor-orc": targetActor},
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, false);
  assert.equal(result.state.status, RESOLUTION_STATE_STATUS.FAILED);
  assert.deepEqual(sourceCalls, [{actorId: "actor-source", updates: {"system.resources.action.value": 0}}]);
  assert.deepEqual(targetCalls, [
    {actorId: "actor-orc", updates: {"system.resources.health.value": 8}},
    {actorId: "actor-orc", updates: {"system.resources.health.value": 14}}
  ]);
  assert.equal(result.state.results.actionResult.steps.at(-1).data.transaction.rolledBack, true);
});

test("ActionPipeline can create a child action state with parent provenance", () => {
  const parent = createActionResolutionState({
    id: "resolution:parent",
    actorSystem: actorSystem(1),
    action: legacyAction(),
    source: {actorId: "actor-source"}
  });
  const child = createActionResolutionState({
    id: "resolution:child",
    parentId: parent.id,
    relationship: "triggered-action",
    sourceEvent: {id: "event:after-hit", type: "afterHit"},
    depth: parent.depth + 1,
    ancestry: [{id: parent.id, parentId: parent.parentId, relationship: parent.relationship, sourceEvent: parent.sourceEvent, depth: parent.depth}],
    triggerIdentities: ["trigger:after-hit"],
    actorSystem: actorSystem(1),
    action: actionItem(attackDefinition()),
    source: {actorId: "actor-source"}
  });

  assert.equal(child.parentId, "resolution:parent");
  assert.equal(child.relationship, "triggered-action");
  assert.equal(child.ancestry[0].id, "resolution:parent");
  assert.deepEqual(child.triggerIdentities, ["trigger:after-hit"]);
});

test("an Action's own check is rolled by its controller, and its outcome picks the healing and effects that apply", async () => {
  const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
  const definition = {schemaVersion: 1, id: "action:steady", label: "Steady", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1},
    check: {ability: "wits", skill: "medicine", dc: {value: 10}},
    healing: [{id: "steady", expression: {type: "constant", value: 3}}],
    effects: [{id: "fumble", type: "condition", conditionId: "prone", checkOutcomePolicy: "failure"}]};
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(validateActionDefinition({...definition, check: {dc: {value: 10}}}).ok, false, "an ability or skill is required");
  assert.equal(validateActionDefinition({...definition, check: {ability: "wits"}}).ok, false, "a DC is required");
  const waiting = planStagedActionResolution({
    id: "resolution:check",
    actorSystem: actorSystem(1),
    action: actionItem(definition),
    source: {actorId: "actor-source"},
    check: {modifier: 2},
    targeting: {required: true, candidates: [{id: "ally", target: target("ally", {disposition: "friendly"}),
      actor: {id: "actor-ally"}, disposition: "friendly", kind: "creature"}]}
  });
  const request = waiting.state.pendingRequests[0];
  assert.equal(request.payload.rollRequest.type, ROLL_TYPES.SKILL_CHECK);
  assert.equal(request.authority.kind, "source-controller");
  assert.equal(request.payload.rollRequest.expected.modifierTotal, 2);
  const roll = (total, die) => respond(waiting.state, {total, die});
  const steady = roll(12, 10);
  assert.equal(steady.state.results.checkResolution.success, true);
  assert.deepEqual(steady.state.results.actionResult.consequences.map(entry => entry.type).filter(type => /healing|effect/i.test(type)),
    ["healingResolved"], "success: the healing, not the failure's effect");
  const fumbled = roll(9, 7);
  assert.equal(fumbled.state.results.checkResolution.success, false);
  const types = fumbled.state.results.actionResult.consequences.map(entry => entry.type);
  assert.equal(types.includes("healingResolved"), false, "failure: no healing");
  assert.equal(types.some(type => /effect/i.test(type)), true, "failure: the failure's effect");
});

test("an Action's check with a minimum d20 (Reliable Talent) rolls min10, and a typed 3 at +2 succeeds against DC 12", () => {
  const definition = {schemaVersion: 1, id: "action:sneak", label: "Sneak", costs: {allOf: []}, targeting: {type: "self"},
    check: {skill: "stealth", ability: "agility", dc: {value: 12}}};
  const waiting = planStagedActionResolution({id: "resolution:reliable", actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, check: {modifier: 2, naturalMinimum: 10}});
  const request = waiting.state.pendingRequests[0];
  assert.equal(request.payload.rollRequest.definition.dice[0].modifiers[0], "min10");
  assert.equal(request.payload.rollRequest.expected.naturalMinimum, 10);
  const rolled = respond(waiting.state, {die: 3});
  assert.equal(rolled.state.results.checkResolution.success, true, "3 counts as 10: 12");
});

test("a concentration save adds the concentrating creature's save bonus, so 8 + 3 keeps a DC 11", () => {
  const waiting = planStagedActionResolution({
    id: "resolution:concentration-bonus",
    actorSystem: actorSystem(1),
    action: legacyAction(),
    source: {actorId: "actor-source"},
    targets: [target("caster")],
    damage: {components: [{id: "bolt", amount: 22, damageType: "fire"}]},
    concentration: {
      states: {caster: {concentrating: true, actorId: "actor-caster", sourceRef: "token:token-caster", saveBonus: 3}},
      dependents: [{target: {id: "victim", actorId: "actor-victim"}, effects: [{id: "held", type: "condition",
        system: {type: "stunned"}, flags: {wildpath: {conditionEffect: {conditionId: "stunned",
          concentration: {required: true, sourceRef: "token:token-caster", breakRemovesEffect: true}}}}}]}]
    }
  });
  const request = waiting.state.pendingRequests[0];
  assert.equal(request.payload.rollRequest.expected.modifierTotal, 3);
  const kept = answerRoll(waiting.state, {natural: 8, total: 11});
  assert.equal(kept.ok, true, JSON.stringify(kept.state.errors));
  assert.deepEqual(kept.state.results.concentrationResolution.checks.decisions.map(decision => decision.outcome), ["maintained"]);
});

test("weapon damage adds the attack's ability modifier once: after the dice, kept single on a critical, and on fixed damage", () => {
  const strike = (damage, id) => planStagedActionResolution({
    id,
    actorSystem: actorSystem(1),
    action: actionItem({...attackDefinition(), damage: [damage]}),
    source: {actorId: "actor-source"},
    damage: {modifierTotal: 3},
    targeting: orcAt(12)
  });
  const hit = (waiting, natural) => respond(waiting.state, {total: natural + 5, die: natural});
  const sword = {id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"};
  const formula = state => rollFormulaForRequest(state.pendingRequests[0].payload.rollRequest).formula;
  assert.equal(formula(hit(strike(sword, "resolution:sword"), 12).state), "1d8 + 3");
  assert.equal(formula(hit(strike(sword, "resolution:sword-crit"), 20).state), "2d8 + 3", "a critical doubles the dice, not the 3");
  const fist = hit(strike({id: "fist", expression: {type: "constant", value: 1}, damageType: "bludgeoning", provenance: "weapon-base"},
    "resolution:fist"), 12);
  assert.equal(fist.ok, true, JSON.stringify(fist.state.errors));
  assert.deepEqual(fist.state.results.damageResolution.results.map(entry => entry.total), [4], "an Unarmed Strike's 1 + 3");
});

test("each damage component is its own roll: a Flaming Longsword rolls 1d8 + 3 and 1d6, and fire resistance halves only the fire", () => {
  const definition = {schemaVersion: 1, id: "action:flaming-longsword", label: "Flaming Longsword", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"},
      {id: "flame", expression: {type: "dice", number: 1, faces: 6}, damageType: "fire", provenance: "additional"}]};
  const strike = id => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage: {modifierTotal: 3},
    targeting: orcAt(10),
    durability: {targetSystems: {"actor:actor-orc": {resources: {health: {value: 30, max: 30}}}},
      adjustmentProfiles: {"actor:actor-orc": {resistances: [{damageTypes: ["fire"], multiplier: 0.5}]}}}});
  let step = answerStep(strike("resolution:longsword"), {total: 15, die: 10});
  step = answerStep(step.next, {total: 9});
  assert.equal(step.formula, "1d8 + 3", "the weapon's ability modifier rides on the weapon's own dice");
  step = answerStep(step.next, {total: 4});
  assert.equal(step.formula, "1d6");
  assert.equal(step.next.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(step.next.state.errors));
  const plan = step.next.state.mutationPlans.find(entry => entry.type === "durabilityDamage")?.plan;
  assert.equal(plan.appliedAmount, 11, "9 slashing (the 3 is in that roll), and 4 fire halved to 2");

  let crit = answerStep(strike("resolution:longsword-crit"), {total: 25, die: 20});
  crit = answerStep(crit.next, {total: 13});
  assert.equal(crit.formula, "2d8 + 3", "a critical hit doubles the dice, not the modifier");
  assert.equal(answerStep(crit.next, {total: 7}).formula, "2d6");
});

test("a critical hit forced on one of several targets doubles the dice for that target only", () => {
  const definition = {schemaVersion: 1, id: "action:sweep", label: "Sweep", costs: {allOf: []},
    targeting: {type: "multiple", required: true, count: 2}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "add", terms: [{type: "dice", number: 1, faces: 8}, {type: "constant", value: 1}]},
      damageType: "slashing", provenance: "weapon-base"}]};
  const strike = (id, outcomesByTarget, ids=["orc", "goblin"], extra={}) => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage: {modifierTotal: 3}, attack: {outcomesByTarget},
    targeting: {required: true, candidates: ids.map(id => ({id, target: target(id, {defenses: {ac: {value: 10}}, ...extra}),
      actor: {id: extra.actorId ?? `actor-${id}`}, disposition: "enemy", kind: "creature"}))}});
  const totals = state => Object.fromEntries(state.results.damageResolution.results.map(entry => [entry.target.id, entry.total]));
  let step = answerStep(strike("resolution:sweep-paralyzed", {"token-orc": "critical-on-hit"}), {total: 17, die: 12});
  step = answerStep(step.next, {total: 9});
  assert.equal(step.formula, "1d8 + 4", "the goblin's hit is no critical, so the shared roll is not doubled");
  step = answerStep(step.next, {total: 5});
  assert.equal(step.formula, "1d8", "the orc's critical rolls the dice again, without the flat parts");
  assert.equal(step.next.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(step.next.state.errors));
  assert.deepEqual(totals(step.next.state), {orc: 14, goblin: 9});

  let both = answerStep(strike("resolution:sweep-both", {"token-orc": "critical-on-hit", "token-goblin": "critical-on-hit"}), {total: 17, die: 12});
  both = answerStep(both.next, {total: 15});
  assert.equal(both.formula, "2d8 + 4", "every hit a critical: one doubled roll, as before");
  assert.deepEqual(totals(both.next.state), {orc: 15, goblin: 15});

  // Two unlinked Tokens of one goblin Actor share its id: the critical is keyed by Token.
  let twins = answerStep(strike("resolution:sweep-twins", {"token-a": "critical-on-hit"}, ["a", "b"], {actorId: "actor-goblin"}), {total: 17, die: 12});
  twins = answerStep(twins.next, {total: 9});
  twins = answerStep(twins.next, {total: 5});
  assert.equal(twins.next.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(twins.next.state.errors));
  assert.deepEqual(totals(twins.next.state), {a: 14, b: 9}, "goblin B, not critically hit, takes the shared roll alone");
});

test("damage meant for one of two unlinked Tokens of one Actor reaches it alone, critical or not", () => {
  const definition = {schemaVersion: 1, id: "action:sweep", label: "Sweep", costs: {allOf: []},
    targeting: {type: "multiple", required: true, count: 2}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const goblin = id => target(id, {actorId: "actor-goblin", defenses: {ac: {value: 10}}});
  // Its own mark on goblin A (Hunter's Mark), by the refs the runtime gives a target: B shares A's actor refs.
  const mark = {id: "extra:mark", expression: {type: "dice", number: 1, faces: 6}, damageType: "force", provenance: "additional",
    metadata: {targetRefs: targetLookupRefs(goblin("a"))}};
  let state = planStagedActionResolution({id: "resolution:sweep-marked", actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage: {extraComponents: [mark]}, attack: {outcomesByTarget: {"token-b": "critical-on-hit"}},
    targeting: {required: true, candidates: ["a", "b"].map(id => ({id, target: goblin(id), actor: {id: "actor-goblin"},
      disposition: "enemy", kind: "creature"}))}}).state;
  const asked = [];
  for ( const total of [17, 5, 3, 4] ) {
    const request = state.pendingRequests[0];
    if ( !request ) break;
    asked.push(request.payload.rollRequest.metadata?.componentId ?? request.payload.rollRequest.type);
    state = respond(state, {total, die: 12}).state;
  }
  assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
  assert.equal(asked.includes("extra:mark:critical"), false, "no critical die for the mark: B is not marked");
  const totals = Object.fromEntries(state.results.damageResolution.results.map(entry => [entry.target.id,
    entry.components.map(component => component.id).sort()]));
  assert.deepEqual(totals, {a: ["blade", "extra:mark"], b: ["blade", "blade:critical"]}, "the mark on A only, the critical on B only");
});

test("a once-a-turn extra on a shared roll, one of two unlinked Tokens critically hit: on the first alone, doubled only with its critical", () => {
  const definition = {schemaVersion: 1, id: "action:sweep", label: "Sweep", costs: {allOf: []},
    targeting: {type: "multiple", required: true, count: 2}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const extra = {id: "extra:once", expression: {type: "dice", number: 1, faces: 6}, damageType: "force", provenance: "additional", once: {key: "once", turn: "1.1"}};
  for ( const [critical, expected] of [["a", {a: ["blade", "blade:critical", "extra:once", "extra:once:critical"], b: ["blade"]}],
    ["b", {a: ["blade", "extra:once"], b: ["blade", "blade:critical"]}]] ) {
    let state = planStagedActionResolution({id: `resolution:sweep-once-${critical}`, actorSystem: actorSystem(1), action: actionItem(definition),
      source: {actorId: "actor-source"}, damage: {extraComponents: [extra]}, attack: {outcomesByTarget: {[`token-${critical}`]: "critical-on-hit"}},
      targeting: {required: true, candidates: ["a", "b"].map(id => ({id, target: target(id, {actorId: "actor-goblin", defenses: {ac: {value: 10}}}), actor: {id: "actor-goblin"},
        disposition: "enemy", kind: "creature"}))}}).state;
    let rolls = 0;
    for ( ; state.pendingRequests.length; rolls++ ) state = respond(state, {total: rolls ? 4 : 17, die: 12}).state;
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    assert.deepEqual(Object.fromEntries(state.results.damageResolution.results.map(entry => [entry.target.id, entry.components.map(({id}) => id).sort()])), expected);
    assert.equal(rolls, 1 + new Set(Object.values(expected).flat()).size, "each part is rolled once");
    assert.equal(state.mutationPlans.filter(entry => (entry.type === "sourceUpdate") && ("flags.wildpath.onceUsed.once" in entry.updates)).length, 1, "spent once");
  }
});

test("a rolled formula's flat part rolls with its dice, and healing dice are rolled too", () => {
  const rolled = (definition, extra={}) => planStagedActionResolution({id: `resolution:${definition.id}`,
    actorSystem: {...actorSystem(1), abilities: {wits: {value: 14}}}, action: actionItem(definition),
    source: {actorId: "actor-source"}, targets: [target("ally", {disposition: "friendly"})], ...extra});
  const base = {schemaVersion: 1, costs: {allOf: []}, targeting: {type: "single", required: true, count: 1}};
  const formula = result => rollFormulaForRequest(result.state.pendingRequests[0].payload.rollRequest).formula;
  const club = rolled({...base, id: "action:club", label: "Club", damage: [{id: "club", damageType: "bludgeoning",
    expression: {type: "add", terms: [{type: "dice", number: 1, faces: 8}, {type: "constant", value: 3}]}}]});
  assert.equal(formula(club), "1d8 + 3", "a bonus written into the damage is not dropped");

  const cure = rolled({...base, id: "action:cure", label: "Cure", healing: [{id: "cure", healingType: "healing",
    expression: {type: "add", terms: [{type: "dice", number: 2, faces: 8}, {type: "ability-modifier", ability: "wits"}]}}]},
  {durability: {targetSystems: {"actor:actor-ally": {resources: {health: {value: 3, max: 30}}}}}});
  const request = cure.state.pendingRequests[0];
  assert.equal(request.payload.rollRequest.type, ROLL_TYPES.HEALING);
  assert.equal(formula(cure), "2d8 + 2", "2d8 plus the Wits modifier");
  const healed = respond(cure.state, {total: 11});
  assert.equal(healed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(healed.state.errors));
  assert.equal(healed.state.mutationPlans.find(entry => entry.type === "durabilityHealing")?.plan?.to, 14);
});

test("damage and healing are planned on the targets as they are when they apply, not as declared", () => {
  const ally = {id: "actor-ally", now: {resources: {health: {value: 20, max: 30, temp: 0}}}};
  const services = {targetActors: {"actor:actor-ally": ally}, snapshotActor: actor => actor.now};
  const cure = planStagedActionResolution({id: "resolution:cure-later", actorSystem: actorSystem(1), source: {actorId: "actor-source"},
    action: actionItem({schemaVersion: 1, id: "action:cure", label: "Cure", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      healing: [{id: "cure", healingType: "healing", expression: {type: "dice", number: 1, faces: 8}}]}),
    targets: [target("ally", {disposition: "friendly"})], services,
    durability: {targetSystems: {"actor:actor-ally": {resources: {health: {value: 3, max: 30}}}}}});
  const healed = respond(cure.state, {total: 5}, services);
  const plan = healed.state.mutationPlans.find(entry => entry.type === "durabilityHealing")?.plan;
  assert.deepEqual([plan.from, plan.to], [20, 25], "healed while it waited: 20 + 5, not the declared 3 + 5");
});

test("extra damage is its own roll, doubled on a critical, and a hit records its once-per-turn use while a miss does not", () => {
  const definition = {schemaVersion: 1, id: "action:dagger", label: "Dagger", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 4}, damageType: "piercing", provenance: "weapon-base"}]};
  const strike = id => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage: {extraComponents: [{id: "extra:feat-sneak", expression: {type: "dice", number: 1, faces: 6},
      damageType: "fire", provenance: "additional", once: {key: "feat-sneak", turn: "c:1:0"}}]},
    targeting: orcAt(12)});
  let step = answerStep(strike("resolution:sneak-crit"), {total: 20, die: 20});
  step = answerStep(step.next, {total: 5});
  assert.equal(step.formula, "2d4");
  step = answerStep(step.next, {total: 7});
  assert.equal(step.formula, "2d6", "the extra damage is its own roll, doubled on a critical");
  const used = step.next.state.mutationPlans.find(entry => entry.type === "sourceUpdate");
  assert.deepEqual(used?.updates, {"flags.wildpath.onceUsed.feat-sneak": "c:1:0"}, "the hit records the use for this turn");
  const missed = answerStep(strike("resolution:sneak-miss"), {total: 3, die: 3}).next;
  assert.equal(missed.state.mutationPlans.some(entry => entry.type === "sourceUpdate"), false, "a miss uses nothing");
});

test("Inspiring Help: a die added to the missed attack spends its effect, so the hit gets none of that effect's damage", () => {
  const definition = {schemaVersion: 1, id: "action:dagger", label: "Dagger", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 4}, damageType: "piercing", provenance: "weapon-base"}]};
  const ending = {type: "conditionEffect", conditionId: "custom:helped", levels: -1, action: "delete", existingEffectId: "helped",
    target: {id: "fighter"}};
  const offer = {own: true, chooser: "source-controller", label: "x",
    options: [{value: "add:helped", addDice: {number: 2, faces: 6}, label: "Add Inspiring Help (2d6)", payment: ending}]};
  const strike = id => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, attack: {inspiration: offer},
    damage: {extraComponents: [{id: "extra:inspiring-help-damage", expression: {type: "dice", number: 2, faces: 6}, damageType: "piercing",
      provenance: "additional", metadata: {ruleId: "inspiring-help-damage", effectId: "helped"}}]},
    targeting: orcAt(12)});
  let state = null;
  const answer = value => {
    const [request] = state.pendingRequests;
    state = respond(state, value).state;
    return request.payload?.rollRequest ? rollFormulaForRequest(request.payload.rollRequest).formula : request.type;
  };
  const roll = total => rollOf({total, die: total});
  state = strike("resolution:inspired-roll").state;
  answer(roll(8));
  assert.equal(answer("add:helped"), "choice", "the miss offers the die");
  assert.equal(answer(roll(5)), "2d6", "both dice on the roll: 8 + 5 hits AC 12");
  assert.equal(answer(roll(3)), "1d4", "the dagger's damage");
  assert.equal(state.pendingRequests.length, 0, "and no Inspiring Help damage after it");
  assert.ok(state.mutationPlans.some(plan => plan.existingEffectId === "helped"), "the effect is spent");
  state = strike("resolution:inspired-damage").state;
  answer(roll(15));
  assert.deepEqual([answer(roll(3)), answer(roll(7))], ["1d4", "2d6"], "a hit without the die deals it as damage");
});

test("a die or number an offer adds to a missed attack is named on the card by its offer, with the attack's new total", () => {
  const definition = {schemaVersion: 1, id: "action:longsword", label: "Longsword", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const offer = {own: true, chooser: "source-controller", label: "x", options: [
    {value: "test-offer:pa", addDice: {number: 1, faces: 8}, name: "Precision Attack", label: "Add Precision Attack (d8)"},
    {value: "ally-offer:gs", addFlat: 10, name: "Guided Strike", label: "Add 10 with Cleric's Guided Strike"},
    {value: "spend:hero", title: "WILDPATH.INSPIRATION.Title", label: "Reroll"}]};
  let state = null;
  const answer = value => { state = respond(state, value).state; };
  const roll = (total, die=total) => rollOf({total, die});
  const strike = id => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, attack: {inspiration: offer},
    targeting: orcAt(12)}).state;
  const rows = () => sanitizeResolutionResultForTransport({state}).rolls.map(entry => [entry.label, entry.rollResult?.total]);
  state = strike("resolution:precision");
  answer(roll(8, 3));
  assert.equal(state.pendingRequests[0].metadata.title, "WILDPATH.INSPIRATION.OfferTitle",
    "Heroic Inspiration beside other offers: a neutral title");
  answer("test-offer:pa");
  answer(roll(4));
  answer(roll(5));
  assert.deepEqual(rows().slice(0, 2), [[{key: "WILDPATH.CHAT.Roll.Attack"}, 8],
    [{key: "WILDPATH.CHAT.Roll.Added", name: "Precision Attack", total: 12}, 4]], "8 + 4 = 12 hits AC 12");
  state = strike("resolution:guided");
  answer(roll(8, 3));
  answer("ally-offer:gs");
  answer(roll(5));
  assert.deepEqual(rows().slice(0, 2), [[{key: "WILDPATH.CHAT.Roll.Attack"}, 8],
    [{key: "WILDPATH.CHAT.Roll.Added", name: "Guided Strike", total: 18}, 10]], "+10, not the d20's 3 + the bonus");
  assert.equal(sanitizeResolutionResultForTransport({state}).rolls[1].formula, null);
});

test("an offer's question says what the roll came to with its total, the AC only to the GM, from the whole option mix", () => {
  const definition = {schemaVersion: 1, id: "action:longsword", label: "Longsword", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const precision = {value: "test-offer:pa", addDice: {number: 1, faces: 8}, name: "Precision Attack", label: "Add Precision Attack (d8)"};
  const asked = (offer, total, metadata={}, attack={}) => {
    let state = planStagedActionResolution({id: `resolution:outcome-${total}`, actorSystem: actorSystem(1), action: actionItem(definition),
      source: {actorId: "actor-source"}, attack: {inspiration: offer, ...attack},
      targeting: orcAt(12)}).state;
    state = answerRoll(state, {total, die: 3, metadata}).state;
    const {label, labelData} = state.pendingRequests[0].payload;
    return [label, labelData ?? null];
  };
  // A player's own miss: the total it rolled, never the orc's AC.
  const own = {own: true, chooser: "source-controller", rollerName: "Hero", label: "x", options: [precision]};
  assert.deepEqual(asked(own, 8), ["WILDPATH.INSPIRATION.Outcome.attack.Failed", {name: "Hero", total: 8}]);
  assert.deepEqual(projectPendingRequestPayloadForChooser("choice", {label: "k", labelData: {name: "Hero", total: 8}}).labelData,
    {name: "Hero", total: 8}, "the total reaches the player's prompt");
  assert.deepEqual(asked(own, 8, {visibility: "blind"}), ["x", null], "a blind roll's total stays hidden from its player");
  // The GM's monster offer beside the monster's own options: a hit or a miss with the AC, whatever is offered.
  const spend = {value: "spend:Actor.hero", title: "WILDPATH.INSPIRATION.Title", label: "Reroll, spending Hero's point"};
  const monster = {own: false, chooser: "gm", rollerName: "Ogre", label: "monster", options: [spend,
    {...precision, failedOnly: true, offerLabel: "Ogre's roll failed."}]};
  assert.deepEqual(asked(monster, 15), ["WILDPATH.INSPIRATION.Outcome.attack.PassedAgainst", {name: "Ogre", total: 15, against: 12}]);
  assert.deepEqual(asked(monster, 8), ["WILDPATH.INSPIRATION.Outcome.attack.FailedAgainst", {name: "Ogre", total: 8, against: 12}]);
  // A hit a duplicate took (Mirror Image) beat the AC, so its miss names no AC.
  assert.deepEqual(asked(monster, 15, {}, {outcomesByTarget: {"token-orc": {type: "decoy"}}}),
    ["WILDPATH.INSPIRATION.Outcome.attack.Failed", {name: "Ogre", total: 15}]);
  // Without the roller's name: the monster's own options under its own words, not the players' Heroic Inspiration question.
  const unnamed = {...monster, rollerName: undefined};
  assert.deepEqual(asked(unnamed, 15), ["monster", null], "the players' reroll alone: their question");
  assert.deepEqual(asked(unnamed, 8), ["Ogre's roll failed.", null], "beside the monster's own options: what failed");
});

test("a foe's offer on a hit: its dice taken off (named on the card), its critical hit made normal, or a reroll; never on a miss", () => {
  const definition = {schemaVersion: 1, id: "action:longsword", label: "Longsword", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const seer = {kind: "specific", userIds: ["player-b"]};
  const foe = (value, extra) => ({value, name: "Boon of Fate", payerRef: "Actor.seer", authority: seer, succeededOnly: true,
    offerLabel: "Orc's roll succeeded. Change the result?", label: value, ...extra});
  const subtract = foe("foe-offer:fate", {addDice: {number: 2, faces: 4, subtract: true}});
  const uncritical = foe("foe-offer:emblem", {uncritical: true, criticalOnly: true});
  const reroll = foe("foe-offer:shield", {});
  const own = {value: "test-offer:pa", addDice: {number: 1, faces: 8}, name: "Precision Attack", label: "Add Precision Attack (d8)"};
  let state = null;
  const answer = value => {
    const [request] = state.pendingRequests;
    state = respond(state, value).state;
    return request;
  };
  const roll = (total, die=total) => rollOf({total, die});
  const strike = (id, options, outcomesByTarget=null) => planStagedActionResolution({id, actorSystem: actorSystem(1),
    action: actionItem(definition), source: {actorId: "actor-source"},
    attack: {inspiration: {own: true, chooser: "source-controller", label: "x", options}, ...(outcomesByTarget ? {outcomesByTarget} : {})},
    targeting: orcAt(12)}).state;
  const asked = () => state.pendingRequests[0]?.payload?.options?.map(option => option.value) ?? null;

  // 8 + 5 = 13 hits AC 12: the bearer is asked in its own words (not the roller's own Precision Attack), and its 2 taken
  // off makes 11, a miss.
  state = strike("resolution:foe-subtract", [own, subtract]);
  answer(roll(13, 8));
  assert.deepEqual([asked(), state.pendingRequests[0].authority, state.pendingRequests[0].payload.label],
    [["foe-offer:fate", "keep"], seer, "Orc's roll succeeded. Change the result?"]);
  answer("foe-offer:fate");
  assert.equal(rollFormulaForRequest(state.pendingRequests[0].payload.rollRequest).formula, "2d4");
  answer(roll(2));
  assert.equal(state.results.attackResolution.hits.length, 0, "13 - 2 = 11 misses AC 12");
  assert.deepEqual(sanitizeResolutionResultForTransport({state}).rolls.map(entry => [entry.label, entry.rollResult?.total]).slice(0, 2),
    [[{key: "WILDPATH.CHAT.Roll.Attack"}, 13], [{key: "WILDPATH.CHAT.Roll.Subtracted", name: "Boon of Fate", total: 11}, 2]]);
  // A miss: its own option only, never the foe's.
  state = strike("resolution:foe-miss", [own, subtract]);
  answer(roll(8));
  assert.deepEqual(asked(), ["test-offer:pa", "keep"]);

  // A natural 20: dice taken off change nothing, so only its critical made normal is offered; the hit then rolls 1d8, not 2d8.
  state = strike("resolution:foe-uncritical", [subtract, uncritical]);
  answer(roll(25, 20));
  assert.deepEqual(asked(), ["foe-offer:emblem", "keep"]);
  answer("foe-offer:emblem");
  assert.equal(state.results.attackResolution.hits[0].outcome, "hit");
  assert.equal(rollFormulaForRequest(state.pendingRequests[0].payload.rollRequest).formula, "1d8");
  // Its roll decided: a natural 20 made to fail misses; its d20 made a 1 misses too.
  for ( const change of [{fail: true}, {setNatural: 1}] ) {
    state = strike(`resolution:foe-${Object.keys(change)[0]}`, [foe("foe-offer:decided", change)]);
    answer(roll(25, 20));
    answer("foe-offer:decided");
    assert.deepEqual([state.results.attackResolution.hits.length, state.results.attackResolution.misses.length], [0, 1], JSON.stringify(change));
  }
  // A plain hit is no critical: nothing to make normal.
  state = strike("resolution:foe-plain", [uncritical]);
  answer(roll(15));
  assert.equal(state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.ROLL, "straight to its damage");
  // A critical hit from the target's state (Paralyzed, within 5 ft) still needs the attack to hit, so dice are offered,
  // and taking them off below AC makes it a miss.
  state = strike("resolution:foe-override", [subtract, uncritical], {"token-orc": "critical-on-hit"});
  answer(roll(13, 8));
  assert.deepEqual(asked(), ["foe-offer:fate", "foe-offer:emblem", "keep"]);
  answer("foe-offer:fate");
  answer(roll(3));
  assert.equal(state.results.attackResolution.hits.length, 0);
  // A foe's reroll: the attacker rolls its d20 again and keeps the new roll.
  state = strike("resolution:foe-reroll", [reroll]);
  answer(roll(15));
  answer("foe-offer:shield");
  assert.equal(state.pendingRequests[0].payload.rollRequest.type, "attack", "the attack's own d20 again");
  answer(roll(6));
  assert.equal(state.results.attackResolution.hits.length, 0, "the new 6 misses");
});

/** An orc's longsword attack on a hero with AC 15, and what may change its roll. */
const orcStrikesHero = (id, attack) => planStagedActionResolution({id, actorSystem: actorSystem(1),
  action: actionItem({schemaVersion: 1, id: "action:longsword", label: "Longsword", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}}),
  source: {actorId: "actor-orc"}, attack, targeting: {required: true, candidates: [{id: "hero", target: target("hero",
    {name: "Hero", defenses: {ac: {value: 15}}}), actor: {id: "actor-hero"}, disposition: "enemy", kind: "creature"}]}}).state;
const offer = options => ({chooser: "source-controller", rollerName: "Orc", options});
const HEROIC_REROLL = {own: true, chooser: "source-controller", label: "x", options: [{value: "heroic", payerRef: "Actor.orc",
  plan: {ok: true, updates: {"system.resources.inspiration.value": 0}, payments: []}, label: "Reroll"}]};

test("a roll-mode offer before the d20 (Restore Balance, Q72): asked first, the d20 then rolls normally and its bearer pays; a reroll keeps the mode", () => {
  const sorcerer = {kind: "specific", userIds: ["player-s"]};
  const plan = {ok: true, updates: {"system.pools.0.value": 1, "system.resources.reaction.value": 0}, payments: []};
  const balance = {value: `roll-mode-offer:Actor.sorcerer:rb`, name: "Restore Balance", payerRef: "Actor.sorcerer", plan,
    authority: sorcerer, label: "Sorcerer's Restore Balance: it rolls normally"};
  // The roller's own miss may then be rerolled with Heroic Inspiration, from its own pool.
  let state = null;
  const answer = value => {
    const [request] = state.pendingRequests;
    state = respond(state, value).state;
    return request;
  };
  const roll = total => rollOf({natural: total, total});

  // A foe's Advantage: its bearer is asked before any d20, in its own words; taken, the d20 rolls normally.
  state = orcStrikesHero("resolution:balance", {rollMode: "advantage", rollModeOffer: offer([balance]), inspiration: HEROIC_REROLL});
  const asked = answer(balance.value);
  assert.deepEqual([asked.type, asked.stageId, asked.authority, asked.payload.label, asked.payload.labelData, asked.metadata.title,
    asked.payload.options.map(option => option.value)],
  [RESOLUTION_REQUEST_TYPES.CHOICE, "action.attack-roll", sorcerer, "WILDPATH.ROLLMODEOFFER.Advantage", {name: "Orc"},
    "WILDPATH.ROLLMODEOFFER.Title", [balance.value, "keep"]]);
  const told = projectPendingRequestPayloadForChooser(asked.type, asked.payload);
  assert.deepEqual(told.labelData, {name: "Orc"}, "the question reaches its chooser");
  assert.deepEqual([told.roll.kind, told.roll.target], ["attack", "Hero"], "and which roll it is about");
  assert.deepEqual([state.pendingRequests[0].type, state.pendingRequests[0].payload.rollRequest.rollMode], [RESOLUTION_REQUEST_TYPES.ROLL, "normal"]);
  // It misses; Heroic Inspiration's reroll keeps the attack's own Advantage (the cancel was for that roll only).
  answer(roll(9));
  answer("heroic");
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "advantage", "the reroll");
  answer(roll(18));
  assert.equal(state.results.attackResolution.hits.length, 1);
  assert.deepEqual(state.mutationPlans.filter(entry => entry.payerRef === "Actor.sorcerer").map(entry => entry.plan.updates), [plan.updates],
    "its use and Reaction, in the Action's transaction");

  // Kept: the d20 keeps its Advantage and nothing is paid.
  state = orcStrikesHero("resolution:balance-kept", {rollMode: "advantage", rollModeOffer: offer([balance])});
  answer("keep");
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "advantage");
  answer(roll(18));
  assert.equal(state.mutationPlans.some(entry => entry.payerRef === "Actor.sorcerer"), false);
  // Not asked on a normal roll; asked on Disadvantage as on Advantage, whoever rolls (the owner's answer: either mode).
  state = orcStrikesHero("resolution:balance-normal", {rollMode: "normal", rollModeOffer: offer([balance])});
  assert.deepEqual([state.pendingRequests[0].type, state.pendingRequests[0].payload.rollRequest.rollMode], [RESOLUTION_REQUEST_TYPES.ROLL, "normal"]);
  state = orcStrikesHero("resolution:balance-disadvantage", {rollMode: "disadvantage", rollModeOffer: offer([balance])});
  assert.deepEqual([state.pendingRequests[0].type, state.pendingRequests[0].payload.label], [RESOLUTION_REQUEST_TYPES.CHOICE,
    "WILDPATH.ROLLMODEOFFER.Disadvantage"]);
  // An ally's (here its own) Disadvantage, paid from elsewhere: a later offer spending the same Reaction is not asked again.
  const flash = {value: "ally-offer:Actor.sorcerer:fg", payerRef: "Actor.sorcerer", plan, authority: sorcerer, addFlat: 3, label: "Flash"};
  state = orcStrikesHero("resolution:balance-paid", {rollMode: "disadvantage", rollModeOffer: offer([balance]),
    inspiration: {own: true, chooser: "source-controller", label: "x", options: [flash]}});
  answer(balance.value);
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "normal");
  answer(roll(9));
  assert.deepEqual([state.pendingRequests.length, state.results.attackResolution.hits.length], [0, 0],
    "no Flash of Genius on the miss: its Reaction is spent");
});

test("a roll-mode offer before a check's d20 and before each saver's, a bearer paying once", () => {
  const plan = {ok: true, updates: {"system.pools.0.value": 1, "system.resources.reaction.value": 0}, payments: []};
  const balance = {value: "roll-mode-offer:Actor.sorcerer:rb", name: "Restore Balance", payerRef: "Actor.sorcerer", plan,
    label: "Restore Balance"};
  let state = null;
  const answer = value => {
    const [request] = state.pendingRequests;
    state = respond(state, value).state;
    return request;
  };
  // A check: the creature's own option, asked of the roll's own chooser.
  const sneak = {schemaVersion: 1, id: "action:sneak", label: "Sneak", costs: {allOf: []}, targeting: {type: "self"},
    check: {skill: "stealth", ability: "agility", dc: {value: 12}}};
  state = planStagedActionResolution({id: "resolution:balance-check", actorSystem: actorSystem(1), action: actionItem(sneak),
    source: {actorId: "actor-sorcerer"}, check: {modifier: 2, rollMode: "disadvantage", rollModeOffer: {chooser: "source-controller",
      rollerName: "Sorcerer", options: [balance]}}}).state;
  const asked = answer(balance.value);
  assert.deepEqual([asked.stageId, asked.authority, asked.payload.label], ["action.check-roll", {kind: "source-controller"},
    "WILDPATH.ROLLMODEOFFER.Disadvantage"]);
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "normal");
  answer(rollOf({natural: 12, total: 14}));
  assert.equal(state.mutationPlans.filter(entry => entry.payerRef === "Actor.sorcerer").length, 1);

  // Two savers with Disadvantage: the first's offer is asked, then nobody else's (its one Reaction), then both roll.
  const blast = {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: 2},
    save: {ability: "agility", dc: {value: 13}}};
  const offer = name => ({chooser: "target-controller", rollerName: name, options: [{...balance, authority: {kind: "gm"}}]});
  const run = (id, choice) => {
    state = planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(blast), source: {actorId: "actor-source"},
      targets: ["orc", "goblin"].map(name => target(name, {disposition: "friendly"})),
      save: {rollModesByTarget: {"token-orc": "disadvantage", "token-goblin": "disadvantage"},
        rollModeOfferByTarget: {"token-orc": offer("Orc"), "token-goblin": offer("Goblin")}}}).state;
    const choices = [];
    while ( state.pendingRequests[0]?.type === RESOLUTION_REQUEST_TYPES.CHOICE ) choices.push(answer(choice).payload.labelData.name);
    return choices;
  };
  assert.deepEqual(run("resolution:balance-saves", balance.value), ["Orc"]);
  assert.deepEqual(state.pendingRequests.map(request => request.payload.rollRequest.rollMode), ["normal", "disadvantage"]);
  for ( const request of [...state.pendingRequests] ) {
    state = answerRoll(state, {natural: 15, total: 15}, {request}).state;
  }
  assert.equal(state.results.saveResolution.successes.length, 2);
  assert.equal(state.mutationPlans.filter(entry => entry.payerRef === "Actor.sorcerer").length, 1, "paid once");
  // Kept for the first: the second saver's is asked, and both keep their Disadvantage when that is kept too.
  assert.deepEqual(run("resolution:balance-saves-kept", "keep"), ["Orc", "Goblin"]);
  assert.deepEqual(state.pendingRequests.map(request => request.payload.rollRequest.rollMode), ["disadvantage", "disadvantage"]);
});

test("a roll-mode offer taken on an Action's attack is not asked again on its save: one Reaction cancels once", () => {
  const plan = {ok: true, updates: {"system.pools.0.value": 1, "system.resources.reaction.value": 0}, payments: []};
  const balance = {value: "roll-mode-offer:Actor.sorcerer:rb", name: "Restore Balance", payerRef: "Actor.sorcerer", plan,
    authority: {kind: "gm"}, label: "Restore Balance"};
  const bite = {schemaVersion: 1, id: "action:bite", label: "Bite", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}, save: {ability: "fortitude", dc: {value: 13}}};
  let state = null;
  const answer = value => {
    const [request] = state.pendingRequests;
    state = respond(state, value).state;
    return request;
  };
  const roll = total => rollOf({natural: total, total});
  const offer = {chooser: "source-controller", rollerName: "x", options: [balance]};
  const run = (id, choice) => {
    state = planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(bite), source: {actorId: "actor-wolf"},
      attack: {rollMode: "advantage", rollModeOffer: offer},
      save: {rollModesByTarget: {"token-hero": "disadvantage"}, rollModeOfferByTarget: {"token-hero": {...offer, chooser: "target-controller"}}},
      targeting: {required: true, candidates: [{id: "hero", target: target("hero", {defenses: {ac: {value: 10}}}), actor: {id: "actor-hero"},
        disposition: "enemy", kind: "creature"}]}}).state;
    const asked = [];
    while ( state.pendingRequests.length ) {
      const request = state.pendingRequests[0];
      if ( request.type === RESOLUTION_REQUEST_TYPES.CHOICE ) {
        asked.push(request.stageId);
        answer(choice);
      } else if ( request.type === RESOLUTION_REQUEST_TYPES.ROLL ) {
        asked.push(`${request.payload.rollRequest.type}:${request.payload.rollRequest.rollMode}`);
        answer(roll(15));
      } else break;
    }
    return asked;
  };
  // Taken on the attack: its save rolls with its Disadvantage, unasked, and the bearer pays once.
  assert.deepEqual(run("resolution:balance-bite", balance.value).filter(entry => !entry.startsWith("damage")),
    ["action.attack-roll", "attack:normal", "saving-throw:disadvantage"]);
  assert.equal(state.mutationPlans.filter(entry => entry.payerRef === "Actor.sorcerer").length, 1, "paid once");
  // Kept on the attack: the save's is asked.
  assert.deepEqual(run("resolution:balance-bite-kept", "keep").filter(entry => !entry.startsWith("damage")),
    ["action.attack-roll", "attack:advantage", "action.save-roll", "saving-throw:disadvantage"]);
});

test("a roll-mode offer that adds a mode (Lucky, Storm Rune): asked on any roll it would change, one more source on that d20 only", () => {
  const plan = {ok: true, updates: {"system.pools.0.value": 0}, payments: []};
  const lucky = {value: "roll-mode-offer:Actor.orc:lucky:0:advantage", name: "Lucky", payerRef: "Actor.orc", plan, add: "advantage", label: "Advantage"};
  const hinder = {value: "roll-mode-offer:Actor.knight:rune:disadvantage", name: "Storm Rune", payerRef: "Actor.knight", add: "disadvantage",
    plan: {ok: true, updates: {"system.resources.reaction.value": 0}, payments: []}, authority: {kind: "gm"}, label: "Disadvantage"};
  let state = null;
  const answer = value => {
    const [request] = state.pendingRequests;
    state = respond(state, value).state;
    return request;
  };
  const roll = total => rollOf({natural: total, total});

  // A normal roll: asked, in the plain question; taken, this d20 has Advantage and Lucky's point is paid. A reroll of it
  // keeps the attack's own (normal) mode.
  state = orcStrikesHero("resolution:lucky", {rollMode: "normal", rollModeOffer: offer([lucky]), inspiration: HEROIC_REROLL});
  const asked = answer(lucky.value);
  assert.deepEqual([asked.payload.label, asked.payload.options.map(option => option.value)],
    ["WILDPATH.ROLLMODEOFFER.Normal", [lucky.value, "keep"]]);
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "advantage");
  answer(roll(9));
  answer("heroic");
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "normal", "the reroll");
  answer(roll(18));
  assert.equal(state.mutationPlans.filter(entry => entry.plan?.updates?.["system.pools.0.value"] === 0).length, 1, "its point, once");
  // Already with Advantage, adding it changes nothing: not asked. Disadvantage added to it is (the roll is then normal).
  state = orcStrikesHero("resolution:lucky-moot", {rollMode: "advantage", rollModeOffer: offer([lucky])});
  assert.equal(state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.ROLL);
  state = orcStrikesHero("resolution:rune", {rollMode: "advantage", rollModeOffer: offer([lucky, hinder])});
  const ruled = answer(hinder.value);
  assert.deepEqual([ruled.payload.label, ruled.payload.options.map(option => option.value)],
    ["WILDPATH.ROLLMODEOFFER.Advantage", [hinder.value, "keep"]], "only the option that would change it");
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "normal");
  // Source for source: one Advantage against two Disadvantages leaves Disadvantage, so it is not asked.
  state = orcStrikesHero("resolution:lucky-outweighed", {rollMode: "disadvantage", rollModeSources: ["disadvantage", "disadvantage"],
    rollModeOffer: offer([lucky])});
  assert.equal(state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.ROLL);
  state = orcStrikesHero("resolution:lucky-even", {rollMode: "disadvantage", rollModeSources: ["disadvantage"], rollModeOffer: offer([lucky])});
  answer(lucky.value);
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "normal", "one against one");
  // Set to ask only against the opposite mode (`counters`): on a roll with Disadvantage, not on a normal one.
  state = orcStrikesHero("resolution:lucky-counters", {rollMode: "disadvantage", rollModeOffer: offer([{...lucky, counters: true}])});
  assert.equal(state.pendingRequests[0].payload.label, "WILDPATH.ROLLMODEOFFER.Disadvantage");
  state = orcStrikesHero("resolution:lucky-counters-none", {rollMode: "normal", rollModeOffer: offer([{...lucky, counters: true}])});
  assert.equal(state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.ROLL);
  // Two deciders who both add: the attacker's own Lucky taken, the target's Disadvantage is still asked about the roll as
  // it now stands, and both are paid; declined, the target is asked about the normal roll.
  state = orcStrikesHero("resolution:lucky-both", {rollMode: "normal", rollModeOffer: offer([lucky, hinder])});
  answer(lucky.value);
  assert.deepEqual(answer(hinder.value).payload.label, "WILDPATH.ROLLMODEOFFER.Advantage", "the target asked after the attacker");
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "normal");
  answer(roll(12));
  for ( const path of ["system.pools.0.value", "system.resources.reaction.value"] ) {
    assert.equal(state.mutationPlans.filter(entry => entry.plan?.updates?.[path] === 0).length, 1, path);
  }
  state = orcStrikesHero("resolution:lucky-declined", {rollMode: "normal", rollModeOffer: offer([lucky, hinder])});
  answer("keep");
  assert.equal(answer(hinder.value).payload.label, "WILDPATH.ROLLMODEOFFER.Normal");
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "disadvantage");

  // A saver's: Storm Rune gives a foe's save Disadvantage before its d20.
  const blast = {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 13}}};
  state = planStagedActionResolution({id: "resolution:rune-save", actorSystem: actorSystem(1), action: actionItem(blast),
    source: {actorId: "actor-source"}, targets: [target("orc", {disposition: "hostile"})],
    save: {rollModeOfferByTarget: {"token-orc": {chooser: "target-controller", rollerName: "Orc", options: [hinder]}}}}).state;
  assert.equal(answer(hinder.value).payload.label, "WILDPATH.ROLLMODEOFFER.Normal");
  assert.equal(state.pendingRequests[0].payload.rollRequest.rollMode, "disadvantage");
});

test("Savage Attacker: a hit's weapon dice are rolled twice, the higher kept, doubled on a critical; the hit records its use", () => {
  const definition = {schemaVersion: 1, id: "action:axe", label: "Axe", costs: {allOf: []}, tags: ["weapon"],
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const strike = id => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage: {modifierTotal: 3, bestOfTwo: {once: {key: "savage-attacker", turn: "c:1:0"}}},
    targeting: orcAt(12)});
  let step = answerStep(strike("resolution:savage"), {total: 15, die: 15});
  step = answerStep(step.next, {total: 9});
  assert.equal(step.formula, "{1d8,1d8}kh + 3");
  assert.deepEqual(step.next.state.mutationPlans.find(entry => entry.type === "sourceUpdate")?.updates,
    {"flags.wildpath.onceUsed.savage-attacker": "c:1:0"});
  step = answerStep(strike("resolution:savage-crit"), {total: 20, die: 20});
  assert.equal(answerStep(step.next, {total: 12}).formula, "{2d8,2d8}kh + 3", "a critical doubles the dice in both rolls");
});

test("Piercer: a critical piercing hit rolls one more die; a hit's lowest die below average is rolled again, once a turn", () => {
  const definition = {schemaVersion: 1, id: "action:spear", label: "Spear", costs: {allOf: []}, tags: ["weapon"],
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "point", expression: {type: "dice", number: 1, faces: 8}, damageType: "piercing", provenance: "weapon-base"}]};
  const strike = (id, damage) => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage, targeting: orcAt(12)});
  const dice = results => ({total: results.reduce((sum, value) => sum + value, 0),
    dice: [{number: results.length, faces: 8, results: results.map(result => ({result, active: true}))}]});
  const used = state => state.mutationPlans.filter(entry => entry.type === "sourceUpdate").map(entry => entry.updates);
  const crit = answerStep(strike("resolution:piercer-crit", {criticalDice: [{dice: 1, damageTypes: ["piercing"]}]}), {total: 20, die: 20});
  assert.equal(answerStep(crit.next, dice([5, 5, 5])).formula, "3d8", "doubled, then one more");
  const puncture = {rerollDice: [{count: 1, once: {key: "f-piercer-puncture", turn: "c:1:0"}}]};
  let step = answerStep(strike("resolution:puncture", puncture), {total: 15, die: 15});
  step = answerStep(step.next, dice([2]));
  step = answerStep(step.next, dice([7]));
  assert.equal(step.formula, "1d8", "the 2, below the average 4.5, is rolled again");
  assert.equal(step.next.state.input.damage.components[0].amount, 7);
  assert.deepEqual(used(step.next.state), [{"flags.wildpath.onceUsed.f-piercer-puncture": "c:1:0"}]);
  const beside = {rerollDice: [...puncture.rerollDice, {count: 1, damageTypes: ["cold"], once: {key: "f-frost", turn: "c:1:0"}}]};
  step = answerStep(answerStep(answerStep(strike("resolution:puncture-beside", beside), {total: 15, die: 15}).next, dice([2])).next, dice([7]));
  assert.deepEqual(used(step.next.state), [{"flags.wildpath.onceUsed.f-piercer-puncture": "c:1:0"}], "a reroll with no die of its type keeps its use");
  step = answerStep(strike("resolution:puncture-high", puncture), {total: 15, die: 15});
  step = answerStep(step.next, dice([6]));
  assert.deepEqual([step.next.state.pendingRequests.length, used(step.next.state)], [0, []], "no die to reroll: its use is kept");
  const missed = answerStep(strike("resolution:puncture-miss", puncture), {total: 3, die: 3}).next;
  assert.deepEqual(used(missed.state), [], "a miss rolls nothing");
});

test("explode (a damage component's: Sorcerous Burst): each die showing its face rolls one more, up to max extra dice", async () => {
  const burst = (id, explode, number=1) => planStagedActionResolution({id, actorSystem: actorSystem(1), source: {actorId: "actor-source"},
    action: actionItem({schemaVersion: 1, id: "action:burst", label: "Burst", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      damage: [{id: "burst", expression: {type: "dice", number, faces: 8}, damageType: "acid", provenance: "spell-base", ...(explode ? {explode} : {})}]}),
    targets: [target("orc")]}).state;
  const answer = (state, value) => respond(state, value).state;
  const formula = state => rollFormulaForRequest(state.pendingRequests[0].payload.rollRequest).formula;
  const dice = results => ({total: results.reduce((sum, value) => sum + value, 0),
    dice: [{number: results.length, faces: 8, results: results.map(result => ({result, active: true}))}]});
  const amount = state => {
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    return [state.input.damage.components[0].amount, state.input.damage.components[0].metadata.exploded];
  };
  let state = answer(burst("resolution:burst-8-8-3", {on: 8, max: 2}), dice([8]));
  assert.equal(formula(state), "1d8", "the 8 rolls another d8");
  state = answer(state, dice([8]));
  assert.equal(formula(state), "1d8", "and that 8 another");
  assert.deepEqual(amount(answer(state, dice([3]))), [19, 2], "8 + 8 + 3: two extra dice");
  state = answer(answer(answer(burst("resolution:burst-max", {on: 8, max: 2}), dice([8])), dice([8])), dice([8]));
  assert.deepEqual(amount(state), [24, 2], "the max reached: the third 8 rolls nothing more");
  assert.deepEqual(amount(answer(burst("resolution:burst-none", {on: 8, max: 2}), dice([7]))), [7, 0], "no 8: no extra die");
  assert.deepEqual(amount(answer(burst("resolution:burst-zero", {on: 8, max: 0}), dice([8]))), [8, 0], "max 0 adds none");
  assert.deepEqual(amount(answer(burst("resolution:burst-off", null), dice([8]))), [8, undefined], "without explode an 8 is just 8");
  // The extra die keeps the damage roll's visibility: a GM's private damage roll does not show its 8 publicly.
  const hidden = planStagedActionResolution({id: "resolution:burst-gm", actorSystem: actorSystem(1), source: {actorId: "actor-source"},
    context: {messageMode: "gm"}, action: actionItem({schemaVersion: 1, id: "action:burst", label: "Burst", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1}, damage: [{id: "burst", expression: {type: "dice", number: 1, faces: 8},
        damageType: "acid", provenance: "spell-base", explode: {on: 8, max: 2}}]}), targets: [target("orc")]}).state;
  const firstVisibility = hidden.pendingRequests[0].payload.rollRequest.visibility;
  assert.notEqual(firstVisibility, "public");
  assert.equal(answer(hidden, dice([8])).pendingRequests[0].payload.rollRequest.visibility, firstVisibility);
  // Two 8s on 2d8 (a cantrip's later dice): two extra dice at once, capped at max.
  state = answer(burst("resolution:burst-two", {on: 8, max: 3}, 2), dice([8, 8]));
  assert.equal(formula(state), "2d8");
  state = answer(state, dice([8, 1]));
  assert.equal(formula(state), "1d8", "the extra 8 owes one more");
  assert.deepEqual(amount(answer(state, dice([8]))), [16 + 9 + 8, 3], "and the max of 3 stops the next");

  // Physical dice: a typed total is the die's face for one die, and the extra die is asked of the physical roller too.
  const physical = async (state, total) => {
    const rollRequest = state.pendingRequests[0].payload.rollRequest;
    const provided = await executeRollRequest({request: rollRequest, providers: [createPhysicalDiceProvider()],
      context: {physicalRolls: {[rollRequest.id]: {requestId: rollRequest.id, resolutionId: rollRequest.resolutionId, type: rollRequest.type, total}}}});
    assert.equal(provided.ok, true, JSON.stringify(provided));
    return answer(state, provided.result);
  };
  state = await physical(burst("resolution:burst-physical", {on: 8, max: 2}), 8);
  assert.equal(formula(state), "1d8", "a typed 8 on one d8 asks the extra die");
  state = await physical(state, 5);
  assert.deepEqual(amount(state), [13, 1]);
  assert.equal(state.rollResults.at(-1).rollResult.provenance.type, "physical");
  assert.deepEqual(amount(await physical(burst("resolution:burst-physical-2d8", {on: 8, max: 2}, 2), 9)), [9, 0],
    "a typed 9 on 2d8 shows no face for sure");
});

test("maximumDice (a RollOutcome maximum on damage: Sword of Sharpness against an object): its own dice unrolled at their highest, its extras rolled", () => {
  const definition = {schemaVersion: 1, id: "action:sword", label: "Sword", costs: {allOf: []}, tags: ["weapon"],
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const strike = (id, damage) => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage: {modifierTotal: 2, extraComponents: [{id: "extra:fire", expression: {type: "dice", number: 1,
      faces: 6}, damageType: "fire", provenance: "additional"}], ...damage},
    targeting: {required: true, candidates: [{id: "door", target: target("door", {defenses: {ac: {value: 12}}}),
      actor: {id: "actor-door"}, disposition: "neutral", kind: "creature"}]}});
  const answer = (state, value) => respond(state, value).state;
  const formula = state => rollFormulaForRequest(state.pendingRequests[0].payload.rollRequest).formula;
  let state = answer(strike("resolution:maximum", {maximumDice: true}).state, {total: 15, die: 15});
  assert.equal(formula(state), "1d6", "the blade is not rolled: only the fire is");
  state = answer(state, {total: 3, dice: [{number: 1, faces: 6, results: [{result: 3, active: true}]}]});
  assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
  assert.deepEqual(state.input.damage.components.map(component => component.amount), [10, 3], "8 and its 2, then the rolled 3");
  const rolled = answer(strike("resolution:rolled", {}).state, {total: 15, die: 15});
  assert.equal(formula(rolled), "1d8 + 2", "without it the blade is rolled");
});

test("damageTypeOptions (a RollOutcome damage-types: Exceptional Training's Force): its own damage deals the option a resistant target takes more of", () => {
  const definition = {schemaVersion: 1, id: "action:bite", label: "Bite", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "bite", expression: {type: "dice", number: 1, faces: 8}, damageType: "piercing", provenance: "weapon-base"}]};
  const bite = (id, damage) => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage,
    targeting: {required: true, candidates: [{id: "golem", target: target("golem", {defenses: {ac: {value: 10}}}),
      actor: {id: "actor-golem"}, disposition: "enemy", kind: "creature"}]},
    durability: {targetSystems: {"actor:actor-golem": {resources: {health: {value: 30, max: 30}}}},
      adjustmentProfiles: {"actor:actor-golem": {resistances: [{damageTypes: ["piercing"], multiplier: 0.5}]}}}});
  const answer = (state, value) => respond(state, value).state;
  const dealt = damage => {
    const state = answer(answer(bite(`resolution:bite-${Boolean(damage.damageTypeOptions)}`, damage).state, {total: 15, die: 15}), {total: 8});
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    return state.mutationPlans.find(entry => entry.type === "durabilityDamage")?.plan.appliedAmount;
  };
  assert.equal(dealt({damageTypeOptions: ["force"]}), 8, "Force, which it does not resist");
  assert.equal(dealt({}), 4, "without it: piercing, halved");
});

test("extra damage gated on the d20 (natural: Mace of Smiting's 20) counts only when the kept die shows it, critical or not", () => {
  const definition = {schemaVersion: 1, id: "action:mace", label: "Mace", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "head", expression: {type: "constant", value: 4}, damageType: "bludgeoning", provenance: "weapon-base"}]};
  const run = (id, roll, {natural=20, policy={}, expression={type: "constant", value: 7}}={}) => {
    const events = [];
    const services = {reactions: {discover: ({event}) => { events.push(event); return {}; }}};
    let state = planStagedActionResolution({id, actorSystem: {...actorSystem(1), abilities: {might: {value: 18}, agility: {value: 14}}},
      action: actionItem(definition), source: {actorId: "actor-source"}, attack: {policy},
      damage: {extraComponents: [{id: "extra:smiting", expression, damageType: "bludgeoning",
        provenance: "additional", metadata: {ruleId: "smiting", natural}, once: {key: "smiting", turn: "c:1:0"}}]},
      targeting: orcAt(12), services}).state;
    state = respond(state, roll, services).state;
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    const hit = events.find(event => event?.type === AUTOMATION_EVENT_TYPES.ATTACK_HIT);
    return {total: state.results.damageResolution.results[0].total, tagged: hit.tags.includes("extra:smiting"),
      used: state.mutationPlans.some(entry => (entry.type === "sourceUpdate") && ("flags.wildpath.onceUsed.smiting" in entry.updates))};
  };
  assert.deepEqual(run("resolution:smite-20", {total: 25, die: 20}), {total: 11, tagged: true, used: true},
    "a 20: the flat 7 lands (a critical doubles no flat amount), its tag and once-a-turn use with it");
  assert.deepEqual(run("resolution:smite-19-crit", {total: 24, die: 19}, {policy: {criticalHitThreshold: 19}}),
    {total: 4, tagged: false, used: false}, "a 19 a widened range makes critical: no 7, no tag, its use kept");
  assert.deepEqual(run("resolution:smite-15", {total: 20, die: 15}), {total: 4, tagged: false, used: false});
  assert.deepEqual(run("resolution:smite-uncritical", {total: 25, die: 20, metadata: {notCritical: true}}),
    {total: 11, tagged: true, used: true}, "a 20 made a normal hit (Guardian Emblem) still shows 20");
  // At least: a homebrew "on a 19 or 20".
  assert.equal(run("resolution:smite-19", {total: 24, die: 19}, {natural: 19}).total, 11);
  assert.equal(run("resolution:smite-18", {total: 23, die: 18}, {natural: 19}).total, 4);
  // Boon of Irresistible Offense's amount (Q85): the higher of Strength and Dexterity.
  assert.equal(run("resolution:smite-boon", {total: 25, die: 20}, {expression: {type: "max", terms: [{type: "ability-score", ability: "might"},
    {type: "ability-score", ability: "agility"}]}}).total, 22);
});

test("extra damage gated on the roll mode (rollModes: Sneak Attack's Advantage) counts only when its hit was rolled with one, as a cancel or rider left it", () => {
  const definition = {schemaVersion: 1, id: "action:rapier", label: "Rapier", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "constant", value: 4}, damageType: "piercing", provenance: "weapon-base"}]};
  const run = (id, rollMode, roll, rollModes=["advantage"]) => {
    const events = [];
    const services = {reactions: {discover: ({event}) => { events.push(event); return {}; }}};
    let state = planStagedActionResolution({id, actorSystem: {...actorSystem(1), abilities: {might: {value: 10}, agility: {value: 10}}},
      action: actionItem(definition), source: {actorId: "actor-source"}, attack: {rollMode},
      damage: {extraComponents: [{id: "extra:sneak", expression: {type: "constant", value: 7}, damageType: "piercing",
        provenance: "additional", metadata: {ruleId: "sneak-attack", rollModes}, once: {key: "sneak", turn: "c:1:0"}}]},
      targeting: orcAt(12), services}).state;
    const request = state.pendingRequests[0];
    assert.equal(request.payload.rollRequest.rollMode, rollMode);
    state = answerRoll(state, {natural: 15, total: 15, ...roll}, {services}).state;
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    const hit = events.find(event => event?.type === AUTOMATION_EVENT_TYPES.ATTACK_HIT);
    return {total: state.results.damageResolution.results[0].total, tagged: hit.tags.includes("extra:sneak-attack"),
      used: state.mutationPlans.some(entry => (entry.type === "sourceUpdate") && ("flags.wildpath.onceUsed.sneak" in entry.updates)),
      rolled: state.input.damage.extraComponents.length};
  };
  assert.deepEqual(run("resolution:sneak-advantage", "advantage", {}), {total: 11, tagged: true, used: true, rolled: 1});
  // A Warding Flare's Disadvantage (or a cancel) left it normal before the d20: no Sneak Attack, no tag, its use kept,
  // and its dice are not rolled.
  assert.deepEqual(run("resolution:sneak-flared", "normal", {}), {total: 4, tagged: false, used: false, rolled: 0});
  assert.deepEqual(run("resolution:sneak-claimed", "normal", {rollMode: "advantage"}), {total: 4, tagged: false, used: false, rolled: 0},
    "a roller's answer can't claim the mode it was asked for is Advantage");
  // An ally beside the target: normal or Advantage, not Disadvantage.
  assert.equal(run("resolution:sneak-ally", "normal", {}, ["normal", "advantage"]).total, 11);
  assert.equal(run("resolution:sneak-ally-disadvantage", "disadvantage", {}, ["normal", "advantage"]).total, 4);
});

test("damage dealt with no roll has its own card row, after the damage roll and seen as openly as it (live 9, 4c)", () => {
  const strike = (id, attackRoll, {head={type: "dice", number: 2, faces: 6}, save=false, extras=[]}={}) => {
    const definition = {schemaVersion: 1, id: "action:mace", label: "Mace", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1},
      ...(save ? {save: {ability: "might", dc: {type: "fixed", value: 15}}}
        : {attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}}),
      damage: [{id: "head", expression: head, damageType: "bludgeoning", provenance: "weapon-base",
        ...(save ? {saveOutcomePolicy: "half"} : {})}]};
    let state = planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
      source: {actorId: "actor-source"}, damage: {extraComponents: [
        {id: "extra:smiting", expression: {type: "constant", value: 7}, damageType: "bludgeoning", provenance: "additional",
          metadata: {ruleId: "smiting", natural: 20, sourceName: "Mace of Smiting"}},
        {id: "extra:flame", expression: {type: "constant", value: 2}, damageType: "fire", provenance: "additional",
          metadata: {ruleId: "flame", sourceName: "Flame Tongue"}}, ...extras]},
      targeting: orcAt(12)}).state;
    for ( const value of [attackRoll, {total: 9, visibility: "gm-only"}] ) {
      const request = state.pendingRequests[0];
      if ( !request ) break;
      state = respond(state, {...value, metadata: {visibility: value.visibility ?? "public"}}).state;
    }
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    return {dealt: state.results.damageResolution?.results[0]?.total ?? 0, rows: sanitizeResolutionResultForTransport({state}).rolls
      .map(entry => [entry.type, entry.label, entry.rollResult?.total, entry.visibility])};
  };
  const named = (type, name, total) => ["fixed-damage", {key: "WILDPATH.CHAT.Roll.NamedDamage", damageType: type, name}, total, "gm-only"];
  const smite = strike("resolution:card-smite-20", {total: 25, die: 20});
  assert.equal(smite.dealt, 18, "9 + 7 + 2");
  assert.deepEqual(smite.rows.slice(1), [
    ["damage-roll", {key: "WILDPATH.CHAT.Roll.Damage", damageType: "bludgeoning"}, 9, "gm-only"],
    named("bludgeoning", "Mace of Smiting", 7), named("fire", "Flame Tongue", 2)], "every amount dealt, adding up to 18");
  assert.deepEqual(strike("resolution:card-smite-15", {total: 20, die: 15}).rows.slice(2), [named("fire", "Flame Tongue", 2)],
    "the gated 7 a 15 did not deal has no row; the ungated 2 has");
  assert.deepEqual(strike("resolution:card-miss", {total: 3, die: 3}).rows.slice(1), [], "a miss deals nothing");
  // A fixed head with no roll of damage (an Unarmed Strike's 1): its row, unnamed, as openly as the attack roll.
  assert.deepEqual(strike("resolution:card-fixed", {total: 25, die: 20}, {head: {type: "constant", value: 4}}).rows, [
    ["attack-roll", {key: "WILDPATH.CHAT.Roll.Attack"}, 25, "public"],
    ["fixed-damage", {key: "WILDPATH.CHAT.Roll.Damage", damageType: "bludgeoning"}, 4, "public"],
    [...named("bludgeoning", "Mace of Smiting", 7).slice(0, 3), "public"], [...named("fire", "Flame Tongue", 2).slice(0, 3), "public"]]);
  // A save's half: the amount as a roll of it shows, before the save halved it.
  const saved = strike("resolution:card-save", {total: 20, die: 18}, {save: true});
  assert.deepEqual([saved.dealt, saved.rows.at(-1)], [5, named("fire", "Flame Tongue", 2)], "half of 9 + 2, its row the whole 2");
  // All of a save's damage fixed: no roll of damage, and its first roll is the target's own (a GM's private save). The
  // source's damage is not hidden as that save is.
  const fixedSave = strike("resolution:card-fixed-save", {total: 3, die: 3, visibility: "gm-only"},
    {head: {type: "constant", value: 4}, save: true});
  assert.deepEqual(fixedSave.rows.map(row => [row[0], row[2], row[3]]), [["save-roll", 3, "gm-only"], ["fixed-damage", 4, "public"],
    ["fixed-damage", 2, "public"]], "after the save, public: no roll of the source's to follow");
  // A fixed penalty (Reduce's, written as a number) took 3 off: its row says so, so the card still adds up (9 + 7 + 2 - 3).
  const reduced = strike("resolution:card-reduce", {total: 25, die: 20}, {extras: [{id: "extra:reduce", expression: {type: "constant", value: 3},
    damageType: "bludgeoning", provenance: "additional", metadata: {ruleId: "reduce", subtract: true, sourceName: "Reduce"}}]});
  assert.deepEqual([reduced.dealt, reduced.rows.at(-1)], [15, ["fixed-damage", {key: "WILDPATH.CHAT.Roll.LessDamage"}, 3, "gm-only"]]);
});

test("damage that takes a creature to 0 says so on its card, and a save that spares it all leaves no row", () => {
  const services = {targetActors: {"token-orc": {system: {resources: {health: {value: 20, max: 30, temp: 0}}}}}};
  const rows = natural => {
    const definition = {schemaVersion: 1, id: "action:glare", label: "Glare", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      save: {ability: "wits", dc: {value: 15}}, damage: [{id: "all", expression: {type: "constant", value: 0}, damageType: "untyped", toZero: true,
        saveOutcomePolicy: {success: "none", failure: "full"}}]};
    const asked = planStagedActionResolution({id: `resolution:glare-${natural}`, actorSystem: actorSystem(1), action: actionItem(definition),
      source: {actorId: "actor-source"}, targeting: orcAt(12), durability: {targetSystems: {"token-orc": {resources: {health: {value: 20, max: 30, temp: 0}}, pools: []}}}, services}).state;
    const {state} = respond(asked, {total: natural, die: natural, metadata: {visibility: "public"}}, services);
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    return sanitizeResolutionResultForTransport({state}).rolls.slice(1).map(entry => [entry.label.key, entry.rollResult.total]);
  };
  assert.deepEqual(rows(3), [["WILDPATH.CHAT.Roll.ToZero", 20]]);
  assert.deepEqual(rows(18), []);
});

test("an offer set to Always changes a d20 without asking, unless two options stand open", () => {
  const option = (add, extra) => ({value: `rune:${add}`, name: "Rune", add, label: add, payerRef: "Actor.hero", always: true,
    plan: {ok: true, updates: {"system.pools.0.value": 0}, payments: []}, ...extra});
  const first = (id, options) => orcStrikesHero(id, {rollMode: "normal", rollModeOffer: {chooser: "source-controller", options}}).pendingRequests[0];
  assert.equal(first("resolution:always", [option("advantage")]).payload.rollRequest.rollMode, "advantage");
  assert.equal(first("resolution:always-two", [option("advantage"), option("disadvantage")]).type, RESOLUTION_REQUEST_TYPES.CHOICE);
  assert.equal(first("resolution:always-not", [option("advantage", {always: undefined})]).type, RESOLUTION_REQUEST_TYPES.CHOICE);
});

test("a damage roll's card row names the type a Critical Hit dealt, not the one asked for (live, 1.0)", () => {
  const row = (id, die) => {
    const definition = {schemaVersion: 1, id: "action:blade", label: "Blade", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
      damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base",
        metadata: {onCritical: [{fromTypes: ["slashing"], damageTypes: ["cold"], force: true}]}}]};
    let state = planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
      source: {actorId: "actor-source"}, targeting: orcAt(12)}).state;
    for ( const value of [{total: die + 5, die, natural: die}, {total: 6}] ) state = respond(state, value).state;
    return [state.results.damageResolution.results[0].components[0].damageType, sanitizeResolutionResultForTransport({state}).rolls.at(-1).label];
  };
  assert.deepEqual(row("resolution:row-critical", 20), ["cold", {key: "WILDPATH.CHAT.Roll.Damage", damageType: "cold"}]);
  assert.deepEqual(row("resolution:row-hit", 15), ["slashing", {key: "WILDPATH.CHAT.Roll.Damage", damageType: "slashing"}]);
});

test("healing given with no roll has its own card row (Heal's 70), a rolled one none", () => {
  const heal = (id, expression, healingType="healing") => planStagedActionResolution({id, actorSystem: actorSystem(1), source: {actorId: "actor-source"},
    action: actionItem({schemaVersion: 1, id: "action:heal", label: "Heal", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1}, healing: [{id: "heal", healingType, expression}]}),
    targets: [target("ally", {disposition: "friendly"})],
    durability: {targetSystems: {"actor:actor-ally": {resources: {health: {value: 3, max: 100}}}}}}).state;
  const rows = state => sanitizeResolutionResultForTransport({state}).rolls.map(entry => [entry.type, entry.label, entry.rollResult?.total,
    entry.visibility]);
  assert.deepEqual(rows(heal("resolution:card-heal", {type: "constant", value: 70})),
    [["fixed-healing", {key: "WILDPATH.CHAT.Roll.Healing"}, 70, "public"]]);
  const cure = heal("resolution:card-cure", {type: "dice", number: 1, faces: 8});
  const cured = respond(cure, {total: 5}).state;
  assert.deepEqual(rows(cured).map(row => [row[0], row[2]]), [["healing-roll", 5]], "its roll only");
  // Temporary Hit Points are named, not called healing (Heroism's fixed ones, False Life's rolled ones).
  const labels = state => rows(state).map(row => row[1].key);
  assert.deepEqual(labels(heal("resolution:card-temp", {type: "constant", value: 2}, "temporary")), ["WILDPATH.CHAT.Roll.TemporaryHitPoints"]);
  assert.deepEqual(labels(respond(heal("resolution:card-temp-dice", {type: "dice", number: 2, faces: 4}, "temporary"), {total: 5}).state),
    ["WILDPATH.CHAT.Roll.TemporaryHitPoints"]);
});

test("a penalty die is rolled once even on a critical, then taken off the hit's damage, down to its minimum", () => {
  const definition = {schemaVersion: 1, id: "action:dagger", label: "Dagger", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 4}, damageType: "piercing", provenance: "weapon-base"}]};
  const strike = (id, minimum) => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, damage: {extraComponents: [{id: "extra:reduced", expression: {type: "dice", number: 1, faces: 4},
      damageType: "piercing", provenance: "additional", metadata: {ruleId: "reduced", subtract: true, ...(minimum ? {minimum} : {})}}]},
    targeting: orcAt(12)});
  const dealt = state => state.input.damage.components.map(component => component.amount);
  let step = answerStep(strike("resolution:reduced-crit"), {total: 20, die: 20});
  step = answerStep(step.next, {total: 6});
  assert.equal(step.formula, "2d4", "the dagger's own dice are doubled");
  step = answerStep(step.next, {total: 2});
  assert.equal(step.formula, "1d4", "the penalty's are not");
  assert.deepEqual(dealt(step.next.state), [4, 0], "6 less 2");
  assert.equal(step.next.state.input.damage.components[1].metadata.subtracted, 2);
  const lessFour = (id, minimum) => dealt(answerStep(answerStep(answerStep(strike(id, minimum), {total: 15, die: 15}).next, {total: 2}).next,
    {total: 4}).next.state);
  assert.deepEqual(lessFour("resolution:reduced-floor", 1), [1, 0], "Reduce: 2 less 4 is still 1 damage");
  assert.deepEqual(lessFour("resolution:enfeebled", undefined), [0, 0], "Ray of Enfeeblement: none");
  // The card names each roll from the authority's own requests: the dagger's damage, then the penalty.
  const labels = sanitizeResolutionResultForTransport({state: step.next.state}).rolls.map(roll => roll.label);
  assert.deepEqual(labels, [{key: "WILDPATH.CHAT.Roll.Attack"}, {key: "WILDPATH.CHAT.Roll.Damage", damageType: "piercing"},
    {key: "WILDPATH.CHAT.Roll.LessDamage"}]);
});

test("a rider's dice may keep only their highest (Mirror Image's d6 per duplicate): the roll asked is 2d6kh", () => {
  const images = {schemaVersion: 1, id: "action:images", label: "Mirror Image", costs: {allOf: []}, targeting: {type: "self"},
    rider: {missChance: {dice: {type: "dice", number: 2, faces: 6}, keep: "highest", atLeast: 3}}};
  const plan = planStagedActionResolution({id: "resolution:images", actorSystem: actorSystem(1), action: actionItem(images),
    source: {actorId: "actor-source"}});
  const request = plan.state.pendingRequests[0];
  assert.equal(rollFormulaForRequest(request.payload.rollRequest).formula, "2d6kh");
  const done = respond(plan.state, {total: 4});
  assert.deepEqual([done.state.results.parentDirective.data.missChance.total, done.state.results.parentDirective.data.missChance.missed], [4, true]);
  // Its d6s are a roll of its own, on its card.
  assert.deepEqual(sanitizeResolutionResultForTransport({state: done.state}).rolls.map(roll => [roll.formula, roll.rollResult?.total]),
    [["2d6kh", 4]]);
});

/** A spell (unless `tags` say otherwise) paid with the Action and one slot, cast by a caster with Boon of Spell Recall. */
function recalledCast(id, {cost="spell-slot.2", pool=cost, tags=["spell"], classes=[],
  recall={dice: {type: "dice", number: 1, faces: 4}, maxLevel: 4}}={}) {
  const bolt = {schemaVersion: 1, id: "action:bolt", label: "Bolt", tags, targeting: {type: "self"},
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}, {capability: cost, amount: 1}]}};
  return planStagedActionResolution({id, actorSystem: {...actorSystem(1, {pools: [{id: pool, value: 1, max: 2}]}), classes},
    action: actionItem(bolt), source: {actorId: "actor-source"}, slotRecall: recall});
}

const answerPlan = (plan, value) => respond(plan.state, value);

const paidUpdates = state => state.mutationPlans.find(entry => entry.type === "resourcePayment").plan.updates;

test("Boon of Spell Recall: a spell cast with a level-2 slot rolls 1d4; a 2 keeps the slot, a 3 spends it", () => {
  const plan = recalledCast("resolution:recall");
  assert.equal(plan.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);
  assert.equal(plan.state.pendingRequests[0].chooser, "source-controller", "its caster rolls it");
  assert.equal(rollFormulaForRequest(plan.state.pendingRequests[0].payload.rollRequest).formula, "1d4");
  const kept = answerPlan(plan, {total: 2});
  assert.equal(kept.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.deepEqual(paidUpdates(kept.state), {"system.resources.action.value": 0}, "the Action is spent, the slot is not");
  assert.deepEqual(kept.state.results.paymentResolution.paymentPlan.resources.map(entry => entry.resourceId), ["economy.action", "spell-slot.2"],
    "the spell was still cast with the slot");
  const step = kept.state.results.actionResult.steps.find(entry => entry.stage === "resourcePayment");
  assert.deepEqual(step.data.slotRecall, {level: 2, total: 2, kept: true});
  assert.deepEqual(sanitizeResolutionResultForTransport({state: kept.state}).rolls.map(roll => [roll.formula, roll.rollResult?.total, roll.label]),
    [["1d4", 2, {key: "WILDPATH.CHAT.Roll.SlotKept"}]], "its d4 is on the card");
  const spent = answerPlan(recalledCast("resolution:recall-spent"), {total: 3});
  assert.deepEqual(paidUpdates(spent.state), {"system.resources.action.value": 0, "system.pools.0.value": 0});
  assert.deepEqual(sanitizeResolutionResultForTransport({state: spent.state}).rolls.map(roll => roll.label), [{key: "WILDPATH.CHAT.Roll.SlotSpent"}]);
});

test("Boon of Spell Recall: no d4 for a level-5 slot, a slot spent by no spell (Eldritch Smite), a free cast, or without the boon", () => {
  const cases = {
    "a level-5 slot": recalledCast("resolution:recall-5", {cost: "spell-slot.5"}),
    "Eldritch Smite's untagged pact slot": recalledCast("resolution:recall-eldritch", {cost: "spell-slot.pact", tags: [],
      classes: [{id: "warlock", level: 5, spellcasting: {progression: "pact"}}]}),
    "a free cast": recalledCast("resolution:recall-free", {cost: "fey-touched"}),
    "no boon": recalledCast("resolution:recall-none", {recall: null})
  };
  for ( const [name, plan] of Object.entries(cases) ) {
    assert.equal(plan.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, name);
    assert.equal(paidUpdates(plan.state)["system.pools.0.value"], 0, `${name}: spent as usual`);
  }
});

test("Boon of Spell Recall: a Pact Magic slot rolls at its Pact Magic level, even paying for a lower-level spell", () => {
  const warlock = {pool: "spell-slot.pact", classes: [{id: "warlock", level: 5, spellcasting: {progression: "pact"}}]};
  assert.deepEqual(paidUpdates(answerPlan(recalledCast("resolution:pact", {...warlock, cost: "spell-slot.1"}), {total: 3}).state),
    {"system.resources.action.value": 0}, "a 3 keeps a level-3 pact slot");
  assert.equal(paidUpdates(answerPlan(recalledCast("resolution:pact-1", {...warlock, cost: "spell-slot.1"}), {total: 1}).state)["system.pools.0.value"], 0,
    "a 1 does not: the slot is level 3");
});

test("Boon of Spell Recall: 2024 Wild Companion casts Find Familiar with its slot, so a 1 keeps a level-1 slot", () => {
  const companion = srdItem("wild-companion-summon-with-spell-slot-phbdrdWildCompan")
    .system.definition;
  assert.ok(companion.tags.includes("component:verbal") && !companion.tags.includes("component:material"), "Counterspell sees it; no Material");
  const plan = planStagedActionResolution({id: "resolution:wild-companion", actorSystem: actorSystem(1, {pools: [{id: "spell-slot.1", value: 1, max: 2}]}),
    action: actionItem(companion), source: {actorId: "actor-source"}, slotRecall: {dice: {type: "dice", number: 1, faces: 4}, maxLevel: 4}});
  const configured = respond(plan.state, {choices: {slot: "spell-slot.1", "summon-creature": companion.configuration[1].options[0].id}});
  assert.equal(configured.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL, "its d4 is rolled");
  assert.deepEqual(paidUpdates(answerPlan(configured, {total: 1}).state), {"system.resources.action.value": 0}, "the slot is kept");
});

test("Boon of Spell Recall: physical and digital d4s keep the slot alike, and an answered d4 is not asked again", async () => {
  const kept = async (id, providers, context={}) => {
    const plan = recalledCast(id);
    const rollRequest = plan.state.pendingRequests[0].payload.rollRequest;
    const provided = await executeRollRequest({request: rollRequest, providers, context: {physicalRolls: {[rollRequest.id]: {
      requestId: rollRequest.id, resolutionId: rollRequest.resolutionId, type: rollRequest.type, total: 2}}, ...context}});
    assert.equal(provided.ok, true, JSON.stringify(provided));
    return answerPlan(plan, provided.result);
  };
  const physical = await kept("resolution:recall-physical", [createPhysicalDiceProvider()]);
  const digital = await kept("resolution:recall-digital", [createTestRollProvider({result: {total: 2}})]);
  for ( const done of [physical, digital] ) assert.deepEqual(paidUpdates(done.state), {"system.resources.action.value": 0});
  assert.equal(physical.state.rollResults[0].rollResult.provenance.type, "physical");
  const again = resumeStagedActionResolution({state: physical.state, response: {resolutionId: physical.state.id,
    requestId: physical.state.rollResults[0].requestId, type: RESOLUTION_REQUEST_TYPES.ROLL, value: {total: 3}}});
  assert.equal(again.state.rollRequests.filter(request => request.id.endsWith("slot-recall")).length, 1, "one d4 only");
  assert.deepEqual(paidUpdates(again.state), {"system.resources.action.value": 0});
});

test("a reaction that counters (Counterspell): its target's failed save asks the parent to be cancelled; a success does not", () => {
  const counterspell = {schemaVersion: 1, id: "action:counterspell", label: "Counterspell", costs: {allOf: []}, counters: true,
    targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 15}}};
  const cast = (id, natural) => {
    const plan = planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(counterspell),
      source: {actorId: "actor-source"}, targets: [target("caster")]});
    return answerRoll(plan.state, {natural, total: natural});
  };
  assert.deepEqual(cast("resolution:countered", 4).state.results.parentDirective,
    {type: "cancel-parent", code: "COUNTERED", reason: "Counterspell stopped it.", data: {}});
  assert.equal(cast("resolution:resisted", 18).state.results.parentDirective, undefined);
  // A save-gated counter that `wastes` carries it too, as the save-less one does.
  counterspell.wastes = true;
  assert.deepEqual(cast("resolution:wasted", 4).state.results.parentDirective.data, {wastes: true});
});

test("a rider gated on its save (saveOutcomePolicy: a Jinx's certain miss) changes the parent only on that outcome", async () => {
  const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
  const jinx = {schemaVersion: 1, id: "action:jinx", label: "Jinx", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "wits", dc: {value: 13}},
    rider: {missChance: {dice: {type: "constant", value: 1}, atLeast: 1}, saveOutcomePolicy: "failure"}};
  const use = (id, natural, definition=jinx) => {
    const plan = planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(definition),
      source: {actorId: "actor-source"}, targets: [target("attacker")]});
    return answerRoll(plan.state, {natural, total: natural});
  };
  const failed = use("resolution:jinxed", 4).state;
  assert.equal(failed.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.deepEqual([failed.results.parentDirective.type, failed.results.parentDirective.data.missChance.missed], ["augment", true]);
  assert.equal(use("resolution:shrugged", 18).state.results.parentDirective, undefined, "a success leaves the hit a hit");
  // Without the gate the same rider makes the miss whatever the save did.
  const {saveOutcomePolicy: _gate, ...ungated} = jinx.rider;
  assert.equal(use("resolution:ungated", 18, {...jinx, rider: ungated}).state.results.parentDirective.data.missChance.missed, true);
  // "success" is the other way round: only a save lets the rider through.
  const onSuccess = {...jinx, rider: {...jinx.rider, saveOutcomePolicy: "success"}};
  assert.equal(use("resolution:success-saved", 18, onSuccess).state.results.parentDirective.data.missChance.missed, true);
  assert.equal(use("resolution:success-failed", 4, onSuccess).state.results.parentDirective, undefined);
  // Validation: "failure" or "success" only, and only beside a save.
  assert.equal(validateActionDefinition(jinx).ok, true);
  assert.equal(validateActionDefinition(onSuccess).ok, true);
  assert.equal(validateActionDefinition({...jinx, rider: {...jinx.rider, saveOutcomePolicy: true}}).ok, false);
  const {save: _save, ...unsaved} = jinx;
  assert.equal(validateActionDefinition(unsaved).ok, false);
});

test("a counter with no save but a check cancels only when its check succeeds, as the check gates stabilize", () => {
  const definition = {schemaVersion: 1, id: "action:dispel", label: "Dispel", costs: {allOf: []}, counters: true,
    targeting: {type: "single", required: true, count: 1}, check: {ability: "wits", dc: {value: 10}}};
  const waiting = planStagedActionResolution({id: "resolution:check-counter", actorSystem: actorSystem(1), action: actionItem(definition),
    source: {actorId: "actor-source"}, targets: [target("caster")], sourceEvent: {type: "action.declared", data: {castLevel: 3}}});
  const request = waiting.state.pendingRequests[0];
  assert.equal(request.payload.rollRequest.type, ROLL_TYPES.ABILITY_CHECK);
  const roll = total => respond(waiting.state, {total, die: total});
  assert.equal(roll(14).state.results.parentDirective?.code, "COUNTERED");
  assert.equal(roll(6).state.results.parentDirective, undefined, "a failed check cancels nothing");
});

test("a counter with no save (Ioun Stone of Absorption) cancels once paid, spending the spell's level of its pool; a cantrip spends none", () => {
  const stone = {schemaVersion: 1, id: "action:stone", label: "Ioun Stone", counters: true, wastes: true,
    costs: {allOf: [{capability: "reaction", amount: 1}, {capability: "stone", amount: 1,
      amountExpression: {type: "context", path: "event.data.castLevel"}}]},
    targeting: {type: "single", required: true, count: 1}};
  const use = (id, sourceEvent, definition=stone) => planStagedActionResolution({id, actorSystem: actorSystem(1, {pools: [{id: "stone", value: 20, max: 20}]}),
    action: actionItem(definition), source: {actorId: "actor-source"}, targets: [target("caster")], sourceEvent});
  const third = use("resolution:stone-3", {type: "action.declared", data: {castLevel: 3}});
  assert.equal(third.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(third.state.errors));
  assert.deepEqual(third.state.results.parentDirective, {type: "cancel-parent", code: "COUNTERED", reason: "Ioun Stone stopped it.",
    data: {wastes: true}}, "its wastes rides the directive's data, which the reaction resolver keeps");
  assert.equal(paidUpdates(third.state)["system.pools.0.value"], 17, "three of its twenty levels");
  const cantrip = use("resolution:stone-0", {type: "action.declared", data: {castLevel: 0}});
  assert.equal(paidUpdates(cantrip.state)["system.pools.0.value"], undefined, "Q82: a cantrip is 0 levels");
  const sheet = use("resolution:stone-sheet", null);
  assert.deepEqual([sheet.state.status, sheet.state.errors.at(-1).code], [RESOLUTION_STATE_STATUS.FAILED, "PAYMENT_UNAVAILABLE"],
    "used from the sheet, with no spell to read, it is refused");
  // A rider beside it never makes a second directive: the cancel wins.
  const ridden = use("resolution:stone-rider", {type: "action.declared", data: {castLevel: 1}}, {...stone, rider: {rollMode: "normal"}});
  assert.equal(ridden.state.results.parentDirective.type, "cancel-parent");
  // Counterspell's save keeps it from cancelling at payment: only its failed save does.
  const saved = use("resolution:stone-save", {type: "action.declared", data: {castLevel: 1}}, {...stone, save: {ability: "fortitude", dc: {value: 15}}});
  assert.equal(saved.state.results.parentDirective, undefined);
});

test("a restore worked out from the event it answers (Staff of the Magi's Spell Absorption) gains the spell's level, up to its maximum", () => {
  const staff = {schemaVersion: 1, id: "action:staff", label: "Staff", counters: true, costs: {allOf: [{capability: "reaction", amount: 1}]},
    targeting: {type: "single", required: true, count: 1},
    restores: [{resourceId: "staff", amount: 1, amountExpression: {type: "context", path: "event.data.castLevel"}}]};
  const absorbed = (charges, castLevel) => paidUpdates(planStagedActionResolution({id: `resolution:staff-${charges}-${castLevel}`,
    actorSystem: actorSystem(1, {pools: [{id: "staff", value: charges, max: 50}]}), action: actionItem(staff),
    source: {actorId: "actor-source"}, targets: [target("caster")], sourceEvent: {type: "action.declared", data: {castLevel}}}).state)["system.pools.0.value"];
  assert.equal(absorbed(10, 4), 14);
  assert.equal(absorbed(48, 5), 50, "clamped: its explosion is by hand");
});

test("a restore's dice are rolled once it is paid for, physical or digital, and refill by what they show", async () => {
  const use = (id, amountExpression, {pools=[{id: "embers", value: 1, max: 9}], ...entry}={}) => planStagedActionResolution({id,
    actorSystem: {...actorSystem(1, {pools}), details: {level: 3}}, action: actionItem({schemaVersion: 1, id: "action:rekindle", label: "Rekindle",
      targeting: {type: "self"}, costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
      restores: [{resourceId: "embers", amount: 1, amountExpression, ...entry}]}), source: {actorId: "actor-source"}});
  const d4 = {type: "dice", number: 1, faces: 4};
  const plan = use("resolution:embers", d4);
  assert.equal(plan.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);
  const rollRequest = plan.state.pendingRequests[0].payload.rollRequest;
  assert.equal(rollFormulaForRequest(rollRequest).formula, "1d4");
  for ( const provider of [createPhysicalDiceProvider(), createTestRollProvider({result: {total: 3}})] ) {
    const provided = await executeRollRequest({request: rollRequest, providers: [provider], context: {physicalRolls: {[rollRequest.id]: {
      requestId: rollRequest.id, resolutionId: rollRequest.resolutionId, type: rollRequest.type, total: 3}}}});
    const done = answerPlan(plan, provided.result);
    assert.equal(done.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(done.state.errors));
    assert.equal(paidUpdates(done.state)["system.pools.0.value"], 4);
    assert.deepEqual(sanitizeResolutionResultForTransport({state: done.state}).rolls.map(roll => [roll.formula, roll.rollResult?.total, roll.label]),
      [["1d4", 3, {key: "WILDPATH.CHAT.Roll.Restored"}]]);
  }
  // Its dice of any size: rolled once, then spread over what is spent.
  const rested = use("resolution:embers-hit-dice", d4, {resourceId: "hit-die",
    pools: [{id: "hit-die.d6", value: 0, max: 4}, {id: "hit-die.d10", value: 2, max: 3}]});
  assert.deepEqual([0, 1].map(index => paidUpdates(answerPlan(rested, {total: 3}).state)[`system.pools.${index}.value`]), [2, 3]);
  // Two dice terms and a flat part, the first with its own bonus: 2 + 1, then 4, then 1.
  const mixed = use("resolution:embers-mixed", {type: "add", terms: [{...d4, bonus: 1}, {type: "dice", number: 1, faces: 6}, {type: "constant", value: 1}]});
  assert.equal(paidUpdates(answerPlan(answerPlan(mixed, {total: 2}), {total: 4}).state)["system.pools.0.value"], 9);
  // Dice a table picks by level, and none at all: nothing is rolled.
  const tiers = use("resolution:embers-table", {type: "table", key: {type: "character-level"}, rows: {1: {type: "dice", number: 2, faces: 6}, 5: d4}});
  assert.equal(rollFormulaForRequest(tiers.state.pendingRequests[0].payload.rollRequest).formula, "2d6");
  assert.equal(paidUpdates(use("resolution:embers-none", {...d4, number: 0}).state)["system.pools.0.value"], 1);
  // A die's own reroll is rolled; a table whose key cannot be read has no row, so none of its rows is rolled.
  assert.equal(rollFormulaForRequest(use("resolution:embers-again", {...d4, number: 2, reroll: 1}).state.pendingRequests[0].payload.rollRequest).formula, "2d4r1");
  const unread = use("resolution:embers-unread", {type: "add", terms: [{type: "constant", value: 1},
    {type: "table", key: {type: "context", path: "event.data.castLevel"}, rows: {1: d4, 5: {...d4, number: 2}}}]});
  assert.equal(unread.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  // Refused while full, and skipped without the pool, before anything is rolled.
  const full = use("resolution:embers-full", d4, {pools: [{id: "embers", value: 9, max: 9}], refuseWhenFull: true});
  assert.deepEqual([full.state.status, full.state.errors.at(-1).code], [RESOLUTION_STATE_STATUS.FAILED, "PAYMENT_UNAVAILABLE"]);
  assert.equal(use("resolution:embers-gone", d4, {pools: []}).state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
});

test("damageTypeFrom: \"event\" deals the first damage type its event carries, else its own damageType", () => {
  const redirect = {schemaVersion: 1, id: "action:redirect", label: "Redirect", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1},
    damage: [{id: "redirect", expression: {type: "constant", value: 4}, damageType: "force", damageTypeFrom: "event"},
      {id: "own", expression: {type: "constant", value: 1}, damageType: "psychic"}]};
  const types = sourceEvent => {
    const planned = planStagedActionResolution({id: `resolution:redirect-${sourceEvent?.tags?.length ?? 0}`, actorSystem: actorSystem(1),
      action: actionItem(redirect), source: {actorId: "actor-source"}, targets: [target("orc")], sourceEvent,
      durability: {targetSystems: {"actor:actor-orc": {resources: {health: {value: 30, max: 30}}}}}});
    assert.equal(planned.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(planned.state.errors));
    return planned.state.mutationPlans.find(entry => entry.type === "durabilityDamage").plan.metadata.damageResult.byDamageType;
  };
  assert.deepEqual(types({type: "damage.reduced", tags: ["damage:acid", "hit", "damage:cold", "damage:fire"],
    data: {damageTypes: ["cold", "fire"]}}), {cold: 4, psychic: 1},
  "the event's first dealt type, not a static Action tag; a component without the key keeps its own");
  assert.deepEqual(types({type: "action.declared", tags: ["spell", "damage:acid"]}), {force: 4, psychic: 1}, "no dealt damage type on the event");
  assert.deepEqual(types(null), {force: 4, psychic: 1}, "used with no event");
});

test("a target's save floor (Indomitable Might) rides its save request: a typed 2 at +1 counts as 18 against DC 15", () => {
  const shove = {schemaVersion: 1, id: "action:shove", label: "Shove", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "might", dc: {value: 15}}};
  const plan = planStagedActionResolution({id: "resolution:might", actorSystem: actorSystem(1), action: actionItem(shove),
    source: {actorId: "actor-source"}, targets: [target("barbarian")],
    save: {modifiersByTarget: {"token-barbarian": 1}, totalMinimumByTarget: {"token-barbarian": 18}}});
  const request = plan.state.pendingRequests[0];
  assert.equal(request.payload.rollRequest.expected.totalMinimum, 18);
  const rolled = respond(plan.state, {die: 2});
  assert.equal(rolled.state.results.saveResolution?.results?.[0]?.success ?? rolled.state.results.saveResolution?.success, true,
    JSON.stringify(rolled.state.results.saveResolution));
});

test("a target's d20 floor (Trance of Order) rides its save request: min10, and a typed 1 at +2 counts as 12 against DC 12", () => {
  const shove = {schemaVersion: 1, id: "action:shove", label: "Shove", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "might", dc: {value: 12}}};
  const saving = (id, key) => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(shove),
    source: {actorId: "actor-source"}, targets: [target("sorcerer")],
    save: {modifiersByTarget: {"token-sorcerer": 2}, naturalMinimumByTarget: {[key]: 10}}});
  const plan = saving("resolution:floored-save", "token-sorcerer");
  const floored = plan.state.pendingRequests[0];
  assert.deepEqual([floored.payload.rollRequest.definition.dice[0].modifiers, floored.payload.rollRequest.expected.naturalMinimum],
    [["min10"], 10]);
  const plain = saving("resolution:unfloored-save", "token-orc").state.pendingRequests[0];
  assert.deepEqual([plain.payload.rollRequest.definition.dice[0].modifiers, plain.payload.rollRequest.expected.naturalMinimum],
    [[], undefined], "only the creature with the floor");
  assert.equal(rollFormulaForRequest(floored.payload.rollRequest).formula, "1d20min10 + 2");
  const rolled = resumeStagedActionResolution({state: plan.state, response: {resolutionId: plan.state.id, requestId: floored.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {die: 1}}});
  assert.equal(rolled.state.rollResults[0].rollResult.total, 12, "1 counts as 10");
  assert.equal(rolled.state.rollResults[0].rollResult.natural, 1, "the die stays as rolled");
  assert.equal(rolled.state.results.saveResolution.results[0].roll.naturalMinimum, 10, "its judged roll keeps the floor");
});

test("a Portent on a floored save (Trance of Order) counts its die at the floor too: a 3 at +2 (12) set to 15 is 17, set to 4 is 12, so it is not asked", () => {
  const shove = {schemaVersion: 1, id: "action:shove", label: "Shove", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "might", dc: {value: 13}}};
  const total = (setNatural, id) => {
    const offer = {own: true, chooser: "target-controller", label: "x", options: [{value: "use:0", setNatural, label: "Portent"}]};
    let state = planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(shove),
      source: {actorId: "actor-source"}, targets: [target("sorcerer")], save: {modifiersByTarget: {"token-sorcerer": 2},
        naturalMinimumByTarget: {"token-sorcerer": 10}, inspirationByTarget: {"token-sorcerer": offer}}}).state;
    const answer = value => { state = respond(state, value).state; };
    answer({die: 3});
    const asked = state.pendingRequests.length;
    if ( asked ) answer("use:0");
    return [state.results.saveResolution.results[0].total, asked];
  };
  assert.deepEqual(total(15, "resolution:portent-high"), [17, 1], "not 12 - 3 + 15 = 24");
  assert.deepEqual(total(4, "resolution:portent-low"), [12, 0], "a 4 counts as 10: not 13, which would have made DC 13");
});

test("an attack's d20 floor (Trance of Order) rolls min10, and a typed natural 1 at +5 counts as 15: a hit on AC 14, no miss", () => {
  const strike = (attack, id) => planStagedActionResolution({id, actorSystem: actorSystem(1), action: actionItem(attackDefinition()),
    source: {actorId: "actor-source"}, attack, targeting: {required: true, candidates: [{id: "orc",
      target: target("orc", {defenses: {ac: {value: 14}}}), actor: {id: "actor-orc", name: "Orc"}, disposition: "enemy", kind: "creature"}]}});
  const floored = strike({modifierTotal: 5, naturalMinimum: 10}, "resolution:floored-attack");
  const request = floored.state.pendingRequests[0];
  assert.equal(rollFormulaForRequest(request.payload.rollRequest).formula, "1d20min10 + 5");
  assert.equal(request.payload.rollRequest.expected.naturalMinimum, 10);
  const roll = (plan, die) => respond(plan.state, {die})
    .state.results.actionResult.consequences.find(entry => entry.type === "attackResolved").attackResolution;
  const hit = roll(floored, 1);
  assert.deepEqual([hit.hits.length, hit.results[0].outcome, hit.results[0].roll.die], [1, "hit", 1]);
  assert.equal(roll(strike({modifierTotal: 5, naturalMinimum: 10}, "resolution:floored-twenty"), 20).results[0].outcome, "criticalHit",
    "a natural 20 still a Critical Hit");
  const plain = roll(strike({modifierTotal: 5}, "resolution:unfloored-attack"), 1);
  assert.deepEqual([plain.hits.length, plain.results[0].outcome], [0, "criticalMiss"], "without one, a natural 1 misses");
});

test("an Action its creature cannot pay for is refused before anything is rolled (Command's Halt, Incapacitated)", () => {
  const strike = {schemaVersion: 1, id: "action:strike", label: "Strike", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const plan = planStagedActionResolution({id: "resolution:halted", actorSystem: actorSystem(0), action: actionItem(strike),
    source: {actorId: "actor-source"}, targets: [target("orc")]});
  assert.equal(plan.state.status, RESOLUTION_STATE_STATUS.FAILED);
  assert.equal(plan.state.errors.at(-1).code, "PAYMENT_UNAVAILABLE");
  assert.deepEqual(plan.state.pendingRequests, [], "no attack roll was asked for");
});

test("an extra action given for listed Actions (Haste's) pays them by the tags a Forbid tests them by", () => {
  const hasted = actorSystem(0, {pools: [{id: "haste-extra-action", value: 1, max: 1, recovery: "turn", pays: ["action"],
    actions: {tagsAny: ["attack", "id:common:dash"]}}]});
  const strike = {schemaVersion: 1, id: "action:strike", label: "Strike", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const attack = planStagedActionResolution({id: "resolution:hasted-strike", actorSystem: hasted, action: actionItem(strike),
    source: {actorId: "actor-source"}, targets: [target("orc")]});
  assert.notEqual(attack.state.status, RESOLUTION_STATE_STATUS.FAILED, JSON.stringify(attack.state.errors));
  // The payment stage pays it from the extra action too.
  const dash = {schemaVersion: 1, id: "common:dash", label: "Dash", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "self"}};
  const dashed = planStagedActionResolution({id: "resolution:hasted-dash", actorSystem: hasted, action: actionItem(dash),
    source: {actorId: "actor-source"}});
  assert.equal(dashed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(dashed.state.errors));
  assert.deepEqual(paidUpdates(dashed.state), {"system.pools.0.value": 0});
});

test("drop to 0: Relentless Endurance keeps 1 HP for a use; a save keeps it up (or not); radiant bars Undead Fortitude; massive damage kills", () => {
  const blast = (damageType, amount) => ({schemaVersion: 1, id: `action:blast-${damageType}-${amount}`, label: "Blast", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1},
    damage: [{id: "blast", expression: {type: "constant", value: amount}, damageType}]});
  const run = (definition, zeroHp, extra={}) => planStagedActionResolution({id: `resolution:${definition.id}:${zeroHp?.mode ?? "none"}`,
    actorSystem: actorSystem(1), action: actionItem(definition), source: {actorId: "actor-source"},
    targets: [target("orc")], durability: {targetSystems: {"actor:actor-orc": {resources: {health: {value: 3, max: 30}}}},
      ...(zeroHp ? {zeroHpByTarget: {"token-orc": zeroHp}} : {}), ...extra}});
  const health = state => state.mutationPlans.find(entry => entry.type === "durabilityDamage")?.plan.to;
  const payment = {plan: {ok: true, updates: {"system.pools.0.value": 0}, payments: []}, payerRef: "Actor.orc"};
  const endurance = run(blast("slashing", 10), {name: "Relentless Endurance", mode: "set", hitPoints: 1, payment});
  assert.equal(health(endurance.state), 1);
  assert.ok(endurance.state.mutationPlans.some(entry => (entry.type === "resourcePayment") && (entry.payerRef === "Actor.orc")), "its use is paid");
  assert.equal(health(run(blast("slashing", 40), {name: "Relentless Endurance", mode: "set", hitPoints: 1, payment}).state), 0, "massive damage");
  // Only a ward against instant death answers massive damage (Death Ward), and the other rule's use stays.
  const ward = {name: "Death Ward", mode: "set", hitPoints: 1, effectUuid: "Actor.orc.ActiveEffect.ward"};
  const warded = run(blast("slashing", 40), {name: "Relentless Endurance", mode: "set", hitPoints: 1, payment},
    {deathWardsByTarget: {"token-orc": ward}}).state;
  assert.deepEqual([health(warded), warded.results.zeroHp.map(record => [record.name, record.kept, record.effectUuid]),
    warded.mutationPlans.some(entry => entry.payerRef === "Actor.orc")], [1, [["Death Ward", true, ward.effectUuid]], false]);

  const fortitude = {name: "Undead Fortitude", mode: "save", ability: "fortitude", saveBonus: 3, dcPlusDamage: 5, hitPoints: 1, notOn: ["radiant", "critical"]};
  const asked = run(blast("slashing", 10), fortitude);
  assert.equal(asked.state.pendingRequests[0].payload.rollKind, "zero-hp");
  const answer = total => respond(asked.state, {total, die: total - 3});
  assert.equal(health(answer(15).state), 1, "15 against DC 5 + 10");
  assert.equal(health(answer(14).state), 0);
  // Its d20's floor (Trance of Order) rides the request as on any save: a typed 1 at +3 counts as 13.
  const floored = run(blast("slashing", 10), {...fortitude, naturalMinimum: 10}).state.pendingRequests[0].payload.rollRequest;
  assert.deepEqual([rollFormulaForRequest(floored).formula, floored.expected.naturalMinimum], ["1d20min10 + 3", 10]);
  const radiant = run(blast("radiant", 10), fortitude);
  assert.deepEqual([radiant.state.pendingRequests.length, health(radiant.state)], [0, 0], "radiant damage bars it");
});

test("drop to 0 at commit: a creature healed after it was kept up was not kept, and its Relentless Endurance use is not spent", async () => {
  const blast = {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "blast", expression: {type: "constant", value: 10}, damageType: "force"}]};
  const run = async healedTo => {
    const orc = {id: "actor-orc", uuid: "Actor.orc", now: {resources: {health: {value: 3, max: 30}}, pools: [{id: "relentless", value: 1, max: 1}]},
      async update(updates) {
        for ( const [path, next] of Object.entries(updates) ) {
          const keys = path.replace(/^system\./, "").split(".");
          keys.slice(0, -1).reduce((node, key) => node[key], this.now)[keys.at(-1)] = next;
        }
        return true;
      }};
    const targetActors = {"actor:actor-orc": orc, "token:token-orc": orc, "Actor.orc": orc};
    const services = {targetActors, snapshotActor: actor => structuredClone(actor.now)};
    const payment = {plan: {ok: true, updates: {"system.pools.0.value": 0},
      payments: [{resourceId: "relentless", path: "system.pools.0.value", from: 1, to: 0, amount: 1}]}, payerRef: "Actor.orc"};
    const planned = planStagedActionResolution({id: `resolution:kept-${healedTo}`, actorSystem: actorSystem(1), action: actionItem(blast),
      source: {actorId: "actor-source"}, targets: [target("orc")], services,
      durability: {targetSystems: {"actor:actor-orc": {resources: {health: {value: 3, max: 30}}}},
        zeroHpByTarget: {"token-orc": {name: "Relentless Endurance", mode: "set", hitPoints: 1, payment}}}});
    assert.equal(planned.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(planned.state.errors));
    assert.equal(planned.state.results.zeroHp[0].kept, true, "planned on 3 Hit Points: kept up");
    // Healed by another Action before this one commits.
    if ( healedTo ) orc.now.resources.health.value = healedTo;
    const done = await executeStagedActionResolution({state: planned.state, actor: {id: "actor-source", system: actorSystem(1), async update() { return true; }},
      targetActors, services, authority: true});
    assert.equal(done.ok, true, JSON.stringify(done.state.errors));
    return {orc: orc.now, zeroHp: done.state.results.zeroHp, payers: done.state.mutationPlans.map(entry => entry.payerRef).filter(Boolean)};
  };
  const healed = await run(20);
  assert.deepEqual([healed.orc.resources.health.value, healed.orc.pools[0].value], [10, 1]);
  assert.deepEqual(healed.zeroHp.map(record => [record.kept, record.hitPoints]), [[false, 0]], "no longer kept: its card and ward follow");
  assert.deepEqual(healed.payers, [], "the use it no longer spent is not among what committed");
  const kept = await run(null);
  assert.deepEqual([kept.orc.resources.health.value, kept.orc.pools[0].value], [1, 0]);
  assert.deepEqual(kept.zeroHp.map(record => [record.kept, record.hitPoints]), [[true, 1]]);
  assert.deepEqual(kept.payers, ["Actor.orc"]);
});

test("Blessed Healer: healing another creature with a spell heals its caster 2 + the slot's level, once; on top when it is healed too", () => {
  const definition = count => ({schemaVersion: 1, id: "action:cure", label: "Cure", costs: {allOf: []},
    targeting: (count > 1) ? {type: "multiple", required: true, count} : {type: "single", required: true, count: 1},
    tags: ["spell"], healing: [{id: "cure", healingType: "healing", expression: {type: "constant", value: 4}}]});
  const run = (targets, allyHealth=3, casterHealth=10, caster={resources: {health: {value: casterHealth, max: 30, temp: 0}}}) =>
    planStagedActionResolution({id: `resolution:healer-${targets.length}-${allyHealth}-${casterHealth}`,
    actorSystem: actorSystem(1, caster), action: actionItem(definition(targets.length)), source: {actorId: "actor-source", tokenId: "token-source"},
    targets, durability: {targetSystems: {"actor:actor-ally": {resources: {health: {value: allyHealth, max: 30}}},
      "actor:actor-source": caster}, onHeal: {name: "Blessed Healer", hitPoints: 5, sourceRef: "Actor.source"}}});
  const ownPlans = state => state.mutationPlans.filter(entry => (entry.type === "durabilityHealing") && ((entry.targetRef === "Actor.source")
    || (entry.target?.tokenId === "token-source")));
  const ally = target("ally");
  const self = {...target("source"), tokenId: "token-source"};
  const healed = run([ally]).state;
  assert.deepEqual(ownPlans(healed).map(entry => [entry.plan.from, entry.plan.to]), [[10, 15]], "2 + level as the runtime gives it");
  assert.deepEqual(ownPlans(run([ally], 30).state), [], "an ally at full Hit Points regained none");
  assert.deepEqual(ownPlans(run([self]).state).map(entry => [entry.plan.from, entry.plan.to]), [[10, 14]], "only itself: no reward");
  assert.deepEqual(ownPlans(run([self, ally]).state).map(entry => [entry.plan.from, entry.plan.to, entry.plan.amount]), [[10, 19, 9]],
    "itself and an ally: one plan, 4 + 5 (its amount too, so a commit rebased on other healing keeps the reward)");
  assert.deepEqual(ownPlans(run([self, ally], 3, 28).state).map(entry => [entry.plan.from, entry.plan.to, entry.plan.amount]), [[28, 30, 9]],
    "clamped at its maximum, its amount still counts the whole reward, for a commit rebased on damage taken since");
});

test("Life Bond: a bonded steed regains what its summoner regained from the spell, on top of its own healing; nothing at full", () => {
  const definition = count => ({schemaVersion: 1, id: "action:cure", label: "Cure", costs: {allOf: []},
    targeting: {type: "multiple", required: true, count}, tags: ["spell"],
    healing: [{id: "cure", healingType: "healing", expression: {type: "constant", value: 4}}]});
  const steed = {...target("steed"), tokenId: "token-steed"};
  const run = (targets, riderHealth) => planStagedActionResolution({id: `resolution:bond-${targets.length}-${riderHealth}`,
    actorSystem: actorSystem(1), action: actionItem(definition(targets.length)), source: {actorId: "actor-source"}, targets,
    durability: {targetSystems: {"actor:actor-rider": {resources: {health: {value: riderHealth, max: 30}}},
      "actor:actor-steed": {resources: {health: {value: 5, max: 20}}}},
    lifeBonds: [{casterTokenId: "token-rider", sourceRef: "Actor.steed", target: steed,
      actorSystem: {resources: {health: {value: 5, max: 20}}}}]}});
  const steedPlans = state => state.mutationPlans.filter(entry => (entry.type === "durabilityHealing") && (entry.target?.tokenId === "token-steed"))
    .map(entry => [entry.plan.from, entry.plan.to]);
  assert.deepEqual(steedPlans(run([target("rider")], 10).state), [[5, 9]], "4, as its rider regained");
  assert.deepEqual(steedPlans(run([target("rider")], 28).state), [[5, 7]], "the 2 its rider regained");
  assert.deepEqual(steedPlans(run([target("rider")], 30).state), [], "a rider at full regained none");
  assert.deepEqual(steedPlans(run([target("rider"), steed], 10).state), [[5, 13]], "healed too: one plan, 4 + 4");
  assert.equal(run([target("rider"), steed], 10).state.mutationPlans.find(entry => entry.target?.tokenId === "token-steed").plan.amount, 8,
    "its amount counts the bond's 4");
  // A Blessed Healer healing only itself gains nothing for its steed's Life Bond healing.
  const healer = planStagedActionResolution({id: "resolution:bond-healer", actorSystem: actorSystem(1, {resources: {health: {value: 10, max: 30}}}),
    action: actionItem(definition(1)), source: {actorId: "actor-rider", tokenId: "token-rider"}, targets: [target("rider")],
    durability: {targetSystems: {"actor:actor-rider": {resources: {health: {value: 10, max: 30}}}},
      onHeal: {name: "Blessed Healer", hitPoints: 5, sourceRef: "Actor.rider"},
      lifeBonds: [{casterTokenId: "token-rider", sourceRef: "Actor.steed", target: steed, actorSystem: {resources: {health: {value: 5, max: 20}}}}]}});
  assert.deepEqual(healer.state.mutationPlans.filter(entry => entry.type === "durabilityHealing")
    .map(entry => [entry.target?.tokenId, entry.plan.from, entry.plan.to]), [["token-rider", 10, 14], ["token-steed", 5, 9]], "no Blessed Healer");
});

test("drop to 0: Dark One's Blessing gives its source Temporary Hit Points for a hostile creature dropped", () => {
  const definition = {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "blast", expression: {type: "constant", value: 10}, damageType: "force"}]};
  const run = hostileKeys => planStagedActionResolution({id: `resolution:blessing-${hostileKeys.length}`,
    actorSystem: actorSystem(1, {resources: {health: {value: 10, max: 10, temp: 0}}}),
    action: actionItem(definition), source: {actorId: "actor-source"}, targets: [target("orc")],
    durability: {targetSystems: {"actor:actor-orc": {resources: {health: {value: 3, max: 30}}}},
      onReduce: {name: "Dark One's Blessing", temporaryHitPoints: 7, hostileOnly: true, hostileKeys, sourceRef: "Actor.source"}}});
  const reward = state => state.mutationPlans.find(entry => (entry.type === "durabilityHealing") && (entry.targetRef === "Actor.source"));
  assert.ok(reward(run(["token-orc"]).state), "a hostile creature dropped");
  assert.equal(reward(run([]).state), undefined, "not an ally");
});

test("source damage (Overchannel's backlash): rolled after the maximized damage, ignoring Resistance and Immunity, checks the caster's Concentration", () => {
  const plan = (id, backlashDice) => planStagedActionResolution({id, actorSystem: actorSystem(1),
    action: actionItem({schemaVersion: 1, id: "action:bolt", label: "Bolt", tags: ["spell"], costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1}, metadata: {maximized: true},
      damage: [{id: "fire", expression: {type: "dice", number: 3, faces: 6}, damageType: "fire"}],
      sourceDamage: [{id: "backlash", expression: {type: "dice", number: backlashDice, faces: 12}, damageType: "necrotic",
        ignoreResistance: true, ignoreImmunity: true}]}),
    source: {actorId: "actor-caster", tokenId: "token-caster"}, targets: [target("orc")],
    durability: {targetSystems: {"token-orc": targetActorSystem(30, 30), "token-caster": targetActorSystem(40, 40)},
      adjustmentProfiles: {"token-caster": {resistances: ["necrotic"], immunities: ["necrotic"]}}},
    concentration: {states: {"token-caster": {concentrating: true, actorId: "actor-caster", sourceRef: "token:token-caster"}}, dependents: []}});
  const answer = (state, total) => answerRoll(state, {natural: total, total});
  const waiting = plan("resolution:backlash", 2);
  assert.deepEqual(waiting.state.pendingRequests.map(request => request.payload.rollKind), ["sourceDamage"],
    "its own damage is not rolled: 3d6 at their maximum");
  assert.deepEqual(waiting.state.pendingRequests[0].payload.rollRequest.definition.dice.map(die => [die.number, die.faces]), [[2, 12]]);
  const damaged = answer(waiting.state, 13);
  assert.deepEqual(damaged.state.results.damageResolution.results.map(result => [result.target.tokenId, result.total]),
    [["token-orc", 18], ["token-caster", 13]]);
  assert.equal(damaged.state.pendingRequests[0].payload.rollKind, "concentration", "the caster checks its Concentration");
  assert.equal(damaged.state.pendingRequests[0].payload.targets[0].tokenId, "token-caster");
  const done = answer(damaged.state, 15);
  assert.equal(done.ok, true, JSON.stringify(done.state.errors));
  assert.deepEqual(done.state.mutationPlans.filter(entry => entry.type === "durabilityDamage").map(entry => [entry.targetRef, entry.plan.updates]),
    [["token:token-orc", {"system.resources.health.value": 12}], ["token:token-caster", {"system.resources.health.value": 27}]],
    "13 Necrotic though the caster resists and is immune to it");
  const free = plan("resolution:free", 0);
  assert.equal(free.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "no backlash die: nothing to roll or check");
  assert.deepEqual(free.state.results.damageResolution.results.map(result => result.target.tokenId), ["token-orc"]);
});

test("source damage threatens the concentration its Action starts: a failed check keeps none of it, though the caster held none before", () => {
  const plan = id => planStagedActionResolution({id, actorSystem: actorSystem(1),
    action: actionItem({schemaVersion: 1, id: "action:wall", label: "Wall", tags: ["spell"], costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id: "fire", expression: {type: "constant", value: 5}, damageType: "fire"}],
      effects: [{id: "blind", type: "condition", conditionId: "blinded", concentration: true}],
      sourceDamage: [{id: "backlash", expression: {type: "constant", value: 30}, damageType: "necrotic"}]}),
    source: {actorId: "actor-caster", tokenId: "token-caster"}, targets: [target("orc")],
    durability: {targetSystems: {"token-orc": targetActorSystem(30, 30), "token-caster": targetActorSystem(40, 40)}}});
  const check = (id, total) => {
    const {state} = plan(id);
    const request = state.pendingRequests[0];
    assert.equal(request?.payload.rollKind, "concentration", "no concentration before, yet the caster checks the new one");
    assert.equal(request.payload.targets[0].tokenId, "token-caster");
    return answerRoll(state, {natural: total, total});
  };
  const effects = done => done.state.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.conditionId);
  const lost = check("resolution:lost", 3);
  assert.equal(lost.ok, true, JSON.stringify(lost.state.errors));
  assert.deepEqual(effects(lost), [], "its concentration effect is never created");
  assert.deepEqual(lost.state.results.concentrationResolution.checks.decisions.map(decision => [decision.dc, decision.outcome]),
    [[15, "broken"]], "DC half its 30 backlash");
  assert.equal(lost.state.results.concentrationResolution.startedLost, true, "the runtime ends its area, summons or marker");
  assert.equal(lost.state.mutationPlans.filter(entry => entry.type === "durabilityDamage").length, 2, "the damage still lands");
  const kept = check("resolution:kept", 20);
  assert.deepEqual(effects(kept), ["blinded"]);
  assert.equal(kept.state.results.concentrationResolution.startedLost, undefined);
});

/** Healing its own user (`appliesTo`): a source with Hit Points to regain. */
const ownHealingSource = {actorId: "actor-source", tokenId: "token-source"};
const userAt = value => actorSystem(1, {resources: {health: {value, max: 40, temp: 0}}});
const healingPlansOn = (state, tokenId) => state.mutationPlans.filter(entry => (entry.type === "durabilityHealing")
  && (entry.target?.tokenId === tokenId)).map(entry => [entry.plan.from, entry.plan.to]);

test("healing its own user on a failed save (Consume Life): rolled after the save, only on a failure, its dice once", () => {
  const plan = id => planStagedActionResolution({id, actorSystem: userAt(10), source: ownHealingSource, targets: [target("orc")],
    action: actionItem({schemaVersion: 1, id: "action:consume", label: "Consume Life", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 15}},
      healing: [{id: "wisp", healingType: "healing", expression: {type: "dice", number: 3, faces: 6}, appliesTo: "source",
        saveOutcomePolicy: "failure"}]}),
    durability: {targetSystems: {"token-orc": targetActorSystem(0, 30)}}});
  const failed = answerRoll(plan("resolution:consume-fail").state, {natural: 4, total: 4});
  assert.deepEqual(failed.state.pendingRequests.map(request => [request.payload.rollKind, request.payload.rollRequest.type]),
    [["ownHealing", ROLL_TYPES.HEALING]], "its own healing roll, once the save failed");
  const healed = answerRoll(failed.state, {total: 9});
  assert.equal(healed.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(healed.state.errors));
  assert.deepEqual(healingPlansOn(healed.state, "token-source"), [[10, 19]]);
  assert.deepEqual(healingPlansOn(healed.state, "token-orc"), [], "never its target");
  assert.deepEqual(healed.state.results.healingResolution.results.map(result => [result.target.tokenId, result.total]), [["token-source", 9]],
    "the card's row");
  const saved = answerRoll(plan("resolution:consume-save").state, {natural: 18, total: 18});
  assert.equal(saved.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(saved.state.errors));
  assert.equal(saved.state.rollRequests.some(request => request.metadata?.rollKind === "ownHealing"), false, "nothing rolled on a success");
  assert.deepEqual(healingPlansOn(saved.state, "token-source"), []);
});

test("an effect on its Action's own user lands with a saveOutcomePolicy only once a creature's save matches it", () => {
  const landed = (policy, natural) => answerRoll(planStagedActionResolution({id: `resolution:own-${policy}-${natural}`, actorSystem: userAt(10), source: ownHealingSource,
    targets: [target("orc")], action: actionItem({schemaVersion: 1, id: "action:feed", label: "Feed", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 15}},
      effects: [{id: "fed", type: "effect", name: "Fed", ruleElements: [], appliesTo: "source", saveOutcomePolicy: policy}]})}).state, {natural, total: natural})
    .state.mutationPlans.filter(plan => plan.type === "conditionEffect").length;
  assert.deepEqual([landed("failure", 3), landed("failure", 18), landed("success", 18), landed(null, 18)], [1, 0, 1, 1]);
});

test("healing its own user by the damage dealt (a vampire's Bite): only the types counted, Temporary Hit Points lost too, halved on request", () => {
  const plan = (id, natural, healing, temp=0) => answerRoll(planStagedActionResolution({id, actorSystem: userAt(10), source: ownHealingSource,
    targets: [target("orc")], action: actionItem({schemaVersion: 1, id: "action:bite", label: "Bite", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 15}},
      damage: [{id: "fangs", expression: {type: "constant", value: 4}, damageType: "piercing", saveOutcomePolicy: {failure: "full", success: "none"}},
        {id: "drain", expression: {type: "constant", value: 7}, damageType: "necrotic", saveOutcomePolicy: {failure: "full", success: "none"}}],
      healing: [{id: "share", healingType: "healing", appliesTo: "source", amount: {damage: ["necrotic"]}, saveOutcomePolicy: "failure", ...healing}]}),
    durability: {targetSystems: {"token-orc": {resources: {health: {value: 30, max: 30, temp}}}}}}).state, {natural, total: natural}).state;
  const full = plan("resolution:bite-full", 3, {}, 5);
  assert.equal(full.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(full.errors));
  assert.deepEqual(healingPlansOn(full, "token-source"), [[10, 17]], "the 7 Necrotic, though 5 of it were Temporary Hit Points (Q23); not the Piercing");
  assert.equal(full.rollRequests.some(request => request.metadata?.rollKind === "ownHealing"), false, "an amount is not rolled");
  const half = plan("resolution:bite-half", 3, {expression: {type: "floor", value: {type: "divide", numerator: {type: "context", path: "amount"},
    denominator: {type: "constant", value: 2}}}});
  assert.deepEqual(healingPlansOn(half, "token-source"), [[10, 13]], "half of 7, rounded down");
  assert.deepEqual(healingPlansOn(plan("resolution:bite-saved", 18, {}), "token-source"), [], "a success deals none, so heals none");
});

test("healing its own user on a hit (Vampiric Touch): nothing on a miss; beside its targets' own healing, each gets only its own", () => {
  const touch = extra => ({schemaVersion: 1, id: "action:touch", label: "Touch", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "spell", defenseKey: "ac"},
    damage: [{id: "necrotic", expression: {type: "constant", value: 8}, damageType: "necrotic"}],
    healing: [{id: "share", healingType: "healing", appliesTo: "source", amount: {damage: ["necrotic"]}}], ...extra});
  const strike = (id, natural) => answerRoll(planStagedActionResolution({id, actorSystem: userAt(10), source: ownHealingSource,
    action: actionItem(touch()), durability: {targetSystems: {"actor:actor-orc": targetActorSystem(30, 30)}},
    targeting: {required: true, candidates: [{id: "orc", target: target("orc", {defenses: {ac: {value: 12}}}), actor: {id: "actor-orc"},
      disposition: "enemy", kind: "creature"}]}}).state, {natural, total: natural}).state;
  assert.deepEqual(healingPlansOn(strike("resolution:touch-hit", 15), "token-source"), [[10, 18]]);
  assert.deepEqual(healingPlansOn(strike("resolution:touch-miss", 2), "token-source"), [], "a miss earns nothing");

  const both = planStagedActionResolution({id: "resolution:both", actorSystem: userAt(10), source: ownHealingSource, targets: [target("ally")],
    action: actionItem({schemaVersion: 1, id: "action:both", label: "Both", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      healing: [{id: "theirs", healingType: "healing", expression: {type: "constant", value: 5}},
        {id: "mine", healingType: "healing", expression: {type: "constant", value: 3}, appliesTo: "source"}]}),
    durability: {targetSystems: {"token-ally": targetActorSystem(10, 30)}}}).state;
  assert.deepEqual([healingPlansOn(both, "token-ally"), healingPlansOn(both, "token-source")], [[[10, 15]], [[10, 13]]]);
});

test("healing its own user resumes cleanly: two dice entries keep their request ids, and a failed check heals nothing", () => {
  const twice = planStagedActionResolution({id: "resolution:twice", actorSystem: userAt(10), source: ownHealingSource, targets: [target("ally")],
    action: actionItem({schemaVersion: 1, id: "action:twice", label: "Twice", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      healing: [{id: "mine", healingType: "healing", expression: {type: "dice", number: 1, faces: 6}, appliesTo: "source"},
        {id: "more", healingType: "temporary", expression: {type: "dice", number: 1, faces: 4}, appliesTo: "source"}]}),
    durability: {targetSystems: {"token-ally": targetActorSystem(10, 30)}}}).state;
  const second = answerRoll(twice, {total: 4}).state;
  assert.equal(second.pendingRequests[0]?.id.endsWith("own-healing-roll:1"), true, "the second entry's own request");
  const done = answerRoll(second, {total: 3}).state;
  assert.equal(done.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(done.errors));
  assert.deepEqual(done.results.healingResolution.results.map(result => result.total), [4, 3]);

  const checked = total => answerRoll(planStagedActionResolution({id: `resolution:check-${total}`, actorSystem: userAt(10), source: ownHealingSource,
    targets: [target("ally")], check: {modifier: 0}, durability: {targetSystems: {"token-ally": targetActorSystem(5, 30)}},
    action: actionItem({schemaVersion: 1, id: "action:tend", label: "Tend", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      check: {ability: "wits", skill: "medicine", dc: {value: 10}},
      healing: [{id: "mine", healingType: "healing", expression: {type: "constant", value: 3}, appliesTo: "source"}]})}).state,
  {natural: total, total}).state;
  assert.deepEqual(healingPlansOn(checked(12), "token-source"), [[10, 13]], "a passed check heals its user");
  assert.deepEqual(healingPlansOn(checked(9), "token-source"), [], "a failed check (checkOutcomePolicy success) does not");
});

test("healing paid with Hit Point Dice (metadata.hitDie) reads context.hitDie: unrolled under maximum, floored at its minimum, doubled once", () => {
  let n = 0;
  const vigor = ({hitDie={count: 3}, context=null, dice=[[1, 10], [2, 8]], flat=3, appliesTo=null, extra=[], damage=null}={}) => planStagedActionResolution({
    id: `resolution:vigor-${n++}`, actorSystem: userAt(10), source: ownHealingSource, targets: [target("ally")], ...(context ? {context} : {}),
    action: actionItem({schemaVersion: 1, id: "action:vigor", label: "Vigor", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      ...(damage ? {damage} : {}),
      healing: [{id: "dice", healingType: "healing", ...(appliesTo ? {appliesTo} : {}), metadata: {hitDie},
        expression: {type: "add", terms: [...dice.map(([number, faces]) => ({type: "dice", number, faces})), {type: "constant", value: flat}]}},
      ...extra]}),
    durability: {targetSystems: {"token-ally": targetActorSystem(1, 60)}}}).state;
  const rollKinds = state => state.pendingRequests.map(request => [request.payload.rollKind, request.payload.rollRequest.metadata.componentId]);

  const plain = vigor();
  assert.deepEqual(rollKinds(plain), [["healing", "dice"]], "no outcomes: rolled as any healing");
  assert.deepEqual(healingPlansOn(answerRoll(plain, {total: 10}).state, "token-ally"), [[1, 11]]);

  const maximum = vigor({context: {hitDie: {maximum: true, factor: 1}}});
  assert.equal(maximum.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "maximum: nothing to roll");
  assert.deepEqual(healingPlansOn(maximum, "token-ally"), [[1, 30]], "10 + 16 + its flat 3");
  const other = vigor({context: {hitDie: {maximum: true, factor: 1}},
    extra: [{id: "boost", healingType: "temporary", expression: {type: "dice", number: 1, faces: 4}}]});
  assert.deepEqual(rollKinds(other), [["healing", "boost"]], "a healing not paid with Hit Point Dice still rolls");
  const doubled = vigor({context: {hitDie: {maximum: true, factor: 2}}});
  assert.deepEqual(healingPlansOn(doubled, "token-ally"), [[1, 59]], "29 doubled, the flat part too (Q154 (b))");

  // Lifedrinker's: 1d8 at Fortitude -3, at least 1 (its own minimum), rolled a 1.
  const floored = (hitDie, factor=1) => healingPlansOn(answerRoll(vigor({hitDie, dice: [[1, 8]], flat: -3,
    ...(factor !== 1 ? {context: {hitDie: {maximum: false, factor}}} : {})}), {total: -2}).state, "token-ally");
  assert.deepEqual(floored({count: 1, minimum: 1}), [[1, 2]], "floored at 1");
  assert.deepEqual(floored({count: 1, minimum: 1}, 2), [[1, 3]], "floored at 1, then doubled");
  assert.deepEqual(floored({count: 1}), [[1, 1]], "no minimum: 0 healed, never less");

  // A resumed state keeps the doubled amount: the second roll's wait does not double the first again.
  const twice = vigor({hitDie: {count: 1}, dice: [[1, 8]], flat: 0, context: {hitDie: {maximum: false, factor: 2}},
    extra: [{id: "boost", healingType: "healing", expression: {type: "dice", number: 1, faces: 4}}]});
  const waiting = answerRoll(twice, {total: 5}).state;
  assert.deepEqual(rollKinds(waiting), [["healing", "boost"]]);
  const done = answerRoll(waiting, {total: 3}).state;
  assert.equal(done.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(done.errors));
  assert.deepEqual(done.input.healing.components.map(component => [component.id, component.amount]), [["dice", 10], ["boost", 3]]);

  // Each die rolled twice, the higher kept, and none below a 3: a typed total is held to what those dice can come to.
  const rolledAs = hitDie => vigor({context: {hitDie: {maximum: false, factor: 1, ...hitDie}}}).pendingRequests[0].validation.formula;
  assert.equal(rolledAs({twice: true, minimumDie: 3}), "2d10min3kh + 2d8min3kh + 2d8min3kh + 3");
  assert.equal(rolledAs({minimumDie: 9}), "1d10min9 + 2d8min8 + 3", "never above the die's own faces");
  const kept = vigor({context: {hitDie: {maximum: false, factor: 1, twice: true, minimumDie: 3}}});
  assert.deepEqual(healingPlansOn(answerRoll(kept, {total: 29}).state, "token-ally"), [[1, 30]], "10 + 8 + 8 and 3");
  assert.deepEqual(rollBounds(kept.pendingRequests[0].payload.rollRequest), {formula: "2d10min3kh + 2d8min3kh + 2d8min3kh + 3", min: 12, max: 29});
  assert.deepEqual(healingPlansOn(vigor({context: {hitDie: {maximum: true, factor: 1, twice: true}}}), "token-ally"), [[1, 30]], "at its highest, one die each");

  const own = vigor({appliesTo: "source", context: {hitDie: {maximum: true, factor: 2}}});
  assert.equal(own.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "its own healing is unrolled too");
  assert.deepEqual(healingPlansOn(own, "token-source"), [[10, 40]], "58, up to its maximum");

  const paid = vigor({context: {hitDie: {maximum: true, factor: 2}}, damage: [{id: "drain", damageType: "necrotic",
    metadata: {hitDie: {count: 1}}, expression: {type: "dice", number: 1, faces: 8}}]});
  assert.deepEqual(rollKinds(paid), [["damage", "drain"]], "damage paid with Hit Point Dice is rolled");
  const dealt = answerRoll(paid, {total: 4}).state;
  assert.deepEqual(dealt.results.damageResolution.results.map(result => result.total), [4], "and never doubled");
});

test("healing one creature its user picks: within range of the creature it hit (never that one), asked before any roll; or one its area covered", () => {
  const asked = [];
  const candidate = (id, health) => ({target: {id, actorId: `actor-${id}`, tokenId: `token-${id}`, name: id}, keys: [`token-${id}`],
    actorSystem: {resources: {health}}});
  const services = (others, self=true) => ({redirectCandidates: spec => { asked.push(spec);
    return spec.tokenIds ? (self ? [candidate("source", {value: 10, max: 40, temp: 0})] : []) : others; }});
  const mace = {schemaVersion: 1, id: "action:mace", label: "Mace", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "radiant", expression: {type: "constant", value: 6}, damageType: "radiant"}],
    healing: [{id: "boon", healingType: "temporary", expression: {type: "dice", number: 1, faces: 10},
      appliesTo: {from: "target", range: 10, includeSelf: true}}]};
  const swing = (id, natural, others) => {
    const run = planStagedActionResolution({id, actorSystem: userAt(10), source: ownHealingSource, action: actionItem(mace),
      services: services(others), durability: {targetSystems: {"actor:actor-orc": targetActorSystem(30, 30)}},
      targeting: {required: true, candidates: [{id: "orc", target: target("orc", {defenses: {ac: {value: 12}}}), actor: {id: "actor-orc"},
        disposition: "enemy", kind: "creature"}]}});
    return answerRoll(run.state, {natural, total: natural}, {services: services(others)});
  };
  asked.length = 0;
  assert.equal(swing("resolution:mace-miss", 2, [candidate("ally", {value: 5, max: 20, temp: 2})]).state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.deepEqual(asked, [], "a miss: nobody is looked for");
  const hit = swing("resolution:mace-hit", 15, [candidate("ally", {value: 5, max: 20, temp: 2})]);
  const [choice] = hit.state.pendingRequests;
  assert.deepEqual([choice.type, choice.chooser, choice.payload.id, choice.payload.options.map(option => option.value)],
    [RESOLUTION_REQUEST_TYPES.CHOICE, "source-controller", "healing-choice", ["token-source", "token-ally"]], "itself first, before any roll");
  assert.deepEqual(asked.find(spec => spec.around), {around: "token-orc", viewer: "token-source", range: 10, notHostile: false, exclude: ["token-source"]},
    "within 10 ft of the creature hit, which is never offered");
  const rolled = answerRoll(hit.state, {choices: {"healing-choice": "token-ally"}}, {services: services([candidate("ally", {value: 5, max: 20, temp: 2})])});
  assert.equal(rolled.state.pendingRequests[0].payload.rollKind, "ownHealing", "then its 1d10");
  const done = answerRoll(rolled.state, {total: 6}, {services: services([candidate("ally", {value: 5, max: 20, temp: 2})])});
  assert.equal(done.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(done.state.errors));
  assert.deepEqual(done.state.mutationPlans.filter(entry => entry.type === "durabilityHealing")
    .map(entry => [entry.target.tokenId, entry.plan.updates]), [["token-ally", {"system.resources.health.temp": 6}]], "6 Temporary over its 2");
  const alone = swing("resolution:mace-alone", 15, []);
  assert.equal(alone.state.pendingRequests[0].payload.rollKind, "ownHealing", "its only candidate, itself, taken unasked");

  // Its targets' own dice rolled before the pick are kept while it waits, so resuming does not roll them again.
  const blessing = {schemaVersion: 1, id: "action:blessing", label: "Blessing", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    healing: [{id: "theirs", healingType: "healing", expression: {type: "dice", number: 1, faces: 4}},
      {id: "boon", healingType: "healing", expression: {type: "constant", value: 3}, appliesTo: {from: "target", range: 10, includeSelf: true}}]};
  const others = services([candidate("ally", {value: 5, max: 20, temp: 0})]);
  let blessed = planStagedActionResolution({id: "resolution:blessing", actorSystem: userAt(10), source: ownHealingSource, targets: [target("friend")],
    action: actionItem(blessing), services: others, durability: {targetSystems: {"token-friend": targetActorSystem(5, 30)}}}).state;
  blessed = answerRoll(blessed, {total: 2}, {services: others}).state;
  assert.equal(blessed.pendingRequests[0]?.payload.id, "healing-choice");
  blessed = answerRoll(blessed, {choices: {"healing-choice": "token-ally"}}, {services: others}).state;
  assert.equal(blessed.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(blessed.errors));
  assert.deepEqual([healingPlansOn(blessed, "token-friend"), healingPlansOn(blessed, "token-ally")], [[[5, 7]], [[5, 8]]]);

  // An area: one creature it covered, its user's pick among them (the only filter keeps those).
  asked.length = 0;
  const area = services([candidate("ally", {value: 4, max: 20, temp: 0}), candidate("orc", {value: 30, max: 30})], false);
  const aid = planStagedActionResolution({id: "resolution:aid", actorSystem: userAt(10), source: ownHealingSource,
    targets: [target("orc"), target("ally")], services: area,
    action: actionItem({schemaVersion: 1, id: "action:aid", label: "Aid", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: 2},
      save: {ability: "fortitude", dc: {value: 15}},
      damage: [{id: "thorns", expression: {type: "constant", value: 6}, damageType: "necrotic", saveOutcomePolicy: {failure: "full", success: "half"}}],
      healing: [{id: "flowers", healingType: "healing", expression: {type: "constant", value: 5}, appliesTo: {from: "area"}}]}),
    durability: {targetSystems: {"token-orc": targetActorSystem(30, 30), "token-ally": targetActorSystem(4, 20)}}});
  let state = aid.state;
  while ( state.pendingRequests[0]?.type === RESOLUTION_REQUEST_TYPES.ROLL ) state = answerRoll(state, {natural: 3, total: 3}, {services: area}).state;
  const spec = asked.find(entry => entry.around);
  assert.deepEqual([spec.around, spec.range, spec.exclude], ["token-source", Infinity, []], "around its user, hidden and dead left out there");
  assert.deepEqual(state.pendingRequests[0].payload.options.map(option => option.value), ["token-ally", "token-orc"], "any creature it covered");
  const picked = answerRoll(state, {choices: {"healing-choice": "token-ally"}}, {services: area}).state;
  assert.equal(picked.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(picked.errors));
  assert.deepEqual(picked.mutationPlans.filter(entry => entry.target?.tokenId === "token-ally" && entry.type.startsWith("durability"))
    .map(entry => [entry.type, entry.plan.from, entry.plan.to]), [["durabilityDamage", 4, 0], ["durabilityHealing", 4, 9]],
  "its own plan after the damage's, each from the same snapshot: the commit rebases the healing on what the damage left");
});

test("divided healing: its rolled total is split as its user chooses among the creatures it heals, after the roll", async () => {
  const plan = (id, targets, healingType="healing", extra={}) => planStagedActionResolution({id, actorSystem: userAt(10),
    source: {...ownHealingSource, disposition: "friendly"},
    targets: targets.map(name => target(name, {name, disposition: (name === "orc") ? "enemy" : "friendly", ...extra.targets?.[name]})),
    ...(extra.healing ? {healing: extra.healing} : {}),
    action: actionItem({schemaVersion: 1, id: "action:share", label: "Share", costs: {allOf: []},
      targeting: {type: "multiple", required: true, count: 3, refinementPolicy: {minSelections: 1}},
      healing: [{id: "pool", healingType, expression: {type: "dice", number: 2, faces: 8}, divided: true}]}),
    durability: {targetSystems: Object.fromEntries(targets.map(name => [`token-${name}`, {...targetActorSystem(2, 30),
      resources: {health: {value: 2, max: 30, temp: 0}}}]))}}).state;
  const rolled = answerRoll(plan("resolution:share", ["ally", "friend", "orc"]), {total: 10}).state;
  const [ask] = rolled.pendingRequests;
  assert.deepEqual([ask.type, ask.chooser, ask.payload.id, ask.payload.type, ask.payload.max, ask.payload.options.map(option => option.value),
    ask.payload.defaultValue], [RESOLUTION_REQUEST_TYPES.CHOICE, "source-controller", "healing-shares:pool", "shares", 10,
    ["token-ally", "token-friend", "token-orc"], {"token-ally": 5, "token-friend": 5, "token-orc": 0}],
  "asked once rolled, an even split among its allies offered, none to the foe");
  // Its chooser's prompt: a number for each creature, read back as the shares.
  let rendered = "";
  const {createFoundryV14PromptAdapter} = await import("../module/adapters/foundry-v14-prompt-adapter.mjs");
  const prompt = createFoundryV14PromptAdapter({DialogV2: {input: async ({content}) => {
    rendered = content;
    return {"share:token-ally": "7", "share:token-friend": "3", "share:token-orc": "0"};
  }}});
  const answer = await prompt.request({...ask, payload: projectPendingRequestPayloadForChooser(ask.type, ask.payload)}, {isGM: true});
  assert.equal((rendered.match(/type="number"/g) ?? []).length, 3);
  assert.ok(rendered.includes("value=\"5\""), "the even split filled in");
  assert.deepEqual(answer.value, {choices: {"healing-shares:pool": {"token-ally": 7, "token-friend": 3, "token-orc": 0}}});
  const done = answerRoll(rolled, answer.value).state;
  assert.equal(done.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(done.errors));
  assert.deepEqual(["token-ally", "token-friend", "token-orc"].map(id => healingPlansOn(done, id)), [[[2, 9]], [[2, 5]], []],
    "each its share; one given none is not healed");
  assert.equal(done.input.healing.components[0].amount, 10, "the undivided total is kept, so a resume divides it again");

  const less = answerRoll(rolled, {choices: {"healing-shares:pool": {"token-ally": 4}}}).state;
  assert.deepEqual(["token-ally", "token-friend"].map(id => healingPlansOn(less, id)), [[[2, 6]], []], "up to the total, not all of it");
  const none = answerRoll(rolled, {choices: {"healing-shares:pool": {}}}).state;
  assert.equal(none.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(none.errors));
  assert.deepEqual(none.mutationPlans.filter(entry => entry.type === "durabilityHealing"), [], "nothing given, nobody healed");
  for ( const bad of [{"token-ally": 11}, {"token-ally": 6, "token-orc": 5}, {"token-ally": -1}, {"token-ally": 2.5}, {"token-elf": 1}] ) {
    assert.equal(answerRoll(rolled, {choices: {"healing-shares:pool": bad}}).state.status, RESOLUTION_STATE_STATUS.FAILED, JSON.stringify(bad));
  }

  const alone = answerRoll(plan("resolution:share-alone", ["ally"]), {total: 10}).state;
  assert.equal(alone.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "one creature takes it all, unasked");
  assert.deepEqual(healingPlansOn(alone, "token-ally"), [[2, 12]]);
  const temporary = answerRoll(answerRoll(plan("resolution:share-temp", ["ally", "friend"], "temporary"), {total: 9}).state,
    {choices: {"healing-shares:pool": {"token-ally": 5, "token-friend": 4}}}).state;
  assert.deepEqual(temporary.mutationPlans.filter(entry => entry.type === "durabilityHealing").map(entry => [entry.target.tokenId,
    entry.plan.updates]), [["token-ally", {"system.resources.health.temp": 5}], ["token-friend", {"system.resources.health.temp": 4}]],
  "Temporary Hit Points divide the same way");

  // A creature with no public name (GM-hidden) in it: the GM divides, so a player's prompt never lists it.
  const hidden = answerRoll(plan("resolution:share-hidden", ["ally", "orc"], "healing", {targets: {orc: {name: null}}}), {total: 10}).state;
  assert.equal(hidden.pendingRequests[0].chooser, "gm");
  // A healing bonus (Disciple of Life's +3, in its roll's 13) goes to each creature given a share, not into the pool.
  const bonused = answerRoll(plan("resolution:share-bonus", ["ally", "friend", "orc"], "healing", {healing: {modifierTotal: 3}}),
    {total: 13}).state;
  assert.deepEqual([bonused.pendingRequests[0].payload.max, bonused.pendingRequests[0].payload.labelData],
    [10, {total: 10}], "the pool is its roll alone, the bonus kept out");
  const each = answerRoll(bonused, {choices: {"healing-shares:pool": {"token-ally": 6, "token-friend": 4}}}).state;
  assert.deepEqual(["token-ally", "token-friend", "token-orc"].map(id => healingPlansOn(each, id)), [[[2, 11]], [[2, 9]], []],
    "6 and 4, each with its +3; none for one given none");
  const bonusedAlone = answerRoll(plan("resolution:share-bonus-alone", ["ally"], "healing", {healing: {modifierTotal: 3}}), {total: 13}).state;
  assert.deepEqual(healingPlansOn(bonusedAlone, "token-ally"), [[2, 15]], "one creature alone: its roll and its bonus");
});

test("a part one creature gets (metadata.oneTarget: a held die on a spell) goes to its user's pick among its targets, once rolled", () => {
  const held = {id: "held-die:inspired", expression: {type: "constant", value: 3}, metadata: {oneTarget: true, sourceName: "Inspired"}};
  const plan = (id, names, kind="damage", extra={}) => planStagedActionResolution({id, actorSystem: userAt(10), source: ownHealingSource,
    targets: names.map(name => target(name, {name, ...extra[name]})),
    action: actionItem({schemaVersion: 1, id: `action:${kind}`, label: "Burst", tags: ["spell"], costs: {allOf: []},
      targeting: {type: "multiple", required: true, count: 2, refinementPolicy: {minSelections: 1}},
      ...((kind === "damage") ? {damage: [{id: "fire", expression: {type: "constant", value: 6}, damageType: "fire"},
        {...held, damageType: "fire", provenance: "additional"}]}
        : {healing: [{id: "mend", healingType: "healing", expression: {type: "constant", value: 5}}, held]})}),
    durability: {targetSystems: Object.fromEntries(names.map(name => [`token-${name}`, targetActorSystem(10, 30)]))}}).state;
  const damageOn = (state, tokenId) => state.mutationPlans.filter(entry => (entry.type === "durabilityDamage")
    && (entry.target?.tokenId === tokenId)).map(entry => [entry.plan.from, entry.plan.to]);

  const asked = plan("resolution:held-damage", ["imp", "orc"]);
  const [ask] = asked.pendingRequests;
  assert.deepEqual([ask.type, ask.chooser, ask.payload.id, ask.payload.type, ask.payload.label, ask.payload.labelData,
    ask.payload.options.map(option => option.value)], [RESOLUTION_REQUEST_TYPES.CHOICE, "source-controller", "one-target:held-die:inspired",
    "select-one", "WILDPATH.PROMPT.OneTarget", {name: "Inspired", amount: 3}, ["token-imp", "token-orc"]]);
  const picked = answerRoll(asked, {choices: {"one-target:held-die:inspired": "token-orc"}}).state;
  assert.equal(picked.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(picked.errors));
  assert.deepEqual([damageOn(picked, "token-imp"), damageOn(picked, "token-orc")], [[[10, 4]], [[10, 1]]], "6 each, the 3 for the orc alone");
  assert.equal(answerRoll(asked, {choices: {"one-target:held-die:inspired": "token-elf"}}).state.status, RESOLUTION_STATE_STATUS.FAILED,
    "a creature it does not target");
  const alone = plan("resolution:held-alone", ["orc"]);
  assert.equal(alone.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "one creature takes it unasked");
  assert.deepEqual(damageOn(alone, "token-orc"), [[10, 1]]);
  assert.equal(plan("resolution:held-hidden", ["imp", "orc"], "damage", {orc: {name: null}}).pendingRequests[0].chooser, "gm",
    "a creature with no public name: the GM picks");

  const mend = plan("resolution:held-healing", ["imp", "orc"], "healing");
  assert.equal(mend.pendingRequests[0].payload.id, "one-target:held-die:inspired");
  const mended = answerRoll(mend, {choices: {"one-target:held-die:inspired": "token-imp"}}).state;
  assert.deepEqual([healingPlansOn(mended, "token-imp"), healingPlansOn(mended, "token-orc")], [[[10, 18]], [[10, 15]]],
    "5 each, the 3 for the imp alone");
});

test("a part one creature gets goes only to a creature its other parts reach, as that creature's own first part's type", () => {
  // Each creature's own part (a drawn ray's, Prismatic Spray: fire on the imp, cold on the orc, none on the elf's Indigo).
  const held = {id: "held-die:inspired", expression: {type: "constant", value: 3}, damageType: "fire", provenance: "additional",
    metadata: {oneTarget: true, sourceName: "Inspired"}};
  const ray = (id, type, name) => ({id, expression: {type: "constant", value: 6}, damageType: type, metadata: {targetRefs: [`token:token-${name}`]}});
  const plan = (id, names, parts) => planStagedActionResolution({id, actorSystem: userAt(10), source: ownHealingSource,
    targets: names.map(name => target(name, {name})),
    action: actionItem({schemaVersion: 1, id: "action:rays", label: "Rays", tags: ["spell"], costs: {allOf: []},
      targeting: {type: "multiple", required: true, count: 3, refinementPolicy: {minSelections: 1}}, damage: [...parts, held]}),
    durability: {targetSystems: Object.fromEntries(names.map(name => [`token-${name}`, targetActorSystem(10, 30)]))}}).state;
  const heldOn = state => (state.results?.damageResolution?.results ?? []).flatMap(result => (result.components ?? [])
    .filter(component => component.id === "held-die:inspired").map(component => [result.target?.tokenId, component.damageType]));

  const asked = plan("resolution:held-rays", ["imp", "orc", "elf"], [ray("fire", "fire", "imp"), ray("cold", "cold", "orc")]);
  assert.deepEqual(asked.pendingRequests[0].payload.options.map(option => option.value), ["token-imp", "token-orc"], "not the elf");
  const picked = answerRoll(asked, {choices: {"one-target:held-die:inspired": "token-orc"}}).state;
  assert.equal(picked.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(picked.errors));
  assert.deepEqual(heldOn(picked), [["token-orc", "cold"]], "the orc's ray is cold");
  const one = plan("resolution:held-one-ray", ["imp", "elf"], [ray("fire", "fire", "imp")]);
  assert.equal(one.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "the one creature reached takes it unasked");
  assert.deepEqual(heldOn(one), [["token-imp", "fire"]]);
});

test("a part one creature gets keeps its critical dice for the creature picked, asked once, left out when it was no critical", () => {
  const definition = {schemaVersion: 1, id: "action:sweep", label: "Sweep", tags: ["spell"], costs: {allOf: []},
    targeting: {type: "multiple", required: true, count: 2}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"},
      {id: "held-die:inspired", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "additional",
        metadata: {oneTarget: true, sourceName: "Inspired"}}]};
  const run = pick => {
    let state = planStagedActionResolution({id: `resolution:sweep-held-${pick}`, actorSystem: actorSystem(1), action: actionItem(definition),
      source: {actorId: "actor-source"}, attack: {outcomesByTarget: {"token-b": "critical-on-hit"}},
      targeting: {required: true, candidates: ["a", "b"].map(id => ({id, target: target(id, {name: id, defenses: {ac: {value: 10}}}),
        actor: {id: `actor-${id}`}, disposition: "enemy", kind: "creature"}))}}).state;
    const asked = [];
    for ( let step = 0; (step < 10) && state.pendingRequests[0]; step++ ) {
      const request = state.pendingRequests[0];
      const choice = request.type === RESOLUTION_REQUEST_TYPES.CHOICE;
      if ( choice ) asked.push(request.payload.id);
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: choice ? {choices: {[request.payload.id]: `token-${pick}`}} : {total: step ? 4 : 17, die: 12}}}).state;
    }
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    return {asked, parts: Object.fromEntries(state.results.damageResolution.results.map(entry => [entry.target.id,
      entry.components.map(component => component.id).sort()]))};
  };
  assert.deepEqual(run("b"), {asked: ["one-target:held-die:inspired"], parts: {a: ["blade"],
    b: ["blade", "blade:critical", "held-die:inspired", "held-die:inspired:critical"]}}, "B, critically hit: its die doubled");
  assert.deepEqual(run("a"), {asked: ["one-target:held-die:inspired"], parts: {a: ["blade", "held-die:inspired"],
    b: ["blade", "blade:critical"]}}, "A, no critical: the die alone, its critical copy nowhere");
});

test("the dead regain no Hit Points, save from what raises them (Healing Word, Revivify)", () => {
  const plan = (ids, effects=[]) => planStagedActionResolution({id: "resolution:dead", actorSystem: userAt(10),
    source: {...ownHealingSource, disposition: "friendly"}, targets: ids.map(name => target(name, {name, disposition: "friendly"})),
    action: actionItem({schemaVersion: 1, id: "action:cure", label: "Cure", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: ids.length},
      healing: [{id: "cure", healingType: "healing", expression: {type: "constant", value: 5}}], effects}),
    durability: {targetSystems: Object.fromEntries(ids.map(name => [`token-${name}`, {...targetActorSystem(0, 30),
      resources: {health: {value: 0, max: 30, temp: 0}}}]))},
    targetActors: Object.fromEntries(ids.map(name => [`token-${name}`, {statuses: new Set((name === "corpse") ? ["dead"] : [])}]))}).state;
  const both = plan(["ally", "corpse"]);
  assert.deepEqual(["token-ally", "token-corpse"].map(id => healingPlansOn(both, id)), [[[0, 5]], []]);
  assert.equal(plan(["corpse"]).errors[0].reason, "NO_HEALABLE_TARGETS", "at a corpse alone it is refused, nothing spent");
  const raised = plan(["corpse"], [{id: "alive", type: "condition", conditionId: "dead", levels: -1}]);
  assert.deepEqual(healingPlansOn(raised, "token-corpse"), [[0, 5]]);
});

test("one roll, two creatures: one that regains the most any healing gives (Beacon of Hope) takes its maximum, the other the roll", () => {
  const plan = (id, {healing={maximumByTarget: {"token-ally": true}}, component={}}={}) => planStagedActionResolution({id, actorSystem: userAt(10),
    source: {...ownHealingSource, disposition: "friendly"}, targets: ["ally", "friend"].map(name => target(name, {name, disposition: "friendly"})),
    ...(healing ? {healing} : {}),
    action: actionItem({schemaVersion: 1, id: "action:cure", label: "Cure", costs: {allOf: []}, tags: ["spell"],
      targeting: {type: "multiple", required: true, count: 2},
      healing: [{id: "cure", healingType: "healing", expression: {type: "add", terms: [{type: "dice", number: 2, faces: 8},
        {type: "constant", value: 3}]}, ...component}]}),
    durability: {targetSystems: Object.fromEntries(["ally", "friend"].map(name => [`token-${name}`, {...targetActorSystem(2, 30),
      resources: {health: {value: 2, max: 30, temp: 0}}}]))}}).state;
  const done = answerRoll(plan("resolution:beacon"), {total: 8}).state;
  assert.equal(done.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(done.errors));
  assert.deepEqual(["token-ally", "token-friend"].map(id => healingPlansOn(done, id)), [[[2, 21]], [[2, 10]]],
    "2d8 + 3 at its highest, 19, for the hopeful creature; the rolled 8 for the other");
  // Its healing bonus (Disciple of Life's +2) is in both.
  const bonused = answerRoll(plan("resolution:beacon-bonus", {healing: {modifierTotal: 2, maximumByTarget: {"token-ally": true}}}), {total: 10}).state;
  assert.deepEqual(["token-ally", "token-friend"].map(id => healingPlansOn(bonused, id)), [[[2, 23]], [[2, 12]]]);
  // Nobody's rules maximize it: no maximum is kept, each takes the roll.
  const plain = answerRoll(plan("resolution:beacon-none", {healing: null}), {total: 8}).state;
  assert.deepEqual(["token-ally", "token-friend"].map(id => healingPlansOn(plain, id)), [[[2, 10]], [[2, 10]]]);
  assert.equal(plain.input.healing.components[0].metadata.maximum, undefined);
  // A share of a divided total is its user's pick, not a roll for it: never maximized.
  const shares = answerRoll(plan("resolution:beacon-divided", {component: {divided: true}}), {total: 10}).state;
  const divided = answerRoll(shares, {choices: {"healing-shares:cure": {"token-ally": 7, "token-friend": 3}}}).state;
  assert.deepEqual(["token-ally", "token-friend"].map(id => healingPlansOn(divided, id)), [[[2, 9]], [[2, 5]]]);
  // Temporary Hit Points are not healing: the hopeful creature keeps the roll.
  const temporary = answerRoll(plan("resolution:beacon-temporary", {component: {healingType: "temporary"}}), {total: 8}).state;
  assert.equal(temporary.input.healing.components[0].metadata.maximum, undefined);
  // The healer's own dice at their highest (Supreme Healing's `maximumDice`): no roll is asked, its bonuses and their dice counted.
  const supreme = (id, more, component) => plan(id, {healing: {maximumDice: true, ...more}, component});
  const unrolled = supreme("resolution:supreme", {modifierTotal: 2, dice: [{number: 1, faces: 4, sign: 1}]});
  assert.equal(unrolled.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(unrolled.errors));
  assert.deepEqual(["token-ally", "token-friend"].map(id => healingPlansOn(unrolled, id)), [[[2, 27]], [[2, 27]]], "16 + 3, 2 more and a d4's 4");
  assert.equal(supreme("resolution:supreme-temporary", {}, {healingType: "temporary"}).pendingRequests.length, 1, "Temporary Hit Points are rolled");
});

test("divided healing's cap clips each creature's share, and an effect whenHealed lands only on a creature given some", () => {
  // Preserve Life's: half its Hit Point maximum, rounded down, less its Hit Points.
  const halfLeft = {type: "subtract", terms: [{type: "divide", numerator: {type: "resource-max", resource: "health"},
    denominator: {type: "constant", value: 2}, round: "floor"}, {type: "resource-current", resource: "health"}]};
  const systems = {"token-ally": targetActorSystem(4, 30), "token-friend": targetActorSystem(14, 31), "token-elf": targetActorSystem(2, 30),
    "token-high": targetActorSystem(20, 30)};
  const plan = (id, names) => planStagedActionResolution({id, actorSystem: userAt(10), source: {...ownHealingSource, disposition: "friendly"},
    targets: names.map(name => target(name, {name, disposition: "friendly"})),
    action: actionItem({schemaVersion: 1, id: "action:preserve", label: "Preserve", costs: {allOf: []},
      targeting: {type: "multiple", required: true, count: 3, refinementPolicy: {minSelections: 1}},
      healing: [{id: "pool", healingType: "healing", expression: {type: "constant", value: 30}, divided: true, cap: halfLeft}],
      effects: [{id: "mark", type: "condition", conditionId: "blinded", whenHealed: true}]}),
    durability: {targetSystems: systems}}).state;
  const marked = state => state.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.target?.target?.tokenId);
  const asked = plan("resolution:preserve", ["ally", "friend", "elf"]);
  assert.equal(asked.pendingRequests[0].payload.max, 30, "the whole pool is offered; the cap clips what each takes");
  const done = answerRoll(asked, {choices: {"healing-shares:pool": {"token-ally": 20, "token-friend": 5, "token-elf": 0}}}).state;
  assert.equal(done.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(done.errors));
  assert.deepEqual(["token-ally", "token-friend", "token-elf"].map(id => healingPlansOn(done, id)), [[[4, 15]], [[14, 15]], []],
    "20 clipped to 11 (to 15 of 30), 5 to 1 (to 15 of 31), none for the elf");
  assert.deepEqual(marked(done), ["token-ally", "token-friend"], "the elf, given no share, is not healed and gets no whenHealed effect");
  const alone = plan("resolution:preserve-alone", ["friend"]);
  assert.equal(alone.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, "one creature takes it all unasked, clipped");
  assert.deepEqual(healingPlansOn(alone, "token-friend"), [[14, 15]]);
  const above = answerRoll(plan("resolution:preserve-above", ["ally", "high"]), {choices: {"healing-shares:pool": {"token-ally": 0, "token-high": 9}}}).state;
  assert.deepEqual([healingPlansOn(above, "token-high"), marked(above)], [[], []], "above half already: clipped to none, so not healed");
  // A cap it can't read on a creature (no Hit Points known) fails rather than heal past it.
  const unknown = answerRoll(plan("resolution:preserve-unknown", ["ally", "orc"]), {choices: {"healing-shares:pool": {"token-ally": 5, "token-orc": 5}}}).state;
  assert.equal(unknown.status, RESOLUTION_STATE_STATUS.FAILED);
});

test("whenHealed reads only the Action's own healing: a caster's Blessed Healer reward or a steed's Life Bond given a share of 0 is not it", () => {
  const self = {...target("source", {disposition: "friendly"}), tokenId: "token-source"};
  const steed = target("steed", {disposition: "friendly"});
  const health = value => ({resources: {health: {value, max: 30, temp: 0}}});
  const asked = planStagedActionResolution({id: "resolution:mass-heal-reward", actorSystem: actorSystem(1, health(10)),
    source: {...ownHealingSource, disposition: "friendly"}, targets: [self, target("ally", {disposition: "friendly"}), steed],
    action: actionItem({schemaVersion: 1, id: "action:mass", label: "Mass", costs: {allOf: []}, tags: ["spell"],
      targeting: {type: "multiple", required: true, count: 3, refinementPolicy: {minSelections: 1}},
      healing: [{id: "pool", healingType: "healing", expression: {type: "constant", value: 30}, divided: true}],
      effects: [{id: "unblind", type: "condition", conditionId: "blinded", whenHealed: true}]}),
    durability: {targetSystems: {"token-source": health(10), "token-ally": health(3), "token-steed": health(5)},
      onHeal: {name: "Blessed Healer", hitPoints: 5, sourceRef: "Actor.source"},
      lifeBonds: [{casterTokenId: "token-source", sourceRef: "Actor.steed", target: steed, actorSystem: health(5)}]}}).state;
  const done = answerRoll(asked, {choices: {"healing-shares:pool": {"token-source": 4, "token-ally": 26, "token-steed": 0}}}).state;
  assert.equal(done.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(done.errors));
  const marked = done.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.target?.target?.tokenId);
  assert.deepEqual(healingPlansOn(done, "token-steed"), [[5, 9]], "the steed regains its rider's 4 through Life Bond");
  assert.deepEqual(marked, ["token-source", "token-ally"], "the steed, given none, keeps its condition despite its Life Bond healing");
  const unshared = answerRoll(asked, {choices: {"healing-shares:pool": {"token-source": 0, "token-ally": 30, "token-steed": 0}}}).state;
  assert.deepEqual(healingPlansOn(unshared, "token-source"), [[10, 15]], "the caster regains only its Blessed Healer reward");
  assert.deepEqual(unshared.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.target?.target?.tokenId),
    ["token-ally"], "the caster, given none, keeps its condition despite the reward");
});

test("a worked-out number of dice: a critical hit doubles it, none stays none, and dice keep their worked-out bonus", () => {
  const strike = (might, die) => {
    const lit = {type: "dice", number: {type: "ability-modifier", ability: "might"}, faces: 6, bonus: {type: "ability-modifier", ability: "might"}};
    const definition = {schemaVersion: 1, id: "action:swing", label: "Swing", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
      damage: [{id: "swing", expression: {type: "add", terms: [lit, {type: "dice", number: 1, faces: 4}]}, damageType: "fire"}]};
    const start = planStagedActionResolution({id: "resolution:swing", actorSystem: {...actorSystem(1), abilities: {might: {value: 10 + (might * 2), mod: might}}},
      action: actionItem(definition), source: {actorId: "actor-source"}, attack: {},
      targeting: orcAt(10)});
    const next = respond(start.state, {total: die, die});
    return rollFormulaForRequest(next.state.pendingRequests[0].payload.rollRequest).formula;
  };
  assert.deepEqual([strike(2, 15), strike(2, 20), strike(0, 20)], ["2d6 + 1d4 + 2", "4d6 + 2d4 + 2", "2d4"]);
});

test("an option its Action's own creature pays with a counted Reaction is offered only when the Action's cost leaves it one", () => {
  const offered = max => {
    const system = actorSystem(1, {resources: {reaction: {value: max, max, spent: 0}}});
    const {mutationPlan: plan} = resolveActorResourcePayment({actorSystem: system, cost: {allOf: [{capability: "reaction", amount: 1}]}});
    assert.deepEqual(plan.updates, {"system.resources.reaction.spent": 1});
    const {state} = planStagedActionResolution({id: `resolution:counted-${max}`, actorSystem: system,
      action: actionItem({schemaVersion: 1, id: "action:riposte", label: "Riposte", costs: {allOf: [{capability: "reaction", amount: 1}]},
        targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}}),
      source: {actorId: "actor-orc", actorRef: "Actor.orc"},
      attack: {rollMode: "disadvantage", rollModeOffer: offer([{value: "balance", name: "Restore Balance", payerRef: "Actor.orc", plan, label: "Balance"}])},
      targeting: {required: true, candidates: [{id: "hero", target: target("hero", {defenses: {ac: {value: 15}}}), actor: {id: "actor-hero"},
        disposition: "enemy", kind: "creature"}]}});
    return state.pendingRequests[0].type;
  };
  assert.equal(offered(1), RESOLUTION_REQUEST_TYPES.ROLL, "its one Reaction pays for the Action");
  assert.equal(offered(2), RESOLUTION_REQUEST_TYPES.CHOICE, "a second one pays for the option");
});

test("unreducible is true or false", async () => {
  const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
  const check = unreducible => validateActionDefinition({schemaVersion: 1, id: "action:toll", label: "Toll", costs: {allOf: []},
    damage: [{expression: {type: "constant", value: 1}, damageType: "fire", unreducible}]}).errors.map(({path}) => path);
  assert.deepEqual([check(true), check(false), check(undefined), check("yes")], [[], [], [], ["damage.0.unreducible"]]);
});

test("damage that can't be reduced, an Action's and its user's own, reaches Hit Points whole but for Temporary Hit Points", () => {
  const part = {expression: {type: "constant", value: 10}, damageType: "necrotic", unreducible: true};
  const warded = value => ({resources: {health: {value, max: 40, temp: 4}}});
  const {ok, state} = planStagedActionResolution({id: "resolution:unreducible", actorSystem: actorSystem(1),
    action: actionItem({schemaVersion: 1, id: "action:toll", label: "Toll", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      damage: [{id: "toll", ...part}], sourceDamage: [{id: "price", ...part}]}),
    source: {actorId: "actor-caster", tokenId: "token-caster"}, targets: [target("orc")],
    durability: {targetSystems: {"token-orc": warded(30), "token-caster": warded(40)},
      adjustmentProfiles: {"token-orc": {immunities: ["necrotic"]}, "token-caster": {resistances: ["necrotic"], reductions: [3]}}}});
  assert.equal(ok, true, JSON.stringify(state.errors));
  assert.deepEqual(state.mutationPlans.filter(entry => entry.type === "durabilityDamage").map(entry => entry.plan.updates),
    [30, 40].map(value => ({"system.resources.health.temp": 0, "system.resources.health.value": value - 6})));
});
