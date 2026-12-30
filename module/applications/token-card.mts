import {knocksOut, oddsView, reasonLines, type OddsEntry} from "../helpers/action-bar-context.mjs";
import {outcomeLines} from "../helpers/amount-ranges.mjs";
import {damageTypeLabel} from "../helpers/damage-type-label.mjs";
import {foundryActionOdds, foundryActionOutcomes} from "../resolvers/foundry-multiplayer-runtime.mjs";

/**
 * The card over a Token the pointer is on: what a click on it does (click-attack.mts), or what the Action being aimed would
 * do to it (area-placement.mts). Only one is ever over the board.
 */

type Data = Record<string, unknown>;
interface OverToken {center: {x: number; y: number}; bounds: {top: number}}
/** One line of the card, with its class (styles/wildpath.css). */
export interface CardLine {kind: "name" | "chance" | "detail" | "refused" | "warning"; text: string}
interface OutcomeEntry {name: string; adjusted: boolean}
/** An Action as it would be used now: `definition` its configured one and `castLevel` its slot's level, when it has choices. */
export interface UsedAction {actor: unknown; action: unknown; definition?: unknown; castLevel?: number | null; sourceToken: unknown;
  /** Its user's Knock out toggle, when it is not the acting creature's own. */
  knockOut?: boolean}
interface Globals {canvas?: {clientCoordinatesFromCanvas(point: {x: number; y: number}): {x: number; y: number}};
  game: {user?: unknown; i18n: {has(key: string): boolean; localize(key: string): string; format(key: string, data: Data): string}}}
const globals = globalThis as unknown as Globals;

const said = (entry: OutcomeEntry) => outcomeLines(entry, {i18n: globals.game.i18n,
  typeLabel: type => (type ? damageTypeLabel(type, globals.game.i18n) : "")});
const outcomesOf = ({actor, ...used}: UsedAction, targetTokens: readonly unknown[], shares: Record<string, number> | null = null) =>
  (foundryActionOutcomes as unknown as (options: Data) => OutcomeEntry[])({knockOut: knocksOut((actor as {uuid: string}).uuid), ...used, actor, targetTokens, shares,
    user: globals.game.user});

/** How many targets are told of in one tooltip or window: more would fill the screen, and hold it up while they are worked out. */
const MOST_TOLD = 12;

/**
 * What an Action would do to each of its targets, a line each that names it, the first MOST_TOLD of them. Only what its user knows of that creature: its
 * plain range (another player's, of an enemy) is what the Action's own lines beside these say.
 */
export function namedOutcomes(used: UsedAction, targetTokens: readonly unknown[]): Array<{text: string; warning: boolean}> {
  const {i18n} = globals.game;
  const lines = outcomesOf(used, targetTokens.slice(0, MOST_TOLD)).filter(entry => entry.adjusted).flatMap(entry => said(entry)
    .map(line => ({...line, text: i18n.format("WILDPATH.OUTCOME.For", {name: entry.name, text: line.text})})));
  const more = targetTokens.length - MOST_TOLD;
  return (lines.length && (more > 0)) ? [...lines, {text: i18n.format("WILDPATH.OUTCOME.More", {count: more}), warning: false}] : lines;
}

/** An Action's odds and outcome on the one creature pointed at, as far as its user may see them; `count` of its hits on it. */
export function targetLines(used: UsedAction, target: {id: string}, count = 1): CardLine[] {
  const {i18n, user} = globals.game;
  const odds = (foundryActionOdds as unknown as (options: Data) => OddsEntry[])({...used, targetTokens: [target], user});
  const view = oddsView(odds);
  const line = view?.lines[0];
  const lines: CardLine[] = [];
  if ( view && line ) {
    const data = {...line.data, mode: line.mode ? i18n.localize(line.mode) : "", ability: line.ability ? i18n.localize(line.ability) : ""} as Data;
    if ( odds[0]!.kind === "attack" ) lines.push({kind: "chance", text: i18n.format("WILDPATH.CLICKATTACK.Chance", {chance: view.badge})},
      {kind: "detail", text: i18n.format("WILDPATH.CLICKATTACK.Versus", data)});
    else lines.push({kind: "detail", text: i18n.format(line.key, data)});
    lines.push(...reasonLines(odds[0]!.reasons, i18n).map(text => ({kind: "detail" as const, text})));
  }
  for ( const entry of outcomesOf(used, [target], {[target.id]: count}) ) {
    lines.push(...said(entry).map(({text, warning}) => ({kind: warning ? "warning" as const : "detail" as const, text})));
  }
  return lines;
}

let card: HTMLElement | null = null;
let over: OverToken | null = null;
/** The Token the card is over; null while it is hidden. */
export const cardOver = () => over;

export function hideTokenCard() {
  over = null;
  if ( card ) card.hidden = true;
}

/** Show these lines over `token`, or below its top edge when there is no room, and inside the window. */
export function showTokenCard(token: OverToken, lines: readonly CardLine[]) {
  if ( !card ) {
    card = document.createElement("div");
    card.id = "wildpath-click-attack";
    // Read out as it changes: the pointer never gives it the focus.
    card.role = "status";
    document.body.append(card);
  }
  card.replaceChildren(...lines.map(({kind, text}) => {
    const element = document.createElement("div");
    element.className = `attack-${kind}`;
    element.textContent = text;
    return element;
  }));
  card.hidden = false;
  over = token;
  const at = globals.canvas!.clientCoordinatesFromCanvas({x: token.center.x, y: token.bounds.top});
  const {width, height} = card.getBoundingClientRect();
  card.style.left = `${Math.max(4, Math.min(at.x - (width / 2), window.innerWidth - width - 4))}px`;
  card.style.top = `${Math.max(4, at.y - height - 8)}px`;
}
