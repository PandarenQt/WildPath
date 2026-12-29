/**
 * A creature's senses (2024): Darkvision, Blindsight, Tremorsense, Truesight and Devil's Sight (it sees normally in
 * magical and nonmagical Darkness), each with a range in feet, from its
 * grants (`GrantSense` RuleElements on its species, features, gear and effects). Its Token's vision follows them
 * (documents/token.mjs), and the rules read them: Truesight sees the Invisible, Blindsight sees without sight. See
 * Invisibility (the spell) sees the Invisible too, and nothing else. `fogSight` sees through Heavily Obscured areas and
 * `ownAreaSight` through those its creature made, the light there still counting (attackSight). `etherealSight` sees into
 * the Ethereal Plane from another (a plane's `seenBy`, config.mjs). `blindBeyond` is a limit, not a sense: the creature
 * sees nothing beyond its range ("blind beyond this radius", a construct perceiving only by its Blindsight); 0 is no limit.
 * A sense that notices only some creatures (a grant with `of`) is kept apart (`system.limitedSenses`), judged on each one.
 */

import {conditionsFrom} from "./effect-sources.mjs";
import {evaluatePredicate} from "./predicates.mjs";

export const SENSES = Object.freeze(["darkvision", "blindsight", "tremorsense", "truesight", "devilsSight", "seeInvisibility",
  "fogSight", "ownAreaSight", "etherealSight", "blindBeyond"] as const);
export type Sense = typeof SENSES[number];
export type Senses = Record<Sense, number>;
/** A sense out to `range` feet of the creatures its predicate `of` holds for. */
export interface LimitedSense {sense: string; range: number; of: unknown}

/**
 * Each sense's best range among `grants` (`{sense, range}`), the tightest `blindBeyond` limit; 0 where none grants it.
 * Then each `add` grant's feet on top, for a sense another grant gave.
 */
export function bestSenses(grants: ReadonlyArray<{sense?: string; range?: number; add?: boolean; extend?: boolean; of?: unknown}> = []): Senses {
  const senses = Object.fromEntries(SENSES.map(sense => [sense, 0])) as Senses;
  for ( const grant of grants ) {
    const sense = String(grant?.sense ?? "") as Sense;
    if ( !SENSES.includes(sense) || grant.add || grant.extend || grant.of ) continue;
    const range = Number(grant.range) || 0;
    if ( sense !== "blindBeyond" ) senses[sense] = Math.max(senses[sense], range);
    else if ( range > 0 ) senses[sense] = senses[sense] ? Math.min(senses[sense], range) : range;
  }
  // One that gives its range or lengthens the sense by it (`extend`) adds either way.
  for ( const grant of grants ) {
    const sense = String(grant?.sense ?? "") as Sense;
    if ( grant?.extend && SENSES.includes(sense) ) senses[sense] = Math.max(senses[sense] + (Number(grant.range) || 0), 0);
  }
  const had = {...senses};
  for ( const grant of grants ) {
    const sense = String(grant?.sense ?? "") as Sense;
    if ( grant?.add && had[sense] ) senses[sense] = Math.max(senses[sense] + (Number(grant.range) || 0), 0);
  }
  return senses;
}

interface GroundToken {elevation?: number | null; level?: unknown; parent?: {levels?: {get?(id: string): {elevation?: {bottom?: number}} | undefined}} | null}

/**
 * The brightest of a creature's lights (`{bright, dim, angle?, sunlight?}`, by its dim radius), or null when it sheds none.
 * shortcut: a wider light hides a narrower one that is sunlight; upgrade when a creature sheds two at once in play.
 */
export function brightestLight(lights: ReadonlyArray<{bright?: number; dim?: number; angle?: number; sunlight?: boolean}> = []) {
  const best = [...lights].filter(light => (Number(light?.dim) || 0) > 0).sort((a, b) => (Number(b.dim) || 0) - (Number(a.dim) || 0))[0];
  return best ? {bright: Number(best.bright) || 0, dim: Number(best.dim) || 0, ...(best.angle ? {angle: Number(best.angle)} : {}),
    ...(best.sunlight ? {sunlight: true} : {})} : null;
}

/** Whether a Token stands on its Level's floor (Tremorsense feels only what touches the ground); unknown counts as on it. */
export function onGround(token: GroundToken | null | undefined): boolean {
  if ( !token ) return true;
  const floor = Number(token.parent?.levels?.get?.(String(token.level))?.elevation?.bottom) || 0;
  return (Number(token.elevation) || 0) <= floor;
}

interface Perceiver {statuses?: Iterable<string> | null; system?: {senses?: Partial<Senses> | null; limitedSenses?: readonly LimitedSense[] | null;
  unseenBy?: readonly unknown[] | null} | null}
type Health = {value?: number; max?: number} | undefined;

/**
 * Whether `predicate` holds for `creature` as another judges it: `actor`, `conditions`, `damaged` (missing any Hit Points)
 * and `fromSource.<status>`, a condition it has from that `other` creature.
 */
function fits(predicate: unknown, creature: Perceiver | null | undefined, other: Perceiver | null | undefined): boolean {
  if ( !creature ) return false;
  const health = (creature.system as {resources?: {health?: Health}} | null | undefined)?.resources?.health;
  return (evaluatePredicate as (predicate: unknown, context: unknown) => {ok: boolean})(predicate, {actor: creature,
    conditions: [...(creature.statuses ?? [])], damaged: Number(health?.value) < Number(health?.max),
    get fromSource() { return other ? (conditionsFrom as (holder: unknown, source: unknown) => Record<string, boolean>)(creature, other) : {}; }}).ok;
}

/** The feet `observer`'s `sense` reaches to notice `observed`: its own range, or a longer one it has of such creatures only. */
export function senseRange(observer: Perceiver | null | undefined, observed: Perceiver | null | undefined, sense: string): number {
  const own = Number((observer?.system?.senses as Record<string, unknown> | null | undefined)?.[sense]) || 0;
  return Math.max(own, ...(observer?.system?.limitedSenses ?? []).filter(limited => (limited.sense === sense) && (limited.range > own)
    && fits(limited.of, observed, observer)).map(({range}) => range));
}

/** Whether that sense reaches `observed`, `distance` feet away (unknown counts as within range). */
export const senseReaches = (observer: Perceiver | null | undefined, observed: Perceiver | null | undefined, distance: number | null) => (sense: string) => {
  const range = senseRange(observer, observed, sense);
  return (range > 0) && ((distance === null) || (distance <= range));
};

/** Whether `observed` is unseen by `observer` alone, as an Invisible creature is by all (an `Unseen` rule of its own that names it). */
export const unseenBy = (observed: Perceiver | null | undefined, observer: Perceiver | null | undefined): boolean =>
  (observed?.system?.unseenBy ?? []).some(predicate => fits(predicate, observer, observed));

type Light = "light" | "dark" | "magicalDarkness" | "heavilyObscured";

/**
 * Whether light hides `observed` from `observer` (2024): darkness hides it from a creature without Darkvision (or
 * Devil's Sight, or Truesight) reaching it; magical Darkness from one without Devil's Sight or Truesight reaching it,
 * and a creature inside magical Darkness sees nothing beyond it without them. A Heavily Obscured area (fog: Fog Cloud,
 * Cloudkill) hides those in it from every sight, and they see nothing out of it ("Blinded while trying to see something
 * in it"). Blindsight within range, or Tremorsense on a creature on the ground, ignores light and fog. Beyond its
 * `blindBeyond` range it sees nothing in any light, so the unseen rules apply there as in darkness. `observerLight`,
 * `observedLight`: where each stands (lightAt, or `heavilyObscured` in such an area). One `observed` unseen by this
 * observer (unseenBy) is hidden in any light, but from Truesight, See Invisibility, Blindsight and Tremorsense.
 */
export function obscured(observer: Perceiver | null | undefined, {distance = null, grounded = true, observerLight = "light",
  observedLight = "light", observed = null}: {distance?: number | null; grounded?: boolean; observerLight?: Light; observedLight?: Light;
  observed?: Perceiver | null} = {}): boolean {
  const limit = Number(observer?.system?.senses?.blindBeyond) || 0;
  const sightless = (limit > 0) && (distance !== null) && (distance > limit);
  const unseen = unseenBy(observed, observer);
  if ( !sightless && !unseen && (observerLight === "light") && (observedLight === "light") ) return false;
  const reaches = senseReaches(observer, observed, distance);
  if ( reaches("blindsight") || (grounded && reaches("tremorsense")) ) return false;
  if ( sightless || (unseen && !(reaches("truesight") || reaches("seeInvisibility"))) ) return true;
  if ( (observerLight === "heavilyObscured") || (observedLight === "heavilyObscured") ) return true;
  const throughMagic = reaches("devilsSight") || reaches("truesight");
  if ( (observerLight === "magicalDarkness") || (observedLight === "magicalDarkness") ) return !throughMagic;
  return (observedLight === "dark") && !(throughMagic || reaches("darkvision"));
}

/**
 * Whether an illusion around a creature `distance` feet away does not fool `observer` (2024 Mirror Image: "A creature is
 * unaffected by this spell if it has the Blinded condition, Blindsight, or Truesight"), its sense reaching that far.
 */
export function piercesIllusion(observer: Perceiver | null | undefined, {distance = null, observed = null}: {distance?: number | null;
  observed?: Perceiver | null} = {}): boolean {
  if ( new Set(observer?.statuses ?? []).has("blinded") ) return true;
  const reaches = senseReaches(observer, observed, distance);
  return reaches("blindsight") || reaches("truesight");
}

/**
 * Whether `observer` perceives `observed` despite Blinded and Invisible: a Blinded creature perceives only by
 * Blindsight (or Tremorsense, a creature on the ground) within range; an Invisible creature is perceived by Truesight, See Invisibility,
 * Blindsight or Tremorsense within range. `distance` in feet (unknown counts as within range); `grounded`: the observed
 * creature touches the ground (Tremorsense; unknown counts as grounded).
 */
export function perceives(observer: Perceiver | null | undefined, observed: Perceiver | null | undefined,
  {distance = null, grounded = true}: {distance?: number | null; grounded?: boolean} = {}): boolean {
  const blinded = new Set(observer?.statuses ?? []).has("blinded");
  const invisible = new Set(observed?.statuses ?? []).has("invisible");
  if ( !blinded && !invisible ) return true;
  const reaches = senseReaches(observer, observed, distance);
  if ( reaches("blindsight") || (grounded && reaches("tremorsense")) ) return true;
  return !blinded && (reaches("truesight") || reaches("seeInvisibility"));
}
