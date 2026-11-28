import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_REQUEST_TYPES, RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {resolveActionEffects, shouldResolveEffects} from "../module/resolvers/action-resolver.mjs";
import {applyItemOutcomes, destroyOne, owningItem} from "../module/adapters/foundry-v14-item-outcomes.mjs";
import {runAuthorityAction} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";

const destroyRow = {id: "destroyed", type: "item", item: "granting", outcome: "destroy", appliesTo: "source"};
const dropRow = {id: "drops", type: "item", item: "held", outcome: "drop", saveOutcomePolicy: "failure"};
const base = extra => ({schemaVersion: 1, id: "action:test", label: "Test", costs: {allOf: []}, ...extra});
const errorsOf = definition => validateActionDefinition(definition).errors.map(entry => entry.path);

test("an item row: a known item and outcome, granting only on its source, only granting destroyed, nothing lasting", () => {
  assert.deepEqual(errorsOf(base({targeting: {type: "self"}, effects: [destroyRow]})), []);
  assert.deepEqual(errorsOf(base({targeting: {type: "single"}, save: {ability: "wits", dc: {value: 13}}, effects: [dropRow]})), []);
  assert.deepEqual(errorsOf(base({effects: [{...destroyRow, item: "worn"}]})), ["effects.0.item"]);
  assert.deepEqual(errorsOf(base({effects: [{...destroyRow, outcome: "melt"}]})), ["effects.0.outcome"]);
  assert.deepEqual(errorsOf(base({effects: [{...destroyRow, appliesTo: undefined}]})), ["effects.0.appliesTo"]);
  assert.deepEqual(errorsOf(base({effects: [{...dropRow, outcome: "destroy"}]})), ["effects.0.item"], "never a target's equipment destroyed");
  assert.deepEqual(errorsOf(base({effects: [{...destroyRow, duration: {type: "rounds", value: 1}}]})), ["effects.0.duration"]);
  const normalized = normalizeActionDefinition(base({effects: [destroyRow]})).effects[0];
  assert.deepEqual([normalized.item, normalized.outcome, normalized.appliesTo], ["granting", "destroy", "source"]);
  // withPool (its kin go with it) is stated, only true, and only on a granting row that destroys.
  assert.deepEqual(errorsOf(base({targeting: {type: "self"}, effects: [{...destroyRow, withPool: true}]})), []);
  assert.deepEqual(errorsOf(base({effects: [{...destroyRow, withPool: "yes"}]})), ["effects.0.withPool"]);
  assert.deepEqual(errorsOf(base({effects: [{...destroyRow, outcome: "drop", withPool: true}]})), ["effects.0.withPool"]);
  assert.equal(normalizeActionDefinition(base({effects: [{...destroyRow, withPool: true}]})).effects[0].withPool, true);
});

const contexts = ["a", "b"].map(id => ({target: {id, tokenId: `tok-${id}`, uuid: `Token.tok-${id}`}, selected: true}));
const saveResolution = {results: contexts.map((context, index) => ({ok: true, target: context.target, targetContext: context,
  outcome: index ? "success" : "failure", success: Boolean(index)}))};
const items = (...rows) => ({conditions: [], items: rows});

test("an item row passes the gates a condition does (effectEntrySkip): a failed save, whenDamaged, maxSize, a drawn part", () => {
  const outcomes = (rows, extra={}) => resolveActionEffects({effects: items(...rows), targetResolution: {targetContexts: contexts},
    saveResolution, actionContext: {source: {actorId: "me"}}, ...extra}).itemOutcomes.map(entry => entry.target.id ?? entry.target);
  assert.deepEqual(outcomes([dropRow]), ["a"], "only the failed save drops");
  assert.deepEqual(outcomes([{...dropRow, saveOutcomePolicy: null, whenDamaged: true}], {damagedTargets: [contexts[1].target]}), ["b"]);
  const sized = [{target: {id: "huge", size: "huge"}, selected: true}, {target: {id: "big", size: "gargantuan"}, selected: true}];
  assert.deepEqual(resolveActionEffects({effects: items({...dropRow, saveOutcomePolicy: null, maxSize: "huge"}),
    targetResolution: {targetContexts: sized}, actionContext: {source: {}}}).itemOutcomes.map(entry => entry.target.id), ["huge"]);
  assert.deepEqual(outcomes([{...dropRow, saveOutcomePolicy: null, metadata: {targetRefs: ["tok-b"]}}]), ["b"]);
  const own = resolveActionEffects({effects: items({...destroyRow, saveOutcomePolicy: null}), targetResolution: {targetContexts: contexts},
    actionContext: {source: {actorId: "me"}}}).itemOutcomes;
  assert.deepEqual(own.map(entry => [entry.rowId, entry.item, entry.outcome, entry.source]), [["destroyed", "granting", "destroy", true]]);
  assert.equal(shouldResolveEffects(items(destroyRow)), true, "item rows alone are effects to resolve");
  assert.equal(shouldResolveEffects({conditions: []}), false);
});

const pendingIds = state => state.pendingRequests.map(entry => entry.id.replace(`request:${state.id}:`, ""));
const answer = (state, suffix, value) => {
  const request = state.pendingRequests.find(entry => entry.id === `request:${state.id}:${suffix}`);
  assert.ok(request, `${suffix} is asked for (pending: ${pendingIds(state)})`);
  const roll = request.payload.rollRequest;
  const resumed = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {requestId: roll.id, resolutionId: state.id, type: roll.type, ...value}}});
  assert.equal(resumed.ok, true, JSON.stringify(resumed.state.errors));
  return resumed.state;
};

// A wand's last charge (item-lifecycle §2.3): its d20 keeps the destroy row on a 1 only, the row alone among its effects.
const lastCharge = base({id: "action:last-charge", label: "Last charge", range: {type: "self"}, targeting: {type: "self"},
  draw: {formula: "1d20", choiceId: "last-charge"},
  configuration: [{id: "last-charge", type: "option", label: "Last charge", required: true,
    options: [{id: "destroyed", label: "Destroyed", range: [1, 1]}, {id: "kept", label: "Kept", range: [2, 20]}],
    effects: [{type: "keepEffect", effectIds: ["destroyed"], keep: {destroyed: ["destroyed"], kept: []}}]}],
  effects: [destroyRow]});

test("a d20 draw keeps its item row on a 1 only, and a draw keeping only an item row keeps it (effects not emptied)", () => {
  const drawn = total => {
    const planned = planStagedActionResolution({id: `resolution:wand-${total}`, actorSystem: {resources: {}, pools: []},
      action: {id: lastCharge.id, type: "action", name: lastCharge.label, system: {definition: lastCharge}},
      source: {actorId: "actor-mage", tokenId: "token-mage"}});
    assert.equal(planned.ok, true, JSON.stringify(planned.state?.errors));
    const state = answer(planned.state, "draw:all", {total});
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    return (state.results.itemOutcomes ?? []).map(entry => [entry.rowId, entry.outcome]);
  };
  assert.deepEqual(drawn(1), [["destroyed", "destroy"]]);
  assert.deepEqual(drawn(2), []);
  assert.deepEqual(drawn(20), []);
});

test("with nobody targeted, its user's own item rows still happen; a condition on its user and a drawn row do not", () => {
  const burst = extra => base({id: "action:burst", label: "Burst", range: {type: "self"}, targeting: {type: "multiple", required: false},
    save: {ability: "agility", dc: {value: 15}}, damage: [{id: "force", expression: {type: "dice", number: 2, faces: 6}, damageType: "force"}],
    effects: [destroyRow, {id: "dazed", type: "condition", conditionId: "incapacitated", appliesTo: "source"}], ...extra});
  const run = definition => {
    const planned = planStagedActionResolution({id: `resolution:${definition.id}`, actorSystem: {resources: {}, pools: []},
      action: {id: definition.id, type: "action", name: definition.label, system: {definition}},
      source: {actorId: "actor-staff", tokenId: "token-staff"}, targeting: {required: false, candidates: []}});
    assert.equal(planned.ok, true, JSON.stringify(planned.state?.errors));
    assert.equal(planned.state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(planned.state.errors));
    return planned.state;
  };
  const state = run(burst());
  assert.deepEqual(state.results.itemOutcomes.map(entry => [entry.rowId, entry.withPool]), [["destroyed", undefined]]);
  assert.deepEqual(run(burst({id: "action:pool-burst", effects: [{...destroyRow, withPool: true}]})).results.itemOutcomes
    .map(entry => [entry.rowId, entry.withPool]), [["destroyed", true]], "withPool reaches the record");
  assert.deepEqual(state.results.effectResolution.conditionPlans, [], "its user's condition is still skipped with nobody targeted");
  // A row its draw keeps waits for a roll nobody made.
  const drawnBurst = burst({id: "action:drawn-burst", draw: {formula: "1d20", choiceId: "c"}, configuration: [{id: "c", type: "option",
    label: "C", required: true, options: [{id: "one", label: "One", range: [1, 1]}, {id: "rest", label: "Rest", range: [2, 20]}],
    effects: [{type: "keepEffect", effectIds: ["destroyed"], keep: {one: ["destroyed"], rest: []}}]}]});
  assert.equal(run(drawnBurst).results.itemOutcomes, undefined);
});

/** A creature's Items, as a Foundry Collection reads (get, iteration), with deletions recorded. */
function creature(entries, log, extra={}) {
  const actor = {uuid: "Actor.me", name: "Mage", ...extra};
  const list = entries.map(entry => ({type: "action", system: {}, ...entry, actor,
    update: async data => log.push(["update", entry.id, data]), delete: async () => log.push(["delete", entry.id])}));
  actor.items = Object.assign(list, {get: id => list.find(item => item.id === id)});
  actor.deleteEmbeddedDocuments = async (type, ids) => log.push(["deleteMany", ids]);
  return actor;
}
const grant = (id, resourceId) => ({type: "GrantResource", id, data: {resourceId, maximum: 50}});

test("destroyOne: one fewer, deleted at none; its kin (top-level Actions sharing its GrantResource) only withPool", async () => {
  const log = [];
  const actor = creature([{id: "wand", type: "gear", system: {quantity: 3}}, {id: "strike", system: {ruleElements: [grant("magi", "magi")]}},
    {id: "attack", system: {ruleElements: [grant("magi", "magi")]}}, {id: "other", system: {ruleElements: [grant("power", "power")]}},
    {id: "granted", flags: {wildpath: {grantedBy: "wand"}}, system: {ruleElements: [grant("magi", "magi")]}},
    {id: "bottle"}], log);
  await destroyOne(actor.items.get("wand"));
  await destroyOne(actor.items.get("strike"), {withPool: true});
  await destroyOne(actor.items.get("bottle"));
  assert.deepEqual(log, [["update", "wand", {"system.quantity": 2}], ["deleteMany", ["strike", "attack"]], ["delete", "bottle"]],
    "another pool's Action and a granted one stay");
  // Without withPool a stat block's "1/day each" spells sharing one pool are separate abilities: only the one used goes.
  log.length = 0;
  await destroyOne(actor.items.get("strike"));
  await applyItemOutcomes({options: {actor, action: {id: "attack"}}, state: {results: {itemOutcomes: [{item: "granting",
    outcome: "destroy", source: true, withPool: true}]}}}, {fromUuid: async () => null, game: {users: []}});
  assert.deepEqual(log, [["delete", "strike"], ["deleteMany", ["attack", "strike"]]], "applyItemOutcomes passes the row's withPool");
});

test("owningItem walks up grantedBy to the first gear; a top-level Action is its own; a class or a cycle is none", () => {
  const actor = creature([{id: "wand", type: "gear"}, {id: "fireball", flags: {wildpath: {grantedBy: "wand"}}},
    {id: "feature", type: "feature", flags: {wildpath: {grantedBy: "wand"}}}, {id: "trigger-action", flags: {wildpath: {grantedBy: "feature"}}},
    {id: "bottle"}, {id: "class", type: "class"}, {id: "surge", flags: {wildpath: {grantedBy: "class"}}},
    {id: "x", flags: {wildpath: {grantedBy: "y"}}}, {id: "y", flags: {wildpath: {grantedBy: "x"}}}, {id: "lone", type: "feature"}], []);
  const of = id => owningItem(actor, {id})?.id ?? null;
  assert.deepEqual(["fireball", "feature", "trigger-action", "wand", "bottle", "surge", "x", "lone", "missing"].map(of),
    ["wand", "wand", "wand", "wand", "bottle", null, null, null, null]);
});

test("applyItemOutcomes: the granting Item from the run's item, a held drop on a synthetic Actor, a card line, a notice without rights", async () => {
  const log = [];
  const actor = creature([{id: "wand", type: "gear", name: "Wand"}, {id: "zap", name: "Zap", flags: {wildpath: {grantedBy: "wand"}}}], log);
  const synthetic = {uuid: "Scene.s.Token.t.Actor.a", name: "Orc", dropHeld: async () => [{name: "Axe"}, {name: "Shield"}]};
  const messages = [];
  globalThis.ChatMessage = {create: async data => messages.push(data)};
  const warnings = [];
  const game = {users: [{id: "gm", isGM: true}, {id: "p1"}], i18n: {format: (key, data) => `${key} ${JSON.stringify(data)}`},
    user: {isGM: true}};
  const fromUuid = async uuid => ((uuid === "Scene.s.Token.t") ? {actor: synthetic} : null);
  const event = {options: {actor, action: {id: "synthetic-trigger-action"}, item: actor.items.get("zap"), context: {messageMode: "gm"}},
    state: {actionDefinition: {label: "Last charge"}, results: {itemOutcomes: [
      {rowId: "destroyed", item: "granting", outcome: "destroy", target: "token:me", source: true},
      {rowId: "again", item: "granting", outcome: "destroy", target: "token:me", source: true},
      {rowId: "drops", item: "held", outcome: "drop", target: {uuid: "Scene.s.Token.t"}}]}}, initiatorUserId: "p1"};
  const lines = await applyItemOutcomes(event, {fromUuid, game});
  assert.deepEqual(log, [["delete", "wand"]], "the wand its Trigger's Action ran for, destroyed once for two rows");
  assert.equal(lines.length, 2);
  assert.match(lines[1], /Orc.*Axe, Shield/u);
  assert.deepEqual([messages.length, messages[0].whisper], [1, ["gm"]], "whispered as its GM-only card is");
  // A class-granted Action has no Item to destroy, and an Item this client can't update is the GM's to do by hand: both told.
  const origin = globalThis.console.warn;
  globalThis.console.warn = text => warnings.push(text);
  try {
    const classy = creature([{id: "class", type: "class"}, {id: "surge", flags: {wildpath: {grantedBy: "class"}}}], log);
    await applyItemOutcomes({options: {actor: classy, action: {id: "surge"}}, state: {results: {itemOutcomes: [event.state.results.itemOutcomes[0]]}}},
      {fromUuid, game});
    const locked = creature([{id: "bottle", isOwner: false}], log);
    await applyItemOutcomes({options: {actor: locked, action: {id: "bottle"}}, state: {results: {itemOutcomes: [event.state.results.itemOutcomes[0]]}}},
      {fromUuid, game});
  } finally {
    globalThis.console.warn = origin;
    delete globalThis.ChatMessage;
  }
  assert.equal(warnings.filter(text => String(text).includes("ItemOutcomeFailed")).length, 2);
  assert.deepEqual(log, [["delete", "wand"]], "nothing else deleted");
});

test("runAuthorityAction hands its item to the run beside the intent, never in it", async () => {
  const calls = [];
  const resolveAction = async options => { calls.push(options); return {ok: false, reason: "stop"}; };
  const item = {id: "wand", system: {definition: {id: "other"}}};
  await runAuthorityAction({coordinator: {}, resolveAction, senderUserId: "gm", resolutionId: "r", definition: lastCharge, label: "L",
    actorRef: "Actor.me", source: {}, target: {}, item, logger: {warn() {}}});
  assert.equal(calls[0].item, item);
  assert.equal("item" in calls[0].intent, false);
});

test("a hold with escapeItem: \"destroy\" (Iron Bands): validated, carried on Escape and Free as check.escapeItem with its origin", async () => {
  const {commonAction} = await import("../module/helpers/common-actions.mjs");
  const bound = {id: "bound", type: "condition", conditionId: "restrained", metadata: {escapeDC: 20, escapeByOthers: true, escapeItem: "destroy"}};
  assert.deepEqual(errorsOf(base({targeting: {type: "single"}, effects: [bound]})), []);
  assert.deepEqual(errorsOf(base({targeting: {type: "single"}, effects: [{...bound, metadata: {escapeDC: 20, escapeItem: "drop"}}]})),
    ["effects.0.metadata.escapeItem"]);
  const hold = (id, type, metadata, originRef) => ({id, system: {type}, origin: originRef,
    flags: {wildpath: {conditionEffect: {sourceRef: "uuid:Actor.thrower", originRef, metadata}}}});
  const held = (uuid, effects=[]) => ({uuid, items: [], effects, system: {abilities: {might: {value: 10}, agility: {value: 16}},
    skills: {}, details: {level: 1}}});
  const bands = hold("bands", "restrained", {escapeDC: 20, escapeSkills: ["athletics"], escapeByOthers: true, escapeItem: "destroy",
    actionDefinitionId: "action:throw-bands"}, "uuid:Actor.thrower.Item.throw");
  const escape = commonAction(held("Actor.hero", [bands]), "escape").system.definition;
  assert.equal(validateActionDefinition(escape).ok, true);
  assert.deepEqual(escape.check.escapeItem, {outcome: "destroy", origin: "uuid:Actor.thrower.Item.throw"});
  const free = commonAction(held("Actor.helper"), "free", {target: held("Actor.hero", [bands])}).system.definition;
  assert.deepEqual(free.check.escapeItem, {outcome: "destroy", origin: "uuid:Actor.thrower.Item.throw"}, "freed by another, the same");
  const {escapeItem, ...plain} = bands.flags.wildpath.conditionEffect.metadata;
  assert.equal(escapeItem, "destroy");
  assert.equal("escapeItem" in commonAction(held("Actor.hero", [hold("web", "restrained", plain, "uuid:Actor.thrower.Item.web")]), "escape")
    .system.definition.check, false, "a hold without the key destroys nothing");
  // Several holds: only the chosen hold's check carries it.
  const {resolveActionConfiguration} = await import("../module/helpers/action-configuration.mjs");
  const both = commonAction(held("Actor.hero", [bands, hold("grab", "grappled", {escapeDC: 12}, "uuid:Actor.ogre.Item.grab")]), "escape")
    .system.definition;
  const chosen = value => resolveActionConfiguration({definition: both, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    choices: {hold: value}}).configuration.effectiveDefinition.check.escapeItem;
  assert.deepEqual([chosen("escaped-1"), chosen("escaped-2")], [{outcome: "destroy", origin: "uuid:Actor.thrower.Item.throw"}, undefined]);
});

test("a successful escape from an escapeItem hold destroys its giver's gear (owningItem from the origin); a failure or no Item does not", async () => {
  const {endEffectsWhenEscaped} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const log = [];
  const thrower = creature([{id: "iron-bands", type: "gear", name: "Iron Bands"},
    {id: "throw", name: "Throw Bands", flags: {wildpath: {grantedBy: "iron-bands"}}}], log, {uuid: "Actor.thrower", name: "Thrower"});
  const fromUuid = async uuid => ((uuid === "Actor.thrower.Item.throw") ? thrower.items.get("throw") : null);
  const messages = [];
  const warnings = [];
  const game = {users: [{id: "gm", isGM: true}], i18n: {format: (key, data) => `${key} ${JSON.stringify(data)}`}};
  const hero = {uuid: "Actor.hero", name: "Hero", effects: []};
  const event = (success, origin="uuid:Actor.thrower.Item.throw", uuid="common:escape") => ({options: {actor: hero,
    action: {uuid}}, state: {actionDefinition: {label: "Escape",
    check: {skill: "athletics", dc: {value: 20}, escapes: "restrained", escapeItem: {outcome: "destroy", origin}}},
    results: {checkResolution: {success}}}});
  globalThis.ChatMessage = {create: async data => messages.push(data)};
  const warn = globalThis.console.warn;
  globalThis.console.warn = text => warnings.push(text);
  try {
    assert.deepEqual(await endEffectsWhenEscaped(event(false), {fromUuid, game}), []);
    assert.deepEqual(log, [], "a failed check destroys nothing");
    // A player's own Action writing check.escapeItem, or a Trigger's run (uuid null), is not the built Escape: nothing.
    await endEffectsWhenEscaped(event(true, undefined, "Actor.hero.Item.trick"), {fromUuid, game});
    await endEffectsWhenEscaped(event(true, undefined, null), {fromUuid, game});
    assert.deepEqual([log, messages], [[], []], "an authored check names no Item");
    await endEffectsWhenEscaped(event(true), {fromUuid, game});
    assert.deepEqual(log, [["delete", "iron-bands"]], "the thrower's bands, not the escaper's anything");
    assert.equal(messages.length, 1);
    assert.match(messages[0].content, /Destroyed.*Iron Bands/u);
    log.length = 0;
    await endEffectsWhenEscaped(event(true, null), {fromUuid, game});
    await endEffectsWhenEscaped(event(true, "uuid:Actor.gone.Item.throw"), {fromUuid, game});
  } finally {
    globalThis.console.warn = warn;
    delete globalThis.ChatMessage;
  }
  assert.deepEqual(log, [], "no Item to act on");
  assert.equal(warnings.filter(text => String(text).includes("ItemOutcomeFailed")).length, 2, "the GM is told");
});
