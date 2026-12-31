import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";
import {portentHolders, portentPayment} from "../module/adapters/foundry-v14-portent.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {
  createFoundryAutomationDispatcher, playerOf, RELEASE_QUERY, storedCastOf, storedReleaseLabel
} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {damageProfileFromRuleElements, rollOutcomesFromRuleElements, testOffersFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {rollFormulaForRequest} from "../module/helpers/rolls.mjs";
import {createResolutionCardViewModel} from "../module/helpers/chat-card-view-model.mjs";
import {projectResolutionResultForCard, sanitizeResolutionResultForTransport} from "../module/helpers/multiplayer-authority.mjs";
import {
  actionCompletedEvent, buildFoundryActionUseIntent, counteredCastEvent, foundryActionIntentToStagedOptions, recordAttackHostility,
  recordCastLevel, reportActionCompleted, actionCompletedFollowUps, reportCountered, reportReactionCompleted, usedOptionActions,
  usedDefinitionActions, answeredMissed, useDrawnActions
} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {
  fakeScene, fakeTokenDocument, runtimeStatistic, fakeActor, actorSystem, targetActorSystem, setGlobal, completed, meleeStrikeDefinition,
  syntheticRuntimeFixture, plannedWithConditions, fortitudeBlast, counterattackFixture, packCreatureItem, SPELL_A_IMMUNITY, walled, afterCastFixture
} from "./fixtures/action-runtime.mjs";
import {Collection} from "./fixtures/collection.mjs";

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

// One Reaction pays once in an Action, whichever option takes it first; a second Reaction pays for the reaction too.
for ( const [kind, flags, half] of [
  ["a failed save made a success (Ring of Evasion)", {testOffer: {tests: ["save"], succeed: true, reaction: true}}, true],
  ["Advantage on the save before its d20", {reactionPolicy: "matters", rollModeOffer: {tests: ["save"], side: "self", add: "advantage", pool: "reaction"}}, false]
] ) for ( const reactions of [1, 2] ) test(`a creature whose Reaction paid for ${kind} is ${(reactions === 1) ? "not " : ""}asked for a reaction to the damage with ${reactions} Reaction${(reactions === 1) ? "" : "s"}`, async t => {
  const {gm, player, intent, offers, sourceActor, targetActor, targetSource, action} = counterattackFixture(t, {event: "damage.applied", decision: "option-0"});
  delete action.system.definition.attack;
  Object.assign(action.system.definition, {save: {ability: "fortitude", dc: {value: 25}},
    damage: [{id: "breath", expression: {type: "constant", value: 8}, damageType: "fire", provenance: "spell-base",
      saveOutcomePolicy: {success: "half", failure: "full"}}]});
  targetActor.items = [...targetActor.items, {id: "ward", name: "Ward", system: {active: true}, flags: {wildpath: flags}}];
  // One counted Reaction (or two), as the Actor's own data keeps it.
  const reaction = {max: reactions, spent: 0, get value() { return this.max - this.spent; }};
  targetSource.resources.reaction = targetActor.system.resources.reaction = reaction;
  await completed({player, gm}, intent);
  assert.equal(offers.length, reactions, "the option, then the reaction only with a Reaction left");
  assert.equal(reaction.spent, reactions);
  assert.equal(targetActor.system.resources.health.value, half ? 26 : 22, "the Action's own damage lands");
  assert.equal(sourceActor.system.resources.health.value, (reactions === 1) ? 20 : 17);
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

test("a reaction's attack meets the Armor Class its target has where it stands", async t => {
  const strike = async environment => {
    const {scene, sourceActor, gm, player, intent} = counterattackFixture(t);
    scene.flags = {wildpath: {environment}};
    const own = sourceActor.getStatistic;
    sourceActor.getStatistic = function(domains, options) {
      return ([domains].flat().includes("defense.ac") && options?.context?.environment?.water) ? runtimeStatistic("defense.ac", 8) : own?.call(this, domains, options);
    };
    const {state} = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
    assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED);
    return sourceActor.system.resources.health.value;
  };
  assert.deepEqual([await strike({}), await strike({water: true})], [17, 20], "15 hits 10, not 18 in the water");
});

test("a reaction's holds get its creature's `dc.escape` too", async t => {
  let child = null;
  const spell = reactionSaveSpell("agility", {effects: [{id: "held", type: "condition", conditionId: "restrained", metadata: {escapeDC: 12}}]});
  const {targetActor, player, intent} = counterattackFixture(t, {holderItems: [spell], queue: [{natural: 18, total: 22}, {natural: 1, total: 1}],
    afterChild: ({state}) => { child = state; }});
  withSaveBonus(targetActor, "dc.escape", 2);
  await player.declareActionIntent(intent);
  assert.equal(child?.mutationPlans.find(entry => entry.type === "conditionEffect")?.metadata.escapeDC, 14);
});

test("a save is known by the damage type its user chose, not the one its Action was written with", async () => {
  const definition = {...fortitudeBlast("agility"), id: "action:motley-breath", damage: [{id: "burst", expression: {type: "constant", value: 10},
    damageType: "acid", provenance: "additional", saveOutcomePolicy: {success: "half", failure: "full"}}],
  configuration: [{id: "kind", type: "damage-type", label: "Kind", required: true, allowedDamageTypes: ["acid", "fire"],
    effects: [{type: "replaceDamageType", componentIds: ["burst"], damageTypeChoiceId: "kind"}]}]};
  const modes = async (against, choices) => {
    const planned = await plannedWithConditions(definition, {...(choices ? {configuration: {choices}} : {}), services: true, prepareTarget: actor => {
      actor.getRollModes = (domains, {context}={}) => ((domains.includes("save") && context.tags.includes(`damage:${against}`)) ? [{mode: "advantage"}] : []);
    }});
    return planned.state.pendingRequests[0]?.payload?.rollRequest?.rollMode;
  };
  assert.deepEqual([await modes("fire", {kind: "fire"}), await modes("acid", {kind: "fire"}), await modes("acid", {kind: "acid"})], ["advantage", "normal", "advantage"]);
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
  assert.equal(second.offers[0].payload.options[0].metadata.slot.resourceId, "spell-slot.1", "for the prompt to name one slot of it");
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

test("a feature's worked-out save DC gets `dc.feature`, and the holds an Action gives `dc.escape` on their escape DC", async () => {
  const snare = (dc, escapeDC, tags=["knack"]) => ({schemaVersion: 1, id: "action:snare", label: "Snare", costs: {allOf: []}, tags,
    targeting: {type: "single", required: true, count: 1}, save: {ability: "agility", dc},
    effects: [{id: "held", type: "condition", conditionId: "restrained", saveOutcomePolicy: "failure", metadata: {escapeDC}}]});
  const dcs = async (definition, bonuses) => {
    const seen = {};
    const {state} = await plannedWithConditions(definition, {saveRoll: {natural: 1, total: 1}, prepareSource: actor => {
      const own = actor.getStatistic;
      actor.getStatistic = function(domain, options) {
        if ( !Object.hasOwn(bonuses, String(domain)) ) return own.call(this, domain, options);
        seen[domain] = options.tags;
        return {totalModifier: bonuses[domain]};
      };
    }});
    return [state.results.saveResolution.results[0].dc.value, state.mutationPlans.find(entry => entry.type === "conditionEffect").metadata.escapeDC, seen];
  };
  const worked = {valueExpression: {type: "constant", value: 13}};
  assert.deepEqual(await dcs(snare(worked, "save"), {"dc.feature": 1, "dc.escape": 2}), [14, 16, {"dc.feature": ["knack"], "dc.escape": ["knack"]}]);
  assert.deepEqual((await dcs(snare({value: 13}, 12), {"dc.feature": 1, "dc.escape": 2})).slice(0, 2), [13, 14], "a fixed save DC stays");
  assert.deepEqual((await dcs(snare(worked, 12, ["spell"]), {"dc.feature": 1})).slice(0, 2), [13, 12], "a spell's own is dc.spell");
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
  await completed({player, gm}, intent);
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
  await completed({player, gm}, intent);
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
  await completed({player, gm}, intent);
  assert.deepEqual(offers.map(offer => offer.payload.candidates[0].actionId), (identifier === "psychic-blade")
    ? ["action:counterattack", "action:rend"] : ["action:counterattack"], "Rend Mind answers only the Psychic Blade's hit");
});

test("Stone's Endurance: as an attack on it hits, 1d12 + its Fortitude modifier comes off that attack's damage", async t => {
  const stone = srdItem("stone-s-endurance-phbsptStonesEndu.json");
  const {targetActor, targetSource, gm, player, offers, intent, holder, gmRollRequests} = counterattackFixture(t, {
    holderItems: [{id: stone._id, type: "action", name: stone.name, system: stone.system}], gmQueue: [{total: 5}]});
  for ( const system of [targetSource, targetActor.system] ) {
    system.abilities = {...(system.abilities ?? {}), fortitude: {value: 14}};
    system.pools = [{id: "stone-s-endurance", value: 2, max: 2}];
  }
  await completed({player, gm}, intent);
  assert.equal(offers.length, 1, "offered to the creature hit");
  assert.ok(gmRollRequests.some(request => request.formula === "1d12+2"), "its modifier is rolled with the die, so the card shows all that comes off");
  assert.equal(targetActor.system.resources.health.value, 29, "6 damage less 3 + 2");
  assert.equal(holder.system.resources.reaction.value, 0);
  assert.equal(holder.system.pools.find(pool => pool.id === "stone-s-endurance").value, 1);
});

test("Superior Hunter's Defense: before damage lands, Resistance to one of its types, for that damage and this turn's later hits", async t => {
  const defense = srdItem("superior-hunter-s-defense-phbrgrSuperiorDe.json");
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
  const slow = srdItem("slow-fall-phbmnkSlowFall00.json");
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
    {"target-token": {target: "target-token", to: 0, amount: 6, actionId: "action:reduce"}}]);
  assert.ok(["melee", "weapon", "hit", "damage:slashing"].every(tag => event.tags.includes(tag)), event.tags.join());
  assert.deepEqual(event.data.damageTypes, ["slashing"]);
});

test("what a reaction took off a hit is dealt back, never more than there was to take", async t => {
  const [reduce, redirect] = reduceAndRedirect(10);
  redirect.system.definition.damage[0].expression = {type: "context", path: "event.data.reducers.{self}.amount"};
  const {sourceActor, gm, player, intent} = counterattackFixture(t, {holderItems: [reduce, redirect]});
  const record = gm.getRecord((await player.declareActionIntent(intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.equal(sourceActor.system.resources.health.value, 14, "of 20: the hit's 6, not the reduction's 10");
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
  // Set to Ask: by default an immune creature is not asked.
  const asked = reduceAndRedirect(amount).map(item => ({...item, flags: {...item.flags, wildpath: {...item.flags?.wildpath, reactionPolicy: "ask"}}}));
  const fixture = counterattackFixture(t, {holderItems: [...asked, rebuke]});
  setup(fixture);
  const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  const event = record.state.metadata.reactionWindows.find(window => window.timing === "after-damage-reduced")?.event;
  assert.deepEqual(event?.data?.reducers?.["target-token"]?.to ?? null, to);
  assert.deepEqual(fixture.offers.map(offer => offer.payload.candidates[0].actionId), ["action:reduce",
    ...((to === 0) ? ["action:redirect"] : []), ...((to === 2) ? ["action:rebuke"] : [])]);
});

test("a damage event carries its attack's kind: Arrow-Catching Shield answers a converted Shortbow's hit, never a melee one", async t => {
  const shield = srdItem("arrow-catching-shield-dmgArrowcatching.json");
  const boss = packed("srd-creatures", "goblin-boss-mmGoblinBoss0000.json");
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
  const plate = srdItem("dwarven-plate-reduce-unwilling-movement-gj4f476ga3f70000.json");
  const gear = {id: "plate-gear", type: "gear", name: "Dwarven Plate", system: {active: true, attunement: ""}};
  const {targetActor, gm, player, offers, intent, holder, action} = counterattackFixture(t, {
    holderItems: [gear, {id: plate._id, type: "action", name: plate.name, system: plate.system, flags: {wildpath: {grantedBy: gear.id}}}]});
  action.system.definition.push = {distance: 10};
  const record = await completed({player, gm}, intent);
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
  const {scene, targetToken} = syntheticRuntimeFixture(t);
  const boon = srdItem("boon-of-fate-phbBoonofFate000.json");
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
  const {scene, targetActor, targetToken} = syntheticRuntimeFixture(t);
  const boon = srdItem("boon-of-fate-phbBoonofFate000.json");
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

  // A foe's roll decided, by a rule for foes alone; nothing for an ally's.
  clear();
  bearerAt("hexer", 6, {tests: ["attack", "save"], pool: "boon-of-fate", side: "foes", fail: true});
  bearerAt("fated", 6, {tests: ["attack"], pool: "boon-of-fate", side: "foes", setNatural: 1});
  assert.deepEqual(offered().options.map(option => [option.fail, option.setNatural, option.succeededOnly, option.label]),
    [[true, undefined, true, "WILDPATH.INSPIRATION.FoeFail:hexer"], [undefined, 1, true, "WILDPATH.INSPIRATION.FoeNatural:fated"]]);
  assert.equal(offered("save").options.length, 1);
  clear();
  bearerAt("hexer", 6, {tests: ["attack"], pool: "boon-of-fate", side: "foes", fail: true}, targetToken.disposition);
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
  // Its card tells players no foe's feature: on a monster's roll by nothing, on a player's as another creature's.
  assert.equal(rerolled[0].told, "WILDPATH.REASONS.Other");
  targetActor.hasPlayerOwner = true;
  assert.equal(offered("attack", {targetToken: victim}).options[0].told, "WILDPATH.REASONS.OtherCreature");
  targetActor.hasPlayerOwner = false;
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
  // What a player's roll says changed it names no other side's feature; the GM's own roll does.
  assert.equal(foe.options[0].name, "Restore Balance");
  targetActor.hasPlayerOwner = true;
  assert.equal(offered().options[0].name, "WILDPATH.REASONS.OtherCreature");
  targetActor.hasPlayerOwner = false;
  // An unidentified Item's by what it is called to players.
  const [ring] = bearers.at(-1).actor.items;
  Object.assign(ring, {type: "gear", _source: {system: {identified: false, unidentified: {name: "Plain Ring"}}}});
  assert.equal(offered().options[0].name, "Plain Ring");
  delete ring._source;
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
  // Its reaction setting: a sheet roll nothing hangs on (`idle`) is asked about only with Ask or Always; Never on none.
  const setTo = (reactionPolicy, idle) => {
    targetActor.items = [{...targetActor.items[0], flags: {wildpath: {rollModeOffer: LUCKY, reactionPolicy}}}];
    return withRollModeOffers(targetToken, game, "save", {chooser: "target-controller", idle})?.options.map(option => option.always ?? false) ?? null;
  };
  assert.deepEqual(["matters", "ask", "always", "never"].map(policy => [setTo(policy, false), setTo(policy, true)]),
    [[[false], null], [[false], [false]], [[true], [true]], [null, null]]);
  // Its quieter ones: saving throws only, and only against the opposite mode (`counters`).
  setTo("saves", false);
  assert.deepEqual([roll("save")?.options.length, roll("attack"), roll("check")], [1, null, null]);
  setTo("disadvantage", false);
  assert.deepEqual(["save", "attack", "check"].map(test => roll(test).options.map(option => option.counters)), [[true], [true], [true]]);
  setTo(undefined, false);
  assert.deepEqual(roll("save").options.map(option => option.counters), [true], "only against the opposite mode until it is set");
  setTo("matters", false);
  bearerAt("lucky-ally", 6, {offer: LUCKY, disposition: targetToken.disposition, statuses: []});
  const foeLucky = bearerAt("lucky-foe", 8, {offer: LUCKY, statuses: []});
  assert.deepEqual(roll("attack", foeLucky).options.map(option => [option.value, option.add]),
    [[`roll-mode-offer:${targetActor.uuid}:lucky:0:advantage`, "advantage"], ["roll-mode-offer:Actor.lucky-foe:rune:1:disadvantage", "disadvantage"]],
    "its own Advantage and the attacked foe's Disadvantage; an ally that is not its target gets none");
  assert.deepEqual(roll("save", foeLucky).options.map(option => option.payerRef), [targetActor.uuid], "targeted: an attack roll only");
  // The same from a TestOffer rule (`before`), on an effect: its own rolls alone without a range or a side, its predicate over the roll.
  clear();
  targetActor.items = [];
  const rules = (id, data, predicate=null) => context => testOffersFromRuleElements([{source: {id, name: "Glow"}, ruleElements: [{schemaVersion: 1, id: "ward",
    type: "TestOffer", data, ...(predicate ? {predicate} : {})}]}], context);
  const values = (test, against, context={}) => (withRollModeOffers(targetToken, game, test, {chooser: "target-controller", targetToken: against, context})
    ?.options ?? []).map(option => option.value);
  targetActor.getTestOffers = rules("glow", {tests: ["save"], before: "advantage", pool: "lucky"}, {equals: {path: "save.ability", value: "wits"}});
  assert.deepEqual(values("save", null, {save: {ability: "wits"}}), [`roll-mode-offer:${targetActor.uuid}:glow.ward:advantage`]);
  assert.deepEqual([values("save", null, {save: {ability: "might"}}), values("check")], [[], []]);
  const near = bearerAt("rule-foe", 8, {offer: [], statuses: []});
  near.actor.getTestOffers = rules("shine", {tests: ["save"], before: "advantage", pool: "lucky"});
  assert.deepEqual(values("save"), [], "another's rolls need a range or a side");
  near.actor.getTestOffers = rules("shine", {tests: ["attack"], before: ["advantage", "disadvantage"], range: 60, side: "foes", reaction: true});
  assert.deepEqual(values("attack"), ["advantage", "disadvantage"].map(mode => `roll-mode-offer:Actor.rule-foe:shine.ward:${mode}`));
  near.actor.getTestOffers = rules("shine", {tests: ["attack"], before: "normal", range: 60, side: "foes", reaction: true});
  assert.deepEqual(values("attack"), ["roll-mode-offer:Actor.rule-foe:shine.ward"], "a cancel");
  // Never asked after the roll too.
  const {withAllyTestOffers, withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  assert.equal(withAllyTestOffers(null, targetToken, {}, game, "attack", {chooser: "target-controller"}), null);
  assert.equal(withTestOffers(null, targetActor, targetActor.system, game, "save", {chooser: "target-controller", context: {save: {ability: "wits"}}}), null);
  delete targetActor.getTestOffers;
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
    actor.items = [{id: "lucky", name: "Lucky", system: {active: true}, flags: {wildpath: {rollModeOffer: LUCKY, ...(reactionPolicy ? {reactionPolicy} : {})}}}];
  };
  let reactionPolicy = null;
  assert.equal((await plannedWithConditions(meleeStrikeDefinition(), {prepareTarget})).state.pendingRequests[0].type, "roll", "not asked until it could cancel something");
  reactionPolicy = "matters";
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
  const boon = srdItem("boon-of-spell-recall-phbBoonofSpellRe.json");
  assert.deepEqual(boon.flags.wildpath.conversion.notes, [], "its Free Cast Roll is automated");
  return {id: "recall", type: "feature", name: boon.name, system: {active: true}, flags: {wildpath: {slotRecall: boon.flags.wildpath.slotRecall}}};
}

test("Boon of Spell Recall: its active feature gives the bearer's Actions its d4 (the pipeline judges which payments roll)", async t => {
  const {sourceActor, game, intent} = syntheticRuntimeFixture(t);
  const recall = spellRecallItem();
  // A Foundry Collection: iterating gives its Items.
  sourceActor.items = new Collection([...sourceActor.items.entries(),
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
  await completed({player, gm}, intent);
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
  const guardian = packed("srd-creatures", "shield-guardian-mmShieldGuardian.json");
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
  const record = await completed(guarded, guarded.intent);
  assert.equal(guarded.offers.length, 1, "offered to the creature beside the target");
  assert.equal(guarded.targetActor.system.resources.health.value, 28, "6 less 4");
  assert.equal(guarded.holder.system.resources.health.value, 20, "its own health untouched");
  // "Not itself" may also be written as `self` equal to false.
  const plain = counterattackFixture(t, {reactor: "bystander", holderItems: [reaction("interception", {reduceDamage: {dice: {type: "constant", value: 4}}, protects: "target"},
    {all: [...near(5), {equals: {path: "toTarget.{self}.self", value: false}}]})]});
  await completed(plain, plain.intent);
  assert.equal(plain.offers.length, 1);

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
  const after = await completed(moved, moved.intent);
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
    setGlobal(t, "game", fixture.game);
    fixture.game.combats = [{started: true, combatants: fixture.scene.tokens.map(token => ({tokenId: token.id, sceneId: fixture.scene.id})), combatant: {actor: fixture.sourceActor},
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
    fixture.sourceActor.items = new Collection([...fixture.sourceActor.items.entries(),
      ["blessing", blessing]]);
    if ( !payable ) fixture.sourceActor.system.resources.action.value = 0;
    setGlobal(t, "game", fixture.game);
    const fight = {started: true, flags: {}, combatants: fixture.scene.tokens.map(token => ({tokenId: token.id, sceneId: fixture.scene.id})), combatant: {actor: fixture.sourceActor},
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
  // Set to Ask, so one its +1 can't turn is offered too.
  const glorious = {id: "glorious", type: "action", name: "Glorious Defense", flags: {wildpath: {reactionPolicy: "ask"}}, system: {active: true,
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
  // The converted feature: its reaction is its own Trigger carrying the Action (no Action Item to use by hand).
  const item = srdItem("superior-hunter-s-prey-");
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
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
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
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const undead = {range: 30, eligible: {equals: {path: "actor.system.details.type", value: "undead"}}};
  const picked = await huntersPreyFixture(t, {others: {prey: 3, other: 4, far: 12}, retarget: undead, types: {other: "undead", far: "undead"}});
  assert.equal(picked.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(picked.record.state.errors).slice(0, 1500));
  assert.deepEqual([picked.offers.length, ...[picked.creatures.prey, picked.creatures.other, picked.creatures.far]
    .map(actor => actor.system.resources.health.value)], [1, 20, 16, 20], "the one Undead within 30 ft takes it, unasked");
  const none = await huntersPreyFixture(t, {retarget: undead, types: {far: "undead"}});
  assert.deepEqual([none.offers.length, none.creatures.prey.system.resources.health.value], [0, 20], "none within 30 ft: not offered");
});

for ( const preyState of ["hidden", "dead"] ) test(`Superior Hunter's Prey: a ${preyState} creature within 30 ft isn't one its die can move to`, async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const {record, creatures} = await huntersPreyFixture(t, {others: {prey: 3, other: 4, far: 12}, preyState});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
  assert.deepEqual([creatures.prey, creatures.other, creatures.far].map(actor => actor.system.resources.health.value), [20, 16, 20],
    "the only other creature in range takes it, unasked");
});

test("Rod of Lordly Might's Drain Life (converted): a reaction to its own hit heals its user half the Necrotic damage of the failed save", async t => {
  const read = name => srdItem(`rod-of-lordly-might-${name}.json`);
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
  await completed(fixture, fixture.intent);
  assert.equal(fixture.offers.length, 1, "offered on its own hit");
  assert.equal(fixture.sourceActor.system.resources.health.value, 18, "its d8 unrolled: 8");
});

test("Superior Hunter's Prey: nothing to use straight from the sheet; its reaction is its feature's own Trigger", async () => {
  const files = readdirSync("packs/_source/srd-items").filter(name => name.startsWith("superior-hunter-s-prey-"));
  assert.equal(files.length, 1, "no Action Item beside the feature");
  const feature = srdItem(files[0]);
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
  if ( targetChoice?.count ) improved.system.ruleElements[0].data.action.targeting = {type: "multiple", required: true, count: targetChoice.count};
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

test("a reaction picks up to `count` creatures in range for its one payment; a pick gone since fails it whole", async t => {
  const targetChoice = {from: "creatures", range: 60, includeSelf: true, count: 2};
  const temp = ({sourceActor, targetActor, creatures}) => [sourceActor, targetActor, creatures.ally, creatures.far].map(actor => actor.system.resources.health.temp ?? 0);
  const two = await potentSpellcastingFixture(t, {targetChoice, choose: ["source-token", "ally-token"]});
  assert.equal(two.record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(two.record.state.errors).slice(0, 1500));
  assert.deepEqual([two.asked.length, two.asked[0].payload.type, two.asked[0].payload.max], [1, "select-many", 2]);
  assert.deepEqual(temp(two), [6, 0, 6, 0]);
  assert.deepEqual(temp(await potentSpellcastingFixture(t, {targetChoice, choose: ["ally-token"]})), [0, 0, 6, 0], "fewer is fine");
  assert.deepEqual(temp(await potentSpellcastingFixture(t, {targetChoice, choose: ["source-token", "target-token", "ally-token"]})), [6, 6, 0, 0], "never more");
  const stale = await potentSpellcastingFixture(t, {targetChoice, choose: (request, scene) => {
    scene.tokens.find(token => token.id === "ally-token").hidden = true;
    return ["source-token", "ally-token"];
  }});
  assert.deepEqual(temp(stale), [0, 0, 0, 0]);
  const paths = (choice, type="multiple") => validateActionDefinition({schemaVersion: 1, id: "action:x", label: "X", targeting: {type, required: true, count: 2},
    range: {type: "special"}, targetChoice: choice}).errors.map(entry => entry.path);
  assert.deepEqual([paths(targetChoice), paths({...targetChoice, count: 1}), paths(targetChoice, "single"), paths({from: "self", count: 2})],
    [[], ["targetChoice.count"], ["targetChoice.count"], ["targetChoice.count"]]);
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
  const hydra = packed("srd-creatures", "hydra-mmHydra000000000.json");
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
  // "answered": the Action its own creature had made (a missed attack made again), at another creature than the missed one.
  const again = {source: attacker, targets: [attacker], actionDefinition: {id: "action:again", uses: [{action: "answered", target: "other"}]},
    sourceEvent: {source: attacker, targets: [ally], data: {action: {id: "spear"}}}};
  assert.deepEqual(usedDefinitionActions(again).map(use => [use.actionId, use.targets.map(target => target.tokenId)]), [["spear", ["orc-token", "ally-token"]]]);
  // Two weapons of one kind share a definition id: the very Item that missed is used.
  const second = {...again, sourceEvent: {...again.sourceEvent, data: {action: {id: "spear", uuid: "Scene.s.Token.orc-token.Actor.orc.Item.second"}}}};
  assert.equal(usedDefinitionActions(second)[0].actionId, "second");
  assert.deepEqual([{...again, sourceEvent: {...again.sourceEvent, source: ally}}, {...again, sourceEvent: null}].map(state => usedDefinitionActions(state)),
    [[], []], "never another's Action, nor without an event");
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
  // Of two who own it, the one whose character it is, though the other is listed first.
  assert.equal(playerOf(users([{id: "other", active: true}, {id: "player", active: true, character: {id: "hilde"}}]),
    {id: "hilde", testUserPermission: () => true}), "player");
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

test("a creature that keeps two concentrations (concentration.max) stamps each cast's effects; one that keeps one stamps nothing", async t => {
  const {targetChoice: _picked, configuration: _asked, ...lethargy} = AFTER_CAST_SAVE.action;
  const run = async limit => {
    const aura = await afterCastFixture(t, {trigger: {kind: "automation", event: "turn.started", around: {radius: 20, affects: "others", on: "others"},
      action: {...lethargy, id: "action:lethargy", effects: [{id: "slowed", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure", concentration: true}]}}});
    if ( limit > 1 ) {
      const read = aura.sourceActor.getStatistic;
      aura.sourceActor.hasModifiers = domains => domains.includes("concentration.max");
      aura.sourceActor.getStatistic = (domain, options) => ((domain === "concentration.max") ? {applied: [{domains: [domain], value: limit - 1}]}
        : read?.call(aura.sourceActor, domain, options) ?? {totalModifier: 0, applied: []});
    }
    await aura.automation.dispatch("turn.started", {actor: aura.targetActor, token: aura.targetToken});
    const {state, options} = aura.completed.at(-1);
    assert.ok(Array.isArray(options.endsConcentration));
    return [state.input.concentrationCast ?? null, state.mutationPlans.find(plan => plan.type === "conditionEffect")?.concentration?.cast ?? null];
  };
  assert.deepEqual(await run(1), [null, null]);
  const [cast, stamped] = await run(2);
  assert.match(cast, /^\d+:./u);
  assert.equal(stamped, cast);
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
  // A cast at a level of its own (a staff's Fireball) is one.
  assert.equal(actionCompletedEvent({state: state({...spell, configuration: [{id: "spell-slot", fromCast: true, options: []}]})}).tags.includes("cast"), true);
  // A follow-up that does not scale has no such choice, only its mark (Dispel Evil and Good's Dismissal).
  assert.equal(actionCompletedEvent({state: state({...spell, metadata: {followUp: true}})}).tags.includes("cast"), false);
  assert.deepEqual(actionCompletedEvent({state: state({id: "action:strike", tags: ["weapon"]})}).tags.filter(tag => ["cast", "slot"].includes(tag)), []);
  // An attack's own words ("after a ranged weapon attack", "after a hit"), but no spell for an item's spell attack.
  const shot = type => actionCompletedEvent({state: {...state({id: "action:shot", attack: {type: "ranged", statistic: type}}),
    results: {attackResolution: {hits: [{outcome: "hit"}]}}}}).tags;
  assert.deepEqual([["ranged", "weapon", "hit"].every(tag => shot("weapon").includes(tag)), shot("spell").includes("spell")], [true, false]);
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
  // "other": a pick that leaves out the creature its Action completed on, so the lone one left is taken unasked.
  const other = await afterCastFixture(t, {definition: usesOthers([{action: "action:zap", target: "other"}]),
    actions: structuredClone(RAYS), prepare: sides()});
  assert.deepEqual([other.asked.some(request => request.payload?.id === "target-choice"), other.far.system.resources.health.value,
    other.targetActor.system.resources.health.value], [false, 13, 29], "the target took its Action's own 1 alone");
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
  setGlobal(t, "fromUuidSync", uuid => ((uuid === sourceActor.uuid) ? sourceActor : null));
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
  setGlobal(t, "fromUuidSync", uuid => (uuid === cleric.uuid ? cleric : null));
  const bonded = {id: "bonded", name: "Bonded", system: {ruleElements: [trigger]}, flags: {wildpath: {conditionEffect: {sourceRef: cleric.uuid}}}};
  const fixture = counterattackFixture(t, {reactor: "bystander", holderItems: []});
  fixture.holder.effects = [bonded];
  fixture.targetActor.effects = [...(fixture.targetActor.effects ?? []), {id: "bonded-too", name: "Bonded", system: {ruleElements: []}}];
  const record = await completed(fixture, fixture.intent);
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

test("the Resistance cantrip: a die off the damage of its type, without asking and once a turn", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const row = srdItem("resistance-phb").system.definition.effects.find(effect => effect.name === "Slashing Protection");
  const run = async (effectRow, used=null) => {
    const fixture = counterattackFixture(t, {holderItems: [], gmQueue: [{natural: 3, total: 3}]});
    const held = {id: "warded", name: effectRow.name, statuses: new Set(), system: {level: 1, ruleElements: effectRow.ruleElements},
      flags: {wildpath: {conditionEffect: {conditionId: "warded", sourceRef: fixture.targetActor.uuid}}}};
    fixture.targetActor.effects = [{...held, toObject: () => structuredClone(held)}];
    if ( used ) fixture.targetActor.flags = {wildpath: {onceUsed: used}};
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    assert.equal(fixture.offers.length, 0, "never asked");
    return [fixture.targetActor.system.resources.health.value, fixture.targetActor.flags?.wildpath?.onceUsed ?? {}];
  };
  const [left, used] = await run(row);
  assert.equal(left, 27, "6 Slashing less the 3 rolled, not halved");
  assert.deepEqual(Object.keys(used), ["resistance-reduction"]);
  assert.equal((await run(row, used))[0], 24, "its next hit this turn lands whole");
  assert.equal((await run(srdItem("resistance-phb").system.definition.effects.find(effect => effect.name === "Fire Protection")))[0], 24, "another type");
});

test("Shield answers a Magic Missile aimed at its creature: every dart's damage gone, and a hit's only its AC", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const free = name => {
    const item = srdItem(name);
    const {configuration: _slot, ...definition} = item.system.definition;
    return {id: item._id, ...item, system: {...item.system, definition}, flags: {}};
  };
  const run = async (decision, darts) => {
    const fixture = counterattackFixture(t, {holderItems: [free("shield-phbspl")], decision, gmQueue: []});
    if ( darts ) {
      const [item] = [...fixture.sourceActor.items.values()];
      item.system.definition = {...free("magic-missile-phb").system.definition, damage: [{id: "damage-1", expression: {type: "constant", value: 4}, damageType: "force", provenance: "spell-base"}]};
      delete item.system.definition.targeting.eligible;
      fixture.intent.targetRefs = Array.from({length: 3}, () => fixture.intent.targetRefs[0]);
    }
    const declared = await fixture.player.declareActionIntent(fixture.intent);
    const record = fixture.gm.getRecord(declared.resolutionId);
    assert.equal(record?.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record?.state.errors ?? declared).slice(0, 1500));
    const [target] = createResolutionCardViewModel(projectResolutionResultForCard(sanitizeResolutionResultForTransport({state: record.state}))).targets;
    return [fixture.offers.length, fixture.targetActor.system.resources.health.value, fixture.targetActor.system.resources.reaction.value,
      target.stopped?.label ?? null];
  };
  assert.deepEqual(await run("use", true), [1, 30, 0, "WILDPATH.CHAT.Outcome.NoDamage"], "asked once, no damage, and the card says so");
  assert.deepEqual(await run("decline", true), [1, 18, 1, null], "three darts of 4");
});

test("a Gray Ooze's Corrosive Form wears the weapon that hit it, unasked; a Pirate Captain's Riposte makes a hit a miss", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const children = [];
  const hit = async (file, name, ac) => {
    const fixture = counterattackFixture(t, {holderItems: [packCreatureItem(file, name)], gmQueue: [], afterChild: event => { children.push(event.state); }});
    fixture.targetActor.system.defenses = {ac: {value: ac}};
    const record = fixture.gm.getRecord((await fixture.player.declareActionIntent(fixture.intent)).resolutionId);
    assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 1500));
    return [fixture.offers.length, fixture.targetActor.system.resources.health.value];
  };
  assert.deepEqual(await hit("gray-ooze-mmGrayOoze000000", "Corrosive Form", 10), [0, 24]);
  assert.deepEqual(children[0].results.itemOutcomes.map(row => [row.outcome, row.target.id, row.wear]),
    [["wear", "token:scene-models.source-token", {weapon: 5, struck: true}]]);
  assert.ok(children[0].sourceEvent.tags.includes("item:action:runtime-melee-strike"), "and knows which weapon");
  // Its attack totals 22.
  assert.deepEqual(await hit("pirate-captain-mmPirateCaptain0", "Riposte", 20), [1, 30], "3 more AC makes it miss");
  assert.deepEqual(await hit("pirate-captain-mmPirateCaptain0", "Riposte", 19), [0, 24], "22 less 3 still hits AC 19: not asked");
});
