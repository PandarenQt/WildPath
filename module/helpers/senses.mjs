/**
 * A creature's senses (2024): Darkvision, Blindsight, Tremorsense, Truesight and Devil's Sight (it sees normally in
 * magical and nonmagical Darkness), each with a range in feet, from its
 * grants (`GrantSense` RuleElements on its species, features, gear and effects). Its Token's vision follows them
 * (documents/token.mjs), and the rules read them: Truesight sees the Invisible, Blindsight sees without sight. See
 * Invisibility (the spell) sees the Invisible too, and nothing else. `fogSight` sees through Heavily Obscured areas and
 * `ownAreaSight` through those its creature made, the light there still counting (attackSight). `etherealSight` sees into
 * the Ethereal Plane from another (a plane's `seenBy`, config.mjs). `blindBeyond` is a limit, not a sense: the creature
 * sees nothing beyond its range ("blind beyond this radius", a construct perceiving only by its Blindsight); 0 is no limit.
 */
export const SENSES = Object.freeze(["darkvision", "blindsight", "tremorsense", "truesight", "devilsSight", "seeInvisibility",
    "fogSight", "ownAreaSight", "etherealSight", "blindBeyond"]);
/**
 * Each sense's best range among `grants` (`{sense, range}`), the tightest `blindBeyond` limit; 0 where none grants it.
 * Then each `add` grant's feet on top, for a sense another grant gave.
 */
export function bestSenses(grants = []) {
    const senses = Object.fromEntries(SENSES.map(sense => [sense, 0]));
    for (const grant of grants) {
        const sense = String(grant?.sense ?? "");
        if (!SENSES.includes(sense) || grant.add || grant.extend)
            continue;
        const range = Number(grant.range) || 0;
        if (sense !== "blindBeyond")
            senses[sense] = Math.max(senses[sense], range);
        else if (range > 0)
            senses[sense] = senses[sense] ? Math.min(senses[sense], range) : range;
    }
    // One that gives its range or lengthens the sense by it (`extend`) adds either way.
    for (const grant of grants) {
        const sense = String(grant?.sense ?? "");
        if (grant?.extend && SENSES.includes(sense))
            senses[sense] = Math.max(senses[sense] + (Number(grant.range) || 0), 0);
    }
    const had = { ...senses };
    for (const grant of grants) {
        const sense = String(grant?.sense ?? "");
        if (grant?.add && had[sense])
            senses[sense] = Math.max(senses[sense] + (Number(grant.range) || 0), 0);
    }
    return senses;
}
/**
 * The brightest of a creature's lights (`{bright, dim, angle?, sunlight?}`, by its dim radius), or null when it sheds none.
 * shortcut: a wider light hides a narrower one that is sunlight; upgrade when a creature sheds two at once in play.
 */
export function brightestLight(lights = []) {
    const best = [...lights].filter(light => (Number(light?.dim) || 0) > 0).sort((a, b) => (Number(b.dim) || 0) - (Number(a.dim) || 0))[0];
    return best ? { bright: Number(best.bright) || 0, dim: Number(best.dim) || 0, ...(best.angle ? { angle: Number(best.angle) } : {}),
        ...(best.sunlight ? { sunlight: true } : {}) } : null;
}
/** Whether a Token stands on its Level's floor (Tremorsense feels only what touches the ground); unknown counts as on it. */
export function onGround(token) {
    if (!token)
        return true;
    const floor = Number(token.parent?.levels?.get?.(String(token.level))?.elevation?.bottom) || 0;
    return (Number(token.elevation) || 0) <= floor;
}
/**
 * Whether light hides `observed` from `observer` (2024): darkness hides it from a creature without Darkvision (or
 * Devil's Sight, or Truesight) reaching it; magical Darkness from one without Devil's Sight or Truesight reaching it,
 * and a creature inside magical Darkness sees nothing beyond it without them. A Heavily Obscured area (fog: Fog Cloud,
 * Cloudkill) hides those in it from every sight, and they see nothing out of it ("Blinded while trying to see something
 * in it"). Blindsight within range, or Tremorsense on a creature on the ground, ignores light and fog. Beyond its
 * `blindBeyond` range it sees nothing in any light, so the unseen rules apply there as in darkness. `observerLight`,
 * `observedLight`: where each stands (lightAt, or `heavilyObscured` in such an area).
 */
export function obscured(observer, { distance = null, grounded = true, observerLight = "light", observedLight = "light" } = {}) {
    const senses = observer?.system?.senses ?? {};
    const limit = Number(senses.blindBeyond) || 0;
    const sightless = (limit > 0) && (distance !== null) && (distance > limit);
    if (!sightless && (observerLight === "light") && (observedLight === "light"))
        return false;
    const reaches = (sense) => ((Number(senses[sense]) || 0) > 0) && ((distance === null) || (distance <= Number(senses[sense])));
    if (reaches("blindsight") || (grounded && reaches("tremorsense")))
        return false;
    if (sightless)
        return true;
    if ((observerLight === "heavilyObscured") || (observedLight === "heavilyObscured"))
        return true;
    const throughMagic = reaches("devilsSight") || reaches("truesight");
    if ((observerLight === "magicalDarkness") || (observedLight === "magicalDarkness"))
        return !throughMagic;
    return (observedLight === "dark") && !(throughMagic || reaches("darkvision"));
}
/**
 * Whether an illusion around a creature `distance` feet away does not fool `observer` (2024 Mirror Image: "A creature is
 * unaffected by this spell if it has the Blinded condition, Blindsight, or Truesight"), its sense reaching that far.
 */
export function piercesIllusion(observer, { distance = null } = {}) {
    if (new Set(observer?.statuses ?? []).has("blinded"))
        return true;
    const senses = (observer?.system?.senses ?? {});
    const reaches = (sense) => ((Number(senses[sense]) || 0) > 0) && ((distance === null) || (distance <= Number(senses[sense])));
    return reaches("blindsight") || reaches("truesight");
}
/**
 * Whether `observer` perceives `observed` despite Blinded and Invisible: a Blinded creature perceives only by
 * Blindsight (or Tremorsense, a creature on the ground) within range; an Invisible creature is perceived by Truesight, See Invisibility,
 * Blindsight or Tremorsense within range. `distance` in feet (unknown counts as within range); `grounded`: the observed
 * creature touches the ground (Tremorsense; unknown counts as grounded).
 */
export function perceives(observer, observed, { distance = null, grounded = true } = {}) {
    const blinded = new Set(observer?.statuses ?? []).has("blinded");
    const invisible = new Set(observed?.statuses ?? []).has("invisible");
    if (!blinded && !invisible)
        return true;
    const senses = observer?.system?.senses ?? {};
    const reaches = (sense) => ((Number(senses[sense]) || 0) > 0) && ((distance === null) || (distance <= Number(senses[sense])));
    if (reaches("blindsight") || (grounded && reaches("tremorsense")))
        return true;
    return !blinded && (reaches("truesight") || reaches("seeInvisibility"));
}
