/**
 * The Trigger row (homebrew-content-builder.md, "The Trigger row"): one `Trigger` RuleElement read like a tabletop rule:
 * when it happens, only if, ask first or always, once a turn, what it costs, who it acts on, and what it does.
 *
 * Its timing (when, if, ask, once, who) is rebuilt whole when one of its fields changes, so it is editable only while the
 * row understands all of it (`headReadOnly` otherwise). What it does is the Trigger's inline `data.action`, read and
 * written by the Action Builder (action-builder.mts) as an overlay, so whatever the row does not show survives. A reaction
 * without one uses its Action Item itself (`own`).
 *
 * A moment is offered only when the engine raises it to the Trigger's own creature: reactions by the reaction provider,
 * the rest by the automation dispatcher (rule-elements.md, "Reaction triggers" and "Automatic triggers").
 */
import {builderGaps, builderToDefinition, definitionToBuilder} from "./action-builder.mjs";
import {clone, loose, nextRowId} from "./builder-rows.mjs";
import type {RuleError, RuleOptions} from "./rule-builder.mjs";

type Data = Record<string, any>;
interface Moment {event: string; kind: "reaction" | "automation"; who: readonly string[]; match?: Data;
  /** An attack's moment: its attack kind can be chosen. */ attack?: boolean; critical?: boolean;
  /** Its creature's own attack: "only with this" (THIS_ITEM) can narrow it. */ mine?: boolean;
  types?: boolean; rest?: string; every?: boolean; pool?: boolean;
  /** A round's start or end: which rounds (`rounds`), and the clock passing an hour (`at`). */ rounds?: boolean; at?: boolean;
  /** Its event tells the damage: the path of the number a "damage of at least" compares (withEventNumbers' too). */ damage?: string;
  /** The event facts (`event.data`) its predicate always asks, which tell it from the other moments of that event. */ fixed?: Data}

const AROUND = ["owner", "others", "enemies"] as const;
const MINE = {phase: "interrupt", sourceTokenId: "{self}"};
const AT_ME = {phase: "interrupt", targetTokenId: "{self}"};
const DAMAGE = "event.data.damage";

/** The moments a Trigger row offers, in order. `who`: who its Action can act on then, the first its default. */
export const TRIGGER_MOMENTS: Readonly<Record<string, Moment>> = Object.freeze({
  hit: {event: "attack.hit", kind: "reaction", match: MINE, attack: true, mine: true, who: ["target", "owner"]},
  critical: {event: "attack.hit", kind: "reaction", match: MINE, attack: true, critical: true, mine: true, who: ["target", "owner"]},
  struck: {event: "attack.hit", kind: "reaction", match: AT_ME, attack: true, who: ["attacker", "owner"]},
  // Any damage of its own, an attack's or a save's: its Action's tags narrow it, as for `drops`.
  dealt: {event: "damage.applied", kind: "reaction", match: {...MINE}, attack: true, damage: DAMAGE, who: ["target", "owner"]},
  // One of several creatures the damage reaches: its own share, not the first one's.
  damagedBy: {event: "damage.applied", kind: "reaction", match: {...AT_ME, notSourceTokenId: "{self}"}, damage: "event.data.relations.{self}.damage",
    who: ["attacker", "owner"]},
  damaged: {event: "damage.taken", kind: "automation", types: true, damage: DAMAGE, who: AROUND},
  // The damage that brings it to half its Hit Points or fewer.
  bloodied: {event: "damage.subjected", kind: "automation", fixed: {becameBloodied: true}, who: AROUND},
  // Hit Points it got back, whoever healed it; never Temporary Hit Points.
  healed: {event: "healing.received", kind: "automation", match: {}, who: AROUND},
  // Another creature's Action that had it as a target; its tags narrow it, "spell" being any spell here too.
  reached: {event: "action.received", kind: "automation", match: {}, attack: true, fixed: {self: false}, who: AROUND},
  turnStart: {event: "turn.started", kind: "automation", who: AROUND},
  turnEnd: {event: "turn.ended", kind: "automation", who: AROUND},
  roundStart: {event: "round.started", kind: "automation", rounds: true, who: AROUND},
  roundEnd: {event: "round.ended", kind: "automation", rounds: true, who: AROUND},
  initiative: {event: "initiative.rolled", kind: "automation", who: AROUND},
  shortRest: {event: "rest.completed", kind: "automation", rest: "shortRest", who: AROUND},
  longRest: {event: "rest.completed", kind: "automation", rest: "longRest", who: AROUND},
  anyRest: {event: "rest.completed", kind: "automation", who: AROUND},
  // Whatever took its last Hit Points; `drops` below is another creature's fall by its own hand.
  downed: {event: "creature.downed", kind: "automation", who: AROUND},
  landed: {event: "fall.landed", kind: "automation", who: AROUND},
  dies: {event: "creature.died", kind: "automation", who: ["others", "enemies"]},
  // Its Action's tags narrow it: "spell" is any spell here, not only a spell attack.
  drops: {event: "creature.dropped", kind: "automation", match: {}, attack: true, damage: DAMAGE, who: AROUND},
  // Dropped to 0 Hit Points, or gone; its reason narrows it on the Advanced tab.
  summonEnds: {event: "summon.ended", kind: "automation", match: {}, who: AROUND},
  poolEmpty: {event: "pool.changed", kind: "automation", pool: true, who: AROUND},
  // A d20 test of its own an Action asked for, as it ended (`fixed`: what of the event tells the moment apart).
  saveFailed: {event: "test.resolved", kind: "automation", fixed: {test: "save", success: false}, who: AROUND},
  saveMade: {event: "test.resolved", kind: "automation", fixed: {test: "save", success: true}, who: AROUND},
  checkFailed: {event: "test.resolved", kind: "automation", fixed: {test: "check", success: false}, who: AROUND},
  checkMade: {event: "test.resolved", kind: "automation", fixed: {test: "check", success: true}, who: AROUND},
  natural1: {event: "test.resolved", kind: "automation", fixed: {natural: 1}, who: AROUND},
  natural20: {event: "test.resolved", kind: "automation", fixed: {natural: 20}, who: AROUND},
  doubles: {event: "test.resolved", kind: "automation", fixed: {doubles: true}, who: AROUND},
  deathSaveFailed: {event: "deathSave.resolved", kind: "automation", fixed: {success: false}, who: AROUND},
  deathSaveMade: {event: "deathSave.resolved", kind: "automation", fixed: {success: true}, who: AROUND},
  // Only the gear's own, offered on gear alone (`attuned` on gear that needs it).
  equipped: {event: "gear.equipped", kind: "automation", who: AROUND},
  attuned: {event: "gear.attuned", kind: "automation", who: AROUND},
  // Only an effect's own ending: offered on an effect's rules alone.
  ended: {event: "effect.ended", kind: "automation", who: AROUND},
  every: {event: "time.elapsed", kind: "automation", every: true, who: AROUND},
  hour: {event: "time.elapsed", kind: "automation", at: true, who: AROUND}
});
/** Attack kinds as the attack events' tags (attackKindTags). */
export const ATTACK_KINDS = Object.freeze(["melee", "ranged", "weapon", "spell"]);
export const EVERY_UNITS = Object.freeze(["rounds", "minutes", "hours", "days"]);
/** "While" conditions beside a status that the dispatcher's own context answers; a reaction's knows none of them. */
export const TRIGGER_PLACES: Readonly<Record<string, Data>> = Object.freeze({
  "@inSunlight": {equals: {path: "inSunlight", value: true}},
  "@inBrightLight": {equals: {path: "inBrightLight", value: true}}
});

/** On an attack made with the Trigger's own Item: the reaction provider binds `{item}`. */
const THIS_ITEM = "item:{item}";

const HEAD_FIELDS = ["when", "own", "attack", "withThis", "damageTypes", "damageAtLeast", "pool", "every", "everyUnits", "fromRound", "everyRounds", "hour", "while", "ask", "oncePerTurn", "who", "radius"] as const;
const ROW_SECTIONS = ["costs", "damage", "healing", "effects"] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const listOf = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => String(value ?? "").trim();
const typesOf = (value: unknown) => text(value).split(",").map(type => type.trim().toLowerCase()).filter(Boolean);
const positive = (value: unknown, fallback: number) => (Number(value) > 0 ? Number(value) : fallback);
/** Its "you can" choice (`use`, declining doing nothing), which the dispatcher asks its controller. */
const isAsk = (choice: Data) => (choice?.id === "use") && listOf(choice.effects).some(effect => effect?.type === "decline");

/** A Trigger's timing as row fields, with what of it the row cannot show (`gaps`, data keys); null when it is no moment it knows. */
function readHead(rule: Data) {
  const data: Data = rule.data ?? {};
  const {kind=data.triggerKind ?? "automation", event=data.eventType, match={}, action=null, triggerKind: _kind, eventType: _type, attunement: _attunement, ...rest} = data;
  // A reaction without one is a use of its Action Item (the reaction provider); any other running its Item is Advanced's.
  const own = !action;
  if ( own ? (kind !== "reaction") : (typeof action !== "object") ) return null;
  const gaps = new Set<string>();
  const {tagsAll, tagsAny, phase, ...bound} = match as Data;
  // One tag of any is that tag.
  const tags = [...listOf(tagsAll), ...(listOf(tagsAny).length === 1 ? tagsAny : [])];
  const critical = tags.includes("critical");
  const found = Object.entries(TRIGGER_MOMENTS).find(([, moment]) => (moment.event === event) && (moment.kind === kind)
    && (Boolean(moment.at) === ((event === "time.elapsed") && (rest.at != null)))
    && (Boolean(moment.critical) === (critical && (moment.match === MINE)))
    && (!moment.match?.sourceTokenId || (bound.sourceTokenId === "{self}")) && (!moment.match?.targetTokenId || (bound.targetTokenId === "{self}")));
  // Another creature's turn near it, or a swallowed one's: not its own turn, so no moment here.
  if ( !found || data.around?.on ) return null;
  let [when, moment] = found;

  if ( phase && (phase !== (moment.match?.phase ?? "after")) ) return null;
  const attack = moment.attack ? tags.find(tag => ATTACK_KINDS.includes(tag)) ?? "" : "";
  const withThis = Boolean(moment.mine) && tags.includes(THIS_ITEM);
  if ( tags.some(tag => (tag !== attack) && !(withThis && (tag === THIS_ITEM)) && !(moment.critical && (tag === "critical"))) || (listOf(tagsAny).length > 1)
    || Object.keys(bound).some(key => bound[key] !== moment.match?.[key]) ) gaps.add("match");

  // What it waits for: every part of an `all`, each one the row knows taken out.
  const key = ["triggerPredicate", "eventPredicate", ...(kind === "automation" ? ["predicate"] : [])].find(name => rest[name] != null);
  const written = key ? rest[key] : null;
  if ( key ) delete rest[key];
  let parts: Data[] = !written ? [] : (Array.isArray(written.all) && (Object.keys(written).length === 1)) ? [...written.all] : [written];
  const take = <T,>(read: (part: Data) => T | null | undefined): T | null => {
    for ( const part of parts ) {
      const value = read(part);
      if ( value == null ) continue;
      parts = parts.filter(other => other !== part);
      return value;
    }
    return null;
  };
  let condition = "";
  if ( kind === "reaction" ) condition = text(rest.whileStatus);
  else condition = take(part => ((typeof part?.hasCondition === "string") && (Object.keys(part).length === 1)) ? part.hasCondition
    : Object.keys(TRIGGER_PLACES).find(place => same(TRIGGER_PLACES[place], part))) ?? "";
  if ( moment.event === "rest.completed" ) {
    const rested = take(part => (["shortRest", "longRest"].find(rest => same(part, restIs(rest)))));
    if ( rested ) {
      when = rested;
      moment = TRIGGER_MOMENTS[rested]!;
    } else when = "anyRest";
  }
  if ( moment.fixed ) {
    // Whichever moment of this event its predicate names; one that names none (any test) is Advanced's.
    const named = Object.entries(TRIGGER_MOMENTS).find(([, each]) => (each.event === event) && each.fixed
      && fixedIs(each.fixed).every(fact => parts.some(part => same(part, fact))));
    if ( !named ) return null;
    [when, moment] = named;
    for ( const fact of fixedIs(moment.fixed!) ) take(part => same(part, fact) || null);
  }
  const types = moment.types ? take(part => {
    const each = (Array.isArray(part?.any) ? part.any : [part]).map((entry: Data) => /^event\.data\.damageTaken\.([^.]+)$/
      .exec(String(entry?.equals?.path ?? ""))?.[1] ?? "");
    return (each.length && each.every(Boolean) && same(part, tookTypes(each))) ? each as string[] : null;
  }) : null;
  const least = moment.damage ? take(part => (same(part, damageIs(moment.damage!, part?.atLeast?.value)) ? part.atLeast.value : null)) : null;
  // "Emptied": its pool, now at 0.
  const pool = moment.pool ? take(part => ((part?.equals?.path === "event.data.resourceId") && same(part, poolIs(part.equals.value))) ? part.equals.value : null) : null;
  if ( moment.pool && (!pool || !take(part => same(part, EMPTIED) || null)) ) return null;
  if ( parts.length || (rule.predicate != null) ) gaps.add("predicate");

  const units = text(rest.every?.units);
  if ( moment.every && (!EVERY_UNITS.includes(units) || !(Number(rest.every?.value) > 0)) ) gaps.add("every");
  const {rounds, at} = rest;

  // Who it acts on, as its engine reads it: a reaction's targeting, or the Emanation (`around`) of any other.
  const targeting: Data = action?.targeting ?? {};
  const around: Data | null = rest.around ?? null;
  const onSelf = targeting.type === "self";
  const who = kind === "reaction" ? (onSelf ? "owner" : moment.who[0]!) : (around ? (around.affects ?? "others") : "owner");
  if ( around && ((kind === "reaction") || !moment.who.includes(who) || !(Number(around.radius) > 0)
    || Object.keys(around).some(name => !["radius", "affects"].includes(name))) ) gaps.add("around");
  if ( !around && !moment.who.includes(who) ) gaps.add("around");
  if ( Object.entries(targeting).some(([name, value]) => (value != null) && !((name === "type") ? ["self", "single"].includes(value)
    : (name === "count") ? (value === 1) : (name === "required"))) ) gaps.add("targeting");
  if ( Object.entries(action?.range ?? {}).some(([name, value]) => (value != null) && !((name === "type") && ["self", "special"].includes(String(value)))) ) gaps.add("range");
  if ( action?.targetChoice != null ) gaps.add("targetChoice");

  if ( kind === "reaction" ) for ( const name of ["once", "whileStatus", ...(own ? [] : ["policy"])] ) delete rest[name];
  if ( (kind === "reaction") && (data.once != null) && (data.once !== "turn") ) gaps.add("once");
  if ( (kind === "reaction") && (data.policy != null) && !["ask", "always"].includes(data.policy) ) gaps.add("policy");
  if ( moment.every ) delete rest.every;
  if ( moment.rounds ) delete rest.rounds;
  if ( moment.at ) delete rest.at;
  delete rest.around;
  for ( const name of Object.keys(rest) ) if ( rest[name] != null ) gaps.add(name);

  return {gaps: [...gaps], fields: {when, own, attack, withThis, pool: pool ?? "", damageTypes: (types ?? []).join(", "), damageAtLeast: least ?? "",
    every: moment.every ? Number(data.every?.value) || "" : "", everyUnits: units || "minutes",
    fromRound: rounds?.from ?? "", everyRounds: rounds?.every ?? "", hour: at ?? "", while: condition,
    ask: kind === "reaction" ? (data.policy !== "always") : listOf(action?.configuration).some(isAsk),
    oncePerTurn: (kind === "reaction") && (data.once === "turn"), who, radius: Number(around?.radius) || 10}};
}

const restIs = (rest: string) => ({equals: {path: "event.data.restType", value: rest}});
const damageIs = (path: string, value: unknown) => ({atLeast: {path, value: Number(value)}});
const poolIs = (id: unknown) => ({equals: {path: "event.data.resourceId", value: id}});
const fixedIs = (facts: Data) => Object.entries(facts).map(([name, value]) => ({equals: {path: `event.data.${name}`, value}}));
const EMPTIED = Object.freeze({equals: {path: "event.data.to", value: 0}});
function tookTypes(types: string[]): Data {
  const each = types.map(type => ({equals: {path: `event.data.damageTaken.${type}`, value: true}}));
  return each.length === 1 ? each[0]! : {any: each};
}

/** The row's own sections of its Action, each list with a blank row at its end to add one more. */
function readAction(action: Data, options: RuleOptions) {
  const view = definitionToBuilder(action, {abilities: options.abilities ?? null});
  const {roll} = view;
  const own = (rows: Data[]) => {
    const ids = rows.map(row => row.id);
    return ids.every(Boolean) && (new Set(ids).size === ids.length);
  };
  return {
    label: action.label ?? "",
    magical: view.basics.magical,
    roll: {saveAbility: roll.saveAbility, dc: roll.dc, onSuccess: roll.onSuccess},
    rollReadOnly: !["none", "save"].includes(roll.kind),
    dcReadOnly: view.dcReadOnly,
    costs: [...view.costs.map(({capability, amount}) => ({capability, amount})), {capability: "", amount: 1}],
    costsReadOnly: view.costsReadOnly || view.costOptions,
    damage: [...view.damage, {id: "", formula: "", damageType: ""}],
    healing: [...view.healing, {id: "", formula: "", temporary: false}],
    effects: [...view.effects, {id: "", kind: "", rules: []}],
    // Rows are written back by their ids; without them only Advanced can.
    rowsReadOnly: ![action.damage, action.healing, action.effects].every(rows => own(listOf(rows)))
  };
}

/** The row fields of a stored Trigger beside those every rule row has, or null for one no row can show. */
export function triggerToRow(rule: Data, options: RuleOptions={}): Data | null {
  const head = readHead(rule);
  return head ? {...head.fields, headReadOnly: head.gaps.length > 0, partial: triggerGaps(rule, options).length > 0,
    action: head.fields.own ? null : readAction(rule.data.action, options)} : null;
}

/** What of a Trigger its row cannot show or edit, as data names (`match`, `action.push`); its row must know its moment. */
export function triggerGaps(rule: Data, options: RuleOptions={}): string[] {
  if ( !rule.data.action ) return readHead(rule)?.gaps ?? [];
  const {targeting: _targeting, range: _range, targetChoice: _choice, ...action} = rule.data.action as Data;
  action.configuration = listOf(action.configuration).filter(choice => !isAsk(choice));
  const gaps = new Set([...(readHead(rule)?.gaps ?? []), ...builderGaps(action, {abilities: options.abilities ?? null}).map(gap => `action.${gap}`)]);
  const shown = readAction(rule.data.action, options);
  if ( shown.rollReadOnly ) gaps.add("action.roll");
  if ( shown.costsReadOnly ) gaps.add("action.costs");
  if ( shown.rowsReadOnly ) gaps.add("action.rows");
  // What the Action Builder shows and this shorter row does not.
  for ( const key of ["area", "push", "teleport", "summon", "grantItems", "restores", "targetPools", "rider", "rest"] ) if ( action[key] && (!Array.isArray(action[key]) || action[key].length) ) gaps.add(`action.${key}`);
  if ( action.configuration.length ) gaps.add("action.configuration");
  if ( listOf(action.tags).includes("spell") ) gaps.add("action.tags.spell");
  for ( const effect of listOf(action.effects) ) {
    if ( (effect.levels != null) && (effect.levels !== 1) ) gaps.add("action.effects.levels");
    for ( const key of ["repeatSave", "concentration", "metadata"] ) if ( effect[key] ) gaps.add(`action.effects.${key}`);
  }
  return [...gaps];
}

/** A Trigger's data for the row's timing `fields`, on `action`; `was` its timing before, when it had one. */
function writeHead(fields: Data, action: Data, was: Data | null): Data {
  const moment = TRIGGER_MOMENTS[fields.when] ?? TRIGGER_MOMENTS.hit!;
  const reaction = moment.kind === "reaction";
  const data: Data = {kind: moment.kind, event: moment.event};
  if ( moment.match ) {
    const tags = [...(moment.critical ? ["critical"] : []), ...(ATTACK_KINDS.includes(fields.attack) && moment.attack ? [fields.attack] : []),
      ...(moment.mine && fields.withThis ? [THIS_ITEM] : [])];
    data.match = {...moment.match, ...(tags.length ? {tagsAll: tags} : {})};
  }
  const place = TRIGGER_PLACES[fields.while];
  const least = (moment.damage && (Number(fields.damageAtLeast) > 0)) ? [damageIs(moment.damage, Math.trunc(Number(fields.damageAtLeast)))] : [];
  if ( reaction ) {
    if ( !fields.own ) data.policy = fields.ask ? "ask" : "always";
    if ( fields.oncePerTurn ) data.once = "turn";
    if ( fields.while && !String(fields.while).startsWith("@") ) data.whileStatus = String(fields.while);
    if ( least.length ) data.triggerPredicate = least[0];
  } else {
    const types = moment.types ? typesOf(fields.damageTypes) : [];
    const parts = [...(moment.rest ? [restIs(moment.rest)] : []), ...(moment.fixed ? fixedIs(moment.fixed) : []), ...(types.length ? [tookTypes(types)] : []), ...least,
      ...(moment.pool ? [poolIs(text(fields.pool) || "points"), EMPTIED] : []),
      ...(place ? [clone(place)] : fields.while ? [{hasCondition: String(fields.while)}] : [])];
    if ( parts.length ) data.predicate = parts.length === 1 ? parts[0] : {all: parts};
    if ( moment.every ) data.every = {value: positive(fields.every, 1), units: EVERY_UNITS.includes(fields.everyUnits) ? fields.everyUnits : "minutes"};
    // Each round has none stored, nor has a number left empty.
    const rounds = Object.fromEntries([["from", fields.fromRound], ["every", fields.everyRounds]].map(([key, value]) => [key, Math.trunc(Number(value))])
      .filter(([, value]) => Number(value) > 0));
    if ( moment.rounds && Object.keys(rounds).length ) data.rounds = rounds;
    if ( moment.at ) data.at = Math.min(23, Math.max(0, Math.trunc(Number(fields.hour)) || 0));
  }

  // An Action Item's own reaction: its cost, targets and reaction setting are the Item's.
  if ( reaction && fields.own ) return data;

  // Who it acts on. An Emanation's creatures are given to its Action, which a "self" range or targeting would refuse.
  const who = moment.who.includes(fields.who) ? fields.who : moment.who[0]!;
  const next: Data = {...action};
  if ( !was || was.own || (was.who !== who) || (was.when !== fields.when) ) {
    delete next.range;
    delete next.targeting;
    if ( who === "owner" ) Object.assign(next, {range: {type: "self"}, targeting: {type: "self"}});
    else if ( reaction ) Object.assign(next, {range: {type: "special"}, targeting: {type: "single", required: true, count: 1}});
  }
  if ( !reaction && (who !== "owner") ) data.around = {radius: positive(fields.radius, 10), affects: who};

  const choices = listOf(next.configuration);
  const asks = !reaction && Boolean(fields.ask);
  if ( asks !== choices.some(isAsk) ) {
    next.configuration = [...choices.filter(choice => !isAsk(choice)), ...(asks ? [askChoice()] : [])];
    if ( !next.configuration.length ) delete next.configuration;
  }
  return {...data, action: next};
}

const askChoice = () => ({id: "use", type: "option", label: "WILDPATH.RULES.Trigger.Ask", required: true, defaultValue: "use",
  options: [{id: "use", label: "WILDPATH.RULES.Trigger.Use", value: "use"}, {id: "decline", label: "WILDPATH.STORED.NotNow", value: "decline"}],
  effects: [{type: "decline"}]});

/** A new Trigger's data: each attack its creature hits with deals 1d6 more Fire damage, until the row says otherwise. */
export function defaultTriggerData(id: string, {label=null, condition=""}: {label?: string | null; condition?: string}={}): Data {
  return writeHead({when: "hit", who: "target", while: condition}, defaultAction(id, label), null);
}
const defaultAction = (id: string, label: string | null): Data => ({schemaVersion: 1, id: `action:${id}`, ...(label ? {label} : {}), costs: {allOf: []},
  damage: [{id: "damage-1", expression: {type: "dice", number: 1, faces: 6}, damageType: "fire", provenance: "additional"}]});

/** A rule offering an Action Item as its own reaction when an attack hits its creature, beside `rules`. */
export const ownReactionRule = (rules: Data[]): Data => ({schemaVersion: 1, id: nextRowId(rules, "rule"), type: "Trigger",
  data: writeHead({when: "struck", own: true}, {}, null)});

/** `rules` without the one ownReactionRule adds, if nobody changed it. */
export const withoutOwnReaction = (rules: Data[]): Data[] => {
  const own = JSON.stringify(ownReactionRule([]).data);
  return rules.filter(rule => JSON.stringify(rule.data) !== own);
};

/** Whether an Action Item's own rule uses that Action, or another in its stead, by itself: as a reaction, or as a Trigger that runs it. */
export function runsByItself(rule: Data | null | undefined): boolean {
  const {kind, triggerKind, action, actionId}: Data = rule?.data ?? {};
  return (rule?.type === "Trigger") && (rule.enabled !== false)
    && (((kind ?? triggerKind) === "reaction") || (((kind ?? triggerKind ?? "automation") === "automation") && !action && !actionId));
}

/** Whether a rule offers an Action Item as a reaction, as the reaction provider reads it: its own Item's, or (`actionId`) the Action it names. */
export function offersReaction(rule: Data | null | undefined, actionId: string | null = null): boolean {
  const {kind, triggerKind, action, commonAction, eachAction, reaction}: Data = rule?.data ?? {};
  return (rule?.type === "Trigger") && (rule.enabled !== false) && ((kind ?? triggerKind) === "reaction")
    && !action && !commonAction && !eachAction && ((actionId === null) || (reaction?.actionId === actionId));
}

/** A form's list, by posted index. */
const posted = (rows: unknown, index: number): Data | undefined => (rows as Data | null | undefined)?.[index];

/** `stored` with a submitted Trigger row (of the row `model`) folded in; mistakes in its formulas are added to `errors`. */
export function writeTrigger(stored: Data, row: Data, model: Data, field: string, errors: RuleError[], options: RuleOptions={}): Data {
  const rule: Data = {...stored, data: {...stored.data}};
  const action = model.own ? null : writeAction(stored.data.action, row.action ?? {}, model.action, `${field}.action`, errors, options);
  if ( action && (action !== stored.data.action) ) rule.data.action = action;
  if ( model.headReadOnly || !HEAD_FIELDS.some(key => (row[key] !== undefined) && (loose(row[key]) !== loose(model[key]))) ) return rule;
  const fields = Object.fromEntries(HEAD_FIELDS.map(key => [key, row[key] !== undefined ? row[key] : model[key]]));
  rule.data = writeHead(fields, action ?? defaultAction(String(stored.id), options.label ?? null), model);
  return rule;
}

function writeAction(stored: Data, row: Data, model: Data, field: string, errors: RuleError[], options: RuleOptions): Data {
  const values: Data = {};
  if ( row.magical !== undefined ) values.basics = {magical: row.magical};
  if ( row.roll && !model.rollReadOnly ) values.roll = {...row.roll, ...((row.roll.saveAbility !== undefined)
    ? {kind: row.roll.saveAbility ? "save" : "none"} : {})};
  // The posted rows as the Action Builder's: a cleared row (or the blank one) is left out, a row not posted is kept.
  const places: Record<string, number[]> = {};
  for ( const section of ROW_SECTIONS ) {
    if ( (row[section] === undefined) || (section === "costs" ? model.costsReadOnly : model.rowsReadOnly) ) continue;
    const known: Data[] = model[section];
    const name = {costs: "capability", damage: "formula", healing: "formula", effects: "kind"}[section];
    const rows = known.map((entry, index) => ({entry, index, from: posted(row[section], index)}))
      .filter(({entry, index, from}) => {
        const value = (from?.[name] !== undefined) ? from[name] : entry[name];
        return text(value) || ((index < known.length - 1) && !text(entry[name]));
      });
    places[section] = rows.map(({index}) => index);
    values[section] = rows.map(({entry, index, from}) => ({...(section === "costs" ? entry : {}),
      ...((section === "damage") && !entry.id ? {damageType: "untyped", provenance: "additional"} : {}), ...(from ?? {}),
      ...(section === "costs" ? {} : {id: entry.id || nextRowId(known.slice(0, -1), section === "effects" ? "effect" : section)})}));
  }
  const result = builderToDefinition(values, stored, {abilities: options.abilities ?? null});
  for ( const error of result.errors ) errors.push({...error, field: `${field}.${error.field.replace(/^(\w+)\.(\d+)/,
    (whole, section, index) => (places[section] ? `${section}.${places[section]![Number(index)]}` : whole))}`});
  let next: Data = result.definition;
  if ( result.changed ) {
    next = withSaveOutcomes(next, stored, row.roll?.onSuccess ?? model.roll.onSuccess);
    for ( const key of ["attack", "check", "save"] ) if ( (next[key] === null) && (stored[key] !== null) ) delete next[key];
  }
  if ( (row.label !== undefined) && (text(row.label) !== text(model.label)) ) {
    next = {...next, label: text(row.label)};
    if ( !next.label ) delete next.label;
  }
  return next;
}

/** A save that just appeared, or a new row beside one, counts: damage is halved by it, an effect needs it failed. */
function withSaveOutcomes(next: Data, stored: Data, onSuccess: string): Data {
  if ( !next.save ) return next;
  const list = (key: string, change: (entry: Data) => Data) => (next[key] ? {[key]: listOf(next[key]).map(change)} : {});
  const kept = (key: string) => new Set(stored.save ? listOf(stored[key]).map(entry => entry.id) : []);
  const [damage, effects] = [kept("damage"), kept("effects")];
  const success = (stored.save && listOf(stored.damage).length && (onSuccess !== "mixed")) ? onSuccess : "half";
  return {...next, ...list("damage", entry => ((damage.has(entry.id) || entry.saveOutcomePolicy || (success === "full")) ? entry
    : {...entry, saveOutcomePolicy: {success, failure: "full"}})),
  ...list("effects", entry => ((effects.has(entry.id) || entry.saveOutcomePolicy) ? entry : {...entry, saveOutcomePolicy: "failure"}))};
}
