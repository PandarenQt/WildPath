import {WILDPATH} from "../config.mjs";
import {durationSeconds, fightSeconds} from "../helpers/combat-timeline.mjs";
import {combatTurnKey, fightOf, timedStart} from "../helpers/combat.mjs";
import {serializeRuleElementDefinition} from "../helpers/rule-elements.mjs";
import {createEffectGrantedItems, effectGiverActor, itemEffectSuppressed, sourceSuppressed} from "../helpers/effect-sources.mjs";
import {refuseBrokenRules, refuseLockedEnding, refusePlayerMechanics} from "../helpers/rule-guard.mjs";

/**
 * The ActiveEffect document subclass for the WildPath system.
 * Hooks into status-effect creation so toggling a condition from the Token HUD automatically
 * becomes a properly-typed "condition" effect, with declarative RuleElements copied onto the
 * effect. Legacy `generator()` payloads are still merged for compatibility.
 */
export default class WildPathActiveEffect extends ActiveEffect {

  /**
   * Effects from packs before 0.11.0 may name a picture of the dnd5e system, which a world without it cannot load.
   * @inheritDoc
   */
  static migrateData(source, options) {
    if ( source.img?.startsWith?.("systems/dnd5e/icons/") ) source.img = "icons/svg/aura.svg";
    return super.migrateData(source, options);
  }

  /**
   * The turn it begins in, by whose turn it is (`flags.wildpath.begunTurn`, turnKeyOf): V14's `start` has only that turn's place
   * in the order, which a creature joining or taking over moves, and its Combatant is the one whose turn ends the effect.
   * A copy that keeps the `start` it had (an effect carried to a summon, one taken back) keeps the turn noted with it.
   * With no `start` given, V14 begins it in the fight this client looks at: it begins in its creature's own.
   * @inheritDoc
   */
  async _preCreate(data, options, user) {
    if ( (await super._preCreate(data, options, user)) === false ) return false;
    const copied = options.wildpath?.rollback || (data.start?.combat && data.flags?.wildpath?.begunTurn);
    const fight = ((this.parent?.documentName === "Actor") && !copied && (data.start?.combat === undefined)) ? fightOf(this.parent) : null;
    if ( fight && (fight !== game.combat) ) this.updateSource({start: this.constructor.getEffectStart(fight)});
    const turn = ((this.parent?.documentName === "Actor") && !copied) ? combatTurnKey(this.parent) : null;
    if ( turn ) this.updateSource({"flags.wildpath.begunTurn": turn});
    return undefined;
  }

  /**
   * A player's edit of its RuleElements is refused: only a GM changes what it does. An edit adding problems to them is
   * refused, with them in words (a macro's too, not only a sheet's).
   */
  async _preUpdate(changes, options, user) {
    if ( refusePlayerMechanics(this, changes, user) ) return false;
    if ( refuseBrokenRules(this, foundry.utils.getProperty(changes, "system.ruleElements")) ) return false;
    if ( refuseLockedEnding(this, user, {changes, options}) ) return false;
    // Begun again (given anew, or carried on from another fight): in this turn.
    if ( changes.start && (this.parent?.documentName === "Actor") && !options?.wildpath?.rollback ) {
      foundry.utils.setProperty(changes, "flags.wildpath.begunTurn", combatTurnKey(this.parent));
    }
    return super._preUpdate(changes, options, user);
  }

  /** A player cannot end an effect its creature cannot end itself (`metadata.locked`: refuseLockedEnding). */
  async _preDelete(options, user) {
    if ( refuseLockedEnding(this, user, {options}) ) return false;
    return super._preDelete(options, user);
  }

  /**
   * A condition its creature is now immune to has no effect while that lasts (2024 Aura of Courage: "If a Frightened
   * ally enters the aura, that condition has no effect on that ally while there"; Aura of Devotion's Charmed).
   * @inheritDoc
   */
  get isSuppressed() {
    if ( super.isSuppressed ) return true;
    // An effect on an Item (an infusion) counts only while that Item does: equipped, and attuned when it or the binding
    // needs it. Nor while a `Suppress` rule of its creature matches where it came from (sourceSuppressed: an Antimagic
    // Field over a spell's effect or a magic item's binding).
    if ( this.parent?.documentName === "Item" ) return itemEffectSuppressed(this) || sourceSuppressed(this);
    if ( sourceSuppressed(this) ) return true;
    const actor = this.parent;
    // While its creature's immunities are worked out, that answers none (WildPathActor#getConditionImmunities).
    if ( (this.type !== "condition") || !this.system?.type || (typeof actor?.getConditionImmunities !== "function") ) return false;
    // One that holds only against some givers (ConditionImmunity's `from`) is judged on this condition's giver.
    return actor.getConditionImmunities(() => effectGiverActor(this)).includes(this.system.type);
  }

  /**
   * Rounds and turns no combat counts pass by world time, 6 seconds each. V14 counts them so only with a
   * `CONFIG.time.roundTime`, which would also move world time in combat; without one the first second ends them.
   * "Until combat ends" (`combatEnd`) has no such end to count to, and keeps V14's.
   * V14 also counts nothing while the active GM views another combat than the started one its creature is in. World time
   * stands still there: the effect is counted in that combat, and one of a single round ends at its expiry event there,
   * as V14 ends one it does not count.
   * Turns are counted from where the creature stands now on whose turn it began (`begunTurn`), as those joining, leaving or
   * taking over ahead of it are no turns passed.
   * @inheritDoc
   */
  _prepareCombatBasedDuration(duration, context) {
    const [combatId, , whose] = (this.flags?.wildpath?.begunTurn ?? "").split(":");
    const place = ((duration.units === "turns") && combatId && (combatId === this.start?.combat?.id))
      ? (this.start.combat.turns ?? []).findIndex(({id}) => id === whose) : -1;
    const counted = (place < 0) ? this : Object.create(this, {start: {value: {...this.start, turn: place}}});
    const prepared = super._prepareCombatBasedDuration.call(counted, duration, context);
    if ( (prepared.remaining !== Infinity) || !game._documentsReady || (prepared.expiry === "combatEnd") ) return prepared;
    const fight = [context?.combat, ...(game.combats ?? [])].find(combat => combat?.started && this.actor
      && combat.getCombatantsByActor(this.actor).length);
    if ( fight ) {
      if ( prepared.expiry && (prepared.value <= 1) ) return prepared;
      // shortcut: counted from its creature joining, as V14 counts one started in no combat; store `start` on that combat to count from the cast.
      const there = Object.create(this, {start: {value: {...this.start, combat: {id: fight.id}}}});
      return super._prepareCombatBasedDuration.call(there, prepared, (fight === context?.combat) ? context : undefined);
    }
    return super._prepareTimeBasedDuration({...prepared, units: "seconds", value: durationSeconds(prepared)}, context);
  }

  /**
   * A minute is ten rounds: turns move no world time, so an effect timed in seconds or longer counts 6 seconds for each round
   * of the running fight it is counted in too (timedStart), as a lasting area does (settleRoundEffects keeps them once that is over).
   * @inheritDoc
   */
  _prepareTimeBasedDuration(duration, context) {
    const start = game._documentsReady ? timedStart(this) : null;
    const [combatId, , whose] = (this.flags?.wildpath?.begunTurn ?? "").split(":");
    const seconds = fightSeconds(start, context, {byTurn: !duration.expiry, whose: (combatId === start?.combat.id) ? whose : null});
    const counted = seconds ? Object.create(this, {start: {value: {...this.start, time: this.start.time - seconds}}}) : this;
    return super._prepareTimeBasedDuration.call(counted, duration, context);
  }

  /**
   * The combat has passed on by the time a turn's end is told, and an effect prepared since then counts the next turn or
   * round already: it is counted at the turn that ended, so "until the end of your next turn" given on one's own turn outlasts it.
   * One timed in seconds or longer ends on the turn of whom the fight counts it by (timedStart).
   * @inheritDoc
   */
  isExpiryEvent(event, context) {
    // As stored: rounds no combat counts are prepared as seconds.
    const timed = !["rounds", "turns"].includes(this._source.duration.units);
    if ( (event === "turnEnd") && Number.isFinite(context?.turn)
      && (timed || (this.start?.combat?.id && (this.start.combat.id === context.combat?.id))) ) {
      const {remaining} = this.updateDuration(context);
      if ( Number.isFinite(remaining) && (remaining > 0) ) return false;
    }
    const start = (timed && this.duration.expiry && context?.combat) ? timedStart(this) : null;
    return super.isExpiryEvent.call(start ? Object.create(this, {start: {value: start}}) : this, event, context);
  }

  /**
   * An effect may grant a resource that needs its pool on the Actor (`GrantResource`). A custom effect's Actions
   * (`grantedActions`) are its creature's while it lasts, made here by the creating client; an Item binding's (`flags.wildpath.enchantment.grantedActions`) are
   * its Item's holder's (effectGrantedItems), and come with the Item to a new holder (WildPathItem#_onCreate).
   */
  _onCreate(data, options, userId) {
    super._onCreate(data, options, userId);
    if ( userId !== game.user.id ) return;
    // A pool it grants is stored by its Actor (WildPathActor#syncItemRecords).
    const holder = (this.parent?.documentName === "Item") ? this.parent.actor : this.parent;
    const granted = (this.parent?.documentName === "Item") ? this.flags?.wildpath?.enchantment?.grantedActions
      : this.flags?.wildpath?.conditionEffect?.definition?.grantedActions;
    if ( (holder?.documentName === "Actor") && granted?.length ) void createEffectGrantedItems(this, holder);
  }

  /**
   * A condition may bring others with it (2024 Unconscious is also Prone), given by the creating client before the creation
   * resolves, so whoever awaits it finds them. An undo puts back only what was there.
   * @inheritDoc
   */
  static async _onCreateOperation(documents, operation, user) {
    await super._onCreateOperation(documents, operation, user);
    if ( (user.id !== game.user.id) || operation.wildpath?.rollback ) return;
    for ( const {parent, system} of documents ) for ( const implied of WILDPATH.CONDITIONS[system?.type]?.implies ?? [] ) {
      const present = [...(parent?.effects ?? [])].some(effect => effect.system?.type === implied);
      if ( !present ) await parent?.toggleCondition?.(implied);
    }
  }

  /**
   * A possession (`hitPoints: "form"`) ending gives its creature back its own Hit Points here, on the deleting client and
   * awaited before the deletion, however it is deleted. Hit Points left that this client could not give the body ride in
   * the operation (`wildpath.formLeft`, by effect id, as V14's own Combatant adds `combatTurn`) to the active GM's hook.
   * One that stood its body aside (`inPlace`) is put back here too when the active GM deletes it, so a revert it awaits
   * (the body dropping at 0) goes on with both Tokens back; another client's deletion leaves that to the GM's hook.
   * @inheritDoc
   */
  static async _preDeleteOperation(documents, operation, user) {
    if ( (await super._preDeleteOperation(documents, operation, user)) === false ) return false;
    const activeGM = Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user.id);
    for ( const effect of documents ) {
      const left = await effect.parent?.releaseForm?.(effect);
      if ( left ) foundry.utils.setProperty(operation, `wildpath.formLeft.${effect.id}`, left);
      if ( activeGM ) await effect.parent?.releasePlace?.(effect);
    }
  }

  /**
   * A transformation effect deleted directly (e.g. from the sheet) still takes the form's copied Items. The Actions it
   * gave its creature (`grantedByEffect`) go with it, as an Item's go with that Item.
   */
  _onDelete(options, userId) {
    super._onDelete(options, userId);
    if ( userId !== game.user.id ) return;
    if ( this.flags?.wildpath?.transformation ) void this.parent?.deleteTransformationCopies?.(this.id, this,
      {ended: (options?.wildpath?.ended !== false) && !options?.wildpath?.rollback});
    const holder = (this.parent?.documentName === "Item") ? this.parent.actor : this.parent;
    if ( holder?.documentName !== "Actor" ) return;
    // A binding's by its Item too: a copied Item keeps its effects' ids, so two copies' bindings can share one.
    const fromItem = (this.parent.documentName === "Item") ? this.parent.id : null;
    const granted = [...(holder.items ?? [])].filter(item => (item.flags?.wildpath?.grantedByEffect === this.id)
      && (!fromItem || (item.flags.wildpath.grantedBy === fromItem))).map(item => item.id);
    if ( granted.length ) void holder.deleteEmbeddedDocuments("Item", granted);
  }

  /** @override A name that is a whole sentence (a Confusion row) would cross the map; its chat card says it. */
  _displayScrollingStatus(enabled) {
    if ( this.name.length <= 40 ) super._displayScrollingStatus(enabled);
  }

  /** @inheritDoc */
  static async _fromStatusEffect(statusId, effectData, options) {
    const condition = WILDPATH.CONDITIONS[statusId];
    if ( condition ) {
      effectData.type = "condition";
      effectData.system = {...effectData.system, type: statusId};
      if ( condition.ruleElements?.length ) {
        const serialized = condition.ruleElements.map((definition, index) => serializeRuleElementDefinition(definition, {index}));
        const failures = serialized.filter(result => !result.ok);
        if ( failures.length ) console.warn("Wild Path | Invalid condition RuleElement definitions", {statusId, failures});
        effectData.system.ruleElements = [
          ...(effectData.system.ruleElements ?? []),
          ...serialized.filter(result => result.ok).map(result => result.definition)
        ];
      }
      if ( condition.generator ) {
        const actor = options?.parent ?? options?.actor ?? null;
        const generated = condition.generator(actor);
        foundry.utils.mergeObject(effectData.system, generated, {overwrite: false});
      }
    }
    return super._fromStatusEffect(statusId, effectData, options);
  }
}
