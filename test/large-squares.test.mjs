import {test} from "node:test";
import assert from "node:assert/strict";
import {foundryAreaFootprint} from "../module/adapters/foundry-v14-area-placement.mjs";
import {allyNearTarget, enemiesWithin, tokenDistance, tokensAround} from "../module/adapters/foundry-v14-auras.mjs";
import {createFoundryCarry} from "../module/adapters/foundry-v14-carry.mjs";
import {areaFields} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {createFoundryReactionProvider, redirectTokens, relationsToSource} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {feetToFields, fieldsToFeet} from "../module/helpers/grid-footprints.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {fakeScene, v14HexGrid, v14SquareGrid} from "./fixtures/foundry-grids.mjs";

/** Medium creatures `[id, column, disposition]` in one row on a Scene whose spaces are `distance` feet. */
function world(distance, creatures, grid=v14SquareGrid()) {
  const scene = Object.assign(fakeScene(Object.assign(grid, {distance}), {id: "scene"}), {regions: []});
  scene.tokens = creatures.map(([id, column, disposition=1]) => ({id, uuid: `Scene.scene.Token.${id}`, name: id, parent: scene, disposition,
    x: column * 100, y: 0, width: 1, height: 1, elevation: 0,
    actor: {id, uuid: `Actor.${id}`, items: [], effects: [], statuses: new Set(), system: {details: {size: "medium"}}}}));
  scene.tokens.get = id => scene.tokens.find(token => token.id === id) ?? null;
  return Object.assign(scene, Object.fromEntries(scene.tokens.map(token => [token.id, token])));
}
const ids = tokens => tokens.map(token => token.id);

test("feet between spaces: unchanged up to 5-foot fields, and a neighbour on a larger one is 5 feet away; reach is the inverse", () => {
  for ( const size of [2.5, 5] ) for ( let fields = 0; fields < 9; fields++ ) {
    assert.equal(fieldsToFeet(fields, size), fields * size);
    assert.equal(feetToFields(fields * size, size), fields);
    assert.equal(feetToFields((fields * size) + 1, size), fields, "a part of a space is not reached");
  }
  assert.deepEqual([0, 1, 2, 3].map(fields => fieldsToFeet(fields, 10)), [0, 5, 15, 25]);
  assert.deepEqual([0, 4, 5, 10, 14, 15, 20, 25].map(feet => feetToFields(feet, 10)), [0, 0, 1, 1, 1, 2, 2, 3]);
  assert.equal(fieldsToFeet(Infinity, 10), Infinity);
});

for ( const [name, grid] of [["squares", () => v14SquareGrid()], ["hexes", () => v14HexGrid(FOUNDRY_GRID_TYPES.HEXODDR)]] ) {
  test(`on 10-foot ${name} a 5-foot reach takes in the neighbour and not the next space`, () => {
    const scene = world(10, [["ogre", 1, -1], ["fighter", 2], ["cleric", 3], ["archer", 4]], grid());
    assert.deepEqual([scene.fighter, scene.cleric, scene.archer].map(token => tokenDistance(scene.ogre, token)), [5, 15, 25]);
    assert.deepEqual([5, 10, 15].map(radius => ids(tokensAround(scene.ogre, {radius}))), [["fighter"], ["fighter"], ["fighter", "cleric"]]);
    assert.equal(enemiesWithin(scene.ogre)[5], 1);
    assert.deepEqual([allyNearTarget(scene.cleric, scene.ogre), allyNearTarget(scene.fighter, scene.ogre)], [true, false], "Pack Tactics");
    assert.deepEqual(ids(redirectTokens(scene, {around: "ogre", range: 5})), ["fighter"]);
    assert.equal(relationsToSource(scene, {source: {tokenId: "fighter"}}).ogre.distance, 5);
    const aura = feet => areaFields({attached: true, anchorTokenId: "ogre", topology: (name === "hexes") ? "hex" : "square", size: feet}, scene).length;
    assert.ok(aura(5) > 0, "a lasting 5-foot Emanation");
    assert.equal(aura(5), foundryAreaFootprint({definition: {area: {shape: "emanation", size: {value: 5}}}, sourceToken: scene.ogre, points: []})
      .footprint.fields.length);
  });
}

test("on 10-foot squares a melee attack and a touch meet the creature beside them, as the Opportunity Attack's reach does", () => {
  const field = x => ({type: "TokenGridFootprint", topology: "square", fields: [{x, y: 0}]});
  const plan = (range, x) => planStagedActionResolution({id: `resolution:${range.type}-${x}`, source: {actorId: "a", tokenId: "source"},
    actorSystem: {resources: {action: {value: 1, max: 1}}},
    action: {id: "strike", type: "action", system: {definition: {schemaVersion: 1, id: "action:strike", label: "Strike", costs: {allOf: [{capability: "action", amount: 1}]},
      targeting: {type: "single", required: true, count: 1}, range, damage: [{id: "hit", expression: {type: "constant", value: 4}, damageType: "slashing"}]}}},
    targeting: {required: true, candidates: [{...field(x), id: "orc", target: {id: "orc", tokenId: "orc", actorId: "orc"}}]},
    context: {spatial: {gridDistance: 10, sourceFootprint: field(0), targetFootprints: [{...field(x), id: "orc", target: {id: "orc", tokenId: "orc", actorId: "orc"}}]}}});
  const reach = feet => ({type: "reach", distance: {value: feet, unit: "ft"}});
  for ( const [range, beside, next] of [[reach(5), true, false], [{type: "touch"}, true, false], [reach(10), true, false], [reach(15), true, true]] ) {
    assert.deepEqual([1, 2].map(x => plan(range, x).code !== "TARGET_OUT_OF_RANGE"), [beside, next], JSON.stringify(range));
    const strike = {id: "strike", type: "action", system: {active: true, ruleElements: [{schemaVersion: 1, id: "opportunity", type: "Trigger",
      data: {kind: "reaction", event: "movement.transition-proposed", match: {phase: "interrupt"},
        triggerPredicate: {equals: {path: "event.data.relations.{self}.leavesReach", value: true}}}}],
    definition: {schemaVersion: 1, id: "action:strike", label: "Strike", costs: {allOf: [{capability: "reaction", amount: 1}]},
      targeting: {type: "single", required: true, count: 1}, range}}};
    const scene = world(10, [["mover", 1], ["guard", 2, -1]]);
    scene.guard.actor.items = [strike];
    const [observer] = createFoundryReactionProvider({resolve: () => null})({scene, token: scene.mover}).movement.observers;
    assert.deepEqual([1, 2].map(fields => fields <= observer.reachFields), [beside, next], "watched as far as it reaches");
  }
});

test("on 10-foot squares a grappler drags the creature beside it, once its step leaves it behind", async () => {
  const scene = world(10, [["monk", 4], ["thug", 3]]);
  scene.dimensions.sceneRect = {contains: () => true};
  scene.walls = [];
  Object.assign(scene.thug, {getCenterPoint: ({x, y}=scene.thug) => ({x: x + 50, y: y + 50}),
    getOccupiedGridSpaceOffsets: ({x, y}=scene.thug) => [{i: y / 100, j: x / 100}], update: async data => Object.assign(scene.thug, data)});
  scene.thug.actor.effects = [{statuses: new Set(["grappled"]), flags: {wildpath: {conditionEffect: {sourceRef: "Actor.monk",
    metadata: {endsWhen: [{when: "sourceFar", feet: 5}]}}}}}];
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: Object.assign([scene], {get: () => scene})};
  scene.monk.x = 500;
  const at = y => ({anchor: {x: 0, y}, footprint: {fields: [{x: 0, y}]}});
  await createFoundryCarry({game}).onMovementEvent({type: "movement.completed", data: {movementKind: "voluntary", tokenRef: "token:scene.monk",
    completedAnchors: [{x: 0, y: 4}, {x: 0, y: 5}], origin: at(4), actualDestination: at(5)}});
  assert.equal(scene.thug.x, 400);
});
