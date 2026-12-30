import { activeEffectViews } from "./effect-views.mjs";
export const LINK_TYPES = ["JournalEntry", "JournalEntryPage", "Scene", "Actor", "Item", "RollTable", "Macro"];
export const landingOf = (scene) => {
    const landing = scene?.flags?.wildpath?.landing;
    return landing?.enabled ? landing : null;
};
/**
 * What marking a Scene as a landing page also changes: token vision goes off, as a player without a Token there would see
 * only black. Turning it back on later stays the GM's choice.
 */
export function landingSceneChanges(scene, changes) {
    return (changes.flags?.wildpath?.landing?.enabled === true) && !landingOf(scene) ? { tokenVision: false } : {};
}
const opens = (document, user) => !document.testUserPermission
    || (document.testUserPermission(user, "LIMITED") && (!document.parent || opens(document.parent, user)));
export function landingPageContext({ scene, party, user, players = [], resolve, packVisible = () => false, icon = () => "", conditions = [], concentrationsOf = () => [] }) {
    const landing = landingOf(scene) ?? {};
    const isGM = user.isGM === true;
    return {
        isGM,
        title: landing.title?.trim() || scene.navName || scene.name,
        // In the order the GM keeps them in the Actors sidebar.
        party: (landing.party === false) ? [] : [...party].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)).map(actor => {
            const health = actor.system?.resources?.health;
            const max = Number(health?.max) || 0;
            const value = Number(health?.value) || 0;
            // Hit Points are the owner's and the GM's to see, as in the combat carousel.
            const owned = isGM || actor.testUserPermission(user, "OWNER");
            return { uuid: actor.uuid, name: actor.name, img: actor.img ?? null, opens: isGM || actor.testUserPermission(user, "LIMITED"),
                classes: [...actor.items].filter(item => item.type === "class").map(item => `${item.name} ${item.system?.levels ?? 1}`).join(" / "),
                health: (owned && (max > 0)) ? { value, max, percent: Math.round(Math.min(Math.max(value / max, 0), 1) * 100) } : null,
                // What an ally concentrates on shows in the turn order alone, not here or in the party frame (owner, 2026-12-30).
                conditions: activeEffectViews(actor.effects ?? [], conditions, { without: owned ? [] : concentrationsOf(actor).flatMap(({ markers }) => markers) }) };
        }),
        links: (landing.links ?? []).flatMap(uuid => {
            const document = resolve(uuid);
            // Gone, or not theirs to open: a player gets no button; the GM sees why.
            if (!document)
                return isGM ? [{ uuid, name: "", icon: "", missing: true, closed: false }] : [];
            if (!isGM && !(document.pack ? packVisible(document.pack) : opens(document, user)))
                return [];
            return [{ uuid, name: document.name, icon: icon(document.documentName ?? ""), missing: false,
                    closed: isGM && !document.pack && players.some(player => !opens(document, player)) }];
        })
    };
}
/** The links with `uuid` added at the end; one already there moves to the end, so the GM reorders by dropping again. */
export const withLink = (links, uuid) => [...(links ?? []).filter(link => link !== uuid), uuid];
