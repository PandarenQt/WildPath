import {test} from "node:test";
import assert from "node:assert/strict";
import {blinkAll, createFoundryTeleports, spaceBeside, swapLandings, swapTokens, teleportDestination} from "../module/adapters/foundry-v14-teleport.mjs";
import {sanitizeActionIntentPayload} from "../module/helpers/multiplayer-authority.mjs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

/** A square grid of 100-pixel, 5-foot fields, with Tokens at the given top-left points: Medium, or `size` fields square. */
function scene(positions) {
  const grid = {
    getOffset: point => ({i: Math.floor(point.y / 100), j: Math.floor(point.x / 100)}),
    getTopLeftPoint: offset => ({x: offset.j * 100, y: offset.i * 100}),
    // Diagonals count 5 feet (2024's default), as Foundry measures them.
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 100 * 5})
  };
  const result = {id: "scene", grid, dimensions: {sceneRect: {contains: (x, y) => (x >= 0) && (y >= 0) && (x < 2000) && (y < 2000)}}, tokens: []};
  result.tokens = positions.map(([id, x, y, size=1]) => ({id, x, y, parent: result, updates: [],
    getCenterPoint(data={}) { return {x: (data.x ?? this.x) + (50 * size), y: (data.y ?? this.y) + (50 * size)}; },
    getOccupiedGridSpaceOffsets(data={}) {
      const {i, j} = grid.getOffset({x: (data.x ?? this.x) + 1, y: (data.y ?? this.y) + 1});
      return Array.from({length: size * size}, (_, index) => ({i: i + Math.floor(index / size), j: j + (index % size)}));
    },
    async update(data, operation) { this.updates.push({data, operation}); Object.assign(this, data); }}));
  result.tokens.get = id => result.tokens.find(token => token.id === id);
  // One Scene update moving several Tokens (a swap): each change lands in its Token's `updates` with the shared operation.
  result.batches = [];
  result.updateEmbeddedDocuments = async (type, changes, operation) => {
    result.batches.push({type, ids: changes.map(change => change._id)});
    for ( const {_id, ...data} of changes ) {
      const token = result.tokens.get(_id);
      token.updates.push({data, operation});
      Object.assign(token, data);
    }
  };
  return result;
}

/** The same Scene without a grid, as Foundry's GridlessGrid answers: an offset is a pixel, and no Token fills any. */
function gridless(positions) {
  const result = scene(positions);
  Object.assign(result.grid, {type: 0, isGridless: true, size: 100, distance: 5, getOffset: ({x, y}) => ({i: Math.floor(y), j: Math.floor(x)}),
    getTopLeftPoint: ({i, j}) => ({x: j, y: i}), measurePath: ([a, b]) => ({distance: Math.hypot(a.x - b.x, a.y - b.y) / 100 * 5})});
  positions.forEach(([, , , size=1], index) => Object.assign(result.tokens[index], {width: size, height: size, elevation: 0,
    getOccupiedGridSpaceOffsets: () => []}));
  return result;
}

test("without a grid a teleport is centered on the click, and refused where it would overlap a creature", () => {
  const {tokens: [caster, ogre]} = gridless([["caster", 500, 500], ["ogre", 700, 500, 2]]);
  const at = (x, y, distance=30) => teleportDestination({token: caster, point: {x, y}, distance});
  assert.deepEqual(at(601.3, 851), {ok: true, position: {x: 551, y: 801}});
  assert.deepEqual(at(960, 750), {ok: true, position: {x: 910, y: 700}}, "touching the ogre's space");
  assert.deepEqual(at(860, 730), {ok: false, code: "Occupied"}, "partly inside it");
  assert.deepEqual(at(550, 1160), {ok: false, code: "OutOfRange"}, "30.5 feet, centre to centre");
  ogre.actor = {statuses: new Set(["ethereal"])};
  assert.equal(at(860, 730).ok, true, "on another plane it holds no space");
});

test("without a grid the free space beside a creature touches it: the nearest one, another when that is taken, none when all are", () => {
  const beside = (positions, at) => { const {tokens: [friend, ogre]} = gridless(positions); return spaceBeside(friend, ogre, undefined, at); };
  const pair = [["friend", 500, 550], ["ogre", 1000, 500, 2]];
  assert.deepEqual(beside(pair), {x: 900, y: 550});
  assert.deepEqual(beside(pair, {x: 1500, y: 1500}), {x: 1400, y: 1400}, "with the ogre standing there");
  assert.deepEqual(beside([...pair, ["orc", 860, 550]]), {x: 900, y: 400});
  const ring = [900, 1050, 1200].flatMap(x => [400, 550, 700].map(y => [`${x}.${y}`, x, y]));
  assert.equal(beside([...pair, ...ring.filter(([id]) => id !== "1050.550")]), null);
});

test("without a grid a companion and a Protective Bond land beside, and a swap is refused where it overlaps", async () => {
  const where = gridless([["caster", 500, 500], ["friend", 600, 600]]);
  const [caster, friend] = where.tokens;
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: Object.assign([where], {get: () => where})};
  await createFoundryTeleports({game}).afterResolution({options: {teleport: {sceneId: "scene", tokenId: "caster", x: 1507, y: 1503}},
    state: {actionDefinition: {teleport: {distance: 500, withTargets: true}}, targets: [{tokenId: "friend"}]}});
  assert.deepEqual([friend.x, friend.y], [1407, 1403]);
  Object.assign(friend, {x: 500, y: 1503});
  await createFoundryTeleports({game}).afterResolution({state: {input: {riderTeleport: {tokenId: "friend", nextTo: "caster"}}}});
  assert.deepEqual([friend.x, friend.y, caster.x], [1407, 1503, 1507]);
  const swap = positions => { const {tokens: [a, b]} = gridless(positions); return swapLandings(a, b); };
  assert.deepEqual(swap([["a", 500, 500], ["b", 640, 500]]), {ok: true, a: {x: 640, y: 500}, b: {x: 500, y: 500}});
  assert.equal(swap([["a", 500, 500], ["b", 620, 500, 2]]).code, "Occupied", "the two over each other");
  assert.equal(swap([["a", 500, 500], ["b", 1000, 500, 2], ["c", 610, 610]]).code, "Occupied", "over a third creature");
});

test("a teleport lands on a free field within its distance, on the Scene", () => {
  const {tokens: [caster]} = scene([["caster", 500, 500], ["ogre", 700, 500]]);
  assert.deepEqual(teleportDestination({token: caster, point: {x: 1150, y: 520}, distance: 30}), {ok: true, position: {x: 1100, y: 500}},
    "30 feet east, to the field's top-left");
  assert.deepEqual(teleportDestination({token: caster, point: {x: 1250, y: 520}, distance: 30}), {ok: false, code: "OutOfRange"});
  assert.deepEqual(teleportDestination({token: caster, point: {x: 750, y: 550}, distance: 30}), {ok: false, code: "Occupied"},
    "not onto the ogre");
  assert.deepEqual(teleportDestination({token: caster, point: {x: -50, y: 550}, distance: 30}), {ok: false, code: "OffScene"});
  assert.deepEqual(teleportDestination({token: null, point: {x: 0, y: 0}, distance: 30}), {ok: false, code: "NoToken"});
});

test("a space held only by a hold's body (holds) is a free landing", () => {
  const {tokens: [caster, net]} = scene([["caster", 500, 500], ["net", 700, 500]]);
  assert.equal(teleportDestination({token: caster, point: {x: 750, y: 550}, distance: 30}).ok, false, "an unflagged Token holds it");
  net.flags = {wildpath: {holds: {effectUuid: "Actor.x.ActiveEffect.hold", tokenId: "x"}}};
  assert.deepEqual(teleportDestination({token: caster, point: {x: 750, y: 550}, distance: 30}), {ok: true, position: {x: 700, y: 500}});
});

test("a space held only by a creature on another plane is a free landing; one on its own plane is not", () => {
  const {tokens: [caster, ghost]} = scene([["caster", 500, 500], ["ghost", 700, 500]]);
  ghost.actor = {statuses: new Set(["ethereal"])};
  assert.deepEqual(teleportDestination({token: caster, point: {x: 750, y: 550}, distance: 30}), {ok: true, position: {x: 700, y: 500}});
  caster.actor = {statuses: new Set(["ethereal"])};
  assert.deepEqual(teleportDestination({token: caster, point: {x: 750, y: 550}, distance: 30}), {ok: false, code: "Occupied"});
});

test("the active GM moves the Token as V14's Blink once the Action completes; nobody else does", async () => {
  const where = scene([["caster", 500, 500]]);
  const game = (userId) => ({user: {id: userId}, users: {activeGM: {id: "gm"}}, scenes: {get: id => (id === "scene" ? where : null)}});
  const options = {teleport: {sceneId: "scene", tokenId: "caster", x: 1100, y: 500}};
  assert.equal(await createFoundryTeleports({game: game("player")}).afterResolution({options}), null);
  const moved = await createFoundryTeleports({game: game("gm")}).afterResolution({options});
  assert.deepEqual([moved.x, moved.y], [1100, 500]);
  assert.deepEqual(moved.updates[0].operation, {movement: {caster: {waypoints: [{x: 1100, y: 500, action: "blink"}], showRuler: false}},
    wildpath: {movementKind: "teleport"}});
});

test("withTargets: each target blinks to the free field beside the landing nearest it; without it, or with no free field, it stays", async () => {
  const run = async (positions, teleport, chosen={targets: [{tokenId: "friend"}, {tokenId: "caster"}]}) => {
    const where = scene(positions);
    const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: {get: id => (id === "scene" ? where : null)}};
    await createFoundryTeleports({game}).afterResolution({options: {teleport: {sceneId: "scene", tokenId: "caster", x: 1500, y: 1500}},
      state: {actionDefinition: {teleport}, ...chosen}});
    return where.tokens;
  };
  // The friend stands diagonally beside the caster, so one field beside the landing is nearest it (5-foot diagonals tie a
  // friend in the caster's row between three).
  const [caster, friend] = await run([["caster", 500, 500], ["friend", 600, 600]], {distance: 500, withTargets: true});
  assert.deepEqual([friend.x, friend.y], [1400, 1400]);
  assert.deepEqual(friend.updates[0].operation, {movement: {friend: {waypoints: [{x: 1400, y: 1400, action: "blink"}], showRuler: false}},
    wildpath: {movementKind: "teleport"}});
  assert.equal(caster.updates.length, 1, "the teleporter is not moved again as a target");
  const [, prompted] = await run([["caster", 500, 500], ["friend", 600, 600]], {distance: 500, withTargets: true},
    {targets: [], results: {targetResolution: {targetContexts: [{target: {target: {tokenId: "friend"}}}]}}});
  assert.deepEqual([prompted.x, prompted.y], [1400, 1400], "a target chosen at the target prompt, not in the intent, goes too");
  const [, alone] = await run([["caster", 500, 500], ["friend", 600, 600]], {distance: 500});
  assert.deepEqual(alone.updates, []);
  const ring = [[1400, 1400], [1500, 1400], [1600, 1400], [1400, 1500], [1600, 1500], [1400, 1600], [1500, 1600], [1600, 1600]]
    .map(([x, y], index) => [`wall${index}`, x, y]);
  const [, stuck] = await run([["caster", 500, 500], ["friend", 600, 600], ...ring], {distance: 500, withTargets: true});
  assert.deepEqual([stuck.x, stuck.y, stuck.updates.length], [600, 600, 0]);
});

test("withTargets: a target never lands across a lasting area's teleport bar (Forbiddance), unless the teleporter carries the area", async () => {
  const run = async area => {
    const where = scene([["caster", 500, 500], ["friend", 600, 600]]);
    where.grid.isSquare = true;
    // A ward over the field the friend would otherwise take (1400, 1400), barring teleports in.
    where.regions = [{id: "ward", flags: {wildpath: {area: {schemaVersion: 1, label: "Ward", topology: "square", fields: [{x: 14, y: 14}],
      shape: "radial", size: 5, attached: false, band: {bottom: null, top: null}, sourceTokenId: null, sourceActorRef: null,
      persistence: {oncePerTurn: true, concentration: false, duration: null, triggers: [], bars: {moves: ["teleport"], way: "in"}}, ...area}}}}];
    const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: {get: id => (id === "scene" ? where : null)}};
    await createFoundryTeleports({game}).afterResolution({options: {teleport: {sceneId: "scene", tokenId: "caster", x: 1500, y: 1500}},
      state: {actionDefinition: {teleport: {distance: 500, withTargets: true}}, targets: [{tokenId: "friend"}]}});
    return where.tokens[1];
  };
  const warded = await run({});
  assert.equal(warded.updates.length, 1, "it still goes along");
  assert.notDeepEqual([warded.x, warded.y], [1400, 1400]);
  assert.ok((Math.abs(warded.x - 1500) <= 100) && (Math.abs(warded.y - 1500) <= 100), "beside the landing");
  const carried = await run({attached: true, sourceTokenId: "caster"});
  assert.deepEqual([carried.x, carried.y], [1400, 1400]);
});

test("blinkAll: several Tokens move as Blinks in one Scene update, with the movementKind given", async () => {
  const where = scene([["a", 0, 0], ["b", 100, 0], ["c", 200, 0]]);
  const [a, b, c] = where.tokens;
  await blinkAll(where, [{token: a, point: {x: 300, y: 0}}, {token: b, point: {x: 400, y: 0}}, {token: c, point: {x: 500, y: 0}}], "forced");
  assert.deepEqual(where.batches, [{type: "Token", ids: ["a", "b", "c"]}]);
  assert.deepEqual([a.x, b.x, c.x], [300, 400, 500]);
  assert.deepEqual(c.updates[0].operation, {movement: {a: {waypoints: [{x: 300, y: 0, action: "blink"}], showRuler: false},
    b: {waypoints: [{x: 400, y: 0, action: "blink"}], showRuler: false}, c: {waypoints: [{x: 500, y: 0, action: "blink"}], showRuler: false}},
    wildpath: {movementKind: "forced"}});
});

test("a teleport is measured from where its creature arrived, not from the frame its move is drawn at", () => {
  const {tokens: [wizard, rogue]} = scene([["wizard", 0, 0], ["rogue", 300, 500]]);
  const arrived = (token, x, y) => Object.assign(token, {_source: {x, y, elevation: 0}, object: {movementAnimationPromise: Promise.resolve()}});
  arrived(wizard, 600, 0);
  assert.equal(teleportDestination({token: wizard, point: {x: 1250, y: 50}, distance: 30}).ok, true);
  arrived(rogue, 1200, 0);
  assert.equal(teleportDestination({token: wizard, point: {x: 1250, y: 50}, distance: 30}).code, "Occupied");
  assert.deepEqual(swapLandings(wizard, rogue), {ok: true, a: {x: 1200, y: 0}, b: {x: 600, y: 0}});
});

test("swapLandings: each lands on the other's top-left, refused onto a third creature, off the Scene or onto each other (Q113)", () => {
  const {tokens: [goblin, ally]} = scene([["goblin", 500, 500], ["ally", 600, 500]]);
  assert.deepEqual(swapLandings(goblin, ally), {ok: true, a: {x: 600, y: 500}, b: {x: 500, y: 500}}, "the partner's space is no obstacle");
  // A Large ogre and a Medium goblin: the ogre's four fields at the goblin's top-left.
  const {tokens: [ogre, beside]} = scene([["ogre", 500, 500, 2], ["goblin", 700, 500]]);
  assert.deepEqual(swapLandings(ogre, beside), {ok: true, a: {x: 700, y: 500}, b: {x: 500, y: 500}});
  const {tokens: [crowded, partner]} = scene([["ogre", 500, 500, 2], ["goblin", 700, 500], ["wolf", 800, 600]]);
  assert.deepEqual(swapLandings(crowded, partner), {ok: false, code: "Occupied"}, "the ogre would overlap the wolf");
  const {tokens: [corner, edge]} = scene([["ogre", 1700, 500, 2], ["goblin", 1900, 500]]);
  assert.deepEqual(swapLandings(corner, edge), {ok: false, code: "OffScene"});
  // The goblin up-left of the ogre: the ogre on the goblin's top-left would cover the ogre's old top-left, where the goblin lands.
  const {tokens: [big, small]} = scene([["ogre", 600, 600, 2], ["goblin", 500, 500]]);
  assert.deepEqual(swapLandings(big, small), {ok: false, code: "Occupied"});
  small.actor = {statuses: new Set(["ethereal"])};
  assert.deepEqual(swapLandings(big, small), {ok: true, a: {x: 500, y: 500}, b: {x: 600, y: 600}}, "not onto each other across planes");
  assert.deepEqual(swapLandings(goblin, null), {ok: false, code: "NoToken"});
  assert.deepEqual(swapLandings(goblin, goblin), {ok: false, code: "NoToken"});
  // A hex grid: a hex's top-left corner lies in its up-left neighbour, so the landing is each Token's own x/y, never snapped
  // again (here getOffset of a corner is one field up-left, as Foundry's HexagonalGrid gives).
  const hex = scene([["goblin", 500, 500], ["ally", 600, 500]]);
  hex.grid.getOffset = point => ({i: Math.floor(point.y / 100) - 1, j: Math.floor(point.x / 100) - 1});
  const [hexGoblin, hexAlly] = hex.tokens;
  assert.deepEqual(swapLandings(hexGoblin, hexAlly), {ok: true, a: {x: 600, y: 500}, b: {x: 500, y: 500}});
});

test("swaps after an Action, on the active GM: a rider's riderSwap (Redirect Attack), an Action's swap with its one target", async () => {
  let where;
  const run = async (state, userId="gm", positions=[["goblin", 500, 500], ["ally", 600, 500]]) => {
    where = scene(positions);
    const game = {user: {id: userId}, users: {activeGM: {id: "gm"}}, scenes: [where]};
    await createFoundryTeleports({game}).afterResolution({state});
    return where.tokens;
  };
  const [goblin, ally] = await run({input: {riderSwap: {goblin: "ally"}}});
  assert.deepEqual([goblin.x, goblin.y, ally.x, ally.y], [600, 500, 500, 500]);
  // One Scene update moves both, so Region and movement hooks never see them share a space or one moved alone.
  assert.deepEqual(where.batches, [{type: "Token", ids: ["goblin", "ally"]}], "one update for the pair");
  assert.deepEqual(goblin.updates[0].operation, {movement: {goblin: {waypoints: [{x: 600, y: 500, action: "blink"}], showRuler: false},
    ally: {waypoints: [{x: 500, y: 500, action: "blink"}], showRuler: false}},
    wildpath: {movementKind: "teleport"}}, "each a Blink: no movement spent, no Opportunity Attack");
  assert.equal(ally.updates[0].operation, goblin.updates[0].operation);
  const [still] = await run({input: {riderSwap: {goblin: "ally"}}}, "player");
  assert.deepEqual(still.updates, [], "nobody but the active GM moves them");
  // Bait and Switch: its creature and the target it completed with (in the intent, or chosen at the prompt).
  const swap = {actionDefinition: {swap: true}, source: {tokenId: "goblin"}};
  const [fighter, friend] = await run({...swap, targets: [{tokenId: "ally"}]});
  assert.deepEqual([fighter.x, friend.x], [600, 500]);
  const [prompted] = await run({...swap, targets: [], results: {targetResolution: {targetContexts: [{target: {target: {tokenId: "ally"}}}]}}});
  assert.equal(prompted.x, 600);
  const [alone] = await run({actionDefinition: {}, source: {tokenId: "goblin"}, targets: [{tokenId: "ally"}]});
  assert.deepEqual(alone.updates, [], "no swap without the key");
  // Its outcome gates it as a push's: a failed check, a made save or a miss keeps both put; a failed save or a hit swaps.
  const [checked] = await run({...swap, targets: [{tokenId: "ally"}], results: {checkResolution: {success: false}}});
  assert.deepEqual(checked.updates, [], "a failed check");
  const saved = result => ({...swap, actionDefinition: {swap: true, save: {}}, targets: [{tokenId: "ally"}],
    results: {saveResolution: {results: [{ok: true, success: result, target: {tokenId: "ally"}}]}}});
  assert.deepEqual([(await run(saved(true)))[0].updates.length, (await run(saved(false)))[0].x], [0, 600], "a made save, a failed one");
  const struck = hits => ({...swap, actionDefinition: {swap: true, attack: {}}, targets: [{tokenId: "ally"}], results: {attackResolution: {hits}}});
  assert.deepEqual([(await run(struck([])))[0].updates.length, (await run(struck([{target: {tokenId: "ally"}}])))[0].x], [0, 600], "a miss, a hit");
  // Two redirects in one Action (one attack hitting two Goblin Bosses): each pair swaps.
  const pairs = await run({input: {riderSwap: {goblin: "ally", boss: "guard"}}}, "gm",
    [["goblin", 500, 500], ["ally", 600, 500], ["boss", 900, 900], ["guard", 1000, 900]]);
  assert.deepEqual(pairs.map(token => token.x), [600, 500, 1000, 900]);
  assert.deepEqual(where.batches.map(batch => batch.ids), [["goblin", "ally"], ["boss", "guard"]], "one update per pair");
  // Refused (a Large creature would land on a third): neither moves.
  const [ogre, goblinToo, wolf] = await run({input: {riderSwap: {ogre: "goblin"}}}, "gm",
    [["ogre", 500, 500, 2], ["goblin", 700, 500], ["wolf", 800, 600]]);
  assert.deepEqual([ogre.updates, goblinToo.updates, wolf.updates], [[], [], []]);
});

/** A lasting ward over `fields` (this grid's {x: row, y: column}) barring teleports in (Forbiddance), on a square-grid test Scene. */
function warded(where, fields, area={}) {
  where.grid.isSquare = true;
  where.regions = [{id: "ward", flags: {wildpath: {area: {schemaVersion: 1, label: "Ward", topology: "square", fields,
    shape: "radial", size: 5, attached: false, band: {bottom: null, top: null}, sourceTokenId: null, sourceActorRef: null,
    persistence: {oncePerTurn: true, concentration: false, duration: null, triggers: [], bars: {moves: ["teleport"], way: "in"}}, ...area}}}}];
  return where;
}

test("a rider's swap and an Action's swap at commit never land across a teleport bar, unless the partner carries it", async () => {
  const run = async (state, fields, area) => {
    const where = warded(scene([["goblin", 500, 500], ["ally", 600, 500]]), fields, area);
    await createFoundryTeleports({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: [where]}}).afterResolution({state});
    return where.tokens.map(token => token.x);
  };
  const rider = {input: {riderSwap: {goblin: "ally"}}};
  assert.deepEqual(await run(rider, [{x: 5, y: 6}]), [500, 600], "the goblin's landing is warded: neither moves");
  assert.deepEqual(await run(rider, [{x: 5, y: 5}]), [500, 600], "the ally's landing is warded");
  assert.deepEqual(await run(rider, [{x: 9, y: 9}]), [600, 500], "a ward elsewhere");
  assert.deepEqual(await run(rider, [{x: 5, y: 6}], {attached: true, sourceTokenId: "ally"}), [600, 500],
    "a ward attached to the partner moves with it");
  // Bait and Switch: the authority judged it before the Action ran; a ward placed since still refuses it.
  const action = {actionDefinition: {swap: true}, source: {tokenId: "goblin"}, targets: [{tokenId: "ally"}]};
  assert.deepEqual(await run(action, [{x: 5, y: 6}]), [500, 600]);
  assert.deepEqual(await run(action, [{x: 9, y: 9}]), [600, 500]);
  // A form trading places with its creature (swapTokens without `teleport`) is not a teleport, so no bar keeps it.
  const form = warded(scene([["goblin", 500, 500], ["ally", 600, 500]]), [{x: 5, y: 6}]);
  assert.equal(await swapTokens(form.tokens[0], form.tokens[1]), true);
});

test("a rider's teleport beside its creature (Protective Bond) never lands across a teleport bar", async () => {
  const run = async (fields, area) => {
    const where = warded(scene([["guardian", 500, 1000], ["ward", 1000, 1000]]), fields, area);
    await createFoundryTeleports({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: [where]}})
      .afterResolution({state: {input: {riderTeleport: {tokenId: "guardian", nextTo: "ward"}}}});
    return where.tokens[0];
  };
  const open = await run([{x: 19, y: 19}]);
  const nearest = [open.x, open.y];
  // The ward over that nearest space (fields are {x: row, y: column}).
  const field = [{x: open.y / 100, y: open.x / 100}];
  const barred = await run(field);
  assert.equal(barred.updates.length, 1, "it still goes");
  assert.notDeepEqual([barred.x, barred.y], nearest);
  assert.ok((Math.abs(barred.x - 1000) <= 100) && (Math.abs(barred.y - 1000) <= 100), "beside the creature it protects");
  const carried = await run(field, {attached: true, sourceTokenId: "guardian"});
  assert.deepEqual([carried.x, carried.y], nearest, "a ward it carries goes with it");
  const ring = await run([[9, 9], [10, 9], [11, 9], [9, 10], [11, 10], [9, 11], [10, 11], [11, 11]].map(([x, y]) => ({x, y})));
  assert.deepEqual([ring.x, ring.y, ring.updates.length], [500, 1000, 0], "every space beside it warded: it stays put");
});

test("a swap trades places with one target; a rider's swap goes with a redirect", () => {
  const base = {schemaVersion: 1, id: "action:bait-and-switch", costs: {allOf: [{capability: "movement", amount: 5}]},
    range: {type: "ranged", normal: {value: 5, unit: "ft"}}, swap: true};
  // Bait and Switch written as data: a willing (not hostile) creature within 5 feet that isn't Incapacitated, for 5 feet of movement.
  assert.equal(validateActionDefinition({...base, targeting: {type: "single", required: true, count: 1, notHostile: true,
    eligible: {missingCondition: "incapacitated"}}}).ok, true);
  assert.equal(validateActionDefinition({...base, targeting: {type: "self"}}).ok, false);
  assert.equal(validateActionDefinition({...base, targeting: {type: "single", count: 2}}).ok, false);
  const reaction = {schemaVersion: 1, id: "action:redirect", range: {type: "self"}, targeting: {type: "self"}};
  assert.equal(validateActionDefinition({...reaction, rider: {redirectDamage: {to: "chosen", range: 5}, protects: "target", swap: true}}).ok, true);
  assert.equal(validateActionDefinition({...reaction, rider: {swap: true}}).ok, false);
});

test("an intent carries one teleport point, plain numbers only", () => {
  const intent = sanitizeActionIntentPayload({intent: {actionRef: "Item.misty", teleport: {point: {x: "1150", y: 520, extra: 1}, other: 2}}});
  assert.deepEqual(intent.teleport, {point: {x: 1150, y: 520}});
  assert.equal(sanitizeActionIntentPayload({intent: {teleport: {point: {x: "far"}}}}).teleport, undefined);
  // An aimed push's landing (Telekinesis) the same way.
  assert.deepEqual(sanitizeActionIntentPayload({intent: {push: {point: {x: "1150", y: 520, extra: 1}, tokenId: "x"}}}).push,
    {point: {x: 1150, y: 520}});
  assert.equal(sanitizeActionIntentPayload({intent: {push: {point: {x: 1, y: "near"}}}}).push, undefined);
});

test("Misty Step converts to a self teleport of 30 feet; Dimension Door may take one willing creature; Teleport stays by hand", () => {
  const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
  const spell = (id, name, teleport, description="") => ({_id: id, name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: name.toLowerCase().replace(/\s+/g, "-"), level: 2, preparation: {mode: "prepared"},
      description: {value: description},
      properties: ["vocal"], activation: {type: "bonus"}, range: {units: "self"}, target: {affects: {}, template: {}},
      activities: {a: {_id: "actteleport", type: "teleport", sort: 0, activation: {type: "action", override: false},
        range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: [], spellSlot: true},
        teleport}}}});
  const [misty] = convertItem(spell("testMistyStep001", "Misty Step", {override: true, value: "30", units: "ft"})).items;
  const definition = misty.system.definition;
  assert.deepEqual([definition.teleport, definition.targeting, definition.costs.allOf[0].capability], [{distance: 30}, {type: "self"}, "bonus-action"]);
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(misty.flags.wildpath.conversion.notes, []);
  const [door] = convertItem(spell("testDimensionDr1", "Dimension Door", {override: true, value: "500", units: "ft"},
    "<p>You can also teleport one willing creature.</p>")).items;
  const doorDefinition = door.system.definition;
  assert.deepEqual([doorDefinition.teleport, doorDefinition.targeting, doorDefinition.range], [{distance: 500, withTargets: true},
    {type: "single", required: false, count: 1, notHostile: true, notSelf: true}, {type: "ranged", normal: {value: 5, unit: "ft"}}]);
  assert.equal(validateActionDefinition(doorDefinition).ok, true);
  assert.deepEqual(door.flags.wildpath.conversion.notes, []);
  // The Player's Handbook module's Dimension Door predates dnd5e's teleport activity: only its failed arrival's damage.
  const older = spell("testDimensionDr2", "Dimension Door", null, "<p>You teleport to a location within range. You can also teleport one "
    + "willing creature.</p>");
  older.system.range = {value: "500", units: "ft"};
  older.system.activities = {a: {...older.system.activities.a, _id: "actdamage", type: "damage", teleport: undefined,
    damage: {parts: [{number: 4, denomination: 6, types: ["force"]}]}}};
  const [teleports, failed] = convertItem(older).items;
  assert.deepEqual([teleports._id, teleports.name, teleports.system.definition.teleport, failed.name, failed.system.definition.damage.length],
    ["testDimensionDr2", "Dimension Door (teleport)", {distance: 500, withTargets: true}, "Dimension Door (damage)", 1]);
  assert.equal(validateActionDefinition(teleports.system.definition).ok, true);
  const [far] = convertItem(spell("testTeleport0001", "Teleport", {override: true, units: "ft"})).items;
  assert.equal(far.system.definition.teleport, undefined);
  assert.match(far.flags.wildpath.conversion.notes[0], /not automated \(teleport, narrative\)/u, "it leaves the Scene: narrative");
});
