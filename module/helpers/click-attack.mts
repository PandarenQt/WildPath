/**
 * Which attack a click on an enemy makes (applications/click-attack.mts). Pure: the caller measures each attack's range
 * band and asks whether it can be used now, so the hover card and the click read one answer.
 */

/** An attack the creature has: its range band at the target's distance (the resolver's own), null out of range. */
export interface ClickAttackCandidate<Action> {readonly action: Action; readonly type: string; readonly band: string | null}
export interface ClickAttack<Action> {readonly action: Action; readonly state: "ready" | "unavailable" | "outOfRange"; readonly walkable?: boolean}

interface AttackDefinition {
  attack?: {type?: string; statistic?: string} | null; actsFrom?: unknown; damage?: readonly unknown[] | null; targeting?: {type?: string} | null;
  metadata?: {openedAttack?: unknown} | null;
  costs?: {allOf?: readonly Cost[] | null; anyOf?: readonly (readonly Cost[])[] | null} | null;
}
interface Cost {capability?: string; amount?: unknown}
/** The pools a monster's Multiattack, or its move-and-attack, gives its attacks. */
export const ATTACK_POOL = /^(multiattack|move-attack)(-|$)/;

/**
 * Whether a definition is a plain weapon attack: one target, a weapon's attack roll (never a spell's), damage, and no
 * cost beyond the Action, so a click never spends a limited use. The Action may be paid with an attack left over from it
 * instead: a Multiattack's, or one of the creature's `extraAttacks` pools (Extra Attack); or be part of it, free (Nick).
 * Never one made from another creature's space: a click measures from its user.
 */
export function isPlainWeaponAttack(definition: AttackDefinition | null | undefined, extraAttacks: readonly string[] = []): boolean {
  const {attack, costs, metadata} = definition ?? {};
  const ways = costs?.anyOf?.length ? costs.anyOf : [costs?.allOf ?? []];
  const action = (way: readonly Cost[]) => (!way.length && !!metadata?.openedAttack)
    || ((way.length === 1) && (way[0]!.capability === "action") && (Number(way[0]!.amount ?? 1) === 1));
  const leftOver = (way: readonly Cost[]) => !!way.length && way.every(({capability=""}) => ATTACK_POOL.test(capability) || extraAttacks.includes(capability));
  return !!attack && !definition?.actsFrom && ((attack.statistic ?? "weapon") === "weapon") && (definition?.targeting?.type === "single")
    && !!definition.damage?.length && ways.some(action) && ways.every(way => action(way) || leftOver(way));
}

const rank = ({type, band}: {type: string; band: string | null}) => (type === "melee" ? 0 : (band === "long" ? 2 : 1));

/**
 * The attack a click makes: of those in range, the first usable one, melee before ranged and long range last, in the
 * creature's own order. None usable: the first in range, `unavailable` (its use says why). None in range: `outOfRange`,
 * the first one `usable` would allow were it in range (`walkable`), to walk to.
 * `fallback` (the Unarmed Strike) comes after every other. Null when the creature has no attack.
 */
export function chooseClickAttack<Action>({attacks, fallback=null, usable, walkable=() => false}: {attacks: readonly ClickAttackCandidate<Action>[];
  fallback?: ClickAttackCandidate<Action> | null; usable: (action: Action) => boolean;
  walkable?: (action: Action) => boolean}): ClickAttack<Action> | null {
  const all = [...attacks].sort((a, b) => rank(a) - rank(b)).concat(fallback ?? []);
  if ( !all.length ) return null;
  const reaching = all.filter(candidate => candidate.band !== null);
  if ( !reaching.length ) {
    const near = all.find(candidate => walkable(candidate.action));
    return {action: (near ?? all[0]!).action, state: "outOfRange", ...(near ? {walkable: true} : {})};
  }
  const ready = reaching.find(candidate => usable(candidate.action));
  return {action: (ready ?? reaching[0]!).action, state: ready ? "ready" : "unavailable"};
}
