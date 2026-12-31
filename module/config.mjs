/**
 * Core system configuration object for Wild Path.
 * Everything here is intentionally data-driven so a world or module can extend/override
 * entries (add resources, conditions, modifier types, abilities) without touching code.
 * @type {object}
 */
export const WILDPATH = {};

/* -------------------------------------------- */
/*  Abilities                                    */
/* -------------------------------------------- */

/**
 * The baseline set of abilities used to derive resource pools and modifiers.
 * Kept intentionally small and generic - homebrew content can add more via
 * `CONFIG.WILDPATH.ABILITIES` before `init` completes. `hint`: the name the SRD's text has for it, where the two differ.
 * @type {Record<string, {label: string, hint?: string}>}
 */
WILDPATH.ABILITIES = {
  might: {label: "WILDPATH.ABILITIES.Might", hint: "WILDPATH.ABILITY_HINTS.Might"},
  agility: {label: "WILDPATH.ABILITIES.Agility", hint: "WILDPATH.ABILITY_HINTS.Agility"},
  fortitude: {label: "WILDPATH.ABILITIES.Fortitude", hint: "WILDPATH.ABILITY_HINTS.Fortitude"},
  intellect: {label: "WILDPATH.ABILITIES.Intellect", hint: "WILDPATH.ABILITY_HINTS.Intellect"},
  wits: {label: "WILDPATH.ABILITIES.Wits", hint: "WILDPATH.ABILITY_HINTS.Wits"},
  presence: {label: "WILDPATH.ABILITIES.Presence", hint: "WILDPATH.ABILITY_HINTS.Presence"}
};

/* -------------------------------------------- */
/*  Skills                                       */
/* -------------------------------------------- */

/**
 * The 2024 skills, each with the ability its checks use unless a check names another. Their ids are the check
 * domains' (`check.stealth`, `check.sleight-of-hand`).
 * @type {Record<string, {label: string, ability: string}>}
 */
/**
 * Heroic Inspiration as Baldur's Gate 3 keeps it (maintainer, 2026-10-18): a player character's pool of up to 4 points,
 * each spent to reroll a d20, its own failed one or, by the GM, a monster's.
 */
WILDPATH.HEROIC_INSPIRATION = Object.freeze({pool: "heroic-inspiration", max: 4});

/**
 * What a weapon dipped in a source of each damage type adds to its hits, and for how many rounds (Baldur's Gate 3's Dip, the
 * `dipWeapons` world setting). A source of any other type adds what fire does.
 */
WILDPATH.DIPS = {fire: {faces: 4, rounds: 3}, poison: {faces: 4, rounds: 10}};

/**
 * Weapon actions (the `weaponActions` world setting; helpers/weapon-actions.mts): each the weapon's own attack with `action`
 * laid over it, for the weapons whose tags meet `when`, once per Short Rest. Another module's is one more entry.
 * - `when` sees `melee`/`ranged`, `category:`, `base:`, the weapon's properties, `damage:<type>`, `reach` (more than 5 feet),
 *   `melee-weapon` and `mastery:<name>`, the mastery in use: one that does the same leaves the row out.
 * - `hint` (optional): what it does, in its button's tooltip.
 * - `reach`: feet its melee attack reaches farther. A `save` without a DC has the attack's; an `area` without a size, the weapon's reach.
 */
const HIT_SAVE = (ability, more={}) => ({ability, onHit: true, ...more});
const YOUR_NEXT_TURN = {value: 1, units: "rounds", expiry: "sourceTurnStart"};
const weaponEffect = (slug, name, img, ruleElements, more={}) => ({id: slug, type: "effect", name: `WILDPATH.WEAPONACTION.${name}`, slug, img, duration: YOUR_NEXT_TURN, ruleElements, ...more});
const weaponRule = (id, type, data) => ({schemaVersion: 1, id, type, data});
// Whatever makes its Speed 0 (Grappled, Restrained, a Pinning Shot) is a cap on its movement.
const FREE_TO_MOVE = {requires: {all: [{missingCondition: "prone"}, {not: {equals: {path: "actor.system.resourceCaps.movement", value: 0}}}]},
  metadata: {requiresReason: "WILDPATH.ACTIONBAR.Reason.CantRush"}};
WILDPATH.WEAPON_ACTIONS = {
  // The hit also bleeds, more than the Bleeding condition does (owner, 2026-12-31): an effect of its own, called the same.
  bleed: {name: "WILDPATH.WEAPONACTION.Bleed", hint: "WILDPATH.WEAPONACTION.BleedHint", img: "icons/svg/blood.svg", when: {tagsAll: ["melee", "damage:slashing"]},
    action: {save: HIT_SAVE("fortitude"), effects: [{id: "bleeding", type: "effect", name: "WILDPATH.CONDITIONS.Bleeding", slug: "bleeding-cut",
      img: "icons/skills/wounds/blood-spurt-spray-red.webp", saveOutcomePolicy: "failure", duration: {value: 3, units: "rounds"},
      ruleElements: [weaponRule("bleeding-turn-damage", "Trigger", {kind: "automation", event: "turn.started", action: {schemaVersion: 1, id: "action:bleeding-cut-turn",
        label: "WILDPATH.CONDITIONS.Bleeding", costs: {allOf: []}, metadata: {sourceless: true}, damage: [{id: "bleeding", expression: {type: "dice", number: 1, faces: 4}, damageType: "bleeding"}]}})]}]}},
  // One attack roll, and one of damage, against every creature in reach, friend or foe.
  sweep: {name: "WILDPATH.WEAPONACTION.Sweep", hint: "WILDPATH.WEAPONACTION.SweepHint", img: "icons/svg/windmill.svg", when: {tagsAll: ["melee", "heavy", "damage:slashing"]},
    action: {attack: {abilityDamage: false}, range: {type: "self"}, targeting: {type: "area"}, area: {shape: "emanation"}}},
  // The other end of the weapon, quickly.
  butt: {name: "WILDPATH.WEAPONACTION.Butt", hint: "WILDPATH.WEAPONACTION.ButtHint", img: "icons/svg/explosion.svg", when: {tagsAll: ["melee", "category:martial", "damage:slashing"],
    notTagsAny: ["light", "finesse", "reach"]},
    action: {costs: {allOf: [{capability: "bonus-action", amount: 1}]}, save: HIT_SAVE("fortitude"),
      damage: [{id: "base", expression: {type: "dice", number: 1, faces: 4}, damageType: "bludgeoning", provenance: "weapon-base"}],
      effects: [weaponEffect("shaken-guard", "ShakenGuard", "icons/svg/daze.svg", [weaponRule("no-reaction", "ResourceCap", {resources: ["reaction"], maximum: 0})],
        {saveOutcomePolicy: "failure"})]}},
  // The Topple mastery does this on every hit.
  floor: {name: "WILDPATH.WEAPONACTION.Floor", hint: "WILDPATH.WEAPONACTION.FloorHint", img: "icons/svg/falling.svg", when: {tagsAll: ["melee", "damage:bludgeoning"], notTagsAny: ["mastery:topple"]},
    action: {save: HIT_SAVE("might", {abilities: ["might", "agility"]}),
      effects: [{id: "prone", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]}},
  jar: {name: "WILDPATH.WEAPONACTION.Jar", hint: "WILDPATH.WEAPONACTION.JarHint", img: "icons/svg/daze.svg", when: {tagsAll: ["melee", "two-handed", "damage:bludgeoning"]},
    action: {save: HIT_SAVE("fortitude"), effects: [weaponEffect("jarred", "Jarred", "icons/svg/daze.svg",
      [weaponRule("jarred", "ResourceCap", {resources: ["reaction", "bonus"], maximum: 0})], {saveOutcomePolicy: "failure"})]}},
  // No save: the armor is open.
  gap: {name: "WILDPATH.WEAPONACTION.Gap", hint: "WILDPATH.WEAPONACTION.GapHint", img: "icons/svg/thrust.svg", when: {tagsAll: ["melee", "damage:piercing"]},
    action: {effects: [weaponEffect("guard-open", "GuardOpen", "icons/svg/downgrade.svg",
      [weaponRule("guard-open", "Modifier", {domains: ["defense.ac"], modifierType: "untyped", value: -2})])]}},
  // Its attack reaches 15 feet farther, and a hit brings its user there, as forced movement (no Speed, no Opportunity Attack).
  rush: {name: "WILDPATH.WEAPONACTION.Rush", hint: "WILDPATH.WEAPONACTION.RushHint", img: "icons/svg/wingfoot.svg", when: {tagsAll: ["melee", "damage:piercing"], notTagsAny: ["finesse", "light"]},
    reach: 15, action: {push: {distance: 15, toward: true, self: true}, ...FREE_TO_MOVE}},
  slip: {name: "WILDPATH.WEAPONACTION.Slip", hint: "WILDPATH.WEAPONACTION.SlipHint", img: "icons/svg/walk.svg", when: {tagsAll: ["melee", "finesse"]},
    action: {effects: [{...weaponEffect("disengaged", "Slipping", "icons/svg/walk.svg", []), appliesTo: "source",
      duration: {value: 0, units: "turns", expiry: "turnEnd"}}]}},
  drag: {name: "WILDPATH.WEAPONACTION.Drag", hint: "WILDPATH.WEAPONACTION.DragHint", img: "icons/svg/anchor.svg", when: {tagsAll: ["melee", "reach"]},
    action: {save: HIT_SAVE("might"), push: {distance: 10, toward: true, maxSize: "large", on: "failure"}}},
  pin: {name: "WILDPATH.WEAPONACTION.Pin", hint: "WILDPATH.WEAPONACTION.PinHint", img: "icons/svg/target.svg", when: {tagsAll: ["ranged"], notTagsAny: ["thrown"]},
    action: {save: HIT_SAVE("might"), effects: [weaponEffect("pinned", "Pinned", "icons/svg/padlock.svg",
      [weaponRule("pinned", "ResourceCap", {resources: ["movement"], maximum: 0})], {saveOutcomePolicy: "failure"})]}},
  // One shot, one attack roll against every creature on its Line.
  pierce: {name: "WILDPATH.WEAPONACTION.Pierce", hint: "WILDPATH.WEAPONACTION.PierceHint", img: "icons/svg/up.svg", when: {tagsAll: ["ranged", "two-handed", "damage:piercing"], notTagsAny: ["thrown"]},
    action: {attack: {abilityDamage: false}, range: {type: "self"}, targeting: {type: "area"},
      area: {shape: "line", size: {value: 60, unit: "ft"}, width: {value: 5, unit: "ft"}}}}
};

/**
 * The kinds of surface a lasting area can be (`area.persistence.surface`), the `surfaces` world setting: each its `name`, its
 * Region's `color` and the `persistence` an area of that kind has where it says nothing of its own. Its triggers' Actions
 * are written short: helpers/surfaces.mts fills in the rest. A surface that burns, wets or freezes a creature does so
 * once a turn. Another module's kind is one more entry.
 */
const GROUND = {bottom: 0, top: 0};
const TOUCHED = ["area.created", "area.entered", "turn.started"];
const SLIPS = {save: {ability: "agility", dc: {value: 10}},
  effects: [{id: "prone", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]};
const rounds = value => ({unit: "round", value});
WILDPATH.SURFACES = {
  fire: {name: "WILDPATH.SURFACE.Kind.Fire", color: "#e0561b", persistence: {duration: rounds(2), elevation: GROUND, dip: "fire",
    triggers: [{on: TOUCHED, action: {effects: [{id: "burning", type: "condition", conditionId: "burning"}]}}]}},
  water: {name: "WILDPATH.SURFACE.Kind.Water", color: "#3b7dd8", persistence: {duration: rounds(10), elevation: GROUND,
    triggers: [{on: TOUCHED, passes: true, action: {ends: {statuses: ["burning"]},
      effects: [{id: "wet", type: "condition", conditionId: "wet", duration: {value: 3, units: "rounds"}}]}}]}},
  ice: {name: "WILDPATH.SURFACE.Kind.Ice", color: "#a8d8f0", persistence: {duration: rounds(10), elevation: GROUND,
    difficultTerrain: {types: ["ice"]}, triggers: [{on: ["area.entered", "turn.started"], action: SLIPS}]}},
  electrified: {name: "WILDPATH.SURFACE.Kind.Electrified", color: "#f2d94e", persistence: {duration: rounds(2), elevation: GROUND,
    triggers: [{on: TOUCHED, action: {damage: [{id: "damage-1", expression: {type: "dice", number: 1, faces: 4}, damageType: "lightning"}]}}]}},
  steam: {name: "WILDPATH.SURFACE.Kind.Steam", color: "#c9c9c9", persistence: {duration: rounds(2), elevation: {bottom: 0, top: 10},
    obscures: "heavily"}},
  grease: {name: "WILDPATH.SURFACE.Kind.Grease", color: "#8a7a3a", persistence: {duration: rounds(10), elevation: GROUND,
    difficultTerrain: {types: []}, triggers: [{on: ["area.entered", "turn.ended"], action: SLIPS}]}},
  oil: {name: "WILDPATH.SURFACE.Kind.Oil", color: "#5a4632", persistence: {duration: rounds(10), elevation: GROUND}},
  web: {name: "WILDPATH.SURFACE.Kind.Web", color: "#e6e6e6", persistence: {duration: rounds(10), elevation: {bottom: 0, top: 5},
    difficultTerrain: {types: ["web"]}, obscures: "lightly"}}
};

/**
 * What an Action reaching a surface makes of it, the first row that fits: a surface of a kind in `from`, reached by an
 * Action `by` matches (its tags, `damage:<type>` for each damage type it deals, `surface:<kind>` for the surface it makes),
 * becomes `to`, or is gone with none. `keeps`: the new one lasts as long as the old would have. `over`: it lies on top,
 * the old one staying below.
 */
const FIRE = {tagsAny: ["damage:fire", "surface:fire"]};
const COLD = {tagsAny: ["damage:cold", "surface:ice"]};
WILDPATH.SURFACE_CHANGES = [
  {from: ["grease", "oil", "web"], by: FIRE, to: "fire"},
  {from: ["ice"], by: FIRE, to: "water", keeps: true},
  {from: ["water"], by: FIRE, to: "steam"},
  {from: ["water"], by: COLD, to: "ice", keeps: true},
  {from: ["water"], by: {tagsAny: ["damage:lightning", "surface:electrified"]}, to: "electrified", over: true},
  {from: ["electrified"], by: {tagsAny: [...FIRE.tagsAny, ...COLD.tagsAny]}},
  {from: ["fire"], by: {tagsAny: ["water", "surface:water"]}},
  {from: ["steam"], by: {tagsAny: ["wind"]}}
];

WILDPATH.SKILLS = {
  acrobatics: {label: "WILDPATH.SKILLS.Acrobatics", ability: "agility"},
  "animal-handling": {label: "WILDPATH.SKILLS.AnimalHandling", ability: "wits"},
  arcana: {label: "WILDPATH.SKILLS.Arcana", ability: "intellect"},
  athletics: {label: "WILDPATH.SKILLS.Athletics", ability: "might"},
  deception: {label: "WILDPATH.SKILLS.Deception", ability: "presence"},
  history: {label: "WILDPATH.SKILLS.History", ability: "intellect"},
  insight: {label: "WILDPATH.SKILLS.Insight", ability: "wits"},
  intimidation: {label: "WILDPATH.SKILLS.Intimidation", ability: "presence"},
  investigation: {label: "WILDPATH.SKILLS.Investigation", ability: "intellect"},
  medicine: {label: "WILDPATH.SKILLS.Medicine", ability: "wits"},
  nature: {label: "WILDPATH.SKILLS.Nature", ability: "intellect"},
  perception: {label: "WILDPATH.SKILLS.Perception", ability: "wits"},
  performance: {label: "WILDPATH.SKILLS.Performance", ability: "presence"},
  persuasion: {label: "WILDPATH.SKILLS.Persuasion", ability: "presence"},
  religion: {label: "WILDPATH.SKILLS.Religion", ability: "intellect"},
  "sleight-of-hand": {label: "WILDPATH.SKILLS.SleightOfHand", ability: "agility"},
  stealth: {label: "WILDPATH.SKILLS.Stealth", ability: "agility"},
  survival: {label: "WILDPATH.SKILLS.Survival", ability: "wits"}
};

/* -------------------------------------------- */
/*  Resource Pools                               */
/* -------------------------------------------- */

/**
 * @typedef WildPathResourceConfig
 * @property {string} label        Display label.
 * @property {string} recovery     One of "turn", "shortRest", "longRest", "none".
 *                                 Determines when the pool automatically refills to max.
 * @property {boolean} [hidden]    Hide this resource from the default sheet resource list.
 */

/**
 * Built-in resource pools. Action economy pools (action/bonus/reaction/movement) reset every
 * turn, mirroring BG3. Additional custom pools may be layered on via each Actor's
 * `system.pools` array without needing new config entries here.
 * @type {Record<string, WildPathResourceConfig>}
 */
WILDPATH.RESOURCES = {
  health: {
    label: "WILDPATH.RESOURCES.Health",
    recovery: "none"
  },
  action: {
    label: "WILDPATH.RESOURCES.Action",
    recovery: "turn"
  },
  bonus: {
    label: "WILDPATH.RESOURCES.BonusAction",
    recovery: "turn"
  },
  reaction: {
    label: "WILDPATH.RESOURCES.Reaction",
    recovery: "turn"
  },
  movement: {
    label: "WILDPATH.RESOURCES.Movement",
    recovery: "turn"
  }
};

/**
 * The recovery cadences a resource (built-in or custom pool) may declare.
 * @type {string[]}
 */
WILDPATH.RESOURCE_RECOVERY = ["turn", "shortRest", "longRest", "none"];

/* -------------------------------------------- */
/*  Modifiers                                    */
/* -------------------------------------------- */

/**
 * Recognized modifier types. Not strictly enforced - a homebrew type string is still
 * accepted by the stacking engine - but these are offered as sane defaults with known
 * stacking behavior (see helpers/modifiers.mjs).
 * "untyped" and "circumstance" always stack with everything else.
 * Every other type only allows a single positive (bonus) and a single negative
 * (penalty) value of that type to apply at once.
 * @type {Record<string, {label: string}>}
 */
WILDPATH.MODIFIER_TYPES = {
  untyped: {label: "WILDPATH.MODIFIERS.Untyped"},
  circumstance: {label: "WILDPATH.MODIFIERS.Circumstance"},
  ability: {label: "WILDPATH.MODIFIERS.Ability"},
  item: {label: "WILDPATH.MODIFIERS.Item"},
  status: {label: "WILDPATH.MODIFIERS.Status"},
  proficiency: {label: "WILDPATH.MODIFIERS.Proficiency"},
  // A value raised to at least a limit, written as its rise over the base (an attunement limit of N: N - 3).
  upgrade: {label: "WILDPATH.MODIFIERS.Upgrade"}
};

/**
 * Modifier types which always stack with each other rather than being deduplicated to a
 * single highest bonus / lowest penalty.
 * @type {Set<string>}
 */
WILDPATH.MODIFIER_TYPES_ALWAYS_STACK = new Set(["untyped", "circumstance"]);

/* -------------------------------------------- */
/*  Conditions / Status Effects                  */
/* -------------------------------------------- */

/**
 * @typedef WildPathConditionConfig
 * @property {string} id                 Status identifier, matches CONFIG.statusEffects id.
 * @property {string} name               Localization key for the display name.
 * @property {string} img                Icon path.
 * @property {boolean} [stacking=false]  Whether this condition tracks a numeric level (e.g. Exhaustion).
 * @property {number} [maxLevel]         Maximum level, when stacking.
 * @property {object[]} [ruleElements]   Declarative mechanical contributions persisted onto the
 *                                       condition ActiveEffect when the condition is applied.
 * @property {function} [generator]      Legacy compatibility hook for old condition payloads.
 *                                       Prefer serializable RuleElements for new mechanics.
 */

/**
 * WildPath condition definitions. Populates CONFIG.statusEffects at init time (see wildpath.mjs)
 * so conditions are togglable from the Token HUD like any other Foundry status.
 * @type {Record<string, WildPathConditionConfig>}
 */
/** A 2024 advantage or disadvantage a condition gives, as a RollMode RuleElement. */
const rollMode = (id, domains, mode, predicate=null) => ({schemaVersion: 1, id: `condition.${id}`, type: "RollMode",
  label: id, ...(predicate ? {predicate} : {}), data: {domains, mode}});
const adjacent = value => ({equals: {path: "attack.adjacent", value}});
/** A ceiling on resource maxima: Incapacitated (no actions) and Speed 0. */
const cap = (id, resources) => ({schemaVersion: 1, id: `condition.${id}`, type: "ResourceCap", label: id,
  data: {resources, maximum: 0}});
const INCAPACITATED = ["action", "bonus", "reaction"];
/** A forced outcome: automatic failure on saves, or hits against the creature becoming critical. */
const outcome = (id, domains, forced, predicate=null) => ({schemaVersion: 1, id: `condition.${id}`, type: "RollOutcome",
  label: id, ...(predicate ? {predicate} : {}), data: {domains, outcome: forced}});
/** A RuleElement of `type` with `data`, as a condition gives it. */
const grant = (id, type, data, predicate=null) => ({schemaVersion: 1, id: `condition.${id}`, type, label: id,
  ...(predicate ? {predicate} : {}), data});
/** Gates a rule on the condition's level (2014 Exhaustion): `source` is the condition effect. */
const atLevels = values => ({oneOf: {path: "source.level", values}});
/** A Modifier scaled by the condition's level (Exhaustion): `perLevel` per level on `domains`. */
const perLevel = (id, domains, value) => ({schemaVersion: 1, id: `condition.${id}`, type: "Modifier", label: id,
  data: {domains, modifierType: "untyped",
    valueExpression: {type: "multiply", terms: [{type: "context", path: "effect.system.level"}, {type: "constant", value}]}}});

/**
 * A damage-over-time condition: at the start of each of its turns the creature takes `amount` damage of
 * `damageType`, times its stacks when the condition stacks (each application adds a stack). Envenomed
 * (poison) and Bleeding are built this way; another damage type is one more entry.
 */
function damageOverTimeCondition({id, name, summary, img, damageType, amount=1, stacking=true, maxLevel, label}) {
  // `amount` is a number, or a ValueExpression of its own (Burning's 1d4).
  const each = (typeof amount === "object") ? amount : {type: "constant", value: amount};
  const perTurn = stacking ? {type: "multiply", terms: [{type: "context", path: "effect.system.level"}, each]} : each;
  return {id, name, summary, img, ...(stacking ? {stacking: true} : {}), ...(maxLevel ? {maxLevel} : {}),
    ruleElements: [{schemaVersion: 1, id: `condition.${id}.turn-start-damage`, type: "Trigger", label: label ?? `${id} turn damage`,
      data: {event: "turn.started", payload: {type: "durabilityChange", changeType: "damage", resourceId: "health",
        amount: perTurn, damageType, tags: ["condition", id, "periodic"]}}}]};
}

// The 2024 conditions (maintainer decision, 2026-10-14: 2024 rules; advantage and disadvantage cancel source
// for source). `implies` applies other conditions with this one; `endsConcentration` (Incapacitated) ends
// everything the creature sustains.
WILDPATH.CONDITIONS = {
  prone: {
    id: "prone",
    name: "WILDPATH.CONDITIONS.Prone",
    summary: "WILDPATH.CONDITIONS.Summary.Prone",
    img: "icons/svg/falling.svg",
    ruleElements: [
      rollMode("prone.own-attacks", ["attack"], "disadvantage"),
      rollMode("prone.attacked-within-5ft", ["attacked"], "advantage", adjacent(true)),
      rollMode("prone.attacked-from-farther", ["attacked"], "disadvantage", adjacent(false))
    ]
  },
  blinded: {
    id: "blinded",
    name: "WILDPATH.CONDITIONS.Blinded",
    summary: "WILDPATH.CONDITIONS.Summary.Blinded",
    img: "icons/svg/blind.svg",
    // Unless it perceives its target anyway (Blindsight within range), and while its attacker goes unperceived
    // (`attack.seesTarget`, `attack.seenByTarget`: helpers/senses.mts).
    ruleElements: [
      rollMode("blinded.own-attacks", ["attack"], "disadvantage", {not: {equals: {path: "attack.seesTarget", value: true}}}),
      rollMode("blinded.attacked", ["attacked"], "advantage", {not: {equals: {path: "attack.seenByTarget", value: true}}})
    ]
  },
  restrained: {
    id: "restrained",
    name: "WILDPATH.CONDITIONS.Restrained",
    summary: "WILDPATH.CONDITIONS.Summary.Restrained",
    img: "icons/svg/net.svg",
    ruleElements: [
      rollMode("restrained.own-attacks", ["attack"], "disadvantage"),
      rollMode("restrained.attacked", ["attacked"], "advantage"),
      rollMode("restrained.agility-saves", ["save.agility"], "disadvantage"),
      cap("restrained.speed-0", ["movement"])
    ]
  },
  stunned: {
    id: "stunned",
    name: "WILDPATH.CONDITIONS.Stunned",
    summary: "WILDPATH.CONDITIONS.Summary.Stunned",
    img: "icons/svg/daze.svg",
    endsConcentration: true,
    ruleElements: [rollMode("stunned.attacked", ["attacked"], "advantage"), cap("stunned.incapacitated", INCAPACITATED),
      rollMode("stunned.initiative", ["initiative"], "disadvantage"),
      outcome("stunned.fails-might-agility-saves", ["save.might", "save.agility"], "automatic-failure")]
  },
  unconscious: {
    id: "unconscious",
    name: "WILDPATH.CONDITIONS.Unconscious",
    summary: "WILDPATH.CONDITIONS.Summary.Unconscious",
    img: "icons/svg/unconscious.svg",
    // 2024: Unconscious includes Prone, which stays after waking; it is Incapacitated, so it ends concentration.
    implies: ["prone"],
    endsConcentration: true,
    ruleElements: [rollMode("unconscious.attacked", ["attacked"], "advantage"),
      cap("unconscious.incapacitated", INCAPACITATED), cap("unconscious.speed-0", ["movement"]),
      rollMode("unconscious.initiative", ["initiative"], "disadvantage"),
      outcome("unconscious.fails-might-agility-saves", ["save.might", "save.agility"], "automatic-failure"),
      outcome("unconscious.critical-within-5ft", ["attacked"], "critical-on-hit", adjacent(true))]
  },
  exhaustion: {
    id: "exhaustion",
    name: "WILDPATH.CONDITIONS.Exhaustion",
    summary: "WILDPATH.CONDITIONS.Summary.Exhaustion",
    img: "icons/svg/stoned.svg",
    stacking: true,
    maxLevel: 6,
    // 2024: d20 tests are reduced by 2 per level, and every Speed by 5 ft per level.
    ruleElements: [perLevel("exhaustion.d20-tests", ["attack", "save", "check"], -2),
      perLevel("exhaustion.speed", ["resources.movement.max", "speed"], -5)]
  },
  poisoned: {
    id: "poisoned",
    name: "WILDPATH.CONDITIONS.Poisoned",
    summary: "WILDPATH.CONDITIONS.Summary.Poisoned",
    img: "icons/svg/poison.svg",
    ruleElements: [rollMode("poisoned.own-rolls", ["attack", "check"], "disadvantage")]
  },
  incapacitated: {
    id: "incapacitated",
    name: "WILDPATH.CONDITIONS.Incapacitated",
    summary: "WILDPATH.CONDITIONS.Summary.Incapacitated",
    img: "icons/svg/sleep.svg",
    endsConcentration: true,
    ruleElements: [cap("incapacitated.no-actions", INCAPACITATED), rollMode("incapacitated.initiative", ["initiative"], "disadvantage")]
  },
  paralyzed: {
    id: "paralyzed",
    name: "WILDPATH.CONDITIONS.Paralyzed",
    summary: "WILDPATH.CONDITIONS.Summary.Paralyzed",
    img: "icons/svg/paralysis.svg",
    endsConcentration: true,
    ruleElements: [cap("paralyzed.incapacitated", INCAPACITATED), cap("paralyzed.speed-0", ["movement"]),
      rollMode("paralyzed.initiative", ["initiative"], "disadvantage"), rollMode("paralyzed.attacked", ["attacked"], "advantage"),
      outcome("paralyzed.fails-might-agility-saves", ["save.might", "save.agility"], "automatic-failure"),
      outcome("paralyzed.critical-within-5ft", ["attacked"], "critical-on-hit", adjacent(true))]
  },
  petrified: {
    id: "petrified",
    name: "WILDPATH.CONDITIONS.Petrified",
    summary: "WILDPATH.CONDITIONS.Summary.Petrified",
    img: "icons/svg/statue.svg",
    endsConcentration: true,
    ruleElements: [cap("petrified.incapacitated", INCAPACITATED), cap("petrified.speed-0", ["movement"]),
      rollMode("petrified.initiative", ["initiative"], "disadvantage"), rollMode("petrified.attacked", ["attacked"], "advantage"),
      outcome("petrified.fails-might-agility-saves", ["save.might", "save.agility"], "automatic-failure"),
      grant("petrified.resists-all-damage", "GrantResistance", {damageTypes: []}),
      grant("petrified.not-poisoned", "ConditionImmunity", {conditions: ["poisoned"]})]
  },
  invisible: {
    id: "invisible",
    name: "WILDPATH.CONDITIONS.Invisible",
    summary: "WILDPATH.CONDITIONS.Summary.Invisible",
    img: "icons/svg/invisible.svg",
    // Unless the other creature perceives it anyway (Truesight, Blindsight or Tremorsense within range: helpers/senses.mts).
    ruleElements: [rollMode("invisible.own-attacks", ["attack"], "advantage", {not: {equals: {path: "attack.seenByTarget", value: true}}}),
      rollMode("invisible.attacked", ["attacked"], "disadvantage", {not: {equals: {path: "attack.seesTarget", value: true}}}),
      rollMode("invisible.initiative", ["initiative"], "advantage")]
  },
  deafened: {
    id: "deafened",
    name: "WILDPATH.CONDITIONS.Deafened",
    summary: "WILDPATH.CONDITIONS.Summary.Deafened",
    img: "icons/svg/deaf.svg",
    ruleElements: []
  },
  // It can't speak (dnd5e's "silenced": Magic Jar's empty body, Silence's sphere): no spell with a Verbal component.
  silenced: {
    id: "silenced",
    name: "WILDPATH.CONDITIONS.Silenced",
    summary: "WILDPATH.CONDITIONS.Summary.Silenced",
    img: "icons/svg/silenced.svg",
    ruleElements: [grant("silenced.verbal", "Forbid", {actions: {tagsAny: ["component:verbal"]}})]
  },
  frightened: {
    id: "frightened",
    name: "WILDPATH.CONDITIONS.Frightened",
    summary: "WILDPATH.CONDITIONS.Summary.Frightened",
    img: "icons/svg/terror.svg",
    // Only while the source of its fear is within line of sight (`fearSourceOutOfSight`, adapters/foundry-v14-fear.mts);
    // it can't willingly move closer to it (its Compel, read by the movement authority's directed movement policy).
    ruleElements: [rollMode("frightened.own-rolls", ["attack", "check"], "disadvantage",
      {not: {equals: {path: "fearSourceOutOfSight", value: true}}}), grant("frightened.away", "Compel", {move: "away"})]
  },
  grappled: {
    id: "grappled",
    name: "WILDPATH.CONDITIONS.Grappled",
    summary: "WILDPATH.CONDITIONS.Summary.Grappled",
    img: "icons/svg/anchor.svg",
    // `attack.fromTarget` holds the conditions the attacker has from its target, so attacking the grappler is free.
    ruleElements: [cap("grappled.speed-0", ["movement"]), rollMode("grappled.attacks-other-targets", ["attack"], "disadvantage",
      {not: {equals: {path: "attack.fromTarget.grappled", value: true}}})]
  },
  // Charmed has no rules of its own: the authority refuses a harmful Action against the charmer (the effect's source).
  charmed: {
    id: "charmed",
    name: "WILDPATH.CONDITIONS.Charmed",
    summary: "WILDPATH.CONDITIONS.Summary.Charmed",
    img: "icons/svg/angel.svg",
    // `check.fromRoller` holds the conditions it has from whoever rolls a check about it, so only the charmer has Advantage.
    ruleElements: [rollMode("charmed.social-checks", ["checked.deception", "checked.intimidation", "checked.performance", "checked.persuasion"],
      "advantage", {equals: {path: "check.fromRoller.charmed", value: true}})]
  },
  // Foundry's Defeated status (CONFIG.specialStatusEffects.DEFEATED): a dead creature neither acts nor moves.
  dead: {
    id: "dead",
    name: "WILDPATH.CONDITIONS.Dead",
    summary: "WILDPATH.CONDITIONS.Summary.Dead",
    img: "icons/svg/skull.svg",
    endsConcentration: true,
    ruleElements: [cap("dead.no-actions", [...INCAPACITATED, "movement"])]
  },
  // Poisoned's former damage each turn, kept by the maintainer (2026-10-14) as its own stacking condition.
  envenomed: damageOverTimeCondition({id: "envenomed", name: "WILDPATH.CONDITIONS.Envenomed", summary: "WILDPATH.CONDITIONS.Summary.Envenomed",
    img: "icons/skills/wounds/blood-cells-disease-green.webp", damageType: "poison", label: "WILDPATH.CONDITIONS.TurnDamageOf.Envenomed"}),
  bleeding: damageOverTimeCondition({id: "bleeding", name: "WILDPATH.CONDITIONS.Bleeding", summary: "WILDPATH.CONDITIONS.Summary.Bleeding",
    img: "icons/skills/wounds/blood-spurt-spray-red.webp", damageType: "bleeding", stacking: false,
    label: "WILDPATH.CONDITIONS.TurnDamageOf.Bleeding"}),
  // 2024 Burning (Alchemist's Fire, a Fire Elemental's touch): 1d4 Fire damage at the start of each of its turns, until
  // it is put out: by the common Extinguish (`putOut`: an Action, landing Prone, ends every source's), or by a move that ends
  // underwater (`endsWhen`: an ending every instance of the condition has, effectEndings).
  burning: {...damageOverTimeCondition({id: "burning", name: "WILDPATH.CONDITIONS.Burning", summary: "WILDPATH.CONDITIONS.Summary.Burning",
    img: "icons/magic/fire/flame-burning-embers-orange.webp", damageType: "fire", amount: {type: "dice", number: 1, faces: 4}, stacking: false,
    label: "WILDPATH.CONDITIONS.TurnDamageOf.Burning"}), putOut: true, dip: "fire",
    endsWhen: {when: "place", where: {equals: {path: "environment.underwater", value: true}}}},
  // Soaked (a surface of water gives it for 3 rounds): fire does it half and cold and lightning double, and it doesn't burn.
  // While surfaces are on, being given it ends the magic (a spell's or a magic item's effect) that gives a status of `endsMagic`:
  // `[{status, endsWhen?}]`, with `endsWhen` only magic that has that ending: a sleep a wound would break, not Imprisonment's.
  wet: {id: "wet", name: "WILDPATH.CONDITIONS.Wet", summary: "WILDPATH.CONDITIONS.Summary.Wet", img: "icons/magic/water/water-drop-swirl-blue.webp",
    endsMagic: [{status: "invisible"}, {status: "unconscious", endsWhen: "damaged"}],
    ruleElements: [grant("wet.resists-fire", "GrantResistance", {damageTypes: ["fire"]}),
      grant("wet.vulnerable", "GrantVulnerability", {damageTypes: ["cold", "lightning"]}),
      grant("wet.not-burning", "ConditionImmunity", {conditions: ["burning"]})]},
  // 2024 Surprise: "If a combatant is surprised by combat starting, that combatant has Disadvantage on their Initiative
  // roll." The GM marks it from the Token HUD; rolling its initiative ends it (foundry-multiplayer-runtime.mjs).
  surprised: {id: "surprised", name: "WILDPATH.CONDITIONS.Surprised", summary: "WILDPATH.CONDITIONS.Summary.Surprised",
    img: "icons/svg/hazard.svg", ruleElements: [rollMode("surprised.initiative", ["initiative"], "disadvantage")]},
  // A curse (a Mummy's Rotting Fist, an Aboleth's Mucus Cloud): what it does is the effect's or its text's; Remove Curse
  // ends it (the converter tags it `curse`).
  cursed: {id: "cursed", name: "WILDPATH.CONDITIONS.Cursed", summary: "WILDPATH.CONDITIONS.Summary.Cursed",
    img: "icons/magic/unholy/hand-claw-glow-orange.webp", ruleElements: []},
  // On the Ethereal Plane (Etherealness, Blink). `plane`: a creature with this status is on that plane, and it and one
  // on another can't reach each other (planeOf, foundry-v14-creature-tokens). `seenBy`: creatures elsewhere don't see one on
  // that plane, but by one of these senses within its range (hiddenByPlane, foundry-v14-senses); without it anyone does.
  ethereal: {id: "ethereal", name: "WILDPATH.CONDITIONS.Ethereal", summary: "WILDPATH.CONDITIONS.Summary.Ethereal",
    img: "icons/magic/control/silhouette-hold-change-blue.webp", plane: "ethereal", seenBy: ["etherealSight", "seeInvisibility", "truesight"], ruleElements: []},
  // Held away from the scene (a Mirror of Life Trapping's cell; Banishment, an Iron Flask, as data). `removes`: the active
  // GM hides its creature's Tokens and Combatants while it lasts (foundry-v14-removed); its plane keeps everyone else from
  // reaching it, and it takes no action, bonus action or reaction. Not Incapacitated, so its concentration goes on (Q134).
  trapped: {id: "trapped", name: "WILDPATH.CONDITIONS.Trapped", summary: "WILDPATH.CONDITIONS.Summary.Trapped",
    img: "icons/svg/padlock.svg", plane: "removed", removes: true, ruleElements: [cap("trapped.no-actions", INCAPACITATED)]},
  // Sent away from the scene but still acting (Maze's demiplane, Q147 (c)): Trapped without its cap. Hidden and on a plane
  // of its own the same way, so the only creature its Actions reach is itself (an Escape from the effect that sent it).
  banished: {id: "banished", name: "WILDPATH.CONDITIONS.Banished", summary: "WILDPATH.CONDITIONS.Summary.Banished",
    img: "icons/svg/portal.svg", plane: "removed", removes: true, ruleElements: []},
  // Cover its creature has wherever it stands (a swallowed creature's Total Cover): the better of this and what the
  // walls between give (actionCover).
  coverHalf: {id: "coverHalf", name: "WILDPATH.CONDITIONS.CoverHalf", summary: "WILDPATH.CONDITIONS.Summary.CoverHalf",
    img: "icons/svg/shield.svg", ruleElements: []},
  coverThreeQuarters: {id: "coverThreeQuarters", name: "WILDPATH.CONDITIONS.CoverThreeQuarters",
    summary: "WILDPATH.CONDITIONS.Summary.CoverThreeQuarters", img: "icons/svg/shield.svg", ruleElements: []},
  coverTotal: {id: "coverTotal", name: "WILDPATH.CONDITIONS.CoverTotal", summary: "WILDPATH.CONDITIONS.Summary.CoverTotal",
    img: "icons/svg/shield.svg", ruleElements: []}
};

/**
 * The 2014 conditions where they differ from the 2024 ones, for worlds playing by the 2014 rules (the
 * `rulesVersion` setting): no initiative effects, Stunned and Unconscious stop movement, Grappled only stops it,
 * Petrified is immune to poison, and Exhaustion is the six-level table (death at 6 is the dying rules').
 */
const conditions2024 = WILDPATH.CONDITIONS;
/** A 2024 condition without its initiative rule, plus `added` rules. */
const as2014 = (id, added=[]) => ({...conditions2024[id],
  ruleElements: [...conditions2024[id].ruleElements.filter(rule => !rule.id.endsWith(".initiative")), ...added]});
WILDPATH.CONDITIONS_2014 = {
  stunned: {...as2014("stunned", [cap("stunned.speed-0", ["movement"])]), summary: "WILDPATH.CONDITIONS.Summary.Stunned2014"},
  unconscious: as2014("unconscious"),
  incapacitated: {...as2014("incapacitated"), summary: "WILDPATH.CONDITIONS.Summary.Incapacitated2014"},
  paralyzed: as2014("paralyzed"),
  petrified: {...as2014("petrified", [grant("petrified.poison-immunity", "GrantImmunity", {damageTypes: ["poison"]})]),
    summary: "WILDPATH.CONDITIONS.Summary.Petrified2014"},
  invisible: {...as2014("invisible"), summary: "WILDPATH.CONDITIONS.Summary.Invisible2014"},
  grappled: {...conditions2024.grappled, summary: "WILDPATH.CONDITIONS.Summary.Grappled2014", ruleElements: [cap("grappled.speed-0", ["movement"])]},
  exhaustion: {...conditions2024.exhaustion, summary: "WILDPATH.CONDITIONS.Summary.Exhaustion2014", ruleElements: [
    rollMode("exhaustion.checks", ["check"], "disadvantage"),
    // "Speed halved": every Speed, each its own half (a factor on each, as Slowed's).
    // (By its level in the value, as 2024's leveled Modifiers read it: halved at 2 to 4, Speed 0 from 5.)
    grant("exhaustion.speed-halved", "Modifier", {domains: ["speed.multiplier"], modifierType: "untyped", valueExpression: {type: "table",
      key: {type: "context", path: "effect.system.level"}, rows: {1: 1, 2: 0.5, 5: 1}}}),
    rollMode("exhaustion.attacks-saves", ["attack", "save"], "disadvantage", atLevels([3, 4, 5, 6])),
    // The finished maximum halved: Tough, Aid and a drain are in it.
    grant("exhaustion.hit-point-maximum-halved", "Modifier", {domains: ["resources.health.max.total.multiplier"], modifierType: "untyped",
      valueExpression: {type: "table", key: {type: "context", path: "effect.system.level"}, rows: {1: 1, 4: 0.5}}}),
    grant("exhaustion.speed-0", "ResourceCap", {resources: ["movement"], maximum: 0}, atLevels([5, 6]))]},
  // 2014 surprise: "you can't move or take an action on your first turn of the combat, and you can't take a reaction
  // until that turn ends" (no Disadvantage on Initiative). That turn's end ends it (documents/combat.mjs).
  surprised: {...conditions2024.surprised, summary: "WILDPATH.CONDITIONS.Summary.Surprised2014",
    ruleElements: [cap("surprised.no-first-turn", ["movement", "action", "bonus", "reaction"])]}
};

/**
 * The Concentration save's DC policy beyond ConcentrationResolver's default (10 or half the damage taken): 2024 caps it
 * at 30, 2014 does not. The 2014 values replace these for worlds playing by the 2014 rules (the `rulesVersion` setting).
 */
WILDPATH.CONCENTRATION = {maximumDC: 30};
WILDPATH.CONCENTRATION_2014 = {maximumDC: null};

/* -------------------------------------------- */
/*  Action Costs                                 */
/* -------------------------------------------- */

/**
 * The set of resource ids which Action items may reference in their `cost` schema shortcuts.
 * Kept separate from WILDPATH.RESOURCES so the Action cost UI can special-case these while
 * still allowing arbitrary custom resource costs via `cost.custom`.
 * @type {string[]}
 */
WILDPATH.ACTION_COST_RESOURCES = ["action", "bonus", "reaction", "movement"];

/* -------------------------------------------- */
/*  Action Economy                               */
/* -------------------------------------------- */

/**
 * Built-in economy capability identifiers. Custom resources may advertise these capabilities
 * or provide their own new capability strings; this is deliberately not a closed enum.
 * @type {Record<string, string>}
 */
WILDPATH.ECONOMY_CAPABILITIES = {
  action: "action",
  bonusAction: "bonus-action",
  reaction: "reaction",
  movement: "movement",
  legendaryAction: "legendary-action",
  lairAction: "lair-action",
  temporaryHitPoints: "temporary-hit-points"
};

/**
 * Built-in spendable economy resource definitions. The pure economy service accepts these
 * definitions plus arbitrary custom definitions with the same shape.
 * @type {Record<string, object>}
 */
WILDPATH.ECONOMY_RESOURCES = {
  "economy.action": {
    label: "WILDPATH.RESOURCES.Action",
    category: "action",
    unit: "uses",
    paymentCapabilities: ["action"],
    refreshPolicies: ["turnStart"]
  },
  "economy.bonus-action": {
    label: "WILDPATH.RESOURCES.BonusAction",
    category: "bonus-action",
    unit: "uses",
    paymentCapabilities: ["bonus-action"],
    refreshPolicies: ["turnStart"]
  },
  "economy.reaction": {
    label: "WILDPATH.RESOURCES.Reaction",
    category: "reaction",
    unit: "uses",
    paymentCapabilities: ["reaction"],
    refreshPolicies: ["turnStart"]
  },
  "economy.movement": {
    label: "WILDPATH.RESOURCES.Movement",
    category: "movement",
    unit: "movement",
    paymentCapabilities: ["movement"],
    refreshPolicies: ["turnStart"]
  },
  "economy.legendary-action": {
    label: "WILDPATH.RESOURCES.LegendaryAction",
    category: "legendary-action",
    unit: "points",
    paymentCapabilities: ["legendary-action"],
    refreshPolicies: ["turnStart"]
  },
  "economy.lair-action": {
    label: "WILDPATH.RESOURCES.LairAction",
    category: "lair-action",
    unit: "uses",
    paymentCapabilities: ["lair-action"],
    refreshPolicies: ["roundStart"]
  },
  "economy.temporary-hit-points": {
    label: "WILDPATH.RESOURCES.TemporaryHitPoints",
    category: "temporary-hit-points",
    unit: "points",
    paymentCapabilities: ["temporary-hit-points"],
    refreshPolicies: []
  }
};

/* -------------------------------------------- */
/*  Movement Measurement                         */
/* -------------------------------------------- */

WILDPATH.MOVEMENT_MEASUREMENT_MODES = {
  distance: "distance",
  fields: "fields"
};

WILDPATH.DEFAULT_MOVEMENT_MEASUREMENT_MODE = "distance";
