import {clonePlain, finiteNumber, uniqueStrings} from "../helpers/values.mjs";

export const DAMAGE_ADJUSTMENT_CODES = Object.freeze({
  OK: "OK",
  INVALID_DAMAGE_RESULT: "INVALID_DAMAGE_RESULT",
  INVALID_REDUCTION: "INVALID_REDUCTION",
  INVALID_ABSORPTION: "INVALID_ABSORPTION"
});

export const DAMAGE_ADJUSTMENT_KINDS = Object.freeze({
  IMMUNITY: "immunity",
  RESISTANCE: "resistance",
  VULNERABILITY: "vulnerability",
  ABSORPTION: "absorption",
  REDUCTION: "reduction",
  THRESHOLD: "threshold",
  CEILING: "ceiling"
});

/** How a reduction or an absorption gets its amount. */
export const DAMAGE_REDUCTION_TYPES = Object.freeze({
  FLAT: "flat",
  SCALED: "scaled",
  ROLLED: "rolled"
});

/* -------------------------------------------- */

export function adjustDamageResult(damageResult, profile={}) {
  if ( !damageResult || typeof damageResult !== "object" || !Array.isArray(damageResult.components) ) {
    return {
      ok: false,
      code: DAMAGE_ADJUSTMENT_CODES.INVALID_DAMAGE_RESULT,
      damageResult: clonePlain(damageResult),
      failures: [{code: DAMAGE_ADJUSTMENT_CODES.INVALID_DAMAGE_RESULT, reason: "damage result with components is required"}],
      applications: []
    };
  }

  const normalizedProfile = causedProfile(normalizeDamageAdjustmentProfile(profile), damageResult.context?.causes);
  const failures = [
    ...normalizedProfile.reductions
      .filter(reduction => !hasValidAmount(reduction))
      .map(reduction => ({
        code: DAMAGE_ADJUSTMENT_CODES.INVALID_REDUCTION,
        reason: `damage reduction ${reduction.id ?? reduction.type} requires a finite non-negative amount or scale`,
        reduction
      })),
    ...normalizedProfile.absorptions
      .filter(absorption => !hasValidAmount(absorption))
      .map(absorption => ({
        code: DAMAGE_ADJUSTMENT_CODES.INVALID_ABSORPTION,
        reason: `damage absorption ${absorption.id ?? absorption.type} requires a finite non-negative amount or scale`,
        absorption
      }))
  ];
  if ( failures.length ) {
    return {
      ok: false,
      code: failures[0].code,
      damageResult: clonePlain(damageResult),
      failures,
      applications: []
    };
  }

  const chosen = withChosenDamageTypes(damageResult, profile);
  if ( chosen !== damageResult ) return adjustDamageResult(chosen, profile);
  const originalComponents = damageResult.components.map(component => normalizeDamageComponentForAdjustment(component));
  // 2024: "Resistance and then Vulnerability are applied after all other modifiers", so reductions (Heavy Armor Master,
  // Deflect Attacks) come before them (Q94 (a) default). Absorption, like Temporary Hit Points, takes what is left.
  // Doubled by its dealer (a siege weapon against an object), or halved, before anything of its creature's; a half is
  // rounded down over the whole hit.
  const times = normalizedProfile.damageMultiplier ?? 1;
  const amounts = originalComponents.map(component => component.amount);
  const shares = (times < 1) ? splitTotal(Math.floor(amounts.reduce((sum, amount) => sum + amount, 0) * times), amounts)
    : amounts.map(amount => amount * times);
  const dealt = (times === 1) ? originalComponents : originalComponents.map((component, index) => adjustedComponent(component, shares[index],
    [{kind: "multiplier", ids: [], damageType: component.damageType, multiplier: times, originalAmount: component.amount,
      adjustedAmount: shares[index]}]));
  const immune = applyImmunities(dealt, normalizedProfile);
  // An `attackOnly` reduction (Heavy Armor Master's "hit by an attack") only on damage an attack's hit dealt.
  const counted = normalizedProfile.reductions.filter(reduction => !reduction.attackOnly || (damageResult.context?.attackHit === true));
  const reduced = applyReductions(immune.components, {...normalizedProfile,
    reductions: counted.filter(reduction => !reduction.afterResistance && !reduction.limit)});
  // A `wholeHit` halving (Uncanny Dodge) is no Resistance, so it comes first and a Resistance halves what it leaves.
  const {resistances} = normalizedProfile;
  const halved = applyMultipliers(reduced.components, {...normalizedProfile, vulnerabilities: [],
    resistances: resistances.filter(adjustment => adjustment.wholeHit)});
  // An Immunity its attacker lowers (`lower-immunity`) let the damage through above, and halves it here.
  const lowered = normalizedProfile.lowersImmunity
    ? normalizedProfile.immunities.map(adjustment => ({...adjustment, multiplier: 0.5, lowered: true})) : [];
  const typed = applyMultipliers(halved.components, {...normalizedProfile,
    resistances: [...resistances.filter(adjustment => !adjustment.wholeHit), ...lowered]});
  // One that says it comes off what is left after Resistance and Vulnerability (a rider's `reduceDamage.afterResistance`).
  const lessened = applyReductions(typed.components, {...normalizedProfile, reductions: counted.filter(reduction => reduction.afterResistance && !reduction.limit)});
  // The most one hit deals it, before a ward or Temporary Hit Points take what is left.
  const capped = applyDamageCeilings(lessened.components, counted.filter(reduction => reduction.limit === "ceiling"));
  const absorbed = applyAbsorptions(capped.components, normalizedProfile);
  absorbed.absorptionResults.push(...immune.absorptionResults);
  const held = applyDamageThresholds(absorbed.components, [...counted.filter(reduction => reduction.limit === "threshold"),
    {amount: normalizedProfile.damageThreshold}]);
  const adjustedComponents = held.components.map(component => ({
    ...component,
    metadata: {
      ...(component.metadata ?? {}),
      damageAdjustments: component.adjustments
    }
  })).map(({adjustments, ...component}) => component);
  const originalTotal = originalComponents.reduce((sum, component) => sum + component.amount, 0);
  const adjustedTotal = adjustedComponents.reduce((sum, component) => sum + component.amount, 0);
  const applications = [...((times === 1) ? [] : dealt.flatMap(component => component.adjustments)), ...immune.applications, ...reduced.applications, ...halved.applications, ...typed.applications, ...lessened.applications, ...capped.applications, ...absorbed.applications,
    ...held.applications];

  return {
    ok: true,
    code: DAMAGE_ADJUSTMENT_CODES.OK,
    damageResult: {
      ...clonePlain(damageResult),
      components: adjustedComponents,
      total: adjustedTotal,
      byDamageType: groupByDamageType(adjustedComponents),
      originalTotal,
      adjustments: {
        profileId: normalizedProfile.id,
        originalTotal,
        adjustedTotal,
        absorptionResults: absorbed.absorptionResults,
        applications
      }
    },
    absorptionResults: absorbed.absorptionResults,
    applications,
    failures: []
  };
}

/**
 * A part whose type its user picks as it attacks (`metadata.damageTypeOptions`, from an ExtraDamage's `damageTypes`:
 * Conjure Minor Elementals' Acid, Cold, Fire or Lightning) takes, on this creature, the option that deals it the most after
 * its Immunity, Resistance, Vulnerability and absorption; the first listed on a tie. Parts are picked in order. The same
 * object when no part has options. The durability resolver picks before it keeps the result its damage events read
 * (adjustDamageForTarget); adjustDamageResult picks for a caller that has not.
 * shortcut: picked for its user, never asked (a reason to deal less, such as fire to light something); upgrade with an
 * attack-time prompt.
 */
export function withChosenDamageTypes(damageResult, profile) {
  const optionsOf = component => (Array.isArray(component?.metadata?.damageTypeOptions) ? component.metadata.damageTypeOptions.map(String) : []);
  if ( !damageResult.components.some(component => optionsOf(component).length) ) return damageResult;
  const stripped = component => {
    const {damageTypeOptions: _options, ...metadata} = component?.metadata ?? {};
    return {...component, metadata};
  };
  let components = damageResult.components.map(stripped);
  damageResult.components.forEach((component, index) => {
    const options = optionsOf(component);
    if ( !options.length ) return;
    const as = type => components.map((entry, at) => ((at === index) ? {...entry, damageType: type} : entry));
    const dealt = type => adjustDamageResult({...damageResult, components: as(type)}, profile).damageResult?.total ?? 0;
    const best = options.reduce((kept, type) => ((dealt(type) > dealt(kept)) ? type : kept));
    components = as(best);
  });
  return {...damageResult, components, byDamageType: groupByDamageType(components)};
}

/**
 * `profile` for damage with these `causes` (damageCauses: its Action's tags and how it is dealt): an adjustment limited by
 * cause (`from: ["spell"]`: "Resistance to damage from spells") counts only for damage with one of its causes, and one with
 * `notFrom` (`["magical"]`: nonmagical damage) only for damage with none of those.
 */
function causedProfile(profile, causes) {
  const has = cause => (causes ?? []).includes(cause);
  const applies = ({from, notFrom}) => (!from?.length || from.some(has)) && !notFrom?.some(has);
  return {...profile, ...Object.fromEntries(["immunities", "resistances", "vulnerabilities", "reductions"]
    .map(kind => [kind, profile[kind].filter(applies)]))};
}

/* -------------------------------------------- */

export function normalizeDamageAdjustmentProfile(profile={}) {
  return {
    id: profile.id ?? null,
    rounding: profile.rounding ?? "floor",
    immunities: normalizeTypedAdjustments(profile.immunities ?? profile.immune, {
      kind: DAMAGE_ADJUSTMENT_KINDS.IMMUNITY,
      multiplier: 0
    }),
    resistances: normalizeTypedAdjustments(profile.resistances ?? profile.resistant, {
      kind: DAMAGE_ADJUSTMENT_KINDS.RESISTANCE,
      multiplier: 0.5
    }),
    vulnerabilities: normalizeTypedAdjustments(profile.vulnerabilities ?? profile.vulnerable, {
      kind: DAMAGE_ADJUSTMENT_KINDS.VULNERABILITY,
      multiplier: 2
    }),
    absorptions: normalizeAmountAdjustments(profile.absorptions ?? profile.damageAbsorptions ?? profile.absorption, "absorption",
      entry => ({resourceId: String(entry.resourceId ?? entry.resource ?? entry.targetResourceId ?? "health")})),
    reductions: normalizeAmountAdjustments(profile.reductions ?? profile.damageReductions ?? profile.reduction, "reduction",
      // `limit`: not taken off, but the most one hit deals ("ceiling") or the least that harms ("threshold").
      entry => ({...(entry.attackOnly === true ? {attackOnly: true} : {}), ...(["ceiling", "threshold"].includes(entry.limit) ? {limit: entry.limit} : {}),
        ...(entry.afterResistance === true ? {afterResistance: true} : {}), ...(entry.reaction === true ? {reaction: true} : {}), ...causesOf(entry)})),
    // Damage types its creature's own reductions leave alone (its attacker's `ignore-reduction`; `*`: every type), absent for almost all.
    ...(profile.ignoresReduction?.length ? {ignoresReduction: [...new Set(profile.ignoresReduction.map(String))]} : {}),
    // Damage types whose Resistance the damage ignores (its attacker's: Boon of Irresistible Offense).
    ignoresResistance: [...new Set((profile.ignoresResistance ?? []).map(String))],
    // ... and whose Immunity it ignores (`ignore-immunity`); absent for almost all damage.
    ...(profile.ignoresImmunity?.length ? {ignoresImmunity: [...new Set(profile.ignoresImmunity.map(String))]} : {}),
    // ... and whose Immunity counts as Resistance (`lower-immunity`).
    ...(profile.lowersImmunity?.length ? {lowersImmunity: [...new Set(profile.lowersImmunity.map(String))]} : {}),
    // A vehicle's or object's Damage Threshold (DMG 2024): less damage than this from one source is superficial.
    damageThreshold: Math.max(0, finiteNumber(profile.damageThreshold) ?? 0),
    // Its dealer's damage counts this many times over, before its creature's own adjustments (`double`, `half`: damageMultiplier).
    ...(((finiteNumber(profile.damageMultiplier) > 0) && (Number(profile.damageMultiplier) !== 1)) ? {damageMultiplier: Number(profile.damageMultiplier)} : {}),
    metadata: clonePlain(profile.metadata ?? {}) ?? {}
  };
}

export function mergeDamageAdjustmentProfiles(...profiles) {
  const normalized = profiles.filter(Boolean).map(normalizeDamageAdjustmentProfile);
  if ( !normalized.length ) return normalizeDamageAdjustmentProfile();
  return {
    id: normalized.map(profile => profile.id).filter(Boolean).join("+") || null,
    rounding: normalized.at(-1)?.rounding ?? "floor",
    immunities: normalized.flatMap(profile => profile.immunities),
    resistances: normalized.flatMap(profile => profile.resistances),
    vulnerabilities: normalized.flatMap(profile => profile.vulnerabilities),
    absorptions: normalized.flatMap(profile => profile.absorptions),
    reductions: normalized.flatMap(profile => profile.reductions),
    ignoresResistance: [...new Set(normalized.flatMap(profile => profile.ignoresResistance))],
    ...(normalized.some(profile => profile.ignoresImmunity)
      ? {ignoresImmunity: [...new Set(normalized.flatMap(profile => profile.ignoresImmunity ?? []))]} : {}),
    ...(normalized.some(profile => profile.lowersImmunity)
      ? {lowersImmunity: [...new Set(normalized.flatMap(profile => profile.lowersImmunity ?? []))]} : {}),
    ...(normalized.some(profile => profile.ignoresReduction)
      ? {ignoresReduction: [...new Set(normalized.flatMap(profile => profile.ignoresReduction ?? []))]} : {}),
    damageThreshold: Math.max(...normalized.map(profile => profile.damageThreshold)),
    ...(normalized.some(profile => profile.damageMultiplier)
      ? {damageMultiplier: Math.max(...normalized.map(profile => profile.damageMultiplier).filter(Boolean))} : {}),
    metadata: Object.assign({}, ...normalized.map(profile => profile.metadata ?? {}))
  };
}

/* -------------------------------------------- */

function applyImmunities(components, profile) {
  const applications = [];
  // What an Immunity that `heals` gives back: an absorption of its whole damage with no pool, so it heals (damage-durability).
  const absorptionResults = [];
  const adjustedComponents = components.map(component => {
    if ( component.unreducible ) return component;
    // One lowered to Resistance (`lower-immunity`) halves the damage later instead, as it too names the type.
    const immunities = profile.immunities.filter(adjustment => matchesComponent(component, adjustment)
      && !immunityIgnored(component, adjustment, profile) && !(profile.lowersImmunity?.includes(component.damageType)
        && (adjustment.damageTypes ?? []).includes(component.damageType)));
    if ( !immunities.length ) return component;
    const adjusted = adjustedComponent(component, 0, [{
      kind: DAMAGE_ADJUSTMENT_KINDS.IMMUNITY,
      ids: immunities.map(adjustment => adjustment.id).filter(Boolean),
      damageType: component.damageType,
      originalAmount: component.amount,
      adjustedAmount: 0
    }]);
    applications.push(...adjusted.adjustments);
    const healing = immunities.find(adjustment => adjustment.heals);
    if ( healing && (component.amount > 0) ) absorptionResults.push({kind: DAMAGE_ADJUSTMENT_KINDS.ABSORPTION, id: healing.id,
      absorptionType: DAMAGE_REDUCTION_TYPES.FLAT, resourceId: "health", requestedAmount: component.amount, absorbedAmount: component.amount,
      remainingAmount: 0, metadata: clonePlain(healing.metadata) ?? {}});
    return adjusted;
  });
  return {components: adjustedComponents, applications, absorptionResults};
}

/**
 * Damage that ignores Immunity to its type (Overchannel's backlash: `ignoreImmunity`). Its attacker's damage of a type it
 * ignores Immunity to skips only an Immunity naming that type, as for Resistance.
 */
function immunityIgnored(component, adjustment, profile) {
  return component.ignoreImmunity || (profile.ignoresImmunity?.includes(component.damageType)
    && (adjustment.damageTypes ?? []).includes(component.damageType));
}

/**
 * Resistance, then Vulnerability, over the total of each damage type within this hit (Q20): two 3-Fire parts with
 * Resistance deal 3, not 1 + 1, and 5 Fire with both deals 4 (halved and rounded down, then doubled). Parts of one type
 * that get the same Resistance and Vulnerability multipliers are totalled; one that gets others (an `ignoreResistance`
 * part, a tag-matched Resistance that leaves the others whole) stays apart. A `wholeHit` adjustment (Uncanny Dodge's
 * halving of the attack), applied before them by its caller, is over the hit's total across types (Q94 (b) default); one
 * without it, even of every type (Petrified's), stays per type. Each part keeps its share, for the card.
 */
function applyMultipliers(components, profile) {
  const groups = new Map();
  const parts = [];
  components.forEach((component, index) => {
    if ( component.adjustments.some(entry => entry.kind === DAMAGE_ADJUSTMENT_KINDS.IMMUNITY) ) return;
    // Damage that ignores Resistance outright (`ignoreResistance`: Overchannel's backlash) skips every Resistance to it.
    // Its attacker's damage of a type it ignores Resistance to (Boon of Irresistible Offense) skips only the Resistance
    // that names that type; a halving of every type (Uncanny Dodge's) is not that Resistance and still applies.
    // A lowered Immunity is no Resistance to ignore: it halves unless Immunity itself is ignored.
    const ignored = adjustment => adjustment.lowered ? immunityIgnored(component, adjustment, profile)
      : component.ignoreResistance || (profile.ignoresResistance.includes(component.damageType)
        && (adjustment.damageTypes ?? []).includes(component.damageType));
    // Damage that can't be reduced (`unreducible`) skips every halving, Uncanny Dodge's too.
    const resistances = component.unreducible ? [] : profile.resistances.filter(adjustment => matchesComponent(component, adjustment) && !ignored(adjustment));
    const vulnerabilities = profile.vulnerabilities.filter(adjustment => matchesComponent(component, adjustment));
    if ( !resistances.length && !vulnerabilities.length ) return;
    // 2024: several Resistances (or Vulnerabilities) to the same damage count as one: a Tiefling's legacy and its species
    // trait halve it once, not to a quarter. The strongest of each applies.
    const resistance = resistances.length ? Math.min(...resistances.map(adjustment => adjustment.multiplier)) : 1;
    const vulnerability = vulnerabilities.length ? Math.max(...vulnerabilities.map(adjustment => adjustment.multiplier)) : 1;
    const wholeHit = [...resistances, ...vulnerabilities].every(adjustment => adjustment.wholeHit);
    const key = JSON.stringify([wholeHit, wholeHit ? null : component.damageType, resistance, vulnerability]);
    if ( !groups.has(key) ) groups.set(key, {indices: [], resistance, vulnerability});
    groups.get(key).indices.push(index);
    parts[index] = [...resistances, ...vulnerabilities].map(adjustment => adjustment.id).filter(Boolean);
  });

  const adjustedComponents = [...components];
  const applications = [];
  for ( const {indices, resistance, vulnerability} of groups.values() ) {
    const amounts = indices.map(index => components[index].amount);
    const total = roundAmount(roundAmount(amounts.reduce((sum, amount) => sum + amount, 0) * resistance, profile.rounding)
      * vulnerability, profile.rounding);
    const shares = splitTotal(total, amounts);
    indices.forEach((index, n) => {
      const component = components[index];
      adjustedComponents[index] = adjustedComponent(component, shares[n], [{
        kind: "multiplier",
        ids: parts[index],
        damageType: component.damageType,
        multiplier: resistance * vulnerability,
        originalAmount: component.amount,
        adjustedAmount: shares[n]
      }]);
      applications.push(adjustedComponents[index].adjustments.at(-1));
    });
  }
  return {components: adjustedComponents, applications};
}

/** `total` split over parts in proportion to `amounts`, whole shares going to the largest remainders first. */
export function splitTotal(total, amounts) {
  const sum = amounts.reduce((value, amount) => value + amount, 0);
  if ( !(sum > 0) ) return amounts.map(() => 0);
  const exact = amounts.map(amount => (total * amount) / sum);
  if ( !Number.isInteger(total) ) return exact;
  const shares = exact.map(Math.floor);
  let left = total - shares.reduce((value, share) => value + share, 0);
  const order = exact.map((_, index) => index).sort((a, b) => ((exact[b] - shares[b]) - (exact[a] - shares[a])) || (a - b));
  for ( const index of order ) {
    if ( left <= 0 ) break;
    shares[index] += 1;
    left -= 1;
  }
  return shares;
}

function applyAbsorptions(components, profile) {
  let adjustedComponents = components.map(component => ({...component, adjustments: [...(component.adjustments ?? [])]}));
  const applications = [];
  const absorptionResults = [];
  // What each pool (`metadata.fromPool`: DamageAbsorption) has left: several absorptions naming one pool, each with its
  // own types, share what it holds, each taking from what the earlier ones left.
  const poolsLeft = new Map();
  for ( const absorption of profile.absorptions ) {
    const matchingTotal = adjustedComponents
      .filter(component => matchesComponent(component, absorption))
      .reduce((sum, component) => sum + component.amount, 0);
    // Keyed by whose pool it is too (`metadata.payer`: another creature's ward, Projected Ward), so two creatures' pools of
    // one id are two pools.
    const payer = absorption.metadata?.payer;
    const pool = absorption.metadata?.fromPool
      ? `${payer?.tokenId ?? payer?.actorId ?? ""}:${absorption.metadata.fromPool}` : null;
    const own = adjustmentAmountFor(absorption, matchingTotal, profile.rounding);
    const absorptionAmount = poolsLeft.has(pool) ? Math.min(own, poolsLeft.get(pool)) : own;
    if ( absorptionAmount <= 0 || matchingTotal <= 0 ) {
      const result = {
        kind: DAMAGE_ADJUSTMENT_KINDS.ABSORPTION,
        id: absorption.id,
        absorptionType: absorption.type,
        resourceId: absorption.resourceId,
        requestedAmount: absorptionAmount,
        absorbedAmount: 0,
        remainingAmount: absorptionAmount,
        metadata: clonePlain(absorption.metadata) ?? {}
      };
      applications.push(result);
      absorptionResults.push(result);
      continue;
    }

    let remaining = absorptionAmount;
    let absorbedAmount = 0;
    adjustedComponents = adjustedComponents.map(component => {
      if ( remaining <= 0 || !matchesComponent(component, absorption) || component.amount <= 0 ) return component;
      const absorbed = Math.min(component.amount, remaining);
      remaining -= absorbed;
      absorbedAmount += absorbed;
      return adjustedComponent(component, component.amount - absorbed, [{
        kind: DAMAGE_ADJUSTMENT_KINDS.ABSORPTION,
        id: absorption.id,
        absorptionType: absorption.type,
        resourceId: absorption.resourceId,
        requestedAmount: absorptionAmount,
        absorbedAmount: absorbed,
        remainingAmount: remaining,
        metadata: clonePlain(absorption.metadata) ?? {}
      }]);
    });
    const result = {
      kind: DAMAGE_ADJUSTMENT_KINDS.ABSORPTION,
      id: absorption.id,
      absorptionType: absorption.type,
      resourceId: absorption.resourceId,
      requestedAmount: absorptionAmount,
      absorbedAmount,
      remainingAmount: remaining,
      metadata: clonePlain(absorption.metadata) ?? {}
    };
    applications.push(result);
    absorptionResults.push(result);
    if ( pool ) poolsLeft.set(pool, remaining);
  }

  return {components: adjustedComponents, applications, absorptionResults};
}

function applyReductions(components, profile) {
  let adjustedComponents = components.map(component => ({...component, adjustments: [...(component.adjustments ?? [])]}));
  const applications = [];
  // Damage that ignores its creature's own reductions is still reduced by a reaction to it.
  const ignored = type => ["*", type].some(each => profile.ignoresReduction?.includes(each));
  const reduces = (component, reduction) => !component.unreducible && matchesComponent(component, reduction) && (reduction.reaction || !ignored(component.damageType));
  for ( const reduction of profile.reductions ) {
    const matchingTotal = adjustedComponents
      .filter(component => reduces(component, reduction))
      .reduce((sum, component) => sum + component.amount, 0);
    const reductionAmount = adjustmentAmountFor(reduction, matchingTotal, profile.rounding);
    if ( reductionAmount <= 0 || matchingTotal <= 0 ) {
      applications.push({
        kind: DAMAGE_ADJUSTMENT_KINDS.REDUCTION,
        id: reduction.id,
        reductionType: reduction.type,
        requestedAmount: reductionAmount,
        appliedAmount: 0,
        remainingAmount: reductionAmount
      });
      continue;
    }

    let remaining = reductionAmount;
    let appliedAmount = 0;
    adjustedComponents = adjustedComponents.map(component => {
      if ( remaining <= 0 || !reduces(component, reduction) || component.amount <= 0 ) return component;
      const applied = Math.min(component.amount, remaining);
      remaining -= applied;
      appliedAmount += applied;
      return adjustedComponent(component, component.amount - applied, [{
        kind: DAMAGE_ADJUSTMENT_KINDS.REDUCTION,
        id: reduction.id,
        reductionType: reduction.type,
        requestedAmount: reductionAmount,
        appliedAmount: applied,
        remainingAmount: remaining
      }]);
    });
    applications.push({
      kind: DAMAGE_ADJUSTMENT_KINDS.REDUCTION,
      id: reduction.id,
      reductionType: reduction.type,
      requestedAmount: reductionAmount,
      appliedAmount,
      remainingAmount: remaining
    });
  }

  return {components: adjustedComponents, applications};
}

/**
 * Each `limit: "ceiling"`: the damage of its types this hit deals, held to its amount and split back over their parts. An
 * `unreducible` part is dealt beside it.
 */
function applyDamageCeilings(components, ceilings) {
  const applications = [];
  for ( const {id, amount, ...ceiling} of ceilings ) {
    const amounts = components.map(component => ((matchesComponent(component, ceiling) && !component.unreducible) ? component.amount : 0));
    const total = amounts.reduce((sum, each) => sum + each, 0);
    if ( total <= amount ) continue;
    const shares = splitTotal(amount, amounts);
    components = components.map((component, index) => (amounts[index] ? adjustedComponent(component, shares[index],
      [{kind: DAMAGE_ADJUSTMENT_KINDS.CEILING, id, ceiling: amount, prevented: amounts[index] - shares[index]}]) : component));
    applications.push({kind: DAMAGE_ADJUSTMENT_KINDS.CEILING, id, ceiling: amount, prevented: total - amount});
  }
  return {components, applications};
}

/**
 * DMG 2024 Damage Threshold: "immunity to all damage unless it takes an amount of damage from a single attack or effect
 * equal to or greater than its damage threshold, in which case it takes damage as normal". The single source is this
 * damage result, after its other adjustments; what a ceiling held back still counts toward it. A rule's own
 * (`limit: "threshold"`) judges and stops the damage of its types alone; the creature's is judged last, on what is left.
 * An `unreducible` part counts toward it and is never stopped.
 */
function applyDamageThresholds(components, thresholds) {
  const applications = [];
  for ( const {id, amount: threshold, ...limit} of thresholds ) {
    const counts = component => matchesComponent(component, limit);
    const counted = components.filter(counts);
    const total = counted.reduce((sum, component) => sum + component.amount, 0);
    const heldBack = counted.flatMap(component => component.adjustments).filter(entry => entry.kind === DAMAGE_ADJUSTMENT_KINDS.CEILING)
      .reduce((sum, entry) => sum + entry.prevented, 0);
    if ( !(threshold > 0) || !(total > 0) || ((total + heldBack) >= threshold) ) continue;
    const named = id ? {id} : {};
    const stopped = component => counts(component) && !component.unreducible;
    const prevented = components.filter(stopped).reduce((sum, component) => sum + component.amount, 0);
    if ( !(prevented > 0) ) continue;
    components = components.map(component => (stopped(component) ? adjustedComponent(component, 0,
      [{kind: DAMAGE_ADJUSTMENT_KINDS.THRESHOLD, ...named, threshold, before: component.amount}]) : component));
    applications.push({kind: DAMAGE_ADJUSTMENT_KINDS.THRESHOLD, ...named, threshold, prevented});
  }
  return {components, applications};
}

function adjustedComponent(component, amount, adjustments) {
  return {
    ...component,
    amount,
    adjustments: [...(component.adjustments ?? []), ...adjustments]
  };
}

function adjustmentAmountFor(adjustment, matchingTotal, rounding) {
  return (adjustment.type === DAMAGE_REDUCTION_TYPES.SCALED)
    ? roundAmount(matchingTotal * adjustment.scale, adjustment.rounding ?? rounding) : adjustment.amount;
}

function hasValidAmount(adjustment) {
  const amount = (adjustment.type === DAMAGE_REDUCTION_TYPES.SCALED) ? adjustment.scale : adjustment.amount;
  return finiteNumber(amount) != null && amount >= 0;
}

function matchesComponent(component, adjustment) {
  const damageTypes = adjustment.damageTypes ?? [];
  const tags = adjustment.tags ?? [];
  if ( !damageTypes.length && !tags.length ) return true;
  return damageTypes.includes(component.damageType) || tags.some(tag => (component.tags ?? []).includes(tag));
}

/** `{from, notFrom}`: the causes an adjustment is limited to, and those it never counts for, when it names any (causedProfile). */
function causesOf(data) {
  const from = uniqueStrings(data.from);
  const notFrom = uniqueStrings(data.notFrom);
  return {...(from.length ? {from} : {}), ...(notFrom.length ? {notFrom} : {})};
}

function normalizeTypedAdjustments(value, defaults) {
  return normalizeAdjustmentEntries(value).map((entry, index) => {
    const data = typeof entry === "string" ? {damageTypes: [entry]} : entry;
    return {
      id: data.id ?? `${defaults.kind}:${index}`,
      kind: defaults.kind,
      damageTypes: uniqueStrings(data.damageTypes ?? data.types ?? data.type ?? data.damageType),
      tags: uniqueStrings(data.tags ?? []),
      multiplier: finiteNumber(data.multiplier ?? data.amountMultiplier) ?? defaults.multiplier,
      // Over the hit's total across types rather than each type's (Uncanny Dodge's halving of the attack: Q94 (b)).
      wholeHit: data.wholeHit === true,
      ...(data.heals === true ? {heals: true} : {}),
      ...causesOf(data),
      metadata: clonePlain(data.metadata ?? {}) ?? {}
    };
  });
}

/** Reductions or absorptions (`kind`): a plain number is a flat amount of any damage. `own` gives what only that kind has. */
function normalizeAmountAdjustments(value, kind, own) {
  return normalizeAdjustmentEntries(value).map((given, index) => {
    const entry = typeof given === "number" ? {amount: given} : given;
    return {
      id: entry.id ?? `${kind}:${index}`,
      type: normalizeAmountType(entry),
      amount: finiteNumber(entry.amount ?? entry.value ?? entry.flat ?? entry.rolled ?? entry.roll),
      scale: finiteNumber(entry.scale ?? entry.multiplier ?? entry.percent ?? entry.percentage),
      formula: entry.formula ?? entry.dice?.formula ?? null,
      damageTypes: uniqueStrings(entry.damageTypes ?? entry.types ?? entry.damageType),
      tags: uniqueStrings(entry.tags ?? []),
      rounding: entry.rounding ?? null,
      ...own(entry),
      metadata: clonePlain(entry.metadata ?? {}) ?? {}
    };
  });
}

function normalizeAmountType(entry) {
  const normalized = String(entry.type ?? "").toLowerCase();
  if ( Object.values(DAMAGE_REDUCTION_TYPES).includes(normalized) ) return normalized;
  if ( entry.scale != null || entry.percent != null || entry.percentage != null ) return DAMAGE_REDUCTION_TYPES.SCALED;
  if ( entry.rolled != null || entry.roll != null || entry.formula != null || entry.dice ) return DAMAGE_REDUCTION_TYPES.ROLLED;
  return DAMAGE_REDUCTION_TYPES.FLAT;
}

function normalizeAdjustmentEntries(value) {
  if ( value == null || value === false ) return [];
  if ( Array.isArray(value) ) return value.flatMap(normalizeAdjustmentEntries);
  if ( typeof value === "string" || typeof value === "number" ) return [value];
  if ( typeof value !== "object" ) return [];
  if ( isSingleAdjustmentObject(value) ) return [value];
  return Object.entries(value)
    .filter(([, entry]) => entry !== false && entry != null)
    .map(([damageType, entry]) => typeof entry === "object"
      ? {damageTypes: [damageType], ...entry}
      : {damageTypes: [damageType]});
}

function isSingleAdjustmentObject(value) {
  return ["id", "damageType", "damageTypes", "types", "tags", "amount", "value", "flat", "scale", "rolled", "roll", "formula", "dice", "multiplier", "type", "resourceId", "resource", "targetResourceId"]
    .some(key => Object.hasOwn(value, key));
}

function normalizeDamageComponentForAdjustment(component={}) {
  return {
    ...clonePlain(component),
    amount: Math.max(finiteNumber(component.amount ?? component.total ?? component.value) ?? 0, 0),
    damageType: String(component.damageType ?? component.type ?? "untyped"),
    tags: uniqueStrings(component.tags ?? []),
    metadata: clonePlain(component.metadata ?? {}) ?? {},
    adjustments: []
  };
}

export function groupByDamageType(components) {
  const groups = {};
  for ( const component of components ) {
    groups[component.damageType] = (groups[component.damageType] ?? 0) + component.amount;
  }
  return groups;
}

function roundAmount(value, rounding) {
  switch ( rounding ) {
    case "ceil": return Math.ceil(value);
    case "round": return Math.round(value);
    case "none": return value;
    case "floor":
    default: return Math.floor(value);
  }
}
