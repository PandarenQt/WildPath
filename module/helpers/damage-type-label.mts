/**
 * A damage type in words, one rule for every place that names one (chat card, floating text, the configuration dialog,
 * Metamagic). Damage types are configurable (any slug), so a type with no entry in lang/en.json reads as its id.
 */

/** The 2024 damage types, offered as suggestions; most places accept any slug. */
export const DAMAGE_TYPES: readonly string[] = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison",
  "psychic", "radiant", "slashing", "thunder"];

/** Its lang key: WILDPATH.DAMAGE.<Type>, the first letter capitalised as the keys are ("fire" is WILDPATH.DAMAGE.Fire). */
export function damageTypeKey(type: string) {
  return `WILDPATH.DAMAGE.${type.charAt(0).toUpperCase()}${type.slice(1)}`;
}

/** Its words: its lang entry, else its id made readable ("eldritch-fire" is "Eldritch Fire"). */
export function damageTypeLabel(type: string, i18n: {has(key: string): boolean; localize(key: string): string}) {
  const key = damageTypeKey(type);
  return i18n.has(key) ? i18n.localize(key)
    : type.split(/[-_.]/u).filter(Boolean).map(part => `${part.charAt(0).toUpperCase()}${part.slice(1)}`).join(" ");
}
