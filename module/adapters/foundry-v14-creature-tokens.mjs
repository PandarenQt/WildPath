/**
 * Where a creature is, on any Scene. Not `Actor#getActiveTokens` (only the Scene the canvas shows) nor `game.combat`
 * (the combat the tracker shows): the active GM, who resolves automation, may be viewing another Scene.
 */
import { WILDPATH } from "../config.mjs";
import { collectionContents } from "../helpers/collections.mjs";
import { beganIn } from "../helpers/combat.mjs";
/** Every Token that is `actor` on any Scene: a synthetic Actor's own, else the world Actor's linked ones. */
export function creatureTokens(actor) {
    if (!actor)
        return [];
    if (actor.isToken)
        return actor.token ? [actor.token] : [];
    return actor.getDependentTokens?.({ linked: true, concreteOnly: true }) ?? [];
}
/**
 * Whether a scan of the world's creatures asks `token` for its Actor: always once V14 has built it, else (`isLazyDelta`)
 * only when `carries` finds what the scan looks for in its stored data. Building every unlinked creature of every Scene
 * froze big worlds.
 */
export function worthBuilding(token, carries) {
    return !token.isLazyDelta || carries(token._source?.delta ?? {}, token.baseActor ?? {});
}
/** Whether a stored list (an Array) or a document's collection has anything in it. */
export const holds = (list) => Boolean(list?.length || list?.size);
/** `token`'s Combatant (on its own Scene) in `combat`, or null. */
export function combatantOf(token, combat) {
    if (!token?.id)
        return null;
    return [...(combat?.combatants ?? [])].find(entry => (entry.tokenId === token.id) && (entry.sceneId === token.parent?.id)) ?? null;
}
/** Whether `token`'s creature is in `combat`: by this Token, or a linked one by any of its Tokens or none. */
export function inFight(token, combat) {
    return Boolean(combatantOf(token, combat)) || (token.actorLink === true) && [...(combat.combatants ?? [])].some(({ actorId }) => Boolean(actorId) && (actorId === token.actorId));
}
/** The combat holding `token`'s Combatant, a started one before one not begun yet (initiative comes first); or null. */
export function combatOf(token, game = globalThis.game) {
    const holding = [...(game?.combats ?? [])].filter(combat => combatantOf(token, combat));
    return holding.find(combat => combat.started) ?? holding[0] ?? null;
}
/**
 * What a Combatant is sorted by: its initiative and id, or those of the place it chose, until its own initiative changes.
 * Not written to `initiative`: tied creatures could not trade, and its mount, its summons and its kind go by that number.
 */
export function turnPlace({ id, initiative = null, flags }) {
    const place = flags?.wildpath?.turnPlace;
    return (place && (place.own === initiative)) ? { initiative: place.initiative, id: place.id ?? id } : { initiative, id };
}
/** Whether a Combatant stands in a place other than its own initiative's. */
export function movedPlace(combatant) {
    const { id, initiative } = turnPlace(combatant);
    return (id !== combatant.id) || (initiative !== (combatant.initiative ?? null));
}
/**
 * The fight in which two Tokens may trade Initiative (an Action's `swapInitiative`) and the update that does it, or null:
 * both have rolled in it. V14 keeps the turn with the creature on it, so once the fight has begun neither may be on its turn,
 * and both turns of this round are still to come or both are over: else one would act twice and the other not at all.
 */
export function initiativeSwap(token, other, game) {
    const combat = combatOf(token, game ?? undefined);
    const [own, theirs] = [combatantOf(token, combat), combatantOf(other, combat)];
    if (!combat || !own || !theirs || (own === theirs) || !Number.isFinite(own.initiative) || !Number.isFinite(theirs.initiative))
        return null;
    if (combat.started) {
        const now = combat.turn ?? 0;
        const [mine, others] = [own, theirs].map(entry => Math.sign((combat.turns ?? []).findIndex(({ id }) => id === entry.id) - now));
        if (!mine || (mine !== others))
            return null;
    }
    // A place either took goes with its number, else one would come out on the other side of the running turn.
    const placed = [own, theirs].some(movedPlace);
    const takes = (entry, from) => ({ _id: entry.id, initiative: from.initiative,
        ...(placed ? { flags: { wildpath: { turnPlace: { own: from.initiative, ...turnPlace(from) } } } } : {}) });
    return { combat, updates: [takes(own, theirs), takes(theirs, own)] };
}
/**
 * Whether `actor` is dead (Foundry's Defeated status, `CONFIG.specialStatusEffects.DEFEATED`): an object, no longer a
 * creature, so an area or an aura passes it by. An Action aimed at it alone still reaches it (Revivify).
 */
export function deadCreature(actor) {
    const defeated = globalThis.CONFIG?.specialStatusEffects?.DEFEATED ?? "dead";
    return new Set(actor?.statuses ?? []).has(defeated);
}
/**
 * Whether `actor` is dead and `token`, about to be removed for it (`flags.wildpath.leavesAtDeath`, foundry-v14-dying), takes
 * its creature along: an unlinked one's effects go with it, and the server refuses a write on them once it is gone.
 */
export function goesWithDeath(token, actor) {
    return Boolean(token?.flags?.wildpath?.leavesAtDeath && actor?.isToken && deadCreature(actor));
}
/**
 * The Token of the creature `token`'s rides (`flags.wildpath.mount`, foundry-v14-mounts), or null. Its rider fills the
 * mount's space, for distances and an Action's area (foundryTokenToSpace), and moves only with it.
 */
export function mountOf(token) {
    const rider = token;
    const id = rider?.flags?.wildpath?.mount;
    return (id ? rider.parent?.tokens?.get?.(id) : null) ?? null;
}
/** The Tokens riding `token`'s creature on its Scene. */
export function ridersOf(token) {
    return collectionContents(token?.parent?.tokens).filter(other => mountOf(other) === token);
}
/**
 * Whether `token` lies on a creature (a hold's body, flagged `holds` by foundry-v14-holders, or a rider on its mount): it
 * holds no space and gives no cover, so every occupancy, landing, placement and cover check leaves it out.
 */
export function liesOnCreature(token) {
    return Boolean(token?.flags?.wildpath?.holds) || (mountOf(token) !== null);
}
/**
 * The plane `actor` is on: the `plane` of the first of its statuses whose config (WILDPATH.CONDITIONS) names one (Ethereal's
 * "ethereal"), or null for the world everyone else is in. Two creatures reach each other only when their planes are equal:
 * neither targets the other, an area leaves out one on another plane, and it neither blocks, covers nor holds a space.
 * A status that `removes` its creature from the scene (Trapped) puts it on a plane of its own, so two held creatures
 * standing near each other don't reach each other either.
 */
export function planeOf(actor) {
    const conditions = WILDPATH.CONDITIONS ?? {};
    const statuses = [...(actor?.statuses ?? [])];
    const removing = statuses.find(status => conditions[status]?.removes);
    if (removing)
        return `${conditions[removing]?.plane ?? removing}:${actor?.uuid ?? ""}`;
    for (const status of statuses) {
        const plane = conditions[status]?.plane;
        if (plane)
            return plane;
    }
    return null;
}
/**
 * The senses by which a creature elsewhere sees into the plane `actor` is on (its status's `seenBy`), or null where anyone
 * sees it: in the world, or on a plane whose status names none.
 */
export function planeSeenBy(actor) {
    const conditions = WILDPATH.CONDITIONS ?? {};
    const plane = planeOf(actor);
    return [...(actor?.statuses ?? [])].map(status => conditions[status]).find(config => config?.plane && (config.plane === plane))?.seenBy ?? null;
}
/** One Token of `actor`: the one fighting in a started combat, else one on the active Scene, else its first; or null. */
export function creatureToken(actor, game = globalThis.game) {
    const tokens = creatureTokens(actor);
    return tokens.find(token => combatOf(token, game)?.started) ?? tokens.find(token => token.parent?.active) ?? tokens[0] ?? null;
}
/** Whether `token`'s creature is where that Token stands: one with Tokens on several Scenes is on creatureToken's alone. */
export function isWhereItIs(token) {
    const actor = token.actor;
    return creatureTokens(actor).every(other => other.parent === token.parent) || (creatureToken(actor)?.parent === token.parent);
}
/** Where a lasting thing begins now in `combat`: its round, its turn and whose turn it is; null outside combat. */
export function combatStart(combat) {
    if (!combat)
        return null;
    const combatantId = combat.combatant?.id;
    return { combatId: combat.id, round: combat.round, turn: combat.turn, ...(combatantId ? { combatantId } : {}) };
}
/** The started combat whose turn is `token`'s now, or null. */
export function ownTurnCombat(token, game = globalThis.game) {
    const combat = combatOf(token, game);
    const placed = combat?.started ? combatantOf(token, combat) : null;
    return (placed?.id && (combat.combatant?.id === placed.id)) ? combat : null;
}
/** Whether it is `token`'s first turn of its started combat now (beganIn: a later round than 1 for one that joined then). */
export function firstTurnOf(token, game) {
    const combat = ownTurnCombat(token, game ?? undefined);
    return Boolean(combat) && (combat.round === beganIn(combatantOf(token, combat)));
}
/**
 * What an attack's predicates see of its attacker's started combat: its `round`, whether this is the attacker's first
 * turn of it (`firstTurn`: firstTurnOf), whether it is first in its Initiative order (`firstInOrder`), and whether the target has taken a turn
 * in it yet (`targetActed`: 2024 Assassinate's first round against a creature that hasn't). A target with no Combatant
 * there has not; one whose turn is now has. Empty outside a started combat.
 * That is its recorded turn start (Combat's `turnStarted`), so one that joined ahead of the current turn has not acted.
 */
export function combatTurnContext(attackerToken, targetToken, game = globalThis.game) {
    const combat = combatOf(attackerToken, game);
    if (!combat?.started)
        return {};
    const placed = combatantOf(targetToken, combat);
    const firstTurn = firstTurnOf(attackerToken, game);
    const own = combatantOf(attackerToken, combat);
    const current = combat.turns?.[combat.turn ?? -1]?.id;
    return { round: combat.round, firstTurn, firstInOrder: Boolean(own?.id) && (combat.turns?.[0]?.id === own.id), targetActed: Boolean(placed) && ((placed.flags?.wildpath?.turnStarted ?? 0) > 0 || (placed.id === current)) };
}
/**
 * Whether `rounds` rounds have passed since `start` at this turn of `combat`: from the start of the turn it began on,
 * that many rounds later. That turn is its Combatant's place now, since Combatants joining or leaving ahead of it move
 * it (a summon rolling its own Initiative, Q32); else the place recorded. In another combat, or outside one, none pass.
 */
function roundsPassed(start, rounds, combat) {
    return (rounds > 0) && (roundsSince(start, combat) >= rounds);
}
/** The whole rounds passed since `start` at this turn of `combat`, as roundsPassed counts them; 0 in another combat or none. */
function roundsSince(start, combat) {
    if (!combat || !start || (start.combatId !== combat.id))
        return 0;
    const placed = start.combatantId ? (combat.turns ?? []).findIndex(entry => entry.id === start.combatantId) : -1;
    const turned = (combat.turn ?? 0) >= ((placed >= 0) ? placed : (start.turn ?? 0));
    return Math.max(combat.round - start.round - (turned ? 0 : 1), 0);
}
const ROUND_SECONDS = 6;
export const worldTimeOf = (game) => Number(game?.time?.worldTime) || 0;
/** The fight that counts `clock`'s rounds, while it still runs; else null. */
export const countingFight = (clock, game) => [...(game.combats ?? [])].find(combat => (combat.id === clock.createdAt?.combatId) && combat.round) ?? null;
/**
 * The seconds `clock` had run at world time `now`, less the rounds of `combat`, the fight counting it, if any (timeUp and
 * carriedClock add them). Its turns move no world time, so what the GM moves on during a fight counts too.
 * shortcut: where turns do move it (CONFIG.time's roundTime or turnTime, 0 by default), none counts during the fight, as the
 * two can't be told apart; upgrade by marking a turn's own `worldTime` options.
 */
function secondsLasted(clock, combat, now) {
    const { at, seconds } = clock.lasted ?? { at: now, seconds: 0 };
    const { roundTime, turnTime } = globalThis.CONFIG?.time ?? {};
    const counted = Boolean(combat && (clock.createdAt?.combatId === combat.id) && (roundTime || turnTime));
    return seconds + (counted ? 0 : Math.max(now - at, 0));
}
/**
 * Whether `rounds` have run out at this turn of `combat` and world time `now`: that many after the turn it was created on, a
 * round being 6 seconds of world time. In another combat than the one counting it, rounds do not pass.
 */
export function timeUp(clock, rounds, combat, now) {
    if (!(rounds > 0))
        return false;
    const left = Math.ceil(rounds - (secondsLasted(clock, combat, now) / ROUND_SECONDS));
    return (left <= 0) || roundsPassed(clock.createdAt, left, combat);
}
/** `clock` carried on at `now` from the fight that counted it (`counting`, or null) to `combat`, or to world time alone (null). */
export const carriedClock = (clock, counting, combat, now) => ({ createdAt: combatStart(combat), lasted: { at: now, seconds: secondsLasted(clock, counting, now) + (roundsSince(clock.createdAt, counting) * ROUND_SECONDS) } });
/**
 * `clock` as `combat` counts it from this turn on, what it lasted kept; null when it doesn't. A fight takes up one no running
 * fight counts (made before this one, or in one that has ended), unless its caster fights in another (`own`: the caster's).
 * One a fight its caster is not in counts (the tracker's as it was cast: one elsewhere, or never ended) goes over to its
 * caster's own.
 */
export function joinedClock(clock, combat, own, game) {
    if (!combat?.round || (clock.createdAt?.combatId === combat.id))
        return null;
    const counting = countingFight(clock, game);
    if ((own?.started || counting) && (own?.id !== combat.id))
        return null;
    return carriedClock(clock, counting, combat, worldTimeOf(game));
}
/**
 * `clock` once world time moved on by `seconds` to `now`, or null when it stands as it is. One with no `lasted` (made before
 * 2026-12-29) stood through this change at least, so it is counted from the start of it: it may last longer than it should,
 * never shorter. Time set back to before it was made starts its count there; set back less, that time counts again only once
 * it has passed again.
 */
export function clockAfter(clock, seconds, now) {
    if (clock.lasted && (clock.lasted.at <= now))
        return null;
    return { createdAt: clock.createdAt ?? null, lasted: { at: clock.lasted ? now : Math.min(now - seconds, now), seconds: clock.lasted?.seconds ?? 0 } };
}
