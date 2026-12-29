import {AREA_SHAPES} from "./tactical-areas.mjs";
import {evaluatePredicate, PREDICATE_CODES} from "./predicates.mjs";

/**
 * Acting from another creature's space (`actsFrom`; docs/architecture/targeting.md): an Action's range, reach, sight,
 * cover and area are measured from a creature its user has a bond with, while the user's numbers and costs apply.
 *
 *     {bond: "summon" | "companion" | "marked", status?, within?, eligible?, sight?: "own", orSelf?: true}
 *
 * `bond`: one its user summoned, one it controls, or one with `status` (a condition or an effect's mark) from it. `within`:
 * the most feet between the two. `eligible`: a predicate as `targeting.eligible`. `sight: "own"`: its user still sees from
 * its own space. `orSelf`: its own space may be used as well.
 */
export const ACTING_BONDS = Object.freeze(["summon", "companion", "marked"]);
const KEYS = ["bond", "status", "within", "eligible", "sight", "orSelf"];

/** What is wrong with an `actsFrom`, each `{path, reason}` below it. */
export function actsFromIssues(from) {
  if ( !from || (typeof from !== "object") || Array.isArray(from) ) return [{path: "", reason: "actsFrom is an object."}];
  const issues = Object.keys(from).filter(key => !KEYS.includes(key)).map(key => ({path: `.${key}`, reason: `actsFrom reads ${KEYS.join(", ")}.`}));
  const fail = (key, reason) => issues.push({path: `.${key}`, reason});
  if ( !ACTING_BONDS.includes(from.bond) ) fail("bond", `actsFrom.bond is ${ACTING_BONDS.join(", ")}.`);
  if ( (from.bond === "marked") !== ((typeof from.status === "string") && Boolean(from.status.trim())) ) {
    fail("status", "A \"marked\" bond, and no other, names the status the creature has from the user.");
  }
  if ( (from.within != null) && !((typeof from.within === "number") && (from.within > 0)) ) fail("within", "actsFrom.within is a positive number of feet.");
  if ( (from.eligible != null) && (evaluatePredicate(from.eligible, {}).code === PREDICATE_CODES.INVALID) ) fail("eligible", "actsFrom.eligible is a predicate.");
  if ( (from.sight != null) && (from.sight !== "own") ) fail("sight", "actsFrom.sight is \"own\".");
  if ( (from.orSelf != null) && (from.orSelf !== true) ) fail("orSelf", "actsFrom.orSelf is true.");
  return issues;
}

/**
 * Whether an Action has anything to measure from another space: creatures or an area it targets. Not one that moves or
 * summons around its user, nor one leaving an Emanation, which goes with its user.
 */
export function canActFrom(definition) {
  const {targeting, teleport, summon, moveArea, swap, area} = definition ?? {};
  return Boolean(targeting?.type) && !["self", "none"].includes(targeting.type) && !summon && !moveArea && !swap
    && !(teleport && (teleport.who !== "targets")) && !(area?.persistence && (area.shape === AREA_SHAPES.EMANATION));
}
