import {test} from "node:test";
import assert from "node:assert/strict";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {createFoundryReactionProvider} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {v14HexGrid} from "./fixtures/foundry-grids.mjs";
import "./fixtures/foundry-actor-globals.mjs";

const {movementAfterPath, movementWarnings, registerTokenRuler, watchPlannedPath} = await import("../module/applications/token-ruler.mjs");
const {invalidateRules} = await import("../module/documents/actor.mjs");

test("the ruler warns of an Opportunity Attack, but not from a creature that can't perceive the mover", t => {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const placed = (id, disposition, x) => ({id, name: id, disposition, x, y: 0, width: 1, height: 1, elevation: 0,
    toObject() { return {x: this.x, y: this.y, width: 1, height: 1, elevation: 0}; },
    actor: {id, uuid: `Actor.${id}`, items: [], statuses: new Set(), system: {senses: {}, resources: {reaction: {value: 1, max: 1}}}}});
  const [rogue, ogre] = [placed("rogue", 1, 100), placed("ogre", -1, 0)];
  const scene = {tokenVision: false, grid: {type: FOUNDRY_GRID_TYPES.SQUARE, size: 100, distance: 5}, dimensions: {size: 100, distance: 5},
    regions: [], tokens: [rogue, ogre]};
  for ( const entry of scene.tokens ) entry.parent = scene;
  globalThis.game = {user: {isGM: true}, i18n: {format: (_key, {name}) => name, localize: key => key},
    wildpath: {reactionServices: createFoundryReactionProvider({resolve: () => null})}};
  const warned = () => { invalidateRules();
    return movementWarnings({document: rogue}, [100, 200, 300].map(x => ({x, y: 0, width: 1, height: 1, elevation: 0}))); };
  assert.deepEqual(warned(), ["ogre"]);
  rogue.actor.statuses.add("invisible");
  assert.deepEqual(warned(), [], "an Invisible rogue");
  ogre.actor.system.senses = {blindsight: 30};
  assert.deepEqual(warned(), ["ogre"], "Blindsight finds it");
});

test("the ruler's own cost of a move is the authority's: a mode's extra feet, a Prone creature's crawl, beside the terrain's", () => {
  const actions = {walk: {}, jump: {}, crawl: {}, swim: {}, climb: {}, fly: {}};
  globalThis.foundry.canvas = {placeables: {tokens: {TokenRuler: class {}}}};
  globalThis.CONFIG = {Token: {movement: {actions}}};
  registerTokenRuler();
  const paid = (mode, terrainCost, statuses, speeds={walk: 30}) =>
    actions[mode].getCostFunction({actor: {statuses: new Set(statuses), system: {speeds}}})(terrainCost, {}, {}, 5);
  const cost = (mode, ...statuses) => paid(mode, 5, statuses);
  assert.deepEqual([cost("walk"), cost("walk", "prone"), cost("jump", "prone"), cost("fly")], [5, 10, 10, 5]);
  assert.deepEqual([paid("walk", 10, []), paid("walk", 10, ["prone"]), paid("crawl", 10, [])], [10, 15, 15], "in Difficult Terrain");
  assert.deepEqual([cost("climb"), paid("climb", 5, [], {walk: 30, climb: 30}), paid("swim", 5, ["prone"], {walk: 30, swim: 30})], [10, 5, 10]);
  // A creature it Grapples, one space east: the step west that drags it costs double.
  const scene = {grid: {type: FOUNDRY_GRID_TYPES.SQUARE, size: 100, distance: 5,
    getOffset: ({x, y}) => ({i: Math.floor(y / 100), j: Math.floor(x / 100)})}, dimensions: {size: 100, distance: 5}};
  const hold = {statuses: new Set(["grappled"]), flags: {wildpath: {conditionEffect: {sourceRef: "Actor.ogre", metadata: {endsWhen: {when: "sourceFar", feet: 5}}}}}};
  const [ogre, thug] = [["ogre", 3], ["thug", 4]].map(([id, column]) => ({id, x: column * 100, y: 0, width: 1, height: 1, parent: scene,
    actor: {uuid: `Actor.${id}`, statuses: new Set(), effects: (id === "thug") ? [hold] : [], system: {speeds: {walk: 30}}}}));
  scene.tokens = [ogre, thug];
  assert.deepEqual([4, 2].map(j => actions.walk.getCostFunction(ogre)(5, {i: 0, j: 3}, {i: 0, j}, 5)), [5, 10]);
  // Terrain costs what the authority's policy says of this creature, not what the core's Region does.
  scene.tokens = [ogre];
  scene.regions = [{behaviors: [{type: "modifyMovementCost", system: {difficulties: {walk: 4}}}], testPoint: ({x}) => x < 300}];
  ogre.actor.getStatistic = ([domain]) => ({totalModifier: (domain === "terrain.cost") ? -1 : 0});
  assert.deepEqual([[20, 2], [5, 4]].map(([core, j]) => actions.walk.getCostFunction(ogre)(core, {i: 0, j: 3}, {i: 0, j}, 5)), [15, 5]);
  scene.regions[0].testPoint = ({elevation}) => elevation === 0;
  scene.grid.getTopLeftPoint = ({k}) => ({elevation: k * 5});
  assert.deepEqual([0, 1].map(k => actions.walk.getCostFunction(ogre)(20, {i: 0, j: 3, k: 0}, {i: 0, j: 2, k}, 5)), [15, 5], "as high as the step ends");
  assert.equal(actions.walk.getCostFunction(ogre)(5, {i: 0, j: 2, k: 0}, {i: 0, j: 2, k: 1}, 5), 5, "straight up costs its feet");
  scene.regions[0].testPoint = ({x}) => x < 300;
  ogre.actor.system.abilities = {might: {value: 16}};
  assert.equal(actions.jump.getCostFunction(ogre)(20, {i: 0, j: 3}, {i: 0, j: 2}, 5), 5, "a jump goes over it");
  delete scene.regions;
  delete ogre.actor.getStatistic;
  scene.tokens = [ogre, thug];
  // On hexes too: from beside the thug, a hex on its other side is still beside it; one the other way is not.
  scene.grid = v14HexGrid(FOUNDRY_GRID_TYPES.HEXODDQ);
  ogre.y = thug.y = 300;
  assert.deepEqual([5, 2].map(j => actions.walk.getCostFunction(ogre)(5, {i: 3, j: 3}, {i: 3, j}, 5)), [5, 10], "on a hex map");
});

test("without a grid the ruler's movement left counts whole feet, as the authority charges them", () => {
  const saved = [globalThis.canvas, globalThis.game];
  globalThis.game = {i18n: {format: (_key, {distance}) => distance, localize: key => key}};
  globalThis.foundry.canvas = {placeables: {tokens: {TokenRuler: class { _getWaypointLabelContext() { return {}; } }}}};
  globalThis.CONFIG = {Token: {movement: {actions: {}}}};
  registerTokenRuler();
  const document = {id: "ana", parent: {grid: {type: FOUNDRY_GRID_TYPES.GRIDLESS, isGridless: true}, tokens: [], regions: []}, toObject: () => ({})};
  const ruler = Object.assign(new globalThis.CONFIG.Token.rulerClass(), {token: {document, actor: {system: {resources: {movement: {value: 30}}}},
    getSnappedPosition: point => point}});
  const left = isGridless => { globalThis.canvas = {grid: {size: 100, units: "ft", isGridless}};
    return ruler._getWaypointLabelContext({x: 0, y: 0, measurement: {cost: 30.4}}, {}).wildpath.left; };
  assert.deepEqual([left(true), left(false)], [0, "WILDPATH.RULER.Over"]);
  // On another creature's turn its movement is there but not to use: the ruler says so, not that it is spent.
  const {actor} = ruler.token;
  const orc = {tokenId: "orc", actor: {uuid: "Actor.orc"}};
  Object.assign(actor, {uuid: "Actor.ana"});
  globalThis.game.combats = [{started: true, combatant: orc, combatants: [orc, {tokenId: "ana", actor}]}];
  assert.equal(left(false), "WILDPATH.ACTIONBAR.Reason.OwnTurn");
  [globalThis.canvas, globalThis.game] = saved;
});

test("a second drag in a turn: only the planned part is charged and warned of, and a recorded waypoint says nothing", t => {
  const saved = [globalThis.canvas, globalThis.game, globalThis.CONST];
  t.after(() => { [globalThis.canvas, globalThis.game, globalThis.CONST] = saved; });
  globalThis.game = {user: {isGM: true}, i18n: {format: (_key, data) => data.name ?? data.distance, localize: key => key}};
  globalThis.foundry.canvas = {placeables: {tokens: {TokenRuler: class { _getWaypointLabelContext() { return {}; } }}}};
  globalThis.CONFIG = {Token: {movement: {actions: {}}}};
  registerTokenRuler();
  globalThis.canvas = {grid: {size: 100, units: "ft"}};
  const scene = {grid: {type: FOUNDRY_GRID_TYPES.SQUARE, size: 100, distance: 5}, dimensions: {size: 100, distance: 5}, tokens: [],
    regions: [{name: "Fire", visibility: 2, flags: {wildpath: {area: {topology: "square", fields: [{x: 1, y: 0}], band: {bottom: null, top: null},
      persistence: {triggers: [{on: ["area.entered"]}]}}}}}]};
  const document = {id: "ana", x: 200, y: 0, width: 1, height: 1, elevation: 0, parent: scene,
    toObject: () => ({x: 200, y: 0, width: 1, height: 1, elevation: 0})};
  // 30 feet, 10 of them walked through the fire: 20 left. Another 10 leaves 10.
  const ruler = Object.assign(new globalThis.CONFIG.Token.rulerClass(), {token: {document, actor: {system: {resources: {movement: {value: 20}}}},
    getSnappedPosition: point => point}});
  const [first, walked, origin, last] = [[0, 0, "passed"], [200, 10, "passed"], [200, 10, "planned"], [400, 20, "planned"]]
    .map(([x, cost, stage]) => ({x, y: 0, stage, measurement: {cost}}));
  Object.assign(walked, {previous: first});
  Object.assign(origin, {previous: walked, next: last});
  Object.assign(last, {previous: origin});
  assert.deepEqual(ruler._getWaypointLabelContext(last, {}).wildpath, {left: 10, over: false, threats: []});
  assert.equal(ruler._getWaypointLabelContext(walked, {}).wildpath, undefined);
  // Ground the path rises over is not walked into.
  const {area} = scene.regions[0].flags.wildpath;
  Object.assign(area, {fields: [{x: 3, y: 0}, {x: 4, y: 0}], band: {bottom: 0, top: 0}});
  const threats = elevation => ruler._getWaypointLabelContext(Object.assign(last, {elevation}), {}).wildpath.threats;
  assert.deepEqual([threats(0), threats(10)], [["Fire"], []]);
  // On another creature's turn a player's creature has only the feet an effect gives it (a readied move), beside its Speed on its own.
  const {actor} = ruler.token;
  scene.regions = [];
  Object.assign(actor, {uuid: "Actor.ana", getStatistic: domain => ({applied: [{domains: [domain], value: 15}]})});
  const combatants = ["Actor.ana", "Actor.ogre"].map(uuid => ({actor: {uuid}}));
  const left = (isGM, combatant) => {
    Object.assign(globalThis.game, {user: {isGM}, combats: [{started: true, combatants, combatant}]});
    return ruler._getWaypointLabelContext(last, {}).wildpath.left;
  };
  assert.deepEqual([left(false, combatants[0]), left(false, combatants[1]), left(true, combatants[1])], [25, 5, 25]);
});

test("a large creature's step costs what the authority charges: Difficult Terrain under any space, a drag from every space", () => {
  const actions = {walk: {}};
  globalThis.foundry.canvas = {placeables: {tokens: {TokenRuler: class {}}}};
  globalThis.CONFIG = {Token: {movement: {actions}}};
  registerTokenRuler();
  const scene = {grid: {type: FOUNDRY_GRID_TYPES.SQUARE, size: 100, distance: 5, getOffset: ({x, y}) => ({i: Math.floor(y / 100), j: Math.floor(x / 100)})},
    dimensions: {size: 100, distance: 5}};
  const hold = {statuses: new Set(["grappled"]), flags: {wildpath: {conditionEffect: {sourceRef: "Actor.ogre", metadata: {endsWhen: {when: "sourceFar", feet: 5}}}}}};
  const [ogre, thug] = [["ogre", 1, 2], ["thug", 3, 1]].map(([id, column, size]) => ({id, x: column * 100, y: 0, width: size, height: size, parent: scene,
    actor: {uuid: `Actor.${id}`, statuses: new Set(), effects: (id === "thug") ? [hold] : [], system: {speeds: {walk: 30}}}}));
  scene.tokens = [ogre];
  // As V14's square cost function: each of the four spaces, its result's own `to`, then the aggregator.
  const step = (column, difficult) => {
    const cost = actions.walk.getCostFunction(ogre);
    const results = [[0, 0], [0, 1], [1, 0], [1, 1]].map(([i, j]) => ({from: {}, to: {i, j: column + j}, cost: 0}));
    for ( const result of results ) result.cost = cost((result.to.i < difficult) ? 10 : 5, result.from, result.to, 5);
    return globalThis.CONFIG.Token.movement.costAggregator(results);
  };
  assert.deepEqual([step(1, 0), step(1, 1), step(1, 2)], [5, 10, 10], "half in a Web is in it");
  scene.tokens = [ogre, thug];
  assert.deepEqual([step(2, 0), step(1, 0), step(0, 0), step(0, 1)], [5, 5, 10, 15], "away from the thug it drags it; its near spaces first still reach");
});

test("the ruler says a jump is too far only in an encounter, and counts the turn's earlier moves as paid", t => {
  const saved = [globalThis.canvas, globalThis.game];
  t.after(() => { [globalThis.canvas, globalThis.game] = saved; });
  globalThis.foundry.canvas = {placeables: {tokens: {TokenRuler: class { _getWaypointLabelContext() { return {}; } }}}};
  globalThis.CONFIG = {Token: {movement: {actions: {}}}};
  registerTokenRuler();
  const actor = {uuid: "Actor.ana", statuses: new Set(), system: {abilities: {might: {value: 10}}, resources: {movement: {value: 20}}}};
  const grid = {type: FOUNDRY_GRID_TYPES.GRIDLESS, isGridless: true, distance: 5, measurePath: ([a, b]) => ({distance: Math.abs(b.x - a.x) / 20, spaces: 0})};
  const document = {id: "ana", actor, parent: {grid, tokens: [], regions: []}, toObject: () => ({})};
  const ruler = Object.assign(new globalThis.CONFIG.Token.rulerClass(), {token: {document, actor, getSnappedPosition: point => point}});
  globalThis.canvas = {grid: {size: 100, units: "ft", isGridless: true}};
  const start = {x: 0, y: 0, stage: "passed", measurement: {cost: 0}};
  const walked = {x: 100, y: 0, action: "walk", stage: "passed", previous: start, measurement: {cost: 5}};
  const label = started => {
    globalThis.game = {user: {}, i18n: {format: (key, data) => `${key} ${data.limit ?? data.distance}`, localize: key => key},
      combats: [{started, combatants: [{actor}], combatant: {actor}}]};
    const {left, threats} = ruler._getWaypointLabelContext({x: 300, y: 0, action: "jump", stage: "planned", previous: walked, measurement: {cost: 15}}, {}).wildpath;
    return [left, threats];
  };
  assert.deepEqual(label(true), ["WILDPATH.RULER.Left 10", ["WILDPATH.RULER.Jump 5"]]);
  assert.deepEqual(label(false), [undefined, []], "nor how much is left: no Speed limits it");
});

test("the ruler names the lasting areas a path walks into, reading where each lies once however long the path", t => {
  const saved = [globalThis.game, globalThis.CONST];
  t.after(() => { [globalThis.game, globalThis.CONST] = saved; });
  const placed = (id, x) => ({id, name: id, x, y: 0, width: 1, height: 1, elevation: 0, toObject() { return {x: this.x, y: this.y, width: 1, height: 1, elevation: 0}; },
    actor: {id, uuid: `Actor.${id}`, items: [], statuses: new Set(), system: {}}});
  const [rogue, priest] = [placed("rogue", 0), placed("priest", 2500)];
  let [squares, carrier] = [0, 0];
  const fire = {y: 0, get x() { squares++; return 10; }};
  const region = (name, area) => ({name, visibility: 2, flags: {wildpath: {area: {topology: "square", fields: [], band: {bottom: null, top: null},
    persistence: {triggers: [{on: ["area.entered"]}]}, ...area}}}});
  const scene = {grid: {type: FOUNDRY_GRID_TYPES.SQUARE, size: 100, distance: 5}, dimensions: {size: 100, distance: 5},
    regions: [region("Wall of Fire", {fields: [fire]}), region("Spirit Guardians", {attached: true, anchorTokenId: "priest", size: 15}),
      region("Its own aura", {attached: true, anchorTokenId: "rogue", size: 15}), region("Far off", {fields: [{x: 0, y: 90}]})]};
  scene.tokens = Object.assign([rogue, priest], {get: id => { carrier += (id === "priest"); return scene.tokens.find(token => token.id === id); }});
  for ( const token of scene.tokens ) token.parent = scene;
  globalThis.CONST = {REGION_VISIBILITY: {ALWAYS: 2}};
  globalThis.game = {user: {isGM: false}, i18n: {format: (_key, {name}) => name, localize: key => key}};
  const warned = length => {
    [squares, carrier] = [0, 0];
    const names = movementWarnings({document: rogue}, Array.from({length}, (_, x) => ({x: x * 100, y: 0, width: 1, height: 1, elevation: 0})));
    return [names, carrier];
  };
  assert.deepEqual(warned(5), [[], 1]);
  assert.deepEqual(warned(24), [["Wall of Fire", "Spirit Guardians"], 1]);
  assert.equal(squares, 0, "a placed area's squares were read on the first drag");
});

test("the action bar is told what this user's planned path leaves, and when the plan ends; never of another user's", t => {
  const saved = [globalThis.canvas, globalThis.game];
  t.after(() => { [globalThis.canvas, globalThis.game] = saved; watchPlannedPath(() => {}); });
  globalThis.game = {user: {id: "ana", isGM: false}, i18n: {format: (_key, {distance}) => distance, localize: key => key}};
  globalThis.foundry.canvas = {placeables: {tokens: {TokenRuler: class { _getWaypointLabelContext() { return {}; } refresh() {} clear() {} destroy() {} }}}};
  globalThis.CONFIG = {Token: {movement: {actions: {}}}};
  registerTokenRuler();
  globalThis.canvas = {grid: {size: 100, units: "ft"}};
  const actor = {uuid: "Actor.ana", system: {resources: {movement: {value: 30}}}};
  const document = {id: "ana", parent: {grid: {type: FOUNDRY_GRID_TYPES.GRIDLESS}, tokens: [], regions: []}, toObject: () => ({})};
  const ruler = Object.assign(new globalThis.CONFIG.Token.rulerClass(), {token: {document, actor, getSnappedPosition: point => point}});
  const told = [];
  watchPlannedPath(() => told.push(movementAfterPath(actor)));
  const drag = (cost, more={}) => ruler._getWaypointLabelContext({x: 0, y: 0, stage: "planned", userId: "ana", measurement: {cost}, ...more}, {});
  drag(10);
  drag(10);
  drag(40);
  drag(5, {userId: "bo"});
  drag(5, {stage: "pending"});
  assert.deepEqual(told, [20, -10], "once a change, and below 0 what is missing");
  assert.equal(movementAfterPath({}), null, "another creature's");
  ruler.refresh({plannedMovement: {ana: {}}});
  assert.equal(movementAfterPath(actor), -10);
  ruler.refresh({plannedMovement: {bo: {}}});
  assert.deepEqual([told, movementAfterPath(actor)], [[20, -10, null], null], "dropped or cancelled");
  // Two Tokens dragged at once: each keeps its own, and one taken off the canvas plans nothing more.
  const cat = {uuid: "Actor.cat", system: {resources: {movement: {value: 40}}}};
  const second = Object.assign(new globalThis.CONFIG.Token.rulerClass(), {token: {...ruler.token, actor: cat}});
  for ( const end of ["clear", "destroy"] ) {
    drag(10);
    second._getWaypointLabelContext({x: 0, y: 0, stage: "planned", userId: "ana", measurement: {cost: 10}}, {});
    assert.deepEqual([movementAfterPath(actor), movementAfterPath(cat)], [20, 30]);
    ruler[end]();
    assert.deepEqual([movementAfterPath(actor), movementAfterPath(cat)], [null, 30], end);
  }
  // Feet an effect gives are walked first, and never add to the counter.
  actor.getStatistic = () => ({applied: [{domains: ["movement.free"], value: 10}]});
  assert.deepEqual([5, 15, 50].map(feet => { drag(feet); return movementAfterPath(actor); }), [30, 25, -10]);
  ruler.clear();
  delete actor.getStatistic;
  // A diagonal of 7.07 feet is charged in whole feet, but the whole way must be affordable.
  globalThis.canvas.grid.isGridless = false;
  assert.deepEqual([4 * 5 * Math.SQRT2, 30.5].map(cost => { drag(cost); return movementAfterPath(actor); }), [2, -0.5]);
  // Another way of moving has its own Speed, less what is spent; the counter is walking Speed and stops at 0.
  Object.assign(actor.system, {speeds: {walk: 30, fly: 80}, resources: {movement: {value: 15, spent: 15}}});
  const flown = (cost, action) => { const {left, over} = drag(cost, {action}).wildpath; return [left, over, movementAfterPath(actor)]; };
  assert.deepEqual([flown(45, "fly"), flown(10, "fly"), flown(70, "fly"), flown(20, "walk"), flown(5, "burrow")],
    [[20, false, 0], [55, false, 5], ["WILDPATH.RULER.Over", true, -5], ["WILDPATH.RULER.Over", true, -5], ["WILDPATH.RULER.Over", true, -5]]);
  // With its Token set to fly, the counter is of that Speed.
  document.movementAction = "fly";
  assert.deepEqual([flown(45, "fly"), flown(70, "fly")], [[20, false, 20], ["WILDPATH.RULER.Over", true, -5]]);
  delete document.movementAction;
  // Outside a fight a walk costs nothing.
  globalThis.game.combats = [];
  assert.deepEqual([drag(10), drag(500)].map(({wildpath}) => [wildpath.left, wildpath.over]), Array(2).fill([undefined, undefined]), "and none is too far");
  assert.equal(movementAfterPath(actor), null);
  // On another creature's turn there is nothing to plan with.
  const orc = {tokenId: "orc", actor: {uuid: "Actor.orc"}};
  globalThis.game.combats = [{started: true, combatant: orc, combatants: [orc, {tokenId: "ana", actor}]}];
  drag(10);
  assert.equal(movementAfterPath(actor), null);
});

test("the ruler warns of an Opportunity Attack on a rise out of reach alone", t => {
  const saved = globalThis.game;
  t.after(() => { globalThis.game = saved; });
  const placed = (id, x) => ({id, name: id, x, y: 0, width: 1, height: 1, elevation: 0, toObject() { return {x: this.x, y: 0, width: 1, height: 1, elevation: this.elevation}; },
    actor: {id, uuid: `Actor.${id}`, items: [], statuses: new Set(), system: {resources: {reaction: {value: 1, max: 1}}}}});
  const [harpy, ogre] = [placed("harpy", 0), placed("ogre", 100)];
  const scene = {grid: {type: FOUNDRY_GRID_TYPES.SQUARE, size: 100, distance: 5}, dimensions: {size: 100, distance: 5}, regions: [], tokens: [harpy, ogre]};
  for ( const token of scene.tokens ) token.parent = scene;
  let reachFields = 1;
  globalThis.game = {user: {isGM: true}, i18n: {format: (_key, {name}) => name, localize: key => key},
    wildpath: {reactionServices: () => ({movement: {observers: [{id: "ogre", token: ogre, reachFields, context: {hostile: true}}]}})}};
  const warned = (from, to) => movementWarnings({document: {...harpy, toObject: harpy.toObject}}, Array.from({length: Math.abs(to - from) + 1}, (_, step) =>
    ({x: 0, y: 0, width: 1, height: 1, elevation: (from + (Math.sign(to - from) * step)) * 5})));
  assert.deepEqual([warned(0, 1), warned(0, 2), warned(4, 0)], [[], ["ogre"], []], "within its 5 feet, out of it, and down into it");
  reachFields = 2;
  assert.deepEqual([warned(0, 2), warned(0, 3)], [[], ["ogre"]], "a reach weapon reaches higher");
});
