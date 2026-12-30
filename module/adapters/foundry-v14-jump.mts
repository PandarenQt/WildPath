/**
 * How far a creature jumps in one move of Foundry's `jump` action (movement-paths.md, "Jumping"). A long jump goes as many
 * feet as its Might score after 10 feet on foot in the same turn right before it, half as many without. Rules change that
 * through a statistic, by Modifiers on its domains:
 * - `jump.distance`: feet more; `jump.multiplier`: a factor (2: doubled);
 * - `jump.agility` above 0: its Agility score when that is higher; `jump.standing` above 0: no run-up needed;
 * - `jump.leap`: once a turn, one jump of up to that many feet spends no more than 10 feet of movement (the 2024 Jump).
 * The run-up and an earlier leap are read from the Token's `movementHistory`, which Foundry clears as its turn starts.
 * In the air it pays no Difficult Terrain and touches nothing that lies on the ground (`overGround`, areaCovers).
 * shortcut: a high jump is not judged, nor a landing in Difficult Terrain by a drag (the Jump action asks its check).
 */

const RUN_UP = 10;
/** The movement a leap (`jump.leap`) spends at most, in feet. */
const LEAP_COST = 10;

interface Statistic {applied?: Array<{domains?: Iterable<string>; value?: unknown}>}
interface Jumper {
  statuses?: {has(status: string): boolean};
  system?: {abilities?: Readonly<Record<string, {value?: unknown} | undefined>>};
  getStatistic?(domains: readonly string[]): Statistic;
}
interface Place {readonly x: number; readonly y: number}
export interface JumpWaypoint extends Place {readonly action?: string | null; readonly movementId?: string | null}
interface JumpToken {
  actor?: Jumper | null;
  movementHistory?: readonly JumpWaypoint[];
  parent?: {grid?: {distance?: number; measurePath?(points: Place[]): {distance: number; spaces?: number}}} | null;
}
interface Jump {feet: number; run: number; mine: boolean;
  /** Of it, what this move makes: its feet, its grid spaces and how many spaces into the move it starts. */
  own: number; spaces: number; start: number}
export interface JumpCheck {
  /** The first jump of this move that goes too far, and how far it may go. */
  readonly tooFar: {readonly feet: number; readonly limit: number} | null;
  /** Whether the move's step `index` is one a leap makes free. */
  free(index: number): boolean;
  /** The feet leaps save this move. */
  readonly saved: number;
  /** This turn's leap was an earlier move's. */
  readonly leapt: boolean;
  /** Whether the move's step `index` is part of a jump. */
  jumping(index: number): boolean;
}

/** Whether `actor` can jump: it has a Might score and is not Prone (then it crawls). */
export const canJump = (actor: Jumper | null | undefined) => !actor?.statuses?.has("prone") && (jumpDistance(actor) !== null);

/** Whether a move through `waypoints` is in the air once `passed` of them are behind it: its jump goes on. */
export const overGround = (waypoints: readonly {readonly action?: string | null}[], passed: number) =>
  (waypoints[passed - 1]?.action === "jump") && (waypoints[passed]?.action === "jump");

/** Baldur's Gate 3's jump (the `bonusActionJump` world setting): 4.5 m, and 1 m more for every 2 points of Might above 10, in feet. */
export function bonusJumpDistance(actor: Jumper | null | undefined) {
  const might = Number(actor?.system?.abilities?.might?.value);
  return Number.isFinite(might) ? Math.floor((4.5 + Math.max(Math.floor((might - 10) / 2), 0)) * 10 / 3) : null;
}

/** How far `actor` jumps, or null for one without a Might score. */
export function jumpDistance(actor: Jumper | null | undefined) {
  const values = (domain: string) => (actor?.getStatistic?.([domain])?.applied ?? [])
    .filter(({domains}) => [...(domains ?? [])].includes(domain)).map(({value}) => Number(value) || 0);
  const total = (domain: string) => values(domain).reduce((sum, value) => sum + value, 0);
  const score = (ability: string) => Number(actor?.system?.abilities?.[ability]?.value);
  const might = score("might");
  if ( !Number.isFinite(might) ) return null;
  const base = (total("jump.agility") > 0) ? Math.max(might, score("agility") || 0) : might;
  const running = Math.max((base + total("jump.distance")) * values("jump.multiplier").reduce((product, value) => product * value, 1), 0);
  return {running, standing: (total("jump.standing") > 0) ? running : running / 2, leap: Math.max(0, ...values("jump.leap"))};
}

/**
 * What `token`'s move from `origin` through `waypoints` makes of its jumps; null for a move with none, or a Prone creature's
 * (it crawls). `chain`: the ids of the moves this one goes on from (Foundry splits a drag at its waypoints), so a jump cut
 * in two by one is still one jump. `leap`: a leap of so many feet it would be given first (the Jump action, before it is paid for).
 */
export function jumpCheck(token: JumpToken, {origin, waypoints, chain=[], leap: granted=0}: {origin: Place; waypoints: readonly JumpWaypoint[];
  chain?: readonly string[] | null; leap?: number}): JumpCheck | null {
  const grid = token.parent?.grid;
  if ( !waypoints.some(({action}) => action === "jump") || !canJump(token.actor) || !grid?.measurePath ) return null;
  const own = jumpDistance(token.actor)!;
  const reach = {...own, leap: Math.max(own.leap, granted)};
  const history = token.movementHistory ?? [];
  const last = history.at(-1);
  // A Token moved without a record (the GM's undo, a teleport) has no run-up.
  const recorded = (last && (last.x === origin.x) && (last.y === origin.y)) ? history : [];
  const steps = [...recorded.slice(1).map((to, index) => ({from: recorded[index]!, to, mine: false, move: to.movementId ?? ""})),
    ...waypoints.map((to, index) => ({from: waypoints[index - 1] ?? origin, to, mine: true, move: ""}))]
    .map(step => (chain?.includes(step.move) ? {...step, move: ""} : step));
  const jumps: Jump[] = [];
  let [run, start, current, move]: [number, number, Jump | null, string] = [0, 0, null, ""];
  for ( const step of steps ) {
    const {distance, spaces=Math.round(distance / (grid.distance || 5))} = grid.measurePath([step.from, step.to]);
    if ( step.to.action === "jump" ) {
      if ( !current || (move !== step.move) ) {
        current = {feet: 0, run, mine: false, own: 0, spaces: 0, start};
        jumps.push(current);
        run = 0;
      }
      current.feet += distance;
      current.mine ||= step.mine;
      if ( step.mine ) {
        current.own += distance;
        current.spaces += spaces;
      }
    } else {
      current = null;
      run = ((step.to.action ?? "walk") === "walk") ? run + distance : 0;
    }
    if ( step.mine ) start += spaces;
    move = step.move;
  }
  const limitOf = ({run: runUp}: Jump) => (runUp >= RUN_UP) ? reach.running : reach.standing;
  // One jump a turn is the leap: the first that needed or gained by it. shortcut: a longer one made before the leap was
  // gained this turn counts as it.
  const leap = reach.leap ? jumps.find(jump => (jump.feet > Math.min(LEAP_COST, limitOf(jump))) && (jump.feet <= reach.leap)) ?? null : null;
  const far = jumps.find(jump => jump.mine && (jump !== leap) && (jump.feet > limitOf(jump) + 1e-6));
  // Of the feet it costs, those an earlier part of the same jump did not pay.
  const paid = leap?.mine ? Math.max(LEAP_COST - (leap.feet - leap.own), 0) : 0;
  const freeFrom = leap?.mine ? leap.start + Math.ceil(paid / (grid.distance || 5)) : Infinity;
  const end = leap ? leap.start + leap.spaces : 0;
  return {leapt: Boolean(leap && !leap.mine), tooFar: far ? {feet: far.feet, limit: limitOf(far)} : null,
    jumping: index => jumps.some(({mine, start: from, spaces}) => mine && (index >= from) && (index < from + spaces)),
    free: index => (index >= freeFrom) && (index < end),
    saved: leap?.mine ? Math.max(leap.own - paid, 0) : 0};
}
