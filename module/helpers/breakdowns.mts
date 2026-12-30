import {actorAbilityModifier, actorProficiencyBonus, bestArmorClass, checkRollModeDomains, resolveActorCheckStatistic, resolveActorDefense,
  resolveActorSaveStatistic} from "./combat-statistics.mjs";
import {contributionName, type Contribution} from "./contribution-names.mjs";
import {modifierDice} from "./modifiers.mjs";
import {combineRollModes} from "./rolls.mjs";
import {COVER_BONUS} from "../adapters/foundry-v14-cover.mjs";
import {WILDPATH} from "../config.mjs";

/**
 * Where a creature's numbers come from, for the sheet: each total with its parts in words, read from the same
 * statistics a roll uses. A part's `name` is a name or a lang key.
 */

interface Applied extends Contribution {value: number; valueExpression?: unknown}
interface Statistic {totalModifier: number; abilityModifier?: number | null; proficiency?: number; trace?: {applied?: readonly Applied[]} | null}
interface Creature {system?: {classes?: readonly {spellcasting?: {ability?: string}}[]; defenses?: {ac?: {value?: number | string | null}}};
  getArmorClasses?(): readonly (Contribution & {value: number; minimum?: boolean})[];
  getRollModes?(domains: readonly string[], options: Record<string, unknown>): readonly unknown[];
  getStatistic?(domain: string | string[], options: Record<string, unknown>): {totalModifier: number; trace: Statistic["trace"]}}
export interface RecordedAttack extends Statistic {ability?: string | null; source?: {statistic?: Statistic["trace"]} | null}
export interface RecordedDefense {value?: number | null; source?: {base?: number | null; statistic?: Statistic["trace"]} | null}
export interface Part {readonly name: string; readonly value: string}
/** How a contribution is named: to its creature's own user (`contributionName`), or on a card others read. */
export type NameOf = (entry: Contribution) => string;
export interface Breakdown {readonly total: number; readonly parts: readonly Part[]}

const dice = modifierDice as (expression: unknown) => {number: number; faces: number; sign: number} | null;
export const signed = (value: number) => (value < 0 ? `${value}` : `+${value}`);
const abilityName = (ability: string) => (WILDPATH as {ABILITIES?: Record<string, {label?: string}>}).ABILITIES?.[ability]?.label ?? ability;

/** The Modifiers that count, dice as dice (Bless's +1d4). One that adds nothing is left out. */
const modifierParts = (trace: Statistic["trace"], nameOf: NameOf = contributionName): Part[] => (trace?.applied ?? []).flatMap(entry => {
  const rolled = dice(entry.valueExpression);
  if ( !rolled && !entry.value ) return [];
  return [{name: nameOf(entry), value: rolled ? `${rolled.sign < 0 ? "-" : "+"}${rolled.number}d${rolled.faces}` : signed(entry.value)}];
});

function testBreakdown(statistic: Statistic | null, ability: string | null, nameOf: NameOf = contributionName): Breakdown {
  if ( !statistic ) return {total: 0, parts: []};
  return {total: statistic.totalModifier, parts: [
    ...((ability && (statistic.abilityModifier != null)) ? [{name: abilityName(ability), value: signed(statistic.abilityModifier)}] : []),
    ...(statistic.proficiency ? [{name: "WILDPATH.SHEET.SkillProficiency.Label", value: signed(statistic.proficiency)}] : []),
    ...modifierParts(statistic.trace, nameOf)]};
}

/** What the parts leave out of a recorded `total`, as one more part, so they always add up; dice are rolled, not added. */
export function withRest(parts: Part[], total: number | null | undefined): Part[] {
  const rest = (total ?? NaN) - parts.reduce((sum, part) => sum + (Number(part.value) || 0), 0);
  return rest ? [...parts, {name: "WILDPATH.REASONS.Other", value: signed(rest)}] : parts;
}

/** The parts of a check's or a save's bonus, from the statistic it is rolled with; `cover` is what a Dexterity save adds. */
export function statisticParts(statistic: Statistic | null | undefined, ability: string | null, nameOf?: NameOf, cover = 0): Part[] {
  return [...testBreakdown(statistic ?? null, ability, nameOf).parts, ...coverParts(cover)];
}

const coverParts = (bonus: number): Part[] => {
  const cover = Object.entries(COVER_BONUS).find(([, value]) => value === bonus)?.[0];
  return bonus ? [{name: cover ? `WILDPATH.COVER.${cover}` : "WILDPATH.REASONS.Other", value: signed(bonus)}] : [];
};

/** An attack roll's bonus, from the statistic its roll request recorded (`resolveActorAttackStatistic`). */
export function recordedAttackParts(statistic: RecordedAttack | null | undefined, total: number | null = null, nameOf?: NameOf): Part[] {
  if ( typeof statistic?.totalModifier !== "number" ) return [];
  const {parts} = testBreakdown({...statistic, trace: statistic.source?.statistic ?? null}, statistic.ability ?? null, nameOf);
  return withRest([...parts], total ?? statistic.totalModifier);
}

/** The Armor Class an attack was judged against, as its record holds it: its base, its bonuses and the target's cover; none for a base alone. */
export function recordedDefenseParts(defense: RecordedDefense | null | undefined, coverBonus = 0): Part[] {
  const {base, statistic} = defense?.source ?? {};
  if ( base == null ) return [];
  const parts = withRest([{name: "WILDPATH.REASONS.Base", value: `${base}`}, ...modifierParts(statistic), ...coverParts(coverBonus)], defense?.value);
  return (parts.length > 1) ? parts : [];
}

/** A check's bonus: an ability's, or a skill's with its own ability. */
export function checkBreakdown(actor: Creature, {ability=null, skill=null}: {ability?: string | null; skill?: string | null}): Breakdown {
  const used = ability ?? (WILDPATH as {SKILLS?: Record<string, {ability?: string}>}).SKILLS?.[skill ?? ""]?.ability ?? null;
  return testBreakdown(resolveActorCheckStatistic(actor, {ability, skill} as never) as Statistic | null, used);
}

/**
 * A creature's passive score in `skill`: 10 plus its check bonus with it, 5 more with Advantage on such checks, 5 less with
 * Disadvantage, and its Modifiers on `passive` and `passive.<skill>`, which its rolled checks don't have.
 * shortcut: a rule that needs its Token's light or place, or a situation its roller confirms, is not counted; pass the
 * Token's context (as `Actor#rollTest` does) when one matters.
 */
export function passiveScore(actor: Creature, skill = "perception"): number {
  const ability = (WILDPATH as {SKILLS: Record<string, {ability: string}>}).SKILLS[skill]?.ability ?? null;
  const domains = checkRollModeDomains(actor, {ability, skill} as never) as string[];
  const mode = combineRollModes((actor.getRollModes?.(domains, {context: {check: {ability, skill}}}) ?? []) as never[]);
  return 10 + checkBreakdown(actor, {skill}).total + ((mode === "advantage") ? 5 : (mode === "disadvantage") ? -5 : 0)
    + (Number(actor.getStatistic?.(["passive", `passive.${skill}`], {auras: true})?.totalModifier) || 0);
}

/** Its Passive Perception. */
export const passivePerception = (actor: Creature) => passiveScore(actor);

/** A save's bonus. */
export function saveBreakdown(actor: Creature, ability: string): Breakdown {
  return testBreakdown(resolveActorSaveStatistic(actor, ability as never) as Statistic | null, ability);
}

/** The Armor Class attacks are rolled against: what it is worked out from (or typed), its bonuses, and a floor that raises it. */
export function armorClassBreakdown(actor: Creature): Breakdown | null {
  const defense = resolveActorDefense(actor, "ac") as {value: number; source: {base: number | null; modifier: number | null;
    statistic: Statistic["trace"]}} | null;
  if ( !defense ) return null;
  const {base, modifier, statistic} = defense.source;
  const typedAc = actor.system?.defenses?.ac?.value;
  const typed = (typedAc != null) && (typedAc !== "");
  const formula = typed ? null : bestArmorClass(actor) as Contribution | null;
  const floor = (defense.value > ((base ?? 0) + (modifier ?? 0)))
    ? (actor.getArmorClasses?.() ?? []).find(entry => entry.minimum && (entry.value === defense.value)) : null;
  return {total: defense.value, parts: [
    ...(base == null ? [] : [{name: typed ? "WILDPATH.REASONS.Typed" : contributionName(formula ?? {}, formula?.label), value: `${base}`}]),
    ...modifierParts(statistic),
    ...(floor ? [{name: contributionName(floor), value: `≥ ${floor.value}`}] : [])]};
}

/** A caster's spell save DC, one for each ability its classes cast with; none for a creature without a casting class. */
export function spellDcBreakdowns(actor: Creature): Breakdown[] {
  const abilities = new Set((actor.system?.classes ?? []).flatMap(entry => entry.spellcasting?.ability || []));
  const bonus = actor.getStatistic?.("dc.spell", {tags: ["spell"]});
  return [...abilities].map(ability => {
    const [modifier, proficiency] = [(actorAbilityModifier(actor, ability) as number | null) ?? 0, actorProficiencyBonus(actor) as number];
    return {total: 8 + proficiency + modifier + (bonus?.totalModifier ?? 0), parts: [{name: "WILDPATH.REASONS.Base", value: "8"},
      {name: "WILDPATH.SHEET.SkillProficiency.Label", value: signed(proficiency)}, {name: abilityName(ability), value: signed(modifier)},
      ...modifierParts(bonus?.trace)]};
  });
}

/** A breakdown as the lines of a Foundry tooltip (HTML): one part a line. */
export function breakdownTooltip({parts}: Breakdown, {localize, escape}: {localize: (key: string) => string; escape: (text: string) => string}): string {
  return parts.map(part => `${escape(localize(part.name))} ${escape(part.value)}`).join("<br>");
}
