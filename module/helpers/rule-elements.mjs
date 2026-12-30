import {AUTOMATION_EVENT_TYPES, createTriggerDefinition} from "./automation-events.mjs";
import {durationSeconds} from "./combat-timeline.mjs";
import {createMovementCapability} from "./movement.mjs";
import {PREDICATE_CODES, evaluatePredicate} from "./predicates.mjs";
import {VALUE_EXPRESSION_CODES, evaluateValueExpression, selectTableRows, withCounts} from "./value-expressions.mjs";
import {collectionContents} from "./collections.mjs";
import {ACTING_CREATURES} from "./related-creatures.mjs";
import {WILDPATH} from "../config.mjs";
import {clonePlain, findNonPlainData, finiteNumber, uniqueStrings} from "./values.mjs";

export const RULE_ELEMENT_TYPES = Object.freeze({
  MODIFIER: "Modifier",
  GRANT_RESOURCE: "GrantResource",
  GRANT_RESISTANCE: "GrantResistance",
  GRANT_IMMUNITY: "GrantImmunity",
  GRANT_VULNERABILITY: "GrantVulnerability",
  DAMAGE_REDUCTION: "DamageReduction",
  DAMAGE_ABSORPTION: "DamageAbsorption",
  CONDITION_IMMUNITY: "ConditionImmunity",
  AVOID_OPPORTUNITY_ATTACKS: "AvoidOpportunityAttacks",
  EXTRA_ATTACK: "ExtraAttack",
  ATTACK_OPENING: "AttackOpening",
  ARMOR_CLASS: "ArmorClass",
  REVEAL: "Reveal",
  GRANT_MOVEMENT: "GrantMovement",
  GRANT_SENSE: "GrantSense",
  UNSEEN: "Unseen",
  GRANT_LIGHT: "GrantLight",
  GRANT_LANGUAGE: "GrantLanguage",
  ROLL_MODE: "RollMode",
  RESOURCE_CAP: "ResourceCap",
  ABILITY_SCORE: "AbilityScore",
  ROLL_OUTCOME: "RollOutcome",
  EXTRA_DAMAGE: "ExtraDamage",
  DAMAGE_DIE_MINIMUM: "DamageDieMinimum",
  PROFICIENCY: "Proficiency",
  FORBID: "Forbid",
  ALLOW: "Allow",
  UNAFFECTED: "Unaffected",
  SUPPRESS: "Suppress",
  AURA: "Aura",
  TRIGGER: "Trigger",
  PHASE: "Phase",
  CARRIED_AREA: "CarriedArea",
  COMPEL: "Compel",
  SUMMON_RULES: "SummonRules",
  TEST_OFFER: "TestOffer",
  ATTUNEMENT_REQUIREMENT: "AttunementRequirement",
  CREATURE_TYPE: "CreatureType",
  ATTUNEMENT_GROUP: "AttunementGroup",
  UNREMOVABLE: "Unremovable",
  CONTROL_CREATURE: "ControlCreature",
  COMPANION_LIMIT: "CompanionLimit"
});

export const RULE_ELEMENT_CODES = Object.freeze({
  OK: "OK",
  DISABLED: "DISABLED",
  SUPPRESSED: "SUPPRESSED",
  PREDICATE_FAILED: "PREDICATE_FAILED",
  UNKNOWN_TYPE: "UNKNOWN_RULE_ELEMENT_TYPE",
  DUPLICATE_TYPE: "DUPLICATE_RULE_ELEMENT_TYPE",
  INVALID: "INVALID_RULE_ELEMENT",
  INVALID_VALUE: "INVALID_RULE_ELEMENT_VALUE"
});

export const RULE_ELEMENT_SCHEMA_VERSION = 1;

/** When a rule or Action of gear that needs attunement counts, instead of only once attuned (attunementLets). */
export const ATTUNEMENT_STATES = Object.freeze(["any", "unattuned"]);

export const RULE_ELEMENT_TRACE_STATUS = Object.freeze({
  CONTRIBUTED: "contributed",
  DISABLED: "disabled",
  SUPPRESSED: "suppressed",
  PREDICATE_FAILED: "predicate-failed",
  FAILED: "failed"
});

/** Every type in lower case, and the short names some are written by. */
const TYPE_ALIASES = Object.freeze({
  ...Object.fromEntries(Object.values(RULE_ELEMENT_TYPES).map(type => [type.toLowerCase(), type])),
  resource: RULE_ELEMENT_TYPES.GRANT_RESOURCE,
  resistance: RULE_ELEMENT_TYPES.GRANT_RESISTANCE,
  immunity: RULE_ELEMENT_TYPES.GRANT_IMMUNITY,
  vulnerability: RULE_ELEMENT_TYPES.GRANT_VULNERABILITY,
  sense: RULE_ELEMENT_TYPES.GRANT_SENSE,
  light: RULE_ELEMENT_TYPES.GRANT_LIGHT,
  language: RULE_ELEMENT_TYPES.GRANT_LANGUAGE,
  movement: RULE_ELEMENT_TYPES.GRANT_MOVEMENT
});

/* -------------------------------------------- */

export class RuleElementRegistry {
  constructor(entries=[]) {
    this.handlers = new Map();
    for ( const [type, handler] of entries ) this.register(type, handler);
  }

  register(type, handler, {replace=false}={}) {
    const normalized = normalizeRuleElementType(type);
    if ( !normalized ) throw new Error("RuleElementRegistry requires a rule element type.");
    if ( typeof handler !== "function" ) throw new Error(`RuleElement handler for ${normalized} must be a function.`);
    if ( this.handlers.has(normalized) && !replace ) {
      throw new Error(`RuleElement handler already registered for ${normalized}.`);
    }
    this.handlers.set(normalized, handler);
    return this;
  }

  get(type) {
    return this.handlers.get(normalizeRuleElementType(type));
  }

  has(type) {
    return this.handlers.has(normalizeRuleElementType(type));
  }
}

/* -------------------------------------------- */

export function createDefaultRuleElementRegistry() {
  return new RuleElementRegistry([
    [RULE_ELEMENT_TYPES.MODIFIER, modifierRuleElement],
    [RULE_ELEMENT_TYPES.ROLL_MODE, rollModeRuleElement],
    [RULE_ELEMENT_TYPES.RESOURCE_CAP, resourceCapRuleElement],
    [RULE_ELEMENT_TYPES.ABILITY_SCORE, abilityScoreRuleElement],
    [RULE_ELEMENT_TYPES.ROLL_OUTCOME, rollOutcomeRuleElement],
    [RULE_ELEMENT_TYPES.EXTRA_DAMAGE, extraDamageRuleElement],
    [RULE_ELEMENT_TYPES.DAMAGE_DIE_MINIMUM, damageDieMinimumRuleElement],
    [RULE_ELEMENT_TYPES.PROFICIENCY, proficiencyRuleElement],
    [RULE_ELEMENT_TYPES.FORBID, actionsRuleElement("Forbid", "forbids")],
    [RULE_ELEMENT_TYPES.ALLOW, actionsRuleElement("Allow", "allows", {lifts: true})],
    [RULE_ELEMENT_TYPES.UNAFFECTED, actionsRuleElement("Unaffected", "unaffected", {reflects: true})],
    [RULE_ELEMENT_TYPES.SUPPRESS, actionsRuleElement("Suppress", "suppressions")],
    [RULE_ELEMENT_TYPES.AURA, auraRuleElement],
    [RULE_ELEMENT_TYPES.GRANT_RESOURCE, grantResourceRuleElement],
    [RULE_ELEMENT_TYPES.GRANT_RESISTANCE, damageGrantRuleElement("resistances", data => ({
      multiplier: finiteNumber(data.multiplier ?? data.amountMultiplier) ?? 0.5, ...(data.wholeHit === true ? {wholeHit: true} : {})}))],
    [RULE_ELEMENT_TYPES.GRANT_IMMUNITY, damageGrantRuleElement("immunities", data => (data.heals === true ? {heals: true} : {}))],
    [RULE_ELEMENT_TYPES.GRANT_VULNERABILITY, damageGrantRuleElement("vulnerabilities")],
    [RULE_ELEMENT_TYPES.DAMAGE_REDUCTION, withCauses(damageReductionRuleElement)],
    [RULE_ELEMENT_TYPES.DAMAGE_ABSORPTION, damageAbsorptionRuleElement],
    [RULE_ELEMENT_TYPES.CONDITION_IMMUNITY, conditionImmunityRuleElement],
    [RULE_ELEMENT_TYPES.AVOID_OPPORTUNITY_ATTACKS, avoidOpportunityAttacksRuleElement],
    [RULE_ELEMENT_TYPES.EXTRA_ATTACK, extraAttackRuleElement],
    [RULE_ELEMENT_TYPES.ATTACK_OPENING, attackOpeningRuleElement],
    [RULE_ELEMENT_TYPES.ARMOR_CLASS, armorClassRuleElement],
    [RULE_ELEMENT_TYPES.REVEAL, revealRuleElement],
    [RULE_ELEMENT_TYPES.GRANT_MOVEMENT, grantMovementRuleElement],
    [RULE_ELEMENT_TYPES.GRANT_SENSE, grantSenseRuleElement],
    [RULE_ELEMENT_TYPES.UNSEEN, unseenRuleElement],
    [RULE_ELEMENT_TYPES.GRANT_LIGHT, grantLightRuleElement],
    [RULE_ELEMENT_TYPES.GRANT_LANGUAGE, grantLanguageRuleElement],
    [RULE_ELEMENT_TYPES.TRIGGER, triggerRuleElement],
    [RULE_ELEMENT_TYPES.PHASE, phaseRuleElement],
    [RULE_ELEMENT_TYPES.CARRIED_AREA, carriedAreaRuleElement],
    [RULE_ELEMENT_TYPES.COMPEL, compelRuleElement],
    [RULE_ELEMENT_TYPES.SUMMON_RULES, summonRulesRuleElement],
    [RULE_ELEMENT_TYPES.TEST_OFFER, testOfferRuleElement],
    [RULE_ELEMENT_TYPES.ATTUNEMENT_REQUIREMENT, attunementRequirementRuleElement],
    [RULE_ELEMENT_TYPES.CREATURE_TYPE, creatureTypeRuleElement],
    [RULE_ELEMENT_TYPES.ATTUNEMENT_GROUP, attunementGroupRuleElement],
    [RULE_ELEMENT_TYPES.UNREMOVABLE, unremovableRuleElement],
    [RULE_ELEMENT_TYPES.CONTROL_CREATURE, controlCreatureRuleElement],
    [RULE_ELEMENT_TYPES.COMPANION_LIMIT, companionLimitRuleElement]
  ]);
}

export const DEFAULT_RULE_ELEMENT_REGISTRY = createDefaultRuleElementRegistry();

/* -------------------------------------------- */

export function normalizeRuleElementType(type) {
  if ( !type ) return null;
  return TYPE_ALIASES[String(type).replace(/[^a-z0-9]/gi, "").toLowerCase()] ?? String(type);
}

/* -------------------------------------------- */

export function normalizeRuleElementDefinition(data={}, {source=null, index=0}={}) {
  const raw = isPlainObject(data) ? data : {};
  const payload = clonePlain({...(raw.data ?? {}), ...directPayload(raw)});
  const type = normalizeRuleElementType(raw.type ?? raw.key ?? raw.rule ?? payload.type ?? payload.key);
  const id = raw.id ?? raw.slug ?? payload.id ?? (type ? `${type}:${index}` : `RuleElement:${index}`);
  return {
    schemaVersion: normalizeSchemaVersion(raw.schemaVersion ?? payload.schemaVersion) ?? RULE_ELEMENT_SCHEMA_VERSION,
    id: String(id),
    type,
    key: raw.key ?? raw.type ?? null,
    label: raw.label ?? raw.name ?? payload.label ?? null,
    predicate: clonePlain(raw.predicate ?? payload.predicate ?? null),
    priority: finiteNumber(raw.priority ?? raw.order ?? payload.priority) ?? 100,
    enabled: raw.enabled !== false,
    suppressed: raw.suppressed === true,
    source: clonePlain(raw.source ?? source),
    metadata: clonePlain(raw.metadata ?? payload.metadata ?? {}) ?? {},
    data: payload
  };
}

/* -------------------------------------------- */

export function validateRuleElementDefinition(definition={}, {source=null, index=0}={}) {
  return validateDefinition(definition, source, () => normalizeRuleElementDefinition(definition, {source, index}));
}

/** `normalize` gives the definition normalized: one that already is passes itself, so it is not copied again. */
function validateDefinition(definition, source, normalize) {
  if ( !isPlainObject(definition) ) {
    return validationFailure("RuleElement definition must be a plain object.", "ruleElement");
  }

  const definitionIssue = findNonPlainData(definition, "ruleElement", {nullPrototype: true});
  if ( definitionIssue ) return validationFailure(definitionIssue.reason, definitionIssue.path);

  const sourceIssue = findNonPlainData(source, "source", {nullPrototype: true});
  if ( sourceIssue ) return validationFailure(sourceIssue.reason, sourceIssue.path);

  const rawSchemaVersion = definition.schemaVersion ?? definition.data?.schemaVersion;
  if ( rawSchemaVersion != null && normalizeSchemaVersion(rawSchemaVersion) == null ) {
    return validationFailure("RuleElement schemaVersion must be a positive integer.", "schemaVersion");
  }

  const ruleElement = normalize();
  if ( !ruleElement.type ) return validationFailure("RuleElement requires a type.", "type", ruleElement);
  if ( normalizeSchemaVersion(ruleElement.schemaVersion) == null ) {
    return validationFailure("RuleElement schemaVersion must be a positive integer.", "schemaVersion", ruleElement);
  }

  const {attunement} = ruleElement.data;
  if ( (attunement != null) && !ATTUNEMENT_STATES.includes(attunement) ) {
    return validationFailure(`RuleElement attunement must be ${ATTUNEMENT_STATES.join(" or ")}.`, "data.attunement", ruleElement);
  }

  for ( const candidate of predicateCandidates(ruleElement) ) {
    const result = evaluatePredicate(candidate.value, {});
    if ( result.code === PREDICATE_CODES.INVALID ) {
      return validationFailure(`Invalid Predicate at ${candidate.path}: ${result.reason}`, candidate.path, ruleElement);
    }
  }

  return {
    ok: true,
    code: RULE_ELEMENT_CODES.OK,
    ruleElement,
    failures: []
  };
}

/* -------------------------------------------- */

export function serializeRuleElementDefinition(definition={}, options={}) {
  const validation = validateRuleElementDefinition(definition, options);
  if ( !validation.ok ) {
    return {
      ...validation,
      definition: normalizeRuleElementDefinition(isPlainObject(definition) ? definition : {}, options)
    };
  }

  const ruleElement = validation.ruleElement;
  return {
    ok: true,
    code: RULE_ELEMENT_CODES.OK,
    definition: clonePlain({
      schemaVersion: ruleElement.schemaVersion,
      id: ruleElement.id,
      type: ruleElement.type,
      key: ruleElement.key,
      label: ruleElement.label,
      predicate: ruleElement.predicate,
      priority: ruleElement.priority,
      enabled: ruleElement.enabled,
      suppressed: ruleElement.suppressed,
      source: ruleElement.source,
      metadata: ruleElement.metadata,
      data: ruleElement.data
    })
  };
}

/* -------------------------------------------- */

export function evaluateRuleElement(definition, context={}, {
  registry=DEFAULT_RULE_ELEMENT_REGISTRY,
  source=null,
  index=0
}={}) {
  const validation = validateRuleElementDefinition(definition, {source, index});
  return evaluateValidated(validation, validation.ruleElement ?? normalizeRuleElementDefinition(definition, {source, index}), context, registry);
}

function evaluateValidated(validation, ruleElement, context, registry) {
  if ( !validation.ok ) return ruleElementFailure(ruleElement, validation.code, validation.reason, null, validation);
  if ( !ruleElement.type ) return ruleElementFailure(ruleElement, RULE_ELEMENT_CODES.INVALID, "RuleElement requires a type.");
  if ( !ruleElement.enabled ) return ruleElementSkipped(ruleElement, RULE_ELEMENT_CODES.DISABLED, RULE_ELEMENT_TRACE_STATUS.DISABLED);
  if ( ruleElement.suppressed ) return ruleElementSkipped(ruleElement, RULE_ELEMENT_CODES.SUPPRESSED, RULE_ELEMENT_TRACE_STATUS.SUPPRESSED);

  // The handler's values see the rule and its source as its predicate does (a `related` giver read through the source).
  const ruleContext = {ruleElement, source: ruleElement.source, ...context};
  const predicate = evaluatePredicate(ruleElement.predicate, ruleContext);
  if ( predicate.code === PREDICATE_CODES.INVALID ) {
    return ruleElementFailure(ruleElement, RULE_ELEMENT_CODES.INVALID, predicate.reason, predicate);
  }
  if ( !predicate.ok ) {
    return ruleElementSkipped(
      ruleElement,
      RULE_ELEMENT_CODES.PREDICATE_FAILED,
      RULE_ELEMENT_TRACE_STATUS.PREDICATE_FAILED,
      predicate.reason,
      predicate
    );
  }

  const unfit = onlyWhenIssue(ruleElement);
  if ( unfit ) return ruleElementFailure(ruleElement, RULE_ELEMENT_CODES.INVALID, unfit, predicate);

  const handler = registry.get(ruleElement.type);
  if ( !handler ) {
    return ruleElementFailure(ruleElement, RULE_ELEMENT_CODES.UNKNOWN_TYPE, `Unknown RuleElement type: ${ruleElement.type}`, predicate);
  }

  let result;
  try {
    result = handler(ruleElement, ruleContext);
  } catch (error) {
    return ruleElementFailure(ruleElement, RULE_ELEMENT_CODES.INVALID, error?.message ?? String(error), predicate);
  }
  if ( !result.ok ) {
    return ruleElementFailure(ruleElement, result.code ?? RULE_ELEMENT_CODES.INVALID, result.reason, predicate, result);
  }

  // Gated here, once for every reader: what never asks (odds, passive scores, an automatic roll) never counts it.
  const situation = situationOf(ruleElement);
  if ( situation && !normalizeArray(ruleContext.situations).includes(situation) ) {
    return ruleElementSkipped(ruleElement, RULE_ELEMENT_CODES.PREDICATE_FAILED, RULE_ELEMENT_TRACE_STATUS.PREDICATE_FAILED,
      `Only when its roller says so: ${situation}`, predicate);
  }

  const contributions = normalizeContributions(result.contributions);
  return {
    ok: true,
    code: RULE_ELEMENT_CODES.OK,
    active: true,
    ruleElement,
    contributions,
    trace: createTrace(ruleElement, RULE_ELEMENT_TRACE_STATUS.CONTRIBUTED, predicate, null, contributions)
  };
}

/* -------------------------------------------- */

/**
 * What the active rules of `ruleElements` contribute, by kind. With `types`, only of those types: a reading that only they
 * can add to doesn't evaluate a creature's every rule. Each keeps its place in the list, which names a rule without an id.
 * With `sound`, the rules that contributed are added to it (but those that may fail later, readsCreature), and one in it is
 * read again only when `again` says so.
 */
export function collectRuleElementContributions({
  ruleElements=[],
  context={},
  source=null,
  registry=DEFAULT_RULE_ELEMENT_REGISTRY,
  types=null,
  sound=null,
  again=() => true
}={}) {
  const definitions = new Map();
  for ( const [index, definition] of collectionContents(ruleElements).entries() ) {
    if ( (types && !mayBeOfTypes(definition, types)) || (sound?.has(definition) && !again(definition)) ) continue;
    definitions.set(normalizeRuleElementDefinition(definition, {source, index}), definition);
  }
  const normalized = [...definitions.keys()].sort(compareRuleElements);

  const contributions = emptyContributions();
  const traces = [];
  const failures = [];

  for ( const ruleElement of normalized ) {
    const result = evaluateValidated(validateDefinition(ruleElement, source, () => ruleElement), ruleElement,
      {ruleElements: normalized, ...context}, registry);
    traces.push(result.trace);
    if ( !result.ok ) {
      failures.push(result);
      continue;
    }
    if ( sound && result.active && !readsCreature(ruleElement) ) sound.add(definitions.get(ruleElement));
    mergeContributions(contributions, result.contributions);
  }

  sortContributions(contributions);
  return {
    ok: failures.length === 0,
    code: failures.length ? failures[0].code : RULE_ELEMENT_CODES.OK,
    contributions,
    traces,
    failures
  };
}

/* -------------------------------------------- */

/** Whether a rule may be of one of `types`: one with its type inside its data is kept for the reading to settle. */
function mayBeOfTypes(rule, types) {
  const type = normalizeRuleElementType(rule?.type ?? rule?.key ?? rule?.rule);
  return !type || types.includes(type);
}

/** Rules whose value expressions are kept for a later reader to work out, not worked out as the rule is read. */
const VALUED_LATER_TYPES = [RULE_ELEMENT_TYPES.MODIFIER, RULE_ELEMENT_TYPES.TRIGGER, RULE_ELEMENT_TYPES.EXTRA_DAMAGE];

/**
 * Whether reading a rule works a value out from its creature, so one that worked can fail later: any value expression in its
 * data (each has a `type`) but a constant, or the pool a DamageAbsorption reads.
 */
function readsCreature({type, data}) {
  return (type === RULE_ELEMENT_TYPES.DAMAGE_ABSORPTION)
    || (!VALUED_LATER_TYPES.includes(type) && /"type":(?!"constant")/.test(JSON.stringify(Object.values(data))));
}

/** What the `types` rules of `owners` contribute under `key`, in one list. */
function contributionsOf(owners, types, key, context) {
  return owners.flatMap(({ruleElements=[], source=null}) =>
    collectRuleElementContributions({ruleElements, context, source, types}).contributions[key]);
}

const DAMAGE_PROFILE_TYPES = [RULE_ELEMENT_TYPES.GRANT_RESISTANCE, RULE_ELEMENT_TYPES.GRANT_IMMUNITY, RULE_ELEMENT_TYPES.GRANT_VULNERABILITY,
  RULE_ELEMENT_TYPES.DAMAGE_REDUCTION, RULE_ELEMENT_TYPES.DAMAGE_ABSORPTION, RULE_ELEMENT_TYPES.ROLL_OUTCOME];
/** The profile fields its own `ignore-resistance`, `ignore-immunity` and `lower-immunity` on `damage.received` fill: defenses it has lost. */
const LOST_DEFENSES = {"ignore-resistance": "ignoresResistance", "ignore-immunity": "ignoresImmunity", "lower-immunity": "lowersImmunity"};

/**
 * A creature's damage profile from its own grants: every damage adjustment (`GrantResistance`,
 * `GrantImmunity`, ...) its active owners contribute. `owners` are `{ruleElements, source}`, one per Item
 * or effect. Returns null when nothing is granted, so callers can omit the profile.
 */
export function damageProfileFromRuleElements(owners=[], context={}) {
  const profile = emptyContributions().damageAdjustments;
  const lost = {};
  for ( const {ruleElements=[], source=null} of owners ) {
    const {contributions} = collectRuleElementContributions({ruleElements, context, source, types: DAMAGE_PROFILE_TYPES});
    for ( const [kind, entries] of Object.entries(contributions.damageAdjustments) ) profile[kind].push(...entries);
    for ( const {outcome, domains, damageTypes=[]} of contributions.rollOutcomes ) {
      if ( !LOST_DEFENSES[outcome] || !domains.includes("damage.received") ) continue;
      lost[LOST_DEFENSES[outcome]] = uniqueStrings([...(lost[LOST_DEFENSES[outcome]] ?? []), ...damageTypes]);
    }
  }
  return (Object.values(profile).some(entries => entries.length) || Object.keys(lost).length) ? {...profile, ...lost} : null;
}

/**
 * The resources a creature's grants give (`GrantResource`), one entry per grant, from the same owners as
 * its damage profile. Each backs the creature's pool of the same id.
 */
export function grantedResourcesFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.GRANT_RESOURCE], "resources", context);
}

/**
 * The advantage and disadvantage a creature's owners give in any of `domains` (`RollMode`), each with its
 * source. A RollMode's predicate sees `context` (for example `attack.adjacent` for "within 5 feet").
 */
export function rollModesFromRuleElements(owners=[], {domains=[], context={}}={}) {
  return contributionsInDomains(owners, RULE_ELEMENT_TYPES.ROLL_MODE, "rollModes", domains, context);
}

/** The forced outcomes (`RollOutcome`) a creature's owners give in any of `domains`. */
export function rollOutcomesFromRuleElements(owners=[], {domains=[], context={}}={}) {
  return contributionsInDomains(owners, RULE_ELEMENT_TYPES.ROLL_OUTCOME, "rollOutcomes", domains, context);
}

/**
 * The conditions a creature's owners make it immune to (`ConditionImmunity`), as condition ids; with `{byGiver: true}`
 * `{conditions, giver}` instead, `giver` the `{conditions, from}` immunities that hold only against some givers.
 */
export function conditionImmunitiesFromRuleElements(owners=[], context={}, {byGiver=false}={}) {
  const of = key => contributionsOf(owners, [RULE_ELEMENT_TYPES.CONDITION_IMMUNITY], key, context);
  const conditions = [...new Set(of("conditionImmunities"))];
  return byGiver ? {conditions, giver: of("giverConditionImmunities")} : conditions;
}

/**
 * Whether a creature's movement provokes Opportunity Attacks (`AvoidOpportunityAttacks`): `always` when one of its rules
 * names no movement mode, else the modes in which it does not (`["fly"]`: Flyby); `feet` when only a move's first feet don't;
 * `from` when only those of creatures it gave one of these conditions or effects.
 */
export function opportunityAttackAvoidanceFromRuleElements(owners=[], context={}) {
  const entries = contributionsOf(owners, [RULE_ELEMENT_TYPES.AVOID_OPPORTUNITY_ATTACKS], "opportunityAttackAvoidance", context);
  const feet = Math.max(0, ...entries.map(entry => entry.feet ?? 0));
  const from = [...new Set(entries.flatMap(entry => entry.from ?? []))];
  return {always: entries.some(entry => !entry.movementModes.length && !entry.feet && !entry.from),
    movementModes: [...new Set(entries.flatMap(entry => entry.movementModes))], ...(feet ? {feet} : {}), ...(from.length ? {from} : {})};
}

/** The pools a creature's further attacks of an Attack action are paid from (`ExtraAttack`), as resource ids. */
export function extraAttacksFromRuleElements(owners=[], context={}) {
  return [...new Set(contributionsOf(owners, [RULE_ELEMENT_TYPES.EXTRA_ATTACK], "extraAttacks", context))];
}

/** The attacks a creature's weapon attacks open (`AttackOpening`), as `{key, label, opener, attack, free, weapon?, near?, anyAttack?, abilityDamage?}`. */
export function attackOpeningsFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.ATTACK_OPENING], "attackOpenings", context);
}

/** The ways a creature's owners give it to work out its Armor Class (`ArmorClass`), as `{id, label, value, armor}`. */
export function armorClassesFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.ARMOR_CLASS], "armorClasses", context);
}

/** The `Suppress` rules a creature's owners give it: the source tags of its other rules that count for nothing. */
export function suppressionsFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.SUPPRESS], "suppressions", context);
}

/** The auras (`Aura`) a creature's owners give it: each grants its rules to creatures within its radius. */
export function aurasFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.AURA], "auras", context);
}

/** The changes to a d20 test a creature's owners let it pay for (`TestOffer`), as `{id, name, spec}`, for the roll's `context`. */
export function testOffersFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.TEST_OFFER], "testOffers", context);
}

/** What a creature's owners give the creatures it summons (`SummonRules`), for the summoning Action's `context.tags`. */
export function summonRulesFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.SUMMON_RULES], "summonRules", context);
}

/**
 * A creature benefits from one copy of the same aura at a time (2024 Aura of Protection; generally, the same feature's
 * effects don't combine), while different auras stack. Of the aura owners granted to a creature (`{ruleElements,
 * source: {aura, bearerTokenId, parent}}`), copies share their aura id and the name of the feature giving it (rule ids
 * alone repeat across homebrew features). The copy kept is the most potent, as when same-named effects meet: its numeric
 * Modifiers add up to the largest size (the bigger bonus of an ally aura, the bigger penalty of an enemy one); on a tie,
 * the lowest bearer Token id, so every client keeps the same one. Copies whose rules read `source.bearerTokenId` are
 * each bearer's own.
 * An ExtraDamage counts by its average.
 */
export function bestAuraCopies(owners=[]) {
  const size = rule => Number((rule?.type === "Modifier") ? rule.data?.value : ((rule?.type === "ExtraDamage")
    ? evaluateValueExpression(rule.data?.expression ?? rule.data?.valueExpression, {diceMode: "average"}).value : 0)) || 0;
  const total = owner => Math.abs((owner.ruleElements ?? []).reduce((sum, rule) => sum + size(rule), 0));
  const best = new Map();
  for ( const owner of owners ) {
    // Copies whose rules read their bearer (Rage of the Wilds' Wolf: its bearer's allies) grant different attackers, so
    // each bearer's is kept. shortcut: such copies' Modifiers add up where several hold; upgrade by choosing after predicates.
    const ownBearer = /source\.bearerTokenId|"(?:creature|actsFor)":"bearer"/.test(JSON.stringify(owner.ruleElements ?? []));
    const key = JSON.stringify([owner.source?.aura ?? null, owner.source?.parent?.name ?? null,
      ownBearer ? (owner.source?.bearerTokenId ?? null) : null]);
    const kept = best.get(key);
    const [mine, theirs] = [total(owner), kept ? total(kept) : -Infinity];
    if ( (mine > theirs) || ((mine === theirs) && (String(owner.source?.bearerTokenId) < String(kept.source?.bearerTokenId))) ) {
      best.set(key, owner);
    }
  }
  const kept = new Set(best.values());
  return owners.filter(owner => kept.has(owner));
}

/** The extra damage (`ExtraDamage`) a creature's owners add to an Action's damage in any of `domains`. */
export function extraDamageFromRuleElements(owners=[], {domains=[], context={}}={}) {
  return contributionsInDomains(owners, RULE_ELEMENT_TYPES.EXTRA_DAMAGE, "extraDamage", domains, context);
}

function contributionsInDomains(owners, type, key, domains, context) {
  const wanted = domains && new Set(domains);
  return contributionsOf(owners, [type], key, context).filter(entry => !wanted || entry.domains.some(domain => wanted.has(domain)));
}

/** The damage die minimums (`DamageDieMinimum`) a creature's owners give in any of `domains`. */
export function dieMinimumsFromRuleElements(owners=[], {domains=[], context={}}={}) {
  return contributionsInDomains(owners, RULE_ELEMENT_TYPES.DAMAGE_DIE_MINIMUM, "dieMinimums", domains, context);
}

/** The rules that may count only when the roller says so (`data.onlyWhen`), and the domains whose rolls ask for it. */
const SITUATIONAL_TYPES = [RULE_ELEMENT_TYPES.MODIFIER, RULE_ELEMENT_TYPES.ROLL_MODE, RULE_ELEMENT_TYPES.ROLL_OUTCOME];
export const SITUATIONAL_DOMAINS = /^(check|save|initiative)(\.|$)/;
const SITUATION_LENGTH = 80;

/** What a rule's roller must say holds for it to count (`onlyWhen`: "picking a lock"), or null. */
const situationOf = rule => ((typeof rule?.data?.onlyWhen === "string") ? rule.data.onlyWhen.trim() : null) || null;

/** Why a rule's `onlyWhen` can't be asked of a roller, or null. */
function onlyWhenIssue(ruleElement) {
  const {onlyWhen, ...data} = ruleElement.data ?? {};
  if ( onlyWhen == null ) return null;
  if ( !SITUATIONAL_TYPES.includes(ruleElement.type) ) return "onlyWhen is for a Modifier, RollMode or RollOutcome only.";
  if ( !situationOf(ruleElement) || (situationOf(ruleElement).length > SITUATION_LENGTH) ) return `onlyWhen is a text of 1 to ${SITUATION_LENGTH} characters.`;
  return normalizeStrings(data.domains ?? data.domain ?? data.selector).every(domain => SITUATIONAL_DOMAINS.test(domain)) ? null
    : "onlyWhen is asked on checks, saves and Initiative only.";
}

/**
 * The situations a creature's owners have rules for in any of `domains` (`onlyWhen`), each once, for its roller to say
 * which hold: a rule whose predicate fails is not asked about. Those said to hold are the context's `situations`.
 */
export function situationsFromRuleElements(owners=[], {domains=[], context={}}={}) {
  const wanted = new Set(domains);
  return [...new Set(owners.flatMap(({ruleElements=[], source=null}) => collectionContents(ruleElements).flatMap((rule, index) => {
    if ( (rule?.data?.onlyWhen ?? rule?.onlyWhen) == null ) return [];
    const situation = situationOf(normalizeRuleElementDefinition(rule, {source, index}));
    const {contributions} = evaluateRuleElement(rule, {...context, situations: [situation]}, {source, index});
    return [...contributions.modifiers, ...contributions.rollModes, ...contributions.rollOutcomes]
      .some(entry => entry.domains.some(domain => wanted.has(domain))) ? [situation] : [];
  })))];
}

/** The proficiencies (`Proficiency`) a creature's owners give in any of `domains`, or in anything without: `{domains, level}`. */
export function proficienciesFromRuleElements(owners=[], {domains=null, context={}}={}) {
  return contributionsInDomains(owners, RULE_ELEMENT_TYPES.PROFICIENCY, "proficiencies", domains, context);
}

/** Each ceiling a creature's owners put on a resource (`ResourceCap`): `{resources, maximum, source}`. */
export const resourceCapEntries = (owners=[], context={}) => contributionsOf(owners, [RULE_ELEMENT_TYPES.RESOURCE_CAP], "resourceCaps", context);

/** The lowest ceiling each resource has from a creature's owners (`ResourceCap`), as `{resourceId: maximum}`. */
export function resourceCapsFromRuleElements(owners=[], context={}) {
  const caps = {};
  for ( const cap of resourceCapEntries(owners, context) ) {
    for ( const id of cap.resources ) caps[id] = Math.min(caps[id] ?? Infinity, cap.maximum);
  }
  return caps;
}

/** The changes a creature's owners make to its ability scores (`AbilityScore`): `{ability, mode, value, maximum, fatal?}`. */
export function abilityScoreChangesFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.ABILITY_SCORE], "abilityScores", context);
}

/** The creature types a creature's owners make it (`CreatureType`): `{creatureType, subtype?, mode?}`, in their order; the last that adds none counts. */
export function creatureTypesFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.CREATURE_TYPE], "creatureTypes", context);
}

export const ABILITY_SCORE_MODES = Object.freeze(["add", "upgrade", "downgrade", "override"]);

/**
 * An ability score after its changes, in this order:
 * - `add` raises it, to at most `maximum` (20 unless the rule says: an Ioun Stone's +2, a Manual's +2 to 22);
 *   a score already above that maximum stays. A negative add lowers it (a Shadow's Strength drain);
 * - `upgrade` sets it to at least the value (a Belt of Giant Strength's 21);
 * - `downgrade` to at most the value;
 * - `override` sets it outright.
 */
export function abilityScoreAfter(base, changes=[]) {
  let score = Number(base) || 0;
  const of = mode => changes.filter(change => change.mode === mode);
  for ( const change of of("add") ) {
    score = change.value < 0 ? score + change.value : Math.max(score, Math.min(score + change.value, change.maximum ?? 20));
  }
  for ( const change of of("upgrade") ) score = Math.max(score, change.value);
  for ( const change of of("downgrade") ) score = Math.min(score, change.value);
  for ( const change of of("override") ) score = change.value;
  return Math.max(score, 0);
}

/**
 * The Speeds a creature's grants give (`GrantMovement`): `{mode, distance}`, one per grant. The feet of those that `extend` are on
 * each other grant of their mode, or one grant of their own where there is none; `hover` of either counts.
 */
export function grantedMovementFromRuleElements(owners=[], context={}) {
  const entries = contributionsOf(owners, [RULE_ELEMENT_TYPES.GRANT_MOVEMENT], "movement", context);
  const grants = entries.filter(entry => !entry.extend).map(entry => (entry.hover ? {...entry.capability, hover: true} : entry.capability));
  for ( const {capability, hover} of entries.filter(entry => entry.extend) ) {
    // A Speed of 0 is none to add to.
    const own = grants.flatMap((grant, index) => (((grant.mode === capability.mode) && (grant.distance > 0)) ? [index] : []));
    if ( !own.length ) grants.push({...capability, ...(hover ? {hover: true} : {})});
    for ( const index of own ) grants[index] = {...grants[index], distance: grants[index].distance + capability.distance, ...(hover ? {hover: true} : {})};
  }
  return grants;
}

/* -------------------------------------------- */

/**
 * Rules a reading of modifiers found sound. A creature is read once per statistic, and every rule is read so a broken one is
 * reported; one that contributed is then left out where it adds no modifier, unless its values read the creature. A changed
 * rule is a new object, so it is read again; one changed in place still gives its modifiers, only its failure goes unreported.
 */
const SOUND_RULES = new WeakSet();

/** The Modifiers of `ruleElements` on `domain` (one, or a list: on any of them, their rules seeing the first), or all without one. */
export function modifiersFromRuleElements({ruleElements=[], domain=null, context={}, source=null}={}) {
  const domains = [domain ?? []].flat();
  const result = collectRuleElementContributions({
    ruleElements,
    context: {domain: domains[0] ?? null, ...context},
    source,
    sound: SOUND_RULES,
    again: rule => mayBeOfTypes(rule, [RULE_ELEMENT_TYPES.MODIFIER]) && modifierMatchesDomain({...rule.data, ...rule}, domains)
  });
  return {
    ...result,
    modifiers: result.contributions.modifiers.filter(modifier => modifierMatchesDomain(modifier, domains))
  };
}

/* -------------------------------------------- */

function modifierRuleElement(ruleElement) {
  const data = ruleElement.data;
  const domains = normalizeStrings(data.domains ?? data.domain ?? data.selector);
  if ( !domains.length ) {
    return handlerFailure("Modifier RuleElement requires a selector or domain.");
  }
  // `pool`: a use of that pool of its creature it spends each time it counts (`metadata.fromPool`; read by the healing a
  // creature receives, WildPathActor#_preUpdate, the only reader, so another domain is refused rather than never spent).
  if ( (data.pool != null) && ((typeof data.pool !== "string") || !data.pool || domains.some(domain => domain !== "healing.received")) ) {
    return handlerFailure("Modifier RuleElement pool must be a pool id, on healing.received only.");
  }
  // A share of its Hit Point maximum (WildPathActor#healingCeiling): 0.5, not 50.
  const share = data.value ?? ((data.valueExpression?.type === "constant") ? data.valueExpression.value : null);
  if ( domains.includes("healing.received.ceiling") && (share != null) && !((Number(share) > 0) && (Number(share) <= 1)) ) {
    return handlerFailure("A Modifier on healing.received.ceiling is a share of the Hit Point maximum: above 0, at most 1.");
  }
  const selector = data.selector ?? domains[0] ?? null;
  return success({
    modifiers: [{
      id: data.modifierId ?? data.id ?? ruleElement.id,
      slug: data.slug ?? data.modifierId ?? data.id ?? ruleElement.id,
      label: data.label ?? ruleElement.label ?? ruleElement.id,
      selector,
      domains,
      type: data.modifierType ?? data.type ?? "untyped",
      value: data.value,
      valueExpression: clonePlain(data.valueExpression ?? data.expression),
      predicate: clonePlain(data.modifierPredicate ?? data.appliesIf ?? ruleElement.predicate),
      priority: finiteNumber(data.priority ?? ruleElement.priority) ?? 100,
      source: ruleElementSource(ruleElement),
      metadata: {...contributionMetadata(ruleElement, data.metadata), ...(data.pool ? {fromPool: data.pool} : {})},
      enabled: data.enabled !== false,
      suppressed: data.suppressed === true
    }]
  });
}

function grantResourceRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  // `{item}` in its id is the granting Item's id: each copy of a repeatable feat its own pool (Magic Initiate's free cast).
  const id = String(data.resourceId ?? data.resource ?? data.id ?? ruleElement.id).replaceAll("{item}", String(ruleElement.source?.id ?? ""));
  const maximum = evaluateNumeric(data.maximum ?? data.max ?? data.value ?? 0, context);
  if ( !maximum.ok ) return maximum;
  const current = data.current == null ? maximum : evaluateNumeric(data.current, context);
  // A start with dice (`current: 1d10`: a Helm of Brilliance's diamonds, a Necklace of Fireballs' 1d6 + 3 beads) is rolled
  // once, when its pool is first stored (WildPathActor#syncItemRecords): `roll`. It is valid when only its dice are unrolled.
  const roll = !current.ok && evaluateValueExpression(data.current, {...context, diceMode: "average"}).ok;
  if ( !current.ok && !roll ) return current;
  // A limited extra Action (Haste's): `pays`, the capabilities it pays besides its own ("action"), `actions`, a predicate
  // over the Action's tags (actionTags) it pays only for.
  const pays = data.pays ?? [];
  if ( !Array.isArray(pays) || pays.some(entry => (typeof entry !== "string") || !entry) ) {
    return handlerFailure("GrantResource pays must be an array of capability ids.");
  }
  // Set anew as a turn starts, its own or anyone's: read then, from pools that may not be stored yet now, so only the shape
  // is checked here.
  for ( const key of ["atTurnStart", "atEveryTurn"] ) {
    if ( (data[key] != null) && !Number.isFinite(data[key]) && (typeof data[key]?.type !== "string") ) {
      return handlerFailure(`GrantResource ${key} must be a number or a ValueExpression.`);
    }
  }
  const actions = data.actions ?? null;
  if ( (actions !== null) && ((typeof actions !== "object") || Array.isArray(actions)
    || (evaluatePredicate(actions, {tags: []}).code === PREDICATE_CODES.INVALID)) ) {
    return handlerFailure("GrantResource actions must be a predicate over Action tags.");
  }

  return success({
    resources: [{
      id: String(id),
      // The grant's own rule id: one feature's grant copied onto each of its Actions counts once (getGrantedResources).
      ruleId: ruleElement.id ?? null,
      label: data.label ?? String(id),
      current: roll ? 0 : Math.max(current.value, 0),
      ...(roll ? {roll: clonePlain(data.current)} : {}),
      maximum: Math.max(maximum.value, 0),
      recovery: data.recovery ?? "none",
      // Multiattack's attacks: the pool is emptied at the start of each of the creature's turns.
      ...(data.emptiesAtTurnStart === true ? {emptiesAtTurnStart: true} : {}),
      // Reactions beyond the one a creature has (a Hydra's for its heads on its own turn, a Marilith's on every turn).
      ...(data.atTurnStart != null ? {atTurnStart: clonePlain(data.atTurnStart)} : {}),
      ...(data.atEveryTurn != null ? {atEveryTurn: clonePlain(data.atEveryTurn)} : {}),
      // 2014 Lair Actions: refilled when the round passes this initiative count (20), not on its own turn.
      ...(Number.isFinite(Number(data.refillsAtInitiative)) ? {refillsAtInitiative: Number(data.refillsAtInitiative)} : {}),
      // Recharge (a breath weapon): at the start of the creature's turn a d6 of this or more refills the pool.
      ...(Number.isInteger(Number(data.recharge)) && (Number(data.recharge) >= 2) && (Number(data.recharge) <= 6)
        ? {recharge: Number(data.recharge)} : {}),
      // A partial refill on a rest, a number or ValueExpression: `{shortRest: 1}` ("regain one use on a Short Rest"),
      // `{longRest: 1d6 + 1}` (a wand's charges at dawn). A full refill is `recovery`.
      ...(data.regain ? {regain: Object.fromEntries(["shortRest", "longRest"].filter(rest => data.regain[rest] != null)
        .map(rest => [rest, clonePlain(data.regain[rest])]))} : {}),
      ...(pays.length ? {pays: [...pays]} : {}),
      ...(actions ? {actions: clonePlain(actions)} : {}),
      source: ruleElementSource(ruleElement),
      metadata: contributionMetadata(ruleElement, data.metadata)
    }]
  });
}

/**
 * `from: ["spell"]`: a damage grant only against damage with one of these causes (damageCauses), beside its `damageTypes`
 * (`tags`, older, widens it instead: a type or a tag). `notFrom: ["magical"]`: never against damage with one of these.
 */
function causesOf(data) {
  const from = normalizeStrings(data.from);
  const notFrom = normalizeStrings(data.notFrom);
  return {...(from.length ? {from} : {}), ...(notFrom.length ? {notFrom} : {})};
}

/** A damage grant's handler, refusing a `notFrom` that names no causes. */
function withCauses(handler) {
  return (ruleElement, context) => {
    const {notFrom} = ruleElement.data;
    return ((notFrom != null) && !(Array.isArray(notFrom) && notFrom.length && notFrom.every(cause => (typeof cause === "string") && cause)))
      ? handlerFailure(`${ruleElement.type} RuleElement notFrom must list causes.`) : handler(ruleElement, context);
  };
}

/**
 * A Resistance, Immunity or Vulnerability to damage, with what `extras` reads of its own: an Immunity with `heals: true`
 * has its creature regain as many Hit Points as it would have taken (a golem's Absorption).
 */
function damageGrantRuleElement(kind, extras=() => ({})) {
  return withCauses(ruleElement => {
    const data = ruleElement.data;
    return success({
      damageAdjustments: {
        [kind]: [{
          id: data.adjustmentId ?? data.id ?? ruleElement.id,
          damageTypes: normalizeStrings(data.damageTypes ?? data.types ?? data.damageType),
          tags: normalizeStrings(data.tags),
          ...causesOf(data),
          ...extras(data),
          metadata: contributionMetadata(ruleElement, data.metadata)
        }]
      }
    });
  });
}

/**
 * Damage its creature takes is reduced by `amount` (a number or ValueExpression its creature works out), before its
 * Resistance and Vulnerability: Heavy Armor Master's Proficiency Bonus off Bludgeoning, Piercing and Slashing damage
 * while wearing Heavy armor (its predicate). `damageTypes` or `tags` limit it; with neither it reduces any damage.
 * `attackOnly: true` limits it to damage an attack's hit deals (Heavy Armor Master's "hit by an attack").
 * `limit` makes `amount` a bound on one hit's damage instead: "ceiling", the most of it that is dealt, or "threshold",
 * less than which deals none. `damageTypes`, `from` and the rest limit what it bounds as they limit a reduction.
 */
function damageReductionRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  if ( (data.limit != null) && !["ceiling", "threshold"].includes(data.limit) ) {
    return handlerFailure("A DamageReduction's limit is ceiling or threshold.");
  }
  const amount = evaluateNumeric(data.amount ?? 0, context);
  if ( !amount.ok ) return amount;
  if ( data.limit && !(amount.value >= 1) ) return handlerFailure(`A DamageReduction's ${data.limit} needs an amount of at least 1.`);
  return success({
    damageAdjustments: {
      reductions: [{
        id: data.adjustmentId ?? ruleElement.id,
        type: "flat",
        amount: data.limit ? Math.floor(amount.value) : Math.max(amount.value, 0),
        ...(data.limit ? {limit: data.limit} : {}),
        damageTypes: normalizeStrings(data.damageTypes ?? data.types ?? data.damageType),
        tags: normalizeStrings(data.tags),
        ...causesOf(data),
        ...(data.attackOnly === true ? {attackOnly: true} : {}),
        metadata: contributionMetadata(ruleElement, data.metadata)
      }]
    }
  });
}

/**
 * Damage its creature takes goes to its `pool` first, up to what the pool holds, after its Resistance and Vulnerability,
 * and spends the pool by what it takes (an Arcane Ward's Hit Points); the rest reaches its Temporary Hit Points and Hit
 * Points. A pool at 0 takes nothing. `damageTypes` or `tags` limit it, as `DamageReduction`'s.
 */
function damageAbsorptionRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  if ( !data.pool || (typeof data.pool !== "string") ) {
    return handlerFailure("DamageAbsorption RuleElement requires a pool id.");
  }
  const held = evaluateNumeric({type: "resource-current", resource: data.pool}, context);
  if ( !held.ok ) return held;
  return success({
    damageAdjustments: {
      absorptions: [{
        id: data.adjustmentId ?? ruleElement.id,
        type: "flat",
        amount: Math.max(held.value, 0),
        damageTypes: normalizeStrings(data.damageTypes ?? data.types ?? data.damageType),
        tags: normalizeStrings(data.tags),
        // In its metadata, which the damage resolver keeps on its result: what the durability resolver spends.
        metadata: {...contributionMetadata(ruleElement, data.metadata), fromPool: data.pool}
      }]
    }
  });
}

/**
 * Immunity to conditions: applying one of `conditions` to the creature does nothing. With `from` (a predicate judged on
 * the condition's giver as `actor`, as a targeting `eligible` judges a creature), only one given by such a creature:
 * Magic Circle's "can't gain the Charmed or Frightened condition from the creature" for the chosen types. With
 * `suppressOnly: true` too, such a condition is still given and only has no effect while this holds: Hallow's "isn't
 * Charmed or Frightened by them while in the area".
 */
function conditionImmunityRuleElement(ruleElement) {
  const conditions = normalizeStrings(ruleElement.data.conditions ?? ruleElement.data.conditionIds);
  if ( !conditions.length ) return handlerFailure("ConditionImmunity RuleElement requires conditions.");
  const {from, suppressOnly} = ruleElement.data;
  if ( (suppressOnly !== undefined) && ((typeof suppressOnly !== "boolean") || (from === undefined)) ) {
    return handlerFailure("ConditionImmunity RuleElement's suppressOnly must be a boolean beside from.");
  }
  if ( from === undefined ) return success({conditionImmunities: conditions});
  if ( !from || (typeof from !== "object") || Array.isArray(from) || (evaluatePredicate(from, {}).code === PREDICATE_CODES.INVALID) ) {
    return handlerFailure("ConditionImmunity RuleElement's from must be a predicate.");
  }
  return success({giverConditionImmunities: [{conditions, from: clonePlain(from), ...(suppressOnly ? {suppressOnly} : {})}]});
}

/**
 * 2024 Extra Attack: the creature's weapon attacks that cost the Action may be paid from the `resourceId` pool instead,
 * and paying one with the Action fills that pool (the other attacks of that Attack action). Its `GrantResource` gives
 * the pool, empty, emptied at the start of each turn.
 */
function extraAttackRuleElement(ruleElement) {
  const resourceId = ruleElement.data.resourceId ?? ruleElement.data.resource ?? null;
  if ( !resourceId ) return handlerFailure("ExtraAttack RuleElement requires a resourceId.");
  return success({extraAttacks: [String(resourceId)]});
}

/**
 * A weapon attack that opens another (the Light property): once its creature makes an attack `opener` fits as part of the
 * Attack action, one attack `attack` fits, with another weapon, costs a Bonus Action that turn, or nothing where `free`
 * fits (Nick). Its damage leaves out the ability modifier unless that is negative (the `ability-damage` RollOutcome keeps
 * it). All three are predicates over the attack's tags (attackTags) and `mastery:<name>`, the mastery its creature uses.
 * Optional: `weapon: "same"`, the opener's own weapon instead of another; `near`, only another creature within that many feet
 * of one the opener attacked, and with `unattacked` one it has not attacked this turn; `onHit`, only once the opener hits;
 * `anyAttack`, opened by any attack on its turn, not only the Attack action's; `abilityDamage`, its damage keeps the ability
 * modifier.
 */
function attackOpeningRuleElement(ruleElement) {
  const {opener, attack, free=null, weapon="other", near=null} = ruleElement.data;
  const flags = ["unattacked", "onHit", "anyAttack", "abilityDamage"];
  const predicate = value => isPlainObject(value) && (evaluatePredicate(value, {tags: []}).code !== PREDICATE_CODES.INVALID);
  if ( !predicate(opener) || !predicate(attack) || ((free !== null) && !predicate(free)) ) {
    return handlerFailure("AttackOpening RuleElement requires opener and attack predicates, and free, if set, is one.");
  }
  if ( !["same", "other"].includes(weapon) || ((near !== null) && !(Number.isFinite(near) && (near > 0)))
    || flags.some(key => ![undefined, true, false].includes(ruleElement.data[key])) || (ruleElement.data.unattacked && (near === null)) ) {
    return handlerFailure("AttackOpening RuleElement weapon is same or other, near a distance in feet, which unattacked needs, and its flags true or false.");
  }
  return success({attackOpenings: [{key: ruleElement.id.replace(/[.:]/g, "_"), label: ruleElement.label ?? null,
    opener: clonePlain(opener), attack: clonePlain(attack), free: clonePlain(free), ...((weapon === "same") ? {weapon} : {}),
    ...(near ? {near} : {}), ...Object.fromEntries(flags.filter(key => ruleElement.data[key]).map(key => [key, true]))}]});
}

/**
 * A way to work out the creature's Armor Class (2024): `value`, a number or ValueExpression ("11 + Agility modifier",
 * "10 + Agility + Fortitude modifiers"). `armor: true` is armor it wears; while it wears any, its unarmored ways
 * (Unarmored Defense, Mage Armor) do not count. Its AC uses the best that counts; bonuses (a Shield) add to it.
 * `minimum: true` is a floor instead (Barkskin: "an Armor Class of 17 if its AC is lower than that"), typed AC too.
 */
function armorClassRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  const value = evaluateNumeric(data.value ?? data.valueExpression, context);
  if ( !value.ok ) return value;
  return success({armorClasses: [{id: data.id ?? ruleElement.id, label: data.label ?? ruleElement.label ?? ruleElement.id,
    value: value.value, armor: data.armor === true, ...(data.minimum === true ? {minimum: true} : {}),
    source: ruleElementSource(ruleElement)}]});
}

/**
 * The creature provokes no Opportunity Attacks: when it moves in one of `movementModes`, or always when none is named; with
 * `feet`, only over the first `feet` of each of its moves; with `from` (condition or effect ids), only from the creatures it
 * gave one of them ("the creature you hit can't make Opportunity Attacks against you").
 */
function avoidOpportunityAttacksRuleElement(ruleElement) {
  const {feet, from, movementModes} = ruleElement.data;
  if ( from != null ) {
    const ids = normalizeStrings(from);
    if ( !ids.length || (feet != null) || normalizeStrings(movementModes).length ) return handlerFailure(
      "AvoidOpportunityAttacks from is a list of condition or effect ids, without feet or movementModes.");
    return success({opportunityAttackAvoidance: [{movementModes: [], from: ids}]});
  }
  if ( feet != null ) {
    if ( !(Number.isFinite(feet) && (feet > 0)) || normalizeStrings(movementModes).length ) return handlerFailure(
      "AvoidOpportunityAttacks feet is a number above 0, without movementModes.");
    return success({opportunityAttackAvoidance: [{movementModes: [], feet}]});
  }
  return success({opportunityAttackAvoidance: [{movementModes: normalizeStrings(ruleElement.data.movementModes)}]});
}

/** The details a creature's grants let it know of another (`Reveal` with `toBearer`), judged with `context`. */
export function knownDetailsFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.REVEAL], "knows", context);
}

/** The links of the creatures a creature's gear and features let it control (`ControlCreature`). */
export function controlLinksFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.CONTROL_CREATURE], "controlLinks", context);
}

/** What companions a creature may have (`CompanionLimit`; helpers/companion-limits.mts). */
export function companionLimitsFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.COMPANION_LIMIT], "companionLimits", context);
}

/** The senses a creature's grants give (`GrantSense`): `{sense, range}`, one per grant. */
export function grantedSensesFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.GRANT_SENSE], "senses", context);
}

/** The creatures a creature is unseen by (`Unseen`): the predicate of each rule, judged on the one that looks. */
export function unseenByFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.UNSEEN], "unseenBy", context);
}

/** The light a creature's grants shed (`GrantLight`): `{bright, dim, angle}`, one per grant. */
export function grantedLightsFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.GRANT_LIGHT], "lights", context);
}

/** The languages a creature's grants give (`GrantLanguage`): `{language, range, spokenOnly, writtenOnly, understood, bond}`, one each. */
export function grantedLanguagesFromRuleElements(owners=[], context={}) {
  return contributionsOf(owners, [RULE_ELEMENT_TYPES.GRANT_LANGUAGE], "languages", context);
}

/**
 * A language it knows or understands (2024): `language` is a language's key, `any` (every language: Comprehend
 * Languages, Tongues), `beasts` (Speak with Animals) or `telepathy`. `range` in feet (Telepathy's); `spokenOnly`: only
 * what is spoken (Tongues, Speak with Animals), not written; `writtenOnly`: only what is written (The Third Eye's "read
 * any language"), not spoken; `understood`: what it says is understood by any creature that knows a language (Tongues);
 * `bond`: only among creatures sharing the bond (Telepathic Bond).
 */
function grantLanguageRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  const language = String(data.language ?? "").trim();
  if ( !language ) return handlerFailure("GrantLanguage RuleElement requires a language.");
  const range = (data.range == null) ? {ok: true, value: null} : evaluateNumeric(data.range, context);
  if ( !range.ok ) return range;
  return success({languages: [{language, range: range.value, spokenOnly: data.spokenOnly === true, writtenOnly: data.writtenOnly === true,
    understood: data.understood === true, bond: data.bond === true, source: ruleElementSource(ruleElement)}]});
}

/**
 * What a creature learns of another, `details`: `defenses` (its AC and save bonuses, so the odds against it show,
 * whatever the table's house rule) and `damage` (its Immunities, Resistances and Vulnerabilities). On an effect it is
 * what the effect's bearer reveals to whoever applied it; with `toBearer: true` it is what its bearer knows of any other
 * creature its predicate holds for (`related.target`, and `reveal.fromBearer`: the statuses that one bears from it).
 */
function revealRuleElement(ruleElement) {
  const {details=["defenses"], toBearer} = ruleElement.data;
  const known = normalizeStrings(details);
  if ( !known.length || known.some(detail => !REVEAL_DETAILS.includes(detail)) ) {
    return handlerFailure(`Reveal details must be among ${REVEAL_DETAILS.join(", ")}.`);
  }
  if ( (toBearer !== undefined) && (typeof toBearer !== "boolean") ) {
    return handlerFailure("Reveal toBearer must be a boolean.");
  }
  return success(toBearer ? {knows: known} : {reveals: known});
}
const REVEAL_DETAILS = ["defenses", "damage"];

/**
 * A sense (Darkvision, Blindsight, Tremorsense, Truesight) out to `range` feet: `{sense, range}`. With `add`, those feet
 * are added to that sense where its creature has it from elsewhere, and give nothing where it has not; with `extend` they
 * are added there, and give the sense out to `range` where it has not. `of`: a predicate on another creature, only those it
 * holds for being noticed by it (`system.limitedSenses`, senses.mts), with neither.
 */
function grantSenseRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  if ( (data.add !== undefined) && (typeof data.add !== "boolean") ) return handlerFailure("GrantSense add must be a boolean.");
  if ( (data.extend !== undefined) && ((typeof data.extend !== "boolean") || (data.extend && data.add)) ) {
    return handlerFailure("GrantSense extend must be a boolean, and not beside add.");
  }
  if ( data.extend && (data.sense === "blindBeyond") ) return handlerFailure("GrantSense extend does not apply to blindBeyond, a limit.");
  if ( data.add && (data.sense === "blindBeyond") ) return handlerFailure("GrantSense add does not apply to blindBeyond, a limit.");
  if ( data.of !== undefined ) {
    if ( !LIMITED_SENSES.includes(data.sense) ) return handlerFailure(`GrantSense of goes with ${LIMITED_SENSES.join(", ")} only.`);
    if ( data.add || data.extend || !isPredicate(data.of) ) return handlerFailure("GrantSense of is a predicate on the creature noticed, without add or extend.");
  }
  const range = evaluateNumeric(data.range ?? data.value ?? 0, context);
  if ( !range.ok ) return range;
  return success({senses: [{sense: String(data.sense ?? ""), range: range.value, ...(data.add ? {add: true} : {}), ...(data.extend ? {extend: true} : {}),
    ...(data.of ? {of: data.of} : {}), source: ruleElementSource(ruleElement)}]});
}

/** The senses that can notice only some creatures (`of`): those that show a creature darkness or being Invisible would hide. */
export const LIMITED_SENSES = Object.freeze(["blindsight", "tremorsense", "truesight", "seeInvisibility", "etherealSight"]);

/** Whether `value` is a predicate its evaluator can read. */
const isPredicate = value => Boolean(value) && (typeof value === "object") && !Array.isArray(value) && (Object.keys(value).length > 0)
  && (evaluatePredicate(value, {tags: []}).code !== PREDICATE_CODES.INVALID);

/**
 * Its creature can't be seen by the creatures `by` holds for (a predicate on the one that looks: its type, its conditions,
 * `fromSource.<status>`, one it has from this creature), as if it had the Invisible condition toward them alone
 * (`system.unseenBy`, senses.mts).
 */
function unseenRuleElement({data}) {
  return isPredicate(data.by) ? success({unseenBy: [data.by]}) : handlerFailure("An Unseen RuleElement requires by, a predicate on the creature that looks.");
}

/**
 * Light its creature sheds (a lit Torch: Bright Light 20 feet, Dim Light 20 more): `bright` and `dim` radii in feet, dim
 * counted from the creature (40 for the Torch), and `angle` for a cone (a Bullseye Lantern's 60). `sunlight`: it is
 * sunlight (foundry-v14-sunlight.mts), as a lasting area's light can be.
 */
function grantLightRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  if ( (data.sunlight !== undefined) && (typeof data.sunlight !== "boolean") ) {
    return handlerFailure("GrantLight sunlight must be a boolean.");
  }
  const bright = evaluateNumeric(data.bright ?? 0, context);
  if ( !bright.ok ) return bright;
  const dim = evaluateNumeric(data.dim ?? data.bright ?? 0, context);
  if ( !dim.ok ) return dim;
  const angle = Number(data.angle);
  return success({lights: [{bright: Math.max(bright.value, 0), dim: Math.max(dim.value, bright.value, 0),
    ...(((angle > 0) && (angle < 360)) ? {angle} : {}), ...(data.sunlight ? {sunlight: true} : {}), source: ruleElementSource(ruleElement)}]});
}

/**
 * A Speed for a mode (`{mode, distance, hover?}`). With `extend` its feet are added to that Speed where its creature has it
 * from elsewhere, and give it where it has not (grantedMovementFromRuleElements). To only raise one, a Modifier on `speed.<mode>`.
 */
function grantMovementRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  if ( (data.extend !== undefined) && (typeof data.extend !== "boolean") ) return handlerFailure("GrantMovement extend must be a boolean.");
  if ( data.extend && ((data.mode ?? data.movementMode ?? "walk") === "walk") ) {
    return handlerFailure("GrantMovement extend is for another Speed than walking, which every creature has: use a Modifier on resources.movement.max.");
  }
  // `aloft`: an effect holds its creature that many feet up while it lasts (foundry-v14-falling), so it does not fall meanwhile.
  if ( (data.aloft != null) && !(Number.isFinite(data.aloft) && (data.aloft > 0) && (data.mode === "fly")) ) {
    return handlerFailure("GrantMovement aloft is a number of feet above 0, on the mode fly.");
  }
  const distance = evaluateNumeric(data.distance ?? data.value ?? 0, context);
  if ( !distance.ok ) return distance;
  return success({
    movement: [{
      id: data.movementId ?? data.id ?? ruleElement.id,
      capability: createMovementCapability({
        mode: data.mode ?? data.movementMode ?? "walk",
        distance: distance.value,
        unit: data.unit ?? "ft"
      }),
      // A flying creature that can hover does not fall when it is knocked Prone (2024).
      ...(((data.hover === true) || data.aloft) ? {hover: true} : {}),
      ...(data.extend ? {extend: true} : {}),
      source: ruleElementSource(ruleElement),
      metadata: contributionMetadata(ruleElement, data.metadata)
    }]
  });
}

/**
 * Advantage or disadvantage on d20 rolls in the named domains: a creature's own (`attack`, `attack.melee`,
 * `save`, `save.agility`, `check`, ...) or attack rolls made against it (`attacked`, `attacked.ranged`, ...).
 */
/**
 * Extra damage an Action deals in `domains` (the damage domains: `damage`, `damage.melee`, `damage.weapon`, ...):
 * "+1d6 fire when you hit with a melee attack" is `{domains: ["damage.melee"], expression: 1d6, damageType: "fire"}`.
 * It joins the Action's own damage (one roll, doubled on a critical); `once: "turn"` limits it to once per turn. With
 * `replacesBase` it is instead rolled in place of the weapon's own die when it is larger (a Monk's Martial Arts die).
 * With `subtract` it is a penalty (Ray of Enfeeblement's 1d8 less damage): rolled with the rest, then taken off it, down to
 * `minimum` (Reduce's 1; 0 when unset).
 */
function extraDamageRuleElement(ruleElement, context={}) {
  const data = ruleElement.data;
  const domains = normalizeStrings(data.domains ?? data.domain);
  const expression = data.expression ?? data.valueExpression ?? null;
  if ( !domains.length ) return handlerFailure("ExtraDamage RuleElement requires domains.");
  if ( !expression || (typeof expression !== "object") ) {
    return handlerFailure("ExtraDamage RuleElement requires a damage expression.");
  }
  if ( (data.once != null) && (data.once !== "turn") ) {
    return handlerFailure("ExtraDamage RuleElement once must be \"turn\".");
  }
  // Only against a creature whose attack's kept d20 shows at least this ("roll a 20": Mace of Smiting), the resolver's gate.
  if ( (data.natural != null) && !(Number.isInteger(data.natural) && (data.natural >= 1) && (data.natural <= 20)) ) {
    return handlerFailure("ExtraDamage RuleElement natural must be a whole number from 1 to 20.");
  }
  // Types its user picks from as it attacks (Conjure Minor Elementals' Acid, Cold, Fire or Lightning): the damage
  // adjustment takes, for each creature, the one that deals it the most (withChosenDamageTypes).
  const damageTypes = normalizeStrings(data.damageTypes ?? []);
  if ( (data.damageTypes != null) && !damageTypes.length ) {
    return handlerFailure("ExtraDamage RuleElement damageTypes must list damage types.");
  }
  // Damage that is no attack's names no target to count around: none. One worked out by its effect's giver counts as that
  // creature does (WildPathActor#getExtraDamage).
  const counted = (data.metadata?.fromSource) ? clonePlain(expression) : withCounts(clonePlain(expression), {...context, related: {target: null, ...context.related}});
  return success({
    extraDamage: [{id: data.id ?? ruleElement.id, domains, expression: counted, damageType: data.damageType ?? damageTypes[0] ?? null,
      ...(damageTypes.length > 1 ? {damageTypes} : {}),
      once: data.once ?? null, ...(data.replacesBase === true ? {replacesBase: true} : {}), ...(data.natural ? {natural: data.natural} : {}),
      ...(data.subtract === true ? {subtract: true, ...(Number(data.minimum) > 0 ? {minimum: Math.trunc(data.minimum)} : {})} : {}),
      source: ruleElementSource(ruleElement),
      metadata: contributionMetadata(ruleElement, data.metadata)}]
  });
}

/** How much of the Proficiency Bonus each level of a `Proficiency` adds. */
export const PROFICIENCY_LEVELS = Object.freeze({half: 0.5, proficient: 1, expertise: 2});

/**
 * Its creature is proficient in what its `domains` name: a skill (`check.stealth`), a save (`save.agility`, `save` for
 * every one), a tool (`tool.<name>`), a weapon (`weapon.<simple|martial or a weapon>`, whole or none; `weapon.{item}` is the
 * very Item the rule is on) or a kind of armor (`armor.<light|medium|heavy|shield>`, whole or none: untrainedArmor), at `level` `proficient` (the default), `half` or `expertise`. It is a level, not a
 * bonus: the highest of its creature's own and its rules' counts, once (proficiencyLevel in combat-statistics).
 */
function proficiencyRuleElement(ruleElement) {
  const data = ruleElement.data;
  const domains = normalizeStrings(data.domains ?? data.domain).map(domain => domain.replaceAll("{item}", String(ruleElement.source?.id ?? "{item}")));
  const level = data.level ?? "proficient";
  if ( !domains.length || domains.some(domain => (domain !== "save") && !/^((check|save|tool|weapon)\..|armor\.(light|medium|heavy|shield)$)/.test(domain)) ) {
    return handlerFailure("Proficiency RuleElement requires domains: check.<skill>, save, save.<ability>, tool.<name>, weapon.<category or weapon> or armor.<light, medium, heavy or shield>.");
  }
  if ( !Object.hasOwn(PROFICIENCY_LEVELS, level) ) {
    return handlerFailure("Proficiency RuleElement level must be half, proficient or expertise.");
  }
  return success({proficiencies: [{id: data.id ?? ruleElement.id, domains, level, source: ruleElementSource(ruleElement),
    metadata: contributionMetadata(ruleElement, data.metadata)}]});
}

/**
 * The least each damage die of an Action's damage in its `domains` counts as (`{domains, minimum, damageTypes?}`): 2024
 * Great Weapon Fighting's 3 on a two-handed melee weapon's dice; Elemental Adept's 2 on its type's spell dice. Rolled as
 * the dice's `min` modifier, so digital and physical dice alike show it.
 */
function damageDieMinimumRuleElement(ruleElement) {
  const data = ruleElement.data;
  const domains = normalizeStrings(data.domains ?? data.domain);
  const minimum = Math.trunc(Number(data.minimum));
  if ( !domains.length ) return handlerFailure("DamageDieMinimum RuleElement requires domains.");
  if ( !(minimum >= 2) ) return handlerFailure("DamageDieMinimum RuleElement requires a minimum of 2 or more.");
  return success({dieMinimums: [{id: data.id ?? ruleElement.id, domains, minimum, damageTypes: normalizeStrings(data.damageTypes ?? []),
    source: ruleElementSource(ruleElement), metadata: contributionMetadata(ruleElement, data.metadata)}]});
}

/**
 * A rule over Actions by their tags (`actionTags`), `{actions: <predicate>, reason?: <localization key>}`, as `key`:
 * `Forbid` (`forbids`), the Actions its creature can't use while it applies: Spell Taxed forbids `{tagsAny: ["spell"]}`,
 * Silenced `{tagsAny: ["component:verbal"]}`, Gaseous Form `{tagsAny: ["spell", "attack"]}`. `Unaffected`
 * (`unaffected`), the Actions that do nothing to its creature (`{tagsAny: ["spell:magic-missile"]}`,
 * `{tagsAll: ["school:divination"]}`): it may still be targeted, and the Action is spent. `Allow` (`allows`, with
 * `lifts`: a Forbid's id), the Actions a Forbid of that id no longer bars while it applies: Beast Spells lifts
 * `transformed` for spells without a costly Material component. `Suppress` (`suppressions`), the source tags of its
 * creature's other effects and Items that count for nothing while it applies (an Antimagic Field's
 * `{tagsAny: ["spell", "magical"]}`), matched against their source tags (effect-sources.mjs `sourceSuppressed`).
 */
function actionsRuleElement(type, key, {lifts=false, reflects=false}={}) {
  return ruleElement => {
    const data = ruleElement.data;
    const actions = data.actions;
    if ( !actions || (typeof actions !== "object") || Array.isArray(actions)
      || (evaluatePredicate(actions, {tags: []}).code === PREDICATE_CODES.INVALID) ) {
      return handlerFailure(`${type} RuleElement requires an actions predicate.`);
    }
    if ( lifts && !((typeof data.lifts === "string") && data.lifts) ) {
      return handlerFailure(`${type} RuleElement requires the id of the Forbid it lifts.`);
    }
    // Unaffected's `reflect`: an Action aimed at its creature is turned on its own user, always ({}) or when its creature's
    // `formula` rolls at least `atLeast` (a Tarrasque's 1d6, on a 6).
    const reflect = data.reflect;
    if ( (reflect !== undefined) && !(reflects && reflect && (typeof reflect === "object") && !Array.isArray(reflect)
      && ((reflect.formula === undefined) ? (reflect.atLeast === undefined)
        : ((typeof reflect.formula === "string") && reflect.formula.trim() && Number.isFinite(reflect.atLeast)))) ) {
      return handlerFailure(`${type} RuleElement's reflect must be {} or {formula, atLeast}.`);
    }
    return success({[key]: [{id: data.id ?? ruleElement.id, actions: clonePlain(actions), ...(lifts ? {lifts: data.lifts} : {}),
      ...(reflect ? {reflect: clonePlain(reflect)} : {}),
      ...(typeof data.reason === "string" ? {reason: data.reason} : {}), label: ruleElement.label ?? null,
      source: ruleElementSource(ruleElement), metadata: contributionMetadata(ruleElement, data.metadata)}]});
  };
}

/**
 * The tags a Forbid or Unaffected tests an Action by: its own, `attack` when it makes an attack roll (and
 * `attack:<type>`, `attack:ranged`: a Tarrasque's Reflective Carapace, and its statistic, `attack:weapon` or `attack:spell`, and
 * its weapon's properties, `attack:two-handed`),
 * `check` when it makes an ability check (an escape check: not a magic item's Magic action, for Fast Hands), `teleport`
 * when it teleports (Dimensional Shackles), `spell:leveled` for a spell of level 1+, its id (`id:common:dash`), what
 * it always costs (`cost:action`, `cost:bonus-action`), and `restore:<family>` for each pool it may refill, its own
 * `restores` or a choice's or its option's `restore` effect, the family being the pool's id before its first `.`
 * (`spell-slot.3`: `restore:spell-slot`; Font of Magic, Arcane Recovery). `heals` when it restores Hit Points (a
 * healing component that is not Temporary Hit Points: "a spell that restores Hit Points", Starry Form's Chalice).
 */
export function actionTags(definition, pools=[]) {
  const leveled = definition?.tags?.includes("spell") && (Number(definition.metadata?.spellLevel) >= 1);
  const attack = definition?.attack ? ["attack", ...[definition.attack.type, definition.attack.statistic].filter(Boolean)
    .map(kind => `attack:${kind}`), ...(definition.attack.properties ?? []).map(property => `attack:${property}`)] : [];
  // shortcut: one restoring option bars the whole Action, its other options too; filter options if such an Action appears.
  // A choice's own effects apply with whichever option it takes (Regain Sorcery Points' restore), its options' with each.
  const effectsOf = entry => (Array.isArray(entry?.effects) ? entry.effects : []);
  const restores = [...(definition?.restores ?? []), ...(definition?.configuration ?? [])
    .flatMap(choice => [choice, ...(Array.isArray(choice?.options) ? choice.options : [])])
    .flatMap(entry => effectsOf(entry).filter(effect => effect?.type === "restore"))];
  const families = new Set(restores.map(restore => String(restore?.resourceId ?? "").split(".")[0]).filter(Boolean));
  // A reach range is 5 ft unless it says more, as the pipeline's range check reads it (a Grapple's, a Glaive's 10 ft).
  const range = definition?.range;
  const reach = (range?.type === "reach") ? (finiteNumber((range.distance ?? range.normal)?.value) ?? 5) : null;
  return [...(definition?.tags ?? []), ...attack, ...(definition?.check ? ["check"] : []), ...((definition?.teleport && (definition.teleport.who !== "targets")) ? ["teleport"] : []),
    ...((reach == null) ? [] : ["range:reach", ...((reach > 5) ? ["range:reach-long"] : [])]),
    ...(leveled ? ["spell:leveled"] : []),
    ...((definition?.healing ?? []).some(entry => entry?.healingType !== "temporary") ? ["heals"] : []),
    ...(definition?.id ? [`id:${definition.id}`] : []),
    ...alwaysCosts(definition, pools).map(capability => `cost:${capability}`),
    ...[...families].map(family => `restore:${family}`)];
}

/**
 * The capabilities every way to pay an Action takes. A way paid from a pool the Action itself refills (Extra Attack's next
 * attacks), or from one of `pools` (those its creature's other Actions fill, where known: a Multiattack's), is part of
 * what filled it, so it is no way of its own: a weapon attack still costs its Action.
 */
function alwaysCosts(definition, pools=[]) {
  const {allOf, anyOf} = definition?.costs ?? {};
  if ( !Array.isArray(anyOf) ) return (allOf ?? []).map(cost => cost?.capability).filter(Boolean);
  const refills = new Set([...(definition.restores ?? []).map(restore => restore?.resourceId), ...pools]);
  const ways = anyOf.map(way => way.map(cost => cost?.capability).filter(Boolean)).filter(way => !way.some(capability => refills.has(capability)));
  return [...new Set(ways[0] ?? [])].filter(capability => ways.every(way => way.includes(capability)));
}

/**
 * What a Forbid, an Unaffected or a lasting area's bars test an Action by: its `tags` (actionTags) and `castLevel`, the
 * level a spell is cast at (`castLevel` given: its slot's; else `metadata.castLevel`, the slot its granting cast bound into
 * a granted Action: Dragon's Breath's exhale), else its own level (0 for a cantrip), null for an Action that
 * is no spell. So `{atMost: {path: "castLevel", value: 6}}` holds for a spell of level 6 or lower (a Rakshasa's).
 * @param {object|null} definition
 * @param {number|null} [castLevel]
 * @param {string[]} [pools] The pools its creature's Actions fill (alwaysCosts).
 */
export function actionFacts(definition, castLevel=null, pools=[]) {
  const spell = Boolean(definition?.tags?.includes("spell"));
  return {tags: actionTags(definition, pools),
    castLevel: spell ? (finiteNumber(castLevel) ?? finiteNumber(definition.metadata?.castLevel)
      ?? finiteNumber(definition.metadata?.spellLevel)) : null};
}

/** The Forbid, Allow and Unaffected rules of each of a creature's owners (`{source, contributions}`), whichever Action is asked about. */
export function ownerContributions(owners=[], context={}) {
  const types = [RULE_ELEMENT_TYPES.FORBID, RULE_ELEMENT_TYPES.ALLOW, RULE_ELEMENT_TYPES.UNAFFECTED];
  return owners.map(({ruleElements=[], source=null}) =>
    ({source, contributions: collectRuleElementContributions({ruleElements, context, source, types}).contributions}));
}

/**
 * The first of the `collected` rules (ownerContributions) in `key` whose actions match `definition` (actionFacts, at
 * `castLevel`), named after its owner, but for one whose id a matching rule in `liftedBy` of any of its owners lifts.
 */
function actionsRule(key, collected, definition, liftedBy=null, castLevel=null, pools=[]) {
  const facts = actionFacts(definition, castLevel, pools);
  const matches = entry => evaluatePredicate(entry.actions, facts).ok;
  const lifted = new Set(liftedBy ? collected.flatMap(({contributions}) => contributions[liftedBy].filter(matches).map(entry => entry.lifts)) : []);
  for ( const {source, contributions} of collected ) {
    const rule = contributions[key].find(entry => matches(entry) && !lifted.has(entry.id));
    if ( rule ) return {...rule, name: source?.name ?? rule.label ?? null};
  }
  return null;
}

/**
 * The first rule (`Forbid`) of a creature's owners that bars an Action with `definition`, or null: not one an `Allow`
 * of its owners lifts for that Action. It is named after its owner (the "Silenced" effect, the armor): a condition's
 * rules carry ids as labels. `collected`: its owners' contributions, where a caller asking about many Actions kept them.
 */
export function forbiddingRule(owners=[], definition=null, context={}, collected=ownerContributions(owners, context)) {
  const pools = definition?.costs?.anyOf ? [...(context.actor?.items ?? [])].flatMap(item => item?.system?.definition?.restores ?? [])
    .map(restore => restore?.resourceId) : [];
  return actionsRule("forbids", collected, definition, "allows", null, pools);
}

/**
 * The first rule (`Unaffected`) of a creature's owners that leaves it untouched by an Action with `definition`, or null;
 * `castLevel`: the level that spell is cast at, where known (else its own).
 */
export function unaffectingRule(owners=[], definition=null, context={}, {castLevel=null}={}) {
  return actionsRule("unaffected", ownerContributions(owners, context), definition, null, castLevel);
}

/**
 * What makes an object Actor an object (wave D S8, Q141's default): every Action passes it by but an attack and one tagged
 * `affects:objects`. A rule element like any other, so the GM can edit it on the Actor.
 */
export const OBJECT_RULE = Object.freeze({schemaVersion: 1, id: "object", type: "Unaffected",
  data: Object.freeze({actions: Object.freeze({notTagsAny: Object.freeze(["attack", "affects:objects"])})})});

const AURA_AFFECTS = Object.freeze(["allies", "enemies", "all"]);

const SPEED_DOMAINS = /^(?:speed|movement|resources\.movement\.max)(?:\.|$)/;
/**
 * Whether a rule an aura gives stands on the creatures in it (Actor#standingAuraOwners) as a place's rules do, worked into
 * what they are prepared with, instead of being read around them as a statistic is rolled: a Speed, a limit, a Trigger.
 */
export function standingAuraRule(rule) {
  const type = normalizeRuleElementType(rule?.type);
  return [RULE_ELEMENT_TYPES.GRANT_MOVEMENT, RULE_ELEMENT_TYPES.RESOURCE_CAP, RULE_ELEMENT_TYPES.TRIGGER].includes(type)
    || ((type === RULE_ELEMENT_TYPES.MODIFIER) && normalizeStrings(rule.data?.domains ?? rule.data?.domain ?? rule.data?.selector).some(domain => SPEED_DOMAINS.test(domain)));
}

/** `value` with each number it reads of an aura's `bearer` written in, worked out now with `context`'s creature, which is that bearer. */
function bearersNumbers(value, context) {
  if ( Array.isArray(value) ) return value.map(entry => bearersNumbers(entry, context));
  if ( !isPlainObject(value) ) return value;
  if ( (value.type === "related") && (value.creature === "bearer") ) {
    const worked = evaluateNumeric(value.value, context);
    if ( worked.ok ) return {type: "constant", value: worked.value};
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, bearersNumbers(entry, context)]));
}

/**
 * An aura: `{radius, affects: "allies" | "enemies" | "all", ruleElements: [...]}` grants its nested rules to the
 * creatures within `radius` feet of its bearer (allies and all include the bearer). `eligible` narrows them further: a
 * predicate judged on each, its bearer too, as an Action's `targeting.eligible` is with the bearer as its source. The Foundry
 * adapter works out who is inside when a statistic is read.
 */
function auraRuleElement(ruleElement, context={}) {
  const data = ruleElement.data;
  // A radius may grow with its bearer (Aura of Protection: 30 feet from Aura Expansion), read as the bearer's.
  const evaluated = evaluateNumeric(data.radius, context);
  const radius = evaluated.ok ? Number(evaluated.value) : Number(data.radius);
  const affects = data.affects ?? "allies";
  const ruleElements = Array.isArray(data.ruleElements) ? data.ruleElements : [];
  if ( !(radius > 0) ) return handlerFailure("Aura RuleElement requires a radius in feet.");
  if ( !AURA_AFFECTS.includes(affects) ) return handlerFailure("Aura RuleElement affects allies, enemies or all.");
  const invalid = nestedRulesInvalid(ruleElements, "Aura");
  if ( invalid ) return invalid;
  if ( (data.eligible != null) && (!isPlainObject(data.eligible) || (evaluatePredicate(data.eligible, {}).code === PREDICATE_CODES.INVALID)) ) {
    return handlerFailure("Aura RuleElement eligible is a predicate on each creature it reaches.");
  }
  // Its bonuses are its bearer's (Aura of Protection: the paladin's Charisma modifier), worked out here, not by whoever
  // stands in it.
  const granted = ruleElements.map(nested => nestedWorkedOut(bearersNumbers(nested, context), context));
  return success({
    // `bearerOnly`: its rules are its bearer's alone, while another creature it `affects` stands within its radius (Steadfast).
    auras: [{id: data.id ?? ruleElement.id, radius, affects, ruleElements: granted, ...(data.bearerOnly === true ? {bearerOnly: true} : {}),
      ...(data.eligible ? {eligible: clonePlain(data.eligible)} : {}), source: ruleElementSource(ruleElement),
      metadata: contributionMetadata(ruleElement, data.metadata)}]
  });
}

function rollModeRuleElement(ruleElement) {
  const data = ruleElement.data;
  const domains = normalizeStrings(data.domains ?? data.domain);
  if ( !["advantage", "disadvantage"].includes(data.mode) ) {
    return handlerFailure("RollMode RuleElement mode must be advantage or disadvantage.");
  }
  if ( !domains.length ) return handlerFailure("RollMode RuleElement requires domains.");
  return success({
    rollModes: [{id: data.id ?? ruleElement.id, mode: data.mode, domains, source: ruleElementSource(ruleElement),
      metadata: contributionMetadata(ruleElement, data.metadata)}]
  });
}

/**
 * A ceiling on resource maxima: `{resources: ["action", "bonus", "reaction"], maximum: 0}` is "can't take
 * actions", `{resources: ["movement"], maximum: 0}` is Speed 0 (every Speed, granted ones included).
 */
function resourceCapRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  const resources = normalizeStrings(data.resources ?? data.resource);
  if ( !resources.length ) return handlerFailure("ResourceCap RuleElement requires resources.");
  const maximum = evaluateNumeric(data.maximum ?? data.max ?? 0, context);
  if ( !maximum.ok ) return maximum;
  return success({
    resourceCaps: [{id: data.id ?? ruleElement.id, resources, maximum: Math.max(maximum.value, 0),
      source: ruleElementSource(ruleElement), metadata: contributionMetadata(ruleElement, data.metadata)}]
  });
}

/**
 * A change to one ability score while it applies (a Belt of Giant Strength, an Ioun Stone, Feeblemind):
 * `{ability, mode: "add" | "upgrade" | "downgrade" | "override", value, maximum?, fatal?}` (abilityScoreAfter). `fatal`: an
 * Action that gives it and leaves the score at 0 kills its creature (the dying rules' afterResolution).
 */
function abilityScoreRuleElement(ruleElement, context) {
  const data = ruleElement.data;
  const ability = String(data.ability ?? "").trim();
  if ( !ability ) return handlerFailure("AbilityScore RuleElement requires an ability.");
  const mode = String(data.mode ?? "add");
  if ( !ABILITY_SCORE_MODES.includes(mode) ) {
    return handlerFailure(`AbilityScore mode must be one of ${ABILITY_SCORE_MODES.join(", ")}.`);
  }
  const value = evaluateNumeric(data.value ?? 0, context);
  if ( !value.ok ) return value;
  const maximum = data.maximum == null ? null : evaluateNumeric(data.maximum, context);
  if ( maximum && !maximum.ok ) return maximum;
  if ( (data.fatal != null) && (typeof data.fatal !== "boolean") ) return handlerFailure("AbilityScore fatal is true or false.");
  return success({
    abilityScores: [{id: data.id ?? ruleElement.id, ability, mode, value: value.value, maximum: maximum?.value ?? null, ...(data.fatal ? {fatal: true} : {}),
      source: ruleElementSource(ruleElement), metadata: contributionMetadata(ruleElement, data.metadata)}]
  });
}

/**
 * The creature type its creature has instead of its own while it applies: `{creatureType: "undead", subtype?}`. Without a
 * `subtype` it keeps its own; `""` leaves it none. With `mode: "add"` it counts as that type (and subtype) beside its own.
 */
function creatureTypeRuleElement(ruleElement) {
  const {creatureType, subtype, mode} = ruleElement.data;
  if ( (typeof creatureType !== "string") || !/^[a-z][a-z-]*$/.test(creatureType) ) {
    return handlerFailure("CreatureType RuleElement requires a creatureType, in lower case.");
  }
  if ( (subtype !== undefined) && ((typeof subtype !== "string") || (subtype !== subtype.trim().toLowerCase())) ) {
    return handlerFailure("CreatureType subtype must be a text in lower case.");
  }
  if ( (mode !== undefined) && (mode !== "add") ) return handlerFailure("CreatureType mode is \"add\" (beside its own type) or absent.");
  return success({creatureTypes: [{creatureType, ...(subtype === undefined ? {} : {subtype}), ...(mode ? {mode} : {}), source: ruleElementSource(ruleElement)}]});
}

const NEW_OUTCOMES = Object.freeze(["automatic-miss", "no-critical", "critical-on-doubles", "critical-undoubled", "ability-damage", "roll-twice", "minimum-die",
  "half", "leaves-one", "no-last-stand", "ignore-reduction", "critical-on-margin", "lower-immunity"]);
/** The damage a creature's own Actions deal, not the damage it takes (`damage.received`). */
const DEALT_DAMAGE = /^damage(?!\.received)(\.|$)/;
/** A `count` that takes every die: more than any damage roll has, and a number a stored state keeps. */
const EVERY_DIE = 1000;
/** The domains each of these outcomes is read on: a RollOutcome on none of its own is refused, a new outcome's on any other. */
const OUTCOME_DOMAINS = Object.freeze({
  "automatic-success": /^(save|check|concentration)(\.|$)/, "automatic-failure": /^(save|check)(\.|$)/,
  evasion: /^save(\.|$)/, "none-on-success": /^save(\.|$)/,
  "automatic-miss": /^(attack|attacked)(\.|$)/, "no-critical": /^(attack|attacked)(\.|$)/, "critical-on-doubles": /^attack(\.|$)/, "critical-undoubled": /^damage(\.|$)/,
  "ability-damage": /^damage(\.|$)/, "roll-twice": /^healing\.hitDie$/, "minimum-die": /^healing\.hitDie$/, half: DEALT_DAMAGE, "leaves-one": DEALT_DAMAGE, "no-last-stand": DEALT_DAMAGE, "ignore-reduction": DEALT_DAMAGE, "lower-immunity": /^damage(\.|$)/,
  "critical-on-margin": /^attack(\.|$)/
});

/**
 * A forced roll outcome: `automatic-failure` on the creature's saves in its domains (`save.might`),
 * `critical-on-hit` on attacks against it (`attacked`), or `evasion` on its saves (damage a success halves: none on a
 * success, half on a failure), each gated by the RuleElement's predicate.
 */
function rollOutcomeRuleElement(ruleElement) {
  const data = ruleElement.data;
  const domains = normalizeStrings(data.domains ?? data.domain);
  // `critical-range`: its attacks score a Critical Hit on a d20 of `threshold` or more, or its range grows by `widen`
  // (Improved Critical: 1); widenings add up (with Superior Critical, 18-20: owner's ruling, 2026-10-31).
  // `minimum-natural`: a d20 below `threshold` counts as it (Reliable Talent: 10, on checks with a proficiency; Trance of
  // Order: on `attack`, `check` and `save`).
  // `automatic-success`: on `save`, the save succeeds unrolled (Trance against sleep magic); on `concentration`, damage
  // calls for no check (Relentless Hunter). `no-advantage`: on `attacked`, no attack roll against it has Advantage (Elusive).
  // `no-disadvantage`: on `attack` (`attack.<melee|ranged|weapon|spell|ability>`), its attack rolls have no Disadvantage, its
  // own or its target's; its predicate may name the one it lifts (`disadvantage.id`, attackRollModeSources).
  // `minimum-score`: a check's or save's total counts as at least the score of its ability (Indomitable Might: Might).
  // `none-on-success`: on `save`, damage a success halves becomes none on a success, a failure still taking it all
  // (Circle of Power): `evasion` without its halved failure, which wins where both apply.
  // `half-on-success`: on `imposed.save` (saves its creature's Actions force), damage a success would reduce to none is
  // halved instead (Potent Cantrip): `evasion`'s caster-side mirror. On `attack` (`attack.<statistic>`), its attack that
  // misses deals half its damage instead of none (each damage part's `missOutcomePolicy: "half"`, withHalfOnSuccess).
  // `ignore-resistance`: on `damage.*`, its creature's damage of `damageTypes` ignores Resistance; Immunity still holds
  // (Elemental Adept). `ignore-immunity`: the same for Immunity, Resistance still holding. `lower-immunity`: an Immunity
  // naming one of them halves that damage, as Resistance, instead of stopping it.
  // `reroll-damage-die`: on `damage.*`, `count` of its damage dice (default 1) below their average are rolled again, the
  // lowest first, `once` a turn if set (Piercer's Puncture). `critical-dice`: on `damage.*`, a Critical Hit rolls `dice`
  // more of its first component's die (Piercer). Both only when the damage has one of `damageTypes`, if any are named.
  // `critical-on-hit` on `attack` (`attack.<melee|ranged|weapon|spell>`): each of its creature's hits is a Critical Hit; on
  // `attacked`, each hit against it. `double` on `damage.*`: the damage its creature's Actions deal counts twice, before the
  // damaged creature's Immunity and Resistance (a siege weapon against an object). Both are judged for each target, their
  // predicate seeing it (`attack.targetType`).
  // `automatic-miss`: on `attacked`, every attack on it misses, whatever the d20 (a Rakshasa against spells); on `attack`,
  // every attack of its own does (an effect a failed save left on it, until its next attack roll); it wins over the
  // two that change a hit.
  // `no-critical`: on `attack` or `attacked`, its hits, or hits on it, are never Critical Hits (a natural 20 still hits), and
  // it wins over `critical-on-hit`. `critical-on-doubles`: on `attack`, its hit is a Critical Hit when both d20s of its
  // Advantage or Disadvantage show the same number. `critical-undoubled`: on `damage.*`, a Critical Hit does not double the
  // weapon's own dice (`critical-dice` still adds its own; extra damage is doubled as ever).
  // `ability-damage`: on `damage.*`, an attack another one opened (`AttackOpening`) adds its ability modifier to its damage
  // too (Two-Weapon Fighting).
  // `automatic-failure` and `automatic-success` on `check` too: an Action's check then fails or succeeds unrolled.
  // `maximum` and `double`: on `healing.hitDie`, each Hit Point Die it spends heals its largest face unrolled, or twice
  // its healing (Potion of Vitality, Periapt of Wound Closure; hitDieOutcomes in spellcasting). `roll-twice`, there alone:
  // each of those dice is rolled twice and the higher kept; `minimum-die`: one showing less than `threshold` counts as it.
  // `maximum` on `damage.*`:
  // its attack's own damage dice (not extra damage) are at their highest, unrolled (Sword of Sharpness against an object,
  // `attack.targetType` "object"). `damage-types` on `damage.*`: its attack's own damage parts may each deal one of
  // `damageTypes` instead of their own, picked for each creature hit as an ExtraDamage's `damageTypes` are (Exceptional
  // Training's Force on a Primal Companion beast's hits); with `force: true`, they deal one of them always, never their own.
  // `maximum` on `healing.received`: its creature regains the most any healing gives it, each rolled healing's dice at their
  // highest for it alone, a dice `healing.received` Modifier too, and its Hit Point Dice on a rest (Beacon of Hope).
  // `maximum` on `healing` or `healing.spell`: the healing dice of its creature's Actions are at their highest, unrolled, not
  // those of Temporary Hit Points (Supreme Healing).
  // `reroll` on `healing` or `healing.spell`: its creature's healing dice showing `threshold` or lower are rolled once more,
  // the dice term's own `reroll` (Healer's Healing Rerolls: 1, on its spells).
  // `damage-types` with `fromTypes`: every part of the damage that deals one of those types changes, extra damage too, and no
  // other; with `critical: true`, only on a creature it scored a Critical Hit on. `maximum` on `damage.*` with `damageTypes`:
  // every damage die of those types, extra damage's too; with `count`, that many of its rolled damage dice (the ones that
  // gain most) become their highest. `reroll-damage-die` with a `threshold`: its dice showing that or lower, every one of
  // them unless `count` says how many. On `attacked` it is the damaged creature's rule: the highest dice of the damage an
  // attack on it alone rolled, or those showing `threshold` or higher, are rolled again.
  // `half` on `damage.*`: the damage its creature's Actions deal is halved, after `double` and rounded down over the hit,
  // before the damaged creature's own Immunity and Resistance. `leaves-one`: that damage never takes a creature below 1 Hit
  // Point. `no-last-stand`: what would keep a creature it drops up (a `health.zero` Trigger) does not, with `damageTypes` or
  // `critical` only for damage of one of those types, on a Critical Hit, or both. All three are judged for each target, as `double`.
  // `ignore-reduction`: it ignores its target's own damage reductions (of `damageTypes`, if any are named), not a reaction's.
  // `ignore-resistance`, `ignore-immunity` and `lower-immunity` on `damage.received`: its own Resistance or Immunity naming one of
  // `damageTypes` does not count, whoever damages it (a curse on it); a halving of every type stays.
  // `critical-on-margin` on `attack`: its hit whose total is at least `margin` above the target's defense is a Critical Hit.
  // `no-advantage` and `no-disadvantage` are read on `attack` and `attacked` (on either side of the attack), `check` and
  // `save` alike, each asked once per source it may name (`advantage.id`, `disadvantage.id`: keptRollModes).
  // Those four shapes count on any damage its Actions deal, a save's too; the others on `damage.*` on an attack's.
  if ( !["automatic-failure", "automatic-success", "critical-on-hit", "evasion", "none-on-success", "critical-range", "minimum-natural",
    "no-advantage", "no-disadvantage", "minimum-score", "half-on-success", "ignore-resistance", "ignore-immunity", "reroll-damage-die", "critical-dice", "maximum", "double",
    "damage-types", "reroll", "automatic-miss", "no-critical", "critical-on-doubles", "critical-undoubled", "ability-damage", "roll-twice", "minimum-die",
    "half", "leaves-one", "no-last-stand", "ignore-reduction", "critical-on-margin", "lower-immunity"].includes(data.outcome) ) {
    return handlerFailure("RollOutcome RuleElement outcome must be automatic-failure, automatic-success, "
      + "critical-on-hit, evasion, none-on-success, critical-range, minimum-natural, no-advantage, no-disadvantage, minimum-score, half-on-success, ignore-resistance, ignore-immunity, "
      + "reroll-damage-die, critical-dice, maximum, double, damage-types, reroll, automatic-miss, no-critical, critical-on-doubles, critical-undoubled, ability-damage, roll-twice, minimum-die, half, leaves-one, no-last-stand, ignore-reduction, critical-on-margin or lower-immunity.");
  }
  const read = OUTCOME_DOMAINS[data.outcome];
  const unread = domains.filter(domain => /^initiative(\.|$)/.test(domain) || (read && !read.test(domain)));
  // An older rule also on a domain that is read keeps working there.
  if ( unread.length && ((unread.length === domains.length) || NEW_OUTCOMES.includes(data.outcome)) ) return handlerFailure(`A ${data.outcome} RollOutcome is not read on ${unread.join(", ")}.`);
  const count = (data.count == null) ? 1 : Number(data.count);
  if ( (data.outcome === "reroll-damage-die") && !(Number.isInteger(count) && (count >= 1) && (count <= 10)) ) {
    return handlerFailure("A reroll-damage-die RollOutcome needs a count from 1 to 10.");
  }
  if ( (data.outcome === "reroll-damage-die") && (data.once != null) && (data.once !== "turn") ) {
    return handlerFailure("A reroll-damage-die RollOutcome's once must be \"turn\".");
  }
  const dice = Number(data.dice);
  if ( (data.outcome === "critical-dice") && !(Number.isInteger(dice) && (dice >= 1) && (dice <= 10)) ) {
    return handlerFailure("A critical-dice RollOutcome needs dice from 1 to 10.");
  }
  if ( !domains.length ) return handlerFailure("RollOutcome RuleElement requires domains.");
  const damageTypes = normalizeStrings(data.damageTypes);
  const fromTypes = (data.outcome === "damage-types") ? normalizeStrings(data.fromTypes) : [];
  if ( (data.outcome === "damage-types") && (data.fromTypes != null) && !fromTypes.length ) {
    return handlerFailure("A damage-types RollOutcome's fromTypes must name the damage types it changes.");
  }
  const margin = Number(data.margin);
  if ( (data.outcome === "critical-on-margin") && !(Number.isInteger(margin) && (margin >= 1) && (margin <= 30)) ) {
    return handlerFailure("A critical-on-margin RollOutcome needs a margin from 1 to 30.");
  }
  const onCritical = ["damage-types", "no-last-stand"].includes(data.outcome);
  const critical = onCritical && (data.critical === true);
  if ( onCritical && (data.critical != null) && (typeof data.critical !== "boolean") ) {
    return handlerFailure("A RollOutcome's critical must be true or false.");
  }
  // Only damage's `maximum` picks its dice; healing's is all of them.
  const picksDice = (data.outcome === "maximum") && ((data.count != null) || (damageTypes.length > 0));
  if ( picksDice && domains.some(domain => !DEALT_DAMAGE.test(domain)) ) {
    return handlerFailure("A maximum RollOutcome's count and damageTypes apply to damage only.");
  }
  if ( picksDice && (data.count != null) && !(Number.isInteger(count) && (count >= 1) && (count <= 10)) ) {
    return handlerFailure("A maximum RollOutcome needs a count from 1 to 10.");
  }
  if ( data.outcome === "reroll-damage-die" ) {
    const against = domains.filter(domain => /^attacked(\.|$)/.test(domain));
    if ( against.length && ((against.length < domains.length) || (data.once != null)) ) {
      return handlerFailure("A reroll-damage-die RollOutcome on attacked is on no other domain, and has no once.");
    }
    const lowest = Number(data.threshold);
    if ( (data.threshold != null) && !(Number.isInteger(lowest) && (lowest >= 1) && (lowest <= 20)) ) {
      return handlerFailure("A reroll-damage-die RollOutcome's threshold must be from 1 to 20.");
    }
  }
  if ( ["ignore-resistance", "ignore-immunity", "lower-immunity", "damage-types"].includes(data.outcome) && !damageTypes.length ) {
    return handlerFailure(`A${data.outcome.startsWith("ignore") ? "n" : ""} ${data.outcome} RollOutcome needs damageTypes.`);
  }
  const threshold = Number(data.threshold);
  const widen = Number(data.widen);
  const widens = (data.outcome === "critical-range") && (data.threshold == null) && Number.isInteger(widen) && (widen >= 1) && (widen <= 18);
  if ( (data.outcome === "critical-range") && !widens && !(Number.isInteger(threshold) && (threshold >= 2) && (threshold <= 20)) ) {
    return handlerFailure("A critical-range RollOutcome needs a threshold from 2 to 20 or a widen from 1 to 18.");
  }
  if ( (data.outcome === "minimum-natural") && !(Number.isInteger(threshold) && (threshold >= 1) && (threshold <= 20)) ) {
    return handlerFailure("A minimum-natural RollOutcome needs a threshold from 1 to 20.");
  }
  if ( (data.outcome === "minimum-die") && !(Number.isInteger(threshold) && (threshold >= 2) && (threshold <= 12)) ) {
    return handlerFailure("A minimum-die RollOutcome needs a threshold from 2 to 12.");
  }
  // A die is never rerolled on every face, so the reader keeps it below each die's faces.
  if ( (data.outcome === "reroll") && !(Number.isInteger(threshold) && (threshold >= 1) && (threshold <= 19)) ) {
    return handlerFailure("A reroll RollOutcome needs a threshold from 1 to 19.");
  }
  // Only healing reads it (actionCombatStatistics); on any other domain it would never fire.
  if ( (data.outcome === "reroll") && domains.some(domain => !["healing", "healing.spell"].includes(domain)) ) {
    return handlerFailure("A reroll RollOutcome applies to healing or healing.spell only.");
  }
  const rerollsAll = (data.outcome === "reroll-damage-die") && (data.threshold != null);
  const thresholded = rerollsAll || (["critical-range", "minimum-natural", "minimum-die", "reroll"].includes(data.outcome) && !widens);
  return success({
    rollOutcomes: [{id: data.id ?? ruleElement.id, outcome: data.outcome, domains, ...(thresholded ? {threshold} : {}), ...(widens ? {widen} : {}),
      ...(["ignore-resistance", "ignore-immunity", "lower-immunity", "reroll-damage-die", "critical-dice", "damage-types"].includes(data.outcome)
        || ((picksDice || ["no-last-stand", "ignore-reduction"].includes(data.outcome)) && damageTypes.length) ? {damageTypes} : {}),
      ...((data.outcome === "reroll-damage-die") ? {count: (rerollsAll && (data.count == null)) ? EVERY_DIE : count, once: data.once ?? null} : {}),
      ...((picksDice && (data.count != null)) ? {count} : {}), ...((data.outcome === "critical-on-margin") ? {margin} : {}), ...(fromTypes.length ? {fromTypes} : {}), ...(critical ? {critical} : {}),
      ...((data.outcome === "critical-dice") ? {dice} : {}), ...(((data.outcome === "damage-types") && (data.force === true)) ? {force: true} : {}),
      source: ruleElementSource(ruleElement),
      metadata: contributionMetadata(ruleElement, data.metadata)}]
  });
}

/**
 * A phase its creature enters instead of dropping at 0 Hit Points (a mythic creature's, vehicles-and-mythic.md):
 * `{on: "zero-hp", restore: <expression>, once: true, flag: "mythicPhase"}`. It contributes nothing here: the zero-HP
 * hook reads it (zeroHpFor), keeps the creature up at `restore` Hit Points and sets `flags.wildpath.mythicPhase`.
 */
function phaseRuleElement(ruleElement) {
  const data = ruleElement.data;
  if ( data.on !== "zero-hp" ) return handlerFailure("A Phase RuleElement begins on zero-hp.");
  if ( data.restore == null ) return handlerFailure("A Phase RuleElement requires the Hit Points it restores.");
  // The only flag anything reads (the `mythic` Forbid, actor.mjs): another would begin a phase that unlocks nothing.
  if ( (data.flag != null) && (data.flag !== "mythicPhase") ) {
    return handlerFailure("A Phase RuleElement's flag is mythicPhase.");
  }
  return success(emptyContributions());
}

/**
 * A lasting area its creature carries for as long as the rule's owner counts (a creature's Aberrant Ground, a cloak's
 * moving silence): `{label?, area: {shape: "emanation", size, persistence}}`, `area` in `summon.area`'s shape. It
 * contributes nothing here: the areas adapter reads it. Shape only: the full check (`validateCarriedArea`, with
 * `validateAreaPersistence`) lives with the area validation, which imports this module.
 */
function carriedAreaRuleElement(ruleElement) {
  const area = ruleElement.data.area;
  if ( !isPlainObject(area) || (area.shape !== "emanation") ) {
    return handlerFailure("A CarriedArea RuleElement's area is an emanation.");
  }
  // It lasts as its owner counts: none of its own lifetime. Its predicate is refused by validateCarriedArea, which reads
  // the raw rule: a failing predicate is skipped before any handler runs, so a check here would depend on the context.
  const persistence = area.persistence ?? {};
  if ( (persistence.concentration === true) || ["duration", "onObject", "budget", "endsWhen", "endsBeyond"].some(key => persistence[key] != null) ) {
    return handlerFailure(
      "A CarriedArea lasts as its owner counts: no concentration, duration, onObject, budget, endsWhen or endsBeyond of its own.");
  }
  return success(emptyContributions());
}

const ATTUNEMENT_KEYS = Object.freeze(["label", "classes", "species", "spellcaster", "ability", "score", "requires"]);

/**
 * Who may attune to the rule's Item: `{label, classes?: [ids], species?: [identifiers], spellcaster?: true, ability?, score?,
 * requires?: Predicate}`, every part given holding (one of a list's). `label` says it in words ("a druid"); with no other
 * part only the GM can tell; an alignment is asked in `requires`. It contributes nothing here: attuning reads it (effect-sources.mjs
 * unmetAttunement), before the Item's rules count at all, so it has no predicate beside its data.
 */
function attunementRequirementRuleElement(ruleElement) {
  const {data} = ruleElement, listed = list => (list === undefined) || (Array.isArray(list) && list.length && list.every(entry => (typeof entry === "string") && entry));
  const fail = reason => handlerFailure(`AttunementRequirement RuleElement ${reason}`);
  const unknown = Object.keys(data).filter(key => !ATTUNEMENT_KEYS.includes(key));
  if ( unknown.length ) return fail(`has no ${unknown.join(", ")}.`);
  if ( (typeof data.label !== "string") || !data.label.trim() || (data.label.length > 80) ) return fail("requires a label of 1 to 80 characters.");
  if ( !listed(data.classes) || !listed(data.species) ) return fail("classes and species are lists of names.");
  if ( (data.spellcaster !== undefined) && (data.spellcaster !== true) ) return fail("spellcaster is true or absent.");
  if ( ((data.ability === undefined) !== (data.score === undefined))
    || ((data.ability !== undefined) && !(Object.hasOwn(WILDPATH.ABILITIES, data.ability) && Number.isInteger(data.score) && (data.score > 0))) ) {
    return fail("ability and score go together: an ability's id and a whole number.");
  }
  if ( (data.requires !== undefined) && (!isPlainObject(data.requires) || (evaluatePredicate(data.requires, {}).code === PREDICATE_CODES.INVALID)) ) {
    return fail("requires is a predicate.");
  }
  if ( ruleElement.predicate ) return fail("has no predicate: put it in requires.");
  return success(emptyContributions());
}

/**
 * The family of magic items the rule's Item is one of: `{group: "<slug>", shares?: true, single?: true}`. `shares`: those a
 * creature is attuned to count as one toward its limit; `single`: it is attuned to one of them at a time. A Modifier on
 * `attunement.max.<group>` adds slots for them alone. It contributes nothing here: attuning reads it (effect-sources.mjs
 * attunementRefusal), before the Item's rules count at all, so it has no predicate.
 */
function attunementGroupRuleElement({data, predicate}) {
  const fail = reason => handlerFailure(`AttunementGroup RuleElement ${reason}`);
  const unknown = Object.keys(data).filter(key => !["label", "group", "shares", "single"].includes(key));
  if ( unknown.length ) return fail(`has no ${unknown.join(", ")}.`);
  if ( (typeof data.group !== "string") || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(data.group) ) return fail("requires a group: lower case letters, digits and hyphens.");
  if ( [data.shares, data.single].some(value => (value !== undefined) && (value !== true)) ) return fail("shares and single are true or absent.");
  if ( data.shares && data.single ) return fail("shares one slot or allows a single item, not both.");
  if ( predicate ) return fail("has no predicate: it is read before its Item is attuned to.");
  return success(emptyContributions());
}

/**
 * While it applies, its Item can't be taken off, unattuned, given away or thrown away by its creature's player (a curse):
 * `{tags?: ["curse"]}`, an Action that ends effects with one of those tags also freeing it. Read by effect-sources.mjs
 * (`unremovable`); it contributes nothing here.
 */
function unremovableRuleElement({data}) {
  const unknown = Object.keys(data).filter(key => !["label", "tags", "attunement"].includes(key));
  if ( unknown.length ) return handlerFailure(`Unremovable RuleElement has no ${unknown.join(", ")}.`);
  if ( (data.tags !== undefined) && !(Array.isArray(data.tags) && data.tags.length && data.tags.every(tag => (typeof tag === "string") && tag.trim())) ) {
    return handlerFailure("Unremovable RuleElement tags is a list of tags.");
  }
  return success(emptyContributions());
}

/** What a `ControlCreature` and the creature it controls are both named by: lower case, digits and hyphens. */
export const CONTROL_LINK = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * While it applies (its gear worn, and attuned when it needs it), its creature controls the creatures the GM gave the same
 * `link` (`flags.wildpath.controlLink`), as their companion's master: `{link: "iron-guardian"}` (foundry-v14-companions.mts).
 */
function controlCreatureRuleElement({data}) {
  const unknown = Object.keys(data).filter(key => !["label", "link", "attunement"].includes(key));
  if ( unknown.length ) return handlerFailure(`ControlCreature RuleElement has no ${unknown.join(", ")}.`);
  if ( (typeof data.link !== "string") || !CONTROL_LINK.test(data.link) ) return handlerFailure("ControlCreature RuleElement requires a link: lower case letters, digits and hyphens.");
  return success({controlLinks: [data.link]});
}

/** An expression whose tables, however deep, are 0 below their first row. */
function zeroBelowTables(value) {
  if ( Array.isArray(value) ) return value.map(zeroBelowTables);
  if ( !isPlainObject(value) ) return value;
  return {...((value.type === "table") ? {default: 0} : {}), ...Object.fromEntries(Object.entries(value).map(([key, part]) => [key, zeroBelowTables(part)]))};
}

/**
 * What companions its creature may have, all of them together: `{challenge, creatureTypes?, sizeAbove?, levels?}`. `challenge`:
 * the highest sum of their Challenge Ratings, a number or a ValueExpression (any table in it is 0 below its first row). `creatureTypes`:
 * the types they may be of; `sizeAbove`: how many sizes larger than their master at most. `levels` `{free, per}`: a companion
 * may have `free` levels in classes, and they share one more for each `per` of Challenge Rating the limit has left
 * (helpers/companion-limits.mts). A creature without one has any companions its GM gives it.
 */
function companionLimitRuleElement({data}, context) {
  const fail = reason => handlerFailure(`CompanionLimit RuleElement ${reason}`);
  const unknown = Object.keys(data).filter(key => !["label", "challenge", "creatureTypes", "sizeAbove", "levels", "attunement"].includes(key));
  if ( unknown.length ) return fail(`has no ${unknown.join(", ")}.`);
  const {creatureTypes, sizeAbove, levels} = data;
  if ( data.challenge == null ) return fail("requires a challenge.");
  if ( (creatureTypes !== undefined) && !(Array.isArray(creatureTypes) && creatureTypes.length && creatureTypes.every(type => (typeof type === "string") && type.trim())) ) {
    return fail("creatureTypes is a list of creature types.");
  }
  if ( (sizeAbove !== undefined) && !Number.isInteger(sizeAbove) ) return fail("sizeAbove is a whole number of sizes.");
  if ( (levels !== undefined) && !(isPlainObject(levels) && !Object.keys(levels).some(key => !["free", "per"].includes(key))
    && Number.isInteger(levels.free) && (levels.free >= 0) && Number.isFinite(levels.per) && (levels.per > 0)) ) {
    return fail("levels is {free, per}: a whole number, and a Challenge Rating above 0.");
  }
  const challenge = evaluateNumeric(zeroBelowTables(data.challenge), context);
  if ( !challenge.ok ) return challenge;
  return success({companionLimits: [{challenge: Math.max(challenge.value, 0), ...(creatureTypes ? {creatureTypes: [...creatureTypes]} : {}),
    ...((sizeAbove === undefined) ? {} : {sizeAbove}), ...(levels ? {levels: {...levels}} : {})}]});
}

/** The ways a `Compel` directs its creature's own movement, measured from its anchor (foundry-v14-fear.mts), or a rolled way. */
export const COMPEL_MOVES = Object.freeze(["away", "toward", "within", "outside", "random"]);
/** The ways a `Compel`'s `heading` sends its creature, whatever it is measured from: right and down the Scene, in steps. */
export const COMPEL_HEADINGS = Object.freeze({north: [0, -1], northeast: [1, -1], east: [1, 0], southeast: [1, 1], south: [0, 1],
  southwest: [-1, 1], west: [-1, 0], northwest: [-1, -1]});
/** The creatures a `Compel` lets its creature attack: only the nearest it can see, its anchor, or one at random. */
export const COMPEL_ATTACKS = Object.freeze(["nearest", "anchor", "random"]);

/**
 * What a compulsion makes its creature do (frightened, Command, a berserk golem, Compelled Duel):
 * `{move?: "away" | "toward" | "within" | "outside", feet?, attack?: "nearest"}`. `move` is measured from its effect's
 * giver: no willing step closer (`away`) or farther (`toward`), none farther while more than `feet` away (`within`: a
 * leash), none closer while within `feet` (`outside`: a keep-out). `attack: "nearest"` lets its attacks target only the
 * nearest creature it can see, `"anchor"` only its anchor while it can see it. `anchor` is what both are measured from
 * instead of the giver: `"nearest"` (the nearest creature it can see) or `{condition}` (the creatures with that condition
 * or mark from the giver). `forced`: it does so as its turn starts (foundry-v14-forced-turns.mts), and only then may
 * `move` or `attack` be `"random"`. With a forced move: `heading` (a COMPEL_HEADINGS way) in place of `move`; `dash`, it Dashes
 * first; `reaction`, it moves at once with its Reaction instead, up to its Speed; `saves`, having moved it repeats the save of
 * its giver's effects with that condition. With a forced attack: `multiattack`, it uses a Multiattack that has that attack
 * first, and makes them all. Read from effects only, where its giver is known.
 */
function compelRuleElement(ruleElement) {
  const {move, feet, attack, anchor, forced, heading, dash, reaction, saves, multiattack} = ruleElement.data;
  if ( (move == null) && (attack == null) && (heading == null) ) return handlerFailure("A Compel RuleElement requires move, attack or heading.");
  if ( (heading != null) && ((move != null) || !Object.hasOwn(COMPEL_HEADINGS, heading)) ) {
    return handlerFailure(`A Compel RuleElement's heading is one of ${Object.keys(COMPEL_HEADINGS).join(", ")}, in place of move.`);
  }
  if ( [dash, reaction].some(value => ![undefined, true].includes(value)) || ((saves !== undefined) && (typeof saves !== "string" || !saves)) ) {
    return handlerFailure("A Compel RuleElement's dash and reaction are true, its saves a condition.");
  }
  if ( ((heading != null) || dash || reaction || saves) && (!forced || !(move ?? heading)) ) {
    return handlerFailure("A Compel RuleElement's heading, dash, reaction and saves go with a forced move.");
  }
  if ( reaction && (dash || attack) ) return handlerFailure("A Compel RuleElement's reaction pays for its move alone.");
  if ( (multiattack !== undefined) && ((multiattack !== true) || !forced || !attack) ) {
    return handlerFailure("A Compel RuleElement's multiattack is true, with a forced attack.");
  }
  if ( (move != null) && !COMPEL_MOVES.includes(move) ) {
    return handlerFailure(`A Compel RuleElement's move is one of ${COMPEL_MOVES.join(", ")}.`);
  }
  const banded = ["within", "outside"].includes(move);
  if ( banded !== (feet != null) || (banded && !(Number.isFinite(feet) && (feet > 0))) ) {
    return handlerFailure("A Compel RuleElement's feet (a positive number) goes with move within or outside only.");
  }
  if ( (attack != null) && !COMPEL_ATTACKS.includes(attack) ) {
    return handlerFailure(`A Compel RuleElement's attack is one of ${COMPEL_ATTACKS.join(", ")}.`);
  }
  if ( (forced !== undefined) && (forced !== true) ) return handlerFailure("A Compel RuleElement's forced is true.");
  if ( [move, attack].includes("random") && !forced ) return handlerFailure("A Compel RuleElement's random move or attack requires forced.");
  if ( anchor != null ) {
    const condition = (typeof anchor === "object") && (Object.keys(anchor).length === 1) && (typeof anchor.condition === "string") && anchor.condition.trim();
    if ( (anchor !== "nearest") && !condition ) return handlerFailure("A Compel RuleElement's anchor is nearest or {condition}.");
    if ( (!move || (move === "random")) && (attack !== "anchor") ) return handlerFailure("A Compel RuleElement's anchor goes with a move that isn't random, or attack anchor.");
  }
  return success({compulsions: [{id: ruleElement.id, ...(move ? {move} : {}), ...(banded ? {feet} : {}), ...(attack ? {attack} : {}),
    ...(anchor ? {anchor} : {}), ...(forced ? {forced} : {}), ...(heading ? {move: "heading", heading} : {}), ...(dash ? {dash} : {}),
    ...(reaction ? {reaction} : {}), ...(saves ? {saves} : {}), ...(multiattack ? {multiattack} : {}), source: ruleElementSource(ruleElement)}]});
}

/** The failure for the first invalid or unknown rule a rule grants (an Aura's, a SummonRules'), or null. */
function nestedRulesInvalid(rules, label) {
  for ( const [index, nested] of rules.entries() ) {
    const validation = validateRuleElementDefinition(nested, {index});
    if ( !validation.ok ) return handlerFailure(`${label} rule ${index}: ${validation.reason ?? validation.code}`);
    if ( !DEFAULT_RULE_ELEMENT_REGISTRY.has(validation.ruleElement.type) ) {
      return handlerFailure(`${label} rule ${index}: unknown RuleElement type ${nested.type}`);
    }
  }
  return null;
}

/** A granted rule with its Modifier's `valueExpression` worked out now with `context`'s creature, as a number. */
function modifierWorkedOut(nested, context) {
  const expression = nested?.data?.valueExpression;
  if ( (nested?.type !== "Modifier") || !expression ) return clonePlain(nested);
  const value = evaluateNumeric(expression, context);
  if ( !value.ok ) return clonePlain(nested);
  const {valueExpression: _expression, ...rest} = nested.data;
  return {...clonePlain(nested), data: {...rest, value: value.value}};
}

/** A nested rule with its giver's numbers: a Modifier's value, and all but the dice of an ExtraDamage's expression. */
function nestedWorkedOut(nested, context) {
  const rule = modifierWorkedOut(nested, context);
  if ( normalizeRuleElementType(rule.type) !== RULE_ELEMENT_TYPES.EXTRA_DAMAGE ) return rule;
  const key = rule.data?.expression ? "expression" : "valueExpression";
  return rule.data?.[key] ? {...rule, data: {...rule.data, [key]: numbersWritten(selectTableRows(rule.data[key], context), context)}} : rule;
}

/** `expression` with each part `context`'s creature can work out now written in as its number, its dice left to roll. */
function numbersWritten(expression, context) {
  if ( !expression || (typeof expression !== "object") ) return expression;
  if ( Array.isArray(expression) ) return expression.map(entry => numbersWritten(entry, context));
  const worked = evaluateValueExpression(expression, context);
  if ( worked.ok ) return {type: "constant", value: worked.value};
  return Object.fromEntries(Object.entries(expression).map(([key, value]) => [key, numbersWritten(value, context)]));
}

const triggerKindOf = data => data?.kind ?? data?.triggerKind ?? "automation";

/** Whether a Trigger needs an Item or effect of its creature to be on: to end, to count an interval on, or for the dying rules. */
const needsDocument = ({type, data={}}) => (normalizeRuleElementType(type) === RULE_ELEMENT_TYPES.TRIGGER)
  && (!["automation", "reaction"].includes(triggerKindOf(data)) || (data.endsEffect === true) || data.stoppedBy || data.deferDeath
    || [AUTOMATION_EVENT_TYPES.EFFECT_ENDED, AUTOMATION_EVENT_TYPES.TIME_ELAPSED].includes(data.event ?? data.eventType ?? data.match?.type));

/** The rules read only from an Item or effect of the creature's own (a pool is stored as one comes), never from the place it stands in. */
const OWN_ONLY = new Set([RULE_ELEMENT_TYPES.GRANT_RESOURCE, RULE_ELEMENT_TYPES.SUPPRESS, RULE_ELEMENT_TYPES.PHASE, RULE_ELEMENT_TYPES.CARRIED_AREA, RULE_ELEMENT_TYPES.COMPEL,
  RULE_ELEMENT_TYPES.ATTUNEMENT_REQUIREMENT, RULE_ELEMENT_TYPES.ATTUNEMENT_GROUP, RULE_ELEMENT_TYPES.UNREMOVABLE,
  RULE_ELEMENT_TYPES.CONTROL_CREATURE, RULE_ELEMENT_TYPES.COMPANION_LIMIT]);

/** The lang key of why a well-formed rule does nothing as a place's or a fight's (foundry-v14-place-rules.mts), or null. */
export function placeRuleProblem(rule) {
  const type = normalizeRuleElementType(rule?.type);
  if ( OWN_ONLY.has(type) ) return "WILDPATH.PLACE.OwnOnly";
  if ( type !== RULE_ELEMENT_TYPES.TRIGGER ) return null;
  const {action, commonAction, eachAction} = rule.data ?? {};
  if ( needsDocument(rule) ) return "WILDPATH.PLACE.OwnTrigger";
  // An automatic one runs only an Action of its own; a reaction may offer a common one or its creature's.
  return (action || ((triggerKindOf(rule.data) === "reaction") && (commonAction || eachAction))) ? null : "WILDPATH.PLACE.NoAction";
}

/**
 * What its creature's summons gain (`{rules: [RuleElement, ...]}`): each creature an Action of its creature summons reads
 * `rules` as its own while it stays (Actor#summonOwners). Its predicate is judged with the summoner as `actor` and the
 * summoning Action's tags (actionTags: `spell:summon-aberration`, `id:<action id>`), so it names the summons it changes.
 * Its numbers are its summoner's, worked out here with the summoner as an Aura's are: a Modifier's `valueExpression`, and
 * the tables of an ExtraDamage's `expression` (Bestial Fury's Hunter's Mark die by its ranger's level). A Trigger among them is
 * the summon's own: its Action runs as the summon and reads the summon's numbers.
 */
function summonRulesRuleElement(ruleElement, context={}) {
  const rules = ruleElement.data.rules;
  if ( !Array.isArray(rules) || !rules.length ) return handlerFailure("A SummonRules RuleElement requires rules.");
  const invalid = nestedRulesInvalid(rules, "SummonRules");
  if ( invalid ) return invalid;
  // A summon reads its Triggers as its Items' (summonedOwners), but has no document of them to end, to count an interval
  // on, or that the dying rules look through.
  const unrun = rules.findIndex(needsDocument);
  if ( unrun >= 0 ) return handlerFailure(`SummonRules rule ${unrun}: a summon's Trigger is automatic or a reaction, not `
    + "effect.ended or time.elapsed, without endsEffect, stoppedBy or deferDeath; give the summon an effect or an Item of its own for those.");
  const granted = rules.map(nested => nestedWorkedOut(nested, context));
  return success({summonRules: [{id: ruleElement.id, rules: granted, source: ruleElementSource(ruleElement)}]});
}

const TEST_OFFER_CHANGES = ["faces", "add", "addAbility", "reroll", "setNatural", "succeed", "fail", "forceHit", "uncritical", "before"];

/**
 * Spending something to change a d20 test once it is seen: the keys of an Item's `flags.wildpath.testOffer`
 * (classes-and-spellcasting.md) and `spend: {max?, per?}`, one option for each number of uses from `amount` to `max`, each
 * use giving its `add` (1 without one) or its dice `per` times (1).
 */
function testOfferRuleElement(ruleElement, context) {
  const invalid = reason => handlerFailure(`A TestOffer ${reason}`);
  // Its predicate is the rule's own, already met.
  const {predicate: _predicate, ...spec} = ruleElement.data;
  const whole = (value, max=Infinity) => Number.isInteger(value) && (value >= 1) && (value <= max);
  const tests = normalizeArray(spec.tests);
  if ( !tests.length || tests.some(test => !["attack", "check", "save"].includes(test)) ) return invalid("needs tests: attack, check or save.");
  const changes = TEST_OFFER_CHANGES.filter(key => (spec[key] != null) && (spec[key] !== false));
  // Dice and a number together are one change.
  const both = (changes.length === 2) && (changes[0] === "faces") && ["add", "addAbility"].includes(changes[1]);
  if ( ((changes.length > 1) && !both) || (!changes.length && !spec.spend) ) return invalid(`makes one change: ${TEST_OFFER_CHANGES.join(", ")} (faces beside add or addAbility is one).`);
  const [change="add"] = changes;
  // A number or a formula, not dice: a formula this creature can't work out now is no mistake, one nobody could is (a
  // table without a row for its key may have one later).
  const amount = value => isPlainObject(value) ? (!JSON.stringify(value).includes('"type":"dice"') && (JSON.stringify(value).includes('"type":"table"')
    || (evaluateValueExpression(value, context).code !== VALUE_EXPRESSION_CODES.INVALID_EXPRESSION))) : Number.isFinite(value);
  if ( (spec.add != null) && !(amount(spec.add) && (isPlainObject(spec.add) || (spec.add > 0))) ) return invalid("adds a number above 0 or a formula; dice go in faces and number.");
  if ( (spec.addAbility != null) && !Object.hasOwn(WILDPATH.ABILITIES, spec.addAbility) ) return invalid(`adds the modifier of an ability: ${Object.keys(WILDPATH.ABILITIES).join(", ")}.`);
  if ( (spec.faces != null) && !(isPlainObject(spec.faces) ? amount(spec.faces) : whole(spec.faces)) ) return invalid("has dice whose faces are a whole number from 1 or a formula.");
  if ( (spec.number != null) && !whole(spec.number) ) return invalid("rolls a whole number of dice from 1.");
  if ( (spec.bonus != null) && !amount(spec.bonus) ) return invalid("has a bonus that is a number or a formula.");
  if ( (change === "succeed") && tests.includes("attack") ) return invalid("that succeeds instead is for saves and checks only.");
  if ( ["forceHit", "uncritical"].includes(change) && tests.some(test => test !== "attack") ) return invalid(`with ${change} is for attacks only.`);
  if ( (change === "setNatural") && !(isPlainObject(spec.setNatural) ? amount(spec.setNatural) : whole(spec.setNatural, 20)) ) {
    return invalid("sets a natural from 1 to 20, or a formula.");
  }
  if ( (spec.side != null) && !["both", "foes"].includes(spec.side) ) return invalid("side is both or foes.");
  if ( spec.side && ["succeed", "forceHit"].includes(change) ) return invalid(`with ${change} has no foe's side.`);
  // A foe's roll is decided only by a rule that names foes, and them alone (the owner, 2026-12-30).
  if ( (change === "fail") && (spec.side !== "foes") ) return invalid("with fail decides a foe's roll: its side is foes.");
  if ( (change === "setNatural") && (spec.side === "both") ) return invalid("with setNatural is for its own side or for foes, not both.");
  if ( (change === "before") && !((spec.before === "normal") || (normalizeArray(spec.before).length && normalizeArray(spec.before).every(mode => ["advantage", "disadvantage"].includes(mode)))) ) {
    return invalid("made before the roll gives advantage, disadvantage or a choice of both, or makes the roll normal.");
  }
  const unread = (change === "before") && ["natural", "against", "tagsAll", "givenStatus", "rangeTo", "unseen", "refundOnFail"].find(key => spec[key] != null);
  if ( unread ) return invalid(`made before the roll does not know ${unread}: narrow it with a predicate.`);
  if ( (spec.targeted != null) && !((change === "before") && (tests.length === 1) && (tests[0] === "attack")) ) return invalid("with targeted is made before an attack roll against its bearer.");
  if ( (change === "uncritical") && !spec.side ) return invalid("with uncritical answers a foe: it needs a side.");
  if ( (spec.amount != null) && !whole(spec.amount) ) return invalid("amount is a whole number from 1.");
  if ( (spec.range != null) && !(Number(spec.range) > 0) ) return invalid("range is a positive number of feet.");
  if ( spec.spend != null ) {
    if ( !isPlainObject(spec.spend) || ((spec.spend.max != null) && !whole(spec.spend.max, 20)) || ((spec.spend.per != null) && !whole(spec.spend.per)) ) {
      return invalid("spend is {max: 1 to 20, per: a whole number from 1}.");
    }
    if ( !spec.pool || !["faces", "add", "addAbility"].includes(change) ) return invalid("with spend needs a pool, and adds a number or dice.");
  }
  const source = ruleElement.source ?? null;
  return success({testOffers: [{id: `${source?.id ?? "rule"}.${ruleElement.id}`, name: source?.shownName ?? source?.name ?? ruleElement.label ?? "", spec: {...spec, tests}}]});
}

function triggerRuleElement(ruleElement) {
  const data = ruleElement.data;
  const event = data.event ?? data.eventType ?? null;
  const match = data.match ?? {};
  if ( !event && !match.type ) {
    return handlerFailure("Trigger RuleElement requires an event type.");
  }
  if ( (event === AUTOMATION_EVENT_TYPES.TIME_ELAPSED) && (data.at == null) && !(durationSeconds(data.every) > 0) ) {
    return handlerFailure("A time.elapsed Trigger needs every: {value, units}, or at: an hour of the day.");
  }
  // The hour of the day it runs at, each time the clock passes it (hoursPassed).
  if ( (data.at != null) && ((event !== AUTOMATION_EVENT_TYPES.TIME_ELAPSED) || (data.every != null) || !Number.isInteger(data.at) || (data.at < 0) || (data.at > 23)) ) {
    return handlerFailure("A Trigger's at is a whole hour from 0 (midnight) to 23, on time.elapsed, without every.");
  }
  // Which rounds a round's start or end answers (inRounds).
  if ( (data.rounds != null) && (![AUTOMATION_EVENT_TYPES.ROUND_STARTED, AUTOMATION_EVENT_TYPES.ROUND_ENDED].includes(event) || !isPlainObject(data.rounds)
    || Object.entries(data.rounds).some(([key, value]) => !["from", "every"].includes(key) || !Number.isInteger(value) || (value < 1))) ) {
    return handlerFailure("A Trigger's rounds is {from?, every?}, whole numbers from 1, on round.started or round.ended.");
  }
  // A shared-healing Trigger (Life Bond) is shared from its creature's summoner; no other source exists yet.
  if ( ((data.kind ?? data.triggerKind) === "shared-healing") && (data.from != null) && (data.from !== "summoner") ) {
    return handlerFailure("A shared-healing Trigger's from must be summoner.");
  }
  // A reaction offered as its creature's Opportunity Attack (War Caster's spell), or beside it, answers movement only.
  if ( (data.asOpportunity === true) && (event !== "movement.transition-proposed") ) {
    return handlerFailure("An asOpportunity Trigger's event is movement.transition-proposed.");
  }
  if ( (data.besideOpportunity === true) && (event !== "movement.transition-proposed") ) {
    return handlerFailure("A besideOpportunity Trigger's event is movement.transition-proposed.");
  }
  if ( (data.eachAction != null) && ((typeof data.eachAction !== "object") || Array.isArray(data.eachAction)
    || (evaluatePredicate(data.eachAction, {tags: []}).code === PREDICATE_CODES.INVALID)) ) {
    return handlerFailure("A Trigger's eachAction must be a predicate over its creature's Actions.");
  }
  if ( (data.replaceCost != null) && !(data.replaceCost.from && data.replaceCost.to
    && (typeof data.replaceCost.from === "string") && (typeof data.replaceCost.to === "string")) ) {
    return handlerFailure("A Trigger's replaceCost needs the capability it pays from and to.");
  }
  if ( (data.rider != null) && ((typeof data.rider !== "object") || Array.isArray(data.rider)) ) {
    return handlerFailure("A Trigger's rider is an Action's rider.");
  }
  // An Emanation centred on its event's first target (Ice Knife's shard), or on its own creature (`self`, the default).
  if ( (data.around?.anchor != null) && (!["self", "trigger-target"].includes(data.around.anchor) || !(Number(data.around.radius) > 0)) ) {
    return handlerFailure("A Trigger's around.anchor is \"self\" or \"trigger-target\", with a radius.");
  }
  // `includeAnchor: false`: the creature it is centred on is not in it ("each other creature within 5 feet of the target").
  if ( (data.around?.includeAnchor !== undefined) && ((typeof data.around.includeAnchor !== "boolean") || (data.around.anchor !== "trigger-target")) ) {
    return handlerFailure("A Trigger's around.includeAnchor is a boolean, beside anchor \"trigger-target\".");
  }
  // An automatic Trigger acting as one of its rule's related creatures (an effect's giver healing as its creature dies).
  if ( (data.actsFor != null) && !ACTING_CREATURES.includes(data.actsFor) ) {
    return handlerFailure(`A Trigger's actsFor is one of ${ACTING_CREATURES.join(", ")}.`);
  }
  return success({
    triggers: [createTriggerDefinition({
      id: data.triggerId ?? data.id ?? ruleElement.id,
      kind: data.kind ?? data.triggerKind,
      event,
      match,
      predicate: data.triggerPredicate ?? data.eventPredicate ?? data.predicate ?? null,
      priority: finiteNumber(data.priority ?? ruleElement.priority) ?? 100,
      once: data.once === true,
      enabled: data.triggerEnabled ?? true,
      payload: data.payload ?? {},
      owner: data.owner ?? null,
      reaction: data.reaction ?? null,
      metadata: contributionMetadata(ruleElement, data.metadata)
    })]
  });
}

/* -------------------------------------------- */

function evaluateNumeric(expression, context) {
  const result = evaluateValueExpression(expression, context);
  if ( !result.ok ) {
    return {ok: false, code: RULE_ELEMENT_CODES.INVALID_VALUE, reason: result.reason, valueResult: result};
  }
  return result;
}

function success(contributions) {
  return {ok: true, code: RULE_ELEMENT_CODES.OK, contributions};
}

function handlerFailure(reason) {
  return {ok: false, code: RULE_ELEMENT_CODES.INVALID, reason, contributions: emptyContributions()};
}

function ruleElementSkipped(ruleElement, code, status, reason=null, predicateResult=null) {
  const contributions = emptyContributions();
  return {
    ok: true,
    code,
    active: false,
    ruleElement,
    contributions,
    trace: createTrace(ruleElement, status, predicateResult, reason, contributions)
  };
}

function ruleElementFailure(ruleElement, code, reason=null, predicateResult=null, result=null) {
  const contributions = emptyContributions();
  return {
    ok: false,
    code,
    active: false,
    reason,
    ruleElement,
    contributions,
    result,
    trace: createTrace(ruleElement, RULE_ELEMENT_TRACE_STATUS.FAILED, predicateResult, reason, contributions)
  };
}

function emptyContributions() {
  return {
    modifiers: [],
    resources: [],
    damageAdjustments: {
      immunities: [],
      resistances: [],
      vulnerabilities: [],
      reductions: [],
      absorptions: []
    },
    movement: [],
    senses: [],
    unseenBy: [],
    lights: [],
    languages: [],
    rollModes: [],
    resourceCaps: [],
    abilityScores: [],
    creatureTypes: [],
    rollOutcomes: [],
    extraDamage: [],
    dieMinimums: [],
    proficiencies: [],
    forbids: [],
    allows: [],
    unaffected: [],
    suppressions: [],
    auras: [],
    conditionImmunities: [],
    giverConditionImmunities: [],
    opportunityAttackAvoidance: [],
    extraAttacks: [],
    attackOpenings: [],
    armorClasses: [],
    reveals: [],
    knows: [],
    compulsions: [],
    summonRules: [],
    testOffers: [],
    controlLinks: [],
    companionLimits: [],
    triggers: []
  };
}

function normalizeContributions(contributions={}) {
  const normalized = emptyContributions();
  mergeContributions(normalized, contributions);
  return normalized;
}

function mergeContributions(target, source={}) {
  const {damageAdjustments, ...lists} = target;
  for ( const key of Object.keys(lists) ) lists[key].push(...(source[key] ?? []));
  for ( const key of Object.keys(damageAdjustments) ) damageAdjustments[key].push(...(source.damageAdjustments?.[key] ?? []));
}

function sortContributions(contributions) {
  for ( const key of ["modifiers", "resources", "movement", "rollModes", "resourceCaps", "rollOutcomes",
    "extraDamage", "auras", "triggers"] ) {
    contributions[key].sort(compareContributions);
  }
  for ( const entries of Object.values(contributions.damageAdjustments) ) {
    entries.sort(compareContributions);
  }
}

function createTrace(ruleElement, status, predicateResult=null, reason=null, contributions=emptyContributions()) {
  return {
    schemaVersion: ruleElement.schemaVersion,
    id: ruleElement.id,
    type: ruleElement.type,
    label: ruleElement.label,
    priority: ruleElement.priority,
    source: clonePlain(ruleElement.source),
    predicate: clonePlain(ruleElement.predicate),
    predicateResult: clonePlain(predicateResult),
    status,
    reason,
    contributionCounts: {
      modifiers: contributions.modifiers.length,
      resources: contributions.resources.length,
      damageAdjustments: Object.values(contributions.damageAdjustments).reduce((sum, entries) => sum + entries.length, 0),
      movement: contributions.movement.length,
      rollModes: contributions.rollModes.length,
      resourceCaps: contributions.resourceCaps.length,
      rollOutcomes: contributions.rollOutcomes.length,
      triggers: contributions.triggers.length
    },
    metadata: clonePlain(ruleElement.metadata) ?? {}
  };
}

function compareRuleElements(a, b) {
  const priority = (a.priority ?? 100) - (b.priority ?? 100);
  if ( priority ) return priority;
  return String(a.id).localeCompare(String(b.id));
}

function compareContributions(a, b) {
  const priority = (a.priority ?? a.metadata?.ruleElement?.priority ?? 100)
    - (b.priority ?? b.metadata?.ruleElement?.priority ?? 100);
  if ( priority ) return priority;
  return String(a.id ?? a.slug ?? a.triggerId ?? "").localeCompare(String(b.id ?? b.slug ?? b.triggerId ?? ""));
}

function ruleElementSource(ruleElement) {
  return {
    type: "ruleElement",
    ruleElementId: ruleElement.id,
    ruleElementType: ruleElement.type,
    parent: clonePlain(ruleElement.source)
  };
}

function contributionMetadata(ruleElement, metadata={}) {
  return {
    ...(clonePlain(metadata) ?? {}),
    ruleElement: {
      id: ruleElement.id,
      type: ruleElement.type,
      priority: ruleElement.priority,
      source: clonePlain(ruleElement.source)
    }
  };
}

function modifierMatchesDomain(modifier, domains) {
  return !domains.length || normalizeStrings(modifier.domains ?? modifier.domain ?? modifier.selector)
    .some(domain => (domain === "all") || domains.includes(domain));
}

function normalizeStrings(values) {
  return normalizeArray(values)
    .filter(value => value != null && value !== "")
    .map(String)
    .filter((value, index, array) => array.indexOf(value) === index);
}

function normalizeArray(value) {
  if ( value == null || value === false ) return [];
  if ( Array.isArray(value) ) return value;
  if ( value instanceof Set ) return [...value];
  return [value];
}


function directPayload(raw) {
  const ignored = new Set(["schemaVersion", "id", "slug", "type", "key", "rule", "label", "name", "predicate", "priority", "order", "enabled", "suppressed", "source", "metadata", "data"]);
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !ignored.has(key)));
}

function isPlainObject(value) {
  if ( typeof value !== "object" || value === null || Array.isArray(value) ) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeSchemaVersion(value) {
  if ( value == null || value === "" ) return null;
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function validationFailure(reason, path, ruleElement=null) {
  return {
    ok: false,
    code: RULE_ELEMENT_CODES.INVALID,
    reason,
    path,
    ruleElement,
    failures: [{code: RULE_ELEMENT_CODES.INVALID, reason, path}]
  };
}

function predicateCandidates(ruleElement) {
  const data = ruleElement.data ?? {};
  return [
    ["predicate", ruleElement.predicate],
    ["data.predicate", data.predicate],
    ["data.modifierPredicate", data.modifierPredicate],
    ["data.appliesIf", data.appliesIf],
    ["data.resourcePredicate", data.resourcePredicate],
    ["data.paymentPredicate", data.paymentPredicate],
    ["data.triggerPredicate", data.triggerPredicate],
    ["data.eventPredicate", data.eventPredicate]
  ]
    .filter(([, value]) => value != null)
    .map(([path, value]) => ({path, value}));
}
