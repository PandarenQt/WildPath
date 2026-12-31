import {test} from "node:test";
import assert from "node:assert/strict";
import {COVER_BONUS, coverBetween, foundrySightCollision} from "../module/adapters/foundry-v14-cover.mjs";
import {createResolutionCardViewModel} from "../module/helpers/chat-card-view-model.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {actionCover, attackFacts} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {attackSight, coverFromFoes, tokenSees, placeContext, closeCombatContext, enemyNear} from "../module/adapters/foundry-v14-senses.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {FOUNDRY_GRID_TYPES, createFoundryV14TacticalGridAdapter} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {outlineWallData} from "../module/adapters/foundry-v14-walls.mjs";
import {withFloors} from "./fixtures/foundry-grids.mjs";

// A square grid of 100 px; walls are segments a line must cross to be blocked.
const scene = (walls=[], extra=[]) => {
  const s = {grid: {getVertices: ({i, j}) => [{x: j * 100, y: i * 100}, {x: j * 100 + 100, y: i * 100}, {x: j * 100 + 100, y: i * 100 + 100},
    {x: j * 100, y: i * 100 + 100}]}, tokens: []};
  s.walls = walls;
  s.tokens.push(...extra.map(([id, i, j]) => token(s, id, i, j)));
  return s;
};
const token = (parent, id, i, j) => ({id, parent, getOccupiedGridSpaceOffsets: () => [{i, j}]});
const cross = (p, q, r, s) => {
  const d = (q.x - p.x) * (s.y - r.y) - (q.y - p.y) * (s.x - r.x);
  if ( !d ) return false;
  const t = ((r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x)) / d;
  const u = ((r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x)) / d;
  return (t > 0) && (t < 1) && (u >= 0) && (u <= 1);
};
const collidesIn = s => (a, b) => s.walls.some(([r, q]) => cross(a, b, r, q));
const cover = (walls, extra=[]) => {
  const s = scene(walls, extra);
  const attacker = token(s, "attacker", 0, 0);
  const target = token(s, "target", 0, 4);
  s.tokens.push(attacker, target);
  return coverBetween({source: attacker, target, collides: collidesIn(s)});
};

test("cover from walls: none, Half (at most half the lines), Three-Quarters, Total", () => {
  assert.equal(cover([]), "none");
  // A low wall across the top half of the target's near side: half of the lines to its corners.
  assert.equal(cover([[{x: 350, y: -50}, {x: 350, y: 50}]]), "half");
  // Three of the four lines to each target corner blocked, whichever corner the attacker uses (an arrow slit).
  const s = scene();
  const attacker = token(s, "attacker", 0, 0);
  const slit = token(s, "target", 0, 4);
  s.tokens.push(attacker, slit);
  assert.equal(coverBetween({source: attacker, target: slit, collides: (_a, b) => !((b.x > 450) && (b.y > 50))}), "threeQuarters");
  assert.equal(cover([[{x: 350, y: -500}, {x: 350, y: 600}]]), "total");
  assert.deepEqual([COVER_BONUS.half, COVER_BONUS.threeQuarters], [2, 5]);
});

test("a corner with a clear view of a whole space ends the search", () => {
  const s = scene();
  const large = (id, j) => ({id, parent: s, getOccupiedGridSpaceOffsets: () => [0, 1].flatMap(i => [{i, j}, {i, j: j + 1}])});
  let lines = 0;
  const [attacker, target] = [large("attacker", 0), large("target", 4)];
  s.tokens.push(attacker, target);
  assert.equal(coverBetween({source: attacker, target, collides: () => { lines++; return false; }}), "none");
  assert.equal(lines, 4);
});

test("a creature between them gives Half cover; one beside the line does not", () => {
  assert.equal(cover([], [["ally", 0, 2]]), "half");
  assert.equal(cover([], [["bystander", 3, 2]]), "none");
});

test("a dead creature between them gives no cover; an unconscious one does", () => {
  const over = status => {
    const s = scene();
    const [source, target] = [token(s, "attacker", 0, 0), token(s, "target", 0, 4)];
    s.tokens.push(source, target, Object.assign(token(s, "body", 0, 2), {actor: {statuses: new Set([status])}}));
    return coverBetween({source, target, collides: collidesIn(s)});
  };
  assert.deepEqual([over("dead"), over("unconscious")], ["none", "half"]);
});

test("a creature upstairs, downstairs or flying overhead is not in the way; one at the height of the line is", () => {
  const between = (blocker, {attacker=0, target=0}={}) => {
    const s = scene();
    const at = (id, j, elevation) => Object.assign(token(s, id, 0, j), {elevation});
    const [source, aimed] = [at("attacker", 0, attacker), at("target", 4, target)];
    s.tokens.push(source, aimed, at("other", 2, blocker));
    return coverBetween({source, target: aimed, collides: collidesIn(s)});
  };
  assert.deepEqual([between(30), between(5), between(0), between(4)], ["none", "none", "half", "half"], "over two on the ground");
  assert.deepEqual([between(0, {attacker: 20, target: 20}), between(15, {attacker: 20, target: 20}), between(20, {attacker: 20, target: 20})],
    ["none", "none", "half"], "under two upstairs");
  assert.deepEqual([between(0, {target: 40}), between(20, {target: 40}), between(40, {target: 40})], ["none", "half", "none"], "halfway up to a flier");
  // From an area's point on the floor above, as from a creature.
  const s = scene();
  const [target, below] = [Object.assign(token(s, "target", 0, 4), {elevation: 20}), Object.assign(token(s, "below", 0, 2), {elevation: 0})];
  s.tokens.push(target, below);
  assert.equal(coverBetween({origin: {x: 50, y: 50, elevation: 20}, target, collides: collidesIn(s)}), "none");
  below.elevation = 20;
  assert.equal(coverBetween({origin: {x: 50, y: 50, elevation: 20}, target, collides: collidesIn(s)}), "half");
});

test("a creature beside a foe diagonal to the attacker gives it no cover, whichever side it stands on", () => {
  for ( const [i, j] of [[4, 4], [4, 6], [6, 4], [6, 6]] ) {
    for ( const beside of [[i, 5], [5, j]] ) {
      const s = scene([], [["other", ...beside]]);
      const [attacker, target] = [token(s, "attacker", 5, 5), token(s, "target", i, j)];
      s.tokens.push(attacker, target);
      assert.equal(coverBetween({source: attacker, target, collides: collidesIn(s)}), "none", `${i},${j} beside ${beside}`);
    }
  }
});

test("a creature on another plane than the target's gives no cover; one on its plane does", () => {
  const s = scene([], [["ghost", 0, 2]]);
  s.tokens[0].actor = {statuses: new Set(["ethereal"])};
  const [attacker, target] = [token(s, "attacker", 0, 0), token(s, "target", 0, 4)];
  s.tokens.push(attacker, target);
  assert.equal(coverBetween({source: attacker, target, collides: collidesIn(s)}), "none");
  target.actor = {statuses: new Set(["ethereal"])};
  assert.equal(coverBetween({source: attacker, target, collides: collidesIn(s)}), "half", "an ethereal target behind an ethereal creature");
});

test("an area measures cover from its point of origin", () => {
  const s = scene([[{x: 350, y: -500}, {x: 350, y: 600}]]);
  const target = token(s, "target", 0, 4);
  s.tokens.push(target);
  assert.equal(coverBetween({origin: {x: 50, y: 50}, target, collides: collidesIn(s)}), "total");
  assert.equal(coverBetween({origin: {x: 450, y: 250}, target, collides: collidesIn(s)}), "none", "from the same side");
});

test("the creature an area's origin is the centre of gives no cover; a creature between still does", () => {
  // A guardian at (0,2) carrying the area; the target at (0,4).
  const covered = extra => {
    const s = scene([], [["guardian", 0, 2], ...extra]);
    const target = token(s, "target", 0, 4);
    s.tokens.push(target);
    return coverBetween({origin: {x: 250, y: 50, tokenId: "guardian"}, target, collides: collidesIn(s)});
  };
  assert.equal(covered([]), "none");
  assert.equal(covered([["ally", 0, 3]]), "half");
});

test("a floor between two heights gives Total Cover, on either's Level; none through a hole, over a balcony's edge or on one floor", () => {
  const between = (floors, {from=[0, 0, "ground"], to=[4, 10, "upper"]}={}) => {
    const s = withFloors(scene(), floors);
    const at = (id, [j, elevation, level]) => Object.assign(token(s, id, 0, j), {elevation, level});
    const [source, target] = [at("attacker", from), at("target", to)];
    s.tokens.push(source, target);
    return coverBetween({source, target, collides: foundrySightCollision(s)});
  };
  assert.equal(between([{elevation: 10}]), "total");
  assert.equal(between([{elevation: 10}], {from: [4, 10, "upper"], to: [0, 0, "ground"]}), "total", "down through it");
  assert.deepEqual([between([{elevation: 10, levels: ["upper"]}]), between([{elevation: 10, levels: ["ground"]}]),
    between([{elevation: 10, levels: ["attic"]}])], ["total", "total", "none"], "a floor of either's Level, not of another");
  assert.equal(between([]), "none", "no floor drawn");
  assert.equal(between([{elevation: 10, hole: x => (x > 100) && (x < 500)}]), "none", "a stairwell between");
  // The floor starts under the target's own square: from below, its body shows over the edge.
  assert.equal(between([{elevation: 10, hole: x => x < 400}]), "none", "at the edge of a balcony");
  assert.equal(between([{elevation: 10, hole: x => x < 400}], {to: [8, 10, "upper"]}), "total", "back from the edge");
  assert.equal(between([{elevation: 10}], {from: [0, 10, "upper"]}), "none", "both upstairs");
});

test("the card shows each target's cover", () => {
  const orc = {name: "Orc", tokenId: "orc", uuid: "Actor.orc", actorRef: "Actor.orc"};
  const view = createResolutionCardViewModel({targets: [orc], outcomes: {cover: [{target: {...orc}, degree: "half"}]}});
  assert.equal(view.targets[0].cover.label, "WILDPATH.COVER.half");
});

test("a cover condition is its creature's cover wherever it stands, unless the walls give more", () => {
  const target = statuses => ({id: "t", parent: null, actor: {statuses: new Set(statuses)}});
  assert.equal(actionCover({definition: {}, sourceToken: {id: "s"}, targetToken: target(["coverTotal"])}), "total", "swallowed");
  assert.equal(actionCover({definition: {}, sourceToken: {id: "s"}, targetToken: target(["coverHalf"])}), "half");
  assert.equal(actionCover({definition: {}, sourceToken: {id: "s"}, targetToken: target([])}), "none");
  // The worm that swallowed it reaches it: the Total Cover it gave is against everything outside it.
  const worm = {uuid: "Actor.worm", id: "worm"};
  const swallowed = {id: "t", parent: null, actor: {statuses: new Set(["coverTotal"]), effects: [{statuses: new Set(["coverTotal"]),
    flags: {wildpath: {conditionEffect: {sourceRef: "Actor.worm"}}}}]}};
  assert.equal(actionCover({definition: {}, sourceToken: {id: "s", actor: worm}, targetToken: swallowed}), "none");
  assert.equal(actionCover({definition: {}, sourceToken: {id: "s", actor: {uuid: "Actor.other", id: "other"}}, targetToken: swallowed}), "total");
});

test("an attacker's rules may ignore cover: the Wand of the War Mage's spell attacks ignore Half Cover, nothing more", () => {
  const [rule] = srdItem("wand-of-the-war-mage-1-2-or-3-dmg1WandOfTheWar")
    .system.definition.enchant.effects[0].ruleElements.filter(entry => entry.id === "war-mage-cover");
  // The attacker's statistic: its rule counts when the Action's tags meet its predicate.
  const caster = {id: "s", actor: {getStatistic: (domain, {tags}) => ({totalModifier: ((domain === "cover.ignored")
    && evaluatePredicate(rule.predicate, {tags}).ok) ? rule.data.value : 0})}};
  const target = statuses => ({id: "t", parent: null, actor: {statuses: new Set(statuses)}});
  const bolt = {tags: ["spell"], attack: {type: "ranged"}};
  assert.deepEqual([actionCover({definition: bolt, sourceToken: caster, targetToken: target(["coverHalf"])}),
    actionCover({definition: bolt, sourceToken: caster, targetToken: target(["coverThreeQuarters"])}),
    actionCover({definition: {tags: ["spell"], save: {ability: "agility"}}, sourceToken: caster, targetToken: target(["coverHalf"])}),
    actionCover({definition: {attack: {type: "ranged"}}, sourceToken: caster, targetToken: target(["coverHalf"])})],
  ["none", "threeQuarters", "half", "half"], "a spell attack only; Three-Quarters Cover stays; a save and a weapon attack keep Half Cover");
});

test("Sharpshooter's ranged weapon attacks ignore Half and Three-Quarters Cover; its melee attacks don't", () => {
  const rule = {predicate: {tagsAll: ["weapon", "ranged"]}, data: {value: 2}};
  const archer = {id: "s", actor: {getStatistic: (domain, {tags}) => ({totalModifier: evaluatePredicate(rule.predicate, {tags}).ok ? 2 : 0})}};
  const target = statuses => ({id: "t", parent: null, actor: {statuses: new Set(statuses)}});
  const bow = {attack: {type: "ranged", statistic: "weapon"}};
  const sword = {attack: {type: "melee", statistic: "weapon"}};
  assert.deepEqual([actionCover({definition: bow, sourceToken: archer, targetToken: target(["coverThreeQuarters"])}),
    actionCover({definition: bow, sourceToken: archer, targetToken: target(["coverTotal"])}),
    actionCover({definition: sword, sourceToken: archer, targetToken: target(["coverHalf"])})], ["none", "total", "half"]);
});

test("the least cover a creature has from its foes: walls between each foe and it, never an ally, a dead or a GM-hidden foe", () => {
  // A wall document blocking sight between columns 0 and 1 (the hider stands at column 4, past it).
  const wall = {c: [350, -500, 350, 600], sight: 20};
  const world = (walls, others) => {
    const s = {grid: {size: 100, getVertices: ({i, j}) => [{x: j * 100, y: i * 100}, {x: j * 100 + 100, y: i * 100},
      {x: j * 100 + 100, y: i * 100 + 100}, {x: j * 100, y: i * 100 + 100}]}, tokenVision: false, walls, tokens: []};
    const placed = (id, i, j, disposition, extra={}) => ({id, parent: s, x: j * 100, y: i * 100, width: 1, height: 1, disposition,
      actor: {statuses: new Set(extra.statuses ?? [])}, hidden: extra.hidden ?? false, getOccupiedGridSpaceOffsets: () => [{i, j}]});
    const hider = placed("hider", 0, 4, 1);
    s.tokens.push(hider, ...others.map(([id, i, j, disposition, extra]) => placed(id, i, j, disposition, extra)));
    return hider;
  };
  assert.equal(coverFromFoes(world([], [["ally", 0, 0, 1]])), null, "no foe on the Scene");
  assert.equal(coverFromFoes(world([], [["foe", 0, 0, -1]])), "none");
  assert.equal(coverFromFoes(world([wall], [["foe", 0, 0, -1]])), "total");
  assert.equal(coverFromFoes(world([wall], [["foe", 0, 0, -1], ["flanker", 3, 4, -1]])), "none", "the foe that sees it best decides");
  assert.equal(coverFromFoes(world([wall], [["foe", 0, 0, -1], ["corpse", 3, 4, -1, {statuses: ["dead"]}], ["lurker", 3, 4, -1, {hidden: true}]])),
    "total", "a dead foe and one the GM hides are left out");
  // The cover condition it holds counts as an attack from each foe counts it (an arrow slit the GM marks); walls if better.
  const slit = world([], [["foe", 0, 0, -1]]);
  slit.actor.statuses.add("coverThreeQuarters");
  assert.equal(coverFromFoes(slit), "threeQuarters");
  const walledSlit = world([wall], [["foe", 0, 0, -1]]);
  walledSlit.actor.statuses.add("coverHalf");
  assert.equal(coverFromFoes(walledSlit), "total", "the walls' Total Cover beats a held Half");
  // 2024 Hide's place requirement reads it, and Heavily Obscured beside it.
  const hide = commonAction({}, "hide").system.definition.requires;
  const hides = hider => evaluatePredicate(hide, placeContext(hider)).ok;
  assert.deepEqual([hides(world([], [["foe", 0, 0, -1]])), hides(world([wall], [["foe", 0, 0, -1]])), hides(world([], [])), hides(slit)],
    [false, true, true, true]);
  const dark = world([], [["foe", 0, 0, -1]]);
  dark.parent.tokenVision = true;
  assert.deepEqual([placeContext(dark).obscured, hides(dark)], ["heavily", true], "in darkness");
});

test("a hold's body lying on its creature (holds) gives no cover, and its creature gives the body none", () => {
  // A Net over a creature at (0,2), between the attacker at (0,0) and the target at (0,4).
  const s = scene([], [["netted", 0, 2], ["net", 0, 2]]);
  const [netted, net] = s.tokens;
  const [attacker, target] = [token(s, "attacker", 0, 0), token(s, "target", 0, 4)];
  s.tokens.push(attacker, target);
  net.flags = {wildpath: {holds: {effectUuid: "Actor.netted.ActiveEffect.hold", tokenId: "netted"}}};
  s.tokens.splice(0, 1);
  assert.equal(coverBetween({source: attacker, target, collides: collidesIn(s)}), "none", "the body alone in the way");
  s.tokens.unshift(netted);
  assert.equal(coverBetween({source: attacker, target, collides: collidesIn(s)}), "half", "its creature still does");
  assert.equal(coverBetween({source: attacker, target: net, collides: collidesIn(s)}), "none", "attacking the Net on its creature");
  assert.equal(coverBetween({source: attacker, target: netted, collides: collidesIn(s)}), "none", "attacking the creature under its Net");
  delete net.flags;
  assert.equal(coverBetween({source: attacker, target: netted, collides: collidesIn(s)}), "half", "an unflagged Token on it covers it");
});

test("2024 Ranged Attacks in Close Combat: an enemy within 5 ft who sees the attacker and isn't Incapacitated (enemyNear), lifted by enemyNear.ignored", () => {
  // The archer at (0,4) on a square grid of 5 ft (row i, column j); each other creature at its own space and disposition.
  const world = (others, {walls=[], ignored=0}={}) => {
    const s = {grid: {type: FOUNDRY_GRID_TYPES.SQUARE, isSquare: true, isHexagonal: false, isGridless: false, size: 100, sizeX: 100,
      sizeY: 100, distance: 5, units: "ft", getOffset: ({x, y}) => ({i: Math.floor(y / 100), j: Math.floor(x / 100)}),
      getVertices: ({i, j}) => [{x: j * 100, y: i * 100}, {x: j * 100 + 100, y: i * 100},
        {x: j * 100 + 100, y: i * 100 + 100}, {x: j * 100, y: i * 100 + 100}]}, tokenVision: false, walls, tokens: []};
    s.dimensions = {distance: 5, units: "ft", size: 100, sceneX: 0, sceneY: 0, sceneWidth: 2000, sceneHeight: 2000, columns: 20, rows: 20};
    const placed = (id, i, j, disposition, extra={}) => ({id, parent: s, x: j * 100, y: i * 100, width: 1, height: 1, disposition,
      actor: {uuid: `Actor.${id}`, statuses: new Set(extra.statuses ?? [])}, hidden: extra.hidden ?? false,
      getOccupiedGridSpaceOffsets: () => [{i, j}]});
    const archer = placed("archer", 0, 4, 1);
    // Its rules' lift, read by the attack's tags.
    archer.actor.getStatistic = (domain, {tags}) => ({totalModifier: ((domain === "enemyNear.ignored") && tags.includes("ranged")) ? ignored : 0});
    s.tokens.push(archer, ...others.map(([id, i, j, disposition, extra]) => placed(id, i, j, disposition, extra)));
    return archer;
  };
  const near = (others, options, nearOptions) => enemyNear(world(others, options), nearOptions);
  assert.equal(near([["foe", 0, 3, -1]]), true, "a hostile creature beside it");
  assert.equal(near([["foe", 1, 5, -1]]), true, "diagonally beside it");
  assert.equal(near([["ally", 0, 3, 1]]), false, "an ally");
  assert.equal(near([["bystander", 0, 3, 0]]), false, "a neutral creature that has not turned hostile");
  assert.equal(near([["foe", 0, 2, -1]]), false, "10 ft away");
  assert.equal(near([["foe", 0, 3, -1, {statuses: ["stunned"]}]]), false, "an Incapacitated foe");
  assert.equal(near([["foe", 0, 3, -1, {statuses: ["dead"]}]]), false, "a dead foe");
  assert.equal(near([["foe", 0, 3, -1, {hidden: true}]]), true, "a GM-hidden foe still counts for the roll");
  assert.equal(near([["foe", 0, 3, -1, {hidden: true}]], undefined, {counts: foe => !foe.hidden}), false,
    "... but not where its caller leaves it out (a player's odds)");
  // A mover mid-step stands where its step is, not at its document's origin.
  const far = world([["foe", 0, 1, -1]]);
  const beside = world([["foe", 0, 3, -1]]).parent;
  const step = createFoundryV14TacticalGridAdapter({scene: beside}).tokenToFootprint(beside.tokens[1]).footprint;
  assert.equal(enemyNear(far), false, "15 ft away at its document");
  assert.equal(enemyNear(far, {footprints: {foe: step}}), true, "beside it at its step");
  assert.equal(near([["foe", 0, 3, -1, {statuses: ["blinded"]}]]), false, "a foe that can't see it");
  assert.equal(near([["foe", 0, 3, -1]], {walls: [{c: [400, -500, 400, 600], sight: 20}]}), false, "a wall blocking sight between them");
  assert.equal(near([["foe", 0, 3, -1, {statuses: ["stunned"]}], ["other", 1, 4, -1]]), true, "any one foe that qualifies");
  // The fact stays a fact; the lift is its own (closeCombatContext), read by a ranged attack's tags.
  const shot = {attack: {type: "ranged", statistic: "weapon"}, tags: ["weapon"]};
  assert.deepEqual(closeCombatContext(world([["foe", 0, 3, -1]], {ignored: 1}), {definition: shot}), {enemyNear: true, enemyNearIgnored: true},
    "its rules lift it for this attack");
  assert.deepEqual(closeCombatContext(world([["foe", 0, 3, -1]]), {definition: shot}), {enemyNear: true, enemyNearIgnored: false});
  assert.deepEqual(closeCombatContext(world([["foe", 0, 3, -1]], {ignored: 1}), {definition: {attack: {type: "melee", statistic: "weapon"}}}), {},
    "nothing for a melee attack");
  assert.equal(enemyNear(null), false, "no Token");
});

const CURTAIN = {c: [250, -5000, 250, 5000], move: 0, sight: 20, flags: {wildpath: {areaRegion: "fire"}}};

test("a wall that only hides (Wall of Fire, Q168): no cover, but its target unseen, so Disadvantage; Blindsight reaching past it sees", () => {
  const creature = senses => ({statuses: new Set(), system: {senses}});
  const between = (wall, senses={}) => {
    const s = Object.assign(scene([wall]), {tokenVision: false});
    const at = (id, j) => ({...token(s, id, 0, j), x: j * 100, y: 0, actor: {uuid: id, ...creature(id === "attacker" ? senses : {})}});
    const [source, target] = [at("attacker", 0), at("target", 4)];
    s.tokens.push(source, target);
    const cover = curtains => coverBetween({source, target, collides: foundrySightCollision(s, {curtains})});
    const {seesTarget, targetHidden, attackerHidden} = attackSight({attacker: source.actor, target: target.actor, attackerToken: source,
      targetToken: target, distance: 20});
    return {cover: cover(false), sight: cover(true), seesTarget, targetHidden, attackerHidden, sees: tokenSees(s, source, target, {distance: 20})};
  };
  assert.deepEqual(between(CURTAIN), {cover: "none", sight: "total", seesTarget: false, targetHidden: true, attackerHidden: false, sees: false});
  assert.deepEqual(between(CURTAIN, {blindsight: 30}), {cover: "none", sight: "total", seesTarget: true, targetHidden: false, attackerHidden: true, sees: true});
  assert.equal(between(CURTAIN, {blindsight: 10}).seesTarget, false, "out of its reach");
  // Its own cells are seen from outside, so a creature standing in it is attacked as any other; from in it, nothing is seen.
  const inside = Object.assign(scene(outlineWallData([[{x: 400, y: -5000}, {x: 500, y: -5000}, {x: 500, y: 5000}, {x: 400, y: 5000}]],
    {blocks: ["sight"], flags: {wildpath: {areaRegion: "fire"}}})), {tokenVision: false});
  const stands = (id, j) => ({...token(inside, id, 0, j), x: j * 100, y: 0, actor: {uuid: id, ...creature({})}});
  const [near, burning, far] = [stands("near", 0), stands("burning", 4), stands("far", 7)];
  inside.tokens.push(near, burning, far);
  assert.deepEqual([[near, burning], [far, burning], [burning, near], [near, far]].map(([a, b]) => tokenSees(inside, a, b, {distance: 20})),
    [true, true, false, false]);
  // Beside a stone wall, each cutting some of the lines: together they hide it.
  const s = Object.assign(scene([{c: [300, -5000, 300, 0], move: 20, sight: 20, flags: {}}, {...CURTAIN, c: [300, 0, 300, 5000]}]), {tokenVision: false});
  const at = (id, x, y) => ({...token(s, id, y / 100, x / 100), x, y, actor: {uuid: id, ...creature({})}});
  const [source, target] = [at("attacker", 100, -100), at("target", 400, 0)];
  s.tokens.push(source, target);
  assert.equal(coverBetween({source, target, collides: foundrySightCollision(s)}), "half");
  assert.deepEqual([tokenSees(s, source, target, {distance: 15}), tokenSees(s, target, source, {distance: 15})], [false, false]);
  // A wall nobody passes, a hand-drawn one that stops only sight and an object's section are cover, as before.
  for ( const wall of [{...CURTAIN, move: 20}, {...CURTAIN, flags: {}}, {...CURTAIN, flags: {wildpath: {areaRegion: "ice", section: 0}}},
    {...CURTAIN, flags: {wildpath: {areaRegion: "stone", solid: true}}}] ) {
    assert.deepEqual([between(wall).cover, between(wall).targetHidden], ["total", false]);
  }
});

test("Blur gives Disadvantage unless the attacker perceives by Blindsight or Truesight reaching its target, or is Blinded", () => {
  const rule = srdItem("blur-").system.definition.effects.flatMap(effect => effect.ruleElements ?? effect.changes ?? []).find(entry => entry.predicate);
  const blurred = (senses, statuses=[]) => {
    const s = scene([]);
    const actor = {uuid: "attacker", system: {senses}, statuses: new Set(statuses), effects: [], items: []};
    const at = (id, j, held) => ({...token(s, id, 0, j), x: j * 100, y: 0, actor: held});
    const attackerToken = at("attacker", 0, actor), targetToken = at("target", 4, {uuid: "target", system: {}, statuses: new Set(), effects: [], items: []});
    s.tokens.push(attackerToken, targetToken);
    return evaluatePredicate(rule.predicate, attackFacts({type: "melee", attacker: actor, target: targetToken.actor, attackerToken, targetToken,
      distance: 20, game: {}})).ok;
  };
  assert.deepEqual([blurred({}), blurred({blindsight: 10}), blurred({blindsight: 30}), blurred({truesight: 60}), blurred({}, ["blinded"])],
    [true, true, false, false, false]);
});
