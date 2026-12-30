/**
 * Use an Action Item by its UUID, as its sheet's Use button does: what a hotbar macro runs. Its user is told when it is gone.
 * @param {string} uuid
 * @returns {Promise<boolean>}
 */
export async function useItem(uuid) {
  const item = await fromUuid(uuid);
  if ( typeof item?.use === "function" ) return item.use({aim: true});
  ui.notifications.warn(game.i18n.localize("WILDPATH.ITEM.MacroGone"));
  return false;
}

/** The drag data type of an Action another Item gave its creature (a class's Second Wind): only the hotbar takes it. */
export const HOTBAR_DRAG = "WildPathHotbarAction";

/**
 * Foundry's hotbar opens the sheet of an Item dropped on it. A creature's Action becomes a macro that uses it instead;
 * everything else is left to Foundry (an Action in no creature's hands has no one to use it). The hook reads its answer at
 * once, so the macro is made after it.
 */
export function onHotbarDrop(_hotbar, data, slot) {
  if ( !["Item", HOTBAR_DRAG].includes(data?.type) ) return;
  const item = fromUuidSync(data.uuid ?? "", {strict: false});
  if ( (item?.type !== "action") || !item.actor ) return;
  void assignItemMacro(item, slot);
  return false;
}

/** A macro of this user's for `item` already made is used again, not made twice. */
async function assignItemMacro(item, slot) {
  const command = `await game.wildpath.useItem("${item.uuid}");`;
  const macro = game.macros.find(entry => (entry.command === command) && entry.isAuthor)
    ?? await Macro.implementation.create({name: item.name, type: "script", img: item.img, command});
  if ( macro ) await game.user.assignHotbarMacro(macro, slot);
}
