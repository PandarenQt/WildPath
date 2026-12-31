/**
 * Creatures' spaces in movement (2024 "Moving Around Other Creatures"): a creature may move through an ally's space, and
 * through a hostile creature's only if that creature is Tiny, they are two or more sizes apart, or it can't act
 * (Incapacitated); no creature may willingly end its move in another's space. A creature above or below another (their
 * grid-sized cubes, `footprint.levels`, don't overlap), on another Scene Level or on another plane, is not in its way. Forced movement and teleports find a free
 * space of their own (foundry-v14-forced-movement, foundry-v14-teleport). Spaces and sizes are the tactical grid's
 * TokenGridFootprints. Exceptions are Modifiers on a creature:
 * - `occupancy.share`: it shares spaces both ways, ending in one too (a swarm "can occupy another creature's space and vice
 *   versa");
 * - `occupancy.enter`: it moves into and ends its move in any creature's space, one way: others still may not end in its
 *   own (Fire Form's and Air Form's "can enter a creature's space and stop there", a phasing creature);
 * - `occupancy.enter.hostile`: the same, a hostile creature's space only, never an ally's (Water Form's and the Invisible
 *   Stalker's "can enter an enemy's space and stop there");
 * - `occupancy.pass`: it moves through any creature (Incorporeal Movement);
 * - `occupancy.pass.larger`: it moves through any larger creature (Halfling Nimbleness);
 * - `occupancy.difficult`: every other creature's space is Difficult Terrain for it, an ally's or a Tiny one's too,
 *   whatever the world setting says (Incorporeal Movement's "as if they were Difficult Terrain");
 * - `occupancy.ram`: it may move into any creature's space, ally or not, and its move ends in the first one it enters (a
 *   Flaming Sphere rolled into a creature). After such a move it moves no more that turn, and what it carries answers
 *   `area.rammed` for each creature whose space it is in (foundry-v14-persistent-areas' `rammed`).
 */

import {collectionContents} from "../helpers/collections.mjs";
import {CREATURE_SIZE_ORDER, footprintLevels} from "../helpers/grid-footprints.mjs";
import {createFoundryV14TacticalGridAdapter, foundryTokenCreatureSize} from "./foundry-v14-tactical-grid-adapter.mjs";
import {deadCreature, liesOnCreature, planeOf} from "./foundry-v14-creature-tokens.mjs";
import {terrainCost} from "./foundry-v14-terrain.mjs";

interface OccupantActor {statuses?: Set<string>; flags?: {wildpath?: {lock?: {open?: boolean; doorway?: boolean}}}; getStatistic?(domains: string[]): {totalModifier?: number} | null}
interface OccupantToken {
  id: string; x?: number; y?: number; width?: number; height?: number; hidden?: boolean; disposition?: number; elevation?: number; depth?: number; level?: string | null; actor?: OccupantActor | null;
  flags?: {wildpath?: {holds?: unknown}}; parent?: OccupantScene | null;
}
interface OccupantScene {tokens?: Iterable<OccupantToken>; grid?: {distance?: number; type?: number; size?: number} | null;
  dimensions?: {sceneRect?: {contains(x: number, y: number): boolean}} | null}
interface Levels {bottom: number; top: number}
interface Footprint {fieldKeys?: string[]; levels?: Levels}
interface Occupant {token: OccupantToken; keys: Set<string>; levels: Levels | undefined; size: number; ally: boolean; hostile: boolean;
  passable: boolean; shares: boolean}
type StepCost = (step: {toFootprint?: Footprint; defaultAmount?: number; movementKind?: string; transitionIndex?: number;
  path?: {anchors?: unknown[]}} & Record<string, unknown>) => {amount: number; source?: string} | null | undefined;

// The conditions that leave a creature Incapacitated (2024), so it can be moved through.
export const INCAPACITATING = ["incapacitated", "stunned", "paralyzed", "petrified", "unconscious"];

/** The size of a creature so many squares wide. */
const GROWN: Record<number, string> = {2: "large", 3: "huge", 4: "gargantuan"};

const has = (actor: OccupantActor | null | undefined, domain: string) => (Number(actor?.getStatistic?.([domain])?.totalModifier) || 0) > 0;
const sizeOf = (token: OccupantToken) => CREATURE_SIZE_ORDER.indexOf((foundryTokenCreatureSize as (token: unknown) => string)(token) as never);
const overlaps = (a: Levels | undefined, b: Levels | undefined) => !a || !b || ((a.bottom <= b.top) && (b.bottom <= a.top));
const inside = (occupants: Occupant[], footprint: Footprint | undefined, levels: Levels | undefined) => occupants.some(occupant =>
  overlaps(occupant.levels, levels) && (footprint?.fieldKeys ?? []).some(key => occupant.keys.has(key)));

/**
 * The cubes `token` fills at each step of its move: those of the path's own footprint (createMovementPath's `levels`), or,
 * for one without height, those at its own elevation, and at `elevation` (its destination's) on the last step.
 */
function moverLevels(token: OccupantToken, elevation: number | null | undefined) {
  const distance = Number(token.parent?.grid?.distance) || 5;
  const at = (feet: number | null | undefined) => ((feet != null) && Number.isFinite(Number(feet)))
    ? footprintLevels(Number(feet), (Number(token.depth) || 1) * distance, distance) as Levels : undefined;
  const start = at(token.elevation);
  const end = at(elevation) ?? start;
  return (footprint: Footprint | undefined, step: number, last: number) => footprint?.levels ?? ((step === last) ? end : start);
}

/** The other living creatures on `token`'s Scene Level: the spaces each fills, and whether `token` may move through it. */
function occupantsAround(token: OccupantToken): Occupant[] {
  const scene = token.parent;
  if ( !scene ) return [];
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const size = sizeOf(token);
  const passAll = has(token.actor, "occupancy.pass");
  const passLarger = has(token.actor, "occupancy.pass.larger");
  const enterHostile = has(token.actor, "occupancy.enter.hostile");
  // A dead creature is no longer in the way, nor one on another plane (planeOf), nor a hold's body lying on its creature
  // (foundry-v14-holders, `holds`), nor a door whose lock was opened (foundry-v14-locks, `doorway`).
  return (collectionContents(scene.tokens) as OccupantToken[]).filter(other => other.actor && (other.id !== token.id) && !deadCreature(other.actor)
    && !liesOnCreature(other) && !(other.actor.flags?.wildpath?.lock?.open && other.actor.flags.wildpath.lock.doorway)
    && ((other.level ?? null) === (token.level ?? null)) && (planeOf(other.actor) === planeOf(token.actor)))
    .flatMap(other => {
      const footprint = (adapter.tokenToFootprint(other) as {footprint?: Footprint}).footprint;
      if ( !footprint?.fieldKeys?.length ) return [];
      const otherSize = sizeOf(other);
      const shares = has(other.actor, "occupancy.share");
      const sides = (token.disposition ?? 0) * (other.disposition ?? 0);
      const passable = (sides >= 0) || passAll || enterHostile || shares || (otherSize === 0) || (Math.abs(size - otherSize) >= 2)
        || (passLarger && (otherSize > size)) || INCAPACITATING.some(status => other.actor!.statuses?.has(status));
      return [{token: other, keys: new Set(footprint.fieldKeys), levels: footprint.levels, size: otherSize, ally: sides > 0,
        hostile: sides < 0, passable, shares}];
    });
}

/**
 * The occupancy policy (movement-paths.mjs) of `token`'s voluntary move: a step into a creature's space it may not move
 * through is blocked, and so is the last one into any creature's space. Null when nothing can stop it (no other creature
 * on its Scene, or it shares or enters spaces). `elevation` is where the move ends (its destination's); `seen` leaves out
 * the creatures a preview may not tell of.
 */
export function creatureOccupancyPolicy(token: OccupantToken | null | undefined, {elevation, seen}: {elevation?: number | null;
  seen?: (token: OccupantToken) => boolean} = {}) {
  if ( !token?.actor || has(token.actor, "occupancy.share") || has(token.actor, "occupancy.enter") ) return null;
  const occupants = occupantsAround(token).filter(occupant => !seen || seen(occupant.token));
  if ( !occupants.length ) return null;
  const blocking = occupants.filter(occupant => !occupant.passable);
  const enterHostile = has(token.actor, "occupancy.enter.hostile");
  const taken = occupants.filter(occupant => !occupant.shares && !(enterHostile && occupant.hostile));
  const levelsAt = moverLevels(token, elevation);
  // A ram already in a creature's space (the one it last rammed) enters no one by moving on within it.
  const already = has(token.actor, "occupancy.ram") ? new Set(sharingSpace(token).map(other => other.id)) : null;
  const rammable = already && occupants.filter(occupant => !already.has(occupant.token.id));
  return ({footprint, stepIndex, path}: {footprint?: Footprint; stepIndex?: number; path?: {anchors?: unknown[]}}) => {
    // Where it starts is where it already stands.
    if ( !stepIndex ) return null;
    const last = (path?.anchors?.length ?? 0) - 1;
    const levels = levelsAt(footprint, stepIndex, last);
    if ( rammable ) return ((stepIndex !== last) && inside(rammable, footprint, levels))
      ? {ok: false, reason: "A ram stops in the first creature's space it enters."} : null;
    if ( inside(blocking, footprint, levels) ) return {ok: false, reason: "Movement is blocked by a hostile creature's space."};
    if ( (stepIndex === last) && inside(taken, footprint, levels) ) {
      return {ok: false, reason: "Movement can't end in an occupied space."};
    }
    return null;
  };
}

/**
 * The other living creatures whose space `token` stands in, on its Scene Level and at its height (or in `at`, a footprint
 * it stood in, such as where its move set out): those a ram (`occupancy.ram`) ended its move on.
 */
export function sharingSpace(token: OccupantToken | null | undefined, at?: Footprint): OccupantToken[] {
  const footprint = at ?? (token?.parent ? (createFoundryV14TacticalGridAdapter({scene: token.parent}).tokenToFootprint(token) as
    {footprint?: Footprint}).footprint : undefined);
  if ( !token || !footprint?.fieldKeys?.length ) return [];
  return occupantsAround(token).filter(occupant => inside([occupant], footprint, footprint.levels)).map(occupant => occupant.token);
}

/**
 * Where `token` stands once it is `squares` wide (a creature growing): the top-left nearest its own, its own space still
 * within it, that puts it in no other creature's space and moves it over no edge of the Scene; null when it has no such room. A creature already in its space (its
 * rider) or that shares spaces takes none up. `seen` leaves out the creatures a user may not be told of.
 * shortcut: a wall takes no room up, a hex Token grows from its top-left only, and a gridless Scene, whose creatures fill no
 * fields, always has room; test the walls or boxes there if that shows in play.
 */
export function roomToGrow(token: OccupantToken, squares: number, {seen = () => true}: {seen?: (token: OccupantToken) => boolean} = {}):
  {x: number; y: number} | null {
  const here = {x: token.x ?? 0, y: token.y ?? 0};
  const {grid} = token.parent ?? {};
  const more = Math.floor(squares - Math.max(Number(token.width) || 1, 1));
  if ( !grid || (more <= 0) || has(token.actor, "occupancy.share") ) return here;
  const already = new Set(sharingSpace(token).map(other => other.id));
  const occupants = occupantsAround(token).filter(({token: other, shares}) => !shares && !already.has(other.id) && seen(other));
  if ( !occupants.length ) return here;
  const adapter = createFoundryV14TacticalGridAdapter({scene: token.parent!});
  const back = Array.from({length: (grid.type === 1) ? more + 1 : 1}, (_, steps) => steps);
  const places = back.flatMap(right => back.map(down => ({right, down}))).sort((a, b) => (a.right + a.down) - (b.right + b.down))
    .map(({right, down}) => ({x: here.x - (right * (Number(grid.size) || 100)), y: here.y - (down * (Number(grid.size) || 100))}));
  return places.find((place, index) => {
    if ( index && (token.parent?.dimensions?.sceneRect?.contains(place.x, place.y) === false) ) return false;
    const {footprint} = adapter.tokenToFootprint(token, {position: {...place, width: squares, height: squares}, size: GROWN[squares]}) as {footprint?: Footprint};
    return !inside(occupants, footprint, footprint?.levels);
  }) ?? null;
}

/**
 * `terrain` (the step cost policy of Difficult Terrain) with another creature's space as Difficult Terrain too: with
 * `always` (the world setting), the space of a creature that isn't Tiny or the mover's ally (2024); with the mover's own
 * `occupancy.difficult`, every creature's. Difficult Terrain doesn't stack: a step costs the most either makes it.
 * Freedom of Movement's `terrain.ignore` ignores this terrain as well. `elevation` is where the move ends; `seen` as in
 * `creatureOccupancyPolicy`.
 */
export function creatureSpaceTerrainPolicy(token: OccupantToken | null | undefined, terrain: StepCost | null,
  {always=false, elevation, seen}: {always?: boolean; elevation?: number | null; seen?: (token: OccupantToken) => boolean} = {}) {
  const own = has(token?.actor, "occupancy.difficult");
  if ( !token?.actor || !(always || own) || has(token.actor, "terrain.ignore") ) return terrain;
  const occupants = occupantsAround(token).filter(occupant => (!seen || seen(occupant.token))
    && (own || (!occupant.ally && (occupant.size !== 0))));
  if ( !occupants.length ) return terrain;
  const levelsAt = moverLevels(token, elevation);
  return ((step: Parameters<StepCost>[0]) => {
    const other = terrain?.(step) ?? null;
    const levels = levelsAt(step.toFootprint, (step.transitionIndex ?? 0) + 1, (step.path?.anchors?.length ?? 0) - 1);
    if ( ((step.movementKind ?? "voluntary") !== "voluntary") || !inside(occupants, step.toFootprint, levels) ) return other;
    const amount = (Number(step.defaultAmount) || 0) * terrainCost(token.actor as Parameters<typeof terrainCost>[0], 2);
    if ( !(amount > (Number(step.defaultAmount) || 0)) ) return other;
    return ((other?.amount ?? 0) >= amount) ? other : {amount, source: "creature-space"};
  }) as StepCost;
}
