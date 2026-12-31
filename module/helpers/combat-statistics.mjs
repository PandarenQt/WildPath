import {combineRollModes, ROLL_MODES} from "./rolls.mjs";
import {WILDPATH} from "../config.mjs";
import {evaluateValueExpression, selectTableRows, warnUnknownAbility} from "./value-expressions.mjs";
import {PROFICIENCY_LEVELS} from "./rule-elements.mjs";
import {itemCounts, workingEnchantmentKeys} from "./effect-sources.mjs";
import {toolProficiencyLevels} from "./predicates.mjs";
import {firedAmmunition} from "../adapters/foundry-v14-ammunition.mjs";
import {clonePlain, finiteNumber, normalizeArray, stringOrDefault, stringOrNull, uniqueStrings} from "./values.mjs";

/**
 * Snapshot actor combat statistics into plain data for staged action resolution.
 * Persisted Actor data provides the base value; `WildPathActor#getStatistic(domain)` contributes
 * derived modifiers and provenance without letting pure resolvers read live Foundry Documents.
 */

/**
 * Resolve an Actor defense such as Armor Class.
 * @param {object} actor
 * @param {string} [defenseKey="ac"]
 * @param {object} [options]
 * @param {object} [options.context]  What else its rules see: where it stands (sunlightContext, environmentContext).
 * @param {string[]} [options.tags]  The attack's tags, for a bonus against some attacks only (an Arrow-Catching Shield's
 *   `tagsAny: ["ranged"]`); without them (the sheet) such a bonus is left out.
 * @returns {{value: number, slug: string, source: object}|null}
 */
export function resolveActorDefense(actor, defenseKey="ac", {tags=[], context={}}={}) {
  if ( !actor ) return null;
  const key = stringOrDefault(defenseKey, "ac");
  const base = finiteNumber(actor.system?.defenses?.[key]?.value);
  // A typed AC wins (maintainer, 2026-10-15); a blank one is the creature's best way of working it out (2024).
  const ac = ((key === "ac") && (base == null)) ? (bestArmorClass(actor)?.value ?? null) : base;
  const statistic = resolveActorStatisticModifier(actor, [`defense.${key}`, key], {tags, context});
  const modifier = statistic.known ? statistic.value : null;
  const total = ac == null && modifier == null ? null : (ac ?? 0) + (modifier ?? 0);
  // A floor (Barkskin's 17) once its bonuses are in.
  const floors = (key === "ac") && (total != null)
    ? (actor.getArmorClasses?.() ?? []).filter(formula => formula.minimum).map(formula => formula.value) : [];
  const value = floors.length ? Math.max(total, ...floors) : total;
  if ( value == null ) return null;
  return {
    value,
    slug: key,
    source: {
      type: "actor-combat-statistic",
      actorId: actor.id ?? actor.actorId ?? null,
      actorRef: actor.uuid ?? (actor.id ? `Actor.${actor.id}` : null),
      statisticKey: key,
      base: ac,
      modifier,
      statistic: statistic.trace ?? null
    }
  };
}

/** The best of a creature's ways to work out its AC (`getArmorClasses`): the armor it wears, else its unarmored ways; null for none. */
export function bestArmorClass(actor) {
  const formulas = (actor.getArmorClasses?.() ?? []).filter(formula => !formula.minimum);
  const worn = formulas.filter(formula => formula.armor);
  const counted = worn.length ? worn : formulas;
  return counted.reduce((best, formula) => ((best && (best.value >= formula.value)) ? best : formula), null);
}

/* -------------------------------------------- */

/**
 * Whether a creature is proficient with an attack: the attack's own `proficient`, and for a weapon (`attack.weapon`,
 * G8) of a creature with weapon training, that training naming its category (`martial`) or the weapon itself. A
 * creature without weapon training (a stat block) keeps what the attack says. `tags`: the attack's (attackTags), whose
 * `weapon:<id>` let a rule name one weapon of its creature's by its Item (`weapon.<Item id>`: Pact of the Blade).
 */
export function attackProficient(actor, attack, tags=[]) {
  if ( attack?.proficient !== true ) return false;
  const trained = actor?.system?.training?.weapons ?? [];
  const weapon = attack.weapon;
  if ( !weapon || !trained.length || trained.includes(weapon.category) || (!!weapon.base && trained.includes(weapon.base)) ) return true;
  // A rule's too (`Proficiency` on `weapon.martial`, `weapon.<weapon>` or its Item's id); a weapon proficiency is whole or none.
  const own = tags.filter(tag => tag.startsWith("weapon:")).map(tag => tag.slice("weapon:".length));
  return (actor.getProficiencies?.([weapon.category, weapon.base, ...own].filter(Boolean).map(name => `weapon.${name}`)) ?? [])
    .some(entry => entry.level !== "half");
}

/**
 * Resolve the attack statistic declared by an ActionDefinition into a roll modifier snapshot.
 * Every matching domain stacks (`attack.weapon` + `attack.melee` + `attack`); which modifiers apply is
 * decided by their source and predicate (see `WildPathActor#getStatistic`).
 * @param {object} actor
 * @param {object} attack
 * @param {object} [options]
 * @param {object|null} [options.item]  The Action Item making the attack (its own modifiers apply).
 * @param {string[]} [options.tags]     The Action's tags; the attack type is added.
 * @param {object} [options.context]    What a Modifier's predicate sees of this attack (`attack.allyNearTarget`, `inSunlight`).
 * @returns {{key: string, domain: string, modifier: number, totalModifier: number, source: object}|null}
 */
export function resolveActorAttackStatistic(actor, attack={}, {item=null, tags=[], context={}}={}) {
  if ( !actor || !attack ) return null;
  // A bonus of its own (a Spell Scroll's: +5 to +11 by the spell's level) replaces its creature's ability and proficiency.
  // What changes the attack roll (`attack`: Bless, Exhaustion; `attack.spell`: a Wand of the War Mage) still counts, but
  // `attack.spell` not on a held spell, whose bonus has its storer's in it (withCasterNumbers).
  const fixed = Number(attack.fixedBonus);
  if ( (attack.fixedBonus != null) && Number.isFinite(fixed) ) {
    const spell = (attack.statistic === "spell") && !item?.system?.definition?.held;
    const any = resolveActorStatisticModifier(actor, [spell ? "attack.spell" : null, attack.type ? `attack.${attack.type}` : null, "attack"],
      {item, context, tags: uniqueStrings([attack.type, ...tags])});
    const total = fixed + (any.value ?? 0);
    return {key: "fixed", domain: "attack", modifier: total, totalModifier: total, dice: any.dice ?? [], ability: null, abilityModifier: 0, proficiency: 0,
      spell: isSpellAttack(attack, tags), source: {type: "fixed-attack-bonus", actorId: actor.id ?? null, value: fixed, statistic: any.trace}};
  }
  const key = stringOrNull(attack.statistic);
  if ( !key && !attack.ability ) return null;
  const domains = uniqueStrings([
    key?.includes(".") ? key : null,
    key ? `attack.${key}` : null,
    key,
    attack.type ? `attack.${attack.type}` : null,
    "attack"
  ]);
  // Its ability is among its tags too (Pact of the Blade: Presence in place of Might or Agility).
  const ability = attackAbility(actor, attack, {tags});
  const statistic = resolveActorStatisticModifier(actor, domains, {item, context, tags: uniqueStrings([attack.type, ...tags, ability])});
  const abilityModifier = actorAbilityModifier(actor, ability);
  if ( abilityModifier == null ) warnUnknownAbility(ability, actor?.system?.abilities);
  if ( !statistic.known && (abilityModifier == null) ) return null;
  // 2024: the proficiency bonus joins only an attack the creature is proficient with (maintainer decision).
  const proficiency = attackProficient(actor, attack, tags) ? actorProficiencyBonus(actor) : 0;
  const total = (statistic.value ?? 0) + (abilityModifier ?? 0) + proficiency;
  return {
    key,
    domain: statistic.domain ?? domains[0] ?? null,
    modifier: total,
    totalModifier: total,
    dice: statistic.dice ?? [],
    ability,
    abilityModifier,
    proficiency,
    spell: isSpellAttack(attack, tags),
    source: {
      type: "actor-combat-statistic",
      actorId: actor.id ?? actor.actorId ?? null,
      actorRef: actor.uuid ?? (actor.id ? `Actor.${actor.id}` : null),
      statisticKey: key,
      statistic: statistic.trace ?? null
    }
  };
}

/* -------------------------------------------- */

/**
 * A creature's damage bonus for an Action: every Modifier on `damage.<weapon|spell>`, `damage.<melee|ranged>` and
 * `damage` (all stack, as attack domains do). Its predicates see the attack type, the Action's tags and the attack's
 * ability (`{tagsAny: ["might"]}` is "attacks using Might").
 */
export function resolveActorDamageStatistic(actor, attack=null, {item=null, tags=[], context={}}={}) {
  const statistic = resolveActorStatisticModifier(actor, damageDomains(attack, tags), {item, context, tags: uniqueStrings([attack?.type, ...tags])});
  return statistic.known ? {domain: statistic.domain, totalModifier: statistic.value, trace: statistic.trace} : null;
}

/** The damage domains of an Action: `damage.<weapon|spell>`, `damage.<melee|ranged>` and `damage`. */
function damageDomains(attack, tags=[]) {
  const kind = attack?.statistic ?? (tags.includes("spell") ? "spell" : null);
  return [kind ? `damage.${kind}` : null, attack?.type ? `damage.${attack.type}` : null, "damage"].filter(Boolean);
}

/**
 * A feature's `flags.wildpath.damageTwice` read as `{tagsAll, once}`: `true` (the stored shape) is a weapon attack's,
 * once a turn. `tagsAll` can only narrow among weapon attacks: it rolls the weapon's own die twice. Null when unset.
 */
function damageTwiceSpec(flag) {
  if ( flag === true ) return {tagsAll: ["weapon"], once: "turn"};
  if ( !flag || (typeof flag !== "object") ) return null;
  return {tagsAll: Array.isArray(flag.tagsAll) ? flag.tagsAll.map(String) : ["weapon"], once: flag.once === null ? null : "turn"};
}

/** The key a feature's `damageTwice` use is recorded under: the feature's own, so two never share one use. */
function damageTwiceKey(item) {
  return `${item.id ?? item.uuid ?? "owner"}-damageTwice`.replace(/\./g, "_");
}

/** The key a once-per-turn rule is recorded under: its owner and its own id (no dots: Foundry would nest them). */
function onceKey(entry) {
  const owner = entry.source?.parent ?? entry.source ?? {};
  return `${owner.id ?? owner.uuid ?? "owner"}-${entry.id}`.replace(/\./g, "_");
}

/**
 * 2024 advantage and disadvantage on an attack roll: the attacker's own (`attack`, `attack.<weapon|spell>`,
 * `attack.<type>`, `attack.<ability>` for the ability it uses, the Action's `item` included) and the target's on attacks against it (`attacked`,
 * `attacked.<type>`), combined so any of each cancel. `context` is what their predicates see:
 * `{attack: {type, adjacent, fromTarget}, tags}`, the tags its damage rules see (attackTags).
 */
export function attackRollMode(attacker, target, options={}) {
  return combineRollModes(attackRollModeSources(attacker, target, options));
}

/**
 * `sources` of Advantage and Disadvantage less those a `no-advantage` or `no-disadvantage` takes away. `readers` each give a
 * creature's RollOutcomes on the roll's domains, asked once per source with the facts its predicate may name it by
 * (`advantage.id`, `disadvantage.id`: the id of the RollMode rule giving it, "prone.own-attacks", "close-combat").
 */
export function keptRollModes(sources, ...readers) {
  return sources.filter(source => {
    const mode = source?.mode ?? source;
    return !["advantage", "disadvantage"].includes(mode) || !readers.some(read => (read({[mode]: {id: source?.id ?? null}}) ?? [])
      .some(outcome => outcome.outcome === `no-${mode}`));
  });
}

/**
 * Each source of an attack's Advantage or Disadvantage, the attacker's and the target's, before they combine. Those a
 * `no-advantage` or a `no-disadvantage` of either (`attack`, `attacked`: Elusive) takes away are left out.
 */
export function attackRollModeSources(attacker, target, {type=null, statistic=null, item=null, ability=null, context={}}={}) {
  const domains = [...attackDomains({statistic, type}), ...(ability ? [`attack.${ability}`] : [])];
  const against = ["attacked", `attacked.${type}`];
  return keptRollModes([
    ...(attacker?.getRollModes?.(domains, {item, context}) ?? []),
    ...(target?.getRollModes?.(against, {context}) ?? [])
  ], facts => attacker?.getRollOutcomes?.(domains, {item, context: {...context, ...facts}}),
  facts => target?.getRollOutcomes?.(against, {context: {...context, ...facts}}));
}

/** The domains an attack's d20 outcomes and roll modes are read on: `attack`, `attack.<weapon|spell>` and `attack.<melee|ranged>`. */
function attackDomains(attack) {
  return ["attack", `attack.${attack?.statistic ?? "weapon"}`, ...(attack?.type ? [`attack.${attack.type}`] : [])];
}

/**
 * What a rule changes of when the attacker's hits are critical, as the attack's `{policy}`: `criticalHitThreshold` (its
 * critical range), `criticalOnDoubles` (its two d20s show the same number) and `criticalMargin` (it hits by that much or
 * more), else nothing.
 */
function criticalPolicy(actor, attackDefinition, context) {
  const outcomes = actor?.getRollOutcomes?.(attackDomains(attackDefinition), {context}) ?? [];
  const ranges = outcomes.filter(outcome => outcome.outcome === "critical-range");
  const margins = outcomes.filter(outcome => outcome.outcome === "critical-on-margin").map(outcome => outcome.margin);
  const more = {...(outcomes.some(outcome => outcome.outcome === "critical-on-doubles") ? {criticalOnDoubles: true} : {}),
    ...(margins.length ? {criticalMargin: Math.min(...margins)} : {})};
  if ( !ranges.length ) return Object.keys(more).length ? {policy: more} : {};
  // The lowest set threshold (20 without one), less every widening (Improved and Superior Critical: 1 each, 18-20).
  const thresholds = ranges.map(outcome => Number(outcome.threshold)).filter(Number.isFinite);
  const widened = ranges.reduce((total, outcome) => total + (Number(outcome.widen) || 0), 0);
  return {policy: {criticalHitThreshold: Math.max(2, Math.min(20, ...thresholds) - widened), ...more}};
}

/**
 * Whether an attack on `target` has `wanted`: its target's own (`attacked`: Paralyzed or Unconscious, within 5 ft), or its
 * `attacker`'s (`attack`) with this Action's attack (`definition`, its `item`), whose predicate sees the target too.
 */
function forcesOutcome(wanted, target, {type=null, context={}, attacker=null, definition=null, item=null}) {
  const forced = outcomes => (outcomes ?? []).some(outcome => outcome.outcome === wanted);
  return forced(target?.getRollOutcomes?.(["attacked", `attacked.${type}`], {context}))
    || (Boolean(definition?.attack) && forced(attacker?.getRollOutcomes?.(attackDomains(definition.attack),
      {item, context: {...context, tags: dealingTags(attacker, definition, item)}})));
}

/**
 * What the rules of `target` or its attacker make of an attack on it, as its per-target outcome: `automatic-miss`,
 * else `no-critical`, else `critical-on-hit`, else null.
 */
export function attackForcedOutcome(target, options={}) {
  return ["automatic-miss", "no-critical", "critical-on-hit"].find(outcome => forcesOutcome(outcome, target, options)) ?? null;
}

/**
 * A weapon's Actions among its holder's `items`, `item` first: the top-level weapon Actions converted from the same source
 * (Spear, Spear (Thrown) and Spear (Two-Handed)) are one object. Of two Spears the first has the first of each form (by
 * definition id, which a renamed one keeps), the second the second. When one lacks a form (made before its two-handed attack
 * was one), each starts where a form comes again: a weapon's attacks are created together. `item` alone when gear grants
 * it: the gear is the weapon.
 */
export function weaponForms(item, items) {
  const source = item?.flags?.wildpath?.source?.id;
  const isMode = each => (each?.type === "action") && !each.flags?.wildpath?.grantedBy && (each.flags?.wildpath?.source?.id === source)
    && each.system?.definition?.attack?.weapon?.category;
  if ( !source || !isMode(item) ) return [item];
  const formOf = each => each.system.definition.id ?? each.name;
  const modes = [...(items ?? [])].filter(isMode);
  const copies = Object.values(Object.groupBy(modes, formOf));
  let weapon;
  if ( copies.every(entries => entries.length === copies[0].length) ) {
    const place = copies.find(entries => formOf(entries[0]) === formOf(item))?.findIndex(each => each.id === item.id);
    weapon = copies.map(entries => entries[place]);
  } else {
    // shortcut: a one-form weapon before one that lost that form reads as one weapon; link a weapon's attacks when made if that
    // comes up.
    const weapons = [];
    for ( const each of modes ) {
      if ( !weapons.length || weapons.at(-1).some(other => formOf(other) === formOf(each)) ) weapons.push([]);
      weapons.at(-1).push(each);
    }
    weapon = weapons.find(entries => entries.some(each => each.id === item.id));
  }
  return [item, ...(weapon ?? []).filter(each => each && (each.id !== item.id))];
}

/** The Item an Action is made with: a weapon action's (weapon-actions.mts) is the weapon whose Action it names, any other's itself. */
export const weaponUsed = (actor, used) => (used?.weaponItem && [...(actor?.items ?? [])].find(each => each?.id === used.weaponItem)) || used;

/**
 * What an attack answers to in its rules' predicates (`tags`, `@melee`, `weapon:<id>`): its Action's tags, its type and
 * ability, and its weapon, kind, properties, bindings and ammunition. Its roll mode, damage and outcome rules all see these.
 */
export function attackTags(actor, definition, {item: used=null, ability=null}={}) {
  const attack = definition?.attack ?? null;
  const item = weaponUsed(actor, used);
  // A weapon's attack names its weapon (`weapon:<id>`, the gear granting it), so a rule can reach that weapon alone
  // (Magic Weapon's chosen weapon).
  const weaponId = (attack?.weapon && item) ? (item.flags?.wildpath?.grantedBy ?? item.id) : null;
  // ... and its other forms (weaponForms), as what is put on the Longsword reaches its two-handed attack.
  const weaponFormIds = weaponId ? weaponForms(item, actor?.items).slice(1).map(form => form.id) : [];
  // ... and its kind (`category:simple`, `base:longbow`, `melee-weapon` even when thrown) and properties (`light`), so a
  // rule can reach a Monk weapon, or every Longbow.
  const weaponKind = attack?.weapon?.category ? [`category:${attack.weapon.category}`,
    ...(attack.weapon.base ? [`base:${attack.weapon.base}`] : []),
    ...(attack.weapon.melee ? ["melee-weapon"] : []), ...(attack.properties ?? [])] : [];
  // ... and each working binding on that weapon (`enchanted:<key>`), so a rule outside the binding can answer "with a
  // weapon bound by key X", whichever weapon carries it. A binding's own rules use `weapon:{{host}}` instead: every
  // binding sharing a key answers `enchanted:<key>`, so two would both count on either weapon.
  // ... and the piece of ammunition it fires (firedAmmunition), as a weapon of its own with its own bindings, so a magic
  // piece's rules (`weapon:{{host}}`: Ammunition +1) and hit riders count on the shot that spends it.
  const ammunitionId = firedAmmunition(actor, definition, {item, tags: [attack?.type, ...(definition?.tags ?? []), ...weaponKind, ability,
    ...[weaponId, ...weaponFormIds].filter(Boolean).map(id => `weapon:${id}`)].filter(Boolean)})?.id ?? null;
  // The Items this attack is with, a Bite of no weapon kind too: its own, what brought it, its other forms and its
  // ammunition. Only its events carry them (`item:<id>`, attackEventTags): rolls read `weapon:<id>` as a real weapon.
  const itemIds = attack ? [...new Set([item?.id, item?.flags?.wildpath?.grantedBy, ...weaponFormIds, ammunitionId].filter(Boolean))] : [];
  const enchantments = [...new Set([weaponId, ...weaponFormIds, ammunitionId].filter(Boolean)
    .flatMap(id => workingEnchantmentKeys([...(actor?.items ?? [])].find(entry => entry?.id === id))))];
  // ... and that it is metal, when its Action or the gear it comes from says so (`flags.wildpath.metal: "yes"`).
  const metal = Boolean(attack?.weapon) && [item, weaponId ? [...(actor?.items ?? [])].find(entry => entry?.id === weaponId) : null]
    .some(each => each?.flags?.wildpath?.metal === "yes");
  const own = [...(definition?.tags ?? []), ...(metal ? ["metal"] : []), ...[weaponId, ...weaponFormIds, ammunitionId].filter(Boolean).map(id => `weapon:${id}`), ...weaponKind,
    ...enchantments.map(key => `enchanted:${key}`)];
  return {weaponId, weaponFormIds, ammunitionId, itemIds, enchantments, metal, own,
    tags: [...new Set([attack?.type, ...own, ability, ...(attack?.properties ?? [])].filter(Boolean))]};
}

/**
 * How many times over an Action's damage counts on one creature: `double` 2 and `half` 0.5, which together leave it as it
 * is; several of one do not add up. Their predicates see that creature in `contextOf()`.
 */
export function damageMultiplier(actor, definition, options) {
  const outcomes = dealtOutcomes(actor, definition, ["double", "half"], options).map(outcome => outcome.outcome);
  return (outcomes.includes("double") ? 2 : 1) * (outcomes.includes("half") ? 0.5 : 1);
}

/**
 * What an Action's damage makes of the creature it would drop to 0 Hit Points, by its dealer's rules: `leavesOne` (the name
 * of what keeps it at 1: `leaves-one`), and `beats`, one `{damageTypes?, critical?}` for each `no-last-stand`: damage that
 * fits all one asks for is damage nothing keeps the creature up against. Null without either.
 */
export function dropVerdict(actor, definition, options) {
  const outcomes = dealtOutcomes(actor, definition, ["leaves-one", "no-last-stand"], options);
  const leaves = outcomes.find(outcome => outcome.outcome === "leaves-one");
  const beats = outcomes.filter(outcome => outcome.outcome === "no-last-stand")
    .map(({damageTypes, critical}) => ({...(damageTypes ? {damageTypes} : {}), ...(critical ? {critical} : {})}));
  if ( !outcomes.length ) return null;
  const parent = leaves?.source?.parent;
  return {...(leaves ? {leavesOne: String((parent?.unidentified ? parent.shownName : parent?.name) ?? "")} : {}),
    ...(beats.length ? {beats} : {})};
}

/** An Action's creature's damage RollOutcomes of `wanted`; `contextOf()` is worked out only when it has one. */
function dealtOutcomes(actor, definition, wanted, {item=null, contextOf=() => ({})}={}) {
  // shortcut: one an aura or its summoner lends it is not looked for; ask the outcomes first when content has one.
  const has = owner => (owner?.system?.ruleElements ?? []).some(rule => wanted.includes(rule?.data?.outcome ?? rule?.outcome));
  // Its Items' own effects too (gear's, a binding's).
  if ( !definition?.damage?.length || ![...(actor?.items ?? []), ...(actor?.allApplicableEffects?.() ?? actor?.effects ?? []), item].some(has) ) return [];
  const tags = dealingTags(actor, definition, item);
  return (actor.getRollOutcomes?.(damageDomains(definition.attack, tags), {item, context: {...contextOf(), tags}}) ?? [])
    .filter(outcome => wanted.includes(outcome.outcome));
}

/** The tags those rules see: the Action's (attackTags), its attack's type and statistic, and its weapon's properties. */
function dealingTags(actor, definition, item) {
  const attack = definition?.attack;
  return uniqueStrings([...attackTags(actor, definition, {item}).tags, attack?.statistic]);
}

/**
 * An Action's attack and damage statistics for its creature: the attack bonus, and the flat modifier its damage
 * adds. Weapon damage (a weapon-base component, not a spell attack) adds the attack's ability modifier (2024), and
 * any damage adds the creature's damage bonuses. The runtime and reaction Actions share this.
 * @param {object|null} actor
 * @param {object|null} definition
 * @param {{item?: object|null, turn?: string|null, context?: object, target?: object|null}} [options] `turn` identifies the current combat turn, for
 *   once-per-turn rules; `context` is what extra damage predicates see of the attack (`attack.rollMode`, `attack.allyNearTarget`).
 *   `target`, an attack's one target: its own extra damage on attacks against it counts too (Hunter's Mark). `targets`,
 *   several: each `{actor, refs, context}`, its own `context` read for its own extra damage.
 */
export function actionCombatStatistics(actor, definition, {item=null, turn=null, context={}, target=null, targets=null}={}) {
  const attackDefinition = definition?.attack ?? null;
  const {weaponId, weaponFormIds, ammunitionId, itemIds, enchantments, metal, own: tags} = attackTags(actor, definition, {item});
  const statistic = attackDefinition ? resolveActorAttackStatistic(actor, attackDefinition, {item, tags, context}) : null;
  let components = definition?.damage ?? [];
  const weapon = !statistic?.spell && Number.isFinite(statistic?.abilityModifier)
    && components.some(component => component.provenance === "weapon-base");
  const damageStatistic = components.length
    ? resolveActorDamageStatistic(actor, attackDefinition, {item, context, tags: [...tags, statistic?.ability].filter(Boolean)}) : null;
  const bonus = damageStatistic?.totalModifier ?? 0;
  // Its part only one damage roll of the Action gets (a Modifier's `metadata.oneRoll`: Empowered Evocation), not each of
  // several hits' (Scorching Ray's rays).
  const modifierOneRoll = normalizeArray(damageStatistic?.trace?.applied).filter(entry => entry?.metadata?.oneRoll === true)
    .reduce((sum, entry) => sum + (Number(entry.value) || 0), 0);
  // Extra damage rules ("+1d6 fire on a melee hit"), less any once-per-turn rule already used this turn.
  // Its tags include the weapon's properties (`finesse`), so a predicate can ask for them.
  const extraTags = attackTags(actor, definition, {item, ability: statistic?.ability ?? null}).tags;
  // Without an attack (a save's damage) only the shapes made for any damage count (countsWithoutAttack).
  const damageOutcomes = components.length ? (actor?.getRollOutcomes?.(damageDomains(attackDefinition, tags),
    {item, context: {...context, tags: extraTags}}) ?? []).filter(outcome => attackDefinition || countsWithoutAttack(outcome)) : [];
  // An attack another one opened adds a negative ability modifier only, unless a rule adds it all (`ability-damage`).
  const abilityLeftOut = (attackDefinition?.abilityDamage === false) && !damageOutcomes.some(outcome => outcome.outcome === "ability-damage");
  const modifierTotal = (!weapon ? 0 : abilityLeftOut ? Math.min(statistic.abilityModifier, 0) : statistic.abilityModifier) + bonus;
  const changesSome = outcome => Boolean(outcome.fromTypes) || (outcome.critical === true);
  const typesOf = force => [...new Set(damageOutcomes.filter(outcome => (outcome.outcome === "damage-types") && !changesSome(outcome)
    && ((outcome.force === true) === force))
    .flatMap(outcome => outcome.damageTypes))];
  // The types its weapon's damage deals in place of its own (`damage-types` with `force`): what follows, extra damage with
  // no type of its own too, reads the new one.
  const forcedDamageTypes = typesOf(true);
  components = withForcedDamageType(components, forcedDamageTypes);
  // The types only some of its damage (`fromTypes`), or a Critical Hit's (`critical`), deals instead (withTypeChanges).
  const damageTypeChanges = damageOutcomes.filter(outcome => (outcome.outcome === "damage-types") && changesSome(outcome))
    .map(({damageTypes, fromTypes, critical, force}) => ({damageTypes, ...(fromTypes ? {fromTypes} : {}), ...(critical ? {critical} : {}),
      ...(force ? {force} : {})}));
  // The target's own (`attacked`: Hunter's Mark, Hex) count on an attack; its predicates see this attack
  // (`attack.fromAttacker`: the marks it bears from this attacker).
  // Read under each roll mode the attack may still end up with, as a cancel or a rider (Warding Flare, Brutal Strike) can
  // change it before the d20: one holding under only some (Sneak Attack's Advantage) carries them (`metadata.rollModes`),
  // and only a hit rolled with one of them deals it (gateShown, action-resolver.mjs). Its current mode first, so the
  // order of those holding now is kept.
  const currentMode = context?.attack?.rollMode ?? ROLL_MODES.NORMAL;
  const anyRollMode = (read, context) => {
    if ( !context?.attack ) return read(context);
    const modes = [currentMode, ...Object.values(ROLL_MODES).filter(mode => mode !== currentMode)];
    const byKey = new Map();
    for ( const rollMode of modes ) for ( const entry of read({...context, attack: {...context.attack, rollMode}}) ) {
      const held = byKey.get(onceKey(entry));
      byKey.set(onceKey(entry), held ? {...held, rollModes: [...held.rollModes, rollMode]} : {...entry, rollModes: [rollMode]});
    }
    return [...byKey.values()].map(({rollModes, ...entry}) => ((rollModes.length < modes.length) ? {...entry, rollModes} : entry));
  };
  // `seen`: what the attack's rules see of this target.
  const markedOn = (creature, seen) => ((components.length && attackDefinition && (typeof creature?.getExtraDamage === "function"))
    ? anyRollMode(context => creature.getExtraDamage(["attacked", `attacked.${attackDefinition.type}`], {tags: extraTags, context, attacker: actor}), seen) : []);
  const unused = entry => !((entry.once === "turn") && turn && (actor.flags?.wildpath?.onceUsed?.[onceKey(entry)] === turn));
  const ownEntries = seen => ((components.length && (typeof actor?.getExtraDamage === "function"))
    ? anyRollMode(context => actor.getExtraDamage(damageDomains(attackDefinition, tags), {item, tags: extraTags, context}), seen) : []);
  const found = [...ownEntries(context), ...markedOn(target, context)].filter(unused);
  const extra = found.filter(entry => !entry.replacesBase);
  // A die rolled in place of the weapon's own when larger (Martial Arts with a Monk weapon): the largest, at its level.
  // shortcut: one gated on the roll mode is settled from the mode now, as baseExpression has no gate; add one when content
  // gates a replacing die on the mode.
  const own = components.find(component => component.provenance === "weapon-base");
  // The average of its dice and numbers (1d8 is 4.5): which die is larger. One that can't be worked out is no larger.
  const average = expression => {
    const worked = evaluateValueExpression(selectTableRows(expression, {actorSystem: actor?.system ?? null}),
      {actor, actorSystem: actor?.system ?? null, diceMode: "average"});
    return worked.ok ? (Number(worked.value) || 0) : 0;
  };
  const baseExpression = own ? found.filter(entry => entry.replacesBase && (entry.rollModes?.includes(currentMode) ?? true))
    .map(entry => entry.expression)
    .reduce((best, expression) => ((average(expression) > average(best)) ? expression : best), own.expression) : null;
  const replaced = (baseExpression && (baseExpression !== own?.expression)) ? selectTableRows(baseExpression, {actorSystem: actor?.system ?? null})
    : null;
  // Extra damage with no type of its own is the Action's (Sneak Attack deals the weapon's).
  // Each names its rule (`metadata.ruleId`: "sneak-attack"), which a reaction's rider can give dice of up (Cunning Strike),
  // and an effect's its effect (`metadata.effectId`), so spending that effect on the roll drops it (Inspiring Help).
  // Its item's or effect's name (`metadata.sourceName`) names a fixed amount of it on the card ("Mace of Smiting"), unless
  // it is unidentified gear's.
  const component = (entry, suffix="", metadata={}) => ({id: `extra:${onceKey(entry)}${suffix}`, expression: entry.expression,
    damageType: entry.damageType ?? components[0]?.damageType ?? "untyped", provenance: "additional",
    metadata: {ruleId: entry.id, ...(((typeof entry.source?.parent?.name === "string") && !entry.source.parent.unidentified)
      ? {sourceName: entry.source.parent.name} : {}),
      ...((entry.source?.parent?.type === "effect") ? {effectId: entry.source.parent.id} : {}),
      ...(entry.damageTypes ? {damageTypeOptions: entry.damageTypes} : {}), ...(entry.subtract ? {subtract: true, ...(entry.minimum ? {minimum: entry.minimum} : {})} : {}), ...(entry.natural ? {natural: entry.natural} : {}),
      ...(entry.rollModes ? {rollModes: entry.rollModes} : {}), ...metadata},
    ...(((entry.once === "turn") && turn) ? {once: {key: onceKey(entry), turn}} : {})});
  // With several targets the attacker's own is read for each, by what the attack is against it (its distance, an ally beside
  // it): an entry holding alike on all of them stays one part, one holding on some is meant for those (`metadata.targetRefs`).
  const several = ((targets ?? []).length > 1) ? targets : null;
  const byHold = new Map();
  for ( const [index, entry] of (several ?? []).entries() ) {
    for ( const held of ownEntries(entry.context ?? context).filter(one => unused(one) && !one.replacesBase) ) {
      const key = JSON.stringify([onceKey(held), held.rollModes ?? null, held.expression, held.damageType ?? null]);
      const group = byHold.get(key) ?? {held, index, on: []};
      group.on.push(entry);
      byHold.set(key, group);
    }
  }
  const attackers = several ? [...byHold.values()].map(({held, index, on}) => ((on.length === several.length) ? component(held)
    : component(held, `:${index}`, {targetRefs: uniqueStrings(on.flatMap(entry => entry.refs ?? []))}))) : extra.map(entry => component(entry));
  // Of several targets (Eldritch Blast's beams, Scorching Ray's rays), each creature's own (Hex, Hunter's Mark) counts
  // only on it (`metadata.targetRefs`), once for each of its entries; the damage resolver keeps it for that creature.
  const seen = new Set();
  const perTarget = (targets ?? []).flatMap((entry, index) => {
    if ( !entry?.actor || seen.has(entry.actor) ) return [];
    seen.add(entry.actor);
    return markedOn(entry.actor, entry.context ?? context).filter(unused).map(marked => component(marked, `:${index}`, {targetRefs: entry.refs ?? []}));
  });
  const extraComponents = [...attackers, ...perTarget];
  // The least its damage dice count as (Great Weapon Fighting's 3 on a two-handed melee weapon), by damage type.
  const dieMinimums = (components.length && (typeof actor?.getDamageDieMinimums === "function"))
    ? actor.getDamageDieMinimums(damageDomains(attackDefinition, tags), {item, tags: extraTags, context})
      .map(entry => ({minimum: entry.minimum, damageTypes: entry.damageTypes ?? []})) : [];
  // Its weapon's damage dice rolled twice, the higher kept (2024 Savage Attacker): an active feature whose `damageTwice`
  // fits this attack and is unused this turn, one with no limit first so a once-a-turn use is not spent for nothing.
  // Each feature has its own once-a-turn use. Its tags add the attack's statistic: a weapon Action carries no "weapon" tag.
  const twiceTags = [...extraTags, attackDefinition?.statistic].filter(Boolean);
  const fitting = own ? [...(actor?.items ?? [])].filter(entry => itemCounts(entry, actor))
    .map(entry => ({entry, spec: damageTwiceSpec(entry?.flags?.wildpath?.damageTwice)}))
    .filter(({entry, spec}) => spec && spec.tagsAll.every(tag => twiceTags.includes(tag))
      // An Unarmed Strike is a weapon attack by its statistic, but no hit with a weapon.
      && !(spec.tagsAll.includes("weapon") && twiceTags.includes("unarmed"))
      && !((spec.once === "turn") && turn && (actor.flags?.wildpath?.onceUsed?.[damageTwiceKey(entry)] === turn))) : [];
  const twice = fitting.find(({spec}) => spec.once === null) ?? fitting[0] ?? null;
  const bestOfTwo = twice ? (((twice.spec.once === "turn") && turn) ? {once: {key: damageTwiceKey(twice.entry), turn}} : {}) : null;
  // An attack's damage dice rolled again (`reroll-damage-die`: Piercer's Puncture) and a Critical Hit's extra dice
  // (`critical-dice`), each only for damage of one of its types; a once-a-turn reroll already used this turn is left out.
  // `damage-types` names the types its parts may deal instead, not the types it needs. Its extra damage's types count too.
  const typed = outcome => ["damage-types", "maximum"].includes(outcome.outcome) || !outcome.damageTypes?.length
    || [...components, ...extraComponents].some(entry => outcome.damageTypes.includes(entry.damageType));
  const outcomes = damageOutcomes.filter(typed);
  const criticalDice = outcomes.filter(outcome => outcome.outcome === "critical-dice")
    .map(outcome => ({dice: outcome.dice, damageTypes: outcome.damageTypes ?? []}));
  // Its damaged creature's own (`attacked`) reroll the highest dice (`high`), on an attack against it alone.
  const against = (attackDefinition && components.length && !((targets ?? []).length > 1))
    ? (target?.getRollOutcomes?.(["attacked", `attacked.${attackDefinition.type}`], {context: {...context, tags: extraTags}}) ?? []) : [];
  const rerollDice = [...outcomes.filter(outcome => (outcome.outcome === "reroll-damage-die") && unused(outcome)),
    ...against.filter(outcome => (outcome.outcome === "reroll-damage-die") && typed(outcome)).map(outcome => ({...outcome, high: true}))]
    .map(outcome => ({count: outcome.count, ...(outcome.damageTypes?.length ? {damageTypes: outcome.damageTypes} : {}),
      ...(outcome.threshold ? {threshold: outcome.threshold} : {}), ...(outcome.high ? {high: true} : {}),
      ...(((outcome.once === "turn") && turn) ? {once: {key: onceKey(outcome), turn}} : {})}));
  // ... and some of its rolled dice made their highest (`maximum` with a `count`), which rolls nothing.
  rerollDice.push(...outcomes.filter(outcome => (outcome.outcome === "maximum") && outcome.count)
    .map(({count, damageTypes}) => ({count, maximum: true, ...(damageTypes?.length ? {damageTypes} : {})})));
  // Its weapon's own dice are not doubled by a Critical Hit (`critical-undoubled`); extra damage's are, and `critical-dice` still adds.
  const criticalUndoubled = outcomes.some(outcome => outcome.outcome === "critical-undoubled");
  // Its own damage dice at their highest, unrolled (`maximum`: Sword of Sharpness against an object).
  const maximumDice = outcomes.some(outcome => (outcome.outcome === "maximum") && !outcome.count && !outcome.damageTypes);
  const maximumDamageTypes = uniqueStrings(outcomes.filter(outcome => (outcome.outcome === "maximum") && !outcome.count)
    .flatMap(outcome => outcome.damageTypes ?? []));
  // The types its own damage may deal instead (`damage-types`: Exceptional Training's Force).
  const damageTypeOptions = typesOf(false);
  // Healing bonuses (`healing.spell`, `healing`), added once to its first component; their values see `context`
  // (`castLevel`: Disciple of Life). Healing that gives Temporary Hit Points is tagged `healing:temporary`, so a bonus to
  // Hit Points restored can leave it out.
  const temporary = (definition?.healing ?? []).some(entry => entry?.healingType === "temporary") ? ["healing:temporary"] : [];
  const healingDomains = [tags.includes("spell") ? "healing.spell" : null, "healing"].filter(Boolean);
  const healingBonus = (definition?.healing ?? []).length ? resolveActorStatisticModifier(actor, healingDomains,
    {item, tags: [...tags, ...temporary], context}) : null;
  const healing = healingBonus?.value ?? 0;
  const healingDice = healingBonus?.dice ?? [];
  // Its healing dice showing that or lower rolled once more (`reroll`: Healer's Healing Rerolls), the highest that applies.
  const healingOutcomes = (definition?.healing ?? []).length ? (actor?.getRollOutcomes?.(healingDomains, {item, context: {...context, tags}}) ?? []) : [];
  const healingReroll = Math.max(0, ...healingOutcomes.filter(outcome => outcome.outcome === "reroll").map(outcome => outcome.threshold));
  // Its healing dice at their highest, unrolled (`maximum`: Supreme Healing).
  const maximumHealing = healingOutcomes.some(outcome => outcome.outcome === "maximum");
  return {
    defenseKey: attackDefinition ? (attackDefinition.defenseKey ?? "ac") : null,
    damage: (components.length && (weapon || bonus || extraComponents.length || replaced || dieMinimums.length || bestOfTwo
      || criticalDice.length || criticalUndoubled || rerollDice.length || maximumDice || maximumDamageTypes.length || damageTypeChanges.length || damageTypeOptions.length || forcedDamageTypes.length))
      ? {modifierTotal, ...(modifierOneRoll ? {modifierOneRoll} : {}), ...(extraComponents.length ? {extraComponents} : {}), ...(replaced ? {baseExpression: replaced} : {}),
        // Dice at their highest are not rolled twice, so a once-a-turn Savage Attacker is not spent on them.
        ...(dieMinimums.length ? {dieMinimums} : {}), ...((bestOfTwo && !maximumDice) ? {bestOfTwo} : {}), ...(criticalDice.length ? {criticalDice} : {}),
        ...(criticalUndoubled ? {criticalUndoubled} : {}),
        ...(rerollDice.length ? {rerollDice} : {}), ...(maximumDice ? {maximumDice} : {}),
        ...(maximumDamageTypes.length ? {maximumDamageTypes} : {}), ...(damageTypeChanges.length ? {damageTypeChanges} : {}),
        ...(damageTypeOptions.length ? {damageTypeOptions} : {}), ...(forcedDamageTypes.length ? {forcedDamageTypes} : {})} : null,
    ...((healing || healingReroll || healingDice.length || maximumHealing) ? {healing: {modifierTotal: healing, ...(healingDice.length ? {dice: healingDice} : {}),
      ...(healingReroll ? {reroll: healingReroll} : {}), ...(maximumHealing ? {maximumDice: true} : {})}} : {}),
    attack: statistic ? {
      statistic,
      modifierTotal: statistic.totalModifier,
      // Its own critical range (Improved Critical: 19-20), the lowest that applies.
      ...criticalPolicy(actor, attackDefinition, {...context, tags: extraTags}),
      // Its d20's floor (Trance of Order: a 9 or lower counts as 10), on the domains its critical range reads.
      ...naturalMinimum(actor, attackDomains(attackDefinition), {context: {...context, tags: extraTags}}),
      ...(statistic.dice?.length ? {dice: statistic.dice} : {}),
      // Its weapon and that weapon's working binding keys, which its attack events carry as `weapon:<id>` and
      // `enchanted:<key>` (attackEventTags), so a binding's hit rider answers `weapon:{{host}}` for its own weapon.
      ...(weaponId ? {weaponId} : {}),
      ...(weaponFormIds.length ? {weaponFormIds} : {}),
      ...(ammunitionId ? {ammunitionId} : {}),
      ...(itemIds.length ? {itemIds} : {}),
      ...(enchantments.length ? {enchantments} : {}),
      ...(metal ? {metal} : {}),
      // Its damage is magical though its Action is not tagged so (a binding, Magic Weapon), as magicalItem judges it: a cause.
      ...((enchantments.length || (weaponId && [...(actor?.effects ?? [])].some(effect => !effect.disabled
        && [weaponId, ...weaponFormIds].includes(effect.flags?.wildpath?.conditionEffect?.definition?.magicWeapon)))) ? {magical: true} : {}),
      modifiers: [{id: `statistic:${statistic.domain}`, value: statistic.totalModifier, source: statistic.source}]
    } : null,
    // What its damage modifier is made of, for its roll's card.
    ...(modifierTotal ? {damageStatistic: {totalModifier: modifierTotal, trace: damageStatistic?.trace ?? null,
      ...(weapon ? {ability: statistic.ability ?? null, abilityModifier: abilityLeftOut ? Math.min(statistic.abilityModifier, 0) : statistic.abilityModifier} : {})}} : {})
  };
}

/**
 * An attack's damage parts dealing the first of `types` instead of their own (a `damage-types` RollOutcome's `force`): its
 * weapon's own parts, or every part when none is the weapon's. Others (a weapon's added cold) keep theirs, but one added
 * with no type of its own (`metadata.followsAttackType`: a held die) goes with the weapon's.
 */
export function withForcedDamageType(components, types) {
  if ( !types?.length ) return components;
  const weapon = components.some(component => component.provenance === "weapon-base");
  return components.map(component => ((!weapon || (component.provenance === "weapon-base") || component.metadata?.followsAttackType) ? {...component, damageType: types[0]} : component));
}

/** Whether a damage RollOutcome counts on damage no attack deals: only the shapes that say which dice, types or creature. */
function countsWithoutAttack({outcome, fromTypes, count, damageTypes, threshold}) {
  return ((outcome === "damage-types") && Boolean(fromTypes)) || ((outcome === "maximum") && Boolean(count || damageTypes))
    || ((outcome === "reroll-damage-die") && Boolean(threshold));
}

/**
 * A damage part after `changes` (`damage-types` RollOutcomes' `{damageTypes, fromTypes, force}`), each on the type the one
 * before left: with `force` it deals the new type, else its user may pick it (`metadata.damageTypeOptions`).
 */
export function withTypeChanges(component, changes) {
  return normalizeArray(changes).reduce((part, {damageTypes, fromTypes, force}) => {
    if ( fromTypes && !fromTypes.includes(part.damageType) ) return part;
    const {damageTypeOptions, ...metadata} = part.metadata ?? {};
    const options = uniqueStrings(force ? damageTypes : [part.damageType, ...(damageTypeOptions ?? []), ...damageTypes]);
    return {...part, damageType: options[0], metadata: {...metadata, ...((options.length > 1) ? {damageTypeOptions: options} : {})}};
  }, component);
}

const isSpellAttack = (attack, tags=[]) => (attack?.statistic === "spell") || tags.includes("spell");

/**
 * The ability an attack adds (2024): the attack's own `ability` if it names one, the best of them if it lists more (the
 * first of equals); a spell attack's spellcasting
 * ability; for a weapon with the `finesse` property the better of Might and Agility; else Might in melee and
 * Agility at range.
 */
export function attackAbility(actor, attack={}, {tags=[]}={}) {
  if ( Array.isArray(attack.ability) ) {
    const modifier = ability => actorAbilityModifier(actor, ability) ?? -Infinity;
    return attack.ability.map(ability => attackAbility(actor, {...attack, ability}, {tags})).filter(Boolean)
      .reduce((best, ability) => ((best === null) || (modifier(ability) > modifier(best))) ? ability : best, null);
  }
  // "spellcasting": its creature's spellcasting ability, a weapon attack still (True Strike's used attack, `uses`).
  if ( attack.ability === "spellcasting" ) return actor?.system?.spellcasting?.ability ?? null;
  if ( attack.ability ) return String(attack.ability);
  if ( isSpellAttack(attack, tags) ) return actor?.system?.spellcasting?.ability ?? null;
  if ( (attack.properties ?? []).includes("finesse") ) {
    return (actorAbilityModifier(actor, "agility") ?? 0) > (actorAbilityModifier(actor, "might") ?? 0) ? "agility" : "might";
  }
  // A melee weapon thrown (`weapon.melee`) keeps its melee ability (SRD 5.2 Thrown).
  return ((attack.type === "ranged") && !attack.weapon?.melee) ? "agility" : "might";
}

/**
 * An ability's modifier from the creature's prepared score: floor((score - 10) / 2). Null when the creature has
 * no such ability (a death save's "death"), so nothing is added. A transformation's form score counts.
 */
export function actorAbilityModifier(actor, ability) {
  const score = ability ? finiteNumber(actor?.system?.abilities?.[ability]?.value) : null;
  return score == null ? null : Math.floor((score - 10) / 2);
}

/** 2024 proficiency bonus at a level or Challenge Rating: 2 + floor((n - 1) / 4), at least 2. */
export const proficiencyForLevel = level => 2 + Math.floor((Math.max(Number(level) || 0, 1) - 1) / 4);

/**
 * A creature's proficiency bonus: by its character level, or a creature's threat (its Challenge Rating), plus every
 * Modifier on `proficiency`, so a feature or house rule changes it like any other statistic.
 */
export function actorProficiencyBonus(actor) {
  const details = actor?.system?.details ?? {};
  return proficiencyForLevel(details.level ?? details.threat) + (resolveActorStatisticModifier(actor, ["proficiency"]).value ?? 0);
}

/**
 * How much of its Proficiency Bonus a creature adds in any of `domains`: 0, 0.5, 1 or 2, the highest of `own` and what its
 * rules give (`Proficiency`), so a proficiency it already has never adds up with one an item gives.
 */
function proficiencyLevel(actor, domains, own) {
  return Math.max(Math.min(own, 2), ...(actor?.getProficiencies?.(domains) ?? []).map(entry => PROFICIENCY_LEVELS[entry.level] ?? 0));
}

/** Its proficiency in a skill: its training's (`skills.<skill>.proficiency`: 1, or 2 for expertise) or its rules'. */
export function skillProficiency(actor, skill) {
  return skill ? proficiencyLevel(actor, [`check.${skill}`], Number(actor?.system?.skills?.[skill]?.proficiency) || 0) : 0;
}

/** Its proficiency with a tool, by its key or name: its training's (`training.tools`) or its rules' (`tool.<name>`), the highest. */
export function toolProficiency(actor, tool) {
  return Math.max(0, ...toolProficiencyLevels(actor, tool).map(level => PROFICIENCY_LEVELS[level] ?? 0));
}

/** Its proficiency in a check: the higher of its skill's and its tool's, so having both adds the bonus once. */
export function checkProficiency(actor, {skill=null, tool=null}={}) {
  return Math.max(skillProficiency(actor, skill), toolProficiency(actor, tool));
}

/** Its proficiency in an ability's saves: its training's (`abilities.<ability>.saveProficient`) or its rules'. */
export function saveProficiency(actor, ability) {
  return ability ? proficiencyLevel(actor, [`save.${ability}`, "save"], (actor?.system?.abilities?.[ability]?.saveProficient === true) ? 1 : 0) : 0;
}

/**
 * A creature's save bonus: its ability modifier, every Modifier on `save.<ability>` and `save`, and its proficiency
 * bonus as far as it is proficient in that save (saveProficiency). `domains`: further domains that save
 * reads too (a Concentration save's `concentration`: Bladesong's bonus, Synaptic Static's 1d4 penalty). `context`: what
 * its rules' predicates see of the save, as its roll modes do (saveContext: `tags`, `inSunlight`).
 */
export function resolveActorSaveStatistic(actor, ability=null, domains=[], context={}) {
  const save = withAbilityModifier(resolveActorStatisticModifier(actor, [ability ? `save.${ability}` : null, "save", ...domains].filter(Boolean),
    {context, tags: [...(ability ? [ability] : []), ...(context.tags ?? [])]}), actor, ability);
  if ( !save ) return save;
  const own = [ability ? `save.${ability}` : null, "save"];
  // A floor on the further domains counts too (Starry Form's Dragon: `concentration`).
  const minimum = {...naturalMinimum(actor, [...own, ...domains], {context}), ...scoreMinimum(actor, own, ability, {context: {situations: context.situations}})};
  const level = saveProficiency(actor, ability);
  if ( !level ) return {...save, ...minimum};
  const proficiency = Math.floor(actorProficiencyBonus(actor) * level);
  return {...save, totalModifier: save.totalModifier + proficiency, proficiency, ...minimum};
}

/**
 * `{naturalMinimum}`: the highest `minimum-natural` threshold on `domains`, when over 1 (Reliable Talent's 10 on
 * `check.proficient`, Trance of Order's on `attack`, `check` and `save`): its d20 counts as at least that.
 */
function naturalMinimum(actor, domains, options={}) {
  const floor = Math.max(0, ...(actor?.getRollOutcomes?.(domains.filter(Boolean), options) ?? [])
    .filter(outcome => outcome.outcome === "minimum-natural").map(outcome => Number(outcome.threshold) || 0));
  return (floor > 1) ? {naturalMinimum: floor} : {};
}

/** `{totalMinimum}`: its ability's score, when a `minimum-score` RollOutcome is on `domains` (Indomitable Might). */
function scoreMinimum(actor, domains, ability, options={}) {
  const score = ability ? finiteNumber(actor?.system?.abilities?.[ability]?.value) : null;
  if ( !(score > 1) ) return {};
  const outcomes = actor?.getRollOutcomes?.(domains.filter(Boolean), options) ?? [];
  return outcomes.some(outcome => outcome.outcome === "minimum-score") ? {totalMinimum: score} : {};
}

/**
 * The damage types whose Resistance a creature's damage ignores: its `ignore-resistance` RollOutcomes on the damage
 * domains of an Action with these `tags` (Elemental Adept's chosen type, on `damage.spell`), whose predicates see the
 * tags, and its active features' `flags.wildpath.ignoresResistance` (Boon of Irresistible Offense's Bludgeoning,
 * Piercing and Slashing). Immunity still holds. `attack`: the Action's attack, whose statistic (`weapon`, `spell`) joins
 * the tags, since a weapon Action carries no "weapon" tag of its own, and whose type gives `damage.<melee|ranged>` and is
 * a tag too. `context`: what else its predicates see of the attack. `item`: the acting Action, whose own rules count for it.
 * @param {object} actor
 * @param {{tags?: string[], attack?: {statistic?: string, type?: string}|null, context?: object, item?: object|null}} [options]
 * @returns {string[]}
 */
export function ignoredResistances(actor, options={}) {
  return [...new Set([...[...(actor?.items ?? [])].filter(item => itemCounts(item, actor))
    .flatMap(item => item?.flags?.wildpath?.ignoresResistance ?? []), ...ignoredTypes(actor, "ignore-resistance", options)])];
}

/** What of its targets' defenses a creature's damage ignores, as a damage profile (`ignoresResistance`, `ignoresImmunity`: its
 * `ignore-immunity` RollOutcomes, read as ignoredResistances reads its own), or null for nothing. */
export function ignoredDefenses(actor, options={}) {
  const ignoresResistance = ignoredResistances(actor, options);
  const ignoresImmunity = [...new Set(ignoredTypes(actor, "ignore-immunity", options))];
  // Its targets' own damage reductions (`ignore-reduction`), of any type (`*`) when it names none.
  const ignoresReduction = [...new Set(ignoredTypes(actor, "ignore-reduction", options, ["*"]))];
  // Immunity it treats as Resistance (`lower-immunity`).
  const lowersImmunity = [...new Set(ignoredTypes(actor, "lower-immunity", options))];
  return (ignoresResistance.length || ignoresImmunity.length || ignoresReduction.length || lowersImmunity.length) ? {...(ignoresResistance.length ? {ignoresResistance} : {}),
    ...(ignoresImmunity.length ? {ignoresImmunity} : {}), ...(ignoresReduction.length ? {ignoresReduction} : {}),
    ...(lowersImmunity.length ? {lowersImmunity} : {})} : null;
}

function ignoredTypes(actor, wanted, {tags=[], attack=null, context={}, item=null}, unnamed=[]) {
  tags = [...new Set([...tags, attack?.statistic, attack?.type].filter(Boolean))];
  const domains = [tags.includes("spell") ? "damage.spell" : null, tags.includes("weapon") ? "damage.weapon" : null,
    attack?.type ? `damage.${attack.type}` : null, "damage"].filter(Boolean);
  return (actor?.getRollOutcomes?.(domains, {item, context: {...context, tags}}) ?? []).filter(outcome => outcome.outcome === wanted)
    .flatMap(outcome => outcome.damageTypes ?? unnamed);
}

/**
 * Its Boon of Spell Recall, from an active feature's `flags.wildpath.slotRecall` (`{dice, maxLevel}`): a spell paid with
 * a slot of level 1 to `maxLevel` rolls `dice`, and keeps the slot when the roll equals its level. Null without one.
 * Both the runtime and the reaction services read it, so a spell cast as a Reaction (Shield, Divine Smite) rolls too.
 * @param {object} actor
 * @returns {{dice: object, maxLevel: number}|null}
 */
export function slotRecallFor(actor) {
  const recall = [...(actor?.items ?? [])].find(item => itemCounts(item, actor) && item?.flags?.wildpath?.slotRecall)
    ?.flags.wildpath.slotRecall;
  return recall ? structuredClone(recall) : null;
}

/**
 * The domains a check's Advantage and Disadvantage are read in: `check`, its ability's and its skill's, and
 * `check.proficient` for a skill or tool it is proficient in (a Commoner's Training: Advantage with its chosen skill).
 */
export function checkRollModeDomains(actor, {ability=null, skill=null, tool=null}={}) {
  const used = ability ?? WILDPATH.SKILLS?.[skill]?.ability ?? null;
  const proficient = checkProficiency(actor, {skill, tool}) >= 1;
  return ["check", used ? `check.${used}` : null, skill ? `check.${skill}` : null, proficient ? "check.proficient" : null].filter(Boolean);
}

/** The pick of a check's or a contest's `skills` that is a d20 alone. */
export const PLAIN_D20 = "d20";

/** What a check rolls for one of its `skills`: a skill's check, an ability's own (`agility`), or a d20 with nothing added. */
export function checkPick(pick) {
  if ( pick === PLAIN_D20 ) return {ability: null, skill: null, pick};
  return WILDPATH.ABILITIES[pick] ? {ability: pick, skill: null, pick} : {skill: pick};
}

/** The lang key of such a pick's name, a skill's or an ability's; null for one that is neither. */
export const pickLabel = pick => (WILDPATH.SKILLS[pick] ?? WILDPATH.ABILITIES[pick])?.label ?? null;

/**
 * A creature's check bonus: its ability modifier (the skill's own ability when the check names none), every Modifier
 * on `check.<skill>`, `check.<ability>` and `check`, and its proficiency bonus once for a proficient skill or tool or
 * twice for expertise (checkProficiency); half of it, rounded down, for half proficiency. `context`: what else its rules see
 * (`situations`, those its roller said hold; where it stands), its `tags` beside the check's ability and skill.
 */
export function resolveActorCheckStatistic(actor, {ability=null, skill=null, tool=null}={}, {tags=[], ...context}={}) {
  const used = ability ?? WILDPATH.SKILLS?.[skill]?.ability ?? null;
  // A save's ability may be no score at all (a death save's "death"); a check's always names one.
  warnUnknownAbility(used, actor?.system?.abilities);
  const level = checkProficiency(actor, {skill, tool});
  // A skill check without its proficiency also reads `check.unproficient` (Jack of All Trades: half the Proficiency Bonus).
  const check = withAbilityModifier(resolveActorStatisticModifier(actor, [skill ? `check.${skill}` : null,
    used ? `check.${used}` : null, (skill && !level) ? "check.unproficient" : null, "check"].filter(Boolean),
  {context, tags: [used, skill, ...tags].filter(Boolean)}), actor, used);
  if ( !check ) return check;
  // Its d20's minimums: on every check (Trance of Order), its ability or skill (Glibness: a Charisma check's d20 of 14 or
  // lower counts as 15), and with its proficiency on `check.proficient` (Reliable Talent: a d20 of 9 or lower counts as 10).
  const minimum = {...naturalMinimum(actor, ["check", used ? `check.${used}` : null, skill ? `check.${skill}` : null,
    (level >= 1) ? "check.proficient" : null], {context}),
    ...scoreMinimum(actor, ["check", used ? `check.${used}` : null, skill ? `check.${skill}` : null], used, {context})};
  if ( !level ) return {...check, ...minimum};
  const proficiency = Math.floor(actorProficiencyBonus(actor) * level);
  return {...check, totalModifier: check.totalModifier + proficiency, proficiency, ...minimum};
}

function withAbilityModifier(statistic, actor, ability) {
  const abilityModifier = actorAbilityModifier(actor, ability);
  if ( !statistic.known && (abilityModifier == null) ) return null;
  return {domain: statistic.domain, totalModifier: (statistic.value ?? 0) + (abilityModifier ?? 0), abilityModifier,
    dice: statistic.dice ?? [], trace: statistic.trace};
}

function resolveActorStatisticModifier(actor, domains, options={}) {
  if ( typeof actor?.getStatistic !== "function" ) return {known: false, value: null, trace: null, domain: null};
  const list = uniqueStrings(domains);
  const statistic = actor.getStatistic(list, {...options, auras: true});
  const value = finiteNumber(statistic?.totalModifier);
  if ( value == null ) return {known: false, value: null, trace: null, domain: null};
  return {known: true, value, dice: clonePlain(statistic?.dice ?? []) ?? [], trace: clonePlain(statistic?.trace ?? {domain: list[0]}),
    domain: list[0] ?? null};
}
