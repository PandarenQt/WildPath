import {actorAbilityModifier, actorProficiencyBonus, bestArmorClass, checkRollModeDomains, resolveActorCheckStatistic, resolveActorDefense,
  resolveActorSaveStatistic} from "./combat-statistics.mjs";
import {contributionName, type Contribution} from "./contribution-names.mjs";
import {modifierDice} from "./modifiers.mjs";
import {combineRollModes} from "./rolls.mjs";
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
  getStatistic?(domain: string, options: Record<string, unknown>): {totalModifier: number; trace: Statistic["trace"]}}
export interface Part {readonly name: string; readonly value: string}
export interface Breakdown {readonly total: number; readonly parts: readonly Part[]}

const dice = modifierDice as (expression: unknown) => {number: number; faces: number; sign: number} | null;
export const signed = (value: number) => (value < 0 ? `${value}` : `+${value}`);
const abilityName = (ability: string) => (WILDPATH as {ABILITIES?: Record<string, {label?: string}>}).ABILITIES?.[ability]?.label ?? ability;

/** The Modifiers that count, dice as dice (Bless's +1d4). One that adds nothing is left out. */
const modifierParts = (trace: Statistic["trace"]): Part[] => (trace?.applied ?? []).flatMap(entry => {
  const rolled = dice(entry.valueExpression);
  if ( !rolled && !entry.value ) return [];
  return [{name: contributionName(entry), value: rolled ? `${rolled.sign < 0 ? "-" : "+"}${rolled.number}d${rolled.faces}` : signed(entry.value)}];
});

function testBreakdown(statistic: Statistic | null, ability: string | null): Breakdown {
  if ( !statistic ) return {total: 0, parts: []};
  return {total: statistic.totalModifier, parts: [
    ...((ability && (statistic.abilityModifier != null)) ? [{name: abilityName(ability), value: signed(statistic.abilityModifier)}] : []),
    ...(statistic.proficiency ? [{name: "WILDPATH.SHEET.SkillProficiency.Label", value: signed(statistic.proficiency)}] : []),
    ...modifierParts(statistic.trace)]};
}

/** A check's bonus: an ability's, or a skill's with its own ability. */
export function checkBreakdown(actor: Creature, {ability=null, skill=null}: {ability?: string | null; skill?: string | null}): Breakdown {
  const used = ability ?? (WILDPATH as {SKILLS?: Record<string, {ability?: string}>}).SKILLS?.[skill ?? ""]?.ability ?? null;
  return testBreakdown(resolveActorCheckStatistic(actor, {ability, skill} as never) as Statistic | null, used);
}

/**
 * A creature's Passive Perception: 10 plus its Perception check bonus, 5 more with Advantage on such checks, 5 less with
 * Disadvantage.
 * shortcut: a rule that needs its Token's light or place, or a situation its roller confirms, is not counted; pass the
 * Token's context (as `Actor#rollTest` does) when one matters.
 */
export function passivePerception(actor: Creature): number {
  const {SKILLS} = WILDPATH as {SKILLS: Record<string, {ability: string}>};
  const {ability} = SKILLS.perception!;
  const domains = checkRollModeDomains(actor, {ability, skill: "perception"} as never) as string[];
  const mode = combineRollModes((actor.getRollModes?.(domains, {context: {check: {ability, skill: "perception"}}}) ?? []) as never[]);
  return 10 + checkBreakdown(actor, {skill: "perception"}).total + ((mode === "advantage") ? 5 : (mode === "disadvantage") ? -5 : 0);
}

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
