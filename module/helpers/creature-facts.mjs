/**
 * What a creature is, for whatever asks: its type, any it counts as beside it (`CreatureType` with `mode: "add"`: prepared
 * `details.types` and `details.subtypes`), and its alignment. A predicate meets either type by itself (predicates.mjs valuesAt).
 */

/** What an alignment is asked by; `neutral` is any alignment with it, on either side ("lawful neutral", "neutral good"). */
export const ALIGNMENT_WORDS = Object.freeze(["good", "evil", "lawful", "chaotic", "neutral", "unaligned"]);
/** The alignments a creature may have (`details.alignment`), beside none ("": unknown, which meets no question about it). */
export const ALIGNMENTS = Object.freeze(["lawful good", "neutral good", "chaotic good", "lawful neutral", "neutral", "chaotic neutral", "lawful evil",
  "neutral evil", "chaotic evil", "unaligned"]);
/** The lang key of an alignment or of one of its words. */
export const alignmentKey = id => `WILDPATH.ALIGNMENT.${String(id).split(" ").map(word => `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join("")}`;

/** Whether a creature counts as `type`: its own, or one it counts as beside it. */
export function isCreatureType(actor, type) {
  const {type: own, types} = actor?.system?.details ?? {};
  return Boolean(type) && ((own === type) || (types?.includes(type) ?? false));
}

/**
 * One creature's facts for a predicate, each named by its part in the event (`targetType`, `targetSubtype`; `targetTypes` and
 * `targetSubtypes` only when it counts as more, `targetAlignment` only when it has one).
 * @param {object|null|undefined} actor
 * @param {"target"|"attacker"|"source"|"saver"} role
 */
export function creatureFacts(actor, role) {
  const {type, subtype, types, subtypes, alignment} = actor?.system?.details ?? {};
  return {[`${role}Type`]: type || null, [`${role}Subtype`]: subtype || null,
    ...(types?.length ? {[`${role}Types`]: [...types]} : {}), ...(subtypes?.length ? {[`${role}Subtypes`]: [...subtypes]} : {}),
    ...(alignment ? {[`${role}Alignment`]: alignment} : {})};
}
