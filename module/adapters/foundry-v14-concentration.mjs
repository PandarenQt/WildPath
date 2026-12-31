/**
 * What a creature concentrates on, for the action bar's chip and the warning before a second concentration (batch 15,
 * 2026-12-27), and ending it by choice (2024: at any time, no action). What it sustains may be on any creature and may be
 * the GM's to delete, so a player's client asks the active GM (`wildpath.endConcentration {actorUuid, cast}`), which checks
 * that the server-attested sender owns the creature. One that keeps several (`concentration.max`) has a chip for each cast.
 */
import { endSustained, sustainedEffects } from "../resolvers/foundry-multiplayer-runtime.mjs";
import { creaturesWithEffects } from "./foundry-v14-automation-dispatcher.mjs";
import { CONCENTRATION_MARKERS, concentrationGroups, concentrationLimit, creatureRefs, shownName, sustainsEffect } from "../helpers/effect-sources.mjs";
import { remainingOf } from "../helpers/effect-views.mjs";
export const END_CONCENTRATION_QUERY = "wildpath.endConcentration";
const globals = () => globalThis;
/** An area's, a summons' or an unautomated spell's marker on its caster: nothing but the concentration itself. */
const isMarker = (effect) => CONCENTRATION_MARKERS.some(flag => effect.flags?.wildpath?.[flag]);
/** The Item whose casting a sustained effect came from. */
function castingItem(effect) {
    const { originRef, sourceRef } = effect.flags?.wildpath?.conditionEffect?.concentration ?? {};
    const ref = [originRef, sourceRef].map(each => String(each ?? "").replace(/^uuid:/, "")).find(each => each.includes(".Item."));
    return ref ? globals().fromUuidSync?.(ref) ?? null : null;
}
/** The spell a sustained effect belongs to: its casting Item's name, a marker's name without its "Concentrating:", else its own. */
function nameOf(effect, i18n, named = item => String(item.name)) {
    const item = castingItem(effect);
    if (item?.name)
        return named(item);
    const name = String(effect.name ?? "");
    const [before = "", after = ""] = String(i18n.localize("WILDPATH.AREA.Concentrating")).split("{area}");
    // Stored names are trimmed: an unnamed spell's marker is "Concentrating:" alone.
    return (isMarker(effect) && name.startsWith(before.trimEnd()) && name.endsWith(after)) ? name.slice(before.length, name.length - after.length) : name;
}
/** What `sustained` (sustainedEffects) shows as, or null when `actor` concentrates on nothing. */
export function concentrationView(actor, sustained, i18n) {
    if (!sustained.length)
        return null;
    const { effect } = sustained.find(entry => isMarker(entry.effect)) ?? sustained[0];
    return { name: nameOf(effect, i18n), img: castingItem(effect)?.img ?? effect.img ?? null, remaining: remainingOf(effect),
        markers: sustained.filter(entry => (entry.holder === actor) && isMarker(entry.effect)).map(entry => String(entry.effect.id)), cast: "" };
}
/** A chip for each cast `actor` keeps, oldest first; only `cast`'s when given. */
export function concentrationViews(actor, sustained, i18n) {
    return concentrationGroups(sustained)
        .map(({ cast, entries }) => ({ ...concentrationView(actor, entries, i18n), cast }));
}
/** Whether an effect is kept by someone's concentration, so its coming or going changes what a creature elsewhere concentrates on. */
export const isSustained = (effect) => Boolean(effect.flags?.wildpath?.conditionEffect?.concentration?.sourceRef);
/**
 * What each creature asked about concentrates on, `text` saying it, from one look at every creature's effects: a spell's effects are
 * on its targets, and most (Hypnotic Pattern) leave their caster no marker.
 */
export function concentrationsOf(game = globals().game) {
    let all = null;
    return actor => {
        all ??= creaturesWithEffects(game).flatMap(holder => [...(holder.effects ?? [])].filter(isSustained).map(effect => ({ holder, effect })));
        const refs = creatureRefs(actor, game);
        return concentrationViews(actor, all.filter(({ holder, effect }) => sustainsEffect(actor, effect, holder, refs, game)), game.i18n)
            .map(view => ({ ...view, text: game.i18n.format("WILDPATH.AREA.Concentrating", { area: view.name }) }));
    };
}
/** What everyone may read a kept cast (concentrationGroups' `entries`) called: an unidentified Item's shown name. */
export function castName(entries, game = globals().game) {
    const { effect } = entries.find(entry => isMarker(entry.effect)) ?? entries[0];
    return nameOf(effect, game.i18n, shownName);
}
/**
 * What `actor` must choose from before it concentrates on something more: `{cast, name}` for each it keeps, oldest first.
 * Null for one that keeps a single concentration (its new one just ends it) or has room.
 */
export function crowdedConcentrations(actor, game = globals().game) {
    const limit = concentrationLimit(actor);
    if (limit < 2)
        return null;
    const held = concentrationGroups(sustainedEffects(actor, game));
    return (held.length < limit) ? null : held.map(({ cast, entries }) => ({ cast, name: castName(entries, game) }));
}
/** The spell a new concentration of `actor` ends, by name; null for none, or for one that keeps several (it is asked). */
export function concentrationName(actor, game = globals().game) {
    if (concentrationLimit(actor) > 1)
        return null;
    return concentrationView(actor, sustainedEffects(actor, game), game.i18n)?.name ?? null;
}
/** End what the creature at `actorUuid` sustains (only the `cast` named, when one is; "": those that name none), for `user`: `{ok}`, false for one who does not own it. One already over is ended too. */
export async function endConcentration(actorUuid, user, game = globals().game, cast = null) {
    const activeGM = game.users?.activeGM;
    if (activeGM?.id !== game.user?.id) {
        return { ok: Boolean((await activeGM?.query(END_CONCENTRATION_QUERY, { actorUuid, ...((cast === null) ? {} : { cast }) }, { timeout: 15000 }).catch(() => null))?.ok) };
    }
    const actor = await globals().fromUuid(actorUuid);
    if (!user || !actor?.testUserPermission?.(user, "OWNER"))
        return { ok: false };
    await endSustained(actor, game, cast);
    return { ok: true };
}
/** The active GM's answer to a player's request. Called at `init`. */
export function registerConcentration() {
    globals().CONFIG.queries[END_CONCENTRATION_QUERY] = ({ actorUuid, cast } = {}, { user } = {}) => {
        const { game } = globals();
        return game.user?.isGM ? endConcentration(String(actorUuid), user, game, (typeof cast === "string") ? cast : null) : { ok: false };
    };
}
