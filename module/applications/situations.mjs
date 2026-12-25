/** Which of `labels` hold for `name`'s roll `title`: those ticked; none when there are none to ask about or it is closed. */
export async function askSituations(labels, { title = "", name = "" } = {}) {
    const { game, foundry } = globalThis;
    const DialogV2 = foundry?.applications?.api?.DialogV2;
    if (!labels.length || !DialogV2)
        return [];
    const { escapeHTML } = foundry.utils;
    const answer = await DialogV2.input({ classes: ["wildpath", "themed", "theme-light"], window: { title },
        content: `<fieldset><legend>${escapeHTML(game.i18n.format("WILDPATH.SITUATION.Ask", { name }))}</legend>${labels.map((label, index) => `<label class="checkbox"><input type="checkbox" name="situation${index}"> ${escapeHTML(label)}</label>`).join("")}</fieldset>`,
        rejectClose: false, ok: { label: game.i18n.localize("WILDPATH.SITUATION.Roll") } });
    return labels.filter((_label, index) => Boolean(answer?.[`situation${index}`]));
}
