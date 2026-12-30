import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {resolveActionEffects, shouldResolveEffects, effectEntrySkip} from "../module/resolvers/action-resolver.mjs";
import {applyItemOutcomes, armorBaseAC, destroyOne, makeNonmagical, owningItem, wearDown, wornDownItem} from "../module/adapters/foundry-v14-item-outcomes.mjs";
import {runAuthorityAction} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {answer, pendingIds} from "./fixtures/pending-answers.mjs";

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
  // A weapon action (`weaponItem`) uses up the weapon it is made with.
  log.length = 0;
  await applyItemOutcomes({options: {actor, action: {id: "common-weapon:floor:bottle", weaponItem: "bottle"}}, state: {results: {itemOutcomes: [
    {item: "granting", outcome: "destroy", source: true}]}}}, {fromUuid: async () => null, game: {users: []}});
  assert.deepEqual(log, [["delete", "bottle"]]);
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
  const synthetic = {uuid: "Scene.s.Token.t.Actor.a", name: "Orc", dropHeld: async () => [{name: "Axe"}, ...["Javelin", "Javelin (Thrown)"].map(name => ({
    id: name, name, type: "action", flags: {wildpath: {source: {id: "javelin"}}}, system: {definition: {id: name, attack: {weapon: {category: "simple"}}}}})), {name: "Shield"}]};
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
  assert.match(lines[1], /Orc.*Axe, Javelin, Shield/u, "a weapon with two attacks is named once");
  assert.deepEqual([messages.length, messages[0].whisper], [1, ["gm"]], "whispered as its GM-only card is");
  // Neither a hidden creature that drops nor a hidden user is named where everyone reads it.
  game.i18n.localize = key => key.split(".").at(-1);
  const hide = creature => Object.assign(creature, {isToken: true, token: {hidden: true}});
  hide(synthetic);
  const drops = messageMode => applyItemOutcomes({...event, options: {...event.options, actor: hide({name: "Lurker"}), context: {messageMode}},
    state: {results: {itemOutcomes: [event.state.results.itemOutcomes[2]]}}}, {fromUuid, game});
  assert.match((await drops("public"))[0], /"name":"Someone"/u);
  assert.match((await drops("gm"))[0], /"name":"Orc"/u, "the GMs' own card says who");
  assert.deepEqual(messages.slice(1).map(message => message.speaker.alias), ["Someone", "Lurker"]);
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
  assert.equal(calls[0].action.uuid, null);
});

test("a common action the authority runs keeps its uuid: a forced Stand ends its creature's Prone (endEffectsWhenEscaped)", async () => {
  let action;
  await runAuthorityAction({coordinator: {}, resolveAction: async options => { ({action} = options); return {ok: false, reason: "stop"}; }, senderUserId: "gm",
    resolutionId: "r", definition: lastCharge, label: "Stand", actorRef: "Actor.me", source: {}, target: {}, uuid: "common:stand", logger: {warn() {}}});
  const {endEffectsWhenEscaped} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const ended = [];
  const actor = {effects: [{id: "down"}], deleteEmbeddedDocuments: async (_type, ids) => { ended.push(...ids); }};
  await endEffectsWhenEscaped({options: {actor, action}, state: {actionDefinition: {metadata: {endsEffects: ["down"]}}, results: {}}});
  assert.deepEqual(ended, ["down"]);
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

const wearRow = {id: "worn", type: "item", item: "held", outcome: "wear", wear: {armor: 10, weapon: 5}, saveOutcomePolicy: "failure"};

test("a wear row: held only, with {armor?, weapon?} whole limits, and wear only on it; carried to the outcome record", () => {
  const saved = extra => base({targeting: {type: "single"}, save: {ability: "agility", dc: {value: 13}}, ...extra});
  assert.deepEqual(errorsOf(saved({effects: [wearRow]})), []);
  assert.deepEqual(errorsOf(saved({effects: [{...wearRow, wear: {armor: 10}}]})), []);
  for ( const wear of [undefined, {}, {armor: 0}, {weapon: 2.5}, {shield: 1}, {armor: "10"}, 5] ) {
    assert.deepEqual(errorsOf(saved({effects: [{...wearRow, wear}]})), ["effects.0.wear"], JSON.stringify(wear));
  }
  assert.deepEqual(errorsOf(base({effects: [{...destroyRow, outcome: "wear", wear: {armor: 10}}]})), ["effects.0.wear"], "never the granting Item");
  assert.deepEqual(errorsOf(saved({effects: [{...dropRow, wear: {armor: 10}}]})), ["effects.0.wear"], "wear only where it wears");
  assert.deepEqual(normalizeActionDefinition(saved({effects: [wearRow]})).effects[0].wear, {armor: 10, weapon: 5});
  const outcomes = resolveActionEffects({effects: items(wearRow), targetResolution: {targetContexts: contexts}, saveResolution,
    actionContext: {source: {actorId: "me"}}}).itemOutcomes;
  assert.deepEqual(outcomes.map(entry => [entry.target.id, entry.outcome, entry.wear]), [["a", "wear", {armor: 10, weapon: 5}]]);
  // On an attack, only a creature it hit.
  const hit = resolveActionEffects({effects: items({...wearRow, saveOutcomePolicy: null}), targetResolution: {targetContexts: contexts},
    attackResolution: {hits: [{target: contexts[1].target, targetContext: contexts[1]}], misses: [{target: contexts[0].target}]},
    actionContext: {source: {actorId: "me"}}}).itemOutcomes;
  assert.deepEqual(hit.map(entry => entry.target.id), ["b"]);
});

/** A creature with Items carrying effects (created, updated and deleted into `log`). */
function wearer(entries, log) {
  const actor = {uuid: "Actor.knight", name: "Knight", isOwner: true};
  const list = entries.map(entry => {
    const item = {type: "gear", system: {}, ...entry, actor,
      update: async data => log.push(["update", entry.id, data]), delete: async () => log.push(["delete", entry.id])};
    item.effects = (entry.effects ?? []).map(effect => ({...effect, update: async data => log.push(["effect.update", entry.id, data]),
      delete: async () => log.push(["effect.delete", entry.id])}));
    item.createEmbeddedDocuments = async (type, data) => log.push(["effect.create", entry.id, data]);
    return item;
  });
  actor.items = Object.assign(list, {get: id => list.find(item => item.id === id)});
  actor.deleteEmbeddedDocuments = async (type, ids) => log.push(["deleteEmbedded", ids]);
  return actor;
}
const armorRule = value => ({type: "ArmorClass", data: {armor: true, value}});
const chain = {id: "chain", name: "Chain Mail", system: {active: true, armor: "heavy", ruleElements: [armorRule(16)]}};
const sword = {id: "sword", name: "Longsword", system: {active: true}};
const swing = {id: "swing", type: "action", flags: {wildpath: {grantedBy: "sword"}},
  system: {definition: {attack: {weapon: {category: "martial"}}}}};
const worn = penalty => [{flags: {wildpath: {wear: {penalty}}}}];
const format = (key, data) => `${key} ${JSON.stringify(data)}`;

test("armorBaseAC: the constants of its armor's ArmorClass value; none without one", () => {
  assert.equal(armorBaseAC(chain), 16);
  assert.equal(armorBaseAC({system: {ruleElements: [armorRule({type: "add", terms: [{type: "constant", value: 11},
    {type: "ability-modifier", ability: "agility"}]})]}}), 11);
  assert.equal(armorBaseAC({system: {ruleElements: [{type: "Modifier", data: {domains: ["defense.ac"], value: 2}}]}}), null);
});

test("wornDownItem: worn nonmagical body armor first, else a held nonmagical weapon; not a Shield, a magic or unequipped one", () => {
  const pick = (entries, wear={armor: 10, weapon: 5}) => wornDownItem(wearer(entries, []), wear)?.item.id ?? null;
  assert.equal(pick([sword, swing, chain]), "chain");
  assert.equal(pick([sword, swing, chain], {weapon: 5}), "sword", "a row that wears weapons only");
  assert.equal(pick([sword, swing, {...chain, system: {...chain.system, active: false}}]), "sword", "armor it is not wearing");
  assert.equal(pick([sword, swing, {...chain, system: {...chain.system, rarity: "rare"}}]), "sword", "magic armor");
  assert.equal(pick([sword, swing, {...chain, effects: [{flags: {wildpath: {enchantment: {key: "armor-1"}}}}]}]), "sword", "an enchanted one");
  assert.equal(pick([sword, swing, {id: "shield", system: {active: true, armor: "shield", ruleElements: []}}]), "sword", "a Shield");
  assert.equal(pick([{...sword, system: {active: false}}, swing]), null, "a weapon it does not hold");
  assert.equal(pick([sword, {...swing, system: {definition: {attack: {weapon: {category: "martial"}}, tags: ["magical"]}}}]), null,
    "a magic weapon");
  assert.equal(pick([{id: "bite", type: "action", system: {definition: {attack: {}}}}]), null, "a natural weapon is no object");
  assert.equal(pick([{id: "spear", type: "action", system: {definition: {attack: {weapon: {category: "simple"}}}}}]), "spear",
    "a stat block's weapon Action");
  assert.equal(pick([sword, swing], {armor: 10}), null, "nothing a row that wears armor alone can reach");
  // An attack an Item binding gives (an infused gauntlet strike) does not make its armor a weapon.
  const strike = {id: "strike", type: "action", flags: {wildpath: {grantedBy: "chain", grantedByEffect: "infusion"}},
    system: {definition: {attack: {weapon: {category: "simple"}}}}};
  assert.equal(pick([{...chain, system: {...chain.system, rarity: "rare"}}, strike], {weapon: 5}), null, "a binding's attack is no weapon");
});

test("wearDown: one more -1 as a transferred effect on its Item, the armor gone at AC 10 and the weapon at -5", async () => {
  const log = [];
  assert.match(await wearDown(wearer([chain], log), {armor: 10}, format), /WornDown.*Chain Mail.*"penalty":1/u);
  assert.deepEqual(log, [["effect.create", "chain", [{name: "WILDPATH.ITEM.WornEffect {\"penalty\":1}", type: "effect", transfer: true,
    system: {ruleElements: [{schemaVersion: 1, id: "wear", type: "Modifier", data: {domains: ["defense.ac"], modifierType: "untyped",
      value: -1}}]}, flags: {wildpath: {wear: {penalty: 1}}}}]]]);
  log.length = 0;
  await wearDown(wearer([{...chain, effects: worn(4)}], log), {armor: 10}, format);
  assert.deepEqual(log.map(entry => [entry[0], entry[2]["flags.wildpath.wear.penalty"], entry[2]["system.ruleElements"]?.[0].data.value]),
    [["effect.update", 5, -5]], "cumulative");
  log.length = 0;
  assert.match(await wearDown(wearer([{...chain, effects: worn(5)}], log), {armor: 10}, format), /Destroyed.*Chain Mail/u);
  assert.deepEqual(log, [["delete", "chain"]], "16 - 6 is 10: gone");
  log.length = 0;
  await wearDown(wearer([sword, swing], log), {weapon: 5}, format);
  assert.deepEqual(log[0][2][0].system.ruleElements[0], {schemaVersion: 1, id: "wear", type: "Modifier", data: {domains: ["attack"],
    modifierType: "untyped", value: -1}, predicate: {tagsAny: ["weapon:{{host}}"]}}, "only that weapon's attacks");
  log.length = 0;
  await wearDown(wearer([{...sword, effects: worn(3)}, swing], log), {weapon: 5}, format);
  assert.deepEqual(log.map(entry => entry[0]), ["effect.update"], "-4 holds");
  log.length = 0;
  await wearDown(wearer([{...sword, effects: worn(4)}, swing], log), {weapon: 5}, format);
  assert.deepEqual(log, [["delete", "sword"]], "-5 destroys");
  log.length = 0;
  await wearDown(wearer([{...sword, system: {active: true, quantity: 3}, effects: worn(4)}, swing], log), {weapon: 5}, format);
  assert.deepEqual(log, [["effect.delete", "sword"], ["update", "sword", {"system.quantity": 2}]], "one of a stack goes, the rest unworn");
  log.length = 0;
  // `struck`: only the weapon its Trigger's attack was made with, by the event's tags (Corrosive Form).
  const club = {id: "club", type: "action", system: {active: true, definition: {attack: {weapon: {category: "simple"}}}}};
  await wearDown(wearer([sword, swing, club], log), {weapon: 5, struck: true}, format, ["hit", "melee", "item:club"]);
  assert.deepEqual(log.map(entry => entry.slice(0, 2)), [["effect.create", "club"]], "not the sword it holds too");
  log.length = 0;
  assert.equal(await wearDown(wearer([sword, swing, club], log), {weapon: 5, struck: true}, format, ["hit", "item:bite"]), null, "a natural attack wears none");
  assert.equal(await wearDown(wearer([], log), {armor: 10, weapon: 5}, format), null, "nothing to wear down");
  assert.deepEqual(log, []);
});

test("wearDown: a stat block weapon's other modes (one converted source) share its penalty and go with it", async () => {
  const mode = (id, source, extra={}) => ({id, type: "action", flags: {wildpath: {source: {id: source}}}, ...extra,
    system: {active: true, definition: {id, attack: {weapon: {category: "simple"}}}}});
  const spear = mode("spear", "src-spear");
  const entries = [spear, mode("spear2", "src-spear"), mode("javelin", "src-javelin"),
    {id: "bite", type: "action", flags: {wildpath: {source: {id: "src-spear"}}}, system: {definition: {attack: {}}}}];
  const log = [];
  await wearDown(wearer(entries, log), {weapon: 5}, format);
  assert.deepEqual(log[0][2][0].system.ruleElements[0].predicate, {tagsAny: ["weapon:{{host}}", "weapon:spear2"]},
    "its Two-Handed mode, not another weapon nor a natural attack");
  log.length = 0;
  assert.match(await wearDown(wearer([{...spear, effects: worn(4)}, ...entries.slice(1)], log), {weapon: 5}, format), /Destroyed/u);
  assert.deepEqual(log, [["deleteEmbedded", ["spear", "spear2"]]], "both modes go");
});

test("applyItemOutcomes wears down a held row's creature through its target, and tells the GM when it can't", async () => {
  const log = [];
  const knight = wearer([chain], log);
  const messages = [];
  globalThis.ChatMessage = {create: async data => messages.push(data)};
  const warnings = [];
  const warn = globalThis.console.warn;
  globalThis.console.warn = text => warnings.push(text);
  const game = {users: [{id: "gm", isGM: true}], i18n: {format}};
  const outcome = {rowId: "worn", item: "held", outcome: "wear", wear: {armor: 10}, target: {uuid: "Scene.s.Token.k"}};
  try {
    const lines = await applyItemOutcomes({options: {actor: {name: "Rust Monster"}}, state: {results: {itemOutcomes: [outcome]}}},
      {fromUuid: async uuid => ((uuid === "Scene.s.Token.k") ? {actor: knight} : null), game});
    assert.equal(lines.length, 1);
    assert.deepEqual(log.map(entry => entry[0]), ["effect.create"]);
    // An Action with no attack or save (Corrosive Form) names the candidate wrapping its target.
    await applyItemOutcomes({options: {actor: {name: "Rust Monster"}}, state: {results: {itemOutcomes: [{...outcome,
      target: {id: "token:s.k", target: outcome.target}}]}}}, {fromUuid: async uuid => ((uuid === "Scene.s.Token.k") ? {actor: knight} : null), game});
    assert.deepEqual([log.length, warnings.length], [2, 0]);
    await applyItemOutcomes({options: {actor: {name: "Rust Monster"}}, state: {results: {itemOutcomes: [outcome]}}},
      {fromUuid: async () => ({actor: {...knight, isOwner: false}}), game});
  } finally {
    globalThis.console.warn = warn;
    delete globalThis.ChatMessage;
  }
  assert.equal(messages.length, 2);
  assert.equal(log.length, 2, "nothing worn without the right");
  assert.equal(warnings.filter(text => String(text).includes("ItemOutcomeFailed")).length, 1);
});

// A last charge's 1 and 20 (Staff of Power): `nonmagical` (keepAttack) and `recharge` (amount: {formula}) granting rows.
const nonmagicalRow = {id: "nonmagical", type: "item", item: "granting", outcome: "nonmagical", appliesTo: "source"};
const rechargeRow = {id: "recharged", type: "item", item: "granting", outcome: "recharge", appliesTo: "source", amount: {formula: "1d8+2"}};

test("a recharge row has amount {formula} and only it does; keepAttack is true on a nonmagical row only; both granting only", () => {
  const self = row => errorsOf(base({targeting: {type: "self"}, effects: [row]}));
  assert.deepEqual(self(rechargeRow), []);
  assert.deepEqual(self({...rechargeRow, amount: {formula: "4"}}), [], "a fixed number of charges");
  assert.deepEqual(self(nonmagicalRow), []);
  assert.deepEqual(self({...nonmagicalRow, keepAttack: true}), []);
  assert.deepEqual(self({...rechargeRow, amount: undefined}), ["effects.0.amount"]);
  assert.deepEqual(self({...rechargeRow, amount: {formula: "lots"}}), ["effects.0.amount"]);
  assert.deepEqual(self({...rechargeRow, amount: {formula: "1d8", damage: "all"}}), ["effects.0.amount"]);
  assert.deepEqual(self({...rechargeRow, amount: "1d8"}), ["effects.0.amount"]);
  assert.deepEqual(self({...destroyRow, amount: {formula: "1d8"}}), ["effects.0.amount"]);
  assert.deepEqual(self({...destroyRow, keepAttack: true}), ["effects.0.keepAttack"]);
  assert.deepEqual(self({...nonmagicalRow, keepAttack: "yes"}), ["effects.0.keepAttack"]);
  assert.deepEqual(errorsOf(base({effects: [{...dropRow, outcome: "nonmagical"}]})), ["effects.0.item"], "never a target's item");
  assert.deepEqual(errorsOf(base({effects: [{...dropRow, outcome: "recharge", amount: {formula: "1"}}]})), ["effects.0.item"]);
  const [recharge, nonmagical] = normalizeActionDefinition(base({effects: [rechargeRow, {...nonmagicalRow, keepAttack: true}]})).effects;
  assert.deepEqual([recharge.amount, nonmagical.keepAttack], [{formula: "1d8+2"}, true]);
});

test("a last charge's d20 keeps nonmagical on a 1 and recharge on a 20, whose charges are a RollRequest of their own", () => {
  const power = base({id: "action:power", label: "Power", range: {type: "self"}, targeting: {type: "self"},
    draw: {formula: "1d20", choiceId: "last-charge"},
    configuration: [{id: "last-charge", type: "option", label: "Power", required: true, options: [{id: "roll-1", label: "1", range: [1, 1]},
      {id: "roll-2-19", label: "2-19", range: [2, 19]}, {id: "roll-20", label: "20", range: [20, 20]}],
    effects: [{type: "keepEffect", effectIds: ["nonmagical", "recharged"], keep: {"roll-1": ["nonmagical"], "roll-2-19": [], "roll-20": ["recharged"]}}]}],
    effects: [{...nonmagicalRow, keepAttack: true}, rechargeRow]});
  assert.deepEqual(errorsOf(power), []);
  const drawn = (total, charges) => {
    const planned = planStagedActionResolution({id: `resolution:power-${total}`, actorSystem: {resources: {}, pools: []},
      action: {id: power.id, type: "action", name: power.label, system: {definition: power}}, source: {actorId: "actor-mage", tokenId: "token-mage"}});
    assert.equal(planned.ok, true, JSON.stringify(planned.state?.errors));
    let state = answer(planned.state, "draw:all", {total});
    const amount = pendingIds(state).find(id => id.startsWith("amount:recharged:"));
    if ( charges != null ) state = answer(state, amount, {total: charges});
    else assert.equal(amount, undefined, "no charges rolled");
    assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
    return (state.results.itemOutcomes ?? []).map(entry => [entry.rowId, entry.outcome, entry.amount ?? entry.keepAttack]);
  };
  assert.deepEqual(drawn(1), [["nonmagical", "nonmagical", true]]);
  assert.deepEqual(drawn(10), []);
  assert.deepEqual(drawn(20, 7), [["recharged", "recharge", 7]]);
});

test("applyItemOutcomes recharges the granting Item's pools by the rolled amount, up to their maximum; gear's through its Actions", async () => {
  const log = [];
  const pools = [{id: "magi", value: 0, max: 50}, {id: "ring", value: 48, max: 50}, {id: "other", value: 0, max: 9}];
  const actor = creature([{id: "staff", name: "Staff", system: {ruleElements: [grant("magi-uses", "magi")]}},
    {id: "ring", type: "gear", name: "Ring"}, {id: "wish", flags: {wildpath: {grantedBy: "ring"}}, system: {ruleElements: [grant("ring-uses", "ring")]}},
    {id: "elsewhere", system: {ruleElements: [grant("other-uses", "other")]}}], log,
  {system: {pools}, updatePools: async values => log.push(["pools", values])});
  const game = {users: [], i18n: {format: (key, data) => `${key} ${JSON.stringify(data)}`}};
  const recharge = amount => ({rowId: "recharged", item: "granting", outcome: "recharge", source: true, amount});
  const lines = await applyItemOutcomes({options: {actor, action: {id: "staff"}}, state: {results: {itemOutcomes: [recharge(7)]}}},
    {fromUuid: async () => null, game});
  await applyItemOutcomes({options: {actor, action: {id: "wish"}}, state: {results: {itemOutcomes: [recharge(5)]}}}, {fromUuid: async () => null, game});
  assert.deepEqual(log, [["pools", {magi: 7}], ["pools", {ring: 50}]], "another pool is untouched; nothing deleted or updated");
  assert.match(lines[0], /Recharged.*Staff.*7/u);
});

test("makeNonmagical deletes the Item's pool kin but keeps it and its weapon modes, stripped; keepAttack keeps their attack and damage bonus", async () => {
  const bonus = domain => ({type: "Modifier", id: `magic-${domain}`, data: {domains: [domain], modifierType: "untyped", value: 2}});
  const rules = [grant("power-uses", "power"), bonus("attack"), bonus("damage"), {type: "Modifier", id: "ac", data: {domains: ["defense.ac"], value: 2}},
    {type: "Trigger", id: "power-last-charge", data: {}}];
  const weapon = {attack: {weapon: {category: "simple"}}, tags: ["magical"]};
  const staff = log => creature([
    {id: "attack", flags: {wildpath: {source: {id: "power"}}}, system: {ruleElements: rules, definition: weapon}},
    {id: "two-handed", flags: {wildpath: {source: {id: "power"}}}, system: {ruleElements: rules, definition: weapon}},
    {id: "fireball", flags: {wildpath: {source: {id: "fireball-spell"}}}, system: {ruleElements: [grant("power-uses", "power")], definition: {tags: ["magical"]}}},
    {id: "strike", flags: {wildpath: {source: {id: "power"}}}, system: {ruleElements: [grant("power-uses", "power")]}},
    {id: "other", system: {ruleElements: [grant("magi-uses", "magi")]}}], log);
  const log = [];
  const actor = staff(log);
  await makeNonmagical(actor.items.get("two-handed"));
  assert.deepEqual(log, [["deleteMany", ["fireball", "strike"]],
    ["update", "two-handed", {"system.ruleElements": [], "_stats.compendiumSource": null, "system.definition.tags": []}],
    ["update", "attack", {"system.ruleElements": [], "_stats.compendiumSource": null, "system.definition.tags": []}]], "a nonmagical Quarterstaff, either mode");
  log.length = 0;
  await applyItemOutcomes({options: {actor: staff(log), action: {id: "attack"}}, state: {results: {itemOutcomes: [{rowId: "nonmagical",
    item: "granting", outcome: "nonmagical", source: true, keepAttack: true}]}}}, {fromUuid: async () => null, game: {users: []}});
  assert.deepEqual(log, [["deleteMany", ["fireball", "strike"]], ["update", "attack", {"system.ruleElements": [bonus("attack"), bonus("damage")], "_stats.compendiumSource": null}],
    ["update", "two-handed", {"system.ruleElements": [bonus("attack"), bonus("damage")], "_stats.compendiumSource": null}]], "its +2 kept, still magical; the rest gone");
  log.length = 0;
  await makeNonmagical(staff(log).items.get("fireball"));
  assert.deepEqual(log, [["deleteMany", ["fireball", "strike"]],
    ["update", "attack", {"system.ruleElements": [], "_stats.compendiumSource": null, "system.definition.tags": []}],
    ["update", "two-handed", {"system.ruleElements": [], "_stats.compendiumSource": null, "system.definition.tags": []}]], "the spell's copy answering gives the same staff");
});

test("makeNonmagical on gear deletes the Actions it brought and its grants, keeping the gear (a Ring of Three Wishes)", async () => {
  const log = [];
  const actor = creature([{id: "ring", type: "gear", flags: {wildpath: {grants: ["wish0"]}}, system: {ruleElements: [{type: "Modifier", id: "x"}]}},
    {id: "wish", flags: {wildpath: {grantedBy: "ring"}}, system: {ruleElements: [grant("ring-uses", "ring")]}}, {id: "other"}], log);
  await applyItemOutcomes({options: {actor, action: {id: "wish"}}, state: {results: {itemOutcomes: [{rowId: "nonmagical", item: "granting",
    outcome: "nonmagical", source: true}]}}}, {fromUuid: async () => null, game: {users: []}});
  assert.deepEqual(log, [["deleteMany", ["wish"]], ["update", "ring", {"system.ruleElements": [], "_stats.compendiumSource": null, "flags.wildpath.grants": []}]]);
});

test("gear made nonmagical carries no Action to its next holder but its weapon attack, as mundane as the one it keeps", async () => {
  const bonus = {type: "Modifier", id: "plus", data: {domains: ["attack"], value: 2}};
  const spark = {name: "Spark", system: {definition: {id: "spark", tags: ["magical"]}, ruleElements: []}};
  const strike = {name: "Strike", system: {definition: {id: "strike", tags: ["magical", "x"], attack: {weapon: {category: "simple"}}}, ruleElements: [bonus, {type: "Trigger", id: "t"}]}};
  const carriedAfter = async (grantedActions, options) => {
    const log = [];
    const actor = creature([{id: "staff", type: "gear", flags: {wildpath: {grantedActions}}, system: {ruleElements: []}},
      {id: "own-spark", flags: {wildpath: {grantedBy: "staff"}}, system: spark.system}], log);
    await makeNonmagical(actor.items.get("staff"), options);
    assert.deepEqual(log[0], ["deleteMany", ["own-spark"]]);
    return log.find(([kind, id]) => (kind === "update") && (id === "staff"))[2]["flags.wildpath.grantedActions"];
  };
  assert.deepEqual(await carriedAfter([spark]), []);
  assert.deepEqual(await carriedAfter([spark, strike]), [{...strike, system: {definition: {...strike.system.definition, tags: ["x"]}, ruleElements: []}}]);
  assert.deepEqual(await carriedAfter([spark, strike], {keepAttack: true}), [{...strike, system: {...strike.system, ruleElements: [bonus]}}]);
});

test("a lasting area's trigger runs on given creatures, and its damage is still an area's (a Resistance's `from: [\"area\"]`)", async () => {
  const {actionDefinitionToResolverInput, damageCauses} = await import("../module/helpers/action-definitions.mjs");
  const causes = async more => {
    let definition = null;
    await runAuthorityAction({coordinator: {}, resolveAction: async options => { ({definition} = options.action.system); return {ok: false, reason: "stop"}; },
      senderUserId: "gm", resolutionId: "r", definition: {schemaVersion: 1, id: "burn", label: "Burn", tags: ["spell"], targeting: {type: "area"},
        damage: [{id: "d", expression: {type: "constant", value: 3}, damageType: "fire"}]}, label: "Burn", actorRef: "Actor.me", source: {}, target: {},
      logger: {warn() {}}, ...more});
    assert.deepEqual(actionDefinitionToResolverInput(definition).damage.context.causes, damageCauses(definition));
    return damageCauses(definition);
  };
  assert.deepEqual(await causes({parentArea: {sceneId: "s", regionId: "a"}}), ["spell", "magical", "area"]);
  assert.deepEqual(await causes({}), ["spell", "magical"]);
});

test("a recharge gives nothing back to the pool that paid for it while its Item has another", async () => {
  const pools = [{id: "charges", value: 0, max: 10}, {id: "daily", value: 0, max: 1}];
  const run = async (paid, ids) => {
    const log = [];
    const actor = creature([{id: "wand", name: "Wand", system: {ruleElements: ids.map(id => grant(`${id}-uses`, id))}}], log,
      {system: {pools}, updatePools: async values => log.push(values)});
    await applyItemOutcomes({options: {actor, action: {id: "wand"}}, state: {
      mutationPlans: [{type: "resourcePayment", plan: {payments: [{resourceId: paid, amount: 1}]}}],
      results: {itemOutcomes: [{rowId: "r", item: "granting", outcome: "recharge", source: true, amount: 4}]}}}, {fromUuid: async () => null, game: {users: []}});
    return log;
  };
  assert.deepEqual(await run("daily", ["charges", "daily"]), [{charges: 4}]);
  assert.deepEqual(await run("charges", ["charges"]), [{charges: 4}], "its only pool is what it refills");
});

test("an effect's predicate reads the size and side of a target chosen without an attack, where its context names neither", () => {
  const held = target => effectEntrySkip({id: "choke", predicate: {all: [{oneOf: {path: "size", values: ["small", "medium"]}}, {equals: {path: "disposition", value: "enemy"}}]}},
    {target, targetContext: {target, selected: true}}, null, () => ({actorSystem: {}})) === null;
  assert.deepEqual([held({id: "a", size: "medium", disposition: "enemy"}), held({id: "a", size: "large", disposition: "enemy"}),
    held({id: "a", size: "small", disposition: "friendly"})], [true, false, false]);
});

test("an item row takes what a creature holds or gives the Item used, and only so", async () => {
  const take = {id: "disarm", type: "item", item: "held", outcome: "take"};
  const give = {id: "hand", type: "item", item: "granting", outcome: "give"};
  const issues = row => errorsOf(base({targeting: {type: "single"}, effects: [row]}));
  assert.deepEqual([take, give].flatMap(issues), []);
  assert.deepEqual([{...take, item: "granting"}, {...give, item: "held"}, {...give, appliesTo: "source"}].map(row => issues(row).length > 0), [true, true, true]);

  const log = [], moved = [];
  const hero = {...creature([{id: "wand", type: "gear", name: "Wand"}], log), uuid: "Actor.hero", name: "Hero", isOwner: true};
  const cursed = {id: "claw", name: "Claw Blade", type: "gear", system: {active: true, ruleElements: [{schemaVersion: 1, id: "hold", type: "Unremovable", data: {}}]}};
  const held = [{id: "axe", name: "Axe", type: "gear", system: {active: true}}, cursed,
    {id: "maul", name: "Maul", type: "action", system: {definition: {attack: {weapon: {category: "martial"}}}}}].map(item => ({...item,
    update: async data => log.push([item.id, data])}));
  const orc = {uuid: "Actor.orc", name: "Orc", type: "npc", items: held, heldItems: () => held, dropHeld: async () => assert.fail("not all let go")};
  const run = (rows, more={}) => applyItemOutcomes({options: {actor: hero, action: {id: "wand"}}, state: {results: {itemOutcomes: rows.map(row => ({...row, target: {uuid: "Actor.orc"}}))}}},
    {fromUuid: async () => orc, game: {users: [], i18n: {format: (key, data) => `${key.split(".").at(-1)} ${JSON.stringify(data)}`}},
      handItem: async (item, to, options) => { moved.push([item.id, to.uuid, options]); return {}; }, ...more});
  assert.deepEqual(await run([take]), ['Taken {"taker":"Hero","name":"Orc","item":"Axe"}', 'Dropped {"name":"Orc","item":"Maul"}']);
  assert.deepEqual([moved, log], [[["axe", "Actor.hero", undefined]], [["maul", {"system.active": false}]]], "what holds itself stays; a monster's own weapon falls");
  moved.length = 0;
  assert.deepEqual(await run([give, give]), ['Given {"name":"Orc","item":"Wand"}'], "once");
  assert.deepEqual(moved, [["wand", "Actor.orc", {one: true}]]);
});

test("handItem moves one of a stack, and never a creature's own Action", async () => {
  const {handItem} = await import("../module/applications/hand-over.mjs");
  const made = [], updates = [];
  const bombs = {id: "bomb", name: "Bomb", type: "gear", system: {quantity: 3}, update: async data => updates.push(data)};
  bombs.toObject = () => ({_id: "bomb", name: "Bomb", type: "gear", system: {quantity: 3}});
  bombs.parent = {items: [bombs]};
  const to = {name: "Orc", createEmbeddedDocuments: async (_type, data) => { made.push(...data); return data; }};
  assert.equal((await handItem(bombs, to, {one: true})).system.quantity, 1);
  assert.deepEqual([made.length, updates], [1, [{"system.quantity": 2}]]);
  // An attuned stack is one thing: none is split off, still attuned, for its receiver.
  const rings = {...bombs, system: {quantity: 2, attunement: "attuned"}, parent: {uuid: "Actor.hero", items: []}};
  await handItem(rings, to, {one: true}).catch(() => null);
  assert.equal(made.length, 1);
  assert.equal(await handItem({id: "bite", type: "action", system: {}}, to), null);
});
