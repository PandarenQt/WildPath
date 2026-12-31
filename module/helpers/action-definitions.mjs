import {ECONOMY_CAPABILITIES, economyResourcesFromActorResources, normalizeActivationCost, resolvePaymentOptions} from "./action-economy.mjs";
import {computeActivationCost} from "./actions.mjs";
import {evaluatePredicate, PREDICATE_CODES} from "./predicates.mjs";
import {VALUE_EXPRESSION_CODES, evaluateValueExpression, fillContextPaths, selectTableRows, withCounts} from "./value-expressions.mjs";
import {RELATED_CREATURES} from "./related-creatures.mjs";
import {
  ATTUNEMENT_STATES,
  DEFAULT_RULE_ELEMENT_REGISTRY,
  RULE_ELEMENT_CODES,
  actionTags,
  validateRuleElementDefinition
} from "./rule-elements.mjs";
import {WILDPATH} from "../config.mjs";
import {diceRerollModifiers, isCompoundRoll, simpleFormulaBounds} from "./rolls.mjs";
import {isStageChange} from "./item-stages.mjs";
import {attackProficient, attackTags, weaponForms, withForcedDamageType, withTypeChanges} from "./combat-statistics.mjs";
import {ATTACK_POOL} from "./click-attack.mjs";
import {withWeaponMastery} from "./weapon-mastery.mjs";
import {effectsFrom, endsOn, shownName, withCarrier, withHiddenName, withSourceDC} from "./effect-sources.mjs";
import {combatTurnKey, movementTracked, movementTurn, readiedCast, readiedFor} from "./combat.mjs";
import {afflictionErrors} from "./contagions.mjs";
import {durationSeconds} from "./combat-timeline.mjs";
import {actsFromIssues, canActFrom} from "./acting-origin.mjs";
import {freeSlotBranch, grantFacts, withCastOptions, withUnpreparedCast} from "./cast-options.mjs";
import {atCastLevel, fitsSpellChoice, isFollowUp, isUnprepared, spellBaseLevel, spellChoiceMark, spellChoicePool, spellChoices} from "./spellcasting.mjs";
import {weaponLostToForm} from "./transformations.mjs";
import {withCompendiumSpells} from "./spell-catalog.mjs";
import {clonePlain, findNonPlainData, finiteNumber, stringOrDefault, stringOrNull} from "./values.mjs";

/**
 * When an effect ends early (a custom effect's `endsWhen`, any row's `metadata.endsWhen`; effectEndings reads both): its
 * creature is attacked, attacked by the creature that applied it, or attacks; or it saves (`saves`), or saves against
 * that creature's Action (`savedBySource`: Eldritch Strike); it takes damage (`damaged`), or damage
 * that creature or an ally of it deals (`damagedByAllyOfSource`: a charm), leaves the area that gave it
 * (`leavesArea`) or its giver dies (`sourceDies`); its creature's Action deals damage to another creature (`damages`),
 * makes another creature save (`forcesSave`), or is one it used (`acts`: Invisibility's "casts a spell"); an Action
 * restores Hit Points to it (`healed`); its creature's Temporary Hit Points reach 0 (`temporaryHealthGone`); its creature,
 * or its giver (`of: "source"`), has none of `status` any more (`statusEnds`: "when your Rage ends"); its giver and its
 * creature are on different planes (`sourceAway`: "until the aboleth ... is on a different plane"), or more than `feet`
 * apart once either has moved (`sourceFar`: "ends if you are more than 60 feet apart"); its creature finished a
 * move of at least `feet` along its route, a willing one only with `willing: true` (`moves`: Booming Blade's "willingly
 * moves 5 feet or more"); the gear it came from is unequipped, unattuned or no longer carried (`itemGone`), or only
 * unattuned or no longer carried (`itemLost`); its creature's move ended where `where` holds (`place`: `inSunlight`,
 * `inBrightLight`, `environment.<tag>`); or its creature, or its giver (`of: "source"`), gets a condition that includes
 * Incapacitated or dies (`incapacitated`: a 2024 Rage's, Turn Undead's), or only one of `status` (Warding Bond's Unconscious
 * or Dead: "if you drop to 0 Hit Points"); or its creature no longer rides a mount (`dismounts`: "while it is on the nightmare");
 * or its giver attacks a creature other than its own (`sourceAttacksOther`), or ends a turn in which it did not attack its
 * creature (`sourceTurnWithoutAttack`): a mark; or its creature ends its turn more than `feet` from its giver (`turnEndFar`)
 * or with its giver out of its line of sight (`turnEndOutOfSight`). An `incapacitated` ending may hold only `where` a predicate on
 * its creature does (a Rage's, unless its barbarian has Persistent Rage).
 */
export const EFFECT_ENDS_WHEN = Object.freeze(["attacked", "attackedBySource", "attackedByOther", "attackedByAllyOfSource", "attacks",
  "hits", "saves", "savedBySource", "checks", "damaged", "damagedByAllyOfSource", "leavesArea", "sourceDies", "damages", "forcesSave", "acts", "healed",
  "temporaryHealthGone", "statusEnds", "sourceAway", "moves", "sourceFar", "itemGone", "itemLost", "place", "incapacitated",
  "dismounts", "sourceAttacksOther", "sourceTurnWithoutAttack", "turnEndFar", "turnEndOutOfSight"]);

/**
 * The endings an Action brings about, which an ending object may narrow to some Actions (`actions`: a predicate on that
 * Action's tags, endsOn). Not `checks`: a check rolled from the sheet has no Action.
 */
export const ACTION_ENDINGS = Object.freeze(["attacked", "attackedBySource", "attackedByOther", "attackedByAllyOfSource", "attacks",
  "hits", "saves", "savedBySource", "damaged", "damagedByAllyOfSource", "damages", "forcesSave", "acts", "healed", "sourceAttacksOther"]);

/**
 * When a creature an effect reached repeats the save that let it in (2024: "At the end of each of its turns, the target
 * repeats the save, ending the spell on itself on a success"): `turnEnd` or `turnStart` of its own turns.
 */
/** A lasting area's `duration.unit` counted on its user's own turns: to the start, or the end, of the next one (or the `value`th). */
export const AREA_TURN_UNITS = Object.freeze(["turnStart", "turnEnd"]);
/** The most areas one use places (`area.count`, `area.persistence.count`), and the most the authority's sanitizer passes on. */
export const MAX_AREA_PLACEMENTS = 21;
export const REPEAT_SAVE_TIMINGS =Object.freeze(["turnEnd", "turnStart"]);

/**
 * An item row (`type: "item"`): which Item it acts on, `granting` (the Item this use belongs to, its user's own) or `held`
 * (what each creature it reaches holds), and what happens to it, `destroy` (one fewer, gone at none), `drop` (unequipped)
 * or `wear` (a held row's `wear: {armor?, weapon?}`: one more -1 on its worn armor or held weapon, gone at its limit)
 * or `take` (a held row's: its Action's user has it now); `give` (a granting row's: the creature reached has it now);
 * a granting row's `recharge` (its pools regain `amount: {formula}`, rolled by the effects stage) or `nonmagical` (its
 * other Actions and rules gone, the Item kept; `keepAttack: true` keeps its attack and damage bonuses) or `stage` (it moves
 * to another of its stages: `stage: {change}` or `{set}`, item-stages.mjs).
 */
export const ITEM_ROW_ITEMS = Object.freeze(["granting", "held"]);
export const ITEM_ROW_OUTCOMES = Object.freeze(["destroy", "drop", "wear", "recharge", "nonmagical", "take", "give", "stage"]);

/** The units an Action's own using time (`longUse`) is in. */
export const LONG_USE_UNITS = Object.freeze(["minutes", "hours", "days"]);

/** V14's ActiveEffect duration units and expiry events (CONST), for a custom effect's native duration. */
export const CUSTOM_EFFECT_DURATION_UNITS = Object.freeze(["years", "months", "days", "hours", "minutes", "seconds", "rounds", "turns"]);
// `sourceTurnStart`/`sourceTurnEnd`: the start or end of its source's next turn (Assist: "before the start of your next turn");
// `targetTurnStart`/`targetTurnEnd`: of its bearer's ("until the end of its next turn").
export const CUSTOM_EFFECT_EXPIRY_EVENTS = Object.freeze(["combatStart", "roundStart", "turnStart", "combatEnd", "roundEnd", "turnEnd",
  "sourceTurnStart", "sourceTurnEnd", "targetTurnStart", "targetTurnEnd"]);

/** The status id a custom effect is known by: its `slug` ("raging"), else one unique to this Action and effect. */
export function customEffectId(definitionId, effect) {
  return effect.slug ?? `${definitionId}:${effect.id}`;
}

export const ACTION_DEFINITION_SCHEMA_VERSION = 1;

export const ACTION_DEFINITION_CODES = Object.freeze({
  OK: "OK",
  INVALID_DEFINITION: "INVALID_DEFINITION",
  INVALID_SCHEMA_VERSION: "INVALID_SCHEMA_VERSION",
  MISSING_IDENTITY: "MISSING_IDENTITY",
  INVALID_COST: "INVALID_COST",
  INVALID_PREDICATE: "INVALID_PREDICATE",
  INVALID_VALUE_EXPRESSION: "INVALID_VALUE_EXPRESSION",
  INVALID_TARGETING: "INVALID_TARGETING",
  MISSING_AREA_DEFINITION: "MISSING_AREA_DEFINITION",
  INVALID_AREA: "INVALID_AREA",
  INVALID_ATTACK: "INVALID_ATTACK",
  INVALID_SAVE: "INVALID_SAVE",
  INVALID_CHECK: "INVALID_CHECK",
  INVALID_DAMAGE: "INVALID_DAMAGE",
  INVALID_DAMAGE_TYPE: "INVALID_DAMAGE_TYPE",
  INVALID_HEALING: "INVALID_HEALING",
  MISSING_EFFECT_REFERENCE: "MISSING_EFFECT_REFERENCE",
  INVALID_EFFECT: "INVALID_EFFECT",
  INVALID_RULE_ELEMENT: "INVALID_RULE_ELEMENT",
  NON_SERIALIZABLE: "NON_SERIALIZABLE"
});

export const ACTION_ORIGIN_TYPES = Object.freeze({
  SELF: "self",
  ELIGIBLE_CONTROLLED: "eligible-controlled",
  SELF_AND_ELIGIBLE_CONTROLLED: "self-and-eligible-controlled",
  LINKED_SOURCE: "linked-source",
  CUSTOM: "custom"
});

export const ACTION_RANGE_TYPES = Object.freeze({
  SELF: "self",
  TOUCH: "touch",
  REACH: "reach",
  RANGED: "ranged",
  SIGHT: "sight",
  SPECIAL: "special"
});

export const ACTION_TARGETING_TYPES = Object.freeze({
  NONE: "none",
  SELF: "self",
  SINGLE: "single",
  MULTIPLE: "multiple",
  AREA: "area"
});

const DAMAGE_TYPE_PATTERN = /^[a-z][a-z0-9-]*$/i;

/* -------------------------------------------- */

export function normalizeActionDefinition(rawDefinition={}, {
  item=null,
  source=null,
  legacyCost=null,
  legacyActivationCost=null
}={}) {
  const raw = isPlainObject(rawDefinition) ? rawDefinition : {};
  const itemSystem = item?.system ?? {};
  const itemSourceData = source ?? sourceFromItem(item);
  const legacyCostShape = legacyActivationCost
    ?? safeLegacyActivationCost(itemSystem)
    ?? computeActivationCost(legacyCost ?? itemSystem.cost);
  const definitionCost = raw.costs ?? raw.activationCost ?? raw.cost ?? legacyCostShape;

  return {
    schemaVersion: normalizeSchemaVersion(raw.schemaVersion) ?? ACTION_DEFINITION_SCHEMA_VERSION,
    id: stringOrNull(raw.id ?? raw.actionId ?? item?.id ?? item?.uuid),
    slug: stringOrNull(raw.slug ?? raw.key ?? itemSystem.slug ?? item?.slug),
    // Blank for one made in the Builder before 1.1.0: then its Item's name.
    label: stringOrNull(raw.label) ?? stringOrNull(raw.name) ?? stringOrNull(item?.name),
    category: stringOrDefault(raw.category ?? raw.type, "action"),
    tags: normalizeStrings(raw.tags ?? itemSystem.tags),
    source: clonePlain(raw.source ?? itemSourceData),
    origin: normalizeOriginDefinition(raw.origin),
    activation: normalizeActivationDefinition(raw.activation),
    costs: normalizeCostDefinition(definitionCost),
    // What a companion's Action also costs the controller commanding it (an Action, Bonus Action, movement...).
    controllerCosts: normalizeCostDefinition(raw.controllerCosts),
    // Its controller's to take though it costs nothing (a spectral pack's free move when its caster moves): on the
    // controller's bar, used with that controller as an Action with `controllerCosts` is (companions.md).
    ...(raw.byController === true ? {byController: true} : {}),
    range: normalizeRangeDefinition(raw.range),
    targeting: normalizeTargetingDefinition(raw.targeting ?? raw.target),
    area: normalizeAreaDefinition(raw.area),
    attack: normalizePlainComponent(raw.attack),
    save: normalizePlainComponent(raw.save),
    check: normalizePlainComponent(raw.check),
    damage: normalizeArray(raw.damage ?? raw.damageDefinitions ?? raw.damageComponents).map(normalizeDamageDefinition),
    // Damage it deals its own source once its damage is rolled (Overchannel's backlash: action-resolution.md).
    ...(normalizeArray(raw.sourceDamage).length ? {sourceDamage: normalizeArray(raw.sourceDamage).map(normalizeDamageDefinition)} : {}),
    healing: normalizeArray(raw.healing ?? raw.healingDefinitions ?? raw.healingComponents).map(normalizeHealingDefinition),
    effects: normalizeArray(raw.effects ?? raw.effectApplications ?? raw.effectApplicationDefinitions).map(normalizeEffectApplicationDefinition),
    duration: normalizeDurationDefinition(raw.duration),
    // The creature takes a form when the Action completes: a fixed `formRef`, the form a `choiceId` configuration
    // choice picked, its target's body (`formFrom: "target"`), or `revert` to end its transformation; `copies` lists
    // the form's Item types it copies, and `inPlace` puts a possessed body and its rider back in place when it ends
    // (transformations: classes-and-spellcasting.md).
    transform: normalizePlainComponent(raw.transform),
    // Creatures the Action summons when it completes (companions.md): a fixed `actorRef` or a `choiceId`
    // configuration choice of creatures, `count`, and optionally `rounds`, `concentration`, `match` ({attacks, saves}: its
    // summoner's spell attack and save DC), `area` (the lasting area each creature carries) and `initiative` (whose combat
    // turn it takes: "own", "summoner" or "none"; unset, its own when its creature acts) and `uncontrolled` (no one's: no
    // controller, its own disposition), `leavesAtDeath` (its Tokens leave once it dies), `dispellable` (Dispel Magic
    // ends it; unset, a lasting spell's) and `variantChoiceId` (the choice naming its stat block's kind: variants.mjs).
    summon: normalizePlainComponent(raw.summon),
    // Forced movement (areas.md): each creature it hits, or that fails its save, is pushed `distance` feet away from
    // its source, or pulled toward it (`toward`), or `distanceExpression` feet (a ValueExpression worked out for its user,
    // `distance` when unreadable); only one no bigger than `maxSize` when it has one. `on: "success"`
    // pushes the creatures that succeed on its save instead. `choose`: its user picks where its one target lands
    // ("space", "line"), within the Action's range too with `inRange` (its user's own, on a self-targeted Action);
    // `thrown` flies it there from its source whatever it rolls, the creatures on the landing targets too, and `seen`
    // needs a landing its source sees. With no save or attack it moves its targets. `out` steps each out of the Action's
    // area to the nearest free space beside it. `from: "area"` measures the way from the area's centre; `half` moves those
    // that succeed on its save too, half as far.
    push: normalizePlainComponent(raw.push),
    // Drops the creatures it acts on (with a save, those that fail it) `feet` below where they stand, into an opening (an
    // Earthquake's fissure, a pit), and they take the fall (areas.md).
    ...(raw.fall ? {fall: normalizePlainComponent(raw.fall)} : {}),
    // Openings across the lasting area that ran it (an Earthquake's fissures, areas.md "Openings"): {label?, count, depth,
    // width, persistence}, each a lasting area of its own the GM confirms.
    ...(raw.opens ? {opens: normalizePlainComponent(raw.opens)} : {}),
    // Follow-ups the GM decides once it completes (action-definitions.md, "The GM's decision card"): [{for, action}], a
    // button for each creature that failed its save ("failed") or one on the GM's own targets ("picked").
    ...(normalizeArray(raw.gmPrompt).length ? {gmPrompt: normalizeArray(raw.gmPrompt).map(clonePlain)} : {}),
    // Other Actions of its creature it uses once it completes, paying nothing (action-definitions.md "An Action that uses
    // another"): [{action, target?, with?}], kept as written (a part's missing damage type is the used Action's).
    ...(normalizeArray(raw.uses).length ? {uses: normalizeArray(raw.uses).map(clonePlain)} : {}),
    // Moves its creature's lasting area left by the Action `of` (its definition id) up to `distance` feet (areas.md).
    ...(raw.moveArea ? {moveArea: normalizePlainComponent(raw.moveArea)} : {}),
    // Teleports its own creature up to `distance` feet to a space it chooses (Misty Step, Dimension Door).
    ...(raw.teleport ? {teleport: normalizePlainComponent(raw.teleport)} : {}),
    // The ammunition a weapon's attack spends ("arrow": adapters/foundry-v14-ammunition.mjs).
    ...(raw.ammunition ? {ammunition: String(raw.ammunition)} : {}),
    // Cast from a Spell Scroll, which reading uses up (helpers/spell-scrolls.mjs).
    ...(raw.scroll === true ? {scroll: true} : {}),
    // A choice filled by chance instead of by its user: a RollTable its use draws, whose result names the option (a Bag of
    // Tricks' creature: {table, choiceId}), or dice whose total falls in an option's `range` (Prismatic Spray's ray:
    // {formula, bonus, choiceId, perTarget, noRepeat}, rolled by the pipeline's draw stage, for each creature with `perTarget`),
    // or its user's pick, asked there once its creatures are known ({pick: true, choiceId, perTarget}: Conjure Celestial's light).
    ...(raw.draw ? {draw: normalizePlainComponent(raw.draw)} : {}),
    // Enchants one of its creature's Items (an Artificer's infusion: inventory.md): the Item its `choiceId` choice picked
    // gets the effect whose `level` range holds its creature's class level; at most `limit` with its `key` at once.
    ...(raw.enchant ? {enchant: normalizePlainComponent(raw.enchant)} : {}),
    // Items its creature has while it lasts (a rest's choice: Circle of the Land Spells): the option its `choiceId` choice
    // picked, `options.<value>` rows keyed by `class` level, each row's Item uuids from that level (runtime grantChosenItems).
    ...(raw.grantItems ? {grantItems: normalizePlainComponent(raw.grantItems)} : {}),
    // Spells held by gear (action-definitions.md "Spells gear holds"): `storeSpell: {choiceId, capacity}` puts the spell its
    // `choiceId` choice picked, at its casting level, into the gear that brought this Action, while its held levels fit
    // `capacity`; `held: {level}` marks a spell so held, which leaves its gear once cast (runtime storeHeldSpell, releaseHeldSpell).
    ...(raw.storeSpell ? {storeSpell: normalizePlainComponent(raw.storeSpell)} : {}),
    ...(raw.held ? {held: normalizePlainComponent(raw.held)} : {}),
    // Its bonus to its spell save DCs, fixed in place of its creature's `dc.spell` (a spell cast with its storer's numbers).
    ...(raw.spellDcBonus != null ? {spellDcBonus: raw.spellDcBonus} : {}),
    ...(raw.stabilize === true ? {stabilize: true} : {}),
    // Failures or successes it adds to or sets on its dying targets (`{failures?, successes?: {add} | {set}, on?}`); the
    // dying adapter reads it.
    ...(raw.deathSaves != null ? {deathSaves: normalizePlainComponent(raw.deathSaves)} : {}),
    // The rest whose benefits it gives ("shortRest" | "longRest"): what recovers, with no hours passed (party-rest grantRests).
    ...(raw.rest ? {rest: raw.rest} : {}),
    // Its damage kills a creature it leaves at 0 Hit Points outright, no death saves (`true`: Disintegrate), or only one of
    // these creature types (`{types}`: a Shadow Dragon's breath and a Humanoid); the dying adapter reads it.
    ...(raw.killsAtZero != null ? {killsAtZero: normalizePlainComponent(raw.killsAtZero)} : {}),
    // A creature its damage drops to 0 Hit Points is Stable there, not dying (a Phase Spider's Bite); the dying adapter reads it.
    ...(raw.stableAtZero != null ? {stableAtZero: raw.stableAtZero} : {}),
    // Its creature and its one target swap places once it resolves (Bait and Switch; adapters/foundry-v14-teleport).
    ...(raw.swap === true ? {swap: true} : {}),
    // Used from the space of a creature bonded to its own: {bond, status?, within?, eligible?, sight?, orSelf?} (acting-origin.mjs).
    ...(raw.actsFrom ? {actsFrom: normalizePlainComponent(raw.actsFrom)} : {}),
    ...(raw.swapInitiative === true ? {swapInitiative: true} : {}),
    ...(["on", "off"].includes(raw.mount) ? {mount: raw.mount} : {}),
    // A reaction whose target failing its save cancels the Action that triggered it (2024 Counterspell); without a save,
    // its use cancels it (an Ioun Stone of Absorption). `wastes`: "any resources used to cast it are wasted", its slot too.
    ...(raw.counters === true ? {counters: true} : {}),
    ...(raw.wastes === true ? {wastes: true} : {}),
    // Effects it ends on its targets: those tagged (`tags`, Remove Curse's "curse") and spells up to a level (`spells`:
    // a number, or "slot" for the level it is cast at; Dispel Magic), or each whole effect giving a status (`statuses`);
    // `concentration: true`, what they sustain (Earthquake); `on`, only on targets whose save failed or succeeded;
    // `fromSource: true`, only effects its own user gave them (a Darkmantle detaching itself).
    ...(raw.ends ? {ends: normalizePlainComponent(raw.ends)} : {}),
    // What its creature must be for it to be used: a predicate on `{actorSystem, tags}` (Steady Aim: it has not moved
    // this turn). The authority refuses it otherwise, and the action bar greys it.
    ...(raw.requires ? {requires: clonePlain(raw.requires)} : {}),
    // When gear that needs attunement lets it be used: `any` or `unattuned`, instead of only once attuned (attunementLets).
    ...(raw.attunement ? {attunement: raw.attunement} : {}),
    // How long using it takes when that is a minute or more (`{value, units}`, LONG_USE_UNITS): refused in a started combat.
    ...(raw.longUse ? {longUse: normalizePlainComponent(raw.longUse)} : {}),
    // Not an attack, but it takes the place of one of its Attack action's (withExtraAttacks pays it as one).
    ...(raw.replacesAttack ? {replacesAttack: raw.replacesAttack} : {}),
    // A reaction's changes to the Action it answers (reactions.md): {forgoDice, damage, healing, forgoRollMode, addRollMode, tags, push}.
    ...(raw.rider ? {rider: normalizePlainComponent(raw.rider)} : {}),
    // Its own damage, moved to a creature within `range` of its target (Superior Hunter's Prey): {range}.
    ...(raw.retarget ? {retarget: normalizePlainComponent(raw.retarget)} : {}),
    // A reaction's target picked as it is used (reactions.md): the creature whose event it answers ("trigger-source"),
    // the first that event names ("trigger-target"), itself ("self"), any creature within `range` feet of it
    // ("creatures", itself too with `includeSelf`), or one its automatic Trigger's `around` reaches ("around"), its
    // controller's pick.
    ...(raw.targetChoice ? {targetChoice: normalizePlainComponent(raw.targetChoice)} : {}),
    // Its caster concentrates on it for `duration` (a native duration), though nothing it sustains is automated (Fog
    // Cloud, Detect Thoughts): a marker on the caster, which a new concentration, damage or Incapacitated ends.
    ...(raw.concentration ? {concentration: normalizePlainComponent(raw.concentration)} : {}),
    // Pools of the acting creature the Action refills when it is used (Multiattack's attacks, a use given back).
    // `amountExpression`: an amount worked out for its creature (Sorcerous Restoration's half its sorcerer level);
    // `refuseWhenFull`: the Action is refused while that pool is full (Dragon Wings' Restore Use).
    ...(Array.isArray(raw.restores) && raw.restores.length ? {restores: raw.restores.map(entry => ({
      resourceId: stringOrNull(entry?.resourceId ?? entry?.resource), amount: finiteNumber(entry?.amount) ?? 1,
      ...(entry?.amountExpression ? {amountExpression: clonePlain(entry.amountExpression)} : {}),
      ...(entry?.refuseWhenFull === true ? {refuseWhenFull: true} : {})}))} : {}),
    // Pools of its targets it gives back to, or takes from (`takes`): "two of its focus", "every slot of level 3 or lower".
    ...(Array.isArray(raw.targetPools) && raw.targetPools.length ? {targetPools: raw.targetPools.map(entry => (isPlainObject(entry)
      ? {...clonePlain(entry), amount: entry.amount ?? 1} : entry))} : {}),
    configuration: normalizeArray(raw.configuration ?? raw.configurations).map(clonePlain),
    ruleElements: normalizeArray(raw.ruleElements).map(clonePlain),
    policies: clonePlain(raw.policies ?? raw.resolutionPolicies ?? {}) ?? {},
    metadata: clonePlain(raw.metadata ?? {}) ?? {}
  };
}

/* -------------------------------------------- */

export function validateActionDefinition(rawDefinition={}, options={}) {
  if ( !isPlainObject(rawDefinition) ) {
    return validationFailure(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ActionDefinition must be a plain object.", "definition");
  }

  const serializableIssue = findNonPlainData(rawDefinition, "definition", {data: "plain JSON data", nullPrototype: true});
  if ( serializableIssue ) {
    return validationFailure(ACTION_DEFINITION_CODES.NON_SERIALIZABLE, serializableIssue.reason, serializableIssue.path);
  }

  const definition = normalizeActionDefinition(rawDefinition, options);
  const errors = [];

  if ( definition.schemaVersion !== ACTION_DEFINITION_SCHEMA_VERSION ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_SCHEMA_VERSION, "schemaVersion", "ActionDefinition schemaVersion must be 1."));
  }
  if ( !definition.id ) errors.push(error(ACTION_DEFINITION_CODES.MISSING_IDENTITY, "id", "ActionDefinition requires stable identity."));

  validateCosts(definition.costs, errors);
  validateCosts(definition.controllerCosts, errors, "controllerCosts");
  (definition.restores ?? []).forEach((entry, index) => {
    // An amount worked out (`amountExpression`) counts instead of the fixed one, which may then be 0.
    if ( !entry.resourceId || !Number.isInteger(entry.amount) || (entry.amount < (entry.amountExpression ? 0 : 1)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_COST, `restores.${index}`, "A restore names a pool and a whole amount of at least 1."));
    }
  });
  validateTargetPools(definition, errors);
  validateTransform(definition, errors);
  const concentrationUnits = definition.concentration?.duration?.units;
  if ( concentrationUnits && !CUSTOM_EFFECT_DURATION_UNITS.includes(concentrationUnits) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "concentration.duration.units", `Unknown duration unit: ${concentrationUnits}`));
  }
  const {longUse} = definition;
  if ( longUse && (!Number.isInteger(longUse.value) || (longUse.value < 1) || !LONG_USE_UNITS.includes(longUse.units)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "longUse", `A long use is a whole number of ${LONG_USE_UNITS.join(", ")}.`));
  }
  if ( definition.attunement && !ATTUNEMENT_STATES.includes(definition.attunement) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "attunement", `attunement is ${ATTUNEMENT_STATES.join(" or ")}.`));
  }
  if ( definition.replacesAttack && !((definition.replacesAttack === true) && costsOneAction(definition.costs)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_COST, "replacesAttack", "replacesAttack is true, on an Action that costs one Action (costs.allOf)."));
  }
  validateSummon(definition.summon, errors);
  validateEnchant(definition.enchant, errors);
  validateGrantItems(definition, errors);
  if ( definition.storeSpell && !((typeof definition.storeSpell.choiceId === "string") && definition.storeSpell.choiceId
    && Number.isInteger(definition.storeSpell.capacity) && (definition.storeSpell.capacity >= 1)
    && [undefined, true, false].includes(definition.storeSpell.replaces)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "storeSpell", "storeSpell is {choiceId, capacity: a whole number of 1 or more, replaces?: true}."));
  }
  if ( definition.held && !(Number.isInteger(definition.held.level) && (definition.held.level >= 0) && (definition.held.level <= 9)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "held.level", "A held spell's level is a whole number from 0 to 9."));
  }
  if ( (definition.spellDcBonus != null) && !Number.isInteger(definition.spellDcBonus) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "spellDcBonus", "A fixed spell save DC bonus is a whole number."));
  }
  validatePush(definition.push, errors, definition.targeting, definition.targetChoice);
  // No `feet`: as deep as the opening whose area ran it (its `depth`).
  if ( definition.fall && (!isPlainObject(definition.fall) || ((definition.fall.feet != null) && !(Number(definition.fall.feet) > 0))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "fall.feet",
      "A fall drops its creature a positive number of feet, or as deep as the opening that ran it."));
  }
  validateOpens(definition.opens, errors);
  normalizeArray(definition.effects).forEach((effect, index) => {
    if ( (effect.toggle != null) && ((typeof effect.toggle !== "boolean") || (effect.toggle && (!["effect", "condition"].includes(effect.type) || !onItsUser(effect, definition)))) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `effects.${index}.toggle`,
        "toggle is true or false, on a custom effect or a condition its Action's user gets (a self target, or appliesTo: \"source\")."));
    }
    // Ending it replaces the whole Action, and a marker on its user (`concentration`) is none of the effect's.
    else if ( effect.toggle && (definition.attack || definition.save || definition.damage.length || definition.concentration) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `effects.${index}.toggle`,
        "An Action with an attack, a save, damage or its own concentration cannot have toggle: ending the effect would replace it. Put concentration on the effect."));
    }
  });
  validateGmPrompt(definition, errors);
  // `ends.on`: only the targets whose save had that outcome; `ends.concentration`: what they sustain ends too.
  if ( (definition.ends?.on != null) && !["failure", "success"].includes(definition.ends.on) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.on", "What an Action ends is on a failed or a successful save."));
  }
  if ( (definition.ends?.concentration != null) && (typeof definition.ends.concentration !== "boolean") ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.concentration", "concentration is true or false."));
  }
  // `ends.fromSource`: only the effects its own user gave (a holder letting go).
  if ( (definition.ends?.fromSource != null) && (typeof definition.ends.fromSource !== "boolean") ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.fromSource", "fromSource is true or false."));
  }
  // `ends.summons`: a summoned creature it targets is dismissed.
  if ( (definition.ends?.summons != null) && (typeof definition.ends.summons !== "boolean") ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.summons", "summons is true or false."));
  }
  // `ends.instead`: what it picks stays, and repeats its save now or lasts longer.
  const instead = definition.ends?.instead;
  if ( instead != null ) {
    const {repeatSave, addTime} = isPlainObject(instead) ? instead : {};
    const one = (Object.keys(instead).length === 1) && ((repeatSave === true) || (Number.isInteger(addTime?.value) && (addTime.value > 0)
      && (addTime.units !== "turns") && (durationSeconds(addTime) > 0)));
    if ( !one ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.instead",
      "instead is {repeatSave: true} or {addTime: {value, units}}, a whole number of seconds, rounds, minutes, hours or days."));
    if ( !["tags", "statuses", "spells", "contagions"].some(key => definition.ends[key])
      || ["concentration", "summons", "control", "areas", "ownAreas", "enchantments"].some(key => definition.ends[key]) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.instead", "instead is for the effects tags, statuses, spells or contagions pick, and nothing else."));
    }
  }
  // `ends.summonedBy`: of those, only the creatures an Action with one of these tags summoned.
  if ( (definition.ends?.summonedBy != null) && !(((definition.ends.summons === true) || definition.ends.control) && Array.isArray(definition.ends.summonedBy)
    && definition.ends.summonedBy.length && definition.ends.summonedBy.every(tag => (typeof tag === "string") && tag)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.summonedBy", "summonedBy is a list of the summoning Action's tags, beside summons: true or control."));
  }
  // `ends.control`: a summoned creature it targets is no one's any more and turns on its summoner, instead of leaving.
  if ( (definition.ends?.control != null) && ((definition.ends.control !== "hostile") || definition.ends.summons) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.control", "control is \"hostile\", without summons (which dismisses them)."));
  }
  // `ends.ownAreas`: its user's own lasting areas end, all or those of the Actions with one of these tags.
  const ownAreas = definition.ends?.ownAreas;
  if ( (ownAreas != null) && (ownAreas !== true) && !(Array.isArray(ownAreas) && ownAreas.length
    && ownAreas.every(tag => (typeof tag === "string") && tag)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.ownAreas", "ownAreas is true, or a list of the tags of the Actions that placed them."));
  } else if ( ownAreas && (definition.area?.persistence || definition.summon?.area) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.ownAreas", "An Action that places a lasting area, or summons one, does not end its user's own: it would end the new one too."));
  }
  if ( (definition.ends?.enchantments != null) && !(Array.isArray(definition.ends.enchantments)
    && definition.ends.enchantments.every(key => (typeof key === "string") && key)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "ends.enchantments", "enchantments is a list of enchantment keys."));
  }
  if ( (definition.killsAtZero != null) && (definition.killsAtZero !== true) && !(Array.isArray(definition.killsAtZero?.types)
    && definition.killsAtZero.types.length && definition.killsAtZero.types.every(type => (typeof type === "string") && type)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "killsAtZero", "killsAtZero is true or {types: [creature types]}."));
  }
  if ( (definition.stableAtZero != null) && (definition.stableAtZero !== true) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "stableAtZero", "stableAtZero is true."));
  }
  validateDeathSaves(definition, errors);
  if ( (definition.rest != null) && !["shortRest", "longRest"].includes(definition.rest) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "rest", "rest is \"shortRest\" or \"longRest\"."));
  }
  validateDraw(definition, errors);
  validateUseAction(definition, errors);
  (definition.configuration ?? []).forEach((choice, index) => {
    if ( choice?.optionsFrom?.type === "compendiumSpells" ) {
      const {lists, school, level, minLevel, maxLevel} = choice.optionsFrom;
      const levels = [level, minLevel, maxLevel].filter(value => value != null);
      if ( ((lists != null) && !isNameList(lists)) || ((school != null) && !(school && (typeof school === "string")))
        || !levels.every(value => Number.isInteger(value) && (value >= 0) && (value <= 9)) || ((level != null) && (levels.length > 1))
        || ((minLevel ?? 0) > (maxLevel ?? 9)) ) {
        errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `configuration.${index}.optionsFrom`,
          "optionsFrom compendiumSpells takes lists (spell list names), school, and a level from 0 to 9, or minLevel and maxLevel."));
      }
    }
    if ( choice?.optionsFrom?.type === "pools" ) {
      const {amount, amountExpression, items} = choice.optionsFrom;
      const path = `configuration.${index}.optionsFrom`;
      if ( (amount != null) && !(Number.isInteger(amount) && (amount > 0)) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `${path}.amount`, "amount is a whole number of at least 1."));
      if ( amountExpression != null ) validateValueExpressionShape(amountExpression, `${path}.amountExpression`, errors);
      if ( items != null ) validatePredicate(items, `${path}.items`, errors);
    }
    // A weapons choice's `bases` (weapon kinds) is its own.
    for ( const key of (choice?.optionsFrom?.type === "weapons") ? ["notBases"] : ["notBases", "bases"] ) {
      const bases = choice?.optionsFrom?.[key];
      if ( (bases == null) || (Array.isArray(bases) && bases.every(base => (typeof base === "string") && base)) ) continue;
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `configuration.${index}.optionsFrom.${key}`,
        `${key} is a list of base item identifiers.`));
    }
  });
  validateUses(definition, errors, options);
  validateTargetChoice(definition.targetChoice, definition.targeting, errors);
  validateActsFrom(definition, errors);
  for ( const [part, what] of [["swap", "places"], ["swapInitiative", "Initiative"]] ) {
    if ( definition[part] && ((definition.targeting?.type !== "single") || ((Number(definition.targeting.count) || 1) !== 1)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, part, `A swap trades ${what} with one target.`));
    }
  }
  if ( definition.rider?.swap && !definition.rider.redirectDamage ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "rider.swap", "A rider's swap trades places with the creature its redirect picks."));
  }
  if ( (definition.rider?.saveOutcomePolicy != null)
    && (!["failure", "success"].includes(definition.rider.saveOutcomePolicy) || !definition.save) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "rider.saveOutcomePolicy",
      "A rider's saveOutcomePolicy is \"failure\" or \"success\", on an Action with a save."));
  }
  if ( definition.rider?.rerollDamage != null ) validateRerollDamage(definition, errors);
  const others = definition.rider?.otherFalls;
  if ( (others != null) && ![others.count, others.range].every(value => Number.isInteger(value) && (value > 0)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "rider.otherFalls", "otherFalls names how many more falls it spares and within how many feet."));
  }
  if ( definition.rider?.reduceDamage != null ) validateReduceDamage(definition.rider.reduceDamage, errors);
  if ( definition.rider != null ) validateRiderNumbers(definition, errors);
  if ( definition.teleport ) validateTeleport(definition.teleport, errors);
  // `each: true` moves every area its creature left with `of` in turn (a use placing several: persistence.count).
  if ( definition.moveArea && (!definition.moveArea.of || ((definition.moveArea.distance != null) && !(Number(definition.moveArea.distance) > 0))
    || ((definition.moveArea.each != null) && (typeof definition.moveArea.each !== "boolean"))
    || ((definition.moveArea.detach != null) && !(isPlainObject(definition.moveArea.detach) && !definition.moveArea.each && (definition.moveArea.distance == null)
      && Object.keys(definition.moveArea.detach).every(key => key === "duration")
      && ((definition.moveArea.detach.duration == null) || ((definition.moveArea.detach.duration.unit === "round")
        && Number.isInteger(definition.moveArea.detach.duration.value) && (definition.moveArea.detach.duration.value > 0)))))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "moveArea",
      "Moving an area names the Action that left it (of), a positive number of feet and, to move each it left, each: true, or to leave one around it where it is, detach: {duration?: {unit: \"round\", value}}."));
  }
  validatePredicateCandidates(definition, errors);
  validateTargeting(definition, errors);
  validateArea(definition.area, errors, boundTokens(definition));
  if ( !options.areaTrigger ) refuseAreaPathsOutsideTriggers(rawDefinition, errors);
  validateAttack(definition.attack, errors);
  validateSave(definition.save, errors, definition.effects, definition.attack);
  validateCheck(definition.check, errors);
  validateDamage(definition.damage, errors);
  validateHealing(definition.healing, errors);
  if ( definition.rider?.healing != null ) validateRiderHealing(definition.rider.healing, errors);
  validateEffects(withBoundNumbers(definition).effects, errors, options);
  validateRuleElements(definition.ruleElements, errors);

  return {
    ok: errors.length === 0,
    code: errors[0]?.code ?? ACTION_DEFINITION_CODES.OK,
    definition,
    errors
  };
}

/* -------------------------------------------- */

export function actionDefinitionFromItem(item, options={}) {
  const system = item?.system ?? {};
  // Its range bonus before its cast options, so Distant Spell doubles the longer range.
  const actor = item?.actor ?? null;
  const written = withRecordedDamageTypes(withCarrier(system.definition ?? system.actionDefinition ?? item?.definition ?? item?.actionDefinition ?? null,
    item), item);
  // Before Extra Attack's pool: a readied attack is one attack.
  const bound = withFreeBinding(written, actor);
  const stored = (options.readied === false) ? bound : withReadiedCost(bound, actor);
  const mastered = withWeaponMastery(withAttackLimit(withExtraAttacks(stored, item), actor), actor);
  // A reaction's attack is never one another attack opened.
  const attacking = (options.readied === false) ? mastered : withAttackOpenings(mastered, item);
  const ranged = withAreaSize(withHalfOnSuccess(withRangeBonus(withSpentPools(withCompendiumSpells(withOwnSpells(withOwnWeapons(attacking, actor), item), actor?.items ?? []), actor), item), actor), actor);
  // A held spell's slot was paid as it was readied: it is cast free at that level, whatever other ways it has.
  const held = (stored !== bound) ? readiedCast(actor) : null;
  const free = definition => (held ? atCastLevel(definition, held.level) : definition);
  const raw = withItemCounts(withEndedConcentration(withToggledOff(withContributedChoices(withGrantedRarity(withSummonLevels(free(withUnpreparedCast(withFreeCasts(withSpellChoices(withCastOptions(
    withGrantedCastingAbility(ranged, item), actor, item), item), item), item)), actor), item), item), item), actor), actor ?? options.actor ?? null);
  const migrated = !hasAuthoredDefinition(raw);
  const source = sourceFromItem(item);
  const legacyActivationCost = options.legacyActivationCost
    ?? item?.activationCost
    ?? (typeof system.getActivationCost === "function" && typeof system.getActionDefinition !== "function"
      ? system.getActivationCost()
      : null);
  const legacyCost = system.cost ?? item?.cost;
  const baseDefinition = withHiddenName(migrated ? {
    id: item?.id ?? item?.uuid ?? null,
    label: item?.name ?? null,
    source,
    metadata: {
      migration: {
        from: "legacy-action-cost",
        schemaVersion: ACTION_DEFINITION_SCHEMA_VERSION
      }
    }
  } : raw, item);

  const validation = validateActionDefinition(baseDefinition, {
    ...options,
    item,
    source,
    legacyCost,
    legacyActivationCost
  });

  return {
    ...validation,
    migrated
  };
}

/* -------------------------------------------- */

/**
 * A damage type its creature chose for good (a damage-type choice's `recorded`, the trait kind it was recorded under: a
 * Dragonborn's ancestry, kept as its Resistance, `dr`) is not asked at each use: the one recorded on its Item, or on the
 * Item that gave it, is the damage's. With none of those it allows recorded, or several, it is asked as written.
 */
function withRecordedDamageTypes(raw, item) {
  const choices = raw?.configuration;
  if ( !Array.isArray(choices) || !choices.some(choice => choice?.recorded) ) return raw;
  const giver = item?.flags?.wildpath?.grantedBy;
  const keys = [item, giver ? item.actor?.items?.get?.(giver) : null].flatMap(owner => owner?.flags?.wildpath?.training ?? []);
  const set = new Map();
  const configuration = choices.filter(choice => {
    const types = choice?.recorded ? normalizeArray(choice.allowedDamageTypes).filter(type => keys.includes(`${choice.recorded}:${type}`)) : [];
    if ( types.length !== 1 ) return true;
    for ( const id of normalizeArray(choice.effects).flatMap(effect => effect?.componentIds ?? []) ) set.set(id, types[0]);
    return false;
  });
  return !set.size ? raw : {...raw, configuration,
    damage: normalizeArray(raw.damage).map(component => (set.has(component?.id) ? {...component, damageType: set.get(component.id)} : component))};
}

/**
 * An Action binding an enchantment to an Item (Elven Chain's template, an infusion) costs no Action outside combat (Q168):
 * there is no turn to take it on. Its other costs (uses, a slot, a Bonus Action) stay, and so does the Action's of a creature
 * that can take none (Unconscious), which refuses it.
 */
function withFreeBinding(raw, actor) {
  if ( !raw?.enchant || !raw.costs || (combatTurnKey(actor) !== null) || (actor?.system?.resourceCaps?.action === 0) ) return raw;
  const {replacesAttack: _replaces, ...rest} = raw;
  const free = way => normalizeArray(way).filter(cost => cost?.capability !== "action");
  return {...rest, costs: raw.costs.anyOf ? {...raw.costs, anyOf: raw.costs.anyOf.map(free)} : {...raw.costs, allOf: free(raw.costs.allOf)}};
}

/**
 * An Action costing the Action, while its creature is Readied and the turn is another's (movementTurn): it costs the
 * Reaction instead, tagged `readied`, which ends Readied (the common Ready). Its other ways to pay are left out, and it
 * stands in for no attack. One that holds a spell (readiedCast) answers with that spell alone, outside an encounter too,
 * where no turn is another's and its slot is paid all the same. Read here, as withToggledOff, so the bar and the authority
 * agree. Not with `readied: false`: the Actions a creature's own reactions answer with (War Caster), which cost the
 * Reaction already.
 */
function withReadiedCost(raw, actor) {
  if ( !raw?.costs || !readiedFor(actor, raw) ) return raw;
  if ( movementTurn(actor) && (movementTracked(actor) || !readiedCast(actor)) ) return raw;
  const ways = (raw.costs.anyOf ?? [raw.costs.allOf]).map(normalizeArray).filter(way => way.some(cost => cost?.capability === "action"))
    .map(way => way.map(cost => ((cost?.capability === "action") ? {...cost, capability: "reaction"} : cost)));
  if ( !ways.length ) return raw;
  const {replacesAttack: _replaces, ...rest} = raw;
  return {...rest, costs: (ways.length > 1) ? {anyOf: ways} : {allOf: ways[0]}, tags: [...normalizeArray(raw.tags), "readied"]};
}

/** Whether an effect row lands on its Action's user, whoever it targets: what `toggle` needs. */
const onItsUser = (effect, definition) => (effect?.appliesTo === "source") || ((definition?.targeting?.type ?? definition?.targeting) === "self");

/**
 * An Action with a `toggle: true` effect while its creature bears that effect from itself (a lantern's light, a cloak's
 * form, a phase spider's Ethereal condition): using it only ends that effect, with the others its use gave (`ends`), for its Action, Bonus Action or other
 * economy cost; its pools, choices and every other part are left out. Read here, so the action bar, the
 * prompts, the authority and the pipeline all see the same Action. No cast (`followUp`), so nothing answers it as one.
 * shortcut: a lasting area, summon or transformation the same Action made stays; end those too when a toggle needs it.
 */
function withToggledOff(raw, item) {
  // Only a toggle is normalized: every Action is read here, and few have one.
  const toggles = normalizeArray(raw?.effects)
    .flatMap((effect, index) => ((effect?.toggle === true) ? [normalizeEffectApplicationDefinition(effect, index)] : []))
    .filter(effect => ["effect", "condition"].includes(effect.type) && onItsUser(effect, raw));
  if ( !toggles.length || !item?.actor ) return raw;
  const borne = new Set(effectsFrom(item.actor, item.actor).flatMap(effect => [...(effect.statuses ?? [])]));
  // As normalizeActionDefinition names it, which the effect's status is made from.
  const id = raw.id ?? raw.actionId ?? item.id ?? item.uuid;
  const statuses = toggles.map(effect => (effect.type === "condition") ? effect.conditionId : customEffectId(id, effect)).filter(status => borne.has(status));
  if ( !statuses.length ) return raw;
  const economy = new Set(Object.values(ECONOMY_CAPABILITIES));
  const free = costs => {
    const ways = (costs?.anyOf ?? [costs?.allOf ?? []]).map(way => normalizeArray(way).filter(cost => economy.has(cost?.capability)))
      .filter(way => way.length);
    return (ways.length > 1) ? {anyOf: ways} : {allOf: ways[0] ?? []};
  };
  const kept = Object.fromEntries(["schemaVersion", "slug", "label", "category", "tags", "source", "origin", "requires", "byController"]
    .filter(key => key in raw).map(key => [key, raw[key]]));
  return {...kept, id, costs: free(raw.costs), ...(raw.controllerCosts ? {controllerCosts: free(raw.controllerCosts)} : {}),
    range: {type: "self"}, targeting: {type: "self"}, ends: {statuses, fromSource: true}, metadata: {followUp: true}};
}

/**
 * 2024 Extra Attack: while the Item's creature has an `ExtraAttack` pool, each of its weapon attacks that costs the
 * Action may instead be paid from that pool, and paying with the Action fills the pool. An Action that replaces one of
 * those attacks (`replacesAttack`: "you can replace one attack with ...") is paid the same way. The stored definition is
 * untouched; this is what the creature can pay now.
 */
/**
 * A choice of one of its creature's own weapons (`optionsFrom: {type: "weapons", melee?, bases?, magical?}`: Magic Weapon,
 * Shillelagh): its options are the weapons whose attacks the creature has, one for a weapon's several attacks (weaponForms:
 * the first of them that fits), by the weapon's own Item id (the gear that grants the attack, else the attack itself),
 * worked out whenever the Action is read, so a forged id is never one.
 * `each: "attack"` lists each attack by its own Action Item instead (a Dagger's and its thrown one's: what a used Action
 * runs, `uses`); `proficient` only the attacks its creature is proficient with (`attackProficient`: True Strike); `thrown`
 * only a thrown weapon's ranged attack (a Dagger's thrown one, not its melee one: Quick Toss).
 */
function withOwnWeapons(raw, actor) {
  const choices = raw?.configuration;
  if ( !Array.isArray(choices) || !choices.some(choice => ["weapons", "gear"].includes(choice?.optionsFrom?.type)) ) return raw;
  const items = [...(actor?.items ?? [])];
  // An attack an Item binding gives (grantedBy and grantedByEffect) does not make its Item a weapon (infused armor).
  const attacks = items.filter(item => (item.type === "action") && item.system?.definition?.attack?.weapon
    && !(item.flags?.wildpath?.grantedBy && item.flags.wildpath.grantedByEffect))
    // What it holds first: of two Longswords the one put away is not the one picked unawares.
    .sort((one, other) => Number(putAway(one, items)) - Number(putAway(other, items)));
  // `magical: false` ("one nonmagical weapon"): none that is magical, even for a while (Q45, Q109). The Action's own
  // enchantment key (the adapter's) does not count, so the Item it already binds can be picked again. Judged by the
  // weapon (`weaponOf`), an attack listed by its own id too.
  const key = raw.enchant ? String(raw.enchant.key ?? raw.id ?? "enchantment") : null;
  const nonmagical = (choice, options, weaponOf=option => option.id) => ((choice.optionsFrom.magical === false)
    ? options.filter(option => !magicalItem(weaponOf(option), {items, attacks, actor, key})) : options);
  return {...raw, configuration: choices.map(choice => {
    if ( choice?.optionsFrom?.type === "gear" ) {
      return {...choice, options: nonmagical(choice, ownGear(items, attacks, choice.optionsFrom))};
    }
    if ( choice?.optionsFrom?.type !== "weapons" ) return choice;
    const {melee=false, thrown=false, bases=[], each=null, proficient=false} = choice.optionsFrom;
    const options = new Map();
    const weapons = new Map();
    for ( const action of attacks ) {
      const attack = action.system.definition.attack;
      if ( (melee && (attack.type !== "melee"))
        || (thrown && ((attack.type !== "ranged") || !(attack.properties ?? []).includes("thrown")))
        || (bases.length && !bases.includes(attack.weapon.base))
        // One it can't use in the form it has is none to pick (Dip).
        || weaponLostToForm(action, actor)
        || (proficient && !attackProficient(actor, attack, attackTags(actor, action.system.definition, {item: action}).own)) ) continue;
      const weapon = action.flags?.wildpath?.grantedBy ?? action.id;
      const id = (each === "attack") ? action.id : weapon;
      if ( options.has(id) || ((each !== "attack") && weaponForms(action, items).some(form => options.has(form.id))) ) continue;
      weapons.set(id, weapon);
      options.set(id, {id, value: id, label: items.find(item => item.id === id)?.name ?? action.name});
    }
    return {...choice, options: nonmagical(choice, [...options.values()], option => weapons.get(option.id))};
  })};
}

/** Whether the weapon of this attack (the gear that grants it, else the attack itself) is not equipped. */
const putAway = (action, items) => (items.find(item => item.id === action.flags?.wildpath?.grantedBy) ?? action).system?.active === false;

/**
 * Whether its creature's Item `id`, or another form of that weapon (weaponForms), is magical: an attack it grants is
 * tagged `magical` (a magic item's), it carries an
 * enchantment with another key than `key` (another template's binding, an infusion), or an enabled effect on its
 * creature makes it a magic weapon (its effect's `magicWeapon`: Magic Weapon). An effect that only names the weapon in
 * its rules (2024 Shillelagh, Sacred Weapon, Pact of the Blade) does not.
 */
export function magicalItem(id, {items, attacks, actor, key}) {
  const forms = weaponForms(items.find(item => item.id === id) ?? {id}, items);
  const ids = forms.map(form => form.id);
  return attacks.some(action => ids.includes(action.flags?.wildpath?.grantedBy ?? action.id) && (action.system.definition.tags ?? []).includes("magical"))
    || forms.flatMap(form => [...(form.effects ?? [])]).some(effect => effect.flags?.wildpath?.enchantment
      && (String(effect.flags.wildpath.enchantment.key) !== key))
    || [...(actor?.effects ?? [])].some(effect => !effect.disabled && ids.includes(effect.flags?.wildpath?.conditionEffect?.definition?.magicWeapon));
}

/**
 * A choice of one of its creature's own spells (`optionsFrom: {type: "spells", slotChoice?, actions?}`: Contingency's
 * stored spell): its options are, by Item id, the spells it casts, worked out whenever the Action is read, so a forged
 * id is never one. A spell is one when it is an active, prepared Action Item tagged `spell`, not this Action, cast (not a
 * follow-up, `isFollowUp`) with a slot choice or as a cantrip, not brought by gear (a scroll's or a staff's cast, Q121's
 * default), and passes `actions` over `actionFacts`. Read from stored definitions, so two such Actions never read each
 * other. shortcut: an unmarked follow-up (Produce Flame's Hurl Fire, Dimension Door's damage, whose dnd5e activity spends a
 * slot) is listed, upgrade when the converter marks one.
 * With `slotChoice`, picking one holds that resource choice to its level (`require-level`): its own level or higher for a
 * leveled spell, the choice's free option (level 0) for a cantrip.
 */
function withOwnSpells(raw, item) {
  const choices = raw?.configuration;
  if ( !Array.isArray(choices) || !choices.some(choice => choice?.optionsFrom?.type === "spells") ) return raw;
  const items = [...(item?.actor?.items ?? [])];
  const casts = items.filter(entry => (entry.type === "action") && (entry.id !== item.id) && (entry.system?.active !== false)
    && !isUnprepared(entry) && entry.system?.definition?.tags?.includes("spell") && !isFollowUp(entry.system.definition)
    && ((spellBaseLevel(entry.system.definition) !== null) || (Number(entry.system.definition.metadata?.spellLevel) === 0)));
  return {...raw, configuration: choices.map(choice => {
    if ( choice?.optionsFrom?.type !== "spells" ) return choice;
    const {slotChoice=null, actions=null} = choice.optionsFrom;
    return {...choice, options: casts.flatMap(spell => {
      const facts = actionFacts(spell.system.definition, spell);
      if ( (facts.grantedBy.type === "gear") || (actions && !evaluatePredicate(actions, facts).ok) ) return [];
      const level = facts.spellLevel ? {min: facts.spellLevel} : {min: 0, max: 0};
      return [{id: spell.id, value: spell.id, label: spell.name,
        ...(slotChoice ? {effects: [{type: "require-level", levelChoiceId: slotChoice, ...level}]} : {})}];
    })};
  })};
}

/** What the Modifiers on a factor domain (`range.multiplier`) come to: they multiply, as a Speed's do. */
function rangeFactor(actor, domains, options) {
  return (actor.getStatistic(domains, options)?.applied ?? [])
    .filter(modifier => [...(modifier.domains ?? [])].some(domain => domains.includes(domain)) && Number.isFinite(modifier.value))
    .reduce((product, modifier) => product * Math.max(modifier.value, 0), 1);
}

/** A list of one or more names. */
const isNameList = value => Array.isArray(value) && (value.length > 0) && value.every(name => (typeof name === "string") && name);

/**
 * `grantItems`: the Items of its choice's option (`choiceId`, `options`), fixed ones (`items`), or the compendium spell its
 * choice picked (`choiceId` alone). `quantity`, `lasts` and `replaces` make each use's Items a batch of their own.
 */
function validateGrantItems({grantItems: spec, configuration}, errors) {
  if ( !spec ) return;
  const wrong = (path, reason) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `grantItems${path}`, reason));
  const picks = !spec.options && (typeof spec.choiceId === "string")
    && (configuration ?? []).some(choice => (choice?.id === spec.choiceId) && (choice.optionsFrom?.type === "compendiumSpells"));
  if ( !isNameList(spec.items) && !picks && ((typeof spec.choiceId !== "string") || !isPlainObject(spec.options)) ) {
    wrong("", "A grant names its choice and the Items of each option, or its items (uuids), or a choice of compendium spells.");
  }
  if ( (spec.items != null) && (!isNameList(spec.items) || spec.choiceId || spec.options) ) wrong(".items", "items is a list of uuids, without a choice or options.");
  if ( (spec.quantity != null) && !(Number.isInteger(spec.quantity) && (spec.quantity >= 1)) ) {
    if ( isPlainObject(spec.quantity) ) validateValueExpressionShape(spec.quantity, "grantItems.quantity", errors);
    else wrong(".quantity", "quantity is a whole number of 1 or more, or a value expression.");
  }
  const lasts = spec.lasts;
  if ( (lasts != null) && !(isPlainObject(lasts) && ((lasts.until != null) ? (["shortRest", "longRest"].includes(lasts.until) && (Object.keys(lasts).length === 1))
    : (Number.isInteger(lasts.value) && (lasts.value >= 1) && (durationSeconds(lasts) > 0)))) ) {
    wrong(".lasts", "lasts is {until: \"shortRest\" or \"longRest\"}, or {value: a whole number, units: rounds, minutes, hours or days}.");
  }
  if ( ![undefined, null, true, false].includes(spec.replaces) ) wrong(".replaces", "replaces is true or false.");
}

/**
 * A choice of an Item whose uses to give back (`optionsFrom: {type: "pools", amount?, amountExpression?, items?}`): its
 * options are its creature's spent pools an Item of it grants (`GrantResource`), by pool id and named as the Item, each
 * restoring `amount` (1 by default) or `amountExpression` of it when picked. An Action Item's pool is that of the gear or
 * feature that brought it. `items` is a predicate over that Item: its `type`, `identifier`, `rarity` and `pool`.
 */
function withSpentPools(raw, actor) {
  const choices = raw?.configuration;
  if ( !Array.isArray(choices) || !choices.some(choice => choice?.optionsFrom?.type === "pools") ) return raw;
  const items = [...(actor?.items ?? [])];
  const spent = new Map();
  for ( const item of items ) for ( const rule of item.system?.ruleElements ?? [] ) {
    const pool = (rule?.type === "GrantResource") ? (actor.system?.pools ?? []).find(entry => entry.id === rule.data?.resourceId) : null;
    if ( !pool || spent.has(pool.id) || !((Number(pool.value) || 0) < (Number(pool.max) || 0)) ) continue;
    spent.set(pool.id, items.find(entry => entry.id === item.flags?.wildpath?.grantedBy) ?? item);
  }
  return {...raw, configuration: choices.map(choice => {
    if ( choice?.optionsFrom?.type !== "pools" ) return choice;
    const {amount=1, amountExpression=null, items: wanted=null} = choice.optionsFrom;
    return {...choice, options: [...spent].filter(([pool, item]) => !wanted || evaluatePredicate(wanted, {type: item.type, pool,
      identifier: item.flags?.wildpath?.source?.identifier ?? null, rarity: item.system?.rarity || null}).ok)
      .map(([pool, item]) => ({id: pool, value: pool, label: shownName(item),
        effects: [{type: "restore", resourceId: pool, amount, ...(amountExpression ? {amountExpression} : {})}]}))};
  })};
}

/**
 * A ranged Action's range (10 feet or more) made longer by its creature's `range` Modifiers, and a spell's by `range.spell`
 * ones, as its tags select (2024 Eldritch Spear: a damaging cantrip's range + 30 feet per warlock level), worked out
 * whenever the Action is read. `range.normal` and `range.long` change one of its two ranges alone, then `range.multiplier`
 * (and `range.<normal|long>.multiplier`) multiplies them. A negative total shortens it; none comes below 5 feet, nor long below normal. A `reach` range
 * grows by its `reach` Modifiers, and a `touch` one by `reach.touch` alone; all see the tags a
 * Forbid does (actionTags: `id:`, `cost:`). A reach is marked, so a weapon's Action read again (the common Opportunity Attack) grows once.
 */
function withRangeBonus(raw, item) {
  const range = raw?.range;
  if ( ["reach", "touch"].includes(range?.type) && !range.metadata?.reachAdded && (typeof item?.actor?.getStatistic === "function") ) {
    const added = Number(item.actor.getStatistic([(range.type === "touch") ? "reach.touch" : "reach"], {item, tags: actionTags(raw)})?.totalModifier) || 0;
    if ( !(added > 0) ) return raw;
    const distance = normalizeDistanceDefinition(range.distance ?? range.value ?? range.normal) ?? {};
    return {...raw, range: {...range, distance: {unit: "ft", ...distance, value: (Number(distance.value) || 5) + added},
      metadata: {...(range.metadata ?? {}), reachAdded: true}}};
  }
  if ( (range?.type !== "ranged") || !(Number(range.normal?.value) >= 10) || (typeof item?.actor?.getStatistic !== "function") ) return raw;
  // An attack's too (Spell Sniper: spell attacks).
  const tags = actionTags(raw);
  const both = [...(tags.includes("spell") ? ["range.spell"] : []), "range"];
  // One reading for nearly every Action, which has none of them.
  const any = item.actor.getStatistic([...both, "range.normal", "range.long", "range.multiplier", "range.normal.multiplier", "range.long.multiplier"], {item, tags});
  if ( !any?.applied?.length && !any?.totalModifier ) return raw;
  const bonus = Number(item.actor.getStatistic(both, {item, tags})?.totalModifier) || 0;
  const changed = band => {
    const own = Number(item.actor.getStatistic([`range.${band}`], {item, tags})?.totalModifier) || 0;
    const feet = Number(range[band].value) + bonus + own;
    return Math.max(Math.floor(feet * rangeFactor(item.actor, ["range.multiplier", `range.${band}.multiplier`], {item, tags})), 5);
  };
  const normal = changed("normal");
  const long = range.long?.value ? changed("long") : null;
  if ( (normal === Number(range.normal.value)) && (!long || (long === Number(range.long.value))) ) return raw;
  return {...raw, range: {...range, normal: {...range.normal, value: normal}, ...(long ? {long: {...range.long, value: Math.max(long, normal)}} : {})}};
}

/**
 * A creature that succeeds against the Action takes half its damage rather than none, while its creature has a
 * `half-on-success` RollOutcome whose predicate holds for the Action's tags (2024 Potent Cantrip: cantrips): on
 * `imposed.save`, a creature that saves; on `attack` (or `attack.<statistic>`), a creature its attack misses (each of
 * its damage parts without a `missOutcomePolicy` gets "half").
 */
function withHalfOnSuccess(raw, actor) {
  const halves = domains => (actor?.getRollOutcomes?.(domains, {context: {tags: raw.tags ?? []}}) ?? [])
    .some(outcome => outcome.outcome === "half-on-success");
  let halved = raw;
  if ( raw?.save && !raw.save.check && (raw.damage ?? []).some(entry => entry?.saveOutcomePolicy?.success === "none") && halves(["imposed.save"]) ) {
    halved = {...halved, damage: halved.damage.map(entry => ((entry?.saveOutcomePolicy?.success === "none")
      ? {...entry, saveOutcomePolicy: {...entry.saveOutcomePolicy, success: "half"}} : entry))};
  }
  if ( raw?.attack && (raw.damage ?? []).some(entry => entry?.missOutcomePolicy == null)
    && halves(["attack", `attack.${raw.attack.statistic ?? "weapon"}`]) ) {
    halved = {...halved, damage: halved.damage.map(entry => ((entry?.missOutcomePolicy == null) ? {...entry, missOutcomePolicy: "half"} : entry))};
  }
  return halved;
}

/**
 * A choice another of its creature's features adds to the Action (`flags.wildpath.choiceFor: {identifier, choice}` on an
 * active feature, or on one of its Actions: Restoring Touch's conditions on Lay on Hands, Fast Hands' Bonus Action on a
 * magic item's), for the Actions whose source identifier it names, or that it describes (`choiceFits`: Overchannel).
 */
function withContributedChoices(raw, item) {
  if ( !raw ) return raw;
  // Once each: a feature held twice, or carried by each of its Actions, adds its choice once.
  const seen = new Set((raw.configuration ?? []).map(entry => entry?.id));
  const added = [...(item?.actor?.items ?? [])].filter(feature => (feature?.system?.active !== false)
    && choiceFits(feature?.flags?.wildpath?.choiceFor, raw, item)).map(feature => feature.flags.wildpath.choiceFor.choice)
    .filter(choice => choice?.id && !seen.has(choice.id) && seen.add(choice.id));
  return added.length ? {...raw, configuration: [...(raw.configuration ?? []), ...clonePlain(added)]} : raw;
}

/** The choice of which concentration a new one ends, its options' values this prefix and the cast (a stored cast may be ""). */
export const ENDS_CONCENTRATION_CHOICE = "ends-concentration";
export const ENDS_CAST_PREFIX = "cast:";

/** An Action that starts a concentration, of a creature keeping several and with no room for one more: which it ends, the oldest first. */
function withEndedConcentration(raw, actor) {
  const kept = startsConcentration(raw) ? actor?.crowdedConcentrations?.() : null;
  if ( !kept?.length ) return raw;
  const options = kept.map(({cast, name}) => ({id: `${ENDS_CAST_PREFIX}${cast}`, value: `${ENDS_CAST_PREFIX}${cast}`, label: name}));
  return {...raw, configuration: [...(raw.configuration ?? []), {id: ENDS_CONCENTRATION_CHOICE, type: "select-one", label: "WILDPATH.CONCENTRATION.WhichEnds",
    required: true, defaultValue: options[0].id, options}]};
}

/**
 * What a predicate over an Action reads (`choiceFor.actions`, a `spells` choice's `actions`): its tags (`actionTags`:
 * `magical`, `cost:action`, `attack:weapon`...), how it came to its creature (`grantedBy.type` and `grantedBy.step`,
 * cast-options.mts grantFacts), its spell level (`spellLevel`: its slot choice's lowest, else its
 * `metadata.spellLevel`, else 0), its `targeting` (`targeting.type`, `targeting.notSelf`) and the weapon mastery its creature
 * uses with it (`mastery`, helpers/weapon-mastery.mts; null without one).
 */
function actionFacts(raw, item) {
  const targeting = (typeof raw?.targeting === "string") ? {type: raw.targeting} : (raw?.targeting ?? null);
  return {tags: actionTags(raw), grantedBy: grantFacts(item, item?.actor),
    spellLevel: spellBaseLevel(raw) ?? (Number(raw?.metadata?.spellLevel) || 0), targeting, mastery: raw?.attack?.mastery ?? null};
}

/**
 * Whether a feature's `choiceFor` names this Action: by its `identifier`; by `actions`, a predicate over what
 * `actionFacts` says of it; or by `spell:
 * {lists?, minLevel?, damage?}`, a spell on one of those class spell lists (`metadata.spellLists`), of at least that level
 * (a cantrip's is 0), that deals damage when `damage` (Overchannel's wizard spells of level 1+). shortcut: a spell on the
 * list counts whichever class prepared it; upgrade when spells record the class they are cast through.
 */
function choiceFits(choiceFor, raw, item) {
  if ( choiceFor?.identifier ) return choiceFor.identifier === item?.flags?.wildpath?.source?.identifier;
  if ( choiceFor?.actions ) return evaluatePredicate(choiceFor.actions, actionFacts(raw, item)).ok;
  const spell = choiceFor?.spell;
  if ( !spell || !(raw.tags ?? []).includes("spell") ) return false;
  const lists = spell.lists ?? [];
  return (!lists.length || (raw.metadata?.spellLists ?? []).some(list => lists.includes(list)))
    && ((spellBaseLevel(raw) ?? 0) >= (Number(spell.minLevel) || 0)) && (!spell.damage || !!raw.damage?.length);
}

/**
 * Options offered at its creature's level only (`option.level {min?, max?, class?}`: a Steel Defender from artificer
 * level 3, its improved form from 15), worked out whenever the Action is read. Without a creature, all of them.
 */
/**
 * An area whose size is a ValueExpression (`area.size.value`: an Emanation sized by a table on its creature's class
 * level, 5 feet then 10) is that many feet for the Action's creature, worked out whenever the Action is read, so its
 * placement, its preview and the authority's targets all see one number. Without a creature, or with a size its creature
 * can't read (a class it lacks, and no `default`), it stays as written, and the area has no size.
 */
function withAreaSize(raw, actor) {
  const written = raw?.area?.size?.value;
  if ( !actor || !isPlainObject(written) ) return raw;
  const size = evaluateValueExpression(written, {actor, actorSystem: actor.system});
  if ( !size.ok || !Number.isFinite(Number(size.value)) ) return raw;
  return {...raw, area: {...raw.area, size: {...raw.area.size, value: Math.max(0, Number(size.value))}}};
}

/**
 * Each count of the Action (`item-count`, `creature-count`, `party-size`) as the number its creature has now, worked out
 * whenever the Action is read (withCounts). An Action that is no Item's (a Trigger's own) has its caller's `options.actor`,
 * the creature that runs it.
 */
export function withItemCounts(raw, actor) {
  return actor ? withCounts(raw, {actor}) : raw;
}

function withSummonLevels(raw, actor) {
  const choices = raw?.configuration;
  if ( !actor || !Array.isArray(choices) || !choices.some(choice => (choice?.options ?? []).some(option => option?.level)) ) return raw;
  const levelFor = range => Number(evaluateValueExpression(range.class ? {type: "class-level", class: range.class} : {type: "character-level"},
    {actor, actorSystem: actor.system}).value) || 0;
  const fits = option => !option?.level || (((option.level.min ?? 0) <= levelFor(option.level)) && (levelFor(option.level) <= (option.level.max ?? Infinity)));
  return {...raw, configuration: choices.map(choice => (Array.isArray(choice?.options) ? {...choice, options: choice.options.filter(fits)} : choice))};
}

/**
 * Options offered by the rarity of the Item that brought the Action (`option.rarity`, the granting gear's
 * `system.rarity`): a Rod of the Pact Keeper, Wand of the War Mage or Armor +1, +2 or +3 the GM made Rare offers only its
 * Rare tier on every use (Q44, Q108 (a)). A choice none of whose options has that rarity, or gear with none set, keeps
 * every option, its holder picking (Q108 (b)'s default). Options keep their values, so the chosen index is unchanged.
 */
function withGrantedRarity(raw, item) {
  const choices = raw?.configuration;
  const grantedBy = item?.flags?.wildpath?.grantedBy;
  if ( !grantedBy || !Array.isArray(choices) || !choices.some(choice => (choice?.options ?? []).some(option => option?.rarity)) ) return raw;
  const rarity = [...(item.actor?.items ?? [])].find(entry => entry?.id === grantedBy)?.system?.rarity;
  if ( !rarity ) return raw;
  return {...raw, configuration: choices.map(choice => (((choice?.options ?? []).some(option => option?.rarity === rarity))
    ? {...choice, options: choice.options.filter(option => option.rarity === rarity)} : choice))};
}

/** The kinds of ammunition a weapon fires (a stack's `flags.wildpath.source.subtype`); the Builder offers them as suggestions. */
export const AMMUNITION_KINDS = Object.freeze(["arrow", "crossbowBolt", "slingBullet", "blowgunNeedle", "firearmBullet"]);

/**
 * Its creature's Items of the given kinds, by Item id: what an Item enchantment (an infusion) may pick. `weapon`: each
 * weapon, as its attack names it (`weapon:<id>`: the gear granting the attack, else the attack's own Action, as an SRD
 * Dagger is), once for its several attacks (weaponForms); `armor`, or armor of a category (`light`, `medium`, `heavy`: its
 * `system.armor`); `shield`; `ammunition`, a stack of one of its kinds; `other`, gear that is no weapon, armor or Shield (ammunition too); none: any of
 * its gear and weapons. `notBases`: none whose base item identifier (`flags.wildpath.source.identifier`) it lists
 * (Mithral Armor's `["hide-armor"]`). `bases`: only those (Elven Chain's Chain Mail or Chain Shirt), and any without one; a
 * weapon's is its attack's (`weapon.base`). `melee`: of the weapons, only those with a melee attack (Flame Tongue).
 */
function ownGear(items, attacks, {kinds=[], notBases=[], bases=[], melee=false}={}) {
  const weapons = new Map();
  const weaponBases = new Map();
  for ( const action of attacks ) {
    const {type, weapon} = action.system.definition.attack;
    if ( melee && (type !== "melee") ) continue;
    const id = action.flags?.wildpath?.grantedBy ?? action.id;
    if ( weaponForms(action, items).some(form => weapons.has(form.id)) || weapons.has(id) ) continue;
    weapons.set(id, items.find(item => item.id === id) ?? action);
    weaponBases.set(id, weapon.base);
  }
  const kindOf = item => (weapons.has(item.id) ? "weapon" : (item.system?.armor === "shield") ? "shield" : item.system?.armor ? "armor" : "other");
  const ammunition = item => AMMUNITION_KINDS.includes(item.flags?.wildpath?.source?.subtype);
  return [...new Set([...weapons.values(), ...items.filter(item => item.type === "gear")])]
    .filter(item => !kinds?.length || kinds.includes(kindOf(item)) || ((kindOf(item) === "armor") && kinds.includes(item.system.armor))
      || (kinds.includes("ammunition") && ammunition(item)))
    .filter(item => {
      const base = weaponBases.get(item.id) ?? item.flags?.wildpath?.source?.identifier;
      return !notBases?.includes(base) && (!base || !bases?.length || bases.includes(base));
    })
    .map(item => ({id: item.id, value: item.id, label: item.name}));
}

/**
 * The spells its creature's features let it mark (`flags.wildpath.spellChoice` on an active feature, spellcasting.mts):
 * a spell marked for a choice that fits it (its level, its costs) is also cast at its own level, free (Spell Mastery:
 * `metadata.freeCastLevel`) or from the choice's pool while its creature has it (Mystic Arcanum's `mystic-arcanum.<level>`,
 * Signature Spells' `signature-spell.<n>`).
 */
function withSpellChoices(raw, item) {
  const choice = raw?.configuration?.find(entry => entry?.id === "spell-slot");
  const level = choice ? spellBaseLevel(raw) : null;
  if ( !level ) return raw;
  const pools = new Set((item.actor?.system?.pools ?? []).map(pool => pool.id));
  let slot = choice;
  for ( const spellChoice of spellChoices(item.actor) ) {
    const mark = spellChoiceMark(spellChoice, item);
    if ( (mark === null) || !fitsSpellChoice(spellChoice, raw) ) continue;
    const capability = spellChoicePool(spellChoice, mark, level);
    if ( !capability ) {
      // Free without being a Ritual, so not named as one.
      const {metadata, ...opened} = freeSlotBranch(slot, level);
      const {freeCastAs: _named, ...plain} = metadata ?? {};
      slot = {...opened, metadata: plain};
    }
    else if ( pools.has(capability) ) slot = {...slot, cost: {anyOf: [...(slot.cost?.anyOf ?? []), [{capability, amount: 1}]]},
      levelByResourceId: {...(slot.levelByResourceId ?? {}), [capability]: level}};
  }
  return (slot === choice) ? raw : {...raw, configuration: raw.configuration.map(entry => ((entry === choice) ? slot : entry))};
}

/**
 * A spell a feature lets its creature cast once without a slot (`flags.wildpath.freeCast: {spells, resourceId}` on an active
 * feature: Faithful Steed's Find Steed, once per Long Rest; `granted: true` for the spells the feature gave, Magic
 * Initiate's level 1 spell; `fromFeatures` for those the features with these identifiers gave, Natural Recovery's Circle
 * Spells; `{spell}` in the id is the spell's identifier, a pool for each: a tiefling's legacy): its slot choice may spend that pool instead, at the spell's own level, while the pool is there.
 */
function withFreeCasts(raw, item) {
  const identifier = item?.flags?.wildpath?.source?.identifier;
  const choice = identifier ? raw?.configuration?.find(entry => entry?.id === "spell-slot") : null;
  const level = choice ? spellBaseLevel(raw) : null;
  if ( !level ) return raw;
  const pools = new Set((item.actor?.system?.pools ?? []).map(pool => pool.id));
  // The feature that gave it, by identifier (`fromFeatures`: Natural Recovery's Circle Spells).
  const grantor = [...(item.actor?.items ?? [])].find(entry => entry?.id && (entry.id === item.flags?.wildpath?.grantedBy))
    ?.flags?.wildpath?.source?.identifier ?? null;
  const capabilities = [...new Set([...(item.actor?.items ?? [])].filter(entry => entry?.system?.active !== false)
    .filter(entry => entry?.flags?.wildpath?.freeCast?.spells?.includes(identifier)
      || (entry?.flags?.wildpath?.freeCast?.granted && entry.id && (entry.id === item.flags?.wildpath?.grantedBy))
      || (grantor && entry?.flags?.wildpath?.freeCast?.fromFeatures?.includes(grantor)))
    // Each copy's own pool (`{item}`: Magic Initiate taken twice).
    .map(entry => String(entry.flags.wildpath.freeCast.resourceId).replaceAll("{item}", String(entry.id ?? ""))
      .replaceAll("{spell}", identifier))
    .filter(resourceId => pools.has(resourceId)))];
  if ( !capabilities.length ) return raw;
  return {...raw, configuration: raw.configuration.map(entry => ((entry !== choice) ? entry : {...entry,
    cost: {anyOf: [...(entry.cost?.anyOf ?? []), ...capabilities.map(capability => [{capability, amount: 1}])]},
    levelByResourceId: {...(entry.levelByResourceId ?? {}), ...Object.fromEntries(capabilities.map(capability => [capability, level]))}}))};
}

/** The ability of a Spell Scroll's reader that casts no spells, where the table lets anybody read one (`scrollReaders`). */
export const SCROLL_ABILITY = "intellect";

/** A creature's spellcasting ability: its class's, else an NPC's own; "" or null without one. */
export const spellcastingAbilityOf = actor => actor?.system?.spellcasting?.ability || actor?.system?.details?.spellcastingAbility || null;

/**
 * A spell a feature gave its creature, cast with the feature's own ability (`flags.wildpath.castingAbilities` on the
 * granting feature: Magic Initiate's Intelligence, Wisdom or Charisma): the best of them, for its spell attack, its save DC
 * and every spellcasting modifier in it that names no ability or class of its own, and every `ability: "spellcasting"`. A
 * Spell Scroll read by a creature with no spellcasting ability is cast with Intellect (SCROLL_ABILITY).
 */
export function withGrantedCastingAbility(raw, item) {
  const grantedBy = item?.flags?.wildpath?.grantedBy;
  const given = grantedBy ? [...(item.actor?.items ?? [])].find(entry => entry?.id === grantedBy)?.flags?.wildpath?.castingAbilities : null;
  const abilities = given ?? ((raw?.scroll && item?.actor && !spellcastingAbilityOf(item.actor)) ? [SCROLL_ABILITY] : null);
  if ( !raw || !Array.isArray(abilities) || !abilities.length || !(raw.tags ?? []).includes("spell") ) return raw;
  const score = ability => Number(item.actor?.system?.abilities?.[ability]?.value) || 0;
  const ability = abilities.reduce((best, entry) => ((score(entry) > score(best)) ? entry : best));
  const pin = value => {
    if ( Array.isArray(value) ) return value.map(pin);
    if ( !value || (typeof value !== "object") ) return value;
    const copy = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, pin(entry)]));
    // An ability named "spellcasting" too (an attack it uses: `uses[].with.attack`), which would read the class's.
    return (((value.type === "spellcasting-modifier") && !value.ability && !value.class) || (value.ability === "spellcasting"))
      ? {...copy, ability} : copy;
  };
  const pinned = pin(raw);
  return raw.attack?.statistic === "spell" ? {...pinned, attack: {...pinned.attack, ability}} : pinned;
}

/** Whether its one way to pay takes one Action (beside whatever else: a charge). */
const costsOneAction = costs => !costs?.anyOf && normalizeArray(costs?.allOf).some(cost => (cost?.capability === "action") && ((cost.amount ?? 1) === 1));

function withExtraAttacks(stored, item) {
  const actor = item?.actor ?? null;
  // Read once, here: a cost changed later (a use of it by another Action, free) is no longer an attack's to replace.
  const replaces = (stored?.replacesAttack === true) && costsOneAction(stored.costs);
  const {replacesAttack: _read, ...rest} = replaces ? stored : {};
  const raw = replaces ? rest : stored;
  const allOf = raw?.costs?.allOf;
  if ( ((raw?.attack?.statistic !== "weapon") && !replaces) || !Array.isArray(allOf) || raw.costs.anyOf
    || !allOf.some(cost => cost?.capability === "action") || (typeof actor?.getExtraAttacks !== "function") ) return raw;
  const resourceId = actor.getExtraAttacks()[0];
  const pool = (actor.system?.pools ?? []).find(entry => entry.id === resourceId);
  if ( !pool || oneAttackOnly(actor) ) return raw;
  const others = allOf.filter(cost => cost?.capability !== "action");
  const {fired=false, ...loading} = loadingShots(raw, item);
  // The attacks it has left are for another weapon: said so, not that no Action is left.
  if ( fired && (Number(pool.value) > 0) ) loading.unpaidReason = "WILDPATH.ACTIONBAR.Reason.LoadingShot";
  return {...raw, ...(fired ? {} : {costs: {anyOf: [[{capability: resourceId, amount: 1}, ...others], allOf]}}),
    restores: [...(raw.restores ?? []), {resourceId, amount: Math.max(Number(pool.max) || 0, 1)}],
    ...(Object.keys(loading).length ? {metadata: {...raw.metadata, ...loading}} : {})};
}

/** Whether it is an attack with a Loading weapon that no `loading.ignored` Modifier above 0 lifts (Crossbow Expert). */
const isLoading = (raw, item) => Boolean(raw?.attack?.properties?.includes("loading"))
  && !(Number(item.actor.getStatistic?.("loading.ignored", {item, tags: attackTags(item.actor, raw, {item}).tags})?.totalModifier) > 0);

/**
 * The Loading property: one shot with that weapon per Action, however many attacks the Action gives. What an attack of the
 * Attack action records of it with its payment (`metadata.loadingShot`, in `flags.wildpath.onceUsed` as `loading:<weapon Item
 * id>`), the shots a new Action's attack forgets (`metadata.reloads`), and whether this weapon was already `fired` with this
 * one, so the pool the Action filled does not pay for it.
 */
function loadingShots(raw, item) {
  const actor = item?.actor ?? null;
  const turn = combatTurnKey(actor);
  if ( !turn || !raw?.attack ) return {};
  const reloads = Object.entries(actor.flags?.wildpath?.onceUsed ?? {}).filter(([key, when]) => (when === turn) && key.startsWith("loading:"))
    .map(([key]) => ({key, turn}));
  const forget = reloads.length ? {reloads} : {};
  if ( !isLoading(raw, item) ) return forget;
  const key = `loading:${attackTags(actor, raw, {item}).weaponId ?? item.id}`;
  return {loadingShot: {key, turn}, ...forget, fired: reloads.some(entry => entry.key === key)};
}

/** Whether its creature makes only one attack with an Attack action (a `ResourceCap` of 1 on `attacks`: Slow). */
const oneAttackOnly = actor => (actor?.system?.resourceCaps?.attacks ?? Infinity) <= 1;

/**
 * With only one attack an Attack action, a monster's attack once it has attacked this turn costs an Action of its own: what
 * its Multiattack's pools have left pays for nothing. shortcut: a cap of 2 or more limits nothing; upgrade by counting the
 * turn's attacks when content needs it.
 */
function withAttackLimit(raw, actor) {
  if ( !raw?.attack || !oneAttackOnly(actor) || (actor.flags?.wildpath?.attackTurn !== combatTurnKey(actor)) ) return raw;
  const ways = (raw.costs?.anyOf ?? [raw.costs?.allOf]).map(normalizeArray);
  const kept = ways.filter(way => !way.some(cost => ATTACK_POOL.test(cost?.capability ?? "")));
  if ( kept.length === ways.length ) return raw;
  return {...raw, costs: (kept.length > 1) ? {anyOf: kept} : {allOf: kept[0] ?? [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}};
}

/**
 * A weapon attack by what others open (`AttackOpening`), this combat turn. One that opens another says so
 * (`metadata.opensAttack`: what its payment records in `flags.wildpath.onceUsed` when it is part of the Attack action).
 * One an attack with another weapon opened, once its creature can't pay it as an attack of its own, is that extra attack:
 * a Bonus Action, or nothing (`free`), without a positive ability modifier in its damage (`attack.abilityDamage: false`)
 * unless the rule keeps it, its use recorded (`metadata.openedAttack`). Read here, so the bar, the odds and the authority
 * agree. A rule with `near` or `onHit` records whom its openers attacked (or hit) too, and `near` limits the opened attack to
 * creatures that near one of them. Of several that open it, one it can pay for that binds it to no creature comes first, so
 * Horde Breaker with nobody near never holds back the Light property's; then a free one.
 */
function withAttackOpenings(raw, item) {
  const actor = item?.actor ?? null;
  const isAction = cost => cost?.capability === ECONOMY_CAPABILITIES.ACTION;
  const ways = (raw?.costs?.anyOf ?? [raw?.costs?.allOf]).map(normalizeArray).filter(way => way.some(isAction));
  if ( (raw?.attack?.statistic !== "weapon") || !raw.attack.weapon || !ways.length || (typeof actor?.getAttackOpenings !== "function") ) return raw;
  const turn = combatTurnKey(actor);
  if ( !turn || oneAttackOnly(actor) ) return raw;
  const used = actor.flags?.wildpath?.onceUsed ?? {};
  const {weaponId, weaponFormIds, tags} = attackTags(actor, raw, {item});
  const facts = {tags: raw.attack.mastery ? [...tags, `mastery:${raw.attack.mastery}`] : tags};
  const fits = predicate => evaluatePredicate(predicate, facts).ok;
  const openings = actor.getAttackOpenings();
  // This turn's openers of a rule: each one's weapon, and the Tokens it attacked (attackOpeningPlans' record).
  const openers = ({key}) => Object.entries(used).flatMap(([record, when]) => {
    const [then, ...targets] = String(when).split(" ");
    return ((then === turn) && record.startsWith(`opens:${key}:`)) ? [{weapon: record.slice(`opens:${key}:`.length), targets}] : [];
  });
  const answering = opening => openers(opening).filter(({weapon, targets}) =>
    ([weaponId, ...weaponFormIds].includes(weapon) === (opening.weapon === "same")) && (!opening.near || targets.length));
  const isFree = opening => Boolean(opening.free && fits(opening.free));
  // A Loading weapon fires once per Action, so no free attack follows with the weapon just fired.
  const loading = isLoading(raw, item);
  // One attack at a creature near the first (Cleave) is no attack on everyone in an area (a weapon action's sweep).
  const area = raw.targeting?.type === "area";
  const opened = openings.filter(opening => (used[`opened:${opening.key}`] !== turn) && !(opening.near && area) && fits(opening.attack) && answering(opening).length
    && !(loading && isFree(opening) && (opening.weapon === "same")));
  const payable = cost => resolvePaymentOptions({cost, resources: economyResourcesFromActorResources(actor.system),
    action: {tags: actionTags(raw)}}).options.length > 0;
  const opens = openings.filter(opening => fits(opening.opener)).map(opening => ({key: `opens:${opening.key}:${weaponId}`, turn,
    ...(opening.anyAttack ? {anyAttack: true} : {}),
    ...(opening.onHit ? {onHit: true} : {}), ...((opening.near || opening.onHit) ? {targets: openers(opening).find(({weapon}) => weapon === weaponId)?.targets ?? []} : {})}))
    .filter(({key, targets}) => targets || (used[key] !== turn));
  if ( opened.length && !payable(raw.costs) ) {
    const costOf = opening => {
      const free = isFree(opening);
      const costs = ways.map(way => way.flatMap(cost => (!isAction(cost) ? [cost] : free ? [] : [{...cost, capability: ECONOMY_CAPABILITIES.BONUS_ACTION}])));
      return (costs.length > 1) ? {anyOf: costs} : {allOf: costs[0]};
    };
    const rank = opening => (payable(costOf(opening)) ? 0 : 4) + (opening.near ? 2 : 0) + (isFree(opening) ? 0 : 1);
    const [opening] = opened.sort((a, b) => rank(a) - rank(b));
    const {key, label, near, unattacked} = opening;
    const eligible = near ? {all: [...(raw.targeting?.eligible ? [raw.targeting.eligible] : []),
      ...(unattacked ? [{not: {oneOf: {path: "tokenId", values: openers(opening).flatMap(({targets}) => targets)}}}] : []),
      {any: answering(opening).flatMap(({targets}) => targets).map(id => ({all: [{atMost: {path: `feetTo.${id}`, value: near}},
        {not: {equals: {path: "tokenId", value: id}}}]}))}]} : null;
    // An attack all the same: it opens what any attack does (`anyAttack`), but never its own rule's again.
    const opensToo = opens.filter(entry => entry.anyAttack && (entry.key !== `opens:${key}:${weaponId}`));
    // It is no Attack action of its own, so it fills none of the pools that one's other attacks are paid from.
    const pools = new Set(normalizeArray(raw.costs.anyOf).flat().map(cost => cost?.capability));
    return {...raw, costs: costOf(opening),
      ...(opening.abilityDamage ? {} : {attack: {...raw.attack, abilityDamage: false}}), ...(eligible ? {targeting: {...raw.targeting, eligible}} : {}),
      restores: normalizeArray(raw.restores).filter(entry => !pools.has(entry?.resourceId)),
      metadata: {...raw.metadata, openedAttack: {key: `opened:${key}`, turn, label}, ...(opensToo.length ? {opensAttack: opensToo} : {})}};
  }
  return opens.length ? {...raw, metadata: {...raw.metadata, opensAttack: opens}} : raw;
}

export function actionDefinitionFromAction(action, options={}) {
  if ( !action ) {
    return validationFailure(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "Action is required.", "action");
  }
  return actionDefinitionFromItem(action, options);
}

/* -------------------------------------------- */

/**
 * Whether completing an Action starts a new concentration (2024: casting another concentration spell ends the
 * one you have): an effect, lasting area or summon it sustains. A converted follow-up of the same spell (Move Mark,
 * `metadata.followUp`) continues its concentration instead.
 */
export function startsConcentration(definition) {
  if ( !definition || definition.metadata?.followUp ) return false;
  return (definition.effects ?? []).some(effect => effect?.concentration) || Boolean(definition.area?.persistence?.concentration)
    || Boolean(definition.summon?.concentration) || Boolean(definition.transform?.concentration) || Boolean(definition.concentration);
}

/* -------------------------------------------- */

/**
 * Its costs with each amount worked out from the event it answers (`amountExpression`, read with `{event}`: an Ioun
 * Stone of Absorption spends the cancelled spell's level, `event.data.castLevel`); an amount of 0 (a cantrip) spends
 * nothing. Null when an expression has no value (no event: used from the sheet), which no payment can meet. With its
 * payer's `actorSystem` (or a function giving it, asked only when an amount is worked out) it may also read the payer's own pools (`resource-current`: a Hydra's turn end spending all its
 * "heads lost" pool).
 */
export function costsAtEvent(costs, event, actorSystem=null) {
  const requirements = costs?.anyOf ? costs.anyOf.flat() : (costs?.allOf ?? []);
  if ( !requirements.some(requirement => requirement?.amountExpression) ) return costs;
  if ( typeof actorSystem === "function" ) actorSystem = actorSystem();
  let missing = false;
  const at = branch => branch.map(requirement => {
    if ( !requirement?.amountExpression ) return requirement;
    const result = evaluateValueExpression(requirement.amountExpression, {event, ...(actorSystem ? {actorSystem} : {})});
    if ( !result.ok ) missing = true;
    const {amountExpression: _expression, ...rest} = requirement;
    return {...rest, amount: Math.max(Math.trunc(Number(result.value) || 0), 0)};
  }).filter(requirement => requirement.amount !== 0);
  const worked = costs.anyOf ? {anyOf: costs.anyOf.map(at)} : {allOf: at(costs.allOf)};
  return missing ? null : worked;
}

/**
 * The level a spell is cast at, as its events carry it (`event.data.castLevel` on action.declared and action.completed):
 * its slot's, else the spell's own (0 for a cantrip); null for an Action that is no spell.
 */
export function castLevelOf(state) {
  const definition = state?.actionDefinition ?? {};
  if ( !(definition.tags ?? []).includes("spell") ) return null;
  return finiteNumber(state.configuration?.castingLevel ?? state.configuration?.metadata?.castingLevel ?? definition.metadata?.spellLevel);
}

export function actionDefinitionActivationCost(definition) {
  const cost = normalizeActivationCost(definition?.costs ?? {allOf: []});
  if ( cost.anyOf ) return {
    anyOf: cost.anyOf.map(branch => branch.map(costRequirementForPayment).filter(requirement => requirement.amount > 0))
  };
  return {
    allOf: (cost.allOf ?? []).map(costRequirementForPayment).filter(requirement => requirement.amount > 0)
  };
}

/**
 * Whether a creature's Action is its controller's to take: it costs its controller something (`controllerCosts`: a
 * summoner's Bonus Action, a crew's Action), or its controller takes it for free (`byController`: a pack's move).
 */
export function controllerPaid(definition) {
  const cost = actionDefinitionActivationCost({costs: definition?.controllerCosts});
  return Boolean((definition?.byController === true) || cost.allOf?.length || cost.anyOf?.length);
}

/* -------------------------------------------- */

export function actionDefinitionToResolverInput(definition, {
  actorSystem=null,
  source=null,
  targets=[],
  targeting=null,
  attack=null,
  save=null,
  check=null,
  damage=null,
  sourceDamage=null,
  healing=null,
  ownHealing=null,
  effects=null,
  context={},
  policies={}
}={}) {
  const normalized = normalizeActionDefinition(definition);
  const evaluationContext = {
    actorSystem,
    source,
    targets,
    action: normalized,
    actionDefinition: normalized,
    ...(context ?? {})
  };
  const base = {
    context: {
      ...context,
      actionDefinition: normalized,
      areaDefinition: normalized.area,
      rangeDefinition: normalized.range,
      originDefinition: normalized.origin,
      durationDefinition: normalized.duration,
      configurationDefinitions: normalized.configuration
    },
    policies: {
      ...normalized.policies,
      ...policies
    },
    targeting: targetingFromDefinition(normalized, {source, targeting, evaluationContext}),
    attack: resolverRequestFromAttackDefinition(normalized.attack, attack),
    save: resolverRequestFromSaveDefinition(normalized.save, save, evaluationContext),
    check: normalized.check ? mergeResolverRequest({ability: normalized.check.ability ?? null, skill: normalized.check.skill ?? null,
      ...(normalized.check.tool ? {tool: normalized.check.tool} : {}), ...(normalized.check.skills ? {skills: normalized.check.skills} : {}), ...(normalized.check.contest ? {contest: normalized.check.contest} : {}),
      dc: normalized.check.contest ? null : resolveSaveDCDefinition(normalized.check.dc, evaluationContext), policy: normalized.check.policy ?? {}}, check) : check ?? null,
    damage: resolverRequestFromDamageDefinition(normalized, damage, evaluationContext, attack?.magical === true),
    healing: resolverRequestFromHealingDefinition(normalized, healing, evaluationContext),
    effects: resolverRequestFromEffectsDefinition(normalized, effects, evaluationContext),
    // Its damage to its own source, its rolled amounts kept (the pipeline's damage roll stage).
    ...(normalized.sourceDamage ? {sourceDamage: {components: normalized.sourceDamage.map((component, index) => damageComponentForResolver({
      component, index, runtimeComponents: normalizeArray(sourceDamage?.components), evaluationContext}))}} : {}),
    // Its healing for its own user or one creature its user picks (`appliesTo`), apart from its targets' (the pipeline's
    // healing roll and healing stages), its rolled amounts kept. One counting the damage dealt (`amount`) is worked out
    // once that damage is planned, so it has no amount here.
    ...(normalized.healing.some(component => component.appliesTo) ? {ownHealing: {components: normalized.healing
      .filter(component => component.appliesTo).map((component, index) => ({
        ...(component.amount ? {id: component.id, amount: null, dice: null, expression: clonePlain(component.expression),
          healingType: component.healingType, share: clonePlain(component.amount)}
          : healingComponentForResolver({component, index, runtimeComponents: normalizeArray(ownHealing?.components), evaluationContext})),
        appliesTo: clonePlain(component.appliesTo), saveOutcomePolicy: component.saveOutcomePolicy ?? null}))}} : {})
  };

  return {
    ...base,
    targets: targets.length ? targets.map(clonePlain) : []
  };
}

/* -------------------------------------------- */

function targetingFromDefinition(definition, {source, targeting, evaluationContext}) {
  const targetDefinition = definition.targeting;
  if ( !targetDefinition ) return targeting ?? null;

  // A count that grows with its creature (Eldritch Blast's beams by character level) is its row for this creature, as a
  // cantrip's dice are.
  const rowed = (targetDefinition.count?.type === "table") ? selectTableRows(targetDefinition.count, evaluationContext) : null;
  // One worked out from its creature ("up to your Presence modifier, minimum of one") is that number here: the targeting stage
  // that reads it knows no creature, and would count 0.
  const worked = (targetDefinition.count && (typeof targetDefinition.count === "object") && !rowed) ? evaluateValueExpression(targetDefinition.count, evaluationContext) : null;
  const count = (rowed?.type === "constant") ? Number(rowed.value) : (worked?.ok ? worked.value : targetDefinition.count);
  const refinementPolicy = {
    ...(targetDefinition.refinementPolicy ?? {}),
    ...(count != null ? {
      // "Up to three creatures" sets its own minimum; otherwise a required count is exact.
      minSelections: targetDefinition.refinementPolicy?.minSelections ?? (targetDefinition.required ? count : 0),
      maxSelections: count,
      // Its count is that many separate hits its user shares among its targets (Magic Missile's darts), each its own attack
      // when it has one (Scorching Ray's rays).
      ...(targetDefinition.repeatable ? {instances: count} : {})
    } : {})
  };
  const eligibilityPolicy = {
    ...(targetDefinition.eligibilityPolicy ?? {}),
    ...(targetDefinition.predicate ? {predicate: targetDefinition.predicate} : {})
  };
  const definitionTargets = targetDefinition.type === ACTION_TARGETING_TYPES.SELF && source
    ? [source]
    : [];

  return mergeResolverRequest({
    required: targetDefinition.required,
    eligibilityPolicy,
    refinementPolicy,
    targets: definitionTargets,
    metadata: {
      actionDefinitionId: definition.id,
      targetingType: targetDefinition.type,
      range: definition.range,
      area: definition.area
    }
  }, targeting);
}

function resolverRequestFromAttackDefinition(attackDefinition, runtimeAttack) {
  if ( !attackDefinition ) return runtimeAttack ?? null;
  return mergeResolverRequest({
    defenseKey: attackDefinition.defenseKey ?? "ac",
    policy: attackDefinition.policy ?? {},
    context: {attackDefinition}
  }, runtimeAttack);
}

function resolverRequestFromSaveDefinition(saveDefinition, runtimeSave, evaluationContext) {
  if ( !saveDefinition ) return runtimeSave ?? null;
  const resolved = saveDefinition.dc
    ? resolveSaveDCDefinition(saveDefinition.dc, evaluationContext)
    : null;
  // Its creature's bonus to the DC (`dc.spell`: Innate Sorcery), which the runtime works out.
  const bonus = Number(runtimeSave?.dcBonus) || 0;
  const dc = (resolved && bonus && Number.isFinite(resolved.value)) ? {...resolved, value: resolved.value + bonus} : resolved;
  return mergeResolverRequest({
    saveKey: saveDefinition.saveKey ?? saveDefinition.ability ?? saveDefinition.check?.[0] ?? null,
    // Its targets make an ability check in its place: nothing that speaks of saves counts for it.
    ...(saveDefinition.check ? {check: [...saveDefinition.check]} : {}),
    dc,
    dcKey: saveDefinition.dcKey ?? "save",
    policy: saveDefinition.policy ?? {},
    context: {saveDefinition}
  }, runtimeSave);
}

/**
 * What an Action's damage is caused by, as a Resistance, Immunity, Vulnerability or reduction limited by cause reads it
 * (`from`): its own tags (`spell`, `magical`, `fall`, a homebrew one), `magical` for every spell, and how it is dealt:
 * `attack` with its attack's kind (`melee`, `ranged`) and statistic (`weapon`, `spell`), `ranged-weapon` for an attack made
 * with a Ranged weapon (not a thrown Melee one), `save`, `area` (a lasting area's
 * triggers too: `metadata.fromArea`, runAuthorityAction).
 */
export function damageCauses(definition) {
  const tags = definition?.tags ?? [];
  const attack = definition?.attack;
  return [...new Set([...tags, tags.includes("spell") ? "magical" : null, attack ? "attack" : null, attack?.type, attack?.statistic,
    ((attack?.type === "ranged") && (attack.statistic === "weapon") && !attack.weapon?.melee) ? "ranged-weapon" : null,
    (definition?.save && !definition.save.check) ? "save" : null, ((definition?.targeting?.type === "area") || definition?.metadata?.fromArea) ? "area" : null]
    .filter(cause => (typeof cause === "string") && cause))];
}

/**
 * `components` with a Critical Hit's extra dice (Piercer: `criticalDice`) on the first component of a damage type each entry
 * names (`metadata.criticalDice`); run again once a draw has taken parts away (withDrawnParts), so a drawn part gets them.
 */
export function withRuleCriticalDice(components, criticalDice) {
  const entries = normalizeArray(criticalDice);
  if ( !entries.length ) return components;
  const added = new Map();
  for ( const entry of entries ) {
    const index = components.findIndex(component => !component.metadata?.subtract
      && (!entry.damageTypes?.length || entry.damageTypes.includes(component.damageType)));
    if ( index >= 0 ) added.set(index, (added.get(index) ?? 0) + (Number(entry.dice) || 0));
  }
  // One that got them before the draw and is not that part now (a repeat's copy) loses them, so they are added once.
  return components.map((component, index) => {
    if ( !added.get(index) && !component.metadata?.criticalDice ) return component;
    const {criticalDice: _before, ...metadata} = component.metadata ?? {};
    return {...component, metadata: {...metadata, ...(added.get(index) ? {criticalDice: added.get(index)} : {})}};
  });
}

/** `magicalWeapon`: its attack's weapon is magical by what is on it (actionCombatStatistics), whatever the Action's tags. */
function resolverRequestFromDamageDefinition(definition, runtimeDamage, evaluationContext, magicalWeapon=false) {
  // Dealing none of its own (a net; a Rug of Smothering's Grapple instead of its damage), it has only what rides on its
  // hit: a bonus to damage it does not deal is none.
  if ( !definition.damage.length && (!runtimeDamage || runtimeDamage.components?.length) ) return runtimeDamage ?? null;
  if ( !definition.damage.length ) {
    if ( !runtimeDamage.extraComponents?.length ) return null;
    runtimeDamage = {...runtimeDamage, modifierTotal: 0};
  }
  const runtimeComponents = normalizeArray(runtimeDamage?.components);
  // Extra damage from the creature's rules (ExtraDamage) follows the Action's own components.
  const extras = normalizeArray(runtimeDamage?.extraComponents)
    .map((component, index) => normalizeDamageDefinition(component, definition.damage.length + index));
  // A larger die rolled in place of the weapon's own (Martial Arts with a Monk weapon: `baseExpression`).
  const forcedTypes = normalizeArray(runtimeDamage?.forcedDamageTypes);
  const own = withForcedDamageType(runtimeDamage?.baseExpression ? definition.damage.map(component => ((component.provenance === "weapon-base")
    ? {...component, expression: clonePlain(runtimeDamage.baseExpression)} : component)) : definition.damage, forcedTypes);
  // A spell's damage says so (Spell Resistance: Resistance to damage from spells).
  const spell = (definition.tags ?? []).includes("spell");
  // Its dice's floor (Great Weapon Fighting: a 1 or 2 counts as 3), rolled as their `min` modifier: the highest that
  // applies to its damage type.
  const floors = normalizeArray(runtimeDamage?.dieMinimums);
  const floored = component => {
    const minimum = Math.max(0, ...floors.filter(entry => !entry.damageTypes?.length || entry.damageTypes.includes(component.damageType))
      .map(entry => Number(entry.minimum) || 0));
    return (component.dice && (minimum >= 2) && (minimum <= Number(component.dice.faces)))
      ? {...component, dice: {...component.dice, modifiers: [...new Set([...(component.dice.modifiers ?? []), `min${minimum}`])]}} : component;
  };
  // Its weapon's dice rolled twice, the higher kept (Savage Attacker: `bestOfTwo`).
  const twice = component => ((runtimeDamage?.bestOfTwo && (component.provenance === "weapon-base") && component.dice)
    ? {...component, dice: {...component.dice, metadata: {...(component.dice.metadata ?? {}), bestOfTwo: true}}} : component);
  // Its parts of a named type changed (`damageTypeChanges`), extra damage too; those a Critical Hit alone changes wait on the
  // part for the creature hit (`metadata.onCritical`, componentsForTargetFromDamage).
  const changes = normalizeArray(runtimeDamage?.damageTypeChanges);
  const hasWeapon = own.some(part => part.provenance === "weapon-base");
  const retyped = [...own, ...extras].map((component, index) => {
    const part = withTypeChanges(component, changes.filter(change => !change.critical));
    // One naming no type to change reaches the parts a plain `damage-types` does.
    const onCritical = changes.filter(change => change.critical && (change.fromTypes || ((index < own.length)
      && (!change.force || !hasWeapon || (component.provenance === "weapon-base")))));
    return onCritical.length ? {...part, metadata: {...(part.metadata ?? {}), onCritical}} : part;
  });
  const resolved = retyped.map((component, index) => twice(floored(damageComponentForResolver({
    component: spell ? {...component, tags: [...new Set([...(component.tags ?? []), "spell"])]} : component,
    index,
    runtimeComponents,
    evaluationContext
  }))));
  // Its own dice at their highest, unrolled (`maximumDice`: Sword of Sharpness against an object); its extras are rolled.
  // Those of the types `maximumDamageTypes` names are whosever they are.
  const maximized = index => ((runtimeDamage?.maximumDice === true) && (index < own.length))
    || (normalizeArray(runtimeDamage?.maximumDamageTypes).includes(resolved[index].damageType) && !resolved[index].metadata?.subtract);
  // The types its own parts may deal instead (`damageTypeOptions`: Exceptional Training's Force), its own type first, which
  // the damage adjustment picks from for each creature (withChosenDamageTypes).
  const typeOptions = (component, index) => {
    // Forced to one of several types (`forcedDamageTypes`), it picks among them.
    const forced = ((own[index]?.provenance === "weapon-base") || !own.some(part => part.provenance === "weapon-base")) ? forcedTypes : [];
    const others = (index < own.length) ? [...new Set([...normalizeArray(changes.length ? component.metadata?.damageTypeOptions : null), ...forced, ...normalizeArray(runtimeDamage?.damageTypeOptions)])]
      .filter(type => type !== component.damageType) : [];
    return others.length ? [component.damageType, ...others] : null;
  };
  // Its weapon's own dice a Critical Hit leaves undoubled (`criticalUndoubled`).
  const undoubled = component => (runtimeDamage?.criticalUndoubled === true) && (component.provenance === "weapon-base");
  const components = withRuleCriticalDice(resolved.map((component, index) => ((undoubled(component) || maximized(index) || typeOptions(component, index))
    ? {...component, metadata: {...(component.metadata ?? {}), ...(undoubled(component) ? {criticalUndoubled: true} : {}),
      ...(maximized(index) ? {maximized: true} : {}),
      ...(typeOptions(component, index) ? {damageTypeOptions: typeOptions(component, index)} : {})}} : component)), runtimeDamage?.criticalDice);
  return mergeResolverRequest({
    components,
    saveOutcomePolicy: firstDefined(definition.damage.map(component => component.outcomePolicy?.saveOutcomePolicy ?? component.saveOutcomePolicy)),
    weaponSize: firstDefined(definition.damage.map(component => component.weaponSize)),
    context: {damageDefinitions: definition.damage, causes: [...new Set([...damageCauses(definition), ...(magicalWeapon ? ["magical"] : [])])]}
  }, runtimeDamage && !runtimeDamage.components ? runtimeDamage : {...(runtimeDamage ?? {}), components});
}

function resolverRequestFromHealingDefinition(definition, runtimeHealing, evaluationContext) {
  if ( !definition.healing.length ) return runtimeHealing ?? null;
  // Its targets' only: its own user's (`appliesTo`) is `ownHealing`.
  // shortcut: a runtime healing bonus, reroll or maximum (Disciple of Life) reaches only its targets' healing; upgrade if one should reach its user's.
  const healing = definition.healing.filter(component => !component.appliesTo);
  if ( !healing.length ) return null;
  const runtimeComponents = normalizeArray(runtimeHealing?.components);
  // Its creature's reroll of low healing dice (`reroll`: Healer's Healing Rerolls), each die term's own `reroll`, never lower
  // than one it has and only below its faces.
  const reroll = Number(runtimeHealing?.reroll) || 0;
  const rerolled = node => (Array.isArray(node) ? node.map(rerolled) : ((node && (typeof node === "object"))
    ? (((node.type === "dice") && (Number(node.faces) > reroll)) ? {...node, reroll: Math.max(Number(node.reroll) || 0, reroll)}
      : Object.fromEntries(Object.entries(node).map(([key, value]) => [key, rerolled(value)]))) : node));
  // The dice its creature's healing Modifiers add (`dice`: +1d4), rolled with its first component as their numbers are added to it.
  const withDice = (component, index) => ((index === 0) ? {...component, expression: normalizeArray(runtimeHealing?.dice)
    .reduce((left, {number, faces, sign}) => ({type: (sign < 0) ? "subtract" : "add", terms: [left, {type: "dice", number, faces}]}),
      component.expression)} : component);
  const maximized = runtimeHealing?.maximumDice === true;
  const components = healing.map(withDice).map((component, index) => healingComponentForResolver({
    // Temporary Hit Points restore none, so their dice are rolled and keep theirs.
    component: ((component.healingType === "temporary") || !(reroll || maximized)) ? component : {...component,
      ...(reroll ? {expression: rerolled(component.expression)} : {}), ...(maximized ? {metadata: {...component.metadata, maximized: true}} : {})},
    index,
    runtimeComponents,
    evaluationContext
  }));
  return mergeResolverRequest({
    components,
    context: {healingDefinitions: healing}
  }, runtimeHealing && !runtimeHealing.components ? runtimeHealing : {...(runtimeHealing ?? {}), components});
}

/**
 * A custom effect's content keys (what it does), kept as written on its committed effect's definition
 * (`flags.wildpath.conditionEffect.definition`), where their readers find them while it lasts: the amount written into
 * its rules (stampEffectAmount), the RollTable its creature draws as its turn starts (the automation dispatcher), the
 * weapon it makes magical (magicalItem), the spell it holds for a later release (storedCast: Contingency), the Actions it
 * gives its creature (grantedActions: WildPathActiveEffect#_onCreate, effectGrantedItems). Applied again
 * with another value of one, it replaces the old effect (the commit resolver). A new content key a reader finds there
 * joins this list beside its normalizeEffectApplicationDefinition line; its lifecycle keys (endsWhen, restsLeft) keep
 * their own lines.
 */
export const CUSTOM_EFFECT_CONTENT_KEYS = Object.freeze(["amount", "drawsAtTurnStart", "grantedActions", "magicWeapon", "storedCast"]);

function customEffectContent(effect) {
  return Object.fromEntries(CUSTOM_EFFECT_CONTENT_KEYS.filter(key => effect[key]).map(key => [key, clonePlain(effect[key])]));
}

/**
 * An effect row's repeated save (`metadata.repeatSave`): its timing, and whether its creature taking damage repeats it too
 * (Dominate Person); a failed repeat's damage (`damage`), as configured: a higher slot's dice reach it
 * (applyScaleDamageEffect). Its own `ability` and `dc` are kept, a `{valueExpression}` DC worked out on the Action's user
 * as its own save DC is, so it is a number frozen as the effect lands (Searing Smite's Seared, whose Action has no save);
 * the Action's save fills what it leaves out when it resolves (landedEffects, action-pipeline-resolver.mjs). Its
 * creature's spell save DC bonus (`dcBonus`: Innate Sorcery's `dc.spell`, which the runtime works out for a spell) adds to
 * that expression, as to the Action's own save DC; a fixed DC (the Robe of Eyes' 11) is not raised.
 */
function repeatSaveMetadata(effect, evaluationContext, dcBonus=0) {
  const own = isPlainObject(effect.metadata?.repeatSave) ? effect.metadata.repeatSave : null;
  const repeat = (effect.repeatSave || effect.repeatOnDamage) ? {...(own ?? {}), ...(effect.repeatSave ? {timing: effect.repeatSave} : {}),
    ...(effect.repeatOnDamage ? {onDamage: true} : {}), ...(effect.repeatDamage?.length ? {damage: clonePlain(effect.repeatDamage)} : {})} : own;
  if ( !repeat ) return {};
  return {repeatSave: isPlainObject(repeat.dc) ? {...repeat, dc: landedDC(repeat.dc, evaluationContext, dcBonus)} : repeat};
}

/** A `{valueExpression}` DC an effect row carries, a number from here on, its creature's spell save DC bonus and all. */
function landedDC(definition, evaluationContext, dcBonus=0) {
  const dc = resolveSaveDCDefinition(definition, evaluationContext).value;
  return Number.isFinite(dc) ? dc + (Number(dcBonus) || 0) : dc;
}

/**
 * An effect whose amount is worked out on the Action's user (`amount: {expression}`: Heroism's spellcasting modifier), with
 * that number written into its rules as a constant and no amount left to work out; one it can't read keeps it, which fails
 * the Action (AMOUNT_UNAVAILABLE). 0 is a number, so the rest of the effect still lands.
 */
function withUserAmount(effect, evaluationContext) {
  if ( !effect.amount?.expression ) return effect;
  const worked = evaluateValueExpression(effect.amount.expression, evaluationContext ?? {});
  if ( !worked.ok ) return effect;
  const {amount: _amount, ...rest} = effect;
  return {...rest, ruleElements: fillContextPaths(clonePlain(effect.ruleElements ?? []), {amount: Math.max(0, Math.trunc(worked.value))})};
}

function resolverRequestFromEffectsDefinition(definition, runtimeEffects, evaluationContext) {
  if ( !definition.effects.length ) return runtimeEffects ?? null;
  // The DC of a save its effect carries is this cast's, a number from here on, its caster's bonus and all (Exhale, Sanctuary).
  const landed = value => withSourceDC(value, dc => {
    const own = resolveSaveDCDefinition(dc, evaluationContext).value;
    return Number.isFinite(own) ? own + (Number(runtimeEffects?.dcBonus) || 0) : null;
  });
  const conditions = definition.effects
    .filter(effect => (effect.type === "condition") || (effect.type === "effect"))
    .map(effect => withUserAmount(effect, evaluationContext))
    .map(effect => ({
      id: effect.id,
      conditionId: (effect.type === "effect") ? customEffectId(definition.id, effect) : (effect.conditionId ?? effect.ref),
      // A custom effect is a one-off condition: it carries its own definition, and V14 runs its native duration.
      ...((effect.type === "effect") ? {conditionDefinitions: {[customEffectId(definition.id, effect)]: {
        id: customEffectId(definition.id, effect), name: effect.name, img: effect.img ?? null, custom: true,
        // One that starts at several levels counts them down (Mirror Image's three duplicates).
        ...((effect.levels > 1) ? {stacking: true, maxLevel: effect.levels} : {stacking: false}),
        ruleElements: landed(clonePlain(effect.ruleElements ?? [])), duration: clonePlain(effect.duration ?? null),
        ...(effect.statuses?.length ? {statuses: [...effect.statuses]} : {}),
        ...(effect.endsWhen ? {endsWhen: clonePlain(effect.endsWhen)} : {}),
        // Applied again, a new one beside it rather than the old one refreshed (a second Dash: `stack: "separate"`).
        ...((effect.stack === "separate") ? {separate: true} : {}),
        // Its new copy is told from its giver's earlier ones by its resolution (landedEffects, endReplacedEffects).
        ...(effect.replacesEarlier ? {replacesEarlier: true} : {}),
        // Actor#rest reads it from the applied effect (Resurrection Sickness, a Hit Point drain).
        ...(effect.restsLeft ? {restsLeft: effect.restsLeft} : {}),
        // Its ending takes back the Temporary Hit Points it gave (endEffectsOnStatusChange's vanishing, the runtime).
        ...(effect.temporaryHealthVanishes ? {temporaryHealthVanishes: true} : {}),
        // Its creature's Hit Points rise with their maximum as it lands (resolveActionEffects' `raised`).
        ...(effect.raisesHealth ? {raisesHealth: true} : {}),
        // Its amount is worked out for each creature as it lands, then written into its rules (stampEffectAmount).
        ...landed(customEffectContent(effect))}}} : {}),
      levels: ((effect.type === "effect") && !(effect.levels > 1)) ? 1 : effect.levels,
      saveOutcomePolicy: effect.application?.saveOutcomePolicy ?? effect.saveOutcomePolicy ?? null,
      duration: (effect.type === "effect") ? null : (effect.duration ?? definition.duration),
      concentration: effect.concentration,
      // Only on a creature no bigger than this (Eldritch Smite's Prone), only on one its Action damaged (a fall's Prone).
      ...(effect.maxSize ? {maxSize: effect.maxSize} : {}),
      ...(effect.whenDamaged ? {whenDamaged: true} : {}),
      ...(effect.whenDropped === true ? {whenDropped: true} : {}),
      ...(effect.whenHealed === true ? {whenHealed: true} : {}),
      // Only on a creature that, as it was before this Action, passes it (a Death Dog's drain: one already Poisoned).
      ...(effect.predicate ? {predicate: clonePlain(effect.predicate)} : {}),
      ...(effect.appliesTo === "source" ? {appliesTo: "source"} : {}),
      // Its user's own switch: it lands with nobody targeted too (ownUserRows).
      ...(effect.toggle === true ? {toggle: true} : {}),
      // Its source is the Action's user (the resolver's), never the Item: "until the start of your next turn" and
      // "frightened of you" name a creature. The Item is its origin.
      ...(effect.source ? {source: effect.source} : {}),
      origin: effect.origin ?? definition.source,
      metadata: {
        ...(effect.metadata ?? {}),
        actionDefinitionId: definition.id,
        effectDefinitionId: effect.id,
        ...repeatSaveMetadata(effect, evaluationContext, runtimeEffects?.dcBonus),
        ...(isPlainObject(effect.metadata?.escapeDC) ? {escapeDC: landedDC(effect.metadata.escapeDC, evaluationContext, runtimeEffects?.dcBonus)} : {})
      }
    }));
  // Item rows (an Item destroyed or dropped) are records, not conditions: the same gates, applied once the Action is
  // committed (the item-outcomes adapter).
  const items = definition.effects.filter(effect => effect.type === "item").map(effect => ({id: effect.id, item: effect.item,
    outcome: effect.outcome, saveOutcomePolicy: effect.application?.saveOutcomePolicy ?? effect.saveOutcomePolicy ?? null,
    ...(effect.maxSize ? {maxSize: effect.maxSize} : {}), ...(effect.whenDamaged ? {whenDamaged: true} : {}),
    ...(effect.whenHealed === true ? {whenHealed: true} : {}),
    ...(effect.predicate ? {predicate: clonePlain(effect.predicate)} : {}),
    ...(effect.appliesTo === "source" ? {appliesTo: "source"} : {}), ...(effect.withPool === true ? {withPool: true} : {}),
    ...(effect.wear ? {wear: effect.wear} : {}), ...(effect.amount ? {amount: effect.amount} : {}),
    ...(effect.keepAttack === true ? {keepAttack: true} : {}), ...(effect.stage ? {stage: effect.stage} : {}),
    metadata: {...(effect.metadata ?? {}), actionDefinitionId: definition.id, effectDefinitionId: effect.id}}));
  return mergeResolverRequest({
    conditions,
    ...(items.length ? {items} : {}),
    metadata: {actionDefinitionId: definition.id}
  }, runtimeEffects);
}

function damageComponentForResolver(read) {
  const {component, index, evaluationContext} = read;
  const {dice, metadata, ...rolled} = rolledComponent(read);
  // Every die of it given up (a rider's forgone Sneak Attack d6s, on its planned component): nothing to roll.
  if ( dice && (Number(dice.number) === 0) ) return {id: component.id, amount: 0, dice: null, damageType: component.damageType,
    provenance: component.provenance, source: component.source, tags: component.tags,
    metadata: {...(component.metadata ?? {}), actionDefinitionComponent: {id: component.id, index}}};
  return {
    ...rolled,
    dice,
    damageType: component.damageType,
    provenance: component.provenance,
    scalingCategory: component.scalingCategory,
    weaponSizeScalable: component.weaponSizeScalable,
    ...(component.ignoreResistance ? {ignoreResistance: true} : {}),
    ...(component.ignoreImmunity ? {ignoreImmunity: true} : {}),
    ...(component.unreducible ? {unreducible: true} : {}),
    ...(component.toZero ? {toZero: true} : {}),
    ...((component.missOutcomePolicy != null) ? {missOutcomePolicy: clonePlain(component.missOutcomePolicy)} : {}),
    ...(component.predicate ? {predicate: clonePlain(component.predicate)} : {}),
    // Its most extra dice worked out for this creature (a spellcasting modifier), as the damage roll stage reads it.
    ...(component.explode ? {explode: {on: component.explode.on,
      max: Math.max(Math.floor(evaluateComponentExpression(component.explode.max, evaluationContext) ?? 0), 0)}} : {}),
    metadata
  };
}

function healingComponentForResolver(read) {
  const {component} = read;
  return {
    ...rolledComponent(read),
    healingType: component.healingType,
    ...(component.divided ? {divided: true} : {}),
    ...((component.cap != null) ? {cap: clonePlain(component.cap)} : {})
  };
}

/** What a damage and a healing component have in common for the resolver: its amount or dice, source, tags and metadata. */
function rolledComponent({component, index, runtimeComponents, evaluationContext}) {
  const overlay = componentRuntimeOverlay(component, index, runtimeComponents);
  // A table of dice (damage growing with level) is its row for this creature before anything is rolled.
  const expression = selectTableRows(overlay.expression ?? overlay.valueExpression ?? expressionFromAmountFields(overlay)
    ?? component.expression, evaluationContext);
  const amount = finiteNumber(overlay.amount ?? overlay.total ?? overlay.value)
    ?? evaluateComponentExpression(expression, evaluationContext);
  const dice = overlay.dice ?? diceFromExpression(expression);
  return {
    id: component.id,
    amount,
    dice,
    // A rolled sum ("1d8 + 3", "2d8 + mod(wits)") keeps its expression for the dice and its flat part as a bonus.
    ...((amount == null) ? rolledParts(expression, dice, evaluationContext) : {}),
    source: component.source,
    tags: component.tags,
    metadata: {
      ...(component.metadata ?? {}),
      ...(overlay.metadata ?? {}),
      actionDefinitionComponent: {id: component.id, index}
    }
  };
}

function componentRuntimeOverlay(component, index, runtimeComponents) {
  return runtimeComponents.find(candidate => candidate?.id && candidate.id === component.id)
    ?? runtimeComponents[index]
    ?? {};
}

function evaluateComponentExpression(expression, context) {
  if ( expression == null ) return null;
  const result = evaluateValueExpression(expression, context);
  return result.ok ? result.value : null;
}

function resolveSaveDCDefinition(dcDefinition, context) {
  if ( typeof dcDefinition === "number" ) return {value: dcDefinition};
  const valueExpression = dcDefinition.valueExpression ?? dcDefinition.expression ?? null;
  const value = finiteNumber(dcDefinition.value ?? dcDefinition.dc)
    ?? evaluateComponentExpression(valueExpression, context);
  return {
    ...clonePlain(dcDefinition),
    value
  };
}

function mergeResolverRequest(definitionRequest, runtimeRequest) {
  if ( !runtimeRequest ) return definitionRequest;
  return {
    ...definitionRequest,
    ...clonePlain(runtimeRequest),
    policy: {
      ...(definitionRequest.policy ?? {}),
      ...(runtimeRequest.policy ?? {})
    },
    eligibilityPolicy: {
      ...(definitionRequest.eligibilityPolicy ?? {}),
      ...(runtimeRequest.eligibilityPolicy ?? {})
    },
    refinementPolicy: {
      ...(definitionRequest.refinementPolicy ?? {}),
      ...(runtimeRequest.refinementPolicy ?? {})
    },
    metadata: {
      ...(definitionRequest.metadata ?? {}),
      ...(runtimeRequest.metadata ?? {})
    },
    context: {
      ...(definitionRequest.context ?? {}),
      ...(runtimeRequest.context ?? {})
    }
  };
}

function costRequirementForPayment(requirement) {
  return {
    capability: requirement.capability ?? requirement.type,
    amount: requirement.amount,
    unit: requirement.unit ?? null,
    ...(requirement.resourceId ? {resourceId: requirement.resourceId} : {})
  };
}

function validateTransform(definition, errors) {
  const transform = definition.transform;
  if ( !transform ) return;
  const named = [typeof transform.formRef === "string" && transform.formRef, typeof transform.choiceId === "string"
    && transform.choiceId, transform.revert === true, transform.formFrom != null].filter(Boolean);
  if ( named.length !== 1 ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "transform",
    "A transform names exactly one of formRef, choiceId, formFrom or revert."));
  // A possession: its user takes its one target's body when that target fails its save (with no save, always), so it
  // is no Polymorph of its targets, and an attack's miss would not stop it.
  // shortcut: limits are refused, as the authority's limits check reads a fixed or chosen form, not a declared target;
  // upgrade that check to read the target when a possession needs Wild Shape-style limits.
  if ( (transform.formFrom != null) && ((transform.formFrom !== "target") || (definition.targeting?.type !== "single")
    || ((Number(definition.targeting.count) || 1) !== 1) || definition.attack || transform.targets || transform.limits) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "transform.formFrom",
      "formFrom is \"target\", on a one-target Action with no attack, without targets or limits."));
  }
  if ( (transform.copies !== undefined) && (!Array.isArray(transform.copies)
    || transform.copies.some(type => (typeof type !== "string") || !type)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "transform.copies", "A transform's copies is a list of Item types."));
  }
  // Its Challenge Rating cap: its user's own ("self"), or a fixed one (Animal Shapes' 4).
  const challenge = transform.limits?.challenge;
  if ( (challenge !== undefined) && (challenge !== "self") && !((typeof challenge === "number") && (challenge >= 0)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "transform.limits.challenge",
      "A transform's limits.challenge is \"self\" or a Challenge Rating of 0 or more."));
  }
  if ( (transform.status !== undefined) && ((typeof transform.status !== "string") || !transform.status) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "transform.status", "A transform's status is a status id."));
  }
  // "form": the body's own Hit Points, given back when it ends, so it is a target's body. "fresh": a stat block many share
  // gives its maximum as a pool of its own each time, never written back.
  if ( (transform.hitPoints !== undefined) && (!["form", "fresh"].includes(transform.hitPoints) || transform.revert
    || ((transform.hitPoints === "form") !== (transform.formFrom === "target")) || (transform.temporaryHealth != null)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "transform.hitPoints",
      "A transform's hitPoints is \"form\" (with formFrom \"target\") or \"fresh\" (with a fixed or chosen form), without temporaryHealth."));
  }
  // Its ending trades the body's Token and its user's back, so the Action's own swap must have traded them.
  if ( (transform.inPlace !== undefined) && ((transform.inPlace !== true) || (transform.formFrom !== "target") || (definition.swap !== true)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "transform.inPlace",
      "A transform's inPlace is true, with formFrom \"target\" on an Action that swaps."));
  }
}

function validateEnchant(enchant, errors) {
  if ( !enchant ) return;
  if ( (typeof enchant.choiceId !== "string") || !enchant.choiceId ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION,
    "enchant.choiceId", "An enchantment names the choice that picks its Item."));
  if ( !Array.isArray(enchant.effects) || !enchant.effects.length || enchant.effects.some(effect => !Array.isArray(effect?.ruleElements)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "enchant.effects", "An enchantment has effects, each with its rules."));
  }
  // What a binding gives its Item's holder (Actions) and takes from its Item (its own rules of a type and domain).
  (Array.isArray(enchant.effects) ? enchant.effects : []).forEach((effect, index) => {
    if ( effect?.grantedActions != null ) validateGrantedActions(effect.grantedActions, `enchant.effects.${index}.grantedActions`, errors);
    if ( (effect?.dropsRules != null) && !(Array.isArray(effect.dropsRules) && effect.dropsRules.every(drop => (typeof drop?.type === "string")
      && drop.type && (typeof drop.domain === "string") && drop.domain)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `enchant.effects.${index}.dropsRules`,
        "dropsRules is a list of {type, domain}: the Item's own rules it drops."));
    }
    if ( (effect?.trained != null) && (effect.trained !== true) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION,
      `enchant.effects.${index}.trained`, "trained is true: whoever wears its Item counts as trained with it."));
    if ( (effect?.lostOnHit != null) && (effect.lostOnHit !== true) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION,
      `enchant.effects.${index}.lostOnHit`, "lostOnHit is true: the binding ends when a shot from its Item hits."));
  });
}

/** `deathSaves: {failures?, successes?, on?}`: at least one number, each `{add: n}` (-3 to 3, not 0) or `{set: n}` (0 to 3); `on` beside a save. */
function validateDeathSaves({deathSaves, save}, errors) {
  if ( deathSaves == null ) return;
  const change = value => isPlainObject(value) && (Object.keys(value).length === 1)
    && ((Number.isInteger(value.add) && value.add && (Math.abs(value.add) <= 3)) || (Number.isInteger(value.set) && (value.set >= 0) && (value.set <= 3)));
  const parts = isPlainObject(deathSaves) ? Object.keys(deathSaves).filter(key => key !== "on") : [];
  if ( !parts.length || !parts.every(key => ["failures", "successes"].includes(key) && change(deathSaves[key])) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "deathSaves",
      "deathSaves is {failures?, successes?}, each {add: -3 to 3} or {set: 0 to 3}."));
  } else if ( (deathSaves.on != null) && (!["failure", "success"].includes(deathSaves.on) || !save) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "deathSaves.on", "on is \"failure\" or \"success\", on an Action with a save."));
  }
}

/**
 * The endings a summon may have (`summon.endsWhen`), of an effect's: its gear gone, its summoner too far, or damage it
 * takes; and one of its own, more than `feet` from where it appeared (`placeFar`).
 */
const SUMMON_ENDS_WHEN = Object.freeze(["itemGone", "itemLost", "sourceFar", "damaged", "placeFar"]);

function validateSummon(summon, errors) {
  if ( !summon ) return;
  const named = [typeof summon.actorRef === "string" && summon.actorRef, typeof summon.choiceId === "string" && summon.choiceId,
    summon.copyTarget != null].filter(Boolean);
  if ( named.length !== 1 ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon",
    "A summon names exactly one of actorRef, choiceId or copyTarget."));
  validateSummonCopy(summon, errors);
  // The configuration choice whose option names the kind of its stat block (variants.mjs: a Giant Insect's spider).
  if ( (summon.variantChoiceId != null) && !((typeof summon.variantChoiceId === "string") && summon.variantChoiceId) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.variantChoiceId", "A summon's variantChoiceId names a configuration choice."));
  }
  const count = summon.count ?? 1;
  if ( !Number.isInteger(count) || (count < 1) || (count > 20) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION,
    "summon.count", "A summon's count is a whole number from 1 to 20."));
  // How long they stay: a number of rounds, or a ValueExpression of them (dice too) worked out once as they appear.
  const {rounds} = summon;
  if ( (rounds != null) && !isPlainObject(rounds) && !(["number", "string"].includes(typeof rounds) && Number.isFinite(Number(rounds))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.rounds", "A summon's rounds is a number of rounds, or a ValueExpression of them."));
  }
  if ( isPlainObject(rounds) ) validateValueExpressionShape(rounds, "summon.rounds", errors);
  // Each creature's own count (Dancing Lights), a whole number or a ValueExpression worked out when cast.
  if ( (summon.counts != null) && (!Array.isArray(summon.counts) || summon.counts.some(entry => !entry?.actorRef || (entry.count == null))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.counts", "A summon's counts by creature are [{actorRef, count}]."));
  }
  // The creature types whose killed targets rise as the summon (Finger of Death: ["humanoid"]).
  if ( (summon.fromKilled != null) && (!Array.isArray(summon.fromKilled.types) || !summon.fromKilled.types.length
    || summon.fromKilled.types.some(type => (typeof type !== "string") || !type)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.fromKilled", "A summon's fromKilled is {types: [creature types]}."));
  }
  // Every corpse of those types its area covers rises too, not only those it killed (a Death Tyrant's cone).
  if ( (summon.fromKilled?.inArea != null) && (typeof summon.fromKilled.inArea !== "boolean") ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.fromKilled.inArea", "A summon's fromKilled.inArea is true or false."));
  }
  // Whose combat turn it takes (Q32): its own Initiative, its summoner's (a controlled mount), or none; unset, by whether it acts.
  if ( (summon.initiative != null) && !["own", "summoner", "none"].includes(summon.initiative) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.initiative", "A summon's initiative is own, summoner or none."));
  }
  // A commanded creature (a Primal Companion beast): what costs it its Action also costs its controller this, a cost shape.
  if ( summon.controllerCosts != null ) validateCosts(summon.controllerCosts, errors, "summon.controllerCosts");
  // `leavesAtDeath`: its Tokens leave once it dies (a Simulacrum); `dispellable`: Dispel Magic ends it (default: lasting).
  for ( const key of ["uncontrolled", "leavesAtDeath", "dispellable"] ) {
    if ( (summon[key] != null) && (typeof summon[key] !== "boolean") ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `summon.${key}`, `A summon's ${key} is true or false.`));
    }
  }
  // Its creatures take their source's place, which leaves (an ooze that splits): true, or {sizeSteps: -1}, so many sizes from it.
  const place = summon.replacesSource;
  if ( (place != null) && (typeof place !== "boolean") && !(isPlainObject(place) && Number.isInteger(place.sizeSteps)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.replacesSource", "A summon's replacesSource is true, false or {sizeSteps: a whole number}."));
  }
  // What sends it away early, as an effect's endsWhen, its summoner being its giver.
  if ( summon.endsWhen != null ) {
    const endings = [summon.endsWhen].flat();
    if ( endings.length && endings.every(ending => SUMMON_ENDS_WHEN.includes(isPlainObject(ending) ? ending.when : ending)) ) {
      // Measured as sourceFar is, so shaped as it is.
      const shaped = endings.map(ending => ((ending?.when === "placeFar") ? {...ending, when: "sourceFar"} : (ending === "placeFar") ? "sourceFar" : ending));
      validateEndsWhen(Array.isArray(summon.endsWhen) ? shaped : shaped[0], "summon.endsWhen", errors);
    } else errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.endsWhen", `A summon ends when: ${SUMMON_ENDS_WHEN.join(", ")}.`));
  }
  // The rounds its creatures stay once its spell has ended (a Phantom Steed fades for a minute).
  if ( (summon.fades != null) && !(Number.isInteger(summon.fades) && (summon.fades > 0)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "summon.fades", "A summon's fades is a whole number of rounds, 1 or more."));
  }
  // The lasting area each summoned creature carries (Flaming Sphere's flames): an emanation around it that lasts as it
  // does, so it has no concentration, duration or object of its own.
  if ( summon.area == null ) return;
  validateCarriedEmanation(summon.area, errors, "summon.area", ["duration", "onObject"],
    ["A summon's carried area is an emanation.",
      "A summon's carried area lasts as its summon does: no concentration, duration or onObject of its own."]);
}

/**
 * An emanation a Token carries for as long as something else lasts (a summon, a rule's owner): `{shape: "emanation",
 * size?, persistence?}`, with no concentration nor any of `lifetime` (persistence keys) of its own; then its persistence
 * as any lasting area's. `reasons`: [not an emanation, a lifetime of its own].
 */
function validateCarriedEmanation(area, errors, path, lifetime, reasons) {
  if ( !isPlainObject(area) || (area.shape !== "emanation") ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_AREA, path, reasons[0]));
    return;
  }
  if ( area.size ) validateDistanceDefinition(area.size, `${path}.size`, errors);
  const persistence = area.persistence ?? {};
  if ( (persistence.concentration === true) || lifetime.some(key => persistence[key] != null) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_AREA, `${path}.persistence`, reasons[1]));
  }
  validateAreaPersistence(persistence, errors, `${path}.persistence`, "emanation");
}

/**
 * The full check of a `CarriedArea` rule element (rule-elements.mjs checks its shape only, as this module imports that
 * one): its `data.area` is an emanation with no lifetime of its own (it lasts as its owner counts: no concentration,
 * duration, onObject, budget or endsWhen), a valid lasting area otherwise; and the rule has no `predicate` (put it on an
 * effect to gate it). `{ok, errors}`, as validateActionDefinition. The areas adapter's ownAreas runs it before it makes
 * anything, and the content-packs test over every pack Item.
 */
export function validateCarriedArea(rule) {
  const errors = [];
  if ( rule?.predicate != null ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_AREA, "predicate", "A CarriedArea has no predicate: put it on an effect to gate it."));
  }
  validateCarriedEmanation(rule?.data?.area, errors, "data.area", ["duration", "onObject", "budget", "endsWhen", "endsBeyond"],
    ["A CarriedArea's area is an emanation.",
      "A CarriedArea lasts as its owner counts: no concentration, duration, onObject, budget, endsWhen or endsBeyond of its own."]);
  return {ok: !errors.length, errors};
}

/**
 * A summon that copies its target (`copyTarget`: true or {pools?: {<pool family>: "full" | "empty"}, hitPoints?,
 * temporaryHitPoints?}, the last two value expressions of its summoner's numbers) is `count` copies of one creature, and what it becomes (`system`, system data merged into it) is read for a copy only; `rules`, rule elements on each creature,
 * are any summon's. `system` never sets `companion`: who controls it is set as it is placed, as for every summon.
 */
function validateSummonCopy(summon, errors) {
  const fail = (path, message) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, path, message));
  const copy = summon.copyTarget;
  if ( (copy != null) && (copy !== true) && (!isPlainObject(copy) || ((copy.pools != null) && (!isPlainObject(copy.pools)
    || Object.values(copy.pools).some(fill => !["full", "empty"].includes(fill))))) ) {
    fail("summon.copyTarget", "A summon's copyTarget is true or {pools: {<pool family>: \"full\" or \"empty\"}}.");
  }
  if ( isPlainObject(copy) ) for ( const key of ["hitPoints", "temporaryHitPoints"] ) {
    if ( copy[key] != null ) validateValueExpressionShape(copy[key], `summon.copyTarget.${key}`, errors);
  }
  // A copy changes only by its rules and system (it keeps its own summonLevel), so the level-scaled parts are refused, not ignored.
  if ( (copy != null) && ["counts", "fromKilled", "bonuses", "match"].some(key => summon[key] != null) ) {
    fail("summon.copyTarget", "A summon copying its target is changed by its rules and system: no counts, fromKilled, bonuses or match.");
  }
  if ( (copy == null) && (summon.system != null) ) {
    fail("summon", "A summon's system applies to a copy (copyTarget) only.");
  }
  if ( (summon.system != null) && (!isPlainObject(summon.system) || Object.hasOwn(summon.system, "companion")) ) {
    fail("summon.system", "A summon's system is an object of system data, without companion.");
  }
  if ( summon.rules == null ) return;
  if ( !Array.isArray(summon.rules) ) return fail("summon.rules", "A summon's rules are a list of rule elements.");
  validateRuleElementList(summon.rules, "summon.rules", errors);
}

/** The creature sizes, smallest first: a `maxSize` names one. */
export const CREATURE_SIZE_ORDER = Object.freeze(["tiny", "small", "medium", "large", "huge", "gargantuan"]);

/** A choice effect keeping one option's parts of those it lists (either spelling configuration reads). */
export const isKeepEffect = effect => ["keepEffect", "keep-effect"].includes(effect?.type ?? effect?.kind);

/**
 * The lasting areas an Action's configuration reaches (a slot's dice, a kept trigger): its own area, what an opened
 * section leaves (`sections.leaves`), what its spent budget leaves (`budget.leaves.persistence`), what an Action ending
 * it leaves (`endsWhenReached[].leaves`) and a summon's carried area. Each has `triggers`.
 */
export const configuredAreaPersistences = definition => {
  const own = definition?.area?.persistence;
  return [own, own?.margin?.persistence, own?.sections?.leaves, own?.budget?.leaves?.persistence, ...(Array.isArray(own?.endsWhenReached) ? own.endsWhenReached : []).map(entry => entry?.leaves),
    definition?.summon?.area?.persistence]
    .filter(persistence => Array.isArray(persistence?.triggers));
};

/** A rolled draw option's range as numbers: `[null, 5]` is 5 or less, `[96, null]` 96 or more. */
export const drawRange = option => ((Array.isArray(option?.range) && (option.range.length === 2))
  ? [option.range[0] ?? -Infinity, option.range[1] ?? Infinity] : [NaN, NaN]);

/**
 * A draw names one of its configuration choices and either a RollTable, dice or its user's pick (`pick: true`, each option
 * named by its id, no range). Each option of a rolled choice has a whole
 * `range` of results; `again` (more rolls, its own range rerolled) is a whole number from 1, and its range must leave some
 * result to land on, or it would reroll forever. `bonus` (a formula draw only) is a ValueExpression over the Action's user,
 * and with `perTarget` over that creature (`related`: "target"), added to the roll. `noRepeat: "turn"` (a formula draw only) rolls again on an option its
 * creature drew with this Action earlier in the combat turn; each of its options must be reachable, for the same reason. A rolled choice is never applied as a selection, so what its options do
 * is its keepEffect only: any other effect on it would silently do nothing.
 */
function validateDraw(definition, errors) {
  const draw = definition.draw;
  if ( !draw ) return;
  const fail = message => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "draw", message));
  if ( (draw.pick != null) && (draw.pick !== true) ) return fail("A draw's pick is true.");
  if ( [draw.table, draw.formula, draw.pick].filter(Boolean).length !== 1 ) return fail("A draw has one of a table, a formula and a pick.");
  const choice = definition.configuration.find(entry => entry?.id === draw.choiceId);
  if ( !choice ) return fail("A draw names the configuration choice it fills (choiceId).");
  if ( (draw.noRepeat != null) && ((draw.noRepeat !== "turn") || !draw.formula) ) {
    return fail("A draw's noRepeat is \"turn\", on a formula draw only.");
  }
  if ( draw.table ) return;
  const bounds = draw.formula ? simpleFormulaBounds(draw.formula) : null;
  if ( draw.formula && !bounds ) return fail("A draw's formula is dice and whole numbers (1d8, 1d100).");
  if ( draw.bonus != null ) {
    if ( !draw.formula ) return fail("Only a formula draw has a bonus.");
    // Its results' ends are known only as it is rolled, so a reroll might never land.
    if ( draw.noRepeat || (choice.options ?? []).some(option => option?.again != null) ) return fail("A draw with a bonus has no noRepeat, and no option with again.");
    const expression = JSON.stringify(draw.bonus);
    if ( expression.includes('"dice"') ) return fail("A draw's bonus has no dice: they belong in its formula.");
    if ( expression.includes('"related"') && !draw.perTarget ) return fail("A draw's bonus reads its target only with perTarget.");
    validateValueExpressionShape(draw.bonus, "draw.bonus", errors);
  }
  if ( !(choice.effects ?? []).every(isKeepEffect) || (choice.options ?? []).some(option => option?.effects?.length) ) {
    return fail("What a rolled draw's options do is its choice's keepEffect only.");
  }
  // shortcut: the draw stage keeps or drops the Action's own effects, damage, healing and save only (withDrawnParts), so a
  // lasting area's trigger or its Action's row named only there would stay whatever is drawn; upgrade when a drawn option
  // changes its area.
  const own = new Set([...normalizeArray(definition.effects), ...normalizeArray(definition.damage), ...normalizeArray(definition.healing),
    definition.save].map(entry => entry?.id));
  const nested = new Set(configuredAreaPersistences(definition).flatMap(persistence => persistence.triggers)
    .flatMap(trigger => [trigger, ...normalizeArray(trigger?.action?.effects), ...normalizeArray(trigger?.action?.damage),
      ...normalizeArray(trigger?.action?.healing), trigger?.action?.save])
    .map(entry => entry?.id).filter(Boolean));
  if ( normalizeArray(choice.effects).flatMap(effect => normalizeArray(effect.effectIds)).some(id => nested.has(id) && !own.has(id)) ) {
    return fail("A rolled draw keeps the Action's own effects and damage, not a lasting area's parts.");
  }
  // A picked option is named by its id (the answer), with no range or again.
  if ( draw.pick ) {
    if ( !(choice.options ?? []).length || (choice.options ?? []).some(option => (typeof option?.id !== "string") || !option.id
      || (option.range != null) || (option.again != null)) ) return fail("Each option of a picked draw has an id, and no range or again.");
    return;
  }
  for ( const option of choice.options ?? [] ) {
    const [lo, hi] = drawRange(option);
    if ( ![lo, hi].every(end => Number.isInteger(end) || (Math.abs(end) === Infinity)) || (lo > hi) ) {
      return fail("Each option of a rolled draw has a range [low, high] (null: no end on that side).");
    }
    // An option no total reaches is never drawn, so with every other excluded the draw would reroll forever.
    if ( draw.noRepeat && ((hi < bounds.min) || (lo > bounds.max)) ) return fail("Each option of a noRepeat draw has a range its formula can reach.");
    if ( option.again == null ) continue;
    if ( !Number.isInteger(option.again) || (option.again < 1) ) return fail("An option's again is a whole number from 1.");
    if ( (lo <= bounds.min) && (hi >= bounds.max) ) return fail("An option rolling again must leave some result to land on.");
  }
}

/**
 * Whether a used Action (an option's `useAction`) acts with no creature of its own to aim at: on its user, at nobody, or an
 * instant Emanation from its user. The automation dispatcher runs such an Action whoever drew it; the converter keeps a
 * table row's Action only then.
 */
export const runsUnaimed = definition => ["self", "none"].includes(definition?.targeting?.type)
  || ((definition?.targeting?.type === "area") && (definition.area?.shape === "emanation") && (definition.area.persistence == null));

/**
 * An option its dice draw may use another Action of its creature (`useAction`: that Action's definition id, a Beholder's
 * Eye Rays' ray), which runs once the Action completes, paying nothing. Only a drawn option: a picked one would make
 * any limited Action free at its user's pick.
 */
function validateUseAction(definition, errors) {
  (definition.configuration ?? []).forEach((choice, index) => (choice?.options ?? []).forEach((option, at) => {
    if ( option?.useAction == null ) return;
    const path = `configuration.${index}.options.${at}.useAction`;
    const drawn = Boolean(definition.draw?.formula) && (choice.id === definition.draw.choiceId);
    if ( !drawn ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, path, "Only a drawn option uses another Action."));
    else if ( (typeof option.useAction !== "string") || !option.useAction || (option.useAction === definition.id) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, path, "An option uses another Action by its definition id."));
    }
  }));
}

/**
 * Other Actions it uses once it completes (`uses: [{action, target?, with?}]`, read through usedDefinition): `action` names
 * another Action of its creature, never this one, or `{{<choice id>}}`, a `weapons` choice of this Action listing each
 * attack (`each: "attack"`, so the bound value is an attack's own Action Item), or "answered", the Action a reaction to its
 * own creature's Action answers (a missed attack made again); `target` is "same", "pick" or "other" (a pick leaving out the
 * creatures this Action completed on, and those the answered one was made at); `when`, if
 * given, is "missed" (only once the attack a reaction answers missed: reportReactionCompleted); `anyRange` leaves its range unchecked; `with` holds
 * only `attack` ({ability}), `damage`, `effects` and `configuration`, the last three checked as an Action's own.
 */
function validateUses(definition, errors, {conditionDefinitions=null, effectDefinitions=null}={}) {
  (definition.uses ?? []).forEach((use, index) => {
    const path = `uses.${index}`;
    const fail = (key, message) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, key ? `${path}.${key}` : path, message));
    if ( !isPlainObject(use) ) return fail(null, "A use is an object naming the Action it uses (action).");
    const token = /^\{\{(.+)\}\}$/.exec(String(use.action ?? ""))?.[1];
    if ( (typeof use.action !== "string") || !use.action || (use.action === definition.id) ) fail("action", "A use names another Action (action).");
    // Bound only by the choice's bindChoice (its token, else the choice's id), so a choice without one leaves it unbound.
    else if ( token && !definition.configuration.some(choice => (choice?.optionsFrom?.type === "weapons") && (choice.optionsFrom.each === "attack")
      && normalizeArray(choice.effects).some(effect => (effect?.type === "bindChoice") && ((effect.token ?? choice.id) === token))) ) {
      fail("action", `{{${token}}} names a weapons choice of this Action listing each attack (each: "attack") that binds it (bindChoice).`);
    }
    if ( (use.target != null) && !["same", "pick", "other"].includes(use.target) ) fail("target", "A use's target is \"same\", \"pick\" or \"other\".");
    if ( (use.when != null) && (use.when !== "missed") ) fail("when", "A use's when is \"missed\" (a reaction's attack it answers missed).");
    if ( (use.anyRange != null) && (typeof use.anyRange !== "boolean") ) fail("anyRange", "A use's anyRange is true or false.");
    if ( use.with == null ) return;
    if ( !isPlainObject(use.with) ) return fail("with", "A use's with is an object.");
    const other = Object.keys(use.with).find(key => !["attack", "damage", "effects", "configuration"].includes(key));
    if ( other ) fail(`with.${other}`, `A use changes the used Action's attack, damage, effects or configuration, not ${other}.`);
    const attack = use.with.attack;
    if ( (attack != null) && (!isPlainObject(attack) || Object.keys(attack).some(key => key !== "ability")
      || !isAttackAbilityList([attack.ability].flat())) ) {
      fail("with.attack", "A use's attack sets its ability: \"spellcasting\", an ability, or a list of them (the best is used).");
    }
    const parts = validateActionDefinition({schemaVersion: ACTION_DEFINITION_SCHEMA_VERSION, id: `${definition.id}:use`, costs: {allOf: []},
      damage: use.with.damage, effects: use.with.effects, configuration: use.with.configuration}, {conditionDefinitions, effectDefinitions});
    for ( const entry of parts.errors ) errors.push({...entry, path: `${path}.with.${entry.path}`});
  });
}

/**
 * The Action `own` as another Action uses it (one `uses` entry, `use`): paying nothing for its turn's economy, so its
 * economy costs are dropped (a limited pool's charge stays), its controllerCosts dropped and each restore of a pool its
 * costs could pay from dropped (a free attack must not refill Extra Attack's pool; a Multiattack's own pool restore stays). `with` sets its attack's ability, appends damage (provenance
 * "additional", untyped parts taking its first part's type) and effects, and prepends choices its user answers as it runs.
 * "pick" (and "other") aims it at one creature within its reach (5 ft unless it says more), else its long range, else its normal range,
 * not an ally (`targetChoice.notAllied`); one targeting only itself or none stays on its own creature.
 */
export function usedDefinition(own, use={}) {
  const pays = new Set(costRequirementEntries(own.costs).map(({requirement}) => requirement.capability));
  const {controllerCosts: _controllerCosts, restores, ...rest} = own;
  const kept = normalizeArray(restores).filter(entry => !pays.has(entry?.resourceId));
  // Free of its turn's economy (an economy capability, or a pool it refills: Extra Attack's), not of a limited pool's charge
  // (Hurl Hammer's): each way to pay keeps its other costs, and one needing none (a Multiattack's attack's Action) is free.
  const economy = new Set([...Object.values(ECONOMY_CAPABILITIES), ...normalizeArray(restores).map(entry => entry?.resourceId)]);
  const ways = (own.costs?.anyOf ?? [own.costs?.allOf ?? []]).map(way => normalizeArray(way).filter(cost => !economy.has(cost?.capability)));
  const costs = ways.some(way => !way.length) ? {allOf: []} : ((ways.length === 1) ? {allOf: ways[0]} : {anyOf: ways});
  const changes = use.with ?? {};
  const type = own.damage?.[0]?.damageType;
  const definition = {...rest, costs, ...(kept.length ? {restores: kept} : {}),
    ...((own.attack && changes.attack?.ability) ? {attack: {...own.attack, ability: changes.attack.ability}} : {}),
    damage: [...normalizeArray(own.damage), ...normalizeArray(changes.damage).map(part => ({provenance: "additional", ...clonePlain(part),
      damageType: part.damageType ?? part.type ?? type,
      ...((part.damageType ?? part.type) ? {} : {metadata: {...part.metadata, followsAttackType: true}})}))],
    effects: [...normalizeArray(own.effects), ...normalizeArray(changes.effects).map(clonePlain)],
    configuration: [...normalizeArray(changes.configuration).map(clonePlain), ...normalizeArray(own.configuration)]};
  // An attack that follows an Opportunity Attack runs once its mover has gone on, out of the reach it was in.
  if ( use.anyRange ) delete definition.range;
  // One acting only on its own creature (a Dodge) has nobody to pick.
  if ( ["pick", "other"].includes(use.target) && !["self", "none"].includes(own.targeting?.type) ) {
    const range = own.range ?? {};
    const reach = (range.type === "reach") ? (range.distance ?? range.normal) : (range.long ?? range.normal ?? range.distance);
    definition.targetChoice = {from: "creatures", range: finiteNumber(reach?.value) ?? 5, notAllied: true};
  }
  return definition;
}

/**
 * Whether its user may use it with no target confirmed, once asked (Q167 (c): the creature may be invisible, or there is no
 * map): it rolls an attack, damage or healing for creatures picked one by one, and needs none of them for anything else.
 */
export function rollsWithoutTarget(definition) {
  const {type, required, selfIfNone, sourceCondition} = definition?.targeting ?? {};
  return ["single", "multiple"].includes(type) && (required === true) && !selfIfNone && !sourceCondition && (definition.range?.type !== "self")
    && !definition.draw && !definition.retarget && !definition.swap && !definition.swapInitiative && !definition.push?.choose && !definition.moveArea && !definition.ends?.areas
    && Boolean(definition.attack || definition.damage?.length || definition.healing?.length);
}

/** Whether "Knock out" can count for it: its own melee attack, or Actions it uses (`uses`, a draw's), each judged by its own attack. */
export function canKnockOut(definition) {
  return (definition?.attack?.type === "melee") || Boolean(definition?.uses?.length || definition?.draw);
}

// Openings: how many and how deep (value expressions, dice included), how wide, and the lasting area each one is.
function validateOpens(opens, errors) {
  if ( opens == null ) return;
  if ( !isPlainObject(opens) || (opens.count == null) || (opens.depth == null) || !(Number(opens.width?.value) > 0)
    || !isPlainObject(opens.persistence) || ((opens.label != null) && (typeof opens.label !== "string")) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "opens",
      "Openings have a count, a depth, a positive width and the lasting area each one is (persistence)."));
    return;
  }
  validateValueExpressionShape(opens.count, "opens.count", errors);
  validateValueExpressionShape(opens.depth, "opens.depth", errors);
  validateAreaPersistence(opens.persistence, errors, "opens.persistence", "line");
}

// Each GM card entry is `failed` (on an Action with a save) or `picked`, with a valid inline Action.
function validateGmPrompt(definition, errors) {
  (definition.gmPrompt ?? []).forEach((prompt, index) => {
    const path = `gmPrompt.${index}`;
    if ( !["failed", "picked"].includes(prompt?.for) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `${path}.for`, "A GM card entry is for the creatures that failed (\"failed\") or the GM's targets (\"picked\")."));
    } else if ( (prompt.for === "failed") && !definition.save ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `${path}.for`, "An entry for the creatures that failed needs the Action's save."));
    }
    const action = validateActionDefinition(prompt?.action ?? null);
    if ( !action.ok ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `${path}.action`,
      action.errors?.[0]?.reason ?? action.reason ?? "Invalid ActionDefinition."));
  });
}

function validatePush(push, errors, targeting, targetChoice) {
  if ( !push ) return;
  // `out` steps its creature out of the area to the nearest free space beside it: no distance, direction or landing.
  if ( push.out ) {
    for ( const key of ["distance", "toward", "choose", "thrown", "from", "half", "random", "impact", "success", "failedBy", "up"] ) if ( (push[key] != null) && (push[key] !== false) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `push.${key}`, `A push out of an area has no ${key}.`));
    }
  } else if ( !(Number(push.distance) > 0) && !((push.distance == null) && [push.up, push.success, push.failedBy].some(value => value != null)) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.distance",
    "A push moves its creature a positive number of feet."));
  // `self`: its own user moves instead, away from (or toward) the nearest creature it would have pushed; with `out`, out of
  // the space it shares with them (it landed on them).
  if ( push.self ) for ( const key of ["maxSize", "choose", "inRange", "thrown", "seen", "from", "half", "success", "failedBy", "up"] ) if ( (push[key] != null) && (push[key] !== false) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `push.${key}`, `A push that moves its own user has no ${key}.`));
  }
  if ( (push.maxSize != null) && !CREATURE_SIZE_ORDER.includes(push.maxSize) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.maxSize", `Unknown creature size: ${push.maxSize}`));
  }
  if ( (push.on != null) && !["failure", "success"].includes(push.on) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.on", "A push is on a failed or a successful save."));
  }
  if ( (push.choose != null) && !["space", "line"].includes(push.choose) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.choose", "An aimed push lands on a chosen space or on its line."));
  }
  // An area it neither targets nor is run by (a lasting area's trigger targets one creature) moves nobody, with a notice.
  if ( (push.from != null) && (!["area", "nearest", "line"].includes(push.from) || push.choose) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.from", "A push is from its area's centre (\"area\") or nearest part (\"nearest\"), or along its Line (\"line\"), unless its landing is aimed."));
  }
  if ( push.random ) for ( const key of ["toward", "from", "choose"] ) if ( push[key] ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `push.${key}`, `A push in a random direction has no ${key}.`));
  }
  // By how its save went (pushFeet): the feet on a success, and those on a failure by `by` or more.
  if ( (push.success != null) && (!(Number.isFinite(push.success) && (push.success > 0)) || push.half || push.choose || (push.on != null)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.success", "A push's success is a positive number of feet, without half, on or choose."));
  }
  if ( (push.failedBy != null) && (!isPlainObject(push.failedBy) || push.choose || (push.on === "success")
    || ![push.failedBy.by, push.failedBy.distance].every(value => Number.isFinite(value) && (value > 0))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.failedBy", "A push's failedBy is {by, distance}, numbers above 0, without choose."));
  }
  if ( (push.up != null) && (!(Number.isFinite(push.up) && (push.up > 0)) || push.choose) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.up", "A push's up is a positive number of feet, without choose."));
  }
  validatePushImpact(push, errors);
  if ( push.half && ((push.on != null) || push.choose) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.half", "A push half as far on a success has no on and no choose."));
  }
  // Its user aims one creature's landing: its one target's, or its own (a self-targeted Action: Gathered Swarm's move).
  if ( (push.choose != null) && !((targeting?.type === "self")
    || ((targeting?.type === "single") && ([1, null, undefined].includes(targeting.count)))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.choose", "An aimed push moves one target."));
  }
  if ( push.teleport && !push.thrown ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.teleport", "teleport needs thrown."));
  for ( const key of ["self", "inRange", "thrown", "teleport", "seen", "out", "half", "random"] ) if ( (push[key] != null) && (typeof push[key] !== "boolean") ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `push.${key}`, `${key} is true or false.`));
  }
  // A throw, and a landing its user must see, are where an aimed push lands on any space.
  for ( const key of ["thrown", "seen"] ) if ( push[key] && (push.choose !== "space") ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `push.${key}`, `${key} needs choose "space".`));
  }
  // Its offer aims the creature it acts on before it is used; one it picks later from creatures nearby cannot be aimed.
  if ( push.choose && (["creatures", "around"].includes(targetChoice?.from)) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION,
    "push.choose", "An aimed push moves a creature known when it is offered."));
  // The feet worked out for its user (pushDistance), in place of `distance` (kept as the fallback when it can't be read).
  // An aimed push's landing is judged on its client by `distance` alone, so only a straight push has one.
  if ( push.distanceExpression != null ) {
    validateValueExpressionShape(push.distanceExpression, "push.distanceExpression", errors);
    if ( push.choose || push.out ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "push.distanceExpression",
      "Only a straight push works out its distance."));
  }
}

// What a push's `impact` does: `{expression, damageType, per?, struck?, effects?}` (effects may stand alone), only where the push goes straight on (away, or
// a random way), so nothing it was drawn or aimed to is run into.
function validatePushImpact({impact, toward, choose}, errors) {
  if ( impact == null ) return;
  const fail = (key, reason) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `push.impact${key}`, reason));
  if ( !isPlainObject(impact) || toward || choose ) return fail("", "An impact is {expression, damageType, per?, struck?, effects?}, on a push away or in a random direction.");
  if ( (impact.effects != null) && !(Array.isArray(impact.effects) && impact.effects.length && impact.effects.every(isPlainObject)) ) {
    fail(".effects", "An impact's effects are a list of effects.");
  } else if ( impact.effects ) validateEffects(impact.effects, errors, {prefix: "push.impact.effects"});
  const harmless = (impact.effects?.length > 0) && (impact.expression == null) && (impact.damageType == null);
  if ( (impact.expression == null) && !harmless ) fail(".expression", "An impact needs a ValueExpression.");
  validateValueExpressionShape(impact.expression, "push.impact.expression", errors);
  if ( !harmless && !isValidDamageType(impact.damageType) ) fail(".damageType", "Damage type must be a stable slug.");
  if ( (impact.per != null) && !(Number(impact.per) > 0) ) fail(".per", "An impact is per a positive number of feet left.");
  const {struck} = impact;
  const dc = struck?.save?.dc;
  if ( (struck != null) && (typeof struck !== "boolean")
    && !(struck?.save?.ability && [dc, dc?.value, dc?.valueExpression, dc?.fromSource].some(value => value && ((value !== dc) || Number.isFinite(dc)))) ) {
    fail(".struck", "struck is true, or {save: {ability, dc}}.");
  }
  validateValueExpressionShape(dc?.valueExpression, "push.impact.struck.save.dc.valueExpression", errors);
}

function validateTargetChoice(choice, targeting, errors) {
  if ( !choice ) return;
  if ( !["self", "trigger-source", "trigger-target", "creatures", "around"].includes(choice.from) ) errors.push(error(
    ACTION_DEFINITION_CODES.INVALID_DEFINITION, "targetChoice.from", `Unknown reaction target: ${choice.from}`));
  // Its creatures are the ones within `range`: no default distance stands in for a missing one.
  if ( (choice.from === "creatures") && !(Number(choice.range) > 0) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION,
    "targetChoice.range", "A reaction picking its creature names a positive number of feet."));
  // Up to that many creatures for its one cost, on an Action with several targets.
  if ( choice.count != null ) {
    if ( !["creatures", "around"].includes(choice.from) || !Number.isInteger(choice.count) || (choice.count < 2) ) errors.push(error(
      ACTION_DEFINITION_CODES.INVALID_DEFINITION, "targetChoice.count", "A pick of several creatures is a whole number from 2."));
    else if ( targeting?.type !== ACTION_TARGETING_TYPES.MULTIPLE ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION,
      "targetChoice.count", "A pick of several creatures needs targeting of type multiple."));
  }
  // Leaves out a creature on its creature's side (a used Action's "pick", usedDefinition).
  if ( (choice.notAllied != null) && (typeof choice.notAllied !== "boolean") ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION,
    "targetChoice.notAllied", "notAllied is true or false."));
}

function validateCosts(costs, errors, prefix="costs") {
  for ( const {requirement, path} of costRequirementEntries(costs, prefix) ) {
    if ( !requirement.capability ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_COST, `${path}.capability`, "Cost requirement needs a capability or resource id."));
    }
    if ( !Number.isFinite(requirement.amount) || requirement.amount < 0 ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_COST, `${path}.amount`, "Cost amount must be a non-negative finite number."));
    }
    validatePredicate(requirement.predicate, `${path}.predicate`, errors);
  }
}

function validatePredicateCandidates(definition, errors) {
  const candidates = [
    {value: definition.targeting?.predicate, path: "targeting.predicate"},
    {value: definition.targeting?.eligible, path: "targeting.eligible"},
    {value: definition.targeting?.willingUnless, path: "targeting.willingUnless"},
    {value: definition.rider?.redirectDamage?.eligible, path: "rider.redirectDamage.eligible"},
    {value: definition.retarget?.eligible, path: "retarget.eligible"},
    {value: definition.targetChoice?.eligible, path: "targetChoice.eligible"},
    {value: definition.targeting?.eligibilityPolicy?.predicate, path: "targeting.eligibilityPolicy.predicate"},
    {value: definition.targeting?.refinementPolicy?.predicate, path: "targeting.refinementPolicy.predicate"},
    {value: definition.targeting?.refinementPolicy?.selectionPredicate, path: "targeting.refinementPolicy.selectionPredicate"},
    {value: definition.targeting?.refinementPolicy?.defaultPredicate, path: "targeting.refinementPolicy.defaultPredicate"},
    ...definition.damage.map((component, index) => ({value: component.predicate, path: `damage.${index}.predicate`})),
    ...definition.healing.map((component, index) => ({value: component.predicate, path: `healing.${index}.predicate`})),
    ...definition.effects.map((effect, index) => ({value: effect.predicate, path: `effects.${index}.predicate`})),
    {value: definition.requires, path: "requires"}
  ];
  for ( const candidate of candidates ) validatePredicate(candidate.value, candidate.path, errors);
}

/** The `{{token}}`s its own choices bind (bindChoice: its token, else the choice's id), each to its choice. */
function boundTokens(definition) {
  return new Map((definition.configuration ?? []).flatMap(choice => normalizeArray(choice?.effects)
    .filter(effect => ["bindChoice", "bind-choice"].includes(effect?.type)).map(effect => [effect.token ?? choice.id, choice])));
}

/** The number a choice's pick may bind, for checking what holds its token; null when a pick need not be a number. */
function sampleNumber(choice) {
  if ( choice?.type === "number" ) return Number(choice.min ?? choice.default ?? 1) || 1;
  if ( choice?.type === "resource" ) return 1;
  if ( !["select-one", "option"].includes(choice?.type) || choice.optionsFrom || !choice.options?.length ) return null;
  const values = choice.options.map(option => option?.metadata?.castingLevel ?? option?.value ?? option?.id ?? option);
  return values.every(value => (String(value).trim() !== "") && Number.isFinite(Number(value))) ? Number(values[0]) : null;
}

/** Whether every pick of `choice` is a number, so its lone token may stand where a number does (bindChoice). */
export const picksNumber = choice => sampleNumber(choice) != null;

/**
 * `definition` as its rules are checked before its choices are made: in every `ruleElements` list (an effect's, deep: a
 * nested Trigger's Action too), a lone `"{{token}}"` one of its own number choices binds is a number that choice gives.
 * A choice of words binds none, nor does one that may go unanswered (optional, or shown only at times), whose token would
 * stay: a word where a number belongs is still refused.
 */
export function withBoundNumbers(definition) {
  const answered = choice => (choice.required === true) && !choice.predicate && !normalizeArray(choice.dependsOn ?? choice.dependencies).length;
  const samples = new Map([...boundTokens({configuration: normalizeArray(definition?.configuration)})].filter(([, choice]) => answered(choice))
    .map(([token, choice]) => [`{{${token}}}`, sampleNumber(choice)]).filter(([, sample]) => sample != null));
  if ( !samples.size ) return definition;
  const fill = (value, inRules) => Array.isArray(value) ? value.map(entry => fill(entry, inRules))
    : isPlainObject(value) ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry, inRules || (key === "ruleElements"))]))
      : ((inRules && samples.has(value)) ? samples.get(value) : value);
  return fill(definition, false);
}

function validatePredicate(predicate, path, errors, bound=null) {
  if ( predicate == null ) return;
  // A cast-time token standing alone (`"{{spell-slot}}"`, the level a slot casts at) is a number once one of its Action's
  // choices binds it (`bound`); an unbound one stays a word, refused where a number belongs.
  const tokens = bound?.size ? JSON.parse(JSON.stringify(predicate).replace(/"\{\{([\w-]+)\}\}"/gu,
    (whole, token) => (bound.has(token) ? "0" : whole))) : predicate;
  const result = evaluatePredicate(tokens, {});
  if ( result.code === PREDICATE_CODES.INVALID ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_PREDICATE, path, result.reason));
}

/** `actsFrom`, its own or a choice's (`act-from`), and that the Action has something to measure from there. */
function validateActsFrom(definition, errors) {
  const fail = (path, reason) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, path, reason));
  const issues = (from, path) => { for ( const issue of actsFromIssues(from) ) fail(`${path}${issue.path}`, issue.reason); };
  if ( definition.actsFrom ) {
    issues(definition.actsFrom, "actsFrom");
    if ( !canActFrom(definition) ) fail("actsFrom", "Only an Action with targets or an area acts from another creature's space, and none that teleports its user, summons, swaps, moves an area or leaves an Emanation.");
  }
  normalizeArray(definition.configuration).forEach((choice, index) => [choice, ...normalizeArray(choice?.options)].forEach((part, option) =>
    normalizeArray(part?.effects).forEach((effect, at) => {
      if ( effect?.type === "act-from" ) issues(effect.actsFrom, `configuration.${index}.${option ? `options.${option - 1}.` : ""}effects.${at}.actsFrom`);
    })));
}

function validateTargeting(definition, errors) {
  const targeting = definition.targeting;
  if ( !targeting ) return;
  if ( targeting.type === ACTION_TARGETING_TYPES.AREA && !definition.area ) {
    errors.push(error(ACTION_DEFINITION_CODES.MISSING_AREA_DEFINITION, "area", "Area targeting requires an AreaDefinition."));
  }
  if ( (targeting.sourceCondition != null) && ((typeof targeting.sourceCondition !== "string") || !targeting.sourceCondition) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "targeting.sourceCondition", "A held target names a condition id."));
  }
  if ( (targeting.maxSize != null) && !CREATURE_SIZE_ORDER.includes(targeting.maxSize) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "targeting.maxSize", `Unknown creature size: ${targeting.maxSize}`));
  }
  // Only an Action with several targets has targets after its first to measure from it.
  if ( (targeting.within != null) && (!["first-target", "previous-target"].includes(targeting.within?.anchor) || !(Number(targeting.within.feet) > 0)
    || (targeting.type !== ACTION_TARGETING_TYPES.MULTIPLE)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "targeting.within",
      "targeting.within is {anchor: \"first-target\" or \"previous-target\", feet}, a positive number, on an Action with several targets."));
  }
  validateValueExpressionShape(targeting.count, "targeting.count", errors);
  validateValueExpressionShape(targeting.refinementPolicy?.minSelections, "targeting.refinementPolicy.minSelections", errors);
  validateValueExpressionShape(targeting.refinementPolicy?.maxSelections, "targeting.refinementPolicy.maxSelections", errors);
  validateValueExpressionShape(targeting.refinementPolicy?.minChoices, "targeting.refinementPolicy.minChoices", errors);
  validateValueExpressionShape(targeting.refinementPolicy?.maxChoices, "targeting.refinementPolicy.maxChoices", errors);
}

/**
 * `teleport`: its user goes up to `distance` feet to a space it clicks, or creatures go to a Region the GM marked:
 * `{to: {marks: [names], random?}, who?: "self" | "targets", withTargets?}` (foundry-v14-teleport's toMarks).
 */
function validateTeleport(teleport, errors) {
  const {distance, to, who, withTargets} = teleport;
  const fail = (path, reason) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `teleport.${path}`, reason));
  if ( to == null ) {
    if ( !(Number(distance) > 0) ) fail("distance", "A teleport goes a positive number of feet.");
    if ( who != null ) fail("who", "Only a teleport to a marked place (to) says who goes.");
    return;
  }
  if ( distance != null ) fail("distance", "A teleport goes a distance or to a marked place (to), not both.");
  if ( !isPlainObject(to) || !Array.isArray(to.marks) || !to.marks.length || to.marks.some(mark => (typeof mark !== "string") || !mark.trim())
    || ((to.random != null) && (typeof to.random !== "boolean")) || Object.keys(to).some(key => !["marks", "random"].includes(key)) ) {
    fail("to", "A marked place is {marks: [the names of marked Regions], random?: true}.");
  }
  if ( (who != null) && !["self", "targets"].includes(who) ) fail("who", "A teleport to a marked place takes its user (\"self\") or its targets (\"targets\").");
  if ( (who === "targets") && withTargets ) fail("withTargets", "withTargets takes the targets along with its user; who \"targets\" takes them alone.");
}

function validateArea(area, errors, bound=null) {
  if ( !area ) return;
  if ( !area.shape ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_AREA, "area.shape", "AreaDefinition requires a semantic shape."));
  // A size may be a ValueExpression, worked out for its creature as the Action is read (withAreaSize).
  if ( isPlainObject(area.size?.value) ) validateValueExpressionShape(area.size.value, "area.size.value", errors);
  else if ( area.size ) validateDistanceDefinition(area.size, "area.size", errors);
  // How high it reaches (a Cylinder's height, a wall's; a circle on the ground is 0; negative reaches down), areas.md.
  if ( area.height ) validateDistanceDefinition(area.height, "area.height", errors, {signed: true});
  validateAreaWidth(area, errors);
  // How many of it one use places, each by its own clicks (Meteor Swarm's four spheres), as a lasting area's own count.
  const surrounds = (area.shape === "emanation") || (area.persistence?.onObject != null);
  const issue = areaCountIssue(area.count, bound) ?? ((area.count != null) && surrounds ? "an emanation, or one cast on an object, comes once." : null);
  if ( issue ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_AREA, "area.count", `An area's count: ${issue}`));
  if ( area.persistence ) validateAreaPersistence(area.persistence, errors, "area.persistence",
    ((area.shape === "radial") && (Number(area.width?.value) > 0)) ? "ring" : area.shape, bound);
}

/** Why `count` can't say how many areas one use places (areas.md "Several from one use"), or null. */
function areaCountIssue(count, bound) {
  if ( count == null ) return null;
  const choice = bound?.get?.(/^\{\{([\w-]+)\}\}$/u.exec(String(count))?.[1]);
  if ( !choice && !(Number.isInteger(count) && (count > 0)) ) return "it is a whole number above 0, or a {{choice}} its Action binds.";
  return ((choice ? Number(choice.max) : count) <= MAX_AREA_PLACEMENTS) ? null : `it (or its choice's max) is at most ${MAX_AREA_PLACEMENTS}.`;
}

/**
 * `area.width` (areas.md): a line's as before; a radial area's makes it hollow, so it is above 0 and below its size (a
 * ring, a globe); a wall's is its thickness, above 0. Any other shape, or an area carried on an object (laid out again
 * around it filled, areaFields), would ignore it, so it is refused there.
 */
function validateAreaWidth(area, errors) {
  const width = area.width?.value;
  if ( (width == null) || (area.shape === "line") ) return;
  const fail = reason => errors.push(error(ACTION_DEFINITION_CODES.INVALID_AREA, "area.width.value", reason));
  if ( !["radial", "wall"].includes(area.shape) ) return fail("Only a line, a radial area or a wall has a width.");
  if ( area.persistence?.onObject != null ) return fail("An area carried on an object has no width.");
  if ( !(Number(width) > 0) ) return fail("An area's width is a positive number of feet.");
  if ( (area.shape === "radial") && !(Number(width) < Number(area.size?.value)) ) {
    fail("A hollow radial area's width is below its size.");
  }
}

/**
 * An `area.*` context path (`area.ticks`) anywhere but in a lasting area's triggers: only the areas adapter writes one in,
 * as it runs a trigger (fillContextPaths), so elsewhere it would roll 1 die or fail resolution. A persistence's triggers
 * are skipped wherever it sits (`area`, `summon.area`, `opens`, `sections.leaves`); their Actions allow it (areaTrigger).
 */
function refuseAreaPathsOutsideTriggers(definition, errors) {
  const walk = (node, path, parent) => {
    if ( Array.isArray(node) ) return node.forEach((entry, index) => walk(entry, `${path}.${index}`, null));
    if ( !isPlainObject(node) ) return;
    if ( (node.type === "context") && String(node.path).startsWith("area.") ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_VALUE_EXPRESSION, path,
        `${node.path} is known only in a lasting area's trigger.`));
    }
    for ( const [key, value] of Object.entries(node) ) {
      if ( (key === "triggers") && ["persistence", "leaves"].includes(parent) ) continue;
      walk(value, path ? `${path}.${key}` : key, key);
    }
  };
  walk(definition, "", null);
}

/** Events a lasting area answers; each trigger's `action` resolves against the affected creature. */
export const AREA_PERSISTENCE_EVENTS = Object.freeze(["area.created", "area.entered", "area.exited", "area.moved", "area.rammed", "area.ended",
  "turn.started", "turn.ended"]);

/**
 * When a lasting area ends early (`persistence.endsWhen`): its caster dies (`sourceDies`), or gets a condition that ends
 * concentration (`sourceIncapacitated`: Incapacitated, Stunned, Paralyzed, Petrified, Unconscious or Dead), concentration or not.
 * An effect's own such ending is `incapacitated` (EFFECT_ENDS_WHEN).
 */
export const AREA_SOURCE_ENDINGS = Object.freeze(["sourceDies", "sourceIncapacitated", "sourceUnconscious"]);
/** Every early ending of one: its caster's, or the gear it was made with put away (`itemGone`), unattuned or gone (`itemLost`). */
export const AREA_ENDS_WHEN = Object.freeze([...AREA_SOURCE_ENDINGS, "itemGone", "itemLost"]);

/** The senses walls raised on a lasting area's outline can stop (`persistence.blocks`), as a Wall document's fields. */
/** A path with one of Foundry V14's image extensions (CONST.IMAGE_FILE_EXTENSIONS, tested as its hasFileExtension does). */
const IMAGE_PATH = /\.(apng|avif|bmp|gif|jpe?g|png|svg|tiff|webp)(\?.*)?$/iu;
export const AREA_WALL_SENSES =Object.freeze(["move", "sight", "light", "sound"]);
/**
 * The moves a lasting area's `bars` judge: a creature's own (voluntary), a push's, pull's, throw's or carry's (forced), and
 * a teleport Action's landing (teleport).
 */
/**
 * The keys a lasting area another leaves (a spent budget's, an ended area's) may not have: it stands alone as its caster's
 * (the areas adapter's deriveArea), with no concentration, height, ending or walls of its own, and nothing that ends it in
 * turn when reached, which would chain within the one reach that made it.
 */
const standaloneKeys = persistence => ["concentration", "elevation", "endsWhen", "endsBeyond", "replacesEarlier", "dispellable", "budget", "blocks", "walls",
  "sections", "onObject", "endsWhenReached"].filter(key => persistence[key] != null);

const AREA_BAR_MOVES = Object.freeze(["voluntary", "forced", "teleport"]);

/**
 * A lasting area: `{duration: {unit: "round", value} | {unit: "turnStart" | "turnEnd", value?: turns}, concentration, oncePerTurn, elevation: {bottom, top},
 * triggers: [{on: [...events], once?: "turn" | "area", per?: feet, passes?: true, turnOf?: "source", mover?: "anchor" | "creature", ticks?: {from?, to?},
 * action?: ActionDefinition}], clock?: {at?: "turn.started" | "turn.ended", every?: {value, units}, ends?: ticks,
 * resize?: {size?, top?, min?, max?}, drift?: {distance, carries?}},
 * surface?: <a kind of WILDPATH.SURFACES>, light?: {bright, dim, sunlight, darkness, dispels, spellLevel},
 * onObject?: <configuration choice id>, obscures?: "heavily" | "lightly",
 * budget?: {damage?, springs?, leaves?: {shape: "radial", size: {value}, persistence: <lasting area>}}, dispellable?: boolean, endsWhen?: one of AREA_ENDS_WHEN or a list,
 * endsBeyond?: feet, replacesEarlier?: true, hidden?: true, foundDC?: number, foundBy?: <skill>, disarmDC?: number, dip?: <damage type> | false, blocks?: ["move" | "sight" | "light" | "sound"], sections?: {size, ac, hp, ruleElements?, leaves?: <lasting area>, img?}, walls?: "open",
 * stages?: [{from: tick, difficultTerrain?, obscures?}], permanent?: true,
 * margin?: {distance, side?: "caster" | "other", persistence: <lasting area>},
 * includesAnchor?: boolean, includesSpace?: boolean, fixed?: true, bars?: {who?: Predicate, moves?: ["voluntary" | "forced" | "teleport"],
 * way?: "in" | "out" | "both", pressed?: "ends", attacks?: Predicate}, sourceRules?: [RuleElement],
 * endsWhenReached?: [{actions: Predicate, damage?: number, fields?: "reached", leaves?: <lasting area>, layer?: <a trigger's id>, grows?: feet}]}`.
 * `sections` makes a wall or a ring whose blocks stop movement into object sections of `size` feet, each a Token; `leaves`, a lasting area's
 * persistence (no duration, concentration, elevation, endsWhen, dispellable, budget, blocks, walls, sections or onObject of its own),
 * is left in each opened section's space and ends with the wall (Wall of Ice's Frigid Air). `includesAnchor` puts the Token an
 * emanation (or an area cast on an object) surrounds inside it; `includesSpace` covers that Token's own cells instead, so a creature
 * sharing its space is in it and the Token itself is not, and a trigger's `mover: "anchor"` answers entering or leaving only when
 * that Token's step carries the area onto or off a creature, not when a creature steps in or out (Fire Form), and `mover: "creature"` the reverse (an Ooze Cube). `blocks` raises walls on a placed area's outline that stop those senses;
 * `walls: "open"` hides the walls under a placed area instead, leaving their pieces outside it. Elevation is relative to the floor of the
 * caster's Level; a missing bound is open. `light` is shed from its center (Daylight, Darkness); when the `onObject` choice is chosen, the
 * area surrounds the Token at its center and follows it. `obscures: "heavily"` hides those in it from sight (Fog Cloud);
 * "lightly" (Web) hides no one, but an Action's `requires` reads either as `obscured` (senses adapter: obscurityAt). A trigger on
 * `area.moved` acts on each step moved in the area; with `per` its damage is once for every `per` feet of it (Spike Growth).
 * `area.rammed` acts on each creature whose space the creature carrying the area ends a move in (`occupancy.ram`: a
 * Flaming Sphere rolled into a creature). `area.created` acts once, as the area comes into effect, on the creatures in it
 * then (a fissure's save as it opens; one Action for all of them); `area.ended` once, as it ends for any reason, on the
 * creatures it covered then (Delayed Blast Fireball's explosion), after everything it held has gone. `budget.springs`
 * ends it once its triggers have sprung that often (a trigger with no `action` only springs it: a glyph stepped on),
 * leaving `budget.leaves` around its center (Symbol's sphere: no concentration, elevation, endsWhen, dispellable, budget,
 * blocks, walls, sections, onObject or endsWhenReached of its own; a duration of its own is allowed). `hidden` shows its
 * Region, and its Action's chat card, to GMs only until it first springs (a set trap) or is found: a check of `foundBy`
 * (Perception when absent) that meets `foundDC`. `disarmDC` lets the common Disarm end it once seen (0: whatever the check).
 */
function validateAreaPersistence(persistence, errors, path="area.persistence", shape=null, bound=null) {
  const fail = (at, reason) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_AREA, `${path}${at}`, reason));
  if ( !isPlainObject(persistence) ) return fail("", "A lasting area must be a structured object.");
  const duration = persistence.duration;
  // Or a ValueExpression of rounds worked out as it is placed (Magic Circle's hour more for each slot level above 3).
  const expressed = isPlainObject(duration?.value) && (typeof duration.value.type === "string");
  if ( AREA_TURN_UNITS.includes(duration?.unit) ) {
    if ( (duration.value != null) && !(Number.isInteger(duration.value) && (duration.value > 0)) ) {
      fail(".duration", "A lasting area's duration to the start or end of its user's turn is a positive whole number of turns (1 without one).");
    }
    if ( persistence.clock != null ) fail(".duration", "An area that lasts to its user's turn has no clock of its own: give the clock ends instead.");
  } else if ( duration != null && !((duration.unit === "round") && (expressed || (Number.isInteger(Number(duration.value)) && (Number(duration.value) > 0)))) ) {
    fail(".duration", "A lasting area's duration is a positive whole number of rounds, or a ValueExpression of them.");
  }
  // Whom its triggers and Difficult Terrain affect: everyone in it (the default), only its caster's enemies (Spirit
  // Guardians), or only its caster and its allies ("you and your allies"); areaSpares in the hostility adapter.
  if ( (persistence.affects != null) && !["enemies", "allies"].includes(persistence.affects) ) {
    fail(".affects", "A lasting area affects everyone, \"enemies\" or \"allies\".");
  }
  if ( (persistence.permanent != null) && !((persistence.permanent === true) && isPlainObject(persistence.duration)) ) {
    fail(".permanent", "A lasting area's permanent is true, and needs the duration after which it stays.");
  }
  // `false`: no Dispel Magic or light ends it (create keeps no cast level).
  if ( (persistence.dispellable != null) && (typeof persistence.dispellable !== "boolean") ) {
    fail(".dispellable", "A lasting area's dispellable is true or false.");
  }
  // `true`: the creature (or object) an attached area surrounds is inside it too (Antimagic Field; Q138 (a)).
  if ( (persistence.includesAnchor != null) && (typeof persistence.includesAnchor !== "boolean") ) {
    fail(".includesAnchor", "A lasting area's includesAnchor is true or false.");
  } else if ( (persistence.includesAnchor === true) && (shape !== "emanation") && (persistence.onObject == null) ) {
    fail(".includesAnchor", "Only an area that surrounds a creature or object includes it: an emanation, or one cast on an object.");
  }
  // `true`: an attached area also covers its anchor's own cells, for a creature sharing that space (areaFields).
  const surrounds = (shape === "emanation") || (persistence.onObject != null);
  if ( (persistence.includesSpace != null) && (typeof persistence.includesSpace !== "boolean") ) {
    fail(".includesSpace", "A lasting area's includesSpace is true or false.");
  } else if ( (persistence.includesSpace === true) && !surrounds ) {
    fail(".includesSpace", "Only an area that surrounds a creature or object covers its space: an emanation, or one cast on an object.");
  }
  // `true`: an emanation that stands where it is made (Globe of Invulnerability's "immobile"), its user's space in it.
  if ( (persistence.fixed != null) && ((persistence.fixed !== true) || (shape !== "emanation")) ) {
    fail(".fixed", "Only an emanation is fixed where it is made: true or absent.");
  }
  // How many of it one use places, each by its own clicks (a Ring of Shooting Stars' spheres): a whole number above 0, or
  // a `{{choice}}` its Action binds (the number chosen). Only an Action's own placed area: not an emanation, one cast on
  // an object, nor what an area leaves. At most MAX_AREA_PLACEMENTS (a bound choice's own max too), as many as the
  // authority's sanitizer passes on, so a use is never refused after every click.
  const count = persistence.count;
  const countIssue = areaCountIssue(count, bound);
  if ( countIssue ) fail(".count", `A lasting area's count: ${countIssue}`);
  else if ( (count != null) && (surrounds || (path !== "area.persistence")) ) {
    fail(".count", "Only an Action's own placed area comes several at once: not an emanation, one cast on an object, nor one an area leaves.");
  }
  // The rules its caster has while it lasts (the areas adapter's markSource): Conjure Minor Elementals' extra damage.
  if ( (persistence.sourceRules != null) && !Array.isArray(persistence.sourceRules) ) {
    fail(".sourceRules", "A lasting area's sourceRules are a list of RuleElements.");
  } else if ( persistence.sourceRules ) validateRuleElementList(persistence.sourceRules, `${path}.sourceRules`, errors);
  // What ends it when an Action's area reaches it (the areas adapter's reach): `actions` a Predicate on that Action's facts;
  // `fields: "reached"` only the fields reached (not a wall's, whose walls stand on its outline, nor an attached area's,
  // which go with its Token); `leaves` a lasting area standing alone over them as its caster's (as a spent budget's).
  if ( (persistence.endsWhenReached != null) && !(Array.isArray(persistence.endsWhenReached) && persistence.endsWhenReached.every(entry => isPlainObject(entry)
    && Object.keys(entry).every(key => ["actions", "fields", "leaves", "damage", "layer", "grows"].includes(key)) && isPlainObject(entry.actions)
    && [entry.damage, entry.grows].every(feet => (feet == null) || (Number.isFinite(feet) && (feet > 0)))
    && ([entry.fields ?? entry.leaves, entry.layer, entry.grows].filter(part => part != null).length < 2)
    && ((entry.layer == null) || (persistence.triggers ?? []).some?.(trigger => trigger?.id === entry.layer))
    && ((entry.fields == null) || (entry.fields === "reached")) && ((entry.leaves == null) || isPlainObject(entry.leaves)))) ) {
    fail(".endsWhenReached", "A lasting area's endsWhenReached is a list of {actions: Predicate, damage?: number} with fields: \"reached\" and leaves: <lasting area>, or layer: <a trigger's id>, or grows: feet.");
  } else for ( const [index, entry] of (persistence.endsWhenReached ?? []).entries() ) {
    validatePredicate(entry.actions, `${path}.endsWhenReached.${index}.actions`, errors, bound);
    if ( ((entry.fields === "reached") || entry.grows) && (surrounds || (persistence.blocks != null)) ) {
      fail(`.endsWhenReached.${index}.${entry.grows ? "grows" : "fields"}`, "Only a placed area without walls grows or loses the fields reached: not an emanation, one cast on an object, nor a wall that blocks.");
    }
    if ( entry.leaves == null ) continue;
    validateAreaPersistence(entry.leaves, errors, `${path}.endsWhenReached.${index}.leaves`, shape, bound);
    const own = standaloneKeys(entry.leaves);
    if ( own.length ) fail(`.endsWhenReached.${index}.leaves`, `What an ended area leaves stands alone as its caster's, so it has no ${own.join(", ")}.`);
  }
  // How deep it is in feet (a pit's floor): a `fall` with no feet that its trigger runs drops that far.
  if ( (persistence.depth != null) && !(Number.isFinite(persistence.depth) && (persistence.depth > 0)) ) {
    fail(".depth", "A lasting area's depth is a positive number of feet.");
  }
  // It ends when its caster dies, is Incapacitated or falls Unconscious (the areas adapter's endWithSource), or when its gear
  // is put away or gone (endWithItem). One of its caster's at most: the later ones have a death in them, and two would race.
  const endings = [persistence.endsWhen ?? []].flat();
  if ( (persistence.endsWhen != null) && !(endings.length && endings.every(ending => AREA_ENDS_WHEN.includes(ending))
    && (endings.filter(ending => AREA_SOURCE_ENDINGS.includes(ending)).length < 2)) ) {
    fail(".endsWhen", `A lasting area ends with one of ${AREA_ENDS_WHEN.join(", ")}, a list of them with one of its caster's at most, or not at all.`);
  } else if ( ["sourceIncapacitated", "sourceUnconscious"].some(ending => endings.includes(ending)) && (persistence.concentration === true) ) {
    // Its concentration ending would end it a second time, racing endWithSource for the same Region.
    fail(".endsWhen", "A concentration area already ends when its caster is Incapacitated.");
  }
  // `true`: placed again by the same Action, the areas its caster's earlier use left end (the areas adapter's create).
  if ( (persistence.replacesEarlier != null) && (persistence.replacesEarlier !== true) ) {
    fail(".replacesEarlier", "A lasting area's replacesEarlier is true or absent.");
  } else if ( persistence.replacesEarlier && (path !== "area.persistence") ) {
    fail(".replacesEarlier", "Only an Action's own placed area ends the earlier one.");
  }
  // `true`: seen by GMs only until it first springs. An area around a creature or object is seen as that is.
  if ( (persistence.hidden != null) && (persistence.hidden !== true) ) fail(".hidden", "A lasting area's hidden is true or absent.");
  else if ( persistence.hidden && (surrounds || (path !== "area.persistence")) ) {
    fail(".hidden", "Only an Action's own placed area is hidden: not an emanation, one cast on an object, nor one an area leaves.");
  }
  // What finds a hidden one and what disarms it (foundry-v14-search.mts).
  // The damage a weapon dipped in it adds (foundry-v14-dip.mts); false for none.
  if ( (persistence.dip != null) && (persistence.dip !== false) && !(persistence.dip && (typeof persistence.dip === "string")) ) {
    fail(".dip", "A lasting area's dip is a damage type, or false.");
  }
  // What kind of surface it is, which others change where they reach it (helpers/surfaces.mts): it stays where it lies.
  if ( persistence.surface != null ) {
    if ( !persistence.surface || (typeof persistence.surface !== "string") ) fail(".surface", "A lasting area's surface is the id of a kind of surface.");
    else if ( ((path === "area.persistence") && surrounds) || (persistence.blocks != null) ) fail(".surface", "Only a placed area without walls is a surface: not an emanation, one cast on an object, nor a wall that blocks.");
  }
  for ( const key of ["foundDC", "disarmDC"] ) if ( (persistence[key] != null) && !(Number.isInteger(persistence[key]) && (persistence[key] >= 0)) ) {
    fail(`.${key}`, `A lasting area's ${key} is a whole number, 0 or more.`);
  }
  if ( ((persistence.foundDC != null) || (persistence.foundBy != null)) && !persistence.hidden ) fail(".foundDC", "Only a hidden area is found.");
  // Farther than this many feet from its caster it ends (the areas adapter's endBeyond): not one that goes with its caster.
  if ( (persistence.endsBeyond != null) && !(Number.isFinite(persistence.endsBeyond) && (persistence.endsBeyond > 0)) ) {
    fail(".endsBeyond", "A lasting area's endsBeyond is a number of feet above 0.");
  } else if ( (persistence.endsBeyond != null) && (shape === "emanation") && (path === "area.persistence") ) {
    fail(".endsBeyond", "An emanation goes with its user, so it is never too far from it.");
  }
  // Walls stay where they are raised, so only a placed area has them: not an emanation, nor one cast on an object.
  const blocks = persistence.blocks;
  if ( (blocks != null) && !(Array.isArray(blocks) && blocks.length && blocks.every(sense => AREA_WALL_SENSES.includes(sense))) ) {
    fail(".blocks", `A lasting area's walls block some of ${AREA_WALL_SENSES.join(", ")}.`);
  } else if ( (blocks != null) && ((shape === "emanation") || (persistence.onObject != null)) ) {
    fail(".blocks", "Only an area placed where it stays raises walls: not an emanation, nor one cast on an object.");
  }
  // Creatures kept from crossing its edge (Hallow's ward): those `who` holds for, by the `moves` listed, the `way` barred
  // (the areas adapter's barredCrossing). Unlike `blocks` it judges creatures, so an emanation may have it too.
  const bars = persistence.bars;
  if ( (bars != null) && !isPlainObject(bars) ) fail(".bars", "A lasting area's bars are {who?, moves?, way?, pressed?, attacks?, unaffected?}.");
  else if ( bars != null ) {
    validatePredicate(bars.who, `${path}.bars.who`, errors, bound);
    // The Actions (by their actionFacts) a creature it bars may not aim across its edge in a barred way (areaBarsReach), and
    // those that leave the creature across it untouched (`unaffected`: Globe of Invulnerability's spells from outside).
    validatePredicate(bars.attacks, `${path}.bars.attacks`, errors, bound);
    validatePredicate(bars.unaffected, `${path}.bars.unaffected`, errors, bound);
    // No moves at all only beside `attacks` or `unaffected`: a hedge creatures walk through but no one reaches across.
    const reaching = (bars.attacks != null) || (bars.unaffected != null);
    const someMoves = bars.moves?.length || reaching;
    if ( (bars.moves != null) && !(Array.isArray(bars.moves) && someMoves && bars.moves.every(move => AREA_BAR_MOVES.includes(move))) ) {
      fail(".bars.moves", `A lasting area bars some of ${AREA_BAR_MOVES.join(", ")} moves${reaching ? ", or none" : ""}.`);
    }
    if ( (bars.way != null) && !["in", "out", "both"].includes(bars.way) && !bound?.has(/^\{\{([\w-]+)\}\}$/u.exec(bars.way)?.[1]) ) {
      fail(".bars.way", "A lasting area bars crossing \"in\", \"out\", \"both\" or a {{choice}} of them.");
    }
    // "ends": it ends when its anchor's move carries its edge across a creature it bars (Antilife Shell); only an area
    // that moves with a creature or object can press anyone.
    if ( (bars.pressed != null) && (bars.pressed !== "ends") ) fail(".bars.pressed", "A lasting area's bars pressed is \"ends\".");
    else if ( (bars.pressed != null) && (shape !== "emanation") && (persistence.onObject == null) ) {
      fail(".bars.pressed", "Only an area that surrounds a creature or object is pressed: an emanation, or one cast on an object.");
    }
  }
  // Object sections of a wall that stops movement (Wall of Ice): each a Token of AC `ac` and `hp` Hit Points per `size` feet.
  // Its `img` must be one Foundry's Actor img and Token texture accept, or the sections' Actor cannot be made (raiseSections).
  const sections = persistence.sections;
  if ( sections != null ) {
    if ( !isPlainObject(sections) || [sections.ac, sections.hp].some(value => !(Number.isInteger(value) && (value > 0)))
      || !(Number.isFinite(sections.size) && (sections.size > 0))
      || ((sections.ruleElements != null) && !Array.isArray(sections.ruleElements))
      || ((sections.img != null) && !((typeof sections.img === "string") && IMAGE_PATH.test(sections.img))) ) {
      fail(".sections", "A wall's sections are {size: feet, ac and hp: positive whole numbers, ruleElements?: [...], img?: an image path}.");
    } else if ( !["wall", "ring"].includes(shape) || !(Array.isArray(blocks) && blocks.includes("move")) ) {
      fail(".sections", "Only a wall or a ring (a radial area with a width) whose blocks stop movement (\"move\") has sections.");
    }
    if ( isPlainObject(sections) && Array.isArray(sections.ruleElements) ) {
      validateRuleElementList(sections.ruleElements, `${path}.sections.ruleElements`, errors);
    }
    // What an opened section leaves in its space (Frigid Air): a lasting area of its own that lasts and stands as the wall.
    if ( isPlainObject(sections) && (sections.leaves != null) ) {
      validateAreaPersistence(sections.leaves, errors, `${path}.sections.leaves`, "wall", bound);
      const own = ["duration", "concentration", "elevation", "endsWhen", "endsBeyond", "replacesEarlier", "dispellable", "budget", "blocks", "walls", "sections", "onObject"]
        .filter(key => isPlainObject(sections.leaves) && (sections.leaves[key] != null));
      // Its clock may tick, but its end would end the wall (the areas adapter's end climbs to its parent), and it stands where
      // its section did.
      if ( isPlainObject(sections.leaves?.clock) && (sections.leaves.clock.ends != null) ) own.push("clock.ends");
      if ( isPlainObject(sections.leaves?.clock) && (sections.leaves.clock.drift != null) ) own.push("clock.drift");
      if ( own.length ) fail(".sections.leaves", `What a section leaves lasts and stands as its wall does, so it has no ${own.join(", ")}.`);
    }
  }
  // The spaces near it (the areas adapter's layMargin), one side's or all, a lasting area of their own that lasts as it does.
  const margin = persistence.margin;
  if ( margin != null ) {
    if ( !isPlainObject(margin) || !Object.keys(margin).every(key => ["distance", "side", "persistence"].includes(key))
      || !(Number.isFinite(margin.distance) && (margin.distance > 0)) || !isPlainObject(margin.persistence)
      || ((margin.side != null) && !["caster", "other"].includes(margin.side) && !bound?.has(/^\{\{([\w-]+)\}\}$/u.exec(margin.side)?.[1])) ) {
      fail(".margin", "A lasting area's margin is {distance: feet, side?: \"caster\", \"other\" or a {{choice}} of them, persistence: <lasting area>}.");
    } else if ( surrounds ) fail(".margin", "Only a placed area has a margin: an emanation, or one cast on an object, is made larger instead.");
    else if ( persistence.hidden ) fail(".margin", "A hidden area has no margin, which everyone would see.");
    else if ( (margin.side != null) && !["wall", "ring"].includes(shape) ) fail(".margin.side", "Only a wall or a ring (a radial area with a width) has sides.");
    else {
      validateAreaPersistence(margin.persistence, errors, `${path}.margin.persistence`, null, bound);
      const own = [...standaloneKeys(margin.persistence), ...["duration", "margin"].filter(key => margin.persistence[key] != null),
        ...["ends", "drift"].filter(key => margin.persistence.clock?.[key] != null).map(key => `clock.${key}`)];
      if ( own.length ) fail(".margin.persistence", `A margin lasts and moves as its area does, so it has no ${own.join(", ")}.`);
    }
  }
  // "open": the walls under it are hidden while it lasts (the areas adapter's syncOpenedWalls), re-cut when it is moved.
  const walls = persistence.walls;
  if ( (walls != null) && (walls !== "open") ) fail(".walls", "A lasting area opens the walls under it (\"open\") or leaves them.");
  else if ( (walls != null) && (blocks != null) ) fail(".walls", "A lasting area opens the walls under it or raises its own, not both.");
  else if ( (walls != null) && ((shape === "emanation") || (persistence.onObject != null)) ) {
    fail(".walls", "Only a placed area opens walls: not an emanation, nor one cast on an object.");
  }
  if ( (persistence.obscures != null) && !["heavily", "lightly"].includes(persistence.obscures) ) {
    fail(".obscures", "A lasting area obscures \"heavily\", \"lightly\" or not at all.");
  }
  // It ends once its triggers have dealt `damage` in all (Guardian of Faith's 60), or have sprung `springs` times (a
  // glyph's 1), each due trigger on a creature one spring; a spent springs area then `leaves` a radial area of its own at
  // its center (Symbol's sphere; the areas adapter's springOut), with its caster, band, Level and cast level.
  const budget = persistence.budget;
  const positive = value => (value == null) || (Number.isInteger(value) && (value > 0));
  if ( (budget != null) && !(isPlainObject(budget) && Object.keys(budget).every(key => ["damage", "springs", "leaves"].includes(key))
    && positive(budget.damage) && positive(budget.springs) && ((budget.damage ?? budget.springs) != null)
    && ((budget.leaves == null) || (budget.springs != null))) ) {
    fail(".budget", "A lasting area's budget is {damage?, springs?: positive whole numbers, one at least; leaves?: only with springs}.");
  } else if ( budget?.leaves != null ) {
    const leaves = budget.leaves;
    if ( !isPlainObject(leaves) || (leaves.shape !== "radial") || !(Number(leaves.size?.value) > 0) || !isPlainObject(leaves.persistence) ) {
      fail(".budget.leaves", "What a spent area leaves is {shape: \"radial\", size: {value: feet}, persistence}.");
    } else {
      validateAreaPersistence(leaves.persistence, errors, `${path}.budget.leaves.persistence`, "radial", bound);
      const own = standaloneKeys(leaves.persistence);
      if ( own.length ) fail(".budget.leaves.persistence", `What a spent area leaves stands alone as its caster's, so it has no ${own.join(", ")}.`);
    }
  }
  // Its clock (the areas adapter's tickClock, and onWorldTime for a minute or more outside its caster's combat): one tick
  // every `every` (a round by default) of its caster's turns, at `at`; never less than a round, as each caster turn counts
  // a round and a shorter one would skip a single-tick stage. `ends`: it ends at that many ticks. `resize`: each tick an
  // attached or radial area's size changes by `size` feet (within `min`, 0 by default, and `max`) and its band's top by `top` feet.
  // `drift`: each tick a placed area moves `distance` feet straight away from its caster, `carries` taking the creatures in
  // it along (driftArea); not a wall that blocks (it stays where it was made), nor one barring the creatures it carries.
  const clock = persistence.clock;
  const resize = clock?.resize;
  const drift = clock?.drift;
  const feet = value => (value == null) || (Number.isFinite(value) && (value >= 0));
  if ( (clock != null) && !(isPlainObject(clock) && Object.keys(clock).every(key => ["at", "every", "ends", "resize", "drift"].includes(key))
    && ((clock.at == null) || ["turn.started", "turn.ended"].includes(clock.at))
    && ((clock.every == null) || (durationSeconds(clock.every) >= 6)) && positive(clock.ends)) ) {
    fail(".clock", "A lasting area's clock is {at?: \"turn.started\" or \"turn.ended\", every?: {value, units} of a round or more, "
      + "ends?: a positive whole number of ticks, resize?, drift?}.");
  } else if ( (drift != null) && !(isPlainObject(drift) && Object.keys(drift).every(key => ["distance", "carries"].includes(key))
    && Number.isFinite(drift.distance) && (drift.distance > 0) && ((drift.carries == null) || (typeof drift.carries === "boolean"))) ) {
    fail(".clock.drift", "An area's drift is {distance: feet a tick above 0, carries?: true or false}.");
  } else if ( (drift != null) && (surrounds || (blocks != null)) ) {
    fail(".clock.drift", "Only a placed area drifts: not an emanation, one cast on an object, nor a wall that blocks.");
  } else if ( (drift?.carries === true) && (bars != null) ) {
    fail(".clock.drift.carries", "An area that carries creatures along does not also bar them from crossing its edge.");
  } else if ( (resize != null) && !(isPlainObject(resize) && Object.keys(resize).every(key => ["size", "top", "min", "max"].includes(key))
    && ((resize.size ?? resize.top) != null) && [resize.size, resize.top].every(value => (value == null) || (Number.isFinite(value) && (value !== 0)))
    && feet(resize.min) && feet(resize.max) && (((resize.min ?? resize.max) == null) || (resize.size != null))
    && ((resize.min == null) || (resize.max == null) || (resize.min <= resize.max))) ) {
    fail(".clock.resize", "An area's resize is {size?, top?: feet a tick other than 0, one at least; min?, max?: feet of 0 or more, "
      + "only with size, min not above max}.");
  } else if ( (resize?.size != null) && !surrounds && ((shape !== "radial") || (blocks != null)) ) {
    fail(".clock.resize.size", "Only an emanation, an area cast on an object or a full radial area without walls grows or shrinks.");
  } else if ( (resize?.top != null) && (persistence.elevation?.top == null) ) {
    fail(".clock.resize.top", "Only an area whose band has a top (elevation.top) rises or sinks.");
  }
  // Difficult Terrain of some kinds (`{types: ["web"]}`), or of none named; `cost`: each foot costs that many (2 when absent).
  const terrain = persistence.difficultTerrain;
  if ( (terrain != null) && (!isPlainObject(terrain) || ((terrain.types != null) && !Array.isArray(terrain.types))
    || ((terrain.toward != null) && (terrain.toward !== "source"))
    || ((terrain.cost != null) && !(Number.isInteger(terrain.cost) && (terrain.cost > 1)))) ) {
    fail(".difficultTerrain", "Difficult Terrain is {types: [its kinds], cost?: feet each foot costs, a whole number above 1, toward?: \"source\"}.");
  }
  // What it becomes from a tick of its clock on (the areas adapter's enterStages).
  const stages = persistence.stages;
  if ( (stages != null) && !(Array.isArray(stages) && isPlainObject(persistence.clock) && stages.every(stage => isPlainObject(stage)
    && Object.keys(stage).every(key => ["from", "difficultTerrain", "obscures"].includes(key)) && Number.isInteger(stage.from) && (stage.from > 0)
    && ((stage.difficultTerrain != null) || (stage.obscures != null)))) ) {
    fail(".stages", "A lasting area's stages, which need its clock, are a list of {from: a tick, difficultTerrain?, obscures?}.");
  } else for ( const [index, {from: _from, ...stage}] of (stages ?? []).entries() ) validateAreaPersistence(stage, errors, `${path}.stages.${index}`, shape, bound);
  const light = persistence.light;
  if ( (light != null) && (!isPlainObject(light) || ["bright", "dim"].some(key => (light[key] != null)
    && !(Number.isFinite(Number(light[key])) && (Number(light[key]) >= 0)))) ) {
    fail(".light", "A lasting area's light has a bright and a dim radius of 0 or more.");
  }
  const {bottom=null, top=null} = persistence.elevation ?? {};
  if ( [bottom, top].some(value => (value !== null) && !Number.isFinite(Number(value))) ) {
    fail(".elevation", "Elevation bounds must be numbers or null.");
  } else if ( (bottom !== null) && (top !== null) && (Number(bottom) > Number(top)) ) {
    fail(".elevation", "Elevation bottom may not be above its top.");
  }
  normalizeArray(persistence.triggers).forEach((trigger, index) => {
    const on = normalizeArray(trigger?.on);
    if ( !on.length || on.some(event => !AREA_PERSISTENCE_EVENTS.includes(event)) ) {
      fail(`.triggers.${index}.on`, `A lasting area answers ${AREA_PERSISTENCE_EVENTS.join(", ")}.`);
    }
    if ( (trigger?.once != null) && !["turn", "area"].includes(trigger.once) ) {
      fail(`.triggers.${index}.once`,
        "A lasting area's trigger is once a turn on its own record (\"turn\"), once in the area's life (\"area\") or shares the area's.");
    }
    // Its turn events are its caster's turn (Earthquake's save as the caster's turn ends), not those of a creature in it.
    if ( (trigger?.turnOf != null) && (trigger.turnOf !== "source") ) {
      fail(`.triggers.${index}.turnOf`, "A lasting area's trigger answers its caster's turn (\"source\") or the turn of each creature in it.");
    }
    // "anchor": its entering or leaving answers only its anchor's step onto or off a creature (the areas adapter's swept);
    // "creature": only the creature's own step in or out.
    if ( (trigger?.mover != null) && (!["anchor", "creature"].includes(trigger.mover) || !surrounds
      || !on.every(event => ["area.entered", "area.exited"].includes(event))) ) {
      fail(`.triggers.${index}.mover`,
        "A trigger's mover is \"anchor\" or \"creature\", only on entering or leaving an emanation or an area cast on an object.");
    }
    if ( (trigger?.per != null) && !(Number.isFinite(Number(trigger.per)) && (Number(trigger.per) > 0)) ) {
      fail(`.triggers.${index}.per`, "A trigger repeats once for every positive number of feet.");
    }
    if ( (trigger?.passes != null) && (trigger.passes !== true) ) {
      fail(`.triggers.${index}.passes`, "A trigger's passes is true (it stops no one walking in) or absent.");
    }
    // Its own name, which a choice's keepEffect lists to keep or drop it (one of a glyph's effects).
    if ( (trigger?.id != null) && !((typeof trigger.id === "string") && trigger.id.trim()) ) {
      fail(`.triggers.${index}.id`, "A trigger's id is a non-empty string, which a choice's keepEffect names.");
    }
    // shortcut: an Action giving what it holds only while in the area runs once per creature (the areas adapter's runGroup),
    // so its caster's pick could not count across them; refused until a pick is made once for the group and then split.
    if ( (trigger?.action?.targeting?.refinementPolicy != null)
      && normalizeArray(trigger.action.effects).some(effect => endsOn(effect, "leavesArea")) ) {
      fail(`.triggers.${index}.action.targeting.refinementPolicy`,
        "A trigger whose Action gives an effect only while in the area (leavesArea) cannot also refine its targets.");
    }
    // Its end runs once, with the area gone (the areas adapter's onRegionDeleted): no once or per to count, no caster's turn,
    // no area to step out of or fall into by its depth, and nothing given only while in it.
    if ( on.includes("area.ended") ) {
      const action = trigger?.action ?? {};
      const refused = {once: trigger.once != null, per: trigger.per != null, turnOf: trigger.turnOf != null,
        "action.push.out": Boolean(action.push?.out), "action.fall": (action.fall != null) && (action.fall?.feet == null),
        "action.effects": normalizeArray(action.effects).some(effect => endsOn(effect, "leavesArea"))};
      for ( const [key, bad] of Object.entries(refused) ) if ( bad ) fail(`.triggers.${index}.${key}`,
        "An area's end (area.ended) acts once with the area gone: no once, per or turnOf, no push out of it, no fall without feet, no leavesArea effect.");
    }
    // Openings are laid once across the whole area: a trigger on the creatures in it would lay none while it is empty and
    // a set for each creature it runs on alone, so `opens` rides a self-targeted trigger on its caster's turn.
    if ( (trigger?.action?.opens != null) && !((trigger.action.targeting?.type === "self") && (trigger.turnOf === "source")
      && on.length && on.every(event => ["turn.started", "turn.ended"].includes(event))) ) {
      fail(`.triggers.${index}.action.opens`, "Openings ride a self-targeted trigger on its caster's turn (turnOf \"source\").");
    }
    // A stage of its area's life: while its clock has ticked `from` to `to` times (Storm of Vengeance's second round: 1 to 1).
    const stage = trigger?.ticks;
    const tickCount = value => (value == null) || (Number.isInteger(value) && (value >= 0));
    if ( (stage != null) && !(isPlainObject(stage) && Object.keys(stage).every(key => ["from", "to"].includes(key))
      && tickCount(stage.from) && tickCount(stage.to) && ((stage.from ?? 0) <= (stage.to ?? Infinity))) ) {
      fail(`.triggers.${index}.ticks`, "A trigger's ticks are {from?, to?}: whole numbers from 0, from no more than to.");
    } else if ( (stage != null) && (clock == null) ) {
      fail(`.triggers.${index}.ticks`, "Only an area with a clock has ticks to gate a trigger on.");
    }
    // None: it only springs its area (a glyph stepped on), so only an area with springs to count may have one.
    if ( trigger?.action == null ) {
      if ( !Number.isInteger(budget?.springs) ) {
        fail(`.triggers.${index}.action`, "A trigger runs an Action; only one of an area with springs (budget.springs) may just spring it.");
      }
      return;
    }
    // Its Action may read its area's age (`area.ticks`), which the areas adapter writes in as it runs. A token standing
    // alone that its Action's choice binds (`"{{pieces}}"`: a count chosen) is a number once bound, as for a predicate.
    const tokens = bound?.size ? JSON.parse(JSON.stringify(trigger.action).replace(/"\{\{([\w-]+)\}\}"/gu,
      (whole, token) => (bound.has(token) ? "1" : whole))) : trigger.action;
    const action = validateActionDefinition(tokens, {areaTrigger: true});
    if ( !action.ok ) fail(`.triggers.${index}.action`, action.errors?.[0]?.reason ?? action.reason ?? "Invalid ActionDefinition.");
  });
}

/** Whether an attack's `ability` list, the best of which it uses, names at least one ability and nothing else. */
const isAttackAbilityList = list => Array.isArray(list) && (list.length > 0)
  && list.every(ability => ["spellcasting", ...Object.keys(WILDPATH.ABILITIES)].includes(ability));

function validateAttack(attack, errors) {
  if ( !attack ) return;
  if ( !attack.type ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_ATTACK, "attack.type", "AttackDefinition requires an attack type."));
  if ( !attack.statistic && !attack.ability && !attack.statisticSource ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_ATTACK, "attack.statistic", "AttackDefinition requires a statistic or ability source."));
  }
  if ( (attack.ability != null) && (typeof attack.ability !== "string") && !isAttackAbilityList(attack.ability) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_ATTACK, "attack.ability", "AttackDefinition ability is an ability, \"spellcasting\", or a list of them (the best is used)."));
  }
  // Weapon properties, such as "finesse" (the better of Might and Agility).
  if ( (attack.properties !== undefined) && (!Array.isArray(attack.properties) || attack.properties.some(entry => typeof entry !== "string")) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_ATTACK, "attack.properties", "AttackDefinition properties must be a list of names."));
  }
  // `false`: its damage adds its ability modifier only when that is negative (an attack another one opened).
  if ( (attack.abilityDamage !== undefined) && (typeof attack.abilityDamage !== "boolean") ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_ATTACK, "attack.abilityDamage", "AttackDefinition abilityDamage must be a boolean."));
  }
}

function validateSave(save, errors, effects=[], attack=null) {
  // An affliction's save says what no save of the Action's own fills in (landedEffects).
  effects.forEach((effect, index) => {
    const fight = effect?.metadata?.affliction?.fight;
    for ( const [key, own] of fight ? [["ability", save?.ability ?? save?.saveKey], ["dc", save?.dc]] : [] ) {
      if ( (fight[key] == null) && !own ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_SAVE, `effects.${index}.metadata.affliction.fight.${key}`,
        `An affliction's fight names its ${key} when its Action has no save.`));
    }
  });
  if ( !save ) return;
  // Only the creatures the Action's attack hits save.
  if ( (save.onHit != null) && ((typeof save.onHit !== "boolean") || (save.onHit && !attack)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_SAVE, "save.onHit", "save.onHit is true or false, on an Action with an attack."));
  }
  // Each target's ability or skill check in place of a save (`save.check`): the save's own parts have no place beside it.
  if ( save.check != null ) {
    const known = pick => Object.hasOwn(WILDPATH.SKILLS, pick) || Object.hasOwn(WILDPATH.ABILITIES, pick);
    if ( !Array.isArray(save.check) || !save.check.length || !save.check.every(known) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_SAVE,
      "save.check", "save.check lists the skills or abilities each target may check with: [\"athletics\", \"acrobatics\"]."));
    const saves = ["ability", "abilities", "saveKey", "rollModes", "rollOutcomes"].filter(key => save[key] != null);
    if ( saves.length ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_SAVE, `save.${saves[0]}`, `A target's check takes no save.${saves[0]}.`));
    // An effect repeats a saving throw, which the check can't name.
    effects.forEach((effect, index) => {
      if ( (effect?.repeatSave || effect?.repeatOnDamage) && !effect.metadata?.repeatSave?.ability ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_SAVE,
        `effects.${index}.metadata.repeatSave.ability`, "Beside save.check, a repeated save names its own ability."));
    });
  } else if ( !save.ability && !save.saveKey ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_SAVE, "save.ability", "SaveDefinition requires a save ability/key."));
  }
  if ( !save.dc ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_SAVE, "save.dc", "SaveDefinition requires a DC source."));
  validateValueExpressionShape(save.dc?.valueExpression ?? save.dc?.expression, "save.dc.valueExpression", errors);
  // The save skips a rule it cannot read without a word, so its outcomes' own data is checked here, where a typo fails.
  (save.rollOutcomes ?? []).forEach((definition, index) => {
    const validation = validateRuleElementDefinition(definition, {index});
    const rule = validation.ruleElement;
    const domains = [rule?.data?.domains ?? rule?.data?.domain ?? []].flat();
    const reason = !validation.ok ? (validation.reason ?? validation.code)
      : (rule.type !== "RollOutcome") ? "save.rollOutcomes holds RollOutcome rules only."
      : !domains.every(domain => (domain === "save") || String(domain).startsWith("save.")) ? "A save's RollOutcome domains are save or save.<ability>."
      : DEFAULT_RULE_ELEMENT_REGISTRY.get("RollOutcome")(rule, {}).reason;
    if ( reason ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT, `save.rollOutcomes.${index}`, reason));
  });
}

/** The keys of a `targetPools` entry. */
const TARGET_POOL_KEYS = Object.freeze(["resourceId", "amount", "amountExpression", "takes", "maxLevel", "on"]);

/** What it gives back to or takes from its targets' pools (`targetPools`). */
function validateTargetPools(definition, errors) {
  (definition.targetPools ?? []).forEach((entry, index) => {
    const path = `targetPools.${index}`;
    const fail = (key, reason) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_COST, key ? `${path}.${key}` : path, reason));
    if ( !isPlainObject(entry) ) return fail("", "A target's pool is {resourceId, amount}.");
    const stray = Object.keys(entry).find(key => !TARGET_POOL_KEYS.includes(key));
    if ( stray ) fail(stray, `A target's pool has ${TARGET_POOL_KEYS.join(", ")}.`);
    if ( (typeof entry.resourceId !== "string") || !entry.resourceId ) fail("resourceId", "It names the pool, or its family: \"focus\", \"spell-slot\".");
    if ( (entry.amount !== "all") && !(Number.isInteger(entry.amount) && (entry.amount >= 1)) ) fail("amount", "Its amount is a whole number of at least 1, or \"all\".");
    if ( entry.amountExpression != null ) validateValueExpressionShape(entry.amountExpression, `${path}.amountExpression`, errors);
    if ( (entry.takes != null) && (typeof entry.takes !== "boolean") ) fail("takes", "takes is true (it takes them) or false (it gives them back).");
    if ( (entry.maxLevel != null) && !(Number.isInteger(entry.maxLevel) && (entry.maxLevel >= 1)) ) fail("maxLevel", "maxLevel is a whole number of at least 1.");
    if ( entry.on != null ) {
      if ( !["failure", "success"].includes(entry.on) ) fail("on", "on is \"failure\" or \"success\".");
      else if ( !definition.save ) fail("on", "on needs a save.");
    }
  });
}

/** The acting creature's own ability check against a DC (2024: stabilizing, hiding, escaping a grapple), with a `tool` or not. */
function validateCheck(check, errors) {
  if ( !check ) return;
  if ( !check.ability && !check.skill && !check.skills ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_CHECK, "check.ability", "CheckDefinition requires an ability or skill."));
  }
  // A contest's DC is its opponent's own roll.
  const skillList = list => Array.isArray(list) && (list.length > 0) && list.every(skill => (typeof skill === "string") && skill);
  if ( check.contest ? !skillList(check.contest.skills) : !check.dc ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_CHECK,
    check.contest ? "check.contest" : "check.dc", "CheckDefinition requires a DC source, or a contest with its opponent's skills."));
  if ( (check.skills != null) && !skillList(check.skills) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_CHECK, "check.skills",
    "check.skills lists what its roller chooses among: skills, abilities, or \"d20\" for a d20 alone."));
  if ( check.contest && ![undefined, null, "opponent", "user", "nobody"].includes(check.contest.tie) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_CHECK,
    "check.contest.tie", "check.contest.tie is \"opponent\" (the default), \"user\" or \"nobody\"."));
  if ( (check.dc?.against != null) && !["ac", ...Object.keys(WILDPATH.SKILLS).map(skill => `passive.${skill}`)].includes(check.dc.against) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_CHECK,
    "check.dc.against", "check.dc.against is \"ac\" or a passive score: \"passive.perception\"."));
  if ( (check.against != null) && !skillList(check.against) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_CHECK, "check.against",
    "check.against lists the conditions the check ends or avoids."));
  validateValueExpressionShape(check.dc?.valueExpression ?? check.dc?.expression, "check.dc.valueExpression", errors);
}

function validateDamage(components, errors, prefix="damage") {
  components.forEach((component, index) => {
    const path = `${prefix}.${index}`;
    if ( !isValidDamageType(component.damageType) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DAMAGE_TYPE, `${path}.damageType`, "Damage type must be a stable slug."));
    }
    if ( component.expression == null ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DAMAGE, `${path}.expression`, "Damage component requires a ValueExpression."));
    }
    validateValueExpressionShape(component.expression, `${path}.expression`, errors);
    // Only an Action's own damage reads its event's type (the pipeline's withEventDamageType).
    if ( (component.damageTypeFrom != null) && ((component.damageTypeFrom !== "event") || (prefix !== "damage")) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DAMAGE_TYPE, `${path}.damageTypeFrom`,
        "damageTypeFrom is \"event\", on an Action's own damage."));
    }
    if ( (component.unreducible != null) && (typeof component.unreducible !== "boolean") ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DAMAGE, `${path}.unreducible`, "unreducible is true or false."));
    }
    if ( (component.toZero != null) && (typeof component.toZero !== "boolean") ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DAMAGE, `${path}.toZero`, "toZero is true or false."));
    }
    const miss = component.missOutcomePolicy;
    if ( (miss != null) && !["half", "none", "full"].includes(miss) && !(Number.isFinite(miss) && (miss >= 0)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DAMAGE, `${path}.missOutcomePolicy`,
        "missOutcomePolicy is \"half\", \"none\", \"full\" or a multiplier of 0 or more."));
    }
    if ( (component.explode != null) && !(Number.isInteger(component.explode?.on) && (component.explode.on >= 1)
      && (component.explode.max != null)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_DAMAGE, `${path}.explode`,
        "explode is {on: a die face of 1 or more, max: a ValueExpression}."));
    }
    validateValueExpressionShape(component.explode?.max, `${path}.explode.max`, errors);
  });
}

/**
 * A reaction's damage dice rolled again (`rider.rerollDamage: {count, damageTypes?}`): a whole number from 1, a
 * ValueExpression, or the `"{{token}}"` of an amount its user chooses (a `bindChoice` choice: the charges spent).
 */
function validateRerollDamage(definition, errors) {
  const {count, damageTypes} = definition.rider.rerollDamage;
  const token = (typeof count === "string") ? /^\{\{([\w-]+)\}\}$/u.exec(count)?.[1] : null;
  if ( count && (typeof count === "object") ) validateValueExpressionShape(count, "rider.rerollDamage.count", errors);
  else if ( !(token ? boundTokens(definition).has(token) : (Number.isInteger(count) && (count >= 1))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "rider.rerollDamage.count",
      "rerollDamage's count is a whole number from 1, a value expression, or the {{token}} of a choice it binds."));
  }
  if ( (damageTypes != null) && !(Array.isArray(damageTypes) && damageTypes.every(type => (typeof type === "string") && type)) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, "rider.rerollDamage.damageTypes", "damageTypes is a list of damage types."));
  }
}

/**
 * A rider's damage reduction (`rider.reduceDamage: {dice, bonus?, types?}` or `{all: true, types?}`): `types` limits it to
 * the damage of those types in a mixed hit, `all` takes all of it.
 */
function validateReduceDamage(reduceDamage, errors) {
  const {types, all, every, dice, bonus, afterResistance} = reduceDamage;
  const fail = (key, reason) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `rider.reduceDamage.${key}`, reason));
  if ( (types != null) && !(Array.isArray(types) && types.length && types.every(isValidDamageType)) ) fail("types", "reduceDamage's types is a list of damage types.");
  if ( (all != null) && (typeof all !== "boolean") ) fail("all", "reduceDamage's all is true or false.");
  if ( (every != null) && ((typeof every !== "boolean") || (every && !all)) ) fail("every", "reduceDamage's every is true or false, beside all: true.");
  if ( (all === true) && ((dice != null) || (bonus != null)) ) fail("all", "reduceDamage takes all of the damage or an amount of it (dice, bonus), not both.");
  if ( (afterResistance != null) && ((typeof afterResistance !== "boolean") || (afterResistance && all)) ) {
    fail("afterResistance", "reduceDamage's afterResistance is true or false, beside an amount (dice).");
  }
  if ( isPlainObject(reduceDamage) && !all && (dice == null) ) fail("dice", "reduceDamage needs the dice it takes off, or all: true.");
}

/**
 * A rider's numbers: `multiply` on each amount it rolls (above 0, or a value expression), `leaveAt` (Hit Points, from 1),
 * `reducePush` (feet), a redirect's `share` (above 0, below 1) and `damageType`, and `critical` (true or false).
 */
function validateRiderNumbers(definition, errors) {
  const {rider} = definition;
  const fail = (key, reason) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_DEFINITION, `rider.${key}`, reason));
  const number = (value, key, ok, reason) => {
    if ( value == null ) return;
    if ( isPlainObject(value) ) return validateValueExpressionShape(value, `rider.${key}`, errors);
    const token = (typeof value === "string") ? /^\{\{([\w-]+)\}\}$/u.exec(value)?.[1] : null;
    if ( !(token ? boundTokens(definition).has(token) : ok(value)) ) fail(key, reason);
  };
  for ( const key of ["attackPenalty", "reduceDamage", "damagePenalty", "missChance"] ) {
    number(rider[key]?.multiply, `${key}.multiply`, value => Number.isFinite(value) && (value > 0), "multiply is a number above 0 or a value expression.");
  }
  number(rider.leaveAt, "leaveAt", value => Number.isInteger(value) && (value >= 1), "leaveAt is a whole number of Hit Points from 1, or a value expression.");
  number(rider.reducePush, "reducePush", value => Number.isFinite(Number(value)), "reducePush is a number of feet or a value expression.");
  if ( (rider.critical != null) && (typeof rider.critical !== "boolean") ) fail("critical", "critical is true or false.");
  const {share, damageType} = rider.redirectDamage ?? {};
  if ( (share != null) && !(Number.isFinite(share) && (share > 0) && (share < 1)) ) fail("redirectDamage.share", "share is the part of the damage that moves, above 0 and below 1.");
  if ( (damageType != null) && !isValidDamageType(damageType) ) fail("redirectDamage.damageType", "damageType is a damage type.");
}

/**
 * A reaction rider's healing (`rider.healing`): entries in the healing contract, each healing the user of the Action it
 * rides (`appliesTo: "source"`), never that Action's targets.
 * shortcut: no pick (`appliesTo.from`), as an Action asks one pick ("healing-choice") and its own entry may ask it; upgrade
 * with a prompt id per entry. No heal for the reactor when it is not that user; upgrade with the reactor's snapshot.
 */
function validateRiderHealing(entries, errors) {
  if ( !Array.isArray(entries) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_HEALING, "rider.healing", "A rider's healing is a list of healing entries."));
    return;
  }
  const components = entries.map(normalizeHealingDefinition);
  validateHealing(components, errors, "rider.healing");
  components.forEach((component, index) => {
    if ( component.appliesTo !== "source" ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_HEALING, `rider.healing.${index}.appliesTo`,
      "A rider's healing heals the user of the Action it rides (appliesTo \"source\")."));
  });
}

function validateHealing(components, errors, prefix="healing") {
  components.forEach((component, index) => {
    const path = `${prefix}.${index}`;
    if ( !component.healingType ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_HEALING, `${path}.healingType`, "Healing component requires a healing type."));
    }
    if ( component.expression == null ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_HEALING, `${path}.expression`, "Healing component requires a ValueExpression."));
    }
    validateValueExpressionShape(component.expression, `${path}.expression`, errors);
    const fail = (key, message) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_HEALING, `${path}.${key}`, message));
    const own = component.appliesTo;
    if ( (own != null) && (own !== "source") && !["target", "area"].includes(own?.from) ) {
      fail("appliesTo", "A healing component's appliesTo is \"source\" or {from: \"target\" | \"area\"}.");
    }
    if ( (own?.from === "target") && !(Number(own.range) > 0) ) fail("appliesTo.range", "Healing from: \"target\" needs a range in feet.");
    if ( (own?.includeSelf != null) && (typeof own.includeSelf !== "boolean") ) fail("appliesTo.includeSelf", "includeSelf is true or false.");
    const counted = component.amount?.damage;
    // Only own healing works out the damage dealt (the pipeline's ownHealing), and it reads no cap.
    if ( (component.amount != null) && (!own || Object.keys(component.amount).some(key => key !== "damage")
      || ((counted !== "all") && !(Array.isArray(counted) && counted.length && counted.every(isValidDamageType)))) ) {
      fail("amount", "A healing amount is {damage: \"all\"} or {damage: [<damage types>]}, beside an appliesTo.");
    }
    if ( (component.saveOutcomePolicy != null) && (!own || !["failure", "success"].includes(component.saveOutcomePolicy)) ) {
      fail("saveOutcomePolicy", "A healing saveOutcomePolicy is \"failure\" or \"success\", beside an appliesTo.");
    }
    // Divided among its targets, so never one creature's own healing.
    if ( (component.divided != null) && ((typeof component.divided !== "boolean") || own) ) {
      fail("divided", "A healing component's divided is true or false, and never beside an appliesTo.");
    }
    // At most this for each creature its divided total heals (Preserve Life's half Hit Point maximum).
    if ( (component.cap != null) && (component.divided !== true) ) fail("cap", "A healing cap is only beside divided: true.");
    validateValueExpressionShape(component.cap, `${path}.cap`, errors);
  });
  // shortcut: one pick ("healing-choice") per Action; upgrade with a prompt id per entry when one Action needs two.
  if ( components.filter(component => component.appliesTo?.from).length > 1 ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_HEALING, prefix, "Only one healing component may pick its creature (appliesTo.from)."));
  }
}

function validateEffects(effects, errors, {conditionDefinitions=null, effectDefinitions=null, prefix="effects"}={}) {
  effects.forEach((effect, index) => {
    const path = `${prefix}.${index}`;
    // Its rules are written over as it runs (onEffectUpdated): a condition's own would be lost.
    if ( (effect.metadata?.affliction != null) && (effect.type !== "effect") ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.metadata.affliction`, "An affliction is written on a custom effect; a condition it gives is its onset's or a stage's."));
    }
    validateHoldMetadata(effect.metadata, `${path}.metadata`, errors, {conditionDefinitions, effectDefinitions});
    if ( (effect.maxSize != null) && !CREATURE_SIZE_ORDER.includes(effect.maxSize) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.maxSize`, `Unknown creature size: ${effect.maxSize}`));
    }
    if ( (effect.repeatSave != null) && !REPEAT_SAVE_TIMINGS.includes(effect.repeatSave) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.repeatSave`,
        `An effect's save is repeated at: ${REPEAT_SAVE_TIMINGS.join(", ")}.`));
    }
    // Its own repeated save's DC (repeatSaveMetadata): a number, or `{valueExpression}` worked out as it lands.
    const ownDC = effect.metadata?.repeatSave?.dc;
    if ( (ownDC != null) && !Number.isFinite(ownDC) && !(isPlainObject(ownDC) && (ownDC.valueExpression != null)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.metadata.repeatSave.dc`,
        "A repeated save's dc is a number or {valueExpression}."));
    }
    if ( isPlainObject(ownDC) ) validateValueExpressionShape(ownDC.valueExpression, `${path}.metadata.repeatSave.dc.valueExpression`, errors);
    // Its repeated save's tally (the dispatcher's tallyRepeatSave): `successes` end it (1 when unsaid), `failures` end it
    // too, giving `failed` (effect rows its creature gets: Prismatic Spray's Indigo Petrified) or, without it, leaving its
    // effects with no more saves (Contagion). `persists: true`: no save ends it, and each failure gives `failed`.
    const counted = effect.metadata?.repeatSave;
    // The predicate it is repeated only while (repeatSaveGroups: `sourceOutOfSight`, `giverDistance`).
    if ( counted?.when != null ) validatePredicate(counted.when, `${path}.metadata.repeatSave.when`, errors);
    if ( ![undefined, "others", "giver"].includes(counted?.damageFrom) ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.metadata.repeatSave.damageFrom`,
      "A repeated save's damageFrom is others or giver."));
    for ( const key of ["successes", "failures"] ) {
      if ( (counted?.[key] != null) && !(Number.isInteger(counted[key]) && (counted[key] >= 1)) ) {
        errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.metadata.repeatSave.${key}`,
          "A repeated save's count is a whole number of at least 1."));
      }
    }
    if ( counted?.failed != null ) {
      if ( !Array.isArray(counted.failed) || !(counted.failures || (counted.persists === true)) ) {
        errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.metadata.repeatSave.failed`,
          "A repeated save's failed is a list of effects, beside its failures or persists."));
      } else validateEffects(counted.failed, errors, {conditionDefinitions, effectDefinitions, prefix: `${path}.metadata.repeatSave.failed`});
    }
    // The domains whose Long Rest countdowns (restsLeft) it holds while it lasts (a Mummy's curse: Actor#rest).
    const holds = effect.metadata?.holdsRests;
    if ( (holds != null) && !(Array.isArray(holds) && holds.length && holds.every(domain => typeof domain === "string" && domain)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.metadata.holdsRests`, "holdsRests is a list of domains."));
    }
    // The effect that owes its levels (owed-levels.mjs).
    const owedTo = effect.metadata?.owedTo;
    if ( (owedTo != null) && !((typeof owedTo === "string") && owedTo && effect.conditionId
      && (!conditionDefinitions || (conditionDefinitions[effect.conditionId]?.stacking === true))
      && !((effect.levels ?? 1) < 1)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.metadata.owedTo`, "owedTo is the slug or condition id of an effect, on a row that gives levels of a condition."));
    }
    validateEndsWhen(effect.metadata?.endsWhen, `${path}.metadata.endsWhen`, errors);
    // The damage a failed repeat of its save deals (Phantasmal Killer): only beside a save repeated at a turn boundary (one
    // its damage repeated would repeat on that damage again).
    if ( effect.repeatDamage?.length ) {
      if ( !effect.repeatSave ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.repeatDamage`,
        "An effect's repeatDamage needs repeatSave."));
      validateDamage(effect.repeatDamage, errors, `${path}.repeatDamage`);
    }
    // Committed only while its Action's damage drops its creature to 0 (a mutation plan's whenDropped): an item row has none.
    if ( (effect.whenDropped != null) && ((effect.whenDropped !== true) || (effect.type === "item")) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.whenDropped`, "whenDropped is true, on a condition or custom effect."));
    }
    if ( (effect.whenHealed != null) && (effect.whenHealed !== true) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.whenHealed`, "whenHealed is true."));
    }
    // Each judges the creature its Action reached: its user is never dropped or healed by it. A predicate may sit on its
    // user's row, read on that user (the runtime adds it to the target Actors).
    for ( const key of ["whenDropped", "whenHealed"] ) {
      if ( (effect.appliesTo === "source") && (effect[key] != null) ) {
        errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.${key}`, `An effect on its Action's user has no ${key}.`));
      }
    }
    if ( effect.type === "effect" ) return validateCustomEffect(effect, path, errors);
    if ( effect.type === "item" ) return validateItemRow(effect, path, errors);
    if ( effect.type === "condition" ) {
      if ( !effect.conditionId ) {
        errors.push(error(ACTION_DEFINITION_CODES.MISSING_EFFECT_REFERENCE, `${path}.conditionId`, "Condition effect requires a condition id."));
      } else if ( conditionDefinitions && !hasDefinitionKey(conditionDefinitions, effect.conditionId) ) {
        errors.push(error(ACTION_DEFINITION_CODES.MISSING_EFFECT_REFERENCE, `${path}.conditionId`, `Unknown condition effect: ${effect.conditionId}`));
      }
      return;
    }
    // An effect by reference is not applied when an Action runs, so it is refused rather than silently dropped.
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.type`,
      `Effects are a condition, a custom effect or an item row; "${effect.type}" is not supported.`));
  });
}

/**
 * An item row: a known `item` and `outcome`; `granting` only on its user (`appliesTo: "source"`) but for `give`, which hands
 * it to the creature reached, and only `granting` is
 * destroyed, so no Action deletes another creature's equipment outright (wear ends it only at its stated limit). Nothing
 * lasts, so no duration or concentration. `wear` is on a held row that wears, and names at least one kind, each limit a
 * whole number: `armor` the AC its armor is gone at, `weapon` the penalty its weapon is gone at; `struck: true` beside
 * `weapon` alone wears the weapon its Trigger's attack was made with. A `recharge` row (granting
 * only) has `amount: {formula}` and only it does; `keepAttack: true` is on a `nonmagical` row only, `stage` on a `stage` row.
 */
function validateItemRow(effect, path, errors) {
  const fail = (key, message) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.${key}`, message));
  if ( !ITEM_ROW_ITEMS.includes(effect.item) ) fail("item", `An item row's item is one of: ${ITEM_ROW_ITEMS.join(", ")}.`);
  if ( !ITEM_ROW_OUTCOMES.includes(effect.outcome) ) fail("outcome", `An item row's outcome is one of: ${ITEM_ROW_OUTCOMES.join(", ")}.`);
  const handed = ["take", "give"].includes(effect.outcome);
  if ( (effect.item === "granting") && !handed && (effect.appliesTo !== "source") ) fail("appliesTo", "A granting item row applies to its source.");
  if ( handed && (effect.appliesTo === "source") ) fail("appliesTo", "An item is taken from or given to a creature the Action reaches, not its source.");
  if ( handed && (effect.item !== ((effect.outcome === "take") ? "held" : "granting")) ) fail("item", "What a creature holds (held) is taken, the granting Item is given.");
  if ( ["destroy", "recharge", "nonmagical", "stage"].includes(effect.outcome) && (effect.item === "held") ) {
    fail("item", "Only the granting Item is destroyed, recharged, made nonmagical or moved to another stage.");
  }
  if ( (effect.outcome === "recharge") !== (effect.amount !== undefined) ) fail("amount", "amount is on an item row whose outcome is recharge, and only there.");
  else if ( (effect.amount !== undefined) && (!isPlainObject(effect.amount) || !simpleFormulaBounds(effect.amount.formula)
    || (Object.keys(effect.amount).length !== 1)) ) fail("amount", "A recharge's amount is {formula}: dice and whole numbers (1d8 + 2).");
  if ( (effect.keepAttack !== undefined) && ((effect.keepAttack !== true) || (effect.outcome !== "nonmagical")) ) {
    fail("keepAttack", "keepAttack is true, on an item row whose outcome is nonmagical.");
  }
  if ( (effect.outcome === "stage") ? !isStageChange(effect.stage) : (effect.stage !== undefined) ) {
    fail("stage", "stage is {change: a whole number, not 0} or {set: a stage from 1}, on an item row whose outcome is stage, and only there.");
  }
  if ( effect.duration || effect.concentration ) fail("duration", "An item row has no duration or concentration.");
  if ( (effect.withPool !== undefined) && ((effect.withPool !== true) || (effect.item !== "granting") || (effect.outcome !== "destroy")) ) {
    fail("withPool", "withPool is true, on a granting item row that destroys.");
  }
  const {wear} = effect;
  const {struck, ...kinds} = isPlainObject(wear) ? wear : {};
  const limits = Object.entries(kinds);
  if ( (effect.outcome === "wear") !== (wear !== undefined) ) fail("wear", "wear is on an item row whose outcome is wear, and only there.");
  else if ( (wear !== undefined) && ((effect.item !== "held") || !limits.length
    || limits.some(([kind, limit]) => !["armor", "weapon"].includes(kind) || !Number.isInteger(limit) || (limit < 1))
    || ((struck !== undefined) && ((struck !== true) || !kinds.weapon || kinds.armor))) ) {
    fail("wear", "wear is on a held row: {armor?, weapon?}, at least one, each a whole number of 1 or more; struck is true, beside weapon alone.");
  }
}

/**
 * A hold's own keys in an effect row's metadata (action-definitions.md "Escape"), each optional:
 * - `escapeDC`: a number, `{valueExpression}` (worked out as it lands), "save" (its Action's own DC), or "none", an escape that takes the Action and no check;
 * - `escapeSkills`: the skills an escape may roll, or abilities, each a plain ability check;
 * - `escapeByOthers`: true, another creature may free it too, or "only", its own creature may not;
 * - `escapeAdds: {escape?, free?, slip?}`, what an attempt at it adds, each `{effects?: [effect rows], sourceDamage?: [damage]}`,
 *   validated as an Action's own rows and damage, as the built Escape, Free or Slip carries them;
 * - `escapeMove: {feet, sourceDead?}`, the hold left by spending that much movement (Slip), with `sourceDead: true` only
 *   once its giver is dead (a swallower's corpse);
 * - `slipHolds: {feet, conditions}`, the bearer's own power to leave a hold of those conditions by spending that much
 *   movement (Slip; Wormlike Movement);
 * - `silencesSeal: true`, on an object: its lock's magical seal is silent while this lasts (foundry-v14-locks);
 * - `carriesGiver: true`, the creature that gave it is attached to the bearer and moves with it (foundry-v14-carry);
 * - `bond: true`, the effect ties its creature and the one that gave it together while it lasts (related-creatures `bonded`);
 * - `escapeItem: "destroy"`, the Item it came from destroyed when it is escaped (Iron Bands);
 * - `affliction`, a disease, contagion or curse that runs for days (helpers/contagions.mjs);
 * - `holder: {name?, ac, hp, img?, ruleElements?}`, a body that holds it (wave E A17 makes it a Token): a wall section's
 *   keys without `size`.
 */
function validateHoldMetadata(metadata, path, errors, options) {
  const fail = (key, message) => errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.${key}`, message));
  const dc = metadata?.escapeDC;
  if ( isPlainObject(dc) && dc.valueExpression ) validateValueExpressionShape(dc.valueExpression, `${path}.escapeDC.valueExpression`, errors);
  else if ( (dc != null) && !Number.isFinite(dc) && !((typeof dc === "string") && (["save", "none"].includes(dc) || dc.includes("{{"))) ) {
    fail("escapeDC", "An escape DC is a number, {valueExpression}, \"save\" (its Action's DC) or \"none\" (no check).");
  }
  const skills = metadata?.escapeSkills;
  if ( (skills != null) && !(Array.isArray(skills) && skills.every(id => Object.hasOwn(WILDPATH.SKILLS, id) || Object.hasOwn(WILDPATH.ABILITIES, id))) ) {
    fail("escapeSkills", "escapeSkills is a list of skill ids, or ability ids for a plain ability check.");
  }
  const skillDCs = metadata?.escapeSkillDCs;
  if ( (skillDCs != null) && !(isPlainObject(skillDCs) && Object.entries(skillDCs).every(([id, value]) => (skills ?? []).includes(id) && Number.isFinite(value))) ) {
    fail("escapeSkillDCs", "escapeSkillDCs gives some of escapeSkills an escape DC of their own, a number each.");
  }
  if ( (metadata?.escapeByOthers != null) && ![true, false, "only"].includes(metadata.escapeByOthers) ) {
    fail("escapeByOthers", "escapeByOthers is true, false or \"only\".");
  }
  const adds = metadata?.escapeAdds;
  if ( adds != null ) {
    if ( !isPlainObject(adds) || Object.keys(adds).some(key => !["escape", "free", "slip"].includes(key)) ) {
      fail("escapeAdds", "What an escape adds is {escape?, free?, slip?}.");
    } else for ( const [key, add] of Object.entries(adds) ) {
      if ( !isPlainObject(add) || Object.keys(add).some(part => !["effects", "sourceDamage"].includes(part))
        || [add.effects, add.sourceDamage].some(list => (list != null) && !Array.isArray(list)) ) {
        fail(`escapeAdds.${key}`, "What an attempt adds is {effects?: [effect rows], sourceDamage?: [damage]}.");
        continue;
      }
      const rows = (add.effects ?? []).map(normalizeEffectApplicationDefinition);
      validateEffects(rows, errors, {...options, prefix: `${path}.escapeAdds.${key}.effects`});
      // A top-level row's predicate is checked by validatePredicateCandidates, which these rows join only once built.
      rows.forEach((row, index) => validatePredicate(row.predicate, `${path}.escapeAdds.${key}.effects.${index}.predicate`, errors));
      validateDamage((add.sourceDamage ?? []).map(normalizeDamageDefinition), errors, `${path}.escapeAdds.${key}.sourceDamage`);
    }
  }
  const move = metadata?.escapeMove;
  if ( (move != null) && (!isPlainObject(move) || !((typeof move.feet === "number") && (move.feet > 0) && Number.isFinite(move.feet))
    || Object.keys(move).some(key => !["feet", "sourceDead"].includes(key)) || ((move.sourceDead != null) && (typeof move.sourceDead !== "boolean"))) ) {
    fail("escapeMove", "A hold left by moving is {feet: a positive number, sourceDead?: true or false}.");
  }
  const slip = metadata?.slipHolds;
  if ( (slip != null) && (!isPlainObject(slip) || !((typeof slip.feet === "number") && (slip.feet > 0) && Number.isFinite(slip.feet))
    || !Array.isArray(slip.conditions) || !slip.conditions.length || slip.conditions.some(id => (typeof id !== "string") || !id)
    || Object.keys(slip).some(key => !["feet", "conditions"].includes(key))) ) {
    fail("slipHolds", "A power to slip a hold by moving is {feet: a positive number, conditions: [condition ids]}.");
  }
  if ( (metadata?.silencesSeal != null) && (typeof metadata.silencesSeal !== "boolean") ) {
    fail("silencesSeal", "silencesSeal is true or false: whether a lock's magical seal is silent while the effect lasts.");
  }
  if ( (metadata?.carriesGiver != null) && (typeof metadata.carriesGiver !== "boolean") ) {
    fail("carriesGiver", "carriesGiver is true or false: whether the creature that gave the hold moves with its bearer.");
  }
  if ( (metadata?.bond != null) && (typeof metadata.bond !== "boolean") ) {
    fail("bond", "bond is true or false: whether the effect ties its creature and the one that gave it together.");
  }
  if ( (metadata?.escapeItem != null) && (metadata.escapeItem !== "destroy") ) {
    fail("escapeItem", "What an escape does to the Item a hold came from is \"destroy\".");
  }
  if ( metadata?.affliction != null ) {
    const faults = afflictionErrors(metadata.affliction, (rules, at) => validateRuleElementList(rules, `${path}.affliction.${at}`, errors));
    for ( const [at, message] of faults ) fail(`affliction${at ? `.${at}` : ""}`, message);
  }
  const holder = metadata?.holder;
  if ( holder == null ) return;
  // shortcut: repeats validateAreaPersistence's `sections` check (lane A's) without `size`; share one helper once both lanes land.
  if ( !isPlainObject(holder) || [holder.ac, holder.hp].some(value => !(Number.isInteger(value) && (value > 0)))
    || ((holder.name != null) && (typeof holder.name !== "string"))
    || ((holder.ruleElements != null) && !Array.isArray(holder.ruleElements))
    || ((holder.img != null) && !((typeof holder.img === "string") && IMAGE_PATH.test(holder.img))) ) {
    fail("holder", "A hold's holder is {name?: text, ac and hp: positive whole numbers, ruleElements?: [...], img?: an image path}.");
  } else if ( holder.ruleElements ) validateRuleElementList(holder.ruleElements, `${path}.holder.ruleElements`, errors);
}

/** Rule elements the engine knows, each valid (a custom effect's, a wall section's, a copy summon's), each reported at `<path>.<index>`. */
function validateRuleElementList(ruleElements, path, errors) {
  ruleElements.forEach((ruleElement, index) => {
    const validation = validateRuleElementDefinition(ruleElement, {index});
    if ( !validation.ok ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT, `${path}.${index}`, validation.reason ?? validation.code));
    } else if ( !DEFAULT_RULE_ELEMENT_REGISTRY.has(validation.ruleElement.type) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT, `${path}.${index}`, `Unknown RuleElement type: ${ruleElement.type}`));
    }
  });
}

/** A custom effect (a buff or debuff with its own rules): a name, rules the engine knows, and a V14 duration. */
function validateCustomEffect(effect, path, errors) {
  if ( !effect.name ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.name`, "A custom effect needs a name."));
  if ( effect.slug && Object.hasOwn(WILDPATH.CONDITIONS, effect.slug) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.slug`, `"${effect.slug}" is a built-in condition.`));
  }
  // A built-in condition is its own effect, with its own rules, so it is not one of these.
  if ( (effect.statuses != null) && (!Array.isArray(effect.statuses)
    || effect.statuses.some(status => !status || (typeof status !== "string") || Object.hasOwn(WILDPATH.CONDITIONS, status))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.statuses`, "A custom effect's statuses are its own status ids, not conditions."));
  }
  validateRuleElementList(effect.ruleElements ?? [], `${path}.ruleElements`, errors);
  validateEndsWhen(effect.endsWhen, `${path}.endsWhen`, errors);
  if ( effect.amount ) validateEffectAmount(effect.amount, `${path}.amount`, errors);
  // The normalizer keeps only `true`.
  if ( effect.temporaryHealthVanishes && (effect.amount?.temporaryHealth !== true) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.temporaryHealthVanishes`,
      "temporaryHealthVanishes needs amount: {temporaryHealth: true} (the pool it gave)."));
  }
  if ( (effect.storedCast != null) && !validStoredCast(effect.storedCast) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.storedCast`,
      "A stored cast is {action, level}: an Action Item id, and a level from 0 to 9 (either may be a {{choice}} token)."));
  }
  if ( effect.grantedActions != null ) validateGrantedActions(effect.grantedActions, `${path}.grantedActions`, errors);
  const duration = effect.duration;
  if ( duration && duration.units && !CUSTOM_EFFECT_DURATION_UNITS.includes(duration.units) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.duration.units`, `Unknown duration unit: ${duration.units}`));
  }
  if ( duration && duration.expiry && !CUSTOM_EFFECT_EXPIRY_EVENTS.includes(duration.expiry) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${path}.duration.expiry`, `Unknown duration expiry: ${duration.expiry}`));
  }
}

/**
 * A custom effect's `grantedActions`: Item data as a Spell Scroll carries (`{name, type?: "action", img?, system:
 * {definition, ruleElements?}}`). Only their shape is checked here: a definition may still hold its cast's
 * `{{choice}}` tokens (a `{{damage-type-1}}` damage type), so each is checked whole once bound, as it becomes its
 * creature's Item (effectGrantedItems).
 */
function validateGrantedActions(grantedActions, path, errors) {
  if ( !Array.isArray(grantedActions) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, path, "grantedActions is a list of Action Item data."));
    return;
  }
  grantedActions.forEach((entry, index) => {
    const at = `${path}.${index}`;
    if ( !isPlainObject(entry) || (typeof entry.name !== "string") || !entry.name.trim() ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${at}.name`, "A granted Action needs a name."));
      return;
    }
    if ( (entry.type != null) && (entry.type !== "action") ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${at}.type`, "A granted Action's type is \"action\"."));
    }
    if ( !isPlainObject(entry.system?.definition) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${at}.system.definition`, "A granted Action needs its definition."));
    }
    const rules = entry.system?.ruleElements;
    if ( (rules != null) && !Array.isArray(rules) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${at}.system.ruleElements`, "A granted Action's RuleElements are a list."));
    } else if ( rules ) validateRuleElementList(rules, `${at}.system.ruleElements`, errors);
  });
}

/**
 * An effect's endings (a custom effect's `endsWhen`, any row's `metadata.endsWhen`): a string on EFFECT_ENDS_WHEN, a
 * `{when, actions?}` object, or a list of them; `actions` (a predicate on the acting Action's tags) only on an
 * ACTION_ENDINGS value; `status` (required) only on `statusEnds`; `of` on it and on `incapacitated`; `feet` (0 or more) and `willing` (a boolean)
 * only on `moves`; `feet` (above 0, required) on `sourceFar` and `turnEndFar`; `where` (a predicate) required on `place`, optional on `incapacitated`. An object's other keys are refused until an ending reads them.
 */
function validateEndsWhen(endsWhen, path, errors) {
  if ( endsWhen == null ) return;
  const list = Array.isArray(endsWhen);
  (list ? endsWhen : [endsWhen]).forEach((ending, index) => {
    const at = list ? `${path}.${index}` : path;
    const when = isPlainObject(ending) ? ending.when : ending;
    const keys = isPlainObject(ending) ? Object.keys(ending) : [];
    const filtered = keys.includes("actions") && ACTION_ENDINGS.includes(when);
    const watched = when === "statusEnds";
    const moves = when === "moves";
    const far = ["sourceFar", "turnEndFar"].includes(when);
    const place = when === "place";
    const incapacitated = when === "incapacitated";
    if ( !(EFFECT_ENDS_WHEN.includes(when) && keys.every(key => (key === "when") || ((key === "actions") && filtered)
      || (["status", "of"].includes(key) && (watched || incapacitated)) || (["feet", "willing"].includes(key) && moves)
      || ((key === "early") && watched) || ((key === "feet") && far) || ((key === "where") && (place || incapacitated)))) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, at,
        `An effect ends early only when: ${EFFECT_ENDS_WHEN.join(", ")} (a string, {when, actions?}, or a list of them; actions only on ${ACTION_ENDINGS.join(", ")}; status and of on statusEnds and incapacitated; early on statusEnds; feet and willing only on moves; feet on sourceFar and turnEndFar; where on place and incapacitated).`));
      return;
    }
    if ( moves && !(((ending?.feet === undefined) || (Number.isFinite(ending.feet) && (ending.feet >= 0)))
      && [undefined, true, false].includes(ending?.willing)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, at, "moves is {when: \"moves\", feet?: a number of 0 or more, willing?: a boolean}."));
      return;
    }
    if ( incapacitated && (![undefined, "self", "source"].includes(ending?.of)
      || ((ending?.status !== undefined) && !([ending.status].flat().length && [ending.status].flat().every(status => status && (typeof status === "string"))))) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, at, "incapacitated is {when: \"incapacitated\", of?: \"self\" | \"source\", status?: a condition id or a list of them, where?: a predicate on its creature}."));
      return;
    }
    if ( incapacitated && (ending?.where !== undefined) ) {
      if ( isPlainObject(ending.where) ) validatePredicate(ending.where, `${at}.where`, errors);
      else errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, `${at}.where`, "An incapacitated ending's where is a predicate on its creature."));
      return;
    }
    if ( far && !(Number.isFinite(ending.feet) && (ending.feet > 0)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, at, `${when} is {when: "${when}", feet: a number above 0}.`));
      return;
    }
    if ( place ) {
      if ( isPlainObject(ending.where) ) validatePredicate(ending.where, `${at}.where`, errors);
      else errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, at, "place is {when: \"place\", where: a predicate on inSunlight, inBrightLight or environment.<tag>}."));
      return;
    }
    const statuses = [ending?.status ?? []].flat();
    if ( watched && !(statuses.length && statuses.every(status => status && (typeof status === "string"))
      && [undefined, "self", "source"].includes(ending.of) && [undefined, true].includes(ending.early)) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, at,
        "statusEnds is {when: \"statusEnds\", status: a status id or a list of them, of?: \"self\" | \"source\", early?: true}."));
      return;
    }
    if ( filtered && !isPlainObject(ending.actions) ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_PREDICATE, `${at}.actions`, "An ending's actions is a predicate on the acting Action's tags."));
    } else if ( filtered ) validatePredicate(ending.actions, `${at}.actions`, errors);
  });
}

/** A stored cast's `{action, level}`, written with a choice's `{{token}}` or as bound (an Item id, a whole level 0-9). */
function validStoredCast(stored) {
  const token = value => (typeof value === "string") && /^\{\{[^{}]+\}\}$/.test(value);
  return isPlainObject(stored) && (typeof stored.action === "string") && (stored.action.trim() !== "")
    && (token(stored.level) || (Number.isInteger(stored.level) && (stored.level >= 0) && (stored.level <= 9)));
}

/**
 * An effect's amount, worked out for each creature as it lands: the damage its Action dealt it (`damage`: "all", or the
 * damage types counted), dice its Action's user rolls (`formula`), the Temporary Hit Points its Action gave it
 * (`temporaryHealth: true`), or a ValueExpression over its Action's user (`expression`, the same for every creature); at
 * most `cap` (a ValueExpression over that creature; not with `expression`).
 */
function validateEffectAmount(amount, path, errors) {
  const fail = message => errors.push(error(ACTION_DEFINITION_CODES.INVALID_EFFECT, path, message));
  if ( [amount.damage, amount.formula, amount.temporaryHealth, amount.expression].filter(value => value != null).length !== 1 ) {
    return fail("An effect's amount is one of its damage taken, a formula, an expression or the Temporary Hit Points given.");
  }
  if ( amount.expression && amount.cap ) return fail("An effect's amount expression takes no cap: use a min in it.");
  validateValueExpressionShape(amount.expression, `${path}.expression`, errors);
  if ( (amount.temporaryHealth != null) && (amount.temporaryHealth !== true) ) return fail("An effect's temporaryHealth amount is true.");
  if ( (amount.damage != null) && (amount.damage !== "all")
    && !(Array.isArray(amount.damage) && amount.damage.length && amount.damage.every(type => typeof type === "string")) ) {
    return fail("An effect's damage amount is \"all\" or a list of damage types.");
  }
  if ( (amount.formula != null) && !simpleFormulaBounds(amount.formula) ) return fail("An effect's amount formula is dice and whole numbers (3d6).");
  validateValueExpressionShape(amount.cap, `${path}.cap`, errors);
}

function validateRuleElements(ruleElements, errors) {
  ruleElements.forEach((ruleElement, index) => {
    const validation = validateRuleElementDefinition(ruleElement, {
      source: null,
      index
    });
    if ( !validation.ok ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT, `ruleElements.${index}`, validation.reason ?? validation.code));
    } else if ( validation.code !== RULE_ELEMENT_CODES.OK ) {
      errors.push(error(ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT, `ruleElements.${index}`, validation.reason ?? validation.code));
    }
  });
}

function validateValueExpressionShape(expression, path, errors) {
  if ( expression == null ) return;
  const result = validateExpressionShape(expression);
  if ( !result.ok ) errors.push(error(ACTION_DEFINITION_CODES.INVALID_VALUE_EXPRESSION, path, result.reason));
}

function validateExpressionShape(expression) {
  if ( typeof expression === "number" ) {
    return Number.isFinite(expression)
      ? {ok: true}
      : {ok: false, reason: "ValueExpression number must be finite."};
  }
  if ( !isPlainObject(expression) ) return {ok: false, reason: "ValueExpression must be a number or structured object."};

  switch ( expression.type ) {
    case "constant":
      return Number.isFinite(Number(expression.value))
        ? {ok: true}
        : {ok: false, reason: "Constant ValueExpression must be numeric."};
    case "context":
      return stringOrNull(expression.path)
        ? {ok: true}
        : {ok: false, reason: "Context ValueExpression requires a path."};
    case "ability-score":
    case "abilityScore":
    case "ability-modifier":
    case "abilityModifier":
      return stringOrNull(expression.ability ?? expression.key ?? expression.slug)
        ? {ok: true}
        : {ok: false, reason: "Ability ValueExpression requires an ability key."};
    case "proficiency-bonus":
    case "proficiencyBonus":
    case "controller-proficiency-bonus":
    case "party-size":
    case "creature-size":
    case "item-stage":
    case "character-level":
    case "characterLevel":
    case "spellcasting-modifier":
    case "spellcastingModifier":
      return {ok: true};
    case "class-level":
    case "classLevel":
      return {ok: true};
    case "item-count": {
      const {ok, reason} = evaluateValueExpression(expression, {});
      return ok ? {ok} : {ok, reason};
    }
    case "creature-count": {
      const {code, reason} = evaluateValueExpression(expression, {});
      return (code === VALUE_EXPRESSION_CODES.INVALID_EXPRESSION) ? {ok: false, reason} : {ok: true};
    }
    case "resource-current":
    case "resourceCurrent":
    case "resource-max":
    case "resourceMax":
      return stringOrNull(expression.resource ?? expression.resourceId ?? expression.id ?? expression.key)
        ? {ok: true}
        : {ok: false, reason: "Resource ValueExpression requires a resource id."};
    case "add":
    case "multiply":
    case "min":
    case "max":
      return validateExpressionTerms(expression.terms ?? []);
    case "subtract":
      return Array.isArray(expression.terms)
        ? validateExpressionTerms(expression.terms)
        : validateExpressionTerms([expression.left ?? expression.value ?? 0, expression.right ?? expression.minus ?? 0]);
    case "divide":
      return validateExpressionTerms([expression.numerator ?? expression.left, expression.denominator ?? expression.right]);
    case "floor":
    case "ceil":
      return validateExpressionShape(expression.value);
    case "dice":
      return validateDiceExpressionShape(expression);
    case "related":
      return RELATED_CREATURES.includes(expression.creature) ? validateExpressionShape(expression.value)
        : {ok: false, reason: `Related ValueExpression requires a creature (${RELATED_CREATURES.join(", ")}).`};
    case "table": {
      const rows = Object.entries(isPlainObject(expression.rows) ? expression.rows : {});
      if ( !rows.length || rows.some(([threshold]) => !Number.isFinite(Number(threshold))) ) {
        return {ok: false, reason: "Table ValueExpression requires rows keyed by numeric thresholds."};
      }
      for ( const nested of [expression.key, ...rows.map(([, value]) => value), expression.default] ) {
        if ( nested === undefined ) continue;
        const result = validateExpressionShape(nested);
        if ( !result.ok ) return result;
      }
      return expression.key == null ? {ok: false, reason: "Table ValueExpression requires a key."} : {ok: true};
    }
    default:
      return {ok: false, reason: `Unknown ValueExpression type: ${expression.type}`};
  }
}

function validateExpressionTerms(terms) {
  if ( !Array.isArray(terms) ) return {ok: false, reason: "ValueExpression terms must be an array."};
  for ( const term of terms ) {
    const result = validateExpressionShape(term);
    if ( !result.ok ) return result;
  }
  return {ok: true};
}

function validateDiceExpressionShape(expression) {
  // A count worked out when rolled (Divine Spark's dice by Cleric level, a summon's by cast level) is an expression.
  const counted = expression.number ?? expression.count;
  if ( counted && (typeof counted === "object") ) {
    const shape = validateExpressionShape(counted);
    if ( !shape.ok ) return shape;
  }
  const number = (counted && (typeof counted === "object")) ? 1 : finiteNumber(counted ?? 1);
  const faces = finiteNumber(expression.faces ?? expression.sides);
  if ( number == null || faces == null || number < 0 || faces <= 0 ) {
    return {ok: false, reason: "Dice ValueExpression requires non-negative dice count and positive faces."};
  }
  // `reroll`: a die showing that number or lower is rolled once more (rolls.mjs diceRerollModifiers); one every face would
  // reroll is meaningless.
  if ( (expression.reroll != null) && !(Number.isInteger(expression.reroll) && (expression.reroll >= 1) && (expression.reroll < faces)) ) {
    return {ok: false, reason: "Dice ValueExpression reroll must be a whole number from 1 to one less than its faces."};
  }
  return validateExpressionShape(expression.bonus ?? 0);
}

function normalizeOriginDefinition(origin) {
  if ( !origin ) return {type: ACTION_ORIGIN_TYPES.SELF};
  if ( typeof origin === "string" ) return {type: origin};
  return {
    type: stringOrDefault(origin.type ?? origin.policy, ACTION_ORIGIN_TYPES.SELF),
    ref: stringOrNull(origin.ref ?? origin.sourceRef),
    predicate: clonePlain(origin.predicate ?? null),
    metadata: clonePlain(origin.metadata ?? {}) ?? {}
  };
}

function normalizeActivationDefinition(activation) {
  if ( !activation ) return null;
  if ( typeof activation === "string" ) return {type: activation};
  return clonePlain({
    type: stringOrNull(activation.type ?? activation.capability),
    timing: stringOrNull(activation.timing),
    trigger: clonePlain(activation.trigger ?? null),
    metadata: clonePlain(activation.metadata ?? {}) ?? {}
  });
}

function normalizeCostDefinition(costs) {
  if ( Array.isArray(costs) ) return {allOf: costs.map(normalizeCostRequirement)};
  if ( !costs || !isPlainObject(costs) ) return {allOf: []};
  if ( Array.isArray(costs.anyOf) ) {
    return {
      anyOf: costs.anyOf.map(branch => normalizeCostBranch(branch))
    };
  }
  const requirements = costs.allOf ?? costs.requirements ?? (hasCostRequirementShape(costs) ? [costs] : []);
  return {
    allOf: normalizeArray(requirements).map(normalizeCostRequirement)
  };
}

function normalizeCostBranch(branch) {
  if ( Array.isArray(branch) ) return branch.map(normalizeCostRequirement);
  if ( isPlainObject(branch) && Array.isArray(branch.allOf) ) return branch.allOf.map(normalizeCostRequirement);
  return hasCostRequirementShape(branch) ? [normalizeCostRequirement(branch)] : [];
}

function normalizeCostRequirement(requirement={}) {
  const capability = requirement.capability
    ?? requirement.resourceId
    ?? requirement.resource
    ?? requirement.pool
    ?? requirement.type;
  return {
    type: stringOrDefault(requirement.kind ?? requirement.costType ?? (requirement.resourceId || requirement.resource ? "resource" : "actionEconomy"), "actionEconomy"),
    capability: stringOrNull(capability),
    amount: finiteNumber(requirement.amount ?? 1),
    // Its amount worked out from the event it answers (costsAtEvent).
    ...(requirement.amountExpression ? {amountExpression: clonePlain(requirement.amountExpression)} : {}),
    unit: stringOrNull(requirement.unit),
    predicate: clonePlain(requirement.predicate ?? null),
    source: clonePlain(requirement.source ?? null),
    metadata: clonePlain(requirement.metadata ?? {}) ?? {}
  };
}

function normalizeRangeDefinition(range) {
  if ( !range ) return null;
  if ( typeof range === "string" ) return {type: range};
  return clonePlain({
    type: stringOrDefault(range.type ?? range.mode, ACTION_RANGE_TYPES.SPECIAL),
    distance: normalizeDistanceDefinition(range.distance ?? range.value),
    normal: normalizeDistanceDefinition(range.normal ?? range.normalRange),
    long: normalizeDistanceDefinition(range.long ?? range.longRange),
    unit: stringOrNull(range.unit),
    metadata: clonePlain(range.metadata ?? {}) ?? {}
  });
}

function normalizeTargetingDefinition(targeting) {
  if ( !targeting ) return null;
  if ( typeof targeting === "string" ) return {type: targeting, required: targeting !== ACTION_TARGETING_TYPES.NONE};
  const type = stringOrDefault(targeting.type ?? targeting.mode, ACTION_TARGETING_TYPES.SINGLE);
  return {
    type,
    // An area's placement decides its targets; an area that catches nobody still happens.
    required: targeting.required ?? ![ACTION_TARGETING_TYPES.NONE, ACTION_TARGETING_TYPES.AREA].includes(type),
    count: targeting.count ?? targeting.targetCount ?? targeting.maxTargets ?? null,
    targetPolicy: stringOrNull(targeting.targetPolicy ?? targeting.target),
    predicate: clonePlain(targeting.predicate ?? null),
    eligibilityPolicy: clonePlain(targeting.eligibilityPolicy ?? targeting.eligibility ?? {}) ?? {},
    refinementPolicy: clonePlain(targeting.refinementPolicy ?? targeting.refinement ?? {}) ?? {},
    // How many sizes larger than its source a target may be (2024 Grapple and Shove: one).
    ...(Number.isFinite(Number(targeting.maxSizeAboveSource)) && (targeting.maxSizeAboveSource !== null)
      ? {maxSizeAboveSource: Number(targeting.maxSizeAboveSource)} : {}),
    // ... and how many sizes larger it must be at least (2024 mounts: one).
    ...(Number.isFinite(Number(targeting.minSizeAboveSource)) && (targeting.minSizeAboveSource != null)
      ? {minSizeAboveSource: Number(targeting.minSizeAboveSource)} : {}),
    // The largest size a target may be ("You can try to move a Huge or smaller creature": Telekinesis).
    ...(targeting.maxSize != null ? {maxSize: targeting.maxSize} : {}),
    // A target may not be hostile to its source ("a willing creature": Heightened Focus' carry).
    ...(targeting.notHostile === true ? {notHostile: true} : {}),
    // ... nor its source itself (Help aids another creature).
    ...(targeting.notSelf === true ? {notSelf: true} : {}),
    // ... and has this condition from its source (Reel: "each creature Grappled by it").
    ...(targeting.sourceCondition != null ? {sourceCondition: targeting.sourceCondition} : {}),
    // ... and passes this predicate over what the Scene says of it (`seesSource`, `seesLitSource`, `seenBySource`, `ridesSource`,
    // `conditions`, `actor.system.details`): Dreadful Glare's "If the target can see the mummy". The Foundry runtime reads
    // it (ineligibleTarget): a target failing it is refused, an area or an automatic trigger leaves it out.
    ...(targeting.eligible != null ? {eligible: clonePlain(targeting.eligible)} : {}),
    // ... and passes this one, or is willing: its controller is asked (a Vampire's Bite, on one not held).
    ...(targeting.willingUnless != null ? {willingUnless: clonePlain(targeting.willingUnless)} : {}),
    // ... and is its source when none is chosen (a potion drunk unless given to another).
    ...(targeting.selfIfNone === true ? {selfIfNone: true} : {}),
    // Its count may go to one creature more than once, each a separate hit ("direct them to hit one creature or several"),
    // with its own attack roll when it has an attack ("Make a separate attack roll for each beam").
    ...(targeting.repeatable === true ? {repeatable: true} : {}),
    // Its targets after the first are measured from that first target, not from its user ({anchor: "first-target", feet}:
    // Chain Lightning's bolts "within 30 feet of the first target"; the range stage, targeting.md "Anchors"), or, with
    // "previous-target", each from another target nearer that first one (a chain).
    ...(targeting.within != null ? {within: clonePlain(targeting.within)} : {}),
    metadata: clonePlain(targeting.metadata ?? {}) ?? {}
  };
}

function normalizeAreaDefinition(area) {
  if ( !area ) return null;
  if ( typeof area === "string" ) return {shape: area};
  return clonePlain({
    shape: stringOrNull(area.shape ?? area.type),
    size: normalizeDistanceDefinition(area.size ?? area.radius ?? area.length),
    width: normalizeDistanceDefinition(area.width),
    // A Cylinder's height (0 a circle on the ground: Earthquake), which areaHeights reads; without it a radial is a Sphere.
    ...(area.height != null ? {height: normalizeDistanceDefinition(area.height)} : {}),
    ...(area.count != null ? {count: area.count} : {}),
    placement: clonePlain(area.placement ?? area.placementPolicy ?? null),
    persistence: clonePlain(area.persistence ?? null),
    targetPolicy: clonePlain(area.targetPolicy ?? null),
    metadata: clonePlain(area.metadata ?? {}) ?? {}
  });
}

/** A damage part's ValueExpression, whichever of its accepted spellings it is written in. */
export function damageExpressionOf(component={}) {
  return component.expression
    ?? component.valueExpression
    ?? expressionFromAmountFields(component)
    ?? (component.dice ? {type: "dice", ...clonePlain(component.dice)} : null);
}

function normalizeDamageDefinition(written, index=0) {
  // An empty entry of the list (null) is a part with nothing in it, which the validator names.
  const component = written ?? {};
  const expression = damageExpressionOf(component);
  return {
    id: stringOrDefault(component.id ?? component.slug, `damage:${index}`),
    expression: clonePlain(expression),
    damageType: stringOrDefault(component.damageType ?? component.type, "untyped"),
    provenance: stringOrDefault(component.provenance ?? component.category, "unknown"),
    scalingCategory: stringOrDefault(component.scalingCategory, component.weaponSizeScalable ? "weapon-size" : "none"),
    weaponSizeScalable: component.weaponSizeScalable ?? component.scalingCategory === "weapon-size",
    outcomePolicy: clonePlain(component.outcomePolicy ?? {}) ?? {},
    saveOutcomePolicy: clonePlain(component.saveOutcomePolicy ?? null),
    checkOutcomePolicy: stringOrNull(component.checkOutcomePolicy),
    weaponSize: clonePlain(component.weaponSize ?? component.weaponSizeContext ?? null),
    predicate: clonePlain(component.predicate ?? null),
    targetPolicy: stringOrDefault(component.targetPolicy ?? component.target, "selected"),
    scaling: clonePlain(component.scaling ?? {}) ?? {},
    source: clonePlain(component.source ?? null),
    tags: normalizeStrings(component.tags),
    metadata: clonePlain(component.metadata ?? {}) ?? {},
    // Its type from the event its reaction answers (`"event"`), `damageType` its fallback; kept only when written.
    ...((component.damageTypeFrom != null) ? {damageTypeFrom: component.damageTypeFrom} : {}),
    ...(component.ignoreResistance === true ? {ignoreResistance: true} : {}),
    ...(component.ignoreImmunity === true ? {ignoreImmunity: true} : {}),
    // Nothing its target has takes from it but its Temporary Hit Points and wards; kept only when written.
    ...((component.unreducible != null) ? {unreducible: component.unreducible} : {}),
    // It takes its target from the Hit Points it has to 0 (Death Glare), whatever its expression; kept only when written.
    ...((component.toZero != null) ? {toZero: component.toZero} : {}),
    // What a creature its attack missed takes of it ("half": Acid Arrow's splash); kept only when written.
    ...((component.missOutcomePolicy != null) ? {missOutcomePolicy: clonePlain(component.missOutcomePolicy)} : {}),
    // Each die showing `on` rolls one more, up to `max` more (Sorcerous Burst's 8s); kept only when written.
    ...((component.explode != null) ? {explode: clonePlain(component.explode)} : {})
  };
}

function normalizeHealingDefinition(written, index=0) {
  const component = written ?? {};
  // Healing by the damage its Action dealt (`amount: {damage}`) is that amount unless its expression works it out.
  const share = (component.amount && (typeof component.amount === "object")) ? clonePlain(component.amount) : null;
  const expression = component.expression
    ?? component.valueExpression
    ?? expressionFromAmountFields(component)
    ?? (component.dice ? {type: "dice", ...clonePlain(component.dice)} : null)
    ?? (share ? {type: "context", path: "amount"} : null);
  return {
    // Its own user, or one creature its user picks, earned by what the Action did (action-definitions.md "Healing for
    // its user"); absent, its targets. Each kept only when written, so stored data round-trips.
    ...((component.appliesTo != null) ? {appliesTo: clonePlain(component.appliesTo)} : {}),
    ...(share ? {amount: share} : {}),
    ...((component.saveOutcomePolicy != null) ? {saveOutcomePolicy: component.saveOutcomePolicy} : {}),
    // One total its user divides among the creatures it heals (Mass Heal), absent on ordinary healing.
    ...((component.divided != null) ? {divided: component.divided} : {}),
    // At most this for each creature its divided total heals, read on that creature (a ValueExpression).
    ...((component.cap != null) ? {cap: clonePlain(component.cap)} : {}),
    id: stringOrDefault(component.id ?? component.slug, `healing:${index}`),
    expression: clonePlain(expression),
    healingType: stringOrDefault(component.healingType ?? component.type, "healing"),
    checkOutcomePolicy: stringOrNull(component.checkOutcomePolicy),
    targetPolicy: stringOrDefault(component.targetPolicy ?? component.target, "selected"),
    predicate: clonePlain(component.predicate ?? null),
    scaling: clonePlain(component.scaling ?? {}) ?? {},
    source: clonePlain(component.source ?? null),
    tags: normalizeStrings(component.tags),
    metadata: clonePlain(component.metadata ?? {}) ?? {}
  };
}

function normalizeEffectApplicationDefinition(effect={}, index=0) {
  const type = stringOrDefault(effect.type ?? effect.effectType, effect.conditionId ? "condition" : "ref");
  return {
    id: stringOrDefault(effect.id ?? effect.slug, `effect:${index}`),
    type,
    ref: stringOrNull(effect.ref ?? effect.effectRef ?? effect.effectId),
    conditionId: stringOrNull(effect.conditionId ?? (type === "condition" ? effect.ref : null)),
    levels: finiteNumber(effect.levels ?? effect.delta ?? effect.levelDelta ?? 1) ?? 1,
    application: clonePlain(effect.application ?? {}) ?? {},
    duration: normalizeDurationDefinition(effect.duration),
    concentration: clonePlain(effect.concentration ?? null),
    saveOutcomePolicy: clonePlain(effect.saveOutcomePolicy ?? effect.savePolicy ?? null),
    checkOutcomePolicy: stringOrNull(effect.checkOutcomePolicy),
    ...(type === "effect" ? {name: stringOrNull(effect.name), img: stringOrNull(effect.img), slug: stringOrNull(effect.slug),
      ruleElements: normalizeArray(effect.ruleElements).map(clonePlain),
      // Statuses its creature also has while it lasts, beside its own (an option chosen as Rage starts: `rage-eagle`).
      ...(normalizeArray(effect.statuses).length ? {statuses: normalizeArray(effect.statuses).map(String)} : {}),
      // It ends after the next attack against its creature (Help, Guiding Bolt), else with its duration (a condition's: below).
      ...(effect.endsWhen ? {endsWhen: clonePlain(effect.endsWhen)} : {}),
      ...((effect.stack === "separate") ? {stack: "separate"} : {}),
      // Given again, the copies its giver gave before end, on any creature (Blessing of the Trickster: endReplacedEffects).
      ...((effect.replacesEarlier === true) ? {replacesEarlier: true} : {}),
      // It ends after this many of its creature's Long Rests (Resurrection Sickness): Actor#rest.
      ...((Number.isInteger(effect.restsLeft) && (effect.restsLeft > 0)) ? {restsLeft: effect.restsLeft} : {}),
      // As it ends, the Temporary Hit Points it gave (its `amount.temporaryHealth`) go too (Armor of Agathys).
      ...((effect.temporaryHealthVanishes === true) ? {temporaryHealthVanishes: true} : {}),
      // Once it lands, its creature gains as many Hit Points as its rules raise their maximum (Aid, Heroes' Feast).
      ...((effect.raisesHealth === true) ? {raisesHealth: true} : {}),
      // A number worked out as it lands, which its rules read as `{type: "context", path: "amount"}` (a Hit Point drain).
      ...(effect.amount ? {amount: clonePlain(effect.amount)} : {}),
      // A RollTable its creature draws as each of its turns starts (Confusion's behavior): the automation dispatcher.
      ...(effect.drawsAtTurnStart ? {drawsAtTurnStart: String(effect.drawsAtTurnStart)} : {}),
      // The weapon it makes magical while it lasts (Magic Weapon's `{{weapon}}`): a nonmagical-only choice leaves it out.
      ...(effect.magicWeapon ? {magicWeapon: String(effect.magicWeapon)} : {}),
      // A spell its creature holds while it lasts, to be cast later at that level (Contingency's `{action: "{{stored-spell}}",
      // level: "{{stored-slot}}"}`, bound to the chosen spell's Item id and slot level).
      ...(effect.storedCast ? {storedCast: clonePlain(effect.storedCast)} : {}),
      // The Actions its creature may use while it lasts (Dragon's Breath's Exhale): effectGrantedItems.
      ...(effect.grantedActions ? {grantedActions: clonePlain(effect.grantedActions)} : {})} : {}),
    ...(type === "item" ? {item: stringOrNull(effect.item), outcome: stringOrNull(effect.outcome),
      ...(effect.withPool !== undefined ? {withPool: effect.withPool} : {}), ...(effect.wear !== undefined ? {wear: clonePlain(effect.wear)} : {}),
      ...(effect.amount !== undefined ? {amount: clonePlain(effect.amount)} : {}),
      ...(effect.keepAttack !== undefined ? {keepAttack: effect.keepAttack} : {}), ...(effect.stage !== undefined ? {stage: clonePlain(effect.stage)} : {})} : {}),
    ...(effect.repeatSave ? {repeatSave: String(effect.repeatSave)} : {}),
    ...(effect.repeatOnDamage === true ? {repeatOnDamage: true} : {}),
    ...(normalizeArray(effect.repeatDamage).length ? {repeatDamage: normalizeArray(effect.repeatDamage).map(normalizeDamageDefinition)} : {}),
    // Only on a creature no bigger than this (Eldritch Smite's Prone: Huge or smaller).
    ...(effect.maxSize ? {maxSize: String(effect.maxSize)} : {}),
    // Only on a creature its Action damaged (a fall's Prone: "unless it avoids taking damage from the fall").
    ...(effect.whenDamaged === true ? {whenDamaged: true} : {}),
    // Only on a creature its Action's damage drops to 0 and leaves there (a Phase Spider's Bite: "If this damage reduces").
    ...(effect.whenDropped != null ? {whenDropped: effect.whenDropped} : {}),
    // Only on a creature its Action's healing reached (Mass Heal's "Creatures healed by this spell": one given a share).
    ...(effect.whenHealed != null ? {whenHealed: effect.whenHealed} : {}),
    // On the creature using the Action, whoever it targets (Resurrection's Taxing Cast: its caster is Spell Taxed).
    ...(effect.appliesTo === "source" ? {appliesTo: "source"} : {}),
    // A custom effect its Action, used again while its user bears it, ends instead (withToggledOff).
    ...(effect.toggle != null ? {toggle: effect.toggle} : {}),
    predicate: clonePlain(effect.predicate ?? null),
    source: clonePlain(effect.source ?? null),
    origin: clonePlain(effect.origin ?? null),
    // Another row's own `endsWhen` is kept with its metadata, where every reader of a condition's endings finds it (effectEndings).
    metadata: {...(clonePlain(effect.metadata ?? {}) ?? {}), ...((effect.endsWhen && (type !== "effect"))
      ? {endsWhen: [effect.metadata?.endsWhen ?? [], effect.endsWhen].flat().map(clonePlain)} : {})}
  };
}

function normalizeDurationDefinition(duration) {
  if ( !duration ) return null;
  if ( typeof duration === "string" ) return {type: duration};
  if ( typeof duration === "number" ) return {type: "rounds", value: duration};
  return clonePlain(duration);
}

function normalizePlainComponent(value) {
  if ( !value ) return null;
  return clonePlain(value);
}

function normalizeDistanceDefinition(value) {
  if ( value == null ) return null;
  if ( typeof value === "number" ) return {value, unit: "ft"};
  if ( typeof value === "string" ) return {type: value};
  return clonePlain(value);
}

function validateDistanceDefinition(distance, path, errors, {signed=false}={}) {
  if ( !distance ) return;
  const hasValue = distance.value != null;
  if ( hasValue && (!Number.isFinite(Number(distance.value)) || (!signed && (Number(distance.value) < 0))) ) {
    errors.push(error(ACTION_DEFINITION_CODES.INVALID_AREA, `${path}.value`,
      signed ? "Distance values must be finite numbers." : "Distance values must be non-negative finite numbers."));
  }
}

function expressionFromAmountFields(component) {
  const amount = finiteNumber(component.amount ?? component.total ?? component.value);
  return amount == null ? null : {type: "constant", value: amount};
}

/** A rolled component's flat part and, when it is not one kind of dice, its expression; a compound roll's holds its flat parts itself. */
function rolledParts(expression, dice, context) {
  if ( isCompoundRoll(expression) ) return {bonus: 0, expression: withFixedParts(expression, context)};
  return {bonus: rolledBonus(expression, context), ...(dice ? {} : {expression: clonePlain(expression)})};
}

/** An expression with each part that has no dice worked out for its creature (0 when it cannot be, as in rolledBonus). */
function withFixedParts(expression, context) {
  if ( !containsDice(expression) ) return {type: "constant", value: evaluateComponentExpression(expression, context) ?? 0};
  if ( expression.type === "dice" ) return clonePlain(expression);
  const next = clonePlain(expression);
  if ( Array.isArray(next.terms) ) next.terms = next.terms.map(term => withFixedParts(term, context));
  for ( const key of ["value", "left", "right", "minus", "numerator", "denominator"] ) if ( next[key] != null ) next[key] = withFixedParts(next[key], context);
  return next;
}

/** The flat part of a rolled expression: what "1d8 + 3" or "1d8 + mod(might)" adds after its dice. */
function rolledBonus(expression, context) {
  if ( !expression || (typeof expression !== "object") ) return 0;
  if ( expression.type === "dice" ) return finiteNumber(expression.bonus) ?? 0;
  const terms = Array.isArray(expression.terms) ? expression.terms : [];
  const part = term => (containsDice(term) ? rolledBonus(term, context) : (evaluateComponentExpression(term, context) ?? 0));
  if ( expression.type === "add" ) return terms.reduce((sum, term) => sum + part(term), 0);
  if ( (expression.type === "subtract") && terms.length ) return terms.slice(1).reduce((sum, term) => sum - part(term), part(terms[0]));
  return 0;
}

function containsDice(expression) {
  if ( !expression || (typeof expression !== "object") ) return false;
  return (expression.type === "dice") || Object.values(expression).some(value => (Array.isArray(value)
    ? value.some(containsDice) : containsDice(value)));
}

function diceFromExpression(expression) {
  if ( expression?.type !== "dice" ) return null;
  return {
    number: Math.max(Math.floor(finiteNumber(expression.number ?? expression.count) ?? 0), 0),
    faces: Math.max(Math.floor(finiteNumber(expression.faces ?? expression.sides) ?? 0), 0),
    ...(diceRerollModifiers(expression).length ? {modifiers: diceRerollModifiers(expression)} : {}),
    formula: expression.formula ?? null,
    metadata: clonePlain(expression.metadata ?? {}) ?? {}
  };
}

function validationFailure(code, reason, path, definition=null) {
  return {
    ok: false,
    code,
    definition,
    errors: [error(code, path, reason)]
  };
}

function error(code, path, reason) {
  return {code, path, reason};
}

function costRequirementEntries(costs, prefix="costs") {
  if ( costs?.anyOf ) {
    return costs.anyOf.flatMap((branch, branchIndex) => {
      return branch.map((requirement, requirementIndex) => ({
        requirement,
        path: `${prefix}.anyOf.${branchIndex}.${requirementIndex}`
      }));
    });
  }
  return (costs?.allOf ?? []).map((requirement, index) => ({
    requirement,
    path: `${prefix}.allOf.${index}`
  }));
}

function isValidDamageType(value) {
  return typeof value === "string" && DAMAGE_TYPE_PATTERN.test(value);
}

function hasCostRequirementShape(value) {
  return isPlainObject(value) && (
    "capability" in value
    || "resourceId" in value
    || "resource" in value
    || "pool" in value
    || "amount" in value
  );
}

function hasDefinitionKey(definitions, key) {
  if ( !definitions || !key ) return false;
  if ( definitions instanceof Map ) return definitions.has(key);
  if ( Array.isArray(definitions) ) return definitions.some(definition => (definition.id ?? definition.ref) === key);
  return Object.hasOwn(definitions, key);
}

function hasAuthoredDefinition(value) {
  if ( !isPlainObject(value) ) return false;
  return Object.entries(value).some(([key, entry]) => {
    if ( ["schemaVersion", "metadata"].includes(key) ) return false;
    return hasMeaningfulValue(entry);
  });
}

function hasMeaningfulValue(value) {
  if ( value == null ) return false;
  if ( typeof value === "string" ) return value.trim() !== "";
  if ( typeof value === "number" || typeof value === "boolean" ) return true;
  if ( Array.isArray(value) ) return value.length > 0;
  if ( value instanceof Set ) return value.size > 0;
  if ( isPlainObject(value) ) return Object.values(value).some(hasMeaningfulValue);
  return false;
}

function sourceFromItem(item) {
  if ( !item ) return null;
  return {
    type: "item",
    ref: item.uuid ? `uuid:${item.uuid}` : (item.id ? `item:${item.id}` : null),
    uuid: item.uuid ?? null,
    id: item.id ?? null,
    itemType: item.type ?? null,
    name: shownName(item) || null
  };
}

function safeLegacyActivationCost(system) {
  if ( typeof system?.getActivationCost !== "function" ) return null;
  if ( typeof system?.getActionDefinition === "function" ) return null;
  return system.getActivationCost();
}

function normalizeSchemaVersion(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function normalizeArray(value) {
  if ( value == null ) return [];
  if ( Array.isArray(value) ) return value;
  if ( value instanceof Set ) return [...value];
  if ( typeof value[Symbol.iterator] === "function" && typeof value !== "string" ) return [...value];
  return [value];
}

function normalizeStrings(value) {
  return [...new Set(normalizeArray(value).filter(entry => entry != null && entry !== "").map(String))];
}

function firstDefined(values) {
  return values.find(value => value != null);
}

function isPlainObject(value) {
  if ( (typeof value !== "object") || value === null || Array.isArray(value) ) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
