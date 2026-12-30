/**
 * Small shared predicate evaluator for pure Wild Path domain helpers.
 *
 * This is intentionally a structured predicate shape, not a scripting language. It is enough for
 * early target and inventory foundations while keeping future Predicate/RuleElement work aligned
 * around one representation.
 */
import {RELATED_CREATURES, relatedContext, relatedCreatures} from "./related-creatures.mjs";
import {VALUE_EXPRESSION_CODES, activeIdentifiers, creaturesCounted, evaluateValueExpression, readsUnknownPath} from "./value-expressions.mjs";
import {knowsLanguage} from "./languages.mjs";
import {WEAPONS, toolKey} from "./level-up.mjs";
import {resolvePath} from "./values.mjs";

export const PREDICATE_CODES = Object.freeze({
  OK: "OK",
  FAILED: "PREDICATE_FAILED",
  INVALID: "INVALID_PREDICATE"
});

const PREDICATE_KEYS = new Set([
  "all",
  "any",
  "not",
  "tagsAny",
  "tagsAll",
  "notTagsAny",
  "hasCondition",
  "missingCondition",
  "equals",
  "oneOf",
  "atMost",
  "atLeast",
  "poolEmpty",
  "poolBelowMax",
  "poolLeft",
  "bloodied",
  "wearing",
  "hasFeature",
  "classLevel",
  "proficientTool",
  "proficientWeapon",
  "proficientArmor",
  "proficientSkill",
  "knowsLanguage",
  "itemCount",
  "itemStage",
  "creatureCount",
  "timeOfDay",
  "related"
]);

/* -------------------------------------------- */

/**
 * Evaluate a structured predicate against a plain context object.
 * @param {object|null} predicate
 * @param {object} context
 * @returns {{ok: boolean, code: string, reason?: string}}
 */
export function evaluatePredicate(predicate, context={}) {
  if ( !predicate ) return pass();
  if ( !isPlainObject(predicate) ) return invalid("Predicate must be a structured object.");

  const unknownKeys = Object.keys(predicate).filter(key => !PREDICATE_KEYS.has(key));
  if ( unknownKeys.length ) return invalid(`Unknown predicate key(s): ${unknownKeys.join(", ")}`);

  if ( "all" in predicate ) {
    if ( !Array.isArray(predicate.all) ) return invalid("Predicate 'all' must be an array.");
    return evaluateAll(predicate.all, context);
  }
  if ( "any" in predicate ) {
    if ( !Array.isArray(predicate.any) ) return invalid("Predicate 'any' must be an array.");
    return evaluateAny(predicate.any, context);
  }
  if ( "not" in predicate ) {
    if ( !isPlainObject(predicate.not) ) return invalid("Predicate 'not' must contain a structured predicate.");
    const result = evaluatePredicate(predicate.not, context);
    if ( result.code === PREDICATE_CODES.INVALID ) return result;
    // Nothing answers what is asked of an alignment nobody filled in, its opposite neither.
    if ( result.unknown ) return result;
    return result.ok ? fail("negated predicate matched") : pass();
  }
  if ( "related" in predicate ) return evaluateRelated(predicate.related, context);

  const tests = [
    evaluateTags(predicate, context),
    evaluateConditions(predicate, context),
    evaluateEquals(predicate, context),
    evaluateOneOf(predicate, context),
    evaluateLimit("atMost", "at most", (value, limit) => value <= limit, predicate, context),
    evaluateLimit("atLeast", "at least", (value, limit) => value >= limit, predicate, context),
    evaluatePools(predicate, context),
    evaluateBloodied(predicate, context),
    evaluateWearing(predicate, context),
    evaluateHasFeature(predicate, context),
    evaluateClassLevel(predicate, context),
    evaluateProficientTool(predicate, context),
    evaluateProficientGear("weapon", predicate, context),
    evaluateProficientGear("armor", predicate, context),
    evaluateProficientSkill(predicate, context),
    evaluateKnowsLanguage(predicate, context),
    evaluateItemCount(predicate, context),
    evaluateItemStage(predicate, context),
    evaluateCreatureCount(predicate, context),
    evaluateTimeOfDay(predicate, context)
  ];
  return firstFailure(tests) ?? pass();
}

/* -------------------------------------------- */

function evaluateAll(predicates, context) {
  let unknown = null;
  for ( const predicate of predicates ) {
    const result = evaluatePredicate(predicate, context);
    if ( !result.ok && !result.unknown ) return result;
    if ( !result.ok ) unknown ??= result;
  }
  return unknown ?? pass();
}

/** The first of some results that failed, one that is sure before one that is unknown. */
function firstFailure(results) {
  const failed = results.filter(result => !result.ok);
  return failed.find(result => !result.unknown) ?? failed[0] ?? null;
}

function evaluateAny(predicates, context) {
  const failures = [];
  let unknown = false;
  for ( const predicate of predicates ) {
    const result = evaluatePredicate(predicate, context);
    if ( result.ok ) return pass();
    failures.push(result.reason);
    unknown ||= Boolean(result.unknown);
  }
  return {...fail(`none matched: ${failures.filter(Boolean).join("; ")}`), ...(unknown ? {unknown} : {})};
}

/**
 * `related: {creature, predicate}`: `predicate` holds for a related creature of the rule (related-creatures.mjs: `giver`, the
 * creature that gave its effect; `summoner`, the one that summoned its creature), judged with that creature as `actor`
 * (its features, pools, statistics, and its statuses as conditions). Of several (its summons) any one is enough. It fails when there is none; an unknown creature or
 * a malformed inner predicate is invalid either way. Like `all`, `any` and `not`, it stands alone in its object.
 */
function evaluateRelated(related, context) {
  if ( !isPlainObject(related) || !RELATED_CREATURES.includes(related.creature) || !isPlainObject(related.predicate) ) {
    return invalid(`Predicate 'related' must name a creature (${RELATED_CREATURES.join(", ")}) and a structured predicate.`);
  }
  const actors = relatedCreatures(related.creature, context);
  const results = (actors.length ? actors : [null]).map(actor => evaluatePredicate(related.predicate, actor ? relatedContext(actor, context) : {}));
  const result = results.find(entry => entry.ok) ?? results[0];
  return (actors.length || (result.code === PREDICATE_CODES.INVALID)) ? result : fail(`no ${related.creature}`);
}

/** A predicate that stays unknown wherever it is judged: it asks for an alignment where there is none. */
const UNKNOWN = Object.freeze({equals: Object.freeze({path: "unknown.details.alignment", value: null})});

/**
 * `predicate` with each `related` part replaced by what it gives now in `context` (`{all: []}` holding, `{any: []}` not):
 * for a predicate judged later where the rule's creature and carrier are not in its context (a reaction's trigger, judged
 * on the event). An invalid part is kept, so it is still reported invalid.
 */
export function bindRelated(predicate, context={}) {
  if ( Array.isArray(predicate) ) return predicate.map(entry => bindRelated(entry, context));
  if ( !isPlainObject(predicate) ) return predicate;
  if ( "related" in predicate ) {
    const result = evaluateRelated(predicate.related, context);
    return (result.code === PREDICATE_CODES.INVALID) ? predicate : (result.unknown ? UNKNOWN : result.ok ? {all: []} : {any: []});
  }
  return Object.fromEntries(Object.entries(predicate).map(([key, value]) => [key, ["all", "any", "not"].includes(key) ? bindRelated(value, context) : boundLimit(key, value, context)]));
}

/** A limit (`atMost`, `atLeast`) whose `value` is an expression, with what `context` can work out of it now written in; any other part as it is. */
function boundLimit(key, limit, context) {
  if ( !["atMost", "atLeast"].includes(key) || !isPlainObject(limit?.value) ) return limit;
  const bound = value => {
    if ( Array.isArray(value) ) return value.map(bound);
    if ( !isPlainObject(value) ) return value;
    // One that also reads the event, or an attack's creatures, waits for them, its other parts worked out.
    const worked = readsUnknownPath(value, context) ? null : evaluateValueExpression(value, context);
    if ( worked?.ok ) return {type: "constant", value: worked.value};
    return (value.type === "related") ? value : Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, bound(entry)]));
  };
  return {...limit, value: bound(limit.value)};
}

/** What only the rule's own creature can answer: its conditions, pools, Hit Points, gear and features. */
const OWN_KEYS = Object.freeze(["hasCondition", "missingCondition", "poolEmpty", "poolBelowMax", "poolLeft", "bloodied", "wearing", "hasFeature", "classLevel", "proficientTool", "proficientWeapon",
  "proficientArmor", "proficientSkill", "knowsLanguage", "itemCount", "creatureCount"]);

/** `predicate` with each part only the rule's creature can answer judged now against `context`, as bindRelated does its `related` parts. */
export function bindOwn(predicate, context={}) {
  if ( Array.isArray(predicate) ) return predicate.map(entry => bindOwn(entry, context));
  if ( !isPlainObject(predicate) ) return predicate;
  const entries = Object.entries(predicate);
  const own = entries.filter(([key]) => OWN_KEYS.includes(key));
  const rest = Object.fromEntries(entries.filter(([key]) => !OWN_KEYS.includes(key))
    .map(([key, value]) => [key, ["all", "any", "not"].includes(key) ? bindOwn(value, context) : boundLimit(key, value, context)]));
  if ( !own.length ) return rest;
  const result = evaluatePredicate(Object.fromEntries(own), context);
  if ( result.code === PREDICATE_CODES.INVALID ) return predicate;
  return !result.ok ? {any: []} : (Object.keys(rest).length ? rest : {all: []});
}

function evaluateTags(predicate, context) {
  const tags = new Set(context.tags ?? context.target?.tags ?? context.action?.tags ?? []);
  for ( const key of ["tagsAny", "tagsAll", "notTagsAny"] ) {
    if ( key in predicate && !Array.isArray(predicate[key]) ) return invalid(`Predicate '${key}' must be an array.`);
  }
  if ( predicate.tagsAny?.length && !predicate.tagsAny.some(tag => tags.has(tag)) ) {
    return fail(`requires one of tags: ${predicate.tagsAny.join(", ")}`);
  }
  if ( predicate.tagsAll?.length && !predicate.tagsAll.every(tag => tags.has(tag)) ) {
    return fail(`requires all tags: ${predicate.tagsAll.join(", ")}`);
  }
  if ( predicate.notTagsAny?.length && predicate.notTagsAny.some(tag => tags.has(tag)) ) {
    return fail(`forbids one of tags: ${predicate.notTagsAny.join(", ")}`);
  }
  return pass();
}

function evaluateConditions(predicate, context) {
  const conditions = new Set(context.conditions ?? context.target?.conditions ?? []);
  if ( predicate.hasCondition && !conditions.has(predicate.hasCondition) ) {
    return fail(`requires condition: ${predicate.hasCondition}`);
  }
  if ( predicate.missingCondition && conditions.has(predicate.missingCondition) ) {
    return fail(`forbids condition: ${predicate.missingCondition}`);
  }
  return pass();
}

/** The paths naming a creature's type or subtype, in its own data or an event's facts (creature-facts.mjs). */
const TYPE_PATH = /(?:^|\.)(?:details\.(?:type|subtype)|(?:target|attacker|source|saver)(?:Type|Subtype))$/;

/** The paths naming a creature's alignment, there likewise. */
const ALIGNMENT_PATH = /(?:^|\.)(?:details\.alignment|(?:target|attacker|source|saver)Alignment)$/;

/**
 * What stands at `path`: one value, but each of a creature's types where it counts as more than one (`<path>s`), and an
 * alignment with each of its words ("lawful good": lawful, good), none at all when nobody filled it in.
 */
function valuesAt(path, context) {
  const value = resolvePath(context, path);
  if ( ALIGNMENT_PATH.test(path) ) return value ? [value, ...String(value).split(" ")] : [];
  const also = TYPE_PATH.test(path) ? resolvePath(context, `${path}s`) : null;
  return Array.isArray(also) ? [value, ...also] : [value];
}

function evaluateEquals(predicate, context) {
  if ( !("equals" in predicate) ) return pass();
  if ( !isPlainObject(predicate.equals) || !("path" in predicate.equals) ) {
    return invalid("Predicate 'equals' must include a path.");
  }
  const {path, value} = predicate.equals, values = valuesAt(path, context);
  return values.includes(value) ? pass() : {...fail(`${path} did not equal ${value}`), ...(values.length ? {} : {unknown: true})};
}

/**
 * `atMost: {path, value}`: the number at `path` is at most `value` (Retaliation: the damager within 5 ft); `atLeast`: at
 * least (Daze: once it has moved, `movement.spent` >= 1). `value` may be a ValueExpression, worked out in the same context
 * (its creature's level, an ability score, what is left of a pool); one that can't be read there fails.
 */
function evaluateLimit(key, words, holds, predicate, context) {
  if ( !(key in predicate) ) return pass();
  const limit = predicate[key];
  if ( !isPlainObject(limit) || !("path" in limit) || !(isPlainObject(limit.value) || Number.isFinite(Number(limit.value))) ) {
    return invalid(`Predicate '${key}' must include a path and a value: a number or a ValueExpression.`);
  }
  const worked = isPlainObject(limit.value) ? evaluateValueExpression(limit.value, context) : {ok: true, value: Number(limit.value)};
  if ( worked.code === VALUE_EXPRESSION_CODES.INVALID_EXPRESSION ) return invalid(`Predicate '${key}': ${worked.reason}`);
  const value = resolvePath(context, limit.path);
  return (worked.ok && Number.isFinite(value) && holds(value, worked.value)) ? pass() : fail(`${limit.path} was not ${words} ${worked.ok ? worked.value : "a number known here"}`);
}

/**
 * `oneOf: {path, values}`: the value at `path` is one of `values`; or of the list at `valuesPath` in the same context, so
 * two things a rule sees are compared (Rage of the Wilds' Wolf: an aura's bearer, `source.bearerTokenId`, among the
 * attacker's allies, `attack.attackerAllies`).
 */
function evaluateOneOf(predicate, context) {
  if ( !("oneOf" in predicate) ) return pass();
  const {path, values, valuesPath} = isPlainObject(predicate.oneOf) ? predicate.oneOf : {};
  if ( (path == null) || !(Array.isArray(values) || ((typeof valuesPath === "string") && valuesPath)) ) {
    return invalid("Predicate 'oneOf' must include a path and a values array or valuesPath.");
  }
  const allowed = Array.isArray(values) ? values : resolvePath(context, valuesPath);
  const found = valuesAt(path, context);
  return (Array.isArray(allowed) && found.some(value => allowed.includes(value))) ? pass()
    : {...fail(`${path} was not in allowed values`), ...(found.length ? {} : {unknown: true})};
}

/**
 * What its creature wears, by its equipped gear (`wearing: {armor?, shield?, light?, medium?, heavy?}`, each true or false):
 * 2024 Unarmored Defense, Martial Arts and Unarmored Movement "while you aren't wearing armor or wielding a Shield". `armor`
 * is any Light, Medium or Heavy armor; `light`, `medium` and `heavy` that category only (Medium Armor Master); `metal` armor
 * (or a Shield) made of metal (metalArmor). With no
 * creature's Items to read (a definition checked on its own), it holds.
 */
function evaluateWearing(predicate, context) {
  if ( predicate.wearing == null ) return pass();
  const items = context.actor?.items;
  if ( !items ) return pass();
  const pieces = [...items].filter(item => (item?.type === "gear") && (item.system?.active === true) && item.system?.armor);
  const worn = new Set(pieces.map(item => item.system.armor));
  const has = {armor: ["light", "medium", "heavy"].some(kind => worn.has(kind)), shield: worn.has("shield"), light: worn.has("light"),
    medium: worn.has("medium"), heavy: worn.has("heavy"), metal: pieces.some(metalArmor)};
  for ( const [key, wanted] of Object.entries(predicate.wearing) ) {
    if ( (key in has) && (has[key] !== Boolean(wanted)) ) return fail(`wearing ${key} is not ${wanted}`);
  }
  return pass();
}

/**
 * Whether a piece of armor is metal: as its sheet says (`flags.wildpath.metal`, "yes" or "no"), else by its kind: Heavy armor
 * is, and Medium armor but hide (its source identifier); Light armor and a Shield are not.
 */
function metalArmor(item) {
  const said = item.flags?.wildpath?.metal;
  if ( ["yes", "no"].includes(said) ) return said === "yes";
  return (item.system.armor === "heavy")
    || ((item.system.armor === "medium") && !/(^|-)hide(-|$)/.test(item.flags?.wildpath?.source?.identifier ?? ""));
}

/**
 * Whether its creature has an active feature by its source identifier (`hasFeature: "infiltration-expertise"`: an
 * Assassin's Steady Aim leaves its Speed alone), or any active Item by it, such as gear it holds (a focus cast option's
 * tool). An Item that needs attunement counts only when attuned, as its own rules do; one an Item brought (`grantedBy`:
 * a tool's Action, which shares its identifier) only while that Item does, so carried gear left unequipped does not.
 * With no creature's Items to read, it fails.
 */
function evaluateHasFeature(predicate, context) {
  if ( predicate.hasFeature == null ) return pass();
  return activeIdentifiers(context).has(predicate.hasFeature) ? pass() : fail(`lacks feature ${predicate.hasFeature}`);
}

/**
 * Whether its creature has levels in a class, by the class's id or name (`classLevel: {class: "druid", atLeast?, atMost?}`,
 * at least 1 when unsaid), as the `class-level` value reads it. A creature without the class, or none to read, fails.
 */
function evaluateClassLevel(predicate, context) {
  if ( !("classLevel" in predicate) ) return pass();
  const wanted = isPlainObject(predicate.classLevel) ? predicate.classLevel : {};
  const {class: name, atLeast=1, atMost=Infinity, ...other} = wanted;
  if ( (typeof name !== "string") || !name || Object.keys(other).length || (typeof atLeast !== "number") || (typeof atMost !== "number")
    || !(atLeast <= atMost) ) return invalid("Predicate 'classLevel' is {class: a class's id, atLeast?, atMost?: numbers}.");
  const level = evaluateValueExpression({type: "class-level", class: name}, context);
  return (level.ok && (level.value >= atLeast) && (level.value <= atMost)) ? pass() : fail(`${name} level is not ${atLeast} or more, within its limit`);
}

/** The proficiencies being asked about, by creature: one that depends on a tool, weapon or armor never answers for that same one. */
const ASKING = new WeakMap();

/**
 * How proficient a creature is with a tool, by its key or its name: a level for its own training (`training.tools`, always
 * `proficient`) and one for each rule's `Proficiency` on `tool.<name>`. Empty for none.
 * @param {object|null} actor
 * @param {string|null} tool
 * @param {object} [system]
 * @returns {string[]}
 */
export function toolProficiencyLevels(actor, tool, system=actor?.system) {
  const wanted = toolKey(tool);
  if ( !wanted ) return [];
  const levels = (system?.training?.tools ?? []).some(entry => toolKey(entry) === wanted) ? ["proficient"] : [];
  return [...levels, ...ruleProficiencyLevels(actor, `tool.${wanted}`, domain => domain.startsWith("tool.") && (toolKey(domain.slice("tool.".length)) === wanted))];
}

/** The levels of a creature's `Proficiency` rules on a domain that `matches`, none while `asked` is already being worked out. */
function ruleProficiencyLevels(actor, asked, matches) {
  if ( typeof actor?.getProficiencies !== "function" ) return [];
  return whileAsking(actor, asked, () => actor.getProficiencies().filter(entry => entry.domains.some(matches)).map(entry => entry.level), []);
}

/** What `answer` gives, or `otherwise` while `asked` is already being worked out for `actor`. */
function whileAsking(actor, asked, answer, otherwise) {
  const asking = ASKING.get(actor) ?? new Set();
  if ( asking.has(asked) ) return otherwise;
  ASKING.set(actor, asking.add(asked));
  try {
    return answer();
  } finally {
    asking.delete(asked);
  }
}

/**
 * Whether its creature is proficient with a tool, by its key or its name in any case (`proficientTool: "smith's tools"`): by its own
 * training or a rule (toolProficiencyLevels). Half proficiency is none; no creature to read fails.
 */
function evaluateProficientTool(predicate, context) {
  if ( !("proficientTool" in predicate) ) return pass();
  const wanted = predicate.proficientTool;
  if ( (typeof wanted !== "string") || !wanted.trim() ) return invalid("Predicate 'proficientTool' must be a tool's name.");
  return toolProficiencyLevels(context.actor, wanted, context.actorSystem ?? context.actor?.system).some(level => level !== "half")
    ? pass() : fail(`not proficient with ${wanted.trim()}`);
}

const ARMOR_KINDS = Object.freeze(["light", "medium", "heavy", "shield"]);

/**
 * Whether its creature has weapon training (`proficientWeapon: "martial"`, a category, or `"longsword"`, a weapon, which its
 * category covers) or armor training (`proficientArmor`: light, medium, heavy or shield): by its own training or a rule's
 * `Proficiency`. A creature with no training listed (a stat block) has none, and neither has no creature.
 */
function evaluateProficientGear(kind, predicate, context) {
  const key = (kind === "weapon") ? "proficientWeapon" : "proficientArmor";
  if ( !(key in predicate) ) return pass();
  const wanted = predicate[key];
  if ( (typeof wanted !== "string") || !wanted.trim() || ((kind === "armor") && !ARMOR_KINDS.includes(wanted)) ) {
    return invalid(`Predicate '${key}' must be ${(kind === "armor") ? ARMOR_KINDS.join(", ") : "simple, martial or a weapon's id"}.`);
  }
  const category = (kind === "weapon") ? Object.keys(WEAPONS).find(each => WEAPONS[each].includes(wanted)) : null;
  const names = [wanted, ...(category ? [category] : [])];
  // The creature's prepared training first: an `actorSystem` snapshot is stored data, without what its class gives it.
  const own = (context.actor?.system?.training ?? context.actorSystem?.training)?.[(kind === "weapon") ? "weapons" : "armor"] ?? [];
  const has = names.some(name => own.includes(name))
    || ruleProficiencyLevels(context.actor, `${kind}.${wanted}`, domain => names.some(name => domain === `${kind}.${name}`)).some(level => level !== "half");
  return has ? pass() : fail(`not proficient with ${(kind === "weapon") ? "the weapon" : "the armor"} ${wanted}`);
}

/**
 * Whether its creature is proficient in a skill, by its key (`proficientSkill: "stealth"`): by its own training or a rule's
 * `Proficiency` on `check.<skill>`. Half proficiency is none; no creature to read fails.
 */
function evaluateProficientSkill(predicate, context) {
  if ( !("proficientSkill" in predicate) ) return pass();
  const wanted = predicate.proficientSkill;
  if ( (typeof wanted !== "string") || !wanted.trim() ) return invalid("Predicate 'proficientSkill' must be a skill's key.");
  const own = Number((context.actorSystem ?? context.actor?.system)?.skills?.[wanted]?.proficiency) || 0;
  return ((own >= 1) || ruleProficiencyLevels(context.actor, `check.${wanted}`, domain => domain === `check.${wanted}`).some(level => level !== "half"))
    ? pass() : fail(`not proficient in ${wanted}`);
}

/** Whether its creature knows a language, by its key (`knowsLanguage: "draconic"`; helpers/languages.mts); no creature to read fails. */
function evaluateKnowsLanguage(predicate, context) {
  if ( !("knowsLanguage" in predicate) ) return pass();
  const wanted = predicate.knowsLanguage;
  if ( (typeof wanted !== "string") || !wanted.trim() ) return invalid("Predicate 'knowsLanguage' must be a language's key.");
  const reader = context.actor ?? (context.actorSystem ? {system: context.actorSystem} : null);
  return (reader && whileAsking(reader, "languages", () => knowsLanguage(reader, wanted), false)) ? pass() : fail(`does not know ${wanted}`);
}

/**
 * How many other creatures fit (`creatureCount: {within?, side?, creatureType?, status?, around?: "target", atLeast?, atMost?}`),
 * as the `creature-count` value counts them: at least 1 when neither limit is said, so `{within: 5, around: "target",
 * atMost: 0}` is a target standing alone. It fails where nothing can be counted: no creature, or no target.
 */
function evaluateCreatureCount(predicate, context) {
  if ( !("creatureCount" in predicate) ) return pass();
  const {atMost=Infinity, atLeast=(atMost === Infinity) ? 1 : 0, ...filter} = isPlainObject(predicate.creatureCount) ? predicate.creatureCount : {type: null};
  const {reason, count} = creaturesCounted(filter, context);
  if ( reason || (typeof atLeast !== "number") || (typeof atMost !== "number") || !(atLeast <= atMost) ) {
    return invalid(`Predicate 'creatureCount': ${reason ?? "atLeast and atMost are numbers, the first no higher."}`);
  }
  return ((count !== null) && (count >= atLeast) && (count <= atMost)) ? pass() : fail(`${count ?? "no"} creatures counted`);
}

/**
 * How many different Items of a list its creature has (`itemCount: {items: [identifiers], attuned?: true, atLeast?, atMost?}`,
 * at least 1 when unsaid), as the `item-count` value counts them: a set's bonus with three of its pieces.
 */
function evaluateItemCount(predicate, context) {
  if ( !("itemCount" in predicate) ) return pass();
  const {atLeast=1, atMost=Infinity, ...counted} = isPlainObject(predicate.itemCount) ? predicate.itemCount : {};
  const count = evaluateValueExpression({...counted, type: "item-count"}, context);
  if ( !count.ok || (typeof atLeast !== "number") || (typeof atMost !== "number") || !(atLeast <= atMost) ) {
    return invalid("Predicate 'itemCount' is {items: a list of identifiers, attuned?: true or \"any\", atLeast?, atMost?: numbers}.");
  }
  return ((count.value >= atLeast) && (count.value <= atMost)) ? pass() : fail(`${count.value} of the counted items`);
}

/**
 * The stage of the Item the rule or Action is on (`itemStage: {atLeast?, atMost?}`, at least one of them): written in as the
 * Item is prepared (item-stages.mjs), so what is judged here has none, stage 0, but for a `context.itemStage`.
 */
function evaluateItemStage(predicate, context) {
  if ( !("itemStage" in predicate) ) return pass();
  const {atLeast=0, atMost=Infinity, ...other} = isPlainObject(predicate.itemStage) ? predicate.itemStage : {};
  if ( Object.keys(other).length || ((atLeast === 0) && (atMost === Infinity)) || (typeof atLeast !== "number") || (typeof atMost !== "number") || !(atLeast <= atMost) ) {
    return invalid("Predicate 'itemStage' is {atLeast?, atMost?: numbers}, one of them at least.");
  }
  const stage = Number(context.itemStage) || 0;
  return ((stage >= atLeast) && (stage <= atMost)) ? pass() : fail(`its Item is at stage ${stage}`);
}

/** The hours (0 to 24) of a named time of day; the night wraps past midnight, as any `{from, to}` with a later `from` does. */
const TIMES_OF_DAY = Object.freeze({day: {from: 6, to: 18}, night: {from: 18, to: 6}, dawn: {from: 6, to: 7}, dusk: {from: 18, to: 19}});

/**
 * The world's time of day (`timeOfDay: "day" | "night" | "dawn" | "dusk" | {from, to}`, whole hours from 0 to 24, `to` not
 * included): `context.worldHour`, else the hour of Foundry's own calendar (V14 `game.time.components`). It fails where no
 * time is known. shortcut: hours are a 24-hour day's; scale them by the calendar's hoursPerDay when a world needs another day.
 */
function evaluateTimeOfDay(predicate, context) {
  if ( !("timeOfDay" in predicate) ) return pass();
  const asked = predicate.timeOfDay;
  const span = (typeof asked === "string") ? (Object.hasOwn(TIMES_OF_DAY, asked) ? TIMES_OF_DAY[asked] : null) : asked;
  if ( !isPlainObject(span) || Object.keys(span).some(key => !["from", "to"].includes(key)) || (span.from === span.to)
    || ![span.from, span.to].every(hour => Number.isInteger(hour) && (hour >= 0) && (hour <= 24)) ) {
    return invalid("Predicate 'timeOfDay' is day, night, dawn, dusk, or {from, to}: two different whole hours from 0 to 24.");
  }
  const hour = context.worldHour ?? globalThis.game?.time?.components?.hour;
  if ( !Number.isFinite(hour) ) return fail("the time of day is not known");
  const within = (span.from < span.to) ? ((hour >= span.from) && (hour < span.to)) : ((hour >= span.from) || (hour < span.to));
  return within ? pass() : fail(`it is not ${(typeof asked === "string") ? asked : `between ${span.from} and ${span.to}`}`);
}

/**
 * A pool of its creature, by id (`poolEmpty: "wild-shape"`, `poolBelowMax: "rage"`, `poolLeft: "ruby"`; `poolLeft: {pool,
 * atLeast?, atMost?}` for an amount left): Persistent Rage
 * regains Rage when it rolls Initiative only while some is spent; a Helm of Brilliance's Ruby Resistance lasts while it has
 * a ruby left. A pool it lacks is none of them (a rolled start not yet rolled has nothing left).
 */
function evaluatePools(predicate, context) {
  const pools = context.actorSystem?.pools ?? context.actor?.system?.pools ?? [];
  const pool = id => (Array.isArray(pools) ? pools : []).find(entry => entry?.id === id) ?? null;
  if ( predicate.poolEmpty != null ) {
    const found = pool(predicate.poolEmpty);
    if ( !found || (Number(found.value) || 0) > 0 ) return fail(`pool ${predicate.poolEmpty} is not empty`);
  }
  if ( predicate.poolBelowMax != null ) {
    const found = pool(predicate.poolBelowMax);
    if ( !found || ((Number(found.value) || 0) >= (Number(found.max) || 0)) ) return fail(`pool ${predicate.poolBelowMax} is not below its maximum`);
  }
  if ( predicate.poolLeft != null ) {
    const {pool: id, atLeast=1, atMost=Infinity, ...other} = isPlainObject(predicate.poolLeft) ? predicate.poolLeft : {pool: predicate.poolLeft};
    if ( (typeof id !== "string") || !id || Object.keys(other).length || (typeof atLeast !== "number") || (typeof atMost !== "number") || !(atLeast <= atMost) ) {
      return invalid("Predicate 'poolLeft' is a pool's id, or {pool: its id, atLeast?, atMost?: numbers}.");
    }
    const found = pool(id);
    const left = Number(found?.value) || 0;
    if ( !found || (left < atLeast) || (left > atMost) ) return fail(`pool ${id} has ${left} left`);
  }
  return pass();
}

/** `{bloodied: true}`: its creature has half its Hit Points or fewer (2024 Bloodied: Survivor's Heroic Rally). */
function evaluateBloodied(predicate, context) {
  if ( predicate.bloodied == null ) return pass();
  const health = (context.actorSystem ?? context.actor?.system)?.resources?.health ?? {};
  const bloodied = (Number(health.max) > 0) && ((Number(health.value) || 0) <= Number(health.max) / 2);
  return (bloodied === Boolean(predicate.bloodied)) ? pass() : fail(`bloodied is not ${predicate.bloodied}`);
}

function pass() {
  return {ok: true, code: PREDICATE_CODES.OK};
}

function fail(reason) {
  return {ok: false, code: PREDICATE_CODES.FAILED, reason};
}

function invalid(reason) {
  return {ok: false, code: PREDICATE_CODES.INVALID, reason};
}

function isPlainObject(value) {
  return (typeof value === "object") && value !== null && !Array.isArray(value);
}
