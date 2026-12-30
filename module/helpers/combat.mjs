import {
  DURATION_UNITS,
  TIMELINE_EVENT_TYPES
} from "./combat-timeline.mjs";
import {workingEnchantmentKeys} from "./effect-sources.mjs";
import {uniqueStrings} from "./values.mjs";
import {collectionContents} from "./collections.mjs";

/** How far ahead of its rider a controlled mount stands in the turn order; a summon stands thousandths behind its caster. */
export const MOUNT_AHEAD = 0.0005;

export const TURN_RECOVERY_CODES = Object.freeze({
  OK: "OK",
  MISSING_COMBAT: "TURN_RECOVERY_MISSING_COMBAT",
  MISSING_COMBATANT: "TURN_RECOVERY_MISSING_COMBATANT",
  COMBATANT_NOT_IN_COMBAT: "TURN_RECOVERY_COMBATANT_NOT_IN_COMBAT",
  ACTOR_NOT_INCOMING_COMBATANT: "TURN_RECOVERY_ACTOR_NOT_INCOMING_COMBATANT",
  INVALID_LIFECYCLE: "TURN_RECOVERY_INVALID_LIFECYCLE"
});

/**
 * Whether a creature's movement is tracked: it is in an encounter, a combatant of a started combat (its Token's, for an
 * unlinked one), or controlled by one (`companion.controllers`: a summon with no turn of its own, Q32's scope, moves in
 * its controller's encounter, and has its movement back on its controller's turn: documents/combat.mjs). Outside one,
 * movement stays full and a move is not limited by Speed. Without combats to look at (no Foundry world), it is tracked.
 */
export function movementTracked(actor, {game=globalThis.game}={}) {
  if ( !game?.combats ) return true;
  return encountersOf(actor, game).length > 0;
}

/** The started combats a creature moves in: its own, or its controller's. */
const encountersOf = (actor, game) => !actor ? [] : [...(game?.combats ?? [])].filter(combat => combat?.started
  && [...(combat.combatants ?? [])].some(combatant => isCombatantOf(combatant, actor) || controls(combatant, actor)));

/** Whose turn it is in the encounters a creature moves in, to tell whether a turn has passed there; "" outside one. */
export function encounterTurnKey(actor, {game=globalThis.game}={}) {
  return encountersOf(actor, game).map(turnKeyOf).join();
}

/**
 * One turn of a combat as a key (combat, round, whose turn). By the Combatant, not its place: one joining or leaving ahead of
 * it (a mount) moves its place within the same turn, and another creature in the same place has a turn of its own.
 */
export const turnKeyOf = combat => `${combat.id}:${combat.round}:${combat.combatant?.id ?? combat.turn ?? 0}`;

/** Whether a Combatant's turn began in `round` and waits, an ally having taken over (Combat#takeTurn): it goes on with no second start. */
export const heldTurn = (combatant, round) => Boolean(round) && (combatant?.flags?.wildpath?.turnHeld === round);

/** The round of a Combatant's first turn in its fight, as its start recorded it (Combat#_onStartTurn): 1 until it has had one. */
export const beganIn = combatant => combatant?.flags?.wildpath?.firstTurn ?? 1;

/**
 * A Combatant's creature's uuid, without making an unlinked Token's Actor that isn't there yet (`Combatant#actor` does):
 * preparing one asks whose turn it is, so as a world loads with a combat under way it would make itself again, without end.
 */
const combatantActorUuid = combatant => (combatant?.token?.isLazyDelta ? `${combatant.token.uuid}.Actor.${combatant.actorId}`
  : combatant?.actor?.uuid);

/** Whether `combatant` is this creature (an unlinked Token's by its synthetic Actor). */
export const isCombatantOf = (combatant, actor) => (actor.uuid ? (combatantActorUuid(combatant) === actor.uuid) : (combatant?.actor === actor))
  || Boolean(actor.isToken && actor.token?.id && (combatant?.tokenId === actor.token.id));

const controls = (combatant, actor) => {
  const controllers = actor.system?.companion?.controllers ?? [];
  return controllers.length > 0 && controllers.includes(combatantActorUuid(combatant));
};

/** Whether an effect has `actor` act on its controller's turn too, with a Combatant of its own (`controllerTurn`: a controlled mount). */
const onControllerTurn = actor => collectionContents(actor.effects).some(effect => !effect.disabled
  && (effect.flags?.wildpath?.conditionEffect?.metadata?.controllerTurn === true));

/**
 * Whether the running turn is the one whose movement a creature spends: its own in its started combat, or its controller's
 * when it has no Combatant there (it has its movement back then) or acts then too (onControllerTurn). Any time is, where
 * movement isn't tracked.
 */
export function movementTurn(actor, {game=globalThis.game}={}) {
  if ( !game?.combats || !movementTracked(actor, {game}) ) return true;
  const started = [...game.combats].filter(combat => combat?.started);
  const own = started.filter(combat => [...(combat.combatants ?? [])].some(combatant => isCombatantOf(combatant, actor)));
  return own.some(combat => isCombatantOf(combat.combatant, actor))
    || ((!own.length || onControllerTurn(actor)) && started.some(combat => controls(combat.combatant, actor)));
}

/**
 * The spell a Readied creature holds (`storedCast` on its Readied, the common Ready a Spell): `{action: <Item id>, level}`,
 * or null. Another Readied beside it, holding none, leaves it any Action.
 */
export function readiedCast(actor) {
  const readied = [...(actor?.effects ?? [])].filter(effect => !effect.disabled && effect.statuses?.has?.("readied"));
  const stored = readied.map(effect => effect.flags?.wildpath?.conditionEffect?.definition?.storedCast ?? null);
  return stored.includes(null) ? null : (stored[0] ?? null);
}

/** Whether a Readied creature may answer with this Action: any, or only the spell it holds. */
export function readiedFor(actor, definition) {
  if ( !actor?.statuses?.has?.("readied") ) return false;
  const held = readiedCast(actor);
  return !held || [...(actor.items ?? [])].some(item => (item.id === held.action) && (item.system?.definition?.id === definition?.id));
}

/**
 * Whether an Action waits for its creature's turn: every way to pay it, or its controller's cost, takes the Action or the
 * Bonus Action, and the running turn is another's (`movementTurn`; its controller's turn does for one it commands).
 * Reactions, Legendary and Lair Actions pay with something else. A Readied creature's Action costs its Reaction then
 * (withReadiedCost), and a GM may do anything at any time. `definition` as written: Extra Attack's pool, left from its turn,
 * pays for no attack on another's.
 * @param {object|null|undefined} definition
 * @param {object|null|undefined} actor
 * @param {{game?: any, user?: any, controller?: object|null}} [options]
 * @returns {boolean}
 */
export function waitsForTurn(definition, actor, {game=globalThis.game, user=game?.user, controller=null}={}) {
  if ( user?.isGM || !game?.combats ) return false;
  const ways = costs => costs?.anyOf ?? [costs?.allOf ?? []];
  const takes = (way, ...capabilities) => (Array.isArray(way) ? way : [way]).some(cost => capabilities.includes(cost?.capability));
  if ( ![definition?.costs, definition?.controllerCosts].some(costs => ways(costs).length && ways(costs).every(way => takes(way, "action", "bonus-action"))) ) return false;
  if ( readiedFor(actor, definition) && ways(definition.costs).some(way => takes(way, "action")) ) return false;
  return !movementTurn(actor, {game}) && !(controller && movementTurn(controller, {game}));
}

/** The started combats, the one this client's tracker shows (`game.combat`) first. */
export const startedCombats = (game=globalThis.game) => [...new Set([game?.combat, ...(game?.combats ?? [])])].filter(combat => combat?.started);

/**
 * The started combat whose turns `actor` goes by, or null: the one it fights in, else its controller's, else the one the
 * tracker shows. `game.combat` alone is only what this client looks at, which may be another fight or none.
 */
export function fightOf(actor, game=globalThis.game) {
  const started = startedCombats(game);
  const holding = matches => started.find(combat => [...(combat.combatants ?? [])].some(combatant => matches(combatant, actor)));
  return (actor ? (holding(isCombatantOf) ?? holding(controls)) : null) ?? (game?.combat?.started ? game.combat : null);
}

/**
 * Where the fight that counts an effect timed in seconds or longer counts it from: V14's `start` with that `combat`, or null
 * when none of `fights` does. The one it began in, while its giver or its creature is in it (or neither is in any). One begun
 * before the fight, or in one they have left: the fight of its giver, else its creature's, from that one's joining and on
 * its turns, so all a spell sustains is counted alike. `members` gives a fight's Combatants.
 * @param {object} effect
 * @param {object[]} [fights]
 * @param {(combat: object) => object[]} [members]
 */
export function timedStart({start, actor, flags}, fights=startedCombats(), members=combat => [...(combat.combatants ?? [])]) {
  if ( !start || !fights.length ) return null;
  const {concentration, sourceRef} = flags?.wildpath?.conditionEffect ?? {};
  const giver = String(concentration?.sourceRef ?? sourceRef ?? "").replace(/^uuid:/, "");
  const tokenId = /^token:(?:[^.]*\.)?([^.]+)$/.exec(giver)?.[1];
  const gave = combatant => (tokenId && (combatant.tokenId === tokenId)) || (combatant.token?.uuid === giver)
    || (combatantActorUuid(combatant) === giver);
  const places = [giver ? gave : null, actor ? combatant => isCombatantOf(combatant, actor) : null].filter(Boolean)
    .flatMap(matches => fights.flatMap(combat => members(combat).filter(matches).map(combatant => ({combat, combatant}))));
  const began = fights.find(({id}) => id === (start.combat?.id ?? start.combat));
  if ( began && (!places.length || places.some(({combat}) => combat === began)) ) return {...start, combat: began};
  const [place] = places;
  return place ? {...start, combat: place.combat, combatant: place.combatant.id, initiative: place.combatant.initiative ?? null,
    round: place.combatant.roundJoined ?? 1, turn: null} : null;
}

/**
 * The turn of the fight `actor` goes by (fightOf), as a key (turnKeyOf); null outside a started combat.
 */
export function combatTurnKey(actor, game=globalThis.game) {
  const combat = fightOf(actor, game);
  return combat ? turnKeyOf(combat) : null;
}

/**
 * The `oneSpellSlotPerTurn` world setting's count for `actor`: `{key, turn, spent}`, `spent` once a spell cast with a slot is
 * recorded this combat turn (`flags.wildpath.onceUsed.<key>`). Null with the setting off, or outside combat.
 */
export function slotTurnOf(actor, game=globalThis.game) {
  let on = false;
  try { on = game?.settings?.get("wildpath", "oneSpellSlotPerTurn") === true; } catch (_error) {}
  const turn = on ? combatTurnKey(actor, game) : null;
  return turn ? {key: "spell-slot", turn, spent: actor?.flags?.wildpath?.onceUsed?.["spell-slot"] === turn} : null;
}

/** Whether an Action that takes a minute or longer (`longUse`) is refused now: a combat has started, as for a Ritual. */
export function tooLongForCombat(definition, actor, game=globalThis.game) {
  return Boolean(definition?.longUse) && (fightOf(actor, game) !== null);
}

/** The conditions in which a creature starts no Action of its own. */
const DOWN = ["dead", "unconscious"];
/** Whether a `requires` asks for that state (its condition, or 0 Hit Points): such an Action is meant for it. */
const asksDown = predicate => Array.isArray(predicate) ? predicate.some(asksDown) : Boolean(predicate) && (DOWN.includes(predicate.hasCondition)
  || [predicate.equals, predicate.atMost].some(part => (part?.value === 0) && String(part.path).endsWith("resources.health.value"))
  || asksDown(predicate.all) || asksDown(predicate.any));

/**
 * Whether `actor` is dead or Unconscious and so can't start this Action, free or not, in or out of a fight: their caps
 * (`ResourceCap`) refuse only what costs an Action, Bonus Action or Reaction. Not a vehicle, nor an Action whose
 * `requires` asks for that state. What the authority runs (a Trigger, a lasting area) is never asked.
 */
export function tooFarGone(definition, actor) {
  return (actor?.type !== "vehicle") && [...(actor?.statuses ?? [])].some(status => DOWN.includes(status)) && !asksDown(definition?.requires);
}

/**
 * What `actor` did this combat turn: whether it made an attack roll (`attackedThisTurn`: `flags.wildpath.attackTurn`), and
 * the statuses of its effects begun in it (`startedThisTurn.<status>`, from the turn each notes as it is given:
 * `flags.wildpath.begunTurn`, documents/active-effect.mjs): a spell's marker cast this turn, so its "on your later turns" Action waits (Telekinesis (Again), Q38). None
 * outside combat, where no turn exists (Q104's default: usable right after the cast). `at` (`{round, turn, combatantId}`) is a
 * turn that has ended, which the combat has already passed on from.
 */
export function turnFacts(actor, {game=globalThis.game, at=null}={}) {
  const fight = fightOf(actor, game);
  if ( !fight ) return {attackedThisTurn: false, startedThisTurn: {}};
  const whose = (at ? at.combatantId : fight.combatant?.id) ?? at?.turn ?? fight.turn ?? 0;
  const turn = `${fight.id}:${at?.round ?? fight.round}:${whose}`;
  return {attackedThisTurn: actor?.flags?.wildpath?.attackTurn === turn,
    startedThisTurn: Object.fromEntries([...(actor?.effects ?? [])].filter(effect => effect.flags?.wildpath?.begunTurn === turn)
      .flatMap(effect => [...(effect.statuses ?? [])].map(status => [status, true])))};
}

/** Why the light a `requires` asks for is wrong, by the test it makes of it. */
const LIGHT_REASONS = {"not inBrightLight": "WILDPATH.ACTIONBAR.Reason.BrightLight", inSunlight: "WILDPATH.ACTIONBAR.Reason.NeedsSunlight"};
/**
 * Why what an Action `requires` does not hold, as a lang key: its own words (`metadata.requiresReason`), else the light, when
 * that part of it fails (`holds` tests a part); null for neither.
 */
export function requiresReason(definition, holds) {
  if ( definition?.metadata?.requiresReason ) return String(definition.metadata.requiresReason);
  for ( const part of definition?.requires?.all ?? [definition?.requires] ) {
    const reason = LIGHT_REASONS[part?.not ? `not ${part.not.equals?.path}` : part?.equals?.path];
    if ( reason && !holds(part) ) return reason;
  }
  return null;
}

/**
 * What an Action's `requires` predicate sees of its creature: its data (`actorSystem`), and whether it already made an
 * attack roll this combat turn (`attackedThisTurn`: Reckless Attack, "your first attack roll on your turn";
 * `flags.wildpath.attackTurn`). The authority and the action bar both read it; both name the `controller` paying a
 * vehicle's crew Action.
 */
export function requiresContext(actor, {game=globalThis.game, controller=null}={}) {
  const fight = fightOf(actor, game);
  const turn = combatTurnKey(actor, game);
  // `actor`: what it wears (`wearing`: Martial Arts' strikes need no armor or Shield).
  return {actor: actor ?? null, actorSystem: actor?.system ?? null, ...turnFacts(actor, {game}),
    // Whether it is missing Hit Points, as a Trigger's and a target's `damaged` (false: unhurt).
    damaged: Number(actor?.system?.resources?.health?.value) < Number(actor?.system?.resources?.health?.max),
    // Its statuses (`hasCondition`: Expeditious Retreat's Bonus Action Dash while its spell's marker lasts).
    conditions: [...(actor?.statuses ?? [])],
    // How far a possession's Token stands from its body's (`form.distance`: WildPathActor#formDistance; null without one).
    form: {distance: actor?.formDistance ?? null},
    // Quickened Spell this turn: no other spell of level 1+ (`flags.wildpath.quickenedTurn`).
    quickenedThisTurn: (turn !== null) && (actor?.flags?.wildpath?.quickenedTurn === turn),
    // A Magic action this turn (`flags.wildpath.magicTurn`: a spell cast with the Action).
    magicActionThisTurn: (turn !== null) && (actor?.flags?.wildpath?.magicTurn === turn),
    // The keys of its Items' bindings that give their benefits now (`enchantments.<key>`: equipped, and attuned when they
    // need it), so what a magic item's binding carries is used only through it (Luck Blade's Wish, Q43 (c)).
    enchantments: Object.fromEntries([...(actor?.items ?? [])].flatMap(item => workingEnchantmentKeys(item)).map(key => [key, true])),
    // The same by Item (`enchantedItems.<item id>.<key>`), so what one Item's binding carries greys with that Item alone
    // when another of its creature's Items has a binding of the same key (two infusions of one Infuse Item key).
    enchantedItems: Object.fromEntries([...(actor?.items ?? [])].map(item => [item.id, workingEnchantmentKeys(item)])
      .filter(([, keys]) => keys.length).map(([id, keys]) => [id, Object.fromEntries(keys.map(key => [key, true]))])),
    // A vehicle's: the roles (`aboard.crew`) its `controller`, the creature using its Action, holds aboard it; with none
    // named, those any creature aboard holds.
    aboard: Object.fromEntries((actor?.system?.aboard ?? []).filter(entry => !controller || (entry.actorUuid === controller.uuid))
      .map(entry => [entry.role, true])),
    // Whether its turn is the running one in a started combat (`ownTurn`): "on your turn", such as a phantasm's damage
    // dealt only on its caster's turns. Outside a started combat any time is its turn, as for a Trigger's `ownTurn`.
    ownTurn: !fight || runningTurnOf(actor, fight),
    // Whether it may spend its movement now other than by moving (`movementTurn`: standing up).
    movementTurn: movementTurn(actor, {game}),
    // ... and whether that is its first turn of this combat (beganIn). False outside a started combat.
    firstTurn: runningTurnOf(actor, fight) && (fight.round === beganIn(fight.combatant)),
    // Whether it has had a turn in that combat, the running one included (2024 Alert's swap comes before it).
    acted: Boolean(actor?.uuid) && (runningTurnOf(actor, fight) || [...(fight?.combatants ?? [])]
      .some(entry => (entry.flags?.wildpath?.turnStarted > 0) && (combatantActorUuid(entry) === actor.uuid))),
    // Whether it is first in that combat's Initiative order.
    firstInOrder: Boolean(fight?.turns?.[0]) && (combatantActorUuid(fight.turns[0]) === actor?.uuid),
    // Its `controller`'s, the creature taking its Action for it: its data and whether its turn is the running one
    // (`controller.ownTurn`), so a spectral pack's free move waits for its caster to have moved on its own turn (Q33).
    ...(controller ? {controller: {actorSystem: controller.system ?? null, ownTurn: runningTurnOf(controller, fightOf(controller, game))}} : {})};
}

/** Whether the running combatant of `fight` (fightOf) is this creature (an unlinked Token's by its synthetic Actor's uuid). */
export function runningTurnOf(actor, fight) {
  return Boolean(fight && actor?.uuid && (combatantActorUuid(fight.combatant) === actor.uuid));
}

/**
 * What putting `item` on, or taking it off, takes `actor` in an encounter (2024): a Shield the Action, on its own turn
 * (`{action: true, ownTurn}`); body armor minutes, so none of it (`{action: false}`). Null for anything else, and outside one.
 */
export function donningOf(item, actor, {game=globalThis.game}={}) {
  const armor = item?.system?.armor;
  if ( !armor || !game?.combats || !movementTracked(actor, {game}) ) return null;
  return (armor === "shield") ? {action: true, ownTurn: movementTurn(actor, {game})} : {action: false};
}

/**
 * Has `actor` pay for putting `item` on, or taking it off, now (donningOf). Null once it may, else why not, with nothing
 * spent: `ArmorInCombat` or `ShieldAction` (under both `WILDPATH.SHEET` and HANDOVER's `Refused`).
 */
export async function payDonning(item, actor, {game=globalThis.game}={}) {
  const donning = donningOf(item, actor, {game});
  if ( !donning ) return null;
  if ( !donning.action ) return "ArmorInCombat";
  return (donning.ownTurn && await actor.spendResource("action", 1)) ? null : "ShieldAction";
}

/* -------------------------------------------- */

/**
 * Convert Foundry's managed Combat#_onStartTurn workflow into WildPath's semantic turn event.
 *
 * It consumes post-update Combat state and the actual
 * incoming Combatant supplied by Foundry's designated-GM lifecycle.
 * @param {object} combat
 * @param {object} combatant
 * @param {object} context
 * @returns {object[]}
 */
export function getCombatTurnStartLifecycleEvents(combat, combatant, context={}) {
  if ( !combat || !combatant ) return [];
  const round = normalizePositiveInteger(context?.round ?? combat.round, 1);
  const turn = normalizeNonNegativeInteger(context?.turn ?? combat.turn, 0);
  return [createCombatLifecycleEvent(TIMELINE_EVENT_TYPES.TURN_START, combat, combatant, {round, turn})];
}

/* -------------------------------------------- */

/**
 * Convert a Combat deletion/end hook into a semantic combat-end lifecycle event.
 * @param {object} combat
 * @returns {object[]}
 */
export function getCombatEndLifecycleEvents(combat) {
  if ( !combat ) return [];
  const round = normalizePositiveInteger(combat.round, 1);
  const turn = normalizeNonNegativeInteger(combat.turn, 0);
  const combatant = combat.turns?.[turn] ?? combat.combatant ?? null;
  return [
    createCombatLifecycleEvent(TIMELINE_EVENT_TYPES.COMBAT_END, combat, combatant, {round, turn})
  ];
}

/* -------------------------------------------- */

/** The tags a Forbid checks a rest by: `rest` and `rest:<recovery>` (`rest:shortRest`, `rest:longRest`). */
export const restTags = recovery => ["rest", `rest:${recovery}`];

/**
 * Convert a rest action into semantic rest lifecycle events for duration expiry.
 * @param {object} [options]
 * @param {object|null} [options.actor]
 * @param {object[]} [options.actors]
 * @param {"shortRest"|"longRest"} [options.restType]
 * @param {string} [options.type]
 * @returns {object[]}
 */
export function getRestLifecycleEvents({
  actor=null,
  actors=[],
  restType=DURATION_UNITS.SHORT_REST,
  type=TIMELINE_EVENT_TYPES.REST_COMPLETE
}={}) {
  if ( ![DURATION_UNITS.SHORT_REST, DURATION_UNITS.LONG_REST].includes(restType) ) return [];
  const actorIds = uniqueStrings([actor, ...actors].map(entry => entry?.id ?? entry?.actorId ?? entry));
  return [{
    type,
    restType,
    actorIds,
    round: null,
    turn: null,
    combatId: null,
    combatantId: null,
    actorId: actorIds[0] ?? null,
    tokenId: null
  }];
}

/* -------------------------------------------- */

/**
 * Validate that turn-resource recovery is being requested from Foundry's managed Combat turn
 * workflow. The production caller is WildPathCombat#_onStartTurn, which Foundry invokes after the
 * Combat document update for the actual incoming Combatant on one designated GM client.
 * @param {object} options
 * @returns {object}
 */
export function validateTurnRecoveryContext({
  actor=null,
  combat=null,
  combatant=null,
  events=[],
  context=null
}={}) {
  if ( !combat ) return turnRecoveryFailure(TURN_RECOVERY_CODES.MISSING_COMBAT, "Turn recovery requires a Combat document context.");
  if ( !combatant ) return turnRecoveryFailure(TURN_RECOVERY_CODES.MISSING_COMBATANT, "Turn recovery requires the incoming Combatant.");
  if ( !combatantBelongsToCombat(combat, combatant) ) {
    return turnRecoveryFailure(TURN_RECOVERY_CODES.COMBATANT_NOT_IN_COMBAT, "Incoming Combatant is not embedded in the Combat document.");
  }
  if ( !combatContainsCombatant(combat, combatant) ) {
    return turnRecoveryFailure(TURN_RECOVERY_CODES.COMBATANT_NOT_IN_COMBAT, "Incoming Combatant is not represented in the Combat context.");
  }
  if ( !actorMatchesCombatant(actor, combatant) ) {
    return turnRecoveryFailure(TURN_RECOVERY_CODES.ACTOR_NOT_INCOMING_COMBATANT, "Actor does not match the incoming Combatant.");
  }
  if ( !combatantIsCurrentTurn(combat, combatant) ) {
    return turnRecoveryFailure(TURN_RECOVERY_CODES.INVALID_LIFECYCLE, "Incoming Combatant is not the Combat document's current turn.");
  }
  if ( !combatContextMatchesCombat(combat, context) ) {
    return turnRecoveryFailure(TURN_RECOVERY_CODES.INVALID_LIFECYCLE, "Turn recovery context does not match the committed Combat round and turn.");
  }
  const turnStart = findTurnStartEventForActor({actor, combat, combatant, events});
  if ( !turnStart ) {
    return turnRecoveryFailure(TURN_RECOVERY_CODES.INVALID_LIFECYCLE, "Turn recovery requires a matching turnStart lifecycle event.");
  }

  return {
    ok: true,
    code: TURN_RECOVERY_CODES.OK,
    event: turnStart
  };
}

/* -------------------------------------------- */

function createCombatLifecycleEvent(type, combat, combatant, {round, turn}) {
  return {
    type,
    combatId: combat.id ?? combat._id ?? null,
    round,
    turn,
    combatantId: combatant?.id ?? combatant?._id ?? null,
    actorId: combatant?.actor?.id ?? combatant?.actorId ?? null,
    tokenId: combatant?.tokenId ?? combatant?.token?.id ?? null
  };
}

function combatantBelongsToCombat(combat, combatant) {
  const parent = combatant?.parent ?? combatant?.combat ?? null;
  return parent === combat;
}

function combatContainsCombatant(combat, combatant) {
  return combatantCandidates(combat).some(candidate => combatantsMatch(candidate, combatant));
}

function combatantCandidates(combat) {
  return [
    ...collectionContents(combat?.turns),
    ...collectionContents(combat?.combatants),
    combat?.combatant
  ].filter(Boolean);
}

function combatantsMatch(left, right) {
  if ( left === right ) return true;
  const leftRefs = combatantRefs(left);
  const rightRefs = combatantRefs(right);
  return leftRefs.some(ref => rightRefs.includes(ref));
}

function combatantRefs(combatant) {
  return uniqueStrings([
    combatant?.id,
    combatant?._id,
    combatant?.uuid,
    combatant?.tokenId ? `token:${combatant.tokenId}` : null,
    combatant?.token?.id ? `token:${combatant.token.id}` : null
  ]);
}

function actorMatchesCombatant(actor, combatant) {
  if ( !actor || !combatant ) return false;
  if ( combatant.actor ) {
    if ( combatant.actor === actor ) return true;
    const combatantActorUuid = combatant.actor.uuid ?? null;
    return Boolean(combatantActorUuid && actor.uuid && combatantActorUuid === actor.uuid);
  }
  const actorId = actor.id ?? actor._id ?? null;
  return Boolean(actorId && combatant.actorId && actorId === combatant.actorId);
}

function combatantIsCurrentTurn(combat, combatant) {
  const current = combat?.combatant ?? combat?.turns?.[combat?.turn] ?? null;
  return combatantsMatch(current, combatant);
}

function combatContextMatchesCombat(combat, context) {
  if ( !context || typeof context !== "object" ) return false;
  const round = Number(context.round);
  const turn = Number(context.turn);
  if ( !Number.isInteger(round) || round < 1 ) return false;
  if ( !Number.isInteger(turn) || turn < 0 ) return false;
  if ( combat?.round != null && Number(combat.round) !== round ) return false;
  if ( combat?.turn != null && Number(combat.turn) !== turn ) return false;
  return true;
}

function findTurnStartEventForActor({actor, combat, combatant, events=[]}) {
  return collectionContents(events).find(event => {
    if ( event?.type !== TIMELINE_EVENT_TYPES.TURN_START ) return false;
    if ( event.combatId && combat?.id && event.combatId !== combat.id ) return false;
    if ( event.combatantId && combatant?.id && event.combatantId !== combatant.id ) return false;
    if ( event.tokenId && combatant?.tokenId && event.tokenId !== combatant.tokenId ) return false;
    const actorId = actor?.id ?? actor?._id ?? null;
    if ( event.actorId && actorId && event.actorId !== actorId ) return false;
    return true;
  }) ?? null;
}

function turnRecoveryFailure(code, reason) {
  return {ok: false, code, reason};
}

function normalizePositiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 1 ? Math.floor(number) : fallback;
}

function normalizeNonNegativeInteger(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}

/** Why a rest of this kind gives `actor` nothing (Actor#restBenefits), as a text key: no Short Rests left, or 0 Hit Points. */
export const noRestReason = (actor, recovery) => (actor.restBenefits(recovery, {limited: false}) ? "WILDPATH.REST.NoMoreShort" : "WILDPATH.REST.NoBenefit");
