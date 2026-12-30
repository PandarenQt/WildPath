import {signed, withRest, type Part} from "./breakdowns.mjs";
import {combineRollModes, countedRollTotal} from "./rolls.mjs";

/**
 * What a card tells of one roll below its total: what it was (Advantage, a natural 20, a reroll and what it was before), and
 * where the number came from, closed at first. Worked out from the roll's own request and result, so it never adds anything
 * up a second time; the parts are the sheet's (breakdowns.mts).
 */

/** Why a d20 has Advantage or Disadvantage; `mode` "normal" for what cancelled it. */
export interface RollReason {readonly mode: string; readonly name: string}
/**
 * Where a d20's number comes from, as its request carries it (`metadata.breakdown`; adapters/foundry-v14-roll-breakdown.mts).
 * `open`: a player's creature rolls, so the table's card may show it; anyone else's stays on the cards only GMs read.
 */
export interface RollRecord {readonly parts: readonly Part[]; readonly reasons: readonly RollReason[]; readonly open?: true}

interface Die {faces?: number | null; purpose?: string | null; modifiers?: readonly string[];
  results?: readonly {result?: number | null; rerolled?: boolean; active?: boolean; discarded?: boolean}[]}
/** What a rolled part of the damage or healing came to for one creature (`damageResolution`'s and `healingResolution`'s). */
interface Dealt {metadata?: {empowered?: number | null; rerolledFaces?: readonly number[] | null;
  saveOutcomeDamagePolicy?: {success?: boolean; multiplier?: number; adjustedAmount?: number | null} | null}}
interface Request {type?: string; rollMode?: string | null; definition?: {modifierTotal?: number | null}; expected?: {naturalMinimum?: number | null};
  metadata?: {d20?: boolean; rollKind?: string; breakdown?: (RollRecord & {changed?: readonly RollReason[]}) | null}}
interface Result {total?: number | null; totalMinimum?: number | null; natural?: number | null; dice?: readonly Die[]}

interface DieShown {readonly rolled: number; readonly counts?: number; readonly out?: true}
export interface RollDetails {
  /** Its net Advantage or Disadvantage; none when it rolled normally. */
  readonly mode?: string;
  /** The d20 showed a natural 1 or 20 that counts as such. */
  readonly natural?: 1 | 20;
  /** The total it took the place of, and by what (a name or lang key; none where its label names it). */
  readonly was?: {readonly total: number; readonly by?: string};
  /** The total it counted at once a reaction took something off it (Cutting Words). */
  readonly lowered?: number;
  /** The d20 as it counted, with the one its Advantage or Disadvantage left out. */
  readonly d20?: {readonly natural: number; readonly counted?: number; readonly dropped?: number};
  /** Damage or healing dice: each as `rolled`, what it `counts` as when that is another number, or left `out`. */
  readonly dice?: readonly DieShown[];
  /** Some of those dice were rolled again: the new roll is told here. */
  readonly again?: true;
  /** Its dice were not rolled: each counts at its highest. */
  readonly highest?: true;
  /** What of it a creature that saved takes, where that is half. */
  readonly half?: number;
  /** The bonus' parts, a bonus die's with what it `rolled`. */
  readonly parts?: readonly (Part & {readonly rolled?: number})[];
  readonly reasons?: readonly RollReason[];
  readonly total?: number;
  /** The least its total counts as, when that raised it. */
  readonly floor?: number;
  readonly toHit?: true;
  /** Whether everyone who reads the roll may read these too. */
  readonly open?: true;
}
export interface RollWords {localize(key: string): string; format(key: string, data: Record<string, string>): string; escape(text: string): string}

/** A d20 request's bonus and roll-mode reasons as it is rolled: the parts add up to its modifier, the reasons to its mode. */
export function requestBreakdown(request: Request | null | undefined): {parts: Part[]; reasons: RollReason[]; open?: true} | null {
  const record = request?.metadata?.breakdown;
  if ( !record ) return null;
  const mode = request.rollMode ?? "normal";
  const known = [...record.reasons];
  // Not every source counts on every roll of it (one ray uses up an effect), and a reroll may have a mode of its own.
  const explained = (combineRollModes(known.map(reason => reason.mode) as never) === mode) ? known : known.filter(reason => reason.mode === mode);
  const reasons = record.changed ? [...known, ...record.changed]
    : (explained.length || (mode === "normal")) ? explained : [{mode, name: "WILDPATH.REASONS.Other"}];
  return {parts: withRest([...record.parts], request.definition?.modifierTotal ?? null), reasons, ...(record.open ? {open: true} : {})};
}

const naturalMark = (natural: number, floor = 0): Pick<RollDetails, "natural"> => ((natural === 20) || ((natural === 1) && (floor <= 1)) ? {natural} : {});

/** What anyone who sees the roll sees of it anyway: its dice show its mode, its 1 or 20 and what it took the place of. */
export function plainDetails({d20: _d20, parts, reasons: _reasons, floor: _floor, toHit: _toHit, open: _open, total, dice, again, ...marks}: RollDetails): RollDetails | null {
  const changed = dice?.some(die => (die.counts !== undefined) || die.out);
  const plain = {...marks, ...(changed ? {dice} : {}), ...(again ? {again} : {}), ...((changed && (total !== undefined)) ? {total} : {})};
  return Object.keys(plain).length ? plain : null;
}

/** `details` once something set its d20 to `natural` (Portent, Stroke of Luck), for a new `total`. */
export function replacedDetails(details: RollDetails | null | undefined, natural: number, total: number): RollDetails {
  const {mode: _mode, natural: _natural, was: _was, d20, floor: _floor, ...rest} = details ?? {};
  return {...rest, ...naturalMark(natural), ...(d20 ? {d20: {natural}, total} : {})};
}

/** `details` of a d20 a reaction took `by` off after it was rolled, for the `total` left. */
export function loweredDetails(details: RollDetails | null | undefined, by: number, total: number): RollDetails {
  return {...details, lowered: total, ...(details?.parts ? {parts: [...details.parts, {name: "WILDPATH.CHAT.Breakdown.TakenOff", value: signed(-by)}], total} : {})};
}

/** What a card may tell of a rolled `request`; null without a d20. */
export function rollDetails(request: Request | null | undefined, result: Result | null | undefined): RollDetails | null {
  if ( !request?.metadata?.d20 || !Number.isFinite(result?.natural) ) return null;
  const natural = result!.natural!;
  const floor = Number(request.expected?.naturalMinimum) || 0;
  const marks: RollDetails = {...((request.rollMode && (request.rollMode !== "normal")) ? {mode: request.rollMode} : {}), ...naturalMark(natural, floor)};
  const known = requestBreakdown(request);
  if ( !known ) return plainDetails(marks);
  const [first, ...bonus] = result!.dice ?? [];
  const faces = (first?.results ?? []).filter(entry => !entry.rerolled).map(entry => entry.result ?? 0);
  const dropped = (faces.length === 2) ? faces[1 - Math.max(0, faces.indexOf(natural))] : undefined;
  // A bonus die's own roll, found by its size; typed dice have only a total.
  const parts = known.parts.map(part => {
    const [, number, size] = /^[+-](\d+)d(\d+)$/u.exec(part.value) ?? [];
    const at = number ? bonus.findIndex(die => (die.faces === Number(size)) && (die.results?.length === Number(number))) : -1;
    return (at < 0) ? part : {...part, rolled: bonus.splice(at, 1)[0]!.results!.reduce((sum, entry) => sum + (entry.result ?? 0), 0)};
  });
  const total = countedRollTotal(result) as number | null;
  return {...marks, d20: {natural, ...((floor > natural) ? {counted: floor} : {}), ...((dropped === undefined) ? {} : {dropped})}, parts, reasons: known.reasons,
    ...((total === null) ? {} : {total}), ...(((total ?? 0) > (result!.total ?? 0)) ? {floor: total!} : {}),
    ...((request.metadata.rollKind === "attack") ? {toHit: true as const} : {}), ...(known.open ? {open: true as const} : {})};
}

/** The total a sheet roll's card counted at, for the reroll that takes its place; null for a whispered one, whose reroll may be public. */
export function replacedTotalOf(message: {whisper?: readonly unknown[]; rolls?: readonly {total?: number}[]; flags?: {wildpath?: {rollDetails?: RollDetails}}} | null | undefined): number | null {
  return message?.whisper?.length ? null : message?.flags?.wildpath?.rollDetails?.total ?? message?.rolls?.[0]?.total ?? null;
}

/**
 * What a card may tell of a rolled damage or healing `request`: its dice as they counted (at least a minimum, rolled again,
 * the lower of two rolls left out, at their highest) and where its modifier came from. `dealt`: what it came to for each
 * creature. What Resistance or Immunity made of it is never told. Null for one with nothing to tell.
 */
export function damageDetails(request: Request | null | undefined, result: Result | null | undefined, dealt: readonly Dealt[] = []): RollDetails | null {
  const {rerolledFaces, empowered} = dealt[0]?.metadata ?? {};
  let changed = 0;
  const dice = (result?.dice ?? []).flatMap((die, term) => {
    const minimum = Number(die.modifiers?.map(modifier => /^min(\d+)$/u.exec(modifier)?.[1]).find(Boolean)) || 0;
    return (die.results ?? []).map((entry, index): DieShown => {
      const rolled = Number(entry.result);
      if ( (entry.active === false) || entry.discarded ) return {rolled, out: true};
      const floored = Math.max(rolled, minimum);
      const counts = (term === 0) ? rerolledFaces?.[index] ?? floored : floored;
      // The rolled total has its minimums in it already.
      changed += counts - floored;
      return {rolled, ...((counts === rolled) ? {} : {counts})};
    });
  });
  const known = requestBreakdown(request);
  const half = dealt.map(({metadata}) => metadata?.saveOutcomeDamagePolicy).find(policy => policy?.success && (policy.multiplier === 0.5))?.adjustedAmount;
  const told = Boolean(known?.parts.length) || dice.some(die => die.out || (die.counts !== undefined));
  const details: RollDetails = {
    // Neither rolled nor typed: rollEachComponent leaves such dice no faces to show.
    ...((!dice.length && dealt.length && (rerolledFaces === null) && (empowered == null)) ? {highest: true as const} : {}),
    ...((half != null) ? {half} : {}), ...(changed ? {was: {total: result!.total!}} : {}),
    ...(told ? {...(dice.length ? {dice} : {}), total: (result?.total ?? 0) + changed} : {}), ...((empowered && rerolledFaces) ? {again: true as const} : {}),
    ...(known?.parts.length ? {parts: known.parts} : {}), ...(known?.open ? {open: true as const} : {})};
  return Object.keys(details).some(key => key !== "open") ? details : null;
}

const MODE_KEYS: Readonly<Record<string, string>> = {advantage: "WILDPATH.CHAT.Breakdown.AdvantageFrom", disadvantage: "WILDPATH.CHAT.Breakdown.DisadvantageFrom",
  normal: "WILDPATH.CHAT.Breakdown.CancelledBy"};

/** One reason in words: "Advantage: Prone". */
export const rollReasonText = ({mode, name}: RollReason, {localize, format}: Pick<RollWords, "localize" | "format">): string =>
  format(MODE_KEYS[mode] ?? MODE_KEYS.normal!, {name: localize(name)});

/** What a roll was, in words with an icon: read without colour, and by a screen reader. */
function marksHtml({mode, natural, was, lowered, total, highest, half}: RollDetails, shownTotal: number | null, {localize, format, escape}: RollWords): string {
  const mark = (css: string, words: string, icon = "") => `<span class="roll-mark ${css}">${icon && `<i class="fa-solid ${icon}" aria-hidden="true"></i> `}${words}</span>`;
  const now = total ?? shownTotal;
  return [
    (mode === "advantage") ? mark("advantage", escape(localize("WILDPATH.INSPECTOR.Mode.advantage")), "fa-angles-up")
      : (mode === "disadvantage") ? mark("disadvantage", escape(localize("WILDPATH.INSPECTOR.Mode.disadvantage")), "fa-angles-down") : "",
    natural ? mark(escape(`natural-${natural}`), escape(format("WILDPATH.CHAT.Breakdown.Natural", {natural: `${natural}`}))) : "",
    was ? mark("was", `${escape(localize("WILDPATH.CHAT.Breakdown.Was"))} <s>${escape(`${was.total}`)}</s>${(now === null) ? "" : `, ${escape(format("WILDPATH.CHAT.Breakdown.Now", {total: `${now}`}))}`}${
      was.by ? ` (${escape(localize(was.by))})` : ""}`, "fa-rotate-left") : "",
    (lowered === undefined) ? "" : mark("lowered", escape(format("WILDPATH.CHAT.Breakdown.Lowered", {total: `${lowered}`})), "fa-arrow-down"),
    highest ? mark("highest", escape(localize("WILDPATH.CHAT.Breakdown.Highest"))) : "",
    (half === undefined) ? "" : mark("half", escape(format("WILDPATH.CHAT.Breakdown.Half", {total: `${half}`})))
  ].filter(Boolean).join(" ");
}

/**
 * `details` as the card's HTML: one line, opened in place with the browser's own disclosure where it has a breakdown. Empty
 * for none. `shownTotal`: the roll's total on its card. A sheet roll's come from a message's flags, which nothing cleans, so its
 * numbers are escaped too. `data-gm-only` marks what only GMs may read, for a card they make public later (hideGmParts).
 */
export function rollDetailsHtml(details: RollDetails | null | undefined, words: RollWords, shownTotal: number | null = null): string {
  const {localize, format, escape} = words;
  const marks = details ? marksHtml(details, shownTotal, words) : "";
  if ( !(details?.parts || details?.dice) ) return marks && `<p class="wildpath-roll-details">${marks}</p>`;
  const row = (name: string, value: string, css = "") => `<div${css ? ` class="${css}"` : ""}><dt>${escape(localize(name))}</dt><dd>${value}</dd></div>`;
  const die = (rolled: number, counts?: number) => escape((counts === undefined) ? `${rolled}`
    : format("WILDPATH.CHAT.Breakdown.CountsAs", {rolled: `${rolled}`, counted: `${counts}`}));
  const left = (rolled: number) => `<span class="dropped">${escape(format("WILDPATH.CHAT.Breakdown.Dropped", {rolled: `${rolled}`}))}</span>`;
  const {d20, dice} = details;
  const rows = [
    ...(d20 ? [row("WILDPATH.CHAT.Breakdown.Die", [die(d20.natural, d20.counted), ...((d20.dropped === undefined) ? [] : [left(d20.dropped)])].join(" "))] : []),
    ...(dice ? [row("WILDPATH.CHAT.Breakdown.Dice", dice.map(({rolled, counts, out}) => (out ? left(rolled) : die(rolled, counts))).join(", "))] : []),
    ...(details.parts ?? []).map(part => row(part.name, escape(`${part.value}${(part.rolled === undefined) ? "" : ` (${part.rolled})`}`))),
    ...(details.floor ? [row("WILDPATH.CHAT.Breakdown.Floor", escape(`${details.floor}`))] : []),
    ...((details.total === undefined) ? [] : [row(details.toHit ? "WILDPATH.CHAT.Breakdown.ToHit" : "WILDPATH.CHAT.Breakdown.Total", escape(`${details.total}`), "total")])
  ];
  const reasons = (details.reasons ?? []).map(reason => `<li>${escape(rollReasonText(reason, {localize, format}))}</li>`);
  return `<details class="wildpath-roll-details"${(details.parts && !details.open) ? " data-gm-only" : ""}><summary>${marks && `${marks} `}${escape(localize("WILDPATH.CHAT.Breakdown.Label"))}</summary>`
    + `<dl>${rows.join("")}</dl>${reasons.length ? `<ul>${reasons.join("")}</ul>` : ""}</details>`;
}
