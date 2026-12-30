import {MOUNT_AHEAD, heldTurn, turnKeyOf} from "../helpers/combat.mjs";
import {controllersOfToken} from "../helpers/related-creatures.mjs";
import {turnPlace} from "./foundry-v14-creature-tokens.mjs";
import {sideOf} from "./foundry-v14-place-rules.mjs";
import {planeHidesFromUser} from "./foundry-v14-senses.mjs";

/**
 * Shared turns (the `sharedTurns` world setting, a house rule after Baldur's Gate 3): creatures of one side next to each other
 * in the turn order choose who of them goes next, and one may take over from another whose turn has begun but who has done
 * nothing on it (`flags.wildpath.turnHeld`: heldTurn). Every creature still has one whole turn a round; only the order changes.
 * Groups are worked out when asked, never stored; the chosen order is (`flags.wildpath.turnPlace`: turnPlace).
 */

interface TurnUser {isGM?: boolean}
interface TurnActor {uuid?: string; flags?: {wildpath?: Record<string, unknown>};
  system?: {resources?: Partial<Record<"action" | "bonus" | "movement", {spent?: number}>>}}
interface TurnToken {id?: string; actor?: TurnActor | null; movement?: {state?: string}; parent?: {tokens?: Iterable<TurnToken>} | null}
interface TurnCombatant {id: string; initiative?: number | null; hidden?: boolean; isDefeated?: boolean;
  actor?: Parameters<typeof sideOf>[0] | null; token?: (Parameters<typeof planeHidesFromUser>[0] & {disposition?: number}) | null;
  tokenId?: string | null;
  flags?: {wildpath?: {before?: string; turnPlace?: {own: number | null; initiative: number | null; id?: string} | null;
    turnStarted?: number; turnStartedOpen?: boolean; turnHeld?: number}};
  parent?: {combatants: {get(id: string | undefined): TurnCombatant | undefined}} | null;
  testUserPermission?(user: TurnUser, level: string): boolean}
interface TurnCombat {id?: string; round?: number; started?: boolean; turn: number | null; turns: readonly TurnCombatant[]; combatant?: TurnCombatant | null}

/** Whose place in the order `combatant` goes by: a controlled mount's is its rider's, while its initiative is beside it; else its own. */
export function leadOf<C extends TurnCombatant>(combatant: C): C {
  const rider = combatant.parent?.combatants.get(combatant.flags?.wildpath?.before) as C | undefined;
  return (rider && (combatant.initiative === (rider.initiative ?? 0) + MOUNT_AHEAD)) ? rider : combatant;
}

const combatantSide = ({actor, token}: TurnCombatant) => (actor ? sideOf(actor, token ?? null) : null);

/**
 * The creatures of `combatant`'s side next to each other around it, in order, as `user` may know them. The dead part nobody,
 * nor does a creature hidden from that user: a refusal or a gap there would tell of it. Hidden ones are the GM's to order
 * with their side. One with no initiative yet stands last and has no place to trade. Empty for a creature of no side
 * (neutral, secret), which parts the others.
 */
export function turnGroup(turns: readonly TurnCombatant[], combatant: TurnCombatant, user: TurnUser): TurnCombatant[] {
  const side = combatantSide(leadOf(combatant));
  const mine = (entry: TurnCombatant) => combatantSide(leadOf(entry)) === side;
  const passed = (entry: TurnCombatant) => entry.isDefeated || !Number.isFinite(entry.initiative)
    || (user.isGM ? (entry.hidden && !mine(entry)) : (entry.hidden || planeHidesFromUser(entry.token, user as never)));
  if ( !side || passed(combatant) ) return [];
  const at = turns.indexOf(combatant);
  const reach = (step: number) => {
    const found = [];
    for ( let index = at + step; turns[index]; index += step ) {
      if ( passed(turns[index]!) ) continue;
      if ( !mine(turns[index]!) ) break;
      found.push(turns[index]!);
    }
    return found;
  };
  return [...reach(-1).reverse(), combatant, ...reach(1)];
}

/** The Tokens that act on the running turn: its creature's, and those it controls that have no turn of their own. */
function turnTokens({combatant, turns}: TurnCombat): (TurnToken | null)[] {
  const token = (combatant?.token ?? null) as TurnToken | null;
  const listed = new Set(turns.map(entry => entry.tokenId));
  return [token, ...[...(token?.parent?.tokens ?? [])].filter(other => !listed.has(other.id) && controllersOfToken(other).includes((combatant?.actor as TurnActor | null | undefined)?.uuid))];
}

/** The creatures that act on the running turn (turnTokens). */
export const turnActors = (combat: TurnCombat) => [combat.combatant?.actor as TurnActor | null | undefined, ...turnTokens(combat).slice(1).map(token => token?.actor)]
  .filter(actor => Boolean(actor));

/** What a creature has done once a turn, as `flags.wildpath` notes each: `onceUsed.<key>` the same. */
const TURN_NOTES = ["actedTurn", "attackTurn", "attackedTurn", "drawnTurn", "magicTurn", "quickenedTurn", "slotSpellTurn"];

/** Whether one of its once-a-turn records is of `turn`: a turn key, one followed by names, or `{turn}`. */
const notedOn = (actor: TurnActor, turn: string) => {
  const {onceUsed, ...notes} = actor.flags?.wildpath ?? {};
  return [...TURN_NOTES.map(key => notes[key]), ...Object.values(onceUsed ?? {})]
    .some(note => String((note as {turn?: string} | null | undefined)?.turn ?? note).split(" ")[0] === turn);
};

/**
 * Whether the creature on its turn has done nothing on it, once the turn's start has run: no Action used (`actedTurn`:
 * recordActed), no Action, Bonus Action or movement spent and no move under way, nor by what acts on its turn without one of its own.
 * Nor has it a once-a-turn record of this turn, as from a Trigger of its start: each holds one turn, so one made on another's
 * turn meanwhile would replace it, and its own would allow it again after.
 */
function untouched(combat: TurnCombat): boolean {
  const {combatant, round} = combat;
  const {turnStarted, turnStartedOpen} = combatant?.flags?.wildpath ?? {};
  const actor = combatant?.actor as TurnActor | null | undefined;
  if ( !actor || (turnStarted !== round) || turnStartedOpen ) return false;
  const turn = turnKeyOf(combat);
  return !actor.system?.resources?.action?.spent && !actor.system?.resources?.bonus?.spent
    && turnTokens(combat).every(each => !["pending", "paused"].includes(each?.movement?.state ?? ""))
    && turnActors(combat).every(each => !each!.system?.resources?.movement?.spent && !notedOn(each!, turn));
}

/**
 * The updates that have the Combatant `id` go before the rest of its group still to come this round, or null where `user` may
 * not or it changes nothing: a GM, its owner, or the owner of a group member on its turn may. They trade the places they have
 * among themselves, so nobody else's changes; a mount and its rider go as one. All are written, so of two asked at once the last holds.
 * `now`: it takes the running turn's place, from a creature that has done nothing yet (untouched), which waits (heldTurn). Not from a
 * rider whose mount has gone, nor for one whose own turn is over.
 */
export function goNext(combat: TurnCombat, id: string, user: TurnUser, {now=false}={}) {
  const target = combat.started ? combat.turns.find(entry => entry.id === id) : null;
  const group = target ? turnGroup(combat.turns, target, user) : [];
  const owns = (entry: TurnCombatant | null | undefined) => entry?.testUserPermission?.(user, "OWNER") === true;
  if ( !target || !(user.isGM || owns(target) || (group.includes(combat.combatant!) && owns(combat.combatant))) ) return null;
  const begun = new Set(combat.turns.slice(0, (combat.turn ?? -1) + (now ? 0 : 1)).map(leadOf));
  const coming = [...new Set(group.map(leadOf))].filter(entry => !begun.has(entry));
  const lead = leadOf(target);
  if ( coming.indexOf(lead) < 1 ) return null;
  // Two in one place (one took it, and its own creature has rolled that number again) could not trade: the later stands just behind.
  const places: ReturnType<typeof turnPlace>[] = [];
  for ( const entry of coming ) {
    const place = turnPlace(entry);
    while ( places.some(({id, initiative}) => (id === place.id) && (initiative === place.initiative)) ) place.id += "+";
    places.push(place);
  }
  const updates: Array<{_id: string; flags: {wildpath: {turnPlace?: object; turnHeld?: number}}}> = [lead, ...coming.filter(entry => entry !== lead)]
    .map((entry, index) => ({_id: entry.id, flags: {wildpath: {turnPlace: {own: entry.initiative ?? null, ...places[index]!}}}}));
  if ( !now ) return updates;
  const running = combat.combatant!;
  if ( !group.includes(running) || (coming[0] !== leadOf(running)) || combat.turns.some(entry => (leadOf(entry) === lead) && !stillToAct(entry, combat.round!))
    || !untouched(combat) ) return null;
  const held = updates.find(({_id}) => _id === running.id);
  if ( held ) held.flags.wildpath.turnHeld = combat.round!;
  else updates.push({_id: running.id, flags: {wildpath: {turnHeld: combat.round!}}});
  return updates;
}

/** Whether a creature's turn of `round` is still to come, or waits (heldTurn). */
export const stillToAct = (entry: TurnCombatant, round: number) => ((entry.flags?.wildpath?.turnStarted ?? 0) < round) || heldTurn(entry, round);

/** The updates that have `entries` (leadOf) go one after another just behind the running creature. */
export function behindRunning(combat: TurnCombat, entries: readonly TurnCombatant[]) {
  const {id, initiative} = turnPlace(leadOf(combat.combatant!));
  return entries.map((entry, index) => ({_id: entry.id, "flags.wildpath.turnPlace": {own: entry.initiative ?? null, initiative, id: id + "+".repeat(index + 1)}}));
}

/** Which part of a group's frame each turn is in, by its id: `first`, `within` or `last`. A group is of two or more that can trade places. */
export function turnFrames(turns: readonly TurnCombatant[], user: TurnUser): Map<string, string> {
  const frames = new Map<string, string>();
  for ( let index = 0; index < turns.length; index++ ) {
    const group = turnGroup(turns, turns[index]!, user);
    if ( new Set(group.map(leadOf)).size < 2 ) continue;
    const end = turns.indexOf(group.at(-1)!);
    for ( let at = index; at <= end; at++ ) frames.set(turns[at]!.id, (at === index) ? "first" : (at === end) ? "last" : "within");
    index = end;
  }
  return frames;
}
