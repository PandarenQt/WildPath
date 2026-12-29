/**
 * Where a creature is, on any Scene. Not `Actor#getActiveTokens` (only the Scene the canvas shows) nor `game.combat`
 * (the combat the tracker shows): the active GM, who resolves automation, may be viewing another Scene.
 */
import {WILDPATH} from "../config.mjs";
import {collectionContents} from "../helpers/collections.mjs";

interface PlacedToken {id?: string; parent?: {id?: string; active?: boolean} | null}
interface Creature<T> {isToken?: boolean; token?: T | null;
  getDependentTokens?(options: {linked?: boolean; concreteOnly?: boolean}): T[]}
interface PlacedCombatant {tokenId?: string | null; sceneId?: string | null}
interface FightingCombat<E extends PlacedCombatant = PlacedCombatant> {started?: boolean; combatants?: Iterable<E> | null}
interface CombatsGame<C> {combats?: Iterable<C> | null}

/** Every Token that is `actor` on any Scene: a synthetic Actor's own, else the world Actor's linked ones. */
export function creatureTokens<T extends PlacedToken>(actor: Creature<T> | null | undefined): T[] {
  if ( !actor ) return [];
  if ( actor.isToken ) return actor.token ? [actor.token] : [];
  return actor.getDependentTokens?.({linked: true, concreteOnly: true}) ?? [];
}

/** What a Token V14 has not built yet stores of its creature (`delta`), or the Actor it is made from (`base`). */
export interface StoredCreature {flags?: Record<string, any>; items?: Iterable<any> | null; effects?: Iterable<any> | null}
export interface LazyToken {isLazyDelta?: boolean; baseActor?: StoredCreature | null; _source?: {delta?: StoredCreature | null}}

/**
 * Whether a scan of the world's creatures asks `token` for its Actor: always once V14 has built it, else (`isLazyDelta`)
 * only when `carries` finds what the scan looks for in its stored data. Building every unlinked creature of every Scene
 * froze big worlds.
 */
export function worthBuilding(token: LazyToken, carries: (delta: StoredCreature, base: StoredCreature) => boolean): boolean {
  return !token.isLazyDelta || carries(token._source?.delta ?? {}, token.baseActor ?? {});
}

/** Whether a stored list (an Array) or a document's collection has anything in it. */
export const holds = (list: Iterable<unknown> | null | undefined) =>
  Boolean((list as {length?: number} | null | undefined)?.length || (list as {size?: number} | null | undefined)?.size);

/** `token`'s Combatant (on its own Scene) in `combat`, or null. */
export function combatantOf<E extends PlacedCombatant>(token: PlacedToken | null | undefined,
  combat: FightingCombat<E> | null | undefined): E | null {
  if ( !token?.id ) return null;
  return [...(combat?.combatants ?? [])].find(entry => (entry.tokenId === token.id) && (entry.sceneId === token.parent?.id)) ?? null;
}

/** The combat holding `token`'s Combatant, a started one before one not begun yet (initiative comes first); or null. */
export function combatOf<C extends FightingCombat>(token: PlacedToken | null | undefined,
  game: CombatsGame<C> | null | undefined = (globalThis as {game?: CombatsGame<C>}).game): C | null {
  const holding = [...(game?.combats ?? [])].filter(combat => combatantOf(token, combat));
  return holding.find(combat => combat.started) ?? holding[0] ?? null;
}

/**
 * Whether `actor` is dead (Foundry's Defeated status, `CONFIG.specialStatusEffects.DEFEATED`): an object, no longer a
 * creature, so an area or an aura passes it by. An Action aimed at it alone still reaches it (Revivify).
 */
export function deadCreature(actor: {statuses?: Iterable<string> | null} | null | undefined): boolean {
  const defeated = (globalThis as {CONFIG?: {specialStatusEffects?: {DEFEATED?: string}}}).CONFIG?.specialStatusEffects?.DEFEATED ?? "dead";
  return new Set(actor?.statuses ?? []).has(defeated);
}

/**
 * Whether `actor` is dead and `token`, about to be removed for it (`flags.wildpath.leavesAtDeath`, foundry-v14-dying), takes
 * its creature along: an unlinked one's effects go with it, and the server refuses a write on them once it is gone.
 */
export function goesWithDeath(token: {flags?: unknown} | null | undefined,
  actor: {isToken?: boolean; statuses?: Iterable<string> | null} | null | undefined): boolean {
  return Boolean((token?.flags as {wildpath?: {leavesAtDeath?: boolean}} | undefined)?.wildpath?.leavesAtDeath && actor?.isToken && deadCreature(actor));
}

/**
 * The Token of the creature `token`'s rides (`flags.wildpath.mount`, foundry-v14-mounts), or null. Its rider fills the
 * mount's space, for distances and an Action's area (foundryTokenToSpace), and moves only with it.
 */
export function mountOf<T extends object>(token: T | null | undefined): T | null {
  const rider = token as {flags?: {wildpath?: {mount?: string | null}}; parent?: {tokens?: {get?(id: string): T | undefined}} | null} | null | undefined;
  const id = rider?.flags?.wildpath?.mount;
  return (id ? rider!.parent?.tokens?.get?.(id) : null) ?? null;
}

/** The Tokens riding `token`'s creature on its Scene. */
export function ridersOf<T extends object>(token: T | null | undefined): T[] {
  return (collectionContents((token as {parent?: {tokens?: Iterable<T>} | null} | null | undefined)?.parent?.tokens) as T[]).filter(other => mountOf(other) === token);
}

/**
 * Whether `token` lies on a creature (a hold's body, flagged `holds` by foundry-v14-holders, or a rider on its mount): it
 * holds no space and gives no cover, so every occupancy, landing, placement and cover check leaves it out.
 */
export function liesOnCreature(token: {flags?: object | null} | null | undefined): boolean {
  return Boolean((token?.flags as {wildpath?: {holds?: unknown}} | null | undefined)?.wildpath?.holds) || (mountOf(token) !== null);
}

/**
 * The plane `actor` is on: the `plane` of the first of its statuses whose config (WILDPATH.CONDITIONS) names one (Ethereal's
 * "ethereal"), or null for the world everyone else is in. Two creatures reach each other only when their planes are equal:
 * neither targets the other, an area leaves out one on another plane, and it neither blocks, covers nor holds a space.
 * A status that `removes` its creature from the scene (Trapped) puts it on a plane of its own, so two held creatures
 * standing near each other don't reach each other either.
 */
export function planeOf(actor: {uuid?: string | null; statuses?: Iterable<string> | null} | null | undefined): string | null {
  const conditions = (WILDPATH as {CONDITIONS?: Record<string, {plane?: string; removes?: boolean} | undefined>}).CONDITIONS ?? {};
  const statuses = [...(actor?.statuses ?? [])];
  const removing = statuses.find(status => conditions[status]?.removes);
  if ( removing ) return `${conditions[removing]?.plane ?? removing}:${actor?.uuid ?? ""}`;
  for ( const status of statuses ) {
    const plane = conditions[status]?.plane;
    if ( plane ) return plane;
  }
  return null;
}

/** One Token of `actor`: the one fighting in a started combat, else one on the active Scene, else its first; or null. */
export function creatureToken<T extends PlacedToken>(actor: Creature<T> | null | undefined,
  game: CombatsGame<FightingCombat> | null | undefined = (globalThis as {game?: CombatsGame<FightingCombat>}).game): T | null {
  const tokens = creatureTokens(actor);
  return tokens.find(token => combatOf(token, game)?.started) ?? tokens.find(token => token.parent?.active) ?? tokens[0] ?? null;
}

/** When a lasting thing began (a summon, an area): its combat, round and turn, and the Combatant whose turn it was. */
export interface CombatStart {combatId: string; round: number; turn: number | null; combatantId?: string}
interface TurnCombat {id: string; round: number; turn: number | null; combatant?: {id?: string} | null; turns?: Array<{id?: string}> | null}

/** Where a lasting thing begins now in `combat`: its round, its turn and whose turn it is; null outside combat. */
export function combatStart(combat: TurnCombat | null | undefined): CombatStart | null {
  if ( !combat ) return null;
  const combatantId = combat.combatant?.id;
  return {combatId: combat.id, round: combat.round, turn: combat.turn, ...(combatantId ? {combatantId} : {})};
}

/** The started combat whose turn is `token`'s now, or null. */
export function ownTurnCombat(token: PlacedToken | null | undefined,
  game: CombatsGame<FightingCombat & TurnCombat> | null | undefined = (globalThis as {game?: CombatsGame<FightingCombat & TurnCombat>}).game) {
  const combat = combatOf(token, game);
  const placed = combat?.started ? combatantOf(token, combat) as {id?: string} | null : null;
  return (placed?.id && (combat!.combatant?.id === placed.id)) ? combat : null;
}

/**
 * Whether it is `token`'s first turn of its started combat now: round 1, on its turn.
 * shortcut: a creature that joins from round 2 on has none; upgrade by recording each Combatant's first turn.
 */
export const firstTurnOf = (token: PlacedToken | null | undefined, game?: CombatsGame<FightingCombat & TurnCombat> | null) =>
  ownTurnCombat(token, game ?? undefined)?.round === 1;

/**
 * What an attack's predicates see of its attacker's started combat: its `round`, whether this is the attacker's first
 * turn of it (`firstTurn`: firstTurnOf), and whether the target has taken a turn
 * in it yet (`targetActed`: 2024 Assassinate's first round against a creature that hasn't). A target with no Combatant
 * there has not; one whose turn is now has. Empty outside a started combat.
 * shortcut: it reads the turn order as it stands, so from round 2 every Combatant counts as having acted, and in round 1
 * one sorted ahead of the current turn after it began (joining late, or rolling or changing its initiative then) counts
 * as having acted though it never had a turn; upgrade by recording each Combatant's first turn when content needs it.
 */
export function combatTurnContext(attackerToken: PlacedToken | null | undefined, targetToken: PlacedToken | null | undefined,
  game: CombatsGame<FightingCombat<PlacedCombatant & {id?: string}> & TurnCombat> | null | undefined
    = (globalThis as {game?: CombatsGame<FightingCombat<PlacedCombatant & {id?: string}> & TurnCombat>}).game) {
  const combat = combatOf(attackerToken, game);
  if ( !combat?.started ) return {};
  const placed = combatantOf(targetToken, combat);
  const firstTurn = firstTurnOf(attackerToken, game as never);
  const at = placed ? (combat.turns ?? []).findIndex(entry => entry.id === placed.id) : -1;
  return {round: combat.round, firstTurn, targetActed: (at >= 0) && ((combat.round > 1) || (at <= (combat.turn ?? 0)))};
}

/**
 * Whether `rounds` rounds have passed since `start` at this turn of `combat`: from the start of the turn it began on,
 * that many rounds later. That turn is its Combatant's place now, since Combatants joining or leaving ahead of it move
 * it (a summon rolling its own Initiative, Q32); else the place recorded. In another combat, or outside one, none pass.
 */
export function roundsPassed(start: CombatStart | null | undefined, rounds: number, combat: TurnCombat | null | undefined) {
  return (rounds > 0) && (roundsSince(start, combat) >= rounds);
}

/** The whole rounds passed since `start` at this turn of `combat`, as roundsPassed counts them; 0 in another combat or none. */
export function roundsSince(start: CombatStart | null | undefined, combat: TurnCombat | null | undefined): number {
  if ( !combat || !start || (start.combatId !== combat.id) ) return 0;
  const placed = start.combatantId ? (combat.turns ?? []).findIndex(entry => entry.id === start.combatantId) : -1;
  const turned = (combat.turn ?? 0) >= ((placed >= 0) ? placed : (start.turn ?? 0));
  return Math.max(combat.round - start.round - (turned ? 0 : 1), 0);
}
