import { MOUNT_AHEAD } from "../helpers/combat.mjs";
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
 * with their side. Empty for a creature of no side (neutral, secret), which parts the others.
 */
export function turnGroup(turns, combatant, user) {
    const side = combatantSide(leadOf(combatant));
    const mine = (entry) => combatantSide(leadOf(entry)) === side;
    const passed = (entry) => entry.isDefeated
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
/**
 * The updates that have the Combatant `id` go before the rest of its group still to come this round, or null where `user` may
 * not or it changes nothing: a GM, its owner, or the owner of a group member on its turn may. They trade the places they have
 * among themselves, so nobody else's changes; a mount and its rider go as one. All are written, so of two asked at once the last holds.
 */
export function goNext(combat, id, user) {
    const target = combat.started ? combat.turns.find(entry => entry.id === id) : null;
    const group = target ? turnGroup(combat.turns, target, user) : [];
    const owns = (entry) => entry?.testUserPermission?.(user, "OWNER") === true;
    if (!target || !(user.isGM || owns(target) || (group.includes(combat.combatant) && owns(combat.combatant))))
        return null;
    const begun = new Set(combat.turns.slice(0, (combat.turn ?? -1) + 1).map(leadOf));
    const coming = [...new Set(group.map(leadOf))].filter(entry => !begun.has(entry));
    const lead = leadOf(target);
    if (coming.indexOf(lead) < 1)
        return null;
    return [lead, ...coming.filter(entry => entry !== lead)].map((entry, index) => ({ _id: entry.id,
        flags: { wildpath: { turnPlace: { own: entry.initiative ?? null, ...turnPlace(coming[index]) } } } }));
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
