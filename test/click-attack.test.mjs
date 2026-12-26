import {test} from "node:test";
import assert from "node:assert/strict";
import {chooseClickAttack, isPlainWeaponAttack} from "../module/helpers/click-attack.mjs";
import {clickAttack, clickAttackOn, registerClickAttack} from "../module/applications/click-attack.mjs";
import {pickFoundryTarget} from "../module/applications/area-placement.mjs";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";

class FakeSquareGrid {
  constructor({distance=5, units="ft", size=50}={}) {
    this.type = FOUNDRY_GRID_TYPES.SQUARE;
    this.isSquare = true;
    this.isHexagonal = false;
    this.isGridless = false;
    this.distance = distance;
    this.units = units;
    this.size = size;
    this.sizeX = size;
    this.sizeY = size;
  }

  getOffset(point) {
    return {i: Math.floor(Number(point.x) / this.sizeX), j: Math.floor(Number(point.y) / this.sizeY)};
  }

  getCenterPoint(offset) {
    return {x: (Number(offset.i) + 0.5) * this.sizeX, y: (Number(offset.j) + 0.5) * this.sizeY};
  }

  getVertices(offset) {
    const x = Number(offset.i) * this.sizeX;
    const y = Number(offset.j) * this.sizeY;
    return [{x, y}, {x: x + this.sizeX, y}, {x: x + this.sizeX, y: y + this.sizeY}, {x, y: y + this.sizeY}];
  }

  getAdjacentOffsets(offset) {
    return [
      {i: offset.i, j: offset.j - 1},
      {i: offset.i + 1, j: offset.j},
      {i: offset.i, j: offset.j + 1},
      {i: offset.i - 1, j: offset.j}
    ];
  }
}

const candidate = (action, type, band) => ({action, type, band});
const choose = (attacks, {fallback=null, spent=[]}={}) => chooseClickAttack({attacks, fallback, usable: action => !spent.includes(action)});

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
    {costs: {anyOf: [{}]}}] ) assert.equal(isPlainWeaponAttack({...strike, ...change}), false, JSON.stringify(change));
});

/** A player's hero (selected, on its turn) and a hostile creature `apart` squares away. */
function table(t, {apart=1}={}) {
  const keys = ["canvas", "game", "ui", "CONFIG", "Hooks", "document", "window"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  const used = [];
  const warned = [];
  const resources = {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}};
  const sword = {id: "sword", uuid: "Actor.hero.Item.sword", type: "action", name: "Sword", system: {definition: {schemaVersion: 1, id: "action:sword",
    label: "Sword", costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "d", expression: {type: "constant", value: 3}, damageType: "slashing", provenance: "weapon-base"}]}},
    use: async () => { used.push("Sword"); return true; }};
  const items = [sword];
  items.get = id => items.find(item => item.id === id);
  const hero = {id: "hero", uuid: "Actor.hero", name: "Hero", type: "character", items, effects: [], statuses: new Set(), system: {resources}};
  const goblin = {id: "goblin", uuid: "Actor.goblin", name: "Goblin", type: "npc", items: [], effects: [], statuses: new Set(), system: {resources}};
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
  const combat = {id: "c", started: true, round: 1, turn: 0, scene, combatant: {id: "1", tokenId: "me", sceneId: "scene"},
    combatants: [{id: "1", tokenId: "me", sceneId: "scene"}, {id: "2", tokenId: "foe", sceneId: "scene"}]};
  globalThis.canvas = {ready: true, scene, tokens: {active: true, controlled: [me], placeables: [me, foe]}, controls: {ruler: {active: false}}, regions: {},
    clientCoordinatesFromCanvas: point => point};
  globalThis.game = {activeTool: "select", user: {isGM: false}, combats: [combat], combat, settings: {get: (_scope, key) => key === "clickToAttack"},
    i18n: {localize: key => key, format: key => key}};
  globalThis.ui = {notifications: {warn: message => warned.push(message), info: () => {}}};
  globalThis.CONFIG = {...saved.CONFIG, Item: {documentClass: {prototype: {use: async function() { used.push(this.id); }}}}};
  globalThis.Hooks = {on: () => 0};
  const body = {dataset: {}, append: () => {}};
  globalThis.document = {body, createElement: () => ({dataset: {}, style: {}, append() {}, replaceChildren(...lines) { this.lines = lines; }})};
  globalThis.window = {innerWidth: 1000};
  return {me, foe, hero, goblin, combat, used, warned, sword, resources};
}

test("on its turn a player's click attacks the enemy in reach; beyond it, it says so and uses nothing", async t => {
  const near = table(t);
  assert.deepEqual([clickAttackOn(near.foe)?.action.name, clickAttackOn(near.foe)?.state], ["Sword", "ready"]);
  await clickAttack(near.foe);
  assert.deepEqual([near.used, near.foe.targeted], [["Sword"], 1]);
  const far = table(t, {apart: 4});
  await clickAttack(far.foe);
  assert.deepEqual([far.used, far.foe.targeted, far.warned], [[], 0, ["WILDPATH.REFUSAL.OutOfRange"]]);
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
  // Earlier tests attacked just now, so wait out the double click.
  await new Promise(resolve => setTimeout(resolve, 420));
  token._onClickLeft(at(0)); token._onUnclickLeft(at(40)); await settle();
  assert.deepEqual(used, [], "a drag");
  token._onClickLeft(at(0)); token._onLongPress(at(0), {}); token._onUnclickLeft(at(0)); await settle();
  assert.deepEqual([used, token.calls], [[], ["ping", "unclick"]], "a long press pings");
  token._onClickLeft(at(0)); token._onUnclickLeft(at(2)); await settle();
  assert.deepEqual(used, ["Sword"]);
  token._onClickLeft(at(0)); token._onUnclickLeft(at(0)); await settle();
  assert.deepEqual(used, ["Sword"], "a double click attacks once");
});

test("aiming takes the next creature clicked in range, and Escape cancels", async t => {
  const {me, foe, warned, sword} = table(t);
  const saved = [globalThis.addEventListener, globalThis.removeEventListener];
  t.after(() => { [globalThis.addEventListener, globalThis.removeEventListener] = saved; });
  const heard = {};
  const view = {addEventListener: (name) => assert.notEqual(name, "pointerdown", "on the board PIXI hears the press first"), removeEventListener: () => {}};
  Object.assign(globalThis, {addEventListener: (name, handler) => { heard[name] = handler; }, removeEventListener: () => {}});
  Object.assign(canvas, {app: {view}, canvasCoordinatesFromClient: point => point, grid: {getTopLeftPoint: () => ({x: 0, y: 0})},
    interface: {grid: {addHighlightLayer() {}, clearHighlightLayer() {}, destroyHighlightLayer() {}, highlightPosition() {}}}});
  const event = more => ({button: 0, target: view, stopImmediatePropagation() {}, preventDefault() {}, ...more});
  const aim = () => pickFoundryTarget({definition: sword.system.definition, sourceToken: me.document, tokens: () => canvas.tokens.placeables});
  const picked = aim();
  assert.equal(clickAttackOn(foe), null, "a click is the aim's while it is open");
  heard.pointerdown(event({clientX: 950, clientY: 50}));
  heard.pointerdown(event({clientX: 50, clientY: 50}));
  assert.deepEqual(warned, ["WILDPATH.AIM.NoCreature", "WILDPATH.AIM.NoCreature"], "nobody, and the attacker itself");
  heard.pointerdown(event({clientX: 150, clientY: 50}));
  assert.equal(await picked, foe);
  const replaced = aim();
  const cancelled = aim();
  assert.equal(await replaced, null, "another button is a change of mind");
  heard.keydown(event({key: "Escape"}));
  assert.equal(await cancelled, null);
  assert.ok(clickAttackOn(foe), "clicks attack again");
});
