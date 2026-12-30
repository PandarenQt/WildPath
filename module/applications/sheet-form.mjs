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

/** Foundry's own rich text editors, multi-selects and document lists hold an icon button, a select or a text box with no name: it takes its element's. */
export function nameInnerControls(element) {
  for ( const control of element.querySelectorAll("prose-mirror[aria-label] > button.toggle, multi-select[aria-label] > select, document-tags[aria-label] input") ) {
    control.setAttribute("aria-label", control.parentElement.closest("[aria-label]").getAttribute("aria-label"));
  }
}

/** What each box last announced as changed: its form has saved or refused that, so it is no longer being typed. */
const announced = new WeakMap();

/** The writer's own text, to read and copy, when someone else stored another in its place meanwhile. */
function showUnsaved(name, text) {
  const title = game.i18n.format("WILDPATH.SHEET.UnsavedTitle", {name});
  // Focused rather than the button, which the writer's next space or Enter would press.
  void foundry.applications.api.DialogV2.prompt({classes: ["wildpath", "themed", "theme-light"], window: {title}, position: {width: 520},
    content: `<p>${game.i18n.localize("WILDPATH.SHEET.UnsavedText")}</p><div class="unsaved-text" tabindex="0" autofocus>${text}</div>`,
    ok: {label: "WILDPATH.SHEET.UnsavedClose"}, rejectClose: false});
}

/** A sheet that keeps what is being typed when it redraws: any change to its document replaces every box. */
export const KeepsTyping = Base => class extends Base {

  /** @override */
  _attachFrameListeners() {
    super._attachFrameListeners();
    // Captured, as some boxes stop their change from reaching the form (a gear row's quantity).
    // A form ignores a change while its sheet renders; a box with no name is saved by its own handler, which does not.
    this.element.addEventListener("change", ({target}) => {
      if ( this.rendered || !target.name ) announced.set(target, target.value);
    }, {capture: true});
  }

  /** @override */
  _preSyncPartState(partId, newElement, priorElement, state) {
    super._preSyncPartState(partId, newElement, priorElement, state);
    // An open rich text editor closes with its part, and Foundry ignores a form's change while it renders: store its text.
    for ( const editor of priorElement.querySelectorAll("prose-mirror[open]") ) {
      const edited = editor.isDirty() || editor.querySelector(":scope > .source-editor");
      // As a browser reads it from the template: a line break is always "\n".
      const stored = (foundry.utils.getProperty(this.document.toObject(), editor.name) ?? "").replace(/\r\n?/g, "\n");
      if ( !edited || (editor.value === stored) ) continue;
      // Foundry has no public name for the text an open editor started from.
      if ( editor._value === stored ) void this.document.update({[editor.name]: editor.value});
      else showUnsaved(this.document.name, editor.value);
    }
    // A tick box's value is always "on" and never typed: written to the next one, its form would save "on", read as unticked.
    const typing = box => !["checkbox", "radio"].includes(box.type) && ![box.defaultValue, announced.get(box)].includes(box.value);
    const prior = priorElement.querySelector("input:focus, textarea:focus, button:focus-visible");
    if ( !prior ) return;
    if ( prior.tagName === "BUTTON" ) {
      // Foundry finds it again by an id or a name; one with neither is known by what it does, unless others do the same.
      // Only the keyboard's: one clicked would be pressed again by the next space.
      const same = `button${[...prior.attributes].filter(({name}) => /^data-(?!tooltip)/.test(name)).map(({name, value}) => `[${name}="${CSS.escape(value)}"]`).join("")}`;
      const alike = newElement.querySelectorAll(same).length;
      if ( !state.focus && (alike === 1) ) state.focus = same;
      // The last row's own Remove went with it: on to the button that adds one.
      else if ( !state.focus && !alike && prior.dataset?.section ) state.focus = `button[data-action="builderAdd"][data-section="${CSS.escape(prior.dataset.section)}"]`;
      return;
    }
    prior.onblur = null;
    const box = state.focus ? newElement.querySelector(state.focus) : null;
    if ( !box?.matches("input, textarea") || !typing(prior) ) return;
    box.value = prior.value;
    // A number box has no caret to read.
    if ( prior.selectionStart !== null ) box.setSelectionRange(prior.selectionStart, prior.selectionEnd, prior.selectionDirection);
    // Closed, it could not take the focus back.
    const details = box.closest("details");
    if ( details ) details.open = true;
    // A browser announces only what was typed since the focus: leaving the box saves what was typed before the redraw too.
    box.onblur = () => {
      if ( typing(box) ) box.dispatchEvent(new Event("change", {bubbles: true}));
    };
  }
};
