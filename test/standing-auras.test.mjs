import {test} from "node:test";
import assert from "node:assert/strict";
import "./fixtures/restore-globals.mjs";
import "./fixtures/foundry-actor-globals.mjs";
import {v14SquareGrid} from "./fixtures/foundry-grids.mjs";
import {runtimeHooks} from "./fixtures/runtime-hooks.mjs";

// Auras that give Speeds, limits and Triggers, and that choose whom they reach.
const {default: WildPathActor, invalidateRules} = await import("../module/documents/actor.mjs");
const {createFoundryAuras} = await import("../module/adapters/foundry-v14-auras.mjs");
const {automationTriggers} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
const {evaluateRuleElement} = await import("../module/helpers/rule-elements.mjs");
const {shownContributionName} = await import("../module/helpers/contribution-names.mjs");
const {AURA_ONLY, defaultRule, ruleGaps, rowsToRules, rulesToRows} = await import("../module/helpers/rule-builder.mjs");

const speed = value => ({schemaVersion: 1, id: "speed", type: "Modifier", data: {domains: ["speed"], value}});
const save = {schemaVersion: 1, id: "save", type: "Modifier", data: {domains: ["save"], value: 2}};
const pulse = (more={}, action={}) => ({schemaVersion: 1, id: "pulse", type: "Trigger", data: {event: "turn.started", ...more, action: {schemaVersion: 1, id: "action:pulse",
  label: "Pulse", costs: {allOf: []}, targeting: {type: "self"}, ...action}}});
const aura = (ruleElements, more={}) => [{id: "banner", name: "Banner", type: "feature", system: {active: true, ruleElements: [{schemaVersion: 1, id: "glow", type: "Aura",
  data: {radius: 10, affects: "allies", ruleElements, ...more}}]}, effects: [], flags: {}}];

/** `creatures` (`{id: [column, {items, effects, statuses, controllers, disposition, level}]}`) on one row of a Scene. */
function world(creatures) {
  const scene = {id: "scene", documentName: "Scene", grid: v14SquareGrid(), regions: [], flags: {}};
  const actors = {}, reset = [];
  scene.tokens = Object.entries(creatures).map(([id, [column, {items=[], effects=[], statuses=[], controllers=[], disposition=1, flags={}, level=1}={}]]) => {
    const token = {id, uuid: `Scene.scene.Token.${id}`, parent: scene, x: column * 100, y: 0, width: 1, height: 1, elevation: 0, disposition, flags: {wildpath: flags}};
    token._source = {x: token.x, y: 0, elevation: 0};
    token.getOccupiedGridSpaceOffsets = ({x=token.x, y=token.y}={}) => [{i: y / 100, j: x / 100}];
    actors[id] = Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, documentName: "Actor", name: id, isToken: true, token, items, effects, flags: {},
      statuses: new Set(statuses), system: {details: {size: "medium", level}, companion: {kind: "companion", controllers}}, allApplicableEffects: () => effects,
      reset() { reset.push(id); this.prepareData(); }, render() {}});
    token.actor = actors[id];
    return token;
  });
  const uuids = new Map(scene.tokens.flatMap(token => [[token.uuid, token], [token.actor.uuid, token.actor]]));
  globalThis.fromUuidSync = uuid => uuids.get(uuid) ?? null;
  globalThis.game = {...globalThis.game, scenes: [scene], combats: [], actors: [], wildpath: {auras: createFoundryAuras()}};
  invalidateRules();
  // V14 writes where a Token goes at once, and its animation catches up.
  return {scene, actors, reset, move: (id, column) => { actors[id].token._source.x = column * 100; invalidateRules(); }};
}
const total = (actor, domain="speed", options={}) => actor.getStatistic(domain, options).totalModifier;

test("an aura's Speed stands on the creatures in it, where they were moved to; its other rules are still read around a roll", () => {
  const {actors: {bard, ally, far, foe}, move} = world({bard: [0, {items: aura([speed(10), save])}], ally: [2], far: [5], foe: [1, {disposition: -1}]});
  assert.deepEqual([bard, ally, far, foe].map(actor => total(actor)), [10, 10, 0, 0]);
  assert.deepEqual([total(ally, "save"), total(ally, "save", {auras: true}), total(ally, "speed", {auras: true})], [0, 2, 10], "neither counts twice");
  move("ally", 6);
  assert.equal(total(ally), 0, "it walked off, though it is still drawn beside the bard");
});

test("a limit in an aura holds those in it", () => {
  const {actors: {foe, bard}} = world({bard: [0, {items: aura([{schemaVersion: 1, id: "root", type: "ResourceCap", data: {resources: ["movement"], maximum: 0}}], {affects: "enemies"})}], foe: [1, {disposition: -1}]});
  assert.deepEqual([foe.getResourceCaps().movement, bard.getResourceCaps().movement], [0, undefined]);
  // A player is not told of a bearer it can't see.
  const [cap] = foe.resourceCapSources("movement");
  const {bearerTokenId} = cap.source.parent;
  const told = (isGM, hidden) => shownContributionName(cap, {user: {isGM}, scene: {tokens: [{id: bearerTokenId, hidden}]}});
  assert.equal(bearerTokenId, "bard");
  assert.deepEqual([told(true, true), told(false, false), told(false, true)], ["Banner", "Banner", "WILDPATH.REASONS.Unseen"]);
});

test("a creature is prepared again as an aura comes to it or leaves it, whichever of the two moved, and as its bearer changes", async t => {
  const base = Object.getPrototypeOf(WildPathActor.prototype);
  base.prepareData = function() { this.prepared = this.getStatistic("speed").totalModifier; };
  t.after(() => { delete base.prepareData; });
  const {actors: {bard, ally, far}, scene, reset, move} = world({bard: [5, {items: aura([speed(10)])}], ally: [0], far: [40]});
  for ( const actor of [bard, ally, far] ) actor.prepareData();
  assert.equal(bard.prepared, 0, "no other creature is asked for while one is prepared");
  const handlers = await runtimeHooks({...globalThis.game, user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}}, socket: {on() {}, emit() {}}});
  // Registering put the runtime's own auras in place, and looked at the world once.
  assert.deepEqual([bard.prepared, ally.prepared, reset], [10, 0, ["bard"]]);
  const fire = (hook, ...args) => { for ( const handler of handlers[hook] ?? [] ) { try { handler(...args); } catch { /* another subsystem's, without its world here */ } } };
  move("bard", 1);
  fire("updateToken", bard.token, {x: 100});
  assert.deepEqual([ally.prepared, far.prepared, reset], [10, 0, ["bard", "ally"]], "its bearer came to it");
  const [banner] = bard.items.splice(0);
  invalidateRules();
  fire("deleteItem", {...banner, documentName: "Item", parent: bard});
  assert.deepEqual([bard.prepared, ally.prepared, scene.tokens.length], [0, 0, 3], "the aura is gone");
  const before = reset.length;
  fire("updateToken", ally.token, {x: 0});
  assert.equal(reset.length, before, "nothing changes any more");
});

test("those beside a creature with Tokens on two Scenes are prepared again as another Token or a fight takes it to the other Scene", async t => {
  const base = Object.getPrototypeOf(WildPathActor.prototype);
  base.prepareData = function() { this.prepared = this.getStatistic("speed").totalModifier; };
  t.after(() => { delete base.prepareData; });
  const {scene: cave, actors: {bard, ally}} = world({bard: [1, {items: aura([speed(10)])}], ally: [0]});
  const [here] = cave.tokens;
  Object.assign(bard, {isToken: false, token: null, getDependentTokens: () => game.scenes.flatMap(({tokens}) => tokens).filter(({actor}) => actor === bard)});
  Object.assign(here, {actorLink: true, actorId: "bard"});
  const handlers = await runtimeHooks({...globalThis.game, user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}}, socket: {on() {}, emit() {}}});
  const fire = (hook, ...args) => { invalidateRules(); for ( const handler of handlers[hook] ?? [] ) { try { handler(...args); } catch { /* another subsystem's, without its world here */ } } };
  assert.equal(ally.prepared, 10);
  const town = {...cave, id: "town", active: true, tokens: []};
  const there = {...here, parent: town};
  town.tokens.push(there);
  game.scenes.push(town);
  fire("createToken", there);
  assert.equal(ally.prepared, 0, "the bard went to town");
  const combatant = {tokenId: here.id, sceneId: cave.id, actor: bard};
  const combat = {started: true, combatants: [combatant], turns: []};
  game.combats.push(combat);
  fire("createCombatant", combatant);
  assert.equal(ally.prepared, 10, "it joins the fight in the cave");
  combat.combatants = [];
  fire("deleteCombatant", combatant);
  assert.equal(ally.prepared, 0);
  town.tokens = [];
  fire("deleteToken", there);
  assert.equal(ally.prepared, 10, "only the cave is left");
});

test("a Trigger in an aura is the creature's in it, with its bearer to read; two bearers' that read them both count", () => {
  const read = pulse({predicate: {related: {creature: "bearer", predicate: {hasCondition: "raging"}}}}, {healing: [{expression: {type: "related", creature: "bearer", value: {type: "character-level"}}}]});
  const {actors: {one, two, ally, far}} = world({one: [0, {items: aura([read]), statuses: ["raging"], level: 7}], two: [1, {items: aura([read]), statuses: ["raging"], level: 3}], ally: [2], far: [9]});
  const ran = actor => automationTriggers(actor, {type: "turn.started"}, {}).map(entry => entry.definition.healing[0].expression.value);
  assert.deepEqual([ran(ally), ran(far)], [[7, 3], []]);
  one.statuses.clear();
  invalidateRules();
  assert.deepEqual(ran(ally), [3], "one no longer rages");
  const plain = world({one: [0, {items: aura([pulse()])}], two: [1, {items: aura([pulse()])}], ally: [2]}).actors.ally;
  assert.equal(automationTriggers(plain, {type: "turn.started"}, {}).length, 1, "one copy of the same aura");
});

test("a Trigger of an unidentified Item's aura runs under the name players may read", () => {
  globalThis.game = {i18n: {localize: key => key}};
  const [banner] = aura([pulse({}, {label: "Banner of Storms: Pulse"})]);
  const hidden = {...banner, name: "Banner of Storms", type: "gear", documentName: "Item", _source: {name: "Banner of Storms", system: {identified: false, unidentified: {name: "Old cloth"}}}};
  const {ally} = world({bard: [0, {items: [hidden]}], ally: [1]}).actors;
  const [ran] = automationTriggers(ally, {type: "turn.started"}, {});
  assert.deepEqual([ran.label, ran.definition.label], ["Old cloth", "Old cloth"]);
});

test("an aura reaches only whom its eligible admits, its bearer too: by status, by a bond, by who controls them", () => {
  const bond = {id: "tie", flags: {wildpath: {conditionEffect: {sourceRef: "Actor.hero", metadata: {bond: true}}}}, system: {ruleElements: []}};
  const reached = eligible => Object.entries(world({hero: [0, {items: aura([save, speed(5)], {radius: 60, ...(eligible ? {eligible} : {})})}], wolf: [1, {controllers: ["Actor.hero"]}],
    imp: [2, {flags: {summon: {casterUuid: "Actor.hero"}}}], ward: [3, {effects: [bond]}], prone: [4, {statuses: ["prone"]}]}).actors)
    .filter(([, actor]) => { const [rolled, stands] = [total(actor, "save", {auras: true}), total(actor)]; assert.equal(rolled > 0, stands > 0); return rolled > 0; }).map(([id]) => id);
  assert.deepEqual(reached(null), ["hero", "wolf", "imp", "ward", "prone"]);
  assert.deepEqual(reached({hasCondition: "prone"}), ["prone"]);
  assert.deepEqual(reached(AURA_ONLY["@controlled"]), ["wolf", "imp"]);
  assert.deepEqual(reached(AURA_ONLY["@bonded"]), ["ward"]);
  assert.deepEqual(reached(AURA_ONLY["@others"]), ["wolf", "imp", "ward", "prone"]);
  assert.equal(evaluateRuleElement({schemaVersion: 1, id: "a", type: "Aura", data: {radius: 10, eligible: {nonsense: 1}, ruleElements: []}}, {}).ok, false);
});

test("bearerOnly with eligible: a bonus of one's own while a bonded creature is near", () => {
  const own = {radius: 30, bearerOnly: true, eligible: AURA_ONLY["@controlled"]};
  const {actors: {hero, wolf}, move} = world({hero: [0, {items: aura([speed(10)], own)}], ally: [1], wolf: [3, {controllers: ["Actor.hero"]}]});
  assert.deepEqual([total(hero), total(wolf)], [10, 0]);
  move("wolf", 20);
  assert.equal(total(hero), 0);
});

test("the aura row's \"only\" is written and read back; another predicate is kept for Advanced", () => {
  const stored = [defaultRule("aura", "glow")];
  const submit = only => rowsToRules({0: {only}}, stored).ruleElements;
  for ( const only of [...Object.keys(AURA_ONLY), "prone"] ) {
    const rules = submit(only);
    assert.deepEqual(rules[0].data.eligible, AURA_ONLY[only] ?? {hasCondition: "prone"});
    assert.deepEqual([rulesToRows(rules)[0].only, ruleGaps(rules)], [only, []]);
    assert.equal("eligible" in rowsToRules({0: {only: ""}}, rules).ruleElements[0].data, false);
  }
  const other = [{...stored[0], data: {...stored[0].data, eligible: {bloodied: true}}}];
  assert.deepEqual([rulesToRows(other)[0].onlyReadOnly, ruleGaps(other)], [true, ["Aura.eligible"]]);
  assert.deepEqual(rowsToRules({0: {only: "", radius: 20}}, other).ruleElements[0].data.eligible, {bloodied: true});
});
