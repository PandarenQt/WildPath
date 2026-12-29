import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryAutomationDispatcher, repeatSaveGroups} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {applyItemOutcomes} from "../module/adapters/foundry-v14-item-outcomes.mjs";
import {createFoundryPersistentAreas} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {createFoundryReactionProvider} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {collectReactionWindows, createAutomationEvent, hoursPassed, inRounds} from "../module/helpers/automation-events.mjs";
import {evaluateRuleElement, summonRulesFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {pickEligible} from "../module/resolvers/reaction-resolver.mjs";
import {redirectCandidates} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {withEventNumbers} from "../module/helpers/value-expressions.mjs";
import {v14Dimensions, v14SquareGrid} from "./fixtures/foundry-grids.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

/** A square 100-px, 5-ft grid Scene of 1x1 creature Tokens, `[id, column, {disposition, size, ...actor}]`, in one row. */
function scene(creatures) {
  const place = {id: "scene", regions: [], walls: [], grid: v14SquareGrid(),
  dimensions: {...v14Dimensions(), sceneRect: {contains: () => true}}};
  const list = creatures.map(([id, column, {disposition=1, size="medium", system={}, ...extra}={}]) => {
    const actor = {id, uuid: `Actor.${id}`, documentName: "Actor", statuses: new Set(), items: [], effects: [], ...extra,
      system: {...system, traits: {size}, details: {size}, size}};
    const token = {id, uuid: `Scene.scene.Token.${id}`, x: column * 100, y: 0, width: 1, height: 1, elevation: 0, disposition, parent: place, actor,
      getCenterPoint: (p=token) => ({x: p.x + 50, y: p.y + 50}), getOccupiedGridSpaceOffsets: (p=token) => [{i: p.y / 100, j: p.x / 100}]};
    actor.getDependentTokens = () => [token];
    actor.toObject = () => ({system: actor.system});
    return token;
  });
  place.tokens = Object.assign(list, {get: id => list.find(token => token.id === id)});
  return place;
}

/** The dispatcher of the active GM, and what it ran: `[Action id, the Token ids it acts on]`. */
function dispatcher() {
  const ran = [];
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, logger: {warn() {}},
    coordinator: {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed"}}); return {ok: true}; }},
    resolveAction: async ({intent, action}) => { ran.push([action.id, intent.targetRefs.map(ref => ref.tokenId)]); return {ok: true}; }});
  return {automation, ran};
}

const trigger = (data, action={}) => ({schemaVersion: 1, id: "rule", type: "Trigger", data: {event: "turn.ended", ...data,
  action: {id: "action:pulse", label: "Pulse", costs: {allOf: []}, ...action}}});
const charm = (...rules) => ({id: "charm", type: "gear", name: "Charm", system: {active: true, ruleElements: rules}});
/** An effect with `status` its holder has from `giver`. */
const bound = (status, giver) => ({id: `${status}-${giver}`, name: status, statuses: new Set([status]), flags: {wildpath: {conditionEffect: {sourceRef: `Actor.${giver}`}}}});

test("an automatic Trigger's around acts only on the creatures its Action's targeting allows: willing, no larger, held by it", async () => {
  const reached = async (targeting, around={}) => {
    const place = scene([["bearer", 5, {items: [charm(trigger({around: {radius: 10, ...around}}, {targeting: {type: "multiple", ...targeting}}))]}],
      ["friend", 6], ["neutral", 4, {disposition: 0}], ["foe", 7, {disposition: -1, effects: [bound("grappled", "bearer")]}],
      ["ogre", 3, {disposition: -1, effects: [bound("grappled", "someone")]}], ["far", 20]]);
    place.tokens.get("ogre").width = place.tokens.get("ogre").height = 2;
    const {automation, ran} = dispatcher();
    const token = place.tokens.get("bearer");
    await automation.dispatch("turn.ended", {actor: token.actor, token});
    return ran[0]?.[1].toSorted() ?? null;
  };
  assert.deepEqual(await reached({}), ["foe", "friend", "neutral", "ogre"], "without a limit everyone, as before");
  assert.deepEqual(await reached({notHostile: true}), ["friend", "neutral"], "a heal reaches no enemy");
  assert.deepEqual(await reached({maxSize: "medium"}), ["foe", "friend", "neutral"]);
  assert.deepEqual(await reached({maxSizeAboveSource: 0}), ["foe", "friend", "neutral"]);
  assert.deepEqual(await reached({sourceCondition: "grappled"}), ["foe"], "grappled by it, not by another");
  assert.deepEqual(await reached({notHostile: true}, {includeSelf: true}), ["bearer", "friend", "neutral"]);
  assert.equal(await reached({notHostile: true, sourceCondition: "grappled"}), null, "nobody left: nothing runs");
});

test("around.on others reads its condition beside its radius, its Action's limits, and asks only while it can be paid", async () => {
  const ran = async ({around={}, targeting={}, reaction=1, column=6, holder="bearer"}={}) => {
    const place = scene([["mover", column, {disposition: -1, effects: [bound("grappled", holder)]}],
      ["bearer", 5, {system: {resources: {reaction: {value: reaction, max: 1}}, pools: []},
        items: [charm(trigger({around: {on: "others", radius: 10, ...around}}, {targeting: {type: "single", ...targeting},
          costs: {allOf: [{capability: "reaction", amount: 1}]}}))]}]]);
    const {automation, ran} = dispatcher();
    const token = place.tokens.get("mover");
    await automation.dispatch("turn.ended", {actor: token.actor, token});
    return ran.length;
  };
  assert.equal(await ran(), 1, "as before");
  assert.equal(await ran({reaction: 0}), 0, "its reaction is spent: not asked");
  assert.equal(await ran({targeting: {notHostile: true}}), 0);
  assert.equal(await ran({around: {condition: "grappled", from: "it"}}), 1);
  assert.equal(await ran({around: {condition: "grappled", from: "it"}, holder: "someone"}), 0, "held by another");
  assert.equal(await ran({around: {condition: "grappled", from: "it"}, column: 15}), 0, "beyond its radius");
  assert.equal(await ran({around: {condition: "grappled", from: "it", radius: undefined}, column: 15}), 1, "no radius: wherever it is");
});

/** Lets the answers that nobody awaits run. */
const settled = () => new Promise(resolve => setImmediate(resolve));

test("around.on others answers another creature dropping to 0, dying or healed, on it or on its own creature", async () => {
  const ran = async (event, {around={}, action={}, column=6, bearer={}, statuses=[]}={}) => {
    const place = scene([["fallen", column, {disposition: -1, statuses: new Set(statuses)}],
      ["bearer", 5, {system: {resources: {}, pools: [{id: "embers", label: "Embers", value: 1, max: 1}]}, items: [charm(trigger({event, around: {on: "others", radius: 10, ...around}}, action))], ...bearer}]]);
    const {automation, ran} = dispatcher();
    const token = place.tokens.get("fallen");
    await automation.dispatch(event, {actor: token.actor, token, data: {amount: 4}});
    await settled();
    return ran.map(([, targets]) => targets.join());
  };
  const dead = {statuses: ["dead"]};
  assert.deepEqual(await ran("creature.died", dead), ["fallen"], "on the dead creature");
  assert.deepEqual(await ran("creature.died", {...dead, action: {targeting: {type: "self"}}}), ["bearer"], "on itself");
  assert.deepEqual(await ran("creature.downed"), ["fallen"]);
  assert.deepEqual(await ran("healing.received"), ["fallen"]);
  assert.deepEqual(await ran("creature.died", {...dead, column: 15}), [], "too far");
  assert.deepEqual(await ran("creature.died", {...dead, action: {targeting: {type: "self", notHostile: true}}}), [], "an enemy's death, not a friend's");
  assert.deepEqual(await ran("creature.died", {...dead, bearer: {statuses: new Set(["dead"])}}), [], "itself dead");
  assert.deepEqual(await ran("damage.taken"), [], "no event others answer");
});

test("an answer to another's death is not awaited, and one spent by an earlier death is not paid twice", async () => {
  const place = scene([["fallen", 6], ["bearer", 5, {system: {resources: {}, pools: [{id: "embers", label: "Embers", value: 1, max: 1}]}}]]);
  const bearer = place.tokens.get("bearer").actor;
  const feast = {event: "creature.died", around: {on: "others", radius: 10}};
  bearer.items = ["first", "second"].map(id => ({...charm({...trigger(feast, {targeting: {type: "self"}, costs: {allOf: [{capability: "embers", amount: 1}]}}), id}), id}));
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const ran = [];
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, logger: {warn() {}},
    coordinator: {resolveAuthorityAction: async ({resolutionId, onComplete}) => { ran.push(resolutionId); await held; bearer.system.pools[0].value = 0; onComplete({state: {status: "completed"}}); return {ok: true}; }},
    resolveAction: async () => ({ok: true})});
  const token = place.tokens.get("fallen");
  await automation.dispatch("creature.died", {actor: token.actor, token, key: "blow:healed:1"});
  await settled();
  assert.equal(ran.length, 1, "the death went on while the first answer waits");
  assert.match(ran[0], /:healed:/, "keyed by its event, so healing that heals does not loop");
  release();
  await settled();
  assert.equal(ran.length, 1, "nothing left to pay the second");
  bearer.system.pools[0].value = 9;
  const again = automation.dispatch("creature.died", {actor: token.actor, token, key: "blow:2"});
  bearer.statuses = new Set(["dead"]);
  await again;
  await settled();
  assert.equal(ran.length, 2, "its creature died meanwhile: the second answer is not given");
});

test("a round Trigger answers from its round on, every so many, for each living creature in the fight once", async () => {
  const numbers = rounds => [1, 2, 3, 4, 5, 6].filter(round => inRounds(rounds, round));
  assert.deepEqual([numbers(), numbers({from: 4}), numbers({every: 3}), numbers({from: 2, every: 3})], [[1, 2, 3, 4, 5, 6], [4, 5, 6], [3, 6], [2, 5]]);
  const pulse = () => ({items: [charm(trigger({event: "round.started", rounds: {from: 2}}, {targeting: {type: "self"}}))]});
  const place = scene([["bearer", 1, pulse()], ["corpse", 2, {...pulse(), statuses: new Set(["dead"])}], ["bystander", 3]]);
  const {automation, ran} = dispatcher();
  const fight = [...place.tokens, place.tokens.get("bearer")].map(token => ({actor: token.actor, token}));
  await automation.onRound("round.started", 1, fight);
  assert.deepEqual(ran, []);
  await automation.onRound("round.started", 2, fight);
  await automation.onRound("round.ended", 2, fight);
  assert.deepEqual(ran.map(([, targets]) => targets), [["bearer"]]);
});

test("a Trigger at an hour runs once each time the clock passes it, however far time jumps, and counts nothing on", async () => {
  const hours = count => count * 3600;
  assert.deepEqual([hoursPassed(6, hours(1), hours(6)), hoursPassed(6, hours(1), hours(7)), hoursPassed(0, hours(48), hours(50)), hoursPassed(0, hours(2), hours(1))], [1, 0, 2, 1]);
  assert.equal(hoursPassed(5, hours(20), hours(20), {hoursPerDay: 10, minutesPerHour: 60, secondsPerMinute: 60}), 2, "a shorter day");
  const dawn = scene([["bearer", 1, {items: [charm(trigger({event: "time.elapsed", at: 6}, {targeting: {type: "self"}}))]}]]);
  const ran = [];
  const updates = [];
  dawn.tokens[0].actor.items[0].update = async data => updates.push(data);
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: [dawn]}, logger: {warn() {}},
    coordinator: {resolveAuthorityAction: async ({resolutionId, onComplete}) => { ran.push(resolutionId); onComplete({state: {status: "completed"}}); return {ok: true}; }},
    resolveAction: async () => ({ok: true})});
  await automation.onWorldTime(hours(3), hours(5));
  assert.equal(ran.length, 0);
  await automation.onWorldTime(hours(1), hours(6));
  assert.equal(ran.length, 1);
  await automation.onWorldTime(hours(72), hours(78));
  assert.deepEqual([ran.length, new Set(ran).size, updates], [4, 4, []]);
});

test("a round's rounds and an hour's at are refused in any other shape or on another event", () => {
  const taken = data => evaluateRuleElement({schemaVersion: 1, id: "rule", type: "Trigger", data}).ok;
  const every = {value: 1, units: "hours"};
  for ( const data of [{event: "round.started"}, {event: "round.ended", rounds: {from: 3, every: 2}}, {event: "time.elapsed", at: 0}, {event: "time.elapsed", every}] ) assert.equal(taken(data), true, JSON.stringify(data));
  for ( const data of [{event: "round.ended", rounds: 3}, {event: "round.ended", rounds: {from: 0}}, {event: "round.ended", rounds: {until: 3}}, {event: "turn.started", rounds: {from: 2}},
    {event: "time.elapsed"}, {event: "time.elapsed", at: 24}, {event: "time.elapsed", at: "dawn"}, {event: "time.elapsed", at: 6, every}, {event: "turn.started", at: 6}] ) assert.equal(taken(data), false, JSON.stringify(data));
});

test("damage repeats no save of an effect its own Action, or a reaction to it, gave", async t => {
  const cursed = {id: "cursed", name: "Cursed", flags: {wildpath: {conditionEffect: {metadata: {resolutionIds: ["child", "hit"],
    repeatSave: {onDamage: true, ability: "wits", dc: 12}}}}}};
  assert.equal(repeatSaveGroups([cursed], "damage.taken", "hit").length, 0);
  assert.equal(repeatSaveGroups([cursed], "damage.taken", "next").length, 1);
  assert.equal(repeatSaveGroups([cursed], "damage.taken").length, 1, "damage of no Action");
  // The dying rules name the Action that dealt it.
  const raised = [];
  restoreGlobals(t, "game");
  globalThis.game = {wildpath: {automation: {dispatch: async (type, {data}) => raised.push([type, data.resolutionId])}}};
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: []}, coordinator: {}, resolveAction: async () => ({ok: false})});
  const hurt = {type: "npc", uuid: "Actor.hurt", system: {resources: {health: {value: 5, max: 9}}}, items: [], effects: [cursed], flags: {}};
  const plan = {from: 9, to: 5, max: 9, amount: 4, metadata: {damageResult: {byDamageType: {fire: 4}}}};
  await dying.afterResolution({options: {targetActors: {"Actor.hurt": hurt}}, state: {id: "hit", mutationPlans: [{type: "durabilityDamage",
    target: {actorRef: "Actor.hurt", uuid: "Actor.hurt"}, plan}]}});
  assert.deepEqual(raised, [["damage.taken", "hit"]]);
});

test("a reaction's cost read from its own pool is offered while that pool pays it", () => {
  const offered = embers => {
    const reaction = {schemaVersion: 1, id: "flare", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", targetTokenId: "{self}"}, action: {id: "action:flare", label: "Flare", targeting: {type: "single", required: true, count: 1},
        costs: {allOf: [{capability: "embers", amountExpression: {type: "max", terms: [1, {type: "resource-current", resource: "embers"}]}}]}}}};
    const pools = [{id: "embers", label: "Embers", value: embers, max: 5}];
    const place = scene([["attacker", 1], ["keeper", 2, {items: [charm(reaction)], system: {resources: {}, pools}}]]);
    const {reactions} = createFoundryReactionProvider({resolve: () => null})({scene: place, token: place.tokens.get("attacker")});
    const event = createAutomationEvent({id: "e", type: "attack.hit", phase: "interrupt", source: {tokenId: "attacker"}, targets: [{tokenId: "keeper"}]});
    return collectReactionWindows({triggers: reactions.triggers, event, context: reactions.context({event}),
      resourcesByActor: {"Actor.keeper": [{id: "embers", current: embers, maximum: 5, paymentCapabilities: ["embers"]}]}}).windows.length;
  };
  assert.deepEqual([offered(3), offered(0)], [1, 0]);
});

test("a reaction's own Action on a Trigger counts the pieces its creature wears", () => {
  const parry = {kind: "reaction", event: "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}"}, action: {id: "action:parry", label: "Parry", costs: {allOf: []},
    targeting: {type: "self"}, healing: [{id: "h", expression: {type: "item-count", items: ["ember-ring"]}}]}};
  const ring = {id: "ring", type: "gear", name: "Ring", system: {active: true}, flags: {wildpath: {source: {identifier: "ember-ring"}}}};
  const place = scene([["attacker", 1], ["keeper", 2, {items: [ring, charm({schemaVersion: 1, id: "rule", type: "Trigger", data: parry})]}]]);
  const {reactions} = createFoundryReactionProvider({resolve: () => null})({scene: place, token: place.tokens.get("attacker")});
  const [found] = reactions.triggers.filter(entry => entry.reaction.actionId === "action:parry");
  assert.deepEqual((found.action ?? found.reaction.action).healing[0].expression, {type: "constant", value: 1});
});

test("an automatic Trigger whose cost counts its creature's pieces runs while its pool pays that many", async () => {
  const piece = identifier => ({id: identifier, type: "gear", name: identifier, system: {active: true}, flags: {wildpath: {source: {identifier}}}});
  const ran = async value => {
    const flare = trigger({}, {targeting: {type: "self"}, costs: {allOf: [{capability: "embers",
      amountExpression: {type: "item-count", items: ["ember-ring", "ember-cloak"]}}]}});
    const place = scene([["bearer", 1, {system: {resources: {}, pools: [{id: "embers", label: "Embers", value, max: 5}]}, items: [piece("ember-ring"), piece("ember-cloak"), charm(flare)]}]]);
    const {automation, ran} = dispatcher();
    await automation.dispatch("turn.ended", {actor: place.tokens[0].actor, token: place.tokens[0]});
    return ran.length;
  };
  assert.deepEqual([await ran(2), await ran(1)], [1, 0]);
});

test("every number of an event is written into an amount: Hit Points, a list's length, the answering creature's own; a missing one is not", () => {
  const amount = path => ({id: "a", healing: [{expression: {type: "context", path}}]});
  const event = {source: {tokenId: "foe"}, data: {health: {from: 20, to: 8, max: 30}, attackResults: [{margin: 4}], relations: {
    ward: {damage: 5, distance: 10, health: {from: 9, to: 4, max: 12}}}}};
  const read = (path, tokenId=null) => withEventNumbers(amount(path), event, tokenId).healing[0].expression.value;
  assert.deepEqual([read("event.data.health.to"), read("event.data.health.to", "ward"), read("event.data.relations.{self}.distance", "ward"),
    read("event.data.attackResults.0.margin"), read("event.data.attackResults.length"), read("event.data.health.gone")], [8, 4, 10, 4, 1, undefined]);
});

test("a granting row in a reaction's Action, or in a Trigger an effect holds, finds its Item", async () => {
  const log = [];
  const item = (id, type, extra={}) => ({id, type, name: id, actor: null, delete: async () => log.push(id), ...extra, system: {quantity: 1, ...extra.system}});
  const items = [item("ward", "gear"), item("gem", "gear"), item("flash", "action", {flags: {wildpath: {grantedBy: "gem"}}, system: {definition: {id: "action:flash"}}}), item("training", "feature")];
  const actor = {uuid: "Actor.a", name: "Ada", items: Object.assign(items, {get: id => items.find(entry => entry.id === id)}),
    effects: [{id: "glow", flags: {wildpath: {conditionEffect: {originRef: "uuid:Actor.a.Item.flash"}}}}]};
  for ( const entry of items ) entry.actor = actor;
  const fromUuid = async uuid => ((uuid === "Actor.a.Item.flash") ? actor.items.get("flash") : null);
  const run = (triggerId, actionId="action:inline", options={}) => applyItemOutcomes({options: {actor, ...options}, state: {metadata: {triggerId}, actionDefinition: {id: actionId},
    results: {itemOutcomes: [{item: "granting", outcome: "destroy"}]}}}, {fromUuid, game: {users: []}});
  await run("reaction:tok:ward:rule");
  await run("reaction:tok:flash:rule", "action:flash");
  await run("reaction:tok:training:rule", "action:flash");
  await run("reaction:tok:glow-rule:rule");
  await run(null, "action:inline", {item: actor.effects[0]});
  assert.deepEqual(log, ["ward", "gem", "gem", "gem", "gem"], "its gear; its Action's gear; the Action it names; its effect's origin, twice");
  const notices = [];
  const previous = globalThis.ui;
  globalThis.ui = {notifications: {warn: text => notices.push(text), error: text => notices.push(text)}};
  try { await run("reaction:tok:training:rule"); } finally { globalThis.ui = previous; }
  assert.equal(log.length, 5, "a feature is no Item to destroy");
});

test("a reaction's targeting.eligible is judged on the creature its event fixes, and on those it may pick", () => {
  const humanoid = {equals: {path: "actor.system.details.type", value: "humanoid"}};
  const offered = (type, targetChoice) => {
    const parry = {schemaVersion: 1, id: "parry", type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {targetTokenId: "{self}"},
      action: {schemaVersion: 1, id: "action:parry", label: "Parry", costs: {allOf: []}, ...(targetChoice ? {targetChoice} : {}),
        targeting: {type: "single", required: true, count: 1, eligible: humanoid}}}};
    const place = scene([["guard", 5, {items: [charm(parry)]}], ["foe", 6, {disposition: -1}]]);
    place.tokens.get("foe").actor.system.details.type = type;
    const {reactions} = createFoundryReactionProvider({resolve: () => null})({scene: place, token: place.tokens.get("foe")});
    const event = {type: "attack.hit", source: {tokenId: "foe"}, targets: [{tokenId: "guard"}]};
    return evaluatePredicate(reactions.triggers.find(entry => entry.reaction.actionId === "action:parry").predicate, {event, ...reactions.context({event})}).ok;
  };
  assert.deepEqual([offered("humanoid"), offered("ooze")], [true, false]);
  const pick = {from: "creatures", range: 10};
  assert.deepEqual([offered("humanoid", pick), offered("ooze", pick)], [true, false]);
  assert.deepEqual(pickEligible({targeting: {eligible: humanoid}, targetChoice: {...pick, eligible: {bloodied: true}}}), {all: [{bloodied: true}, humanoid]});
  // Its own creature, which a pick may include, is judged by `targeting.eligible` too.
  const place = scene([["guard", 5]]);
  const own = eligible => redirectCandidates(place, {}, {}, {tokenIds: ["guard"], eligible}).length;
  assert.deepEqual([own(null), own(humanoid)], [1, 0]);
});

test("a rest's Triggers know their creature's Token, on the GM's client and from a Player's report", async () => {
  const place = scene([["cook", 5, {items: [charm(trigger({event: "rest.completed", around: {radius: 10}}, {targeting: {type: "multiple", notHostile: true}}))]}],
    ["friend", 6], ["foe", 7, {disposition: -1}]]);
  const {actor} = place.tokens.get("cook");
  actor.testUserPermission = () => true;
  const {ran, automation} = dispatcher();
  await automation.report("rest.completed", {actor, data: {restType: "shortRest"}});
  assert.deepEqual(ran, [["action:pulse", ["friend"]]]);
  const reported = dispatcher();
  const query = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, logger: {warn() {}}, fromUuid: () => actor,
    coordinator: {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed"}}); return {ok: true}; }},
    resolveAction: async ({intent}) => { reported.ran.push(intent.targetRefs.map(ref => ref.tokenId)); return {ok: true}; }});
  await query.handleQuery({type: "rest.completed", actorUuid: "Actor.cook", data: {restType: "shortRest"}}, {user: {id: "player"}});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(reported.ran, [["friend"]]);
});

test("a rest no GM hears of names the automatic Actions that did not run, and says nothing for a creature without any", async t => {
  const place = scene([["cook", 5, {items: [charm(trigger({event: "rest.completed", around: {radius: 10}}, {targeting: {type: "multiple", notHostile: true}}))]}], ["friend", 6]]);
  const told = [];
  const previous = globalThis.ui;
  globalThis.ui = {notifications: {warn: text => told.push(text)}};
  t.after(() => { globalThis.ui = previous; });
  const rests = async (id, activeGM) => {
    told.length = 0;
    const automation = createFoundryAutomationDispatcher({game: {user: {id: "player"}, users: {activeGM}, i18n: {format: (key, {actions}) => `${key}: ${actions}`}},
      logger: {warn() {}}, fromUuid: () => null, coordinator: {}, resolveAction: null});
    await automation.report("rest.completed", {actor: place.tokens.get(id).actor, data: {restType: "longRest"}});
    return told.length;
  };
  assert.equal(await rests("cook", null), 1);
  assert.match(told[0], /^WILDPATH\.NOTIFY\.AutomationNoGM: ./u);
  assert.equal(await rests("cook", {id: "gm", query: async () => { throw new Error("timed out"); }}), 1, "a GM still loading");
  assert.equal(await rests("cook", {id: "gm", query: async () => ({ok: true})}), 0);
  assert.equal(await rests("friend", null), 0);
});

test("an area lasting to its caster's turn end answers that turn's end once more, then ends; one ending at a turn start is gone first", async () => {
  const run = async (at, on=at) => {
    const place = scene([["caster", 0], ["foe", 3]]);
    const act = id => ({id, label: id, costs: {allOf: []}, targeting: {type: "single"}});
    const region = {id: "mist", parent: place, shapes: [], flags: {wildpath: {area: {schemaVersion: 1, label: "Mist", actionDefinitionId: "action:mist", topology: "square",
      fields: [{x: 0, y: 0}, {x: 0, y: 3}], shape: "radial", size: 10, attached: false, band: {bottom: null, top: null}, sourceTokenId: "caster", sourceActorRef: "Actor.caster",
      createdAt: null, applied: {}, persistence: {oncePerTurn: false, concentration: false, duration: null, clock: {at, ends: 2},
        triggers: [{on: [on], action: act("action:own")}, {on: [on], turnOf: "source", action: act("action:all")}]}}}},
    async update(changes) {
      for ( const [path, value] of Object.entries(changes) ) {
        const keys = path.split("."), last = keys.pop();
        keys.reduce((node, key) => (node[key] ??= {}), this)[last] = value;
      }
    },
    async delete() { log.push("ended"); place.regions.splice(place.regions.indexOf(this), 1); }};
    place.regions.push(region);
    const log = [];
    const areas = createFoundryPersistentAreas({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combat: null, combats: [], scenes: Object.assign([place], {get: () => place})},
      logger: {warn() {}}, coordinator: {}, resolveAction: async ({action}) => { log.push(action.id); return {ok: false, reason: "not run here"}; }});
    for ( const round of [1, 2, 3] ) {
      log.push(round);
      await areas.onTurn(at, {combatant: {token: place.tokens.get("caster"), combat: {id: "combat", round, turn: 0}}, context: {round, turn: 0}});
    }
    return log.filter((entry, index) => entry !== log[index - 1]);
  };
  assert.deepEqual(await run("turn.ended"), [1, "action:own", "action:all", 2, "action:own", "action:all", "ended", 3]);
  assert.deepEqual(await run("turn.started"), [1, "action:own", "action:all", 2, "ended", 3]);
});

test("a summon runs the Triggers its summoner's rules give it, once for copies of one rule, reactions too; what it cannot run is refused", async () => {
  const pulse = trigger({around: {radius: 5}});
  const parry = {schemaVersion: 1, id: "parry", type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {targetTokenId: "{self}"},
    action: {id: "action:parry", label: "Parry", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1}}}};
  const summonOwners = () => [{ruleElements: [pulse, parry], source: {id: "bond", name: "Bond"}}, {ruleElements: [pulse], source: {id: "bond-copy", name: "Bond"}}];
  const place = scene([["spirit", 5, {summonOwners}], ["foe", 6, {disposition: -1}]]);
  const {automation, ran} = dispatcher();
  const token = place.tokens.get("spirit");
  await automation.dispatch("turn.ended", {actor: token.actor, token});
  assert.deepEqual(ran, [["action:pulse", ["foe"]]]);
  const {reactions} = createFoundryReactionProvider({resolve: () => null})({scene: place, token: place.tokens.get("foe")});
  assert.deepEqual(reactions.triggers.filter(entry => entry.reaction.actionId === "action:parry").map(entry => entry.owner.tokenId), ["spirit"]);

  const given = rules => summonRulesFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "bond", type: "SummonRules", data: {rules}}], source: {id: "bond"}}], {actor: {}}).length;
  assert.equal(given([pulse, parry]), 1);
  for ( const data of [{event: "effect.ended"}, {event: "time.elapsed", every: {value: 1, units: "minutes"}}, {endsEffect: true}, {kind: "zero-hp"}] ) {
    assert.equal(given([trigger(data)]), 0, JSON.stringify(data));
  }
});

test("damage repeats no save of an effect a damage Trigger gave for that same damage", async () => {
  const place = scene([["hurt", 5, {items: [charm(trigger({event: "damage.taken"}))]}]]);
  const token = place.tokens.get("hurt");
  const shaken = id => ({id, name: id, flags: {wildpath: {conditionEffect: {metadata: {repeatSave: {onDamage: true, ability: "wits", dc: 12}}}}}});
  const ran = [];
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, logger: {warn() {}},
    coordinator: {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed"}}); return {ok: true}; }},
    resolveAction: async ({action}) => {
      ran.push(action.id);
      if ( (action.id === "action:pulse") && !token.actor.effects.length ) token.actor.effects.push(shaken("shaken"));
      return {ok: true};
    }});
  await automation.dispatch("damage.taken", {actor: token.actor, token, data: {damage: 3}});
  assert.deepEqual(ran, ["action:pulse"], "the effect this damage brought");
  await automation.dispatch("damage.taken", {actor: token.actor, token, data: {damage: 3}});
  assert.equal(ran.length, 3, "the next damage repeats it");
});

test("two SummonRules of one Item give a summon rules of their own, though neither names its Trigger", async () => {
  const pulse = (id, radius) => { const {id: _id, ...rule} = trigger({around: {radius}}, {id}); return rule; };
  const source = {id: "bond", name: "Bond"};
  const place = scene([["spirit", 5, {summonOwners: () => [{ruleElements: [pulse("action:near", 5)], source}, {ruleElements: [pulse("action:far", 10)], source}]}], ["foe", 6]]);
  const ids = [];
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, logger: {warn() {}},
    coordinator: {resolveAuthorityAction: async ({resolutionId, onComplete}) => { ids.push(resolutionId); onComplete({state: {status: "completed"}}); return {ok: true}; }},
    resolveAction: async () => ({ok: true})});
  const token = place.tokens.get("spirit");
  await automation.dispatch("turn.ended", {actor: token.actor, token});
  assert.equal(ids.length, 2);
  assert.equal(new Set(ids).size, 2, "each its own resolution: the coordinator runs one id once");
});
