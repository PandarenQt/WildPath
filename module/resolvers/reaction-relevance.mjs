import {AUTOMATION_EVENT_PHASES, AUTOMATION_EVENT_TYPES} from "../helpers/automation-events.mjs";
import {evaluatePredicate} from "../helpers/predicates.mjs";
import {evaluateValueExpression, selectTableRows} from "../helpers/value-expressions.mjs";
import {normalizeArray} from "../helpers/values.mjs";
import {resolveAttackAgainstDefense} from "./attack-resolver.mjs";

/**
 * Whether a reaction could change what it answers: the test of the policy "When it matters" (Baldur's Gate 3's
 * `Is*InterruptInteresting`). It reads the reaction's own Action and the event, and says no only when it is certain that
 * nothing would change: every part of the Action is one listed here, and none of them can. A part it doesn't know, or one
 * worth having by itself (damage, a condition, a move), is always worth asking about.
 */

/** Parts of an Action that do nothing by themselves. */
const INERT_ACTION = new Set(["schemaVersion", "id", "uuid", "slug", "name", "label", "description", "img", "icon", "type", "category",
  "tags", "costs", "range", "targeting", "targetChoice", "metadata", "source", "origin", "effects", "rider", "configuration", "uses"]);
/** Parts of an effect that do nothing beside its rules. */
const INERT_EFFECT = new Set(["schemaVersion", "id", "type", "name", "label", "description", "img", "icon", "duration", "endsWhen", "ruleElements",
  "levels", "source", "origin"]);
const INERT_MODIFIER = new Set(["domain", "domains", "modifierType", "value", "label"]);
const RIDER_PARTS = new Set(["attackPenalty", "damagePenalty", "reduceDamage", "protects"]);

// A checked definition carries every part, empty when it has none (`controllerCosts: {allOf: []}`).
const filled = value => (typeof value === "object") ? Object.values(value ?? {}).some(filled) : ((value != null) && (value !== false));
const onlyKeys = (object, known) => Object.entries(object ?? {}).every(([key, value]) => known.has(key) || !filled(value));

/** Values that are 0, not unknown, where the creature they read isn't at hand, as here. */
const ZERO_WHEN_UNREAD = new Set(["controller-proficiency-bonus", "item-count", "item-stage"]);

/** Whether all `expression` reads can be read here: a table whose key can't be is its `default`, which may be too little. */
function readable(expression, context) {
  if ( !expression || (typeof expression !== "object") ) return true;
  if ( ZERO_WHEN_UNREAD.has(expression.type) ) return false;
  if ( (expression.type === "table") && !evaluateValueExpression(expression.key, context).ok ) return false;
  return Object.values(expression).every(part => readable(part, context));
}

/**
 * The most `expression` can come to, its dice at their highest; null when that can't be worked out. Dice may stand only
 * where a higher die means a higher result.
 */
function largestValue(expression, context) {
  let known = readable(expression, context);
  const highest = node => {
    if ( !node || (typeof node !== "object") ) return node;
    if ( node.type === "dice" ) {
      const [number, faces] = [node.number ?? node.count ?? 1, node.faces ?? node.sides].map(Number);
      if ( !Number.isFinite(number) || !Number.isFinite(faces) ) known = false;
      return {type: "add", terms: [number * faces, highest(node.bonus ?? 0)]};
    }
    // Dice times a number below 0 are most at their lowest.
    if ( (node.type === "multiply") && JSON.stringify(node).includes('"dice"')
      && normalizeArray(node.terms).some(term => evaluateValueExpression(term, context).value < 0) ) known = false;
    if ( Array.isArray(node.terms) && ["add", "multiply", "min", "max"].includes(node.type) ) return {...node, terms: node.terms.map(highest)};
    if ( ["floor", "ceil"].includes(node.type) ) return {...node, value: highest(node.value)};
    if ( JSON.stringify(node).includes('"dice"') ) known = false;
    return node;
  };
  const result = evaluateValueExpression(highest(selectTableRows(expression, context)), context);
  return (known && result.ok && Number.isFinite(result.value)) ? result.value : null;
}

/** The largest of what each payable cast level (`castLevels`; none for no choice of slot) makes of it. */
function largestOf(amountAt, {actorSystem, castLevels}) {
  const amounts = (castLevels.length ? castLevels : [undefined]).map(castLevel => amountAt({actorSystem, ...(castLevel ? {castLevel} : {})}));
  return amounts.includes(null) ? null : Math.max(0, ...amounts);
}

/** The most a rider's amount can come to (`{dice, bonus?, multiply?}`, or a number), as the pipeline's riderRoll works it out. */
function largestRider(spec, options) {
  if ( Number.isFinite(spec) ) return Math.max(spec, 0);
  if ( !spec?.dice ) return null;
  return largestOf(context => {
    const [dice, bonus, multiply] = [spec.dice, spec.bonus ?? 0, spec.multiply ?? 1].map(part => largestValue(part, context));
    return [dice, bonus, multiply].includes(null) ? null : Math.floor((dice + bonus) * multiply);
  }, options);
}

/** Whether a hit would come out otherwise with this much on its target's defense or off its roll. */
function hitChanges(hit, policy, {defense=0, penalty=0}) {
  const judge = (raised, lowered) => resolveAttackAgainstDefense({policy, roll: {...hit.roll, total: hit.roll?.total - lowered},
    defense: {...hit.defense, value: hit.defense?.value + raised}});
  const [now, then] = [judge(0, 0), judge(defense, penalty)];
  return !now.ok || !then.ok || (now.outcome !== then.outcome);
}

/** The damage of `types` (none: any) coming to a creature: after its own defenses when they are known; null when not told. */
function damageComing(event, tokenId, types=[]) {
  const {takes, damageByType} = event.data?.relations?.[tokenId] ?? {};
  const byType = takes ?? damageByType;
  if ( !byType ) return null;
  return Object.entries(byType).filter(([type]) => !types.length || types.includes(type)).reduce((sum, [, amount]) => sum + (Number(amount) || 0), 0);
}

/** The defense bonus and the resistances an Action's effects give, or null when they do anything else. */
function defensesGiven(definition, event, options) {
  const given = {defense: 0, resists: []};
  for ( const effect of normalizeArray(definition.effects) ) {
    if ( !onlyKeys(effect, INERT_EFFECT) || ((effect.type ?? "effect") !== "effect") ) return null;
    for ( const {type, data={}} of normalizeArray(effect.ruleElements) ) {
      // What it bars later doesn't count, unless the very Action it answers is one of those. The event tells that Action's
      // tags; a rule that reads more (its cast level) may bar it.
      if ( (type === "Unaffected") && data.actions && !JSON.stringify(data.actions).includes('"path"') && !evaluatePredicate(data.actions, {event, tags: event.tags ?? []}).ok ) continue;
      if ( type === "GrantResistance" ) {
        given.resists.push(normalizeArray(data.damageTypes));
        continue;
      }
      const domains = [data.domains ?? data.domain ?? []].flat();
      if ( (type !== "Modifier") || !domains.length || !domains.every(domain => String(domain).startsWith("defense."))
        || !onlyKeys(data, INERT_MODIFIER) ) return null;
      // Its effect reads the ability as its creature's gear and features make it, which `actorSystem` doesn't hold.
      if ( /"(ability|spellcasting)-?(modifier|score)"/i.test(JSON.stringify(data.value ?? null)) ) return null;
      const value = largestOf(context => largestValue((typeof data.value === "string") ? {type: data.value} : data.value, context), options);
      if ( value === null ) return null;
      given.defense += value;
    }
  }
  return given;
}

/**
 * Whether the reaction `definition` could change the `event` it answers. `reactorId`: its creature's Token. `helpedId`: the
 * creature it acts on, null when it is picked later. `actorSystem`: its creature's numbers. `castLevels`: every level it
 * can be cast at.
 */
export function reactionMatters(definition, event, {reactorId=null, helpedId=null, actorSystem=null, castLevels=[]}={}) {
  if ( !definition || !event ) return true;
  const rider = definition.rider ?? {};
  const options = {actorSystem, castLevels};
  if ( !onlyKeys(definition, INERT_ACTION) || !onlyKeys(rider, RIDER_PARTS)
    || normalizeArray(definition.configuration).some(choice => (choice.type !== "resource") || choice.effects?.length
      || normalizeArray(choice.options).some(option => option?.effects?.length))
    // Another Action it makes counts, but for one only a miss brings: that needs the miss first.
    || normalizeArray(definition.uses).some(use => use?.when !== "missed") ) return true;
  const given = defensesGiven(definition, event, options);
  if ( !given || !(given.defense || given.resists.length || Object.keys(rider).some(key => key !== "protects")) ) return true;
  const data = event.data ?? {};

  if ( event.type === AUTOMATION_EVENT_TYPES.ATTACK_HIT ) {
    if ( given.resists.length || rider.damagePenalty || rider.reduceDamage ) return true;
    const hits = normalizeArray(data.attackResults);
    if ( !hits.length ) return true;
    const helped = hit => !helpedId || (hit.target?.tokenId === helpedId);
    if ( given.defense && !hits.some(helped) ) return true;
    const penalty = rider.attackPenalty ? largestRider(rider.attackPenalty, options) : 0;
    // A penalty lowers one roll: the first hit's (reevaluateParentAfterReaction), which several creatures may share.
    const lowered = hit => hit.targetContext?.instance === hits[0].targetContext?.instance;
    return (penalty === null) || hits.some(hit => hitChanges(hit, data.attackPolicy,
      {defense: helped(hit) ? given.defense : 0, penalty: lowered(hit) ? penalty : 0}));
  }

  if ( event.type === AUTOMATION_EVENT_TYPES.CHECK_SUCCEEDED ) {
    if ( data.settled && !data.keepsTotal ) return false;
    const penalty = largestRider(rider.attackPenalty, options);
    const [total, dc] = [data.total, data.dc?.value ?? data.dc].map(value => ((value == null) ? NaN : Number(value)));
    if ( (penalty === null) || !Number.isFinite(total) || !Number.isFinite(dc) ) return true;
    // Its total may be kept (Hide's, the DC to find it), and a tie in a contest may be either side's or nobody's.
    return (penalty > 0) && Boolean(data.keepsTotal || ((total - penalty) < dc) || (data.contest && ((total - penalty) === dc)));
  }

  if ( (event.type === AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED) && (event.phase === AUTOMATION_EVENT_PHASES.BEFORE) ) {
    // More defense judges a hit again, and this event doesn't say by how much it hit.
    if ( rider.attackPenalty || (given.defense && event.tags?.includes("hit")) ) return true;
    const coming = (tokenId, types) => damageComing(event, tokenId, types) !== 0;
    if ( given.resists.some(types => coming(helpedId, types)) ) return true;
    const targets = normalizeArray(event.targets).map(target => target?.tokenId);
    if ( rider.damagePenalty && targets.some(tokenId => coming(tokenId, [])) ) return true;
    return Boolean(rider.reduceDamage) && coming((rider.protects === "target") ? targets[0] : reactorId, normalizeArray(rider.reduceDamage.types));
  }
  return true;
}

/**
 * Of reactions that each change nothing alone (`entries`: `{definition, reactorId, ...}` as reactionMatters takes them),
 * those to ask about because together they could: 2 less on the roll and 5 more AC against a hit by 6. One of each creature
 * counts, its largest. Only the ones taking dice off are asked first when there are any: once rolled, whether the rest is
 * enough is known, so nobody pays for a bonus that was never going to do.
 */
export function reactionsMatterTogether(entries, event) {
  const counted = [];
  for ( const entry of entries ) {
    const {definition, helpedId=null, actorSystem=null, castLevels=[]} = entry;
    const options = {actorSystem, castLevels};
    const penalty = definition?.rider?.attackPenalty ? largestRider(definition.rider.attackPenalty, options) : 0;
    const defense = (event?.type === AUTOMATION_EVENT_TYPES.ATTACK_HIT) ? (defensesGiven(definition ?? {}, event, options)?.defense ?? 0) : 0;
    if ( (penalty + defense) > 0 ) counted.push({entry, helpedId, penalty, defense});
  }
  counted.sort((a, b) => (b.penalty + b.defense) - (a.penalty + a.defense));
  const used = [];
  let changed = event;
  for ( const {entry, helpedId, penalty, defense} of counted ) {
    if ( used.some(other => other.entry.reactorId === entry.reactorId) ) continue;
    used.push({entry, penalty});
    if ( (used.length > 1) && reactionMatters(entry.definition, changed, entry) ) {
      const rolled = used.filter(other => other.penalty);
      return (rolled.length ? rolled : used).map(other => other.entry);
    }
    changed = withChange(changed, {helpedId, penalty, defense});
  }
  return [];
}

/** The event with that much more on the helped creature's defense and that much off the roll the pipeline lowers. */
function withChange(event, {helpedId, penalty, defense}) {
  const {attackResults, total} = event.data ?? {};
  if ( event.type === AUTOMATION_EVENT_TYPES.CHECK_SUCCEEDED ) return {...event, data: {...event.data, total: total - penalty}};
  if ( event.type !== AUTOMATION_EVENT_TYPES.ATTACK_HIT ) return event;
  return {...event, data: {...event.data, attackResults: normalizeArray(attackResults).map((hit, index, hits) => ({...hit,
    roll: {...hit.roll, total: hit.roll?.total - ((hit.targetContext?.instance === hits[0].targetContext?.instance) ? penalty : 0)},
    defense: {...hit.defense, value: hit.defense?.value + ((!helpedId || (hit.target?.tokenId === helpedId)) ? defense : 0)}}))}};
}
