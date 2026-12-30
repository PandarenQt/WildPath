import {test} from "node:test";
import assert from "node:assert/strict";
import "./fixtures/restore-globals.mjs";
import "./fixtures/foundry-actor-globals.mjs";
import {runtimeHooks} from "./fixtures/runtime-hooks.mjs";

const {default: WildPathActor, invalidateRules} = await import("../module/documents/actor.mjs");
const {placeRuleProblem} = await import("../module/helpers/rule-elements.mjs");
const {automationTriggers, answersEvent} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
const {addDropped, readPlaceRules, registerPlaceRules} = await import("../module/applications/place-rules.mjs");

const modifier = (domain, value, more={}) => ({schemaVersion: 1, id: `m-${domain}`, type: "Modifier", data: {domains: [domain], value}, ...more});
const rules = (name, ruleElements, more={}) => ({wildpath: {rules: {name, ruleElements, ...more}}});
const pulse = {schemaVersion: 1, id: "pulse", type: "Trigger", data: {event: "turn.started", action: {schemaVersion: 1, id: "action:pulse", label: "Pulse",
  costs: {allOf: []}, targeting: {type: "self"}}}};

/** A Scene with a Region over x 1000-1199 and `creatures` (`{id: [x, {type, linked}]}`); `flags`, `regionFlags` as theirs. */
function world(creatures, {flags={}, regionFlags={}, combats=[]}={}) {
  const region = {id: "region", flags: regionFlags, testPoint: ({x}) => (x >= 1000) && (x < 1200)};
  const scene = {id: "scene", flags, regions: [region], grid: {size: 100, distance: 5}};
  region.parent = scene;
  const actors = {}, reset = [];
  scene.tokens = Object.entries(creatures).map(([id, [x, {type="humanoid", statuses=[]}={}]]) => {
    const token = {id, uuid: `Scene.scene.Token.${id}`, parent: scene, x, y: 0, width: 1, height: 1, elevation: 0};
    actors[id] = Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, name: id, isToken: true, token, items: [], effects: [], flags: {},
      statuses: new Set(statuses), system: {details: {type}}, allApplicableEffects: () => [], reset() { reset.push(id); this.prepareData(); }, render() {}});
    token.actor = actors[id];
    return token;
  });
  globalThis.game = {...globalThis.game, scenes: [scene], combats, actors: []};
  invalidateRules();
  return {scene, region, actors, reset, move: (id, x) => { actors[id].token.x = x; invalidateRules(); }};
}
const bonus = (actor, domain="save") => actor.getStatistic(domain).totalModifier;

test("a Scene's rules count for every creature on it, a Region's for those standing in it, by name", () => {
  const {actors: {in: inside, out}, move} = world({in: [1000], out: [0]}, {flags: rules("Cold hall", [modifier("save", -1)]), regionFlags: rules("Bright font", [modifier("save", 5, {id: "font"})])});
  assert.deepEqual([bonus(inside), bonus(out)], [4, -1]);
  assert.deepEqual(inside.placeOwners().map(owner => owner.source.name), ["Cold hall", "Bright font"]);
  move("in", 0);
  move("out", 1100);
  assert.deepEqual([bonus(inside), bonus(out)], [-1, 4], "they changed places");
});

test("grants of a place are its creatures' too: a Resistance, a Speed cap", () => {
  const {actors: {in: inside, out}} = world({in: [1000], out: [0]}, {regionFlags: rules("Forge", [
    {schemaVersion: 1, id: "fire", type: "GrantResistance", data: {damageTypes: ["fire"]}},
    {schemaVersion: 1, id: "slow", type: "ResourceCap", data: {resources: ["movement"], maximum: 10}}])});
  assert.deepEqual([JSON.stringify(inside.getDamageProfile()).includes("fire"), JSON.stringify(out.getDamageProfile() ?? {}).includes("fire")], [true, false]);
  assert.equal(inside.getResourceCaps().movement, 10);
});

test("a creature the exemption holds for is left out, even one that asks what the place gives", () => {
  const {actors: {saint, ghoul}} = world({saint: [0], ghoul: [0, {type: "undead"}]},
    {flags: rules("Holy ground", [modifier("save", 2)], {except: {equals: {path: "actor.system.details.type", value: "undead"}}})});
  assert.deepEqual([bonus(saint), bonus(ghoul)], [2, 0]);
  const {actors: {reader}} = world({reader: [0]}, {flags: rules("Library", [modifier("save", 2), {schemaVersion: 1, id: "l", type: "GrantLanguage", data: {language: "elvish"}}],
    {except: {knowsLanguage: "elvish"}})});
  assert.equal(bonus(reader), 2);
});

test("rules for one side: a player's creature is friendly whatever its Token says, a neutral one on neither", () => {
  const sides = {pc: -1, ally: 1, guard: 0, foe: -1};
  for ( const [side, expected] of [["friendly", [2, 2, 0, 0]], ["hostile", [0, 0, 0, 2]]] ) {
    const {actors} = world(Object.fromEntries(Object.keys(sides).map(id => [id, [0]])), {flags: rules("War drums", [modifier("save", 2)], {side})});
    for ( const [id, disposition] of Object.entries(sides) ) actors[id].token.disposition = disposition;
    Object.defineProperty(actors.pc, "hasPlayerOwner", {value: true});
    invalidateRules();
    assert.deepEqual(Object.values(actors).map(actor => bonus(actor)), expected, side);
  }
  assert.equal(readPlaceRules({name: "Drums", rules: JSON.stringify([modifier("save", 2)]), side: "hostile"}).value.side, "hostile");
  assert.equal("side" in readPlaceRules({name: "Drums", rules: JSON.stringify([modifier("save", 2)]), side: ""}).value, false);
});

test("an exemption is judged on what its creature has become, not on what stood as its preparation began", t => {
  const base = Object.getPrototypeOf(WildPathActor.prototype);
  // Foundry clears a creature's statuses, reads its effects (whose suppression reads its rules), then fills them in.
  base.prepareData = function() {
    const had = [...this.statuses];
    this.statuses.clear();
    this.getConditionImmunities();
    for ( const status of had ) this.statuses.add(status);
    this.prepared = this.getStatistic("speed").totalModifier;
  };
  t.after(() => { delete base.prepareData; });
  const {actors: {ghost, hero}} = world({ghost: [0, {statuses: ["ethereal"]}], hero: [0]}, {flags: rules("Mire", [modifier("speed", -10)], {except: {hasCondition: "ethereal"}})});
  for ( const actor of [ghost, hero] ) actor.prepareData();
  assert.deepEqual([ghost.prepared, hero.prepared, ghost.placeChanged()], [0, -10, false]);
});

test("what an exemption reads of its creature is not kept: the place's own immunity still counts", () => {
  const {actors: {hero}} = world({hero: [0]}, {flags: rules("Shrine", [{schemaVersion: 1, id: "calm", type: "ConditionImmunity", data: {conditions: ["frightened"]}}],
    {except: {knowsLanguage: "elvish"}})});
  // An effect it has asks for its immunities as its languages are read.
  hero.allApplicableEffects = () => [{id: "fear", system: {ruleElements: []}, get isSuppressed() { return hero.getConditionImmunities().includes("frightened"); }}];
  hero.placeOwners();
  assert.deepEqual(hero.getConditionImmunities(), ["frightened"]);
});

test("a fight's rules count for its combatants alone, on a map or without one", () => {
  const combat = {id: "fight", started: true, flags: rules("Duel", [modifier("attack", 3)]), combatants: [{tokenId: "in", sceneId: "scene"}, {tokenId: null, actorId: "sheet"}]};
  const {actors: {in: inside, out}} = world({in: [0], out: [0]}, {combats: [combat]});
  const sheet = Object.assign(Object.create(WildPathActor.prototype), {id: "sheet", items: [], effects: [], flags: {}, statuses: new Set(), system: {}, allApplicableEffects: () => []});
  assert.deepEqual([bonus(inside, "attack"), bonus(out, "attack"), bonus(sheet, "attack")], [3, 0, 3]);
});

test("a creature under a place's Trigger answers it as its own; an exempt one doesn't", () => {
  const {actors: {saint, ghoul}} = world({saint: [0], ghoul: [0, {type: "undead"}]},
    {flags: rules("Pulse", [pulse], {except: {equals: {path: "actor.system.details.type", value: "undead"}}})});
  const ran = actor => automationTriggers(actor, {type: "turn.started"}, {}).map(entry => entry.definition.id);
  assert.deepEqual([ran(saint), ran(ghoul)], [["action:pulse"], []]);
  assert.deepEqual([answersEvent(saint, "turn.started"), answersEvent(ghoul, "turn.started"), answersEvent(saint, "turn.ended")], [true, false, false]);
});

test("a creature is prepared again as it comes under other rules or leaves them, not for a step within them", async t => {
  const base = Object.getPrototypeOf(WildPathActor.prototype);
  // What its data preparation reads (its Speed, its pools).
  base.prepareData = function() { this.prepared = this.getStatistic("speed").totalModifier; };
  t.after(() => { delete base.prepareData; });
  const {scene, region, actors: {hero}, reset, move} = world({hero: [0]}, {regionFlags: rules("Mire", [modifier("speed", -10)])});
  hero.prepareData();
  const handlers = await runtimeHooks({...globalThis.game, user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}}, socket: {on() {}, emit() {}}});
  const fire = (hook, ...args) => { for ( const handler of handlers[hook] ?? [] ) { try { handler(...args); } catch { /* another subsystem's, without its world here */ } } };
  assert.deepEqual([hero.prepared, reset], [0, []]);
  move("hero", 1000);
  fire("updateToken", hero.token, {x: 1000});
  assert.deepEqual([hero.prepared, reset.length], [-10, 1]);
  move("hero", 1100);
  fire("updateToken", hero.token, {x: 1100});
  assert.equal(reset.length, 1);
  region.flags.wildpath.rules.ruleElements = [modifier("speed", -5)];
  invalidateRules();
  fire("updateRegion", region, {flags: {wildpath: {rules: {}}}});
  assert.deepEqual([hero.prepared, reset.length], [-5, 2]);
  scene.regions = [];
  invalidateRules();
  fire("deleteRegion", region);
  assert.deepEqual([hero.prepared, reset.length], [0, 3]);
});

test("what the GM writes is refused with a reason when it can't be read or would do nothing", () => {
  globalThis.game = {...globalThis.game, i18n: {localize: key => key, format: (key, data) => `${key} ${data.text ?? data.field ?? ""}`.trim()}};
  const read = (ruleElements, except="") => readPlaceRules({name: " Hall ", rules: (typeof ruleElements === "string") ? ruleElements : JSON.stringify(ruleElements), except});
  assert.deepEqual(read([modifier("save", 1)], '{"bloodied": true}'), {errors: [], value: {name: "Hall", ruleElements: [modifier("save", 1)], except: {bloodied: true}}});
  assert.deepEqual([read(""), read([])], [{value: null, errors: []}, {value: null, errors: []}], "nothing written clears them");
  for ( const [written, except, reason] of [["[", "", /BadJson/], [{}, "", /list/], [[{type: "Nonsense"}], "", /./], [[modifier("save", 1)], "{}", /BadExcept/],
    [[modifier("save", 1)], '{"moon": 1}', /BadExcept/], [[{schemaVersion: 1, id: "s", type: "Suppress", data: {}}], "", /OwnOnly/],
    [[{schemaVersion: 1, id: "p", type: "GrantResource", data: {resourceId: "font", maximum: 3, recovery: "longRest"}}], "", /OwnOnly/],
    [[{...pulse, data: {...pulse.data, event: "time.elapsed", every: {value: 1, units: "hours"}}}], "", /OwnTrigger/],
    ...[[{damageType: "fire", formula: "1d6"}], [{damageType: "fire", expression: "1d6"}], [null]].map(damage =>
      [[{...pulse, data: {...pulse.data, action: {...pulse.data.action, damage}}}], "", /action\.damage\.0\.expression/])] ) {
    const {value, errors} = read(written, except);
    assert.equal(value, null);
    assert.match(errors.join(" "), reason);
  }
  assert.equal(placeRuleProblem({...pulse, data: {event: "turn.started", actionId: "action:elsewhere"}}), "WILDPATH.PLACE.NoAction");
  assert.deepEqual(["automation", "reaction"].map(kind => placeRuleProblem({...pulse, data: {event: "turn.started", kind, commonAction: "opportunity"}})),
    ["WILDPATH.PLACE.NoAction", null], "only a reaction runs a common Action");
  assert.equal(placeRuleProblem(pulse), null);
});

test("the combat tracker's menu offers a fight's rules to the GM only", t => {
  const {Hooks} = globalThis;
  t.after(() => { globalThis.Hooks = Hooks; });
  const handlers = {};
  globalThis.Hooks = {on: (hook, fn) => { handlers[hook] = fn; }};
  registerPlaceRules();
  const options = [];
  handlers.getCombatContextOptions({viewed: {id: "fight"}}, options);
  globalThis.game = {user: {isGM: false}};
  assert.equal(options[0].visible(), false);
  globalThis.game = {user: {isGM: true}};
  assert.equal(options[0].visible(), true);
});

test("an Item dropped on a box that can't be read says why and changes nothing; on a readable one its rules are added", async t => {
  const kept = {foundry: globalThis.foundry, Item: globalThis.Item, ui: globalThis.ui};
  t.after(() => Object.assign(globalThis, kept));
  const told = [];
  globalThis.ui = {notifications: {warn: text => told.push(text)}};
  globalThis.game = {...globalThis.game, i18n: {localize: key => key, format: key => key}};
  globalThis.foundry = {...kept.foundry, applications: {ux: {TextEditor: {implementation: {getDragEventData: () => ({type: "Item"})}}}}};
  globalThis.Item = {implementation: {fromDropData: async () => ({name: "Font", toObject: () => ({system: {ruleElements: [modifier("save", 1)]}})})}};
  const drop = async rules => {
    const fields = {rules: {value: rules}, name: {value: ""}};
    await addDropped({preventDefault() {}}, {elements: {namedItem: name => fields[name]}});
    return [fields.rules.value, fields.name.value];
  };
  assert.deepEqual([await drop("[{"), told], [["[{", ""], ["WILDPATH.PLACE.BadJson"]]);
  assert.deepEqual(await drop("{}"), ["{}", ""]);
  assert.match(told[1], /list/);
  const [added, name] = await drop("");
  assert.deepEqual([JSON.parse(added), name, told.length], [[modifier("save", 1)], "Font", 2]);
});
