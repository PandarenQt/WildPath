/// <reference lib="es2024.collection" />
/**
 * Plan 4.2: the world's Items whose compendium copy (`_stats.compendiumSource`) now differs (helpers/pack-refresh.mjs),
 * and refreshing them; those whose compendium copy a rebuild removed, for the GM to remove; and the new parts of a
 * creature's stat block, spells and items, for the GM to add; and the Actions named otherwise there, for the GM to
 * rename. World Items, world
 * Actors' Items and an unlinked Token's own Items are walked.
 */

import {packItemFor, refreshChanges, sourceKey} from "../helpers/pack-refresh.mjs";
import {everyActor} from "../helpers/migrations.mjs";
import {cardButton} from "../applications/card-button.mjs";

type Data = Record<string, any>;
/** An Action (`item`) whose compendium copy is named `name`: renamed there since, or by its table, which nothing tells apart. */
export interface RenamedItem {item: Data; name: string}
export interface StaleItem {item: Data; changes: {type?: string; system: Data; flags: Data}}
/**
 * A compendium Item (`source`) `actor` lacks, though it has another form of the same source or the Item that brings it
 * (`like`, then `grantedBy`: its id); `uuid`: its link, but for a stat block's.
 */
export interface MissingPart {actor: Data; source: Data; like: Data; uuid?: string; grantedBy?: string}

/**
 * A summoned creature (its Token's `summon` flag), or a copy of one (it keeps `summonLevel`): summoning wrote its
 * summoner's attack bonus, save DC, costs and level into its Items, which the compendium's copy would undo.
 * shortcut: a converter fix reaches it when it is summoned again; write those numbers in anew here if that proves too late.
 */
const isSummoned = (actor: Data) => Boolean(actor.token?.flags?.wildpath?.summon || actor.flags?.wildpath?.summonLevel);

const copyOf = (actor: Data) => actor.flags?.wildpath?.summonSource ?? actor._stats?.compendiumSource;

/** Whether a transformation lent `item` to its creature (WildPathActor#transform): it is the form's, and goes with it. */
const isLent = (item: Data) => Boolean(item.flags?.wildpath?.transformedBy);

/** Whether gear on its creature brought `item` from the Actions the gear itself carries: the table's own, no part of a stat block. */
const isCarried = (item: Data) => {
  const {grantedBy} = item.flags?.wildpath ?? {};
  const gear = grantedBy && [...(item.parent?.items ?? [])].find((entry: Data) => entry.id === grantedBy);
  return Boolean(gear?.flags?.wildpath?.grantedActions?.some((action: Data) => action.system?.definition?.id === item.system?.definition?.id));
};

/**
 * Every Item a refresh reaches (none of a summoned creature's or lent by a form), an Actor's with its Actor's compendium copy (a summon's `summonSource`, else its own
 * `_stats.compendiumSource`). An unlinked Token's synthetic Actor counts only the Items its ActorDelta manages (its
 * own or changed copies); the rest it inherits from its world Actor and is refreshed there.
 */
function worldItems(game: Data): {item: Data; actorSource?: unknown}[] {
  const owned = [...everyActor(game)].filter(actor => !isSummoned(actor)).flatMap((actor: Data) => {
    const actorSource = copyOf(actor);
    return [...(actor.items ?? [])].filter((item: Data) => !isLent(item) && (!actor.isToken || actor.token?.delta?.items?.manages?.(item.id)))
      .map((item: Data) => ({item, actorSource}));
  });
  return [...[...(game.items ?? [])].map((item: Data) => ({item})), ...owned];
}

const isPackUuid = (uuid: unknown): uuid is string => (typeof uuid === "string") && uuid.startsWith("Compendium.");
const packIdOf = (uuid: string) => uuid.split(".").slice(1, 3).join(".");

/** Whether its creature has this part now: by its link, or its name and source id (a feat's half: its type too); one an Item brings, from that Item. */
const holds = ({actor, source, uuid, grantedBy}: Omit<MissingPart, "like">) => [...(actor.items ?? [])].some((item: Data) => !isLent(item)
  && (!grantedBy || (item.flags?.wildpath?.grantedBy === grantedBy)) && ((uuid && (item._stats?.compendiumSource === uuid))
    || ((item.name === source.name) && (!uuid || (source.flags?.wildpath?.source?.type !== "feat") || (item.type === source.type)) && (item.flags?.wildpath?.source?.id === source.flags?.wildpath?.source?.id))));

/**
 * Each Item whose compendium copy differs in what a refresh takes, with those changes (`stale`), and each whose
 * compendium copy a rebuild dropped, so it can never refresh (`removed`): gone from a pack still installed, or a stat
 * block's form its Actor's copy no longer has, though it has others of the same source. `missing`: see `missingParts`.
 * An Item with no link of its own (a stat block's: Foundry links only the imported Actor) is matched to the Item of
 * the same converted source id on its Actor's compendium copy that it came from (`packItemFor`), as in `fillFeatureShapes`.
 */
export async function staleItems(game: Data, fromUuid: (uuid: string) => Promise<Data | null>): Promise<{stale: StaleItem[]; removed: Data[];
  missing: MissingPart[]; renamed: RenamedItem[]}> {
  // A missing entry loads null, a failed load (a server error) undefined: only a miss is ever reported as removed.
  const packed = new Map<string, Promise<Data | null | undefined>>();
  const load = (uuid: string) => {
    if ( !packed.has(uuid) ) packed.set(uuid, fromUuid(uuid).catch(() => undefined));
    return packed.get(uuid)!;
  };
  const indexes = new Map<string, Promise<Data[]>>();
  const indexOf = (packId: string) => {
    if ( !indexes.has(packId) ) indexes.set(packId, Promise.resolve(game.packs?.get?.(packId)?.getIndex?.({fields: ["flags.wildpath.source"]}))
      .then((index: Iterable<Data> | undefined) => [...(index ?? [])], () => []));
    return indexes.get(packId)!;
  };
  // The entry `item` came from. Its id may now be another form's (an armor's its Action's), the entry of its own type under
  // a new one. Gear with no such entry has none (undefined): as another type it would lose its quantity, slot and price.
  const entryOf = async (item: Data) => {
    const uuid = item._stats.compendiumSource;
    const source = await load(uuid);
    const own = item.toObject();
    if ( !source || (source.toObject().type === own.type) ) return source;
    const twins = (await indexOf(packIdOf(uuid))).filter(entry => (entry.type === own.type) && sourceKey(entry) && (sourceKey(entry) === sourceKey(own)));
    const gear = own.type === "gear";
    const twin = twins.find(entry => entry.name === own.name) ?? ((gear && (twins.length === 1)) ? twins[0] : null);
    return twin ? load(twin.uuid) : (gear ? undefined : source);
  };
  const stale: StaleItem[] = [];
  const removed: Data[] = [];
  const renamed: RenamedItem[] = [];
  for ( const {item, actorSource} of worldItems(game) ) {
    const uuid = item._stats?.compendiumSource;
    const own = item.toObject?.();
    let source: Data | null | undefined = null;
    if ( isPackUuid(uuid) ) {
      source = await entryOf(item);
      // A pack no longer installed (a book module turned off) refreshes and reports nothing.
      if ( (source === null) && game.packs?.get?.(packIdOf(uuid)) ) removed.push(item);
    }
    else if ( isPackUuid(actorSource) && !isCarried(item) ) {
      // shortcut: one whose source its Actor's copy lacks is not reported removed (it may have been dropped on from
      // elsewhere without a link), upgrade when such Items carry their own compendium link.
      const key = sourceKey(item);
      const copies: Data[] = [...((await load(actorSource))?.items ?? [])];
      source = packItemFor(item, [...(item.parent?.items ?? [])].filter(entry => !isCarried(entry) && !isLent(entry)), copies);
      if ( !source && key && copies.some(entry => sourceKey(entry) === key) ) removed.push(item);
    }
    if ( !source ) continue;
    const copy = source.toObject();
    // Its stored name: an unidentified Item shows another.
    if ( (own.type === "action") && own.name && copy.name && (own.name !== copy.name) ) renamed.push({item, name: copy.name});
    const changes = refreshChanges(own, copy);
    if ( changes ) stale.push({item, changes: changes as StaleItem["changes"]});
  }
  return {stale, removed, renamed, missing: await missingParts(game, load, indexOf, entryOf)};
}

/**
 * What each creature lacks by id and name of a source it has another Item of: of its imported stat block (a Stirge's
 * Detach), and of its spells from a compendium (Vampiric Touch (Again)); of its feats, the half of the same name (a boon's
 * feature beside its Action). Also the Actions the compendium copy of an Item it
 * has now brings (`flags.wildpath.grants`: Adamantine Armor's), which only a new Item adds itself. Never a weapon of a
 * character's: which of its attacks it keeps is the table's. An unlinked Token takes its world Actor's.
 * shortcut: a part the GM deleted is offered again, as nothing records that; record it if that proves a nuisance.
 */
async function missingParts(game: Data, load: (uuid: string) => Promise<Data | null | undefined>, indexOf: (packId: string) => Promise<Data[]>,
  entryOf: (item: Data) => Promise<Data | null | undefined>) {
  const missing: MissingPart[] = [];
  for ( const actor of [...everyActor(game)].filter(entry => !entry.isToken && !isSummoned(entry)) ) {
    const items: Data[] = [...(actor.items ?? [])].filter(item => !isLent(item));
    const link = (item: Data) => item._stats?.compendiumSource;
    const uuid = copyOf(actor);
    if ( isPackUuid(uuid) && (actor.type !== "character") ) {
      const copies: Data[] = [...((await load(uuid))?.items ?? [])];
      const theirs = items.filter(item => !isCarried(item));
      const own = theirs.filter(item => !isPackUuid(link(item)));
      const matched = new Set(own.map(item => packItemFor(item, theirs, copies)));
      for ( const source of copies ) {
        const like = own.find(item => sourceKey(item) && (sourceKey(item) === sourceKey(source)));
        if ( like && !matched.has(source) && !holds({actor, source}) ) missing.push({actor, source, like});
      }
    }
    for ( const like of items.filter(item => isPackUuid(link(item))) ) {
      for ( const id of (await entryOf(like))?.flags?.wildpath?.grants ?? [] ) {
        const uuid = `Compendium.${packIdOf(link(like))}.Item.${id}`;
        const source = await load(uuid);
        const part = source && {actor, source, like, uuid, grantedBy: like.id as string};
        if ( part && !part.source.system?.definition?.attack?.weapon?.category && !holds(part) ) missing.push(part);
      }
    }
    const asked = new Set<string>();
    for ( const like of items.filter(item => isPackUuid(link(item)) && ["spell", "feat"].includes(item.flags?.wildpath?.source?.type)) ) {
      const packId = packIdOf(link(like));
      // The copy's own source: one from before a wand's spells named their wand (`castBy`) would pass for the plain spell.
      const copy = await load(link(like));
      const key = sourceKey(copy);
      // A feat's other names are choices of it, not parts everyone with the feat has.
      const name = (like.flags.wildpath.source.type === "feat") ? copy?.name : null;
      const ask = `${packId}|${key}|${name ?? ""}`;
      if ( !key || asked.has(ask) ) continue;
      asked.add(ask);
      for ( const entry of (await indexOf(packId)).filter(part => (sourceKey(part) === key) && (!name || (part.name === name))) ) {
        // One its wand brings is listed above.
        if ( holds({actor, source: entry, uuid: entry.uuid}) || missing.some(part => (part.actor === actor) && (part.uuid === entry.uuid)) ) continue;
        const source = await load(entry.uuid);
        if ( source ) missing.push({actor, source, like, uuid: entry.uuid});
      }
    }
  }
  return missing;
}

/**
 * After an update changed the converted content (`before`: the world's content stamp as this start found it, empty in a new
 * world), whispers the GMs how many Items Refresh items lists, if any. Only the active GM's client, which ran the
 * migrations, posts it.
 * shortcut: Items in the world's own compendiums are not counted, as Refresh items does not reach them; count them when it does.
 */
export async function announceStale(game: Data, before: unknown, {fromUuid, ChatMessage}: {fromUuid(uuid: string): Promise<Data | null>;
  ChatMessage: {create(data: Data): Promise<unknown>; getWhisperRecipients(name: string): Data[]}}) {
  if ( !before || (before === game.settings.get("wildpath", "contentStamp")) || (game.users.activeGM !== game.user) ) return;
  const {stale, removed, missing} = await staleItems(game, fromUuid);
  const count = stale.length + removed.length + missing.length;
  if ( count ) await ChatMessage.create({content: `<p>${game.i18n.format("WILDPATH.REFRESH.Updated", {count})}</p>`,
    whisper: ChatMessage.getWhisperRecipients("GM").map(user => user.id), flags: {wildpath: {refreshItems: true}}});
}

/** Gives that card, as a GM's chat shows it, the button that opens Refresh items (`open`). */
export function onRefreshCardRender(message: Data, html: HTMLElement, {game, open}: {game: Data; open(): unknown}) {
  if ( !message.flags?.wildpath?.refreshItems || !game.user?.isGM ) return;
  cardButton(html, game.i18n.localize("WILDPATH.REFRESH.Open"), open);
}

/** The pools an Item's rules grant, by id, with their labels. */
const grantsOf = (rules: Data[] | undefined) => new Map<string, string>((rules ?? []).filter(rule => rule.type === "GrantResource")
  .map(rule => [String(rule.data?.resourceId), rule.data?.label]));

/**
 * The pools the converter renamed (`{from, to, label}`): one these Items granted and no longer do, for the one each now
 * grants instead (Channel Divinity, now each class's own).
 */
function renamedPools(entries: readonly StaleItem[]) {
  return entries.flatMap(({item, changes}) => {
    if ( !changes.system.ruleElements ) return [];
    const [before, after] = [grantsOf(item.toObject().system?.ruleElements), grantsOf(changes.system.ruleElements)];
    const gone = [...before.keys()].filter(id => !after.has(id));
    const come = [...after.keys()].filter(id => !before.has(id));
    return ((gone.length === 1) && (come.length === 1)) ? [{from: gone[0]!, to: come[0]!, label: after.get(come[0]!)}] : [];
  });
}

/**
 * The entries that would take a renamed pool (`renamedPools`) from another of `parent`'s Items: one this refresh leaves
 * spending the old pool (its book not converted again, homebrew), when no Item would grant that pool any more. With the
 * pool's label and those Items (`by`).
 */
function heldEntries(parent: Data, entries: readonly StaleItem[]): {held: Set<StaleItem>; pools: {label: string; by: Data[]}[]} {
  const held = new Set<StaleItem>();
  const pools: {label: string; by: Data[]}[] = [];
  const renamed = new Set(renamedPools(entries).map(pool => pool.from));
  if ( !renamed.size ) return {held, pools};
  const changed = new Map(entries.map(({item, changes}) => [item.id, changes]));
  const after = (item: Data) => {
    const {system, flags} = item.toObject();
    const changes = changed.get(item.id);
    return {system: {...system, ...changes?.system}, flags: {...flags?.wildpath, ...changes?.flags}};
  };
  const items = [...parent.items].map((item: Data) => ({item, next: after(item)}));
  for ( const from of renamed ) {
    if ( items.some(({next}) => grantsOf(next.system.ruleElements).has(from)) ) continue;
    // Only where a pool is spent: a tag or a source identifier may have the same name.
    const spends = ({system, flags}: Data) => ["capability", "resourceId", "from"].some(key => JSON.stringify([system, flags]).includes(`"${key}":"${from}"`));
    const by = items.filter(({next}) => spends(next)).map(({item}) => item);
    if ( !by.length ) continue;
    for ( const entry of entries ) if ( !by.some(item => item.id === entry.item.id) ) {
      const {system, flags} = entry.item.toObject();
      if ( spends({system, flags: flags?.wildpath}) ) held.add(entry);
    }
    pools.push({label: parent.toObject(true).system.pools?.find((pool: Data) => pool.id === from)?.label ?? from, by});
  }
  return {held, pools};
}

/**
 * Refresh `stale` Items, a batch per parent (none for world Items; a synthetic Actor's write its delta). An object is replaced whole (ForcedReplacement): V14 merges nested
 * objects, so a key the converter dropped would otherwise survive. A new type needs the whole `system` replaced. A pool
 * the converter renamed keeps the uses it has left, a full one whose maximum rises stays full, and one no longer granted goes. Returns how many it refreshed, and the pools whose Items it left as
 * they were (`heldEntries`).
 * shortcut: an unlinked Token's own copy of a renamed pool starts full; carry it over too when a creature's pool is renamed.
 */
export async function refreshItems(stale: readonly StaleItem[], {ForcedReplacement, Item}: {ForcedReplacement: {create(value: unknown): unknown};
  Item: {updateDocuments(updates: Data[]): Promise<Data[] | undefined>}}) {
  const value = (entry: unknown) => ((entry && (typeof entry === "object") && !Array.isArray(entry)) ? ForcedReplacement.create(entry) : entry);
  const held: {actor: Data; label: string; by: Data[]}[] = [];
  let count = 0;
  for ( const [parent, all] of Map.groupBy(stale, entry => entry.item.parent ?? null) ) {
    const back = parent ? heldEntries(parent, all) : null;
    held.push(...(back?.pools ?? []).map(pool => ({actor: parent!, ...pool})));
    const entries = all.filter(entry => !back?.held.has(entry));
    if ( !entries.length ) continue;
    const updates = entries.map(({item, changes}) => ({_id: item.id,
      ...(changes.type ? {type: changes.type, system: ForcedReplacement.create(changes.system)}
        : Object.fromEntries(Object.entries(changes.system).map(([field, entry]) => [`system.${field}`, value(entry)]))),
      ...Object.fromEntries(Object.entries(changes.flags).map(([key, entry]) => [`flags.wildpath.${key}`, value(entry)]))}));
    const renamed = parent ? renamedPools(entries) : [];
    // Before its Items, whose update stores the pools it lacks, full.
    if ( renamed.length ) await parent.addPools(() => (parent.toObject(true).system.pools ?? []).flatMap((pool: Data) =>
      [...new Map(renamed.filter(({from}) => from === pool.id).map(({to, label}) => [to, {...pool, id: to, label: label ?? pool.label}])).values()]));
    const full = ((parent?.system?.pools ?? []) as Data[]).filter(pool => (pool.max > 0) && (pool.value >= pool.max)).map(({id, max}) => ({id, max}));
    // An Item whose update was refused (WildPathItem#_preUpdate) is not among those returned.
    const done = parent ? await parent.updateEmbeddedDocuments("Item", updates) : await Item.updateDocuments(updates);
    count += done?.length ?? entries.length;
    if ( renamed.length ) {
      await parent.recordsSettled();
      const granted = new Set([...parent.items].flatMap((item: Data) => [...grantsOf(item.toObject().system?.ruleElements).keys()]));
      const pools: Data[] = parent.toObject(true).system.pools ?? [];
      const kept = pools.filter(pool => granted.has(pool.id) || !renamed.some(({from}) => from === pool.id));
      if ( kept.length < pools.length ) await parent.update({"system.pools": kept});
    }
    if ( !parent || !entries.some(({changes}) => changes.system.ruleElements) ) continue;
    // Not awaited itself: a rolled pool's prompt would hold the refresh (WildPathActor#storeRolledPools).
    void parent.syncItemRecords?.({prune: true});
    await parent.recordsSettled?.();
    const grown = new Map(full.flatMap(({id, max}) => {
      const now = parent.system.pools.find((pool: Data) => pool.id === id);
      return (now?.max > max) ? [[id, now.max] as const] : [];
    }));
    if ( grown.size ) await parent.updatePools(Object.fromEntries(grown));
  }
  return {count, held};
}

/**
 * Create the `missing` parts, a batch per creature, each brought by its Item, or granted and prepared as the form it
 * already has. One its creature has by now is skipped: another GM's open window may have added it.
 */
export async function addParts(parts: readonly MissingPart[]) {
  const missing = parts.filter(part => !holds(part));
  for ( const actor of new Set(missing.map(part => part.actor)) ) {
    await actor.createEmbeddedDocuments("Item", missing.filter(part => part.actor === actor).map(({source, like, uuid, grantedBy=like.flags?.wildpath?.grantedBy}) => {
      const {_id, folder, sort, ownership, _stats, ...data} = source.toObject();
      const {prepared} = like.system ?? {};
      return {...data, system: {...data.system, ...((typeof prepared === "boolean") ? {prepared} : {})},
        flags: {...data.flags, wildpath: {...data.flags?.wildpath, ...(grantedBy ? {grantedBy} : {})}},
        ...(uuid ? {_stats: {compendiumSource: uuid}} : {})};
    }));
  }
  return missing.length;
}

/** Give each of the `renamed` Actions its compendium copy's name, a batch per parent. Returns how many it renamed. */
export async function renameItems(renamed: readonly RenamedItem[], {Item}: {Item: {updateDocuments(updates: Data[]): Promise<unknown>}}) {
  for ( const [parent, entries] of Map.groupBy(renamed, ({item}) => item.parent ?? null) ) {
    const updates = entries.map(({item, name}) => ({_id: item.id, name}));
    if ( parent ) await parent.updateEmbeddedDocuments("Item", updates);
    else await Item.updateDocuments(updates);
  }
  return renamed.length;
}

/** Delete `items` (those whose compendium copy is gone), a batch per parent. */
export async function removeItems(items: readonly Data[], {Item}: {Item: {deleteDocuments(ids: string[]): Promise<unknown>}}) {
  for ( const [parent, entries] of Map.groupBy(items, item => item.parent ?? null) ) {
    const ids = entries.map(item => item.id);
    if ( parent ) await parent.deleteEmbeddedDocuments("Item", ids);
    else await Item.deleteDocuments(ids);
  }
  return items.length;
}
