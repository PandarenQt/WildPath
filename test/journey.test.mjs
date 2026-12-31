import {test} from "node:test";
import assert from "node:assert/strict";
import {encounterRolls, hoursEvery, journeyOptions, journeyPlan, journeyVehicles, paceEffect, registerJourney, travel} from "../module/applications/journey.mjs";
import {restParty} from "../module/applications/party-rest.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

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

test("the dialog shows the party's highest count; left alone each keeps its own, changed it counts for all", async t => {
  restoreGlobals(t, "Hooks", "game", "foundry", "ChatMessage");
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
  assert.deepEqual(await journey(8), [2, 0]);
  assert.match(content, /name="already" value="8"/);
  assert.deepEqual(await journey(null), [2, 0], "cleared, as left alone");
  assert.deepEqual(await journey(7), [1, 1]);
  assert.deepEqual(await journey(0), [0, 0]);
  bo.statuses = new Set(["dead"]);
  assert.deepEqual(await journey(7), [1, 0], "the dead don't travel");
});

test("a traveler its sixth Exhaustion level kills rolls nothing more", async () => {
  const ana = traveler("Ana");
  ana.toggleCondition = async () => { ana.statuses = new Set(["dead"]); };
  await travel({pace: "normal", hours: 12, actors: [ana], time: clock(), trial: {ability: "fortitude", dc: 12, each: "hour"}, forage: {skill: "survival", dc: 10}});
  assert.equal(ana.dcs, 1);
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

test("a day aboard a Sailing Ship: its Speed times the hours, no save, no pace, and who is not aboard is named", async t => {
  restoreGlobals(t, "Hooks", "game", "foundry", "ChatMessage");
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
  globalThis.Hooks = {on: (hook, fn) => fn(controls)};
  globalThis.ChatMessage = {create: async data => chat.push(data.content)};
  await journey([ana, bo, ship], {pace: "vehicle:0", hours: 24, already: 0});
  assert.ok(content.includes('<option value="vehicle:0">VehicleSpeed|&lt;b>Gull|2</option>'));
  assert.deepEqual(chat, ["DoneAboard|Ana|&lt;b>Gull|48 miles|24 hours LeftBehind|Bo"]);
  assert.deepEqual([ana.dcs, bo.dcs, done, ana.flags, time.worldTime], [0, 0, ["Ana pace ends"], {}, 1000 + (24 * 3600)]);
  ship.system.travelSpeed = 2.3;
  await journey([ana, ship], {pace: "vehicle:0", hours: 3, already: 0});
  assert.equal(chat[1], "DoneAboard|Ana|&lt;b>Gull|6.9 miles|3 hours", "a clean number, and nobody left behind");
  await journey([ana, bo], {pace: "normal", hours: 8, already: 0});
  assert.ok(!content.includes("optgroup") && !content.includes("VehicleHint"), "on foot, as before");
  assert.equal(chat[2], "Done|24 miles|8 hours|normal");
  ship.system.travelSpeed = 1;
  await journey([ana, ship], {pace: "vehicle:0", hours: 1, already: 0});
  assert.equal(chat[3], "DoneAboard|Ana|&lt;b>Gull|1 mile|1 hour");
});

test("terrain and the slowest member change the distance, not the forced march", async () => {
  assert.deepEqual(journeyPlan("normal", 9, 0, {factor: 0.5}), {miles: 13.5, forcedMarch: [11]});
  const [ana, bo] = [traveler("Ana"), traveler("Bo")];
  ana.system = {speeds: {walk: 30}};
  bo.system = {speeds: {walk: 20}};
  const miles = async options => (await travel({pace: "normal", hours: 8, actors: [ana, bo], time: clock(), ...options})).miles;
  assert.deepEqual([await miles({}), await miles({terrain: 0.5}), await miles({slowest: true}), await miles({terrain: 0.5, slowest: true})], [24, 12, 16, 8]);
});

test("a journey's own save, each hour or once, is apart from the forced march; a foraging check has the pace's mode", async () => {
  const rolls = [];
  const ana = traveler("Ana");
  let levels = 0;
  ana.toggleCondition = async () => levels++;
  ana.rollTest = async options => { rolls.push([options.save ?? options.skill, options.rollMode]); return {total: 6}; };
  const go = (options, pace="fast") => travel({pace, hours: 3, actors: [ana], time: clock(), already: 0, ...options});
  const result = await go({trial: {ability: "fortitude", dc: 5, each: "hour", rises: true}, forage: {skill: "survival", dc: 10}});
  assert.deepEqual(rolls, [["fortitude", undefined], ["fortitude", undefined], ["fortitude", undefined], ["survival", "disadvantage"]]);
  assert.deepEqual([levels, result.exhausted, result.worn, result.foraged], [1, [], ["Ana"], []], "6 fails only DC 7");
  rolls.length = 0;
  const once = await go({trial: {ability: "might", dc: 5, each: "journey", rises: true}, forage: {skill: "nature", dc: 6}});
  assert.deepEqual([rolls, once.worn, once.foraged], [[["might", undefined], ["nature", undefined]], [], ["Ana"]]);
});

test("the encounter rolls: every so many hours, on the d20 given or always, told to the GMs only", async t => {
  restoreGlobals(t, "Roll", "ChatMessage", "foundry");
  assert.deepEqual([hoursEvery(9, 4), hoursEvery(3, 4), hoursEvery(8, 0)], [[4, 8], [], []]);
  const dice = [17, 18];
  const told = [];
  const drawn = [];
  globalThis.Roll = class { async evaluate() { return {total: dice.shift()}; } };
  globalThis.foundry = {utils: {escapeHTML: text => text}};
  globalThis.ChatMessage = {create: async (data, options) => told.push([data.content, options.messageMode])};
  const game = {i18n: {format: (key, {hour}) => `hour ${hour}`}};
  const table = {draw: async options => { drawn.push(options); return {roll: {}, results: ["wolves"]}; }, toMessage: async (...said) => drawn.push(said)};
  assert.deepEqual(await encounterRolls({hours: 8, every: 4, from: 18, table}, {game}), [8]);
  assert.deepEqual([told, drawn], [[["hour 8", "gm"]], [{displayChat: false}, [["wolves"], {messageOptions: {messageMode: "gm"}}]]],
    "without its roll: players see a card for a private roll");
  assert.deepEqual(await encounterRolls({hours: 24, every: 12}, {game}), [12, 24], "no number given: always");
});

test("a journey with its options left empty is as it was", () => {
  const none = {terrain: 1, slowest: false, trial: null, forage: null, encounter: null};
  assert.deepEqual(journeyOptions({}), none);
  assert.deepEqual(journeyOptions({terrain: 100, slowest: false, trialDc: null, trialAbility: "fortitude", trialEach: "hour", forageDc: null, forageSkill: "survival",
    encounterEvery: null, encounterFrom: null, encounterTable: null}), none);
  assert.deepEqual(journeyOptions({terrain: 50, slowest: true, trialDc: 5, trialAbility: "fortitude", trialEach: "hour", trialRises: true, forageDc: 15, forageSkill: "nature",
    encounterEvery: 4, encounterFrom: 18, encounterTable: "RollTable.x"}), {terrain: 0.5, slowest: true, trial: {ability: "fortitude", dc: 5, each: "hour", rises: true},
    forage: {skill: "nature", dc: 15}, encounter: {every: 4, from: 18, table: "RollTable.x"}});
});

/** Gear of a supply kind, `perDay` of it a day; written as it is used. */
const supply = (kind, quantity, perDay=1) => ({type: "gear", system: {supply: kind, supplyPerDay: perDay, quantity},
  async update(changes) { this.system.quantity = changes["system.quantity"]; }});

test("a journey's supplies: a day's food and water in 24 hours, its own first, then the others', or Exhaustion", async () => {
  const time = clock();
  const [ana, bo, cy] = ["Ana", "Bo", "Cy"].map(traveler);
  const worn = [];
  for ( const actor of [ana, bo, cy] ) Object.assign(actor, {rollTest: async () => ({total: (actor === cy) ? 20 : 1}), toggleCondition: async () => worn.push(actor.name)});
  const [rations, pints, own, tent] = [supply("food", 3), supply("water", 12, 8), supply("food", 1), supply("", 1)];
  ana.items = [rations, pints];
  // Half a day of pints and half of what a jug of two days holds.
  bo.items = [own, supply("water", 2, 2), tent];
  const go = (hours, options={}) => travel({pace: "normal", hours, actors: [ana, bo, cy], time, supplies: true, ...options});
  assert.deepEqual((await go(8, {forage: {skill: "survival", dc: 15}})).unfed, [], "Cy forages for itself");
  assert.deepEqual([rations.system.quantity, pints.system.quantity, own.system.quantity, bo.items[1].system.quantity, tent.system.quantity], [2, 4, 0, 0, 1]);
  await time.advance(8 * 3600);
  assert.equal((await go(1)).unfed, null, "still the same day: nobody eats, and the card doesn't say so");
  assert.equal(rations.system.quantity, 2);
  await time.advance(8 * 3600);
  assert.deepEqual([(await go(8)).unfed, worn], [["Ana", "Bo", "Cy"], ["Ana", "Bo", "Cy"]], "4 pints are nobody's day; no level twice for one lack of water");
  assert.deepEqual([rations.system.quantity, pints.system.quantity], [0, 4]);
  // The dead use none, and one immune to Exhaustion gains none.
  await time.advance(24 * 3600);
  [rations.system.quantity, pints.system.quantity] = [3, 0];
  ana.statuses = new Set(["dead"]);
  cy.getConditionImmunities = () => ["exhaustion"];
  assert.deepEqual([(await go(8)).unfed, rations.system.quantity], [["Bo"], 1]);
  // Left out, nothing is used and nobody is named.
  assert.equal((await go(24, {supplies: false})).unfed, undefined);
});

test("the dialog offers supplies only with the world setting on", async t => {
  restoreGlobals(t, "Hooks", "game", "foundry", "ChatMessage");
  const chat = [];
  const shown = async on => {
    const controls = {tokens: {tools: {}}};
    let content;
    globalThis.game = {user: {isGM: true}, actors: [traveler("Ana")], time: clock(), settings: {get: (_scope, key) => (key === "travelSupplies") && on},
      i18n: {localize: key => key.split(".").at(-1), format: (key, data) => [key.split(".").at(-1), ...Object.values(data)].join("|")}};
    globalThis.Hooks = {on: (hook, fn) => fn(controls)};
    globalThis.ChatMessage = {create: async data => chat.push(data.content)};
    globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {DialogV2: {input: async options => {
      content = options.content;
      return {pace: "normal", hours: 2, ...(on ? {supplies: true} : {})};
    }}}}};
    registerJourney();
    controls.tokens.tools.journey.onChange();
    await new Promise(resolve => setTimeout(resolve, 0));
    return content.includes('name="supplies" checked');
  };
  assert.deepEqual([await shown(false), await shown(true)], [false, true]);
  assert.deepEqual(chat, ["Done|6 miles|2 hours|normal", "Done|6 miles|2 hours|normal Unfed|Ana"]);
});
