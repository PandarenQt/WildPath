import { knocksOut, oddsView, reasonLines } from "../helpers/action-bar-context.mjs";
import { outcomeLines } from "../helpers/amount-ranges.mjs";
import { damageTypeLabel } from "../helpers/damage-type-label.mjs";
import { foundryActionOdds, foundryActionOutcomes } from "../resolvers/foundry-multiplayer-runtime.mjs";
const globals = globalThis;
const said = (entry) => outcomeLines(entry, { i18n: globals.game.i18n,
    typeLabel: type => (type ? damageTypeLabel(type, globals.game.i18n) : "") });
const outcomesOf = ({ actor, ...used }, targetTokens, shares = null) => foundryActionOutcomes({ knockOut: knocksOut(actor.uuid), ...used, actor, targetTokens, shares,
    user: globals.game.user });
/** How many targets are told of in one tooltip or window: more would fill the screen, and hold it up while they are worked out. */
const MOST_TOLD = 12;
/**
 * What an Action would do to each of its targets, a line each that names it, the first MOST_TOLD of them. Only what its user knows of that creature: its
 * plain range (another player's, of an enemy) is what the Action's own lines beside these say.
 */
export function namedOutcomes(used, targetTokens) {
    const { i18n } = globals.game;
    const lines = outcomesOf(used, targetTokens.slice(0, MOST_TOLD)).filter(entry => entry.adjusted).flatMap(entry => said(entry)
        .map(line => ({ ...line, text: i18n.format("WILDPATH.OUTCOME.For", { name: entry.name, text: line.text }) })));
    const more = targetTokens.length - MOST_TOLD;
    return (lines.length && (more > 0)) ? [...lines, { text: i18n.format("WILDPATH.OUTCOME.More", { count: more }), warning: false }] : lines;
}
/** An Action's odds and outcome on the one creature pointed at, as far as its user may see them; `count` of its hits on it. */
export function targetLines(used, target, count = 1) {
    const { i18n, user } = globals.game;
    const odds = foundryActionOdds({ ...used, targetTokens: [target], user });
    const view = oddsView(odds);
    const line = view?.lines[0];
    const lines = [];
    if (view && line) {
        const data = { ...line.data, mode: line.mode ? i18n.localize(line.mode) : "", ability: line.ability ? i18n.localize(line.ability) : "" };
        if (odds[0].kind === "attack")
            lines.push({ kind: "chance", text: i18n.format("WILDPATH.CLICKATTACK.Chance", { chance: view.badge }) }, { kind: "detail", text: i18n.format("WILDPATH.CLICKATTACK.Versus", data) });
        else
            lines.push({ kind: "detail", text: i18n.format(line.key, data) });
        lines.push(...reasonLines(odds[0].reasons, i18n).map(text => ({ kind: "detail", text })));
    }
    for (const entry of outcomesOf(used, [target], { [target.id]: count })) {
        lines.push(...said(entry).map(({ text, warning }) => ({ kind: warning ? "warning" : "detail", text })));
    }
    return lines;
}
let card = null;
let over = null;
/** The Token the card is over; null while it is hidden. */
export const cardOver = () => over;
export function hideTokenCard() {
    over = null;
    if (card)
        card.hidden = true;
}
/** Show these lines over `token`, or below its top edge when there is no room, and inside the window. */
export function showTokenCard(token, lines) {
    if (!card) {
        card = document.createElement("div");
        card.id = "wildpath-click-attack";
        // Read out as it changes: the pointer never gives it the focus.
        card.role = "status";
        document.body.append(card);
    }
    card.replaceChildren(...lines.map(({ kind, text }) => {
        const element = document.createElement("div");
        element.className = `attack-${kind}`;
        element.textContent = text;
        return element;
    }));
    card.hidden = false;
    over = token;
    const at = globals.canvas.clientCoordinatesFromCanvas({ x: token.center.x, y: token.bounds.top });
    const { width, height } = card.getBoundingClientRect();
    card.style.left = `${Math.max(4, Math.min(at.x - (width / 2), window.innerWidth - width - 4))}px`;
    card.style.top = `${Math.max(4, at.y - height - 8)}px`;
}
