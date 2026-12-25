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
const hasDice = value => some(value, entry => entry.type === "dice");
const asksConditions = value => some(value, entry => (entry.hasCondition ?? entry.missingCondition) != null);
const listed = value => [value ?? []].flat();

/** What a rule says of an event before it answers it. */
const asked = data => [data.match, data.triggerPredicate, data.eventPredicate, data.predicate];
const isTrigger = kind => ({type, data}) => (type === "Trigger") && ((data.kind ?? "automation") === kind);
const reaction = isTrigger("reaction"), automation = isTrigger("automation");
const domainsOf = data => listed(data.domains ?? data.domain).map(String);

/** Rules read without their creature's conditions (actor.mjs passes its other readers `conditions`). */
const NO_CONDITIONS = ["AbilityScore", "GrantLight", "GrantLanguage", "GrantResource", "Suppress"];
/** Facts of a roll that a rule's reader does not pass on (WildPathActor#getStatistic, #getExtraDamage): RollMode sees them all. */
const UNREAD_FACTS = {Modifier: /^(?:attack|save|check|event|environment|target\w*|to(?:Source|Target)|in(?:Sun|Bright)[lL]ight)(?:\.|$)/,
  ExtraDamage: /^(?:save|check|event|environment|target\w*|to(?:Source|Target)|in(?:Sun|Bright)[lL]ight)(?:\.|$)/};
/** Statistics read with no tags of the Action: a save's and a check's Modifier know their ability and skill, the others nothing. */
const UNTAGGED = /^(?:save|check|initiative|concentration|defense|speed|resources)(?:\.|$)/;
const OWN_TAGS = new Set([...Object.keys(WILDPATH.ABILITIES), ...Object.keys(WILDPATH.SKILLS)]);
/** Statistics whose dice are rolled; elsewhere only a Modifier's number counts. */
const ROLLED = /^(?:attack|save|check|concentration|healing\.received)(?:\.|$)/;
/** Statistics an aura's Modifier joins: those worked out for a roll, not those prepared with its creature. */
const AURA_STATISTICS = /^(?:attack|damage|save|check|concentration|defense|healing(?!\.received))(?:\.|$)/;
/** RollMode domains nobody reads: a d20's Advantage is asked for by melee or ranged, or by ability. */
const UNREAD_ROLL_MODES = /^attack(?:ed)?\.(?:weapon|spell|unarmed)$/;
/** Tags an attack's Advantage is not judged with: only its Action's own tags are, and none on an attack made as a reaction. */
const NOT_ATTACK_TAGS = /^(?:melee|ranged|weapon|spell-attack|unarmed|finesse|light|heavy|thrown|two-handed|versatile|reach|loading|str|dex|con|int|wis|cha|might|agility|fortitude|intellect|wits|presence|opportunity|attack|attack:.*)$/;
/** Events with a reaction window, which automatic Triggers never see. */
const REACTION_EVENTS = ["action.declared", "attack.roll", "attack.hit", "attack.miss", "check.succeeded", "save.roll", "save.success", "save.failure", "damage.applied", "damage.reduced", "push.applied"];
const AUTOMATION_EVENTS = ["turn.started", "turn.ended", "rest.completed", "damage.taken", "creature.dropped", "creature.died", "pool.changed", "action.completed", "action.cast", "effect.applied", "effect.ended", "time.elapsed"];

/** What a choice's or an option's `effects` can do (action-configuration.mjs, applyConfigurationEffect); another type is ignored. */
const CHOICE_EFFECTS = ["addCost", "add-cost", "cost", "scaleDamage", "scale-damage", "scaleHealing", "scale-healing", "scaleTargets", "scale-targets", "scaleArea", "scale-area", "spendAmount", "spend-amount", "restore", "replace-cost",
  "add-effects", "add-to-effect", "weapon-mastery", "set-range", "set-check", "set-save", "add-tags", "scale-duration", "set-duration", "replaceDamageType", "setDamageType", "replace-damage-type", "set-damage-type", "keepEffect", "keep-effect",
  "bindChoice", "bind-choice", "decline", "remove-components", "empower-damage", "maximize-damage", "add-source-damage", "add-damage", "add-healing", "require-level"];

/** A row: `rule` judges `{type, data, predicate}`, `definition` judges `(definition, by)`, `by` the Trigger's data that runs it, or null. */
export const LINTS = [
  {says: "a reaction reads data.triggerPredicate: its data.predicate is ignored, and it is offered every time", rule: value => reaction(value) && (value.data.predicate != null)},
  {says: "a reaction never sees this event: make it kind \"automation\"", rule: value => reaction(value) && AUTOMATION_EVENTS.includes(value.data.event)},
  {says: "an automatic Trigger never sees this event: make it kind \"reaction\"", rule: value => automation(value) && REACTION_EVENTS.includes(value.data.event)},
  {says: "data.policy is only read beside an inline data.action", rule: value => reaction(value) && value.data.policy && !value.data.action},
  {says: "an automatic Trigger does not read once, onceKey, ownTurn, whileStatus, whileFeature or policy: say it in its predicate, or spend a pool", rule: value => automation(value)
    && ["once", "onceKey", "ownTurn", "whileStatus", "whileFeature", "policy"].some(key => value.data[key] != null)},
  {says: "only an automatic Trigger reads around, actsFor, every and endsEffect", rule: value => reaction(value) && ["around", "actsFor", "every", "endsEffect"].some(key => value.data[key] != null)},
  {says: "around.includeSelf does nothing beside anchor \"trigger-target\", whose creature is in it already", rule: ({data}) => data.around?.includeSelf && (data.around.anchor === "trigger-target")},
  {says: "what is dealt is tagged damage:<type> only on damage.applied before it is dealt (match.phase \"before\") and on damage.reduced; elsewhere the tag is its Action's own, as most spells have: ask event.data.damageTypes.<n> on damage.applied", rule: value => reaction(value) && tagsOf(asked(value.data)).some(tag => /^damage:/.test(tag))
    && !((value.data.event === "damage.reduced") || ((value.data.event === "damage.applied") && (value.data.match?.phase === "before")) || (value.data.event === "action.declared"))},
  {says: "damage.applied has no d20 (event.data.attackResults): ask on attack.hit", rule: value => reaction(value) && (value.data.event === "damage.applied") && reads(asked(value.data), "event.data.attackResults")},
  {says: "an attack.hit or attack.miss has no damage yet (event.data.damageTypes): ask on damage.applied", rule: value => reaction(value) && ["attack.hit", "attack.miss"].includes(value.data.event) && reads(asked(value.data), "event.data.damageTypes")},
  {says: "it is read without its creature's conditions, so hasCondition never holds and missingCondition always does: put the rule in the effect itself", rule: ({type, predicate, data}) => NO_CONDITIONS.includes(type) && asksConditions([predicate, data.predicate])},
  {says: "no roll reads Advantage from this domain: attack, attack.melee, attack.ranged or attack.<ability>", rule: ({type, data}) => (type === "RollMode") && domainsOf(data).some(domain => UNREAD_ROLL_MODES.test(domain))},
  {says: "an attack's Advantage is not judged with these tags: use the domain (attack.ranged, attacked.melee, attack.agility), or the fact attack.opportunity", rule: ({type, data, predicate}) => (type === "RollMode")
    && domainsOf(data).some(domain => /^attack/.test(domain)) && tagsOf([predicate, data.predicate]).some(tag => NOT_ATTACK_TAGS.test(tag))},
  {says: "a save is tagged damage:<type> only when its Action is, as most spells are: say in byHand that breaths, items and traps are not", rule: ({type, data, predicate}) => ["RollMode", "RollOutcome", "Modifier", "TestOffer"].includes(type)
    && listed(data.domains ?? data.domain ?? data.tests).some(domain => /^(?:save|imposed\.save)/.test(domain)) && tagsOf([predicate, data.predicate, data.tagsAll]).some(tag => /^damage:/.test(tag))},
  {says: "an Aura passes only Modifier, RollMode and ConditionImmunity rules on: use a CarriedArea whose effect ends as it is left", rule: ({type, data}) => (type === "Aura")
    && listed(data.rules ?? data.ruleElements).some(rule => !["Modifier", "RollMode", "ConditionImmunity"].includes(normalizeRuleElementType(rule?.type)))},
  {says: "an Aura's Modifier counts on rolls and AC, not on what its creature has prepared (speed, resources, initiative, dc)", rule: ({type, data}) => (type === "Aura")
    && listed(data.rules ?? data.ruleElements).some(rule => (normalizeRuleElementType(rule?.type) === "Modifier") && domainsOf(rule.data ?? {}).some(domain => !AURA_STATISTICS.test(domain)))},
  {says: "a Modifier's dice are only rolled on attack, save, check and healing.received (extra damage dice are an ExtraDamage)", rule: ({type, data}) => (type === "Modifier") && domainsOf(data).some(domain => !ROLLED.test(domain)) && hasDice(data.valueExpression ?? data.value)},
  {says: "it is read without this fact of the roll: a Modifier sees none, an ExtraDamage only attack.*; a RollMode sees them all", rule: ({type, data, predicate}) => UNREAD_FACTS[type] && reads([predicate, data.predicate, data.value, data.valueExpression, data.expression], UNREAD_FACTS[type])},
  {says: "a save's or check's Modifier sees no tags but its ability and skill (none on AC, speed and the like): use a RollMode, or say it in byHand", rule: ({type, data, predicate}) => (type === "Modifier")
    && domainsOf(data).some(domain => UNTAGGED.test(domain)) && tagsOf([predicate, data.predicate]).some(tag => !OWN_TAGS.has(tag))},
  {says: "an attack is not tagged weapon here (it is on a reaction's event): use the domain attack.weapon or damage.weapon", rule: ({type, data, predicate}) => ["Modifier", "ExtraDamage", "RollOutcome"].includes(type)
    && domainsOf(data).some(domain => /^(?:attack|damage)/.test(domain)) && tagsOf([predicate, data.predicate]).some(tag => /^(?:weapon|attack|attack:.*)$/.test(tag))},
  {says: "an automatic Trigger does not know {self}: it is always its own creature's event", rule: value => automation(value) && JSON.stringify(asked(value.data)).includes("{self}")},
  {says: "an automatic Trigger's event has no phase but \"after\"", rule: value => automation(value) && !["after", undefined, null].includes(value.data.match?.phase)},

  {says: "an area's duration can't be dice: it gets none, and stays (bind a choice, or roll it as an effect)", definition: ({area, summon}) => [area, summon?.area].some(own => hasDice(own?.persistence?.duration))},
  {says: "ends.summons ends the summoned creature it targets: range special, targeting single", definition: ({ends, targeting}) => ends?.summons && ["self", "none"].includes(targeting?.type ?? targeting ?? "none")},
  {says: `a choice's effects are ${CHOICE_EFFECTS.filter(type => !/[A-Z]/.test(type)).join(", ")}: another type is ignored`, definition: ({configuration}) => listed(configuration)
    .flatMap(choice => [choice, ...listed(choice?.options)]).some(own => listed(own?.effects).some(effect => !CHOICE_EFFECTS.includes(effect?.type ?? effect?.kind)))},
  {says: "keepEffect keeps effects and damage: healing it names is always given, but in a draw", definition: ({configuration, healing, draw}) => { if ( draw ) return false; const ids = new Set(listed(healing).map(entry => entry?.id).filter(Boolean));
    return listed(configuration).flatMap(choice => [choice, ...listed(choice?.options)]).some(own => listed(own?.effects).some(effect => /^keep-?effect$/i.test(effect?.type ?? "") && listed(effect.effectIds).some(id => ids.has(id)))); }},
  {says: "a choice is only written into effects, a lasting area, uses and the rider: here its {{...}} stays", definition: ({configuration, damage, healing, save, costs, push, attack, ends}) => listed(configuration)
    .some(choice => choice?.id && JSON.stringify([damage, healing, save, costs, push, attack, ends]).includes(`{{${choice.id}}}`))},
  {says: "it spends a chosen amount and is offered with none left: requires {poolLeft: \"<pool>\"}", definition: (definition, by) => chosenPools(definition).some(pool => !some([definition.requires, ...(by ? asked(by) : [])], entry => listed(entry.poolLeft).includes(pool)))},
  {says: "an automatic Trigger does not read its Action's requires: put it in the Trigger's predicate", definition: (definition, by) => by && ((by.kind ?? "automation") === "automation") && definition.requires},
  {says: "a rider changes the Action a reaction answers: here there is none", definition: (definition, by) => definition.rider && by && ((by.kind ?? "automation") === "automation")},
  {says: "rider.reduceDamage comes before the damage is dealt: match.phase \"before\" on damage.applied", definition: ({rider}, by) => rider?.reduceDamage && by && !((by.event === "damage.applied") && (by.match?.phase === "before"))},
  {says: "rider.reduceDamage takes from the whole hit: add match.notTagsAny with every other damage:<type>, and name mixed hits in byHand", definition: ({rider}, by) => rider?.reduceDamage && by
    && [by.match, by.triggerPredicate].some(value => some(value, entry => [...listed(entry.tagsAny), ...listed(entry.tagsAll)].some(tag => /^damage:/.test(tag)))) && !some(asked(by), entry => listed(entry.notTagsAny).some(tag => /^damage:/.test(tag)))},
  {says: "a radial area with range self can be placed anywhere: use an emanation (it moves with its user), or range ranged with normal 0 (placed on its user, and stays)", definition: ({area, range}) => (area?.shape === "radial") && (range?.type === "self") && !Number.isFinite(Number(range.distance?.value ?? undefined))}
];

/** The pools an Action spends a chosen amount of, and pays no fixed amount of besides. */
function chosenPools(definition) {
  const paid = JSON.stringify(definition.costs ?? null);
  // One that may be nothing (`min: 0`) is rightly offered with an empty pool.
  return listed(definition.configuration).filter(choice => choice?.min !== 0).flatMap(choice => listed(choice?.effects)).filter(effect => (effect?.type === "spendAmount") && effect.resourceId)
    .map(effect => effect.resourceId).filter(pool => !paid.includes(JSON.stringify(pool)));
}

/** Keys the engine's normalizer leaves out of a definition: `effects.0.endsWhen` on a condition's row. */
function droppedKeys(definition) {
  const made = normalizeActionDefinition(definition), dropped = [];
  const compare = (raw, kept, at) => { if ( isObject(raw) && isObject(kept) ) dropped.push(...Object.keys(raw).filter(key => (raw[key] != null) && !(key in kept)).map(key => `${at}${key}`)); };
  compare(definition, made, "");
  for ( const key of ["targeting", "range", "area"] ) compare(definition[key], made[key], `${key}.`);
  for ( const key of ["damage", "healing", "effects"] ) listed(definition[key]).forEach((entry, index) => compare(entry, made[key]?.[index], `${key}.${index}.`));
  return dropped;
}

/** Every shape in converted Items that does nothing, `<Item>: <where>: <what is wrong>`. */
export function lintsOf(items) {
  const found = new Set();
  let at = "";
  const visitRule = (value, owner) => {
    const rule = {type: normalizeRuleElementType(value.type), data: value.data ?? {}, predicate: value.predicate}, was = at;
    at = `${owner}: ${value.type}${rule.data.event ? ` on ${rule.data.event}` : ""}`;
    for ( const lint of LINTS ) if ( lint.rule?.(rule) ) found.add(`${at}: ${lint.says}`);
    const {action, ...data} = rule.data;
    if ( isObject(action) ) visitDefinition(action, (rule.type === "Trigger") ? rule.data : null);
    visit(data);
    at = was;
  };
  const visitDefinition = (definition, by) => {
    for ( const lint of LINTS ) if ( lint.definition?.(definition, by) ) found.add(`${at}: ${lint.says}`);
    for ( const key of droppedKeys(definition) ) found.add(`${at}: ${key} is not read there${/^effects\..*endsWhen$/.test(key) ? ": a condition's is metadata.endsWhen" : ""}`);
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
    for ( const rule of item.system?.ruleElements ?? [] ) visitRule(rule, item.name);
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
