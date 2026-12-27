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
