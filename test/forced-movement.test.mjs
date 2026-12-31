import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryForcedMovement, forcedDestination, pushLanding, stepOut} from "../module/adapters/foundry-v14-forced-movement.mjs";
import {brokenConcentrationTargets, outcomeTargets, pushable, pushedTargets, pushDistance} from "../module/helpers/forced-movement.mjs";
import {v14Dimensions, v14SquareGrid} from "./fixtures/foundry-grids.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {fillContextPaths} from "../module/helpers/value-expressions.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";
import {withGet} from "./fixtures/collection.mjs";

/** A square 100-px, 5-ft grid Scene of 1x1 Tokens (`[id, x, y, width]`), and a wall document along `wallX` if given. */
function scene(tokens, {wallX=null}={}) {
  const world = {grid: v14SquareGrid(), tokenVision: false,
    dimensions: v14Dimensions(), tokens: null,
    walls: (wallX == null) ? [] : [{c: [wallX, 0, wallX, 3000], move: 20, sight: 20, light: 20, dir: 0, door: 0, ds: 0}]};
  const list = tokens.map(([id, x, y, width=1]) => {
    const token = {id, x, y, width, height: width, parent: world, updates: [],
      getCenterPoint: (p=token) => ({x: p.x + (width * 50), y: p.y + (width * 50)}),
      getSnappedPosition: p => ({x: Math.round(p.x / 100) * 100, y: Math.round(p.y / 100) * 100}),
      getOccupiedGridSpaceOffsets: (p=token) => Array.from({length: width * width}, (_, n) =>
        ({i: (p.y / 100) + Math.floor(n / width), j: (p.x / 100) + (n % width)})),
      update: async (data, operation) => { token.updates.push({data, operation}); Object.assign(token, data); }};
    return token;
  });
  world.tokens = withGet(list);
  return world;
}
const never = () => false;
const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}};
/** The Tokens an Action by `source` moved on `world`; the rest is its resolution's state. */
const resolvePush = (world, {source="caster", options, ...state}) => createFoundryForcedMovement({game, fromUuid: () => world.tokens.get(source)})
  .afterResolution({options, state: {source: {tokenRef: source}, ...state}});
const [failedSave, savedSave] = [false, true].map(success => tokenId => ({ok: true, success, target: {tokenId}}));
/** Where the kraken's throw of what it holds, aimed at a point, lands. */
const throwOn = world => point => pushLanding({token: world.tokens.get("held"), sourceToken: world.tokens.get("kraken"), point,
  push: {distance: 60, choose: "space", thrown: true}, definition: {}});

/**
 * A lasting area over `fields` (`[row, column]`: the tactical grid adapter's reading of Foundry's `{i, j}` offsets) of
 * `world`, cast by `caster`, keeping creatures from crossing its edge as `bars` says.
 */
function ward(world, fields, bars, caster="caster") {
  world.regions = [{id: "ward", flags: {wildpath: {area: {schemaVersion: 1, label: "Ward", topology: "square",
    fields: fields.map(([x, y]) => ({x, y})), shape: "radial", size: 5, attached: false, band: {bottom: null, top: null},
    sourceTokenId: caster, sourceActorRef: `Actor.${caster}`, persistence: {oncePerTurn: false, concentration: false,
      duration: null, triggers: [], bars}}}}}];
  return world;
}

test("a push steps a field at a time straight away from its source; a pull steps toward it", () => {
  const world = scene([["caster", 1000, 1000], ["east", 1100, 1000], ["diagonal", 1100, 1100]]);
  const from = world.tokens.get("caster").getCenterPoint();
  assert.deepEqual(forcedDestination(world.tokens.get("east"), from, 2, {blocked: never}), {x: 1300, y: 1000});
  assert.deepEqual(forcedDestination(world.tokens.get("diagonal"), from, 2, {blocked: never}), {x: 1300, y: 1300},
    "a diagonal push crosses diagonals");
  const far = scene([["caster", 1000, 1000], ["far", 1600, 1000]]);
  assert.deepEqual(forcedDestination(far.tokens.get("far"), from, 2, {toward: true, blocked: never}), {x: 1400, y: 1000});
});

test("without a grid a pull ends against its source and a push against a creature behind, never through either", async () => {
  const world = scene([["balor", 0, 0, 3], ["hero", 430, 100], ["tiny", 1000, 0, 0.5], ["pixie", 1130, 0, 0.5], ["thug", 0, 1000], ["ally", 105, 1000], ["wall", 280, 1090]]);
  Object.assign(world.grid, {type: 0, isSquare: false, isGridless: true});
  for ( const token of world.tokens ) Object.assign(token, {getSnappedPosition: p => p, getOccupiedGridSpaceOffsets: () => [],
    actor: {id: token.id, statuses: new Set(), system: {details: {size: "medium"}}}});
  const at = id => [world.tokens.get(id).x, world.tokens.get(id).y];
  const by = (source, target, push) => resolvePush(world, {source, actionDefinition: {save: {ability: "fortitude"}, push},
    results: {saveResolution: {results: [failedSave(target)]}}});
  await by("balor", "hero", {distance: 25, toward: true});
  assert.ok((at("hero")[0] >= 300) && (at("hero")[0] < 320), `touching the balor's edge at 300, not past it: ${at("hero")}`);
  await by("tiny", "pixie", {distance: 15, toward: true});
  assert.ok((at("pixie")[0] >= 1050) && (at("pixie")[0] < 1070), `nor through a creature smaller than a step: ${at("pixie")}`);
  await by("thug", "ally", {distance: 15});
  assert.ok((at("ally")[0] <= 180) && (at("ally")[0] > 160), `against the creature behind it: ${at("ally")}`);
  await by("thug", "wall", {distance: 10});
  assert.ok(Math.abs(Math.hypot(at("wall")[0] - 280, at("wall")[1] - 1090) - 200) < 0.01, "10 feet with nothing in the way");
  const hero = world.tokens.get("hero");
  assert.deepEqual(forcedDestination(hero, hero.getCenterPoint({x: hero.x + 230, y: 100}), 6, {toward: true, blocked: never,
    until: {x: hero.x + 230, y: 100}}), {x: hero.x + 230, y: 100}, "an aimed one ends on its landing");
});

test("without a grid an aimed push lands in range of its user, and a push along a line takes the nearest point on it", () => {
  const world = scene([["caster", 0, 0], ["orc", 400, 0], ["goblin", 900, 0]]);
  Object.assign(world.grid, {type: 0, isSquare: false, isGridless: true, getOffset: ({x, y}) => ({i: Math.floor(y), j: Math.floor(x)}),
    getTopLeftPoint: ({i, j}) => ({x: j, y: i}), measurePath: ([a, b]) => ({distance: Math.hypot(a.x - b.x, a.y - b.y) / 20})});
  for ( const token of world.tokens ) Object.assign(token, {getSnappedPosition: p => p, getOccupiedGridSpaceOffsets: () => [],
    actor: {id: token.id, statuses: new Set(), system: {details: {size: "medium"}}}});
  const [sourceToken, token] = ["caster", "orc"].map(id => world.tokens.get(id));
  const land = (x, y, push, feet=30) => pushLanding({token, sourceToken, point: {x, y}, push, definition: {range: {type: "ft", normal: {value: feet}}}});
  const aimed = {distance: 30, choose: "space", inRange: true};
  assert.equal(land(500, 300, aimed).ok, true);
  assert.equal(land(700, 300, aimed, 25).key, "WILDPATH.PUSH.OutOfReach");
  const line = {distance: 10, choose: "line"};
  const {ok, position} = land(560, 30, line);
  assert.deepEqual([ok, position.y], [true, 0], "slid onto the line through its user");
  assert.equal(land(450, 180, line).key, "WILDPATH.PUSH.OffLine");
  // A throw onto a creature lands beside it, touching where it was aimed.
  const thrown = land(960, 60, {distance: 60, choose: "space", thrown: true});
  assert.deepEqual([thrown.ok, thrown.occupants.map(other => other.id), Math.max(Math.abs(thrown.position.x - 910), Math.abs(thrown.position.y - 10))],
    [true, ["goblin"], 100]);
  // A larger creature covers every place around the landing: it lands touching that creature instead.
  for ( const [size, other] of [[1, 2], [0.5, 1]] ) {
    const over = scene([["kraken", 0, 0, 2], ["held", 300, 0, size], ["victim", 1000, 0, other]]);
    Object.assign(over.grid, world.grid);
    for ( const each of over.tokens ) Object.assign(each, {getSnappedPosition: p => p, getOccupiedGridSpaceOffsets: () => [],
      actor: {id: each.id, statuses: new Set(), system: {details: {size: "medium"}}}});
    const {ok: landed, position: beside} = throwOn(over)({x: 1000 + (other * 50), y: other * 50});
    assert.deepEqual([landed, beside], [true, {x: 1000 - (size * 100), y: (other - size) * 50}], `a ${size} onto a ${other}`);
  }
});

test("a push starts where its creature arrived, not at the frame its move is drawn at", () => {
  const goblin = scene([["goblin", 1000, 1000]]).tokens.get("goblin");
  Object.assign(goblin, {_source: {x: 1400, y: 1000, elevation: 0}, object: {movementAnimationPromise: Promise.resolve()}});
  assert.deepEqual(forcedDestination(goblin, {x: 1350, y: 1050}, 2, {blocked: never}), {x: 1600, y: 1000});
});

test("an Action's push moves the creatures it hit or that failed their saves, as forced movement, stopping at walls and creatures", async () => {
  const world = scene([["caster", 1000, 1000], ["failed", 1100, 1000], ["saved", 900, 1000], ["blocked", 1000, 1100],
    ["wall", 1000, 900], ["giant", 1000, 1300, 3]]);
  world.tokens.get("blocked").getOccupiedGridSpaceOffsets = (p=world.tokens.get("blocked")) => [{i: p.y / 100, j: p.x / 100}];
  const pushes = createFoundryForcedMovement({game, fromUuid: uuid => (uuid === "caster" ? world.tokens.get("caster") : null)});
  const state = {source: {tokenRef: "caster"}, actionDefinition: {save: {ability: "fortitude"}, push: {distance: 10, maxSize: "large"}},
    results: {saveResolution: {results: [failedSave("failed"), savedSave("saved"), failedSave("giant"), failedSave("blocked")]}}};
  const moved = await pushes.afterResolution({state});
  assert.deepEqual(moved.map(token => token.id).sort(), ["blocked", "failed"], "a success, and one too big, stay");
  assert.deepEqual(world.tokens.get("failed").updates, [{data: {x: 1300, y: 1000}, operation: {wildpath: {movementKind: "forced"}}}]);
  assert.deepEqual(world.tokens.get("blocked").updates[0].data, {x: 1000, y: 1200}, "stopped by the giant two fields behind it");
  const saved = await createFoundryForcedMovement({game, fromUuid: () => world.tokens.get("caster")}).afterResolution({state:
    {...state, actionDefinition: {...state.actionDefinition, push: {distance: 5, on: "success"}}}});
  assert.deepEqual(saved.map(token => token.id), ["saved"], "pushed on a success instead");

  const walled = scene([["caster", 1000, 1000], ["target", 1100, 1000]], {wallX: 1290});
  const wallPush = createFoundryForcedMovement({game, fromUuid: () => walled.tokens.get("caster")});
  await wallPush.afterResolution({state: {source: {tokenRef: "caster"}, actionDefinition: {attack: {type: "melee"}, push: {distance: 10}},
    results: {attackResolution: {hits: [{target: {tokenId: "target"}}]}}}});
  assert.deepEqual(walled.tokens.get("target").updates[0].data, {x: 1200, y: 1000}, "a wall stops it");
  // Repelling Blast: each beam that hits pushes its creature (one hit result per beam).
  const beams = scene([["caster", 1000, 1000], ["target", 1100, 1000]]);
  await resolvePush(beams, {actionDefinition: {attack: {type: "ranged"}, push: {distance: 10}},
    results: {attackResolution: {hits: [{target: {tokenId: "target"}}, {target: {tokenId: "target"}}]}}});
  assert.deepEqual(beams.tokens.get("target").updates.map(update => update.data), [{x: 1300, y: 1000}, {x: 1500, y: 1000}], "10 feet a beam");
  assert.deepEqual(await createFoundryForcedMovement({game: {user: {id: "player"}, users: {activeGM: {id: "gm"}}},
    fromUuid: () => walled.tokens.get("caster")}).afterResolution({state}), [], "only the active GM moves them");
});

test("a reaction shortens the push on its own creature only (Dwarven Plate: input.pushReduction by Token id)", async () => {
  const push = async (reduction, definition={save: {ability: "fortitude"}, push: {distance: 10}}, input={}) => {
    const world = scene([["caster", 1000, 1000], ["failed", 1100, 1000], ["other", 1000, 1100]]);
    const moved = await resolvePush(world, {actionDefinition: definition, input: {...input, pushReduction: reduction},
      results: {saveResolution: {results: [failedSave("failed"), failedSave("other")]},
      attackResolution: {hits: [{target: {tokenId: "failed"}}]}}});
    return {world, moved: moved.map(token => token.id).sort()};
  };
  const full = await push({failed: 10});
  assert.deepEqual(full.moved, ["other"], "a 10-foot push shortened by 10 feet moves nobody");
  assert.deepEqual(full.world.tokens.get("failed").updates, []);
  assert.deepEqual(full.world.tokens.get("other").updates[0].data, {x: 1000, y: 1300}, "a creature without one still moves two fields");
  const part = await push({failed: 5});
  assert.equal(part.world.tokens.get("failed").x, 1200, "5 feet off leaves one field");
  // Forceful Blow: a reaction's push on its hit (`riderPush`), shortened the same way.
  const rider = await push({failed: 10}, {attack: {type: "melee"}}, {riderPush: {distance: 15}});
  assert.deepEqual(rider.moved, ["failed"]);
  assert.equal(rider.world.tokens.get("failed").x, 1200, "15 feet less 10 is one field");
});

test("a creature's own rules take feet off a push or a pull (pushed), or add to it, but never make one", async () => {
  const at = async (modifiers, spec) => {
    const world = scene([["caster", 1000, 1000], ["target", 1300, 1000]]);
    world.tokens.get("target").actor = {getStatistic: domains => ({applied: Object.entries(modifiers).filter(([domain]) => ["all", ...domains].includes(domain)).map(([domain, value]) => ({domains: new Set([domain]), value}))})};
    await resolvePush(world, {actionDefinition: {push: spec}, targets: [{tokenId: "target"}]});
    return world.tokens.get("target").x;
  };
  const away = {distance: 10}, pull = {distance: 10, toward: true};
  assert.deepEqual([await at({}, away), await at({pushed: -5}, away), await at({pushed: -1000}, away), await at({pushed: 5}, away)], [1500, 1400, 1300, 1600]);
  assert.deepEqual([await at({"pushed.away": -10}, pull), await at({"pushed.toward": -10}, pull)], [1100, 1300], "one way only");
  assert.equal(await at({pushed: 10}, {distance: 0}), 1300);
  assert.equal(await at({all: -2}, away), 1500, "a Modifier on every roll is none");
});

test("a push judges size as the before-push window does: an actor's size on a 1x1 Token, not the Token's fields", async () => {
  const world = scene([["caster", 1000, 1000], ["giant", 1100, 1000], ["ogre", 900, 1000]]);
  world.tokens.get("giant").actor = {system: {traits: {size: "huge"}}};
  world.tokens.get("ogre").actor = {system: {traits: {size: "large"}}};
  const moved = await resolvePush(world, {actionDefinition: {attack: {type: "melee"}, push: {distance: 10, maxSize: "large"}},
    results: {attackResolution: {hits: [{target: {tokenId: "giant"}}, {target: {tokenId: "ogre"}}]}}});
  assert.deepEqual(moved.map(token => token.id), ["ogre"], "a Huge creature on a 1x1 Token is too big to push");
  assert.deepEqual(world.tokens.get("giant").updates, []);
  assert.equal(pushable("medium", "small"), false, "a Medium creature is bigger than Small");
  assert.equal(pushable("small", "medium"), true);
  assert.equal(pushable(null, "large"), true, "an unknown size is pushed");
});

test("an aimed push stops on its landing (until), straight or diagonal; without it a pull walks its fields as before", () => {
  const world = scene([["target", 1000, 1000]]);
  const target = world.tokens.get("target");
  const landing = {x: 1300, y: 1000};
  assert.deepEqual(forcedDestination(target, target.getCenterPoint(landing), 6, {toward: true, blocked: never, until: landing}), landing,
    "3 fields of 6");
  assert.deepEqual(forcedDestination(target, target.getCenterPoint(landing), 6, {toward: true, blocked: never}), {x: 1600, y: 1000},
    "without until it walks all 6 (a pull's source blocks its end)");
  const diagonal = {x: 1200, y: 1300};
  assert.deepEqual(forcedDestination(target, target.getCenterPoint(diagonal), 6, {toward: true, blocked: never, until: diagonal}), diagonal);
});

test("an aimed push (choose) moves only its aimed creature to options.pushTo, as forced movement; walls stop it; none without a landing", async () => {
  const run = async (options, {wallX=null}={}) => {
    const world = scene([["caster", 1000, 1000], ["failed", 1200, 1000], ["other", 1000, 1200]], {wallX});
    const moved = await resolvePush(world, {options, actionDefinition: {save: {ability: "might"}, push: {distance: 30, choose: "space"}},
      results: {saveResolution: {results: [failedSave("failed"), failedSave("other")]}}});
    return {world, moved: moved.map(token => token.id)};
  };
  const aimed = await run({pushTo: {tokenId: "failed", x: 1200, y: 1300}});
  assert.deepEqual(aimed.moved, ["failed"], "the other failed creature is not aimed, so it stays");
  assert.deepEqual(aimed.world.tokens.get("failed").updates, [{data: {x: 1200, y: 1300}, operation: {wildpath: {movementKind: "forced"}}}]);
  assert.deepEqual(aimed.world.tokens.get("other").updates, []);
  const walled = await run({pushTo: {tokenId: "failed", x: 1500, y: 1000}}, {wallX: 1390});
  assert.equal(walled.world.tokens.get("failed").x, 1300, "a wall stops it short of its landing");
  assert.deepEqual((await run({})).moved, [], "nobody moves without a landing");
});

test("a push with no save or attack moves its targets (Reel)", async () => {
  const world = scene([["roper", 1000, 1000], ["held", 1500, 1000]]);
  const moved = await resolvePush(world, {source: "roper", actionDefinition: {push: {distance: 30, toward: true}},
    targets: [{tokenId: "held"}]});
  assert.deepEqual(moved.map(token => token.id), ["held"]);
  assert.equal(world.tokens.get("held").x, 1100, "pulled until the roper's own space stops it");
});

test("outcomeTargets: with on and a save, the targets whose rolled save had that outcome; otherwise every completed target", () => {
  const state = {targets: [{tokenId: "a"}, {tokenId: "b"}, {tokenId: "c"}], results: {saveResolution: {results: [
    failedSave("a"), savedSave("b"),
    {ok: false, success: false, target: {tokenId: "c"}}]}}};
  const ids = targets => targets.map(target => target.tokenId);
  const save = {save: {ability: "dexterity"}};
  assert.deepEqual(ids(outcomeTargets(state, save, "failure")), ["a"], "a save not rolled is neither");
  assert.deepEqual(ids(outcomeTargets(state, save, "success")), ["b"]);
  assert.deepEqual(ids(outcomeTargets(state, save)), ["a", "b", "c"], "no on: every completed target");
  assert.deepEqual(ids(outcomeTargets(state, {}, "failure")), ["a", "b", "c"], "no save: nothing to gate on");
  // A push reads the same gate (failures by default), keeping its throw and its hits.
  assert.deepEqual(ids(pushedTargets(state, {...save, push: {distance: 10}})), ["a"]);
  assert.deepEqual(ids(pushedTargets(state, {...save, push: {distance: 10, on: "success"}})), ["b"]);
  assert.deepEqual(ids(pushedTargets(state, {...save, push: {distance: 10, choose: "space", thrown: true}})), ["a"], "a throw: its one target");
  assert.deepEqual(ids(pushedTargets({...state, results: {attackResolution: {hits: [{target: {tokenId: "c"}}]}}},
    {attack: {type: "melee"}, push: {distance: 10}})), ["c"], "an attack: its hits");
  // A target the save skipped (Unaffected, excluded) is written ok with success false, yet it failed nothing.
  const skipped = {...state, results: {saveResolution: {results: [...state.results.saveResolution.results,
    {ok: true, code: "TARGET_SKIPPED", success: false, target: {tokenId: "d"}}]}}};
  assert.deepEqual(ids(outcomeTargets(skipped, save, "failure")), ["a"], "a skipped target is neither");
  assert.deepEqual(ids(pushedTargets(skipped, {...save, push: {distance: 10}})), ["a"], "nor pushed");
  // ends.concentration reads the same gate; without the key, nobody.
  const ending = ends => ids(brokenConcentrationTargets({...skipped, actionDefinition: {...save, ends}}));
  assert.deepEqual(ending({concentration: true, on: "failure"}), ["a"]);
  assert.deepEqual(ending({concentration: true}), ["a", "b", "c"]);
  assert.deepEqual(ending({tags: ["curse"], on: "failure"}), []);
});

test("pushLanding: a free field on the Scene within the push's distance, within range with inRange, on the line with choose: line", () => {
  const world = scene([["caster", 1000, 1000], ["target", 1200, 1000], ["ogre", 1400, 1000]]);
  const [token, sourceToken] = [world.tokens.get("target"), world.tokens.get("caster")];
  const land = (point, push, definition={}) => pushLanding({token, sourceToken, point, push, definition});
  assert.deepEqual(land({x: 1250, y: 1650}, {distance: 30, choose: "space"}), {ok: true, position: {x: 1200, y: 1600}});
  assert.deepEqual(land({x: 1950, y: 1050}, {distance: 30, choose: "space"}), {ok: false, key: "WILDPATH.PUSH.OutOfRange"});
  assert.deepEqual(land({x: 1450, y: 1050}, {distance: 30, choose: "space"}), {ok: false, key: "WILDPATH.TELEPORT.Occupied"});
  assert.deepEqual(land({x: 1250, y: -50}, {distance: 30, choose: "space"}), {ok: false, key: "WILDPATH.TELEPORT.OffScene"});
  const range = {range: {type: "ranged", normal: {value: 20, unit: "ft"}}};
  assert.deepEqual(land({x: 1250, y: 1650}, {distance: 30, choose: "space", inRange: true}, range),
    {ok: false, key: "WILDPATH.PUSH.OutOfReach"}, "30 feet from the caster, beyond its 20-foot range");
  assert.equal(land({x: 1250, y: 1350}, {distance: 30, choose: "space", inRange: true}, range).ok, true, "within its range");
  assert.deepEqual(land({x: 1350, y: 1050}, {distance: 5, choose: "line"}), {ok: true, position: {x: 1300, y: 1000}}, "5 feet away");
  assert.deepEqual(land({x: 1150, y: 1050}, {distance: 5, choose: "line"}), {ok: true, position: {x: 1100, y: 1000}}, "5 feet toward");
  assert.deepEqual(land({x: 1250, y: 1150}, {distance: 5, choose: "line"}), {ok: false, key: "WILDPATH.PUSH.OffLine"}, "off the line");
  assert.deepEqual(land({x: 950, y: 1050}, {distance: 20, choose: "line"}), {ok: false, key: "WILDPATH.PUSH.OffLine"},
    "toward ends at the caster's space: the walk never reaches the far side");
  assert.deepEqual(pushLanding({token: null, sourceToken, point: {x: 0, y: 0}, push: {distance: 5, choose: "space"}, definition: {}}),
    {ok: false, key: "WILDPATH.PUSH.NoTarget"});
});

test("pushLanding refuses a landing its creature's walk could not reach: a creature or a wall on the straight way stops it first", async () => {
  // A free space past the ogre beside it was accepted, and the walk, stopped at once, moved nothing (the suspected
  // cause of a live 2026-11-14 report; the live Tokens' positions were not checked).
  const world = scene([["caster", 1000, 1000], ["target", 1200, 1000], ["ogre", 1300, 1000]], {wallX: 1190});
  const [token, sourceToken] = [world.tokens.get("target"), world.tokens.get("caster")];
  const land = (point, push={distance: 30, choose: "space"}) => pushLanding({token, sourceToken, point, push, definition: {}});
  assert.deepEqual(land({x: 1550, y: 1050}), {ok: false, key: "WILDPATH.PUSH.Blocked"}, "the ogre stands on the way");
  const moved = await resolvePush(world, {options: {pushTo: {tokenId: "target", x: 1500, y: 1000}},
    actionDefinition: {save: {ability: "might"}, push: {distance: 30, choose: "space"}},
    results: {saveResolution: {results: [failedSave("target")]}}});
  assert.deepEqual(moved, [], "which is why: its walk there moves it nowhere");
  assert.deepEqual(land({x: 1150, y: 1150}), {ok: false, key: "WILDPATH.PUSH.Blocked"}, "a wall on the way");
  assert.deepEqual(land({x: 1550, y: 1350}), {ok: true, position: {x: 1500, y: 1300}}, "a way around the ogre's space");
  assert.deepEqual(land({x: 1250, y: 1650}), {ok: true, position: {x: 1200, y: 1600}});
  assert.deepEqual(land({x: 1150, y: 1050}, {distance: 5, choose: "line"}), {ok: false, key: "WILDPATH.PUSH.Blocked"},
    "a line landing behind a wall");
});

test("a creature on another plane (planeOf) does not stop a push's walk nor its aimed landing; one on the pushed creature's plane does", async () => {
  const world = scene([["caster", 1000, 1000], ["target", 1100, 1000], ["ghost", 1200, 1000]]);
  world.tokens.get("ghost").actor = {statuses: new Set(["ethereal"])};
  const [token, sourceToken] = [world.tokens.get("target"), world.tokens.get("caster")];
  const land = point => pushLanding({token, sourceToken, point, push: {distance: 10, choose: "space"}, definition: {}});
  assert.deepEqual(land({x: 1250, y: 1050}), {ok: true, position: {x: 1200, y: 1000}}, "the landing and the walk agree on its space");
  assert.deepEqual(land({x: 1350, y: 1050}), {ok: true, position: {x: 1300, y: 1000}}, "nor is it on the way");
  await resolvePush(world, {actionDefinition: {attack: {type: "melee"}, push: {distance: 10}},
    results: {attackResolution: {hits: [{target: {tokenId: "target"}}]}}});
  assert.deepEqual(token.updates[0].data, {x: 1300, y: 1000}, "an unaimed push walks through it");
  token.actor = {statuses: new Set(["ethereal"])};
  Object.assign(token, {x: 1100, y: 1000});
  assert.deepEqual(land({x: 1350, y: 1050}), {ok: false, key: "WILDPATH.PUSH.Blocked"}, "an Ethereal creature stops another");
});

test("a reaction's aimed landing (input.pushTo, from its chooser's client) is checked before it moves anyone; a refused one moves nobody", async () => {
  const warned = [];
  const run = async pushTo => {
    const world = scene([["ranger", 1000, 1000], ["hit", 1100, 1000], ["ogre", 1100, 1300]]);
    const moved = await createFoundryForcedMovement({game, logger: {warn: (...args) => warned.push(args)},
      fromUuid: () => world.tokens.get("ranger")}).afterResolution({state: {source: {tokenRef: "ranger"}, input: {pushTo},
      actionDefinition: {save: {ability: "might"}, push: {distance: 15, choose: "space"}},
      results: {saveResolution: {results: [failedSave("hit")]}}}});
    return {world, moved: moved.map(token => token.id)};
  };
  const near = await run({tokenId: "hit", x: 1150, y: 1250});
  assert.deepEqual(near.moved, ["hit"]);
  assert.deepEqual(near.world.tokens.get("hit").updates[0].data, {x: 1100, y: 1200}, "snapped to its field");
  assert.deepEqual((await run({tokenId: "hit", x: 1150, y: 1350})).moved, [], "the ogre's field: refused");
  assert.deepEqual((await run({tokenId: "hit", x: 1650, y: 1050})).moved, [], "20 feet away: refused");
  assert.equal(warned.length, 2, "each refusal tells the GM");
  assert.deepEqual((await run({tokenId: "ogre", x: 1150, y: 1150})).moved, [], "a creature that did not fail is not moved");
});

test("an aimed push on a self-targeted Action moves its own creature (Gathered Swarm's move); walls stop it", async () => {
  const run = async (pushTo, {wallX=null}={}) => {
    const world = scene([["ranger", 1000, 1000]], {wallX});
    const moved = await resolvePush(world, {source: "ranger", input: {pushTo}, actionDefinition: {targeting: {type: "self"},
      push: {distance: 5, choose: "space"}}, targets: [{tokenId: "ranger"}]});
    return {world, moved: moved.map(token => token.id)};
  };
  const free = await run({tokenId: "ranger", x: 1050, y: 1150});
  assert.deepEqual(free.moved, ["ranger"]);
  assert.deepEqual(free.world.tokens.get("ranger").updates, [{data: {x: 1000, y: 1100}, operation: {wildpath: {movementKind: "forced"}}}]);
  assert.deepEqual((await run({tokenId: "ranger", x: 1150, y: 1050}, {wallX: 1090})).moved, [], "a wall on the way");
  assert.deepEqual((await run({tokenId: "ranger", x: 1150, y: 1550})).moved, [], "beyond its 5 feet");
});

test("a thrown landing (push.thrown): from its thrower, over creatures and walls, beside the creatures on an occupied one; seen needs sight", () => {
  const world = scene([["kraken", 1000, 1000], ["held", 1100, 1000], ["ally", 1600, 1000], ["flyer", 1600, 1300], ["wall", 1200, 1000]],
    {wallX: 1890});
  world.tokens.get("flyer").elevation = 30;
  const [token, sourceToken] = [world.tokens.get("held"), world.tokens.get("kraken")];
  const throws = {distance: 60, choose: "space", thrown: true};
  const land = (point, push=throws) => pushLanding({token, sourceToken, point, push, definition: {}});
  assert.deepEqual(land({x: 1550, y: 1150}), {ok: true, position: {x: 1500, y: 1100}, occupants: []}, "past the wall creature");
  const onAlly = land({x: 1650, y: 1050});
  assert.deepEqual([onAlly.ok, onAlly.position.x, onAlly.occupants.map(other => other.id)], [true, 1500, ["ally"]],
    "a free space beside the ally, on the side it came from");
  assert.deepEqual(land({x: 1650, y: 1350}), {ok: true, position: {x: 1600, y: 1300}, occupants: []}, "a flyer above is not where it lands");
  assert.deepEqual(land({x: 1450, y: 1050}, {distance: 15, choose: "space", thrown: true}), {ok: false, key: "WILDPATH.PUSH.OutOfRange"},
    "15 feet from the creature, but 20 from its thrower");
  assert.deepEqual(land({x: 1050, y: -50}), {ok: false, key: "WILDPATH.TELEPORT.OffScene"});
  assert.deepEqual(land({x: 1050, y: 1050}), {ok: false, key: "WILDPATH.TELEPORT.Occupied"}, "not onto its thrower");
  assert.equal(land({x: 1950, y: 1050}).ok, true, "behind a wall, unseen allowed");
  assert.deepEqual(land({x: 1950, y: 1050}, {...throws, seen: true}), {ok: false, key: "WILDPATH.PUSH.NotSeen"});
  assert.equal(land({x: 1550, y: 1150}, {...throws, seen: true}).ok, true);
  assert.deepEqual([land({x: 1650, y: 1050}, {...throws, teleport: true}), land({x: 1550, y: 1150}, {...throws, teleport: true}).ok],
    [{ok: false, key: "WILDPATH.TELEPORT.Occupied"}, true], "teleported: onto a free space only");
  assert.deepEqual(land({x: 1550, y: 1150}, {distance: 60, choose: "space"}), {ok: false, key: "WILDPATH.PUSH.Blocked"},
    "a walked aimed push is still stopped by the creature on the way");
});

test("a throw to a place its thrower sees: not into darkness or while Blinded, unless its senses reach there", () => {
  const world = scene([["kraken", 1000, 1000], ["held", 1100, 1000], ["ally", 1600, 1000]]);
  Object.assign(world, {tokenVision: true, lights: [{x: 1050, y: 1050, config: {bright: 10, dim: 20}}]});
  const [token, sourceToken] = [world.tokens.get("held"), world.tokens.get("kraken")];
  const by = (senses={}, statuses=[]) => { sourceToken.actor = {statuses: new Set(statuses), system: {senses}}; };
  const land = (x, more={}) => pushLanding({token, sourceToken, point: {x, y: 1050}, push: {distance: 60, choose: "space", thrown: true, seen: true, ...more}, definition: {}});
  by();
  assert.equal(land(1350).ok, true, "in the light");
  assert.deepEqual(land(1950), {ok: false, key: "WILDPATH.PUSH.NotSeen"}, "in the dark");
  assert.equal(land(1950, {seen: false}).ok, true, "a throw that asks for no sight");
  assert.equal(land(1650).ok, false, "nor beside a creature standing in the dark");
  token.light = {bright: 60, dim: 60};
  assert.equal(land(1950).ok, true, "the thrown one's torch lights it from where it is held");
  token.light = {bright: 20, dim: 20};
  assert.equal(land(1950).ok, false, "not from where it would land");
  by({darkvision: 60});
  assert.equal(land(1950).ok, true);
  by({darkvision: 30});
  assert.equal(land(1950).ok, false);
  by({}, ["blinded"]);
  assert.equal(land(1350).ok, false);
  by({blindsight: 60}, ["blinded"]);
  assert.equal(land(1950).ok, true);
});

test("a thrown creature is set down on its landing, on its Level's floor, whether or not it saved, without walking", async () => {
  const world = scene([["kraken", 1000, 1000], ["held", 1100, 1000], ["wall", 1200, 1000]]);
  world.levels = {get: id => (id === "deck" ? {elevation: {bottom: 10}} : undefined)};
  Object.assign(world.tokens.get("held"), {elevation: 40, level: "deck"});
  const moved = await createFoundryForcedMovement({game, fromUuid: () => world.tokens.get("kraken")}).afterResolution({
    options: {pushTo: {tokenId: "held", x: 1500, y: 1000}}, state: {source: {tokenRef: "kraken"}, targets: [{tokenId: "held"}],
      actionDefinition: {save: {ability: "agility"}, push: {distance: 60, choose: "space", thrown: true, seen: true}},
      results: {saveResolution: {results: [savedSave("held")]}}}});
  assert.deepEqual(moved.map(token => token.id), ["held"], "it saved and is thrown all the same");
  assert.deepEqual(world.tokens.get("held").updates, [{data: {x: 1500, y: 1000, elevation: 10}, operation: {movement: {held: {
    waypoints: [{x: 1500, y: 1000, elevation: 10, action: "blink"}], showRuler: false}}, wildpath: {movementKind: "forced"}}}],
    "one waypoint over the creature in the way, as forced movement");
});

test("a throw reaches from its thrower's space, not its centre: a Gargantuan kraken's 60 feet", () => {
  const world = scene([["kraken", 1000, 1000, 4], ["held", 1400, 1000]]);
  const land = throwOn(world);
  assert.equal(land({x: 2550, y: 1050}).ok, true, "60 feet from its edge (67.5 from its centre)");
  assert.deepEqual(land({x: 2650, y: 1050}), {ok: false, key: "WILDPATH.PUSH.OutOfRange"}, "65 feet from its edge");
});

test("a throw's landing counts only living creatures on its Level and plane; the space beside is one the throw reaches", () => {
  const world = scene([["kraken", 1000, 1000], ["held", 1100, 1000], ["upstairs", 1600, 1000], ["corpse", 1600, 1000],
    ["ghost", 1600, 1000], ["ally", 1600, 1300]], {wallX: 1590});
  Object.assign(world.tokens.get("upstairs"), {level: "upper"});
  world.tokens.get("corpse").actor = {statuses: new Set(["dead"])};
  world.tokens.get("ghost").actor = {statuses: new Set(["ethereal"])};
  const land = throwOn(world);
  assert.deepEqual(land({x: 1650, y: 1050}), {ok: true, position: {x: 1600, y: 1000}, occupants: []},
    "another Level's creature, a dead one and an ethereal one are not where it lands");
  // On the ally, its nearest field beside (x 1500) is behind the wall from the landing: the next nearest, on its side.
  const onAlly = land({x: 1650, y: 1350});
  assert.deepEqual([onAlly.ok, onAlly.position, onAlly.occupants.map(other => other.id)], [true, {x: 1600, y: 1200}, ["ally"]]);
  const far = scene([["kraken", 1000, 1000], ["held", 2100, 1000], ["ally", 1600, 1000]]);
  const reach = pushLanding({token: far.tokens.get("held"), sourceToken: far.tokens.get("kraken"), point: {x: 1650, y: 1050},
    push: {distance: 30, choose: "space", thrown: true}, definition: {}});
  assert.deepEqual(reach.position, {x: 1600, y: 900}, "beside, within 30 feet of the kraken (not the nearer far side, 35 feet away)");
});

test("stepOut moves a creature to the nearest free space beside an area's fields, as a Blink of its kind; with none it stays", async t => {
  // A wall down column 11, rows 9 to 11 (a field {x, y} is the offset {i: x, j: y}, i the row).
  const wall = [9, 10, 11].map(i => ({x: i, y: 11}));
  const world = scene([["caught", 1100, 1000], ["beside", 1000, 900]]);
  const caught = world.tokens.get("caught");
  const landing = await stepOut(caught, wall, "forced");
  assert.deepEqual(landing, {x: 1200, y: 900}, "beside it, not onto the creature there (9, 10) nor the wall (9, 11)");
  assert.deepEqual(caught.updates, [{data: {x: 1200, y: 900}, operation: {movement: {caught: {waypoints: [{x: 1200, y: 900,
    action: "blink"}], showRuler: false}}, wildpath: {movementKind: "forced"}}}]);
  // A wall down x = 1200 (column 12): the nearest space past it is behind a wall, so it steps along its own side.
  const walled = scene([["caught", 1100, 1000], ["beside", 1000, 900]], {wallX: 1200});
  assert.deepEqual(await stepOut(walled.tokens.get("caught"), wall, "forced"), {x: 1000, y: 1000}, "never through a wall");
  const warned = t.mock.method(console, "warn", () => {});
  const block = [9, 10, 11].flatMap(i => [10, 11, 12].map(j => ({x: i, y: j})));
  const boxed = scene([["boxed", 1100, 1000]]);
  assert.equal(await stepOut(boxed.tokens.get("boxed"), block, "forced"), null, "every space beside it is in the area");
  assert.deepEqual(boxed.tokens.get("boxed").updates, [], "it stays");
  assert.match(String(warned.mock.calls[0]?.arguments[0]), /WILDPATH\.NOTICE\.AreaNoRoom/, "and the GM is told");
  const outside = scene([["outside", 1500, 1000]]);
  assert.equal(await stepOut(outside.tokens.get("outside"), wall, "forced"), null, "a creature outside the fields stays");
  assert.deepEqual(outside.tokens.get("outside").updates, []);
  assert.equal(warned.mock.callCount(), 1, "with nothing to tell the GM");
});

test("a push held back or cut short by a barrier, and a creature moved out of an area, are told in chat; a hidden one is someone", async t => {
  const told = [];
  setGlobals(t, {ChatMessage: {create: async ({content}) => told.push(content)}, foundry: {utils: {escapeHTML: text => text}},
    game: {i18n: {localize: key => key.split(".").at(-1), format: (key, {name, feet=""}) => [key.split(".").at(-1), name, feet].join(" ").trim()}}});
  const shove = async (at, {distance=15, hidden=false, toward=false}={}) => {
    const world = scene([["caster", 1000, 1000], ["orc", at, 1000]], {wallX: 1300});
    Object.assign(world.tokens.get("orc"), {name: "Orc", hidden});
    await resolvePush(world, {actionDefinition: {push: {distance, toward}}, targets: [{tokenId: "orc"}]});
    return told.splice(0).join("");
  };
  assert.equal(await shove(1200), "<p>Held Orc</p>");
  assert.equal(await shove(1100), "<p>Short Orc 5</p>");
  assert.equal(await shove(1200, {hidden: true}), "<p>Held Someone</p>");
  assert.equal(await shove(1100, {distance: 5}), "", "all the way");
  assert.equal(await shove(1200, {toward: true}), "", "a pull ends against its puller");
  const caught = scene([["caught", 1100, 1000]]).tokens.get("caught");
  await stepOut(Object.assign(caught, {name: "Orc"}), [{x: 10, y: 11}], "forced");
  assert.deepEqual(told, ["<p>SteppedOut Orc</p>"]);
});

test("push.out steps each creature its push gates out of the Action's own area to the nearest free space, its caster too", async () => {
  // A fissure two fields wide: rows 8 to 12 of columns 10 and 11 (a field {x, y} is the offset {i: x, j: y}).
  const fissure = [8, 9, 10, 11, 12].flatMap(i => [10, 11].map(j => ({x: i, y: j})));
  const world = scene([["caster", 1000, 1000], ["saved", 1100, 900], ["failed", 1100, 1100], ["outside", 1500, 1000]]);
  const state = {source: {tokenRef: "caster"}, actionDefinition: {save: {ability: "agility"}, push: {out: true, on: "success"}},
    results: {saveResolution: {results: ["caster", "saved", "outside"].map(savedSave).concat(failedSave("failed"))}}};
  const pushes = createFoundryForcedMovement({game, fromUuid: () => world.tokens.get("caster")});
  const moved = await pushes.afterResolution({state, options: {persistentArea: {footprint: {fields: fissure}}}});
  assert.deepEqual(moved.map(token => token.id), ["saved", "caster"], "one that failed, and one outside it, stay");
  // Every field beside it past the near edge is 5 feet away; the first of those ties.
  assert.deepEqual(world.tokens.get("saved").updates, [{data: {x: 1200, y: 800}, operation: {movement: {saved: {waypoints: [{x: 1200,
    y: 800, action: "blink"}], showRuler: false}}, wildpath: {movementKind: "forced"}}}], "past its nearer edge, as forced movement");
  assert.deepEqual(world.tokens.get("caster").updates[0].data, {x: 900, y: 900}, "its caster out of its own area too, past the other edge");
  assert.deepEqual([world.tokens.get("failed").updates, world.tokens.get("outside").updates], [[], []]);
  const none = scene([["caster", 1000, 1000]]);
  assert.deepEqual(await createFoundryForcedMovement({game, fromUuid: () => none.tokens.get("caster")}).afterResolution({state}), [],
    "without an area of its own, nobody steps out");
  // Run by a lasting area's trigger (a fissure's save as it opens): out of that area (parentArea), as it stood.
  const again = scene([["caster", 1000, 1000], ["saved", 1100, 900], ["failed", 1100, 1100], ["outside", 1500, 1000]]);
  const parent = await createFoundryForcedMovement({game, fromUuid: () => again.tokens.get("caster")})
    .afterResolution({state, options: {parentArea: {regionId: "fissure", fields: fissure}}});
  assert.deepEqual([parent.map(token => token.id), again.tokens.get("saved").updates[0].data], [["saved", "caster"], {x: 1200, y: 800}]);
  // Several areas one use placed (persistence.count): out of each, the one its creature stands in being any of them.
  const split = scene([["caster", 1000, 1000], ["saved", 1100, 900], ["failed", 1100, 1100], ["outside", 1500, 1000]]);
  const several = await createFoundryForcedMovement({game, fromUuid: () => split.tokens.get("caster")}).afterResolution({state,
    options: {persistentArea: {footprint: {fields: fissure.filter(field => field.y === 10)}, more: [{fields: fissure.filter(field => field.y === 11)}]}}});
  assert.deepEqual([several.map(token => token.id), split.tokens.get("saved").updates[0].data], [["saved", "caster"], {x: 1200, y: 800}],
    "the saved creature in the second area steps out too");
});

test("a push stops at the edge of an area whose bars judge forced moves, as at a wall; one barring only voluntary moves lets it in", async () => {
  const shove = async (bars, fields=[[10, 13], [10, 14]], at=1100) => {
    const world = ward(scene([["caster", 1000, 1000], ["goblin", at, 1000]]), fields, bars);
    await resolvePush(world, {actionDefinition: {push: {distance: 25}}, targets: [{tokenId: "goblin"}]});
    return world.tokens.get("goblin").x;
  };
  assert.equal(await shove({moves: ["voluntary", "forced"]}), 1200, "stopped beside its edge");
  assert.equal(await shove({}), 1600, "voluntary moves only: pushed through");
  assert.equal(await shove({moves: ["forced"], way: "out"}, [[10, 13], [10, 14], [10, 15]], 1300), 1500, "way out: kept in");
  assert.equal(await shove({moves: ["forced"], who: {oneOf: {path: "actor.system.details.type", values: ["undead"]}}}), 1600,
    "a creature who leaves out");
});

test("an aimed push's walk and a throw are refused across the edge of an area barring forced moves; a throw beside avoids it", () => {
  const forced = {moves: ["forced"]};
  const walked = ward(scene([["caster", 1000, 1000], ["target", 1200, 1000]]), [[10, 14]], forced);
  const walk = point => pushLanding({token: walked.tokens.get("target"), sourceToken: walked.tokens.get("caster"), point,
    push: {distance: 30, choose: "space"}, definition: {}});
  assert.deepEqual(walk({x: 1550, y: 1050}), {ok: false, key: "WILDPATH.PUSH.Blocked"}, "its walk stops at the edge");
  assert.equal(walk({x: 1350, y: 1050}).ok, true, "up to the edge");
  const world = ward(scene([["kraken", 1000, 1000], ["held", 1100, 1000], ["ally", 1600, 1000]]), [[10, 15]], forced);
  const land = throwOn(world);
  assert.deepEqual(land({x: 1550, y: 1050}), {ok: false, key: "WILDPATH.TELEPORT.Barred"}, "thrown into it");
  assert.deepEqual(land({x: 1750, y: 1050}), {ok: true, position: {x: 1700, y: 1000}, occupants: []}, "past it: it flies over");
  const beside = land({x: 1650, y: 1050});
  assert.deepEqual([beside.ok, beside.occupants.map(other => other.id)], [true, ["ally"]]);
  assert.notDeepEqual(beside.position, {x: 1500, y: 1000}, "the space beside the ally is not the ward's");
  world.regions[0].flags.wildpath.area.persistence.bars = {};
  assert.deepEqual(land({x: 1550, y: 1050}).ok, true, "a ward barring voluntary moves only");
});

test("a hold's body (holds) does not stop a push's walk", async () => {
  const world = scene([["caster", 1000, 1000], ["target", 1100, 1000], ["net", 1200, 1000]]);
  const [token, sourceToken] = [world.tokens.get("target"), world.tokens.get("caster")];
  const push = () => resolvePush(world, {actionDefinition: {attack: {type: "melee"}, push: {distance: 10}},
    results: {attackResolution: {hits: [{target: {tokenId: "target"}}]}}});
  await push();
  assert.equal(token.updates.length, 0, "an unflagged Token stops it");
  world.tokens.get("net").flags = {wildpath: {holds: {effectUuid: "Actor.y.ActiveEffect.hold", tokenId: "y"}}};
  await push();
  assert.deepEqual(token.updates[0].data, {x: 1300, y: 1000});
});

test("a throw landing on a netted creature lands beside it with the creature, not its body, as an occupant", () => {
  const world = scene([["kraken", 1000, 1000], ["held", 1100, 1000], ["netted", 1600, 1300], ["net", 1600, 1300], ["alone", 1600, 1600]]);
  world.tokens.get("net").flags = {wildpath: {holds: {effectUuid: "Actor.netted.ActiveEffect.hold", tokenId: "netted"}}};
  world.tokens.get("alone").flags = {wildpath: {holds: {effectUuid: "Actor.moved.ActiveEffect.hold", tokenId: "moved"}}};
  const land = throwOn(world);
  assert.deepEqual(land({x: 1650, y: 1350}).occupants.map(other => other.id), ["netted"]);
  assert.deepEqual(land({x: 1650, y: 1650}), {ok: true, position: {x: 1600, y: 1600}, occupants: []},
    "a body its creature was moved away from holds no space");
});

test("a push from its area's centre, half as far on a success; a pull toward it; the lasting area's own when that ran it", async () => {
  // An area over the 4 fields around (1000, 1000); its caster is far off.
  const fields = [[9, 9], [9, 10], [10, 9], [10, 10]].map(([x, y]) => ({x, y, topology: "square"}));
  const push = async (spec, options, reduction={}) => {
    const world = scene([["caster", 100, 1000], ["failed", 1000, 1000], ["saved", 900, 900]]);
    await resolvePush(world, {options, actionDefinition: {save: {ability: "might"}, push: spec}, input: {pushReduction: reduction},
      results: {saveResolution: {results: [failedSave("failed"), savedSave("saved")]}}});
    return ["failed", "saved"].map(id => [world.tokens.get(id).x, world.tokens.get(id).y]);
  };
  const area = {areaFootprints: {footprints: [{fields}]}};
  assert.deepEqual(await push({distance: 10, from: "area", half: true}, area), [[1200, 1200], [800, 800]], "10 feet, and 5 on a success");
  assert.deepEqual(await push({distance: 15, from: "area", half: true}, area), [[1300, 1300], [800, 800]], "half of 15 is one whole field");
  assert.deepEqual(await push({distance: 10, from: "area"}, {parentArea: {fields}}), [[1200, 1200], [900, 900]]);
  assert.deepEqual(await push({distance: 5, from: "area"}, {}), [[1000, 1000], [900, 900]], "no area: nobody moves");
  const wide = {areaFootprints: {footprints: [{fields: [{x: 14, y: 10, topology: "square"}]}]}};
  assert.deepEqual((await push({distance: 10, from: "area", toward: true}, wide))[0], [1000, 1200], "a pull");
});

test("push.from and push.half are validated", () => {
  const ok = push => validateActionDefinition({schemaVersion: 1, id: "gust", label: "Gust", targeting: {type: "area"},
    area: {shape: "radial", size: {value: 10, unit: "ft"}}, save: {ability: "might", dc: {value: 12}}, push}).ok;
  assert.deepEqual([ok({distance: 10, from: "area", half: true}), ok({distance: 10, from: "sky"}), ok({distance: 10, half: true, on: "failure"}),
    ok({distance: 10, half: "yes"}), ok({out: true, half: true})], [true, false, false, false, false]);
});

test("push.self moves its user away from, or toward, the nearest creature it would have pushed; nobody else moves", async () => {
  const run = async (push, hits, definition={attack: {type: "melee"}}) => {
    const world = scene([["caster", 1000, 1000], ["east", 1200, 1000], ["far", 1000, 1900]]);
    const pushes = createFoundryForcedMovement({game, fromUuid: () => world.tokens.get("caster")});
    await pushes.afterResolution({state: {source: {tokenRef: "caster"}, actionDefinition: {...definition, push},
      results: {attackResolution: {hits: hits.map(tokenId => ({target: {tokenId}}))}}}});
    return world.tokens.map(token => token.updates.map(entry => entry.data));
  };
  assert.deepEqual(await run({distance: 10, self: true}, ["east", "far"]), [[{x: 800, y: 1000}], [], []], "from the nearer one");
  assert.deepEqual(await run({distance: 30, self: true, toward: true}, ["far"]), [[{x: 1000, y: 1600}], [], []]);
  assert.deepEqual(await run({distance: 30, self: true, toward: true}, ["east"]), [[{x: 1100, y: 1000}], [], []], "stopping beside it");
  assert.deepEqual(await run({distance: 10, self: true}, []), [[], [], []], "a miss moves nobody");
  const paths = push => validateActionDefinition({schemaVersion: 1, id: "action:recoil", label: "Recoil", attack: {type: "melee", statistic: "weapon"},
    targeting: {type: "single", required: true, count: 1}, push}).errors.map(error => error.path);
  assert.deepEqual([paths({distance: 10, self: true}), paths({distance: 10, self: "yes"}), paths({distance: 10, self: true, half: true}),
    paths({distance: 10, self: true, maxSize: "large"})], [[], ["push.self"], ["push.half"], ["push.maxSize"]]);
  assert.deepEqual(paths({self: true, out: true}), []);
});

/** Runs `push` on `targets` (hit) of a scene, its authority Actions recorded and its dice given (`faces`). */
async function pushing(world, push, targets, {faces=[], options={}, state={}, apart=false}={}) {
  for ( const token of world.tokens ) token.actor ??= {uuid: `Actor.${token.id}`, statuses: new Set()};
  world.id = "scene";
  const ran = [];
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, wildpath: {requestRoll: async () => (faces.length
    ? {total: faces.shift(), raw: {foundryRoll: {}}} : null)}};
  const coordinator = {resolveAuthorityAction: async ({resolved, onComplete}) => {
    ran.push(resolved);
    onComplete({state: {status: "completed"}});
    return {ok: true};
  }};
  const previous = globalThis.foundry;
  globalThis.foundry = {...previous, utils: {...previous?.utils, randomID: () => "roll"}, dice: {...previous?.dice, Roll: {fromData: data => data}}};
  try {
    const moved = await createFoundryForcedMovement({game, coordinator, fromUuid: () => world.tokens.get("caster"),
      resolveAction: async ({intent, ...rest}) => ({ok: true, intent, ...rest})}).afterResolution({options, apart, state: {id: "r", source: {tokenRef: "caster"},
      actionDefinition: {attack: {type: "melee"}, push}, results: {attackResolution: {hits: targets.map(tokenId => ({target: {tokenId}}))}}, ...state}});
    return {moved: moved.map(token => token.id), ran};
  } finally { globalThis.foundry = previous; }
}
const slam = {expression: {type: "dice", number: 1, faces: 6}, damageType: "bludgeoning", per: 5};
const actionOf = resolved => resolved.action.system.definition;

test("push.impact: damage for each 5 feet left as a wall stops it, none when nothing does or at the Scene's edge", async () => {
  const world = scene([["caster", 1000, 1000], ["orc", 1100, 1000], ["free", 1000, 1100]], {wallX: 1290});
  const hit = await pushing(world, {distance: 20, impact: slam}, ["orc", "free"]);
  assert.equal(world.tokens.get("orc").x, 1200);
  assert.equal(hit.ran.length, 1, "only the one stopped");
  assert.deepEqual(actionOf(hit.ran[0]).damage.map(row => row.expression), [{type: "dice", number: 3, faces: 6}], "15 of its 20 feet left");
  const against = scene([["caster", 1100, 1000], ["orc", 1200, 1000]], {wallX: 1290});
  const still = await pushing(against, {distance: 10, impact: {...slam, expression: {type: "constant", value: 4}}}, ["orc"]);
  assert.deepEqual([still.moved, actionOf(still.ran[0]).damage[0].expression],
    [[], {type: "multiply", terms: [{type: "constant", value: 2}, {type: "constant", value: 4}]}], "against the wall already");
  const edge = scene([["caster", 100, 1000], ["orc", 0, 1000]]);
  assert.deepEqual((await pushing(edge, {distance: 10, impact: slam}, ["orc"])).ran, []);
  const {per: _per, ...once} = slam;
  const flat = scene([["caster", 1000, 1000], ["orc", 1100, 1000]], {wallX: 1290});
  assert.equal(actionOf((await pushing(flat, {distance: 20, impact: once}, ["orc"])).ran[0]).damage[0].expression.number, 1, "once without per");
});

test("push.impact.struck: the creature in the way is hurt too, on a failed save when it may save", async () => {
  const world = () => scene([["caster", 1000, 1000], ["orc", 1100, 1000], ["goblin", 1300, 1000]]);
  const both = await pushing(world(), {distance: 15, impact: {...slam, struck: true}}, ["orc"]);
  assert.equal(both.ran.length, 1);
  assert.deepEqual([actionOf(both.ran[0]).targeting.count, actionOf(both.ran[0]).damage[0].expression.number], [2, 2]);
  const save = {ability: "agility", dc: {value: 13}};
  const saved = await pushing(world(), {distance: 15, impact: {...slam, struck: {save}}}, ["orc"]);
  assert.deepEqual(saved.ran.map(entry => actionOf(entry).save?.ability ?? null), [null, "agility"]);
  assert.equal((await pushing(world(), {distance: 15, impact: slam}, ["orc"])).ran.length, 1, "the pushed one only");
  const open = scene([["caster", 1000, 1000], ["orc", 1100, 1000], ["goblin", 1240, 1000]]);
  Object.assign(open.grid, {type: 0, isSquare: false, isGridless: true});
  for ( const token of open.tokens ) Object.assign(token, {getSnappedPosition: p => p, getOccupiedGridSpaceOffsets: () => [],
    actor: {uuid: `Actor.${token.id}`, statuses: new Set(), system: {details: {size: "medium"}}}});
  const {ran: [hit]} = await pushing(open, {distance: 15, impact: {...slam, struck: true}}, ["orc"]);
  assert.deepEqual([open.tokens.get("orc").x, actionOf(hit).targeting.count, actionOf(hit).damage[0].expression.number], [1140, 2, 2],
    "without a grid: 2 of 15 feet walked, so 2 whole times 5 left");
});

test("push.impact: a die's bonus counts for each 5 feet too, and its Action carries the Triggers that led to it", async () => {
  const world = scene([["caster", 1000, 1000], ["orc", 1100, 1000]], {wallX: 1290});
  const bonus = {type: "context", path: "castLevel"};
  const plus = {...slam, expression: {...slam.expression, bonus: 2}};
  const {ran} = await pushing(world, {distance: 20, impact: plus}, ["orc"], {state: {triggerIdentities: ["shove:event:1"]}});
  assert.deepEqual([actionOf(ran[0]).damage[0].expression.number, actionOf(ran[0]).damage[0].expression.bonus], [3, 6]);
  // A "when you deal damage" Trigger that pushes never answers the impact its push brings (it would push again, for ever).
  assert.deepEqual(ran[0].options.triggerIdentities, ["shove:event:1"]);
  const against = scene([["caster", 1100, 1000], ["orc", 1200, 1000]], {wallX: 1290});
  const worked = await pushing(against, {distance: 10, impact: {...slam, expression: {...slam.expression, bonus}}}, ["orc"]);
  assert.deepEqual(actionOf(worked.ran[0]).damage[0].expression.bonus, {type: "multiply", terms: [{type: "constant", value: 2}, bonus]});
});

test("push.random: each creature its own rolled direction; an unrolled one stays", async () => {
  const world = scene([["caster", 1000, 1000], ["orc", 1100, 1000], ["goblin", 1500, 1500], ["imp", 2000, 2000]]);
  const {moved} = await pushing(world, {distance: 10, random: true}, ["orc", "goblin", "imp"], {faces: [1, 6]});
  // The farthest goes first.
  assert.deepEqual([moved, ["imp", "goblin", "orc"].map(id => [world.tokens.get(id).x, world.tokens.get(id).y])],
    [["imp", "goblin"], [[2000, 1800], [1300, 1700], [1100, 1000]]], "up, then down and left");
});

test("push from nearest: straight away from the closest part of a wall, not from its middle", async () => {
  const fields = Array.from({length: 11}, (_, x) => ({x: 10, y: x + 5}));
  const options = {parentArea: {fields}};
  const world = scene([["caster", 0, 0], ["orc", 600, 1100]]);
  await pushing(world, {distance: 10, from: "nearest"}, ["orc"], {options});
  assert.deepEqual([world.tokens.get("orc").x, world.tokens.get("orc").y], [600, 1300]);
  const wide = scene([["caster", 0, 0], ["ogre", 600, 800, 2]]);
  await pushing(wide, {distance: 5, from: "nearest"}, ["ogre"], {options});
  assert.deepEqual([wide.tokens.get("ogre").x, wide.tokens.get("ogre").y], [600, 700], "a Large one faces two fields of it: between them");
});

test("push from line: every creature goes the way the Line runs, wherever it stands across it (Gust of Wind)", async () => {
  // East, two lanes (`{x: row, y: column}`); the caster's row is 10 and the orc's the one above.
  const line = {topology: "square", direction: {x: 0, y: 1}, fields: [{x: 9, y: 11}, {x: 10, y: 11}]};
  for ( const options of [{areaFootprints: {footprints: [line]}}, {parentArea: line}] ) {
    const world = scene([["caster", 1000, 1000], ["orc", 1100, 900]]);
    await pushing(world, {distance: 15, from: "line"}, ["orc"], {options});
    assert.deepEqual([world.tokens.get("orc").x, world.tokens.get("orc").y], [1400, 900]);
  }
  const {direction: _direction, ...round} = line;
  const world = scene([["caster", 1000, 1000], ["orc", 1100, 900]]);
  assert.deepEqual((await pushing(world, {distance: 15, from: "line"}, ["orc"], {options: {parentArea: round}})).moved, [], "an area with no way moves nobody");
});

test("a throw with on: only who failed is set down, on a free space near its user", async () => {
  const push = {distance: 10, choose: "space", thrown: true, on: "failure"};
  const world = scene([["caster", 1000, 1000], ["orc", 1800, 1000], ["ally", 1000, 1100]]);
  const definition = {save: {ability: "might"}, push};
  const run = success => pushing(world, push, [], {options: {pushTo: {tokenId: "orc", x: 1100, y: 1000}}, state: {actionDefinition: definition,
    results: {saveResolution: {results: [{ok: true, success, target: {tokenId: "orc"}}]}}}});
  assert.deepEqual((await run(true)).moved, []);
  assert.deepEqual([(await run(false)).moved, world.tokens.get("orc").x], [["orc"], 1100]);
  const land = point => pushLanding({token: world.tokens.get("orc"), sourceToken: world.tokens.get("caster"), point, push, definition: {}});
  assert.equal(land({x: 1050, y: 1150}).ok, false, "an occupied space is refused, not shared");
  assert.equal(land({x: 1150, y: 1150}).ok, true);
  const valid = extra => validateActionDefinition({schemaVersion: 1, id: "action:x", label: "X", costs: {allOf: []},
    targeting: {type: "single", count: 1}, save: {ability: "might", dc: {value: 12}}, ...extra});
  assert.equal(valid({push}).ok, true);
  const paths = bad => valid({push: bad}).errors?.map(entry => entry.path);
  assert.deepEqual(paths({distance: 5, random: true, toward: true}), ["push.toward"]);
  assert.deepEqual(paths({distance: 5, from: "edge"}), ["push.from"]);
  assert.deepEqual(paths({distance: 5, toward: true, impact: slam}), ["push.impact"]);
  assert.deepEqual(paths({distance: 5, impact: {damageType: "cold", per: 0, struck: {save: {}}}}),
    ["push.impact.expression", "push.impact.per", "push.impact.struck"]);
  assert.equal(valid({push: {distance: 5, impact: {...slam, struck: true}}}).ok, true);
  const struckBy = dc => paths({distance: 5, impact: {...slam, struck: {save: {ability: "agility", dc}}}}) ?? [];
  assert.deepEqual([struckBy({value: 13}), struckBy(13), struckBy({})], [[], [], ["push.impact.struck"]]);
  assert.deepEqual(struckBy({valueExpression: {type: "nope"}}), ["push.impact.struck.save.dc.valueExpression"]);
});

test("push.distanceExpression: the feet worked out for its user (5 feet plus five times its spellcasting modifier), distance when unreadable", async () => {
  const fivePlus = mod => ({type: "add", terms: [{type: "constant", value: 5}, {type: "multiply", terms: [{type: "constant", value: 5}, mod]}]});
  const push = async (spec, input={}) => {
    const world = scene([["caster", 1000, 1000], ["failed", 1100, 1000]]);
    await resolvePush(world, {actionDefinition: {save: {ability: "might"}, push: spec}, input,
      results: {saveResolution: {results: [failedSave("failed")]}}});
    return world.tokens.get("failed").x;
  };
  assert.equal(await push({distance: 5, distanceExpression: fivePlus({type: "spellcasting-modifier"})},
    {actorSystem: {spellcasting: {modifier: 4}}}), 1600, "a modifier of 4: 25 feet, five fields");
  // A summon's: its summoner's modifier written in as it appears (withSummonNumbers fills summon.mod).
  const summoned = {distance: 5, distanceExpression: fivePlus({type: "context", path: "summon.mod"})};
  assert.equal(await push(fillContextPaths(summoned, {"summon.mod": 4})), 1600);
  assert.equal(await push(summoned), 1200, "not written in: its distance, 5 feet");
  assert.equal(pushDistance({distance: 5, distanceExpression: fivePlus({type: "constant", value: -2})}), 0, "never below 0");
  assert.equal(pushDistance({distance: 10}), 10, "without one, its distance");
});

test("push.distanceExpression is a ValueExpression on a straight push only", () => {
  const definition = {schemaVersion: 1, id: "action:shove", label: "Shove", costs: {allOf: []}, targeting: {type: "single", count: 1},
    save: {ability: "might", dc: {value: 15}}};
  const expression = {type: "add", terms: [{type: "constant", value: 5}, {type: "spellcasting-modifier"}]};
  assert.equal(validateActionDefinition({...definition, push: {distance: 5, distanceExpression: expression}}).ok, true);
  const paths = push => validateActionDefinition({...definition, push}).errors.map(error => error.path);
  assert.deepEqual(paths({distance: 5, distanceExpression: {type: "nonsense"}}), ["push.distanceExpression"]);
  assert.deepEqual(paths({distance: 5, distanceExpression: expression, choose: "space"}), ["push.distanceExpression"]);
  assert.deepEqual(paths({distanceExpression: expression}), ["push.distance"], "its distance stays the fallback");
});

test("a push, its landing and a step out read the walls of each moved creature's own Level", async t => {
  // A wall upstairs only, at x = 1390; one creature on each floor, 5 feet apart from it.
  const world = scene([["caster", 1000, 1000], ["below", 1200, 1000], ["above", 1200, 1200]], {wallX: 1390});
  world.levels = new Map([["ground", {id: "ground"}], ["upper", {id: "upper"}]]);
  world.walls[0].levels = ["upper"];
  const token = id => world.tokens.get(id);
  Object.assign(token("caster"), {level: "ground"});
  Object.assign(token("below"), {level: "ground"});
  Object.assign(token("above"), {level: "upper"});
  const land = id => pushLanding({token: token(id), sourceToken: token("caster"), point: {x: 1450, y: token(id).y + 50},
    push: {distance: 10, choose: "space"}, definition: {}});
  assert.equal(land("below").ok, true);
  assert.equal(land("above").ok, false, "its own floor's wall");
  const seen = () => pushLanding({token: token("above"), sourceToken: token("caster"), point: {x: 1450, y: 1050},
    push: {distance: 60, thrown: true, seen: true}, definition: {}}).ok;
  assert.equal(seen(), true, "sight is its thrower's, whose floor has no wall there");
  token("caster").level = "upper";
  assert.equal(seen(), false);
  token("caster").level = "ground";
  const pushes = createFoundryForcedMovement({game, fromUuid: () => token("caster")});
  await pushes.afterResolution({state: {source: {tokenRef: "caster"}, actionDefinition: {save: {ability: "fortitude"}, push: {distance: 15}},
    results: {saveResolution: {results: ["below", "above"].map(failedSave)}}}});
  assert.equal(token("below").x, 1500, "past where the wall stands upstairs");
  assert.equal(token("above").x, 1300, "stopped by it");
  const stepped = async level => {
    Object.assign(token("above"), {x: 1300, y: 1000, level});
    // Fields {x: row, y: column}: all around it but the one past the wall.
    const fields = [9, 10, 11].flatMap(x => [12, 13, 14].map(y => ({x, y}))).filter(({x, y}) => (x !== 10) || (y !== 14));
    return stepOut(token("above"), fields, "forced");
  };
  setGlobals(t, {ui: {notifications: {warn() {}, info() {}}}});
  assert.equal(await stepped("upper"), null);
  assert.deepEqual(await stepped("ground"), {x: 1400, y: 1000});
});

test("on 10-foot squares a 5-foot push still goes one square, aimed too (Q168); a halved one below 5 feet goes none", async () => {
  const on = distance => {
    const world = scene([["caster", 1000, 1000], ["foe", 1100, 1000]]);
    Object.assign(world.grid, {distance, measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 100 * distance})});
    return world;
  };
  const pushed = async (push, success=false, distance=10) => {
    const world = on(distance);
    await resolvePush(world, {actionDefinition: {save: {ability: "fortitude"}, push},
      results: {saveResolution: {results: [(success ? savedSave : failedSave)("foe")]}}});
    return (world.tokens.get("foe").x - 1100) / 100;
  };
  assert.deepEqual([await pushed({distance: 5}), await pushed({distance: 10}), await pushed({distance: 15}), await pushed({distance: 20})], [1, 1, 1, 2]);
  assert.equal(await pushed({distance: 5, half: true}, true), 0, "half of 5 feet");
  assert.equal(await pushed({distance: 5, half: true}, true, 5), 0, "on 5-foot squares too");
  const world = on(10);
  const land = x => pushLanding({token: world.tokens.get("foe"), sourceToken: world.tokens.get("caster"), point: {x, y: 1050},
    push: {distance: 5, choose: "space"}, definition: {}}).ok;
  assert.deepEqual([land(1250), land(1350)], [true, false]);
});

test("push.impact on 10-foot squares counts the feet pushed, not the whole square a short push goes", async () => {
  const world = scene([["caster", 1100, 1000], ["orc", 1200, 1000]], {wallX: 1290});
  world.grid.distance = 10;
  const {ran} = await pushing(world, {distance: 5, impact: slam}, ["orc"]);
  assert.equal(actionOf(ran[0]).damage[0].expression.number, 1);
});

test("a push goes as far as its creature's save says: success, failedBy, else its distance", async () => {
  const push = {distance: 10, success: 5, failedBy: {by: 5, distance: 20}};
  const moved = async (entries, spec=push) => {
    const world = scene([["caster", 1000, 1000], ["orc", 1100, 1000], ["elf", 900, 1000], ["ogre", 1000, 1100]]);
    await resolvePush(world, {actionDefinition: {save: {ability: "might"}, push: spec}, results: {saveResolution: {results: entries}}});
    return ["orc", "elf", "ogre"].map(id => { const {x, y} = world.tokens.get(id); return Math.max(Math.abs(x - 1000), Math.abs(y - 1000)) / 20; });
  };
  const rolls = [{...failedSave("orc"), margin: -4}, {...savedSave("elf"), margin: 2}, {...failedSave("ogre"), margin: -5}];
  assert.deepEqual(await moved(rolls), [15, 10, 25], "5 feet from the start each");
  assert.deepEqual(await moved(rolls, {success: 5}), [5, 10, 5], "only the one that saved");
  const ok = (spec, save={ability: "might", dc: {value: 12}}) => validateActionDefinition({schemaVersion: 1, id: "a", label: "A", save,
    targeting: {type: "single", required: true, count: 1}, push: spec}).ok;
  assert.deepEqual([push, {success: 5}, {up: 10}, {distance: 5, success: 0}, {distance: 5, success: 5, half: true}, {distance: 5, failedBy: {by: 5}},
    {out: true, up: 5}, {distance: 5, self: true, success: 5}, {distance: 5, choose: "space", up: 5}, {}].map(spec => ok(spec)),
  [true, true, true, false, false, false, false, false, false, false]);
});

test("push.up lifts its creature after the push, and one that can't fly falls from there", async () => {
  const world = scene([["caster", 1000, 1000], ["orc", 1100, 1000], ["bat", 1000, 1100], ["elf", 900, 1000]]);
  for ( const token of world.tokens ) token.actor = {uuid: token.id, statuses: new Set(), getGrantedMovement: () => ((token.id === "bat") ? [{mode: "fly"}] : [])};
  const fallen = [];
  await createFoundryForcedMovement({game, fromUuid: () => world.tokens.get("caster"), fall: async (_actor, token) => fallen.push([token.id, token.elevation])})
    .afterResolution({state: {source: {tokenRef: "caster"}, actionDefinition: {save: {ability: "might"}, push: {distance: 5, success: 5, up: 20}},
      results: {saveResolution: {results: [failedSave("orc"), failedSave("bat"), savedSave("elf")]}}}});
  const at = id => { const {x, y, elevation=0} = world.tokens.get(id); return [x, y, elevation]; };
  assert.deepEqual([at("orc"), at("bat"), at("elf")], [[1200, 1000, 20], [1000, 1200, 20], [800, 1000, 0]]);
  assert.deepEqual(fallen, [["orc", 20]]);
  world.tokens.get("orc").flags = {wildpath: {mount: "bat"}};
  await createFoundryForcedMovement({game, fromUuid: () => world.tokens.get("caster"), fall: async (_actor, token) => fallen.push([token.id, token.elevation])})
    .afterResolution({state: {source: {tokenRef: "caster"}, actionDefinition: {save: {ability: "might"}, push: {up: 10}},
      results: {saveResolution: {results: [failedSave("orc")]}}}});
  assert.deepEqual([at("orc")[2], fallen.length], [20, 1], "a rider goes up only with its mount: fall would leave it in the air");
});

test("a creature pushed off the deck of a vehicle in the air falls; one still on it, or that flies, does not", async () => {
  const world = scene([["ship", 1000, 1000, 3], ["caster", 1100, 1100], ["edge", 1200, 1100], ["bat", 1200, 1000], ["mate", 1000, 1200], ["inner", 1100, 1200]]);
  for ( const token of world.tokens ) Object.assign(token, {elevation: 40, getCompleteMovementPath: path => path, actor: {uuid: token.id,
    type: (token.id === "ship") ? "vehicle" : "npc", getGrantedMovement: () => ((token.id === "bat") ? [{mode: "fly"}] : [])}});
  const fallen = [];
  for ( const [source, target] of [["caster", "edge"], ["caster", "bat"], ["mate", "inner"]] ) {
    await createFoundryForcedMovement({game, fromUuid: () => world.tokens.get(source), fall: async (_actor, token) => fallen.push(token.id)})
      .afterResolution({state: {source: {tokenRef: source}, actionDefinition: {save: {ability: "might"}, push: {distance: 5}},
        results: {saveResolution: {results: [failedSave(target)]}}}});
  }
  assert.deepEqual(["edge", "bat", "inner"].map(id => [world.tokens.get(id).x, world.tokens.get(id).y]), [[1300, 1100], [1300, 900], [1200, 1200]]);
  assert.deepEqual(fallen, ["edge"]);
});

test("push.up waits for the whole push and lifts in one update, though a fight returns a move at its first field (live, 1.0)", async () => {
  const world = scene([["caster", 1000, 1000], ["orc", 1100, 1000]]);
  const orc = world.tokens.get("orc");
  orc.actor = {uuid: "orc", statuses: new Set(), getGrantedMovement: () => []};
  orc.getCompleteMovementPath = ([from, to]) => Array.from({length: ((to.x - from.x) / 100) + 1}, (_, n) => ({x: from.x + (n * 100), y: from.y, action: "walk"}));
  // As the reaction checkpoints split it: a walked move stands at its first field when its update returns, a Blink at its end.
  orc.update = async (data, operation) => {
    const step = (key, size) => ((data[key] == null) || operation.movement) ? {} : {[key]: (orc[key] ?? 0) + Math.min(size, data[key] - (orc[key] ?? 0))};
    Object.assign(orc, data, step("x", 100), step("elevation", 5));
  };
  const fallen = [];
  await createFoundryForcedMovement({game, fromUuid: () => world.tokens.get("caster"), fall: async (_actor, token) => fallen.push(token.elevation)})
    .afterResolution({state: {source: {tokenRef: "caster"}, actionDefinition: {save: {ability: "might"}, push: {distance: 15, up: 20}},
      results: {saveResolution: {results: [failedSave("orc")]}}}});
  assert.deepEqual([orc.x, orc.y, orc.elevation, fallen], [1400, 1000, 20, [20]]);
});

test("push.impact.effects reach those it hurts, one that saves only on a failure, with damage or alone", async () => {
  const prone = {id: "down", type: "condition", conditionId: "prone"};
  const save = {ability: "agility", dc: {value: 13}};
  const world = () => scene([["caster", 1000, 1000], ["orc", 1100, 1000], ["goblin", 1300, 1000]]);
  const {ran} = await pushing(world(), {distance: 15, impact: {effects: [prone], struck: {save}}}, ["orc"]);
  assert.deepEqual(ran.map(entry => [actionOf(entry).damage, actionOf(entry).effects]), [[undefined, [prone]], [undefined, [{...prone, saveOutcomePolicy: "failure"}]]]);
  assert.ok(ran.every(entry => validateActionDefinition(actionOf(entry)).ok));
  const paths = impact => validateActionDefinition({schemaVersion: 1, id: "a", label: "A", targeting: {type: "single", required: true, count: 1},
    push: {distance: 5, impact}}).errors.map(error => error.path);
  assert.deepEqual([paths({effects: [prone]}), paths({...slam, effects: [prone]}), paths({effects: []}), paths({effects: "prone"}).includes("push.impact.effects")],
    [[], [], ["push.impact.effects", "push.impact.expression", "push.impact.damageType"], true]);
});

test("a push that steps its user out moves it off the creature it landed on, to the nearest free space", async () => {
  const world = scene([["caster", 1000, 1000], ["under", 1000, 1000], ["beside", 1100, 1000]]);
  await resolvePush(world, {actionDefinition: {push: {self: true, out: true}}, targets: [{tokenId: "under"}]});
  const {x, y} = world.tokens.get("caster");
  assert.equal(Math.max(Math.abs(x - 1000), Math.abs(y - 1000)), 100, `one field aside, at ${x},${y}`);
  assert.notDeepEqual([x, y], [1100, 1000], "not on the creature beside it");
  assert.deepEqual(world.tokens.get("under").updates, []);
});
