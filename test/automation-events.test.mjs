import {test} from "node:test";
import assert from "node:assert/strict";
import {
  AUTOMATION_CODES,
  AUTOMATION_EVENT_PHASES,
  AUTOMATION_EVENT_TYPES,
  collectReactionWindows,
  collectTriggeredAutomations,
  createAutomationEvent,
  createReactionTrigger,
  createTriggerDefinition,
  matchAutomationEvent
} from "../module/helpers/automation-events.mjs";
import {createBuiltinEconomyResource, economyResourcesFromActorResources} from "../module/helpers/action-economy.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {automationTriggers, createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {endEffectsOnTargets} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

/** The automation of the client whose user is `gm` (the active GM is "gm"), and the `intents` it resolved, each completed at once. */
function dispatcher(gm, {game={}, fromUuid}={}) {
  const intents = [];
  const resolveAction = async ({intent, action, sourceEvent}) => { intents.push({intent, action, sourceEvent}); return {ok: true}; };
  const coordinator = {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed"}}); return {ok: true}; }};
  return {intents, automation: createFoundryAutomationDispatcher({game: {user: {id: gm}, users: {activeGM: {id: "gm"}}, ...game}, coordinator,
    resolveAction, logger: {warn() {}}, fromUuid})};
}

test("automation events normalize source, targets, tags, and payload without mutating inputs", () => {
  const data = {attack: {total: 18}};
  const event = createAutomationEvent({
    id: "hit-1",
    type: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: {actorId: "attacker", tokenId: "token-a"},
    targets: [{actorId: "defender", tokenId: "token-d", tags: ["hostile"]}],
    tags: ["melee", "melee"],
    data
  });

  data.attack.total = 1;
  assert.equal(event.actorId, "attacker");
  assert.equal(event.source.ref, "token:token-a");
  assert.equal(event.source.tokenId, "token-a");
  assert.equal(event.targets[0].ref, "token:token-d");
  assert.deepEqual(event.targets.map(target => target.actorId), ["defender"]);
  assert.deepEqual(event.tags, ["melee"]);
  assert.equal(event.data.attack.total, 18);
});

test("automation events accept opaque string references", () => {
  const event = createAutomationEvent({
    type: AUTOMATION_EVENT_TYPES.TURN_STARTED,
    source: "actor:actor-a",
    targets: ["token:scene-a.token-b"]
  });

  assert.equal(event.actorId, "actor-a");
  assert.equal(event.source.ref, "actor:actor-a");
  assert.equal(event.targets[0].ref, "token:scene-a.token-b");
  assert.equal(event.targets[0].tokenId, "token-b");
});

test("trigger collection matches event type, phase, target, tags, and predicate", () => {
  const event = createAutomationEvent({
    id: "damage-1",
    type: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED,
    phase: AUTOMATION_EVENT_PHASES.AFTER,
    source: {actorId: "attacker"},
    targets: [{actorId: "defender"}],
    tags: ["fire", "spell"],
    data: {damage: {type: "fire", amount: 12}}
  });
  const triggers = [
    createTriggerDefinition({
      id: "fire-shield",
      event: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED,
      match: {phase: AUTOMATION_EVENT_PHASES.AFTER, targetActorId: "defender", tagsAny: ["fire"]},
      predicate: {equals: {path: "event.data.damage.type", value: "fire"}},
      priority: 20,
      payload: {effect: "retaliate"}
    }),
    createTriggerDefinition({
      id: "cold-shield",
      event: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED,
      match: {tagsAny: ["cold"]},
      priority: 10
    })
  ];
  const result = collectTriggeredAutomations({triggers, event});

  assert.deepEqual(result.matches.map(match => match.triggerId), ["fire-shield"]);
  assert.equal(result.matches[0].payload.effect, "retaliate");
  assert.equal(result.rejected[0].code, AUTOMATION_CODES.TAG_MISMATCH);
});

test("trigger ordering is deterministic and a used one-shot trigger is not collected again", () => {
  const event = createAutomationEvent({id: "turn-start", type: AUTOMATION_EVENT_TYPES.TURN_STARTED});
  const triggers = [
    createTriggerDefinition({id: "later", event: AUTOMATION_EVENT_TYPES.TURN_STARTED, priority: 50}),
    createTriggerDefinition({id: "once", event: AUTOMATION_EVENT_TYPES.TURN_STARTED, priority: 10, once: true})
  ];
  const first = collectTriggeredAutomations({event, triggers});
  const result = collectTriggeredAutomations({event, triggers, usedTriggerIds: ["once"]});

  assert.deepEqual(first.matches.map(match => match.triggerId), ["once", "later"]);
  assert.deepEqual(result.matches.map(match => match.triggerId), ["later"]);
  assert.equal(result.rejected.find(rejection => rejection.triggerId === "once").code, AUTOMATION_CODES.ALREADY_USED);
});

test("event matcher reports specific mismatch codes", () => {
  const event = createAutomationEvent({
    type: AUTOMATION_EVENT_TYPES.ATTACK_MISS,
    phase: AUTOMATION_EVENT_PHASES.AFTER,
    source: {actorId: "attacker"},
    targets: [{actorId: "defender"}],
    tags: ["ranged"]
  });

  assert.equal(matchAutomationEvent({type: AUTOMATION_EVENT_TYPES.ATTACK_HIT}, event).code, AUTOMATION_CODES.TYPE_MISMATCH);
  assert.equal(matchAutomationEvent({phase: AUTOMATION_EVENT_PHASES.BEFORE}, event).code, AUTOMATION_CODES.PHASE_MISMATCH);
  assert.equal(matchAutomationEvent({sourceActorId: "other"}, event).code, AUTOMATION_CODES.SOURCE_MISMATCH);
  assert.equal(matchAutomationEvent({targetActorIdsAll: ["defender", "other"]}, event).code, AUTOMATION_CODES.TARGET_MISMATCH);
  assert.equal(matchAutomationEvent({notTagsAny: ["ranged"]}, event).code, AUTOMATION_CODES.TAG_MISMATCH);
  const own = createAutomationEvent({type: AUTOMATION_EVENT_TYPES.ACTION_DECLARED, phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: {actorId: "mage", tokenId: "mage-token"}, tags: ["spell"]});
  assert.equal(matchAutomationEvent({notSourceTokenId: "mage-token"}, own).code, AUTOMATION_CODES.SOURCE_MISMATCH, "not its own spell");
  assert.equal(matchAutomationEvent({notSourceTokenId: "other-token", tagsAny: ["spell"]}, own).ok, true);
});

test("reaction windows use reaction resources without committing payment", () => {
  const event = createAutomationEvent({
    id: "incoming-hit",
    type: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: {actorId: "attacker"},
    targets: [{actorId: "defender"}],
    tags: ["weapon-attack"]
  });
  const resources = [createBuiltinEconomyResource("economy.reaction", {current: 1, maximum: 1})];
  const trigger = createReactionTrigger({
    id: "shield",
    event: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT, targetActorId: "defender"},
    actorId: "defender",
    actionId: "spell.shield",
    priority: 5
  });
  const result = collectReactionWindows({
    triggers: [trigger],
    event,
    resourcesByActor: {defender: resources}
  });

  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].actorId, "defender");
  assert.equal(result.windows[0].actionId, "spell.shield");
  assert.equal(result.windows[0].selectedPaymentOption.resources[0].resourceId, "economy.reaction");
  assert.equal(resources[0].current, 1);
});

test("spent reactions are rejected as unavailable reaction windows", () => {
  const event = createAutomationEvent({
    type: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    targets: [{actorId: "defender"}]
  });
  const trigger = createReactionTrigger({
    id: "shield",
    event: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT, targetActorId: "defender"},
    actorId: "defender"
  });
  const result = collectReactionWindows({
    triggers: [trigger],
    event,
    resourcesByActor: {
      defender: [createBuiltinEconomyResource("economy.reaction", {current: 0, maximum: 1})]
    }
  });

  assert.equal(result.windows.length, 0);
  assert.equal(result.rejected.find(rejection => rejection.triggerId === "shield").code, AUTOMATION_CODES.REACTION_UNAVAILABLE);
});

test("Persistent Rage: its Trigger answers initiative while Rage is spent and its own use is left", () => {
  const feature = srdItem("persistent-rage-phbbrbPersistent");
  const actorWith = (rage, own) => ({id: "barb", items: [{id: feature._id, type: "feature", name: feature.name, system: feature.system}],
    effects: [], system: {pools: [{id: "rage", value: rage, max: 5}, {id: "persistent-rage", value: own, max: 1}]}});
  const event = {type: "initiative.rolled"};
  const [trigger] = automationTriggers(actorWith(0, 1), event);
  assert.ok(trigger, "offered with Rage spent");
  assert.deepEqual(trigger.definition.restores.map(entry => entry.resourceId), ["rage"]);
  assert.equal(automationTriggers(actorWith(5, 1), event).length, 0, "Rage full");
  assert.equal(automationTriggers(actorWith(0, 0), event).length, 0, "already used this Long Rest");
  // "You can": its creature chooses; "Not now" leaves Rage and its own use untouched.
  const effective = use => resolveActionConfiguration({definition: trigger.definition, actorSystem: actorWith(0, 1).system,
    choices: {use}}).configuration.effectiveDefinition;
  assert.deepEqual([effective("use").restores.length > 0, effective("decline").restores ?? [], effective("decline").costs.allOf], [true, [], []]);
  const asked = ({id, flags}) => automationTriggers({...actorWith(0, 1), items: [{id, type: "feature", name: feature.name,
    system: feature.system, flags}]}, event)[0].policy;
  assert.deepEqual([asked({id: "a"}), asked({id: "b", flags: {wildpath: {reactionPolicy: "always"}}})], ["matters", "always"],
    "its Item's reaction setting answers it (When it matters by default, which asks here)");
});

test("Survivor's Heroic Rally answers its turn's start while Bloodied and above 0 Hit Points", () => {
  const feature = srdItem("survivor-phbftrSurvivor00");
  const actorAt = value => ({id: "f", items: [{id: feature._id, type: "feature", name: feature.name, system: feature.system}], effects: [],
    system: {resources: {health: {value, max: 40}}, pools: []}});
  const event = {type: "turn.started"};
  assert.equal(automationTriggers(actorAt(15), event).length, 1);
  assert.equal(automationTriggers(actorAt(30), event).length, 0, "not Bloodied");
  assert.equal(automationTriggers(actorAt(0), event).length, 0, "at 0 Hit Points");
});

test("Tireless: a Short Rest's rest.completed takes one Exhaustion level off; a Long Rest's does not", () => {
  const item = srdItem("tireless-temporary-hit-points-phbrgrTireless00");
  const actor = {id: "ranger", items: [{id: item._id, type: "action", name: item.name, system: item.system}], effects: [], system: {pools: []}};
  const [trigger] = automationTriggers(actor, {type: "rest.completed", data: {restType: "shortRest"}});
  assert.deepEqual(trigger?.definition.effects, [{id: "effect-1", type: "condition", conditionId: "exhaustion", levels: -1}]);
  assert.equal(automationTriggers(actor, {type: "rest.completed", data: {restType: "longRest"}}).length, 0);
});

test("a reaction whose required resource choice it can't pay (Eldritch Smite with no Pact Magic slot) is not offered", () => {
  const smite = srdItem("eldritch-smite-phbinvEldritchSm").system.definition;
  const event = createAutomationEvent({type: AUTOMATION_EVENT_TYPES.ATTACK_HIT, phase: AUTOMATION_EVENT_PHASES.INTERRUPT,
    source: {actorId: "warlock"}, targets: [{actorId: "orc"}]});
  const trigger = createReactionTrigger({id: "smite", event: AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    match: {phase: AUTOMATION_EVENT_PHASES.INTERRUPT}, actorId: "warlock", action: smite, cost: smite.costs});
  const offered = slots => collectReactionWindows({triggers: [trigger], event, resourcesByActor: {warlock: economyResourcesFromActorResources({
    resources: {reaction: {value: 1, max: 1}}, classes: [{id: "warlock", level: 5, spellcasting: {progression: "pact"}}],
    pools: [{id: "spell-slot.pact", value: slots, max: 2}]})}});
  assert.equal(offered(1).windows.length, 1, "a slot left");
  const none = offered(0);
  assert.deepEqual([none.windows.length, none.rejected[0].code], [0, AUTOMATION_CODES.REACTION_UNAVAILABLE], "none left");
});

test("atMost: the number at a path is at most a value; missing is not", () => {
  const near = {atMost: {path: "event.data.relations.me.distance", value: 5}};
  assert.equal(evaluatePredicate(near, {event: {data: {relations: {me: {distance: 5}}}}}).ok, true);
  assert.equal(evaluatePredicate(near, {event: {data: {relations: {me: {distance: 10}}}}}).ok, false);
  assert.equal(evaluatePredicate(near, {event: {data: {}}}).ok, false);
  assert.equal(evaluatePredicate({atMost: {path: "x"}}, {}).code, "INVALID_PREDICATE");
});

test("gear going on or attuned to runs only its own Triggers, on the active GM, and not an import written over it", async () => {
  const gear = id => ({id, name: id, type: "gear", system: {active: true, ruleElements: ["gear.equipped", "gear.attuned"].map(event => ({schemaVersion: 1,
    id: event, type: "Trigger", data: {event, action: {id: `action:${event}`, label: event, range: {type: "self"}, targeting: {type: "self"}, costs: {allOf: []}}}}))}});
  const [crown, ring] = [gear("crown"), gear("ring")];
  const actor = {id: "pc", uuid: "Actor.pc", documentName: "Actor", items: [crown, ring], effects: [], statuses: new Set(), getActiveTokens: () => [], getDependentTokens: () => []};
  crown.parent = ring.parent = actor;
  const ran = async (changed, options, user="gm") => {
    const {intents, automation} = dispatcher(user);
    await automation.onGearChanged(crown, changed, options);
    return intents.map(({action}) => action.id);
  };
  assert.deepEqual([await ran({system: {active: true}}), await ran({system: {attunement: "attuned"}}, {}), await ran({system: {active: false}}), await ran({name: "x"}),
    await ran({system: {attunement: "required"}}), await ran({system: {active: true}}, {}, "player"), await ran({system: {active: true, attunement: "attuned"}}, {diff: false, recursive: false})],
    [["action:gear.equipped"], ["action:gear.attuned"], [], [], [], [], []]);
  // "Only the first time": its counter is stored by the client that put the gear on, after this one hears of it.
  let stored = false;
  Object.assign(actor, {toObject: () => ({system: {pools: stored ? ["first"] : []}}), grantedPoolsMissing: pools => (pools.length ? [] : ["first"])});
  const {intents, automation} = dispatcher("gm");
  const worn = automation.onGearChanged(crown, {system: {active: true}});
  await Promise.resolve();
  assert.equal(intents.length, 0, "not before its counter is stored");
  stored = true;
  await worn;
  assert.equal(intents.length, 1);
});

test("an effect that ends runs only its own effect.ended Triggers, on the active GM, but not when rolled back (Haste)", async () => {
  const haste = srdItem("haste-cast-phbsplHaste00000");
  const hasted = haste.system.definition.effects[0];
  const effect = id => ({id, type: "effect", name: hasted.name, disabled: false, system: {ruleElements: structuredClone(hasted.ruleElements)}});
  const ended = effect("hasted-a");
  const actor = {id: "pc", uuid: "Actor.pc", documentName: "Actor", items: [], effects: [effect("hasted-b")], statuses: new Set(),
    getActiveTokens: () => [], getDependentTokens: () => [{id: "token-pc", parent: {id: "scene"}}]};
  ended.parent = actor;
  const event = {type: "effect.ended"};
  const [own, ...others] = automationTriggers(actor, event, {}, [ended]);
  assert.deepEqual([own.id, others.length], ["automation:pc:hasted-a:effect-ended", 0], "never another effect's");
  assert.deepEqual(own.definition.effects.map(entry => entry.conditionId ?? entry.name), ["incapacitated", "Lethargy"]);
  assert.equal(automationTriggers(actor, {type: "turn.ended"}, {}, [ended]).length, 0);

  const {intents, automation} = dispatcher("gm");
  assert.equal((await automation.onEffectDeleted(ended, {})).length, 1);
  assert.deepEqual([intents[0].action.id, intents[0].intent.actorRef, intents[0].intent.targetRefs],
    ["action:haste-ended", "Actor.pc", [{actorRef: "Actor.pc", tokenId: "token-pc", sceneId: "scene"}]], "on its creature, as its own Action, on a Scene the GM is not viewing");
  assert.deepEqual(await automation.onEffectDeleted(ended, {wildpath: {ended: false}}), [], "a rollback or replacement is no ending");
  assert.deepEqual(await automation.onEffectDeleted(ended, {wildpath: {endsAfterCommit: true}}, "gm"), [],
    "its own transaction's deletion waits for the commit");
  assert.equal((await automation.onEffectDeleted(ended, {wildpath: {endsAfterCommit: true}}, "player")).length, 1,
    "another client's transaction (a rest) runs it as it lands, as before");
  intents.length = 1;
  const plain = {...effect("plain"), parent: actor, system: {ruleElements: hasted.ruleElements.filter(rule => rule.type !== "Trigger")}};
  assert.deepEqual(await automation.onEffectDeleted(plain, {}), [], "an effect with no effect.ended Trigger");
  assert.equal(intents.length, 1);
  const player = dispatcher("player");
  assert.deepEqual(await player.automation.onEffectDeleted(ended, {}), [], "only the active GM runs it");
  assert.equal(player.intents.length, 0);
});

test("endsEffect: an effect's Trigger deletes its effect before its Action runs; an entry listed before the deletion runs nothing; an Item's deletes nothing", async () => {
  const burning = id => ({id, type: "Trigger", data: {event: "damage.taken", endsEffect: true,
    predicate: {equals: {path: "event.data.damageTaken.fire", value: true}},
    action: {id: `action:${id}`, label: id, costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"}}}});
  // Two Triggers on one effect: the second is listed with the first, before the first deletes their effect.
  const oiled = {id: "oiled", type: "effect", name: "Oiled", disabled: false, system: {ruleElements: [burning("first"), burning("second")]}};
  const charm = {id: "charm", type: "feature", name: "Charm", system: {ruleElements: [burning("item")]}};
  const deleted = [];
  const actor = {id: "pc", uuid: "Actor.pc", documentName: "Actor", items: [charm], effects: [oiled], statuses: new Set(),
    getActiveTokens: () => [], getDependentTokens: () => [],
    deleteEmbeddedDocuments: async (type, ids) => { deleted.push([type, ...ids]); actor.effects = actor.effects.filter(effect => !ids.includes(effect.id)); }};
  const intents = [];
  const resolveAction = async ({action}) => { intents.push(action.id); return {ok: true}; };
  const coordinator = {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed"}}); return {ok: true}; }};
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, coordinator,
    resolveAction, logger: {warn() {}}});
  await automation.dispatch("damage.taken", {actor, data: {damageTaken: {fire: true}}});
  assert.deepEqual(intents, ["action:item", "action:first"], "the Item's runs; the effect's first runs once, its second finds it gone");
  assert.deepEqual(deleted, [["ActiveEffect", "oiled"]], "only the effect is deleted, once");
  intents.length = 0;
  await automation.dispatch("damage.taken", {actor, data: {damageTaken: {fire: true}}});
  assert.deepEqual([intents, deleted.length], [["action:item"], 1], "the Item's still answers, deleting nothing");
});

test("endsEffect ends its effect as its event comes, though its Action reaches nobody or can't be paid; an interval's only once it is over", async () => {
  const run = async (data, {event="damage.taken", payload={}, flags={}, more=[]}={}) => {
    const mark = {id: "mark", type: "effect", name: "Mark", disabled: false, flags, system: {ruleElements: [{id: "once", type: "Trigger",
      data: {event, endsEffect: true, action: {id: "action:once", label: "Once", costs: {allOf: []}, targeting: {type: "self"}}, ...data}}, ...more]},
      update: async changes => { assert.ok(actor.effects.includes(mark), "a deleted effect is never written"); updates.push(changes); }};
    const intents = [], updates = [];
    const actor = {id: "pc", uuid: "Actor.pc", documentName: "Actor", items: [], effects: [mark], statuses: new Set(),
      system: {resources: {}, pools: []}, toObject: () => ({system: {resources: {}, pools: []}}),
      getActiveTokens: () => [], getDependentTokens: () => [],
      deleteEmbeddedDocuments: async (_type, ids) => { actor.effects = actor.effects.filter(effect => !ids.includes(effect.id)); }};
    const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}},
      coordinator: {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed"}}); return {ok: true}; }},
      resolveAction: async ({action}) => { intents.push(action.id); return {ok: true}; }, logger: {warn() {}}});
    await automation.dispatch(event, {actor, data: payload});
    return [actor.effects.length, intents.length, updates.length];
  };
  assert.deepEqual(await run({}), [0, 1, 0]);
  assert.deepEqual(await run({around: {radius: 5}}), [0, 0, 0], "nobody around it");
  assert.deepEqual(await run({action: {id: "action:once", label: "Once", costs: {allOf: [{capability: "charges", amount: 1}]}, targeting: {type: "self"}}}),
    [0, 0, 0], "it can't pay");
  const action = {id: "action:once", label: "Once", costs: {allOf: []}, targeting: {type: "self"}};
  assert.deepEqual(await run({around: {radius: 5}}, {more: [{id: "else", type: "Trigger", data: {event: "damage.taken", endsEffect: true, action}}]}),
    [0, 1, 0], "its other Trigger still answers the event when the first reached nobody");
  assert.deepEqual(await run({}, {more: [{id: "else", type: "Trigger", data: {event: "damage.taken", endsEffect: true, action}}]}), [0, 1, 0], "but only one runs");
  const minute = {event: "time.elapsed"};
  assert.deepEqual(await run({every: {value: 1, units: "minutes"}}, {...minute, payload: {seconds: 30}}), [1, 0, 1], "half its interval is counted");
  assert.deepEqual(await run({every: {value: 1, units: "minutes"}}, {...minute, payload: {seconds: 200}}), [0, 1, 0], "its interval ends it, once");
});

test("a status newly gained runs its creature's effect.applied Triggers matching it, on the active GM (Prone Deficiency)", async () => {
  // Hand-written: a trait answering Prone (the converter's conditionGainedRoll shape, without its draw).
  const trait = {id: "trait", type: "feature", name: "Topple Weakness", system: {ruleElements: [{type: "Trigger", data: {kind: "automation",
    event: "effect.applied", match: {tagsAny: ["status:prone"]}, action: {id: "action:topple", label: "Topple", costs: {allOf: []},
      targeting: {type: "self"}, effects: [{id: "incapacitated", type: "condition", conditionId: "incapacitated"}]}}}]}};
  const actor = {id: "npc", uuid: "Actor.npc", documentName: "Actor", items: [trait], effects: [], statuses: new Set(),
    getActiveTokens: () => [], getDependentTokens: () => [{id: "token-npc", parent: {id: "scene"}}]};
  const status = (id, statuses, extra={}) => ({id, statuses: new Set(statuses), disabled: false, parent: actor, ...extra});
  const {intents, automation} = dispatcher("gm");
  const prone = status("prone-a", ["prone"]);
  actor.effects = [prone];
  assert.equal((await automation.onEffectCreated(prone, {})).length, 1);
  assert.deepEqual([intents[0].action.id, intents[0].intent.actorRef], ["action:topple", "Actor.npc"], "its own Action, on its creature");
  // Unconscious brings Prone with it: one effect, two statuses, both newly gained.
  const unconscious = status("unconscious", ["unconscious", "prone"]);
  actor.effects = [unconscious];
  assert.equal((await automation.onEffectCreated(unconscious, {})).length, 1);
  intents.length = 0;
  const second = status("prone-b", ["prone"]);
  actor.effects = [prone, second];
  assert.deepEqual(await automation.onEffectCreated(second, {}), [], "a second source's Prone is no new status (Q19)");
  actor.effects = [{...prone, disabled: true}, second];
  assert.equal((await automation.onEffectCreated(second, {})).length, 1, "a disabled effect's status was not had");
  intents.length = 0;
  actor.effects = [second];
  assert.deepEqual(await automation.onEffectCreated(second, {wildpath: {rollback: true}}), [], "a rollback's restore is no new effect");
  assert.deepEqual(await automation.onEffectCreated(second, {wildpath: {applied: false}}), [], "a ridden creature's condition moved to its body");
  assert.deepEqual(await automation.onEffectCreated({...second, isSuppressed: true}, {}), [], "a suppressed (immune) Prone gives no status");
  actor.effects = [{...prone, isSuppressed: true}, second];
  assert.equal((await automation.onEffectCreated(second, {})).length, 1, "a suppressed effect's status was not had");
  intents.length = 0;
  actor.effects = [second];
  const blinded = status("blinded", ["blinded"]);
  actor.effects = [blinded];
  assert.deepEqual(await automation.onEffectCreated(blinded, {}), [], "another status does not match");
  assert.deepEqual(await automation.onEffectCreated(status("off", ["prone"], {disabled: true}), {}), [], "a disabled effect");
  assert.deepEqual(await automation.onEffectCreated(status("item", ["prone"], {parent: trait}), {}), [], "an Item's own effect");
  assert.equal(intents.length, 0);
  const player = dispatcher("player");
  actor.effects = [prone];
  assert.deepEqual(await player.automation.onEffectCreated(prone, {}), [], "only the active GM runs it");
  assert.equal(player.intents.length, 0);
});

test("an Item's enchantment that ends runs its effect.ended Triggers on its creator, not on the creature holding the Item", async () => {
  // Hand-written: a binding whose ending ends a status on its creator (a soul vessel broken).
  const ending = {type: "Trigger", data: {event: "effect.ended", action: {id: "action:vessel-lost", label: "Vessel Lost",
    costs: {allOf: []}, targeting: {type: "self"}, ends: {statuses: ["vessel"]}}}};
  const creature = (id, tokenId) => ({id, uuid: `Actor.${id}`, documentName: "Actor", items: [], effects: [], statuses: new Set(),
    getActiveTokens: () => [], getDependentTokens: () => [{id: tokenId, parent: {id: "scene"}}]});
  const wizard = creature("wizard", "token-wizard");
  const holder = creature("fighter", "token-fighter");
  const gem = {id: "gem", documentName: "Item", parent: holder};
  const binding = (flags, ruleElements=[ending], parent=gem) => ({id: "binding", type: "effect", name: "Vessel", disabled: false, parent,
    flags: {wildpath: flags}, system: {ruleElements}});
  const enchanted = binding({enchantment: {key: "vessel", creatorRef: "Actor.wizard", at: 7}});
  const run = (gm, found={"Actor.wizard": wizard}, actors=[]) => {
    const looked = [];
    return {looked, ...dispatcher(gm, {game: {actors, scenes: []}, fromUuid: uuid => { looked.push(uuid); return found[uuid] ?? null; }})};
  };
  const {intents, looked, automation} = run("gm");
  assert.equal((await automation.onEffectDeleted(enchanted, {})).length, 1);
  assert.deepEqual([intents[0].action.id, intents[0].intent.actorRef, intents[0].intent.targetRefs],
    ["action:vessel-lost", "Actor.wizard", [{actorRef: "Actor.wizard", tokenId: "token-wizard", sceneId: "scene"}]], "on its creator");
  assert.deepEqual(await automation.onEffectDeleted(enchanted, {wildpath: {ended: false}}), [], "a hand-over or replacement is no ending");
  assert.deepEqual(await automation.onEffectDeleted(binding({}), {}), [], "an Item's own effect, naming no creator, runs nothing");
  assert.deepEqual(await automation.onEffectDeleted(binding({enchantment: {key: "vessel", creatorRef: "Actor.wizard"}}, []), {}), [],
    "a binding with no effect.ended Trigger");
  assert.deepEqual(await automation.onEffectDeleted(binding(enchanted.flags.wildpath, [ending], {id: "gem", documentName: "Item", parent: null}), {}), [],
    "a copy in the Items sidebar or a compendium is no binding on a creature");
  assert.deepEqual([intents.length, looked], [1, ["Actor.wizard"]], "its creator looked up only for the one that ran");
  // A copy left on another creature (dropped by a user not owning the first): the same key, creator and making.
  const copyOn = (at) => ({items: [{id: "gem", effects: [{flags: {wildpath: {enchantment: {key: "vessel", creatorRef: "Actor.wizard", at}}}}]}]});
  assert.deepEqual(await run("gm", undefined, [copyOn(7)]).automation.onEffectDeleted(enchanted, {}), [], "a duplicate going");
  assert.equal((await run("gm", undefined, [copyOn(9)]).automation.onEffectDeleted(enchanted, {})).length, 1,
    "another binding of the creator's with that key is no copy");
  const gone = run("gm", {});
  assert.deepEqual(await gone.automation.onEffectDeleted(enchanted, {}), [], "a creator that is gone");
  const player = run("player");
  assert.deepEqual(await player.automation.onEffectDeleted(enchanted, {}), [], "only the active GM runs it");
  assert.deepEqual([player.intents.length, player.looked], [0, []]);
});

test("Magic Jar's vessel ending releases only its caster's container: the converted Trigger on its self target, on the active GM", async () => {
  const jar = srdItem("magic-jar-cast-and-transfer-soul-phbsplMagicJar00");
  const vessel = jar.system.definition.effects.find(effect => effect.statuses?.includes("magic-jar-vessel"));
  const scene = {id: "scene", tokens: new Map()};
  const caster = {id: "wizard", uuid: "Actor.wizard", documentName: "Actor", items: [], effects: [], statuses: new Set(),
    getActiveTokens: () => [], getDependentTokens: () => [token]};
  const token = {id: "token-wizard", parent: scene, actor: caster, actorLink: true};
  scene.tokens.set(token.id, token);
  const ended = {id: "vessel", type: "effect", name: vessel.name, disabled: false, statuses: new Set(vessel.statuses), parent: caster,
    system: {ruleElements: structuredClone(vessel.ruleElements)}};
  const unbound = [];
  const binding = (id, creatorRef) => ({id, flags: {wildpath: {enchantment: {key: "magic-jar", creatorRef, at: 1}}}, async delete() { unbound.push(id); }});
  const holder = {id: "fighter", items: [{id: "gem", effects: [binding("jar", "Actor.wizard"), binding("other-jar", "Actor.sorcerer")]}]};
  const player = dispatcher("gm2", {game: {actors: [holder], scenes: []}});
  assert.deepEqual(await player.automation.onEffectDeleted(ended, {}), [], "a client not the active GM runs nothing");
  assert.equal(player.intents.length, 0);
  const {intents, automation} = dispatcher("gm", {game: {actors: [holder], scenes: []}});
  await automation.onEffectDeleted(ended, {});
  // Not possessing a body, so only the release runs (its soul-returns and body-too-far need its possessing status).
  assert.deepEqual(intents.map(({action}) => action.id), ["action:srd-magic-jar-cast-and-transfer-soul:container-released"]);
  const [{intent, action}] = intents;
  assert.deepEqual(intent.targetRefs, [{actorRef: "Actor.wizard", tokenId: "token-wizard", sceneId: "scene"}]);
  // The runtime's state for that intent: its source the caster's Token, its target the dispatcher's self.
  const previous = globalThis.ChatMessage;
  globalThis.ChatMessage = {create: async data => data};
  try {
    await endEffectsOnTargets({state: {actionDefinition: action.system.definition, source: {tokenRef: "Scene.scene.Token.token-wizard"}, targets: intent.targetRefs}},
      {fromUuid: uuid => ((uuid === "Scene.scene.Token.token-wizard") ? token : null), game: {actors: [holder], scenes: []}});
  } finally {
    globalThis.ChatMessage = previous;
  }
  assert.deepEqual(unbound, ["jar"], "its caster's binding ends; another caster's stays");
});

test("Heroic Warrior gives Heroic Inspiration at its turn's start only when it has none", () => {
  const feature = srdItem("heroic-warrior-phb");
  const at = value => automationTriggers({id: "f", items: [{id: feature._id, type: "feature", name: feature.name, system: feature.system}], effects: [],
    system: {pools: [{id: "heroic-inspiration", value, max: 1}]}}, {type: "turn.started"});
  assert.deepEqual([at(0)[0]?.definition.restores, at(1).length], [[{resourceId: "heroic-inspiration", amount: 1}], 0]);
});

test("a Trigger's own predicate reads its event's tags, as its match does", () => {
  const actor = {id: "pc", system: {}, effects: [], items: [{id: "urn", type: "gear", name: "Urn", system: {active: true, ruleElements: [{schemaVersion: 1, id: "fall",
    type: "Trigger", data: {event: "summon.ended", triggerPredicate: {tagsAny: ["shadow"]}, action: {id: "action:fall", label: "Fall", targeting: {type: "self"}}}}]}}]};
  const answers = tags => automationTriggers(actor, createAutomationEvent({type: "summon.ended", actorId: "pc", tags})).length;
  assert.deepEqual([answers(["shadow"]), answers(["wolf"])], [1, 0]);
});

test("a turn's end reads what its creature did in the turn that ended, though the combat has passed on", async () => {
  const actor = {id: "a", uuid: "Actor.a", effects: [], flags: {wildpath: {attackTurn: "fight:2:1"}}, items: [{id: "gloves", type: "gear", name: "Gloves",
    system: {active: true, ruleElements: [{id: "idle", type: "Trigger", data: {event: "turn.ended", action: {id: "idle", costs: {}},
      triggerPredicate: {all: ["attackedThisTurn", "startedThisTurn.rage"].map(path => ({not: {equals: {path, value: true}}}))}}}]}}]};
  const combat = {id: "fight", started: true, round: 3, turn: 0, combatants: [{actor, actorId: "a"}]};
  const {automation, intents} = dispatcher("gm", {game: {combat, combats: [combat]}});
  const endTurn = async round => { intents.length = 0; await automation.dispatch("turn.ended", {actor, data: {round, turn: 1}}); return intents.length; };
  assert.equal(await endTurn(2), 0, "it attacked");
  assert.equal(await endTurn(1), 1, "an earlier turn, when it did not");
  actor.effects = [{id: "e", type: "condition", statuses: new Set(["rage"]), flags: {wildpath: {begunTurn: "fight:1:1"}}}];
  assert.equal(await endTurn(1), 0, "its rage began in it");
});

test("a Trigger's Action refused or failed is told to the GM once, with its rule, creature and reason; ordinary play is not", async t => {
  const previous = {game: globalThis.game, ui: globalThis.ui};
  t.after(() => Object.assign(globalThis, previous));
  const told = [];
  const i18n = {localize: key => key, format: (key, data) => `${key} ${JSON.stringify(data)}`};
  globalThis.game = {user: {id: "gm", isGM: true}, i18n};
  globalThis.ui = {notifications: {warn: text => told.push(text)}};
  const rule = {id: "ward", type: "feature", name: "Ward", system: {ruleElements: [{id: "burst", type: "Trigger",
    data: {event: "damage.taken", action: {id: "action:burst", label: "Burst", costs: {allOf: []}, targeting: {type: "self"}}}}]}};
  const actor = {id: "pc", uuid: "Actor.pc", name: "Mira", documentName: "Actor", items: [rule], effects: [], statuses: new Set(),
    getActiveTokens: () => [], getDependentTokens: () => []};
  let refusal = null, failure = null;
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}}, i18n}, logger: {warn() {}},
    resolveAction: async () => { if ( refusal instanceof Error ) throw refusal; return refusal ?? {ok: true}; },
    coordinator: {resolveAuthorityAction: async ({onComplete, onFailure}) => { onFailure(failure); onComplete({state: {status: "failed"}}); return {ok: false, state: {status: "failed"}}; }}});
  const run = async ({refused=null, failed=null}) => {
    [refusal, failure, told.length] = [refused, failed, 0];
    await automation.dispatch("damage.taken", {actor, data: {}});
    return [...told];
  };
  const [text, ...more] = await run({refused: {ok: false, code: "ACTION_REFUSED", reason: "The way is barred."}});
  assert.equal(more.length, 0);
  assert.equal(text, `WILDPATH.NOTICE.TriggerFailed ${JSON.stringify({rule: "Ward", name: "Mira", reason: "The way is barred."})}`);
  assert.deepEqual(await run({refused: {ok: false, code: "ACTION_REFUSED", reason: "The way is barred."}}), [], "once a session");
  assert.match((await run({failed: {code: "FAILED", reason: "MISSING_DC"}}))[0], /REFUSAL.NoSaveDC/);
  assert.match((await run({refused: new Error("broken")}))[0], /broken/);
  for ( const failed of [{code: "PAYMENT_UNAVAILABLE", reason: "PAYMENT_UNAVAILABLE"}, {code: "TARGETING_FAILED", reason: "TARGET_OUT_OF_RANGE"},
    {code: "TARGETING_FAILED", reason: "NO_VALID_TARGETS"}, {code: "PROMPT_CANCELLED", reason: "The prompt was closed."},
    {code: "RESOLUTION_CANCELLED_BY_GM", reason: "The GM cancelled this Action."}] ) {
    assert.deepEqual(await run({failed}), [], failed.reason);
  }
});

test("a dead creature's turn: it bleeds no more and repeats no save, but what heals it still runs", async () => {
  const rule = (id, part) => ({schemaVersion: 1, id, type: "Trigger", enabled: true, predicate: null, data: {kind: "automation", event: "turn.started",
    action: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, ...part}}});
  const amount = {type: "dice", number: 1, faces: 4};
  const held = {conditionEffect: {sourceRef: "s", metadata: {actionDefinitionId: "action:held", repeatSave: {timing: "turnStart", ability: "wits", dc: 15}}}};
  const ran = async statuses => {
    const effects = [{id: "bleeding", name: "Bleeding", system: {ruleElements: [rule("bleeds", {damage: [{id: "d", expression: amount, damageType: "bleeding"}]})]}},
      {id: "knits", name: "Regeneration", system: {ruleElements: [rule("knits", {healing: [{id: "h", expression: amount}]})]}},
      {id: "held", name: "Held", flags: {wildpath: held}, system: {}}];
    const {automation, intents} = dispatcher("gm");
    await automation.dispatch("turn.started", {actor: {id: "goblin", uuid: "Actor.goblin", statuses: new Set(statuses), items: [], effects, system: {}}});
    return intents.map(({action}) => action.system?.definition?.id ?? action.id).map(id => id.replace(/^action:(repeat-save).*/, "$1").replace("action:", ""));
  };
  assert.deepEqual(await ran([]), ["bleeds", "knits", "repeat-save"]);
  assert.deepEqual(await ran(["dead"]), ["knits"]);
});
