/**
 * The keyboard on a HUD strip (the action bar, the turn order), which has no form. Foundry reads keys as the canvas's
 * unless the focused element says otherwise (`data-keyboard-focus`), so Tab on a bar button chose another Token. The
 * button the keyboard focused says so while it has the focus; one the mouse clicked does not, so canvas keys go on
 * working after a click. Escape leaves the strip.
 * Its buttons need a `name`, unique in the strip: Foundry puts the focus back on it when the strip is drawn anew.
 */
export function followKeyboardFocus(strip) {
    strip.addEventListener("focusin", event => {
        const button = event.target;
        if (button.matches(":focus-visible"))
            button.dataset.keyboardFocus = "true";
    });
    strip.addEventListener("focusout", event => { delete event.target.dataset.keyboardFocus; });
    strip.addEventListener("keydown", event => { if (event.key === "Escape")
        event.target.blur(); });
}
/** Give the action bar's first Action the focus. False when no bar is shown. */
export function focusActionBar(root = document) {
    const button = root.querySelector("#wildpath-action-bar .bar-action");
    button?.focus();
    return Boolean(button);
}
/** Press the turn order's End Turn, which may ask first. False when this user can't end the turn. */
export function pressEndTurn(root = document) {
    const button = root.querySelector("#wildpath-end-turn");
    button?.click();
    return Boolean(button);
}
