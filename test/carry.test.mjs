import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryCarry, dragPolicy} from "../module/adapters/foundry-v14-carry.mjs";
import {withGet} from "./fixtures/collection.mjs";
import {v14HexGrid} from "./fixtures/foundry-grids.mjs";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";

/**
 * A square 100-px, 5-ft grid Scene of 1x1 Tokens (`[id, row, column, carriedBy]`), a wall along `wallX` if given. A
 * tactical field is `{x: row, y: column}` (the tactical grid adapter's reading of Foundry's `{i, j}` offsets).
 */
function world(tokens, {wallX=null, gridless=false}={}) {
  const scene = {id: "scene", grid: gridless ? {isGridless: true} : {isSquare: true, size: 100, sizeX: 100, sizeY: 100, distance: 5,
    getCenterPoint: ({i, j}) => ({x: (j * 100) + 50, y: (i * 100) + 50})},
  dimensions: {sceneRect: {contains: (x, y) => (x >= 0) && (y >= 0) && (x < 3000) && (y < 3000)}}, tokens: null,
  walls: (wallX == null) ? [] : [{c: [wallX, 0, wallX, 3000], move: 20, sight: 20, light: 20, dir: 0, door: 0, ds: 0}]};
  const list = tokens.map(([id, row, column, carriedBy=null]) => {
    const effects = carriedBy ? [{statuses: new Set(["carried"]), flags: {wildpath: {conditionEffect: {sourceRef: `Actor.${carriedBy}`}}}}] : [];
    const token = {id, x: column * 100, y: row * 100, parent: scene, updates: [], actor: {id, uuid: `Actor.${id}`, effects},
      getCenterPoint: (p=token) => ({x: p.x + 50, y: p.y + 50}),
      getOccupiedGridSpaceOffsets: (p=token) => [{i: p.y / 100, j: p.x / 100}],
      update: async (data, operation) => { token.updates.push({data, operation}); Object.assign(token, data); }};
    return token;
  });
  scene.tokens = withGet(list);
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: Object.assign([scene], {get: id => (id === "scene" ? scene : undefined)})};
  return {scene, game, carry: createFoundryCarry({game})};
}

/** The monk's move along `route` (`[row, column]` fields, its start first), as the authority reports it ending. */
function ended(route, {type="movement.completed", kind="voluntary", walked=route.length}={}) {
  const anchors = route.slice(0, walked).map(([x, y]) => ({x, y}));
  return {type, data: {movementKind: kind, tokenRef: "token:scene.monk", completedAnchors: anchors,
    origin: {anchor: anchors[0], footprint: {fields: [anchors[0]]}},
    actualDestination: {anchor: anchors.at(-1), footprint: {fields: [anchors.at(-1)]}}}};
}
const position = token => ({x: token.x, y: token.y});

test("a creature Carried by the monk walks the monk's route after it, as forced movement; nobody else moves", async () => {
  const {scene, carry} = world([["monk", 10, 10], ["ally", 10, 9, "monk"], ["bystander", 12, 9], ["other", 12, 12, "someone-else"]]);
  const moved = await carry.onMovementEvent(ended([[10, 10], [10, 11], [11, 12]]));
  assert.deepEqual(moved.map(token => token.id), ["ally"]);
  assert.deepEqual(scene.tokens.get("ally").updates, [{x: 1000, y: 1000}, {x: 1100, y: 1100}].map(data => ({data, operation: {wildpath: {movementKind: "forced"}}})),
    "its own route, step by step");
  assert.deepEqual([scene.tokens.get("bystander").updates, scene.tokens.get("other").updates], [[], []],
    "an uncarried creature, and one another creature carries, stay");
});

test("only the active GM carries, only after a voluntary move, and not on a gridless Scene or a move with no steps", async () => {
  const route = [[10, 10], [10, 11], [10, 12]];
  for ( const [label, event, setup] of [["forced", ended(route, {kind: "forced"})], ["teleport", ended(route, {kind: "teleport"})],
    ["not GM", ended(route), game => { game.user.id = "player"; }], ["no steps", ended(route, {walked: 1})],
    ["other event", ended(route, {type: "movement.transition"})], ["gridless", ended(route), null, true]] ) {
    const {scene, game, carry} = world([["monk", 10, 10], ["ally", 10, 9, "monk"]], {gridless: setup === null});
    setup?.(game);
    assert.deepEqual(await carry.onMovementEvent(event), [], label);
    assert.deepEqual(scene.tokens.get("ally").updates, [], label);
  }
});

test("a wall or another creature in the way stops the carried creature at its last free step", async () => {
  const walled = world([["monk", 10, 10], ["ally", 10, 9, "monk"]], {wallX: 1190});
  await walled.carry.onMovementEvent(ended([[10, 10], [10, 11], [10, 12], [10, 13]]));
  assert.deepEqual(position(walled.scene.tokens.get("ally")), {x: 1100, y: 1000}, "the wall between columns 11 and 12 stops it");
  const crowded = world([["monk", 10, 10], ["ally", 10, 9, "monk"], ["rock", 10, 12]]);
  await crowded.carry.onMovementEvent(ended([[10, 10], [10, 11], [10, 12], [10, 13]]));
  assert.deepEqual(position(crowded.scene.tokens.get("ally")), {x: 1100, y: 1000}, "a creature's space stops it");
});

test("a lasting area barring forced moves stops the carried creature at its edge; one barring voluntary moves only does not", async () => {
  const route = [[10, 10], [10, 11], [10, 12], [10, 13]];
  for ( const [moves, x] of [[["forced"], 1100], [["voluntary"], 1200]] ) {
    const {scene, carry} = world([["monk", 10, 10], ["ally", 10, 9, "monk"]]);
    scene.regions = [{id: "ward", flags: {wildpath: {area: {schemaVersion: 1, label: "Ward", topology: "square", fields: [{x: 10, y: 12}],
      shape: "radial", size: 5, attached: false, band: {bottom: null, top: null}, sourceTokenId: "monk", sourceActorRef: "Actor.monk",
      persistence: {oncePerTurn: false, concentration: false, duration: null, triggers: [], bars: {moves}}}}}}];
    await carry.onMovementEvent(ended(route));
    assert.equal(scene.tokens.get("ally").x, x, moves[0]);
  }
});

test("the monk's own emanation barring forced moves does not stop the creature it carries, its edge moving with them", async () => {
  // The carry runs after the monk has moved: its 10-ft shell is now around (10, 13), the ally's start outside it.
  const {scene, carry} = world([["monk", 10, 13], ["ally", 10, 9, "monk"]]);
  scene.regions = [{id: "shell", flags: {wildpath: {area: {schemaVersion: 1, label: "Shell", topology: "square", fields: [],
    shape: "radial", size: 10, attached: true, band: {bottom: null, top: null}, sourceTokenId: "monk", sourceActorRef: "Actor.monk",
    persistence: {oncePerTurn: false, concentration: false, duration: null, triggers: [], bars: {moves: ["voluntary", "forced"],
      way: "both"}}}}}}];
  await carry.onMovementEvent(ended([[10, 10], [10, 11], [10, 12], [10, 13]]));
  assert.equal(scene.tokens.get("ally").x, 1200, "it follows to the monk's side");
});

test("an interrupted move carries it only as far as the monk walked", async () => {
  const {scene, carry} = world([["monk", 10, 10], ["ally", 10, 9, "monk"]]);
  await carry.onMovementEvent(ended([[10, 10], [10, 11], [10, 12], [10, 13]], {type: "movement.interrupted", walked: 2}));
  assert.deepEqual(position(scene.tokens.get("ally")), {x: 1000, y: 1000});
});

test("it passes through the monk's spaces on the way but never stops on the one the monk ends in", async () => {
  // The monk goes round a loop and ends at (10, 11); the ally, one column behind, reaches (10, 11) and is then blocked.
  const {scene, carry} = world([["monk", 10, 10], ["ally", 10, 9, "monk"], ["rock", 11, 11]]);
  await carry.onMovementEvent(ended([[10, 10], [10, 11], [10, 12], [11, 12], [11, 11], [10, 11]]));
  assert.deepEqual(position(scene.tokens.get("ally")), {x: 1000, y: 1000}, "it stops a step short instead");
});

test("a creature left behind (no longer within 5 feet of where its carrier set out) is not moved with it", async () => {
  const {scene, carry} = world([["monk", 10, 10], ["ally", 10, 7, "monk"]]);
  assert.deepEqual(await carry.onMovementEvent(ended([[10, 10], [9, 10], [8, 10]])), []);
  assert.deepEqual(scene.tokens.get("ally").updates, [], "15 feet away: it stays");
});

test("two quick moves carry in order: the second starts where the first left the creature", async () => {
  const {scene, carry} = world([["monk", 10, 10], ["ally", 10, 9, "monk"]]);
  // As the server does: the position lands only after a round trip.
  const ally = scene.tokens.get("ally");
  const write = ally.update;
  ally.update = async (data, operation) => { await new Promise(resolve => setTimeout(resolve, 20)); return write(data, operation); };
  const first = carry.onMovementEvent(ended([[10, 10], [10, 11]]));
  const second = carry.onMovementEvent(ended([[10, 11], [10, 12]]));
  await Promise.all([first, second]);
  assert.deepEqual(scene.tokens.get("ally").updates.map(update => update.data), [{x: 1000, y: 1000}, {x: 1100, y: 1000}]);
});

/** `held` (`[id, row, column, feet]`) Grappled by the monk at `at`, each hold reaching its feet. */
function grappling(at, held, options={}) {
  const made = world([["monk", ...at], ...held.map(([id, row, column]) => [id, row, column]), ...(options.others ?? [])], options);
  for ( const [id, , , feet] of held ) {
    const hold = {statuses: new Set(["grappled"]), flags: {wildpath: {conditionEffect: {sourceRef: "Actor.monk",
      metadata: {endsWhen: [{when: "sourceFar", feet}]}}}}, updates: [], update: async data => { hold.updates.push(data); }};
    made.scene.tokens.get(id).actor.effects = [hold];
    made.scene.tokens.get(id).hold = hold;
  }
  return made;
}

test("a grappler drags the creature it holds only once a step would leave it out of the hold's reach", async () => {
  const around = grappling([9, 11], [["thug", 10, 11, 5]]);
  assert.deepEqual(await around.carry.onMovementEvent(ended([[10, 10], [9, 10], [9, 11]])), [], "walking around it, within reach");
  const away = grappling([10, 7], [["thug", 10, 11, 5]]);
  await away.carry.onMovementEvent(ended([[10, 10], [10, 9], [10, 8], [10, 7]]));
  assert.deepEqual(away.scene.tokens.get("thug").updates, [1000, 900, 800].map(x => ({data: {x, y: 1000}, operation: {wildpath: {movementKind: "forced"}}})),
    "dragged behind it");
  const roper = grappling([10, 8], [["thug", 10, 21, 60]]);
  await roper.carry.onMovementEvent(ended([[10, 10], [10, 9], [10, 8]]));
  assert.deepEqual(position(roper.scene.tokens.get("thug")), {x: 2000, y: 1000}, "a tentacle 60 feet long: from 55 feet only its last step pulls");
  const lost = grappling([10, 9], [["thug", 10, 13, 5]]);
  assert.deepEqual(await lost.carry.onMovementEvent(ended([[10, 10], [10, 9]])), [], "already out of its reach: not brought back");
});

test("a dragged creature its grappler's own step would press against a wall follows into the space its grappler left", async () => {
  // Out through a gap: the monk goes north from beside the wall, the thug east of it would walk along the wall's far side.
  const crowded = grappling([7, 10], [["thug", 10, 11, 5]], {others: [["pillar", 9, 11]]});
  await crowded.carry.onMovementEvent(ended([[10, 10], [9, 10], [8, 10], [7, 10]]));
  assert.deepEqual(crowded.scene.tokens.get("thug").updates.map(update => update.data), [{x: 1000, y: 900}, {x: 1000, y: 800}]);
});

test("a dead creature's space stops neither a dragged creature nor a carried one", async () => {
  const route = [[10, 10], [10, 9], [10, 8], [10, 7]];
  const dragged = grappling([10, 7], [["thug", 10, 11, 5]], {others: [["corpse", 10, 9]]});
  const carried = world([["monk", 10, 7], ["ally", 10, 11, "monk"], ["corpse", 10, 9]]);
  for ( const {scene} of [dragged, carried] ) scene.tokens.get("corpse").actor.statuses = new Set(["dead"]);
  await dragged.carry.onMovementEvent(ended(route));
  assert.deepEqual(position(dragged.scene.tokens.get("thug")), {x: 800, y: 1000});
  await carried.carry.onMovementEvent(ended(route));
  assert.deepEqual(position(carried.scene.tokens.get("ally")), {x: 800, y: 1000});
});

test("quick moves in a row keep the hold: its distance is judged once no carry is pending and nobody is moving on", async () => {
  const {endEffectsBeyondGiver} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  /** The monk walks from column 10 to 6, `stride` columns every `gap` ms told `told` ms after it lands; a dragged Token lands after `latency` ms. */
  const walk = async ({gap, latency, told=0, wallX=null, stride=1}) => {
    const {scene, game, carry} = grappling([10, 10], [["thug", 10, 11, 5]], {wallX});
    const [monk, thug] = ["monk", "thug"].map(id => scene.tokens.get(id));
    const ends = [];
    Object.assign(thug.actor, {deleteEmbeddedDocuments: async () => { ends.push("sourceFar"); thug.actor.effects = []; }});
    monk.actor.documentName = "Actor";
    Object.assign(game, {actors: [monk.actor, thug.actor]});
    game.actors.get = id => game.actors.find(actor => actor.id === id);
    globalThis.fromUuidSync = uuid => game.actors.find(actor => actor.uuid === uuid) ?? null;
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const judged = [];
    // As the runtime's hook does.
    const tell = event => {
      void carry.onMovementEvent(event);
      judged.push(endEffectsBeyondGiver(event, {game, settled: () => carry.settled()}));
    };
    const write = thug.update;
    thug.update = async (data, operation) => {
      const from = [thug.y / 100, thug.x / 100];
      await wait(latency);
      // As Foundry does on a Scene with a crossing area: a longer move lands at its first waypoint, the rest after its update returns.
      const [first, ...rest] = operation.movement?.thug?.waypoints ?? [data];
      await write(first, operation);
      if ( rest.length ) void wait(latency).then(() => thug.update(rest.at(-1), {movement: {thug: {waypoints: rest}}}));
      data = first;
      const event = ended([from, [data.y / 100, data.x / 100]], {kind: "forced"});
      event.data.tokenRef = "token:scene.thug";
      tell(event);
    };
    for ( let column = 10; column > 6; column -= stride ) {
      monk.x = (column - stride) * 100;
      setTimeout(tell, told, ended(Array.from({length: stride + 1}, (_, step) => [10, column - step])));
      await wait(gap);
    }
    await wait(told + (5 * latency) + 50);
    await Promise.all(judged);
    delete globalThis.fromUuidSync;
    return {ends, x: thug.x};
  };
  for ( const pace of [{gap: 10, latency: 30}, {gap: 30, latency: 5}, {gap: 20, latency: 5, told: 15}, {gap: 40, latency: 5, stride: 2},
    {gap: 10, latency: 30, stride: 2}] ) {
    assert.deepEqual(await walk(pace), {ends: [], x: 700}, JSON.stringify(pace));
  }
  assert.deepEqual(await walk({gap: 10, latency: 30, wallX: 1100}), {ends: ["sourceFar"], x: 1100}, "one that can't follow is let go");
});

test("a dragged creature that can't follow stays where it is stopped, for its hold to end", async () => {
  const {scene, carry} = grappling([10, 7], [["thug", 10, 11, 5]], {wallX: 1100});
  assert.deepEqual(await carry.onMovementEvent(ended([[10, 10], [10, 9], [10, 8], [10, 7]])), []);
  assert.deepEqual(scene.tokens.get("thug").updates, []);
});

test("a grappler that flies off takes the creature to its own height, its hold marked to drop it as it ends", async () => {
  const {scene, carry} = grappling([10, 9], [["thug", 10, 11, 5]]);
  Object.assign(scene.tokens.get("thug"), {elevation: 0, depth: 1});
  const flown = ended([[10, 10], [10, 9]]);
  flown.data.actualDestination.footprint.levels = {bottom: 6, top: 6};
  await carry.onMovementEvent(flown);
  assert.deepEqual(scene.tokens.get("thug").updates[0].data, {x: 1000, y: 1000, elevation: 30});
  assert.deepEqual(scene.tokens.get("thug").hold.updates, [{"flags.wildpath.aloft": true}]);
});

test("dragging costs extra, unless the creature is Tiny, two sizes smaller, or its grappler or hold spares it", () => {
  const costs = ({size="medium", own="medium", modifier=null, dragsFree=false, feet=5, to=8, level=0}={}) => {
    const {scene, game} = grappling([10, 10], [["thug", 10, 11, feet]]);
    const [monk, thug] = ["monk", "thug"].map(id => scene.tokens.get(id));
    monk.actor.system = {traits: {size: own}};
    monk.actor.getStatistic = ([domain]) => ({totalModifier: (domain === modifier) ? 1 : 0});
    thug.actor.system = {traits: {size}};
    thug.elevation = 0;
    if ( dragsFree ) thug.hold.flags.wildpath.conditionEffect.metadata.dragsFree = true;
    return Boolean(dragPolicy(monk, {game})?.([{x: 10, y: to}], {bottom: level, top: level}));
  };
  assert.equal(costs(), true);
  assert.equal(costs({to: 10}), false, "a step within its reach");
  assert.deepEqual([costs({to: 10, level: 1}), costs({to: 10, level: 2})], [false, true], "straight up, out of its reach");
  assert.equal(costs({feet: 60}), false, "a Roper's tentacle");
  assert.deepEqual([costs({size: "tiny"}), costs({size: "tiny", own: "tiny"}), costs({own: "huge"}), costs({own: "large"})], [false, false, false, true]);
  assert.deepEqual([costs({modifier: "grapple.drag"}), costs({dragsFree: true})], [false, false]);
  assert.deepEqual([costs({modifier: "grapple.drag.smaller"}), costs({modifier: "grapple.drag.smaller", own: "small"})], [false, true]);
});

test("a vehicle drags what it Grapples off its deck, its riders moving with it as before", async () => {
  const {scene, carry} = grappling([10, 7], [["thug", 10, 11, 5], ["rider", 10, 10, 5]]);
  scene.tokens.get("monk").actor.system = {aboard: []};
  const moved = await carry.onMovementEvent(ended([[10, 10], [10, 9], [10, 8], [10, 7]]));
  assert.deepEqual(moved.map(token => token.id), ["rider", "thug"], "each once");
  assert.deepEqual([position(scene.tokens.get("rider")), position(scene.tokens.get("thug"))], [{x: 700, y: 1000}, {x: 800, y: 1000}]);
});

test("riding along: Tokens standing on a vehicle where it set out move with it by its offset, at once, as forced movement", async () => {
  // A 2x2 ship at rows 10-11, columns 10-11; two riders on its deck, a swimmer beside it.
  const {scene, carry} = world([["ship", 10, 10], ["bow", 10, 11], ["stern", 11, 10], ["swimmer", 12, 10]]);
  const ship = scene.tokens.get("ship");
  ship.actor.system = {aboard: [{actorUuid: "Actor.bow", role: "crew"}]};
  const deck = [{x: 10, y: 10}, {x: 10, y: 11}, {x: 11, y: 10}, {x: 11, y: 11}];
  const sailed = {type: "movement.completed", data: {movementKind: "voluntary", tokenRef: "token:scene.ship",
    completedAnchors: [{x: 10, y: 10}, {x: 10, y: 11}, {x: 10, y: 12}], origin: {anchor: {x: 10, y: 10}, footprint: {fields: deck}},
    actualDestination: {anchor: {x: 10, y: 12}, footprint: {fields: deck.map(field => ({x: field.x, y: field.y + 2}))}}}};
  const moved = await carry.onMovementEvent(sailed);
  assert.deepEqual(moved.map(token => token.id), ["bow", "stern"], "whoever stands on it, aboard or not; the one ahead first");
  assert.deepEqual(scene.tokens.get("bow").updates, [{data: {x: 1300, y: 1000}, operation: {movement: {bow: {waypoints:
    [{x: 1300, y: 1000, action: "displace"}], showRuler: false}}, wildpath: {movementKind: "teleport"}}}], "one jump by its offset");
  assert.deepEqual(position(scene.tokens.get("stern")), {x: 1200, y: 1100});
  assert.deepEqual(scene.tokens.get("swimmer").updates, [], "off its deck: it stays");
  assert.deepEqual(await carry.onMovementEvent({...sailed, data: {...sailed.data, movementKind: "forced"}}), [],
    "only its own voluntary move carries its riders");
});

test("riding along on a hex grid: only those on the deck go with it, not every creature on the Scene", async () => {
  const {scene, carry} = world([["ship", 10, 10], ["bow", 10, 11], ["ashore", 4, 4]]);
  const grid = scene.grid = v14HexGrid(FOUNDRY_GRID_TYPES.HEXODDR);
  scene.tokens.get("ship").actor.system = {aboard: []};
  const field = j => { const {q, r} = grid.offsetToCube({i: 10, j}); return {q, r}; };
  const moved = await carry.onMovementEvent({type: "movement.completed", data: {movementKind: "voluntary", tokenRef: "token:scene.ship",
    completedAnchors: [field(10), field(11), field(12)], origin: {footprint: {fields: [field(10), field(11)]}}}});
  assert.deepEqual(moved.map(token => token.id), ["bow"]);
  assert.deepEqual([position(scene.tokens.get("bow")), position(scene.tokens.get("ashore"))], [{x: 1300, y: 1000}, {x: 400, y: 400}]);
});

test("one Ctrl+Z takes back a vehicle's move and everyone aboard, each move by itself; another user's leaves nothing of it", async t => {
  // A 1x2 ship (columns 10-11) sails two spaces, then two more before its first move's riders were taken along.
  const sail = async userId => {
    const {scene, carry} = world([["ship", 10, 14], ["bow", 10, 11], ["stern", 10, 10], ["gull", 5, 5]]);
    const ship = Object.assign(scene.tokens.get("ship"), {movement: {user: {id: userId}}});
    ship.actor.system = {aboard: []};
    const moved = (token, x) => ({type: "update", data: [{_id: token.id}], options: {movement: {[token.id]: {waypoints: [{x, y: token.y, action: "displace"}], method: "undo"}}}});
    const gull = moved(scene.tokens.get("gull"), 0);
    const history = [gull, ...((userId === "gm") ? [moved(ship, 1000), moved(ship, 1200)] : [])];
    globalThis.canvas = {scene, tokens: {history}};
    for ( const id of ["bow", "stern"] ) {
      const token = scene.tokens.get(id);
      const {update} = token;
      token.update = async (...args) => { history.push(moved(token, token.x)); return update(...args); };
    }
    const leg = from => ({type: "movement.completed", data: {movementKind: "voluntary", tokenRef: "token:scene.ship",
      completedAnchors: [{x: 10, y: from}, {x: 10, y: from + 2}], origin: {footprint: {fields: [{x: 10, y: from}, {x: 10, y: from + 1}]}}}});
    await Promise.all([carry.onMovementEvent(leg(10)), carry.onMovementEvent(leg(12))]);
    return {history, gull};
  };
  t.after(() => { delete globalThis.canvas; });
  const {history} = await sail("gm");
  assert.deepEqual(history.map(({data, options}) => [data.map(({_id}) => _id), Object.values(options.movement).map(({waypoints: [{x}]}) => x)]),
    [[["gull"], [0]], [["ship", "bow", "stern"], [1000, 1100, 1000]], [["ship", "bow", "stern"], [1200, 1300, 1200]]]);
  const other = await sail("pia");
  assert.deepEqual(other.history, [other.gull]);
});

/** A leech attached to the bearer `on`: that creature's hold, given by the leech, which takes its giver along. */
function attach(made, giver, on, metadata={carriesGiver: true}) {
  made.scene.tokens.get(on).actor.effects.push({statuses: new Set(["latched"]), flags: {wildpath: {conditionEffect: {sourceRef: `Actor.${giver}`, metadata}}}});
  return made;
}

test("a creature attached to another goes along with its walk and its push, not with its teleport", async () => {
  const route = [[10, 10], [10, 11], [10, 12]];
  for ( const [kind, x] of [["voluntary", 1100], ["forced", 1100], ["teleport", 900]] ) {
    const {scene, carry} = attach(world([["monk", 10, 12], ["leech", 10, 9]]), "leech", "monk");
    await carry.onMovementEvent(ended(route, {kind}));
    assert.equal(scene.tokens.get("leech").x, x, kind);
  }
  const plain = attach(world([["monk", 10, 12], ["leech", 10, 9]]), "leech", "monk", {});
  await plain.carry.onMovementEvent(ended(route));
  assert.equal(plain.scene.tokens.get("leech").x, 900, "a hold that does not say so takes nobody along");
});

test("an attached creature stopped on the way is set beside its bearer; two attached to each other do not chase", async () => {
  const crowded = attach(world([["monk", 10, 13], ["leech", 10, 9], ["rock", 10, 11]]), "leech", "monk");
  await crowded.carry.onMovementEvent(ended([[10, 10], [9, 11], [9, 12], [10, 13]]));
  const leech = crowded.scene.tokens.get("leech");
  assert.ok(Math.max(Math.abs(leech.x - 1300), Math.abs(leech.y - 1000)) === 100, `beside it, at ${leech.x},${leech.y}`);
  const mutual = attach(attach(world([["monk", 10, 11], ["leech", 10, 9]]), "leech", "monk"), "monk", "leech");
  assert.deepEqual(await mutual.carry.onMovementEvent(ended([[10, 10], [10, 11]], {kind: "forced"})), []);
});

test("a move straight up: a carried creature stays where it is, a grappled one is lifted at once, a vehicle's riders rise with it", async () => {
  const rise = (levels, more={}) => { const event = ended([[10, 10], [10, 10]], more);
    event.data.origin.footprint.levels = {bottom: levels[0], top: levels[0]};
    event.data.actualDestination.footprint.levels = {bottom: levels[1], top: levels[1]};
    return event; };
  const ally = world([["monk", 10, 10], ["ally", 10, 9, "monk"]]);
  await ally.carry.onMovementEvent(rise([0, 6]));
  assert.deepEqual(ally.scene.tokens.get("ally").updates, []);
  const {scene, carry} = grappling([10, 10], [["thug", 10, 11, 5]]);
  scene.tokens.get("thug").elevation = 0;
  await carry.onMovementEvent(rise([0, 6]));
  assert.equal(scene.tokens.get("thug").elevation, 30);
  const ship = world([["monk", 10, 10], ["rider", 10, 10], ["bird", 10, 10]]);
  ship.scene.tokens.get("monk").actor.system = {aboard: []};
  ship.scene.tokens.get("rider").elevation = 0;
  ship.scene.tokens.get("bird").elevation = 60;
  assert.deepEqual((await ship.carry.onMovementEvent(rise([0, 6]))).map(token => token.id), ["rider"], "not one flying far over its deck");
  assert.deepEqual([ship.scene.tokens.get("rider").elevation, ship.scene.tokens.get("rider").y], [30, 1000]);
});
