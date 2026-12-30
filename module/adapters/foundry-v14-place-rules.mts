/**
 * Rules of a place or a fight (Q172 (j)): a Scene, a Region or a combat carries RuleElements and Triggers of its own that
 * count for every creature there, `flags.wildpath.rules`: `{name, ruleElements, side?, except?}`. `side` ("friendly", "hostile") keeps
 * them to one side (sideOf). `except` is a predicate judged on each creature; one it holds for is left out. A Scene's are for every creature with its Token on it, a Region's for those
 * standing in it (by their center, within its elevation, as environmentContext), a combat's for its combatants, with or
 * without a map. A creature with several Tokens is where creatureToken says. Only the GM writes them (place-rules.mts).
 * Actor#placeOwners reads them as one more owner of its rules; refreshPlaceRules (the runtime) prepares a creature again
 * when what it stands under changes.
 */

import {combatOf, creatureToken} from "./foundry-v14-creature-tokens.mjs";
import {standingPoint} from "./foundry-v14-sunlight.mjs";
import {evaluatePredicate} from "../helpers/predicates.mjs";

type Data = Record<string, unknown>;
/** The sides a place's rules may be kept to. */
export const PLACE_SIDES = ["friendly", "hostile"] as const;
export interface PlaceRules {name?: string; ruleElements?: Data[]; side?: typeof PLACE_SIDES[number] | undefined; except?: Data | null}
interface Ruled {id: string; flags?: {wildpath?: {rules?: PlaceRules | null}}}
interface RuledRegion extends Ruled {testPoint?(point: {x: number; y: number; elevation: number}): boolean}
interface RuledScene extends Ruled {regions?: Iterable<RuledRegion>; grid?: {size?: number}}
interface RuledCombat extends Ruled {combatants?: Iterable<{actorId?: string | null; tokenId?: string | null}> | null}
interface PlacedCreature {id?: string; isToken?: boolean; hasPlayerOwner?: boolean; prototypeToken?: {disposition?: number} | null; system?: unknown; statuses?: Iterable<string> | null}
type PlacedToken = Parameters<typeof standingPoint>[0] & {id?: string; parent?: RuledScene | null};

export interface PlaceOwner {ruleElements: Data[]; source: {type: string; uuid: null; id: string; name: string}}

/** Whether a Scene, Region or combat carries rules. */
export const carriesRules = (document: {flags?: unknown} | null | undefined) =>
  Boolean((document as Ruled | null | undefined)?.flags?.wildpath?.rules?.ruleElements?.length);

/** The side a creature is on: a player's is friendly, any other as its Token's disposition says (its prototype's without one); null for neither. */
export function sideOf(actor: PlacedCreature, token: {disposition?: number} | null) {
  const disposition = (token ?? actor.prototypeToken)?.disposition;
  return (actor.hasPlayerOwner || (disposition === 1)) ? "friendly" : (disposition === -1) ? "hostile" : null;
}

/** The rule owners (`{ruleElements, source}`) `actor` has from where it stands and the fight it is in. */
export function placeRules(actor: PlacedCreature): PlaceOwner[] {
  const {game} = globalThis as {game?: {scenes?: unknown; combats?: Iterable<RuledCombat> | null}};
  // While the world loads its Scenes are not there yet: refreshPlaceRules looks again once they are.
  if ( !game?.scenes ) return [];
  const token = creatureToken(actor as never) as PlacedToken | null;
  const scene = token?.parent;
  const places: Array<Ruled | null | undefined> = [scene];
  const ruled = [...(scene?.regions ?? [])].filter(carriesRules);
  if ( token && ruled.length ) {
    const point = standingPoint(token, Number(scene!.grid?.size) || 100);
    places.push(...ruled.filter(region => region.testPoint?.(point)));
  }
  // A combatant added without a Token is its Actor alone.
  places.push(token ? combatOf(token as never, game as never) as Ruled | null
    : !actor.isToken ? [...(game.combats ?? [])].find(combat => [...(combat.combatants ?? [])].some(entry => !entry.tokenId && (entry.actorId === actor.id))) : null);
  return places.flatMap(place => {
    const rules = carriesRules(place) ? place!.flags!.wildpath!.rules! : null;
    if ( !rules || (rules.side && (rules.side !== sideOf(actor, token as {disposition?: number} | null))) || (rules.except && (evaluatePredicate as (predicate: unknown, context: Data) => {ok: boolean})(rules.except,
      {actor, actorSystem: actor.system, conditions: [...(actor.statuses ?? [])]}).ok) ) return [];
    return [{ruleElements: rules.ruleElements!, source: {type: "rule", uuid: null, id: place!.id, name: rules.name ?? ""}}];
  });
}
