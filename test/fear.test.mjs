import {test} from "node:test";
import assert from "node:assert/strict";
import {directedMovementPolicy, directedSources, effectSourceOutOfSight, fearContext, compelledAttackBarred} from "../module/adapters/foundry-v14-fear.mjs";
import {rollModesFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {WILDPATH} from "../module/config.mjs";

/** A 100-px, 5-ft square Scene with a Frightened creature at x 0 and the dragon that frightened it at x 1000. */
function world({statuses=["frightened"], sourceRef="Actor.dragon", extra=[]}={}) {
  const scene = {tokenVision: false, grid: {type: 1, size: 100, distance: 5}, dimensions: {size: 100, distance: 5}, tokens: []};
  const token = (id, x, effects=[]) => ({id, x, y: 0, width: 1, height: 1, elevation: 0, parent: scene,
    actor: {id: `actor-${id}`, uuid: `Actor.${id}`, effects, statuses: new Set()}});
  const fear = {id: "fear", statuses: new Set(statuses), flags: {wildpath: {conditionEffect: {sourceRef}}}};
  scene.tokens.push(token("hero", 0, [fear]), token("dragon", 1000), ...extra.map(([id, x]) => token(id, x)));
  return {scene, hero: scene.tokens[0], fear};
}

test("the source of a creature's fear is the Token its Frightened effect names, on its Scene", () => {
  const {hero} = world();
  const {sources, known} = directedSources(hero);
  assert.deepEqual([sources.map(source => [source.token.id, source.rule]), known], [[["dragon", "away"]], true]);
  assert.equal(directedSources(world({sourceRef: "Actor.elsewhere"}).hero).known, false, "a source not on the Scene");
  assert.deepEqual(directedSources(world({statuses: ["prone"]}).hero).sources, [], "nothing directs it");
  assert.deepEqual(fearContext(hero), {}, "without walls to test (no canvas), its fear stays on");
});

test("an effect's giver is out of sight behind a wall or on another Scene", () => {
  const {scene, hero, fear} = world();
  scene.grid = {...scene.grid, isGridless: true};
  assert.equal(effectSourceOutOfSight(hero, fear), false, "in the open");
  scene.walls = [{c: [500, -5000, 500, 5000], sight: 20, light: 20, move: 20, sound: 20, dir: 0, door: 0, ds: 0, threshold: {}}];
  assert.equal(effectSourceOutOfSight(hero, fear), true, "a wall between them");
  const away = world({sourceRef: "Actor.elsewhere"});
  assert.equal(effectSourceOutOfSight(away.hero, away.fear), true, "not on its Scene");
  assert.equal(effectSourceOutOfSight(hero, {id: "fear"}), false, "an effect that names no giver");
});

test("turnEndOutOfSight: an effect ends as its creature ends its turn with its giver behind a wall (Horror Nimbus)", async () => {
  const {endEffectsAtTurnEnd} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const run = async walls => {
    const {scene, hero, fear} = world();
    Object.assign(scene, {grid: {...scene.grid, isGridless: true}, walls});
    fear.flags.wildpath.conditionEffect.metadata = {endsWhen: ["damaged", "turnEndOutOfSight"]};
    hero.actor.deleteEmbeddedDocuments = async () => {};
    return endEffectsAtTurnEnd({combatant: {actor: hero.actor, token: hero, combat: {id: "c"}}, context: {round: 1, turn: 0}},
      {game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [], scenes: [scene]}});
  };
  assert.deepEqual(await run([]), []);
  assert.deepEqual(await run([{c: [500, -5000, 500, 5000], sight: 20, light: 20, move: 20, sound: 20, dir: 0, door: 0, ds: 0, threshold: {}}]), ["fear"]);
});

test("a Frightened creature can't willingly move closer to the source of its fear; a Command to approach the reverse", () => {
  const footprint = x => ({anchor: {x, y: 0}, fields: [{x, y: 0}], size: "medium", effectiveSize: "medium"});
  const step = (policy, from, to, movementKind="voluntary") => policy({fromFootprint: footprint(from), toFootprint: footprint(to), movementKind}).ok;
  const fleeing = directedMovementPolicy(world().hero);
  assert.deepEqual([step(fleeing, 2, 3), step(fleeing, 2, 1), step(fleeing, 2, 3, "forced")], [false, true, true],
    "toward the dragon (at field 10) is refused, away is fine, and being pushed is not willing");
  const approaching = directedMovementPolicy(world({statuses: ["commanded-approach"]}).hero);
  assert.deepEqual([step(approaching, 2, 3), step(approaching, 2, 1)], [true, false]);
  assert.equal(directedMovementPolicy(world({statuses: ["prone"]}).hero), null);
});

test("Frightened gives Disadvantage only while the source of its fear is within line of sight", () => {
  const modes = context => rollModesFromRuleElements([{ruleElements: WILDPATH.CONDITIONS.frightened.ruleElements}],
    {domains: ["attack"], context}).length;
  assert.deepEqual([modes({}), modes({fearSourceOutOfSight: true})], [1, 0]);
});

const ruled = (data, statuses=[]) => ({id: "fear", name: "Bound", statuses: new Set(statuses), system: {ruleElements: [{schemaVersion: 1,
  id: "compel", type: "Compel", data}]}, flags: {wildpath: {conditionEffect: {sourceRef: "Actor.dragon"}}}});
const footprint = x => ({anchor: {x, y: 0}, fields: [{x, y: 0}], size: "medium", effectiveSize: "medium"});
const step = (policy, from, to) => policy({fromFootprint: footprint(from), toFootprint: footprint(to), movementKind: "voluntary"}).ok;
/** The same world, its hero's one effect given `effect` instead (the dragon stands at field 10, 50 feet off). */
function compelled(effect) {
  const {scene, hero} = world();
  hero.actor.effects = [effect];
  return {scene, hero};
}

test("a Compel on an effect leashes its creature to the giver or keeps it out, measured in feet", () => {
  const leash = directedMovementPolicy(compelled(ruled({move: "within", feet: 30})).hero);
  assert.deepEqual([step(leash, 3, 2), step(leash, 4, 3), step(leash, 3, 4), step(leash, 6, 5)], [false, false, true, true],
    "it can't step to beyond 30 feet (35 to 40, 30 to 35), only closer; within 30 it moves freely (20 to 25)");
  const keepOut = directedMovementPolicy(compelled(ruled({move: "outside", feet: 30})).hero);
  assert.deepEqual([step(keepOut, 3, 4), step(keepOut, 4, 5), step(keepOut, 5, 4), step(keepOut, 1, 2)], [false, false, true, true],
    "it can't step to within 30 feet (35 to 30, 30 to 25), only away (25 to 30); beyond it may approach (45 to 40)");
  const away = directedMovementPolicy(compelled(ruled({move: "away"}, ["commanded-approach"])).hero);
  assert.deepEqual([step(away, 2, 3), step(away, 2, 1)], [false, true], "its own rule wins over an old status's");
  assert.equal(directedMovementPolicy(compelled(ruled({attack: "nearest"})).hero), null, "an attack Compel directs no movement");
  assert.equal(directedMovementPolicy(compelled({...ruled({move: "away"}), disabled: true}).hero), null, "a disabled effect");
});

test("a Compel to attack the nearest creature bars an attack on any farther one it can see", () => {
  const {scene, hero} = world({extra: [["near", 200], ["far", 500]]});
  const [, dragon, near, far] = scene.tokens;
  assert.deepEqual([near, far, dragon].map(target => compelledAttackBarred(hero, target)), [false, false, false], "no Compel, no bar");
  hero.actor.effects = [ruled({attack: "nearest"})];
  assert.deepEqual([near, far, dragon].map(target => compelledAttackBarred(hero, target)), [false, true, true]);
  near.actor.statuses = new Set(["dead"]);
  assert.equal(compelledAttackBarred(hero, far), false, "a dead creature is not the nearest");
  near.actor.statuses = new Set(["ethereal"]);
  assert.equal(compelledAttackBarred(hero, far), false, "nor is one on another plane");
  near.actor.statuses = new Set(["banished"]);
  assert.equal(compelledAttackBarred(hero, far), false, "nor one removed from the scene");
  hero.actor.statuses = new Set(["ethereal"]);
  near.actor.statuses = new Set(["ethereal"]);
  assert.deepEqual([near, far].map(target => compelledAttackBarred(hero, target)), [false, true], "on its own plane it is");
  Object.assign(scene.grid, {type: 0, isGridless: true});
  assert.deepEqual([near, far].map(target => compelledAttackBarred(hero, target)), [false, true], "without a grid too");
});

test("a Compel's anchor: the nearest creature it can see, or those with a condition from the giver", () => {
  const {scene, hero} = world({extra: [["near", 200], ["idol", 500]]});
  const [, dragon, near, idol] = scene.tokens;
  const ids = () => directedSources(hero).sources.map(({token}) => token.id);
  hero.actor.effects = [ruled({move: "away", anchor: "nearest"})];
  assert.deepEqual(ids(), ["near"]);
  near.hidden = true;
  assert.deepEqual(ids(), ["near"], "an ordinary one still counts a hidden Token its creature can see");
  hero.actor.effects = [ruled({move: "away", anchor: "nearest", forced: true})];
  assert.deepEqual(ids(), ["idol"], "a forced one would show where it is");
  hero.actor.effects = [ruled({attack: "anchor", anchor: {condition: "lure"}})];
  const mark = sourceRef => ({id: "mark", statuses: new Set(["lure"]), flags: {wildpath: {conditionEffect: {sourceRef}}}});
  // The effect's giver, by ref.
  globalThis.fromUuidSync = uuid => scene.tokens.map(token => token.actor).find(actor => actor.uuid === uuid) ?? null;
  for ( const {actor} of scene.tokens ) actor.documentName = "Actor";
  idol.actor.effects = [mark("Actor.near")];
  const barred = () => [near, idol, dragon].map(target => compelledAttackBarred(hero, target, "anchor"));
  assert.deepEqual(barred(), [false, false, false], "someone else's mark");
  idol.actor.effects = [mark("Actor.dragon")];
  assert.deepEqual(barred(), [true, false, true]);
  assert.deepEqual([near, idol].map(target => compelledAttackBarred(hero, target)), [false, false], "it is no nearest rule");
  idol.actor.statuses = new Set(["dead"]);
  assert.deepEqual(barred(), [false, false, false], "no living anchor to see, no bar");
  delete globalThis.fromUuidSync;
});

test("a random move bars no step, and Compel refuses shapes that say nothing", () => {
  for ( const data of [{move: "random", forced: true}, {heading: "north", forced: true}, {move: "away", forced: true, reaction: true}] ) {
    assert.equal(directedMovementPolicy(compelled(ruled(data)).hero), null, JSON.stringify(data));
  }
  const issue = data => ruleIssues([{schemaVersion: 1, id: "c", type: "Compel", data}]).length;
  assert.deepEqual([{move: "random"}, {attack: "random"}, {move: "away", forced: false}, {attack: "nearest", anchor: "nearest"}, {move: "random", forced: true, anchor: "nearest"},
    {move: "away", anchor: "farthest"}, {move: "away", anchor: {condition: ""}}, {forced: true}, {heading: "north"}, {heading: "up", forced: true}, {heading: "north", move: "away", forced: true},
    {move: "away", dash: true}, {move: "away", attack: "nearest", forced: true, reaction: true}, {move: "away", forced: true, saves: true}].map(issue), Array(14).fill(1));
  assert.deepEqual([{move: "random", attack: "random", forced: true}, {move: "toward", anchor: {condition: "lure"}}, {attack: "anchor"}, {move: "away"}].map(issue), [0, 0, 0, 0]);
});
