import {test} from "node:test";
import assert from "node:assert/strict";
import {increasedAbilities, isStageChange, itemStage, nextStage, stageNames, withIncreasedAbility, withItemStage} from "../module/helpers/item-stages.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";
import {normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {parseFormula} from "../module/helpers/formula.mjs";
import {refreshChanges} from "../module/helpers/pack-refresh.mjs";
import {applyItemOutcomes} from "../module/adapters/foundry-v14-item-outcomes.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

const names = ["Dormant", "Stirring", "Awake"];
const growing = (stage, extra={}) => ({id: "seed", type: "gear", name: "Seed", system: {stages: names, stage}, ...extra});
const bonus = {id: "warm", type: "Modifier", data: {domains: ["save"], valueExpression: {type: "item-stage"}}, predicate: {itemStage: {atLeast: 2}}};
const grow = stage => ({id: "grow", type: "item", item: "granting", outcome: "stage", appliesTo: "source", stage});
const action = effects => ({schemaVersion: 1, id: "action:tend", label: "Tend", costs: {allOf: []}, targeting: {type: "self"}, effects});

test("an Item's stage is its own, else its gear's; one without stages is at none", () => {
  const holder = {}, strike = {id: "strike", type: "action", system: {}, flags: {wildpath: {grantedBy: "seed"}}, parent: holder};
  holder.items = new Map([["seed", growing(2)], ["strike", strike]]);
  assert.deepEqual([itemStage(growing(2)), itemStage(growing(9)), itemStage(growing(null)), itemStage(strike), itemStage({system: {}})], [2, 3, 1, 2, 0]);
  assert.deepEqual([stageNames(strike), stageNames({system: {}})], [names, []]);
  assert.deepEqual([nextStage({change: 1}, 3, 3), nextStage({change: -1}, 3, 3), nextStage({set: 2}, 1, 3)], [3, 2, 2]);
  assert.deepEqual([{change: 1}, {set: 2}, {change: 0}, {set: 0}, {change: 1, set: 2}, {}, null].map(isStageChange), [true, true, false, false, false, false, false]);
});

test("what rules read of a stage is written in for every reader, and a wrong one is still refused", () => {
  const at = stage => withItemStage([bonus], stage)[0];
  assert.deepEqual(at(3).data.valueExpression, {type: "constant", value: 3});
  assert.deepEqual([1, 2, 3].map(stage => evaluatePredicate(at(stage).predicate, {}).ok), [false, true, true]);
  assert.equal(bonus.predicate.itemStage.atLeast, 2, "the stored rule keeps its reading");
  const plain = [{predicate: {bloodied: true}}];
  assert.equal(withItemStage(plain, 2), plain);
  for ( const bad of [{}, {atLeast: "two"}, {below: 2}] ) assert.equal(evaluatePredicate(withItemStage({itemStage: bad}, 2), {}).code, "INVALID_PREDICATE", JSON.stringify(bad));
  assert.deepEqual([evaluatePredicate({itemStage: {atLeast: 1}}, {}).ok, evaluateValueExpression({type: "item-stage"}, {}).value], [false, 0], "no stages");
});

test("a prepared Item reads its gear's stage and stores nothing; its next preparation reads the new one", async t => {
  restoreGlobals(t, ["Item", "foundry", "game", "CONFIG"]);
  globalThis.Item ??= class { prepareBaseData() {} };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const gear = growing(1), stored = {definition: {bonus: {type: "item-stage"}}, ruleElements: [bonus]};
  const item = {type: "action", _source: {system: stored}, system: structuredClone(stored), flags: {wildpath: {grantedBy: "seed"}}, parent: {items: new Map([["seed", gear]])}};
  const base = Object.getPrototypeOf(WildPathItem.prototype);
  base.prepareBaseData ??= () => {};
  for ( const stage of [1, 3] ) {
    gear.system.stage = stage;
    WildPathItem.prototype.prepareBaseData.call(item);
    assert.deepEqual([item.system.definition.bonus.value, evaluatePredicate(item.system.ruleElements[0].predicate, {}).ok], [stage, stage > 1]);
  }
  assert.deepEqual(stored.definition.bonus, {type: "item-stage"});
});

test("a stage row says how the stage changes, on its own Item only", () => {
  const errors = row => validateActionDefinition(action([row])).errors.map(entry => entry.path);
  assert.deepEqual([errors(grow({change: 1})), errors(grow({set: 3}))], [[], []]);
  for ( const stage of [undefined, {}, {change: 0}, {change: 1, set: 1}, {set: "two"}] ) assert.ok(errors(grow(stage)).length, JSON.stringify(stage));
  assert.ok(errors({...grow({change: 1}), item: "held", appliesTo: undefined}).length);
  assert.ok(errors({...grow({change: 1}), outcome: "destroy"}).length, "a stage is a stage row's");
  assert.deepEqual(normalizeActionDefinition(action([grow({change: 1})])).effects[0].stage, {change: 1});
});

test("using the Action moves its Item on, up to its last stage, and says so once; an unidentified one says nothing", async t => {
  restoreGlobals(t, ["game", "ui"]);
  const definition = action([grow({change: 1})]);
  const planned = planStagedActionResolution({id: "resolution:grow", actorSystem: {resources: {}, pools: []},
    action: {id: definition.id, type: "action", name: "Tend", system: {definition}}, source: {actorId: "actor", tokenId: "token"}});
  const itemOutcomes = planned.state.results.itemOutcomes;
  assert.deepEqual(itemOutcomes?.map(entry => [entry.outcome, entry.stage]), [["stage", {change: 1}]]);
  const game = {users: [], i18n: {format: (key, data) => `${key} ${JSON.stringify(data)}`}};
  const use = async seed => {
    const actor = {items: new Map([["seed", seed], ["tend", {id: "tend", type: "action", system: {}, flags: {wildpath: {grantedBy: "seed"}}}]])};
    actor.items[Symbol.iterator] = function* () { yield* this.values(); };
    for ( const item of actor.items ) Object.assign(item, {actor, parent: actor, update: async data => { item.system.stage = data["system.stage"]; }});
    return applyItemOutcomes({options: {actor, action: {id: "tend"}}, state: {results: {itemOutcomes}}}, {fromUuid: async () => null, game});
  };
  const seed = growing(2);
  const [line] = await use(seed);
  assert.match(line, /Stage.*Seed.*Awake/u);
  assert.deepEqual([seed.system.stage, await use(seed), seed.system.stage], [3, [], 3]);
  const hidden = growing(1);
  hidden.system.identified = false;
  assert.deepEqual([await use(hidden), hidden.system.stage], [[], 2]);
});

test("the Builder and formulas offer the stage, and a refresh fills in a compendium Item's", () => {
  const plain = action([]);
  const builder = definitionToBuilder(plain);
  const {definition} = builderToDefinition({requires: {...builder.requires, stage: 2}}, plain);
  assert.deepEqual([definition.requires, definitionToBuilder(definition).requires.stage], [{itemStage: {atLeast: 2}}, 2]);
  assert.deepEqual(parseFormula("stage * 2").expression, {type: "multiply", terms: [{type: "item-stage"}, {type: "constant", value: 2}]});
  const gear = system => ({type: "gear", system, flags: {}});
  assert.deepEqual(refreshChanges(gear({stages: []}), gear({stages: names, recipe: {days: 2}}))?.system, {stages: names, recipe: {days: 2}});
  assert.equal(refreshChanges(gear({stages: ["Mine"], recipe: {days: 9}}), gear({stages: names, recipe: {days: 2}})), null);
});

test("the ability a feat raised is the one its rules and the Actions it brought use; unrecorded, the highest", async t => {
  restoreGlobals(t, ["Item", "foundry", "game", "CONFIG"]);
  globalThis.Item ??= class { prepareBaseData() {} };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  Object.getPrototypeOf(WildPathItem.prototype).prepareBaseData ??= () => {};
  const value = {type: "max", onlyIncreased: true, terms: ["might", "agility"].map(ability => ({type: "ability-score", ability}))};
  const context = {actorSystem: {abilities: {might: {value: 18}, agility: {value: 12}}}};
  const feat = {id: "feat", flags: {wildpath: {}}}, stored = {definition: {bonus: value}, ruleElements: []};
  const item = {type: "action", _source: {system: stored}, system: structuredClone(stored), flags: {wildpath: {grantedBy: "feat"}}, parent: {items: new Map([["feat", feat]])}};
  const score = increases => {
    feat.flags.wildpath.increases = increases;
    item.system = structuredClone(stored);
    WildPathItem.prototype.prepareBaseData.call(item);
    return evaluateValueExpression(item.system.definition.bonus, context).value;
  };
  assert.deepEqual([score(null), score({agility: 1}), score({might: 1}), score({wits: 1})], [18, 12, 18, 18]);
  assert.deepEqual(increasedAbilities({flags: {wildpath: {increases: {might: 0, agility: 2}}}}), ["agility"]);
  const plain = [{data: {value: 1}}];
  assert.equal(withIncreasedAbility(plain, ["might"]), plain);
});
