import {test} from "node:test";
import assert from "node:assert/strict";
import {computeActivationCost} from "../module/helpers/actions.mjs";

test("computeActivationCost maps legacy action costs to generic payment capabilities", () => {
  const cost = computeActivationCost({
    action: 1,
    bonus: 1,
    reaction: 0,
    movement: 10,
    custom: [{resource: "ki", amount: 2}]
  });

  assert.deepEqual(cost, {
    allOf: [
      {capability: "action", amount: 1},
      {capability: "bonus-action", amount: 1},
      {capability: "movement", amount: 10},
      {capability: "ki", amount: 2}
    ]
  });
});
