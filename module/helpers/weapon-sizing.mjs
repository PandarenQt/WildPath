import {CREATURE_SIZES} from "./grid-footprints.mjs";
import {clonePlain} from "./values.mjs";

export const WEAPON_SIZE_CODES = Object.freeze({
  OK: "OK"
});

export const WEAPON_SIZE_POLICY_IDS = Object.freeze({
  RULES_2014: "rules-2014",
  RULES_2024: "rules-2024",
  HOUSE: "house"
});

export const WEAPON_SIZE_REASON_CODES = Object.freeze({
  WEAPON_SIZE_MATCH: "WEAPON_SIZE_MATCH",
  WEAPON_SIZE_DAMAGE_SCALING: "WEAPON_SIZE_DAMAGE_SCALING",
  POLICY_2024_NEUTRAL: "POLICY_2024_NEUTRAL",
  HOUSE_RULE_OVERRIDE: "HOUSE_RULE_OVERRIDE"
});

export const WEAPON_DAMAGE_SCALING_CATEGORIES = Object.freeze({
  NONE: "none",
  WEAPON_SIZE: "weapon-size"
});

export const OVERSIZED_WEAPON_DAMAGE_MULTIPLIERS = Object.freeze({
  [CREATURE_SIZES.TINY]: 1,
  [CREATURE_SIZES.SMALL]: 1,
  [CREATURE_SIZES.MEDIUM]: 1,
  [CREATURE_SIZES.LARGE]: 2,
  [CREATURE_SIZES.HUGE]: 3,
  [CREATURE_SIZES.GARGANTUAN]: 4
});

/* -------------------------------------------- */

export function getOversizedWeaponDamageMultiplier(weaponSize=CREATURE_SIZES.MEDIUM, multipliers=OVERSIZED_WEAPON_DAMAGE_MULTIPLIERS) {
  return multipliers[normalizeCreatureSize(weaponSize)] ?? 1;
}

/* -------------------------------------------- */

export function createWeaponSizeContext({
  ruleset=WEAPON_SIZE_POLICY_IDS.RULES_2014,
  weapon={},
  wielder={},
  designedWeaponSize=null,
  effectiveWeaponSize=null,
  effectiveWielderSize=null,
  damageComponents=[],
  policyOptions={},
  metadata={}
}={}) {
  const designedSize = normalizeCreatureSize(
    designedWeaponSize
      ?? weapon.designedForSize
      ?? weapon.designedSize
      ?? weapon.size
      ?? CREATURE_SIZES.MEDIUM
  );
  return {
    ruleset,
    weapon: clonePlain(weapon) ?? {},
    wielder: clonePlain(wielder) ?? {},
    designedWeaponSize: designedSize,
    effectiveWeaponSize: normalizeCreatureSize(
      effectiveWeaponSize
        ?? weapon.effectiveSize
        ?? weapon.effectiveWeaponSize
        ?? designedSize
    ),
    effectiveWielderSize: normalizeCreatureSize(
      effectiveWielderSize
        ?? wielder.effectiveSize
        ?? wielder.effectiveCreatureSize
        ?? wielder.size
        ?? CREATURE_SIZES.MEDIUM
    ),
    damageComponents: damageComponents.map(clonePlain),
    policyOptions: clonePlain(policyOptions) ?? {},
    metadata: clonePlain(metadata) ?? {}
  };
}

/* -------------------------------------------- */

/**
 * The damage components with their weapon dice multiplied by the weapon's size, as `ruleset` has it: 2024 leaves them alone
 * (it has no such rule), "house" and anything else use `damageMultipliers`, else OVERSIZED_WEAPON_DAMAGE_MULTIPLIERS.
 */
export function resolveWeaponDamageScaling(contextOrOptions={}, policyOptions={}) {
  const context = createWeaponSizeContext(contextOrOptions);
  const {RULES_2014, RULES_2024, HOUSE} = WEAPON_SIZE_POLICY_IDS;
  // An Action's stored `weaponSize.ruleset` may be `{id}` too.
  const ruleset = context.ruleset?.id ?? context.ruleset;
  const neutral = ruleset === RULES_2024;
  const house = ruleset === HOUSE ? [HOUSE] : [];
  const {damageMultipliers} = {...context.policyOptions, ...policyOptions};
  const multiplier = neutral ? 1 : getOversizedWeaponDamageMultiplier(context.effectiveWeaponSize, damageMultipliers ?? undefined);
  const sourcePolicy = neutral ? RULES_2024 : RULES_2014;
  const reasonCode = neutral ? WEAPON_SIZE_REASON_CODES.POLICY_2024_NEUTRAL
    : (multiplier === 1 ? WEAPON_SIZE_REASON_CODES.WEAPON_SIZE_MATCH : WEAPON_SIZE_REASON_CODES.WEAPON_SIZE_DAMAGE_SCALING);
  const components = context.damageComponents;
  const scaledComponents = components.map(component => (isWeaponSizeScalableComponent(component)
    ? scaleComponentDice(component, multiplier) : clonePlain(component)));
  const {designedWeaponSize, effectiveWeaponSize, effectiveWielderSize} = context;
  return {
    ok: true,
    code: WEAPON_SIZE_CODES.OK,
    policyId: house[0] ?? sourcePolicy,
    ruleset: context.ruleset,
    designedWeaponSize,
    effectiveWeaponSize,
    effectiveWielderSize,
    multiplier,
    baseComponents: components.filter(isWeaponSizeScalableComponent),
    unscaledComponents: components.filter(component => !isWeaponSizeScalableComponent(component)),
    scaledComponents,
    sourcePolicy,
    reasonCodes: [reasonCode, ...(house.length ? [WEAPON_SIZE_REASON_CODES.HOUSE_RULE_OVERRIDE] : [])],
    appliedPolicies: [sourcePolicy, ...house],
    trace: {
      designedWeaponSize,
      effectiveWeaponSize,
      effectiveWielderSize,
      multiplier,
      scaledComponentIds: scaledComponents.filter(isWeaponSizeScalableComponent).map(component => component.id).filter(Boolean)
    }
  };
}

/* -------------------------------------------- */

export function isWeaponSizeScalableComponent(component) {
  return component?.weaponSizeScalable === true
    || component?.scalingCategory === WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE
    || (component?.scalingCategories ?? []).includes(WEAPON_DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE);
}

/* -------------------------------------------- */

export function normalizeCreatureSize(size) {
  return String(size ?? CREATURE_SIZES.MEDIUM).toLowerCase();
}

function scaleComponentDice(component, multiplier) {
  const scaled = clonePlain(component);
  if ( multiplier === 1 ) return scaled;
  if ( !scaled.dice ) return scaled;
  scaled.dice = {
    ...scaled.dice,
    number: Math.max(Math.floor((Number(scaled.dice.number ?? scaled.dice.count) || 0) * multiplier), 0),
    formula: null,
    metadata: clonePlain(scaled.dice.metadata ?? {}) ?? {}
  };
  scaled.metadata = {
    ...(scaled.metadata ?? {}),
    weaponSizeScaling: {
      multiplier,
      originalDice: clonePlain(component.dice)
    }
  };
  return scaled;
}
