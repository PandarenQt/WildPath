import { askForm } from "./ability-scores.mjs";
import { ROLL_ASK_POLICIES, reactionPolicyOf } from "../helpers/automation-events.mjs";
import { rollAskView } from "../helpers/action-bar-context.mjs";
/** Ask when `item`, a feature that adds Advantage or Disadvantage before a d20 (Lucky), is offered: the setting chosen, null when closed. */
export async function chooseRollAsk(item) {
    const { game: { i18n }, foundry: { utils: { escapeHTML } } } = globalThis;
    const text = (key) => escapeHTML(i18n.localize(`WILDPATH.ROLLASK.${key}`));
    const now = reactionPolicyOf(item);
    const rows = ROLL_ASK_POLICIES.map(id => `<label class="roll-ask-option"><input type="radio" name="policy" value="${id}"${(id === now) ? " checked autofocus" : ""}>`
        + `<i class="fa-solid fa-fw ${rollAskView(id).icon}" inert></i><span><strong>${text(`${id}.Name`)}</strong><span class="hint">${text(`${id}.Hint`)}</span></span></label>`);
    const form = await askForm({ title: i18n.format("WILDPATH.ROLLASK.Title", { name: item.name ?? "" }), ok: i18n.localize("WILDPATH.ROLLASK.Save"), width: 420,
        content: `<fieldset class="roll-ask"><legend>${text("Legend")}</legend>${rows.join("")}</fieldset>` });
    const chosen = form?.get("policy");
    return (typeof chosen === "string") ? chosen : null;
}
