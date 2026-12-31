/**
 * Movement modes under the 2024 rules (maintainer decision, 2026-10-14). A creature has a walking Speed and may
 * be granted others (`GrantMovement`). One move is spent across them: whenever it switches mode, what it has
 * already moved this turn is subtracted from the new Speed, so what remains in a mode is that Speed minus the
 * movement spent. Swimming and climbing without their Speed use the walking Speed at double cost, crawling always
 * costs double, and flying or burrowing needs its Speed. Foundry's own actions name the modes.
 */

export const MOVEMENT_MODE_CODES = Object.freeze({NOT_SUPPORTED: "MOVEMENT_MODE_NOT_SUPPORTED", PRONE: "MOVEMENT_PRONE"});

interface ModeRule {readonly speed: string; readonly fallback?: string}
const MODE_RULES: Readonly<Record<string, ModeRule>> = Object.freeze({
  walk: {speed: "walk"},
  jump: {speed: "walk"},
  crawl: {speed: "walk"},
  swim: {speed: "swim", fallback: "walk"},
  climb: {speed: "climb", fallback: "walk"},
  fly: {speed: "fly"},
  burrow: {speed: "burrow"}
});

interface Mover {statuses?: {has(status: string): boolean}; system?: {speeds?: Readonly<Record<string, number>>;
  resourceCaps?: Readonly<Record<string, number>>}}

/**
 * The mode a willing move is made in: a Prone creature can only crawl (2024), so it crawls where it would walk, jump, swim or
 * climb. It keeps flying and burrowing, which no crawl stands in for: in an encounter the authority refuses those.
 */
export function willingMode(mode: string, actor: Mover | null | undefined) {
  return (actor?.statuses?.has("prone") && !["fly", "burrow"].includes(mode)) ? "crawl" : mode;
}

/** Whether `mode` needs a Speed that `actor` does not have (any more): its Fly spell ended, its flying form is over. */
export function lacksModeSpeed(mode: string | null | undefined, actor: Mover | null | undefined) {
  const speeds = actor?.system?.speeds;
  return Boolean(mode && speeds) && !movementAllowance(mode!, speeds!).ok;
}

/** What each foot of `actor`'s willing move in `mode` costs, before terrain, which adds to it (2024: 1 extra foot each). */
export function willingCostMultiplier(mode: string, actor: Mover | null | undefined) {
  const allowance = movementAllowance(willingMode(mode, actor), actor?.system?.speeds ?? {}, actor?.system?.resourceCaps);
  return allowance.ok ? allowance.costMultiplier : 1;
}

/** Feet of one willing move that spend none of `actor`'s Speed (`movement.free`; a wildcard `all` bonus is none). */
export function freeMovementFeet(actor: {getStatistic?(domain: string): {applied?: readonly {domains?: readonly string[]; value?: unknown}[]} | null} | null | undefined): number {
  return Math.max((actor?.getStatistic?.("movement.free")?.applied ?? []).filter(({domains}) => [...(domains ?? [])].includes("movement.free"))
    .reduce((sum, {value}) => sum + (Number(value) || 0), 0), 0);
}

/** A creature's Speeds: its walking Speed, and the fastest grant for each mode (a walk grant can raise walking). */
export function movementSpeeds(walk: number, grants: readonly {mode?: string; distance?: number}[] = []): Record<string, number> {
  const speeds: Record<string, number> = {walk: Math.max(Number(walk) || 0, 0)};
  for ( const {mode="walk", distance=0} of grants ) speeds[mode] = Math.max(speeds[mode] ?? 0, Number(distance) || 0);
  return speeds;
}

/**
 * A Speed after its bonuses and factors, held to its floors (`speed.minimum`: "never below 10 feet"): the highest counts. A
 * floor only stops a reduction, so it never raises a Speed above the `own` one it was before them.
 */
export function flooredSpeed(speed: number, own: number, floors: readonly number[] = []) {
  return floors.length ? Math.max(speed, Math.min(own, Math.max(...floors))) : speed;
}

/**
 * What moving in `mode` allows: the Speed that applies and what each foot costs. A mode WildPath does not know
 * (a teleport, a custom action) moves at walking Speed. `caps` (`ResourceCap`): each crawled foot costs at most
 * `crawling` feet extra.
 */
export function movementAllowance(mode: string, speeds: Readonly<Record<string, number>>, caps: Readonly<Record<string, number>> = {}):
  {ok: true; speed: number; costMultiplier: number} | {ok: false; code: string; reason: string} {
  const rule = MODE_RULES[mode] ?? MODE_RULES.walk!;
  const own = speeds[rule.speed] ?? 0;
  const costMultiplier = (mode === "crawl") ? 1 + Math.min(1, caps.crawling ?? 1) : 1;
  if ( own > 0 ) return {ok: true, speed: own, costMultiplier};
  if ( rule.fallback ) return {ok: true, speed: speeds[rule.fallback] ?? 0, costMultiplier: 2};
  if ( rule.speed === "walk" ) return {ok: true, speed: 0, costMultiplier};
  return {ok: false, code: MOVEMENT_MODE_CODES.NOT_SUPPORTED, reason: `This creature has no ${rule.speed} Speed.`};
}

/**
 * What a creature's movement counter shows for moving in `mode`: that mode's Speed and what this turn left of it. Null where
 * the walking counter stands: at walking Speed, without prepared Speeds, or in a mode the creature has no Speed for.
 */
export function movementCounter(mode: string | null | undefined, actor: (Mover & {system?: {resources?: {movement?: {spent?: number}}}}) | null | undefined) {
  const {speeds, resources} = actor?.system ?? {};
  const spent = resources?.movement?.spent;
  if ( !speeds || !Number.isFinite(spent) ) return null;
  const willing = willingMode(mode ?? "walk", actor);
  const allowance = movementAllowance(willing, speeds);
  return (allowance.ok && (allowance.speed !== speeds["walk"])) ? {current: remainingMovement(willing, speeds, spent!), maximum: allowance.speed} : null;
}

/** Movement left in `mode` after `spent` this turn (in the units Speeds use), or 0 when the mode is not allowed. */
export function remainingMovement(mode: string, speeds: Readonly<Record<string, number>>, spent: number) {
  const allowance = movementAllowance(mode, speeds);
  return allowance.ok ? Math.max(allowance.speed - (Number(spent) || 0), 0) : 0;
}
