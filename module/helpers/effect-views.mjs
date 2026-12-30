import { sourceRefDocument } from "./related-creatures.mjs";
/** The name of what gave a creature the effect shown as `id` (`activeEffectViews`): told to its owner of the players' own creatures only, to the GM of all. */
export function effectSourceName(actor, id, user) {
    if (!actor || !(user?.isGM || actor.isOwner))
        return null;
    const effect = [...(actor.effects ?? [])].filter(entry => (entry.id === id) || (!entry.disabled && !entry.isSuppressed && (entry.system?.type === id))).at(-1);
    const flag = effect?.flags?.wildpath?.conditionEffect;
    const source = sourceRefDocument(flag?.sourceRef ?? effect?.origin, { fromUuidSync: (uuid) => globalThis.fromUuidSync?.(uuid, { strict: false }) });
    if (!source || (source === actor) || !(user?.isGM || (source.actor ?? source).hasPlayerOwner))
        return null;
    return source.name ?? null;
}
/** activeEffectViews, with `concentrations` in place of their markers, or, not `shown`, with neither. */
export function viewsWithConcentrations(effects, conditions, concentrations, shown = true) {
    return [...(shown ? concentrations.map(({ text, img, remaining, cast }) => ({ id: `concentration${cast}`, name: text, img: img ?? "icons/svg/aura.svg",
            summary: null, level: null, remaining })) : []),
        ...activeEffectViews(effects, conditions, { without: concentrations.flatMap(({ markers }) => markers) })];
}
/**
 * The time left on a temporary effect ("2 Rounds"), or null. In a fight one with no time left stands until the turn it ends on:
 * V14's label then reads "Now", or "8 min ago" once the clock was moved on.
 */
export const remainingOf = (effect) => {
    const { remaining, label } = effect.duration ?? {};
    if (!effect.isTemporary || !Number.isFinite(remaining) || !label)
        return null;
    return (Number(remaining) <= 0) ? (globalThis.game?.i18n?.localize("WILDPATH.CONDITIONS.LastRound") ?? label) : label;
};
export function activeEffectViews(effects = [], conditions = [], { without = [] } = {}) {
    const active = [...effects].filter(effect => !effect.disabled && !effect.isSuppressed && !without.includes(String(effect.id)));
    const byCondition = new Map(active.filter(effect => effect.system?.type).map(effect => [String(effect.system.type), effect]));
    const known = new Set(conditions.map(condition => condition.id));
    return [
        ...conditions.filter(condition => byCondition.has(condition.id)).map(condition => {
            const effect = byCondition.get(condition.id);
            return { id: condition.id, name: condition.name, img: condition.img, summary: condition.summary ?? null,
                level: condition.stacking ? (Number(effect.system?.level) || null) : null, remaining: remainingOf(effect) };
        }),
        ...active.filter(effect => effect.flags?.wildpath?.conditionEffect && effect.img && !known.has(String(effect.system?.type ?? "")))
            .map(effect => ({ id: effect.id ?? "", name: effect.name ?? "", img: effect.img, summary: null, level: null,
            remaining: remainingOf(effect) }))
    ];
}
