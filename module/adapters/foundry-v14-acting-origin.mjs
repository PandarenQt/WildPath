import { markedBy } from "../helpers/effect-sources.mjs";
import { controllersOfToken, summonerFromToken, summonerUuid } from "../helpers/related-creatures.mjs";
import { piercesIllusion } from "../helpers/senses.mjs";
import { tokenDistance } from "./foundry-v14-auras.mjs";
import { deadCreature, planeOf } from "./foundry-v14-creature-tokens.mjs";
import { foundryTokenCreatureSize } from "./foundry-v14-tactical-grid-adapter.mjs";
import { attackSight, ineligibleTarget, tokenSees } from "./foundry-v14-senses.mjs";
/**
 * The Tokens on `sourceToken`'s Scene its creature may use an Action from (`actsFrom`): alive, on its plane, bonded to it
 * as the Action says and within its distance. The client offers these and the authority asks again. One the GM hid is left
 * out for a player (`user`), so the choice never tells of it.
 */
export function actingOrigins(from, sourceToken, { user = null } = {}) {
    const actor = sourceToken?.actor;
    if (!from || !actor?.uuid || !sourceToken?.parent)
        return [];
    const bonded = (token) => {
        if (from.bond === "summon")
            return [summonerUuid(token), summonerFromToken(token)?.uuid].includes(actor.uuid);
        if (from.bond === "companion")
            return controllersOfToken(token).includes(actor.uuid);
        return Boolean(from.status) && markedBy(token.actor, actor, from.status);
    };
    return [...sourceToken.parent.tokens].filter(token => (token.id !== sourceToken.id) && (user?.isGM || !token.hidden) && bonded(token)
        && token.actor && (token.actor !== actor) && !deadCreature(token.actor) && (planeOf(token.actor) === planeOf(actor))
        && ((from.within == null) || ((tokenDistance(sourceToken, token) ?? Infinity) <= from.within))
        && !ineligibleTarget(from.eligible, token, sourceToken));
}
/**
 * `sourceToken`'s creature as if it stood in `origin`'s space: `origin`'s Token in every measure (its place, size and
 * height), with the acting creature as its Actor, so its senses and rules are the ones read. The Token itself without one.
 */
export function standingFrom(sourceToken, origin) {
    if (!origin)
        return sourceToken;
    // A Proxy, not a copy: a TokenDocument's methods read private fields, so they run on the Token itself.
    return new Proxy(origin, { get(token, key) {
            if ((key === "actor") || (key === "disposition"))
                return Reflect.get(sourceToken, key, sourceToken);
            // Its own size, which the tactical grid would else take from the acting creature.
            if (key === "wildpathSize")
                return foundryTokenCreatureSize(token);
            const value = Reflect.get(token, key, token);
            return ((typeof value === "function") && (key !== "constructor")) ? value.bind(token) : value;
        } });
}
let looking = null;
/** The creature aiming an Action from `token`'s (a TokenDocument) space, or null: its senses are that Token's meanwhile (documents/token.mjs). */
export const lookingFrom = (token) => ((looking && (looking.from === token)) ? looking.actor : null);
/**
 * Show this client's canvas as `actor` sees it from `origin` too, while it aims an Action from that space: the Token may
 * have no sight of its own, and the user must see whom it can click round the corner. Returns what ends it.
 */
export function lookFrom(origin, actor) {
    const look = (from) => {
        const token = from;
        token.reset?.();
        token.object?.initializeVisionSource?.();
    };
    const before = looking?.from;
    const mine = looking = { from: origin, actor };
    if (before && (before !== origin))
        look(before);
    look(origin);
    return () => {
        if (looking !== mine)
            return;
        looking = null;
        look(origin);
    };
}
/**
 * What attackFacts says of sight for an attack made from `measured` (standingFrom), seen from `viewer`: that same place, or
 * its creature's own with `sight: "own"`, where a wall between it and the target hides the target.
 */
export function actingSight({ attacker, target, measured, viewer, targetToken }) {
    const from = (token) => {
        const distance = targetToken ? tokenDistance(token, targetToken) : null;
        return { ...attackSight({ attacker: attacker, target: target, attackerToken: token, targetToken: targetToken, distance }),
            undeceived: piercesIllusion(attacker, { distance }) };
    };
    const there = from(measured);
    if (viewer === measured)
        return there;
    const own = from(viewer);
    const walled = own.seesTarget && !tokenSees(viewer.parent, viewer, targetToken);
    return { ...own, seesTarget: own.seesTarget && !walled, targetHidden: own.targetHidden || walled,
        seenByTarget: there.seenByTarget, attackerHidden: there.attackerHidden };
}
