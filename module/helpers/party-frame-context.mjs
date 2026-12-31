import { deathSavesView, savesForDeath } from "./death-saves.mjs";
import { activeEffectViews } from "./effect-views.mjs";
import { nameParts } from "./combat-carousel-context.mjs";
/** The party in the order the GM keeps it in the Actors sidebar, each creature a member controls right below it. */
export function partyRoster(members, followersOf) {
    const listed = new Set(members.map(({ uuid }) => uuid));
    return [...members].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)).flatMap(actor => [{ actor, follower: false },
        ...followersOf(actor).filter(({ uuid }) => !listed.has(uuid) && listed.add(uuid)).map(follower => ({ actor: follower, follower: true }))]);
}
/** What a creature is called here: of several copies of one Actor (summoned wolves), each by its own Token's name. */
export const partyName = (actor) => actor.token?.name || actor.name;
/** Hit Points as numbers and as shares of one bar, which grows by the temporary ones when both don't fit in the maximum. */
function healthView(health) {
    const max = Number(health?.max) || 0;
    if (max <= 0)
        return null;
    const value = Math.max(Number(health?.value) || 0, 0);
    const temp = Math.max(Number(health?.temp) || 0, 0);
    const whole = Math.max(max, value + temp);
    return { value, max, temp, percent: Math.round(100 * value / whole), tempPercent: Math.round(100 * temp / whole) };
}
/** Whether the GM hid every Token it has on the viewed Scene. */
function hiddenHere(actor) {
    const tokens = actor.getActiveTokens?.() ?? [];
    return (tokens.length > 0) && tokens.every(({ document }) => document?.hidden === true);
}
export function partyFrameContext({ roster, user, conditions = [], concentrationsOf = () => [] }) {
    return roster.map(({ actor, follower }) => {
        const owned = (user.isGM === true) || actor.testUserPermission(user, "OWNER");
        const health = (owned || (!follower && !hiddenHere(actor))) ? healthView(actor.system?.resources?.health) : null;
        const concentrations = concentrationsOf(actor);
        const name = partyName(actor);
        return { uuid: actor.uuid, name, ...nameParts(name), img: actor.img ?? null, follower, health,
            deathSaves: (health?.value === 0) && savesForDeath(actor) ? deathSavesView(actor.system) : null,
            concentrations: owned ? concentrations : [],
            // A concentration's own marker shows as the concentration, and so to its owner alone.
            conditions: activeEffectViews((actor.effects ?? []), conditions, { without: concentrations.flatMap(({ markers }) => markers) }) };
    });
}
