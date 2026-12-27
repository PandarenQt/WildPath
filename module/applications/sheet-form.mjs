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

/** What each box last announced as changed: its form has saved or refused that, so it is no longer being typed. */
const announced = new WeakMap();

/** A sheet that keeps what is being typed when it redraws: any change to its document replaces every box. */
export const KeepsTyping = Base => class extends Base {

  /** @override */
  _attachFrameListeners() {
    super._attachFrameListeners();
    // Captured, as some boxes stop their change from reaching the form (a gear row's quantity).
    this.element.addEventListener("change", ({target}) => announced.set(target, target.value), {capture: true});
  }

  /** @override */
  _preSyncPartState(partId, newElement, priorElement, state) {
    super._preSyncPartState(partId, newElement, priorElement, state);
    // An open rich text editor closes with its part, and Foundry ignores a form's change while it renders: store its text.
    for ( const editor of priorElement.querySelectorAll("prose-mirror[open]") ) {
      const edited = editor.isDirty() || editor.querySelector(":scope > .source-editor");
      if ( edited && (editor.value !== foundry.utils.getProperty(this.document.toObject(), editor.name)) ) {
        void this.document.update({[editor.name]: editor.value});
      }
    }
    const typing = box => ![box.defaultValue, announced.get(box)].includes(box.value);
    const prior = priorElement.querySelector("input:focus, textarea:focus");
    if ( !prior ) return;
    prior.onblur = null;
    const box = state.focus ? newElement.querySelector(state.focus) : null;
    if ( !box?.matches("input, textarea") || !typing(prior) ) return;
    box.value = prior.value;
    // Closed, it could not take the focus back.
    const details = box.closest("details");
    if ( details ) details.open = true;
    // A browser announces only what was typed since the focus: leaving the box saves what was typed before the redraw too.
    box.onblur = () => {
      if ( typing(box) ) box.dispatchEvent(new Event("change", {bubbles: true}));
    };
  }
};
