import { actorAbilityModifier, actorProficiencyBonus, bestArmorClass, checkRollModeDomains, resolveActorCheckStatistic, resolveActorDefense, resolveActorSaveStatistic } from "./combat-statistics.mjs";
import { contributionName } from "./contribution-names.mjs";
import { modifierDice } from "./modifiers.mjs";
import { combineRollModes } from "./rolls.mjs";
import { COVER_BONUS } from "../adapters/foundry-v14-cover.mjs";
import { WILDPATH } from "../config.mjs";
const dice = modifierDice;
export const signed = (value) => (value < 0 ? `${value}` : `+${value}`);
const abilityName = (ability) => WILDPATH.ABILITIES?.[ability]?.label ?? ability;
/** The Modifiers that count, dice as dice (Bless's +1d4). One that adds nothing is left out. */
const modifierParts = (trace, nameOf = contributionName) => (trace?.applied ?? []).flatMap(entry => {
    const rolled = dice(entry.valueExpression);
    if (!rolled && !entry.value)
        return [];
    return [{ name: nameOf(entry), value: rolled ? `${rolled.sign < 0 ? "-" : "+"}${rolled.number}d${rolled.faces}` : signed(entry.value) }];
});
function testBreakdown(statistic, ability, nameOf = contributionName) {
    if (!statistic)
        return { total: 0, parts: [] };
    return { total: statistic.totalModifier, parts: [
            ...((ability && (statistic.abilityModifier != null)) ? [{ name: abilityName(ability), value: signed(statistic.abilityModifier) }] : []),
            ...(statistic.proficiency ? [{ name: "WILDPATH.SHEET.SkillProficiency.Label", value: signed(statistic.proficiency) }] : []),
            ...modifierParts(statistic.trace, nameOf)
        ] };
}
/** What the parts leave out of a recorded `total`, as one more part, so they always add up; dice are rolled, not added. */
export function withRest(parts, total) {
    const rest = (total ?? NaN) - parts.reduce((sum, part) => sum + (Number(part.value) || 0), 0);
    return rest ? [...parts, { name: "WILDPATH.REASONS.Other", value: signed(rest) }] : parts;
}
/** The parts of a check's or a save's bonus, from the statistic it is rolled with; `cover` is what a Dexterity save adds. */
export function statisticParts(statistic, ability, nameOf, cover = 0) {
    return [...testBreakdown(statistic ?? null, ability, nameOf).parts, ...coverParts(cover)];
}
const coverParts = (bonus) => {
    const cover = Object.entries(COVER_BONUS).find(([, value]) => value === bonus)?.[0];
    return bonus ? [{ name: cover ? `WILDPATH.COVER.${cover}` : "WILDPATH.REASONS.Other", value: signed(bonus) }] : [];
};
/** An attack roll's bonus, from the statistic its roll request recorded (`resolveActorAttackStatistic`). */
export function recordedAttackParts(statistic, total = null, nameOf) {
    if (typeof statistic?.totalModifier !== "number")
        return [];
    const { parts } = testBreakdown({ ...statistic, trace: statistic.source?.statistic ?? null }, statistic.ability ?? null, nameOf);
    return withRest([...parts], total ?? statistic.totalModifier);
}
/** The Armor Class an attack was judged against, as its record holds it: its base, its bonuses and the target's cover; none for a base alone. */
export function recordedDefenseParts(defense, coverBonus = 0) {
    const { base, statistic } = defense?.source ?? {};
    if (base == null)
        return [];
    const parts = withRest([{ name: "WILDPATH.REASONS.Base", value: `${base}` }, ...modifierParts(statistic), ...coverParts(coverBonus)], defense?.value);
    return (parts.length > 1) ? parts : [];
}
/** A check's bonus: an ability's, or a skill's with its own ability. */
export function checkBreakdown(actor, { ability = null, skill = null }) {
    const used = ability ?? WILDPATH.SKILLS?.[skill ?? ""]?.ability ?? null;
    return testBreakdown(resolveActorCheckStatistic(actor, { ability, skill }), used);
}
/**
 * A creature's passive score in `skill`: 10 plus its check bonus with it, 5 more with Advantage on such checks, 5 less with
 * Disadvantage, and its Modifiers on `passive` and `passive.<skill>`, which its rolled checks don't have.
 * shortcut: a rule that needs its Token's light or place, or a situation its roller confirms, is not counted; pass the
 * Token's context (as `Actor#rollTest` does) when one matters.
 */
export function passiveScore(actor, skill = "perception") {
    const ability = WILDPATH.SKILLS[skill]?.ability ?? null;
    const domains = checkRollModeDomains(actor, { ability, skill });
    const mode = combineRollModes((actor.getRollModes?.(domains, { context: { check: { ability, skill } } }) ?? []));
    return 10 + checkBreakdown(actor, { skill }).total + ((mode === "advantage") ? 5 : (mode === "disadvantage") ? -5 : 0)
        + (Number(actor.getStatistic?.(["passive", `passive.${skill}`], { auras: true })?.totalModifier) || 0);
}
/** Its Passive Perception. */
export const passivePerception = (actor) => passiveScore(actor);
/** A save's bonus. */
export function saveBreakdown(actor, ability) {
    return testBreakdown(resolveActorSaveStatistic(actor, ability), ability);
}
/** The Armor Class attacks are rolled against: what it is worked out from (or typed), its bonuses, and a floor that raises it. */
export function armorClassBreakdown(actor) {
    const defense = resolveActorDefense(actor, "ac");
    if (!defense)
        return null;
    const { base, modifier, statistic } = defense.source;
    const typedAc = actor.system?.defenses?.ac?.value;
    const typed = (typedAc != null) && (typedAc !== "");
    const formula = typed ? null : bestArmorClass(actor);
    const floor = (defense.value > ((base ?? 0) + (modifier ?? 0)))
        ? (actor.getArmorClasses?.() ?? []).find(entry => entry.minimum && (entry.value === defense.value)) : null;
    return { total: defense.value, parts: [
            ...(base == null ? [] : [{ name: typed ? "WILDPATH.REASONS.Typed" : contributionName(formula ?? {}, formula?.label), value: `${base}` }]),
            ...modifierParts(statistic),
            ...(floor ? [{ name: contributionName(floor), value: `≥ ${floor.value}` }] : [])
        ] };
}
/** A caster's spell save DC, one for each ability its classes cast with; none for a creature without a casting class. */
export function spellDcBreakdowns(actor) {
    const abilities = new Set((actor.system?.classes ?? []).flatMap(entry => entry.spellcasting?.ability || []));
    const bonus = actor.getStatistic?.("dc.spell", { tags: ["spell"] });
    return [...abilities].map(ability => {
        const [modifier, proficiency] = [actorAbilityModifier(actor, ability) ?? 0, actorProficiencyBonus(actor)];
        return { total: 8 + proficiency + modifier + (bonus?.totalModifier ?? 0), parts: [{ name: "WILDPATH.REASONS.Base", value: "8" },
                { name: "WILDPATH.SHEET.SkillProficiency.Label", value: signed(proficiency) }, { name: abilityName(ability), value: signed(modifier) },
                ...modifierParts(bonus?.trace)] };
    });
}
/** A breakdown as the lines of a Foundry tooltip (HTML): one part a line. */
export function breakdownTooltip({ parts }, { localize, escape }) {
    return parts.map(part => `${escape(localize(part.name))} ${escape(part.value)}`).join("<br>");
}
