/**
 * Whether a creature makes death saves at 0 health (else it dies): its own `dyingMode` setting, or under
 * `auto` a character, or a companion or sidekick a Player controls (it follows its character).
 */
export function makesDeathSaves({type, dyingMode="auto", companion=null, playerControlled=false}: {type?: string | undefined;
  dyingMode?: string | undefined; companion?: {controllers?: readonly string[]} | null; playerControlled?: boolean}) {
  if ( dyingMode === "deathSaves" ) return true;
  if ( dyingMode === "dies" ) return false;
  return (type === "character") || (!!companion?.controllers?.length && playerControlled);
}

interface MortalActor {type?: string; hasPlayerOwner?: boolean; statuses?: Iterable<string> | null; system?: {dyingMode?: string;
  companion?: {controllers?: readonly string[]} | null; resources?: {health?: {value?: number | null}};
  deathSaves?: {successes?: number; failures?: number}; resourceCaps?: Record<string, number>}}

/** The Action giving a knocked-out creature its Unconscious (2024). */
export const KNOCKED_OUT = "action:knocked-out";
interface KnockOutEffect {id?: string; flags?: {wildpath?: {conditionEffect?: {originRef?: string}}}}
/** The effects by which a creature lies knocked out in 2024. */
export const knockOutEffects = <T,>(actor: {effects?: Iterable<T> | null}): T[] => [...(actor.effects ?? [])]
  .filter(effect => String((effect as KnockOutEffect).flags?.wildpath?.conditionEffect?.originRef ?? "").endsWith(KNOCKED_OUT));

/** Whether an attack left it knocked out: that effect in 2024, stable at 0 (`stableAtZero` too) in 2014. */
export const isKnockedOut = (actor: MortalActor & {effects?: Iterable<unknown> | null; flags?: {wildpath?: {stableSince?: {atZero?: boolean}}}}) =>
  (knockOutEffects(actor).length > 0) || ((actor.flags?.wildpath?.stableSince?.atZero === true) && (actor.system?.resources?.health?.value === 0));

/** makesDeathSaves, read from the creature itself. */
export const savesForDeath = (actor: MortalActor) => makesDeathSaves({type: actor.type, dyingMode: actor.system?.dyingMode,
  companion: actor.system?.companion ?? null, playerControlled: actor.hasPlayerOwner === true});

/** A creature's death saves as pips; null while it stands with none marked. */
export function deathSavesView(system: MortalActor["system"]) {
  const successes = Number(system?.deathSaves?.successes) || 0;
  const failures = Number(system?.deathSaves?.failures) || 0;
  const dying = (Number(system?.resources?.health?.value) || 0) <= 0;
  if ( !system?.deathSaves || (!dying && !successes && !failures) ) return null;
  const pips = (count: number) => [0, 1, 2].map(index => index < count);
  return {successes, failures, successPips: pips(successes), failurePips: pips(failures), stable: successes >= 3, dead: failures >= 3};
}

/**
 * Whether the creature lies dying and can be stabilized: at 0 Hit Points, making death saves, neither stable (three
 * successes) nor dead, and no `ResourceCap` of 0 on `stabilizing` (2014: out of breath).
 */
export function isDying(actor: MortalActor | null | undefined): boolean {
  const saves = actor?.system?.deathSaves;
  return !!actor && (actor.system?.resources?.health?.value === 0) && savesForDeath(actor) && !new Set(actor.statuses ?? []).has("dead")
    && (actor.system?.resourceCaps?.stabilizing !== 0) && ((Number(saves?.successes) || 0) < 3) && ((Number(saves?.failures) || 0) < 3);
}
