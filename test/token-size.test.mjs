import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryTokenSize, steppedSize} from "../module/adapters/foundry-v14-token-size.mjs";

test("a size larger or smaller is its squares on the size ladder", () => {
  const squares = (size, steps) => steppedSize(size, steps).squares;
  assert.equal(squares("medium", 1), 2, "Medium enlarged: Large");
  assert.equal(squares("small", 1), 1, "Small enlarged: Medium, still 1 square");
  assert.equal(squares("large", -1), 1, "Large reduced: Medium");
  assert.equal(squares("medium", -2), 0.5, "Medium reduced twice: Tiny");
  assert.equal(squares("gargantuan", 1), 4, "nothing past Gargantuan");
});

test("one square is Small or Medium: a Token that says which counts from it, and says it while a size change lasts", async () => {
  for ( const [size, steps, squares, during] of [["small", 1, 1, "medium"], ["medium", -1, 1, "small"], ["medium", 1, 2, "large"], [null, -1, 1, "small"]] ) {
    let now = steps;
    const token = {id: "t1", width: 1, height: 1, flags: {wildpath: size ? {size} : {}}, async update(data) {
      Object.assign(this, {width: data.width, height: data.height});
      this.flags = {wildpath: {ownSize: data["flags.wildpath.ownSize"], size: data["flags.wildpath.size"]}};
    }};
    const adapter = createFoundryTokenSize({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}});
    const parent = {items: [], getStatistic: () => ({totalModifier: now}), getDependentTokens: () => [token]};
    await adapter.onEffectChanged({parent});
    assert.deepEqual([token.width, token.flags.wildpath.size], [squares, during], `${size} by ${steps}`);
    now = 0;
    await adapter.onEffectChanged({parent});
    assert.deepEqual([token.width, token.flags.wildpath.size, token.flags.wildpath.ownSize], [1, size, null], "and its own back");
  }
});

test("Enlarge grows its creature's Tokens, on a Scene the GM is not viewing too, and they get their own size back when it ends", async () => {
  let steps = 1;
  const token = {id: "t1", width: 1, height: 1, flags: {}, async update(data) {
    Object.assign(this, {width: data.width, height: data.height});
    this.flags = {wildpath: {ownSize: data["flags.wildpath.ownSize"]}};
  }};
  // The GM's canvas shows another Scene (getActiveTokens finds none); its Token is on its own.
  const actor = {items: [], getStatistic: () => ({totalModifier: steps}), getActiveTokens: () => [], getDependentTokens: () => [token]};
  const size = createFoundryTokenSize({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}});
  await size.onEffectChanged({parent: actor});
  assert.deepEqual([token.width, token.height, token.flags.wildpath.ownSize], [2, 2, {width: 1, height: 1}]);
  steps = 0;
  await size.onEffectChanged({parent: actor});
  assert.deepEqual([token.width, token.height, token.flags.wildpath.ownSize], [1, 1, null]);
});
