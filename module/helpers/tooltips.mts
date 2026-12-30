import {oddsView, reasonLines, type OddsEntry} from "./action-bar-context.mjs";
import type {Breakdown} from "./breakdowns.mjs";
import {rollReasonText, type RollReason} from "./roll-details.mjs";

/**
 * What a tooltip says of an Action, an Item, a condition or a roll, in two levels: short at first, all of it at the full
 * one (applications/tooltips.mts shows them, templates/tooltips/ draws them). Every text here is one the sheet, the bar or a
 * card has already worked out; nothing is decided or counted anew.
 */

export type TipKind = "action" | "item" | "condition" | "roll";
export interface TipLine {readonly text: string; readonly label?: string;
  /** Shown at the full level only; a screen reader reads it at the short one too. */
  readonly later?: boolean;
  /** Said by the element itself as well, so not read twice. */
  readonly said?: boolean;
  readonly strong?: boolean}
export interface Tip {readonly kind: TipKind;
  /** Whether the full level adds something. */
  readonly more: boolean; readonly name?: string; readonly text?: string; readonly lines?: readonly TipLine[];
  readonly [detail: string]: unknown}
export interface Words {localize(key: string): string; format(key: string, data: Record<string, unknown>): string}

/** The most characters of a description at each level: a full one stays under half of a 768px screen. */
const SHORT_TEXT = 160, FULL_TEXT = 600;
/** Lines of an Action (`actionLines`) that can wait for the full level, by lang key. */
const LATER = ["Duration", "Materials", "Enchants.Label"].map(key => `WILDPATH.PROMPT.Configure.${key}`);
/** Lines that say what an Action does; one with none of them (Bless) shows the start of its description. */
const TELLING = ["WILDPATH.PROMPT.Configure.ToHit", "WILDPATH.PROMPT.Configure.Damage", "WILDPATH.PROMPT.Configure.Healing", "WILDPATH.PROMPT.Configure.MaxHitPoints",
  "WILDPATH.PROMPT.Configure.Save", "WILDPATH.CHAT.Roll.TemporaryHitPoints", "WILDPATH.BUILDER.Summary.TargetCheck"];

const cut = (text: string, most: number) => ((text.length <= most) ? text : !most ? "" : `${text.slice(0, most).replace(/\s+\S*$/u, "")}…`);
const lined = (lines: readonly TipLine[], full: boolean) => lines.map(line => ({...line, hidden: Boolean(line.later) && !full}));
const described = (text: string, brief: number, full: boolean) => ({text: cut(text, full ? FULL_TEXT : brief), more: !full && (text.length > brief)});

const ENTITIES: Readonly<Record<string, string>> = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " "};

/**
 * A description as one line of plain text. A secret section is left out for everyone, with all up to the last one's end.
 */
export function plainText(html: string): string {
  return html.replace(/<section\b[^>]*\bsecret\b[^>]*>(?:[\s\S]*<\/section>|[\s\S]*$)/giu, " ").replace(/<!--[\s\S]*?-->|<[^>]*>/gu, " ")
    // "@UUID[…]{Treant}" reads as its label, "[[/r 1d6]]" as its formula, a link without a label as nothing.
    .replace(/(?:@\w+|&(?:amp;)?Reference)\[[^\]]*\](?:\{([^}]*)\})?/gu, (_all, label = "") => label)
    .replace(/\[\[(?:\/\w+\s+)?([^\]#]*)[^\]]*\]\](?:\{([^}]*)\})?/gu, (_all, formula, label) => label ?? (/d\d/u.test(formula) ? formula : ""))
    .replace(/&(#x[\da-f]+|#\d+|\w+);/giu, (all, name: string) => (name.startsWith("#") ? String.fromCodePoint(Math.min(Number(name.slice(1).replace(/^x/iu, "0x")), 0x10FFFF)) : ENTITIES[name] ?? all))
    .replace(/\s+/gu, " ").replace(/ ([.,;:!?)])/gu, "$1").trim();
}

/** An Action, or one of a spell's slots. `reason`: why it can't be used, in words. `lines`: `actionLines`. */
export function actionTip({name, lines = [], reason = null, odds = [], known = [], ends = null, outcomes = [], description = "", full, i18n}: {name: string;
  lines?: ReadonlyArray<readonly [string, string]>; reason?: string | null; odds?: readonly OddsEntry[]; known?: readonly string[]; ends?: string | null;
  outcomes?: ReadonlyArray<{text: string; warning: boolean}>; description?: string; full: boolean; i18n: Words}): Tip {
  const labels = (keys: readonly string[]) => keys.map(key => i18n.localize(key));
  const [later, telling] = [labels(LATER), labels(TELLING)];
  const all: TipLine[] = [
    ...lines.map(([label, text]) => ({label, text, later: later.includes(label)})),
    ...(oddsView(odds)?.lines ?? []).flatMap(line => [{text: i18n.format(line.key, {...line.data, mode: line.mode ? i18n.localize(line.mode) : "",
      ability: line.ability ? i18n.localize(line.ability) : ""})}, ...reasonLines(("reasons" in line) ? line.reasons : [], i18n).map(text => ({text, later: true}))]),
    ...known.map(text => ({text})), ...(ends ? [{text: ends}] : []),
    ...outcomes.map(({text, warning}) => ({text, strong: warning}))];
  const {text, more} = described(description, lines.some(([label]) => telling.includes(label)) || reason ? 0 : SHORT_TEXT, full);
  return {kind: "action", name, reason, lines: lined(all, full), text, more: more || (!full && all.some(line => line.later))};
}

/** An Item that is no Action: what it is (`facts`) and its description. */
export function itemTip({name, facts = [], description = "", full}: {name: string; facts?: readonly TipLine[]; description?: string; full: boolean}): Tip {
  const {text, more} = described(description, SHORT_TEXT, full);
  return {kind: "item", name, lines: lined(facts, full), text, more: more || (!full && facts.some(line => line.later))};
}

/** A condition or effect as the bar and the turn order know it (`activeEffectViews`), with what gave it, when its reader may know. */
export interface ConditionFacts {name: string; summary?: string | null; level?: number | null; remaining?: string | null; source?: string | null; hint?: string | null}

/**
 * One condition; or, with `name`, a creature's portrait: its name, `notes` and each condition it has, whose summaries wait for
 * the full level. A lone condition's name, and what a portrait's own pictures say, are not read twice.
 */
export function conditionTip({name = "", notes = [], conditions, full, i18n}: {name?: string; notes?: readonly TipLine[];
  conditions: readonly ConditionFacts[]; full: boolean; i18n: Words}): Tip {
  const views = conditions.map(({name: condition, summary, level, remaining, source, hint}) => {
    const lines: TipLine[] = [...(summary ? [{text: i18n.localize(summary), later: Boolean(name)}] : []), ...(remaining ? [{text: i18n.format("WILDPATH.SHEET.TimeLeft", {time: remaining})}] : []),
      ...(hint ? [{text: i18n.localize(hint)}] : []), ...(source ? [{text: i18n.format("WILDPATH.SHEET.EffectSource", {name: source}), later: true}] : [])];
    return {name: `${i18n.localize(condition)}${level ? ` ${level}` : ""}`, said: !name || !lines.length, lines: lined(lines, full)};
  });
  return {kind: "condition", name, lines: lined(notes, full), conditions: views,
    more: !full && [...notes, ...views.flatMap(({lines}) => lines)].some(line => line.later)};
}

/** A number of the sheet with its parts, a line each; what gives its d20 Advantage or Disadvantage waits for the full level. */
export function rollTip({name, parts, reasons = [], full, i18n}: {name: string; parts: Breakdown["parts"]; reasons?: readonly RollReason[]; full: boolean; i18n: Words}): Tip {
  const said = [...new Set(reasons.map(reason => rollReasonText(reason, i18n)))];
  return {kind: "roll", name, parts: parts.map(part => ({name: i18n.localize(part.name), value: part.value})),
    lines: lined(said.map(text => ({text, later: true})), full), more: !full && (said.length > 0)};
}
