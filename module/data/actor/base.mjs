import {WILDPATH} from "../../config.mjs";
import {defenseField, resourceField, poolsField} from "../fields.mjs";
import {computeResourceMax, clampResourceValue, remainingFromSpent, spentFromRemaining} from "../../helpers/resources.mjs";
import {PACT_SLOT_POOL, SPELLCASTING_PROGRESSIONS, deriveClassData, spellSlotPoolId} from "../../helpers/spellcasting.mjs";
import {formOverrides} from "../../helpers/transformations.mjs";
import {movementSpeeds, flooredSpeed} from "../../helpers/movement-modes.mjs";
import {abilityScoreAfter} from "../../helpers/rule-elements.mjs";
import {movementTracked} from "../../helpers/combat.mjs";
import {mergeTraining} from "../../helpers/level-up.mjs";
import {bestSenses, brightestLight} from "../../helpers/senses.mjs";
import {carriedWeight, carryingLoad, carryingSizeFactor} from "../../helpers/carrying.mjs";

/** The world's carrying rule (`encumbrance`), "capacity" before settings exist. */
function carryingMode() {
  try {
    return globalThis.game?.settings?.get?.("wildpath", "encumbrance") ?? "capacity";
  } catch {
    return "capacity";
  }
}

/**
 * A pool's name in the reader's language: a system pool's from its id (its stored label is in the language it was made
 * in), another's stored label, localized when it is a lang key.
 */
function poolLabel(id, stored) {
  const i18n = globalThis.game?.i18n;
  if ( !i18n ) return stored;
  const slot = /^spell-slot\.(\d+)$/.exec(id)?.[1];
  if ( slot ) return i18n.format("WILDPATH.SPELLCASTING.SlotPool", {level: slot});
  if ( id === PACT_SLOT_POOL ) return i18n.localize("WILDPATH.SPELLCASTING.PactPool");
  const die = /^hit-die\.(d\d+)$/.exec(id)?.[1];
  if ( die ) return i18n.format("WILDPATH.HITDICE.Pool", {die});
  if ( id === WILDPATH.HEROIC_INSPIRATION.pool ) return i18n.localize("WILDPATH.SHEET.HeroicInspiration");
  return i18n.localize(stored);
}

/** A Modifier's value as a number, `fallback` when it has none. */
function modifierNumber(modifier, fallback) {
  return Number.isFinite(Number(modifier.value)) ? Number(modifier.value) : fallback;
}

/** Action-economy counters: what is spent is stored, what remains is derived from the (modifiable) maximum. */
const COUNTED_RESOURCES = Object.freeze(["action", "bonus", "reaction", "movement"]);

const {SchemaField, NumberField, HTMLField, ArrayField, StringField, BooleanField} = foundry.data.fields;

/**
 * Shared data schema, derived-data preparation, and helper methods used by every Actor
 * sub-type in the WildPath system (character, npc, ...).
 *
 * Ability keys are fixed at the schema level (mirrors dnd5e/crucible): CONFIG.WILDPATH.ABILITIES
 * only controls labels/ordering for existing keys. Adding a wholly new ability requires extending
 * this schema (documented here as a known follow-up rather than solved generically), whereas
 * *resources* (see `pools`) and *modifiers* are fully data-driven and need no schema changes.
 */
export default class WildPathBaseActor extends foundry.abstract.TypeDataModel {

  /** @inheritDoc */
  static defineSchema() {
    const abilitySchema = () => new SchemaField({
      value: new NumberField({required: true, integer: true, initial: 10, min: 0}),
      // Proficient in this ability's saves: the proficiency bonus joins them (combat-statistics.mjs).
      saveProficient: new BooleanField({required: true, initial: false})
    });
    const abilities = {};
    for ( const key of Object.keys(WILDPATH.ABILITIES) ) abilities[key] = abilitySchema();
    // Skill proficiency (2024): 0 none, 1 proficient, 2 expertise (twice the proficiency bonus).
    const skills = Object.fromEntries(Object.keys(WILDPATH.SKILLS).map(key => [key, new SchemaField({
      proficiency: new NumberField({required: true, integer: true, initial: 0, min: 0, max: 2})})]));
    const names = () => new ArrayField(new StringField({required: true, blank: false}));

    return {
      biography: new HTMLField({required: true, blank: true}),
      abilities: new SchemaField(abilities),
      skills: new SchemaField(skills),
      // What it is trained with: armor (light, medium, heavy, shield), weapons (simple, martial, or a weapon), tools,
      // and the weapons whose mastery it uses (2024).
      training: new SchemaField({armor: names(), weapons: names(), tools: names(), masteries: names(), languages: names()}),
      defenses: new SchemaField({
        ac: defenseField({initial: null})
      }),
      resources: new SchemaField({
        health: resourceField({initial: 10, recovery: "none", temporary: true, fortitude: true}),
        action: resourceField({initial: 1, recovery: "turn", counted: true}),
        bonus: resourceField({initial: 1, recovery: "turn", counted: true}),
        reaction: resourceField({initial: 1, recovery: "turn", counted: true}),
        movement: resourceField({initial: 30, recovery: "turn", counted: true})
      }),
      pools: poolsField(),
      // One record per class (multiclassing is the normal case); total level, the original class and
      // spellcasting are derived from these (helpers/spellcasting.mts).
      classes: new ArrayField(new SchemaField({
        id: new StringField({required: true, blank: false}),
        name: new StringField({required: true, blank: true}),
        level: new NumberField({required: true, integer: true, initial: 1, min: 1}),
        // Its Hit Die's faces (d10: 10): one Hit Die of that size per level.
        hitDie: new NumberField({required: false, nullable: true, integer: true, initial: null}),
        original: new BooleanField(),
        subclasses: new ArrayField(new StringField({required: true, blank: false})),
        spellcasting: new SchemaField({
          progression: new StringField({required: true, initial: SPELLCASTING_PROGRESSIONS.NONE,
            choices: Object.values(SPELLCASTING_PROGRESSIONS)}),
          ability: new StringField({required: true, blank: true})
        })
      })),
      // A companion, summon or sidekick lists the creatures that control it. Every Player who owns one of
      // them controls it too, and its Actions may also cost the controller that commands them (companions.md).
      companion: new SchemaField({
        kind: new StringField({required: true, initial: "companion", choices: ["companion", "summon", "sidekick"]}),
        controllers: new ArrayField(new StringField({required: true, blank: false}))
      }),
      // Whether this creature makes death saves at 0 health or dies (dying-and-death.md): `auto` is a character,
      // or a companion or sidekick a Player controls; `deathSaves` and `dies` set it for this creature.
      dyingMode: new StringField({required: true, initial: "auto", choices: ["auto", "deathSaves", "dies"]}),
      // Death saves while at 0 health (2024): three successes stabilize, three failures are death.
      deathSaves: new SchemaField({
        successes: new NumberField({required: true, integer: true, initial: 0, min: 0, max: 3}),
        failures: new NumberField({required: true, integer: true, initial: 0, min: 0, max: 3})
      }),
      status: new SchemaField({
        turnsTaken: new NumberField({required: true, integer: true, initial: 0, min: 0})
      })
    };
  }

  /* -------------------------------------------- */

  /**
   * Counters stored before `spent` existed keep their state: spent = (base + bonus) - remaining. Foundry also
   * migrates partial update data (a sheet submits `value` and `base` together): that is never a stored counter, and
   * _preUpdate translates its `value` against the current maximum, modifiers included.
   */
  static migrateData(source, options) {
    if ( options?.partial ) return super.migrateData(source, options);
    for ( const id of COUNTED_RESOURCES ) {
      const resource = source.resources?.[id];
      if ( !resource || ("spent" in resource) || !("value" in resource) || !("base" in resource) ) continue;
      resource.spent = spentFromRemaining(resource.base + (resource.bonus ?? 0), resource.value);
    }
    return super.migrateData(source, options);
  }

  /* -------------------------------------------- */

  /**
   * Every writer of a counted resource (payment, turn recovery, the sheet) sets its remaining `value`;
   * store it as the matching `spent` against the current maximum, which effects may have changed.
   * @inheritDoc
   */
  async _preUpdate(changes, options, user) {
    if ( (await super._preUpdate(changes, options, user)) === false ) return false;
    const classes = foundry.utils.getProperty(changes, "system.classes");
    if ( Array.isArray(classes) ) {
      const pools = this.#withClassPools(classes, foundry.utils.getProperty(changes, "system.pools") ?? this.parent.toObject(true).system.pools);
      if ( pools ) foundry.utils.setProperty(changes, "system.pools", pools);
    }
    // Hit Points set by hand (the sheet, a Token's bar) start the death saves over as healing does, so none count at its next drop.
    const health = foundry.utils.getProperty(changes, "system.resources.health.value") ?? changes["system.resources.health.value"];
    const saves = foundry.utils.getProperty(changes, "system.deathSaves") ?? Object.keys(changes).find(path => path.startsWith("system.deathSaves"));
    if ( (health > 0) && (this.resources.health?.value === 0) && !saves && (this.deathSaves?.successes || this.deathSaves?.failures) ) {
      foundry.utils.setProperty(changes, "system.deathSaves", {successes: 0, failures: 0});
    }
    // Outside an encounter no turn starts to give anything back: whatever spends a counter or a once-a-turn pool, it stays full.
    const counted = COUNTED_RESOURCES.map(id => ({id, paths: [`system.resources.${id}.spent`, `system.resources.${id}.value`]}))
      .filter(({paths}) => paths.some(path => (foundry.utils.getProperty(changes, path) ?? changes[path]) != null));
    const pools = foundry.utils.getProperty(changes, "system.pools");
    if ( (counted.length || Array.isArray(pools)) && !movementTracked(this.parent) ) {
      for ( const {id, paths: [spent, value]} of counted ) {
        for ( const path of [spent, value] ) delete changes[path];
        foundry.utils.setProperty(changes, spent, 0);
        foundry.utils.setProperty(changes, value, this.resources[id].max);
      }
      // Only raised: a Multiattack's pool, emptied as a turn starts, keeps the attacks it has.
      const full = Array.isArray(pools) ? (this.parent.turnPoolValues?.() ?? {}) : {};
      for ( const pool of Array.isArray(pools) ? pools : [] ) if ( full[pool.id] > pool.value ) pool.value = full[pool.id];
    }
    // A counted resource keeps its stored remaining value and spent count in step: a write of one sets the
    // other; a write of both (a payment) is kept as given.
    for ( const id of COUNTED_RESOURCES ) {
      const valuePath = `system.resources.${id}.value`;
      const spentPath = `system.resources.${id}.spent`;
      const value = foundry.utils.getProperty(changes, valuePath) ?? changes[valuePath];
      const spent = foundry.utils.getProperty(changes, spentPath) ?? changes[spentPath];
      if ( (typeof value === "number") && (typeof spent !== "number") ) {
        foundry.utils.setProperty(changes, spentPath, spentFromRemaining(this.resources[id].max, value));
      } else if ( (typeof spent === "number") && (typeof value !== "number") ) {
        foundry.utils.setProperty(changes, valuePath, remainingFromSpent(this.resources[id].max, spent));
      }
    }
  }

  /** @inheritDoc */
  async _preCreate(data, options, user) {
    if ( (await super._preCreate(data, options, user)) === false ) return false;
    const stored = this.#withClassPools(data.system?.classes ?? [], data.system?.pools ?? []) ?? data.system?.pools ?? [];
    // An Actor created with granting Items (an import) gets their pools at once.
    const granted = this.parent.grantedPoolsMissing?.(stored) ?? [];
    if ( (stored !== data.system?.pools) || granted.length ) this.parent.updateSource({"system.pools": [...stored, ...granted]});
  }

  /* -------------------------------------------- */

  /**
   * A caster gets a pool for every spell level its classes reach, so slots can be spent and recovered, and a
   * creature with classes a pool of Hit Dice per die size; the maxima are derived from the classes. Returns the
   * pools to store, or null when none is missing.
   */
  #withClassPools(classes, pools) {
    const derived = deriveClassData(classes);
    const existing = new Set(pools.map(pool => pool.id));
    const format = (key, data, fallback) => globalThis.game?.i18n?.format?.(key, data) ?? fallback;
    const missing = [
      ...derived.spellcasting.slots.map((count, index) => [spellSlotPoolId(index + 1), count,
        format("WILDPATH.SPELLCASTING.SlotPool", {level: index + 1}, spellSlotPoolId(index + 1))]),
      [PACT_SLOT_POOL, derived.spellcasting.pact.slots, format("WILDPATH.SPELLCASTING.PactPool", {}, "Pact Magic"), "shortRest"],
      ...Object.entries(derived.hitDice).map(([id, count]) => [id, count, format("WILDPATH.HITDICE.Pool", {die: id.split(".").pop()}, id)])
    ].flatMap(([id, count, label, recovery="longRest"]) => ((!count || existing.has(id)) ? []
      : [{id, label, base: 0, bonus: 0, max: count, value: count, recovery}]));
    return missing.length ? [...pools, ...missing] : null;
  }

  /* -------------------------------------------- */
  /*  Data Preparation                             */
  /* -------------------------------------------- */

  /** @inheritDoc */
  prepareBaseData() {
    super.prepareBaseData();
    // `bonus` is a persisted/manual value; `modifierBonus` is a transient, per-cycle property
    // (not part of the schema) recomputed fresh in #applyResourceModifiers every prepare pass.
    for ( const resource of Object.values(this.resources) ) {
      resource.bonus ??= 0;
      resource.modifierBonus = 0;
    }
    for ( const pool of this.pools ) {
      pool.bonus ??= 0;
      pool.modifierBonus = 0;
    }
    // Each pass starts each score from its stored value (`base`, what the sheet edits): a form and rules change it
    // later (#applyAbilityScores), never twice.
    for ( const [key, ability] of Object.entries(this.abilities ?? {}) ) {
      ability.base = this._source?.abilities?.[key]?.value ?? ability.value;
      ability.value = ability.base;
    }
    for ( const key of ["type", "subtype"] ) {
      const own = this._source?.details?.[key];
      if ( own !== undefined ) this.details[key] = own;
    }
    // A transformation replaces the statistics it lists with its form's; everything else stays the creature's.
    const transformation = this.parent?.transformation;
    // Stored as the form was taken: fromUuidSync gives only the index entry of a compendium form that is not cached.
    let statistics = transformation?.policy.statistics;
    if ( transformation && !statistics ) {
      const form = globalThis.fromUuidSync?.(transformation.policy.formRef);
      statistics = form?.toObject ? formOverrides(form.toObject(true).system, transformation.policy.takes) : [];
    }
    for ( const [path, value] of statistics ?? [] ) foundry.utils.setProperty(this, path, structuredClone(value));
    // The type it has before its rules (#applyCreatureType), its own or its form's.
    this.formedType = this.details ? {type: this.details.type, subtype: this.details.subtype} : null;
    // Where rules start: the creature's own score, or its form's.
    for ( const ability of Object.values(this.abilities ?? {}) ) ability.formed = ability.value;
  }

  /* -------------------------------------------- */

  /** @inheritDoc */
  prepareDerivedData() {
    super.prepareDerivedData();
    // What its Items give it (a class's, background's or feature's training and proficiencies), over its own: before
    // anything reads them (untrained armor is read with the scores).
    for ( const item of this.parent?.items ?? [] ) {
      const keys = item?.flags?.wildpath?.training;
      // Gear counts while equipped and, when it needs attunement, attuned.
      if ( (item.system?.active !== false) && (item.system?.attunement !== "required") && Array.isArray(keys) && keys.length ) {
        mergeTraining(this, keys);
      }
    }
    this.#applyCreatureType();
    // First: hit points, saves, AC and every modifier read the scores.
    this.#applyAbilityScores();
    // What it carries, against its Might (helpers/carrying.mjs): its load's rules join its own (actor.mjs grantOwners).
    this.carrying = (this.parent?.type === "character") ? carryingLoad({
      weight: carriedWeight(this.parent?.items, this.currency),
      // Counting as larger (Powerful Build: `carrying.size` +1) doubles it per size.
      might: this.abilities?.might?.value, sizeFactor: carryingSizeFactor(this.parent?.prototypeToken?.width)
        * (2 ** Math.max(Number(this.parent?.getStatistic?.(["carrying.size"])?.totalModifier) || 0, 0))
        // Then its capacity's own factors.
        * this.#productOf(this.#namedModifiers(["carrying.capacity.multiplier"])),
      // What it wears and carries is part of a form with a Might of its own: a bat's would leave it a Speed of 5 feet.
      mode: (this.abilities?.might?.formed === this.abilities?.might?.base) ? carryingMode() : "off", unburdened: (Number(this.parent?.getStatistic?.(["carrying.unburdened"])?.totalModifier) || 0) > 0}) : null;
    // Its Heavy Armor's Strength speed penalty is dropped while this is above 0 (keptItemRules); any creature, load or none.
    this.armorUnhindered = (Number(this.parent?.getStatistic?.(["armor.unhindered"])?.totalModifier) || 0) > 0;
    this.#deriveClasses();
    this.#applyResourceModifiers();
    this.#finalizeResources();
    // Walking Speed is the movement maximum; other Speeds come from grants (GrantMovement). Modifiers on `speed`
    // (Exhaustion) or the mode's own (`speed.fly`: Ray of Frost), then its factors, and a movement cap (Speed 0) reach them.
    const grants = (this.parent?.getGrantedMovement?.() ?? []).map(grant => {
      const mode = grant.mode ?? "walk";
      const bonus = this.parent?.getStatistic?.(["speed", `speed.${mode}`])?.totalModifier ?? 0;
      // A walking grant is walking Speed, so it takes the movement maximum's factor too.
      const own = Number(grant.distance) || 0;
      const speed = (own + bonus) * ((mode === "walk") ? this.#maxFactor("movement") : 1);
      const final = this.#finalSpeed(mode, speed, own);
      const cap = (mode === "walk") ? this.#walkingCap : this.resourceCaps.movement ?? Infinity;
      if ( mode === "walk" ) this.walkingSpeed = Math.max(this.walkingSpeed, Math.min(Math.floor(final), cap));
      return {...grant, distance: Math.min(this.#dashed(Math.max(final, 0)), cap)};
    });
    this.speeds = movementSpeeds(this.resources.movement.max, grants);
    // A faster walking grant (Boots of Striding and Springing) is the movement maximum, so what is left of it, the sheet,
    // the ruler and a stopped move all read the walking Speed the move may spend.
    const movement = this.resources.movement;
    if ( this.speeds.walk > movement.max ) {
      movement.max = this.speeds.walk;
      movement.value = remainingFromSpent(movement.max, movement.spent);
    }
    // Its senses, the best range of each its grants give (GrantSense); its Token's vision follows them.
    const senses = this.parent?.getGrantedSenses?.() ?? [];
    this.senses = bestSenses(senses);
    // Those that notice only some creatures (`of`), and the creatures it is unseen by (Unseen): judged on each (senses.mts).
    this.limitedSenses = senses.filter(({of}) => of).map(({sense, range, of}) => ({sense, range, of}));
    this.unseenBy = this.parent?.getUnseenBy?.() ?? [];
    // The light it sheds, the brightest its grants give (GrantLight: a lit Torch); its Token's light follows it.
    this.light = brightestLight(this.parent?.getGrantedLights?.() ?? []);
  }

  /* -------------------------------------------- */

  /**
   * The creature type its rules make it (`CreatureType`), over its own or its form's, in the prepared `details.type` alone, so
   * whatever reads a type (targets, attacks, damage, immunities) reads this one; what is stored stays. Those it counts as
   * beside it (`mode: "add"`) are `details.types` and `details.subtypes` (creature-facts.mjs), absent for none.
   */
  #applyCreatureType() {
    if ( !this.formedType ) return;
    const changes = this.parent?.getCreatureTypes?.() ?? [];
    const made = changes.filter(change => change.mode !== "add").at(-1);
    this.details.type = made?.creatureType ?? this.formedType.type;
    this.details.subtype = made?.subtype ?? this.formedType.subtype;
    const added = changes.filter(change => change.mode === "add");
    for ( const [key, values] of [["types", added.map(change => change.creatureType)], ["subtypes", added.map(change => change.subtype)]] ) {
      const list = [...new Set(values)].filter(Boolean);
      if ( list.length ) this.details[key] = list;
      else delete this.details[key];
    }
  }

  /** Ability scores after the creature's `AbilityScore` rules (a Belt of Giant Strength), from its own or its form's. */
  #applyAbilityScores() {
    const changes = this.parent?.getAbilityScoreChanges?.() ?? [];
    for ( const [key, ability] of Object.entries(this.abilities ?? {}) ) {
      const own = changes.filter(change => change.ability === key);
      const after = start => own.length ? abilityScoreAfter(start, own) : start;
      // Without its form: a transformed creature keeps its own Hit Points (#applyResourceModifiers).
      if ( key === "fortitude" ) this.ownFortitude = after(ability.base ?? ability.value);
      ability.value = after(ability.formed ?? ability.base ?? ability.value);
    }
  }

  /* -------------------------------------------- */

  /**
   * With class records, the total level is their sum (a character's `details.level` is then derived);
   * `originalClass` and `spellcasting` ({casterLevel, ability, slots}) come from the same records.
   */
  #deriveClasses() {
    const classes = this.classes ?? [];
    const derived = deriveClassData(classes);
    if ( classes.length && this.details && ("level" in this.details) ) this.details.level = derived.level;
    this.originalClass = derived.original;
    // An NPC without a casting class names its spellcasting ability itself.
    this.spellcasting = {...derived.spellcasting, ability: derived.spellcasting.ability ?? (this.details?.spellcastingAbility || null)};
    this.hitDice = derived.hitDice;
  }

  /* -------------------------------------------- */

  /**
   * Collect modifiers targeting each resource's max value from Items/ActiveEffects (via the
   * PF2e-style `Actor#getStatistic` domain lookup) into the transient `modifierBonus` property.
   * Always *assigns* (never accumulates) so this stays idempotent across repeated prepare passes
   * - Foundry does not guarantee `prepareDerivedData()` runs only once per update, and `+=` onto
   * a field here would silently inflate `max` the more times preparation happens to run.
   */
  #applyResourceModifiers() {
    for ( const id of Object.keys(this.resources) ) {
      this.resources[id].modifierBonus = this.parent.getStatistic?.(`resources.${id}.max`)?.totalModifier ?? 0;
    }
    // 2024: Hit Points count the current Fortitude modifier at every level, not the one each level was gained with; never a form's.
    const counted = this.resources.health?.perLevelFortitude;
    const level = Number(this.details?.level) || 0;
    if ( Number.isInteger(counted) && level ) {
      const fortitude = Math.floor(((Number(this.ownFortitude) || 10) - 10) / 2);
      this.resources.health.modifierBonus += (fortitude - counted) * level;
    }
    // Spell slot pools also hold what the class progression gives at the current caster level, and every
    // pool what its grants give (`GrantResource`).
    const granted = new Map([...this.spellcasting.slots.map((count, index) => [spellSlotPoolId(index + 1), count]),
      [PACT_SLOT_POOL, this.spellcasting.pact?.slots ?? 0], ...Object.entries(this.hitDice ?? {})]);
    // What else a granted pool pays, and for which Actions (a limited extra Action: Haste's), from its first grant saying so.
    const pays = new Map();
    for ( const grant of this.parent.getGrantedResources?.() ?? [] ) {
      granted.set(grant.id, (granted.get(grant.id) ?? 0) + grant.maximum);
      if ( grant.pays && !pays.has(grant.id) ) pays.set(grant.id, grant);
    }
    for ( const pool of this.pools ) {
      pool.modifierBonus = (this.parent.getStatistic?.(`pools.${pool.id}.max`)?.totalModifier ?? 0)
        + (granted.get(pool.id) ?? 0);
      // Transient, like modifierBonus: recomputed every pass, never stored.
      delete pool.pays;
      delete pool.actions;
      const grant = pays.get(pool.id);
      if ( grant ) Object.assign(pool, {pays: grant.pays, ...(grant.actions ? {actions: grant.actions} : {})});
    }
  }

  /* -------------------------------------------- */

  /** What walking Speed is capped at: every Speed's cap (`movement`), or its own (`walk`: a flying broom's rider doesn't walk). */
  get #walkingCap() {
    return Math.min(this.resourceCaps.movement ?? Infinity, this.resourceCaps.walk ?? Infinity);
  }

  /**
   * Compute final max values and clamp current values within [0, max] for every resource pool,
   * built-in and custom alike. Delegates the actual math to the pure, unit-tested helpers in
   * helpers/resources.mjs so the same idempotent computation is verifiable outside Foundry.
   */
  #finalizeResources() {
    this.resourceCaps = this.parent?.getResourceCaps?.() ?? {};
    // One read finds whether any maximum has a factor; each is then read alone, as typed Modifiers stack within one read.
    const factored = this.#namedModifiers(Object.keys(this.resources)
      .flatMap(id => [`resources.${id}.max.multiplier`, `resources.${id}.max.total.multiplier`])).length > 0;
    // A form whose Hit Points are its creature's (`hitPoints: "form"`, a possession) has its stored maximum.
    // shortcut: the creature's own Modifiers and factors on its health maximum (Aid cast on the possessed body) don't
    // reach the form's; add them on top if a possession needs it.
    const formMax = this.parent?.transformation?.policy?.hitPoints?.max;
    for ( const [id, resource] of Object.entries(this.resources) ) {
      // A maximum's factors (`resources.<id>.max.multiplier`: a Simulacrum's halved Hit Points) scale what the creature's
      // data and Items give it; its effects' Modifiers (Aid, Harm, Life Drain) then change it by their full amount.
      // shortcut: an Item's transferred effect counts as an effect, not as the creature's own; split by rule if one needs it.
      const scale = factored ? this.#maxFactor(id) : 1;
      const later = (scale === 1) ? 0 : this.#effectsTotal(`resources.${id}.max`);
      const own = ((id === "health") && Number.isFinite(formMax)) ? Math.max(formMax, 0)
        : Math.max((computeResourceMax(resource, resource.modifierBonus - later) * scale) + later, 0);
      // A factor on the finished maximum, its effects' changes included (2014 Exhaustion's halved Hit Points).
      const max = own * (factored ? this.#productOf(this.#namedModifiers([`resources.${id}.max.total.multiplier`])) : 1);
      // Walking Speed (the movement maximum) times its Speed's factors (Haste, Slow), after its bonuses.
      const speed = (id === "movement") ? this.#finalSpeed("walk", max, computeResourceMax(resource, 0)) : null;
      // Its Speed itself, without the extra movement of a Dash (standing up costs half of it).
      const cap = (speed !== null) ? this.#walkingCap : this.resourceCaps[id] ?? Infinity;
      if ( speed !== null ) this.walkingSpeed = Math.min(Math.floor(speed), cap);
      const final = (speed !== null) ? this.#dashed(speed) : Math.floor(max);
      resource.max = Math.min(final, cap);
      resource.value = COUNTED_RESOURCES.includes(id) ? remainingFromSpent(resource.max, resource.spent)
        : clampResourceValue(resource.value, resource.max);
    }
    const hiddenNames = this.parent?.hiddenPoolNames?.();
    for ( const pool of this.pools ) {
      pool.label = hiddenNames?.get(pool.id) ?? poolLabel(pool.id, pool.label);
      // One that pays an Action, Bonus Action or Reaction is capped as those are: an Incapacitated Marilith has no extra Reaction.
      // What a turn's start refills it to: the cap may end within that turn.
      pool.uncapped = computeResourceMax(pool, pool.modifierBonus);
      pool.max = Math.min(pool.uncapped,
        ...(pool.pays ?? []).map(id => this.resourceCaps[(id === "bonus-action") ? "bonus" : id] ?? Infinity));
      pool.value = clampResourceValue(pool.value, pool.max);
    }
  }

  /**
   * A Speed times its factors: the product of the Modifiers on `speed.multiplier` (every Speed) and `speed.<mode>.multiplier`
   * (Haste 2, Slow 0.5; two halvings quarter it), held to its floors (`speed.minimum`, `speed.<mode>.minimum`; flooredSpeed)
   * against its `own` Speed, before its Dashes. A movement cap (Speed 0) still holds it after.
   */
  #finalSpeed(mode, speed, own) {
    const factor = this.#productOf(this.#namedModifiers(["speed.multiplier", `speed.${mode}.multiplier`]));
    const floors = this.#namedModifiers(["speed.minimum", `speed.${mode}.minimum`]).map(modifier => modifierNumber(modifier, 0));
    return flooredSpeed(speed * factor, own, floors);
  }

  /**
   * The movement a Speed after its factors gives, in whole feet: the Speed once more for each Dash this turn (`speed.dash`,
   * common-actions.mts), and the feet each adds as they are (`speed.dash.feet`); a Speed of 0 stays.
   */
  #dashed(speed) {
    const total = domain => this.#namedModifiers([domain]).reduce((sum, modifier) => sum + modifierNumber(modifier, 0), 0);
    const dashes = Math.max(total("speed.dash"), 0);
    const movement = Math.floor(speed * (1 + dashes));
    const feet = (movement > 0) ? total("speed.dash.feet") : 0;
    return feet ? Math.max(Math.floor(movement + (feet * dashes)), 0) : movement;
  }

  /** A resource maximum's factor: the product of its `resources.<id>.max.multiplier` Modifiers, 1 with none. */
  #maxFactor(id) {
    return this.#productOf(this.#namedModifiers([`resources.${id}.max.multiplier`]));
  }

  /** What the creature's ActiveEffects add to `domain` (a rule's source names its document's type, a plain Modifier's its UUID). */
  #effectsTotal(domain) {
    return (this.parent?.getStatistic?.(domain)?.applied ?? [])
      .filter(({source}) => ((typeof source === "string") ? source.split(".").includes("ActiveEffect") : (source?.parent?.type === "effect")))
      .reduce((sum, modifier) => sum + modifier.value, 0);
  }

  /** The applied Modifiers naming one of `domains`: a wildcard (`all`) bonus is no factor. */
  #namedModifiers(domains) {
    return (this.parent?.getStatistic?.(domains)?.applied ?? [])
      .filter(modifier => [...(modifier.domains ?? [])].some(domain => domains.includes(domain)));
  }

  /** Factor Modifiers multiplied together, 1 with none. */
  #productOf(modifiers) {
    return modifiers.reduce((product, modifier) => product * modifierNumber(modifier, 1), 1);
  }

  /* -------------------------------------------- */
  /*  Helpers                                      */
  /* -------------------------------------------- */

  /**
   * Retrieve a resource pool (built-in or custom) by id.
   * @param {string} id
   * @returns {{base: number, bonus: number, max: number, value: number, recovery: string}|null}
   */
  getResource(id) {
    if ( id in this.resources ) return this.resources[id];
    return this.pools.find(p => p.id === id) ?? null;
  }
}
