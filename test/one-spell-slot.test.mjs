import {test} from "node:test";
import assert from "node:assert/strict";
import {foundryActorSystemSnapshot} from "../module/adapters/foundry-v14-actor-system-adapter.mjs";
import {actionBarContext, actionUnavailableReason} from "../module/helpers/action-bar-context.mjs";
import {discoverActionConfigurationChoices} from "../module/helpers/action-configuration.mjs";
import {afterCountered, buildFoundryActionUseIntent, foundryActionIntentToStagedOptions} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {completed, counterattackFixture, runtimeClients, setGlobal, syntheticRuntimeFixture} from "./fixtures/action-runtime.mjs";
import {srdItem} from "./fixtures/packed.mjs";

// One spell slot per turn (the `oneSpellSlotPerTurn` world setting, slotTurnOf).

const TURN = "c:1:0";
const slots = () => [{id: "spell-slot.1", label: "1st-level slot", value: 2, max: 2}, {id: "spell-slot.2", label: "2nd-level slot", value: 1, max: 1}];
const table = (t, {on=true, combat={id: "c", round: 1, turn: 0, started: true}}={}) => {
  const game = {combat, settings: {get: (scope, key) => ((key === "oneSpellSlotPerTurn") ? on : false)}};
  setGlobal(t, "game", game);
  return game;
};
const spell = (identifier, id) => ({...srdItem(identifier), id, uuid: `Actor.mage.Item.${id}`});
/** A creature on its turn that has cast a spell with a slot (`cast`: the turn recorded). */
function mage({cast=TURN, items, pools=slots()}={}) {
  const system = {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}, pools};
  const actor = {id: "mage", uuid: "Actor.mage", name: "Mage", effects: [], items, system, flags: {wildpath: {onceUsed: {"spell-slot": cast}}},
    toObject: () => ({system: structuredClone(system)})};
  return actor;
}
const usable = actor => Object.fromEntries(actionBarContext({actor}).groups.flatMap(group => group.actions).map(action => [action.id, action.enabled]));

test("the bar greys a second spell with a slot this turn and says why; cantrips and what is no spell stay usable", t => {
  const game = table(t);
  const actor = mage({items: [spell("magic-missile-", "missile"), spell("fire-bolt-", "bolt"), spell("font-of-magic-regain-sorcery-points-", "font")]});
  actor.system.pools.push({id: "sorcery-points", label: "Sorcery Points", value: 0, max: 5});
  assert.deepEqual(usable(actor), {missile: false, bolt: true, font: true});
  assert.deepEqual(actionUnavailableReason({actor, action: {id: "missile"}}), {key: "WILDPATH.ACTIONBAR.Reason.SlotThisTurn", name: ""});
  // With no slot left at all, that is why.
  assert.equal(actionUnavailableReason({actor: mage({items: actor.items.slice(0, 1), pools: slots().map(pool => ({...pool, value: 0}))}),
    action: {id: "missile"}}).key, "WILDPATH.ACTIONBAR.Reason.Spent");

  game.combat.turn = 1;
  assert.equal(usable(actor).missile, true, "another turn, its own or not");
  game.combat.turn = 0;
  game.settings.get = () => false;
  assert.equal(usable(actor).missile, true, "off");
  game.settings.get = () => true;
  game.combat = null;
  assert.equal(usable(actor).missile, true, "outside combat");
});

test("a cast without a slot is still offered, and only that, by the bar and the dialog alike", t => {
  table(t);
  const smite = spell("divine-smite-phb", "smite");
  const actor = mage({items: [smite], pools: [...slots(), {id: "paladins-smite", label: "Free smite", value: 1, max: 1}]});
  const [entry] = actionBarContext({actor}).groups.flatMap(group => group.actions);
  assert.deepEqual([entry.enabled, entry.spends], [true, "paladins-smite"]);
  const options = () => discoverActionConfigurationChoices({definition: smite.system.definition, actorSystem: foundryActorSystemSnapshot(actor)})
    .requests[0].options.flatMap(option => option.resources.map(resource => resource.resourceId));
  assert.deepEqual(options(), ["paladins-smite"]);
  assert.deepEqual(entry.slots.map(slot => [slot.level, slot.spends, slot.reason?.key]).filter(([,, reason]) => reason),
    [1, 2].map(level => [level, "", "WILDPATH.ACTIONBAR.Reason.SlotThisTurn"]), "its slots are shown, with why they can't pay");
  actor.flags.wildpath.onceUsed = {};
  assert.deepEqual(options().sort(), ["paladins-smite", "spell-slot.1", "spell-slot.2"], "nothing cast yet this turn");
});

/** Magic Missile, then a second one, by the real authority: what each spent and recorded. */
async function castTwice(t, {on=true, slotRecall=null}={}) {
  table(t, {on});
  const definition = {...srdItem("magic-missile-").system.definition, id: "missile", targeting: {type: "single", required: true, count: 1}};
  const {sourceActor, targetToken, action, game} = syntheticRuntimeFixture(t, definition, {targetHealth: 30});
  sourceActor.system.resources.action = {value: 2, max: 2};
  sourceActor.system.pools = slots();
  if ( slotRecall ) sourceActor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([[action.id, action],
    ["recall", {id: "recall", type: "feature", system: {active: true}, flags: {wildpath: {slotRecall}}}]]);
  // Each dart's 1d4 + 1, and Spell Recall's d4: a 1.
  const clients = runtimeClients({game, player: {rollProviders: [{...createTestRollProvider(), execute: request =>
    createTestRollProvider({total: 1 + (request.definition?.modifierTotal ?? 0)}).execute(request)}]}});
  const slot = discoverActionConfigurationChoices({definition, actorSystem: sourceActor.system}).requests[0].options[0].id;
  const use = () => ({...buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}}).intent,
    configuration: {choices: {"spell-slot": slot}}});
  const left = () => [sourceActor.system.pools[0].value, sourceActor.flags?.wildpath?.onceUsed?.["spell-slot"] ?? null];
  await completed(clients, use());
  return {...clients, use, left, sourceActor};
}

test("the authority records the slot with its payment and refuses the second, spending nothing", async t => {
  const {player, gm, use, left} = await castTwice(t);
  assert.deepEqual(left(), [1, TURN]);
  const second = await player.declareActionIntent(use());
  const {status, errors} = gm.getRecord(second.resolutionId).state;
  assert.deepEqual([status, errors[0].code], ["failed", "RESOURCE_UNAVAILABLE"]);
  assert.deepEqual(left(), [1, TURN]);
});

test("off, both are cast and nothing is recorded", async t => {
  const {player, gm, use, left} = await castTwice(t, {on: false});
  await completed({player, gm}, use());
  assert.deepEqual(left(), [0, null]);
});

test("a slot Boon of Spell Recall kept was not expended, so it does not count", async t => {
  const {left} = await castTwice(t, {slotRecall: {dice: {type: "dice", number: 1, faces: 4}, maxLevel: 4}});
  assert.deepEqual(left(), [2, null]);
});

for ( const cast of [false, true] ) test(`Divine Smite counts, the 2014 one (no spell) too: ${cast ? "not offered after a spell with a slot" : "it takes the turn's slot"}`, async t => {
  const smite = {id: "smite", type: "action", name: "Smite", system: {active: true,
    definition: {schemaVersion: 1, id: "action:smite", label: "Smite", tags: ["smite"], costs: {allOf: [{capability: "spell-slot.1", amount: 1}]},
      range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
      damage: [{id: "smite", expression: {type: "constant", value: 4}, damageType: "radiant", provenance: "spell-base"}]},
    ruleElements: [{schemaVersion: 1, id: "smite", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["melee"]}}}]}};
  const {sourceActor, player, gm, intent} = counterattackFixture(t, {reactor: "source", items: [smite], queue: [{natural: 18, total: 22}]});
  table(t);
  sourceActor.system.pools = slots();
  if ( cast ) sourceActor.flags = {wildpath: {onceUsed: {"spell-slot": TURN}}};
  await completed({player, gm}, intent);
  assert.deepEqual([sourceActor.system.pools[0].value, sourceActor.flags.wildpath.onceUsed["spell-slot"]], [cast ? 2 : 1, TURN]);
});

test("while a spell cast with a slot is not yet paid for, its caster's reactions can't spend a second one on a spell", async t => {
  const ward = {id: "ward", type: "action", name: "Ward", system: {active: true,
    definition: {schemaVersion: 1, id: "action:ward", label: "Ward", tags: ["spell"], costs: {allOf: [{capability: "spell-slot.1", amount: 1}]},
      range: {type: "self"}, targeting: {type: "self"}},
    ruleElements: [{schemaVersion: 1, id: "ward", type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}"}}}]}};
  const {sourceActor, game, intent, action} = counterattackFixture(t, {reactor: "source", items: [ward]});
  table(t);
  sourceActor.system.pools = slots();
  const barred = async () => (await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game})).services.reactions
    .resourcesByActor()[sourceActor.uuid].filter(resource => resource.predicate?.not).map(resource => resource.id);
  assert.deepEqual(await barred(), [], "a weapon attack");
  const {tags, configuration} = srdItem("guiding-bolt-").system.definition;
  Object.assign(action.system.definition, {tags, configuration: [{...configuration[0], effects: []}]});
  intent.configuration = {choices: {"spell-slot": discoverActionConfigurationChoices({definition: action.system.definition,
    actorSystem: sourceActor.system}).requests[0].options[0].id}};
  assert.deepEqual(await barred(), ["spell-slot.1", "spell-slot.2"]);
});

test("a counter that wastes the slot expends it, so it counts; Counterspell leaves it", async t => {
  const game = table(t);
  setGlobal(t, "ChatMessage", {create: async () => null});
  const run = async wastes => {
    const written = [];
    const actor = Object.assign(mage({cast: null, items: []}), {update: async updates => { written.push(updates); }});
    await afterCountered({options: {actor}, state: {id: "bolt:1", warnings: [{code: "COUNTERED", reason: "", data: {directive: {data: wastes ? {wastes} : {}}}}],
      actionDefinition: {label: "Bolt", tags: ["spell"], costs: {allOf: [{capability: "spell-slot.1", amount: 1}]}}}}, {game});
    return written.map(updates => updates["flags.wildpath.onceUsed.spell-slot"]);
  };
  assert.deepEqual([await run(true), await run(false)], [[TURN], []]);
});
