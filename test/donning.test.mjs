import {test} from "node:test";
import assert from "node:assert/strict";
import {donningOf} from "../module/helpers/combat.mjs";

test("in an encounter a Shield takes the Action on its creature's turn and body armor can't change; free outside one", () => {
  const [ana, orc] = [{uuid: "Actor.ana"}, {uuid: "Actor.orc"}];
  const game = (current, started=true) => ({combats: [{started, combatant: {actor: current}, combatants: [{actor: ana}, {actor: orc}]}]});
  const don = (armor, ...fight) => donningOf({system: {armor}}, ana, {game: game(...fight)});
  assert.deepEqual([don("shield", ana), don("shield", orc), don("heavy", ana)],
    [{action: true, ownTurn: true}, {action: true, ownTurn: false}, {action: false}]);
  assert.deepEqual([don("", ana), don("shield", ana, false), donningOf({system: {armor: "shield"}}, ana, {game: {combats: []}})], [null, null, null]);
});
