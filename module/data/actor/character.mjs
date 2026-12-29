import WildPathBaseActor from "./base.mjs";
import {WILDPATH} from "../../config.mjs";

const {StringField, NumberField} = foundry.data.fields;

/**
 * Data model for player-controlled "character" Actors.
 */
export default class WildPathCharacter extends WildPathBaseActor {

  /** @inheritDoc */
  static defineSchema() {
    const coin = () => new NumberField({required: false, integer: true, initial: 0, min: 0});
    return {
      ...super.defineSchema(),
      // Its Bastion (applications/bastions.mjs): its name, its Bastion Defenders, and its map's squares, each a facility's.
      bastion: new foundry.data.fields.SchemaField({
        name: new StringField({required: true, blank: true, initial: ""}),
        defenders: new NumberField({required: true, integer: true, initial: 0, min: 0}),
        map: new foundry.data.fields.SchemaField({cells: new foundry.data.fields.ArrayField(new foundry.data.fields.SchemaField({
          x: new NumberField({required: true, integer: true, min: 0}), y: new NumberField({required: true, integer: true, min: 0}),
          facilityId: new StringField({required: true, blank: false})}))}),
        // A shared Bastion (docs/architecture/shared-bastions.md): the id its members carry ("" is a Bastion of its own),
        // the squares this character pools (null: all its ground), and whether it takes other members' defender losses
        // (`cover`, owner's question 9). Its map's squares are then the shared grid's.
        shared: new foundry.data.fields.SchemaField({id: new StringField({required: true, blank: true, initial: ""}),
          squares: new NumberField({required: true, integer: true, min: 0, nullable: true, initial: null}),
          cover: new foundry.data.fields.BooleanField({required: true, initial: false})})
      }),
      // Its coins (helpers/crafting.mjs spends them).
      currency: new foundry.data.fields.SchemaField({pp: coin(), gp: coin(), ep: coin(), sp: coin(), cp: coin()}),
      details: new foundry.data.fields.SchemaField({
        ancestry: new StringField({required: true, blank: true}),
        background: new StringField({required: true, blank: true}),
        level: new NumberField({required: true, integer: true, initial: 1, min: 1}),
        // Its experience points (the `advancement` setting at XP; helpers/encounters.mjs).
        xp: new NumberField({required: false, integer: true, initial: 0, min: 0}),
        // Its creature type: every 2024 player species is a Humanoid.
        type: new StringField({required: false, blank: true, initial: "humanoid"}),
        // Its alignment (creature-facts.mjs ALIGNMENTS), empty until someone fills it in.
        alignment: new StringField({required: false, blank: true, initial: ""})
      })
    };
  }

  /**
   * A character keeps its Heroic Inspiration points in a pool of up to 4 (G8, BG3). The checkbox it replaced counts
   * as one point.
   */
  static migrateData(source, options) {
    const {pool: id, max} = WILDPATH.HEROIC_INSPIRATION;
    // A new character (not a partial update) gets the pool from the start.
    if ( !options?.partial ) source.pools ??= [];
    if ( Array.isArray(source.pools) && !source.pools.some(pool => pool?.id === id) ) {
      const label = globalThis.game?.i18n?.localize?.("WILDPATH.SHEET.HeroicInspiration");
      source.pools.push({id, label: (label && (label !== "WILDPATH.SHEET.HeroicInspiration")) ? label : "Heroic Inspiration",
        base: max, bonus: 0, max, value: source.heroicInspiration === true ? 1 : 0, recovery: "none"});
    }
    delete source.heroicInspiration;
    return super.migrateData(source, options);
  }
}
