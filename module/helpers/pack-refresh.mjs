/**
 * Refreshing a world's Items from the compendium they came from (`_stats.compendiumSource`), so a world picks up
 * converter fixes without hand-patching (plan 4.2). A refresh takes what the converter writes: an Item's rules and
 * Action, its description and costs, and its own `flags.wildpath` keys. Everything a table changes in play stays: its
 * name and image, active or equipped, prepared, quantity, identified, and any `flags.wildpath` key the pack lacks (an
 * Action's `grantedBy`).
 */

/**
 * A copy of a compendium's document carries the folder it lies in there (Foundry clears it only when asked, and most copies
 * are made by code): an embedded Item has none, and a world document only one the world has. Run in `_preCreate`; a document
 * made in a compendium keeps its own.
 */
export function clearForeignFolder(document, folders=globalThis.game?.folders) {
  const id = document._source?.folder;
  if ( id && !document.pack && (document.parent || !folders?.has(id)) ) document.updateSource({folder: null});
}

/** The `system` fields the converter writes. */
export const REFRESHED_SYSTEM_FIELDS = Object.freeze(["definition", "ruleElements", "modifiers", "description", "cost", "advancement"]);

/**
 * `flags.wildpath` keys play writes on an Item, never taken from the pack: its reaction setting, the training and
 * Arcanum chosen for it, what replaced it at level-up, what granted it, a facility's build cost. Only a missing reaction
 * setting is filled: a table's own choice is always stored, and a missing one asks.
 */
export const KEPT_FLAGS = Object.freeze(["reactionPolicy", "training", "arcanum", "mastered", "signature", "replaced", "grantedBy", "buildCost"]);

/**
 * As text, with an object's keys sorted and `<br />` as `<br>`: Foundry may store the same data in another key order and
 * rewrites an Item's HTML, so otherwise a refreshed Item would be listed again forever.
 */
const text = value => JSON.stringify(value ?? null, (_key, entry) => (typeof entry === "string") ? entry.replace(/\s*\/>/g, ">")
  : (entry && (typeof entry === "object") && !Array.isArray(entry)) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)))
  : entry);
const same = (a, b) => text(a) === text(b);
const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** What tells Items converted from one source: its id, and for a spell an object casts, that object (`castBy`); else null. */
export function sourceKey(item) {
  const {id, castBy} = item?.flags?.wildpath?.source ?? {};
  return id ? `${id}|${castBy ?? ""}` : null;
}

/**
 * The Item of `packItems` (its Actor's compendium copy's) that `item`, one of `items` with no compendium link of its own,
 * came from. One converted source gives several Items (Nimble Escape's Disengage and Hide), so among those of its source
 * id: its own document id under its name (an import keeps ids); else, with as many of its name on both sides, its place
 * among them; else, with more of its name here than there (the copy has since told them apart), its document id; else its
 * name and definition id, its name, its document id (a renamed Item). Else, of those no other Item
 * has by id or name, the one of its definition id (late, as an earlier refresh may have written another form's over it),
 * or the first when it is the source's only Item. Null for a form the copy no longer has. A converted Item with no source
 * id (a stat block's Traits) came from the copy's one of its name and type that has none either: by its document id, or
 * when each has one such (another creature's Traits copied onto it are no copy of its own).
 */
export function packItemFor(item, items, packItems) {
  const sourceId = item.flags?.wildpath?.source?.id;
  const idOf = entry => entry.id ?? entry._id;
  if ( !sourceId ) {
    if ( !item.flags?.wildpath?.conversion ) return null;
    const alike = list => [...(list ?? [])].filter(entry => entry.flags?.wildpath?.conversion && !sourceKey(entry)
      && (entry.name === item.name) && (entry.type === item.type));
    const copies = alike(packItems);
    return copies.find(entry => idOf(entry) === idOf(item)) ?? (((copies.length === 1) && (alike(items).length === 1)) ? copies[0] : null);
  }
  const kin = list => [...(list ?? [])].filter(entry => entry?.flags?.wildpath?.source?.id === sourceId);
  const copies = kin(packItems);
  const typed = copies.filter(entry => entry.type === item.type);
  const candidates = typed.length ? typed : copies;
  const named = candidates.filter(entry => entry.name === item.name);
  const twins = kin(items).filter(entry => (entry.name === item.name) && (entry.type === item.type));
  const defined = entry => entry.system?.definition?.id === item.system?.definition?.id;
  const others = kin(items).filter(entry => idOf(entry) !== idOf(item));
  const free = candidates.filter(entry => !others.some(other => (idOf(other) === idOf(entry)) || (other.name === entry.name)));
  return named.find(entry => idOf(entry) === idOf(item))
    ?? ((named.length === twins.length) ? named[twins.findIndex(entry => idOf(entry) === idOf(item))] : undefined)
    ?? ((twins.length > named.length) ? candidates.find(entry => idOf(entry) === idOf(item)) : undefined)
    ?? named.find(defined) ?? named[0] ?? candidates.find(entry => idOf(entry) === idOf(item))
    ?? free.find(defined) ?? (others.length ? null : free[0]) ?? null;
}

/**
 * What an Item (`source`, its plain data) would take from its compendium copy (`packSource`): `{system, flags}`, each
 * field or `flags.wildpath` key whose value differs, or null when nothing does. When a rebuild changed its type (an
 * Action become a feature), also that `type`, and as `system` the copy's whole, with what play changes kept.
 */
export function refreshChanges(source, packSource) {
  if ( !source || !packSource ) return null;
  const flags = {};
  for ( const [key, value] of Object.entries(packSource.flags?.wildpath ?? {}) ) {
    const own = source.flags?.wildpath?.[key];
    if ( KEPT_FLAGS.includes(key) && ((key !== "reactionPolicy") || (own != null)) ) continue;
    if ( !same(own, value) ) flags[key] = clone(value);
  }
  if ( source.type !== packSource.type ) {
    const kept = Object.entries(source.system ?? {}).filter(([field]) => Object.hasOwn(packSource.system ?? {}, field)
      && !REFRESHED_SYSTEM_FIELDS.includes(field));
    return {type: packSource.type, system: clone({...packSource.system, ...Object.fromEntries(kept)}), flags};
  }
  const system = {};
  for ( const field of REFRESHED_SYSTEM_FIELDS ) {
    if ( !Object.hasOwn(packSource.system ?? {}, field) ) continue;
    if ( !same(source.system?.[field], packSource.system[field]) ) system[field] = clone(packSource.system[field]);
  }
  // A class from before these tables: only an empty one is filled, so one typed in and the chosen ability stay.
  for ( const table of ["cantrips", "spellbook"] ) {
    const value = packSource.system?.spellcasting?.[table];
    if ( value?.length && !source.system?.spellcasting?.[table]?.length ) system[`spellcasting.${table}`] = clone(value);
  }
  // When its spells may be replaced, the same way.
  const swaps = Object.entries(packSource.system?.spellcasting?.swaps ?? {}).filter(([kind, when]) => when && !source.system?.spellcasting?.swaps?.[kind]);
  for ( const [kind, when] of swaps ) system[`spellcasting.swaps.${kind}`] = when;
  // Gear from before supplies: the day's food or water it is, the same way.
  if ( packSource.system?.supply && !source.system?.supply ) {
    Object.assign(system, {supply: packSource.system.supply, supplyPerDay: packSource.system.supplyPerDay ?? 1});
  }
  // The stages it grows through and what it is made of, the same way.
  if ( packSource.system?.stages?.length && !source.system?.stages?.length ) system.stages = clone(packSource.system.stages);
  if ( packSource.system?.recipe && !source.system?.recipe ) system.recipe = clone(packSource.system.recipe);
  return (Object.keys(system).length || Object.keys(flags).length) ? {system, flags} : null;
}
