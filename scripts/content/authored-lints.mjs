import {WILDPATH} from "../../module/config.mjs";
import {EFFECT_ENDINGS} from "../../module/helpers/action-builder.mjs";
import {CREATURE_SIZE_ORDER, EFFECT_ENDS_WHEN, normalizeActionDefinition} from "../../module/helpers/action-definitions.mjs";
import {ALIGNMENTS, ALIGNMENT_WORDS} from "../../module/helpers/creature-facts.mjs";
import {CREATURE_TYPE_IDS, DAMAGE_DOMAINS} from "../../module/helpers/rule-builder.mjs";
import {normalizeRuleElementType} from "../../module/helpers/rule-elements.mjs";

/**
 * Shapes the engine takes and silently does nothing with (or not what they say), each a row of LINTS found in the pilot of the
 * authored rules (content-packs.md "Authored rules"). A row whose reader learns to read the shape is deleted, or loses the word
 * from its list. The SRD packs, whose shapes work, have next to none of them (test/authored.test.mjs): that keeps a row honest.
 */

const isObject = value => Boolean(value) && (typeof value === "object") && !Array.isArray(value);
/** Whether `test(object)` holds for `value` or any object in it. */
export const some = (value, test) => (Array.isArray(value) ? value.some(entry => some(entry, test)) : isObject(value) && (test(value) || Object.values(value).some(entry => some(entry, test))));
const tagsOf = value => { const found = []; some(value, entry => { found.push(...[entry.tagsAny ?? [], entry.tagsAll ?? [], entry.notTagsAny ?? []].flat()); return false; }); return found; };
/** Whether `test` holds for a path that `value` reads. */
const readsPath = (value, test) => some(value, entry => [entry.path, entry.valuesPath].some(path => (typeof path === "string") && test(path)));
const reads = (value, start) => readsPath(value, path => ((start instanceof RegExp) ? start.test(path) : path.startsWith(start)));
const asksConditions = value => some(value, entry => (entry.hasCondition ?? entry.missingCondition) != null);
const listed = value => [value ?? []].flat();

/** What a rule says of an event before it answers it. */
const asked = data => [data.match, data.triggerPredicate, data.eventPredicate, data.predicate];
const isTrigger = kind => ({type, data}) => (type === "Trigger") && ((data.kind ?? "automation") === kind);
const reaction = isTrigger("reaction"), automation = isTrigger("automation");
const domainsOf = data => listed(data.domains ?? data.domain).map(String);

/** Facts of a roll that a rule's reader does not pass on, by the domain it is on (WildPathActor#getStatistic's `context`): RollMode sees them all. */
const ROLL_FACTS = [[/^(?:attack|attacked|damage)(?:\.|$)/, /^(?:attack|environment|in(?:Sun|Bright)[lL]ight|enemiesWithin)(?:\.|$)/], [/^save(?:\.|$)/, /^(?:save|environment|in(?:Sun|Bright)[lL]ight)(?:\.|$)/],
  [/^check(?:\.|$)/, /^(?:check|environment|in(?:Sun|Bright)[lL]ight)(?:\.|$)/], [/^(?:initiative$|defense\.)/, /^(?:environment|in(?:Sun|Bright)[lL]ight)(?:\.|$)/]];
const ROLL_FACT = /^(?:attack|save|check|event|environment|enemiesWithin|target\w*|to(?:Source|Target)|in(?:Sun|Bright)[lL]ight)(?:\.|$)/;
/** Whether a rule on `domain` asks a fact of the roll its reader does not pass on. */
const asksUnread = (domain, value) => { const seen = ROLL_FACTS.find(([on]) => on.test(domain))?.[1];
  return some(value, entry => [entry.path, entry.valuesPath].some(path => (typeof path === "string") && ROLL_FACT.test(path) && !seen?.test(path))); };
/** Statistics read with no tags of the Action. */
const UNTAGGED = /^(?:initiative|perceived|passive|concentration|speed|resources|temporaryHealth|fall|pushed)(?:\.|$)/;
/** Tags no attack has where its rules are read (attackTags): some are on a reaction's event only. An unarmed strike's own tag `unarmed` is there. */
const NOT_ATTACK_TAGS = /^(?:weapon|spell-attack|str|dex|con|int|wis|cha|opportunity|attack|attack:.*)$/;
/** Events an Action opens a reaction window on (REACTION_STAGE_BY_TIMING), which automatic Triggers never see. */
export const REACTION_EVENTS = ["action.declared", "attack.hit", "attack.miss", "check.succeeded", "check.failed", "damage.applied", "damage.reduced", "push.applied"];
/** Events an Action's result only records: no window opens on them, and no automatic Trigger runs. */
const RECORDED_EVENTS = ["attack.roll", "save.roll", "save.success", "save.failure"];
const AUTOMATION_EVENTS = ["initiative.rolled", "turn.started", "turn.ended", "rest.completed", "damage.taken", "damage.subjected", "creature.dropped", "summon.ended", "gear.equipped", "gear.attuned", "creature.died", "creature.downed", "fall.landed", "round.started", "round.ended", "healing.received", "pool.changed", "test.resolved", "deathSave.resolved", "action.completed", "action.cast", "action.received", "effect.applied", "effect.ended", "time.elapsed"];

/** What `around.on: "others"` answers of another creature (the automation dispatcher's). */
const OTHERS_EVENTS = ["turn.started", "turn.ended", "creature.died", "creature.downed", "healing.received"];

/** What only some events tell (`event.data.<fact>`, a creature's own in its `relations`); any other tells nothing there, and its predicate is false. */
const DAMAGE_EVENTS = ["damage.applied", "damage.taken", "damage.subjected", "creature.dropped", "action.completed"];
const EVENT_FACTS = {dice: DAMAGE_EVENTS, damageByType: DAMAGE_EVENTS, hostile: ["creature.dropped"], targetSubtype: ["creature.dropped", "summon.ended"], targetAlignment: ["creature.dropped", "summon.ended"], reason: ["summon.ended"], becameBloodied: ["damage.subjected"], round: ["turn.started", "turn.ended", "round.started", "round.ended"], worldTime: ["time.elapsed"], feet: ["fall.landed"], landedOn: ["fall.landed"], endedBy: ["effect.ended"], hitsOnTarget: ["action.completed", "action.received"], missesOnTarget: ["action.completed", "action.received"],
  total: ["test.resolved", "deathSave.resolved", "check.succeeded", "check.failed"], ...Object.fromEntries(["ability", "skill", "concentration", "dropped", "doubles"].map(fact => [fact, ["test.resolved"]])), test: ["test.resolved", "pool.changed"], rolled: ["pool.changed"],
  success: ["test.resolved", "deathSave.resolved"], natural: ["test.resolved", "deathSave.resolved", "initiative.rolled"], margin: ["test.resolved", "deathSave.resolved", "check.failed"], ...Object.fromEntries(["successes", "failures", "stable"].map(fact => [fact, ["deathSave.resolved"]])), died: ["deathSave.resolved", "form.dropped"], action: REACTION_EVENTS,
  reducers: ["damage.reduced"], healing: ["action.completed"], ...Object.fromEntries(["amount", "overheal", "healer", "hitDice"].map(fact => [fact, ["healing.received"]])), self: ["healing.received", "action.received"]};
/** Tags an Action has where rules select it (actionTags), which a reaction's event does not carry: it has the definition's own, and what its attack shows. */
const NOT_EVENT_TAGS = /^(?:id|attack|cost|range):/;
const eventFact = path => (/^event\.data\.(?:relations\.\{self\}\.)?(\w+)/.exec(path)?.[1]);
/** Facts of one of a few words: compared with another, they never hold. */
const FACT_WORDS = [[/^event\.data\.test$/, ["check", "save", "attack"]], [/^event\.data\.ability$/, Object.keys(WILDPATH.ABILITIES)], [/^event\.data\.skill$/, Object.keys(WILDPATH.SKILLS)], [/^event\.data\.reason$/, ["dropped", "left"]],
  [/^event\.data\.endedBy$/, [...EFFECT_ENDS_WHEN, ...EFFECT_ENDINGS, "repeatSave"]], [/(?:^|\.)(?:target|source|attacker|saver)Type$/, [...CREATURE_TYPE_IDS, "object"]], [/(?:^|\.)(?:details\.a|(?:target|source|attacker|saver)A)lignment$/, [...ALIGNMENTS, ...ALIGNMENT_WORDS]], [/^(?:attack\.(?:target|attacker)|save\.saver)Size$/, CREATURE_SIZE_ORDER]];
const neverSaid = value => some(value, ({equals, oneOf}) => [equals && [equals.path, [equals.value]], oneOf && [oneOf.path, listed(oneOf.values)]].some(asks => { const words = asks && FACT_WORDS.find(([path]) => path.test(asks[0]))?.[1];
  return words && asks[1].some(word => (typeof word === "string") && !word.includes("{{") && !words.includes(word)); }));
/** `value` without the rules it gives: those answer events of their own. */
const withoutRules = value => (Array.isArray(value) ? value.map(withoutRules) : isObject(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "ruleElements").map(([key, entry]) => [key, withoutRules(entry)])) : value);
/** Whether a count of creatures in `value` (a `creature-count` value or a `creatureCount` predicate) passes `test`. */
const countsCreatures = (value, test) => some(value, entry => ((entry.type === "creature-count") && test(entry)) || (isObject(entry.creatureCount) && test(entry.creatureCount)));
const readsDice = value => readsPath(value, path => eventFact(path) === "dice");
/** The components a choice's or an option's effects name (action-configuration.mjs, matchingDamageComponents). One that spends an amount may name none on purpose: it only spends. */
const namedComponents = ({configuration}) => listed(configuration).flatMap(choice => [choice, ...listed(choice?.options)]).flatMap(own => listed(own?.effects))
  .filter(effect => !/^spend-?amount$/i.test(effect?.type ?? "")).flatMap(effect => listed(effect?.componentIds ?? effect?.components ?? effect?.componentId ?? effect?.selector?.componentIds));

/** What a choice's or an option's `effects` can do (action-configuration.mjs, applyConfigurationEffect); another type is ignored. */
export const CHOICE_EFFECTS = ["addCost", "add-cost", "cost", "scaleDamage", "scale-damage", "scaleHealing", "scale-healing", "scaleTargets", "scale-targets", "scaleArea", "scale-area", "scalePush", "scale-push", "spendAmount", "spend-amount", "restore", "replace-cost",
  "add-effects", "add-to-effect", "weapon-mastery", "set-range", "act-from", "set-check", "set-save", "add-tags", "scale-duration", "set-duration", "replaceDamageType", "setDamageType", "replace-damage-type", "set-damage-type", "keepEffect", "keep-effect",
  "bindChoice", "bind-choice", "decline", "remove-components", "empower-damage", "maximize-damage", "add-source-damage", "add-damage", "add-healing", "require-level"];

/** What an event is matched by (automation-events.mjs, eventMatches): another key is ignored. */
const MATCH_KEYS = ["type", "phase", "actorId", "sourceActorId", "sourceTokenId", "notSourceTokenId", "targetActorId", "targetActorIdsAny", "targetActorIdsAll", "targetTokenId", "tagsAny", "tagsAll", "notTagsAny"];
/** Whether an automatic Trigger runs a definition (`by`, its data). */
const runs = by => Boolean(by) && ((by.kind ?? "automation") === "automation");
/** Whether a reaction (its data) answers damage before it is dealt. */
const beforeDamage = data => (data.event === "damage.applied") && (data.match?.phase === "before");
/** A rider's amounts, rolled by riderRoll: dice, a constant, or a table of them. */
const RIDER_AMOUNTS = ["attackPenalty", "reduceDamage", "damagePenalty", "missChance"];
/** The Action's own rows and those its choices add. */
const rowsOf = (definition, key) => [definition, ...listed(definition.configuration).flatMap(choice => [choice, ...listed(choice?.options)]).flatMap(own => listed(own?.effects))].flatMap(own => listed(own?.[key])).filter(isObject);

/** A row: `rule` judges `{type, data, predicate}`, `definition` judges `(definition, by, answers)`, `by` the data of the Trigger it is written in, or null, and `answers` those of every Trigger that runs it, its own Item's too. */
export const LINTS = [
  {says: "a reaction reads only the first of data.triggerPredicate, data.eventPredicate and data.predicate: write one", rule: value => reaction(value)
    && (["triggerPredicate", "eventPredicate", "predicate"].filter(key => value.data[key] != null).length > 1)},
  {says: "a reaction never sees this event: make it kind \"automation\"", rule: value => reaction(value) && AUTOMATION_EVENTS.includes(value.data.event)},
  {says: "an automatic Trigger never sees this event: make it kind \"reaction\"", rule: value => automation(value) && REACTION_EVENTS.includes(value.data.event)},
  {says: `no Trigger sees this event, reaction or automatic: a reaction answers ${REACTION_EVENTS.join(", ")} or a movement`, rule: ({type, data}) => (type === "Trigger") && RECORDED_EVENTS.includes(data.event)},
  {says: "data.policy is only read beside an inline data.action", rule: value => reaction(value) && value.data.policy && !value.data.action},
  {says: "an automatic Trigger does not read once, onceKey, ownTurn, whileStatus, whileFeature or policy: say it in its predicate, or spend a pool", rule: value => automation(value)
    && ["once", "onceKey", "ownTurn", "whileStatus", "whileFeature", "policy"].some(key => value.data[key] != null)},
  {says: `around.on "others" answers only another creature's ${OTHERS_EVENTS.join(", ")}`, rule: value => automation(value) && (value.data.around?.on === "others") && !OTHERS_EVENTS.includes(value.data.event)},
  {says: "only an automatic Trigger reads around, actsFor, every, at, rounds and endsEffect", rule: value => reaction(value) && ["around", "actsFor", "every", "at", "rounds", "endsEffect"].some(key => value.data[key] != null)},
  {says: "around.includeSelf does nothing beside anchor \"trigger-target\", whose creature is in it already", rule: ({data}) => data.around?.includeSelf && (data.around.anchor === "trigger-target")},
  {says: "what is dealt is tagged damage:<type> only on damage.applied before it is dealt (match.phase \"before\") and on damage.reduced; elsewhere the tag is its Action's own, as most spells have: ask event.data.damageTypes.<n> on damage.applied", rule: value => reaction(value) && tagsOf(asked(value.data)).some(tag => /^damage:/.test(tag))
    && !((value.data.event === "damage.reduced") || ((value.data.event === "damage.applied") && (value.data.match?.phase === "before")) || (value.data.event === "action.declared"))},
  {says: "damage.applied has no d20 (event.data.attackResults): ask on attack.hit", rule: value => reaction(value) && (value.data.event === "damage.applied") && reads(asked(value.data), "event.data.attackResults")},
  {says: "an attack.hit or attack.miss has no damage yet (event.data.damageTypes): ask on damage.applied", rule: value => reaction(value) && ["attack.hit", "attack.miss"].includes(value.data.event) && reads(asked(value.data), "event.data.damageTypes")},
  {says: "a reaction's event never carries id:, attack:, cost: or range: tags: ask melee, ranged, weapon or spell on attack.hit, attack.miss and damage, event.data.attacks on action.declared, or the Action itself by event.data.action.id", rule: value => reaction(value)
    && tagsOf(asked(value.data)).some(tag => NOT_EVENT_TAGS.test(tag))},
  {says: "it is read without its creature's conditions, so hasCondition never holds and missingCondition always does: put the rule in the effect itself", rule: ({type, predicate, data}) => (type === "Suppress") && asksConditions([predicate, data.predicate])},
  {says: "no attack has these tags here (they are on a reaction's event): use the domain (attack.weapon, damage.spell), or the fact attack.opportunity", rule: ({type, data, predicate}) => ["RollMode", "Modifier", "ExtraDamage", "RollOutcome"].includes(type)
    && domainsOf(data).some(domain => /^(?:attack|damage|defense)/.test(domain)) && tagsOf([predicate, data.predicate]).some(tag => NOT_ATTACK_TAGS.test(tag))},
  {says: "it is read without this fact of the roll: on attack and damage a bonus sees attack.*, on a save save.*, on a check check.*, on these, Initiative and Armor Class where it stands, and elsewhere none; a RollMode sees them all", rule: ({type, data, predicate}) => ["Modifier", "ExtraDamage"].includes(type)
    && domainsOf(data).some(domain => asksUnread(domain, [predicate, data.predicate, data.value, data.valueExpression, data.expression]))},
  {says: "only an attack's rules know a target to count creatures around (around: \"target\"): a Modifier, RollMode, RollOutcome or ExtraDamage on attack, attacked or damage; an Action's own numbers count around its user", rule: ({type, data, predicate}) =>
    countsCreatures([predicate, withoutRules({...data, action: null})], ({around}) => around === "target") && !(["RollMode", "Modifier", "ExtraDamage", "RollOutcome"].includes(type)
      ? domainsOf(data).every(domain => /^(?:attack|attacked|damage)(?:\.|$)/.test(domain) && (domain !== "damage.received")) : (type === "Aura")),
  definition: definition => countsCreatures(withoutRules(definition), ({around}) => around === "target")},
  {says: "only a rule an Aura gives has a bearer (related or actsFor \"bearer\"): put it among the Aura's ruleElements", rule: ({data, predicate, ofAura}) => !ofAura
    && (some([predicate, withoutRules(data)], entry => entry.creature === "bearer") || (data.actsFor === "bearer"))},
  {says: "creatures around it are not counted for what is worked out before a roll (Speed, maximums, pools, senses, armor), as no move works it out again: count them in a rule on a roll, in requires or in a Trigger", rule: ({type, data, predicate}) =>
    (["GrantResource", "GrantMovement", "GrantSense", "ArmorClass", "AbilityScore"].includes(type) || ((type === "Modifier") && domainsOf(data).some(domain => /^(?:resources|movement|speed)(?:\.|$)/.test(domain))))
      && countsCreatures([predicate, data], () => true)},
  {says: "a Modifier on Initiative, Concentration, Speed, resources, `perceived`, passive scores, `temporaryHealth.received`, a fall and a push sees no tags: say it in byHand", rule: ({type, data, predicate}) => (type === "Modifier")
    && domainsOf(data).some(domain => UNTAGGED.test(domain)) && tagsOf([predicate, data.predicate]).length},
  {says: "an automatic Trigger does not know {self}: it is always its own creature's event", rule: value => automation(value) && JSON.stringify(asked(value.data)).includes("{self}")},
  {says: "an automatic Trigger's event has no phase but \"after\"", rule: value => automation(value) && !["after", undefined, null].includes(value.data.match?.phase)},
  {says: `match reads only ${MATCH_KEYS.join(", ")}: ask for anything else in the predicate (not the target itself: not toTarget.{self}.self)`, rule: ({type, data}) => (type === "Trigger") && isObject(data.match) && Object.keys(data.match).some(key => !MATCH_KEYS.includes(key))},
  {says: "around.affects is \"others\" or \"enemies\", and anything else acts on everyone: for allies write targeting.notHostile in the Action, or a CarriedArea that affects allies", rule: ({type, data}) => (type === "Trigger") && ![undefined, null, "others", "enemies"].includes(data.around?.affects)},
  {says: `ignore-resistance, lower-immunity and ignore-immunity are read on ${DAMAGE_DOMAINS.join(", ")} only, and on damage.received for what its own creature has lost (not ignore-reduction); the types go in damageTypes`, rule: ({type, data}) => (type === "RollOutcome") && /^(?:ignore|lower)-/.test(data.outcome)
    && domainsOf(data).some(domain => !DAMAGE_DOMAINS.includes(domain) && ((domain !== "damage.received") || (data.outcome === "ignore-reduction")))},
  {says: "a RollOutcome is not read on initiative, nor evasion and none-on-success on a check: name only the domains it is for", rule: ({type, data}) => (type === "RollOutcome")
    && domainsOf(data).some(domain => /^initiative(?:\.|$)/.test(domain) || (["evasion", "none-on-success"].includes(data.outcome) && /^check(?:\.|$)/.test(domain)))},
  {says: "a Modifier's number is its value or valueExpression, and its kind modifierType: without a number it never counts", rule: ({type, data}) => (type === "Modifier") && [data.value, data.valueExpression, data.expression].every(value => value == null)},
  {says: `its event does not tell this fact: ${Object.entries(EVENT_FACTS).map(([fact, events]) => `${fact} is told by ${events.join(", ")}`).join("; ")}`, rule: ({type, data}) => (type === "Trigger") && readsPath(asked(data), path => { const fact = eventFact(path);
    return Object.hasOwn(EVENT_FACTS, fact ?? "") && !EVENT_FACTS[fact].includes(data.event); })},
  {says: "this fact never has that value: event.data.test is check, save or attack, event.data.reason dropped or left, event.data.endedBy an endsWhen value or repeatSave, and an ability, a skill, a size, an alignment or a creature type is one of this system's ids", rule: ({data, predicate}) => neverSaid([predicate, asked(data)])},
  {says: "a reaction does not know firstTurn or damaged: for its first turn write data.ownTurn with the predicate round 1", rule: value => reaction(value) && readsPath(asked(value.data), path => /^(?:firstTurn|damaged)$/.test(path))},
  {says: "only a reaction knows round, sourceTurn, targetType, targetSubtype, sourceType, sourceSubtype, their alignments and targetHealth: ask event.data here, or firstTurn", rule: value => automation(value) && readsPath(asked(value.data), path => /^(?:(?:round|sourceTurn)$|(?:target|source)(?:(?:Sub)?[tT]ype|Alignment)$|targetHealth\.)/.test(path))},
  {says: "a roll's rule does not know this: firstTurn, the subtypes, the alignments and movedToward are attack.<fact> here, round attack.round, and damaged, toTarget and toSource are not told", rule: ({type, data, predicate}) => ["RollMode", "Modifier", "ExtraDamage", "RollOutcome"].includes(type)
    && readsPath([predicate, data.predicate], path => /^(?:firstTurn|damaged|round|(?:target|source)(?:(?:Sub)?[tT]ype|Alignment)|to(?:Source|Target)\..*)$/.test(path))},
  {says: "a reach is only ever made longer: a total of 0 or less does nothing", rule: ({type, data}) => (type === "Modifier") && domainsOf(data).some(domain => ["reach", "reach.touch"].includes(domain)) && (Number(data.value ?? data.valueExpression?.value ?? 1) <= 0)},
  {says: "the tag \"opportunity\" cannot select a reach: an Opportunity Attack has its weapon's", rule: ({type, data, predicate}) => (type === "Modifier") && domainsOf(data).includes("reach") && tagsOf([predicate, data.predicate]).includes("opportunity")},
  {says: "around.condition needs around.from: \"it\" (bound by it), \"them\" (binding it) or \"either\"; without one it reaches nobody", rule: ({type, data}) => (type === "Trigger") && data.around?.condition && !["it", "them", "either"].includes(data.around.from)},
  {says: "around.affects \"enemies\" beside anchor \"trigger-target\" is the enemies of the creature in its middle, not yours", rule: ({data}) => (data.around?.anchor === "trigger-target") && (data.around.affects === "enemies")},

  {says: "ends.summons and ends.control act on the summoned creature it targets: range special, targeting single (or targeting self: every one of its user's)", definition: ({ends, targeting}) => (ends?.summons || ends?.control) && ["none"].includes(targeting?.type ?? targeting ?? "none")},
  {says: `a choice's effects are ${CHOICE_EFFECTS.filter(type => !/[A-Z]/.test(type)).join(", ")}: another type is ignored`, definition: ({configuration}) => listed(configuration)
    .flatMap(choice => [choice, ...listed(choice?.options)]).some(own => listed(own?.effects).some(effect => !CHOICE_EFFECTS.includes(effect?.type ?? effect?.kind)))},
  {says: "a choice is only written into effects, a lasting area, uses, the rider and ends: here its {{...}} stays", definition: ({configuration, damage, healing, save, costs, push, attack, check, restores, targetPools}) => listed(configuration)
    .some(choice => choice?.id && JSON.stringify([damage, healing, save, costs, push, attack, check, restores, targetPools]).includes(`{{${choice.id}}}`))},
  {says: "it spends a chosen amount and is offered with none left: requires {poolLeft: \"<pool>\"}", definition: (definition, by) => chosenPools(definition).some(pool => !some([definition.requires, ...(by ? asked(by) : [])], entry => listed(entry.poolLeft?.pool ?? entry.poolLeft).includes(pool)))},
  {says: "an automatic Trigger does not read its Action's requires: put it in the Trigger's predicate", definition: (definition, by) => by && ((by.kind ?? "automation") === "automation") && definition.requires},
  {says: "requires does not know this: round and the subtypes are read by a reaction", definition: ({requires}) => readsPath(requires, path => /^(?:round|(?:target|source)Subtype)$/.test(path))},
  {says: "a rider changes the Action a reaction answers: here there is none", definition: (definition, by) => definition.rider && by && ((by.kind ?? "automation") === "automation")},
  {says: "rider.reduceDamage comes before the damage is dealt: match.phase \"before\" on damage.applied", definition: ({rider}, by) => rider?.reduceDamage && by && !((by.event === "damage.applied") && (by.match?.phase === "before"))},
  {says: "wouldDrop, healthComing and saveSuccess are told of damage before it is dealt: match.phase \"before\" on damage.applied", rule: value => reaction(value) && !beforeDamage(value.data)
    && readsPath(asked(value.data), path => ["wouldDrop", "healthComing", "saveSuccess"].includes(eventFact(path)))},
  {says: "rider.leaveAt and rider.redirectDamage come before the damage is dealt: match.phase \"before\" on damage.applied", definition: ({rider}, by) => (rider?.leaveAt || rider?.redirectDamage) && (by?.event === "damage.applied") && !beforeDamage(by)},
  {says: "rider.critical answers a hit before its damage is rolled: attack.hit", definition: ({rider}, by) => rider?.critical && by && (by.event !== "attack.hit")},
  {says: "rider.reduceDamage takes from the whole hit: give it types, or add match.notTagsAny with every other damage:<type>, and name mixed hits in byHand", definition: ({rider}, by) => rider?.reduceDamage && !rider.reduceDamage.types && by
    && [by.match, by.triggerPredicate].some(value => some(value, entry => [...listed(entry.tagsAny), ...listed(entry.tagsAll)].some(tag => /^damage:/.test(tag)))) && !some(asked(by), entry => listed(entry.notTagsAny).some(tag => /^damage:/.test(tag)))},
  {says: "lostOnHit ends only a binding on the ammunition fired, and a weapon is never that: list stacks of ammunition too (optionsFrom {type: \"gear\", kinds: []}, or kinds [\"other\"])", definition: ({enchant, configuration}) => listed(enchant?.effects).some(effect => effect?.lostOnHit)
    && listed(configuration).some(({id, optionsFrom} = {}) => (id === enchant.choiceId) && ((optionsFrom?.type === "weapons") || ((optionsFrom?.type === "gear") && listed(optionsFrom.kinds).length && !listed(optionsFrom.kinds).includes("other"))))},
  {says: "a radial area with range self can be placed anywhere: use an emanation (it moves with its user), or range ranged with normal 0 (placed on its user, and stays)", definition: ({area, range}) => (area?.shape === "radial") && (range?.type === "self") && !Number.isFinite(Number(range.distance?.value ?? undefined))},
  {says: "a healing or sourceDamage row's predicate is never read: use a choice that keeps the row, or a second Trigger", definition: definition => ["healing", "sourceDamage"].some(key => rowsOf(definition, key).some(row => row.predicate))},
  {says: "targeting multiple that is required takes exactly count targets: add refinementPolicy {minSelections: 1} for \"up to\"; if it must be exactly that many, say minSelections so", definition: ({targeting}, by) => !runs(by) && (targeting?.type === "multiple") && (targeting.required !== false) && (targeting.count != null) && (targeting.count !== 1) && !targeting.repeatable && (targeting.refinementPolicy?.minSelections == null)},
  {says: "an automatic Trigger does not read count alone, and acts on every creature it reaches: leave it out (or write 20 or more) for all of them, or add refinementPolicy {minSelections: 1} for \"up to\"", definition: ({targeting}, by) => runs(by) && (targeting?.type === "multiple") && (targeting.count != null) && (targeting.count !== 1) && !(targeting.count >= 20) && !targeting.refinementPolicy},
  {says: "targeting.notSelf on an area refuses the whole use when its user stands in it: use refinementPolicy {requiresSelection: true}, or an emanation, which leaves its user out", definition: ({targeting, area}, by) => !by && targeting?.notSelf && (targeting.type === "area") && (area?.shape !== "emanation")},
  {says: "a reaction places no area and does not teleport its user: give its Action a tag and answer it with an action.completed Trigger and around, or give a short effect that a free Action requires", definition: (definition, by) => (by?.kind === "reaction") && (definition.area || definition.teleport)},
  {says: "a rider's dice are one dice term, a table of them, or an amount without dice; dice in a sum or a share give nothing: put the rest in bonus or multiply", definition: ({rider}) => RIDER_AMOUNTS.some(key => { const amount = rider?.[key]?.dice;
    return ((amount?.type === "table") ? Object.values(amount.rows ?? {}) : [amount]).some(own => isObject(own) && (own.type !== "dice") && some(own, entry => entry.type === "dice")); })},
  {says: "it reads what the damage dice show, which is not always known, and then the Action does not resolve: ask event.data.dice in its Trigger's predicate too", definition: (definition, by, answers) => readsDice(withoutRules(definition)) && answers.some(own => !readsDice(asked(own)))},
  {says: "replacesAttack replaces no attack when a Trigger runs the Action", definition: ({replacesAttack}, by, answers) => replacesAttack && answers.length > 0},
  {says: "a rider's push moves the creature the reaction answers for: write push.self on an Action", definition: ({rider}) => rider?.push?.self},
  {says: "a choice names a component (componentIds) that this Action does not have, so nothing of it changes", definition: definition => { const names = namedComponents(definition);
    return names.length > 0 && names.some(id => (typeof id === "string") && !some(definition, entry => entry.id === id)); }}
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
  let at = "", ofAura = false;
  const visitRule = (value, owner) => {
    const rule = {type: normalizeRuleElementType(value.type), data: value.data ?? {}, predicate: value.predicate, ofAura}, was = at;
    at = `${owner}: ${value.type}${rule.data.event ? ` on ${rule.data.event}` : ""}`;
    for ( const lint of LINTS ) if ( lint.rule?.(rule) ) found.add(`${at}: ${lint.says}`);
    const {action, ...data} = rule.data;
    ofAura = false;
    if ( isObject(action) ) visitDefinition(action, (rule.type === "Trigger") ? rule.data : null);
    ofAura = rule.type === "Aura";
    visit(data);
    [at, ofAura] = [was, rule.ofAura];
  };
  const visitDefinition = (definition, by, answers=by ? [by] : []) => {
    for ( const lint of LINTS ) if ( lint.definition?.(definition, by, answers) ) found.add(`${at}: ${lint.says}`);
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
    if ( item.system?.definition ) visitDefinition(item.system.definition, null, (item.system.ruleElements ?? []).filter(rule => (rule.type === "Trigger") && !rule.data?.action).map(rule => rule.data ?? {}));
    for ( const rule of item.system?.ruleElements ?? [] ) visitRule(rule, item.name);
  }
  return [...found, ...unseenStatuses(items), ...unheardTags(items), ...lostMarks(items), ...unchangedWalks(items), ...emptiedPools(items)];
}

/**
 * Walking Speed is the movement maximum: a Modifier on `speed` (or `speed.walk`) alone reaches only granted Speeds, while
 * `speed.multiplier`, `speed.minimum` and `speed.dash` (and their walking kinds) reach it too (data/actor/base.mjs).
 */
function unchangedWalks(items) {
  const found = new Set();
  const visit = (value, name) => {
    if ( Array.isArray(value) ) {
      const domains = value.filter(rule => normalizeRuleElementType(rule?.type) === "Modifier").flatMap(rule => domainsOf(rule.data ?? {}));
      // One rule for each of the two, side by side, is as good as one for both.
      if ( domains.some(domain => ["speed", "speed.walk"].includes(domain)) && !domains.includes("resources.movement.max") ) found.add(`${name}: Modifier: on "speed" alone it does not change walking Speed, which is resources.movement.max: name both domains`);
    }
    if ( value && (typeof value === "object") ) for ( const entry of Object.values(value) ) visit(entry, name);
  };
  for ( const item of items ) visit(item.system, item.name);
  return found;
}

/** Triggers on the end of the gear (put away, unattuned) that ask or spend a pool only gear grants: it has no maximum by then. An Action's own grant stays. */
function emptiedPools(items) {
  const grantedBy = test => new Set(items.filter(test).flatMap(item => item.system?.ruleElements ?? []).filter(rule => rule.type === "GrantResource").map(rule => rule.data.resourceId));
  const kept = grantedBy(item => item.type !== "gear"), lost = [...grantedBy(item => item.type === "gear")].filter(pool => !kept.has(pool)), found = new Set();
  // What it asks to hold: `not` asks for another end.
  const held = value => (Array.isArray(value) ? value.map(held) : isObject(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "not").map(([key, entry]) => [key, held(entry)])) : value);
  for ( const item of lost.length ? items : [] ) some(item.system, ({type, data}) => {
    if ( (type !== "Trigger") || (data?.event !== "effect.ended") ) return false;
    const asks = held(asked(data)), text = JSON.stringify([asks, withoutRules(data.action)]);
    if ( some(asks, ({equals, oneOf}) => [equals, oneOf].some(ask => (ask?.path === "event.data.endedBy") && [ask.value, ...listed(ask.values)].some(value => ["itemGone", "itemLost"].includes(value)))) )
      for ( const pool of lost ) if ( text.includes(JSON.stringify(pool)) ) found.add(`${item.name}: Trigger on effect.ended: only gear grants its pool "${pool}", which is empty once that gear is put away or unattuned: let an Action spend it too, which brings the grant`);
    return false;
  });
  return found;
}

/**
 * `ends.statuses` ends an effect with every other its use gave that creature (effectGroupKey), so a mark given beside it (a
 * cooldown: an effect with no rules and a length of its own) goes too.
 */
function lostMarks(items) {
  const ended = new Set(), found = [];
  const known = row => [row.slug, row.conditionId, ...listed(row.statuses)].filter(Boolean);
  some(items, entry => { if ( !entry.ends?.instead ) for ( const status of listed(entry.ends?.statuses) ) ended.add(status); return false; });
  if ( ended.size ) some(items, entry => {
    const rows = listed(entry.effects).filter(isObject), hit = rows.find(row => known(row).some(status => ended.has(status)));
    const mark = hit && rows.find(row => (row !== hit) && (row.type === "effect") && !listed(row.ruleElements).length && !listed(row.grantedActions).length
      && (row.duration || row.restsLeft) && ((row.appliesTo ?? "") === (hit.appliesTo ?? "")) && !known(row).some(status => ended.has(status)));
    if ( mark ) found.push(`${entry.label ?? entry.id ?? "an Action"}: ends.statuses ends "${mark.slug ?? mark.name}" too, given by the same use: to keep it, tag the other effect (metadata.tags) and end that by ends.tags`);
    return false;
  });
  return new Set(found);
}

/**
 * Tags only Actions have that a rule never hears of: `action.completed` is not raised for one that an automatic Trigger or an
 * area runs, and a `reach` Modifier lengthens no Action written in a Trigger or an effect.
 */
function unheardTags(items) {
  const given = [];
  // `at`: "own", an Action Item's own; "run", by an automatic Trigger or an area; "written", anywhere else.
  const visit = (value, at) => {
    if ( Array.isArray(value) ) return value.forEach(entry => visit(entry, at));
    if ( !isObject(value) ) return;
    if ( Array.isArray(value.tags) ) given.push(...value.tags.map(tag => [tag, at]));
    for ( const [key, entry] of Object.entries(value) ) {
      if ( (key === "grantedActions") || (value.type === "Trigger") ) visit(entry, runs(value.type === "Trigger" && value.data) ? "run" : "written");
      else if ( isObject(entry?.persistence) ) { const {triggers, ...others} = entry.persistence; visit(triggers, "run"); visit(others, at); }
      else visit(entry, at);
    }
  };
  for ( const item of items ) { visit(item.system?.definition, "own"); visit(item.system?.ruleElements, "written"); }
  // One it must not have (`notTagsAny`) is rightly there to keep a Trigger from its own Action.
  const wanted = asks => [asks?.tagsAny ?? [], asks?.tagsAll ?? []].flat();
  const only = (tag, places) => given.some(([own]) => own === tag) && given.every(([own, at]) => (own !== tag) || places.includes(at));
  return items.flatMap(item => (item.system?.ruleElements ?? []).flatMap(({type, data={}, predicate}) => {
    if ( (type === "Trigger") && (data.event === "action.completed") ) return wanted(data.match).filter(tag => only(tag, ["run"])).map(tag => `${item.name}: Trigger on action.completed: only an Action that a Trigger or an area runs is tagged "${tag}", and none of those raises action.completed`);
    if ( (type === "Modifier") && domainsOf(data).includes("reach") ) return wanted(predicate).filter(tag => only(tag, ["run", "written"])).map(tag => `${item.name}: Modifier: only an Action written in a Trigger or an effect is tagged "${tag}", and none of those is lengthened`);
    return [];
  }));
}

/** Reactions waiting for a status that a reaction to the same Action's start gives: Triggers are collected once, as it starts. */
function unseenStatuses(items) {
  const triggers = items.flatMap(item => (item.system?.ruleElements ?? []).filter(rule => (rule.type === "Trigger") && (rule.data?.kind === "reaction")).map(({data}) => [item, data]));
  const given = new Set(triggers.filter(([, data]) => data.event === "action.declared").flatMap(([, data]) => listed(data.action?.effects).flatMap(effect => [effect?.slug, ...listed(effect?.statuses)])).filter(Boolean));
  return triggers.filter(([, data]) => (data.event !== "action.declared") && listed(data.whileStatus).some(status => given.has(status)))
    .map(([item, data]) => `${item.name}: Trigger on ${data.event}: whileStatus is read as the Action starts, so it does not see what an action.declared reaction to that Action gives`);
}
