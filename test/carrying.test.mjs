import {test} from "node:test";
import assert from "node:assert/strict";
import {carryingLoad, carryingRules, carryingSizeFactor} from "../module/helpers/carrying.mjs";

test("2024 carrying capacity: Might × 15 lb by size; carrying more caps Speed at 5 feet", () => {
  assert.deepEqual([carryingSizeFactor(0.5), carryingSizeFactor(1), carryingSizeFactor(2), carryingSizeFactor(3), carryingSizeFactor(4)],
    [0.5, 1, 2, 4, 8]);
  const light = carryingLoad({weight: 100, might: 10});
  assert.deepEqual([light.capacity, light.over, carryingRules(light)], [150, false, []]);
  const heavy = carryingLoad({weight: 151, might: 10});
  assert.deepEqual(carryingRules(heavy).map(rule => [rule.type, rule.data.maximum]), [["ResourceCap", 5]]);
  assert.equal(carryingLoad({weight: 151, might: 10, sizeFactor: 2}).over, false, "a Large creature carries twice as much");
});

test("variant encumbrance: −10 ft over 5 × Might, −20 ft and Disadvantage over 10 × Might; off: nothing", () => {
  const rules = weight => carryingRules(carryingLoad({weight, might: 10, mode: "variant"})).map(rule => rule.type === "Modifier"
    ? rule.data.value : rule.type);
  assert.deepEqual([rules(50), rules(51), rules(101), rules(151)], [[], [-10], [-20, "RollMode"], ["ResourceCap", -20, "RollMode"]]);
  assert.deepEqual(carryingRules(carryingLoad({weight: 1000, might: 10, mode: "off"})), []);
});

test("an unburdened creature keeps its Speed under any load: no cap, no variant penalty, Heavily Encumbered's Disadvantage stays", () => {
  const rules = (mode, unburdened) => carryingRules(carryingLoad({weight: 151, might: 10, mode, unburdened})).map(rule => rule.type);
  assert.deepEqual(rules("variant", false), ["ResourceCap", "Modifier", "RollMode"]);
  assert.deepEqual(rules("variant", true), ["RollMode"]);
  assert.deepEqual([rules("capacity", false), rules("capacity", true)], [["ResourceCap"], []]);
  assert.equal("unburdened" in carryingLoad({weight: 151, might: 10}), false);
});
