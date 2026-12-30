/**
 * Compulsions (`Compel` RuleElements on effects) and the source of a creature's fear. 2024 Frightened: its Disadvantage
 * on ability checks and attack rolls counts only "while the source of fear is within line of sight", and it "can't
 * willingly move closer to the source of its fear" (its `Compel` `move: "away"`, config.mjs). Each effect names its
 * giver (effect-sources.mjs); the giver's Tokens on the creature's Scene are where a compulsion is measured from, unless
 * its `anchor` names others.
 */

import {effectGiverActor, effectsFrom, hostedRules, markedBy} from "../helpers/effect-sources.mjs";
import {feetApart, fieldsToFeet, footprintDistance} from "../helpers/grid-footprints.mjs";
import {collectRuleElementContributions} from "../helpers/rule-elements.mjs";
import {WILDPATH} from "../config.mjs";
import {createFoundryV14TacticalGridAdapter} from "./foundry-v14-tactical-grid-adapter.mjs";
import {coverBetween, foundrySightCollision} from "./foundry-v14-cover.mjs";
import {deadCreature, planeOf} from "./foundry-v14-creature-tokens.mjs";
import {tokenSees} from "./foundry-v14-senses.mjs";

type Data = Record<string, unknown>;
type Move = "away" | "toward" | "within" | "outside";
export interface Compulsion {id?: string; move?: Move | "random" | "heading"; feet?: number; attack?: "nearest" | "anchor" | "random";
  anchor?: "nearest" | {condition: string}; forced?: true; heading?: string; dash?: true; reaction?: true; saves?: string; multiattack?: true}
interface FearEffect {id?: string; name?: string; disabled?: boolean; isSuppressed?: boolean; statuses?: Iterable<string>; system?: unknown}
interface FearActor {uuid?: string; name?: string; effects?: Iterable<FearEffect>; statuses?: Iterable<string>}
interface FearToken {id: string; hidden?: boolean; actor?: FearActor | null; parent?: FearScene | null}
interface FearScene {tokens?: Iterable<FearToken>; grid?: {distance?: number}}
export interface DirectedSource {token: FearToken; effect: FearEffect; rule: Move; feet?: number}

/**
 * Command effects written before their `Compel` rule (2026-11-29) carry only their status: read as the rule they now
 * carry, so a world's earlier copy of Command still directs its creature.
 */
const UNRULED_STATUSES: Readonly<Record<string, Compulsion>> = Object.freeze({
  "commanded-flee": {id: "commanded-flee", move: "away"}, "commanded-approach": {id: "commanded-approach", move: "toward"}
});

const sourcesOf = effectsFrom as unknown as (holder: unknown, source: unknown) => FearEffect[];
const hosted = hostedRules as unknown as (effect: unknown) => Data[];
const conditions = (WILDPATH as {CONDITIONS: Record<string, {ruleElements?: Data[]}>}).CONDITIONS;

/**
 * The compulsions one enabled effect gives its creature: its own `Compel` rules, its statuses' (a condition's rules read
 * live, so a Frightened effect made before its rule still directs), one per rule id.
 */
function compulsionsOf(effect: FearEffect, actor: FearActor): Compulsion[] {
  if ( effect.disabled || effect.isSuppressed ) return [];
  const statuses = [...(effect.statuses ?? [])];
  const rules = [...hosted(effect), ...statuses.flatMap(status => conditions[status]?.ruleElements ?? [])];
  const collect = collectRuleElementContributions as unknown as (input: Data) => {contributions: {compulsions: Compulsion[]}};
  const found = collect({ruleElements: rules, context: {actor, actorSystem: (actor as Data).system, conditions: [...(actor.statuses ?? [])]}})
    .contributions.compulsions;
  if ( !found.some(rule => rule.move) ) found.push(...statuses.flatMap(status => (UNRULED_STATUSES[status] ? [UNRULED_STATUSES[status]] : [])));
  return [...new Map(found.map(rule => [rule.id, rule])).values()];
}

/** Each enabled effect of `actor` that compels it, with its compulsions. */
export function compelledBy(actor: FearActor | null | undefined): Array<{effect: FearEffect; rules: Compulsion[]}> {
  return [...(actor?.effects ?? [])].map(effect => ({effect, rules: compulsionsOf(effect, actor!)})).filter(entry => entry.rules.length);
}

/** Whether a rule directs every willing move of its creature: a random one, a heading or one made at once with its Reaction does not. */
const directs = (rule: Compulsion) => Boolean(rule.move) && !["random", "heading"].includes(rule.move!) && !rule.reaction;

/** The Tokens on `token`'s Scene of the creature that gave `effect` to `token`'s creature. */
function giversOf(token: FearToken, effect: FearEffect): FearToken[] {
  return [...(token.parent?.tokens ?? [])].filter(other => other.actor && (other.id !== token.id)
    && sourcesOf(token.actor, other.actor).some(entry => entry.id === effect.id));
}

/**
 * The Tokens on its Scene `rule` is measured from: its effect's giver's, or its `anchor`'s, the nearest creature it can see
 * (one a GM hid left out of a `forced` one) or those with a condition or mark from the giver (from anyone, for an effect that
 * names no giver).
 */
export function anchorsOf(token: FearToken, effect: FearEffect, {anchor, forced}: Compulsion): FearToken[] {
  if ( !anchor ) return giversOf(token, effect);
  if ( anchor === "nearest" ) return nearestOf(token, visibleCreatures(token, {hidden: !forced}));
  const giver = (effectGiverActor as unknown as (effect: unknown) => unknown)(effect);
  const marked = markedBy as unknown as (holder: unknown, source: unknown, mark: string) => boolean;
  return [...(token.parent?.tokens ?? [])].filter(other => other.actor && (other.id !== token.id)
    && (giver ? marked(other.actor, giver, anchor.condition) : [...(other.actor.statuses ?? [])].includes(anchor.condition)));
}

/**
 * Each compulsion directing `token`'s creature's movement, once per Token it is measured from (anchorsOf) on its Scene; one
 * that only sends it (`directs`) keeps it from nothing. `known` is false when one such effect has none there (it then can't be measured or seen).
 */
export function directedSources(token: FearToken | null | undefined): {sources: DirectedSource[]; known: boolean} {
  const actor = token?.actor;
  const moving = compelledBy(actor).map(({effect, rules}) => ({effect, rules: rules.filter(directs)})).filter(entry => entry.rules.length);
  if ( !actor || !moving.length ) return {sources: [], known: true};
  const sources: DirectedSource[] = [];
  let known = true;
  for ( const {effect, rules} of moving ) {
    for ( const rule of rules ) {
      const anchors = anchorsOf(token!, effect, rule);
      if ( !anchors.length ) known = false;
      for ( const anchor of anchors ) sources.push({token: anchor, effect, rule: rule.move as Move, ...(rule.feet ? {feet: rule.feet} : {})});
    }
  }
  return {sources, known};
}

/**
 * What a creature's own rolls' predicates see of its fear: `fearSourceOutOfSight` when it is Frightened and every
 * source of its fear is on its Scene and out of its line of sight (a wall gives it Total Cover). An unknown source, or
 * no walls to test (no canvas), keeps the fear on.
 */
export function fearContext(token: FearToken | null | undefined): Data {
  const actor = token?.actor;
  const fears = [...(actor?.effects ?? [])].filter(effect => !effect.disabled && !effect.isSuppressed
    && [...(effect.statuses ?? [])].includes("frightened"));
  if ( !fears.length ) return {};
  const givers = fears.map(effect => giversOf(token!, effect));
  const collides = foundrySightCollision((token as {parent?: unknown} | null | undefined)?.parent, {curtains: true});
  if ( givers.some(list => !list.length) || !collides ) return {};
  const outOfSight = givers.flat().every(giver => coverBetween({source: token as never, target: giver as never, collides}) === "total");
  return outOfSight ? {fearSourceOutOfSight: true} : {};
}

/**
 * Whether the creature that gave `effect` to `token`'s creature is out of its line of sight: behind walls on its Scene, or
 * on another (2024 Fear's later save). False with no Scene, or for an effect that names no giver.
 */
export function effectSourceOutOfSight(token: FearToken | null | undefined, effect: FearEffect & {flags?: unknown}): boolean {
  const collides = foundrySightCollision((token as {parent?: unknown} | null | undefined)?.parent, {curtains: true});
  const named = (effect.flags as {wildpath?: {conditionEffect?: {sourceRef?: unknown}}} | undefined)?.wildpath?.conditionEffect?.sourceRef;
  return Boolean(collides && named)
    && giversOf(token!, effect).every(giver => coverBetween({source: token as never, target: giver as never, collides: collides!}) === "total");
}

const localize = (key: string, data: Data = {}) =>
  (globalThis as {game?: {i18n?: {format?: (key: string, data: Data) => string}}}).game?.i18n?.format?.(key, data) ?? key;

/**
 * A movement transition policy for `token` (movement-paths.mjs): a voluntary step is refused that goes against a
 * compulsion's `move` from what it is measured from: closer (`away`), farther (`toward`), farther while beyond `feet` (`within`) or
 * closer while within `feet` (`outside`). Null when nothing directs it.
 */
export function directedMovementPolicy(token: FearToken | null | undefined) {
  const {sources} = directedSources(token);
  const scene = token?.parent;
  if ( !sources.length || !scene ) return null;
  const grid = createFoundryV14TacticalGridAdapter({scene: scene as never}) as {tokenToFootprint(token: unknown): {ok: boolean; footprint?: unknown}};
  const placed = sources.flatMap(source => {
    const result = grid.tokenToFootprint(source.token);
    return (result.ok && result.footprint) ? [{...source, footprint: result.footprint}] : [];
  });
  const fields = footprintDistance as unknown as (a: unknown, b: unknown) => number;
  const gridFeet = Number(scene.grid?.distance) || 5;
  const KEYS: Record<Move, string> = {away: "WILDPATH.REFUSAL.CompelAway", toward: "WILDPATH.REFUSAL.CompelToward",
    within: "WILDPATH.REFUSAL.CompelWithin", outside: "WILDPATH.REFUSAL.CompelOutside"};
  return ({fromFootprint, toFootprint, movementKind}: {fromFootprint?: unknown; toFootprint?: unknown; movementKind?: string}) => {
    if ( (movementKind && (movementKind !== "voluntary")) || !fromFootprint || !toFootprint ) return {ok: true};
    for ( const source of placed ) {
      const before = fieldsToFeet(fields(fromFootprint, source.footprint), gridFeet);
      const after = fieldsToFeet(fields(toFootprint, source.footprint), gridFeet);
      const feet = source.feet ?? 0;
      const refused = {away: after < before, toward: after > before, within: (after > before) && (after > feet),
        outside: (after < before) && (after <= feet)}[source.rule];
      if ( refused ) return {ok: false, code: "DIRECTED_MOVEMENT", reason: localize(KEYS[source.rule], {effect: source.effect.name ?? "", feet})};
    }
    return {ok: true};
  };
}

/**
 * The living creatures on its plane that `token`'s creature can see, those a GM hid left out with `hidden: false` (a forced
 * turn would give them away). One on another plane, or removed from the scene (Banished, Trapped), is neither seen nor a target.
 */
export function visibleCreatures(token: FearToken, {hidden=true}: {hidden?: boolean} = {}): FearToken[] {
  const sees = tokenSees as unknown as (scene: unknown, viewer: unknown, seen: unknown) => boolean;
  const plane = planeOf(token.actor);
  return [...(token.parent?.tokens ?? [])].filter(other => other.actor && (other.id !== token.id) && (hidden || !other.hidden)
    && !deadCreature(other.actor) && (planeOf(other.actor) === plane) && sees(token.parent, token, other));
}

/** Those of `tokens` nearest to `token`, as far as each other; all of them where nothing can be measured. */
function nearestOf(token: FearToken, tokens: FearToken[]): FearToken[] {
  const grid = createFoundryV14TacticalGridAdapter({scene: token.parent as never}) as {tokenToSpace(token: unknown): {ok: boolean; footprint?: unknown}};
  const from = grid.tokenToSpace(token);
  if ( !from.ok ) return tokens;
  const feet = feetApart as unknown as (a: unknown, b: unknown, gridDistance: unknown) => number;
  const distances = tokens.map(other => { const to = grid.tokenToSpace(other); return to.ok ? feet(from.footprint, to.footprint, token.parent?.grid?.distance) : Infinity; });
  const nearest = Math.min(...distances);
  return tokens.filter((_other, index) => distances[index] === nearest);
}

/**
 * Whether a compulsion of `attack` keeps `sourceToken`'s creature from attacking `targetToken`: `"nearest"` (a berserk golem)
 * while another creature it can see is nearer, `"anchor"` while it can see an anchor and this is none. With none it can
 * see, any target stands.
 * shortcut: "nearest" is measured from where it stands as it attacks, not where it could move to, and on any turn, not
 * only its own. Upgrade when a rule names its own turn alone.
 */
export function compelledAttackBarred(sourceToken: FearToken | null | undefined, targetToken: FearToken | null | undefined,
  attack: "nearest" | "anchor" = "nearest"): boolean {
  if ( !sourceToken?.parent || !targetToken ) return false;
  const compelled = compelledBy(sourceToken.actor).flatMap(({effect, rules}) => rules.filter(rule => rule.attack === attack).map(rule => ({effect, rule})));
  if ( !compelled.length ) return false;
  const seen = visibleCreatures(sourceToken);
  return compelled.some(({effect, rule}) => {
    const only = (attack === "nearest") ? nearestOf(sourceToken, seen) : anchorsOf(sourceToken, effect, rule).filter(({id}) => seen.some(other => other.id === id));
    return (only.length > 0) && !only.some(({id}) => id === targetToken.id);
  });
}
