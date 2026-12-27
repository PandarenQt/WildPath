import {test} from "node:test";
import assert from "node:assert/strict";
import {journeyPlan, paceEffect, travel} from "../module/applications/journey.mjs";

test("a journey's distance by pace, its pace effect, and a forced march past 8 hours", async () => {
  assert.deepEqual(journeyPlan("fast", 8), {miles: 32, forcedMarch: []});
  assert.deepEqual(journeyPlan("slow", 10), {miles: 20, forcedMarch: [11, 12]});
  const modes = pace => paceEffect(pace, "x").system.ruleElements[0].data;
  assert.deepEqual(modes("normal"), {domains: ["check.stealth"], mode: "disadvantage"}, "a normal pace: Stealth only");
  assert.deepEqual(modes("fast"), {domains: ["check.perception", "check.survival", "check.stealth"], mode: "disadvantage"});
  assert.deepEqual(modes("slow"), {domains: ["check.perception", "check.survival"], mode: "advantage"});
  const created = [];
  const order = [];
  const toggled = [];
  const rolls = [{total: 12}, {total: 5}];
  const actor = {name: "Ana", effects: [{flags: {wildpath: {journeyPace: "fast"}}, delete: async () => order.push("old pace ends")}],
    createEmbeddedDocuments: async (type, data) => { order.push("new pace"); created.push(...data); },
    rollTest: async () => rolls.shift(), toggleCondition: async id => toggled.push(id)};
  const advanced = [];
  const result = await travel({pace: "slow", hours: 10, actors: [actor], time: {advance: async seconds => { order.push("clock"); advanced.push(seconds); }}});
  assert.deepEqual([result.miles, result.exhausted, toggled, advanced], [20, ["Ana"], ["exhaustion"], [36000]], "12 vs DC 11 passes; 5 vs 12 fails");
  assert.deepEqual(order, ["old pace ends", "clock", "new pace"], "made after the clock moves, or it would run out with the journey");
  assert.deepEqual([created[0].duration, created[0].flags.wildpath.journeyPace], [{value: 1, units: "hours"}, "slow"]);
});

test("a forced march asks a creature's situational rules on its first save, and keeps the answer for the rest", async () => {
  const asked = [];
  const actor = name => ({name, effects: [], createEmbeddedDocuments: async () => {}, toggleCondition: async () => {},
    rollTest: async options => { asked.push([name, options.asks, options.situations]); return {total: 20, ...((name === "Ana") ? {situations: ["against a forced march"]} : {})}; }});
  await travel({pace: "normal", hours: 10, actors: [actor("Ana"), actor("Bo")], time: {advance: async () => {}}});
  assert.deepEqual(asked, [["Ana", true, null], ["Ana", true, ["against a forced march"]], ["Bo", true, null], ["Bo", true, []]], "none held: not asked again");
});
