import { contributionName, contributionSource } from "../helpers/contribution-names.mjs";
import { isUnnamed } from "../helpers/entity-refs.mjs";
import { tokenSees } from "./foundry-v14-senses.mjs";
/** Whether the player of `token`'s creature may be told of `other`: not of one the GM hid, nor of one that creature can't see. */
export const knownTo = (token, other) => Boolean(other.actor?.hasPlayerOwner
    || (!isUnnamed(other) && (!token || tokenSees(token.parent, token, other))));
/**
 * A contribution's name as `roller`'s player may read it. An unidentified Item goes by what it is called to them, an aura
 * of a creature they don't see by nothing, and what another side's creature has only by the effects its Token shows.
 */
function safeName(entry, { roller, token, others, unseenFoe, fallback }) {
    if (unseenFoe && (entry.id === "close-combat"))
        return "WILDPATH.REASONS.Unseen";
    const source = contributionSource(entry);
    if (source?.bearerTokenId) {
        const bearer = [...(token?.parent?.tokens ?? [])].find(({ id }) => id === source.bearerTokenId);
        if ((source.bearerTokenId !== token?.id) && !(bearer && knownTo(token, bearer)))
            return "WILDPATH.REASONS.Unseen";
    }
    if (source?.unidentified)
        return source.shownName ?? "WILDPATH.REASONS.Other";
    const owner = others.find(other => other?.uuid && !other.hasPlayerOwner && (other.uuid !== roller.uuid) && source?.uuid?.startsWith(`${other.uuid}.`));
    if (owner && !source?.bearerTokenId) {
        const effect = (source?.type === "effect") ? [...(owner.effects ?? [])].find(({ id }) => id === source.id) : null;
        if (!(effect?.isTemporary || effect?.statuses?.size))
            return "WILDPATH.REASONS.OtherCreature";
    }
    return contributionName(entry, fallback);
}
/**
 * The record of one d20: `parts` names its bonus with the given naming, `sources` are its roll modes'. `others`: the
 * creatures whose rules can reach it (an attack's target, a save's cause). `unseenFoe`: only a foe its roller doesn't know
 * of stands near its ranged attack.
 */
export function rollRecord({ roller, token = null, parts, sources = [], others = [], unseenFoe = false, fallback = null }) {
    const nameOf = (entry) => safeName(entry, { roller, token, others, unseenFoe, fallback });
    const reasons = new Map(sources.map(source => {
        const reason = (typeof source === "string") ? { mode: source, name: "WILDPATH.REASONS.Other" } : { mode: source.mode, name: nameOf(source) };
        return [`${reason.mode}|${reason.name}`, reason];
    }));
    return { parts: parts(nameOf), reasons: [...reasons.values()], ...(roller.hasPlayerOwner ? { open: true } : {}) };
}
