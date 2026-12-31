import { addParts, refreshItems, removeItems, renameItems, staleItems } from "../adapters/foundry-v14-pack-refresh.mjs";
import { noticeText } from "../helpers/gm-notice.mjs";
const globals = globalThis;
const { ApplicationV2, HandlebarsApplicationMixin } = globals.foundry.applications.api;
const partKey = ({ actor, source, grantedBy }) => [actor.uuid, source.uuid, grantedBy].join(" ");
/** The fields and `flags.wildpath` keys that are none of an Item's rules, by the word that names them (lang: REFRESH, Part). */
const PARTS = { definition: "definition", description: "description", cost: "cost", price: "price", weight: "weight",
    rarity: "rarity", supply: "supply", supplyPerDay: "supply", campSupplies: "supply", advancement: "levels", "spellcasting.cantrips": "spells", "spellcasting.spellbook": "spells",
    "spellcasting.swaps.cantrips": "spells", "spellcasting.swaps.spells": "spells", prerequisites: "prerequisites", source: "source", conversion: "conversion" };
/** What a refresh would change of an Item, in words: each part once, any other field or key as its rules. */
export function refreshParts({ system, flags }) {
    const words = new Set([...Object.keys(system), ...Object.keys(flags)].map(key => globals.game.i18n.localize(`WILDPATH.REFRESH.Part.${PARTS[key] ?? "rules"}`)));
    return globals.game.i18n.format("WILDPATH.REFRESH.Changes", { parts: [...words].join(", ") });
}
/** A counted text: `key` for several, `keyOne` for one. */
const counted = (key, count) => globals.game.i18n.format(`WILDPATH.REFRESH.${key}${count === 1 ? "One" : ""}`, { count });
/**
 * Plan 4.2: the GM's "Refresh items from compendiums" (a settings menu). It lists the world's Items whose compendium
 * copy changed (a converter fix) and what each would take, and refreshes the checked ones; and those whose
 * compendium copy a rebuild removed, of which it deletes the checked ones on the GM's confirmed word. New parts of a
 * creature's stat block, spells and items have a button of their own, and so have the Actions named otherwise in their
 * compendium, listed with both names and ticked by the GM only.
 */
export class WildPathRefreshItems extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        // Foundry leaves Tab to a focused button only inside a form.
        tag: "form",
        id: "wildpath-refresh-items",
        classes: ["wildpath", "refresh-items", "themed", "theme-light"],
        window: { title: "WILDPATH.REFRESH.Title", resizable: true },
        position: { width: 520, height: 480 },
        actions: { refresh: WildPathRefreshItems.#onRefresh, remove: WildPathRefreshItems.#onRemove,
            add: WildPathRefreshItems.#onAdd, rename: WildPathRefreshItems.#onRename }
    };
    static PARTS = { body: { template: "systems/wildpath/templates/apps/refresh-items.hbs" } };
    #stale = [];
    #removed = [];
    #missing = [];
    #renamed = [];
    async _prepareContext() {
        const found = await staleItems(globals.game, uuid => globals.fromUuid(uuid));
        // A redraw keeps the boxes the GM cleared, by document: the places in the list shift.
        const cleared = new Set([...this.#boxes("refresh", this.#stale, ":not(:checked)").map(({ item }) => item.uuid),
            ...this.#boxes("remove", this.#removed, ":not(:checked)").map(item => item.uuid),
            ...this.#boxes("add", this.#missing, ":not(:checked)").map(partKey)]);
        const chosen = new Set(this.#boxes("rename", this.#renamed).map(({ item }) => item.uuid));
        ({ stale: this.#stale, removed: this.#removed, missing: this.#missing, renamed: this.#renamed } = found);
        const { i18n } = globals.game;
        return { entries: this.#stale.map(({ item, changes }) => ({ name: item.name, checked: !cleared.has(item.uuid),
                owner: item.parent?.name ?? null, parts: changes.type ? i18n.format("WILDPATH.REFRESH.Retyped", { type: i18n.localize(`TYPES.Item.${changes.type}`) }) : refreshParts(changes) })),
            removed: this.#removed.map(item => ({ name: item.name, checked: !cleared.has(item.uuid), owner: item.parent?.name ?? null })),
            missing: this.#missing.map(part => ({ name: part.source.name, checked: !cleared.has(partKey(part)), owner: part.actor.name })),
            renamed: this.#renamed.map(({ item, name }) => ({ name: item.name, checked: chosen.has(item.uuid), owner: item.parent?.name ?? null,
                parts: i18n.format("WILDPATH.REFRESH.NameThere", { name }) })),
            upToDate: !this.#stale.length && !this.#removed.length && !this.#missing.length && !this.#renamed.length };
    }
    /** Those of `entries` whose checkbox (`name`-item, its value the place in the list) is in `state`; none before the first draw. */
    #boxes(name, entries, state = ":checked") {
        return [...(this.element?.querySelectorAll(`input[name="${name}-item"]${state}`) ?? [])].map(input => entries[Number(input.value)]);
    }
    static async #onRefresh() {
        const { game, ui } = globals;
        const checked = this.#boxes("refresh", this.#stale);
        if (!game.user?.isGM || !checked.length)
            return;
        const { count, held } = await refreshItems(checked, { ForcedReplacement: globals.foundry.data.operators.ForcedReplacement,
            Item: globals.Item.implementation });
        ui.notifications?.info(counted("Done", count));
        for (const { actor, label, by } of held)
            ui.notifications?.warn(noticeText(game.i18n.format("WILDPATH.REFRESH.Held", { name: actor.name, pool: label, items: by.map(item => item.name).join(", ") })), { permanent: true });
        await this.render();
    }
    static async #onAdd(_event, button) {
        const { game, ui } = globals;
        const checked = this.#boxes("add", this.#missing);
        if (!game.user?.isGM || !checked.length)
            return;
        // A second click before the new list is drawn would add them twice; drawing it brings a new button, after a failure too.
        button.disabled = true;
        try {
            const count = await addParts(checked);
            ui.notifications?.info(counted("AddDone", count));
        }
        finally {
            await this.render();
        }
    }
    static async #onRename() {
        const { game, ui } = globals;
        const checked = this.#boxes("rename", this.#renamed);
        if (!game.user?.isGM || !checked.length)
            return;
        const count = await renameItems(checked, { Item: globals.Item.implementation });
        ui.notifications?.info(counted("RenameDone", count));
        await this.render();
    }
    static async #onRemove() {
        const { game, ui } = globals;
        const checked = this.#boxes("remove", this.#removed);
        if (!game.user?.isGM || !checked.length)
            return;
        const sure = await globals.foundry.applications.api.DialogV2.confirm({ classes: ["wildpath", "themed", "theme-light"],
            window: { title: "WILDPATH.REFRESH.Title" }, rejectClose: false,
            content: `<p>${counted("RemoveConfirm", checked.length)}</p>` });
        if (!sure)
            return;
        const count = await removeItems(checked, { Item: globals.Item.implementation });
        ui.notifications?.info(counted("RemoveDone", count));
        await this.render();
    }
}
