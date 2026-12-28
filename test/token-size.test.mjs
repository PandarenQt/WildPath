import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryTokenSize, steppedSize} from "../module/adapters/foundry-v14-token-size.mjs";
import {placeContext} from "../module/adapters/foundry-v14-senses.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {srdItem} from "./fixtures/packed.mjs";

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

test("a creature grows into free squares only: it moves over within its reach, and stays its size with no room (Large Form is refused there)", async () => {
  // A 100-px square Scene, the grower at column 5, row 5; `others` are [column, row, options].
  const grower = (others, steps=1) => {
    const scene = {grid: {type: 1, size: 100, distance: 5}, dimensions: {size: 100, distance: 5}, tokens: []};
    const token = (id, x, y, more={}) => ({id, x: x * 100, y: y * 100, width: 1, height: 1, elevation: 0, disposition: 1, flags: {}, parent: scene,
      actor: {system: {}, items: [], statuses: new Set(), getStatistic: ([domain]) => ({totalModifier: ((id === "grower") && (domain === "size")) ? steps : 0})},
      moves: [], async update({x, y, width, height}, operation) {
        if ( operation?.wildpath ) this.kinds = [...(this.kinds ?? []), operation.wildpath.movementKind];
        if ( x !== undefined ) { Object.assign(this, {x, y}); this.moves.push([x / 100, y / 100]); }
        if ( width ) Object.assign(this, {width, height});
      }, ...more});
    scene.tokens.push(token("grower", 5, 5), ...others.map(([x, y, more], index) => token(`other-${index}`, x, y, more)));
    const [own] = scene.tokens;
    own.actor.getDependentTokens = () => [own];
    return own;
  };
  const size = createFoundryTokenSize({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}});
  const grown = async (others, steps) => {
    const token = grower(others, steps);
    await size.onEffectChanged({parent: token.actor});
    return [token.x / 100, token.y / 100, token.width];
  };
  assert.deepEqual(await grown([]), [5, 5, 2], "nobody near: right and down, as before");
  assert.deepEqual(await grown([[6, 5]]), [4, 5, 2], "someone to its right: over to the left, its own square still in it");
  const ridden = grower([[6, 5]]);
  await size.onEffectChanged({parent: ridden.actor});
  assert.deepEqual(ridden.kinds, ["teleport"], "no shove, which would shake a rider off");
  const cornered = grower([[6, 5]]);
  cornered.parent.dimensions.sceneRect = {contains: x => x >= 500};
  await size.onEffectChanged({parent: cornered.actor});
  assert.deepEqual([cornered.x / 100, cornered.width], [5, 1], "never moved off the Scene");
  assert.deepEqual(await grown([[6, 5], [4, 5]]), [5, 5, 1], "one on each side: no room, so it stays Medium");
  assert.deepEqual(await grown([[6, 5, {actor: {statuses: new Set(["dead"])}}]]), [5, 5, 2], "a dead one is not in the way");
  assert.deepEqual(await grown([[3, 5], [6, 5]], 2), [4, 5, 2], "no room for Huge: the largest that fits");
  const between = [[6, 5, {hidden: true}], [4, 5]];
  assert.deepEqual(await grown(between), [5, 5, 2], "a hidden creature gives way when nothing else leaves room");
  const {requires} = srdItem("large-form-phb").system.definition;
  const usable = others => evaluatePredicate(requires, placeContext(grower(others, 0))).ok;
  assert.deepEqual([usable([]), usable([[6, 5]]), usable([[6, 5], [4, 5]]), usable(between)], [true, true, false, true],
    "refused with no room, never for a creature the GM hides");
  assert.equal(evaluatePredicate(requires, placeContext(null)).ok, true, "with no Token");
});
