/**
 * Refreshing a world's Items from the compendium they came from (`_stats.compendiumSource`), so a world picks up
 * converter fixes without hand-patching (plan 4.2). A refresh takes what the converter writes: an Item's rules and
 * Action, its description and costs, and its own `flags.wildpath` keys. Everything a table changes in play stays: its
 * name and image, active or equipped, prepared, quantity, identified, and any `flags.wildpath` key the pack lacks (an
 * Action's `grantedBy`).
 */

/** The `system` fields the converter writes. */
export const REFRESHED_SYSTEM_FIELDS = Object.freeze(["definition", "ruleElements", "modifiers", "description", "cost", "advancement"]);

/**
 * `flags.wildpath` keys play writes on an Item, never taken from the pack: its reaction setting, the training and
 * Arcanum chosen for it, what replaced it at level-up, what granted it, a facility's build cost.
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

/**
 * The Item of `packItems` (its Actor's compendium copy's) that `item`, one of `items` with no compendium link of its own,
 * came from. One converted source gives several Items (Nimble Escape's Disengage and Hide), so among those of its source
 * id: its own document id under its name (an import keeps ids); else, with as many of its name on both sides, its place
 * among them; else its name and definition id, its name, its definition id (a renamed Item), the first. The definition id
 * comes late because an earlier refresh may have written another form's over it.
 */
export function packItemFor(item, items, packItems) {
  const sourceId = item.flags?.wildpath?.source?.id;
  if ( !sourceId ) return null;
  const idOf = entry => entry.id ?? entry._id;
  const kin = list => [...(list ?? [])].filter(entry => entry?.flags?.wildpath?.source?.id === sourceId);
  const copies = kin(packItems);
  const typed = copies.filter(entry => entry.type === item.type);
  const candidates = typed.length ? typed : copies;
  const named = candidates.filter(entry => entry.name === item.name);
  const twins = kin(items).filter(entry => (entry.name === item.name) && (entry.type === item.type));
  const defined = entry => entry.system?.definition?.id === item.system?.definition?.id;
  return named.find(entry => idOf(entry) === idOf(item))
    ?? ((named.length === twins.length) ? named[twins.findIndex(entry => idOf(entry) === idOf(item))] : undefined)
    ?? named.find(defined) ?? named[0] ?? candidates.find(defined) ?? candidates[0] ?? null;
}

/**
 * What an Item (`source`, its plain data) would take from its compendium copy (`packSource`): `{system, flags}`, each
 * field or `flags.wildpath` key whose value differs, or null when nothing does or the two are of different types.
 */
export function refreshChanges(source, packSource) {
  if ( !source || !packSource || (source.type !== packSource.type) ) return null;
  const system = {};
  for ( const field of REFRESHED_SYSTEM_FIELDS ) {
    if ( !Object.hasOwn(packSource.system ?? {}, field) ) continue;
    if ( !same(source.system?.[field], packSource.system[field]) ) system[field] = clone(packSource.system[field]);
  }
  const flags = {};
  for ( const [key, value] of Object.entries(packSource.flags?.wildpath ?? {}) ) {
    if ( !KEPT_FLAGS.includes(key) && !same(source.flags?.wildpath?.[key], value) ) flags[key] = clone(value);
  }
  return (Object.keys(system).length || Object.keys(flags).length) ? {system, flags} : null;
}
