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
