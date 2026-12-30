import {ABOARD_ROLES} from "../data/actor/vehicle.mjs";
import {isObject} from "../helpers/crafting.mjs";
import {receiveItem} from "./hand-over.mjs";
import {keepEdited, KeepsTyping, restoreBlankNumbers} from "./sheet-form.mjs";

const {HandlebarsApplicationMixin} = foundry.applications.api;
const {ActorSheetV2} = foundry.applications.sheets;

/** What the sheet types as comma-separated lists. */
const LISTS = ["damage", "conditions"];

/**
 * A vehicle's sheet (vehicles-and-mythic.md): its numbers, who is aboard and in what role, its Actions and its cargo. An Actor
 * dropped on it comes aboard as crew, an Item is loaded. Its Actions are used by a creature aboard (the authority picks one the user owns whose role
 * the Action requires), at that creature's cost.
 */
export default class WildPathVehicleSheet extends KeepsTyping(HandlebarsApplicationMixin(ActorSheetV2)) {

  /** @override */
  static DEFAULT_OPTIONS = {
    classes: ["wildpath", "sheet", "actor", "vehicle", "themed", "theme-light"],
    position: {width: 620, height: 640},
    window: {resizable: true},
    form: {submitOnChange: true},
    actions: {
      useItem: WildPathVehicleSheet.#onUseItem,
      openItem: WildPathVehicleSheet.#onOpenItem,
      deleteItem: WildPathVehicleSheet.#onDeleteItem,
      leave: WildPathVehicleSheet.#onLeave
    }
  };

  /** @override */
  static PARTS = {sheet: {template: "systems/wildpath/templates/actor/vehicle-sheet.hbs", scrollable: [""]}};

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    // Limited ownership shows who it is, never its numbers.
    context.limited = this.actor.limited;
    if ( context.limited ) return context;
    const system = this.actor.system;
    context.system = system;
    context.immunities = Object.fromEntries(LISTS.map(key => [key, system.immunities[key].join(", ")]));
    context.roles = Object.fromEntries(ABOARD_ROLES.map(role => [role, `WILDPATH.VEHICLE.Role.${role}`]));
    context.aboard = system.aboard.map((entry, index) => ({index, role: entry.role,
      name: fromUuidSync(entry.actorUuid, {strict: false})?.name ?? game.i18n.localize("WILDPATH.VEHICLE.Missing")}));
    const items = [...this.actor.items].sort((a, b) => (a.sort || 0) - (b.sort || 0));
    const stowed = item => isObject(item) && (item.system.active === false);
    const row = item => ({id: item.id, name: item.name, img: item.img, granted: !!item.flags?.wildpath?.grantedBy});
    // A stowed wand's spells are no Actions of the vehicle's.
    context.actions = items.filter(item => (item.type === "action") && !stowed(item)
      && !stowed(this.actor.items.get(item.flags?.wildpath?.grantedBy) ?? {})).map(row);
    context.cargo = items.filter(item => (item.type !== "action") || stowed(item))
      .map(item => ({...row(item), quantity: item.system.quantity ?? null}));
    return context;
  }

  /** Foundry disables every control of a sheet it can't edit; an Action can still be opened and read. */
  _toggleDisabled(disabled) {
    super._toggleDisabled(disabled);
    for ( const control of this.element.querySelectorAll('[data-action="openItem"]') ) control.disabled = false;
  }

  /** A role is changed in place; V14 drops ArrayField element paths from the form, so the whole list is written. */
  async _onRender(context, options) {
    await super._onRender(context, options);
    for ( const select of this.element.querySelectorAll("select[data-aboard-index]") ) {
      select.addEventListener("change", event => {
        event.stopPropagation();
        const aboard = this.actor.toObject(true).system.aboard;
        const entry = aboard[Number(select.dataset.aboardIndex)];
        if ( entry ) void this.actor.update({"system.aboard": aboard.with(Number(select.dataset.aboardIndex), {...entry, role: select.value})});
      });
    }
  }

  /** @override Only the edited field is saved. Immunities are typed as comma-separated lists. */
  _processFormData(event, form, formData) {
    keepEdited(event, form, formData.object);
    restoreBlankNumbers(form, formData.object);
    const data = super._processFormData(event, form, formData);
    for ( const key of LISTS ) {
      const value = data.system?.immunities?.[key];
      if ( typeof value === "string" ) data.system.immunities[key] = value.split(",").map(entry => entry.trim().toLowerCase()).filter(Boolean);
    }
    return data;
  }

  /** @override A creature dropped on the vehicle comes aboard as crew (its role can be changed). */
  async _onDropActor(event, actor) {
    if ( !this.isEditable || (actor.uuid === this.actor.uuid) ) return null;
    const aboard = this.actor.toObject(true).system.aboard;
    if ( aboard.some(entry => entry.actorUuid === actor.uuid) ) return null;
    await this.actor.update({"system.aboard": [...aboard, {actorUuid: actor.uuid, role: "crew"}]});
    return actor;
  }

  /** Only its owner unloads it: dragged by an observer, its cargo would arrive as a second one. */
  _canDragStart() {
    return this.actor.isOwner;
  }

  /** @override An object from another sheet is loaded, not copied. */
  async _onDropItem(event, item) {
    return (await receiveItem(this.actor, item, dropped => super._onDropItem(event, dropped))).created;
  }

  /** @this {WildPathVehicleSheet} */
  static async #onUseItem(event, target) {
    await this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId)?.use({aim: true});
  }

  /** @this {WildPathVehicleSheet} */
  static async #onOpenItem(event, target) {
    this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId)?.sheet?.render(true);
  }

  /** @this {WildPathVehicleSheet} */
  static async #onDeleteItem(event, target) {
    await this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId)?.deleteDialog({classes: ["wildpath", "themed", "theme-light"]});
  }

  /** @this {WildPathVehicleSheet} A creature leaves the vehicle. */
  static async #onLeave(event, target) {
    const index = Number(target.closest("[data-aboard-index]")?.dataset.aboardIndex);
    const aboard = this.actor.toObject(true).system.aboard;
    if ( aboard[index] ) await this.actor.update({"system.aboard": aboard.toSpliced(index, 1)});
  }
}
