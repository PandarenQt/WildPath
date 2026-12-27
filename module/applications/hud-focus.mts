/**
 * The keyboard on a HUD strip (the action bar, the turn order), which has no form. Foundry reads keys as the canvas's
 * unless the focused element says otherwise (`data-keyboard-focus`), so Tab on a bar button chose another Token. The
 * button the keyboard focused says so while it has the focus; one the mouse clicked does not, so canvas keys go on
 * working after a click: a click gives the focus up at once, or a redraw would give it back as if the keyboard had.
 * Escape leaves the strip, and does nothing else (Foundry's own closes every open window).
 * Its buttons need a `name`, unique in the strip: Foundry puts the focus back on it when the strip is drawn anew.
 */
export function followKeyboardFocus(strip: HTMLElement) {
  strip.addEventListener("focusin", event => {
    const button = event.target as HTMLElement;
    if ( button.matches(":focus-visible") ) button.dataset.keyboardFocus = "true";
  });
  strip.addEventListener("focusout", event => { delete (event.target as HTMLElement).dataset.keyboardFocus; });
  // A click made with Enter or Space has no detail.
  strip.addEventListener("click", event => { if ( event.detail ) (event.target as HTMLElement).closest<HTMLElement>("button, summary")?.blur(); });
  strip.addEventListener("keydown", event => {
    const button = event.target as HTMLElement;
    if ( (event.key !== "Escape") || !button.dataset.keyboardFocus ) return;
    event.preventDefault();
    event.stopPropagation();
    button.blur();
  });
}

/** Give the action bar's first Action in an open group the focus, or its first group's name when all are folded. False when no bar is shown. */
export function focusActionBar(root: ParentNode = document) {
  const button = root.querySelector<HTMLElement>("#wildpath-action-bar [open] .bar-action")
    ?? root.querySelector<HTMLElement>("#wildpath-action-bar summary");
  button?.focus();
  return Boolean(button);
}

/** Press the turn order's End Turn, which may ask first. False when this user can't end the turn. */
export function pressEndTurn(root: ParentNode = document) {
  const button = root.querySelector<HTMLElement>("#wildpath-end-turn");
  button?.click();
  return Boolean(button);
}
