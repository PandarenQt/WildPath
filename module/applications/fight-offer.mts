/** The GM's windows as a fight begins (adapters/foundry-v14-fights.mts): lists of creatures, ticked as suggested. */
import {askForm} from "./ability-scores.mjs";
import type {FightRow} from "../adapters/foundry-v14-fights.mjs";

const globals = () => globalThis as unknown as {foundry: {utils: {escapeHTML(text: string): string}};
  game: {i18n: {localize(key: string): string; format(key: string, data: object): string}}};
const localize = (key: string) => globals().game.i18n.localize(`WILDPATH.FIGHT.${key}`);

/** A ticked checkbox for each creature, under `legend`; one the GM has hidden says so. */
function list(name: string, legend: string, rows: readonly FightRow[]) {
  const {foundry: {utils: {escapeHTML}}, game: {i18n}} = globals();
  return `<fieldset class="tick-list"><legend>${localize(legend)}</legend>${rows.map(row => `<label class="checkbox"><input type="checkbox" name="${name}" value="${
    escapeHTML(row.id)}" checked> ${escapeHTML(row.hidden ? i18n.format("WILDPATH.FIGHT.Hidden", {name: row.name}) : row.name)}</label>`).join("")}</fieldset>`;
}

/**
 * Whether a fight starts after the hostile Action of `name` on `scene`: who is in it and who of them is Surprised, by id; null
 * when the window is closed.
 */
export async function askFight({name, scene, fighters, surprised}: {name: string; scene: string; fighters: FightRow[]; surprised: FightRow[]}):
  Promise<{fighters: string[]; surprised: string[]} | null> {
  const {foundry: {utils: {escapeHTML}}, game: {i18n}} = globals();
  const form = await askForm({title: localize("StartTitle"), ok: localize("StartConfirm"),
    content: `<p>${escapeHTML(i18n.format("WILDPATH.FIGHT.StartHint", {name, scene}))}</p>${list("fighters", "Fighters", fighters)}${
      surprised.length ? list("surprised", "Surprised", surprised) : ""}`});
  return form && {fighters: form.getAll("fighters").map(String), surprised: form.getAll("surprised").map(String)};
}

/** Which of `rows` are Surprised, by id; null when the window is closed. */
export async function askSurprised(rows: FightRow[]): Promise<string[] | null> {
  const form = await askForm({title: localize("SurpriseTitle"), ok: localize("SurpriseConfirm"),
    content: `<p>${localize("SurpriseHint")}</p>${list("surprised", "Surprised", rows)}`});
  return form?.getAll("surprised").map(String) ?? null;
}
