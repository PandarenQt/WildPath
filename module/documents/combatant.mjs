import {ROLL_TYPES, bonusDiceRequest, combineRollModes, createD20RollRequest, d20FormulaWith} from "../helpers/rolls.mjs";
import {actorAbilityModifier} from "../helpers/combat-statistics.mjs";
import {sunlightContext} from "../adapters/foundry-v14-sunlight.mjs";
import {environmentContext} from "../adapters/foundry-v14-environment.mjs";
import {fearContext} from "../adapters/foundry-v14-fear.mjs";
import {planeHidesFromUser} from "../adapters/foundry-v14-senses.mjs";
import {requestShownDice, requestShownRoll} from "../adapters/foundry-digital-roll-provider.mjs";
import {askSituations} from "../applications/situations.mjs";

const FoundryCombatantDocument = globalThis.foundry?.documents?.Combatant ?? globalThis.Combatant;

/** Initiative is an Agility check (2024's Dexterity): these domains carry its advantage, disadvantage and Modifiers. */
const INITIATIVE_DOMAINS = Object.freeze(["initiative", "check", "check.agility"]);

/** What its rules' predicates see of where it stands: a creature in sunlight with Sunlight Sensitivity has Disadvantage. */
const standing = ({token}) => ({...sunlightContext(token), ...environmentContext(token), ...fearContext(token)});

/**
 * A Combatant's initiative as a d20 test: `{rollMode, modifier, dice}`, or null for a creature with no roll modes.
 * `situations`: those its roller said hold.
 */
function initiativeTest(combatant, situations=[]) {
  const actor = combatant.actor;
  if ( !actor?.getRollModes ) return null;
  const statistic = actor.getStatistic?.([...INITIATIVE_DOMAINS], {auras: true, context: {...standing(combatant), situations}});
  return {
    rollMode: combineRollModes(actor.getRollModes([...INITIATIVE_DOMAINS], {context: {...standing(combatant), situations}})),
    modifier: (statistic?.totalModifier ?? 0) + (actorAbilityModifier(actor, "agility") ?? 0),
    // Its Modifiers' dice (+1d4 to checks), as on a check.
    dice: statistic?.dice ?? []
  };
}

/**
 * The Combatant document subclass: initiative rolls with the creature's advantage or disadvantage (Incapacitated
 * and Poisoned have disadvantage in 2024) and its initiative and check Modifiers (Exhaustion).
 */
export default class WildPathCombatant extends FoundryCombatantDocument {

  /** @inheritDoc Nor one on a plane none of this user's creatures sees into (Ethereal): both turn orders leave it out. */
  get visible() {
    return super.visible && !planeHidesFromUser(this.token);
  }

  /** @override */
  _getInitiativeFormula(test=initiativeTest(this)) {
    const formula = super._getInitiativeFormula();
    return test ? d20FormulaWith([formula, ...test.dice.map(die => `${die.sign < 0 ? "-" : "+"} ${die.number}d${die.faces}`)].join(" "), test) : formula;
  }

  /**
   * What the monsters that share one initiative roll have in common (the `sharedInitiative` setting), or null for a creature
   * that rolls for itself: no NPC, or a player's. Alike are the Tokens of one Actor, and of Actors of one name imported from
   * one compendium creature, as each drop from a compendium makes a new Actor. A summon is alike only within its cast (Q99).
   * One whose bonus or advantage differs now (Poisoned, surprised) rolls apart, unless `formula` replaces them.
   */
  initiativeLikeness(formula=null) {
    const {actor, token} = this;
    if ( (actor?.type !== "npc") || !this.isNPC ) return null;
    const base = token?.baseActor ?? actor;
    const source = base.flags?.wildpath?.summonSource ?? base._stats?.compendiumSource;
    return JSON.stringify([source ? [source, base.name] : base.uuid, token?.flags?.wildpath?.summon?.at ?? null,
      formula ? null : [initiativeTest(this), actor.getSituations?.(["initiative"], {context: standing(this)}) ?? []]]);
  }

  /**
   * Its initiative rolled by the dice policy, as every roll outside an Action (`requestShownRoll`): a physical roller types
   * the d20; an explicit formula is typed as its total. `{result, roll}`, or null when closed unrolled. Its roller first says
   * which situations hold, of the rules on `initiative` itself: one on every check is about a check's subject.
   * @param {string|null} [formula]
   * @param {string} [name] Who the roll is for: a group of identical monsters says so.
   */
  async rollInitiativeDice(formula=null, name=this.name) {
    const title = game.i18n.format("COMBAT.RollsInitiative", {name});
    const test = formula ? null : initiativeTest(this, await askSituations(this.actor?.getSituations?.(["initiative"], {context: standing(this)}) ?? [],
      {title, name}));
    if ( !test ) return requestShownDice(formula || this._getInitiativeFormula(), {title});
    const {dice, ...d20} = test;
    const resolutionId = `initiative:${foundry.utils.randomID()}`;
    return requestShownRoll(createD20RollRequest({id: `${resolutionId}:roll`, resolutionId, type: ROLL_TYPES.INITIATIVE,
      formula: this._getInitiativeFormula(test), ...d20, ...bonusDiceRequest(dice, {known: true, value: test.modifier})}), {title});
  }

  /**
   * An initiative set where there was none counts as rolled (`initiative.rolled`, foundry-multiplayer-runtime): every
   * client's update hook sees the operation's `wildpath.initiativeRolled[id]`, so a later edit, re-sort or Portent's
   * replacement is not taken for a roll. Keyed by id: one operation's options are shared by every Combatant it updates.
   * A new number ends the place it chose in the order (turnPlace), else that would come back with the old number.
   * @override
   */
  async _preUpdate(changes, options, user) {
    const allowed = await super._preUpdate(changes, options, user);
    if ( (allowed !== false) && !Number.isFinite(this.initiative) && Number.isFinite(changes?.initiative) ) {
      ((options.wildpath ??= {}).initiativeRolled ??= {})[this.id] = true;
    }
    if ( this.flags?.wildpath?.turnPlace && ("initiative" in changes) && (changes.initiative !== this.initiative)
      && !("turnPlace" in (changes.flags?.wildpath ?? {})) ) changes.flags = {...changes.flags, wildpath: {...changes.flags?.wildpath, turnPlace: null}};
    return allowed;
  }

  /**
   * Foundry has every write of a Combatant set the turn to the place its client saw the running creature in. One that moves
   * nobody (a turn's end being recorded) says nothing of it, else it would pass an ally by that took over meanwhile.
   * @override
   */
  static async _preUpdateOperation(documents, operation, user) {
    const placed = operation.combatTurn !== undefined;
    const allowed = await super._preUpdateOperation(documents, operation, user);
    const moves = ({initiative, flags}) => (initiative !== undefined) || ["before", "turnPlace"].some(key => key in (flags?.wildpath ?? {}));
    if ( placed ) return allowed;
    if ( operation.updates.some(moves) ) (operation.wildpath ??= {}).turnStays = true; // as each client sees it (Combat's `#keepTurn`)
    else delete operation.combatTurn;
    return allowed;
  }

  /** @override Foundry's roll, by the dice policy; closed unrolled, its initiative stays as it was. */
  async rollInitiative(formula) {
    await globalThis.game?.wildpath?.fights?.beforeInitiative?.(this.parent);
    const shown = await this.rollInitiativeDice(formula);
    const natural = formula ? null : shown?.result.natural;
    return shown ? this.update({initiative: shown.result.total},
      Number.isInteger(natural) ? {wildpath: {initiativeNaturals: {[this.id]: natural}}} : {}) : this;
  }
}
