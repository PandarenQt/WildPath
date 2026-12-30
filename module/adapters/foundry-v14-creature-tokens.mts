/**
 * Where a creature is, on any Scene. Not `Actor#getActiveTokens` (only the Scene the canvas shows) nor `game.combat`
 * (the combat the tracker shows): the active GM, who resolves automation, may be viewing another Scene.
 */
import {WILDPATH} from "../config.mjs";
import {collectionContents} from "../helpers/collections.mjs";
import {beganIn} from "../helpers/combat.mjs";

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

/** Whether `token`'s creature is in `combat`: by this Token, or a linked one by any of its Tokens or none. */
export function inFight(token: PlacedToken & {actorLink?: boolean; actorId?: string | null}, combat: {combatants?: Iterable<PlacedCombatant & {actorId?: string | null}> | null}): boolean {
  return Boolean(combatantOf(token, combat)) || (token.actorLink === true) && [...(combat.combatants ?? [])].some(({actorId}) => Boolean(actorId) && (actorId === token.actorId));
}

/** The combat holding `token`'s Combatant, a started one before one not begun yet (initiative comes first); or null. */
export function combatOf<C extends FightingCombat>(token: PlacedToken | null | undefined,
  game: CombatsGame<C> | null | undefined = (globalThis as {game?: CombatsGame<C>}).game): C | null {
  const holding = [...(game?.combats ?? [])].filter(combat => combatantOf(token, combat));
  return holding.find(combat => combat.started) ?? holding[0] ?? null;
}

/** `turnPlace`: the place it took from another of its side (goNext, foundry-v14-turn-groups.mts), and its `own` initiative then. */
interface InitiativeCombatant extends PlacedCombatant {id: string; initiative?: number | null;
  flags?: {wildpath?: {turnPlace?: {own: number | null; initiative: number | null; id?: string} | null}}}
interface InitiativeCombat extends FightingCombat<InitiativeCombatant> {turn?: number | null; turns?: InitiativeCombatant[];
  updateEmbeddedDocuments?(type: "Combatant", updates: object[]): Promise<unknown>}

/**
 * What a Combatant is sorted by: its initiative and id, or those of the place it chose, until its own initiative changes.
 * Not written to `initiative`: tied creatures could not trade, and its mount, its summons and its kind go by that number.
 */
export function turnPlace({id, initiative=null, flags}: Pick<InitiativeCombatant, "id" | "initiative" | "flags">) {
  const place = flags?.wildpath?.turnPlace;
  return (place && (place.own === initiative)) ? {initiative: place.initiative, id: place.id ?? id} : {initiative, id};
}

/** Whether a Combatant stands in a place other than its own initiative's. */
export function movedPlace(combatant: Parameters<typeof turnPlace>[0]) {
  const {id, initiative} = turnPlace(combatant);
  return (id !== combatant.id) || (initiative !== (combatant.initiative ?? null));
}

/**
 * The fight in which two Tokens may trade Initiative (an Action's `swapInitiative`) and the update that does it, or null:
 * both have rolled in it. V14 keeps the turn with the creature on it, so once the fight has begun neither may be on its turn,
 * and both turns of this round are still to come or both are over: else one would act twice and the other not at all.
 */
export function initiativeSwap(token: PlacedToken | null | undefined, other: PlacedToken | null | undefined,
  game?: CombatsGame<InitiativeCombat> | null): {combat: InitiativeCombat; updates: {_id: string; initiative: number; flags?: object}[]} | null {
  const combat = combatOf(token, game ?? undefined);
  const [own, theirs] = [combatantOf(token, combat), combatantOf(other, combat)];
  if ( !combat || !own || !theirs || (own === theirs) || !Number.isFinite(own.initiative) || !Number.isFinite(theirs.initiative) ) return null;
  if ( combat.started ) {
    const now = combat.turn ?? 0;
    const [mine, others] = [own, theirs].map(entry => Math.sign((combat.turns ?? []).findIndex(({id}) => id === entry.id) - now));
    if ( !mine || (mine !== others) ) return null;
  }
  // A place either took goes with its number, else one would come out on the other side of the running turn.
  const placed = [own, theirs].some(movedPlace);
  const takes = (entry: InitiativeCombatant, from: InitiativeCombatant) => ({_id: entry.id, initiative: from.initiative!,
    ...(placed ? {flags: {wildpath: {turnPlace: {own: from.initiative!, ...turnPlace(from)}}}} : {})});
  return {combat, updates: [takes(own, theirs), takes(theirs, own)]};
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

/**
 * The senses by which a creature elsewhere sees into the plane `actor` is on (its status's `seenBy`), or null where anyone
 * sees it: in the world, or on a plane whose status names none.
 */
export function planeSeenBy(actor: Parameters<typeof planeOf>[0]): readonly string[] | null {
  const conditions = (WILDPATH as {CONDITIONS?: Record<string, {plane?: string; seenBy?: readonly string[]} | undefined>}).CONDITIONS ?? {};
  const plane = planeOf(actor);
  return [...(actor?.statuses ?? [])].map(status => conditions[status]).find(config => config?.plane && (config.plane === plane))?.seenBy ?? null;
}

/** One Token of `actor`: the one fighting in a started combat, else one on the active Scene, else its first; or null. */
export function creatureToken<T extends PlacedToken>(actor: Creature<T> | null | undefined,
  game: CombatsGame<FightingCombat> | null | undefined = (globalThis as {game?: CombatsGame<FightingCombat>}).game): T | null {
  const tokens = creatureTokens(actor);
  return tokens.find(token => combatOf(token, game)?.started) ?? tokens.find(token => token.parent?.active) ?? tokens[0] ?? null;
}

/** Whether `token`'s creature is where that Token stands: one with Tokens on several Scenes is on creatureToken's alone. */
export function isWhereItIs(token: PlacedToken & {actor?: unknown}): boolean {
  const actor = token.actor as Creature<PlacedToken> | null | undefined;
  return creatureTokens(actor).every(other => other.parent === token.parent) || (creatureToken(actor)?.parent === token.parent);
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

/** Whether it is `token`'s first turn of its started combat now (beganIn: a later round than 1 for one that joined then). */
export function firstTurnOf(token: PlacedToken | null | undefined, game?: CombatsGame<FightingCombat & TurnCombat> | null): boolean {
  const combat = ownTurnCombat(token, game ?? undefined);
  return Boolean(combat) && (combat!.round === beganIn(combatantOf(token, combat)));
}

/**
 * What an attack's predicates see of its attacker's started combat: its `round`, whether this is the attacker's first
 * turn of it (`firstTurn`: firstTurnOf), whether it is first in its Initiative order (`firstInOrder`), and whether the target has taken a turn
 * in it yet (`targetActed`: 2024 Assassinate's first round against a creature that hasn't). A target with no Combatant
 * there has not; one whose turn is now has. Empty outside a started combat.
 * That is its recorded turn start (Combat's `turnStarted`), so one that joined ahead of the current turn has not acted.
 */
export function combatTurnContext(attackerToken: PlacedToken | null | undefined, targetToken: PlacedToken | null | undefined,
  game: CombatsGame<FightingCombat<PlacedCombatant & {id?: string}> & TurnCombat> | null | undefined
    = (globalThis as {game?: CombatsGame<FightingCombat<PlacedCombatant & {id?: string}> & TurnCombat>}).game) {
  const combat = combatOf(attackerToken, game);
  if ( !combat?.started ) return {};
  const placed = combatantOf(targetToken, combat);
  const firstTurn = firstTurnOf(attackerToken, game as never);
  const own = combatantOf(attackerToken, combat);
  const current = combat.turns?.[combat.turn ?? -1]?.id;
  return {round: combat.round, firstTurn, firstInOrder: Boolean(own?.id) && (combat.turns?.[0]?.id === own!.id), targetActed: Boolean(placed) && (((placed as {flags?: {wildpath?: {turnStarted?: number}}}).flags?.wildpath?.turnStarted ?? 0) > 0 || (placed!.id === current))};
}

/**
 * Whether `rounds` rounds have passed since `start` at this turn of `combat`: from the start of the turn it began on,
 * that many rounds later. That turn is its Combatant's place now, since Combatants joining or leaving ahead of it move
 * it (a summon rolling its own Initiative, Q32); else the place recorded. In another combat, or outside one, none pass.
 */
function roundsPassed(start: CombatStart | null | undefined, rounds: number, combat: TurnCombat | null | undefined) {
  return (rounds > 0) && (roundsSince(start, combat) >= rounds);
}

/** The whole rounds passed since `start` at this turn of `combat`, as roundsPassed counts them; 0 in another combat or none. */
function roundsSince(start: CombatStart | null | undefined, combat: TurnCombat | null | undefined): number {
  if ( !combat || !start || (start.combatId !== combat.id) ) return 0;
  const placed = start.combatantId ? (combat.turns ?? []).findIndex(entry => entry.id === start.combatantId) : -1;
  const turned = (combat.turn ?? 0) >= ((placed >= 0) ? placed : (start.turn ?? 0));
  return Math.max(combat.round - start.round - (turned ? 0 : 1), 0);
}

/**
 * How long a lasting thing (an area, a summon) has lasted: the fight counting its rounds and where that began to
 * (`createdAt`: as it was made, or as that fight reached it, joinedClock; null outside one), and the `seconds` it had lasted
 * at world time `at` (`lasted`: with a duration; none on one made before 2026-12-29).
 */
export interface LastingClock {createdAt?: CombatStart | null; lasted?: {at: number; seconds: number} | null}
/** A clock carried on from here. */
type Recounted = Required<LastingClock>;
interface ClockGame {combats?: Iterable<TurnCombat> | null; time?: {worldTime?: number}}

const ROUND_SECONDS = 6;
export const worldTimeOf = (game: {time?: {worldTime?: number}} | null | undefined) => Number(game?.time?.worldTime) || 0;

/** The fight that counts `clock`'s rounds, while it still runs; else null. */
export const countingFight = <C extends TurnCombat>(clock: LastingClock, game: {combats?: Iterable<C> | null}): C | null =>
  [...(game.combats ?? [])].find(combat => (combat.id === clock.createdAt?.combatId) && combat.round) ?? null;

/**
 * The seconds `clock` had run at world time `now`, less the rounds of `combat`, the fight counting it, if any (timeUp and
 * carriedClock add them). Its turns move no world time, so what the GM moves on during a fight counts too.
 * shortcut: where turns do move it (CONFIG.time's roundTime or turnTime, 0 by default), none counts during the fight, as the
 * two can't be told apart; upgrade by marking a turn's own `worldTime` options.
 */
function secondsLasted(clock: LastingClock, combat: TurnCombat | null | undefined, now: number) {
  const {at, seconds} = clock.lasted ?? {at: now, seconds: 0};
  const {roundTime, turnTime} = (globalThis as {CONFIG?: {time?: {roundTime?: number; turnTime?: number}}}).CONFIG?.time ?? {};
  const counted = Boolean(combat && (clock.createdAt?.combatId === combat.id) && (roundTime || turnTime));
  return seconds + (counted ? 0 : Math.max(now - at, 0));
}

/**
 * Whether `rounds` have run out at this turn of `combat` and world time `now`: that many after the turn it was created on, a
 * round being 6 seconds of world time. In another combat than the one counting it, rounds do not pass.
 */
export function timeUp(clock: LastingClock, rounds: number, combat: TurnCombat | null | undefined, now: number) {
  if ( !(rounds > 0) ) return false;
  const left = Math.ceil(rounds - (secondsLasted(clock, combat, now) / ROUND_SECONDS));
  return (left <= 0) || roundsPassed(clock.createdAt, left, combat);
}

/** `clock` carried on at `now` from the fight that counted it (`counting`, or null) to `combat`, or to world time alone (null). */
export const carriedClock = (clock: LastingClock, counting: TurnCombat | null, combat: TurnCombat | null, now: number): Recounted =>
  ({createdAt: combatStart(combat), lasted: {at: now, seconds: secondsLasted(clock, counting, now) + (roundsSince(clock.createdAt, counting) * ROUND_SECONDS)}});

/**
 * `clock` as `combat` counts it from this turn on, what it lasted kept; null when it doesn't. A fight takes up one no running
 * fight counts (made before this one, or in one that has ended), unless its caster fights in another (`own`: the caster's).
 * One a fight its caster is not in counts (the tracker's as it was cast: one elsewhere, or never ended) goes over to its
 * caster's own.
 */
export function joinedClock(clock: LastingClock, combat: TurnCombat | null | undefined, own: (TurnCombat & {started?: boolean}) | null,
  game: ClockGame): Recounted | null {
  if ( !combat?.round || (clock.createdAt?.combatId === combat.id) ) return null;
  const counting = countingFight(clock, game);
  if ( (own?.started || counting) && (own?.id !== combat.id) ) return null;
  return carriedClock(clock, counting, combat, worldTimeOf(game));
}

/**
 * `clock` once world time moved on by `seconds` to `now`, or null when it stands as it is. One with no `lasted` (made before
 * 2026-12-29) stood through this change at least, so it is counted from the start of it: it may last longer than it should,
 * never shorter. Time set back to before it was made starts its count there; set back less, that time counts again only once
 * it has passed again.
 */
export function clockAfter(clock: LastingClock, seconds: number, now: number): Recounted | null {
  if ( clock.lasted && (clock.lasted.at <= now) ) return null;
  return {createdAt: clock.createdAt ?? null, lasted: {at: clock.lasted ? now : Math.min(now - seconds, now), seconds: clock.lasted?.seconds ?? 0}};
}
