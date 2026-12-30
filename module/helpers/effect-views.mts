import {sourceRefDocument} from "./related-creatures.mjs";

/**
 * A creature's active conditions and the custom effects WildPath Actions gave it (Dodging, Blessed...), as icons with
 * what a tooltip explains (after Baldur's Gate 3): the condition's rules summary and the time left. Conditions come
 * first, in their configured order; custom effects follow.
 */

interface ConditionDefinition {id: string; name: string; img: string; stacking?: boolean; summary?: string}
interface EffectBearer {isOwner?: boolean; effects?: Iterable<EffectLike>}
interface EffectLike {
  id?: string | null; name?: string; img?: string | null; origin?: string | null; disabled?: boolean; isSuppressed?: boolean; isTemporary?: boolean;
  system?: {type?: string; level?: number}; duration?: {label?: string; remaining?: number};
  flags?: {wildpath?: {conditionEffect?: unknown}};
}

/** The name of what gave a creature the effect shown as `id` (`activeEffectViews`): told to its owner of the players' own creatures only, to the GM of all. */
export function effectSourceName(actor: EffectBearer | null | undefined, id: string, user: {isGM?: boolean} | null | undefined): string | null {
  if ( !actor || !(user?.isGM || actor.isOwner) ) return null;
  const effect = [...(actor.effects ?? [])].filter(entry => (entry.id === id) || (!entry.disabled && !entry.isSuppressed && (entry.system?.type === id))).at(-1);
  const flag = effect?.flags?.wildpath?.conditionEffect as {sourceRef?: string} | undefined;
  const source = sourceRefDocument(flag?.sourceRef ?? effect?.origin, {fromUuidSync: (uuid: string) =>
    (globalThis as unknown as {fromUuidSync?(uuid: string, options: {strict: boolean}): unknown}).fromUuidSync?.(uuid, {strict: false})}) as
    {name?: string; hasPlayerOwner?: boolean; actor?: {hasPlayerOwner?: boolean} | null} | null;
  if ( !source || ((source as unknown) === actor) || !(user?.isGM || (source.actor ?? source).hasPlayerOwner) ) return null;
  return source.name ?? null;
}

/** What a creature concentrates on, as an icon among its conditions; `markers`: its own effects that say only that. */
export interface ConcentrationIcon {text: string; img: string | null; remaining: string | null; markers: readonly string[]; cast: string}

/** activeEffectViews, with `concentrations` in place of their markers, or, not `shown`, with neither. */
export function viewsWithConcentrations(effects: Iterable<EffectLike> | undefined, conditions: readonly ConditionDefinition[],
  concentrations: readonly ConcentrationIcon[], shown = true) {
  return [...(shown ? concentrations.map(({text, img, remaining, cast}) => ({id: `concentration${cast}`, name: text, img: img ?? "icons/svg/aura.svg",
    summary: null, level: null, remaining})) : []),
  ...activeEffectViews(effects, conditions, {without: concentrations.flatMap(({markers}) => markers)})];
}

/**
 * The time left on a temporary effect ("2 Rounds"), or null. In a fight one with no time left stands until the turn it ends on:
 * V14's label then reads "Now", or "8 min ago" once the clock was moved on.
 */
export const remainingOf = (effect: EffectLike) => {
  const {remaining, label} = effect.duration ?? {};
  if ( !effect.isTemporary || !Number.isFinite(remaining) || !label ) return null;
  return (Number(remaining) <= 0) ? ((globalThis as {game?: {i18n?: {localize(key: string): string}}}).game?.i18n?.localize("WILDPATH.CONDITIONS.LastRound") ?? label) : label;
};

export function activeEffectViews(effects: Iterable<EffectLike> = [], conditions: readonly ConditionDefinition[] = [],
  {without=[]}: {without?: readonly string[]}={}) {
  const active = [...effects].filter(effect => !effect.disabled && !effect.isSuppressed && !without.includes(String(effect.id)));
  const byCondition = new Map(active.filter(effect => effect.system?.type).map(effect => [String(effect.system!.type), effect]));
  const known = new Set(conditions.map(condition => condition.id));
  return [
    ...conditions.filter(condition => byCondition.has(condition.id)).map(condition => {
      const effect = byCondition.get(condition.id)!;
      return {id: condition.id, name: condition.name, img: condition.img, summary: condition.summary ?? null,
        level: condition.stacking ? (Number(effect.system?.level) || null) : null, remaining: remainingOf(effect)};
    }),
    ...active.filter(effect => effect.flags?.wildpath?.conditionEffect && effect.img && !known.has(String(effect.system?.type ?? "")))
      .map(effect => ({id: effect.id ?? "", name: effect.name ?? "", img: effect.img!, summary: null, level: null,
        remaining: remainingOf(effect)}))
  ];
}
