import { MOUNT_AHEAD, heldTurn, turnKeyOf } from "../helpers/combat.mjs";
import { controllersOfToken } from "../helpers/related-creatures.mjs";
import { turnPlace } from "./foundry-v14-creature-tokens.mjs";
import { sideOf } from "./foundry-v14-place-rules.mjs";
import { planeHidesFromUser } from "./foundry-v14-senses.mjs";
/** Whose place in the order `combatant` goes by: a controlled mount's is its rider's, while its initiative is beside it; else its own. */
export function leadOf(combatant) {
    const rider = combatant.parent?.combatants.get(combatant.flags?.wildpath?.before);
    return (rider && (combatant.initiative === (rider.initiative ?? 0) + MOUNT_AHEAD)) ? rider : combatant;
}
const combatantSide = ({ actor, token }) => (actor ? sideOf(actor, token ?? null) : null);
/**
 * The creatures of `combatant`'s side next to each other around it, in order, as `user` may know them. The dead part nobody,
 * nor does a creature hidden from that user: a refusal or a gap there would tell of it. Hidden ones are the GM's to order
 * with their side. One with no initiative yet stands last and has no place to trade. Empty for a creature of no side
 * (neutral, secret), which parts the others.
 */
export function turnGroup(turns, combatant, user) {
    const side = combatantSide(leadOf(combatant));
    const mine = (entry) => combatantSide(leadOf(entry)) === side;
    const passed = (entry) => entry.isDefeated || !Number.isFinite(entry.initiative)
        || (user.isGM ? (entry.hidden && !mine(entry)) : (entry.hidden || planeHidesFromUser(entry.token, user)));
    if (!side || passed(combatant))
        return [];
    const at = turns.indexOf(combatant);
    const reach = (step) => {
        const found = [];
        for (let index = at + step; turns[index]; index += step) {
            if (passed(turns[index]))
                continue;
            if (!mine(turns[index]))
                break;
            found.push(turns[index]);
        }
        return found;
    };
    return [...reach(-1).reverse(), combatant, ...reach(1)];
}
/** The Tokens that act on the running turn: its creature's, and those it controls that have no turn of their own. */
function turnTokens({ combatant, turns }) {
    const token = (combatant?.token ?? null);
    const listed = new Set(turns.map(entry => entry.tokenId));
    return [token, ...[...(token?.parent?.tokens ?? [])].filter(other => !listed.has(other.id) && controllersOfToken(other).includes(combatant?.actor?.uuid))];
}
/** The creatures that act on the running turn (turnTokens). */
export const turnActors = (combat) => [combat.combatant?.actor, ...turnTokens(combat).slice(1).map(token => token?.actor)]
    .filter(actor => Boolean(actor));
/** What a creature has done once a turn, as `flags.wildpath` notes each: `onceUsed.<key>` the same. */
const TURN_NOTES = ["actedTurn", "attackTurn", "attackedTurn", "drawnTurn", "magicTurn", "quickenedTurn", "slotSpellTurn"];
/** Whether one of its once-a-turn records is of `turn`: a turn key, one followed by names, or `{turn}`. */
const notedOn = (actor, turn) => {
    const { onceUsed, ...notes } = actor.flags?.wildpath ?? {};
    return [...TURN_NOTES.map(key => notes[key]), ...Object.values(onceUsed ?? {})]
        .some(note => String(note?.turn ?? note).split(" ")[0] === turn);
};
/**
 * Whether the creature on its turn has done nothing on it, once the turn's start has run: no Action used (`actedTurn`:
 * recordActed), no Action, Bonus Action or movement spent and no move under way, nor by what acts on its turn without one of its own.
 * Nor has it a once-a-turn record of this turn, as from a Trigger of its start: each holds one turn, so one made on another's
 * turn meanwhile would replace it, and its own would allow it again after.
 */
function untouched(combat) {
    const { combatant, round } = combat;
    const { turnStarted, turnStartedOpen } = combatant?.flags?.wildpath ?? {};
    const actor = combatant?.actor;
    if (!actor || (turnStarted !== round) || turnStartedOpen)
        return false;
    const turn = turnKeyOf(combat);
    return !actor.system?.resources?.action?.spent && !actor.system?.resources?.bonus?.spent
        && turnTokens(combat).every(each => !["pending", "paused"].includes(each?.movement?.state ?? ""))
        && turnActors(combat).every(each => !each.system?.resources?.movement?.spent && !notedOn(each, turn));
}
/**
 * The updates that have the Combatant `id` go before the rest of its group still to come this round, or null where `user` may
 * not or it changes nothing: a GM, its owner, or the owner of a group member on its turn may. They trade the places they have
 * among themselves, so nobody else's changes; a mount and its rider go as one. All are written, so of two asked at once the last holds.
 * `now`: it takes the running turn's place, from a creature that has done nothing yet (untouched), which waits (heldTurn). Not from a
 * rider whose mount has gone, nor for one whose own turn is over.
 */
export function goNext(combat, id, user, { now = false } = {}) {
    const target = combat.started ? combat.turns.find(entry => entry.id === id) : null;
    const group = target ? turnGroup(combat.turns, target, user) : [];
    const owns = (entry) => entry?.testUserPermission?.(user, "OWNER") === true;
    if (!target || !(user.isGM || owns(target) || (group.includes(combat.combatant) && owns(combat.combatant))))
        return null;
    const begun = new Set(combat.turns.slice(0, (combat.turn ?? -1) + (now ? 0 : 1)).map(leadOf));
    const coming = [...new Set(group.map(leadOf))].filter(entry => !begun.has(entry));
    const lead = leadOf(target);
    if (coming.indexOf(lead) < 1)
        return null;
    // Two in one place (one took it, and its own creature has rolled that number again) could not trade: the later stands just behind.
    const places = [];
    for (const entry of coming) {
        const place = turnPlace(entry);
        while (places.some(({ id, initiative }) => (id === place.id) && (initiative === place.initiative)))
            place.id += "+";
        places.push(place);
    }
    const updates = [lead, ...coming.filter(entry => entry !== lead)]
        .map((entry, index) => ({ _id: entry.id, flags: { wildpath: { turnPlace: { own: entry.initiative ?? null, ...places[index] } } } }));
    if (!now)
        return updates;
    const running = combat.combatant;
    if (!group.includes(running) || (coming[0] !== leadOf(running)) || combat.turns.some(entry => (leadOf(entry) === lead) && !stillToAct(entry, combat.round))
        || !untouched(combat))
        return null;
    const held = updates.find(({ _id }) => _id === running.id);
    if (held)
        held.flags.wildpath.turnHeld = combat.round;
    else
        updates.push({ _id: running.id, flags: { wildpath: { turnHeld: combat.round } } });
    return updates;
}
/** Whether a creature's turn of `round` is still to come, or waits (heldTurn). */
export const stillToAct = (entry, round) => ((entry.flags?.wildpath?.turnStarted ?? 0) < round) || heldTurn(entry, round);
/** The updates that have `entries` (leadOf) go one after another just behind the running creature. */
export function behindRunning(combat, entries) {
    const { id, initiative } = turnPlace(leadOf(combat.combatant));
    return entries.map((entry, index) => ({ _id: entry.id, "flags.wildpath.turnPlace": { own: entry.initiative ?? null, initiative, id: id + "+".repeat(index + 1) } }));
}
/** Which part of a group's frame each turn is in, by its id: `first`, `within` or `last`. A group is of two or more that can trade places. */
export function turnFrames(turns, user) {
    const frames = new Map();
    for (let index = 0; index < turns.length; index++) {
        const group = turnGroup(turns, turns[index], user);
        if (new Set(group.map(leadOf)).size < 2)
            continue;
        const end = turns.indexOf(group.at(-1));
        for (let at = index; at <= end; at++)
            frames.set(turns[at].id, (at === index) ? "first" : (at === end) ? "last" : "within");
        index = end;
    }
    return frames;
}
