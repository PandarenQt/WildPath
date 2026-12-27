/**
 * What a creature concentrates on, for the action bar's chip and the warning before a second concentration (batch 15,
 * 2026-12-27), and ending it by choice (2024: at any time, no action). What it sustains may be on any creature and may be
 * the GM's to delete, so a player's client asks the active GM (`wildpath.endConcentration {actorUuid}`), which checks
 * that the server-attested sender owns the creature.
 */
import { endSustained, sustainedEffects } from "../resolvers/foundry-multiplayer-runtime.mjs";
import { CONCENTRATION_MARKERS } from "../helpers/effect-sources.mjs";
import { remainingOf } from "../helpers/effect-views.mjs";
export const END_CONCENTRATION_QUERY = "wildpath.endConcentration";
const globals = () => globalThis;
/** An area's, a summons' or an unautomated spell's marker on its caster: nothing but the concentration itself. */
const isMarker = (effect) => CONCENTRATION_MARKERS.some(flag => effect.flags?.wildpath?.[flag]);
/** The spell a sustained effect belongs to: its casting Item's name, a marker's name without its "Concentrating:", else its own. */
function nameOf(effect, i18n) {
    const { originRef, sourceRef } = effect.flags?.wildpath?.conditionEffect?.concentration ?? {};
    const ref = [originRef, sourceRef].map(each => String(each ?? "").replace(/^uuid:/, "")).find(each => each.includes(".Item."));
    const item = ref ? globals().fromUuidSync?.(ref) : null;
    if (item?.name)
        return String(item.name);
    const name = String(effect.name ?? "");
    const [before = "", after = ""] = String(i18n.localize("WILDPATH.AREA.Concentrating")).split("{area}");
    return (isMarker(effect) && name.startsWith(before) && name.endsWith(after)) ? name.slice(before.length, name.length - after.length) : name;
}
/** What `sustained` (sustainedEffects) shows as, or null when `actor` concentrates on nothing. */
export function concentrationView(actor, sustained, i18n) {
    if (!sustained.length)
        return null;
    const { effect } = sustained.find(entry => isMarker(entry.effect)) ?? sustained[0];
    return { name: nameOf(effect, i18n), img: effect.img ?? null, remaining: remainingOf(effect),
        markers: sustained.filter(entry => (entry.holder === actor) && isMarker(entry.effect)).map(entry => String(entry.effect.id)) };
}
/** The spell `actor` concentrates on, by name; null for none. */
export function concentrationName(actor, game = globals().game) {
    return concentrationView(actor, sustainedEffects(actor, game), game.i18n)?.name ?? null;
}
/** End what the creature at `actorUuid` sustains, for `user`: `{ok}`, false for one who does not own it. */
export async function endConcentration(actorUuid, user, game = globals().game) {
    const activeGM = game.users?.activeGM;
    if (activeGM?.id !== game.user?.id) {
        return { ok: Boolean((await activeGM?.query(END_CONCENTRATION_QUERY, { actorUuid }, { timeout: 15000 }).catch(() => null))?.ok) };
    }
    const actor = await globals().fromUuid(actorUuid);
    if (!user || !actor?.testUserPermission?.(user, "OWNER"))
        return { ok: false };
    return { ok: (await endSustained(actor, game)).length > 0 };
}
/** The active GM's answer to a player's request. Called at `init`. */
export function registerConcentration() {
    globals().CONFIG.queries[END_CONCENTRATION_QUERY] = ({ actorUuid } = {}, { user } = {}) => {
        const { game } = globals();
        return game.user?.isGM ? endConcentration(String(actorUuid), user, game) : { ok: false };
    };
}
