import WildPathBaseItem from "./base.mjs";
import {SPELL_SWAPS, SPELLCASTING_PROGRESSIONS} from "../../helpers/spellcasting.mjs";

const {ArrayField, BooleanField, NumberField, ObjectField, SchemaField, StringField} = foundry.data.fields;

/**
 * What an Item gives by level (G8, classes-and-spellcasting.md): entries `{level, type, ...}` of the advancement types
 * the level-up dialog applies (features granted, a choice of features, skills and training, an ability increase or
 * feat, a subclass). Plain data: the level-up dialog reads it.
 */
const advancementField = () => new ArrayField(new ObjectField({required: true, initial: () => ({})}));
const identifierField = () => new StringField({required: true, blank: true, initial: ""});
const levelTable = () => new ArrayField(new NumberField({required: true, integer: true, min: 0}));
const spellcastingField = () => new SchemaField({
  progression: new StringField({required: true, initial: SPELLCASTING_PROGRESSIONS.NONE, choices: Object.values(SPELLCASTING_PROGRESSIONS)}),
  ability: new StringField({required: true, blank: true, initial: ""}),
  // How many spells it prepares at each level of its class (2024 class tables; index 0 is level 1).
  prepared: levelTable(),
  // How many cantrips it knows at each level, and how many spells its spellbook holds (a class without one: empty).
  cantrips: levelTable(),
  spellbook: levelTable(),
  // When one of its cantrips, or prepared spells, may be replaced (SPELL_SWAPS; "": never).
  swaps: new SchemaField(Object.fromEntries(Object.entries(SPELL_SWAPS).map(([kind, choices]) =>
    [kind, new StringField({required: true, blank: true, initial: "", choices: ["", ...choices]})])))
});

/** A class (2024): its levels on this creature, its Hit Die, its spellcasting, and what each level gives. */
export class WildPathClass extends WildPathBaseItem {
  /** @inheritDoc */
  static defineSchema() {
    return {
      ...super.defineSchema(),
      identifier: identifierField(),
      levels: new NumberField({required: true, integer: true, initial: 1, min: 1, max: 20}),
      hitDie: new NumberField({required: true, integer: true, initial: 8, choices: [6, 8, 10, 12]}),
      // The class it started with (its level-1 class), whose proficiencies and spellcasting ability come first.
      original: new BooleanField({required: true, initial: false}),
      // Its primary abilities: multiclassing into or out of it wants 13 in all of them (`all`) or in one (a warning).
      primaryAbility: new SchemaField({
        abilities: new ArrayField(new StringField({required: true, blank: false})),
        all: new BooleanField({required: true, initial: true})
      }),
      spellcasting: spellcastingField(),
      advancement: advancementField()
    };
  }
}

/**
 * A subclass of one class (`classIdentifier`), and what each of that class's levels gives through it. One that several
 * classes may take names them in `classIdentifiers`; on a creature `classIdentifier` is the one it was taken with
 * (`subclassFollowing`). A third caster's spellcasting is its subclass's (Eldritch Knight, Arcane Trickster); for any other it stays "none".
 */
export class WildPathSubclass extends WildPathBaseItem {
  /** @inheritDoc */
  static defineSchema() {
    return {...super.defineSchema(), identifier: identifierField(), classIdentifier: identifierField(),
      classIdentifiers: new ArrayField(new StringField({required: true, blank: false})), advancement: advancementField(),
      spellcasting: spellcastingField()};
  }
}

/** A species (2024): its size and what it gives at level 1. */
export class WildPathSpecies extends WildPathBaseItem {
  /** @inheritDoc */
  static defineSchema() {
    return {...super.defineSchema(), identifier: identifierField(),
      size: new StringField({required: true, initial: "medium", choices: ["tiny", "small", "medium", "large", "huge", "gargantuan"]}),
      advancement: advancementField()};
  }
}

/** A background (2024): its ability increases, skills and training, and origin feat. */
export class WildPathBackground extends WildPathBaseItem {
  /** @inheritDoc */
  static defineSchema() {
    return {...super.defineSchema(), identifier: identifierField(), advancement: advancementField()};
  }
}
