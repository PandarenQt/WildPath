/**
 * On a sheet that saves each edit at once, keep only what was edited of the form's `values`: a box shows what a form, a
 * condition or a lost grant makes of its number for now, so saving the others too would store that over the creature's own.
 */
export function keepEdited(event, form, values) {
  let edited;
  if ( event?.type === "change" ) edited = [event.target.name];
  // Foundry announces a picked portrait as the form's own submit; no button submits these sheets.
  else if ( event && (event.target === form) ) edited = [...form.querySelectorAll("[data-edit]")].map(image => image.dataset.edit);
  else return;
  for ( const name of Object.keys(values) ) if ( !edited.includes(name) ) delete values[name];
}

/** Number boxes that may be blank: AC is then worked out from armor, a shared Bastion gets all its ground, XP is the level's least. */
const MAY_BE_BLANK = ["system.defenses.ac.value", "system.bastion.shared.squares", "system.details.xp"];

/**
 * A number box cleared by hand gets its stored number back instead of saving null, which the rules read as 0. The item
 * sheet's builder and rule rows (`wildpath.*`) read their own blanks.
 */
export function restoreBlankNumbers(form, values) {
  for ( const [name, value] of Object.entries(values) ) {
    if ( (value !== null) || name.startsWith("wildpath.") || MAY_BE_BLANK.includes(name) ) continue;
    delete values[name];
    const box = form.elements.namedItem(name);
    box.value = box.defaultValue;
  }
}
