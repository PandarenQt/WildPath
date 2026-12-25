import assert from "node:assert/strict";
import {test} from "node:test";
import {actionDefinitionActivationCost, actionDefinitionFromItem, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {resolveActorResourcePayment, withResourceRestores} from "../module/resolvers/resource-resolver.mjs";
import {builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {problemsOf} from "../scripts/content/authored.mjs";

const ACTION = {allOf: [{capability: "action", amount: 1}]};

/* An Action taken in place of one attack (`replacesAttack`) */

const horn = {schemaVersion: 1, id: "action:horn", label: "Horn", costs: ACTION, targeting: {type: "none"}, replacesAttack: true};
const fighter = {getExtraAttacks: () => ["extra-attack"], system: {pools: [{id: "extra-attack", label: "Extra", value: 0, max: 1}]}};
const read = (definition, actor) => actionDefinitionFromItem({id: "horn", type: "action", name: "Horn", actor, system: {definition}}).definition;
const system = (action, extra) => ({resources: {action: {value: action, max: 1}}, pools: [{id: "extra-attack", label: "Extra", value: extra, max: 1}]});

test("an Action that replaces an attack takes the Action first, leaving the attacks, or one attack left", () => {
  const definition = read(horn, fighter);
  const pay = actorSystem => resolveActorResourcePayment({actorSystem, cost: actionDefinitionActivationCost(definition)});
  const first = pay(system(1, 0));
  assert.deepEqual(first.paymentPlan.resources.map(entry => entry.capability), ["action"]);
  assert.equal(withResourceRestores(system(1, 0), first.mutationPlan, definition.restores).updates["system.pools.0.value"], 1);
  const later = pay(system(0, 1));
  assert.equal(later.ok, true);
  assert.equal(withResourceRestores(system(0, 1), later.mutationPlan, definition.restores).updates["system.pools.0.value"], 0);
  assert.equal(pay(system(0, 0)).ok, false, "nothing left to replace");
});

test("without Extra Attack it costs its Action, and without the flag nothing changes", () => {
  assert.equal(read(horn, null).restores, undefined);
  assert.deepEqual(read(horn, null).costs.allOf.map(cost => cost.capability), ["action"]);
  const {replacesAttack: _flag, ...plain} = horn;
  assert.equal(read(plain, fighter).restores, undefined);
  assert.equal("replacesAttack" in read(plain, fighter), false);
});

test("replacesAttack is refused by name when it isn't true on an Action costing one Action", () => {
  assert.equal(validateActionDefinition(horn).ok, true);
  for ( const bad of [{replacesAttack: "yes"}, {costs: {allOf: [{capability: "bonusAction", amount: 1}]}}, {costs: {allOf: []}}] ) {
    assert.deepEqual(validateActionDefinition({...horn, ...bad}).errors.map(entry => entry.path), ["replacesAttack"]);
  }
});

test("the Builder shows and writes replacesAttack", () => {
  assert.equal(definitionToBuilder(horn).sequence.replacesAttack, true);
  const {replacesAttack: _flag, ...plain} = horn;
  const on = builderToDefinition({sequence: {...definitionToBuilder(plain).sequence, replacesAttack: true}}, plain);
  assert.equal(on.definition.replacesAttack, true);
  const off = builderToDefinition({sequence: {...definitionToBuilder(horn).sequence, replacesAttack: false}}, horn);
  assert.equal(Boolean(off.definition.replacesAttack), false);
});

/* A chosen type reaches a rider's damage */

test("replaceDamageType reaches the damage a reaction's rider adds, by its id or all of it", () => {
  const rider = type => ({schemaVersion: 1, id: "action:brand", label: "Brand", costs: {allOf: []}, targeting: {type: "none"},
    rider: {damage: [{id: "brand", damageType: "fire", expression: {type: "dice", number: 1, faces: 6}},
      {id: "other", damageType: "fire", expression: {type: "dice", number: 1, faces: 4}}]},
    configuration: [{id: "kind", type: "damage-type", required: true, allowedDamageTypes: ["cold", "acid"],
      effects: [{type: "replaceDamageType", damageTypeChoiceId: "kind", ...type}]}]});
  const types = definition => {
    const result = resolveActionConfiguration({definition, actorSystem: {resources: {}, pools: []}, choices: {kind: "cold"}});
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    return result.configuration.effectiveDefinition.rider.damage.map(component => component.damageType);
  };
  assert.deepEqual(types(rider({componentIds: ["brand"]})), ["cold", "fire"]);
  assert.deepEqual(types(rider({})), ["cold", "cold"]);
});

/* A chosen number in an effect's rules */

const glow = (options, ruleElements) => ({schemaVersion: 1, id: "action:glow", label: "Glow", costs: {allOf: []}, targeting: {type: "self"},
  configuration: [{id: "n", type: "select-one", required: true, options: options.map(value => ({id: `o${value}`, label: `${value}`, value})),
    effects: [{type: "bindChoice"}]}],
  effects: [{id: "glow", type: "effect", name: "Glow", duration: {value: 1, units: "minutes"}, ruleElements}]});
const N = "{{n}}";
const RULES = [
  {id: "light", type: "GrantLight", data: {bright: N, dim: {type: "constant", value: N}}},
  {id: "sense", type: "GrantSense", data: {sense: "darkvision", range: N}},
  {id: "bonus", type: "Modifier", data: {domains: ["check"], value: N}, predicate: {atLeast: {path: "actor.system.level", value: N}}},
  {id: "dice", type: "ExtraDamage", data: {domains: ["damage"], damageType: "fire", expression: {type: "dice", number: N, faces: 6}}},
  {id: "nested", type: "Trigger", data: {kind: "automation", event: "turn.started", match: {}, action: {schemaVersion: 1, id: "action:mend",
    label: "Mend", costs: {allOf: []}, targeting: {type: "self"}, healing: [{id: "h", expression: {type: "constant", value: N}}]}}}
];
const choose = (definition, choice) => resolveActionConfiguration({definition, actorSystem: {resources: {}, pools: []}, choices: {n: choice}});
const authored = definition => problemsOf([{name: "Glow", system: {definition}}]);

test("a choice of numbers binds a number anywhere in an effect's rules, nested Triggers included", () => {
  const definition = glow(["2", "4"], RULES);
  assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));
  assert.deepEqual(authored(definition), []);
  const result = choose(definition, "o4");
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const [light, sense, bonus, dice, nested] = result.configuration.effectiveDefinition.effects[0].ruleElements;
  assert.deepEqual([light.data.bright, light.data.dim.value, sense.data.range, bonus.data.value, bonus.predicate.atLeast.value,
    dice.data.expression.number, nested.data.action.healing[0].expression.value], [4, 4, 4, 4, 4, 4, 4]);
});

test("a choice of words is still refused where a number stands", () => {
  const words = glow(["red", "4"], RULES);
  assert.equal(validateActionDefinition(words).ok, false, "its predicate's number");
  assert.ok(authored(glow(["red", "4"], [RULES[0]])).length > 0);
  assert.ok(authored(glow(["2"], [{...RULES[0], data: {bright: "{{other}}"}}])).length > 0, "a token nothing binds");
});

test("a bound number its rule can't use refuses the use by its choice's name", () => {
  const definition = glow(["2", "0"], [{id: "nested", type: "Trigger", data: {kind: "automation", event: "turn.started", match: {},
    action: {schemaVersion: 1, id: "action:mend", label: "Mend", costs: {allOf: []}, targeting: {type: "none"}, rider: {rerollDamage: {count: N}}}}}]);
  const good = choose(definition, "o2");
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  const bad = choose(definition, "o0");
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].choiceId, "n");
  assert.match(bad.errors[0].reason, /Glow/);
});

test("a number compared as text stays text", () => {
  const definition = glow(["2", "4"], [{id: "bonus", type: "Modifier", data: {domains: ["check"], value: N}, predicate: {equals: {path: "x", value: N}}}]);
  const [rule] = choose(definition, "o4").configuration.effectiveDefinition.effects[0].ruleElements;
  assert.deepEqual([rule.data.value, rule.predicate.equals.value], [4, "4"]);
});
