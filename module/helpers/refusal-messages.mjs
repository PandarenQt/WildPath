import {WILDPATH} from "../config.mjs";
import {alignmentKey} from "./creature-facts.mjs";
import {MULTIPLAYER_AUTHORITY_CODES} from "./multiplayer-authority.mjs";

/**
 * What a player is told when an Action or a move fails. A refusal meant for them (`ACTION_REFUSED`, the authority's own
 * rules checks) is shown as it is; a known lower-level reason in words; anything else, to a player, as a plain sentence,
 * while the GM sees the reason itself. Pure: `game` supplies the user and i18n.
 */

const ROLL_REJECTION_CODES = new Set(["INVALID_MANUAL_RESULT", "INVALID_ROLL_RESULT"]);

/** Lower-level reasons a player may meet with an Action (configuration, targeting, payment), by their text or code. */
const ACTION_PATTERNS = Object.freeze([
  [/still resolving another Action/, "WILDPATH.REFUSAL.StillResolving"],
  [/^AUTHORITY_UNAVAILABLE$/, "WILDPATH.REFUSAL.NeedsGM"],
  [/^ROLL_NOT_ENTERED$/, "WILDPATH.NOTIFY.RollNotEntered"],
  [/^ROLL_LEFT_TO_GM$/, "WILDPATH.NOTIFY.RollLeftToGM"],
  [/^REQUEST_AUTHORITY_UNAVAILABLE$/, "WILDPATH.REFUSAL.NobodyToAnswer"],
  [/^Choice conflicts with /, "WILDPATH.REFUSAL.ChoicesConflict"],
  [/^Option is not available/i, "WILDPATH.REFUSAL.OptionUnavailable"],
  // Before the payment's own words, whose code it comes with: nothing is missing, there is just nothing to give back.
  [/^RESOURCE_FULL$/, "WILDPATH.REFUSAL.AlreadyFull"],
  [/has \d+ but needs \d+|PAYMENT_UNAVAILABLE|INSUFFICIENT_RESOURCE/, "WILDPATH.NOTIFY.PaymentUnavailable"],
  [/not enough target choices|requires? (?:a |at least )?target/i, "WILDPATH.REFUSAL.NeedsTarget"],
  [/too many target choices/i, "WILDPATH.REFUSAL.TooManyTargets"],
  [/target is not willing/i, "WILDPATH.REFUSAL.NotWilling"],
  [/out of range|beyond (?:its )?range/i, "WILDPATH.REFUSAL.OutOfRange"],
  [/more than one canvas Token/i, "WILDPATH.REFUSAL.SeveralTokens"],
  [/^Areas need a square or hex grid/, "WILDPATH.AREA.NoGrid"],
  [/^Dependency .* was not satisfied|is required\.?$|choice was not supplied|^Choice requires at least /i, "WILDPATH.REFUSAL.ChoiceMissing"],
  [/^Choice (?:value is (?:below|above)|allows) /, "WILDPATH.REFUSAL.InvalidChoice"],
  [/^Not at level /, "WILDPATH.REFUSAL.SlotLevel"],
  [/^SUMMONS_NOTHING$/, "WILDPATH.REFUSAL.SummonsNothing"],
  // A reaction chosen after a creature it needs went away (foundry-v14-reaction-services).
  [/^ORIGIN_GONE$/, "WILDPATH.REFUSAL.OriginGone"],
  [/^TARGET_GONE$/, "WILDPATH.REFUSAL.Gone"]
]);

/**
 * A resolver's failure code its user can act on, which the pipeline passes on as the failure's reason, in words. Checked
 * after the patterns, so a wrapper code they know (PAYMENT_UNAVAILABLE) wins over the code it wraps; a fault the user
 * can't fix stays unmapped, so the GM sees the code itself.
 */
const ACTION_FAILURE_KEYS = Object.freeze(Object.fromEntries(Object.entries({
  "WILDPATH.REFUSAL.NoSaveDC": ["MISSING_DC"],
  "WILDPATH.REFUSAL.NoArmorClass": ["MISSING_DEFENSE"],
  "WILDPATH.REFUSAL.MissingRoll": ["MISSING_ATTACK_TOTAL", "MISSING_SAVE_TOTAL", "MISSING_CHECK_RESULT", "NO_CHECK_RESULTS",
    "INVALID_CHECK_RESULT", "NO_CHECK_REQUESTS"],
  "WILDPATH.REFUSAL.TargetFirst": ["NO_TARGETS"],
  "WILDPATH.REFUSAL.NoValidTargets": ["NO_VALID_TARGETS", "NO_ATTACKABLE_TARGETS", "NO_SAVEABLE_TARGETS", "NO_DAMAGEABLE_TARGETS",
    "NO_HEALABLE_TARGETS", "TARGETING_FAILED"],
  "WILDPATH.REFUSAL.OutOfRange": ["TARGET_OUT_OF_RANGE"],
  "WILDPATH.REFUSAL.NoRange": ["RANGE_UNAVAILABLE"],
  "WILDPATH.NOTIFY.PaymentUnavailable": ["PAYMENT_UNAVAILABLE", "INSUFFICIENT_RESOURCE", "RESOURCE_UNAVAILABLE",
    "PAYMENT_OPTION_NOT_FOUND", "RESOURCE_NOT_FOUND"],
  "WILDPATH.REFUSAL.OptionUnavailable": ["OPTION_NOT_AVAILABLE"],
  "WILDPATH.REFUSAL.ChoiceMissing": ["MISSING_REQUIRED_CHOICE", "REQUIRED_REQUEST_CANCELLED", "PROMPT_CANCELLED"],
  "WILDPATH.REFUSAL.InvalidChoice": ["INVALID_CHOICE", "EXCEEDED_CHOICE_LIMIT"],
  "WILDPATH.REFUSAL.ChoicesConflict": ["CONFLICTING_SELECTIONS"],
  "WILDPATH.REFUSAL.NoDice": ["NO_PROVIDER_AVAILABLE", "UNSUPPORTED_ROLL_TYPE", "PROVIDER_FAILURE"],
  "WILDPATH.REFUSAL.NotAllowed": ["COMMIT_NOT_AUTHORIZED", "REMOTE_AUTHORITY_REQUIRED"],
  "WILDPATH.REFUSAL.Gone": ["TARGET_ACTOR_NOT_FOUND", "TARGET_ACTOR_SYSTEM_NOT_FOUND", "EFFECT_NOT_FOUND", "MISSING_ACTION",
    "MISSING_SOURCE", "INVALID_ACTOR_SYSTEM"],
  "WILDPATH.REFUSAL.NotSaved": ["COMMIT_FAILED"],
  "WILDPATH.REFUSAL.Stale": ["STALE_CONFIGURATION_STATE", "STALE_REQUEST"],
  "WILDPATH.REFUSAL.Cancelled": ["CANCELLED", "PARENT_CANCELLED"]
}).flatMap(([key, codes]) => codes.map(code => [code, key]))));

/** The same for a move: out of movement, a mode it lacks, stopped or displaced by a reaction, blocked. */
const MOVEMENT_PATTERNS = Object.freeze([
  [/^AUTHORITY_UNAVAILABLE$/, "WILDPATH.REFUSAL.NeedsGM"],
  [/^AUTHORITY_RESTARTED$/, "WILDPATH.NOTIFY.GMReloaded"],
  [/by force or teleport/, "WILDPATH.REFUSAL.TeleportByGM"],
  [/^RESOLUTION_UNANSWERED$/, "WILDPATH.REFUSAL.ReactionUnanswered"],
  [/no longer be undone/, "WILDPATH.REFUSAL.MoveUndo"],
  [/still resolving another Action/, "WILDPATH.REFUSAL.StillResolving"],
  // Its next step no longer follows the approved one: a combat began while the Token walked.
  [/^Continuation requires the observed prior/, "WILDPATH.REFUSAL.MoveStopped"],
  [/ends outside the Scene/, "WILDPATH.REFUSAL.OffScene"],
  [/MOVEMENT_BUDGET_EXCEEDED|MOVEMENT_UNAFFORDABLE|not enough movement|budget/i, "WILDPATH.REFUSAL.NoMovement"],
  [/MOVEMENT_MODE_NOT_SUPPORTED/, "WILDPATH.REFUSAL.MovementMode"],
  [/MOVEMENT_NOT_ON_ITS_TURN/, "WILDPATH.REFUSAL.MovementTurn"],
  [/MOVEMENT_RIDING/, "WILDPATH.REFUSAL.MovementRiding"],
  [/MOVEMENT_JUMP_TOO_FAR/, "WILDPATH.REFUSAL.JumpTooFar"],
  [/MOVEMENT_PRONE/, "WILDPATH.REFUSAL.MovementProne"],
  [/reaction stopped|reaction-stopped/i, "WILDPATH.REFUSAL.ReactionStopped"],
  [/last move still waits for an answer/, "WILDPATH.NOTICE.OwnMoveWaiting"],
  [/displaced during a reaction/i, "WILDPATH.REFUSAL.Displaced"],
  // Creatures' spaces (foundry-v14-occupancy): said as such, before any other block.
  [/hostile creature's space/i, "WILDPATH.REFUSAL.CreatureInWay"],
  [/end in an occupied space/i, "WILDPATH.REFUSAL.OccupiedSpace"],
  [/ram stops in the first creature's space/i, "WILDPATH.REFUSAL.RamStops"],
  // A lasting area's bars (persistent-areas' areaBarPolicy), before "wall": the area's name may hold the word.
  [/bars it from entering/i, "WILDPATH.REFUSAL.AreaBarred"],
  [/bars it from leaving/i, "WILDPATH.REFUSAL.AreaBarredOut"],
  [/blocked|occupied|wall/i, "WILDPATH.REFUSAL.Blocked"]
]);

/** The lang key of a known reason, else null. */
function knownKey(error, patterns, codes) {
  const reason = String(error?.reason ?? error?.code ?? "");
  return patterns.find(([pattern]) => pattern.test(reason) || pattern.test(String(error?.code ?? "")))?.[1]
    ?? (Object.hasOwn(codes, reason) ? codes[reason] : null);
}

/** What stops an automatic Action in ordinary play: nobody it can reach, what it costs used up, a choice closed or cancelled. */
const ORDINARY = new Set(["WILDPATH.NOTIFY.PaymentUnavailable", ...["OptionUnavailable", "NeedsTarget", "TargetFirst", "NoValidTargets",
  "AlreadyFull", "OutOfRange", "ChoiceMissing", "Cancelled", "NobodyToAnswer"].map(key => `WILDPATH.REFUSAL.${key}`)]);
const STOPPED_CODES = new Set(["PROMPT_CANCELLED", "REQUIRED_REQUEST_CANCELLED", MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_CANCELLED_BY_GM,
  MULTIPLAYER_AUTHORITY_CODES.RESOLUTION_TAKEN_OVER]);

/** Whether an automatic Action's failure is ordinary play, not a fault its GM can mend. */
export const ordinaryFailure = error => STOPPED_CODES.has(error?.code) || ORDINARY.has(knownKey(error, ACTION_PATTERNS, ACTION_FAILURE_KEYS));

function message(error, game, patterns, failedKey, genericKey, codes={}) {
  const i18n = game?.i18n;
  const reason = String(error?.reason ?? error?.code ?? "");
  if ( error?.code === MULTIPLAYER_AUTHORITY_CODES.ACTION_REFUSED ) return reason;
  if ( ROLL_REJECTION_CODES.has(error?.code) ) return i18n?.localize?.("WILDPATH.NOTIFY.RollRejected") ?? reason;
  const known = knownKey(error, patterns, codes);
  if ( known ) return i18n?.localize?.(known) ?? reason;
  return game?.user?.isGM ? (i18n?.format?.(failedKey, {reason}) ?? reason) : (i18n?.localize?.(genericKey) ?? reason);
}

/** What one part of a `targeting.eligible` asks, `{kind, values, not?}`; null for one there are no plain words for. */
function eligibilityRule(part) {
  if ( part?.any ) {
    const rules = part.any.map(eligibilityRule);
    return rules.length && rules.every(rule => rule && !rule.not && (rule.kind === rules[0].kind)) ? {kind: rules[0].kind, values: rules.flatMap(rule => rule.values)} : null;
  }
  const denied = part?.not ?? (part?.missingCondition ? {hasCondition: part.missingCondition} : null);
  if ( denied ) {
    const rule = eligibilityRule(denied);
    return ["Condition", "Type", "Size", "Alignment"].includes(rule?.kind) && !rule.not ? {...rule, not: true} : null;
  }
  if ( part?.hasCondition ) return {kind: "Condition", values: [part.hasCondition]};
  const {path, value, values=[value]} = part?.equals ?? part?.oneOf ?? {};
  if ( path === "actor.system.details.type" ) return {kind: "Type", values};
  if ( path === "actor.system.details.alignment" ) return {kind: "Alignment", values};
  if ( path === "size" ) return {kind: "Size", values};
  if ( (path === "seesSource") && (value === true) ) return {kind: "SeesYou", values: []};
  if ( (path === "actor.system.resources.health.value") && (value === 0) ) return {kind: "Down", values: []};
  if ( path?.startsWith("fromSource.") && (value === true) ) return {kind: "Held", values: [path.slice("fromSource.".length)]};
  return null;
}

/**
 * Why a target isn't one an Action's `targeting.eligible` admits, as a lang key and its data: the rule of the first part it
 * fails (`fails(part)`), never a fact about the creature, else that it isn't a valid target.
 */
export function eligibilityRefusal(predicate, fails, i18n=globalThis.game?.i18n) {
  const rule = eligibilityRule((predicate?.all ?? [predicate]).find(fails));
  const labelOf = {Type: value => `WILDPATH.CREATURE_TYPES.${String(value).charAt(0).toUpperCase()}${String(value).slice(1)}`, Size: value => `WILDPATH.SIZES.${value}`, Alignment: alignmentKey}[rule?.kind]
    ?? (value => WILDPATH.CONDITIONS[value]?.name);
  const keys = rule?.values.map(labelOf) ?? [];
  // A custom mark or type, or one its user's choice names, has no words.
  if ( !rule || keys.some(key => !key || (i18n?.has && !i18n.has(key))) ) return ["WILDPATH.COMMON.NotEligible", {}];
  const list = new Intl.ListFormat(i18n?.lang ?? "en", {type: "disjunction"}).format(keys.map(key => i18n?.localize?.(key) ?? key));
  return [`WILDPATH.COMMON.${rule.not ? "Not" : "Only"}${rule.kind}`, {list}];
}

/** An Action's failure, in its user's words. */
export function refusalMessage(error, game=globalThis.game) {
  return message(error, game, ACTION_PATTERNS, "WILDPATH.NOTIFY.ActionFailed", "WILDPATH.REFUSAL.Generic", ACTION_FAILURE_KEYS);
}

/** A move's failure, in its user's words. */
export function movementMessage(error, game=globalThis.game) {
  return message(error, game, MOVEMENT_PATTERNS, "WILDPATH.NOTIFY.MovementFailed", "WILDPATH.REFUSAL.MovementGeneric");
}
