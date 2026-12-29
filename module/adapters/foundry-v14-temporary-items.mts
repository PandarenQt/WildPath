import {isObject, newItemData} from "../helpers/crafting.mjs";
import {durationSeconds} from "../helpers/combat-timeline.mjs";
import {gmNotice, noticeText} from "../helpers/gm-notice.mjs";
import {rollAmount} from "./foundry-digital-roll-provider.mjs";
import {creaturesWithEffects} from "./foundry-v14-automation-dispatcher.mjs";
import {worldTimeOf} from "./foundry-v14-creature-tokens.mjs";

/**
 * Items an Action gives for a while (`grantItems` with `lasts` or `replaces`). Each carries its own end
 * (`flags.wildpath.temporary`), so one handed to another creature, stowed or dropped into the world still ends: the active
 * GM looks for them as time passes and as their maker rests.
 */

type Data = Record<string, any>;
/** `batch`: what made it (its creature, granter and Action); `of`: its maker; `until` a rest of its maker, or `expires` at a world time. */
export interface TemporaryMark {batch: string; of: string; until?: "shortRest" | "longRest"; expires?: number}
interface GrantSpec {items?: string[]; quantity?: number | Data; lasts?: {until?: "shortRest" | "longRest"; value?: number; units?: string} | null; replaces?: boolean; options?: Data; choiceId?: string}
interface StoredItem {id: string; name?: string; type?: string; flags?: {wildpath?: {temporary?: TemporaryMark}}; delete?(): Promise<unknown>}
interface Holder {uuid: string; name?: string; items?: {filter(test: (item: StoredItem) => boolean): StoredItem[]};
  deleteEmbeddedDocuments(type: string, ids: string[]): Promise<unknown>; createEmbeddedDocuments(type: string, data: Data[]): Promise<StoredItem[] | undefined>}
interface TemporaryGame {actors?: Iterable<Holder>; scenes?: Iterable<{tokens?: Iterable<{actor?: Holder | null}>}>; items?: {filter(test: (item: StoredItem) => boolean): StoredItem[]};
  user?: {id: string}; users?: {activeGM?: {id: string} | null}; i18n?: {format?(key: string, data: Data): string}}

/** As many separate copies as one use makes of an object that is no gear, which holds no quantity. */
const MAX_COPIES = 20;
const markOf = (item: StoredItem) => item.flags?.wildpath?.temporary ?? null;

/** Whether `grantItems` gives a batch each time it is used, not the rows its creature keeps by class level. */
export const isBatchGrant = (spec: GrantSpec | null | undefined) => Boolean(spec && (!spec.options || spec.items || spec.lasts || spec.replaces || (spec.quantity != null)));

/** Deletes the temporary Items `over` holds for, wherever they are; returns what went, by holder. */
async function endItems(game: TemporaryGame, over: (mark: TemporaryMark, holder: Holder | null) => boolean, kept: ReadonlySet<string> = new Set()) {
  const carries = ({items}: {items?: Iterable<unknown> | null}) => [...(items ?? [])].some(item => markOf(item as StoredItem));
  const holders = new Set([...(game.actors ?? []), ...creaturesWithEffects<Holder>(game as never, (delta, base) => carries(delta as never) || carries(base as never))]);
  const ended: Array<{holder: Holder | null; items: StoredItem[]}> = [];
  const due = (holder: Holder | null) => (item: StoredItem) => Boolean(markOf(item)) && !kept.has(item.id) && over(markOf(item)!, holder);
  for ( const holder of holders ) {
    const items = holder.items?.filter(due(holder)) ?? [];
    if ( !items.length ) continue;
    // One creature's failure leaves the others' to end.
    try {
      await holder.deleteEmbeddedDocuments("Item", items.map(item => item.id));
      ended.push({holder, items});
    } catch ( error ) {
      gmNotice("WILDPATH.ITEM.TemporaryStuck", {name: holder.name ?? ""}, error, {game});
    }
  }
  const loose = game.items?.filter(due(null)) ?? [];
  for ( const item of loose ) await item.delete?.();
  if ( loose.length ) ended.push({holder: null, items: loose});
  return ended;
}

/**
 * Gives `actor` the Items at `uuids` as `spec` has them: `quantity` of each (gear as one stack, another object as that many
 * copies, a spell or a creature's own Action once), ending as `lasts` says. An object is its holder's to hand over; a spell
 * goes with its `granter`. With `replaces`, what this Action gave before goes, whoever has it.
 */
export async function grantBatch(actor: Holder & {system?: unknown}, granter: {id: string; name?: string}, spec: GrantSpec, uuids: readonly string[],
  {fromUuid=(globalThis as any).fromUuid, game=(globalThis as any).game, actionId="", castLevel=null}: {fromUuid?: (uuid: string) => Promise<Data | null>;
  game?: TemporaryGame; actionId?: string; castLevel?: number | null} = {}) {
  let quantity: number | null = (typeof spec.quantity === "number") ? spec.quantity : null;
  if ( spec.quantity && (typeof spec.quantity === "object") ) {
    const name = granter.name ?? "";
    const rolled = await rollAmount(spec.quantity as never, {actor, actorSystem: actor.system, castLevel} as never,
      game?.i18n?.format?.("WILDPATH.ROLL.GrantedQuantity", {label: name}) ?? name, {game: game as never}) as {total: number} | null;
    if ( !rolled ) {
      gmNotice("WILDPATH.NOTICE.GrantUnrolled", {name}, spec.quantity, {game});
      return null;
    }
    quantity = rolled.total;
  }
  if ( (quantity !== null) && (quantity < 1) ) return null;
  const documents = (await Promise.all(uuids.map(async uuid => (await fromUuid?.(uuid)) ?? null))).filter((document): document is Data => document?.documentName === "Item");
  if ( documents.length < uuids.length ) gmNotice("WILDPATH.NOTICE.GrantMissing", {name: granter.name ?? ""}, uuids, {game});
  if ( !documents.length ) return null;
  const batch = `${actor.uuid}:${granter.id}:${actionId}`;
  const {until, ...time} = spec.lasts ?? {};
  const temporary: TemporaryMark | null = (spec.lasts || spec.replaces) ? {batch, of: actor.uuid, ...(until ? {until} : {}),
    ...((spec.lasts && !until) ? {expires: worldTimeOf(game as never) + durationSeconds(time)} : {})} : null;
  const data = documents.flatMap(document => {
    const made: Data = newItemData(document, quantity ?? document.system?.quantity ?? 1);
    const thing = isObject(made);
    const flags = {...made.flags, wildpath: {...made.flags?.wildpath, ...(thing ? {} : {grantedBy: granter.id}), ...(temporary ? {temporary} : {})}};
    const copies = (thing && !("quantity" in (made.system ?? {}))) ? Math.min(quantity ?? 1, MAX_COPIES) : 1;
    return Array.from({length: copies}, () => ({...structuredClone(made), flags: structuredClone(flags)}));
  });
  const created = (await actor.createEmbeddedDocuments("Item", data)) ?? [];
  // The new batch is here before the old one goes, so a refused creation costs nothing.
  if ( spec.replaces && created.length ) await endItems(game!, mark => mark.batch === batch, new Set(created.map(item => item.id)));
  return created;
}

export function createFoundryTemporaryItems({game, fromUuidSync=(globalThis as any).fromUuidSync}: {game: TemporaryGame; fromUuidSync?: (uuid: string) => unknown}) {
  const isActiveGM = () => Boolean(game.user) && (game.users?.activeGM?.id === game.user?.id);

  // One look at a time: a second time change must not find, and delete again, what the first is still deleting.
  let queue: Promise<unknown> = Promise.resolve();
  async function end(over: Parameters<typeof endItems>[1]) {
    if ( !isActiveGM() ) return [];
    const run = queue.catch(() => {}).then(() => endItems(game, over));
    queue = run;
    const ended = await run;
    const {ui} = globalThis as any;
    for ( const {holder, items} of ended ) ui?.notifications?.info?.(noticeText(game.i18n?.format?.("WILDPATH.ITEM.TemporaryGone",
      {name: holder?.name ?? "", items: items.map(item => item.name).join(", ")}) ?? ""));
    return ended;
  }

  return {
    onWorldTime: (worldTime: number) => end(({expires}) => (expires !== undefined) && (expires <= worldTime)),
    /** A rest of its maker; of its holder, once the maker is gone from the world. A Long Rest is a Short Rest too. */
    onRest: (actor: {uuid: string}, restType: unknown) => end((mark, holder) => Boolean(mark.until)
      && ((mark.until === restType) || (restType === "longRest"))
      && ((mark.of === actor.uuid) || ((holder?.uuid === actor.uuid) && !fromUuidSync?.(mark.of))))
  };
}
