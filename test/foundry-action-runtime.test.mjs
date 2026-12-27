import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {refusalMessage} from "../module/helpers/refusal-messages.mjs";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {CREATURE_SIZES} from "../module/helpers/grid-footprints.mjs";
import {RESOLUTION_REQUEST_TYPES, RESOLUTION_STATE_STATUS, validateResolutionStateSerializable} from "../module/helpers/resolution-state.mjs";
import {createActionResolutionState, planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {portentHolders, portentPayment} from "../module/adapters/foundry-v14-portent.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES,
  MULTIPLAYER_MESSAGE_TYPES,
  createResolutionSocketEnvelope
} from "../module/helpers/multiplayer-authority.mjs";
import {isPlainSerializableData, projectPendingRequestPayloadForChooser, sanitizeActionIntentPayload} from "../module/helpers/multiplayer-authority.mjs";
import {createTestResolutionTransportHub} from "../module/adapters/test-resolution-transport.mjs";
import {DISCLOSURE_CLASSIFICATIONS} from "../module/helpers/multiplayer-disclosure.mjs";
import {createTestDocumentPersistenceAdapter} from "../module/adapters/test-persistence-adapter.mjs";
import {WAITING_NOTICE_MS, createMultiplayerActionCoordinator} from "../module/resolvers/multiplayer-action-coordinator.mjs";
import {createPhysicalDiceProvider, createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {createTestPromptAdapter} from "../module/adapters/test-prompt-adapter.mjs";
import {CHOICE_COORDINATOR_CODES, PROMPT_PORT_OUTCOMES} from "../module/resolvers/choice-coordinator.mjs";
import {createFoundryReactionProvider} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {areaCovers, areaExpired, areaFields, areaTicks, createFoundryPersistentAreas, DERIVED_AREA_COLORS, OBJECT_IMG, objectActorData,
  sectionTokenPlacement, spellAreasWithin} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {automationTriggers, createFoundryAutomationDispatcher, playerOf, RELEASE_QUERY, storedCastOf, storedReleaseLabel}
  from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {createFoundryWeaponMastery} from "../module/adapters/foundry-v14-weapon-mastery.mjs";
import {createFoundryRemoved} from "../module/adapters/foundry-v14-removed.mjs";
import {inspectResolution} from "../module/helpers/resolution-inspection.mjs";
import {discoverActionConfigurationChoices} from "../module/helpers/action-configuration.mjs";
import {ACTION_DEFINITION_CODES, actionDefinitionFromAction, validateActionDefinition, validateCarriedArea} from "../module/helpers/action-definitions.mjs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {damageProfileFromRuleElements, OBJECT_RULE, rollModesFromRuleElements, rollOutcomesFromRuleElements, unaffectingRule} from "../module/helpers/rule-elements.mjs";
import {WILDPATH} from "../module/config.mjs";
import {rollFormulaForRequest} from "../module/helpers/rolls.mjs";
import {
  actionCompletedEvent,
  actionCover,
  buildFoundryActionUseIntent,
  conditionsFrom,
  counteredCastEvent,
  foundryActionIntentToStagedOptions,
  foundryCanCommitLocallyForIntent,
  foundryActionOdds,
  recordAttackHostility,
  recordCastLevel,
  reportActionCompleted,
  actionCompletedFollowUps,
  reportCountered,
  reportReactionCompleted,
  usedOptionActions,
  usedDefinitionActions,
  answeredMissed,
  useDrawnActions,
  monsterRerollPayers,
  prepareTargetSave
} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {
  FOUNDRY_GRID_TYPES,
  createFoundryV14TacticalGridAdapter
} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";

// The real Actor class, for what the authority asks of its Actor (its rules' Forbids). Only the globals importing it
// needs, restored once it is loaded so the rest of this file runs without them.
const {default: WildPathActor, invalidateRules, CLOSE_COMBAT, LONG_RANGE, UNDERWATER} = await (async () => {
  const saved = {Actor: globalThis.Actor, foundry: globalThis.foundry};
  globalThis.Actor = class {};
  globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => !Object.keys(value).length}};
  try { return await import("../module/documents/actor.mjs"); }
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

/* -------------------------------------------- */
/*  Fixtures                                     */
/* -------------------------------------------- */

class FakeSquareGrid {
  constructor({distance=5, units="ft", size=50}={}) {
    this.type = FOUNDRY_GRID_TYPES.SQUARE;
    this.isSquare = true;
    this.isHexagonal = false;
    this.isGridless = false;
    this.distance = distance;
    this.units = units;
    this.size = size;
    this.sizeX = size;
    this.sizeY = size;
  }

  getOffset(point) {
    return {i: Math.floor(Number(point.x) / this.sizeX), j: Math.floor(Number(point.y) / this.sizeY)};
  }

  getCenterPoint(offset) {
    return {x: (Number(offset.i) + 0.5) * this.sizeX, y: (Number(offset.j) + 0.5) * this.sizeY};
  }

  getVertices(offset) {
    const x = Number(offset.i) * this.sizeX;
    const y = Number(offset.j) * this.sizeY;
    return [{x, y}, {x: x + this.sizeX, y}, {x: x + this.sizeX, y: y + this.sizeY}, {x, y: y + this.sizeY}];
  }

  getAdjacentOffsets(offset) {
    return [
      {i: offset.i, j: offset.j - 1},
      {i: offset.i + 1, j: offset.j},
      {i: offset.i, j: offset.j + 1},
      {i: offset.i - 1, j: offset.j}
    ];
  }
}

function fakeScene(grid, {id="scene-a", tokens=[]}={}) {
  return {
    id,
    uuid: `Scene.${id}`,
    name: "Test Scene",
    // No Token vision: all of it is lit (lightAt).
    tokenVision: false,
    grid,
    dimensions: {
      distance: grid.distance,
      units: grid.units,
      size: grid.size,
      sceneX: 0,
      sceneY: 0,
      sceneWidth: 1000,
      sceneHeight: 1000,
      columns: 20,
      rows: 20
    },
    tokens
  };
}

function fakeTokenDocument({id, actor, scene, offset, disposition=-1}) {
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

function runtimeStatistic(domain, totalModifier) {
  return {
    totalModifier,
    trace: {domain, total: totalModifier, applied: [{id: `${domain}:test`, value: totalModifier}]}
  };
}

function fakeActor(id, {system, size=CREATURE_SIZES.MEDIUM, statistics={}, owners=["player-a"]}={}) {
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

function fakeGame({actors=[], scenes=[]}={}) {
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

function actorSystem() {
  return {
    resources: {
      action: {value: 1, max: 1},
      bonus: {value: 1, max: 1},
      reaction: {value: 1, max: 1},
      movement: {value: 30, max: 30}
    },
    pools: []
  };
}

function targetActorSystem(value=20, max=20, {ac=12}={}) {
  return {
    defenses: {ac: {value: ac}},
    resources: {health: {value, max}},
    pools: []
  };
}

/** Action Items are embedded on their Actor; the runtime rejects Items owned by another Actor. */
function actionItem(definition, actor=null) {
  const item = {id: definition.id, uuid: `Item.${definition.id}`, type: "action", name: definition.label, system: {definition}};
  if ( actor ) {
    item.actor = actor;
    actor.items.set(item.id, item);
  }
  return item;
}

function meleeStrikeDefinition() {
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
function syntheticRuntimeFixture(t, definition=meleeStrikeDefinition(), {targetHealth=20}={}) {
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
  const previous = globalThis.fromUuid;
  globalThis.fromUuid = async ref => refs.get(ref) ?? null;
  t.after(() => { if (previous === undefined) delete globalThis.fromUuid; else globalThis.fromUuid = previous; });
  const game = fakeGame({actors: [sourceBase, targetBase], scenes: [scene]});
  const built = buildFoundryActionUseIntent({actor: sourceActor, action,
    game: {user: {targets: new Set([{document: targetToken}])}}});
  assert.equal(built.ok, true);
  return {scene, sourceActor, targetActor, targetSource, sourceBase, targetBase, sourceToken, targetToken, action, game, intent: built.intent};
}

/* -------------------------------------------- */
/*  Canonical entry point                        */
/* -------------------------------------------- */

test("buildFoundryActionUseIntent constructs a stable, non-authoritative Action intent using game.user.targets", () => {
  const sourceActor = {id: "actor-a", uuid: "Actor.actor-a", token: null};
  const action = {id: "action-a", uuid: "Item.action-a"};
  const targetTokenDocument = {id: "tok-1", parent: {id: "scene-a"}, actor: {id: "actor-b", uuid: "Actor.actor-b"}};
  const game = {user: {targets: new Set([{document: targetTokenDocument}])}};

  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game});

  assert.equal(built.ok, true);
  assert.equal(built.intent.actorRef, "Actor.actor-a");
  assert.equal(built.intent.actionRef, "Item.action-a");
  assert.equal(built.intent.targetRefs.length, 1);
  assert.equal(built.intent.targetRefs[0].actorRef, "Actor.actor-b");
  assert.equal(built.intent.targetRefs[0].tokenId, "tok-1");
  // Only stable references may be proposed by the client - no attack/damage/roll results.
  assert.equal(built.intent.attack, undefined);
  assert.equal(built.intent.damage, undefined);
  assert.equal(built.intent.mutationPlans, undefined);
});

test("buildFoundryActionUseIntent rejects when no actor or action is supplied", () => {
  const built = buildFoundryActionUseIntent({actor: null, action: null});
  assert.equal(built.ok, false);
  assert.equal(built.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED);
});

test("a linked Actor's Action names its Token on its user's canvas, so the authority viewing another Scene still finds it", async () => {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-player"});
  const sourceActor = fakeActor("linked-hero", {system: actorSystem()});
  const targetActor = fakeActor("linked-ogre", {system: targetActorSystem(30, 30)});
  const sourceToken = fakeTokenDocument({id: "hero", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "ogre", actor: targetActor, scene, offset: {i: 1, j: 0}});
  scene.tokens = [sourceToken, targetToken];
  const action = actionItem(meleeStrikeDefinition(), sourceActor);
  // The player's canvas shows the hero's Scene.
  sourceActor.tokens = [sourceToken];
  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  assert.deepEqual(built.intent.source, {tokenId: "hero", tokenRef: sourceToken.uuid, sceneId: "scene-player"});
  // The GM's canvas shows another Scene: getActiveTokens finds none of the hero's there.
  sourceActor.tokens = [];
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: built.intent,
    game: fakeGame({actors: [sourceActor, targetActor], scenes: [scene]}), persistencePort: createTestDocumentPersistenceAdapter()});
  assert.equal(resolved.ok, true, resolved.reason);
  assert.equal(resolved.options.context.spatial?.sourceFootprint?.fields.length, 1, "measured from the hero's own Token");
  // Several of its Tokens on the user's canvas: none is guessed, and the authority asks for one as before.
  sourceActor.tokens = [sourceToken, fakeTokenDocument({id: "hero-2", actor: sourceActor, scene, offset: {i: 3, j: 0}})];
  const ambiguous = buildFoundryActionUseIntent({actor: sourceActor, action, game: {}});
  assert.equal(ambiguous.intent.source.tokenId, null);
  const refused = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: ambiguous.intent,
    game: fakeGame({actors: [sourceActor, targetActor], scenes: [scene]}), persistencePort: createTestDocumentPersistenceAdapter()});
  assert.equal(refused.ok, false);
  assert.equal(refusalMessage(refused, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.SeveralTokens");
  assert.equal(refusalMessage({code: "ACTION_INTENT_REJECTED", reason: "This creature is still resolving another Action."}, {i18n: {localize: key => key}}),
    "WILDPATH.REFUSAL.StillResolving");
  // The one its user selected acts; two selected are as ambiguous as none.
  sourceActor.tokens[1].object = {controlled: true};
  assert.equal(buildFoundryActionUseIntent({actor: sourceActor, action, game: {}}).intent.source.tokenId, "hero-2");
  sourceActor.tokens[0].object = {controlled: true};
  assert.equal(buildFoundryActionUseIntent({actor: sourceActor, action, game: {}}).intent.source.tokenId, null);
  // An unlinked Token of the same base Actor is a separate creature, never its source.
  sourceActor.tokens = [Object.assign(fakeTokenDocument({id: "copy", actor: sourceActor, scene, offset: {i: 3, j: 0}}), {actorLink: false})];
  assert.equal(buildFoundryActionUseIntent({actor: sourceActor, action, game: {}}).intent.source.tokenId, null);
});

test("an Action at another creature on a gridless Scene is refused for the missing grid, not for a missing Token", async t => {
  const {scene, game, intent} = syntheticRuntimeFixture(t);
  Object.assign(scene.grid, {type: FOUNDRY_GRID_TYPES.GRIDLESS, isSquare: false, isGridless: true});
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent, game,
    persistencePort: createTestDocumentPersistenceAdapter()});
  assert.equal(resolved.ok, true, resolved.reason);
  const planned = planStagedActionResolution({id: "resolution:gridless", ...resolved.options});
  assert.equal(planned.ok, false);
  assert.equal(refusalMessage({code: planned.code, reason: planned.state.errors.at(-1).reason}, {i18n: {localize: key => key}}),
    "WILDPATH.REFUSAL.GridlessRange");
});

/* -------------------------------------------- */
/*  TacticalGrid production wiring                */
/* -------------------------------------------- */

test("production Action intent conversion builds TacticalGrid spatial context from real Scene/Token data via the Foundry adapter", async () => {
  const grid = new FakeSquareGrid();
  const scene = fakeScene(grid, {id: "scene-attack"});
  const sourceActor = fakeActor("actor-source", {system: actorSystem()});
  const targetActor = fakeActor("actor-ogre", {system: targetActorSystem(30, 30), size: CREATURE_SIZES.LARGE});
  const sourceToken = fakeTokenDocument({id: "source", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "ogre", actor: targetActor, scene, offset: {i: 1, j: 0}});
  sourceActor.tokens = [sourceToken];
  targetActor.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];

  const action = actionItem(meleeStrikeDefinition(), sourceActor);
  const game = fakeGame({actors: [sourceActor, targetActor], scenes: [scene]});

  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a",
    intent: {
      actorRef: sourceActor.uuid,
      actionRef: action.uuid,
      targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]
    },
    game,
    persistencePort: createTestDocumentPersistenceAdapter()
  });

  assert.equal(resolved.ok, true);
  assert.ok(resolved.options.context.spatial, "Production intent conversion must build spatial context from real Scene/Token data.");
  assert.ok(resolved.options.context.spatial.sourceFootprint.fields.length >= 1);
  assert.equal(resolved.options.targeting.candidates.length, 1);

  const targetFootprint = resolved.options.targeting.candidates[0];
  // A Large target must occupy more than one TacticalGrid field - proves full-footprint semantics
  // reached production, not a single Token-center point (closes the previously identified gap).
  assert.ok(targetFootprint.footprint.fields.length > 1, "Expected the Large target to occupy more than one TacticalGrid field.");

  // Cross-check against directly invoking the same canonical adapter - proves the production
  // conversion path used the real adapter output rather than a parallel calculation.
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const expected = adapter.tokenToTargetFootprint(targetToken, {disposition: "unknown"}).tokenFootprint;
  assert.deepEqual(targetFootprint.footprint.fields, expected.footprint.fields);
});

test("ordinary Foundry Action planning snapshots a live Actor DataModel before ResolutionState", async () => {
  const actor = withFoundryActorSystem(fakeActor("model-actor", {system: actorSystem()}));
  const action = actionItem({schemaVersion: 1, id: "action:model", label: "Model action",
    targeting: {type: "self", required: true}, costs: {allOf: [{capability: "action", amount: 1}]}}, actor);
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a",
    intent: {actorRef: actor.uuid, actionRef: action.uuid}, game: fakeGame({actors: [actor]})
  });
  assert.equal(resolved.ok, true, JSON.stringify(resolved.reason));
  assert.equal(resolved.options.actor, actor, "Commit keeps the live document handle.");
  const planned = await planStagedActionResolution(resolved.options);
  assert.equal(planned.ok, true, JSON.stringify(planned.state.errors));
  assert.equal(planned.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.equal(Object.getPrototypeOf(planned.state.input.actorSystem), Object.prototype);
  assert.equal(validateResolutionStateSerializable(planned.state).ok, true);
  assert.deepEqual(actor.sourceSnapshotCalls, [true]);
  assert.notEqual(planned.state.input.actorSystem, actor.system);
  assert.throws(() => { planned.state.input.actorSystem.resources.action.value = 0; }, TypeError, "a state's parts are read-only");
  assert.equal(actor.system.resources.action.value, 1);
});

test("ordinary Foundry Action rejects invalid serialized system data at the Foundry boundary", async () => {
  const actor = withFoundryActorSystem(fakeActor("invalid-model", {system: actorSystem()}));
  actor.toObject = () => ({system: actor.system});
  const action = actionItem({schemaVersion: 1, id: "action:invalid-model", label: "Model action"}, actor);
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a",
    intent: {actorRef: actor.uuid, actionRef: action.uuid}, game: fakeGame({actors: [actor]})
  });
  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED);
  assert.match(resolved.reason, /Cannot snapshot Foundry Actor Actor.invalid-model system/);
  assert.equal(resolved.options, undefined);
  assert.equal(actor.system.resources.action.value, 1);
});

/**
 * A fake creature under these conditions: its roll modes come from their real 2024 RollMode RuleElements. An array
 * instead of a condition id is the creature's own rules (a trait).
 */
function withConditions(actor, ...ids) {
  const owners = ids.map(id => ({ruleElements: Array.isArray(id) ? id : WILDPATH.CONDITIONS[id].ruleElements}));
  // As the real Actor does, predicates see the creature's conditions.
  const conditions = ids.filter(id => typeof id === "string");
  actor.getRollModes = (domains, {context={}}={}) => rollModesFromRuleElements(owners, {domains, context: {conditions, ...context}});
  actor.getRollOutcomes = (domains, {context={}}={}) => rollOutcomesFromRuleElements(owners, {domains, context: {conditions, ...context}});
  return actor;
}

test("a target's own bonus to attacks against it sees the attack and the auras around it", async () => {
  const asked = [];
  await plannedWithConditions(meleeStrikeDefinition(), {sunlit: true, prepareTarget: actor => {
    const own = actor.getStatistic?.bind(actor);
    actor.getStatistic = (domain, options={}) => {
      if ( [domain].flat()[0] === "attacked" ) asked.push(options);
      return own?.(domain, options) ?? null;
    };
  }});
  assert.deepEqual([asked[0].auras, asked[0].context.attack.adjacent, asked[0].context.inSunlight, asked[0].tags.includes("melee")],
    [true, true, true, true]);
});

/** The first roll request an Action asks for, with the target `offset` fields away from the attacker. */
async function firstRollRequest(definition, options={}) {
  return (await plannedWithConditions(definition, options)).state.rollRequests[0];
}

/** The planned resolution of an Action between two conditioned creatures (`attackRoll` answers the attack). */
async function plannedWithConditions(definition, {attacker=[], target=[], offset={i: 1, j: 0}, targetStatistics={}, attackRoll=null,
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

test("an Action's source carries its Token's name for the events it makes (a reaction prompt), never a hidden Token's", async () => {
  for ( const hidden of [false, true] ) {
    const scene = fakeScene(new FakeSquareGrid(), {id: "scene-named"});
    const sourceActor = fakeActor("named-source", {system: actorSystem(), statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}});
    const targetActor = fakeActor("named-target", {system: targetActorSystem(20, 20, {ac: 14})});
    const sourceToken = Object.assign(fakeTokenDocument({id: "source", actor: sourceActor, scene, offset: {i: 0, j: 0}}),
      {name: "QA8 Archer", hidden});
    const targetToken = Object.assign(fakeTokenDocument({id: "enemy", actor: targetActor, scene, offset: {i: 1, j: 0}}), {name: "QA8 Ward"});
    sourceActor.tokens = [sourceToken];
    targetActor.tokens = [targetToken];
    scene.tokens = [sourceToken, targetToken];
    const action = actionItem(meleeStrikeDefinition(), sourceActor);
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fakeGame({actors: [sourceActor, targetActor],
      scenes: [scene]}), intent: {actorRef: sourceActor.uuid, actionRef: action.uuid,
      targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]}});
    assert.equal(resolved.ok, true, resolved.reason);
    assert.equal(resolved.options.source.name, hidden ? undefined : "QA8 Archer");
  }
});

test("2024 advantage: an attack on a Prone creature within 5 ft has advantage, cancelled by a Poisoned attacker", async () => {
  assert.equal((await firstRollRequest(meleeStrikeDefinition())).rollMode, "normal");
  const prone = await firstRollRequest(meleeStrikeDefinition(), {target: ["prone"]});
  assert.equal(prone.rollMode, "advantage");
  assert.equal((await firstRollRequest(meleeStrikeDefinition(), {attacker: ["poisoned"], target: ["prone"]})).rollMode, "normal");
  const ranged = {...meleeStrikeDefinition(), id: "action:runtime-shot", attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}};
  assert.equal((await firstRollRequest(ranged, {target: ["prone"], offset: {i: 3, j: 0}})).rollMode, "disadvantage",
    "a Prone creature farther than 5 ft is harder to hit");
});

test("2024 Ranged Attacks in Close Combat: a ranged attack beside a hostile creature that sees the attacker has Disadvantage (live QA round 1)", async () => {
  // Every creature's own close-combat rule (documents/actor.mjs) on the fake attacker; its target 15 ft off.
  const shot = {...meleeStrikeDefinition(), id: "action:runtime-shot", attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"},
    range: {type: "ranged", normal: {value: 80, unit: "ft"}}, tags: ["weapon"]};
  const mode = async (enemies, {definition=shot, attacker=[[CLOSE_COMBAT]], offset={i: 3, j: 0}}={}) => (await firstRollRequest(definition,
    {attacker, offset, enemies})).rollMode;
  assert.equal(await mode([]), "normal", "no enemy beside it");
  assert.equal(await mode([{offset: {i: 0, j: 1}}]), "disadvantage", "a hostile creature beside it");
  assert.equal(await mode([{offset: {i: 0, j: 2}}]), "normal", "one 10 ft away");
  assert.equal(await mode([{offset: {i: 0, j: 1}, conditions: ["unconscious"]}]), "normal", "an Incapacitated one");
  assert.equal(await mode([{offset: {i: 0, j: 1}, hidden: true}]), "disadvantage", "a GM-hidden one, as the authority rolls it");
  assert.equal(await mode([{offset: {i: 0, j: 1}}], {definition: meleeStrikeDefinition(), offset: {i: 1, j: 0}}), "normal",
    "a melee attack on its target within reach");
  // 2024 Sharpshooter's lift for its ranged weapon attacks (enemyNear.ignored), as the attacker's statistic gives it.
  const sharpshooter = await plannedWithConditions(shot, {attacker: [[CLOSE_COMBAT]], offset: {i: 3, j: 0}, enemies: [{offset: {i: 0, j: 1}}],
    prepareSource: actor => { const own = actor.getStatistic; actor.getStatistic = (domain, options={}) => ((domain === "enemyNear.ignored")
      ? {totalModifier: (options.tags ?? []).includes("ranged") ? 1 : 0} : own?.call(actor, domain, options)); }});
  assert.equal(sharpshooter.state.rollRequests[0].rollMode, "normal", "lifted for this attack");
});

test("2024 Range: an attack beyond its normal range has Disadvantage, which a rule lifts by its id", async () => {
  const shot = {...meleeStrikeDefinition(), id: "action:runtime-shot", attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"},
    range: {type: "ranged", normal: {value: 20, unit: "ft"}, long: {value: 60, unit: "ft"}}, tags: ["weapon"]};
  const at = async (i, own={}) => (await plannedWithConditions(shot, {attacker: [[LONG_RANGE]], offset: {i, j: 0}, ...own})).state.rollRequests[0].rollMode;
  assert.equal(await at(4), "normal", "20 ft");
  assert.equal(await at(5), "disadvantage", "25 ft");
  const lift = {prepareSource: actor => { actor.getRollOutcomes = (_domains, {context={}}={}) => ((context.disadvantage?.id === "long-range")
    ? [{outcome: "no-disadvantage"}] : []); }};
  assert.equal(await at(5, lift), "normal");
});

test("in a 2014 world the authority runs Help on a check as 2014 Help: no proficiency, any distance", async () => {
  const assist = async rules => {
    const scene = fakeScene(new FakeSquareGrid(), {id: "scene-assist"});
    const helper = fakeActor("helper", {system: actorSystem()});
    const ally = fakeActor("ally", {system: actorSystem()});
    const tokens = [fakeTokenDocument({id: "helper", actor: helper, scene, offset: {i: 0, j: 0}}), fakeTokenDocument({id: "ally", actor: ally, scene, offset: {i: 12, j: 0}})];
    helper.tokens = [tokens[0]];
    ally.tokens = [tokens[1]];
    scene.tokens = tokens;
    scene.tokens.get = id => tokens.find(token => token.id === id);
    const game = Object.assign(fakeGame({actors: [helper, ally], scenes: [scene]}), {settings: {get: (_scope, key) => ((key === "rulesVersion") ? rules : null)}});
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: {actorRef: helper.uuid, actionRef: "common:assist",
      targetRefs: [{actorRef: ally.uuid, tokenId: "ally", sceneId: scene.id}]}});
    return resolved.ok ? planStagedActionResolution(resolved.options).state.status : false;
  };
  assert.equal(await assist("2014"), RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.equal(await assist("2024"), false);
});

test("2024 Underwater Combat: weapon attacks have Disadvantage and reach only their normal range; Water alone changes nothing", async () => {
  const weapon = {category: "martial", base: "greatsword", melee: true};
  const sword = {...meleeStrikeDefinition(), attack: {...meleeStrikeDefinition().attack, weapon}};
  sword.damage = sword.damage.map(part => ({...part, damageType: "slashing"}));
  const shot = {...sword, id: "action:runtime-shot", attack: {type: "ranged", statistic: "weapon", defenseKey: "ac", weapon: {category: "martial", base: "longbow"}},
    range: {type: "ranged", normal: {value: 20, unit: "ft"}, long: {value: 60, unit: "ft"}}};
  const own = {attacker: [UNDERWATER], environment: {underwater: true}};
  const mode = async (definition, options={}) => (await firstRollRequest(definition, {...own, ...options})).rollMode;
  const swims = {prepareSource: actor => { actor.getGrantedMovement = () => [{mode: "swim", distance: 30}]; }};
  assert.equal(await mode(sword), "disadvantage");
  assert.equal(await mode(sword, swims), "normal", "a Swim Speed");
  assert.equal(await mode({...sword, damage: sword.damage.map(part => ({...part, damageType: "piercing"}))}), "normal", "a Piercing weapon");
  assert.equal(await mode(shot, {offset: {i: 3, j: 0}, ...swims}), "disadvantage", "a ranged weapon within its normal range");
  const far = {offset: {i: 5, j: 0}, refused: true};
  const refused = await plannedWithConditions(shot, {...own, ...far});
  assert.deepEqual([refused.ok, refused.code, refused.reason], [false, "ACTION_REFUSED", "WILDPATH.REFUSAL.UnderwaterRange"], "beyond it");
  const wading = {environment: {water: true}};
  assert.equal(await mode(sword, wading), "normal");
  assert.equal((await plannedWithConditions(shot, {...own, ...far, ...wading})).ok, true);
});

test("underwater a creature has Resistance to Fire damage, by its real profile", () => {
  const profile = environment => {
    const actor = Object.assign(Object.create(WildPathActor.prototype), {system: {resources: {health: {}}}, items: [], effects: [], statuses: new Set(),
      allApplicableEffects: () => [], auraOwners: () => []});
    return actor.getDamageProfile({token: {x: 0, y: 0, width: 1, height: 1, elevation: 0, parent: {grid: {size: 100}, regions: [], flags: {wildpath: {environment}}}}});
  };
  assert.deepEqual(profile({underwater: true}).resistances.map(entry => entry.damageTypes), [["fire"]]);
  assert.equal(profile({water: true}), null);
});

test("rays (repeatable attacks): each creature's roll-mode sources by its Token, one an attack uses up marked so one ray has it", async () => {
  // Guiding Bolt's Advantage on the next attack against its creature (an effect that ends when it is attacked).
  const guidedBy = endsWhen => target => {
    target.effects = [{id: "guided", name: "Guided", flags: {wildpath: {conditionEffect: {definition: {endsWhen}}}}}];
    target.getRollModes = domains => (domains.includes("attacked")
      ? [{id: "guided", mode: "advantage", source: {type: "ruleElement", parent: {type: "effect", id: "guided"}}}] : []);
  };
  const guided = guidedBy("attacked");
  const rays = {...meleeStrikeDefinition(), id: "action:runtime-rays", targeting: {type: "multiple", required: true, count: 3,
    repeatable: true, refinementPolicy: {minSelections: 1}}};
  const planned = await plannedWithConditions(rays, {prepareTarget: guided});
  assert.deepEqual(planned.state.input.attack.rollModeSourcesByTarget, {enemy: [{mode: "advantage", once: "attacked"}]});
  assert.deepEqual(planned.state.pendingRequests.map(entry => entry.payload.rollRequest.rollMode), ["advantage", "normal", "normal"],
    "the first ray at it has the Advantage, the other two not");
  // Its ending written in a list (effectEndings) is read the same.
  const listed = await plannedWithConditions(rays, {prepareTarget: guidedBy(["saves", {when: "attacked"}])});
  assert.deepEqual(listed.state.input.attack.rollModeSourcesByTarget, {enemy: [{mode: "advantage", once: "attacked"}]});
  // An attack with one roll needs none (its `rollMode` is the creature's).
  const single = await plannedWithConditions(meleeStrikeDefinition(), {prepareTarget: guided});
  assert.equal(single.state.input.attack.rollModeSourcesByTarget, undefined);
});

test("rays: an Invisible attacker's Advantage is spent by its first ray unless Greater Invisibility gives it too; an ending narrowed to other Actions spends nothing", async () => {
  // Each of the attacker's effects gives Advantage on its attacks (the Invisible condition's own-attacks RollMode).
  const advantagedBy = effects => source => {
    source.effects = effects.map(([id, endsWhen]) => ({id, flags: {wildpath: {conditionEffect: endsWhen ? {metadata: {endsWhen}} : {}}}}));
    source.getRollModes = domains => (domains.includes("attack")
      ? effects.map(([id]) => ({id, mode: "advantage", source: {type: "ruleElement", parent: {type: "effect", id}}})) : []);
  };
  const invisibility = ["attacks", "damages", {when: "acts", actions: {tagsAny: ["cast"]}}];
  const rays = {...meleeStrikeDefinition(), id: "action:runtime-rays", targeting: {type: "multiple", required: true, count: 3,
    repeatable: true, refinementPolicy: {minSelections: 1}}};
  const modes = planned => planned.state.pendingRequests.map(entry => entry.payload.rollRequest.rollMode);
  const invisible = await plannedWithConditions(rays, {prepareSource: advantagedBy([["invisible", invisibility]])});
  assert.deepEqual(invisible.state.input.attack.rollModeSourcesByTarget, {enemy: [{mode: "advantage", once: "attacks"}]});
  assert.deepEqual(modes(invisible), ["advantage", "normal", "normal"]);
  const greater = await plannedWithConditions(rays, {prepareSource: advantagedBy([["invisible", invisibility], ["greater", null]])});
  assert.deepEqual(greater.state.input.attack.rollModeSourcesByTarget, {enemy: [{mode: "advantage", once: "attacks"}, {mode: "advantage"}]});
  assert.deepEqual(modes(greater), ["advantage", "advantage", "advantage"], "Greater Invisibility keeps it for rays 2 and 3");
  // An attacker's ending that only a spell's attack brings about: these weapon rays all keep it.
  const narrowed = await plannedWithConditions(rays, {prepareSource: advantagedBy([["focus", [{when: "attacks", actions: {tagsAny: ["spell"]}}]]])});
  assert.deepEqual(narrowed.state.input.attack.rollModeSourcesByTarget, {enemy: [{mode: "advantage"}]});
  assert.deepEqual(modes(narrowed), ["advantage", "advantage", "advantage"]);
  const matching = await plannedWithConditions(rays, {prepareSource: advantagedBy([["poised", [{when: "attacks", actions: {tagsAny: ["attack:melee"]}}]]])});
  assert.deepEqual(modes(matching), ["advantage", "normal", "normal"], "one these melee rays bring about is spent by the first");
  // Read against the configured definition: a Subtle cast drops its Verbal component, so a Verbal-only ending stays.
  const verbalRays = {...rays, tags: ["spell", "component:verbal"], configuration: [{id: "subtle", type: "select-one", label: "Subtle",
    required: false, options: [{id: "on", value: "on", label: "On", effects: [{type: "remove-components"}]}]}]};
  const verbal = advantagedBy([["hush", [{when: "attacks", actions: {tagsAny: ["component:verbal"]}}]]]);
  assert.deepEqual(modes(await plannedWithConditions(verbalRays, {prepareSource: verbal})), ["advantage", "normal", "normal"]);
  assert.deepEqual(modes(await plannedWithConditions(verbalRays, {prepareSource: verbal, configuration: {choices: {subtle: "on"}}})),
    ["advantage", "advantage", "advantage"], "a Subtle cast is no Verbal one");
});

const fortitudeBlast = ability => ({schemaVersion: 1, id: `action:runtime-${ability}-blast`, label: "Blast", costs: {allOf: []},
  targeting: {type: "single", required: true, count: 1}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
  save: {ability, dc: {value: 13}},
  damage: [{id: "blast", expression: {type: "constant", value: 4}, damageType: "force", provenance: "spell-base"}]});

test("a save or attack with nothing converted on it still rolls, and is ready to commit with nothing to apply", async () => {
  const {damage: _damage, ...command} = fortitudeBlast("presence");
  const saving = await plannedWithConditions(command, {saveRoll: {total: 5, natural: 5, die: 5}});
  assert.deepEqual([saving.state.status, saving.state.results.saveResolution.failures.length], ["ready-to-commit", 1]);
  const {damage: _strike, ...net} = meleeStrikeDefinition();
  const attacking = await plannedWithConditions(net, {attackRoll: {total: 25, natural: 20, die: 20}});
  assert.deepEqual([attacking.state.status, attacking.state.results.attackResolution.hits.length], ["ready-to-commit", 1]);
});

test("common traits (G5): Magic Resistance is Advantage on saves against spells, Pack Tactics needs an ally by the target", async () => {
  const magicResistance = [{schemaVersion: 1, id: "magic-resistance", type: "RollMode", predicate: {tagsAny: ["magical"]},
    data: {domains: ["save"], mode: "advantage"}}];
  const spell = {...fortitudeBlast("wits"), id: "action:runtime-spell-blast", tags: ["spell"]};
  const wand = {...fortitudeBlast("wits"), id: "action:runtime-wand-blast", tags: ["magical"]};
  assert.equal((await firstRollRequest(spell, {target: [magicResistance]})).rollMode, "advantage", "every spell is magical");
  assert.equal((await firstRollRequest(wand, {target: [magicResistance]})).rollMode, "advantage", "a magic item's Action");
  assert.equal((await firstRollRequest(fortitudeBlast("wits"), {target: [magicResistance]})).rollMode, "normal", "nothing magical");

  const packTactics = [{schemaVersion: 1, id: "pack-tactics", type: "RollMode", predicate: {equals: {path: "attack.allyNearTarget", value: true}},
    data: {domains: ["attack"], mode: "advantage"}}];
  const strike = meleeStrikeDefinition();
  assert.equal((await firstRollRequest(strike, {attacker: [packTactics]})).rollMode, "normal", "alone");
  assert.equal((await firstRollRequest(strike, {attacker: [packTactics], allies: [{offset: {i: 2, j: 0}}]})).rollMode, "advantage",
    "an ally on the target's far side");
  assert.equal((await firstRollRequest(strike, {attacker: [packTactics], allies: [{offset: {i: 3, j: 0}}]})).rollMode, "normal",
    "an ally 10 ft from the target");
  assert.equal((await firstRollRequest(strike, {attacker: [packTactics], allies: [{offset: {i: 2, j: 0}, conditions: ["unconscious"]}]}))
    .rollMode, "normal", "an Incapacitated ally");
});

test("a summon's attack sees what its target has from its summoner (attack.fromSummoner): a beast's Bestial Fury on its ranger's Hunter's Mark", async t => {
  const {extraDamageFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const ranger = fakeActor("ranger", {system: actorSystem()});
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => ((uuid === ranger.uuid) ? ranger : (previous?.(uuid) ?? null));
  t.after(() => { globalThis.fromUuidSync = previous; });
  const fury = {schemaVersion: 1, id: "fury", type: "ExtraDamage", predicate: {equals: {path: "attack.fromSummoner.hunters-mark", value: true}},
    data: {domains: ["damage"], expression: {type: "constant", value: 7}, damageType: "force"}};
  const beast = actor => { actor.getExtraDamage = (domains, {tags=[], context={}}={}) => extraDamageFromRuleElements([{ruleElements: [fury]}],
    {domains, context: {...context, tags}}); };
  const markedBy = ref => actor => { actor.effects = [{id: "mark", statuses: new Set(["hunters-mark"]),
    flags: {wildpath: {conditionEffect: {sourceRef: ref}}}}]; };
  const summoned = {wildpath: {summon: {casterUuid: ranger.uuid, kind: "summon"}}};
  const extra = async ({by=ranger.uuid, flags=summoned}={}) => {
    const {state} = await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: {total: 25, natural: 15, die: 15}, prepareSource: beast,
      prepareTarget: markedBy(by), sourceTokenFlags: flags, extraActors: [ranger]});
    return state.results.damageResolution.results[0].byDamageType;
  };
  assert.deepEqual(await extra(), {slashing: 6, force: 7}, "its ranger's mark: the beast's extra Force damage");
  assert.deepEqual(await extra({by: "Actor.another-ranger"}), {slashing: 6}, "another ranger's mark");
  assert.deepEqual(await extra({flags: null}), {slashing: 6}, "a creature nobody summoned");
});

test("an attack sees its target as a related creature (its statuses), the combat round and whether its target has acted (attack.targetActed)", async () => {
  const advantage = (id, predicate) => [{schemaVersion: 1, id, type: "RollMode", predicate, data: {domains: ["attack"], mode: "advantage"}}];
  const frenzy = advantage("frenzy", {related: {creature: "target", predicate: {hasCondition: "frightened"}}});
  const frightened = actor => { actor.statuses = new Set(["frightened"]); };
  const strike = meleeStrikeDefinition();
  assert.equal((await firstRollRequest(strike, {attacker: [frenzy], prepareTarget: frightened})).rollMode, "advantage", "a Frightened target");
  assert.equal((await firstRollRequest(strike, {attacker: [frenzy]})).rollMode, "normal", "one that is not");

  const ambush = advantage("ambush", {all: [{equals: {path: "attack.round", value: 1}}, {equals: {path: "attack.targetActed", value: false}}]});
  // Its Combatants in turn order: the attacker first, unless `targetFirst`.
  const fight = ({round=1, turn=0, started=true, targetFirst=false, targetIn=true}={}) => ({sourceToken, targetToken, scene}) => {
    const placed = [{id: "c-source", tokenId: sourceToken.id, sceneId: scene.id},
      ...(targetIn ? [{id: "c-target", tokenId: targetToken.id, sceneId: scene.id}] : [])];
    const turns = targetFirst ? [...placed].reverse() : placed;
    return {id: "fight", started, round, turn, combatants: placed, turns};
  };
  const mode = async combat => (await firstRollRequest(strike, {attacker: [ambush], combat})).rollMode;
  assert.equal(await mode(fight()), "advantage", "round 1, its target still to act");
  assert.equal(await mode(fight({targetFirst: true, turn: 1})), "normal", "its target acted earlier this round");
  assert.equal(await mode(fight({round: 2})), "normal", "round 2");
  assert.equal(await mode(fight({targetIn: false})), "advantage", "a target outside the combat has not acted");
  assert.equal(await mode(fight({started: false})), "normal", "a combat not begun");
  assert.equal(await mode(null), "normal", "outside combat");
});

test("Legendary Resistance: a failed save succeeds instead, at once or when its controller chooses, paid from its own pool", async () => {
  const legendary = policy => actor => {
    actor.system.pools = [{id: "legendary-resistance", label: "Legendary Resistance", value: 3, max: 3, recovery: "longRest"}];
    if ( policy ) actor.flags = {wildpath: {commonPolicies: {"legendary-resistance": policy}}};
  };
  // A Stunned creature fails its Might save automatically; Legendary Resistance still turns that into a success.
  const always = await plannedWithConditions(fortitudeBlast("might"), {target: ["stunned"], prepareTarget: legendary("always")});
  const [saved] = always.state.results.saveResolution.successes;
  assert.deepEqual([saved.success, saved.succeededInstead], [true, true]);
  const payment = always.state.mutationPlans.find(plan => plan.payerRef === "Actor.roll-target");
  assert.deepEqual(payment.plan.updates, {"system.pools.0.value": 2}, "one use, paid by the creature that saved");

  const asked = await plannedWithConditions(fortitudeBlast("might"), {target: ["stunned"], prepareTarget: legendary(null)});
  const [request] = asked.state.pendingRequests;
  assert.deepEqual([request.type, request.authority.kind, request.payload.options.map(option => option.value)],
    ["choice", "target-controller", ["use", "decline"]], "by default its controller is asked");
  assert.equal(request.metadata.title, "WILDPATH.LEGENDARY.Title");
  const answer = value => resumeStagedActionResolution({state: asked.state, response: {resolutionId: asked.state.id, requestId: request.id,
    type: request.type, value: {choices: {"legendary-resistance": value}}}});
  assert.equal(answer("use").state.results.saveResolution.successes.length, 1);
  const declined = answer("decline").state;
  assert.deepEqual([declined.results.saveResolution.failures.length, declined.mutationPlans.some(plan => plan.payerRef)], [1, false]);

  const never = await plannedWithConditions(fortitudeBlast("might"), {target: ["stunned"], prepareTarget: legendary("never")});
  assert.deepEqual([never.state.pendingRequests.length, never.state.results.saveResolution.failures.length], [0, 1]);
  const spent = await plannedWithConditions(fortitudeBlast("might"), {target: ["stunned"],
    prepareTarget: actor => { legendary("always")(actor); actor.system.pools[0].value = 0; }});
  assert.equal(spent.state.results.saveResolution.failures.length, 1, "no use left");
});

test("succeed instead (a test offer): a failed save its item covers succeeds, for a charge and its Reaction, only while worn and attuned", async () => {
  const RING = {tests: ["save"], succeed: true, reaction: true, pool: "charges", predicate: {oneOf: {path: "save.ability", values: ["agility"]}}};
  // Its creature wears a ring (gear) that brings the offer and its charges (a feature it grants).
  const wearing = ({active=true, attunement="", charges=3, reaction=1, offer=RING, legendary=false}={}) => actor => {
    actor.system.resources = {...actor.system.resources, reaction: {value: reaction, max: 1}};
    actor.system.pools = [{id: "charges", label: "Charges", value: charges, max: 3},
      ...(legendary ? [{id: "legendary-resistance", label: "Legendary Resistance", value: 3, max: 3}] : [])];
    actor.items = [{id: "gear", name: "Ring", type: "gear", system: {active, attunement}},
      {id: "ring", name: "Ring of Evasion", type: "feature", system: {active: true}, flags: {wildpath: {grantedBy: "gear", testOffer: offer}}}];
  };
  const failing = {total: 5, natural: 5, die: 5};
  const choose = (state, value) => {
    const [request] = state.pendingRequests;
    return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {choices: {[request.payload.id]: value}}}}).state;
  };
  const asked = await plannedWithConditions(fortitudeBlast("agility"), {saveRoll: failing, prepareTarget: wearing()});
  const [request] = asked.state.pendingRequests;
  assert.deepEqual([request.authority.kind, request.payload.options.map(option => [option.value, option.label])],
    ["target-controller", [["test-offer:ring", "WILDPATH.INSPIRATION.SucceedInstead"], ["keep", "WILDPATH.INSPIRATION.Keep"]]]);
  const saved = choose(asked.state, "test-offer:ring");
  const [success] = saved.results.saveResolution.successes;
  assert.deepEqual([saved.status, saved.pendingRequests.length, success?.succeededInstead, success?.succeededBy],
    ["ready-to-commit", 0, true, "Ring of Evasion"], "nothing rolled, nothing asked again");
  const payment = saved.mutationPlans.find(plan => plan.payerRef === "Actor.roll-target");
  assert.deepEqual(payment.plan.updates, {"system.pools.0.value": 2, "system.resources.reaction.value": 0}, "a charge and its Reaction");
  const kept = choose(asked.state, "keep");
  assert.deepEqual([kept.results.saveResolution.failures.length, kept.mutationPlans.some(plan => plan.payerRef)], [1, false]);

  const offered = async (options, definition=fortitudeBlast("agility"), extra={}) => (await plannedWithConditions(definition,
    {saveRoll: failing, prepareTarget: wearing(options), ...extra})).state.pendingRequests.length;
  assert.equal(await offered({}, fortitudeBlast("might")), 0, "not on a Might save");
  assert.equal(await offered({active: false}), 0, "not while unequipped");
  assert.equal(await offered({attunement: "required"}), 0, "not while unattuned");
  // A magic ring (a rarity) inside an Antimagic Field: a Suppress rule of its creature on magical sources silences its offer.
  const field = suppressing => actor => {
    wearing()(actor);
    actor.items[0].system.rarity = "rare";
    if ( suppressing ) actor.suppressingRules = () => [{id: "antimagic.suppress", actions: {tagsAny: ["spell", "magical"]}}];
  };
  assert.equal(await offered({}, fortitudeBlast("agility"), {prepareTarget: field(false)}), 1, "a rare ring outside the field");
  assert.equal(await offered({}, fortitudeBlast("agility"), {prepareTarget: field(true)}), 0, "not inside it");
  assert.equal(await offered({charges: 0}), 0, "no charge left");
  assert.equal(await offered({reaction: 0}), 0, "no Reaction left");

  // A Stunned creature fails its Agility save automatically; an offer with no Reaction still makes it a success, as Legendary
  // Resistance does (Q22). (Stunned is Incapacitated, whose cap leaves the ring's Reaction at 0, as above.)
  const stunned = await plannedWithConditions(fortitudeBlast("agility"), {target: ["stunned"], saveRoll: failing,
    prepareTarget: wearing({offer: {...RING, reaction: false}})});
  assert.equal(choose(stunned.state, "test-offer:ring").results.saveResolution.successes[0]?.succeededInstead, true);
  // An Unconscious one cannot use it, even when it costs no Reaction (`unlessStatus`, Q22); a Stunned one still can.
  const asleep = (statuses, offer={...RING, reaction: false, unlessStatus: "unconscious"}) => offered({}, fortitudeBlast("agility"),
    {target: statuses, prepareTarget: actor => { wearing({offer})(actor); actor.statuses = new Set(statuses); }});
  assert.equal(await asleep(["unconscious"]), 0, "not while Unconscious");
  assert.equal(await asleep(["stunned"]), 1, "still while only Stunned");
  assert.equal(await asleep(["unconscious"], {...RING, reaction: false}), 1, "an offer without the key is unchanged");
  // `requires` (Luck Blade's Luck): offered only while its bearer has a working binding of that key on one of its Items.
  const bound = (binding) => offered({}, fortitudeBlast("agility"), {prepareTarget: actor => {
    wearing({offer: {...RING, requires: {equals: {path: "enchantments.luck-blade", value: true}}}})(actor);
    actor.items.push({id: "sword", name: "Longsword", type: "weapon", system: {active: true},
      effects: binding ? [{flags: {wildpath: {enchantment: {key: "luck-blade"}}}, disabled: binding === "disabled"}] : []});
  }});
  assert.equal(await bound("working"), 1, "with its working binding");
  assert.equal(await bound("disabled"), 0, "not while its binding gives nothing");
  assert.equal(await bound(null), 0, "not without its binding");
  // A success needs no Legendary Resistance: it is not asked after the ring.
  const legendary = await plannedWithConditions(fortitudeBlast("agility"), {saveRoll: failing, prepareTarget: wearing({legendary: true})});
  const afterRing = choose(legendary.state, "test-offer:ring");
  assert.deepEqual([afterRing.pendingRequests.length, afterRing.results.saveResolution.successes.length], [0, 1]);

  // Scarab of Protection: a save against a Necromancy spell, or forced by an Undead (the save's `sourceType`).
  const SCARAB = {tests: ["save"], succeed: true, reaction: true, pool: "charges",
    predicate: {any: [{tagsAll: ["school:necromancy"]}, {equals: {path: "save.sourceType", value: "undead"}}]}};
  const necromancy = {...fortitudeBlast("fortitude"), id: "action:runtime-necromancy", tags: ["spell", "school:necromancy"]};
  assert.equal(await offered({offer: SCARAB}, necromancy), 1, "a Necromancy spell");
  assert.equal(await offered({offer: SCARAB}, fortitudeBlast("fortitude"), {prepareSource: actor => { actor.system.details = {type: "undead"}; }}),
    1, "an Undead's");
  assert.equal(await offered({offer: SCARAB}, fortitudeBlast("fortitude")), 0, "neither");
  // Mage Slayer's Guarded Mind: an Intelligence, Wisdom or Charisma save, no Reaction.
  const GUARDED = {tests: ["save"], succeed: true, pool: "charges", predicate: {oneOf: {path: "save.ability", values: ["intellect", "wits", "presence"]}}};
  assert.deepEqual([await offered({offer: GUARDED, reaction: 0}, fortitudeBlast("wits")), await offered({offer: GUARDED}, fortitudeBlast("agility"))],
    [1, 0]);
});

test("a given test offer (Protection of the Talisman, Q34): its wearer's failed save, asked of the wearer, paid by its warlock", async () => {
  const warlock = Object.assign(fakeActor("talisman-warlock", {system: {...actorSystem(), pools: [{id: "protection-of-the-talisman",
    label: "Protection", value: 2, max: 2}]}}), {documentName: "Actor"});
  warlock.items = [{id: "protection", name: "Protection of the Talisman", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["save"],
    givenStatus: "talisman", pool: "protection-of-the-talisman", faces: {type: "constant", value: 4}}}}}];
  const wearing = actor => actor.effects.push({id: "talisman", name: "Talisman", statuses: new Set(["talisman"]),
    flags: {wildpath: {conditionEffect: {conditionId: "talisman", sourceRef: `actor:${warlock.id}`}}}});
  const asked = await plannedWithConditions(fortitudeBlast("agility"), {saveRoll: {total: 5, natural: 5, die: 5}, prepareTarget: wearing,
    extraActors: [warlock]});
  const [request] = asked.state.pendingRequests;
  assert.deepEqual([request.authority.kind, request.payload.options.map(option => option.value)],
    ["target-controller", [`given-offer:${warlock.uuid}:protection`, "keep"]], "its wearer decides");
  const taken = resumeStagedActionResolution({state: asked.state, response: {resolutionId: asked.state.id, requestId: request.id,
    type: request.type, value: {choices: {[request.payload.id]: `given-offer:${warlock.uuid}:protection`}}}}).state;
  assert.equal(taken.pendingRequests[0]?.payload?.rollRequest?.formula, "1d4");
  assert.equal(asked.targetActors?.[warlock.uuid], warlock, "its warlock is committed on");
  assert.equal((await plannedWithConditions(fortitudeBlast("agility"), {saveRoll: {total: 5, natural: 5, die: 5}, extraActors: [warlock]}))
    .state.pendingRequests.length, 0, "not without the talisman");
  // Pact of the Talisman on the wearer's own check: the warlock is committed on there too.
  warlock.items.push({id: "pact", name: "Pact of the Talisman", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["check"],
    givenStatus: "talisman", pool: "protection-of-the-talisman", faces: {type: "constant", value: 4}}}}});
  const sneak = {schemaVersion: 1, id: "action:runtime-talisman-sneak", label: "Sneak", costs: {allOf: []}, targeting: {type: "self"},
    check: {ability: "agility", skill: "stealth", dc: {value: 15}}};
  const checking = await plannedWithConditions(sneak, {prepareSource: wearing, extraActors: [warlock]});
  const check = checking.state.pendingRequests[0];
  const failed = resumeStagedActionResolution({state: checking.state, response: {resolutionId: checking.state.id, requestId: check.id,
    type: check.type, value: {requestId: check.payload.rollRequest.id, resolutionId: checking.state.id, type: check.payload.rollRequest.type,
      natural: 2, total: 2}}}).state;
  assert.deepEqual(failed.pendingRequests[0]?.payload?.options?.map(option => option.value), [`given-offer:${warlock.uuid}:pact`, "keep"]);
  assert.equal(checking.targetActors?.[warlock.uuid], warlock, "its warlock is committed on for a check");
});

test("Heroic Inspiration (BG3): a player character rerolls its own failure with its own point; the GM a monster's roll with a player's", async () => {
  // A player's character with `value` of its 4 points.
  const inspired = value => actor => {
    Object.assign(actor, {type: "character", hasPlayerOwner: true});
    actor.system.pools = [...(actor.system.pools ?? []), {id: "heroic-inspiration", label: "Heroic Inspiration", base: 4, value, max: 4,
      recovery: "none"}];
  };
  const answer = (state, value) => {
    const request = state.pendingRequests[0];
    return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: request.type === "roll" ? {requestId: request.payload.rollRequest.id, resolutionId: state.id,
        type: request.payload.rollRequest.type, natural: value, total: value + (request.payload.rollRequest.expected?.modifierTotal ?? 0)}
        : {choices: {"heroic-inspiration": value}}}});
  };
  const miss = {total: 5, natural: 1, die: 1};

  // Its own miss: its controller is asked, the reroll hits, and one point is paid by the attacker.
  const asked = await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: miss, prepareSource: inspired(2)});
  const [choice] = asked.state.pendingRequests;
  assert.deepEqual([choice.type, choice.authority.kind, choice.payload.options.map(option => option.value)],
    ["choice", "source-controller", ["spend:Actor.roll-source", "keep"]]);
  assert.equal(choice.metadata.title, "WILDPATH.INSPIRATION.Title", "only Heroic Inspiration offered: titled so");
  assert.deepEqual([choice.payload.label, choice.payload.labelData], ["WILDPATH.INSPIRATION.Outcome.attack.Failed",
    {name: "roll-source", total: 5}], "its player is asked what its roll came to, without the target's AC");
  const rolling = answer(asked.state, "spend:Actor.roll-source");
  assert.match(rolling.state.pendingRequests[0].id, /attack-roll:reroll:attack$/u, "a fresh request for the new d20");
  const rerolled = answer(rolling.state, 18).state;
  assert.equal(rerolled.results.attackResolution.hits.length, 1);
  assert.deepEqual(rerolled.mutationPlans.find(plan => plan.payerRef === "Actor.roll-source")?.plan.updates,
    {"system.pools.0.value": 1}, "one point, paid by the attacker");
  assert.deepEqual(rerolled.rollResults.map(entry => [entry.type, entry.roll.natural]), [["attack-roll", 18]],
    "the rerolled d20 is recorded");

  const kept = answer(asked.state, "keep").state;
  assert.deepEqual([kept.results.attackResolution.hits.length, kept.mutationPlans.some(plan => plan.payerRef)], [0, false]);
  const hit = await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: {total: 25, natural: 20, die: 20},
    prepareSource: inspired(2)});
  assert.equal(hit.state.pendingRequests.length, 0, "a success is not offered to a player");
  const empty = await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: miss, prepareSource: inspired(0)});
  assert.deepEqual([empty.state.pendingRequests.length, empty.state.results.attackResolution.misses.length], [0, 1], "no point, no prompt");

  // A monster's hit: the GM may spend a player character's point (the hero is not in the Action) to reroll it.
  const hero = Object.assign(fakeActor("hero", {system: actorSystem()}), {});
  inspired(1)(hero);
  const monster = await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: {total: 25, natural: 20, die: 20},
    extraActors: [hero]});
  const [gm] = monster.state.pendingRequests;
  assert.deepEqual([gm.authority.kind, gm.payload.options.map(option => option.value), gm.metadata.title],
    ["gm", ["spend:Actor.hero", "keep"], "WILDPATH.INSPIRATION.Title"]);
  assert.deepEqual([gm.payload.label, gm.payload.labelData], ["WILDPATH.INSPIRATION.Outcome.attack.PassedAgainst",
    {name: "roll-source", total: 25, against: 14}], "the GM's question has the AC it hit");
  // Live 9: behind Half cover the question read "21 hit AC 15" where the card showed 23. Cover raises the AC (2024): the
  // total stays the card's, the AC the one it had to meet.
  const behindCover = await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: {total: 25, natural: 20, die: 20},
    extraActors: [hero], prepareTarget: actor => { actor.statuses = new Set(["coverHalf"]); }});
  assert.deepEqual(behindCover.state.pendingRequests[0].payload.labelData, {name: "roll-source", total: 25, against: 16});
  const monsterRerolled = answer(answer(monster.state, "spend:Actor.hero").state, 2).state;
  assert.equal(monsterRerolled.results.attackResolution.hits.length, 0, "the monster's reroll misses");
  assert.ok(monsterRerolled.mutationPlans.some(plan => plan.payerRef === "Actor.hero"), "paid by the hero");

  // Its own failed save: the target's controller is asked, the reroll saves, and the target pays.
  const saving = await plannedWithConditions(fortitudeBlast("might"), {saveRoll: {total: 2, natural: 2, die: 2},
    prepareTarget: inspired(1)});
  const [saveChoice] = saving.state.pendingRequests;
  assert.deepEqual([saveChoice.authority.kind, saveChoice.payload.options[0].value], ["target-controller", "spend:Actor.roll-target"]);
  assert.deepEqual([saveChoice.payload.label, saveChoice.payload.labelData], ["WILDPATH.INSPIRATION.Outcome.save.Failed",
    {name: "roll-target", total: 2}], "a failed save, without its DC");
  const saved = answer(answer(saving.state, "spend:Actor.roll-target").state, 19).state;
  assert.deepEqual([saved.results.saveResolution.successes.length, saved.mutationPlans.some(plan => plan.payerRef === "Actor.roll-target")],
    [1, true]);

  // Its own failed check (Hide's kind): rerolled, then the success applies.
  const sneak = {schemaVersion: 1, id: "action:runtime-sneak", label: "Sneak", costs: {allOf: []}, targeting: {type: "self"},
    check: {ability: "agility", skill: "stealth", dc: {value: 15}}};
  const checking = await plannedWithConditions(sneak, {prepareSource: inspired(1)});
  const failedCheck = answer(checking.state, 2).state;
  assert.equal(failedCheck.pendingRequests[0]?.type, "choice", "a failed check is offered");
  const passed = answer(answer(failedCheck, "spend:Actor.roll-source").state, 18).state;
  assert.deepEqual([passed.results.checkResolution.success, passed.mutationPlans.some(plan => plan.payerRef === "Actor.roll-source")],
    [true, true]);
});

test("a monster's reroll is paid by the party on its Scene, never by a summoned copy of a player character (Q137 (f))", () => {
  const hero = {type: "character", hasPlayerOwner: true, system: {}};
  const copy = {type: "character", hasPlayerOwner: true, system: {companion: {kind: "summon", controllers: ["Actor.hero"]}}};
  const goblin = {type: "npc", hasPlayerOwner: false, system: {}};
  const scene = {tokens: [{actor: hero}, {actor: hero}, {actor: copy}, {actor: goblin}]};
  assert.deepEqual(monsterRerollPayers({}, scene), [hero]);
});

test("Evasion: an Agility save that halves takes none on a success and half on a failure, unless the creature is Incapacitated", async () => {
  const evasion = [{schemaVersion: 1, id: "evasion", type: "RollOutcome", data: {domains: ["save.agility"], outcome: "evasion"},
    predicate: {not: {any: [{hasCondition: "stunned"}, {hasCondition: "incapacitated"}]}}}];
  const burst = {...fortitudeBlast("agility"), id: "action:runtime-burst", damage: [{id: "burst", expression: {type: "constant", value: 10},
    damageType: "fire", provenance: "spell-base", saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const taken = async (roll, conditions=[]) => (await plannedWithConditions(burst, {target: [evasion, ...conditions],
    saveRoll: {total: roll, natural: roll, die: roll}})).state.results.damageResolution.results[0].total;
  assert.equal(await taken(15), 0, "a success: none");
  assert.equal(await taken(5), 5, "a failure: half");
  assert.equal(await taken(15, ["restrained"]), 0, "Restrained is not Incapacitated");
  const stunned = await plannedWithConditions(burst, {target: [evasion, "stunned"]});
  assert.equal(stunned.state.results.damageResolution.results[0].total, 10, "Stunned fails, and takes it all");
  const wits = {...burst, id: "action:runtime-wits-burst", save: {ability: "wits", dc: {value: 13}}};
  assert.equal((await plannedWithConditions(wits, {target: [evasion], saveRoll: {total: 15, natural: 15, die: 15}}))
    .state.results.damageResolution.results[0].total, 5, "only Agility saves");
});

test("none-on-success: a save that halves takes none on a success and all of it on a failure; Evasion beside it wins", async () => {
  const ward = [{schemaVersion: 1, id: "ward", type: "RollOutcome", data: {domains: ["save"], outcome: "none-on-success"},
    predicate: {tagsAny: ["magical"]}}];
  const evasion = {schemaVersion: 1, id: "evasion", type: "RollOutcome", data: {domains: ["save.agility"], outcome: "evasion"}};
  const burst = {...fortitudeBlast("agility"), id: "action:runtime-ward-burst", tags: ["magical"], damage: [{id: "burst",
    expression: {type: "constant", value: 10}, damageType: "fire", provenance: "spell-base", saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const taken = async (roll, rules=ward, definition=burst) => (await plannedWithConditions(definition, {target: [rules],
    saveRoll: {total: roll, natural: roll, die: roll}})).state.results.damageResolution.results[0].total;
  assert.equal(await taken(15), 0, "a success: none");
  assert.equal(await taken(5), 10, "a failure: all of it");
  assert.equal(await taken(5, [...ward, evasion]), 5, "Evasion's halved failure wins");
  assert.equal(await taken(15, ward, {...burst, id: "action:runtime-plain-burst", tags: []}), 5, "only against magic");
  const full = {...burst, id: "action:runtime-full-burst", damage: [{...burst.damage[0], saveOutcomePolicy: {success: "full", failure: "full"}}]};
  assert.equal(await taken(15, ward, full), 10, "a save that does not halve is unchanged");
});

test("Sunlight Sensitivity: Disadvantage on attacks while the attacker stands in sunlight", async () => {
  const sensitive = [{schemaVersion: 1, id: "sunlight", type: "RollMode", predicate: {equals: {path: "inSunlight", value: true}},
    data: {domains: ["attack", "check"], mode: "disadvantage"}}];
  assert.equal((await firstRollRequest(meleeStrikeDefinition(), {attacker: [sensitive]})).rollMode, "normal", "at night");
  assert.equal((await firstRollRequest(meleeStrikeDefinition(), {attacker: [sensitive], sunlit: true})).rollMode, "disadvantage");
  assert.equal((await firstRollRequest(meleeStrikeDefinition(), {target: [sensitive], sunlit: true})).rollMode, "normal",
    "the target's own sensitivity does not hinder attacks on it");
});

test("each target adds its own save bonus from its save Modifiers", async () => {
  const request = await firstRollRequest(fortitudeBlast("might"), {targetStatistics: {"save.might": runtimeStatistic("save.might", 3)}});
  assert.equal(request.expected.modifierTotal, 3);
});

test("2024 Stunned: a Might save fails automatically, with no roll asked of anyone", async () => {
  const planned = await plannedWithConditions(fortitudeBlast("might"), {target: ["stunned"]});
  assert.equal(planned.state.rollRequests.length, 0, "nobody rolls");
  const [failure] = planned.state.results.saveResolution.failures;
  assert.deepEqual([failure.automatic, failure.outcome], [true, "failure"]);
  assert.equal(planned.state.status, "ready-to-commit");
  assert.equal((await firstRollRequest(fortitudeBlast("wits"), {target: ["stunned"]})).type, "saving-throw",
    "a Wits save is still rolled");
});

test("2024 Unconscious: a hit from within 5 ft is a critical hit, and a critical rolls the damage dice twice", async () => {
  const hit = {total: 15, natural: 11, die: 11};
  const critical = await plannedWithConditions(meleeStrikeDefinition(), {target: ["unconscious"], attackRoll: hit});
  assert.equal(critical.state.results.attackResolution.hits[0].outcome, "criticalHit");
  const dice = {...meleeStrikeDefinition(), id: "action:runtime-dice-strike",
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  const doubled = await plannedWithConditions(dice, {target: ["unconscious"], attackRoll: hit});
  assert.deepEqual(doubled.state.rollRequests.find(request => request.type === "damage").definition.dice.map(die => [die.number, die.faces]),
    [[2, 8]], "1d8 becomes 2d8");
  const shot = {...dice, id: "action:runtime-dice-shot", attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}};
  const normal = await plannedWithConditions(shot, {target: ["unconscious"], attackRoll: hit, offset: {i: 3, j: 0}});
  assert.equal(normal.state.results.attackResolution.hits[0].outcome, "hit", "from farther it is a normal hit");
});

test("2024 disadvantage: each target makes its own save with its own conditions", async () => {
  const save = ability => ({schemaVersion: 1, id: `action:runtime-${ability}-save`, label: "Save", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
    save: {ability, dc: {value: 13}},
    damage: [{id: "burst", expression: {type: "constant", value: 4}, damageType: "fire", provenance: "spell-base"}]});
  assert.equal((await firstRollRequest(save("agility"), {target: ["restrained"]})).rollMode, "disadvantage");
  assert.equal((await firstRollRequest(save("might"), {target: ["restrained"]})).rollMode, "normal");
});

test("production Action intent conversion snapshots Actor combat statistics into plain staged inputs", async () => {
  const grid = new FakeSquareGrid();
  const scene = fakeScene(grid, {id: "scene-combat-stat"});
  const sourceActor = fakeActor("actor-source", {
    system: actorSystem(),
    statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}
  });
  const targetActor = fakeActor("actor-enemy", {
    system: targetActorSystem(20, 20, {ac: 14}),
    statistics: {"defense.ac": runtimeStatistic("defense.ac", 2)}
  });
  const sourceToken = fakeTokenDocument({id: "source", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "enemy", actor: targetActor, scene, offset: {i: 1, j: 0}});
  sourceActor.tokens = [sourceToken];
  targetActor.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];

  const action = actionItem(meleeStrikeDefinition(), sourceActor);
  const game = fakeGame({actors: [sourceActor, targetActor], scenes: [scene]});

  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a",
    intent: {
      actorRef: sourceActor.uuid,
      actionRef: action.uuid,
      targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]
    },
    game,
    persistencePort: createTestDocumentPersistenceAdapter()
  });

  assert.equal(resolved.ok, true);
  assert.equal(resolved.options.attack.modifierTotal, 4);
  assert.equal(resolved.options.attack.statistic.domain, "attack.weapon");
  assert.equal(resolved.options.targets[0].defenses.ac.value, 16);
  assert.equal(resolved.options.targets[0].defenses.ac.source.base, 14);
  assert.equal(resolved.options.targets[0].defenses.ac.source.modifier, 2);

  const candidate = resolved.options.targeting.candidates[0];
  assert.equal(candidate.defenses.ac.value, 16);
  assert.equal(candidate.actor.defenses.ac.value, 16);
  assert.equal(candidate.target.defenses.ac.value, 16);
  assert.deepEqual(JSON.parse(JSON.stringify(candidate.defenses.ac)), candidate.defenses.ac);
});

test("production Action intent conversion executes without spatial context when the Actor has no canvas Token", async () => {
  const sourceActor = fakeActor("actor-no-token", {system: actorSystem()});
  const action = actionItem(meleeStrikeDefinition(), sourceActor);
  const game = fakeGame({actors: [sourceActor]});

  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a",
    intent: {actorRef: sourceActor.uuid, actionRef: action.uuid},
    game,
    persistencePort: createTestDocumentPersistenceAdapter()
  });

  assert.equal(resolved.ok, true);
  assert.deepEqual(resolved.options.context, {});
  assert.equal(resolved.options.targeting, null);
});

test("production Action intent conversion rejects ambiguous source Actors with more than one canvas Token", async () => {
  const grid = new FakeSquareGrid();
  const scene = fakeScene(grid, {id: "scene-ambiguous"});
  const sourceActor = fakeActor("actor-ambiguous", {system: actorSystem()});
  const tokenA = fakeTokenDocument({id: "a", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const tokenB = fakeTokenDocument({id: "b", actor: sourceActor, scene, offset: {i: 5, j: 5}});
  sourceActor.tokens = [tokenA, tokenB];
  const action = actionItem(meleeStrikeDefinition(), sourceActor);
  const game = fakeGame({actors: [sourceActor], scenes: [scene]});

  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a",
    intent: {actorRef: sourceActor.uuid, actionRef: action.uuid},
    game,
    persistencePort: createTestDocumentPersistenceAdapter()
  });

  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED);
});

/* -------------------------------------------- */
/*  Multiplayer production entry                 */
/* -------------------------------------------- */

test("a player's Action use reaches the staged pipeline through the production multiplayer entry point with synthetic DataModels and TacticalGrid", async t => {
  const {sourceActor, targetActor, targetSource, sourceBase, targetBase, targetToken, action, game} =
    syntheticRuntimeFixture(t, undefined, {targetHealth: 30});
  assert.deepEqual(targetSource.resources.health, {base: 30, bonus: 0, value: 30, max: 10});
  assert.equal(targetActor.system.resources.health.max, 30);
  const persistencePort = createTestDocumentPersistenceAdapter();

  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gmTransport = hub.createEndpoint({userId: "gm-a"});
  const playerTransport = hub.createEndpoint({userId: "player-a"});

  const gm = createMultiplayerActionCoordinator({
    userId: "gm-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: gmTransport,
    // The GM's authoritative resolver is the REAL production intent translator - no hand-built
    // spatial, targeting, attack, or defense options.
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent, senderUserId: envelope.senderUserId, game, persistencePort})
  });
  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: playerTransport,
    // Every real Foundry client (GM or player) registers the same digital roll provider; the
    // attacking player answers their own attack-roll pending request.
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]
  });
  gm.register();
  player.register();

  // The client-side intent is built the same way the real Item#use() would build it.
  const built = buildFoundryActionUseIntent({
    actor: sourceActor,
    action,
    game: {user: {targets: new Set([{document: targetToken}])}}
  });
  assert.equal(built.ok, true);

  const declared = await player.declareActionIntent(built.intent);
  assert.equal(declared.ok, true);
  assert.equal(declared.authorityUserId, "gm-a");

  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.ok(record.options.context.spatial, "The production multiplayer entry point must reach a real TacticalGrid spatial context.");
  assert.equal(record.options.context.spatial.sourceFootprint.fields.length >= 1, true);
  assert.equal(record.options.attack.modifierTotal, 4);
  assert.equal(record.state.results.attackResolution.results[0].defense.value, 14);
  assert.deepEqual(inspectResolution(record).rolls[0].parts, [{name: "WILDPATH.REASONS.Other", value: "+4"}], "the real record says what the bonus is made of");
  assert.equal(record.state.results.attackResolution.hits.length, 1);
  assert.equal(isPlainSerializableData(sourceActor.system), false);
  assert.equal(isPlainSerializableData(targetActor.system), false);
  assert.equal(isPlainSerializableData(record.state.input.actorSystem), true);
  assert.equal(isPlainSerializableData(record.state.input.durability.targetSystems), true);
  assert.equal(validateResolutionStateSerializable(record.state).ok, true);
  assert.equal(record.options.targetActors[targetActor.uuid], targetActor);
  assert.deepEqual(record.state.input.durability.targetSystems[targetActor.uuid].resources.health,
    {base: 30, bonus: 0, value: 30, max: 30});
  const damage = record.state.results.damageResolution.results[0];
  assert.equal(damage.total, 6);
  assert.equal(damage.byDamageType.slashing, 6);
  const durability = record.state.mutationPlans.find(p => p.type === "durabilityDamage").plan;
  assert.equal(durability.from, 30);
  assert.equal(durability.to, 24);
  assert.equal(durability.max, 30);
  assert.equal(durability.amount, 6);
  assert.equal(durability.appliedAmount, 6);
  assert.equal(durability.overflow, 0);
  const payment = record.state.mutationPlans.find(p => p.type === "resourcePayment").plan;
  assert.deepEqual(payment.updates, {"system.resources.action.value": 0});
  assert.equal(payment.payments[0].from, 1);
  assert.equal(payment.payments[0].to, 0);
  assert.equal(payment.payments[0].amount, 1);
  assert.equal(record.state.completedStageIds.includes("action.damage"), true);
  assert.equal(record.state.completedStageIds.includes("action.payment"), true);
  assert.equal(record.state.completedStageIds.includes("action.ready-to-commit"), true);
  assert.equal(record.state.completedStageIds.includes("action.commit"), true);
  assert.equal(record.state.completedStageIds.includes("action.finalization"), true);
  assert.equal(record.state.results.actionResult.steps.findLast(s => s.data?.transaction).data.transaction.ok, true);

  assert.equal(targetActor.system.resources.health.value, 24);
  assert.equal(targetSource.resources.health.max, 10, "The raw maximum stays intentionally stale");
  assert.equal(sourceActor.system.resources.action.value, 0);
  assert.equal(sourceBase.system.resources.action.value, 0);
  assert.equal(targetBase.system.resources.health.value, 99);
  assert.deepEqual(targetBase.sourceSnapshotCalls, []);
  assert.deepEqual(persistencePort.operations.filter(o => o.type === "updateActor").map(o => o.actorRef).sort(),
    [sourceActor.uuid, targetActor.uuid].sort());

  const result = player.getResult(declared.resolutionId);
  assert.equal(result.status, RESOLUTION_STATE_STATUS.COMPLETED);
});

test("a completed Action is published once with the initiator's message mode; a failing publisher changes nothing", async t => {
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, undefined, {targetHealth: 30});
  const persistencePort = createTestDocumentPersistenceAdapter();
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const published = [];
  const gm = createMultiplayerActionCoordinator({
    userId: "gm-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}),
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent, senderUserId: envelope.senderUserId, game, persistencePort}),
    publishResult: entry => {
      published.push(entry);
      throw new Error("chat is unavailable");
    },
    logger: {warn: () => {}}
  });
  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"}),
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]
  });
  gm.register();
  player.register();

  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {
    user: {targets: new Set([{document: targetToken}])},
    settings: {get: (namespace, key) => (namespace === "core" && key === "messageMode" ? "ic" : undefined)}
  }});
  assert.equal(built.intent.messageMode, "ic");
  const declared = await player.declareActionIntent(built.intent);
  assert.equal(declared.ok, true);
  assert.equal(gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(player.getResult(declared.resolutionId).status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(targetActor.system.resources.health.value, 24, "a failing publisher neither blocks nor undoes the commit");

  assert.equal(published.length, 1);
  const [entry] = published;
  assert.equal(entry.resolutionId, declared.resolutionId);
  assert.equal(entry.initiatorUserId, "player-a");
  assert.equal(entry.messageMode, "ic");
  assert.equal(entry.action?.id, action.id);
  assert.equal(entry.result.disclosure, "BROADCAST_SAFE");
  const attackRoll = entry.result.rolls.find(roll => roll.type === "attack-roll");
  assert.deepEqual([attackRoll?.visibility, attackRoll?.total], ["public", 22], "an in-character mode publishes the attack roll");
  assert.equal(entry.result.committedMutations, undefined, "the publisher sees only the public projection");
});

test("a save is routed to the Player who owns the target Token, not to the GM fallback", async t => {
  const saveDefinition = {schemaVersion: 1, id: "action:routed-save", label: "Routed save",
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "fortitude", dc: {value: 100}},
    damage: [{id: "venom", expression: {type: "constant", value: 4}, damageType: "poison",
      saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, saveDefinition, {targetHealth: 30});
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({
    userId: "gm-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}),
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game, persistencePort: createTestDocumentPersistenceAdapter()})
  });
  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"}),
    rollProviders: [createTestRollProvider({result: {natural: 3, total: 3}})]
  });
  gm.register();
  player.register();
  // The GM acts; the target is a synthetic Token Actor owned by player-a, identified by its Token in the save.
  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  const declared = await gm.declareActionIntent(built.intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const record = gm.getRecord(declared.resolutionId);
  const save = [...record.requestExpectations.values()].find(entry => entry.request?.payload?.rollRequest?.type === "saving-throw");
  assert.equal(save?.expectedUserId, "player-a", "the target's owner rolls the save");
  assert.equal(save?.chooser?.fallback, undefined, "no GM fallback");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(targetActor.system.resources.health.value, 26);
});

test("a save waiting on a Player who disconnects goes to the GM instead of hanging", async t => {
  const saveDefinition = {schemaVersion: 1, id: "action:routed-save", label: "Routed save",
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "fortitude", dc: {value: 100}},
    damage: [{id: "venom", expression: {type: "constant", value: 4}, damageType: "poison",
      saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, saveDefinition, {targetHealth: 30});
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), rollProviders: [createTestRollProvider({result: {natural: 5, total: 5}})],
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game, persistencePort: createTestDocumentPersistenceAdapter()})});
  gm.register();
  // The Player's client receives the request but never answers it.
  const silent = hub.createEndpoint({userId: "player-a"});
  silent.register(() => ({ok: true}));
  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  const declared = await gm.declareActionIntent(built.intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL, "the save waits on the target's Player");
  hub.setActive("player-a", false);
  await gm.releaseRequestsOf("player-a");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(targetActor.system.resources.health.value, 26, "the GM rolled the save; it failed against DC 100");
  // Back online, the Player's answer for a resolution the GM no longer has is refused back to them, not dropped.
  hub.setActive("player-a", true);
  const errors = [];
  silent.register(envelope => { errors.push(envelope); return {ok: true}; });
  await silent.send(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: "player-a",
    recipientUserId: "gm-a", resolutionId: "resolution:gone", requestId: "request:gone", payload: {response: {value: {}}}}));
  assert.equal(errors.find(envelope => envelope.messageType === "RESOLUTION_ERROR")?.payload?.code, "RESOLUTION_NOT_FOUND");
});

test("a save released from a Player who left can be passed back once they return; a stale or repeated answer is refused", async t => {
  const saveDefinition = {schemaVersion: 1, id: "action:routed-save", label: "Routed save",
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "fortitude", dc: {value: 100}},
    damage: [{id: "venom", expression: {type: "constant", value: 4}, damageType: "poison",
      saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, saveDefinition, {targetHealth: 30});
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  // The GM's prompt presses Pass back: at once (the Player still away), then once the Player is back.
  const asked = [];
  let reopen = null;
  const passedBack = request => ({ok: false, status: "failure", code: "REQUEST_PASSED_BACK", requestId: request.id,
    resolutionId: request.resolutionId});
  const answers = [passedBack, request => new Promise(resolve => { reopen = () => resolve(passedBack(request)); })];
  const gmDialog = {id: "gm-dialog", type: "test", label: "GM dialog", canHandle: () => true,
    request: async (request, context) => { asked.push(context.passBackUserId); return answers.shift()(request); }};
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), promptPorts: [gmDialog],
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game, persistencePort: createTestDocumentPersistenceAdapter()})});
  gm.register();
  const received = [];
  const away = hub.createEndpoint({userId: "player-a"});
  away.register(envelope => { received.push(envelope); return {ok: true}; });
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: away, rollProviders: [createTestRollProvider({result: {natural: 3, total: 3}})]});
  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  const declared = await gm.declareActionIntent(built.intent);
  const record = gm.getRecord(declared.resolutionId);
  const requests = () => received.filter(envelope => envelope.messageType === "PENDING_REQUEST");
  assert.equal(requests().length, 1, "the save waits on the target's Player");

  // They leave: the save is released to the GM, as before, and the GM's prompt knows whose it was.
  hub.setActive("player-a", false);
  const releasing = gm.releaseRequestsOf("player-a");
  for ( let tick = 0; (tick < 50) && !reopen; tick++ ) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(asked, ["player-a", "player-a"], "passed back while still away, it comes back to the GM");
  assert.equal(requests().length, 1, "nothing is sent to a Player who is away");
  assert.deepEqual(gm.waitingRequests(), [], "the GM's own prompt is not waiting on anyone else");

  // Back online: passed back, the same request goes to them again and leaves the GM.
  hub.setActive("player-a", true);
  reopen();
  await releasing;
  const [first, again] = requests();
  assert.equal(again?.requestId, first.requestId, "re-sent to the Player");
  assert.deepEqual(gm.waitingRequests().map(entry => entry.userId), ["player-a"]);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);

  // The GM's answer now is stale: refused, as the Player is the expected chooser.
  const stale = await gm.handleEnvelope(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: "gm-a",
    recipientUserId: "gm-a", resolutionId: again.resolutionId, requestId: again.requestId,
    payload: {response: {resolutionId: again.resolutionId, requestId: again.requestId, type: "roll", value: {natural: 20, total: 20}}}}));
  assert.equal(stale.code, "WRONG_USER");
  assert.equal(targetActor.system.resources.health.value, 30);

  // The Player's answer is the first accepted one; a repeat of it changes nothing.
  await player.handleEnvelope(again);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(targetActor.system.resources.health.value, 26, "the Player's 3 failed against DC 100");
  const repeated = await gm.handleEnvelope(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: "player-a",
    recipientUserId: "gm-a", resolutionId: again.resolutionId, requestId: again.requestId,
    payload: {response: {resolutionId: again.resolutionId, requestId: again.requestId, type: "roll", value: {natural: 1, total: 1}}}}));
  assert.equal(repeated.duplicate, true);
  assert.equal(targetActor.system.resources.health.value, 26);
});

test("a Player whose client is ready again gets what it waits on; one passed back who leaves again is released to the GM", async t => {
  const saveDefinition = {schemaVersion: 1, id: "action:routed-save", label: "Routed save",
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "fortitude", dc: {value: 100}},
    damage: [{id: "venom", expression: {type: "constant", value: 4}, damageType: "poison",
      saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, saveDefinition, {targetHealth: 30});
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  // The GM's prompt: first it passes the save back (the Player is back), then it answers the save itself.
  const asked = [];
  const answers = [request => ({ok: false, status: "failure", code: "REQUEST_PASSED_BACK", requestId: request.id,
    resolutionId: request.resolutionId}), request => ({ok: true, response: {resolutionId: request.resolutionId, requestId: request.id,
    type: request.type, value: {natural: 2, total: 2}}})];
  const gmDialog = {id: "gm-dialog", type: "test", label: "GM dialog", canHandle: () => true,
    request: async (request, context) => { asked.push(context.passBackUserId); return answers.shift()(request); }};
  const ready = [];
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), promptPorts: [gmDialog], onClientReady: userId => ready.push(userId),
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game, persistencePort: createTestDocumentPersistenceAdapter()})});
  gm.register();
  const received = [];
  const endpoint = hub.createEndpoint({userId: "player-a"});
  endpoint.register(envelope => { received.push(envelope); return {ok: true}; });
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: endpoint});
  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  const declared = await gm.declareActionIntent(built.intent);
  const record = gm.getRecord(declared.resolutionId);
  const requests = () => received.filter(envelope => envelope.messageType === "PENDING_REQUEST");
  assert.equal(requests().length, 1);

  // The Player's page reloads: Foundry calls them connected before WildPath listens, so the save sent then is lost. Their
  // client's CLIENT_READY has the GM send it again, and lets the GM's prompts pass back to them.
  assert.equal((await player.announceReady()).ok, true);
  assert.deepEqual(ready, ["player-a"]);
  assert.equal(requests().length, 2, "sent again once their client listens");
  assert.equal(requests()[1].requestId, requests()[0].requestId);
  assert.deepEqual(gm.waitingRequests().map(entry => entry.userId), ["player-a"]);

  // They leave: released to the GM, who passes it back (they are back at once); they leave again before answering: it is
  // released to the GM again, whose prompt knows whose it was, and the GM's answer completes the Action.
  hub.setActive("player-a", false);
  const releasing = gm.releaseRequestsOf("player-a");
  hub.setActive("player-a", true);
  await releasing;
  assert.equal(requests().length, 3, "passed back: sent to the Player");
  hub.setActive("player-a", false);
  await gm.releaseRequestsOf("player-a");
  assert.deepEqual(asked, ["player-a", "player-a"], "released again, the GM's prompt can still pass it back");
  assert.equal(requests().length, 3, "nothing more sent to a Player who is away");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(targetActor.system.resources.health.value, 26, "the GM's 2 failed against DC 100");
});

test("the GM answers a save a connected Player leaves waiting; the Player is told, and a late answer is refused", async t => {
  const saveDefinition = {schemaVersion: 1, id: "action:routed-save", label: "Routed save",
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "fortitude", dc: {value: 100}},
    damage: [{id: "venom", expression: {type: "constant", value: 4}, damageType: "poison",
      saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, saveDefinition, {targetHealth: 30});
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), rollProviders: [createTestRollProvider({result: {natural: 5, total: 5}})],
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game, persistencePort: createTestDocumentPersistenceAdapter()})});
  gm.register();
  // The Player stays connected but never answers.
  const received = [];
  const away = hub.createEndpoint({userId: "player-a"});
  away.register(envelope => { received.push(envelope); return {ok: true}; });
  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  const declared = await gm.declareActionIntent(built.intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);
  const [waiting] = gm.waitingRequests();
  assert.deepEqual([waiting.resolutionId, waiting.userId, waiting.type], [declared.resolutionId, "player-a", "roll"]);
  const request = received.find(envelope => envelope.messageType === "PENDING_REQUEST");

  await gm.answerForUsers(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(targetActor.system.resources.health.value, 26, "the GM rolled the save; it failed against DC 100");
  assert.deepEqual(gm.waitingRequests(), []);
  const told = received.find(envelope => envelope.messageType === "RESOLUTION_ERROR");
  assert.deepEqual([told?.payload?.code, told?.requestId], ["REQUEST_ANSWERED_BY_GM", request.requestId]);
  // The Player's answer, arriving after the GM's, changes nothing.
  await away.send(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: "player-a", recipientUserId: "gm-a",
    resolutionId: request.resolutionId, requestId: request.requestId,
    payload: {response: {resolutionId: request.resolutionId, requestId: request.requestId, type: "roll", value: {natural: 20, total: 20}}}}));
  assert.equal(targetActor.system.resources.health.value, 26);
  assert.equal((await gm.answerForUsers(declared.resolutionId)).ok, false, "nothing is left to answer");
});

/** A GM and a Player, the Player's client wired by `player`; the save of `saveDefinition` waits on the Player. */
function strandedSaveFixture(t, {player=null, planResolution=undefined, afterCompleted=undefined, onWaiting=null, targeting={},
  transport=endpoint => endpoint, activeGMUserId="gm-a"}={}) {
  const saveDefinition = {schemaVersion: 1, id: "action:routed-save", label: "Routed save",
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1, ...targeting},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "fortitude", dc: {value: 100}},
    damage: [{id: "venom", expression: {type: "constant", value: 4}, damageType: "poison",
      saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const fixture = syntheticRuntimeFixture(t, saveDefinition, {targetHealth: 30});
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId,
    transport: transport(hub.createEndpoint({userId: "gm-a"})), rollProviders: [createTestRollProvider({result: {natural: 5, total: 5}})],
    logger: {error() {}, warn() {}}, onWaiting, ...(planResolution ? {planResolution} : {}), ...(afterCompleted ? {afterCompleted} : {}),
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game: fixture.game, persistencePort: createTestDocumentPersistenceAdapter()})});
  gm.register();
  const received = [];
  if ( player ) player(hub, received);
  else {
    const away = hub.createEndpoint({userId: "player-a"});
    away.register(envelope => { received.push(envelope); return {ok: true}; });
  }
  const declare = () => gm.declareActionIntent(buildFoundryActionUseIntent({actor: fixture.sourceActor, action: fixture.action,
    game: {user: {targets: new Set([{document: fixture.targetToken}])}}}).intent);
  return {...fixture, hub, gm, received, declare};
}

/** A GM's transport whose first request to each user of `held` waits for `settle[userId](result)`, as a query to a loading page does. */
function holdingTransport(held, settle) {
  return endpoint => Object.assign(Object.create(endpoint), {send: envelope => {
    const userId = envelope.recipientUserId;
    if ( (envelope.messageType !== "PENDING_REQUEST") || !held.delete(userId) ) return endpoint.send(envelope);
    return new Promise(resolve => { settle[userId] = resolve; });
  }});
}
const settled = () => new Promise(resolve => { setImmediate(resolve); });
const TIMED_OUT = Object.freeze({ok: false, code: "TARGETED_TRANSPORT_TIMEOUT", reason: "The query timed out."});

test("a request a loading Player never got does not cancel the Action once it was sent again, nor while they still load", async t => {
  for ( const first of ["ready", "timeout"] ) {
    const settle = {};
    const {gm, received, declare, targetActor} = strandedSaveFixture(t, {transport: holdingTransport(new Set(["player-a"]), settle)});
    const declaring = declare();
    await settled();
    const [record] = gm.records.values();
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);
    assert.equal(received.length, 0, "lost: their client does not listen yet");
    const ready = () => gm.handleEnvelope(createResolutionSocketEnvelope({messageType: "CLIENT_READY", senderUserId: "player-a",
      recipientUserId: "gm-a", resolutionId: "client-ready:player-a:1", payload: {}}));
    const timeout = async () => { settle["player-a"](TIMED_OUT); await declaring; };
    for ( const step of (first === "ready") ? [ready, timeout] : [timeout, ready] ) {
      await step();
      assert.equal(record.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL, `${first} first: still waiting for the save`);
    }
    const [request] = received.filter(envelope => envelope.messageType === "PENDING_REQUEST");
    await gm.handleEnvelope(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: "player-a",
      recipientUserId: "gm-a", resolutionId: request.resolutionId, requestId: request.requestId,
      payload: {response: {resolutionId: request.resolutionId, requestId: request.requestId, type: "roll", value: {natural: 1, total: 1}}}}));
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
    assert.equal(targetActor.system.resources.health.value, 26, "the failed save's damage lands");
  }
});

test("a request that can't be sent: a Player who left has the GM answer it, a refused one still ends the Action", async t => {
  const sent = async (result, left) => {
    const settle = {};
    const {gm, hub, declare, targetActor} = strandedSaveFixture(t, {transport: holdingTransport(new Set(["player-a"]), settle)});
    const declaring = declare();
    await settled();
    if ( left ) hub.setActive("player-a", false);
    settle["player-a"](result);
    await declaring;
    const [record] = gm.records.values();
    return [record.state.status, targetActor.system.resources.health.value];
  };
  for ( const left of [TIMED_OUT, {ok: false, code: "TARGETED_RECIPIENT_UNAVAILABLE"}] ) {
    assert.deepEqual(await sent(left, true), [RESOLUTION_STATE_STATUS.COMPLETED, 26], "the GM's 5 failed against DC 100");
  }
  for ( const code of ["TARGETED_TRANSPORT_FORBIDDEN", "TARGETED_TRANSPORT_REJECTED"] ) {
    assert.deepEqual(await sent({ok: false, code}, false), [RESOLUTION_STATE_STATUS.CANCELLED, 30], code);
  }
});

test("one Player still loading holds up neither another Player's save nor the GM's own", async t => {
  const settle = {};
  const {gm, hub, scene, sourceActor, action, targetToken} = strandedSaveFixture(t, {targeting: {type: "multiple", count: 3},
    transport: holdingTransport(new Set(["player-a"]), settle)});
  const tokens = [["mia", "player-b", 1], ["ogre", null, 2]].map(([id, owner, row]) => {
    const actor = withFoundryActorSystem(fakeActor(id, {system: targetActorSystem(20, 20), owners: owner ? [owner] : []}));
    const token = fakeTokenDocument({id: `${id}-token`, actor, scene, offset: {i: row - 1, j: 1}});
    Object.assign(actor, {uuid: `${token.uuid}.Actor.${id}`, isToken: true, token, tokens: [token]});
    scene.tokens.push(token);
    return token;
  });
  const found = globalThis.fromUuid;
  globalThis.fromUuid = async ref => tokens.map(token => token.actor).find(actor => actor.uuid === ref) ?? found(ref);
  hub.setActive("player-b", true);
  const mia = createMultiplayerActionCoordinator({userId: "player-b", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-b"}), rollProviders: [createTestRollProvider({result: {natural: 3, total: 3}})]});
  mia.register();
  const declaring = gm.declareActionIntent(buildFoundryActionUseIntent({actor: sourceActor, action,
    game: {user: {targets: new Set([targetToken, ...tokens].map(document => ({document})))}}}).intent);
  for ( let turn = 0; turn < 5; turn++ ) await settled();
  assert.deepEqual(gm.waitingRequests().map(entry => entry.userId), ["player-a"], "the other two saves are in");
  settle["player-a"](TIMED_OUT);
  const {resolutionId} = await declaring;
  await gm.answerForUsers(resolutionId);
  assert.equal(gm.getRecord(resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(tokens.map(token => token.actor.system.resources.health.value), [16, 16], "neither answer was lost to the other");
});

test("the GM is told once whom an Action waits on; not once it was answered, released or cancelled", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const told = [];
  const waiting = () => strandedSaveFixture(t, {onWaiting: userIds => told.push(userIds)});
  const unanswered = waiting();
  const {resolutionId} = await unanswered.declare();
  t.mock.timers.tick(WAITING_NOTICE_MS - 1);
  assert.deepEqual(told, [], "a player gets time to answer");
  t.mock.timers.tick(1);
  t.mock.timers.tick(WAITING_NOTICE_MS * 5);
  assert.deepEqual(told, [["player-a"]]);
  assert.equal(unanswered.gm.getRecord(resolutionId).state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL, "nothing times out");

  for ( const end of ["answerForUsers", "cancelResolution"] ) {
    const {gm, declare} = waiting();
    await gm[end]((await declare()).resolutionId);
  }
  const released = waiting();
  await released.declare();
  released.hub.setActive("player-a", false);
  await released.gm.releaseRequestsOf("player-a");
  const answered = waiting();
  const declared = await answered.declare();
  const request = answered.received.find(envelope => envelope.messageType === "PENDING_REQUEST");
  await answered.gm.handleEnvelope(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: "player-a",
    recipientUserId: "gm-a", resolutionId: request.resolutionId, requestId: request.requestId,
    payload: {response: {resolutionId: request.resolutionId, requestId: request.requestId, type: "roll", value: {natural: 1, total: 1}}}}));
  assert.equal(answered.gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  t.mock.timers.tick(WAITING_NOTICE_MS);
  assert.equal(told.length, 1, "no notice for a request that no longer waits");
});

test("the GM cancels an Action a Player's client left waiting: nothing applies, the prompt is withdrawn, the creature acts again", async t => {
  const {gm, received, declare, targetActor} = strandedSaveFixture(t);
  const declared = await declare();
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);
  assert.equal((await declare()).ok, true, "the second intent is sent");
  assert.equal(gm.errors.at(-1)?.error?.reason, "This creature is still resolving another Action.");
  const request = received.find(envelope => envelope.messageType === "PENDING_REQUEST");

  const cancelled = await gm.cancelResolution(declared.resolutionId);
  assert.equal(cancelled.code, "RESOLUTION_CANCELLED_BY_GM");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.equal(targetActor.system.resources.health.value, 30, "nothing applied");
  assert.deepEqual(gm.waitingRequests(), []);
  const withdrawn = received.find(envelope => (envelope.messageType === "RESOLUTION_ERROR") && envelope.requestId);
  assert.deepEqual([withdrawn?.payload?.code, withdrawn?.requestId], ["RESOLUTION_CANCELLED_BY_GM", request.requestId]);
  assert.equal((await gm.cancelResolution(declared.resolutionId)).ok, false, "an ended resolution is not cancelled twice");
  // The Player's late answer changes nothing.
  await gm.handleEnvelope(createResolutionSocketEnvelope({messageType: "REQUEST_RESPONSE", senderUserId: "player-a",
    recipientUserId: "gm-a", resolutionId: request.resolutionId, requestId: request.requestId,
    payload: {response: {resolutionId: request.resolutionId, requestId: request.requestId, type: "roll", value: {natural: 1, total: 1}}}}));
  assert.equal(targetActor.system.resources.health.value, 30);

  const again = await declare();
  assert.equal(gm.getRecord(again.resolutionId)?.state?.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL, "the creature can act again");
});

/** The target's Player (player-a) with a roll prompt that stays open until told to close, and the attacker's (player-b). */
function waitingTable(t, options={}) {
  const told = {};
  const open = new Map();
  let activeGM = "gm-a";
  const fixture = strandedSaveFixture(t, {...options, activeGMUserId: () => activeGM, player: hub => {
    for ( const userId of ["player-a", "player-b"] ) {
      hub.setActive(userId, true);
      told[userId] = [];
      told[`${userId}:client`] = createMultiplayerActionCoordinator({userId, users: () => hub.userDirectory(), activeGMUserId: () => activeGM,
        transport: hub.createEndpoint({userId}), promptPorts: [{id: "roll", type: "test", label: "Roll", canHandle: () => true,
          request: request => new Promise(resolve => { open.set(request.id, resolve); })}],
        // The runtime's notify closes a withdrawn request's prompt, which then answers as cancelled.
        notify: event => {
          if ( !event.error ) return;
          told[userId].push(event.error.code);
          for ( const {requestId} of event.error.requests ?? [event.envelope] ) open.get(requestId)?.({ok: false, status: "cancelled",
            code: "PROMPT_CANCELLED", requestId});
        }});
      told[`${userId}:client`].register();
    }
  }});
  fixture.sourceActor.testUserPermission = user => (user?.isGM === true) || (user?.id === "player-b");
  const attack = () => told["player-b:client"].declareActionIntent(buildFoundryActionUseIntent({actor: fixture.sourceActor,
    action: fixture.action, game: {user: {targets: new Set([{document: fixture.targetToken}])}}}).intent);
  return {...fixture, told, open, attack, becomes: userId => { activeGM = userId; }};
}

test("a GM's return closes the prompts their page left open and tells both Players once; a first login says nothing", async t => {
  const {gm, hub, told, open, attack, targetActor} = waitingTable(t);
  await gm.announceReady();
  assert.deepEqual([told["player-a"], told["player-b"]], [[], []], "nothing waited");

  void attack();
  for ( let turn = 0; turn < 5; turn++ ) await settled();
  assert.equal(open.size, 1, "the target's Player is asked for the save");
  const gmNotices = [];
  const page = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), notify: event => gmNotices.push(event)});
  page.register();
  for ( let times = 0; times < 2; times++ ) {
    assert.equal((await page.announceReady()).ok, true);
    for ( let turn = 0; turn < 3; turn++ ) await settled();
    assert.deepEqual([told["player-a"], told["player-b"]], [["AUTHORITY_RESTARTED"], ["AUTHORITY_RESTARTED"]]);
  }
  assert.deepEqual(gmNotices, [], "the closed prompt is no error on the GM's new page");
  assert.equal(targetActor.system.resources.health.value, 30);
});

test("a finished or refused Action is not told as gone when the GM reloads later", async t => {
  const {gm, told, attack} = waitingTable(t);
  void attack();
  for ( let turn = 0; turn < 5; turn++ ) await settled();
  void attack();
  for ( let turn = 0; turn < 5; turn++ ) await settled();
  assert.deepEqual(told["player-b"], ["ACTION_INTENT_REJECTED"], "still resolving the first");
  const [record] = gm.records.values();
  await gm.answerForUsers(record.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  await gm.announceReady();
  assert.deepEqual([told["player-a"], told["player-b"]], [["REQUEST_ANSWERED_BY_GM"], ["ACTION_INTENT_REJECTED"]]);
});

test("another GM who takes over cancels what the first one's client runs, tells both Players and spends nothing", async t => {
  const {gm, hub, told, attack, becomes, targetActor, sourceActor} = waitingTable(t);
  const action = sourceActor.system.resources.action.value;
  void attack();
  for ( let turn = 0; turn < 5; turn++ ) await settled();
  const [record] = gm.records.values();
  hub.setActive("player-c", true);
  assert.deepEqual(await gm.yieldAuthority(), [], "a Player's login changes nothing");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL);

  hub.users.set("gm-b", {id: "gm-b", active: true, isGM: true});
  becomes("gm-b");
  await gm.yieldAuthority();
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.deepEqual([told["player-a"], told["player-b"]], [["RESOLUTION_TAKEN_OVER"], ["RESOLUTION_TAKEN_OVER"]]);
  assert.deepEqual([targetActor.system.resources.health.value, sourceActor.system.resources.action.value], [30, action]);
});

test("a creature's second Action is refused until the first's follow-ups are written, then it acts again", async t => {
  let entered, release;
  const inFollowUp = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const {gm, declare} = strandedSaveFixture(t, {afterCompleted: async () => { entered(); await gate; }});
  const guarded = () => gm.errors.filter(entry => entry?.error?.reason === "This creature is still resolving another Action.").length;
  const declared = await declare();
  const answering = gm.answerForUsers(declared.resolutionId);
  await inFollowUp;
  assert.equal(gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  await declare();
  const refused = guarded();
  assert.ok(refused > 0, "refused while the first's follow-ups are still being written");
  release();
  await answering;
  const again = await declare();
  assert.equal(guarded(), refused, "once they are written, the creature acts again");
  assert.equal(gm.getRecord(again.resolutionId)?.state?.errors?.[0]?.code, "PAYMENT_UNAVAILABLE", "it resolves; its one Action is spent");
});

test("a Player's prompt that throws is reported, and the GM answers that request so the Action goes on", async t => {
  const {gm, declare, targetActor} = strandedSaveFixture(t, {player(hub) {
    const broken = {id: "broken", type: "digital", label: "Broken", canHandle: () => true,
      request: () => { throw new Error("notification failed"); }};
    createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
      transport: hub.createEndpoint({userId: "player-a"}), rollProviders: [broken], logger: {error() {}, warn() {}}}).register();
  }});
  const declared = await declare();
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(targetActor.system.resources.health.value, 26, "the GM rolled the save; it failed against DC 100");
});

test("a cancel while the Action is still being planned sticks: nothing is committed once the plan returns", async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const {gm, declare, sourceActor, targetActor} = strandedSaveFixture(t, {planResolution: async options => {
    calls += 1;
    if ( calls === 1 ) await gate;
    return planStagedActionResolution(options);
  }});
  const spent = () => JSON.stringify(sourceActor.system.resources);
  const before = spent();
  const declaring = declare();
  await new Promise(resolve => setTimeout(resolve, 0));
  const [record] = [...gm.records.values()];
  assert.equal(record.state, null, "still planning");
  assert.deepEqual(gm.waitingRequests(), [], "an unplanned record waits on no one");
  assert.equal((await gm.cancelResolution(record.resolutionId)).code, "RESOLUTION_CANCELLED_BY_GM");
  release();
  await declaring;
  assert.equal(gm.getRecord(record.resolutionId), null);
  assert.equal(record.state, null, "the plan that returned afterwards is dropped");
  assert.equal(targetActor.system.resources.health.value, 30);
  assert.equal(spent(), before, "nothing spent");
  const again = await declare();
  assert.equal(gm.getRecord(again.resolutionId)?.state?.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL, "the creature can act again");
});

test("an error no step expected ends its resolution instead of locking its creature", async t => {
  let calls = 0;
  const {gm, declare} = strandedSaveFixture(t, {planResolution: async options => {
    calls += 1;
    if ( calls === 1 ) throw new Error("planning broke");
    return planStagedActionResolution(options);
  }});
  const first = await declare();
  assert.equal(gm.getRecord(first.resolutionId), null, "a resolution with no state is dropped");
  assert.equal(gm.errors.at(-1)?.error?.reason, "planning broke");
  const again = await declare();
  assert.equal(gm.getRecord(again.resolutionId)?.state?.status, RESOLUTION_STATE_STATUS.AWAITING_ROLL, "the creature can act again");
});

test("a creature's own grants form its damage profile, and nothing granted means no profile", () => {
  const resist = {schemaVersion: 1, id: "hide", type: "GrantResistance", data: {damageTypes: ["slashing"]}};
  const immune = {schemaVersion: 1, id: "ward", type: "GrantImmunity", data: {damageTypes: ["poison"]}};
  const profile = damageProfileFromRuleElements([{ruleElements: [resist]}, {ruleElements: [immune]}]);
  assert.deepEqual(profile.resistances.map(entry => entry.damageTypes), [["slashing"]]);
  assert.deepEqual(profile.immunities.map(entry => entry.damageTypes), [["poison"]]);
  assert.equal(damageProfileFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "m", type: "Modifier",
    data: {selector: "attack", value: 1}}]}]), null);
});

test("a target's granted resistance halves the damage it takes through the production runtime", async t => {
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, undefined, {targetHealth: 30});
  targetActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [
    {schemaVersion: 1, id: "hide", type: "GrantResistance", data: {damageTypes: ["slashing"]}}]}]);
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}),
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game, persistencePort: createTestDocumentPersistenceAdapter()})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(),
    activeGMUserId: "gm-a", transport: hub.createEndpoint({userId: "player-a"}),
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]});
  gm.register();
  player.register();
  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  const declared = await player.declareActionIntent(built.intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(targetActor.system.resources.health.value, 27, "6 slashing, resisted, is 3");
});

test("two unlinked Tokens of one base Actor each take their own hit, never each other's", async t => {
  const definition = {...meleeStrikeDefinition(), targeting: {type: "multiple", required: true, count: 2}};
  const {scene, sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, definition, {targetHealth: 30});
  // A second goblin: the same base Actor id ("target-model"), its own Token, synthetic Actor and AC.
  const secondSource = targetActorSystem(30, 10, {ac: 14});
  Object.assign(secondSource.resources.health, {base: 30, bonus: 0});
  const second = withFoundryActorSystem(fakeActor(targetActor.id, {system: secondSource}));
  second.system.resources.health.max = 30;
  second.toObject = () => ({system: structuredClone(secondSource)});
  const secondToken = fakeTokenDocument({id: "second-token", actor: second, scene, offset: {i: 0, j: 1}});
  Object.assign(second, {uuid: `${secondToken.uuid}.Actor.${second.id}`, isToken: true, token: secondToken, tokens: [secondToken]});
  scene.tokens.push(secondToken);
  const resolveFirst = globalThis.fromUuid;
  globalThis.fromUuid = async ref => (ref === second.uuid ? second : resolveFirst(ref));
  const persistencePort = createTestDocumentPersistenceAdapter();
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}),
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game, persistencePort})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(),
    activeGMUserId: "gm-a", transport: hub.createEndpoint({userId: "player-a"}),
    rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]});
  gm.register();
  player.register();
  const built = buildFoundryActionUseIntent({actor: sourceActor, action,
    game: {user: {targets: new Set([{document: targetToken}, {document: secondToken}])}}});
  const declared = await player.declareActionIntent(built.intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.deepEqual(record.state.results.attackResolution.results.map(entry => entry.defense?.value).sort(), [14, 14],
    "each Token is attacked against its own defense");
  assert.equal(targetActor.system.resources.health.value, 24, "the first goblin takes its own 6");
  assert.equal(second.system.resources.health.value, 24, "the second goblin takes its own 6, not both hits");
});

test("two unlinked Tokens of one base Actor each make their own save, and take its outcome", async t => {
  // Fireball's shape: half damage on a success, a condition on a failure.
  const blast = fortitudeBlast("agility");
  const definition = {...blast, targeting: {type: "multiple", required: true, count: 2},
    damage: blast.damage.map(entry => ({...entry, saveOutcomePolicy: {success: "half", failure: "full"}})),
    effects: [{id: "prone", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]};
  const {scene, sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, definition, {targetHealth: 30});
  const secondSource = targetActorSystem(30, 10, {ac: 14});
  Object.assign(secondSource.resources.health, {base: 30, bonus: 0});
  const second = withFoundryActorSystem(fakeActor(targetActor.id, {system: secondSource}));
  second.system.resources.health.max = 30;
  second.toObject = () => ({system: structuredClone(secondSource)});
  const secondToken = fakeTokenDocument({id: "second-token", actor: second, scene, offset: {i: 0, j: 1}});
  Object.assign(second, {uuid: `${secondToken.uuid}.Actor.${second.id}`, isToken: true, token: secondToken, tokens: [secondToken]});
  scene.tokens.push(secondToken);
  const resolveFirst = globalThis.fromUuid;
  globalThis.fromUuid = async ref => (ref === second.uuid ? second : resolveFirst(ref));
  const built = buildFoundryActionUseIntent({actor: sourceActor, action,
    game: {user: {targets: new Set([{document: targetToken}, {document: secondToken}])}}});
  const resolved = await foundryActionIntentToStagedOptions({intent: built.intent, senderUserId: "player-a", game,
    persistencePort: createTestDocumentPersistenceAdapter()});
  assert.equal(resolved.ok, true, resolved.reason);
  const plan = planStagedActionResolution(resolved.options);
  const answer = (state, natural) => {
    const request = state.pendingRequests[0];
    return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural,
        total: natural + (request.payload.rollRequest.expected?.modifierTotal ?? 0)}}});
  };
  const done = answer(answer(plan.state, 19).state, 2).state;
  const outcomes = done.results.saveResolution.results.map(entry => [entry.target.tokenId, entry.success]);
  assert.deepEqual(outcomes, [[targetToken.id, true], ["second-token", false]], "each goblin saves with its own roll");
  const taken = done.results.damageResolution.results.map(entry => [entry.target.tokenId, entry.total]);
  assert.deepEqual(taken, [[targetToken.id, 2], ["second-token", 4]], "the one that saved takes half, the other all of it");
  const prone = done.results.effectResolution.conditionPlans.map(entry => entry.target?.tokenId);
  assert.deepEqual(prone, ["second-token"], "only the one that failed falls Prone");
});

/** A GM-controlled target whose Token answers "a hit on me" by striking back (authored Trigger RuleElement). */
function counterattackFixture(t, {decision="use", reactor="target", event="attack.hit", natural=null, once=false, rider=null, extra=null,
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
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const offers = [];
  const asked = [];
  const posts = [];
  // The GM rolls the counterattack; its requests are kept for their roll mode.
  const gmRollRequests = [];
  const playerRollRequests = [];
  const playerRolls = provider => ({...provider, execute: request => { playerRollRequests.push(request); return provider.execute(request); }});
  const gmProvider = createTestRollProvider({result: {natural: 15, total: 15}, ...(gmQueue ? {queue: gmQueue} : {})});
  const gmRolls = {...gmProvider, execute: request => { gmRollRequests.push(request); return gmProvider.execute(request); }};
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), publishResult: post => { posts.push(post); },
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
    rollProviders: [gmRolls],
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game, persistencePort})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(),
    activeGMUserId: "gm-a", transport: hub.createEndpoint({userId: "player-a"}),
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
      result: {natural: natural ?? 18, total: 22}}))]});
  gm.register();
  player.register();
  return {...fixture, gm, player, offers, asked, holder, posts, gmRollRequests, playerRollRequests};
}

/** A feature that keeps its creature up at 0 Hit Points (`zeroHp`), or rewards it for dropping another. */
const zeroHpFeature = (name, data) => ({id: name, type: "feature", name, system: {active: true, ruleElements: [{schemaVersion: 1, id: name, type: "Trigger",
  data: {kind: "zero-hp", event: "health.zero", ...data}}]}});

test("a creature a reaction drops to 0 has what keeps it up: a use, a save its controller rolls, a Death Ward", async t => {
  const run = async ({feature=null, ward=null, roll=null}) => {
    const {gm, player, intent, sourceActor, playerRollRequests} = counterattackFixture(t, {gmQueue: [{natural: 15, total: 20}],
      ...(roll ? {queue: [{natural: 18, total: 22}, roll]} : {}), afterChild: ({state}) => { child = state; }});
    let child = null;
    sourceActor.system.resources.health = {value: 3, max: 20};
    sourceActor.system.pools = [{id: "relentless", value: 1, max: 1}];
    if ( feature ) sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([...sourceActor.items.entries(), [feature.id, feature]]);
    if ( ward ) sourceActor.effects = [ward];
    const declared = await player.declareActionIntent(intent);
    assert.equal(gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(gm.errors).slice(0, 1500));
    return {health: sourceActor.system.resources.health.value, uses: sourceActor.system.pools[0].value,
      records: (child.results.zeroHp ?? []).map(({name, kept, effectUuid}) => [name, kept, effectUuid ?? null]), rolls: playerRollRequests.length};
  };
  assert.deepEqual(await run({}), {health: 0, uses: 1, records: [], rolls: 1});
  assert.deepEqual(await run({feature: zeroHpFeature("Relentless", {zeroHp: {mode: "set", hitPoints: 1, pool: "relentless"}})}),
    {health: 1, uses: 0, records: [["Relentless", true, null]], rolls: 1});
  const fortitude = zeroHpFeature("Fortitude", {zeroHp: {mode: "save", ability: "fortitude", dc: {plusDamage: 5}, hitPoints: 1}});
  assert.deepEqual(await run({feature: fortitude, roll: {natural: 19, total: 19}}), {health: 1, uses: 1, records: [["Fortitude", true, null]], rolls: 2});
  assert.deepEqual(await run({feature: fortitude, roll: {natural: 2, total: 2}}), {health: 0, uses: 1, records: [["Fortitude", false, null]], rolls: 2});
  const ward = {uuid: "Effect.ward", name: "Death Ward", system: zeroHpFeature("ward", {zeroHp: {mode: "set", hitPoints: 1}}).system};
  assert.deepEqual(await run({ward}), {health: 1, uses: 1, records: [["Death Ward", true, "Effect.ward"]], rolls: 1}, "ended by endEffectsAfterAction");
});

test("a reaction's damage gives its creature the reward for dropping a hostile one (Dark One's Blessing on a Hellish Rebuke)", async t => {
  const run = async side => {
    let child = null;
    const {player, intent, sourceActor, sourceToken, targetActor} = counterattackFixture(t, {gmQueue: [{natural: 15, total: 20}],
      afterChild: ({state}) => { child = state; }});
    sourceActor.system.resources.health = {value: 3, max: 20};
    sourceToken.disposition = side;
    targetActor.items.push(zeroHpFeature("Blessing", {event: "health.reduced", temporaryHitPoints: {type: "constant", value: 7}, hostileOnly: true}));
    await player.declareActionIntent(intent);
    assert.equal(sourceActor.system.resources.health.value, 0);
    return (child.results.zeroHp ?? []).map(record => record.temporaryHitPoints);
  };
  assert.deepEqual([await run(1), await run(-1)], [[7], []], "a hostile creature, then one of its own side");
});

test("a reaction that used what keeps its target up leaves none for the attack it answers, which still lands", async t => {
  let child = null;
  const {gm, player, intent, targetActor} = counterattackFixture(t, {reactor: "source", afterChild: ({state}) => { child = state; }});
  targetActor.system.resources.health = {value: 5, max: 60};
  targetActor.system.pools = [{id: "relentless", value: 1, max: 1}];
  targetActor.toObject = () => ({system: structuredClone({...targetActor.system})});
  targetActor.items = [zeroHpFeature("Relentless", {zeroHp: {mode: "set", hitPoints: 1, pool: "relentless"}})];
  const declared = await player.declareActionIntent(intent);
  const {state} = gm.getRecord(declared.resolutionId);
  assert.equal(child.results.zeroHp?.[0]?.kept, true, "its extra damage: kept at 1 by its one use");
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors).slice(0, 1500));
  assert.deepEqual([targetActor.system.resources.health.value, targetActor.system.pools[0].value, state.results.zeroHp ?? null], [0, 0, null],
    "then the hit drops it");
});

for ( const decision of ["use", "decline"] ) test(`a counterattack Trigger on the target's Token is offered after the hit and ${decision === "use" ? "strikes the attacker" : "can be declined"}`, async t => {
  const {sourceActor, targetActor, sourceToken, targetToken, gm, player, offers, posts, intent} = counterattackFixture(t, {decision});
  const declared = await player.declareActionIntent(intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const record = gm.getRecord(declared.resolutionId);
  assert.ok(record, JSON.stringify({gm: gm.errors, player: player.errors}).slice(0, 2000));
  const active = record.state.metadata?.activeChildResolution;
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify({errors: record.state.errors,
    pending: record.state.pendingRequests.map(r => [r.id, r.type, r.chooser]), child: active && {status: active.status,
      pending: active.pendingRequests?.map(r => [r.id, r.type, r.chooser, r.authority]), errors: active.errors},
    expectations: [...record.requestExpectations.values()].map(e => [e.request?.id, e.recipientUserIds ?? e.userIds]),
    gmErrors: gm.errors, playerErrors: player.errors}).slice(-2500));
  assert.equal(offers.length, 1, "the GM, who controls the target, was offered the reaction once");
  assert.equal(offers[0].payload.candidates.length, 1);
  assert.equal(targetActor.system.resources.health.value, 24, "the attack's own damage still lands");
  if ( decision === "use" ) {
    assert.equal(sourceActor.system.resources.health.value, 17, "the counterattack hit the attacker for 3");
    assert.equal(targetActor.system.resources.reaction.value, 0, "the target spent its reaction");
    assert.deepEqual(posts.map(post => [post.result.action?.name, post.initiatorUserId, post.messageMode]),
      [["Counterattack", "gm-a", null], ["Runtime Melee Strike", "player-a", null]],
      "the reaction posts its own public card, authored by its controller, before the Action's card");
    assert.deepEqual(posts.map(post => post.result.source?.tokenRef), [targetToken.uuid, sourceToken.uuid],
      "each card knows the Token its Action was used from, so that Token speaks");
    assert.equal(JSON.stringify(posts[0].result).includes('"defense"'), false, "the card sees only the public projection");
  } else {
    assert.equal(sourceActor.system.resources.health.value, 20);
    assert.equal(targetActor.system.resources.reaction.value, 1);
  }
});

test("a hit offer's aimed push (Gathered Swarm, Q56): accepted with a landing, its completed child goes to the push follow-up with it", async t => {
  const swarm = dc => ({id: "swarm", type: "action", name: "Swarm (Push)", system: {active: true,
    definition: {schemaVersion: 1, id: "action:swarm-push", label: "Swarm (Push)", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, save: {ability: "might", dc: {value: dc}}, push: {distance: 15, choose: "space"}},
    ruleElements: [{schemaVersion: 1, id: "swarm", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}}}]}});
  const run = async (dc, point) => {
    const followed = [];
    const {gm, player, offers, intent} = counterattackFixture(t, {reactor: "source", items: [swarm(dc)], point,
      afterChild: ({state}) => { followed.push(state); }});
    const declared = await player.declareActionIntent(intent);
    assert.equal(gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    return {offers, followed};
  };
  const failed = await run(20, {x: 160, y: 10});
  const aim = failed.offers[0].payload.candidates[0].aim;
  assert.deepEqual([aim.tokenId, aim.push, aim.range.type], ["target-token", {distance: 15, choose: "space"}, "special"], "the offer says whom it moves");
  assert.equal(failed.followed.length, 1, "its completed child, once");
  assert.deepEqual(failed.followed[0].input.pushTo, {tokenId: "target-token", x: 160, y: 10});
  assert.equal(failed.followed[0].results.saveResolution.results[0].success, false, "the push follows the child's own save");
  const saved = await run(10, {x: 160, y: 10});
  assert.equal(saved.followed[0].results.saveResolution.results[0].success, true, "a made save: forced movement moves nobody (pushedTargets)");
});

test("a reaction's plain push (Open Hand Technique (Push)) moves the creature that failed its save once the reaction completes, not one that saved", async t => {
  const {createFoundryForcedMovement} = await import("../module/adapters/foundry-v14-forced-movement.mjs");
  const push = dc => ({id: "palm", type: "action", name: "Open Hand (Push)", system: {active: true,
    definition: {schemaVersion: 1, id: "action:palm-push", label: "Open Hand (Push)", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, save: {ability: "might", dc: {value: dc}}, push: {distance: 15}},
    ruleElements: [{schemaVersion: 1, id: "palm", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}}}]}});
  const run = async dc => {
    let fixture = null;
    // As the runtime wires it (afterChildCompleted: the forced-movement adapter on the child's own state).
    const afterChild = async ({state}) => createFoundryForcedMovement({game: {user: {id: "gm-a"}, users: {activeGM: {id: "gm-a"}}},
      fromUuid: () => fixture.sourceToken}).afterResolution({state});
    fixture = counterattackFixture(t, {reactor: "source", items: [push(dc)], afterChild});
    fixture.scene.walls = [];
    for ( const token of fixture.scene.tokens ) Object.assign(token, {updates: [],
      getCenterPoint: (at=token) => ({x: at.x + 25, y: at.y + 25}),
      getSnappedPosition: at => ({x: Math.round(at.x / 50) * 50, y: Math.round(at.y / 50) * 50}),
      getOccupiedGridSpaceOffsets: (at=token) => [{i: Math.floor(at.x / 50), j: Math.floor(at.y / 50)}],
      update: async (data, operation) => { token.updates.push({data, operation}); Object.assign(token, data); }});
    const declared = await fixture.player.declareActionIntent(fixture.intent);
    assert.equal(fixture.gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    return fixture.targetToken.updates;
  };
  assert.deepEqual(await run(20), [{data: {x: 200, y: 0}, operation: {wildpath: {movementKind: "forced"}}}], "failed: pushed 15 feet away");
  assert.deepEqual(await run(10), [], "saved: not moved");
});

test("a reaction's own ends and granting row work on its real child state: its attacker loses the effect, its Trigger's Item goes", async t => {
  const {endEffectsOnTargets} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {applyItemOutcomes} = await import("../module/adapters/foundry-v14-item-outcomes.mjs");
  const gone = [];
  const charm = {id: "charm", type: "gear", name: "Charm", delete: async () => gone.push("charm"), system: {active: true, quantity: 1,
    ruleElements: [{schemaVersion: 1, id: "unveil", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", targetTokenId: "{self}"}, action: {schemaVersion: 1, id: "action:unveil", label: "Unveil", costs: {allOf: []},
        targeting: {type: "single", required: true, count: 1}, range: {type: "special"}, targetChoice: {from: "trigger-source"}, ends: {statuses: ["veiled"]},
        effects: [{id: "spent", type: "item", item: "granting", outcome: "destroy", appliesTo: "source"}]}}}]}};
  const items = Object.assign([charm], {get: id => [charm].find(item => item.id === id) ?? null});
  let fixture = null;
  fixture = counterattackFixture(t, {holderItems: items, afterChild: async ({state, actor}) => {
    const fromUuid = uuid => [fixture.sourceToken, fixture.targetToken].find(token => token.uuid === uuid) ?? null;
    await endEffectsOnTargets({options: {actor}, state}, {fromUuid, game: {}});
    await applyItemOutcomes({options: {actor}, state}, {fromUuid, game: {users: []}});
  }});
  const veil = holder => ({id: `veil-${holder.id}`, name: "Veil", statuses: new Set(["veiled"]), flags: {}});
  for ( const actor of [fixture.sourceActor, fixture.targetActor] ) {
    actor.effects = [veil(actor)];
    actor.deleteEmbeddedDocuments = async (type, ids) => { gone.push(...ids); };
  }
  fixture.scene.tokens.get ??= id => [...fixture.scene.tokens].find(token => token.id === id) ?? null;
  charm.actor = fixture.targetActor;
  const declared = await fixture.player.declareActionIntent(fixture.intent);
  assert.equal(fixture.gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(gone, [`veil-${fixture.sourceActor.id}`, "charm"]);
});

test("a completed reaction ends what its attack, damage and use end, but not what it just gave nor, as a free rider, a bare acts effect", async t => {
  const {endEffectsAfterAction, reactionUsed} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const held = (id, endsWhen) => ({id, name: id, flags: {wildpath: {conditionEffect: {definition: {endsWhen}}}}});
  const run = async options => {
    let fixture = null;
    const used = [];
    fixture = counterattackFixture(t, {...options, afterChild: async ({state}) => {
      used.push(reactionUsed(state));
      await endEffectsAfterAction({state, used: used[0]}, {game: {},
        fromUuid: async uuid => [fixture.sourceToken, fixture.targetToken, fixture.sourceActor, fixture.targetActor].find(entry => entry.uuid === uuid) ?? null});
    }});
    fixture.sourceActor.effects = [held("turned", "damaged"), held("distracted", "attacked"), held("veil", "damages"), held("boon", "acts")];
    fixture.targetActor.effects = [held("unseen", "attacks"), held("hidden", "acts"), held("asleep", "damaged")];
    for ( const actor of [fixture.sourceActor, fixture.targetActor] ) {
      actor.deleteEmbeddedDocuments = async (_type, ids) => { actor.effects = [...actor.effects].filter(effect => !ids.includes(effect.id)); };
    }
    const declared = await fixture.player.declareActionIntent(fixture.intent);
    assert.equal(fixture.gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    return [used, ...[fixture.sourceActor, fixture.targetActor].map(actor => [...actor.effects].map(effect => effect.name))];
  };
  const counter = {id: "counter", type: "action", name: "Counterattack", system: {active: true,
    definition: {schemaVersion: 1, id: "action:counterattack", label: "Counterattack", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
      attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
      damage: [{id: "riposte", expression: {type: "constant", value: 3}, damageType: "slashing", provenance: "weapon-base"}],
      effects: [{id: "stagger", type: "effect", name: "Stagger", endsWhen: "damaged", duration: {rounds: 1}, modifiers: []}]},
    ruleElements: [{schemaVersion: 1, id: "riposte", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", targetTokenId: "{self}"}}}]}};
  assert.deepEqual(await run({holderItems: [counter]}), [[true], ["veil", "boon", "Stagger"], ["asleep"]],
    "the attacker it struck, then the creature that struck");
  assert.deepEqual(await run({reactor: "source"}), [[false], ["turned", "distracted", "boon"], ["unseen", "hidden"]],
    "extra damage on its own hit costs nothing: it dealt damage but was not used");
});

test("an attacker's automatic damage rider spares what another rider on the same hit gave, not what an earlier one did", async t => {
  const {endEffectsAfterAction} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const rider = (id, definition, policy) => ({id, type: "action", name: id, flags: policy ? {wildpath: {reactionPolicy: policy}} : {}, system: {active: true,
    definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, ...definition},
    ruleElements: [{schemaVersion: 1, id, type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {phase: "interrupt", sourceTokenId: "{self}"}}}]}});
  let fixture = null;
  const children = [];
  const ending = state => endEffectsAfterAction({state}, {game: {}, fromUuid: async uuid => [fixture.sourceToken, fixture.targetToken, fixture.sourceActor,
    fixture.targetActor].find(entry => entry.uuid === uuid) ?? null});
  fixture = counterattackFixture(t, {reactor: "source", items: [
    rider("knock", {effects: [{id: "out", type: "effect", name: "Out", endsWhen: "damaged", duration: {rounds: 1}, modifiers: []}]}),
    rider("slaying", {damage: [{id: "force", expression: {type: "constant", value: 4}, damageType: "force", provenance: "additional"}]}, "always")],
  afterChild: async ({state}) => { children.push(state); await ending(state); }});
  const {targetActor} = fixture;
  targetActor.effects = [{id: "earlier", name: "Earlier", flags: {wildpath: {conditionEffect: {definition: {endsWhen: "damaged"}, metadata: {resolutionIds: ["earlier"]}}}}}];
  targetActor.deleteEmbeddedDocuments = async (_type, ids) => { targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id)); };
  const names = () => [...targetActor.effects].map(effect => effect.name);
  const declared = await fixture.player.declareActionIntent(fixture.intent);
  assert.equal(fixture.gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(children.map(state => state.actionDefinition.id), ["action:knock", "action:slaying"]);
  assert.deepEqual(names(), ["Out"]);
  // The same parent, but another hit: another creature's reaction, or an attack of its own (two Opportunity Attacks on one move).
  const slaying = children[1];
  const [out] = targetActor.effects;
  for ( const other of [{...slaying, source: {...slaying.source, tokenId: "other"}}, {...slaying, results: {...slaying.results, attackResolution: {results: []}}}] ) {
    targetActor.effects = [out];
    await ending(other);
    assert.deepEqual(names(), []);
  }
});

test("a reaction's card follows its chooser's message mode", async t => {
  const {gm, player, posts, intent} = counterattackFixture(t, {gmMessageMode: "gm"});
  const declared = await player.declareActionIntent(intent);
  assert.equal(gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(posts.map(post => [post.result.action?.name, post.messageMode]), [["Counterattack", "gm"], ["Runtime Melee Strike", null]],
    "the GM chose the counterattack in GM-only mode; the player's own Action keeps theirs");
  // Live 2026-11-14: a GM-only card showed the GM none of its rolls. Whispered to the GMs alone, it shows them all, and
  // the counterattack's fixed 3 damage as openly as its attack roll (live 9, 4c).
  assert.deepEqual(posts.map(post => [post.result.disclosure, post.result.rolls.map(roll => [roll.type, roll.visibility, roll.total])]),
    [["GM_PRIVATE", [["attack-roll", "gm-only", 15], ["fixed-damage", "gm-only", 3]]], ["BROADCAST_SAFE", []]],
    "the public card keeps public rolls only");
});

test("a counterattack Trigger on a bystander's Token ignores an attack on someone else", async t => {
  const {targetActor, holder, gm, player, offers, intent} = counterattackFixture(t, {reactor: "bystander"});
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.ok(record, JSON.stringify(gm.errors).slice(0, 2000));
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(offers.length, 0, "{self} is the bystander's own Token, not the target's");
  assert.equal(holder.system.resources.reaction.value, 1);
  assert.equal(targetActor.system.resources.health.value, 24);
});

for ( const critical of [false, true] ) test(`a creature's own Trigger answers its own hit (2014 Divine Smite): no Reaction spent, the creature hit takes it${critical ? ", dice doubled on a critical hit" : ""}`, async t => {
  const {sourceActor, targetActor, player, gm, offers, intent, playerRollRequests} = counterattackFixture(t, {reactor: "source",
    natural: critical ? 20 : null});
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.ok(record, JSON.stringify(gm.errors).slice(0, 2000));
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(offers.length, 1, "offered to the attacker's own controller");
  assert.equal(sourceActor.system.resources.reaction.value, 1, "no Reaction spent");
  const smite = playerRollRequests.find(request => request.definition?.dice?.[0]?.id === "smite:die:0");
  assert.equal(smite?.definition.dice[0].number, critical ? 4 : 2);
  assert.equal(targetActor.system.resources.health.value, 15, "the attack's 6 and the smite's 9 both land");
});

/** The 2nd-level cast of a pack spell its creature is offered on its own hit. */
for ( const [file, {critical=false, saves=null, dice=[], damage=0, effects}] of [
  ["searing-smite-damage-j9x93v1oh2zwj000", {dice: ["2d6"], damage: 9, effects: ["Seared"]}],
  ["searing-smite-damage-j9x93v1oh2zwj000", {critical: true, dice: ["4d6"], damage: 9, effects: ["Seared"]}],
  ["shining-smite-phbsplShiningSmi", {dice: ["2d6"], damage: 9, effects: ["Shining"]}],
  ["ensnaring-strike-save-phbsplEnsnaringS", {saves: false, effects: ["WILDPATH.CONDITIONS.Restrained", "Ensnaring Strike (start of turn)"]}],
  ["ensnaring-strike-save-phbsplEnsnaringS", {saves: true, effects: []}]] )
  test(`${file} is cast on its creature's own hit${critical ? ", a critical hit doubling only the hit's dice" : (saves == null) ? "" : `, its save ${saves ? "made" : "failed"}`}`, async t => {
    const spell = {id: "spell", type: "action", ...JSON.parse(readFileSync(`packs/_source/srd-items/${file}.json`, "utf8"))};
    const {sourceActor, targetActor, player, gm, offers, intent, playerRollRequests} = counterattackFixture(t, {reactor: "source", items: [spell],
      natural: critical ? 20 : null, choose: {resourceId: "spell-slot.2"}, gmQueue: [{natural: saves ? 20 : 1, total: saves ? 25 : 2}]});
    Object.assign(sourceActor.system, {spellcasting: {ability: "wits"}, abilities: {wits: {value: 16}}, proficiencyBonus: 2});
    sourceActor.system.pools = [{id: "spell-slot.2", value: 1, max: 1}];
    const declared = await player.declareActionIntent(intent);
    const record = gm.getRecord(declared.resolutionId);
    assert.equal(record?.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify([record?.state.errors, gm.errors]).slice(0, 2000));
    assert.equal(offers.length, 1);
    assert.deepEqual([sourceActor.system.pools[0].value, sourceActor.system.resources.bonus.value, sourceActor.system.resources.reaction.value], [0, 0, 1],
      "its slot and the Bonus Action, no Reaction");
    assert.deepEqual(playerRollRequests.slice(1).map(request => rollFormulaForRequest(request).formula), dice);
    assert.equal(targetActor.system.resources.health.value, 24 - damage);
    const held = [...targetActor.effects ?? []];
    assert.deepEqual(held.map(effect => effect.name), effects);
    // Its later turn damage is 2d6 at this slot, on a critical hit too, against the caster's own DC.
    if ( file.startsWith("searing") ) {
      const [{ruleElements: [burn]}, {metadata: {repeatSave}}] = [held[0].system, held[0].flags.wildpath.conditionEffect];
      const {key, rows} = burn.data.action.damage[0].expression;
      assert.deepEqual([rows[key.value], repeatSave.dc], [{type: "dice", number: 2, faces: 6}, 13]);
    }
    if ( file.startsWith("shining") || (saves === false) ) assert.equal(held[0].flags.wildpath.conditionEffect.concentration?.sourceRef, "token:source-token");
  });

/** An Item of a pack creature. */
const packCreatureItem = (file, name) => {
  const item = JSON.parse(readFileSync(`packs/_source/srd-creatures/${file}.json`, "utf8")).items.find(entry => entry.name === name);
  return {id: item._id, ...item};
};

for ( const natural of [18, 2] ) test(`the Pirate Captain's Rapier gives it Advantage on its next attack roll${natural > 10 ? ", kept through the hit that gave it" : " only on a hit"}`, async t => {
  const {endEffectsWhenAttacked} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const rapier = packCreatureItem("pirate-captain-mmPirateCaptain0", "Rapier");
  // The fixture's own attack stands in for the Rapier's.
  rapier.system.ruleElements.forEach(rule => { delete rule.data.match.tagsAll; });
  const {sourceActor, player, gm, offers, intent, scene} = counterattackFixture(t, {reactor: "source", items: [rapier], natural});
  const declared = await player.declareActionIntent(intent);
  const {state} = gm.getRecord(declared.resolutionId);
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  const held = () => [...sourceActor.effects ?? []];
  if ( natural < 10 ) return assert.equal(held().length, 0, "a miss gives nothing");
  assert.equal(offers.length, 0, "nobody is asked");
  assert.deepEqual(held().map(effect => effect.system.ruleElements[0].data), [{domains: ["attack"], mode: "advantage"}]);
  sourceActor.deleteEmbeddedDocuments = async (_type, ids) => { sourceActor.effects = held().filter(effect => !ids.includes(effect.id)); };
  const fromUuid = async uuid => scene.tokens.find(token => token.uuid === uuid) ?? null;
  await endEffectsWhenAttacked({state}, {fromUuid});
  assert.equal(held().length, 1, "the hit that gave it does not spend it");
  await endEffectsWhenAttacked({state: {...state, id: "resolution:next"}}, {fromUuid});
  assert.equal(held().length, 0, "its next attack does");
});

test("the Mummy Lord's Whirlwind of Sand: +2 AC on itself turns the hit into a miss, and its teleport is then free", async t => {
  const {sourceActor, targetActor, targetSource, holder, player, gm, offers, intent} = counterattackFixture(t, {natural: 10,
    queue: [{natural: 10, total: 14}], holderItems: [packCreatureItem("mummy-lord-mmMummyLord00000", "Whirlwind of Sand")]});
  for ( const system of [targetSource, holder.system] ) system.pools = [{id: "whirlwind-of-sand-teleport", value: 0, max: 1}];
  const armor = () => [...holder.effects].reduce((sum, effect) => sum + effect.system.ruleElements[0].data.value, 0);
  holder.getStatistic = domains => ([domains].flat().includes("defense.ac") ? runtimeStatistic("defense.ac", armor()) : null);
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(offers.length, 1);
  assert.deepEqual([record.state.results.attackResolution.hits.length, targetActor.system.resources.health.value], [0, 30], "14 against AC 16");
  assert.deepEqual([holder.system.resources.reaction.value, holder.system.pools[0].value], [0, 1]);
  assert.equal(armor(), 2);
  assert.equal([...sourceActor.effects].length, 0);
});

test("a dragon's breath's second failed save gives its own condition, saved against at the breath's own DC", async () => {
  const {repeatFailedDefinition} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
  for ( const [file, name, conditionId, duration, again] of [["adult-silver-dragon-mmAdultSilverDra", "Paralyzing Breath", "paralyzed", {value: 1, units: "minutes"}, {timing: "turnEnd", ability: "fortitude", dc: 20}],
    ["adult-brass-dragon-mmAdultBrassDrag", "Sleep Breath (1st Save)", "unconscious", {value: 10, units: "minutes"}, undefined]] ) {
    const {definition} = packCreatureItem(file, name).system;
    assert.equal(definition.effects.length, 1, "one failure: Incapacitated alone");
    const {repeatSave} = definition.effects[0].metadata;
    const given = repeatFailedDefinition({key: "breath", name, failed: repeatSave.failed});
    const {state} = await plannedWithConditions({...given, targeting: {type: "single", required: true, count: 1}});
    const [row] = state.results.effectResolution.conditionPlans;
    assert.deepEqual([row.conditionId, row.mutationPlan.duration, row.mutationPlan.metadata.repeatSave], [conditionId, duration, again]);
  }
});

test("a reaction's rider on the attack it answers (Cunning Strike): a Sneak Attack die forgone, and 1d10 more on its damage roll", async t => {
  const {targetActor, player, gm, offers, intent, playerRollRequests} = counterattackFixture(t, {reactor: "source",
    rider: {forgoDice: {ruleId: "sneak-attack", dice: 1}, damage: [{id: "brutal", expression: {type: "dice", number: 1, faces: 10}}]},
    extra: [{id: "sneak-attack", expression: {type: "dice", number: 3, faces: 6}}],
    queue: [{natural: 18, total: 22}, {total: 9}, {total: 5}, {total: 4}]});
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1);
  const rolled = playerRollRequests.filter(request => request.type === "damage").map(request => request.definition.dice
    .map(die => `${die.number}d${die.faces}`).join("+"));
  assert.deepEqual(rolled, ["2d8", "2d6", "1d10"], "the smite; then 3d6 less one, and the rider's 1d10");
  assert.equal(targetActor.system.resources.health.value, 6, "the smite's 9, the weapon's 6, 5 and 4");
});

test("a forced damage type (a blade that burns) reaches a rider's untyped damage and the Graze its miss deals", async t => {
  for ( const natural of [18, 2] ) {
    const {sourceActor, sourceToken, player, gm, intent} = counterattackFixture(t, {reactor: "source",
      rider: {damage: [{id: "brutal", expression: {type: "dice", number: 1, faces: 10}}]},
      queue: [{natural, total: natural + 4}, {total: 9}, {total: 5}, {total: 4}]});
    sourceActor.getRollOutcomes = domains => (domains.includes("damage.weapon") ? [{outcome: "damage-types", force: true, damageTypes: ["fire"]}] : []);
    const {state} = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
    assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors).slice(0, 1500));
    if ( natural === 18 ) {
      assert.deepEqual([...new Set(state.input.damage.components.map(part => part.damageType))], ["fire"]);
      assert.ok(state.input.damage.components.some(part => part.id === "brutal"));
      continue;
    }
    let graze = null;
    const mastery = createFoundryWeaponMastery({game: {user: {id: "gm-a"}, users: {activeGM: {id: "gm-a"}}}, fromUuid: () => sourceToken,
      coordinator: {}, resolveAction: async options => { graze = options; return {ok: false}; }, logger: {warn() {}}});
    sourceActor.system.abilities = {...sourceActor.system.abilities, might: {value: 16}};
    await mastery.afterResolution({state: {...state, actionDefinition: {...state.actionDefinition, attack: {...state.actionDefinition.attack, mastery: "graze"}}}});
    assert.equal(graze?.action.system.definition.damage[0].damageType, "fire");
  }
});

test("a rider's healing heals the attacker after the stages rebuild its input: Temporary Hit Points equal to the Slashing dealt, and a rolled heal", async t => {
  const {sourceActor, targetActor, player, gm, offers, intent} = counterattackFixture(t, {reactor: "source",
    rider: {healing: [{id: "drain", appliesTo: "source", amount: {damage: ["slashing"]}, healingType: "temporary"},
      {appliesTo: "source", expression: {type: "dice", number: 1, faces: 4}, healingType: "healing"}]},
    queue: [{natural: 18, total: 22}, {total: 9}, {total: 3}]});
  sourceActor.system.resources.health = {value: 10, max: 20, temp: 0};
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1);
  assert.equal(targetActor.system.resources.health.value, 15, "the weapon's 6 and the smite's 9");
  assert.deepEqual([sourceActor.system.resources.health.value, sourceActor.system.resources.health.temp], [13, 6],
    "the 1d4's 3 healed; 6 Temporary Hit Points, the Slashing alone");
});

test("a rider's damage is one hit with its attack's: Resistance halves the type's total, not each part (Q20)", async t => {
  const {targetActor, player, gm, intent} = counterattackFixture(t, {reactor: "source",
    rider: {forgoDice: {ruleId: "sneak-attack", dice: 1}, damage: [{id: "brutal", expression: {type: "dice", number: 1, faces: 10}}]},
    extra: [{id: "sneak-attack", expression: {type: "dice", number: 3, faces: 6}}],
    queue: [{natural: 18, total: 22}, {total: 9}, {total: 5}, {total: 3}]});
  targetActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [
    {schemaVersion: 1, id: "hide", type: "GrantResistance", data: {damageTypes: ["slashing"]}}]}]);
  const declared = await player.declareActionIntent(intent);
  assert.equal(gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(targetActor.system.resources.health.value, 14, "the smite's 9 radiant, and half of 6 + 5 + 3 slashing (7, not 3 + 2 + 1)");
});

test("Brutal Strike: a reckless Strength attack gives up its Advantage for 1d10 more, and a blow follows the hit", async t => {
  const fs = await import("node:fs");
  const pack = name => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith(name))}`, "utf8"));
  const brutal = ["brutal-strike-64ccyd1w6x7hf000", "brutal-strike-forceful-blow", "brutal-strike-hamstring-blow"].map(pack)
    .map(item => ({id: item._id, type: "action", name: item.name, system: item.system}));
  const {sourceActor, player, gm, offers, intent, playerRollRequests} = counterattackFixture(t, {reactor: "source", items: brutal,
    pick: "hamstring", queue: [{natural: 18, total: 22}, {total: 4}]});
  sourceActor.statuses = new Set(["reckless"]);
  sourceActor.getRollModes = domains => (domains.includes("attack") ? [{id: "reckless", mode: "advantage"}] : []);
  sourceActor.system.classes = [{id: "barbarian", level: 9}];
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:srd-brutal-strike"], ["action:srd-brutal-strike-forceful-blow", "action:srd-brutal-strike-hamstring-blow"]]);
  assert.equal(playerRollRequests[0].rollMode, "normal", "its Advantage given up");
  assert.ok(playerRollRequests.some(request => (request.type === "damage") && request.definition.dice.some(die => die.faces === 10)), "1d10 more");
});

test("an injury poison's coat: its next weapon hit offers the poison's save to the creature hit", async t => {
  const fs = await import("node:fs");
  const venom = JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith("serpent-venom"))}`, "utf8"));
  const coat = venom.system.definition.effects[0];
  const {sourceActor, player, gm, offers, intent} = counterattackFixture(t, {reactor: "source", items: [],
    queue: [{natural: 18, total: 22}, {total: 4}], gmQueue: [{natural: 2, total: 2}]});
  sourceActor.effects = [{id: "coat", name: coat.name, disabled: false, system: {ruleElements: coat.ruleElements}, flags: {}}];
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:srd-serpent-venom-use-poison:coat"]], "offered on the weapon hit");
});

test("Cutting Words (Damage): a bard's die comes off another creature's damage roll", async t => {
  const fs = await import("node:fs");
  const words = JSON.parse(fs.readFileSync("packs/_source/srd-items/cutting-words-damage-1lx8h2edtoko0000.json", "utf8"));
  const taken = async decision => {
    const {targetActor, holder, gm, player, offers, intent} = counterattackFixture(t, {reactor: "bystander", decision,
      holderItems: [{id: words._id, type: "action", name: words.name, system: words.system}], gmQueue: [{total: 3}]});
    holder.system.classes = [{id: "bard", level: 10}];
    holder.system.pools = [{id: "bardic-inspiration", value: 2, max: 2}];
    const declared = await player.declareActionIntent(intent);
    assert.equal(gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    return {offered: offers.length, damage: 30 - targetActor.system.resources.health.value};
  };
  const plain = await taken("decline");
  const cut = await taken("use");
  assert.deepEqual([plain.offered, cut.offered], [1, 1], "offered on the hostile attacker's damage roll");
  assert.ok(plain.damage > 3, `the attack deals ${plain.damage}`);
  assert.equal(cut.damage, plain.damage - 3, "the 3 it rolled comes off that damage");
});

test("Cutting Words: a bard's die comes off another creature's hit, which is checked again and misses", async t => {
  const fs = await import("node:fs");
  const words = JSON.parse(fs.readFileSync("packs/_source/srd-items/cutting-words-phbbrdCuttingWor.json", "utf8"));
  const {targetActor, holder, gm, player, offers, intent} = counterattackFixture(t, {reactor: "bystander",
    holderItems: [{id: words._id, type: "action", name: words.name, system: words.system}], gmQueue: [{total: 10}]});
  holder.system.classes = [{id: "bard", level: 10}];
  holder.system.pools = [{id: "bardic-inspiration", value: 2, max: 2}];
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "offered to the bard");
  assert.equal(record.state.results.attackResolution.hits.length, 0, "22 less a d10 of 10: 12 against AC 14");
  assert.equal(targetActor.system.resources.health.value, 30, "no damage");
  assert.equal(holder.system.resources.reaction.value, 0);
  assert.equal(holder.system.pools.find(pool => pool.id === "bardic-inspiration").value, 1);
});

test("two options sharing a once-key with uses 2 (Improved Cunning Strike) are both taken on one hit, one after the other", async t => {
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 1, turn: 0, started: true}};
  t.after(() => { globalThis.game = previous; });
  const option = (id, value) => ({id, type: "action", name: id, system: {active: true,
    definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id, expression: {type: "constant", value}, damageType: "poison", provenance: "spell-base"}]},
    ruleElements: [{schemaVersion: 1, id, type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}, once: "turn", onceKey: "cunning", uses: 2}}]}});
  const {targetActor, player, gm, offers, intent} = counterattackFixture(t, {reactor: "source",
    items: [option("poison", 2), option("trip", 3)], queue: [{natural: 18, total: 22}]});
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:poison", "action:trip"], ["action:trip"]], "the other offered again after the first");
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2 - 3);
});

test("two options sharing a key with uses 2 and no once a turn (Rend Mind's free and paid uses, Q53) are both taken on one hit and recorded nowhere", async t => {
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 1, turn: 0, started: true}};
  t.after(() => { globalThis.game = previous; });
  const option = (id, value) => ({id, type: "action", name: id, system: {active: true,
    definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id, expression: {type: "constant", value}, damageType: "psychic", provenance: "spell-base"}]},
    ruleElements: [{schemaVersion: 1, id, type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}, onceKey: "rend-mind", uses: 2}}]}});
  const {sourceActor, targetActor, player, gm, offers, intent} = counterattackFixture(t, {reactor: "source",
    items: [option("free", 2), option("paid", 3)], queue: [{natural: 18, total: 22}]});
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:free", "action:paid"], ["action:paid"]], "the other offered again after the first");
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2 - 3);
  assert.equal(sourceActor.flags?.wildpath?.onceUsed?.["rend-mind"], undefined, "no once-a-turn record: a later hit offers both again");
});

for ( const decision of ["use", "decline"] ) test(`an effect's retaliation and the attacker's own save, both used at once at no cost, wait for the target's asked reaction (${decision}) and both resolve`, async t => {
  const free = (id, damageType, value) => ({schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "special"},
    targeting: {type: "single", required: true, count: 1},
    damage: [{id, expression: {type: "constant", value}, damageType, provenance: "spell-base"}]});
  const {sourceActor, targetActor, gm, player, offers, intent} = counterattackFixture(t, {decision});
  // Fire Shield's shape: a Trigger with its own Action on the target's effect, used at once (`policy: "always"`).
  targetActor.effects = [{id: "warm-shield", name: "Warm Shield", disabled: false, flags: {}, system: {ruleElements: [{schemaVersion: 1,
    id: "retaliation", type: "Trigger", data: {kind: "reaction", event: "attack.hit", policy: "always",
      match: {phase: "interrupt", targetTokenId: "{self}", tagsAny: ["melee"]}, action: free("flame", "fire", 4)}}]}}];
  // A Ghoul's Claw save's shape: its own hit, used at once.
  const claw = {id: "claw", type: "action", name: "Claw", flags: {wildpath: {reactionPolicy: "always"}}, system: {active: true,
    definition: free("claw", "poison", 2), ruleElements: [{schemaVersion: 1, id: "claw", type: "Trigger", data: {kind: "reaction",
      event: "attack.hit", match: {phase: "interrupt", sourceTokenId: "{self}"}}}]}};
  sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([...sourceActor.items.entries(), ["claw", claw]]);
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)), [["action:counterattack"]],
    "only the Counterattack is asked about, first");
  assert.equal(sourceActor.system.resources.health.value, 20 - 4 - (decision === "use" ? 3 : 0), "the flame burns the attacker");
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2, "the attack and its claw's own damage land");
});

test("two creatures' reactions to one hit: once the bard's Cutting Words leaves it a hit, the target is still asked for its own", async t => {
  const fs = await import("node:fs");
  const words = JSON.parse(fs.readFileSync("packs/_source/srd-items/cutting-words-phbbrdCuttingWor.json", "utf8"));
  const {sourceActor, targetActor, holder, gm, player, offers, intent} = counterattackFixture(t, {reactor: "bystander",
    holderItems: [{id: words._id, type: "action", name: words.name, system: words.system}], gmQueue: [{total: 1}]});
  holder.system.classes = [{id: "bard", level: 10}];
  holder.system.pools = [{id: "bardic-inspiration", value: 2, max: 2}];
  targetActor.items = [{id: "counter", type: "action", name: "Counterattack", system: {active: true,
    definition: {schemaVersion: 1, id: "action:counterattack", label: "Counterattack",
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
      attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
      damage: [{id: "riposte", expression: {type: "constant", value: 3}, damageType: "slashing", provenance: "weapon-base"}]},
    ruleElements: [{schemaVersion: 1, id: "riposte", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", targetTokenId: "{self}"}}}]}}];
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [[words.system.definition.id], ["action:counterattack"]], "each creature asked once, in order");
  assert.equal(record.state.results.attackResolution.hits.length, 1, "22 less 1 still hits AC 14");
  assert.deepEqual([holder.system.resources.reaction.value, targetActor.system.resources.reaction.value], [0, 0],
    "each spent its own Reaction");
  assert.equal(sourceActor.system.resources.health.value, 17, "the counterattack hit the attacker for 3");
  assert.equal(targetActor.system.resources.health.value, 24, "the attack's own damage still lands");
});

test("an effect's retaliation is not used when an asked reaction turned the hit into a miss (Cutting Words)", async t => {
  const fs = await import("node:fs");
  const words = JSON.parse(fs.readFileSync("packs/_source/srd-items/cutting-words-phbbrdCuttingWor.json", "utf8"));
  const {sourceActor, targetActor, holder, gm, player, offers, intent} = counterattackFixture(t, {reactor: "bystander",
    holderItems: [{id: words._id, type: "action", name: words.name, system: words.system}], gmQueue: [{total: 10}]});
  holder.system.classes = [{id: "bard", level: 10}];
  holder.system.pools = [{id: "bardic-inspiration", value: 2, max: 2}];
  targetActor.effects = [{id: "warm-shield", name: "Warm Shield", disabled: false, flags: {}, system: {ruleElements: [{schemaVersion: 1,
    id: "retaliation", type: "Trigger", data: {kind: "reaction", event: "attack.hit", policy: "always",
      match: {phase: "interrupt", targetTokenId: "{self}"}, action: {schemaVersion: 1, id: "action:flame", label: "Flame",
        costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
        damage: [{id: "flame", expression: {type: "constant", value: 4}, damageType: "fire", provenance: "spell-base"}]}}}]}}];
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "the bard is asked first");
  assert.equal(record.state.results.attackResolution.hits.length, 0, "the hit became a miss");
  assert.equal(sourceActor.system.resources.health.value, 20, "so the flame does not burn the attacker");
});

test("on a critical hit, its own reaction without damage (Trip) still resolves", async t => {
  const trip = {id: "trip", type: "action", name: "Trip", system: {active: true,
    definition: {schemaVersion: 1, id: "action:trip", label: "Trip", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, effects: [{id: "prone", type: "condition", conditionId: "prone"}]},
    ruleElements: [{schemaVersion: 1, id: "trip", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}}}]}};
  const {player, gm, offers, intent} = counterattackFixture(t, {reactor: "source", items: [trip], natural: 20,
    queue: [{natural: 20, total: 24}]});
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1);
  assert.equal((record.state.results.reactions ?? []).some(entry => entry.childFailed), false, "the child did not fail");
});

test("a once-a-turn Trigger on its own hit (Stunning Strike) records its use for the combat turn, and is not offered again", async t => {
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 1, turn: 0, started: true}};
  t.after(() => { globalThis.game = previous; });
  const {sourceActor, gm, player, offers, intent, game} = counterattackFixture(t, {reactor: "source", once: true});
  const declared = await player.declareActionIntent(intent);
  assert.equal(gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(offers.length, 1);
  assert.deepEqual(sourceActor.flags?.wildpath?.onceUsed, {"smite-smite": "c:1:0"}, "its use is recorded for this turn");
  const services = game.wildpath.reactionServices({scene: game.scenes.contents?.[0] ?? [...game.scenes.values()][0],
    token: sourceActor.token});
  assert.equal((services.reactions?.triggers ?? []).some(trigger => trigger.owner.tokenId === sourceActor.token.id), false,
    "not offered again this turn");
});

for ( const turn of ["own", "another's"] ) test(`an ownTurn Trigger on its own hit ("on each of your turns": Divine Fury) is offered only on its creature's own turn: ${turn}`, async t => {
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 1, turn: 0, started: true, combatant: null}};
  t.after(() => { globalThis.game = previous; });
  const fury = {id: "fury", type: "action", name: "Fury", system: {active: true,
    definition: {schemaVersion: 1, id: "action:fury", label: "Fury", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id: "fury", expression: {type: "constant", value: 2}, damageType: "radiant", provenance: "feature"}]},
    ruleElements: [{schemaVersion: 1, id: "fury", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}, ownTurn: true}}]}};
  const {sourceToken, targetToken, gm, player, offers, intent} = counterattackFixture(t, {reactor: "source", items: [fury]});
  globalThis.game.combat.combatant = {tokenId: (turn === "own") ? sourceToken.id : targetToken.id};
  const declared = await player.declareActionIntent(intent);
  assert.equal(gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(offers.length, (turn === "own") ? 1 : 0);
});

/** Divine Fury (Q52): an own-hit Trigger once a turn, its 2 Necrotic or Radiant chosen; `attack` makes another hit. */
function divineFuryFixture(t, {policy="always", decision="use"}={}) {
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 1, turn: 0, started: true, combatant: null}};
  t.after(() => { globalThis.game = previous; });
  const fury = {id: "fury", type: "action", name: "Fury", flags: {wildpath: {reactionPolicy: policy}}, system: {active: true,
    definition: {schemaVersion: 1, id: "action:fury", label: "Fury", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id: "damage-1", expression: {type: "constant", value: 2}, damageType: "necrotic", provenance: "additional"}],
      configuration: [{id: "damage-type-1", type: "damage-type", label: "Damage type", required: true, allowedDamageTypes: ["necrotic", "radiant"],
        effects: [{type: "replaceDamageType", componentIds: ["damage-1"], damageTypeChoiceId: "damage-type-1"}]}]},
    ruleElements: [{schemaVersion: 1, id: "fury", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}, once: "turn", onceKey: "divine-fury", ownTurn: true}}]}};
  const {sourceActor, sourceToken, targetActor, gm, player, offers, asked, intent} = counterattackFixture(t, {reactor: "source", items: [fury],
    decision, choose: "radiant", queue: Array.from({length: 3}, () => ({natural: 18, total: 22}))});
  globalThis.game.combat.combatant = {tokenId: sourceToken.id};
  // Immune to Necrotic: the chosen type, not the listed one, is what lands.
  targetActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "ward", type: "GrantImmunity",
    data: {damageTypes: ["necrotic"]}}]}]);
  const attack = async (status=RESOLUTION_STATE_STATUS.COMPLETED) => {
    // Another attack the same turn (Extra Attack).
    sourceActor.system.resources.action = {value: 1, max: 1};
    const declared = await player.declareActionIntent(intent);
    const record = gm.getRecord(declared.resolutionId);
    assert.equal(record.state.status, status, JSON.stringify(record.state.errors).slice(0, 1500));
  };
  return {sourceActor, targetActor, offers, asked, attack};
}

test("an automatic once-a-turn Trigger on its own hit with a damage-type choice (Divine Fury, Q52) asks only the type, deals it and waits for the next turn", async t => {
  const {sourceActor, targetActor, offers, asked, attack} = divineFuryFixture(t);
  await attack();
  assert.equal(offers.length, 0, "no Use or Decline: it is used on the hit");
  assert.deepEqual(asked.map(request => [request.type, request.payload.requests.map(entry => entry.id)]),
    [["action-configuration", ["damage-type-1"]]], "only its type, asked of its controller");
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2, "the attack's 6 and Fury's 2 Radiant");
  assert.deepEqual(sourceActor.flags?.wildpath?.onceUsed, {"divine-fury": "c:1:0"}, "spent for this turn");
  await attack();
  assert.equal(asked.length, 1, "a second hit this turn asks nothing");
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2 - 6);
  globalThis.game.combat.round = 2;
  await attack();
  assert.equal(asked.length, 2, "its next turn's first hit uses it again");
  // The GM looks at another fight: its own one's turn still counts.
  const own = Object.assign(globalThis.game.combat, {turn: 2, combatants: [{actor: sourceActor, tokenId: sourceActor.token.id}]});
  const other = {id: "d", round: 1, turn: 0, started: true, combatant: {tokenId: "other"}, combatants: []};
  Object.assign(globalThis.game, {combat: other, combats: [other, own]});
  await attack();
  assert.equal(asked.length, 3, "offered on its own turn");
  assert.deepEqual(sourceActor.flags?.wildpath?.onceUsed, {"divine-fury": "c:2:2"});
  other.turn = 1;
  await attack();
  assert.equal(asked.length, 3, "the other fight's next turn gives nothing back");
});

// Q116 (a)'s default: only the rider's own commit spends the turn's use.
for ( const [policy, decision] of [["ask", "decline"], ["always", "close"]] ) test(`a once-a-turn hit rider ${decision === "decline"
  ? "declined" : "whose type prompt is closed"} spends nothing, so the turn's next hit offers it again (Q116)`, async t => {
  const {sourceActor, targetActor, offers, asked, attack} = divineFuryFixture(t, {policy, decision});
  const prompts = () => offers.length + asked.length;
  // A closed prompt ends its whole Action, as any closed prompt does: that attack then lands nothing either.
  const closed = decision === "close";
  await attack(closed ? RESOLUTION_STATE_STATUS.CANCELLED : RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(prompts(), 1);
  assert.equal(targetActor.system.resources.health.value, closed ? 30 : 30 - 6, closed ? "nothing" : "the attack's 6 only");
  assert.equal(sourceActor.flags?.wildpath?.onceUsed?.["divine-fury"], undefined, "not spent");
  await attack(closed ? RESOLUTION_STATE_STATUS.CANCELLED : RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(prompts(), 2, "asked again on the same turn");
});

/** A 5-ft radial burst, 6 damage, cast from (0,0) at range 30 ft. A bystander stands at (5,0). */
function areaFixture(t, {range=30, persistence=null, shape="radial", size=5, height=null, self=false, tags=null}={}) {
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

test("an area Action hits the creatures in its fields, recomputed by the authority from the placement clicks", async t => {
  const {sourceActor, targetActor, far, farToken, game, intent} = areaFixture(t);
  // The click lands in field (2,0): the burst covers (1..3, -1..1) - the target at (1,0), not the caster at
  // (0,0) or the bystander at (5,0). The forged client target list is ignored.
  const placed = {...intent, area: {points: [{x: 125, y: 25}]},
    targetRefs: [{actorRef: far.uuid, tokenId: farToken.id, sceneId: "scene-models"}]};
  const persistencePort = createTestDocumentPersistenceAdapter();
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}),
    actionIntentResolver: ({intent: sent, envelope}) => foundryActionIntentToStagedOptions({intent: sent,
      senderUserId: envelope.senderUserId, game, persistencePort})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(),
    activeGMUserId: "gm-a", transport: hub.createEndpoint({userId: "player-a"})});
  gm.register();
  player.register();
  const declared = await player.declareActionIntent(placed);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const record = gm.getRecord(declared.resolutionId);
  assert.ok(record, JSON.stringify(gm.errors).slice(0, 1500));
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.deepEqual(record.options.targets.map(target => target.tokenId), ["target-token"]);
  assert.equal(targetActor.system.resources.health.value, 24);
  assert.equal(far.system.resources.health.value, 30, "the bystander outside the burst is untouched");
  assert.equal(sourceActor.system.resources.action.value, 0);
});

test("a circle on the ground (a radial area of height 0) leaves out a creature flying above it, as a Sphere would not", async t => {
  // A 30-ft radius at field (2,0) covers the caster, the target and the bystander across; the target flies 30 ft up.
  const caught = async (height, point = {x: 125, y: 25}) => {
    const {game, intent, targetToken} = areaFixture(t, {size: 30, height});
    targetToken.elevation = 30;
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [point]}},
      senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    return resolved.options.targets.map(target => target.tokenId);
  };
  const circle = await caught({value: 0, unit: "ft"});
  assert.equal(circle.includes("target-token"), false, "Earthquake: only creatures on the ground");
  assert.ok(circle.includes("far-token"), "the creature on the ground is in it");
  assert.ok((await caught(null)).includes("target-token"), "a Sphere of 30 ft reaches it");
  // Aimed at the flyer's own field it still lies on the ground: it does not rise to the flyer and miss the ground.
  const aimed = await caught({value: 0, unit: "ft"}, {x: 75, y: 25});
  assert.deepEqual([aimed.includes("target-token"), aimed.includes("far-token")], [false, true], "aimed at the flyer");
});

test("a Cube (2024) is a block of fields: centered where it is cast, or against its caster's edge toward the click", async t => {
  // The caster stands on field (0,0), the target on (1,0) and a bystander on (5,0); fields are 50 px.
  const caught = async (options, point) => {
    const {game, intent} = areaFixture(t, {shape: "cube", ...options});
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [point]}}, senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    return resolved.options.targets.map(target => target.tokenId);
  };
  // An even Cube has no center field: it is centered on the grid corner clicked (live QA round 1).
  assert.deepEqual(await caught({size: 10}, {x: 100, y: 0}), ["target-token"], "a 10-ft Cube on the corner past the target: two fields across");
  assert.deepEqual(await caught({size: 10}, {x: 300, y: 0}), ["far-token"], "and on the bystander's far corner");
  assert.deepEqual(await caught({size: 15, self: true}, {x: 175, y: 25}), ["target-token"],
    "a 15-ft Cube originating from the caster lies against its edge, toward the click, and leaves the caster out");
  // A "self" range limits where the area goes, not whom it covers: the target 5 ft away is hit.
  const fixture = areaFixture(t, {shape: "cube", size: 15, self: true});
  const resolved = await foundryActionIntentToStagedOptions({intent: {...fixture.intent, area: {points: [{x: 175, y: 25}]}},
    senderUserId: "player-a", game: fixture.game});
  const planned = planStagedActionResolution(resolved.options);
  assert.equal(planned.state.status, "ready-to-commit", JSON.stringify(planned.state.errors ?? planned.state.trace?.at(-1)));
  assert.deepEqual(planned.state.input.context.areaPoints, [{x: 175, y: 25}], "its placement, which action.declared reports (toArea)");
  const {game, intent} = areaFixture(t, {shape: "cube", size: 10, range: 5});
  const far = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 300, y: 0}]}}, senderUserId: "player-a", game});
  assert.deepEqual([far.ok, far.reason], [false, "That point is out of range."]);
});

test("a wall starts within range and runs toward the second click for its length, catching whoever is in it", async t => {
  const {game, intent} = areaFixture(t, {shape: "wall", size: 25});
  const wall = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 75, y: 25}, {x: 125, y: 25}]}},
    senderUserId: "player-a", game});
  assert.equal(wall.ok, true, wall.reason);
  assert.deepEqual(wall.options.targets.map(target => target.tokenId), ["target-token", "far-token"], "25 ft: five fields from the target on");
  const half = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 75, y: 25}]}}, senderUserId: "player-a", game});
  assert.deepEqual([half.ok, half.reason], [false, "Choose the area's direction."]);
});

test("an area placed out of range, or not placed at all, is refused by the authority", async t => {
  const {game, intent} = areaFixture(t, {range: 5});
  const far = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 125, y: 25}]}},
    senderUserId: "player-a", game});
  assert.deepEqual([far.ok, far.reason], [false, "That point is out of range."]);
  const unplaced = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.deepEqual([unplaced.ok, unplaced.reason], [false, "Choose where the area starts."]);
  assert.deepEqual(sanitizeActionIntentPayload({area: {points: [{x: 1, y: 2}, {x: "3", y: 4}, {x: 5, y: 6}],
    footprint: "forged"}}).area, {points: [{x: 1, y: 2}, {x: 3, y: 4}]}, "at most two finite points travel");
  assert.deepEqual(sanitizeActionIntentPayload({area: {points: [{x: "SECRET", y: 1}]}}).area, {points: []});
});

/** An effect on a creature leaving it untouched by Actions tagged `spell:spell-a` (`Unaffected`). */
const SPELL_A_IMMUNITY = {name: "Spell Immunity", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1,
  id: "immune", type: "Unaffected", data: {actions: {tagsAny: ["spell:spell-a"]}}}]}};

/**
 * Declares `intent` from player-a and resolves it on gm-a (every d20 a 1, or `rolls` first, in order); the GM's record of
 * it, and its card's data.
 */
async function declaredRecord(game, intent, {rolls=[]}={}) {
  const posts = [];
  const rollProviders = [createTestRollProvider({result: {natural: 1, total: 1}, queue: rolls})];
  const hub = createTestResolutionTransportHub({users: [{id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), rollProviders, publishResult: post => { posts.push(post); },
    actionIntentResolver: ({intent: sent, envelope}) => foundryActionIntentToStagedOptions({
      intent: sent, senderUserId: envelope.senderUserId, game, persistencePort: createTestDocumentPersistenceAdapter()})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"}), rollProviders});
  gm.register();
  player.register();
  const declared = await player.declareActionIntent(intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record?.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify([record?.state.trace?.slice(-3), record?.state.pendingRequests]).slice(-2500));
  return {...record, posts};
}

test("Unaffected: an area passing over a creature immune to its spell leaves it out; the others take its damage", async t => {
  const {sourceActor, targetActor, far, game, intent} = areaFixture(t, {shape: "wall", size: 25, tags: ["spell", "spell:spell-a"]});
  targetActor.effects = [SPELL_A_IMMUNITY];
  const record = await declaredRecord(game, {...intent, area: {points: [{x: 75, y: 25}, {x: 125, y: 25}]}});
  assert.deepEqual(record.options.targets.map(target => target.tokenId), ["far-token"], "left out of the area's targets");
  assert.equal(targetActor.system.resources.health.value, 30, "untouched");
  assert.equal(far.system.resources.health.value, 24);
  assert.equal(sourceActor.system.resources.action.value, 0);
});

test("a wand cast with more of its charges commits them all: 3 for a level 5 Lightning Bolt's dice", async t => {
  const {costs, configuration, damage} = JSON.parse(readFileSync("packs/_source/srd-items/wand-of-lightning-bolts-lightning-bolt-174ppau1y1x0li00.json", "utf8")).system.definition;
  const {sourceActor, targetActor, game, intent} = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:wand", label: "Wand", tags: ["spell"], costs, configuration, damage,
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1}, save: {ability: "agility", dc: {value: 30}}});
  sourceActor.system.pools = [{id: "wand-of-lightning-bolts", value: 5, max: 7}];
  const record = await declaredRecord(game, {...intent, configuration: {choices: {"spell-slot": "level-5"}}}, {rolls: [{natural: 1, total: 1}, {total: 12}]});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 800));
  assert.deepEqual([sourceActor.system.pools[0].value, sourceActor.system.resources.action.value, record.state.configuration.castingLevel,
    record.state.configuration.effectiveDefinition.damage[0].expression.number], [2, 0, 5, 10]);
  assert.ok(targetActor.system.resources.health.value < 20);
});

test("Unaffected: a spell aimed at a creature immune to it is cast, its slot spent, and does nothing to it", async t => {
  const spell = tag => ({schemaVersion: 1, id: "action:spell-a", label: "Spell A", tags: ["spell", tag],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}, {capability: "spell-slot.1", amount: 1}]},
    range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 30}},
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "force", provenance: "spell-base"}]});
  const cast = async tag => {
    const fixture = syntheticRuntimeFixture(t, spell(tag));
    fixture.sourceActor.system.pools = [{id: "spell-slot.1", value: 1, max: 1}];
    fixture.targetActor.effects = [SPELL_A_IMMUNITY];
    return {...fixture, record: await declaredRecord(fixture.game, fixture.intent)};
  };
  const immune = await cast("spell:spell-a");
  assert.equal(immune.targetActor.system.resources.health.value, 20, "no damage");
  assert.equal(immune.sourceActor.system.pools[0].value, 0, "its slot is spent");
  assert.equal(immune.sourceActor.system.resources.action.value, 0, "and its Action");
  assert.equal(immune.record.state.results.saveResolution ?? null, null, "no save is asked of it");
  assert.deepEqual(immune.record.posts.map(post => post.result.outcomes.unaffected?.map(target => target.tokenId)), [["target-token"]],
    "its card names it");
  assert.deepEqual(immune.record.state.results.targetResolution.targetContexts.map(context => [context.excluded, context.unaffected]),
    [[true, true]]);
  const other = await cast("spell:spell-b");
  assert.equal(other.targetActor.system.resources.health.value, 14, "a spell it is not immune to affects it");
  assert.equal(other.record.state.results.saveResolution.results.length, 1, "and asks its save");
  assert.equal(other.record.options.context.unaffected, undefined);
});

test("Unaffected's reflect: a spell aimed at a reflecting creature is turned on its caster when the creature's d6 shows a 6 (Reflective Carapace)", async t => {
  const reflecting = reflect => ({name: "Reflective Carapace", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1,
    id: "reflective-carapace", type: "Unaffected", data: {actions: {tagsAny: ["spell:spell-a"]}, ...(reflect ? {reflect} : {})}}]}});
  const cast = async ({reflect, rolls=[], definition}) => {
    const fixture = syntheticRuntimeFixture(t, definition);
    Object.assign(fixture.sourceActor.system, {resources: {...fixture.sourceActor.system.resources, health: {value: 20, max: 20}},
      defenses: {ac: {value: 12}}});
    fixture.targetActor.effects = [reflecting(reflect)];
    return {...fixture, record: await declaredRecord(fixture.game, fixture.intent, {rolls})};
  };
  const saveSpell = {schemaVersion: 1, id: "action:spell-a", label: "Spell A", tags: ["spell", "spell:spell-a"],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 30}},
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "force", provenance: "spell-base"}]};
  const D6 = {formula: "1d6", atLeast: 6};
  const six = await cast({reflect: D6, rolls: [{total: 6}], definition: structuredClone(saveSpell)});
  assert.equal(six.targetActor.system.resources.health.value, 20, "the creature is untouched");
  assert.equal(six.sourceActor.system.resources.health.value, 14, "its caster fails its own save and takes the damage");
  assert.deepEqual(six.record.state.results.saveResolution.results
    .filter(result => result.code !== "TARGET_SKIPPED").map(result => result.target.tokenId), ["source-token"],
    "only the caster saves, against its own DC");
  assert.deepEqual(six.record.state.rollResults.filter(entry => entry.requestId.endsWith(":reflect:target-token"))
    .map(entry => [entry.rollRequest.chooser, entry.rollResult.total]), [["target-controller", 6]], "the creature's controller rolls the d6");
  assert.deepEqual(six.record.posts.map(post => post.result.outcomes.unaffected?.map(target => target.tokenId)), [["target-token"]],
    "its card names the creature Unaffected");
  const five = await cast({reflect: D6, rolls: [{total: 5}], definition: structuredClone(saveSpell)});
  assert.equal(five.sourceActor.system.resources.health.value, 20, "on a 5 the caster is untouched");
  assert.equal(five.targetActor.system.resources.health.value, 20, "and so is the creature");
  assert.deepEqual(five.record.state.results.targetResolution.targetContexts.map(context => context.target.target.tokenId), ["target-token"],
    "the caster was never its target");
  const always = await cast({reflect: {}, definition: structuredClone(saveSpell)});
  assert.equal(always.sourceActor.system.resources.health.value, 14, "reflect {} always turns it");
  const plain = await cast({definition: structuredClone(saveSpell)});
  assert.equal(plain.sourceActor.system.resources.health.value, 20, "without reflect nothing turns");
  assert.deepEqual(plain.record.options.context.reflected, undefined);
  // A spell attack: one roll, judged against the caster's own AC.
  const attack = {...structuredClone(saveSpell), save: undefined, attack: {type: "ranged", statistic: "attack.weapon"}};
  delete attack.save;
  const hit = await cast({reflect: D6, rolls: [{total: 6}, {natural: 9, total: 13}], definition: structuredClone(attack)});
  assert.equal(hit.sourceActor.system.resources.health.value, 14, "13 hits its caster's AC 12, not the creature's 14");
  assert.equal(hit.targetActor.system.resources.health.value, 20);
  const miss = await cast({reflect: D6, rolls: [{total: 6}, {natural: 7, total: 11}], definition: structuredClone(attack)});
  assert.equal(miss.sourceActor.system.resources.health.value, 20, "11 misses it");
  // Three darts at it, all turned: no prompt to share them with the caster, who takes all three.
  const darts = {...structuredClone(saveSpell), targeting: {type: "single", required: true, count: 3, repeatable: true},
    damage: [{id: "dart", expression: {type: "constant", value: 2}, damageType: "force", provenance: "spell-base"}]};
  delete darts.save;
  const missiles = await cast({reflect: D6, rolls: [{total: 6}], definition: structuredClone(darts)});
  assert.equal(missiles.sourceActor.system.resources.health.value, 14, "every dart turns on its caster");
  assert.equal(missiles.targetActor.system.resources.health.value, 20);
  assert.deepEqual(missiles.record.state.results.targetResolution.targetContexts.filter(context => !context.excluded)
    .map(context => [context.target.target.tokenId, context.instances]), [["source-token", 3]]);
});

test("the SRD Wand of Magic Missiles at one creature sends it all three darts, and its card says so (live QA round 1)", async t => {
  const wand = JSON.parse(readFileSync(new URL("../packs/_source/srd-items/wand-of-magic-missiles-magic-missile-62jm8s17zi2s6000.json",
    import.meta.url), "utf8")).system.definition;
  // Its charge cost and the choice of more left out (no wand pool on this fixture), and each dart a fixed 2, so three are 6.
  const definition = {...wand, configuration: [], costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    damage: [{...wand.damage[0], expression: {type: "constant", value: 2}}]};
  const fixture = syntheticRuntimeFixture(t, definition);
  const record = await declaredRecord(fixture.game, fixture.intent, {rolls: []});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(fixture.targetActor.system.resources.health.value, 14, "three darts of 2, not one");
  assert.deepEqual(record.posts.map(post => post.result.outcomes.shares?.map(entry => [entry.target.tokenId, entry.count])),
    [[["target-token", 3]]], "its card shows the creature's three darts");
  // Shared as they were aimed: the shares cross to the authority with its targets.
  assert.deepEqual(sanitizeActionIntentPayload({targetRefs: [{tokenId: "a", count: 2, shares: "x"}]}).targetRefs, [{tokenId: "a", count: 2}]);
  assert.deepEqual(record.options.targeting.shares, undefined);
  const aimed = syntheticRuntimeFixture(t, structuredClone(definition));
  aimed.intent.targetRefs = aimed.intent.targetRefs.map(ref => ({...ref, count: 3}));
  const shared = await declaredRecord(aimed.game, aimed.intent, {rolls: []});
  assert.deepEqual(shared.options.targeting.shares, {"target-token": 3});
  assert.equal(shared.state.input.targeting.decisions?.length ?? 0, 1, "used as its user's own decision");
});

test("Unaffected's reflect: a caster Unaffected by its own reflected spell is untouched by it", async t => {
  const rule = (id, data) => ({name: id, disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1, id,
    type: "Unaffected", data: {actions: {tagsAny: ["spell:spell-a"]}, ...data}}]}});
  const fixture = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:spell-a", label: "Spell A", tags: ["spell", "spell:spell-a"],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "force", provenance: "spell-base"}]});
  Object.assign(fixture.sourceActor.system, {resources: {...fixture.sourceActor.system.resources, health: {value: 20, max: 20}}});
  fixture.targetActor.effects = [rule("reflective-carapace", {reflect: {}})];
  // Its own rule reflects too, but a reflected spell is not sent back again.
  fixture.sourceActor.effects = [rule("immune", {reflect: {}})];
  const record = await declaredRecord(fixture.game, fixture.intent);
  assert.equal(fixture.sourceActor.system.resources.health.value, 20, "its own Unaffected keeps it out");
  assert.equal(fixture.targetActor.system.resources.health.value, 20);
  assert.equal(record.options.context.reflected.length, 1, "reflected once, not back again");
  assert.deepEqual(record.options.context.unaffected.map(target => target.tokenId), ["target-token", "source-token"]);
});

test("an area's bars.unaffected leave a creature inside untouched by a spell from outside below the ward's level, at its cast level (Globe of Invulnerability)", async t => {
  const {discoverActionConfigurationChoices} = await import("../module/helpers/action-configuration.mjs");
  const spell = {schemaVersion: 1, id: "action:spell-a", label: "Spell A", tags: ["spell"], metadata: {spellLevel: 1},
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 30}},
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "force", provenance: "spell-base"}],
    configuration: [{id: "spell-slot", type: "resource", label: "Spell slot", required: true,
      cost: {anyOf: [[{capability: "spell-slot.1", amount: 1}], [{capability: "spell-slot.7", amount: 1}]]},
      levelByResourceId: {"spell-slot.1": 1, "spell-slot.7": 7}, effects: []}]};
  // A 7th-level Globe over the target's square, its caster the target: spells below level 7 from outside leave it untouched.
  const globe = unaffected => [{id: "globe", flags: {wildpath: {area: {schemaVersion: 1, label: "Globe", topology: "square",
    fields: [{x: 1, y: 0}], shape: "radial", size: 5, attached: false, band: {bottom: null, top: null}, tags: ["spell"],
    sourceTokenId: "target-token", sourceActorRef: "Scene.scene-models.Token.target-token.Actor.target-model",
    persistence: {oncePerTurn: true, concentration: false, duration: null, triggers: [], bars: {moves: [], way: "in", unaffected}}}}}}];
  const BELOW_7 = {all: [{tagsAny: ["spell"]}, {not: {atLeast: {path: "castLevel", value: 7}}}]};
  const cast = async (slot, unaffected=BELOW_7) => {
    const fixture = syntheticRuntimeFixture(t, structuredClone(spell));
    fixture.scene.tokens.get = id => fixture.scene.tokens.find(token => token.id === id);
    fixture.scene.regions = globe(unaffected);
    fixture.sourceActor.system.pools = [{id: "spell-slot.1", value: 1, max: 1}, {id: "spell-slot.7", value: 1, max: 1}];
    const option = discoverActionConfigurationChoices({definition: spell, actorSystem: fixture.sourceActor.system}).requests[0].options
      .find(entry => entry.resources[0]?.resourceId === slot);
    const intent = {...fixture.intent, configuration: {choices: {"spell-slot": {paymentOptionId: option.paymentOptionId}}}};
    return {...fixture, record: await declaredRecord(fixture.game, intent)};
  };
  const low = await cast("spell-slot.1");
  assert.equal(low.targetActor.system.resources.health.value, 20, "no damage");
  assert.equal(low.sourceActor.system.pools[0].value, 0, "its slot is spent");
  assert.equal(low.record.state.results.saveResolution ?? null, null, "no save is asked of it");
  assert.deepEqual(low.record.posts.map(post => post.result.outcomes.unaffected?.map(target => target.tokenId)), [["target-token"]],
    "its card names it");
  const high = await cast("spell-slot.7");
  assert.equal(high.targetActor.system.resources.health.value, 14, "cast with a 7th-level slot, it lands");
  const open = await cast("spell-slot.1", {tagsAny: ["school:abjuration"]});
  assert.equal(open.targetActor.system.resources.health.value, 14, "a ward its predicate does not name");
});

test("an Action's healing paid with Hit Point Dice reads its creature's Hit Die outcomes (context.hitDie, set on the authority)", async t => {
  const heal = async outcomes => {
    const fixture = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:vigor", label: "Vigor",
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
      targeting: {type: "single", required: true, count: 1},
      healing: [{id: "dice", healingType: "healing", metadata: {hitDie: {count: 1}}, expression: {type: "dice", number: 1, faces: 8}}]},
    {targetHealth: 10});
    if (outcomes) fixture.sourceActor.hitDieOutcomes = () => outcomes;
    const record = await declaredRecord(fixture.game, fixture.intent);
    return [record.options.context.hitDie, fixture.targetActor.system.resources.health.value];
  };
  assert.deepEqual(await heal(null), [undefined, 11], "no outcomes: rolled 1, nothing in its context");
  assert.deepEqual(await heal({maximum: false, factor: 1}), [undefined, 11], "outcomes that change nothing are left out");
  assert.deepEqual(await heal({maximum: true, factor: 1}), [{maximum: true, factor: 1}, 18], "1d8 unrolled: 8");
  assert.deepEqual(await heal({maximum: false, factor: 2}), [{maximum: false, factor: 2}, 12], "rolled 1, doubled");
});

test("Unaffected after saving: a success's immunity leaves its creature out of the same Action, not an attack of its id", async t => {
  // A converted "Success: The target is immune to this ghost's Horrifying Visage for 24 hours" (saveImmunity).
  const immunity = {id: "effect-2", type: "effect", name: "Visage: immune", saveOutcomePolicy: "success", duration: {value: 24, units: "hours"},
    ruleElements: [{schemaVersion: 1, id: "immune", type: "Unaffected", data: {actions: {tagsAny: ["id:action:visage"], notTagsAny: ["attack"]}}}]};
  const visage = {schemaVersion: 1, id: "action:visage", label: "Visage", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 1}}, damage: [{id: "fright", expression: {type: "constant", value: 6}, damageType: "psychic",
      provenance: "feature-base"}], effects: [immunity]};
  const fixture = syntheticRuntimeFixture(t, visage);
  await declaredRecord(fixture.game, fixture.intent);
  assert.deepEqual([...fixture.targetActor.effects].map(effect => effect.name), ["Visage: immune"], "its save succeeded");
  assert.equal(fixture.targetActor.system.resources.health.value, 14, "it still took the damage");
  fixture.sourceActor.system.resources.action.value = 1;
  const again = await declaredRecord(fixture.game, fixture.intent);
  assert.equal(fixture.targetActor.system.resources.health.value, 14, "untouched the second time");
  assert.deepEqual(again.posts.map(post => post.result.outcomes.unaffected?.map(target => target.tokenId)), [["target-token"]],
    "its card names it Unaffected");
  assert.equal(fixture.targetActor.unaffectingRule({...meleeStrikeDefinition(), id: "action:visage"}), null,
    "an attack of the same id still reaches it (a lycanthrope's Bite)");
});

test("the resolution card shows the effect and condition an Action gave its target as chips (live round 10)", async t => {
  // Live: a custom effect landed on a failed save, but its card had no "+ name" chip: the published effect named the
  // plan's target context, which the card could not match to its target.
  const sway = {schemaVersion: 1, id: "action:sway", label: "Sway", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 30}}, effects: [{id: "effect-1", type: "effect", name: "Swayed", ruleElements: []},
      {id: "effect-2", type: "condition", conditionId: "prone"}]};
  const fixture = syntheticRuntimeFixture(t, sway);
  const record = await declaredRecord(fixture.game, fixture.intent);
  const {createResolutionCardViewModel} = await import("../module/helpers/chat-card-view-model.mjs");
  assert.deepEqual(createResolutionCardViewModel(record.posts[0].result).targets.map(target => target.effects),
    [[{label: "Swayed", conditionId: null, removed: false}, {label: "prone", conditionId: "prone", removed: false}]]);
});

const BURNING = {schemaVersion: 1, id: "action:burning-ground", label: "Burning Ground", costs: {allOf: []},
  damage: [{id: "flames", expression: {type: "constant", value: 4}, damageType: "fire", provenance: "spell-base"}]};

test("a lasting area's persistence is validated: rounds, an elevation band, and triggers carrying ActionDefinitions", () => {
  const area = persistence => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence}});
  assert.equal(validateActionDefinition(area({duration: {unit: "round", value: 10}, elevation: {bottom: 0, top: 0},
    triggers: [{on: ["area.entered", "turn.started"], action: BURNING}]})).ok, true);
  const reasons = persistence => validateActionDefinition(area(persistence)).errors.map(error => error.path);
  assert.deepEqual(reasons({duration: {unit: "minute", value: 1}}), ["area.persistence.duration"]);
  assert.deepEqual(reasons({elevation: {bottom: 10, top: 0}}), ["area.persistence.elevation"]);
  assert.deepEqual(reasons({triggers: [{on: ["attack.hit"], action: BURNING}]}), ["area.persistence.triggers.0.on"]);
  assert.deepEqual(reasons({triggers: [{on: ["area.moved"], per: 5, action: BURNING}]}), [], "damage for every 5 feet moved in it");
  assert.deepEqual(reasons({triggers: [{on: ["area.moved"], per: 0, action: BURNING}]}), ["area.persistence.triggers.0.per"]);
  assert.deepEqual(reasons({triggers: [{on: ["turn.started"], action: {label: "no id"}}]}), ["area.persistence.triggers.0.action"]);
  assert.deepEqual(reasons({triggers: [{on: ["turn.started"], once: "turn", action: BURNING}]}), []);
  assert.deepEqual(reasons({triggers: [{on: ["turn.started"], once: "round", action: BURNING}]}), ["area.persistence.triggers.0.once"]);
  assert.deepEqual([reasons({obscures: "heavily"}), reasons({obscures: "lightly"}), reasons({obscures: "thickly"})],
    [[], [], ["area.persistence.obscures"]], "Fog Cloud's and Web's degrees");
  assert.deepEqual([reasons({dispellable: false}), reasons({dispellable: true}), reasons({dispellable: "no"})],
    [[], [], ["area.persistence.dispellable"]], "dispellable is a boolean");
  const surrounding = persistence => validateActionDefinition({...area(persistence), area: {shape: "emanation", size: {value: 10, unit: "ft"},
    persistence}}).errors.map(error => error.path);
  assert.deepEqual([surrounding({includesAnchor: true}), surrounding({includesAnchor: false}), surrounding({includesAnchor: "yes"}),
    reasons({includesAnchor: true}), reasons({includesAnchor: true, onObject: "object"}), reasons({includesAnchor: false})],
  [[], [], ["area.persistence.includesAnchor"], ["area.persistence.includesAnchor"], [], []],
  "includesAnchor is a boolean, true only on an area that surrounds a Token (an emanation, or one cast on an object)");
  assert.deepEqual([reasons({endsWhen: "sourceDies"}), reasons({endsWhen: "sourceIncapacitated"}), reasons({endsWhen: "leavesArea"}),
    reasons({endsWhen: "sourceIncapacitated", concentration: true})],
  [[], [], ["area.persistence.endsWhen"], ["area.persistence.endsWhen"]],
  "a lasting area ends early only with its caster's death or Incapacitation, the latter not on a concentration area");
  assert.deepEqual([reasons({affects: "enemies"}), reasons({affects: "allies"}), reasons({affects: "friends"})],
    [[], [], ["area.persistence.affects"]], "a lasting area affects everyone, its caster's enemies or its caster's allies");
});

/** A burst whose ground keeps burning; the Scene can hold Regions and the GM runs the turn. */
function lastingAreaFixture(t, {shape="radial", range=60, rounds=10, concentration=false, on=["turn.started"], light=null,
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
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  let areas = null;
  // `refine(userId, request)`: each user's answer to a prompt it is asked (a trigger's target refinement), so a test sees whom.
  const prompts = userId => (refine ? {promptPorts: [createTestPromptAdapter({id: `${userId}-prompt`,
    queue: Array.from({length: 8}, () => request => refine(userId, request))})]} : {});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    // As the runtime: what its area reaches first (endsWhenReached), then the area it leaves.
    transport: hub.createEndpoint({userId: "gm-a"}), afterCompleted: async event => (await areas.reach(event), areas.create(event)),
    rollProviders, rollContext,
    ...prompts("gm-a"),
    actionIntentResolver: ({intent: sent, envelope}) => foundryActionIntentToStagedOptions({intent: sent,
      senderUserId: envelope.senderUserId, game, persistencePort})});
  areas = createFoundryPersistentAreas({game, coordinator: gm, dismissSummon,
    resolveAction: options => foundryActionIntentToStagedOptions({...options, game, persistencePort})});
  const automation = createFoundryAutomationDispatcher({game, coordinator: gm, fromUuid: globalThis.fromUuid,
    resolveAction: options => foundryActionIntentToStagedOptions({...options, game, persistencePort})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(),
    activeGMUserId: "gm-a", transport: hub.createEndpoint({userId: "player-a"}), ...prompts("player-a")});
  gm.register();
  player.register();
  return {...fixture, gm, player, areas, automation};
}

test("a lasting area placed again ends the one its Action left before, once the new one stands (replacesEarlier)", async t => {
  const {scene, sourceActor, player, areas, intent} = lastingAreaFixture(t, {persistence: {replacesEarlier: true}});
  const place = async x => {
    sourceActor.system.resources.action.value = 1;
    return player.declareActionIntent({...intent, area: {points: [{x, y: 25}]}});
  };
  assert.equal((await place(125)).ok, true);
  const [first] = scene.regions;
  const copy = (id, changes) => {
    const region = {id, parent: scene, flags: {wildpath: {area: {...structuredClone(first.flags.wildpath.area), ...changes}}},
      async delete() { scene.regions.splice(scene.regions.indexOf(this), 1); }};
    scene.regions.push(region);
  };
  // A second area of that same use (`count`), another Action's, and another creature's by the same Action.
  copy("same", {});
  copy("other-action", {actionDefinitionId: "action:elsewhere"});
  copy("other-creature", {sourceActorRef: "Actor.somebody"});
  assert.equal(await areas.create({options: {}, state: null}), null);
  assert.equal(scene.regions.length, 4, "a use that placed nothing ends nothing");
  assert.equal((await place(225)).ok, true);
  assert.deepEqual([scene.regions.some(region => region === first), scene.regions.some(region => region.id === "same")], [false, false]);
  assert.deepEqual(scene.regions.slice(0, 2).map(region => region.id), ["other-action", "other-creature"]);
  assert.equal(scene.regions.length, 3, "and the new one stands");
});

test("a lasting area ends once its user stands farther from it than endsBeyond, on the active GM alone", async t => {
  const {scene, player, areas, game, intent, sourceToken} = lastingAreaFixture(t, {persistence: {endsBeyond: 10}});
  assert.equal((await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}})).ok, true);
  assert.equal(scene.regions.length, 1);
  // Its fields run from column 1 to 3. The animated x stays where it was: only the written position counts.
  sourceToken.getOccupiedGridSpaceOffsets = ({x}={}) => [{i: (x ?? 0) / 50, j: 0}];
  const at = async column => { sourceToken._source = {x: column * 50, y: 0, elevation: 0}; return areas.endBeyond(scene); };
  assert.deepEqual(await at(0), []);
  assert.deepEqual(await at(5), [], "10 feet off is not farther than 10");
  game.users.activeGM = {id: "someone-else"};
  assert.deepEqual(await at(6), [], "another client ends nothing");
  game.users.activeGM = game.user;
  // Two moves ending together (a rider's and its mount's) end it once.
  const [region] = scene.regions, remove = region.delete.bind(region);
  let deletes = 0;
  region.delete = async () => { deletes++; await new Promise(resolve => setImmediate(resolve)); return remove(); };
  assert.deepEqual((await Promise.all([at(6), at(6)])).map(ended => ended.length), [1, 0]);
  assert.deepEqual([deletes, scene.regions.length], [1, 0]);
});

test("a lasting area becomes a Region and burns a creature that starts its turn in it, once per turn", async t => {
  const {scene, targetActor, targetToken, far, farToken, game, player, areas, intent} = lastingAreaFixture(t);
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(targetActor.system.resources.health.value, 24, "the burst itself hits once when cast");
  assert.equal(scene.regions.length, 1, "the completed Action leaves its lasting area behind");
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  assert.deepEqual(region.shapes[0].offsets.length, 9, "Foundry draws exactly the covered fields");
  assert.deepEqual([region.elevation, region.attachment.token], [{bottom: 0, top: 0}, null]);
  assert.deepEqual([flag.sourceTokenId, flag.persistence.oncePerTurn, flag.createdAt], ["source-token", true,
    {combatId: "combat-1", round: 1, turn: 0}]);

  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 20, "starting its turn in the fire costs 4");
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 20, "at most once per turn");
  game.combat.turn = 1;
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 16, "a new turn burns again");
  await areas.onTurn("turn.started", {combatant: {token: farToken}});
  assert.equal(far.system.resources.health.value, 30, "a creature outside is untouched");
  // A creature flying above the burning ground is out of its band.
  targetToken.elevation = 30;
  assert.equal(areaCovers(flag, targetToken), false);
});

test("a lasting Cylinder without its own band keeps its height: Sleet Storm misses a creature 60 feet down a fissure", async t => {
  const {scene, targetToken, player, intent} = lastingAreaFixture(t, {height: {value: 40, unit: "ft"}, persistence: {elevation: undefined}});
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const [region] = scene.regions;
  assert.deepEqual(region.elevation, {bottom: 0, top: 40});
  assert.equal(areaCovers(region.flags.wildpath.area, targetToken), true, "on the ground");
  targetToken.elevation = -60;
  assert.equal(areaCovers(region.flags.wildpath.area, targetToken), false, "60 feet down");
});

test("an area's start- and end-of-turn triggers share once per turn, unless oncePerTurn is false (Hunger of Hadar)", async t => {
  for ( const [oncePerTurn, health] of [[true, 20], [false, 16]] ) {
    const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t);
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    const {persistence} = scene.regions[0].flags.wildpath.area;
    persistence.oncePerTurn = oncePerTurn;
    persistence.triggers = [{on: ["turn.started"], action: BURNING}, {on: ["turn.ended"], action: {...BURNING, id: "action:burning-end"}}];
    await areas.onTurn("turn.started", {combatant: {token: targetToken}});
    await areas.onTurn("turn.ended", {combatant: {token: targetToken}});
    assert.equal(targetActor.system.resources.health.value, health, `oncePerTurn ${oncePerTurn}`);
  }
});

// Foundry runs `_onEndTurn` after the Combat has advanced: the ended turn is its context's, not the tracker's.
const endTurn = (areas, game, token, turn) => areas.onTurn("turn.ended",
  {combatant: {token, combat: game.combat}, context: {round: game.combat.round, turn}});

test("a turn end counts in the turn that ended, not the one Foundry has already advanced to (Spirit Guardians, Moonbeam)", async t => {
  const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t, {on: ["area.entered", "turn.ended"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.equal(targetActor.system.resources.health.value, 20, "entering on its own turn");
  game.combat.turn = 1;
  await endTurn(areas, game, targetToken, 0);
  assert.equal(targetActor.system.resources.health.value, 20, "its turn end is the same turn: once per turn");
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.equal(targetActor.system.resources.health.value, 16, "moved back in on the next creature's turn, a new turn");
});

test("a hidden area (a set trap) is seen by GMs only until it springs, then by everyone", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"], persistence: {hidden: true}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  assert.equal(region.visibility, 1, "the GM's only");
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(region.visibility, 1, "nothing sprang");
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  assert.deepEqual([region.visibility, targetActor.system.resources.health.value], [2, 20], "sprung: seen by everyone");
});

test("a trigger with once: \"turn\" keeps its own record: an entering neither repeats nor cancels the turn end's repeat", async t => {
  for ( const oncePerTurn of [true, false] ) {
    const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t);
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    const [region] = scene.regions;
    const flag = region.flags.wildpath.area;
    flag.persistence.oncePerTurn = oncePerTurn;
    flag.persistence.triggers = [{on: ["area.entered", "turn.started"], once: "turn", action: BURNING},
      {on: ["turn.ended"], action: {...BURNING, id: "action:burning-end"}}];
    await areas.onTurn("turn.started", {combatant: {token: targetToken, combat: game.combat}, context: {round: 1, turn: 0}});
    assert.equal(targetActor.system.resources.health.value, 20, `starting its turn (oncePerTurn ${oncePerTurn})`);
    assert.deepEqual(await areas.apply(region, flag, targetToken, "area.entered"), [], "re-entering the same turn: nothing, the move goes on");
    assert.equal(flag.applied[`${targetToken.id}-0`], "combat-1:1:0", "its own record");
    game.combat.turn = 1;
    await endTurn(areas, game, targetToken, 0);
    assert.equal(targetActor.system.resources.health.value, 16, `the turn end still repeats (oncePerTurn ${oncePerTurn})`);
  }
});

test("a lasting area's trigger may answer its caster's turn (turnOf: \"source\") and come once in the area's life (once: \"area\")", () => {
  const reasons = trigger => validateActionDefinition({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {triggers: [trigger]}}})
    .errors.map(error => error.path);
  assert.deepEqual(reasons({on: ["turn.ended"], turnOf: "source", once: "area", action: BURNING}), []);
  assert.deepEqual(reasons({on: ["turn.ended"], turnOf: "caster", action: BURNING}), ["area.persistence.triggers.0.turnOf"]);
  assert.deepEqual(reasons({on: ["turn.ended"], once: "life", action: BURNING}), ["area.persistence.triggers.0.once"]);
});

test("a caster-turn trigger (turnOf: \"source\") acts as its caster's turn ends, one Action for every creature in the area, never on theirs", async t => {
  const pulse = {on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:pulse"}};
  const {targetActor, targetToken, far, farToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [pulse]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  farToken.getOccupiedGridSpaceOffsets = () => [{i: 3, j: 0}]; // a second creature in the area
  const health = () => [targetActor.system.resources.health.value, far.system.resources.health.value];
  assert.deepEqual(await endTurn(areas, game, targetToken, 0), [], "a creature in it ending its own turn: nothing");
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1, "one Action for both");
  assert.deepEqual(health(), [20, 26]);
  assert.deepEqual(await endTurn(areas, game, sourceToken, 0), [], "once a turn");
  game.combat.turn = 1;
  await endTurn(areas, game, sourceToken, 1);
  assert.deepEqual(health(), [16, 22], "its next turn, again");
  farToken.elevation = 30;
  game.combat.turn = 2;
  await endTurn(areas, game, sourceToken, 2);
  assert.deepEqual(health(), [12, 22], "a flyer above its band is left out");
});

test("a self-targeted caster-turn trigger with once: \"area\" acts on its caster once: at once with no combat turn, else as its turn ends", async t => {
  const opens = {on: ["turn.ended"], turnOf: "source", once: "area", action: {...BURNING, id: "action:opens", targeting: {type: "self"}}};
  for ( const fighting of [false, true] ) {
    const {sourceActor, targetActor, sourceToken, scene, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [opens]});
    sourceActor.system.resources.health = {value: 20, max: 20};
    if ( fighting ) game.combats = [{...game.combat, started: true, combatants: [{tokenId: sourceToken.id, sceneId: scene.id}]}];
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    assert.equal(sourceActor.system.resources.health.value, fighting ? 20 : 16, fighting ? "a Combatant waits for its turn" : "at once");
    await endTurn(areas, game, sourceToken, 0);
    assert.equal(sourceActor.system.resources.health.value, 16, `on its caster, outside the area (fighting ${fighting})`);
    assert.equal(targetActor.system.resources.health.value, 24, "not on the creature in it: the cast's burst only");
    game.combat.turn = 1;
    await endTurn(areas, game, sourceToken, 1);
    assert.equal(sourceActor.system.resources.health.value, 16, "never again");
    assert.equal(scene.regions[0].flags.wildpath.area.applied["area-0"], fighting ? "combat-1:1:0" : "area");
  }
});

test("a caster-turn trigger finds its area gone once an earlier one ended it, and answers no more", async t => {
  const triggers = ["first", "second"].map(id => ({on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: `action:${id}`}}));
  const {scene, targetActor, sourceToken, player, areas, intent, game, gm} = lastingAreaFixture(t, {triggers});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const resolve = gm.resolveAuthorityAction;
  gm.resolveAuthorityAction = async options => { await scene.regions[0]?.delete(); return resolve.call(gm, options); };
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1);
  assert.equal(targetActor.system.resources.health.value, 20, "the first acts; the second does not");
});

test("a caster-turn trigger that breaks its caster's concentration ends the area's later triggers before its Region goes", async t => {
  const triggers = ["first", "second"].map(id => ({on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: `action:${id}`}}));
  const {scene, targetActor, sourceToken, player, areas, intent, game, gm} = lastingAreaFixture(t, {triggers, concentration: true});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  // The Action returns as it completes; the area is deleted only by its follow-ups after that (afterResolution).
  const resolve = gm.resolveAuthorityAction;
  gm.resolveAuthorityAction = options => resolve.call(gm, {...options, onComplete: ({state, ...rest}) => options.onComplete({...rest,
    state: {...state, results: {...state.results, concentrationResolution: {checks: {breakEvents: [{sourceRef: "token:source-token"}]}}}}})});
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1);
  assert.equal(scene.regions.length, 1, "its Region is still there");
  assert.equal(targetActor.system.resources.health.value, 20, "the first acts; the second does not");
});

test("a caster-turn trigger whose ends.concentration reaches its caster ends the area's later triggers; one reaching others does not", async t => {
  const second = {on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:second"}};
  // A self trigger deals no damage unless `hurts`: a concentrating caster it hurt would wait on a check nobody answers.
  const first = (self, ends, {hurts=!self}={}) => ({on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:first",
    ...(self ? {targeting: {type: "self"}} : {}), ...(hurts ? {} : {damage: []}), ...(ends ? {ends} : {})}});
  const run = async (trigger, status=null) => {
    const {sourceActor, targetActor, sourceToken, scene, player, areas, intent, game, gm} = lastingAreaFixture(t,
      {triggers: [trigger, second], concentration: true});
    sourceActor.system.resources.health = {value: 20, max: 20};
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    // Its marker, read as a document when the caster is a target (its concentration context).
    for ( const effect of sourceActor.effects ) effect.toObject = () => ({name: effect.name, flags: structuredClone(effect.flags)});
    // `status`: the first trigger's Action as returned failed, with a broken check too.
    if ( status ) {
      const resolve = gm.resolveAuthorityAction;
      gm.resolveAuthorityAction = options => resolve.call(gm, {...options, onComplete: ({state, ...rest}) => options.onComplete({...rest,
        state: (state.actionDefinition?.id === "action:first") ? {...state, status, results: {...state.results,
          concentrationResolution: {checks: {breakEvents: [{sourceRef: "token:source-token"}]}}}} : state})});
    }
    await endTurn(areas, game, sourceToken, 0);
    return {regions: scene.regions.length, health: targetActor.system.resources.health.value};
  };
  // The runtime ends it only after the Action returns (endBrokenConcentration), so the Region is still there.
  assert.deepEqual(await run(first(true, {concentration: true})), {regions: 1, health: 24}, "the caster's own: the second does not act");
  assert.deepEqual(await run(first(false, {concentration: true})), {regions: 1, health: 16}, "the creatures in it only: the second acts");
  assert.deepEqual(await run(first(true, null)), {regions: 1, health: 20}, "no ends: the second acts");
  // A first trigger that did not complete ran no follow-ups, so it broke nothing (ends.concentration's or a check's).
  assert.deepEqual(await run(first(true, {concentration: true}, {hurts: true})), {regions: 1, health: 20},
    "cancelled at its caster's unanswered concentration check: the second acts");
  assert.deepEqual(await run(first(true, {concentration: true}), "failed"), {regions: 1, health: 20}, "a failed one: the second acts");
  const reasons = ends => validateActionDefinition({...BURNING, ends}).errors.map(error => error.path);
  assert.deepEqual(reasons({concentration: true, on: "failure"}), []);
  assert.deepEqual(reasons({concentration: "yes", on: "failed"}), ["ends.on", "ends.concentration"]);
});

test("an area Action ends a lasting area its area reaches that names it in endsWhenReached, never the area it leaves itself", async t => {
  // The burst deals fire (untagged); its lasting area is ended by fire, as webs are.
  const {scene, sourceActor, player, intent, game} = lastingAreaFixture(t, {persistence: {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}}]}});
  const staged = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 125, y: 25}]}}, senderUserId: "player-a", game});
  assert.deepEqual([staged.options.areaFootprints.sceneId, staged.options.areaFootprints.footprints.map(footprint => footprint.fields)],
    [scene.id, [staged.options.persistentArea.footprint.fields]], "the options carry where its area lay");
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const [first] = scene.regions;
  assert.deepEqual(first.flags.wildpath.area.persistence.endsWhenReached, [{actions: {tagsAny: ["damage:fire"]}}], "kept on its flag");
  sourceActor.system.resources.action.value = 1;
  const again = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(scene.regions.length, 1, "the second burst's fire ended the first area");
  assert.notEqual(scene.regions[0], first, "and left its own");
});

test("a caster-turn trigger that ends another area of its caster's leaves that area untouched", async t => {
  const triggers = [{on: ["turn.ended"], turnOf: "source", action: BURNING}];
  const {scene, sourceActor, targetActor, sourceToken, player, areas, intent, game, gm} = lastingAreaFixture(t, {triggers});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  sourceActor.system.resources.action.value = 1;
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [, second] = scene.regions;
  const update = second.update;
  second.update = function(changes) {
    if ( !scene.regions.includes(this) ) throw new Error("a deleted Region");
    return update.call(this, changes);
  };
  const health = targetActor.system.resources.health.value;
  const resolve = gm.resolveAuthorityAction;
  gm.resolveAuthorityAction = async options => {
    if ( scene.regions.includes(second) ) await second.delete();
    return resolve.call(gm, options); };
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1);
  assert.equal(targetActor.system.resources.health.value, health - 4, "the first area's trigger alone");
});

test("a repeating self-targeted caster-turn trigger keeps its own record and acts in an area that spares its caster", async t => {
  const tick = {on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:tick", targeting: {type: "self"}}};
  const {scene, sourceActor, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [tick], affects: "enemies"});
  sourceActor.system.resources.health = {value: 20, max: 20};
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  // The caster's shared record already spent this turn (burned entering its own area).
  scene.regions[0].flags.wildpath.area.applied[sourceToken.id] = "combat-1:1:0";
  await endTurn(areas, game, sourceToken, 0);
  assert.equal(sourceActor.system.resources.health.value, 16);
  game.combat.turn = 1;
  await endTurn(areas, game, sourceToken, 1);
  assert.equal(sourceActor.system.resources.health.value, 12, "again its next turn");
});

test("an area's clock ticks on its caster's turn start, once a turn and never on another's; its triggers read the new age (area.ticks)", async t => {
  // A homebrew rising flood: 1 + its age in damage on each of its caster's turn starts.
  const grow = {on: ["turn.started"], turnOf: "source", action: {...BURNING, id: "action:grow", damage: [{id: "flood", damageType: "cold",
    provenance: "spell-base", expression: {type: "add", terms: [{type: "constant", value: 1}, {type: "context", path: "area.ticks"}]}}]}};
  const {scene, targetActor, targetToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t,
    {triggers: [grow], persistence: {clock: {}}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  const flag = () => scene.regions[0].flags.wildpath.area;
  assert.deepEqual(flag().persistence.clock, {}, "its Region keeps the clock");
  const startTurn = (token, turn) => areas.onTurn("turn.started", {combatant: {token, combat: game.combat},
    context: {round: game.combat.round, turn}});
  await startTurn(targetToken, 1);
  assert.equal(flag().clock, undefined, "another creature's turn: no tick");
  await startTurn(sourceToken, 0);
  assert.deepEqual(flag().clock, {seconds: 6, last: "combat-1:1:0"});
  assert.equal(targetActor.system.resources.health.value, 22, "1 + 1 tick");
  await startTurn(sourceToken, 0);
  assert.deepEqual([flag().clock.seconds, targetActor.system.resources.health.value], [6, 22], "the same turn again: no tick, no run");
  game.combat.round = 2;
  await startTurn(sourceToken, 0);
  assert.equal(targetActor.system.resources.health.value, 19, "1 + 2 ticks");
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 0);
  assert.equal(flag().clock.seconds, 12, "a turn.started clock ignores the turn end");
});

test("a creature's own turn-start trigger reads its area's age as its caster's last turn left it (area.ticks)", async t => {
  const grow = {on: ["turn.started"], action: {...BURNING, id: "action:grow", damage: [{id: "flood", damageType: "cold",
    provenance: "spell-base", expression: {type: "add", terms: [{type: "constant", value: 1}, {type: "context", path: "area.ticks"}]}}]}};
  const {targetActor, targetToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t,
    {triggers: [grow], persistence: {clock: {}}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const startTurn = (token, turn) => areas.onTurn("turn.started", {combatant: {token, combat: game.combat},
    context: {round: game.combat.round, turn}});
  await startTurn(sourceToken, 0);
  const health = targetActor.system.resources.health.value;
  await startTurn(targetToken, 1);
  assert.equal(targetActor.system.resources.health.value, health - 2, "1 + 1 tick, on its own turn");
});

test("a clock at turn.ended ticks as its caster's turn ends; a trigger's ticks gate stages the area's life (a storm's rounds)", async t => {
  const stage = (id, ticks, value) => ({on: ["turn.ended"], turnOf: "source", ticks, action: {...BURNING, id: `action:${id}`,
    damage: [{id, expression: {type: "constant", value}, damageType: "fire", provenance: "spell-base"}]}});
  const {targetActor, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {persistence: {clock: {at: "turn.ended"}},
    triggers: [stage("second", {from: 1, to: 1}, 4), stage("later", {from: 2}, 1), stage("unaged", {to: 0}, 10)]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  const healths = [];
  for ( const round of [1, 2, 3] ) {
    game.combat.round = round;
    await areas.onTurn("turn.started", {combatant: {token: sourceToken, combat: game.combat}, context: {round, turn: 0}});
    await endTurn(areas, game, sourceToken, 0);
    healths.push(targetActor.system.resources.health.value);
  }
  assert.deepEqual(healths, [20, 19, 18], "the first turn end is tick 1: the second stage once, then the later one; tick 0 never comes");
});

test("a lasting area's trigger that refines its targets asks its caster's player, not the GM; one without a policy asks no one (AL P10)", async t => {
  const refining = {type: "multiple", required: true, count: 1, refinementPolicy: {requiresSelection: true}};
  // Whoever is asked spares the target ("one creature of your choice in it").
  const run = async (trigger, act) => {
    const asked = [];
    const fixture = lastingAreaFixture(t, {triggers: [trigger], refine: (userId, request) => {
      asked.push([userId, request.type]);
      const spared = request.payload.candidates.find(candidate => candidate.target?.tokenId === "target-token");
      return {decisions: [{operation: "deselect", targetId: spared.id}]};
    }});
    await fixture.player.declareActionIntent({...fixture.intent, area: {points: [{x: 125, y: 25}]}});
    // The bystander walks in beside the target after the cast's burst.
    fixture.farToken.getOccupiedGridSpaceOffsets = () => [{i: 3, j: 0}];
    const states = await act(fixture);
    return [asked, states.map(state => state?.status), fixture.targetActor.system.resources.health.value,
      fixture.far.system.resources.health.value];
  };
  // Its caster's turn: one Action for everyone in it (runGroup), its player keeping one of the two.
  const storm = {on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:pick", targeting: refining}};
  assert.deepEqual(await run(storm, ({areas, game, sourceToken}) => endTurn(areas, game, sourceToken, 0)),
    [[["player-a", "target-refinement"]], ["completed"], 24, 26], "the target spared, the bystander burned");
  // A creature's own turn in it (runOne): that creature alone. One its caster may spare (`minSelections: 0`) is asked of the
  // caster's player and spared, the Action completing on no one.
  const own = {on: ["turn.started"], action: {...BURNING, id: "action:own",
    targeting: {...refining, refinementPolicy: {requiresSelection: true, minSelections: 0}}}};
  const ownTurn = ({areas, targetToken}) => areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.deepEqual(await run(own, ownTurn), [[["player-a", "target-refinement"]], ["completed"], 24, 30], "spared");
  // One that must keep its count (1 of the 1 given) leaves no choice: nobody is asked and it burns.
  assert.deepEqual(await run({...own, action: {...own.action, targeting: refining}}, ownTurn), [[], ["completed"], 20, 30]);
  // Without a refinementPolicy nobody is asked and everyone in it burns, as before.
  assert.deepEqual(await run({...storm, action: BURNING}, ({areas, game, sourceToken}) => endTurn(areas, game, sourceToken, 0)),
    [[], ["completed"], 20, 26]);
  // A pick on a trigger whose effect lasts only while in the area is refused: that Action runs once per creature (runGroup).
  const held = {...storm, action: {...storm.action, effects: [{id: "stuck", type: "condition", conditionId: "restrained", metadata: {endsWhen: "leavesArea"}}]}};
  const {action} = lastingAreaFixture(t, {triggers: [held]});
  assert.deepEqual(validateActionDefinition(action.system.definition).errors.map(error => error.path),
    ["area.persistence.triggers.0.action.targeting.refinementPolicy"]);
});

test("a choice keeps a lasting area's trigger by its id: the area holds and runs only the kept one and those it does not list (S2, AL P4)", async t => {
  const stage = (id, value) => ({...(id ? {id} : {}), on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: `action:${id ?? "always"}`,
    damage: [{id: `${id ?? "always"}-damage`, expression: {type: "constant", value}, damageType: "fire", provenance: "spell-base"}]}});
  const {scene, targetActor, sourceToken, player, areas, intent, game, action} = lastingAreaFixture(t,
    {triggers: [stage("flames", 4), stage("frost", 2), stage(null, 1)]});
  action.system.definition.configuration = [{id: "pick", type: "option", label: "Pick", required: true,
    options: [{id: "flames", label: "Flames", value: "flames"}, {id: "frost", label: "Frost", value: "frost"}],
    effects: [{type: "keepEffect", effectIds: ["flames", "frost"]}]}];
  assert.deepEqual(validateActionDefinition(action.system.definition).errors, []);
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}, configuration: {choices: {pick: "frost"}}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  assert.deepEqual(scene.regions[0].flags.wildpath.area.persistence.triggers.map(trigger => trigger.id ?? null), ["frost", null]);
  await endTurn(areas, game, sourceToken, 0);
  assert.equal(targetActor.system.resources.health.value, 21, "the kept 2 and the unlisted 1; never the dropped 4");
  assert.equal(action.system.definition.area.persistence.triggers.length, 3, "its Item keeps all three");
  // A trigger's id is a non-empty string, as keepEffect lists it.
  const withId = id => ({...action.system.definition, area: {...action.system.definition.area, persistence: {
    ...action.system.definition.area.persistence, triggers: [{...stage(null, 1), id}]}}});
  assert.deepEqual([3, "", " "].map(id => validateActionDefinition(withId(id)).errors.map(error => error.path)),
    [["area.persistence.triggers.0.id"], ["area.persistence.triggers.0.id"], ["area.persistence.triggers.0.id"]]);
});

/** Each clock or shape update's operation on a Region, so a test sees whether each is marked as no GM drag (areaMove). */
const recordUpdates = region => {
  const operations = [];
  const update = region.update;
  region.update = function(changes, operation) {
    if ( ("shapes" in changes) || ("flags.wildpath.area.clock" in changes) ) operations.push(operation);
    return update.call(this, changes, operation);
  };
  return operations;
};
const startCasterTurn = (areas, game, token, round) => {
  game.combat.round = round;
  return areas.onTurn("turn.started", {combatant: {token, combat: game.combat}, context: {round, turn: 0}});
};

test("a clock's resize grows an emanation each tick up to its max, redrawn and entering whom it reaches; no update is a GM drag", async t => {
  // Eversmoking Bottle's smoke, by the round: 5 ft, then 15, then 25 (the far creature, 25 ft off), then no further.
  const {scene, far, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {shape: "emanation",
    triggers: [{on: ["area.entered"], action: BURNING}], persistence: {clock: {resize: {size: 10, max: 25}}}});
  await player.declareActionIntent({...intent, area: {points: []}});
  const [region] = scene.regions;
  const operations = recordUpdates(region);
  const flag = () => region.flags.wildpath.area;
  const sizes = [];
  const drawn = [];
  for ( const round of [1, 2, 3] ) {
    await startCasterTurn(areas, game, sourceToken, round);
    sizes.push(flag().size);
    drawn.push(region.shapes[0].offsets.length === areaFields(flag(), scene).length);
  }
  assert.deepEqual(sizes, [15, 25, 25], "10 ft a tick, kept at its max");
  assert.deepEqual(drawn, [true, true, true], "its Region drawn as it now is");
  assert.ok(region.shapes[0].offsets.length > 8, "wider than the 5-ft ring it was cast as");
  assert.equal(far.system.resources.health.value, 26, "the far creature entered once it reached it, and only then");
  assert.ok(operations.length && operations.every(operation => operation?.wildpath?.areaMove === true),
    "every clock update is the area's own move, not a GM drag (onRegionUpdated)");
});

test("a clock's resize ends an area at a size of 0 or a top at its bottom; its ends ends it at that many ticks", async t => {
  const ended = async (options, rounds) => {
    const {scene, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [], ...options});
    await player.declareActionIntent({...intent, area: {points: options.shape === "emanation" ? [] : [{x: 125, y: 25}]}});
    const [region] = scene.regions;
    const standing = [];
    for ( const round of Array.from({length: rounds}, (_, index) => index + 1) ) {
      await startCasterTurn(areas, game, sourceToken, round);
      standing.push(scene.regions.includes(region) ? (region.flags.wildpath.area.band.top ?? region.flags.wildpath.area.size) : null);
    }
    return [standing, region];
  };
  const [shrinking] = await ended({shape: "emanation", persistence: {clock: {resize: {size: -5}}}}, 2);
  assert.deepEqual(shrinking, [null, null], "a 5-ft aura shrinking 5 ft a tick ends at its first");
  const [sinking, wall] = await ended({persistence: {elevation: {bottom: 0, top: 20}, clock: {resize: {top: -10}}}}, 2);
  assert.deepEqual(sinking, [10, null], "its top falls 10 ft a tick, and at its bottom it ends");
  assert.equal(wall.elevation.top, 10, "its Region's top fell with it");
  const [fused] = await ended({persistence: {clock: {ends: 2}}}, 3);
  assert.deepEqual(fused, [0, null, null], "a fuse of two ticks");
});

test("a lasting area to the end of its user's next turn: placed on its own turn it outlives that turn's end, on another's not", async t => {
  const standing = async (duration, own) => {
    const {scene, sourceToken, targetToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [], persistence: {duration}});
    game.combat.combatant = {id: "c", tokenId: own ? sourceToken.id : targetToken.id};
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    const seen = [scene.regions.length];
    for ( const round of [1, 2] ) {
      game.combat.round = round;
      if ( round > 1 ) await startCasterTurn(areas, game, sourceToken, round), seen.push(scene.regions.length);
      await endTurn(areas, game, sourceToken, 0);
      seen.push(scene.regions.length);
    }
    return seen;
  };
  assert.deepEqual(await standing({unit: "turnEnd"}, true), [1, 1, 1, 0], "its next turn's end");
  assert.deepEqual(await standing({unit: "turnEnd"}, false), [1, 0, 0, 0], "its first turn's end after another's turn");
  assert.deepEqual(await standing({unit: "turnStart"}, true), [1, 1, 0, 0]);
});

test("a minute clock ticks on world time outside its caster's combat, 24 ticks a change at most; a round clock never does", async t => {
  const aged = async (clock, changes, {fighting=false, gm=true}={}) => {
    const {scene, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [], persistence: {clock}});
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    const [region] = scene.regions;
    const operations = recordUpdates(region);
    if ( fighting ) game.combats = [{...game.combat, started: true, combatants: [{tokenId: sourceToken.id, sceneId: scene.id}]}];
    if ( !gm ) game.user = game.users.get("player-a");
    for ( const seconds of changes ) await areas.onWorldTime(seconds);
    assert.ok(operations.every(operation => operation?.wildpath?.areaMove === true));
    return scene.regions.includes(region) ? areaTicks(region.flags.wildpath.area) : null;
  };
  const MINUTE = {every: {value: 1, units: "minutes"}};
  assert.equal(await aged(MINUTE, [30, 30, 60]), 2, "a minute a tick, carried across changes");
  assert.equal(await aged(MINUTE, [3600]), 24, "an hour's jump: 24 ticks, the rest dropped");
  assert.equal(await aged({}, [3600]), 0, "a round clock counts its caster's turns only");
  assert.equal(await aged(MINUTE, [600], {fighting: true}), 0, "its caster in a started combat: its turns count instead");
  assert.equal(await aged(MINUTE, [600], {gm: false}), 0, "only the active GM counts");
  assert.equal(await aged({...MINUTE, ends: 10}, [300, 300]), null, "a bottle's smoke dispersing after 10 minutes");
});

/** An area.ended trigger dealing 1 + the area's age (a homebrew fused bomb; Delayed Blast Fireball's explosion). */
const BURST_AT_END = {on: ["area.ended"], action: {...BURNING, id: "action:explode", damage: [{id: "blast", damageType: "fire",
  provenance: "spell-base", expression: {type: "add", terms: [{type: "constant", value: 1}, {type: "context", path: "area.ticks"}]}}]}};

test("an area's end answers area.ended once, with its age, after its light is gone; nothing before it ends", async t => {
  const {scene, targetActor, far, sourceToken, player, gm, areas, intent, game} = lastingAreaFixture(t,
    {triggers: [BURST_AT_END], persistence: {clock: {at: "turn.ended"}}, light: {bright: 20, dim: 40}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  for ( const round of [1, 2] ) {
    game.combat.round = round;
    await endTurn(areas, game, sourceToken, 0);
  }
  assert.equal(targetActor.system.resources.health.value, 24, "it waits for its end");
  const [region] = scene.regions;
  assert.equal(scene.lights.size, 1);
  const lightsWhenRun = [];
  const resolve = gm.resolveAuthorityAction;
  gm.resolveAuthorityAction = async options => {
    lightsWhenRun.push(scene.lights.size);
    return resolve.call(gm, options); };
  await endArea(areas, region);
  assert.deepEqual(lightsWhenRun, [0], "one Action, once its light has gone");
  assert.equal(targetActor.system.resources.health.value, 21, "1 + 2 ticks");
  assert.equal(far.system.resources.health.value, 30, "outside it, untouched");
});

test("area.ended: a spent budget's end still answers it; a pending opening, a Scene gone and an emanation's lost anchor answer nothing", async t => {
  const ended = async (setup, shape="radial") => {
    const fixture = lastingAreaFixture(t, {shape, triggers: [BURST_AT_END], persistence: {budget: {damage: 5}}});
    await fixture.player.declareActionIntent({...fixture.intent, area: {points: (shape === "emanation") ? [] : [{x: 125, y: 25}]}});
    const [region] = fixture.scene.regions;
    setup(region.flags.wildpath.area, fixture);
    await endArea(fixture.areas, region);
    return fixture.targetActor.system.resources.health.value;
  };
  assert.equal(await ended(flag => { flag.dealt = 5; }), 23, "its budget dealt in all: its end, as any, explodes (1 + 0 ticks)");
  assert.equal(await ended(flag => { flag.pending = true; }), 24, "an opening never opened");
  assert.equal(await ended((flag, {game, scene}) => game.scenes.delete(scene.id)), 24, "its Scene deleted");
  assert.equal(await ended((flag, {scene, sourceToken}) => scene.tokens.splice(scene.tokens.indexOf(sourceToken), 1), "emanation"), 24,
    "the Token it surrounded is gone");
});

/** A glyph of `springs` (Symbol's, a homebrew rune trap): its trigger, with no Action by default, only springs it. */
const glyph = ({leaves=null, springs=1, trigger={on: ["area.entered"]}}={}) => ({triggers: [trigger],
  persistence: {budget: {springs, ...(leaves ? {leaves} : {})}}});
/** What the glyph leaves: a 15-ft radial area lasting 2 rounds that burns everyone in it as it appears. */
const EMBERS = {shape: "radial", size: {value: 15, unit: "ft"}, persistence: {duration: {unit: "round", value: 2},
  triggers: [{on: ["area.created"], action: BURNING}]}};
const health = actor => actor.system.resources.health.value;

test("a glyph springs once on an action-less trigger, ends, and leaves a radial area at its center that burns everyone in it and expires", async t => {
  const {scene, targetActor, far, farToken, player, areas, intent, game} = lastingAreaFixture(t, glyph({leaves: EMBERS}));
  // On field (4,0): its 5 ft covers the far creature at (5,0), not the target at (1,0).
  await player.declareActionIntent({...intent, area: {points: [{x: 225, y: 25}]}});
  assert.deepEqual([health(targetActor), health(far)], [30, 24], "the cast's own burst");
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  assert.deepEqual(flag.persistence.budget, {damage: 0, springs: 1, leaves: EMBERS}, "the Region keeps its springs and what it leaves");
  // What it leaves acting on the mover is the step's result, so a voluntary move stops there (resolveAreaCrossings).
  assert.equal((await areas.apply(region, flag, farToken, "area.entered")).length, 1, "stepped on, only its leavings act");
  assert.equal(region.flags.wildpath.area.sprung, 1);
  assert.equal(scene.regions.length, 1);
  const [left] = scene.regions;
  assert.notEqual(left, region, "the glyph is gone, its leavings in its place");
  assert.deepEqual([health(targetActor), health(far)], [26, 20], "everyone in 15 ft of its center burns as it appears");
  const area = left.flags.wildpath.area;
  assert.deepEqual([area.shape, area.size, area.parentRegionId ?? null, area.castLevel, area.band, area.sourceTokenId],
    ["radial", 15, null, flag.castLevel, flag.band, "source-token"], "standing alone, its caster's, at its band and cast level");
  assert.deepEqual([areaExpired(area, {...game.combat, round: 2}), areaExpired(area, {...game.combat, round: 3})], [false, true],
    "its rounds count in its caster's combat, so it expires");
  assert.deepEqual(await areas.apply(region, flag, farToken, "area.entered"), [], "spent, the glyph answers nothing more");
  assert.deepEqual([scene.regions.length, health(far)], [1, 20], "and leaves nothing again");
});

test("what a glyph leaves works out a duration that is a ValueExpression as it appears, so it still expires", async t => {
  // Its fixture casts at no level, so a plain product stands in for a cast-level or class-level expression.
  const leaves = {...EMBERS, persistence: {...EMBERS.persistence, duration: {unit: "round", value: {type: "multiply", terms: [2, 3]}}}};
  const {scene, farToken, player, areas, intent} = lastingAreaFixture(t, glyph({leaves}));
  await player.declareActionIntent({...intent, area: {points: [{x: 225, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  flag.actionTags = ["rune"];
  await areas.apply(region, flag, farToken, "area.entered");
  assert.notEqual(scene.regions[0], region);
  assert.deepEqual(scene.regions[0].flags.wildpath.area.actionTags, ["rune"], "ends.ownAreas picks it by its Action's tags still");
  assert.deepEqual(scene.regions[0].flags.wildpath.area.persistence.duration, {unit: "round", value: 6},
    "a number areaExpired reads");
});

test("a glyph whose last spring also deals the last of its damage budget still leaves its area", async t => {
  const {scene, targetActor, far, farToken, player, areas, intent} = lastingAreaFixture(t, {triggers: [{on: ["area.entered"], action: BURNING}],
    persistence: {budget: {damage: 4, springs: 1, leaves: EMBERS}}});
  await player.declareActionIntent({...intent, area: {points: [{x: 225, y: 25}]}});
  const [region] = scene.regions;
  assert.equal((await areas.apply(region, region.flags.wildpath.area, farToken, "area.entered")).length, 2, "its own burn, then its leavings'");
  assert.equal(scene.regions.length, 1);
  assert.notEqual(scene.regions[0], region, "its leavings stand in its place");
  assert.deepEqual([health(targetActor), health(far)], [26, 16], "the mover burns twice, the target once as the leavings appear");
});

test("two creatures stepping onto a one-spring glyph at once spring it once (its count is queued per area)", async t => {
  const {scene, targetActor, far, targetToken, farToken, player, areas, intent} = lastingAreaFixture(t,
    glyph({trigger: {on: ["area.entered"], action: BURNING}}));
  await player.declareActionIntent({...intent, area: {points: [{x: 225, y: 25}]}});
  const [region] = scene.regions;
  // A server round trip: one step's count is not back on the Region before the other step reads it.
  const write = region.update;
  region.update = async function (changes, operation) {
    await new Promise(resolve => setTimeout(resolve, 5));
    return write.call(this, changes, operation);
  };
  const flag = region.flags.wildpath.area;
  const states = await Promise.all([targetToken, farToken].map(token => areas.apply(region, flag, token, "area.entered")));
  assert.deepEqual(states.map(list => list.length), [1, 0], "the first burns, the second finds it spent");
  assert.deepEqual([health(targetActor), health(far), scene.regions.length], [26, 24, 0], "and it ended");
});

test("a glyph ended before it springs leaves nothing; one spring on a caster's turn passes the creatures after it by", async t => {
  const dispelled = lastingAreaFixture(t, glyph({leaves: EMBERS}));
  await dispelled.player.declareActionIntent({...dispelled.intent, area: {points: [{x: 225, y: 25}]}});
  const [region] = dispelled.scene.regions;
  await endArea(dispelled.areas, region);
  await dispelled.areas.apply(region, region.flags.wildpath.area, dispelled.farToken, "area.entered");
  assert.deepEqual([dispelled.scene.regions.length, health(dispelled.targetActor)], [0, 30], "Dispel Magic first: no leavings");

  const {scene, targetActor, far, farToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t,
    glyph({trigger: {on: ["turn.ended"], turnOf: "source", action: BURNING}}));
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  farToken.getOccupiedGridSpaceOffsets = () => [{i: 3, j: 0}];
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1, "one Action");
  assert.deepEqual([health(targetActor), health(far), scene.regions.length], [20, 30, 0],
    "the target (the cast's 6, then 4) springs it; the creature after it is passed by, and it ended");
});

test("a caster-turn trigger giving what it holds only while in the area resolves once per creature, each stamped with its Region", async t => {
  const webs = {on: ["turn.ended"], turnOf: "source", action: {schemaVersion: 1, id: "action:webs", label: "Webs", costs: {allOf: []},
    effects: [{id: "stuck", type: "condition", conditionId: "restrained", metadata: {endsWhen: "leavesArea"}}]}};
  const {scene, targetActor, far, farToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [webs]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  farToken.getOccupiedGridSpaceOffsets = () => [{i: 3, j: 0}];
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 2, "one Action per creature");
  for ( const actor of [targetActor, far] ) {
    assert.deepEqual([...actor.effects].filter(effect => effect.system?.type === "restrained")
      .map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId), [scene.regions[0].id]);
  }
});

test("once per turn keys a move on the creature's own combat, as its turn does, not the one the GM's tracker shows", async t => {
  const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t, {on: ["area.entered", "turn.started"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  const own = {id: "combat-own", round: 3, turn: 0, started: true, combatants: [{tokenId: targetToken.id, sceneId: scene.id}]};
  game.combats = [game.combat, own];
  await areas.onTurn("turn.started", {combatant: {token: targetToken, combat: own}, context: {round: 3, turn: 0}});
  assert.equal(targetActor.system.resources.health.value, 20, "starting its turn in its own combat");
  assert.deepEqual(await areas.apply(region, flag, targetToken, "area.entered"), [], "stepping out and back in the same turn");
  assert.equal(targetActor.system.resources.health.value, 20);
});

test("a Heavily Obscured lasting area (Fog Cloud) hides a creature in it from sight, but not from Blindsight", async t => {
  const {heavilyObscuredAt} = await import("../module/adapters/foundry-v14-persistent-areas.mjs");
  const {attackSight} = await import("../module/adapters/foundry-v14-senses.mjs");
  const {scene, targetToken, farToken, player, intent} = lastingAreaFixture(t);
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  assert.equal(heavilyObscuredAt(targetToken), false, "an area that doesn't obscure hides nothing");
  region.flags.wildpath.area.persistence.obscures = "heavily";
  assert.deepEqual([heavilyObscuredAt(targetToken), heavilyObscuredAt(farToken)], [true, false]);
  const {areaObscurityAt} = await import("../module/adapters/foundry-v14-persistent-areas.mjs");
  const {obscurityAt} = await import("../module/adapters/foundry-v14-senses.mjs");
  assert.deepEqual([areaObscurityAt(targetToken), obscurityAt(targetToken), obscurityAt(farToken)], ["heavily", "heavily", null]);
  // A Lightly Obscured area (Web) hides no one, but obscures a creature in it in Bright Light (Nature's Mantle).
  region.flags.wildpath.area.persistence.obscures = "lightly";
  assert.deepEqual([heavilyObscuredAt(targetToken), areaObscurityAt(targetToken), obscurityAt(targetToken), obscurityAt(farToken)],
    [false, "lightly", "lightly", null]);
  region.flags.wildpath.area.persistence.obscures = "heavily";
  // Its area's flag keeps either degree it was cast with.
  const web = lastingAreaFixture(t, {obscures: "lightly"});
  await web.player.declareActionIntent({...web.intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(web.scene.regions[0].flags.wildpath.area.persistence.obscures, "lightly");
  const creature = senses => ({statuses: new Set(), system: {senses}});
  const sight = senses => attackSight({attacker: creature(senses), target: creature({}), attackerToken: farToken, targetToken, distance: 10});
  assert.deepEqual(sight({truesight: 120}), {seesTarget: false, seenByTarget: false, targetHidden: true, attackerHidden: true},
    "Truesight doesn't see through fog, and the one in it sees nothing out");
  assert.equal(sight({blindsight: 30}).seesTarget, true, "Blindsight within range ignores it");
});

test("a lasting area keeps the slot it was cast with: its stored repeat is the configured one (3d10)", async t => {
  const {scene, areas, sourceToken} = lastingAreaFixture(t);
  const fields = [{i: 2, j: 0}];
  const repeat = dice => ({schemaVersion: 1, id: "action:moonbeam:lasting", costs: {allOf: []}, save: {ability: "fortitude", dc: {value: 15}},
    damage: [{id: "damage-1", expression: {type: "dice", number: dice, faces: 10}, damageType: "radiant"}]});
  const moonbeam = dice => ({id: "action:moonbeam", label: "Moonbeam", area: {shape: "radial", size: {value: 5, unit: "ft"},
    persistence: {duration: {unit: "round", value: 10}, triggers: [{on: ["area.entered", "turn.ended"], action: repeat(dice)}]}}});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields}, definition: moonbeam(2),
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel: 3, effectiveDefinition: moonbeam(3)}}});
  const [trigger] = region.flags.wildpath.area.persistence.triggers;
  assert.deepEqual([trigger.action.damage[0].expression.number, region.flags.wildpath.area.castLevel], [3, 3]);
});

test("moving a lasting area takes its fields and its cast level along, and a creature it moves onto saves", async t => {
  const {scene, areas, sourceToken, targetActor, targetToken} = lastingAreaFixture(t, {on: ["area.entered"]});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 9, y: 9}]},
    definition: {id: "action:burn", label: "Burn", area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {
      duration: {unit: "round", value: 10}, triggers: [{on: ["area.entered"], action: BURNING}]}}},
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel: 3}}});
  const health = targetActor.system.resources.health.value;
  // Onto the target's own field: it enters the area ("when it moves into its space").
  const onto = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(targetToken).footprint.fields;
  await areas.move({options: {areaMove: {sceneId: scene.id, regionId: region.id, fields: onto}}});
  assert.deepEqual(region.flags.wildpath.area.fields, onto, "the area's fields are where it was moved");
  assert.equal(region.shapes[0].offsets.length, onto.length, "and Foundry draws it there");
  assert.equal(targetActor.system.resources.health.value, health - 4, "the creature it moved onto takes its damage");
  assert.equal(region.flags.wildpath.area.persistence.triggers[0].action.id, BURNING.id, "its triggers go with it");
});

test("a lasting area's blocks: a list of wall senses, on an area placed where it stays only", () => {
  const area = (persistence, shape="wall") => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape, size: {value: 30, unit: "ft"}, persistence}});
  const reasons = (...args) => validateActionDefinition(area(...args)).errors.map(error => error.path);
  assert.deepEqual(reasons({blocks: ["move", "sight"]}), []);
  assert.deepEqual([reasons({blocks: ["move", "smell"]}), reasons({blocks: []}), reasons({blocks: "move"})],
    [["area.persistence.blocks"], ["area.persistence.blocks"], ["area.persistence.blocks"]], "only Wall senses, at least one");
  assert.deepEqual(reasons({blocks: ["move"]}, "emanation"), ["area.persistence.blocks"], "an emanation moves with its creature");
  assert.deepEqual(reasons({blocks: ["move"], onObject: "on-object"}, "radial"), ["area.persistence.blocks"], "nor one cast on an object");
  const summon = {schemaVersion: 1, id: "action:s", label: "S", costs: {allOf: []}, summon: {actorRef: "Actor.x",
    area: {shape: "emanation", size: {value: 5, unit: "ft"}, persistence: {blocks: ["move"]}}}};
  assert.ok(validateActionDefinition(summon).errors.some(error => error.path === "summon.area.persistence.blocks"), "nor a summon's carried area");
});

test("a lasting area's walls: \"open\" only, not beside blocks, on an area placed where it stays only", () => {
  const area = (persistence, shape="line") => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape, size: {value: 30, unit: "ft"}, persistence}});
  const reasons = (...args) => validateActionDefinition(area(...args)).errors.map(error => error.path);
  assert.deepEqual(reasons({walls: "open"}), []);
  assert.deepEqual([reasons({walls: "block"}), reasons({walls: true})], [["area.persistence.walls"], ["area.persistence.walls"]]);
  assert.deepEqual(reasons({walls: "open", blocks: ["move"]}), ["area.persistence.walls"], "it opens walls or raises its own");
  assert.deepEqual(reasons({walls: "open"}, "emanation"), ["area.persistence.walls"], "an emanation moves with its creature");
  assert.deepEqual(reasons({walls: "open", onObject: "on-object"}, "radial"), ["area.persistence.walls"], "nor one cast on an object");
  const summon = {schemaVersion: 1, id: "action:s", label: "S", costs: {allOf: []}, summon: {actorRef: "Actor.x",
    area: {shape: "emanation", size: {value: 5, unit: "ft"}, persistence: {walls: "open"}}}};
  assert.ok(validateActionDefinition(summon).errors.some(error => error.path === "summon.area.persistence.walls"), "nor a summon's carried area");
});

test("a lasting area's sourceRules are a list of RuleElements the engine knows", () => {
  const extra = {schemaVersion: 1, id: "hit", type: "ExtraDamage", data: {domains: ["damage"], expression: {type: "dice", number: 2, faces: 8},
    damageTypes: ["acid", "cold"]}};
  const reasons = sourceRules => validateActionDefinition({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape: "emanation", size: {value: 15, unit: "ft"}, persistence: {sourceRules}}}).errors.map(error => error.path);
  assert.deepEqual([reasons([extra]), reasons(undefined)], [[], []]);
  assert.deepEqual([reasons(extra), reasons([{schemaVersion: 1, id: "x", type: "Unknown", data: {}}])],
    [["area.persistence.sourceRules"], ["area.persistence.sourceRules.0"]]);
});

test("includesSpace is a boolean on an area that surrounds a Token, a size-0 lasting emanation does not need it, and mover is \"anchor\" or \"creature\" on its entering or leaving", () => {
  const area = (persistence, shape="emanation", size=5) => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape, size: {value: size, unit: "ft"}, persistence}});
  const reasons = (...args) => validateActionDefinition(area(...args)).errors.map(error => error.path);
  assert.deepEqual([reasons({includesSpace: true}), reasons({includesSpace: false}), reasons({includesSpace: true, onObject: "o"}, "radial"),
    reasons({includesSpace: "yes"}), reasons({includesSpace: true}, "radial")],
  [[], [], [], ["area.persistence.includesSpace"], ["area.persistence.includesSpace"]],
  "a boolean, true only on an emanation or an area cast on an object");
  // An area covering nobody still sheds its light and holds concentration (shedLight), so size 0 alone is valid.
  const light = {light: {bright: 20, dim: 40}, concentration: true};
  assert.deepEqual([reasons(light, "emanation", 0), reasons({includesSpace: true}, "emanation", 0)], [[], []],
    "a size-0 lasting emanation that only sheds light from its creature");
  const summon = {schemaVersion: 1, id: "action:s", label: "S", costs: {allOf: []}, summon: {actorRef: "Actor.x",
    area: {shape: "emanation", size: {value: 0, unit: "ft"}, persistence: {light: {bright: 10, dim: 20}}}}};
  assert.deepEqual(validateActionDefinition(summon).errors.filter(error => error.path.startsWith("summon.area")), [], "a summon's carried area of size 0 too");
  const trigger = (fields, on=["area.entered"]) => ({includesSpace: true, triggers: [{on, action: BURNING, ...fields}]});
  assert.deepEqual([reasons(trigger({mover: "anchor"})), reasons(trigger({mover: "anchor"}, ["area.exited", "area.entered"])),
    reasons(trigger({mover: "anchor"}, ["area.entered"]), "radial").filter(path => path.endsWith("mover")),
    reasons(trigger({mover: "anchor"}, ["area.entered", "turn.started"])), reasons(trigger({mover: "other"})),
    reasons(trigger({mover: "creature"})), reasons(trigger({mover: "creature"}, ["turn.ended"]))],
  [[], [], ["area.persistence.triggers.0.mover"], ["area.persistence.triggers.0.mover"], ["area.persistence.triggers.0.mover"],
    [], ["area.persistence.triggers.0.mover"]],
  "only \"anchor\" or \"creature\", only on entering or leaving, only on an area that moves with its Token");
});

/**
 * A lasting area fixture whose Scene keeps Wall documents and whose Tokens move: each Token's footprint follows its x/y
 * (50-px fields, field {x, y} the offset {i: x, j: y}) and its update moves it.
 */
function walledAreaFixture(t, options) {
  const fixture = lastingAreaFixture(t, options);
  const {scene} = fixture;
  const created = scene.createEmbeddedDocuments;
  scene.walls = [];
  fixture.log = [];
  scene.createEmbeddedDocuments = async (type, data) => {
    if ( type !== "Wall" ) return created(type, data);
    fixture.log.push("walls");
    const walls = data.map((source, index) => ({id: `wall-${scene.walls.length + index + 1}`, ...structuredClone(source)}));
    scene.walls.push(...walls);
    return walls;
  };
  scene.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "Wall");
    await null; // a database round trip, as Foundry's
    // Foundry refuses to delete a document that is already gone.
    assert.ok(ids.every(id => scene.walls.some(wall => wall.id === id)), `no wall is deleted twice: ${ids}`);
    scene.walls = scene.walls.filter(wall => !ids.includes(wall.id));
  };
  scene.updateEmbeddedDocuments = async (type, updates) => {
    assert.equal(type, "Wall");
    for ( const {_id, ...changes} of updates ) {
      const wall = scene.walls.find(entry => entry.id === _id);
      for ( const [path, value] of Object.entries(changes) ) {
        const keys = path.split(".");
        const last = keys.pop();
        keys.reduce((node, key) => (node[key] ??= {}), wall)[last] = value;
      }
    }
  };
  Object.assign(scene.grid, {getTopLeftPoint: ({i, j}) => ({x: i * 50, y: j * 50}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 50 * 5})});
  for ( const token of scene.tokens ) Object.assign(token, {width: 1, height: 1, updates: [],
    getCenterPoint(data={}) { return {x: (data.x ?? this.x) + 25, y: (data.y ?? this.y) + 25}; },
    getOccupiedGridSpaceOffsets(data={}) { return [{i: Math.floor((data.x ?? this.x) / 50), j: Math.floor((data.y ?? this.y) / 50)}]; },
    async update(data, operation) {
      fixture.log.push(`moved ${this.id}`);
      this.updates.push({data, operation});
      Object.assign(this, data);
    }});
  return fixture;
}

/** A Wall of Ice-like area: three fields down column 3, blocking movement and sight. */
const ICE_WALL = {id: "action:ice-wall", label: "Ice Wall", area: {shape: "wall", size: {value: 15, unit: "ft"},
  persistence: {duration: {unit: "round", value: 10}, blocks: ["move", "sight"]}}};
const ICE_FIELDS = [{x: 3, y: 2}, {x: 3, y: 3}, {x: 3, y: 4}];

test("a blocking area (persistence.blocks) pushes the creatures in it aside, then walls its outline; its Region's end removes only its walls", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken} = fixture;
  sourceToken.level = "level-1";
  Object.assign(targetToken, {x: 150, y: 150, level: "level-1"});
  scene.walls.push({id: "hand-drawn", c: [0, 0, 0, 50], flags: {}}, {id: "other-area", c: [0, 0, 50, 0], flags: {wildpath: {areaRegion: "region-9"}}});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: ICE_WALL,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual(region.flags.wildpath.area.persistence.blocks, ["move", "sight"], "its flag keeps what its walls block");
  assert.deepEqual(fixture.log, ["moved target-token", "walls"], "the creature steps out before any wall stands");
  assert.deepEqual(targetToken.updates.map(update => [update.data, update.operation.wildpath.movementKind]), [[{x: 100, y: 100}, "forced"]],
    "to the nearest free space beside the wall (field 2, 2: not one of its own), as forced movement");
  const own = scene.walls.filter(wall => wall.flags?.wildpath?.areaRegion === region.id);
  assert.equal(own.length, 8, "three fields in a column: eight outline edges");
  assert.deepEqual([...new Set(own.map(wall => [wall.move, wall.sight, wall.light, wall.sound, wall.dir, wall.levels.join()].join()))],
    ["20,20,0,0,0,level-1"], "two-way, the listed senses only, on the caster's Level");
  assert.equal(scene.walls.length, 10);
  await areas.onRegionDeleted(region);
  assert.deepEqual(scene.walls.map(wall => wall.id), ["hand-drawn", "other-area"], "a hand-drawn wall and another area's stay");
});

test("a blocking area's walls stand the whole height of its Level: a flier above its band steps out, a creature on another Level stays", async t => {
  const band = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, elevation: {bottom: 0, top: 10}}}};
  for ( const [level, moved] of [["level-1", 1], ["level-2", 0]] ) {
    const {scene, areas, sourceToken, targetToken} = walledAreaFixture(t);
    sourceToken.level = "level-1";
    Object.assign(targetToken, {x: 150, y: 150, elevation: 30, level});
    await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: band,
      sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
    assert.equal(targetToken.updates.length, moved, `on ${level}`);
  }
});

test("a blocking area pushes no creature on another plane than its caster: an Ethereal one stays, until the caster is Ethereal too", async t => {
  for ( const [casterStatuses, moved] of [[[], 0], [["ethereal"], 1]] ) {
    const fixture = walledAreaFixture(t);
    const {scene, areas, sourceToken, targetToken} = fixture;
    Object.assign(targetToken, {x: 150, y: 150});
    targetToken.actor.statuses = new Set(["ethereal"]);
    sourceToken.actor.statuses = new Set(casterStatuses);
    await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: ICE_WALL,
      sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
    assert.equal(targetToken.updates.length, moved, `a caster with [${casterStatuses}]`);
    assert.ok(fixture.log.includes("walls"), "the walls stand either way");
  }
});

test("a blocking area pushes no Token its rules leave untouched by the area's Action: an object (another wall's section) stays", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken} = fixture;
  Object.assign(targetToken, {x: 150, y: 150});
  targetToken.actor.unaffectingRule = definition => unaffectingRule([{ruleElements: [OBJECT_RULE], source: {name: "Section"}}], definition);
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: ICE_WALL,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual(fixture.log, ["walls"], "the walls stand, the object is not moved");
});

test("an area without blocks raises no walls and moves nobody, as before", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken} = fixture;
  Object.assign(targetToken, {x: 150, y: 150});
  const {blocks: _blocks, ...persistence} = ICE_WALL.area.persistence;
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS},
    definition: {...ICE_WALL, area: {...ICE_WALL.area, persistence}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual([fixture.log, scene.walls], [[], []]);
});

test("a blocking area stays where it was made: a GM drag is drawn back, and its Action's move is refused before anything is spent", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken} = fixture;
  const warned = t.mock.method(console, "warn", () => {});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: ICE_WALL,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const drawn = structuredClone(region.shapes);
  region.shapes = [{type: "grid", offsets: [{i: 9, j: 9}]}];
  assert.deepEqual(await areas.onRegionUpdated(region, {shapes: region.shapes}), []);
  assert.deepEqual([region.shapes, region.flags.wildpath.area.fields], [drawn, ICE_FIELDS], "drawn back on its own fields");
  assert.match(String(warned.mock.calls.at(-1)?.arguments[0]), /WILDPATH\.NOTICE\.AreaFixed/, "and the GM is told");
  // Without blocks the drag moves it, as before.
  delete region.flags.wildpath.area.persistence.blocks;
  region.shapes = [{type: "grid", offsets: [{i: 9, j: 9}]}];
  await areas.onRegionUpdated(region, {shapes: region.shapes});
  assert.deepEqual(region.flags.wildpath.area.fields, [{x: 9, y: 9}]);
  region.flags.wildpath.area.persistence.blocks = ["move"];

  const mover = {schemaVersion: 1, id: "action:move-wall", label: "Move Wall", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    targeting: {type: "none"}, moveArea: {of: ICE_WALL.id, distance: 60}};
  const moving = syntheticRuntimeFixture(t, mover);
  moving.scene.grid.measurePath = ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 50 * 5});
  moving.scene.regions = [{...region, flags: {wildpath: {area: {...region.flags.wildpath.area, sourceActorRef: moving.sourceActor.uuid,
    fields: ICE_FIELDS, shape: "radial", size: 5}}}}];
  const use = () => foundryActionIntentToStagedOptions({senderUserId: "player-a", game: moving.game,
    intent: {...moving.intent, area: {points: [{x: 175, y: 175}]}}});
  const refused = await use();
  assert.deepEqual([refused.ok, refused.reason], [false, "WILDPATH.REFUSAL.AreaFixed"]);
  assert.equal(moving.sourceActor.system.resources.action.value, 1, "its Action is not spent");
  delete moving.scene.regions[0].flags.wildpath.area.persistence.blocks;
  const moved = await use();
  assert.equal(moved.ok, true, `an area without blocks moves: ${moved.reason}`);
  // A ring is laid out at its new place as hollow as it was made (its flag's width).
  Object.assign(moving.scene.regions[0].flags.wildpath.area, {size: 10, width: 5});
  const ring = await use();
  assert.equal(ring.options.areaMove.fields.length, 25 - 9, "a 5x5 block less its 3x3 middle");
  delete moving.scene.regions[0].flags.wildpath.area.width;
  assert.equal((await use()).options.areaMove.fields.length, 25, "filled without one");
});

/** Wall of Ice-like sections: 10 feet each, AC 12 and 30 HP, immune to cold and vulnerable to fire. */
const ICE_SECTIONS = {size: 10, ac: 12, hp: 30, ruleElements: [
  {schemaVersion: 1, id: "section-immune", type: "GrantImmunity", data: {damageTypes: ["cold"]}},
  {schemaVersion: 1, id: "section-vulnerable", type: "GrantVulnerability", data: {damageTypes: ["fire"]}}]};

/** walledAreaFixture whose Scene also makes and deletes Tokens, and whose Actor class makes world Actors (game.actors). */
function sectionedFixture(t) {
  const fixture = walledAreaFixture(t);
  const {scene, game} = fixture;
  const [create, remove] = [scene.createEmbeddedDocuments, scene.deleteEmbeddedDocuments];
  scene.createEmbeddedDocuments = async (type, data) => {
    if ( type !== "Token" ) return create(type, data);
    fixture.log.push("tokens");
    const tokens = data.map((source, index) => ({id: `section-${scene.tokens.length + index + 1}`, parent: scene, ...structuredClone(source)}));
    scene.tokens.push(...tokens);
    return tokens;
  };
  scene.deleteEmbeddedDocuments = async (type, ids) => {
    if ( type !== "Token" ) return remove(type, ids);
    assert.ok(ids.every(id => scene.tokens.some(token => token.id === id)), `no Token is deleted twice: ${ids}`);
    for ( const id of ids ) scene.tokens.splice(scene.tokens.findIndex(token => token.id === id), 1);
  };
  game.actors = new Map();
  const saved = globalThis.CONFIG;
  t.after(() => { globalThis.CONFIG = saved; });
  globalThis.CONFIG = {...(saved ?? {}), Actor: {documentClass: {async create(data) {
    fixture.log.push("actor");
    const actor = {id: `actor-${game.actors.size + 1}`, source: structuredClone(data),
      async getTokenDocument(tokenData, {parent}) {
        assert.equal(parent, scene);
        return {toObject: () => ({...structuredClone(data.prototypeToken), actorId: this.id, ...structuredClone(tokenData)})};
      },
      async delete() { game.actors.delete(this.id); }};
    game.actors.set(actor.id, actor);
    return actor;
  }}}};
  return fixture;
}

test("a wall in sections (persistence.sections): one object Actor, a Token and its own walls per section; its Region's end removes them all", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas, sourceToken, targetToken, game} = fixture;
  sourceToken.level = "level-1";
  Object.assign(targetToken, {x: 150, y: 150, level: "level-1"});
  scene.walls.push({id: "hand-drawn", c: [0, 0, 0, 50], flags: {}});
  const definition = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, sections: ICE_SECTIONS}}};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual(fixture.log, ["moved target-token", "actor", "tokens", "walls"], "the creature steps out before anything stands");
  assert.deepEqual(region.flags.wildpath.area.persistence.sections, ICE_SECTIONS, "its flag keeps the sections");
  const actor = game.actors.get(region.flags.wildpath.area.sectionActorId);
  assert.deepEqual(actor.source, objectActorData(ICE_SECTIONS, "Ice Wall"));
  const sections = scene.tokens.filter(token => token.flags?.wildpath?.section);
  assert.deepEqual(sections.map(token => [token.x, token.y, token.width, token.height]), [[150, 100, 1, 2], [150, 200, 1, 1]],
    "three fields in 10-foot sections: one over the first two, one over the last");
  assert.deepEqual(sections.map(token => [token.flags.wildpath.section, token.flags.wildpath.leavesAtDeath, token.actorId,
    token.actorLink, token.disposition, token.level]),
  [[{regionId: region.id, index: 0}, true, actor.id, false, 0, "level-1"], [{regionId: region.id, index: 1}, true, actor.id, false, 0, "level-1"]],
  "unlinked and neutral, each knowing its section, and leaving at its death");
  assert.deepEqual(sections.map(token => token.texture?.src), [OBJECT_IMG, OBJECT_IMG], "a standing object's image, not the creature silhouette");
  const own = section => scene.walls.filter(wall => (wall.flags?.wildpath?.areaRegion === region.id) && (wall.flags.wildpath.section === section));
  assert.deepEqual([own(0).length, own(1).length], [12, 8], "each section's own outline, a movement and a sight wall per edge");
  assert.equal(scene.walls.length, 21);
  scene.tokens.push({id: "bystander", flags: {}});
  await areas.onRegionDeleted(region);
  assert.deepEqual(scene.walls.map(wall => wall.id), ["hand-drawn"], "its walls go, a hand-drawn one stays");
  assert.equal(scene.tokens.some(token => token.flags?.wildpath?.section), false, "its sections' Tokens go");
  assert.ok(scene.tokens.some(token => token.id === "bystander"));
  assert.equal(game.actors.size, 0, "and the Actor they stood for");
});

/** A sectioned Ice Wall cast in sectionedFixture: its Region, its section Tokens and a helper for a section's walls. */
async function castSections(fixture) {
  const {scene, areas, sourceToken} = fixture;
  sourceToken.level = "level-1";
  scene.walls.push({id: "hand-drawn", c: [0, 0, 0, 50], flags: {}});
  const definition = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, sections: ICE_SECTIONS}}};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const own = section => scene.walls.filter(wall => (wall.flags?.wildpath?.areaRegion === region.id) && (wall.flags.wildpath.section === section));
  return {region, sections: scene.tokens.filter(token => token.flags?.wildpath?.section), own};
}

test("a section's Token deleted opens that section: its own walls go, its neighbour's and a hand-drawn wall stay (wave D A15)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas, game, targetToken} = fixture;
  const {region, sections, own} = await castSections(fixture);
  assert.deepEqual([own(0).length, own(1).length], [12, 8]);
  // Foundry's deleteToken hook runs on every client after the Token is gone; only the active GM opens the section.
  await scene.deleteEmbeddedDocuments("Token", [sections[0].id]);
  const activeGM = game.users.activeGM;
  game.users.activeGM = {id: "someone-else"};
  await areas.onTokenDeleted(sections[0]);
  assert.equal(own(0).length, 12, "not on a client other than the active GM");
  game.users.activeGM = activeGM;
  await areas.onTokenDeleted(sections[0]);
  assert.deepEqual([own(0).length, own(1).length], [0, 8], "the section's walls go, its neighbour's stay");
  assert.ok(scene.walls.some(wall => wall.id === "hand-drawn"));
  await areas.onTokenDeleted(targetToken);
  assert.equal(scene.walls.length, 9, "a creature's Token leaving opens nothing");
  // The Region's end then deletes the rest, never a wall twice (the fixture refuses it).
  await areas.onRegionDeleted(region);
  assert.deepEqual(scene.walls.map(wall => wall.id), ["hand-drawn"]);
  await areas.onTokenDeleted(sections[1]);
  assert.deepEqual(scene.walls.map(wall => wall.id), ["hand-drawn"], "a section Token its Region's end removed finds no walls left");
});

test("a pasted copy of a section Token deleted leaves the section standing in its original closed (wave D A15 review)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas} = fixture;
  const {sections, own} = await castSections(fixture);
  // Foundry's copy and paste keeps the Token's flags.
  const copy = {...sections[0], id: "section-0-copy", flags: structuredClone(sections[0].flags)};
  scene.tokens.push(copy);
  await scene.deleteEmbeddedDocuments("Token", [copy.id]);
  await areas.onTokenDeleted(copy);
  assert.equal(own(0).length, 12, "the original still stands, so its walls stay");
  await scene.deleteEmbeddedDocuments("Token", [sections[0].id]);
  await areas.onTokenDeleted(sections[0]);
  assert.deepEqual([own(0).length, own(1).length], [0, 8], "the last Token of the section gone opens it");
});

test("a section brought to 0 opens through the death settle step: settleDeaths removes its Token, whose deletion takes its walls (wave D A15)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas} = fixture;
  const {sections, own} = await castSections(fixture);
  const section = {uuid: "Scene.scene.Token.section-1.Actor.ice", isToken: true, token: sections[1], effects: []};
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], actors: [], scenes: []},
    coordinator: {}, resolveAction: async () => ({ok: false}), fromUuid: uuid => (uuid === section.uuid ? section : null),
    // The runtime's removeTokens deletes the Token; Foundry's deleteToken hook then reaches the areas adapter.
    removeTokens: async (parent, ids) => {
      const tokens = ids.map(id => parent.tokens.find(token => token.id === id));
      await parent.deleteEmbeddedDocuments("Token", ids);
      for ( const token of tokens ) await areas.onTokenDeleted(token);
    }});
  await dying.settleDeaths([section.uuid]);
  assert.equal(scene.tokens.includes(sections[1]), false, "its Token leaves at its death");
  assert.deepEqual([own(0).length, own(1).length], [12, 0], "the dead section's walls go; the standing one keeps its own");
});

/** Frigid Air-like: what an opened section leaves, its one trigger on entering and leaving, once a turn. */
const FRIGID_AIR = {...BURNING, id: "action:frigid-air", label: "Frigid Air"};
const FRIGID_LEAVES = {triggers: [{on: ["area.entered", "area.exited"], once: "turn", action: FRIGID_AIR}]};

/** An Ice Wall whose sections leave FRIGID_LEAVES, cast at level 7 in a band, on a Scene that deletes Regions too. */
async function castLeavingSections(fixture, leaves=FRIGID_LEAVES) {
  const {scene, areas, sourceToken} = fixture;
  sourceToken.level = "level-1";
  const remove = scene.deleteEmbeddedDocuments;
  scene.deleteEmbeddedDocuments = async (type, ids) => {
    if ( type !== "Region" ) return remove(type, ids);
    for ( const id of ids ) await scene.regions.find(region => region.id === id).delete();
  };
  const definition = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, elevation: {bottom: 0, top: 10},
    sections: {...ICE_SECTIONS, leaves}}}};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel: 7}}});
  const sections = scene.tokens.filter(token => token.flags?.wildpath?.section);
  const open = async section => {
    await scene.deleteEmbeddedDocuments("Token", [section.id]);
    await areas.onTokenDeleted(section);
  };
  const children = () => scene.regions.filter(entry => entry.flags.wildpath.area.parentRegionId === region.id);
  return {region, sections, open, children};
}

test("an opened section leaves its child area (sections.leaves) over its own fields, with the wall's caster, band, Level and cast level (wave D A16)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, sourceToken} = fixture;
  fixture.game.user.color = "#cc2889";
  const {region, sections, open, children} = await castLeavingSections(fixture);
  assert.deepEqual(region.flags.wildpath.area.persistence.sections.leaves, FRIGID_LEAVES, "the wall's flag keeps what it leaves");
  assert.deepEqual(children(), [], "nothing is left while every section stands");
  await open(sections[0]);
  const [child] = children();
  const flag = child.flags.wildpath.area;
  assert.deepEqual([child.name, flag.actionDefinitionId, flag.sourceTokenId, flag.shape, flag.fields],
    ["Frigid Air", "action:ice-wall:leaves", sourceToken.id, "wall", [{x: 3, y: 2}, {x: 3, y: 3}]], "the first section's two fields");
  assert.deepEqual([flag.band, child.elevation, child.levels, flag.castLevel], [{bottom: 0, top: 10}, {bottom: 0, top: 10}, ["level-1"], 7],
    "the wall's band, Level and cast level, so Dispel Magic sees it as the wall's spell");
  assert.deepEqual([region.color, child.color], ["#cc2889", DERIVED_AREA_COLORS.derived], "drawn in its own colour, not its caster's");
  assert.deepEqual([flag.persistence.triggers, flag.persistence.concentration, flag.persistence.duration], [FRIGID_LEAVES.triggers, false, null],
    "an ordinary lasting area of its triggers, lasting as long as the wall");
  await open(sections[1]);
  assert.deepEqual(children().map(entry => entry.flags.wildpath.area.fields), [[{x: 3, y: 2}, {x: 3, y: 3}], [{x: 3, y: 4}]],
    "each opened section leaves its own");
  assert.equal(scene.regions.length, 3);
});

test("crossing what a section left is one save on a turn; stopping in it and leaving on a later turn is two (Q144 default)", async t => {
  const fixture = sectionedFixture(t);
  const {areas, targetActor, targetToken, game} = fixture;
  const {sections, open, children} = await castLeavingSections(fixture);
  await open(sections[0]);
  const [child] = children();
  const health = () => targetActor.system.resources.health.value;
  const start = health();
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.entered");
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(health(), start - 4, "in and out on one turn: one save");
  game.combat.turn = 1;
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(health(), start - 8, "it stops in it on its next turn");
  game.combat.turn = 2;
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(health(), start - 12, "and leaving on a later turn saves again");
});

test("outside combat a once-a-turn trigger acts once while its creature stays: crossing what a section left is one save, entering again another", async t => {
  const fixture = sectionedFixture(t);
  const {areas, targetActor, targetToken, game} = fixture;
  const {sections, open, children} = await castLeavingSections(fixture);
  await open(sections[0]);
  const [child] = children();
  game.combat = null;
  const health = () => targetActor.system.resources.health.value;
  const start = health();
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.entered");
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(health(), start - 4, "in and out: one save, not one for each");
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(health(), start - 8, "its leaving freed it: entering again is another");
});

test("what a section leaves is made as any area: a light it sheds that dispels ends an overlapping weaker Darkness", async t => {
  const fixture = sectionedFixture(t);
  const {scene} = fixture;
  const {sections, open, children} = await castLeavingSections(fixture, {light: {bright: 10, dim: 20, dispels: 3}});
  scene.regions.push({id: "shadow", flags: {wildpath: {area: {fields: [{x: 3, y: 3}], topology: "square", castLevel: 2,
    persistence: {light: {bright: 15, darkness: true}}}}},
  async delete() { scene.regions.splice(scene.regions.indexOf(this), 1); }});
  await open(sections[0]);
  const [child] = children();
  assert.equal(scene.regions.some(region => region.id === "shadow"), false, "the Darkness over the opened space ended");
  assert.equal(scene.lights.get(child.flags.wildpath.area.lightId)?.config.bright, 10, "and its light is shed");
});

test("what a section left ends with its wall, and ending it ends the wall; a section its wall's end removes leaves nothing (wave D A16)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas} = fixture;
  const {region, sections, open, children} = await castLeavingSections(fixture);
  await open(sections[0]);
  const [child] = children();
  // Dispel Magic choosing the sheet (endEffectsOnTargets' endArea) ends the wall's Region instead.
  await areas.end(child);
  assert.deepEqual(scene.regions.map(entry => entry.id), [child.id], "the wall's Region is deleted");
  // Foundry's deleteRegion hook: the wall's end takes its walls, its standing section, its Actor and the sheet.
  await areas.onRegionDeleted(region);
  assert.deepEqual([scene.regions, scene.walls.length, scene.tokens.some(token => token.flags?.wildpath?.section)], [[], 0, false]);
  await areas.onTokenDeleted(sections[1]);
  assert.deepEqual(scene.regions, [], "the section its end removed finds no wall Region, so leaves nothing");
});

test("an opened section leaves nothing without leaves, and nothing with its caster's Token gone (the GM is told)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas} = fixture;
  const {sections} = await castSections(fixture);
  await scene.deleteEmbeddedDocuments("Token", [sections[0].id]);
  await areas.onTokenDeleted(sections[0]);
  assert.equal(scene.regions.length, 1, "a wall without leaves leaves nothing");
  const other = sectionedFixture(t);
  const warned = t.mock.method(console, "warn", () => {});
  const {sections: leaving, open, children} = await castLeavingSections(other);
  other.scene.tokens.splice(other.scene.tokens.indexOf(other.sourceToken), 1);
  await open(leaving[0]);
  assert.deepEqual(children(), []);
  assert.match(String(warned.mock.calls.at(-1)?.arguments[0]), /WILDPATH\.NOTICE\.AreaLeavesNoCaster/u);
});

test("what a wall's sections leave is a lasting area's persistence on a wall that lasts and stands as the wall does", () => {
  const area = persistence => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape: "wall", size: {value: 30, unit: "ft"}, persistence: {blocks: ["move"], sections: {...ICE_SECTIONS, ...persistence}}}});
  const reasons = persistence => validateActionDefinition(area(persistence)).errors.map(error => error.path);
  assert.deepEqual(reasons({leaves: FRIGID_LEAVES}), []);
  assert.deepEqual(reasons({leaves: {difficultTerrain: {}, obscures: "lightly"}}), [], "rubble or shards, with no trigger");
  assert.deepEqual(reasons({leaves: "frigid"}), ["area.persistence.sections.leaves"]);
  assert.deepEqual([reasons({img: "icons/svg/frozen.svg"}), reasons({img: "worlds/w/ice.WEBP?v=2"}), reasons({img: ""}), reasons({img: 3}),
    reasons({img: "ice"}), reasons({img: "icons/wall.mp4"})],
  [[], [], ...Array(4).fill(["area.persistence.sections"])], "an img is a path Foundry takes as an image");
  assert.deepEqual(reasons({leaves: {triggers: [{on: ["area.left"], action: FRIGID_AIR}]}}), ["area.persistence.sections.leaves.triggers.0.on"],
    "its triggers are checked as any area's");
  for ( const key of ["duration", "concentration", "blocks"] ) {
    const own = {duration: {unit: "round", value: 10}, concentration: true, blocks: ["move"]}[key];
    assert.deepEqual(reasons({leaves: {...FRIGID_LEAVES, [key]: own}}), ["area.persistence.sections.leaves"], `no ${key} of its own`);
  }
});

test("the runtime opens a section from its deleteToken hook", () => {
  const runtime = readFileSync(new URL("../module/resolvers/foundry-multiplayer-runtime.mjs", import.meta.url), "utf8");
  assert.match(runtime, /Hooks\?\.on\?\.\("deleteToken", token => void areas\.onTokenDeleted\(token\)/u);
});

test("a section is an object: the object rule passes it by but for attacks and Actions that affect objects; its own rules make its damage profile", () => {
  const data = objectActorData(ICE_SECTIONS, "Ice Wall");
  assert.deepEqual([data.type, data.system.details.threat, data.system.defenses.ac.value, data.system.resources.health.base,
    data.system.resources.health.value, data.prototypeToken], ["npc", 0, 12, 30, 30, {actorLink: false, disposition: 0, texture: {src: OBJECT_IMG}}]);
  assert.equal(data.img, OBJECT_IMG, "a neutral object image when the sections name none");
  assert.equal(data.system.details.type, "object", "its type, which an attack's rules read (attack.targetType)");
  const painted = objectActorData({...ICE_SECTIONS, img: "icons/svg/frozen.svg"}, "Ice Wall");
  assert.deepEqual([painted.img, painted.prototypeToken.texture.src], ["icons/svg/frozen.svg", "icons/svg/frozen.svg"], "its own img when given");
  const [feature] = data.items;
  assert.deepEqual(feature.system.ruleElements[0], OBJECT_RULE, "the object rule first, then its own");
  const owners = [{ruleElements: feature.system.ruleElements, source: {name: "Ice Wall"}}];
  const blast = {schemaVersion: 1, id: "action:blast", tags: ["spell"], save: {ability: "agility", dc: {value: 15}}};
  assert.ok(unaffectingRule(owners, blast), "a save spell passes it by");
  assert.equal(unaffectingRule(owners, {...blast, attack: {type: "ranged", statistic: "spell"}}), null, "an attack reaches it");
  assert.equal(unaffectingRule(owners, {...blast, tags: ["spell", "affects:objects"]}), null, "so does an Action that affects objects");
  const profile = damageProfileFromRuleElements(owners);
  assert.deepEqual([profile.immunities.flatMap(entry => entry.damageTypes), profile.vulnerabilities.flatMap(entry => entry.damageTypes)],
    [["cold"], ["fire"]]);
  const grid = {isSquare: true, getTopLeftPoint: ({i, j}) => ({x: i * 50, y: j * 50})};
  assert.deepEqual(sectionTokenPlacement({grid}, [{x: 0, y: 0}, {x: 1, y: 1}]), {x: 0, y: 0, width: 1, height: 1},
    "a diagonal section's Token stands on its first field");
  assert.deepEqual(sectionTokenPlacement({grid}, [{x: 3, y: 1}, {x: 2, y: 1}]), {x: 100, y: 50, width: 2, height: 1},
    "a straight one's covers it, whichever way the wall runs");
});

test("a lasting area's sections: {size, ac, hp, ruleElements?} on a wall whose blocks stop movement", () => {
  const area = (persistence, shape="wall") => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape, size: {value: 30, unit: "ft"}, persistence}});
  const reasons = (...args) => validateActionDefinition(area(...args)).errors.map(error => error.path);
  assert.deepEqual(reasons({blocks: ["move", "sight"], sections: ICE_SECTIONS}), []);
  assert.deepEqual(reasons({blocks: ["move"], sections: {size: 10, ac: 12, hp: 30}}), [], "its own rules are optional");
  for ( const sections of [{size: 10, ac: 12, hp: 30.5}, {size: 0, ac: 12, hp: 30}, {size: 10, ac: "12", hp: 30},
    {size: 10, ac: 12, hp: 30, ruleElements: {}}, "10"] ) {
    assert.deepEqual(reasons({blocks: ["move"], sections}), ["area.persistence.sections"], JSON.stringify(sections));
  }
  assert.deepEqual(reasons({blocks: ["sight"], sections: ICE_SECTIONS}), ["area.persistence.sections"], "its walls must stop movement");
  assert.deepEqual(reasons({sections: ICE_SECTIONS}), ["area.persistence.sections"], "nor without walls");
  assert.deepEqual(reasons({blocks: ["move"], sections: ICE_SECTIONS}, "line"), ["area.persistence.sections"], "only a wall");
  const nonsense = area({blocks: ["move"], sections: {...ICE_SECTIONS, ruleElements: [{schemaVersion: 1, id: "x", type: "Nonsense", data: {}}]}});
  assert.deepEqual(validateActionDefinition(nonsense).errors.map(error => [error.path, error.code]),
    [["area.persistence.sections.ruleElements.0", ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT]], "its rules are checked as any, with their code");
});

/** A fissure-like area that opens the walls under it (`walls: "open"`), and a full wall (all senses NORMAL) on Level 1. */
const FISSURE = {id: "action:fissure", label: "Fissure", area: {shape: "line", size: {value: 10, unit: "ft"},
  persistence: {duration: {unit: "round", value: 10}, walls: "open"}}};
const fullWall = (id, c, extra={}) => ({id, c, move: 20, sight: 20, light: 20, sound: 20, dir: 0, door: 0, levels: ["level-1"], flags: {},
  ...extra});
const openArea = (fixture, fields) => fixture.areas.create({options: {persistentArea: {footprint: {topology: "square", fields},
  definition: FISSURE, sourceTokenId: fixture.sourceToken.id, sceneId: fixture.scene.id}}, state: {configuration: {}}});
const piecesOf = (scene, id) => scene.walls.filter(wall => wall.flags?.wildpath?.pieceOf === id).map(wall => wall.c)
  .sort((a, b) => a[0] - b[0]);
const endArea = async (areas, region) => {
  await region.delete();
  await areas.onRegionDeleted(region);
};

test("an opening area (walls: \"open\") hides each original wall its cells cut and stands it again outside them; its end restores it", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, game} = fixture;
  sourceToken.level = "level-1";
  // Field (3, 2) is pixels 150-200 by 100-150: the first four walls cross it.
  scene.walls.push(fullWall("crossing", [0, 125, 400, 125]), fullWall("upstairs", [0, 120, 400, 120], {levels: ["level-2"]}),
    fullWall("door", [175, 0, 175, 400], {door: 1}), fullWall("ice", [160, 0, 160, 400], {flags: {wildpath: {areaRegion: "region-9"}}}),
    fullWall("beside", [0, 25, 400, 25]));
  const region = await openArea(fixture, [{x: 3, y: 2}]);
  assert.equal(region.flags.wildpath.area.persistence.walls, "open", "its flag keeps the key");
  const crossing = scene.walls.find(wall => wall.id === "crossing");
  assert.deepEqual([crossing.move, crossing.sight, crossing.light, crossing.sound], [0, 0, 0, 0], "the original stops nothing");
  assert.deepEqual([crossing.c, crossing.flags.wildpath.openedBy, crossing.flags.wildpath.senses],
    [[0, 125, 400, 125], [region.id], {move: 20, sight: 20, light: 20, sound: 20}], "hidden, not moved, its own senses kept");
  assert.deepEqual(piecesOf(scene, "crossing"), [[0, 125, 150, 125], [200, 125, 400, 125]], "its pieces stand outside the cell");
  const piece = scene.walls.find(wall => wall.flags?.wildpath?.pieceOf === "crossing");
  assert.deepEqual([piece.move, piece.sight, piece.dir, piece.levels, piece.id !== "crossing"], [20, 20, 0, ["level-1"], true],
    "a piece is the original as drawn, as a wall of its own");
  const door = scene.walls.find(wall => wall.id === "door");
  assert.deepEqual([door.move, piecesOf(scene, "door")], [0, []], "a door is opened whole (shortcut)");
  for ( const id of ["upstairs", "ice", "beside"] ) {
    assert.deepEqual(scene.walls.find(wall => wall.id === id).move, 20, `${id} is untouched`);
    assert.equal(scene.walls.find(wall => wall.id === id).flags?.wildpath?.openedBy, undefined, `${id} is not opened`);
  }
  // Only the active GM writes walls.
  game.users.activeGM = {id: "gm-b"};
  await areas.onRegionDeleted(region);
  assert.equal(scene.walls.length, 7, "a client that is not the active GM changes nothing");
  game.users.activeGM = game.user;
  await endArea(areas, region);
  assert.deepEqual(scene.walls.map(wall => [wall.id, wall.move, wall.sight, wall.light, wall.sound, wall.flags?.wildpath?.openedBy ?? null]),
    [["crossing", 20, 20, 20, 20, null], ["upstairs", 20, 20, 20, 20, null], ["door", 20, 20, 20, 20, null], ["ice", 20, 20, 20, 20, null],
      ["beside", 20, 20, 20, 20, null]], "its end restores every wall and removes the pieces");
});

test("two opening areas over one wall, ended in either order, give the same pieces and then the original", async t => {
  for ( const order of [[0, 1], [1, 0]] ) {
    const fixture = walledAreaFixture(t);
    const {scene, areas} = fixture;
    scene.walls.push(fullWall("crossing", [0, 125, 400, 125], {levels: []}));
    const regions = [await openArea(fixture, [{x: 3, y: 2}]), await openArea(fixture, [{x: 6, y: 2}])];
    assert.deepEqual(piecesOf(scene, "crossing"), [[0, 125, 150, 125], [200, 125, 300, 125], [350, 125, 400, 125]], "cut by both");
    assert.deepEqual(scene.walls.find(wall => wall.id === "crossing").flags.wildpath.openedBy, ["region-1", "region-2"]);
    await endArea(areas, regions[order[0]]);
    assert.deepEqual(piecesOf(scene, "crossing"), order[0] ? [[0, 125, 150, 125], [200, 125, 400, 125]] : [[0, 125, 300, 125], [350, 125, 400, 125]],
      `the area still standing still cuts it (${order})`);
    assert.equal(scene.walls.find(wall => wall.id === "crossing").move, 0);
    await endArea(areas, regions[order[1]]);
    assert.deepEqual([scene.walls.length, scene.walls[0].move, scene.walls[0].flags.wildpath.openedBy], [1, 20, null], "then restored");
  }
  // Ended in one batch, their delete hooks run at once: one after the other on the walls, never deleting a piece twice.
  const fixture = walledAreaFixture(t);
  const {scene, areas} = fixture;
  scene.walls.push(fullWall("crossing", [0, 125, 400, 125], {levels: []}));
  const regions = [await openArea(fixture, [{x: 3, y: 2}]), await openArea(fixture, [{x: 6, y: 2}])];
  for ( const region of regions ) await region.delete();
  await Promise.all(regions.map(region => areas.onRegionDeleted(region)));
  assert.deepEqual([scene.walls.length, scene.walls[0].move], [1, 20], "both ended together restore the wall");
});

test("a wall on several Levels is opened on each only by the areas there, and stands whole on a Level none opens it", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken} = fixture;
  scene.levels = new Map([["level-1", {elevation: {bottom: 0}}], ["level-2", {elevation: {bottom: 20}}]]);
  scene.walls.push(fullWall("crossing", [0, 125, 400, 125], {levels: []}));
  const piecesOn = () => scene.walls.filter(wall => wall.flags?.wildpath?.pieceOf === "crossing")
    .map(wall => [wall.levels.join(), wall.c.join()]).sort((a, b) => a.join().localeCompare(b.join()));
  sourceToken.level = "level-1";
  const below = await openArea(fixture, [{x: 3, y: 2}]);
  assert.deepEqual(piecesOn(), [["level-1", "0,125,150,125"], ["level-1", "200,125,400,125"], ["level-2", "0,125,400,125"]],
    "an all-Level wall is cut on the area's Level and stands whole on the other");
  sourceToken.level = "level-2";
  const above = await openArea(fixture, [{x: 6, y: 2}]);
  assert.deepEqual(piecesOn(), [["level-1", "0,125,150,125"], ["level-1", "200,125,400,125"],
    ["level-2", "0,125,300,125"], ["level-2", "350,125,400,125"]], "each Level cut only by its own area");
  await endArea(areas, below);
  assert.deepEqual(piecesOn(), [["level-1", "0,125,400,125"], ["level-2", "0,125,300,125"], ["level-2", "350,125,400,125"]]);
  await endArea(areas, above);
  assert.deepEqual([scene.walls.length, scene.walls[0].move, scene.walls[0].levels], [1, 20, []], "then restored");
});

test("dragging an opening area restores the walls it left and opens the ones it now crosses", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas} = fixture;
  scene.walls.push(fullWall("left", [0, 125, 400, 125]), fullWall("reached", [0, 425, 400, 425]));
  const region = await openArea(fixture, [{x: 3, y: 2}]);
  assert.deepEqual([scene.walls.find(wall => wall.id === "left").move, piecesOf(scene, "reached")], [0, []]);
  region.shapes = [{type: "grid", offsets: [{i: 3, j: 8}]}];
  await areas.onRegionUpdated(region, {shapes: region.shapes});
  assert.deepEqual(region.flags.wildpath.area.fields, [{x: 3, y: 8}], "the drag moved it");
  const left = scene.walls.find(wall => wall.id === "left");
  assert.deepEqual([left.move, left.flags.wildpath.openedBy, piecesOf(scene, "left")], [20, null, []], "the wall it left stands whole again");
  assert.deepEqual([scene.walls.find(wall => wall.id === "reached").move, piecesOf(scene, "reached")],
    [0, [[0, 425, 150, 425], [200, 425, 400, 425]]], "the wall it now crosses is opened");
});

/**
 * Earthquake-like openings (hand-written, no converter yet: wave D A19): 1d4 fissures, each 1d10 x 10 feet deep and 10 feet
 * wide, not dispellable, opening the walls under them; each burns the creatures in it as it opens and those who enter it.
 */
const OPENINGS = {label: "Fissure", count: {type: "dice", number: 1, faces: 4},
  depth: {type: "multiply", terms: [{type: "dice", number: 1, faces: 10}, {type: "constant", value: 10}]}, width: {value: 10, unit: "ft"},
  persistence: {walls: "open", dispellable: false, elevation: {bottom: 0, top: 0},
    triggers: [{on: ["area.created", "area.entered"], action: BURNING}]}};
/** A 5 by 5 block of fields, columns and rows 0 to 4, as the area that ran the Action stood. */
const QUAKE_FIELDS = [0, 1, 2, 3, 4].flatMap(x => [0, 1, 2, 3, 4].map(y => ({x, y})));
/** The fixture's dice: the policy answers each RollRequest with the next total, and Foundry's Roll is a stand-in. */
function openingDice(t, game, totals) {
  const asked = [];
  game.wildpath = {...game.wildpath, requestRoll: async request => (asked.push(request.formula), (totals.length ? {total: totals.shift()} : null))};
  // Once a test (a second table in it keeps the first's), so its end puts the real globals back.
  if ( globalThis.foundry?.dice?.openingStub ) return asked;
  const saved = globalThis.foundry;
  globalThis.foundry = {...saved, utils: {...saved?.utils, randomID: () => "roll"},
    dice: {openingStub: true, Roll: class { constructor(formula) { this.formula = formula; } async evaluate() { return this; } }}};
  t.after(() => { globalThis.foundry = saved; });
  return asked;
}
async function laidOpenings(t, totals=[2, 3, 5], {walls=null, prepare=() => {}}={}) {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, game} = fixture;
  sourceToken.level = "level-1";
  // A wall along row 2 and a post down column 4: the bands that cross fewest of them are rows 0-1 and 3-4.
  scene.walls.push(...(walls ?? [fullWall("row", [0, 125, 400, 125]), fullWall("post", [225, 0, 225, 400])]));
  prepare(fixture);
  const asked = openingDice(t, game, totals);
  const card = {sceneId: scene.id, sourceTokenId: sourceToken.id};
  const entry = {opens: OPENINGS, parentArea: {sceneId: scene.id, regionId: "quake", topology: "square", fields: QUAKE_FIELDS, castLevel: 8},
    actionId: "action:quake", name: "Fissure", tags: ["spell"]};
  const laid = await areas.rollOpenings(entry, card);
  return {...fixture, asked, card, laid};
}

test("opens rolls its count and each depth once and lays pending openings across the area, off the walls, seen by the GM only", async t => {
  const {scene, laid, asked, targetToken, targetActor, areas, game} = await laidOpenings(t);
  assert.deepEqual(asked, ["1d4", "1d10", "1d10"], "the count, then one depth for each opening placed, by the dice policy");
  assert.deepEqual([laid.count, laid.depths, laid.regionIds], [2, [30, 50], ["region-1", "region-2"]]);
  assert.deepEqual(laid.definition, {id: "action:quake:opens", label: "Fissure", tags: ["spell"], area: {shape: "line", persistence: OPENINGS.persistence}});
  const rows = region => [...new Set(region.flags.wildpath.area.fields.map(field => field.y))].sort();
  assert.deepEqual(scene.regions.map(rows), [[0, 1], [3, 4]], "along the row wall, off it: fewest walls crossed");
  assert.deepEqual(scene.regions.map(region => [region.visibility, region.flags.wildpath.area.pending, region.flags.wildpath.area.depth,
    region.flags.wildpath.area.castLevel]), [[1, true, 30, null], [1, true, 50, null]],
    "the GM's only, pending, its own depth, and no cast level (dispellable: false)");
  assert.deepEqual(scene.regions.map(region => region.color), [DERIVED_AREA_COLORS.pending, DERIVED_AREA_COLORS.pending],
    "marked pending in their own colour, not the caster's");
  assert.deepEqual(scene.walls.map(wall => [wall.id, wall.move]), [["row", 20], ["post", 20]], "a pending opening opens no wall");
  Object.assign(targetToken, {x: 100, y: 0});
  assert.deepEqual(await areas.apply(scene.regions[0], scene.regions[0].flags.wildpath.area, targetToken, "area.entered"), [],
    "and answers nothing");
  assert.equal(targetActor.system.resources.health.value, 30);
  // The GM drags one before Open (Q92 (b)): it lies where drawn, still opening nothing.
  scene.regions[0].shapes = [{type: "grid", offsets: [{i: 3, j: 6}, {i: 4, j: 6}]}];
  await areas.onRegionUpdated(scene.regions[0], {shapes: scene.regions[0].shapes});
  assert.deepEqual([scene.regions[0].flags.wildpath.area.fields, scene.walls.map(wall => wall.move)], [[{x: 3, y: 6}, {x: 4, y: 6}], [20, 20]],
    "dragged across the post, it still opens nothing");
  // A die closed unrolled (physical dice): nothing is written.
  const closed = await laidOpenings(t, [2, 3]);
  assert.deepEqual([closed.laid, closed.scene.regions.length], [null, 0], "the second depth closed: no opening, the roll to press again");
  assert.equal(game.users.activeGM.id, game.user.id);
});

test("Open brings each pending opening into effect: seen by all, the walls under it opened, one Action over the creatures in it", async t => {
  const {scene, laid, card, areas, targetToken, targetActor, farToken, far, sourceToken, gm, game} = await laidOpenings(t);
  Object.assign(sourceToken, {x: 400, y: 400});
  Object.assign(targetToken, {x: 100, y: 0});
  // Over the second opening, but 30 feet up: above its ground band.
  Object.assign(farToken, {x: 100, y: 200, elevation: 30});
  const seen = [];
  const persistencePort = createTestDocumentPersistenceAdapter();
  const spied = createFoundryPersistentAreas({game, coordinator: gm, resolveAction: options => {
    seen.push(options);
    return foundryActionIntentToStagedOptions({...options, game, persistencePort});
  }});
  // The GM deleted the second before Open: only the first opens.
  const second = scene.regions[1];
  await second.delete();
  const opened = await spied.openOpenings({regionIds: laid.regionIds, definition: laid.definition}, card);
  assert.deepEqual(opened, {regionIds: ["region-1"]});
  const [region] = scene.regions;
  assert.deepEqual([region.visibility, region.flags.wildpath.area.pending, region.color], [2, false, DERIVED_AREA_COLORS.derived],
    "seen by everyone, in effect, in an opened area's colour");
  assert.deepEqual(scene.walls.find(wall => wall.id === "post").move, 0, "the post under it is opened");
  assert.deepEqual(piecesOf(scene, "post").length > 0, true);
  assert.equal(targetActor.system.resources.health.value, 26, "the creature in it as it opens: one Action");
  assert.equal(far.system.resources.health.value, 30);
  assert.deepEqual(seen.map(options => [options.intent.targetRefs.map(target => target.tokenId), options.noCover, options.parentArea]),
    [[["target-token"], true, {sceneId: scene.id, regionId: "region-1"}]], "with no cover, and the opening as its parentArea");
  assert.equal(await spied.openOpenings({regionIds: laid.regionIds, definition: laid.definition}, card).then(result => result.regionIds.length), 0,
    "an opened one opens no more");
  // Its caster's Token gone: nothing opens, and the GM is told.
  const warned = t.mock.method(console, "warn", () => {});
  assert.equal(await spied.openOpenings({regionIds: laid.regionIds, definition: laid.definition}, {...card, sourceTokenId: "gone"}), null);
  assert.match(String(warned.mock.calls[0]?.arguments[0]), /WILDPATH\.NOTICE\.OpensNoCaster/);
});

test("walls drawn on grid lines steer the openings off them and are opened under them at Open", async t => {
  // Walls on the grid lines inside each row band (y 50 and 200): a row band runs along one (every cell of it touching it),
  // any other band only crosses them. Uncounted, every band would cost nothing and the first direction (rows) win.
  const {scene, laid, card, areas} = await laidOpenings(t, [2, 3, 5],
    {walls: [fullWall("north", [0, 50, 250, 50]), fullWall("south", [0, 200, 250, 200])]});
  const rows = region => new Set(region.flags.wildpath.area.fields.map(field => field.y)).size;
  assert.deepEqual(scene.regions.map(rows).map(count => count > 2), [true, true], "the grid-line walls counted: not along them");
  await areas.openOpenings({regionIds: laid.regionIds, definition: laid.definition}, card);
  assert.deepEqual(scene.walls.filter(wall => ["north", "south"].includes(wall.id)).map(wall => wall.move), [0, 0],
    "both opened: each runs between two cells of an opening");
});

test("a creation that fails partway deletes the openings it made; none laid tells the GM and adds nothing", async t => {
  let failed = null;
  const failing = laidOpenings(t, [2, 3, 5], {prepare: ({scene}) => {
    failed = scene;
    const create = scene.createEmbeddedDocuments;
    let regions = 0;
    scene.createEmbeddedDocuments = async (type, data) => {
      if ( (type === "Region") && (++regions === 2) ) throw new Error("refused");
      return create(type, data);
    };
  }});
  await assert.rejects(failing, /refused/);
  assert.deepEqual(failed.regions.length, 0, "the first opening, made before the second failed, is gone");
  const warned = t.mock.method(console, "warn", () => {});
  const none = await laidOpenings(t, [0]);
  assert.deepEqual([none.laid.regionIds, none.scene.regions.length, none.asked], [[], 0, ["1d4"]], "a count of 0: no depth rolled");
  assert.match(String(warned.mock.calls[0]?.arguments[0]), /WILDPATH\.NOTICE\.OpensNone/);
});

test("a lasting area made in effect answers area.created at once; the Action it runs reads that area as its parentArea", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken, targetActor, game} = fixture;
  Object.assign(sourceToken, {x: 400, y: 400});
  Object.assign(targetToken, {x: 100, y: 0});
  const definition = {id: "action:pit", label: "Pit", area: {shape: "line", size: {value: 10, unit: "ft"},
    persistence: {depth: 10, triggers: [{on: ["area.created"], action: BURNING}]}}};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 2, y: 0}, {x: 3, y: 0}]},
    definition, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.equal(targetActor.system.resources.health.value, 26, "the creature in it as it appears");
  assert.equal(region.flags.wildpath.area.depth, 10, "its own depth (a pit's), for a fall with no feet");
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(targetActor.system.resources.health.value, 26, "area.created answers its appearing only");
  // The authority reads the area that runs an Action as it stands when the Action starts.
  Object.assign(region.flags.wildpath.area, {depth: 40, castLevel: 7});
  const options = await foundryActionIntentToStagedOptions({intent: {actorRef: fixture.sourceActor.uuid, source: {tokenId: sourceToken.id,
    sceneId: scene.id}, targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]}, game,
    senderUserId: game.user.id, action: {id: "x", type: "action", name: "X", system: {definition: BURNING}},
    parentArea: {sceneId: scene.id, regionId: region.id}, persistencePort: createTestDocumentPersistenceAdapter()});
  assert.equal(options.ok, true, JSON.stringify(options.reason ?? ""));
  assert.deepEqual(options.options.parentArea, {sceneId: scene.id, regionId: region.id, topology: "square",
    fields: [{x: 2, y: 0}, {x: 3, y: 0}], castLevel: 7, depth: 40});
});

test("an SRD pit's square drops the creature that enters it: the spikes hurt it, then a fall that gives Prone", async t => {
  const {readdirSync, readFileSync} = await import("node:fs");
  const {createFoundryFalling} = await import("../module/adapters/foundry-v14-falling.mjs");
  const folder = new URL("../packs/_source/srd-items/", import.meta.url);
  const pit = JSON.parse(readFileSync(new URL(readdirSync(folder).find(name => name.startsWith("spiked-pit-trigger-1-4-")), folder), "utf8"));
  const {scene, areas, gm, sourceToken, targetToken, targetActor, game} = walledAreaFixture(t, {
    rollProviders: [createTestRollProvider({result: {total: 6}})]});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 2, y: 0}]},
    definition: pit.system.definition, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const health = targetActor.system.resources.health.value;
  const [state] = await areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(state.status, "completed");
  assert.equal(targetActor.system.resources.health.value, health - 6, "the spikes");
  const falls = [];
  const falling = createFoundryFalling({game, coordinator: gm, fromUuid: () => sourceToken, resolveAction: options => {
    falls.push(options.action.system.definition);
    return foundryActionIntentToStagedOptions({...options, game, persistencePort: createTestDocumentPersistenceAdapter()});
  }});
  assert.deepEqual((await falling.afterResolution({state, options: {}})).map(token => token.id), [targetToken.id]);
  assert.equal(targetToken.elevation, -10);
  assert.equal(targetActor.system.resources.health.value, health - 12, "then the fall");
  assert.deepEqual([falls[0].tags, falls[0].effects[0].conditionId], [["fall"], "prone"], "what Feather Fall and Slow Fall answer");
});

test("an area without walls: \"open\" leaves the walls under it alone, as before", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken} = fixture;
  scene.walls.push(fullWall("crossing", [0, 125, 400, 125]));
  const {walls: _walls, ...persistence} = FISSURE.area.persistence;
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 3, y: 2}]},
    definition: {...FISSURE, area: {...FISSURE.area, persistence}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  await endArea(areas, region);
  assert.deepEqual(scene.walls, [fullWall("crossing", [0, 125, 400, 125])]);
});

test("Unaffected: a lasting area's trigger leaves out a creature immune to its spell, spending nothing of its turn", async t => {
  const {scene, areas, sourceToken, targetActor, targetToken} = lastingAreaFixture(t);
  const onto = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(targetToken).footprint.fields;
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: onto},
    definition: {id: "action:burn", label: "Burn", area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {
      duration: {unit: "round", value: 10}, triggers: [{on: ["turn.started"], action: {...BURNING, tags: ["spell", "spell:spell-a"]}}]}}},
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const health = targetActor.system.resources.health.value;
  targetActor.effects = [SPELL_A_IMMUNITY];
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, health, "untouched");
  assert.equal(region.flags.wildpath.area.applied?.[targetToken.id], undefined, "its once-per-turn use is not spent");
  targetActor.effects = [];
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, health - 4, "without the immunity it burns");
});

test("a lasting area for enemies only (Spirit Guardians) spares its caster's side", async t => {
  const {targetActor, targetToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {affects: "enemies"});
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const cast = targetActor.system.resources.health.value;
  Object.assign(sourceToken, {disposition: 1});
  Object.assign(targetToken, {disposition: 1});
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, cast, "an ally starting its turn there is spared");
  targetToken.disposition = -1;
  game.combat.turn = 1;
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, cast - 4, "an enemy burns");
});

test("a lasting area for allies only (\"you and your allies\") acts on its caster's side and spends nothing on the rest", async t => {
  const {scene, targetActor, targetToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {affects: "allies"});
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const [region] = scene.regions;
  assert.equal(region.flags.wildpath.area.persistence.affects, "allies", "the Region's flag keeps its side");
  const cast = targetActor.system.resources.health.value;
  sourceToken.disposition = 1;
  for ( const disposition of [-1, 0] ) {
    targetToken.disposition = disposition;
    await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  }
  assert.equal(targetActor.system.resources.health.value, cast, "a hostile and a neutral creature are spared");
  assert.deepEqual(region.flags.wildpath.area.applied, {}, "and spend none of its once-per-turn use");
  targetToken.disposition = 1;
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, cast - 4, "an ally is affected");
});

test("a dead creature is an object: a lasting area and an aura pass it by", async t => {
  // Live 9: a dead creature in an area still rolled its save.
  const {targetActor, targetToken, sourceActor, sourceToken, player, areas, automation, intent, game} = lastingAreaFixture(t);
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const cast = targetActor.system.resources.health.value;
  targetActor.statuses = new Set(["dead"]);
  assert.deepEqual(await areas.onTurn("turn.started", {combatant: {token: targetToken}}), [], "a lasting area");
  // Its caster's own Emanation as its turn starts, and the aura around it as the dead creature's turn starts.
  sourceActor.items = [triggerFeature("fire-aura", {event: "turn.started", around: {radius: 5, affects: "others"}})];
  assert.deepEqual(await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken}), [], "its own Emanation");
  sourceActor.items = [triggerFeature("fear-aura", {event: "turn.started", around: {radius: 5, affects: "others", on: "others"}})];
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), [], "another's aura");
  assert.equal(targetActor.system.resources.health.value, cast, "untouched");
  targetActor.statuses = new Set();
  game.combat.turn = 1;
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, cast - 4, "alive, the area reaches it");
});

test("a lasting area that sheds light (Daylight) places it at its center, as sunlight, and takes it away when it ends", async t => {
  const {scene, player, areas, intent} = lastingAreaFixture(t, {light: {bright: 10, dim: 20, sunlight: true}});
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const [region] = scene.regions;
  const light = scene.lights.get(region.flags.wildpath.area.lightId);
  assert.deepEqual([light.config, light.flags.wildpath.sunlight, light.flags.wildpath.areaRegion],
    [{bright: 10, dim: 20, negative: false}, true, region.id]);
  assert.ok(Number.isFinite(light.x) && Number.isFinite(light.y), "at the area's center");
  await region.delete();
  await areas.onRegionDeleted(region);
  assert.equal(scene.lights.size, 0, "it goes with the area");
});

test("Daylight cast on an object follows it with that Token's own light, and ends weaker Darkness it overlaps", async t => {
  const darkness = {bright: 15, darkness: true, dispels: 2, spellLevel: 2};
  const {scene, areas, sourceToken, farToken: targetToken, player, gm, intent} = lastingAreaFixture(t, {light: darkness});
  // The object at the area's center: a Token with a light of its own, which the area borrows and gives back.
  const original = targetToken.toObject?.bind(targetToken);
  Object.assign(targetToken, {light: {bright: 5, dim: 10}, flags: {},
    toObject(...args) { return {...(original?.(...args) ?? {}), light: {...this.light}}; },
    async update(changes) {
      if ( changes.light ) this.light = changes.light;
      if ( "flags.wildpath.sunlight" in changes ) this.flags = {wildpath: {sunlight: changes["flags.wildpath.sunlight"]}};
    }});
  const declaredShadow = await player.declareActionIntent({...intent, area: {points: [{x: 275, y: 25}]}});
  assert.equal(declaredShadow.ok, true);
  const [shadow] = scene.regions;
  assert.ok(shadow, JSON.stringify(gm.errors ?? null).slice(0, 300));
  assert.deepEqual([shadow.flags.wildpath.area.castLevel, scene.lights.get(shadow.flags.wildpath.area.lightId).config.negative], [2, true],
    "Darkness sheds darkness; with no slot chosen, its own level");
  const {topology, fields} = shadow.flags.wildpath.area;
  const daylight = {id: "action:daylight", label: "Daylight", area: {shape: "radial", size: {value: 5, unit: "ft"},
    persistence: {light: {bright: 60, dim: 120, sunlight: true, dispels: 3, spellLevel: 3}, onObject: "on-object"}}};
  const cast = (definition, configuration) => areas.create({options: {persistentArea: {footprint: {topology, fields}, definition,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration}});
  const day = await cast(daylight, {castingLevel: 3, choices: [{id: "on-object", value: true}]});
  assert.equal(scene.regions.includes(shadow), false, "Darkness of level 2 is ended");
  assert.deepEqual([day.attachment.token, day.flags.wildpath.area.anchorTokenId, day.flags.wildpath.area.attached],
    [targetToken.id, targetToken.id, true], "cast on the Token at its center, it goes where that Token goes");
  assert.deepEqual([targetToken.light, targetToken.flags.wildpath.sunlight], [{bright: 60, dim: 120, negative: false}, true]);
  await day.delete();
  await areas.onRegionDeleted(day);
  assert.deepEqual([targetToken.light, targetToken.flags.wildpath.sunlight], [{bright: 5, dim: 10}, false], "its own light comes back");

  const deep = await cast({...daylight, id: "action:darkness", area: {...daylight.area, persistence: {light: darkness}}}, {castingLevel: 4});
  await cast(daylight, {castingLevel: 3});
  assert.ok(scene.regions.includes(deep), "Darkness cast at level 4 outlasts Daylight");
});

test("a lasting area with dispellable: false keeps no cast level: Dispel Magic never lists it and no light ends it (S7)", async t => {
  const {scene, sourceToken, areas} = lastingAreaFixture(t);
  const cast = (label, persistence, castingLevel) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: `action:${label}`, label, metadata: {spellLevel: 2}, area: {shape: "radial",
      size: {value: 15, unit: "ft"}, persistence}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel}}});
  const darkness = {light: {bright: 15, darkness: true, spellLevel: 2}};
  const ward = await cast("Ward", {...darkness, dispellable: false}, 2);
  const shadow = await cast("Shadow", {...darkness, dispellable: true}, 2);
  const plain = await cast("Plain", darkness, null);
  assert.deepEqual([ward, shadow, plain].map(region => region.flags.wildpath.area.castLevel), [null, 2, 2],
    "no cast level whatever its slot or spell level; true and absent as before");
  assert.deepEqual(spellAreasWithin(sourceToken, 120).map(entry => entry.region), [shadow, plain], "Dispel Magic lists only the others");
  await cast("Daylight", {light: {bright: 60, dim: 120, sunlight: true, dispels: 9, spellLevel: 3}}, 3);
  assert.deepEqual([ward, shadow, plain].map(region => scene.regions.includes(region)), [true, false, false],
    "a light dispelling darkness of any level ends the others, not it");
});

test("a lasting area's duration that is a ValueExpression is worked out as it is placed: Magic Circle's hour more a slot level", async t => {
  const {scene, sourceToken, areas} = lastingAreaFixture(t);
  const warn = t.mock.method(console, "warn", () => {});
  const cast = (value, castingLevel) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: "action:circle", label: "Circle", tags: ["spell"], metadata: {spellLevel: 3},
      area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round", value}}}}, sourceTokenId: sourceToken.id,
    sceneId: scene.id}}, state: {configuration: {castingLevel}}});
  const hours = {type: "multiply", terms: [600, {type: "subtract", terms: [{type: "context", path: "castLevel"}, 2]}]};
  const circles = [await cast(hours, 5), await cast(hours, null), await cast(10, 5)];
  assert.deepEqual(circles.map(region => region.flags.wildpath.area.persistence.duration), [{unit: "round", value: 1800},
    {unit: "round", value: 600}, {unit: "round", value: 10}], "a 5th-level slot: 3 hours; with no slot, its own level 3; a number unchanged");
  assert.equal(warn.mock.callCount(), 0);
  const lost = await cast({type: "class-level", class: "monk"}, 5);
  assert.equal(lost.flags.wildpath.area.persistence.duration, null, "one its caster can't give lasts until ended");
  assert.equal(warn.mock.callCount(), 1, "and the GM is told");
});

test("a lasting area's dice duration is rolled as it is placed; a closed roll tells the GM and lasts until ended", async t => {
  const {scene, sourceToken, areas, game} = lastingAreaFixture(t);
  const warn = t.mock.method(console, "warn", () => {});
  const [roll, foundryRoll, wildpath] = [globalThis.Roll, globalThis.foundry, game.wildpath];
  t.after(() => { globalThis.Roll = roll; globalThis.foundry = foundryRoll; game.wildpath = wildpath; });
  globalThis.Roll = class { static fromData(data) { return data; } };
  globalThis.foundry = {...foundryRoll, utils: {...foundryRoll?.utils, randomID: () => "die"}};
  const asked = [];
  let answer = {total: 3, raw: {foundryRoll: {total: 3}}};
  game.wildpath = {...wildpath, requestRoll: async request => { asked.push(request.formula); return answer; }};
  const cast = () => areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 1, y: 0}]},
    definition: {id: "action:mist", label: "Mist", area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round",
      value: {type: "add", terms: [{type: "dice", number: 1, faces: 4}, {type: "constant", value: 1}]}}}}}, sourceTokenId: sourceToken.id,
    sceneId: scene.id}}, state: {}});
  assert.deepEqual((await cast()).flags.wildpath.area.persistence.duration, {unit: "round", value: 4});
  assert.deepEqual([asked, warn.mock.callCount()], [["1d4"], 0]);
  const upcast = {type: "dice", number: {type: "context", path: "castLevel"}, faces: 4};
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 1, y: 0}]}, definition: {id: "action:fog", label: "Fog",
    area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round", value: upcast}}}}, sourceTokenId: sourceToken.id,
  sceneId: scene.id}}, state: {configuration: {castingLevel: 3}}});
  assert.equal(asked.at(-1), "3d4", "a die for each level it was cast at");
  answer = null;
  assert.equal((await cast()).flags.wildpath.area.persistence.duration, null);
  assert.equal(warn.mock.callCount(), 1);
});

test("endWithSource ends only its creature's lasting areas with endsWhen: \"sourceDies\" (S2)", async t => {
  const {scene, sourceToken, sourceActor, targetToken, targetActor, game, areas} = lastingAreaFixture(t);
  const cast = (label, token, persistence) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: `action:${label}`, label, area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence}}, sourceTokenId: token.id, sceneId: scene.id}}, state: {}});
  const mirror = await cast("Mirror", sourceToken, {endsWhen: "sourceDies"});
  const lasting = await cast("Lasting", sourceToken, {});
  const theirs = await cast("Theirs", targetToken, {endsWhen: "sourceDies"});
  assert.deepEqual([mirror, lasting].map(region => region.flags.wildpath.area.persistence.endsWhen), ["sourceDies", undefined],
    "the key reaches the Region's flag");
  game.users.activeGM = game.users.get("player-a");
  await areas.endWithSource(sourceActor);
  assert.equal(scene.regions.length, 3, "only the active GM ends them");
  game.users.activeGM = game.user;
  await areas.endWithSource(null);
  await areas.endWithSource(sourceActor);
  assert.deepEqual(scene.regions, [lasting, theirs], "its own keyed area ends; one without the key and another's stay");
  await areas.endWithSource(targetActor);
  assert.deepEqual(scene.regions, [lasting]);
});

test("endWithSource with \"sourceIncapacitated\" ends only its creature's areas keyed so, and a death only its sourceDies ones", async t => {
  const {scene, sourceToken, sourceActor, targetToken, areas} = lastingAreaFixture(t);
  const cast = (label, token, persistence) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: `action:${label}`, label, area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence}}, sourceTokenId: token.id, sceneId: scene.id}}, state: {}});
  const grove = await cast("Grove", sourceToken, {endsWhen: "sourceIncapacitated"});
  await cast("Mirror", sourceToken, {endsWhen: "sourceDies"});
  const theirs = await cast("Theirs", targetToken, {endsWhen: "sourceIncapacitated"});
  assert.equal(grove.flags.wildpath.area.persistence.endsWhen, "sourceIncapacitated", "the key reaches the Region's flag");
  await areas.endWithSource(sourceActor);
  assert.deepEqual(scene.regions, [grove, theirs], "a death ends its sourceDies area alone (Dead's own condition ends the other)");
  await areas.endWithSource(sourceActor, "sourceIncapacitated");
  assert.deepEqual(scene.regions, [theirs], "its Incapacitation ends its own keyed area; another creature's stays");
});

test("endWithSource dismisses a summoned cast once and leaves its other Tokens' Regions to Foundry, then ends the rest (S2)", async t => {
  const dismissed = [];
  const fixture = lastingAreaFixture(t, {dismissSummon: async (scene, ids) => {
    dismissed.push(...ids);
    // dismissCast: the whole cast leaves, and V14 deletes the Tokens' attached Regions itself.
    for ( const token of scene.tokens.filter(entry => entry.flags?.wildpath?.summon) ) scene.tokens.splice(scene.tokens.indexOf(token), 1);
    for ( const region of scene.regions.filter(entry => entry.flags.wildpath.area.anchorTokenId) ) await region.delete();
  }});
  const {scene, sourceToken, sourceActor, areas} = fixture;
  const wolves = [summonedToken(fixture, "wolf-a", {i: 2, j: 0}), summonedToken(fixture, "wolf-b", {i: 4, j: 0})];
  const carried = await areas.carry({state: {source: {tokenId: sourceToken.id},
    actionDefinition: carrying(4, {persistence: {endsWhen: "sourceDies"}})}}, wolves);
  const placed = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 1, y: 0}]},
    definition: {id: "action:mirror", label: "Mirror", area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence: {endsWhen: "sourceDies"}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {}});
  assert.equal(carried.length, 2);
  // A Region Foundry already deleted cannot be deleted again (the server's "does not exist").
  for ( const region of scene.regions ) {
    const remove = region.delete;
    region.delete = async function() {
      if ( !scene.regions.includes(this) ) throw new Error(`Region "${this.id}" does not exist!`);
      return remove.call(this);
    };
  }
  await areas.endWithSource(sourceActor);
  assert.deepEqual([dismissed, scene.regions.includes(placed), scene.regions.length], [["wolf-a"], false, 0],
    "the cast is dismissed once, the second wolf's Region is not deleted again, and the placed area after it still ends");
});

test("a death settled by settleDeaths ends its sourceDies areas before the sourceDies effects it gave (Checkpoint 1, S2)", async t => {
  const {scene, sourceToken, sourceActor, areas} = lastingAreaFixture(t);
  const cast = (label, persistence) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: `action:${label}`, label, area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {}});
  const mirror = await cast("Mirror", {endsWhen: "sourceDies"});
  const lasting = await cast("Lasting", {});
  const deleted = [];
  const effect = (id, metadata) => ({id, flags: {wildpath: {conditionEffect: {sourceRef: sourceActor.uuid, metadata}}}});
  const prisoner = {uuid: "Actor.prisoner", id: "prisoner", effects: [effect("trapped", {endsWhen: "sourceDies"}), effect("lasting", {})],
    async deleteEmbeddedDocuments(type, ids) { deleted.push({type, ids, mirrorStanding: scene.regions.includes(mirror)}); }};
  // The runtime's wiring: the dying adapter's endWithSource port is the areas adapter's.
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], actors: [prisoner], scenes: []},
    coordinator: {}, resolveAction: async () => ({ok: false}), fromUuid: uuid => (uuid === sourceActor.uuid ? sourceActor : null),
    endWithSource: actor => areas.endWithSource(actor)});
  await dying.settleDeaths([sourceActor.uuid]);
  assert.deepEqual(scene.regions, [lasting], "its sourceDies area ended; its area without the key stays");
  assert.deepEqual(deleted, [{type: "ActiveEffect", ids: ["trapped"], mirrorStanding: false}],
    "its sourceDies effect is deleted after its area is gone; its other effect stays");
});

/*
 * Mirror of Life Trapping as data (wave D B6): the converter's SRD Actions (wave D MI1), free Actions its GM uses from the
 * mirror's own object Token, as for a trap (its user's Magic action by hand). Its trap asks the save only of a creature
 * that sees it (Q92 (e)) and is not a Construct (Q126 (b) not built).
 */
const mirrorDefinition = prefix => JSON.parse(readFileSync(`packs/_source/srd-items/${
  readdirSync("packs/_source/srd-items").find(file => file.startsWith(prefix))}`, "utf8")).system.definition;
const MIRROR_ACTIVATE = mirrorDefinition("mirror-of-life-trapping-activate-");
const MIRROR_FREE = mirrorDefinition("mirror-of-life-trapping-free-trapped-creature-");

/**
 * The lasting area fixture's caster as the mirror at (0,0), the target 15 feet away at (3,0) and the far creature at
 * (5,0), every save failing. Each creature's statuses come from its effects, and a change to its effects runs the
 * removed adapter as Foundry's effect hooks do (not awaited); its Tokens move, hide and are marked a server trip later,
 * the movement authority fixing a move's area entries as it approves it (`entered`).
 */
function mirrorFixture(t) {
  const rolls = [];
  const provider = createTestRollProvider({result: {natural: 2, total: 2}});
  const execute = provider.execute;
  provider.execute = request => { rolls.push(request); return execute.call(provider, request); };
  const fixture = lastingAreaFixture(t, {rollProviders: [provider]});
  const {scene, game, areas, sourceActor, sourceToken, targetActor, targetToken, far, farToken, action} = fixture;
  action.system.definition = MIRROR_ACTIVATE;
  const free = actionItem(MIRROR_FREE, sourceActor);
  free.uuid = `${sourceActor.uuid}.Item.${free.id}`;
  const resolveFirst = globalThis.fromUuid;
  globalThis.fromUuid = async ref => (ref === free.uuid ? free : resolveFirst(ref));
  const {grid} = scene;
  Object.assign(grid, {getTopLeftPoint: offset => ({x: offset.i * grid.sizeX, y: offset.j * grid.sizeY}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / grid.sizeX * grid.distance})});
  scene.dimensions.sceneRect = {contains: (x, y) => (x >= 0) && (y >= 0) && (x < 1000) && (y < 1000)};
  sourceActor.documentName = "Actor";
  // A Foundry Collection iterates its documents, as the fixture's Scenes already do.
  game.actors[Symbol.iterator] = function* () { yield* this.values(); };
  const removed = createFoundryRemoved({game, fromUuidSync: ref => [sourceActor, targetActor, far].find(actor => actor.uuid === ref) ?? null});
  const hooks = [];
  const entered = [];
  for ( const [token, field] of [[sourceToken, 0], [targetToken, 3], [farToken, 5]] ) {
    Object.assign(token, {x: field * grid.sizeX, y: 0, hidden: false, flags: {},
      getCenterPoint(position) { return {x: (position?.x ?? this.x) + (grid.sizeX / 2), y: (position?.y ?? this.y) + (grid.sizeY / 2)}; },
      getOccupiedGridSpaceOffsets(position) { return [grid.getOffset({x: (position?.x ?? this.x) + 1, y: (position?.y ?? this.y) + 1})]; },
      async update(data, operation) {
        if ( operation?.movement ) entered.push(...areas.entered(this, {previous: {x: this.x, y: this.y}, position: {x: data.x, y: data.y}}));
        await new Promise(resolve => setTimeout(resolve));
        for ( const [path, value] of Object.entries(data) ) {
          if ( path === "flags.wildpath.removed" ) this.flags = {...this.flags, wildpath: {...this.flags.wildpath, removed: value}};
          else this[path] = value;
        }
      }});
    const actor = token.actor;
    let effects = [...(actor.effects ?? [])];
    Object.defineProperties(actor, {
      statuses: {configurable: true, get: () => new Set(effects.flatMap(effect => [...(effect.statuses ?? [])]))},
      effects: {configurable: true, get: () => effects, set(next) {
        const before = effects;
        effects = [...next];
        for ( const effect of [...before.filter(entry => !effects.includes(entry)), ...effects.filter(entry => !before.includes(entry))] ) {
          hooks.push(removed.onEffectChanged(effect));
        }
      }}});
    actor.deleteEmbeddedDocuments = async (type, ids) => { actor.effects = effects.filter(effect => !ids.includes(effect.id)); };
  }
  const trapped = actor => [...actor.effects].filter(effect => effect.statuses?.includes?.("trapped") || effect.statuses?.has?.("trapped"));
  const settled = () => Promise.all(hooks.splice(0));
  const startTurn = async (token, turn) => {
    game.combat.turn = turn;
    await areas.onTurn("turn.started", {combatant: {token}});
    await settled();
  };
  const activate = async () => {
    const declared = await fixture.player.declareActionIntent({...fixture.intent, area: {points: []}});
    assert.equal(declared.ok, true, JSON.stringify(declared));
    await settled();
  };
  return {...fixture, free, removed, entered, rolls, trapped, settled, startTurn, activate};
}

test("Mirror of Life Trapping (converted): a creature that sees it within 30 feet and fails its save is trapped and removed from the scene; a Blinded one and a Construct are not asked", async t => {
  assert.equal(validateActionDefinition(MIRROR_ACTIVATE).ok, true, JSON.stringify(validateActionDefinition(MIRROR_ACTIVATE).errors));
  assert.equal(validateActionDefinition(MIRROR_FREE).ok, true, JSON.stringify(validateActionDefinition(MIRROR_FREE).errors));
  const {scene, game, areas, sourceActor, targetActor, targetToken, far, farToken, rolls, trapped, settled, startTurn, activate} = mirrorFixture(t);
  far.system.details = {type: "construct"};
  await activate();
  const [region] = scene.regions;
  assert.deepEqual([region.attachment.token, region.flags.wildpath.area.persistence.endsWhen], ["source-token", "sourceDies"]);
  assert.deepEqual([trapped(targetActor), trapped(far)], [[], []], "appearing around a creature asks no save; entering or a turn start does");

  targetActor.effects = [{id: "blind", statuses: new Set(["blinded"]), flags: {}}];
  await startTurn(targetToken, 1);
  assert.deepEqual(trapped(targetActor), [], "a Blinded creature sees no reflection");
  targetActor.effects = [];
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  await settled();
  const [cell] = trapped(targetActor);
  assert.deepEqual([cell?.flags.wildpath.conditionEffect.metadata.returns, cell?.flags.wildpath.conditionEffect.metadata.endsWhen],
    ["source", "sourceDies"], "seeing it in the same turn (being left out spent nothing), it fails the Charisma save and is trapped");
  assert.equal(conditionsFrom(targetActor, sourceActor, game).trapped, true, "by the mirror");
  assert.deepEqual([targetToken.hidden, targetToken.flags.wildpath.removed], [true, {hidden: false}], "its Token is hidden");

  await startTurn(farToken, 2);
  assert.deepEqual(trapped(far), [], "a Construct is not asked");
  const asked = rolls.length;
  assert.ok(asked > 0, "the trapped creature's save was rolled");
  game.combat.turn = 3;
  const spent = structuredClone(region.flags.wildpath.area.applied);
  // Live round 10: the run went ahead and the authority, leaving out a creature on another plane, asked the GM for targets.
  assert.deepEqual(await areas.onTurn("turn.started", {combatant: {token: targetToken}}), [], "a prisoner's turn start in the area runs nothing");
  await settled();
  assert.deepEqual(region.flags.wildpath.area.applied, spent, "nor spends its once per turn there");
  assert.equal(trapped(targetActor).length, 1, "a prisoner's turn start in the area traps it no further");
  assert.equal(rolls.length, asked, "and asks it no save");
});

test("Mirror of Life Trapping (converted): Free from the mirror brings its prisoner back beside it, saved against only at its next turn start (Q135)", async t => {
  const {scene, gm, sourceActor, sourceToken, targetActor, targetToken, free, entered, trapped, settled, startTurn, activate} = mirrorFixture(t);
  await activate();
  await startTurn(targetToken, 1);
  assert.equal(trapped(targetActor).length, 1, "caught as its turn starts in sight of the mirror");
  // The mirror carried 60 feet away: where it was caught is outside the area now, so reappearing beside it is a step in.
  sourceToken.x = 600;
  const area = scene.regions[0].flags.wildpath.area;
  assert.equal(areaCovers(area, targetToken), false, "its hidden Token stands outside the area");
  const intent = buildFoundryActionUseIntent({actor: sourceActor, action: free, game: {user: {targets: new Set([{document: targetToken}])}}});
  const declared = await gm.declareActionIntent(intent.intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  await settled();
  assert.deepEqual(trapped(targetActor), [], "freed");
  assert.deepEqual([Math.abs(targetToken.x - 600) <= 50, targetToken.y <= 50, targetToken.hidden, targetToken.flags.wildpath.removed],
    [true, true, false, null], "beside the mirror, shown again");
  assert.equal(areaCovers(area, targetToken), true, "in the mirror's area");
  assert.deepEqual(entered, [], "reappearing in the mirror's area enters it as no walk in does: no save");
  await startTurn(targetToken, 2);
  assert.equal(trapped(targetActor).length, 1, "its next turn start in sight of the mirror: saved against again");
  assert.equal(scene.regions.length, 1, "the mirror stays active");
});

test("Mirror of Life Trapping (converted): the mirror shattering ends its area and frees every prisoner, each beside it in its own space", async t => {
  const {scene, game, sourceActor, targetActor, targetToken, far, farToken, areas, trapped, settled, startTurn, activate} = mirrorFixture(t);
  await activate();
  await startTurn(targetToken, 1);
  await startTurn(farToken, 2);
  assert.deepEqual([trapped(targetActor).length, trapped(far).length, targetToken.hidden, farToken.hidden], [1, 1, true, true]);
  const dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false}),
    fromUuid: uuid => (uuid === sourceActor.uuid ? sourceActor : null), endWithSource: actor => areas.endWithSource(actor)});
  // Its object Token's 10 Hit Points gone: the Action that killed it settles its death (settleDeaths).
  await dying.settleDeaths([sourceActor.uuid]);
  await settled();
  assert.deepEqual(scene.regions, [], "its area ended with it");
  assert.deepEqual([trapped(targetActor), trapped(far)], [[], []], "every prisoner freed");
  assert.deepEqual([[targetToken.x, targetToken.y, targetToken.hidden], [farToken.x, farToken.y, farToken.hidden]],
    [[50, 0, false], [50, 50, false]], "each beside the mirror, the second beside the first rather than on it");
});

test("an emanation is attached to its caster and covers whoever is next to the caster now", async t => {
  const {scene, sourceToken, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {shape: "emanation"});
  const declared = await player.declareActionIntent({...intent, area: {points: []}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(targetActor.system.resources.health.value, 24, "the emanation's own hit lands on the adjacent target");
  const [region] = scene.regions;
  assert.deepEqual([region.attachment.token, region.flags.wildpath.area.attached], ["source-token", true]);
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 20, "starting a turn next to the caster burns");
  // The caster walks away: the aura goes with it and no longer covers the target.
  sourceToken.getOccupiedGridSpaceOffsets = () => [{i: 6, j: 0}];
  scene.regions[0].flags.wildpath.area.applied = {};
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 20);
});

test("an area that catches nobody still happens and leaves its lasting area", async t => {
  const {scene, targetActor, player, gm, intent} = lastingAreaFixture(t);
  // Field (8,8) is in range (40 ft) and empty.
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 425, y: 425}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const state = gm.getRecord(declared.resolutionId).state;
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  assert.equal(scene.regions.length, 1);
  assert.equal(targetActor.system.resources.health.value, 30);
});

test("a creature that steps out of a lasting area exits it, and only an area answering exits notices", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.exited"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  const inside = {x: 50, y: 0};
  const outside = {x: 500, y: 0};
  assert.deepEqual(areas.exited(targetToken, {previous: inside, position: outside}).map(entry => entry.region.id), [region.id]);
  assert.deepEqual(areas.exited(targetToken, {previous: outside, position: inside}), [], "walking in is not leaving");
  assert.deepEqual(areas.entered(targetToken, {previous: outside, position: inside}), [], "an exit-only area ignores entries");
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(targetActor.system.resources.health.value, 20, "leaving it burns (after the cast's own 6)");
});

test("a Token removed from the scene (flags.wildpath.removed) enters and moves in no lasting area, but still leaves one", async t => {
  const {scene, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered", "area.exited"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  const into = {previous: {x: 500, y: 0}, position: {x: 50, y: 0}};
  const out = {previous: {x: 50, y: 0}, position: {x: 500, y: 0}};
  const ids = entries => entries.map(entry => entry.region.id);
  assert.deepEqual(ids(areas.entered(targetToken, into)), [region.id], "unmarked, it enters");
  // Hand-set as the removed adapter leaves it while the release places the Token.
  targetToken.flags = {...targetToken.flags, wildpath: {...targetToken.flags?.wildpath, removed: {hidden: false}}};
  assert.deepEqual(areas.entered(targetToken, into), [], "marked, it enters nothing: reappearing calls for no save");
  assert.deepEqual(ids(areas.exited(targetToken, out)), [region.id], "marked, it still leaves, releasing what it held there");
});

test("a Token removed from the scene moves in no area answering moving in it", async t => {
  const {region, feet, targetToken} = await thornsFixture(t);
  assert.deepEqual(feet(2, 5), [[region.id, 15]]);
  targetToken.flags = {...targetToken.flags, wildpath: {...targetToken.flags?.wildpath, removed: {hidden: true}}};
  assert.deepEqual(feet(2, 5), [], "marked, no feet are counted");
});

/** A strip of thorns over fields 2 to 6 of row 0 that hurt 2d4 for every 5 feet moved in it (Spike Growth's shape). */
async function thornsFixture(t, options={}) {
  const fixture = lastingAreaFixture(t, options);
  const {scene, areas, sourceToken, targetToken} = fixture;
  const thorns = {schemaVersion: 1, id: "action:thorns:lasting", label: "Thorns", costs: {allOf: []},
    damage: options.damage ?? [{id: "damage-1", expression: {type: "dice", number: 2, faces: 4}, damageType: "piercing"}]};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [2, 3, 4, 5, 6].map(x => ({x, y: 0}))}, definition: {id: "action:thorns", label: "Thorns", area: {shape: "radial",
    size: {value: 5, unit: "ft"}, persistence: {duration: {unit: "round", value: 10}, difficultTerrain: {types: []},
      triggers: [{on: ["area.moved"], per: 5, action: thorns}]}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}},
  state: {configuration: {}}});
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  const at = field => ({x: field * 50, y: 0});
  const feet = (from, to) => areas.moved(targetToken, {previous: at(from), position: at(to)}).map(entry => [entry.region.id, entry.feet]);
  return {...fixture, region, flag: region.flags.wildpath.area, feet};
}

test("moving in a lasting area counts the feet moved inside it on that step, and nothing outside it", async t => {
  const {region, flag, feet, areas, scene} = await thornsFixture(t);
  assert.equal(areas.hasCrossingAreas(scene), true, "moves on its Scene are checkpointed per step");
  assert.deepEqual(feet(2, 5), [[region.id, 15]], "three spaces inside: 15 feet");
  assert.deepEqual(feet(0, 3), [[region.id, 10]], "in from outside: only the two spaces inside count");
  assert.deepEqual(feet(0, 1), [], "outside it: nothing");
  assert.deepEqual(feet(6, 7), [], "a step out of it ends outside: nothing");
  assert.deepEqual(flag.difficultTerrain, {types: []});
  assert.deepEqual(feet(3, 4), [[region.id, 5]], "Difficult Terrain costs double but is 5 feet moved, as one step");
  assert.deepEqual(areas.entered(scene.tokens.get("target-token"), {previous: {x: 0, y: 0}, position: {x: 150, y: 0}}), [],
    "it answers no entering of its own");
});

test("moving 15 feet in a lasting area deals its damage three times over in one resolution, with physical dice", async t => {
  const seen = [];
  const physical = createPhysicalDiceProvider();
  const recording = {...physical, execute(request, context) { seen.push(request); return physical.execute.call(this, request, context); }};
  const {region, flag, targetActor, targetToken, areas, game} = await thornsFixture(t, {rollProviders: [recording],
    rollContext: {physicalRolls: [{total: 7}]}});
  const health = targetActor.system.resources.health.value;
  assert.ok(game.combat, "in combat, where once per turn would otherwise apply");
  const results = await areas.apply(region, flag, targetToken, "area.moved", {feet: 15});
  assert.equal(results.length, 1, "one resolution for the step");
  assert.deepEqual(seen.map(request => rollFormulaForRequest(request).formula), ["6d4"], "2d4 for each of the three 5 feet");
  assert.equal(targetActor.system.resources.health.value, health - 7, "the table's physical dice are the damage");
  assert.equal(flag.applied[targetToken.id], undefined, "it spends no once per turn");
  // The one supplied total (7) is possible on both 6d4 and 2d4, so neither roll is rejected and asked again.
  await areas.apply(region, flag, targetToken, "area.moved", {feet: 5});
  assert.equal(seen.length, 2, "the next step in the same turn hurts again");
  assert.equal(targetActor.system.resources.health.value, health - 14);
  assert.deepEqual(await areas.apply(region, flag, targetToken, "area.moved", {feet: 0}), [], "no distance inside: nothing");
  assert.deepEqual(await areas.apply(region, flag, targetToken, "area.moved", {feet: 4}), [], "less than 5 feet: nothing");
  assert.equal(seen.length, 2);
});

test("damage for each 5 feet moved repeats any spelling of its damage: plain dice merge, counted or bonused by an expression add copies", async t => {
  const byLevel = {type: "context", path: "castLevel"};
  const bonused = {type: "dice", number: 1, faces: 6, bonus: {type: "constant", value: 1}};
  const {region, flag, targetToken, areas} = await thornsFixture(t, {rollProviders: [createPhysicalDiceProvider()],
    rollContext: {physicalRolls: [{total: 13}]},
    damage: [{id: "damage-1", dice: {count: 2, faces: 4}, damageType: "piercing"},
      {id: "damage-2", valueExpression: bonused, damageType: "fire"},
      {id: "damage-3", expression: {type: "dice", number: byLevel, faces: 4}, damageType: "cold"},
      {id: "damage-4", amount: 2, damageType: "acid"}]});
  const [state] = await areas.apply(region, flag, targetToken, "area.moved", {feet: 15});
  const thrice = expression => ({type: "add", terms: [expression, expression, expression]});
  assert.deepEqual(state.actionDefinition.damage.map(part => part.expression), [
    {type: "dice", count: 2, faces: 4, number: 6},
    thrice(bonused),
    thrice({type: "dice", number: byLevel, faces: 4}),
    thrice({type: "constant", value: 2})]);
});

test("a hold its area gives only while in it (Web's Restrained: endsWhen leavesArea) ends on leaving, or with the area", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  flag.persistence.triggers = [{on: ["area.entered"], action: {schemaVersion: 1, id: "action:webs", label: "Webs", costs: {allOf: []},
    effects: [{id: "stuck", type: "condition", conditionId: "restrained", metadata: {endsWhen: "leavesArea"}}]}}];
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  const step = {previous: {x: 50, y: 0}, position: {x: 500, y: 0}};
  assert.deepEqual(areas.exited(targetToken, step).map(entry => entry.region.id), [region.id],
    "an area whose hold ends on leaving notices exits without a trigger of its own");
  const held = () => [...targetActor.effects].filter(effect => effect.system?.type === "restrained");
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "ActiveEffect");
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual(held().map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId), [region.id],
    "the hold names the Region it came from");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.deepEqual(held(), [], "leaving the webs ends it");

  // The webs moved off it (the GM drags the Region) end it as leaving them does.
  flag.applied = {};
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.equal(held().length, 1);
  const fields = flag.fields;
  await areas.move({options: {areaMove: {sceneId: scene.id, regionId: region.id, fields: [{x: 9, y: 9}]}}});
  assert.deepEqual(held(), [], "the area moved off it ends it");
  await areas.move({options: {areaMove: {sceneId: scene.id, regionId: region.id, fields}}});

  // The area ending ends it too, on whoever it still holds.
  flag.applied = {};
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.equal(held().length, 1);
  await areas.onRegionDeleted(region);
  assert.deepEqual(held(), []);

  // A Restrained it already has from elsewhere (a Net: another Action and source) is its own instance (Q19): the webs'
  // is stamped beside it, and leaving the webs ends only theirs.
  targetActor.effects = [...targetActor.effects, {id: "net", type: "condition", name: "Restrained", statuses: new Set(["restrained"]),
    system: {type: "restrained"}, flags: {wildpath: {conditionEffect: {conditionId: "restrained", sourceRef: "uuid:Actor.hunter",
      metadata: {actionDefinitionId: "action:net", escapeDC: 10}}}}}];
  flag.applied = {};
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual(held().map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId ?? null), [null, region.id],
    "the webs' Restrained beside the Net's, naming the Region");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.deepEqual(held().map(effect => effect.id), ["net"], "the Net still holds it");
});

test("the Djinni's Create Whirlwind stays while it concentrates: it holds whoever fails, hurts them as their turns start, and never the Djinni", async t => {
  const whirlwind = packCreatureItem("djinni-mmDjinni00000000", "Create Whirlwind");
  const fixture = lastingAreaFixture(t, {rollProviders: [createTestRollProvider({queue: [{natural: 2, total: 2}, {natural: 2, total: 2}, {total: 20}],
    result: {natural: 2, total: 2}})]});
  const {scene, game, areas, sourceActor, targetActor, targetToken, sourceToken, far, farToken, action, player, intent} = fixture;
  action.system.definition = whirlwind.system.definition;
  sourceActor.system.resources.health = {value: 20, max: 20};
  for ( const actor of [targetActor, far] ) actor.deleteEmbeddedDocuments = async (_type, ids) => {
    actor.effects = [...actor.effects].filter(effect => !ids.includes(effect.id));
  };
  const health = () => [sourceActor, targetActor, far].map(actor => actor.system.resources.health.value);
  const held = () => [sourceActor, targetActor, far].map(actor => [...actor.effects].filter(effect => effect.system?.type === "restrained").length);
  const before = health();
  // Its 20 feet around (3,0) cover all three, the far creature at (5,0) too.
  assert.equal((await player.declareActionIntent({...intent, area: {points: [{x: 175, y: 25}]}})).ok, true);
  const [region] = scene.regions;
  assert.equal(areaCovers(region.flags.wildpath.area, sourceToken), true, "the Djinni stands in it");
  assert.deepEqual([health(), held()], [before, [0, 1, 1]], "a save as it appears: Restrained, no damage yet, the Djinni unaffected");
  const start = token => areas.onTurn("turn.started", {combatant: {token, combat: game.combat}, context: {round: 1, turn: game.combat.turn}});
  game.combat.turn = 1;
  await start(targetToken);
  await start(sourceToken);
  assert.deepEqual(health(), [before[0], before[1] - 20, before[2]], "the 6d6 (20) as the held creature's own turn starts");
  // One that is Restrained by something else, or by nothing, takes none.
  far.effects = [];
  await start(farToken);
  assert.equal(health()[2], before[2]);
  // Entering saves once a turn.
  const entered = () => areas.apply(region, region.flags.wildpath.area, farToken, "area.entered");
  assert.deepEqual([(await entered()).length, (await entered()).length, held()[2]], [1, 0, 1]);
  // Moved off the near one, it lets go of it and keeps the far one.
  region.shapes = [{type: "grid", offsets: [{i: 5, j: 0}, {i: 6, j: 0}]}];
  await areas.onRegionUpdated(region, {shapes: region.shapes});
  assert.deepEqual(held(), [0, 0, 1]);
  // Its concentration ending ends it, and what it held.
  const [marker] = sourceActor.effects;
  await areas.onEffectDeleted(marker);
  assert.equal(scene.regions.length, 0);
  await areas.onRegionDeleted(region);
  assert.deepEqual(held(), [0, 0, 0]);
  // Its free move, once a turn on its own turn; the start-of-turn damage is no Action.
  const move = packCreatureItem("djinni-mmDjinni00000000", "Create Whirlwind (Move)").system;
  assert.deepEqual([move.definition.costs, move.definition.requires, move.definition.moveArea, move.ruleElements[0].data.recovery],
    [{allOf: [{capability: "create-whirlwind-move", amount: 1}]}, {equals: {path: "ownTurn", value: true}},
      {of: whirlwind.system.definition.id, distance: 20}, "turn"]);
  assert.equal(JSON.parse(readFileSync("packs/_source/srd-creatures/djinni-mmDjinni00000000.json", "utf8")).items
    .filter(item => item.name.startsWith("Create Whirlwind")).length, 2);
});

test("Smite of Protection: Divine Smite alone gives its paladin and the allies in its aura Half Cover, an aura of 30 feet from level 18", async t => {
  const feature = JSON.parse(readFileSync("packs/_source/srd-items/smite-of-protection-phbpdnSmiteOfPro.json", "utf8"));
  const fixture = lastingAreaFixture(t);
  const {scene, areas, automation, sourceActor, sourceToken, targetActor, targetToken, far, farToken} = fixture;
  const level = value => { sourceActor.system.classes = [{id: "paladin", name: "Paladin", level: value}]; };
  level(17);
  sourceActor.items = [{id: "smite", ...feature}];
  const foeToken = summonedToken(fixture, "foe", {i: 0, j: 1});
  const foe = foeToken.actor;
  for ( const token of [sourceToken, targetToken, farToken] ) token.disposition = 1;
  foeToken.disposition = -1;
  for ( const actor of [sourceActor, targetActor, far, foe] ) {
    actor.effects = [];
    actor.deleteEmbeddedDocuments = async (_type, ids) => { actor.effects = [...actor.effects].filter(effect => !ids.includes(effect.id)); };
  }
  const covered = () => [sourceActor, targetActor, far, foe].map(actor => [...actor.effects].filter(effect => effect.statuses?.has?.("coverHalf")
    || (effect.system?.type === "coverHalf")).length);
  const aura = () => [...sourceActor.effects].filter(effect => effect.name === "Smite of Protection");
  // The tags a completed cast of the shipped spell tells: its own Action's, never written by hand.
  const casting = file => actionCompletedEvent({state: {actionDefinition:
    JSON.parse(readFileSync(`packs/_source/srd-items/${file}.json`, "utf8")).system.definition}}).tags;
  let key = 0;
  const cast = file => automation.dispatch("action.cast", {actor: sourceActor, token: sourceToken, targets: [], tags: casting(file),
    key: `cast-${++key}`});
  for ( const {data: {action}} of feature.system.ruleElements ) {
    assert.deepEqual([validateActionDefinition(action).errors, validateCarriedArea(action.effects[0].ruleElements[0]).errors], [[], []]);
  }
  assert.deepEqual([(await cast("shining-smite-phbsplShiningSmi")).length, aura().length], [0, 0], "another smite does nothing");
  // Paladin's Smite is Divine Smite too, cast by the 2014 rules.
  for ( const smite of ["divine-smite-phbsplDivineSmit", "divine-smite-undead-or-fiend-1whw1n114z2zon00",
    "paladin-s-smite-1llhn9z4a3md1000", "paladin-s-smite-undead-or-fiend-9aib641e65tp2000"] ) {
    sourceActor.effects = [];
    await cast(smite);
    assert.equal(aura().length, 1, smite);
  }
  await cast("paladin-s-smite-1llhn9z4a3md1000");
  assert.equal(aura().length, 1, "a second smite refreshes the one aura");
  assert.deepEqual([aura()[0].duration, aura()[0].flags.wildpath.conditionEffect.metadata.endsWhen],
    [{value: 1, units: "rounds", expiry: "turnStart"}, "incapacitated"], "until its next turn starts, or it is Incapacitated");
  await areas.ownAreas(sourceToken);
  const [region] = scene.regions;
  assert.deepEqual(covered(), [1, 1, 0, 0], "itself and the ally beside it as it appears; not the ally 25 feet away, nor the enemy");
  const flag = region.flags.wildpath.area;
  await areas.apply(region, flag, targetToken, "area.exited");
  await areas.apply(region, flag, farToken, "area.entered");
  await areas.apply(region, flag, foeToken, "area.entered");
  assert.deepEqual(covered(), [1, 0, 1, 0], "an ally leaving loses it, one entering gains it, an enemy entering does not");
  // Its effect ends (the start of its next turn): so do the area and the cover.
  sourceActor.effects = [...sourceActor.effects].filter(effect => !aura().includes(effect));
  await areas.ownAreas(sourceToken);
  assert.equal(scene.regions.length, 0);
  await areas.onRegionDeleted(region);
  assert.deepEqual(covered(), [0, 0, 0, 0]);
  level(18);
  await cast("divine-smite-phbsplDivineSmit");
  await areas.ownAreas(sourceToken);
  assert.deepEqual([scene.regions.length, covered()], [1, [1, 1, 1, 0]], "30 feet from level 18, once");
});

test("an area's leavesArea ending is read in any form: in a list, as {when}, as a custom effect's own endsWhen (wave E A16)", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  // A homebrew bog: Restrained until hurt or out of it, and a custom Mired held only while in it.
  flag.persistence.triggers = [{on: ["area.entered"], action: {schemaVersion: 1, id: "action:bog", label: "Bog", costs: {allOf: []},
    effects: [{id: "stuck", type: "condition", conditionId: "restrained", metadata: {endsWhen: ["damaged", {when: "leavesArea"}]}},
      {id: "effect-1", type: "effect", name: "Mired", endsWhen: "leavesArea", ruleElements: [{schemaVersion: 1, id: "mired-1",
        type: "Modifier", data: {domains: ["speed.multiplier"], modifierType: "untyped", value: 0.5}}]}]}}];
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  assert.deepEqual(areas.exited(targetToken, {previous: {x: 50, y: 0}, position: {x: 500, y: 0}}).map(entry => entry.region.id),
    [region.id], "an area whose hold ends on leaving, in a list, notices exits without a trigger of its own");
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "ActiveEffect");
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  const held = () => [...targetActor.effects].filter(effect => (effect.system?.type === "restrained") || (effect.name === "Mired"))
    .map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId);
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual(held(), [region.id, region.id], "both name the Region they came from");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.deepEqual(held(), [], "leaving the bog ends both");
});

test("a custom effect its area gives only while in it (Spirit Guardians' Half Speed) is on it while it is in the area, beside other effects", async t => {
  const halved = {id: "effect-1", type: "effect", name: "Half Speed", ruleElements: [{schemaVersion: 1, id: "half-speed-1", type: "Modifier",
    data: {domains: ["speed.multiplier"], modifierType: "untyped", value: 0.5}}], duration: {value: 600, units: "seconds", expiry: "turnStart"},
    metadata: {endsWhen: "leavesArea"}};
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"],
    action: {...BURNING, id: "action:guardians:lasting", effects: [halved]}});
  // An unrelated custom effect it already has (another spell's, unstamped, no condition type) is not this one held elsewhere.
  targetActor.effects = [...targetActor.effects, {id: "blessed", name: "Blessed", statuses: new Set(["action:bless:effect-1"]), system: {},
    flags: {wildpath: {conditionEffect: {metadata: {}}}}}];
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "ActiveEffect");
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  const slowed = () => [...targetActor.effects].filter(effect => effect.name === "Half Speed");
  const health = () => targetActor.system.resources.health.value;
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  assert.deepEqual(slowed().map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId), [region.id],
    "the area appearing around it gives it Half Speed, naming the Region");
  assert.equal(health(), 24, "only the cast's burst: appearing repeats none of the area's damage");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.deepEqual(slowed(), [], "leaving the Emanation ends it");
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual([slowed().length, health()], [1, 20]);
  await areas.apply(region, flag, targetToken, "area.exited");
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual([slowed().length, health()], [1, 20], "back in on the same turn: slowed again, but no second damage");
  await areas.onRegionDeleted(region);
  assert.deepEqual(slowed(), [], "the Emanation ending (its caster's concentration moved on) ends it");
  assert.deepEqual([...targetActor.effects].map(effect => effect.id), ["blessed"], "the other spell's effect stays");
});

/** A lasting area's trigger that only holds a custom effect on whoever is in it (an Antimagic Field's, by hand). */
const FIELD = {schemaVersion: 1, id: "action:field:lasting", label: "Field", costs: {allOf: []}, effects: [{id: "effect-1", type: "effect",
  name: "In the Field", ruleElements: [{schemaVersion: 1, id: "field-1", type: "Modifier", data: {domains: ["speed.multiplier"],
    modifierType: "untyped", value: 0.5}}], metadata: {endsWhen: "leavesArea"}}]};

test("an emanation that includesAnchor covers its own Token from the cast on and through its steps (Antimagic Field, Q138 (a))", async t => {
  for ( const includesAnchor of [true, false] ) {
    const {scene, sourceActor, sourceToken, targetActor, player, areas, intent} = lastingAreaFixture(t, {shape: "emanation",
      on: ["area.entered"], action: FIELD, persistence: {includesAnchor}});
    await player.declareActionIntent({...intent, area: {points: []}});
    const [region] = scene.regions;
    const flag = region.flags.wildpath.area;
    const fielded = actor => [...actor.effects].filter(effect => effect.name === "In the Field")
      .map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId);
    assert.deepEqual([flag.persistence.includesAnchor, areaCovers(flag, sourceToken), fielded(sourceActor), fielded(targetActor)],
      includesAnchor ? [true, true, [region.id], [region.id]] : [undefined, false, [], [region.id]],
      `includesAnchor ${includesAnchor}: the caster is inside its own field, held by it as it appears, as the creature beside it is`);
    sourceToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 0, j: 0}];
    const step = {previous: {x: 0, y: 0}, position: {x: 500, y: 0}};
    assert.deepEqual([areas.exited(sourceToken, step), areas.entered(sourceToken, {previous: step.position, position: step.previous})],
      [[], []], "a long step neither leaves nor enters the field it carries");
    flag.persistence.triggers.push({on: ["area.moved"], action: BURNING});
    assert.deepEqual(areas.moved(sourceToken, step), [], "nor moves in it");
  }
});

test("a cast emanation that includesSpace is placed with its caster's own space: a creature sharing it is caught, the caster never", async t => {
  for ( const includesSpace of [true, false] ) {
    const {game, intent, targetToken} = areaFixture(t, {shape: "emanation", persistence: {includesSpace, triggers: []}});
    targetToken.getOccupiedGridSpaceOffsets = () => [{i: 0, j: 0}];
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: []}}, senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    assert.deepEqual([resolved.options.targets.map(target => target.tokenId), resolved.options.persistentArea.footprint.fields.length],
      includesSpace ? [["target-token"], 9] : [[], 8], `includesSpace ${includesSpace}: its ring, and its caster's space with it`);
  }
});

test("overlapping areas holding one custom effect hand it over: entering the second keeps the first's, leaving or ending the first hands it on", async t => {
  const {scene, sourceToken, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"], action: FIELD});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [first] = scene.regions;
  const [second] = await scene.createEmbeddedDocuments("Region", [{name: first.name, shapes: first.shapes,
    flags: {wildpath: {area: {...structuredClone(first.flags.wildpath.area), applied: {}}}}}]);
  const writes = [];
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    writes.push(["delete", ids]);
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  targetActor.updateEmbeddedDocuments = async (type, updates) => {
    assert.equal(type, "ActiveEffect");
    writes.push(["update", updates.map(update => update._id)]);
    for ( const update of updates ) {
      [...targetActor.effects].find(effect => effect.id === update._id).flags.wildpath.conditionEffect.metadata.regionId
        = update["flags.wildpath.conditionEffect.metadata.regionId"];
    }
  };
  const fielded = () => [...targetActor.effects].filter(effect => effect.name === "In the Field")
    .map(effect => [effect.id, effect.flags?.wildpath?.conditionEffect?.metadata?.regionId]);
  const [[id]] = fielded();
  assert.deepEqual(fielded(), [[id, first.id]], "the first field appearing around it gives it the effect");
  assert.equal((await areas.apply(second, second.flags.wildpath.area, targetToken, "area.entered")).length, 1,
    "entering the second still acts (refreshing it), so it stops a mover as entering any area does (Q139 (b) default)");
  assert.deepEqual(fielded(), [[id, first.id]], "the first keeps its stamp");
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.exited");
  assert.deepEqual([fielded(), writes], [[[id, second.id]], [["update", [id]]]], "leaving the first hands it to the second: one update");
  const away = {x: 500, y: 0};
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
  await areas.apply(second, second.flags.wildpath.area, targetToken, "area.exited", {position: away});
  assert.deepEqual(fielded(), [], "a step that left both (judged where it ended, not where the Token stands now) removes it");
  writes.length = 0;
  first.flags.wildpath.area.applied = {};
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
  await areas.onRegionDeleted(first);
  assert.deepEqual([fielded().map(([, regionId]) => regionId), writes], [[second.id], [["update", [fielded()[0][0]]]]],
    "the first ending hands it on too");
  await areas.apply(second, second.flags.wildpath.area, targetToken, "area.exited", {position: away});
  assert.deepEqual(fielded(), [], "leaving the last removes it");
  // An area that spares the creature (its caster's side, affects: "enemies") takes nothing over.
  second.flags.wildpath.area.persistence.affects = "enemies";
  targetToken.disposition = sourceToken.disposition;
  first.flags.wildpath.area.applied = {};
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.exited");
  assert.deepEqual(fielded(), [], "spared by the second, it loses the effect with the first");
  // A removed Token (it enters no area) or a dead creature (passed by) is not handed over either.
  second.flags.wildpath.area.persistence.affects = null;
  for ( const [removed, statuses] of [[true, []], [false, ["dead"]]] ) {
    targetToken.flags = {wildpath: removed ? {removed: {}} : {}};
    first.flags.wildpath.area.applied = {};
    await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
    assert.equal(fielded().length, 1, "the first gives it while the creature can still enter");
    targetActor.statuses = new Set(statuses);
    await areas.apply(first, first.flags.wildpath.area, targetToken, "area.exited");
    assert.deepEqual(fielded(), [], removed ? "a removed Token loses it with the first" : "so does a dead creature");
    targetActor.statuses = new Set();
  }
});

/** Antimagic Field's second trigger, hand-written (wave D B12): creatures summoned by ongoing spells wink out while inside. */
const WINKED_OUT_RULES = [{schemaVersion: 1, id: "winked-out.unaffected", type: "Unaffected", data: {actions: {}}},
  {schemaVersion: 1, id: "winked-out.sealed", type: "Forbid", data: {actions: {}}},
  {schemaVersion: 1, id: "winked-out.still", type: "ResourceCap", data: {resources: ["movement"], maximum: 0}}];
const WINKED_OUT = {schemaVersion: 1, id: "action:field:lasting-summons", label: "Field", costs: {allOf: []},
  targeting: {eligible: {atLeast: {path: "summon.castLevel", value: 0}}},
  effects: [{id: "effect-1", type: "effect", name: "Winked Out", metadata: {endsWhen: "leavesArea"}, ruleElements: WINKED_OUT_RULES}]};

test("a lasting area's trigger for creatures ongoing spells summoned (summon.castLevel, wave D B12): Winked Out while inside, a Simulacrum's copy too, never a familiar", async t => {
  assert.deepEqual(validateActionDefinition({schemaVersion: 1, id: "action:field", label: "Field", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape: "emanation", size: {value: 10, unit: "ft"},
      persistence: {triggers: [{on: ["area.entered"], action: WINKED_OUT}]}}}).errors, []);
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"], action: WINKED_OUT});
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  const winked = () => [...targetActor.effects].filter(effect => effect.name === "Winked Out");
  // Its Token's summon flag, as the summons adapter writes it: a level only when Dispel Magic could end it.
  const summoned = extra => { targetToken.flags = {wildpath: {summon: {casterUuid: "Actor.wizard", kind: "summon", ...extra}}}; };
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.deepEqual(winked(), [], "a creature no spell summoned stays itself as the field appears around it");
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  const enter = async extra => { summoned(extra); await areas.apply(region, flag, targetToken, "area.entered"); return winked().length; };
  assert.equal(await enter({}), 0, "an instantaneous spell's creature (Find Familiar) has no cast level");
  assert.equal(await enter({castLevel: 3}), 1, "a conjured creature winks out");
  assert.deepEqual(winked()[0].flags.wildpath.conditionEffect.metadata.regionId, region.id, "held by the field");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.equal(winked().length, 0, "back when it leaves");
  assert.equal(await enter({castLevel: 0}), 1, "a lasting cantrip's (Mage Hand) at level 0");
  await areas.apply(region, flag, targetToken, "area.exited");
  // The Simulacrum cross-check (plan S7): a dispellable copy keeps its cast level, so it winks out as the 2024 text says.
  assert.equal(await enter({castLevel: 7, of: "Actor.simulacrum"}), 1, "a Simulacrum's copy winks out");
});

test("two overlapping fields: the first ending hands its Winked Out and its other held effect to the second, not barred by Winked Out's own Unaffected", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"], action: WINKED_OUT});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [first] = scene.regions;
  // Antimagic Field's two triggers: its held effect (here FIELD's), then Winked Out for a conjured creature.
  first.flags.wildpath.area.persistence.triggers.unshift({on: ["area.entered"], action: FIELD});
  first.flags.wildpath.area.applied = {};
  targetActor.effects = [];
  targetToken.flags = {wildpath: {summon: {casterUuid: "Actor.wizard", kind: "summon", castLevel: 3}}};
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
  const [second] = await scene.createEmbeddedDocuments("Region", [{name: first.name, shapes: first.shapes,
    flags: {wildpath: {area: {...structuredClone(first.flags.wildpath.area), applied: {}}}}}]);
  const writes = [];
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    writes.push(["delete", ids]);
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  targetActor.updateEmbeddedDocuments = async (type, updates) => {
    writes.push(["update", updates.map(update => update._id)]);
    for ( const update of updates ) {
      [...targetActor.effects].find(effect => effect.id === update._id).flags.wildpath.conditionEffect.metadata.regionId
        = update["flags.wildpath.conditionEffect.metadata.regionId"];
    }
  };
  const held = () => [...targetActor.effects].filter(effect => ["Winked Out", "In the Field"].includes(effect.name))
    .map(effect => [effect.name, effect.flags.wildpath.conditionEffect.metadata.regionId]).sort();
  assert.deepEqual(held(), [["In the Field", first.id], ["Winked Out", first.id]]);
  assert.ok(targetActor.unaffectingRule(WINKED_OUT), "Winked Out leaves it untouched by the second field's trigger");
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.exited");
  assert.deepEqual(held(), [["In the Field", second.id], ["Winked Out", second.id]], "both handed to the second");
  assert.equal(writes.some(([kind]) => kind === "delete"), false, "nothing deleted");
});

test("an aura whose caster walks away exits the creatures it leaves behind", async t => {
  const {scene, sourceToken, targetToken, player, areas, intent} = lastingAreaFixture(t, {shape: "emanation", on: ["area.exited"]});
  await player.declareActionIntent({...intent, area: {points: []}});
  sourceToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 0, j: 0}];
  const sweeps = areas.swept(sourceToken, {previous: {x: 0, y: 0}, position: {x: 500, y: 0}});
  assert.deepEqual(sweeps.map(({event, tokens}) => [event, tokens.map(token => token.id)]), [["area.exited", [targetToken.id]]]);
  assert.deepEqual(areas.swept(sourceToken, {previous: {x: 500, y: 0}, position: {x: 0, y: 0}}), [],
    "walking back covers the creature again, which an exit-only aura does not answer");
});

test("an aura enters no creature while it or its caster is removed from the scene (flags.wildpath.removed), but still exits", async t => {
  const {scene, sourceToken, targetToken, player, areas, intent} = lastingAreaFixture(t, {shape: "emanation",
    on: ["area.entered", "area.exited"]});
  await player.declareActionIntent({...intent, area: {points: []}});
  sourceToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 0, j: 0}];
  const away = {previous: {x: 0, y: 0}, position: {x: 500, y: 0}};
  const back = {previous: {x: 500, y: 0}, position: {x: 0, y: 0}};
  const sweeps = step => areas.swept(sourceToken, step).map(({event, tokens}) => [event, tokens.map(token => token.id)]);
  assert.deepEqual(sweeps(back), [["area.entered", [targetToken.id]]], "unmarked, walking back enters it");
  const mark = token => { token.flags = {...token.flags, wildpath: {...token.flags?.wildpath, removed: {hidden: false}}}; };
  const unmark = token => { delete token.flags.wildpath.removed; };
  mark(targetToken);
  assert.deepEqual(sweeps(back), [], "a marked creature is not entered");
  assert.deepEqual(sweeps(away), [["area.exited", [targetToken.id]]], "a marked creature is still exited");
  unmark(targetToken);
  mark(sourceToken);
  assert.deepEqual(sweeps(back), [], "a marked caster's aura enters nobody");
  assert.deepEqual(sweeps(away), [["area.exited", [targetToken.id]]], "a marked caster's aura still exits");
});

/** A summoned creature's Token (a Flaming Sphere, a Guardian of Faith) beside the lasting area fixture's creatures. */
function summonedToken(fixture, id, offset, actionId="action:sphere") {
  const {scene, sourceActor} = fixture;
  const actor = withFoundryActorSystem(fakeActor(`${id}-model`, {system: targetActorSystem(10, 10)}));
  const token = fakeTokenDocument({id, actor, scene, offset});
  Object.assign(actor, {uuid: `${token.uuid}.Actor.${actor.id}`, isToken: true, token, tokens: [token]});
  token.flags = {wildpath: {summon: {casterUuid: sourceActor.uuid, kind: "summon", actionId}}};
  token.update = async data => { token.light = data.light; };
  scene.tokens.push(token);
  return token;
}

/** A summon Action whose creature carries a lasting area of BURNING, `damage` a time, on `on` (summon.area). */
const carrying = (damage, {on=["turn.ended"], size=5, persistence={}, targeting=null}={}) => ({schemaVersion: 1, id: "action:sphere", label: "Sphere",
  costs: {allOf: []}, summon: {actorRef: "Actor.sphere", count: 1, area: {shape: "emanation", size: {value: size, unit: "ft"},
    persistence: {...persistence, triggers: [{on, action: {...BURNING, damage: [{...BURNING.damage[0], expression: {type: "constant", value: damage}}],
      ...(targeting ? {targeting} : {})}}]}}}});

test("a summon's carried area: attached to its creature, drawn as it is worked out, its caster's, its slot's, never itself (summon.area)", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, sourceToken, targetActor, targetToken, far, farToken, areas, game} = fixture;
  const sphere = summonedToken(fixture, "sphere", {i: 2, j: 0});
  const light = {persistence: {light: {bright: 20, dim: 40}}};
  const spell = definition => ({...definition, metadata: {spellLevel: 2}});
  const event = {state: {source: {tokenId: sourceToken.id}, actionDefinition: spell(carrying(4, light)),
    configuration: {castingLevel: 3, effectiveDefinition: spell(carrying(6, light))}}};
  const [region] = await areas.carry(event, [sphere]);
  const flag = region.flags.wildpath.area;
  assert.deepEqual([region.attachment.token, flag.anchorTokenId, flag.sourceTokenId, flag.castLevel], ["sphere", "sphere", "source-token", 3],
    "it follows the sphere; it is its caster's; the slot it was cast with, so Dispel Magic can choose it (Q31)");
  assert.deepEqual(spellAreasWithin(sourceToken, 120).map(entry => entry.region), [region], "Dispel Magic lists it");
  assert.deepEqual(flag.fields, areaFields(flag, scene), "drawn where it is worked out");
  assert.equal(region.shapes[0].offsets.length, flag.fields.length);
  assert.ok(flag.fields.length > 1, "its ring, not the sphere's own space");
  assert.deepEqual(sphere.light, {bright: 20, dim: 40, negative: false}, "its light is the sphere's");
  await endTurn(areas, game, targetToken, 0);
  assert.equal(targetActor.system.resources.health.value, 24, "the configured (upcast) damage, as its turn ends beside the sphere");
  const sphereHealth = sphere.actor.system.resources.health.value;
  await endTurn(areas, game, sphere, 0);
  await endTurn(areas, game, farToken, 0);
  assert.deepEqual([sphere.actor.system.resources.health.value, far.system.resources.health.value], [sphereHealth, 30],
    "never the sphere itself, nor one out of reach");
  const [unslotted] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: spell(carrying(4))}},
    [summonedToken(fixture, "sphere-2", {i: 6, j: 0})]);
  assert.equal(unslotted.flags.wildpath.area.castLevel, 2, "with no slot chosen, its spell's own level");
  // An undispellable summon's area keeps no level either: dispelling it would end the summon (wave D S7).
  const undispellable = spell(carrying(4));
  undispellable.summon.dispellable = false;
  const [kept] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: undispellable,
    configuration: {castingLevel: 3}}}, [summonedToken(fixture, "sphere-3", {i: 8, j: 0})]);
  assert.equal(kept.flags.wildpath.area.castLevel, null, "summon.dispellable: false reaches the area it carries");
  game.users.activeGM = game.users.get("player-a");
  assert.deepEqual(await areas.carry(event, [sphere]), [], "only the active GM");
});

/** A CarriedArea rule (a gibbering mouther's Aberrant Ground: 10-foot Difficult Terrain around it), `rest` its other rule keys. */
const aberrantGround = (rest={}) => ({schemaVersion: 1, id: "aberrant-ground", type: "CarriedArea", data: {label: "Aberrant Ground",
  area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {difficultTerrain: {types: []}, triggers: []}}}, ...rest});

test("validateCarriedArea: an emanation with no lifetime of its own, a valid lasting area, and no predicate; a summon's area keeps its own rules", () => {
  assert.deepEqual(validateCarriedArea(aberrantGround()), {ok: true, errors: []});
  const paths = rule => validateCarriedArea(rule).errors.map(entry => entry.path);
  const persisting = extra => aberrantGround({data: {area: {...aberrantGround().data.area, persistence: {...aberrantGround().data.area.persistence, ...extra}}}});
  assert.deepEqual([{concentration: true}, {duration: {unit: "round", value: 10}}, {onObject: "o"}, {budget: {damage: 60}}, {endsWhen: "sourceDies"}]
    .map(extra => paths(persisting(extra))), Array(5).fill(["data.area.persistence"]), "concentration, a duration, an object, a budget, an ending");
  assert.deepEqual(paths(aberrantGround({predicate: {equals: {path: "a", value: 1}}})), ["predicate"], "gated by an effect, not a predicate");
  assert.deepEqual([paths({...aberrantGround(), data: {area: {shape: "radial"}}}), paths({...aberrantGround(), data: {}})],
    [["data.area"], ["data.area"]], "not an emanation, or none");
  assert.deepEqual(paths(persisting({affects: "everyone"})), ["data.area.persistence.affects"], "then its persistence as any lasting area's");
  // A summon's carried area may still spend a budget (Guardian of Faith), but has no duration of its own.
  const summon = persistence => validateActionDefinition({schemaVersion: 1, id: "action:guardian", label: "Guardian", costs: {allOf: []},
    summon: {actorRef: "Actor.guardian", area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence}}}).errors
    .filter(entry => entry.path.startsWith("summon.area")).map(entry => entry.path);
  assert.deepEqual([summon({budget: {damage: 60}}), summon({duration: {unit: "round", value: 1}})], [[], ["summon.area.persistence"]]);
});

test("a creature's own carried areas: one Region per counted CarriedArea rule, its own, GM-only while hidden, gone with its owner (ownAreas)", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, game, areas} = fixture;
  const mouther = summonedToken(fixture, "mouther", {i: 4, j: 0});
  const actor = mouther.actor;
  const item = {id: "feat", uuid: `${actor.uuid}.Item.feat`, name: "Aberrant Ground", type: "feature", system: {ruleElements: [aberrantGround()]}};
  Object.assign(actor, {items: [item], effects: [], statuses: new Set()});
  const own = () => scene.regions.filter(region => region.flags.wildpath.area.carriedBy);
  // Two runs at once (a Token placed while its creature's effects change) make one Region.
  await Promise.all([areas.ownAreas(mouther), areas.ownAreas(mouther)]);
  assert.equal(own().length, 1, "one, however often it runs");
  const [region] = own();
  const flag = region.flags.wildpath.area;
  assert.deepEqual([flag.carriedBy.owner, flag.carriedBy.rule, flag.anchorTokenId, flag.sourceTokenId, flag.sourceActorRef, flag.castLevel, region.attachment.token,
    region.name, flag.actionDefinitionId, region.visibility, region.behaviors?.[0]?.type],
  [item.uuid, "aberrant-ground", "mouther", "mouther", actor.uuid, null, "mouther", "Aberrant Ground", "carried:feat:aberrant-ground",
    2, "modifyMovementCost"], "the creature's own, carried around it, seen by everyone, Difficult Terrain");
  assert.deepEqual(flag.fields, areaFields(flag, scene));
  await areas.ownAreas(mouther);
  assert.deepEqual(own(), [region], "a second run keeps it");
  // Hidden, only the GM sees it; revealed, everyone again.
  mouther.hidden = true;
  await areas.ownAreas(mouther);
  assert.deepEqual([own().length, region.visibility], [1, 1], "the same Region, the GM's only");
  mouther.hidden = false;
  await areas.ownAreas(mouther);
  assert.equal(region.visibility, 2);
  // Gone while its owner doesn't count; back when it does.
  const cases = [["unequipped", () => { item.system.active = false; }, () => { delete item.system.active; }],
    ["needing attunement", () => { item.system.attunement = "required"; }, () => { item.system.attunement = "attuned"; }],
    ["the rule disabled", () => { item.system.ruleElements[0].enabled = false; }, () => { delete item.system.ruleElements[0].enabled; }],
    ["dead", () => actor.statuses.add("dead"), () => actor.statuses.delete("dead")],
    ["deleted", () => actor.items.splice(0), () => actor.items.push(item)]];
  for ( const [label, off, on] of cases ) {
    off();
    await areas.ownAreas(mouther);
    assert.equal(own().length, 0, `${label}: it ends`);
    on();
    await areas.ownAreas(mouther);
    assert.equal(own().length, 1, `${label} no more: it is made again`);
  }
  // A hidden Token's area is made the GM's only.
  mouther.hidden = true;
  actor.items.splice(0);
  await areas.ownAreas(mouther);
  actor.items.push(item);
  await areas.ownAreas(mouther);
  assert.equal(own()[0].visibility, 1, "made hidden");
  mouther.hidden = false;
  // An effect's rule: while it is enabled and not suppressed (an Antimagic Field over its source).
  actor.items.splice(0);
  const effect = {id: "cloak", uuid: `${actor.uuid}.ActiveEffect.cloak`, name: "Cloak of Hush", disabled: false, isSuppressed: false,
    system: {ruleElements: [aberrantGround({id: "hush", data: {area: {shape: "emanation", size: {value: 5, unit: "ft"}}}})]}};
  actor.effects.push(effect);
  await areas.ownAreas(mouther);
  assert.deepEqual(own().map(entry => [entry.name, entry.flags.wildpath.area.carriedBy.rule]), [["Cloak of Hush", "hush"]],
    "the Item's gone, the effect's made, named by its owner when the rule has no label");
  effect.isSuppressed = true;
  await areas.ownAreas(mouther);
  assert.equal(own().length, 0, "suppressed");
  effect.isSuppressed = false;
  effect.disabled = true;
  await areas.ownAreas(mouther);
  assert.equal(own().length, 0, "disabled");
  effect.disabled = false;
  // Each Token of one creature carries its own.
  const twin = summonedToken(fixture, "twin", {i: 9, j: 0});
  twin.actor = actor;
  await areas.ownAreas(mouther);
  await areas.ownAreas(twin);
  assert.deepEqual(own().map(entry => entry.flags.wildpath.area.anchorTokenId).sort(), ["mouther", "twin"]);
  // Only the active GM makes or ends any.
  game.users.activeGM = game.users.get("player-a");
  actor.effects.splice(0);
  assert.deepEqual(await areas.ownAreas(mouther), []);
  assert.equal(own().length, 2, "a non-GM client ends nothing");
});

test("ownAreas reads rules as its creature does: suppressed is not wanted, an edit is made again, id-less rules are each one, {{host}} is bound", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, areas} = fixture;
  const mouther = summonedToken(fixture, "mouther", {i: 4, j: 0});
  const item = {id: "feat", uuid: "Item.feat", name: "Aberrant Ground", type: "feature", system: {ruleElements: [aberrantGround()]}};
  Object.assign(mouther.actor, {items: [item], effects: [], statuses: new Set()});
  const own = () => scene.regions.filter(region => region.flags.wildpath.area.carriedBy);
  await areas.ownAreas(mouther);
  item.system.ruleElements[0].suppressed = true;
  await areas.ownAreas(mouther);
  assert.equal(own().length, 0, "a suppressed rule carries nothing");
  delete item.system.ruleElements[0].suppressed;
  await areas.ownAreas(mouther);
  const [before] = own();
  item.system.ruleElements[0].data.area.size.value = 15;
  await areas.ownAreas(mouther);
  assert.deepEqual([own().length, own()[0] === before, own()[0].flags.wildpath.area.size], [1, false, 15], "an edited rule is made again");
  await areas.ownAreas(mouther);
  assert.equal(own()[0].flags.wildpath.area.size, 15, "and then kept");
  // Two rules with no id (the sheet's default) are two areas.
  item.system.ruleElements = [aberrantGround({id: ""}), aberrantGround({id: ""})];
  await areas.ownAreas(mouther);
  assert.deepEqual(own().map(region => region.flags.wildpath.area.carriedBy.rule).sort(), ["#0", "#1"]);
  // An effect's {{host}} is the Item holding it.
  mouther.actor.items.splice(0);
  mouther.actor.effects.push({id: "ward", uuid: "Item.staff.ActiveEffect.ward", name: "Ward", parent: {documentName: "Item", id: "staff"},
    system: {ruleElements: [aberrantGround({data: {label: "{{host}} ward", area: {shape: "emanation", size: {value: 5, unit: "ft"}}}})]}});
  await areas.ownAreas(mouther);
  assert.deepEqual(own().map(region => region.name), ["staff ward"]);
});

test("every area attached to a Token is the GM's only while it is hidden, a summon's too (create, ownAreas)", async t => {
  const fixture = lastingAreaFixture(t);
  const {sourceToken, areas} = fixture;
  const sphere = summonedToken(fixture, "sphere", {i: 2, j: 0});
  Object.assign(sphere.actor, {items: [], effects: [], statuses: new Set()});
  sphere.hidden = true;
  const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: carrying(4)}}, [sphere]);
  assert.equal(region.visibility, 1, "made hidden");
  sphere.hidden = false;
  await areas.ownAreas(sphere);
  assert.equal(region.visibility, 2, "revealed with its Token");
});

test("an invalid CarriedArea rule makes nothing, and the GM is told once (ownAreas)", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, areas} = fixture;
  const mouther = summonedToken(fixture, "mouther", {i: 4, j: 0});
  const warn = t.mock.method(globalThis.console, "warn", () => {});
  Object.assign(mouther.actor, {effects: [], statuses: new Set(), items: [{id: "feat", uuid: "Item.feat", name: "Aberrant Ground", type: "feature",
    system: {ruleElements: [aberrantGround({predicate: {equals: {path: "a", value: 1}}}), aberrantGround({id: "lasting",
      data: {area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round", value: 10}}}}})]}}]});
  await areas.ownAreas(mouther);
  await areas.ownAreas(mouther);
  assert.equal(scene.regions.length, 0, "neither is made");
  assert.equal(warn.mock.calls.filter(call => String(call.arguments[0]).includes("CarriedAreaInvalid")).length, 2, "once for each rule");
});

test("an area that includesSpace covers its anchor's space, not its anchor, and a mover: \"anchor\" trigger answers only its anchor's step (Fire Form), a \"creature\" one only a creature's own (Ooze Cube)", async t => {
  for ( const mover of ["anchor", "creature", null] ) {
    const fixture = lastingAreaFixture(t);
    const {scene, sourceToken, targetActor, targetToken, far, farToken, areas} = fixture;
    let at = {i: 2, j: 0};
    const elemental = summonedToken(fixture, "elemental", at);
    elemental.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : at];
    const fireForm = carrying(5, {on: ["area.entered"], size: 0, persistence: {includesSpace: true}});
    Object.assign(fireForm.summon.area.persistence.triggers[0], {once: "turn", ...(mover ? {mover} : {})});
    assert.deepEqual(validateActionDefinition(fireForm).errors.filter(error => error.path.startsWith("summon.area")), []);
    const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: fireForm}}, [elemental]);
    const flag = region.flags.wildpath.area;
    assert.deepEqual([flag.persistence.includesSpace, flag.fields.length, region.shapes[0].offsets.length], [true, 1, 1],
      "drawn as its own space, the only field it covers");
    assert.deepEqual([areaCovers(flag, elemental), areaCovers(flag, targetToken)], [false, false], "neither itself nor the creature beside it");
    const step = {previous: {x: 100, y: 0}, position: {x: 50, y: 0}};
    assert.deepEqual(areas.swept(elemental, step).map(({event, tokens}) => [event, tokens.map(token => token.id)]),
      [["area.entered", [targetToken.id]]], "its step into the target's space enters it");
    at = {i: 1, j: 0};
    assert.deepEqual([areaCovers(flag, elemental), areaCovers(flag, targetToken)], [false, true], "a creature sharing its space is in it");
    await areas.apply(region, flag, targetToken, "area.entered", {swept: true});
    const sweeps = mover !== "creature";
    assert.equal(targetActor.system.resources.health.value, sweeps ? 25 : 30,
      sweeps ? "burned as the elemental enters its space" : "mover \"creature\": the elemental moving onto it burns nobody");
    await areas.apply(region, flag, targetToken, "area.entered", {swept: true});
    assert.equal(targetActor.system.resources.health.value, sweeps ? 25 : 30, "only the first time on a turn");
    // Another creature walks into the elemental's space: its own step, not the elemental's.
    farToken.getOccupiedGridSpaceOffsets = () => [{i: 1, j: 0}];
    await areas.apply(region, flag, farToken, "area.entered");
    assert.equal(far.system.resources.health.value, (mover === "anchor") ? 30 : 25,
      (mover === "anchor") ? "mover \"anchor\": walking into it burns nobody" : "without mover or with \"creature\", walking into it burns");
  }
});

test("a ram ending in a creature's space: the area its creature carries answers area.rammed there, and its move is over (Q33)", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, sourceToken, targetActor, far, areas, game} = fixture;
  // Rolled into the target's square (1,0); the far creature at (5,0) is out of its 5-foot reach.
  const sphere = summonedToken(fixture, "sphere", {i: 1, j: 0});
  await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: carrying(4, {on: ["turn.ended", "area.rammed"]})}}, [sphere]);
  const updates = [];
  sphere.actor.update = async data => { updates.push(data); };
  sphere.actor.system.resources.movement = {spent: 10, max: 30};
  const event = {type: "movement.completed", data: {movementKind: "voluntary", tokenRef: `token:${scene.id}.sphere`}};
  assert.deepEqual(await areas.rammed(event), [], "a creature without occupancy.ram rams nothing");
  sphere.actor.getStatistic = domains => ([domains].flat().includes("occupancy.ram") ? {totalModifier: 1} : null);
  assert.deepEqual(await areas.rammed({...event, data: {...event.data, movementKind: "forced"}}), [], "only its own move");
  assert.deepEqual(await areas.rammed({...event, type: "movement.interrupted"}), [], "only a completed one");
  assert.equal(targetActor.system.resources.health.value, 30);
  // The move's own payment (10 feet) lands after the event: the ram spends the rest after it, not under it.
  const settled = async () => { updates.push("paid"); };
  assert.equal((await areas.rammed(event, {settled})).length, 1);
  assert.equal(updates.shift(), "paid");
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 30],
    "the creature it was rolled into takes its spell's damage, no one else");
  assert.deepEqual(updates, [{"system.resources.movement.spent": 30}], "it moves no more this turn");
  const {footprint} = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(sphere);
  // Live, the Token document still reads the square before when the event comes: where it ended is the event's to say.
  sphere.x -= 100;
  await areas.rammed({...event, data: {...event.data, actualDestination: {footprint}}});
  sphere.x += 100;
  assert.equal(updates.length, 2, "stopped again; its area has already acted on the creature this turn");
  updates.length = 1;
  assert.deepEqual(await areas.rammed({...event, data: {...event.data, origin: {footprint}}}), [],
    "a move that set out in the creature's space (on within a Large one) rams it no more");
  assert.deepEqual([targetActor.system.resources.health.value, updates.length], [26, 1]);
  game.users.activeGM = game.users.get("player-a");
  assert.deepEqual(await areas.rammed(event), [], "only the active GM");
});

test("a lasting area's budget: it ends once its triggers dealt that much, dismissing the summon carrying it; the rest of a sweep is spared", async t => {
  const dismissed = [];
  const fixture = lastingAreaFixture(t, {dismissSummon: async (scene, ids) => dismissed.push(...ids)});
  const {scene, sourceToken, targetActor, targetToken, far, farToken, areas, game} = fixture;
  // A guardian at (3,0): 10 feet reaches both the target at (1,0) and the far creature at (5,0).
  const guardian = summonedToken(fixture, "guardian", {i: 3, j: 0});
  const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id},
    actionDefinition: carrying(4, {on: ["area.entered"], size: 10, persistence: {budget: {damage: 10}}})}}, [guardian]);
  const flag = region.flags.wildpath.area;
  for ( const turn of [1, 2] ) {
    game.combat.turn = turn;
    await areas.apply(region, flag, targetToken, "area.entered");
  }
  assert.deepEqual([targetActor.system.resources.health.value, flag.dealt, dismissed], [22, 8, []], "8 of 10 dealt");
  game.combat.turn = 3;
  await areas.apply(region, {...flag}, farToken, "area.entered");
  assert.deepEqual([far.system.resources.health.value, flag.dealt, dismissed], [26, 12, ["guardian"]],
    "the strike crossing it deals its full damage, then the guardian vanishes");
  // Foundry deletes its Region with its Token without waiting: a creature the same sweep listed after it is spared.
  game.combat.turn = 4;
  assert.deepEqual(await areas.apply(region, {...flag, dealt: 0}, targetToken, "area.entered"), [], "read from the live Region");
  assert.equal(targetActor.system.resources.health.value, 22);
  // An area no summon carries is deleted instead.
  const placed = await areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(targetToken).footprint.fields},
    definition: {id: "action:ward", label: "Ward", area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {budget: {damage: 4},
      triggers: [{on: ["area.entered"], action: BURNING}]}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {}});
  game.combat.turn = 5;
  await areas.apply(placed, placed.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(scene.regions.includes(placed), false);
});

test("a carried area's spell ends with it: its summon dismissed when it is dispelled or 2024 Darkness of its level covers its light (Q31, Q99 (f))", async t => {
  const dismissed = [];
  const fixture = lastingAreaFixture(t, {dismissSummon: async (scene, ids) => dismissed.push(...ids)});
  const {scene, sourceToken, areas} = fixture;
  const sphere = summonedToken(fixture, "sphere", {i: 2, j: 0});
  const lit = {...carrying(4, {persistence: {light: {bright: 20, dim: 40}}}), metadata: {spellLevel: 2}};
  const carry = castingLevel => areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: lit,
    configuration: {castingLevel}}}, [sphere]);
  const [region] = await carry(2);
  await areas.end(region);
  assert.deepEqual([dismissed, scene.regions.includes(region)], [["sphere"], true],
    "the sphere is dismissed (its Region goes with its Token), not its Region deleted alone");
  // 2024 Darkness at level 2 cast over the sphere's light ends a sphere cast at level 2, not one cast at level 3.
  const darkness = castingLevel => areas.create({options: {persistentArea: {footprint: {topology: region.flags.wildpath.area.topology,
    fields: region.flags.wildpath.area.fields}, definition: {id: "action:darkness", label: "Darkness", area: {shape: "radial",
    size: {value: 15, unit: "ft"}, persistence: {light: {bright: 15, darkness: true, dispels: 2, spellLevel: 2}}}},
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel}}});
  dismissed.length = 0;
  await darkness(2);
  assert.deepEqual(dismissed, ["sphere"], "Darkness ends the sphere's spell");
  scene.regions.splice(0);
  dismissed.length = 0;
  const [stronger] = await carry(3);
  await darkness(2);
  assert.deepEqual([dismissed, scene.regions.includes(stronger)], [[], true], "a sphere cast at level 3 outlasts it");
  // An area no summon carries: its Region is deleted.
  await areas.end(stronger);
  assert.deepEqual(dismissed, ["sphere"]);
  const placed = scene.regions.find(entry => entry.flags.wildpath.area.label === "Darkness");
  await areas.end(placed);
  assert.equal(scene.regions.includes(placed), false);
  // Darkness cast on another spell's summon (a Spiritual Weapon): dispelling it ends only the Darkness.
  const weapon = summonedToken(fixture, "weapon", {i: 9, j: 9}, "action:spiritual-weapon");
  const anchored = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 9, y: 9}]},
    definition: {id: "action:darkness", label: "Darkness", area: {shape: "radial",
      size: {value: 15, unit: "ft"}, persistence: {light: {bright: 15, darkness: true}}}}, sourceTokenId: sourceToken.id,
    sceneId: scene.id}}}, {anchor: weapon});
  await areas.end(anchored);
  assert.deepEqual([dismissed, scene.regions.includes(anchored)], [["sphere"], false], "the weapon stays; the Darkness goes");
});

test("2024 Darkness ends a carried area's light where it reaches, its dim light, not only its own ring (Q99 (f))", async t => {
  const dismissed = [];
  const fixture = lastingAreaFixture(t, {dismissSummon: async (scene, ids) => dismissed.push(...ids)});
  const {scene, sourceToken, areas} = fixture;
  const sphere = summonedToken(fixture, "sphere", {i: 2, j: 0});
  const lit = {...carrying(4, {persistence: {light: {bright: 20, dim: 40}}}), metadata: {spellLevel: 2}};
  await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: lit, configuration: {castingLevel: 2}}}, [sphere]);
  const darkness = x => areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x, y: 0}]},
    definition: {id: "action:darkness", label: "Darkness", area: {shape: "radial", size: {value: 15, unit: "ft"},
      persistence: {light: {bright: 15, darkness: true, dispels: 2, spellLevel: 2}}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}},
    state: {configuration: {castingLevel: 2}}});
  await darkness(14);
  assert.deepEqual(dismissed, [], "past its 40 feet of dim light");
  await darkness(8);
  assert.deepEqual(dismissed, ["sphere"], "30 feet off, in its dim light, though far from its 5-foot ring");
});

test("a lasting area's budget counts only completed runs, and two runs resolved together both", async t => {
  let fail = () => false;
  const fixture = lastingAreaFixture(t, {failOn: operation => fail(operation)});
  const {sourceToken, targetToken, targetActor, far, farToken, areas, game} = fixture;
  const guardian = summonedToken(fixture, "guardian", {i: 3, j: 0});
  const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id},
    actionDefinition: carrying(4, {on: ["area.entered"], size: 10, persistence: {budget: {damage: 100}}})}}, [guardian]);
  const flag = region.flags.wildpath.area;
  // Its damage planned, then its commit fails: no Hit Points changed, so nothing is spent.
  fail = operation => (operation.type === "updateActor") && (operation.actorRef === far.uuid);
  game.combat.turn = 1;
  const [failed] = await areas.apply(region, flag, farToken, "area.entered");
  assert.notEqual(failed.status, "completed");
  assert.deepEqual([far.system.resources.health.value, flag.dealt ?? 0], [30, 0], "a failed run spends nothing");
  fail = () => false;
  // A Region's update lands only after its round trip, as Foundry's does: two runs ending together must both count.
  const update = region.update;
  region.update = async changes => { await new Promise(resolve => setTimeout(resolve, 5)); return update.call(region, changes); };
  game.combat.turn = 2;
  await Promise.all([areas.apply(region, flag, targetToken, "area.entered"), areas.apply(region, flag, farToken, "area.entered")]);
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value, flag.dealt], [26, 26, 8],
    "neither run's damage is lost");
});

test("a carried area's trigger gives no cover (Q37): not from its caster behind a wall, nor from the creature carrying it", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, sourceToken, far, farToken, areas} = fixture;
  const guardian = summonedToken(fixture, "guardian", {i: 4, j: 0});
  const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: carrying(4, {on: ["turn.started"]})}},
    [guardian]);
  // A wall across x = 150 (a 50 px grid): between the caster at (0,0) and the far creature at (5,0), not the guardian at (4,0).
  walled(t, scene, (a, b) => (Math.min(a.x, b.x) < 150) && (Math.max(a.x, b.x) > 150));
  assert.equal(actionCover({definition: BURNING, sourceToken, targetToken: farToken}), "total", "from the caster: Total Cover");
  const [state] = await areas.apply(region, region.flags.wildpath.area, farToken, "turn.started");
  assert.equal(far.system.resources.health.value, 26, "beside the guardian, it is still affected");
  // The guardian the lines start from gives no cover itself (live 2026-11-14: Half Cover on every save).
  assert.equal(state.input.context.cover, undefined, "nothing between the guardian and it: no cover");
});

test("a carried area's trigger for those its caster sees (targeting.eligible seenBySource, 2024 Conjure Animals, Q30): not one behind a wall or its caster Blinded", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, sourceToken, sourceActor, far, farToken, areas} = fixture;
  const pack = summonedToken(fixture, "pack", {i: 4, j: 0});
  const carry = async targeting => (await areas.carry({state: {source: {tokenId: sourceToken.id},
    actionDefinition: carrying(4, {on: ["turn.ended", "area.entered"], persistence: {oncePerTurn: true}, targeting})}}, [pack]))[0];
  const seen = await carry({type: "single", eligible: {equals: {path: "seenBySource", value: true}}});
  // Its caster Blinded: the creature beside the pack is left alone, on entering and ending its turn alike.
  sourceActor.statuses = new Set(["blinded"]);
  for ( const event of ["area.entered", "turn.ended"] ) {
    assert.deepEqual(await areas.apply(seen, seen.flags.wildpath.area, farToken, event), [], event);
  }
  assert.equal(far.system.resources.health.value, 30);
  sourceActor.statuses = new Set();
  // A wall across x = 150 (a 50 px grid): between the caster at (0,0) and the creature at (5,0), not the pack at (4,0).
  const unwalled = await carry(null);
  walled(t, scene, (a, b) => (Math.min(a.x, b.x) < 150) && (Math.max(a.x, b.x) > 150));
  assert.deepEqual(await areas.apply(seen, seen.flags.wildpath.area, farToken, "turn.ended"), [], "unseen behind the wall");
  assert.equal(far.system.resources.health.value, 30);
  // Without the flag the same creature is reached (Flaming Sphere: any creature).
  await areas.apply(unwalled, unwalled.flags.wildpath.area, farToken, "turn.ended");
  assert.equal(far.system.resources.health.value, 26);
  // Seen again, it saves, in the same turn: being left out spent none of its once per turn.
  globalThis.CONFIG.Canvas.polygonBackends.sight.testCollision = () => false;
  await areas.apply(seen, seen.flags.wildpath.area, farToken, "turn.ended");
  assert.equal(far.system.resources.health.value, 22);
});

/** Walls everywhere `blocks(a, b)` says on the fixture's Scene, for the length of the test. */
function walled(t, scene, blocks=() => true) {
  const saved = {canvas: globalThis.canvas, CONFIG: globalThis.CONFIG};
  t.after(() => Object.assign(globalThis, saved));
  globalThis.canvas = {scene};
  globalThis.CONFIG = {...(saved.CONFIG ?? {}), Canvas: {polygonBackends: {sight: {testCollision: blocks}}}};
}

test("no cover against a lasting area's or an aura's own trigger (Q37); a creature's own Total Cover still keeps it out (Q103)", async t => {
  const fixture = syntheticRuntimeFixture(t, fortitudeBlast("agility"));
  const {targetActor, sourceToken, targetToken, action, intent, game} = fixture;
  const resolve = (statuses, options) => {
    targetActor.statuses = new Set(statuses);
    return foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game, ...options});
  };
  const covered = resolved => [(resolved.options.context.cover ?? []).map(entry => entry.degree),
    resolved.options.save?.modifiersByTarget?.["target-token"] ?? 0];
  assert.deepEqual(covered(await resolve(["coverHalf"], {action})), [["half"], 2], "an automatic Action keeps cover");
  assert.deepEqual(covered(await resolve(["coverHalf"], {action, noCover: true})), [[], 0], "a lasting area's trigger: none");
  assert.deepEqual(covered(await resolve(["coverHalf"], {noCover: true})), [["half"], 2], "only the authority's own Actions");
  const swallowed = await resolve(["coverTotal"], {action, noCover: true});
  assert.deepEqual([swallowed.ok, swallowed.noTargets], [false, true], "a swallowed creature is left out, so none is left");
  targetActor.statuses = new Set();
  walled(t, fixture.scene);
  const definition = fortitudeBlast("agility");
  assert.deepEqual([actionCover({definition, sourceToken, targetToken}), actionCover({definition, sourceToken, targetToken, noCover: true})],
    ["total", "none"], "walls give it nothing");
});

test("an authority Action whose every creature is left out ends with noTargets instead of waiting for targets", async t => {
  const fixture = syntheticRuntimeFixture(t, fortitudeBlast("agility"));
  const {action, intent, game} = fixture;
  walled(t, fixture.scene);
  const resolve = options => foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game, action, ...options});
  const behind = await resolve({});
  assert.deepEqual([behind.ok, behind.noTargets, behind.reason], [false, true, "WILDPATH.NOTICE.AuthorityNoTargets"],
    "Total Cover from its source left none");
  const chosen = await resolve({noCover: true});
  assert.deepEqual([chosen.ok, chosen.options.targets.length], [true, 1], "a GM's chosen creature (noCover) is reached");
  const definition = action.system.definition;
  const sparing = {...action, system: {...action.system, definition: {...definition, targeting: {...definition.targeting, required: false}}}};
  const optional = await resolve({action: sparing});
  assert.deepEqual([optional.ok, optional.options.targets.length], [true, 0], "one that may complete on no one still does");
});

test("a placed area's trigger reaches a creature its caster sees only through a wall, with no cover (Q37)", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t);
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24);
  walled(t, scene);
  const [state] = await areas.apply(scene.regions[0], scene.regions[0].flags.wildpath.area, targetToken, "turn.started");
  assert.equal(targetActor.system.resources.health.value, 20, "still burned, though its caster has Total Cover from it");
  assert.equal(state.input.context.cover, undefined);
});

test("an aura on a turn gives no cover (Q37); a death burst keeps cover from its creature (Q103)", async t => {
  const {scene, sourceActor, sourceToken, targetActor, targetToken, automation} = lastingAreaFixture(t);
  let walls = true;
  walled(t, scene, () => walls);
  sourceActor.items = [triggerFeature("fear-aura", {event: "turn.started", around: {radius: 5, affects: "others", on: "others"}})];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "another's aura reaches it through the wall");
  sourceActor.items = [triggerFeature("fire-aura", {event: "turn.ended", around: {radius: 5, affects: "others"}})];
  await automation.dispatch("turn.ended", {actor: sourceActor, token: sourceToken});
  assert.equal(targetActor.system.resources.health.value, 22, "its own aura as its turn ends, too");
  sourceActor.items = [triggerFeature("death-burst", {event: "creature.died", around: {radius: 5, affects: "others"}})];
  await automation.dispatch("creature.died", {actor: sourceActor, token: sourceToken});
  assert.equal(targetActor.system.resources.health.value, 22, "a death burst is an instant area: Total Cover leaves it out");
  walls = false;
  await automation.dispatch("creature.died", {actor: sourceActor, token: sourceToken});
  assert.equal(targetActor.system.resources.health.value, 18, "without the wall it burns");
});

test("a Trigger's around.anchor centres its burst on its event's first target, that creature in it, cover judged from there", async t => {
  // The caster at (0,0), the target at (1,0), the bystander at (5,0): Ice Knife's shard bursting where it was flung.
  const {scene, sourceActor, sourceToken, targetActor, targetToken, far, farToken, automation} = lastingAreaFixture(t);
  sourceActor.system.resources.health = structuredClone(targetActor.system.resources.health);
  const health = () => [sourceActor, targetActor, far].map(actor => actor.system.resources.health.value);
  const [caster, target, bystander] = health();
  sourceActor.items = [triggerFeature("shard", {event: "action.completed", around: {radius: 5, anchor: "trigger-target"}})];
  let key = 0;
  const completed = async tokenId => (await automation.dispatch("action.completed", {actor: sourceActor, token: sourceToken,
    targets: [{tokenId}], key: `ice-knife-${++key}`})).flatMap(state => state.targets.map(entry => entry.tokenId)).sort();
  assert.deepEqual(await completed(farToken.id), [farToken.id], "on the bystander alone, 20 feet from anyone");
  assert.deepEqual(health(), [caster, target, bystander - 4]);
  assert.deepEqual(await completed(targetToken.id), [sourceToken.id, targetToken.id], "on the target and its caster beside it");
  assert.deepEqual(health(), [caster - 4, target - 4, bystander - 4]);
  assert.deepEqual(await completed("gone-token"), [], "no anchor on the scene: nothing");
  // Without the creature it is centred on (`includeAnchor: false`), or without its own creature (`notSelf`).
  const before = health();
  const shard = (around, targeting) => {
    const feature = triggerFeature("shard", {event: "action.completed", around: {radius: 5, anchor: "trigger-target", ...around}});
    if ( targeting ) feature.system.ruleElements[0].data.action.targeting = targeting;
    sourceActor.items = [feature];
  };
  shard({includeAnchor: false});
  assert.deepEqual([await completed(targetToken.id), await completed(farToken.id)], [[sourceToken.id], []]);
  shard({}, {type: "multiple", count: 99, notSelf: true});
  assert.deepEqual(await completed(targetToken.id), [targetToken.id], "other than its own creature");
  assert.deepEqual(health(), [before[0] - 4, before[1] - 4, before[2]]);
  [sourceActor, targetActor].forEach((actor, index) => { actor.system.resources.health.value = before[index]; });
  shard({});
  // Behind walls everywhere: the target is its centre, so no wall stands between it and the burst; its caster is behind one.
  walled(t, scene);
  assert.deepEqual(await completed(targetToken.id), [targetToken.id], "cover from the burst's centre, not from its caster");
  assert.deepEqual(health(), [caster - 4, target - 8, bystander - 4]);
});

test("a reaction with a cost, a tag and a targetChoice alone completes, naming its centre for its creature's action.completed burst", async t => {
  // The first half of a burst answering a hit (rule-elements.md): the second is the around.anchor Trigger above.
  const resumed = [];
  const spray = {id: "spray", type: "action", name: "Spray", system: {active: true,
    definition: {schemaVersion: 1, id: "action:spray", label: "Spray", tags: ["spray-burst"],
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, targetChoice: {from: "trigger-source"}},
    ruleElements: [{schemaVersion: 1, id: "spray", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", targetTokenId: "{self}"}}}]}};
  const fixture = counterattackFixture(t, {holderItems: [spray], afterResumed: event => { resumed.push(event); }});
  const declared = await fixture.player.declareActionIntent(fixture.intent);
  assert.equal(fixture.gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(resumed.length, 1);
  const event = actionCompletedEvent({state: resumed[0].state});
  assert.deepEqual([event.tags.includes("spray-burst"), event.targets.map(target => target.tokenId)], [true, ["source-token"]]);
});

test("a Trigger's around.includeSelf reaches its own creature beside those around it (Inspiring Smite's \"which can include you\")", async t => {
  // The caster at (0,0), the target at (1,0), the bystander at (5,0), out of a 5-foot Emanation.
  const {sourceActor, sourceToken, targetToken, automation} = lastingAreaFixture(t);
  sourceActor.system.resources.health = {value: 30, max: 30};
  let key = 0;
  const reached = async around => {
    sourceActor.items = [triggerFeature("rider", {event: "action.completed", around})];
    return (await automation.dispatch("action.completed", {actor: sourceActor, token: sourceToken, targets: [], key: `rider-${++key}`}))
      .flatMap(state => state.targets.map(entry => entry.tokenId)).sort();
  };
  assert.deepEqual(await reached({radius: 5, affects: "others", includeSelf: true}), [sourceToken.id, targetToken.id].sort());
  assert.deepEqual(await reached({radius: 5, affects: "others"}), [targetToken.id], "without it, only the others");
});

test("an aura's trigger leaves out a creature its Action's targeting.eligible doesn't admit (\"that can hear it\"), its own and another's", async t => {
  const {sourceActor, sourceToken, targetActor, targetToken, automation} = lastingAreaFixture(t);
  const hearing = {...BURNING, targeting: {type: "single", eligible: {missingCondition: "deafened"}}};
  const aura = (id, event, around) => triggerFeature(id, {event, around, action: hearing});
  targetActor.statuses = new Set(["deafened"]);
  sourceActor.items = [aura("whisper", "turn.ended", {radius: 5, affects: "others"})];
  await automation.dispatch("turn.ended", {actor: sourceActor, token: sourceToken});
  sourceActor.items = [aura("whisper-others", "turn.started", {radius: 5, affects: "others", on: "others"})];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 30, "a Deafened creature: neither its own aura's nor another's");
  targetActor.statuses = new Set();
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "one that hears it burns");
});

/** A feature carrying one Trigger RuleElement whose inline Action is BURNING. */
const triggerFeature = (id, data, {active=true}={}) => ({id, type: "feature", name: id,
  system: {active, ruleElements: [{id: "trigger", type: "Trigger", data: {action: BURNING, ...data}}]}});

test("an Item's automatic trigger runs its Action on its owner through the authority when its event happens", async t => {
  const {targetActor, targetToken, automation} = lastingAreaFixture(t);
  targetActor.items = [
    triggerFeature("cursed-blood", {event: "turn.started"}),
    triggerFeature("inactive", {event: "turn.started"}, {active: false}),
    triggerFeature("a-reaction", {event: "turn.started", kind: "reaction"}),
    triggerFeature("never", {event: "turn.started", predicate: {equals: {path: "event.data.never", value: true}}})
  ];
  await automation.dispatch("turn.ended", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 30, "another event reaches nothing");
  const states = await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.deepEqual(states.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED],
    "only the active automatic trigger whose predicate holds runs");
  assert.equal(targetActor.system.resources.health.value, 26);
});

test("another creature's aura its creature may use on one starting its turn there follows its Item's Never or Always", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  // "the spirit can target it" (Stony Lethargy): a `use` choice, as a creature's own "you can".
  const use = {id: "use", type: "option", label: "Use", required: true, defaultValue: "use",
    options: [{id: "use", label: "Use it", value: "use"}, {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const aura = policy => ({...triggerFeature("lethargy", {event: "turn.started", around: {radius: 5, affects: "others", on: "others"},
    action: {...BURNING, configuration: [use]}}), flags: {wildpath: {reactionPolicy: policy}}});
  sourceActor.items = [aura("never")];
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), []);
  assert.equal(targetActor.system.resources.health.value, 30, "Never lets it be");
  sourceActor.items = [aura("always")];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "Always uses it");
});

test("a summon's aura with around.notSummoner spares its summoner, not the summoner's allies (Festering Aura, Q76)", async t => {
  const {sourceActor, sourceToken, targetActor, targetToken, automation} = lastingAreaFixture(t);
  sourceActor.items = [triggerFeature("festering", {event: "turn.started", around: {radius: 5, affects: "others", on: "others",
    notSummoner: true}})];
  sourceToken.flags = {wildpath: {summon: {casterUuid: targetActor.uuid}}};
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), []);
  assert.equal(targetActor.system.resources.health.value, 30, "its summoner starting its turn beside it");
  // Another's summon (the creature is that summoner's ally), and one placed by hand, naming nobody: it is reached.
  for ( const flags of [{wildpath: {summon: {casterUuid: "Actor.someone-else"}}}, {}] ) {
    sourceToken.flags = flags;
    targetActor.system.resources.health.value = 30;
    await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
    assert.equal(targetActor.system.resources.health.value, 26, JSON.stringify(flags));
  }
});

test("an aura skips a creature immune to its Action: an Unaffected effect, or the immuneTo mark of effects converted before it", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  sourceActor.items = [triggerFeature("fear-aura", {event: "turn.started", around: {radius: 5, affects: "others", on: "others"}})];
  const unaffected = {name: "Fear Aura: immune", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1,
    id: "immune", type: "Unaffected", data: {actions: {tagsAny: [`id:${BURNING.id}`], notTagsAny: ["attack"]}}}]}};
  const marked = {name: "Fear Aura: immune", disabled: false, flags: {wildpath: {conditionEffect: {metadata: {immuneTo: BURNING.id}}}}};
  for ( const effect of [unaffected, marked] ) {
    targetActor.effects = [effect];
    assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), [], effect.system ? "Unaffected" : "immuneTo");
    assert.equal(targetActor.system.resources.health.value, 30, "no card, no damage");
  }
  targetActor.effects = [];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "without it the aura reaches it");
});

test("another's aura with a predicate holds on its bearer's statuses: none while it is disguised (a Sea Hag's true form)", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  sourceActor.items = [triggerFeature("vile-appearance", {event: "turn.started", predicate: {missingCondition: "disguise-self"},
    around: {radius: 5, affects: "others", on: "others"}})];
  sourceActor.statuses = new Set(["disguise-self"]);
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), []);
  assert.equal(targetActor.system.resources.health.value, 30, "its disguise hides its true form");
  targetActor.statuses = new Set(["disguise-self"]);
  sourceActor.statuses = new Set();
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "undisguised it reaches the creature, whatever that one's own statuses");
});

test("an effect's automatic trigger sees its giver through related, and the legacy giver path: how far its nearest Token stands and its statuses (Pipes of the Sewers' Swayed, Q18.6)", async t => {
  const {sourceActor, sourceToken, targetActor, targetToken, scene, automation} = lastingAreaFixture(t);
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = ref => ((ref === sourceActor.uuid) ? sourceActor : null);
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
  sourceActor.documentName = "Actor";
  sourceActor.statuses = new Set(["pipes-playing"]);
  // A world Actor's linked Token (creatureTokens), so its Token can leave the Scene while it is still found.
  Object.assign(sourceActor, {isToken: false, getDependentTokens: () => scene.tokens.filter(each => each === sourceToken)});
  const burns = async (predicate, {item=false}={}) => {
    targetActor.system.resources.health.value = 30;
    const trigger = {id: "trigger", type: "Trigger", data: {event: "turn.started", predicate, action: BURNING}};
    const owner = item ? triggerFeature("feature", {event: "turn.started", predicate})
      : {id: "swayed", type: "effect", name: "Swayed", disabled: false, flags: {wildpath: {conditionEffect: {sourceRef: sourceActor.uuid}}},
        system: {ruleElements: [trigger]}};
    targetActor.effects = item ? [] : [owner];
    targetActor.items = item ? [owner] : [];
    await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
    return targetActor.system.resources.health.value < 30;
  };
  const giver = predicate => ({related: {creature: "giver", predicate}});
  for ( const [within, legacy] of [[giver({atMost: {path: "distance", value: 5}}), {atMost: {path: "giver.distance", value: 5}}],
    [giver({atMost: {path: "distance", value: 0}}), {atMost: {path: "giver.distance", value: 0}}]] ) {
    const expected = within.related.predicate.atMost.value === 5;
    assert.equal(await burns(within), expected, `related: its giver stands 5 feet away (within ${within.related.predicate.atMost.value})`);
    assert.equal(await burns(legacy), expected, "the legacy giver.distance the same");
  }
  const playing = giver({hasCondition: "pipes-playing"});
  const legacyPlaying = {equals: {path: "giver.statuses.pipes-playing", value: true}};
  assert.equal(await burns(playing), true, "its giver is playing");
  assert.equal(await burns(legacyPlaying), true);
  sourceActor.statuses = new Set();
  assert.equal(await burns(playing), false, "and once it stops");
  assert.equal(await burns(legacyPlaying), false);
  assert.equal(await burns(playing, {item: true}), false, "an Item's Trigger has no giver");
  assert.equal(await burns(legacyPlaying, {item: true}), false);
  // Its giver gone from the Scene: no distance, so "more than 30 feet away" holds.
  scene.tokens.splice(scene.tokens.indexOf(sourceToken), 1);
  assert.equal(await burns({not: giver({atMost: {path: "distance", value: 30}})}), true);
  assert.equal(await burns({not: {atMost: {path: "giver.distance", value: 30}}}), true);
});

test("an effect's Trigger with actsFor giver runs its Action as the effect's giver: a held creature's death heals the creature holding it", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = ref => ((ref === sourceActor.uuid) ? sourceActor : null);
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
  sourceActor.documentName = "Actor";
  const ABSORB = {schemaVersion: 1, id: "action:absorb", label: "Absorb", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, healing: [{id: "fixed", expression: {type: "constant", value: 10}}]};
  const dies = async ({actsFor="giver", sourceRef=sourceActor.uuid}={}) => {
    sourceActor.system.resources.health = {value: 5, max: 30};
    targetActor.system.resources.health = {value: 5, max: 30};
    targetActor.effects = [{id: "held", type: "effect", name: "Held", disabled: false,
      flags: {wildpath: {conditionEffect: {sourceRef}}}, system: {ruleElements: [{id: "absorb", type: "Trigger",
        data: {event: "creature.died", ...(actsFor ? {actsFor} : {}), action: ABSORB}}]}}];
    const states = await automation.dispatch("creature.died", {actor: targetActor, token: targetToken});
    return [states.length, sourceActor.system.resources.health.value, targetActor.system.resources.health.value];
  };
  assert.deepEqual(await dies(), [1, 15, 5], "its giver regains 10; the creature carrying it none");
  assert.deepEqual(await dies({actsFor: null}), [1, 5, 15], "without actsFor it acts as its own creature");
  assert.deepEqual(await dies({sourceRef: "Actor.gone"}), [0, 5, 5], "no giver found: nothing runs");
  sourceActor.statuses = new Set(["dead"]);
  assert.deepEqual(await dies(), [0, 5, 5], "a dead giver acts for nothing");
});

test("an automatic trigger's predicate sees form.distance, how far a possession's Token stands from its body's (wave D B18)", async t => {
  const {targetActor, targetToken, automation} = lastingAreaFixture(t);
  targetActor.items = [triggerFeature("far", {event: "turn.started", predicate: {atLeast: {path: "form.distance", value: 101}}})];
  const burns = async distance => {
    targetActor.system.resources.health.value = 30;
    targetActor.formDistance = distance;
    await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
    return targetActor.system.resources.health.value < 30;
  };
  assert.equal(await burns(120), true, "more than 100 feet from its body");
  assert.equal(await burns(100), false);
  assert.equal(await burns(null), false, "no possession standing in its body's place");
});

test("an automatic trigger's predicate sees its creature: Regeneration needs at least 1 Hit Point", async t => {
  const {targetActor, targetToken, automation} = lastingAreaFixture(t);
  targetActor.items = [triggerFeature("regeneration", {event: "turn.started",
    predicate: {not: {equals: {path: "actor.system.resources.health.value", value: 0}}}})];
  targetActor.system.resources.health.value = 0;
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), [], "at 0 Hit Points");
  targetActor.system.resources.health.value = 10;
  assert.equal((await automation.dispatch("turn.started", {actor: targetActor, token: targetToken})).length, 1);
});

test("a turn Trigger acts on the creatures a condition binds to its own (around.condition): held by it, holding it, or both", async t => {
  const {sourceActor, sourceToken, targetActor, far, automation} = lastingAreaFixture(t);
  // A Grappled effect names whoever gave it; one a GM toggles by hand names nobody.
  const grappled = by => ({name: "Grappled", disabled: false, statuses: ["grappled"], flags: {wildpath: {conditionEffect: {sourceRef: by}}}});
  const hide = from => {
    sourceActor.items = [triggerFeature("barbed-hide", {event: "turn.started", around: {condition: "grappled", from}})];
    for ( const actor of [targetActor, far] ) actor.system.resources.health.value = 30;
  };
  hide("it");
  targetActor.effects = [grappled(sourceActor.uuid)];
  far.effects = [grappled("Actor.someone-else"), {...grappled(null), flags: {}}];
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 30],
    "the creature it grapples; not one grappled by another or by nobody named");
  // "Any creature grappling it": its own Grappled names the other.
  hide("them");
  sourceActor.effects = [grappled(far.uuid)];
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [30, 26]);
  hide("either");
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 26], "both, one roll");
  sourceActor.effects = [grappled(targetActor.uuid)];
  far.effects = [];
  hide("either");
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 30],
    "a creature both grappling it and grappled by it is reached once");
  far.effects = [grappled(sourceActor.uuid)];
  for ( const from of [undefined, "its"] ) {
    hide(from);
    assert.deepEqual(await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken}), [], `from ${from}`);
    assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [30, 30],
      "no relation named, nobody reached: never both ways");
  }
  // A creature that died held (or swallowed, which is held the same way) is an object: no longer reached.
  hide("it");
  far.statuses = new Set(["dead"]);
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 30], "not the dead one");
});

test("the packed Fire Auras burn the enemies around their creature as its own turn ends; the Fire Elemental's sets them burning", async t => {
  const packed = name => {
    const dir = "packs/_source/srd-creatures/";
    return JSON.parse(readFileSync(dir + readdirSync(dir).find(file => file.startsWith(`${name}-mm`)), "utf8"))
      .items.find(item => /^(?:Fire|Heat) Aura$/u.test(item.name));
  };
  for ( const [name, conditions] of [["fire-elemental", ["burning"]], ["salamander", []], ["balor", []], ["remorhaz", []]] ) {
    const {sourceActor, sourceToken, targetActor, targetToken, automation} = lastingAreaFixture(t, {
      rollProviders: [createTestRollProvider({result: {natural: 5, total: 5}})]});
    [sourceToken.disposition, targetToken.disposition] = [-1, 1];
    sourceActor.items = [{id: "aura", ...packed(name)}];
    targetActor.effects = [];
    targetActor.createEmbeddedDocuments = async (type, data) => (targetActor.effects.push(...data), data);
    targetActor.system.resources.health = {value: 90, max: 90};
    assert.equal((await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken})).length, 0, `${name}: not as it starts`);
    assert.equal(targetActor.system.resources.health.value, 90);
    await automation.dispatch("turn.ended", {actor: sourceActor, token: sourceToken});
    assert.ok(targetActor.system.resources.health.value < 90, `${name}: its damage`);
    assert.deepEqual(targetActor.effects.flatMap(effect => effect.statuses ?? []), conditions, name);
  }
});

test("the packed Stirge: its hit attaches it, it drains on its own turns and can't attack again until it lets go or is pulled off", async t => {
  const dir = "packs/_source/srd-creatures/";
  const stirge = JSON.parse(readFileSync(dir + readdirSync(dir).find(file => file.startsWith("stirge-mm")), "utf8"));
  const packed = name => stirge.items.find(item => item.name === name);
  const rolls = createTestRollProvider({result: {natural: 15}}), damage = createTestRollProvider({result: {total: 5}});
  const {game, scene, player, automation, sourceActor, sourceToken, targetActor, targetToken, far, farToken, action, intent} = lastingAreaFixture(t, {
    rollProviders: [{...rolls, execute: request => (request.id.endsWith("attack-roll") ? rolls : damage).execute(request)}]});
  // An effect names its giver by its Token, which the world's Scenes resolve.
  const previous = globalThis.game;
  globalThis.game = game;
  t.after(() => { if ( previous === undefined ) delete globalThis.game; else globalThis.game = previous; });
  const [bite, detach] = [packed("Proboscis (attack)"), packed("Proboscis (Detach)")];
  action.system.definition = bite.system.definition;
  sourceActor.items = [action, {id: "drain", type: "feature", name: "Drain", system: {active: true, ruleElements: bite.system.ruleElements}}];
  sourceActor.items.get = id => sourceActor.items.find(item => item.id === id);
  let made = 0;
  for ( const actor of [targetActor, far] ) {
    actor.system.resources.health = {value: 90, max: 90};
    actor.effects = [];
    actor.createEmbeddedDocuments = async (type, data) => {
      const effects = data.map(source => ({...structuredClone(source), id: `effect-${++made}`, statuses: new Set(source.statuses)}));
      actor.effects.push(...effects);
      return effects;
    };
    actor.deleteEmbeddedDocuments = async (type, ids) => { actor.effects = actor.effects.filter(effect => !ids.includes(effect.id)); };
  }
  const attack = async () => {
    sourceActor.system.resources.action.value = 1;
    const {area, ...plain} = intent;
    return player.declareActionIntent({...plain, targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]});
  };
  const drained = async (actor=sourceActor, token=sourceToken) => {
    const before = [targetActor, far].map(actor => actor.system.resources.health.value);
    await automation.dispatch("turn.started", {actor, token});
    return [targetActor, far].map((actor, index) => before[index] - actor.system.resources.health.value > 0);
  };
  assert.deepEqual(await drained(), [false, false], "attached to nobody");
  const hit = await attack();
  assert.equal(hit.ok, true, JSON.stringify(hit));
  assert.deepEqual([conditionsFrom(targetActor, sourceActor, game), conditionsFrom(far, sourceActor, game)], [{attached: true}, {}]);
  assert.deepEqual(await drained(), [true, false], "only the one it is attached to");
  // A second Stirge's hit on the same creature is a hold of its own, beside the first's.
  const second = withFoundryActorSystem(fakeActor("second-model", {system: actorSystem(), statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}));
  const secondToken = fakeTokenDocument({id: "second-token", actor: second, scene, offset: {i: 2, j: 0}});
  Object.assign(second, {uuid: `${secondToken.uuid}.Actor.${second.id}`, isToken: true, token: secondToken, tokens: [secondToken], effects: []});
  scene.tokens.push(secondToken);
  const secondBite = {...action, uuid: `${second.uuid}.Item.${action.id}`, actor: second};
  second.items = [secondBite, sourceActor.items[1]];
  second.items.get = id => second.items.find(item => item.id === id);
  const resolveRest = globalThis.fromUuid;
  globalThis.fromUuid = async ref => ({[second.uuid]: second, [secondBite.uuid]: secondBite}[ref] ?? resolveRest(ref));
  const target = {actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id};
  const both = await player.declareActionIntent({...buildFoundryActionUseIntent({actor: second, action: secondBite,
    game: {user: {targets: new Set([{document: targetToken}])}}}).intent, targetRefs: [target]});
  assert.equal(both.ok, true, JSON.stringify(both));
  assert.deepEqual([targetActor.effects.length, await drained(), await drained(second, secondToken)], [2, [true, false], [true, false]], "both drain");
  // `resolve`: what the authority says of the source's Item doing `definition` at `actor`'s Token.
  const resolve = (definition, actor, token) => (action.system.definition = definition, sourceActor.system.resources.action.value = 1,
    foundryActionIntentToStagedOptions({intent: {...intent, area: undefined,
      targetRefs: [{actorRef: actor.uuid, tokenId: token.id, sceneId: scene.id}]}, senderUserId: "player-a", game}));
  assert.equal((await resolve(bite.system.definition, targetActor, targetToken)).ok, false, "no Proboscis attack while attached");
  // It lets go for 5 feet of its movement; the creature it is on, or another beside it, pulls it off with no check.
  assert.equal((await resolve(detach.system.definition, far, farToken)).ok, false, "Detach only from one it is attached to");
  const {commonAction} = await import("../module/helpers/common-actions.mjs");
  const pulled = [commonAction(targetActor, "escape"), commonAction(far, "free", {target: targetActor})].map(item => item.system.definition);
  assert.deepEqual(pulled.map(definition => [definition.check, definition.costs.allOf[0].capability]), [[undefined, "action"], [undefined, "action"]]);
  const freed = await resolve(detach.system.definition, targetActor, targetToken);
  assert.equal(freed.ok, true, freed.reason);
  const {endEffectsOnTargets} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  await endEffectsOnTargets({state: {actionDefinition: detach.system.definition, source: {tokenRef: sourceToken.uuid},
    targets: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]}}, {fromUuid: async () => sourceToken, game});
  assert.deepEqual([conditionsFrom(targetActor, sourceActor, game), await drained()], [{}, [false, false]]);
  assert.deepEqual(await drained(second, secondToken), [true, false], "the other holds on");
  assert.equal((await resolve(bite.system.definition, targetActor, targetToken)).ok, true, "and it may attack again");
});

/** An Item whose time.elapsed Trigger runs `action` every 10 minutes, keeping what its update writes (its carry). */
const intervalFeature = (data={}) => {
  const feature = {...triggerFeature("ring", {event: "time.elapsed", every: {value: 10, units: "minutes"}, ...data}), flags: {}};
  feature.update = async changes => {
    // Written only after a round trip, as the server's update is.
    await Promise.resolve();
    for ( const [path, value] of Object.entries(changes) ) {
      const keys = path.split(".");
      const last = keys.pop();
      keys.reduce((node, key) => (node[key] ??= {}), feature)[last] = value;
    }
  };
  return feature;
};

test("a time.elapsed Trigger runs once per interval the world time covered, counting on from what was left over", async t => {
  const {targetActor, automation} = lastingAreaFixture(t);
  const ring = intervalFeature();
  targetActor.items = [ring];
  const elapse = seconds => automation.dispatch("time.elapsed", {actor: targetActor, data: {seconds}});
  assert.deepEqual(await elapse(300), [], "half an interval runs nothing");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 300, "and is kept on its Item");
  assert.equal((await elapse(300)).length, 1, "the other half completes one");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 0);
  assert.equal((await elapse(3600)).length, 6, "an hour is six");
  assert.equal(targetActor.system.resources.health.value, 2);
  assert.deepEqual(await elapse(-3600), [], "time turned back counts nothing");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 0);

  targetActor.system.resources.health = {value: 1000, max: 1000};
  assert.equal((await elapse((10 * 86400) + 123)).length, 24, "ten days run a day of hourly intervals at most");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 123, "the rest of the jump is dropped");
});

test("a time.elapsed Trigger stops as soon as its predicate no longer holds: healing stops once its creature is full", async t => {
  const {targetActor, automation} = lastingAreaFixture(t);
  const elapse = () => automation.dispatch("time.elapsed", {actor: targetActor, data: {seconds: 3600}});
  targetActor.items = [intervalFeature({predicate: {atLeast: {path: "actor.system.resources.health.value", value: 20}}})];
  assert.equal((await elapse()).length, 3, "30, 26 and 22 Hit Points; not 18");
  const MEND = {schemaVersion: 1, id: "action:mend", label: "Mend", costs: {allOf: []},
    healing: [{id: "fixed", expression: {type: "constant", value: 4}}]};
  targetActor.items = [intervalFeature({action: MEND, predicate: {equals: {path: "damaged", value: true}}})];
  targetActor.system.resources.health = {value: 25, max: 30};
  assert.equal((await elapse()).length, 2, "25 to 29 to 30, then full");
  assert.equal(targetActor.system.resources.health.value, 30);
  const unattuned = {...intervalFeature({predicate: {not: {equals: {path: "owner.system.attunement", value: "required"}}}})};
  unattuned.system.attunement = "required";
  targetActor.system.resources.health.value = 20;
  targetActor.items = [unattuned];
  assert.deepEqual(await elapse(), [], "an Item not yet attuned");
  assert.equal(unattuned.flags.wildpath, undefined, "counts no time");
});

test("world time moving on runs each creature's intervals on the active GM only, one time change after another", async t => {
  const {targetActor, game, automation} = lastingAreaFixture(t);
  game.actors[Symbol.iterator] = function* () { yield* this.values(); };
  const ring = intervalFeature();
  targetActor.items = [ring];
  const gm = game.users.activeGM;
  game.users.activeGM = game.users.get("player-a");
  await automation.onWorldTime(600);
  game.users.activeGM = gm;
  await automation.onWorldTime(0);
  assert.equal(targetActor.system.resources.health.value, 30, "another client, or no time, runs nothing");
  assert.equal(ring.flags.wildpath, undefined);
  void automation.onWorldTime(300);
  await automation.onWorldTime(300);
  assert.equal(targetActor.system.resources.health.value, 26, "two quick changes count on from each other: one interval");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 0);

  game.scenes[Symbol.iterator] = () => { throw new Error("broken scene"); };
  await assert.rejects(automation.onWorldTime(600), /broken scene/);
  await assert.doesNotReject(automation.onWorldTime(-600), "time turned back does not report the earlier failure again");
});

test("world time passes for each Token's creature, with its Token, and not for a template whose Tokens are unlinked", async t => {
  const {sourceActor, targetActor, targetBase, game, automation} = lastingAreaFixture(t);
  game.actors[Symbol.iterator] = function* () { yield* this.values(); };
  targetBase.prototypeToken = {actorLink: false};
  targetBase.items = [intervalFeature()];
  // A burning aura on the source's own Token: it reaches the target beside it only through that Token.
  sourceActor.items = [intervalFeature({around: {radius: 5}})];
  await automation.onWorldTime(600);
  assert.equal(targetActor.system.resources.health.value, 26, "the aura around the source's Token burned the target");
  assert.equal(targetBase.system.resources.health.value, 99, "the template counted nothing");
  assert.equal(targetBase.items[0].flags.wildpath, undefined);
});

test("a time.elapsed Trigger after another interval's Actions counts only while its predicate still holds", async t => {
  const {targetActor, automation} = lastingAreaFixture(t);
  const MEND = {schemaVersion: 1, id: "action:mend", label: "Mend", costs: {allOf: []},
    healing: [{id: "fixed", expression: {type: "constant", value: 4}}]};
  const whileDamaged = every => ({...intervalFeature({action: MEND, every, predicate: {equals: {path: "damaged", value: true}}}),
    id: `mend-${every.units}`});
  const hourly = whileDamaged({value: 1, units: "hours"});
  targetActor.items = [whileDamaged({value: 10, units: "minutes"}), hourly];
  targetActor.system.resources.health = {value: 26, max: 30};
  const states = await automation.dispatch("time.elapsed", {actor: targetActor, data: {seconds: 3600}});
  assert.equal(states.length, 1, "the first heals it full; the hourly one finds it full and does not run");
  assert.equal(hourly.flags.wildpath, undefined, "nor counts the time");
});

test("an automatic trigger's predicate sees where its creature stands: running water as its turn ends, a curse outside water", async t => {
  const {scene, targetActor, targetToken, automation} = lastingAreaFixture(t);
  const river = {id: "river", flags: {wildpath: {environment: {water: true, runningWater: true}}}, testPoint: () => true};
  const RUNNING_WATER = {equals: {path: "environment.runningWater", value: true}};
  targetActor.items = [triggerFeature("vampire-weakness", {event: "turn.ended", predicate: RUNNING_WATER})];
  assert.deepEqual(await automation.dispatch("turn.ended", {actor: targetActor, token: targetToken}), [], "on dry land");
  scene.regions = [river];
  assert.equal((await automation.dispatch("turn.ended", {actor: targetActor, token: targetToken})).length, 1, "in the river");
  assert.equal(targetActor.system.resources.health.value, 26);

  // A curse's effect deals its damage every 10 minutes while its creature is cursed and out of water (Mucus Cloud).
  const curse = {...intervalFeature({predicate: {all: [{hasCondition: "cursed"},
    {not: {equals: {path: "environment.water", value: true}}}]}}), type: "effect", disabled: false};
  targetActor.items = [];
  targetActor.effects = [curse];
  targetActor.statuses = new Set(["cursed"]);
  const elapse = () => automation.dispatch("time.elapsed", {actor: targetActor, token: targetToken, data: {seconds: 600}});
  assert.deepEqual(await elapse(), [], "in water");
  scene.regions = [];
  assert.equal((await elapse()).length, 1, "out of water");
  assert.equal(targetActor.system.resources.health.value, 22);
  targetActor.statuses = new Set();
  assert.deepEqual(await elapse(), [], "no longer cursed");
});

test("time.elapsed Triggers without an id, or with a dotted one, each keep their own carry", async t => {
  const {targetActor, automation} = lastingAreaFixture(t);
  const item = intervalFeature();
  const rule = item.system.ruleElements[0];
  item.system.ruleElements = [{type: "Trigger", data: rule.data},
    {type: "Trigger", data: {...rule.data, every: {value: 1, units: "hours"}}}, {...rule, id: "regen.v2"}];
  targetActor.items = [item];
  const elapse = seconds => automation.dispatch("time.elapsed", {actor: targetActor, data: {seconds}});
  assert.deepEqual(await elapse(300), []);
  assert.deepEqual(item.flags.wildpath.elapsed, {"Trigger:0": 300, "Trigger:1": 300, "regen-v2": 300});
  assert.equal((await elapse(300)).length, 2, "the two 10-minute intervals run once each");
  assert.deepEqual(item.flags.wildpath.elapsed, {"Trigger:0": 0, "Trigger:1": 600, "regen-v2": 0});
});

test("every automatic trigger's predicate sees whether its creature is missing Hit Points, an aura's bearer too", () => {
  const actor = {id: "bearer", uuid: "Actor.bearer", system: {resources: {health: {value: 5, max: 10}}},
    items: [triggerFeature("wounded", {event: "turn.started", predicate: {equals: {path: "damaged", value: true}}})]};
  assert.equal(automationTriggers(actor, {type: "turn.started"}, {}).length, 1);
  actor.system.resources.health.value = 10;
  assert.equal(automationTriggers(actor, {type: "turn.started"}, {}).length, 0);
});

test("a rest a Player reports is dispatched only for an Actor that Player owns, with only the rest type taken", async t => {
  const {targetActor, game, automation} = lastingAreaFixture(t);
  targetActor.items = [triggerFeature("long-rest-curse", {event: "rest.completed",
    predicate: {equals: {path: "event.data.restType", value: "longRest"}}})];
  const owner = game.users.get("player-a");
  const stranger = {id: "player-b", isGM: false};
  assert.deepEqual(await automation.handleQuery({type: "turn.started", actorUuid: targetActor.uuid}, {user: owner}), {ok: false},
    "a client cannot raise the GM's own events");
  assert.deepEqual(await automation.handleQuery({type: "rest.completed", actorUuid: targetActor.uuid,
    data: {restType: "longRest"}}, {user: stranger}), {ok: false}, "nor rest someone else's creature");
  assert.deepEqual(await automation.handleQuery({type: "rest.completed", actorUuid: targetActor.uuid,
    data: {restType: "shortRest"}}, {user: owner}), {ok: true});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(targetActor.system.resources.health.value, 30, "a short rest does not match the long-rest trigger");
  await automation.handleQuery({type: "rest.completed", actorUuid: targetActor.uuid, data: {restType: "longRest"}}, {user: owner});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(targetActor.system.resources.health.value, 26);
});

test("a lasting area runs out after its rounds, at the turn it was created on", () => {
  const flag = {persistence: {duration: {unit: "round", value: 2}}, createdAt: {combatId: "c", round: 1, turn: 3}};
  assert.equal(areaExpired(flag, {id: "c", round: 3, turn: 2}), false);
  assert.equal(areaExpired(flag, {id: "c", round: 3, turn: 3}), true);
  assert.equal(areaExpired(flag, {id: "other", round: 9, turn: 0}), false, "rounds pass only in its own combat");
  assert.equal(areaExpired(flag, null), false);
});

test("an expired area is gone before anyone starts a turn in it, its rounds counted in its caster's combat", async t => {
  const {scene, targetActor, targetToken, game, player, areas, intent} = lastingAreaFixture(t, {rounds: 1});
  const fight = {id: "fight", round: 1, turn: 0, started: true, combatants: [{tokenId: "source-token", sceneId: scene.id}]};
  // The GM's tracker (`game.combat`) shows a fight elsewhere, which never reaches round 2.
  game.combats = [game.combat, fight];
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(scene.regions.length, 1);
  assert.equal(scene.regions[0].flags.wildpath.area.createdAt.combatId, "fight");
  fight.round = 2;
  await areas.onTurn("turn.started", {combatant: {token: targetToken, combat: fight}});
  assert.equal(scene.regions.length, 0);
  assert.equal(targetActor.system.resources.health.value, 24, "only the cast itself hit");
});

test("a concentration area marks its caster, and ends when that concentration ends", async t => {
  const {scene, sourceActor, targetActor, game, player, areas, intent} = lastingAreaFixture(t, {concentration: true});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const [marker] = sourceActor.effects;
  assert.deepEqual(marker.flags.wildpath.conditionEffect.concentration, {sourceRef: "token:source-token"},
    "the existing concentration checks see the caster as concentrating");
  assert.equal(region.flags.wildpath.area.concentrationEffect, marker.uuid);
  // A check broken on someone else leaves the area; one broken on the caster ends its marker, and the area with it.
  const {endFailedConcentration} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  sourceActor.deleteEmbeddedDocuments = async () => { await areas.onEffectDeleted(sourceActor.effects.pop()); };
  const broken = actor => endFailedConcentration({state: {results: {concentrationResolution: {checks: {breakEvents: [{actorRef: actor.uuid}]}}}}},
    {game, fromUuid: async uuid => [sourceActor, targetActor].find(entry => entry.uuid === uuid) ?? null});
  await broken(targetActor);
  assert.equal(scene.regions.length, 1);
  await broken(sourceActor);
  assert.equal(scene.regions.length, 0, "a broken concentration ends the area");
  // Removing the marker by hand ends the area too (a fresh cast; the first one spent the caster's action).
  sourceActor.system.resources.action.value = 1;
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(scene.regions.length, 1);
  await areas.onEffectDeleted(sourceActor.effects.at(-1));
  assert.equal(scene.regions.length, 0);
});

test("a lasting area's sourceRules are its caster's on its marker while it lasts, its cast level written in", async t => {
  const rule = {schemaVersion: 1, id: "own-area-hit", type: "ExtraDamage", predicate: {atMost: {path: "attack.distance", value: 15}},
    data: {domains: ["damage"], expression: {type: "dice", number: {type: "add", terms: [-2, {type: "context", path: "castLevel"}]}, faces: 8}}};
  const {scene, sourceActor, sourceToken, player, areas, intent, action} = lastingAreaFixture(t, {persistence: {sourceRules: [rule]}});
  action.system.definition.metadata = {spellLevel: 4};
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const [marker] = sourceActor.effects;
  assert.equal(marker.flags.wildpath.conditionEffect, undefined, "no concentration: the area is not a concentration one");
  assert.deepEqual(marker.system.ruleElements, [{...rule, data: {...rule.data, expression: {type: "dice", number: 2, faces: 8}}}],
    "cast at its own level 4: 2d8");
  assert.equal(marker.name, "Runtime Burst");
  assert.equal(region.flags.wildpath.area.concentrationEffect, marker.uuid);
  await areas.onEffectDeleted(marker);
  assert.equal(scene.regions.length, 0, "the marker and the area end together");
  // One Dispel Magic never lists (no castLevel kept) still has its upcast's dice.
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 1, y: 0}]},
    definition: {id: "action:ward", label: "Ward", metadata: {spellLevel: 4}, area: {shape: "radial", size: {value: 15, unit: "ft"},
      persistence: {dispellable: false, sourceRules: [rule]}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}},
    state: {configuration: {castingLevel: 6}}});
  assert.equal(scene.regions[0].flags.wildpath.area.castLevel, null);
  assert.deepEqual(sourceActor.effects.at(-1).system.ruleElements[0].data.expression, {type: "dice", number: 4, faces: 8},
    "an undispellable area cast at 6th level: 4d8");
});

test("Action targets carry the Token's public name, never a hidden Token's or the base Actor's", async t => {
  const {targetActor, targetToken, game, intent} = syntheticRuntimeFixture(t, undefined, {targetHealth: 30});
  targetActor.name = "Vampire Lord";
  targetToken.name = "Masked Figure";
  const named = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.equal(named.options.targets[0].name, "Masked Figure");
  targetToken.hidden = true;
  const hidden = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.equal(hidden.options.targets[0].name, null);
});

test("target snapshots retain all live-document aliases, serialize once, and detach synthetic source data", async t => {
  const f = syntheticRuntimeFixture(t);
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: {...f.intent,
    targetRefs: [...f.intent.targetRefs, {actorRef: "Actor.target-alias"}]}, game: f.game});
  assert.equal(resolved.ok, true, resolved.reason);
  const systems = resolved.options.durability.targetSystems;
  assert.ok(systems, "Foundry reconstruction must provide explicit plain target systems");
  const snapshot = systems[f.targetActor.uuid];
  for (const key of [f.targetActor.uuid, f.targetActor.id, `actor:${f.targetActor.id}`, "Actor.target-alias"]) {
    assert.equal(resolved.options.targetActors[key], f.targetActor);
    assert.equal(systems[key], snapshot);
  }
  assert.deepEqual(f.targetActor.sourceSnapshotCalls, [true]);
  assert.deepEqual(f.targetBase.sourceSnapshotCalls, []);
  assert.equal(isPlainSerializableData(f.targetActor.system), false);
  assert.equal(isPlainSerializableData(systems), true);
  assert.equal(snapshot.resources.health.value, 20);
  assert.equal(snapshot.resources.health.max, 30);
  assert.equal(f.targetSource.resources.health.max, 10);
  assert.equal(validateResolutionStateSerializable(createActionResolutionState(resolved.options)).ok, true);
  snapshot.resources.health.value = 1;
  assert.equal(f.targetActor.system.resources.health.value, 20);
  assert.equal(f.targetBase.system.resources.health.value, 99);
});

/** A companion whose Bite costs its own Action and its controller's Bonus Action and 10 ft of movement. */
function companionFixture(t) {
  const definition = {schemaVersion: 1, id: "action:companion-bite", label: "Companion Bite",
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    controllerCosts: {allOf: [{capability: ECONOMY_CAPABILITIES.BONUS_ACTION, amount: 1},
      {capability: ECONOMY_CAPABILITIES.MOVEMENT, amount: 10}]},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "bite", expression: {type: "constant", value: 6}, damageType: "piercing", provenance: "weapon-base"}]};
  const fixture = syntheticRuntimeFixture(t, definition, {targetHealth: 30});
  const ranger = withFoundryActorSystem(fakeActor("ranger", {system: actorSystem()}));
  const stranger = withFoundryActorSystem(fakeActor("stranger", {system: actorSystem(), owners: []}));
  fixture.sourceActor.system.companion = {kind: "companion", controllers: [stranger.uuid, ranger.uuid]};
  const resolve = globalThis.fromUuid;
  globalThis.fromUuid = async ref => [ranger, stranger].find(actor => actor.uuid === ref) ?? resolve(ref);
  const persistencePort = createTestDocumentPersistenceAdapter();
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}),
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game: fixture.game, persistencePort})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(),
    activeGMUserId: "gm-a", transport: hub.createEndpoint({userId: "player-a"})});
  gm.register();
  player.register();
  return {...fixture, ranger, stranger, gm, player};
}

test("a companion's Action also costs the controller its sender owns, committed with the rest", async t => {
  const {sourceActor, targetActor, ranger, stranger, gm, player, intent} = companionFixture(t);
  const declared = await player.declareActionIntent(intent);
  const state = gm.getRecord(declared.resolutionId).state;
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  assert.equal(targetActor.system.resources.health.value, 24);
  assert.equal(sourceActor.system.resources.action.value, 0, "the companion pays its own Action");
  assert.deepEqual([ranger.system.resources.bonus.value, ranger.system.resources.movement.value], [0, 20],
    "the controller the Player owns pays the Bonus Action and 10 ft");
  assert.deepEqual([stranger.system.resources.bonus.value, stranger.system.resources.movement.value], [1, 30],
    "a controller the Player does not own is never charged");
});

test("the Rules Inspector reads a completed resolution: its stages, health changes and every payment", async t => {
  const {gm, player, intent} = companionFixture(t);
  const declared = await player.declareActionIntent(intent);
  const inspected = inspectResolution(gm.getRecord(declared.resolutionId));
  assert.deepEqual([inspected.label, inspected.status, inspected.initiatorUserId], ["Companion Bite", "completed", "player-a"]);
  assert.ok(inspected.stages.includes("action.payment"));
  assert.deepEqual(inspected.changes.map(change => [change.type, change.amount, change.from, change.to]), [["damage", 6, 30, 24]]);
  assert.deepEqual(inspected.payments.map(payment => [payment.resource, payment.from, payment.to]), [
    ["economy.action", 1, 0], ["economy.bonus-action", 1, 0], ["economy.movement", 30, 20]]);
  assert.deepEqual(inspected.payments.map(payment => [payment.payerLabel, payment.resourceLabel]), [
    ["WILDPATH.INSPECTOR.Payer.Source", "WILDPATH.RESOURCES.Action"], ["WILDPATH.INSPECTOR.Payer.Other", "WILDPATH.RESOURCES.BonusAction"],
    ["WILDPATH.INSPECTOR.Payer.Other", "WILDPATH.RESOURCES.Movement"]], "each payment in words, from the real record");
  assert.deepEqual(inspected.errors, []);
});

test("a companion's controller cost needs a controller the sender owns, with enough left to pay", async t => {
  const {sourceActor, targetActor, ranger, stranger, game, intent} = companionFixture(t);
  const named = await foundryActionIntentToStagedOptions({intent: {...intent, controllerRef: stranger.uuid},
    senderUserId: "player-a", game});
  assert.deepEqual([named.ok, named.code], [false, MULTIPLAYER_AUTHORITY_CODES.WRONG_USER], "naming someone else's controller");
  sourceActor.system.companion.controllers = [stranger.uuid];
  const none = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.deepEqual([none.ok, none.code], [false, MULTIPLAYER_AUTHORITY_CODES.WRONG_USER]);
  sourceActor.system.companion.controllers = [ranger.uuid];
  ranger.system.resources.movement.value = 5; // 10 ft needed
  const spent = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.equal(spent.ok, true);
  const result = planStagedActionResolution(spent.options);
  assert.equal(result.state.status, RESOLUTION_STATE_STATUS.FAILED);
  assert.equal(result.state.errors.at(-1)?.reason, "PAYMENT_UNAVAILABLE");
  assert.deepEqual([sourceActor.system.resources.action.value, targetActor.system.resources.health.value], [1, 30],
    "nothing is paid or done when the controller cannot pay");
});

test("a free Action its controller takes (byController) needs a controller the sender owns, read on its turn and movement (Q33)", async t => {
  const definition = {schemaVersion: 1, id: "action:pack-move", label: "Move", costs: {allOf: []}, byController: true,
    requires: {all: [{equals: {path: "controller.ownTurn", value: true}},
      {atLeast: {path: "controller.actorSystem.resources.movement.spent", value: 1}}]},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1}};
  const {sourceActor, game, intent} = syntheticRuntimeFixture(t, definition, {targetHealth: 30});
  const [caster, stranger] = ["caster", "stranger"].map(id => withFoundryActorSystem(fakeActor(id, {system: actorSystem(),
    owners: (id === "caster") ? ["player-a"] : []})));
  const resolve = globalThis.fromUuid;
  globalThis.fromUuid = async ref => [caster, stranger].find(actor => actor.uuid === ref) ?? resolve(ref);
  sourceActor.system.companion = {kind: "summon", controllers: [caster.uuid]};
  const turnOf = actor => ({id: "combat-1", started: true, round: 1, turn: 0, combatant: {actor}, combatants: []});
  game.combat = turnOf(caster);
  const sent = async () => (await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game})).ok;
  assert.equal(await sent(), false, "its caster has not moved yet");
  caster.system.resources.movement.spent = 10;
  assert.equal(await sent(), true, "its caster has moved on its own turn");
  game.combat = turnOf(stranger);
  assert.equal(await sent(), false, "not on another creature's turn");
  game.combat = turnOf(caster);
  sourceActor.system.companion.controllers = [stranger.uuid];
  const unowned = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.deepEqual([unowned.ok, unowned.code], [false, MULTIPLAYER_AUTHORITY_CODES.WRONG_USER], "only its controller takes it");
});

/** A vehicle's Claw: no cost of its own (it has no turn); its crew member's Action, while that creature is aboard as crew. */
function crewFixture(t, {roles=["passenger", "crew"]}={}) {
  const definition = {schemaVersion: 1, id: "action:vehicle-claw", label: "Claw", costs: {allOf: []},
    controllerCosts: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    requires: {equals: {path: "aboard.crew", value: true}},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "claw", expression: {type: "constant", value: 7}, damageType: "bludgeoning", provenance: "weapon-base"}]};
  const fixture = syntheticRuntimeFixture(t, definition, {targetHealth: 30});
  const [guest, pilot] = ["guest", "pilot"].map(id => withFoundryActorSystem(fakeActor(id, {system: actorSystem()})));
  fixture.sourceActor.system.aboard = roles.map((role, index) => ({actorUuid: [guest, pilot][index].uuid, role}));
  const resolve = globalThis.fromUuid;
  globalThis.fromUuid = async ref => [guest, pilot].find(actor => actor.uuid === ref) ?? resolve(ref);
  const hub = createTestResolutionTransportHub({users: [{id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}]});
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}), actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent,
      senderUserId: envelope.senderUserId, game: fixture.game, persistencePort: createTestDocumentPersistenceAdapter()})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"})});
  gm.register();
  player.register();
  return {...fixture, guest, pilot, gm, player};
}

test("a vehicle's Action is used by a creature aboard as crew, at that creature's Action; a passenger can't", async t => {
  const {sourceActor, targetActor, guest, pilot, game, intent, gm, player} = crewFixture(t);
  const declared = await player.declareActionIntent(intent);
  const state = gm.getRecord(declared.resolutionId).state;
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  assert.equal(targetActor.system.resources.health.value, 23);
  assert.deepEqual([pilot.system.resources.action.value, guest.system.resources.action.value, sourceActor.system.resources.action.value],
    [0, 1, 1], "the crew member it found among those the sender owns pays; the passenger and the vehicle don't");
  const named = await foundryActionIntentToStagedOptions({intent: {...intent, controllerRef: guest.uuid}, senderUserId: "player-a", game});
  assert.deepEqual([named.ok, named.code], [false, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED], "a passenger named from its own bar");
  const {game: passengers, intent: alone} = crewFixture(t, {roles: ["passenger", "passenger"]});
  const refused = await foundryActionIntentToStagedOptions({intent: alone, senderUserId: "player-a", game: passengers});
  assert.deepEqual([refused.ok, refused.code], [false, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED], "no crew aboard");
});

test("an Action's `requires` reads where its user's Token stands: its light (Shadow Stealth) and its place's tags", async t => {
  const dark = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), requires: {not: {equals: {path: "inBrightLight", value: true}}}});
  const lit = await foundryActionIntentToStagedOptions({intent: dark.intent, senderUserId: "player-a", game: dark.game});
  assert.deepEqual([lit.ok, lit.code], [false, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED], "a Scene without Token vision is all Bright Light");
  dark.scene.tokenVision = true;
  const unlit = await foundryActionIntentToStagedOptions({intent: dark.intent, senderUserId: "player-a", game: dark.game});
  assert.equal(unlit.ok, true, "no global light and no light: dim light or darkness");
  const wet = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), requires: {equals: {path: "environment.water", value: true}}});
  const dry = await foundryActionIntentToStagedOptions({intent: wet.intent, senderUserId: "player-a", game: wet.game});
  assert.deepEqual([dry.ok, dry.code], [false, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED]);
  wet.scene.flags = {wildpath: {environment: {water: true}}};
  const underwater = await foundryActionIntentToStagedOptions({intent: wet.intent, senderUserId: "player-a", game: wet.game});
  assert.equal(underwater.ok, true, "a Scene tagged water");

  // Nature's Mantle (Q59): where its Token is obscured at all (`obscured`), Heavily Obscured too (Q118 (a) default).
  const mantle = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), requires: {oneOf: {path: "obscured", values: ["lightly", "heavily"]}}});
  const use = async () => (await foundryActionIntentToStagedOptions({intent: mantle.intent, senderUserId: "player-a", game: mantle.game})).ok;
  assert.equal(await use(), false, "an untagged Scene without Token vision is all Bright Light (Q60)");
  mantle.scene.flags = {wildpath: {environment: {lightlyObscured: true}}};
  assert.equal(await use(), true, "fog the GM tags is Lightly Obscured, even in Bright Light");
  mantle.scene.flags = {};
  mantle.scene.tokenVision = true;
  assert.equal(await use(), true, "darkness is Heavily Obscured");

  // 2024 Hide (Q118 (b) default): only while Heavily Obscured, or behind Three-Quarters or Total Cover from every foe.
  const {commonAction} = await import("../module/helpers/common-actions.mjs");
  const hide = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), requires: commonAction({}, "hide").system.definition.requires,
    metadata: commonAction({}, "hide").system.definition.metadata});
  const hiding = () => foundryActionIntentToStagedOptions({intent: hide.intent, senderUserId: "player-a", game: hide.game});
  const hides = async () => (await hiding()).ok;
  assert.equal(await hides(), true, "no foe on the Scene sees it");
  hide.scene.tokens.push(fakeTokenDocument({id: "foe-token", actor: fakeActor("foe", {system: actorSystem()}), scene: hide.scene,
    offset: {i: 0, j: 1}, disposition: 1}));
  assert.equal(await hides(), false, "a foe beside it in Bright Light, with no cover");
  assert.equal((await hiding()).reason, "WILDPATH.ACTIONBAR.Reason.HidingPlace", "refused in its own words");
  hide.scene.walls = [{c: [-1000, 50, 1000, 50], sight: 20}];
  assert.equal(await hides(), true, "a wall that blocks sight between them: Total Cover");
  hide.scene.walls = [];
  hide.scene.tokenVision = true;
  assert.equal(await hides(), true, "in darkness, Heavily Obscured");
});

test("the authority refuses what a magic item's binding carries while no binding of its key gives its benefits (Q43)", async t => {
  const f = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), requires: {equals: {path: "enchantments.luck-blade", value: true}}});
  const unbound = await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "player-a", game: f.game});
  assert.deepEqual([unbound.ok, unbound.code], [false, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED]);
  // A Foundry Collection lists its documents, not [id, document] pairs.
  const binding = {flags: {wildpath: {enchantment: {key: "luck-blade", attunement: "required"}}}, disabled: false, isSuppressed: true};
  const longsword = {id: "longsword", type: "action", system: {active: true}, effects: [binding]};
  f.sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([[f.action.id, f.action], [longsword.id, longsword]]);
  const unattuned = await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "player-a", game: f.game});
  assert.deepEqual([unattuned.ok, unattuned.code], [false, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED], "bound but not attuned");
  binding.isSuppressed = false;
  const attuned = await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "player-a", game: f.game});
  assert.equal(attuned.ok, true);
});

test("the authority's attack carries the working binding keys of its weapon, for its events' enchanted:<key> (wave E B6)", async t => {
  const strike = meleeStrikeDefinition();
  const f = syntheticRuntimeFixture(t, {...strike, attack: {...strike.attack, weapon: {category: "martial", melee: true}}});
  // A weapon that is its own attack Action (an SRD Dagger) carries the binding itself.
  f.action.effects = [{flags: {wildpath: {enchantment: {key: "slayer"}}}, disabled: false, isSuppressed: false}];
  f.sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([[f.action.id, f.action]]);
  const resolved = await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "player-a", game: f.game});
  assert.equal(resolved.ok, true, resolved.reason);
  assert.deepEqual(resolved.options.attack.enchantments, ["slayer"]);
  assert.equal(resolved.options.attack.weaponId, f.action.id);
  assert.deepEqual(resolved.options.attack.itemIds, [f.action.id]);
  // A client's intent cannot add one.
  f.action.effects = [];
  const forged = await foundryActionIntentToStagedOptions({intent: {...f.intent, attack: {enchantments: ["slayer"]}}, senderUserId: "player-a",
    game: f.game});
  assert.equal(forged.options.attack.enchantments, undefined);
});

test("the authority only resolves Actions sent by an owner of the acting Actor, using that Actor's own Item", async t => {
  const f = syntheticRuntimeFixture(t);
  // A player who does not own the acting Actor is refused before any rules input is built.
  const stranger = await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "player-b", game: f.game});
  assert.equal(stranger.ok, false);
  assert.equal(stranger.code, MULTIPLAYER_AUTHORITY_CODES.WRONG_USER);
  assert.equal(stranger.options, undefined);
  // An unattested or missing sender is never treated as an owner.
  const anonymous = await foundryActionIntentToStagedOptions({intent: f.intent, game: f.game});
  assert.equal(anonymous.code, MULTIPLAYER_AUTHORITY_CODES.WRONG_USER);

  // An Item that belongs to a different Actor is refused even when the sender owns the acting Actor.
  const otherActor = fakeActor("other-actor", {system: actorSystem()});
  const foreign = actionItem({...meleeStrikeDefinition(), id: "action:foreign"}, otherActor);
  foreign.uuid = `${otherActor.uuid}.Item.${foreign.id}`;
  const previous = globalThis.fromUuid;
  globalThis.fromUuid = async ref => ref === foreign.uuid ? foreign : previous(ref);
  const borrowed = await foundryActionIntentToStagedOptions({intent: {...f.intent, actionRef: foreign.uuid},
    senderUserId: "player-a", game: f.game});
  globalThis.fromUuid = previous;
  assert.equal(borrowed.ok, false);
  assert.equal(borrowed.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED);
  assert.match(borrowed.reason, /does not belong to the acting Actor/);

  // The GM may act through any Actor.
  const gm = await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "gm-a", game: f.game});
  assert.equal(gm.ok, true, JSON.stringify(gm.reason));
});

test("invalid target source serialization rejects the Action intent with the synthetic target identity", async t => {
  const f = syntheticRuntimeFixture(t);
  f.targetActor.toObject = () => ({system: f.targetActor.system});
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: f.intent, game: f.game});
  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_INTENT_REJECTED);
  assert.ok(resolved.reason.includes(f.targetActor.uuid));
  assert.match(resolved.reason, /target|Target/);
  assert.equal(resolved.options, undefined);
  assert.equal(f.sourceActor.system.resources.action.value, 1);
  assert.equal(f.targetActor.system.resources.health.value, 20);
});

test("production Healing uses the same plain synthetic target durability snapshots through both shared stages", async t => {
  const f = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "healing:model", label: "Healing model",
    targeting: {type: "single", required: true, count: 1},
    healing: [{id: "fixed", expression: {type: "constant", value: 6}}]});
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: f.intent, game: f.game});
  assert.equal(resolved.ok, true, resolved.reason);
  const planned = await planStagedActionResolution(resolved.options);
  assert.equal(planned.ok, true, JSON.stringify(planned.state.errors));
  assert.equal(planned.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT);
  assert.equal(planned.state.completedStageIds.includes("action.damage"), true);
  assert.equal(planned.state.completedStageIds.includes("action.healing"), true);
  assert.equal(planned.state.results.healingDurabilityResolution.ok, true);
  assert.equal(planned.state.mutationPlans.some(p => p.type === "durabilityHealing"), true);
  assert.equal(validateResolutionStateSerializable(planned.state).ok, true);
  assert.equal(planned.state.input.durability.targetSystems[f.targetActor.uuid].resources.health.value, 20);
  assert.equal(planned.state.input.durability.targetSystems[f.targetActor.uuid].resources.health.max, 30);
  assert.equal(f.targetSource.resources.health.max, 10);
  const plan = planned.state.mutationPlans.find(p => p.type === "durabilityHealing").plan;
  assert.equal(plan.from, 20);
  assert.equal(plan.to, 26);
  assert.equal(plan.max, 30);
  assert.equal(plan.appliedAmount, 6);
  assert.equal(plan.overheal, 0);
  assert.equal(f.targetActor.system.resources.health.value, 20, "Planning does not commit");
  assert.equal(f.targetBase.system.resources.health.value, 99);
});

test("production multiplayer entry point resolves Actor-derived defense misses without applying damage", async () => {
  const grid = new FakeSquareGrid();
  const scene = fakeScene(grid, {id: "scene-mp-miss"});
  const sourceActor = fakeActor("actor-source-miss", {
    system: actorSystem(),
    statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}
  });
  const targetActor = fakeActor("actor-enemy-miss", {system: targetActorSystem(20, 20, {ac: 18})});
  const sourceToken = fakeTokenDocument({id: "source-miss", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "enemy-miss", actor: targetActor, scene, offset: {i: 1, j: 0}});
  sourceActor.tokens = [sourceToken];
  targetActor.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];
  const action = actionItem(meleeStrikeDefinition(), sourceActor);
  const game = fakeGame({actors: [sourceActor, targetActor], scenes: [scene]});
  const persistencePort = createTestDocumentPersistenceAdapter();

  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}
  ]});
  const gm = createMultiplayerActionCoordinator({
    userId: "gm-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}),
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent, senderUserId: envelope.senderUserId, game, persistencePort})
  });
  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"}),
    rollProviders: [createTestRollProvider({result: {natural: 5, total: 9}})]
  });
  gm.register();
  player.register();

  const built = buildFoundryActionUseIntent({
    actor: sourceActor,
    action,
    game: {user: {targets: new Set([{document: targetToken}])}}
  });
  const declared = await player.declareActionIntent(built.intent);

  assert.equal(declared.ok, true);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(record.state.results.attackResolution.results[0].defense.value, 18);
  assert.equal(record.state.results.attackResolution.misses.length, 1);
  assert.equal(targetActor.system.resources.health.value, 20);
  assert.equal(sourceActor.system.resources.action.value, 0);
});

/* -------------------------------------------- */
/*  H-2: resolution result/error authority       */
/* -------------------------------------------- */

test("resolution result/error envelopes are rejected unless they come from the expected authoritative client", async () => {
  const hub = createTestResolutionTransportHub({users: [
    {id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false},
    {id: "player-b", active: true, isGM: false}
  ]});
  const playerTransport = hub.createEndpoint({userId: "player-a"});
  const playerBTransport = hub.createEndpoint({userId: "player-b"});
  const gmTransport = hub.createEndpoint({userId: "gm-a"});

  const player = createMultiplayerActionCoordinator({
    userId: "player-a",
    users: () => hub.userDirectory(),
    activeGMUserId: "gm-a",
    transport: playerTransport
  });
  player.register();

  const declared = await player.declareActionIntent({
    intentId: "intent:h2",
    resolutionId: "resolution:h2",
    actorRef: "Actor.actor-a",
    actionRef: "Item.action-a"
  });
  assert.equal(declared.ok, true);
  assert.equal(declared.authorityUserId, "gm-a");

  // player-b is not the authoritative client for this resolution - a forged result must be rejected.
  await playerBTransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_RESULT,
    senderUserId: "player-b",
    recipientPolicy: "all",
    disclosure: DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE,
    resolutionId: declared.resolutionId,
    payload: {result: {status: RESOLUTION_STATE_STATUS.COMPLETED, forged: true}}
  }));
  assert.equal(player.getResult(declared.resolutionId), null,
    "A resolution result from a non-authoritative sender must not be accepted.");

  // The real authority (gm-a) sends the genuine result - must be accepted.
  await gmTransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_RESULT,
    senderUserId: "gm-a",
    recipientPolicy: "all",
    disclosure: DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE,
    resolutionId: declared.resolutionId,
    payload: {result: {status: RESOLUTION_STATE_STATUS.COMPLETED, forged: false}}
  }));
  assert.equal(player.getResult(declared.resolutionId)?.forged, false);

  // Same protection applies to RESOLUTION_ERROR envelopes.
  await playerBTransport.send(createResolutionSocketEnvelope({
    messageType: MULTIPLAYER_MESSAGE_TYPES.RESOLUTION_ERROR,
    senderUserId: "player-b",
    recipientUserId: "player-a",
    resolutionId: declared.resolutionId,
    payload: {code: "FORGED", reason: "forged error"}
  }));
  assert.equal(player.errors.some(entry => entry.error?.code === "FORGED"), false,
    "A forged resolution error from a non-authoritative sender must be rejected before being recorded.");
});

test("an area's bars.attacks refuse a short reach across its edge at the authority (Antilife Shell); a long reach passes", async t => {
  const strike = syntheticRuntimeFixture(t);
  strike.scene.tokens.get = id => strike.scene.tokens.find(token => token.id === id);
  // A placed ward over the target's square, barring a 5-ft reach in either way.
  strike.scene.regions = [{id: "ward", flags: {wildpath: {area: {schemaVersion: 1, label: "Ward", topology: "square",
    fields: [{x: 1, y: 0}], shape: "radial", size: 5, attached: false, band: {bottom: null, top: null},
    sourceTokenId: "target-token", sourceActorRef: strike.targetActor.uuid, persistence: {oncePerTurn: true, concentration: false,
      duration: null, triggers: [], bars: {way: "both", attacks: {all: [{tagsAny: ["range:reach"]}, {notTagsAny: ["range:reach-long", "spell"]}]}}}}}}}];
  const refused = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.equal(refused.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
  assert.match(refused.reason, /REFUSAL.AreaBarredReach/);
  strike.action.system.definition.range.distance.value = 10;
  const glaive = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.equal(glaive.ok, true, JSON.stringify(glaive.reason));
});

test("creatures on different planes can't target each other (an ethereal one, a homebrew plane); two ethereal ones can", async t => {
  const strike = syntheticRuntimeFixture(t, meleeStrikeDefinition());
  strike.targetActor.statuses = new Set(["ethereal"]);
  const refused = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.equal(refused.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
  assert.match(refused.reason, /REFUSAL.OtherPlane|different planes/);
  strike.sourceActor.statuses = new Set(["ethereal"]);
  const both = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.equal(both.ok, true, JSON.stringify(both.reason));
  // A homebrew status's plane is another one: neither ethereal nor the world (the old ethereal-or-not check let it through).
  WILDPATH.CONDITIONS.shadowed = {id: "shadowed", plane: "shadow", ruleElements: []};
  t.after(() => { delete WILDPATH.CONDITIONS.shadowed; });
  strike.targetActor.statuses = new Set(["shadowed"]);
  const shadow = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.match(shadow.reason, /REFUSAL.OtherPlane|different planes/);
  strike.sourceActor.statuses = new Set();
  const world = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.match(world.reason, /REFUSAL.OtherPlane|different planes/, "the world creature and the shadowed one");
});

test("a Banished creature (Q147 (c)) reaches only itself: its strike at another is refused, even one banished too, its own Action is not", async t => {
  const strike = syntheticRuntimeFixture(t, meleeStrikeDefinition());
  strike.sourceActor.statuses = new Set(["banished"]);
  for ( const statuses of [[], ["banished"]] ) {
    strike.targetActor.statuses = new Set(statuses);
    const refused = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
    assert.match(refused.reason, /REFUSAL.OtherPlane|different planes/, statuses.join());
  }
  const actor = withFoundryActorSystem(fakeActor("banished-actor", {system: actorSystem()}));
  actor.statuses = new Set(["banished"]);
  const action = actionItem({schemaVersion: 1, id: "action:study", label: "Study", targeting: {type: "self", required: true},
    costs: {allOf: [{capability: "action", amount: 1}]}}, actor);
  const own = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: {actorRef: actor.uuid, actionRef: action.uuid},
    game: fakeGame({actors: [actor]})});
  assert.equal(own.ok, true, JSON.stringify(own.reason));
  // Nor does it place, move or end anything on the scene: an area, a teleport, a summon, a moved area, a dispelled area.
  const scenePart = async (parts, intent={}) => {
    const item = actionItem({schemaVersion: 1, id: "action:reach", label: "Reach", targeting: {type: "self", required: true},
      costs: {allOf: []}, ...parts}, actor);
    return (await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: {actorRef: actor.uuid, actionRef: item.uuid, ...intent},
      game: fakeGame({actors: [actor]})})).reason;
  };
  const area = {shape: "radial", size: {value: 20, unit: "ft"}};
  for ( const [parts, intent] of [[{targeting: {type: "area"}, area}], [{teleport: {distance: 30}}], [{summon: {actorRef: "Actor.x"}}],
    [{moveArea: {of: "action:moonbeam", distance: 60}}], [{ends: {areas: true}}, {dispelArea: {regionId: "r"}}]] ) {
    assert.match(await scenePart(parts, intent), /REFUSAL.RemovedFromScene/, Object.keys(parts).join());
  }
  // An Action it uses itself (ownUse: a definition's `uses`) is refused alike; one the authority runs for it is not.
  const teleporting = actionItem({schemaVersion: 1, id: "action:blink", label: "Blink", targeting: {type: "self", required: true},
    costs: {allOf: []}, teleport: {distance: 30}}, actor);
  const run = async ownUse => String((await foundryActionIntentToStagedOptions({senderUserId: "gm-a", action: teleporting, ownUse,
    intent: {actorRef: actor.uuid, actionRef: teleporting.uuid}, game: fakeGame({actors: [actor]})})).reason);
  assert.match(await run(true), /RemovedFromScene/, "its own use");
  assert.doesNotMatch(await run(false), /RemovedFromScene/, "the authority's run");
  actor.statuses = new Set(["ethereal"]);
  assert.doesNotMatch(String(await scenePart({teleport: {distance: 30}})), /RemovedFromScene/, "another plane is not away from the scene");
});

test("an Action reaching a creature its source holds with a plane status (sourceCondition: trapped) is not refused for the plane", async t => {
  // A mirror's Free: only its own prisoner, held away from the scene on the plane "removed".
  const trapped = sourceRef => ({id: "cell", statuses: new Set(["trapped"]), flags: {wildpath: {conditionEffect: {sourceRef}}}});
  const holding = () => {
    const fixture = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:free", label: "Free", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1, sourceCondition: "trapped"},
      effects: [{id: "freed", type: "condition", conditionId: "trapped", levels: -1}]});
    fixture.targetActor.statuses = new Set(["trapped"]);
    fixture.targetActor.effects = [trapped(fixture.sourceActor.uuid)];
    return fixture;
  };
  const free = holding();
  const own = await foundryActionIntentToStagedOptions({intent: free.intent, senderUserId: "player-a", game: free.game});
  assert.equal(own.ok, true, JSON.stringify(own.reason));
  // Another mirror's prisoner: not held by this one, so still on another plane from it.
  free.targetActor.effects = [trapped("Actor.another-mirror")];
  const other = await foundryActionIntentToStagedOptions({intent: free.intent, senderUserId: "player-a", game: free.game});
  assert.match(other.reason, /REFUSAL.OtherPlane|different planes/);
  const otherAutomatic = await foundryActionIntentToStagedOptions({intent: free.intent, senderUserId: "player-a", game: free.game, action: free.action});
  assert.deepEqual([otherAutomatic.ok, otherAutomatic.noTargets], [false, true], "an automatic Action leaves it out, so none is left");
  // An Action without the key, or one naming a status with no plane, still can't reach it.
  const strike = syntheticRuntimeFixture(t, meleeStrikeDefinition());
  strike.targetActor.statuses = new Set(["trapped"]);
  strike.targetActor.effects = [trapped(strike.sourceActor.uuid)];
  assert.match((await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game})).reason,
    /REFUSAL.OtherPlane|different planes/);
  const grab = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:reel", label: "Reel", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1, sourceCondition: "grappled"}});
  grab.targetActor.statuses = new Set(["trapped", "grappled"]);
  grab.targetActor.effects = [{...trapped(grab.sourceActor.uuid), statuses: new Set(["trapped", "grappled"])}];
  assert.match((await foundryActionIntentToStagedOptions({intent: grab.intent, senderUserId: "player-a", game: grab.game})).reason,
    /REFUSAL.OtherPlane|different planes/);
  // A wall now between the mirror and where its own prisoner was caught: still reached, with no cover; by the authority
  // too (a broken mirror frees everyone in it), where an automatic Action leaves out a creature on another plane.
  const walledFree = holding();
  walled(t, walledFree.scene);
  const behind = await foundryActionIntentToStagedOptions({intent: walledFree.intent, senderUserId: "player-a", game: walledFree.game});
  assert.deepEqual([behind.ok, behind.options?.context?.cover ?? []], [true, []], JSON.stringify(behind.reason));
  const automatic = await foundryActionIntentToStagedOptions({intent: walledFree.intent, senderUserId: "player-a", game: walledFree.game,
    action: walledFree.action});
  assert.deepEqual(automatic.options.targets.map(target => target.tokenId), ["target-token"]);
});

test("a target's cover reaches its card only where it changed a roll: an attack's AC or a Dexterity save's bonus", async t => {
  // Live 2026-11-14: "Half cover" showed on a Wisdom save and on damage alone.
  const coverOf = async definition => {
    const fixture = syntheticRuntimeFixture(t, definition);
    fixture.targetActor.statuses = new Set(["coverHalf"]);
    const resolved = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game});
    assert.equal(resolved.ok, true, JSON.stringify(resolved.reason));
    return [(resolved.options.context.cover ?? []).map(entry => entry.degree), resolved.options.save?.modifiersByTarget?.["target-token"] ?? 0];
  };
  const {save: _save, ...damageOnly} = fortitudeBlast("agility");
  assert.deepEqual([await coverOf(meleeStrikeDefinition()), await coverOf(fortitudeBlast("agility")), await coverOf(fortitudeBlast("wits")),
    await coverOf(damageOnly)], [[["half"], 0], [["half"], 2], [[], 0], [[], 0]], "an attack, a Dexterity save, a Wisdom save, damage alone");
});

test("an Action's own cover.ignored (Sacred Flame's save) leaves out Half and Three-Quarters Cover, its chip too; Total Cover stays", async t => {
  // Live 9: Sacred Flame's target still got +2 and the cover chip.
  const fixture = syntheticRuntimeFixture(t, fortitudeBlast("agility"));
  // Its own rule counts for that Action alone (the Action Item's Modifiers: actor.getStatistic's `item`).
  fixture.sourceActor.getStatistic = (domain, {item=null}={}) => (((domain === "cover.ignored") && (item === fixture.action))
    ? {totalModifier: 2} : null);
  const resolve = statuses => {
    fixture.targetActor.statuses = new Set(statuses);
    return foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game});
  };
  const covered = resolved => [(resolved.options.context.cover ?? []).map(entry => entry.degree),
    resolved.options.save?.modifiersByTarget?.["target-token"] ?? 0];
  assert.deepEqual([covered(await resolve(["coverHalf"])), covered(await resolve(["coverThreeQuarters"]))], [[[], 0], [[], 0]]);
  assert.equal((await resolve(["coverTotal"])).ok, false, "Total Cover still keeps it from being targeted");
  fixture.targetActor.statuses = new Set(["coverThreeQuarters"]);
  assert.equal(actionCover({definition: fortitudeBlast("agility"), sourceToken: fixture.sourceToken, targetToken: fixture.targetToken}),
    "threeQuarters", "another Action of its creature keeps the cover");
});

test("a creature in Gaseous Form can't attack or cast spells; it can still Dash", async t => {
  const strike = syntheticRuntimeFixture(t);
  strike.sourceActor.statuses = new Set(["gaseous"]);
  const refused = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.equal(refused.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
  assert.match(refused.reason, /REFUSAL.Gaseous|can.t attack or cast/);
  const dash = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "common:dash", label: "Dash", costs: {allOf: []}, targeting: {type: "self"}});
  dash.sourceActor.statuses = new Set(["gaseous"]);
  const dashed = await foundryActionIntentToStagedOptions({intent: dash.intent, senderUserId: "player-a", game: dash.game});
  assert.notEqual(dashed.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED, JSON.stringify(dashed.reason));
});

test("a transformed creature can't cast spells, but its other Actions still resolve (2024 Wild Shape)", async t => {
  const spell = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), tags: ["spell"]});
  spell.sourceActor.transformation = {effect: {}, policy: {formRef: "Actor.bear"}};
  const refused = await foundryActionIntentToStagedOptions({intent: spell.intent, senderUserId: "player-a", game: spell.game});
  assert.equal(refused.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
  assert.match(refused.reason, /REFUSAL.Transformed|can.t cast spells/);
  spell.sourceActor.transformation = null;
  invalidateRules();
  const caster = await foundryActionIntentToStagedOptions({intent: spell.intent, senderUserId: "player-a", game: spell.game});
  assert.equal(caster.ok, true, JSON.stringify(caster.reason));

  const strike = syntheticRuntimeFixture(t);
  strike.sourceActor.transformation = {effect: {}, policy: {formRef: "Actor.bear"}};
  const bite = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.equal(bite.ok, true, JSON.stringify(bite.reason));
});

test("Shapechange: a form above its user's level is refused before anything is paid; one within it is not", async t => {
  const shapechange = form => ({schemaVersion: 1, id: "action:shapechange", label: "Shapechange", tags: ["spell"],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}, range: {type: "self"}, targeting: {type: "self"},
    transform: {formRef: form, limits: {challenge: "self"}, keepsSpellcasting: true}});
  const forms = {"Actor.mammoth": {name: "Mammoth", system: {details: {threat: 6}}}, "Actor.crocodile": {name: "Giant Crocodile", system: {details: {threat: 5}}}};
  for ( const [form, refused] of [["Actor.mammoth", true], ["Actor.crocodile", false]] ) {
    const fixture = syntheticRuntimeFixture(t, shapechange(form));
    fixture.sourceActor.system.details = {level: 5};
    const resolve = globalThis.fromUuid;
    globalThis.fromUuid = async ref => forms[ref] ?? resolve(ref);
    const staged = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game});
    globalThis.fromUuid = resolve;
    if ( refused ) {
      assert.equal(staged.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
      assert.equal(refusalMessage(staged, {user: {isGM: false}, i18n: {localize: key => key}}), staged.reason, "its player reads why");
      assert.match(staged.reason, /BeyondChallenge|beyond level or CR 5/);
      assert.equal(fixture.sourceActor.system.resources.action.value, 1, "nothing paid");
    } else assert.equal(staged.ok, true, JSON.stringify(staged.reason));
  }
});

test("an effect's Forbid (Spell Taxed) refuses its creature's spells, saying which effect; its attacks still resolve", async t => {
  const taxed = {name: "Spell Taxed", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1, id: "taxed",
    type: "Forbid", data: {actions: {tagsAny: ["spell"]}}}]}};
  const spell = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), tags: ["spell"]});
  spell.sourceActor.effects = [taxed];
  const refused = await foundryActionIntentToStagedOptions({intent: spell.intent, senderUserId: "player-a", game: spell.game});
  assert.equal(refused.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
  assert.match(refused.reason, /REFUSAL.Forbidden|Spell Taxed/);
  const strike = syntheticRuntimeFixture(t);
  strike.sourceActor.effects = [taxed];
  const struck = await foundryActionIntentToStagedOptions({intent: strike.intent, senderUserId: "player-a", game: strike.game});
  assert.equal(struck.ok, true, JSON.stringify(struck.reason));
});

test("an Action that takes a minute or longer is refused in a started combat, as a Ritual is, and used outside one", async t => {
  for ( const started of [true, false] ) {
    const fixture = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), longUse: {value: 10, units: "minutes"}});
    fixture.game.combat = {id: "c", started, round: 1, turn: 0, combatants: []};
    const staged = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game});
    if ( started ) {
      assert.equal(staged.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
      assert.match(staged.reason, /REFUSAL.LongUse|too long/);
    } else assert.equal(staged.ok, true, JSON.stringify(staged.reason));
  }
});

test("the authority casts an unprepared Ritual for a creature that may (Ritual Adept), outside combat and never with a slot", async t => {
  const adept = JSON.parse(readFileSync("packs/_source/srd-items/ritual-adept-phbwzdRitualAdep.json", "utf8"));
  const cast = async ({feature=true, started=false}={}) => {
    const fixture = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), tags: ["spell", "ritual"], configuration: [{id: "spell-slot",
      type: "resource", label: "Slot", required: true, cost: {anyOf: [[{capability: "spell-slot.1", amount: 1}]]}, levelByResourceId: {"spell-slot.1": 1}}]});
    fixture.sourceActor.system.pools = [{id: "spell-slot.1", label: "Slot", value: 2, max: 2, recovery: "none"}];
    fixture.action.system.prepared = false;
    const items = [fixture.action, ...(feature ? [{...adept, id: "adept"}] : [])];
    fixture.sourceActor.items = Object.assign(items, {get: id => items.find(item => item.id === id)});
    if ( started ) fixture.game.combat = {id: "c", started, round: 1, turn: 0, combatants: []};
    const previous = globalThis.game;
    globalThis.game = fixture.game;
    try {
      const {options} = discoverActionConfigurationChoices({definition: actionDefinitionFromAction(fixture.action).definition,
        actorSystem: fixture.sourceActor.system}).requests[0];
      const staged = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fixture.game,
        intent: {...fixture.intent, configuration: {choices: {"spell-slot": options[0].id}}}});
      return [staged.ok || staged.reason, options.map(option => option.resources.length)];
    } finally { globalThis.game = previous; }
  };
  assert.deepEqual(await cast(), [true, [0]], "only the free Ritual to choose");
  assert.equal((await cast({started: true}))[0], "WILDPATH.ITEM.NotPrepared", "in combat");
  assert.equal((await cast({feature: false}))[0], "WILDPATH.ITEM.NotPrepared", "without the feature");
});

test("a component Forbid (Silenced, a hold's bar) reads the cast as configured: a Subtle cast is not refused", async t => {
  const silenced = {name: "Silenced", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1, id: "silenced",
    type: "Forbid", data: {actions: {tagsAny: ["component:verbal"]}}}]}};
  const spell = {...meleeStrikeDefinition(), tags: ["spell", "component:verbal", "component:somatic"], configuration: [{id: "subtle",
    type: "select-one", label: "Subtle", required: false, options: [{id: "on", value: "on", label: "On", effects: [{type: "remove-components"}]}]}]};
  const plain = syntheticRuntimeFixture(t, spell);
  plain.sourceActor.effects = [silenced];
  const refused = await foundryActionIntentToStagedOptions({intent: plain.intent, senderUserId: "player-a", game: plain.game});
  assert.equal(refused.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
  const subtle = syntheticRuntimeFixture(t, spell);
  subtle.sourceActor.effects = [silenced];
  const intent = {...subtle.intent, configuration: {...(subtle.intent.configuration ?? {}), choices: {subtle: "on"}}};
  const cast = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game: subtle.game});
  assert.equal(cast.ok, true, JSON.stringify(cast.reason));
});

test("a cost Forbid (Action Surge's one Magic action) reads the cast as configured: a Quickened cast is not refused", async t => {
  const surged = {name: "Action Surge", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1, id: "one-magic-action",
    type: "Forbid", data: {actions: {tagsAll: ["spell", "cost:action"]}}}]}};
  const spell = {...meleeStrikeDefinition(), tags: ["spell"], costs: {allOf: [{capability: "action", amount: 1}]}, configuration: [{id: "metamagic",
    type: "select-one", label: "Metamagic", required: false, options: [{id: "quickened", value: "quickened", label: "Quickened",
      effects: [{type: "replace-cost", from: "action", to: "bonus-action"}]}, {id: "plain", value: "plain", label: "Plain", effects: []}]}]};
  const cast = async choice => {
    const fixture = syntheticRuntimeFixture(t, spell);
    fixture.sourceActor.effects = [surged];
    const intent = {...fixture.intent, configuration: {...(fixture.intent.configuration ?? {}), choices: choice ? {metamagic: choice} : {}}};
    return foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game: fixture.game});
  };
  for ( const choice of [null, "plain"] ) assert.equal((await cast(choice)).code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED, String(choice));
  const quickened = await cast("quickened");
  assert.equal(quickened.ok, true, JSON.stringify(quickened.reason));
});

test("ownUse: an Action the authority runs as its creature's own use is checked for Forbid, its gear, ammunition and Charmed; without it, or sent in an intent, it is not", async t => {
  const cases = {
    forbid: ({sourceActor}) => { sourceActor.effects = [{name: "Spell Taxed", disabled: false, isSuppressed: false,
      system: {ruleElements: [{schemaVersion: 1, id: "taxed", type: "Forbid", data: {actions: {tagsAny: ["spell"]}}}]}}]; },
    gear: ({sourceActor, action}) => {
      action.flags = {wildpath: {grantedBy: "wand"}};
      sourceActor.items.set("wand", {id: "wand", type: "gear", name: "Wand", system: {active: false}});
    },
    // A character's (the fixture's creature is one) weapon with no arrows.
    ammunition: ({action}) => { action.system.definition.ammunition = "arrow"; },
    charmed: ({sourceActor, targetActor}) => { sourceActor.effects = [{id: "charm", statuses: new Set(["charmed"]),
      flags: {wildpath: {conditionEffect: {sourceRef: `uuid:${targetActor.uuid}`}}}}]; }
  };
  for ( const [name, prepare] of Object.entries(cases) ) {
    const fixture = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), tags: ["spell"]});
    prepare(fixture);
    const {action, intent, game} = fixture;
    const resolve = options => foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game, action, ...options});
    const clicked = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
    assert.equal(clicked.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED, `${name}: a click is refused`);
    assert.equal((await resolve({})).ok, true, `${name}: the authority's own run (an area, a Trigger) goes on`);
    assert.equal((await resolve({intent: {...intent, ownUse: true}})).ok, true, `${name}: never read from an intent`);
    const used = await resolve({ownUse: true});
    assert.deepEqual([used.code, used.reason], [clicked.code, clicked.reason], `${name}: its creature's own use is refused as a click is`);
  }
});

test("a save knows what it is against: a target's \"Advantage on saves against Poisoned\" applies to a poisoning save only", async t => {
  const sting = condition => ({schemaVersion: 1, id: "action:sting", label: "Sting", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 12}},
    effects: [{id: "effect-1", type: "condition", conditionId: condition, saveOutcomePolicy: "failure"}]});
  const modeAgainst = async condition => {
    const fixture = syntheticRuntimeFixture(t, sting(condition));
    // Dwarven Resilience, Antitoxin: a RollMode on the `against:poisoned` tag, read by the real Actor method.
    fixture.targetActor.getRollModes = WildPathActor.prototype.getRollModes;
    fixture.targetActor.auraOwners = () => [];
    fixture.targetActor.effects = [{name: "Antitoxin", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1,
      id: "antitoxin", type: "RollMode", predicate: {tagsAny: ["against:poisoned"]}, data: {domains: ["save"], mode: "advantage"}}]}}];
    const built = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game});
    assert.equal(built.ok, true, JSON.stringify(built.reason));
    return Object.values(built.options.save.rollModesByTarget)[0];
  };
  assert.equal(await modeAgainst("poisoned"), "advantage");
  assert.equal(await modeAgainst("frightened"), "normal", "a save against something else");
});

test("Dispel Magic takes a creature or a lasting spell area within its range, never both and never neither", async t => {
  const dispel = range => ({schemaVersion: 1, id: "action:dispel", label: "Dispel Magic", tags: ["spell"], costs: {allOf: []},
    range: {type: "ranged", normal: {value: range, unit: "ft"}}, targeting: {type: "single", required: false, count: 1},
    ends: {spells: "slot", areas: true}});
  const use = async (range, changes) => {
    const fixture = syntheticRuntimeFixture(t, dispel(range));
    // A lasting Web on the target's space (5 ft away), cast at level 2; a lasting area of no known level beside it.
    const {footprint} = createFoundryV14TacticalGridAdapter({scene: fixture.scene}).tokenToFootprint(fixture.targetToken);
    const area = (id, castLevel) => ({id, flags: {wildpath: {area: {label: id, castLevel, topology: footprint.topology, fields: footprint.fields,
      attached: false, band: {bottom: null, top: null}}}}});
    fixture.scene.regions = [area("web", 2), area("cloud", null)];
    return foundryActionIntentToStagedOptions({intent: {...fixture.intent, ...changes}, senderUserId: "player-a", game: fixture.game});
  };
  const none = {targetRefs: [], targets: []};
  // A spell on an object (2024 RAW): Magic Weapon on the target's sword, 5 ft away; an enchantment of no spell level beside it.
  const enchanted = async (range, effectUuid, extra={}, targetStatuses=[]) => {
    const fixture = syntheticRuntimeFixture(t, dispel(range));
    fixture.scene.regions = [];
    fixture.targetActor.statuses = new Set(targetStatuses);
    fixture.targetActor.items = [{id: "sword", name: "Longsword", effects: [
      {uuid: "Actor.target.Item.sword.ActiveEffect.magic", name: "Magic Weapon", flags: {wildpath: {enchantment: {key: "magic-weapon", spellLevel: 2}}}},
      {uuid: "Actor.target.Item.sword.ActiveEffect.infused", name: "Enhanced Weapon", flags: {wildpath: {enchantment: {key: "infusion"}}}}]}];
    return foundryActionIntentToStagedOptions({intent: {...fixture.intent, ...none, dispelObject: {effectUuid}, ...extra},
      senderUserId: "player-a", game: fixture.game});
  };
  const sword = await enchanted(120, "Actor.target.Item.sword.ActiveEffect.magic");
  assert.equal(sword.ok, true, JSON.stringify(sword.reason));
  assert.deepEqual(sword.options.dispelObject, {effectUuid: "Actor.target.Item.sword.ActiveEffect.magic"});
  assert.match((await enchanted(0, "Actor.target.Item.sword.ActiveEffect.magic")).reason, /DISPEL.OutOfRange|out of range/);
  assert.match((await enchanted(120, "Actor.target.Item.sword.ActiveEffect.infused")).reason, /DISPEL.OutOfRange|out of range/,
    "an enchantment that is no spell");
  assert.match((await enchanted(120, "Actor.target.Item.sword.ActiveEffect.magic", {}, ["ethereal"])).reason, /DISPEL.OutOfRange|out of range/,
    "a sword held on another plane (an Ethereal creature's)");
  const chosen = await use(120, {...none, dispelArea: {regionId: "web"}});
  assert.equal(chosen.ok, true, JSON.stringify(chosen.reason));
  assert.deepEqual(chosen.options.dispelArea, {sceneId: "scene-models", regionId: "web"});
  assert.match((await use(0, {...none, dispelArea: {regionId: "web"}})).reason, /DISPEL.OutOfRange|out of range/, "beyond its range");
  assert.match((await use(120, {...none, dispelArea: {regionId: "cloud"}})).reason, /DISPEL.OutOfRange|out of range/,
    "an area of no known spell level is not a spell to dispel");
  assert.match((await use(120, {dispelArea: {regionId: "web"}})).reason, /DISPEL.OneTarget|one target/, "a creature and an area");
  assert.match((await use(120, none)).reason, /DISPEL.NoTarget|Target a creature/, "neither");
  const creature = await use(120, {});
  assert.equal(creature.ok, true, "a targeted creature, as before");
  assert.equal(creature.options.dispelArea, undefined);
  // Found live: the transport only passes intent fields it knows; the Region id crosses it, and nothing else of it.
  assert.deepEqual(sanitizeActionIntentPayload({intent: {dispelArea: {regionId: "web", sceneId: "elsewhere"}}}).dispelArea, {regionId: "web"});
  assert.equal(sanitizeActionIntentPayload({intent: {dispelArea: {regionId: 7}}}).dispelArea, undefined);
  assert.deepEqual(sanitizeActionIntentPayload({intent: {dispelObject: {effectUuid: "Actor.a.Item.b.ActiveEffect.c", item: "x"}}}).dispelObject,
    {effectUuid: "Actor.a.Item.b.ActiveEffect.c"});
});

test("damage nobody deals (`sourceless`: a fall, the GM's own) skips what its creature's rules do to damage it deals", async t => {
  const damage = async (metadata, asAuthority=true) => {
    const definition = {schemaVersion: 1, id: "action:rock", label: "Rock", costs: {allOf: []}, metadata,
      targeting: {type: "single", required: true, count: 1}, range: {type: "special"},
      damage: [{id: "rock", expression: {type: "constant", value: 20}, damageType: "bludgeoning"}]};
    const fixture = syntheticRuntimeFixture(t, definition);
    fixture.sourceActor.getExtraDamage = () => [{id: "enervated", expression: {type: "dice", number: 1, faces: 8}, subtract: true}];
    const built = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game,
      ...(asAuthority ? {action: actionItem(definition, fixture.sourceActor)} : {})});
    assert.equal(built.ok, true, JSON.stringify(built.reason));
    return built.options.damage?.extraComponents?.length ?? 0;
  };
  assert.equal(await damage({}), 1);
  assert.equal(await damage({sourceless: true}), 0);
  assert.equal(await damage({sourceless: true}, false), 1, "only an Action the authority runs");
});

test("a weapon attack adds the attacker's Might to the attack and its damage; a spell attack's damage adds nothing", async t => {
  const weapon = syntheticRuntimeFixture(t);
  weapon.sourceActor.system.abilities = {might: {value: 16}};
  const built = await foundryActionIntentToStagedOptions({intent: weapon.intent, senderUserId: "player-a", game: weapon.game});
  assert.equal(built.ok, true, JSON.stringify(built.reason));
  assert.equal(built.options.attack.modifierTotal, 7, "the weapon statistic's 4 plus Might's 3");
  assert.deepEqual(built.options.damage, {modifierTotal: 3});

  const spell = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), tags: ["spell"]});
  spell.sourceActor.system.abilities = {might: {value: 16}, wits: {value: 14}};
  spell.sourceActor.system.spellcasting = {ability: "wits"};
  const cast = await foundryActionIntentToStagedOptions({intent: spell.intent, senderUserId: "player-a", game: spell.game});
  assert.equal(cast.options.attack.modifierTotal, 6, "the statistic's 4 plus the spellcasting ability's 2");
  assert.equal(cast.options.damage, undefined);
});

test("a spell's rules see the tags its chosen cast option adds: a focus's healing bonus (gap cluster p-focus-tag)", async t => {
  const fixture = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:mend", label: "Mend", tags: ["spell"], costs: {allOf: []},
    range: {type: "self"}, targeting: {type: "self"}, healing: [{id: "mend", expression: {type: "constant", value: 4}}]});
  const tag = "focus:herbalism-kit";
  const savant = {id: "savant", type: "feature", name: "Kit Savant", system: {active: true},
    flags: {wildpath: {castOption: {choice: "focus", value: tag, when: {hasFeature: "herbalism-kit"}, effects: [{type: "add-tags", tags: [tag]}]}}}};
  const kit = {id: "kit", type: "gear", name: "Herbalism Kit", system: {active: true}, flags: {wildpath: {source: {identifier: "herbalism-kit"}}}};
  fixture.sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([...fixture.sourceActor.items.entries(),
    ["savant", savant], ["kit", kit]]);
  // Its rules, as a Modifier on healing.spell gated on the tag would give them (the fake Actor has no rule engine).
  fixture.sourceActor.getStatistic = (domains, {tags=[]}={}) => ((domains.includes("healing.spell") && tags.includes(tag))
    ? runtimeStatistic("healing.spell", 3) : null);
  const healing = async choices => (await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fixture.game,
    intent: {...fixture.intent, configuration: {choices}}})).options.healing;
  assert.deepEqual(await healing({focus: tag}), {modifierTotal: 3});
  assert.equal(await healing({focus: "none"}), undefined, "None: no tag, no bonus");
});

test("a spell attack's damage rules see the tags its chosen cast option adds: a focus's damage bonus (gap cluster p-focus-tag)", async t => {
  const fixture = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), tags: ["spell", "damage:fire"]});
  const tag = "focus:herbalism-kit";
  const savant = {id: "savant", type: "feature", name: "Kit Savant", system: {active: true},
    flags: {wildpath: {castOption: {choice: "focus", value: tag, when: {hasFeature: "herbalism-kit"}, effects: [{type: "add-tags", tags: [tag]}]}}}};
  const kit = {id: "kit", type: "gear", name: "Herbalism Kit", system: {active: true}, flags: {wildpath: {source: {identifier: "herbalism-kit"}}}};
  fixture.sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([...fixture.sourceActor.items.entries(),
    ["savant", savant], ["kit", kit]]);
  // Its rules, as a damage Modifier gated on the tag would give them (the fake Actor has no rule engine).
  const own = fixture.sourceActor.getStatistic;
  fixture.sourceActor.getStatistic = (domains, options={}) => ((domains.includes("damage") && (options.tags ?? []).includes(tag))
    ? runtimeStatistic("damage.spell", 3) : own?.call(fixture.sourceActor, domains, options) ?? null);
  const damage = async choices => (await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fixture.game,
    intent: {...fixture.intent, configuration: {choices}}})).options.damage;
  assert.equal((await damage({focus: tag}))?.modifierTotal, 3);
  assert.equal(await damage({focus: "none"}), undefined, "None: no tag, no bonus");
});

test("a self-targeted Action targets its own creature whatever the Player has targeted; a no-target Action targets nobody", async t => {
  const self = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), attack: null, damage: [], targeting: {type: "self"}});
  const built = await foundryActionIntentToStagedOptions({intent: self.intent, senderUserId: "player-a", game: self.game});
  assert.equal(built.ok, true, JSON.stringify(built.reason));
  assert.ok(self.intent.targetRefs?.length, "the Player had the other creature targeted");
  assert.deepEqual(built.options.targets.map(entry => entry.actorRef), [self.sourceActor.uuid]);

  const none = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), attack: null, damage: [], targeting: {type: "none"}});
  const nobody = await foundryActionIntentToStagedOptions({intent: none.intent, senderUserId: "player-a", game: none.game});
  assert.deepEqual(nobody.options.targets, []);
});

test("an aura grants its rules to allies within its radius and to its bearer, but not to enemies or allies further away", async () => {
  const {createFoundryAuras} = await import("../module/adapters/foundry-v14-auras.mjs");
  const {evaluateRuleElement} = await import("../module/helpers/rule-elements.mjs");
  const ward = {schemaVersion: 1, id: "ward", type: "Modifier", data: {domains: ["defense.ac"], value: 1}};
  const aura = {schemaVersion: 1, id: "protection", type: "Aura", data: {radius: 10, affects: "allies", ruleElements: [ward]}};
  assert.equal(evaluateRuleElement(aura).ok, true);
  assert.equal(evaluateRuleElement({...aura, data: {...aura.data, radius: 0}}).ok, false, "a radius is required");
  assert.equal(evaluateRuleElement({...aura, data: {...aura.data, ruleElements: [{schemaVersion: 1, id: "x", type: "Nope"}]}}).ok, false);

  const scene = fakeScene(new FakeSquareGrid(), {id: "aura-scene"});
  const creature = (id, offset, disposition, auras=[]) => {
    const actor = {id, isToken: true, getAuras: () => auras};
    actor.token = fakeTokenDocument({id: `token-${id}`, actor, scene, offset, disposition});
    scene.tokens.push(actor.token);
    return actor;
  };
  const paladin = creature("paladin", {i: 5, j: 5}, 1, evaluateRuleElement(aura).result?.contributions?.auras
    ?? [{id: "protection", radius: 10, affects: "allies", ruleElements: [ward]}]);
  const near = creature("near", {i: 7, j: 5}, 1);
  const far = creature("far", {i: 8, j: 5}, 1);
  const enemy = creature("enemy", {i: 6, j: 5}, -1);
  const auras = createFoundryAuras();
  const granted = actor => auras.ownersFor(actor).flatMap(owner => owner.ruleElements.map(rule => rule.id));
  assert.deepEqual(granted(near), ["ward"], "an ally 10 ft away");
  assert.deepEqual(granted(paladin), ["ward"], "the bearer itself");
  assert.deepEqual(granted(far), [], "an ally 15 ft away");
  assert.deepEqual(granted(enemy), [], "an enemy inside the aura");
  const loner = creature("loner", {i: 15, j: 15}, 0, [{id: "own", radius: 10, affects: "allies", ruleElements: [ward]}]);
  assert.deepEqual(granted(loner), ["ward"], "a neutral bearer itself, though it has no allies");
  const named = (id, more={}) => ({id, radius: 10, affects: "allies", ruleElements: [{...ward, id}], ...more});
  const offMap = {id: "off-map", getAuras: () => [named("mine"), named("foes", {affects: "enemies"}), named("beside", {bearerOnly: true})]};
  assert.deepEqual(granted(offMap), ["mine"], "a bearer with no Token: its own aura, not one that needs another creature");
  // A creature on another plane (planeOf) is out of reach: no aura across it, and no ally by the target across it.
  const ghost = creature("ghost", {i: 6, j: 6}, 1);
  ghost.statuses = new Set(["ethereal"]);
  assert.deepEqual(granted(ghost), [], "an Ethereal ally inside the aura");
  const {allyNearTarget} = await import("../module/adapters/foundry-v14-auras.mjs");
  assert.equal(allyNearTarget(near.token, enemy.token), true, "the paladin stands by the enemy");
  paladin.statuses = new Set(["ethereal"]);
  assert.equal(allyNearTarget(near.token, enemy.token), false, "not once it is Ethereal");
  assert.deepEqual(granted(near), [], "nor does its aura reach the world");
  assert.deepEqual(granted(ghost), ["ward"], "it reaches an Ethereal ally");
});

test("enemies near a creature, by distance: hostile, living, seen by all and on its plane; and a target in the air", async () => {
  const {enemiesWithin, inTheAir} = await import("../module/adapters/foundry-v14-auras.mjs");
  const scene = fakeScene(new FakeSquareGrid(), {id: "near-scene"});
  const place = (id, offset, disposition, more={}) => {
    const token = Object.assign(fakeTokenDocument({id, actor: {id, statuses: new Set(more.statuses ?? [])}, scene, offset, disposition}), more);
    scene.tokens.push(token);
    return token;
  };
  const own = place("own", {i: 5, j: 5}, 1);
  place("beside", {i: 6, j: 5}, -1);
  place("two-off", {i: 7, j: 5}, -1);
  place("friend", {i: 4, j: 5}, 1);
  place("dead", {i: 5, j: 6}, -1, {statuses: ["dead"]});
  place("ethereal", {i: 5, j: 4}, -1, {statuses: ["ethereal"]});
  place("hidden", {i: 6, j: 6}, -1, {hidden: true});
  const near = enemiesWithin(own);
  assert.deepEqual([near[5], near[10], near[60]], [1, 2, 2]);
  assert.deepEqual({...enemiesWithin(null)}[5], 0);
  assert.deepEqual([inTheAir({elevation: 0}), inTheAir({elevation: 20}), inTheAir(null)], [false, true, false]);
});

test("Rage of the Wilds' Wolf: an ally's attack on an enemy within 5 ft of the barbarian has Advantage, not the barbarian's own (Q120 (a))", async () => {
  const {createFoundryAuras, alliesOf} = await import("../module/adapters/foundry-v14-auras.mjs");
  const {evaluateRuleElement, rollModesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const {convertItem} = await import("../scripts/content/dnd5e-to-wildpath.mjs");
  const [eagle] = convertItem({_id: "ragewilds0000002", name: "Rage of the Wilds", type: "feat", img: "icons/svg/walk.svg", effects: [],
    system: {source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: "rage-of-the-wilds", activation: {type: "bonus"}, range: {},
      target: {affects: {}, template: {}}, description: {value: "<p><strong>Eagle.</strong> While your Rage is active, you can take a Bonus "
        + "Action to take both of those actions.</p>"}, activities: {a: {_id: "actEagle", type: "utility", name: "Eagle",
        activation: {type: "bonus", override: false}, range: {override: false}, target: {affects: {}, template: {}}, effects: [],
        consumption: {targets: []}}}}}).items;
  const wolf = eagle.flags.wildpath.choiceFor.choice.options.find(option => option.value === "wolf").effects[0].ruleElements[0];
  const scene = fakeScene(new FakeSquareGrid(), {id: "wolf-scene"});
  const creature = (id, offset, disposition, auras=[]) => {
    const actor = {id, isToken: true, getAuras: () => auras};
    actor.token = fakeTokenDocument({id: `token-${id}`, actor, scene, offset, disposition});
    scene.tokens.push(actor.token);
    return actor;
  };
  const barbarian = creature("barbarian", {i: 5, j: 5}, 1, evaluateRuleElement(wolf).contributions.auras);
  const ally = creature("ally", {i: 9, j: 9}, 1);
  const enemy = creature("enemy", {i: 6, j: 5}, -1);
  const farEnemy = creature("far-enemy", {i: 8, j: 5}, -1);
  const otherEnemy = creature("other-enemy", {i: 7, j: 7}, -1);
  const auras = createFoundryAuras();
  const modes = (attacker, target) => rollModesFromRuleElements(auras.ownersFor(target), {domains: ["attacked"],
    context: {attack: {attackerAllies: alliesOf(attacker.token)}}}).map(entry => entry.mode);
  assert.deepEqual(modes(ally, enemy), ["advantage"], "an ally anywhere, against an enemy beside the barbarian");
  assert.deepEqual(modes(barbarian, enemy), [], "never the barbarian's own attack");
  assert.deepEqual(modes(otherEnemy, enemy), [], "nor an enemy's");
  assert.deepEqual(modes(ally, farEnemy), [], "nor against an enemy 15 ft from the barbarian");
  assert.deepEqual(alliesOf(barbarian.token), ["token-ally"]);
  // A second Wolf barbarian beside the same enemy: each bearer's copy is kept, so each barbarian's attack has the other's
  // Wolf (one copy, the lower Token id's, used to be kept, and the first barbarian lost it).
  const second = creature("barbarian-2", {i: 6, j: 4}, 1, evaluateRuleElement(wolf).contributions.auras);
  assert.deepEqual([modes(barbarian, enemy), modes(second, enemy)], [["advantage"], ["advantage"]], "each by the other's Wolf");
  assert.deepEqual(modes(ally, farEnemy), [], "still not against an enemy 15 ft from both");
});

test("a creature benefits from one copy of the same aura, the most potent, while different auras stack", async () => {
  const {createFoundryAuras} = await import("../module/adapters/foundry-v14-auras.mjs");
  const scene = fakeScene(new FakeSquareGrid(), {id: "aura-copies-scene"});
  const creature = (id, offset, auras=[], disposition=1) => {
    const actor = {id, isToken: true, getAuras: () => auras};
    actor.token = fakeTokenDocument({id: `token-${id}`, actor, scene, offset, disposition});
    scene.tokens.push(actor.token);
    return actor;
  };
  const feature = name => ({type: "ruleElement", ruleElementId: "rule-1", ruleElementType: "Aura", parent: {type: "item", name}});
  const protection = value => ({id: "aura-of-protection", radius: 10, affects: "allies", source: feature("Aura of Protection"),
    ruleElements: [{schemaVersion: 1, id: `protection-${value}`, type: "Modifier", data: {domains: ["save"], value}}]});
  const courage = {id: "aura-of-courage", radius: 10, affects: "allies", source: feature("Aura of Courage"),
    ruleElements: [{schemaVersion: 1, id: "courage", type: "ConditionImmunity", data: {conditions: ["frightened"]}}]};
  // Homebrew built in the sheet: its rule id repeats ("rule-1"), its feature's name does not.
  const warding = {id: "rule-1", radius: 10, affects: "allies", source: feature("Warding Hum"),
    ruleElements: [{schemaVersion: 1, id: "hum", type: "Modifier", data: {domains: ["defense.ac"], value: 1}}]};
  const glow = {id: "rule-1", radius: 10, affects: "allies", source: feature("Soft Glow"),
    ruleElements: [{schemaVersion: 1, id: "glow", type: "Modifier", data: {domains: ["defense.ac"], value: 1}}]};
  const dread = value => ({id: "dread", radius: 10, affects: "enemies", source: feature("Dread Hum"),
    ruleElements: [{schemaVersion: 1, id: `dread${value}`, type: "Modifier", data: {domains: ["save"], value}}]});
  creature("paladin-b", {i: 5, j: 5}, [protection(2), courage, warding]);
  // The higher-id copy comes first in scene.tokens, so only the tie-break, not the order, keeps paladin-a's.
  creature("paladin-c", {i: 6, j: 6}, [protection(4)]);
  creature("paladin-a", {i: 7, j: 5}, [protection(4), glow]);
  creature("fiend-a", {i: 4, j: 5}, [dread(-1)], -1);
  creature("fiend-b", {i: 6, j: 4}, [dread(-3)], -1);
  const ally = creature("ally", {i: 6, j: 5});
  const granted = createFoundryAuras().ownersFor(ally);
  assert.deepEqual(granted.flatMap(owner => owner.ruleElements.map(rule => rule.id)).sort(),
    ["courage", "dread-3", "glow", "hum", "protection-4"],
    "one Aura of Protection, the higher; one enemy aura, the bigger penalty; the different auras all apply");
  assert.equal(granted.find(owner => owner.source.aura === "aura-of-protection").source.bearerTokenId, "token-paladin-a",
    "a tie keeps the lowest bearer Token id");
});

test("a bearerOnly aura grants its bearer alone, only while a creature it affects stands within its radius (Steadfast)", async () => {
  const {createFoundryAuras} = await import("../module/adapters/foundry-v14-auras.mjs");
  const {evaluateRuleElement} = await import("../module/helpers/rule-elements.mjs");
  const brave = {schemaVersion: 1, id: "brave", type: "ConditionImmunity", data: {conditions: ["frightened"]}};
  const rule = {schemaVersion: 1, id: "steadfast", type: "Aura", data: {radius: 30, affects: "allies", bearerOnly: true, ruleElements: [brave]}};
  const [contribution] = evaluateRuleElement(rule).contributions.auras;
  assert.equal(contribution.bearerOnly, true);
  const granted = (others) => {
    const scene = fakeScene(new FakeSquareGrid(), {id: "steadfast-scene"});
    const creature = (id, offset, disposition, auras=[]) => {
      const actor = {id, isToken: true, getAuras: () => auras};
      actor.token = fakeTokenDocument({id: `token-${id}`, actor, scene, offset, disposition});
      scene.tokens.push(actor.token);
      return actor;
    };
    const bearer = creature("bearer", {i: 5, j: 5}, 1, [contribution]);
    const placed = others.map(([id, offset, disposition]) => creature(id, offset, disposition));
    const auras = createFoundryAuras();
    const of = actor => auras.ownersFor(actor).flatMap(owner => owner.ruleElements.map(entry => entry.id));
    return [of(bearer), ...placed.map(of)];
  };
  assert.deepEqual(granted([["ally", {i: 7, j: 5}, 1]]), [["brave"], []], "an ally 10 ft away: the bearer only");
  assert.deepEqual(granted([]), [[]], "alone");
  assert.deepEqual(granted([["enemy", {i: 6, j: 5}, -1]]), [[], []], "only an enemy near");
  assert.deepEqual(granted([["far", {i: 12, j: 5}, 1]]), [[], []], "an ally 35 ft away");
});

test("a creature's conditions from another are the effects naming it, its Tokens or its Items as their source", () => {
  const charmer = {uuid: "Actor.charmer", id: "charmer"};
  const token = {uuid: "Scene.s.Token.t", id: "t", parent: {id: "s"}, actorLink: true, actorId: "charmer", actor: charmer};
  const game = {scenes: [{tokens: [token]}]};
  const effect = (statuses, flags={}, origin=null) => ({statuses: new Set(statuses), flags, origin});
  const holder = {effects: [
    effect(["charmed"], {wildpath: {conditionEffect: {sourceRef: "uuid:Actor.charmer.Item.gaze"}}}),
    effect(["grappled"], {wildpath: {conditionEffect: {sourceRef: "token:t"}}}),
    effect(["prone"], {}, "Actor.charmerling.Item.x"),
    effect(["frightened"], {}, "Actor.other.Item.roar")
  ]};
  assert.deepEqual(conditionsFrom(holder, charmer, game), {charmed: true, grappled: true});
  assert.deepEqual(conditionsFrom(holder, null, game), {});
});

test("the odds of an attack and of a save use the authority's own numbers, and show only to those who may see them", () => {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-odds"});
  const attacker = withConditions(fakeActor("odds-source", {system: actorSystem(),
    statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}));
  const target = withConditions(fakeActor("odds-target", {system: targetActorSystem(20, 20, {ac: 14}),
    statistics: {"save.might": runtimeStatistic("save.might", 3)}}), "prone");
  const sourceToken = fakeTokenDocument({id: "odds-source", actor: attacker, scene, offset: {i: 0, j: 0}});
  const targetToken = {...fakeTokenDocument({id: "odds-target", actor: target, scene, offset: {i: 1, j: 0}}), name: "Goblin"};
  attacker.tokens = [sourceToken];
  target.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];
  const game = fakeGame({actors: [attacker, target], scenes: [scene]});
  const odds = (definition, user={isGM: true}) => foundryActionOdds({actor: attacker, action: actionItem(definition, attacker),
    sourceToken, targetTokens: [targetToken], user, game});

  const [hit] = odds(meleeStrikeDefinition());
  assert.deepEqual([hit.kind, hit.modifier, hit.defense, hit.rollMode], ["attack", 4, 14, "advantage"], "Prone within 5 ft: advantage");
  assert.equal(hit.chance.toFixed(4), "0.7975", "+4 against AC 14 is 55%, with advantage 79.75%");
  // Its Half cover raises the AC shown, as the attack is judged; the attack's own modifier is unchanged.
  target.statuses = new Set(["coverHalf"]);
  const [covered] = odds(meleeStrikeDefinition());
  assert.deepEqual([covered.modifier, covered.defense, covered.chance.toFixed(4)], [4, 16, "0.6975"], "+4 against AC 16: 45%, 69.75%");
  delete target.statuses;
  const [save] = odds(fortitudeBlast("might"));
  assert.deepEqual([save.kind, save.dc, save.modifier, save.chance.toFixed(2)], ["save", 13, 3, "0.45"], "+3 against DC 13 fails 45%");
  // Its caster's bonus to the spell's DC (Innate Sorcery, a Robe of the Archmagi) counts as the save's does.
  const casters = attacker.getStatistic;
  attacker.getStatistic = function(domains, ...rest) {
    return [domains].flat().includes("dc.spell") ? runtimeStatistic("dc.spell", 2) : casters?.call(this, domains, ...rest);
  };
  const spell = fortitudeBlast("might");
  spell.tags = [...(spell.tags ?? []), "spell"];
  assert.deepEqual(odds(spell).map(entry => [entry.dc, entry.chance.toFixed(2)]), [[15, "0.55"]]);
  if ( casters ) attacker.getStatistic = casters;
  else delete attacker.getStatistic;
  // A save it chooses (Grapple's Might or Agility) is the one it would take.
  const choice = fortitudeBlast("might");
  choice.save.abilities = ["might", "agility"];
  const own = target.getStatistic;
  target.getStatistic = function(domains, ...rest) {
    const asked = [domains].flat();
    if ( asked.includes("save.agility") ) return runtimeStatistic("save.agility", 6);
    return asked.includes("attacked") ? runtimeStatistic("attacked", 5) : own.call(this, domains, ...rest);
  };
  assert.deepEqual(odds(choice).map(entry => [entry.ability, entry.modifier]), [["agility", 6]]);
  // Its own Modifier on attacks against it (Sundering Blow's +5) counts as the roll's does.
  assert.equal(odds(meleeStrikeDefinition())[0].modifier, 9);
  target.getStatistic = own;
  withConditions(target, "stunned");
  assert.deepEqual(odds(fortitudeBlast("might")).map(entry => [entry.automatic, entry.chance]), [[true, 1]]);

  assert.deepEqual(odds(meleeStrikeDefinition(), {isGM: false}), [], "players see no odds by default");
  target.effects = [{statuses: new Set(), flags: {wildpath: {conditionEffect: {sourceRef: `actor:${attacker.id}`}}},
    system: {ruleElements: [{schemaVersion: 1, id: "sized-up", type: "Reveal", data: {details: ["defenses"]}}]}}];
  assert.equal(odds(meleeStrikeDefinition(), {isGM: false}).length, 1, "unless the target reveals its defenses to the attacker");
  game.settings = {get: (scope, key) => key === "playersSeeOdds"};
  target.effects = [];
  assert.equal(odds(meleeStrikeDefinition(), {isGM: false}).length, 1, "or the house rule shows odds to players");
  // A target the GM hid, or one out of the player's sight, stays targeted in Foundry: no odds of it reach the player.
  for ( const unseen of [{hidden: true}, {object: {visible: false}}] ) {
    const hiddenOdds = user => foundryActionOdds({actor: attacker, action: actionItem(meleeStrikeDefinition(), attacker),
      sourceToken, targetTokens: [{...targetToken, ...unseen}], user, game});
    assert.deepEqual(hiddenOdds({isGM: false}), [], JSON.stringify(unseen));
    assert.equal(hiddenOdds({isGM: true}).length, 1, `the GM still sees ${JSON.stringify(unseen)}`);
  }
});

test("the odds name what gives each Advantage and Disadvantage, but never a creature the player is not shown", () => {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-reasons"});
  const attacker = fakeActor("reasons-source", {system: actorSystem(), statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}});
  const target = fakeActor("reasons-target", {system: targetActorSystem(20, 20, {ac: 14}),
    statistics: {"save.might": runtimeStatistic("save.might", 0)}});
  const bearer = fakeActor("reasons-bearer", {system: actorSystem()});
  const rule = (id, domain, mode) => ({schemaVersion: 1, id, type: "RollMode", data: {domains: [domain], mode}});
  const owners = [{ruleElements: [rule("reckless.rule", "attack", "advantage"), rule("reckless.again", "attack", "advantage")], source: {name: "Reckless Attack"}},
    {ruleElements: [rule("dread.rule", "attack", "disadvantage")], source: {parent: {name: "Dread Aura"}, aura: "dread", bearerTokenId: "reasons-bearer"}}];
  attacker.getRollModes = (domains, {context={}}={}) => rollModesFromRuleElements(owners, {domains, context});
  const tokens = [[attacker, "reasons-source", 0], [target, "reasons-target", 1], [bearer, "reasons-bearer", 5]].map(([actor, id, i]) => {
    actor.tokens = [fakeTokenDocument({id, actor, scene, offset: {i, j: 0}})];
    return actor.tokens[0];
  });
  scene.tokens = tokens;
  const game = fakeGame({actors: [attacker, target, bearer], scenes: [scene]});
  game.settings = {get: (scope, key) => key === "playersSeeOdds"};
  const reasons = (isGM, definition=meleeStrikeDefinition()) => foundryActionOdds({actor: attacker, action: actionItem(definition, attacker),
    sourceToken: tokens[0], targetTokens: [tokens[1]], user: {isGM}, game})[0].reasons;
  const named = [{mode: "advantage", name: "Reckless Attack"}, {mode: "disadvantage", name: "Dread Aura"}];
  assert.deepEqual(reasons(false), named, "each source once, though two of its rules say so");
  const secret = [named[0], {mode: "disadvantage", name: "WILDPATH.REASONS.Unseen"}];
  for ( const unseen of [{hidden: true}, {hidden: false, object: {visible: false}}] ) {
    Object.assign(tokens[2], unseen);
    assert.deepEqual(reasons(false), secret, JSON.stringify(unseen));
    assert.deepEqual(reasons(true), named, "the GM is told");
  }
  scene.tokens = tokens.slice(0, 2);
  assert.deepEqual(reasons(false), secret, "nor one that can't be found");
  // A save that needs no roll has no reasons.
  withConditions(target, "stunned");
  assert.deepEqual(reasons(true, fortitudeBlast("might")), []);
});

test("the odds of a ranged attack show close combat's Disadvantage, but never of a foe the player may not be told of", () => {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-close-odds"});
  const attacker = withConditions(fakeActor("close-source", {system: actorSystem(),
    statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}), [CLOSE_COMBAT]);
  const target = withConditions(fakeActor("close-target", {system: targetActorSystem(20, 20, {ac: 14})}));
  const foe = withConditions(fakeActor("close-foe", {system: actorSystem()}));
  const sourceToken = fakeTokenDocument({id: "close-source", actor: attacker, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "close-target", actor: target, scene, offset: {i: 3, j: 0}});
  const foeToken = fakeTokenDocument({id: "close-foe", actor: foe, scene, offset: {i: 0, j: 1}, disposition: 1});
  attacker.tokens = [sourceToken];
  target.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken, foeToken];
  const game = fakeGame({actors: [attacker, target, foe], scenes: [scene]});
  game.settings = {get: (scope, key) => key === "playersSeeOdds"};
  const shot = {...meleeStrikeDefinition(), id: "action:runtime-close-odds", attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"},
    range: {type: "ranged", normal: {value: 80, unit: "ft"}}, tags: ["weapon"]};
  const mode = isGM => foundryActionOdds({actor: attacker, action: actionItem(shot, attacker), sourceToken, targetTokens: [targetToken],
    user: {isGM}, game})[0].rollMode;
  assert.deepEqual([mode(true), mode(false)], ["disadvantage", "disadvantage"], "a hostile creature beside the attacker");
  foeToken.hidden = true;
  assert.deepEqual([mode(true), mode(false)], ["disadvantage", "normal"], "a GM-hidden one: the GM sees it, the player learns nothing");
  foeToken.hidden = false;
  foeToken.object = {visible: false};
  assert.equal(mode(false), "normal", "nor of one out of the player's sight");
});

test("a save's own Advantage while its target fights the caster's side (Charm Person): the target loop and the odds agree", async () => {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-fighting"});
  const caster = withConditions(fakeActor("fighting-source", {system: actorSystem()}));
  const target = withConditions(fakeActor("fighting-target", {system: targetActorSystem(20, 20, {ac: 14}),
    statistics: {"save.wits": runtimeStatistic("save.wits", 0)}}));
  const sourceToken = fakeTokenDocument({id: "fighting-source", actor: caster, scene, offset: {i: 0, j: 0}, disposition: 1});
  const targetToken = fakeTokenDocument({id: "fighting-target", actor: target, scene, offset: {i: 1, j: 0}});
  caster.tokens = [sourceToken];
  target.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  const game = fakeGame({actors: [caster, target], scenes: [scene]});
  const charm = {...fortitudeBlast("wits"), id: "action:runtime-charm", save: {ability: "wits", dc: {value: 13}, rollModes: [{schemaVersion: 1,
    id: "fighting-advantage", type: "RollMode", data: {domains: ["save"], mode: "advantage"}, predicate: {equals: {path: "save.fighting", value: true}}}]}};
  const action = actionItem(charm, caster);
  const modes = async () => {
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: {actorRef: caster.uuid,
      actionRef: action.uuid, targetRefs: [{actorRef: target.uuid, tokenId: targetToken.id, sceneId: scene.id}]}});
    assert.equal(resolved.ok, true, resolved.reason);
    const planned = await planStagedActionResolution(resolved.options);
    return [planned.state.rollRequests[0].rollMode,
      foundryActionOdds({actor: caster, action, sourceToken, targetTokens: [targetToken], user: {isGM: true}, game})[0].rollMode];
  };
  assert.deepEqual(await modes(), ["normal", "normal"], "no combat");
  const fight = {started: true, round: 1, turn: 0, id: "fight", combatants: [{tokenId: "fighting-target", sceneId: scene.id}]};
  game.combats = [fight];
  assert.deepEqual(await modes(), ["advantage", "advantage"], "a Combatant of a started combat, hostile to the caster");
  // The authority's viewed combat is another Scene's: the saver's own combat still counts.
  game.combat = {started: true, round: 1, turn: 0, id: "elsewhere", combatants: []};
  game.combats = [game.combat, fight];
  assert.deepEqual(await modes(), ["advantage", "advantage"], "its own combat, not the viewed one");
  sourceToken.disposition = -1;
  assert.deepEqual(await modes(), ["normal", "normal"], "on the caster's side");
  sourceToken.disposition = 1;
  fight.combatants = [{tokenId: "fighting-target", sceneId: "another-scene"}];
  assert.deepEqual(await modes(), ["normal", "normal"], "a same-id Token of another Scene");
  fight.combatants = [];
  assert.deepEqual(await modes(), ["normal", "normal"], "not in the combat");
  fight.combatants = [{tokenId: "fighting-target", sceneId: scene.id}];
  fight.started = false;
  assert.deepEqual(await modes(), ["normal", "normal"], "the combat not started");
});

test("a save's own outcomes by its saver's creature type (save.rollOutcomes, the Vrock's \"demons succeed automatically\"): the target loop, the choice of save and the odds agree", async () => {
  const {bestSaveAbility} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-screech"});
  const vrock = withConditions(fakeActor("screech-source", {system: actorSystem()}));
  const target = withConditions(fakeActor("screech-target", {system: targetActorSystem(20, 20, {ac: 14}),
    statistics: {"save.fortitude": runtimeStatistic("save.fortitude", 0)}}));
  const sourceToken = fakeTokenDocument({id: "screech-source", actor: vrock, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "screech-target", actor: target, scene, offset: {i: 1, j: 0}});
  vrock.tokens = [sourceToken];
  target.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  const game = fakeGame({actors: [vrock, target], scenes: [scene]});
  const demons = domains => [{schemaVersion: 1, id: "demons-succeed", type: "RollOutcome", data: {domains, outcome: "automatic-success"},
    predicate: {equals: {path: "save.saverSubtype", value: "demon"}}}];
  const screech = {...fortitudeBlast("fortitude"), id: "action:runtime-screech", save: {ability: "fortitude", dc: {value: 15}, rollOutcomes: demons(["save"])}};
  const action = actionItem(screech, vrock);
  const judged = async () => {
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: {actorRef: vrock.uuid,
      actionRef: action.uuid, targetRefs: [{actorRef: target.uuid, tokenId: targetToken.id, sceneId: scene.id}]}});
    assert.equal(resolved.ok, true, resolved.reason);
    const planned = planStagedActionResolution({...resolved.options, save: {...resolved.options.save, roll: {total: 1, natural: 1, die: 1}}});
    const odds = foundryActionOdds({actor: vrock, action, sourceToken, targetTokens: [targetToken], user: {isGM: true}, game})[0];
    return [planned.state.results.saveResolution.results[0].success, odds.automatic, odds.chance];
  };
  target.system.details = {type: "fiend", subtype: ""};
  assert.deepEqual(await judged(), [false, false, 0.7], "another fiend rolls: +0 against DC 15 fails 70%");
  target.system.details = {type: "fiend", subtype: "demon"};
  assert.deepEqual(await judged(), [true, true, 0], "a demon succeeds unrolled, and its odds say so");
  // A choice of saves (Grapple's): the one the Action's outcome passes.
  const choice = {save: {abilities: ["might", "agility"], dc: {value: 13}, rollOutcomes: demons(["save.agility"])}};
  assert.equal(bestSaveAbility({definition: choice, targetActor: target, saverToken: targetToken, actor: vrock, sourceToken, game}), "agility");
  target.system.details = {type: "fiend", subtype: ""};
  assert.equal(bestSaveAbility({definition: choice, targetActor: target, saverToken: targetToken, actor: vrock, sourceToken, game}), "might",
    "another fiend: equal odds keep the first");
});

test("a common action is built by the authority from its id: a client names it, never supplies its rules", async () => {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-common"});
  const hero = fakeActor("common-hero", {system: {...actorSystem(), abilities: {might: {value: 16}}, details: {level: 5}},
    statistics: {}});
  const ogre = fakeActor("common-ogre", {system: targetActorSystem(20, 20, {ac: 11})});
  const heroToken = fakeTokenDocument({id: "common-hero", actor: hero, scene, offset: {i: 0, j: 0}});
  const ogreToken = fakeTokenDocument({id: "common-ogre", actor: ogre, scene, offset: {i: 1, j: 0}});
  hero.tokens = [heroToken];
  ogre.tokens = [ogreToken];
  scene.tokens = [heroToken, ogreToken];
  const game = {...fakeGame({actors: [hero, ogre], scenes: [scene]}), i18n: {localize: key => `loc:${key}`}};
  const intent = ref => ({actorRef: hero.uuid, actionRef: ref, targetRefs: [{actorRef: ogre.uuid, tokenId: ogreToken.id, sceneId: scene.id}]});
  const shove = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: intent("common:shove")});
  assert.equal(shove.ok, true, shove.reason);
  assert.equal(shove.options.action.name, "loc:WILDPATH.COMMON.Shove");
  const planned = await planStagedActionResolution(shove.options);
  assert.equal(planned.state.rollRequests[0].type, "saving-throw");
  assert.equal(planned.state.rollRequests[0].dc.value, 14, "8 + Might +3 + proficiency +3");
  const unknown = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: intent("common:fireball")});
  assert.equal(unknown.ok, false, "only the system's own common actions exist");

  // Free: built from its first declared target's hold; refused while that creature has no hold another may free it from.
  assert.equal((await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: intent("common:free")})).ok, false,
    "no hold to free it from");
  ogre.effects = [{id: "net", statuses: new Set(["restrained"]), system: {type: "restrained"},
    flags: {wildpath: {conditionEffect: {metadata: {escapeDC: 10, escapeByOthers: true}}}}}];
  // Charmed by the netted ogre: freeing it only takes a condition off it, which is not harmful.
  hero.effects = [{id: "charm", statuses: new Set(["charmed"]), flags: {wildpath: {conditionEffect: {sourceRef: `uuid:${ogre.uuid}`}}}}];
  const free = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: intent("common:free")});
  assert.equal(free.ok, true, free.reason);
  assert.equal(free.options.action.system.definition.check.dc.value, 10);
  assert.equal(free.options.targetActors[free.options.targets[0].actorRef], ogre, "endEffectsWhenEscaped's held creature");
  const shoved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: intent("common:shove")});
  assert.equal(shoved.ok, false, "a Shove of its charmer is still harmful");

  // Two nets from two hunters (Q19): the helper frees it from the harder net alone, with no choice (Q19 (a)).
  ogre.effects = [...ogre.effects, {id: "net-2", statuses: new Set(["restrained"]), system: {type: "restrained"},
    flags: {wildpath: {conditionEffect: {sourceRef: "uuid:Actor.other-hunter", metadata: {escapeDC: 13, escapeByOthers: true}}}}}];
  const twoNets = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: intent("common:free")});
  assert.equal(twoNets.ok, true, twoNets.reason);
  const twoNetsState = (await planStagedActionResolution(twoNets.options)).state;
  assert.equal(twoNetsState.rollRequests.find(request => request.type === "skill-check")?.dc?.value, 13, "the harder net's DC");
});

test("a reaction's attack rolls with the same advantage as any attack: a Prone attacker within 5 ft is easier to hit", async t => {
  const {sourceActor, gm, player, intent, gmRollRequests} = counterattackFixture(t, {decision: "use"});
  withConditions(sourceActor, "prone");
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  const counter = gmRollRequests.find(request => request.type === "attack");
  assert.equal(counter.rollMode, "advantage");
});

test("a Blessed attacker rolls 1d20 + 1d4 + its bonus, and a Baned target's save subtracts its 1d4", async () => {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-bless"});
  const blessed = {...runtimeStatistic("attack.weapon", 4), dice: [{id: "bless", label: "Bless", number: 1, faces: 4, sign: 1}]};
  const baned = {...runtimeStatistic("save.might", 3), dice: [{id: "bane", label: "Bane", number: 1, faces: 4, sign: -1}]};
  const sourceActor = withConditions(fakeActor("bless-source", {system: actorSystem(), statistics: {"attack.weapon": blessed}}));
  const targetActor = withConditions(fakeActor("bless-target", {system: targetActorSystem(20, 20, {ac: 14}), statistics: {"save.might": baned}}));
  const sourceToken = fakeTokenDocument({id: "bless-source", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "bless-target", actor: targetActor, scene, offset: {i: 1, j: 0}});
  sourceActor.tokens = [sourceToken];
  targetActor.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];
  const game = fakeGame({actors: [sourceActor, targetActor], scenes: [scene]});
  const first = async definition => {
    const action = actionItem(definition, sourceActor);
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: {actorRef: sourceActor.uuid,
      actionRef: action.uuid, targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]}});
    assert.equal(resolved.ok, true, resolved.reason);
    return (await planStagedActionResolution(resolved.options)).state.rollRequests[0];
  };
  const attack = await first(meleeStrikeDefinition());
  assert.equal(rollFormulaForRequest(attack).formula, "1d20 + 1d4 + 4");
  assert.equal(attack.expected.modifierTotal, null, "the total is no longer the d20 plus a known modifier");
  const save = await first(fortitudeBlast("might"));
  assert.equal(rollFormulaForRequest(save).formula, "1d20 - 1d4 + 3");
});

test("a reaction to taking damage (Hellish Rebuke) is offered once the damage is planned, and strikes whoever dealt it", async t => {
  const {sourceActor, targetActor, player, offers, intent} = counterattackFixture(t, {event: "damage.applied"});
  const declared = await player.declareActionIntent(intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(offers.length, 1, "offered to the damaged creature's controller");
  assert.equal(offers[0].payload.candidates[0].event?.type ?? "damage.applied", "damage.applied");
  assert.equal(sourceActor.system.resources.health.value, 17, "the reaction hit the attacker for 3");
  assert.equal(targetActor.system.resources.health.value, 24, "and the Action's own damage still lands");
});

// As a committed Incapacitated would: a free reaction of its own is still offered.
for ( const [health, offered, free, extra] of [[6, false, false], [7, true, false], [6, true, true], [6, false, false, true], [7, true, false, true]] ) test(`a creature the same Action drops to 0 Hit Points is not asked for a reaction to its damage (${health} Hit Points before a 6${free ? ", a free reaction" : ""}${extra ? ", an extra Reaction" : ""})`, async t => {
  const {sourceActor, targetActor, targetSource, player, offers, intent} = counterattackFixture(t, {event: "damage.applied"});
  for ( const system of [targetSource, targetActor.system] ) system.resources.health.value = health;
  if ( free ) targetActor.items[0].system.definition.costs = {allOf: []};
  if ( extra ) for ( const system of [targetSource, targetActor.system] ) {
    system.resources.reaction.value = 0;
    system.pools = [{id: "extra-reaction", label: "Extra", value: 1, max: 1, pays: ["reaction"]}];
  }
  const declared = await player.declareActionIntent(intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(offers.length, offered ? 1 : 0);
  assert.equal(sourceActor.system.resources.health.value, offered ? 17 : 20, "its counterattack lands only while it stays up");
  assert.equal(targetActor.system.resources.health.value, health - 6, "the Action's own damage lands either way");
});

/** A hand-written reaction spell with a save (Hellish Rebuke's shape): 10 Fire, half on a success against DC 13. */
function reactionSaveSpell(ability, extra={}) {
  return {id: "rebuke", type: "action", name: "Hellish Rebuke", system: {active: true, definition: {schemaVersion: 1,
    id: "action:hellish-rebuke", label: "Hellish Rebuke", tags: ["spell"], costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability, dc: {value: 13}}, ...extra,
    damage: [{id: "flames", expression: {type: "constant", value: 10}, damageType: "fire", provenance: "spell-base",
      saveOutcomePolicy: {success: "half", failure: "full"}}]},
  ruleElements: [{schemaVersion: 1, id: "rebuke", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
    match: {phase: "interrupt", targetTokenId: "{self}", notSourceTokenId: "{self}"}}}]}};
}

/** `actor`'s save bonus on `domain` (and its other statistics as before). */
function withSaveBonus(actor, domain, value) {
  const statistic = actor.getStatistic;
  actor.getStatistic = (domains, options) => ([domains].flat().includes(domain) ? runtimeStatistic(domain, value)
    : statistic.call(actor, domains, options));
}

test("a reaction's save is prepared for its target (Hellish Rebuke): the attacker's Dexterity bonus and Disadvantage reach its roll, the caster's spell DC bonus its DC", async t => {
  // The attack's 18 (22), then the save's 9: 14 with its +5, a failure only against the caster's DC 15. The attacker's
  // player rolls it, not the GM whose creature (the attack's target) casts it.
  const {sourceActor, targetActor, gm, player, offers, intent, playerRollRequests, gmRollRequests} = counterattackFixture(t, {
    holderItems: [reactionSaveSpell("agility")], queue: [{natural: 18, total: 22}, {natural: 9, total: 14}]});
  withSaveBonus(sourceActor, "save.agility", 5);
  sourceActor.getRollModes = domains => (domains.includes("save.agility") ? [{id: "slowed", mode: "disadvantage"}] : []);
  withSaveBonus(targetActor, "dc.spell", 2);
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "offered to the damaged creature's controller");
  assert.equal(gmRollRequests.some(request => request.type === "saving-throw"), false, "the GM rolls no save");
  const save = playerRollRequests.find(request => request.type === "saving-throw");
  assert.deepEqual([save?.source?.tokenId, save?.expected?.modifierTotal, save?.rollMode], ["source-token", 5, "disadvantage"]);
  assert.equal(sourceActor.system.resources.health.value, 10, "14 fails against 13 + 2: the full 10");
});

test("a reaction spell is offered once for each slot it can use, and the slot picked with it is not asked for again", async t => {
  const slot = {configuration: [{id: "spell-slot", type: "resource", label: "Spell slot", required: true,
    cost: {anyOf: [[{capability: "spell-slot.1", amount: 1}], [{capability: "spell-slot.2", amount: 1}], [{capability: "spell-slot.3", amount: 1}]]},
    levelByResourceId: {"spell-slot.1": 1, "spell-slot.2": 2, "spell-slot.3": 3}, effects: []}]};
  const cast = async decision => {
    const fixture = counterattackFixture(t, {holderItems: [reactionSaveSpell("agility", slot)], decision});
    for ( const system of [fixture.targetActor.system, fixture.targetSource] ) system.pools = [1, 2, 3].map(level =>
      ({id: `spell-slot.${level}`, label: `Level ${level} slots`, value: level === 3 ? 0 : 1, max: 1}));
    const declared = await fixture.player.declareActionIntent(fixture.intent);
    assert.equal(declared.ok, true, JSON.stringify(declared).slice(0, 1500));
    return {...fixture, pools: fixture.targetActor.system.pools.map(pool => pool.value)};
  };
  const second = await cast("option-1");
  assert.deepEqual(second.offers[0].payload.options.map(option => [option.value.decision, option.metadata.slot?.label ?? null]),
    [["use", "Level 1 slots"], ["use", "Level 2 slots"], ["decline", null]], "no spent slot");
  assert.deepEqual([second.pools, second.asked.length], [[1, 0, 0], 0], "the slot picked, no question");
  assert.ok(second.sourceActor.system.resources.health.value < 20, "and it strikes");
  // An answer that names no slot (the Always setting) is still asked for it.
  assert.equal((await cast("use")).asked.length, 1);
});

test("a save is prepared again once an option changes it (set-save rollModes): a reaction's, and an Action's", async t => {
  const spell = reactionSaveSpell("agility", {configuration: [{id: "grip", type: "option", label: "Grip", required: true, defaultValue: "tight",
    options: [{id: "tight", value: "tight", label: "Tight", effects: [{type: "set-save", key: "rollModes",
      value: [{id: "tight", type: "RollMode", data: {domains: ["save"], mode: "disadvantage"}}]}]}]}]});
  const {gm, player, intent, playerRollRequests, sourceActor} = counterattackFixture(t, {holderItems: [spell],
    queue: [{natural: 18, total: 22}, {natural: 9, total: 14}]});
  withSaveBonus(sourceActor, "save.agility", 5);
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  const save = playerRollRequests.find(request => request.type === "saving-throw");
  assert.deepEqual([save?.rollMode, save?.expected?.modifierTotal], ["disadvantage", 5]);

  const definition = {...spell.system.definition, costs: {allOf: []}};
  const {state} = await plannedWithConditions(definition, {configuration: {choices: {grip: "tight"}}, services: true,
    prepareTarget: actor => withSaveBonus(actor, "save.agility", 3)});
  const request = state.pendingRequests[0]?.payload?.rollRequest;
  assert.deepEqual([request?.rollMode, request?.expected?.modifierTotal], ["disadvantage", 3], "its own, as its user chose before using it");
});

test("an option that changes a save's ability leaves nothing of the first ability's (Evasion, a situation asked)", async () => {
  const rules = [{schemaVersion: 1, id: "evasion", type: "RollOutcome", data: {domains: ["save.agility"], outcome: "evasion"}}];
  const definition = {...fortitudeBlast("agility"), id: "action:runtime-turned-burst", damage: [{id: "burst", expression: {type: "constant", value: 10},
    damageType: "fire", provenance: "spell-base", saveOutcomePolicy: {success: "half", failure: "full"}}],
  configuration: [{id: "kind", type: "option", label: "Kind", required: true, options: [{id: "mind", value: "mind", label: "Mind",
    effects: [{type: "set-save", key: "ability", value: "wits"}]}]}]};
  const asks = domain => actor => { actor.getSituations = domains => (domains.includes(domain) ? ["In the dark"] : []); };
  const planned = (domain, saveRoll=null) => plannedWithConditions(definition, {target: [rules], configuration: {choices: {kind: "mind"}},
    services: true, prepareTarget: asks(domain), saveRoll});
  const {state} = await planned("none", {total: 15, natural: 15, die: 15});
  assert.equal(state.results.damageResolution?.results[0].total, 5, "Evasion is for Agility saves");
  const asked = async domain => Object.values((await planned(domain)).state.input.save.situationsByTarget ?? {}).flat();
  assert.deepEqual([await asked("save.agility"), await asked("save.wits")], [[], ["In the dark"]]);
});

test("addConcentrationHolders keeps an ambiguous base-Actor key dropped, across a second pass over a filled map (a reaction child's)", async () => {
  const {addConcentrationHolders} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  // Two unlinked Goblins: one base Actor id X, each its own synthetic uuid.
  const g1 = {id: "X", uuid: "Scene.s.Token.g1.Actor.X"};
  const g2 = {id: "X", uuid: "Scene.s.Token.g2.Actor.X"};
  const targetActors = {};
  addConcentrationHolders(targetActors, {holders: [g2]});
  assert.equal(targetActors["actor:X"], g2);
  // The child's pass sees both: neither copy may own the base-Actor keys afterwards.
  addConcentrationHolders(targetActors, {holders: [g1, g2]});
  assert.equal("actor:X" in targetActors, false);
  assert.equal("X" in targetActors, false);
  assert.equal(targetActors[g1.uuid], g1);
  assert.equal(targetActors[g2.uuid], g2);
  // Three copies in one pass: the third does not re-add the key the second dropped.
  const g3 = {id: "X", uuid: "Scene.s.Token.g3.Actor.X"};
  const once = {};
  addConcentrationHolders(once, {holders: [g1, g2, g3]});
  assert.equal("actor:X" in once, false);
  assert.equal(once[g3.uuid], g3);
});

test("a reaction's damage makes its concentrating target's Concentration check (Hellish Rebuke, a Riposte): a failure ends what it sustains, cast from this Token or one since deleted", async t => {
  const {endFailedConcentration} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  // The attack's 18 (22), then the rebuke's save (a failed 9: 10 Fire) or none (the riposte's 3), then the attacker's check.
  for ( const [spell, roll, kept, cast="source-token"] of [[true, 2, false], [true, 15, true], [false, 2, false], [true, 2, false, "old-token"]] ) {
    const fixture = counterattackFixture(t, {afterChild: event => endFailedConcentration(event, {
      game: {actors: [...fixture.game.actors.values()], scenes: [...fixture.game.scenes.values()]},
      fromUuid: async uuid => (uuid === fixture.sourceActor.uuid) ? fixture.sourceActor : null}),
    ...(spell ? {holderItems: [reactionSaveSpell("agility")]} : {}),
      queue: [{natural: 18, total: 22}, ...(spell ? [{natural: 9, total: 9}] : []), {natural: roll, total: roll}]});
    const {sourceActor, gm, player, intent, playerRollRequests, game} = fixture;
    // A creature off the Scene holds the condition the attacker concentrates on (its Hold Person): only the check's commit
    // reaches it.
    const held = fakeActor("held", {system: targetActorSystem(), owners: []});
    const paralyzed = {id: "paralyzed", type: "condition", name: "Paralyzed", system: {type: "paralyzed", level: null},
      flags: {wildpath: {conditionEffect: {conditionId: "paralyzed", sourceRef: "token:source-token",
        concentration: {required: true, sourceRef: `token:${cast}`, originRef: `uuid:${sourceActor.uuid}.Item.hold`, breakRemovesEffect: true}}}}};
    // Its lasting area's marker, which no condition's commit reads.
    const marker = {id: "marker", uuid: "Effect.marker", flags: {wildpath: {areaRegion: {}, conditionEffect: {concentration: {sourceRef: `token:${cast}`}}}}};
    sourceActor.effects = [marker];
    sourceActor.deleteEmbeddedDocuments = async (_type, ids) => { sourceActor.effects = sourceActor.effects.filter(effect => !ids.includes(effect.id)); };
    held.effects = [{...paralyzed, parent: held, toObject: () => structuredClone(paralyzed)}];
    game.actors.set(held.id, held);
    const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    assert.equal(sourceActor.system.resources.health.value, spell ? 10 : 17, "the reaction's damage landed");
    assert.equal(playerRollRequests.filter(request => request.metadata?.rollKind === "concentration").length, 1,
      "the attacker's player rolls its check");
    assert.equal(held.effects.length, kept ? 1 : 0, kept ? "a 15 keeps it" : "a 2 against DC 10 ends it");
    assert.equal(sourceActor.effects.length, kept ? 1 : 0, "its marker with it");
  }
});

test("a spell's effect row with its own repeated save DC expression gets its caster's spell save DC bonus, though the spell has no save", async () => {
  const seared = rowDC => ({schemaVersion: 1, id: "action:seared", label: "Seared", costs: {allOf: []}, tags: ["spell"],
    targeting: {type: "single", required: true, count: 1}, effects: [{id: "effect-1", type: "condition", conditionId: "frightened",
      metadata: {repeatSave: {timing: "turnStart", ability: "fortitude", dc: rowDC}}}]});
  const landedDC = async (definition, bonus) => (await plannedWithConditions(definition, {prepareSource: actor => withSaveBonus(actor, "dc.spell", bonus)}))
    .state.mutationPlans.find(entry => entry.type === "conditionEffect")?.metadata?.repeatSave?.dc;
  const thirteen = {valueExpression: {type: "constant", value: 13}};
  assert.equal(await landedDC(seared(thirteen), 2), 15, "13 + the Robe of the Archmagi's 2");
  assert.equal(await landedDC({...seared(thirteen), tags: []}, 2), 13, "not a spell: no spell save DC bonus");
  assert.equal(await landedDC(seared(11), 2), 11, "a fixed DC is not raised");
});

test("the save an effect gives or answers with keeps the DC of its cast, its caster's spell save DC bonus and all", async () => {
  const save = {ability: "agility", dc: {fromSource: true, valueExpression: {type: "constant", value: 13}}};
  const carried = {schemaVersion: 1, id: "action:carried", label: "Carried", costs: {allOf: []}, save};
  const spell = {schemaVersion: 1, id: "action:breath", label: "Breath", costs: {allOf: []}, tags: ["spell"],
    targeting: {type: "single", required: true, count: 1}, effects: [{id: "breath", type: "effect", name: "Breath",
      grantedActions: [{name: "Exhale", type: "action", system: {definition: carried}}],
      ruleElements: [{schemaVersion: 1, id: "ward", type: "Trigger", data: {kind: "reaction", event: "action.declared", action: carried}}]}]};
  const landed = async (definition, bonus) => {
    const {state} = await plannedWithConditions(definition, {prepareSource: actor => withSaveBonus(actor, "dc.spell", bonus)});
    const effect = state.mutationPlans.find(entry => entry.type === "conditionEffect");
    const {grantedActions: [given], ruleElements: [ward]} = effect.definition;
    return [given.system.definition.save.dc, ward.data.action.save.dc];
  };
  assert.deepEqual(await landed(spell, 2), [{value: 15}, {value: 15}], "13 + the Robe of the Archmagi's 2");
  assert.deepEqual(await landed({...spell, tags: []}, 2), [{value: 13}, {value: 13}], "not a spell: no spell save DC bonus");
});

test("a reaction's save asks its saver's controller about Legendary Resistance, not its caster's", async t => {
  // The attacker's failed save (a 2): its own player, not the GM whose creature casts Hellish Rebuke, spends a use.
  const {sourceActor, gm, player, offers, asked, intent} = counterattackFixture(t, {holderItems: [reactionSaveSpell("agility")],
    queue: [{natural: 18, total: 22}, {natural: 2, total: 2}], playerPrompts: true});
  sourceActor.system.pools = [{id: "legendary-resistance", label: "Legendary Resistance", value: 3, max: 3, recovery: "longRest"}];
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "the GM was asked only about the reaction");
  assert.ok(asked.some(request => request.payload?.id === "legendary-resistance"), "the attacker's player was asked");
  assert.equal(sourceActor.system.pools[0].value, 2, "and spent a use");
  assert.equal(sourceActor.system.resources.health.value, 15, "a success instead: half of 10");
});

test("a reaction's Dexterity save adds its saver's cover from the caster", async t => {
  // Half cover's +2 turns the attacker's 12 into 14, a success against DC 13: half of 10.
  const fixture = counterattackFixture(t, {holderItems: [reactionSaveSpell("agility")], queue: [{natural: 18, total: 22}, {natural: 12, total: 14}]});
  const {sourceActor, gm, player, intent, playerRollRequests} = fixture;
  sourceActor.statuses = new Set(["coverHalf"]);
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(playerRollRequests.find(request => request.type === "saving-throw")?.expected?.modifierTotal, 2);
  assert.equal(sourceActor.system.resources.health.value, 15);
});

for ( const owner of [null, "player-a"] ) test(`a reaction's picked creature (targetChoice from creatures) rolls its save with its own bonus and Advantage, by its ${owner ? "player" : "GM"}`, async t => {
  const blast = {id: "blast", type: "action", name: "Blast", system: {active: true, definition: {schemaVersion: 1, id: "action:blast",
    label: "Blast", costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
    targetChoice: {from: "creatures", range: 30}, save: {ability: "might", dc: {value: 13}},
    damage: [{id: "blast", expression: {type: "constant", value: 4}, damageType: "force", provenance: "additional",
      saveOutcomePolicy: {success: "none", failure: "full"}}]},
  ruleElements: [{schemaVersion: 1, id: "blast", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
    match: {phase: "interrupt", sourceTokenId: "{self}"}}}]}};
  // Its save's 11: 14 with its +3, enough against 13.
  // Its own controller rolls it, not the reactor's.
  const roll = [{natural: 11, total: 14}];
  const fixture = counterattackFixture(t, {reactor: "source", items: [blast], choose: "bystander-token",
    ...(owner ? {queue: [{natural: 18, total: 22}, ...roll]} : {gmQueue: roll})});
  const {scene, gm, player, intent, asked, gmRollRequests, playerRollRequests} = fixture;
  const bystander = withFoundryActorSystem(fakeActor("bystander", {system: targetActorSystem(20, 20), owners: owner ? [owner] : []}));
  const token = fakeTokenDocument({id: "bystander-token", actor: bystander, scene, offset: {i: 0, j: 1}});
  Object.assign(bystander, {uuid: `${token.uuid}.Actor.bystander`, isToken: true, token, tokens: [token]});
  scene.tokens.push(token);
  withSaveBonus(bystander, "save.might", 3);
  bystander.getRollModes = domains => (domains.includes("save.might") ? [{id: "steady", mode: "advantage"}] : []);
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.ok(asked.some(request => request.payload?.id === "target-choice"), "its controller picked among the creatures in range");
  const save = (owner ? playerRollRequests : gmRollRequests).find(request => request.type === "saving-throw");
  assert.deepEqual([save?.source?.tokenId, save?.expected?.modifierTotal, save?.rollMode], ["bystander-token", 3, "advantage"]);
  assert.equal(bystander.system.resources.health.value, 20, "14 saves against 13");
});

test("Unaffected: a reaction spell at a creature immune to it is spent, and does nothing to it", async t => {
  const rebuke = tag => [{id: "rebuke", type: "action", name: "Rebuke", system: {active: true,
    definition: {schemaVersion: 1, id: "action:rebuke", label: "Rebuke", tags: ["spell", tag],
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
      save: {ability: "agility", dc: {value: 30}},
      damage: [{id: "flames", expression: {type: "constant", value: 3}, damageType: "fire", provenance: "spell-base"}]},
    ruleElements: [{schemaVersion: 1, id: "rebuke", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
      match: {phase: "interrupt", targetTokenId: "{self}"}}}]}}];
  const cast = async tag => {
    const fixture = counterattackFixture(t, {holderItems: rebuke(tag)});
    fixture.sourceActor.effects = [SPELL_A_IMMUNITY];
    const declared = await fixture.player.declareActionIntent(fixture.intent);
    assert.equal(declared.ok, true, JSON.stringify(declared));
    assert.equal(fixture.gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    return fixture;
  };
  const immune = await cast("spell:spell-a");
  assert.equal(immune.offers.length, 1, "offered to the damaged creature's controller");
  assert.equal(immune.sourceActor.system.resources.health.value, 20, "no damage to the immune attacker");
  assert.equal(immune.targetActor.system.resources.reaction.value, 0, "the reaction is spent");
  assert.deepEqual(immune.posts[0].result.outcomes.unaffected?.map(target => target.tokenId), [immune.sourceToken.id], "its card names it");
  const other = await cast("spell:spell-b");
  assert.equal(other.sourceActor.system.resources.health.value, 17, "a spell it is not immune to affects it");
});

test("a weapon attack's hit carries the `weapon` tag, so an own-hit reaction on any weapon (Divine Strike) is offered", async t => {
  const strike = {id: "strike", type: "action", name: "Divine Strike", system: {active: true,
    definition: {schemaVersion: 1, id: "action:strike", label: "Divine Strike", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id: "radiant", expression: {type: "constant", value: 4}, damageType: "radiant", provenance: "additional"}]},
    ruleElements: [{schemaVersion: 1, id: "strike", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["weapon"], notTagsAny: ["spell"]}}}]}};
  const {player, gm, offers, intent} = counterattackFixture(t, {reactor: "source", items: [strike]});
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "offered on the weapon's hit");
});

for ( const identifier of ["psychic-blade", "dagger"] ) test(`a hit Trigger reads the used Item's identifier (Rend Mind on a Psychic Blade's hit): ${identifier}`, async t => {
  const rend = {id: "rend", type: "action", name: "Rend Mind", system: {active: true,
    definition: {schemaVersion: 1, id: "action:rend", label: "Rend Mind", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, effects: [{id: "stunned", type: "condition", conditionId: "stunned"}]},
    ruleElements: [{schemaVersion: 1, id: "rend", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"},
      triggerPredicate: {oneOf: {path: "event.data.action.identifier", values: ["psychic-blades", "psychic-blade"]}}}}]}};
  const {player, gm, offers, intent, action} = counterattackFixture(t, {reactor: "source", items: [rend]});
  action.flags = {...(action.flags ?? {}), wildpath: {...(action.flags?.wildpath ?? {}), source: {identifier}}};
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, (identifier === "psychic-blade") ? 1 : 0, "offered only on that Item's hit");
});

for ( const identifier of ["psychic-blade", "dagger"] ) test(`an attack made as a reaction carries its Item's identifier to its own hit Triggers: ${identifier}`, async t => {
  const rend = {id: "rend", type: "action", name: "Rend Mind", system: {active: true,
    definition: {schemaVersion: 1, id: "action:rend", label: "Rend Mind", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, effects: [{id: "stunned", type: "condition", conditionId: "stunned"}]},
    ruleElements: [{schemaVersion: 1, id: "rend", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"},
      triggerPredicate: {oneOf: {path: "event.data.action.identifier", values: ["psychic-blades", "psychic-blade"]}}}}]}};
  const counter = {id: "counter", type: "action", name: "Counterattack", flags: {wildpath: {source: {identifier}}}, system: {active: true,
    definition: {schemaVersion: 1, id: "action:counterattack", label: "Counterattack",
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
      attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
      damage: [{id: "riposte", expression: {type: "constant", value: 3}, damageType: "slashing", provenance: "weapon-base"}]},
    ruleElements: [{schemaVersion: 1, id: "riposte", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", targetTokenId: "{self}"}}}]}};
  const {player, gm, offers, intent} = counterattackFixture(t, {holderItems: [counter, rend]});
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates[0].actionId), (identifier === "psychic-blade")
    ? ["action:counterattack", "action:rend"] : ["action:counterattack"], "Rend Mind answers only the Psychic Blade's hit");
});

test("Stone's Endurance: as an attack on it hits, 1d12 + its Fortitude modifier comes off that attack's damage", async t => {
  const fs = await import("node:fs");
  const stone = JSON.parse(fs.readFileSync("packs/_source/srd-items/stone-s-endurance-phbsptStonesEndu.json", "utf8"));
  const {targetActor, targetSource, gm, player, offers, intent, holder} = counterattackFixture(t, {
    holderItems: [{id: stone._id, type: "action", name: stone.name, system: stone.system}], gmQueue: [{total: 3}]});
  for ( const system of [targetSource, targetActor.system] ) {
    system.abilities = {...(system.abilities ?? {}), fortitude: {value: 14}};
    system.pools = [{id: "stone-s-endurance", value: 2, max: 2}];
  }
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "offered to the creature hit");
  assert.equal(targetActor.system.resources.health.value, 29, "6 damage less 3 + 2");
  assert.equal(holder.system.resources.reaction.value, 0);
  assert.equal(holder.system.pools.find(pool => pool.id === "stone-s-endurance").value, 1);
});

test("Superior Hunter's Defense: before damage lands, Resistance to one of its types, for that damage and this turn's later hits", async t => {
  const fs = await import("node:fs");
  const defense = JSON.parse(fs.readFileSync("packs/_source/srd-items/superior-hunter-s-defense-phbrgrSuperiorDe.json", "utf8"));
  const item = {id: defense._id, type: "action", name: defense.name, system: defense.system, flags: {wildpath: {}}};
  const {sourceActor, targetActor, gm, player, offers, holder, action, intent} = counterattackFixture(t, {holderItems: [item]});
  targetActor.getDamageProfile = () => damageProfileFromRuleElements(targetActor.effects.map(effect => ({ruleElements: effect.system?.ruleElements ?? []})));
  // A static tag names no damage dealt (a Chromatic Orb changed to fire).
  action.system.definition.tags = ["damage:acid"];
  const hit = async (requestId) => {
    sourceActor.system.resources.action.value = 1;
    const record = gm.getRecord((await player.declareActionIntent({...intent, id: `${intent.id}-${requestId}`})).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    return targetActor.system.resources.health.value;
  };
  assert.equal(await hit("first"), 27, "6 Slashing halved once");
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:srd-superior-hunter-s-defense-resistances-slashing"]], "only the type about to land");
  assert.equal(holder.system.resources.reaction.value, 0);
  const [effect] = targetActor.effects;
  assert.deepEqual([targetActor.effects.length, effect.duration.value, effect.duration.expiry], [1, 0, "turnEnd"], "until the end of the running turn");
  assert.equal(await hit("second"), 24, "a second hit of that type this turn is halved too");
  targetActor.effects = [];
  assert.equal(await hit("later"), 18, "not once the turn is over, with its Reaction spent");
  assert.equal(offers.length, 1);
  // Its Item's own setting is kept, though its Triggers carry their own Actions.
  holder.system.resources.reaction.value = 1;
  item.flags.wildpath.reactionPolicy = "never";
  assert.equal(await hit("never"), 12);
  assert.equal(offers.length, 1);
});

for ( const [monk, tags, left, prone] of [[6, ["fall"], 30, false], [1, ["fall"], 29, true], [6, [], 24, true]] ) test(`Slow Fall at monk ${monk} ${tags.length ? "off a fall" : "is not offered on another hurt"}: ${left} of 30 left`, async t => {
  const fs = await import("node:fs");
  const slow = JSON.parse(fs.readFileSync("packs/_source/srd-items/slow-fall-phbmnkSlowFall00.json", "utf8"));
  const {targetActor, targetSource, gm, player, offers, intent, action} = counterattackFixture(t, {
    holderItems: [{id: slow._id, type: "action", name: slow.name, system: slow.system}]});
  for ( const system of [targetSource, targetActor.system] ) system.classes = [{id: "monk", level: monk}];
  // What a fall is to its creature: 6 damage tagged `fall`, and Prone only if it hurts (foundry-v14-falling.mts).
  action.system.definition.tags = tags;
  action.system.definition.effects = [{id: "fall-prone", type: "condition", conditionId: "prone", whenDamaged: true}];
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, tags.length);
  assert.equal(targetActor.system.resources.health.value, left);
  assert.equal(record.state.mutationPlans.some(plan => JSON.stringify(plan).includes("fall-prone")), prone);
});

/** A Reduce reaction taking `amount` off a hit on its creature, and a Redirect answering its own reduction (damage.reduced). */
function reduceAndRedirect(amount, {boundTo="action:reduce"}={}) {
  return [{id: "reduce", type: "action", name: "Reduce", system: {active: true, definition: {schemaVersion: 1, id: "action:reduce",
    label: "Reduce", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}, range: {type: "self"}, targeting: {type: "self"},
    rider: {reduceDamage: {dice: {type: "constant", value: amount}}}},
  ruleElements: [{schemaVersion: 1, id: "reduce", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
    match: {phase: "before", targetTokenId: "{self}", tagsAll: ["hit"]}}}]}},
  {id: "redirect", type: "action", name: "Redirect", system: {active: true, definition: {schemaVersion: 1, id: "action:redirect",
    label: "Redirect", costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "redirect", expression: {type: "constant", value: 4}, damageType: "force", damageTypeFrom: "event", provenance: "additional"}]},
  ruleElements: [{schemaVersion: 1, id: "redirect", type: "Trigger", data: {kind: "reaction", event: "damage.reduced",
    match: {phase: "interrupt", tagsAll: ["melee"]}, triggerPredicate: {all: [
      {atMost: {path: "event.data.reducers.{self}.to", value: 0}},
      {equals: {path: "event.data.reducers.{self}.actionId", value: boundTo}}]}}}]}}];
}

for ( const [amount, boundTo, offered] of [[10, "action:reduce", true], [4, "action:reduce", false], [10, "action:other", false]] ) test(`a reduction to 0 opens damage.reduced: a Redirect bound to ${boundTo} after a reduction of ${amount} is ${offered ? "" : "not "}offered, and deals the attack's damage type`, async t => {
  const {sourceActor, targetActor, gm, player, offers, intent, action} = counterattackFixture(t, {holderItems: reduceAndRedirect(amount, {boundTo})});
  // Resistant to Slashing, not Force: the Redirect's 4 is halved only when it takes the attack's type.
  sourceActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [
    {schemaVersion: 1, id: "hide", type: "GrantResistance", data: {damageTypes: ["slashing"]}}]}]);
  // A static type tag ahead of the dealt one (a converted Chromatic Orb's `damage:acid` cast as fire) is not what it takes.
  action.system.definition.tags = ["damage:acid"];
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates[0].actionId), offered ? ["action:reduce", "action:redirect"] : ["action:reduce"]);
  assert.equal(targetActor.system.resources.health.value, 30 - Math.max(6 - amount, 0), "the hit's 6 Slashing less the reduction");
  assert.equal(sourceActor.system.resources.health.value, offered ? 18 : 20, "the Redirect's 4 taken as Slashing, halved");
  if ( !offered ) return;
  const event = record.state.metadata.reactionWindows.find(window => window.timing === "after-damage-reduced")?.event;
  assert.deepEqual([event?.type, event?.targets?.map(target => target.tokenId), event?.data?.reducers], ["damage.reduced", ["target-token"],
    {"target-token": {target: "target-token", to: 0, actionId: "action:reduce"}}]);
  assert.ok(["melee", "weapon", "hit", "damage:slashing"].every(tag => event.tags.includes(tag)), event.tags.join());
  assert.deepEqual(event.data.damageTypes, ["slashing"]);
});

for ( const [name, reduceDamage, left] of [["4 off its fire only", {dice: {type: "constant", value: 4}, types: ["fire"]}, 23],
  ["no more than the fire there is", {dice: {type: "constant", value: 40}, types: ["fire"]}, 24],
  ["all of its fire", {all: true, types: ["fire"]}, 24], ["all of the hit", {all: true}, 30],
  ["half of its fire, rounded down", {dice: {type: "divide", numerator: {type: "context", path: "event.data.damageByType.fire"},
    denominator: {type: "constant", value: 2}}, types: ["fire"]}, 21],
  ["a type the hit has none of", {all: true, types: ["cold"]}, 19]] ) test(`a reduction limited to some types of a mixed hit: ${name}`, async t => {
  const [reduce] = reduceAndRedirect(0);
  reduce.system.definition.rider = {reduceDamage};
  const {targetActor, gm, player, intent, action} = counterattackFixture(t, {holderItems: [reduce]});
  action.system.definition.damage.push({id: "ember", expression: {type: "constant", value: 5}, damageType: "fire", provenance: "additional"});
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(targetActor.system.resources.health.value, left, "of 30, hit for 6 Slashing and 5 Fire");
});

for ( const [outcome, grant, left] of [["ignore-resistance", "GrantResistance", 24], ["ignore-immunity", "GrantImmunity", 24],
  ["ignore-resistance", "GrantImmunity", 30], [null, "GrantResistance", 27]] ) test(`the attack's own rule (${outcome}) against its target's ${grant}`, async t => {
  const {sourceActor, targetActor, gm, player, intent, action} = counterattackFixture(t, {holderItems: []});
  sourceActor.getRollOutcomes = (domains, {item, context}={}) => rollOutcomesFromRuleElements(item ? [{ruleElements: item.system.ruleElements}] : [],
    {domains, context});
  targetActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [
    {schemaVersion: 1, id: "hide", type: grant, data: {damageTypes: ["slashing"]}}]}]);
  action.system.ruleElements = outcome ? [{schemaVersion: 1, id: "keen", type: "RollOutcome", data: {outcome, domains: ["damage"], damageTypes: ["slashing"]}}] : [];
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(targetActor.system.resources.health.value, left, "of 30, hit for 6 Slashing");
});

test("the damage a hit dealt: half of it heals its dealer, all of it at least N opens the row, and the creature hit reads its own", async t => {
  const event = (id, match, action, more={}) => ({id, type: "feature", name: id, system: {active: true, ruleElements: [{schemaVersion: 1, id, type: "Trigger",
    data: {kind: "reaction", event: "damage.applied", policy: "always", match: {phase: "interrupt", ...match}, ...more,
      action: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"}, ...action}}}]}});
  const half = {type: "divide", numerator: {type: "context", path: "event.data.damage"}, denominator: {type: "constant", value: 2}, round: "floor"};
  const heal = id => ({healing: [{id, expression: half, healingType: "healing"}]});
  const atLeast = value => ({triggerPredicate: {atLeast: {path: "event.data.damage", value}}});
  const {sourceActor, targetActor, gm, player, intent} = counterattackFixture(t, {reactor: "source", items: [
    event("drain", {sourceTokenId: "{self}"}, heal("drain")), event("over", {sourceTokenId: "{self}"}, heal("over"), atLeast(100))]});
  sourceActor.system.resources.health.value = 1;
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  const {data} = record.state.metadata.reactionWindows.find(window => window.timing === "after-damage").event;
  const dealt = 30 - targetActor.system.resources.health.value;
  assert.ok(dealt > 1);
  assert.equal(data.damage, dealt);
  assert.deepEqual(Object.values(data.relations).map(relation => relation.damage), [dealt], "and per creature");
  assert.equal(sourceActor.system.resources.health.value, 1 + Math.floor(dealt / 2), "once: the 100 was not reached");
});

test("damageTypeFrom: \"event\" on damage.applied's interrupt phase (an Elemental Rebuke) strikes back with the type it was dealt", async t => {
  const rebuke = {id: "rebuke", type: "action", name: "Rebuke", system: {active: true, definition: {schemaVersion: 1, id: "action:rebuke",
    label: "Rebuke", costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "flames", expression: {type: "constant", value: 4}, damageType: "fire", damageTypeFrom: "event", provenance: "additional"}]},
  ruleElements: [{schemaVersion: 1, id: "rebuke", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
    match: {phase: "interrupt", targetTokenId: "{self}"}}}]}};
  const {sourceActor, gm, player, offers, intent, action} = counterattackFixture(t, {holderItems: [rebuke]});
  sourceActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [
    {schemaVersion: 1, id: "hide", type: "GrantResistance", data: {damageTypes: ["slashing"]}}]}]);
  action.system.definition.tags = ["damage:acid"];
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(offers.map(offer => offer.payload.candidates[0].actionId), ["action:rebuke"]);
  assert.equal(sourceActor.system.resources.health.value, 18, "its 4 as Slashing, halved: not its fire, nor the static acid tag");
  const event = record.state.metadata.reactionWindows.find(window => window.timing === "after-damage")?.event;
  assert.deepEqual(event?.data?.damageTypes, ["slashing"]);
  assert.ok(!event.tags.includes("damage:slashing"), "its tags unchanged");
});

for ( const [label, amount, setup, to] of [
  ["Temporary Hit Points absorbing what is left keep it above 0", 4, ({targetActor, targetSource}) => {
    for ( const system of [targetSource, targetActor.system] ) system.resources.health.temp = 10;
  }, 2],
  ["a Resistance after the reduction can bring it to 0 (2024 order)", 5, ({targetActor}) => {
    targetActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [
      {schemaVersion: 1, id: "hide", type: "GrantResistance", data: {damageTypes: ["slashing"]}}]}]);
  }, 0],
  ["an Immunity leaves the reduction nothing to take: no damage.reduced", 10, ({targetActor}) => {
    targetActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: [
      {schemaVersion: 1, id: "ward", type: "GrantImmunity", data: {damageTypes: ["slashing"]}}]}]);
  }, null]
] ) test(`damage.reduced: ${label}`, async t => {
  // A no-cost Hellish Rebuke on the reducer: a creature brought to 0 is not one damage.applied lists (unchanged).
  const rebuke = {id: "rebuke", type: "action", name: "Rebuke", system: {active: true, definition: {schemaVersion: 1, id: "action:rebuke",
    label: "Rebuke", costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "flames", expression: {type: "constant", value: 1}, damageType: "fire", provenance: "additional"}]},
  ruleElements: [{schemaVersion: 1, id: "rebuke", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
    match: {phase: "interrupt", targetTokenId: "{self}"}}}]}};
  const fixture = counterattackFixture(t, {holderItems: [...reduceAndRedirect(amount), rebuke]});
  setup(fixture);
  const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  const event = record.state.metadata.reactionWindows.find(window => window.timing === "after-damage-reduced")?.event;
  assert.deepEqual(event?.data?.reducers?.["target-token"]?.to ?? null, to);
  assert.deepEqual(fixture.offers.map(offer => offer.payload.candidates[0].actionId), ["action:reduce",
    ...((to === 0) ? ["action:redirect"] : []), ...((to === 2) ? ["action:rebuke"] : [])]);
});

test("a damage event carries its attack's kind: Arrow-Catching Shield answers a converted Shortbow's hit, never a melee one", async t => {
  const fs = await import("node:fs");
  const shield = JSON.parse(fs.readFileSync("packs/_source/srd-items/arrow-catching-shield-dmgArrowcatching.json", "utf8"));
  const boss = JSON.parse(fs.readFileSync("packs/_source/srd-creatures/goblin-boss-mmGoblinBoss0000.json", "utf8"));
  const shortbow = boss.items.find(item => item.system.definition?.id === "action:srd-shortbow").system.definition;
  assert.equal(shortbow.tags, undefined, "its kind is only in its attack");
  const run = async (ranged, options) => {
    const fixture = counterattackFixture(t, options);
    // Its kind and range, not its proficiency (the fixture's roll is the strike's +4).
    const {type, statistic} = shortbow.attack;
    if ( ranged ) Object.assign(fixture.action.system.definition, {attack: {type, statistic, defenseKey: "ac"}, range: shortbow.range});
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    return fixture;
  };
  // Beside the Shortbow's target, its wielder becomes the target (the same 22 hits it) and takes the 6 instead.
  const shieldOptions = () => ({reactor: "bystander", holderItems: [{id: shield._id, type: "action", name: shield.name, system: shield.system}]});
  const caught = await run(true, shieldOptions());
  assert.equal(caught.offers.length, 1, "offered on the ranged hit");
  assert.deepEqual([caught.targetActor.system.resources.health.value, caught.holder.system.resources.health.value], [30, 14]);
  const melee = await run(false, shieldOptions());
  assert.equal(melee.offers.length, 0, "a melee hit is not a ranged attack");
  assert.equal(melee.targetActor.system.resources.health.value, 24);

  // The same kind once the damage lands (`interrupt`): "when a ranged weapon attack damages you" answers only the Shortbow.
  const strikeBack = {id: "strike-back", type: "action", name: "Strike Back", system: {active: true,
    definition: {schemaVersion: 1, id: "action:strike-back", label: "Strike Back", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
      attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
      damage: [{id: "riposte", expression: {type: "constant", value: 3}, damageType: "slashing", provenance: "weapon-base"}]},
    ruleElements: [{schemaVersion: 1, id: "strike-back", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
      match: {phase: "interrupt", targetTokenId: "{self}", tagsAll: ["ranged", "weapon"]}}}]}};
  assert.equal((await run(true, {holderItems: [strikeBack]})).offers.length, 1);
  assert.equal((await run(false, {holderItems: [strikeBack]})).offers.length, 0);
});

test("Dwarven Plate: an attack that pushes its wearer offers its Reaction, which takes 10 feet off that push", async t => {
  const fs = await import("node:fs");
  const plate = JSON.parse(fs.readFileSync("packs/_source/srd-items/dwarven-plate-reduce-unwilling-movement-gj4f476ga3f70000.json", "utf8"));
  const gear = {id: "plate-gear", type: "gear", name: "Dwarven Plate", system: {active: true, attunement: ""}};
  const {targetActor, gm, player, offers, intent, holder, action} = counterattackFixture(t, {
    holderItems: [gear, {id: plate._id, type: "action", name: plate.name, system: plate.system, flags: {wildpath: {grantedBy: gear.id}}}]});
  action.system.definition.push = {distance: 10};
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "offered to the creature pushed");
  assert.equal(holder, targetActor);
  assert.equal(holder.system.resources.reaction.value, 0);
  assert.deepEqual(record.state.input.pushReduction, {"target-token": 10});
});

test("Countercharm: offered for a save failed against Charmed or Frightened, by the creature itself or an ally within 30 ft", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {scene, targetActor, targetToken, targetSource} = syntheticRuntimeFixture(t);
  const countercharm = {id: "cc", name: "Countercharm", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["save"], pool: "reaction",
    rollMode: "advantage", range: 30, against: ["charmed", "frightened"]}}}};
  const bardAt = (id, j, disposition=targetToken.disposition) => {
    const actor = withFoundryActorSystem(fakeActor(id, {system: {...targetActorSystem(), resources: {reaction: {value: 1, max: 1}}}}));
    actor.items = [countercharm];
    scene.tokens.push(fakeTokenDocument({id: `${id}-token`, actor, scene, offset: {i: 1, j}, disposition}));
    return actor;
  };
  const charm = {effects: [{conditionId: "charmed"}]};
  const payers = [];
  const offerFor = definition => withAllyTestOffers(null, targetToken, definition, {}, "save", {chooser: "target-controller",
    register: payer => payers.push(payer.id)});
  bardAt("far-bard", 7);
  bardAt("foe-bard", 1, -targetToken.disposition);
  assert.equal(offerFor(charm), null, "35 ft away, or not an ally");
  const bard = bardAt("bard", 6);
  const offer = offerFor(charm);
  assert.deepEqual(offer.options.map(option => [option.payerRef, option.rollMode]), [["Actor.bard", "advantage"]], "30 ft away");
  assert.deepEqual(offer.options[0].authority, {kind: "gm"}, "an ally's is its controller's to decide; with no one active, the GM's");
  assert.deepEqual(payers, ["bard"], "registered to pay");
  bard.statuses = new Set(["banished"]);
  assert.equal(offerFor(charm), null, "a Banished bard (another plane) helps no ally in the world");
  bard.statuses = new Set();
  assert.equal(offerFor({effects: [{conditionId: "prone"}]}), null, "a save against Prone");
  targetActor.items = [countercharm];
  for ( const system of [targetSource, targetActor.system] ) system.resources.reaction = {value: 1, max: 1};
  const both = offerFor({effects: [{conditionId: "frightened"}]});
  assert.deepEqual(both.options.map(option => option.authority?.kind ?? "saver"), ["saver", "gm"], "its own too, the saver's to decide");
  // A GM creature's save, which the players' Heroic Inspiration may reroll whatever it rolls: the ally's Countercharm
  // still joins, for a failure only (seen live 2026-10-31: it was dropped whenever a player had Inspiration).
  const monster = {own: false, chooser: "gm", label: "Monster", options: [{value: "spend:Actor.pc", payerRef: "Actor.pc"}]};
  const joined = withAllyTestOffers(monster, targetToken, charm, {}, "save", {chooser: "target-controller"});
  assert.equal(joined.own, false);
  assert.deepEqual(joined.options.map(option => [option.value.split(":")[0], option.failedOnly ?? false]),
    [["spend", false], ["ally-offer", true]]);
  assert.equal(joined.options[1].payerRef, "Actor.bard", "the ally's, not the GM creature's own");
});

test("Boon of Fate: 2d4 added to a failed D20 Test of its bearer or an ally within 60 feet, from its use", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const fs = await import("node:fs");
  const {scene, targetToken} = syntheticRuntimeFixture(t);
  const boon = JSON.parse(fs.readFileSync("packs/_source/srd-items/boon-of-fate-phbBoonofFate000.json", "utf8"));
  const fate = {id: "fate", name: "Boon of Fate", system: {active: true}, flags: {wildpath: {testOffer: boon.flags.wildpath.testOffer}}};
  const actor = withFoundryActorSystem(fakeActor("seer", {system: {...targetActorSystem(), pools: [{id: "boon-of-fate", value: 1, max: 1}]}}));
  actor.items = [fate];
  scene.tokens.push(fakeTokenDocument({id: "seer-token", actor, scene, offset: {i: 1, j: 6}, disposition: targetToken.disposition}));
  const offer = withAllyTestOffers(null, targetToken, {}, {}, "attack", {chooser: "target-controller"});
  assert.deepEqual(offer.options.map(option => [option.payerRef, option.addDice]), [["Actor.seer", {number: 2, faces: 4}]]);
  assert.equal(boon.system.ruleElements.find(rule => rule.id === "boon-of-fate-initiative").data.event, "initiative.rolled", "back on Initiative");
});

test("a test offer's foe side (`side`): Boon of Fate's 2d4 off a hostile roller's success in sight; `rangeTo` the attack's target", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const fs = await import("node:fs");
  const {scene, targetActor, targetToken} = syntheticRuntimeFixture(t);
  const boon = JSON.parse(fs.readFileSync("packs/_source/srd-items/boon-of-fate-phbBoonofFate000.json", "utf8"));
  assert.deepEqual([boon.flags.wildpath.testOffer.side, boon.flags.wildpath.testOffer.unseen, boon.flags.wildpath.conversion.notes],
    ["both", true, []], "its penalty is no longer by hand, and needs no sight");
  const bearers = [];
  // The roller (targetToken, hostile: -1) stands at (1, 0); each square is 5 ft.
  const bearerAt = (id, j, offer, disposition=-targetToken.disposition) => {
    const actor = withFoundryActorSystem(fakeActor(id, {system: {...targetActorSystem(), resources: {reaction: {value: 1, max: 1}},
      pools: [{id: "boon-of-fate", value: 1, max: 1}]}}));
    actor.items = [{id: `${id}-offer`, name: `${id} offer`, system: {active: true}, flags: {wildpath: {testOffer: offer}}}];
    const token = fakeTokenDocument({id: `${id}-token`, actor, scene, offset: {i: 1, j}, disposition});
    scene.tokens.push(token);
    bearers.push(token);
    return token;
  };
  const clear = () => { scene.tokens = scene.tokens.filter(token => !bearers.includes(token)); };
  const game = {i18n: {format: (key, data) => `${key}:${data.name}`}};
  const offered = (test="attack", extra={}) => withAllyTestOffers(extra.offer ?? null, targetToken, {}, game, test,
    {chooser: "target-controller", ...extra});
  const fate = boon.flags.wildpath.testOffer;

  // A foe 60 ft away: 2d4 taken off the success, asked of its bearer in its own words; 65 ft away: none.
  bearerAt("far", 13, fate);
  assert.equal(offered(), null, "65 ft");
  bearerAt("seer", 12, fate);
  const foe = offered().options;
  assert.deepEqual(foe.map(option => [option.payerRef, option.addDice, option.succeededOnly, option.authority, option.offerLabel, option.label]),
    [["Actor.seer", {number: 2, faces: 4, subtract: true}, true, {kind: "gm"}, "WILDPATH.INSPIRATION.FoeTest:target-model",
      "WILDPATH.INSPIRATION.FoeDice:seer"]]);
  assert.equal(offered("save").options[0].offerLabel, "WILDPATH.INSPIRATION.FoeSave:target-model");
  // Beside the players' monster offer it keeps its own words and is not made a failure-only option.
  const monster = {own: false, chooser: "gm", label: "Monster", options: [{value: "spend:Actor.pc", payerRef: "Actor.pc"}]};
  const joined = offered("attack", {offer: monster}).options[1];
  assert.deepEqual([joined.failedOnly, joined.offerLabel], [undefined, "WILDPATH.INSPIRATION.FoeTest:target-model"]);
  // Boon of Fate (`unseen`) answers an Invisible roller; an offer without it needs its bearer to see the roller. Neither
  // answers a GM-hidden roller for a player's creature.
  targetActor.statuses = new Set(["invisible"]);
  assert.equal(offered().options.length, 1, "an Invisible roller, unseen");
  bearers.at(-1).actor.items[0].flags.wildpath.testOffer = {...fate, unseen: false};
  assert.equal(offered(), null, "an Invisible roller, needing sight");
  bearers.at(-1).actor.items[0].flags.wildpath.testOffer = fate;
  targetActor.statuses = new Set();
  targetToken.hidden = true;
  bearers.at(-1).actor.hasPlayerOwner = true;
  assert.equal(offered(), null, "hidden by the GM");
  targetToken.hidden = false;
  // An ally's failure still gets the bonus (no succeededOnly).
  clear();
  bearerAt("friend", 6, fate, targetToken.disposition);
  assert.deepEqual(offered().options.map(option => [option.addDice, option.succeededOnly]), [[{number: 2, faces: 4}, undefined]]);
  // `side: "foes"` gives an ally nothing.
  clear();
  bearerAt("friend", 6, {...fate, side: "foes"}, targetToken.disposition);
  assert.equal(offered(), null);

  // Bend Luck's shape: no range, any distance; `others` keeps it off its bearer's own roll.
  clear();
  const bend = {tests: ["check", "save", "attack"], pool: "boon-of-fate", faces: {type: "constant", value: 4}, reaction: true, others: true,
    side: "both"};
  bearerAt("sorcerer", 40, bend);
  assert.deepEqual(Object.keys(offered("check").options[0].plan.updates).sort(), ["system.pools.0.value", "system.resources.reaction.value"],
    "200 ft away, for a use and its Reaction");
  // "Another creature you can see" (Q71): an ally's failure too only when its bearer sees it; an ally-only row with
  // `seen` alike (Flash of Genius, Q125); one without either answers an ally it can't see.
  clear();
  bearerAt("sorcerer", 40, bend, targetToken.disposition);
  assert.equal(offered("check").options.length, 1, "an ally seen 200 ft away");
  targetActor.statuses = new Set(["invisible"]);
  assert.equal(offered("check"), null, "an Invisible ally");
  clear();
  bearerAt("inventor", 4, {tests: ["check"], pool: "boon-of-fate", reaction: true, range: 30, add: 2, seen: true}, targetToken.disposition);
  assert.equal(offered("check"), null, "an ally-only row with `seen`: an Invisible ally");
  bearers.at(-1).actor.items[0].flags.wildpath.testOffer = {tests: ["check"], pool: "boon-of-fate", reaction: true, range: 30, add: 2};
  assert.equal(offered("check").options.length, 1, "without `seen`: no sight asked of an ally");
  targetActor.statuses = new Set();
  clear();
  targetActor.items = [{id: "own-bend", name: "Bend Luck", system: {active: true}, flags: {wildpath: {testOffer: bend}}}];
  assert.equal(offered("check"), null, "its own roll");
  targetActor.items = [];

  // Runic Shield: measured to the attack's target, which it must see; never its own; none with several targets.
  const shield = {tests: ["attack"], pool: "boon-of-fate", reroll: true, reaction: true, range: 60, rangeTo: "target", others: true, side: "foes"};
  const victim = bearerAt("victim", 20, {tests: []}, -targetToken.disposition);
  bearerAt("knight", 30, shield);
  assert.equal(offered("attack"), null, "no single target");
  const rerolled = offered("attack", {targetToken: victim}).options;
  assert.deepEqual(rerolled.map(option => [option.payerRef, option.addDice, option.label]),
    [["Actor.knight", undefined, "WILDPATH.INSPIRATION.FoeReroll:knight"]], "50 ft from the target, 150 ft from the attacker");
  victim.actor.statuses = new Set(["invisible"]);
  assert.equal(offered("attack", {targetToken: victim}), null, "an unseen target");
  victim.actor.statuses = new Set();
  assert.equal(offered("attack", {targetToken: bearers.at(-1)}), null, "the target is the knight itself");
  // A neutral roller's first attack on the victim (Q47, Q110 (b)): a foe's for the knight on the victim's side once its own
  // turn to hostility (`turns`, from hostileTurns) counts, before the Combat records it.
  const side = targetToken.disposition;
  targetToken.disposition = 0;
  assert.equal(offered("attack", {targetToken: victim}), null, "a neutral roller is no foe");
  assert.equal(offered("attack", {targetToken: victim, turns: [{id: targetToken.id, side: victim.disposition, combat: {}}]}).options.length, 1);
  targetToken.disposition = side;
  // Guardian Emblem: a critical hit made normal, on a foe's attack only.
  clear();
  const emblem = {tests: ["attack"], pool: "boon-of-fate", uncritical: true, reaction: true, range: 30, rangeTo: "target", side: "foes"};
  const cleric = bearerAt("cleric", 6, emblem);
  assert.deepEqual(offered("attack", {targetToken: cleric}).options.map(option => [option.uncritical, option.criticalOnly]), [[true, true]],
    "its own critical hit taken");
  clear();
  bearerAt("cleric", 6, {...emblem, side: "both"}, targetToken.disposition);
  assert.equal(offered("attack", {targetToken: bearers.at(-1)}), null, "an ally's critical hit is never made normal");
});

test("a roll-mode offer's bearers (Restore Balance, Q72): within 60 ft and in sight, an ally's or a foe's roll, for a use and its Reaction", async t => {
  const {withRollModeOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {scene, targetActor, targetSource, targetToken} = syntheticRuntimeFixture(t);
  const BALANCE = {tests: ["attack", "check", "save"], range: 60, reaction: true, side: "both", pool: "restore-balance"};
  const bearers = [];
  // The roller (targetToken) stands at (1, 0); each square is 5 ft.
  const bearerAt = (id, j, {offer=BALANCE, disposition=-targetToken.disposition, reaction=1, uses=2}={}) => {
    const actor = withFoundryActorSystem(fakeActor(id, {system: {...targetActorSystem(), resources: {reaction: {value: reaction, max: 1}},
      pools: [{id: "restore-balance", value: uses, max: 2}]}}));
    actor.items = [{id: "balance", name: "Restore Balance", system: {active: true}, flags: {wildpath: {rollModeOffer: offer}}}];
    const token = fakeTokenDocument({id: `${id}-token`, actor, scene, offset: {i: 1, j}, disposition});
    scene.tokens.push(token);
    bearers.push(token);
    return token;
  };
  const clear = () => { scene.tokens = scene.tokens.filter(token => !bearers.includes(token)); };
  const game = {i18n: {format: (key, data) => `${key}:${data.name}`}};
  const payers = [];
  const offered = (test="attack") => withRollModeOffers(targetToken, game, test, {chooser: "target-controller",
    register: payer => payers.push(payer.id)});

  // A foe 60 ft away, its bearer deciding, for a use and its Reaction; 65 ft away: none. The roller is named by its Token
  // (a disguise the GM gave it), not its Actor.
  targetToken.name = "Hooded figure";
  bearerAt("far", 13);
  assert.equal(offered(), null, "65 ft");
  bearerAt("sorcerer", 12);
  const foe = offered();
  assert.deepEqual([foe.chooser, foe.rollerName, foe.options.map(option => [option.value, option.authority, option.label,
    Object.keys(option.plan.updates).sort()])],
  ["target-controller", "Hooded figure", [["roll-mode-offer:Actor.sorcerer:balance", {kind: "gm"}, "WILDPATH.ROLLMODEOFFER.Use:sorcerer",
    ["system.pools.0.value", "system.resources.reaction.value"]]]]);
  assert.deepEqual(payers, ["sorcerer"], "its payer is committed on");
  assert.equal(offered("save").options.length, 1, "a save too");
  // Not out of sight, not for a GM-hidden roller to a player's creature, not without its Reaction or a use.
  targetActor.statuses = new Set(["invisible"]);
  assert.equal(offered(), null, "an Invisible roller");
  targetActor.statuses = new Set();
  targetToken.hidden = true;
  bearers.at(-1).actor.hasPlayerOwner = true;
  assert.equal(offered(), null, "hidden by the GM");
  targetToken.hidden = false;
  clear();
  bearerAt("tired", 6, {reaction: 0});
  assert.equal(offered(), null, "no Reaction left");
  clear();
  bearerAt("spent", 6, {uses: 0});
  assert.equal(offered(), null, "no use left");
  // An ally's (no `side`: allies only); `side: "foes"` gives an ally nothing; a test it lacks nothing.
  clear();
  bearerAt("friend", 6, {disposition: targetToken.disposition, offer: {...BALANCE, side: undefined}});
  assert.deepEqual(offered().options.map(option => option.authority), [{kind: "gm"}]);
  // `reaction: "others"` costs a Reaction on another creature's roll, as a test offer's: none left, none offered.
  clear();
  bearerAt("friend", 6, {disposition: targetToken.disposition, reaction: 0, offer: {...BALANCE, reaction: "others"}});
  assert.equal(offered(), null, "another's roll needs its Reaction");
  clear();
  bearerAt("friend", 6, {disposition: targetToken.disposition, offer: {...BALANCE, side: "foes"}});
  assert.equal(offered(), null);
  clear();
  bearerAt("friend", 6, {disposition: targetToken.disposition, offer: {...BALANCE, tests: ["save"]}});
  assert.equal(offered("attack"), null);
  clear();
  // Its own roll ("a creature you can see"): its own controller decides, as the roll's own chooser.
  targetActor.items = [{id: "own-balance", name: "Restore Balance", system: {active: true}, flags: {wildpath: {rollModeOffer: BALANCE}}}];
  for ( const system of [targetSource, targetActor.system] ) {
    system.resources.reaction = {value: 1, max: 1};
    system.pools = [{id: "restore-balance", value: 1, max: 2}];
  }
  assert.deepEqual(offered("check").options.map(option => option.authority), [undefined]);
  // With `reaction: "others"` its own roll costs only the use, its Reaction spent or not.
  targetActor.items[0].flags.wildpath.rollModeOffer = {...BALANCE, reaction: "others"};
  for ( const system of [targetSource, targetActor.system] ) system.resources.reaction = {value: 0, max: 1};
  assert.deepEqual(offered("check").options.map(option => Object.keys(option.plan.updates)), [["system.pools.0.value"]]);
  targetActor.items = [];
});

test("a roll-mode offer that adds a mode (Lucky, Storm Rune): one option per mode, its own roll or others', an attack on its bearer, a list", async t => {
  const {withRollModeOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {scene, targetActor, targetSource, targetToken} = syntheticRuntimeFixture(t);
  const RUNE = {tests: ["attack", "check", "save"], range: 60, reaction: true, side: "both", others: true, add: ["advantage", "disadvantage"],
    whileStatus: "storm-rune"};
  const bearers = [];
  const bearerAt = (id, j, {offer=RUNE, disposition=-targetToken.disposition, statuses=["storm-rune"]}={}) => {
    const actor = withFoundryActorSystem(fakeActor(id, {system: {...targetActorSystem(), resources: {reaction: {value: 1, max: 1}},
      pools: [{id: "lucky", value: 1, max: 3}]}}));
    actor.statuses = new Set(statuses);
    actor.items = [{id: "rune", name: "Storm Rune", system: {active: true}, flags: {wildpath: {rollModeOffer: offer}}}];
    const token = fakeTokenDocument({id: `${id}-token`, actor, scene, offset: {i: 1, j}, disposition});
    scene.tokens.push(token);
    bearers.push(token);
    return token;
  };
  const clear = () => { scene.tokens = scene.tokens.filter(token => !bearers.includes(token)); };
  const game = {i18n: {format: (key, data) => `${key}:${data.name}`}};
  const roll = (test, against) => withRollModeOffers(targetToken, game, test, {chooser: "target-controller", targetToken: against});

  // A foe's roll within 60 ft, while its state lasts: Advantage or Disadvantage, each its own option, for its Reaction.
  bearerAt("knight", 12);
  assert.deepEqual(roll("save").options.map(option => [option.value, option.add, option.label, Object.keys(option.plan.updates)]), [
    ["roll-mode-offer:Actor.knight:rune:advantage", "advantage", "WILDPATH.ROLLMODEOFFER.UseAdvantage:knight", ["system.resources.reaction.value"]],
    ["roll-mode-offer:Actor.knight:rune:disadvantage", "disadvantage", "WILDPATH.ROLLMODEOFFER.UseDisadvantage:knight", ["system.resources.reaction.value"]]]);
  clear();
  bearerAt("knight", 12, {statuses: []});
  assert.equal(roll("attack"), null, "its state has ended");
  clear();
  bearerAt("knight", 6, {disposition: targetToken.disposition});
  assert.equal(roll("check").options.length, 2, "an ally's roll too (`others`)");
  clear();
  // `others` never answers its own roll; `self` only its own.
  targetActor.statuses = new Set(["storm-rune"]);
  for ( const system of [targetSource, targetActor.system] ) {
    system.resources.reaction = {value: 1, max: 1};
    system.pools = [{id: "lucky", value: 1, max: 3}];
  }
  targetActor.items = [{id: "rune", name: "Storm Rune", system: {active: true}, flags: {wildpath: {rollModeOffer: RUNE}}}];
  assert.equal(roll("check"), null, "its own roll");
  // Lucky: Advantage on its own roll, Disadvantage on an attack against it, from one pool, the flag a list.
  const LUCKY = [{tests: ["attack", "check", "save"], side: "self", add: "advantage", pool: "lucky"},
    {tests: ["attack"], side: "both", targeted: true, add: "disadvantage", pool: "lucky"}];
  targetActor.items = [{id: "lucky", name: "Lucky", system: {active: true}, flags: {wildpath: {rollModeOffer: LUCKY}}}];
  assert.deepEqual(roll("save").options.map(option => [option.value, option.authority, Object.keys(option.plan.updates)]),
    [[`roll-mode-offer:${targetActor.uuid}:lucky:0:advantage`, undefined, ["system.pools.0.value"]]], "its own save, no Reaction");
  bearerAt("lucky-ally", 6, {offer: LUCKY, disposition: targetToken.disposition, statuses: []});
  const foeLucky = bearerAt("lucky-foe", 8, {offer: LUCKY, statuses: []});
  assert.deepEqual(roll("attack", foeLucky).options.map(option => [option.value, option.add]),
    [[`roll-mode-offer:${targetActor.uuid}:lucky:0:advantage`, "advantage"], ["roll-mode-offer:Actor.lucky-foe:rune:1:disadvantage", "disadvantage"]],
    "its own Advantage and the attacked foe's Disadvantage; an ally that is not its target gets none");
  assert.deepEqual(roll("save", foeLucky).options.map(option => option.payerRef), [targetActor.uuid], "targeted: an attack roll only");
  targetActor.items = [];
  targetActor.statuses = new Set();
});

test("Restore Balance end to end (Q72): an ally's attack and save with Disadvantage roll normally once its bearer takes it, paid by the bearer", async () => {
  const sorcerer = Object.assign(fakeActor("balance-sorcerer", {system: {...actorSystem(), pools: [{id: "restore-balance",
    label: "Restore Balance", value: 2, max: 2}]}}), {documentName: "Actor"});
  sorcerer.items = [{id: "balance", name: "Restore Balance", system: {active: true}, flags: {wildpath: {rollModeOffer: {tests: ["attack", "check", "save"],
    range: 60, reaction: true, side: "both", pool: "restore-balance"}}}}];
  const take = (state, value) => {
    const [request] = state.pendingRequests;
    return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {choices: {[request.payload.id]: value}}}}).state;
  };
  const roll = (state, natural) => {
    const [request] = state.pendingRequests;
    return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural,
        total: natural + (request.payload.rollRequest.expected?.modifierTotal ?? 0)}}}).state;
  };
  const value = `roll-mode-offer:${sorcerer.uuid}:balance`;
  // A Poisoned attacker's Disadvantage: asked before the d20, which then rolls normally.
  const attacking = await plannedWithConditions(meleeStrikeDefinition(), {attacker: ["poisoned"], extraActors: [sorcerer]});
  const [asked] = attacking.state.pendingRequests;
  assert.deepEqual([asked.type, asked.payload.label, asked.payload.options.map(option => option.value)],
    ["choice", "WILDPATH.ROLLMODEOFFER.Disadvantage", [value, "keep"]]);
  assert.equal(attacking.targetActors?.[sorcerer.uuid], sorcerer, "its bearer is committed on");
  const normal = take(attacking.state, value);
  assert.equal(normal.pendingRequests[0].payload.rollRequest.rollMode, "normal");
  let done = roll(normal, 15);
  while ( done.pendingRequests.length ) done = roll(done, 3);
  assert.deepEqual(done.mutationPlans.find(plan => plan.payerRef === sorcerer.uuid)?.plan.updates,
    {"system.pools.0.value": 1, "system.resources.reaction.value": 0}, "a use and its Reaction");
  assert.equal(take(attacking.state, "keep").pendingRequests[0].payload.rollRequest.rollMode, "disadvantage", "declined");
  // Without Disadvantage: no question, straight to the d20.
  assert.equal((await plannedWithConditions(meleeStrikeDefinition(), {extraActors: [sorcerer]})).state.pendingRequests[0].type, "roll");
  // A Restrained creature's Dexterity save.
  const saving = await plannedWithConditions(fortitudeBlast("agility"), {target: ["restrained"], extraActors: [sorcerer]});
  assert.deepEqual(saving.state.pendingRequests.map(request => [request.type, request.payload.labelData?.name]), [["choice", "roll-target"]]);
  assert.equal(take(saving.state, value).pendingRequests[0].payload.rollRequest.rollMode, "normal");
});

test("Lucky end to end: an attack on its creature is asked before the d20, which then has Disadvantage, its point paid by the target", async () => {
  const LUCKY = [{tests: ["attack", "check", "save"], side: "self", add: "advantage", pool: "lucky"},
    {tests: ["attack"], side: "both", targeted: true, add: "disadvantage", pool: "lucky"}];
  const prepareTarget = actor => {
    actor.system.pools = [{id: "lucky", label: "Lucky", value: 2, max: 3}];
    actor.items = [{id: "lucky", name: "Lucky", system: {active: true}, flags: {wildpath: {rollModeOffer: LUCKY}}}];
  };
  const attacking = await plannedWithConditions(meleeStrikeDefinition(), {prepareTarget});
  const [asked] = attacking.state.pendingRequests;
  const value = asked.payload.options[0]?.value;
  assert.deepEqual([asked.type, asked.payload.label, asked.payload.options.map(option => option.value)],
    ["choice", "WILDPATH.ROLLMODEOFFER.Normal", ["roll-mode-offer:Actor.roll-target:lucky:1:disadvantage", "keep"]],
    "the target's Disadvantage only (its Advantage is for its own rolls)");
  const [request] = attacking.state.pendingRequests;
  let done = resumeStagedActionResolution({state: attacking.state, response: {resolutionId: attacking.state.id, requestId: request.id,
    type: request.type, value: {choices: {[request.payload.id]: value}}}}).state;
  assert.equal(done.pendingRequests[0].payload.rollRequest.rollMode, "disadvantage");
  while ( done.pendingRequests.length ) {
    const [next] = done.pendingRequests;
    done = resumeStagedActionResolution({state: done, response: {resolutionId: done.id, requestId: next.id, type: next.type,
      value: {requestId: next.payload.rollRequest.id, resolutionId: done.id, type: next.payload.rollRequest.type, natural: 3,
        total: 3 + (next.payload.rollRequest.expected?.modifierTotal ?? 0)}}}).state;
  }
  assert.deepEqual(done.mutationPlans.find(plan => plan.payerRef === "Actor.roll-target")?.plan.updates, {"system.pools.0.value": 1}, "its point");
});

test("a test offer's side may need its own status (`whileStatus: {allies, foes}`): Cosmic Omen's Weal or Woe, from its Long Rest roll (Q69)", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {scene, targetToken} = syntheticRuntimeFixture(t);
  const omen = {tests: ["check", "save", "attack"], pool: "cosmic-omen", faces: {type: "constant", value: 6}, reaction: true, range: 30,
    side: "both", whileStatus: {allies: "cosmic-omen-weal", foes: "cosmic-omen-woe"}};
  const druid = withFoundryActorSystem(fakeActor("druid", {system: {...targetActorSystem(), resources: {reaction: {value: 1, max: 1}},
    pools: [{id: "cosmic-omen", value: 3, max: 3}]}}));
  druid.items = [{id: "omen", name: "Cosmic Omen", system: {active: true}, flags: {wildpath: {testOffer: omen}}}];
  // The roller (targetToken) stands at (1, 0), the druid 20 ft away.
  const token = fakeTokenDocument({id: "druid-token", actor: druid, scene, offset: {i: 1, j: 4}, disposition: -targetToken.disposition});
  scene.tokens.push(token);
  const game = {i18n: {format: (key, data) => `${key}:${data.name}`}};
  const kinds = (roller=targetToken) => (withAllyTestOffers(null, roller, {}, game, "save", {chooser: "target-controller"})?.options ?? [])
    .map(option => (option.succeededOnly ? "woe" : "weal"));
  const asFoe = () => { token.disposition = -targetToken.disposition; return kinds(); };
  const asAlly = () => { token.disposition = targetToken.disposition; return kinds(); };
  // Before its first Long Rest roll neither side (Q124 default); Weal answers only an ally's failure, Woe only a foe's success.
  druid.statuses = new Set();
  assert.deepEqual([asAlly(), asFoe()], [[], []], "no omen yet");
  druid.statuses = new Set(["cosmic-omen-weal"]);
  assert.deepEqual([asAlly(), asFoe()], [["weal"], []], "Weal");
  druid.statuses = new Set(["cosmic-omen-woe"]);
  assert.deepEqual([asAlly(), asFoe()], [[], ["woe"]], "Woe");
  // Its own roll is its allies' side.
  assert.deepEqual(kinds(token), [], "its own failure, under Woe");
  druid.statuses = new Set(["cosmic-omen-weal"]);
  assert.deepEqual(kinds(token), ["weal"], "its own failure, under Weal");
  // A side it leaves out is ungated, and a plain string still gates both.
  druid.statuses = new Set();
  druid.items[0].flags.wildpath.testOffer = {...omen, whileStatus: {foes: "cosmic-omen-woe"}};
  assert.deepEqual([asAlly(), asFoe()], [["weal"], []], "only its foe side gated");
  druid.items[0].flags.wildpath.testOffer = {...omen, whileStatus: "raging"};
  assert.deepEqual([asAlly(), asFoe()], [[], []], "a plain status gates both sides");
  druid.statuses = new Set(["raging"]);
  assert.deepEqual([asAlly(), asFoe()], [["weal"], ["woe"]]);
});

/** The converted Boon of Spell Recall, as its bearer's feature. */
function spellRecallItem() {
  const boon = JSON.parse(readFileSync("packs/_source/srd-items/boon-of-spell-recall-phbBoonofSpellRe.json", "utf8"));
  assert.deepEqual(boon.flags.wildpath.conversion.notes, [], "its Free Cast Roll is automated");
  return {id: "recall", type: "feature", name: boon.name, system: {active: true}, flags: {wildpath: {slotRecall: boon.flags.wildpath.slotRecall}}};
}

test("Boon of Spell Recall: its active feature gives the bearer's Actions its d4 (the pipeline judges which payments roll)", async t => {
  const {sourceActor, game, intent} = syntheticRuntimeFixture(t);
  const recall = spellRecallItem();
  // A Foundry Collection: iterating gives its Items.
  sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([...sourceActor.items.entries(),
    [recall.id, recall]]);
  const options = async () => (await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game,
    persistencePort: createTestDocumentPersistenceAdapter()})).options;
  assert.deepEqual((await options()).slotRecall, {dice: {type: "dice", number: 1, faces: 4}, maxLevel: 4});
  recall.system.active = false;
  assert.equal((await options()).slotRecall, undefined, "not while inactive");
});

for ( const d4 of [1, 2] ) test(`Boon of Spell Recall: a spell cast as a Reaction (a 2024 Divine Smite) rolls the d4 for its level-1 slot; a ${d4} ${d4 === 1 ? "keeps" : "spends"} it`, async t => {
  const smite = {id: "smite", type: "action", name: "Divine Smite", system: {active: true,
    definition: {schemaVersion: 1, id: "action:divine-smite", label: "Divine Smite", tags: ["spell"],
      costs: {allOf: [{capability: "spell-slot.1", amount: 1}]}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
      damage: [{id: "smite", expression: {type: "dice", number: 2, faces: 8}, damageType: "radiant", provenance: "spell-base"}]},
    ruleElements: [{schemaVersion: 1, id: "smite", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["melee"]}}}]}};
  const {sourceActor, player, gm, intent, playerRollRequests} = counterattackFixture(t, {reactor: "source", items: [smite, spellRecallItem()],
    queue: [{natural: 18, total: 22}, {total: 9}, {total: d4}]});
  sourceActor.system.pools = [{id: "spell-slot.1", value: 1, max: 1}];
  const declared = await player.declareActionIntent(intent);
  const record = gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(playerRollRequests.map(request => rollFormulaForRequest(request).formula).slice(-1), ["1d4"],
    "the d4 is rolled by the smiting creature's player");
  assert.equal(sourceActor.system.pools[0].value, d4 === 1 ? 1 : 0);
});

test("Portent (2024 Diviner, replacing a rolled d20): offered to a Diviner who sees the roller, once per turn", async () => {
  const diviner = fakeActor("diviner", {system: actorSystem(), owners: ["player-b"]});
  diviner.items = [{id: "portent", name: "Portent", system: {active: true}, flags: {wildpath: {portentDice: {type: "constant", value: 2}}}}];
  diviner.flags = {wildpath: {portent: {1: 3, 2: 17, 3: 0}}};
  const answer = (state, value) => {
    const request = state.pendingRequests[0];
    return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {choices: {[request.payload.id]: value}}}});
  };
  // A monster's attack that missed: the Diviner's player is asked, before Heroic Inspiration.
  const asked = await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: {total: 5, natural: 1, die: 1}, extraActors: [diviner]});
  const [choice] = asked.state.pendingRequests;
  assert.deepEqual([choice.payload.id, choice.authority.kind, choice.payload.options.map(option => option.value)],
    ["portent:0", "specific", ["use:1", "use:2", "keep"]]);
  const foretold = answer(asked.state, "use:2").state;
  assert.equal(foretold.results.attackResolution.hits.length, 1, "5 - 1 + 17 = 21 hits AC 14");
  assert.deepEqual(foretold.rollResults.find(entry => entry.portent)?.portent, {holderRef: "Actor.diviner", slot: "2", value: 17});
  const kept = answer(asked.state, "keep").state;
  assert.equal(kept.results.attackResolution.misses.length, 1);
  // A save: its target's d20 replaced; 2 - 2 + 17 = 17 saves against DC 13.
  // (Its Token found through its Actor: the fake Scene's Tokens are a plain list.)
  const saving = await plannedWithConditions(fortitudeBlast("might"), {saveRoll: {total: 2, natural: 2, die: 2}, extraActors: [diviner],
    prepareTarget: actor => Object.defineProperty(actor, "token", {get: () => actor.tokens[0] ?? null})});
  assert.match(saving.state.pendingRequests[0].id, /portent:0:enemy$/u);
  assert.equal(answer(saving.state, "use:2").state.results.saveResolution.successes.length, 1);

  // Its die is spent by the Diviner in the Action's transaction: that slot becomes 0 (rolled back with it).
  const portentPayments = state => (state.mutationPlans ?? []).filter(plan => plan.payerRef === "Actor.diviner");
  assert.deepEqual(portentPayments(foretold).map(plan => [plan.type, plan.plan.updates, plan.plan.payments[0].from]),
    [["resourcePayment", {"flags.wildpath.portent.2": 0}, 17]]);
  assert.equal(portentPayments(kept).length, 0, "a die not used is not spent");
  assert.equal(portentPayments(answer(saving.state, "use:2").state).length, 1, "a save's too");
  // In a combat its turn is marked too, and restored if the transaction rolls back.
  const turnGame = {combat: {started: true, id: "combat", round: 2, turn: 1}};
  assert.deepEqual(portentPayment(diviner, {slot: "1", value: 3}, turnGame), {updates: {"flags.wildpath.portent.1": 0,
    "flags.wildpath.portentTurn": "combat:2:1"}, payments: [{path: "flags.wildpath.portent.1", resourceId: "portent", from: 3, to: 0}],
  path: "flags.wildpath.portentTurn", from: null});

  // Used this turn: not offered again.
  // Its own roll needs no sight; a die used this combat turn is not offered again until the next.
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-portent"});
  const own = fakeTokenDocument({id: "diviner-token", actor: diviner, scene, offset: {i: 0, j: 0}});
  scene.tokens = [own];
  const turnOf = turn => ({combat: {started: true, id: "combat", round: 1, turn}});
  diviner.flags.wildpath.portentTurn = "combat:1:0";
  assert.deepEqual([portentHolders(own, turnOf(0)).length, portentHolders(own, turnOf(1)).length], [0, 1]);
  const spent = await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: {total: 5, natural: 1, die: 1}, extraActors: [{...diviner,
    flags: {wildpath: {portent: {1: 0, 2: 0}}}}]});
  assert.equal(spent.state.pendingRequests.length, 0, "no dice left");
});

test("a Shield Guardian's Protection: a hit on the creature controlling it beside it offers its +5 AC to that creature, and the attack misses", async t => {
  const fs = await import("node:fs");
  const guardian = JSON.parse(fs.readFileSync("packs/_source/srd-creatures/shield-guardian-mmShieldGuardian.json", "utf8"));
  const protection = guardian.items.find(item => item.system.definition?.id === "action:srd-protection");
  const run = async controlled => {
    // 17 hits the target's AC 14, not 19.
    const fixture = counterattackFixture(t, {reactor: "bystander", queue: [{natural: 13, total: 17}],
      holderItems: [{id: protection._id, type: "action", name: protection.name, system: protection.system}]});
    if ( controlled ) fixture.holder.system.companion = {controllers: [fixture.targetActor.uuid]};
    // The fixture's Actor fixes its statistics; a WildPath Actor reads its effects' AC Modifiers, as this stands in for.
    fixture.targetActor.getStatistic = domains => {
      const value = [...fixture.targetActor.effects].flatMap(effect => effect.system?.ruleElements ?? [])
        .filter(rule => [domains].flat().some(domain => rule.data?.domains?.includes(domain))).reduce((sum, rule) => sum + rule.data.value, 0);
      return value ? runtimeStatistic("defense.ac", value) : null;
    };
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    return {...fixture, record};
  };
  const worn = await run(true);
  assert.equal(worn.offers.length, 1, "offered to the guardian beside its amulet's wearer");
  assert.equal(worn.record.state.results.attackResolution.hits.length, 0, "17 against AC 14 + 5");
  assert.deepEqual([worn.targetActor.system.resources.health.value, worn.holder.system.resources.reaction.value], [30, 0]);
  const other = await run(false);
  assert.equal(other.offers.length, 0, "not for a creature that does not control it");
  assert.equal(other.targetActor.system.resources.health.value, 24, "the hit lands");
});

test("damage reactions for another creature: Interception reduces an ally's damage, Cloud Rune moves it to a third creature", async t => {
  const reaction = (id, rider, triggerPredicate) => ({id, type: "action", name: id, system: {active: true,
    definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "self"}, targeting: {type: "self"}, rider},
    ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
      match: {phase: "before", tagsAll: ["hit"], notSourceTokenId: "{self}"}, triggerPredicate}}]}});
  const near = feet => [{equals: {path: "toTarget.{self}.sees", value: true}}, {atMost: {path: "toTarget.{self}.distance", value: feet}}];

  // Interception: its bystander beside the target takes 4 off the 6 the target takes.
  const intercept = reaction("interception", {reduceDamage: {dice: {type: "constant", value: 4}}, protects: "target"},
    {all: [...near(5), {not: {equals: {path: "toTarget.{self}.self", value: true}}}]});
  const guarded = counterattackFixture(t, {reactor: "bystander", holderItems: [intercept]});
  const declared = await guarded.player.declareActionIntent(guarded.intent);
  const record = guarded.gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(guarded.offers.length, 1, "offered to the creature beside the target");
  assert.equal(guarded.targetActor.system.resources.health.value, 28, "6 less 4");
  assert.equal(guarded.holder.system.resources.health.value, 20, "its own health untouched");

  // Cloud Rune: the damage goes to the one other creature within 30 ft of its rune knight.
  const rune = reaction("cloud-rune", {redirectDamage: {to: "chosen", range: 30}, protects: "target"}, {all: near(30)});
  const moved = counterattackFixture(t, {reactor: "bystander", holderItems: [rune]});
  const decoy = withFoundryActorSystem(fakeActor("decoy", {system: {...targetActorSystem(), resources: {health: {value: 20, max: 20}}}}));
  const decoyToken = fakeTokenDocument({id: "decoy-token", actor: decoy, scene: moved.scene, offset: {i: 0, j: 3}});
  Object.assign(decoy, {uuid: `${decoyToken.uuid}.Actor.decoy`, isToken: true, token: decoyToken, tokens: [decoyToken]});
  // It concentrates on something: taking the damage instead, it makes the check a target would.
  const held = {id: "held", name: "Held", flags: {wildpath: {conditionEffect: {concentration: {sourceRef: "token:decoy-token"}}}}};
  decoy.effects = [{...held, toObject: () => structuredClone(held)}];
  moved.scene.tokens.push(decoyToken);
  const redirected = await moved.player.declareActionIntent(moved.intent);
  const after = moved.gm.getRecord(redirected.resolutionId);
  assert.equal(after.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(after.state.errors).slice(0, 1500));
  assert.deepEqual([moved.targetActor.system.resources.health.value, decoy.system.resources.health.value], [30, 14],
    "the target takes nothing; the decoy takes the 6");
  assert.match(JSON.stringify(after.state.results.concentrationResolution ?? null), /decoy/u, "the decoy makes a concentration check");

  // 2024 Cloud Rune: the decoy becomes the attack's target "using the same roll": 22 misses its AC 25.
  const sameRoll = reaction("cloud-rune", {redirectDamage: {to: "chosen", range: 30, sameRoll: true}, protects: "target"}, {all: near(30)});
  const armored = counterattackFixture(t, {reactor: "bystander", holderItems: [sameRoll]});
  const knight = withFoundryActorSystem(fakeActor("knight", {system: {...targetActorSystem(20, 20, {ac: 25})}}));
  const knightToken = fakeTokenDocument({id: "knight-token", actor: knight, scene: armored.scene, offset: {i: 0, j: 3}});
  Object.assign(knight, {uuid: `${knightToken.uuid}.Actor.knight`, isToken: true, token: knightToken, tokens: [knightToken]});
  armored.scene.tokens.push(knightToken);
  const missed = armored.gm.getRecord((await armored.player.declareActionIntent(armored.intent)).resolutionId);
  assert.equal(missed.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(missed.state.errors).slice(0, 1500));
  assert.deepEqual([armored.targetActor.system.resources.health.value, knight.system.resources.health.value], [30, 20],
    "the attack becomes the knight's and misses: nobody takes the 6");
  // Q114 default: its AC with its cover from the attacker. Behind the rune knight it has Half cover: 22 hits its AC 20 + 2;
  // with its own Three-Quarters cover (20 + 5) it misses.
  const covered = async statuses => {
    const fixture = counterattackFixture(t, {reactor: "bystander", holderItems: [sameRoll]});
    const decoyKnight = withFoundryActorSystem(fakeActor("knight", {system: {...targetActorSystem(20, 20, {ac: 20})}}));
    const token = fakeTokenDocument({id: "knight-token", actor: decoyKnight, scene: fixture.scene, offset: {i: 0, j: 3}});
    Object.assign(decoyKnight, {uuid: `${token.uuid}.Actor.knight`, isToken: true, token, tokens: [token], statuses: new Set(statuses)});
    fixture.scene.tokens.push(token);
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    return [record.state.input.durability?.redirectsByTarget?.["target-token"]?.sameRollAgainst ?? null,
      decoyKnight.system.resources.health.value, fixture.targetActor.system.resources.health.value];
  };
  assert.deepEqual([await covered([]), await covered(["coverThreeQuarters"]), await covered(["coverTotal"])],
    [[22, 14, 30], [25, 20, 30], [null, 20, 24]],
    "Half cover: 22 against 22 lands the 6; Three-Quarters: 22 against 25 misses; Total: never offered, the target takes it");

  // `notHostile` (the Golden Goblin Bicuspid's "an ally"): a creature hostile to its reactor is never offered; an ally is.
  const allies = reaction("bicuspid", {redirectDamage: {to: "chosen", range: 30, notHostile: true}, protects: "target"}, {all: near(30)});
  const picky = counterattackFixture(t, {reactor: "bystander", holderItems: [allies]});
  const foe = withFoundryActorSystem(fakeActor("foe", {system: {...targetActorSystem(), resources: {health: {value: 20, max: 20}}}}));
  const foeToken = fakeTokenDocument({id: "foe-token", actor: foe, scene: picky.scene, offset: {i: 0, j: 2}});
  Object.assign(foe, {uuid: `${foeToken.uuid}.Actor.foe`, isToken: true, token: foeToken, tokens: [foeToken]});
  picky.scene.tokens.push(foeToken);
  const kept = picky.gm.getRecord((await picky.player.declareActionIntent(picky.intent)).resolutionId);
  assert.equal(kept.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(kept.state.errors).slice(0, 1500));
  assert.deepEqual([picky.targetActor.system.resources.health.value, foe.system.resources.health.value], [24, 20],
    "only a hostile creature near: nobody to move it to, the target takes the 6");
  // Q47: then it is not offered, and its Reaction is not spent.
  assert.deepEqual([picky.offers.length, picky.holder.system.resources.reaction.value], [0, 1]);
  const friendly = counterattackFixture(t, {reactor: "bystander", holderItems: [allies]});
  const ally = withFoundryActorSystem(fakeActor("ally", {system: {...targetActorSystem(), resources: {health: {value: 20, max: 20}}}}));
  const allyToken = fakeTokenDocument({id: "ally-token", actor: ally, scene: friendly.scene, offset: {i: 0, j: 2}, disposition: 1});
  Object.assign(ally, {uuid: `${allyToken.uuid}.Actor.ally`, isToken: true, token: allyToken, tokens: [allyToken]});
  friendly.scene.tokens.push(allyToken);
  const moved2 = friendly.gm.getRecord((await friendly.player.declareActionIntent(friendly.intent)).resolutionId);
  assert.equal(moved2.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(moved2.state.errors).slice(0, 1500));
  assert.deepEqual([friendly.targetActor.system.resources.health.value, ally.system.resources.health.value], [30, 14], "the ally takes it");
});

test("a ward pool for another creature (rider.absorbFromPool): a bystander's Reaction sends the hit on its ally to its own pool, spent by what it took", async t => {
  // Synthetic: a bystander whose "spirit-shell" pool takes the damage a creature beside it takes.
  const shell = {id: "shell", type: "action", name: "Shell Ward", system: {active: true,
    definition: {schemaVersion: 1, id: "action:shell-ward", label: "Shell Ward", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "self"}, targeting: {type: "self"}, rider: {absorbFromPool: {pool: "spirit-shell"}, protects: "target"}},
    ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
      match: {phase: "before", notSourceTokenId: "{self}"}, triggerPredicate: {all: [{atMost: {path: "toTarget.{self}.distance", value: 30}},
        {not: {equals: {path: "toTarget.{self}.self", value: true}}}]}}}]}};
  const warded = async (held, decision="use", gone=false) => {
    const fixture = counterattackFixture(t, {reactor: "bystander", holderItems: [shell], decision});
    fixture.holder.system.pools = [{id: "spirit-shell", value: held, max: 10}];
    // Offered, then its creature can no longer be listed as the pool's payer when it is paid for (redirectCandidates).
    if ( gone ) fixture.offers.push = function(request) {
      const {scene} = fixture;
      scene.tokens.values = () => scene.tokens.filter(token => token.actor !== fixture.holder).values();
      return Array.prototype.push.call(this, request);
    };
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    return [fixture.offers.length, fixture.targetActor.system.resources.health.value, fixture.holder.system.pools[0].value,
      fixture.holder.system.resources.reaction.value, fixture.holder.system.resources.health.value];
  };
  assert.deepEqual(await warded(10), [1, 30, 4, 0, 20], "the pool takes all 6; the bystander's own health is untouched");
  assert.deepEqual(await warded(4), [1, 28, 0, 0, 20], "4 to the pool (never below 0), the 2 left to the ally");
  assert.deepEqual(await warded(10, "decline"), [1, 24, 10, 1, 20], "declined: nothing spent, the ally takes the 6");
  assert.deepEqual(await warded(0), [0, 24, 0, 1, 20], "an empty pool is never offered");
  assert.deepEqual(await warded(10, "use", true), [1, 24, 10, 1, 20], "its creature not found: it fails unpaid, the ally takes the 6");
});

test("ward dice spent by choice (spendAmount into rider.reduceDamage): the creature hit spends the dice it picks and rolls them off the damage", async t => {
  // Synthetic: a creature holding three d8 ward dice, spending any number of them as it is hit.
  const dice = {id: "dice", type: "action", name: "Ward Dice", system: {active: true,
    definition: {schemaVersion: 1, id: "action:ward-dice", label: "Ward Dice", costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"},
      rider: {}, configuration: [{id: "ward-dice", type: "number", label: "Dice", required: true, min: 1, defaultValue: 1,
        effects: [{type: "spendAmount", resourceId: "ward-dice", faces: 8, collection: "reduceDamage"}]}]},
    ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
      match: {phase: "before", targetTokenId: "{self}"}}}]}};
  const spend = async (choose, decision="use") => {
    const fixture = counterattackFixture(t, {holderItems: [dice], decision, choose, gmQueue: [{total: 4}]});
    for ( const system of [fixture.targetSource, fixture.targetActor.system] ) system.pools = [{id: "ward-dice", value: 3, max: 3}];
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    const rolled = fixture.gmRollRequests.map(request => request.dice ?? request.formula ?? request.terms ?? null);
    return {health: fixture.targetActor.system.resources.health.value, left: fixture.targetActor.system.pools[0].value, rolled};
  };
  const two = await spend(2);
  assert.deepEqual([two.health, two.left], [28, 1], "2 dice spent, rolled for 4 off the 6");
  assert.match(JSON.stringify(two.rolled), /"number":2[^}]*"faces":8|2d8/u, "two d8 rolled");
  assert.deepEqual(await spend(4).then(result => [result.health, result.left]), [24, 3], "more dice than it holds: refused, nothing spent");
  assert.deepEqual(await spend(2, "decline").then(result => [result.health, result.left]), [24, 3], "declined: nothing spent");
});

test("redirect recipients (Q47): the sizes it allows, nobody to take it spending nothing, a neutral creature until it turns hostile", async t => {
  const bicuspid = spec => ({id: "bicuspid", type: "action", name: "bicuspid", system: {active: true,
    definition: {schemaVersion: 1, id: "action:bicuspid", label: "bicuspid", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "self"}, targeting: {type: "self"}, rider: {redirectDamage: spec, protects: "target"}},
    ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
      match: {phase: "before", tagsAll: ["hit"], notSourceTokenId: "{self}"}}}]}});
  const smallOrMedium = {to: "chosen", range: 30, notHostile: true, eligible: {oneOf: {path: "size", values: ["small", "medium"]}}};
  // The bystander's reaction, with another creature 10 ft from it of `size` and `disposition`.
  const run = async ({spec=smallOrMedium, size="medium", disposition=1, setup=() => {}}={}) => {
    const fixture = counterattackFixture(t, {reactor: "bystander", holderItems: [bicuspid(spec)]});
    const other = withFoundryActorSystem(fakeActor("other", {size, system: {...targetActorSystem(), resources: {health: {value: 20, max: 20}}}}));
    const token = fakeTokenDocument({id: "other-token", actor: other, scene: fixture.scene, offset: {i: 0, j: 3}, disposition});
    Object.assign(other, {uuid: `${token.uuid}.Actor.other`, isToken: true, token, tokens: [token]});
    fixture.scene.tokens.push(token);
    await setup(fixture);
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    return [fixture.offers.length, fixture.holder.system.resources.reaction.value, fixture.targetActor.system.resources.health.value,
      other.system.resources.health.value];
  };
  assert.deepEqual(await run(), [1, 0, 30, 14], "a Medium ally takes the 6");
  assert.deepEqual(await run({size: "small"}), [1, 0, 30, 14], "a Small one too");
  assert.deepEqual(await run({size: "large"}), [0, 1, 24, 20], "a Large ally only: not offered, nothing spent");
  assert.deepEqual(await run({size: "tiny"}), [0, 1, 24, 20], "nor a Tiny one");
  assert.deepEqual(await run({spec: {...smallOrMedium, eligible: {equals: {path: "actor.system.details.subtype", value: "goblinoid"}}}}),
    [0, 1, 24, 20], "a creature type its predicate asks for (how Q111 would map \"another goblin\")");
  // Offered, but nobody may take it when it is paid for (the ally fell meanwhile): it fails, spending nothing, and the hit lands.
  const stale = fixture => {
    const provider = fixture.game.wildpath.reactionServices;
    fixture.game.wildpath.reactionServices = context => {
      const services = provider(context);
      const read = services.reactions?.context;
      return read ? {...services, reactions: {...services.reactions, context: input => ({...read(input),
        redirectable: {"bystander-token-bicuspid-reaction": true}})}} : services;
    };
  };
  assert.deepEqual(await run({size: "large", setup: stale}), [1, 1, 24, 20], "taken, failed, its Reaction kept");
  // A neutral creature counts as an ally, until the Combat records it turned hostile to the bystander's side.
  assert.deepEqual(await run({disposition: 0}), [1, 0, 30, 14]);
  const fighting = sides => fixture => {
    const previous = globalThis.game;
    globalThis.game = fixture.game;
    t.after(() => { globalThis.game = previous; });
    fixture.game.combats = [{started: true, combatants: fixture.scene.tokens.map(token => ({tokenId: token.id, sceneId: fixture.scene.id})),
      flags: {wildpath: {turnedHostile: {"other-token": sides}}}}];
  };
  assert.deepEqual(await run({disposition: 0, setup: fighting([1])}), [0, 1, 24, 20], "turned hostile to its side: no ally near");
  assert.deepEqual(await run({disposition: 0, setup: fighting([-1])}), [1, 0, 30, 14], "turned hostile to the other side only");
});

test("Redirect Attack's swap (rider.swap): its creature and the ally its redirect picked swap places once the attack resolves (Q49)", async t => {
  const redirect = swap => ({id: "redirect", type: "action", name: "Redirect Attack", system: {active: true,
    definition: {schemaVersion: 1, id: "action:redirect-attack", label: "Redirect Attack",
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}, range: {type: "self"}, targeting: {type: "self"},
      rider: {redirectDamage: {to: "chosen", range: 5, sameRoll: true, notHostile: true}, protects: "target", ...(swap ? {swap: true} : {})}},
    ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
      match: {phase: "before", tagsAll: ["hit"], targetTokenId: "{self}", notSourceTokenId: "{self}"}}}]}});
  const run = async swap => {
    const fixture = counterattackFixture(t, {holderItems: [redirect(swap)]});
    // An ally of the goblin (its disposition) 5 feet from it (AC 10: the same roll hits it too).
    const ally = withFoundryActorSystem(fakeActor("ally", {system: {...targetActorSystem(20, 20, {ac: 10})}}));
    const token = fakeTokenDocument({id: "ally-token", actor: ally, scene: fixture.scene, offset: {i: 2, j: 0}, disposition: -1});
    Object.assign(ally, {uuid: `${token.uuid}.Actor.ally`, isToken: true, token, tokens: [token]});
    fixture.scene.tokens.push(token);
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    return [fixture.targetActor.system.resources.health.value, ally.system.resources.health.value, record.state.input.riderSwap ?? null];
  };
  assert.deepEqual(await run(true), [30, 14, {"target-token": "ally-token"}],
    "the ally takes the hit, and the two swap after the attack (the teleport adapter moves them on the active GM)");
  assert.deepEqual(await run(false), [30, 14, null], "without the key the redirect alone");
});

test("a neutral creature's attack: hostile for its own reads from the start, recorded on the Combat once it completes (Q47, Q110 (b))", async t => {
  // A Warding Flare-shaped reaction: a hostile creature within 30 feet declares an attack roll.
  const flare = {id: "flare", type: "action", name: "Flare", system: {active: true,
    definition: {schemaVersion: 1, id: "action:flare", label: "Flare", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "self"}, targeting: {type: "self"}, rider: {addRollMode: "disadvantage"}},
    ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "action.declared",
      match: {phase: "interrupt", notSourceTokenId: "{self}"}, triggerPredicate: {all: [
        {equals: {path: "toSource.{self}.hostile", value: true}}, {atMost: {path: "toSource.{self}.distance", value: 30}}]}}}]}};
  // Dark One's Blessing's shape on the attacker: Temporary Hit Points for dropping a hostile creature.
  const blessing = {id: "blessing", type: "feature", name: "Blessing", system: {active: true, ruleElements: [{schemaVersion: 1, id: "blessing",
    type: "Trigger", data: {event: "health.reduced", temporaryHitPoints: {type: "constant", value: 5}, hostileOnly: true}}]}};
  const run = async ({combat=true, payable=true}={}) => {
    const fixture = counterattackFixture(t, {reactor: "bystander", holderItems: [flare]});
    // The attacker is neutral; its target is on the bystander's side.
    fixture.sourceToken.disposition = 0;
    fixture.targetToken.disposition = 1;
    fixture.sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([...fixture.sourceActor.items.entries(),
      ["blessing", blessing]]);
    if ( !payable ) fixture.sourceActor.system.resources.action.value = 0;
    const previous = globalThis.game;
    globalThis.game = fixture.game;
    t.after(() => { globalThis.game = previous; });
    const fight = {started: true, flags: {}, combatants: fixture.scene.tokens.map(token => ({tokenId: token.id, sceneId: fixture.scene.id})),
      async setFlag(scope, key, value) { this.flags = {...this.flags, [scope]: {...this.flags[scope], [key]: value}}; }};
    fixture.game.combats = combat ? [fight] : [];
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    // Nothing is written while it is planned or resolved: only the runtime's afterCompleted records it.
    const planned = fight.flags.wildpath?.turnedHostile ?? null;
    const fromUuid = async ref => (ref === fixture.sourceToken.uuid ? fixture.sourceToken : null);
    if ( record.state.status === RESOLUTION_STATE_STATUS.COMPLETED ) await recordAttackHostility({state: record.state}, {game: fixture.game, fromUuid});
    return {status: record.state.status, offers: fixture.offers.length, planned, recorded: fight.flags.wildpath?.turnedHostile ?? null,
      hostileKeys: record.options?.durability?.onReduce?.hostileKeys ?? null};
  };
  assert.deepEqual(await run(), {status: RESOLUTION_STATE_STATUS.COMPLETED, offers: 1, planned: null, recorded: {"source-token": [1]},
    hostileKeys: ["target-token"]}, "its very first attack is a hostile creature's, for the flare and the blessing alike");
  assert.deepEqual(await run({combat: false}), {status: RESOLUTION_STATE_STATUS.COMPLETED, offers: 0, planned: null, recorded: null,
    hostileKeys: []}, "outside combat it stays neutral");
  // One refused when it is paid for (no Action left) never happened: nothing recorded.
  const refused = await run({payable: false});
  assert.notEqual(refused.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual([refused.planned, refused.recorded], [null, null]);
  // Nobody attacked (no attack resolution): nothing to record.
  assert.equal(await recordAttackHostility({state: {source: {tokenRef: "x"}, results: {}}}, {fromUuid: async () => null}), false);
});

test("Glorious Defense: the paladin's Charisma modifier (at least 1) off an ally's hit, which is checked again", async t => {
  // The converted shape (REACTIONS "glorious-defense"): a fixed penalty worked out by the reactor, on the attacker.
  const glorious = {id: "glorious", type: "action", name: "Glorious Defense", system: {active: true,
    definition: {schemaVersion: 1, id: "action:glorious", label: "Glorious Defense", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
      rider: {attackPenalty: {dice: {type: "constant", value: 0}, bonus: {type: "max", terms: [{type: "constant", value: 1},
        {type: "ability-modifier", ability: "presence"}]}}},
      uses: [{action: "common:opportunity", target: "same", when: "missed"}]},
    ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", notSourceTokenId: "{self}"}, triggerPredicate: {all: [{equals: {path: "toTarget.{self}.sees", value: true}},
        {atMost: {path: "toTarget.{self}.distance", value: 10}}]}}}]}};
  const defended = async ({paladin, ally, total, own=null}) => {
    // Once the hit is judged again: the attack after a miss (`when: "missed"`) at the attacker, its own target.
    const resumed = [];
    const fixture = counterattackFixture(t, {reactor: "bystander", holderItems: [glorious],
      queue: Array.from({length: 4}, () => ({natural: total - 4, total})),
      afterResumed: ({state, parent}) => { resumed.push(usedDefinitionActions(state, {missed: answeredMissed(state, parent)})
        .map(use => [use.actionId, use.targets.map(target => target.tokenId)])); }});
    fixture.holder.system.abilities = {presence: {value: paladin}};
    fixture.targetActor.system.abilities = {presence: {value: ally}};
    if ( own ) fixture.targetActor.items = [own];
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    assert.equal(fixture.offers.length, own ? 2 : 1, "offered to the paladin (then to the ally)");
    return [record.state.results.attackResolution.hits.length, fixture.targetActor.system.resources.health.value, resumed,
      fixture.sourceToken.id];
  };
  const [hits, health, resumed, attacker] = await defended({paladin: 16, ally: 10, total: 15});
  assert.deepEqual([hits, health, resumed], [0, 30, [[["common:opportunity", [attacker]]]]],
    "15 less the paladin's +3 is 12 against AC 14: a miss, so its attack at the attacker");
  assert.deepEqual((await defended({paladin: 12, ally: 20, total: 16})).slice(0, 3), [1, 24, [[]]],
    "the paladin's +1, not the ally's +5: 15 still hits, and no attack");
  // The ally's own reaction in the same window (a Shield's shape: 5 off the hit on it) then turns that hit into a miss: the
  // paladin's attack is decided once the window closes, so it is made after all.
  const shield = {id: "shield", type: "action", name: "Shield", system: {active: true,
    definition: {schemaVersion: 1, id: "action:shield", label: "Shield", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]},
      range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
      rider: {attackPenalty: {dice: {type: "constant", value: 0}, bonus: {type: "constant", value: 5}}}},
    ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", targetTokenId: "{self}"}}}]}};
  const [late, , lateResumed, lateAttacker] = await defended({paladin: 12, ally: 10, total: 16, own: shield});
  assert.deepEqual([late, lateResumed], [0, [[["common:opportunity", [lateAttacker]]], []]],
    "16 less the paladin's +1 still hits, less the ally's +5 misses: the paladin's attack, the ally's nothing");
});

/**
 * A ranger (the attacker) with the converted Superior Hunter's Prey, its target carrying a Hunter's Mark from `markedBy`
 * (the ranger by default), and other creatures at `others` ({id: rows below the target}: 5 ft a row); `preyItems`, the
 * one named prey's reactions; `preyState`, it hidden by the GM ("hidden") or already dead ("dead").
 */
async function huntersPreyFixture(t, {markedBy=null, others={prey: 3, far: 12}, natural=null, preyItems=null, preyState=null, retarget=null,
  types={}}={}) {
  const fs = await import("node:fs");
  // The converted feature: its reaction is its own Trigger carrying the Action (no Action Item to use by hand).
  const file = fs.readdirSync("packs/_source/srd-items").find(name => name.startsWith("superior-hunter-s-prey-"));
  const item = JSON.parse(fs.readFileSync(`packs/_source/srd-items/${file}`, "utf8"));
  if ( retarget ) item.system.ruleElements[0].data.action.retarget = retarget;
  const fixture = counterattackFixture(t, {reactor: "source", items: [{id: item._id, type: item.type, name: item.name, system: item.system}],
    natural, queue: [{natural: natural ?? 18, total: (natural ?? 18) + 4}, {total: 4}],
    // The ranger's weapon damage bonus (a Dueling): its attack's, not the mark's die.
    extra: [{id: "dueling", expression: {type: "constant", value: 2}}]});
  const mark = {id: "mark", name: "Hunter's Mark", statuses: new Set(["hunters-mark"]),
    flags: {wildpath: {conditionEffect: {sourceRef: markedBy ?? fixture.sourceActor.uuid}}}};
  fixture.targetActor.effects = [mark];
  const creatures = Object.fromEntries(Object.entries(others).map(([id, rows]) => {
    const actor = withFoundryActorSystem(fakeActor(id, {system: {...targetActorSystem(), resources: {health: {value: 20, max: 20},
      reaction: {value: 1, max: 1}}}}));
    if ( (id === "prey") && preyItems ) actor.items = preyItems;
    if ( types[id] ) actor.system.details = {...actor.system.details, type: types[id]};
    const token = fakeTokenDocument({id: `${id}-token`, actor, scene: fixture.scene, offset: {i: 1, j: rows}});
    Object.assign(actor, {uuid: `${token.uuid}.Actor.${id}`, isToken: true, token, tokens: [token]});
    if ( (id === "prey") && (preyState === "hidden") ) token.hidden = true;
    if ( (id === "prey") && (preyState === "dead") ) actor.statuses = new Set(["dead"]);
    fixture.scene.tokens.push(token);
    return [id, actor];
  }));
  const declared = await fixture.player.declareActionIntent(fixture.intent);
  return {...fixture, creatures, record: fixture.gm.getRecord(declared.resolutionId)};
}

const preyRolls = requests => requests.filter(request => request.definition?.dice?.[0]?.id === "damage-1:die:0")
  .map(request => `${request.definition.dice[0].number}d${request.definition.dice[0].faces}`);

for ( const critical of [false, true] ) test(`Superior Hunter's Prey: a hit on its own Hunter's Mark sends the mark's die to another creature within 30 ft, once a turn${critical ? "; a Critical Hit doesn't double it" : ""}`, async t => {
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 1, turn: 0, started: true}};
  t.after(() => { globalThis.game = previous; });
  const {record, offers, targetActor, sourceActor, creatures, playerRollRequests} = await huntersPreyFixture(t, {natural: critical ? 20 : null});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "offered to the ranger's controller");
  assert.deepEqual(preyRolls(playerRollRequests), ["1d6"], "the mark's die, not doubled: the second creature isn't the attack's target");
  assert.equal((record.state.results.reactions ?? []).some(entry => entry.childFailed), false);
  assert.deepEqual([targetActor.system.resources.health.value, creatures.prey.system.resources.health.value, creatures.far.system.resources.health.value],
    [22, 16, 20], "the target takes only the attack's 6 + 2; the creature 15 ft away the 4 (no Dueling on it); the one 60 ft away nothing");
  assert.equal(sourceActor.flags?.wildpath?.onceUsed?.["superior-hunters-prey"], "c:1:0", "its use is recorded for this turn");
});

test("Superior Hunter's Prey: the creature its die moves to is the one asked about the damage coming (a Stone's Endurance)", async t => {
  const guard = {id: "guard", type: "action", name: "Guard", system: {active: true, definition: {schemaVersion: 1, id: "action:guard",
    label: "Guard", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}, range: {type: "self"}, targeting: {type: "self"},
    rider: {reduceDamage: {dice: {type: "constant", value: 3}}}},
  ruleElements: [{schemaVersion: 1, id: "reaction", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
    match: {phase: "before", targetTokenId: "{self}"}}}]}};
  const {record, offers, creatures} = await huntersPreyFixture(t, {preyItems: [guard]});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 2, "the ranger's, then the second creature's own");
  assert.deepEqual([creatures.prey.system.resources.health.value, creatures.prey.system.resources.reaction.value], [19, 0], "4 less 3");
});

test("Superior Hunter's Prey: not offered for another creature's mark, nor with nobody else within 30 ft (Q47); the hit still lands", async t => {
  const {record, offers} = await huntersPreyFixture(t, {markedBy: "Actor.another-ranger"});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(offers.length, 0, "the mark isn't its own");

  const alone = await huntersPreyFixture(t, {others: {far: 12}});
  assert.equal(alone.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(alone.record.state.errors).slice(0, 1500));
  assert.equal(alone.offers.length, 0, "nobody to move the die to: not offered");
  assert.deepEqual(preyRolls(alone.playerRollRequests), [], "no die rolled for nobody");
  assert.deepEqual([alone.targetActor.system.resources.health.value, alone.creatures.far.system.resources.health.value], [22, 20]);
});

test("a retarget's `eligible`: only the creatures its predicate admits are offered and picked (Q47)", async t => {
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 1, turn: 0, started: true}};
  t.after(() => { globalThis.game = previous; });
  const undead = {range: 30, eligible: {equals: {path: "actor.system.details.type", value: "undead"}}};
  const picked = await huntersPreyFixture(t, {others: {prey: 3, other: 4, far: 12}, retarget: undead, types: {other: "undead", far: "undead"}});
  assert.equal(picked.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(picked.record.state.errors).slice(0, 1500));
  assert.deepEqual([picked.offers.length, ...[picked.creatures.prey, picked.creatures.other, picked.creatures.far]
    .map(actor => actor.system.resources.health.value)], [1, 20, 16, 20], "the one Undead within 30 ft takes it, unasked");
  const none = await huntersPreyFixture(t, {retarget: undead, types: {far: "undead"}});
  assert.deepEqual([none.offers.length, none.creatures.prey.system.resources.health.value], [0, 20], "none within 30 ft: not offered");
});

for ( const preyState of ["hidden", "dead"] ) test(`Superior Hunter's Prey: a ${preyState} creature within 30 ft isn't one its die can move to`, async t => {
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 1, turn: 0, started: true}};
  t.after(() => { globalThis.game = previous; });
  const {record, creatures} = await huntersPreyFixture(t, {others: {prey: 3, other: 4, far: 12}, preyState});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual([creatures.prey, creatures.other, creatures.far].map(actor => actor.system.resources.health.value), [20, 16, 20],
    "the only other creature in range takes it, unasked");
});

test("Rod of Lordly Might's Drain Life (converted): a reaction to its own hit heals its user half the Necrotic damage of the failed save", async t => {
  const fs = await import("node:fs");
  const read = name => JSON.parse(fs.readFileSync(`packs/_source/srd-items/rod-of-lordly-might-${name}.json`, "utf8"));
  const item = read("drain-life-11s9q2m1aai2eq00");
  const strike = async tags => {
    const fixture = counterattackFixture(t, {reactor: "source", items: [{id: item._id, type: item.type, name: item.name, system: item.system}]});
    fixture.action.system.definition.tags = tags;
    fixture.sourceActor.system.pools = [{id: "rod-of-lordly-might-drain-life", value: 1, max: 1}];
    fixture.sourceActor.system.resources.health.value = 10;
    const declared = await fixture.player.declareActionIntent(fixture.intent);
    return {...fixture, record: fixture.gm.getRecord(declared.resolutionId)};
  };
  const other = await strike([]);
  assert.deepEqual([other.record.state.status, other.offers.length], [RESOLUTION_STATE_STATUS.COMPLETED, 0], "not offered on another weapon's hit");
  const fixture = await strike(read("attack-dmgRodOfLordlyMi").system.definition.tags);
  const {record} = fixture;
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(fixture.offers.length, 1, "offered on its own hit");
  assert.deepEqual([fixture.targetActor.system.resources.health.value, fixture.sourceActor.system.resources.health.value], [15, 14],
    "the target fails DC 17 with 15: 6 from the hit and 9 Necrotic; its user regains 4, half of 9 rounded down");
});

test("a reaction's healing paid with Hit Point Dice (Lifedrinker's shape) reads its reactor's Hit Die outcomes: unrolled under maximum", async t => {
  const drink = {id: "drink", type: "action", name: "Drink", system: {active: true,
    definition: {schemaVersion: 1, id: "action:drink", label: "Drink", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      healing: [{id: "dice", healingType: "healing", appliesTo: "source", metadata: {hitDie: {count: 1, minimum: 1}},
        expression: {type: "dice", number: 1, faces: 8}}]},
    ruleElements: [{schemaVersion: 1, id: "drink", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}}}]}};
  const fixture = counterattackFixture(t, {reactor: "source", items: [drink]});
  fixture.sourceActor.system.resources.health.value = 10;
  fixture.sourceActor.hitDieOutcomes = () => ({maximum: true, factor: 1});
  const declared = await fixture.player.declareActionIntent(fixture.intent);
  const record = fixture.gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(fixture.offers.length, 1, "offered on its own hit");
  assert.equal(fixture.sourceActor.system.resources.health.value, 18, "its d8 unrolled: 8");
});

test("Superior Hunter's Prey: nothing to use straight from the sheet; its reaction is its feature's own Trigger", async () => {
  const fs = await import("node:fs");
  const files = fs.readdirSync("packs/_source/srd-items").filter(name => name.startsWith("superior-hunter-s-prey-"));
  assert.equal(files.length, 1, "no Action Item beside the feature");
  const feature = JSON.parse(fs.readFileSync(`packs/_source/srd-items/${files[0]}`, "utf8"));
  const trigger = feature.system.ruleElements.find(rule => rule.type === "Trigger");
  assert.deepEqual([feature.type, trigger.data.event, trigger.data.action.retarget], ["feature", "damage.applied", {range: 30}]);
});

/**
 * A cleric (the attacker, Wisdom 16) with the converted Improved Blessed Strikes and, unless `option` is false, its Potent
 * Spellcasting option; its attack a cantrip unless `cantrip` is false; other creatures at `others` ({id: rows below the
 * cleric}: 5 ft a row). `choose`: the Token its controller picks for the Temporary Hit Points.
 */
async function potentSpellcastingFixture(t, {option=true, cantrip=true, others={ally: 3, far: 14}, choose=null, targetChoice=null}={}) {
  const improved = convertItem({_id: "phbclcImprovedBl", name: "Improved Blessed Strikes", type: "feat", img: "icons/svg/item-bag.svg",
    effects: [], system: {source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: "improved-blessed-strikes",
      type: {value: "class"}, description: {value: "<p>Rule text.</p>"}, activities: {}}}).items[0];
  const potent = {id: "potent", type: "feature", name: "Potent Spellcasting", system: {active: true, ruleElements: []},
    flags: {wildpath: {source: {identifier: "blessed-strikes-potent-spellcasting"}}}};
  const fixture = counterattackFixture(t, {reactor: "source", queue: [{natural: 18, total: 22}], choose,
    items: [{id: improved._id, type: improved.type, name: improved.name, system: improved.system, flags: improved.flags},
      ...(option ? [potent] : [])]});
  if ( cantrip ) fixture.action.system.definition.tags = ["spell", "cantrip"];
  if ( targetChoice ) improved.system.ruleElements[0].data.action.targetChoice = targetChoice;
  fixture.sourceActor.system.abilities = {wits: {value: 16}};
  const creatures = Object.fromEntries(Object.entries(others).map(([id, rows]) => {
    const actor = withFoundryActorSystem(fakeActor(id, {system: {...targetActorSystem(), resources: {health: {value: 20, max: 20}}}}));
    const token = fakeTokenDocument({id: `${id}-token`, actor, scene: fixture.scene, offset: {i: 0, j: rows}});
    Object.assign(actor, {uuid: `${token.uuid}.Actor.${id}`, isToken: true, token, tokens: [token]});
    fixture.scene.tokens.push(token);
    return [id, actor];
  }));
  const declared = await fixture.player.declareActionIntent(fixture.intent);
  return {...fixture, creatures, record: fixture.gm.getRecord(declared.resolutionId)};
}

test("Potent Spellcasting (Improved Blessed Strikes): after its cantrip's damage, Temporary Hit Points to a creature its controller picks within 60 ft", async t => {
  const {record, offers, asked, creatures, sourceActor, targetActor} = await potentSpellcastingFixture(t, {choose: "ally-token"});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(offers.length, 1, "offered to the cleric's controller");
  assert.deepEqual(asked.map(request => request.payload.options.map(option => option.value)),
    [["source-token", "target-token", "ally-token"]], "itself first, then every creature within 60 ft, the one it damaged too");
  assert.equal(creatures.ally.system.resources.health.temp, 6, "twice its Wisdom modifier");
  assert.deepEqual([sourceActor, targetActor, creatures.far].map(actor => actor.system.resources.health.temp ?? 0), [0, 0, 0],
    "nobody else, not the creature its child was built on");
  assert.equal(targetActor.system.resources.health.value, 24, "the cantrip's own damage lands");

  // Only the creature it damaged within 60 ft: still asked, between it and itself.
  const alone = await potentSpellcastingFixture(t, {others: {far: 14}});
  assert.equal(alone.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(alone.record.state.errors).slice(0, 1500));
  assert.equal(alone.asked.length, 1, "the creature it damaged is still one to pick");
  assert.equal(alone.sourceActor.system.resources.health.temp, 6, "the default is itself");
});

test("Potent Spellcasting's pick: one candidate is taken unasked; with none it is not offered; a pick no longer a candidate fails the reaction", async t => {
  // Without itself, only the creature it damaged is within 60 ft.
  const one = await potentSpellcastingFixture(t, {others: {far: 14}, targetChoice: {from: "creatures", range: 60}});
  assert.equal(one.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(one.record.state.errors).slice(0, 1500));
  assert.deepEqual([one.asked.length, one.targetActor.system.resources.health.temp, one.sourceActor.system.resources.health.temp ?? 0],
    [0, 6, 0]);

  // Within 1 ft of it: nobody, not even the creature it damaged 5 ft away, so it is not offered (Q47).
  const none = await potentSpellcastingFixture(t, {targetChoice: {from: "creatures", range: 1}});
  assert.equal(none.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual([none.offers.length, none.asked.length], [0, 0]);
  assert.deepEqual([none.sourceActor, none.targetActor, none.creatures.ally].map(actor => actor.system.resources.health.temp ?? 0),
    [0, 0, 0]);

  // Its pick is hidden before the answer is resumed: no other creature takes its place.
  const stale = await potentSpellcastingFixture(t, {choose: (request, scene) => {
    scene.tokens.find(token => token.id === "ally-token").hidden = true;
    return "ally-token";
  }});
  assert.equal(stale.asked.length, 1);
  assert.equal((stale.record.state.results.reactions ?? []).some(entry => entry.childFailed), true, "it fails");
  assert.deepEqual([stale.sourceActor, stale.targetActor, stale.creatures.ally].map(actor => actor.system.resources.health.temp ?? 0),
    [0, 0, 0], "not the first candidate in its place");
});

test("a reaction's fixed target (targetChoice.from): itself, or the creature its event names, unasked; a malformed one is refused", async t => {
  const self = await potentSpellcastingFixture(t, {targetChoice: {from: "self"}});
  assert.equal(self.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(self.record.state.errors).slice(0, 1500));
  assert.deepEqual([self.asked.length, self.sourceActor.system.resources.health.temp], [0, 6]);
  const damaged = await potentSpellcastingFixture(t, {targetChoice: {from: "trigger-target"}});
  assert.equal(damaged.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(damaged.record.state.errors).slice(0, 1500));
  assert.deepEqual([damaged.asked.length, damaged.targetActor.system.resources.health.temp, damaged.sourceActor.system.resources.health.temp ?? 0],
    [0, 6, 0]);

  // A misspelt source, or picking creatures with no positive range, is refused rather than falling back.
  const paths = targetChoice => validateActionDefinition({schemaVersion: 1, id: "action:x", label: "X", targetChoice}).errors.map(entry => entry.path);
  assert.deepEqual([paths({from: "trigger_source"}), paths({from: "creatures"}), paths({from: "creatures", range: "far"}),
    paths({from: "creatures", range: 60}), paths({from: "self"}), paths({from: "around"})],
    [["targetChoice.from"], ["targetChoice.range"], ["targetChoice.range"], [], [], []]);
});

test("Potent Spellcasting (Improved Blessed Strikes): only with that option, and only after a cantrip", async t => {
  for ( const settings of [{option: false}, {cantrip: false}] ) {
    const {record, offers} = await potentSpellcastingFixture(t, settings);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    assert.equal(offers.length, 0, JSON.stringify(settings));
  }
});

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
async function afterCastFixture(t, {tags=["spell", "school:enchantment"], slot=true, slots=1, trigger, choose=null,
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
  const hub = createTestResolutionTransportHub({users: [{id: "gm-a", active: true, isGM: true, isActiveGM: true},
    {id: "player-a", active: true, isGM: false}]});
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
  const gm = createMultiplayerActionCoordinator({userId: "gm-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "gm-a"}),
    rollProviders: [{...gmProvider, execute: request => { gmRollRequests.push(request); return gmProvider.execute(request); }}],
    publishResult: post => { posted.push(post.resolutionId); },
    afterCompleted: async event => {
      completed.push(event);
      await onCompleted?.(event, automation);
      if ( !follow ) return void await reportActionCompleted(event, {automation, fromUuid: tokenOf});
      followUps.push(actionCompletedFollowUps(event, {automation, fromUuid: tokenOf, onError: error => { throw error; }}));
      return followUps.at(-1);
    },
    actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent, senderUserId: envelope.senderUserId,
      game, persistencePort})});
  automation = createFoundryAutomationDispatcher({game, coordinator: gm, fromUuid: globalThis.fromUuid, logger,
    resolveAction: options => foundryActionIntentToStagedOptions({...options, game, persistencePort})});
  const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: "gm-a",
    transport: hub.createEndpoint({userId: "player-a"}), rollProviders: [playerRolls],
    promptPorts: [createTestPromptAdapter({id: "after-cast-choice", queue: Array.from({length: 8}, () => request => {
      asked.push(request);
      // Its "you can" (an Action's configuration), as offered (or as `configure` answers it); then the creature it picks.
      if ( (request.type === "action-configuration") && configure ) return configure(request);
      if ( (request.type === "target-refinement") && refine ) return refine(request);
      if ( request.type === "action-configuration" ) return {choices: Object.fromEntries(request.payload.requests
        .map(entry => [entry.id, entry.defaultValue]))};
      return {choices: {[request.payload.id]: choose ?? request.payload.defaultValue}};
    })})]});
  gm.register();
  player.register();
  // The scene as it stands when the spell is cast (a creature dead, Unaffected).
  prepare?.({...fixture, ...creatures});
  const declared = await player.declareActionIntent(fixture.intent);
  return {...fixture, ...creatures, declared, record: gm.getRecord(declared.resolutionId), completed, asked, gmRollRequests, automation, tokenOf,
    persistencePort, gm, player, followUps, posted};
}

/** A Beguiling Magic-shaped Trigger: after an Enchantment or Illusion spell cast with a slot, a save by a creature picked within 60 ft. */
const AFTER_CAST_SAVE = Object.freeze({kind: "automation", event: "action.completed",
  match: {tagsAll: ["cast", "slot"], tagsAny: ["school:enchantment", "school:illusion"]},
  action: {schemaVersion: 1, id: "action:after-cast", label: "After Cast", costs: {allOf: []}, range: {type: "ranged", normal: {value: 60, unit: "ft"}},
    targeting: {type: "single", required: true, count: 1}, targetChoice: {from: "creatures", range: 60},
    save: {ability: "presence", dc: {value: 30}},
    damage: [{id: "rider", expression: {type: "constant", value: 5}, damageType: "psychic", provenance: "feature-base",
      saveOutcomePolicy: {success: "none", failure: "full"}}]}});

test("action.completed: an automatic Trigger's cost and restore worked out from the event read the spell's level", async t => {
  const level = {type: "context", path: "event.data.castLevel"};
  const definition = {schemaVersion: 1, id: "action:charm", label: "Charm", tags: ["spell", "school:enchantment"], metadata: {spellLevel: 2},
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "bolt", expression: {type: "constant", value: 1}, damageType: "psychic", provenance: "spell-base"}]};
  const trigger = {kind: "automation", event: "action.completed", match: {tagsAll: ["cast"]},
    action: {schemaVersion: 1, id: "action:ward", label: "Ward", range: {type: "self"}, targeting: {type: "self"},
      costs: {allOf: [{capability: "charges", amount: 1, amountExpression: level}]},
      restores: [{resourceId: "ward", amount: 1, amountExpression: level}]}};
  const {record, sourceActor} = await afterCastFixture(t, {trigger, definition, slot: false,
    pools: [{id: "charges", value: 5, max: 5}, {id: "ward", value: 0, max: 10}]});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  const pool = id => sourceActor.system.pools.find(entry => entry.id === id)?.value;
  assert.deepEqual([pool("charges"), pool("ward")], [3, 2], "2 spent and 2 gained: the event reaches an automatic Trigger's Action");
});

test("damage.taken: an effect's own Trigger with endsEffect (Oil) burns once on Fire, ending its effect first, so its own Fire cannot set it off again", async t => {
  const burning = {schemaVersion: 1, id: "burning", type: "Trigger", data: {event: "damage.taken", endsEffect: true,
    predicate: {equals: {path: "event.data.damageTaken.fire", value: true}},
    action: {schemaVersion: 1, id: "action:burning", label: "Burning", costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"},
      damage: [{id: "burn", expression: {type: "constant", value: 5}, damageType: "fire", provenance: "feature-base"}]}}};
  const bolt = damageType => ({schemaVersion: 1, id: "action:bolt", label: "Bolt", tags: ["spell"],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "bolt", expression: {type: "constant", value: 1}, damageType, provenance: "spell-base"}]});
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  for ( const [damageType, health, left] of [["fire", 24, []], ["cold", 29, ["oiled"]]] ) {
    let dying = null;
    const deleted = [];
    const {record, targetActor} = await afterCastFixture(t, {definition: bolt(damageType), slot: false, trigger: {event: "turn.started"},
      prepare: ({game, targetActor: oiled}) => {
        oiled.effects = [{id: "oiled", name: "Oiled", system: {ruleElements: [burning]}}];
        oiled.deleteEmbeddedDocuments = async (type, ids) => {
          deleted.push([type, ...ids]);
          oiled.effects = oiled.effects.filter(effect => !ids.includes(effect.id));
        };
        dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false})});
      },
      onCompleted: (event, automation) => {
        globalThis.game = {wildpath: {automation}};
        return dying.afterResolution(event);
      }});
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    assert.equal(targetActor.system.resources.health.value, health, `${damageType}: the bolt's 1, and 5 more only on Fire, once`);
    assert.deepEqual(targetActor.effects.map(effect => effect.id), left, `${damageType}: the effect ends only as it burns`);
    assert.deepEqual(deleted, (damageType === "fire") ? [["ActiveEffect", "oiled"]] : []);
  }
});

test("the SRD Hydra's heads: 25 damage in one turn loses one, its turn end grows two for each unless it took Fire, none left is death, and Multiattack bites once a head", async t => {
  const hydra = JSON.parse(readFileSync(new URL("../packs/_source/srd-creatures/hydra-mmHydra000000000.json", import.meta.url), "utf8"));
  const heads = hydra.items.find(item => item.name === "Multiple Heads");
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  let dying = null;
  const {record, sourceActor, sourceToken, automation, followUps, completed, game} = await afterCastFixture(t, {slot: false, follow: true,
    definition: hydra.items.find(item => item.name === "Multiattack").system.definition, trigger: {event: "turn.started"},
    pools: [{id: "heads", value: 5, max: 20}, {id: "heads-lost", value: 0, max: 20}, {id: "multiattack-bite", value: 0, max: 20}],
    actions: [{id: "multiple-heads", type: "feature", name: heads.name, system: {active: true, ruleElements: heads.system.ruleElements}}],
    prepare: ({game, sourceActor: creature}) => {
      game.combat = {id: "combat", started: true, round: 1, turn: 0};
      creature.system.resources.health = {value: 100, max: 184};
      creature.flags = {};
      creature.update = async data => {
        for ( const [path, value] of Object.entries(data) ) {
          const keys = path.split(".");
          const last = keys.pop();
          keys.reduce((node, key) => (node[key] ??= {}), creature)[last] = value;
        }
      };
      creature.unsetFlag = async (scope, key) => { delete creature.flags[scope]?.[key]; };
      dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false})});
    }});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  game.wildpath = {automation, dying};
  globalThis.game = game;
  const pool = id => sourceActor.system.pools.find(entry => entry.id === id).value;
  assert.equal(pool("multiattack-bite"), 5, "Multiattack fills one Bite for each of its 5 heads");
  const settled = () => Promise.all(followUps.map(entry => entry.holdUntil));
  const hit = async (amount, type="slashing", turn=null) => {
    if ( turn !== null ) game.combat.turn = turn;
    await dying.afterPlans(sourceActor, [{type: "durabilityDamage", plan: {type: "durabilityDamage", amount, from: 100, to: 100 - amount,
      metadata: {damageResult: {byDamageType: {[type]: amount}}}}}]);
    await settled();
  };
  const turnEnd = async () => {
    await automation.dispatch("turn.ended", {actor: sourceActor, token: sourceToken});
    await settled();
    await dying.onTurnEnd({combatant: {actor: sourceActor}});
  };
  await hit(25);
  assert.deepEqual([pool("heads"), pool("heads-lost")], [4, 1], "25 in one turn: a head dies");
  await hit(24, "slashing", 1);
  assert.deepEqual([pool("heads"), pool("heads-lost")], [4, 1], "24 is not enough");
  await hit(1);
  assert.deepEqual([pool("heads"), pool("heads-lost")], [3, 2], "24 and 1 more in the same turn: a head dies");
  await hit(24, "slashing", 2);
  await hit(1, "slashing", 3);
  assert.deepEqual([pool("heads"), pool("heads-lost")], [3, 2], "24 and 1 in two turns: none dies");
  await turnEnd();
  assert.deepEqual([pool("heads"), pool("heads-lost"), sourceActor.system.resources.health.value], [7, 0, 120],
    "its turn end grows two for each of the two that died, and heals 20");
  await turnEnd();
  assert.deepEqual([pool("heads"), sourceActor.system.resources.health.value], [7, 120], "none died since: nothing grows");
  await hit(30, "fire", 4);
  assert.deepEqual([pool("heads"), pool("heads-lost"), sourceActor.flags.wildpath.damageTaken], [6, 1, {fire: true}]);
  await turnEnd();
  assert.deepEqual([pool("heads"), pool("heads-lost"), sourceActor.system.resources.health.value], [6, 0, 120],
    "Fire since its last turn: none grows, and the dead one stays dead");
  assert.deepEqual(sourceActor.flags.wildpath.damageTaken, undefined, "the Fire counted until its turn end");
  await hit(25, "slashing", 5);
  await turnEnd();
  assert.deepEqual([pool("heads"), pool("heads-lost")], [7, 0], "Fire before its last turn end no longer stops it");
  const ids = () => completed.map(event => event.state?.actionDefinition?.id);
  assert.ok(!ids().includes("action:multiple-heads-none"));
  for ( let turn = 6; turn < 13; turn++ ) await hit(25, "slashing", turn);
  assert.equal(pool("heads"), 0);
  assert.ok(ids().includes("action:multiple-heads-none"), "its last head gone, it is given the Dead condition");
});

test("action.completed: after its creature's own cast, its Trigger acts on the creature its player picks, which rolls its own save", async t => {
  const {record, completed, asked, ally, far, targetActor, sourceActor, gmRollRequests, automation, tokenOf} = await afterCastFixture(t, {trigger: AFTER_CAST_SAVE,
    choose: "ally-token"});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(targetActor.system.resources.health.value, 29, "the spell itself lands");
  assert.deepEqual(asked.map(request => request.payload.options.map(option => option.value)), [["target-token", "ally-token"]],
    "every creature within 60 ft but itself, asked of its player");
  assert.equal(ally.system.resources.health.value, 15, "the creature picked fails its save and takes the rider");
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value, sourceActor.system.resources.health?.value],
    [29, 20, undefined], "nobody else");
  const save = gmRollRequests.find(request => request.type === "saving-throw");
  assert.deepEqual(save?.modifiers?.map(entry => entry.value), [5], "its own Presence save bonus, prepared as a target before the pick");
  // The follow-up is the authority's: it completes but reports nothing itself, so it never answers its own completion.
  assert.deepEqual(completed.map(event => event.used), [true, false]);

  // The same completion again (a duplicate dispatch) runs nothing: its run is keyed by the completed resolution.
  await reportActionCompleted(completed[0], {automation, fromUuid: tokenOf});
  assert.deepEqual([ally.system.resources.health.value, asked.length], [15, 1], "once, however often its completion is reported");
});

test("action.completed: a Trigger answers only the casts its tags name; a Trigger without tags never answers its own follow-up", async t => {
  for ( const [settings, why] of [[{tags: ["spell", "school:evocation"]}, "another school"], [{slot: false}, "no slot spent"],
    [{tags: ["school:enchantment"]}, "not a spell"]] ) {
    const {record, completed, ally, asked} = await afterCastFixture(t, {trigger: AFTER_CAST_SAVE, choose: "ally-token", ...settings});
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, why);
    assert.deepEqual([completed.length, asked.length, ally.system.resources.health.value], [1, 0, 20], why);
  }
  // "You can" (a `use` choice, its Item set to Ask) is asked of the player whose cast it follows, before the pick.
  const use = {id: "use", type: "option", label: "Use", required: true, defaultValue: "use", options: [{id: "use", label: "Use it", value: "use"},
    {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const asking = await afterCastFixture(t, {trigger: {...AFTER_CAST_SAVE, action: {...AFTER_CAST_SAVE.action, configuration: [use]}},
    choose: "ally-token", policy: "ask"});
  assert.deepEqual([asking.asked.map(request => request.type), asking.ally.system.resources.health.value],
    [["action-configuration", "choice"], 15]);
  const any = await afterCastFixture(t, {trigger: {...AFTER_CAST_SAVE, match: {}}, choose: "ally-token"});
  assert.deepEqual([any.completed.length, any.ally.system.resources.health.value], [2, 15], "its follow-up ran once, and only once");
  // No slot to pay with: the cast fails and reports nothing.
  const failed = await afterCastFixture(t, {trigger: AFTER_CAST_SAVE, choose: "ally-token", slots: 0});
  assert.notEqual(failed.record?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual([failed.completed.length, failed.ally.system.resources.health.value], [0, 20]);
});

test("action.completed: nothing asked when it can't be paid for or nobody it may pick lives; only a prepared creature is picked; the spell's own target", async t => {
  const use = {id: "use", type: "option", label: "Use", required: true, defaultValue: "use", options: [{id: "use", label: "Use it", value: "use"},
    {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const paid = {...AFTER_CAST_SAVE, action: {...AFTER_CAST_SAVE.action, costs: {allOf: [{capability: "after-cast", amount: 1}]},
    configuration: [use]}};
  // Its pool spent (once per Long Rest): skipped, not asked "you can" and the pick only to be refused.
  const spent = await afterCastFixture(t, {trigger: paid, choose: "ally-token", policy: "ask", pools: [{id: "after-cast", value: 0, max: 1}]});
  assert.equal(spent.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual([spent.asked.length, spent.completed.length, spent.ally.system.resources.health.value], [0, 1, 20]);
  const ready = await afterCastFixture(t, {trigger: paid, choose: "ally-token", policy: "ask", pools: [{id: "after-cast", value: 1, max: 1}]});
  assert.deepEqual([ready.asked.length, ready.ally.system.resources.health.value], [2, 15], "with a use left, as before");

  // Only dead creatures within range: skipped as when nobody is there, not asked and then refused.
  const dead = await afterCastFixture(t, {trigger: {...AFTER_CAST_SAVE, action: {...AFTER_CAST_SAVE.action, configuration: [use]}},
    choose: "ally-token", policy: "ask", prepare: ({ally, targetActor}) => {
      for ( const actor of [ally, targetActor] ) actor.statuses = new Set(["dead"]);
    }});
  assert.equal(dead.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual([dead.asked.length, dead.completed.length], [0, 1]);

  // A creature in range but not prepared with its save (Unaffected by it) is never offered: the save would roll without
  // its bonus and roll modes.
  const unprepared = await afterCastFixture(t, {trigger: AFTER_CAST_SAVE, choose: "ally-token", prepare: ({ally}) => {
    ally.unaffectingRule = () => ({id: "unaffected"});
  }});
  assert.deepEqual([unprepared.asked.length, unprepared.ally.system.resources.health.value, unprepared.targetActor.system.resources.health.value],
    [0, 20, 24], "only the spell's target was prepared, so it takes the rider");

  // `trigger-target`: the completed Action's own target, not its caster.
  const onTarget = await afterCastFixture(t, {trigger: {kind: "automation", event: "action.completed", match: {tagsAll: ["cast"]},
    action: {schemaVersion: 1, id: "action:after-cast-target", label: "After Cast", costs: {allOf: []},
      range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
      targetChoice: {from: "trigger-target"},
      damage: [{id: "rider", expression: {type: "constant", value: 5}, damageType: "psychic", provenance: "feature-base"}]}}});
  assert.deepEqual([onTarget.targetActor.system.resources.health.value, onTarget.ally.system.resources.health.value,
    onTarget.sourceActor.system.resources.health?.value], [24, 20, undefined]);
});

/** A "when you cast" rider (Q24): AFTER_CAST_SAVE on `action.cast`, which a countered cast reaches too. */
const WHEN_CAST_SAVE = Object.freeze({...AFTER_CAST_SAVE, event: "action.cast"});

/** The fixture's cast as a counter left it (cancelled, nothing paid), reported as the coordinator's afterCancelled is. */
const counteredCast = (fixture, id, code="COUNTERED") => ({resolutionId: id, used: true, initiatorUserId: "player-a",
  options: {actor: fixture.sourceActor}, state: {...fixture.record.state, id, status: RESOLUTION_STATE_STATUS.CANCELLED, results: {},
    warnings: [{code, reason: "Counterspell stopped it."}]}});

test("action.cast: a completed cast runs its \"when you cast\" Trigger once, as it runs an \"after\" one", async t => {
  const {record, ally, completed, automation, tokenOf} = await afterCastFixture(t, {trigger: WHEN_CAST_SAVE, choose: "ally-token"});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(ally.system.resources.health.value, 15, "the creature picked fails its save and takes the rider");
  await reportActionCompleted(completed[0], {automation, fromUuid: tokenOf});
  assert.equal(ally.system.resources.health.value, 15, "once, however often its completion is reported");
});

test("action.cast: a countered cast still runs a \"when you cast\" Trigger, as cast with the slot it would have spent; never an \"after\" one (Q24, Q97)", async t => {
  const when = await afterCastFixture(t, {trigger: WHEN_CAST_SAVE, choose: "ally-token"});
  const slot = when.sourceActor.system.pools.find(pool => pool.id === "spell-slot.1");
  // Its Action back, as when a counter answers (before the cast is paid for); its slot spent by the completed cast, so a
  // countered one now would have had none to be cast with.
  when.sourceActor.system.resources.action.value = 1;
  assert.equal(slot.value, 0);
  assert.deepEqual(counteredCastEvent(counteredCast(when, "countered:0")).tags.filter(tag => ["cast", "slot", "countered"].includes(tag)),
    ["cast", "countered"]);
  slot.value = 1;
  const cast = counteredCastEvent(counteredCast(when, "countered:1"));
  assert.deepEqual(cast.tags.filter(tag => ["cast", "slot", "countered"].includes(tag)), ["cast", "slot", "countered"],
    "the slot that would have paid, though a counter spends none (Q97 (b) default)");
  assert.equal(slot.value, 1, "worked out, not spent");
  await reportCountered(counteredCast(when, "countered:1"), cast, {automation: when.automation, fromUuid: when.tokenOf});
  assert.equal(when.ally.system.resources.health.value, 10, "its rider runs on the countered cast");
  await reportCountered(counteredCast(when, "countered:1"), cast, {automation: when.automation, fromUuid: when.tokenOf});
  assert.equal(when.ally.system.resources.health.value, 10, "keyed by the countered resolution: once");

  // An "after you cast" Trigger: the counter never reaches it.
  const after = await afterCastFixture(t, {trigger: AFTER_CAST_SAVE, choose: "ally-token"});
  after.sourceActor.system.pools.find(pool => pool.id === "spell-slot.1").value = 1;
  after.sourceActor.system.resources.action.value = 1;
  const afterCast = counteredCastEvent(counteredCast(after, "countered:2"));
  assert.deepEqual(await reportCountered(counteredCast(after, "countered:2"), afterCast, {automation: after.automation, fromUuid: after.tokenOf}), []);
  assert.equal(after.ally.system.resources.health.value, 15, "only its completed cast's rider");

  // A GM's cancel, or a countered Action that is no cast, reports nothing (Q97 (c) default).
  assert.equal(counteredCastEvent(counteredCast(when, "cancelled:1", "RESOLUTION_CANCELLED_BY_GM")), null);
  const strike = counteredCast(when, "countered:3");
  strike.state.actionDefinition = {...strike.state.actionDefinition, tags: ["weapon"]};
  assert.equal(counteredCastEvent(strike), null);
});

test("reportActionCompleted: a completed cast reports action.cast before action.completed, under one key; anything else only action.completed", async () => {
  const dispatched = [];
  const automation = {dispatch: async (type, event) => { dispatched.push([type, event.key]); return []; }};
  const actor = {id: "a", uuid: "Actor.a"};
  await reportActionCompleted({resolutionId: "cast:1", options: {actor}, state: {id: "cast:1", actionDefinition: {id: "action:charm",
    tags: ["spell"]}, source: {}}}, {automation, fromUuid: async () => null});
  await reportActionCompleted({resolutionId: "strike:1", options: {actor}, state: {id: "strike:1", actionDefinition: {id: "action:strike",
    tags: ["weapon"]}, source: {}}}, {automation, fromUuid: async () => null});
  assert.deepEqual(dispatched, [["action.cast", "cast:1"], ["action.completed", "cast:1"], ["action.completed", "strike:1"]]);
});

test("reportReactionCompleted: a reaction reports action.cast for a spell and action.completed, on behalf of its reactor's user; not a declined one", async () => {
  const dispatched = [];
  const automation = {dispatch: async (type, event) => { dispatched.push([type, event.key, event.actor?.uuid, event.initiatorUserId,
    event.tags.filter(tag => ["cast", "spell"].includes(tag)), event.token]); return []; }};
  const actor = {id: "a", uuid: "Actor.a"};
  const shield = {id: "shield:1", status: RESOLUTION_STATE_STATUS.COMPLETED, actionDefinition: {id: "action:shield", tags: ["spell"]},
    source: {tokenRef: "Scene.s.Token.t"}};
  const fromUuid = async uuid => (uuid === "Scene.s.Token.t") ? "token" : null;
  await reportReactionCompleted({resolutionId: "shield:1", state: shield, actor, initiatorUserId: "player-a"}, {automation, fromUuid});
  // "Not now" on its configuration: it did nothing.
  await reportReactionCompleted({resolutionId: "shield:2", state: {...shield, id: "shield:2", configuration: {trace: [{status: "decline",
    data: {declined: true}}]}}, actor, initiatorUserId: "player-a"}, {automation, fromUuid});
  await reportReactionCompleted({resolutionId: "parry:1", state: {...shield, id: "parry:1", actionDefinition: {id: "action:parry", tags: ["weapon"]}},
    actor, initiatorUserId: "player-a"}, {automation, fromUuid});
  assert.deepEqual(dispatched, [["action.cast", "shield:1", "Actor.a", "player-a", ["spell", "cast"], "token"],
    ["action.completed", "shield:1", "Actor.a", "player-a", ["spell", "cast"], "token"],
    ["action.completed", "parry:1", "Actor.a", "player-a", [], "token"]],
  "a completed cast's events (Beguiling Magic's \"after you cast\" too), keyed by the reaction's own resolution; a Parry's completion only");
});

test("the Actions and Triggers a completed reaction starts know the attack it answered (its ancestry)", async () => {
  const seen = [];
  const automation = {dispatch: async (type, {ancestry}) => { seen.push([type, ancestry]); return []; },
    useActions: async ({ancestry}) => { seen.push(["use", ancestry]); return []; }};
  const ancestry = [{id: "attack:1"}];
  await reportReactionCompleted({resolutionId: "draw:1", actor: {id: "a", uuid: "Actor.a"}, state: {id: "draw:1", ancestry, source: {},
    status: RESOLUTION_STATE_STATUS.COMPLETED, targets: [{tokenId: "orc"}], actionDefinition: {id: "action:draw", uses: [{action: "action:shout", target: "same"}]}}},
  {automation, fromUuid: async () => null});
  assert.deepEqual(seen, [["use", ancestry], ["action.completed", ancestry]]);
});

test("reportReactionCompleted: a use with when \"missed\" runs only once the attack it answers missed the creature its event names", async () => {
  const calls = [];
  const automation = {dispatch: async () => [], useActions: async options => { calls.push(options.uses.map(use => use.actionId)); return []; }};
  const ally = {actorId: "ally", tokenId: "ally-token"};
  const attacker = {actorId: "orc", tokenId: "orc-token"};
  const child = {id: "glory:1", status: RESOLUTION_STATE_STATUS.COMPLETED, source: {}, targets: [attacker],
    sourceEvent: {targets: [ally]}, actionDefinition: {id: "action:glory", uses: [{action: "common:opportunity", target: "same", when: "missed"},
      {action: "action:shout", target: "same"}]}};
  const outcome = (hits, misses) => ({results: {attackResolution: {hits: hits.map(target => ({target})), misses: misses.map(target => ({target}))}}});
  const run = parent => reportReactionCompleted({resolutionId: child.id, state: child, parent, actor: {id: "a", uuid: "Actor.a"}},
    {automation, fromUuid: async () => null});
  await run(outcome([], [ally]));
  await run(outcome([ally], []));
  await run(null);
  assert.deepEqual(calls, [["common:opportunity", "action:shout"], ["action:shout"], ["action:shout"]],
    "missed: both; still hit, or nothing answered: only the plain use");
  // Its own event's creature, by Token: another creature's miss is not its miss.
  assert.equal(answeredMissed(child, outcome([], [{actorId: "ally", tokenId: "other-token"}])), false);
  assert.equal(answeredMissed(child, {results: {}}), false, "no attack");
  // Two rolls at one creature (rays): only the one its event showed (the one lowered) counts, the other still hitting.
  const ray = (target, instance) => ({target, targetContext: {instance}});
  const rays = {...child, sourceEvent: {targets: [ally], data: {attackResults: [ray(ally, 1)]}}};
  const both = (hits, misses) => ({results: {attackResolution: {hits, misses}}});
  assert.equal(answeredMissed(rays, both([ray(ally, 0)], [ray(ally, 1)])), true, "its ray lowered to a miss, the other still hitting");
  assert.equal(answeredMissed(rays, both([ray(ally, 1)], [ray(ally, 0)])), false, "its ray still hits");
  // An Action that answers nothing never runs it.
  assert.deepEqual(usedDefinitionActions(child).map(use => use.actionId), ["action:shout"]);
});

test("the coordinator hands a completed reaction's creature and its reactor's user to afterChildCompleted; the runtime reports its cast there", async t => {
  const children = [];
  const resumed = [];
  const {player, gm, intent} = counterattackFixture(t, {afterChild: async event => { children.push(event); },
    afterResumed: async event => { resumed.push(event); }});
  const declared = await player.declareActionIntent(intent);
  assert.equal(gm.getRecord(declared.resolutionId)?.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(children.map(child => [child.state.actionDefinition?.label, Boolean(child.actor?.uuid), child.initiatorUserId]),
    [["Counterattack", true, "gm-a"]], "the GM answered the target's counterattack");
  // Then, once, the Action it answered as it resumed (its attack judged again), for its uses and Triggers.
  assert.deepEqual(resumed.map(event => [event.state.id === children[0].state.id, Boolean(event.actor?.uuid), event.initiatorUserId,
    event.parent?.id === declared.resolutionId, event.parent?.results?.attackResolution?.hits?.length]), [[true, true, "gm-a", true, 1]]);
  const runtime = readFileSync(new URL("../module/resolvers/foundry-multiplayer-runtime.mjs", import.meta.url), "utf8");
  assert.match(runtime, /afterChildResumed: \(\{resolutionId, state, parent, actor, initiatorUserId\}\) => \{\s*reportReactionCompleted\(\{resolutionId, state, parent, actor, initiatorUserId\}/u);
});

/** A Faithful Hound-shaped Trigger: as its creature's turn starts, a save by one creature around it its controller picks. */
const TURN_PICK = Object.freeze({kind: "automation", event: "turn.started", around: {radius: 20, affects: "others"},
  action: {...AFTER_CAST_SAVE.action, id: "action:turn-pick", targetChoice: {from: "around"}}});

test("turn.started: one of those its around reaches, picked by its creature's owner (not the GM listed first), only that one takes it", async t => {
  const use = {id: "use", type: "option", label: "Use", required: true, defaultValue: "use", options: [{id: "use", label: "Use it", value: "use"},
    {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const {asked, ally, far, targetActor, sourceActor, sourceToken, automation} = await afterCastFixture(t,
    {trigger: {...TURN_PICK, action: {...TURN_PICK.action, configuration: [use]}}, choose: "ally-token", policy: "ask"});
  const states = await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual(states.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED],
    "not cancelled waiting on a GM who has no say in it");
  assert.deepEqual(asked.map(request => request.type), ["action-configuration", "choice"], "its \"you can\" and its pick, asked of its player");
  assert.deepEqual(asked[1].payload.options.map(option => option.value), ["target-token", "ally-token"], "only those within 20 feet");
  assert.deepEqual([ally.system.resources.health.value, targetActor.system.resources.health.value, far.system.resources.health.value],
    [15, 29, 20], "the one picked fails its save; nobody else");
});

test("a Trigger's Action that refines its targets keeps that and its count: its creature's player picks among those it reaches (AL P10)", async t => {
  const {targetChoice: _picked, ...save} = AFTER_CAST_SAVE.action;
  const storm = (targeting, refine=null) => afterCastFixture(t, {refine, trigger: {kind: "automation", event: "turn.started",
    around: {radius: 20, affects: "others"}, action: {...save, id: "action:storm", targeting: {type: "multiple", required: true, ...targeting}}}});
  const healths = ({targetActor, ally, far}) => [targetActor, ally, far].map(actor => actor.system.resources.health.value);
  // "One creature of your choice" of the two within 20 feet: its player is asked, both ticked, and spares the target.
  const picked = await storm({count: 1, refinementPolicy: {requiresSelection: true}}, request => ({decisions: [{operation: "deselect",
    targetId: request.payload.candidates.find(candidate => candidate.target?.tokenId === "target-token").id}]}));
  const states = await picked.automation.dispatch("turn.started", {actor: picked.sourceActor, token: picked.sourceToken});
  assert.deepEqual(states.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED], JSON.stringify(states[0]?.errors ?? []).slice(0, 800));
  const refinement = picked.asked.find(request => request.type === "target-refinement");
  assert.deepEqual(refinement?.payload.candidates.map(candidate => [candidate.target?.tokenId, candidate.selected]),
    [["target-token", true], ["ally-token", true]], "asked of its player, not the GM");
  assert.deepEqual(healths(picked), [29, 15, 20], "only the one kept fails its save (the target took the cast's 1 before)");
  // "Six creatures" with two in reach: both, unasked; its minimum never asks for more than it reaches.
  const six = await storm({count: 6, refinementPolicy: {minSelections: 6}});
  const both = await six.automation.dispatch("turn.started", {actor: six.sourceActor, token: six.sourceToken});
  assert.deepEqual(both.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED], JSON.stringify(both[0]?.errors ?? []).slice(0, 800));
  assert.deepEqual([six.asked.some(request => request.type === "target-refinement"), ...healths(six)], [false, 24, 15, 20]);
  // Without a refinementPolicy its count is not a limit: every creature it reaches, as before.
  const plain = await storm({count: 1});
  await plain.automation.dispatch("turn.started", {actor: plain.sourceActor, token: plain.sourceToken});
  assert.deepEqual(healths(plain), [24, 15, 20]);
  // A count worked out (a table by level) is worked out as for a click: one of the two is kept, its player asked; one of
  // six, with no minimum written, still never asks for more than the two it reaches.
  const table = value => ({type: "table", key: {type: "constant", value: 1}, rows: {0: value}, default: value});
  const tabled = await storm({count: table(1), refinementPolicy: {}}, request => ({decisions: [{operation: "deselect",
    targetId: request.payload.candidates.find(candidate => candidate.target?.tokenId === "target-token").id}]}));
  await tabled.automation.dispatch("turn.started", {actor: tabled.sourceActor, token: tabled.sourceToken});
  assert.deepEqual([tabled.asked.some(request => request.type === "target-refinement"), ...healths(tabled)], [true, 29, 15, 20]);
  const sixTabled = await storm({count: table(6), refinementPolicy: {}});
  await sixTabled.automation.dispatch("turn.started", {actor: sixTabled.sourceActor, token: sixTabled.sourceToken});
  assert.deepEqual([sixTabled.asked.some(request => request.type === "target-refinement"), ...healths(sixTabled)], [false, 24, 15, 20]);
});

test("playerOf: a creature's first active non-GM owner, else none", () => {
  const actor = {testUserPermission: (user, level) => (level === "OWNER") && ["gm", "away", "player"].includes(user.id)};
  const users = list => ({users: {values: () => list}});
  assert.equal(playerOf(users([{id: "gm", active: true, isGM: true}, {id: "away", active: false}, {id: "other", active: true},
    {id: "player", active: true}]), actor), "player");
  assert.equal(playerOf(users([{id: "gm", active: true, isGM: true}]), actor), null);
  assert.equal(playerOf({}, actor), null);
});

test("turn.started: another creature's aura with a \"can\" (on: \"others\") is asked of that aura's owner, not the GM listed first", async t => {
  const use = {id: "use", type: "option", label: "Use", required: true, defaultValue: "use", options: [{id: "use", label: "Use it", value: "use"},
    {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const {targetChoice: _picked, ...lethargy} = AFTER_CAST_SAVE.action;
  const {asked, targetActor, targetToken, automation} = await afterCastFixture(t, {policy: "ask", trigger: {kind: "automation",
    event: "turn.started", around: {radius: 20, affects: "others", on: "others"}, action: {...lethargy, id: "action:lethargy", configuration: [use]}}});
  const states = await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.deepEqual(states.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED], "not cancelled waiting on the GM");
  assert.deepEqual(asked.map(request => request.type), ["action-configuration"], "its \"can\", asked of the aura's player");
  assert.equal(targetActor.system.resources.health.value, 24, "the creature starting its turn there fails its save");
});

test("a declined \"you can\" does nothing: its save is never rolled, on a creature it reaches or one it picks", async t => {
  const notNow = {id: "use", type: "option", label: "Use", required: true, defaultValue: "decline", options: [{id: "use", label: "Use it", value: "use"},
    {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const {targetChoice: _picked, ...lethargy} = AFTER_CAST_SAVE.action;
  const aura = await afterCastFixture(t, {policy: "ask", trigger: {kind: "automation", event: "turn.started",
    around: {radius: 20, affects: "others", on: "others"}, action: {...lethargy, id: "action:lethargy", configuration: [notNow]}}});
  const states = await aura.automation.dispatch("turn.started", {actor: aura.targetActor, token: aura.targetToken});
  assert.deepEqual(states.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED]);
  assert.deepEqual(aura.asked.map(request => request.type), ["action-configuration"]);
  assert.deepEqual([aura.gmRollRequests.length, aura.targetActor.system.resources.health.value], [0, 29], "no save rolled, no damage");

  const hound = await afterCastFixture(t, {trigger: {...TURN_PICK, action: {...TURN_PICK.action, configuration: [notNow]}},
    choose: "ally-token", policy: "ask"});
  const bitten = await hound.automation.dispatch("turn.started", {actor: hound.sourceActor, token: hound.sourceToken});
  assert.deepEqual(bitten.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED]);
  // shortcut: its pick (targetChoice) is still asked, the declined Action keeping whom it is aimed at, as before; upgrade
  // by skipping the pick of an Action that does nothing.
  assert.deepEqual(hound.asked.map(request => request.type), ["action-configuration", "choice"]);
  assert.deepEqual([hound.gmRollRequests.length, hound.ally.system.resources.health.value, hound.targetActor.system.resources.health.value],
    [0, 20, 29], "the one picked rolls no save and takes nothing");
});

test("a declined \"you can\" keeps nothing the runtime prepared from its Action as written: no concentration ended, no area left or moved, no teleport, no check's effect spent", async t => {
  const {configuredOptions} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const notNow = {id: "use", type: "option", label: "Use", required: true, defaultValue: "decline", options: [{id: "use", label: "Use it", value: "use"},
    {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const {targetChoice: _picked, ...lethargy} = AFTER_CAST_SAVE.action;
  const aura = await afterCastFixture(t, {policy: "ask", trigger: {kind: "automation", event: "turn.started",
    around: {radius: 20, affects: "others", on: "others"}, action: {...lethargy, id: "action:lethargy", configuration: [notNow],
      check: {skill: "athletics", dc: {value: 15}},
      effects: [{id: "slowed", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure", concentration: true}]}}});
  const states = await aura.automation.dispatch("turn.started", {actor: aura.targetActor, token: aura.targetToken});
  assert.deepEqual(states.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED]);
  const declined = aura.completed.at(-1);
  assert.ok(Array.isArray(declined.options.endsConcentration), "the runtime prepared its concentration from the Action as written");
  assert.equal(configuredOptions(declined).endsConcentration, undefined, "declined: its caster's earlier concentration is not ended");
  // afterCompleted spends an "ends when it checks" effect (endEffectsWhenChecked) on the check the state's input carries.
  assert.deepEqual([Boolean(declined.options.check), declined.state.input?.check ?? null, Boolean(declined.state.results?.checkResolution)],
    [true, null, false], "its check was prepared from the Action as written but is not carried, nor made");

  // Each option prepared for a part its configured definition no longer has is dropped; one it still has stays.
  const options = {actor: "actor", endsConcentration: ["Effect.haste"], persistentArea: {sceneId: "s"}, areaMove: {regionId: "r"},
    teleport: {tokenId: "t"}};
  const used = {area: {shape: "sphere", size: 20, persistence: {concentration: true}}, moveArea: {distance: 20}, teleport: {distance: 30}};
  assert.deepEqual(configuredOptions({options, state: {actionDefinition: used}}), options, "used: all kept");
  assert.deepEqual(configuredOptions({options, state: {actionDefinition: {area: {shape: "sphere", size: 20}}}}), {actor: "actor"},
    "declined: only what is not a part");
  assert.equal(configuredOptions({options, state: {}}), options, "no definition: unchanged");
});

test("turn.started: a pick around it takes the only one there unasked, and runs nothing when nobody it may pick is there", async t => {
  // Only the creature beside it (an enemy within 5 feet): taken without asking.
  const lone = await afterCastFixture(t, {trigger: {...TURN_PICK, around: {radius: 5, affects: "enemies"}},
    prepare: ({sourceToken}) => { sourceToken.disposition = 1; }});
  await lone.automation.dispatch("turn.started", {actor: lone.sourceActor, token: lone.sourceToken});
  assert.deepEqual([lone.asked.length, lone.targetActor.system.resources.health.value], [0, 24]);
  // Its ally beside it (the hound's caster) is no enemy: nothing runs.
  const friendly = await afterCastFixture(t, {trigger: {...TURN_PICK, around: {radius: 5, affects: "enemies"}},
    prepare: ({sourceToken, targetToken}) => { sourceToken.disposition = targetToken.disposition = 1; }});
  assert.deepEqual(await friendly.automation.dispatch("turn.started", {actor: friendly.sourceActor, token: friendly.sourceToken}), []);
  assert.equal(friendly.targetActor.system.resources.health.value, 29);
  // Everyone it reaches dead: nothing runs, nothing is asked.
  const dead = await afterCastFixture(t, {trigger: TURN_PICK, prepare: ({ally, targetActor}) => {
    for ( const actor of [ally, targetActor] ) actor.statuses = new Set(["dead"]);
  }});
  assert.deepEqual(await dead.automation.dispatch("turn.started", {actor: dead.sourceActor, token: dead.sourceToken}), []);
  assert.equal(dead.asked.length, 0);
});

test("turn.started: a pick around it (the Faithful Hound's bite) is no aura: a wall still keeps its one enemy out (Q37)", async t => {
  const hound = await afterCastFixture(t, {trigger: {...TURN_PICK, around: {radius: 5, affects: "enemies"}},
    prepare: ({sourceToken}) => { sourceToken.disposition = 1; }});
  walled(t, hound.scene);
  await hound.automation.dispatch("turn.started", {actor: hound.sourceActor, token: hound.sourceToken});
  assert.equal(hound.targetActor.system.resources.health.value, 29, "Total Cover from the wall: not bitten");
});

test("actionCompletedEvent: cast, slot and its options' tags; a follow-up of a spell already cast is no cast", () => {
  const state = (definition, {choices={}, paid=[]}={}) => ({id: "resolution:x", actionDefinition: definition, targets: [{actorId: "a", tokenId: "t"}],
    configuration: {choices, castingLevel: 2}, results: {paymentResolution: {paymentPlan: {resources: paid.map(resourceId => ({resourceId}))}}}});
  const spell = {id: "action:sleep", tags: ["spell", "school:enchantment"], metadata: {spellLevel: 1}};
  // A chosen Metamagic option's tags are its effective definition's (add-tags), not read from its choice.
  const transmuted = {...state(spell, {paid: ["spell-slot.2"]})};
  transmuted.configuration.effectiveDefinition = {...spell, tags: [...spell.tags, "metamagic", "metamagic:transmuted"]};
  const event = actionCompletedEvent({state: transmuted});
  assert.deepEqual(event.tags, ["spell", "school:enchantment", "metamagic", "metamagic:transmuted", "spell:leveled", "id:action:sleep",
    "cast", "slot"]);
  assert.deepEqual([event.targets, event.data], [[{actorId: "a", tokenId: "t"}], {actionDefinitionId: "action:sleep", castLevel: 2,
    resolutionId: "resolution:x", damage: 0, damageByType: {}}]);
  // What it dealt, after defenses, for a burst that deals a share of it.
  const dealt = byDamageType => ({type: "durabilityDamage", plan: {ok: true, metadata: {damageResult: {byDamageType, components: []}}}});
  const hit = actionCompletedEvent({state: {...state(spell), mutationPlans: [dealt({fire: 7, slashing: 4}), {type: "resourcePayment", plan: {}}]}}).data;
  assert.deepEqual([hit.damage, hit.damageByType], [11, {fire: 7, slashing: 4}]);
  assert.deepEqual(actionCompletedEvent({state: state(spell, {choices: {metamagic: "quickened"}, paid: ["spell-slot.pact"]})}).tags.slice(-3),
    ["id:action:sleep", "cast", "slot"], "a choice's id or value is no tag");
  const flameBladeAttack = {...spell, configuration: [{id: "spell-level", fromCast: true, options: []}]};
  assert.equal(actionCompletedEvent({state: state(flameBladeAttack)}).tags.includes("cast"), false);
  // A follow-up that does not scale has no such choice, only its mark (Dispel Evil and Good's Dismissal).
  assert.equal(actionCompletedEvent({state: state({...spell, metadata: {followUp: true}})}).tags.includes("cast"), false);
  assert.deepEqual(actionCompletedEvent({state: state({id: "action:strike", tags: ["weapon"]})}).tags.filter(tag => ["cast", "slot"].includes(tag)), []);
  // Its cast level is action.declared's (castLevelOf): the spell's own with no slot chosen (a 1/Day spell, a cantrip),
  // null for no spell.
  const unslotted = definition => actionCompletedEvent({state: {actionDefinition: definition, configuration: {}}}).data.castLevel;
  assert.deepEqual([unslotted({...spell, metadata: {spellLevel: 3}}), unslotted({...spell, metadata: {spellLevel: 0}}),
    unslotted({id: "action:strike", tags: ["weapon"]})], [3, 0, null]);
});

test("actionCompletedEvent: `heals` for an Action restoring Hit Points, not one giving only Temporary Hit Points", () => {
  const tags = definition => actionCompletedEvent({state: {actionDefinition: {id: "action:x", tags: ["spell"], ...definition}, configuration: {}}}).tags;
  const heal = type => ({id: "healing-1", expression: {type: "constant", value: 5}, healingType: type});
  assert.equal(tags({healing: [heal("healing")]}).includes("heals"), true);
  assert.equal(tags({healing: [heal("temporary")]}).includes("heals"), false, "False Life restores none");
  assert.equal(tags({healing: [heal("temporary"), heal("healing")]}).includes("heals"), true);
  assert.equal(tags({}).includes("heals"), false);
  // A chosen option's healing is its effective definition's.
  const state = {actionDefinition: {id: "action:x", tags: ["spell"]}, configuration: {effectiveDefinition: {id: "action:x", tags: ["spell"],
    healing: [heal("healing")]}}};
  assert.equal(actionCompletedEvent({state}).tags.includes("heals"), true);
});

test("reportActionCompleted: a completed move (no ActionDefinition) dispatches nothing", async () => {
  const dispatched = [];
  const automation = {dispatch: (...args) => { dispatched.push(args); return []; }};
  assert.deepEqual(await reportActionCompleted({resolutionId: "move:1", options: {actor: {id: "a", uuid: "Actor.a"}},
    state: {id: "move:1", source: {tokenRef: "Scene.s.Token.t"}}}, {automation, fromUuid: async () => null}), []);
  await reportActionCompleted({resolutionId: "use:1", options: {actor: {id: "a", uuid: "Actor.a"}},
    state: {id: "use:1", actionDefinition: {id: "action:strike", tags: ["weapon"]}, source: {}}}, {automation, fromUuid: async () => null});
  assert.equal(dispatched.length, 1, "an Action still reports");
  // Its Triggers run, but never hold its creature: only Actions its drawn options use do (Q27).
  const followed = actionCompletedFollowUps({resolutionId: "use:2", options: {actor: {id: "a", uuid: "Actor.a"}},
    state: {id: "use:2", actionDefinition: {id: "action:strike", tags: ["weapon"]}, source: {}}}, {automation, fromUuid: async () => null});
  assert.equal(followed.holdUntil, undefined);
  await followed.reported;
  assert.equal(dispatched.length, 2);
});

/** An Eye Rays-shaped Action: its 1d4 draws one of two rays, each another Action of its creature (`useAction`). */
const drawsRays = (bolt="action:bolt") => ({schemaVersion: 1, id: "action:eye-rays", label: "Eye Rays",
  costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}, range: {type: "ranged", normal: {value: 120, unit: "ft"}},
  targeting: {type: "single", required: true, count: 1},
  configuration: [{id: "drawn", type: "option", label: "Eye Rays", required: true, options: [
    {id: "zap", label: "Zap", range: [1, 2], useAction: "action:zap"}, {id: "bolt", label: "Bolt", range: [3, 4], useAction: bolt}]}],
  draw: {choiceId: "drawn", formula: "1d4"}});
const rayItem = (id, definition) => ({id, type: "action", name: `Eye Rays (${definition.label})`, system: {active: true,
  definition: {schemaVersion: 1, range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    ...definition}}});
// Bolt costs its own pool and an Action, Zap its Action: used by a draw, neither is paid.
const RAYS = Object.freeze([rayItem("zap-item", {id: "action:zap", label: "Zap", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
  damage: [{id: "zap", expression: {type: "constant", value: 7}, damageType: "fire", provenance: "feature-base"}]}),
rayItem("bolt-item", {id: "action:bolt", label: "Bolt", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1},
  {capability: "bolt-uses", amount: 1}]}, save: {ability: "presence", dc: {value: 30}},
damage: [{id: "bolt", expression: {type: "constant", value: 5}, damageType: "psychic", provenance: "feature-base",
  saveOutcomePolicy: {success: "none", failure: "full"}}]})]);

test("useAction: a drawn option uses another of its creature's Actions at the creature that drew it, paying nothing, once", async t => {
  const told = [];
  const {record, completed, targetActor, sourceActor, automation, tokenOf, scene} = await afterCastFixture(t, {definition: drawsRays(),
    actions: structuredClone(RAYS), playerTotal: 3, pools: [{id: "bolt-uses", value: 1, max: 1}],
    logger: {warn: (...args) => told.push(args.join(" ")), info: () => {}, error: () => {}}});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(record.state.results.drawResolution.byTarget, {all: ["bolt"]});
  assert.equal(targetActor.system.resources.health.value, 25, "Bolt's failed save lands; Zap, not drawn, does nothing");
  assert.equal(sourceActor.system.pools.find(pool => pool.id === "bolt-uses").value, 1, "Bolt's own cost is not paid");
  // Its save is its target's controller's to roll, asked on behalf of the user whose Eye Rays it follows.
  assert.deepEqual(completed[1].state.rollRequests.map(request => [request.type, request.chooser]), [["saving-throw", "target-controller"]]);
  assert.deepEqual(completed.map(event => [event.used, event.initiatorUserId]), [[true, "player-a"], [false, "player-a"]]);
  assert.equal(completed[1].state.actionDefinition.id, "action:bolt");

  await reportActionCompleted(completed[0], {automation, fromUuid: tokenOf});
  assert.deepEqual([targetActor.system.resources.health.value, completed.length], [25, 2], "once, however often its completion is reported");

  // Its target gone from the scene before the ray runs (another completion of it): the GM is told, and the ray never
  // turns on its own creature instead.
  scene.tokens.splice(scene.tokens.findIndex(token => token.actor === targetActor), 1);
  await reportActionCompleted({...completed[0], resolutionId: "eye-rays:again"}, {automation, fromUuid: tokenOf});
  assert.deepEqual([completed.length, told.filter(line => line.includes("WILDPATH.NOTICE.UsedActionFailed")).length], [2, 1], told.join("\n"));

  // An Action its creature lacks: the GM is told, and nothing runs in its place.
  const warned = [];
  const missing = await afterCastFixture(t, {definition: drawsRays("action:missing"), actions: structuredClone(RAYS), playerTotal: 4,
    logger: {warn: (...args) => warned.push(args.join(" "))}});
  assert.equal(missing.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual([missing.targetActor.system.resources.health.value, missing.completed.length], [30, 1]);
  assert.equal(warned.some(line => line.includes("WILDPATH.NOTICE.UsedActionFailed")), true, warned.join("\n"));
});

test("useAction: a drawn ray runs as its own Action Item (its id, rules, gear and source) and as its creature's own use, refused with its gear unequipped", async t => {
  const magic = {schemaVersion: 1, id: "magic-damage", type: "Modifier", data: {domains: ["damage"], modifierType: "untyped", value: 1}};
  const rays = () => {
    const [zap, bolt] = structuredClone(RAYS);
    return [zap, {...bolt, flags: {wildpath: {grantedBy: "wand", source: {id: "srd-bolt"}, reactionPolicy: "always"}},
      system: {...bolt.system, ruleElements: [magic]}}];
  };
  const wand = active => ({id: "wand", type: "gear", name: "Wand", system: {active}});
  const held = await afterCastFixture(t, {definition: drawsRays(), actions: [...rays(), wand(true)], playerTotal: 3});
  assert.deepEqual(held.completed.map(event => event.state.actionDefinition.id), ["action:eye-rays", "action:bolt"]);
  const {id, system, flags} = held.completed[1].options.action;
  assert.deepEqual([id, system.ruleElements, flags], ["bolt-item", [magic], {wildpath: {grantedBy: "wand", source: {id: "srd-bolt"}}}],
    "the Item's id, its rules and only its grantedBy and source");
  assert.equal(held.targetActor.system.resources.health.value, 25);

  // Its wand unequipped: the ray is refused as Bolt used by a click would be; nothing lands.
  const told = [];
  const stowed = await afterCastFixture(t, {definition: drawsRays(), actions: [...rays(), wand(false)], playerTotal: 3,
    logger: {warn: (...args) => told.push(args.join(" ")), info: () => {}, error: () => {}}});
  assert.deepEqual([stowed.completed.length, stowed.targetActor.system.resources.health.value], [1, 30]);
  assert.equal(told.some(line => line.includes("WILDPATH.REFUSAL.Equip")), true, told.join("\n"));
  // Drawn by an Action the authority ran (a Trigger's, a lasting area's: cast already), it is not checked again.
  await reportActionCompleted({...stowed.completed[0], resolutionId: "eye-rays:trigger", used: false},
    {automation: stowed.automation, fromUuid: stowed.tokenOf});
  assert.deepEqual([stowed.completed.length, stowed.targetActor.system.resources.health.value], [2, 25]);

  // A Trigger on an Action Item that runs that Item's own Action (no inline `action`) runs as that Item too; a Trigger's
  // inline Action keeps its own identity.
  const ward = {id: "ward-item", type: "action", name: "Ward", flags: {wildpath: {source: {id: "srd-ward"}}}, system: {active: true,
    definition: {schemaVersion: 1, id: "action:ward", label: "Ward", costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"},
      healing: [{id: "ward", expression: {type: "constant", value: 1}, healingType: "healing"}]},
    ruleElements: [{schemaVersion: 1, id: "ward-trigger", type: "Trigger", data: {kind: "automation", event: "action.completed",
      match: {tagsAll: ["cast"]}}}, magic]}};
  const hurt = ({sourceActor}) => { sourceActor.system.resources.health = {value: 10, max: 20}; };
  const warded = await afterCastFixture(t, {actions: [ward], prepare: hurt});
  assert.deepEqual(warded.completed.map(event => [event.state.actionDefinition.id, event.options.action.id]),
    [["action:charm", "action:charm"], ["action:ward", "ward-item"]]);
  assert.deepEqual(warded.completed[1].options.action.system.ruleElements, ward.system.ruleElements);
  // So does a Trigger on gear that names it by `actionId`.
  const named = {kind: "automation", event: "action.completed", match: {tagsAll: ["cast"]}, actionId: "action:ward"};
  const plainWard = {...ward, system: {...ward.system, ruleElements: [magic]}};
  const ringed = await afterCastFixture(t, {trigger: named, actions: [plainWard], prepare: hurt});
  assert.deepEqual(ringed.completed.map(event => [event.state.actionDefinition.id, event.options.action.id]),
    [["action:charm", "action:charm"], ["action:ward", "ward-item"]]);
  assert.deepEqual(ringed.completed[1].options.action.flags, {wildpath: {source: {id: "srd-ward"}}});
  const trigger = {kind: "automation", event: "action.completed", match: {tagsAll: ["cast"]}, action: {...ward.system.definition, id: "action:inline"}};
  const inline = await afterCastFixture(t, {trigger, prepare: hurt});
  assert.deepEqual([inline.completed[1].options.action.id, inline.completed[1].options.action.flags], ["action:inline", undefined]);
});

test("useAction: its creature's next Action waits until the drawn ray and its follow-ups have resolved, or the GM cancels the ray (Q27)", async t => {
  const guard = "This creature is still resolving another Action.";
  for ( const end of ["save", "cancel"] ) {
    let reached, release;
    const atSave = new Promise(resolve => { reached = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const fixture = await afterCastFixture(t, {definition: drawsRays(), actions: structuredClone(RAYS), playerTotal: 3, follow: true,
      waitRoll: request => { if ( request.type !== "saving-throw" ) return Promise.resolve(); reached(); return gate; }});
    const {record, completed, followUps, gm, player, sourceActor, targetActor, targetToken, action, declared} = fixture;
    const again = () => player.declareActionIntent(buildFoundryActionUseIntent({actor: sourceActor, action,
      game: {user: {targets: new Set([{document: targetToken}])}}}).intent);
    const refused = () => gm.errors.filter(entry => entry?.error?.reason === guard).length;
    await atSave;
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, end);
    assert.equal(typeof followUps[0].holdUntil?.then, "function", "the drawn ray holds its creature");
    await again();
    assert.equal(refused(), 1, `${end}: Eye Rays again is refused while its ray waits on its target's save`);
    const ray = gm.getRecord(`${declared.resolutionId}:use:action:bolt`);
    // Cancelled, the Player's late save (the test transport waits on it) changes nothing.
    if ( end === "cancel" ) assert.equal((await gm.cancelResolution(ray.resolutionId)).code, "RESOLUTION_CANCELLED_BY_GM");
    release();
    await followUps[0].holdUntil;
    await followUps[0].reported;
    for ( let tick = 0; (tick < 50) && ray.followingUp; tick++ ) await new Promise(resolve => setImmediate(resolve));
    assert.equal(targetActor.system.resources.health.value, end === "save" ? 25 : 30, end);
    assert.deepEqual(completed.map(event => event.state.actionDefinition.id), end === "save" ? ["action:eye-rays", "action:bolt"]
      : ["action:eye-rays"], end);
    const next = await again();
    assert.equal(refused(), 1, `${end}: once the ray is done, its creature acts again`);
    assert.notEqual(gm.getRecord(next.resolutionId), null, "it resolves (its one Action is spent)");
  }
});

test("useAction: a drawing Action a Trigger runs uses its Action too; one targeting itself runs on its creature; an area one is the GM's", async t => {
  // After its cast, a Trigger draws a ray at the spell's target (no user's own Action): the ray still runs.
  const trigger = {kind: "automation", event: "action.completed", match: {tagsAll: ["cast"]},
    action: {...drawsRays(), id: "action:surge", costs: {allOf: []}, targetChoice: {from: "trigger-target"}}};
  const surged = await afterCastFixture(t, {trigger, actions: structuredClone(RAYS), playerTotal: 3});
  assert.equal(surged.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.deepEqual(surged.completed.map(event => [event.state.actionDefinition.id, event.used]),
    [["action:charm", true], ["action:surge", false], ["action:bolt", false]]);
  assert.equal(surged.targetActor.system.resources.health.value, 24, "the spell's 1, then the drawn Bolt's 5");

  // A ray a Trigger's draw uses never holds its creature: its next Action is taken while that ray waits on a save (Q27).
  let reached, release;
  const atSave = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = await afterCastFixture(t, {trigger, actions: structuredClone(RAYS), playerTotal: 3, follow: true, slots: 2,
    waitRoll: request => { if ( request.type !== "saving-throw" ) return Promise.resolve(); reached(); return gate; }});
  await atSave;
  assert.deepEqual(waiting.completed.map(event => event.state.actionDefinition.id), ["action:charm", "action:surge"],
    "the drawn Bolt waits on its target's save");
  const next = await waiting.player.declareActionIntent(buildFoundryActionUseIntent({actor: waiting.sourceActor, action: waiting.action,
    game: {user: {targets: new Set([{document: waiting.targetToken}])}}}).intent);
  assert.equal(waiting.gm.errors.some(entry => entry?.error?.reason === "This creature is still resolving another Action."), false);
  assert.notEqual(waiting.gm.getRecord(next.resolutionId), null, "its next Action is taken");
  release();
  await Promise.all(waiting.followUps.map(followUp => followUp.reported));

  // A ray whose own targeting is itself lands on its creature, not on the creature the draw was aimed at.
  const ward = rayItem("ward-item", {id: "action:bolt", label: "Ward", targeting: {type: "self"}, costs: {allOf: []},
    damage: [{id: "ward", expression: {type: "constant", value: 3}, damageType: "fire", provenance: "feature-base"}]});
  const warded = await afterCastFixture(t, {definition: drawsRays(), actions: [structuredClone(RAYS[0]), ward], playerTotal: 3,
    prepare: ({sourceActor}) => { sourceActor.system.resources.health = {value: 20, max: 20}; }});
  assert.deepEqual(warded.completed.map(event => event.state.actionDefinition.id), ["action:eye-rays", "action:bolt"]);
  assert.deepEqual(warded.completed[1].state.targets.map(target => target.actorId), [warded.sourceActor.id]);
  assert.deepEqual([warded.sourceActor.system.resources.health.value, warded.targetActor.system.resources.health.value], [17, 30]);

  // One covering an area needs placing by its user: the GM is told, and nothing runs.
  const told = [];
  const blast = rayItem("blast-item", {id: "action:bolt", label: "Blast", targeting: {type: "area"}, costs: {allOf: []},
    area: {shape: "radial", size: {value: 10, unit: "ft"}}, damage: [{id: "blast", expression: {type: "constant", value: 3}, damageType: "fire",
      provenance: "feature-base"}]});
  assert.deepEqual(validateActionDefinition(blast.system.definition).errors, [], "a valid Action, refused only for its area");
  const blasted = await afterCastFixture(t, {definition: drawsRays(), actions: [structuredClone(RAYS[0]), blast], playerTotal: 3,
    logger: {warn: (...args) => told.push(args.join(" "))}});
  assert.deepEqual([blasted.completed.length, blasted.targetActor.system.resources.health.value], [1, 30]);
  assert.equal(told.some(line => line.includes("WILDPATH.NOTICE.UsedActionFailed")), true, told.join("\n"));
});

test("useAction: a used Emanation from its user acts on the creatures within it, not its user nor a dead creature; a lasting one is the GM's", async t => {
  const burst = (area) => rayItem("burst-item", {id: "action:bolt", label: "Burst", targeting: {type: "area"}, costs: {allOf: []},
    range: {type: "self"}, area: {shape: "emanation", size: {value: 15, unit: "ft"}, ...area},
    damage: [{id: "burst", expression: {type: "constant", value: 3}, damageType: "fire", provenance: "feature-base"}]});
  assert.deepEqual(validateActionDefinition(burst().system.definition).errors, []);
  const health = fixture => [fixture.sourceActor, fixture.targetActor, fixture.ally, fixture.far]
    .map(actor => actor.system.resources.health.value);
  // The target 5 feet away and the ally 15 feet away are in it, the far creature 70 feet away is not, its user never.
  const told = [];
  const burstFixture = (options) => afterCastFixture(t, {definition: drawsRays(), actions: [structuredClone(RAYS[0]), burst(options?.area)],
    playerTotal: 3, logger: {warn: (...args) => told.push(args.join(" ")), info: () => {}, error: () => {}},
    prepare: ({sourceActor, ...rest}) => { sourceActor.system.resources.health = {value: 20, max: 20}; options?.prepare?.(rest); }});
  const burned = await burstFixture();
  assert.deepEqual(burned.completed.map(event => event.state.actionDefinition.id), ["action:eye-rays", "action:bolt"], told.join("\n"));
  assert.deepEqual(burned.completed[1].state.targets.map(target => target.tokenId).sort(), ["ally-token", "target-token"]);
  assert.deepEqual(health(burned), [20, 27, 17, 20]);
  // A dead creature in it is left out.
  const dead = await burstFixture({prepare: ({ally}) => { ally.statuses = new Set(["dead"]); }});
  assert.deepEqual(dead.completed[1].state.targets.map(target => target.tokenId), ["target-token"]);
  assert.deepEqual(health(dead), [20, 27, 20, 20]);
  // Its heights are a click's: 15 feet above its user's top, so an ally flying 60 feet up is out of it.
  const flying = await burstFixture({prepare: ({ally}) => { ally.token.elevation = 60; }});
  assert.deepEqual(flying.completed[1].state.targets.map(target => target.tokenId), ["target-token"]);
  // With nobody in it (both 30 feet up), it runs nothing and nobody is told.
  const empty = await burstFixture({prepare: ({ally, targetActor}) => { ally.token.elevation = 30; targetActor.token.elevation = 30; }});
  assert.deepEqual(empty.completed.map(event => event.state.actionDefinition.id), ["action:eye-rays"]);
  assert.equal(told.some(line => line.includes("WILDPATH.NOTICE.UsedActionFailed")), false, told.join("\n"));
  // One it cannot measure (no size) is the GM's, not silently dropped.
  const unsized = await burstFixture({area: {size: {value: 0, unit: "ft"}}});
  assert.deepEqual(unsized.completed.map(event => event.state.actionDefinition.id), ["action:eye-rays"]);
  assert.equal(told.some(line => line.includes("WILDPATH.NOTICE.UsedActionFailed")), true, told.join("\n"));
  told.length = 0;
  // A lasting one needs its area placed: the GM is told, and nothing runs.
  const lasting = await burstFixture({area: {persistence: {duration: {unit: "round", value: 10}}}});
  assert.deepEqual([lasting.completed.length, ...health(lasting)], [1, 20, 30, 20, 20]);
  assert.equal(told.some(line => line.includes("WILDPATH.NOTICE.UsedActionFailed")), true, told.join("\n"));
});

/** A spell at one creature (1 Psychic) that uses other Actions of its creature once it completes (`uses`); `extra` replaces its parts. */
const usesOthers = (uses, extra={}) => ({schemaVersion: 1, id: "action:smite", label: "Smite", tags: ["spell"],
  costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}, range: {type: "ranged", normal: {value: 60, unit: "ft"}},
  targeting: {type: "single", required: true, count: 1},
  damage: [{id: "smite", expression: {type: "constant", value: 1}, damageType: "psychic", provenance: "spell-base"}], uses, ...extra});
// An Action that does nothing but what it uses, at no creature (True Strike's shape).
const ONLY_USES = Object.freeze({range: {type: "self"}, targeting: {type: "none"}, damage: []});
const tellingLogger = told => ({warn: (...args) => told.push(args.join(" ")), info: () => {}, error: () => {}});
const toldPlayer = (fixture, key) => fixture.player.errors.some(entry => String(entry?.error?.reason ?? "").includes(key));

test("usedDefinitionActions: each use of its definition as configured, with its place and completed targets; drawn uses run first, a used one uses none", async () => {
  const targets = [{actorId: "actor-b", tokenId: "b"}];
  const uses = [{action: "action:zap"}, {action: "common:unarmed", target: "pick"}];
  assert.deepEqual(usedDefinitionActions({actionDefinition: {id: "action:x", uses: [{action: "{{weapon}}"}]},
    configuration: {effectiveDefinition: {id: "action:x", uses}}, targets}),
  [{actionId: "action:zap", use: uses[0], index: 0, targets}, {actionId: "common:unarmed", use: uses[1], index: 1, targets}], "as configured");
  assert.deepEqual(usedDefinitionActions({actionDefinition: {id: "action:x"}, targets}), []);
  const calls = [];
  const automation = {useActions: async options => { calls.push(options); return []; }};
  const state = {id: "r1", actionDefinition: {...drawsRays(), uses}, targets, results: {drawResolution: {byTarget: {all: ["bolt"]}}}, source: {}};
  const run = resolutionId => useDrawnActions({resolutionId, options: {actor: {id: "a", uuid: "Actor.a"}}, state},
    {automation, fromUuid: async () => null});
  await run("r1");
  assert.deepEqual(calls[0].uses.map(entry => [entry.actionId, entry.index ?? null]), [["action:bolt", null], ["action:zap", 0], ["common:unarmed", 1]]);
  assert.deepEqual(calls[0].event.targets, targets, "the completed event a pick answers");
  assert.equal(run("r1:use:0:action:zap"), null, "never nested");
});

test("uses: a used Action runs at the using Action's targets once it completes, free of its economy, with its with, as its Item; a refusal is told", async t => {
  const extra = {id: "extra", expression: {type: "constant", value: 2}, damageType: "radiant"};
  const {record, completed, targetActor, declared, gm} = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap",
    with: {damage: [extra]}}]), actions: structuredClone(RAYS)});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(completed.map(event => [event.state.actionDefinition.id, event.state.status]),
    [["action:smite", "completed"], ["action:zap", "completed"]], "its Action spent on Smite, Zap pays none");
  assert.equal(completed[1].options.action.id, "zap-item");
  assert.notEqual(gm.getRecord(`${declared.resolutionId}:use:0:action:zap`), null, "keyed by its place");
  assert.equal(targetActor.system.resources.health.value, 20, "Smite's 1, Zap's 7 and the 2 Radiant it adds");

  // Its gear unequipped: refused as a click would be, and its user and the GM are told why.
  const told = [];
  const stowed = {...structuredClone(RAYS[0]), flags: {wildpath: {grantedBy: "wand"}}};
  const refused = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap"}]),
    actions: [stowed, {id: "wand", type: "gear", name: "Wand", system: {active: false}}], logger: tellingLogger(told)});
  assert.deepEqual([refused.completed.length, refused.targetActor.system.resources.health.value], [1, 29]);
  assert.equal(told.some(line => line.includes("WILDPATH.NOTICE.UseRefused")), true, told.join("\n"));
  assert.equal(toldPlayer(refused, "WILDPATH.NOTICE.UseRefused"), true);

  // Its one creature Unaffected by it (noTargets): told once, as its UseRefused, not again as the GM's own notice.
  const once = [];
  const unaffected = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap"}]), actions: structuredClone(RAYS),
    logger: tellingLogger(once), prepare: ({targetActor}) => {
      targetActor.unaffectingRule = definition => (definition.id === "action:zap") ? {reason: "immune"} : null;
    }});
  assert.deepEqual([unaffected.completed.length, unaffected.targetActor.system.resources.health.value], [1, 29]);
  assert.deepEqual(once.filter(line => line.startsWith("Wild Path | WILDPATH.NOTICE")), ["Wild Path | WILDPATH.NOTICE.UseRefused"], once.join("\n"));
  assert.equal(toldPlayer(unaffected, "WILDPATH.NOTICE.UseRefused"), true);
});

test("uses: \"same\" never turns on its own creature, \"pick\" offers creatures in range but not its allies, and common:<id> is a common action", async t => {
  const hurt = ({sourceActor}) => { sourceActor.system.resources.health = {value: 20, max: 20}; };
  // Nothing to act on (no completed targets, a used Action at a creature): its user and the GM are told; never itself (C5).
  const told = [];
  const alone = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap"}], ONLY_USES), actions: structuredClone(RAYS),
    logger: tellingLogger(told), prepare: hurt});
  assert.equal(alone.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(alone.record.state.errors).slice(0, 1500));
  assert.deepEqual([alone.completed.length, alone.sourceActor.system.resources.health.value, alone.targetActor.system.resources.health.value],
    [1, 20, 30]);
  assert.equal(told.some(line => line.includes("WILDPATH.NOTICE.UseFailed")), true, told.join("\n"));
  assert.equal(toldPlayer(alone, "WILDPATH.NOTICE.UseFailed"), true);

  // "pick": its caster and the ally on one side; the target 5 ft and `far` 70 ft away on the other, both offered.
  const sides = (also=null) => fixture => { fixture.sourceToken.disposition = 1; fixture.ally.token.disposition = 1; also?.(fixture); };
  const picked = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap", target: "pick"}], ONLY_USES),
    actions: structuredClone(RAYS), prepare: sides(), choose: "far-token"});
  const offer = picked.asked.find(request => request.payload?.id === "target-choice");
  assert.deepEqual(offer?.payload.options.map(option => option.value), ["target-token", "far-token"], "its ally left out (notAllied)");
  assert.deepEqual([picked.far.system.resources.health.value, picked.targetActor.system.resources.health.value,
    picked.ally.system.resources.health.value], [13, 30, 20]);
  // Run as part of its creature's own Action (ownUse): its acts endings read it as used (endEffectsOnActing).
  assert.deepEqual(picked.completed.map(event => [event.used, Boolean(event.ownUse)]), [[true, false], [false, true]]);
  // A creature on another plane than its own (an Ethereal `far`) is left out by the authority, so never offered.
  const ethereal = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap", target: "pick"}], ONLY_USES),
    actions: structuredClone(RAYS), prepare: sides(({far}) => { far.statuses = new Set(["ethereal"]); })});
  assert.deepEqual([ethereal.asked.some(request => request.payload?.id === "target-choice"), ethereal.far.system.resources.health.value,
    ethereal.targetActor.system.resources.health.value], [false, 20, 23]);
  // Within a 5-ft reach, the lone creature not its ally is taken without asking.
  const bite = rayItem("bite-item", {id: "action:bite", label: "Bite", range: {type: "reach", distance: {value: 5, unit: "ft"}},
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    damage: [{id: "bite", expression: {type: "constant", value: 4}, damageType: "piercing", provenance: "feature-base"}]});
  const bitten = await afterCastFixture(t, {definition: usesOthers([{action: "action:bite", target: "pick"}], ONLY_USES),
    actions: [bite], prepare: sides()});
  assert.deepEqual([bitten.asked.some(request => request.payload?.id === "target-choice"), bitten.targetActor.system.resources.health.value],
    [false, 26]);
  // Nobody in reach but allies: nothing runs, and its user and the GM are told.
  const lonely = [];
  const befriended = await afterCastFixture(t, {definition: usesOthers([{action: "action:bite", target: "pick"}], ONLY_USES),
    actions: [bite], prepare: sides(({targetToken}) => { targetToken.disposition = 1; }), logger: tellingLogger(lonely)});
  assert.deepEqual([befriended.completed.length, befriended.targetActor.system.resources.health.value], [1, 30]);
  assert.equal(lonely.some(line => line.includes("WILDPATH.NOTICE.UseFailed")), true, lonely.join("\n"));

  // A common action by its id (Dodge, on its own creature), free of its Action; an unknown one is told.
  const dodged = await afterCastFixture(t, {definition: usesOthers([{action: "common:dodge"}, {action: "common:nothing"}]),
    logger: tellingLogger(told)});
  assert.deepEqual(dodged.completed.map(event => [event.state.actionDefinition.id, event.state.status]),
    [["action:smite", "completed"], ["common:dodge", "completed"]]);
  assert.deepEqual(dodged.completed[1].state.targets.map(target => target.actorId), [dodged.sourceActor.id]);
  assert.notEqual(dodged.gm.getRecord(`${dodged.declared.resolutionId}:use:0:common:dodge`), null);
  assert.equal(toldPlayer(dodged, "WILDPATH.NOTICE.UseFailed"), true, "common:nothing");

  // An attack used as part of another (common:opportunity: Glorious Defense's) is not an Opportunity Attack: neither tagged
  // one (Sentinel's Halt answers those) nor named one.
  // Its roll is left unanswered here; the Action it runs is what is checked.
  const struck = await afterCastFixture(t, {definition: usesOthers([{action: "common:opportunity"}])});
  const strike = struck.gm.getRecord(`${struck.declared.resolutionId}:use:0:common:opportunity`)?.state?.actionDefinition;
  assert.deepEqual([strike?.id, strike?.label, strike?.tags?.includes("opportunity")],
    ["common:unarmed", "WILDPATH.COMMON.UnarmedStrike", false]);
});

test("uses: a Charmed creature's Action using another at its own targets is refused at its charmer; one that picks is not refused for it", async t => {
  const charmed = definition => {
    const fixture = syntheticRuntimeFixture(t, definition);
    fixture.sourceActor.effects = [{id: "charm", statuses: new Set(["charmed"]),
      flags: {wildpath: {conditionEffect: {sourceRef: `uuid:${fixture.targetActor.uuid}`}}}}];
    return foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fixture.game, intent: fixture.intent});
  };
  assert.equal((await charmed(usesOthers([{action: "action:zap"}], {damage: []}))).ok, false, "\"same\" at its charmer");
  const picking = await charmed(usesOthers([{action: "action:zap", target: "pick"}], {damage: []}));
  assert.equal(picking.ok, true, picking.reason);
  const dodging = await charmed(usesOthers([{action: "common:dodge"}], {damage: []}));
  assert.equal(dodging.ok, true, "a Dodge after it acts on its own creature, not on the charmer");
});

test("uses: a used Action keeps its targeting's limits, a pick leaves out a creature they bar, and \"same\" never strikes a self-targeting user", async t => {
  // Zap limited as a Grapple is (no more than one size larger than its creature); the creature `far` is Huge.
  const grabbing = [rayItem("zap-item", {...structuredClone(RAYS[0].system.definition),
    targeting: {type: "single", required: true, count: 1, maxSizeAboveSource: 1}})];
  const huge = token => { token.width = 3; token.height = 3; };
  const told = [];
  const same = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap"}]), actions: structuredClone(grabbing),
    prepare: ({targetToken}) => huge(targetToken), logger: tellingLogger(told)});
  assert.deepEqual([same.completed.length, same.targetActor.system.resources.health.value], [1, 29], "Smite's 1 only: too large");
  assert.deepEqual(["WILDPATH.COMMON.TooLarge", "WILDPATH.NOTICE.UseRefused"].map(key => told.some(line => line.includes(key))), [true, true],
    told.join("\n"));
  // A pick within 120 ft: the ally on its side, the Huge creature barred; the target alone is left, taken without asking.
  const picked = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap", target: "pick"}], ONLY_USES),
    actions: structuredClone(grabbing), prepare: ({sourceToken, ally, far}) => { sourceToken.disposition = 1; ally.token.disposition = 1; huge(far.token); }});
  assert.equal(picked.asked.some(request => request.payload?.id === "target-choice"), false, JSON.stringify(picked.asked.map(request => request.payload?.options)));
  assert.deepEqual([picked.targetActor.system.resources.health.value, picked.far.system.resources.health.value], [23, 20]);
  // An Action on its own creature (targeting "self") using an attack at "the same" creatures: never at itself (C5).
  const lonely = [];
  const self = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap"}], {...ONLY_USES, targeting: {type: "self"}}),
    actions: structuredClone(RAYS), logger: tellingLogger(lonely),
    prepare: ({sourceActor}) => { sourceActor.system.resources.health = {value: 20, max: 20}; }});
  assert.deepEqual([self.completed.length, self.sourceActor.system.resources.health.value], [1, 20]);
  assert.equal(lonely.some(line => line.includes("WILDPATH.NOTICE.UseFailed")), true, lonely.join("\n"));
});

/** A Cure Wounds-shaped spell Item (2d8, 2d8 more a level above 1st): the spell a stored cast names by Item id. */
const STORED_CURE = Object.freeze({id: "cure-item", type: "action", name: "Cure Wounds", flags: {wildpath: {source: {id: "srd-cure-wounds"}}},
  system: {active: true, definition: {schemaVersion: 1, id: "action:cure-wounds", label: "Cure Wounds", tags: ["spell"],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}, range: {type: "touch", distance: {value: 5, unit: "ft"}},
    targeting: {type: "single", required: true, count: 1},
    healing: [{id: "healing-1", expression: {type: "dice", number: 2, faces: 8}, healingType: "healing"}],
    configuration: [{id: "spell-slot", type: "resource", label: "Spell slot", required: true,
      cost: {anyOf: [[{capability: "spell-slot.1", amount: 1}], [{capability: "spell-slot.2", amount: 1}]]},
      levelByResourceId: {"spell-slot.1": 1, "spell-slot.2": 2},
      effects: [{type: "scaleHealing", levelChoiceId: "spell-slot", baseLevel: 1, componentIds: ["healing-1"], dice: {number: 2, faces: 8}}]}]}}});

/** A Contingency-shaped effect on `actor` holding a stored cast (bound), given by `giver`; deleting it removes it. */
function holdCast(actor, storedCast, {id="contingency", giver=actor}={}) {
  const effect = {id, uuid: `${actor.uuid}.ActiveEffect.${id}`, name: "Contingency", type: "effect", disabled: false, parent: actor,
    flags: {wildpath: {conditionEffect: {sourceRef: giver.uuid, definition: {storedCast}}}}};
  actor.documentName = "Actor";
  actor.effects = [effect];
  actor.effects.get = effectId => actor.effects.find(entry => entry.id === effectId);
  actor.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "ActiveEffect");
    for ( const effectId of ids ) actor.effects.splice(actor.effects.findIndex(entry => entry.id === effectId), 1);
  };
  return effect;
}

/** Its user's answer to a release prompt: `pick()` for Release or Not now, the one free slot option, the rest as offered. */
const releaseAnswer = pick => request => ({choices: Object.fromEntries(request.payload.requests.map(entry => [entry.id,
  (entry.id === "release") ? pick() : (entry.type === "resource") ? {paymentOptionId: entry.options[0].paymentOptionId} : entry.defaultValue]))});

test("storedCastOf and atCastLevel: a bound stored cast, and a spell made free at a level with its own level and scaling kept", async () => {
  const {atCastLevel, spellBaseLevel} = await import("../module/helpers/spellcasting.mjs");
  const {discoverActionConfigurationChoices, resolveActionConfiguration} = await import("../module/helpers/action-configuration.mjs");
  const stored = storedCast => ({flags: {wildpath: {conditionEffect: {definition: {storedCast}}}}});
  assert.deepEqual(storedCastOf(stored({action: "cure-item", level: 2})), {action: "cure-item", level: 2});
  assert.deepEqual([storedCastOf(stored({action: "cure-item", level: "{{contingent-slot}}"})), storedCastOf(stored({action: "", level: 2})),
    storedCastOf(stored({action: "cure-item", level: 10})), storedCastOf({flags: {}}), storedCastOf(null)], [null, null, null, null, null],
  "unbound, malformed or absent");
  // What the release prompt and the GM sheet's Release button call it: a cantrip without "at level 0" (live round 10).
  assert.deepEqual([storedReleaseLabel("Cure Wounds", 2), storedReleaseLabel("Light", 0)],
    [{label: "WILDPATH.STORED.ReleaseAt", labelData: {name: "Cure Wounds", level: 2}},
      {label: "WILDPATH.STORED.Release", labelData: {name: "Light"}}]);
  const sheet = readFileSync(new URL("../module/applications/actor-sheet.mjs", import.meta.url), "utf8");
  assert.match(sheet, /entry\.release = label \? game\.i18n\.format\(label\.label, label\.labelData\)/u, "the sheet says it so");

  const written = STORED_CURE.system.definition;
  const free = atCastLevel(written, 2);
  const slot = free.configuration[0];
  assert.deepEqual([slot.cost, slot.metadata.freeCastLevel, slot.levelByResourceId, slot.effects], [{anyOf: [[]]}, 2,
    written.configuration[0].levelByResourceId, written.configuration[0].effects]);
  assert.equal(spellBaseLevel(free), 1, "the spell's own level");
  assert.deepEqual(written.configuration[0].cost.anyOf.length, 2, "the written definition is unchanged");
  const actorSystem = {resources: {action: {value: 1, max: 1}}, pools: [{id: "spell-slot.2", value: 0, max: 1}]};
  const [option, ...more] = discoverActionConfigurationChoices({definition: free, actorSystem}).requests[0].options;
  assert.deepEqual([option.resources.length, more.length], [0, 0], "only the free option");
  const resolved = resolveActionConfiguration({definition: free, actorSystem, choices: {"spell-slot": {paymentOptionId: option.paymentOptionId}}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.configuration.castingLevel, 2, "cast at the stored level with no slot left");
  const cantrip = {id: "action:light", configuration: [{id: "use", type: "option", options: []}]};
  assert.equal(atCastLevel(cantrip, 0), cantrip, "no slot choice: unchanged");
});

test("releaseStored: the GM's release casts the stored spell free at its level on its creature; Not now, a missing spell or a second press keep it", async t => {
  let pick = "decline";
  const told = [];
  const fixture = await afterCastFixture(t, {actions: [structuredClone(STORED_CURE)], pools: [{id: "spell-slot.2", value: 1, max: 1}],
    configure: request => releaseAnswer(() => pick)(request), logger: {warn: (...args) => told.push(args.join(" ")), info: () => {}, error: () => {}},
    prepare: ({sourceActor}) => { sourceActor.system.resources.health = {value: 5, max: 100}; }});
  const {sourceActor, automation, completed, asked, posted} = fixture;
  // Its Action and its Reaction are spent already: the release needs neither.
  sourceActor.system.resources.reaction.value = 0;
  const effect = holdCast(sourceActor, {action: "cure-item", level: 2});
  const health = () => sourceActor.system.resources.health.value;
  const slots = () => sourceActor.system.pools.find(pool => pool.id === "spell-slot.2").value;

  // Not now: nothing rolled, nothing spent, the effect kept.
  const ran = completed.length;
  assert.deepEqual(await automation.releaseStored(effect), []);
  const prompt = asked.at(-1).payload.requests;
  assert.deepEqual([prompt[0].id, prompt[0].label, prompt[0].options.map(option => [option.label, option.labelData])],
    ["release", "Contingency", [["WILDPATH.STORED.ReleaseAt", {name: "Cure Wounds", level: 2}], ["WILDPATH.STORED.NotNow", undefined]]],
    "Release (naming the spell and its level) or Not now first (Q133 default)");
  assert.deepEqual(prompt[1].options.map(option => [option.label, option.labelData]), [["WILDPATH.PROMPT.FreeAtLevel", {level: 2}]],
    "its slot reads free at the stored level, not \"No resource\"");
  assert.deepEqual([health(), slots(), sourceActor.effects.length], [5, 1, 1]);
  // It cast nothing, so no level is recorded for an active copy's follow-ups, though its configuration still has one.
  const declined = completed.at(-1);
  assert.deepEqual([completed.length - ran, declined.state.configuration.castingLevel], [1, 2]);
  assert.equal(posted.includes(declined.resolutionId), false, "Not now posts no chat card");
  const notRecorded = [];
  await recordCastLevel({options: {...declined.options, actor: {flags: {}, setFlag: async (...args) => notRecorded.push(args)}},
    state: declined.state});
  assert.deepEqual(notRecorded, [], "Not now records no cast level");
  // One held at level 0 (a cantrip) is named without a level, as its free slot reads "No resource".
  const cantrip = holdCast(sourceActor, {action: "cure-item", level: 0}, {id: "cantrip"});
  assert.deepEqual(await automation.releaseStored(cantrip), []);
  assert.deepEqual(asked.at(-1).payload.requests[0].options.map(option => [option.label, option.labelData]),
    [["WILDPATH.STORED.Release", {name: "Cure Wounds"}], ["WILDPATH.STORED.NotNow", undefined]], "not \"at level 0\"");
  sourceActor.effects.splice(0, 1, effect);

  // Inside an Antimagic Field (a Suppress over its spell's tags) it waits: nothing asked, cast or ended.
  pick = "use";
  const asks = asked.length;
  const hadSuppress = Object.hasOwn(sourceActor, "suppressingRules");
  const ownSuppress = sourceActor.suppressingRules;
  Object.assign(effect, {documentName: "ActiveEffect"});
  effect.flags.wildpath.conditionEffect.metadata = {spellLevel: 6};
  sourceActor.suppressingRules = () => [{actions: {tagsAny: ["spell"]}}];
  assert.deepEqual(await automation.releaseStored(effect), []);
  assert.deepEqual([asked.length - asks, health(), sourceActor.effects.length], [0, 5, 1], "suppressed: refused");
  if ( hadSuppress ) sourceActor.suppressingRules = ownSuppress;
  else delete sourceActor.suppressingRules;

  // Release: Cure Wounds at 2nd level (4d8) on its caster, no slot spent; the effect ends. Silenced since (a Forbid on its
  // spells), it is released all the same: it was cast already (ownUse: false).
  pick = "use";
  const silenced = {name: "Silenced", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1, id: "silenced",
    type: "Forbid", data: {actions: {tagsAny: ["spell"]}}}]}};
  sourceActor.effects.push(silenced);
  const [released] = await automation.releaseStored(effect);
  sourceActor.effects.splice(sourceActor.effects.indexOf(silenced), 1);
  assert.equal(released?.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(released?.errors ?? released).slice(0, 1500));
  const cast = completed.at(-1);
  assert.equal(posted.includes(cast.resolutionId), true, "a release does post its card");
  assert.equal(cast.state.actionDefinition.id, "action:cure-wounds");
  assert.equal(cast.state.configuration.castingLevel, 2);
  assert.deepEqual(cast.state.actionDefinition.healing[0].expression, {type: "dice", number: 4, faces: 8}, "4d8 at 2nd level");
  assert.deepEqual(cast.state.targets.map(target => target.actorId), [sourceActor.id], "on itself");
  assert.equal(health() > 5, true, "healed");
  assert.deepEqual([slots(), sourceActor.system.resources.reaction.value, sourceActor.effects.length], [1, 0, 0], "nothing spent; the effect gone");
  // Its level is recorded under its spell, for its follow-ups (recordCastLevel reads the Item's source).
  const recorded = [];
  await recordCastLevel({options: {...cast.options, actor: {flags: {}, setFlag: async (...args) => recorded.push(args)}}, state: cast.state});
  assert.deepEqual(recorded, [["wildpath", "castLevels.srd-cure-wounds", 2]]);
  await recordCastLevel({options: {...cast.options, actor: {flags: {}, setFlag: async (...args) => recorded.push(args)}},
    state: {...cast.state, configuration: {...cast.state.configuration, castingLevel: null}}});
  assert.equal(recorded.length, 1, "a follow-up, cast at no level, keeps the one its spell was cast at");

  // Its spell gone: the GM is told and the effect stays.
  const lost = holdCast(sourceActor, {action: "gone-item", level: 2}, {id: "lost"});
  assert.deepEqual(await automation.releaseStored(lost), []);
  assert.equal(told.some(line => line.includes("WILDPATH.NOTICE.ReleaseFailed")), true, told.join("\n"));
  assert.equal(told.some(line => line.includes("WILDPATH.NOTICE.UsedActionFailed")), false, "not the rolled result's notice");
  assert.equal(sourceActor.effects.length, 1);

  // Two presses at once: one release.
  const twice = holdCast(sourceActor, {action: "cure-item", level: 1}, {id: "twice"});
  const before = completed.length;
  const runs = await Promise.all([automation.releaseStored(twice), automation.releaseStored(twice)]);
  assert.deepEqual([runs.map(run => run.length), completed.length - before, sourceActor.effects.length], [[1, 0], 1, 0]);
});

test("releaseStored: a GM's query, Assistant GMs too, answered at once; another GM's press goes to the active GM; another creature's held spell is its giver's", async t => {
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  const fixture = await afterCastFixture(t, {actions: [structuredClone(STORED_CURE)],
    configure: async request => { await gate; return releaseAnswer(() => "use")(request); },
    prepare: ({sourceActor}) => { sourceActor.system.resources.health = {value: 5, max: 100}; }});
  const {sourceActor, targetActor, game, gm, persistencePort} = fixture;
  const effect = holdCast(sourceActor, {action: "cure-item", level: 1});
  const automation = createFoundryAutomationDispatcher({game, coordinator: gm, fromUuid: async ref => ((ref === effect.uuid) ? effect : null),
    resolveAction: options => foundryActionIntentToStagedOptions({...options, game, persistencePort})});
  assert.deepEqual(await automation.handleRelease({effectUuid: effect.uuid}, {user: {id: "player-a", isGM: false}}), {ok: false},
    "a player may not release");
  assert.deepEqual(await automation.handleRelease({effectUuid: "nothing"}, {user: {id: "assistant", isGM: true}}), {ok: false});
  assert.deepEqual(await automation.handleRelease({effectUuid: effect.uuid}, {user: {id: "assistant", isGM: true}}), {ok: true},
    "an Assistant GM may, answered before its user picks");
  assert.equal(sourceActor.effects.length, 1);
  open();
  for ( let tick = 0; (tick < 200) && sourceActor.effects.length; tick++ ) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([sourceActor.effects.length, sourceActor.system.resources.health.value > 5], [0, true]);

  // Pressed on another GM's client: the active GM is asked.
  const sent = [];
  const other = createFoundryAutomationDispatcher({game: {user: {id: "gm-b"}, users: {activeGM: {id: "gm-a",
    query: async (...args) => { sent.push(args); return {ok: true}; }}}}, coordinator: gm, resolveAction: async () => ({ok: false})});
  assert.deepEqual(await other.releaseStored(effect), []);
  assert.deepEqual(sent, [[RELEASE_QUERY, {effectUuid: effect.uuid}, {timeout: 15000}]]);

  // Given to another creature: its giver casts its own spell at it.
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => ((uuid === sourceActor.uuid) ? sourceActor : null);
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
  targetActor.system.resources.health.value = 10;
  const boon = holdCast(targetActor, {action: "cure-item", level: 1}, {id: "boon", giver: sourceActor});
  const healed = sourceActor.system.resources.health.value;
  const [state] = await fixture.automation.releaseStored(boon);
  assert.equal(state?.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state?.errors ?? state).slice(0, 1500));
  assert.deepEqual([state.targets.map(target => target.actorId), targetActor.system.resources.health.value > 10,
    sourceActor.system.resources.health.value, targetActor.effects.length], [[targetActor.id], true, healed, 0]);
});

test("usedOptionActions: each drawn option's Action once, at the creatures that drew it; a picked option or none uses nothing", () => {
  const definition = {...drawsRays(), draw: {choiceId: "drawn", formula: "1d4", perTarget: true}};
  const targets = ["a", "b", "c"].map(id => ({actorId: `actor-${id}`, tokenId: id}));
  const state = byTarget => ({actionDefinition: definition, targets, results: {drawResolution: {byTarget}}});
  assert.deepEqual(usedOptionActions(state({a: ["bolt"], b: ["zap"], c: ["bolt"]})), [
    {actionId: "action:bolt", label: "Bolt", targets: [targets[0], targets[2]]}, {actionId: "action:zap", label: "Zap", targets: [targets[1]]}]);
  assert.deepEqual(usedOptionActions(state({all: ["zap"]})), [{actionId: "action:zap", label: "Zap", targets}]);
  // A creature's roll no target names (keyed by another of its refs) keeps its key, so it is looked for, not dropped:
  // no targets would turn the Action on its own creature.
  assert.deepEqual(usedOptionActions(state({"token-x": ["zap"]})), [{actionId: "action:zap", label: "Zap",
    targets: [{actorId: null, tokenId: "token-x"}]}]);
  const plain = {...definition, configuration: [{...definition.configuration[0], options: definition.configuration[0].options
    .map(({useAction: _use, ...option}) => option)}]};
  assert.deepEqual(usedOptionActions({...state({all: ["zap"]}), actionDefinition: plain}), []);
  assert.deepEqual(usedOptionActions({actionDefinition: definition, targets, configuration: {choices: {drawn: "zap"}}}), []);

  // Only a drawn option uses another Action: a picked one would make any limited Action free.
  const paths = candidate => validateActionDefinition(candidate).errors.map(entry => `${entry.path}: ${entry.message}`);
  assert.deepEqual(paths(drawsRays()), []);
  const picked = {...drawsRays(), draw: undefined};
  assert.deepEqual(paths(picked).map(line => line.split(":")[0]), ["configuration.0.options.0.useAction", "configuration.0.options.1.useAction"]);
  assert.deepEqual(paths(drawsRays("")).map(line => line.split(":")[0]), ["configuration.0.options.1.useAction"]);
  assert.deepEqual(paths(drawsRays("action:eye-rays")).map(line => line.split(":")[0]), ["configuration.0.options.1.useAction"], "not itself");
});

test("useAction: a Charmed creature's draw at its charmer is refused, as the Action it would use is", async t => {
  const {game, intent, sourceActor, targetActor} = syntheticRuntimeFixture(t, drawsRays());
  sourceActor.effects = [{id: "charm", statuses: new Set(["charmed"]), flags: {wildpath: {conditionEffect: {sourceRef: `uuid:${targetActor.uuid}`}}}}];
  const refused = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent});
  assert.equal(refused.ok, false, "Eye Rays at its charmer");
  const harmless = syntheticRuntimeFixture(t, {...drawsRays(), configuration: [{...drawsRays().configuration[0],
    options: drawsRays().configuration[0].options.map(({useAction: _use, ...option}) => option)}]});
  harmless.sourceActor.effects = [{id: "charm", statuses: new Set(["charmed"]),
    flags: {wildpath: {conditionEffect: {sourceRef: `uuid:${harmless.targetActor.uuid}`}}}}];
  const allowed = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: harmless.game, intent: harmless.intent});
  assert.equal(allowed.ok, true, allowed.reason);
});

test("draw.noRepeat: the draw reads its creature's record of this turn live, as it rolls, not when the intent arrives (Q25)", async t => {
  const {game, intent, sourceActor} = syntheticRuntimeFixture(t, {...drawsRays(), draw: {...drawsRays().draw, noRepeat: "turn"}});
  game.combat = {id: "combat-1", started: true, round: 1, turn: 0};
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent});
  assert.equal(resolved.ok, true, resolved.reason);
  assert.deepEqual(resolved.services.drawnThisTurn("action:eye-rays"), []);
  // An earlier Eye Rays completing after this intent arrived (it waited on the one-Action guard) is still seen.
  sourceActor.flags = {wildpath: {drawnTurn: {turn: "combat-1:1:0", drawn: [["action:eye-rays", "zap"], ["action:other", "bolt"]]}}};
  assert.deepEqual(resolved.services.drawnThisTurn("action:eye-rays"), ["zap"]);
  const planned = planStagedActionResolution({...resolved.options, services: resolved.services}).state;
  assert.deepEqual(planned.input.drawExcluded, ["zap"], "kept for the draw's rolls");
  game.combat = {...game.combat, turn: 1};
  assert.deepEqual(resolved.services.drawnThisTurn("action:eye-rays"), [], "a new turn");
});

test("Protective Bond: a reaction an effect gives (Bonded), offered while its giver has the feature; it takes the damage", async t => {
  const {action} = {action: {schemaVersion: 1, id: "action:protective-bond", label: "Protective Bond",
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}, range: {type: "self"}, targeting: {type: "self"},
    rider: {redirectDamage: {to: "self"}, protects: "target", teleportNextTo: true}}};
  const trigger = {schemaVersion: 1, id: "protective-bond", type: "Trigger", data: {kind: "reaction", event: "damage.applied",
    match: {phase: "before", notSourceTokenId: "{self}"}, giverItem: "protective-bond", action,
    triggerPredicate: {all: [{equals: {path: "targetEffects.bonded", value: true}}, {atMost: {path: "toTarget.{self}.distance", value: 30}},
      {not: {equals: {path: "toTarget.{self}.self", value: true}}}]}}};
  const cleric = {uuid: "Actor.cleric", documentName: "Actor", items: [{system: {active: true}, flags: {wildpath: {source: {identifier: "protective-bond"}}}}]};
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => (uuid === cleric.uuid ? cleric : null);
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
  const bonded = {id: "bonded", name: "Bonded", system: {ruleElements: [trigger]}, flags: {wildpath: {conditionEffect: {sourceRef: cleric.uuid}}}};
  const fixture = counterattackFixture(t, {reactor: "bystander", holderItems: []});
  fixture.holder.effects = [bonded];
  fixture.targetActor.effects = [...(fixture.targetActor.effects ?? []), {id: "bonded-too", name: "Bonded", system: {ruleElements: []}}];
  const declared = await fixture.player.declareActionIntent(fixture.intent);
  const record = fixture.gm.getRecord(declared.resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(fixture.offers.length, 1, "offered to the other bonded creature");
  assert.deepEqual([fixture.targetActor.system.resources.health.value, fixture.holder.system.resources.health.value], [30, 14],
    "it takes the 6 instead");
  assert.deepEqual(record.state.input.riderTeleport, {tokenId: "bystander-token", nextTo: "target-token"}, "and teleports beside it");
  // A bodyguard that swaps instead (rider.swap with a redirect to itself, Q49): it trades places with the creature it protects.
  action.rider = {redirectDamage: {to: "self"}, protects: "target", swap: true};
  const guard = counterattackFixture(t, {reactor: "bystander", holderItems: []});
  guard.holder.effects = [bonded];
  guard.targetActor.effects = [...(guard.targetActor.effects ?? []), {id: "bonded-too", name: "Bonded", system: {ruleElements: []}}];
  const guarded = guard.gm.getRecord((await guard.player.declareActionIntent(guard.intent)).resolutionId);
  assert.equal(guarded.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(guarded.state.errors).slice(0, 1500));
  assert.deepEqual([guard.holder.system.resources.health.value, guarded.state.input.riderSwap], [14, {"bystander-token": "target-token"}]);
  action.rider = {redirectDamage: {to: "self"}, protects: "target", teleportNextTo: true};

  // Its cleric without Protective Bond: no reaction.
  cleric.items = [];
  const plain = counterattackFixture(t, {reactor: "bystander", holderItems: []});
  plain.holder.effects = [bonded];
  plain.targetActor.effects = [{id: "bonded-too", name: "Bonded", system: {ruleElements: []}}];
  await plain.player.declareActionIntent(plain.intent);
  assert.equal(plain.offers.length, 0);
});

test("Flash of Genius: any failed check or save of an ally within 30 ft, adding its Intelligence modifier for its Reaction and a use", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {scene, targetToken} = syntheticRuntimeFixture(t);
  const flash = {id: "fog", name: "Flash of Genius", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["check", "save"],
    pool: "flash-of-genius", reaction: true, range: 30, addAbility: "intellect"}}}};
  const inventor = withFoundryActorSystem(fakeActor("inventor", {system: {...targetActorSystem(), abilities: {intellect: {value: 18}},
    resources: {reaction: {value: 1, max: 1}}, pools: [{id: "flash-of-genius", value: 2, max: 4}]}}));
  inventor.items = [flash];
  scene.tokens.push(fakeTokenDocument({id: "inventor-token", actor: inventor, scene, offset: {i: 1, j: 3}, disposition: targetToken.disposition}));
  const payers = [];
  const offer = withAllyTestOffers(null, targetToken, {effects: []}, {}, "save", {chooser: "target-controller", register: payer => payers.push(payer.id)});
  assert.deepEqual(offer.options.map(option => [option.payerRef, option.addFlat]), [["Actor.inventor", 4]], "any save, +4");
  assert.deepEqual(Object.keys(offer.options[0].plan.updates).sort(), ["system.pools.0.value", "system.resources.reaction.value"].sort(),
    "a use and its Reaction");
  inventor.system.resources.reaction.value = 0;
  assert.equal(withAllyTestOffers(null, targetToken, {effects: []}, {}, "save", {chooser: "target-controller"}), null, "no Reaction left");
});

test("Flash of Genius in an Action: a failed save gets the inventor's Intelligence modifier added, and saves", async () => {
  const inventor = withFoundryActorSystem(fakeActor("inventor", {system: {...actorSystem(), abilities: {intellect: {value: 18}},
    pools: [{id: "flash-of-genius", value: 2, max: 4}]}}));
  inventor.items = [{id: "fog", name: "Flash of Genius", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["check", "save"],
    pool: "flash-of-genius", reaction: true, range: 30, addAbility: "intellect"}}}}];
  // The target's ally, beside it (the attacker's allies are on the other side).
  const planned = await plannedWithConditions(fortitudeBlast("might"), {saveRoll: {total: 10, natural: 7, die: 7}, extraActors: [inventor],
    prepareTarget: actor => Object.defineProperty(actor, "token", {get: () => actor.tokens[0] ?? null})});
  const offerState = planned.state;
  const [choice] = offerState.pendingRequests;
  assert.ok(choice?.payload?.options?.some(option => /inventor/.test(option.value)), JSON.stringify(choice?.payload?.options));
  const answered = resumeStagedActionResolution({state: offerState, response: {resolutionId: offerState.id, requestId: choice.id, type: choice.type,
    value: {choices: {"heroic-inspiration": choice.payload.options.find(option => /inventor/.test(option.value)).value}}}}).state;
  assert.equal(answered.results.saveResolution.successes.length, 1, "10 + 4 = 14 saves against DC 13");
  assert.ok(answered.mutationPlans.some(plan => plan.payerRef === inventor.uuid), "the inventor pays");
});

test("an ally's test offer honours `predicate` and `succeed`: a Might save its ally makes succeed instead, not an Agility one", async () => {
  const guardian = withFoundryActorSystem(fakeActor("guardian", {system: {...actorSystem(), pools: [{id: "ward", value: 1, max: 1}]}}));
  guardian.items = [{id: "ward", name: "Ward", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["save"], succeed: true,
    pool: "ward", range: 30, predicate: {oneOf: {path: "save.ability", values: ["might"]}}}}}}];
  const planning = ability => plannedWithConditions(fortitudeBlast(ability), {saveRoll: {total: 5, natural: 5, die: 5}, extraActors: [guardian],
    prepareTarget: actor => Object.defineProperty(actor, "token", {get: () => actor.tokens[0] ?? null})});
  const offerState = (await planning("might")).state;
  const [choice] = offerState.pendingRequests;
  const option = choice?.payload?.options?.find(entry => /guardian/.test(entry.value));
  assert.equal(option?.label, "WILDPATH.INSPIRATION.SucceedInstead", JSON.stringify(choice?.payload?.options));
  const answered = resumeStagedActionResolution({state: offerState, response: {resolutionId: offerState.id, requestId: choice.id,
    type: choice.type, value: {choices: {"heroic-inspiration": option.value}}}}).state;
  assert.deepEqual([answered.pendingRequests.length, answered.results.saveResolution.successes[0]?.succeededBy], [0, "Ward"],
    "no new d20: it succeeds");
  assert.ok(answered.mutationPlans.some(plan => plan.payerRef === guardian.uuid), "the ally pays");
  assert.equal((await planning("agility")).state.pendingRequests.length, 0, "its predicate refuses an Agility save");
});

test("an own attack test offer's `predicate` reads the attack's context (its target's type)", async () => {
  const hunter = (type, value=1) => ({prepareSource: actor => {
    actor.system.pools = [{id: "hunt", value, max: 1}];
    actor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([["hunt", {id: "hunt", name: "Hunt",
      system: {active: true}, flags: {wildpath: {testOffer: {tests: ["attack"], reroll: true, pool: "hunt",
        predicate: {equals: {path: "attack.targetType", value: "undead"}}}}}}]]);
  }, prepareTarget: actor => { actor.system.details = {...(actor.system.details ?? {}), type}; }});
  const miss = {total: 5, natural: 2, die: 2};
  const offered = async type => (await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: miss, ...hunter(type)}))
    .state.pendingRequests[0]?.payload?.options?.map(option => option.value) ?? [];
  assert.deepEqual(await offered("undead"), ["test-offer:hunt", "keep"], "against an Undead");
  assert.deepEqual(await offered("beast"), [], "not against a Beast");
});

test("a test offer's `natural` holds for every change it makes: a set d20, a forced hit, a reroll", async () => {
  const lucky = spec => ({prepareSource: actor => {
    actor.system.pools = [{id: "luck", value: 1, max: 1}];
    actor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([["luck", {id: "luck", name: "Bent Coin",
      system: {active: true}, flags: {wildpath: {testOffer: {tests: ["attack"], natural: 2, pool: "luck", ...spec}}}}]]);
  }});
  const offered = async (spec, natural) => (await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: {total: natural + 3, natural, die: natural}, ...lucky(spec)}))
    .state.pendingRequests[0]?.payload?.options?.map(option => option.value) ?? [];
  for ( const spec of [{setNatural: 20}, {forceHit: true}, {reroll: true}] ) {
    assert.deepEqual([(await offered(spec, 2)).length, (await offered(spec, 3)).length], [2, 0], JSON.stringify(spec));
  }
});

test("the runtime forces a check's outcome and tells a save its distance, and an attack its target's own bar on critical hits", async t => {
  const pick = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:runtime-pick", label: "Pick", costs: {allOf: []}, targeting: {type: "self"},
    check: {ability: "agility", dc: {value: 15}}});
  pick.sourceActor.getRollOutcomes = domains => (domains.includes("check.agility") ? [{outcome: "automatic-failure"}] : []);
  const own = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: pick.game, intent: {...pick.intent, targetRefs: []}});
  assert.equal(own.options.check.outcome, "automatic-failure");
  // Its tool's proficiency joins the check's bonus.
  const bonus = async tools => {
    const lock = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:runtime-lock", label: "Lock", costs: {allOf: []}, targeting: {type: "self"},
      check: {ability: "agility", tool: "thief", dc: {value: 15}}});
    Object.assign(lock.sourceActor.system, {abilities: {agility: {value: 16}}, details: {level: 1}, training: {tools}});
    const {options} = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: lock.game, intent: {...lock.intent, targetRefs: []}});
    return options.check.modifier;
  };
  assert.deepEqual([await bonus([]), await bonus(["thief"])], [3, 5]);

  const frost = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:runtime-frost", label: "Frost", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "wits", dc: {value: 13}}});
  const seen = [];
  Object.assign(frost.targetActor, {getRollModes: (_domains, {context={}}={}) => { if ( context.save ) seen.push(context.save); return []; },
    getConditionImmunities: () => ["charmed"]});
  assert.equal((await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: frost.game, intent: frost.intent})).ok, true);
  assert.deepEqual([seen[0].distance, seen[0].immune], [5, {charmed: true}]);

  const strike = syntheticRuntimeFixture(t, meleeStrikeDefinition());
  strike.targetActor.getRollOutcomes = (domains, {context={}}={}) => ((domains.includes("attacked") && (context.attack?.targetHostile !== undefined))
    ? [{outcome: "critical-on-hit"}, {outcome: "no-critical"}] : []);
  const struck = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: strike.game, intent: strike.intent});
  assert.deepEqual(struck.options.attack.outcomesByTarget, {"target-token": "no-critical"});
});

test("an own test offer's `predicate` reads its Action's Item (`identifier`) and its check (`check.proficient`)", async () => {
  const offerOn = (spec, value=1) => ({prepareSource: actor => {
    actor.system.pools = [{id: "psi", value, max: 4}];
    actor.system.skills = {...(actor.system.skills ?? {}), stealth: {proficiency: 1}};
    actor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([["psi", {id: "psi", name: "Psi",
      system: {active: true}, flags: {wildpath: {testOffer: {pool: "psi", faces: {type: "constant", value: 6}, refundOnFail: true, ...spec}}}}]]);
  }});
  // Homing Strikes: only a miss with its Psychic Blade.
  const homing = {tests: ["attack"], predicate: {oneOf: {path: "identifier", values: ["psychic-blade"]}}};
  const miss = {total: 5, natural: 2, die: 2};
  const attackOptions = async identifier => (await plannedWithConditions(meleeStrikeDefinition(), {attackRoll: miss, ...offerOn(homing),
    actionFlags: {wildpath: {source: {identifier}}}})).state.pendingRequests[0]?.payload?.options ?? [];
  assert.deepEqual((await attackOptions("psychic-blade")).map(option => option.value), ["test-offer:psi", "keep"], "a Psychic Blade's miss");
  assert.deepEqual(await attackOptions("dagger"), [], "not a dagger's");
  // Psi-Bolstered Knack: only a failed check with a proficient skill.
  const knack = {tests: ["check"], predicate: {equals: {path: "check.proficient", value: true}}};
  const failedCheck = async skill => {
    const planned = await plannedWithConditions({schemaVersion: 1, id: "action:runtime-sneak", label: "Sneak", costs: {allOf: []},
      targeting: {type: "self"}, check: {ability: "agility", skill, dc: {value: 15}}}, offerOn(knack));
    const [request] = planned.state.pendingRequests;
    return resumeStagedActionResolution({state: planned.state, response: {resolutionId: planned.state.id, requestId: request.id, type: request.type,
      value: {requestId: request.payload.rollRequest.id, resolutionId: planned.state.id, type: request.payload.rollRequest.type, natural: 2, total: 2}}})
      .state.pendingRequests[0]?.payload?.options?.map(option => option.value) ?? [];
  };
  assert.deepEqual(await failedCheck("stealth"), ["test-offer:psi", "keep"], "a proficient Stealth check");
  assert.deepEqual(await failedCheck("athletics"), [], "not an Athletics check without proficiency");
});

test("an ally test offer's `reaction: \"others\"` (Guided Strike): free on its own roll, its Reaction too on an ally's", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {scene, targetActor, targetToken, targetSource} = syntheticRuntimeFixture(t);
  const guided = {id: "gs", name: "Guided Strike", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["attack"], range: 30, add: 10,
    reaction: "others", pool: "channel-divinity"}}}};
  targetActor.items = [guided];
  for ( const system of [targetSource, targetActor.system] ) {
    system.resources.reaction = {value: 1, max: 1};
    system.pools = [{id: "channel-divinity", value: 2, max: 2}];
  }
  const own = withAllyTestOffers(null, targetToken, {}, {}, "attack", {chooser: "target-controller"});
  assert.deepEqual([own.options.map(option => option.addFlat), Object.keys(own.options[0].plan.updates)], [[10], ["system.pools.0.value"]],
    "its own miss: a Channel Divinity, no Reaction");
  targetActor.items = [];
  const cleric = withFoundryActorSystem(fakeActor("cleric", {system: {...targetActorSystem(), resources: {reaction: {value: 1, max: 1}},
    pools: [{id: "channel-divinity", value: 2, max: 2}]}}));
  cleric.items = [guided];
  scene.tokens.push(fakeTokenDocument({id: "cleric-token", actor: cleric, scene, offset: {i: 1, j: 3}, disposition: targetToken.disposition}));
  const ally = withAllyTestOffers(null, targetToken, {}, {}, "attack", {chooser: "target-controller"});
  assert.deepEqual(Object.keys(ally.options[0].plan.updates).sort(), ["system.pools.0.value", "system.resources.reaction.value"].sort(),
    "an ally's miss: its Reaction too");
  cleric.system.resources.reaction.value = 0;
  assert.equal(withAllyTestOffers(null, targetToken, {}, {}, "attack", {chooser: "target-controller"}), null, "no Reaction left");
  targetActor.items = [guided];
  assert.deepEqual(withAllyTestOffers(null, targetToken, {}, {}, "attack", {chooser: "target-controller"}).options.map(option => option.payerRef),
    [targetActor.uuid], "its own still is, with no Reaction");

  // `nonhostile: true` (Q36): a neutral creature's miss within 30 feet is offered too, not one beyond, nor a hostile's.
  targetActor.items = [];
  cleric.system.resources.reaction.value = 1;
  const clericToken = scene.tokens.at(-1);
  const payers = () => withAllyTestOffers(null, targetToken, {}, {}, "attack", {chooser: "target-controller"})?.options.map(option => option.payerRef) ?? [];
  clericToken.disposition = 0;
  assert.deepEqual(payers(), [], "without the key a neutral creature is no ally");
  guided.flags.wildpath.testOffer.nonhostile = true;
  assert.deepEqual(payers(), [cleric.uuid], "a neutral creature's miss 15 feet away");
  // Never a GM-hidden one's to a player's creature (its prompt would name it), as a foe's is not; the GM's still is.
  targetToken.hidden = true;
  cleric.hasPlayerOwner = true;
  assert.deepEqual(payers(), [], "not a GM-hidden neutral creature's to a player's cleric");
  cleric.hasPlayerOwner = false;
  assert.deepEqual(payers(), [cleric.uuid], "a GM's cleric still sees it");
  targetToken.hidden = false;
  clericToken.y = 8 * scene.grid.sizeY;
  clericToken.getOccupiedGridSpaceOffsets = () => [{i: 1, j: 8}];
  assert.deepEqual(payers(), [], "not 40 feet away");
  clericToken.y = 3 * scene.grid.sizeY;
  clericToken.getOccupiedGridSpaceOffsets = () => [{i: 1, j: 3}];
  clericToken.disposition = -targetToken.disposition;
  assert.deepEqual(payers(), [], "never a hostile creature's");
  // `unlessStatus` (a status or a list) bars its bearer too.
  clericToken.disposition = targetToken.disposition;
  assert.deepEqual(payers(), [cleric.uuid]);
  guided.flags.wildpath.testOffer.unlessStatus = ["unconscious"];
  cleric.statuses = new Set(["unconscious"]);
  assert.deepEqual(payers(), [], "not while its bearer is Unconscious");
  // And its sibling `whileStatus` asks its bearer for its status there too.
  delete guided.flags.wildpath.testOffer.unlessStatus;
  guided.flags.wildpath.testOffer.whileStatus = "raging";
  cleric.statuses = new Set();
  assert.deepEqual(payers(), [], "not while its bearer is not raging");
  cleric.statuses = new Set(["raging"]);
  assert.deepEqual(payers(), [cleric.uuid], "while it is");
});

test("an ally test offer's prompt names the roll it answers: a failed roll on an attack or a check, a failed save on a save", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {scene, targetActor, targetToken, targetSource} = syntheticRuntimeFixture(t);
  const guided = {id: "gs", name: "Guided Strike", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["attack", "check", "save"],
    range: 30, add: 10, pool: "channel-divinity"}}}};
  targetActor.items = [guided];
  for ( const system of [targetSource, targetActor.system] ) system.pools = [{id: "channel-divinity", value: 2, max: 2}];
  const game = {i18n: {format: (key, data) => `${key}:${data.name}`}};
  const offered = (test, offer=null) => withAllyTestOffers(offer, targetToken, {}, game, test, {chooser: "target-controller"});
  const own = key => `WILDPATH.INSPIRATION.${key}:${targetActor.name}`;
  assert.deepEqual(["attack", "check", "save"].map(test => offered(test).label), [own("OwnTest"), own("OwnTest"), own("OwnSave")]);
  assert.equal(offered("attack").options[0].name, "Guided Strike", "its option carries its offer's name for the card");
  assert.equal(offered("attack").rollerName, targetActor.name, "and names its roller, for the question with the roll's numbers");
  // An ally's, beside the players' monster offer: asked under the same label.
  targetActor.items = [];
  const cleric = withFoundryActorSystem(fakeActor("cleric", {system: {...targetActorSystem(), pools: [{id: "channel-divinity", value: 2, max: 2}]}}));
  cleric.items = [guided];
  scene.tokens.push(fakeTokenDocument({id: "cleric-token", actor: cleric, scene, offset: {i: 1, j: 3}, disposition: targetToken.disposition}));
  const monster = {own: false, chooser: "gm", label: "monster", options: []};
  assert.deepEqual(["attack", "save"].map(test => offered(test, monster).options[0].offerLabel), [own("OwnTest"), own("OwnSave")]);
  // Beside a player's own Heroic Inspiration too: the ally is asked about the roll, not about Heroic Inspiration.
  const heroic = {own: true, chooser: "source-controller", label: "WILDPATH.INSPIRATION.Own", options: []};
  assert.deepEqual(["attack", "save"].map(test => offered(test, heroic).options[0]).map(option => [option.offerLabel, option.failedOnly]),
    [[own("OwnTest"), undefined], [own("OwnSave"), undefined]]);
});

test("Bountiful Luck: an ally's natural 1 only, never its own roll", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {scene, targetToken, targetActor} = syntheticRuntimeFixture(t);
  const luck = {id: "bl", name: "Bountiful Luck", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["check", "save"],
    pool: "reaction", range: 30, natural: 1, others: true}}}};
  const halfling = withFoundryActorSystem(fakeActor("halfling", {system: {...targetActorSystem(), resources: {reaction: {value: 1, max: 1}}}}));
  halfling.items = [luck];
  scene.tokens.push(fakeTokenDocument({id: "halfling-token", actor: halfling, scene, offset: {i: 1, j: 2}, disposition: targetToken.disposition}));
  const offer = withAllyTestOffers(null, targetToken, {effects: []}, {}, "save", {chooser: "target-controller"});
  assert.deepEqual(offer.options.map(option => [option.payerRef, option.natural]), [["Actor.halfling", 1]]);
  targetActor.items = [luck];
  targetActor.system.resources.reaction = {value: 1, max: 1};
  assert.equal(withAllyTestOffers(null, targetToken, {effects: []}, {}, "save", {chooser: "target-controller"}).options.length, 1,
    "its own Bountiful Luck is not offered on its own roll");
});

test("with no GM connected, a Player's Action that needs one is refused before it is paid for; a plain heal still commits", async t => {
  const self = {schemaVersion: 1, id: "action:alone", label: "Alone", costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "self"}, targeting: {type: "self"}};
  const optional = {id: "use", type: "option", label: "Use", required: true, defaultValue: "use", options: [{id: "use", label: "Use it", value: "use"},
    {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const use = async (parts, {choices=null, gm=false}={}) => {
    const {sourceActor, action, game} = syntheticRuntimeFixture(t, {...self, ...parts});
    game.user = game.users.get("player-a");
    if ( gm ) game.users.activeGM = game.users.get("gm-a");
    sourceActor.system.resources.health = {value: 5, max: 20};
    const intent = {...buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set()}}}).intent,
      ...(choices ? {configuration: {choices}} : {})};
    if ( gm || choices ) return foundryCanCommitLocallyForIntent({intent, userId: "player-a", game});
    const hub = createTestResolutionTransportHub({users: [{id: "player-a", active: true, isGM: false}]});
    const player = createMultiplayerActionCoordinator({userId: "player-a", users: () => hub.userDirectory(), activeGMUserId: null,
      transport: hub.createEndpoint({userId: "player-a"}), rollProviders: [createTestRollProvider({result: {natural: 4, total: 4}})],
      allowLocalWithoutGM: true, canCommitLocally: ({intent, userId}) => foundryCanCommitLocallyForIntent({intent, userId, game}),
      actionIntentResolver: ({intent, envelope}) => foundryActionIntentToStagedOptions({intent, senderUserId: envelope.senderUserId, game,
        persistencePort: createTestDocumentPersistenceAdapter()})});
    player.register();
    const declared = await player.declareActionIntent(intent);
    return [declared.ok ? player.getRecord(declared.resolutionId).state.status : declared.code, sourceActor.system.resources.action.value,
      sourceActor.system.resources.health.value];
  };
  const refused = [MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE, 1, 5];
  const teleport = {teleport: {distance: 30}};
  assert.deepEqual(await use(teleport), refused);
  assert.deepEqual(await use({summon: {actorRef: "Actor.familiar"}}), refused);
  assert.deepEqual(await use({targeting: {type: "area"}, area: {shape: "emanation", size: {value: 10, unit: "ft"},
    persistence: {duration: {rounds: 10}}}}), refused);
  assert.deepEqual(await use({healing: [{id: "heal", expression: {type: "constant", value: 7}}]}), [RESOLUTION_STATE_STATUS.COMPLETED, 0, 12]);
  // As its choices leave it: a declined "you can" teleports nobody. And with a GM connected nothing is held back.
  assert.equal(await use({...teleport, configuration: [optional]}, {choices: {use: "use"}}), false);
  assert.equal(await use({...teleport, configuration: [optional]}, {choices: {use: "decline"}}), true);
  assert.equal(await use(teleport, {gm: true}), true);
  assert.equal(refusalMessage({code: refused[0], reason: "No active GM."}, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.NeedsGM");
});

test("a refusal reaches its player in words: its own, a known lower-level reason, else a plain sentence (the GM sees why)", async () => {
  const {refusalMessage} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const game = isGM => ({user: {isGM}, i18n: {localize: key => `loc:${key}`, format: (key, data) => `fmt:${key}:${data.reason}`}});
  assert.equal(refusalMessage({code: "ACTION_REFUSED", reason: "A charmed creature can't harm its charmer."}, game(false)),
    "A charmed creature can't harm its charmer.");
  assert.equal(refusalMessage({code: "X", reason: "Option is not available: abc123"}, game(false)), "loc:WILDPATH.REFUSAL.OptionUnavailable");
  assert.equal(refusalMessage({code: "X", reason: "spell-slot.3 has 0 but needs 1"}, game(false)), "loc:WILDPATH.NOTIFY.PaymentUnavailable");
  assert.equal(refusalMessage({code: "X", reason: "The Action sender must own the acting Actor."}, game(false)), "loc:WILDPATH.REFUSAL.Generic");
  assert.equal(refusalMessage({code: "X", reason: "The Action sender must own the acting Actor."}, game(true)),
    "fmt:WILDPATH.NOTIFY.ActionFailed:The Action sender must own the acting Actor.");
});

test("Trance: a save against sleep magic succeeds unrolled; Relentless Hunter: damage calls for no check on its Hunter's Mark", async () => {
  const trance = [{schemaVersion: 1, id: "trance", type: "RollOutcome", predicate: {tagsAny: ["sleep"]},
    data: {domains: ["save"], outcome: "automatic-success"}}];
  const sleep = {...fortitudeBlast("wits"), id: "action:runtime-sleep", tags: ["spell", "sleep"], damage: [],
    effects: [{id: "effect-1", type: "condition", conditionId: "incapacitated", saveOutcomePolicy: "failure"}]};
  const slept = await plannedWithConditions(sleep, {target: [trance], saveRoll: {total: 1, natural: 1, die: 1}});
  assert.equal(slept.state.results.saveResolution.results[0].success, true, "a 1 still succeeds: magic can't put it to sleep");
  const awake = await plannedWithConditions({...sleep, tags: ["spell"]}, {target: [trance], saveRoll: {total: 1, natural: 1, die: 1}});
  assert.equal(awake.state.results.saveResolution.results[0].success, false, "other magic: rolled as usual");

  const relentless = [{schemaVersion: 1, id: "relentless-hunter", type: "RollOutcome",
    predicate: {equals: {path: "concentration.sustains.hunters-mark", value: true}}, data: {domains: ["concentration"], outcome: "automatic-success"}}];
  // A ranger on the Scene concentrating on Hunter's Mark (as a bystander a redirected hit may reach, it is planned for).
  const ranger = rules => {
    const actor = withConditions(fakeActor("ranger", {system: actorSystem()}), rules);
    Object.defineProperty(actor, "token", {get: () => actor.tokens[0] ?? null});
    const mark = {id: "mark", name: "Hunter's Mark", statuses: new Set(["hunters-mark"]),
      flags: {wildpath: {conditionEffect: {concentration: {sourceRef: "token:extra-0"}}}}};
    actor.effects = [{...mark, toObject: () => ({...structuredClone({...mark, statuses: []}), statuses: ["hunters-mark"]})}];
    return actor;
  };
  const checks = async rules => JSON.stringify((await plannedWithConditions(meleeStrikeDefinition(), {extraActors: [ranger(rules)],
    attackRoll: {total: 20, natural: 15, die: 15}})).state.input?.concentration ?? null);
  assert.match(await checks([]), /token:extra-0/u, "without it, damage would call for a concentration check");
  assert.doesNotMatch(await checks(relentless), /token:extra-0/u, "with it, none on the mark");
});

test("a willing creature only (targeting.notHostile): a target hostile to its source is refused, one on its side is not", async t => {
  const definition = {schemaVersion: 1, id: "action:carry", label: "Carry", costs: {allOf: []},
    range: {type: "touch", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1, notHostile: true}};
  const fixture = syntheticRuntimeFixture(t, definition);
  const ally = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  assert.equal(ally.ok, true, JSON.stringify(ally.reason));
  fixture.targetToken.disposition = 1;
  const enemy = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  assert.deepEqual([enemy.ok, enemy.reason], [false, "WILDPATH.COMMON.NotWilling"]);
});

test("a self spell a higher level spreads (scaleTargets on self) targets the chosen willing creatures, not only its user", async t => {
  const definition = {schemaVersion: 1, id: "action:spread", label: "Spread", costs: {allOf: []}, tags: ["spell"],
    range: {type: "self"}, targeting: {type: "self"},
    configuration: [{id: "level", type: "option", label: "Level", required: true,
      options: [7, 8].map(value => ({id: `level-${value}`, label: String(value), value})),
      effects: [{type: "scaleTargets", levelChoiceId: "level", baseLevel: 7, perLevel: 3,
        range: {type: "ranged", normal: {value: 10, unit: "ft"}}, notHostile: true}]}]};
  const fixture = syntheticRuntimeFixture(t, definition);
  const use = level => foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fixture.game,
    intent: {...fixture.intent, configuration: {choices: {level: `level-${level}`}}}});
  const base = await use(7);
  assert.equal(base.ok, true, JSON.stringify(base.reason));
  assert.deepEqual(base.options.targets.map(target => target.tokenId), ["source-token"], "at its own level: its user alone");
  const spread = await use(8);
  assert.equal(spread.ok, true, JSON.stringify(spread.reason));
  assert.deepEqual(spread.options.targets.map(target => target.tokenId), ["target-token"], "the chosen creature, not its user");
  fixture.targetToken.disposition = 1;
  const foe = await use(8);
  assert.deepEqual([foe.ok, foe.reason], [false, "WILDPATH.COMMON.NotWilling"], "never a creature hostile to it");
});

test("a compulsion to attack the nearest creature it can see (Compel attack: nearest) refuses an attack on a farther one", async t => {
  const fixture = syntheticRuntimeFixture(t);
  const use = () => foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  const bystander = fakeTokenDocument({id: "bystander", actor: withFoundryActorSystem(fakeActor("bystander", {system: actorSystem()})),
    scene: fixture.scene, offset: {i: 0, j: 1}});
  fixture.scene.tokens.push(bystander);
  fixture.sourceActor.effects = [{id: "berserk", name: "Berserk", statuses: new Set(["berserk"]),
    system: {ruleElements: [{schemaVersion: 1, id: "compel-nearest", type: "Compel", data: {attack: "nearest"}}]}}];
  const near = await use();
  assert.equal(near.ok, true, JSON.stringify(near.reason));
  // The target steps back two fields: the bystander beside the golem is now the nearest.
  Object.assign(fixture.targetToken, {x: 3 * fixture.scene.grid.sizeX, getOccupiedGridSpaceOffsets: () => [{i: 3, j: 0}]});
  const far = await use();
  assert.deepEqual([far.ok, far.reason], [false, "WILDPATH.REFUSAL.CompelledNearest"]);
  fixture.sourceActor.effects = [];
  assert.equal((await use()).ok, true, "without its Compel any target stands");
});

test("another creature only (targeting.notSelf): its source targeting itself is refused, another creature is not", async t => {
  const definition = {schemaVersion: 1, id: "action:help", label: "Help", costs: {allOf: []},
    range: {type: "ranged", normal: {value: 30, unit: "ft"}}, targeting: {type: "single", required: true, count: 1, notHostile: true, notSelf: true}};
  const fixture = syntheticRuntimeFixture(t, definition);
  const other = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  assert.equal(other.ok, true, JSON.stringify(other.reason));
  const built = buildFoundryActionUseIntent({actor: fixture.sourceActor, action: fixture.action,
    game: {user: {targets: new Set([{document: fixture.sourceToken}])}}});
  const self = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: built.intent, game: fixture.game});
  assert.deepEqual([self.ok, self.reason], [false, "WILDPATH.COMMON.NotSelf"]);
});

test("a target size limit (targeting.maxSize): a larger creature is refused before anything is rolled or spent (Telekinesis, Q41)", async t => {
  const definition = {schemaVersion: 1, id: "action:telekinesis", label: "Telekinesis", costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1, maxSize: "huge"},
    save: {ability: "might", dc: {value: 15}}};
  const fixture = syntheticRuntimeFixture(t, definition);
  const use = () => foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  Object.assign(fixture.targetToken, {width: 3, height: 3});
  const huge = await use();
  assert.equal(huge.ok, true, JSON.stringify(huge.reason));
  Object.assign(fixture.targetToken, {width: 4, height: 4});
  // The refusal names the largest size allowed.
  const previous = globalThis.game;
  globalThis.game = {i18n: {localize: key => `loc:${key}`, format: (key, data) => `${key}:${data.size}`}};
  t.after(() => { globalThis.game = previous; });
  const gargantuan = await use();
  assert.deepEqual([gargantuan.ok, gargantuan.reason, gargantuan.options], [false, "WILDPATH.COMMON.TargetTooLarge:loc:WILDPATH.SIZES.huge", undefined]);
  assert.equal(fixture.sourceActor.system.resources.action.value, 1, "its Action is not spent");
});

test("a swap with its target (swap: Bait and Switch) is refused before anything is spent when a creature would land on a third (Q49, Q113)", async t => {
  const definition = {schemaVersion: 1, id: "action:bait-and-switch", label: "Bait and Switch", costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "ranged", normal: {value: 30, unit: "ft"}}, targeting: {type: "single", required: true, count: 1, notHostile: true}, swap: true};
  const fixture = syntheticRuntimeFixture(t, definition);
  Object.assign(fixture.scene.grid, {getTopLeftPoint: offset => ({x: offset.i * 50, y: offset.j * 50}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 10})});
  // A Token `size` fields square with its top-left on field (i, j), placed as Foundry measures it.
  const place = (token, i, j, size=1) => Object.assign(token, {x: i * 50, y: j * 50, width: size, height: size,
    getCenterPoint(data={}) { return {x: (data.x ?? this.x) + (25 * size), y: (data.y ?? this.y) + (25 * size)}; },
    getOccupiedGridSpaceOffsets(data={}) {
      const [i0, j0] = [Math.floor((data.x ?? this.x) / 50), Math.floor((data.y ?? this.y) / 50)];
      return Array.from({length: size * size}, (_, n) => ({i: i0 + (n % size), j: j0 + Math.floor(n / size)}));
    }});
  // A Large ally on fields (0..1, 0..1), the user beside it on (2, 0): the ally lands on (2..3, 0..1), the user on (0, 0).
  place(fixture.targetToken, 0, 0, 2);
  place(fixture.sourceToken, 2, 0);
  const use = () => foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  const free = await use();
  assert.equal(free.ok, true, JSON.stringify(free.reason));
  assert.equal(planStagedActionResolution({...free.options, services: free.services}).state.actionDefinition.swap, true,
    "the definition the teleport adapter reads once it completes keeps it");
  const wolf = withFoundryActorSystem(fakeActor("wolf", {system: targetActorSystem()}));
  fixture.scene.tokens.push(place(fakeTokenDocument({id: "wolf-token", actor: wolf, scene: fixture.scene, offset: {i: 3, j: 1}}), 3, 1));
  const crowded = await use();
  assert.deepEqual([crowded.ok, crowded.reason, crowded.options], [false, "WILDPATH.TELEPORT.Occupied", undefined]);
  assert.equal(fixture.sourceActor.system.resources.action.value, 1, "its Action is not spent");
});

/** A Scene whose Tokens land on 50-px fields, with a lasting area over `field` barring teleports in (`bars.moves`), `area` merged in. */
function teleportWard(fixture, field, area={}) {
  Object.assign(fixture.scene.grid, {getTopLeftPoint: offset => ({x: offset.i * 50, y: offset.j * 50}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 10})});
  for ( const token of [fixture.sourceToken, fixture.targetToken] ) Object.assign(token, {width: 1, height: 1,
    getCenterPoint(data={}) { return {x: (data.x ?? this.x) + 25, y: (data.y ?? this.y) + 25}; },
    getOccupiedGridSpaceOffsets(data={}) { return [{i: Math.floor((data.x ?? this.x) / 50), j: Math.floor((data.y ?? this.y) / 50)}]; }});
  fixture.scene.tokens.get = id => fixture.scene.tokens.find(token => token.id === id);
  fixture.scene.regions = field ? [{id: "ward", flags: {wildpath: {area: {schemaVersion: 1, label: "Ward", topology: "square",
    fields: [field], shape: "radial", size: 5, attached: false, band: {bottom: null, top: null}, sourceTokenId: null,
    sourceActorRef: null, persistence: {oncePerTurn: true, concentration: false, duration: null, triggers: [],
      bars: {moves: ["teleport"], way: "in"}}, ...area}}}}] : [];
}

test("the authority refuses a teleport landing across an area's teleport bar (Forbiddance), never trusting the client's point", async t => {
  const definition = {schemaVersion: 1, id: "action:misty-step", label: "Misty Step", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "self", required: true}, teleport: {distance: 30}};
  const fixture = syntheticRuntimeFixture(t, definition);
  teleportWard(fixture, {x: 4, y: 0});
  const use = field => foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fixture.game, intent: {actorRef: fixture.sourceActor.uuid,
    actionRef: fixture.action.uuid, teleport: {point: {x: (field * 50) + 25, y: 25}}}});
  const barred = await use(4);
  assert.deepEqual([barred.ok, barred.reason, barred.options], [false, "WILDPATH.TELEPORT.Barred", undefined]);
  assert.equal(fixture.sourceActor.system.resources.action.value, 1, "its Action is not spent");
  const outside = await use(3);
  assert.equal(outside.ok, true, JSON.stringify(outside.reason));
  assert.deepEqual(outside.options.teleport, {sceneId: fixture.scene.id, tokenId: "source-token", x: 150, y: 0});
});

test("a teleport that bursts where it was hurts those beside it there, and lands (a Lich's Deathly Teleport)", async t => {
  const fixture = areaFixture(t);
  teleportWard(fixture, null);
  const {system: {definition}} = packCreatureItem("lich-mmLich0000000000", "Deathly Teleport");
  fixture.action.system.definition = {...definition, costs: {allOf: [{capability: "action", amount: 1}]}};
  // From field 0 to field 6, beside the bystander on field 5 and out of the target's reach on field 1.
  const intent = {...fixture.intent, area: {points: []}, teleport: {point: {x: 325, y: 25}}};
  const built = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game: fixture.game});
  assert.equal(built.ok, true, JSON.stringify(built.reason));
  assert.deepEqual([built.options.targets.map(target => target.tokenId), built.options.teleport],
    [["target-token"], {sceneId: fixture.scene.id, tokenId: "source-token", x: 300, y: 0}]);
  const record = await declaredRecord(fixture.game, intent, {rolls: [{total: 11}]});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.deepEqual([fixture.targetActor, fixture.far].map(actor => actor.system.resources.health.value), [19, 30]);
});

test("a teleport that bursts where it lands runs its save around its creature once it is there (a Solar's Radiant Teleport)", async t => {
  const {sourceActor, sourceToken, targetToken, farToken, automation} = lastingAreaFixture(t, {rollProviders: [createTestRollProvider({result: {natural: 1, total: 1}})]});
  const item = packCreatureItem("solar-mmSolar000000000", "Radiant Teleport");
  assert.deepEqual([item.system.definition.targeting.type, item.system.definition.teleport, item.system.definition.save, item.system.definition.damage],
    ["self", {distance: 60}, undefined, undefined]);
  sourceActor.items = [item];
  let key = 0;
  const completed = async (tags = [`id:${item.system.definition.id}`]) => (await automation.dispatch("action.completed", {actor: sourceActor,
    token: sourceToken, targets: [], key: `radiant-${++key}`, tags})).flatMap(state => state.targets.map(entry => entry.tokenId));
  assert.deepEqual(await completed(), [targetToken.id], "around it, not on itself");
  assert.deepEqual(await completed(["id:action:other"]), [], "another of its Actions brings none");
  sourceToken.getOccupiedGridSpaceOffsets = () => [{i: 6, j: 0}];
  assert.deepEqual(await completed(), [farToken.id], "where it has landed");
});

test("the authority refuses a swap (swap: Bait and Switch) when either creature would land across an area's teleport bar", async t => {
  const definition = {schemaVersion: 1, id: "action:bait-and-switch", label: "Bait and Switch", costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "ranged", normal: {value: 30, unit: "ft"}}, targeting: {type: "single", required: true, count: 1, notHostile: true}, swap: true};
  const fixture = syntheticRuntimeFixture(t, definition);
  const use = () => foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  // The user on field (0, 0), its ally on (1, 0): a ward over the ally's field bars the user, one over the user's the ally.
  for ( const field of [{x: 1, y: 0}, {x: 0, y: 0}] ) {
    teleportWard(fixture, field);
    const barred = await use();
    assert.deepEqual([barred.ok, barred.reason, barred.options], [false, "WILDPATH.TELEPORT.Barred", undefined], JSON.stringify(field));
  }
  assert.equal(fixture.sourceActor.system.resources.action.value, 1, "its Action is not spent");
  teleportWard(fixture, null);
  const free = await use();
  assert.equal(free.ok, true, JSON.stringify(free.reason));
  // A 5-foot ward attached to the ally three fields away, its space included, moves with it in the swap: the user lands
  // inside it having crossed no edge of it.
  teleportWard(fixture, {x: 3, y: 0}, {attached: true, anchorTokenId: "target-token", persistence: {oncePerTurn: true, concentration: false,
    duration: null, triggers: [], includesSpace: true, bars: {moves: ["teleport"], way: "in"}}});
  fixture.targetToken.x = 150;
  const carried = await use();
  assert.equal(carried.ok, true, JSON.stringify(carried.reason));
});

test("only an eligible target (targeting.eligible): sight one way or the other, a condition, a subtype; refused, nothing spent (Q75, Q127)", async t => {
  const glare = eligible => ({schemaVersion: 1, id: "action:glare", label: "Dreadful Glare", costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1, eligible},
    save: {ability: "wits", dc: {value: 11}}});
  const seesSource = {equals: {path: "seesSource", value: true}};
  assert.equal(validateActionDefinition(glare(seesSource)).ok, true);
  assert.deepEqual(validateActionDefinition(glare({sees: true})).errors.map(error => error.path), ["targeting.eligible"]);
  const use = async (definition, {source=[], target=[], details}={}) => {
    const fixture = syntheticRuntimeFixture(t, definition);
    fixture.sourceActor.statuses = new Set(source);
    fixture.targetActor.statuses = new Set(target);
    if ( details ) fixture.targetActor.system.details = details;
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
    assert.equal(fixture.sourceActor.system.resources.action.value, 1, "its Action is not spent");
    return resolved.ok ? true : resolved.reason;
  };
  // 2014 Dreadful Glare: "If the target can see the mummy". A Blinded target can't; the mummy Blinded still is seen.
  assert.equal(await use(glare(seesSource)), true);
  assert.equal(await use(glare(seesSource), {target: ["blinded"]}), "WILDPATH.COMMON.NotEligible");
  assert.equal(await use(glare(seesSource), {source: ["blinded"]}), true, "one way: the target sees the mummy");
  assert.equal(await use(glare(seesSource), {source: ["invisible"]}), "WILDPATH.COMMON.NotEligible", "an Invisible mummy is unseen");
  // 2024: "one creature the mummy can see": the other way.
  const seenBySource = glare({equals: {path: "seenBySource", value: true}});
  assert.equal(await use(seenBySource, {source: ["blinded"]}), "WILDPATH.COMMON.NotSeen", "the refusal says why");
  assert.equal(await use(seenBySource, {target: ["blinded"]}), true);
  // What else it reads of the target: its conditions and its creature data.
  const screech = glare({all: [{missingCondition: "deafened"}, {not: {equals: {path: "actor.system.details.subtype", value: "demon"}}}]});
  assert.equal(await use(screech), true);
  assert.equal(await use(screech, {target: ["deafened"]}), "WILDPATH.COMMON.NotEligible");
  assert.equal(await use(screech, {details: {type: "fiend", subtype: "demon"}}), "WILDPATH.COMMON.NotEligible");
});

test("a Will-o'-Wisp's Consume Life takes only a living creature at 0 Hit Points; a refused one costs nothing", async t => {
  const {system: {definition}} = packCreatureItem("will-o-wisp-mmWillowisp00000", "Consume Life (Save)");
  const use = async (value, statuses=[]) => {
    const fixture = syntheticRuntimeFixture(t, {...definition, costs: {allOf: [{capability: "action", amount: 1}]}}, {targetHealth: value});
    fixture.targetActor.statuses = new Set(statuses);
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
    assert.equal(fixture.sourceActor.system.resources.action.value, 1);
    return resolved.ok ? true : resolved.reason;
  };
  assert.deepEqual([await use(0), await use(1), await use(0, ["dead"])], [true, "WILDPATH.COMMON.NotEligible", "WILDPATH.COMMON.NotEligible"]);
});

test("targeting.eligible reads a target's stat block name and its controllers: a Swarm of Rats no one controls (Pipes of the Sewers, Q18.6)", async t => {
  const sway = {schemaVersion: 1, id: "action:sway", label: "Sway Rats", costs: {allOf: []}, range: {type: "ranged", normal: {value: 30, unit: "ft"}},
    targeting: {type: "single", required: true, count: 1, eligible: {all: [{equals: {path: "actor.name", value: "Swarm of Rats"}},
      {atMost: {path: "actor.system.companion.controllers.length", value: 0}}]}}, save: {ability: "wits", dc: {value: 15}}};
  const use = async ({name="Swarm of Rats", controllers=[]}={}) => {
    const fixture = syntheticRuntimeFixture(t, sway);
    fixture.targetActor.name = name;
    fixture.targetActor.system.companion = {kind: "companion", controllers};
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
    return resolved.ok ? true : resolved.reason;
  };
  assert.equal(await use(), true, "a swarm of rats no one controls");
  assert.equal(await use({name: "Swarm of Bats"}), "WILDPATH.COMMON.NotEligible", "another swarm");
  assert.equal(await use({controllers: ["Actor.druid"]}), "WILDPATH.COMMON.NotEligible", "under another creature's control");

  // Its `requires` reads whether such a creature stands in its range at all (`eligibleTargetInRange`): the owner's "enable
  // taking another swarm when an eligible uncontrolled swarm is available", as the action bar greys it out.
  const available = async ({range=30, ...target}={}) => {
    const fixture = syntheticRuntimeFixture(t, {...sway, range: {type: "ranged", normal: {value: range, unit: "ft"}},
      requires: {equals: {path: "eligibleTargetInRange", value: true}}});
    fixture.targetActor.name = target.name ?? "Swarm of Rats";
    fixture.targetActor.system.companion = {kind: "companion", controllers: target.controllers ?? []};
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
    const {eligibleTargetInRange} = await import("../module/adapters/foundry-v14-auras.mjs");
    return [resolved.ok ? true : resolved.reason, eligibleTargetInRange({range: {normal: {value: range}}, targeting: sway.targeting}, fixture.sourceToken)];
  };
  assert.deepEqual(await available(), [true, true], "a swarm no one controls within 30 feet");
  assert.deepEqual(await available({name: "Swarm of Bats"}), ["WILDPATH.ITEM.CannotUse", false], "none eligible: not available");
  assert.deepEqual(await available({controllers: ["Actor.druid"]}), ["WILDPATH.ITEM.CannotUse", false]);
  assert.deepEqual(await available({range: 0}), ["WILDPATH.ITEM.CannotUse", false], "none in its range");
});

test("an area leaves out a creature its targeting.eligible doesn't admit (a 2014 Vrock's screech: one that can hear it and isn't a demon, Q74)", async t => {
  const {game, intent, action, sourceToken, targetToken, targetActor, far, farToken, scene} = areaFixture(t, {size: 30, self: true, shape: "emanation"});
  const screech = {all: [{missingCondition: "deafened"}, {not: {any: [{equals: {path: "actor.system.details.type", value: "demon"}},
    {equals: {path: "actor.system.details.subtype", value: "demon"}}]}}]};
  action.system.definition.targeting = {type: "area", eligible: screech};
  const caught = async () => {
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 25, y: 25}]}}, senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    return resolved.options.targets.map(target => target.tokenId);
  };
  assert.deepEqual(await caught(), ["target-token", "far-token"], "both hear it");
  targetActor.statuses = new Set(["deafened"]);
  assert.deepEqual(await caught(), ["far-token"], "a Deafened creature is left out");
  targetActor.statuses = new Set();
  far.system.details = {type: "fiend", subtype: "demon"};
  assert.deepEqual(await caught(), ["target-token"], "a demon is left out");
  far.system.details = {};
  // "Each enemy in" a Planetar's Holy Burst: not its own side, nor a neutral creature before it turns hostile.
  action.system.definition.targeting = {type: "area", eligible: {equals: {path: "hostile", value: true}}};
  const sides = async (...dispositions) => {
    [sourceToken.disposition, targetToken.disposition, farToken.disposition] = dispositions;
    return caught();
  };
  assert.deepEqual(await sides(1, 1, -1), ["far-token"], "its ally is left out");
  assert.deepEqual(await sides(-1, 1, -1), ["target-token"], "the same from the other side");
  assert.deepEqual(await sides(1, 0, -1), ["far-token"], "a neutral creature is no enemy yet");
  // The Robe of Scintillating Colors in a dark room (Q75): its own Bright Light isn't on the Scene yet as its targets are
  // judged, so `seesSource` would leave out all without Darkvision; `seesLitSource` counts its wearer lit.
  scene.tokenVision = true;
  action.system.definition.targeting = {type: "area", eligible: {equals: {path: "seesSource", value: true}}};
  assert.deepEqual(await caught(), [], "in the dark, unseen by both");
  action.system.definition.targeting = {type: "area", eligible: {equals: {path: "seesLitSource", value: true}}};
  assert.deepEqual(await caught(), ["target-token", "far-token"], "lit by its own light, seen by both");
  targetActor.statuses = new Set(["blinded"]);
  assert.deepEqual(await caught(), ["far-token"], "a Blinded creature still doesn't see it");
});

test("an area and an Action the authority runs leave out a creature on another plane than their source's (planeOf)", async t => {
  const {game, intent, sourceActor, targetActor, far} = areaFixture(t, {size: 30, self: true, shape: "emanation"});
  const caught = async () => {
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 25, y: 25}]}}, senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    return resolved.options.targets.map(target => target.tokenId);
  };
  targetActor.statuses = new Set(["ethereal"]);
  assert.deepEqual(await caught(), ["far-token"], "an ethereal creature");
  WILDPATH.CONDITIONS.shadowed = {id: "shadowed", plane: "shadow", ruleElements: []};
  t.after(() => { delete WILDPATH.CONDITIONS.shadowed; });
  far.statuses = new Set(["shadowed"]);
  assert.deepEqual(await caught(), [], "a homebrew plane's creature too");
  sourceActor.statuses = new Set(["shadowed"]);
  assert.deepEqual(await caught(), ["far-token"], "the source on its plane reaches it, not the ethereal one");
  // A lasting area's or an aura's own Action (the authority's) skips its target on another plane rather than failing.
  const fixture = syntheticRuntimeFixture(t, fortitudeBlast("agility"));
  fixture.targetActor.statuses = new Set(["ethereal"]);
  const skipped = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game, action: fixture.action});
  assert.deepEqual([skipped.ok, skipped.noTargets], [false, true], "left out, so none is left: it ends rather than waiting");
});

test("a held creature only (targeting.sourceCondition): a target without that condition from its source is refused (Reel)", async t => {
  const definition = {schemaVersion: 1, id: "action:reel", label: "Reel", costs: {allOf: []}, push: {distance: 30, toward: true},
    targeting: {type: "multiple", required: true, count: 20, sourceCondition: "grappled"}};
  const fixture = syntheticRuntimeFixture(t, definition);
  // The refusal names the condition it needs.
  const previous = globalThis.game;
  globalThis.game = {i18n: {localize: key => `loc:${key}`, format: (key, data) => `${key}:${data.condition}`}};
  t.after(() => { globalThis.game = previous; });
  const free = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  assert.deepEqual([free.ok, free.reason], [false, "WILDPATH.COMMON.NotHeld:loc:WILDPATH.CONDITIONS.Grappled"]);
  // Grappled by another creature is not held by this one.
  const grappled = sourceRef => ({id: "grab", statuses: new Set(["grappled"]), flags: {wildpath: {conditionEffect: {sourceRef}}}});
  fixture.targetActor.effects = [grappled("Actor.someone-else")];
  assert.equal((await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game})).ok, false);
  fixture.targetActor.effects = [grappled(fixture.sourceActor.uuid)];
  const held = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  assert.equal(held.ok, true, JSON.stringify(held.reason));
  // A custom mark (Phantasmal Force's) is no condition: its refusal names none rather than showing its slug.
  definition.targeting.sourceCondition = "seeing-illusions";
  const unmarked = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  assert.deepEqual([unmarked.ok, unmarked.reason.split(":")[0], unmarked.reason.includes("seeing-illusions")], [false, "WILDPATH.COMMON.NotMarked", false]);
});

test("an aimed push (push.choose): the authority checks its landing again and passes options.pushTo; none or a far one is refused", async t => {
  const definition = {schemaVersion: 1, id: "action:telekinesis", label: "Telekinesis", costs: {allOf: []},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "might", dc: {value: 15}}, push: {distance: 30, choose: "space", inRange: true}};
  const fixture = syntheticRuntimeFixture(t, definition);
  // What a landing's checks ask of the Scene and Tokens (FakeSquareGrid: offset i the column, j the row).
  Object.assign(fixture.scene.grid, {getTopLeftPoint: ({i, j}) => ({x: i * 50, y: j * 50}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 50 * 5})});
  for ( const token of fixture.scene.tokens ) Object.assign(token, {
    getCenterPoint: (at=token) => ({x: at.x + 25, y: at.y + 25}),
    getSnappedPosition: at => ({x: Math.round(at.x / 50) * 50, y: Math.round(at.y / 50) * 50}),
    getOccupiedGridSpaceOffsets: (at=token) => [fixture.scene.grid.getOffset({x: at.x + 1, y: at.y + 1})]});
  const use = push => foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: {...fixture.intent, ...push}, game: fixture.game});
  assert.deepEqual([(await use({})).ok, (await use({})).reason], [false, "WILDPATH.PUSH.Place"]);
  const far = await use({push: {point: {x: 50 + 25, y: 400 + 25}}});
  assert.deepEqual([far.ok, far.reason], [false, "WILDPATH.PUSH.OutOfRange"], "40 feet from the creature");
  const near = await use({push: {point: {x: 60, y: 260}}});
  assert.equal(near.ok, true, JSON.stringify(near.reason));
  assert.deepEqual(near.options.pushTo, {tokenId: "target-token", x: 50, y: 250});
  // A creature on the straight way there stops the walk short, so the authority refuses that landing too.
  const blocker = fakeTokenDocument({id: "blocker-token", actor: withFoundryActorSystem(fakeActor("blocker", {system: targetActorSystem()})),
    scene: fixture.scene, offset: {i: 1, j: 2}});
  Object.assign(blocker, {getCenterPoint: (at=blocker) => ({x: at.x + 25, y: at.y + 25}),
    getOccupiedGridSpaceOffsets: (at=blocker) => [fixture.scene.grid.getOffset({x: at.x + 1, y: at.y + 1})]});
  fixture.scene.tokens.push(blocker);
  const blocked = await use({push: {point: {x: 60, y: 260}}});
  assert.deepEqual([blocked.ok, blocked.reason], [false, "WILDPATH.PUSH.Blocked"]);
  const beside = await use({push: {point: {x: 160, y: 260}}});
  assert.equal(beside.ok, true, `a landing whose way passes beside it: ${beside.reason}`);
});

test("a throw (push.thrown, Fling, Q42): the creatures on its landing are targets too, each saving, unchosen; the thrown one still held and small enough", async t => {
  const definition = {schemaVersion: 1, id: "action:fling", label: "Fling", costs: {allOf: []},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1, sourceCondition: "grappled",
      maxSize: "large"}, save: {ability: "agility", dc: {value: 25}},
    damage: [{id: "fling", expression: {type: "dice", number: 4, faces: 8}, damageType: "bludgeoning", saveOutcomePolicy: {success: "half", failure: "full"}}],
    effects: [{id: "prone", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}],
    push: {distance: 60, choose: "space", thrown: true, seen: true}};
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(validateActionDefinition({...definition, push: {distance: 60, thrown: true}}).errors.map(error => error.path), ["push.thrown"]);
  assert.deepEqual(validateActionDefinition({...definition, push: {...definition.push, on: "hit"}}).errors.map(error => error.path), ["push.on"]);
  assert.deepEqual(validateActionDefinition({...definition, targetChoice: {from: "creatures", range: 30}}).errors.map(error => error.path),
    ["push.choose"], "an aimed push on a creature picked after its offer");
  const fixture = syntheticRuntimeFixture(t, definition);
  Object.assign(fixture.scene.grid, {getTopLeftPoint: ({i, j}) => ({x: i * 50, y: j * 50}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 50 * 5})});
  fixture.scene.walls = [];
  const shaped = token => Object.assign(token, {
    getCenterPoint: (at=token) => ({x: at.x + (25 * (token.width ?? 1)), y: at.y + (25 * (token.width ?? 1))}),
    getOccupiedGridSpaceOffsets: (at=token) => Array.from({length: (token.width ?? 1) ** 2}, (_, n) =>
      ({i: Math.floor(at.x / 50) + (n % (token.width ?? 1)), j: Math.floor(at.y / 50) + Math.floor(n / (token.width ?? 1))}))});
  for ( const token of fixture.scene.tokens ) shaped(token);
  // An ally standing where the creature is thrown: a Huge one the kraken does not hold.
  const ally = withFoundryActorSystem(fakeActor("ally", {system: targetActorSystem()}));
  const allyToken = shaped(Object.assign(fakeTokenDocument({id: "ally-token", actor: ally, scene: fixture.scene, offset: {i: 6, j: 0}}),
    {width: 3, height: 3}));
  Object.assign(ally, {uuid: `${allyToken.uuid}.Actor.ally`, isToken: true, token: allyToken, tokens: [allyToken]});
  fixture.scene.tokens.push(allyToken);
  const fromFixture = globalThis.fromUuid;
  globalThis.fromUuid = async ref => ((ref === ally.uuid) ? ally : fromFixture(ref));
  const use = (point=null) => foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fixture.game,
    intent: {...fixture.intent, ...(point ? {push: {point}} : {})}});
  const previous = globalThis.game;
  globalThis.game = {i18n: {localize: key => key, format: key => key}};
  t.after(() => { globalThis.game = previous; });
  assert.equal((await use({x: 310, y: 10})).reason, "WILDPATH.COMMON.NotHeld", "not held by the kraken");
  fixture.targetActor.effects = [{id: "grab", statuses: new Set(["grappled"]), flags: {wildpath: {conditionEffect: {sourceRef: fixture.sourceActor.uuid}}}}];
  assert.equal((await use()).reason, "WILDPATH.PUSH.Place");
  const open = await use({x: 210, y: 210});
  assert.equal(open.ok, true, JSON.stringify(open.reason));
  assert.deepEqual([open.options.targets.map(target => target.tokenId), open.options.pushTo], [["target-token"], {tokenId: "target-token", x: 200, y: 200}]);
  const onAlly = await use({x: 310, y: 10});
  assert.equal(onAlly.ok, true, JSON.stringify(onAlly.reason));
  assert.deepEqual(onAlly.options.targets.map(target => target.tokenId), ["target-token", "ally-token"],
    "the ally where it lands saves too, though Huge, not held and not chosen");
  assert.equal(onAlly.options.pushTo.x, 250, "the thrown creature ends beside it");
  const planned = planStagedActionResolution({...onAlly.options, services: onAlly.services});
  assert.notEqual(planned.state.status, "failed", JSON.stringify(planned.state.trace?.at?.(-1) ?? planned.state.failure ?? null));
  assert.deepEqual(planned.state.pendingRequests.filter(request => request.payload?.rollKind === "save")
    .map(request => request.payload.targets.map(target => target.tokenId ?? target.target?.tokenId)), [["target-token"], ["ally-token"]], "each makes its own save");
  assert.equal((await use({x: 960, y: 10})).reason, "WILDPATH.PUSH.OutOfRange", "beyond 60 feet of the kraken");
  Object.assign(fixture.targetToken, {width: 3, height: 3});
  assert.equal((await use({x: 210, y: 210})).reason, "WILDPATH.COMMON.TargetTooLarge", "the thrown creature is Huge");
});

test("shared healing (a Trigger of kind shared-healing: Life Bond, homebrew): a summoned creature near its healed summoner shares the healing", async t => {
  const {sharedHealingRule, healedOthersFor} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const trigger = data => ({schemaVersion: 1, id: "t", type: "Trigger", data: {event: "healing.applied", ...data}});
  const vitality = {id: "sv", name: "Shared Vitality", system: {active: true, ruleElements: [trigger({kind: "shared-healing", from: "summoner",
    range: 10, minimumCastLevel: 0, tagsAll: ["spell"]})]}};
  assert.deepEqual(sharedHealingRule({items: [vitality]}), {name: "Shared Vitality", range: 10, minimumCastLevel: 0, tagsAll: ["spell"]});
  assert.equal(sharedHealingRule({items: [{...vitality, system: {...vitality.system, active: false}}]}), null, "an inactive feature");
  assert.equal(sharedHealingRule({items: []}), null);
  assert.deepEqual(sharedHealingRule({items: [{name: "Life Bond", system: {ruleElements: [trigger({kind: "shared-healing"})]}}]}),
    {name: "Life Bond", range: 5, minimumCastLevel: 1, tagsAll: ["spell"]}, "the defaults");
  // Blessed Healer's reward reads only its own kind: a shared-healing Trigger is no healer reward.
  const healer = {name: "Blessed Healer", system: {ruleElements: [trigger({kind: "healer", othersOnly: true, hitPoints: {type: "add",
    terms: [{type: "constant", value: 2}, {type: "context", path: "castLevel"}]}})]}};
  assert.equal(healedOthersFor({uuid: "Actor.c", items: [vitality]}, {}, 3), null);
  assert.equal(healedOthersFor({uuid: "Actor.c", items: [healer]}, {}, 3)?.hitPoints, 5, "2 + the slot's level");
  // In play: the healed target's summon 5 feet away, with the homebrew rule, shares a spell's healing (no slot needed).
  const f = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "healing:spell", label: "Healing spell", tags: ["spell"],
    targeting: {type: "single", required: true, count: 1}, healing: [{id: "fixed", expression: {type: "constant", value: 6}}]});
  const familiar = withFoundryActorSystem(fakeActor("familiar", {system: targetActorSystem()}));
  familiar.items = [vitality];
  const token = fakeTokenDocument({id: "familiar-token", actor: familiar, scene: f.scene, offset: {i: 2, j: 0}, disposition: f.targetToken.disposition});
  token.flags = {wildpath: {summon: {casterUuid: f.targetActor.uuid}}};
  f.scene.tokens.push(token);
  const bonds = async () => (await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: f.intent, game: f.game}))
    .options.durability.lifeBonds ?? [];
  assert.deepEqual((await bonds()).map(bond => bond.target.tokenId), ["familiar-token"]);
  familiar.items = [{...vitality, system: {active: true, ruleElements: [trigger({kind: "shared-healing", tagsAll: ["spell"]})]}}];
  assert.deepEqual(await bonds(), [], "Life Bond's own defaults: a cantrip-level cast (0) is not level 1+");
});

test("a slot's healing features (SRD: Disciple of Life, Blessed Healer) add to a slot's Cure Wounds, never to a Staff of Healing's charges", async t => {
  const pack = name => JSON.parse(readFileSync(new URL(`../packs/_source/srd-items/${name}.json`, import.meta.url), "utf8")).system;
  const features = ["disciple-of-life-phbclcDiscipleOf", "blessed-healer-phbclcBlessedHea"].map(name => ({id: name, uuid: `Item.${name}`, type: "feature", name,
    system: {modifiers: [], ...pack(name)}}));
  const bonuses = async (name, choice, pool) => {
    const f = syntheticRuntimeFixture(t, pack(name).definition);
    f.sourceActor.system.pools = [{id: pool, label: pool, value: 4, max: 10}];
    f.sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([...f.sourceActor.items.entries(), ...features.map(item => [item.id, item])]);
    Object.assign(f.sourceActor, {statuses: new Set(), flags: {}, allApplicableEffects: () => [], getStatistic: WildPathActor.prototype.getStatistic});
    Object.setPrototypeOf(f.sourceActor, WildPathActor.prototype);
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: f.game,
      intent: {...f.intent, configuration: {choices: {"spell-slot": choice}}}});
    assert.equal(resolved.ok, true, resolved.reason);
    return [resolved.options.healing?.modifierTotal ?? 0, resolved.options.durability.onHeal?.hitPoints ?? 0];
  };
  assert.deepEqual(await bonuses("cure-wounds-phbsplCureWounds", {resourceId: "spell-slot.2"}, "spell-slot.2"), [4, 4], "2 + the slot's level");
  for ( const level of ["level-1", "level-4"] ) {
    assert.deepEqual(await bonuses("staff-of-healing-cure-wounds-39dl98cmojfi0000", {optionId: level}, "staff-of-healing"), [0, 0], level);
  }
});

test("a healed target that regains the most any healing gives (Beacon of Hope) is marked by its Token for the healing stage", async t => {
  const f = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "healing:cure", label: "Cure", tags: ["spell"],
    targeting: {type: "single", required: true, count: 1}, healing: [{id: "cure", expression: {type: "dice", number: 2, faces: 8}}]});
  const healing = async () => (await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: f.intent, game: f.game})).options.healing;
  assert.equal((await healing())?.maximumByTarget, undefined, "no rule: nobody marked");
  f.targetActor.healingMaximized = () => true;
  assert.deepEqual((await healing()).maximumByTarget, {[f.targetToken.id]: true});
});

test("healing its own creature by the damage dealt (appliesTo: \"source\") commits on it; a spell's is shared with its bonded steed, another's not", async t => {
  const touch = tags => ({schemaVersion: 1, id: "action:touch", label: "Touch", ...(tags ? {tags} : {}),
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}, range: {type: "touch"},
    targeting: {type: "single", required: true, count: 1},
    damage: [{id: "necrotic", expression: {type: "constant", value: 6}, damageType: "necrotic", provenance: "spell-base"}],
    healing: [{id: "share", healingType: "healing", appliesTo: "source", amount: {damage: ["necrotic"]}}]});
  const used = async tags => {
    const fixture = syntheticRuntimeFixture(t, touch(tags));
    fixture.sourceActor.system.resources.health = {value: 10, max: 30};
    const steed = withFoundryActorSystem(fakeActor("steed", {system: targetActorSystem(5, 20)}));
    steed.items = [{name: "Life Bond", system: {active: true, ruleElements: [{schemaVersion: 1, id: "bond", type: "Trigger",
      data: {event: "healing.applied", kind: "shared-healing", minimumCastLevel: 0, tagsAll: ["spell"]}}]}}];
    const token = fakeTokenDocument({id: "steed-token", actor: steed, scene: fixture.scene, offset: {i: 0, j: 1}});
    Object.assign(steed, {uuid: `${token.uuid}.Actor.steed`, isToken: true, token, tokens: [token]});
    token.flags = {wildpath: {summon: {casterUuid: fixture.sourceActor.uuid}}};
    fixture.scene.tokens.push(token);
    const resolved = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game});
    assert.equal(resolved.ok, true, resolved.reason);
    assert.equal(resolved.options.targetActors[fixture.sourceActor.uuid], fixture.sourceActor, "committed on like a target");
    const record = await declaredRecord(fixture.game, fixture.intent);
    return [fixture.targetActor.system.resources.health.value, fixture.sourceActor.system.resources.health.value, steed.system.resources.health.value,
      record.state.results.healingResolution.results.map(result => [result.target.tokenId, result.total])];
  };
  assert.deepEqual(await used(["spell"]), [14, 16, 11, [["source-token", 6]]], "6 Necrotic dealt, 6 regained, and its steed 5 ft away regains 6 too");
  assert.deepEqual(await used(null), [14, 16, 5, [["source-token", 6]]], "not a spell: its steed's Life Bond gives nothing");
});

test("an effect row on its own creature gated by a predicate reads that creature's statuses, not failing the Action on another", async t => {
  const used = async statuses => {
    const fixture = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:steel", label: "Steel", costs: {allOf: []},
      targeting: {type: "single", required: true, count: 1},
      effects: [{id: "steeled", type: "condition", conditionId: "invisible", appliesTo: "source", predicate: {hasCondition: "poisoned"}}]});
    fixture.sourceActor.statuses = new Set(statuses);
    const record = await declaredRecord(fixture.game, fixture.intent);
    assert.equal(record.options.targetActors[fixture.sourceActor.uuid], fixture.sourceActor, "its own creature is there to read");
    return record.state.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.conditionId);
  };
  assert.deepEqual(await used([]), [], "not Poisoned: the row is skipped, the Action completes");
  assert.deepEqual(await used(["poisoned"]), ["invisible"]);
});

for ( const hiddenOrDead of ["hidden", "dead"] ) test(`healing one creature an area covered (appliesTo: {from: "area"}): a ${hiddenOrDead} creature in it is never offered`, async t => {
  const fixture = areaFixture(t, {shape: "wall", size: 25});
  fixture.action.system.definition.healing = [{id: "aid", healingType: "healing", expression: {type: "constant", value: 5}, appliesTo: {from: "area"}}];
  if ( hiddenOrDead === "hidden" ) fixture.farToken.hidden = true;
  else fixture.far.statuses = new Set(["dead"]);
  const record = await declaredRecord(fixture.game, {...fixture.intent, area: {points: [{x: 75, y: 25}, {x: 125, y: 25}]}});
  // Live 9: a dead creature is an object, so the area passes it by (no save, no damage); a hidden one is still in it.
  const dead = hiddenOrDead === "dead";
  assert.deepEqual(record.options.targets.map(target => target.tokenId), dead ? ["target-token"] : ["target-token", "far-token"],
    dead ? "the dead creature is not in the area" : "both in the area");
  assert.deepEqual([fixture.targetActor.system.resources.health.value, fixture.far.system.resources.health.value], [29, dead ? 30 : 24],
    "the only creature it may go to takes it unasked: 30 less 6, then 5");
});

/**
 * A 25-foot wall over the target and the bystander, its targeting `extra` (a refinementPolicy); `prepare` changes the fixture.
 * The plan, its target refinement request (if any) and a resume answering it with `decisions` (by Token id).
 */
async function chosenAreaPlan(t, extra, prepare=() => {}) {
  const fixture = areaFixture(t, {shape: "wall", size: 25});
  Object.assign(fixture.action.system.definition.targeting, extra);
  prepare(fixture);
  const resolved = await foundryActionIntentToStagedOptions({intent: {...fixture.intent, area: {points: [{x: 75, y: 25}, {x: 125, y: 25}]}},
    senderUserId: "player-a", game: fixture.game});
  assert.equal(resolved.ok, true, resolved.reason);
  const planned = planStagedActionResolution({...resolved.options, services: resolved.services});
  const request = planned.state.pendingRequests.find(entry => entry.type === RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT) ?? null;
  const idOf = tokenId => request.payload.candidates.find(candidate => candidate.target?.tokenId === tokenId)?.id;
  const answer = decisions => resumeStagedActionResolution({state: planned.state, services: resolved.services, response: {resolutionId: planned.state.id,
    requestId: request.id, type: request.type, value: {decisions: decisions.map(([operation, tokenId]) => ({operation,
      targetId: idOf(tokenId) ?? tokenId}))}}});
  const plans = (state, type) => state.mutationPlans.filter(entry => entry.type === type).map(entry => [entry.target.tokenId, entry.plan.to]);
  return {fixture, planned, request, answer, plans, services: resolved.services};
}

test("each creature of its user's choice in an area (refinementPolicy.requiresSelection, Q105 (b)): asked, all ticked; those left out are spared", async t => {
  const plain = await chosenAreaPlan(t, {});
  assert.equal(plain.request, null, "a plain area asks no one: every creature in it");
  const {request, answer, plans} = await chosenAreaPlan(t, {refinementPolicy: {requiresSelection: true}});
  const chooser = projectPendingRequestPayloadForChooser(request.type, request.payload);
  assert.deepEqual(chooser.candidates.map(candidate => [candidate.target.tokenId, candidate.selected]),
    [["target-token", true], ["far-token", true]], "its user is asked, every creature in it ticked at first");
  const spared = answer([["deselect", "target-token"]]);
  assert.equal(spared.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(spared.state.errors));
  assert.deepEqual(plans(spared.state, "durabilityDamage"), [["far-token", 24]], "the creature left out takes nothing");
  const none = answer([["deselect", "target-token"], ["deselect", "far-token"]]);
  assert.deepEqual([none.state.status, plans(none.state, "durabilityDamage")], [RESOLUTION_STATE_STATUS.READY_TO_COMMIT, []],
    "every creature left out: it still happens");
  assert.equal(answer([["deselect", "source-token"]]).ok, false, "one not in the area is refused");
  const empty = await chosenAreaPlan(t, {refinementPolicy: {requiresSelection: true}}, fixture => {
    for ( const actor of [fixture.targetActor, fixture.far] ) actor.statuses = new Set(["dead"]);
  });
  assert.deepEqual([empty.request, empty.planned.state.status], [null, RESOLUTION_STATE_STATUS.READY_TO_COMMIT],
    "an area that caught no one asks no one");
  // Slow: "up to six creatures of your choice" - at most that many (here one) stay chosen.
  const one = await chosenAreaPlan(t, {count: 1, refinementPolicy: {requiresSelection: true}});
  assert.equal(one.answer([]).ok, false, "both left chosen: too many");
  assert.deepEqual(plans(one.answer([["deselect", "far-token"]]).state, "durabilityDamage"), [["target-token", 24]]);
});

test("each creature of a player's choice in an area: a GM-hidden one is not offered to the player and stays chosen", async t => {
  const hidden = fixture => {
    fixture.farToken.hidden = true;
    fixture.sourceActor.hasPlayerOwner = true;
  };
  const {request, answer, plans} = await chosenAreaPlan(t, {refinementPolicy: {requiresSelection: true}}, hidden);
  const chooser = projectPendingRequestPayloadForChooser(request.type, request.payload);
  assert.deepEqual(chooser.candidates.map(candidate => candidate.target.tokenId), ["target-token"], "not listed, not even unnamed");
  assert.deepEqual(plans(answer([["deselect", "target-token"]]).state, "durabilityDamage"), [["far-token", 24]], "still caught");
  const gm = await chosenAreaPlan(t, {refinementPolicy: {requiresSelection: true}}, fixture => { fixture.farToken.hidden = true; });
  assert.deepEqual(projectPendingRequestPayloadForChooser(gm.request.type, gm.request.payload).candidates
    .map(candidate => candidate.target.tokenId), ["target-token", "far-token"], "the GM's creature's choice lists it");
});

test("an area's from: \"area\" healing goes to a creature it covered, chosen or not, though none was chosen (Land's Aid, Q77, Q105 (b))", async t => {
  const aid = fixture => {
    fixture.action.system.definition.healing = [{id: "aid", healingType: "healing", expression: {type: "constant", value: 5},
      appliesTo: {from: "area"}}];
    fixture.targetActor.statuses = new Set(["dead"]);
    fixture.far.system.resources.health.value = 20;
  };
  const {answer, plans} = await chosenAreaPlan(t, {refinementPolicy: {requiresSelection: true}}, aid);
  const spared = answer([["deselect", "far-token"]]);
  assert.equal(spared.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(spared.state.errors));
  assert.deepEqual([plans(spared.state, "durabilityDamage"), plans(spared.state, "durabilityHealing")], [[], [["far-token", 25]]],
    "the only living creature in it was left out: no damage, and it regains 5");
  // Gated on a failed save, it is earned and received only by a target that failed it, never by one left out.
  const gated = await chosenAreaPlan(t, {refinementPolicy: {requiresSelection: true}}, fixture => {
    aid(fixture);
    fixture.targetActor.statuses = new Set();
    fixture.targetActor.system.resources.health.value = 20;
    Object.assign(fixture.action.system.definition, {damage: [], save: {ability: "agility", dc: {value: 13}}});
    fixture.action.system.definition.healing[0].saveOutcomePolicy = "failure";
  });
  const saving = gated.answer([["deselect", "far-token"]]).state;
  const save = saving.pendingRequests.find(entry => entry.payload?.rollKind === "save");
  const roll = save.payload.rollRequest;
  const saved = resumeStagedActionResolution({state: saving, services: gated.services, response: {resolutionId: saving.id,
    requestId: save.id, type: save.type, value: {requestId: roll.id, resolutionId: saving.id, type: roll.type, natural: 1, total: 1}}}).state;
  assert.deepEqual([saved.pendingRequests.map(entry => entry.type), plans(saved, "durabilityHealing")], [[], [["target-token", 25]]],
    "the target that failed takes it unasked; the creature left out is not offered");
});

test("an Action that may damage its own creature (a choice adding sourceDamage) plans and commits on the caster too", async t => {
  const definition = {...meleeStrikeDefinition(), configuration: [{id: "backlash", type: "select-one", label: "Backlash", required: false,
    options: [{id: "on", value: "on", label: "On", effects: [{type: "add-source-damage", damage: [{id: "self", damageType: "necrotic",
      expression: {type: "constant", value: 3}}]}]}]}]};
  const f = syntheticRuntimeFixture(t, definition);
  const resolved = await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "player-a", game: f.game});
  assert.equal(resolved.ok, true, resolved.reason);
  assert.equal(resolved.options.targetActors[f.sourceActor.uuid], f.sourceActor, "committed on like a target");
  assert.ok(resolved.options.durability.targetSystems[f.sourceActor.uuid]?.resources, "its snapshot is planned on");
  const g = syntheticRuntimeFixture(t);
  const plain = await foundryActionIntentToStagedOptions({intent: g.intent, senderUserId: "player-a", game: g.game});
  assert.equal(plain.options.durability.targetSystems[g.sourceActor.uuid], undefined, "not without one");
});

test("an Action that damages its own creature and starts a concentration gives the caster a Concentration state, concentrating before or not", async t => {
  const backlash = {configuration: [{id: "backlash", type: "select-one", label: "Backlash", required: false,
    options: [{id: "on", value: "on", label: "On", effects: [{type: "add-source-damage", damage: [{id: "self", damageType: "necrotic",
      expression: {type: "constant", value: 3}}]}]}]}]};
  const state = async definition => {
    const f = syntheticRuntimeFixture(t, definition);
    const resolved = await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "player-a", game: f.game});
    assert.equal(resolved.ok, true, resolved.reason);
    return resolved.options.concentration?.states?.[f.sourceActor.uuid] ?? null;
  };
  const starting = await state({...meleeStrikeDefinition(), ...backlash, concentration: {}});
  assert.equal(starting?.concentrating, true, "its check keeps the concentration this Action starts");
  const policy = async () => {
    const f = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), ...backlash, concentration: {}});
    return (await foundryActionIntentToStagedOptions({intent: f.intent, senderUserId: "player-a", game: f.game})).options.concentration.policy;
  };
  assert.equal((await policy()).maximumDC, 30, "2024: its DC is at most 30");
  const modern = {...WILDPATH.CONCENTRATION};
  Object.assign(WILDPATH.CONCENTRATION, WILDPATH.CONCENTRATION_2014);
  try {
    assert.equal((await policy()).maximumDC, null, "2014: no cap");
  } finally {
    Object.assign(WILDPATH.CONCENTRATION, modern);
  }
  assert.equal(await state({...meleeStrikeDefinition(), ...backlash}), null, "none without a concentration");
  assert.equal(await state({...meleeStrikeDefinition(), concentration: {}}), null, "none without damage to itself");
});

test("a potion given to a willing creature within 5 feet hastes that creature, its giver its source, and spends the potion once (Potion of Speed)", async t => {
  const fs = await import("node:fs");
  const potion = JSON.parse(fs.readFileSync("packs/_source/srd-items/potion-of-speed-haste-1epg8pfsxegr5000.json", "utf8"));
  const fixture = syntheticRuntimeFixture(t, potion.system.definition);
  fixture.sourceActor.system.pools = [{id: "potion-of-speed", value: 1, max: 1}];
  const plan = async intent => {
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent, game: fixture.game});
    if ( !resolved.ok ) return resolved;
    const planned = await planStagedActionResolution(resolved.options);
    assert.equal(planned.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(planned.state.errors));
    return planned.state.mutationPlans;
  };
  const given = await plan(fixture.intent);
  assert.deepEqual(given.filter(entry => entry.type === "conditionEffect").map(entry => [entry.definition.name, entry.target.actor.ref, entry.sourceRef]),
    [["Hasted", "actor:target-model", "token:source-token"]], "Hasted on the creature it is given to, its giver the source");
  assert.deepEqual(given.filter(entry => entry.type === "resourcePayment").map(entry => entry.plan.updates),
    [{"system.resources.bonus.value": 0, "system.pools.0.value": 0}], "its giver's Bonus Action and the potion's one use, once");
  const drunk = buildFoundryActionUseIntent({actor: fixture.sourceActor, action: fixture.action,
    game: {user: {targets: new Set([{document: fixture.sourceToken}])}}});
  assert.deepEqual((await plan(drunk.intent)).filter(entry => entry.type === "conditionEffect").map(entry => entry.target.actor.ref),
    ["actor:source-model"], "drunk: Hasted on its drinker");
  const untargeted = buildFoundryActionUseIntent({actor: fixture.sourceActor, action: fixture.action, game: {user: {targets: new Set()}}});
  assert.deepEqual((await plan(untargeted.intent)).filter(entry => entry.type === "conditionEffect").map(entry => entry.target.actor.ref),
    ["actor:source-model"], "nothing targeted: drunk by its user (selfIfNone)");
  fixture.targetToken.disposition = 1;
  const foe = await plan(fixture.intent);
  assert.deepEqual([foe.ok, foe.reason], [false, "WILDPATH.COMMON.NotWilling"], "never given to a hostile creature");
});

test("a potion is drunk by a user with no Token the authority sees: its range needs none to reach its own drinker", async t => {
  const fs = await import("node:fs");
  const potion = JSON.parse(fs.readFileSync("packs/_source/srd-items/potion-of-speed-haste-1epg8pfsxegr5000.json", "utf8"));
  const fixture = syntheticRuntimeFixture(t, potion.system.definition);
  fixture.sourceActor.system.pools = [{id: "potion-of-speed", value: 1, max: 1}];
  // Its Token on a Scene the authority does not view, or none at all.
  fixture.scene.tokens = [fixture.targetToken];
  Object.assign(fixture.sourceActor, {isToken: false, token: null, tokens: []});
  const intent = buildFoundryActionUseIntent({actor: fixture.sourceActor, action: fixture.action, game: {user: {targets: new Set()}}}).intent;
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent, game: fixture.game});
  assert.equal(resolved.ok, true, resolved.reason);
  const planned = await planStagedActionResolution(resolved.options);
  assert.equal(planned.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(planned.state.errors));
  assert.deepEqual(planned.state.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.target.target.actorId),
    ["source-model"], "Hasted on its drinker");
});

// Gap-analysis multi-area: one use placing several lasting areas (`persistence.count`), each moved in turn (`moveArea.each`).
const SPHERE = {...BURNING, id: "action:sphere-discharge", targeting: {type: "single", notSelf: true}};

test("a use placing several lasting areas makes each a Region of its own from its own clicks, its creatures hit once", async t => {
  const {scene, game, intent, targetActor, far, player} = lastingAreaFixture(t, {on: ["area.entered"], action: SPHERE,
    persistence: {count: 2, budget: {springs: 1}}});
  const refused = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 125, y: 25}]}}, senderUserId: "player-a", game});
  assert.equal(refused.ok, false, "two areas need two placements");
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}], more: [[{x: 275, y: 25}]]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.deepEqual(scene.regions.map(region => region.flags.wildpath.area.fields.length), [9, 9], "two Regions, one at each click");
  assert.notDeepEqual(scene.regions[0].flags.wildpath.area.fields, scene.regions[1].flags.wildpath.area.fields);
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [24, 24], "each burst hits its own creature");
  // Both on one spot: a creature in both is still one target.
  const twice = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 125, y: 25}], more: [[{x: 125, y: 25}]]}},
    senderUserId: "player-a", game});
  assert.deepEqual([twice.ok, twice.options.targets.map(target => target.tokenId), twice.options.persistentArea.more.length],
    [true, ["target-token"], 1]);
});

test("an instant area with a count is placed that many times, a creature in two of them hit once and one out of range refused", async t => {
  const swarm = {...fortitudeBlast("agility"), range: {type: "ranged", normal: {value: 30, unit: "ft"}}, targeting: {type: "area"},
    area: {shape: "radial", size: {value: 5, unit: "ft"}, count: 2}};
  const {scene, game, intent} = syntheticRuntimeFixture(t, swarm);
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  const use = area => foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: {...intent, area}});
  const both = await use({points: [{x: 125, y: 25}], more: [[{x: 125, y: 75}]]});
  assert.equal(both.ok, true, both.reason);
  assert.deepEqual([both.options.targets.map(target => target.tokenId), both.options.persistentArea ?? null], [["target-token"], null]);
  assert.equal((await use({points: [{x: 125, y: 25}]})).ok, false, "one placement of two");
  assert.match((await use({points: [{x: 125, y: 25}], more: [[{x: 425, y: 25}]]})).reason, /range/iu, "the second out of range");
  const paths = (area, extra={}) => validateActionDefinition({...swarm, area: {...swarm.area, ...area}, ...extra}).errors.map(error => error.path);
  assert.deepEqual([paths({}), paths({count: 0}), paths({count: 22}), paths({count: "{{areas}}"}), paths({shape: "emanation"})],
    [[], ["area.count"], ["area.count"], ["area.count"], ["area.count"]]);
});

test("a creature in a later area of a use placing several is judged for cover from that area's own origin", async t => {
  const blast = {...fortitudeBlast("agility"), range: {type: "ranged", normal: {value: 30, unit: "ft"}}, targeting: {type: "area"},
    area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {count: 2, duration: {unit: "round", value: 10}}}};
  const {scene, game, intent} = syntheticRuntimeFixture(t, blast);
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  // A low wall only between the first area's origin (field 5,3, empty) and the target's top corners (Half Cover), the
  // target at (1,0) standing in the second area (2,0).
  walled(t, scene, (a, b) => (a.x === 275) && (a.y === 175) && (b.y < 10));
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game,
    intent: {...intent, area: {points: [{x: 275, y: 175}], more: [[{x: 125, y: 25}]]}}});
  assert.equal(resolved.ok, true, resolved.reason);
  assert.deepEqual([resolved.options.targets.map(target => target.tokenId), resolved.options.context.cover ?? [],
    resolved.options.save?.modifiersByTarget?.["target-token"] ?? 0], [["target-token"], [], 0], "no cover from its own sphere");
});

test("a creature's several areas move each in turn (moveArea.each), named by Region; a moved piece springs on a creature, not on its caster", async t => {
  const {scene, sourceToken, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"],
    action: SPHERE, persistence: {count: 2, budget: {springs: 1}}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}], more: [[{x: 275, y: 25}]]}});
  const [first, second] = scene.regions;
  const fieldsOf = token => createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(token).footprint.fields;
  const health = targetActor.system.resources.health.value;
  // The first onto its caster (spared: not sprung), the second onto the target (sprung and gone).
  await areas.move({options: {areaMove: [{sceneId: scene.id, regionId: first.id, fields: fieldsOf(sourceToken)},
    {sceneId: scene.id, regionId: second.id, fields: fieldsOf(targetToken)}]}});
  assert.equal(targetActor.system.resources.health.value, health - 4, "the creature it reached takes its discharge");
  assert.deepEqual(scene.regions.map(region => region.id), [first.id], "the second sprang once and ended; the first still stands");
  assert.deepEqual(first.flags.wildpath.area.fields, fieldsOf(sourceToken));

  // Its Action: each sent Region placed by its own clicks, within its distance.
  const mover = {schemaVersion: 1, id: "action:move-spheres", label: "Move Spheres", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION,
    amount: 1}]}, targeting: {type: "none"}, moveArea: {of: "action:sphere", distance: 30, each: true}};
  const moving = syntheticRuntimeFixture(t, mover);
  moving.scene.grid.measurePath = ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 50 * 5});
  const sphere = (id, fields) => ({id, flags: {wildpath: {area: {actionDefinitionId: "action:sphere", sourceActorRef: moving.sourceActor.uuid,
    topology: "square", fields, shape: "radial", size: 5, persistence: {}}}}});
  moving.scene.regions = [sphere("a", [{x: 3, y: 3}]), sphere("b", [{x: 6, y: 6}])];
  const use = moves => foundryActionIntentToStagedOptions({senderUserId: "player-a", game: moving.game,
    intent: {...moving.intent, area: {points: moves[0]?.points ?? [], moves}}});
  const moved = await use([{regionId: "a", points: [{x: 225, y: 225}]}, {regionId: "b", points: [{x: 375, y: 375}]}]);
  assert.equal(moved.ok, true, moved.reason);
  assert.deepEqual(moved.options.areaMove.map(entry => [entry.regionId, entry.fields.length]), [["a", 9], ["b", 9]]);
  assert.equal((await use([{regionId: "b", points: [{x: 375, y: 375}]}])).options.areaMove.length, 1, "one left where it is");
  for ( const [moves, why] of [[[{regionId: "a", points: [{x: 225, y: 225}]}, {regionId: "a", points: [{x: 225, y: 225}]}], "one twice"],
    [[{regionId: "z", points: [{x: 225, y: 225}]}], "not its own"], [[], "none"],
    [[{regionId: "a", points: [{x: 225, y: 225}]}, {regionId: "b", points: [{x: 675, y: 675}]}], "one too far"]] ) {
    assert.equal((await use(moves)).ok, false, why);
  }
  // Without each, its first area moves by the plain clicks, as before.
  delete mover.moveArea.each;
  const plain = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: moving.game,
    intent: {...moving.intent, area: {points: [{x: 225, y: 225}]}}});
  assert.deepEqual([plain.ok, plain.options?.areaMove?.regionId], [true, "a"], plain.reason);
});

test("a lasting area's count and moveArea.each are validated; a trigger may use a token its Action's choice binds", () => {
  const area = (persistence, extra={}) => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {triggers: [{on: ["area.entered"], action: BURNING}], ...persistence}}, ...extra});
  const paths = definition => validateActionDefinition(definition).errors.map(error => error.path);
  const chosen = {configuration: [{id: "pieces", type: "number", min: 1, max: 4, effects: [{type: "bindChoice"}]}]};
  assert.deepEqual([paths(area({count: 3})), paths(area({count: "{{pieces}}"}, chosen))], [[], []]);
  for ( const count of [0, 1.5, "{{pieces}}", "three"] ) assert.deepEqual(paths(area({count})), ["area.persistence.count"], `count ${count}`);
  // No more than the sanitizer passes on (MAX_AREA_PLACEMENTS), so a use is never refused after every click.
  const most = max => ({configuration: [{...chosen.configuration[0], max}]});
  assert.deepEqual([paths(area({count: 21})), paths(area({count: 22})), paths(area({count: "{{pieces}}"}, most(22))),
    paths(area({count: "{{pieces}}"}, most(undefined)))], [[], ["area.persistence.count"], ["area.persistence.count"], ["area.persistence.count"]]);
  assert.equal(sanitizeActionIntentPayload({area: {points: [{x: 0, y: 0}], more: Array.from({length: 25}, () => [{x: 0, y: 0}])}})
    .area.more.length, 20, "the sanitizer passes on the 20 others a count of 21 sends");
  assert.deepEqual(paths({...area({count: 2}), area: {shape: "emanation", size: {value: 5, unit: "ft"}, persistence: {count: 2}}}),
    ["area.persistence.count"], "an emanation surrounds one creature");
  const table = {...BURNING, damage: [{...BURNING.damage[0], expression: {type: "table", key: {type: "constant", value: "{{pieces}}"},
    rows: {1: {type: "dice", number: 4, faces: 12}}}}]};
  const keyed = {triggers: [{on: ["area.entered"], action: table}]};
  assert.deepEqual([paths(area(keyed, chosen)), paths(area(keyed))], [[], ["area.persistence.triggers.0.action"]],
    "bound by its choice, else no number");
  const mover = each => ({schemaVersion: 1, id: "action:m", label: "M", costs: {allOf: []}, targeting: {type: "none"},
    moveArea: {of: "action:a", distance: 30, each}});
  assert.deepEqual([paths(mover(true)), paths(mover(undefined)), paths(mover("yes"))], [[], [], ["moveArea"]]);
});

test("an automatic Action on several creatures, one left out behind Total Cover, still reaches the others", async t => {
  const {sourceActor, sourceToken, targetActor, far, automation} = lastingAreaFixture(t);
  targetActor.statuses = new Set(["coverTotal"]);
  sourceActor.items = [triggerFeature("burst", {event: "creature.died", around: {radius: 25, affects: "others"}})];
  const before = far.system.resources.health.value;
  await automation.dispatch("creature.died", {actor: sourceActor, token: sourceToken});
  assert.equal(far.system.resources.health.value, before - 4, "its count follows the creature left out, not every one given");
});

test("targeting.within: a target a bolt leaps to is judged for cover from the other targets too, not only its user (Chain Lightning)", async t => {
  const chain = {...fortitudeBlast("agility"), id: "action:runtime-chain", range: {type: "ranged", normal: {value: 30, unit: "ft"}},
    targeting: {type: "multiple", required: true, count: 2, within: {anchor: "first-target", feet: 30}}};
  const {scene, game, intent, sourceToken} = syntheticRuntimeFixture(t, chain);
  const far = withFoundryActorSystem(fakeActor("far-model", {system: targetActorSystem(30, 30)}));
  const farToken = fakeTokenDocument({id: "far-token", actor: far, scene, offset: {i: 5, j: 0}});
  Object.assign(far, {uuid: `${farToken.uuid}.Actor.far-model`, isToken: true, token: farToken, tokens: [farToken]});
  scene.tokens.push(farToken);
  const resolveFirst = globalThis.fromUuid;
  globalThis.fromUuid = async ref => (ref === far.uuid ? far : resolveFirst(ref));
  const both = {...intent, targetRefs: [...intent.targetRefs, {actorRef: far.uuid, tokenId: farToken.id, sceneId: scene.id}]};
  const resolve = () => foundryActionIntentToStagedOptions({intent: both, senderUserId: "player-a", game});
  // A wall between its user (column 0) and the far creature (column 5) alone, not between the two targets.
  walled(t, scene, (a, b) => (Math.min(a.x, b.x) < 50) && (Math.max(a.x, b.x) > 250));
  assert.equal(actionCover({definition: chain, sourceToken, targetToken: farToken}), "total", "from its user: Total Cover");
  const leaping = await resolve();
  assert.equal(leaping.ok, true, leaping.reason);
  assert.deepEqual((leaping.options.context.cover ?? []).map(entry => entry.degree), [], "none from the first target");
  // Walls between its user and every target: no first target to leap from.
  walled(t, scene, (a, b) => Math.min(a.x, b.x) < 50);
  assert.equal((await resolve()).ok, false, "refused: Total Cover from its user for each");
});

test("a giver-paid zero-HP rule (Gift of the Protectors) registers its giver to commit on, and an outright kill passes it over", async t => {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-gift"});
  const sourceActor = fakeActor("gift-foe", {system: actorSystem()});
  const ally = fakeActor("gift-ally", {system: targetActorSystem(5, 20)});
  // documentName "Actor", as a real Actor has, so the effect's sourceRef reads as its giver.
  const warlock = Object.assign(fakeActor("gift-warlock", {system: {...actorSystem(), pools: [{id: "protect", value: 1, max: 1}]}}),
    {documentName: "Actor"});
  ally.effects = [{uuid: `${ally.uuid}.ActiveEffect.name`, name: "Name", flags: {wildpath: {conditionEffect: {sourceRef: warlock.uuid}}},
    system: {ruleElements: [{type: "Trigger", data: {event: "health.zero",
      zeroHp: {mode: "set", hitPoints: 1, pool: "protect", poolOf: "source", endsEffect: false, notOn: ["killed"]}}}]}}];
  const sourceToken = fakeTokenDocument({id: "gift-foe", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const allyToken = fakeTokenDocument({id: "gift-ally", actor: ally, scene, offset: {i: 1, j: 0}});
  sourceActor.tokens = [sourceToken];
  ally.tokens = [allyToken];
  scene.tokens = [sourceToken, allyToken];
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = ref => [sourceActor, ally, warlock].find(actor => actor.uuid === ref) ?? null;
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
  const resolve = extra => {
    const action = actionItem({...meleeStrikeDefinition(), id: `action:gift-${Object.keys(extra).length}`, ...extra}, sourceActor);
    return foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: {actorRef: sourceActor.uuid, actionRef: action.uuid,
      targetRefs: [{actorRef: ally.uuid, tokenId: allyToken.id, sceneId: scene.id}]},
      game: fakeGame({actors: [sourceActor, ally, warlock], scenes: [scene]}), persistencePort: createTestDocumentPersistenceAdapter()});
  };
  const resolved = await resolve({});
  assert.equal(resolved.ok, true, resolved.reason);
  assert.equal(resolved.options.durability.zeroHpByTarget?.[allyToken.id]?.payment?.payerRef, warlock.uuid);
  assert.equal(resolved.options.targetActors[warlock.uuid], warlock, "its giver is a payer the commit can pay on");
  const killing = await resolve({killsAtZero: true});
  assert.equal(killing.ok, true, killing.reason);
  assert.equal(killing.options.durability.zeroHpByTarget, undefined, "killed outright: not kept up");
  assert.equal(killing.options.targetActors[warlock.uuid], undefined);
  assert.equal(killing.options.durability.deathWardsByTarget, undefined);
  // Death Ward answers an effect that kills with no damage too.
  ally.effects.push({uuid: `${ally.uuid}.ActiveEffect.ward`, name: "Death Ward", system: {ruleElements: [{type: "Trigger",
    data: {event: "health.zero", zeroHp: {mode: "set", hitPoints: 1, instantDeath: true}}}]}});
  const dying = await resolve({effects: [{id: "effect-1", type: "condition", conditionId: "dead"}], label: "Kill", tags: ["spell"]});
  assert.equal(dying.options.durability.deathWardsByTarget?.[allyToken.id]?.effectUuid, `${ally.uuid}.ActiveEffect.ward`);
});

test("a saver's d20 floor (Trance of Order: minimum-natural on save) rides its save input by Token, beside its bonus", () => {
  const floor = domains => ({schemaVersion: 1, id: "d20-floor", type: "RollOutcome", data: {domains, outcome: "minimum-natural", threshold: 10}});
  const prepared = rules => {
    const targetActor = {system: {abilities: {agility: {value: 14}}}, getStatistic: () => ({totalModifier: 0}), getRollModes: () => [],
      getRollOutcomes: (domains, options) => rollOutcomesFromRuleElements([{ruleElements: rules}], {domains, ...options})};
    const save = {};
    prepareTargetSave(save, "token-sorcerer", {definition: {save: {ability: "agility"}}, targetActor, targetSystem: targetActor.system, game: {}});
    return save;
  };
  const floored = prepared([floor(["save"])]);
  assert.deepEqual([floored.naturalMinimumByTarget, floored.modifiersByTarget], [{"token-sorcerer": 10}, {"token-sorcerer": 2}]);
  assert.equal(prepared([floor(["save.might"])]).naturalMinimumByTarget, undefined, "another ability's save");
});

test("a TestOffer rule with a range or a side: an ally's failure raised, set or hit instead, a foe's success lowered, by an amount chosen", async t => {
  const {withAllyTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {testOffersFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const {scene, targetToken} = syntheticRuntimeFixture(t);
  const game = {i18n: {format: key => key.split(".").at(-1)}};
  const offered = (data, disposition, kind="attack") => {
    const actor = withFoundryActorSystem(fakeActor("warden", {system: {...targetActorSystem(), pools: [{id: "embers", value: 2, max: 5}]}}));
    actor.getTestOffers = context => testOffersFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "nudge", type: "TestOffer",
      data: {tests: ["attack", "save"], pool: "embers", ...data}}], source: {id: "charm", name: "Charm"}}], context);
    const token = fakeTokenDocument({id: "warden-token", actor, scene, offset: {i: 1, j: 2}, disposition});
    scene.tokens.push(token);
    const options = withAllyTestOffers(null, targetToken, {}, game, kind, {chooser: "target-controller"})?.options ?? [];
    scene.tokens.splice(scene.tokens.indexOf(token), 1);
    return options;
  };
  const ally = targetToken.disposition;
  const spend = {add: 2, range: 30, side: "both", spend: {max: 3}};
  assert.deepEqual(offered(spend, ally).map(option => [option.value, option.addFlat, option.plan.updates["system.pools.0.value"]]),
    [["ally-offer:Actor.warden:charm.nudge:1", 2, 1], ["ally-offer:Actor.warden:charm.nudge:2", 4, 0]]);
  assert.deepEqual(offered(spend, -ally).map(option => [option.value, option.addFlat, option.succeededOnly]),
    [["foe-offer:Actor.warden:charm.nudge:1", -2, true], ["foe-offer:Actor.warden:charm.nudge:2", -4, true]]);
  assert.deepEqual(offered({setNatural: 20, range: 30}, ally).map(option => option.setNatural), [20]);
  assert.deepEqual(offered({reroll: true, range: 30}, ally).map(option => [option.rollMode, option.label]), [[undefined, "AllyRerollPlain"]]);
  assert.deepEqual(offered({forceHit: true, tests: ["attack"], range: 30}, ally).map(option => option.forceHit), [true]);
  assert.deepEqual(offered({add: 2, range: 5}, ally), [], "out of its range");
});

/** A charm its bearer's own hit (or the damage it rolled) is answered with, spending charges to roll damage dice again. */
function rerollCharm(rerollDamage, {event="attack.hit", phase=(event === "attack.hit") ? "interrupt" : "before"}={}) {
  const charges = {id: "charges", type: "option", label: "Charges", required: true, effects: [{type: "bindChoice"}],
    options: [1, 2, 3].map(amount => ({id: `charges-${amount}`, label: String(amount), value: amount,
      effects: [{type: "add-cost", cost: {allOf: [{capability: "embers", amount}]}}]}))};
  return {id: "charm", type: "action", name: "Charm", system: {active: true,
    definition: {schemaVersion: 1, id: "action:charm", label: "Charm", costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"},
      configuration: [charges], rider: {rerollDamage}},
    ruleElements: [{schemaVersion: 1, id: "charm", type: "Trigger", data: {kind: "reaction", event,
      // Damage rolled and not yet dealt is its `before` phase.
      match: {phase, sourceTokenId: "{self}"}}}]}};
}

/** Answers a typed total's "what does each die show?" with `faces`, in turn for each time it is asked; a choice of charges with `charges`. */
const diceShown = (charges, ...faces) => request => (request.type === "action-configuration") ? charges
  : Object.fromEntries((faces.length > 1 ? faces.shift() : faces[0]).map((face, index) => [`die-${index}`, face]));

for ( const [event, phase] of [["attack.hit", "interrupt"], ["damage.applied", "before"], ["damage.applied", "interrupt"]] ) for ( const physical of [false, true] ) {
  test(`charges spent on ${event} (${phase}) roll that many of its lowest damage dice again, with ${physical ? "typed totals" : "digital dice"}`, async t => {
    const dice = (...results) => ({total: results.reduce((sum, value) => sum + value, 0),
      ...(physical ? {} : {dice: [{number: results.length, faces: 6, results: results.map(result => ({result, active: true}))}]})});
    const {sourceActor, targetActor, gm, player, intent, action, playerRollRequests} = counterattackFixture(t, {reactor: "source",
      // Faces that don't add up to the typed total are asked for again.
      choose: diceShown(2, [1, 1, 1, 1], [6, 1, 6, 3]), items: [rerollCharm({count: "{{charges}}"}, {event, phase})],
      queue: [{natural: 18, total: 22}, dice(6, 1, 6, 3), dice(5, 6)]});
    action.system.definition.damage[0].expression = {type: "dice", number: 4, faces: 6};
    sourceActor.system.pools = [{id: "embers", value: 3, max: 3}];
    const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    const rolled = playerRollRequests.filter(request => request.type !== "attack").map(request => request.definition.dice.map(die => `${die.number}d${die.faces}`).join());
    assert.deepEqual(rolled.slice(-2), ["4d6", "2d6"], "two charges, two dice");
    assert.equal(targetActor.system.resources.health.value, 30 - 23, "the 1 and the 3 become 5 and 6");
    assert.equal(sourceActor.system.pools[0].value, 1);
  });
}

test("a reroll for some damage types leaves the others' dice", async t => {
  const {targetActor, gm, player, intent, action, playerRollRequests, sourceActor} = counterattackFixture(t, {reactor: "source",
    // A 2 on 2d6 can only be two 1s, so nothing is asked.
    choose: diceShown(3), items: [rerollCharm({count: "{{charges}}", damageTypes: ["fire"]})],
    queue: [{natural: 18, total: 22}, {total: 3}, {total: 2}, {total: 10}]});
  action.system.definition.damage = [{id: "weapon", expression: {type: "dice", number: 3, faces: 6}, damageType: "slashing", provenance: "weapon-base"},
    {id: "flame", expression: {type: "dice", number: 2, faces: 6}, damageType: "fire", provenance: "additional"}];
  sourceActor.system.pools = [{id: "embers", value: 3, max: 3}];
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual(playerRollRequests.at(-1).definition.dice.map(die => [die.number, die.faces]), [[2, 6]], "the two fire dice only");
  assert.equal(targetActor.system.resources.health.value, 30 - 13);
});

test("damage doubled and a hit made critical against one creature type: its attacker's own rules, judged on the creature hit", async t => {
  const rule = (id, data) => ({schemaVersion: 1, id, type: "RollOutcome", data, predicate: {equals: {path: "attack.targetType", value: "construct"}}});
  const bane = {id: "bane", type: "feature", name: "Bane", system: {active: true, ruleElements: [
    rule("twice", {domains: ["damage.weapon"], outcome: "double"}), rule("sure", {domains: ["attack.weapon"], outcome: "critical-on-hit"})]}};
  for ( const [type, expected] of [["construct", true], ["beast", false]] ) {
    const {sourceActor, targetActor, gm, player, intent} = counterattackFixture(t, {reactor: "source", items: [bane]});
    sourceActor.getRollOutcomes = (domains, options) => rollOutcomesFromRuleElements([{ruleElements: bane.system.ruleElements}], {domains, ...options});
    targetActor.system.details = {...targetActor.system.details, type};
    const {state} = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
    assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors).slice(0, 1500));
    assert.equal(state.results.attackResolution.hits[0].critical, expected, `critical against a ${type}`);
    const rolled = state.results.damageResolution.results[0].total;
    assert.equal(30 - targetActor.system.resources.health.value, rolled * (expected ? 2 : 1), `damage to a ${type}`);
  }
});

test("\"when you deal damage, 1 Fire damage\" answers its creature's hit once, never its own damage or what that brings back", async t => {
  const burn = {id: "burn", type: "feature", name: "Burn", system: {active: true, ruleElements: [{schemaVersion: 1, id: "burn", type: "Trigger",
    data: {kind: "reaction", event: "damage.applied", policy: "always", match: {phase: "interrupt", sourceTokenId: "{self}"},
      action: {schemaVersion: 1, id: "action:burn", label: "Burn", costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
        damage: [{id: "burn", expression: {type: "constant", value: 1}, damageType: "fire"}]}}}]}};
  const {targetActor, gm, player, intent} = counterattackFixture(t, {reactor: "source", items: [burn]});
  const {state} = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors).slice(0, 1500));
  assert.equal(targetActor.system.resources.health.value, 30 - state.results.damageResolution.results[0].total - 1);
});

test("situational rules: a check's and each saver's are listed for its roller, and worked out again with those that hold", async t => {
  // What a WildPath Actor's rules give (`getSituations`, `getRollModes`, `getStatistic`), its situational part read from the context.
  const situational = (actor, situation, mode) => Object.assign(actor, {
    getSituations: domains => (domains.some(domain => ["check", "save"].includes(domain)) ? [situation] : []),
    getRollModes: (_domains, {context={}}={}) => (context.situations?.includes(situation) ? [{mode}] : []),
    getStatistic: (_domains, {context={}}={}) => ({totalModifier: context.situations?.includes(situation) ? 4 : 1, dice: []})});
  const save = {schemaVersion: 1, id: "action:runtime-frost", label: "Frost", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "wits", dc: {value: 13}}};
  const saving = syntheticRuntimeFixture(t, save);
  situational(saving.targetActor, "against cold", "advantage");
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: saving.game, intent: saving.intent});
  assert.equal(resolved.ok, true, resolved.reason);
  assert.deepEqual([resolved.options.save.situationsByTarget, resolved.options.save.modifiersByTarget, resolved.options.save.rollModesByTarget],
    [{"target-token": ["against cold"]}, {"target-token": 1}, {"target-token": "normal"}]);
  const change = resolved.services.situationChange("target-token", ["against cold"]);
  assert.deepEqual([change.modifier, change.rollModeSources, change.dice], [3, ["advantage"], []]);
  let state = planStagedActionResolution({...resolved.options, services: resolved.services}).state;
  state = resumeStagedActionResolution({state, services: resolved.services, response: {resolutionId: state.id, requestId: state.pendingRequests[0].id,
    type: "choice", value: {choices: {situations: ["against cold"]}}}}).state;
  const {rollMode, expected} = state.pendingRequests[0].payload.rollRequest;
  assert.deepEqual([rollMode, expected.modifierTotal], ["advantage", 4]);

  const check = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:runtime-pick", label: "Pick", costs: {allOf: []}, targeting: {type: "self"},
    check: {ability: "agility", dc: {value: 15}}});
  situational(check.sourceActor, "opening a lock", "disadvantage");
  const own = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: check.game, intent: {...check.intent, targetRefs: []}});
  assert.equal(own.ok, true, own.reason);
  assert.deepEqual(own.options.check.situations, ["opening a lock"]);
  const {modifier, rollModeSources} = own.services.situationChange("check", ["opening a lock"]);
  assert.deepEqual([modifier, rollModeSources.map(entry => entry.mode)], [3, ["disadvantage"]]);
});

test("Knock out reaches the attack an Action uses (True Strike's): a melee one knocks out, a ranged one is used as ever", async t => {
  const strike = JSON.parse(readFileSync(new URL("../packs/_source/srd-items/true-strike-phbsplTrueStrike.json", import.meta.url), "utf8"));
  const weapon = (name, type) => ({id: name, type: "action", name, system: {definition: {schemaVersion: 1, id: `action:${name}`, label: name,
    tags: ["weapon-attack"], costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}, range: {type: "ranged", normal: {value: 60, unit: "ft"}},
    targeting: {type: "single", required: true, count: 1}, attack: {type, statistic: "weapon", defenseKey: "ac"},
    damage: [{id: name, expression: {type: "constant", value: 4}, damageType: "piercing", provenance: "weapon-base"}]}}});
  const cast = async (type, knockOut=true, extra={}) => {
    const {completed, declared} = await afterCastFixture(t, {playerTotal: 18, trigger: {event: "turn.started"}, actions: [weapon("arm", type)],
      definition: {...strike.system.definition, configuration: [], uses: [{...strike.system.definition.uses[0], action: "action:arm"}], ...extra},
      configure: request => ({choices: Object.fromEntries(request.payload.requests.map(entry => [entry.id, entry.options[0].value]))}),
      choose: "target-token", prepare: ({intent, sourceActor, sourceToken, ally}) => {
        sourceToken.disposition = ally.token.disposition = 1;
        sourceActor.getStatistic = slug => ((slug === "attack.weapon") ? runtimeStatistic(slug, 0) : null);
        if ( knockOut ) intent.knockOut = true;
      }});
    assert.equal(declared.ok, true);
    return completed.map(event => [event.state.actionDefinition.id, event.state.input.context.knockOut ?? false]);
  };
  assert.deepEqual(await cast("melee"), [["action:srd-true-strike-enchant-weapon", false], ["action:arm", true]]);
  assert.deepEqual(await cast("ranged"), [["action:srd-true-strike-enchant-weapon", false], ["action:arm", false]], "ignored, not refused");
  assert.deepEqual(await cast("melee", false), [["action:srd-true-strike-enchant-weapon", false], ["action:arm", false]]);
});

test("Knock out: the authority takes it for a melee attack alone; the 2024 creature keeps 1 Hit Point and is Unconscious until healed or an hour is over", async t => {
  const strike = type => ({schemaVersion: 1, id: "action:strike", label: "Strike", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    attack: {type, statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "strike", expression: {type: "constant", value: 35}, damageType: "slashing", provenance: "weapon-base"}]});
  const run = (type, knockOut) => afterCastFixture(t, {definition: strike(type), slot: false, trigger: {event: "turn.started"}, playerTotal: 18,
    prepare: ({intent, sourceActor}) => {
      sourceActor.getStatistic = slug => ((slug === "attack.weapon") ? runtimeStatistic(slug, 0) : null);
      if ( knockOut ) intent.knockOut = true;
    }});
  assert.deepEqual([sanitizeActionIntentPayload({knockOut: true}).knockOut, sanitizeActionIntentPayload({knockOut: "yes"}).knockOut], [true, undefined]);
  const refusedShot = await run("ranged", true);
  assert.ok(!refusedShot.record, "refused before it starts");
  assert.equal(refusedShot.targetActor.system.resources.health.value, 30);
  const plain = await run("melee", false);
  assert.equal(plain.record.state.input.context.knockOut, undefined);
  const {record, targetActor, completed, gm, game, persistencePort} = await run("melee", true);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(record.state.input.context.knockOut, true);
  assert.equal(targetActor.system.resources.health.value, 0);
  const resolutions = [];
  targetActor.update = async data => { targetActor.system.resources.health.value = data["system.resources.health.value"]; };
  const dying = createFoundryDying({game, coordinator: {resolveAuthorityAction: async options => {
    const result = await gm.resolveAuthorityAction(options);
    resolutions.push(result);
    return result;
  }}, resolveAction: options => foundryActionIntentToStagedOptions({...options, game, persistencePort})});
  assert.deepEqual(await dying.afterResolution(completed[0]), []);
  assert.equal(targetActor.system.resources.health.value, 1);
  assert.equal(resolutions[0].state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(resolutions[0].state?.errors ?? resolutions[0]).slice(0, 1500));
  const row = resolutions[0].state.mutationPlans.find(entry => entry.type === "conditionEffect");
  assert.deepEqual([row.conditionId, row.duration, row.metadata.endsWhen, row.metadata.escapeDC, row.metadata.escapeSkills, row.metadata.escapeByOthers],
    ["unconscious", {value: 1, units: "hours"}, "healed", 10, ["medicine"], "only"]);
});

test("each target's bonuses see the attack's facts about it alone, and none of what only the roll modes read", async t => {
  const scene = fakeScene(new FakeSquareGrid());
  const hero = fakeActor("hero", {system: actorSystem(), statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}});
  const sourceToken = fakeTokenDocument({id: "hero", actor: hero, scene, offset: {i: 0, j: 0}, disposition: 1});
  const seen = {};
  const foes = [1, 4].map(j => {
    const actor = fakeActor(`foe-${j}`, {system: targetActorSystem()});
    actor.getStatistic = (domain, {context}={}) => {
      if ( domain === "attacked" ) (seen[actor.id] ??= []).push(context.attack);
      return null;
    };
    return fakeTokenDocument({id: `foe-${j}`, actor, scene, offset: {i: 0, j}});
  });
  scene.tokens = [sourceToken, ...foes];
  const action = actionItem({...meleeStrikeDefinition(), range: {type: "ranged", normal: {value: 60, unit: "ft"}},
    targeting: {type: "multiple", required: true, count: 2}, attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"}}, hero);
  const documents = new Map([hero, action, ...foes.map(foe => foe.actor)].map(document => [document.uuid, document]));
  const previous = globalThis.fromUuid;
  t.after(() => { globalThis.fromUuid = previous; });
  globalThis.fromUuid = async uuid => documents.get(uuid) ?? null;
  const staged = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fakeGame({actors: [hero, ...foes.map(foe => foe.actor)], scenes: [scene]}),
    intent: {actorRef: hero.uuid, actionRef: action.uuid, source: {tokenId: "hero", sceneId: scene.id},
      targetRefs: foes.map(foe => ({actorRef: foe.actor.uuid, tokenId: foe.id, sceneId: scene.id}))}});
  assert.equal(staged.ok, true, staged.reason);
  assert.deepEqual(["foe-1", "foe-4"].map(id => seen[id].map(attack => [attack.distance, "enemyNear" in attack])), [[[5, false]], [[20, false]]]);
});
