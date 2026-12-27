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
  deathSaves?: {successes?: number; failures?: number}}}

/** makesDeathSaves, read from the creature itself. */
export const savesForDeath = (actor: MortalActor) => makesDeathSaves({type: actor.type, dyingMode: actor.system?.dyingMode,
  companion: actor.system?.companion ?? null, playerControlled: actor.hasPlayerOwner === true});

/** Whether the creature lies dying: at 0 Hit Points, making death saves, neither stable (three successes) nor dead. */
export function isDying(actor: MortalActor | null | undefined): boolean {
  const saves = actor?.system?.deathSaves;
  return !!actor && (actor.system?.resources?.health?.value === 0) && savesForDeath(actor) && !new Set(actor.statuses ?? []).has("dead")
    && ((Number(saves?.successes) || 0) < 3) && ((Number(saves?.failures) || 0) < 3);
}
