import { isObject, newItemData } from "../helpers/crafting.mjs";
import { durationSeconds } from "../helpers/combat-timeline.mjs";
import { gmNotice, noticeText } from "../helpers/gm-notice.mjs";
import { rollAmount } from "./foundry-digital-roll-provider.mjs";
import { creaturesWithEffects } from "./foundry-v14-automation-dispatcher.mjs";
import { worldTimeOf } from "./foundry-v14-creature-tokens.mjs";
/** As many separate copies as one use makes of an object that is no gear, which holds no quantity. */
const MAX_COPIES = 20;
const markOf = (item) => item.flags?.wildpath?.temporary ?? null;
/** Whether `grantItems` gives a batch each time it is used, not the rows its creature keeps by class level. */
export const isBatchGrant = (spec) => Boolean(spec && (!spec.options || spec.items || spec.lasts || spec.replaces || (spec.quantity != null)));
/** Deletes the temporary Items `over` holds for, wherever they are; returns what went, by holder. */
async function endItems(game, over, kept = new Set()) {
    const carries = ({ items }) => [...(items ?? [])].some(item => markOf(item));
    const holders = new Set([...(game.actors ?? []), ...creaturesWithEffects(game, (delta, base) => carries(delta) || carries(base))]);
    const ended = [];
    const due = (holder) => (item) => Boolean(markOf(item)) && !kept.has(item.id) && over(markOf(item), holder);
    for (const holder of holders) {
        const items = holder.items?.filter(due(holder)) ?? [];
        if (!items.length)
            continue;
        // One creature's failure leaves the others' to end.
        try {
            await holder.deleteEmbeddedDocuments("Item", items.map(item => item.id));
            ended.push({ holder, items });
        }
        catch (error) {
            gmNotice("WILDPATH.ITEM.TemporaryStuck", { name: holder.name ?? "" }, error, { game });
        }
    }
    const loose = game.items?.filter(due(null)) ?? [];
    for (const item of loose)
        await item.delete?.();
    if (loose.length)
        ended.push({ holder: null, items: loose });
    return ended;
}
/**
 * Gives `actor` the Items at `uuids` as `spec` has them: `quantity` of each (gear as one stack, another object as that many
 * copies, a spell or a creature's own Action once), ending as `lasts` says. An object is its holder's to hand over; a spell
 * goes with its `granter`. With `replaces`, what this Action gave before goes, whoever has it.
 */
export async function grantBatch(actor, granter, spec, uuids, { fromUuid = globalThis.fromUuid, game = globalThis.game, actionId = "", castLevel = null } = {}) {
    let quantity = (typeof spec.quantity === "number") ? spec.quantity : null;
    if (spec.quantity && (typeof spec.quantity === "object")) {
        const name = granter.name ?? "";
        const rolled = await rollAmount(spec.quantity, { actor, actorSystem: actor.system, castLevel }, game?.i18n?.format?.("WILDPATH.ROLL.GrantedQuantity", { label: name }) ?? name, { game: game });
        if (!rolled) {
            gmNotice("WILDPATH.NOTICE.GrantUnrolled", { name }, spec.quantity, { game });
            return null;
        }
        quantity = rolled.total;
    }
    if ((quantity !== null) && (quantity < 1))
        return null;
    const documents = (await Promise.all(uuids.map(async (uuid) => (await fromUuid?.(uuid)) ?? null))).filter((document) => document?.documentName === "Item");
    if (documents.length < uuids.length)
        gmNotice("WILDPATH.NOTICE.GrantMissing", { name: granter.name ?? "" }, uuids, { game });
    if (!documents.length)
        return null;
    const batch = `${actor.uuid}:${granter.id}:${actionId}`;
    const { until, ...time } = spec.lasts ?? {};
    const temporary = (spec.lasts || spec.replaces) ? { batch, of: actor.uuid, ...(until ? { until } : {}),
        ...((spec.lasts && !until) ? { expires: worldTimeOf(game) + durationSeconds(time) } : {}) } : null;
    const data = documents.flatMap(document => {
        const made = newItemData(document, quantity ?? document.system?.quantity ?? 1);
        const thing = isObject(made);
        const flags = { ...made.flags, wildpath: { ...made.flags?.wildpath, ...(thing ? {} : { grantedBy: granter.id }), ...(temporary ? { temporary } : {}) } };
        const copies = (thing && !("quantity" in (made.system ?? {}))) ? Math.min(quantity ?? 1, MAX_COPIES) : 1;
        return Array.from({ length: copies }, () => ({ ...structuredClone(made), flags: structuredClone(flags) }));
    });
    const created = (await actor.createEmbeddedDocuments("Item", data)) ?? [];
    // The new batch is here before the old one goes, so a refused creation costs nothing.
    if (spec.replaces && created.length)
        await endItems(game, mark => mark.batch === batch, new Set(created.map(item => item.id)));
    return created;
}
export function createFoundryTemporaryItems({ game, fromUuidSync = globalThis.fromUuidSync }) {
    const isActiveGM = () => Boolean(game.user) && (game.users?.activeGM?.id === game.user?.id);
    // One look at a time: a second time change must not find, and delete again, what the first is still deleting.
    let queue = Promise.resolve();
    async function end(over) {
        if (!isActiveGM())
            return [];
        const run = queue.catch(() => { }).then(() => endItems(game, over));
        queue = run;
        const ended = await run;
        const { ui } = globalThis;
        for (const { holder, items } of ended)
            ui?.notifications?.info?.(noticeText(game.i18n?.format?.("WILDPATH.ITEM.TemporaryGone", { name: holder?.name ?? "", items: items.map(item => item.name).join(", ") }) ?? ""));
        return ended;
    }
    return {
        onWorldTime: (worldTime) => end(({ expires }) => (expires !== undefined) && (expires <= worldTime)),
        /** A rest of its maker; of its holder, once the maker is gone from the world. A Long Rest is a Short Rest too. */
        onRest: (actor, restType) => end((mark, holder) => Boolean(mark.until)
            && ((mark.until === restType) || (restType === "longRest"))
            && ((mark.of === actor.uuid) || ((holder?.uuid === actor.uuid) && !fromUuidSync?.(mark.of))))
    };
}
