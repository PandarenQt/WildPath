/** What the GM tools among the Token controls share. */

export const localize = key => globalThis.game?.i18n?.localize?.(key) ?? key;
export const format = (key, data) => globalThis.game?.i18n?.format?.(key, data) ?? key;

/** A DialogV2's `render`: opening a folded section moves the grown dialog up, so its button stays on the screen (setPosition keeps a window inside it). */
export const keepOnScreen = (_event, dialog) =>
  dialog.element.addEventListener("toggle", () => dialog.setPosition({top: dialog.position.top}), true);

/** Adds a GM's button `name` last among the Token controls, which `run`s when pressed: called at `init`, in the order they stand. `when`: only while it holds. */
export function gmTool({name, title, icon, run, when=() => true}) {
  globalThis.Hooks?.on?.("getSceneControlButtons", controls => {
    const tools = controls?.tokens?.tools;
    if ( !tools || !globalThis.game?.user?.isGM || !when() ) return;
    tools[name] = {name, title, icon, button: true, order: Object.keys(tools).length + 1, onChange: () => void run()};
  });
}
