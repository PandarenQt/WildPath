import {createHash} from "node:crypto";
import {existsSync, readdirSync, readFileSync} from "node:fs";
import {join} from "node:path";
import {validateActionDefinition, validateCarriedArea} from "../../module/helpers/action-definitions.mjs";
import {realGapNotes} from "../../module/helpers/conversion-notes.mjs";
import {CAP_RESOURCES, ruleIssues} from "../../module/helpers/rule-builder.mjs";
import {evaluateRuleElement, normalizeRuleElementType, RULE_ELEMENT_CODES} from "../../module/helpers/rule-elements.mjs";
import {VALUE_EXPRESSION_CODES} from "../../module/helpers/value-expressions.mjs";
import {checkProblem, recipeProblem} from "../../module/helpers/recipes.mjs";
import {flagIssues, flagsOf, writeFlags} from "./authored-flags.mjs";
import {GEAR_TYPES, gearOf, OWN_ATTACK_NOTE, slugify, stableId} from "./dnd5e-to-wildpath.mjs";
import {plain} from "./item-text/parse.mjs";
import {insideRepository} from "./local-module.mjs";

/**
 * Authored rules (docs/development/content-packs.md "Authored rules"): what someone read in an item's text and wrote as data,
 * where the converter and the item-text readers could not. It is licensed text's rules, so its files stay outside this
 * repository. Each file is `{entries: [entry, ...]}`; an entry is
 * - `ids`: the dnd5e ids of every item of this text (a weapon's kinds), and `textHash` (textHash below) of the text read;
 * - `ruleElements`: rules its holder has (on its gear, or its feature); `attackRules`: rules on each of its weapon attacks, those
 *   the entry adds too. A weapon, wand or potion that converted to Actions alone gets gear for them, which brings its Actions;
 * - `flags`: `{castOption?, rollModeOffer?, freeCast?, slotRecall?, damageTwice?, trained?}`, the rules read from an Item's flags
 *   alone (authored-flags.mjs), on its holder; null takes away what the conversion wrote. An Action's own go in its `flags`
 *   (not `trained`): one that pays from a pool belongs there, as gear that is put away grants none;
 * - `pools`: `[{id?, label?, maximum, recovery?, regain?, ...}]`, a GrantResource's data; its id is `@{item}` when not given.
 *   With the id of a pool the conversion gave, it changes that pool: the keys written (null removes one), or `remove: true`;
 * - `converted`: `{"<rule's id>": null | {type, data, predicate?}}`, a rule the conversion made taken away or replaced;
 * - `actions`: `{"<Action's name, id or definition id>": {name?, definition?, ruleElements?, flags?, narrative?}}`, `definition`
 *   replacing whole top-level keys (null removes one). null takes the Action away; `{into: "<another>"}` too, its damage,
 *   healing, effects, choices, tags and rules added to the other one, and any other part the other has not (never its cost, nor
 *   its area where the other has targets). What it did for its own user stays on its user (`appliesTo: "source"`).
 *   Of several Actions sharing a name, "<name> #2" is the second;
 * - `add`: `[{name, definition, ruleElements?, flags?, narrative?}]`, new Actions. A weapon attack takes the place of the one the
 *   conversion made for a weapon whose source had none to use;
 * - `gear`: `{stages?, recipe?, harvest?}`, its gear's own `system` fields (docs/architecture/inventory.md);
 * - `byHand`: `["what stays by hand", ...]`.
 * `@{name}` and `@{item}` in any text stand for the item's name and its slug, which its ids are made of. A weapon attack's
 * hits are told apart by the tag `hit:@{item}`: an entry naming it has it put on each of them.
 * Ids, labels, images and schema versions left out are filled in here, the same on every run.
 */

const BY_HAND = /^not automated/;
/** What the item-text readers noted of a text's words they left. */
const LEFT = /^text: (?:also by hand: |.*\(by hand\)$)/s;
const notesOf = item => item.flags?.wildpath?.conversion?.notes ?? [];
const isObject = value => Boolean(value) && (typeof value === "object") && !Array.isArray(value);
const ENTRY_KEYS = new Set(["ids", "name", "names", "textHash", "ruleElements", "attackRules", "flags", "pools", "converted", "actions", "add", "byHand", "gear"]);
const GEAR_CHECKS = {stages: value => ((Array.isArray(value) && value.length && value.every(name => (typeof name === "string") && name.trim())) ? null : "a list of names"),
  recipe: recipeProblem, harvest: checkProblem};
/** The keys that hold the names of Items, effects and tags: one may be spelled as a pool is (its gear's identifier) and is no use of it. */
const NOT_POOLS = new Set(["whileFeature", "hasFeature", "items", "fromFeatures", "spells", "slug", "statuses", "whileStatus", "unlessStatus", "hasCondition", "missingCondition", "tags", "tagsAll", "tagsAny", "notTagsAny"]);
const PATCH_KEYS = new Set(["name", "definition", "ruleElements", "flags", "narrative"]);
/** What joins when one Action is merged into another; of everything else the other's own is kept. */
const JOINED = ["damage", "healing", "effects", "configuration", "tags", "ruleElements"];

/** A link or an inline roll as its reader sees it: `@UUID[...]{Prone}` is "Prone", `[[/r 2d6]]` "2d6". */
const unlinked = text => text.replace(/[@&]\w+\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/&(?:amp;)?Reference\[([^\]=]*?)(?:\s+\w+=[^\]]*)?\]/g, "$1").replace(/\[\[\/?(?:r|roll|gmr|br)?\s*([^\]]*)\]\](?:\{([^}]*)\})?/g, (_all, roll, label) => label ?? roll);

/** An item's text as its author reads it: a line for each paragraph, its flavour left out. */
export function textOf(document) {
  const html = String(document.system?.description?.value ?? document.system?.description ?? "").split(/<(?:strong|b|em|i|h\d)>\s*(?:<\w+>\s*)*flavou?r\b/i)[0];
  return html.replace(/<\/t[dh]>/gi, " | ").replace(/<\/?(?:p|div|section|ul|ol|li|tr|br|hr|h\d|article|blockquote)\b[^>]*>/gi, "\n").split("\n").map(line => unlinked(plain(line))).filter(Boolean).join("\n");
}
/** What tells whether a text is still the one an entry was written from. */
export const textHash = document => createHash("sha256").update(textOf(document).toLowerCase().replace(/[^a-z0-9]+/g, " ")).digest("hex").slice(0, 12);

/** `value` with the item's name written in where an entry leaves it open. */
export const named = (value, name) => JSON.parse(JSON.stringify(value).replaceAll("@{item}", slugify(name)).replaceAll("@{name}", JSON.stringify(name).slice(1, -1)));
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * ... and taken out, which makes the Actions of a weapon's kinds alike: whole words only, and a slug of one word ("bolt",
 * "fire"), which is as likely data as this item, only where an id starts with it.
 */
export function unnamed(value, name) {
  const slug = slugify(name), whole = new RegExp(`(?<![\\p{L}\\p{N}])${escaped(JSON.stringify(name).slice(1, -1))}(?![\\p{L}\\p{N}])`, "gu");
  const id = !slug ? null : slug.includes("-") ? new RegExp(`(?<![a-z0-9])${slug}(?![a-z0-9])`, "g") : new RegExp(`(?<="(?:action:(?:srd-)?)?)${slug}(?=-)|(?<="(?:resourceId|capability)":")${slug}(?=")`, "g");
  const text = JSON.stringify(value).replace(whole, "@{name}");
  return JSON.parse(id ? text.replace(id, "@{item}") : text);
}

/* -------------------------------------------- */

/** Expression shapes have no validator of their own, so one is checked as a damage part. */
const expressionIssue = expression => validateActionDefinition({id: "value", damage: [{expression, damageType: "fire"}]}).errors?.[0]?.reason ?? null;

/** What a ResourceCap can close (its readers: actor resources, action-economy.mjs, healing and hit-point resolution). */
const CAPPED = [...CAP_RESOURCES, "health", "stabilizing", "walk"];

/** What is wrong with one rule, deeper than the rule rows' own check: its handler, its amounts, the Action a Trigger runs. */
function ruleProblems(rule) {
  const issues = ruleIssues([rule]).map(issue => issue.text);
  if ( issues.length ) return issues;
  const type = normalizeRuleElementType(rule.type), data = rule.data ?? {};
  const {predicate: _predicate, ...unconditional} = rule;
  const result = evaluateRuleElement(unconditional, {});
  // A number that needs its creature is no mistake here; an expression nobody could work out is.
  const unknown = (result.code === RULE_ELEMENT_CODES.INVALID_VALUE) && (result.result?.valueResult?.code !== VALUE_EXPRESSION_CODES.INVALID_EXPRESSION);
  if ( !result.ok && !unknown ) issues.push(result.reason ?? result.code);
  for ( const value of [...Object.values(data), ...Object.values(isObject(data.regain) ? data.regain : {})] ) {
    if ( isObject(value) && (typeof value.type === "string") ) { const issue = expressionIssue(value); if ( issue ) issues.push(issue); }
  }
  if ( type === "CarriedArea" ) issues.push(...validateCarriedArea(rule).errors.map(entry => `${entry.path}: ${entry.reason}`));
  // A name nobody reads caps nothing, without a word ("bonus-action" for "bonus").
  if ( type === "ResourceCap" ) for ( const id of [data.resources ?? []].flat() ) if ( !CAPPED.includes(id) && !/\{\{.+\}\}/.test(id) ) issues.push(`a ResourceCap caps no "${id}": it reads ${CAPPED.join(", ")}`);
  if ( type === "Trigger" ) {
    if ( rule.predicate ) issues.push("a Trigger's predicate goes in its data: one at its root is only read while its creature's rules are collected, not on the event.");
    if ( data.action && !data.event ) issues.push("a Trigger needs data.event.");
  }
  return issues;
}

/**
 * A definition as one of its uses has it: each `{{token}}` a choice binds (bindChoice) as a value that choice can give, so a
 * rule is judged as it lands (a Speed of `"{{feet}}"` is a number then). One that picks among a creature's own things stays.
 * Only where the engine writes it (action-configuration.mjs, applyBindChoiceEffect): elsewhere the token is still there in play.
 */
function asChosen(definition) {
  const made = structuredClone(definition), choices = [made?.configuration ?? []].flat();
  choices.forEach((choice, index) => {
    for ( const effect of [choice?.effects ?? []].flat() ) {
      if ( !["bindChoice", "bind-choice"].includes(effect?.type) ) continue;
      const token = `{{${effect.token ?? choice.id}}}`, given = [choice.options ?? []].flat().map(option => option?.value ?? option?.id);
      const isNumber = value => (String(value).trim() !== "") && Number.isFinite(Number(value));
      // Its options' numbers count only when every one is: with a word among them, that word is what a rule must take.
      const value = (choice.type === "number") ? (Number(choice.min) || 1) : (choice.type === "resource") ? 1 : given.find(own => !isNumber(own)) ?? given[0] ?? choice.allowedDamageTypes?.[0];
      // A choice that may go unanswered leaves its token there: never a number a rule can count on.
      const number = isNumber(value), answered = (choice.required === true) && !choice.predicate && ![choice.dependsOn ?? choice.dependencies ?? []].flat().length;
      if ( (value == null) || (!answered && number) ) continue;
      const bind = part => JSON.parse(JSON.stringify(part).replaceAll(JSON.stringify(token), () => JSON.stringify(number ? Number(value) : value)).replaceAll(token, () => JSON.stringify(String(value)).slice(1, -1)));
      for ( const key of ["effects", "uses", "rider"] ) if ( made[key] ) made[key] = bind(made[key]);
      for ( const area of [made.area, made.summon?.area] ) if ( area?.persistence ) area.persistence = bind(area.persistence);
      // Choices apply in turn: what an earlier one adds is there to be written into.
      if ( index ) made.configuration = made.configuration.map((own, at) => ((at < index) ? bind(own) : own));
    }
  });
  return made;
}

/** Every problem in converted Items, `<Item>: <where>: <reason>`: each definition, and each rule wherever it is nested. */
export function problemsOf(items) {
  const problems = [];
  const definition = (value, at, areaTrigger=false) => {
    // A cast-time token is bound before it is used; a granted Action's is only checked once it is.
    const result = validateActionDefinition(value, {areaTrigger});
    for ( const {path, reason} of result.errors ?? [] ) problems.push(`${at}.${path}: ${reason}`);
    // The engine takes a save with no DC, and nobody can fail or make it.
    const dc = value?.save?.dc;
    if ( value?.save && ![dc?.value, dc?.valueExpression, dc?.fromSource].some(Boolean) ) problems.push(`${at}.save.dc: a save needs its DC`);
    if ( result.ok || result.definition ) nested(asChosen(value), at);
  };
  const rules = (list, at) => list.forEach((rule, index) => {
    const own = `${at}[${rule?.id ?? index}]`;
    for ( const reason of ruleProblems(rule) ) problems.push(`${own}: ${reason}`);
    if ( isObject(rule?.data?.action) ) definition(rule.data.action, `${own}.action`);
    nested({...rule?.data, action: null}, own);
  });
  const nested = (value, at) => {
    if ( Array.isArray(value) ) return value.forEach((entry, index) => nested(entry, `${at}.${index}`));
    if ( !isObject(value) ) return;
    for ( const [key, entry] of Object.entries(value) ) {
      if ( ["ruleElements", "sourceRules"].includes(key) || ((key === "rules") && Array.isArray(entry)) ) rules(Array.isArray(entry) ? entry : [], `${at}.${key}`);
      else nested(entry, `${at}.${key}`);
    }
  };
  for ( const item of items ) {
    if ( item.system?.definition ) definition(item.system.definition, `${item.name}: definition`);
    rules(item.system?.ruleElements ?? [], `${item.name}: ruleElements`);
    nested(item.flags?.wildpath?.castOption, `${item.name}: castOption`);
  }
  return [...new Set(problems)];
}

/* -------------------------------------------- */

const ATTUNED = {not: {equals: {path: "owner.system.attunement", value: "required"}}};
/** Neither dispatcher waits for attunement on a gear Item's own Trigger, as the actor's other rules do: say it in the rule. */
function whenAttuned(rule, gear) {
  if ( (rule.type !== "Trigger") || (gear.system.attunement !== "required") || rule.data.attunement ) return rule;
  const {data} = rule, identifier = gear.flags.wildpath.source?.identifier;
  if ( data.kind === "reaction" ) return (identifier && !data.whileFeature) ? {...rule, data: {...data, whileFeature: identifier}} : rule;
  if ( ((data.kind ?? "automation") !== "automation") || JSON.stringify(data).includes(ATTUNED.not.equals.path) ) return rule;
  const key = ["triggerPredicate", "eventPredicate", "predicate"].find(name => data[name] != null) ?? "predicate";
  return {...rule, data: {...data, [key]: data[key] ? {all: [data[key], ATTUNED]} : ATTUNED}};
}

/** Fill in what an author may leave out of a list of rules: ids, versions, and what the Actions in them need. */
function completeRules(list, prefix, look, taken=new Set()) {
  return list.map(rule => {
    const base = `${prefix}-${slugify(rule.id ?? rule.type)}`;
    let id = base;
    for ( let more = 2; taken.has(id); more++ ) id = `${base}-${more}`;
    taken.add(id);
    if ( rule.id && (normalizeRuleElementType(rule.type) === "ExtraDamage") ) look.extras?.set(rule.id, [...(look.extras.get(rule.id) ?? []), id]);
    const {data={}} = rule, made = {schemaVersion: 1, ...rule, id, data: {...data}};
    for ( const key of ["ruleElements", "rules"] ) if ( Array.isArray(data[key]) ) made.data[key] = completeRules(data[key], id, look);
    if ( isObject(data.action) ) made.data.action = completeDefinition(data.action, `action:${id}`, id, look);
    if ( isObject(data.area?.persistence) ) made.data.area = {...data.area, persistence: completePersistence(data.area.persistence, `action:${id}`, id, look)};
    return made;
  });
}

/**
 * Extra damage's dice are read by its rule's id (`event.data.dice.parts.<id>`), which completeRules made longer: what names
 * the id as written (`extras`: each written id's made ones) gets the made one. A damage part of that id is meant before a rule.
 */
function nameParts(items, extras, problems) {
  const own = new Set(), walk = value => {
    if ( !value || (typeof value !== "object") ) return;
    if ( Array.isArray(value.damage) ) for ( const part of value.damage ) own.add(part?.id);
    Object.values(value).forEach(walk);
  };
  walk(items.map(item => item.system));
  for ( const item of items ) {
    item.system = JSON.parse(JSON.stringify(item.system).replace(/(\bdice\.parts\.)([^."]+)(?=\.)/g, (path, start, id) => {
      const made = own.has(id) ? [] : (extras.get(id) ?? []);
      if ( made.length > 1 ) problems.push(`"${path}": ${made.length} rules are called "${id}"`);
      return made.length ? `${start}${made[0]}` : path;
    }));
  }
}

/** The same for a lasting area's rules on its source and the Actions of its triggers. */
const completePersistence = (value, id, at, look) => ({...value, ...(Array.isArray(value.sourceRules) ? {sourceRules: completeRules(value.sourceRules, `${at}-source`, look)} : {}),
  ...(Array.isArray(value.triggers) ? {triggers: value.triggers.map((trigger, index) => (isObject(trigger?.action)
    ? {...trigger, action: completeDefinition(trigger.action, `${id}-area-${index + 1}`, `${at}-${index + 1}`, look)} : trigger))} : {})});

/** The same for a definition, wherever it is: an Action's, a Trigger's or a lasting area's. */
function completeDefinition(definition, id, prefix, look) {
  const made = {schemaVersion: 1, id, label: look.name, costs: {allOf: []}, ...definition};
  const numbered = (list, kind) => list.map((entry, index) => ({id: `${kind}-${index + 1}`, ...entry}));
  const effects = (list, at) => numbered(list, "effect").map(effect => ((effect.type !== "effect") ? effect : {img: look.img, ...effect,
    ...(Array.isArray(effect.ruleElements) ? {ruleElements: completeRules(effect.ruleElements, `${at}-${effect.id}`, look)} : {}),
    ...(Array.isArray(effect.grantedActions) ? {grantedActions: effect.grantedActions.map((entry, index) => ({type: "action", img: look.img, ...entry, system: {...entry.system,
      definition: completeDefinition(entry.system?.definition ?? {}, `${id}-granted-${index + 1}`, `${at}-granted-${index + 1}`, {...look, name: entry.name})}}))} : {})}));
  for ( const [key, kind] of [["damage", "damage"], ["healing", "healing"]] ) if ( Array.isArray(made[key]) ) made[key] = numbered(made[key], kind);
  if ( Array.isArray(made.effects) ) made.effects = effects(made.effects, prefix);
  if ( Array.isArray(made.enchant?.effects) ) made.enchant = {...made.enchant, effects: made.enchant.effects.map((effect, index) => (Array.isArray(effect?.ruleElements)
    ? {...effect, ruleElements: completeRules(effect.ruleElements, `${prefix}-enchant-${index + 1}`, look)} : effect))};
  if ( Array.isArray(made.summon?.rules) ) made.summon = {...made.summon, rules: completeRules(made.summon.rules, `${prefix}-summon`, look)};
  if ( isObject(made.area?.persistence) ) made.area = {...made.area, persistence: completePersistence(made.area.persistence, id, `${prefix}-area`, look)};
  if ( isObject(made.summon?.area?.persistence) ) made.summon = {...made.summon, area: {...made.summon.area, persistence: completePersistence(made.summon.area.persistence, id, `${prefix}-carried`, look)}};
  return made;
}

/** What is wrong with an entry's own shape, before anything is made of it: a misspelt key would otherwise do nothing. */
function shapeProblems(entry) {
  const problems = Object.keys(entry).filter(key => !ENTRY_KEYS.has(key)).map(key => `unknown entry key "${key}"`);
  for ( const key of ["ruleElements", "attackRules", "pools", "add", "byHand"] ) if ( (entry[key] != null) && !Array.isArray(entry[key]) ) problems.push(`${key} is a list`);
  if ( (entry.actions != null) && !isObject(entry.actions) ) problems.push("actions is an object by Action name");
  if ( (entry.converted != null) && !isObject(entry.converted) ) problems.push("converted is an object by rule id");
  if ( entry.flags != null ) problems.push(...flagIssues(entry.flags, {gear: true}).map(issue => `flags: ${issue}`));
  if ( (entry.gear != null) && !isObject(entry.gear) ) problems.push("gear is an object");
  else for ( const [key, value] of Object.entries(entry.gear ?? {}) ) {
    const wrong = Object.hasOwn(GEAR_CHECKS, key) ? GEAR_CHECKS[key](value) : "unknown key";
    if ( wrong ) problems.push(`gear.${key}: ${wrong}`);
  }
  if ( problems.length ) return problems;
  const patch = (value, at, adds) => {
    if ( !isObject(value) ) return problems.push(`${at} is an object`);
    for ( const key of Object.keys(value) ) if ( !PATCH_KEYS.has(key) ) problems.push(`${at}: unknown key "${key}"`);
    if ( (value.ruleElements != null) && !Array.isArray(value.ruleElements) ) problems.push(`${at}.ruleElements is a list`);
    if ( ((value.definition != null) || adds) && !isObject(value.definition) ) problems.push(`${at}.definition is an object`);
    if ( adds && !(typeof value.name === "string" && value.name.trim()) ) problems.push(`${at}.name is a name`);
    if ( value.flags != null ) problems.push(...flagIssues(value.flags).map(issue => `${at}.flags: ${issue}`));
    if ( (value.narrative != null) && (value.narrative !== true) ) problems.push(`${at}.narrative is true`);
  };
  for ( const [key, value] of Object.entries(entry.actions ?? {}) ) {
    if ( value === null ) continue;
    if ( value?.into === undefined ) patch(value, `actions["${key}"]`, false);
    else if ( (typeof value.into !== "string") || (Object.keys(value).length > 1) ) problems.push(`actions["${key}"] is {into: "<another Action>"} and nothing else`);
  }
  (entry.add ?? []).forEach((value, index) => patch(value, `add[${index}]`, true));
  const rules = [...(entry.ruleElements ?? []), ...(entry.attackRules ?? []), ...Object.values(entry.actions ?? {}).flatMap(value => value?.ruleElements ?? []), ...(entry.add ?? []).flatMap(value => value?.ruleElements ?? []),
    ...Object.values(entry.converted ?? {}).filter(value => value !== null)];
  for ( const rule of rules ) if ( !isObject(rule) || (typeof rule.type !== "string") || !isObject(rule.data) ) problems.push(`a rule is {type, data, predicate?}: ${JSON.stringify(rule).slice(0, 80)}`);
  for ( const pool of entry.pools ?? [] ) if ( !isObject(pool) || ((pool.maximum == null) && !pool.id) ) problems.push("a pool has a maximum");
  if ( (entry.byHand ?? []).some(text => (typeof text !== "string") || !text.trim()) ) problems.push("byHand holds short texts");
  return problems;
}

/** Everything `item` does added to what `into` does; what keeps it from being one Action, or null. */
function mergeAction(item, into) {
  const {definition: from} = item.system, to = into.system.definition;
  for ( const part of ["attack", "save", "check"] ) {
    if ( from[part] && to[part] && (JSON.stringify(from[part]) !== JSON.stringify(to[part])) ) return `both have ${(part === "attack") ? "an" : "a"} ${part} of their own`;
  }
  const {id: _id, label: _label, costs: _costs, ...parts} = from;
  // An area is whom it reaches, so it goes with the targeting it came with.
  if ( to.targeting ) delete parts.area;
  // What a "self" Action did for its user must not land on the other's targets. One with damage or a save is a leftover ("Extra
  // Damage") whose targets the source did not say: its damage and effects are for the other's targets.
  const own = (from.targeting?.type !== "self") || (to.targeting?.type === "self") ? [] : (from.damage?.length || from.save) ? ["healing"] : ["healing", "effects"];
  for ( const key of own ) if ( parts[key] ) parts[key] = parts[key].map(entry => ({appliesTo: "source", ...entry}));
  for ( const [key, value] of Object.entries(parts) ) {
    if ( !JOINED.includes(key) ) { to[key] ??= value; continue; }
    const had = to[key] ?? [], ids = new Set(had.map(entry => entry?.id));
    // A choice or a component its choices name keeps its id, so it can't be one the other Action uses too.
    const named = (value ?? []).find(entry => entry?.id && ids.has(entry.id) && ((key === "configuration") || JSON.stringify(from.configuration ?? []).includes(JSON.stringify(entry.id))));
    if ( named ) return `both have "${named.id}" in their ${key}: patch one of them`;
    const free = id => { let made = id; for ( let more = 2; ids.has(made); more++ ) made = `${id}-merged-${more}`; ids.add(made); return made; };
    if ( value?.length ) to[key] = (key === "tags") ? [...new Set([...had, ...value])] : [...had, ...value.map(entry => (entry.id ? {...entry, id: free(entry.id)} : entry))];
  }
  const had = new Set((into.system.ruleElements ?? []).map(rule => rule.id));
  into.system.ruleElements = [...(into.system.ruleElements ?? []), ...(item.system.ruleElements ?? []).filter(rule => !had.has(rule.id))];
  return null;
}

/**
 * One entry applied to one converted item: `{ok, result, problems, dropped}`, `result` a new conversion result (`source` is never
 * changed, so a refused entry leaves nothing behind) and `dropped` the notes that went. `document`: its dnd5e source.
 */
export function applyEntry(document, source, rawEntry) {
  const shape = shapeProblems(rawEntry);
  if ( shape.length ) return {ok: false, problems: shape};
  const entry = named(rawEntry, document.name), base = slugify(document.name), problems = [];
  const {clauses, ...plainResult} = source;
  const result = structuredClone(plainResult), {items} = result;
  if ( clauses ) result.clauses = clauses;
  const before = new Set(problemsOf(source.items));
  let actions = items.filter(item => item.type === "action");
  let gear = items.find(item => item.type === "gear") ?? items.find(item => item.type === "feature");
  const first = gear ?? actions[0];
  if ( !first ) return {ok: false, problems: ["it converted to no Item"]};
  // A spell it casts has that spell's source (`castBy`): what is made here is the item's own.
  const sources = items.map(item => item.flags.wildpath.source).filter(Boolean), {castBy: _castBy, ...spell} = sources[0] ?? {};
  const wildpath = {...first.flags.wildpath, source: sources.find(own => !own.castBy) ?? {...spell, id: document._id, type: document.type, license: document.system.source?.license || null,
    rules: document.system.source?.rules || spell.rules, identifier: document.system.identifier || slugify(document.name), subtype: document.system.type?.subtype || null}};
  const description = first.system.description, look = {img: first.img, name: document.name, extras: new Map()};
  const taken = new Set(items.flatMap(item => (item.system.ruleElements ?? []).map(rule => rule.id)));
  // Read before any Action goes: a pool only that Action spent is still the item's, for a new Action to spend.
  const converted = new Map(items.flatMap(item => item.system.ruleElements ?? []).filter(rule => rule.type === "GrantResource").map(rule => [rule.data.resourceId, rule]));

  /** What gives its holder rules and brings its Actions; a weapon or another thing carried that had none gets one, as the item-text readers make it. */
  const holder = why => {
    if ( gear ) return gear;
    if ( (document.type !== "weapon") && !GEAR_TYPES.has(document.type) ) { problems.push(`${why}: a ${document.type} without gear gives nothing by being carried; put it in an Action's effect`); return null; }
    if ( (document.type === "weapon") && actions.some(item => item.system.definition?.enchant) ) { problems.push(`${why}: this weapon is a template; put it in its enchantment's effects (definition.enchant)`); return null; }
    gear = gearOf(document, {id: stableId(`${document._id}:gear`), img: first.img, description, source: wildpath.source, notes: result.notes ?? [], grants: items.map(item => item._id)});
    items.unshift(gear);
    return gear;
  };

  const touched = new Set(), handled = new Set();
  /** The Action a key names: its id, else its name or its definition's id while only one has it, else the one of that number. */
  const actionOf = key => {
    const called = name => actions.filter(item => [item._id, item.name, item.system.definition?.id].includes(name));
    const [, plainKey, number] = (called(key).length ? null : /^(.*) #(\d+)$/s.exec(key)) ?? [null, key, null];
    const all = called(plainKey);
    const own = all[number ? number - 1 : 0];
    if ( own && (number || (all.length === 1)) ) return own;
    problems.push(own ? `${all.length} Actions are called "${key}": in their order they are ${all.map((_item, index) => `"${key} #${index + 1}"`).join(", ")}`
      : `no Action "${key}" (it has ${actions.map(item => `"${item.name}"`).join(", ") || "none"})`);
    return null;
  };
  const patches = Object.entries(entry.actions ?? {}).map(([key, patch]) => [key, patch, actionOf(key)]);
  // Merged first, so that the other's own patch has the last word; then taken away.
  for ( const [key, patch, item] of patches ) {
    if ( !item || !patch?.into ) continue;
    const into = actionOf(patch.into);
    if ( !into ) continue;
    if ( (into === item) || patches.some(([, other, own]) => (own === into) && ((other === null) || other.into)) ) { problems.push(`"${key}" goes into "${patch.into}", which does not stay`); continue; }
    const problem = mergeAction(item, into);
    if ( problem ) problems.push(`"${key}" into "${patch.into}": ${problem}`);
  }
  const gone = new Set(patches.filter(([, patch, item]) => item && ((patch === null) || patch.into)).map(([, , item]) => item));
  // The attack the conversion made for want of one gives way to its author's, unless the entry names it.
  if ( (entry.add ?? []).some(({definition}) => definition.attack?.statistic === "weapon") )
    for ( const item of actions ) if ( notesOf(item).includes(OWN_ATTACK_NOTE) && !patches.some(([, , own]) => own === item) ) gone.add(item);
  if ( gone.size ) {
    actions = actions.filter(item => !gone.has(item));
    items.splice(0, items.length, ...items.filter(item => !gone.has(item)));
    if ( gear?.flags.wildpath.grants ) gear.flags.wildpath.grants = gear.flags.wildpath.grants.filter(id => ![...gone].some(item => item._id === id));
    if ( !items.length && !entry.add?.length ) return {ok: false, problems: [...problems, "nothing is left of it"]};
  }
  for ( const [id, rule] of Object.entries(entry.converted ?? {}) ) {
    const owners = items.filter(item => (item.system.ruleElements ?? []).some(own => own.id === id));
    if ( !owners.length ) { problems.push(`converted: no rule "${id}" (it has ${items.flatMap(item => item.system.ruleElements ?? []).map(own => `"${own.id}"`).join(", ") || "none"})`); continue; }
    for ( const item of owners ) item.system.ruleElements = item.system.ruleElements.flatMap(own => {
      if ( own.id !== id ) return [own];
      if ( own.type === "GrantResource" ) problems.push(`converted: "${id}" is a pool: change it in pools, by its id "${own.data.resourceId}"`);
      return rule ? [whenAttuned({...completeRules([{...rule, id}], base, look)[0], id}, item)] : [];
    });
  }
  const settle = (item, patch) => {
    if ( patch.ruleElements ) item.system.ruleElements = [...(item.system.ruleElements ?? []), ...completeRules(patch.ruleElements, `${base}-${slugify(item.name.replace(document.name, "")) || "use"}`, {...look, name: item.name}, taken)];
    if ( patch.flags ) writeFlags(item, patch.flags);
    if ( !patch.definition && !patch.ruleElements && !patch.flags && !patch.narrative ) return;
    touched.add(item);
    // Its author read all of its text: what is not automated is named in byHand.
    const kept = notesOf(item).filter(note => !realGapNotes([note]).length && !BY_HAND.test(note));
    item.flags.wildpath.conversion = {...item.flags.wildpath.conversion, notes: [...new Set([...kept, ...(patch.narrative ? ["narrative: its text needs no automation"] : [])])]};
  };
  // What the conversion wrote is on whichever of its Items it chose: the entry's stands in its place, an Action's own included.
  if ( entry.flags ) for ( const item of items ) writeFlags(item, Object.fromEntries(Object.keys(entry.flags).map(key => [key, null])));
  for ( const [key, patch, item] of patches ) {
    if ( !item || gone.has(item) ) continue;
    if ( handled.has(item) ) { problems.push(`"${key}" is patched twice`); continue; }
    handled.add(item);
    if ( patch.name ) { item.name = patch.name; item.system.definition.label = patch.name; }
    if ( patch.definition ) {
      const merged = {...item.system.definition, ...patch.definition};
      for ( const [part, value] of Object.entries(patch.definition) ) if ( value === null ) delete merged[part];
      item.system.definition = completeDefinition(merged, item.system.definition.id, item.system.definition.id.replace(/^action:(?:srd-)?/, ""), {...look, img: item.img, name: item.name});
    }
    settle(item, patch);
  }
  for ( const added of entry.add ?? [] ) {
    // Known by its name as written, so a renamed item keeps its Actions' ids.
    const slug = slugify(added.name.replace(document.name, "")) || "use", id = stableId(`${document._id}:authored:${slug}`);
    if ( actions.some(own => (own._id === id) || (own.name === added.name)) ) { problems.push(`it has an Action "${added.name}" already`); continue; }
    const brings = (document.type === "weapon") ? holder(`the new Action "${added.name}"`) : gear;
    const item = {_id: id, _key: `!items!${id}`, name: added.name, type: "action", img: first.img, system: {active: true, description,
      definition: completeDefinition({tags: ["magical"], ...added.definition, label: added.name}, `action:srd-${base}-${slug}`, `${base}-${slug}`, {...look, name: added.name}), ruleElements: []},
      flags: {wildpath: {...Object.fromEntries(["source", "price", "rarity"].filter(key => key in wildpath).map(key => [key, structuredClone(wildpath[key])])), conversion: {notes: []}}}};
    settle(item, {...added, definition: true});
    items.push(item);
    actions.push(item);
    if ( brings?.type === "gear" ) brings.flags.wildpath.grants = [...(brings.flags.wildpath.grants ?? []), id];
  }
  if ( entry.ruleElements?.length ) {
    const own = holder("ruleElements");
    if ( own ) own.system.ruleElements = [...(own.system.ruleElements ?? []), ...completeRules(entry.ruleElements, base, look, taken).map(rule => whenAttuned(rule, own))];
  }
  if ( entry.gear ) {
    const own = holder("gear");
    if ( own?.type === "gear" ) Object.assign(own.system, structuredClone(entry.gear));
    else if ( own ) problems.push("gear: it has no gear");
  }
  if ( entry.flags ) {
    const written = Object.fromEntries(Object.entries(entry.flags).filter(([, value]) => value !== null));
    const own = Object.keys(written).length ? holder("flags") : null;
    if ( own && ("trained" in written) && (own.type !== "gear") ) problems.push("flags: trained is for gear alone");
    if ( own ) writeFlags(own, written);
  }
  const attacks = actions.filter(item => item.system.definition?.attack?.statistic === "weapon");
  if ( entry.attackRules?.length ) {
    if ( !attacks.length ) problems.push("attackRules: it has no weapon attack");
    const rules = completeRules(entry.attackRules, `${base}-attack`, look, taken);
    // One an attack was given word for word already counts once.
    const same = ({id: _id, ...rule}) => JSON.stringify([normalizeRuleElementType(rule.type), rule.data, rule.predicate ?? null]);
    for ( const attack of attacks ) {
      const own = attack.system.ruleElements ?? [], had = new Set(own.map(same));
      attack.system.ruleElements = [...own, ...structuredClone(rules.filter(rule => !had.has(same(rule))))];
    }
  }

  const tag = `hit:${base}`;
  if ( JSON.stringify(entry).includes(JSON.stringify(tag)) ) {
    if ( !attacks.length ) problems.push(`"${tag}": it has no weapon attack to know by that tag`);
    for ( const attack of attacks ) attack.system.definition.tags = [...new Set([...(attack.system.definition.tags ?? []), tag])];
  }

  const pools = new Map(converted);
  const names = (item, id, skip=new Set()) => JSON.stringify([item.system.definition ?? null, item.system.ruleElements ?? [], flagsOf(item)], (key, value) => (skip.has(key) ? undefined : value)).includes(JSON.stringify(id));
  for ( const {id: own, remove, ...data} of entry.pools ?? [] ) {
    const id = own ?? base, grants = [...new Set([...items.flatMap(item => item.system.ruleElements ?? []).filter(rule => (rule.type === "GrantResource") && (rule.data.resourceId === id)),
      ...(converted.has(id) ? [converted.get(id)] : [])])];
    if ( remove && grants.length ) {
      for ( const item of items ) item.system.ruleElements = (item.system.ruleElements ?? []).filter(rule => !grants.includes(rule));
      pools.delete(id);
      const spender = items.find(item => names(item, id, NOT_POOLS));
      if ( spender ) problems.push(`"${spender.name}" still names the pool "${id}" that is taken away`);
    }
    else if ( remove ) problems.push(`no pool "${id}" to take away`);
    else if ( own && grants.length ) for ( const rule of grants ) rule.data = Object.fromEntries(Object.entries({...rule.data, ...structuredClone(data)}).filter(([, value]) => value !== null));
    else if ( pools.has(id) ) problems.push(`it has a pool "${id}" already: spend that one, or write its id to change it`);
    else if ( data.maximum == null ) problems.push(`no pool "${id}" to change, and a new one has a maximum`);
    else pools.set(id, completeRules([{id: `${id}-uses`, type: "GrantResource", data: {resourceId: id, label: document.name, recovery: "none", ...data}}], base, look, taken)[0]);
  }
  // Each Action that spends a pool of the item brings its grant (one grant however many copies: Actor#getGrantedResources).
  for ( const [id, rule] of pools ) {
    const has = item => (item.system.ruleElements ?? []).some(own => (own.type === "GrantResource") && (own.data.resourceId === id));
    if ( gear && has(gear) ) continue;
    const spenders = items.filter(item => !has(item) && names(item, id));
    if ( !items.some(has) && !spenders.length ) {
      if ( converted.has(id) ) continue;
      spenders.push(gear ?? items[0]);
    }
    for ( const item of spenders ) item.system.ruleElements = [...(item.system.ruleElements ?? []), structuredClone(rule)];
  }

  for ( const item of gone ) {
    const {id} = item.system.definition, runs = items.find(own => (own.system.definition?.id !== id) && names(own, id));
    if ( runs ) problems.push(`"${runs.name}" still runs "${item.name}", which is taken away`);
  }

  nameParts(items, look.extras, problems);
  if ( problems.length ) return {ok: false, problems};
  problems.push(...problemsOf(items).filter(problem => !before.has(problem)));
  if ( problems.length ) return {ok: false, problems};

  // The item's own notes: what an Action the entry leaves alone still says, and what its author left by hand, which is told in
  // place of what the readers left.
  for ( const item of actions ) item.flags.wildpath.conversion = {...item.flags.wildpath.conversion, notes: notesOf(item).filter(note => !LEFT.test(note))};
  const left = new Set(actions.filter(item => !touched.has(item)).flatMap(notesOf));
  const byHand = (entry.byHand ?? []).map(text => `text: ${text.trim().slice(0, 160)} (by hand)`);
  const informational = note => !realGapNotes([note]).length;
  const dropped = [...new Set([...(result.notes ?? []), ...source.items.flatMap(notesOf)])].filter(note => !left.has(note) && !informational(note));
  const renoted = notes => [...new Set([...notes.filter(note => !dropped.includes(note)), ...byHand])];
  result.notes = renoted([...(result.notes ?? []), ...actions.flatMap(notesOf)]);
  const teller = gear ?? items[0];
  teller.flags.wildpath.conversion = {...teller.flags.wildpath.conversion, notes: renoted(notesOf(teller))};
  return {ok: true, problems, result, dropped};
}

/* -------------------------------------------- */

/** An authored file's entries; a file that is none throws. */
export function entriesOf(path) {
  const file = JSON.parse(readFileSync(path, "utf8")), entries = Array.isArray(file) ? file : file?.entries;
  if ( !Array.isArray(entries) ) throw new Error(`${path}: an authored file is {"entries": [...]}.`);
  return entries;
}

/**
 * A folder's authored entries by dnd5e id, with what became of each (`log`), or null when there is no such folder.
 * They hold rules made from licensed text, so a folder inside this repository is refused.
 */
export function readAuthored(folder) {
  if ( insideRepository(folder) ) throw new Error(`Refusing authored rules in ${folder}: it is inside this repository.`);
  if ( !existsSync(folder) ) return null;
  const entries = new Map(), log = {applied: [], skipped: [], refused: []};
  for ( const file of readdirSync(folder).filter(name => name.endsWith(".json")).sort() ) {
    for ( const entry of entriesOf(join(folder, file)) ) {
      if ( !Array.isArray(entry?.ids) || !entry.ids.length ) { log.refused.push(`${file}: an entry without ids`); continue; }
      for ( const id of entry.ids ) {
        if ( entries.has(id) ) log.refused.push(`${file}: ${id} has an entry in ${entries.get(id).file} already`);
        else entries.set(id, {file, entry});
      }
    }
  }
  return {entries, log};
}

/** A converted item with its authored entry applied, else as it was; what happened is added to `authored.log`. */
export function applyAuthored(document, result, authored) {
  const {file, entry} = authored?.entries.get(document._id) ?? {};
  if ( !entry ) return result;
  const at = `${file}: ${document.name} [${document._id}]`;
  if ( entry.textHash !== textHash(document) ) { authored.log.skipped.push(`${at}: its text is not the one it was written from`); return result; }
  const applied = applyEntry(document, result, entry);
  if ( !applied.ok ) { authored.log.refused.push(`${at}: ${applied.problems.join("; ")}`); return result; }
  authored.log.applied.push(at);
  return applied.result;
}

/** The log as text: each entry skipped or refused, and any whose item the module does not have. */
export function authoredReport({entries, log}) {
  const seen = new Set([...log.applied, ...log.skipped, ...log.refused].map(line => / \[(\w+)\]/.exec(line)?.[1]));
  const missing = [...entries].filter(([id]) => !seen.has(id)).map(([id, {file}]) => `${file}: no item ${id}`);
  return [`Authored rules: ${log.applied.length} items, ${log.skipped.length} skipped, ${log.refused.length} refused, ${missing.length} without their item.`,
    ...log.skipped.map(line => `  skipped ${line}`), ...log.refused.map(line => `  refused ${line}`), ...missing.map(line => `  ${line}`)].join("\n");
}
