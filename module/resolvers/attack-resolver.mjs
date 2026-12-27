export const ATTACK_RESOLVER_CODES = Object.freeze({
  OK: "OK",
  NO_TARGETS: "NO_TARGETS",
  NO_ATTACKABLE_TARGETS: "NO_ATTACKABLE_TARGETS",
  TARGET_SKIPPED: "TARGET_SKIPPED",
  MISSING_ATTACK_TOTAL: "MISSING_ATTACK_TOTAL",
  MISSING_DEFENSE: "MISSING_DEFENSE"
});

export const ATTACK_OUTCOMES = Object.freeze({
  CRITICAL_HIT: "criticalHit",
  HIT: "hit",
  MISS: "miss",
  CRITICAL_MISS: "criticalMiss"
});

export const ATTACK_DEFAULT_POLICY = Object.freeze({
  hitOnTie: true,
  naturalCriticalHits: true,
  naturalCriticalMisses: true,
  criticalHitThreshold: 20,
  criticalOnDoubles: false,
  criticalMissThreshold: 1
});

/* -------------------------------------------- */

export function createAttackRoll({
  total=null,
  die=null,
  formula=null,
  mode=null,
  statistic=null,
  modifiers=[],
  metadata={}
}={}) {
  return normalizeAttackRoll({total, die, formula, mode, statistic, modifiers, metadata});
}

/* -------------------------------------------- */

export function createAttackDefense({
  value=null,
  slug="ac",
  label=null,
  source=null,
  metadata={}
}={}) {
  return normalizeDefense({value, slug, label, source, metadata});
}

/* -------------------------------------------- */

export function resolveAttackAgainstDefense({
  roll,
  defense,
  target=null,
  policy={},
  context={}
}={}) {
  const normalizedRoll = normalizeAttackRoll(roll);
  const normalizedDefense = normalizeDefense(defense);
  const targetRef = target ? normalizeTargetRef(target) : null;

  if ( normalizedRoll.total == null ) {
    return attackFailure(ATTACK_RESOLVER_CODES.MISSING_ATTACK_TOTAL, {
      roll: normalizedRoll,
      defense: normalizedDefense,
      target: targetRef,
      context,
      reason: "attack total is required"
    });
  }
  if ( normalizedDefense.value == null ) {
    return attackFailure(ATTACK_RESOLVER_CODES.MISSING_DEFENSE, {
      roll: normalizedRoll,
      defense: normalizedDefense,
      target: targetRef,
      context,
      reason: "target defense is required"
    });
  }

  const activePolicy = normalizePolicy(policy);
  const margin = normalizedRoll.total - normalizedDefense.value;
  // The d20 as it counts (Trance of Order: a 9 or lower counts as 10, so a natural 1 is no miss); `die` stays as rolled.
  const counted = (normalizedRoll.die == null) ? null : Math.max(normalizedRoll.die, normalizedRoll.naturalMinimum ?? 0);
  const naturalCritical = isNaturalCriticalHit(counted, activePolicy);
  // A critical hit a feature made a normal one (Guardian Emblem's `notCritical`) still hits.
  const criticalHit = naturalCritical && !normalizedRoll.metadata?.notCritical;
  const criticalMiss = isNaturalCriticalMiss(counted, activePolicy);
  // A roll a feature turned into a hit (Peerless Aim's `forcedHit`) hits, even on a natural 1; a critical stays one.
  const judged = ((normalizedRoll.metadata?.forcedHit || naturalCritical) && !criticalHit) ? ATTACK_OUTCOMES.HIT
    : attackOutcome({criticalHit, criticalMiss, margin, policy: activePolicy});
  // A hit whose two d20s show the same number (`criticalOnDoubles`); it still has to hit.
  const outcome = ((judged === ATTACK_OUTCOMES.HIT) && activePolicy.criticalOnDoubles && (normalizedRoll.doubles === normalizedRoll.die) && normalizedRoll.doubles
    && !normalizedRoll.metadata?.notCritical) ? ATTACK_OUTCOMES.CRITICAL_HIT : judged;

  return {
    ok: true,
    code: ATTACK_RESOLVER_CODES.OK,
    outcome,
    hit: outcome === ATTACK_OUTCOMES.CRITICAL_HIT || outcome === ATTACK_OUTCOMES.HIT,
    critical: outcome === ATTACK_OUTCOMES.CRITICAL_HIT || outcome === ATTACK_OUTCOMES.CRITICAL_MISS,
    margin,
    roll: normalizedRoll,
    defense: normalizedDefense,
    target: targetRef,
    context: clonePlain(context) ?? {}
  };
}

/* -------------------------------------------- */

export function resolveAttackTargets({
  roll,
  targetContexts=[],
  targets=[],
  defense=null,
  defenseKey="ac",
  policy={},
  context={}
}={}) {
  const contexts = normalizeTargetContexts({targetContexts, targets});
  if ( !contexts.length ) {
    return {
      ok: false,
      code: ATTACK_RESOLVER_CODES.NO_TARGETS,
      results: [],
      hits: [],
      misses: [],
      criticals: [],
      failures: [],
      skipped: []
    };
  }

  const results = contexts.map(targetContext => resolveAttackTarget({
    roll,
    targetContext,
    defense,
    defenseKey,
    policy,
    context
  }));
  const attempted = results.filter(result => result.code !== ATTACK_RESOLVER_CODES.TARGET_SKIPPED);
  const failures = attempted.filter(result => !result.ok);
  const hits = attempted.filter(result => result.ok && result.hit);
  const misses = attempted.filter(result => result.ok && !result.hit);
  const criticals = attempted.filter(result => result.ok && result.critical);
  const skipped = results.filter(result => result.code === ATTACK_RESOLVER_CODES.TARGET_SKIPPED);
  const code = failures[0]?.code ?? (attempted.length ? ATTACK_RESOLVER_CODES.OK : ATTACK_RESOLVER_CODES.NO_ATTACKABLE_TARGETS);

  return {
    ok: attempted.length > 0 && failures.length === 0,
    code,
    results,
    hits,
    misses,
    criticals,
    failures,
    skipped
  };
}

/* -------------------------------------------- */

function resolveAttackTarget({roll: shared, targetContext, defense, defenseKey, policy, context}) {
  const normalizedContext = normalizeTargetContext(targetContext);
  // One of several attacks, each with its own roll (Scorching Ray's rays: `targetContext.roll`).
  const roll = normalizedContext.roll ?? shared;
  if ( !normalizedContext.selected || normalizedContext.excluded || normalizedContext.resolutionState === "excluded" ) {
    return {
      ok: true,
      code: ATTACK_RESOLVER_CODES.TARGET_SKIPPED,
      outcome: null,
      hit: false,
      critical: false,
      margin: null,
      roll: normalizeAttackRoll(roll),
      defense: null,
      target: normalizeTargetRef(normalizedContext.target),
      targetContext: normalizedContext,
      context: clonePlain(context) ?? {},
      reason: "target is not selected for this resolution"
    };
  }

  // A bonus to this target's defense against this attack only (its cover: +2 or +5 AC).
  const sum = type => normalizedContext.overrides.filter(override => override?.type === type)
    .reduce((total, override) => total + (Number(override.value) || 0), 0);
  const raised = sum("defense-bonus");
  const baseDefense = resolveTargetDefense(normalizedContext, defenseKey, defense);
  const targetDefense = (raised && Number.isFinite(baseDefense.value)) ? {...baseDefense, value: baseDefense.value + raised} : baseDefense;
  // A bonus against this target only (high ground, Baldur's Gate 3); the natural die stays as rolled.
  const bonus = sum("attack-bonus");
  const total = Number(normalizeAttackRoll(roll).total);
  // No attack on this target is a critical hit (`no-critical`): its natural 20 only hits.
  const uncritical = normalizedContext.overrides.some(override => override?.type === "no-critical");
  const against = (bonus && Number.isFinite(total)) ? {...roll, total: total + bonus} : roll;
  const result = resolveAttackAgainstDefense({
    roll: uncritical ? {...normalizeAttackRoll(against), metadata: {...(against?.metadata ?? {}), notCritical: true}} : against,
    defense: targetDefense,
    target: normalizedContext.target,
    policy,
    context
  });
  // Every attack on this target misses (`automatic-miss`), a natural 20 or a roll made a hit too.
  if ( result.ok && normalizedContext.overrides.some(override => override?.type === "automatic-miss") ) {
    return {...result, outcome: ATTACK_OUTCOMES.MISS, hit: false, critical: false, targetContext: normalizedContext};
  }
  // A hit on this target lands on a decoy instead (Mirror Image's duplicate): a miss on the creature.
  const decoyOverride = normalizedContext.overrides.find(override => override?.type === "decoy");
  const decoy = Boolean(result.ok && result.hit && decoyOverride);
  // A hit on this target is a critical hit (an Unconscious creature struck from within 5 ft), unless made a normal one.
  const critical = !decoy && result.ok && result.hit && !result.roll?.metadata?.notCritical
    && normalizedContext.overrides.some(override => override?.type === "critical-on-hit");
  return {
    ...result,
    ...(critical ? {outcome: ATTACK_OUTCOMES.CRITICAL_HIT, critical: true} : {}),
    // Which reaction made it (`decoyFrom`: its Action's id), so only that one's effect is spent (Illusory Self is no duplicate).
    ...(decoy ? {outcome: ATTACK_OUTCOMES.MISS, hit: false, critical: false, decoy: true,
      ...(decoyOverride.from ? {decoyFrom: decoyOverride.from} : {})} : {}),
    targetContext: normalizedContext
  };
}

function attackOutcome({criticalHit, criticalMiss, margin, policy}) {
  if ( criticalHit ) return ATTACK_OUTCOMES.CRITICAL_HIT;
  if ( criticalMiss ) return ATTACK_OUTCOMES.CRITICAL_MISS;
  const hits = policy.hitOnTie ? margin >= 0 : margin > 0;
  return hits ? ATTACK_OUTCOMES.HIT : ATTACK_OUTCOMES.MISS;
}

function attackFailure(code, {roll, defense, target, context, reason}) {
  return {
    ok: false,
    code,
    outcome: null,
    hit: false,
    critical: false,
    margin: null,
    roll,
    defense,
    target,
    context: clonePlain(context) ?? {},
    reason
  };
}

function resolveTargetDefense(targetContext, defenseKey, fallback) {
  const key = defenseKey ?? "ac";
  const sources = [
    targetContext.defense,
    targetContext.defenses?.[key],
    targetContext.target?.defense,
    targetContext.target?.defenses?.[key],
    targetContext.target?.target?.defense,
    targetContext.target?.target?.defenses?.[key],
    targetContext.target?.actor?.defense,
    targetContext.target?.actor?.defenses?.[key],
    fallback
  ];
  return normalizeDefense(sources.find(source => source != null));
}

function normalizeAttackRoll(roll={}) {
  if ( typeof roll === "number" ) roll = {total: roll};
  return {
    total: finiteNumber(roll?.total),
    die: finiteNumber(roll?.die ?? roll?.natural ?? roll?.d20),
    ...(finiteNumber(roll?.naturalMinimum) > 1 ? {naturalMinimum: finiteNumber(roll.naturalMinimum)} : {}),
    // The number both its d20s show, void once something sets its d20 to another.
    ...(finiteNumber(roll?.doubles) ? {doubles: finiteNumber(roll.doubles)} : {}),
    formula: roll?.formula ?? null,
    mode: roll?.mode ?? null,
    statistic: roll?.statistic ? clonePlain(roll.statistic) : null,
    modifiers: (roll?.modifiers ?? []).map(clonePlain),
    metadata: clonePlain(roll?.metadata ?? {}) ?? {}
  };
}

function normalizeDefense(defense={}) {
  if ( typeof defense === "number" ) defense = {value: defense};
  return {
    value: finiteNumber(defense?.value ?? defense?.dc ?? defense?.total),
    slug: defense?.slug ?? defense?.key ?? "ac",
    label: defense?.label ?? null,
    source: defense?.source ? clonePlain(defense.source) : null,
    metadata: clonePlain(defense?.metadata ?? {}) ?? {}
  };
}

function normalizePolicy(policy={}) {
  return {
    ...ATTACK_DEFAULT_POLICY,
    ...clonePlain(policy)
  };
}

function normalizeTargetContexts({targetContexts, targets}) {
  if ( targetContexts.length ) return targetContexts.map(normalizeTargetContext);
  return targets.map(target => normalizeTargetContext({target, selected: true}));
}

function normalizeTargetContext(targetContext={}) {
  return {
    target: clonePlain(targetContext.target ?? targetContext) ?? {},
    selected: targetContext.selected ?? true,
    excluded: !!targetContext.excluded,
    resolutionState: targetContext.resolutionState ?? "normal",
    overrides: (targetContext.overrides ?? []).map(clonePlain),
    results: (targetContext.results ?? []).map(clonePlain),
    defense: targetContext.defense ? clonePlain(targetContext.defense) : null,
    defenses: clonePlain(targetContext.defenses ?? null),
    ...(Number.isInteger(targetContext.instance) ? {instance: targetContext.instance} : {}),
    ...(targetContext.roll != null ? {roll: clonePlain(targetContext.roll)} : {})
  };
}

function normalizeTargetRef(target={}) {
  return {
    id: target.target?.id ?? target.id ?? target.uuid ?? null,
    uuid: target.target?.uuid ?? target.uuid ?? null,
    actorId: target.target?.actorId ?? target.actorId ?? target.actor?.id ?? null,
    tokenId: target.target?.tokenId ?? target.tokenId ?? target.token?.id ?? null,
    name: target.target?.name ?? target.name ?? target.actor?.name ?? target.token?.name ?? null,
    type: target.target?.type ?? target.type ?? target.kind ?? null
  };
}

export function isNaturalCriticalHit(die, policy) {
  if ( die == null || !policy.naturalCriticalHits ) return false;
  return die >= policy.criticalHitThreshold;
}

function isNaturalCriticalMiss(die, policy) {
  if ( die == null || !policy.naturalCriticalMisses ) return false;
  return die <= policy.criticalMissThreshold;
}

function finiteNumber(value) {
  if ( value == null || value === "" ) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clonePlain(value) {
  if ( value == null ) return value;
  return JSON.parse(JSON.stringify(value));
}
