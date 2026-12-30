import { rollDetailsHtml } from "../helpers/roll-details.mjs";
import { rollWords } from "./foundry-v14-chat-card-adapter.mjs";
/**
 * A sheet roll's details below its total, as a resolution card has them in its content; not on one its reader sees no
 * roll of (a blind or whispered roll's "???").
 */
export function onRollCardRender(message, html) {
    const details = message?.flags?.wildpath?.rollDetails;
    if (!details || (message.isContentVisible === false))
        return;
    const content = html.querySelector?.(".message-content") ?? html;
    content.insertAdjacentHTML("beforeend", rollDetailsHtml(details, rollWords(globalThis.game?.i18n), message.rolls?.[0]?.total ?? null));
}
/**
 * A GM-only card the GM makes public later (Foundry's "Reveal to Everyone") still has where a monster's rolls came from in
 * its content or flags: players see only what the roll was.
 */
export function hideGmParts(html) {
    if (globalThis.game?.user?.isGM)
        return;
    for (const details of html?.querySelectorAll?.(".wildpath-roll-details[data-gm-only]") ?? []) {
        const marks = document.createElement("p");
        marks.className = "wildpath-roll-details";
        marks.append(...details.querySelectorAll(".roll-mark"));
        details.replaceWith(...(marks.childElementCount ? [marks] : []));
    }
}
/**
 * A resolution card's named targets highlight their Token on hover and pan to it on click or Enter/Space
 * (structure inspired by Crucible's target links). Hidden targets are never linked by the card, and a Token
 * this client cannot see is ignored.
 */
export function registerChatCardInteractions(hooks = globalThis.Hooks) {
    hooks?.on("renderChatMessageHTML", onRollCardRender);
    hooks?.on("renderChatMessageHTML", (_message, html) => hideGmParts(html));
    hooks?.on("renderChatMessageHTML", (_message, html) => {
        for (const row of html?.querySelectorAll?.(".resolution-card [data-target-uuid]") ?? [])
            wireTargetRow(row);
    });
}
export function visibleTokenFor(uuid) {
    const resolve = globalThis.fromUuidSync;
    const document = uuid && resolve ? resolve(uuid) : null;
    const token = document?.object ?? document?.token?.object ?? document?.getActiveTokens?.()[0] ?? null;
    return token?.visible ? token : null;
}
function wireTargetRow(row) {
    const token = () => visibleTokenFor(row.dataset.targetUuid);
    const pan = () => {
        const center = token()?.center;
        const canvas = globalThis.canvas;
        if (center)
            canvas?.animatePan?.({ x: center.x, y: center.y });
    };
    row.addEventListener("mouseenter", event => token()?._onHoverIn?.(event, { hoverOutOthers: true }));
    row.addEventListener("mouseleave", event => token()?._onHoverOut?.(event));
    row.addEventListener("click", pan);
    row.addEventListener("keydown", event => {
        if ((event.key === "Enter") || (event.key === " ")) {
            event.preventDefault();
            pan();
        }
    });
}
