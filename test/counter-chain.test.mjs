import {test} from "node:test";
import assert from "node:assert/strict";
import {createTestPromptAdapter} from "../module/adapters/test-prompt-adapter.mjs";
import {createFoundryReactionProvider} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {foundryBeforeStepReaction} from "../module/adapters/foundry-v14-reaction-services.mjs";
import {createFoundryV14TacticalGridAdapter} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {afterActionCancelled, buildFoundryActionUseIntent, preparedSaveInput} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {actorSystemAfterPayments} from "../module/resolvers/resource-resolver.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {actorSystem, fakeActor, counterattackFixture, fakeTokenDocument, runtimeClients, settled, setGlobal, syntheticRuntimeFixture} from "./fixtures/action-runtime.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {srdItem} from "./fixtures/packed.mjs";

// A chain of the SRD's Counterspells through the real authority: who is asked, and what each pays.

const slots = (...values) => values.map((value, index) => ({id: `spell-slot.${index + 3}`, label: `Level ${index + 3} slot`, value, max: 2}));
const system = pools => ({...actorSystem(), defenses: {ac: {value: 10}}, pools, resources: {health: {value: 40, max: 40},
  ...Object.fromEntries(["action", "bonus", "reaction"].map(id => [id, {value: 1, max: 1, spent: 0}]))}});

/** A wizard's bolt (a level 3 slot) at a mage; `ally` adds a second caster beside the wizard. Every save fails unless `saves`. */
async function chain(t, {wizard=slots(2), mage=slots(2), ally=null, saves=[], oneSlot=false, tweak=null}={}) {
  const counterspell = {...srdItem("counterspell"), id: "counterspell"};
  const {configuration} = counterspell.system.definition;
  counterspell.system.definition.save.dc = {value: 15};
  const {scene, sourceActor, targetActor, sourceToken, targetToken, action, game} = syntheticRuntimeFixture(t, {schemaVersion: 1,
    id: "action:bolt", label: "Bolt", tags: ["spell", "component:verbal"], costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1}, configuration,
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "fire", provenance: "spell-base"}]});
  // Two enemies of one base Actor: only their own uuids tell them apart.
  const allyActor = ally ? withFoundryActorSystem(fakeActor(targetActor.id, {system: system(ally)})) : null;
  if ( allyActor ) {
    const token = fakeTokenDocument({id: "ally-token", actor: allyActor, scene, offset: {i: 0, j: 1}, disposition: 1});
    Object.assign(allyActor, {uuid: `${token.uuid}.Actor.${targetActor.id}`, isToken: true, token, tokens: [token]});
    scene.tokens.push(token);
  }
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  sourceToken.disposition = 1;
  Object.assign(sourceActor.system, system(wizard));
  Object.assign(targetActor.system, system(mage));
  targetActor.toObject = () => ({system: structuredClone({...targetActor.system})});
  const creatures = {wizard: sourceActor, mage: targetActor, ...(ally ? {ally: allyActor} : {})};
  for ( const actor of Object.values(creatures) ) {
    actor.items = new (class extends Map { [Symbol.iterator]() { return this.values(); } })([
      ...((actor === sourceActor) ? [[action.id, action]] : []), ["counterspell", counterspell]]);
    if ( actor !== sourceActor ) actor.testUserPermission = user => user?.isGM === true;
    actor.update = async updates => { for ( const [path, value] of Object.entries(updates) ) {
      const keys = path.split(".");
      const last = keys.pop();
      keys.reduce((node, key) => node[key], actor)[last] = value;
    } };
  }
  for ( const user of game.users.values() ) user.active = user.id !== "player-b";
  game.user = game.users.get("gm-a");
  game.wildpath = {reactionServices: createFoundryReactionProvider()};
  if ( oneSlot ) setGlobal(t, "game", Object.assign(game, {combat: {id: "c", round: 1, turn: 0, started: true},
    settings: {get: (scope, key) => key === "oneSpellSlotPerTurn"}}));
  tweak?.({creatures, action, counterspell});
  const lines = [];
  setGlobal(t, "ChatMessage", {create: async data => { lines.push(data.speaker.alias); }});
  const nameOf = request => Object.keys(creatures).find(name => creatures[name].uuid === request.payload.candidates[0].reactor.actorId);
  const asked = [];
  const rolls = [...saves];
  const answers = {
    promptPorts: [createTestPromptAdapter({id: "answers", queue: Array.from({length: 9}, () => request => {
      const options = request.payload.options.filter(option => option.value.decision === "use");
      asked.push([nameOf(request), ...options.map(option => option.metadata.slot?.label ?? "")]);
      return options[0].value;
    })})],
    rollProviders: [{...createTestRollProvider(), execute: request => {
      const natural = rolls.shift() ?? 1;
      return createTestRollProvider({result: {natural, total: natural}}).execute(request);
    }}]
  };
  const {gm, player} = runtimeClients({game, player: answers,
    gm: {...answers, afterCancelled: event => afterActionCancelled(event, {game, fromUuid: async () => null})}});
  const {intent} = buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}});
  const paymentOptionId = "payment-1-1";
  const declared = await player.declareActionIntent({...intent, configuration: {choices: {"spell-slot": {paymentOptionId}}}});
  const {state} = gm.getRecord(declared.resolutionId);
  return {state, asked: asked.map(([name]) => name), offered: asked.map(([, ...labels]) => labels.length), lines,
    left: Object.fromEntries(Object.entries(creatures).map(([name, actor]) => [name, [actor.system.resources.reaction.spent, ...actor.system.pools.map(pool => pool.value)]]))};
}

test("a caster is asked to counter the Counterspell on their own spell, which then lands; each pays once", async t => {
  const {state, asked, left, lines} = await chain(t);
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  assert.deepEqual(asked, ["mage", "wizard"], "never the wizard on the wizard's own spell, nor the mage again");
  assert.deepEqual(left, {wizard: [1, 0], mage: [1, 2]}, "the countered Counterspell wastes its Reaction, not its slot");
  assert.equal(lines.length, 1);
});

test("an ally's counter is not answered by the mage already countering", async t => {
  const {state, asked, left} = await chain(t, {wizard: slots(1), ally: slots(1)});
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  assert.deepEqual(asked, ["mage", "ally"]);
  assert.deepEqual(left, {wizard: [0, 0], mage: [1, 2], ally: [1, 0]});
});

test("the slot a spell is being cast with is not offered again: not at all when it was the last, else only the others", async t => {
  const last = await chain(t, {wizard: slots(1)});
  assert.equal(last.state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.deepEqual([last.asked, last.left], [["mage"], {wizard: [0, 1], mage: [1, 1]}]);
  const higher = await chain(t, {wizard: slots(1, 1)});
  assert.equal(higher.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(higher.state.errors));
  assert.deepEqual([higher.asked, higher.offered], [["mage", "wizard"], [1, 1]]);
  assert.deepEqual(higher.left, {wizard: [1, 0, 0], mage: [1, 2]});
});

test("a counter that is saved against leaves the first Counterspell standing, and both are paid", async t => {
  const {state, left} = await chain(t, {saves: [20, 1]});
  assert.equal(state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.deepEqual(left, {wizard: [1, 1], mage: [1, 1]});
});

for ( const [file, id, pool, child] of [["shield-phbsplShield0000", "action:srd-shield", "spell-slot.1", "completed"], ["counterspell", "action:srd-counterspell", "spell-slot.3", "cancelled"]] ) {
  test(`a mover's ${file.split("-")[0]} answers the attack its step provoked, and is paid for`, async t => {
    const {scene, sourceActor, targetActor, sourceToken, targetToken, game} = counterattackFixture(t, {event: "movement.transition-proposed"});
    // The attack a step provokes, made with a spell (War Caster's).
    const [riposte] = targetActor.items;
    riposte.system.definition.tags = ["spell", "component:verbal"];
    riposte.system.ruleElements[0].data.match = {phase: "interrupt"};
    const item = {...srdItem(file), id: "answer"};
    if ( item.system.definition.save ) item.system.definition.save.dc = {value: 15};
    sourceActor.items = [item];
    sourceToken.disposition = 1;
    const resources = {...sourceActor.system.resources, reaction: {value: 1, max: 1, spent: 0}};
    Object.assign(sourceActor.system, {pools: [{id: pool, value: 2, max: 2}], resources, defenses: {ac: {value: 14}}});
    for ( const token of [sourceToken, targetToken] ) token.toObject = () => ({x: token.x, y: token.y, width: 1, height: 1});
    const supplied = {...createFoundryReactionProvider()({scene, token: sourceToken}), movement: {observers: [{id: targetToken.id, token: targetToken, reachFields: 1}]}};
    const {footprint} = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(sourceToken, {position: sourceToken.toObject()});
    const {event, services} = foundryBeforeStepReaction({game, scene, token: sourceToken, supplied, eventId: "step", prepareSave: preparedSaveInput,
      movement: {movementId: "move", movementKind: "voluntary", movementMode: "walk"},
      step: {transitionIndex: 0, previous: footprint, proposed: footprint, transition: {}, cumulativeCost: 0}});
    const asked = [];
    const answers = {promptPorts: [createTestPromptAdapter({id: "answers", queue: Array.from({length: 4}, () => request => {
      asked.push(request.payload.candidates[0].actionId);
      return request.payload.options[0].value;
    })})], rollProviders: [createTestRollProvider({result: {natural: 14, total: 14}})]};
    const {gm} = runtimeClients({game, player: answers, gm: answers});
    let done = null;
    await gm.resolveTriggeredEvent({event, services, options: {persistencePort: createTestDocumentPersistenceAdapter(), targetActors: services.targetActors},
      onComplete: ({state}) => { done = state; }});
    for ( let tick = 0; (tick < 50) && !done; tick++ ) await settled();
    assert.equal(done?.status, RESOLUTION_STATE_STATUS.COMPLETED);
    assert.deepEqual(asked, ["action:counterattack", id]);
    assert.deepEqual([sourceActor.system.resources.reaction.spent, sourceActor.system.pools[0].value], [1, 1]);
    assert.equal(done.results.reactions[0].childStatus, child);
  });
}

test("a save a reaction to a step forces offers its mover Heroic Inspiration, and is paid for", async t => {
  const {scene, sourceActor, targetActor, sourceToken, targetToken, game} = counterattackFixture(t, {event: "movement.transition-proposed"});
  const [snare] = targetActor.items;
  const {attack, ...definition} = snare.system.definition;
  snare.system.definition = {...definition, save: {ability: "fortitude", dc: {value: 15}},
    damage: [{...definition.damage[0], saveOutcomePolicy: {success: "none"}}]};
  snare.system.ruleElements[0].data.match = {phase: "interrupt"};
  sourceToken.disposition = 1;
  Object.assign(sourceActor, {type: "character", hasPlayerOwner: true, items: []});
  Object.assign(sourceActor.system, {pools: [{id: "heroic-inspiration", label: "Heroic Inspiration", base: 4, value: 1, max: 4, recovery: "none"}]});
  for ( const token of [sourceToken, targetToken] ) token.toObject = () => ({x: token.x, y: token.y, width: 1, height: 1});
  const supplied = {...createFoundryReactionProvider()({scene, token: sourceToken}), movement: {observers: [{id: targetToken.id, token: targetToken, reachFields: 1}]}};
  const {footprint} = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(sourceToken, {position: sourceToken.toObject()});
  const {event, services} = foundryBeforeStepReaction({game, scene, token: sourceToken, supplied, eventId: "step", prepareSave: preparedSaveInput,
    movement: {movementId: "move", movementKind: "voluntary", movementMode: "walk"},
    step: {transitionIndex: 0, previous: footprint, proposed: footprint, transition: {}, cumulativeCost: 0}});
  const answers = {promptPorts: [createTestPromptAdapter({id: "answers", queue: Array.from({length: 4}, () => request => request.payload.options[0].value)})],
    rollProviders: [createTestRollProvider({queue: [{natural: 2, total: 2}, {natural: 18, total: 18}]})]};
  const {gm} = runtimeClients({game, player: answers, gm: answers});
  const before = sourceActor.system.resources.health.value;
  let done = null;
  await gm.resolveTriggeredEvent({event, services, options: {persistencePort: createTestDocumentPersistenceAdapter(), targetActors: services.targetActors},
    onComplete: ({state}) => { done = state; }});
  for ( let tick = 0; (tick < 50) && !done; tick++ ) await settled();
  assert.equal(done?.results.reactions[0].childStatus, "completed", JSON.stringify(done?.errors));
  assert.deepEqual([sourceActor.system.pools[0].value, sourceActor.system.resources.health.value], [0, before], "the reroll saves");
});

test("with one spell slot per turn on, a caster can't counter on the turn they cast with a slot", async t => {
  const {asked, state} = await chain(t, {oneSlot: true});
  assert.equal(state.status, RESOLUTION_STATE_STATUS.CANCELLED);
  assert.deepEqual(asked, ["mage"]);
});

for ( const [oneSlot, asked, what] of [[true, ["wizard", "mage"], "can't be answered with another slot with one a turn on"],
  [false, ["wizard", "mage", "wizard"], "can with it off"]] ) test(`a reaction spell's slot counts before it is paid: a smite countered ${what}`, async t => {
  // The wizard's blow, and a smite on it cast with a slot: a Bonus Action, so the Reaction is still there to counter with.
  const smiting = ({creatures, action, counterspell}) => {
    const blow = action.system.definition;
    delete blow.configuration;
    blow.tags = ["melee"];
    const smite = Object.assign(structuredClone(counterspell), {id: "smite"});
    const {save, counters, ...definition} = smite.system.definition;
    smite.system.definition = {...definition, id: "action:smite", label: "Smite", targeting: {type: "self"},
      costs: {allOf: [{capability: "bonus-action", amount: 1}]}};
    const {data} = smite.system.ruleElements[0];
    delete data.triggerPredicate;
    data.match = {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["melee"]};
    creatures.wizard.items.set("smite", smite);
  };
  assert.deepEqual((await chain(t, {oneSlot, tweak: smiting})).asked, asked);
});

test("actorSystemAfterPayments takes payments off a counted resource and a pool, never below 0", () => {
  const after = actorSystemAfterPayments(system(slots(1, 2)), [{resourceId: "economy.reaction", amount: 1}, {resourceId: "spell-slot.3", amount: 2}]);
  assert.deepEqual([after.resources.reaction, after.resources.action.value, after.pools.map(pool => pool.value)],
    [{value: 0, max: 1, spent: 1}, 1, [0, 2]]);
});
