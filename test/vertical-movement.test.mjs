import {test} from "node:test";
import assert from "node:assert/strict";
import {creatureOccupancyPolicy} from "../module/adapters/foundry-v14-occupancy.mjs";
import {prepareFoundryReactionCheckpoints} from "../module/adapters/foundry-v14-reaction-checkpoint-adapter.mjs";
import {evaluateMovementPath, plannedStepFeet, stepSpaces} from "../module/helpers/movement-paths.mjs";
import {advanceMovementProgress, completedMovementPrefix, createMovementProgress} from "../module/helpers/movement-events.mjs";
import {movementPaymentFromEvaluation} from "../module/adapters/foundry-v14-movement-adapter.mjs";
import {movementTransitionRelations} from "../module/helpers/movement-transition.mjs";

const RULES = {equidistant: 0, exact: 1, approximate: 2, rectilinear: 3, alternating1: 4, alternating2: 5, illegal: 6};
const at = (...bottoms) => bottoms.map(bottom => ({bottom, top: bottom}));
/** A flight along the x axis: `places` are [x, level]. */
const flight = (places, options={}) => evaluateMovementPath({anchors: places.map(([x]) => ({x, y: 0})), levels: at(...places.map(([, level]) => level)), movementMode: "fly"},
  {gridDistance: 5, ...options});

test("a step counts height as a third direction, by each of Foundry's rules for a diagonal", () => {
  const spaces = (rule, to, climbed) => Math.round(stepSpaces({x: 0, y: 0}, to, {rule: RULES[rule], climbed}).spaces * 100) / 100;
  const rows = rule => [spaces(rule, {x: 0, y: 0}, 1), spaces(rule, {x: 0, y: 0}, -1), spaces(rule, {x: 1, y: 0}, 1), spaces(rule, {x: 1, y: 1}, 0), spaces(rule, {x: 1, y: 1}, 1)];
  assert.deepEqual(rows("equidistant"), [1, 1, 1, 1, 1]);
  assert.deepEqual(rows("exact"), [1, 1, 1.41, 1.41, 1.73]);
  assert.deepEqual(rows("approximate"), [1, 1, 1.5, 1.5, 1.75]);
  assert.deepEqual(rows("rectilinear"), [1, 1, 2, 2, 3]);
  assert.deepEqual(rows("alternating1"), [1, 1, 1, 1, 1]);
  assert.deepEqual(rows("alternating2"), [1, 1, 2, 2, 2]);
  assert.equal(stepSpaces({q: 0, r: 0}, {q: 1, r: 0}, {topology: "hex", climbed: 1, rule: RULES.rectilinear}).spaces, 2, "on hexes");
  assert.deepEqual([RULES.alternating1, RULES.rectilinear, undefined].map(diagonals => plannedStepFeet({x: 0, y: 0}, {x: 1, y: 1}, "square", {distance: 5, diagonals})), [7.5, 10, 5]);
});

test("a path may go straight up and down over one field, each grid space a step; without a change it repeats itself", () => {
  const up = flight([[0, 0], [0, 1], [0, 2], [1, 2], [1, 1]]);
  assert.deepEqual([up.valid, up.routeCost.amount, up.transitions.map(step => step.cost.amount)], [true, 20, [5, 5, 5, 5]]);
  assert.equal(flight([[0, 1], [0, 1]]).valid, false);
  assert.equal(flight([[0, 0], [2, 1]]).valid, false, "no leap across a field");
});

test("alternating diagonals count on over what the turn already walked, and over the steps of one move", () => {
  const costs = (diagonals, before) => flight([[0, 0], [1, 1], [2, 2], [3, 3]], {grid: {distance: 5, diagonals}, diagonals: before}).transitions.map(step => step.cost.amount);
  assert.deepEqual([costs(4), costs(4, 1), costs(5)], [[5, 10, 5], [10, 5, 10], [10, 5, 10]]);
  const [whole] = [flight([[0, 0], [1, 1], [2, 2], [3, 3]], {grid: {distance: 5, diagonals: 4}})];
  const rest = flight([[1, 1], [2, 2], [3, 3]], {grid: {distance: 5, diagonals: 4}, diagonals: whole.transitions[0].diagonals});
  assert.deepEqual(rest.transitions.map(step => step.cost), whole.transitions.slice(1).map(step => step.cost), "as a move goes on after a stop");
});

test("a payment is whole feet, however a move is cut", () => {
  const evaluation = amount => ({cost: {amount, consumesBudget: true}, trace: {measurementMode: "distance"}, budget: {metadata: {}}});
  const diagonal = 5 * Math.SQRT2;
  let total = 0;
  for ( let step = 0; step < 4; step++ ) total += movementPaymentFromEvaluation(evaluation(diagonal), {paid: step * diagonal}).actorResourceAmount;
  assert.deepEqual([total, movementPaymentFromEvaluation(evaluation(4 * diagonal)).actorResourceAmount], [28, 28]);
});

test("rising out of a creature's reach leaves it, as a step along does; flying over it out of its reach does not", () => {
  const ogre = [{id: "ogre", footprint: {topology: "square", fields: [{x: 1, y: 0}], levels: {bottom: 0, top: 1}}, reachFields: 1}];
  const leaves = places => {
    const {footprints} = flight(places);
    return footprints.slice(1).map((footprint, index) => movementTransitionRelations(footprints[index], footprint, ogre).ogre.leavesReach);
  };
  assert.deepEqual(leaves([[0, 0], [0, 1], [0, 2], [0, 3]]), [false, false, true]);
  assert.deepEqual(leaves([[0, 3], [1, 3], [2, 3], [3, 3]]), [false, false, false], "above its reach all the way");
  assert.deepEqual(leaves([[0, 3], [0, 2]]), [false], "coming down into it");
});

test("creatures are in the way at the height each step is made, not where the move began", () => {
  const scene = {grid: {type: 1, size: 100, distance: 5}, dimensions: {size: 100, distance: 5}, tokens: []};
  const token = (id, x, elevation, disposition) => ({id, x: x * 100, y: 0, width: 1, height: 1, elevation, disposition, parent: scene,
    actor: {system: {traits: {size: "medium"}}, statuses: new Set(), getStatistic: () => ({totalModifier: 0})}});
  scene.tokens.push(token("mover", 0, 0, 1), token("orc", 1, 0, -1), token("harpy", 2, 10, -1));
  const occupancyPolicy = creatureOccupancyPolicy(scene.tokens[0], {elevation: 0});
  assert.equal(flight([[0, 0], [0, 1], [1, 1], [2, 1], [3, 0]], {occupancyPolicy}).valid, true, "over the orc, under the harpy");
  assert.equal(flight([[0, 0], [1, 0], [2, 1], [3, 0]], {occupancyPolicy}).valid, false, "through the orc");
  assert.equal(flight([[0, 0], [0, 1], [0, 2], [1, 2], [2, 2], [3, 1]], {occupancyPolicy}).valid, false, "through the harpy");
});

test("a rise is a fact of its own, and an observed one must be at the height approved", () => {
  const evaluation = flight([[0, 0], [0, 1], [1, 2]]);
  const progress = createMovementProgress({movementId: "rise", evaluation, authority: {userId: "gm", mode: "active-gm"},
    source: {actorRef: null, actorId: null, tokenRef: "token:scene.a", tokenId: "a", sceneRef: "scene:scene"}});
  const {anchors, levels} = progress.approvedPath;
  assert.equal(completedMovementPrefix(progress, {anchors: anchors.slice(0, 2), levels: levels.slice(0, 2)}), 1);
  assert.throws(() => completedMovementPrefix(progress, {anchors: anchors.slice(0, 2), levels: at(0, 0)}), /ordered/);
  const observe = (count, status) => ({completedTransitionCount: count, actualFootprint: progress.approvedFootprints[count], status, provenance: {}});
  assert.throws(() => advanceMovementProgress(progress, {...observe(1, "moving"), actualFootprint: progress.approvedFootprints[0]}), /footprint/);
  const {events} = advanceMovementProgress(progress, observe(2, "completed"));
  assert.deepEqual(events.map(event => event.type), ["movement.started", "movement.transition", "movement.transition", "movement.completed"]);
  assert.deepEqual(events.at(-1).data.completedLevels, at(0, 1, 2));
});

test("only a willing move is held at each space of height: a creature forced up goes at once", async () => {
  const checkpoints = async kind => {
    const token = {id: "a", uuid: "Scene.s.Token.a", parent: {id: "s", uuid: "Scene.s", grid: {distance: 5}}, actor: {id: "x", uuid: "Actor.x"}, x: 0, y: 0, elevation: 0,
      toObject: () => ({x: 0, y: 0, elevation: 0, width: 1, height: 1}),
      getCompleteMovementPath: points => points.flatMap((point, index) => index ? [5, 10].map(elevation => ({...point, elevation})) : [point])};
    const operation = {...(kind ? {wildpath: {movementKind: kind}} : {}), movement: {a: {waypoints: [{x: 0, y: 0, elevation: 10}]}}};
    await prepareFoundryReactionCheckpoints(token, {}, operation, {id: "gm"}, {requestMovementApproval: async () => ({approved: true, reactionCheckpoints: true})}, "up");
    return operation.movement.a.waypoints.map(point => point.checkpoint);
  };
  assert.deepEqual([await checkpoints(null), await checkpoints("forced")], [[true, true], [false, true]]);
});
