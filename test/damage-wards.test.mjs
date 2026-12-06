import {test} from "node:test";
import assert from "node:assert/strict";
import {collectRuleElementContributions, damageProfileFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {adjustDamageResult} from "../module/resolvers/damage-adjustment-resolver.mjs";
import {resolveDamageTargets} from "../module/resolvers/damage-resolver.mjs";
import {planDamageDurabilityMutations} from "../module/resolvers/damage-durability-resolver.mjs";
import {resolveActionDamage} from "../module/resolvers/action-resolver.mjs";
import {convertItem, effectRules, wardAnswer, wornWhile} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap framework 11: damage wards fed by rules. DamageReduction takes an amount off before Resistance; DamageAbsorption
// sends damage to a pool first and spends it. Synthetic rules and wording, our own.

const heavyMaster = {id: "ham", type: "DamageReduction", predicate: {wearing: {heavy: true}},
  data: {amount: {type: "proficiency-bonus"}, damageTypes: ["bludgeoning", "piercing", "slashing"]}};
const wearer = heavy => ({items: heavy ? [{type: "gear", system: {active: true, armor: "heavy"}}] : []});
const hit = (...components) => ({ok: true, components, total: components.reduce((sum, entry) => sum + entry.amount, 0)});

test("DamageReduction takes its worked-out amount off its types, before Resistance, while its predicate holds", () => {
  const context = heavy => ({actor: wearer(heavy), actorSystem: {attributes: {prof: 3}}});
  const profile = damageProfileFromRuleElements([{ruleElements: [heavyMaster,
    {id: "tough", type: "GrantResistance", data: {damageTypes: ["slashing"]}}]}], context(true));
  assert.deepEqual(profile.reductions.map(({amount, damageTypes}) => ({amount, damageTypes})),
    [{amount: 3, damageTypes: ["bludgeoning", "piercing", "slashing"]}]);
  // 10 Slashing less 3 is 7, halved to 3; the Fire is left whole.
  const adjusted = adjustDamageResult(hit({id: "axe", amount: 10, damageType: "slashing"}, {id: "flame", amount: 4, damageType: "fire"}), profile);
  assert.deepEqual(adjusted.damageResult.byDamageType, {slashing: 3, fire: 4});

  // Not wearing Heavy armor: no reduction at all.
  assert.deepEqual(damageProfileFromRuleElements([{ruleElements: [heavyMaster]}], context(false)), null);
  // A number is its own amount; an amount it can't work out is refused.
  assert.equal(collectRuleElementContributions({ruleElements: [{id: "plate", type: "DamageReduction", data: {amount: 2}}]})
    .contributions.damageAdjustments.reductions[0].amount, 2);
  assert.equal(collectRuleElementContributions({ruleElements: [{id: "bad", type: "DamageReduction",
    data: {amount: {type: "nothing"}}}]}).ok, false);
});

test("an attackOnly DamageReduction reduces only damage an attack's hit dealt", () => {
  const profile = damageProfileFromRuleElements([{ruleElements: [{id: "ham", type: "DamageReduction",
    data: {amount: 3, damageTypes: ["bludgeoning"], attackOnly: true}}]}], {});
  const fall = adjustDamageResult(hit({id: "fall", amount: 10, damageType: "bludgeoning"}), profile);
  assert.equal(fall.damageResult.total, 10);
  const mace = adjustDamageResult({...hit({id: "mace", amount: 10, damageType: "bludgeoning"}), context: {attackHit: true}}, profile);
  assert.equal(mace.damageResult.total, 7);

  // The action resolver marks an attack's damage so, and nothing else's.
  const target = {id: "knight", actorId: "actor-knight"};
  const damage = {components: [{id: "mace", amount: 10, damageType: "bludgeoning"}]};
  const actionContext = {action: {id: "swing"}, source: {id: "ogre"}, targets: [target]};
  const struck = resolveActionDamage({damage, actionContext,
    attackResolution: {hits: [{target, targetContext: {target, selected: true}}], misses: []}});
  assert.equal(struck.results[0].context.attackHit, true);
  const fallen = resolveActionDamage({damage: {...damage, targets: [target]}, actionContext});
  assert.equal(fallen.results[0].context.attackHit, undefined);
});

const ward = {id: "ward", type: "DamageAbsorption", data: {pool: "arcane-ward"}};
const mage = value => ({resources: {health: {value: 20, max: 20}}, pools: [{id: "arcane-ward", value, max: 13}]});
const plan = ({wardValue, darts, rules=[ward], profile=null, amount=4, damageType="force"}) => {
  const system = mage(wardValue);
  const damageResolution = resolveDamageTargets({components: [{id: "force", amount, damageType}],
    targetContexts: [{target: {id: "mage", actorId: "actor-mage"}, instances: darts}]});
  return planDamageDurabilityMutations({damageResolution, targetSystems: {"actor:actor-mage": system},
    adjustmentProfiles: {"actor:actor-mage": profile ?? damageProfileFromRuleElements([{ruleElements: rules}], {actorSystem: system})}});
};

test("DamageAbsorption sends damage to its pool first and spends the pool by what it took", () => {
  const profile = damageProfileFromRuleElements([{ruleElements: [ward]}], {actorSystem: mage(6)});
  assert.equal(profile.absorptions[0].amount, 6);
  assert.equal(profile.absorptions[0].metadata.fromPool, "arcane-ward");

  // One 4-damage hit on a 6-point ward: the ward takes it all and drops to 2; the mage's health is untouched.
  const once = plan({wardValue: 6, darts: 1});
  assert.equal(once.ok, true);
  assert.deepEqual(once.mutationPlans.map(entry => [entry.type, entry.plan.updates]), [
    ["durabilityDamage", {}],
    ["durabilityAbsorption", {"system.pools.0.value": 2}]]);

  // Three darts of 4 on that ward: 4, then the 2 left (2 reach the mage), then nothing (4 reach the mage).
  const darts = plan({wardValue: 6, darts: 3});
  assert.deepEqual(darts.mutationPlans.map(entry => [entry.type, entry.plan.updates]), [
    ["durabilityDamage", {}],
    ["durabilityAbsorption", {"system.pools.0.value": 2}],
    ["durabilityDamage", {"system.resources.health.value": 18}],
    ["durabilityAbsorption", {"system.pools.0.value": 0}],
    ["durabilityDamage", {"system.resources.health.value": 14}]]);

  // Two rules naming one ward share it: 10 on a 6-point ward is 6 to the ward (spent to 0, not -6) and 4 to the mage.
  const twice = plan({wardValue: 6, darts: 1, amount: 10, rules: [ward, {...ward, id: "ward-again"}]});
  assert.deepEqual(twice.mutationPlans.map(entry => entry.plan.updates),
    [{"system.resources.health.value": 16}, {"system.pools.0.value": 0}]);
  // A fire-only rule first on that ward leaves a cold hit to the broader rule after it.
  const fireFirst = plan({wardValue: 6, darts: 1, damageType: "cold",
    rules: [{...ward, id: "ward-fire", data: {pool: "arcane-ward", damageTypes: ["fire"]}}, ward]});
  assert.deepEqual(fireFirst.mutationPlans.map(entry => entry.plan.updates), [{}, {"system.pools.0.value": 2}]);
  // Two typed rules on one ward each take from what the other left: 4 fire and 4 cold on a 6-point ward.
  const system = mage(6);
  const both = planDamageDurabilityMutations({targetSystems: {"actor:actor-mage": system},
    damageResolution: resolveDamageTargets({components: [{id: "f", amount: 4, damageType: "fire"}, {id: "c", amount: 4, damageType: "cold"}],
      targets: [{id: "mage", actorId: "actor-mage"}]}),
    adjustmentProfiles: {"actor:actor-mage": damageProfileFromRuleElements([{ruleElements: [
      {...ward, id: "ward-fire", data: {pool: "arcane-ward", damageTypes: ["fire"]}},
      {...ward, id: "ward-cold", data: {pool: "arcane-ward", damageTypes: ["cold"]}}]}], {actorSystem: system})}});
  assert.deepEqual(both.mutationPlans.map(entry => entry.plan.updates),
    [{"system.resources.health.value": 18}, {"system.pools.0.value": 2}, {"system.pools.0.value": 0}]);

  // An empty ward takes nothing.
  assert.deepEqual(plan({wardValue: 0, darts: 1}).mutationPlans.map(entry => entry.type), ["durabilityDamage"]);

  // A ward of another type only; a pool its creature lacks, or no pool named, is refused.
  const typed = damageProfileFromRuleElements([{ruleElements: [{...ward, data: {pool: "arcane-ward", damageTypes: ["fire"]}}]}],
    {actorSystem: mage(6)});
  assert.deepEqual(plan({wardValue: 6, darts: 1, profile: typed}).mutationPlans.map(entry => entry.type), ["durabilityDamage"]);
  assert.equal(collectRuleElementContributions({ruleElements: [ward], context: {actorSystem: {pools: []}}}).ok, false);
  assert.equal(collectRuleElementContributions({ruleElements: [{id: "none", type: "DamageAbsorption", data: {}}]}).ok, false);
});

test("an absorption without a pool still heals its resource", () => {
  const damageResolution = resolveDamageTargets({components: [{id: "flame", amount: 10, damageType: "fire"}],
    targets: [{id: "salamander", actorId: "actor-salamander"}]});
  const result = planDamageDurabilityMutations({damageResolution,
    targetSystems: {"actor:actor-salamander": {resources: {health: {value: 10, max: 20}}, pools: []}},
    adjustmentProfiles: {"actor:actor-salamander": {absorptions: [{id: "feed", damageTypes: ["fire"], amount: 4, resourceId: "health"}]}}});
  assert.deepEqual(result.mutationPlans.map(entry => entry.plan.updates),
    [{"system.resources.health.value": 4}, {"system.resources.health.value": 8}]);
});

test("another creature's pool (absorptionsByTarget with a payer) takes what the creature's own ward of that id left, spent on its payer", () => {
  // The mage's own 5-point ward takes 5 of 8; the bystander's ward of the same id is its own pool and takes the 3 left.
  const system = mage(5);
  const bystander = {resources: {health: {value: 20, max: 20}}, pools: [{id: "arcane-ward", value: 10, max: 10}]};
  const payer = {id: "bystander", actorId: "actor-bystander"};
  const result = planDamageDurabilityMutations({
    damageResolution: resolveDamageTargets({components: [{id: "force", amount: 8, damageType: "force"}],
      targetContexts: [{target: {id: "mage", actorId: "actor-mage"}, instances: 2}]}),
    targetSystems: {"actor:actor-mage": system, "actor:actor-bystander": bystander},
    adjustmentProfiles: {"actor:actor-mage": damageProfileFromRuleElements([{ruleElements: [ward]}], {actorSystem: system})},
    absorptionsByTarget: {"actor:actor-mage": [{id: "projected", type: "flat", amount: 0, metadata: {fromPool: "arcane-ward", payer}}]}});
  assert.deepEqual(result.mutationPlans.map(entry => [entry.type, entry.target.id, entry.plan.updates]), [
    ["durabilityDamage", "mage", {}],
    ["durabilityAbsorption", "mage", {"system.pools.0.value": 0}],
    ["durabilityAbsorption", "bystander", {"system.pools.0.value": 7}],
    // Its second hit (another dart) is not the Reaction's: the mage's spent ward takes nothing and it loses 8.
    ["durabilityDamage", "mage", {"system.resources.health.value": 12}]]);
  assert.equal(bystander.pools[0].value, 10, "the snapshot given is not changed");
});

test("a pool absorption whose payer is the creature damaged is its own ward's pool, counted once", () => {
  // The mage's 5-point ward and a reaction sending its damage to that same pool: 5 of 8 absorbed, not 8.
  const system = mage(5);
  const result = planDamageDurabilityMutations({
    damageResolution: resolveDamageTargets({components: [{id: "force", amount: 8, damageType: "force"}],
      targetContexts: [{target: {id: "mage", actorId: "actor-mage"}}]}),
    targetSystems: {"actor:actor-mage": system},
    adjustmentProfiles: {"actor:actor-mage": damageProfileFromRuleElements([{ruleElements: [ward]}], {actorSystem: system})},
    absorptionsByTarget: {"actor:actor-mage": [{id: "self-ward", type: "flat", amount: 0,
      metadata: {fromPool: "arcane-ward", payer: {id: "mage", actorId: "actor-mage"}}}]}});
  assert.deepEqual(result.mutationPlans.map(entry => [entry.type, entry.target.id, entry.plan.updates]), [
    ["durabilityDamage", "mage", {"system.resources.health.value": 17}],
    ["durabilityAbsorption", "mage", {"system.pools.0.value": 0}]]);
});

test("wornWhile reads the armor a rule holds only in", () => {
  assertReads(wornWhile, {reads: [
    {text: "While you're wearing Heavy armor, damage you take is reduced.", expected: {wearing: {heavy: true}}},
    {text: "while you are wearing armor, you gain a bonus", expected: {wearing: {armor: true}}}
  ], misses: [
    {text: "While you aren't wearing armor, your AC equals 10 plus your Dexterity modifier."},
    {text: "You have Heavy armor training."}
  ]});
});

const change = (key, value) => ({key, value, type: "add"});
const read = ({changes, text=""}) => {
  const notes = [];
  const rules = effectRules({name: "Test", transfer: true, changes}, notes, {text});
  return {rules: rules.map(({type, predicate, data}) => ({type, ...(predicate ? {predicate} : {}), data})), notes};
};

test("the converter reads dnd5e's negative damage amounts as one DamageReduction per amount", () => {
  const physical = ["bludgeoning", "piercing", "slashing"].map(type => change(`system.traits.dm.amount.${type}`, "-@prof"));
  assert.deepEqual(read({changes: physical, text: "When an attack hits you while you're wearing Heavy armor, its damage is less."}),
    {rules: [{type: "DamageReduction", predicate: {wearing: {heavy: true}},
      data: {amount: {type: "proficiency-bonus"}, damageTypes: ["bludgeoning", "piercing", "slashing"]}}], notes: []});
  // Only text naming an attack's hit limits it to attacks.
  assert.deepEqual(read({changes: physical, text: "When you're hit by an attack while you're wearing Heavy armor, that damage is less."}),
    {rules: [{type: "DamageReduction", predicate: {wearing: {heavy: true}},
      data: {amount: {type: "proficiency-bonus"}, damageTypes: ["bludgeoning", "piercing", "slashing"], attackOnly: true}}], notes: []});
  assert.deepEqual(read({changes: [change("system.traits.dm.amount.fire", "-3"), change("system.traits.dm.amount.cold", "-@prof")]}),
    {rules: [{type: "DamageReduction", data: {amount: {type: "constant", value: 3}, damageTypes: ["fire"]}},
      {type: "DamageReduction", data: {amount: {type: "proficiency-bonus"}, damageTypes: ["cold"]}}], notes: []});

  // More damage, or a reduction against nonmagical weapons only (damage is not marked magical), is not read.
  assert.deepEqual(read({changes: [change("system.traits.dm.amount.fire", "2")]}).rules, []);
  assert.deepEqual(read({changes: physical.slice(0, 1), text: "from nonmagical weapons is reduced by 3"}).notes,
    ['effect: "Test" change system.traits.dm.amount.bludgeoning (add) not converted']);
});

// Our own wording, in the shape a ward sent to another creature's damage takes (Projected Ward's).
const SHELL = "When a creature you can see within 20 feet of you takes damage, you can take a Reaction to cause your Spirit Shell to absorb that damage.";
const shellWard = {event: "damage.applied", match: {phase: "before"}, triggerPredicate: {all: [{equals: {path: "toTarget.{self}.sees", value: true}},
  {atMost: {path: "toTarget.{self}.distance", value: 20}}, {not: {equals: {path: "toTarget.{self}.self", value: true}}}]},
absorbs: {pool: "spirit-shell"}, protects: "target"};

test("wardAnswer reads a reaction sending another creature's damage to a pool of its own", () => {
  assertReads(wardAnswer, {reads: [
    {name: "a creature, take a Reaction, cause", text: `${SHELL} If the shell runs dry, the creature takes the rest.`, expected: shellWard},
    {name: "use your reaction, have, a name in two words", text: "When another creature that you can see within 30 feet of yourself takes damage,"
      + " you can use your reaction to have your Glass Aegis absorb the damage.",
    expected: {...shellWard, triggerPredicate: {all: [shellWard.triggerPredicate.all[0], {atMost: {path: "toTarget.{self}.distance", value: 30}},
      shellWard.triggerPredicate.all[2]]}, absorbs: {pool: "glass-aegis"}}}
  ], misses: [
    {name: "its own damage", text: "When you take damage, you can take a Reaction to cause your Spirit Shell to absorb that damage."},
    {name: "no distance", text: "When a creature you can see takes damage, you can take a Reaction to cause your Spirit Shell to absorb that damage."},
    {name: "reduced, not absorbed", text: "When a creature you can see within 20 feet of you takes damage, you can take a Reaction to reduce that damage."}
  ]});
});

test("a reaction feature with that wording converts to a Reaction whose rider sends the damage to its pool", () => {
  const result = convertItem({_id: "shellward0000000", name: "Shell Ward", type: "feat", img: "icons/svg/shield.svg", effects: [],
    system: {source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: "shell-ward", description: {value: `<p>${SHELL}</p>`},
      activities: {a: {_id: "actshellward0000", type: "utility", name: "", sort: 0, activation: {type: "reaction", override: false, condition: ""},
        range: {override: false, units: "self"}, target: {override: false, prompt: false, template: {contiguous: false, units: "ft", type: ""},
          affects: {choice: false, type: "creature", count: "1"}}, effects: [], consumption: {targets: []}}}}});
  const [item] = result.items;
  const definition = item.system.definition;
  assert.deepEqual([definition.rider, definition.targeting, definition.costs.allOf.map(cost => cost.capability)],
    [{absorbFromPool: {pool: "spirit-shell"}, protects: "target"}, {type: "self"}, ["reaction"]]);
  const [trigger] = item.system.ruleElements.filter(rule => rule.type === "Trigger");
  assert.deepEqual([trigger.data.event, trigger.data.match, trigger.data.triggerPredicate], ["damage.applied", {phase: "before"},
    shellWard.triggerPredicate]);
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  assert.deepEqual(item.flags.wildpath.conversion.notes, [], "nothing left by hand");
});
