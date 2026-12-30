import {withRest, type Part} from "./breakdowns.mjs";
import {combineRollModes, countedRollTotal} from "./rolls.mjs";

/**
 * What a card tells of one roll below its total: where the number came from (`rows`), closed at first. Worked out from the
 * roll's own request and result, so it never adds anything up a second time; the parts are the sheet's (breakdowns.mts).
 */

/** Why a d20 has Advantage or Disadvantage; `mode` "normal" for what cancelled it. */
export interface RollReason {readonly mode: string; readonly name: string}
/**
 * Where a d20's number comes from, as its request carries it (`metadata.breakdown`; adapters/foundry-v14-roll-breakdown.mts).
 * `open`: a player's creature rolls, so the table's card may show it; anyone else's stays on the cards only GMs read.
 */
export interface RollRecord {readonly parts: readonly Part[]; readonly reasons: readonly RollReason[]; readonly open?: true}

interface Die {faces?: number | null; purpose?: string | null; results?: readonly {result?: number | null; rerolled?: boolean}[]}
interface Request {type?: string; rollMode?: string | null; definition?: {modifierTotal?: number | null}; expected?: {naturalMinimum?: number | null};
  metadata?: {d20?: boolean; rollKind?: string; breakdown?: (RollRecord & {changed?: readonly RollReason[]}) | null}}
interface Result {total?: number | null; totalMinimum?: number | null; natural?: number | null; dice?: readonly Die[]}

export interface RollDetails {
  /** The d20 as it counted, with the one its Advantage or Disadvantage left out. */
  readonly d20?: {readonly natural: number; readonly counted?: number; readonly dropped?: number};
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

/** What a card may tell of a rolled `request`; null without a d20 or a record. */
export function rollDetails(request: Request | null | undefined, result: Result | null | undefined): RollDetails | null {
  const known = request?.metadata?.d20 ? requestBreakdown(request) : null;
  if ( !known || !Number.isFinite(result?.natural) ) return null;
  const natural = result!.natural!;
  const floor = Number(request!.expected?.naturalMinimum) || 0;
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
  return {d20: {natural, ...((floor > natural) ? {counted: floor} : {}), ...((dropped === undefined) ? {} : {dropped})}, parts, reasons: known.reasons,
    ...((total === null) ? {} : {total}), ...(((total ?? 0) > (result!.total ?? 0)) ? {floor: total!} : {}),
    ...((request!.metadata?.rollKind === "attack") ? {toHit: true as const} : {}), ...(known.open ? {open: true as const} : {})};
}

const MODE_KEYS: Readonly<Record<string, string>> = {advantage: "WILDPATH.CHAT.Breakdown.AdvantageFrom", disadvantage: "WILDPATH.CHAT.Breakdown.DisadvantageFrom",
  normal: "WILDPATH.CHAT.Breakdown.CancelledBy"};

/** `details` as the card's HTML: one line, opened in place with the browser's own disclosure. Empty for none. */
export function rollDetailsHtml(details: RollDetails | null | undefined, {localize, format, escape}: RollWords): string {
  if ( !details?.d20 || !details.parts ) return "";
  const row = (name: string, value: string, css = "") => `<div${css ? ` class="${css}"` : ""}><dt>${escape(localize(name))}</dt><dd>${value}</dd></div>`;
  const {natural, counted, dropped} = details.d20;
  const rows = [
    row("WILDPATH.CHAT.Breakdown.Die", [(counted === undefined) ? `${natural}` : escape(format("WILDPATH.CHAT.Breakdown.CountsAs", {rolled: `${natural}`, counted: `${counted}`})),
      (dropped === undefined) ? "" : `<span class="dropped">${escape(format("WILDPATH.CHAT.Breakdown.Dropped", {rolled: `${dropped}`}))}</span>`].filter(Boolean).join(" ")),
    ...details.parts.map(part => row(part.name, `${escape(part.value)}${(part.rolled === undefined) ? "" : ` (${part.rolled})`}`)),
    ...(details.floor ? [row("WILDPATH.CHAT.Breakdown.Floor", `${details.floor}`)] : []),
    ...((details.total === undefined) ? [] : [row(details.toHit ? "WILDPATH.CHAT.Breakdown.ToHit" : "WILDPATH.CHAT.Breakdown.Total", `${details.total}`, "total")])
  ];
  const reasons = (details.reasons ?? []).map(({mode, name}) => `<li>${escape(format(MODE_KEYS[mode] ?? MODE_KEYS.normal!, {name: localize(name)}))}</li>`);
  return `<details class="wildpath-roll-details"><summary>${escape(localize("WILDPATH.CHAT.Breakdown.Label"))}</summary>`
    + `<dl>${rows.join("")}</dl>${reasons.length ? `<ul>${reasons.join("")}</ul>` : ""}</details>`;
}
