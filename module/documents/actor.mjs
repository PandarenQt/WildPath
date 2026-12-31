import {hiddenSpeaker} from "../helpers/entity-refs.mjs";
import {startedContagions} from "../adapters/foundry-v14-contagions.mjs";
import {sunlightContext} from "../adapters/foundry-v14-sunlight.mjs";
import {environmentContext} from "../adapters/foundry-v14-environment.mjs";
import {requestShownDice, requestShownRoll, rollAmount} from "../adapters/foundry-digital-roll-provider.mjs";
import {swapTokens} from "../adapters/foundry-v14-teleport.mjs";
import {actingOrigins} from "../adapters/foundry-v14-acting-origin.mjs";
import {countCreatures, tokenDistance} from "../adapters/foundry-v14-auras.mjs";
import {foundryTokenCreatureSize} from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import {CREATURE_SIZE_ORDER} from "../helpers/grid-footprints.mjs";
import {crowdedConcentrations} from "../adapters/foundry-v14-concentration.mjs";
import {placeRules} from "../adapters/foundry-v14-place-rules.mjs";
import {combatTurnContext, creatureToken, creatureTokens, deadCreature} from "../adapters/foundry-v14-creature-tokens.mjs";
import {effectGroupKey} from "../helpers/common-actions.mjs";
import {weaponActionGrants, weaponActionsSetting} from "../helpers/weapon-actions.mjs";
import {carryingRules} from "../helpers/carrying.mjs";
import {summonerFromToken, summonTokenOf, tokensOf} from "../helpers/related-creatures.mjs";
import {AUTOMATION_EVENT_TYPES} from "../helpers/automation-events.mjs";
import {requiresContext, noRestReason, restTags} from "../helpers/combat.mjs";
import {invalidateRules, rulesVersion} from "../helpers/rules-version.mjs";
import {evaluatePredicate} from "../helpers/predicates.mjs";
import {gmNotice, noticeText} from "../helpers/gm-notice.mjs";
import {actorCreateFix, pruneActorPools} from "../helpers/migrations.mjs";
import {clearForeignFolder} from "../helpers/pack-refresh.mjs";
import {WildPathModifier, WildPathStatistic} from "../helpers/modifiers.mjs";
import {shownContributionName} from "../helpers/contribution-names.mjs";
import {rollRecord} from "../adapters/foundry-v14-roll-breakdown.mjs";
import {signed, statisticParts} from "../helpers/breakdowns.mjs";
import {plainDetails, rollDetails} from "../helpers/roll-details.mjs";
import {checkText} from "../helpers/recipes.mjs";
import {attunementLets, carriesSuppress, conditionsFrom, givesUnattuned, effectAddedDice, effectGiverActor, effectsFrom, endsOn, hostedRules, itemEffectSuppressed, keptItemRules, sourceSuppressed, unidentifiedName} from "../helpers/effect-sources.mjs";
import {
  damageProfileFromRuleElements, dieMinimumsFromRuleElements, proficienciesFromRuleElements, grantedMovementFromRuleElements, grantedResourcesFromRuleElements, grantedSensesFromRuleElements, unseenByFromRuleElements, grantedLightsFromRuleElements, grantedLanguagesFromRuleElements,
  modifiersFromRuleElements,
  resourceCapEntries, resourceCapsFromRuleElements, abilityScoreChangesFromRuleElements, creatureTypesFromRuleElements, controlLinksFromRuleElements, companionLimitsFromRuleElements, rollModesFromRuleElements, rollOutcomesFromRuleElements, extraDamageFromRuleElements, aurasFromRuleElements, summonRulesFromRuleElements, forbiddingRule, ownerContributions, unaffectingRule,
  conditionImmunitiesFromRuleElements, opportunityAttackAvoidanceFromRuleElements, extraAttacksFromRuleElements, attackOpeningsFromRuleElements, normalizeRuleElementType,
  armorClassesFromRuleElements, knownDetailsFromRuleElements, suppressionsFromRuleElements, testOffersFromRuleElements,
  situationsFromRuleElements, standingAuraRule
} from "../helpers/rule-elements.mjs";
import {DEFAULT_COPIED_ITEM_TYPES, DEFAULT_FORM_STATISTICS, DEFAULT_KEPT_ITEM_TYPES, formOverrides,
  itemContributesWhileTransformed} from "../helpers/transformations.mjs";
import {increasesOf, trainingRuleElements, withRecordedChoices} from "../helpers/level-up.mjs";
import {evaluateValueExpression, selectTableRows, withCounts} from "../helpers/value-expressions.mjs";
import WildPathConditionEffect from "../data/active-effect/condition.mjs";
import {floatHealthChange} from "../applications/floating-text.mjs";
import {askSituations} from "../applications/situations.mjs";
import {effectiveSpellcasting, hitDiceSpend, hitDieOutcomes, hitDiePoolId, longRestHitDice} from "../helpers/spellcasting.mjs";
import {actorAbilityModifier, actorProficiencyBonus, checkRollModeDomains, keptRollModes, resolveActorCheckStatistic, resolveActorSaveStatistic, weaponUsed}
  from "../helpers/combat-statistics.mjs";
import {ROLL_TYPES, bonusDiceRequest, combineRollModes, countedRollTotal, createD20RollRequest, d20FormulaWith} from "../helpers/rolls.mjs";
import {owedLevels, owedSettled} from "../helpers/owed-levels.mjs";
import {executeConditionEffect} from "../resolvers/effect-resolver.mjs";
import {executeEffectLifecycleCommit} from "../resolvers/effect-lifecycle-commit-resolver.mjs";
import {planConditionTriggerConsequences} from "../resolvers/condition-trigger-resolver.mjs";
import {resolveActorResourcePayment} from "../resolvers/resource-resolver.mjs";
import {identifierOf} from "../helpers/values.mjs";
import {
  TURN_RECOVERY_CODES,
  getRestLifecycleEvents,
  validateTurnRecoveryContext
} from "../helpers/combat.mjs";

/** The stored pool a grant (`GrantResource`) backs, starting at `value` (at most its maximum). */
const grantedPool = ({id, label, maximum, recovery}, value) => ({id, label: label || id, base: 0, bonus: 0, max: maximum,
  value: Math.min(value, maximum), recovery: ["turn", "shortRest", "longRest"].includes(recovery) ? recovery : "none"});

/**
 * Class records from class and subclass Items: each class with its levels, Hit Die, spellcasting and the subclasses
 * that name it. The class marked original (its level-1 class), else the first, is the original one.
 */
/** Whether a descendant document is a class or subclass Item (its class records change with it). */
const isClassDocument = document => (document?.documentName === "Item") && ["class", "subclass"].includes(document.type);

export function classRecordsFromItems(items) {
  const classes = items.filter(item => item.type === "class");
  const marked = classes.some(item => item.system?.original);
  return classes.map((item, index) => ({id: identifierOf(item), name: item.name ?? "", level: Number(item.system?.levels) || 1,
    hitDie: Number(item.system?.hitDie) || null, original: marked ? item.system?.original === true : index === 0,
    subclasses: items.filter(entry => (entry.type === "subclass") && (entry.system?.classIdentifier === identifierOf(item))).map(identifierOf),
    spellcasting: (({progression="none", ability=""}) => ({progression, ability}))(effectiveSpellcasting(item, items))}));
}

/** 2024: a creature's AC without armor is 10 + its Agility modifier. */
const UNARMORED = Object.freeze({schemaVersion: 1, id: "unarmored", type: "ArmorClass", data: {label: "WILDPATH.SHEET.Unarmored",
  value: {type: "add", terms: [{type: "constant", value: 10}, {type: "ability-modifier", ability: "agility"}]}}});

/** The Light property's extra attack, opened by an attack with these tags: a melee weapon's only in 2014. */
const lightAttack = (...tagsAll) => Object.freeze({schemaVersion: 1, id: "light", type: "AttackOpening", label: "WILDPATH.PROMPT.Configure.ExtraAttackLight",
  data: {opener: {tagsAll}, attack: {tagsAll}, free: {tagsAll: ["mastery:nick"]}}});
const LIGHT_ATTACK = lightAttack("light");
const LIGHT_ATTACK_2014 = lightAttack("light", "melee-weapon");
/** 2024 Cleave: a melee hit with a weapon whose mastery it uses opens a free attack with it at a second creature within 5 feet. */
const CLEAVE_ATTACK = Object.freeze({schemaVersion: 1, id: "cleave", type: "AttackOpening", label: "WILDPATH.PROMPT.Configure.ExtraAttackCleave",
  data: {opener: {tagsAll: ["melee", "mastery:cleave"]}, attack: {tagsAll: ["melee", "mastery:cleave"]}, free: {tagsAll: ["melee"]},
    weapon: "same", onHit: true, anyAttack: true, near: 5}});

/**
 * Condition immunities and auras are read for every condition's suppression, and each reads every aura on the Scene: they
 * are worked out once per creature until something that can move a rule changes (a creature prepared, a Token moved, a
 * Scene, combat or setting changed: `invalidateRules`).
 */
const RULES_CACHE = new WeakMap();
/** Creatures whose condition immunities are being worked out: their own conditions are not suppressed meanwhile. */
const READING_IMMUNITIES = new WeakSet();
/** Creatures whose place's rules are being worked out: what an exemption asks of them is read without those, and not kept. */
const READING_PLACE = new WeakSet();
/** The place rules each creature was last prepared with, as text (`placeChanged`). */
const PREPARED_PLACE = new WeakMap();
/** The rules of auras each creature stands under as last looked (placeChanged), which its next preparation takes, and those its last one took, as text. */
const STANDING_AURAS = new WeakMap();
const PREPARED_AURAS = new WeakMap();
/** Whether those are being worked out: no aura gives one, so none is asked for meanwhile. */
let readingStanding = false;
/** How many creatures are being prepared, one within another: V14 builds a Token's as it is asked for. */
let preparing = 0;
/** Creatures being prepared: the auras around them are left out (a Token being made would build its Actor again). */
const PREPARING = new WeakSet();
export {invalidateRules};
function cachedRules(actor, key, compute) {
  if ( READING_PLACE.has(actor) ) return compute();
  let entry = RULES_CACHE.get(actor);
  if ( entry?.tick !== rulesVersion() ) RULES_CACHE.set(actor, entry = {tick: rulesVersion()});
  if ( !(key in entry) ) entry[key] = compute();
  return entry[key];
}

/**
 * The Actor document subclass for the WildPath system.
 * Centralizes resource math, action-economy spending, and condition toggling so every
 * Actor sub-type shares one consistent, generically-keyed API.
 */
export default class WildPathActor extends Actor {

  /** What it was prepared from may change any creature's immunities or auras; read mid-preparation, they are not kept. */
  prepareData() {
    invalidateRules();
    PREPARING.add(this);
    preparing++;
    try { super.prepareData(); } finally { preparing--; PREPARING.delete(this); invalidateRules(); }
    PREPARED_AURAS.set(this, JSON.stringify(STANDING_AURAS.get(this) ?? []));
  }

  /**
   * Content older than the world's migrations (a pack import, paste or JSON import) is fixed before it is stored
   * (`actorCreateFix`); the world migrations only reach what existed when they ran.
   * A new character is one person, so its Tokens share its sheet, stand with the party and see (Foundry's are unlinked,
   * hostile and blind by default). Any new creature's Tokens show their name to whoever points at them, as the turn order
   * does, and their Hit Points to their owners and the GM; the copies of an unlinked one are numbered. Creation data that
   * says either way (a duplicate, an import, a summon) is kept.
   */
  async _preCreate(data, options, user) {
    if ( (await super._preCreate(data, options, user)) === false ) return false;
    clearForeignFolder(this);
    const fix = actorCreateFix(this._source);
    if ( fix ) this.updateSource(fix);
    const token = data?.prototypeToken;
    const character = this.type === "character";
    this.updateSource({prototypeToken: {
      ...((token?.displayName === undefined) ? {displayName: CONST.TOKEN_DISPLAY_MODES.HOVER} : {}),
      ...((token?.displayBars === undefined) ? {displayBars: CONST.TOKEN_DISPLAY_MODES.OWNER} : {}),
      ...((!character && (token?.appendNumber === undefined)) ? {appendNumber: true} : {}),
      ...((character && (token?.actorLink === undefined)) ? {actorLink: true} : {}),
      ...((character && (token?.disposition === undefined)) ? {disposition: CONST.TOKEN_DISPOSITIONS.FRIENDLY} : {}),
      ...((character && (token?.sight?.enabled === undefined)) ? {sight: {enabled: true}} : {})
    }});
    return undefined;
  }

  /* -------------------------------------------- */
  /*  Floating combat text                         */
  /* -------------------------------------------- */

  /**
   * The client making a health change records it in the update's options, which reach every client. A creature that
   * can't regain Hit Points (`ResourceCap` on `healing` at 0: Chill Touch) keeps them where they are. A transaction's
   * rollback (`wildpath.rollback`) takes back its own write, which is no healing or gain, so neither cap holds it.
   */
  async _preUpdate(changes, options, user) {
    const allowed = await super._preUpdate(changes, options, user);
    if ( allowed === false ) return false;
    const health = this.system?.resources?.health;
    const undo = options?.wildpath?.rollback === true;
    const raised = foundry.utils.getProperty(changes, "system.resources.health.value");
    if ( Number.isFinite(raised) && Number.isFinite(health?.value) && (raised > health.value) && (this.system.resourceCaps?.healing === 0)
      && !options?.wildpath?.notHealing && !undo ) {
      foundry.utils.setProperty(changes, "system.resources.health.value", health.value);
      ui.notifications?.info(noticeText(game.i18n.format("WILDPATH.NOTIFY.NoHealing", {name: this.name})));
    }
    if ( !options?.wildpath?.notHealing && !undo ) {
      const spent = await this.receiveHealing(changes, {hitDice: options?.wildpath?.hitDice === true, ...(options?.wildpath?.healing ?? {})});
      // With its creature, as one write to several shares its options.
      if ( spent ) foundry.utils.setProperty(options, "wildpath.healingSpent", [...(options.wildpath?.healingSpent ?? []),
        {actorUuid: this.uuid, plan: spent, key: `healing:${foundry.utils.randomID()}`}]);
      // What it regains, for its `healing.received` Triggers; an Action's own tells it once it has completed (reportHealed).
      const regained = Number(foundry.utils.getProperty(changes, "system.resources.health.value")) - health?.value;
      if ( (regained > 0) && !options?.wildpath?.endsAfterCommit ) foundry.utils.setProperty(options, "wildpath.regained",
        [...(options.wildpath?.regained ?? []), {actorUuid: this.uuid, amount: regained, key: `write:healed:${foundry.utils.randomID()}`}]);
    }
    // Nor gain Temporary Hit Points (`ResourceCap` on `temporaryHealth` at 0: a swarm).
    const gained = foundry.utils.getProperty(changes, "system.resources.health.temp");
    if ( Number.isFinite(gained) && (gained > (Number(health?.temp) || 0)) && (this.system.resourceCaps?.temporaryHealth === 0) && !undo ) {
      foundry.utils.setProperty(changes, "system.resources.health.temp", Number(health?.temp) || 0);
      ui.notifications?.info(noticeText(game.i18n.format("WILDPATH.NOTIFY.NoTemporaryHealth", {name: this.name})));
    }
    const next = foundry.utils.getProperty(changes, "system.resources.health.value");
    const nextTemp = foundry.utils.getProperty(changes, "system.resources.health.temp");
    // Temporary Hit Points lost to damage show with it; gaining them is no healing.
    const lost = (Number.isFinite(nextTemp) && Number.isFinite(health?.temp)) ? Math.min(nextTemp - health.temp, 0) : 0;
    const change = ((Number.isFinite(next) && Number.isFinite(health?.value)) ? next - health.value : 0) + lost;
    if ( change ) foundry.utils.setProperty(options, "wildpath.healthChange", change);
    return allowed;
  }

  /**
   * Hit Points it regains in `changes` gain its `healing.received` Modifiers (Boon of Fortitude: its Fortitude modifier),
   * within its maximum and never below what it had. One with a `pool` (`metadata.fromPool`) counts only while that pool
   * has a use and spends one, once it has had a turn in a started combat it fights in: a pool refilled each turn is "until
   * the start of your next turn". Outside combat, and before its first turn in one (its pool may still be spent from the
   * last), it is never used up, as a once-a-turn rule. Nothing is spent when nothing is added (healed to full).
   * A dice Modifier is rolled by the dice policy and shown in chat (closed unrolled, it adds nothing), or at its highest
   * while the creature regains the most any healing gives (healingMaximized). A rest's Hit Point Dice (`hitDice`) read
   * `healing.received.hitDie` too (Chef's Replenishing Meal: 1d8 more).
   * shortcut: a dice Modifier's prompt holds the write until answered, a rolled-back heal keeps its pool spent, and before
   * its first turn in a combat it is not limited; upgrade when content needs them.
   * Its `healing.received.multiplier` Modifiers then scale the whole, rounded down, each times the others (0.5: half, 2:
   * twice). Both see `tags`, what the healing comes from when an Action gives it (its tags, and `magical` for any spell), and
   * `amount` is what it was before its maximum held it, so half of a large healing is not half of the little it lacked.
   * shortcut: healing no Action gives (a rest, a death save, an edit on the sheet) has no tags and only the amount written; name them when a rule needs it.
   * It never goes above healingCeiling, and a notice says when that held it.
   * Returns what the write spends as a resource mutation plan, for `pool.changed` once it has landed (_onUpdate).
   */
  async receiveHealing(changes, {hitDice=false, tags=[], amount=null}={}) {
    const health = this.system?.resources?.health;
    const raised = foundry.utils.getProperty(changes, "system.resources.health.value");
    if ( !(Number.isFinite(raised) && Number.isFinite(health?.value) && (raised > health.value)) ) return;
    const factor = (this.getStatistic("healing.received.multiplier", {tags}).applied ?? [])
      .filter(modifier => [...(modifier.domains ?? [])].includes("healing.received.multiplier") && Number.isFinite(modifier.value))
      .reduce((product, modifier) => product * Math.max(modifier.value, 0), 1);
    const ceiling = this.healingCeiling(tags);
    const limit = (ceiling < health.max) ? Math.max(ceiling, health.value) : health.max;
    const heldAtCeiling = () => ui.notifications?.info(noticeText(game.i18n.format("WILDPATH.NOTIFY.HealingCeiling", {name: this.name})));
    if ( (raised >= health.max) && (limit === health.max) && (factor >= 1) ) return;
    const pools = foundry.utils.getProperty(changes, "system.pools") ?? this.toObject(true).system?.pools ?? [];
    const token = creatureToken(this);
    const combat = combatTurnContext(token, token).targetActed === true;
    const left = id => Number(pools.find(pool => pool?.id === id)?.value) > 0;
    const counted = (this.getStatistic(hitDice ? ["healing.received", "healing.received.hitDie"] : "healing.received", {tags}).applied ?? [])
      .filter(modifier => Number.isFinite(modifier.value) && !(combat && modifier.metadata?.fromPool && !left(modifier.metadata.fromPool)));
    // Healed to its ceiling already: only what takes some of it off can matter, so no die is rolled and no pool spent for more.
    if ( (raised >= limit) && (factor >= 1) && counted.every(modifier => (modifier.dice ? modifier.dice.sign : modifier.value) >= 0) ) {
      if ( raised > limit ) {
        foundry.utils.setProperty(changes, "system.resources.health.value", limit);
        heldAtCeiling();
      }
      return;
    }
    let added = 0;
    for ( const modifier of counted ) added += modifier.dice ? await this.receivedDice(modifier) : modifier.value;
    const given = (factor === 1) ? raised - health.value : Math.max(raised - health.value, Number(amount) || 0);
    const whole = health.value + Math.floor((given + added) * factor);
    const healed = Math.clamp(whole, health.value, limit);
    if ( (whole > limit) && (limit < health.max) ) heldAtCeiling();
    if ( healed === raised ) return;
    foundry.utils.setProperty(changes, "system.resources.health.value", healed);
    const spent = new Set(combat ? counted.map(modifier => modifier.metadata?.fromPool).filter(Boolean) : []);
    if ( !spent.size ) return;
    foundry.utils.setProperty(changes, "system.pools", pools.map(pool => (spent.has(pool.id)
      ? {...pool, value: Number(pool.value) - 1} : pool)));
    return {ok: true, payments: pools.flatMap((pool, index) => (spent.has(pool.id) ? [{resourceId: pool.id,
      path: `system.pools.${index}.value`, from: Number(pool.value), to: Number(pool.value) - 1, amount: 1}] : []))};
  }

  /**
   * The Hit Points no healing takes it above: the lowest of its `healing.received.ceiling` Modifiers, each a share of its
   * maximum (0.5: half), rounded down; Infinity without any. It is read as the healing lands, so a predicate sees its Hit
   * Points then and `tags`, what the healing comes from.
   * shortcut: healing a 2014 form (its Temporary Hit Points) is not held; upgrade when a rule needs it.
   */
  healingCeiling(tags=[]) {
    const shares = (this.getStatistic("healing.received.ceiling", {tags, auras: true}).applied ?? [])
      .filter(modifier => [...(modifier.domains ?? [])].includes("healing.received.ceiling") && Number.isFinite(modifier.value))
      .map(modifier => Math.max(modifier.value, 0));
    return shares.length ? Math.floor((Number(this.system?.resources?.health?.max) || 0) * Math.min(...shares)) : Infinity;
  }

  /**
   * Whether any rule on it (or on `item`, an Action's own) is a Modifier on one of `domains`, holding now or not: what is
   * read for many levels or Actions at once asks this first.
   */
  hasModifiers(domains, item=null) {
    const on = owner => (owner?.ruleElements ?? []).some(rule => (normalizeRuleElementType(rule?.type) === "Modifier") && [rule.data?.domains ?? rule.data?.domain ?? rule.data?.selector].flat()
      .some(domain => domains.includes(domain)));
    return on(item?.system) || cachedRules(this, `modifiers:${domains.join()}`, () => [...grantOwners(this), ...this.auraOwners()].some(on));
  }

  /** The casts it keeps, when a new concentration must end one of several (crowdedConcentrations); null otherwise. */
  crowdedConcentrations() {
    return crowdedConcentrations(this);
  }

  /** A received-healing dice Modifier's amount: its dice at their highest under healingMaximized (a bonus only), else rolled. */
  async receivedDice(modifier) {
    const {number, faces, sign} = modifier.dice;
    if ( (sign > 0) && this.healingMaximized() ) return number * faces;
    const title = game.i18n.format("WILDPATH.ROLL.Whose", {name: this.name, roll: modifier.label ?? ""});
    const result = await rollAmount(modifier.valueExpression, {actor: this, actorSystem: this.system}, title);
    if ( result?.rolls.length ) await result.rolls[0].toMessage({speaker: ChatMessage.getSpeaker({actor: this}), flavor: foundry.utils.escapeHTML(title)});
    return result?.total ?? 0;
  }

  /** Whether it regains the most any healing can give (`RollOutcome` `maximum` on `healing.received`: Beacon of Hope). */
  healingMaximized() {
    return this.getRollOutcomes(["healing.received"]).some(outcome => outcome.outcome === "maximum");
  }

  /** Every client raises the change in health over the creature's visible Tokens. */
  _onUpdate(changed, options, userId) {
    super._onUpdate(changed, options, userId);
    if ( options.wildpath?.healthChange ) floatHealthChange(this, options.wildpath.healthChange, options.wildpath.damageTypes);
    // The pools a healing bonus spent with that write: their `pool.changed` Triggers, on the active GM alone.
    const spent = options.wildpath?.healingSpent?.findLast(entry => entry.actorUuid === this.uuid);
    if ( spent ) void game.wildpath?.automation?.raisePoolChanges?.({actor: this, plans: [spent.plan], key: spent.key})
      ?.catch(error => console.warn("Wild Path | A pool trigger failed", error));
    // Its `healing.received` Triggers, for Hit Points no Action gave (Hit Dice, a rest, an edit): on the active GM alone too.
    const regained = options.wildpath?.regained?.findLast(entry => entry.actorUuid === this.uuid);
    if ( regained ) void game.wildpath?.automation?.dispatch?.(AUTOMATION_EVENT_TYPES.HEALING_RECEIVED, {actor: this, token: creatureToken(this),
      tags: [], targets: [], key: regained.key, data: {amount: regained.amount, overheal: 0, self: options.wildpath.hitDice === true, healer: null,
        ...(options.wildpath.hitDice ? {hitDice: true} : {})}})?.catch(error => console.warn("Wild Path | A healing trigger failed", error));
    // 2024 Polymorph ends once its Temporary Hit Points are gone; the client that took them reverts it.
    if ( (foundry.utils.getProperty(changed, "system.resources.health.temp") === 0) && (userId === game.user.id) && !options.wildpath?.reverting
      && this.transformation?.policy?.untilTemporaryHealthLost ) void this.revertTransformation();
    // So do its effects that last while it has Temporary Hit Points (`temporaryHealthGone`: Armor of Agathys), ended by the
    // same client; not by a rollback setting them back, whose Action's effects go with it; nor yet by an Action's own
    // damage (`endsAfterCommit`), whose transaction ends them once it has committed (target-mutation-commit-resolver).
    if ( (foundry.utils.getProperty(changed, "system.resources.health.temp") === 0) && (userId === game.user.id)
      && !options.wildpath?.rollback && !options.wildpath?.endsAfterCommit ) void this.endTemporaryHealthEffects();
    // Hit Points it regains without an Action (Hit Dice, an edit) end its `healed` effects (Knocked out), by the same client.
    // An Action's own end once it completes (endEffectsWhenHealed); raised from 0 it wakes by the dying rules alone.
    const health = foundry.utils.getProperty(changed, "system.resources.health.value");
    if ( (options.wildpath?.healthChange > 0) && (health > options.wildpath.healthChange) && (userId === game.user.id)
      && !options.wildpath.notHealing && !options.wildpath.rollback && !options.wildpath.endsAfterCommit ) void this.endHealedEffects();
    // A weapon proficiency gained or lost gives or takes its weapon actions' uses.
    if ( changed.system?.training && (userId === game.user.id) && (weaponActionsSetting(game.settings) !== "off") ) void this.syncItemRecords({prune: true});
  }

  /** End its effects that last until it regains Hit Points (`healed`); one narrowed to some Actions waits for such an Action. */
  endHealedEffects() {
    const gone = [...(this.effects ?? [])].filter(effect => endsOn(effect, "healed")).map(effect => effect.id);
    return gone.length ? this.deleteEmbeddedDocuments("ActiveEffect", gone, {wildpath: {endedBy: "healed"}}) : Promise.resolve([]);
  }

  /** End its effects that last while it has Temporary Hit Points (`temporaryHealthGone`: Armor of Agathys). */
  endTemporaryHealthEffects() {
    const gone = [...(this.effects ?? [])].filter(effect => endsOn(effect, "temporaryHealthGone")).map(effect => effect.id);
    return gone.length ? this.deleteEmbeddedDocuments("ActiveEffect", gone, {wildpath: {endedBy: "temporaryHealthGone"}}) : Promise.resolve([]);
  }

  /* -------------------------------------------- */
  /*  Modifiers / Statistics                       */
  /* -------------------------------------------- */

  /**
   * Build a `WildPathStatistic` for a given domain, gathering every enabled modifier that
   * targets that domain (or the wildcard "all" domain) from this Actor's active,
   * non-suppressed ActiveEffects (both Actor-level and Item-level) and active embedded Items.
   * This is the PF2e-style calculation-engine entry point: domains are free-form strings
   * (conventionally a dot-path like "resources.health.max") rather than a fixed enum, so any
   * homebrew derived value can opt in without a schema change.
   * Several domains stack: a melee weapon attack reads `["attack.weapon", "attack.melee", "attack"]`, and a
   * modifier counts once if it targets any of them. Whether it applies depends on its source: an Action
   * Item's own modifiers (a +2 sword's attack) count only for that Action, everything else is Actor-wide,
   * and each modifier's predicate sees the statistic's `item` and `tags` (e.g. a ranged-only feat).
   * @param {string|string[]} domain
   * @param {object} [options]
   * @param {Item|null} [options.item]   The Action this statistic is computed for, if any.
   * @param {string[]} [options.tags]    Tags of what is being rolled (attack type, Action tags).
   * @returns {WildPathStatistic}
   */
  getStatistic(domain, {item: used=null, tags=[], auras=false, context={}}={}) {
    const item = weaponUsed(this, used);
    const domains = [domain].flat().filter(Boolean).map(String);
    const modifiers = [];
    // What a rule's predicate and value see: the roll's tags (attack type, the Action's tags), the creature's
    // conditions, and `context` (`castLevel`: Disciple of Life's 2 + the spell's level).
    const seen = {...context, tags: [...new Set(tags.filter(Boolean).map(String))], conditions: [...(this.statuses ?? [])]};

    const transformation = this.transformation;
    const untrained = untrainedArmor(this);
    for ( const owner of this.items ) {
      if ( !contributes(owner, untrained, this) ) continue;
      if ( (owner.type === "action") && (owner.id !== item?.id) ) continue;
      if ( transformation && !contributesWhileTransformed(owner, transformation) ) continue;
      for ( const m of (attunementLets(owner) ? owner.system?.modifiers : null) ?? [] ) {
        if ( !targetsAny(m, domains) ) continue;
        modifiers.push(new WildPathModifier({...m, source: owner.uuid}));
      }
      modifiers.push(...collectRuleElementModifiers(itemRules(owner), {
        actor: this,
        domains,
        source: documentRuleElementSource(owner, "item"),
        context: {item: owner, ...seen}
      }));
    }

    // What it carries (variant encumbrance: Speed -10 or -20); its other carrying rules are read with its own (grantOwners).
    modifiers.push(...collectRuleElementModifiers(carryingRules(this.system?.carrying), {actor: this, domains, source: null, context: seen}));
    // What its own data gives it (a vehicle's deck: `occupancy.share`).
    modifiers.push(...collectRuleElementModifiers(this.system?.ownRules ?? [], {actor: this, domains, source: null, context: seen}));
    // What its summoner's features give it (summonOwners), what the place it stands in does (placeOwners), the Speeds of the
    // auras around it (standingAuraOwners), and the rest of those auras (game.wildpath.auras) when a roll or defense is read;
    // data preparation leaves the last out.
    for ( const {ruleElements, source} of [...this.summonOwners(), ...this.placeOwners(), ...this.standingAuraOwners(), ...(auras ? this.auraOwners() : [])] ) {
      modifiers.push(...collectRuleElementModifiers(ruleElements, {actor: this, domains, source, context: seen}));
    }

    for ( const effect of this.allApplicableEffects?.() ?? this.effects ) {
      if ( effect.disabled || effect.isSuppressed ) continue;
      for ( const m of effect.system?.modifiers ?? [] ) {
        if ( !targetsAny(m, domains) ) continue;
        modifiers.push(new WildPathModifier({...m, source: effect.uuid}));
      }
      modifiers.push(...collectRuleElementModifiers(hostedRules(effect), {
        actor: this,
        domains,
        source: documentRuleElementSource(effect, "effect"),
        context: {effect, ...seen},
        // A leveled condition (Exhaustion) scales its modifiers by `effect.system.level`.
        bindings: {effect: {system: {level: effect.system?.level ?? null}}}
      }));
    }

    return new WildPathStatistic(domains[0] ?? null, modifiers, {
      context: {
        actor: this,
        actorSystem: this.system,
        item,
        ...seen
      }
    });
  }

  /**
   * The damage profile this creature's own grants give it (resistances, immunities, ...), from its active
   * features, gear and effects. An Action Item's RuleElements describe that Action, so they never apply.
   * @returns {object|null}
   */
  getDamageProfile({token=null}={}) {
    // What its rules' predicates see: its conditions (Starry Form's Resistances), the light its Token stands in (a
    // shadow dragon's Living Shadow, outside Bright Light) and its place (`environment`): the Token its caller names,
    // else its own (an unlinked one's), else one on the viewed Scene. The auras around it count too: a profile is read as
    // damage lands, never while preparing.
    token ??= this.token ?? this.getActiveTokens?.()[0]?.document ?? null;
    const place = token ? {...sunlightContext(token), ...environmentContext(token)} : {};
    const profile = damageProfileFromRuleElements([...grantOwners(this), ...this.auraOwners()], ruleContext(this, place));
    // A vehicle's Damage Threshold, kept with its Hit Points, and what its rules add (`defense.damageThreshold`).
    const damageThreshold = Math.max((Number(this.system?.resources?.health?.damageThreshold) || 0)
      + (Number(this.getStatistic("defense.damageThreshold", {auras: true, context: place}).totalModifier) || 0), 0);
    return damageThreshold ? {...(profile ?? {}), damageThreshold} : profile;
  }

  /**
   * The advantage and disadvantage this creature's features, gear and effects give in `domains` (`RollMode`),
   * plus the acting Action's own. `context` is what their predicates see (`attack.adjacent`, ...).
   * @param {string[]} domains
   * @param {{item?: Item|null, context?: object}} [options]
   */
  getRollModes(domains, {item=null, context={}}={}) {
    // The auras around it too (Aura of Authority): roll modes are read for a roll, never while preparing.
    const owners = [...grantOwners(this), ...this.auraOwners(), ...actingOwners(item, this)];
    // Less those its own rules on this roll take away (`no-disadvantage` on `save.agility`).
    return keptRollModes(rollModesFromRuleElements(owners, {domains, context: ruleContext(this, context)}),
      facts => this.getRollOutcomes(domains, {item, context: {...context, ...facts}}));
  }

  /**
   * The extra damage this creature's features, gear and effects, plus the acting Action's own rules, add in
   * `domains` (`ExtraDamage`). Predicates see the roll's tags and the creature's conditions.
   */
  getExtraDamage(domains, {item=null, tags=[], context={}, attacker=null}={}) {
    // The auras around it too, as its roll modes.
    const owners = [...grantOwners(this), ...this.auraOwners(), ...actingOwners(item, this)];
    // An effect's whose dice are its giver's (`metadata.fromSource`: Inspiring Help's by its sidekick's level), as that
    // creature works them out, the way its added die is (withAddedDice).
    // Two creatures' marks on it bear the same status, so each mark's `fromAttacker` says whether `attacker` gave that one.
    const fromAttacker = context.attack?.fromAttacker ?? {};
    const given = (attacker && Object.keys(fromAttacker).length) ? new Set(effectsFrom(this, attacker).map(effect => effect.id)) : null;
    const contextFor = ({source}) => {
      const other = (given && (source?.type === "effect") && !given.has(source.id))
        ? [...(this.effects ?? [])].find(effect => effect.id === source.id) : null;
      if ( !other ) return context;
      const statuses = new Set(other.statuses ?? []);
      return {...context, attack: {...context.attack,
        fromAttacker: Object.fromEntries(Object.entries(fromAttacker).filter(([id]) => !statuses.has(id)))}};
    };
    return owners.flatMap(owner => extraDamageFromRuleElements([owner], {domains, context: ruleContext(this, {item, tags, ...contextFor(owner)})})).map(entry => {
      const effectId = (entry.metadata?.fromSource && (entry.source?.parent?.type === "effect")) ? entry.source.parent.id : null;
      const giver = effectId ? effectGiverActor([...(this.effects ?? [])].find(effect => effect.id === effectId)) : null;
      if ( !entry.metadata?.fromSource ) return entry;
      const expression = withCounts(entry.expression, {actor: giver ?? this, related: {target: null, ...context.related}});
      return {...entry, expression: giver ? selectTableRows(expression, {actor: giver, actorSystem: giver.system}) : expression};
    });
  }

  /** The proficiencies its features, gear and effects give in any of `domains` (`Proficiency`): `{domains, level}`; all without. */
  getProficiencies(domains) {
    return proficienciesFromRuleElements(grantOwners(this), {domains, context: ruleContext(this)});
  }

  /** The least its damage dice count as in `domains` (`DamageDieMinimum`: Great Weapon Fighting), read as getExtraDamage. */
  getDamageDieMinimums(domains, {item=null, tags=[], context={}}={}) {
    const owners = [...grantOwners(this), ...actingOwners(item, this)];
    return dieMinimumsFromRuleElements(owners, {domains, context: ruleContext(this, {item, tags, ...context})});
  }

  /**
   * The rule (`Forbid`) that bars this creature from an Action with `definition`, or null: its features', gear's and
   * effects' (Spell Taxed, Silenced), and its state's (armor it isn't trained with, Gaseous Form, a transformation).
   */
  forbiddingRule(definition) {
    const compute = () => ownerContributions(grantOwners(this), ruleContext(this, {magicActionThisTurn: requiresContext(this).magicActionThisTurn}));
    // Kept like the immunities: the action bar asks for every Action on each draw.
    const collected = (READING_IMMUNITIES.has(this) || PREPARING.has(this)) ? compute() : cachedRules(this, "actionRules", compute);
    return forbiddingRule([], definition, {actor: this}, collected);
  }

  /**
   * The rule (`Forbid`) that bars this creature from something no Action does, checked by its `tags` where it starts (a
   * rest: `restTags`; a class level: `level-up`), its user told why; or null.
   */
  forbidsActivity(tags) {
    const forbid = this.forbiddingRule({tags});
    if ( forbid ) globalThis.ui?.notifications?.warn?.(noticeText(globalThis.game?.i18n?.format?.(forbid.reason ?? "WILDPATH.REFUSAL.Forbidden",
      {name: this.name ?? "", by: forbid.name ?? ""})));
    return forbid;
  }

  /**
   * The rule (`Unaffected`) that leaves this creature untouched by an Action with `definition`, or null: its features',
   * gear's and effects' (immunity to named spells, or to a school's). `except`: ids of its effects left out; `castLevel`:
   * the level the spell is cast at, where known (actionFacts).
   */
  unaffectingRule(definition, {except=[], castLevel=null}={}) {
    const owners = grantOwners(this).filter(({source}) => !((source?.type === "effect") && except.includes(source.id)));
    return unaffectingRule(owners, definition, ruleContext(this), {castLevel});
  }

  /**
   * The `Suppress` rules its own effects and active Items hold (an Antimagic Field's held effect), read before any other
   * rule: the Items and effects carrying one are found by their rule types alone, never through `isSuppressed` (which
   * reads this), and a creature with none collects nothing. Their predicates do not see its conditions, which may be
   * mid-build when an effect's suppression is read.
   */
  suppressingRules() {
    return cachedRules(this, "suppressors", () => {
      const items = [...(this.items ?? [])].filter(item => (item.type !== "action") && (item.system?.active !== false)
        && (attunementLets(item) || givesUnattuned(item)) && carriesSuppress(item))
        .map(item => ({ruleElements: itemRules(item), source: documentRuleElementSource(item, "item")}));
      const effects = [...(this.allApplicableEffects?.() ?? this.effects ?? [])].filter(effect => !effect.disabled
        && !((effect.parent?.documentName === "Item") && itemEffectSuppressed(effect)) && carriesSuppress(effect))
        .map(effect => ({ruleElements: hostedRules(effect), source: documentRuleElementSource(effect, "effect")}));
      return suppressionsFromRuleElements([...items, ...effects], {actor: this, actorSystem: this.system});
    });
  }

  /** The auras this creature's features, gear and effects give it (`Aura`). */
  getAuras() {
    const compute = () => aurasFromRuleElements(grantOwners(this), ruleContext(this));
    // While its immunities are worked out its conditions all count, so that reading is not kept.
    return READING_IMMUNITIES.has(this) ? compute() : cachedRules(this, "auras", compute);
  }

  /** What its features, gear and effects give the creatures one of its Actions summons (`SummonRules`), by that Action's tags. */
  getSummonRules(tags=[]) {
    return summonRulesFromRuleElements(grantOwners(this), ruleContext(this, {tags}));
  }

  /**
   * The rule owners (`{ruleElements, source}`, named after its summoner's feature) its summoner's `SummonRules` give it,
   * by the tags of the Action that summoned it (its Token's summon link), read live so a feature or level its summoner
   * gains meanwhile counts at once (Bestial Fury on a beast summoned before it). Every rule read includes them (grantOwners).
   */
  summonOwners() {
    return cachedRules(this, "summonOwners", () => {
      // A linked Actor is summoned only as a copy (`summonCopy`): no other one looks through the Scenes for its Tokens.
      const token = (this.token || this.flags?.wildpath?.summonCopy) ? summonTokenOf(this) : null;
      const summoner = summonerFromToken(token);
      if ( !summoner || (summoner === this) ) return [];
      return (summoner.getSummonRules?.(token.flags.wildpath.summon.tags ?? []) ?? [])
        .map(entry => ({ruleElements: entry.rules, source: entry.source?.parent ?? entry.source}));
    });
  }

  /**
   * The rule owners (`{ruleElements, source}`) the Scene and Regions it stands in and the fight it is in give it
   * (adapters/foundry-v14-place-rules.mts). Every rule read includes them (grantOwners), preparing too.
   */
  placeOwners() {
    if ( READING_PLACE.has(this) ) return [];
    const compute = () => {
      READING_PLACE.add(this);
      try { return placeRules(this); } finally { READING_PLACE.delete(this); }
    };
    if ( !PREPARING.has(this) ) return cachedRules(this, "placeOwners", compute);
    // Asked anew each time: an exemption may read what its preparation has not filled in yet (its conditions, its type).
    const owners = compute();
    PREPARED_PLACE.set(this, JSON.stringify(owners));
    return owners;
  }

  /**
   * The rule owners the auras around it give it to stand with (standingAuraRule: a Speed, a limit, a Trigger), beside its
   * place's. Every rule read includes them (grantOwners). While a creature is prepared, as last looked (placeChanged): no
   * Token is asked for another's creature then.
   */
  standingAuraOwners() {
    if ( readingStanding ) return [];
    if ( preparing ) return STANDING_AURAS.get(this) ?? [];
    const compute = () => {
      readingStanding = true;
      try { return globalThis.game?.wildpath?.auras?.ownersFor?.(this, {standing: true}) ?? []; } finally { readingStanding = false; }
    };
    return READING_IMMUNITIES.has(this) ? compute() : cachedRules(this, "standingAuras", compute);
  }

  /** Whether an aura of its own gives such rules, or it was last prepared under one: a move near it may change who has them. */
  hasStandingAura() {
    return ((PREPARED_AURAS.get(this) ?? "[]") !== "[]") || this.getAuras().some(aura => aura.ruleElements.some(standingAuraRule));
  }

  /** Whether it was last prepared under other rules of its place or of auras than it stands under now (refreshPlaceRules prepares it again). */
  placeChanged() {
    const auras = this.standingAuraOwners();
    STANDING_AURAS.set(this, auras);
    if ( JSON.stringify(auras) !== (PREPARED_AURAS.get(this) ?? "[]") ) return true;
    return JSON.stringify(this.placeOwners()) !== (PREPARED_PLACE.get(this) ?? "[]");
  }

  /**
   * How many other creatures fit `filter` around it, or around `around` on its Scene, sides as it sees them (the `creature-count`
   * value and the `creatureCount` predicate: auras' countCreatures); 0 with no Token of its own. Null when that other one has none
   * there, and while its data is prepared: a Token's move prepares nothing again, so nothing prepared may keep the number.
   */
  countCreatures(filter={}, around=this) {
    if ( PREPARING.has(this) ) return null;
    const token = creatureToken(this);
    if ( (around === this) || !token ) return token ? countCreatures(token, filter) : (around === this) ? 0 : null;
    const other = creatureTokens(around).find(entry => entry.parent?.id === token.parent?.id);
    return other ? countCreatures(token, filter, other) : null;
  }

  /**
   * Its size as a step, Tiny 1 to Gargantuan 6 (the `creature-size` value): its Token's now, a one-square Token's own
   * Small or Tiny as its species says. Null while its data is prepared: a Token's resize prepares nothing again.
   */
  sizeStep() {
    if ( PREPARING.has(this) ) return null;
    const token = creatureToken(this) ?? this.prototypeToken;
    if ( !token ) return null;
    const size = foundryTokenCreatureSize(token);
    const species = ((size === "medium") && !token.flags?.wildpath?.size && !this.transformation)
      ? this.items.find(item => item.type === "species")?.system?.size : null;
    return CREATURE_SIZE_ORDER.indexOf(CREATURE_SIZE_ORDER.includes(species) ? species : size) + 1;
  }

  /** Whether a creature it could use an Action from (`actsFrom`) stands on the Scene of one of its Tokens. */
  hasActingOrigin(from) {
    return creatureTokens(this).some(token => actingOrigins(from, token, {user: globalThis.game?.user}).length > 0);
  }

  /** The rule owners (`{ruleElements, source}`) the auras around its Tokens grant it (game.wildpath.auras). */
  auraOwners() {
    const compute = () => globalThis.game?.wildpath?.auras?.ownersFor?.(this) ?? [];
    return READING_IMMUNITIES.has(this) ? compute() : cachedRules(this, "auraOwners", compute);
  }

  /**
   * What this creature's own features, gear and effects let it know of `other` (`Reveal` with `toBearer`: Hunter's Lore
   * on a creature its own Hunter's Mark marks). Their predicates see `other` as `related.target` and the statuses it
   * bears from this creature as `reveal.fromBearer`.
   */
  knownDetailsOf(other) {
    const compute = () => knownDetailsFromRuleElements(grantOwners(this), ruleContext(this, {related: {target: other ?? null},
      reveal: {fromBearer: conditionsFrom(other, this)}}));
    // Kept per other creature like the immunities: the action bar asks once per Action and target on each render.
    return (PREPARING.has(this) || !other?.uuid) ? compute() : cachedRules(this, `known:${other.uuid}`, compute);
  }

  /**
   * The conditions this creature's features, gear and effects make it immune to (`ConditionImmunity`). Those that hold
   * only against some givers (`from`) count when `giver` (an Actor, or a function giving one when first needed) is one:
   * a condition's giver, so Hallow's ward suppresses a Fiend's Charmed and not a bard's. `giving` asks as the condition
   * is being given: a `suppressOnly` immunity then does not count, as it only holds off a condition already given.
   */
  getConditionImmunities(giver=null, {giving=false}={}) {
    if ( READING_IMMUNITIES.has(this) ) return [];
    const preparing = PREPARING.has(this);
    const compute = () => {
      READING_IMMUNITIES.add(this);
      try {
        // An aura around it counts too (Aura of Courage: no Frightened while in its paladin's aura), once it is prepared.
        return conditionImmunitiesFromRuleElements([...grantOwners(this), ...(preparing ? [] : this.auraOwners())],
          ruleContext(this), {byGiver: true});
      } finally {
        READING_IMMUNITIES.delete(this);
      }
    };
    const {conditions, giver: limited} = preparing ? compute() : cachedRules(this, "immunities", compute);
    const counted = giving ? limited.filter(entry => !entry.suppressOnly) : limited;
    const by = counted.length ? ((typeof giver === "function") ? giver() : giver) : null;
    if ( !by ) return conditions;
    return [...new Set([...conditions, ...counted.filter(entry => evaluatePredicate(entry.from, {actor: by, actorSystem: by.system}).ok)
      .flatMap(entry => entry.conditions)])];
  }

  /** The pools this creature's further attacks of an Attack action are paid from (`ExtraAttack`). */
  getExtraAttacks() {
    return extraAttacksFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The attacks its weapon attacks open (`AttackOpening`), the Light property's and Cleave's among them. */
  getAttackOpenings() {
    const light = (globalThis.game?.settings?.get?.("wildpath", "rulesVersion") === "2014") ? LIGHT_ATTACK_2014 : LIGHT_ATTACK;
    return attackOpeningsFromRuleElements([{ruleElements: [light, CLEAVE_ATTACK], source: null}, ...grantOwners(this)], ruleContext(this));
  }

  /**
   * The ways this creature's features, gear and effects work out its Armor Class (`ArmorClass`): `{value, armor}`,
   * and the 2024 unarmored one, 10 + its Agility modifier. They count when its AC is not typed.
   */
  getArmorClasses() {
    return armorClassesFromRuleElements([...grantOwners(this), {ruleElements: [UNARMORED], source: null}], ruleContext(this));
  }

  /** Whether this creature's movement provokes Opportunity Attacks (`AvoidOpportunityAttacks`): `{always, movementModes}`. */
  getOpportunityAttackAvoidance() {
    return opportunityAttackAvoidanceFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /**
   * The outcomes forced on this creature's rolls in `domains` (`RollOutcome`), e.g. automatic failure; with `item`, the
   * acting Action's own rules too, as getExtraDamage reads them (a weapon's maximum dice against an object).
   */
  getRollOutcomes(domains, {item=null, context={}}={}) {
    const owners = [...grantOwners(this), ...actingOwners(item, this)];
    return rollOutcomesFromRuleElements(owners, {domains, context: ruleContext(this, context)});
  }

  /**
   * The situations its rules on a roll in `domains` ask the roller about (`onlyWhen`: "picking a lock"), read as its roll
   * modes are; those said to hold go into the roll's context as `situations`.
   */
  getSituations(domains, {context={}}={}) {
    return situationsFromRuleElements([...grantOwners(this), ...this.auraOwners()], {domains, context: ruleContext(this, context)});
  }

  /** The changes to a d20 test its features, gear and effects let it pay for (`TestOffer`), for the roll's `context`. */
  getTestOffers(context={}) {
    // Every Token is asked on every roll, so its owners are found once (cachedRules).
    const owners = cachedRules(this, "testOfferOwners", () => grantOwners(this));
    return testOffersFromRuleElements(owners, ruleContext(this, context));
  }

  /** Ceilings on this creature's resource maxima (`ResourceCap`): `{action: 0, movement: 0, ...}`. */
  getResourceCaps() {
    // Its conditions too: a cap may hold only while it has one ("While Poisoned, the target can't regain Hit Points").
    return resourceCapsFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The rules that hold a resource to its ceiling (`healing`: why it can't be healed): those with its lowest cap. */
  resourceCapSources(id) {
    const caps = resourceCapEntries(grantOwners(this), ruleContext(this)).filter(cap => cap.resources.includes(id));
    return caps.filter(cap => cap.maximum === Math.min(...caps.map(({maximum}) => maximum)));
  }

  /** Their names, each once, as this client's user may know them: a name or a lang key ("Stunned"). */
  resourceCapNames(id) {
    const {user} = globalThis.game ?? {};
    const scene = creatureToken(this)?.parent;
    return [...new Set(this.resourceCapSources(id).map(cap => shownContributionName(cap, {user, scene})))];
  }

  /**
   * The changes this creature's features, gear and effects make to its ability scores (`AbilityScore`). They see its
   * conditions, which Foundry collects from its effects before its scores are worked out, once per preparation: a score
   * never changes the conditions it was read with, so none can loop.
   */
  getAbilityScoreChanges() {
    return abilityScoreChangesFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The creature types its features, gear and effects make it (`CreatureType`); the last counts, beside those that add one. */
  getCreatureTypes() {
    return creatureTypesFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The links of the creatures its gear and features let it control (`ControlCreature`). */
  controlLinks() {
    return controlLinksFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** What companions it may have (`CompanionLimit`); none is any its GM gives it. */
  companionLimits() {
    return companionLimitsFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The Speeds this creature's grants give (`GrantMovement`), as `{mode, distance}`. */
  getGrantedMovement() {
    // Its conditions too (Stride of the Elements: a Fly and Swim Speed while its Elemental Attunement lasts).
    return grantedMovementFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The senses this creature's grants give (`GrantSense`): `{sense, range}`. */
  getGrantedSenses() {
    // Its conditions too (Echolocation: no Blindsight while Deafened).
    return grantedSensesFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The creatures this one is unseen by, as Invisible to them alone (`Unseen`): a predicate each. */
  getUnseenBy() {
    return unseenByFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The light this creature's grants shed (`GrantLight`): `{bright, dim, angle}`. */
  getGrantedLights() {
    return grantedLightsFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The languages its grants give (`GrantLanguage`): Telepathy's range, Tongues', Comprehend Languages'. */
  getGrantedLanguages() {
    return grantedLanguagesFromRuleElements(grantOwners(this), ruleContext(this));
  }

  /** The resources this creature's grants give (`GrantResource`); each backs its pool of the same id. */
  getGrantedResources() {
    // An Action's own uses (Fire Breath, Second Wind, 3/Day) are a pool it spends: its GrantResource counts, though
    // its other RuleElements only describe that Action. A suppressed Item's pools stay too (sourceSuppressed: its charges
    // are kept state, not its magic, so a field does not empty them nor a rest inside it refill them to 0).
    const transformation = this.transformation;
    const pools = item => ((item.type === "action") ? (item.system?.active !== false)
      : (contributes(item) && sourceSuppressed(item, this) && (!transformation || contributesWhileTransformed(item, transformation))));
    const actions = [...(this.items ?? [])].filter(pools).map(item => ({
      ruleElements: (item.system?.ruleElements ?? []).filter(rule => normalizeRuleElementType(rule?.type) === "GrantResource"),
      source: documentRuleElementSource(item, "item")}));
    // One feature's grant on each of its Actions (Monk's Focus: Flurry of Blows, Patient Defense, Step of the Wind) is
    // one pool, not three: identical grants (the same rule id for the same pool) count once, the largest of them.
    const largest = new Map();
    // Its conditions too: a pool it has only while raging keeps its uses while it is not, with no maximum of its own then.
    // And its weapon actions' uses (the `weaponActions` world setting), which no Item of it names.
    const {game} = globalThis;
    const weaponUses = {ruleElements: weaponActionGrants(this, weaponActionsSetting(game?.settings), key => game?.i18n?.localize(key) ?? key), source: null};
    const grants = grantedResourcesFromRuleElements([...grantOwners(this), ...actions, weaponUses], ruleContext(this));
    const keyOf = grant => (grant.ruleId ? `${grant.ruleId}:${grant.id}` : grant);
    for ( const grant of grants ) {
      const held = largest.get(keyOf(grant));
      if ( !held || ((Number(grant.maximum) || 0) > (Number(held.maximum) || 0)) ) largest.set(keyOf(grant), grant);
    }
    return [...largest.values()];
  }

  /**
   * What players see the pools of its unidentified Items called, by pool id; none on a GM's client, unless it writes what
   * players read (`forPlayers`).
   */
  hiddenPoolNames(forPlayers=globalThis.game?.user?.isGM === false) {
    if ( !forPlayers ) return new Map();
    return new Map([...(this.items ?? [])].flatMap(item => {
      const shown = unidentifiedName(item);
      return (shown === null) ? [] : (item.system?.ruleElements ?? []).filter(rule => normalizeRuleElementType(rule?.type) === "GrantResource")
        .map(({id, data}) => [String(data?.resourceId ?? data?.resource ?? data?.id ?? id).replaceAll("{item}", item.id), shown]);
    }));
  }

  /**
   * The pools this creature's grants need that `pools` (stored source) lacks, each starting full (or at its `current`);
   * not one whose start is rolled (rolledPoolsMissing). A pool stays when its grant goes; with nothing granting it, its
   * maximum falls back to its own base.
   */
  grantedPoolsMissing(pools) {
    const known = new Set(pools.map(pool => pool.id));
    return this.getGrantedResources().flatMap(grant => {
      if ( known.has(grant.id) ) return [];
      known.add(grant.id);
      // One whose start is rolled waits for its roll (rolledPoolsMissing).
      if ( grant.roll ) return [];
      // A grant may start its pool empty (`current: 0`, Multiattack's attacks).
      return [grantedPool(grant, grant.current ?? grant.maximum)];
    });
  }

  /**
   * The grants whose pool's start is rolled (`GrantResource` `current` with dice): on any Item the creature holds, worn and
   * attuned or not, so a Helm of Brilliance's gems are rolled when it lands on the creature (owner question Q92 (c)
   * default), and its active grants (an effect's).
   */
  rolledGrants() {
    const held = [...(this.items ?? [])].map(item => ({ruleElements: (item.system?.ruleElements ?? [])
      .filter(rule => normalizeRuleElementType(rule?.type) === "GrantResource"), source: documentRuleElementSource(item, "item")}));
    return [...this.getGrantedResources(), ...grantedResourcesFromRuleElements(held, ruleContext(this))]
      .filter(grant => grant.roll);
  }

  /**
   * The pools of its rolled grants (rolledGrants) that `pools` (stored source) lacks, each rolled once now by the dice
   * policy, its card whispered to the GM. A roll closed unrolled stores nothing: it is asked again at the next sync.
   * An Item handed over brings its count (the sheet's _onDropItem stores it first), so nothing is rolled again.
   * @returns {Promise<object[]>} the pools to store
   */
  async rolledPoolsMissing(pools) {
    const known = new Set(pools.map(pool => pool.id));
    const rolled = [];
    const hiddenNames = this.hiddenPoolNames();
    for ( const grant of this.rolledGrants() ) {
      if ( known.has(grant.id) ) continue;
      known.add(grant.id);
      const label = hiddenNames.get(grant.id) ?? grant.label;
      const result = await rollAmount(grant.roll, {actor: this, actorSystem: this.system},
        game.i18n.format("WILDPATH.ROLL.Whose", {name: this.name, roll: label}));
      if ( !result ) continue;
      const pool = grantedPool(grant, Math.max(result.total, 0));
      rolled.push(pool);
      if ( result.rolls.length ) await result.rolls[0].toMessage({speaker: ChatMessage.getSpeaker({actor: this}),
        flavor: foundry.utils.escapeHTML(game.i18n.format("WILDPATH.RESOURCES.Rolled", {name: label, amount: pool.value}))}, {messageMode: "gm"});
    }
    return rolled;
  }

  /** The queue of rolled starts (storeRolledPools): one at a time, each reading the pools the one before it stored. */
  #rollSync = Promise.resolve();

  /**
   * Roll and store the starts its rolled grants lack (rolledPoolsMissing). Their prompts are answered outside the
   * record-sync queue, so a spend or a turn's refill on this creature never waits on one; only the write is queued, and
   * it skips a pool stored or no longer granted meanwhile (its Item gone while the prompt was open). The rolls queue among
   * themselves, so a sync begun while a prompt is open does not ask for the same pool again.
   * @returns {Promise<void>} once they are stored
   */
  storeRolledPools() {
    this.#rollSync = this.#rollSync.then(async () => {
      const rolled = await this.rolledPoolsMissing(this.toObject(true).system.pools ?? []);
      if ( !rolled.length ) return;
      await this.addPools(() => {
        const granted = new Set(this.rolledGrants().map(grant => grant.id));
        return rolled.filter(pool => granted.has(pool.id));
      });
    }).catch(error => console.error("Wild Path | A rolled pool could not be stored.", error));
    return this.#rollSync;
  }

  /** The queue of record syncs and the Actor's own pool writes: one at a time, each from the stored data the one before it left. */
  #recordSync = Promise.resolve();

  /**
   * Store what its Items and effects make of it: its class records (levels, Hit Dice, spellcasting, subclasses, G8) when
   * `classes` (a class or subclass Item changed; a creature with no such Items keeps the records it was given), with the
   * class pools the data model's `_preUpdate` adds to that write, then any pool a grant newly needs (`GrantResource`),
   * and, after a deletion (`prune`), drop the pools nothing names any more. Syncs run one after another, so no write
   * starts from a stale copy of the pools. What `deleted` Items added to its ability scores is taken off first. Its rolled starts are rolled beside the queue (storeRolledPools).
   * @returns {Promise<void>} once this sync (and every one before it) and its rolled starts are stored
   */
  syncItemRecords({classes=false, prune=false, deleted=[]}={}) {
    this.#recordSync = this.#recordSync.then(async () => {
      const lost = Object.entries(increasesOf(deleted));
      if ( lost.length ) {
        const {abilities} = this.toObject(true).system;
        await this.update(Object.fromEntries(lost.filter(([key]) => abilities?.[key])
          .map(([key, value]) => [`system.abilities.${key}.value`, Math.max(abilities[key].value - value, 0)])));
      }
      // Its class records first (their pools come with them), so a granted pool is sized at its new level (a
      // Proficiency Bonus of uses), then full.
      const records = classes ? classRecordsFromItems([...this.items]) : null;
      if ( records && (JSON.stringify(this.toObject(true).system.classes ?? []) !== JSON.stringify(records)) ) {
        await this.update({"system.classes": records});
      }
      const pools = this.toObject(true).system.pools ?? [];
      const missing = this.grantedPoolsMissing(pools);
      if ( missing.length ) await this.update({"system.pools": [...pools, ...missing]});
      if ( prune ) await pruneActorPools(this);
      // An unlinked Token keeps its own stored pools (its delta), so a pool its base Actor's new Item grants never reaches
      // it on its own: each one this user may update syncs too (Foundry has already refreshed its synthetic Items), its
      // queued writes awaited here, not its rolled starts' prompts (storeRolledPools).
      if ( !this.isToken ) for ( const token of this.getDependentTokens?.({concreteOnly: true}) ?? [] ) {
        if ( !token.actorLink && token.actor?.isOwner && token.actor.syncItemRecords ) {
          void token.actor.syncItemRecords({classes, prune});
          await token.actor.recordsSettled();
        }
      }
    }).catch(error => console.error("Wild Path | Actor records could not be stored.", error));
    const synced = this.#recordSync;
    return Promise.all([synced, this.storeRolledPools()]).then(() => {});
  }

  /**
   * Store the pools `choose` returns that it has none of yet, in the record-sync queue: `choose` is asked when the write's
   * turn comes.
   * @param {() => object[]} choose
   */
  addPools(choose) {
    const write = this.#recordSync.then(async () => {
      const pools = this.toObject(true).system.pools ?? [];
      const missing = choose().filter(pool => !pools.some(entry => entry.id === pool.id));
      if ( missing.length ) await this.update({"system.pools": [...pools, ...missing]});
    });
    this.#recordSync = write.catch(() => {}); // its caller has the error; later syncs still run
    return write;
  }

  /** Once every record sync and pool write so far is stored (a level-up reads the pools after its class's). */
  recordsSettled() {
    return this.#recordSync;
  }

  /**
   * Write `values` ({poolId: value}) onto its stored pools, with any other `updates`, as one update in the record-sync
   * queue: after every sync already started (a pool a just-created effect grants is kept), before any started meanwhile
   * (which then reads this write). The pools are read when its turn comes, so prompts awaited while working out `values`
   * leave nothing stale; a pool no longer stored is skipped. V14 ArrayFields are replaced whole, so the stored source
   * (`toObject(true)`: no prepared maxima or modifier bonuses) is written back with only these values changed.
   * Never call it from inside a record sync (it would wait on itself).
   * @param {Record<string, number>} [values]
   * @param {object} [updates]
   * @param {object} [operation]  The update's options (`{wildpath: {hitDice: true}}`: a rest's Hit Point Dice).
   * @returns {Promise<object>} what was written ({} when nothing)
   */
  updatePools(values={}, updates={}, operation={}) {
    const write = this.#recordSync.then(async () => {
      const written = {...updates};
      if ( !foundry.utils.isEmpty(values) ) written["system.pools"] = this.toObject(true).system.pools
        .map(pool => (Object.hasOwn(values, pool.id) ? {...pool, value: values[pool.id]} : pool));
      if ( !foundry.utils.isEmpty(written) ) await this.update(written, operation);
      return written;
    });
    this.#recordSync = write.catch(() => {}); // its caller has the error; later syncs still run
    return write;
  }

  /**
   * An Actor created holding a pool whose start is rolled (an import carrying a Necklace of Fireballs, or an effect's
   * grant) rolls it now, which its synchronous `_preCreate` cannot (storeRolledPools; with none, nothing is written).
   * @inheritDoc
   */
  _onCreate(data, options, userId) {
    super._onCreate(data, options, userId);
    if ( userId === globalThis.game?.user?.id ) void this.storeRolledPools();
  }

  /** @inheritDoc */
  _onCreateDescendantDocuments(parent, collection, documents, data, options, userId) {
    super._onCreateDescendantDocuments(parent, collection, documents, data, options, userId);
    if ( userId === globalThis.game?.user?.id ) void this.syncItemRecords({classes: documents.some(isClassDocument)});
  }

  /** @inheritDoc */
  _onUpdateDescendantDocuments(parent, collection, documents, changes, options, userId) {
    super._onUpdateDescendantDocuments(parent, collection, documents, changes, options, userId);
    if ( userId === globalThis.game?.user?.id ) void this.syncItemRecords({classes: documents.some(isClassDocument)});
  }

  /** @inheritDoc */
  _onDeleteDescendantDocuments(parent, collection, documents, ids, options, userId) {
    super._onDeleteDescendantDocuments(parent, collection, documents, ids, options, userId);
    if ( userId === globalThis.game?.user?.id ) void this.syncItemRecords({classes: documents.some(isClassDocument), prune: true, deleted: documents});
  }

  /**
   * V14 drops an effect written while it is suppressed from the registry that ends effects, and takes it back only when it is
   * written again: without this, a Bless outliving an Antimagic Field would never end. What suppresses one (an effect, an Item) is
   * on this creature. shortcut: not an aura's immunity (Aura of Courage), which changes no document here; watch it if one lingers.
   * @inheritDoc
   */
  _onEmbeddedDocumentChange() {
    super._onEmbeddedDocumentChange();
    const {registry} = globalThis.foundry.documents.ActiveEffect;
    for ( const effect of [...this.effects, ...[...this.items].flatMap(item => [...item.effects])] ) {
      if ( effect.isExpiryTrackable && !registry.has(effect) ) registry.add(effect);
    }
  }

  /**
   * Make this creature a companion, summon or sidekick of `controllers` (Actors or their uuids). Every Player
   * who owns one of them controls it; an empty list frees it. A Player's change is made by the active GM.
   * @param {{controllers: Array<Actor|string>, kind?: "companion"|"summon"|"sidekick"}} options
   */
  async setCompanion({controllers=[], kind}={}) {
    const companions = globalThis.game?.wildpath?.companions;
    if ( !companions ) throw new Error("The Wild Path runtime is not ready.");
    return companions.setControllers(this, {kind, controllers: controllers.map(entry => (typeof entry === "string" ? entry : entry?.uuid))});
  }

  /* -------------------------------------------- */
  /*  Transformations                              */
  /* -------------------------------------------- */

  /** Its first controller's proficiency bonus, for a companion, summon or sidekick (`controller-proficiency-bonus`). */
  get controllerProficiencyBonus() {
    const ref = this.system?.companion?.controllers?.[0];
    const controller = ref ? globalThis.fromUuidSync?.(ref) : null;
    return (controller && (controller !== this)) ? actorProficiencyBonus(controller) : null;
  }

  /** The active transformation, if any: `{effect, policy}` from an enabled effect that names a form. */
  get transformation() {
    for ( const effect of this.effects ) {
      const policy = effect.flags?.wildpath?.transformation;
      if ( policy?.formRef && !effect.disabled ) return {effect, policy};
    }
    return null;
  }

  /**
   * How far, in feet, the Token a possession rides with stands from its body's Token (`transform.inPlace`: `tokenUuid`
   * and `formTokenUuid`), between their spaces; null without that record, or with either Token gone or on another
   * Scene. Read as `form.distance` (Magic Jar's 100-foot checks; a homebrew
   * tether to a puppet body).
   */
  // shortcut: a record whose Tokens cannot be measured reads null, not "far", so an `atMost` check fails but an
  // `atLeast` one ("dies past 100 feet") never fires; upgrade when Magic Jar's death checks (MJ1) are converted.
  get formDistance() {
    const place = this.transformation?.policy?.inPlace;
    const [token, body] = [place?.tokenUuid, place?.formTokenUuid].map(uuid => (uuid ? globalThis.fromUuidSync?.(uuid) : null));
    return (token && body && (token.parent === body.parent)) ? tokenDistance(token, body) : null;
  }

  /**
   * Take a form: the creature uses the form's listed statistics (the physical abilities, Armor Class and
   * speed by default) and gains copies of its features and Actions, while keeping its own features and the
   * Item types it keeps (features and gear by default). Any earlier transformation ends first.
   * 2024 Polymorph: `temporaryHealth` Temporary Hit Points (the form's Hit Points), the transformation ending once
   * they are gone (`untilTemporaryHealthLost`), and with its caster's concentration (`concentrationRef`, and
   * `concentrationOrigin`, the Item that cast it, which still names the caster once that Token is gone).
   * @param {Actor} form
   * A `duration` (`{value, units}`: Wild Shape's hours) ends it when it runs out, as V14 expires effects.
   * 2024 Shapechange keeps its spellcasting (`keepsSpellcasting`), and its Temporary Hit Points vanish when it ends
   * without ending it when they are gone.
   * A `status` (Wild Shape's `wild-shape`) is its creature's while the form lasts, for whatever is gated on it.
   * `copies` lists the form's Item types it gets copies of (its features and Actions by default; none for a
   * possession that keeps its own game statistics).
   * `hitPoints: "form"` (a possession) makes the form's Hit Points its creature's: its own are kept on the
   * transformation (`hitPoints.own`) with the form's maximum (`hitPoints.max`, which preparation reads), and the form's
   * current ones are written onto it. Ending it gives the form back what is left (`releaseForm`).
   * `hitPoints: "fresh"` gives it as many Hit Points as the form's maximum, a pool of its own that no other creature shares:
   * ending it (or losing them all) gives its own back, and the form, a stat block, is never written to.
   * `inPlace` (a possession whose creature stands in its body's place: `{tokenUuid, formTokenUuid, formEffectGroup,
   * from}`) is stored as it is, for the ending to trade the two Tokens back and end that group (`releasePlace`).
   * @param {{takes?: string[], keepItemTypes?: string[], temporaryHealth?: number, untilTemporaryHealthLost?: boolean,
   *   concentrationRef?: string, concentrationOrigin?: string|null, concentrationCast?: string|null, duration?: {value: number, units: string}|null, keepsSpellcasting?: boolean,
   *   status?: string|null, copies?: string[], hitPoints?: "form"|"fresh"|null,
   *   inPlace?: {tokenUuid: string|null, formTokenUuid: string|null, formEffectGroup: string|null,
   *     from: {x: number, y: number}|null}|null}} [policy]
   * @returns {Promise<ActiveEffect>}
   */
  async transform(form, {takes=DEFAULT_FORM_STATISTICS, keepItemTypes=DEFAULT_KEPT_ITEM_TYPES, temporaryHealth=0,
    untilTemporaryHealthLost=false, concentrationRef=null, concentrationOrigin=null, concentrationCast=null, duration=null, keepsSpellcasting=false, status=null,
    copies: copiedTypes=DEFAULT_COPIED_ITEM_TYPES, hitPoints=null, inPlace=null}={}) {
    if ( this.transformation ) await this.revertTransformation({ended: false});
    // The creature's Tokens take the form's size; each one's own is kept to restore on revert.
    const tokens = tokensOf(this);
    const size = {width: form.prototypeToken?.width ?? 1, height: form.prototypeToken?.height ?? 1};
    const existingTemporaryHealth = Number(this.system.resources?.health?.temp) || 0;
    const own = this.system.resources?.health;
    const body = form.system?.resources?.health;
    const fresh = hitPoints === "fresh";
    const [effect] = await this.createEmbeddedDocuments("ActiveEffect", [{
      name: game.i18n.format("WILDPATH.TRANSFORMATION.Effect", {form: form.name}), type: "effect", system: {}, img: form.img,
      ...(status ? {statuses: [status]} : {}),
      flags: {wildpath: {transformation: {formRef: form.uuid, takes: [...takes], keepItemTypes: [...keepItemTypes],
        statistics: formOverrides(form.toObject(true).system, takes),
        tokenSizes: tokens.map(token => ({uuid: token.uuid, width: token.width, height: token.height})),
        // The form's own Hit Points, which healing in it restores (2014 Wild Shape).
        ...(untilTemporaryHealthLost ? {untilTemporaryHealthLost: true, formHealth: temporaryHealth} : {}),
        // The Temporary Hit Points the form gave, only if they replaced a smaller pool: a larger one is another source's.
        ...((temporaryHealth > existingTemporaryHealth) ? {temporaryHealthVanishes: temporaryHealth} : {}),
        ...(keepsSpellcasting ? {keepsSpellcasting: true} : {}),
        // The form's maximum is stored, not read: a Token's Actor can't be read while the world loads.
        ...(((hitPoints === "form") || fresh) ? {hitPoints: {...(fresh ? {fresh: true} : {}), own: {value: Number(own?.value) || 0, temp: Number(own?.temp) || 0},
          max: Number(body?.max) || 0}} : {}),
        ...(inPlace ? {inPlace: {...inPlace}} : {})},
      // It ends with its caster's concentration (sustainedEffects), as a lasting area's marker does.
      ...(concentrationRef ? {conditionEffect: {concentration: {sourceRef: concentrationRef,
        ...(concentrationOrigin ? {originRef: concentrationOrigin} : {}), ...(concentrationCast ? {cast: concentrationCast} : {})}}} : {})}},
      ...(duration ? {duration: {value: duration.value, units: duration.units}} : {})
    }]);
    if ( temporaryHealth > 0 ) await this.update({"system.resources.health.temp": Math.max(existingTemporaryHealth, temporaryHealth)});
    // The body names the possession holding it, written by the GM (a possession comes from an Action's afterCompleted), so
    // an effect a player writes on its own creature cannot point the GM's hand-back at another (giveFormBack, releasePlace).
    if ( (hitPoints === "form") || inPlace ) await form.update({"flags.wildpath.possessedBy": possessionMark(this, effect)});
    // Taking the body's Hit Points is no healing (Chill Touch on the creature does not stop it).
    if ( (hitPoints === "form") || fresh ) await this.update({"system.resources.health.value": Number(fresh ? body?.max : body?.value) || 0,
      "system.resources.health.temp": fresh ? 0 : Number(body?.temp) || 0}, {wildpath: {notHealing: true}});
    // A pure resize is a "displace" movement in V14; the movement authority approves it without cost.
    for ( const token of tokens ) {
      if ( (token.width !== size.width) || (token.height !== size.height) ) await token.move([{...size, action: "displace"}]);
    }
    // Not one that puts others in its creature's place (an ooze's Split): it would delete the Token of whoever turned into it.
    const copies = form.items.filter(entry => copiedTypes.includes(entry.type) && !entry.system?.definition?.summon?.replacesSource).map(entry => {
      const data = entry.toObject();
      delete data._id;
      foundry.utils.setProperty(data, "flags.wildpath.transformedBy", effect.id);
      return data;
    });
    if ( copies.length ) await this.createEmbeddedDocuments("Item", copies);
    return effect;
  }

  /** End the active transformation: the form's copied features and Actions go with its effect. `ended: false`: another form follows. */
  async revertTransformation({ended=true}={}) {
    const active = this.transformation;
    if ( !active ) return false;
    await this.deleteTransformationCopies(active.effect.id, null, {ended});
    await active.effect.delete();
    return true;
  }

  /**
   * A `hitPoints: "form"` transformation being deleted, on the client deleting it (`WildPathActiveEffect.
   * _preDeleteOperation`), awaited before the deletion: the creature gets its own Hit Points back, so whoever ends it (a
   * revert, the sheet, a concentration ending, a new transform) goes on with the creature restored, and the form gets
   * what is left of them when this client owns it.
   * @param {ActiveEffect} effect  the transformation effect about to be deleted
   * @returns {Promise<{value: number, temp: number}|null>} the Hit Points left that this client could not give the form
   *   (it does not own it, or can't find it), for the active GM's `deleteActiveEffect` hook (`giveFormBack`)
   */
  async releaseForm(effect) {
    const own = effect?.flags?.wildpath?.transformation?.hitPoints?.own;
    if ( !own ) return null;
    // Its stored Hit Points, read before its own are written back.
    const health = this._source?.system?.resources?.health ?? this.system.resources?.health;
    const left = {value: Number(health?.value) || 0, temp: Number(health?.temp) || 0};
    await this.update({"system.resources.health.value": own.value, "system.resources.health.temp": own.temp},
      {wildpath: {notHealing: true}});
    if ( effect.flags.wildpath.transformation.hitPoints.fresh ) return null;
    const form = await globalThis.fromUuid?.(effect.flags.wildpath.transformation.formRef);
    if ( !form?.isOwner ) return left;
    await this.giveFormBack(effect, left, form);
    return null;
  }

  /**
   * A `hitPoints: "form"` form gets back the Hit Points its creature left it, as no healing; one that is gone is told to
   * the GM. `releaseForm` calls it for a form its client owns, the active GM's `deleteActiveEffect` hook otherwise.
   * @param {ActiveEffect} effect  the ending transformation effect
   * @param {{value: number, temp: number}} left
   * @param {Actor|null} [form]  the form, when already found
   */
  async giveFormBack(effect, left, form=undefined) {
    const formRef = effect?.flags?.wildpath?.transformation?.formRef;
    form ??= await globalThis.fromUuid?.(formRef);
    if ( !form ) return void gmNotice("WILDPATH.NOTICE.FormGone", {name: this.name ?? ""}, formRef);
    if ( !possesses(form, this, effect) ) return;
    await form.update({"system.resources.health.value": left.value, "system.resources.health.temp": left.temp},
      {wildpath: {notHealing: true}});
    await this.giveFormConditions(effect, form);
  }

  /**
   * What was laid on a `hitPoints: "form"` creature while it rode its body (created after the possession began) is the
   * body's, as its Hit Points are: every condition (a bite's Prone, a Hold Person's Paralyzed) and every custom effect
   * another creature gave it (a Slow's Slowed, a Ray of Enfeeblement); each moves to the body as it is (its source, DC
   * and concentration kept) as no new application (no `effect.applied`) and leaves the creature as no ending. Its own
   * from before, and the custom effects it gave itself (its own Bless), stay with it.
   * @param {ActiveEffect} effect  the ending transformation effect
   * @param {Actor} form  the body, which names this possession
   */
  // shortcut: an effect updated in place during the ride (a level added to an Exhaustion from before, a same-source
  // condition refreshed) stays with the creature, and a stacking condition the body already has gets a second effect, not
  // added levels; split and merge levels when a ridden body is seen to gain them.
  async giveFormConditions(effect, form) {
    const since = Number(effect?._stats?.createdTime) || 0;
    const own = new Set(effectsFrom(this, this, globalThis.game, {disabled: true}));
    const given = each => {
      const flag = each.flags?.wildpath?.conditionEffect;
      return !!(flag?.sourceRef ?? flag?.originRef) && !own.has(each);
    };
    const laid = [...(this.effects ?? [])].filter(each => (each.id !== effect.id)
      && ((Number(each._stats?.createdTime) || 0) > since) && ((each.type === "condition") || given(each)));
    if ( !since || !laid.length ) return;
    await form.createEmbeddedDocuments("ActiveEffect", laid.map(each => {
      const data = each.toObject();
      delete data._id;
      return data;
    }), {wildpath: {applied: false}});
    await this.deleteEmbeddedDocuments("ActiveEffect", laid.map(each => each.id), {wildpath: {ended: false}});
  }

  /**
   * A possession that stood its body aside (`transform.inPlace`) ending, on the active GM only: the creature's Token and
   * the body's trade places back, the body's Token having held the spot the creature left (the Action's `swap` traded
   * them), then the effects that use gave the body (`formEffectGroup`, effectGroupKey: its soul in the vessel and the
   * status that hid it) end as an ordinary ending, so their `effect.ended` Triggers run and the body reappears where it
   * now stands. The creature's Tokens get their own size back first, however it ends, so the swap judges its own
   * footprint. They are traded back only if the body's Token still stands where the creature started (`from`): a forward
   * swap that was refused or never ran (a failed check) leaves each where it is. A swap refused (a creature stands where
   * the creature left) is told to the GM; the effects still end. Nothing at all unless the body names this possession
   * (`flags.wildpath.possessedBy`, written by `transform`).
   * @param {ActiveEffect} effect  the ending transformation effect
   */
  async releasePlace(effect) {
    const transformation = effect?.flags?.wildpath?.transformation;
    const place = transformation?.inPlace;
    if ( !place ) return;
    const [token, formToken] = [place.tokenUuid, place.formTokenUuid].map(uuid => (uuid ? globalThis.fromUuidSync?.(uuid) : null));
    const form = formToken?.actor ?? await globalThis.fromUuid?.(transformation.formRef);
    // Only a body this possession holds, and only this creature's own Tokens (the effect's flags are its owner's to edit).
    if ( !possesses(form, this, effect) ) return;
    await restoreTokenSizes(transformation, this);
    const traded = Boolean(place.from) && (formToken?.x === place.from.x) && (formToken?.y === place.from.y);
    if ( (token?.actor?.uuid === this.uuid) && traded && !(await swapTokens(token, formToken)) ) {
      gmNotice("WILDPATH.NOTICE.FormPlaceTaken", {name: this.name ?? ""}, place);
    }
    if ( !place.formEffectGroup ) return;
    const ended = [...(form?.effects ?? [])].filter(each => effectGroupKey(each) === place.formEffectGroup).map(each => each.id);
    if ( ended.length ) await form.deleteEmbeddedDocuments("ActiveEffect", ended);
  }

  /**
   * Remove the Items a transformation copied from its form, and give the creature's Tokens their size back. `ended` false
   * is no ending of the form (another follows, it is taken back): a creature it held in the air does not fall.
   */
  async deleteTransformationCopies(effectId, deletedEffect=null, {ended=true}={}) {
    const effect = deletedEffect ?? this.effects.get(effectId) ?? null;
    // 2024 Polymorph and Shapechange: Temporary Hit Points left from the form vanish when it ends. The form's only
    // shrink, so a pool above what it gave came from elsewhere (False Life cast in a Shapechanged form) and stays.
    // shortcut: a smaller replacement pool cast in the form is cleared too; track each pool's source to tell them apart.
    const policy = effect?.flags?.wildpath?.transformation;
    const temp = Number(this.system.resources?.health?.temp) || 0;
    if ( temp && (policy?.untilTemporaryHealthLost || (temp <= (Number(policy?.temporaryHealthVanishes) || 0))) ) {
      await this.update({"system.resources.health.temp": 0}, {wildpath: {reverting: true}});
    }
    await restoreTokenSizes(effect?.flags?.wildpath?.transformation);
    // Last: a flyer falls as they go, and a resize would stop its Token on the way down.
    const copies = this.items.filter(entry => entry.flags?.wildpath?.transformedBy === effectId).map(entry => entry.id);
    // A copy going is no ending of the enchantments it carried (their own creators' `effect.ended`).
    if ( copies.length ) await this.deleteEmbeddedDocuments("Item", copies, {wildpath: {ended: false, formEnded: ended}});
  }

  /* -------------------------------------------- */
  /*  Resources                                    */
  /* -------------------------------------------- */

  /**
   * Read a resource pool (built-in or custom) by id.
   * @param {string} id
   * @returns {{base: number, bonus: number, max: number, value: number, recovery: string}|null}
   */
  getResource(id) {
    return this.system.getResource?.(id) ?? null;
  }

  /* -------------------------------------------- */

  /**
   * Can this Actor currently afford the given map of resource deltas (positive numbers = cost)?
   * @param {Record<string, number>} costs
   * @returns {boolean}
   */
  canAfford(costs) {
    return Object.entries(costs).every(([id, amount]) => {
      const resource = this.getResource(id);
      return resource && (resource.value >= amount);
    });
  }

  /* -------------------------------------------- */

  /**
   * Spend (or restore, with negative amounts) a single resource pool, clamped to [0, max].
   * For a direct change: an Action's payment is planned by ResourceResolver and committed with the Action.
   * @param {string} id
   * @param {number} amount        Positive to spend, negative to restore.
   * @param {object} [options]
   * @param {boolean} [options.force=false]   Allow going into a negative/insufficient state.
   * @returns {Promise<boolean>}   Whether the change was applied.
   */
  async spendResource(id, amount, {force=false}={}) {
    return this.spendResources({[id]: amount}, {force});
  }

  /* -------------------------------------------- */

  /**
   * Spend multiple resources atomically: validates affordability for all deltas first (unless
   * forced), then applies every change in a single Actor update. Never awaited from inside a record sync (updatePools).
   * @param {Record<string, number>} costs
   * @param {object} [options]
   * @param {boolean} [options.force=false]
   * @returns {Promise<boolean>}
   */
  async spendResources(costs, {force=false}={}) {
    if ( !force && !this.canAfford(costs) ) return false;
    const updates = {};
    const values = {};
    for ( const [id, amount] of Object.entries(costs) ) {
      const resource = this.getResource(id);
      if ( !resource ) continue;
      const value = Math.clamp(resource.value - amount, 0, resource.max);
      if ( id in this.system.resources ) updates[`system.resources.${id}.value`] = value;
      else values[id] = value;
    }
    if ( foundry.utils.isEmpty(updates) && foundry.utils.isEmpty(values) ) return false;
    await this.updatePools(values, updates);
    return true;
  }

  /* -------------------------------------------- */
  /*  Actions                                      */
  /* -------------------------------------------- */

  /** @inheritDoc Every client hears this as world time or the combat moves on: an open sheet says how long is left. */
  async onUpdateEffectDurations(effects, event, context) {
    await super.onUpdateEffectDurations?.(effects, event, context);
    // Never under someone typing in it, which a redraw would throw away: the next redraw catches up.
    const editing = Object.values(this.apps ?? {}).some(app => app.element?.querySelector?.("prose-mirror[open], input:focus, textarea:focus"));
    if ( !editing ) this.render?.(false);
  }

  /**
   * Can this Actor currently use the given Action item (sufficient resources available)?
   * @param {Item} action   An Item of type "action".
   * @param {object} [options]
   * @param {object} [options.policies]
   * @returns {boolean}
   */
  canUseAction(action, {policies={}}={}) {
    return resolveActorResourcePayment({
      actorSystem: this.system,
      cost: action.system.getActivationCost(),
      action: {id: action.id, type: action.type, name: action.name, tags: action.system.tags ?? []},
      policies
    }).ok;
  }

  /* -------------------------------------------- */
  /*  Turn / Combat                                 */
  /* -------------------------------------------- */

  /**
   * The pools a grant's `atTurnStart` or `atEveryTurn` gives another value now, worked out from the creature as it is and
   * kept between 0 and the pool's maximum.
   * @param {"atTurnStart"|"atEveryTurn"} key
   * @returns {Record<string, number>}
   */
  #poolsSetBy(key) {
    const values = {};
    for ( const grant of this.getGrantedResources().filter(entry => entry[key] != null) ) {
      const pool = this.system.pools.find(entry => entry.id === grant.id);
      if ( !pool ) continue;
      const amount = Number.isFinite(grant[key]) ? {ok: true, value: grant[key]}
        : evaluateValueExpression(grant[key], {actor: this, actorSystem: this.system});
      if ( !amount.ok ) {
        console.warn(`Wild Path | ${this.name}: what ${grant.label} holds as a turn starts can't be worked out`, amount);
        continue;
      }
      const value = Math.min(Math.max(Math.floor(amount.value), 0), pool.uncapped ?? pool.max);
      if ( value !== (this._source?.system?.pools?.find(entry => entry.id === grant.id)?.value ?? pool.value) ) values[grant.id] = value;
    }
    return values;
  }

  /** What a turn's start sets its pools to: a once-a-turn pool full, a Multiattack's empty, one with its own `atTurnStart` to that. */
  turnPoolValues() {
    const values = {};
    for ( const resource of this.system.pools ) if ( resource.recovery === "turn" ) values[resource.id] = resource.uncapped ?? resource.max;
    // Multiattack's attacks last only the turn it is used.
    for ( const grant of this.getGrantedResources().filter(entry => entry.emptiesAtTurnStart) ) {
      const pool = this.system.pools.find(entry => entry.id === grant.id);
      if ( pool && (values[grant.id] ?? pool.value) ) values[grant.id] = 0;
    }
    return Object.assign(values, this.#poolsSetBy("atTurnStart"));
  }

  /** What a turn's start gives back (its counters and pools), with any other `updates`; also as its encounter ends. */
  async refillTurn() {
    const updates = {};
    for ( const [id, resource] of Object.entries(this.system.resources) ) {
      if ( resource.recovery !== "turn" ) continue;
      updates[`system.resources.${id}.value`] = resource.max;
      // Nothing is spent yet: a counter's refill doesn't depend on caps its last turn's spending set (Daze).
      if ( "spent" in resource ) updates[`system.resources.${id}.spent`] = 0;
    }
    return this.updatePools(this.turnPoolValues(), updates);
  }

  /** Set the pools it has anew on every turn, its own or another's (`atEveryTurn`: a Marilith's Reaction). */
  async startAnyTurn() {
    const values = this.#poolsSetBy("atEveryTurn");
    if ( !foundry.utils.isEmpty(values) ) await this.updatePools(values);
  }

  /**
   * Reset every resource pool flagged `recovery: "turn"` back to its maximum (Action, Bonus
   * Action, Reaction, Movement by default, plus any custom pool sharing that recovery cadence).
   * This is only a managed Combat turn-start operation; callers must provide the committed
   * Combat, incoming Combatant, Foundry turn context, and semantic turn-start events.
   * `again`: this start already ran this round (the order was stepped back and forward), so nothing is rolled for Recharge
   * and its conditions deal no damage a second time.
   * @returns {Promise<object>}
   */
  async startTurn({combat=null, combatant=null, context=null, events=[], again=false}={}) {
    const validation = validateTurnRecoveryContext({
      actor: this,
      combat,
      combatant,
      context,
      events
    });
    if ( !validation.ok ) return validation;

    const updates = await this.refillTurn();
    // Recharge: a spent pool whose grant says `recharge: 5` comes back on a d6 of 5 or more, rolled by the GM (who runs
    // the turn start) with the table's dice, as the GM's monster saves are; closed unrolled, it stays spent. Rolled after
    // the turn's refills are written, and written from pools read after the rolls: its prompt may wait on the GM.
    const recharged = {};
    // The dead keep their place in the turn order: a body recharges nothing, and burns or bleeds no more.
    const quiet = again || deadCreature(this);
    for ( const grant of quiet ? [] : this.getGrantedResources().filter(entry => entry.recharge) ) {
      const pool = this.system.pools.find(entry => entry.id === grant.id);
      if ( !pool || (pool.value >= pool.max) ) continue;
      const shown = await requestShownDice("1d6", {title: game.i18n.format("WILDPATH.ROLL.Whose", {name: this.name, roll: grant.label})});
      if ( !shown ) continue;
      const {roll} = shown;
      const ready = roll.total >= grant.recharge;
      if ( ready ) recharged[grant.id] = pool.max;
      // Its turn's Token speaks: given only the Actor, Foundry picks a linked one on the GM's canvas.
      await roll.toMessage({speaker: ChatMessage.getSpeaker({actor: this, token: combatant?.token}),
        flavor: foundry.utils.escapeHTML(game.i18n.format(ready ? "WILDPATH.RECHARGE.Recharged" : "WILDPATH.RECHARGE.Spent",
          {name: grant.label, range: grant.recharge === 6 ? "6" : `${grant.recharge}–6`}))}, {messageMode: "gm"});
    }
    if ( !foundry.utils.isEmpty(recharged) ) updates["system.pools"] = (await this.updatePools(recharged))["system.pools"];
    // 2024 Command, Drop: "The target drops whatever it is holding": its weapons and Shield are no longer held.
    if ( this.statuses?.has("commanded-drop") ) await this.dropHeld();
    // Its condition damage resolves on its Token in this combat (which may be on a Scene no one is viewing).
    const triggers = quiet ? null : await this.applyConditionTriggers({events, token: combatant?.token ?? null});
    return {
      ok: true,
      code: TURN_RECOVERY_CODES.OK,
      updates,
      triggers
    };
  }

  /* -------------------------------------------- */

  /**
   * Restore every resource pool flagged with the given recovery cadence ("shortRest"/"longRest")
   * back to its maximum.
   * @param {"shortRest"|"longRest"} recovery
   * @returns {Promise<void>}
   */
  /**
   * A d20 test outside an Action, from the sheet (G8): a saving throw (`save`), a skill check (`skill`, with its
   * ability unless `ability` names another) or an ability check (`ability`), either with a `tool` whose proficiency counts
   * (only for a `judged` roll: its card, which a reroll reads, does not say it). Its bonus, bonus dice (Guidance) and
   * Advantage or Disadvantage are the creature's own; the roll goes to chat. It is one RollRequest answered as an
   * Action's rolls are (`game.wildpath.requestRoll`): digital or physical dice by the `dicePolicy` setting, each giving
   * the same RollResult with its natural d20. Its card may be rerolled with Heroic Inspiration (`rerolled`: this is that
   * reroll; applications/inspiration-reroll.mts), or offered its creature's test offers (applications/test-offer-card.mts:
   * a feature's reroll is this with `rerolledWith`, its name, and its own `bonus` and `rollMode`). `token` is the Token it
   * speaks as, when the caller knows it (Dispel Magic's check on the authority: its caster's Token, not a linked one on the
   * GM's viewed Scene). `judged` is a roll its caller judges at once (Dispel Magic's check, a scroll's, a contagion's or
   * forced march's save, a chase's Dash): its card gets no `rollTest` flag, so nothing that would change it afterwards
   * (Heroic Inspiration, Portent, a test offer) is offered on it, as it could no longer count. Returns the RollResult (its
   * total as it counts: countedRollTotal) with its card's `messageId`, or null when not rolled. A check a test Action
   * `finds` with (`search`: Search's Perception) marks its card so, with each source's roll mode and its d20's floor, for
   * the GM to search from that card alone (adapters/foundry-v14-search.mts). `situations`: those its roller already said
   * hold (a reroll's: its card's), else asked here (askSituations), but not for a `judged` roll, which is often one of many,
   * unless it `asks` (a forced march's first save). The result names those that held (`situations`). `request`: the GM's
   * roll request it answers (applications/roll-request.mts), kept on its card with the total for the request to show.
   * Before its d20 whoever may change its roll mode is asked (`offerRollMode`: adapters/foundry-v14-roll-mode-offers.mts),
   * under the same limit as the situations, and never for a reroll.
   * `replaces`: the total of the roll this rerolls, which its card shows beside the new one.
   * `reason`: what it is rolled for, in words, on its card and in its prompt.
   * `about`: the uuids of the creatures a check is about, whose own `checked` roll modes count (a sphinx's Inscrutable),
   * reading what each has from this one as `check.fromRoller` (Charmed); without it, those its user targets, but not for a
   * `judged` roll or one rolled to search (`perceived` is that one's).
   */
  async rollTest({ability=null, skill=null, tool=null, save=null, rerolled=false, rerolledWith=null, bonus: extra=0, rollMode: extraMode=null,
    token=null, judged=false, asks=!judged, search=false, situations=null, request: asked=null, about=null, replaces=null, reason=null}={}) {
    const {ABILITIES, SKILLS} = CONFIG.WILDPATH;
    const used = save ?? ability ?? SKILLS[skill]?.ability ?? null;
    if ( !used ) return null;
    const stands = token ?? this.token ?? this.getActiveTokens?.()[0]?.document ?? null;
    const place = stands ? {...sunlightContext(stands), ...environmentContext(stands)} : {};
    const domains = save ? ["save", `save.${save}`] : checkRollModeDomains(this, {ability: used, skill, tool});
    const abilityLabel = game.i18n.localize(ABILITIES[used]?.label ?? used);
    const label = (save ? game.i18n.format("WILDPATH.ROLL.Save", {ability: abilityLabel})
      : skill ? game.i18n.format("WILDPATH.ROLL.Skill", {skill: game.i18n.localize(SKILLS[skill]?.label ?? skill), ability: abilityLabel})
      : tool ? game.i18n.format("WILDPATH.ROLL.Skill", {skill: checkText({tool}), ability: abilityLabel})
      : game.i18n.format("WILDPATH.ROLL.Check", {ability: abilityLabel})) + (reason ? `: ${reason}` : "");
    const seen = {...place, ...(save ? {} : {check: {ability: used, skill}})};
    const said = situations ?? (!asks ? [] : await askSituations(this.getSituations([...domains, ...(save ? [] : ["check.unproficient"])],
      {context: {...seen, tags: [used, skill].filter(Boolean)}}), {title: label, name: this.name}));
    const statistic = save ? resolveActorSaveStatistic(this, save, [], {...place, situations: said})
      : resolveActorCheckStatistic(this, {ability: used, skill, tool}, {...seen, situations: said});
    const studied = (save || judged || search) ? [] : (about ?? [...(game.user?.targets ?? [])].map(target => target.actor?.uuid))
      .filter(uuid => uuid && (uuid !== this.uuid));
    const modes = [...keptRollModes([...this.getRollModes(domains, {context: {...seen, situations: said}}),
      ...studied.map(uuid => fromUuidSync(uuid)).flatMap(target => target?.getRollModes?.(domains.map(domain => domain.replace(/^check/, "checked")),
        {context: {...seen, check: {...seen.check, fromRoller: conditionsFrom(target, this)}}}) ?? [])],
      facts => this.getRollOutcomes(domains, {context: {...seen, situations: said, ...facts}})),
      ...(extraMode ? [extraMode] : [])];
    // Before its d20, what may change its Advantage or Disadvantage (Restore Balance, Q72), for this roll only: a reroll
    // keeps the roll's own.
    const before = (asks && !rerolled && stands) ? await game.wildpath?.offerRollMode?.({token: stands, ability: used, skill, save,
      modes: modes.map(entry => entry?.mode ?? entry), asked: Boolean(asked)}) ?? null : null;
    const rollMode = before?.mode ?? combineRollModes(modes);
    // What its rules make of the test whatever it rolls (a Paralyzed creature's Agility save fails), for the request that
    // judges it, as an Action's save does: a success wins.
    const outcomes = asked ? this.getRollOutcomes(domains, {context: {...seen, situations: said}}).map(entry => entry.outcome) : [];
    const forced = ["automatic-success", "automatic-failure"].find(outcome => outcomes.includes(outcome));
    const bonus = (statistic?.dice ?? []).filter(die => (Number(die?.number) > 0) && (Number(die?.faces) > 0));
    // The die of help this check uses up (Assist from Inspiring Help: `addDie` for "check", `endsWhen: "checks"`) goes on
    // it: a sheet roll has no DC to fail first, and the check ends that effect either way (endEffectsWhenChecked).
    const checked = new Set(["check", `check.${used}`, skill ? `check.${skill}` : null]);
    const usedUp = effect => endsOn(effect, "checks")
      && (effect.system?.ruleElements ?? []).some(rule => (rule.data?.domains ?? []).some(domain => checked.has(domain)));
    // Its card records them, so they are not offered on it again (test-offer-card).
    const folded = [];
    const helped = [];
    if ( !save ) for ( const effect of this.effects ?? [] ) {
      const dice = usedUp(effect) ? effectAddedDice(effect, this, {test: "check"}) : null;
      if ( !dice ) continue;
      bonus.push({number: dice.number, faces: dice.faces});
      helped.push({name: effect.name, value: `+${dice.number}d${dice.faces}`});
      folded.push(effect.id);
    }
    const added = Math.trunc(Number(extra)) || 0;
    const modifier = (statistic?.totalModifier ?? 0) + added;
    // Where its number comes from, for its card and its prompt.
    const breakdown = {...rollRecord({roller: this, token: stands, sources: modes, others: studied.map(uuid => fromUuidSync(uuid)),
      parts: nameOf => [...statisticParts(statistic, used, nameOf), ...helped, ...(added ? [{name: rerolledWith ?? "WILDPATH.REASONS.Other", value: signed(added)}] : [])]}),
      ...(before ? {changed: before.changed} : {})};
    const formula = d20FormulaWith(["1d20", ...bonus.map(die => `${die.sign < 0 ? "-" : "+"} ${die.number}d${die.faces}`)].join(" "),
      {rollMode, modifier, naturalMinimum: statistic?.naturalMinimum ?? null});
    const resolutionId = `roll-test:${foundry.utils.randomID()}`;
    // Bonus dice (Guidance) leave the total to the roller, as on an Action's check: a physical roller types the d20 and the total.
    const dice = bonusDiceRequest(bonus, {known: true, value: modifier});
    const request = createD20RollRequest({id: `${resolutionId}:roll`, resolutionId, formula, rollMode, modifier,
      type: save ? ROLL_TYPES.SAVING_THROW : skill ? ROLL_TYPES.SKILL_CHECK : ROLL_TYPES.ABILITY_CHECK, ...dice,
      expected: {...(dice.expected ?? {}),
        ...((Number(statistic?.naturalMinimum) > 1) ? {naturalMinimum: Math.trunc(statistic.naturalMinimum)} : {}),
        // Its total counts as at least its floor (Indomitable Might: the Might score).
        ...((Number(statistic?.totalMinimum) > 1) ? {totalMinimum: Math.trunc(statistic.totalMinimum)} : {})},
      metadata: {rollKind: save ? "save" : "check", ability: used, skill, saveKey: save, breakdown}});
    const shown = await requestShownRoll(request, {title: label});
    if ( !shown ) return null;
    const {result, roll} = shown;
    const total = countedRollTotal(result);
    const known = {...rollDetails(request, result),
      ...(Number.isFinite(replaces) ? {was: {total: replaces, by: rerolledWith ?? "WILDPATH.INSPIRATION.Title"}} : {})};
    // On a card others read, where only a player's creature's came from; the GM's for another when the GMs alone get it.
    const whispered = ["gm", "blind", "self"].includes(game.settings?.get?.("core", "messageMode"));
    const details = (known.open || whispered) ? known : plainDetails(known);
    const note = [rerolledWith ? game.i18n.format("WILDPATH.TESTOFFER.RerolledWith", {name: rerolledWith})
      : rerolled ? game.i18n.localize("WILDPATH.INSPIRATION.Rerolled") : null,
      (total > result.total) ? game.i18n.format("WILDPATH.ROLL.AtLeast", {total}) : null].filter(Boolean).map(text => `, ${text}`).join("");
    // Its Token speaks, so a Diviner who sees it may replace the d20 (adapters/foundry-v14-portent); one the GM hid is not
    // named on a card others read, as on an Action's.
    const message = await roll.toMessage({speaker: (whispered ? null : hiddenSpeaker(stands, game.i18n.localize("WILDPATH.REACTIONS.Event.Someone")))
      ?? ChatMessage.getSpeaker({actor: this, token: stands}),
      flavor: foundry.utils.escapeHTML(`${label} (${formula}${note})`),
      // Its floor (Indomitable Might), for a later Portent on this card.
      flags: (judged && !details) ? {} : {wildpath: {...(details ? {rollDetails: details} : {}), ...(judged ? {} : {rollTest: {actorUuid: this.uuid, ability, skill, save, rerolled, ...(asked ? {request: asked, total, ...(forced ? {forced} : {})} : {}), ...(folded.length ? {folded} : {}),
        ...(said.length ? {situations: said} : {}), ...(studied.length ? {about: studied} : {}),
        ...((Number(statistic?.totalMinimum) > 1) ? {totalMinimum: Number(statistic.totalMinimum)} : {}),
        ...(search ? {search, rollModes: (before?.changed ?? []).reduce((held, {mode}) => ((mode === "normal") ? [] : [...held, mode]), modes.map(entry => entry?.mode ?? entry)),
          ...((Number(statistic?.naturalMinimum) > 1) ? {naturalMinimum: Number(statistic.naturalMinimum)} : {})} : {})}})}}});
    // A check uses up the help it had (Assist's Advantage).
    if ( !save ) await game.wildpath?.endEffectsWhenChecked?.(this, {ability: used, skill});
    return {...result, messageId: message?.id ?? null, ...(said.length ? {situations: said} : {})};
  }

  /** What this creature's `RollOutcome`s on `healing.hitDie` do to the Hit Point Dice it spends: `{maximum, factor, twice?, minimumDie?}`. */
  hitDieOutcomes() {
    return hitDieOutcomes(this.getRollOutcomes(["healing.hitDie"]));
  }

  /**
   * Spend Hit Dice on a short rest (2024): `{faces: count}`, each healing its roll plus the Fortitude modifier, at
   * least 1 (0 under the 2014 rules), rolled in chat. Its Hit Die outcomes apply: under `maximum` nothing is rolled
   * (each die heals its largest face), and `factor` multiplies the healing; so does `maximum` on `healing.received`
   * (healingMaximized: Beacon of Hope). Its write reads `healing.received.hitDie` (receiveHealing). Returns the hit points
   * regained before those.
   */
  async spendHitDice(dice) {
    const fortitude = actorAbilityModifier(this, "fortitude") ?? 0;
    const minimum = game.settings.get("wildpath", "rulesVersion") === "2014" ? 0 : 1;
    const outcomes = this.hitDieOutcomes();
    if ( this.healingMaximized() ) outcomes.maximum = true;
    let healed = 0;
    const values = {};
    for ( const [faces, wanted] of Object.entries(dice ?? {}) ) {
      const id = hitDiePoolId(Number(faces));
      const left = this.system.pools?.find(entry => entry.id === id)?.value ?? 0;
      const count = Math.min(Math.max(Math.floor(Number(wanted) || 0), 0), left);
      if ( !count ) continue;
      const spend = hitDiceSpend(count, Number(faces), fortitude, {minimum, ...outcomes});
      const flavor = amount => game.i18n.format("WILDPATH.REST.HitDice", {name: this.name, count, die: `d${faces}`, amount});
      if ( spend.fixed != null ) {
        const amount = spend.healing(spend.fixed);
        values[id] = left - count;
        healed += amount;
        await ChatMessage.create({speaker: ChatMessage.getSpeaker({actor: this}),
          content: `<p>${foundry.utils.escapeHTML(flavor(amount))}</p>`});
        continue;
      }
      const shown = await requestShownDice(spend.formula, {type: ROLL_TYPES.HEALING,
        title: game.i18n.format("WILDPATH.REST.ShortRestTitle", {name: this.name})});
      // Closed unrolled: the roller backs out, so no further size is asked for.
      if ( !shown ) break;
      const {roll} = shown;
      const amount = spend.healing(shown.result.total);
      values[id] = left - count;
      healed += amount;
      await roll.toMessage({speaker: ChatMessage.getSpeaker({actor: this}), flavor: foundry.utils.escapeHTML(flavor(amount))});
    }
    if ( foundry.utils.isEmpty(values) ) return 0;
    const health = this.system.resources.health;
    await this.updatePools(values, {"system.resources.health.value": Math.min(health.max, health.value + healed)},
      {wildpath: {hitDice: true}});
    return healed;
  }

  /**
   * Whether its Short Rests since its last Long Rest are used up, by the world's limit (setting shortRestLimit; 0: none).
   * `taken`: whether the last it took was past the limit.
   */
  shortRestsSpent({taken=false}={}) {
    const limit = shortRestLimit();
    const had = this.flags?.wildpath?.shortRests ?? 0;
    return (limit > 0) && (taken ? (had > limit) : (had >= limit));
  }

  /**
   * Whether a rest does this creature any good (Hit Dice included): 2024, it needs at least 1 Hit Point to start one; 2014,
   * only a Long Rest does. A Short Rest past the world's limit gives none either (shortRestsSpent), but for benefits an
   * Action gives (`limited: false`), and `taken`: for a Short Rest already taken.
   */
  restBenefits(recovery, {limited=true, taken=false}={}) {
    if ( limited && (recovery === "shortRest") && this.shortRestsSpent({taken}) ) return false;
    const health = this.system.resources?.health;
    if ( !health || ((Number(health.value) || 0) >= 1) ) return true;
    return (recovery === "shortRest") && (globalThis.game?.settings?.get?.("wildpath", "rulesVersion") === "2014");
  }

  /**
   * Rest (`shortRest` or `longRest`): false when a Forbid bars it (nothing happens, no hours pass), else true. `hours` count
   * toward a stable creature's wait: 0 when the caller moves the world's time on by them. `before`: a Long Rest whose
   * creature could cast at its end (party-rest.mjs): its effects before that, by id, with when each was last written; its
   * Temporary Hit Points ended then. What came since is not this rest's to end, and that it may rest, with a benefit, was judged as the rest began.
   * `granted`: an Action gives the rest's benefits (`rest`), and names the pools that paid for it, which stay spent: only what
   * recovers comes back (Hit Points, a lowered Hit Point maximum, resources and pools), as no rest was finished. Its
   * Exhaustion, Temporary Hit Points and effects lasting until a rest stay, and no Trigger on a rest runs.
   * `partial`: a Long Rest without enough camp supplies (Baldur's Gate 3's): Hit Points, resources and pools come back up to
   * half their maximum, rounded down (Hit Points at least 1); no Short Rest, no Exhaustion level and none of the Long Rests an effect lasts.
   */
  async rest(recovery, {hours=(recovery === "longRest") ? 8 : 1, before=null, granted=null, partial=false}={}) {
    if ( !before && this.forbidsActivity(restTags(recovery)) ) return false;
    // Read first: the rest writes to effects itself.
    const cast = new Set(before ? [...this.effects].filter(({id, _stats}) => !before.effects.has(id) || (before.effects.get(id) !== _stats?.modifiedTime)) : []);
    const justCast = effect => cast.has(effect);
    const long = recovery === "longRest";
    // Read before the hours pass, which may wake a stable creature. Without a benefit they still pass.
    const benefits = Boolean(before) || this.restBenefits(recovery, {limited: !granted});
    if ( !benefits ) globalThis.ui?.notifications?.warn?.(noticeText(globalThis.game?.i18n?.format(noRestReason(this, recovery), {name: this.name})));
    // Short Rests are counted only while the world limits them; one past the limit, once.
    if ( !granted && (recovery === "shortRest") && (shortRestLimit() > 0)
      && this.restBenefits(recovery, {taken: true}) ) await this.setFlag("wildpath", "shortRests", (this.flags?.wildpath?.shortRests ?? 0) + 1);
    if ( !granted ) await globalThis.game?.wildpath?.dying?.restHours?.(this, hours);
    if ( !benefits ) return true;
    // An effect that lasts some Long Rests (Resurrection Sickness, a Hit Point drain): one fewer, and it ends at none.
    // First, so the health refilled below reaches the maximum such an effect no longer lowers.
    // One whose rules change a domain another effect holds (`metadata.holdsRests`: a Mummy's curse keeping its creature's
    // Hit Point maximum lowered) is not counted down while that effect lasts.
    // shortcut: the hold covers every drain of that domain, whatever its source (a Wraith's too), a rules reading no owner
    // answer settles; match the holder's own source here if the owner rules the hold is the curse's drains only.
    const held = new Set(long ? [...this.effects].filter(effect => !effect.disabled)
      .flatMap(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.holdsRests ?? []) : []);
    if ( long && !partial ) for ( const effect of [...this.effects] ) {
      const left = effect.flags?.wildpath?.restsLeft ?? effect.flags?.wildpath?.conditionEffect?.definition?.restsLeft;
      if ( !left || justCast(effect) || (granted && !this.#lowersHealth(effect)) ) continue;
      if ( held.size && (effect.flags?.wildpath?.conditionEffect?.definition?.ruleElements ?? [])
        .some(rule => (rule?.data?.domains ?? []).some(domain => held.has(domain))) ) continue;
      if ( left <= 1 ) await effect.delete();
      else await effect.setFlag("wildpath", "restsLeft", left - 1);
    }
    const health = this.system.resources?.health;
    // 2024: a long rest also restores what a short rest does, and all health. A turn's Actions are long back after either.
    // A granted one in a fight gives none of the turn back.
    const recovers = value => (value === recovery) || ((value === "turn") && !granted) || (long && (value === "shortRest"));
    // What one of `max` comes back to from `value`.
    const restored = (value, max) => (partial ? Math.max(value, Math.floor(max / 2)) : max);
    const updates = {};
    if ( long && !granted && !partial && this.flags?.wildpath?.shortRests ) updates["flags.wildpath.shortRests"] = 0;
    // A contagion may hold its Exhaustion through a Long Rest, or its Hit Points too (Sewer Plague's Restlessness).
    const contagions = long ? startedContagions(this) : [];
    const exhausted = this.statuses?.has?.("exhaustion");
    const restless = contagions.some(contagion => contagion.noRestHealing) && exhausted;
    if ( long && health && (health.value < health.max) && !restless ) updates["system.resources.health.value"] = Math.max(restored(health.value, health.max), Math.min(health.max, 1));
    // One that dropped to 0 since its rest began (`before`) wakes.
    const wakes = Boolean(before) && (health?.value === 0) && !restless && this.statuses?.has?.("unconscious");
    // 2024: Temporary Hit Points last until a Long Rest.
    if ( long && health?.temp && !before && !granted ) updates["system.resources.health.temp"] = 0;
    for ( const [id, resource] of Object.entries(this.system.resources) ) {
      if ( recovers(resource.recovery) && !granted?.includes(id) ) updates[`system.resources.${id}.value`] = (resource.recovery === "turn") ? resource.max : restored(resource.value, resource.max);
    }
    const values = {};
    const grants = new Map(this.getGrantedResources().map(grant => [grant.id, grant]));
    const hiddenNames = this.hiddenPoolNames();
    const legacy = globalThis.game?.settings?.get?.("wildpath", "rulesVersion") === "2014";
    // 2014: a Long Rest gives back spent Hit Dice up to half of all of them, the largest first (longRestHitDice).
    if ( legacy && long ) {
      const hitDice = longRestHitDice(this.system.pools);
      for ( const resource of this.system.pools ) {
        if ( (resource.id in hitDice) && (hitDice[resource.id] !== resource.value) ) values[resource.id] = Math.min(hitDice[resource.id], restored(resource.value, resource.max));
      }
    }
    for ( const resource of this.system.pools ) {
      if ( (legacy && long && String(resource.id).startsWith("hit-die.")) || granted?.includes(resource.id) ) continue;
      // Its grant's recovery when one grants it (a stored pool keeps the recovery it was created with).
      if ( recovers(grants.get(resource.id)?.recovery ?? resource.recovery) ) {
        values[resource.id] = restored(resource.value, resource.max);
        continue;
      }
      // A partial refill (`GrantResource` `regain`): one use on a short rest, a wand's 1d6 + 1 charges.
      const grant = grants.get(resource.id);
      const amount = grant?.regain?.[recovery] ?? (long ? grant?.regain?.shortRest : null);
      const most = restored(resource.value, resource.max);
      if ( (amount == null) || (resource.value >= most) ) continue;
      const label = hiddenNames.get(grant.id) ?? grant.label;
      const regained = await rollAmount(amount, {actor: this, actorSystem: this.system},
        game.i18n.format("WILDPATH.ROLL.Whose", {name: this.name, roll: label}));
      if ( !regained ) continue;
      const {total, rolls} = regained;
      values[resource.id] = Math.min(most, resource.value + Math.max(total, 0));
      if ( rolls.length ) await rolls[0].toMessage({speaker: ChatMessage.getSpeaker({actor: this}),
        flavor: foundry.utils.escapeHTML(game.i18n.format("WILDPATH.REST.Regained", {name: label, amount: values[resource.id] - resource.value}))},
      {messageMode: "gm"});
    }
    await this.updatePools(values, updates);
    // A weapon action's use kept for a weapon since gone is back, so its pool goes too (weaponActionGrants).
    if ( weaponActionsSetting(globalThis.game?.settings) !== "off" ) {
      void this.syncItemRecords({prune: true});
      await this.recordsSettled();
    }
    if ( wakes ) await this.toggleCondition("unconscious", {levels: -1});
    // 2024 Portent: a Diviner rolls its foretelling dice anew (loaded here: the adapter reaches the Scene's senses).
    if ( long && this.items?.some?.(item => item.flags?.wildpath?.portentDice) ) {
      await (await import("../adapters/foundry-v14-portent.mjs")).rollPortentDice(this, globalThis.game);
    }
    if ( granted ) return true;
    await owedSettled();
    // 2024: a long rest removes one level of Exhaustion, unless a contagion holds it (Cackle Fever, Sewer Plague) or every
    // level left is one an effect owes (owed-levels.mjs).
    const exhaustion = [...this.effects].find(effect => effect.system?.type === "exhaustion");
    const owed = exhaustion ? owedLevels(exhaustion, this.effects) : 0;
    if ( long && !partial && exhausted && !contagions.some(contagion => contagion.holdsExhaustion) && !(owed && ((exhaustion.system.level ?? 1) <= owed)) )
      await this.toggleCondition("exhaustion", {levels: -1});
    // Then its save against each contagion it suffers.
    if ( long ) await globalThis.game?.wildpath?.contagions?.afterLongRest?.(this);
    // The creature's own automatic triggers on a rest (the GM runs them; a Player's client reports the rest).
    await globalThis.game?.wildpath?.automation?.report?.("rest.completed", {actor: this, data: {restType: recovery}});

    const events = getRestLifecycleEvents({actor: this, restType: recovery});
    if ( !events.length ) return true;

    const user = globalThis.game?.user;
    const lifecycle = await executeEffectLifecycleCommit({
      actors: [this],
      ends: effect => !justCast(effect),
      events,
      authority: {isGM: user?.isGM === true, canCommit: (user?.isGM === true) || (this.isOwner === true), userId: user?.id ?? null,
        actorId: this.id ?? null},
      metadata: {hook: "actorRest", recovery}
    });
    if ( !lifecycle.ok ) {
      console.warn("Wild Path | Rest lifecycle commit failed", lifecycle);
    }
    return true;
  }

  /** Whether an effect lowers its creature's Hit Point maximum (a drain), which a granted rest gives back too. */
  #lowersHealth(effect) {
    return (effect.system?.ruleElements ?? []).some(({type, data}) => (type === "Modifier") && data?.domains?.includes("resources.health.max")
      && (evaluateValueExpression(data.valueExpression ?? data.value, {actor: this, actorSystem: this.system, effect}).value < 0));
  }

  /* -------------------------------------------- */
  /*  Conditions                                   */
  /* -------------------------------------------- */

  /**
   * Toggle (or increase/decrease the level of) a condition on this Actor.
   * @param {string} type            A key in CONFIG.WILDPATH.CONDITIONS.
   * @param {object} [options]
   * @param {number} [options.levels=1]   Signed level change; ignored for non-stacking conditions.
   * @returns {Promise<ActiveEffect|null>}
   */
  async toggleCondition(type, {levels=1}={}) {
    const result = await executeConditionEffect({
      actor: this,
      conditionId: type,
      levels,
      commitConditionPlan: ({actor, plan}) => WildPathConditionEffect.applyDelta(plan.conditionId, actor, plan.levels)
    });
    return result.ok ? result.effect : null;
  }

  /* -------------------------------------------- */

  /**
   * What it holds: its equipped Shields and gear whose Actions attack (its weapons), and a stat
   * block's manufactured weapons (an Action with a weapon category, not granted by gear; not a Bite). An
   * attack an Item binding gives its holder (`grantedByEffect`) does not make its Item a weapon (infused armor stays on).
   */
  heldItems() {
    const attacks = item => (item.flags?.wildpath?.grants ?? []).some(id => this.items.get(id)?.system?.definition?.attack)
      || this.items.some(other => (other.flags?.wildpath?.grantedBy === item.id) && !other.flags.wildpath.grantedByEffect
        && other.system?.definition?.attack);
    return this.items.filter(item => (item.system?.active !== false) && (((item.type === "gear") && (item.system?.active === true)
      && ((item.system?.armor === "shield") || attacks(item))) || ((item.type === "action") && !item.flags?.wildpath?.grantedBy
      && (item._source ?? item).system?.definition?.attack?.weapon?.category)));
  }

  /** Let go of what it holds (heldItems): unequipped, or put down. */
  async dropHeld() {
    const held = this.heldItems();
    if ( held.length ) await this.updateEmbeddedDocuments("Item", held.map(item => ({_id: item.id, "system.active": false})));
    return held;
  }

  /* -------------------------------------------- */

  /**
   * Apply active condition Trigger RuleElements for the supplied semantic turn events.
   * The pure planner owns trigger matching and durability mutation planning; this Foundry-facing
   * method only commits the planned Actor updates.
   * @param {object} [options]
   * @param {object[]} [options.events]
   * @param {object|null} [options.token]  its Token in the combat, where its condition damage resolves
   * @returns {Promise<object>}
   */
  async applyConditionTriggers({events=[], token=null}={}) {
    const result = planConditionTriggerConsequences({
      actor: this,
      actorSystem: this.system,
      effects: this.effects,
      events
    });
    if ( !result.ok ) {
      console.warn("Wild Path | Condition trigger planning failed", result);
    }
    // Its conditions' damage is resolved by the authority as an Action on it (reactions, resistances, rescue, dying:
    // turnDamage), the rest committed here. Without the runtime, the damage is committed here too.
    const turnDamage = globalThis.game?.wildpath?.turnDamage;
    const committed = [];
    // Several sources' instances of one condition due together deal one damage (Q93 (b) default: two Burnings are one
    // 2d4, one concentration check, Resistance on the total); each instance still adds its own dice.
    const together = new Map();
    for ( const plan of result.mutationPlans ) {
      const trigger = plan.metadata?.conditionTrigger;
      const key = ((plan.type === "damage") && turnDamage && trigger?.effect?.conditionId)
        ? `${trigger.eventType}|${trigger.effect.conditionId}|${plan.metadata?.damageType ?? ""}` : Symbol("alone");
      together.set(key, [...(together.get(key) ?? []), plan]);
    }
    for ( const plans of together.values() ) {
      const [plan] = plans;
      const taken = entry => (Number(entry.amount) || 0) + Math.max((Number(entry.temporary?.from) || 0) - (Number(entry.temporary?.to) || 0), 0);
      const expressions = plans.map(entry => entry.metadata?.amountExpression ?? null);
      const expression = (plans.length === 1) ? expressions[0] : expressions.some(Boolean)
        ? {type: "add", terms: plans.map((entry, index) => expressions[index] ?? {type: "constant", value: taken(entry)})} : null;
      const resolved = (plan.type === "damage") && turnDamage ? await turnDamage.apply(this, {
        amount: plans.reduce((total, entry) => total + taken(entry), 0), expression,
        damageType: plan.metadata?.damageType ?? null, token}) : false;
      if ( !resolved ) committed.push(...plans);
    }
    const updates = Object.assign({}, ...committed.map(plan => plan.updates));
    if ( !foundry.utils.isEmpty(updates) ) await this.update(updates);
    return {...result, mutationPlans: committed};
  }
}

/** The Modifiers of `ruleElements` for any of `domains`, each once; their predicates see the first domain, as the statistic's do. */
function collectRuleElementModifiers(ruleElements, {actor, domains, source, context={}, bindings=null}) {
  if ( !ruleElements?.length || !domains.length ) return [];
  const result = modifiersFromRuleElements({
    ruleElements,
    domain: domains,
    context: {
      actor,
      actorSystem: actor.system,
      ...context
    },
    source
  });
  if ( !result.ok ) brokenRules(actor, source, result);
  return result.modifiers.map(modifier => new WildPathModifier(bindings ? {...modifier, bindings} : modifier, bindings ?? {}));
}

/** The world's limit on Short Rests between two Long Rests; 0 is none. */
function shortRestLimit() {
  const limit = globalThis.game?.settings?.get?.("wildpath", "shortRestLimit");
  return Number.isInteger(limit) ? limit : 0;
}

/** Whether a stored modifier is on any of `domains`, or on them all. */
function targetsAny(modifier, domains) {
  const own = new Set(modifier.domains);
  return domains.some(domain => own.has(domain) || own.has("all"));
}

// Module functions, not #private methods: Foundry prepares data inside the base Document constructor, before a
// subclass's private methods exist on the instance.

/**
 * A transformation's creature Tokens get the size each had before it (`tokenSizes`); one already back is not moved. With
 * `actor`, only that creature's own Tokens (the GM acting on flags another user may have written).
 */
async function restoreTokenSizes(transformation, actor=null) {
  for ( const {uuid, width, height} of transformation?.tokenSizes ?? [] ) {
    const token = globalThis.fromUuidSync?.(uuid);
    if ( actor && (token?.actor?.uuid !== actor.uuid) ) continue;
    if ( token && ((token.width !== width) || (token.height !== height)) ) await token.move([{width, height, action: "displace"}]);
  }
}

/** What a possession writes on the body it holds (`flags.wildpath.possessedBy`): its creature's effect, by uuid. */
const possessionMark = (actor, effect) => `${actor.uuid}.ActiveEffect.${effect.id}`;
const possesses = (form, actor, effect) => (form?.flags?.wildpath?.possessedBy ?? null) === possessionMark(actor, effect);

/** Items whose rules can't be read, each told to the GM once a session (the console has the details every time). */
const TOLD_BROKEN = new Set();
function brokenRules(actor, source, result) {
  const key = `${actor?.uuid}:${source?.uuid ?? source?.id ?? ""}`;
  if ( TOLD_BROKEN.has(key) ) return void console.warn("Wild Path | RuleElement modifier collection failed", result);
  TOLD_BROKEN.add(key);
  gmNotice("WILDPATH.NOTICE.BrokenRules", {name: source?.name ?? "", actor: actor?.name ?? ""}, result);
}

/**
 * An Item's own rules as its creature reads them: its recorded choices filled in (`{training:<kind>}`: Elemental Adept's
 * damage type), less those its bindings drop (keptItemRules: Mithral Armor's Strength and Stealth). Statistics and
 * grants read them here; Triggers the reaction and automation adapters read stay raw.
 */
function itemRules(item) {
  return withRecordedChoices(keptItemRules(item), item?.flags?.wildpath?.training ?? []);
}

/** What a creature's rules see of it (their predicates and values), with `more`. */
function ruleContext(actor, more={}) {
  return {actor, actorSystem: actor.system, conditions: [...(actor.statuses ?? [])], ...more};
}

/** The acting Item's own rules, as one more owner (or none), for a reading of its own Action. */
function actingOwners(used, actor) {
  const item = weaponUsed(actor, used);
  return (item?.system?.ruleElements?.length && !sourceSuppressed(item, actor))
    ? [{ruleElements: item.system.ruleElements, source: documentRuleElementSource(item, "item")}] : [];
}

/**
 * Grants count from active features and gear (those a transformation keeps) and enabled effects. Armor worn without
 * its training adds Disadvantage on Might and Agility attack rolls, saves and checks (2024). Every creature has the
 * unseen rules (UNSEEN).
 */
function grantOwners(actor, untrained=untrainedArmor(actor)) {
  const transformation = actor.transformation;
  const items = [...(actor.items ?? [])].filter(item => contributes(item, untrained, actor) && (item.type !== "action")
    && (!transformation || contributesWhileTransformed(item, transformation)))
    // Its recorded training's damage and condition traits too (a Dwarf's Resistance to Poison, from its species).
    .map(item => ({ruleElements: [...itemRules(item), ...trainingRuleElements((attunementLets(item) && item.flags?.wildpath?.training) || [])],
      source: documentRuleElementSource(item, "item")}));
  const effects = [...(actor.allApplicableEffects?.() ?? actor.effects)].filter(effect => !effect.disabled && !effect.isSuppressed)
    .map(effect => ({ruleElements: hostedRules(effect), source: documentRuleElementSource(effect, "effect")}));
  const hindering = untrained.find(item => item.system.armor !== "shield");
  const load = carryingRules(actor.system?.carrying);
  const state = (id, rules) => ({ruleElements: rules, source: {type: "rule", uuid: null, id, name: id}});
  return [...items, ...effects,
    ...(hindering ? [{ruleElements: [UNTRAINED_ARMOR, UNTRAINED_CASTING], source: documentRuleElementSource(hindering, "item")}] : []),
    ...Object.entries(STATUS_FORBIDS).flatMap(([status, rule]) => (actor.statuses?.has?.(status) ? [state(status, [rule])] : [])),
    ...((transformation && !transformation.policy?.keepsSpellcasting) ? [state("transformed", [TRANSFORMED])] : []),
    ...(requiresContext(actor).quickenedThisTurn ? [state("quickened", [QUICKENED])] : []),
    // Until its mythic phase begins (a Phase rule's flag), its Actions tagged `mythic` wait.
    ...(actor.flags?.wildpath?.mythicPhase ? [] : [state("mythic", [MYTHIC])]),
    ...(load.length ? [{ruleElements: load, source: {type: "rule", uuid: null, id: "carrying", name: "Carrying"}}] : []),
    // What its own data gives it (a vehicle's immunities).
    ...(actor.system?.ownRules?.length ? [{ruleElements: actor.system.ownRules, source: {type: "rule", uuid: null, id: "own", name: actor.name}}] : []),
    ...(actor.summonOwners?.() ?? []),
    ...(actor.placeOwners?.() ?? []),
    ...(actor.standingAuraOwners?.() ?? []),
    {ruleElements: UNSEEN, source: {type: "rule", uuid: null, id: "unseen", name: "Unseen"}},
    {ruleElements: [CLOSE_COMBAT], source: {type: "rule", uuid: null, id: "close-combat", name: "Close Combat"}},
    {ruleElements: [LONG_RANGE], source: {type: "rule", uuid: null, id: "long-range", name: "Long Range"}},
    {ruleElements: UNDERWATER, source: {type: "rule", uuid: null, id: "underwater", name: "Underwater"}},
    {ruleElements: heavyRules(actor), source: {type: "rule", uuid: null, id: "heavy", name: "Heavy"}},
    {ruleElements: [SHIELD_HAND], source: {type: "rule", uuid: null, id: "shield-hand", name: "Shield"}}];
}

/**
 * 2024 Ranged Attacks in Close Combat: Disadvantage on a ranged attack roll within 5 feet of an enemy who can see the
 * attacker and isn't Incapacitated (`attack.enemyNear`: adapters/foundry-v14-senses.mts), unless its rules lift it for
 * this attack (`attack.enemyNearIgnored`, from `enemyNear.ignored` Modifiers).
 */
export const CLOSE_COMBAT = Object.freeze({schemaVersion: 1, id: "close-combat", type: "RollMode", data: {mode: "disadvantage",
  domains: ["attack.ranged"]}, predicate: {all: [{equals: {path: "attack.enemyNear", value: true}},
  {not: {equals: {path: "attack.enemyNearIgnored", value: true}}}]}});

/**
 * 2024 Range: Disadvantage on an attack roll beyond the attack's normal range (`attack.longRange`:
 * adapters/foundry-v14-senses.mts). A rule lifts it as any Disadvantage, by its id (`no-disadvantage`, `disadvantage.id`).
 */
export const LONG_RANGE = Object.freeze({schemaVersion: 1, id: "long-range", type: "RollMode", data: {mode: "disadvantage", domains: ["attack"]},
  predicate: {equals: {path: "attack.longRange", value: true}}});

/**
 * 2024 Underwater Combat, where its Token stands in an `underwater` place (adapters/foundry-v14-environment.mts): Resistance
 * to Fire damage, and Disadvantage on the weapon attacks water hinders (`attack.hinderedUnderwater`: underwaterContext).
 */
export const UNDERWATER = Object.freeze([
  Object.freeze({schemaVersion: 1, id: "underwater.fire", type: "GrantResistance", data: {damageTypes: ["fire"]},
    predicate: {equals: {path: "environment.underwater", value: true}}}),
  Object.freeze({schemaVersion: 1, id: "underwater", type: "RollMode", data: {mode: "disadvantage", domains: ["attack"]},
    predicate: {equals: {path: "attack.hinderedUnderwater", value: true}}})
]);

/**
 * The Heavy property: Disadvantage on an attack roll with a Heavy weapon by a creature too weak for it (2024: Might below 13
 * with a melee weapon, Agility below 13 with a ranged one), or too small (2014).
 */
const heavyWeapon = predicate => Object.freeze({schemaVersion: 1, id: "heavy", type: "RollMode", data: {mode: "disadvantage", domains: ["attack.weapon"]},
  predicate: {all: [{tagsAll: ["heavy"]}, ...predicate]}});
const HEAVY = heavyWeapon([{any: [
  {tagsAll: ["melee-weapon"], atMost: {path: "actorSystem.abilities.might.value", value: 12}},
  {notTagsAny: ["melee-weapon"], atMost: {path: "actorSystem.abilities.agility.value", value: 12}}]}]);
const HEAVY_2014 = heavyWeapon([]);
/**
 * Smaller than Medium now, by its Token (Enlarge/Reduce and a form resize it), else its species' unless it is in a form.
 */
const isSmall = actor => {
  const token = creatureToken(actor) ?? actor.prototypeToken;
  const width = Number(token?.width ?? 1);
  if ( width !== 1 ) return width < 1;
  return ["tiny", "small"].includes(token?.flags?.wildpath?.size
    ?? (actor.transformation ? null : [...(actor.items ?? [])].find(item => item.type === "species")?.system?.size));
};
const heavyRules = actor => ((globalThis.game?.settings?.get?.("wildpath", "rulesVersion") !== "2014") ? [HEAVY] : isSmall(actor) ? [HEAVY_2014] : []);

/**
 * 2024 (and 2014) Two-Handed with a Shield: a weapon attack that needs two hands is refused while its creature wields one.
 * What leaves its hands free (an Animated Shield) lifts it: `{type: "Allow", data: {lifts: "shield-hand", actions}}`.
 */
const SHIELD_HAND = Object.freeze({schemaVersion: 1, id: "shield-hand", type: "Forbid", predicate: {wearing: {shield: true}},
  data: {actions: {tagsAll: ["attack:weapon", "attack:two-handed"]}, reason: "WILDPATH.REFUSAL.ShieldHand"}});

/**
 * 2024 Unseen Attackers and Targets, where light hides a creature (darkness, magical Darkness: `attack.targetHidden`,
 * `attack.attackerHidden`, adapters/foundry-v14-senses.mts): Disadvantage attacking a target it can't see, Advantage
 * attacking one that can't see it. Blinded and Invisible give their own (config.mjs).
 */
const UNSEEN = Object.freeze([
  Object.freeze({schemaVersion: 1, id: "unseen.target", type: "RollMode", data: {mode: "disadvantage", domains: ["attack"]},
    predicate: {equals: {path: "attack.targetHidden", value: true}}}),
  Object.freeze({schemaVersion: 1, id: "unseen.attacker", type: "RollMode", data: {mode: "advantage", domains: ["attack"]},
    predicate: {equals: {path: "attack.attackerHidden", value: true}}})
]);

/** 2024: armor worn without training gives Disadvantage on D20 Tests with Might or Agility. */
const UNTRAINED_ARMOR = Object.freeze({schemaVersion: 1, id: "untrained-armor", type: "RollMode", data: {mode: "disadvantage",
  domains: ["attack.might", "attack.agility", "save.might", "save.agility", "check.might", "check.agility"]}});
/** What a state forbids (`Forbid`). 2024: a creature in armor it isn't trained with can't cast spells (a potion's `spell-effect` is no casting). */
const UNTRAINED_CASTING = Object.freeze({schemaVersion: 1, id: "untrained-armor-casting", type: "Forbid",
  data: {actions: {tagsAny: ["spell"], notTagsAny: ["spell-effect"]}, reason: "WILDPATH.REFUSAL.ArmorCasting"}});
/** 2024 Gaseous Form (and Wind Walk's cloud form): "the target can't attack or cast spells". */
const GASEOUS = Object.freeze({schemaVersion: 1, id: "gaseous", type: "Forbid",
  data: {actions: {tagsAny: ["spell", "attack"]}, reason: "WILDPATH.REFUSAL.Gaseous"}});
/**
 * What a status forbids, by rule rather than stored on its effect, so effects made before the rule still forbid it:
 * 2024 Gaseous Form, and Command's Flee ("spends its turn moving away from you": an Action or Bonus Action only to Dash
 * or Disengage).
 */
const STATUS_FORBIDS = Object.freeze({
  gaseous: GASEOUS,
  "commanded-flee": Object.freeze({schemaVersion: 1, id: "commanded-flee", type: "Forbid", data: {reason: "WILDPATH.REFUSAL.Flee",
    actions: {all: [{tagsAny: ["cost:action", "cost:bonus-action"]}, {notTagsAny: ["id:common:dash", "id:common:disengage"]}]}}})
});
/**
 * 2024 Wild Shape and Polymorph: a transformed creature can't cast spells. Spells it already cast (their lasting areas,
 * which run as authority Actions) go on. A form that keeps spellcasting (Shapechange: `keepsSpellcasting`) lifts it; a
 * rule its creature keeps can lift it for some spells (`{type: "Allow", data: {lifts: "transformed", actions}}`: Beast Spells).
 */
const TRANSFORMED = Object.freeze({schemaVersion: 1, id: "transformed", type: "Forbid",
  data: {actions: {tagsAny: ["spell"], notTagsAny: ["spell-effect"]}, reason: "WILDPATH.REFUSAL.Transformed"}});
/**
 * 2024 Quickened Spell: "nor can you cast a level 1+ spell on the same turn after modifying a spell with this option".
 * Its turn is `flags.wildpath.quickenedTurn` (requiresContext).
 */
const QUICKENED = Object.freeze({schemaVersion: 1, id: "quickened", type: "Forbid",
  data: {actions: {tagsAny: ["spell:leveled"]}, reason: "WILDPATH.REFUSAL.Quickened"}});
/** A mythic creature's mythic actions: only once its mythic phase began (`flags.wildpath.mythicPhase`, a `Phase` rule's). */
const MYTHIC = Object.freeze({schemaVersion: 1, id: "mythic", type: "Forbid",
  data: {actions: {tagsAny: ["mythic"]}, reason: "WILDPATH.REFUSAL.Mythic"}});

/**
 * The armor and Shields a creature wears without the training for them (G8). A creature with no armor training at
 * all (a stat block) wears what it wears. Armor that trains its wearer (Elven Chain: `flags.wildpath.trained`, or a working
 * binding's `enchantment.trained`) is none of them, nor what a rule trains it with (`Proficiency` on `armor.<kind>`).
 */
export function untrainedArmor(actor) {
  const trained = actor?.system?.training?.armor ?? [];
  if ( !trained.length ) return [];
  const worn = [...(actor.items ?? [])].filter(item => (item.type === "gear") && (item.system?.active === true) && item.system?.armor
    && !trained.includes(item.system.armor) && !item.flags?.wildpath?.trained
    && ![...(item.effects ?? [])].some(effect => effect.flags?.wildpath?.enchantment?.trained && !effect.disabled && !itemEffectSuppressed(effect)));
  if ( !worn.length ) return worn;
  // Its rules are read as if all it wears were trained: what is untrained follows from them.
  const lent = new Set(proficienciesFromRuleElements(grantOwners(actor, []), {domains: worn.map(item => `armor.${item.system.armor}`),
    context: ruleContext(actor)}).filter(entry => entry.level !== "half").flatMap(entry => entry.domains));
  return worn.filter(item => !lent.has(`armor.${item.system.armor}`));
}

/**
 * An Item's rules count while it is active (gear: equipped) and, when it needs attunement (2024), attuned (or for those of
 * its rules that say so, before: itemRules leaves the others out), and not suppressed by a `Suppress` rule of its creature (`actor`: sourceSuppressed). A Shield worn without training gives no AC
 * (`untrained`: the creature's untrained armor).
 */
function contributes(item, untrained=[], actor=undefined) {
  return (item.system?.active !== false) && (attunementLets(item) || givesUnattuned(item))
    && !((item.system?.armor === "shield") && untrained.includes(item)) && !sourceSuppressed(item, actor);
}

/** The form's copied Items always count; of the creature's own, only the kept types do. */
function contributesWhileTransformed(owner, transformation) {
  return (owner.flags?.wildpath?.transformedBy === transformation.effect.id)
    || itemContributesWhileTransformed(owner.type, transformation.policy);
}

function documentRuleElementSource(document, type) {
  const shownName = unidentifiedName((type === "effect") ? document.parent : document);
  return {
    type,
    uuid: document.uuid ?? null,
    id: document.id ?? null,
    name: document.name ?? null,
    // Its gear's (it, the Item it is on, or the one granting it) real name is hidden from players (WildPathItem), and the
    // GM's client, which resolves and posts the card, reads the real one: a card must not name it (`unidentified`).
    // What asks a player something says `shownName` instead.
    ...((shownName === null) ? {} : {unidentified: true, shownName}),
    // A leveled condition's rules can depend on its level (`source.level`, 2014 Exhaustion).
    ...((type === "effect") ? {level: document.system?.level ?? null} : {})
  };
}
