/**
 * The keyboard on a HUD strip (the action bar, the turn order), which has no form. Foundry reads keys as the canvas's
 * unless the focused element says otherwise (`data-keyboard-focus`), so Tab on a bar button chose another Token. The
 * button the keyboard focused says so while it has the focus; one the mouse clicked does not, so canvas keys go on
 * working after a click: a click gives the focus up at once, or a redraw would give it back as if the keyboard had.
 * Escape leaves the strip, and does nothing else (Foundry's own closes every open window).
 * Its buttons need a `name`, unique in the strip: Foundry puts the focus back on it when the strip is drawn anew.
 */
export function followKeyboardFocus(strip) {
    strip.addEventListener("focusin", event => {
        const button = event.target;
        if (!button.matches(":focus-visible"))
            return;
        button.dataset.keyboardFocus = "true";
        // A browser leaves one that shows in part where it is.
        button.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    strip.addEventListener("focusout", event => { delete event.target.dataset.keyboardFocus; });
    // A click made with Enter or Space has no detail.
    strip.addEventListener("click", event => { if (event.detail)
        event.target.closest("button, summary")?.blur(); });
    strip.addEventListener("keydown", event => {
        const button = event.target;
        if ((event.key !== "Escape") || !button.dataset.keyboardFocus)
            return;
        event.preventDefault();
        event.stopPropagation();
        button.blur();
    });
}
/** What the keyboard's focus opened the tooltip of. */
let opened = null;
/** Foundry shows a tooltip under the pointer only; the keyboard's focus shows it too. */
export function showTooltipOnFocus(element) {
    const { game } = globalThis;
    element.addEventListener("focusin", event => {
        const button = event.target.closest("[data-tooltip], [data-tooltip-text], [data-tooltip-html]");
        opened = button?.matches(":focus-visible, [data-keyboard-focus]") ? button : null;
        if (opened)
            game.tooltip?.activate(opened);
    });
    // Only what that opened: a click on an unavailable Action says why, and then loses the focus.
    element.addEventListener("focusout", () => {
        if (opened)
            game.tooltip?.deactivate();
        opened = null;
    });
}
/** Close the tooltip the keyboard opened once its button is gone: no pointer leaves it, and a button taken away need not say it lost the focus. */
function closeOrphan() {
    if (!opened || opened.isConnected)
        return;
    const { tooltip } = globalThis.game;
    if (tooltip?.element === opened)
        tooltip.deactivate();
    opened = null;
}
/** Pan to a creature's Token this user can see, and select it for its owner. False for one not in sight. */
export async function goToToken(token) {
    if (!token?.visible)
        return false;
    const { canvas } = globalThis;
    await canvas?.animatePan?.(token.center);
    if (token.isOwner)
        token.control?.({ releaseOthers: true });
    return true;
}
/** Focus a HUD button as the keyboard does: a browser need not take a shortcut with Ctrl or Alt for the keyboard's focus. */
export function focusByKeyboard(button) {
    if (!button)
        return false;
    button.dataset.keyboardFocus = "true";
    button.focus();
    if (button.matches(":focus"))
        return true;
    // Not shown now, so it took no focus.
    delete button.dataset.keyboardFocus;
    return false;
}
/** Give the action bar's first Action in an open group the focus, or its first group's name when all are folded. False when no bar is shown. */
export function focusActionBar(root = document) {
    return focusByKeyboard(root.querySelector("#wildpath-action-bar [open] :not([hidden]) > .bar-action")
        ?? root.querySelector("#wildpath-action-bar summary"));
}
/** Give the turn order's creature whose turn it is the focus. False when no turn order is shown. */
export function focusTurnOrder(root = document) {
    return focusByKeyboard(root.querySelector("#wildpath-combat-carousel .carousel-turn.active button")
        ?? root.querySelector("#wildpath-combat-carousel button"));
}
/** Give the party frame's first creature the focus, or its fold button when it is folded. False when no frame is shown. */
export function focusPartyFrame(root = document) {
    return focusByKeyboard(root.querySelector("#wildpath-party-frame .party-member") ?? root.querySelector("#wildpath-party-frame button"));
}
let hotbar = null;
/** Keep the bar and the landing page above Foundry's hotbar, which has one row or two: 36px is its margin and a gap. */
export function followHotbar(element) {
    hotbar ??= new ResizeObserver(entries => {
        for (const { target } of entries)
            document.body.style.setProperty("--wp-hud-bottom", `${target.offsetHeight + 36}px`);
    });
    hotbar.observe(element);
}
/** Press the turn order's End Turn, which may ask first. False when this user can't end the turn. */
export function pressEndTurn(root = document) {
    const button = root.querySelector("#wildpath-end-turn");
    button?.click();
    return Boolean(button);
}
/** What tells one button of a window from another: its own data and that of the rows it is in. */
function buttonKey(button) {
    const keys = [];
    for (let part = button; part && !part.matches(".application"); part = part.parentElement) {
        const { tooltip: _tooltip, tooltipHtml: _html, tooltipClass: _class, tipLevel: _level, ...data } = part.dataset;
        keys.push(data);
    }
    return JSON.stringify(keys);
}
/**
 * A window's redraw replaces its buttons, and Foundry gives the focus back only to an element with an id or a name. The
 * button the keyboard was on gets it back here, found by its data. One a click focused does not: Space would press it again.
 */
export function keepKeyboardFocus(root = document) {
    let last = null;
    const alike = (within, key) => [...within.querySelectorAll("button")].filter(button => buttonKey(button) === key);
    root.addEventListener("focusin", event => {
        const button = event.target;
        const window = button.matches("button:focus-visible") ? button.closest("form.application.wildpath") : null;
        if (!window) {
            last = null;
            return;
        }
        const key = buttonKey(button);
        last = { button, key, index: alike(window, key).indexOf(button), windowId: window.id };
    });
    root.addEventListener("pointerdown", () => { last = null; }, { capture: true });
    const { Hooks } = globalThis;
    Hooks.on("closeApplicationV2", closeOrphan);
    Hooks.on("renderApplicationV2", (_app, element) => {
        closeOrphan();
        // Another window's button can have the same data (every sheet's Long Rest, every window's Close).
        if (!last || (element.id !== last.windowId) || last.button.isConnected || (root.activeElement !== root.body))
            return;
        alike(element, last.key)[last.index]?.focus();
    });
}
