import {recipeProblem} from "../helpers/recipes.mjs";

const {SchemaField, NumberField, StringField, ArrayField, SetField, BooleanField, HTMLField, ObjectField, AnyField} = foundry.data.fields;

/**
 * Build the schema for a single resource pool (health, action, bonus action, reaction, etc).
 * `base` and `bonus` are persisted/manual additive inputs; item/effect modifiers are computed
 * into a transient `modifierBonus` during Actor data preparation. `max` and `value` are
 * derived/clamped outputs (`max = base + bonus + modifierBonus`, `value` clamped to [0, max]).
 * @param {object} [options]
 * @param {number} [options.initial=0]        Initial base value.
 * @param {string} [options.recovery="none"]  Default recovery cadence for this pool.
 * @returns {SchemaField}
 */
export function resourceField({initial=0, recovery="none", counted=false, temporary=false, fortitude=false, threshold=false}={}) {
  return new SchemaField({
    base: new NumberField({required: true, integer: true, initial}),
    bonus: new NumberField({required: true, integer: true, initial: 0}),
    max: new NumberField({required: true, integer: true, initial, min: 0}),
    value: new NumberField({required: true, integer: true, initial, min: 0}),
    // A counted resource (Action, Bonus Action, Reaction, movement) stores what was spent; its remaining
    // `value` is derived as max - spent, so an effect that raises the available count is usable at once, and
    // movement spent in one mode counts against every other (movement-modes.mts).
    ...(counted ? {spent: new NumberField({required: true, integer: true, initial: 0, min: 0})} : {}),
    // Temporary Hit Points (2024): lost before `value`, never healed, and gone after a Long Rest.
    ...(temporary ? {temp: new NumberField({required: true, integer: true, initial: 0, min: 0})} : {}),
    // Hit Points built level by level: the Fortitude modifier its `base` counts for each level. The maximum then counts
    // the current one instead (2024: a later increase, or an Amulet of Health, counts for every level); null when the
    // base was not built by level-up.
    ...(fortitude ? {perLevelFortitude: new NumberField({required: false, nullable: true, integer: true, initial: null})} : {}),
    // A vehicle's or object's Damage Threshold (DMG 2024): its damage adjustment profile ignores less damage from one source.
    ...(threshold ? {damageThreshold: new NumberField({required: true, integer: true, initial: 0, min: 0})} : {}),
    recovery: new StringField({required: true, initial: recovery,
      choices: ["turn", "shortRest", "longRest", "none"]})
  });
}

/* -------------------------------------------- */

/**
 * Schema for a persisted defense baseline. Runtime combat statistics add any matching
 * `WildPathActor#getStatistic("defense.<key>")` modifiers when an action is resolved.
 * @param {object} [options]
 * @param {number} [options.initial=10]
 * @returns {SchemaField}
 */
export function defenseField({initial=10}={}) {
  return new SchemaField({
    // A typed value; null (blank) means it is worked out (AC: from armor or 10 + Agility, `ArmorClass` rules).
    value: new NumberField({required: true, nullable: true, integer: true, initial, min: 0})
  });
}

/* -------------------------------------------- */

/**
 * Schema for a single custom, world/homebrew-defined resource pool. Used inside the
 * `pools` ArrayField on the base actor model so new resources can be added without any
 * code or schema changes.
 * @returns {SchemaField}
 */
export function customPoolField() {
  return new SchemaField({
    id: new StringField({required: true, blank: false}),
    label: new StringField({required: true, blank: false}),
    base: new NumberField({required: true, integer: true, initial: 0}),
    bonus: new NumberField({required: true, integer: true, initial: 0}),
    max: new NumberField({required: true, integer: true, initial: 0, min: 0}),
    value: new NumberField({required: true, integer: true, initial: 0, min: 0}),
    recovery: new StringField({required: true, initial: "none",
      choices: ["turn", "shortRest", "longRest", "none"]})
  });
}

/* -------------------------------------------- */

/**
 * A repeatable field for arbitrary custom resource pools.
 * @returns {ArrayField}
 */
export function poolsField() {
  return new ArrayField(customPoolField());
}

/* -------------------------------------------- */

/**
 * Schema for a single declarative modifier entry, as authored on an Item or ActiveEffect.
 * These are gathered by `WildPathActor#getStatistic(domain)` and reduced by
 * `WildPathStatistic` (see helpers/modifiers.mjs), mirroring PF2e's Modifier/domain/selector
 * calculation engine. `domains` is a set of free-form strings describing which derived value(s)
 * this modifier contributes to (e.g. "resources.health.max", "all") so any homebrew derived
 * value can opt in, and a single modifier may apply to multiple domains at once.
 * @returns {SchemaField}
 */
export function modifierField() {
  return new SchemaField({
    id: new StringField({required: true, blank: true, initial: ""}),
    selector: new StringField({required: true, blank: true, initial: ""}),
    domains: new SetField(new StringField({required: true, blank: false})),
    label: new StringField({required: true, blank: true, initial: ""}),
    type: new StringField({required: true, blank: false, initial: "untyped"}),
    value: new NumberField({required: true, initial: 0}),
    valueExpression: new ObjectField({nullable: true, initial: null}),
    predicate: new ObjectField({nullable: true, initial: null}),
    priority: new NumberField({required: true, integer: true, initial: 100}),
    metadata: new ObjectField({required: true, initial: () => ({})}),
    enabled: new BooleanField({required: true, initial: true}),
    suppressed: new BooleanField({required: true, initial: false})
  });
}

/**
 * A repeatable field for declarative modifiers carried by an Item or ActiveEffect.
 * @returns {ArrayField}
 */
export function modifiersField() {
  return new ArrayField(modifierField());
}

/* -------------------------------------------- */

/**
 * Schema for a single declarative RuleElement entry, as authored on an Item or ActiveEffect.
 * Common fields are stored at the top level; type-specific configuration belongs in `data` so
 * Foundry persistence remains stable while the pure RuleElement registry evolves.
 * @returns {SchemaField}
 */
export function ruleElementField() {
  return new SchemaField({
    schemaVersion: new NumberField({required: true, integer: true, initial: 1, min: 1}),
    id: new StringField({required: true, blank: true, initial: ""}),
    type: new StringField({required: true, blank: false, initial: "Modifier"}),
    key: new StringField({required: true, blank: true, initial: ""}),
    label: new StringField({required: true, blank: true, initial: ""}),
    data: new ObjectField({required: true, initial: () => ({})}),
    predicate: new ObjectField({nullable: true, initial: null}),
    priority: new NumberField({required: true, integer: true, initial: 100}),
    source: new ObjectField({nullable: true, initial: null}),
    metadata: new ObjectField({required: true, initial: () => ({})}),
    enabled: new BooleanField({required: true, initial: true}),
    suppressed: new BooleanField({required: true, initial: false})
  });
}

/**
 * A repeatable field for declarative RuleElements carried by an Item or ActiveEffect.
 * @returns {ArrayField}
 */
export function ruleElementsField() {
  return new ArrayField(ruleElementField());
}

/* -------------------------------------------- */

/**
 * Canonical persisted mechanical definition for an Action Item. Component payloads are validated
 * by the pure ActionDefinition contract; the Foundry schema preserves the composed structure
 * without turning every future action mechanic into a new nullable top-level field.
 * @returns {SchemaField}
 */
export function actionDefinitionField() {
  return new SchemaField({
    schemaVersion: new NumberField({required: true, integer: true, initial: 1, min: 1}),
    id: new StringField({required: true, blank: true, initial: ""}),
    slug: new StringField({required: true, blank: true, initial: ""}),
    label: new StringField({required: true, blank: true, initial: ""}),
    category: new StringField({required: true, blank: false, initial: "action"}),
    tags: new ArrayField(new StringField({required: true, blank: false})),
    source: new ObjectField({nullable: true, initial: null}),
    origin: new ObjectField({nullable: true, initial: null}),
    activation: new ObjectField({nullable: true, initial: null}),
    costs: new ObjectField({required: true, initial: () => ({})}),
    // What a companion's Action also costs its commanding controller; empty for any other Action.
    controllerCosts: new ObjectField({required: true, initial: () => ({})}),
    // Its controller's to take though it costs nothing (a spectral pack's move; companions.md).
    byController: new BooleanField({required: false, initial: false}),
    transform: new ObjectField({nullable: true, initial: null}),
    summon: new ObjectField({nullable: true, initial: null}),
    // Forced movement on a hit or a failed save (areas.md): {distance, toward?, maxSize?, on?, choose?, inRange?}, or {out: true}.
    push: new ObjectField({nullable: true, initial: null}),
    // A drop into an opening below its creatures on a failed save (areas.md): {feet?} (none: the opening's depth).
    fall: new ObjectField({nullable: true, initial: null}),
    // Openings across the lasting area that ran it (areas.md "Openings"): {label?, count, depth, width, persistence}.
    opens: new ObjectField({nullable: true, initial: null}),
    // Follow-ups the GM decides on a card once it completes (action-definitions.md): [{for: "failed" | "picked", action}].
    gmPrompt: objectArrayField(),
    // Other Actions of its creature it uses once it completes, paying nothing (action-definitions.md): [{action, target?, with?}].
    uses: objectArrayField(),
    // Moves its creature's lasting area made by another Action (Moonbeam's Magic action): {of, distance}.
    moveArea: new ObjectField({nullable: true, initial: null}),
    // Teleports its own creature up to `distance` feet to a space it chooses (Misty Step): {distance}; or creatures to a
    // Region the GM marked: {to: {marks, random?}, who?}.
    teleport: new ObjectField({nullable: true, initial: null}),
    // The ammunition its weapon's attack spends ("arrow"; adapters/foundry-v14-ammunition.mjs).
    ammunition: new StringField({required: false, nullable: true, initial: null}),
    // Cast from a Spell Scroll, which reading uses up (helpers/spell-scrolls.mjs).
    scroll: new BooleanField({required: false, initial: false}),
    // A choice filled by chance: a table its use draws (a Bag of Tricks' creature: {table, choiceId}), or dice rolled for
    // the options' ranges (Prismatic Spray's ray: {formula, choiceId, perTarget}).
    draw: new ObjectField({nullable: true, initial: null}),
    // Enchants one of its creature's Items (an infusion; inventory.md): {choiceId, key, limit?, effects}.
    enchant: new ObjectField({nullable: true, initial: null}),
    // A spell cast into the gear that brought it, held there (Ring of Spell Storing): {choiceId, capacity}; and a spell so
    // held, which leaves its gear once cast: {level} (action-definitions.md "Spells gear holds").
    storeSpell: new ObjectField({nullable: true, initial: null}),
    held: new ObjectField({nullable: true, initial: null}),
    // Its bonus to its spell save DCs, fixed in place of its creature's `dc.spell` (a held spell: its storer's).
    spellDcBonus: new NumberField({nullable: true, integer: true, initial: null}),
    // Makes each dying target stable when the Action completes (dying-and-death.md); a check gates it like an effect.
    stabilize: new BooleanField({required: true, initial: false}),
    // Failures or successes it adds to or sets on its dying targets (dying-and-death.md): {failures?, successes?, on?}.
    deathSaves: new ObjectField({nullable: true, initial: null}),
    // The rest whose benefits it gives, "shortRest" or "longRest" (action-definitions.md, "Giving a rest's benefits").
    rest: new StringField({required: false, blank: true, initial: ""}),
    // What its damage does at 0 Hit Points: kills outright (true, or {types}), or leaves Stable. A key without a field here
    // is pruned from a stored Item.
    killsAtZero: new AnyField({required: false, nullable: true, initial: null, serializable: true}),
    stableAtZero: new BooleanField({required: false, nullable: true, initial: null}),
    // Items its creature has while it lasts, by the option its choice picked (classes-and-spellcasting.md).
    grantItems: new ObjectField({nullable: true, initial: null}),
    // Its creature and its one target swap places once it completes (Bait and Switch; adapters/foundry-v14-teleport).
    swap: new BooleanField({required: true, initial: false}),
    // Used from the space of a creature bonded to its own (targeting.md): {bond, status?, within?, eligible?, sight?, orSelf?}.
    actsFrom: new ObjectField({nullable: true, initial: null}),
    // Its creature and its one target trade Initiative once it completes (action-definitions.md, "Trading Initiative").
    swapInitiative: new BooleanField({required: true, initial: false}),
    // A reaction that cancels the Action that triggered it: on its target's failed save (Counterspell), or once paid for
    // when it has no save (an Ioun Stone of Absorption; reactions.md).
    counters: new BooleanField({required: true, initial: false}),
    // A counter whose cancelled Action's whole cost is spent, its slot too (an Ioun Stone of Absorption; reactions.md).
    wastes: new BooleanField({required: true, initial: false}),
    // Effects it ends on its targets: {tags: ["curse"]} (Remove Curse), {spells: "slot"} (Dispel Magic),
    // {concentration: true, on: "failure"} (Earthquake).
    ends: new ObjectField({nullable: true, initial: null}),
    // Its caster concentrates on it, though nothing it sustains is automated (Fog Cloud): {duration?: {value, units}}.
    concentration: new ObjectField({nullable: true, initial: null}),
    // A reaction's changes to the Action it answers (Cunning Strike, Brutal Strike): {forgoDice, damage, forgoRollMode, addRollMode, tags, push}.
    rider: new ObjectField({nullable: true, initial: null}),
    // Its own damage goes to a creature its controller picks within `range` feet of its target instead: {range}
    // (Superior Hunter's Prey).
    retarget: new ObjectField({nullable: true, initial: null}),
    // A reaction's target, picked as it is used: {from: "self" | "trigger-source" | "trigger-target" | "creatures", range
    // (feet, "creatures" only), includeSelf?} (Potent Spellcasting: itself or any creature within 60 feet; reactions.md).
    targetChoice: new ObjectField({nullable: true, initial: null}),
    // What its creature must be for it to be used, a predicate (Steady Aim: it hasn't moved this turn).
    requires: new ObjectField({nullable: true, initial: null}),
    // When the gear that brought it lets it be used: "any" or "unattuned"; "" is only once attuned, when it needs that.
    attunement: new StringField({required: false, blank: true, initial: ""}),
    // How long using it takes when that is a minute or more: {value, units}; refused in a started combat.
    longUse: new ObjectField({nullable: true, initial: null}),
    // Not an attack, but used in place of one attack of the Attack action (action-definitions.md "Replacing an attack").
    replacesAttack: new BooleanField({required: true, initial: false}),
    // Pools of the acting creature the Action refills when used (Multiattack's attacks): [{resourceId, amount}].
    restores: objectArrayField(),
    // Pools of its targets it gives back to or takes from: [{resourceId, amount, takes?, maxLevel?, on?}].
    targetPools: objectArrayField(),
    range: new ObjectField({nullable: true, initial: null}),
    targeting: new ObjectField({nullable: true, initial: null}),
    area: new ObjectField({nullable: true, initial: null}),
    attack: new ObjectField({nullable: true, initial: null}),
    save: new ObjectField({nullable: true, initial: null}),
    check: new ObjectField({nullable: true, initial: null}),
    damage: objectArrayField(),
    // Damage it deals its own source, as `damage`'s components (Overchannel's backlash; action-resolution.md).
    sourceDamage: objectArrayField(),
    healing: objectArrayField(),
    effects: objectArrayField(),
    duration: new ObjectField({nullable: true, initial: null}),
    configuration: objectArrayField(),
    ruleElements: ruleElementsField(),
    policies: new ObjectField({required: true, initial: () => ({})}),
    metadata: new ObjectField({required: true, initial: () => ({})})
  });
}

/* -------------------------------------------- */

/**
 * Legacy schema for a single damage/healing-over-time tick. ConditionTriggerResolver translates
 * this into a synthetic Trigger RuleElement when an old condition effect has no `ruleElements`.
 * @returns {SchemaField}
 */
export function dotField() {
  return new SchemaField({
    resource: new StringField({required: true, blank: false, initial: "health"}),
    amount: new NumberField({required: true, integer: true, initial: 1}),
    restoration: new BooleanField({required: true, initial: false})
  });
}

/**
 * A magic item not yet identified: its players see only what it looks like (documents/item.mjs). The GM decides.
 * @returns {{identified: BooleanField, unidentified: SchemaField}}
 */
export function identificationFields() {
  return {
    identified: new BooleanField({required: false, initial: true}),
    unidentified: new SchemaField({
      name: new StringField({required: false, blank: true, initial: ""}),
      description: new HTMLField({required: false, blank: true, initial: ""})
    })
  };
}

/**
 * What an object is made of (helpers/recipes.mjs); null for the usual days and gold of its price or rarity.
 * @returns {ObjectField}
 */
export function recipeField() {
  return checkedObjectField(recipeProblem);
}

/** An optional object `problem` finds nothing wrong with, else its words. */
export function checkedObjectField(problem) {
  return new ObjectField({required: false, nullable: true, initial: null, validate: value => {
    const wrong = value ? problem(value) : null;
    if ( wrong ) throw new Error(wrong);
  }});
}

/**
 * An object that grows in stages (helpers/item-stages.mjs): their names in order, none for one that does not, and the one it is in, from 1.
 * @returns {{stages: ArrayField, stage: NumberField}}
 */
export function stageFields() {
  return {
    stages: new ArrayField(new StringField({required: true, blank: false}), {required: false}),
    stage: new NumberField({required: false, integer: true, initial: 1, min: 1})
  };
}

function objectArrayField() {
  return new ArrayField(new ObjectField({required: true, initial: () => ({})}));
}
