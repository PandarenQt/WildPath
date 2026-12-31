import {test} from "node:test";
import assert from "node:assert/strict";
import {creatureOccupancyPolicy, creatureSpaceTerrainPolicy, sharingSpace} from "../module/adapters/foundry-v14-occupancy.mjs";
import {evaluateMovementPath} from "../module/helpers/movement-paths.mjs";
import {movementMessage} from "../module/helpers/refusal-messages.mjs";
import {tokenGridUnitsForSize} from "./fixtures/foundry-grids.mjs";

/**
 * A 100-px, 5-ft square Scene: the mover at square 0 of row 0, each other creature at its own square of that row.
 * `others` are [id, x, {size, disposition, modifiers, statuses, elevation, level}].
 */
function world({size="medium", modifiers=[], elevation=0, others=[]}={}) {
  const scene = {grid: {type: 1, size: 100, distance: 5}, dimensions: {size: 100, distance: 5}, tokens: []};
  const token = (id, x, {size="medium", disposition=-1, modifiers=[], statuses=[], elevation=0, level="ground"}={}) => ({id,
    x: x * 100, y: 0, width: tokenGridUnitsForSize(size), height: tokenGridUnitsForSize(size), elevation, level, disposition, parent: scene, actor: {system: {traits: {size}}, statuses: new Set(statuses),
      getStatistic: ([domain]) => ({totalModifier: modifiers.includes(domain) ? 1 : 0})}});
  scene.tokens.push(token("mover", 0, {size, disposition: 1, modifiers, elevation}), ...others.map(([id, x, options]) => token(id, x, options)));
  return scene.tokens[0];
}

/** Whether a walk from square 0 to square `to` along row 0 is allowed, and what it costs. */
function walk(mover, to, {occupancy=creatureOccupancyPolicy(mover), stepCost=null}={}) {
  const anchors = Array.from({length: to + 1}, (_, x) => ({x, y: 0}));
  const result = evaluateMovementPath({anchors}, {gridDistance: 5, occupancyPolicy: occupancy, stepCostPolicy: stepCost});
  return {ok: result.valid, cost: result.routeCost.amount, reason: result.failures[0]?.reason ?? null};
}

test("a creature moves through an ally's space but not through a hostile one of its own size", () => {
  assert.equal(walk(world({others: [["ally", 1, {disposition: 1}]]}), 2).ok, true, "an ally");
  assert.equal(walk(world({others: [["neutral", 1, {disposition: 0}]]}), 2).ok, true, "neutral is not hostile");
  const blocked = walk(world({others: [["orc", 1]]}), 2);
  assert.deepEqual([blocked.ok, /blocked/.test(blocked.reason)], [false, true], "a hostile creature of its size");
  assert.equal(walk(world({others: [["orc", 3]]}), 2).ok, true, "a hostile creature off its route");
});

test("through a hostile creature when it is Tiny, two sizes apart, or can't act", () => {
  assert.equal(walk(world({size: "tiny", others: [["orc", 1]]}), 2).ok, true, "a Tiny mover past a Medium one");
  assert.equal(walk(world({size: "tiny", others: [["kobold", 1, {size: "small"}]]}), 2).ok, false, "but not past a Small one");
  assert.equal(walk(world({others: [["rat", 1, {size: "tiny"}]]}), 2).ok, true, "a Tiny hostile creature");
  // A Large creature fills squares 1 and 2 (and row 1), a Huge one 1 to 3: the walk ends past them.
  assert.equal(walk(world({others: [["giant", 1, {size: "huge"}]]}), 4).ok, true, "two sizes larger");
  const ogre = walk(world({others: [["ogre", 1, {size: "large"}]]}), 3);
  assert.deepEqual([ogre.ok, /blocked/.test(ogre.reason)], [false, true], "one size larger");
  assert.equal(walk(world({size: "small", others: [["ogre", 1, {size: "large"}]]}), 3).ok, true, "Small past Large");
  assert.equal(walk(world({others: [["orc", 1, {statuses: ["stunned"]}]]}), 2).ok, true, "Incapacitated");
  assert.equal(creatureOccupancyPolicy(world({others: [["orc", 1, {statuses: ["dead"]}]]})), null, "a dead one is not in the way");
});

test("a creature on another plane is not in the way, nor in a space; one on the mover's plane is", () => {
  assert.equal(creatureOccupancyPolicy(world({others: [["ghost", 1, {statuses: ["ethereal"]}]]})), null, "an ethereal one");
  const mover = world({others: [["ghost", 1, {statuses: ["ethereal"]}]]});
  mover.actor.statuses.add("ethereal");
  assert.equal(walk(mover, 1).ok, false, "both ethereal: its space is taken");
});

test("no creature ends its move in another's space, ally or not", () => {
  const ending = walk(world({others: [["ally", 2, {disposition: 1}]]}), 2);
  assert.deepEqual([ending.ok, /occupied/.test(ending.reason)], [false, true]);
  assert.equal(walk(world({size: "tiny", others: [["orc", 2]]}), 2).ok, false, "even where it may pass");
  assert.equal(walk(world({others: [["ally", 2, {disposition: 1}]]}), 3).ok, true, "passing through it is fine");
});

test("a swarm shares spaces both ways; Incorporeal Movement and Halfling Nimbleness pass through but don't stop", () => {
  assert.equal(creatureOccupancyPolicy(world({modifiers: ["occupancy.share"], others: [["orc", 1]]})), null, "a swarm ends anywhere");
  assert.equal(walk(world({others: [["swarm", 1, {modifiers: ["occupancy.share"]}]]}), 1).ok, true, "into a swarm's space");
  const ghost = world({modifiers: ["occupancy.pass"], others: [["orc", 1], ["elf", 2]]});
  assert.deepEqual([walk(ghost, 3).ok, walk(ghost, 2).ok], [true, false]);
  const halfling = world({size: "small", modifiers: ["occupancy.pass.larger"], others: [["orc", 1], ["kobold", 3, {size: "small"}]]});
  assert.deepEqual([walk(halfling, 2).ok, walk(halfling, 4).ok], [true, false], "past the Medium orc, not the Small kobold");
});

test("occupancy.enter ends in any creature's space, one way; occupancy.enter.hostile in a hostile one's only", () => {
  const fire = world({modifiers: ["occupancy.enter"], others: [["orc", 1], ["ally", 2, {disposition: 1}]]});
  assert.equal(creatureOccupancyPolicy(fire), null, "Fire Form ends anywhere");
  // Others still may not end in its space: the orc moving onto the elemental is refused.
  const elemental = world({modifiers: ["occupancy.enter"], others: [["orc", 1, {disposition: 1}]]});
  const orc = elemental.parent.tokens[1];
  const ontoIt = evaluateMovementPath({anchors: [{x: 1, y: 0}, {x: 0, y: 0}]}, {gridDistance: 5, occupancyPolicy: creatureOccupancyPolicy(orc)});
  assert.deepEqual([ontoIt.valid, /occupied/.test(ontoIt.failures[0]?.reason)], [false, true], "one way, unlike occupancy.share");
  const water = (others) => world({modifiers: ["occupancy.enter.hostile"], others});
  assert.equal(walk(water([["orc", 2]]), 2).ok, true, "Water Form ends in a hostile creature's space");
  assert.equal(walk(water([["orc", 1]]), 2).ok, true, "and moves through one");
  const ally = walk(water([["ally", 2, {disposition: 1}]]), 2);
  assert.deepEqual([ally.ok, /occupied/.test(ally.reason)], [false, true], "but not in an ally's");
  assert.equal(walk(water([["neutral", 2, {disposition: 0}]]), 2).ok, false, "nor a neutral one's");
  assert.equal(walk(world({others: [["orc", 2]]}), 2).ok, false, "without it, no hostile space either");
});

test("with the optional rule, a creature's space is Difficult Terrain unless it is Tiny or an ally: twice the cost, not stacking", () => {
  const mover = world({others: [["neutral", 1, {disposition: 0}]]});
  assert.equal(creatureSpaceTerrainPolicy(mover, null), null, "off by default");
  assert.equal(walk(mover, 2, {stepCost: creatureSpaceTerrainPolicy(mover, null, {always: true})}).cost, 15);
  const allied = world({others: [["ally", 1, {disposition: 1}], ["rat", 2, {size: "tiny"}]]});
  assert.equal(walk(allied, 3, {stepCost: creatureSpaceTerrainPolicy(allied, null, {always: true})}).cost, 15, "an ally, a Tiny one");
  const terrain = ({toFootprint}) => ((toFootprint.fieldKeys[0] === "square:1,0") ? {amount: 10, source: "difficult-terrain"} : null);
  assert.equal(walk(mover, 2, {stepCost: creatureSpaceTerrainPolicy(mover, terrain, {always: true})}).cost, 15, "already Difficult Terrain");
  const ghost = world({modifiers: ["occupancy.pass", "occupancy.difficult"], others: [["orc", 1], ["ally", 2, {disposition: 1}]]});
  assert.equal(walk(ghost, 3, {stepCost: creatureSpaceTerrainPolicy(ghost, null)}).cost, 25, "Incorporeal Movement's own, allies too");
  const free = world({modifiers: ["terrain.ignore"], others: [["ally", 1, {disposition: 1}]]});
  assert.equal(creatureSpaceTerrainPolicy(free, null, {always: true}), null, "Freedom of Movement");
});

test("a creature above another, or on another Scene Level, is not in its way", () => {
  const flyer = world({elevation: 30, others: [["orc", 1]]});
  assert.deepEqual([walk(flyer, 2).ok, walk(flyer, 1).ok], [true, true], "passes over it and hovers above it");
  assert.equal(walk(flyer, 1, {occupancy: creatureOccupancyPolicy(flyer, {elevation: 0})}).ok, false, "but doesn't land in its space");
  assert.equal(walk(world({others: [["orc", 1, {elevation: 5}]]}), 2).ok, true, "under one 5 feet up, a cube above");
  assert.equal(walk(world({others: [["orc", 1, {elevation: 2}]]}), 2).ok, false, "not under one 2 feet up, still in its cube");
  assert.equal(walk(world({others: [["orc", 1, {level: "upper"}]]}), 1).ok, true, "another Scene Level");
  const neutral = world({elevation: 30, others: [["neutral", 1, {disposition: 0}]]});
  assert.equal(walk(neutral, 2, {stepCost: creatureSpaceTerrainPolicy(neutral, null, {always: true})}).cost, 10, "no Difficult Terrain over it");
});

test("a move refused for a creature's space says so, not just that something blocks it", () => {
  const game = {user: {isGM: false}, i18n: {localize: key => `loc:${key}`}};
  assert.equal(movementMessage({reason: "Movement is blocked by a hostile creature's space."}, game), "loc:WILDPATH.REFUSAL.CreatureInWay");
  assert.equal(movementMessage({reason: "Movement can't end in an occupied space."}, game), "loc:WILDPATH.REFUSAL.OccupiedSpace");
  assert.equal(movementMessage({reason: "Movement is blocked by a wall."}, game), "loc:WILDPATH.REFUSAL.Blocked");
  assert.equal(movementMessage({reason: "A ram stops in the first creature's space it enters."}, game), "loc:WILDPATH.REFUSAL.RamStops");
});

test("a ram (occupancy.ram) ends its move in the first creature's space it enters, hostile or not, and goes no further", () => {
  const sphere = (others) => world({size: "small", modifiers: ["occupancy.ram"], others});
  assert.equal(walk(sphere([["orc", 2]]), 2).ok, true, "into a hostile creature's space");
  assert.equal(walk(sphere([["ally", 2, {disposition: 1}]]), 2).ok, true, "into an ally's");
  const through = walk(sphere([["orc", 1]]), 3);
  assert.deepEqual([through.ok, /ram stops/.test(through.reason)], [false, true], "not on past it");
  assert.equal(walk(sphere([["ally", 1, {disposition: 1}]]), 3).ok, false, "not past an ally either, where others may pass");
  assert.equal(walk(sphere([["orc", 1, {statuses: ["dead"]}]]), 3).ok, true, "a dead one is no creature in its way");
  assert.equal(walk(world({size: "small", others: [["ally", 1, {disposition: 1}]]}), 3).ok, true, "a mover without it passes the ally");
  assert.equal(walk(world({size: "small", others: [["orc", 2]]}), 2).ok, false, "and does not end in the orc's space");
  const struck = sphere([["orc", 2], ["elf", 3], ["ghost", 0, {statuses: ["dead"]}], ["above", 0, {elevation: 10}]]);
  assert.deepEqual(sharingSpace(struck).map(token => token.id), [], "none where it stands but the dead and one above it");
  struck.x = 200;
  assert.deepEqual(sharingSpace(struck).map(token => token.id), ["orc"], "the creature whose space it ended in");
  // Already in a Large ogre's space (squares 0 and 1): it moves on within and out of it, and still stops at the next.
  const inOgre = sphere([["ogre", 0, {size: "large"}], ["orc", 3]]);
  assert.deepEqual([walk(inOgre, 2).ok, walk(inOgre, 3).ok, walk(inOgre, 4).ok], [true, true, false]);
  assert.equal(walk(sphere([["ogre", 0, {size: "large"}]]), 1).ok, true, "ending in another of its squares");
});

test("a door whose lock was opened is in no creature's way in its doorway", () => {
  const mover = world({others: [["door", 1]]});
  const lock = {open: false, doorway: true};
  mover.parent.tokens[1].actor.flags = {wildpath: {lock}};
  assert.equal(walk(mover, 1).ok, false, "locked");
  lock.open = true;
  assert.equal(creatureOccupancyPolicy(mover), null);
  lock.doorway = false;
  assert.equal(walk(mover, 1).ok, false, "an open chest still fills its space");
});

test("a hold's body (holds) is in no creature's way, nor in a space", () => {
  const mover = world({others: [["net", 1]]});
  mover.parent.tokens[1].flags = {wildpath: {holds: {effectUuid: "Actor.x.ActiveEffect.hold", tokenId: "x"}}};
  assert.equal(creatureOccupancyPolicy(mover), null);
  delete mover.parent.tokens[1].flags;
  assert.equal(walk(mover, 1).ok, false, "unflagged, a hostile Token's space");
});
