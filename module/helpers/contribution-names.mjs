/**
 * What gave a creature a contribution (a Modifier, an Advantage), in words: the odds' reasons and the sheet's breakdowns.
 * Its own labels are mostly rule ids ("condition.prone.attacked-within-5ft"), so the Item or effect it is on names it.
 */
/** Rules every creature has, by rule id: no Item or effect to name. */
const RULE_NAMES = Object.freeze({
    "close-combat": "WILDPATH.REASONS.CloseCombat",
    "long-range": "WILDPATH.REASONS.LongRange",
    underwater: "WILDPATH.REASONS.Underwater",
    "unseen.target": "WILDPATH.REASONS.TargetUnseen",
    "unseen.attacker": "WILDPATH.REASONS.AttackerUnseen",
    "untrained-armor": "WILDPATH.REASONS.UntrainedArmor",
    "carrying.over-capacity": "WILDPATH.REASONS.Carrying",
    "carrying.encumbered": "WILDPATH.REASONS.Carrying",
    "carrying.heavily-encumbered": "WILDPATH.REASONS.Carrying"
});
/** The Item, effect or aura a rule's contribution is from; null for a stored Modifier's (its source is a uuid). */
export function contributionSource(entry) {
    return entry.source?.parent ?? null;
}
/** Its name, or a lang key for a rule every creature has or one nothing names (`fallback` then, when given). */
export function contributionName(entry, fallback = null) {
    const giver = contributionSource(entry);
    const source = entry.source;
    // A Modifier typed on an Item or effect carries its author's own label.
    const typed = (typeof source === "string") ? entry.label : null;
    return RULE_NAMES[entry.id ?? ""] ?? giver?.name ?? giver?.parent?.name ?? typed ?? fallback ?? "WILDPATH.REASONS.Other";
}
/** Whether `user` may be told of `token`: a player not of one the GM hid or its canvas no longer shows, which stays targeted. */
export const seenBy = (user, token) => Boolean(user?.isGM || (!token.hidden && (token.object?.visible !== false)));
/** Its name as `user` may know it: to a player, a rule from the aura of a creature it is not shown names nothing. */
export function shownContributionName(entry, { user, scene, fallback = null }) {
    const bearer = contributionSource(entry)?.bearerTokenId;
    const token = bearer ? [...(scene?.tokens ?? [])].find(({ id }) => id === bearer) : null;
    return (bearer && !user?.isGM && !(token && seenBy(user, token))) ? "WILDPATH.REASONS.Unseen" : contributionName(entry, fallback);
}
