/**
 * Locks on placed objects (a door, a chest: applications/place-object.mjs): `flags.wildpath.lock` on the object's Actor,
 * `{pickDC?, forceDC?, key?, seal?, open?, doorway?}`. A creature within 5 feet has the common Actions that can open it (`picklock`,
 * `forcelock`, `openlock`: common-actions.mts); once one succeeds, the active GM marks it open and opens each drawn door
 * whose middle lies in the object's space.
 * - `pickDC` and `forceDC`: the DC of an Agility check with thieves' tools, and of a Might (Athletics) check; without one it
 *   can't be opened that way.
 * - `key`: the name of the item that opens it, carried by the creature.
 * - `seal: {bonus?}`: magic on it. While it holds, both DCs are `bonus` higher, or without a bonus nothing opens it, and no
 *   key does. An effect on the object with `metadata.silencesSeal: true` silences it for as long as the effect lasts.
 * A lock with no DC and no key was held by its seal alone: silenced, it opens freely.
 * Breaking the object stays its AC and Hit Points.
 */
import {commonActionId} from "../helpers/common-actions.mjs";
import {tokenDistance} from "./foundry-v14-auras.mjs";
import {deadCreature} from "./foundry-v14-creature-tokens.mjs";
import {hiddenSpeaker} from "../helpers/entity-refs.mjs";

type Data = Record<string, unknown>;
export interface Lock {pickDC?: number; forceDC?: number; key?: string; seal?: {bonus?: number} | null; open?: boolean; doorway?: boolean}
interface LockActor {statuses?: Iterable<string>; flags?: {wildpath?: {lock?: Lock}}; items?: Iterable<{name?: string}>;
  effects?: Iterable<{disabled?: boolean; flags?: {wildpath?: {conditionEffect?: {metadata?: Data}}}}>; update?(data: Data): Promise<unknown>}
interface LockScene {id?: string; tokens?: Iterable<LockToken> & {get?(id: string): LockToken | undefined}; walls?: Iterable<DrawnWall>;
  updateEmbeddedDocuments?(type: "Wall", updates: Data[]): Promise<unknown>}
interface DrawnWall {id: string; c: number[]; door?: number; ds?: number; levels?: Iterable<string> | null}
interface LockToken {id: string; name?: string; x: number; y: number; hidden?: boolean; level?: string | null; parent?: LockScene | null; actor?: LockActor | null;
  getCenterPoint(data: {x: number; y: number}): {x: number; y: number}}
/** What a creature can do about the lock beside it: the DCs as they stand, null when that way is shut, and whether it opens without a check. */
export interface LockBeside {token: LockToken; pickDC: number | null; forceDC: number | null; opens: boolean}

/** V14's CONST.WALL_DOOR_STATES.OPEN. */
const OPEN = 1;
/** Each lock Action's way in. */
const WAYS = {picklock: "pickDC", forcelock: "forceDC", openlock: "opens"} as const;
/** Whether an Action's uuid names one of them. */
export const isLockAction = (uuid: unknown) => Object.hasOwn(WAYS, commonActionId(uuid) ?? "");

/** Whether `actor` has a lock that nobody has opened yet. */
export const isLocked = (actor: {flags?: {wildpath?: {lock?: Lock}}} | null | undefined): boolean =>
  Boolean(actor?.flags?.wildpath?.lock) && !actor!.flags!.wildpath!.lock!.open;

const nameOf = (name: unknown) => String(name ?? "").trim().toLowerCase();

function waysIn(lock: Lock, object: LockActor, opener: LockActor | null | undefined): Omit<LockBeside, "token"> {
  const silenced = [...(object.effects ?? [])].some(effect => !effect.disabled && (effect.flags?.wildpath?.conditionEffect?.metadata?.silencesSeal === true));
  const sealed = Boolean(lock.seal) && !silenced;
  const bonus = sealed ? lock.seal!.bonus ?? null : 0;
  const dc = (value: number | undefined) => ((Number.isFinite(value) && (bonus !== null)) ? value! + bonus : null);
  const key = nameOf(lock.key);
  return {pickDC: dc(lock.pickDC), forceDC: dc(lock.forceDC), opens: !sealed && (key ? [...(opener?.items ?? [])].some(item => nameOf(item.name) === key)
    : ![lock.pickDC, lock.forceDC].some(Number.isFinite))};
}

/**
 * The nearest locked object in `token`'s sight of the map within 5 feet of it, one the GM hides aside; null without one.
 * shortcut: of two as near, the first placed; upgrade when an Action on itself can name an object.
 */
export function lockBeside(token: LockToken | null | undefined): LockBeside | null {
  const near = [...(token?.parent?.tokens ?? [])].flatMap(other => {
    const lock = other.actor?.flags?.wildpath?.lock;
    if ( !lock || lock.open || (other === token) || other.hidden || deadCreature(other.actor) ) return [];
    const feet = tokenDistance(token as never, other as never) ?? Infinity;
    return (feet <= 5) ? [{feet, found: {token: other, ...waysIn(lock, other.actor!, token!.actor)}}] : [];
  });
  return near.sort((a, b) => a.feet - b.feet)[0]?.found ?? null;
}

/** The drawn doors still shut whose middle lies in `token`'s space, its edges included, on its Level. */
function doorsAt(token: LockToken) {
  const half = token.getCenterPoint({x: 0, y: 0});
  const within = (middle: number, start: number, size: number) => (middle >= start - 1) && (middle <= start + size + 1);
  return [...(token.parent?.walls ?? [])].filter(({c, door, ds, levels}) => {
    const on = [...(levels ?? [])];
    return Number(door) && (Number(ds) !== OPEN) && (!token.level || !on.length || on.includes(token.level))
      && within((c[0]! + c[2]!) / 2, token.x, half.x * 2) && within((c[1]! + c[3]!) / 2, token.y, half.y * 2);
  });
}

/**
 * Once a lock Action completes, on the active GM: the lock beside its creature, judged again as it stands now, is opened.
 * Returns the object's Token, or null when nothing opened.
 */
export async function openLock({options, state}: {options?: {action?: {uuid?: string}} | null; state?: Data | null},
  {game=(globalThis as unknown as {game: LockGame}).game}: {game?: LockGame} = {}) {
  const uuid = options?.action?.uuid;
  if ( !isLockAction(uuid) || !game?.user?.id || (game.users?.activeGM?.id !== game.user.id) ) return null;
  const way = WAYS[commonActionId(uuid) as keyof typeof WAYS];
  const results = state?.results as {checkResolution?: {success?: boolean}} | undefined;
  if ( (way !== "opens") && (results?.checkResolution?.success !== true) ) return null;
  const source = state?.source as {tokenId?: string; sceneId?: string} | undefined;
  const scenes = [...(game.scenes?.values() ?? [])];
  // On its own Scene first: a duplicated Scene's Tokens have the same ids.
  const opener = scenes.sort((a, b) => Number(b.id === source?.sceneId) - Number(a.id === source?.sceneId)).map(scene => scene.tokens?.get?.(String(source?.tokenId))).find(Boolean);
  const lock = lockBeside(opener);
  if ( !lock || (lock[way] === null) || (lock[way] === false) ) return null;
  const {token} = lock;
  const doors = doorsAt(token);
  // One that stood in the doorway it opened is no longer in the way there (foundry-v14-occupancy).
  await token.actor!.update?.({"flags.wildpath.lock.open": true, ...(doors.length ? {"flags.wildpath.lock.doorway": true} : {})});
  if ( doors.length ) await token.parent!.updateEmbeddedDocuments?.("Wall", doors.map(({id}) => ({_id: id, ds: OPEN})));
  const {ChatMessage, foundry} = globalThis as unknown as {ChatMessage?: {create(data: Data): Promise<unknown>; getSpeaker(data: Data): unknown};
    foundry: {utils: {escapeHTML(text: string): string}}};
  // A creature the GM hides is named to nobody.
  const hidden = hiddenSpeaker(opener, game.i18n?.localize("WILDPATH.REACTIONS.Event.Someone") ?? "");
  await ChatMessage?.create({speaker: hidden ?? ChatMessage.getSpeaker({token: opener}),
    content: `<p>${foundry.utils.escapeHTML(game.i18n?.format("WILDPATH.LOCK.Opened", {name: hidden?.alias ?? opener!.name ?? "", lock: token.name ?? ""}) ?? "")}</p>`});
  return token;
}
interface LockGame {user?: {id?: string}; users?: {activeGM?: {id?: string} | null}; scenes?: {values(): Iterable<LockScene>};
  i18n?: {localize(key: string): string; format(key: string, data: Record<string, string>): string}}
