import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {actionDefinitionActivationCost, actionDefinitionFromAction} from "../module/helpers/action-definitions.mjs";
import {discoverActionConfigurationChoices} from "../module/helpers/action-configuration.mjs";
import {chooseClickAttack, isPlainWeaponAttack} from "../module/helpers/click-attack.mjs";
import {toggleKnockOut} from "../module/helpers/action-bar-context.mjs";
import {clickAttack, clickAttackOn, registerClickAttack} from "../module/applications/click-attack.mjs";
import {targetsAfterRefusal} from "../module/adapters/foundry-v14-targets.mjs";
import {movementLeft} from "../module/adapters/foundry-v14-movement-adapter.mjs";
import {chooseJump, jumpLanding, jumpTo} from "../module/applications/jump.mjs";
import {walkWithin} from "../module/adapters/foundry-v14-walk-path.mjs";
import {pickAt, pickFoundryTargets} from "../module/applications/area-placement.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";
import {srdItem} from "./fixtures/packed.mjs";

const candidate = (action, type, band) => ({action, type, band});
const choose = (attacks, {fallback=null, spent=[]}={}) => chooseClickAttack({attacks, fallback, usable: action => !spent.includes(action)});

test("an attack Extra Attack or Multiattack can pay for is still a click's", () => {
  const paid = (...ways) => ({attack: {type: "melee", statistic: "weapon"}, targeting: {type: "single"}, damage: [{}],
    costs: {anyOf: [...ways, ["action"]].map(way => way.map(capability => ({capability, amount: 1})))}});
  assert.equal(isPlainWeaponAttack(paid(["second-swing"]), ["second-swing"]), true, "its creature's Extra Attack pool, whatever its name");
  assert.equal(isPlainWeaponAttack(paid(["second-swing"])), false);
  assert.equal(isPlainWeaponAttack(paid(["move-attack-rend"], ["multiattack-rend"])), true);
  assert.equal(isPlainWeaponAttack(paid(["multiattack-replace", "multiattack"])), true, "two of a Multiattack's at once");
  assert.equal(isPlainWeaponAttack(paid(["multiattack", "ki"])), false, "never a limited use beside it");
});

test("with Extra Attack a click attacks twice: with the Action, then with the attack it left", t => {
  const {foe, hero} = table(t);
  hero.getExtraAttacks = () => ["extra-attack"];
  hero.system.pools = [{id: "extra-attack", value: 0, max: 1}];
  hero.items[0].actor = hero;
  // What the Action's data model gives the bar.
  hero.items[0].activationCost = actionDefinitionActivationCost(actionDefinitionFromAction(hero.items[0]).definition);
  assert.deepEqual([clickAttackOn(foe)?.action.name, clickAttackOn(foe)?.state], ["Sword", "ready"]);
  hero.system.resources.action.value = 0;
  assert.equal(clickAttackOn(foe).state, "unavailable");
  hero.system.pools[0].value = 1;
  assert.deepEqual([clickAttackOn(foe).action.name, clickAttackOn(foe).state], ["Sword", "ready"]);
});

test("a click makes the first usable attack in range: melee before ranged, long range last, the Unarmed Strike after all", () => {
  const [bow, sword, sling, fist] = [candidate("bow", "ranged", "normal"), candidate("sword", "melee", "reach"),
    candidate("sling", "ranged", "long"), candidate("fist", "melee", "reach")];
  assert.deepEqual(choose([bow, sword], {fallback: fist}), {action: "sword", state: "ready"});
  assert.deepEqual(choose([sling, bow]), {action: "bow", state: "ready"});
  assert.deepEqual(choose([bow, sword], {fallback: fist, spent: ["sword"]}), {action: "bow", state: "ready"});
  assert.deepEqual(choose([sword], {fallback: fist, spent: ["sword"]}), {action: "fist", state: "ready"});
  assert.deepEqual(choose([sword], {spent: ["sword"]}), {action: "sword", state: "unavailable"});
  assert.deepEqual(choose([candidate("sword", "melee", null)], {fallback: candidate("fist", "melee", null)}), {action: "sword", state: "outOfRange"});
  assert.equal(choose([]), null);
});

test("only a plain weapon attack is a click's: never a spell, a limited use, an area or another cost", () => {
  const strike = {attack: {type: "melee", statistic: "weapon"}, targeting: {type: "single"}, damage: [{}], costs: {allOf: [{capability: "action", amount: 1}]}};
  assert.equal(isPlainWeaponAttack(strike), true);
  for ( const change of [{attack: {type: "ranged", statistic: "spell"}}, {attack: null}, {targeting: {type: "area"}}, {damage: []},
    {costs: {allOf: [{capability: "bonus-action", amount: 1}]}}, {costs: {allOf: [{capability: "action", amount: 1}, {capability: "ki", amount: 1}]}},
    {costs: {anyOf: [[]]}}, {costs: {anyOf: [[{capability: "ki", amount: 1}], [{capability: "action", amount: 1}]]}},
    {costs: {anyOf: [[{capability: "multiattack", amount: 1}]]}}] ) assert.equal(isPlainWeaponAttack({...strike, ...change}), false, JSON.stringify(change));
});

/** A player's hero (selected, on its turn) and a hostile creature `apart` squares away. */
function table(t, {apart=1}={}) {
  restoreGlobals(t, "canvas", "game", "ui", "CONFIG", "Hooks", "document", "window");
  const used = [];
  const warned = [];
  const resources = {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}};
  const sword = {id: "sword", uuid: "Actor.hero.Item.sword", type: "action", name: "Sword", system: {definition: {schemaVersion: 1, id: "action:sword",
    label: "Sword", costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "d", expression: {type: "constant", value: 3}, damageType: "slashing", provenance: "weapon-base"}]}},
    use: async options => { used.push(options?.knockOut ? "Sword, knocking out" : "Sword"); return true; }};
  const items = [sword];
  items.get = id => items.find(item => item.id === id);
  const hero = {id: "hero", uuid: "Actor.hero", name: "Hero", type: "character", items, effects: [], statuses: new Set(), system: {resources}, toObject: () => ({system: {resources}})};
  const goblin = {id: "goblin", uuid: "Actor.goblin", name: "Goblin", type: "npc", items: [], effects: [], statuses: new Set(), system: {resources}, toObject: () => ({system: {resources}})};
  const scene = {id: "scene", grid: new FakeSquareGrid({size: 100}), tokens: []};
  const place = (id, actor, j, disposition, isOwner) => {
    const document = {id, name: actor.name, actor, disposition, parent: scene, x: j * 100, y: 0, width: 1, height: 1, elevation: 0,
      getOccupiedGridSpaceOffsets: () => [{i: j, j: 0}]};
    scene.tokens.push(document);
    return Object.assign(new (class { isOwner = isOwner; visible = true; })(), {document, actor, targeted: 0, center: {x: (j * 100) + 50, y: 50},
      bounds: {top: 0, contains: (x, y) => (x >= j * 100) && (x < (j + 1) * 100) && (y >= 0) && (y < 100)}, setTarget() { this.targeted += 1; }});
  };
  const me = place("me", hero, 0, 1, true);
  const foe = place("foe", goblin, apart, -1, false);
  const combat = {id: "c", started: true, round: 1, turn: 0, scene, combatant: {id: "1", tokenId: "me", sceneId: "scene", actor: hero},
    combatants: [{id: "1", tokenId: "me", sceneId: "scene", actor: hero}, {id: "2", tokenId: "foe", sceneId: "scene", actor: goblin}]};
  globalThis.canvas = {ready: true, scene, tokens: {active: true, controlled: [me], placeables: [me, foe]}, controls: {ruler: {active: false}}, regions: {},
    clientCoordinatesFromCanvas: point => point};
  globalThis.game = {activeTool: "select", user: {isGM: false}, combats: [combat], combat, settings: {get: (_scope, key) => (key === "clickToAttack") || undefined},
    i18n: {localize: key => key, format: key => key, has: () => false}};
  globalThis.ui = {notifications: {warn: message => warned.push(message), info: () => {}}};
  globalThis.CONFIG = {...globalThis.CONFIG, Item: {documentClass: {prototype: {use: async function() { used.push(this.id); }}}}};
  globalThis.Hooks = {on: () => 0};
  const body = {dataset: {}, append: () => {}, classList: {add() {}, remove() {}}};
  globalThis.document = {body, createElement: () => ({dataset: {}, style: {}, getBoundingClientRect: () => ({width: 0, height: 0}), append() {}, replaceChildren(...lines) { this.lines = lines; }})};
  globalThis.window = {innerWidth: 1000};
  return {me, foe, hero, goblin, combat, used, warned, sword, resources};
}

test("underwater a click counts a foe beyond a weapon's normal range as out of range", t => {
  const {foe, me, sword} = table(t, {apart: 5});
  Object.assign(sword.system.definition, {range: {type: "ranged", normal: {value: 20, unit: "ft"}, long: {value: 60, unit: "ft"}},
    attack: {type: "ranged", statistic: "weapon", defenseKey: "ac", weapon: {category: "martial", base: "longbow"}}});
  assert.equal(clickAttackOn(foe).state, "ready");
  me.document.parent.flags = {wildpath: {environment: {underwater: true}}};
  assert.equal(clickAttackOn(foe).state, "outOfRange");
});

test("on its turn a player's click attacks the enemy in reach; beyond it, it says so and uses nothing", async t => {
  const near = table(t);
  assert.deepEqual([clickAttackOn(near.foe)?.action.name, clickAttackOn(near.foe)?.state], ["Sword", "ready"]);
  await clickAttack(near.foe);
  assert.deepEqual([near.used, near.foe.targeted], [["Sword"], 1]);
  toggleKnockOut("Actor.hero");
  t.after(() => toggleKnockOut("Actor.hero"));
  const sparing = table(t);
  sparing.combat.id = "sparing";
  await clickAttack(sparing.foe);
  assert.deepEqual(sparing.used, ["Sword, knocking out"], "with Knock out on, on its bar");
  const far = table(t, {apart: 4});
  far.sword.activationCost = actionDefinitionActivationCost(actionDefinitionFromAction(far.sword).definition);
  far.resources.action.value = 0;
  await clickAttack(far.foe);
  assert.deepEqual([far.used, far.foe.targeted, far.warned], [[], 0, ["WILDPATH.REFUSAL.OutOfRange"]], "no attack left: nothing to walk for");
  const beyond = table(t, {apart: 9});
  walks(beyond.me); walks(beyond.foe);
  await clickAttack(beyond.foe);
  assert.deepEqual([beyond.used, beyond.warned], [[], ["WILDPATH.CLICKATTACK.NoWay"]]);
});

/** What Foundry's Token answers for each step on an open field with `walls` ("x,y" fields nothing enters). */
function walks(token, walls=[]) {
  const {document} = token;
  Object.defineProperty(document, "_source", {configurable: true, get: () => ({x: document.x, y: document.y, elevation: 0})});
  // The spaces of the direct way, each once.
  document.getCompleteMovementPath = ([from, to]) => {
    const steps = Math.max(1, Math.round(Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) / 100));
    const along = (a, b, step) => a + (Math.round((b - a) * step / steps / 100) * 100);
    return Array.from({length: steps + 1}, (_, step) => ({x: along(from.x, to.x, step), y: along(from.y, to.y, step)}));
  };
  document.toObject = () => ({x: document.x, y: document.y, width: 1, height: 1, elevation: 0});
  document.getOccupiedGridSpaceOffsets = (position=document) => [{i: position.x / 100, j: position.y / 100}];
  const at = ({x, y}) => `${x / 100},${y / 100}`;
  document.moves = [];
  document.move = async (path, options) => {
    document.moves.push([path.map(at), options.method]);
    // Whole pixels, as Foundry stores them.
    Object.assign(document, token.stopsAt ?? {x: Math.round(path.at(-1).x), y: Math.round(path.at(-1).y)});
    return true;
  };
  return Object.assign(token, {getSnappedPosition: point => point,
    constrainMovementPath: path => [path, path.some(point => walls.includes(at(point)))]});
}

test("Jump lands where its player clicks: within its length and movement, with nothing in the way", async t => {
  const {me, foe, goblin, hero, resources} = table(t, {apart: 3});
  walks(me); walks(foe);
  Object.assign(me.document.parent.grid, {getTopLeftPoint: ({i, j}) => ({x: i * 100, y: j * 100}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 20})});
  Object.assign(me.document, {object: me, getCenterPoint: (at=me.document) => ({x: at.x + 50, y: at.y + 50})});
  hero.system.abilities = {might: {value: 20}};
  const field = (i, j) => ({x: (i * 100) + 50, y: (j * 100) + 50});
  const judged = (...points) => { const landingAt = jumpLanding(me.document, {}); return points.map(point => landingAt(point).key ?? "ok"); };
  assert.deepEqual(judged(field(2, 0), field(3, 0), field(2, 2), field(0, 0), field(0, 3)),
    ["ok", "WILDPATH.JUMP.TooFar", "ok", "WILDPATH.JUMP.Here", "WILDPATH.JUMP.TooFar"], "10 feet standing, of Might 20");
  assert.equal(jumpLanding(me.document, {feet: 30})(field(4, 0)).key, "WILDPATH.JUMP.Blocked", "an enemy on the way");
  assert.equal(jumpLanding(me.document, {feet: 30})(field(0, 5)).ok, true, "Baldur's Gate 3's goes its own distance");
  walks(me, ["1,0"]);
  assert.deepEqual(judged(field(2, 0)), ["WILDPATH.JUMP.Blocked"], "a wall");
  walks(me);
  resources.movement.value = 5;
  assert.deepEqual(judged(field(2, 0)), ["WILDPATH.JUMP.NoMovement"]);
  resources.movement.value = 10;
  assert.equal(jumpLanding(me.document, {feet: 30})(field(0, 5)).ok, true, "for 10 feet of movement");
  assert.equal(jumpLanding(me.document, {feet: 30})(field(3, 0)).key, "WILDPATH.TELEPORT.Occupied");
  foe.document.object = {visible: false};
  assert.equal(jumpLanding(me.document, {feet: 30})(field(3, 0)).ok, true, "one its player can't see is not told of");
  delete foe.document.object;
  goblin.statuses.add("dead");
  assert.equal(jumpLanding(me.document, {feet: 30})(field(3, 0)).ok, true, "a corpse takes no space up");
  // 20 feet jumped already this turn: that was the turn's leap, and Might 20 goes 10 feet standing.
  me.document.movementHistory = [{x: 400, y: 0, action: "walk", movementId: "a"}, {x: 0, y: 0, action: "jump", movementId: "a"}];
  assert.equal(jumpLanding(me.document, {feet: 30})(field(0, 5)).key, "WILDPATH.JUMP.TooFar", "said before the Bonus Action is spent");
  me.document.movementHistory = [];
  assert.equal(await jumpTo(me.document, {x: 200, y: 0}, {}), true);
  assert.deepEqual(me.document.moves, [[["2,0"], "dragging"]]);
});

test("landing a jump in Difficult Terrain takes an Acrobatics check of 10, or its creature falls Prone", async t => {
  const {me, hero} = table(t);
  const fallen = [];
  me.document.object = me;
  me.document.parent.regions = [{behaviors: [{type: "modifyMovementCost", system: {difficulties: {walk: 2}}}], testPoint: () => true}];
  hero.toggleStatusEffect = async id => { fallen.push(id); };
  for ( const [total, prone] of [[10, []], [9, ["prone"]]] ) {
    walks(me);
    fallen.length = 0;
    hero.rollTest = async ({skill, reason}) => { assert.deepEqual([skill, reason], ["acrobatics", "WILDPATH.JUMP.Landing"]); return {total}; };
    await jumpTo(me.document, {x: total * 100, y: 0}, {});
    assert.deepEqual(fallen, prone);
  }
});

test("the way to an enemy: the cheapest one within the movement left, around walls and creatures, never telling of an unseen one", t => {
  const {me, foe, goblin} = table(t, {apart: 4});
  walks(me); walks(foe);
  const way = (most=30) => walkWithin({token: me, target: foe, feet: 5, most});
  assert.deepEqual([way().cost, way().points.length], [15, 4]);
  const {grid} = me.document.parent, order = grid.getAdjacentOffsets;
  grid.getAdjacentOffsets = ({i, j}) => [[1, -1], [1, 1], [1, 0]].map(([di, dj]) => ({i: i + di, j: j + dj}));
  assert.ok(way().points.every(({y}) => y === 0), "straight ahead when a zigzag costs the same");
  grid.getAdjacentOffsets = order;
  assert.equal(way(10), null, "too far for what is left");
  // A wall across the lane, open two fields down.
  const wall = ["2,-6", "2,-5", "2,-4", "2,-3", "2,-2", "2,-1", "2,0", "2,1"];
  walks(me, wall);
  assert.equal(way(25), null);
  assert.deepEqual([way().cost, way().points.some(({x, y}) => (x === 200) && (y === 200))], [30, true]);
  // Only the lane is open. Another enemy in it bars the way; one this player can't see does not, as that would tell of it.
  walks(me, [...wall.filter(field => field !== "2,0"), "2,2", "2,3", "2,4", "2,5", "2,6"]);
  const other = {id: "other", name: "Other", actor: {...goblin, uuid: "Actor.other"}, disposition: -1, parent: me.document.parent, x: 200, y: 0,
    width: 1, height: 1, elevation: 0, getOccupiedGridSpaceOffsets: () => [{i: 2, j: 0}]};
  me.document.parent.tokens.push(other);
  assert.equal(way(), null);
  other.hidden = true;
  assert.equal(way().cost, 15);
  other.hidden = false;
  game.settings.get = (_scope, key) => (key === "creaturesBlockMovement") ? false : undefined;
  assert.equal(way().cost, 15, "a world where creatures bar no one");
  // Difficult Terrain in the lane costs what the authority charges.
  me.document.parent.regions = [{testPoint: ({x}) => (x > 100) && (x < 300), behaviors: [{type: "modifyMovementCost", system: {difficulties: {walk: 2}}}]}];
  assert.equal(way(15), null);
  assert.equal(way().cost, 25);
});

test("the feet left are those of the mode the Token moves in, as the authority budgets them", () => {
  const actor = {statuses: new Set(), system: {resources: {movement: {value: 0, max: 5, spent: 5}}, speeds: {walk: 5, fly: 60}}};
  const [previous, own] = [globalThis.game, {combats: [{started: true, combatants: [{actor}]}], settings: {get: () => undefined}}];
  globalThis.game = own;
  try {
    const feet = movementMode => movementLeft({actor, movementMode, grid: {distance: 5, units: "ft"}});
    assert.deepEqual([feet("fly"), feet("walk")], [55, 0]);
    // A Prone creature crawls where it would walk, jump or swim, and can't fly: half as far; free again outside an encounter.
    Object.assign(actor, {statuses: new Set(["prone"]), system: {resources: {movement: {value: 30, max: 30, spent: 0}}, speeds: {walk: 30, swim: 40, fly: 60}}});
    assert.deepEqual([feet("walk"), feet("jump"), feet("crawl"), feet("swim"), feet("fly")], [15, 15, 15, 15, 0]);
    actor.system.resources.movement = {value: 15, max: 30, spent: 15};
    assert.equal(feet("walk"), 7.5);
    actor.statuses = new Set();
    assert.equal(feet("walk"), 15, "stood up for 15 feet, it walks the rest");
    actor.statuses = new Set(["prone"]);
    own.combats = [];
    assert.ok(feet("walk") > 1000);
  } finally { globalThis.game = previous; }
});

test("a click on an enemy out of range shows the way, the next one walks it and attacks; stopped on the way, it does not", async t => {
  const previous = {foundry: globalThis.foundry, Actor: globalThis.Actor};
  t.after(() => Object.assign(globalThis, previous));
  // Only what the ruler's warnings need to import the real Actor class.
  globalThis.Actor ??= class {};
  globalThis.foundry = {...previous.foundry, data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => !Object.keys(value).length}};
  for ( const stopped of [false, true] ) {
    const scene = table(t, {apart: 4});
    const {me, foe, used, warned} = scene;
    walks(me); walks(foe);
    if ( stopped ) me.stopsAt = {x: 100, y: 0};
    // A snapped place may lie between pixels (a hex's corner).
    me.getSnappedPosition = ({x, y}) => ({x: Math.round(x) + 0.25, y});
    const drawn = [];
    Object.assign(canvas, {grid: {units: "ft"}, interface: {grid: {addHighlightLayer: () => {}, destroyHighlightLayer: () => drawn.push("gone"),
      highlightPosition: (_name, {x, y}) => drawn.push([x, y])}}});
    canvas.tokens.hover = foe;
    me.document.parent.grid.getTopLeftPoint = ({i, j}) => ({x: i * 100, y: j * 100});
    await clickAttack(foe);
    assert.deepEqual([used, me.document.moves, drawn.length], [[], [], 3], "the first click moves nobody");
    await clickAttack(foe);
    assert.deepEqual([me.document.moves.length, me.document.moves[0][1], drawn.at(-1)], [1, "dragging", "gone"]);
    assert.deepEqual([used, foe.targeted, warned], stopped ? [[], 0, ["WILDPATH.CLICKATTACK.Stopped"]] : [["Sword"], 1, []]);
  }
});

test("an enemy in range behind Total Cover is one to walk to, to a place that sees it", t => {
  const {me, foe, sword} = table(t, {apart: 3});
  sword.system.definition = {...sword.system.definition, range: {type: "ranged", distance: {value: 60, unit: "ft"}}};
  assert.deepEqual([clickAttackOn(foe).state, clickAttackOn(foe).covered], ["ready", false]);
  const {parent} = me.document;
  parent.walls = [{c: [200, -1000, 200, 200], sight: 20, move: 20}];
  const {state, walkable, covered} = clickAttackOn(foe);
  assert.deepEqual([state, walkable, covered], ["outOfRange", true, true]);
  walks(me); walks(foe);
  const end = walkWithin({token: me, target: foe, feet: 60, most: 30, clear: ({y}) => y >= 200}).points.at(-1);
  assert.equal(end.y, 200, "in range from the start, but only seen from below the wall");
});

test("an Action lets go of its targets once it is done; a refused one and one on no creature leave those chosen before it", async t => {
  const {me, foe, hero, sword} = table(t);
  restoreGlobals(t, "Item");
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const targets = new Set();
  for ( const token of [me, foe] ) token.setTarget = on => { targets[on ? "add" : "delete"](token); };
  let ok = true;
  let keep = false;
  let resolutionId, early;
  const during = [];
  const {get} = game.settings;
  Object.assign(game, {wildpath: {executeActionIntent: async () => { during.push(targets.size); early?.(); return {ok, resolutionId}; }},
    settings: {get: (scope, key) => (key === "keepTargets") ? keep : get(scope, key)}});
  game.user.targets = targets;
  const use = async ({chosen=[foe], ...over}={}) => {
    targets.clear();
    for ( const token of chosen ) targets.add(token);
    const {definition} = sword.system;
    const item = new WildPathItem({...sword, use: undefined, actor: hero, system: {getActivationCost: () => definition.costs, definition: {...definition, ...over}}});
    await WildPathItem.prototype.use.call(item, {aim: true});
    return [...targets];
  };
  assert.deepEqual([await use(), during], [[], [1]], "chosen by hand: kept until it is done");
  assert.deepEqual(await use({targeting: {type: "multiple", required: true, count: 2}, chosen: [me, foe]}), [], "each of several");
  assert.deepEqual(await use({targeting: {type: "self"}, range: {type: "self"}, attack: undefined, damage: undefined}), [foe], "a Dash first: the attack after it has its target");
  hero.rollTest = async () => { during.push(targets.size); };
  const test = skills => ({targeting: {type: "self"}, range: {type: "self"}, attack: undefined, damage: undefined, metadata: {test: skills}});
  assert.deepEqual([await use(test({skills: ["arcana"]})), during.at(-1)], [[], 1], "Study: about the creature targeted, which the check reads");
  assert.deepEqual(await use(test({skills: ["perception"], finds: ["perception"]})), [foe], "Search: about none");
  ok = false;
  assert.deepEqual(await use(), [foe], "refused: try again");
  ok = true;
  // A player's Action is refused by the GM's client, after it was sent (or, rarely, before the send is answered).
  resolutionId = "resolution:1";
  assert.deepEqual(await use(), []);
  targetsAfterRefusal("resolution:another");
  assert.deepEqual([...targets], []);
  targetsAfterRefusal("resolution:1");
  assert.deepEqual([...targets], [foe], "refused by the GM's client: chosen again");
  resolutionId = "resolution:2";
  await use();
  targets.add(me);
  targetsAfterRefusal("resolution:2");
  assert.deepEqual([...targets], [me], "not over a new choice");
  resolutionId = "resolution:3";
  early = () => targetsAfterRefusal("resolution:3");
  assert.deepEqual(await use(), [foe], "refused before the send was answered: kept");
  resolutionId = early = undefined;
  keep = true;
  assert.deepEqual(await use({chosen: [me, foe]}), [me, foe], "the setting: those chosen by hand stay");
  // A click on an enemy chooses it for that attack alone.
  sword.use = async () => false;
  await clickAttack(foe);
  assert.deepEqual([...targets].includes(foe), true);
  keep = false;
  await clickAttack(foe);
  assert.deepEqual([...targets].includes(foe), false, "cancelled too");
});

test("in a form that keeps no weapons a click is not its own weapon's", t => {
  const {foe, hero} = table(t);
  hero.transformation = {effect: {id: "shape"}, policy: {formRef: "Actor.wolf"}};
  assert.equal(clickAttackOn(foe).action.id, "common-unarmed");
  hero.transformation.policy.keepItemTypes = ["action"];
  assert.equal(clickAttackOn(foe).action.name, "Sword");
});

test("with no weapon, a click is an Unarmed Strike", async t => {
  const {foe, hero, used} = table(t);
  hero.items.length = 0;
  await clickAttack(foe);
  assert.deepEqual(used, ["common-unarmed"]);
});

test("any other click stays Foundry's", t => {
  const cases = {
    "the GM's": () => { game.user.isGM = true; },
    "the setting off": () => { game.settings.get = () => false; },
    "off turn": ({combat}) => { combat.combatant = combat.combatants[1]; },
    "out of combat": ({combat}) => { combat.started = false; },
    "another tool": () => { game.activeTool = "target"; },
    "nothing selected": () => { canvas.tokens.controlled = []; },
    "two selected": ({me}) => { canvas.tokens.controlled = [me, me]; },
    "measuring": () => { canvas.controls.ruler.active = true; },
    "a planned move": () => { canvas.tokens._movementPlanningContext = {}; },
    "an ally": ({foe}) => { foe.document.disposition = 1; },
    "a neutral creature": ({foe}) => { foe.document.disposition = 0; },
    "a dead one": ({goblin}) => { goblin.statuses.add("dead"); },
    "one out of sight": ({foe}) => { foe.visible = false; },
    "one its user owns": ({foe}) => { foe.isOwner = true; }
  };
  for ( const [name, change] of Object.entries(cases) ) {
    const scene = table(t);
    change(scene);
    assert.equal(clickAttackOn(scene.foe), null, name);
  }
});

test("the attack waits for the release: a drag, a long press, a key held and a double click's second half are none", async t => {
  const {foe, used} = table(t);
  class Core {
    calls = [];
    _canControl() { return false; }
    _onClickLeft() { this.calls.push("click"); }
    _onUnclickLeft() { this.calls.push("unclick"); }
    _onLongPress() { this.calls.push("ping"); }
    _onHoverIn() {} _onHoverOut() {}
  }
  const config = {Token: {objectClass: Core}};
  registerClickAttack(config);
  const token = Object.assign(new config.Token.objectClass(), foe);
  const at = (x, more={}) => ({type: "pointerdown", button: 0, clientX: x, clientY: 0, stopPropagation() {}, ...more});
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(token._canControl({}, at(0)), true, "a player's press on an enemy arrives");
  assert.equal(token._canControl({}), false, "but never controls it");
  assert.equal(token._canControl({}, at(0, {shiftKey: true})), false);
  // Earlier tests attacked just now: the double click's time is over.
  const now = Date.now() + 420;
  t.mock.method(Date, "now", () => now);
  token._onClickLeft(at(0)); token._onUnclickLeft(at(40)); await settle();
  assert.deepEqual(used, [], "a drag");
  token._onClickLeft(at(0)); token._onLongPress(at(0), {}); token._onUnclickLeft(at(0)); await settle();
  assert.deepEqual([used, token.calls], [[], ["ping", "unclick"]], "a long press pings");
  token._onClickLeft(at(0)); token._onUnclickLeft(at(2)); await settle();
  assert.deepEqual(used, ["Sword"]);
  token._onClickLeft(at(0)); token._onUnclickLeft(at(0)); await settle();
  assert.deepEqual(used, ["Sword"], "a double click attacks once");
});

test("a creature that dies is no longer its user's target; one with another condition, or another user's target, is as it was", t => {
  table(t);
  const saved = globalThis.Hooks;
  t.after(() => { globalThis.Hooks = saved; });
  const heard = {};
  globalThis.Hooks = {on: (name, callback) => { heard[name] = callback; return 1; }};
  registerClickAttack({Token: {objectClass: class {}}});
  const released = [];
  const aimed = (name, users) => ({targeted: new Set(users), setTarget: on => released.push([name, on])});
  heard.applyTokenStatusEffect(aimed("prone", [globalThis.game.user]), "prone", true);
  heard.applyTokenStatusEffect(aimed("other's", []), "dead", true);
  heard.applyTokenStatusEffect(aimed("revived", [globalThis.game.user]), "dead", false);
  heard.applyTokenStatusEffect(aimed("slain", [globalThis.game.user]), "dead", true);
  assert.deepEqual(released, [["slain", false]]);
});

/** What aiming listens to on the board (`heard`), and an `event` there. */
function board(t) {
  const saved = [globalThis.addEventListener, globalThis.removeEventListener];
  t.after(() => { [globalThis.addEventListener, globalThis.removeEventListener] = saved; });
  const heard = {};
  const view = {addEventListener: (name) => assert.notEqual(name, "pointerdown", "on the board PIXI hears the press first"), removeEventListener: () => {}};
  Object.assign(globalThis, {addEventListener: (name, handler) => { heard[name] = handler; }, removeEventListener: () => {}});
  Object.assign(canvas, {app: {view}, canvasCoordinatesFromClient: point => point, grid: {getTopLeftPoint: () => ({x: 0, y: 0})},
    interface: {grid: {addHighlightLayer() {}, clearHighlightLayer() {}, destroyHighlightLayer() {}, highlightPosition() {}}}});
  const event = more => ({button: 0, target: view, stopImmediatePropagation() {}, preventDefault() {}, ...more});
  return {heard, event};
}

test("a creature chosen in the party frame is aimed at as its Token is: the same range and sight, whatever lies over it", async t => {
  const {me, foe, warned, sword} = table(t);
  const {heard, event} = board(t);
  const aim = (more={}) => pickFoundryTargets({definition: sword.system.definition, sourceToken: me.document, tokens: () => canvas.tokens.placeables, ...more});
  const picked = aim();
  pickAt(me);
  foe.visible = false;
  pickAt(foe);
  assert.deepEqual(warned, ["WILDPATH.AIM.NoCreature", "WILDPATH.AIM.NoCreature"], "its own attacker, and one not seen");
  foe.visible = true;
  const inside = me.bounds.contains;
  me.bounds.contains = () => true;
  pickAt(foe);
  assert.deepEqual([...await picked], [[foe, 1]]);
  me.bounds.contains = inside;
  // With the keyboard on a member, Enter presses it until enough are chosen, then finishes.
  const several = aim({definition: {range: sword.system.definition.range}, count: 3, min: 1});
  const enter = () => { let kept = 0; heard.keydown(event({key: "Enter", target: {closest: selector => (selector === ".party-member")}, preventDefault() { kept++; }})); return kept; };
  assert.equal(enter(), 0);
  pickAt(foe);
  assert.equal(enter(), 1);
  assert.deepEqual([...await several], [[foe, 1]]);
});

test("a click too far to jump to says so in words and the choice goes on", async t => {
  const {me, hero, warned} = table(t, {apart: 5});
  walks(me);
  const {heard, event} = board(t);
  Object.assign(me.document.parent.grid, {getTopLeftPoint: ({i, j}) => ({x: i * 100, y: j * 100}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 20})});
  Object.assign(me.document, {object: me, getCenterPoint: (at=me.document) => ({x: at.x + 50, y: at.y + 50})});
  hero.system.abilities = {might: {value: 20}};
  const chosen = chooseJump(me.document, {});
  heard.pointerdown(event({clientX: 50, clientY: 450}));
  assert.deepEqual(warned, ["WILDPATH.JUMP.TooFar"]);
  heard.pointerdown(event({clientX: 50, clientY: 250}));
  assert.deepEqual(await chosen, {x: 0, y: 200});
});

test("the page is marked while a creature is picked, a second pick included, and its button has the focus back after", async t => {
  const {me, sword} = table(t);
  const {heard, event} = board(t);
  const saved = globalThis.document;
  t.after(() => { globalThis.document = saved; });
  const classes = new Set();
  let focused = 0;
  globalThis.document = {activeElement: {focus: () => { focused++; }}, body: {classList: {add: name => classes.add(name), remove: name => classes.delete(name)}}};
  const aim = () => pickFoundryTargets({definition: sword.system.definition, sourceToken: me.document, tokens: () => canvas.tokens.placeables});
  const first = aim();
  const second = aim();
  await first;
  assert.deepEqual([...classes], ["wildpath-picking"]);
  // The sheet it was used from folds to its header meanwhile, so it does not lie over the board.
  assert.match(readFileSync(new URL("../styles/wildpath.css", import.meta.url), "utf8"),
    /body\.wildpath-picking \.application\.wildpath\.sheet \{ height: [^;]+!important;/u);
  heard.keydown(event({key: "Escape"}));
  assert.equal(await second, null);
  assert.deepEqual([[...classes], focused], [[], 2]);
  // Targeting redrew the bar meanwhile: the button now there has the focus.
  let anew = 0;
  Object.assign(globalThis.document, {activeElement: {name: "use:action:sword", isConnected: false, focus: () => { focused++; }},
    getElementsByName: name => [{focus: () => { if ( name === "use:action:sword" ) anew++; }}]});
  const third = aim();
  heard.keydown(event({key: "Escape"}));
  await third;
  assert.deepEqual([focused, anew], [2, 1]);
});

test("aiming takes the next creature clicked in range, and Escape cancels", async t => {
  const {me, foe, warned, sword} = table(t);
  const {heard, event} = board(t);
  const aim = (more={}) => pickFoundryTargets({definition: sword.system.definition, sourceToken: me.document, tokens: () => canvas.tokens.placeables, ...more});
  const picked = aim();
  assert.equal(clickAttackOn(foe), null, "a click is the aim's while it is open");
  heard.pointerdown(event({clientX: 950, clientY: 50}));
  heard.pointerdown(event({clientX: 50, clientY: 50}));
  assert.deepEqual(warned, ["WILDPATH.AIM.NoCreature", "WILDPATH.AIM.NoCreature"], "nobody, and the attacker itself");
  heard.pointerdown(event({clientX: 150, clientY: 50}));
  assert.deepEqual([...await picked], [[foe, 1]]);
  // An Action that may be used on nobody seen takes a click on an empty space so, never one on its own user.
  const nobody = aim({untargeted: true});
  heard.pointerdown(event({clientX: 50, clientY: 50}));
  heard.pointerdown(event({clientX: 950, clientY: 50}));
  assert.deepEqual([...await nobody], []);
  // Up to three, each targeted as it is clicked: a second click lets one go, and Enter finishes early.
  const targeted = new Set();
  for ( const token of [me, foe] ) token.setTarget = on => { targeted[on ? "add" : "delete"](token); };
  const enter = () => { let kept = 0; heard.keydown(event({key: "Enter", preventDefault() { kept++; }})); return kept; };
  const at = x => heard.pointerdown(event({clientX: x, clientY: 50}));
  const open = {definition: {range: sword.system.definition.range}, count: 3, min: 1};
  const bless = aim(open);
  warned.length = 0;
  enter();
  assert.deepEqual(warned, ["WILDPATH.AIM.NoCreature"], "nobody chosen yet");
  at(50); at(150);
  assert.deepEqual([...targeted], [me, foe]);
  at(50);
  assert.deepEqual([...targeted], [foe], "a second click lets it go and keeps the other");
  assert.equal(enter(), 1, "the bar's focused button is not pressed too");
  assert.deepEqual([...await bless], [[foe, 1]]);
  const darts = aim({...open, repeatable: true});
  at(150); at(150); at(50);
  assert.deepEqual([...await darts], [[foe, 2], [me, 1]], "again is another dart, and the last one finishes");
  const given = aim(open);
  at(150);
  heard.keydown(event({key: "Escape"}));
  assert.equal(await given, null);
  assert.deepEqual([...targeted], [me], "cancelled: what it targeted is let go");
  const replaced = aim();
  const cancelled = aim();
  assert.equal(await replaced, null, "another button is a change of mind");
  heard.keydown(event({key: "Escape"}));
  assert.equal(await cancelled, null);
  assert.ok(clickAttackOn(foe), "clicks attack again");
});

test("Item#use casts an unprepared Ritual only with Ritual Adept, outside combat", async t => {
  const {hero, warned} = table(t);
  restoreGlobals(t, "Item");
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const declared = [];
  Object.assign(game, {wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }}, combat: null, combats: []});
  game.user.targets = new Set();
  hero.toObject = () => ({system: hero.system});
  const detect = srdItem("detect-magic-phbsplDetectMagi");
  detect.system.prepared = false;
  const spell = new WildPathItem({...detect, id: "detect", uuid: "Actor.hero.Item.detect", actor: hero});
  spell.system.getActivationCost = () => spell.system.definition.costs;
  hero.items.push(spell);
  const cast = () => spell.use({configuration: {choices: {}}});
  assert.equal(await cast(), false);
  assert.deepEqual(warned.splice(0), ["WILDPATH.ITEM.NotPrepared"]);
  hero.items.push({...srdItem("ritual-adept-phbwzdRitualAdep"), id: "adept"});
  assert.equal(await cast(), true, warned.join());
  assert.equal(declared.length, 1);
  game.combat = {id: "c", started: true, round: 1, turn: 0, combatants: []};
  assert.equal(await cast(), false, "in combat");
  assert.deepEqual([warned, declared.length], [["WILDPATH.ITEM.NotPrepared"], 1]);
});

test("a summon asks for one click for each creature its chosen slot brings", async t => {
  const {hero} = table(t);
  const {heard, event} = board(t);
  restoreGlobals(t, "Item");
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const declared = [];
  Object.assign(game, {wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }}});
  game.user.targets = new Set();
  Object.assign(canvas.grid, {getOffset: ({x, y}) => ({i: Math.floor(y / 100), j: Math.floor(x / 100)}), getTopLeftPoint: ({i, j}) => ({x: j * 100, y: i * 100})});
  hero.system.pools = [3, 4].map(level => ({id: `spell-slot.${level}`, value: 1, max: 1}));
  hero.toObject = () => ({system: hero.system});
  const definition = {...srdItem("animate-dead-phbsplAnimateDea").system.definition, longUse: null, range: {type: "ranged", distance: {value: 500, unit: "ft"}}};
  const spell = new WildPathItem({type: "action", name: "Raise", id: "raise", uuid: "Actor.hero.Item.raise", actor: hero,
    system: {active: true, prepared: true, definition, ruleElements: [], getActivationCost: () => definition.costs}});
  const requests = discoverActionConfigurationChoices({definition, actorSystem: hero.system}).requests;
  const creatures = requests.find(({id}) => id === definition.summon.choiceId), slots = requests.find(({id}) => id === "spell-slot");
  const placed = async level => {
    const used = spell.use({configuration: {choices: {[creatures.id]: {optionId: creatures.options[0].id},
      "spell-slot": {paymentOptionId: slots.options.find(option => JSON.stringify(option).includes(`spell-slot.${level}`)).id}}}});
    for ( let x = 50; !declared.length && (x < 1000); x += 100 ) {
      await new Promise(resolve => setTimeout(resolve, 0));
      heard.pointerdown?.(event({clientX: x, clientY: 50}));
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    await used;
    return declared.pop().summon.points.length;
  };
  assert.deepEqual([await placed(3), await placed(4)], [1, 3]);
});

test("Item#use aims with the chosen slot's count and sends each creature's darts; with targets already it aims at nothing", async t => {
  const {me, foe, hero} = table(t);
  const {heard, event} = board(t);
  restoreGlobals(t, "Item");
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const targets = new Set();
  for ( const token of [me, foe] ) token.setTarget = on => { targets[on ? "add" : "delete"](token); };
  const declared = [];
  let keep = false;
  const {get} = game.settings;
  Object.assign(game, {wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }},
    settings: {get: (scope, key) => (key === "keepTargets") ? keep : get(scope, key)}});
  game.user.targets = targets;
  hero.system.pools = [1, 2].map(level => ({id: `spell-slot.${level}`, value: 1, max: 1}));
  hero.toObject = () => ({system: hero.system});
  const spell = srdItem("magic-missile-phbsplMagicMissi");
  const missile = new WildPathItem({...spell, id: "missile", uuid: "Actor.hero.Item.missile", actor: hero});
  missile.system.getActivationCost = () => spell.system.definition.costs;
  const {options} = discoverActionConfigurationChoices({definition: spell.system.definition, actorSystem: hero.system}).requests[0];
  const cast = level => missile.use({aim: true, configuration: {choices: {"spell-slot":
    {paymentOptionId: options.find(option => JSON.stringify(option).includes(`spell-slot.${level}`)).id}}}});
  const click = async (...xs) => {
    await new Promise(resolve => setTimeout(resolve, 0));
    for ( const x of xs ) heard.pointerdown(event({clientX: x, clientY: 50}));
  };
  const sent = async (level, ...xs) => {
    targets.clear();
    const used = cast(level);
    await click(...xs);
    assert.equal(await used, true);
    assert.deepEqual([...targets], keep ? [foe] : [], "let go, so the next asks for its own; with the setting on a foe stays, not oneself, whom the next attack would strike");
    return declared.pop().targetRefs.map(ref => [ref.tokenId, ref.count]);
  };
  assert.deepEqual(await sent(1, 150, 150, 50), [["foe", 2], ["me", 1]]);
  assert.deepEqual(await sent(2, 50, 150, 150, 150), [["me", 1], ["foe", 3]], "a level 2 slot has a fourth dart");
  keep = true;
  await sent(1, 150, 150, 50);
  keep = false;
  targets.clear();
  for ( const token of [me, foe] ) targets.add(token);
  assert.deepEqual(await cast(1), true, "with targets already, it is used on them");
  assert.deepEqual(declared.pop().targetRefs.map(ref => [ref.tokenId, ref.count]), [["me", undefined], ["foe", undefined]]);
  targets.clear();
  const early = cast(1);
  await click(150);
  heard.keydown(event({key: "Enter"}));
  await early;
  assert.deepEqual(declared.pop().targetRefs.map(ref => [ref.tokenId, ref.count]), [["foe", undefined]], "finished early: the authority shares the darts");
  targets.clear();
  const cancelled = cast(1);
  await click(150);
  heard.keydown(event({key: "Escape"}));
  assert.deepEqual([await cancelled, declared.length, targets.size], [false, 0, 0]);
  // Another press while aiming starts over: nothing is cast at the half-chosen.
  const first = cast(1);
  await click(150);
  const second = cast(1);
  assert.equal(await first, false);
  await click(50, 50);
  // Targeted another way meanwhile (Foundry's T key): not one of those aimed at.
  targets.add(foe);
  await click(50);
  assert.equal(await second, true);
  assert.deepEqual(declared.splice(0).map(intent => intent.targetRefs.map(ref => [ref.tokenId, ref.count])), [[["me", 3]]]);
  assert.deepEqual([...targets], []);
  foe.document.disposition = me.document.disposition;
  keep = true;
  const friendly = cast(1);
  await click(150, 150, 150);
  assert.equal(await friendly, true);
  assert.deepEqual([...targets], [], "a friend too");
});

test("an Action that also ends areas or spells on objects lets its user click a creature; an empty space asks which effect, if there is one", async t => {
  const {me, foe, hero, goblin} = table(t);
  const {heard, event} = board(t);
  restoreGlobals(t, "Item", "foundry");
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const [targets, declared, hints, asked] = [new Set(), [], [], []];
  for ( const token of [me, foe] ) token.setTarget = on => { targets[on ? "add" : "delete"](token); };
  Object.assign(game, {wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }}});
  game.user.targets = targets;
  ui.notifications.info = hint => void hints.push(hint);
  globalThis.foundry = {utils: {escapeHTML: String},
    applications: {api: {DialogV2: {input: async ({content}) => { asked.push(content); return {target: "object:blade"}; }}}}};
  hero.system.pools = [{id: "spell-slot.3", value: 1, max: 1}];
  hero.toObject = () => ({system: hero.system});
  const spell = srdItem("dispel-magic-phbsplDispelMagi");
  const dispel = new WildPathItem({...spell, id: "dispel", uuid: "Actor.hero.Item.dispel", actor: hero});
  dispel.system.getActivationCost = () => spell.system.definition.costs;
  const cast = async (...xs) => {
    targets.clear();
    const used = dispel.use({aim: true, configuration: {choices: {}}});
    await new Promise(resolve => setTimeout(resolve, 0));
    for ( const x of xs ) heard.pointerdown(event({clientX: x, clientY: 50}));
    assert.equal(await used, true);
    const {targetRefs, dispelObject} = declared.pop();
    return [targetRefs.map(ref => ref.tokenId), dispelObject ?? null, hints.pop()];
  };
  assert.deepEqual(await cast(550, 150), [["foe"], null, "WILDPATH.AIM.Choose"], "with nothing else in range an empty space is no answer");
  goblin.items.push({name: "Blade", effects: [{uuid: "blade", name: "Magic Weapon", flags: {wildpath: {enchantment: {spellLevel: 2}}}}]});
  assert.deepEqual(await cast(150), [["foe"], null, "WILDPATH.AIM.ChooseOrEffect"]);
  assert.equal(asked.length, 0);
  assert.deepEqual(await cast(550), [[], {effectUuid: "blade"}, "WILDPATH.AIM.ChooseOrEffect"]);
  assert.equal(asked.length, 1);
  // A creature this user can't see is not told of by what it carries, nor an area by lying in wait, but their own is known.
  const plain = [["foe"], null, "WILDPATH.AIM.Choose"];
  foe.document.hidden = true;
  assert.deepEqual(await cast(150), plain, "a hidden creature's blade");
  foe.document.hidden = false;
  foe.document.object = {visible: false};
  assert.deepEqual(await cast(150), plain, "an unseen creature's blade");
  game.user.isGM = true;
  assert.deepEqual((await cast(150))[2], "WILDPATH.AIM.ChooseOrEffect", "the GM knows");
  game.user.isGM = false;
  const area = {id: "glyph", visibility: 1, flags: {wildpath: {area: {label: "Glyph", castLevel: 3, sourceActorRef: "Actor.goblin", fields: [{x: 1, y: 0}],
    topology: "square", persistence: {hidden: true}}}}};
  canvas.scene.regions = [area];
  assert.deepEqual(await cast(150), plain, "an area only the GM sees");
  area.visibility = 2;
  assert.equal((await cast(150))[2], "WILDPATH.AIM.ChooseOrEffect", "found");
  Object.assign(area, {visibility: 1}).flags.wildpath.area.sourceActorRef = "Actor.hero";
  assert.equal((await cast(150))[2], "WILDPATH.AIM.ChooseOrEffect", "its own");
});

test("the card over a creature says what the attack or the aimed Action would do to it, worked out once for each, and goes with the aim", async t => {
  const {me, foe, hero, goblin, sword} = table(t);
  const {heard, event} = board(t);
  const {cardOver, hideTokenCard, targetLines} = await import("../module/applications/token-card.mjs");
  const en = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const text = key => key.split(".").reduce((value, part) => value?.[part], en) ?? key;
  game.i18n = {localize: text, format: (key, data) => text(key).replace(/\{(\w+)\}/gu, (_all, name) => data[name]), has: () => false};
  goblin.system = {...goblin.system, defenses: {ac: {value: 10}}, resources: {...goblin.system.resources, health: {value: 2, max: 7}}};
  goblin.toObject = () => ({system: goblin.system});
  const used = {actor: hero, action: sword, sourceToken: me.document};
  assert.deepEqual(targetLines(used, foe.document), [{kind: "detail", text: "3 Slashing on a hit, before its defenses"}], "a player");
  game.user.isGM = true;
  assert.deepEqual(targetLines(used, foe.document).slice(-2), [{kind: "detail", text: "3 Slashing on a hit"}, {kind: "warning", text: "A hit kills it"}], "the GM");
  // Aiming: pointed at, moved over, moved off, and cancelled.
  const moved = {};
  canvas.app.view.addEventListener = (name, handler) => { moved[name] = handler; };
  const asked = [];
  const point = x => moved.pointermove(event({clientX: x, clientY: 50}));
  const aim = pickFoundryTargets({definition: {range: sword.system.definition.range, attack: {}}, sourceToken: me.document, tokens: () => canvas.tokens.placeables,
    count: 3, min: 1, repeatable: true, card: (token, hits) => { asked.push([token.document.id, hits]); return [{kind: "detail", text: "x"}]; }});
  point(150); point(160);
  assert.deepEqual([asked, cardOver()], [[["foe", 1]], foe]);
  heard.pointerdown(event({clientX: 150, clientY: 50}));
  assert.deepEqual(asked.at(-1), ["foe", 2], "another of its hits");
  point(50);
  assert.equal(cardOver(), null, "not over its own user, whom no attack is aimed at");
  point(150);
  assert.equal(cardOver(), foe);
  heard.keydown(event({key: "Escape"}));
  assert.equal(await aim, null);
  assert.equal(cardOver(), null);
  hideTokenCard();
});
