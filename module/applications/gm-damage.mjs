/**
 * The GM's own damage and healing (batch 13, 2026-12-27): a collapsing roof, a hazard, a gift of Hit Points, on any
 * Tokens, without an Action Item. A tool among the Token controls asks how much, of what, and which save; each creature
 * then takes it as an authority Action of its own (as a fall does), so its resistances, temporary Hit Points,
 * concentration and dying all follow.
 *
 * The amount is rolled once, by Foundry's own Roll, before any creature takes it: one roll for all of them (2024), and a
 * table with physical dice types the number it rolled. Each creature is its own Action's source, so no reaction finds an
 * attacker; the Action is `sourceless`, so what the creature's rules do to damage it deals does not count.
 */
import { runAuthorityAction } from "../adapters/foundry-v14-automation-dispatcher.mjs";
import { DAMAGE_TYPES, damageTypeKey } from "../helpers/damage-type-label.mjs";
import { discoverActionConfigurationChoices, withDuration } from "../helpers/action-configuration.mjs";
import { atCastLevel, spellBaseLevel } from "../helpers/spellcasting.mjs";
import { gmTool } from "./gm-tool.mjs";
export const GM_DAMAGE_QUERY = "wildpath.gmDamage";
const HEALING = { healing: "WILDPATH.GMDAMAGE.Healing", temporary: "WILDPATH.GMDAMAGE.Temporary" };
const kindKey = (kind) => HEALING[kind] ?? damageTypeKey(kind);
/** The inline Action that deals it to one creature, or null when it says nothing usable. Healing asks for no save. */
export function gmDamageDefinition({ amount, kind, save = null }, label) {
    if (!Number.isInteger(amount) || (amount <= 0) || !(HEALING[kind] || DAMAGE_TYPES.includes(kind)))
        return null;
    const expression = { type: "constant", value: amount };
    const base = { schemaVersion: 1, id: "action:gm-damage", label, costs: { allOf: [] }, metadata: { sourceless: true } };
    if (HEALING[kind])
        return { ...base, healing: [{ id: "gm-healing", expression, healingType: kind }] };
    if (save && (!save.ability || !Number.isInteger(save.dc) || (save.dc <= 0)))
        return null;
    return { ...base, ...(save ? { save: { ability: save.ability, dc: { value: save.dc } } } : {}),
        damage: [{ id: "gm-damage", expression, damageType: kind,
                ...(save ? { saveOutcomePolicy: { failure: "full", success: save.half ? "half" : "none" } } : {}) }] };
}
/**
 * An Action Item (`item`) as it runs on creatures the GM names (a roll request's outcome), or null when it holds none: no
 * cost, on them wherever they stand, and `sourceless` as the GM's damage is, so its save DC and bonuses are those it writes.
 * They are its source, so a spell is cast at its own level without their slots, and they don't concentrate on it.
 */
export function gmActionDefinition(item) {
    const found = item?.system?.getActionDefinition?.();
    if (!found?.ok || !found.definition)
        return null;
    const { area: _area, controllerCosts: _paid, ...definition } = found.definition;
    const free = withDuration(atCastLevel(definition, spellBaseLevel(definition) ?? 0), null, { concentration: false });
    return { ...free, costs: { allOf: [] }, metadata: { ...definition.metadata, sourceless: true } };
}
/** The answer to a GM's spell's only choice, its free level, so no creature is asked for it; null when it asks for more, or nothing. */
function freeLevel(definition) {
    // Its area is gone and its creatures are given, so its choices are read as aimed at one.
    const { requests = [] } = (definition?.configuration ? discoverActionConfigurationChoices({ definition: { ...definition, targeting: { type: "single" } } }) : {});
    return ((requests.length === 1) && (requests[0].id === "spell-slot")) ? { choices: { "spell-slot": { paymentOptionId: requests[0].options[0].id } } } : null;
}
export function createGmDamage({ game, coordinator, resolveAction, logger = console, fromUuid, abilities }) {
    let sequence = 0;
    /**
     * Deal `damage`, or run the Action of the Item at `actionUuid`, on the Tokens at `tokenUuids`, on the active GM's client: another GM's asks it by query. `{ok}`: false
     * for a user who is no GM (a query's sender is server-attested), for damage that says nothing, or with no creature.
     * It answers once every creature's Action has started; saves are waited for afterwards, longer than a query lives.
     */
    async function deal(data, user) {
        if (!user?.isGM)
            return { ok: false };
        if (game.users?.activeGM?.id !== game.user?.id) {
            const result = await game.users?.activeGM?.query?.(GM_DAMAGE_QUERY, data, { timeout: 15000 }).catch(() => null);
            return { ok: Boolean(result?.ok) };
        }
        const { damage } = data;
        if (damage?.save && !abilities.includes(damage.save.ability))
            return { ok: false };
        const title = game.i18n?.localize?.("WILDPATH.GMDAMAGE.Title") ?? "WILDPATH.GMDAMAGE.Title";
        const definition = damage ? gmDamageDefinition(damage, title)
            : data.actionUuid ? gmActionDefinition(await fromUuid(String(data.actionUuid))) : null;
        const label = String(definition?.label ?? title);
        const configuration = freeLevel(definition);
        const tokens = await Promise.all((Array.isArray(data.tokenUuids) ? data.tokenUuids : []).map(uuid => fromUuid(String(uuid))));
        // Two Tokens of one linked creature take it once.
        const creatures = new Map(tokens.filter(token => token?.actor?.uuid && token.parent?.id).map(token => [token.actor.uuid, token]));
        if (!definition || !creatures.size)
            return { ok: false };
        for (const [actorRef, token] of creatures) {
            const source = { tokenId: token.id, sceneId: token.parent.id };
            void runAuthorityAction({ coordinator: coordinator, resolveAction: resolveAction, logger,
                senderUserId: String(game.user?.id), resolutionId: `gmDamage:${actorRef}:${foundryId()}:${++sequence}`, label, actorRef, source,
                target: { actorRef, ...source }, definition, configuration, noCover: true })
                .catch(error => logger.warn("Wild Path | The GM's damage could not be dealt", error));
        }
        return { ok: true };
    }
    return { deal, handleQuery: (data = {}, { user = null } = {}) => deal(data, user) };
}
/** Unique across reloads, as a resolution id is never run twice. */
const foundryId = () => globalThis.foundry?.utils?.randomID?.() ?? "";
const globals = () => globalThis;
/** The dialog's fields, `last` filled in again after a refused amount. */
function form(names, last) {
    const { game, CONFIG, foundry: { utils: { escapeHTML } } } = globals();
    const text = (key) => escapeHTML(game.i18n.localize(`WILDPATH.GMDAMAGE.${key}`));
    const options = (entries, chosen) => entries.map(([value, key]) => `<option value="${value}"${value === chosen ? " selected" : ""}>${escapeHTML(game.i18n.localize(key))}</option>`).join("");
    const row = (label, name, field, hint = "") => {
        const id = `wildpath-gm-damage-${name}`;
        return `<div class="form-group"><label for="${id}">${text(label)}</label><div class="form-fields">${field(`id="${id}" name="${name}"`)}</div>${hint ? `<p class="hint">${text(hint)}</p>` : ""}</div>`;
    };
    return `<p>${escapeHTML(game.i18n.format("WILDPATH.GMDAMAGE.To", { names: names.join(", ") }))}</p>
    ${row("Amount", "amount", at => `<input type="text" ${at} value="${escapeHTML(String(last.amount ?? ""))}" required autofocus>`, "AmountHint")}
    ${row("Kind", "kind", at => `<select ${at}>${options([...DAMAGE_TYPES, ...Object.keys(HEALING)].map(kind => [kind, kindKey(kind)]), last.kind ?? "bludgeoning")}</select>`)}
    ${row("Save", "ability", at => `<select ${at}>${options([["", "WILDPATH.GMDAMAGE.NoSave"], ...Object.entries(CONFIG.WILDPATH.ABILITIES)
            .map(([key, ability]) => [key, ability.label])], last.ability ?? "")}</select>`, "SaveHint")}
    ${row("DC", "dc", at => `<input type="number" ${at} value="${Number(last.dc) || 15}" min="1" step="1">`)}
    ${row("Half", "half", at => `<input type="checkbox" ${at}${(last.half ?? true) ? " checked" : ""}>`)}`;
}
/** Ask the GM, roll the amount once and deal it to the targeted Tokens, or with none targeted the selected ones. */
export async function askGmDamage() {
    const { game, canvas, ui, Roll, foundry } = globals();
    const targeted = [...(game.user.targets ?? [])];
    const tokens = (targeted.length ? targeted : canvas?.tokens?.controlled ?? []).map(token => token.document).filter(token => token?.actor);
    if (!tokens.length)
        return void ui.notifications?.warn(game.i18n.localize("WILDPATH.GMDAMAGE.NoTokens"));
    const names = tokens.map(token => String(token.name ?? ""));
    let last = {};
    for (;;) {
        const answer = await foundry.applications.api.DialogV2.input({ classes: ["wildpath", "themed", "theme-light"],
            window: { title: game.i18n.localize("WILDPATH.GMDAMAGE.Title") }, content: form(names, last), rejectClose: false,
            ok: { label: game.i18n.localize("WILDPATH.GMDAMAGE.Deal") } });
        if (!answer)
            return;
        last = answer;
        const formula = String(answer.amount ?? "").trim();
        const kind = String(answer.kind);
        const save = (answer.ability && !HEALING[kind]) ? { ability: String(answer.ability), dc: Number(answer.dc), half: Boolean(answer.half) } : null;
        // Checked with a stand-in amount before anything is rolled.
        if (!Roll.validate(formula) || !gmDamageDefinition({ amount: 1, kind, save }, "")) {
            ui.notifications?.warn(game.i18n.localize("WILDPATH.GMDAMAGE.Bad"));
            continue;
        }
        const roll = await new Roll(formula).evaluate();
        const amount = Math.floor(roll.total);
        if (!(amount > 0)) {
            ui.notifications?.warn(game.i18n.localize("WILDPATH.GMDAMAGE.Bad"));
            continue;
        }
        // A number typed in (physical dice) needs no roll card.
        if (roll.dice.length)
            await roll.toMessage({ flavor: foundry.utils.escapeHTML(`${game.i18n.localize("WILDPATH.GMDAMAGE.Title")}: ${game.i18n.localize(kindKey(kind))}`) });
        const result = await game.wildpath?.dealDamage?.({ damage: { amount, kind, save }, tokenUuids: tokens.map(token => token.uuid) });
        if (!result?.ok)
            ui.notifications?.warn(game.i18n.localize("WILDPATH.GMDAMAGE.Refused"));
        return;
    }
}
/** The tool among the Token controls, for a GM. Called at `init`. */
export function registerGmDamage() {
    gmTool({ name: "gmDamage", title: "WILDPATH.GMDAMAGE.Title", icon: "fa-solid fa-heart-crack", run: askGmDamage });
}
