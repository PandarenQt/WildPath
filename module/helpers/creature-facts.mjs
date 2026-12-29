/**
 * What a creature is, for whatever asks: its type, any it counts as beside it (`CreatureType` with `mode: "add"`: prepared
 * `details.types` and `details.subtypes`), and its alignment. A predicate meets either type by itself (predicates.mjs valuesAt).
 */

/** Whether a creature counts as `type`: its own, or one it counts as beside it. */
export function isCreatureType(actor, type) {
  const {type: own, types} = actor?.system?.details ?? {};
  return Boolean(type) && ((own === type) || (types?.includes(type) ?? false));
}

/**
 * One creature's facts for a predicate, each named by its part in the event (`targetType`, `targetSubtype`; `targetTypes` and
 * `targetSubtypes` only when it counts as more).
 * @param {object|null|undefined} actor
 * @param {"target"|"attacker"|"source"|"saver"} role
 */
export function creatureFacts(actor, role) {
  const {type, subtype, types, subtypes} = actor?.system?.details ?? {};
  return {[`${role}Type`]: type || null, [`${role}Subtype`]: subtype || null,
    ...(types?.length ? {[`${role}Types`]: [...types]} : {}), ...(subtypes?.length ? {[`${role}Subtypes`]: [...subtypes]} : {})};
}
