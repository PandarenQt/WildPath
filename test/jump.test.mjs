import {test} from "node:test";
import assert from "node:assert/strict";
import {bonusJumpDistance, jumpCheck, overGround} from "../module/adapters/foundry-v14-jump.mjs";

const grid = {distance: 5, measurePath: ([a, b]) => {
  const spaces = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 100;
  return {distance: spaces * 5, spaces};
}};
const jumper = (rules={}, abilities={might: {value: 16}, agility: {value: 20}}) => ({statuses: new Set(), system: {abilities},
  getStatistic: ([domain]) => ({applied: (rules[domain] ?? []).map(value => ({domains: [domain], value}))})});
/** A move along `feet` marks on one line, each `[to, action, movementId]`. */
const along = marks => marks.map(([feet, action="jump", movementId="m1"]) => ({x: feet * 20, y: 0, action, movementId}));
const check = (marks, {actor=jumper(), history=[], chain=[], from=history.at(-1)?.[0] ?? 0}={}) =>
  jumpCheck({actor, movementHistory: along(history), parent: {grid}}, {origin: {x: from * 20, y: 0}, waypoints: along(marks), chain});
const limit = (...args) => check(...args)?.tooFar?.limit ?? null;

test("a long jump goes its Might score after 10 feet on foot, half that without", () => {
  assert.deepEqual([limit([[10]]), limit([[5], [10]])], [8, 8], "standing: 8 of Might 16, a turn on the way is one jump");
  assert.equal(limit([[5]]), null);
  assert.equal(limit([[10, "walk"], [25]]), null, "a run-up in the same move");
  assert.equal(limit([[10, "walk"], [30]]), 16);
  assert.equal(limit([[5, "walk"], [20]]), 8, "too short a run-up");
  assert.equal(check([[10, "walk"]]), null, "no jump");
  assert.equal(check([[60]], {actor: {...jumper(), statuses: new Set(["prone"])}}), null, "a Prone creature crawls");
});

test("the run-up may be an earlier move of the turn; another jump, or a move without a record, is none", () => {
  const walked = [[0, "walk", "a"], [10, "walk", "a"]];
  assert.equal(limit([[25]], {history: walked}), null);
  assert.equal(limit([[40]], {history: [...walked, [25, "jump", "b"]]}), 8, "a second jump starts standing");
  assert.equal(limit([[35]], {history: walked, from: 20}), 8);
  // Foundry splits a drag at its waypoints: what goes on from move b is the same jump.
  assert.equal(limit([[30]], {history: [...walked, [20, "jump", "b"]], chain: ["b"]}), 16);
});

test("rules change a jump: feet, a factor, the Agility score, no run-up", () => {
  const standing = rules => limit([[100]], {actor: jumper(rules)});
  assert.deepEqual([standing({"jump.distance": [4]}), standing({"jump.multiplier": [2]}), standing({"jump.multiplier": [3], "jump.distance": [4]}),
    standing({"jump.agility": [1]}), standing({"jump.standing": [1]})], [10, 16, 30, 10, 16]);
});

test("a leap: once a turn up to 30 feet for 10 feet of movement", () => {
  const actor = jumper({"jump.leap": [30]});
  const leap = check([[5, "walk"], [35]], {actor});
  assert.deepEqual([leap.tooFar, leap.saved, [0, 1, 2, 3, 6, 7].map(index => leap.free(index))], [null, 20, [false, false, false, true, true, false]]);
  assert.equal(limit([[35]], {actor}), 8, "35 feet is past it");
  assert.equal(limit([[10]], {actor}), null, "10 feet standing needs it too, at Might 16");
  assert.equal(limit([[60]], {actor, history: [[0, "walk", "a"], [30, "jump", "a"]]}), 8, "one a turn");
  const before = history => check([[history.at(-1)[0]]], {actor, history}).leapt;
  assert.deepEqual([before([[0, "walk", "a"], [30, "jump", "a"]]), before([[0, "walk", "a"], [5, "jump", "a"]])], [true, false], "told before the landing is picked");
  const second = check([[25]], {actor, history: [[0, "walk", "a"], [5, "jump", "a"]], chain: ["a"]});
  assert.deepEqual([second.saved, second.free(0), second.free(1)], [15, false, true], "5 of its 10 feet were paid before the drag's waypoint");
});

test("a jump is in the air until its last space; its spaces are known among a walk's", () => {
  const steps = along([[5, "walk"], [10], [15]]);
  assert.deepEqual([0, 1, 2, 3].map(passed => overGround(steps, passed)), [false, false, true, false]);
  const jump = check([[5, "walk"], [15], [20, "walk"]]);
  assert.deepEqual([0, 1, 2, 3].map(index => jump.jumping(index)), [false, true, true, false]);
});

test("Baldur's Gate 3's jump: 4.5 m, and 1 m for every 2 points of Might above 10", () => {
  assert.deepEqual([8, 10, 11, 16, 20].map(value => bonusJumpDistance(jumper({}, {might: {value}}))), [15, 15, 15, 25, 31]);
  assert.equal(bonusJumpDistance({system: {}}), null);
});
