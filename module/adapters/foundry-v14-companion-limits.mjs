import { CREATURE_SIZE_ORDER } from "../helpers/grid-footprints.mjs";
import { companionBudget } from "../helpers/companion-limits.mjs";
import { companionsOf } from "../helpers/related-creatures.mjs";
import { foundryTokenCreatureSize } from "./foundry-v14-tactical-grid-adapter.mjs";
const globals = globalThis;
/** A creature's size as a place in the order of sizes, a bare Actor's by its prototype Token. */
const sizeOf = (creature) => CREATURE_SIZE_ORDER.indexOf(foundryTokenCreatureSize(creature.token ?? creature.prototypeToken));
const baseOf = (creature) => creature.token?.actorId ?? creature.id ?? creature.uuid;
/**
 * The companions of `master` that count toward its limit, `subject` (one it is to have) among them: no summon, and none it
 * holds only by an effect or worn gear. The unlinked Tokens of one creature on several Scenes are one companion, so of each
 * creature the Scene with the subject counts, else the one with the most.
 */
function countedCompanions(master, subject) {
    // An unlinked Token takes on the control its world Actor was given, and only that Actor is noted.
    const byGear = (uuid) => master.flags?.wildpath?.gearControls?.includes(uuid) ?? false;
    const lent = (creature) => byGear(creature.uuid) || byGear(`Actor.${creature.token?.actorId}`)
        || [...(creature.effects ?? [])].some(effect => !effect.disabled && (effect.flags?.wildpath?.controlRef === master.uuid));
    const all = companionsOf(master).filter(creature => (creature.uuid !== subject?.uuid) && !lent(creature));
    const creatures = new Map();
    for (const creature of [...(subject ? [subject] : []), ...all]) {
        const scenes = creatures.get(baseOf(creature)) ?? new Map();
        creatures.set(baseOf(creature), scenes);
        const scene = creature.token?.parent?.id ?? "";
        scenes.set(scene, [...(scenes.get(scene) ?? []), creature]);
    }
    return [...creatures.values()].flatMap(scenes => {
        const placed = [...scenes.values()];
        return placed.find(group => subject && group.includes(subject)) ?? placed.sort((a, b) => b.length - a.length)[0] ?? [];
    });
}
/** Levels in classes; `item` of them at `level` rather than what it has. */
const levelsOf = (creature, change) => [...(creature.items ?? [])].filter(({ type }) => type === "class")
    .reduce((sum, item) => sum + ((change?.item === item) ? change.level : (Number(item.system.levels) || 0)), 0);
/** The companions of `master` against its `CompanionLimit` rules (companionBudget), with `subject` among them; null for one without such a rule. */
export function companionLimitOf(master, subject = null, change = null) {
    const owner = master, added = subject;
    const limits = owner?.companionLimits?.() ?? [];
    if (!owner || !limits.length)
        return null;
    return companionBudget(limits, countedCompanions(owner, added).map(creature => {
        const { threat, type, types } = creature.system?.details ?? {};
        return { uuid: creature.uuid, name: creature.name, challenge: Number(threat) || 0, types: [type, ...(types ?? [])].filter((entry) => Boolean(entry)),
            sizeAbove: sizeOf(creature) - sizeOf(owner), levels: levelsOf(creature, (creature === added) ? change : null) };
    }));
}
/** A problem in words, for the GM or the player it stops. */
export function companionProblemText(master, { key, data, creature }) {
    return globals.game.i18n.format(`WILDPATH.COMPANION.Limit.${key}`, { name: master.name, creature: creature ?? "", ...data });
}
/** What taking `creature` as its companion puts over `master`'s limit, in words. Another companion's own type or size is no news. */
export function takingProblems(master, creature) {
    const { name } = creature;
    return (companionLimitOf(master, creature)?.problems ?? []).filter(problem => !problem.creature || (problem.creature === name))
        .map(problem => companionProblemText(master, problem));
}
/** What `level` of the class `item` on `creature`, a companion, puts over its controllers' limits, in words. */
export function levellingProblems(creature, item, level) {
    const companion = creature;
    if (companion.system?.companion?.kind === "summon")
        return [];
    return (companion.system?.companion?.controllers ?? []).flatMap(uuid => {
        const master = globals.fromUuidSync?.(uuid, { strict: false });
        const problem = master && companionLimitOf(master, companion, { item, level })?.problems.find(({ key }) => key === "Levels");
        return problem ? [companionProblemText(master, problem)] : [];
    });
}
