/**
 * Minimal safe ValueExpression evaluator shared by early Wild Path foundations.
 *
 * This intentionally supports structured expressions only. It does not evaluate JavaScript
 * strings, which keeps future homebrew formulas and selection/capacity limits safe to inspect,
 * serialize, validate, and migrate.
 */
import {deriveClassData} from "./spellcasting.mjs";
import {partyMembers, relatedContext, relatedCreature} from "./related-creatures.mjs";
import {resolvePath} from "./values.mjs";

export const VALUE_EXPRESSION_CODES = Object.freeze({
  OK: "OK",
  INVALID_EXPRESSION: "INVALID_EXPRESSION",
  UNKNOWN_CONTEXT_PATH: "UNKNOWN_CONTEXT_PATH",
  DIVIDE_BY_ZERO: "DIVIDE_BY_ZERO"
});

/* -------------------------------------------- */

/**
 * Evaluate a structured value expression.
 * @param {number|object} expression
 * @param {object} [context]
 * @returns {{ok: boolean, code: string, value: number, reason?: string}}
 */
export function evaluateValueExpression(expression, context={}) {
  if ( typeof expression === "number" ) return ok(expression);
  if ( expression == null ) return ok(0);

  switch ( expression.type ) {
    case "constant":
      return evaluateConstant(expression.value);
    case "context":
      return evaluateContextPath(expression.path, context);
    case "ability-score":
    case "abilityScore":
      return evaluateAbilityScore(expression, context);
    case "ability-modifier":
    case "abilityModifier":
      return evaluateAbilityModifier(expression, context);
    case "proficiency-bonus":
    case "proficiencyBonus":
      return evaluateProficiencyBonus(context);
    // A companion's controller's (2024 Primal Bond: "your" Proficiency Bonus on the beast's checks and saves); 0 with none.
    case "controller-proficiency-bonus":
      return ok(firstNumeric([context.controllerProficiencyBonus, context.actor?.controllerProficiencyBonus]) ?? 0);
    case "character-level":
    case "characterLevel":
      return evaluateCharacterLevel(context);
    case "class-level":
    case "classLevel":
      return evaluateClassLevel(expression, context);
    // The stage of the Item it is on, written in as that Item is prepared (item-stages.mjs); one that does not grow has none.
    case "item-stage":
      return ok(Number(context.itemStage) || 0);
    case "item-count":
      return evaluateItemCount(expression, context);
    case "creature-count": {
      const {type: _type, ...filter} = expression;
      const {reason, count} = creaturesCounted(filter, context);
      if ( reason ) return fail(VALUE_EXPRESSION_CODES.INVALID_EXPRESSION, `A creature-count ${reason}`);
      // Around a target where no attack names one yet (an aura's bearer working its numbers out), it waits.
      const known = !filter.around || (context.related?.[filter.around] !== undefined);
      return (known && (typeof context.actor?.countCreatures === "function")) ? ok(count ?? 0)
        : fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, "No creature to count around.");
    }
    // How many characters the players own (partyMembers): a monster's Hit Points or a hazard's dice by the party's size.
    // shortcut: a maximum worked out as a creature is prepared follows the party at its next preparation; prepare them on createActor when a table needs it.
    case "party-size": {
      const size = context.partySize ?? (globalThis.game?.actors ? partyMembers(globalThis.game.actors).length : null);
      return Number.isFinite(size) ? ok(size) : fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, "No party to count.");
    }
    // Its creature's size as a step, Tiny 1 to Gargantuan 6 (WildPathActor#sizeStep), as its Token stands now.
    case "creature-size": {
      const size = context.actor?.sizeStep?.();
      return Number.isFinite(size) ? ok(size) : fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, "No creature's size to read.");
    }
    case "spellcasting-modifier":
    case "spellcastingModifier":
      return evaluateSpellcastingModifier(expression, context);
    case "resource-current":
    case "resourceCurrent":
      return evaluateResource(expression, context, "current");
    case "resource-max":
    case "resourceMax":
      return evaluateResource(expression, context, "max");
    case "add":
      return evaluateTerms(expression.terms ?? [], context, values => values.reduce((sum, v) => sum + v, 0));
    case "subtract":
      return evaluateSubtraction(expression, context);
    case "multiply":
      return evaluateTerms(expression.terms ?? [], context, values => values.reduce((product, v) => product * v, 1));
    case "divide":
      return evaluateDivision(expression, context);
    case "min":
      return evaluateTerms(expression.terms ?? [], context, values => Math.min(...values));
    case "max":
      return evaluateTerms(expression.terms ?? [], context, values => Math.max(...values));
    case "floor": {
      const result = evaluateValueExpression(expression.value, context);
      return result.ok ? ok(Math.floor(result.value)) : result;
    }
    case "ceil": {
      const result = evaluateValueExpression(expression.value, context);
      return result.ok ? ok(Math.ceil(result.value)) : result;
    }
    case "dice":
      return evaluateDiceExpression(expression, context);
    case "table":
      return evaluateTable(expression, context);
    // `{creature, value}`: `value` worked out for a related creature of the rule (predicates.mjs `related`: its giver or
    // summoner) as its `actor`; none there is an unknown value.
    case "related": {
      const actor = relatedCreature(expression.creature, context);
      return actor ? evaluateValueExpression(expression.value, relatedContext(actor, context))
        : fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, `No ${expression.creature} to read.`);
    }
    default:
      return fail(VALUE_EXPRESSION_CODES.INVALID_EXPRESSION, `Unknown ValueExpression type: ${expression.type}`);
  }
}

/* -------------------------------------------- */

/**
 * The least and most `expression` can come to in `context`, its dice at their lowest and highest faces; null when a part of
 * it can't be known, never a guess. A quotient of dice with no rounding of its own rounds down, as one is rolled.
 * @param {number|object} expression
 * @param {object} [context]
 * @returns {{min: number, max: number}|null}
 */
export function expressionRange(expression, context={}) {
  const each = parts => {
    const ranges = parts.map(part => expressionRange(part, context));
    return ranges.every(Boolean) ? ranges : null;
  };
  // Each operation is at its least and most where its parts are at an end of theirs.
  const combine = (ranges, operation) => ranges?.reduce((a, b) => {
    const ends = [a.min, a.max].flatMap(x => [b.min, b.max].map(y => operation(x, y)));
    return {min: Math.min(...ends), max: Math.max(...ends)};
  }) ?? null;
  const rounded = (range, round) => range && {min: round(range.min), max: round(range.max)};
  const terms = Array.isArray(expression?.terms) ? expression.terms : [];
  switch ( expression?.type ) {
    case "add": return terms.length ? combine(each(terms), (x, y) => x + y) : {min: 0, max: 0};
    case "multiply": return terms.length ? combine(each(terms), (x, y) => x * y) : {min: 0, max: 0};
    case "subtract": return combine(each(terms.length ? terms
      : [expression.left ?? expression.value ?? 0, expression.right ?? expression.minus ?? 0]), (x, y) => x - y);
    case "min":
    case "max": {
      const ranges = each(terms);
      return ranges && (ranges.length ? {min: Math[expression.type](...ranges.map(range => range.min)),
        max: Math[expression.type](...ranges.map(range => range.max))} : {min: 0, max: 0});
    }
    case "floor":
    case "ceil": return rounded(expressionRange(expression.value, context), Math[expression.type]);
    case "divide": {
      const parts = each([expression.numerator ?? expression.left, expression.denominator ?? expression.right]);
      if ( !parts || ((parts[1].min <= 0) && (parts[1].max >= 0)) ) return null;
      const rolled = parts.some(range => range.min !== range.max);
      return rounded(combine(parts, (x, y) => x / y),
        value => roundValue(value, expression.round ?? (rolled ? "floor" : undefined)));
    }
    case "table": {
      const key = evaluateValueExpression(expression.key, context);
      const row = key.ok ? tableRow(expression, key.value) : expression.default;
      return (row === undefined) ? null : expressionRange(row, context);
    }
    case "related": {
      const actor = relatedCreature(expression.creature, context);
      return actor ? expressionRange(expression.value, relatedContext(actor, context)) : null;
    }
    case "dice": {
      if ( firstNumeric([expression.total, expression.rolled, expression.roll]) != null ) break;
      const [number, bonus] = each([expression.number ?? expression.count ?? 1, expression.bonus ?? 0]) ?? [];
      const faces = finiteNumber(expression.faces ?? expression.sides);
      if ( !number || !(faces > 0) || (Math.trunc(number.min) < 0) ) return null;
      // The highest of its dice kept (`keepHighest`) is one die; a face none counts below (`faceMinimum`) is the lowest.
      const dice = count => (expression.keepHighest ? Math.min(Math.trunc(count), 1) : Math.trunc(count));
      return {min: (dice(number.min) * Math.min(Math.max(Number(expression.faceMinimum) || 1, 1), faces)) + bonus.min,
        max: (dice(number.max) * faces) + bonus.max};
    }
  }
  const {ok: known, value} = evaluateValueExpression(expression, context);
  return known ? {min: value, max: value} : null;
}

/* -------------------------------------------- */

/**
 * The expression with each table replaced by its row, wherever the table's key evaluates. A table of dice (a
 * cantrip's damage by character level, Sneak Attack by Rogue level) becomes the dice that are rolled.
 */
export function selectTableRows(expression, context={}) {
  if ( !expression || (typeof expression !== "object") ) return expression;
  if ( expression.type === "table" ) {
    const key = evaluateValueExpression(expression.key, context);
    // A key it can't read (a class its creature lacks: a non-ranger's Hunter's Mark) is its `default`, when it has one.
    if ( !key.ok ) return (expression.default === undefined) ? expression
      : selectTableRows(typeof expression.default === "number" ? {type: "constant", value: expression.default} : expression.default, context);
    const chosen = tableRow(expression, key.value);
    if ( chosen === undefined ) return expression;
    return selectTableRows(typeof chosen === "number" ? {type: "constant", value: chosen} : chosen, context);
  }
  const next = {...expression};
  // Dice whose count is worked out (a scale by class level): that many, once it can be.
  if ( (next.type === "dice") && next.number && (typeof next.number === "object") ) {
    const count = evaluateValueExpression(selectTableRows(next.number, context), context);
    if ( count.ok ) next.number = Math.max(0, Math.trunc(count.value));
  }
  if ( Array.isArray(next.terms) ) next.terms = next.terms.map(term => selectTableRows(term, context));
  for ( const key of ["value", "left", "right", "minus", "numerator", "denominator", "bonus"] ) {
    if ( next[key] && (typeof next[key] === "object") ) next[key] = selectTableRows(next[key], context);
  }
  // A die's bonus is a number wherever it is rolled.
  if ( (next.type === "dice") && next.bonus && (typeof next.bonus === "object") ) {
    const bonus = evaluateValueExpression(next.bonus, context);
    if ( bonus.ok ) next.bonus = bonus.value;
  }
  return next;
}

/**
 * An expression, or any data holding expressions (a whole ActionDefinition), with each `{type: "context", path}` that
 * `numbers` names (`{"area.ticks": 3}`) written in as a constant, and each dice count it reaches worked out (once nothing
 * else in it waits for resolution: a castLevel or modifier term keeps the count for then) and floored at 0; the same object
 * when nothing is written in. For numbers known only where the expression runs: a lasting area's age (the areas adapter),
 * a summoned spirit's level and its summoner's modifier (withSummonNumbers), a summon's cast level.
 * A lasting area nested inside (`opens`, an area's or a section's `leaves`) has its own age: its triggers keep `area.*`.
 * A Trigger nested inside (an effect's) and a lasting area's triggers answer their own event: they keep `event.*`.
 */
export function fillContextPaths(expression, numbers, parent=null) {
  if ( !expression || (typeof expression !== "object") ) return expression;
  if ( Array.isArray(expression) ) {
    const filled = expression.map(entry => fillContextPaths(entry, numbers));
    return filled.some((entry, index) => entry !== expression[index]) ? filled : expression;
  }
  if ( expression.type === "context" ) {
    // `<path>.*`: what a path under it that is not there counts as (a damage type nobody was dealt: 0).
    const path = [expression.path, String(expression.path).replace(/\.[^.]+$/, ".*")].find(path => Object.hasOwn(numbers, path));
    if ( path ) return {type: "constant", value: numbers[path]};
  }
  let changed = false;
  const without = (...roots) => Object.fromEntries(Object.entries(numbers).filter(([path]) => !roots.some(root => path.startsWith(root))));
  if ( expression.type === "Trigger" ) numbers = without("event.");
  const next = Object.fromEntries(Object.entries(expression).map(([name, value]) => {
    const nested = (name === "triggers") && ["persistence", "leaves"].includes(parent);
    const filled = fillContextPaths(value, nested ? without("area.", "event.") : numbers, name);
    changed ||= (filled !== value);
    return [name, filled];
  }));
  if ( !changed ) return expression;
  if ( (next.type === "dice") && next.number && (typeof next.number === "object") ) {
    const count = evaluateValueExpression(next.number, {});
    if ( count.ok ) next.number = Math.max(0, Math.trunc(count.value));
  }
  return next;
}

/**
 * What a Trigger runs (a whole ActionDefinition) with the numbers of the event it answers written in: each finite number at
 * the top of `event.data` as `event.data.<name>` (`damage`: half the damage dealt). When the creature answering
 * (`tokenId`) is one the event is about, `event.data.damage` is what that creature takes (`relations.<Token id>.damage`),
 * not every target's together; its dealer, caught in its own blast, still reads all it dealt. So with the damage of each
 * type (`event.data.damageByType.<type>`, 0 for one not dealt), its Hit Points across it (`event.data.health.to`) and what
 * the damage dice show (`event.data.dice.*`), which stays unfilled when no face is known; and with any other number of the
 * event at its path (`attackResults.0.margin`, `attackResolution.hits.length`), `relations.{self}.*` being `tokenId`'s, as
 * `reducers.{self}.*` is what its reaction took off the damage.
 */
export function withEventNumbers(definition, event, tokenId=null) {
  if ( !definition || !JSON.stringify(definition).includes("\"event.data.") ) return definition;
  const data = event?.data ?? {};
  const own = (event?.source?.tokenId === tokenId) ? null : data.relations?.[tokenId];
  const told = Number.isFinite(own?.damage) ? {...data, damage: own.damage, damageByType: own.damageByType, dice: own.dice, health: own.health ?? data.health} : data;
  return fillContextPaths(definition, Object.fromEntries([
    ...numbersUnder("event.data", told), ...numbersUnder("event.data.relations.{self}", data.relations?.[tokenId]),
    ...numbersUnder("event.data.reducers.{self}", data.reducers?.[tokenId]),
    ...(told.damageByType ? [["event.data.damageByType.*", 0]] : [])]));
}

/** Each number in nested plain data, as `[path, number]`, a list's `length` too. */
function numbersUnder(path, value) {
  if ( Number.isFinite(value) ) return [[path, value]];
  if ( !value || (typeof value !== "object") ) return [];
  return [...(Array.isArray(value) ? [[`${path}.length`, value.length]] : []),
    ...Object.entries(value).flatMap(([name, entry]) => numbersUnder(`${path}.${name}`, entry))];
}

export function evaluateValueExpressionNumber(expression, context={}, fallback=0) {
  const result = evaluateValueExpression(expression, context);
  return result.ok ? result.value : fallback;
}

/* -------------------------------------------- */

/**
 * A step table: the row with the highest threshold at or below `key` (e.g. class level), so
 * `{key: {type: "class-level", class: "rogue"}, rows: {1: 1, 3: 2, 5: 3}}` is 2 at level 4.
 * Below every threshold, or with a key it can't read (a class its creature lacks), the table yields `default`, or fails
 * when none is given.
 */
function evaluateTable(expression, context) {
  const key = evaluateValueExpression(expression.key, context);
  if ( !key.ok ) return (expression.default === undefined) ? key : evaluateValueExpression(expression.default, context);
  const chosen = tableRow(expression, key.value);
  return (chosen === undefined) ? fail(VALUE_EXPRESSION_CODES.INVALID_EXPRESSION, `No table row at or below ${key.value}.`)
    : evaluateValueExpression(chosen, context);
}

/** A table's row with the highest threshold at or below `key`, else its `default`; undefined without either. */
function tableRow({rows, default: fallback}, key) {
  const row = Object.keys(rows ?? {}).map(Number).filter(threshold => threshold <= key).sort((a, b) => b - a)[0];
  return (row === undefined) ? fallback : rows[row];
}

function evaluateTerms(terms, context, reducer) {
  const values = [];
  for ( const term of terms ) {
    const result = evaluateValueExpression(term, context);
    if ( !result.ok ) return result;
    values.push(result.value);
  }
  return ok(values.length ? reducer(values) : 0);
}

function evaluateConstant(value) {
  const number = finiteNumber(value);
  return number == null
    ? fail(VALUE_EXPRESSION_CODES.INVALID_EXPRESSION, `Constant ValueExpression must be numeric: ${value}`)
    : ok(number);
}

function evaluateSubtraction(expression, context) {
  if ( Array.isArray(expression.terms) ) {
    return evaluateTerms(expression.terms, context, values => values.reduce((difference, value) => difference - value));
  }

  const left = evaluateValueExpression(expression.left ?? expression.value ?? 0, context);
  if ( !left.ok ) return left;
  const right = evaluateValueExpression(expression.right ?? expression.minus ?? 0, context);
  if ( !right.ok ) return right;
  return ok(left.value - right.value);
}

function evaluateDivision(expression, context) {
  const numerator = evaluateValueExpression(expression.numerator ?? expression.left, context);
  if ( !numerator.ok ) return numerator;
  const denominator = evaluateValueExpression(expression.denominator ?? expression.right, context);
  if ( !denominator.ok ) return denominator;
  if ( denominator.value === 0 ) return fail(VALUE_EXPRESSION_CODES.DIVIDE_BY_ZERO, "Cannot divide by zero.");
  const value = numerator.value / denominator.value;
  return ok(roundValue(value, expression.round));
}

function evaluateContextPath(path, context) {
  const value = resolvePath(context, path);
  if ( !Number.isFinite(value) ) {
    return fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, `No numeric context value at path: ${path}`);
  }
  return ok(value);
}

function evaluateAbilityScore(expression, context) {
  const ability = expression.ability ?? expression.key ?? expression.slug;
  const score = resolveAbilityScore(ability, context);
  if ( score == null ) warnUnknownAbility(ability, actorRoots(context).map(root => root.abilities).find(Boolean));
  return score == null
    ? fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, `No ability score found for ability: ${ability}`)
    : ok(score);
}

function evaluateAbilityModifier(expression, context) {
  const score = evaluateAbilityScore(expression, context);
  return score.ok ? ok(abilityModifier(score.value)) : score;
}

function evaluateProficiencyBonus(context) {
  const explicit = firstNumeric([
    context.proficiencyBonus,
    context.actor?.proficiencyBonus,
    context.actor?.system?.proficiencyBonus,
    context.actor?.system?.attributes?.proficiency,
    context.actor?.system?.attributes?.prof,
    context.actorSystem?.proficiencyBonus,
    context.actorSystem?.attributes?.proficiency,
    context.actorSystem?.attributes?.prof
  ]);
  if ( explicit != null ) return ok(explicit);

  const level = resolveCharacterLevel(context);
  return level == null
    ? fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, "No proficiency bonus or character level found.")
    : ok(2 + Math.floor((Math.max(level, 1) - 1) / 4));
}

function evaluateCharacterLevel(context) {
  const level = resolveCharacterLevel(context);
  return level == null
    ? fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, "No character level found.")
    : ok(level);
}

function evaluateClassLevel(expression, context) {
  const classKey = expression.class ?? expression.classId ?? expression.key ?? expression.slug ?? expression.name;
  const level = resolveClassLevel(classKey, context);
  return level == null
    ? fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, `No class level found for class: ${classKey}`)
    : ok(level);
}

function evaluateSpellcastingModifier(expression, context) {
  // A class's own spellcasting ability, when the expression names the class (multiclass casters).
  if ( expression.class ) {
    const classes = context.actor?.system?.classes ?? context.actorSystem?.classes ?? [];
    const record = Array.isArray(classes) ? classes.find(entry => [entry.id, entry.name].includes(expression.class)) : null;
    if ( record?.spellcasting?.ability ) return evaluateAbilityModifier({type: "ability-modifier", ability: record.spellcasting.ability}, context);
  }
  const explicit = firstNumeric([
    context.spellcastingModifier,
    context.actor?.spellcastingModifier,
    context.actor?.system?.spellcasting?.modifier,
    context.actorSystem?.spellcasting?.modifier
  ]);
  if ( explicit != null ) return ok(explicit);

  // A source snapshot has no prepared `spellcasting`: the spellcasting class (its original, else the first) names it, else
  // an NPC's own `details.spellcastingAbility`.
  const classes = context.actor?.system?.classes ?? context.actorSystem?.classes;
  const ability = expression.ability
    ?? context.spellcastingAbility
    ?? context.actor?.system?.spellcasting?.ability
    ?? context.actorSystem?.spellcasting?.ability
    ?? (Array.isArray(classes) ? deriveClassData(classes).spellcasting.ability : null)
    ?? (context.actor?.system?.details?.spellcastingAbility || context.actorSystem?.details?.spellcastingAbility);
  return ability
    ? evaluateAbilityModifier({type: "ability-modifier", ability}, context)
    : fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, "No spellcasting modifier or spellcasting ability found.");
}

/** Ability keys already reported as naming none of a creature's abilities: each is told once. */
const UNKNOWN_ABILITIES = new Set();

/**
 * Warn, once per key, when an ability key names none of the creature's `abilities` (a hand-edited dnd5e "wis" where
 * WildPath has "wits"): a spell save DC, an attack bonus or a check that needed it otherwise only comes out without it.
 * Stored data is not validated or changed: a choices field could reject documents that already hold such a key.
 */
export function warnUnknownAbility(ability, abilities) {
  if ( !ability || !abilities || (typeof abilities !== "object") || Object.hasOwn(abilities, ability)
    || UNKNOWN_ABILITIES.has(ability) ) return;
  UNKNOWN_ABILITIES.add(ability);
  console.warn(`Wild Path | Ability "${ability}" is not one of the creature's abilities (${Object.keys(abilities).join(", ")}),`
    + " so a spell save DC, attack or check that uses it cannot count its modifier.");
}

function evaluateResource(expression, context, kind) {
  const resourceId = expression.resource ?? expression.resourceId ?? expression.id ?? expression.key;
  const resource = resolveResource(resourceId, context);
  if ( !resource ) return fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, `No resource found: ${resourceId}`);

  const value = kind === "current"
    ? firstNumeric([resource.current, resource.value])
    : firstNumeric([resource.max, resource.maximum]);
  return value == null
    ? fail(VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH, `No ${kind} value found for resource: ${resourceId}`)
    : ok(value);
}

function evaluateDiceExpression(expression, context) {
  const explicitTotal = firstNumeric([expression.total, expression.rolled, expression.roll]);
  if ( explicitTotal != null ) return ok(explicitTotal);

  const counted = expression.number ?? expression.count ?? 1;
  const count = (counted && (typeof counted === "object")) ? evaluateValueExpression(counted, context) : null;
  if ( count && !count.ok ) return count;
  const number = count ? Math.trunc(count.value) : finiteNumber(counted);
  const faces = finiteNumber(expression.faces ?? expression.sides);
  if ( number == null || faces == null || number < 0 || faces <= 0 ) {
    return fail(VALUE_EXPRESSION_CODES.INVALID_EXPRESSION, "Dice ValueExpression requires non-negative dice count and positive faces.");
  }

  const bonus = evaluateValueExpression(expression.bonus ?? 0, context);
  if ( !bonus.ok ) return bonus;

  if ( expression.evaluation === "average" || expression.mode === "average" || context.diceMode === "average" || context.dicePolicy === "average" ) {
    return ok((number * (faces + 1)) / 2 + bonus.value);
  }

  return fail(
    VALUE_EXPRESSION_CODES.INVALID_EXPRESSION,
    "Dice ValueExpression requires a numeric total or average evaluation mode."
  );
}

function resolveAbilityScore(ability, context) {
  if ( !ability ) return null;
  const roots = actorRoots(context);
  for ( const root of roots ) {
    const abilityData = root?.abilities?.[ability];
    const value = typeof abilityData === "object" && abilityData !== null
      ? firstNumeric([abilityData.value, abilityData.score])
      : finiteNumber(abilityData);
    if ( value != null ) return value;
  }
  return null;
}

function resolveCharacterLevel(context) {
  const explicit = firstNumeric([context.characterLevel, context.level, context.actor?.level]);
  if ( explicit != null ) return explicit;

  // A character's class records (the data model's list) sum to its level, as its prepared data derives it. The
  // authority reads a source snapshot, whose stored `details.level` may be a value the classes replaced.
  const classes = context.actor?.system?.classes ?? context.actorSystem?.classes ?? context.classLevels;
  const classTotal = sumClassLevels(classes);
  if ( Array.isArray(classes) && (classTotal > 0) ) return classTotal;
  const stored = firstNumeric([
    context.actor?.system?.details?.level,
    context.actor?.system?.level,
    context.actorSystem?.details?.level,
    context.actorSystem?.level
  ]);
  if ( stored != null ) return stored;
  if ( classTotal > 0 ) return classTotal;
  // A creature without a level uses its threat (Challenge Rating), a fraction as 1: a monster's cantrip dice.
  const threat = firstNumeric([context.actor?.system?.details?.threat, context.actorSystem?.details?.threat]);
  return threat == null ? null : Math.max(Math.floor(threat), 1);
}

/**
 * The source identifiers of its creature's Items that count: active (gear: equipped) and attuned when they need it, and one an
 * Item brought (`grantedBy`) only while that Item does. `attuned`: instead those it is attuned to, equipped or not;
 * "any": those that are active, attuned or not (a ring that works on whoever wears it). One whose Items were chosen
 * (grantItems' `flags.wildpath.grantChoice`) counts as `<identifier>:<choice>` too, for a rule that follows the choice
 * (the Resistance of a druid's current land).
 */
export function activeIdentifiers(context, {attuned=false}={}) {
  const items = [...(context.actor?.items ?? [])];
  const counts = item => (attuned === true) ? (item?.system?.attunement === "attuned")
    : ((item?.system?.active !== false) && ((attuned === "any") || (item?.system?.attunement !== "required")));
  const granter = item => (item?.flags?.wildpath?.grantedBy ? items.find(other => other?.id === item.flags.wildpath.grantedBy) : null);
  return new Set(items.filter(item => counts(item) && ((attuned === true) || !granter(item) || counts(granter(item))))
    .flatMap(({flags: {wildpath: {source, grantChoice}={}}={}}) => (source?.identifier
      ? [source.identifier, ...Object.values(grantChoice ?? {}).map(choice => `${source.identifier}:${choice}`)] : [])));
}

/**
 * `{type: "item-count", items: ["ember-ring", "ember-cloak"], attuned?: true | "any"}`: how many of the listed Items (by source
 * identifier) its creature has active, or is attuned to (activeIdentifiers). Two copies of one Item count once.
 */
function evaluateItemCount({type: _type, items, attuned, ...other}, context) {
  if ( !Array.isArray(items) || !items.length || !items.every(item => (typeof item === "string") && item)
    || ![undefined, true, "any"].includes(attuned) || Object.keys(other).length ) {
    return fail(VALUE_EXPRESSION_CODES.INVALID_EXPRESSION, "An item-count is {items: a list of identifiers, attuned?: true or \"any\"}.");
  }
  const held = activeIdentifiers(context, {attuned});
  return ok([...new Set(items)].filter(item => held.has(item)).length);
}

/** Whose side a counted creature is on, as its counter sees it; unsaid is any. */
export const COUNTED_SIDES = Object.freeze(["enemies", "allies"]);

/**
 * How many other creatures fit `filter` (the `creature-count` value and the `creatureCount` predicate): `{within?: feet, side?,
 * creatureType?, status?, around?: "target"}`, counted on the Scene (WildPathActor#countCreatures) around its creature or, in an
 * attack's rules, around the creature attacked, which then doesn't count either. `reason`: why the filter is none; `count`:
 * null where nothing can be counted (no creature, no target, data being prepared).
 * @returns {{reason?: string, count?: number|null}}
 */
export function creaturesCounted(filter, context={}) {
  const {within, side, creatureType, status, around, ...other} = filter;
  const text = value => (value === undefined) || ((typeof value === "string") && Boolean(value.trim()));
  if ( Object.keys(other).length || !((within === undefined) || ((typeof within === "number") && (within > 0) && Number.isFinite(within)))
    || !((side === undefined) || COUNTED_SIDES.includes(side)) || !text(creatureType) || !text(status) || !((around === undefined) || (around === "target")) ) {
    return {reason: `takes within (feet), side (${COUNTED_SIDES.join(" or ")}), creatureType, status and around ("target").`};
  }
  const centre = around ? relatedCreature(around, context) : context.actor;
  return {count: (centre && context.actor?.countCreatures?.({within, side, creatureType, status}, centre)) ?? null};
}

/** Whether a value in `expression` is a path, or a creature of an attack, that `context` does not know. */
export function readsUnknownPath(expression, context) {
  if ( Array.isArray(expression) ) return expression.some(entry => readsUnknownPath(entry, context));
  if ( !expression || (typeof expression !== "object") ) return false;
  if ( expression.type === "context" ) return !Number.isFinite(resolvePath(context, expression.path));
  if ( expression.type === "related" ) return !relatedCreature(expression.creature, context);
  if ( expression.around ) return !relatedCreature(expression.around, context);
  return Object.values(expression).some(entry => readsUnknownPath(entry, context));
}

const COUNTS = /"(?:item-count|creature-count|party-size|creature-size)"/;

/**
 * `data` (an Action, a damage expression) with each count in it (`item-count`, `creature-count`, `party-size`, and `creature-size`) written in as its
 * number now: what resolves it later reads a snapshot of its creature's data, which has no Items and no Scene. Rules it gives
 * (`ruleElements`) keep theirs, counted on the creature that has them, and so does a related creature's value, but for one
 * that counts creatures and can be read here. A count around a target waits where no attack names one (`related.target`).
 */
export function withCounts(data, context) {
  if ( !data || !COUNTS.test(JSON.stringify(data)) ) return data;
  const counted = value => {
    if ( Array.isArray(value) ) return value.map(counted);
    if ( !value || (typeof value !== "object") ) return value;
    if ( ["item-count", "creature-count", "party-size", "creature-size"].includes(value.type)
      || ((value.type === "related") && /"(?:creature-count|party-size|creature-size)"/.test(JSON.stringify(value))) ) {
      const count = evaluateValueExpression(value, context);
      if ( count.ok ) return {type: "constant", value: count.value};
    }
    if ( value.type === "related" ) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, (key === "ruleElements") ? entry : counted(entry)]));
  };
  return counted(data);
}

function resolveClassLevel(classKey, context) {
  const sources = [
    context.classLevels,
    context.actor?.system?.classes,
    context.actorSystem?.classes
  ];
  for ( const source of sources ) {
    const level = classLevelFromSource(source, classKey);
    if ( level != null ) return level;
  }
  return null;
}

function classLevelFromSource(source, classKey) {
  if ( !source ) return null;
  if ( Array.isArray(source) ) {
    const found = source.find(entry => !classKey || [entry.id, entry.slug, entry.key, entry.name].includes(classKey));
    return found ? firstNumeric([found.level, found.levels, found.value]) : null;
  }

  if ( classKey && source[classKey] != null ) {
    const entry = source[classKey];
    return typeof entry === "object" && entry !== null
      ? firstNumeric([entry.level, entry.levels, entry.value])
      : finiteNumber(entry);
  }

  return null;
}

function sumClassLevels(source) {
  if ( !source ) return 0;
  const entries = Array.isArray(source) ? source : Object.values(source);
  return entries.reduce((sum, entry) => {
    const value = typeof entry === "object" && entry !== null
      ? firstNumeric([entry.level, entry.levels, entry.value])
      : finiteNumber(entry);
    return sum + (value ?? 0);
  }, 0);
}

function resolveResource(resourceId, context) {
  if ( !resourceId ) return null;
  const resources = [
    context.resources,
    context.actor?.system?.resources,
    context.actorSystem?.resources
  ];
  for ( const source of resources ) {
    const resource = source?.[resourceId];
    if ( resource ) return resource;
  }

  const pools = [
    context.pools,
    context.actor?.system?.pools,
    context.actorSystem?.pools
  ];
  for ( const source of pools ) {
    const resource = Array.isArray(source)
      ? source.find(pool => pool.id === resourceId || pool.key === resourceId)
      : source?.[resourceId];
    if ( resource ) return resource;
  }
  return null;
}

function actorRoots(context) {
  return [
    context.actor,
    context.actor?.system,
    context.actorSystem,
    context.source?.actor,
    context.source?.actor?.system
  ].filter(Boolean);
}

function abilityModifier(score) {
  return Math.floor((score - 10) / 2);
}

function roundValue(value, mode) {
  switch ( mode ) {
    case "floor": return Math.floor(value);
    case "ceil": return Math.ceil(value);
    case "round": return Math.round(value);
    default: return value;
  }
}

function firstNumeric(values) {
  for ( const value of values ) {
    const number = finiteNumber(value);
    if ( number != null ) return number;
  }
  return null;
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function ok(value) {
  return {ok: true, code: VALUE_EXPRESSION_CODES.OK, value};
}

function fail(code, reason) {
  return {ok: false, code, value: 0, reason};
}
