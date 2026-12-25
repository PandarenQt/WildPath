import {readFileSync} from "node:fs";
import {fileURLToPath, pathToFileURL} from "node:url";
import {join} from "node:path";
import {WILDPATH} from "../../module/config.mjs";
import {builderGaps} from "../../module/helpers/action-builder.mjs";
import {ECONOMY_CAPABILITIES} from "../../module/helpers/action-economy.mjs";
import {summarizeActionDefinition} from "../../module/helpers/action-definition-summary.mjs";
import {ruleGaps} from "../../module/helpers/rule-builder.mjs";
import {normalizeRuleElementType} from "../../module/helpers/rule-elements.mjs";
import {applyEntry, entriesOf, unnamed} from "./authored.mjs";
import {lintsOf} from "./authored-lints.mjs";
import {DAMAGE_TYPES} from "./dnd5e-to-wildpath.mjs";
import {readPack} from "./packs.mjs";

/**
 * What is wrong with a file of authored rules (authored.mjs), for whoever writes it; nothing is written:
 *
 *   node scripts/content/authored-check.mjs <authored file> --items <converted-items dump> [--only <text of a name>] [--explain]
 *
 * The dump is authored-work.mjs's (`<book>-items.json`). For each entry, on every item it is for:
 * - `error`: it would be refused whole: its shape, the engine's validators, an Action it does not have, a changed text;
 * - `check`: the engine takes it, and it is probably not what was meant: a shape that does nothing (authored-lints.mjs), a word no SRD rule has there (most misspelt keys,
 *   facts and tags do nothing without a sound), a condition, damage type, ability or pool nobody has, automation twice;
 * - `sheet`: what the item sheet can only show as JSON. No mistake, but a shape without it is easier to homebrew from;
 * - `by hand`: Actions still by hand that the entry says nothing of, and notes that go: say in byHand what is still true.
 */

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ABILITIES = Object.keys(WILDPATH.ABILITIES);
const isObject = value => Boolean(value) && (typeof value === "object") && !Array.isArray(value);
/** Objects whose keys are ids or numbers, not words of a shape. */
const OPEN = new Set(["rows", "metadata", "options", "source", "system", "keep", "levelByResourceId"]);
/** Shapes the engine reads (each from its reader or validator) that no SRD document happens to use. */
const ALSO_READ = new Set([...["tests", "pool", "amount", "faces", "number", "bonus", "add", "addAbility", "reroll", "rollMode", "setNatural", "succeed", "forceHit", "uncritical", "spend", "spend.max", "spend.per", "side", "range",
  "rangeTo", "reaction", "anyResult", "seen", "unseen", "others", "nonhostile", "against", "tagsAll", "whileStatus", "whileStatus.allies", "whileStatus.foes", "unlessStatus", "givenStatus", "heldUntilGiven", "natural", "requires"].map(key => `TestOffer:${key}`), ...["amount", "damageTypes", "tags", "attackOnly"].flatMap(key => [`DamageReduction:${key}`, `DamageAbsorption:${key}`]), "DamageAbsorption:pool",
  "ExtraDamage:natural", "ExtraDamage:minimum", "ExtraDamage:subtract", "ExtraDamage:damageTypes", "RollOutcome:force", "RollOutcome:damageTypes", "RollOutcome:threshold", "RollOutcome:widen", "RollOutcome:count", "RollOutcome:dice", "RollOutcome:once",
  "Forbid:reason", "Trigger:ownTurn", "Trigger:actsFor", "Trigger:once", "Trigger:whileFeature", "Trigger:whileStatus", "Trigger:around.anchor", "Trigger:around.includeAnchor", "Action:rider.healing.expression", "Action:rider.addRollMode", "Action:rider.rerollDamage",
  "Action:rider.rerollDamage.count", "Action:rider.rerollDamage.damageTypes", "Action:longUse", "Action:longUse.value", "Action:longUse.units", "Action:effects.toggle", "Action:effects.maxSize", "Action:configuration.effects.per",
  ...["GrantResistance", "GrantImmunity", "GrantVulnerability", "DamageReduction"].flatMap(type => [`${type}:from`, `${type}:notFrom`]), "Action:rider.reduceDamage.types", "Action:rider.reduceDamage.all", "Action:damage.missOutcomePolicy", "Proficiency:domains", "Proficiency:level", "Action:push.from", "Action:push.half", "Action:push.self", "Action:ends.ownAreas", "GrantSense:add", "GrantLight:sunlight",
  "Action:transform.formRef", "Action:save.abilities", "Action:effects.amount.temporaryHealth", "Action:effects.temporaryHealthVanishes", "Action:effects.endsWhen.feet", "Action:effects.endsWhen.willing", "Action:effects.endsWhen.status",
  "Action:effects.endsWhen.of", "Action:ends.summonedBy", "Action:effects.replacesEarlier", "Action:effects.whenDamaged", "Action:effects.whenHealed", "Action:effects.whenDropped", "Action:area.persistence.includesSpace", "Action:area.persistence.budget.damage", "Action:area.persistence.budget.springs", "Action:area.persistence.budget.leaves",
  "Action:configuration.options.effects.key", "Action:configuration.options.effects.value", "Action:configuration.options.effects.value.value", "GrantResistance:tags", "Action:targeting.maxSizeAboveSource", "Action:healing.appliesTo.range", "Action:check.dc.valueExpression", "Action:uses.when", "Action:uses.with.effects", "Action:uses.with.damage", "Action:damage.missOutcomePolicy", "Action:retarget.eligible", ...["", ".allOf", ".allOf.capability", ".allOf.amount"].map(key => `Action:summon.controllerCosts${key}`), "Trigger:asOpportunity", "DamageDieMinimum:minimum", "DamageDieMinimum:damageTypes", "Action:rider.saveOutcomePolicy", "Action:sourceDamage",
  ...["id", "expression", "damageType"].map(key => `Action:sourceDamage.${key}`), ...["damage", "sourceDamage", "rider.damage"].flatMap(rows => [`Action:${rows}.ignoreResistance`, `Action:${rows}.ignoreImmunity`]), "Trigger:around.includeSelf",
  "ExtraDamage:metadata", "GrantLanguage:writtenOnly", "GrantLanguage:spokenOnly", "GrantLanguage:understood", "SummonRules:rules", ...["effect", "effects", "damage", "healing", "check", "range", "duration", "concentration", "tags", "statuses",
    "ruleElements", "from", "to", "pools", "pools.resourceId", "pools.faces", "levelChoiceId", "baseLevel", "perLevel", "level", "min", "max", "amount", "componentIds", "collection", "dice", "dice.number", "dice.faces", "bonus"].flatMap(key => [`Action:configuration.effects.${key}`, `Action:configuration.options.effects.${key}`])]);
/** What an effect of a choice or an option brings, by its key, and the part of its Action that then reads it. */
const CHOICE_PARTS = {effects: "effects", damage: "damage", healing: "healing", check: "check", range: "range", duration: "effects.duration"};
/** An area is read alike wherever it is carried: by a creature, by what an Action summons, as what another leaves. */
const sameArea = word => word.replace(/^(?:CarriedArea:area|Action:summon\.area|Action:area\.persistence\.budget\.leaves)\./, "Action:area.");
/** Domains a reader asks for that no SRD rule of the type applies to. */
const ALSO_DOMAINS = {Modifier: /^(?:speed\.(?:walk|fly|swim|climb|burrow)|range(?:\.spell)?|concentration|save\.death|healing(?:\.spell|\.received)?|initiative|reach|size|terrain\.ignore\.[\w-]+|pools\.[\w.-]+\.max)$/, RollOutcome: /^healing(?:\.(?:spell|received|hitDie))?$/, Proficiency: /^(?:check|save|tool)\.\{\{[\w-]+\}\}$/, RollMode: /^(?:imposed\.save(?:\.\w+)?|concentration|initiative|attack\.(?:might|agility|fortitude|intellect|wits|presence))$/};
/** The same for events, tags and the paths of facts (rule-elements.md "Automatic triggers", automation-events.mjs). */
const ALSO_EVENTS = new Set(["creature.dropped", "summon.ended", "test.resolved", "action.cast", "effect.applied", "movement.transition-proposed"]);
const ALSO_TAGS = /^(?:spell|id|cost|restore|hit|school|weapon|component|against|status|damage|metamagic|category|attack|extra):|^(?:cast|slot|heals|countered|critical|hit|melee|ranged|weapon|unarmed|metamagic|opportunity|thrown|healing:temporary|death-save|might|agility|fortitude|intellect|wits|presence)$/;
const ALSO_FACTS = /^event\.data\.(?:hostile|targetSubtype|round|reason|killed|test|ability|skill|success|natural|total|margin)$|^to(?:Source|Target)\.\{self\}\.(?:largerBy|movedToward)$|^(?:firstTurn|round|damaged|targetSubtype|sourceSubtype|save\.sourceSubtype)$|^attack\.(?:firstTurn|movedToward|targetSubtype|attackerSubtype)$|^event\.data\.(?:relations\.\{self\}\.)?(?:damageByType\.[a-z]+|dice\.(?:weapon\.|parts\.[\w-]+\.)?(?:count|total|first|highest|lowest|maximum|same|shows\.\d+))$|^save\.(?:saverType|saverSubtype|fromSource\.[\w-]+)$|^targetEffects\.[\w-]+$|^speeds\.(?:walk|fly|swim|climb|burrow)$|^disadvantage\.id$|^choices\.[\w-]+\.metadata\.castingLevel$|^to(?:Source|Target)\.\{self\}\.(?:self|sees|undeceived|controlledBy)$|^attack\.helpedByAlly$|^event\.(?:targets\.length|data\.(?:damageTypes\.length|attackResolution\.(?:hits|misses)\.length|attacks|attackRollMode|harmsTarget|area|attackResults\.0\.roll\.(?:mode|total)|relations\.\{self\}\.health\.(?:from|to|max)|action\.activationCost\.allOf\.\d\.capability))$|^actor(?:System|\.system)\.(?:details\.(?:level|type|subtype|threat)|abilities\.(?:might|agility|fortitude|intellect|wits|presence)\.value|resources\.health\.(?:value|max|temp)|skills\.[\w-]+\.proficiency|spellcasting\.ability)$|^event\.data\.(?:damageTaken\.(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)|killed|targetType|size|challenge|endedBy|from|health\.(?:from|to|max)|damageTypes\.\d|attackResults\.0\.(?:margin|outcome|roll\.die)|castLevel|targetCount)$|^to(?:Source|Target)\.\{self\}\.(?:hostile|friendly|distance|size|visible)$|^targetFrom\.\{self\}\.|^check\.(?:initiative|skill|ability|proficient)$|^save\.(?:ability|concentration|fighting|allied|fromSource|sourceType)$|^actorSystem\.details\.level$|^(?:attack\.(?:adjacent|fromAttacker\.|fromTarget\.)|environment\.|startedThisTurn\.|targetHealth\.(?:value|max|temp)$)|^bloodied$|^enemiesWithin\.(?:[5-9]|[1-5][05]|60)$|^attack\.target(?:Flying|Type)$|^event\.data\.relations\.\{self\}\.damage$|^event\.data\.(?:damage$|damageTaken\.(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)|killed|targetType|size|challenge|endedBy|from|health\.from)$|^(?:attack\.(?:adjacent|fromAttacker\.|fromTarget\.)|environment\.|startedThisTurn\.|targetHealth\.(?:value|max|temp)$)|^bloodied$/;

/**
 * Everything a list of documents says, by kind: `shape` (each key where it stands: `Aura:radius`, `Action:save.dc.value`),
 * `fact` (paths predicates and expressions read), `tag`, `domain:<rule type>`, `event`, `kind`, `status` (what effects are
 * known by), `asked` (statuses predicates ask for), `pool` (granted), `spent`, `damage`, `ability`.
 */
export function wordsOf(items) {
  const words = {};
  const say = (kind, ...list) => { words[kind] ??= new Set(); for ( const word of list.flat() ) if ( (typeof word === "string") && word ) words[kind].add(word); };
  const rule = value => {
    const type = normalizeRuleElementType(value?.type);
    const data = {...value?.data};
    say(`domain:${type}`, data.domains ?? data.domain ?? []);
    say("spent", [data.domains ?? data.domain ?? []].flat().map(domain => /^pools\.(.+)\.max$/.exec(domain)?.[1]));
    // A pool's grant is not a use of it.
    if ( type === "GrantResource" ) { say("pool", data.resourceId); delete data.resourceId; }
    if ( type === "Trigger" ) { say("event", data.event); say("kind", data.kind); }
    if ( type === "ResourceCap" ) say("spent", data.resources ?? []);
    if ( ["TestOffer", "DamageAbsorption", "Modifier"].includes(type) ) say("spent", data.pool);
    if ( data.ability ) say("ability", data.ability);
    if ( data.addAbility ) say("ability", data.addAbility);
    say("condition", (type === "ConditionImmunity") ? (data.conditions ?? []) : []);
    walk(data, type);
    walk({predicate: value?.predicate}, type);
  };
  const predicate = value => {
    if ( Array.isArray(value) ) return value.forEach(predicate);
    if ( !isObject(value) ) return;
    say("tag", value.tagsAny ?? [], value.tagsAll ?? [], value.notTagsAny ?? []);
    say("asked", value.hasCondition ?? [], value.missingCondition ?? []);
    say("spent", value.poolEmpty ?? [], value.poolLeft ?? [], value.poolBelowMax ?? []);
    for ( const key of ["equals", "oneOf", "atMost", "atLeast"] ) if ( value[key] ) say("fact", value[key].path, value[key].valuesPath);
    for ( const key of ["all", "any", "not"] ) predicate(value[key]);
    predicate(value.related?.predicate);
  };
  const isPredicate = value => isObject(value) && ["all", "any", "not", "tagsAny", "tagsAll", "notTagsAny", "hasCondition", "missingCondition", "equals", "oneOf", "atMost", "atLeast", "poolEmpty", "poolBelowMax",
    "poolLeft", "bloodied", "wearing", "hasFeature", "classLevel", "related"].some(key => key in value);
  const expressions = new Set(["constant", "context", "ability-score", "ability-modifier", "proficiency-bonus", "controller-proficiency-bonus", "character-level", "class-level", "spellcasting-modifier",
    "resource-current", "resource-max", "add", "subtract", "multiply", "divide", "min", "max", "floor", "ceil", "dice", "table", "related"]);
  const expression = value => {
    if ( Array.isArray(value) ) return value.forEach(expression);
    if ( !isObject(value) ) return;
    if ( value.type === "context" ) say("fact", value.path);
    if ( /^ability-/.test(value.type) ) say("ability", value.ability);
    if ( /^resource-/.test(value.type) ) say("spent", value.resource);
    Object.values(value).forEach(expression);
  };
  function walk(value, root, path = "") {
    if ( Array.isArray(value) ) return value.forEach(entry => walk(entry, root, path));
    if ( !isObject(value) ) return;
    if ( isPredicate(value) ) return predicate(value);
    if ( expressions.has(value.type) && !(path === "") ) return expression(value);
    for ( const [key, entry] of Object.entries(value) ) {
      if ( (entry === null) || (entry === undefined) ) continue;
      const at = path ? `${path}.${key}` : key;
      say("shape", `${root}:${at}`);
      if ( (key === "tags") && Array.isArray(entry) ) say("given", entry);
      if ( (key === "tagsAll") || (key === "tagsAny") ) say("tag", entry);
      if ( ["damageType"].includes(key) ) say("damage", entry);
      if ( key === "damageTypes" ) say("damage", entry);
      if ( key === "conditionId" ) say("condition", entry);
      if ( ["slug", "statuses"].includes(key) && /effects$/.test(path) ) say("status", entry);
      if ( (key === "ability") && !/^options/.test(at) ) say("ability", entry);
      if ( (key === "capability") || (key === "resourceId") ) say("spent", entry);
      if ( (key === "status") && (path === "transform") ) say("status", entry);
      if ( OPEN.has(key) && (key !== "options") ) continue;
      const choice = /^configuration(?:\.options)?\.effects$/.test(path);
      if ( (key === "ruleElements") || (key === "sourceRules") || (key === "rollOutcomes") || ((key === "rules") && Array.isArray(entry)) ) (Array.isArray(entry) ? entry : []).forEach(rule);
      else if ( (key === "action") && isObject(entry) ) walk(entry, "Action");
      else if ( (key === "definition") && isObject(entry) ) walk(entry, "Action");
      else if ( key === "grantedActions" ) [entry].flat().forEach(granted => { walk(granted?.system?.definition, "Action"); (granted?.system?.ruleElements ?? []).forEach(rule); });
      else if ( (path === "uses.with") && ["damage", "effects", "configuration"].includes(key) ) walk(entry, root, key);
      else if ( choice && CHOICE_PARTS[key] ) walk(entry, root, CHOICE_PARTS[key]);
      else if ( choice && (key === "value") && ["rollModes", "rollOutcomes"].includes(value.key) ) [entry].flat().forEach(rule);
      else if ( choice && (key === "value") && value.key ) walk(entry, root, `save.${value.key}`);
      else walk(entry, root, at);
    }
  }
  for ( const item of items ) {
    if ( item.system?.definition ) walk(item.system.definition, "Action");
    (item.system?.ruleElements ?? []).forEach(rule);
  }
  return words;
}

/** The SRD packs' words: what the engine is known to read, and the conditions, statuses and tags there are. */
export function knownWords() {
  const documents = ["srd-items", "srd-creatures", "srd-classes", "actions"].flatMap(pack => readPack(join(ROOT, "packs", "_source"), pack));
  return wordsOf(documents.flatMap(document => document.items ?? [document]));
}

/**
 * Each save and damage an item's Actions and Triggers deal, and each rule it gives, as text, to tell what it has twice: the
 * Action or rule it is in (`owner`: the parts of one, its options and its area, were written as one), and what must hold for
 * it (`when`: `requires`, a Trigger's condition).
 */
function automationOf(items) {
  const found = [];
  let owner = null;
  const add = (kind, value, when="", where="") => found.push({text: `${kind} ${JSON.stringify(value)}${where}`, owner, when});
  const parts = list => (list ?? []).map(part => [part.expression, part.damageType]);
  const visit = (value, when="") => {
    if ( Array.isArray(value) ) return value.forEach(entry => visit(entry, when));
    if ( !isObject(value) ) return;
    const asked = [value.requires, ...((value.type === "Trigger") ? [value.data?.triggerPredicate, value.data?.eventPredicate, value.data?.predicate] : [])]
      // Attunement, which the layer adds, tells no two apart.
      .filter(predicate => predicate && (predicate.not?.equals?.path !== "owner.system.attunement"));
    if ( asked.length ) when += JSON.stringify(asked);
    if ( value.save?.ability ) add("a save", [value.save.ability, value.save.dc?.value ?? value.save.dc?.valueExpression, parts(value.damage), (value.effects ?? []).map(effect => effect.conditionId ?? (effect.ruleElements ?? []).map(textOfRule)), value.push, value.ends], when);
    // An effect's `amount.damage` lists damage types.
    else if ( isObject(value.damage?.[0]) && !value.attack ) add("damage", parts(value.damage), when);
    Object.values(value).forEach(entry => visit(entry, when));
  };
  const seen = new Set(), worn = new Set(), textOfRule = rule => JSON.stringify([{...rule.data, label: null}, rule.predicate ?? null]);
  for ( const item of items ) {
    owner = item;
    visit(item.system?.definition);
    for ( const rule of item.system?.ruleElements ?? [] ) {
      if ( seen.has(rule.id) || (rule.type === "GrantResource") ) continue;
      seen.add(rule.id);
      owner = rule;
      if ( rule.data?.action ) visit(rule);
      if ( rule.type === "Trigger" ) continue;
      // An Action's own rule is that Action's only: twice when its holder has it too.
      if ( item.type !== "action" ) worn.add(textOfRule(rule));
      const own = (item.type === "action") && !worn.has(textOfRule(rule));
      add(`a ${rule.type}`, JSON.parse(textOfRule(rule)), "", own ? ` on "${item.name}"` : "");
    }
  }
  return found;
}
/** What two owners have alike, but for two that each ask something else first: they were written for different cases. */
const twice = list => new Set(list.filter((entry, index) => list.slice(0, index).some(other => (other.text === entry.text) && (other.owner !== entry.owner)
  && !(other.when && entry.when && (other.when !== entry.when)))).map(({text}) => text));

/** What an entry does to one item: `{errors, checks, sheet, hand, items}`. */
export function checkEntry(document, source, entry, known) {
  const applied = applyEntry(document, source, entry);
  if ( !applied.ok ) return {errors: applied.problems, checks: [], sheet: [], hand: [], items: []};
  const {items} = applied.result, checks = [];
  const was = wordsOf(source.items), said = wordsOf(items);
  const fresh = kind => [...(said[kind] ?? [])].filter(word => !was[kind]?.has(word));
  const have = kind => new Set([...(known[kind] ?? []), ...(was[kind] ?? [])]);
  const shapes = new Set([...have("shape")].map(sameArea));
  const silent = new Set(lintsOf(source.items));
  checks.push(...lintsOf(items).filter(text => !silent.has(text)));
  // Every rule's own predicate is read.
  for ( const word of fresh("shape") ) if ( !shapes.has(sameArea(word)) && !ALSO_READ.has(sameArea(word)) && !/^\w+:predicate$/.test(word) ) checks.push(`no SRD rule has "${word.replace(":", " ")}": is it read there?`);
  for ( const word of fresh("fact") ) if ( !have("fact").has(word) && !ALSO_FACTS.test(word.replace(/\{\{[\w-]+\}\}/g, "x")) ) checks.push(`no SRD rule reads the fact "${word}"`);
  const tags = new Set([...have("tag"), ...have("given"), ...(said.given ?? [])]);
  for ( const word of fresh("tag") ) if ( !tags.has(word) && !ALSO_TAGS.test(word) ) checks.push(`nothing is tagged "${word}"`);
  for ( const kind of Object.keys(said).filter(key => key.startsWith("domain:")) ) for ( const word of fresh(kind) ) {
    const [group, own] = word.split("."), like = have(kind);
    const each = (["save", "check"].includes(group) && (ABILITIES.includes(own) || Object.hasOwn(WILDPATH.SKILLS, own))) || ["attack", "damage"].includes(group) || (kind === "domain:Proficiency" && ["save", "tool"].includes(group)) || /^attack(?:ed)?\.(?:melee|ranged)$/.test(word);
    if ( !like.has(word) && !each && !ALSO_DOMAINS[kind.slice(7)]?.test(word) ) checks.push(`no SRD ${kind.slice(7)} applies to "${word}"`);
  }
  for ( const word of fresh("event") ) if ( !have("event").has(word) && !ALSO_EVENTS.has(word) ) checks.push(`no SRD Trigger answers "${word}"`);
  for ( const word of fresh("kind") ) if ( !have("kind").has(word) ) checks.push(`no SRD Trigger is of the kind "${word}"`);
  const statuses = new Set([...Object.keys(WILDPATH.CONDITIONS), ...(known.status ?? []), ...(known.asked ?? []), ...(said.status ?? [])]);
  // `@{item}-{{mode}}` is any of its choice's (bindChoice).
  const bound = [...statuses].filter(status => status.includes("{{")).map(status => new RegExp(`^${status.split(/\{\{[^{}]*\}\}/).join(".+")}$`));
  for ( const word of fresh("condition") ) if ( !Object.hasOwn(WILDPATH.CONDITIONS, word) ) checks.push(`"${word}" is no condition (${Object.keys(WILDPATH.CONDITIONS).join(", ")})`);
  for ( const word of fresh("asked") ) if ( !statuses.has(word) && !bound.some(status => status.test(word)) ) checks.push(`nothing gives the status "${word}"`);
  for ( const word of fresh("damage") ) if ( !DAMAGE_TYPES.includes(word) && !/^\{\{/.test(word) ) checks.push(`"${word}" is no damage type`);
  for ( const word of fresh("ability") ) if ( ![...ABILITIES, "spellcasting"].includes(word) && !/^\{\{/.test(word) ) checks.push(`"${word}" is no ability (${ABILITIES.join(", ")})`);
  const pools = new Set([...(said.pool ?? []), ...(known.pool ?? []), ...Object.values(ECONOMY_CAPABILITIES), ...Object.keys(WILDPATH.RESOURCES), "healing", "temporaryHealth"]);
  for ( const word of said.spent ?? [] ) if ( !pools.has(word) && !/^(?:spell-slot|hit-dice|hit-die\.d\d+)\b|^\{\{/.test(word) && !(was.spent?.has(word) && !(word.startsWith("@"))) ) checks.push(`nobody grants the pool "${word}" it spends or reads`);
  // `withPool` destroys the other Actions of a pool, which it knows by its grant.
  if ( !JSON.stringify(items).includes('"withPool":true') ) for ( const word of said.pool ?? [] ) if ( was.spent?.has(word) && !said.spent?.has(word) ) checks.push(`nothing spends its converted pool "${word}" any more: take it away ({"id", "remove": true})`);
  const doubled = twice(automationOf(source.items));
  for ( const text of twice(automationOf(items)) ) if ( !doubled.has(text) ) checks.push(`it has this twice: ${text.slice(0, 200)}`);

  const gapsOf = list => new Set(list.flatMap(item => [...(item.system?.definition ? builderGaps(item.system.definition, {abilities: ABILITIES}) : []), ...ruleGaps(item.system?.ruleElements ?? [], {abilities: ABILITIES})].map(gap => `${item.name}: ${gap}`)));
  // Read as on an item without attunement: what the layer adds for it (authored.mjs, whenAttuned) is not its author's.
  const free = structuredClone({ok: true, notes: source.notes, items: source.items});
  for ( const item of free.items ) if ( item.type === "gear" ) item.system.attunement = "";
  const plainItems = applyEntry({...document, system: {...document.system, attunement: ""}}, free, entry).result?.items ?? items;
  const before = gapsOf(source.items);
  const hand = items.filter(item => (item.type === "action") && item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated"))).map(item => `"${item.name}" is still by hand`);
  return {errors: [], checks: [...new Set(checks)], sheet: [...gapsOf(plainItems)].filter(gap => !before.has(gap)), hand: [...hand, ...applied.dropped.map(note => `note gone: ${note}`)], items};
}

/** The whole report on a file's entries, `dump` authored-work.mjs's; `errors` counts what would be refused. */
export function checkEntries(entries, dump, {known, only=null, explain=false, lang={}}={}) {
  const documents = new Map(dump.map(({document, items, notes}) => [document._id, [document, {ok: true, items, notes}]]));
  const lines = [], ids = new Set();
  let errors = 0;
  for ( const entry of entries ) {
    const own = Array.isArray(entry?.ids) ? entry.ids : [];
    const names = own.map(id => documents.get(id)?.[0].name ?? id);
    if ( only && !names.some(name => name.toLowerCase().includes(only.toLowerCase())) ) continue;
    const found = {errors: own.length ? [] : ["no ids"], checks: [], sheet: [], hand: []};
    let shown = null;
    for ( const id of own ) {
      if ( ids.has(id) ) found.errors.push(`${id} has two entries`);
      ids.add(id);
      const [document, source] = documents.get(id) ?? [];
      if ( !document ) { found.errors.push(`no item ${id} in the dump`); continue; }
      if ( entry.textHash !== document.textHash ) found.errors.push(`textHash is not this text's (${document.textHash})`);
      const result = checkEntry(document, source, entry, known);
      for ( const key of Object.keys(found) ) found[key].push(...result[key].map(text => unnamed(text, document.name)));
      shown ??= result.items.length ? result.items : null;
    }
    const kinds = Object.entries({error: found.errors, check: found.checks, sheet: found.sheet, "by hand": found.hand});
    errors += found.errors.length ? 1 : 0;
    lines.push(`${found.errors.length ? "REFUSED" : found.checks.length ? "CHECK" : "OK"}  ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`);
    for ( const [kind, texts] of kinds ) for ( const text of new Set(texts) ) lines.push(`  ${kind}: ${text}`);
    if ( explain ) for ( const item of shown ?? [] ) {
      const rules = (item.system.ruleElements ?? []).map(rule => `${rule.type}${rule.data?.event ? ` on ${rule.data.event}` : ""}`);
      lines.push(`  ${item.type} "${item.name}"${rules.length ? ` [${rules.join(", ")}]` : ""}`);
      const summaries = [["", item.system.definition], ...(item.system.ruleElements ?? []).filter(rule => rule.data?.action).map(rule => [`${rule.data.event}: `, rule.data.action])];
      for ( const [at, definition] of summaries ) if ( definition ) lines.push(`    ${at}${summarizeActionDefinition(definition, key => lang[key] ?? key).map(([label, text]) => `${label}: ${text}`).join("; ")}`);
    }
  }
  return {lines, errors};
}

const flatten = (value, prefix="") => Object.entries(value).flatMap(([key, entry]) => (isObject(entry) ? flatten(entry, `${prefix}${key}.`) : [[`${prefix}${key}`, entry]]));

if ( process.argv[1] && (import.meta.url === pathToFileURL(process.argv[1]).href) ) {
  const [file, ...rest] = process.argv.slice(2);
  const option = name => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
  if ( !file || !option("--items") ) throw new Error("Usage: authored-check.mjs <authored file> --items <converted-items dump> [--only <text of a name>] [--explain]");
  const {items: dump} = JSON.parse(readFileSync(option("--items"), "utf8"));
  const entries = entriesOf(file);
  const {lines, errors} = checkEntries(entries, dump, {known: knownWords(), only: option("--only"), explain: rest.includes("--explain"),
    lang: Object.fromEntries(flatten(JSON.parse(readFileSync(join(ROOT, "lang", "en.json"), "utf8"))))});
  console.log([...lines, `${entries.length} entries, ${errors} refused`].join("\n"));
  process.exitCode = errors ? 1 : 0;
}
