import {WILDPATH} from "../config.mjs";
import {durationSeconds} from "./combat-timeline.mjs";
import {fillContextPaths} from "./value-expressions.mjs";

/**
 * Afflictions: diseases, contagions, parasites and curses that run for days. One is written on its own effect, as
 * `metadata.affliction` (docs/architecture/rule-elements.md, Afflictions), or is one of the three magical contagions below
 * its `metadata.contagion` names (2024 DMG, SRD 5.2; 2026-10-22), each the same data. Its state lives on that effect
 * (`flags.wildpath.contagion`): when its symptoms start (`onsetAt`, world time), whether they have, the Exhaustion and the
 * conditions it gave, its successes and failures, its stage and its build-up. adapters/foundry-v14-contagions.mjs runs it.
 * - `incubation`: a span (days when it names no units) until its symptoms start (rolled when it is caught); none starts them at once.
 * - `onset`: what its symptoms are: Exhaustion levels, a condition, rules, build-up, or death (`dies`).
 * - `fight`: its save after each Long Rest, or each span (`every`): `successes`: that many end it; `failure`/`success`:
 *   Exhaustion it adds or takes away, and at no Exhaustion it ends; `buildUp`: what each adds to its build-up, and a success
 *   that leaves none ends it; `rises`: what each adds to its DC from then on.
 * - `stages`: what follows, in order, each an onset of its own with when it comes: `after` a span in the stage before,
 *   at `failures` failed saves (or one failed by `failBy`), or at a `buildUp`. Its own `fight` replaces the one before, null ends the saves.
 * - `endsWith`: a condition it gives; magic ending that condition ends it.
 * - `holdsExhaustion`: a Long Rest does not lower its creature's Exhaustion; `noRestHealing`: nor restore its Hit Points
 *   while it has any.
 * shortcut: Cackle Fever's laughter when hurt, the Hit Point Dice Sewer Plague halves, Sight Rot's ointment, spreading
 * them, and Sewer Plague's save at dawn rather than after a Long Rest are by hand; upgrade with damage triggers on effects
 * and a dawn event.
 */
export const CONTAGIONS = Object.freeze({
  "cackle-fever": {name: "Cackle Fever", incubation: {number: 1, faces: 4}, onset: {exhaustion: 1},
    fight: {ability: "fortitude", dc: 13, successes: 3}, holdsExhaustion: true},
  "sewer-plague": {name: "Sewer Plague", incubation: {number: 1, faces: 4}, onset: {exhaustion: 1},
    fight: {ability: "fortitude", dc: 11, success: -1, failure: 1}, holdsExhaustion: true, noRestHealing: true},
  // "have the Blinded condition until the contagion ends"; a Heal or Lesser Restoration ending it ends the contagion.
  "sight-rot": {name: "Sight Rot", incubation: null, onset: {condition: "blinded"}, fight: null, endsWith: "blinded"}
});

/** The affliction an effect is, or null. */
export function afflictionOf(effect) {
  const metadata = effect?.flags?.wildpath?.conditionEffect?.metadata;
  return CONTAGIONS[metadata?.contagion ?? effect?.flags?.wildpath?.contagion?.id] ?? metadata?.affliction ?? null;
}

/** The save fighting an affliction as it stands: its latest stage's own, else its own; null for none any more. */
export function fightOf(affliction, state={}) {
  const base = affliction?.fight ?? null;
  const stage = (affliction?.stages ?? []).slice(0, Number(state?.stage) || 0).filter(entry => entry.fight !== undefined).at(-1);
  return !stage ? base : (stage.fight && {ability: base?.ability, dc: base?.dc, ...stage.fight});
}

/**
 * One save fighting an affliction (one of CONTAGIONS by its id, or its data; `state`: its flag): the Exhaustion it changes
 * (`exhaustion`), its new state, whether it ends, and whether its next stage comes (`advances`). `exhaustionLevel` is its
 * creature's before that change, for one that ends at none; `margin` the total less the DC; `adds` what it adds to its build-up.
 */
export function fightContagion(which, state={}, success=false, {exhaustionLevel=0, margin=0, adds=0}={}) {
  const affliction = (typeof which === "string") ? CONTAGIONS[which] : which;
  const fight = fightOf(affliction, state);
  if ( !fight ) return {exhaustion: 0, state, ended: false};
  const outcome = success ? "success" : "failure";
  const exhaustion = fight[outcome] ?? 0;
  const next = {...state};
  if ( fight.successes ) next.successes = (Number(state.successes) || 0) + (success ? 1 : 0);
  if ( fight.rises?.[outcome] ) next.dcMore = (Number(state.dcMore) || 0) + fight.rises[outcome];
  if ( adds ) next.buildUp = Math.max((Number(state.buildUp) || 0) + adds, 0);
  const stage = nextStage(affliction, state);
  if ( !success && stage?.failures ) {
    next.failures = (stage.failBy && (margin <= -stage.failBy)) ? stage.failures : ((Number(state.failures) || 0) + 1);
  }
  const ended = success && ((Boolean(fight.successes) && (next.successes >= fight.successes))
    || ((fight.success != null) && ((exhaustionLevel + exhaustion) <= 0))
    || ((fight.buildUp?.success != null) && !next.buildUp));
  return {exhaustion, state: next, ended, ...((!ended && stageReached(affliction, next)) ? {advances: true} : {})};
}

/** The stage that follows the one an affliction is in, if any. */
export const nextStage = (affliction, state={}) => affliction?.stages?.[Number(state?.stage) || 0] ?? null;

/** Whether its failed saves or its build-up bring its next stage. */
export function stageReached(affliction, state={}) {
  const stage = nextStage(affliction, state);
  return Boolean(stage) && ((Boolean(stage.failures) && ((Number(state.failures) || 0) >= stage.failures))
    || (Boolean(stage.buildUp) && ((Number(state.buildUp) || 0) >= stage.buildUp)));
}

/** What an affliction does next by the clock: `{at, kind: "onset" | "fight" | "stage"}`, or null. */
export function dueMoment(affliction, state={}) {
  if ( !state.started ) return Number.isFinite(state.onsetAt) ? {at: state.onsetAt, kind: "onset"} : null;
  const every = fightOf(affliction, state)?.every, after = nextStage(affliction, state)?.after;
  return [every && {at: (Number(state.foughtAt) || 0) + durationSeconds(every), kind: "fight"},
    after && {at: (Number(state.stageAt) || 0) + durationSeconds(after), kind: "stage"}].filter(Boolean).sort((a, b) => a.at - b.at)[0] ?? null;
}

/**
 * The rules its effect gives as it stands: its own and those of its onset and each stage reached, its build-up
 * (`{type: "context", path: "affliction.buildUp"}`) written in; null when it changes none.
 * shortcut: a rule the GM adds by hand to such an effect is written over at its next change; put it in the affliction.
 */
export function afflictionRules(affliction, state={}, own=[]) {
  const reached = state.started ? [affliction.onset, ...(affliction.stages ?? []).slice(0, Number(state.stage) || 0)] : [];
  const staged = reached.flatMap(entry => entry?.ruleElements ?? []);
  const filled = fillContextPaths([...own, ...staged], {"affliction.buildUp": Number(state.buildUp) || 0});
  return (staged.length || filled.some((rule, index) => rule !== own[index])) ? filled : null;
}

/* -------------------------------------------- */

const AFFLICTION_KEYS = Object.freeze(["incubation", "onset", "fight", "stages", "endsWith", "holdsExhaustion", "noRestHealing"]);
const ONSET_KEYS = Object.freeze(["exhaustion", "condition", "ruleElements", "buildUp", "dies"]);
const FIGHT_KEYS = Object.freeze(["ability", "dc", "every", "successes", "success", "failure", "buildUp", "rises"]);
const SPAN_UNITS = Object.freeze(["minutes", "hours", "days"]);
const isObject = value => (value !== null) && (typeof value === "object") && !Array.isArray(value);
const whole = (value, least=1) => Number.isInteger(value) && (value >= least);
const isDice = value => isObject(value) && whole(value.number) && whole(value.faces, 2) && Object.keys(value).every(key => ["number", "faces"].includes(key));
const amount = value => (Number.isInteger(value) && (value !== 0)) || isDice(value);

/** Every fault in an effect's `metadata.affliction`, as `[path, message]`; `rulesAt(list, path)` checks the rules it holds. */
export function afflictionErrors(affliction, rulesAt=() => {}) {
  const found = [];
  const fail = (path, message) => found.push([path, message]);
  const only = (value, keys, path, what) => {
    const other = Object.keys(value).filter(key => !keys.includes(key));
    if ( other.length ) fail(path, `${what} has no ${other.join(", ")}: it is {${keys.join(", ")}}.`);
  };
  const span = (value, path, dice) => {
    const {units, ...length} = isObject(value) ? value : {};
    const sized = isDice(length) ? dice : (whole(length.value) && (Object.keys(length).length === 1));
    if ( !sized || ((units !== undefined) && !SPAN_UNITS.includes(units)) || (!dice && !units) ) {
      fail(path, `A span is ${dice ? "{number, faces, units} dice or " : ""}{value, units}: a whole number of ${SPAN_UNITS.join(", ")}.`);
    }
  };
  const onset = (value, path, keys=ONSET_KEYS) => {
    if ( !isObject(value) ) return fail(path, "What an affliction does is {exhaustion?, condition?, ruleElements?, buildUp?, dies?}.");
    only(value, keys, path, "It");
    if ( (value.exhaustion != null) && !whole(value.exhaustion) ) fail(`${path}.exhaustion`, "exhaustion is a whole number of levels.");
    if ( (value.condition != null) && !Object.hasOwn(WILDPATH.CONDITIONS, value.condition) ) fail(`${path}.condition`, `Unknown condition: ${value.condition}`);
    if ( (value.dies != null) && (value.dies !== true) ) fail(`${path}.dies`, "dies is true: its creature dies.");
    if ( value.ruleElements != null ) {
      if ( Array.isArray(value.ruleElements) ) rulesAt(value.ruleElements, `${path}.ruleElements`);
      else fail(`${path}.ruleElements`, "ruleElements is a list of rules.");
    }
  };
  const fight = (value, path) => {
    if ( value == null ) return;
    if ( !isObject(value) ) return fail(path, "An affliction's fight is a save, or null.");
    only(value, FIGHT_KEYS, path, "A fight");
    if ( (value.ability != null) && !Object.hasOwn(WILDPATH.ABILITIES, value.ability) ) fail(`${path}.ability`, `Unknown ability: ${value.ability}`);
    if ( (value.dc != null) && !whole(value.dc) ) fail(`${path}.dc`, "dc is a whole number; without one it is its Action's.");
    if ( value.every != null ) span(value.every, `${path}.every`, false);
    if ( (value.successes != null) && !whole(value.successes) ) fail(`${path}.successes`, "successes is how many end it.");
    for ( const key of ["success", "failure"] ) if ( (value[key] != null) && !Number.isInteger(value[key]) ) fail(`${path}.${key}`, `${key} is a whole number of Exhaustion levels, below 0 to take them away.`);
    for ( const [key, sound, message] of [["buildUp", amount, "a whole number (below 0 to take away) or {number, faces} dice"], ["rises", Number.isInteger, "a whole number"]] ) {
      const {success, failure, ...other} = isObject(value[key]) ? value[key] : {};
      if ( (value[key] != null) && (Object.keys(other).length || ((success ?? failure) == null) || [success, failure].some(entry => (entry != null) && !sound(entry))) ) {
        fail(`${path}.${key}`, `${key} is {success?, failure?}, each ${message}.`);
      }
    }
  };
  if ( !isObject(affliction) ) return [["", "An affliction is an object."]];
  only(affliction, AFFLICTION_KEYS, "", "An affliction");
  if ( affliction.incubation != null ) span(affliction.incubation, "incubation", true);
  if ( affliction.onset != null ) {
    onset(affliction.onset, "onset");
    if ( (affliction.onset?.buildUp != null) && !amount(affliction.onset.buildUp) ) fail("onset.buildUp", "buildUp is a whole number or {number, faces} dice.");
  }
  fight(affliction.fight, "fight");
  for ( const key of ["holdsExhaustion", "noRestHealing"] ) if ( (affliction[key] != null) && (typeof affliction[key] !== "boolean") ) fail(key, `${key} is true or false.`);
  if ( (affliction.endsWith != null) && ![affliction.onset, ...(Array.isArray(affliction.stages) ? affliction.stages : [])].some(entry => entry?.condition === affliction.endsWith) ) {
    fail("endsWith", "endsWith is a condition the affliction itself gives.");
  }
  if ( affliction.stages != null ) {
    if ( !Array.isArray(affliction.stages) || !affliction.stages.length ) fail("stages", "stages is a list of what follows, in order.");
    else affliction.stages.forEach((stage, index) => {
      const path = `stages.${index}`;
      onset(stage, path, [...ONSET_KEYS, "after", "failures", "failBy", "fight"]);
      if ( !isObject(stage) ) return;
      if ( ["after", "failures", "buildUp"].filter(key => stage[key] != null).length !== 1 ) fail(path, "A stage comes after a span, at a number of failures or at a buildUp: one of them.");
      if ( stage.after != null ) span(stage.after, `${path}.after`, false);
      for ( const key of ["failures", "buildUp", "failBy"] ) if ( (stage[key] != null) && !whole(stage[key]) ) fail(`${path}.${key}`, `${key} is a whole number of at least 1.`);
      if ( (stage.failBy != null) && (stage.failures == null) ) fail(`${path}.failBy`, "failBy is beside failures: a save failed by that much counts as all of them.");
      fight(stage.fight, `${path}.fight`);
      // What it leaves out is the affliction's own fight's (fightOf), which its Action's save fills in.
      if ( isObject(stage.fight) && !affliction.fight ) for ( const key of ["ability", "dc"] ) {
        if ( stage.fight[key] == null ) fail(`${path}.fight.${key}`, `A stage's fight names its ${key} when the affliction has no fight of its own.`);
      }
      if ( stage.failures && !fightOf(affliction, {stage: index}) ) fail(`${path}.failures`, "Nothing is saved against before this stage.");
    });
  }
  return found;
}
