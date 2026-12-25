import {WILDPATH} from "../../module/config.mjs";
import {normalizeActionDefinition} from "../../module/helpers/action-definitions.mjs";
import {normalizeRuleElementType} from "../../module/helpers/rule-elements.mjs";

/**
 * Shapes the engine takes and silently does nothing with (or not what they say), each a row of LINTS found in the pilot of the
 * authored rules (content-packs.md "Authored rules"). A row whose reader learns to read the shape is deleted, or loses the word
 * from its list. The SRD packs, whose shapes work, have next to none of them (test/authored.test.mjs): that keeps a row honest.
 */

const isObject = value => Boolean(value) && (typeof value === "object") && !Array.isArray(value);
/** Whether `test(object)` holds for `value` or any object in it. */
const some = (value, test) => (Array.isArray(value) ? value.some(entry => some(entry, test)) : isObject(value) && (test(value) || Object.values(value).some(entry => some(entry, test))));
const tagsOf = value => { const found = []; some(value, entry => { found.push(...[entry.tagsAny ?? [], entry.tagsAll ?? [], entry.notTagsAny ?? []].flat()); return false; }); return found; };
const reads = (value, start) => some(value, entry => [entry.path, entry.valuesPath].some(path => (typeof path === "string") && ((start instanceof RegExp) ? start.test(path) : path.startsWith(start))));
const asksConditions = value => some(value, entry => (entry.hasCondition ?? entry.missingCondition) != null);
const listed = value => [value ?? []].flat();

/** What a rule says of an event before it answers it. */
const asked = data => [data.match, data.triggerPredicate, data.eventPredicate, data.predicate];
const isTrigger = kind => ({type, data}) => (type === "Trigger") && ((data.kind ?? "automation") === kind);
const reaction = isTrigger("reaction"), automation = isTrigger("automation");
const domainsOf = data => listed(data.domains ?? data.domain).map(String);

/** Facts of a roll that a rule's reader does not pass on, by the domain it is on (WildPathActor#getStatistic's `context`): RollMode sees them all. */
const ROLL_FACTS = [[/^(?:attack|attacked|damage)(?:\.|$)/, /^(?:attack|environment|in(?:Sun|Bright)[lL]ight|enemiesWithin)(?:\.|$)/], [/^save(?:\.|$)/, /^(?:save|environment|in(?:Sun|Bright)[lL]ight)(?:\.|$)/]];
const ROLL_FACT = /^(?:attack|save|check|event|environment|enemiesWithin|target\w*|to(?:Source|Target)|in(?:Sun|Bright)[lL]ight)(?:\.|$)/;
/** Whether a rule on `domain` asks a fact of the roll its reader does not pass on. */
const asksUnread = (domain, value) => { const seen = ROLL_FACTS.find(([on]) => on.test(domain))?.[1];
  return some(value, entry => [entry.path, entry.valuesPath].some(path => (typeof path === "string") && ROLL_FACT.test(path) && !seen?.test(path))); };
/** Statistics read with no tags of the Action: a check's Modifier knows its ability and skill, the others nothing. */
const UNTAGGED = /^(?:check|initiative|concentration|defense|speed|resources)(?:\.|$)/;
const OWN_TAGS = new Set([...Object.keys(WILDPATH.ABILITIES), ...Object.keys(WILDPATH.SKILLS)]);
/** Tags no attack has where its rules are read (attackTags): some are on a reaction's event only. An unarmed strike's own tag `unarmed` is there. */
const NOT_ATTACK_TAGS = /^(?:weapon|spell-attack|str|dex|con|int|wis|cha|opportunity|attack|attack:.*)$/;
/** Events an Action opens a reaction window on (REACTION_STAGE_BY_TIMING), which automatic Triggers never see. */
export const REACTION_EVENTS = ["action.declared", "attack.hit", "attack.miss", "check.succeeded", "damage.applied", "damage.reduced", "push.applied"];
/** Events an Action's result only records: no window opens on them, and no automatic Trigger runs. */
const RECORDED_EVENTS = ["attack.roll", "save.roll", "save.success", "save.failure"];
const AUTOMATION_EVENTS = ["initiative.rolled", "turn.started", "turn.ended", "rest.completed", "damage.taken", "creature.dropped", "summon.ended", "creature.died", "pool.changed", "action.completed", "action.cast", "effect.applied", "effect.ended", "time.elapsed"];

/** What a choice's or an option's `effects` can do (action-configuration.mjs, applyConfigurationEffect); another type is ignored. */
export const CHOICE_EFFECTS = ["addCost", "add-cost", "cost", "scaleDamage", "scale-damage", "scaleHealing", "scale-healing", "scaleTargets", "scale-targets", "scaleArea", "scale-area", "scalePush", "scale-push", "spendAmount", "spend-amount", "restore", "replace-cost",
  "add-effects", "add-to-effect", "weapon-mastery", "set-range", "set-check", "set-save", "add-tags", "scale-duration", "set-duration", "replaceDamageType", "setDamageType", "replace-damage-type", "set-damage-type", "keepEffect", "keep-effect",
  "bindChoice", "bind-choice", "decline", "remove-components", "empower-damage", "maximize-damage", "add-source-damage", "add-damage", "add-healing", "require-level"];

/** What an event is matched by (automation-events.mjs, eventMatches): another key is ignored. */
const MATCH_KEYS = ["type", "phase", "actorId", "sourceActorId", "sourceTokenId", "notSourceTokenId", "targetActorId", "targetActorIdsAny", "targetActorIdsAll", "targetTokenId", "tagsAny", "tagsAll", "notTagsAny"];
/** Whether an automatic Trigger runs a definition (`by`, its data). */
const runs = by => Boolean(by) && ((by.kind ?? "automation") === "automation");
/** A rider's amounts, rolled by riderRoll: dice, a constant, or a table of them. */
const RIDER_AMOUNTS = ["attackPenalty", "reduceDamage", "damagePenalty", "missChance"];
/** The Action's own rows and those its choices add. */
const rowsOf = (definition, key) => [definition, ...listed(definition.configuration).flatMap(choice => [choice, ...listed(choice?.options)]).flatMap(own => listed(own?.effects))].flatMap(own => listed(own?.[key])).filter(isObject);

/** A row: `rule` judges `{type, data, predicate, onAction}` (`onAction`: it is one of an Action's own rules), `definition` judges `(definition, by)`, `by` the Trigger's data that runs it, or null. */
export const LINTS = [
  {says: "a reaction reads only the first of data.triggerPredicate, data.eventPredicate and data.predicate: write one", rule: value => reaction(value)
    && (["triggerPredicate", "eventPredicate", "predicate"].filter(key => value.data[key] != null).length > 1)},
  {says: "a reaction never sees this event: make it kind \"automation\"", rule: value => reaction(value) && AUTOMATION_EVENTS.includes(value.data.event)},
  {says: "an automatic Trigger never sees this event: make it kind \"reaction\"", rule: value => automation(value) && REACTION_EVENTS.includes(value.data.event)},
  {says: `no Trigger sees this event, reaction or automatic: a reaction answers ${REACTION_EVENTS.join(", ")} or a movement`, rule: ({type, data}) => (type === "Trigger") && RECORDED_EVENTS.includes(data.event)},
  {says: "data.policy is only read beside an inline data.action", rule: value => reaction(value) && value.data.policy && !value.data.action},
  {says: "an automatic Trigger does not read once, onceKey, ownTurn, whileStatus, whileFeature or policy: say it in its predicate, or spend a pool", rule: value => automation(value)
    && ["once", "onceKey", "ownTurn", "whileStatus", "whileFeature", "policy"].some(key => value.data[key] != null)},
  {says: "only an automatic Trigger reads around, actsFor, every and endsEffect", rule: value => reaction(value) && ["around", "actsFor", "every", "endsEffect"].some(key => value.data[key] != null)},
  {says: "around.includeSelf does nothing beside anchor \"trigger-target\", whose creature is in it already", rule: ({data}) => data.around?.includeSelf && (data.around.anchor === "trigger-target")},
  {says: "what is dealt is tagged damage:<type> only on damage.applied before it is dealt (match.phase \"before\") and on damage.reduced; elsewhere the tag is its Action's own, as most spells have: ask event.data.damageTypes.<n> on damage.applied", rule: value => reaction(value) && tagsOf(asked(value.data)).some(tag => /^damage:/.test(tag))
    && !((value.data.event === "damage.reduced") || ((value.data.event === "damage.applied") && (value.data.match?.phase === "before")) || (value.data.event === "action.declared"))},
  {says: "damage.applied has no d20 (event.data.attackResults): ask on attack.hit", rule: value => reaction(value) && (value.data.event === "damage.applied") && reads(asked(value.data), "event.data.attackResults")},
  {says: "an attack.hit or attack.miss has no damage yet (event.data.damageTypes): ask on damage.applied", rule: value => reaction(value) && ["attack.hit", "attack.miss"].includes(value.data.event) && reads(asked(value.data), "event.data.damageTypes")},
  {says: "it is read without its creature's conditions, so hasCondition never holds and missingCondition always does: put the rule in the effect itself", rule: ({type, predicate, data}) => (type === "Suppress") && asksConditions([predicate, data.predicate])},
  {says: "no attack has these tags here (they are on a reaction's event): use the domain (attack.weapon, damage.spell), or the fact attack.opportunity", rule: ({type, data, predicate}) => ["RollMode", "Modifier", "ExtraDamage", "RollOutcome"].includes(type)
    && domainsOf(data).some(domain => /^(?:attack|damage)/.test(domain)) && tagsOf([predicate, data.predicate]).some(tag => NOT_ATTACK_TAGS.test(tag))},
  {says: "a save is tagged damage:<type> only when its Action is, as most spells are: say in byHand that breaths, items and traps are not", rule: ({type, data, predicate}) => ["RollMode", "RollOutcome", "Modifier", "TestOffer"].includes(type)
    && listed(data.domains ?? data.domain ?? data.tests).some(domain => /^(?:save|imposed\.save)/.test(domain)) && tagsOf([predicate, data.predicate, data.tagsAll]).some(tag => /^damage:/.test(tag))},
  {says: "it is read without this fact of the roll: on attack and damage a bonus sees attack.*, on a save save.*, and elsewhere none; a RollMode sees them all", rule: ({type, data, predicate}) => ["Modifier", "ExtraDamage"].includes(type)
    && domainsOf(data).some(domain => asksUnread(domain, [predicate, data.predicate, data.value, data.valueExpression, data.expression]))},
  {says: "a check's Modifier sees no tags but its ability and skill (none on AC, speed and the like): use a RollMode, or say it in byHand", rule: ({type, data, predicate}) => (type === "Modifier")
    && domainsOf(data).some(domain => UNTAGGED.test(domain)) && tagsOf([predicate, data.predicate]).some(tag => !OWN_TAGS.has(tag))},
  {says: "an automatic Trigger does not know {self}: it is always its own creature's event", rule: value => automation(value) && JSON.stringify(asked(value.data)).includes("{self}")},
  {says: "an automatic Trigger's event has no phase but \"after\"", rule: value => automation(value) && !["after", undefined, null].includes(value.data.match?.phase)},
  {says: `match reads only ${MATCH_KEYS.join(", ")}: ask for anything else in the predicate (not the target itself: not toTarget.{self}.self)`, rule: ({type, data}) => (type === "Trigger") && isObject(data.match) && Object.keys(data.match).some(key => !MATCH_KEYS.includes(key))},
  {says: "around.affects is \"others\" or \"enemies\", and anything else acts on everyone: for allies write targeting.notHostile in the Action, or a CarriedArea that affects allies", rule: ({type, data}) => (type === "Trigger") && ![undefined, null, "others", "enemies"].includes(data.around?.affects)},
  {says: "ignore-resistance is read among its creature's rules, never on one Action: write it in ruleElements with the predicate tagsAny hit:@{item}, or ignoreResistance on the damage row", rule: ({type, data, onAction}) => onAction && (type === "RollOutcome") && (data.outcome === "ignore-resistance")},

  {says: "ends.summons ends the summoned creature it targets: range special, targeting single (or targeting self: every one of its user's)", definition: ({ends, targeting}) => ends?.summons && ["none"].includes(targeting?.type ?? targeting ?? "none")},
  {says: `a choice's effects are ${CHOICE_EFFECTS.filter(type => !/[A-Z]/.test(type)).join(", ")}: another type is ignored`, definition: ({configuration}) => listed(configuration)
    .flatMap(choice => [choice, ...listed(choice?.options)]).some(own => listed(own?.effects).some(effect => !CHOICE_EFFECTS.includes(effect?.type ?? effect?.kind)))},
  {says: "keepEffect keeps effects and damage: healing it names is always given, but in a draw", definition: ({configuration, healing, draw}) => { if ( draw ) return false; const ids = new Set(listed(healing).map(entry => entry?.id).filter(Boolean));
    return listed(configuration).flatMap(choice => [choice, ...listed(choice?.options)]).some(own => listed(own?.effects).some(effect => /^keep-?effect$/i.test(effect?.type ?? "") && listed(effect.effectIds).some(id => ids.has(id)))); }},
  {says: "a choice is only written into effects, a lasting area, uses and the rider: here its {{...}} stays", definition: ({configuration, damage, healing, save, costs, push, attack, ends, check, restores}) => listed(configuration)
    .some(choice => choice?.id && JSON.stringify([damage, healing, save, costs, push, attack, ends, check, restores]).includes(`{{${choice.id}}}`))},
  {says: "it spends a chosen amount and is offered with none left: requires {poolLeft: \"<pool>\"}", definition: (definition, by) => chosenPools(definition).some(pool => !some([definition.requires, ...(by ? asked(by) : [])], entry => listed(entry.poolLeft).includes(pool)))},
  {says: "an automatic Trigger does not read its Action's requires: put it in the Trigger's predicate", definition: (definition, by) => by && ((by.kind ?? "automation") === "automation") && definition.requires},
  {says: "a rider changes the Action a reaction answers: here there is none", definition: (definition, by) => definition.rider && by && ((by.kind ?? "automation") === "automation")},
  {says: "rider.reduceDamage comes before the damage is dealt: match.phase \"before\" on damage.applied", definition: ({rider}, by) => rider?.reduceDamage && by && !((by.event === "damage.applied") && (by.match?.phase === "before"))},
  {says: "rider.reduceDamage takes from the whole hit: give it types, or add match.notTagsAny with every other damage:<type>, and name mixed hits in byHand", definition: ({rider}, by) => rider?.reduceDamage && !rider.reduceDamage.types && by
    && [by.match, by.triggerPredicate].some(value => some(value, entry => [...listed(entry.tagsAny), ...listed(entry.tagsAll)].some(tag => /^damage:/.test(tag)))) && !some(asked(by), entry => listed(entry.notTagsAny).some(tag => /^damage:/.test(tag)))},
  {says: "a radial area with range self can be placed anywhere: use an emanation (it moves with its user), or range ranged with normal 0 (placed on its user, and stays)", definition: ({area, range}) => (area?.shape === "radial") && (range?.type === "self") && !Number.isFinite(Number(range.distance?.value ?? undefined))},
  {says: "a damage or healing row's predicate is never read: use an ExtraDamage, a choice that keeps the row, or a second Trigger", definition: definition => ["damage", "healing", "sourceDamage"].some(key => rowsOf(definition, key).some(row => row.predicate))},
  {says: "targeting multiple that is required takes exactly count targets: add refinementPolicy {minSelections: 1} for \"up to\"; if it must be exactly that many, say minSelections so", definition: ({targeting}, by) => !runs(by) && (targeting?.type === "multiple") && (targeting.required !== false) && (targeting.count != null) && (targeting.count !== 1) && !targeting.repeatable && (targeting.refinementPolicy?.minSelections == null)},
  {says: "an automatic Trigger does not read count alone, and acts on every creature it reaches: leave it out for all of them, or add refinementPolicy {minSelections: 1} for \"up to\"", definition: ({targeting}, by) => runs(by) && (targeting?.type === "multiple") && (targeting.count != null) && (targeting.count !== 1) && !targeting.refinementPolicy},
  {says: "targeting.notSelf on an area refuses the whole use when its user stands in it: use refinementPolicy {requiresSelection: true}, or an emanation, which leaves its user out", definition: ({targeting, area}, by) => !by && targeting?.notSelf && (targeting.type === "area") && (area?.shape !== "emanation")},
  {says: "a reaction places no area and does not teleport its user: give its Action a tag and answer it with an action.completed Trigger and around, or give a short effect that a free Action requires", definition: (definition, by) => (by?.kind === "reaction") && (definition.area || definition.teleport)},
  {says: "a rider's dice are dice, a constant or a table of them; anything else gives nothing: put it in bonus", definition: ({rider}) => RIDER_AMOUNTS.some(key => rider?.[key]?.dice != null && !["dice", "constant", "table"].includes(rider[key].dice.type))}
];

/** The pools an Action spends a chosen amount of, and pays no fixed amount of besides. */
function chosenPools(definition) {
  const paid = JSON.stringify(definition.costs ?? null);
  // One that may be nothing (`min: 0`) is rightly offered with an empty pool.
  return listed(definition.configuration).filter(choice => choice?.min !== 0).flatMap(choice => listed(choice?.effects)).filter(effect => (effect?.type === "spendAmount") && effect.resourceId)
    .map(effect => effect.resourceId).filter(pool => !paid.includes(JSON.stringify(pool)));
}

/** Keys the engine's normalizer leaves out of a definition (a condition row's `endsWhen` it keeps, in the row's metadata). */
function droppedKeys(definition) {
  const made = normalizeActionDefinition(definition), dropped = [];
  const compare = (raw, kept, at) => { if ( isObject(raw) && isObject(kept) ) dropped.push(...Object.keys(raw).filter(key => (raw[key] != null) && !(key in kept) && !((key === "endsWhen") && kept.metadata?.endsWhen)).map(key => `${at}${key}`)); };
  compare(definition, made, "");
  for ( const key of ["targeting", "range", "area"] ) compare(definition[key], made[key], `${key}.`);
  for ( const key of ["damage", "healing", "effects"] ) listed(definition[key]).forEach((entry, index) => compare(entry, made[key]?.[index], `${key}.${index}.`));
  return dropped;
}

/** Every shape in converted Items that does nothing, `<Item>: <where>: <what is wrong>`. */
export function lintsOf(items) {
  const found = new Set();
  let at = "";
  const visitRule = (value, owner, onAction=false) => {
    const rule = {type: normalizeRuleElementType(value.type), data: value.data ?? {}, predicate: value.predicate, onAction}, was = at;
    at = `${owner}: ${value.type}${rule.data.event ? ` on ${rule.data.event}` : ""}`;
    for ( const lint of LINTS ) if ( lint.rule?.(rule) ) found.add(`${at}: ${lint.says}`);
    const {action, ...data} = rule.data;
    if ( isObject(action) ) visitDefinition(action, (rule.type === "Trigger") ? rule.data : null);
    visit(data);
    at = was;
  };
  const visitDefinition = (definition, by) => {
    for ( const lint of LINTS ) if ( lint.definition?.(definition, by) ) found.add(`${at}: ${lint.says}`);
    for ( const key of droppedKeys(definition) ) found.add(`${at}: ${key} is not read there`);
    visit(definition);
  };
  const visit = value => {
    if ( Array.isArray(value) ) return value.forEach(visit);
    if ( !isObject(value) ) return;
    for ( const [key, entry] of Object.entries(value) ) {
      if ( ["ruleElements", "sourceRules", "rules"].includes(key) && Array.isArray(entry) ) for ( const rule of entry ) { if ( isObject(rule) ) visitRule(rule, at); }
      else if ( ["action", "definition"].includes(key) && isObject(entry) ) visitDefinition(entry, null);
      else visit(entry);
    }
  };
  for ( const item of items ) {
    at = item.name;
    if ( item.system?.definition ) visitDefinition(item.system.definition, null);
    for ( const rule of item.system?.ruleElements ?? [] ) visitRule(rule, item.name, item.type === "action");
  }
  return [...found, ...unseenStatuses(items)];
}

/** Reactions waiting for a status that a reaction to the same Action's start gives: Triggers are collected once, as it starts. */
function unseenStatuses(items) {
  const triggers = items.flatMap(item => (item.system?.ruleElements ?? []).filter(rule => (rule.type === "Trigger") && (rule.data?.kind === "reaction")).map(({data}) => [item, data]));
  const given = new Set(triggers.filter(([, data]) => data.event === "action.declared").flatMap(([, data]) => listed(data.action?.effects).flatMap(effect => [effect?.slug, ...listed(effect?.statuses)])).filter(Boolean));
  return triggers.filter(([, data]) => (data.event !== "action.declared") && listed(data.whileStatus).some(status => given.has(status)))
    .map(([item, data]) => `${item.name}: Trigger on ${data.event}: whileStatus is read as the Action starts, so it does not see what an action.declared reaction to that Action gives`);
}
