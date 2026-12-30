import {ROLL_MODES} from "../helpers/rolls.mjs";
import {amountRanges} from "../helpers/amount-ranges.mjs";
import {resolveActionDamage, resolveActionHealing, resolveDamageDurability, resolveHealingDurability} from "./action-resolver.mjs";
import {furtherHitDamage, outcomeEnds, zeroHpOutcomes} from "./action-pipeline-resolver.mjs";

/** The highest d20 of a hit that is no critical one: what an extra asking for a number on the d20 is judged by. */
const HIGHEST_HIT = 19;
const CONTEXT = Object.freeze({action: null, source: null, targets: []});

/**
 * What an Action's damage or healing comes to on one target before anything is rolled, at its least and its most, worked
 * out by the resolvers that judge a roll (resolveActionDamage, resolveDamageDurability, resolveActionHealing). Nothing is
 * spent, rolled or written.
 *
 * `target` is its refs, `count` how many of the Action's hits it takes (a ray each its own damage roll), `rollMode` and
 * `critical` its attack's, `overrides` its save's (Evasion). `durability` holds what the creature brings, as the damage
 * stage takes it (`zeroHpByTarget` and `deathWardsByTarget` with sure rules only, never one that asks for a save);
 * without it the amounts are as dealt.
 * @returns {{damage: {full: object, saved: object|null}|null, healing: object|null}} each figure `{ranges, total, each, ends}`:
 *   `each` the least and most any one hit comes to when there are several, `ends.min` and `ends.max` the plans made at that end (null without `durability`).
 */
export function previewTargetOutcome(definition, {actorSystem=null, damage=null, healing=null, target, count=1, rollMode=ROLL_MODES.NORMAL,
  critical=false, overrides=[], saves=["failure", "success"], durability=null, stateOf=null, heals=() => true}={}) {
  const first = outcomeEnds(definition, {actorSystem, damage, healing, critical});
  // A further hit's dice don't explode (explodedDice).
  const further = (definition.attack && (count > 1)) ? outcomeEnds({...definition, damage: (definition.damage ?? []).map(({explode: _explode, ...part}) => part)},
    {actorSystem, damage: damage && furtherHitDamage(damage), critical}) : first;
  const contexts = Array.from({length: count}, (_, instance) => ({target, selected: true, ...((count > 1) ? {instance} : {})}));

  const dealt = (end, saved) => {
    const values = first.damage?.[end];
    const own = further.damage?.[end];
    if ( !values || !own ) return null;
    const roll = {die: (end === "min") ? 1 : critical ? 20 : HIGHEST_HIT, mode: rollMode};
    const attackResolution = definition.attack ? {hits: contexts.map(targetContext => ({target, targetContext, outcome: critical ? "criticalHit" : "hit", roll})), misses: []} : null;
    const saveResolution = saved ? {results: [{ok: true, target, outcome: saved, success: saved === "success", targetContext: {target, overrides}}]} : null;
    const rolled = {...values, targetContexts: contexts,
      ...((definition.attack && (count > 1)) ? {byInstance: Object.fromEntries(contexts.slice(1).map(({instance}) => [instance, own]))} : {})};
    const damageResolution = resolveActionDamage({damage: rolled, attackResolution, saveResolution, targetResolution: null, actionContext: CONTEXT, stateOf});
    if ( !damageResolution.ok ) return null;
    if ( !durability ) return {results: damageResolution.results, plans: null};
    const planned = resolveDamageDurability({damage: rolled, durability, damageResolution, actionContext: CONTEXT});
    if ( !planned?.ok ) return null;
    // What keeps it up at 0 for sure is counted as the damage stage counts it.
    const {durabilityResolution} = zeroHpOutcomes({results: {attackResolution}}, {durability}, planned);
    return {results: planned.adjustedDamageResults, plans: durabilityResolution.mutationPlans.filter(entry => entry.type === "durabilityDamage").map(entry => entry.plan)};
  };

  const restored = end => {
    const values = first.healing?.[end];
    if ( !values ) return null;
    const healingResolution = resolveActionHealing({healing: {...values, targetContexts: contexts, maximumByTarget: healing?.maximumByTarget}, targetResolution: null, actionContext: CONTEXT, heals});
    if ( !healingResolution.ok ) return null;
    if ( !durability ) return {results: healingResolution.results, plans: null};
    const planned = resolveHealingDurability({healing: values, durability, healingResolution, actionContext: CONTEXT});
    return planned?.ok ? {results: healingResolution.results, plans: planned.mutationPlans.map(entry => entry.plan)} : null;
  };

  const save = Boolean(definition.save);
  const full = damage || definition.damage?.length ? figure(end => dealt(end, save ? saves[0] : null), "damageType") : null;
  const passed = (save && full && (saves.length > 1)) ? figure(end => dealt(end, "success"), "damageType") : null;
  return {damage: full && {full, saved: passed && (JSON.stringify(passed.ranges) !== JSON.stringify(full.ranges)) ? passed : null},
    healing: definition.healing?.length ? figure(restored, "healingType") : null};
}

/** Both ends of an outcome put together; null when either can't be known. */
function figure(at, typeKey) {
  const [min, max] = [at("min"), at("max")];
  if ( !min || !max ) return null;
  const of = end => ({components: end.results.flatMap(result => result.components ?? [])});
  const totalOf = result => (result?.components ?? []).reduce((sum, component) => sum + (component.metadata?.subtract ? 0 : Number(component.amount) || 0), 0);
  const [lows, highs] = [min, max].map(end => end.results.map(totalOf));
  const sum = totals => totals.reduce((all, one) => all + one, 0);
  const total = {min: sum(lows), max: sum(highs)};
  let ranges = amountRanges({min: of(min), max: of(max)}, typeKey);
  // A type picked for this creature may be another at its most than at its least: only the total is sure then.
  const typesOf = end => new Set(of(end).components.map(component => component[typeKey])).size;
  if ( ranges.length > Math.max(typesOf(min), typesOf(max)) ) ranges = [{type: "", ...total}];
  return {ranges, total, each: (lows.length > 1) ? {min: Math.min(...lows), max: Math.max(...highs)} : null,
    ends: min.plans ? {min: min.plans, max: max.plans} : null};
}
