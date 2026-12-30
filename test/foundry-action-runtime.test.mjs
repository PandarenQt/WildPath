import {test} from "node:test";
import assert from "node:assert/strict";
import {refusalMessage} from "../module/helpers/refusal-messages.mjs";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {CREATURE_SIZES} from "../module/helpers/grid-footprints.mjs";
import {RESOLUTION_REQUEST_TYPES, RESOLUTION_STATE_STATUS, validateResolutionStateSerializable} from "../module/helpers/resolution-state.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {
  MULTIPLAYER_AUTHORITY_CODES, MULTIPLAYER_MESSAGE_TYPES, createResolutionSocketEnvelope, isPlainSerializableData,
  projectPendingRequestPayloadForChooser, projectResolutionResultForCard, sanitizeActionIntentPayload, sanitizeResolutionResultForTransport
} from "../module/helpers/multiplayer-authority.mjs";
import {createTestResolutionTransportHub} from "./fixtures/test-resolution-transport.mjs";
import {DISCLOSURE_CLASSIFICATIONS} from "../module/helpers/multiplayer-disclosure.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {REACTION_NOTICE_MS, WAITING_NOTICE_MS, createMultiplayerActionCoordinator} from "../module/resolvers/multiplayer-action-coordinator.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {createFoundryV14DocumentPersistenceAdapter} from "../module/adapters/foundry-v14-persistence-adapter.mjs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {createFoundryWeaponMastery} from "../module/adapters/foundry-v14-weapon-mastery.mjs";
import {inspectResolution} from "../module/helpers/resolution-inspection.mjs";
import {discoverActionConfigurationChoices} from "../module/helpers/action-configuration.mjs";
import {actionDefinitionFromAction, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {damageProfileFromRuleElements, rollModesFromRuleElements, rollOutcomesFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {WILDPATH} from "../module/config.mjs";
import {rollFormulaForRequest} from "../module/helpers/rolls.mjs";
import {createResolutionCardViewModel} from "../module/helpers/chat-card-view-model.mjs";
import {
  actionCover, buildFoundryActionUseIntent, conditionsFrom, foundryActionIntentToStagedOptions, foundryCanCommitLocallyForIntent,
  endEffectsAfterAction, foundryActionOdds, monsterRerollPayers, prepareTargetSave, recordAttackTurn
} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {FOUNDRY_GRID_TYPES, createFoundryV14TacticalGridAdapter} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {
  WildPathActor, invalidateRules, CLOSE_COMBAT, LONG_RANGE, UNDERWATER, fakeScene, fakeTokenDocument, runtimeStatistic, fakeActor, fakeGame,
  actorSystem, targetActorSystem, setGlobal, runtimeHub, runtimeClients, completed, actionItem, meleeStrikeDefinition, syntheticRuntimeFixture,
  withConditions, plannedWithConditions, fortitudeBlast, settled, counterattackFixture, packCreatureItem, areaFixture, declaredRecord, BURNING,
  lastingAreaFixture, walled, triggerFeature, afterCastFixture
} from "./fixtures/action-runtime.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";
import {answer as answerRequest, pendingIds} from "./fixtures/pending-answers.mjs";

/** Two world Actors on neighbouring fields, each with its one Token; `source` and `target` are their fakeActor options. */
function linkedPair({source={}, target={}}={}) {
  const scene = fakeScene(new FakeSquareGrid());
  const sourceActor = fakeActor("actor-source", {system: actorSystem(), ...source});
  const targetActor = fakeActor("actor-enemy", {system: targetActorSystem(), ...target});
  const sourceToken = fakeTokenDocument({id: "source", actor: sourceActor, scene, offset: {i: 0, j: 0}});
  const targetToken = fakeTokenDocument({id: "enemy", actor: targetActor, scene, offset: {i: 1, j: 0}});
  sourceActor.tokens = [sourceToken];
  targetActor.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];
  return {scene, sourceActor, targetActor, sourceToken, targetToken, game: fakeGame({actors: [sourceActor, targetActor], scenes: [scene]})};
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

test("on a gridless Scene an Action reaches from edge to edge: 4.9 feet is within a 5-foot reach, 5.1 is not", async t => {
  const {scene, game, intent, targetToken} = syntheticRuntimeFixture(t);
  Object.assign(scene.grid, {type: FOUNDRY_GRID_TYPES.GRIDLESS, isSquare: false, isGridless: true});
  const strikeFrom = async x => {
    targetToken.x = x;
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent, game,
      persistencePort: createTestDocumentPersistenceAdapter()});
    assert.equal(resolved.ok, true, resolved.reason);
    return planStagedActionResolution({id: `resolution:gridless-${x}`, ...resolved.options}).state;
  };
  // A 50-pixel Token of 5 feet at 0: its right edge is at 50.
  const near = await strikeFrom(99);
  assert.deepEqual(near.errors ?? [], []);
  assert.equal(near.results.rangeResolution.checks[0].distance, 4.9);
  assert.match((await strikeFrom(101)).errors.at(-1).reason, /out of range \(5\.1 ft away\)/);
});

/* -------------------------------------------- */
/*  TacticalGrid production wiring                */
/* -------------------------------------------- */

test("production Action intent conversion builds TacticalGrid spatial context from real Scene/Token data via the Foundry adapter", async () => {
  const {scene, sourceActor, targetActor, targetToken, game} = linkedPair({target: {system: targetActorSystem(30, 30), size: CREATURE_SIZES.LARGE}});
  const action = actionItem(meleeStrikeDefinition(), sourceActor);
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

test("an Action's source carries its Token's name for the events it makes (a reaction prompt), never a hidden Token's", async () => {
  for ( const hidden of [false, true] ) {
    const {scene, sourceActor, targetActor, sourceToken, targetToken, game} = linkedPair({
      source: {statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}, target: {system: targetActorSystem(20, 20, {ac: 14})}});
    Object.assign(sourceToken, {name: "QA8 Archer", hidden});
    targetToken.name = "QA8 Ward";
    const action = actionItem(meleeStrikeDefinition(), sourceActor);
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: {actorRef: sourceActor.uuid, actionRef: action.uuid,
      targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]}});
    assert.equal(resolved.ok, true, resolved.reason);
    assert.equal(resolved.options.source.name, hidden ? undefined : "QA8 Archer");
  }
});

test("2024 advantage: an attack on a Prone creature within 5 ft has advantage, cancelled by a Poisoned attacker", async () => {
  assert.equal((await firstRollRequest(meleeStrikeDefinition())).rollMode, "normal");
  const prone = await firstRollRequest(meleeStrikeDefinition(), {target: ["prone"]});
  assert.equal(prone.rollMode, "advantage");
  assert.deepEqual(prone.metadata.breakdown.reasons.map(({mode}) => mode), ["advantage"], "its request says why, for its card");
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
  const why = async enemy => (await firstRollRequest(shot, {attacker: [[CLOSE_COMBAT]], offset: {i: 3, j: 0}, enemies: [enemy]})).metadata.breakdown.reasons.map(({name}) => name);
  assert.deepEqual(await why({offset: {i: 0, j: 1}}), ["WILDPATH.REASONS.CloseCombat"]);
  assert.deepEqual(await why({offset: {i: 0, j: 1}, hidden: true}), ["WILDPATH.REASONS.Unseen"], "whose card doesn't say an enemy is near");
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

test("rays: a target's own mark (Hex) adds its die to the hits on it alone, whichever creature is picked first", async t => {
  const beams = {...meleeStrikeDefinition(), id: "action:runtime-beams", range: {type: "ranged", normal: {value: 120, unit: "ft"}},
    targeting: {type: "multiple", required: true, count: 2, repeatable: true, refinementPolicy: {minSelections: 1}},
    attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "beam", expression: {type: "dice", number: 1, faces: 10}, damageType: "force"}]};
  const {ruleElements} = srdItem("hex-curse-new-creature-sv2c511z0x3eb000").system.definition.effects.find(effect => effect.slug === "hex");
  for ( const marked of ["ogre", "goblin"] ) {
    const {scene, game, intent, sourceActor, targetActor: goblin} = syntheticRuntimeFixture(t, beams);
    const ogre = withFoundryActorSystem(fakeActor("ogre-model", {system: targetActorSystem(30, 30, {ac: 14})}));
    const ogreToken = fakeTokenDocument({id: "ogre-token", actor: ogre, scene, offset: {i: 2, j: 0}});
    Object.assign(ogre, {uuid: `${ogreToken.uuid}.Actor.ogre-model`, isToken: true, token: ogreToken, tokens: [ogreToken]});
    scene.tokens.push(ogreToken);
    const find = globalThis.fromUuid;
    globalThis.fromUuid = async ref => ((ref === ogre.uuid) ? ogre : find(ref));
    const bearer = (marked === "ogre") ? ogre : goblin;
    bearer.effects = [{id: "hexed", type: "effect", statuses: new Set(["hex"]), system: {ruleElements},
      flags: {wildpath: {conditionEffect: {sourceRef: sourceActor.uuid}}}}];
    for ( const actor of [goblin, ogre] ) {
      Object.assign(actor, {flags: {}, items: [], statuses: new Set(), auraOwners: () => [], effects: actor.effects ?? []});
      actor.getExtraDamage = WildPathActor.prototype.getExtraDamage;
    }
    const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game,
      intent: {...intent, targetRefs: [...intent.targetRefs, {actorRef: ogre.uuid, tokenId: ogreToken.id, sceneId: scene.id}]}});
    assert.equal(resolved.ok, true, resolved.reason);
    let {state} = planStagedActionResolution(resolved.options);
    state = answerRequest(state, "attack-roll", {natural: 15, total: 19});
    state = answerRequest(state, "attack-roll:2", {natural: 15, total: 19});
    const rolled = [];
    while ( state.pendingRequests.length ) {
      const [id] = pendingIds(state);
      rolled.push(id);
      state = answerRequest(state, id, {total: id.endsWith(":1") ? 4 : 5});
    }
    assert.deepEqual(rolled, (marked === "ogre") ? ["damage-roll", "damage-roll:hit-2", "damage-roll:hit-2:1"]
      : ["damage-roll", "damage-roll:1", "damage-roll:hit-2"], `${marked}: no die for a hit on the other`);
    assert.deepEqual(state.mutationPlans.filter(entry => entry.type === "durabilityDamage").map(entry => entry.plan.from - entry.plan.to),
      (marked === "ogre") ? [5, 9] : [9, 5]);
  }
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
  setGlobal(t, "fromUuidSync", uuid => ((uuid === ranger.uuid) ? ranger : (previous?.(uuid) ?? null)));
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
  const fight = ({round=1, turn=0, started=true, targetFirst=false, targetIn=true, targetStarted=0}={}) => ({sourceToken, targetToken, scene}) => {
    const placed = [{id: "c-source", tokenId: sourceToken.id, sceneId: scene.id},
      ...(targetIn ? [{id: "c-target", tokenId: targetToken.id, sceneId: scene.id, flags: {wildpath: {turnStarted: targetStarted}}}] : [])];
    const turns = targetFirst ? [...placed].reverse() : placed;
    return {id: "fight", started, round, turn, combatants: placed, turns};
  };
  const mode = async combat => (await firstRollRequest(strike, {attacker: [ambush], combat})).rollMode;
  assert.equal(await mode(fight()), "advantage", "round 1, its target still to act");
  assert.equal(await mode(fight({targetFirst: true, turn: 1, targetStarted: 1})), "normal", "its target acted earlier this round");
  assert.equal(await mode(fight({targetFirst: true, turn: 1})), "advantage", "its target joined ahead of the current turn, so it never had one");
  assert.equal(await mode(fight({targetFirst: true, turn: 0})), "normal", "its target's turn is now");
  assert.equal(await mode(fight({round: 2})), "normal", "round 2");
  assert.equal(await mode(fight({targetIn: false})), "advantage", "a target outside the combat has not acted");
  assert.equal(await mode(fight({started: false})), "normal", "a combat not begun");
  assert.equal(await mode(null), "normal", "outside combat");
});

test("a hit dealing no damage of its own (a Rug of Smothering's Grapple instead) still lands: its bonus to damage is none, what rides on the hit stays", async () => {
  const strike = meleeStrikeDefinition();
  const smother = {...strike, effects: [{id: "hold", type: "condition", conditionId: "grappled"}],
    configuration: [{id: "effect-choice", type: "option", label: "On a hit", required: true, options: ["weapon", "hold"].map(id => ({id, label: id, value: id})),
      effects: [{type: "keepEffect", effectIds: ["weapon", "hold"]}]}]};
  const hit = async (choice, extraDamage=[]) => {
    const {state} = await plannedWithConditions(smother, {attackRoll: {total: 25, natural: 15, die: 15}, configuration: {choices: {"effect-choice": choice}},
      prepareSource: actor => {
        const {getStatistic} = actor;
        actor.getStatistic = (domain, ...rest) => ([domain].flat().includes("damage.weapon") ? runtimeStatistic("damage.weapon", 3)
          : getStatistic.call(actor, domain, ...rest));
        actor.getExtraDamage = () => extraDamage;
      }});
    return [state.status, state.results.damageResolution?.results?.[0]?.total ?? null, state.results.effectResolution?.ok ?? null];
  };
  assert.deepEqual(await hit("weapon"), ["ready-to-commit", 9, null]);
  assert.deepEqual(await hit("hold"), ["ready-to-commit", null, true]);
  assert.deepEqual(await hit("hold", [{id: "hex", expression: {type: "constant", value: 2}, damageType: "necrotic"}]), ["ready-to-commit", 2, true]);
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
  const asked = await plannedWithConditions(fortitudeBlast("agility"), {saveRoll: {total: 10, natural: 10, die: 10}, prepareTarget: wearing,
    extraActors: [warlock]});
  const [request] = asked.state.pendingRequests;
  assert.deepEqual([request.authority.kind, request.payload.options.map(option => option.value)],
    ["target-controller", [`given-offer:${warlock.uuid}:protection`, "keep"]], "its wearer decides");
  const taken = resumeStagedActionResolution({state: asked.state, response: {resolutionId: asked.state.id, requestId: request.id,
    type: request.type, value: {choices: {[request.payload.id]: `given-offer:${warlock.uuid}:protection`}}}}).state;
  assert.equal(taken.pendingRequests[0]?.payload?.rollRequest?.formula, "1d4");
  assert.equal(asked.targetActors?.[warlock.uuid], warlock, "its warlock is committed on");
  assert.equal((await plannedWithConditions(fortitudeBlast("agility"), {saveRoll: {total: 10, natural: 10, die: 10}, extraActors: [warlock]}))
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
      natural: 2, total: 12}}}).state;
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
    return answerRoll(state, request.type === "roll" ? {natural: value, total: value + (request.payload.rollRequest.expected?.modifierTotal ?? 0)} : {choices: {"heroic-inspiration": value}});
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
  const {scene, sourceActor, targetActor, targetToken, game} = linkedPair({
    source: {statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}},
    target: {system: targetActorSystem(20, 20, {ac: 14}), statistics: {"defense.ac": runtimeStatistic("defense.ac", 2)}}});
  const action = actionItem(meleeStrikeDefinition(), sourceActor);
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

  const {gm, player} = runtimeClients({game, persistencePort,
    // Every real Foundry client (GM or player) registers the same digital roll provider; the
    // attacking player answers their own attack-roll pending request.
    player: {rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]}});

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
  const published = [];
  const {gm, player} = runtimeClients({game, persistencePort,
    gm: {publishResult: entry => {
      published.push(entry);
      throw new Error("chat is unavailable");
    }, logger: {warn: () => {}}},
    player: {rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]}});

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
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, routedSave(), {targetHealth: 30});
  const {gm, player} = runtimeClients({game, player: {rollProviders: [createTestRollProvider({result: {natural: 3, total: 3}})]}});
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
  // The Player's client receives the request but never answers it.
  let silent = null;
  const {hub, gm, targetActor, declare} = strandedSaveFixture(t, {player(ends) {
    silent = ends.createEndpoint({userId: "player-a"});
    silent.register(() => ({ok: true}));
  }});
  const declared = await declare();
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
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, routedSave(), {targetHealth: 30});
  const hub = runtimeHub();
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
  const {sourceActor, targetActor, targetToken, action, game} = syntheticRuntimeFixture(t, routedSave(), {targetHealth: 30});
  const hub = runtimeHub();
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
  // The Player stays connected but never answers.
  let away = null;
  const {gm, targetActor, received, declare} = strandedSaveFixture(t, {player(hub, got) {
    away = hub.createEndpoint({userId: "player-a"});
    away.register(envelope => { got.push(envelope); return {ok: true}; });
  }});
  const declared = await declare();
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

/** A fortitude save against DC 100 for 4 poison, half on a success; `targeting` replaces some of its own. */
const routedSave = (targeting={}) => ({schemaVersion: 1, id: "action:routed-save", label: "Routed save",
  costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1, ...targeting},
  range: {type: "reach", distance: {value: 5, unit: "ft"}}, save: {ability: "fortitude", dc: {value: 100}},
  damage: [{id: "venom", expression: {type: "constant", value: 4}, damageType: "poison", saveOutcomePolicy: {success: "half", failure: "full"}}]});

/** A GM and a Player, the Player's client wired by `player`; the save of `routedSave` waits on the Player. */
function strandedSaveFixture(t, {player=null, planResolution=undefined, afterCompleted=undefined, onWaiting=null, targeting={},
  transport=endpoint => endpoint, activeGMUserId="gm-a"}={}) {
  const fixture = syntheticRuntimeFixture(t, routedSave(targeting), {targetHealth: 30});
  const hub = runtimeHub();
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

test("a player is told once that their Action waits for someone else, never for whom, and not once it is over", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  let told = 0;
  const player = createMultiplayerActionCoordinator({userId: "player-a", activeGMUserId: () => "gm-a", canCommitLocally: () => false,
    users: () => [{id: "player-a", active: true}, {id: "gm-a", active: true, isGM: true}],
    transport: {userId: "player-a", send: async () => ({ok: true}), register() {}}, onOwnWaiting: (...given) => { told += 1; assert.deepEqual(given, []); }});
  const declared = await player.declareActionIntent({actionId: "strike", source: {actorId: "hero"}});
  assert.equal(declared.ok, true, declared.reason);
  t.mock.timers.tick(REACTION_NOTICE_MS / 2);
  assert.equal(told, 0);
  t.mock.timers.tick(REACTION_NOTICE_MS / 2);
  t.mock.timers.tick(60_000);
  assert.equal(told, 1);
  const over = await player.declareActionIntent({actionId: "strike", source: {actorId: "hero"}});
  await player.handleEnvelope(createResolutionSocketEnvelope({messageType: "RESOLUTION_ERROR", senderUserId: "gm-a", recipientUserId: "player-a",
    resolutionId: over.resolutionId, payload: {code: "X", reason: "refused"}}));
  t.mock.timers.tick(60_000);
  assert.equal(told, 1);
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
  const acting = record.options.actor;
  assert.equal(gm.isActing(acting), true);
  const request = received.find(envelope => envelope.messageType === "PENDING_REQUEST");

  const cancelled = await gm.cancelResolution(declared.resolutionId);
  assert.equal(cancelled.code, "RESOLUTION_CANCELLED_BY_GM");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.equal(gm.isActing(acting), false);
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

test("an Action run with runActionIntent is over only once its creature can act again; a refused one ends at once", async t => {
  let follow;
  const {gm, sourceActor, action, targetToken} = strandedSaveFixture(t, {afterCompleted: () => new Promise(resolve => { follow = resolve; })});
  let over = false;
  const {intent} = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  const running = gm.runActionIntent(intent).then(declared => { over = true; return declared; });
  await settled();
  assert.equal(over, false, "a save is awaited");
  assert.equal((await gm.runActionIntent(intent)).ok, true, "refused, as its creature is busy");
  assert.equal(gm.errors.at(-1)?.error?.reason, "This creature is still resolving another Action.");
  const [{resolutionId}] = gm.waitingRequests();
  void gm.answerForUsers(resolutionId);
  for ( let turn = 0; turn < 5; turn++ ) await settled();
  assert.deepEqual([gm.getRecord(resolutionId).state.status, over], [RESOLUTION_STATE_STATUS.COMPLETED, false], "its follow-ups still run");
  follow();
  assert.equal((await running).resolutionId, resolutionId);
  assert.equal(gm.isActing(sourceActor), false);
  // Its next Action, cancelled while it waits.
  sourceActor.system.resources.action.value = 1;
  const cancelled = gm.runActionIntent(intent);
  for ( let turn = 0; turn < 5; turn++ ) await settled();
  await gm.cancelResolution(gm.waitingRequests()[0].resolutionId);
  await cancelled;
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
  const {gm, player} = runtimeClients({game, player: {rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]}});
  const built = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  await completed({player, gm}, built.intent);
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
  const {gm, player} = runtimeClients({game, persistencePort,
    player: {rollProviders: [createTestRollProvider({result: {natural: 18, total: 22}})]}});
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
    return answerRoll(state, {natural, total: natural + (request.payload.rollRequest.expected?.modifierTotal ?? 0)});
  };
  const done = answer(answer(plan.state, 19).state, 2).state;
  const outcomes = done.results.saveResolution.results.map(entry => [entry.target.tokenId, entry.success]);
  assert.deepEqual(outcomes, [[targetToken.id, true], ["second-token", false]], "each goblin saves with its own roll");
  const taken = done.results.damageResolution.results.map(entry => [entry.target.tokenId, entry.total]);
  assert.deepEqual(taken, [[targetToken.id, 2], ["second-token", 4]], "the one that saved takes half, the other all of it");
  const prone = done.results.effectResolution.conditionPlans.map(entry => entry.target?.tokenId);
  assert.deepEqual(prone, ["second-token"], "only the one that failed falls Prone");
});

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

for ( const gone of [false, true] ) test(`a multi-target save Action ${gone ? "still lands on the others when one target's Token was deleted while it waited" : "lands on each target"}`, async t => {
  const fixture = syntheticRuntimeFixture(t, {...routedSave(), targeting: {type: "multiple", required: true, count: 2},
    effects: [{id: "prone", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]}, {targetHealth: 30});
  const {scene, sourceActor, targetActor, targetToken, action, game} = fixture;
  const goblin = withFoundryActorSystem(fakeActor("goblin", {system: targetActorSystem(20, 20), owners: []}));
  const token = fakeTokenDocument({id: "goblin-token", actor: goblin, scene, offset: {i: 0, j: 1}});
  Object.assign(goblin, {uuid: `${token.uuid}.Actor.goblin`, documentName: "Actor", isToken: true, token, tokens: [token]});
  scene.tokens.push(token);
  scene.tokens.has = id => scene.tokens.some(entry => entry.id === id);
  const found = globalThis.fromUuid;
  globalThis.fromUuid = async ref => (ref === goblin.uuid ? (scene.tokens.has(token.id) ? goblin : null) : found(ref));
  // As Foundry's strict lookup does, a write to the deleted Token's Actor throws.
  const base = createTestDocumentPersistenceAdapter();
  const strict = write => async operation => {
    if ( ((operation.actor ?? operation.parent) === goblin) && !scene.tokens.has(token.id) ) throw new Error("goblin does not exist");
    return write.call(base, operation);
  };
  const persistencePort = {...base, updateActor: strict(base.updateActor), createEmbeddedDocuments: strict(base.createEmbeddedDocuments),
    actorGone: createFoundryV14DocumentPersistenceAdapter().actorGone};
  const {hub, gm} = runtimeClients({game, persistencePort, gm: {rollProviders: [createTestRollProvider({result: {natural: 5, total: 5}})]}});
  hub.createEndpoint({userId: "player-a"}).register(() => ({ok: true}));
  const {intent} = buildFoundryActionUseIntent({actor: sourceActor, action,
    game: {user: {targets: new Set([targetToken, token].map(document => ({document})))}}});
  const {resolutionId} = await gm.declareActionIntent(intent);
  assert.deepEqual(gm.waitingRequests().map(entry => entry.userId), ["player-a"]);
  if ( gone ) scene.tokens.splice(scene.tokens.indexOf(token), 1);
  await gm.answerForUsers(resolutionId);
  const {state} = gm.getRecord(resolutionId);
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  assert.deepEqual([targetActor.system.resources.health.value, goblin.system.resources.health.value, sourceActor.system.resources.action.value],
    [26, gone ? 20 : 16, 0], "the others take theirs and the Action is spent");
  assert.deepEqual([targetActor.effects.length, goblin.effects.length], [1, gone ? 0 : 1]);
  assert.equal(state.mutationPlans.filter(plan => plan.type !== "resourcePayment").length, gone ? 2 : 4, "what the deleted one did not take is no part of the result");
});

test("a Player who leaves during their reaction prompt leaves it to the GM, and the attack goes on", async t => {
  const {targetActor, hub, gm, offers, intent} = counterattackFixture(t, {decision: "decline", gmQueue: [{natural: 15, total: 19}]});
  targetActor.testUserPermission = user => (user?.isGM === true) || (user?.id === "player-a");
  // The target's Player is asked and never answers: they reload.
  hub.createEndpoint({userId: "player-a"}).register(() => ({ok: true}));
  const record = gm.getRecord((await gm.declareActionIntent(intent)).resolutionId);
  assert.deepEqual([gm.waitingRequests().map(entry => entry.userId), offers.length], [["player-a"], 0]);
  hub.setActive("player-a", false);
  await gm.releaseRequestsOf("player-a");
  assert.equal(offers.length, 1, "the GM is asked instead");
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(targetActor.system.resources.health.value, 24, "the attack lands");
  // The prompt itself opens for the client a request was routed to, whoever it names; not for another one.
  const {createFoundryV14PromptAdapter} = await import("../module/adapters/foundry-v14-prompt-adapter.mjs");
  const dialog = createFoundryV14PromptAdapter({DialogV2: {}});
  const request = {authority: {kind: "specific", userId: "player-a"}};
  assert.equal(dialog.canHandle(request, {currentUserId: "gm-a", expectedChooserUserId: "gm-a"}), true);
  assert.equal(dialog.canHandle(request, {currentUserId: "gm-a"}), false);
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
    const spell = {id: "spell", type: "action", ...srdItem(`${file}.json`)};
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
  const record = await completed({player, gm}, intent);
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
  await completed({player, gm}, intent);
  assert.equal(offers.length, 1);
  const rolled = playerRollRequests.filter(request => request.type === "damage").map(request => request.definition.dice
    .map(die => `${die.number}d${die.faces}`).join("+"));
  assert.deepEqual(rolled, ["2d8", "2d6", "1d10"], "the smite; then 3d6 less one, and the rider's 1d10");
  assert.equal(targetActor.system.resources.health.value, 6, "the smite's 9, the weapon's 6, 5 and 4");
});

test("a reaction's rider giving up the damage (forgoDamage): the hit stands, its damage is not rolled or dealt, only the reaction's own", async t => {
  const {targetActor, player, gm, offers, intent, playerRollRequests} = counterattackFixture(t, {reactor: "source", rider: {forgoDamage: true},
    queue: [{natural: 18, total: 22}, {total: 9}]});
  await completed({player, gm}, intent);
  assert.equal(offers.length, 1);
  assert.deepEqual(playerRollRequests.filter(request => request.type === "damage").map(request => request.definition.dice.map(die => die.number)), [[2]],
    "the reaction's 2d8 alone");
  assert.equal(targetActor.system.resources.health.value, 21, "30 less those 9");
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
  await completed({player, gm}, intent);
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
  const brutal = ["brutal-strike-64ccyd1w6x7hf000", "brutal-strike-forceful-blow", "brutal-strike-hamstring-blow"].map(srdItem)
    .map(item => ({id: item._id, type: "action", name: item.name, system: item.system}));
  const {sourceActor, player, gm, offers, intent, playerRollRequests} = counterattackFixture(t, {reactor: "source", items: brutal,
    pick: "hamstring", queue: [{natural: 18, total: 22}, {total: 4}]});
  sourceActor.statuses = new Set(["reckless"]);
  sourceActor.getRollModes = domains => (domains.includes("attack") ? [{id: "reckless", mode: "advantage"}] : []);
  sourceActor.system.classes = [{id: "barbarian", level: 9}];
  await completed({player, gm}, intent);
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:srd-brutal-strike"], ["action:srd-brutal-strike-forceful-blow", "action:srd-brutal-strike-hamstring-blow"]]);
  assert.equal(playerRollRequests[0].rollMode, "normal", "its Advantage given up");
  assert.ok(playerRollRequests.some(request => (request.type === "damage") && request.definition.dice.some(die => die.faces === 10)), "1d10 more");
});

test("an injury poison's coat: its next weapon hit offers the poison's save to the creature hit", async t => {
  const venom = srdItem("serpent-venom");
  const coat = venom.system.definition.effects[0];
  const {sourceActor, player, gm, offers, intent} = counterattackFixture(t, {reactor: "source", items: [],
    queue: [{natural: 18, total: 22}, {total: 4}], gmQueue: [{natural: 2, total: 2}]});
  sourceActor.effects = [{id: "coat", name: coat.name, disabled: false, system: {ruleElements: coat.ruleElements}, flags: {}}];
  await completed({player, gm}, intent);
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:srd-serpent-venom-use-poison:coat"]], "offered on the weapon hit");
});

test("Cutting Words (Damage): a bard's die comes off another creature's damage roll", async t => {
  const words = srdItem("cutting-words-damage-1lx8h2edtoko0000.json");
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
  const words = srdItem("cutting-words-phbbrdCuttingWor.json");
  const {targetActor, holder, gm, player, offers, intent} = counterattackFixture(t, {reactor: "bystander",
    holderItems: [{id: words._id, type: "action", name: words.name, system: words.system}], gmQueue: [{total: 10}]});
  holder.system.classes = [{id: "bard", level: 10}];
  holder.system.pools = [{id: "bardic-inspiration", value: 2, max: 2}];
  const record = await completed({player, gm}, intent);
  assert.equal(offers.length, 1, "offered to the bard");
  assert.equal(record.state.results.attackResolution.hits.length, 0, "22 less a d10 of 10: 12 against AC 14");
  assert.equal(targetActor.system.resources.health.value, 30, "no damage");
  assert.equal(holder.system.resources.reaction.value, 0);
  assert.equal(holder.system.pools.find(pool => pool.id === "bardic-inspiration").value, 1);
});

test("two options sharing a once-key with uses 2 (Improved Cunning Strike) are both taken on one hit, one after the other", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const option = (id, value) => ({id, type: "action", name: id, system: {active: true,
    definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id, expression: {type: "constant", value}, damageType: "poison", provenance: "spell-base"}]},
    ruleElements: [{schemaVersion: 1, id, type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}, once: "turn", onceKey: "cunning", uses: 2}}]}});
  const {targetActor, player, gm, offers, intent} = counterattackFixture(t, {reactor: "source",
    items: [option("poison", 2), option("trip", 3)], queue: [{natural: 18, total: 22}]});
  await completed({player, gm}, intent);
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:poison", "action:trip"], ["action:trip"]], "the other offered again after the first");
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2 - 3);
});

test("two options sharing a key with uses 2 and no once a turn (Rend Mind's free and paid uses, Q53) are both taken on one hit and recorded nowhere", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const option = (id, value) => ({id, type: "action", name: id, system: {active: true,
    definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id, expression: {type: "constant", value}, damageType: "psychic", provenance: "spell-base"}]},
    ruleElements: [{schemaVersion: 1, id, type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}, onceKey: "rend-mind", uses: 2}}]}});
  const {sourceActor, targetActor, player, gm, offers, intent} = counterattackFixture(t, {reactor: "source",
    items: [option("free", 2), option("paid", 3)], queue: [{natural: 18, total: 22}]});
  const record = await completed({player, gm}, intent);
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [["action:free", "action:paid"], ["action:paid"]], "the other offered again after the first");
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2 - 3);
  assert.equal(sourceActor.flags?.wildpath?.onceUsed?.["rend-mind"], undefined, "no once-a-turn record: a later hit offers both again");
});

test("of two automatic rules on one hit sharing a once-key, only the first runs", async t => {
  const option = (id, value) => ({id, type: "action", name: id, flags: {wildpath: {reactionPolicy: "always"}}, system: {active: true,
    definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1},
      damage: [{id, expression: {type: "constant", value}, damageType: "psychic", provenance: "spell-base"}]},
    ruleElements: [{schemaVersion: 1, id, type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}, onceKey: "either"}}]}});
  const {targetActor, player, gm, intent} = counterattackFixture(t, {reactor: "source",
    items: [option("first", 2), option("second", 3)], queue: [{natural: 18, total: 22}]});
  await completed({player, gm}, intent);
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2);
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
  await completed({player, gm}, intent);
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)), [["action:counterattack"]],
    "only the Counterattack is asked about, first");
  assert.equal(sourceActor.system.resources.health.value, 20 - 4 - (decision === "use" ? 3 : 0), "the flame burns the attacker");
  assert.equal(targetActor.system.resources.health.value, 30 - 6 - 2, "the attack and its claw's own damage land");
});

// A Ghoul's Claw: its hit forces a save the creature hit may reroll with Heroic Inspiration, as any other save.
const clawHit = (t, {points=1, decision, bearer="target", rolls=[2, 18]}) => {
  const claw = {id: "claw", type: "action", name: "Claw", flags: {wildpath: {reactionPolicy: "always"}}, system: {active: true,
    definition: {schemaVersion: 1, id: "action:claw", label: "Claw", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 15}},
      damage: [{id: "claw", expression: {type: "constant", value: 5}, damageType: "poison", provenance: "spell-base", saveOutcomePolicy: {success: "none"}}]},
    ruleElements: [{schemaVersion: 1, id: "claw", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}"}}}]}};
  const fixture = counterattackFixture(t, {reactor: "source", items: [claw], decision,
    gmQueue: rolls.map(natural => ({natural, total: natural}))});
  const {scene, targetActor, targetSource} = fixture;
  let hero = targetActor;
  if ( bearer === "ally" ) {
    hero = withFoundryActorSystem(fakeActor("ally", {system: targetActorSystem(20, 20), owners: []}));
    const token = fakeTokenDocument({id: "ally-token", actor: hero, scene, offset: {i: 0, j: 1}, disposition: -1});
    Object.assign(hero, {uuid: `${token.uuid}.Actor.ally`, isToken: true, token, tokens: [token]});
    hero.items = [{id: "ward", name: "Ward", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["save"], succeed: true, range: 60,
      pool: "heroic-inspiration"}}}}];
    scene.tokens.push(token);
  } else Object.assign(hero, {type: "character", hasPlayerOwner: true});
  for ( const system of new Set([hero.system, ...(bearer === "ally" ? [] : [targetSource])]) ) {
    system.pools = [{id: "heroic-inspiration", label: "Heroic Inspiration", base: 4, value: points, max: 4, recovery: "none"}];
  }
  return {...fixture, left: () => hero.system.pools[0].value};
};

test("a save an attack's own hit forces offers Heroic Inspiration: taken, declined, and paid by an ally", async t => {
  const outcome = async (options, asks=1) => {
    const {gm, player, intent, offers, targetActor, left} = clawHit(t, options);
    await completed({player, gm}, intent);
    const saves = offers.filter(offer => JSON.stringify(offer.payload.label).includes("save") || (options.bearer === "ally"));
    assert.equal(saves.length, asks, JSON.stringify(offers.map(offer => offer.payload.label)));
    return [30 - targetActor.system.resources.health.value, left()];
  };
  assert.deepEqual(await outcome({decision: "option-1"}), [11, 1], "kept: the failed save's damage, nothing spent");
  assert.deepEqual(await outcome({decision: "option-0"}, 0), [11, 0], "spent on the attack's own reroll, it is not offered again on the save");
  assert.deepEqual(await outcome({decision: "option-0", points: 2}), [6, 0], "taken: the reroll succeeds, each roll paid for");
  assert.deepEqual(await outcome({decision: "option-0", bearer: "ally"}), [6, 0], "the ally pays, and the save succeeds");
});

test("a Reaction spent answering an Action's hit is not offered again on that Action's own save, and the Action commits", async t => {
  const outcome = async (decision, counter=true) => {
    const {gm, player, intent, offers, sourceActor, targetActor, targetSource, action} = counterattackFixture(t, {decision});
    Object.assign(action.system.definition, {save: {ability: "fortitude", dc: {value: 25}}});
    const ward = {id: "ward", name: "Ward", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["save"], succeed: true, range: 60, reaction: true}}}};
    targetActor.items = [...(counter ? targetActor.items : []), ward];
    // As the real Actor stores it: what is spent, with what is left derived from it.
    const reaction = {max: 1, spent: 0, get value() { return this.max - this.spent; }};
    targetSource.resources.reaction = targetActor.system.resources.reaction = reaction;
    await completed({player, gm}, intent);
    return [offers.length, reaction.spent, 20 - sourceActor.system.resources.health.value];
  };
  assert.deepEqual(await outcome("option-0", false), [1, 1, 0], "unspent, it is offered on the save");
  assert.deepEqual(await outcome("use"), [1, 1, 3], "spent on the Counterattack, it is not");
});

test("two creatures' reactions to one hit: once the bard's Cutting Words leaves it a hit, the target is still asked for its own", async t => {
  const words = srdItem("cutting-words-phbbrdCuttingWor.json");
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
  const record = await completed({player, gm}, intent);
  assert.deepEqual(offers.map(offer => offer.payload.candidates.map(candidate => candidate.actionId)),
    [[words.system.definition.id], ["action:counterattack"]], "each creature asked once, in order");
  assert.equal(record.state.results.attackResolution.hits.length, 1, "22 less 1 still hits AC 14");
  assert.deepEqual([holder.system.resources.reaction.value, targetActor.system.resources.reaction.value], [0, 0],
    "each spent its own Reaction");
  assert.equal(sourceActor.system.resources.health.value, 17, "the counterattack hit the attacker for 3");
  assert.equal(targetActor.system.resources.health.value, 24, "the attack's own damage still lands");
});

test("an effect's retaliation is not used when an asked reaction turned the hit into a miss (Cutting Words)", async t => {
  const words = srdItem("cutting-words-phbbrdCuttingWor.json");
  const {sourceActor, targetActor, holder, gm, player, offers, intent} = counterattackFixture(t, {reactor: "bystander",
    holderItems: [{id: words._id, type: "action", name: words.name, system: words.system}], gmQueue: [{total: 10}]});
  holder.system.classes = [{id: "bard", level: 10}];
  holder.system.pools = [{id: "bardic-inspiration", value: 2, max: 2}];
  targetActor.effects = [{id: "warm-shield", name: "Warm Shield", disabled: false, flags: {}, system: {ruleElements: [{schemaVersion: 1,
    id: "retaliation", type: "Trigger", data: {kind: "reaction", event: "attack.hit", policy: "always",
      match: {phase: "interrupt", targetTokenId: "{self}"}, action: {schemaVersion: 1, id: "action:flame", label: "Flame",
        costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
        damage: [{id: "flame", expression: {type: "constant", value: 4}, damageType: "fire", provenance: "spell-base"}]}}}]}}];
  const record = await completed({player, gm}, intent);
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
  const record = await completed({player, gm}, intent);
  assert.equal(offers.length, 1);
  assert.equal((record.state.results.reactions ?? []).some(entry => entry.childFailed), false, "the child did not fail");
});

test("a once-a-turn Trigger on its own hit (Stunning Strike) records its use for the combat turn, and is not offered again", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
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
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true, combatant: null}});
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
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true, combatant: null}});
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
  const {gm, player} = runtimeClients({game: fixture.game, persistencePort});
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
  const {gm, player} = runtimeClients({game: fixture.game});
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
  const {sourceActor, targetActor, targetToken, game} = linkedPair({
    source: {statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}, target: {system: targetActorSystem(20, 20, {ac: 18})}});
  const action = actionItem(meleeStrikeDefinition(), sourceActor);
  const persistencePort = createTestDocumentPersistenceAdapter();

  const {gm, player} = runtimeClients({game, persistencePort,
    player: {rollProviders: [createTestRollProvider({result: {natural: 5, total: 9}})]}});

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

test("a dead or Unconscious creature starts no Action, free ones included, unless it is meant for that state", async t => {
  const free = {...meleeStrikeDefinition(), costs: {allOf: []}};
  const staged = async (definition, status, extra={}) => {
    const fixture = syntheticRuntimeFixture(t, definition);
    if ( status ) fixture.sourceActor.statuses = new Set([status]);
    if ( extra.type ) fixture.sourceActor.type = extra.type;
    const senderUserId = extra.senderUserId ?? "player-a";
    // What the authority runs (a Trigger answering the drop) is not the creature's own use.
    const action = extra.trigger ? {id: definition.id, type: "action", name: definition.label, system: {definition}} : null;
    return foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId, game: fixture.game, ...(action ? {action} : {})});
  };
  for ( const status of ["dead", "unconscious"] ) {
    for ( const senderUserId of ["player-a", "gm-a"] ) {
      const refused = await staged(free, status, {senderUserId});
      assert.equal(refused.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
      assert.match(refused.reason, /REFUSAL.Down/);
    }
    assert.equal((await staged({...free, requires: {any: [{hasCondition: status}, {equals: {path: "x", value: 1}}]}}, status)).ok, true, "its `requires` asks for it");
    assert.match((await staged({...free, requires: {missingCondition: status}}, status)).reason, /REFUSAL.Down/);
    assert.equal((await staged(free, status, {trigger: true, senderUserId: "gm-a"})).ok, true, "a Trigger's");
    assert.equal((await staged(free, status, {type: "vehicle"})).ok, true, "a vehicle");
  }
  for ( const status of [null, "stunned", "incapacitated"] ) assert.equal((await staged(free, status)).ok, true, String(status));
});

test("a failed authority Action whose failure someone hears tells its player nothing", async t => {
  const fixture = syntheticRuntimeFixture(t);
  const told = [], heard = [];
  const {gm} = runtimeClients({game: fixture.game, gm: {logger: {warn() {}, error() {}}}, player: {notify: ({error}) => error && told.push(error.code)}});
  for ( const onFailure of [null, error => heard.push(error.reason)] ) {
    const resolved = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game});
    resolved.options.selectedPaymentOptionId = "no-such-way";
    await gm.resolveAuthorityAction({resolutionId: `run-${onFailure ? 1 : 0}`, resolved, initiatorUserId: "player-a", onFailure});
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual([told.length, heard.length], onFailure ? [1, 1] : [1, 0]);
  }
});

test("the authority uses unattuned gear's Action only when the Action says so", async t => {
  const staged = async (attunement, state, active=true) => {
    const fixture = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(), ...(attunement ? {attunement} : {})});
    fixture.action.flags = {wildpath: {grantedBy: "crown"}};
    const crown = {id: "crown", type: "gear", name: "Crown", system: {active, attunement: state, ruleElements: [], modifiers: []}, effects: [], flags: {}};
    const items = fixture.sourceActor.items, own = [...items, crown];
    fixture.sourceActor.items = Object.assign(own, {get: id => own.find(item => item.id === id)});
    const result = await foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game});
    return result.ok || /REFUSAL\.(\w+)|before|(attuned)/.exec(result.reason)?.[0];
  };
  assert.equal(await staged("any", "required"), true);
  assert.equal(await staged("unattuned", "required"), true);
  for ( const [asked, state, active] of [[null, "required"], ["unattuned", "attuned"], ["any", "required", false]] ) {
    assert.notEqual(await staged(asked, state, active), true, `${asked} ${state}`);
  }
});

test("a player's Action is refused on another creature's turn; a GM's, and one a rule runs, are not", async t => {
  const staged = async (own, options={}) => {
    const fixture = syntheticRuntimeFixture(t);
    const combatants = [{actor: fixture.sourceActor}, {actor: {uuid: "Actor.other"}}];
    const combat = {id: "c", started: true, round: 1, turn: own ? 0 : 1, combatants, combatant: combatants[own ? 0 : 1]};
    Object.assign(fixture.game, {combat, combats: [combat]});
    return foundryActionIntentToStagedOptions({intent: fixture.intent, senderUserId: "player-a", game: fixture.game,
      ...(typeof options === "function" ? options(fixture) : options)});
  };
  const refused = await staged(false);
  assert.equal(refused.code, MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED);
  assert.match(refused.reason, /REFUSAL.OwnTurn|own turn/);
  for ( const allowed of [await staged(true), await staged(false, {senderUserId: "gm-a"}),
    await staged(false, fixture => ({action: fixture.sourceActor.items.get(fixture.intent.actionRef?.split?.(".").at(-1)) ?? [...fixture.sourceActor.items][0]}))] ) {
    assert.equal(allowed.ok, true, JSON.stringify(allowed.reason));
  }
});

test("the authority casts an unprepared Ritual for a creature that may (Ritual Adept), outside combat and never with a slot", async t => {
  const adept = srdItem("ritual-adept-phbwzdRitualAdep.json");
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
    fixture.targetActor.getRollOutcomes = WildPathActor.prototype.getRollOutcomes;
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

test("an Action aimed at a lasting area it ends reaches the authority as that area, within its range and by itself (Disintegrate)", async t => {
  const ray = range => ({schemaVersion: 1, id: "action:ray", label: "Ray", tags: ["spell:disintegrate"], costs: {allOf: []},
    range: {type: "ranged", normal: {value: range, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "damage-1", expression: {type: "constant", value: 1}, damageType: "force"}]});
  const use = async (range, changes, {visibility=2, ends="spell:disintegrate"}={}) => {
    const fixture = syntheticRuntimeFixture(t, ray(range));
    const {footprint} = createFoundryV14TacticalGridAdapter({scene: fixture.scene}).tokenToFootprint(fixture.targetToken);
    fixture.scene.regions = [{id: "wall", visibility, flags: {wildpath: {area: {label: "Wall", castLevel: null, topology: footprint.topology, fields: footprint.fields,
      attached: false, band: {bottom: null, top: null}, persistence: {triggers: [], endsWhenReached: [{actions: {tagsAny: [ends]}}]}}}}}];
    return foundryActionIntentToStagedOptions({intent: {...fixture.intent, ...changes}, senderUserId: "player-a", game: fixture.game});
  };
  const aimed = {targetRefs: [], targets: [], untargeted: true, dispelArea: {regionId: "wall"}};
  const chosen = await use(60, aimed);
  assert.equal(chosen.ok, true, JSON.stringify(chosen.reason));
  assert.deepEqual([chosen.options.aimedArea, chosen.options.dispelArea], [{sceneId: "scene-models", regionId: "wall"}, undefined]);
  const untargeted = createResolutionCardViewModel(projectResolutionResultForCard({outcomes: {untargeted: chosen.options.context.untargeted}})).untargeted;
  assert.deepEqual(untargeted, {dc: null, area: "Wall", label: "WILDPATH.CHAT.Outcome.AimedArea"}, "its card names the wall, not \"nothing applied\"");
  for ( const [refused, why] of [[await use(0, aimed), "beyond its range"], [await use(60, aimed, {ends: "wind"}), "an area it does not end"],
    [await use(60, aimed, {visibility: 1}), "one its player can't know of"], [await use(60, {dispelArea: {regionId: "wall"}}), "with a creature targeted"]] ) {
    assert.match(refused.reason ?? "", /DISPEL.OutOfRange|out of range/, why);
  }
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
  assert.equal(built.options.damage.modifierTotal, 3);
  assert.deepEqual(built.options.damage.breakdown.parts.map(({value}) => value), ["+3"], "and what it is made of, for its card");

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

test("Mount: the authority asks whoever controls a creature its rider's user doesn't own, and a ride on another Scene bars none", async () => {
  const [scene, earlier] = ["scene-mount", "scene-before"].map(id => fakeScene(new FakeSquareGrid(), {id}));
  const system = actorSystem();
  const hero = fakeActor("mount-hero", {system: {...system, walkingSpeed: 30, resources: {...system.resources, movement: {value: 30, max: 30}}}});
  const horse = Object.assign(fakeActor("mount-horse", {system: targetActorSystem(20, 20, {ac: 11}), size: "large"}), {type: "npc"});
  const at = (id, actor, on, offset, more={}) => Object.assign(fakeTokenDocument({id, actor, scene: on, offset}), more);
  const heroToken = at("hero", hero, scene, {i: 0, j: 0});
  const horseToken = at("horse", horse, scene, {i: 1, j: 0});
  const tokens = list => Object.assign(list, {get: id => list.find(token => token.id === id)});
  scene.tokens = tokens([heroToken, horseToken]);
  earlier.tokens = tokens([at("old-hero", hero, earlier, {i: 0, j: 0}, {flags: {wildpath: {mount: "old-horse"}}}), at("old-horse", horse, earlier, {i: 0, j: 0})]);
  hero.tokens = [...earlier.tokens].slice(0, 1).concat(heroToken);
  horse.tokens = [horseToken];
  hero.getDependentTokens = () => hero.tokens;
  const game = fakeGame({actors: [hero, horse], scenes: [scene, earlier]});
  const mount = () => foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent: {actorRef: hero.uuid, actionRef: "common:mount", configuration: {choices: {rides: "controlled"}},
    source: {actorRef: hero.uuid, tokenId: heroToken.id, sceneId: scene.id}, targetRefs: [{actorRef: horse.uuid, tokenId: horseToken.id, sceneId: scene.id}]}});
  horse.testUserPermission = () => false;
  const asked = await mount();
  assert.equal(asked.ok, true, asked.reason);
  const [request] = planStagedActionResolution(asked.options).state.pendingRequests;
  assert.deepEqual([request?.type, request?.authority.kind], ["choice", "target-controller"]);
  horse.testUserPermission = () => true;
  const own = await mount();
  assert.equal(own.ok, true, own.reason);
  assert.deepEqual(planStagedActionResolution(own.options).state.pendingRequests.map(({id, type}) => [id, type]), []);
});

test("a reaction's attack rolls with the same advantage as any attack: a Prone attacker within 5 ft is easier to hit", async t => {
  const {sourceActor, gm, player, intent, gmRollRequests} = counterattackFixture(t, {decision: "use"});
  withConditions(sourceActor, "prone");
  await completed({player, gm}, intent);
  const counter = gmRollRequests.find(request => request.type === "attack");
  assert.equal(counter.rollMode, "advantage");
});

test("a Blessed attacker rolls 1d20 + 1d4 + its bonus, and a Baned target's save subtracts its 1d4", async () => {
  const blessed = {...runtimeStatistic("attack.weapon", 4), dice: [{id: "bless", label: "Bless", number: 1, faces: 4, sign: 1}]};
  const baned = {...runtimeStatistic("save.might", 3), dice: [{id: "bane", label: "Bane", number: 1, faces: 4, sign: -1}]};
  const {scene, sourceActor, targetActor, targetToken, game} = linkedPair({source: {statistics: {"attack.weapon": blessed}},
    target: {system: targetActorSystem(20, 20, {ac: 14}), statistics: {"save.might": baned}}});
  withConditions(sourceActor);
  withConditions(targetActor);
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
  const miss = {total: 12, natural: 2, die: 2};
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
  const miss = {total: 12, natural: 2, die: 2};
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
      value: {requestId: request.payload.rollRequest.id, resolutionId: planned.state.id, type: request.payload.rollRequest.type, natural: 2, total: 12}}})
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
  const use = async (parts, {choices=null, gm=false, aimed=null}={}) => {
    const {sourceActor, action, game} = syntheticRuntimeFixture(t, {...self, ...parts});
    game.user = game.users.get("player-a");
    if ( gm ) game.users.activeGM = game.users.get("gm-a");
    sourceActor.system.resources.health = {value: 5, max: 20};
    const intent = {...buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set()}}}).intent,
      ...(choices ? {configuration: {choices}} : {}), ...(aimed ? {dispelArea: {regionId: aimed}} : {})};
    if ( gm || choices || aimed ) return foundryCanCommitLocallyForIntent({intent, userId: "player-a", game});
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
  assert.deepEqual([await use({}, {aimed: "wall"}), await use({}, {aimed: "wall", gm: true})], [false, true], "only the GM's client ends an area aimed at");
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
  setGlobal(t, "game", {i18n: {localize: key => `loc:${key}`, format: (key, data) => `${key}:${data.size}`}});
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

test("trading Initiative (swapInitiative) is refused before anything is spent unless both have it in one fight", async t => {
  const definition = {schemaVersion: 1, id: "action:after-you", label: "After You", costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "ranged", normal: {value: 30, unit: "ft"}}, targeting: {type: "single", required: true, count: 1, notHostile: true}, swapInitiative: true};
  const fixture = syntheticRuntimeFixture(t, definition);
  const use = () => foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: fixture.intent, game: fixture.game});
  const alone = await use();
  assert.deepEqual([alone.ok, alone.reason], [false, "WILDPATH.REFUSAL.SwapInitiative"]);
  assert.equal(fixture.sourceActor.system.resources.action.value, 1, "its Action is not spent");
  fixture.game.combats = [{started: false, combatants: [fixture.sourceToken, fixture.targetToken].map((token, i) => ({id: `c${i}`,
    tokenId: token.id, sceneId: token.parent.id, initiative: 10 + i}))}];
  const fighting = await use();
  assert.equal(fighting.ok, true, JSON.stringify(fighting.reason));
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

test("a teleport to a marked place needs no click, and is refused unpaid while no Region has the mark its user chose", async t => {
  const definition = {schemaVersion: 1, id: "action:gate", label: "Gate", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "self", required: true}, teleport: {to: {marks: ["{{gate}}"]}}, configuration: [{id: "gate", type: "select-one", label: "Gate", required: true,
      options: [{id: "yard", value: "yard", label: "Yard"}, {id: "vault", value: "vault", label: "Vault"}], effects: [{type: "bindChoice"}]}]};
  const fixture = syntheticRuntimeFixture(t, definition);
  fixture.scene.regions = [{id: "yard", flags: {wildpath: {mark: "Yard"}}}];
  const use = gate => foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fixture.game, intent: {actorRef: fixture.sourceActor.uuid,
    actionRef: fixture.action.uuid, configuration: {choices: {gate}}}});
  const none = await use("vault");
  assert.deepEqual([none.ok, none.reason, none.options], [false, "WILDPATH.TELEPORT.NoMark", undefined]);
  const open = await use("yard");
  assert.equal(open.ok, true, JSON.stringify(open.reason));
  const {state} = planStagedActionResolution({...open.options, services: open.services});
  assert.deepEqual([state.actionDefinition.teleport, state.source.tokenId], [{to: {marks: ["yard"]}}, fixture.sourceToken.id], "what the teleport adapter reads");
});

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
  assert.equal(await use(glare(seesSource), {target: ["blinded"]}), "WILDPATH.COMMON.OnlySeesYou");
  assert.equal(await use(glare(seesSource), {source: ["blinded"]}), true, "one way: the target sees the mummy");
  assert.equal(await use(glare(seesSource), {source: ["invisible"]}), "WILDPATH.COMMON.OnlySeesYou", "an Invisible mummy is unseen");
  // 2024: "one creature the mummy can see": the other way.
  const seenBySource = glare({equals: {path: "seenBySource", value: true}});
  assert.equal(await use(seenBySource, {source: ["blinded"]}), "WILDPATH.COMMON.NotSeen", "the refusal says why");
  assert.equal(await use(seenBySource, {target: ["blinded"]}), true);
  // What else it reads of the target: its conditions and its creature data.
  const screech = glare({all: [{missingCondition: "deafened"}, {not: {equals: {path: "actor.system.details.subtype", value: "demon"}}}]});
  assert.equal(await use(screech), true);
  assert.equal(await use(screech, {target: ["deafened"]}), "WILDPATH.COMMON.NotCondition");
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
  assert.deepEqual([await use(0), await use(1), await use(0, ["dead"])], [true, "WILDPATH.COMMON.OnlyDown", "WILDPATH.COMMON.NotCondition"]);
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
  setGlobal(t, "game", {i18n: {localize: key => `loc:${key}`, format: (key, data) => `${key}:${data.condition}`}});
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

test("a willing creature, or one held (targeting.willingUnless): its controller is asked, and one not willing refuses it unpaid (a Vampire's Bite)", async () => {
  const bite = packCreatureItem("vampire-spawn-mmVampireSpawn00", "Bite").system.definition;
  const definition = {...fortitudeBlast("fortitude"), costs: {allOf: [{capability: "action", amount: 1}]}, targeting: bite.targeting};
  const asked = await plannedWithConditions(definition);
  const [request] = asked.state.pendingRequests;
  assert.deepEqual([asked.state.pendingRequests.length, request.type, request.authority.kind, request.payload.options.map(option => option.value), request.payload.defaultValue],
    [1, "choice", "target-controller", ["no", "yes"], "no"]);
  assert.deepEqual([request.metadata.title, request.payload.labelData.action, request.payload.targets.length], ["WILDPATH.WILLING.Title", "Blast", 1]);
  const answer = value => resumeStagedActionResolution({state: asked.state, response: {resolutionId: asked.state.id, requestId: request.id,
    type: request.type, value: {choices: {willing: value}}}});
  assert.equal(answer("yes").state.pendingRequests[0].type, RESOLUTION_REQUEST_TYPES.ROLL, "willing: its save is asked for as usual");
  const refused = answer("no");
  assert.deepEqual([refused.state.status, refused.state.mutationPlans, refused.state.pendingRequests], [RESOLUTION_STATE_STATUS.FAILED, [], []]);
  assert.equal(refusalMessage({code: refused.code, reason: refused.state.errors.at(-1).reason}, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.NotWilling");
  for ( const status of ["grappled", "restrained", "incapacitated", "unconscious"] ) {
    const held = await plannedWithConditions(definition, {prepareTarget: actor => { actor.statuses = new Set([status]); }});
    assert.ok(held.state.pendingRequests.every(entry => entry.type === RESOLUTION_REQUEST_TYPES.ROLL), `${status}: not asked`);
  }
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
  setGlobal(t, "game", {i18n: {localize: key => key, format: key => key}});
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
  const pack = name => srdItem(`${name}.json`).system;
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

test("up to a number of creatures of a player's choice in an area: a GM-hidden one takes only the room left, and no prompt or refusal tells of it", async t => {
  const hide = (...tokens) => fixture => {
    for ( const token of tokens ) fixture[token].hidden = true;
    fixture.sourceActor.hasPlayerOwner = true;
  };
  const upTo = count => ({count, refinementPolicy: {requiresSelection: true}});
  const ready = RESOLUTION_STATE_STATUS.READY_TO_COMMIT;
  const result = ({state}, plans) => [state.status, plans(state, "durabilityDamage").map(([tokenId]) => tokenId)];
  const one = await chosenAreaPlan(t, upTo(1), hide("farToken"));
  assert.deepEqual(result(one.answer([]), one.plans), [ready, ["target-token"]], "the one shown and kept fills the count");
  assert.deepEqual(result(one.answer([["select", "target-token"]]), one.plans), [ready, ["target-token"]]);
  assert.deepEqual(result(one.answer([["deselect", "target-token"]]), one.plans), [ready, ["far-token"]], "room for the hidden one");
  const two = await chosenAreaPlan(t, upTo(2), hide("farToken"));
  assert.deepEqual(result(two.answer([]), two.plans), [ready, ["target-token", "far-token"]], "room for both");
  // Without a choice asked for, one shown within the count is no more a question than with nobody hidden.
  const plain = await chosenAreaPlan(t, {count: 1}, hide("farToken"));
  assert.deepEqual([plain.request, ...result(plain.planned, plain.plans)], [null, ready, ["target-token"]]);
  // Nobody shown: asked nothing, as for an empty area, never an empty list.
  const none = await chosenAreaPlan(t, upTo(1), hide("targetToken", "farToken"));
  assert.deepEqual([none.request, ...result(none.planned, none.plans)], [null, ready, ["target-token"]]);
  // One that must keep everyone shown leaves no choice (a storm's "six creatures" over fewer): not asked, hidden one or not.
  const must = count => ({count, refinementPolicy: {requiresSelection: true, minSelections: count}});
  const all = await chosenAreaPlan(t, must(1), hide("farToken"));
  assert.deepEqual([all.request, ...result(all.planned, all.plans)], [null, ready, ["target-token"]]);
  const open = await chosenAreaPlan(t, must(2), hide());
  assert.deepEqual([open.request, ...result(open.planned, open.plans)], [null, ready, ["target-token", "far-token"]], "nobody hidden");
  // The GM's own creature is shown both, and still told when it keeps too many.
  const gm = await chosenAreaPlan(t, upTo(1), fixture => { fixture.farToken.hidden = true; });
  assert.equal(gm.answer([]).ok, false);
});

test("Heightened, Careful and Sculpt Spells in a player's area: a GM-hidden creature is never offered, nor told of by a prompt", async t => {
  const asked = async (extra, ...hidden) => {
    const {planned} = await chosenAreaPlan(t, {}, fixture => {
      for ( const token of hidden ) fixture[token].hidden = true;
      for ( const token of ["targetToken", "farToken"] ) fixture[token].disposition = fixture.sourceToken.disposition;
      fixture.sourceActor.hasPlayerOwner = true;
      fixture.action.system.definition.save = {ability: "agility", dc: {value: 13}, ...extra};
    });
    const choice = planned.state.pendingRequests.find(request => request.type === RESOLUTION_REQUEST_TYPES.CHOICE);
    return choice ? [choice.payload.options.map(option => option.value), choice.payload.defaultValue]
      : Object.entries(planned.state.input.save.rollModesByTarget ?? {}).filter(([, mode]) => mode === "disadvantage").map(([key]) => key);
  };
  for ( const extra of [{careful: 2}, {spared: 2}] ) {
    assert.deepEqual(await asked(extra), [["target-token", "far-token"], ["target-token", "far-token"]], JSON.stringify(extra));
    assert.deepEqual(await asked(extra, "farToken"), [["target-token"], ["target-token"]], JSON.stringify(extra));
    assert.deepEqual(await asked(extra, "targetToken", "farToken"), [], "nobody shown: asked nothing, as for an empty area");
  }
  assert.deepEqual((await asked({heightened: true}))[0], ["target-token", "far-token"]);
  assert.deepEqual(await asked({heightened: true}, "farToken"), ["target-token"], "the one shown has the Disadvantage, unasked");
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
  const potion = srdItem("potion-of-speed-haste-1epg8pfsxegr5000.json");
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
  const potion = srdItem("potion-of-speed-haste-1epg8pfsxegr5000.json");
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
  setGlobal(t, "fromUuidSync", ref => [sourceActor, ally, warlock].find(actor => actor.uuid === ref) ?? null);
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
  // And massive damage: an Action with damage alone brings it too, and so does a creature the damage may move to.
  assert.equal((await resolve({})).options.durability.deathWardsByTarget?.[allyToken.id]?.effectUuid, `${ally.uuid}.ActiveEffect.ward`);
  const {redirectCandidates} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  assert.equal(redirectCandidates(scene, fakeGame({actors: [ally], scenes: [scene]}), {}, {tokenIds: [allyToken.id]})[0]?.deathWard?.effectUuid,
    `${ally.uuid}.ActiveEffect.ward`);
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

test("damage halved, and damage that leaves its target at 1 Hit Point: the attacker's own rules reach the commit", async t => {
  for ( const outcome of ["half", "leaves-one"] ) {
    const mercy = {id: "mercy", type: "feature", name: "Mercy", system: {active: true, ruleElements: [{schemaVersion: 1, id: "m", type: "RollOutcome", data: {domains: ["damage"], outcome}}]}};
    const {sourceActor, targetActor, gm, player, intent} = counterattackFixture(t, {reactor: "source", items: [mercy]});
    sourceActor.getRollOutcomes = (domains, options) => rollOutcomesFromRuleElements([{ruleElements: mercy.system.ruleElements}], {domains, ...options});
    if ( outcome === "leaves-one" ) targetActor.system.resources.health.value = 2;
    const {state} = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
    assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors).slice(0, 1500));
    const rolled = state.results.damageResolution.results[0].total;
    assert.equal(targetActor.system.resources.health.value, (outcome === "half") ? 30 - Math.floor(rolled / 2) : 1);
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
  state = answerRoll(state, {choices: {situations: ["against cold"]}}, {services: resolved.services}).state;
  const {rollMode, expected} = state.pendingRequests[0].payload.rollRequest;
  assert.deepEqual([rollMode, expected.modifierTotal], ["advantage", 4]);

  // The Action's own rule for its saver is asked with it, and counts once said to hold.
  const icy = syntheticRuntimeFixture(t, {...save, save: {...save.save, rollModes: [{schemaVersion: 1, id: "ice", type: "RollMode", data: {domains: ["save"], mode: "disadvantage", onlyWhen: "on ice"}}],
    rollOutcomes: [{schemaVersion: 1, id: "seen", type: "RollOutcome", data: {domains: ["save.wits"], outcome: "automatic-failure", onlyWhen: "it never saw this coming"}}]}});
  situational(icy.targetActor, "against cold", "advantage");
  const iced = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: icy.game, intent: icy.intent});
  assert.equal(iced.ok, true, iced.reason);
  assert.deepEqual([iced.options.save.situationsByTarget["target-token"], iced.options.save.rollModesByTarget["target-token"], iced.options.save.outcomesByTarget],
    [["against cold", "on ice", "it never saw this coming"], "normal", {}]);
  assert.deepEqual(iced.services.situationChange("target-token", ["on ice"]).rollModeSources, ["disadvantage"]);
  assert.equal(iced.services.situationChange("target-token", ["it never saw this coming"]).outcome, "automatic-failure");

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
  const strike = srdItem("true-strike-phbsplTrueStrike.json");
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

test("An Action used with no confirmed target is paid for and rolled, and applies to nobody (Q167 (c))", async t => {
  const dice = {type: "dice", number: 1, faces: 20};
  const strike = {schemaVersion: 1, id: "action:strike", label: "Strike", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "strike", expression: dice, damageType: "slashing", provenance: "weapon-base"}]};
  const run = (untargeted, definition=strike, playerTotal=20) => afterCastFixture(t, {definition, slot: false, trigger: {event: "turn.started"}, playerTotal,
    prepare: ({intent, sourceActor}) => {
      sourceActor.hasPlayerOwner = true;
      sourceActor.getStatistic = slug => ((slug === "attack.weapon") ? runtimeStatistic(slug, 0) : null);
      intent.targetRefs = [];
      if ( untargeted ) intent.untargeted = untargeted;
    }});
  const refusedUse = await run(null);
  assert.equal(refusedUse.record.state.errors.at(-1).code, "NO_TARGETS", "not before its user agreed");
  assert.equal(refusedUse.sourceActor.system.resources.action.value, 1);

  const {record, sourceActor, targetActor, completed} = await run(true);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(sourceActor.system.resources.action.value, 0, "its Action is spent");
  assert.equal(targetActor.system.resources.health.value, 30);
  assert.equal(completed.length, 1, "its ammunition and what an attack ends follow, as for any use");
  assert.deepEqual(record.state.rollRequests.map(request => request.type), ["attack", "damage"]);
  assert.equal(rollFormulaForRequest(record.state.rollRequests[1]).formula, "2d20", "a natural 20 rolls its dice twice");
  assert.equal(rollFormulaForRequest((await run(true, strike, 12)).record.state.rollRequests[1]).formula, "1d20");
  assert.deepEqual((await run("unseen")).record.state.rollRequests.map(request => request.rollMode ?? null)[0], "disadvantage");

  const {attack: _attack, ...blast} = {...strike, save: {ability: "agility", dc: {value: 15}, onSuccess: "half"}};
  const saved = await run(true, blast);
  assert.equal(saved.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(saved.record.state.errors).slice(0, 1500));
  assert.deepEqual(saved.record.state.rollRequests.map(request => request.type), ["damage"], "nobody saves");
  const shown = ({state}) => createResolutionCardViewModel(projectResolutionResultForCard(sanitizeResolutionResultForTransport({state}))).untargeted;
  assert.deepEqual(shown(saved.record), {dc: 15, label: "WILDPATH.CHAT.Outcome.UntargetedSave"}, "its table reads the DC to roll against");
  assert.deepEqual(shown(record), {dc: null, label: "WILDPATH.CHAT.Outcome.Untargeted"});

  const {damage: _damage, ...hex} = blast;
  assert.equal((await run(true, hex)).record.state.errors.at(-1).code, "NO_TARGETS", "nothing to roll: a target is still needed");
  assert.deepEqual([sanitizeActionIntentPayload({untargeted: "unseen"}).untargeted, sanitizeActionIntentPayload({untargeted: {dc: 30}}).untargeted],
    ["unseen", undefined]);
});

/** One used with nobody targeted; without a map (`mapless`) its creature has no Token either. */
const usedOnNobody = (t, file, {mapless=false, prepare=null, playerTotal=12}={}) => afterCastFixture(t, {trigger: {event: "turn.started"}, playerTotal,
  // Its slot and options chosen, as Item#use sends it.
  definition: {...srdItem(file).system.definition, configuration: [], costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1},
    {capability: "spell-slot.1", amount: 1}]}},
  prepare: fixture => {
    const {intent, sourceActor, scene, sourceToken} = fixture;
    // Its Proficiency Bonus brings it to 0: the fixture's rolls total their natural die.
    sourceActor.getStatistic = slug => (String(slug).startsWith("attack.") ? runtimeStatistic(slug, -2) : null);
    Object.assign(intent, {targetRefs: [], untargeted: true});
    if ( mapless ) {
      intent.source = {tokenId: null, tokenRef: null, sceneId: null};
      Object.assign(sourceActor, {isToken: false, token: null, tokens: []});
      scene.tokens.splice(scene.tokens.indexOf(sourceToken), 1);
    }
    prepare?.(fixture);
  }});

test("An attack with no confirmed target is still an attack: what ends on one ends, and the turn has its attack", async t => {
  for ( const mapless of [false, true] ) {
    const deleted = [];
    const effect = (id, when) => ({id, endsWhen: [when], statuses: new Set()});
    const {completed: [event], sourceActor, tokenOf} = await usedOnNobody(t, "scorching-ray-phbsplScorchingR.json", {mapless});
    sourceActor.effects = [effect("invisible", "attacks"), effect("coat", "hits")];
    sourceActor.deleteEmbeddedDocuments = async (_type, ids) => deleted.push(...ids);
    await endEffectsAfterAction(event, {fromUuid: tokenOf});
    assert.deepEqual(deleted, ["invisible"], `mapless: ${mapless}`);
    const flags = {};
    Object.assign(sourceActor, {setFlag: async (_scope, key, value) => { flags[key] = value; }});
    const combatant = {actor: sourceActor, tokenId: "source-token"};
    const combat = {id: "fight", started: true, round: 1, turn: 0, combatant, combatants: [combatant]};
    await recordAttackTurn(event, {game: {combat, combats: [combat]}});
    assert.deepEqual(flags, {attackTurn: "fight:1:0"});
  }
});

test("With no confirmed target each ray rolls its attack and its own damage, an effect the first uses up on it alone", async t => {
  const rays = async options => (await usedOnNobody(t, "scorching-ray-phbsplScorchingR.json", options)).record.state;
  const state = await rays();
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors).slice(0, 1500));
  assert.deepEqual(state.rollRequests.map(request => rollFormulaForRequest(request).formula),
    ["1d20", "1d20", "1d20", "2d6", "2d6", "2d6"]);
  const criticals = await rays({playerTotal: 20});
  assert.deepEqual(criticals.rollRequests.slice(3).map(request => rollFormulaForRequest(request).formula), ["4d6", "4d6", "4d6"]);
  const hidden = await rays({prepare: ({sourceActor}) => {
    sourceActor.effects = [{id: "hidden", endsWhen: ["attacks"], statuses: new Set()}];
    sourceActor.getRollModes = () => [{mode: "advantage", source: {parent: {type: "effect", id: "hidden"}}}];
  }});
  assert.deepEqual(hidden.rollRequests.slice(0, 3).map(request => request.rollMode ?? "normal"), ["advantage", "normal", "normal"]);
});

test("Without a map, a spell that leaves its caster concentrating is cast on nobody (Vampiric Touch, Heat Metal)", async t => {
  for ( const file of ["vampiric-touch-phbsplVampiricTo.json", "heat-metal-cast-and-heat-phbsplHeatMetal0.json"] ) {
    const {record, sourceActor} = await usedOnNobody(t, file, {mapless: true});
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, `${file}: ${JSON.stringify(record.state.errors).slice(0, 1500)}`);
    assert.ok([...sourceActor.effects].some(effect => effect.flags?.wildpath?.conditionEffect), `${file} leaves its effect on its caster`);
    assert.ok(sourceActor.system.pools.some(pool => pool.value === 0), `${file} spends its slot`);
  }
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

test("each target's bonuses see the attack's facts about it alone, the ones its roll modes read among them", async t => {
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
  const action = actionItem({...meleeStrikeDefinition(), range: {type: "ranged", normal: {value: 10, unit: "ft"}, long: {value: 60, unit: "ft"}},
    targeting: {type: "multiple", required: true, count: 2}, attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"}}, hero);
  const documents = new Map([hero, action, ...foes.map(foe => foe.actor)].map(document => [document.uuid, document]));
  const previous = globalThis.fromUuid;
  t.after(() => { globalThis.fromUuid = previous; });
  globalThis.fromUuid = async uuid => documents.get(uuid) ?? null;
  const staged = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game: fakeGame({actors: [hero, ...foes.map(foe => foe.actor)], scenes: [scene]}),
    intent: {actorRef: hero.uuid, actionRef: action.uuid, source: {tokenId: "hero", sceneId: scene.id},
      targetRefs: foes.map(foe => ({actorRef: foe.actor.uuid, tokenId: foe.id, sceneId: scene.id}))}});
  assert.equal(staged.ok, true, staged.reason);
  assert.deepEqual(["foe-1", "foe-4"].map(id => seen[id].map(attack => [attack.distance, "enemyNear" in attack, attack.longRange === true])), [[[5, true, false]], [[20, true, true]]]);
});
