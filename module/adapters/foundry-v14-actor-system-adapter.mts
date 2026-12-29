import {clonePlainData} from "../helpers/multiplayer-authority.mjs";
import {actorProficiencyBonus} from "../helpers/combat-statistics.mjs";
import {slotTurnOf} from "../helpers/combat.mjs";

interface ActorSourceDocument {
  readonly uuid?: string;
  readonly system?: unknown;
  toObject(source: boolean): unknown;
}

/** Snapshot the supplied Actor, including synthetic deltas, without retaining runtime handles. */
export function foundryActorSystemSnapshot(actor: ActorSourceDocument): Record<string, unknown> {
  try {
    if ( typeof actor?.toObject !== "function" ) throw new TypeError("Actor.toObject(true) is required.");
    // V14's source serialization excludes DataModel prototypes and prepared runtime values.
    const source = actor.toObject(true);
    if ( typeof source !== "object" || source === null || !("system" in source)
      || typeof source.system !== "object" || source.system === null || Array.isArray(source.system) ) {
      throw new TypeError("Actor.toObject(true).system must be a plain system object.");
    }
    const snapshot = clonePlainData(source.system, "Foundry Actor system snapshot");
    projectEffectiveResources(snapshot, actor.system);
    // The effective proficiency bonus (its Modifiers included), which `prof` in an Action's formulas reads.
    if ( typeof (actor as {getStatistic?: unknown}).getStatistic === "function" ) {
      (snapshot as Record<string, unknown>).proficiencyBonus = actorProficiencyBonus(actor);
      // What it gains beside any Temporary Hit Points it is given (`temporaryHealth.received`), for its healing plans.
      const more = Number((actor as unknown as {getStatistic(domain: string, options: object): {totalModifier?: number}})
        .getStatistic("temporaryHealth.received", {auras: true})?.totalModifier) || 0;
      if ( more ) (snapshot as Record<string, unknown>).temporaryHealthReceived = more;
    }
    // In a form whose Hit Points are Temporary Hit Points (2014 Wild Shape): those Hit Points, which healing restores.
    const formHealth = Number((actor as {transformation?: {policy?: {formHealth?: number}} | null}).transformation?.policy?.formHealth);
    if ( formHealth > 0 ) (snapshot as Record<string, unknown>).formHealth = formHealth;
    // One spell slot per turn (a world setting): what this turn has spent, which every payment reads.
    const slotTurn = slotTurnOf(actor);
    if ( slotTurn ) (snapshot as Record<string, unknown>).slotTurn = slotTurn;
    return snapshot;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new TypeError(`Cannot snapshot Foundry Actor ${actor?.uuid ?? "(unknown)"} system: ${reason}`, {cause: error});
  }
}

/**
 * Only canonical resource outputs cross from prepared data (value, max, and a granted pool's transient `pays` and
 * `actions`: what else it pays, for which Actions); authored fields stay source-based.
 */
function projectEffectiveResources(snapshot: Record<string, unknown>, system: unknown): void {
  if ( snapshot.resources === undefined && snapshot.pools === undefined ) return;
  const prepared = requireRecord(system, "Actor.system");
  if ( snapshot.resources !== undefined ) {
    const resources = requireRecord(snapshot.resources, "source resources");
    const effective = requireRecord(prepared.resources, "prepared resources");
    for ( const [id, resource] of Object.entries(resources) ) {
      projectResource(resource, effective[id], `resources.${id}`);
    }
  }
  if ( snapshot.pools !== undefined ) {
    if ( !Array.isArray(snapshot.pools) || !Array.isArray(prepared.pools) ) {
      throw new TypeError("Source and prepared pools must be arrays.");
    }
    const effectivePools = new Map<string, Record<string, unknown>>();
    for ( const entry of prepared.pools ) {
      const pool = requireRecord(entry, "prepared pool");
      if ( typeof pool.id !== "string" || !pool.id || effectivePools.has(pool.id) ) {
        throw new TypeError("Prepared pool IDs must be non-empty, unique strings.");
      }
      effectivePools.set(pool.id, pool);
    }
    // Keep source ordering: durability and payment update paths address persisted pool indices.
    for ( const entry of snapshot.pools ) {
      const pool = requireRecord(entry, "source pool");
      if ( typeof pool.id !== "string" || !pool.id ) throw new TypeError("Source pool ID is required.");
      const effective = effectivePools.get(pool.id);
      projectResource(pool, effective, `pools.${pool.id}`);
      if ( Array.isArray(effective?.pays) ) {
        pool.pays = structuredClone(effective.pays);
        if ( effective.actions ) pool.actions = structuredClone(effective.actions);
      }
    }
  }
}

function projectResource(source: unknown, prepared: unknown, path: string): void {
  const resource = requireRecord(source, `source ${path}`);
  const effective = requireRecord(prepared, `prepared ${path}`);
  for ( const key of ["value", "max"] as const ) {
    // Absent fields stay absent; a present source field must not fall back to a stale value.
    if ( !(key in resource) && !(key in effective) ) continue;
    const value = effective[key];
    if ( typeof value !== "number" || !Number.isFinite(value) || value < 0 ) {
      throw new TypeError(`Prepared ${path}.${key} must be a finite non-negative number.`);
    }
    resource[key] = value;
  }
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if ( typeof value !== "object" || value === null || Array.isArray(value) ) {
    throw new TypeError(`${path} must be an object.`);
  }
  // Runtime DataModels are readable here, but only validated numeric outputs leave this adapter.
  return value as Record<string, unknown>;
}
