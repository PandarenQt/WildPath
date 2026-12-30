import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {companionBudget} from "../module/helpers/companion-limits.mjs";
import {companionLimitOf, levellingProblems, takingProblems} from "../module/adapters/foundry-v14-companion-limits.mjs";
import {createFoundryCompanions} from "../module/adapters/foundry-v14-companions.mjs";
import {ruleGaps, ruleIssues, rowsToRules, rulesToRows, standingRules} from "../module/helpers/rule-builder.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";
import "./fixtures/foundry-actor-globals.mjs";

const rule = (type, data) => ({schemaVersion: 1, id: "a-rule", type, data});
const byLevel = {type: "table", key: {type: "character-level"}, rows: {3: 1, 5: 2, 9: 3, 13: 4, 17: 5}};
const LIMIT = {challenge: byLevel, creatureTypes: ["beast"], sizeAbove: 1, levels: {free: 1, per: 0.25}};
const at = (level, data=LIMIT) => evaluateRuleElement(rule("CompanionLimit", data), {actorSystem: {details: {level}}, actor: {system: {details: {level}}}});

/** A write as V14 makes it, flat paths and all. */
function write(data) {
  for ( const [path, value] of Object.entries(data) ) {
    const keys = path.split("."), last = keys.pop();
    keys.reduce((place, key) => (place[key] ??= {}), this)[last] = value;
  }
}
const creature = (id, {threat=0, type="beast", width=1, levels=[], ...more}={}) => ({id, uuid: `Actor.${id}`, name: id, documentName: "Actor", flags: {}, effects: [], ownership: {},
  items: levels.map((count, index) => ({id: `${id}${index}`, type: "class", system: {levels: count}})), prototypeToken: {width, height: width},
  system: {details: {threat, type}, companion: {kind: "companion", controllers: []}}, testUserPermission: () => true,
  async update(data) { write.call(this, data); }, ...more});

function world(t, ...actors) {
  restoreGlobals(t, "game", "fromUuidSync", "ui");
  const byUuid = new Map(actors.map(actor => [actor.uuid, actor]));
  const gm = {id: "gm", isGM: true};
  globalThis.fromUuidSync = uuid => byUuid.get(uuid) ?? null;
  globalThis.game = {actors, scenes: [], user: gm, users: Object.assign([gm, {id: "ana"}], {activeGM: gm}),
    i18n: {localize: key => key, format: (key, data) => `${key.split(".").at(-1)} ${JSON.stringify(data)}`}};
  return createFoundryCompanions({game: globalThis.game, fromUuid: globalThis.fromUuidSync, replace: value => value});
}

test("a companion limit is data by level: 0 before its table begins, and wrong shapes are refused", () => {
  assert.deepEqual([1, 3, 4, 5, 9, 13, 17, 20].map(level => at(level).contributions.companionLimits[0].challenge), [0, 1, 1, 2, 3, 4, 5, 5]);
  const wrapped = {...LIMIT, challenge: {type: "add", terms: [{type: "max", terms: [byLevel, {type: "constant", value: 0}]}, {type: "constant", value: 1}]}};
  assert.deepEqual([1, 3, 5].map(level => at(level, wrapped).contributions?.companionLimits[0].challenge), [1, 2, 3], "a formula around the table too");
  for ( const data of [{}, {...LIMIT, creatureTypes: []}, {...LIMIT, creatureTypes: "beast"}, {...LIMIT, sizeAbove: 0.5}, {...LIMIT, levels: {free: 1}},
    {...LIMIT, levels: {free: 1, per: 0}}, {...LIMIT, levels: {free: 1, per: 1, most: 3}}, {...LIMIT, cap: 1}] ) assert.equal(at(5, data).ok, false, JSON.stringify(data));
  for ( const data of [{}, {link: "Iron Guardian"}, {link: "a", uuid: "Actor.a"}] ) assert.equal(evaluateRuleElement(rule("ControlCreature", data), {}).ok, false, JSON.stringify(data));
});

test("companions share one Challenge Rating, and what is left of it goes to their levels", () => {
  const limit = {challenge: 2, creatureTypes: ["beast"], sizeAbove: 1, levels: {free: 1, per: 0.25}};
  const one = (name, challenge, levels=0, more={}) => ({uuid: name, name, challenge, types: ["beast"], sizeAbove: 0, levels, ...more});
  const problems = (...companions) => companionBudget([limit], companions).problems.map(({key}) => key);
  assert.equal(companionBudget([], [one("a", 9)]), null, "no rule, no limit");
  assert.deepEqual(problems(one("a", 1), one("b", 1)), []);
  assert.deepEqual(problems(one("a", 1), one("b", 1.25)), ["Challenge"]);
  assert.deepEqual([problems(one("a", 1.25, 4)), problems(one("a", 1.25, 5))], [[], ["Levels"]], "one level, and three for the 3/4 left");
  assert.deepEqual([problems(one("a", 1, 3), one("b", 0.5, 1)), problems(one("a", 1, 3), one("b", 0.5, 2))], [[], ["Levels"]], "what is left is shared");
  assert.deepEqual(problems(one("a", 2, 1)), [], "the first level is free with nothing left");
  assert.deepEqual([problems(one("a", 1, 0, {types: ["fiend"]})), problems(one("a", 1, 0, {sizeAbove: 2})), problems(one("a", 1, 0, {sizeAbove: -2}))], [["Type"], ["Size"], []]);
  const both = companionBudget([limit, {challenge: 1, creatureTypes: ["dragon"]}], [one("a", 1), one("b", 1, 0, {types: ["dragon"], sizeAbove: 3})]);
  assert.deepEqual([both.limit, both.problems], [2, []], "two rules share the higher limit, each with its own types and size");
});

test("a player's change is held to a limit, a summon or borrowed creature is not counted, and one without the rule has none", async t => {
  const limits = () => at(5).contributions.companionLimits;
  const master = creature("mira", {companionLimits: limits, type: "humanoid"}), free = creature("tam", {type: "humanoid"});
  const wolf = creature("wolf", {threat: 1, width: 2}), bear = creature("bear", {threat: 2}), imp = creature("imp", {threat: 1, type: "fiend"});
  const companions = world(t, master, free, wolf, bear, imp);
  const ask = (actor, controllers, kind) => companions.handleQuery({actorUuid: actor.uuid, controllers, kind}, {user: {id: "ana"}});
  assert.equal((await ask(wolf, [master.uuid])).ok, true);
  const refused = await ask(bear, [master.uuid]);
  assert.deepEqual([refused.ok, bear.system.companion.controllers], [false, []]);
  assert.match(refused.reason, /Challenge .*"used":3,"limit":2/u);
  assert.equal((await ask(bear, [free.uuid])).ok, true, "a character without the rule has any");
  assert.match((await ask(imp, [master.uuid])).reason, /Type/u);
  assert.equal((await ask(imp, [master.uuid], "summon")).ok, true);
  assert.equal(companionLimitOf(master).used, 1, "a summon is not counted");
  assert.equal((await ask(imp, [master.uuid], "companion")).ok, false, "nor made a companion by another name");
  // Control lent by an effect or by gear.
  Object.assign(bear, {effects: [{flags: {wildpath: {controlRef: master.uuid}}}]});
  bear.system.companion.controllers = [master.uuid];
  assert.equal(companionLimitOf(master).used, 1);
  bear.effects = [];
  assert.equal(companionLimitOf(master).used, 3);
  master.flags.wildpath = {gearControls: [bear.uuid]};
  assert.equal(companionLimitOf(master).used, 1);
  // The GM's own hand is not held.
  imp.system.companion = {kind: "companion", controllers: []};
  assert.equal(takingProblems(master, imp).length, 1);
  assert.equal((await companions.setControllers(imp, {controllers: [master.uuid]})).ok, true);
});

test("a companion's levels come out of what its master's limit has left; the same creature on two Scenes is one", t => {
  const master = creature("mira", {companionLimits: () => at(3).contributions.companionLimits});
  const wolf = creature("wolf", {threat: 0.5, levels: [1]});
  world(t, master, wolf);
  wolf.system.companion.controllers = [master.uuid];
  const [warrior] = wolf.items;
  assert.deepEqual([levellingProblems(wolf, warrior, 3), levellingProblems(wolf, warrior, 4).length], [[], 1], "one, and two for the half left");
  wolf.system.companion.controllers = [];
  assert.deepEqual(levellingProblems(wolf, warrior, 9), []);
  const scene = id => { const parent = {id, tokens: []};
    const token = {id: `t${id}`, uuid: `Scene.${id}.Token.t`, actorLink: false, actorId: "wolf", parent, width: 1, height: 1, flags: {}};
    token.actor = {...creature("wolf", {threat: 0.5}), uuid: `${token.uuid}.Actor.wolf`, token, system: {details: {threat: 0.5, type: "beast"}, companion: {kind: "companion", controllers: [master.uuid]}}};
    parent.tokens.push(token);
    return parent; };
  globalThis.game.scenes = [scene("one"), scene("two")];
  assert.equal(companionLimitOf(master).used, 0.5);
  master.flags = {wildpath: {gearControls: ["Actor.wolf"]}};
  assert.equal(companionLimitOf(master).used, 0, "Tokens of a creature its gear controls are lent too");
});

test("a level over the limit stops a player and only warns the GM", async t => {
  const {levelUp} = await import("../module/applications/level-up.mjs");
  const master = creature("mira", {companionLimits: () => [{challenge: 1, levels: {free: 1, per: 0.25}}]});
  const wolf = creature("wolf", {threat: 1, levels: [1]});
  world(t, master, wolf);
  wolf.system.companion.controllers = [master.uuid];
  const told = [];
  globalThis.ui = {notifications: {warn: text => told.push(text)}};
  globalThis.game.user = {id: "ana", isGM: false};
  assert.equal(await levelUp(wolf, wolf.items[0], {level: 2}), false);
  assert.match(told[0], /Over .*Levels/u);
  globalThis.game.user = {id: "gm", isGM: true};
  // Past the warning it goes on to work out the level, which this bare creature has no data for.
  await assert.rejects(levelUp(wolf, wolf.items[0], {level: 2}));
  assert.equal(told.length, 2);
});

test("worn gear gives control of the creature with its link, and takes only that away", async t => {
  let worn = ["iron"];
  const wearer = creature("mira", {controlLinks: () => worn}), other = creature("tam");
  const golem = creature("golem", {flags: {wildpath: {controlLink: "iron"}}}), owl = creature("owl", {flags: {wildpath: {controlLink: "brass"}}});
  const companions = world(t, wearer, other, golem, owl);
  golem.system.companion.controllers = [other.uuid];
  const now = () => golem.system.companion.controllers;
  await Promise.all([companions.onGearChanged(wearer), companions.onGearChanged(wearer)]);
  assert.deepEqual([now(), wearer.flags.wildpath.gearControls, golem.ownership.ana, owl.system.companion.controllers], [[other.uuid, wearer.uuid], [golem.uuid], 3, []]);
  worn = [];
  await companions.onGearChanged(wearer);
  assert.deepEqual([now(), wearer.flags.wildpath.gearControls], [[other.uuid], []]);

  // A control it had before the gear stays when the gear goes.
  golem.system.companion.controllers = [wearer.uuid];
  worn = ["iron"];
  await companions.onGearChanged(wearer);
  worn = [];
  await companions.onGearChanged(wearer);
  assert.deepEqual(now(), [wearer.uuid]);

  // An effect that gave it ends: the gear takes over.
  worn = ["iron"];
  await companions.onEffectDeleted({id: "e", parent: golem, flags: {wildpath: {controlRef: wearer.uuid}}});
  assert.deepEqual([now(), wearer.flags.wildpath.gearControls], [[wearer.uuid], [golem.uuid]]);

  // Another link: the one in the gear's creature's place, and a player's client writes nothing.
  golem.flags.wildpath.controlLink = null;
  owl.flags.wildpath.controlLink = "iron";
  await companions.onLinkChanged({name: "renamed"});
  assert.deepEqual(now(), [wearer.uuid]);
  await companions.onLinkChanged({flags: {wildpath: {controlLink: "iron"}}});
  assert.deepEqual([now(), owl.system.companion.controllers], [[], [wearer.uuid]]);
  globalThis.game.user = {id: "ana"};
  worn = [];
  await companions.onGearChanged(wearer);
  assert.deepEqual(owl.system.companion.controllers, [wearer.uuid]);
});

test("a stat block in a compendium takes no control; gear taken off while no GM was there is followed as one comes", async t => {
  const {runtimeHooks} = await import("./fixtures/runtime-hooks.mjs");
  const packed = creature("packed", {pack: "world.creatures", controlLinks: () => ["iron"]});
  const wearer = creature("mira", {controlLinks: () => [], flags: {wildpath: {gearControls: ["Actor.golem"]}}});
  const golem = creature("golem", {flags: {wildpath: {controlLink: "iron"}}});
  const companions = world(t, wearer, golem);
  restoreGlobals(t, "fromUuid", "foundry");
  golem.system.companion.controllers = [wearer.uuid];
  await companions.onGearChanged(packed);
  assert.deepEqual([golem.system.companion.controllers, packed.flags], [[wearer.uuid], {}]);
  globalThis.fromUuid = globalThis.fromUuidSync;
  globalThis.foundry = {...globalThis.foundry, data: {operators: {ForcedReplacement: {create: value => value}}}};
  await runtimeHooks({...globalThis.game, socket: {on() {}, emit() {}}});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([golem.system.companion.controllers, wearer.flags.wildpath.gearControls], [[], []]);
});

test("the Companion window shows each limit, tells the GM what goes over it and keeps the gear link", async t => {
  const {askCompanion} = await import("../module/applications/companion-control.mjs");
  const master = Object.assign(creature("mira", {companionLimits: () => [{challenge: 1}]}), {type: "character", hasPlayerOwner: true});
  const wolf = creature("wolf", {threat: 2, setCompanion: async options => void set.push(options)});
  world(t, master, wolf);
  restoreGlobals(t, "foundry");
  const set = [], told = [];
  let shown = "";
  globalThis.ui = {notifications: {warn: text => told.push(text)}};
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {DialogV2: {input: async options => { shown = options.content; return {"controller.0": true, kind: "companion", link: "Brass Wolf"}; }}}}};
  await askCompanion(wolf);
  assert.match(shown, /Now .*"used":0,"limit":1/u);
  assert.match(told[0], /Over .*Challenge/u);
  assert.deepEqual([set, wolf.flags.wildpath.controlLink], [[{kind: "companion", controllers: [master.uuid]}], "brass-wolf"]);
});

test("the rule rows show and write both rules", () => {
  const rules = [rule("ControlCreature", {link: "iron-guardian"}), {...rule("CompanionLimit", LIMIT), id: "b-rule"}];
  const rows = rulesToRows(rules);
  assert.deepEqual([ruleGaps(rules), ruleIssues(rules), standingRules(rules), rowsToRules(rows, rules).ruleElements], [[], [], [0, 1], rules]);
  assert.equal(rows[1].limitChallenge, "table(level, 3: 1, 5: 2, 9: 3, 13: 4, 17: 5)");
  const written = rowsToRules([{...rows[0], controlLink: "Brass Owl"}, {...rows[1], limitChallenge: "2", limitTypes: "", limitSize: "", limitFree: "", limitPer: ""}], rules).ruleElements;
  assert.deepEqual(written.map(({data}) => data), [{link: "brass-owl"}, {challenge: 2}]);
  assert.equal(ruleIssues([rule("CompanionLimit", {challenge: 1, levels: {}})]).length, 1);
});
