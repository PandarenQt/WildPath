import {test} from "node:test";
import assert from "node:assert/strict";
import {
  getCombatEndLifecycleEvents,
  getRestLifecycleEvents,
  waitsForTurn
} from "../module/helpers/combat.mjs";
import {
  DURATION_UNITS,
  TIMELINE_EVENT_TYPES
} from "../module/helpers/combat-timeline.mjs";

test("getCombatEndLifecycleEvents emits active combat end context", () => {
  const combat = {
    id: "combat-a",
    round: 3,
    turn: 1,
    turns: [
      {id: "combatant-a", actorId: "actor-a"},
      {id: "combatant-b", actorId: "actor-b", tokenId: "token-b"}
    ]
  };
  const events = getCombatEndLifecycleEvents(combat);

  assert.deepEqual(events.map(event => event.type), [TIMELINE_EVENT_TYPES.COMBAT_END]);
  assert.equal(events[0].combatId, "combat-a");
  assert.equal(events[0].round, 3);
  assert.equal(events[0].turn, 1);
  assert.equal(events[0].combatantId, "combatant-b");
  assert.equal(events[0].actorId, "actor-b");
  assert.equal(events[0].tokenId, "token-b");
});

test("an Action or Bonus Action waits for its creature's turn in a started combat; Reactions, other pools and a GM's do not", () => {
  const creature = (id, extra={}) => ({uuid: `Actor.${id}`, statuses: new Set(), system: {}, ...extra});
  const [hero, foe, bystander] = ["hero", "foe", "bystander"].map(id => creature(id));
  const pet = creature("pet", {system: {companion: {controllers: [hero.uuid]}}});
  const beast = creature("beast");
  const combatants = [hero, foe, beast].map(actor => ({actor}));
  const combat = {id: "c", started: true, round: 1, turn: 1, combatants, combatant: combatants[1]};
  const game = {combat, combats: [combat], user: {isGM: false}};
  const costs = (...ways) => ({costs: (ways.length > 1) ? {anyOf: ways.map(way => way.map(capability => ({capability, amount: 1})))}
    : {allOf: ways[0].map(capability => ({capability, amount: 1}))}});
  const waits = (definition, actor=hero, options={}) => waitsForTurn(definition, actor, {game, ...options});
  assert.deepEqual([["action"], ["bonus-action"], ["bonus-action", "focus"], ["reaction"], ["legendary-actions"], []].map(way => waits(costs(way))),
    [true, true, true, false, false, false]);
  assert.deepEqual([waits(costs(["action"], ["bonus-action"])), waits(costs(["action"], ["reaction"]))], [true, false]);
  assert.equal(waits(costs(["action"]), foe), false, "its own turn");
  assert.equal(waits(costs(["action"]), bystander), false, "in no combat");
  assert.equal(waits(costs(["action"]), hero, {user: {isGM: true}}), false, "a GM");
  assert.deepEqual([waits(costs(["action"]), creature("hero", {statuses: new Set(["readied"])})),
    waits(costs(["bonus-action"]), creature("hero", {statuses: new Set(["readied"])}))], [false, true], "Readied: the Action alone");
  assert.equal(waits(costs(["action"]), pet), true, "a controlled creature with no turn waits for its controller's");
  const commanded = {costs: {allOf: []}, controllerCosts: {allOf: [{capability: "bonus-action", amount: 1}]}};
  assert.equal(waits(commanded, beast, {controller: hero}), true);
  combat.combatant = combatants[0];
  assert.deepEqual([waits(costs(["action"]), pet), waits(commanded, beast, {controller: hero}), waits(costs(["action"]), beast)], [false, false, true]);
  combat.started = false;
  assert.equal(waits(costs(["action"]), foe), false, "a combat not started");
});

test("getRestLifecycleEvents emits rest completion actor context", () => {
  const events = getRestLifecycleEvents({
    actor: {id: "actor-a"},
    actors: [{id: "actor-b"}, "actor-c"],
    restType: DURATION_UNITS.LONG_REST
  });

  assert.deepEqual(events.map(event => event.type), [TIMELINE_EVENT_TYPES.REST_COMPLETE]);
  assert.equal(events[0].restType, DURATION_UNITS.LONG_REST);
  assert.deepEqual(events[0].actorIds, ["actor-a", "actor-b", "actor-c"]);
  assert.equal(events[0].actorId, "actor-a");
});

test("getRestLifecycleEvents ignores unsupported recovery types", () => {
  assert.deepEqual(getRestLifecycleEvents({restType: "turn"}), []);
});
