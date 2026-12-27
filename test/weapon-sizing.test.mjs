import {test} from "node:test";
import assert from "node:assert/strict";
import {CREATURE_SIZES} from "../module/helpers/grid-footprints.mjs";
import {
  WEAPON_DAMAGE_SCALING_CATEGORIES,
  WEAPON_SIZE_POLICY_IDS,
  createWeaponSizeContext,
  getOversizedWeaponDamageMultiplier,
  resolveWeaponDamageScaling
} from "../module/helpers/weapon-sizing.mjs";

test("oversized weapon damage multipliers account for every standard size category", () => {
  assert.equal(getOversizedWeaponDamageMultiplier(CREATURE_SIZES.TINY), 1);
  assert.equal(getOversizedWeaponDamageMultiplier(CREATURE_SIZES.SMALL), 1);
  assert.equal(getOversizedWeaponDamageMultiplier(CREATURE_SIZES.MEDIUM), 1);
  assert.equal(getOversizedWeaponDamageMultiplier(CREATURE_SIZES.LARGE), 2);
  assert.equal(getOversizedWeaponDamageMultiplier(CREATURE_SIZES.HUGE), 3);
  assert.equal(getOversizedWeaponDamageMultiplier(CREATURE_SIZES.GARGANTUAN), 4);
});

test("2014 WeaponSizePolicy scales only explicitly weapon-size-scalable damage dice", () => {
  const result = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWielderSize: CREATURE_SIZES.HUGE,
    effectiveWeaponSize: CREATURE_SIZES.HUGE,
    damageComponents: [
      component("base", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE),
      component("fire", 1, 6, "fire")
    ]
  });

  assert.equal(result.multiplier, 3);
  assert.deepEqual(diceOf(result.scaledComponents, "base"), {number: 3, faces: 8});
  assert.deepEqual(diceOf(result.scaledComponents, "fire"), {number: 1, faces: 6});
  assert.deepEqual(result.baseComponents.map(component => component.id), ["base"]);
  assert.deepEqual(result.unscaledComponents.map(component => component.id), ["fire"]);
});

test("weapon-size scaling handles Large, Huge, Gargantuan, and multiple base dice", () => {
  const large = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWeaponSize: CREATURE_SIZES.LARGE,
    damageComponents: [component("greatsword", 2, 6, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]
  });
  const huge = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWeaponSize: CREATURE_SIZES.HUGE,
    damageComponents: [component("greatsword", 2, 6, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]
  });
  const gargantuan = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWeaponSize: CREATURE_SIZES.GARGANTUAN,
    damageComponents: [component("greatsword", 2, 6, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]
  });

  assert.deepEqual(diceOf(large.scaledComponents, "greatsword"), {number: 4, faces: 6});
  assert.deepEqual(diceOf(huge.scaledComponents, "greatsword"), {number: 6, faces: 6});
  assert.deepEqual(diceOf(gargantuan.scaledComponents, "greatsword"), {number: 8, faces: 6});
});

test("a ruleset stored as {id} scales as its id does", () => {
  const scaled = ruleset => resolveWeaponDamageScaling({
    ruleset,
    effectiveWeaponSize: CREATURE_SIZES.LARGE,
    damageComponents: [component("base", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]
  });
  for ( const id of Object.values(WEAPON_SIZE_POLICY_IDS) ) {
    assert.deepEqual(scaled({id}), {...scaled(id), ruleset: {id}});
  }
  assert.equal(scaled({id: WEAPON_SIZE_POLICY_IDS.RULES_2024}).multiplier, 1);
});

test("additional components scale only when their metadata opts in", () => {
  const result = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWeaponSize: CREATURE_SIZES.LARGE,
    damageComponents: [
      component("slashing", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE),
      component("fire", 1, 6, "fire", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)
    ]
  });

  assert.deepEqual(diceOf(result.scaledComponents, "slashing"), {number: 2, faces: 8});
  assert.deepEqual(diceOf(result.scaledComponents, "fire"), {number: 2, faces: 6});
});

test("natural weapons and unchanged carried weapons do not scale automatically", () => {
  const natural = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWielderSize: CREATURE_SIZES.HUGE,
    effectiveWeaponSize: CREATURE_SIZES.HUGE,
    weapon: {kind: "natural"},
    damageComponents: [component("bite", 2, 10, "piercing")]
  });
  const enlargedActorOnly = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWielderSize: CREATURE_SIZES.LARGE,
    effectiveWeaponSize: CREATURE_SIZES.MEDIUM,
    damageComponents: [component("longsword", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]
  });
  const actorAndWeaponEnlarged = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWielderSize: CREATURE_SIZES.LARGE,
    effectiveWeaponSize: CREATURE_SIZES.LARGE,
    damageComponents: [component("longsword", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]
  });

  assert.deepEqual(diceOf(natural.scaledComponents, "bite"), {number: 2, faces: 10});
  assert.deepEqual(diceOf(enlargedActorOnly.scaledComponents, "longsword"), {number: 1, faces: 8});
  assert.deepEqual(diceOf(actorAndWeaponEnlarged.scaledComponents, "longsword"), {number: 2, faces: 8});
});

test("2024 WeaponSizePolicy is independent from 2014 oversized scaling", () => {
  const rules2014 = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
    effectiveWeaponSize: CREATURE_SIZES.HUGE,
    damageComponents: [component("base", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]
  });
  const rules2024 = resolveWeaponDamageScaling({
    ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2024,
    effectiveWeaponSize: CREATURE_SIZES.HUGE,
    damageComponents: [component("base", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]
  });

  assert.deepEqual(diceOf(rules2014.scaledComponents, "base"), {number: 3, faces: 8});
  assert.deepEqual(diceOf(rules2024.scaledComponents, "base"), {number: 1, faces: 8});
});

test("a house rule may bring its own multipliers, and says so", () => {
  const scale = policyOptions => resolveWeaponDamageScaling({ruleset: WEAPON_SIZE_POLICY_IDS.HOUSE, effectiveWeaponSize: CREATURE_SIZES.LARGE, policyOptions,
    damageComponents: [component("base", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)]});
  const own = scale({damageMultipliers: {large: 5}});
  assert.deepEqual([own.multiplier, scale({}).multiplier, own.policyId, own.sourcePolicy], [5, 2, "house", "rules-2014"]);
  assert.deepEqual([own.appliedPolicies, own.reasonCodes], [["rules-2014", "house"], ["WEAPON_SIZE_DAMAGE_SCALING", "HOUSE_RULE_OVERRIDE"]]);
});

test("WeaponSizePolicy context and damage scaling do not mutate inputs", () => {
  const weapon = {designedForSize: CREATURE_SIZES.MEDIUM, nested: {value: 1}};
  const damage = [component("base", 1, 8, "slashing", WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE)];
  const context = createWeaponSizeContext({
    weapon,
    effectiveWeaponSize: CREATURE_SIZES.LARGE,
    damageComponents: damage
  });
  const result = resolveWeaponDamageScaling(context);

  result.scaledComponents[0].dice.number = 99;
  context.weapon.nested.value = 99;

  assert.equal(weapon.nested.value, 1);
  assert.equal(damage[0].dice.number, 1);
});

function component(id, number, faces, damageType, scalingCategory=WEAPON_DAMAGE_SCALING_CATEGORIES.NONE) {
  return {
    id,
    dice: {number, faces},
    damageType,
    scalingCategory,
    scalingCategories: scalingCategory === WEAPON_DAMAGE_SCALING_CATEGORIES.NONE ? [] : [scalingCategory],
    weaponSizeScalable: scalingCategory === WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE
  };
}

function diceOf(components, id) {
  const dice = components.find(component => component.id === id)?.dice;
  return {number: dice.number, faces: dice.faces};
}
