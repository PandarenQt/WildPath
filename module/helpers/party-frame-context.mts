import {deathSavesView, savesForDeath} from "./death-saves.mjs";
import {activeEffectViews} from "./effect-views.mjs";
import {nameParts} from "./combat-carousel-context.mjs";

/**
 * What the party frame shows: each of the party's creatures with its portrait and active conditions, as everyone sees them on
 * the board; the Hit Points and death saves of the players' characters, for every player (owner, 2026-12-31; the turn order
 * and the landing page keep them to the owner and the GM), and what a creature concentrates on, for its owner and the GM alone.
 */

interface ConditionDefinition {id: string; name: string; img: string; stacking?: boolean}
interface Concentration {name: string; img: string | null; markers: readonly string[]}
export interface PartyActor {uuid: string; name: string; img?: string | null; sort?: number; effects?: Iterable<object>;
  /** The Token an unlinked one is of. */
  token?: {name?: string} | null;
  testUserPermission(user: unknown, level: string): boolean;
  system?: {resources?: {health?: {value?: number; max?: number; temp?: number}}}}
/** A creature of the frame; `follower`: one its controller, the creature above it, has with it (a companion, a summon). */
export interface PartyEntry {actor: PartyActor; follower: boolean}

/** The party in the order the GM keeps it in the Actors sidebar, each creature a member controls right below it. */
export function partyRoster(members: readonly PartyActor[], followersOf: (member: PartyActor) => readonly PartyActor[]): PartyEntry[] {
  const listed = new Set(members.map(({uuid}) => uuid));
  return [...members].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)).flatMap(actor => [{actor, follower: false},
    ...followersOf(actor).filter(({uuid}) => !listed.has(uuid) && listed.add(uuid)).map(follower => ({actor: follower, follower: true}))]);
}

/** What a creature is called here: of several copies of one Actor (summoned wolves), each by its own Token's name. */
export const partyName = (actor: PartyActor) => actor.token?.name || actor.name;

/** Hit Points as numbers and as shares of one bar, which grows by the temporary ones when both don't fit in the maximum. */
function healthView(health: {value?: number; max?: number; temp?: number} | undefined) {
  const max = Number(health?.max) || 0;
  if ( max <= 0 ) return null;
  const value = Math.max(Number(health?.value) || 0, 0);
  const temp = Math.max(Number(health?.temp) || 0, 0);
  const whole = Math.max(max, value + temp);
  return {value, max, temp, percent: Math.round(100 * value / whole), tempPercent: Math.round(100 * temp / whole)};
}

/** Whether the GM hid every Token it has on the viewed Scene. */
function hiddenHere(actor: PartyActor) {
  const tokens = (actor as {getActiveTokens?(): Array<{document?: {hidden?: boolean}}>}).getActiveTokens?.() ?? [];
  return (tokens.length > 0) && tokens.every(({document}) => document?.hidden === true);
}

export function partyFrameContext({roster, user, conditions=[], concentrationsOf=() => []}: {roster: readonly PartyEntry[]; user: {isGM?: boolean};
  conditions?: readonly ConditionDefinition[]; concentrationsOf?: (actor: PartyActor) => readonly Concentration[]}) {
  return roster.map(({actor, follower}) => {
    const owned = (user.isGM === true) || actor.testUserPermission(user, "OWNER");
    const health = (owned || (!follower && !hiddenHere(actor))) ? healthView(actor.system?.resources?.health) : null;
    const concentrations = concentrationsOf(actor);
    const name = partyName(actor);
    return {uuid: actor.uuid, name, ...nameParts(name), img: actor.img ?? null, follower, health,
      deathSaves: (health?.value === 0) && savesForDeath(actor as never) ? deathSavesView(actor.system as never) : null,
      concentrations: owned ? concentrations : [],
      // A concentration's own marker shows as the concentration, and so to its owner alone.
      conditions: activeEffectViews((actor.effects ?? []) as never, conditions as never, {without: concentrations.flatMap(({markers}) => markers)})};
  });
}
