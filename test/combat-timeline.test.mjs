import {test} from "node:test";
import assert from "node:assert/strict";
import {
  DURATION_TICK_TIMING,
  DURATION_UNITS,
  TIMELINE_EVENT_TYPES,
  createDuration,
  updateDurationsForEvents
} from "../module/helpers/combat-timeline.mjs";

test("turn durations tick only on their owner turn timing", () => {
  const duration = createDuration({
    id: "bless",
    unit: DURATION_UNITS.TURNS,
    remaining: 1,
    tickOn: DURATION_TICK_TIMING.TURN_END,
    ownerId: "a"
  });
  const ends = combatantId => ({type: TIMELINE_EVENT_TYPES.TURN_END, combatantId});
  assert.equal(updateDurationsForEvents([duration], [ends("b")]).active[0].remaining, 1, "another creature's turn");
  const result = updateDurationsForEvents([duration], [ends("a")]);

  assert.equal(result.active.length, 0);
  assert.equal(result.expired[0].id, "bless");
  assert.equal(result.expired[0].expiredBy.type, TIMELINE_EVENT_TYPES.TURN_END);
  assert.equal(duration.remaining, 1);
});

test("round durations tick on round events", () => {
  const duration = createDuration({
    id: "fog",
    unit: DURATION_UNITS.ROUNDS,
    remaining: 1,
    tickOn: DURATION_TICK_TIMING.ROUND_END
  });
  const result = updateDurationsForEvents([duration], [{type: TIMELINE_EVENT_TYPES.TURN_END}, {type: TIMELINE_EVENT_TYPES.ROUND_END}]);

  assert.equal(result.active.length, 0);
  assert.equal(result.expired[0].expiredBy.type, TIMELINE_EVENT_TYPES.ROUND_END);
});

test("combat and rest durations expire on matching lifecycle events", () => {
  const combatDuration = createDuration({id: "rage", unit: DURATION_UNITS.COMBAT, remaining: 999});
  const shortRestDuration = createDuration({id: "until-short-rest", unit: DURATION_UNITS.SHORT_REST, remaining: 999});
  const longRestDuration = createDuration({id: "until-long-rest", unit: DURATION_UNITS.LONG_REST, remaining: 999});
  const combatEnd = [{type: TIMELINE_EVENT_TYPES.COMBAT_END}];
  const [shortRest, longRest] = [DURATION_UNITS.SHORT_REST, DURATION_UNITS.LONG_REST].map(restType => ({type: TIMELINE_EVENT_TYPES.REST_COMPLETE, restType}));

  assert.deepEqual(updateDurationsForEvents([combatDuration], combatEnd).expired.map(d => d.id), ["rage"]);
  assert.deepEqual(updateDurationsForEvents([shortRestDuration], [shortRest]).expired.map(d => d.id), ["until-short-rest"]);
  assert.deepEqual(updateDurationsForEvents([longRestDuration], [shortRest]).active.map(d => d.id), ["until-long-rest"]);
  assert.deepEqual(updateDurationsForEvents([longRestDuration], [longRest]).expired.map(d => d.id), ["until-long-rest"]);
});
