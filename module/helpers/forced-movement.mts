/**
 * Who an Action's `push` moves (G6, areas.md): one rule for the before-push reaction window (Dwarven Plate) and the
 * adapter that moves the Tokens, so nobody is asked about a push that would not move them; and which targets any part
 * gated by a save's outcome acts on (`outcomeTargets`).
 */

import {CREATURE_SIZE_ORDER} from "./grid-footprints.mjs";
import {completedTargetRefs} from "./target-actor-refs.mjs";
import {evaluateValueExpression} from "./value-expressions.mjs";

type Data = Record<string, unknown>;
/**
 * `choose`: its user picks where its one target lands ("space": any free field within `distance`; "line": one on the
 * straight line through its source, toward or away), `inRange`: a landing within the Action's range of its source too.
 * `thrown` (with "space"): the creature flies there, `distance` measured from its source, onto any field (one already
 * occupied puts it in the nearest free space beside, and the creatures there are targets too), whatever its roll;
 * `teleport` (with `thrown`): it is teleported there, onto a free field only. `seen`: a landing its source sees. `out` (no `distance`): the creature steps out of the Action's area to the nearest
 * free space beside it (stepOut). `from: "area"`: the way is measured from the centre of the Action's area (or of the
 * lasting area whose trigger runs it), not from its source. `half`: a creature that succeeds on its save moves too, half
 * as far. `from: "nearest"`: from the part of that area nearest the creature (a wall, a line). `random`: a direction rolled
 * for each creature, a d8 on squares and a d6 on hexes. `impact`: what stops it short hurts it (PushImpact). `success`: the
 * feet a creature that succeeds on its save moves; `failedBy`: those one that fails by `by` or more does (pushFeet).
 * `up`: the feet it is then lifted, from where one that can't fly falls.
 */
export interface PushSpec {distance?: number; distanceExpression?: unknown; toward?: boolean; maxSize?: string; on?: string;
  choose?: "space" | "line"; inRange?: boolean; thrown?: boolean; teleport?: boolean; seen?: boolean; out?: boolean; from?: "area" | "nearest" | "line";
  half?: boolean; success?: number; failedBy?: {by: number; distance: number}; up?: number; self?: boolean; random?: boolean; impact?: PushImpact}

/**
 * What a pushed creature takes when a wall or another creature stops it: `expression` of `damageType` for each `per` feet
 * of the push left (once, without `per`). `struck`: the creature in the way takes it too; with `struck.save`, unless it
 * succeeds on that save. `effects`: what those hurt so also get, as an Action's.
 */
export interface PushImpact {expression?: unknown; damageType?: string; effects?: Data[]; per?: number; struck?: true | {save: {ability: string; dc: unknown}}}

/**
 * The feet a push moves its creature: its `distanceExpression` (a ValueExpression) worked out for its user when it has
 * one it can read ("5 feet plus five times your spellcasting ability modifier", a summon's with its summoner's written in),
 * never below 0; else its `distance`.
 */
export function pushDistance(push: PushSpec | null | undefined, context: Data = {}): number {
  if ( push?.distanceExpression != null ) {
    const worked = evaluateValueExpression(push.distanceExpression, context) as {ok: boolean; value: number};
    if ( worked.ok ) return Math.max(Number(worked.value) || 0, 0);
  }
  return Number(push?.distance) || 0;
}

/** The feet a push of `feet` (pushDistance) moves `tokenId`, by how its save went: `success`, `half` or `failedBy`, else all. */
export function pushFeet(push: PushSpec, feet: number, state: Data, tokenId: string | null | undefined): number {
  if ( (push.success == null) && !push.half && !push.failedBy ) return feet;
  const results = (state.results ?? {}) as {saveResolution?: {results?: Array<{ok?: boolean; code?: string; success?: boolean; margin?: number | null; target?: Data}>}};
  const entry = (results.saveResolution?.results ?? []).find(each => each.ok && (each.code !== "TARGET_SKIPPED") && (each.target?.tokenId === tokenId));
  if ( entry?.success ) return push.success ?? (push.half ? feet / 2 : feet);
  return (entry && push.failedBy && ((entry.margin ?? 0) <= -push.failedBy.by)) ? push.failedBy.distance : feet;
}

/**
 * Whether a creature of `size` (its TokenGridFootprint's size name) is small enough for `maxSize` ("a Large or smaller
 * creature"). An unknown size is.
 */
export function pushable(size: string | null | undefined, maxSize?: string | null): boolean {
  if ( !maxSize ) return true;
  const order = CREATURE_SIZE_ORDER as readonly string[];
  const rank = order.indexOf(String(size ?? ""));
  const limit = order.indexOf(maxSize);
  return (rank < 0) || (limit < 0) || (rank <= limit);
}

/**
 * The completed targets a part gated by a save's outcome acts on (a push's, `ends.on`'s): with `on` ("failure" or
 * "success") and a save, those whose save rolled with that outcome; otherwise every completed target. A target the save
 * skipped (Unaffected, excluded: TARGET_SKIPPED, written ok with success false) rolled nothing, so it is neither.
 */
export function outcomeTargets(state: Data, definition: {save?: unknown}, on?: string | null) {
  if ( !on || !definition.save ) return completedTargetRefs(state) as Data[];
  const results = (state.results ?? {}) as {saveResolution?: {results?: Array<{ok?: boolean; code?: string; success?: boolean; target?: Data}>}};
  return (results.saveResolution?.results ?? [])
    .filter(entry => entry.ok && (entry.code !== "TARGET_SKIPPED") && (entry.success === (on === "success")))
    .map(entry => entry.target as Data);
}

/**
 * The targets whose concentration an Action's `ends.concentration` breaks (with `ends.on`, only those whose save had that
 * outcome): one rule for the runtime that ends what they sustain and a lasting area that answers no more after it.
 */
export function brokenConcentrationTargets(state: Data) {
  const definition = state.actionDefinition as {save?: unknown; ends?: {concentration?: unknown; on?: string}} | undefined;
  return (definition?.ends?.concentration === true) ? outcomeTargets(state, definition, definition.ends.on) : [];
}

/**
 * Who a part an Action's roll gates acts on (a push, a fall): its failed saves (its successes, `on: "success"`), else
 * its hits, else (no roll at all: a Roper's Reel) its targets. A save only those hit make (`save.onHit`) gates only a part
 * that says `on`: any other is the hit's own (the Push mastery's beside it).
 */
export function rolledTargets(state: Data, definition: {save?: unknown; attack?: unknown}, on?: string | null) {
  const results = (state.results ?? {}) as {attackResolution?: {hits?: Array<{target?: Data}>}; checkResolution?: {success?: boolean}};
  if ( definition.save && (on || !((definition.save as {onHit?: boolean}).onHit && definition.attack)) ) return outcomeTargets(state, definition, on ?? "failure");
  if ( definition.attack ) return (results.attackResolution?.hits ?? []).map(entry => entry.target);
  // A failed check (a lost contest) moves nobody.
  if ( (results.checkResolution?.success === false) ) return [];
  return completedTargetRefs(state) as Data[];
}

/** Who an Action pushes (rolledTargets with `push.on`; with `half` or `success`, those that saved too); a throw without `on`, its one target whatever it rolled (Q42). */
export function pushedTargets(state: Data, definition: {save?: unknown; attack?: unknown; push?: PushSpec}) {
  if ( definition.push?.thrown && !definition.push.on ) return (completedTargetRefs(state) as Data[]).slice(0, 1);
  const pushed = rolledTargets(state, definition, definition.push?.on);
  return ((definition.push?.half || (definition.push?.success != null)) && definition.save) ? [...pushed, ...outcomeTargets(state, definition, "success")] : pushed;
}
