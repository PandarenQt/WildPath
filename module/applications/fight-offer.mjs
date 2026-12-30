/** The GM's windows as a fight begins (adapters/foundry-v14-fights.mts): lists of creatures, ticked as suggested. */
import { askForm } from "./ability-scores.mjs";
const globals = () => globalThis;
const localize = (key) => globals().game.i18n.localize(`WILDPATH.FIGHT.${key}`);
/** A ticked checkbox for each creature, under `legend`; one the GM has hidden says so. */
function list(name, legend, rows) {
    const { foundry: { utils: { escapeHTML } }, game: { i18n } } = globals();
    return `<fieldset><legend>${localize(legend)}</legend>${rows.map(row => `<label class="checkbox"><input type="checkbox" name="${name}" value="${escapeHTML(row.id)}" checked> ${escapeHTML(row.hidden ? i18n.format("WILDPATH.FIGHT.Hidden", { name: row.name }) : row.name)}</label>`).join("")}</fieldset>`;
}
/** Which of `rows` are Surprised, by id; null when the window is closed. */
export async function askSurprised(rows) {
    const form = await askForm({ title: localize("SurpriseTitle"), ok: localize("SurpriseConfirm"),
        content: `<p>${localize("SurpriseHint")}</p>${list("surprised", "Surprised", rows)}` });
    return form?.getAll("surprised").map(String) ?? null;
}
