import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createResolutionState} from "../module/helpers/resolution-state.mjs";
import {COMPLETION_STEPS, afterActionCompleted, afterReactionCompleted} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

const REPORTS = ["reportDropped", "reportTests", "reportHealed", "reportReached", "raiseActionPoolChanges"];
const ADAPTERS = {areas: ["reach", "create", "carry", "move"], dying: ["afterResolution", "droppedBy", "settleDeaths"],
  falling: ["onReaction", "afterResolution"], pushes: ["afterResolution"], summons: ["afterResolution", "onDamaged"], enchantments: ["afterResolution"],
  teleports: ["afterResolution", "toMarks"], mounts: ["afterResolution"], masteries: ["afterResolution"], gmPrompts: ["afterResolution"], fights: ["prepare", "afterResolution"]};
const RETURNS = {"dying.afterResolution": ["Actor.killed"], "dying.droppedBy": ["dropped"], "summons.afterResolution": ["summoned"],
  actionCompletedFollowUps: {reported: true}};

/** The ports of a completion, each step recording its name and arguments, and which other step still ran as it began. */
function recording() {
  const [calls, running, early, warned] = [[], new Set(), [], []];
  const step = name => async (...args) => {
    if ( running.size ) early.push(`${name} during ${[...running]}`);
    calls.push([name, ...args]);
    // A Trigger's own failure must not reach the Action that raised it.
    if ( REPORTS.includes(name) ) throw new Error(name);
    running.add(name);
    await new Promise(resolve => setImmediate(resolve));
    running.delete(name);
    return RETURNS[name];
  };
  const adapters = Object.fromEntries(Object.entries(ADAPTERS).map(([key, methods]) =>
    [key, Object.fromEntries(methods.map(method => [method, step(`${key}.${method}`)]))]));
  adapters.falling.onReaction = (...args) => { calls.push(["falling.onReaction", ...args]); };
  const steps = Object.fromEntries(Object.entries(COMPLETION_STEPS).map(([name, original]) => {
    assert.equal(typeof original, "function", name);
    return [name, step(name)];
  }));
  const at = name => { const index = calls.findIndex(call => call[0] === name); assert.ok(index >= 0, `${name} ran`); return index; };
  return {calls, early, warned, at, names: () => calls.map(call => call[0]).sort(), argsOf: name => calls[at(name)].slice(1),
    inOrder: (...names) => names.reduce((before, after) => { assert.ok(at(before) < at(after), `${before} before ${after}`); return after; }),
    ports: {game: {}, logger: {warn: (_text, error) => warned.push(error.message)}, automation: {}, endings: {}, ...adapters, steps}};
}

const ACTION_STEPS = ["actionCompletedFollowUps", "afterChaseAction", "applyActionTransformation", "applyItemOutcomes",
  "areas.carry", "areas.create", "areas.move", "areas.reach", "consumeScrollOf", "dying.afterResolution", "dying.droppedBy", "dying.settleDeaths",
  "enchantments.afterResolution", "endBrokenConcentration", "endEarlierConcentration", "endEffectsAfterAction", "endEffectsOnTargets",
  "endEffectsWhenChecked", "endEffectsWhenEscaped", "endFailedConcentration", "endLostConcentration", "endReplacedEffects", "falling.afterResolution",
  "fights.afterResolution", "fights.prepare", "gmPrompts.afterResolution", "grantChosenItems", "grantRests", "markCasterConcentration", "masteries.afterResolution", "mounts.afterResolution", "openLock", "pushes.afterResolution",
  "recordActed", "recordAttackHostility", "recordAttackTurn", "recordCastLevel", "recordDrawnTurn", "recordFreeOption", "recordMagicTurn", "recordQuickened",
  "recordSlotSpell", "releaseHeldSpell", "reportDropped", "reportHealed", "reportReached", "reportTests", "spendAmmunition", "storeHeldSpell", "summons.afterResolution",
  "summons.onDamaged", "swapInitiative", "teleports.afterResolution", "teleports.toMarks"];

test("a completed Action runs every step once, each finished before the next", async () => {
  const run = recording();
  const scroll = {id: "scroll"};
  const result = await afterActionCompleted({resolutionId: "r", options: {action: scroll, actor: "hero"},
    state: {actionDefinition: {scroll: true}, input: {check: "check"}}}, run.ports);
  assert.deepEqual(run.names(), ACTION_STEPS);
  assert.deepEqual(run.early.filter(entry => !entry.endsWith("during fights.afterResolution")), [], "but an Initiative roll of one drawn into the fight is not waited for");
  assert.deepEqual(result, {reported: true}, "its follow-ups hold its creature");
  assert.deepEqual(run.warned.sort(), ["reportDropped", "reportHealed", "reportReached", "reportTests"], "a failed Trigger is told, and stops nothing");

  assert.deepEqual(run.calls.slice(0, 2).map(([name]) => name), ["fights.prepare", "endEarlierConcentration"], "who is unnoticed is read first; then what the Action leaves is not among what it ends");
  run.inOrder("areas.reach", "areas.create", "endFailedConcentration", "dying.afterResolution");
  run.inOrder("dying.afterResolution", "dying.droppedBy", "dying.settleDeaths");
  run.inOrder("pushes.afterResolution", "falling.afterResolution", "dying.settleDeaths");
  for ( const made of ["areas.create", "summons.afterResolution", "enchantments.afterResolution"] ) run.inOrder(made, "endLostConcentration");
  run.inOrder("markCasterConcentration", "endBrokenConcentration", "dying.settleDeaths");
  run.inOrder("endLostConcentration", "dying.settleDeaths", "gmPrompts.afterResolution", "applyItemOutcomes", "reportDropped");
  run.inOrder("applyItemOutcomes", "grantRests", "teleports.toMarks", "reportTests", "actionCompletedFollowUps");

  assert.deepEqual(run.argsOf("dying.settleDeaths"), [["Actor.killed"]]);
  assert.deepEqual(run.argsOf("summons.afterResolution")[0].killed, ["Actor.killed"]);
  assert.deepEqual(run.argsOf("areas.carry")[1], ["summoned"]);
  assert.deepEqual(run.argsOf("reportDropped")[1], ["dropped"]);
  assert.deepEqual(run.argsOf("consumeScrollOf"), [scroll]);
  assert.deepEqual(run.argsOf("endEffectsWhenChecked"), ["hero", "check"]);
  assert.equal(run.argsOf("actionCompletedFollowUps")[0].recharged, run.argsOf("applyItemOutcomes")[1].recharged, "the charges its item rows gave back");
});

test("only a Spell Scroll's Action uses up the Item it was read from", async () => {
  const run = recording();
  await afterActionCompleted({options: {action: {id: "sword"}}, state: {actionDefinition: {}}}, run.ports);
  assert.deepEqual(run.names(), ACTION_STEPS.filter(name => name !== "consumeScrollOf"));
});

test("a completed reaction runs every step of its own once, each finished before the next", async () => {
  const run = recording();
  const sourceEvent = {type: "attack.hit"};
  const state = {sourceEvent, actionDefinition: {tags: ["spell"]}};
  await afterReactionCompleted({resolutionId: "r", state, actor: "guard", initiatorUserId: "ana"}, run.ports);
  assert.deepEqual(run.names(), ["applyItemOutcomes", "areas.reach", "dying.afterResolution", "dying.droppedBy", "dying.settleDeaths",
    "endEffectsAfterAction", "endEffectsOnTargets", "endFailedConcentration", "endReplacedEffects", "falling.onReaction", "fights.afterResolution", "fights.prepare", "grantRests", "masteries.afterResolution", "pushes.afterResolution",
    "raiseActionPoolChanges", "releaseHeldSpell", "reportDropped", "reportHealed", "reportReached", "reportTests", "summons.onDamaged"]);
  assert.deepEqual(run.early.filter(entry => !/during (?:masteries|fights)\.afterResolution$/u.test(entry)), [],
    "an Opportunity Attack's Graze or Topple, or an Initiative roll, is not waited for: the Action it answers waits meanwhile");
  assert.deepEqual(run.argsOf("masteries.afterResolution"), [{state}]);
  assert.deepEqual(run.warned.sort(), [...REPORTS].sort());

  run.inOrder("areas.reach", "pushes.afterResolution");
  run.inOrder("dying.afterResolution", "dying.droppedBy", "endEffectsAfterAction", "dying.settleDeaths", "applyItemOutcomes", "raiseActionPoolChanges");
  run.inOrder("endEffectsOnTargets", "applyItemOutcomes", "reportDropped");

  assert.deepEqual(run.argsOf("dying.settleDeaths"), [["Actor.killed"], sourceEvent], "a parent it stops never settles them");
  assert.deepEqual(run.argsOf("pushes.afterResolution"), [{state, apart: true}]);
  assert.deepEqual(run.argsOf("endEffectsAfterAction")[0], {state, used: true});
  for ( const name of ["endReplacedEffects", "endEffectsOnTargets", "releaseHeldSpell"] ) {
    assert.deepEqual(run.argsOf(name)[0], {options: {actor: "guard"}, state}, name);
  }
  for ( const name of ["applyItemOutcomes", "reportTests", "reportHealed"] ) assert.equal(run.argsOf(name)[0].initiatorUserId, "ana", name);
});

test("the runtime hands both every adapter they use", () => {
  // registerFoundryV14MultiplayerResolution has no harness of its own; its wiring is read from its source.
  const runtime = readFileSync(new URL("../module/resolvers/foundry-multiplayer-runtime.mjs", import.meta.url), "utf8");
  assert.match(runtime, /afterChildCompleted: event => afterReactionCompleted\(event, completionPorts\(\)\)/u);
  assert.match(runtime, /afterCompleted: event => afterActionCompleted\(event, completionPorts\(\)\)/u);
  const ports = runtime.match(/const completionPorts = [^;]+;/u)[0];
  for ( const name of ["game", "logger", "automation", "endings", ...Object.keys(ADAPTERS)] ) assert.match(ports, new RegExp(`\\b${name}[,:}]`, "u"), name);
});

test("the steps after an Action or a reaction get a state Foundry may write into, and leave the settled one alone", async () => {
  const settled = createResolutionState({id: "r", input: {check: {rules: [{id: "one"}]}}});
  const settledRules = settled.input.check.rules;
  assert.ok(Object.isFrozen(settledRules));
  for (const [complete, step] of [[afterActionCompleted, "summons.afterResolution"], [afterReactionCompleted, "dying.afterResolution"]]) {
    const run = recording();
    await complete({resolutionId: "r", options: {}, state: settled}, run.ports);
    const [{state}] = run.argsOf(step);
    state.input.check.rules.push({id: "two"});
    assert.equal(settledRules.length, 1);
  }
});
