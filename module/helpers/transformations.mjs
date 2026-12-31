/**
 * A transformation: a creature takes some statistics from a form (another Actor's stat block) while keeping
 * the rest of itself. Maintainer decision (2026-10-14): the creature keeps its feats, the properties of the
 * items that still apply, and similar; the form supplies the listed statistics, its features and its Actions.
 */
/** Wild Shape's shape by default: the form's physical abilities, Armor Class and speed. */
export const DEFAULT_FORM_STATISTICS = Object.freeze([
    "abilities.might.value", "abilities.agility.value", "abilities.fortitude.value", "defenses.ac.value", "resources.movement.base"
]);
/** The creature's own Item types that keep contributing while it is transformed. */
export const DEFAULT_KEPT_ITEM_TYPES = Object.freeze(["feature", "gear"]);
/** The form's Item types the creature gets copies of while transformed (`transform.copies`). */
export const DEFAULT_COPIED_ITEM_TYPES = Object.freeze(["feature", "action"]);
/**
 * The prepared values a form provides: each taken path's value from the form's own system data. A path the
 * form lacks is skipped, so the creature keeps that statistic.
 */
export function formOverrides(formSystem, takes = DEFAULT_FORM_STATISTICS) {
    return takes.flatMap(path => {
        const value = path.split(".").reduce((node, key) => node?.[key], formSystem);
        return value === undefined ? [] : [[path, value]];
    });
}
/**
 * The creatures whose form is a Token's Actor (`transform.formFrom: "target"`, a synthetic Actor). Foundry prepares
 * world documents before a lazy Token delta's Actor can be read (TokenDocument._preventActorDeltaAccess), so their form's
 * statistics were missed at load and they are prepared again once the world is ready.
 */
export function tokenFormCreatures(actors) {
    return [...actors].filter(actor => String(actor.transformation?.policy?.formRef ?? "").includes(".Token."));
}
/** Whether one of the creature's own Items still contributes while it is transformed. */
export function itemContributesWhileTransformed(itemType, policy) {
    return (policy.keepItemTypes ?? DEFAULT_KEPT_ITEM_TYPES).includes(String(itemType));
}
/**
 * Whether `item` is a weapon attack its creature can't make in the form it has now: its own, not the form's copy, and of a
 * type the form doesn't keep. Weapon attacks are Actions, so a form keeps them with `action` in `keepItemTypes`; an Unarmed
 * Strike (tagged `unarmed`) comes from a feature, so it stays with a form that keeps features. Its sheet still lists it.
 */
export function weaponLostToForm(item, actor = item?.actor) {
    if (item?.type !== "action")
        return false;
    const { attack, tags } = (item.system?.definition ?? {});
    if (!attack || ((attack.statistic ?? "weapon") !== "weapon"))
        return false;
    const transformation = actor?.transformation;
    if (!transformation || (item.flags?.wildpath?.transformedBy === transformation.effect.id))
        return false;
    return !itemContributesWhileTransformed("action", transformation.policy)
        && !(tags?.includes("unarmed") && itemContributesWhileTransformed("feature", transformation.policy));
}
