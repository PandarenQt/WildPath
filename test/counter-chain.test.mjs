import {test} from "node:test";
import assert from "node:assert/strict";
import {createTestPromptAdapter} from "../module/adapters/test-prompt-adapter.mjs";
import {createFoundryReactionProvider} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {repeatSaveDefinition} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {foundryBeforeStepReaction} from "../module/adapters/foundry-v14-reaction-services.mjs";
import {createFoundryV14TacticalGridAdapter} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {afterActionCancelled, buildFoundryActionUseIntent, foundryActionIntentToStagedOptions, preparedSaveInput} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {actorSystemAfterPayments} from "../module/resolvers/resource-resolver.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {actorSystem, fakeActor, counterattackFixture, fakeTokenDocument, runtimeClients, runtimeStatistic, settled, setGlobal, syntheticRuntimeFixture} from "./fixtures/action-runtime.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {Collection} from "./fixtures/collection.mjs";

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
    actor.items = new Collection([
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

test("what goes on with a spell already cast is no cast to counter: a repeated save, a lasting area's trigger", async t => {
  for ( const metadata of [repeatSaveDefinition({key: "hold", name: "Hold", ability: "wits", dc: 13, tags: ["spell"], against: []}).metadata, {fromArea: true}] ) {
    const {state, asked} = await chain(t, {tweak: ({action}) => { action.system.definition.metadata = metadata; }});
    assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
    assert.deepEqual(asked, [], JSON.stringify(metadata));
  }
});

test("a spell cast at a level of its own (a Mage's Fireball, a staff's) is a cast to counter", async t => {
  const fixed = {id: "spell-slot", type: "option", label: "Level", required: true, fromCast: true, effects: [],
    options: [{id: "level-4", label: "4", value: 4, metadata: {castingLevel: 4}}]};
  const {asked} = await chain(t, {tweak: ({action}) => { action.system.definition.configuration = [fixed]; }});
  assert.deepEqual(asked, ["mage", "wizard"]);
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

const INSPIRATION = value => ({id: "heroic-inspiration", label: "Heroic Inspiration", base: 4, value, max: 4, recovery: "none"});

/**
 * player-a's `fighter` (in the reactor's place) answers a step of `mover`, the GM's, with `d20`s in order; `answer` picks among the
 * values each question offers. `npc`: the reactor is the GM's and the mover the character. Returns what was asked of whom.
 */
async function stepAnswered(t, {d20, answer, points=1, npc=false, policy=null, define=null, tweak=null}) {
  const {scene, sourceActor: mover, targetActor: fighter, sourceToken, targetToken, game} = counterattackFixture(t, {event: "movement.transition-proposed"});
  const [counter] = fighter.items;
  counter.system.ruleElements[0].data.match = {phase: "interrupt"};
  if ( policy ) counter.system.ruleElements[0].data.policy = policy;
  define?.(counter.system.definition);
  const [character, monster] = npc ? [mover, fighter] : [fighter, mover];
  Object.assign(character, {type: "character", hasPlayerOwner: true, testUserPermission: user => user?.isGM || (user?.id === "player-a")});
  Object.assign(monster, {type: "npc", hasPlayerOwner: false, testUserPermission: user => user?.isGM === true});
  character.system.pools = [INSPIRATION(points)];
  fighter.toObject = () => ({system: structuredClone({...fighter.system})});
  mover.items = [];
  sourceToken.disposition = 1;
  mover.system.defenses = {ac: {value: 15}};
  for ( const token of [sourceToken, targetToken] ) token.toObject = () => ({x: token.x, y: token.y, width: 1, height: 1});
  tweak?.({mover, fighter, scene, counter});
  const supplied = {...createFoundryReactionProvider()({scene, token: sourceToken}), movement: {observers: [{id: targetToken.id, token: targetToken, reachFields: 1}]}};
  const {footprint} = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(sourceToken, {position: sourceToken.toObject()});
  const {event, services} = foundryBeforeStepReaction({game, scene, token: sourceToken, supplied, eventId: "step", prepareSave: preparedSaveInput,
    movement: {movementId: "move", movementKind: "voluntary", movementMode: "walk"},
    step: {transitionIndex: 0, previous: footprint, proposed: footprint, transition: {}, cumulativeCost: 0}});
  const asked = [];
  const rolls = [...d20];
  const portsOf = who => ({promptPorts: [createTestPromptAdapter({id: who, queue: Array.from({length: 9}, () => request => {
    if ( request.payload.candidates ) return request.payload.options[0].value;
    const values = request.payload.options.map(option => option.value);
    asked.push([who, ...values]);
    return {choices: {[request.payload.id]: answer(values, who)}};
  })})], rollProviders: [{...createTestRollProvider(), execute: request => {
    const natural = rolls.shift();
    return createTestRollProvider({result: {natural, total: natural + (request.expected?.modifierTotal ?? 0)}}).execute(request);
  }}]});
  let child = null;
  const {gm} = runtimeClients({game, player: portsOf("player"), gm: {...portsOf("gm"), afterChildCompleted: ({state}) => { child = state; }}});
  let done = null;
  const health = mover.system.resources.health.value;
  await gm.resolveTriggeredEvent({event, services, options: {persistencePort: createTestDocumentPersistenceAdapter(), targetActors: services.targetActors},
    onComplete: ({state}) => { done = state; }});
  for ( let tick = 0; (tick < 80) && !done; tick++ ) await settled();
  assert.equal(done?.results.reactions?.[0]?.childStatus, "completed", JSON.stringify([asked, done?.errors, done?.trace?.at(-1)]));
  return {asked, rolls, points: character.system.pools[0].value, lost: health - mover.system.resources.health.value,
    check: child?.results.checkResolution ?? null, fighter, mover};
}

const spend = values => values.find(value => value.startsWith("spend:")) ?? "keep";

for ( const policy of ["ask", "always"] ) test(`a missed Opportunity Attack offers its attacker's own Heroic Inspiration, its reaction set to ${policy}`, async t => {
  const {asked, rolls, points, lost, fighter} = await stepAnswered(t, {d20: [2, 18], answer: spend, points: 2, policy});
  assert.deepEqual(asked, [["player", `spend:${fighter.uuid}`, "keep"]], "its player, once");
  assert.deepEqual([rolls.length, points, lost], [0, 1, 3], "one point, and the reroll hits");
});

test("a declined Heroic Inspiration on a reaction's attack costs nothing, and a hit asks nobody", async t => {
  const kept = await stepAnswered(t, {d20: [2], answer: () => "keep"});
  assert.deepEqual([kept.asked.length, kept.points, kept.lost], [1, 1, 0]);
  const hit = await stepAnswered(t, {d20: [18], answer: spend});
  assert.deepEqual([hit.asked.length, hit.points, hit.lost], [0, 1, 3]);
});

test("a monster's Opportunity Attack asks the GM whether a character's Heroic Inspiration rerolls it", async t => {
  const {asked, points, lost, mover} = await stepAnswered(t, {npc: true, d20: [18, 2], answer: spend});
  assert.deepEqual(asked, [["gm", `spend:${mover.uuid}`, "keep"]]);
  assert.deepEqual([points, lost], [0, 0], "the character pays, and the reroll misses");
});

test("a reaction's attack takes its creature's added die, which is then spent", async t => {
  const {asked, lost, points, fighter} = await stepAnswered(t, {d20: [12, 5], answer: values => values.find(value => value.startsWith("add:")) ?? "keep",
    tweak: ({fighter}) => {
      const effect = {id: "bardic", name: "Bardic Inspiration", disabled: false, statuses: new Set(),
        flags: {wildpath: {conditionEffect: {conditionId: "bardic", metadata: {addDie: {faces: 6}}}}}};
      fighter.effects = new Collection([["bardic", effect]]);
    }});
  assert.deepEqual(asked, [["player", `spend:${fighter.uuid}`, "add:bardic", "keep"]]);
  assert.deepEqual([lost, points, fighter.effects.get("bardic").deleted], [3, 1, true], "12 + 5 hits, the die is gone, the point is kept");
});

for ( const spends of [true, false] ) test(`a riposte ${spends ? "never offers the point the attack it answers spent" : "offers the point the attack it answers left"}`, async t => {
  const {sourceActor, targetActor, game, intent} = counterattackFixture(t);
  Object.assign(sourceActor, {hasPlayerOwner: false});
  Object.assign(targetActor, {type: "character", hasPlayerOwner: true, testUserPermission: user => user?.isGM || (user?.id === "player-a")});
  targetActor.system.pools = [INSPIRATION(1)];
  targetActor.toObject = () => ({system: structuredClone({...targetActor.system})});
  sourceActor.system.defenses = {ac: {value: 15}};
  const asked = [];
  const rolls = spends ? [18, 17, 2] : [18, 2, 16];
  const portsOf = who => ({promptPorts: [createTestPromptAdapter({id: who, queue: Array.from({length: 9}, () => request => {
    if ( request.payload.candidates ) return request.payload.options[0].value;
    asked.push(who);
    return {choices: {[request.payload.id]: ((who === "gm") && !spends) ? "keep" : spend(request.payload.options.map(option => option.value))}};
  })})], rollProviders: [{...createTestRollProvider(), execute: request => {
    const natural = rolls.shift();
    return createTestRollProvider({result: {natural, total: natural + (request.expected?.modifierTotal ?? 0)}}).execute(request);
  }}]});
  const {gm, player} = runtimeClients({game, player: portsOf("player"), gm: portsOf("gm")});
  const declared = await player.declareActionIntent(intent);
  const {state} = gm.getRecord(declared.resolutionId);
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  assert.deepEqual([asked, rolls, targetActor.system.pools[0].value], [spends ? ["gm"] : ["gm", "player"], [], 0]);
});

for ( const heard of [true, false] ) test(`a reaction that breaks as it is chosen tells its chooser once, beside ${heard ? "whoever hears of the Trigger it answers" : "the user it answers"}`, async t => {
  const {targetActor, game, intent} = counterattackFixture(t);
  Object.assign(targetActor, {hasPlayerOwner: true, testUserPermission: user => user?.isGM || (user?.id === "player-a")});
  targetActor.items[0].system.ruleElements[0].data.policy = "ask";
  const told = [], failures = [];
  const ports = who => ({logger: {warn() {}, error() {}, debug() {}}, notify: ({error}) => error && told.push([who, error.reason]),
    promptPorts: [createTestPromptAdapter({id: who, queue: Array.from({length: 3}, () => request => request.payload.options[0].value)})],
    rollProviders: [{...createTestRollProvider(), execute: request => createTestRollProvider({result: {natural: 18,
      total: 18 + (request.expected?.modifierTotal ?? 0)}}).execute(request)}]});
  const {gm} = runtimeClients({game, gm: ports("gm"), player: ports("player")});
  const resolved = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  resolved.services.reactions.createChildState = () => { throw new Error("broken"); };
  // The player's own Trigger, whose failure only `onFailure` hears, or the GM's Action.
  await gm.resolveAuthorityAction({resolutionId: "run", resolved, initiatorUserId: heard ? "player-a" : "gm-a",
    ...(heard ? {onFailure: error => failures.push(error.reason)} : {})});
  for ( let tick = 0; tick < 20; tick++ ) await settled();
  assert.deepEqual([told.sort(), failures], heard ? [[["player", "broken"]], ["broken"]] : [[["gm", "broken"], ["player", "broken"]], []]);
});

test("the Concentration save an Opportunity Attack's damage forces offers its creature's Heroic Inspiration", async t => {
  const {asked, rolls, points, lost, mover} = await stepAnswered(t, {npc: true, d20: [18, 2, 16], answer: (values, who) => ((who === "gm") ? "keep" : spend(values)),
    tweak: ({mover}) => {
      const bless = {id: "bless", uuid: "Effect.bless", name: "Bless", disabled: false, statuses: new Set(),
        flags: {wildpath: {conditionEffect: {conditionId: "bless", concentration: {sourceRef: mover.uuid}}}}};
      bless.toObject = () => ({_id: bless.id, name: bless.name, flags: bless.flags});
      mover.effects = new Collection([["bless", bless]]);
    }});
  assert.deepEqual(asked.map(([who]) => who), ["gm", "player"], "the GM for the monster's hit, the mover's player for its save");
  assert.deepEqual([rolls.length, points, lost, mover.effects.get("bless").deleted], [0, 0, 3, undefined], "the reroll keeps it");
});

test("a reaction's own ability check is rolled with its creature's bonus and offers its Heroic Inspiration", async t => {
  const {asked, points, check} = await stepAnswered(t, {d20: [2, 11], answer: spend,
    define: definition => {
      delete definition.attack;
      delete definition.damage;
      definition.check = {skill: "athletics", dc: {value: 14}};
    },
    tweak: ({fighter}) => { fighter.getStatistic = domains => runtimeStatistic([domains].flat()[0], 4); }});
  assert.equal(asked.length, 1);
  assert.equal(points, 0);
  assert.deepEqual([check.roll.total, check.success], [15, true], "11 + 4 against 14");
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

for ( const [natural, status, slot] of [[16, "CANCELLED", 1], [15, "COMPLETED", 1]] ) {
  test(`Slow: a spell with a Somatic component fails on a d20's ${natural >= 16 ? "16, its slot spent" : "15 not"}, with no Reaction to take`, async t => {
    const slowed = srdItem("slow-phbsplSlow").system.definition.effects[0];
    const slow = somatic => ({creatures, action}) => {
      action.system.definition.tags = ["spell", "component:verbal", ...(somatic ? ["component:somatic"] : [])];
      creatures.mage.items.delete("counterspell");
      creatures.wizard.effects = [{id: "slowed", name: "Slowed", disabled: false, statuses: new Set(), flags: {}, system: {ruleElements: slowed.ruleElements}}];
    };
    const {state, left} = await chain(t, {saves: [natural], tweak: slow(true)});
    assert.equal(state.status, RESOLUTION_STATE_STATUS[status], JSON.stringify(state.errors));
    assert.deepEqual(left.wizard, [0, slot]);
    assert.equal((await chain(t, {saves: [20], tweak: slow(false)})).state.status, RESOLUTION_STATE_STATUS.COMPLETED, "no Somatic component");
  });
}

test("actorSystemAfterPayments takes payments off a counted resource and a pool, never below 0", () => {
  const after = actorSystemAfterPayments(system(slots(1, 2)), [{resourceId: "economy.reaction", amount: 1}, {resourceId: "spell-slot.3", amount: 2}]);
  assert.deepEqual([after.resources.reaction, after.resources.action.value, after.pools.map(pool => pool.value)],
    [{value: 0, max: 1, spent: 1}, 1, [0, 2]]);
});
