import {test} from "node:test";
import assert from "node:assert/strict";
import {journeyPlan, journeyVehicles, paceEffect, registerJourney, travel} from "../module/applications/journey.mjs";
import {restParty} from "../module/applications/party-rest.mjs";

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
    rollTest: async () => rolls.shift(), toggleCondition: async id => toggled.push(id), setFlag: async () => {}};
  const advanced = [];
  const result = await travel({pace: "slow", hours: 10, actors: [actor], time: {advance: async seconds => { order.push("clock"); advanced.push(seconds); }}});
  assert.deepEqual([result.miles, result.exhausted, toggled, advanced], [20, ["Ana"], ["exhaustion"], [36000]], "12 vs DC 11 passes; 5 vs 12 fails");
  assert.deepEqual(order, ["old pace ends", "clock", "new pace"], "made after the clock moves, or it would run out with the journey");
  assert.deepEqual([created[0].duration, created[0].flags.wildpath.journeyPace], [{value: 1, units: "hours"}, "slow"]);
});

test("a forced march asks a creature's situational rules on its first save, and keeps the answer for the rest", async () => {
  const asked = [];
  const actor = name => ({name, effects: [], createEmbeddedDocuments: async () => {}, toggleCondition: async () => {}, setFlag: async () => {},
    rollTest: async options => { asked.push([name, options.asks, options.situations]); return {total: 20, ...((name === "Ana") ? {situations: ["against a forced march"]} : {})}; }});
  await travel({pace: "normal", hours: 10, actors: [actor("Ana"), actor("Bo")], time: {advance: async () => {}}});
  assert.deepEqual(asked, [["Ana", true, null], ["Ana", true, ["against a forced march"]], ["Bo", true, null], ["Bo", true, []]], "none held: not asked again");
});

/** A traveler who fails every save and keeps its flags, and a clock that moves. */
function traveler(name) {
  const actor = {name, uuid: `Actor.${name}`, type: "character", hasPlayerOwner: true, effects: [], flags: {}, dcs: 0, createEmbeddedDocuments: async () => {},
    toggleCondition: async () => {}, rollTest: async () => { actor.dcs++; return {total: 1}; }, rest: async () => true,
    setFlag: async (scope, key, value) => { (actor.flags[scope] ??= {})[key] = value; },
    unsetFlag: async (scope, key) => { delete actor.flags[scope][key]; }};
  return actor;
}
const clock = () => ({worldTime: 1000, async advance(seconds) { this.worldTime += seconds; }});
/** The saves `actor` made on a journey. */
async function saves(actor, options) {
  actor.dcs = 0;
  await travel({pace: "normal", actors: [actor], ...options});
  return actor.dcs;
}

test("the forced march counts the day's earlier journeys, until a Long Rest or 8 hours without travel", async () => {
  assert.deepEqual(journeyPlan("normal", 4, 8), {miles: 12, forcedMarch: [11, 12, 13, 14]});
  assert.deepEqual(journeyPlan("normal", 4, 6), {miles: 12, forcedMarch: [11, 12]});
  assert.deepEqual(journeyPlan("normal", 1, 10), {miles: 3, forcedMarch: [13]});
  const time = clock();
  const ana = traveler("Ana");
  assert.equal(await saves(ana, {hours: 8, time}), 0);
  await time.advance(8 * 3600 - 1);
  assert.equal(await saves(ana, {hours: 4, time}), 4);
  assert.equal(await saves(ana, {hours: 1, time}), 1, "a third journey counts both");
  await time.advance(8 * 3600);
  assert.equal(await saves(ana, {hours: 8, time}), 0, "a night passed without a rest");
  await restParty("shortRest", {actors: [ana], time: {advance: async () => {}}});
  assert.equal(await saves(ana, {hours: 1, time}), 1, "a Short Rest is no night");
  await restParty("longRest", {actors: [ana], time: {advance: async () => {}}});
  assert.equal(await saves(ana, {hours: 8, time}), 0, "a Long Rest starts a new day, whatever the clock says");
  assert.equal(await saves(ana, {hours: 8, time, already: 0}), 0, "the GM's own count goes first");
});

test("the dialog shows the party's highest count; left alone each keeps its own, changed it counts for all", async () => {
  const saved = {Hooks: globalThis.Hooks, game: globalThis.game, foundry: globalThis.foundry, ChatMessage: globalThis.ChatMessage};
  const [ana, bo] = [traveler("Ana"), traveler("Bo")];
  const time = clock();
  let content;
  const journey = async already => {
    const controls = {tokens: {tools: {}}};
    ana.dcs = bo.dcs = 0;
    ana.flags = {wildpath: {travelled: {hours: 8, at: time.worldTime}}};
    bo.flags = {};
    globalThis.game = {user: {isGM: true}, actors: [ana, bo], time, i18n: {localize: key => key, format: key => key}};
    globalThis.Hooks = {on: (hook, fn) => fn(controls)};
    globalThis.ChatMessage = {create: async () => {}};
    globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {DialogV2: {input: async options => {
      content = options.content;
      return {pace: "normal", hours: 2, already};
    }}}}};
    registerJourney();
    controls.tokens.tools.journey.onChange();
    await new Promise(resolve => setTimeout(resolve, 0));
    return [ana.dcs, bo.dcs];
  };
  try {
    assert.deepEqual(await journey(8), [2, 0]);
    assert.match(content, /name="already" value="8"/);
    assert.deepEqual(await journey(null), [2, 0], "cleared, as left alone");
    assert.deepEqual(await journey(7), [1, 1]);
    assert.deepEqual(await journey(0), [0, 0]);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("the vehicles of a journey: with a travel Speed and a party member aboard, an unlinked Token's own Actor too", () => {
  const ana = traveler("Ana");
  const vehicle = (travelSpeed, aboard, type="vehicle") => ({type, system: {travelSpeed, aboard: aboard.map(actorUuid => ({actorUuid, role: "crew"}))}});
  const linked = vehicle(2, ["Actor.Goblin", "Actor.Ana"]);
  const unlinked = vehicle(1.5, ["Actor.Ana"]);
  const world = [ana, linked, vehicle(2, []), vehicle(2, ["Actor.Goblin"]), vehicle(0, ["Actor.Ana"])];
  const scene = {tokens: [{actor: linked}, {actor: unlinked}, {actor: null}, {actor: ana}]};
  assert.deepEqual(journeyVehicles([ana], {vehicles: world, scene}), [linked, unlinked]);
  assert.deepEqual(journeyVehicles([ana], {vehicles: world}), [linked], "no Scene viewed");
});

test("a day aboard a Sailing Ship: its Speed times the hours, no save, no pace, and who is not aboard is named", async () => {
  const saved = {Hooks: globalThis.Hooks, game: globalThis.game, foundry: globalThis.foundry, ChatMessage: globalThis.ChatMessage};
  const [ana, bo] = [traveler("Ana"), traveler("Bo")];
  const time = clock();
  const chat = [];
  const done = [];
  let content;
  for ( const actor of [ana, bo] ) {
    actor.effects = [{flags: {wildpath: {journeyPace: "fast"}}, delete: async () => done.push(`${actor.name} pace ends`)}];
    actor.createEmbeddedDocuments = async () => done.push(`${actor.name} pace`);
  }
  const ship = {type: "vehicle", name: "<b>Gull", system: {travelSpeed: 2, aboard: [{actorUuid: "Actor.Ana", role: "passenger"}]}};
  const controls = {tokens: {tools: {}}};
  const journey = async (actors, answer) => {
    globalThis.game = {user: {isGM: true}, actors, time, i18n: {localize: key => key.split(".").at(-1),
      format: (key, data) => [key.split(".").at(-1), ...Object.values(data)].join("|")}};
    registerJourney();
    globalThis.foundry = {utils: {escapeHTML: text => text.replaceAll("<", "&lt;")}, applications: {api: {DialogV2: {input: async options => {
      content = options.content;
      return answer;
    }}}}};
    controls.tokens.tools.journey.onChange();
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  try {
    globalThis.Hooks = {on: (hook, fn) => fn(controls)};
    globalThis.ChatMessage = {create: async data => chat.push(data.content)};
    await journey([ana, bo, ship], {pace: "vehicle:0", hours: 24, already: 0});
    assert.ok(content.includes('<option value="vehicle:0">VehicleSpeed|&lt;b>Gull|2</option>'));
    assert.deepEqual(chat, ["DoneAboard|Ana|&lt;b>Gull|48|24 LeftBehind|Bo"]);
    assert.deepEqual([ana.dcs, bo.dcs, done, ana.flags, time.worldTime], [0, 0, ["Ana pace ends"], {}, 1000 + (24 * 3600)]);
    ship.system.travelSpeed = 2.3;
    await journey([ana, ship], {pace: "vehicle:0", hours: 3, already: 0});
    assert.equal(chat[1], "DoneAboard|Ana|&lt;b>Gull|6.9|3", "a clean number, and nobody left behind");
    await journey([ana, bo], {pace: "normal", hours: 8, already: 0});
    assert.ok(!content.includes("optgroup") && !content.includes("VehicleHint"), "on foot, as before");
    assert.equal(chat[2], "Done|24|8|normal");
  } finally {
    Object.assign(globalThis, saved);
  }
});
