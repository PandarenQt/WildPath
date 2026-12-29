import {test} from "node:test";
import assert from "node:assert/strict";
import "./fixtures/foundry-actor-globals.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {withCastOptions} from "../module/helpers/cast-options.mjs";
import {discoverActionConfigurationChoices, resolveActionConfiguration, spentSlotLevel} from "../module/helpers/action-configuration.mjs";
import {economyResourcesFromActorResources} from "../module/helpers/action-economy.mjs";
import {startsConcentration} from "../module/helpers/action-definitions.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {atCastLevel} from "../module/helpers/spellcasting.mjs";
import {flagIssues} from "../scripts/content/authored-flags.mjs";

const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const spell = prefix => srdItem(`${prefix}-`).system.definition;
const rule = (domains, value, more={}) => ({schemaVersion: 1, id: `${domains}-${JSON.stringify(value)}`, type: "Modifier", data: {domains: [domains].flat(), ...((typeof value === "object") ? {valueExpression: value} : {value})}, ...more});
function caster(rules=[], items=[], pools=[]) {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "ana", uuid: "Actor.ana", effects: [], statuses: new Set(), flags: {},
    items: [{id: "f", uuid: "Actor.ana.Item.f", type: "feature", system: {active: true, modifiers: [], ruleElements: rules}}, ...items],
    system: {attributes: {prof: 2}, abilities: {}, training: {weapons: [], tools: []}, resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}},
      pools: [...pools, ...[1, 2, 3, 4, 5, 9].map(level => ({id: `spell-slot.${level}`, value: 2, max: 2}))]}});
  actor.allApplicableEffects = () => [];
  return actor;
}
/** A spell cast with a slot of `level`: what it counts as, the slot's own level and what pays. */
function cast(definition, actor, resourceId, choices={}) {
  const resolved = resolveActionConfiguration({definition: withCastOptions(definition, actor), actorSystem: actor.system, choices: {"spell-slot": {resourceId}, ...choices}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  return resolved.configuration;
}
const levels = (definition, actor, level) => {
  const configuration = cast(definition, actor, `spell-slot.${level}`);
  assert.ok(configuration.selectedPaymentPlan.resources.some(entry => entry.resourceId === `spell-slot.${level}`), "the slot spent is the one chosen");
  return [configuration.castingLevel, spentSlotLevel(configuration)];
};
const dice = configuration => configuration.effectiveDefinition.damage[0].expression;

test("castingLevel: a spell counts as cast higher, its dice too, while the slot spent stays the same", () => {
  const fireball = spell("fireball");
  assert.deepEqual(levels(fireball, caster(), 3), [3, 3], "without a rule");
  const raised = caster([rule("castingLevel", 1)]);
  assert.deepEqual([levels(fireball, raised, 3), levels(fireball, raised, 4), levels(fireball, raised, 9)], [[4, 3], [5, 4], [9, 9]]);
  assert.deepEqual(dice(cast(fireball, raised, "spell-slot.3")), dice(cast(fireball, caster(), "spell-slot.4")));
  assert.deepEqual(levels(fireball, caster([rule("castingLevel", 1, {predicate: {tagsAll: ["school:illusion"]}})]), 3), [3, 3], "another school");
  // As if cast with a slot of level 5, a higher one as it is.
  const five = {type: "max", terms: [{type: "constant", value: 0}, {type: "subtract", left: {type: "constant", value: 5}, right: {type: "context", path: "castLevel"}}]};
  assert.deepEqual([3, 4, 9].map(level => levels(fireball, caster([rule("castingLevel", five)]), level)), [[5, 3], [5, 4], [9, 9]]);
  assert.deepEqual(levels(fireball, caster([rule("all", 2)]), 3), [3, 3], "a Modifier on every roll is none");
});

test("castingLevel.ceiling holds a spell down, never below its own level; castingLevel.slot needs a slot", () => {
  const fireball = spell("fireball");
  const held = caster([rule("castingLevel", 1), rule("castingLevel.ceiling", 4), rule("castingLevel.ceiling", 1, {id: "low", predicate: {tagsAny: ["school:illusion"]}})]);
  assert.deepEqual([3, 4, 5].map(level => levels(fireball, held, level)), [[4, 3], [4, 4], [4, 5]]);
  assert.deepEqual(levels(fireball, caster([rule("castingLevel.ceiling", 1)]), 5), [3, 5]);
  const free = {id: "free", type: "feature", name: "Free", system: {active: true, ruleElements: []}, flags: {wildpath: {castOption: {slot: true, cost: {capability: "gems", amount: 1}}}}};
  const paid = actor => cast(fireball, actor, "gems").castingLevel;
  const gems = [{id: "gems", value: 1, max: 1}];
  assert.deepEqual([levels(fireball, caster([rule("castingLevel.slot", 2)]), 3), paid(caster([rule("castingLevel.slot", 2)], [free], gems)), paid(caster([rule("castingLevel", 2)], [free], gems))],
    [[5, 3], 3, 5]);
});

test("castingLevel: a level of a cast's own stays, a released spell does not count twice, the bar shows the slot", () => {
  const fireball = spell("fireball"), raised = caster([rule("castingLevel", 1)]);
  const fixed = more => ({...fireball, configuration: [{id: "spell-slot", type: "select-one", options: [{id: "level-3", label: "3", value: 3, metadata: {castingLevel: 3}}], ...more}]});
  const level = definition => withCastOptions(definition, raised).configuration[0].options[0].metadata.castingLevel;
  assert.equal(level(fixed({fromCast: true})), 3);
  const asked = definition => discoverActionConfigurationChoices({definition, actorSystem: raised.system, resources: economyResourcesFromActorResources(raised.system)}).requests[0];
  assert.deepEqual(asked(atCastLevel(withCastOptions(fireball, raised), 4)).options.map(option => option.metadata.castingLevel), [4]);
  const request = asked(withCastOptions(fireball, raised));
  assert.deepEqual(request.options.map(option => [option.metadata.slotLevel, option.metadata.castingLevel]), [[3, 4], [4, 5], [5, 6], [9, 9]].map(([slot, as]) => [slot === as ? undefined : slot, as]));
});

test("an always cast option casts a spell without concentration, for its own length or another", () => {
  const steady = (effects, when={tagsAll: ["spell"]}) => ({id: "steady", type: "feature", name: "Steady", system: {active: true, ruleElements: []}, flags: {wildpath: {castOption: {always: true, when, effects}}}});
  const hold = spell("hold-person");
  assert.equal(startsConcentration(withCastOptions(hold, caster())), true);
  const free = withCastOptions(hold, caster([], [steady([{type: "set-duration", concentration: false}])]));
  assert.equal(startsConcentration(free), false);
  assert.deepEqual(free.effects.map(effect => effect.duration), hold.effects.map(effect => effect.duration), "its own length");
  assert.equal(free.configuration.length, hold.configuration.length, "nothing is asked");
  assert.equal(startsConcentration(hold), true, "the spell itself is left alone");
  const short = withCastOptions(hold, caster([], [steady([{type: "set-duration", concentration: false, duration: {value: 3, units: "rounds"}}])]));
  assert.ok(short.effects.filter(effect => effect.duration).every(effect => (effect.duration.value === 3) && (effect.duration.units === "rounds")));
  assert.equal(startsConcentration(withCastOptions(hold, caster([], [steady([{type: "set-duration", concentration: false}], {tagsAll: ["school:illusion"]})]))), true);
  assert.deepEqual(flagIssues({castOption: {always: true, effects: [{type: "set-duration", concentration: false}]}}), []);
  assert.match(flagIssues({castOption: {always: true, effects: [{type: "set-duration", duration: {value: 1, units: "hours"}}]}}).join(), /concentration false/);
});

test("ruleIssues: the new domains are accepted", () => {
  assert.deepEqual(ruleIssues([rule("castingLevel", 1), rule("castingLevel.slot", 1), rule("castingLevel.ceiling", 5)]), []);
});
