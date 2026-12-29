/** The highest number of `values`, and a sum of Challenge Ratings (their fractions are exact in binary). */
const highest = (values) => Math.max(0, ...values);
const total = (values) => values.reduce((sum, value) => sum + value, 0);
/**
 * `companions` held against `limits`; null without one. Of several limits the highest counts, never their sum; each companion
 * must be of a type and size that one of them takes. `problems` lists what goes over it.
 */
export function companionBudget(limits, companions) {
    if (!limits.length)
        return null;
    const limit = highest(limits.map(({ challenge }) => challenge));
    const used = total(companions.map(({ challenge }) => challenge));
    const left = Math.max(limit - used, 0);
    const problems = (used > limit) ? [{ key: "Challenge", data: { used, limit } }] : [];
    const fitsType = (entry, { types }) => !entry.creatureTypes?.length || entry.creatureTypes.some(type => types.includes(type));
    const fitsSize = (entry, { sizeAbove }) => (entry.sizeAbove === undefined) || (sizeAbove <= entry.sizeAbove);
    for (const companion of companions) {
        const typed = limits.filter(entry => fitsType(entry, companion));
        if (!typed.length)
            problems.push({ key: "Type", data: {}, creature: companion.name });
        else if (!typed.some(entry => fitsSize(entry, companion)))
            problems.push({ key: "Size", data: {}, creature: companion.name });
    }
    const levels = limits.flatMap(entry => (entry.levels ? [entry.levels] : []));
    // Without a word on levels the limit says nothing of them.
    if (levels.length) {
        const free = highest(levels.map(entry => entry.free));
        const more = highest(levels.map(({ per }) => Math.floor(left / per)));
        const spent = total(companions.map(entry => Math.max(entry.levels - free, 0)));
        if (spent > more)
            problems.push({ key: "Levels", data: { spent, free, more } });
    }
    return { limit, used, left, problems };
}
