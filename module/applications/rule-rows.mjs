import {ARMOR_CLASS_KINDS, AURA_KINDS, AURA_ONLY, CAP_RESOURCES, CREATURE_PREDICATES, CREATURE_TYPE_IDS, MOVEMENT_MODES, OFFER_CHANGES, OFFERS_BEFORE, PROFICIENCY_ROW_LEVELS, ROLL_OUTCOMES, RULE_KINDS,
  WHILE_PREDICATES, offerSides, onHealing, ruleDomains,
  rulesToRows} from "../helpers/rule-builder.mjs";
import {alignmentKey} from "../helpers/creature-facts.mjs";
import {ATTACK_KINDS, EVERY_UNITS, TRIGGER_MOMENTS, TRIGGER_PLACES} from "../helpers/trigger-builder.mjs";
import {CUSTOM_EFFECT_DURATION_UNITS, CUSTOM_EFFECT_EXPIRY_EVENTS} from "../helpers/action-definitions.mjs";
import {COMPEL_ATTACKS, COMPEL_MOVES, LIMITED_SENSES} from "../helpers/rule-elements.mjs";
import {SENSES} from "../helpers/senses.mjs";
import {LANGUAGES} from "../helpers/level-up.mjs";

/** The rule-rows partial, shared by the item sheet, an Action's custom effects and the effect sheet. */
export const RULE_ROWS_TEMPLATE = "systems/wildpath/templates/item/rule-rows.hbs";

const DOMAIN_KEYS = {
  attack: "attack", "attack.melee": "attackMelee", "attack.ranged": "attackRanged", "attack.weapon": "attackWeapon",
  "attack.spell": "attackSpell", save: "save", check: "check", initiative: "initiative", "dc.spell": "spellDc", "dc.feature": "featureDc", "dc.escape": "escapeDc", "defense.ac": "ac",
  "resources.health.max": "hp", "resources.movement.max": "speed", "movement.free": "freeMovement",
  "speed.dash.feet": "dashFeet", reach: "reach", "spells.prepared": "preparedSpells", breath: "breath", "reach.touch": "reachTouch",
  pushed: "pushed", "pushed.away": "pushedAway", "pushed.toward": "pushedToward",
  range: "range", "range.normal": "rangeNormal", "range.long": "rangeLong", "range.multiplier": "rangeMultiplier", ammunition: "ammunition", "defense.damageThreshold": "damageThreshold", "healing.received.ceiling": "healingCeiling", "temporaryHealth.received": "temporaryHealthReceived", "fall.ignored": "fallIgnored", "fall.glide": "fallGlide", "attunement.max": "attunementSlots", castingLevel: "castingLevel", "castingLevel.slot": "castingLevelSlot", "castingLevel.ceiling": "castingLevelCeiling", "concentration.max": "concentrationMax", damage: "damage", "damage.melee": "damageMelee",
  "damage.ranged": "damageRanged", "damage.weapon": "damageWeapon", "damage.spell": "damageSpell", attacked: "attacked",
  perceived: "perceived", passive: "passive", "passive.perception": "passivePerception", checked: "checked", "checked.insight": "checkedInsight", "check.proficient": "checkProficient", "save.death": "saveDeath", healing: "healing", "healing.spell": "healingSpell", "healing.received": "healingReceived",
  "healing.hitDie": "healingHitDie", "damage.received": "damageReceived", tool: "tool", "weapon.simple": "weaponSimple", "weapon.martial": "weaponMartial", "weapon.{item}": "weaponThis",
  "armor.light": "armorLight", "armor.medium": "armorMedium", "armor.heavy": "armorHeavy", "armor.shield": "armorShield"
};

/** The checks each target may make in a save's place, as a save choice offers them (`check:athletics`: action-builder.mts). */
export const targetChecks = () => Object.fromEntries(Object.entries({...CONFIG.WILDPATH.SKILLS, ...CONFIG.WILDPATH.ABILITIES})
  .map(([pick, {label}]) => [`check:${pick}`, game.i18n.format("WILDPATH.BUILDER.Roll.CheckOf", {name: game.i18n.localize(label)})]));

/** A statistic domain in plain words: "Melee attack rolls", "Agility saves". */
function domainLabel(domain) {
  const key = DOMAIN_KEYS[domain];
  if ( key ) return game.i18n.localize(`WILDPATH.RULES.Domain.${key}`);
  const [kind, ability] = domain.split(".");
  const skill = CONFIG.WILDPATH.SKILLS?.[ability];
  if ( skill && (kind === "check") ) return game.i18n.format("WILDPATH.RULES.Domain.checkOf", {ability: game.i18n.localize(skill.label)});
  const name = game.i18n.localize(CONFIG.WILDPATH.ABILITIES[ability]?.label ?? ability);
  return game.i18n.format(kind === "save" ? "WILDPATH.RULES.Domain.saveOf" : "WILDPATH.RULES.Domain.checkOf", {ability: name});
}

const creatureTypeKey = type => `WILDPATH.CREATURE_TYPES.${type[0].toUpperCase()}${type.slice(1)}`;

/** Which creatures a sense notices alone, or its creature is unseen by: "Undead", "those Charmed by it". */
function creatureLabel(key) {
  if ( key.startsWith("from:") ) return game.i18n.format("WILDPATH.RULES.Creature.from", {condition: game.i18n.localize(CONFIG.WILDPATH.CONDITIONS[key.slice(5)]?.name ?? key.slice(5))});
  return CREATURE_TYPE_IDS.includes(key) ? creatureTypeKey(key) : `WILDPATH.RULES.Creature.${key}`;
}

/** "the target is an Undead", for a creature type or "object". */
function targetLabel(type) {
  return game.i18n.format("WILDPATH.RULES.While.target", {type: game.i18n.localize((type === "object") ? "WILDPATH.RULES.While.object"
    : creatureTypeKey(type))});
}

/** Fold a draft's submitted rows (by index, nested under `rules`) over the rows shown. */
function overlay(rows, submitted) {
  for ( const [index, row] of Object.entries(submitted ?? {}) ) {
    const target = rows[Number(index)];
    if ( !target || !row ) continue;
    const {rules, action, ...fields} = row;
    Object.assign(target, fields);
    if ( rules ) overlay(target.rules, rules);
    // A trigger row's Action: its own fields, then its costs, damage, healing and effects by index.
    for ( const [key, value] of Object.entries((target.action && action) ?? {}) ) {
      if ( Array.isArray(target.action[key]) ) overlay(target.action[key], value);
      else if ( key === "roll" ) Object.assign(target.action.roll, value);
      else target.action[key] = value;
    }
  }
}

const options = (values, prefix) => Object.fromEntries(values.map(value => [value, `${prefix}${value || "Always"}`]));
/** Choices with an empty first one (`<prefix>NotSet`). */
const optional = (values, prefix) => ({"": `${prefix}NotSet`, ...options(values, prefix)});
/** A stored value its choices do not list is still one of them: a select without it would post its first. */
const keep = (map, value) => ((value && !(value in map)) ? {...map, [value]: value} : map);

/** Whose rolls a test offer may change, or null where there is no choice (offerSides). */
const offerSideChoices = change => {
  const sides = offerSides(change);
  const prefix = OFFERS_BEFORE.includes(change) ? "WILDPATH.RULES.Offer.SideBefore." : "WILDPATH.RULES.Offer.Side.";
  return (sides.length < 2) ? null : Object.fromEntries(sides.map(side => [side, side ? `${prefix}${side}` : "WILDPATH.RULES.Offer.Side.Own"]));
};

/**
 * What the rule-rows partial needs for a list of RuleElements: rows named `<prefix>.<index>.<field>`, with errors
 * found under `<field>.<index>.<field>`, and the shared choices. `list` tells the add and remove buttons which list
 * they edit; `draft` holds rows typed but not saved. `ownAction`: they are an Action Item's, which a reaction can use.
 * `ownAttack`: they are an Item's that attacks, or gear's, which a hit can be asked to be with. `gear`: gear's; `attunes`: gear's that needs attunement. `stages`: the names of those its Item grows through.
 */
export function ruleRowsContext(ruleElements, {prefix, field=prefix, list, errors=[], draft=null, editable=true, ownAction=false, ownAttack=false, gear=false, attunes=false, stages=[]}) {
  const abilities = Object.keys(CONFIG.WILDPATH.ABILITIES);
  const rows = rulesToRows(ruleElements, {abilities});
  if ( draft ) overlay(rows, draft);
  const errorText = Object.fromEntries(errors.map(error => [error.field,
    game.i18n.format(`WILDPATH.BUILDER.Formula.${error.key}`, error.data)]));
  // "This weapon" is the gear the rule is on: on anything else it names nothing, and only one already set shows it.
  const domains = Object.fromEntries(RULE_KINDS.map(kind => [kind, Object.fromEntries(ruleDomains(kind, abilities).filter(domain => gear || (domain !== "weapon.{item}") || rows.some(row => row.appliesTo === domain))
    .map(domain => [domain, domainLabel(domain)]))]));
  const conditionNames = Object.fromEntries(Object.entries(CONFIG.WILDPATH.CONDITIONS).map(([key, condition]) => [key, condition.name ?? key]));
  const conditions = {"": "WILDPATH.RULES.While.Always",
    ...Object.fromEntries(Object.keys(WHILE_PREDICATES).map(key => [key, key.startsWith("@target:") ? targetLabel(key.slice("@target:".length))
      : key.startsWith("@stage:") ? game.i18n.format("WILDPATH.RULES.While.stage", {stage: stages[key.split(":")[1] - 1] ?? key.split(":")[1]})
      : key.startsWith("@targetAligned:") ? game.i18n.format("WILDPATH.RULES.While.targetAligned", {alignment: game.i18n.localize(alignmentKey(key.split(":")[1]))})
      : `WILDPATH.RULES.While.${key.slice(1)}`])), ...conditionNames};
  /** What a trigger row shows beside its fields: the choices its moment has, and its Action's rows. */
  const triggerView = (row, name, key, at, inAura) => {
    const moment = TRIGGER_MOMENTS[row.when];
    // An effect's own ending reaches only the effect's rules, gear going on only the gear's.
    const own = (list === "item") && (at.length === 1);
    const only = {ended: !own && !inAura, every: !inAura, hour: !inAura, equipped: own && gear, attuned: own && attunes};
    const moments = Object.keys(TRIGGER_MOMENTS).filter(when => (only[when] ?? true) || (row.when === when));
    const action = `${name}.action`;
    const field = `${key}.action`;
    const lines = section => (row.action?.[section] ?? []).map((line, index) => ({...line, field: `${action}.${section}.${index}`, isNew: !line.id,
      invalid: Boolean(errorText[`${field}.${section}.${index}.formula`])}));
    return {
      name: action,
      moments: options(moments, "WILDPATH.RULES.Trigger.When."), momentLabel: `WILDPATH.RULES.Trigger.When.${row.when}`,
      isAttack: moment.attack === true,
      attackKinds: {"": "WILDPATH.RULES.Trigger.Attack.Any", ...options(ATTACK_KINDS, "WILDPATH.RULES.Trigger.Attack."),
        ...((moment.event === "action.received") ? {"": "WILDPATH.RULES.Trigger.Attack.AnyAction", spell: "WILDPATH.RULES.Trigger.Attack.AnySpell"} : {})},
      takesTypes: moment.types === true, takesDamage: Boolean(moment.damage), isInterval: moment.every === true, isRound: moment.rounds === true, isHour: moment.at === true, isPool: moment.pool === true,
      canUseOwn: (moment.kind === "reaction") && (row.own || (ownAction && (at.length === 1))), isReaction: moment.kind === "reaction",
      canNameThis: Boolean(moment.mine) && (row.withThis || (ownAttack && (at.length === 1))),
      while: keep({"": "WILDPATH.RULES.While.Always",
        ...(moment.kind === "reaction" ? {} : Object.fromEntries(Object.keys(TRIGGER_PLACES).map(place => [place, conditions[place]]))), ...conditionNames}, row.while),
      who: options(moment.who, "WILDPATH.RULES.Trigger.Who."), reaches: ["others", "enemies"].includes(row.who),
      saves: keep({"": "WILDPATH.RULES.Trigger.NoSave", ...Object.fromEntries(abilities.map(ability => [ability, CONFIG.WILDPATH.ABILITIES[ability].label])), ...targetChecks()},
        row.action?.roll.saveAbility),
      success: keep(options(["half", "none", "full"], "WILDPATH.BUILDER.Roll.Success."), row.action?.roll.onSuccess),
      hasDamage: row.action?.damage.length > 1,
      dcInvalid: Boolean(errorText[`${field}.roll.dc`]),
      costs: lines("costs"), damage: lines("damage"), healing: lines("healing"),
      effects: lines("effects").map((line, index) => ({...line, isCondition: line.kind === "condition", isEffect: line.kind === "effect",
        readOnly: !["", "condition", "effect"].includes(line.kind), conditions: keep(conditionNames, line.conditionId),
        path: [...at, index].join("."),
        rules: line.kind === "effect" ? view(line.rules, `${action}.effects.${index}.rules`, `${field}.effects.${index}.rules`, [...at, index]) : []})),
      // Its own mistakes; an effect's rules show theirs on their rows.
      errors: Object.entries(errorText).filter(([at]) => at.startsWith(`${field}.`) && !at.includes(".rules.", field.length)).map(([, text]) => text)
    };
  };
  const kinds = options(RULE_KINDS, "WILDPATH.RULES.Kind.");
  const auraOnly = {"": "WILDPATH.RULES.Only.Anyone", ...Object.fromEntries(Object.keys(AURA_ONLY).map(key => [key, `WILDPATH.RULES.Only.${key.slice(1)}`])), ...conditionNames};
  // Every other kind is read from a creature's own owners, so an aura's rules can't be one.
  const nestedKinds = options(AURA_KINDS, "WILDPATH.RULES.Kind.");
  const owner = list;
  const view = (list, namePrefix, fieldPrefix, path, inAura=false) => list.map((row, index) => {
    const name = `${namePrefix}.${index}`;
    const key = `${fieldPrefix}.${index}`;
    const at = [...path, index];
    return {
      ...row, name, path: at.join("."),
      // One an aura already holds stays its kind: a select without it would post its first.
      kinds: (inAura && !(row.kind in nestedKinds)) ? {...nestedKinds, [row.kind]: kinds[row.kind]} : inAura ? nestedKinds
        // A compulsion is an effect's: on an Item it does nothing (foundry-v14-fear.mts).
        : ((owner === "item") && (row.kind !== "compel")) ? Object.fromEntries(Object.entries(kinds).filter(([kind]) => kind !== "compel")) : kinds,
      isOther: row.kind === "other", isBonus: row.kind === "bonus", isRollMode: row.kind === "rollMode",
      isDamageTypes: ["resistance", "immunity", "vulnerability"].includes(row.kind),
      isProficiency: row.kind === "proficiency", isTool: row.appliesTo === "tool",
      isConditions: row.kind === "conditionImmunity", isSpeed: row.kind === "speed", isFlight: row.mode === "fly", isSense: row.kind === "sense", isUnseen: row.kind === "unseen",
      takesCreature: (row.kind === "unseen") || ((row.kind === "sense") && LIMITED_SENSES.includes(row.sense)),
      isLanguage: row.kind === "language", isResource: row.kind === "resource",
      isExtraDamage: row.kind === "extraDamage", isForbid: row.kind === "forbid", isAura: row.kind === "aura", isAbilityScore: row.kind === "abilityScore",
      isTrigger: row.kind === "trigger", t: row.kind === "trigger" ? triggerView(row, name, key, at, inAura) : null,
      isTestOffer: row.kind === "testOffer",
      offer: row.kind === "testOffer" ? {adds: row.offerChange === "add", sets: row.offerChange === "setNatural",
        spends: Boolean(row.offerPool) && (row.offerChange === "add"), sides: offerSideChoices(row.offerChange),
        noAttack: row.offerChange === "succeed", after: !OFFERS_BEFORE.includes(row.offerChange), changes: keep(options(OFFER_CHANGES, "WILDPATH.RULES.Offer.Change."), row.offerChange)} : null,
      isCompel: row.kind === "compel", compelBands: ["within", "outside"].includes(row.compelMove), compelMarked: row.compelAnchor === "condition",
      compelAnchors: (row.compelMove && (row.compelMove !== "random")) || (row.compelAttack === "anchor"),
      isAttunement: row.kind === "attunement", isAttunementGroup: row.kind === "attunementGroup", isUnremovable: row.kind === "unremovable",
      isControlCreature: row.kind === "controlCreature", isCompanionLimit: row.kind === "companionLimit",
      takesGroup: (row.kind === "bonus") && (row.appliesTo === "attunement.max"),
      // A Trigger does not wait for attunement by itself, unlike every other rule.
      attunements: ((attunes && (at.length === 1) && !["attunement", "attunementGroup"].includes(row.kind)) || row.attunement)
        ? keep({"": `WILDPATH.RULES.Attunement.${row.kind === "trigger" ? "any" : "attuned"}`,
          ...(((row.kind === "trigger") && (row.attunement !== "any")) ? {} : {any: "WILDPATH.RULES.Attunement.any"}), unattuned: "WILDPATH.RULES.Attunement.unattuned"}, row.attunement) : null,
      creatureTypes: (row.kind === "creatureType") ? keep(Object.fromEntries(CREATURE_TYPE_IDS.map(type => [type, creatureTypeKey(type)])), row.creatureType) : null,
      scoreAdds: row.scoreMode === "add",
      isLight: row.kind === "light", isCap: row.kind === "cap", isArmorClass: row.kind === "armorClass", isRollOutcome: row.kind === "rollOutcome",
      isTagged: ["unaffected", "allow"].includes(row.kind), isAllow: row.kind === "allow",
      capChoices: row.kind === "cap" ? CAP_RESOURCES.map(id => ({id, label: `WILDPATH.RULES.Cap.${id}`, on: row.caps[id]})) : [],
      // Healing's `maximum` is all its dice: no number and no types beside it.
      o: ((row.kind === "rollOutcome") && onHealing(row.appliesTo)) ? {} : (ROLL_OUTCOMES[row.outcome] ?? {}), canForce: row.outcome === "damage-types",
      hasAppliesTo: ["bonus", "rollMode", "extraDamage", "proficiency"].includes(row.kind) || ((row.kind === "rollOutcome") && !row.outcomeReadOnly),
      // One stored that an aura does not reach stays its choice: a select without it would post its first.
      appliesToChoices: ((row.kind === "rollOutcome") || inAura) ? Object.fromEntries([...new Set([
        ...ruleDomains(row.kind, abilities, row.outcome, {inAura}), ...(row.appliesTo ? [row.appliesTo] : [])])]
        .map(domain => [domain, domainLabel(domain)])) : (domains[row.kind] ?? {}),
      // An effect's own status (a feature's "raging") is no condition listed.
      whileChoices: keep(Object.fromEntries(Object.entries(conditions).filter(([key]) => !(key in WHILE_PREDICATES) || (key === row.while)
        || (row.whiles.includes(key) && !(key.startsWith("@stage:") && (key.split(":")[1] > stages.length))))),
        row.while),
      errors: {amount: errorText[`${key}.amount`], maximum: errorText[`${key}.maximum`], formula: errorText[`${key}.formula`],
        offerAmount: errorText[`${key}.offerAmount`], offerNatural: errorText[`${key}.offerNatural`],
        outcomeNumber: errorText[`${key}.outcomeNumber`], limitChallenge: errorText[`${key}.limitChallenge`],
        regainShort: errorText[`${key}.regainShort`], regainLong: errorText[`${key}.regainLong`]},
      onlyChoices: row.kind === "aura" ? keep(auraOnly, row.only) : null,
      rules: row.kind === "aura" ? view(row.rules, `${name}.rules`, `${key}.rules`, at, true) : []
    };
  });
  return {
    rows: view(rows, prefix, field, []),
    ctx: {
      list, editable, kinds, nestedKinds,
      modifierTypes: Object.fromEntries(Object.entries(CONFIG.WILDPATH.MODIFIER_TYPES).map(([key, type]) => [key, type.label])),
      proficiencyLevels: options(PROFICIENCY_ROW_LEVELS, "WILDPATH.RULES.Proficiency."),
      modes: options(["advantage", "disadvantage"], "WILDPATH.RULES.Mode."),
      movementModes: options(MOVEMENT_MODES, "WILDPATH.RULES.Movement."),
      senses: options(SENSES, "WILDPATH.SENSES."),
      creatures: Object.fromEntries(Object.keys(CREATURE_PREDICATES).map(key => [key, creatureLabel(key)])),
      sensed: {"": "WILDPATH.RULES.Creature.any", ...Object.fromEntries(Object.keys(CREATURE_PREDICATES).map(key => [key, creatureLabel(key)]))},
      compelMoves: options(["", ...COMPEL_MOVES], "WILDPATH.RULES.Compel.Move."), compelAttacks: options(["", ...COMPEL_ATTACKS], "WILDPATH.RULES.Compel.Attack."),
      compelFrom: options(["", "nearest", "condition"], "WILDPATH.RULES.Compel.Anchor."),
      languages: options([...LANGUAGES.standard, ...LANGUAGES.rare, "any", "beasts", "telepathy"], "WILDPATH.LANGUAGES."),
      recovery: options(CONFIG.WILDPATH.RESOURCE_RECOVERY, "WILDPATH.RULES.Recovery."),
      affects: options(["allies", "enemies", "all"], "WILDPATH.RULES.Affects."),
      abilities: Object.fromEntries(Object.entries(CONFIG.WILDPATH.ABILITIES).map(([key, ability]) => [key, ability.label])),
      groupModes: options(["shares", "single", ""], "WILDPATH.RULES.AttuneGroup."),
      attuneAbilities: {"": "", ...Object.fromEntries(Object.entries(CONFIG.WILDPATH.ABILITIES).map(([key, ability]) => [key, ability.label]))},
      scoreModes: options(["upgrade", "add", "downgrade", "override"], "WILDPATH.RULES.ScoreMode."),
      armorKinds: options(ARMOR_CLASS_KINDS, "WILDPATH.RULES.ArmorKind."),
      outcomes: options(Object.keys(ROLL_OUTCOMES), "WILDPATH.RULES.Outcome."),
      conditions,
      intervals: options(EVERY_UNITS, "WILDPATH.BUILDER.Units."),
      effectKinds: {"": "WILDPATH.RULES.Trigger.NoEffect", ...options(["condition", "effect"], "WILDPATH.BUILDER.Effects.")},
      durationUnits: optional(CUSTOM_EFFECT_DURATION_UNITS, "WILDPATH.BUILDER.Units."),
      expiry: optional(CUSTOM_EFFECT_EXPIRY_EVENTS, "WILDPATH.BUILDER.Expiry."),
      // In this order ("No recharge" first): an object would list its number keys first.
      recharge: [{value: "", label: game.i18n.localize("WILDPATH.RULES.Recharge.None")}, ...[6, 5, 4, 3, 2].map(value => ({value,
        label: value === 6 ? game.i18n.localize("WILDPATH.RULES.Recharge.Six") : game.i18n.format("WILDPATH.RULES.Recharge.From", {value})}))]
    }
  };
}

/** Where a rule-row button points: the list's aura path (`"2"` is rule 2's own rules) and, to remove, the index. */
export function ruleButtonPath(target) {
  const path = String(target.dataset.path ?? "").split(".").filter(part => part !== "").map(Number);
  return {list: target.dataset.list, path};
}
